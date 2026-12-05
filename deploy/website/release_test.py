import hashlib
import hmac
import io
import json
import os
import sqlite3
import subprocess
import unittest
from contextlib import ExitStack, nullcontext, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, call, patch

import release
import remote
import backup_monitoring
import recharge_core
import vendure_admission

BASE = "a" * 40
TARGET = "b" * 40

ANALYTICS_LAUNCHER = """const { analytics, visits, microsoft } = JSON.parse(toolConfig);
for (const [name, value] of [
  ['analytics', JSON.stringify(analytics)],
  ['visits', visits],
  ['microsoft', JSON.stringify(microsoft)]
]) writeFileSync('/credentials/' + name, value, { flag: 'wx', mode: 0o600 });
const [websiteAnalyticsConfig, websiteVisitsSecret, microsoftMailboxConfig] = await Promise.all([
  readToolConfig('/credentials/analytics', 'website-analytics'),
  readToolConfig('/credentials/visits', 'website-visits'),
  readToolConfig('/credentials/microsoft', 'microsoft-mailbox')
]);
await startPreview(port, {
  websiteAnalyticsConfig,
  websiteVisitsSecret,
  microsoftMailboxConfig
});
"""


def diff_by_revision(base_value, native_value, native_revision):
    """Return a git() stub: the native diff answers native_value, any other diff answers base_value."""

    def fake(*args, **_kwargs):
        values = list(args)
        # The native diff is the only call that scopes package-lock.json.
        if "package-lock.json" in values:
            return native_value
        return base_value

    return fake


class WebsiteReleaseTests(unittest.TestCase):
    def test_renewal_records_enable_only_during_checked_workspace_release(self):
        old = remote.MANUAL_RECHARGE_ONLY_ARGS
        current = remote.MANUAL_SITE_ARGS
        self.assertEqual(remote.wire_manual_workspace(old, False), old)
        self.assertEqual(remote.wire_manual_workspace(old, True), current)
        self.assertEqual(remote.wire_manual_workspace(current, False), current)
        with self.assertRaisesRegex(remote.ReleaseError, "manual_workspace_launcher_layout_unexpected"):
            remote.wire_manual_workspace(old + "\n" + current, True)

    def test_interrupted_scope_requires_only_release_files_to_change_since_running_native(self):
        import interrupted_release

        reviewed = "\n".join(release.CARD_REUSE_ROUTING_HEALTH_AND_CANARY_NATIVE_SCOPE)
        old = {name: {"record": name} for name in
               ("components", "unitSha256", "gatewaySha256", "assetsSha256", "launchers", "adapterUnit")}
        with patch.object(release, "require_ancestor") as ancestor, \
                patch.object(interrupted_release, "original_baseline", return_value=old | {"extras": "original"}) as baseline, \
                patch.object(release, "git", side_effect=["deploy/website/remote.py", reviewed]):
            interruption = release.interrupted_release_plan(TARGET)
        ancestor.assert_called_once_with(interrupted_release.INTERRUPTED_SHA, TARGET)
        baseline.assert_called_once_with(release.aws, release.INSTANCE)
        self.assertEqual(interruption["before"], old)
        self.assertEqual(interruption["native"]["revision"], interrupted_release.INTERRUPTED_SHA)
        self.assertEqual(interruption["assetsSha256"], interrupted_release.INTERRUPTED_NEW_ASSETS)

        for changes in ([release.INTERRUPTED_GATE_SOURCE, reviewed],
                        ["deploy/website/remote.py", reviewed + "\n" + release.INTERRUPTED_GATE_SOURCE]):
            with self.subTest(changes=changes), patch.object(release, "require_ancestor"), \
                    patch.object(release, "git", side_effect=changes), \
                    patch.object(interrupted_release, "original_baseline") as baseline:
                with self.assertRaisesRegex(RuntimeError, "interrupted_release_scope_mismatch"):
                    release.interrupted_release_plan(TARGET)
                baseline.assert_not_called()

    def test_interrupted_release_cannot_be_mixed_with_native_deployment_or_inspection(self):
        args = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "RESUME_INTERRUPTED_RELEASE": "true"}
        for name, value in (("RELEASE_RECHARGE_CORE", "true"), ("INSPECT_CANARY_SHA", BASE)):
            with self.subTest(name=name), patch.dict(os.environ, args | {name: value}, clear=True), \
                    patch.object(release, "require_main"), patch.object(release, "remote") as dispatch:
                with self.assertRaisesRegex(RuntimeError, "interrupted_release_requires_its_own_operation"):
                    release.main()
                dispatch.assert_not_called()

    def test_interrupted_release_accepts_only_original_candidate_assets(self):
        old_assets, candidate = "c" * 64, "d" * 64
        before = {"assetsSha256": old_assets}
        plan = {"before": before, "adapter": {"runtimeFiles": ["known"]}, "interruptedRelease": {
            "before": before, "assetsSha256": candidate,
        }}
        self.assertIsNone(remote.require_asset_digest(plan, candidate))
        for changed in (plan | {"rechargeCore": {"assetsSha256": candidate}}, plan | {"adapter": False}):
            with self.assertRaisesRegex(remote.ReleaseError, "interrupted_release_asset_digest_mismatch"):
                remote.require_asset_digest(changed, candidate)
        with self.assertRaisesRegex(remote.ReleaseError, "interrupted_release_asset_digest_mismatch"):
            remote.require_asset_digest(plan, old_assets)

    def test_interrupted_preflight_rejects_different_native_identity_and_old_mount(self):
        components = {name: {"id": name, "image": "same", "running": True, "revision": BASE}
                      for name in (*remote.WEBSITE, *remote.PROTECTED)}
        native = components["recharge-native"] | {"revision": TARGET}
        live = components | {"recharge-native": native}
        previous = {"components": components, "unitSha256": "app-unit", "assetsSha256": "previous-assets",
                    "launchers": {}, "gatewaySha256": "original-gateway"}
        plan = {"before": previous, "native": native, "sha": TARGET}
        state = previous | {"components": live, "mountedAssets": {"available": True, "sha256": "previous-assets"},
                            "nativePublication": {"identity": native, "imageLabelsVerified": True}}
        for changed, reason in (
                ({"nativePublication": {"identity": native | {"id": "another"}, "imageLabelsVerified": True}},
                 "interrupted_native_identity_changed"),
                ({"mountedAssets": {"available": True, "sha256": "different"}}, "interrupted_website_baseline_changed"),
                ({"components": live | {"app": live["app"] | {"id": "different"}}},
                 "interrupted_release_component_changed")):
            with self.subTest(reason=reason), self.assertRaisesRegex(remote.ReleaseError, reason):
                remote.validate_interrupted_snapshot(plan, state | changed)

    def test_asset_recovery_reads_the_exact_successful_original_github_release(self):
        metadata = {"databaseId": release.ASSET_METADATA_RELEASE_RUN, "workflowDatabaseId": 414321281,
                    "headSha": release.ASSET_METADATA_REPAIR_BASE, "headBranch": "main", "event": "workflow_dispatch",
                    "status": "completed", "conclusion": "success"}
        receipt = {"mainSha": release.ASSET_METADATA_REPAIR_BASE, "appCanaryPassed": True,
                   "liveAssetsSha256": release.ASSET_METADATA_REPAIR_DIGEST}
        log = "release\tSSM\t2026-11-16T00:00:00Z " + json.dumps({"appCanaryPassed": True, **receipt})
        with patch.object(release.subprocess, "check_output", side_effect=[json.dumps(metadata), log]) as read:
            self.assertEqual(release.published_asset_receipt(), {"runId": release.ASSET_METADATA_RELEASE_RUN, **receipt})
            self.assertEqual(read.call_args_list[0].args[0][:7], ["gh", "run", "view",
                str(release.ASSET_METADATA_RELEASE_RUN), "--repo", "wangchaozhuanyong/id-business-system", "--json"])
        for field, value in (("conclusion", "failure"), ("headSha", TARGET), ("headBranch", "other"),
                             ("event", "pull_request"), ("workflowDatabaseId", 1)):
            with self.subTest(field=field), patch.object(release.subprocess, "check_output",
                    return_value=json.dumps(metadata | {field: value})) as read:
                with self.assertRaisesRegex(RuntimeError, "original_release_unverified"):
                    release.published_asset_receipt()
                self.assertEqual(read.call_count, 1)
        for invalid in ("", log + "\n" + log, log.replace(release.ASSET_METADATA_REPAIR_DIGEST, "c" * 64)):
            with patch.object(release.subprocess, "check_output", side_effect=[json.dumps(metadata), invalid]):
                with self.assertRaisesRegex(RuntimeError, "original_receipt_mismatch"):
                    release.published_asset_receipt()

    def test_website_repairs_metadata_only_after_the_mounted_bundle_matches_the_candidate(self):
        content = b"synthetic public bundle"
        expected = hashlib.sha256(content).hexdigest()
        before = {"components": {"app": {"revision": BASE}}, "freeBytes": 20 * 1024**3,
                  "assetsSha256": "c" * 64, "mountedAssets": {"available": True, "sha256": expected}}
        plans = []

        def dispatch(plan):
            plans.append(plan)
            if plan["operation"] == "preflight":
                return "preflight", before
            self.assertEqual(plan["operation"], "repair-assets")
            self.assertEqual(plan["expectedAssetsSha256"], expected)
            self.assertEqual(plan["expectedAssetsBytes"], len(content))
            self.assertEqual(plan["publishedAssetReceipt"], {"synthetic": True})
            return "repair", {"before": before | {"assetsSha256": expected}, "repair": {"repaired": True}}

        environment = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "INSPECT_CANARY_SHA": "",
                       "INSPECT_RELEASE_COMMAND": "", "RELEASE_RECHARGE_ADAPTER": "false",
                       "RELEASE_RECHARGE_CORE": "false", "RELEASE_RECHARGE_PARTNER_API": "false",
                       "RELEASE_CUSTOMER_PROGRESS": "false", "VENDURE_RETRY_RECEIPT_SHA256": ""}
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory, patch.dict(os.environ, environment, clear=True), \
                patch.multiple(release, OUTPUT=Path(directory), ASSET_METADATA_REPAIR_BASE=BASE,
                    ASSET_METADATA_REPAIR_DIGEST=expected, require_main=Mock(), require_website_scope=Mock(),
                    published_asset_receipt=Mock(return_value={"synthetic": True}),
                    remote=dispatch, put_artifact=Mock(side_effect=RuntimeError("fixture upload boundary"))), \
                redirect_stdout(io.StringIO()):
            release.require_website_scope.return_value = None
            (Path(directory) / f"independent-assets-{TARGET}.json").write_bytes(content)
            with self.assertRaisesRegex(RuntimeError, "fixture upload boundary"):
                release.main()
            self.assertEqual([plan["operation"] for plan in plans], ["preflight", "repair-assets"])
            plans.clear()
            before["mountedAssets"]["sha256"] = "d" * 64
            with self.assertRaisesRegex(RuntimeError, "website_release_would_change_recharge_assets"):
                release.main()
            self.assertEqual([plan["operation"] for plan in plans], ["preflight"])

    def test_asset_diagnostics_expose_digests_and_allowlisted_routes(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory:
            path = Path(directory) / "assets.json"
            value = {"revision": "a" * 40, "assets": {
                "/admin": {"body": "synthetic-private-text", "type": "text/html"},
                "/unexpected-fixture": {"body": "synthetic-private-text"}}}
            path.write_text(json.dumps(value))
            first = remote.asset_bundle_summary(path)
            self.assertEqual(set(first["entries"]), {"/admin"})
            self.assertNotIn("synthetic-private-text", json.dumps(first))
            path.write_text(json.dumps(value, sort_keys=True, indent=2))
            second = remote.asset_bundle_summary(path)
            self.assertNotEqual(first["sha256"], second["sha256"])
            self.assertEqual(first["entries"], second["entries"])
            value["assets"]["/admin"]["body"] = "changed"
            path.write_text(json.dumps(value))
            self.assertNotEqual(first["entries"], remote.asset_bundle_summary(path)["entries"])
            for invalid in ("synthetic-private-text", "[]", '{"assets": false}'):
                path.write_text(invalid)
                result = remote.asset_bundle_summary(path)
                self.assertIsNone(result["entries"])
                self.assertNotIn("synthetic-private-text", json.dumps(result))

    def test_mounted_asset_digest_reads_only_the_current_readonly_public_mount(self):
        public = b'{"synthetic":true}'
        mount = {"Source": str(remote.ROOT / "releases" / BASE / "assets.json"),
                 "Destination": "/run/public-assets.json", "RW": False}
        container = {"Id": "synthetic", "Image": "image", "State": {"Pid": 123, "Running": True, "StartedAt": "start"},
                     "Config": {"Labels": {"org.opencontainers.image.revision": BASE}}, "Mounts": [mount]}
        with patch.object(remote, "inspect", return_value=container), patch.object(Path, "read_bytes", autospec=True, return_value=public) as read:
            self.assertEqual(remote.mounted_assets_digest(), {
                "available": True, "sha256": hashlib.sha256(public).hexdigest(), "bytes": len(public)
            })
            read.assert_called_once_with(Path("/proc/123/root/run/public-assets.json"))
            container["Mounts"] = [mount | {"Source": str(remote.ROOT / "releases" / TARGET / "assets.json")}]
            self.assertEqual(remote.mounted_assets_digest()["sha256"], hashlib.sha256(public).hexdigest())
            for invalid in (mount | {"RW": True}, mount | {"Source": "/private.json"},
                            mount | {"Destination": "/run/../private.json"}):
                container["Mounts"] = [invalid]
                self.assertEqual(remote.mounted_assets_digest(), {"available": False})
            container["Mounts"] = [mount, mount]
            self.assertEqual(remote.mounted_assets_digest(), {"available": False})
            container["Mounts"] = []
            self.assertEqual(remote.mounted_assets_digest(), {"available": False})
            self.assertEqual(read.call_count, 2)

        changed = container | {"Id": "replaced", "Mounts": [mount]}
        container["Mounts"] = [mount]
        with patch.object(remote, "inspect", side_effect=[container, changed]), patch.object(Path, "read_bytes", return_value=public):
            with self.assertRaisesRegex(remote.ReleaseError, "mounted_public_asset_container_changed"):
                remote.mounted_asset_bytes()
        with patch.object(remote, "inspect", return_value=container), patch.object(Path, "read_bytes", side_effect=PermissionError("private detail")):
            with self.assertRaisesRegex(remote.ReleaseError, "mounted_public_asset_namespace_read_failed"):
                remote.mounted_asset_bytes()

    @unittest.skipUnless(Path("/proc/self/root").exists(), "Linux namespace filesystem required")
    def test_public_asset_can_be_read_without_executing_a_program_in_the_container(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory:
            asset = Path(directory) / "assets.json"
            asset.write_bytes(b'{"synthetic":true}')
            container = {"Id": "synthetic", "Image": "image", "State": {"Pid": os.getpid(), "Running": True, "StartedAt": "start"},
                "Config": {"Labels": {"org.opencontainers.image.revision": BASE}},
                "Mounts": [{"Source": str(remote.ROOT / "releases" / BASE / "assets.json"),
                            "Destination": str(asset), "RW": False}]}
            with patch.object(remote, "inspect", return_value=container):
                self.assertEqual(remote.mounted_asset_bytes(), asset.read_bytes())

    def test_native_publication_uses_running_identity_and_both_image_labels(self):
        container = {"Id": "native", "Image": "image", "State": {"Running": True, "StartedAt": "start"},
                     "Config": {"Labels": {"org.opencontainers.image.revision": TARGET}}}
        labels = {"org.opencontainers.image.revision": TARGET, "org.id-business.upstream.revision": remote.PINNED_UPSTREAM}
        with patch.object(remote, "inspect", return_value=container), patch.object(remote, "run") as run:
            run.return_value = json.dumps(labels).encode()
            self.assertTrue(remote.native_publication_state()["imageLabelsVerified"])
            run.return_value = json.dumps(labels | {"org.opencontainers.image.revision": BASE}).encode()
            self.assertFalse(remote.native_publication_state()["imageLabelsVerified"])
            run.return_value = json.dumps(labels | {"org.id-business.upstream.revision": BASE}).encode()
            self.assertFalse(remote.native_publication_state()["imageLabelsVerified"])

    def test_execution_diagnostics_return_fixed_codes_and_resource_metadata(self):
        with patch.object(remote, "inspect", return_value={"HostConfig": {"PidsLimit": 64}}), \
                patch.object(remote, "run", return_value=b"64\n"), \
                patch.object(remote.subprocess, "run", side_effect=[
                    Mock(returncode=126, stderr=b"chdir: private-content; unable to start container process"),
                    Mock(returncode=0, stderr=b"")]):
            report = remote.app_exec_status()
        self.assertEqual(report["default"]["indicators"], ["working_directory", "runtime_exec"])
        self.assertEqual(report["root"]["exitCode"], 0)
        self.assertEqual(report["pidsCurrent"], 64)
        self.assertEqual(report["pidsLimit"], 64)
        self.assertNotIn("private-content", json.dumps(report))

    def test_command_failures_identify_the_readonly_step_without_raw_errors(self):
        cases = (
            (["docker", "inspect", "id-business-independent-app"], "container_metadata_read_failed"),
            (["docker", "exec", "id-business-independent-app", "cat", "/run/public-assets.json"],
             "mounted_public_asset_read_failed"),
            (["git", "-c", "credential.helper=", "ls-remote"], "release_repository_read_failed"),
        )
        for command, reason in cases:
            failure = subprocess.CalledProcessError(1, command, stderr=b"private error details")
            with patch.object(remote.subprocess, "check_output", side_effect=failure):
                with self.assertRaises(remote.ReleaseError) as error:
                    remote.run(command)
                self.assertEqual(str(error.exception), reason)

    def test_container_failures_report_only_fixed_names_and_safe_reasons(self):
        command = ["docker", "inspect", "id-business-independent-recharge"]
        failure = subprocess.CalledProcessError(1, command, stderr=b"No such object; synthetic-private-details")
        with patch.object(remote.subprocess, "check_output", side_effect=failure):
            with self.assertRaises(remote.ContainerMetadataError) as caught:
                remote.inspect("recharge")
        self.assertEqual(str(caught.exception), "container_metadata_read_failed")
        self.assertEqual(caught.exception.public_code(), "container_metadata_read_failed:recharge:not_found")
        for value, reason in ((b"[]", "invalid_metadata"), (b"synthetic-private-json", "invalid_metadata")):
            with patch.object(remote, "run", return_value=value):
                with self.assertRaises(remote.ContainerMetadataError) as caught:
                    remote.inspect("drive-backup")
            self.assertEqual(caught.exception.public_code(), f"container_metadata_read_failed:drive-backup:{reason}")
        with patch.object(remote, "run", side_effect=subprocess.TimeoutExpired("synthetic-private-command", 5)):
            with self.assertRaises(remote.ContainerMetadataError) as caught:
                remote.inspect("sheets-sync", timeout=5)
        self.assertEqual(caught.exception.reason, "timeout")
        self.assertEqual(remote.ContainerMetadataError("synthetic-private-name", ["private"]).public_code(),
                         "container_metadata_read_failed:unknown:command_failed")

    def test_readonly_component_inventory_separates_missing_stopped_and_invalid_metadata(self):
        def inspect(name, timeout):
            self.assertEqual(timeout, 5)
            if name == "recharge":
                raise remote.ContainerMetadataError(name, "not_found")
            if name == "sheets-sync":
                return {"State": {"Running": "synthetic-private-state"}}
            return {"State": {"Running": name != "media"}, "Config": {
                "Env": ["synthetic-private-environment"], "Labels": {"org.opencontainers.image.revision": TARGET}}}
        with patch.object(remote, "inspect", side_effect=inspect):
            report = remote.component_metadata_status()
        self.assertEqual(set(report), set((*remote.WEBSITE, *remote.PROTECTED)))
        self.assertEqual(report["app"], {"available": True, "running": True, "revision": TARGET})
        self.assertEqual(report["recharge"], {"available": False, "reason": "not_found"})
        self.assertEqual(report["sheets-sync"], {"available": False, "reason": "invalid_metadata"})
        self.assertEqual(report["media"], {"available": True, "running": False, "revision": TARGET})
        self.assertNotIn("synthetic-private", json.dumps(report))

    def test_unreadable_mandatory_component_still_blocks_staging(self):
        def inspect(name):
            if name == "recharge":
                raise remote.ContainerMetadataError(name, "not_found")
            return {"Id": "id", "Image": "image", "State": {"Running": True, "StartedAt": "now"},
                    "Config": {"Labels": {"org.opencontainers.image.revision": BASE}}}
        with patch.object(remote, "inspect", side_effect=inspect), patch.object(remote, "stage") as stage:
            with self.assertRaises(remote.ContainerMetadataError):
                remote.release_website({"sha": TARGET, "before": {"components": {"app": {"revision": BASE}}}})
            stage.assert_not_called()

    def test_native_diagnostic_uses_only_release_phases_and_fixed_error_codes(self):
        invocation = {"Status": "Failed",
                      "StandardOutputContent": '{"rechargePreflight": {"readOnly": true}}\n'
                                               'Building the exact main native recharge image\n'
                                               'unrelated terminal detail\n',
                      "StandardErrorContent": "Traceback (most recent call last):\n"
                                              "remote.ReleaseError: native_canary_failed: controlled_command_failed\n"
                                              "container_metadata_read_failed:recharge-native:not_found\n"
                                              "container_metadata_read_failed:example:unreviewed\n"}
        self.assertEqual(release.release_failure_diagnostic(invocation), {
            "status": "Failed",
            "phases": ["native_production_readonly_preflight_completed", "native_build_started"],
            "reasons": ["native_canary_failed: controlled_command_failed",
                        "container_metadata_read_failed:recharge-native:not_found"]
        })

    def test_tools_credential_json_keeps_values_and_line_boundaries(self):
        launcher = '''{
  cat "$CREDENTIALS_DIRECTORY/independent-recharge-bridge"
  cat "$CREDENTIALS_DIRECTORY/independent-online-tools"
  printf '\\n'
  cat "$CREDENTIALS_DIRECTORY/independent-vendure-integrations"
}'''
        tools = {"analytics": {"key": "synthetic" + chr(10) + "multiline"}, "visits": "synthetic-visits",
                 "microsoft": {"value": "synthetic-microsoft"}, "cloudflare": {"value": "synthetic-token"}}
        vendure = {"mailboxApiKey": "synthetic-vendure"}
        transformed = remote.normalize_tools_credential_stream(launcher)
        self.assertEqual(remote.normalize_tools_credential_stream(transformed), transformed)
        with TemporaryDirectory() as directory:
            paths = Path(directory)
            (paths / "independent-recharge-bridge").write_text("b" * 64 + "\n")
            (paths / "independent-vendure-integrations").write_text(json.dumps(vendure))
            for payload in (json.dumps(tools), json.dumps(tools) + "\n", json.dumps(tools, indent=2) + "\r\n"):
                with self.subTest(trailing_newline=payload.endswith("\n")):
                    (paths / "independent-online-tools").write_text(payload)
                    result = subprocess.check_output(["bash", "-euo", "pipefail", "-c", transformed],
                        env=os.environ | {"CREDENTIALS_DIRECTORY": directory}, text=True)
                    bridge, tool_line, vendure_line = result.splitlines()
                    self.assertEqual(bridge, "b" * 64)
                    self.assertEqual(json.loads(tool_line), tools)
                    self.assertEqual(json.loads(vendure_line), vendure)

    def test_tools_credential_stream_rejects_drift(self):
        for source in ("different input", '  cat "$CREDENTIALS_DIRECTORY/independent-online-tools"\n' * 2):
            with self.assertRaisesRegex(remote.ReleaseError, "unexpected_tools_credential_stream"):
                remote.normalize_tools_credential_stream(source)

    def test_tools_credential_stream_stops_on_invalid_json_without_echoing_it(self):
        script = remote.normalize_tools_credential_stream(
            '  cat "$CREDENTIALS_DIRECTORY/independent-online-tools"')
        with TemporaryDirectory() as directory:
            (Path(directory) / "independent-online-tools").write_text('{"value":"synthetic-not-for-log",}')
            result = subprocess.run(["bash", "-euo", "pipefail", "-c", script], capture_output=True,
                env=os.environ | {"CREDENTIALS_DIRECTORY": directory}, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            self.assertNotIn("synthetic-not-for-log", result.stderr)

    def test_storefront_analytics_uses_private_config_and_is_idempotent(self):
        result = remote.wire_storefront_analytics(ANALYTICS_LAUNCHER)
        self.assertIn("readToolConfig(cloudflare === undefined ? undefined : '/credentials/cloudflare', 'website-cloudflare')", result)
        self.assertIn("...(cloudflare === undefined ? [] : [['cloudflare', JSON.stringify(cloudflare)]])", result)
        self.assertIn("{ flag: 'wx', mode: 0o600 }", result)
        self.assertIn("  websiteAnalyticsConfig,\n  websiteCloudflareConfig,\n  websiteVisitsSecret,", result)
        self.assertEqual(remote.wire_storefront_analytics(result), result)
        # Original credentials and launcher behavior outside these anchors stay intact.
        prefix, suffix = "const bridgeSecret = source;\n", "\ncheckOriginalIntegrations();\n"
        self.assertEqual(remote.wire_storefront_analytics(prefix + ANALYTICS_LAUNCHER + suffix),
                         prefix + result + suffix)

    def test_storefront_analytics_rejects_drift_or_partial_wiring(self):
        for content in (
            ANALYTICS_LAUNCHER.replace("JSON.parse(toolConfig)", "loadDifferentConfig()"),
            ANALYTICS_LAUNCHER + "\n  websiteAnalyticsConfig,\n",
            ANALYTICS_LAUNCHER.replace("  websiteAnalyticsConfig,", "  websiteAnalyticsConfig,\n  websiteCloudflareConfig,"),
            remote.wire_storefront_analytics(ANALYTICS_LAUNCHER)
                .replace("'website-cloudflare'", "'website-analytics'"),
        ):
            with self.subTest(content=content), self.assertRaisesRegex(
                    remote.ReleaseError, "unexpected_storefront_analytics_launcher"):
                remote.wire_storefront_analytics(content)

    def test_storefront_visitors_accepts_legacy_and_cloudflare_launchers_and_is_idempotent(self):
        cloudflare = remote.wire_storefront_analytics(ANALYTICS_LAUNCHER)
        visitors = remote.wire_storefront_visitors(cloudflare)
        self.assertEqual(remote.wire_storefront_visitors(ANALYTICS_LAUNCHER), visitors)
        self.assertEqual(remote.wire_storefront_visitors(visitors), visitors)
        self.assertIn("...(storefrontVisitors === undefined ? [] : [['storefront-visitors', "
                      "JSON.stringify(storefrontVisitors)]])", visitors)
        self.assertIn("readToolConfig(storefrontVisitors === undefined ? undefined : "
                      "'/credentials/storefront-visitors', 'website-storefront-visitors')", visitors)
        self.assertIn("  websiteCloudflareConfig,\n  websiteStorefrontVisitorsConfig,\n  websiteVisitsSecret,", visitors)
        self.assertIn("{ flag: 'wx', mode: 0o600 }", visitors)
        prefix, suffix = "const bridgeSecret = source;\n", "\ncheckOriginalIntegrations();\n"
        self.assertEqual(remote.wire_storefront_visitors(prefix + cloudflare + suffix), prefix + visitors + suffix)

    def test_storefront_visitors_rejects_partial_wiring_and_credentials_drift(self):
        cloudflare = remote.wire_storefront_analytics(ANALYTICS_LAUNCHER)
        visitors = remote.wire_storefront_visitors(cloudflare)
        for partial in (
            cloudflare.replace("  websiteCloudflareConfig,", "  websiteStorefrontVisitorsConfig,"),
            visitors.replace("  websiteStorefrontVisitorsConfig,\n", ""),
            visitors.replace("'/credentials/storefront-visitors'", "'/credentials/visits'"),
        ):
            with self.subTest(partial=partial), self.assertRaisesRegex(
                    remote.ReleaseError, "unexpected_storefront_visitors_launcher"):
                remote.wire_storefront_visitors(partial)
        with self.assertRaisesRegex(remote.ReleaseError, "unexpected_storefront_analytics_launcher"):
            remote.wire_storefront_visitors(visitors.replace("  ['microsoft',", "  ['renamed',"))

    @patch("release.git")
    def test_rejects_a_main_that_changed(self, git):
        git.side_effect = [TARGET, f"{BASE}\trefs/heads/main"]
        with self.assertRaisesRegex(RuntimeError, "remote_main_changed"):
            release.require_main(TARGET)

    @patch("release.git", return_value="deploy/recharge-core/Dockerfile")
    @patch("release.subprocess.run", return_value=Mock(returncode=0))
    def test_website_workflow_rejects_core_changes(self, run, git):
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        git.assert_called_once_with("diff", "--name-only", BASE, TARGET, "--", *release.CORE_PATHS)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_website_defers_only_reviewed_retry_inputs_on_the_original_base(self, git, ancestor):
        changes = "\n".join(sorted(release.DEFERRED_RETRY_INPUTS))
        git.side_effect = [changes, ""]
        self.assertEqual(release.require_website_scope(release.DEFERRED_RETRY_BASE, TARGET),
                         ("deferredNativeBuildInputs", {"reviewedCommit": release.DEFERRED_RETRY_MERGE,
                                                       "assetsSha256": release.DEFERRED_RETRY_ASSETS}))
        ancestor.assert_called_with(release.DEFERRED_RETRY_MERGE, TARGET)
        git.assert_called_with("diff", "--name-only", release.DEFERRED_RETRY_MERGE, TARGET, "--",
                               *release.CORE_PATHS, release.RETRY_DEPLOY_SCRIPT)
        for path in (*sorted(release.DEFERRED_RETRY_INPUTS), release.RETRY_DEPLOY_SCRIPT):
            git.side_effect = [changes, path]
            with self.subTest(path=path), self.assertRaisesRegex(RuntimeError, "deferred_retry_inputs_source_mismatch"):
                release.require_website_scope(release.DEFERRED_RETRY_BASE, TARGET)
        for base, paths, flags in ((BASE, changes, {}), (release.DEFERRED_RETRY_BASE, changes + "\nother", {}),
                                   (release.DEFERRED_RETRY_BASE, changes, {"include_core": True}),
                                   (release.DEFERRED_RETRY_BASE, changes, {"include_adapter": True}),
                                   (release.DEFERRED_RETRY_BASE, changes, {"partner_api": True})):
            git.side_effect = [paths]
            with self.subTest(base=base, flags=flags), self.assertRaises(RuntimeError):
                release.require_website_scope(base, TARGET, **flags)

    def test_deferred_retry_requires_live_mounted_asset_and_running_recharge_components(self):
        mounted = {"available": True, "sha256": release.DEFERRED_RETRY_ASSETS}
        components = {name: {"running": True} for name in ("recharge", "recharge-native")}
        before = {"components": components, "mountedAssets": mounted}
        release.verify_deferred_retry_baseline(before)
        for changed in ({"mountedAssets": {}}, {"mountedAssets": mounted | {"sha256": "0" * 64}},
                        {"components": components | {"recharge-native": {"running": False}}},
                        {"components": {"recharge-native": {"running": True}}}):
            with self.subTest(changed=changed), self.assertRaisesRegex(RuntimeError, "deferred_retry_live_components_mismatch"):
                release.verify_deferred_retry_baseline(before | changed)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_website_carries_only_exact_inputs_from_the_verified_running_native(self, git, ancestor):
        native = {"identity": {"revision": TARGET, "image": "image", "running": True},
                  "imageLabelsVerified": True}
        for inputs in (release.PLUS_TRIAL_SCOPE, release.DEPLOYED_TRIAL_BUILD_INPUTS):
            git.side_effect = ["\n".join(sorted(inputs)), ""]
            scope, evidence = release.require_website_scope(remote.ASSET_METADATA_REPAIR_BASE, TARGET,
                                                           native_publication=native)
            self.assertEqual(scope, "deployedNativeBuildInputs")
            self.assertEqual(evidence, {"nativeRevision": TARGET, "image": "image"})
            self.assertEqual(git.call_args, call("diff", "--name-only", TARGET, TARGET, "--",
                                              *sorted(release.DEPLOYED_TRIAL_BUILD_INPUTS)))
        for invalid in (native | {"imageLabelsVerified": False},
                        native | {"identity": native["identity"] | {"running": False}},
                        native | {"identity": native["identity"] | {"revision": "invalid"}}):
            git.side_effect = None
            git.return_value = "\n".join(sorted(release.PLUS_TRIAL_SCOPE))
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(remote.ASSET_METADATA_REPAIR_BASE, TARGET, native_publication=invalid)
        git.side_effect = ["\n".join(sorted(release.PLUS_TRIAL_SCOPE)), "changed"]
        with self.assertRaisesRegex(RuntimeError, "deployed_native_inputs_source_mismatch"):
            release.require_website_scope(remote.ASSET_METADATA_REPAIR_BASE, TARGET, native_publication=native)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_deployed_chrome_inputs_cannot_hide_a_changed_builder_or_unreviewed_runtime(self, git, ancestor):
        native = {"identity": {"revision": TARGET, "image": "image", "running": True}, "imageLabelsVerified": True}
        for path in ("modules/recharge/codexdaichong/prepare.mjs", "deploy/recharge-core/canary.py"):
            git.side_effect = ["\n".join(sorted(release.DEPLOYED_TRIAL_BUILD_INPUTS)), path]
            with self.assertRaisesRegex(RuntimeError, "deployed_native_inputs_source_mismatch"):
                release.require_website_scope(BASE, TARGET, native_publication=native)
        git.side_effect = None
        git.return_value = "\n".join(sorted(release.DEPLOYED_TRIAL_BUILD_INPUTS | {
            "modules/recharge/codexdaichong/native-adapter.mjs"}))
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET, native_publication=native)

    def test_host_rejects_native_carry_when_provenance_or_selected_operations_differ(self):
        native = {"revision": TARGET, "image": "image", "running": True}
        evidence = {"nativeRevision": TARGET, "image": "image"}
        before = {"components": {"app": {"revision": BASE}, "recharge-native": native},
                  "unitSha256": "unit", "gatewaySha256": "gateway", "assetsSha256": "assets", "launchers": {},
                  "nativePublication": {"identity": native, "imageLabelsVerified": True}}
        plan = {"sha": TARGET, "before": before, "deployedNativeBuildInputs": evidence}
        with patch.object(remote, "snapshot", return_value=before), patch.object(remote, "stage", side_effect=RuntimeError("fixture stage boundary")) as stage:
            with self.assertRaisesRegex(RuntimeError, "fixture stage boundary"):
                remote.release_website(plan)
            stage.assert_called_once()
            stage.reset_mock()
            for changed in (plan | {"customerProgress": True},
                            plan | {"deployedNativeBuildInputs": evidence | {"image": "different"}},
                            plan | {"before": before | {"nativePublication": {"identity": native, "imageLabelsVerified": False}}}):
                with self.assertRaisesRegex(remote.ReleaseError, "deployed_native_inputs_not_verified"):
                    remote.release_website(changed)
            stage.assert_not_called()

    @patch("release.put_artifact", return_value={"sha256": "d" * 64})
    @patch("release.require_main")
    @patch("release.require_website_scope")
    @patch("release.remote")
    def test_already_deployed_inputs_dispatch_only_the_website_and_require_the_receipt(self, dispatch, scope, main, put):
        bundle = b"synthetic public bundle"
        digest = hashlib.sha256(bundle).hexdigest()
        evidence = {"nativeRevision": TARGET, "image": "image"}
        before = {"components": {"app": {"revision": BASE}}, "assetsSha256": digest, "freeBytes": 20 * 1024**3}
        scope.return_value = ("deployedNativeBuildInputs", evidence)
        omit_receipt = False

        def remote_call(plan):
            if plan["operation"] == "preflight":
                return "preflight", before
            self.assertEqual(plan["deployedNativeBuildInputs"], evidence)
            self.assertTrue(release.DEPLOYED_TRIAL_BUILD_INPUTS <= set(plan["files"]))
            for name in ("adapter", "rechargeCore", "rechargePartnerApi", "customerProgress", "vendureRetryReceipt"):
                self.assertNotIn(name, plan)
            receipt = {"mainSha": TARGET, "appCanaryPassed": True, "protectedComponentsUnchanged": True,
                       "deployedNativeBuildInputs": evidence,
                       "portableRecoveryBackup": {"sourceRevision": TARGET, "programSha256": plan["files"][release.BACKUP_OPERATION]}}
            if omit_receipt:
                receipt.pop("deployedNativeBuildInputs")
            return "release", receipt

        dispatch.side_effect = remote_call
        with TemporaryDirectory() as directory, patch("release.OUTPUT", Path(directory)), redirect_stdout(io.StringIO()):
            (Path(directory) / f"independent-assets-{TARGET}.json").write_bytes(bundle)
            env = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "GITHUB_STEP_SUMMARY": str(Path(directory) / "summary")}
            with patch.dict(os.environ, env, clear=True):
                release.main()
            omit_receipt = True
            with patch.dict(os.environ, env, clear=True), self.assertRaisesRegex(RuntimeError, "deployed_native_runtime_changed"):
                release.main()
            put.reset_mock()
            with patch.dict(os.environ, env | {"RELEASE_CUSTOMER_PROGRESS": "true"}, clear=True), self.assertRaisesRegex(
                    RuntimeError, "deployed_native_inputs_require_plain_website"):
                release.main()
            put.assert_not_called()

    @patch("release.require_deferred_debug_inputs", return_value={"reviewed": True})
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_pending_debug_core_retry_waits_for_website_without_reserving_its_revision(self, git, ancestor, approval):
        git.return_value = "\n".join(sorted(release.DEFERRED_DEBUG_FILES))
        with self.assertRaisesRegex(RuntimeError, "publish_reviewed_website_before_deferred_native_retry"):
            release.require_website_scope(release.DEFERRED_DEBUG_BASE, TARGET, include_core=True)
        approval.assert_called_once_with(release.DEFERRED_DEBUG_BASE, TARGET)
        # Once the website has moved off the exact old baseline, the existing
        # native release rules and idle-database preflight still apply.
        approval.reset_mock()
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        approval.assert_not_called()
        before = {"components": {"app": {"revision": release.DEFERRED_DEBUG_BASE}}, "freeBytes": 20 * 1024**3}
        env = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "RELEASE_RECHARGE_CORE": "true"}
        with patch.dict(os.environ, env, clear=True), patch("release.require_main"), \
                patch("release.put_artifact") as put, \
                patch("release.remote", return_value=("preflight", before)) as dispatch, \
                redirect_stdout(io.StringIO()), self.assertRaisesRegex(
                    RuntimeError, "publish_reviewed_website_before_deferred_native_retry"):
            release.main()
        put.assert_not_called()
        dispatch.assert_called_once_with({"operation": "preflight", "sha": TARGET, "adapter": True,
                                          "paymentApprovalRecovery": True})

    @patch("release.require_deferred_debug_inputs", return_value={"reviewed": True})
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_website_carries_only_the_exact_pending_debug_build_inputs(self, git, ancestor, approval):
        git.return_value = "\n".join(sorted(release.DEFERRED_DEBUG_FILES))
        self.assertEqual(release.require_website_scope(release.DEFERRED_DEBUG_BASE, TARGET),
                         ("deferredNativeBuildInputs", approval.return_value))
        approval.assert_called_once_with(release.DEFERRED_DEBUG_BASE, TARGET)
        for changed in (release.DEFERRED_DEBUG_FILES | {"modules/recharge/codexdaichong/runtime.mjs"},
                        release.DEFERRED_DEBUG_FILES | {"deploy/recharge-core/entry.mjs"},
                        {next(iter(release.DEFERRED_DEBUG_FILES))}):
            git.return_value = "\n".join(sorted(changed))
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(release.DEFERRED_DEBUG_BASE, TARGET)
        git.return_value = "\n".join(sorted(release.DEFERRED_DEBUG_FILES))
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)

    @patch("release.require_ancestor")
    @patch("release.subprocess.check_output")
    def test_deferred_debug_approval_checks_old_new_and_reviewed_source_bytes(self, output, ancestor):
        approval = {"baseWebsiteSha": release.DEFERRED_DEBUG_BASE,
                    "reviewedCommit": release.DEFERRED_DEBUG_MERGE,
                    "assetsSha256": "c" * 64,
                    "files": {name: {"before": hashlib.sha256(b"old\n").hexdigest(),
                                      "after": hashlib.sha256(b"new\n").hexdigest()}
                              for name in release.DEFERRED_DEBUG_FILES}}
        with TemporaryDirectory() as directory, patch("release.ROOT", Path(directory)):
            manifest = Path(directory) / "deploy/website/deferred-checkout-debug-20261116.json"
            manifest.parent.mkdir(parents=True)
            manifest.write_text(json.dumps(approval))
            def content(args, **kwargs):
                return b"old\n" if args[-1].startswith(release.DEFERRED_DEBUG_BASE + ":") else b"new\n"
            output.side_effect = content
            self.assertEqual(release.require_deferred_debug_inputs(release.DEFERRED_DEBUG_BASE, TARGET), approval)
            ancestor.assert_called_with(release.DEFERRED_DEBUG_MERGE, TARGET)
            for revision in (release.DEFERRED_DEBUG_BASE, TARGET, release.DEFERRED_DEBUG_MERGE):
                output.side_effect = lambda args, **kwargs: b"drift" if args[-1].startswith(revision + ":") else content(args)
                with self.subTest(revision=revision), self.assertRaisesRegex(
                        RuntimeError, "deferred_native_inputs_source_mismatch"):
                    release.require_deferred_debug_inputs(release.DEFERRED_DEBUG_BASE, TARGET)
            output.side_effect = content
            for change in ({"reviewedCommit": BASE}, {"baseWebsiteSha": BASE}, {"assetsSha256": "invalid"},
                           {"files": {}}, {"files": {name: {"before": "invalid", "after": "c" * 64}
                                                    for name in release.DEFERRED_DEBUG_FILES}}):
                manifest.write_text(json.dumps(approval | change))
                with self.subTest(change=change), self.assertRaisesRegex(
                        RuntimeError, "deferred_native_inputs_approval_invalid"):
                    release.require_deferred_debug_inputs(release.DEFERRED_DEBUG_BASE, TARGET)

    def test_deferred_debug_receipt_requires_unchanged_native_components_and_assets(self):
        approval = {"reviewedCommit": release.DEFERRED_DEBUG_MERGE, "assetsSha256": "c" * 64}
        before = {"components": {"recharge-native": {"revision": BASE}}}
        receipt = {"protectedComponentsUnchanged": True, "liveAssetsSha256": "c" * 64}
        self.assertEqual(release.verify_deferred_native_receipt(receipt, approval, before), {
            "reviewedCommit": release.DEFERRED_DEBUG_MERGE, "nativeDeploymentPending": True,
            "nativeRevisionUnchanged": BASE, "assetsSha256": "c" * 64})
        for changed in ({"protectedComponentsUnchanged": False}, {"liveAssetsSha256": "d" * 64},
                        {"adapter": {}}, {"rechargeCore": {}},
                        {"adapter": {"revision": TARGET}}, {"rechargeCore": {"native": {"revision": TARGET}}}):
            with self.subTest(changed=changed), self.assertRaisesRegex(RuntimeError, "deferred_native_runtime_changed"):
                release.verify_deferred_native_receipt(receipt | changed, approval, before)

    @patch("release.put_artifact", return_value={"sha256": "d" * 64})
    @patch("release.require_main")
    @patch("release.require_website_scope")
    @patch("release.remote")
    def test_deferred_inputs_dispatch_only_website_and_reject_asset_or_retry_drift(self, remote_call, scope, main, put):
        bundle = b"unchanged recharge assets"
        digest = hashlib.sha256(bundle).hexdigest()
        approval = {"reviewedCommit": release.DEFERRED_DEBUG_MERGE, "assetsSha256": digest}
        before = {"components": {"app": {"revision": release.DEFERRED_DEBUG_BASE},
                                  "recharge-native": {"revision": BASE}},
                  "assetsSha256": digest, "freeBytes": 20 * 1024**3}
        scope.return_value = ("deferredNativeBuildInputs", approval)
        plans = []
        def dispatch(plan):
            if plan["operation"] == "preflight":
                self.assertIs(plan["adapter"], False)
                return "preflight", before
            plans.append(plan)
            for forbidden in ("adapter", "rechargeCore", "rechargePartnerApi", "vendureRetryReceipt",
                              "deferredNativeBuildInputs", "customerProgress"):
                self.assertNotIn(forbidden, plan)
            self.assertIn("frontend/recharge-partners.mjs", plan["files"])
            return "release", {"mainSha": TARGET, "appCanaryPassed": True,
                "protectedComponentsUnchanged": True, "liveAssetsSha256": digest,
                "portableRecoveryBackup": {"sourceRevision": TARGET,
                                          "programSha256": plan["files"][release.BACKUP_OPERATION]}}
        remote_call.side_effect = dispatch
        with TemporaryDirectory() as directory, patch("release.OUTPUT", Path(directory)), redirect_stdout(io.StringIO()):
            (Path(directory) / f"independent-assets-{TARGET}.json").write_bytes(bundle)
            env = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "GITHUB_STEP_SUMMARY": str(Path(directory) / "summary")}
            with patch.dict(os.environ, env, clear=True):
                release.main()
            self.assertEqual(len(plans), 1)
            for changes in ({"VENDURE_RETRY_RECEIPT_SHA256": "e" * 64},
                            {"RELEASE_CUSTOMER_PROGRESS": "true"}, {}):
                if not changes:
                    before["assetsSha256"] = "f" * 64
                put.reset_mock()
                with patch.dict(os.environ, env | changes, clear=True), self.assertRaisesRegex(
                        RuntimeError, "deferred_native_inputs_live_baseline_mismatch"):
                    release.main()
                put.assert_not_called()
                self.assertEqual(len(plans), 1)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_adapter_requires_explicit_selection_and_exact_scope(self, git, ancestor):
        git.return_value = "modules/recharge/codexdaichong/native-adapter.mjs\ndeploy/recharge-core/run-recharge.py"
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        release.require_website_scope(BASE, TARGET, True)
        git.return_value = "\n".join((
            "modules/recharge/codexdaichong/native-adapter.mjs",
            "modules/recharge/codexdaichong/progress-presentation.mjs",
            "modules/recharge/codexdaichong/gateway.mjs",
        ))
        release.require_website_scope(BASE, TARGET, True)
        for path in ("deploy/recharge-core/Dockerfile", "deploy/recharge-core/entry.mjs",
                     "modules/recharge/codexdaichong/prepare.mjs", "deploy/caddy/vendure.caddy"):
            git.return_value = "modules/recharge/codexdaichong/native-adapter.mjs\n" + path
            with self.assertRaisesRegex(RuntimeError, "recharge_adapter_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, True)
        for non_runtime in ("modules/recharge/codexdaichong/gateway.mjs",
                            "modules/recharge/codexdaichong/progress-presentation.mjs"):
            git.return_value = non_runtime
            with self.assertRaisesRegex(RuntimeError, "recharge_adapter_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, True)
        ancestor.assert_called_with(BASE, TARGET)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_manual_workspace_combines_only_the_manual_routing_adapter(self, git, ancestor):
        manual = {"include_adapter": True, "manual_workspace": True,
                  "native_publication": {"imageLabelsVerified": True, "identity": {"running": True}}}
        git.return_value = "\n".join(release.MANUAL_ROUTING_SCOPE)
        release.require_website_scope(BASE, TARGET, **manual)
        with self.assertRaisesRegex(RuntimeError, "recharge_adapter_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_adapter=True)
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET, manual_workspace=True)
        with self.assertRaisesRegex(RuntimeError, "manual_routing_native_baseline_unverified"):
            release.require_website_scope(BASE, TARGET, **(manual | {"native_publication": {}}))
        for files in (
            release.MANUAL_ROUTING_SCOPE - {release.MANUAL_ROUTING_FILES[0]},
            release.MANUAL_ROUTING_SCOPE | {"deploy/recharge-core/Dockerfile"},
            release.MANUAL_ROUTING_SCOPE | {"modules/recharge/codexdaichong/shell.js"},
        ):
            git.return_value = "\n".join(files)
            with self.assertRaisesRegex(RuntimeError, "manual_routing_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, **manual)
        ancestor.assert_called_with(BASE, TARGET)

    @patch("release.require_ancestor")
    @patch("release.git", return_value="")
    def test_manual_routing_release_protects_the_running_adapter_baseline(self, git, ancestor):
        release.require_manual_routing_baseline(BASE, TARGET)
        ancestor.assert_called_once_with(BASE, TARGET)
        git.assert_called_once_with("diff", "--name-only", BASE, TARGET, "--",
                                    *release.MANUAL_ROUTING_FILES, "deploy/recharge-core")
        git.return_value = "modules/recharge/assertion.mjs"
        with self.assertRaisesRegex(RuntimeError, "manual_routing_adapter_baseline_mismatch"):
            release.require_manual_routing_baseline(BASE, TARGET)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_native_release_requires_both_reviewed_patches_and_rejects_unrelated_runtime_changes(self, git, _ancestor):
        approved = sorted(release.NATIVE_CORE_SCOPE)
        git.return_value = "\n".join(approved)
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_adapter=True, include_core=True)
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        for paths in (approved + ["deploy/recharge-core/Dockerfile"],
                      sorted(set(approved) - release.NATIVE_PATCH_FILES - release.PLUS_TRIAL_PATCH_FILES)):
            git.return_value = "\n".join(paths)
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_native_rebuild_is_allowed_when_reviewed_patches_are_already_in_the_baseline(self, git, _ancestor):
        changed = ["modules/recharge/codexdaichong/shell.js", "modules/recharge/codexdaichong/assets.mjs"]
        git.side_effect = ["\n".join(changed), ""]
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        # 网站基线已含全部补丁、native 仍落后时，本次 diff 可以为空，仍允许重建镜像。
        git.side_effect = ["", ""]
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        adapted = changed + ["modules/recharge/codexdaichong/plus-trial/manifest.json"]
        git.side_effect = ["\n".join(adapted), "modules/recharge/codexdaichong/plus-trial/manifest.json"]
        with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_core=True)
        git.side_effect = ["\n".join(changed), "modules/recharge/codexdaichong/plus-trial/upstream-plus-trial.patch"]
        with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_core=True)
        git.side_effect = ["\n".join(changed + ["deploy/recharge-core/Dockerfile"]), ""]
        with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_payment_approval_requires_complete_native_scope(self, git, _ancestor):
        scope = release.PAYMENT_APPROVAL_CORE
        native_scope = scope | {"modules/recharge/vendure/loopback-bridge.mjs"}
        native = {"identity": {"revision": BASE, "running": True}, "imageLabelsVerified": True}
        paths = lambda values: "\n".join(sorted(values))
        git.side_effect = [paths(scope), paths(native_scope)]
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True, native_publication=native))
        git.side_effect = None
        for change in (scope - {"modules/recharge/codexdaichong/payment-approval.mjs"},
                       scope | {"deploy/recharge-core/Dockerfile"}):
            git.return_value = paths(change)
            with self.assertRaisesRegex(RuntimeError, "payment_approval_native_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True, native_publication=native)
        git.return_value = paths(scope)
        with self.assertRaisesRegex(RuntimeError, "payment_approval_native_baseline_unverified"):
            release.require_website_scope(BASE, TARGET, include_core=True)
        native["identity"]["revision"] = release.ROUTING_STARTUP_PRIOR_NATIVE
        carried = native_scope | release.MANUAL_ROUTING_SCOPE | {
            *release.MOBILE_LAYOUT_PRESENTATION_FILES, release.MOBILE_LAYOUT_MANIFEST_PATH,
        }
        git.side_effect = [paths(scope), paths(carried)]
        self.assertIsNone(release.require_website_scope(release.ROUTING_STARTUP_MOBILE_SITE, TARGET,
                                                       include_core=True, native_publication=native))
        git.side_effect = [paths(scope), paths(carried | {"deploy/recharge-core/Dockerfile"})]
        with self.assertRaisesRegex(RuntimeError, "payment_approval_running_native_scope_mismatch"):
            release.require_website_scope(release.ROUTING_STARTUP_MOBILE_SITE, TARGET,
                                          include_core=True, native_publication=native)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_plus_trial_batch_is_its_own_reviewed_native_scope(self, git, _ancestor):
        scope = release.PLUS_TRIAL_SCOPE
        git.return_value = "\n".join(sorted(scope))
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        for missing in sorted(release.PLUS_TRIAL_PATCH_FILES):
            git.return_value = "\n".join(sorted(scope - {missing}))
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)
        git.return_value = "\n".join(sorted(scope | {"deploy/recharge-core/Dockerfile"}))
        with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_partner_release_preserves_native_runtime_with_only_the_exact_pending_trial_patch(self, git, ancestor):
        reviewed = "\n".join(sorted(release.PLUS_TRIAL_BUILD_INPUTS))
        git.side_effect = [reviewed, "", ""]
        self.assertIsNone(release.require_website_scope(BASE, TARGET, partner_api=True))
        ancestor.assert_called_with(release.PLUS_TRIAL_MERGE, TARGET)
        for differences in ([reviewed + "\ndeploy/recharge-core/Dockerfile"], [reviewed, "unexpected"],
                            [reviewed, "", "unexpected"]):
            git.side_effect = differences
            with self.assertRaisesRegex(RuntimeError, "partner_api_release_contains_unreviewed_native_inputs"):
                release.require_website_scope(BASE, TARGET, partner_api=True)
        git.side_effect = [reviewed]
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_proxy_types_require_exact_native_scope_and_joint_website_release(self, git, _ancestor):
        approved = release.PROXY_TYPE_CORE_SCOPE
        git.return_value = "\n".join(sorted(approved))
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        for paths in (approved - {release.PROXY_TYPE_CATALOG}, approved | release.NATIVE_PATCH_FILES):
            git.return_value = "\n".join(sorted(paths))
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)

    def test_worker_source_cutover_requires_the_actual_previous_launcher_reference(self):
        previous = remote.ROOT / "releases" / BASE / "source"
        target = remote.ROOT / "releases" / TARGET / "source"
        before = f"sha={BASE}\ndocker run --mount type=bind,src={previous},dst=/app,readonly image\n"
        expected = before.replace(BASE, TARGET)
        self.assertEqual(recharge_core.stage_worker_launcher(before, str(previous), target), expected)
        with self.assertRaisesRegex(remote.ReleaseError, "worker_source_reference_ambiguous"):
            recharge_core.stage_worker_launcher(before + f"# also {previous}\n", str(previous), target)
        with self.assertRaisesRegex(remote.ReleaseError, "worker_source_launcher_mismatch"):
            recharge_core.stage_worker_launcher("docker run image\n", str(previous), target)

    def test_core_assets_are_bound_to_the_exact_approved_bundle_digest(self):
        old, new = "a" * 64, "b" * 64
        plan = {"before": {"assetsSha256": old}, "adapter": True, "rechargeCore": {"assetsSha256": new}}
        self.assertIsNone(remote.require_asset_digest(plan, new))
        with self.assertRaisesRegex(remote.ReleaseError, "native_recharge_asset_digest_mismatch"):
            remote.require_asset_digest(plan, old)

    @patch("recharge_core.worker_binding")
    def test_worker_drain_compares_the_command_and_digest_without_runtime_timestamps(self, binding):
        path = str(recharge_core.WORKER_LAUNCHER)
        command = f"{{ path={path} ; argv[]={path} ; "
        binding.side_effect = [(f"{command}start_time=100 ; stop_time=none }}".encode(), "hash"),
                               (f"{command}start_time=100 ; stop_time=200 }}".encode(), "hash")]
        self.assertEqual(recharge_core.worker_launch_binding(), recharge_core.worker_launch_binding())

    def test_native_cutover_reads_snapshot_identity_from_the_verified_manifest(self):
        with TemporaryDirectory() as temporary, patch("recharge_core.ROOT", Path(temporary)):
            folder = Path(temporary) / "backups" / ("recharge-core-" + TARGET)
            folder.mkdir(parents=True)
            (folder / "mysql.sql.aes256gcm").write_bytes(b"encrypted fixture")
            summary = {"backup": str(folder), "verified": True, "plainBytes": 80}
            manifest = {"revision": TARGET, "encrypted": True, "verified": True, "plainBytes": 80,
                        "database": "id_redesign_codexdaichong_prod", "plainSha256": "a" * 64, "cipherSha256": "b" * 64}
            path = folder / "manifest.json"
            path.write_text(json.dumps(manifest))
            self.assertEqual(recharge_core.verify_snapshot_receipt(TARGET, summary),
                             {"plainBytes": 80, "cipherSha256": "b" * 64})
            path.write_text(json.dumps({**manifest, "revision": BASE}))
            with self.assertRaisesRegex(remote.ReleaseError, "sealed_recharge_backup_not_verified"):
                recharge_core.verify_snapshot_receipt(TARGET, summary)

    @patch("release.require_redeem_presentation")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_workspace_release_requires_the_exact_reviewed_file_set(self, git, ancestor, approval):
        git.return_value = "\n".join(remote.REDEEM_PRESENTATION_FILES)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("redeemPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET)
        for extra in ("modules/recharge/codexdaichong/native-adapter.mjs", "deploy/recharge-core/Dockerfile"):
            git.return_value = "\n".join((*remote.REDEEM_PRESENTATION_FILES, extra))
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_workspace_progress_release_checks_only_the_reviewed_presentation(self, git, ancestor, approval):
        files = remote.WORKSPACE_PROGRESS_PRESENTATION_FILES
        git.return_value = "\n".join(files)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("workspaceProgressPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, "workspace-progress-20261113.json", files)
        git.return_value += "\nmodules/recharge/codexdaichong/gateway.mjs"
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_recharge_admin_workspace_release_requires_exact_scope(self, git, ancestor, approval):
        files = remote.WORKSPACE_PROGRESS_PRESENTATION_FILES
        manifest = release.ADMIN_WORKSPACE_MANIFEST_PATH
        git.return_value = "\n".join((*files, manifest))
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("rechargeAdminWorkspacePresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.ADMIN_WORKSPACE_MANIFEST, files)
        for changed in ((*files[:-1], manifest), (*files, manifest, "modules/recharge/codexdaichong/native-routing.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_password_release_requires_the_exact_approved_admin_script_change(self, git, ancestor, approval):
        files = remote.ACTION_PASSWORD_PRESENTATION_FILES
        manifest = release.ACTION_PASSWORD_MANIFEST_PATH
        git.return_value = "\n".join((*files, manifest))
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("actionPasswordPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.ACTION_PASSWORD_MANIFEST, files)
        for changed in ((manifest,), (*files, manifest, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_deferred_debug_inputs")
    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_password_release_with_pending_native_inputs_enforces_both_approvals(self, git, ancestor, assets, deferred):
        base = release.DEFERRED_DEBUG_BASE
        files = remote.ACTION_PASSWORD_PRESENTATION_FILES
        scope = {*files, release.ACTION_PASSWORD_MANIFEST_PATH, *release.DEFERRED_DEBUG_FILES}
        git.return_value = "\n".join(sorted(scope))
        assets.return_value = {"beforeAssetsSha256": "a" * 64, "assetsSha256": "b" * 64}
        self.assertEqual(release.require_website_scope(base, TARGET),
                         ("actionPasswordPresentation", {**assets.return_value,
                                                         "deferredNativeInputs": deferred.return_value}))
        assets.assert_called_once_with(base, TARGET, release.ACTION_PASSWORD_MANIFEST, files)
        deferred.assert_called_once_with(base, TARGET)
        for wrong_base, changed in ((BASE, scope), (base, scope | {"modules/recharge/codexdaichong/runtime.mjs"})):
            git.return_value = "\n".join(sorted(changed))
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(wrong_base, TARGET)
        git.return_value = "\n".join(sorted(scope))
        for flags, reason in (({"include_core": True}, "recharge_native_release_scope_mismatch"),
                              ({"include_adapter": True}, "recharge_adapter_release_scope_mismatch"),
                              ({"partner_api": True}, "partner_api_release_contains_unreviewed_native_inputs")):
            with self.assertRaisesRegex(RuntimeError, reason):
                release.require_website_scope(base, TARGET, **flags)
        self.assertEqual(assets.call_count, 1)
        self.assertEqual(deferred.call_count, 1)

    @patch("release.put_artifact", return_value={"sha256": "d" * 64})
    @patch("release.require_main")
    @patch("release.require_website_scope")
    @patch("release.remote")
    def test_password_release_can_change_admin_assets_while_deferring_native_inputs(self, remote_call, scope, main, put):
        candidate = b"approved admin.js change"
        digest = hashlib.sha256(candidate).hexdigest()
        before = {"components": {"app": {"revision": release.DEFERRED_DEBUG_BASE},
                                  "recharge-native": {"revision": BASE}},
                  "assetsSha256": "a" * 64, "freeBytes": 20 * 1024**3}
        assets = {"beforeAssetsSha256": before["assetsSha256"], "assetsSha256": digest}
        scope.return_value = ("actionPasswordPresentation", {
            **assets, "deferredNativeInputs": {"reviewedCommit": release.DEFERRED_DEBUG_MERGE,
                                               "assetsSha256": before["assetsSha256"]}})
        def dispatch(plan):
            if plan["operation"] == "preflight":
                self.assertIs(plan["adapter"], False)
                return "preflight", before
            self.assertEqual(plan["actionPasswordPresentation"], assets)
            self.assertTrue(release.DEFERRED_DEBUG_FILES <= plan["files"].keys())
            for forbidden in ("adapter", "rechargeCore", "rechargePartnerApi", "vendureRetryReceipt", "customerProgress"):
                self.assertNotIn(forbidden, plan)
            return "release", {"mainSha": TARGET, "appCanaryPassed": True, "actionPasswordPresentationVerified": True,
                "protectedComponentsUnchanged": True, "liveAssetsSha256": digest,
                "portableRecoveryBackup": {"sourceRevision": TARGET,
                                          "programSha256": plan["files"][release.BACKUP_OPERATION]}}
        remote_call.side_effect = dispatch
        with TemporaryDirectory() as directory, patch("release.OUTPUT", Path(directory)), redirect_stdout(io.StringIO()) as logs:
            (Path(directory) / f"independent-assets-{TARGET}.json").write_bytes(candidate)
            env = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "GITHUB_STEP_SUMMARY": str(Path(directory) / "summary")}
            with patch.dict(os.environ, env, clear=True):
                release.main()
        receipt = json.loads(logs.getvalue().splitlines()[-1])
        self.assertEqual(receipt["deferredNativeBuildInputs"]["nativeRevisionUnchanged"], BASE)
        self.assertEqual(receipt["deferredNativeBuildInputs"]["assetsSha256"], digest)
        put.reset_mock()
        remote_call.reset_mock()
        with patch.dict(os.environ, env | {"RELEASE_CUSTOMER_PROGRESS": "true"}, clear=True), \
                redirect_stdout(io.StringIO()), self.assertRaisesRegex(
                    RuntimeError, "deferred_native_inputs_live_baseline_mismatch"):
            release.main()
        put.assert_not_called()
        remote_call.assert_called_once_with({"operation": "preflight", "sha": TARGET, "adapter": False})

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_import_release_checks_the_adapter_and_shared_asset_inputs(self, git, ancestor, approval):
        git.return_value = remote.CARD_IMPORT_ASSET_SOURCE
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("cardImportPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, "card-import-20261113.json",
                                         remote.CARD_IMPORT_PRESENTATION_FILES)
        git.return_value += "\nmodules/recharge/codexdaichong/native-routing.mjs"
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_task_history_approval_cannot_include_changes_to_the_recharge_runtime(self, git, ancestor, approval):
        files = remote.TASK_HISTORY_PRESENTATION_FILES
        manifest = release.TASK_HISTORY_MANIFEST_PATH
        git.return_value = "\n".join((*files, manifest))
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("taskHistoryPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.TASK_HISTORY_MANIFEST, files)
        for changed in ((manifest,), (*files, manifest, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_subscription_invoice_release_requires_its_manifest_and_excludes_native_changes(self, git, ancestor, approval):
        files = remote.SUBSCRIPTION_INVOICE_PRESENTATION_FILES
        manifest = release.SUBSCRIPTION_INVOICE_MANIFEST_PATH
        git.return_value = "\n".join((*files, manifest))
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("subscriptionInvoicePresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.SUBSCRIPTION_INVOICE_MANIFEST, files)
        with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_core=True)
        for changed in ((manifest,), (*files, manifest, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_plan_ui_release_verifies_both_presentation_sources(self, git, ancestor, approval):
        files = remote.CARD_PLAN_PRESENTATION_FILES
        git.return_value = "\n".join(files)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("cardPlanPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, "card-plan-ui-20261114.json", files)
        for changed in (files[:1], (*files, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_number_release_only_accepts_exact_website_sources_and_manifest(self, git, ancestor, approval):
        files = remote.CARD_NUMBER_PRESENTATION_FILES
        approved = (*files, release.CARD_NUMBER_MANIFEST_PATH)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("cardNumberPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.CARD_NUMBER_MANIFEST, files)
        self.assertIn(release.CARD_NUMBER_MANIFEST_PATH, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_card_number_release_requires_verified_and_unmodified_mounted_asset_baseline(self):
        before, after = "a" * 64, "b" * 64
        mounted = {"available": True, "sha256": before, "bytes": 123}
        baseline = {"components": {}, "unitSha256": before, "gatewaySha256": before, "launchers": {},
                    "assetsSha256": before, "mountedAssets": mounted}
        plan = {"before": baseline, "cardNumberPresentation": {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(remote.CARD_NUMBER_PRESENTATION_FILES, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), "cardNumberPresentation")
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "e" * 64)
        for actual in ({"available": False}, mounted | {"sha256": "d" * 64}):
            different_mount = baseline | {"mountedAssets": actual}
            with self.assertRaisesRegex(remote.ReleaseError, "card_number_presentation_mount_mismatch"):
                remote.require_asset_digest(plan | {"before": different_mount}, after)
            with self.assertRaisesRegex(remote.ReleaseError, "card_number_presentation_mount_mismatch"):
                remote.check_baseline(different_mount, baseline,
                                      asset_mount_error=remote.PRESENTATION_MOUNT_ERRORS["cardNumberPresentation"])

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_first_paint_release_requires_exact_sources_and_manifest(self, git, ancestor, approval):
        files = remote.CARD_FIRST_PAINT_PRESENTATION_FILES
        approved = (*files, release.CARD_FIRST_PAINT_MANIFEST_PATH)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("cardFirstPaintPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.CARD_FIRST_PAINT_MANIFEST, files)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, (*approved, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)

    def test_card_first_paint_release_checks_digest_mount_and_exact_browser_assets(self):
        before, after = "a" * 64, "b" * 64
        files, routes = remote.PRESENTATION_SCOPES["cardFirstPaintPresentation"]
        approval = {"beforeAssetsSha256": before, "assetsSha256": after}
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, "cardFirstPaintPresentation": approval, "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), "cardFirstPaintPresentation")
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "a" * 64)
        self.assertEqual(routes, {"/admin.js", "/shell.js"})
        original = {route: {"body": "old"} for route in routes | {"/redeem"}}
        updated = original | {route: {"body": "new"} for route in routes}
        bundle = lambda assets: Mock(read_bytes=lambda:
            json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())
        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(original), bundle(updated | {"/redeem": {"body": "new"}}), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_redemption_card_import_release_accepts_only_its_exact_website_scope(self, git, ancestor, approval):
        files = remote.RECHARGE_REDEMPTION_CARD_IMPORT_FILES
        manifest = release.RECHARGE_REDEMPTION_CARD_IMPORT_MANIFEST_PATH
        protected = (*files, manifest)
        git.return_value = "\n".join(protected)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("rechargeRedemptionCardImportPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.RECHARGE_REDEMPTION_CARD_IMPORT_MANIFEST, files,
                                         added_files=(remote.CARD_IMPORT_PREVIEW_SOURCE,))
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, protected[1:], (*protected, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.git")
    @patch("release.subprocess.check_output")
    @patch("release.Path.read_bytes")
    def test_redemption_card_import_approval_checks_base_and_new_file_absence(self, read, content, git):
        assets, preview = remote.RECHARGE_REDEMPTION_CARD_IMPORT_FILES
        hashes = {value: hashlib.sha256(value.encode()).hexdigest() for value in ("old", "new", "preview")}
        approved = {"baseWebsiteSha": BASE, "beforeAssetsSha256": "a" * 64, "assetsSha256": "b" * 64,
                    "files": {assets: {"before": hashes["old"], "after": hashes["new"]},
                              preview: {"before": None, "after": hashes["preview"]}}}
        read.return_value = json.dumps(approved).encode()
        git.return_value = ""
        content.side_effect = [b"old", b"new", b"preview"]

        def verify():
            return release.require_presentation_approval(BASE, TARGET, release.RECHARGE_REDEMPTION_CARD_IMPORT_MANIFEST,
                                                         (assets, preview), added_files=(preview,))

        self.assertEqual(verify(), {key: value for key, value in approved.items() if key != "files"})
        git.assert_called_once_with("ls-tree", BASE, "--", preview)
        self.assertEqual([args.args[0][2] for args in content.call_args_list],
                         [f"{BASE}:{assets}", f"{TARGET}:{assets}", f"{TARGET}:{preview}"])
        content.side_effect = [b"old", b"new"]
        git.return_value = f"100644 blob {'1' * 40}\t{preview}"
        with self.assertRaisesRegex(RuntimeError, "recharge_presentation_source_mismatch"):
            verify()
        git.return_value = ""
        content.side_effect = [b"old", b"new", b"changed"]
        with self.assertRaisesRegex(RuntimeError, "recharge_presentation_source_mismatch"):
            verify()
        for modified in (approved | {"baseWebsiteSha": TARGET}, approved | {"files": {
                assets: {"before": None, "after": hashes["new"]}, preview: approved["files"][preview]}}):
            read.return_value = json.dumps(modified).encode()
            with self.assertRaisesRegex(RuntimeError, "recharge_presentation_approval_invalid"):
                verify()

    def test_redemption_card_import_release_checks_mounted_bundle_and_only_four_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "rechargeRedemptionCardImportPresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        approval = {"baseWebsiteSha": BASE, "beforeAssetsSha256": before, "assetsSha256": after}
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before},
                    "components": {"app": {"revision": BASE}}}
        plan = {"before": baseline, scope: approval, "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        for changed in (plan | {scope: approval | {"baseWebsiteSha": TARGET}}, plan | {"files": {}},
                        *(plan | {name: True} for name in ("rechargePartnerApi", "customerProgress", "vendureRetryReceipt"))):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
                remote.require_asset_digest(changed, after)
        self.assertEqual(routes, {"/redeem", "/workspace", "/admin", "/admin.js"})
        original = {route: {"body": "old"} for route in routes | {"/shell.js"}}
        updated = original | {route: {"body": "new"} for route in routes}
        bundle = lambda assets: Mock(read_bytes=lambda:
            json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())
        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for modified in (updated | {"/shell.js": {"body": "new"}}, updated | {"/redeem": original["/redeem"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(modified), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_recharge_peripheral_ui_release_accepts_only_its_exact_website_scope(self, git, ancestor, approval):
        files = remote.RECHARGE_PERIPHERAL_UI_CORE_FILES
        manifest = release.RECHARGE_PERIPHERAL_UI_MANIFEST_PATH
        protected = (*files, manifest)
        git.return_value = "\n".join(protected)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("rechargePeripheralUiPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.RECHARGE_PERIPHERAL_UI_MANIFEST,
                                         remote.RECHARGE_PERIPHERAL_UI_PRESENTATION_FILES,
                                         added_files=remote.RECHARGE_PERIPHERAL_UI_ADDED_FILES)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, protected[1:], (*protected, "modules/recharge/codexdaichong/native-adapter.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_recharge_peripheral_ui_release_checks_mounted_bundle_and_six_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "rechargePeripheralUiPresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        approval = {"baseWebsiteSha": BASE, "beforeAssetsSha256": before, "assetsSha256": after}
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before},
                    "components": {"app": {"revision": BASE}}}
        plan = {"before": baseline, scope: approval, "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        for changed in (plan | {scope: approval | {"baseWebsiteSha": TARGET}}, plan | {"files": {}},
                        *(plan | {name: True} for name in ("rechargePartnerApi", "customerProgress", "vendureRetryReceipt"))):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
                remote.require_asset_digest(changed, after)
        self.assertEqual(routes, {"/redeem", "/workspace", "/admin", "/admin.js", "/shell.js", "/shell.css"})
        original = {route: {"body": "old"} for route in routes | {"/subscription"}}
        updated = original | {route: {"body": "new"} for route in routes}
        bundle = lambda assets: Mock(read_bytes=lambda:
            json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())
        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for modified in (updated | {"/subscription": {"body": "new"}}, updated | {"/redeem": original["/redeem"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(modified), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_list_toolbar_release_requires_exact_sources_and_manifest(self, git, ancestor, approval):
        files = remote.CARD_LIST_TOOLBAR_PRESENTATION_FILES
        manifest = release.CARD_LIST_TOOLBAR_MANIFEST_PATH
        approved = (*files, manifest)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("cardListToolbarPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.CARD_LIST_TOOLBAR_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_card_list_toolbar_release_checks_mount_digest_and_exact_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "cardListToolbarPresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, scope: {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "d" * 64)
        self.assertEqual(routes, {"/admin", "/shell.css"})
        original = {route: {"body": "old"} for route in routes | {"/admin.js"}}
        updated = original | {route: {"body": "new"} for route in routes}

        def bundle(assets):
            return Mock(read_bytes=lambda: json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())

        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for changed in (updated | {"/admin.js": {"body": "new"}}, updated | {"/shell.css": original["/shell.css"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(changed), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_orbitcard_layout_release_requires_exact_sources_and_manifest(self, git, ancestor, approval):
        files = remote.ORBITCARD_LAYOUT_PRESENTATION_FILES
        manifest = release.ORBITCARD_LAYOUT_MANIFEST_PATH
        approved = (*files, manifest)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("orbitcardLayoutPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.ORBITCARD_LAYOUT_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_mobile_layout_accepts_only_reviewed_shell_assets(self, git, ancestor, approval):
        files = remote.MOBILE_LAYOUT_PRESENTATION_FILES
        manifest = release.MOBILE_LAYOUT_MANIFEST_PATH
        scope = "mobileLayoutPresentation"
        git.return_value = "\n".join((*files, manifest))
        self.assertEqual(release.require_website_scope(BASE, TARGET), (scope, approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.MOBILE_LAYOUT_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for switch in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{switch: True})
        for changed in (files, (files[0], manifest), (*files, manifest, release.CARD_IMPORT_ASSET_SOURCE)):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(remote.PRESENTATION_SCOPES[scope], (files, {"/shell.css", "/shell.js"}))
        self.assertIn(scope, remote.PRESENTATION_MOUNT_ERRORS)

    def test_orbitcard_layout_release_checks_mount_digest_and_exact_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "orbitcardLayoutPresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, scope: {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "d" * 64)
        self.assertEqual(routes, {"/admin", "/shell.css"})
        original = {route: {"body": "old"} for route in routes | {"/admin.js"}}
        updated = original | {route: {"body": "new"} for route in routes}

        def bundle(assets):
            return Mock(read_bytes=lambda: json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())

        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for changed in (updated | {"/admin.js": {"body": "new"}}, updated | {"/shell.css": original["/shell.css"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(changed), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_pool_limit_release_requires_exact_sources_and_manifest(self, git, ancestor, approval):
        files = remote.CARD_POOL_LIMIT_PRESENTATION_FILES
        manifest = release.CARD_POOL_LIMIT_MANIFEST_PATH
        approved = (*files, manifest)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("cardPoolLimitPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.CARD_POOL_LIMIT_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_card_pool_limit_release_checks_mount_digest_and_exact_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "cardPoolLimitPresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, scope: {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "d" * 64)
        self.assertEqual(routes, {"/admin", "/admin.js", "/shell.css"})
        original = {route: {"body": "old"} for route in routes | {"/style.css"}}
        updated = original | {route: {"body": "new"} for route in routes}

        def bundle(assets):
            return Mock(read_bytes=lambda: json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())

        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for changed in (updated | {"/style.css": {"body": "new"}}, updated | {"/admin.js": original["/admin.js"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(changed), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_pool_toggle_presentation_scope(self, git, ancestor, approval):
        files = remote.CARD_POOL_TOGGLE_PRESENTATION_FILES
        manifest = release.CARD_POOL_TOGGLE_MANIFEST_PATH
        approved = (*files, manifest)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("cardPoolTogglePresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.CARD_POOL_TOGGLE_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_card_pool_toggle_release_checks_mount_digest_and_exact_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "cardPoolTogglePresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, scope: {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "d" * 64)
        self.assertEqual(routes, {"/admin", "/admin.js"})
        original = {route: {"body": "old"} for route in routes | {"/style.css"}}
        updated = original | {route: {"body": "new"} for route in routes}

        def bundle(assets):
            return Mock(read_bytes=lambda: json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())

        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for changed in (updated | {"/style.css": {"body": "new"}}, updated | {"/admin.js": original["/admin.js"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(changed), routes)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_reuse_release_requires_native_and_exact_scope(self, git, ancestor):
        files = sorted(release.CARD_REUSE_NATIVE_SCOPE)
        git.return_value = "\n".join(files)
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        for flags in ({}, {"include_adapter": True}, {"include_core": True, "include_adapter": True}):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **flags)
        for changed in (files[1:], files + ["modules/recharge/codexdaichong/gateway.mjs"]):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_reuse_and_routing_release_requires_native_and_exact_scope(self, git, ancestor):
        files = sorted(release.CARD_REUSE_AND_ROUTING_NATIVE_SCOPE)
        git.return_value = "\n".join(files)
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        for flags in ({}, {"include_adapter": True}, {"include_core": True, "include_adapter": True}):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **flags)
        for changed in (files[1:], files + ["modules/recharge/codexdaichong/runtime.mjs"]):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_reuse_routing_and_health_release_requires_native_and_exact_scope(self, git, ancestor):
        files = sorted(release.CARD_REUSE_ROUTING_AND_HEALTH_NATIVE_SCOPE)
        git.return_value = "\n".join(files)
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        for flags in ({}, {"include_adapter": True}, {"include_core": True, "include_adapter": True}):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **flags)
        for changed in (files[1:], files + ["modules/recharge/codexdaichong/runtime.mjs"]):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_reuse_routing_health_and_canary_release_requires_native_and_exact_scope(self, git, ancestor):
        files = sorted(release.CARD_REUSE_ROUTING_HEALTH_AND_CANARY_NATIVE_SCOPE)
        git.return_value = "\n".join(files)
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True))
        for flags in ({}, {"include_adapter": True}, {"include_core": True, "include_adapter": True}):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **flags)
        for changed in (files[:-1], files + ["modules/recharge/codexdaichong/runtime.mjs"]):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_routing_startup_release_requires_native_and_exact_scope(self, git, ancestor):
        files = (
            "modules/recharge/codexdaichong/native-routing.mjs",
            "modules/recharge/codexdaichong/native-routing.test.mjs",
        )
        native_revision = "c" * 40
        native = {"identity": {"revision": native_revision, "running": True}, "imageLabelsVerified": True}
        git.return_value = "\n".join(files)
        self.assertIsNone(release.require_website_scope(BASE, TARGET, include_core=True, native_publication=native))
        self.assertEqual(ancestor.call_args_list, [call(BASE, TARGET), call(native_revision, TARGET)])
        self.assertEqual(git.call_args.args[:4], ("diff", "--name-only", native_revision, TARGET))
        with self.assertRaisesRegex(RuntimeError, "routing_startup_native_baseline_unverified"):
            release.require_website_scope(BASE, TARGET, include_core=True)
        for flags in ({}, {"include_adapter": True}, {"include_core": True, "include_adapter": True}):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, native_publication=native, **flags)
        for changed in (files[:1], files[1:], (*files, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_native_release_scope_mismatch"):
                release.require_website_scope(BASE, TARGET, include_core=True, native_publication=native)
        git.side_effect = diff_by_revision(
            "\n".join(files), "\n".join((*files, "modules/recharge/codexdaichong/runtime.mjs")), native_revision)
        with self.assertRaisesRegex(RuntimeError, "routing_startup_native_scope_mismatch"):
            release.require_website_scope(BASE, TARGET, include_core=True, native_publication=native)

    @patch("release.require_ancestor")
    @patch("release.git")
    def test_routing_startup_includes_only_the_published_manual_routing_inputs(self, git, _ancestor):
        site = release.ROUTING_STARTUP_MANUAL_SITE
        reviewed_native = release.ROUTING_STARTUP_PRIOR_NATIVE
        native = {"identity": {"revision": reviewed_native, "running": True}, "imageLabelsVerified": True}
        routing_changes = "\n".join(sorted(release.ROUTING_STARTUP_NATIVE_SCOPE))
        native_changes = "\n".join(sorted(release.MANUAL_ROUTING_SCOPE))
        git.side_effect = diff_by_revision(routing_changes, native_changes, reviewed_native)
        self.assertIsNone(release.require_website_scope(site, TARGET, include_core=True, native_publication=native))

        for other_site, other_native, other_changes in (
                (BASE, reviewed_native, native_changes),
                (site, "c" * 40, native_changes),
                (site, reviewed_native, native_changes + "\nmodules/recharge/codexdaichong/shell.js")):
            git.side_effect = diff_by_revision(routing_changes, other_changes, reviewed_native)
            publication = native | {"identity": {"revision": other_native, "running": True}}
            with self.assertRaisesRegex(RuntimeError, "routing_startup_native_scope_mismatch"):
                release.require_website_scope(other_site, TARGET, include_core=True, native_publication=publication)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_routing_startup_reuses_only_the_published_mobile_assets(self, git, _ancestor, approval):
        site = release.ROUTING_STARTUP_MOBILE_SITE
        native = {"identity": {"revision": release.ROUTING_STARTUP_PRIOR_NATIVE, "running": True},
                  "imageLabelsVerified": True}
        website_changes = "\n".join(sorted(release.ROUTING_STARTUP_NATIVE_SCOPE))
        native_changes = "\n".join(sorted(release.MANUAL_ROUTING_SCOPE |
            {*release.MOBILE_LAYOUT_PRESENTATION_FILES, release.MOBILE_LAYOUT_MANIFEST_PATH}))
        git.side_effect = diff_by_revision(website_changes, native_changes, release.ROUTING_STARTUP_PRIOR_NATIVE)
        self.assertEqual(release.require_website_scope(site, TARGET, include_core=True, native_publication=native),
                         ("routingStartupPublishedAssets", approval.return_value))
        approval.assert_called_once_with(release.ROUTING_STARTUP_MANUAL_SITE, site,
            release.MOBILE_LAYOUT_MANIFEST, release.MOBILE_LAYOUT_PRESENTATION_FILES)
        git.side_effect = diff_by_revision(
            website_changes, native_changes + "\nmodules/recharge/codexdaichong/shell.js",
            release.ROUTING_STARTUP_PRIOR_NATIVE)
        with self.assertRaisesRegex(RuntimeError, "routing_startup_native_scope_mismatch"):
            release.require_website_scope(site, TARGET, include_core=True, native_publication=native)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_card_reuse_limits_presentation_scope(self, git, ancestor, approval):
        files = remote.CARD_REUSE_LIMITS_PRESENTATION_FILES
        manifest = release.CARD_REUSE_LIMITS_MANIFEST_PATH
        approved = (*files, manifest)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("cardReuseLimitsPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.CARD_REUSE_LIMITS_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_card_reuse_limits_release_checks_mount_digest_and_exact_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "cardReuseLimitsPresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, scope: {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "d" * 64)
        self.assertEqual(routes, {"/admin", "/admin.js", "/shell.css"})
        original = {route: {"body": "old"} for route in routes | {"/style.css"}}
        updated = original | {route: {"body": "new"} for route in routes}

        def bundle(assets):
            return Mock(read_bytes=lambda: json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())

        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for changed in (updated | {"/style.css": {"body": "new"}}, updated | {"/admin.js": original["/admin.js"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(changed), routes)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_payment_mode_presentation_scope(self, git, ancestor, approval):
        files = remote.PAYMENT_MODE_PRESENTATION_FILES
        manifest = release.PAYMENT_MODE_MANIFEST_PATH
        approved = (*files, manifest)
        git.return_value = "\n".join(approved)
        self.assertEqual(release.require_website_scope(BASE, TARGET), ("paymentModePresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, release.PAYMENT_MODE_MANIFEST, files)
        self.assertIn(manifest, git.call_args.args)
        for flag in ("include_adapter", "include_core", "partner_api"):
            with self.assertRaises(RuntimeError):
                release.require_website_scope(BASE, TARGET, **{flag: True})
        for changed in (files, approved[1:], (*approved, "modules/recharge/codexdaichong/shell.js")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    def test_payment_mode_release_checks_mount_digest_and_exact_routes(self):
        before, after = "a" * 64, "b" * 64
        scope = "paymentModePresentation"
        files, routes = remote.PRESENTATION_SCOPES[scope]
        baseline = {"assetsSha256": before, "mountedAssets": {"available": True, "sha256": before}}
        plan = {"before": baseline, scope: {"beforeAssetsSha256": before, "assetsSha256": after},
                "files": dict.fromkeys(files, "c" * 64)}
        self.assertEqual(remote.require_asset_digest(plan, after), scope)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_mount_mismatch"):
            remote.require_asset_digest(plan | {"before": baseline | {"mountedAssets": {}}}, after)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
            remote.require_asset_digest(plan, "d" * 64)
        self.assertEqual(routes, {"/admin", "/admin.js", "/shell.css"})
        original = {route: {"body": "old"} for route in routes | {"/style.css"}}
        updated = original | {route: {"body": "new"} for route in routes}

        def bundle(assets):
            return Mock(read_bytes=lambda: json.dumps({"revision": remote.PINNED_UPSTREAM, "assets": assets}).encode())

        remote.verify_presentation_bundle(bundle(original), bundle(updated), routes)
        for changed in (updated | {"/style.css": {"body": "new"}}, updated | {"/admin.js": original["/admin.js"]}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
                remote.verify_presentation_bundle(bundle(original), bundle(changed), routes)
        self.assertIn(scope, remote.PRESENTATION_MOUNT_ERRORS)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_checkout_diagnostic_release_verifies_its_four_presentation_sources(self, git, ancestor, approval):
        files = remote.CHECKOUT_DIAGNOSTIC_PRESENTATION_FILES
        git.return_value = "\n".join(files)
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("checkoutDiagnosticPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, "checkout-diagnostic-20261114.json", files)
        for changed in (files[1:], (*files, "modules/recharge/codexdaichong/native-routing.mjs")):
            git.return_value = "\n".join(changed)
            with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
                release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.require_presentation_approval")
    @patch("release.require_ancestor")
    @patch("release.git")
    def test_table_actions_release_only_accepts_the_reviewed_stylesheet(self, git, ancestor, approval):
        git.return_value = remote.TABLE_ACTIONS_STYLESHEET
        self.assertEqual(release.require_website_scope(BASE, TARGET),
                         ("tableActionsPresentation", approval.return_value))
        approval.assert_called_once_with(BASE, TARGET, "card-pool-touch-20261114.json",
                                         (remote.TABLE_ACTIONS_STYLESHEET,))
        git.return_value += "\nmodules/recharge/codexdaichong/shell.js"
        with self.assertRaisesRegex(RuntimeError, "recharge_core_or_runtime_changed"):
            release.require_website_scope(BASE, TARGET)
        self.assertEqual(approval.call_count, 1)

    @patch("release.subprocess.check_output")
    @patch("release.Path.read_bytes")
    def test_presentation_approval_rejects_an_unreviewed_source_change(self, read, content):
        before = hashlib.sha256(b"old").hexdigest()
        after = hashlib.sha256(b"new").hexdigest()
        read.return_value = json.dumps({"beforeAssetsSha256": before, "assetsSha256": after,
                                        "files": {name: {"before": before, "after": after}
                                                  for name in remote.REDEEM_PRESENTATION_FILES}}).encode()
        content.side_effect = lambda args, **kwargs: b"old" if args[2].startswith(BASE) else b"new"
        self.assertEqual(release.require_redeem_presentation(BASE, TARGET),
                         {"beforeAssetsSha256": before, "assetsSha256": after})
        content.side_effect = lambda args, **kwargs: b"old" if args[2].startswith(BASE) else b"unexpected"
        with self.assertRaisesRegex(RuntimeError, "recharge_presentation_source_mismatch"):
            release.require_redeem_presentation(BASE, TARGET)

    def test_stage_keeps_default_asset_digest_check_and_verifies_opt_in(self):
        before, after = "a" * 64, "b" * 64
        plan = {"before": {"assetsSha256": before},
                "files": dict.fromkeys(remote.REDEEM_PRESENTATION_FILES, "c" * 64)}
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_assets_changed"):
            remote.require_asset_digest(plan, after)
        plan["redeemPresentation"] = {"beforeAssetsSha256": before, "assetsSha256": after}
        remote.require_asset_digest(plan, after)
        for changed in (plan | {"adapter": {"runtimeFiles": []}}, plan | {"files": {}},
                        plan | {"before": {"assetsSha256": "d" * 64}}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
                remote.require_asset_digest(changed, after)

    def test_security_canary_enrolls_a_factor_before_sensitive_actions(self):
        source = """  const login = await send('/api/local/auth/login', {method:'POST',body:credentials});
  assert.equal(login.status,200);
  const session = login.headers['set-cookie'][0].split(';')[0];
  await send('/api/local/auth/employees',{method:'POST',session,body:isolatedStaff});
"""
        configured = remote.wire_canary_authenticator(source)
        self.assertIn("assert.equal(JSON.parse(beforeSecurity.body).bound,false);", configured)
        self.assertIn("assert.equal(JSON.parse(verified.body).recentlyVerified,true);", configured)
        self.assertLess(configured.index("'/api/local/auth/security/confirm'"),
                        configured.index("'/api/local/auth/employees'"))
        self.assertEqual(remote.wire_canary_authenticator(configured), configured)
        with self.assertRaisesRegex(remote.ReleaseError, "isolated_login_contract_changed"):
            remote.wire_canary_authenticator("different login flow")
        confirmed = remote.wire_canary_business_confirmation(configured)
        self.assertEqual(remote.wire_canary_business_confirmation(source), confirmed)
        self.assertEqual(remote.wire_canary_business_confirmation(confirmed), confirmed)
        self.assertLess(confirmed.index("recentlyVerified,true"), confirmed.index("/app/deploy/website/check-business-action.mjs"))
        self.assertLess(confirmed.index("await confirmSyntheticBusinessAction("), confirmed.index("'/api/local/auth/employees'"))

    def test_card_details_canary_checks_only_the_authorized_field(self):
        legacy = "  assert.ok(!details.body.includes(cardNumber), 'old detail contract');\n"
        surrounding = "  assert.equal(details.status, 200);\n"
        reveal = "  assert.equal(revealed.status, 200);\n"
        configured = remote.wire_canary_card_details(surrounding + legacy + reveal)
        self.assertTrue(configured.startswith(surrounding))
        self.assertTrue(configured.endswith(reveal))
        self.assertIn("assert.ok(detailCardNumber === cardNumber,", configured)
        self.assertIn("order: { ...summary, card: maskedCard }", configured)
        self.assertNotIn(legacy, configured)
        self.assertEqual(remote.wire_canary_card_details(configured), configured)
        for invalid in ("other contract", legacy + legacy, configured + legacy,
                        configured.replace("=== cardNumber", "!== cardNumber")):
            with self.subTest(invalid=invalid):
                with self.assertRaisesRegex(remote.ReleaseError, "unexpected_card_details_canary"):
                    remote.wire_canary_card_details(invalid)

    def test_stages_active_website_launchers_and_switches_to_the_prepared_path(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            live = root / "releases" / BASE
            active = live / "operations-mailbox-public-20261112"
            active.mkdir(parents=True)
            (live / "source/frontend").mkdir(parents=True)
            (live / "source/frontend/index.html").write_text('<link href="./prototype.css?v=old">')
            tools_stream = '  cat "$CREDENTIALS_DIRECTORY/independent-online-tools"\n'
            launchers = {"run-app": f"sha={BASE}\nops=$release/{active.name}\n{tools_stream}",
                         "app-entry.mjs": ANALYTICS_LAUNCHER + "\n// active mailbox entry\n",
                         "check-app.mjs": "assert(index.includes('prototype.css?v=old'));\n"}
            for name, content in launchers.items():
                (active / name).write_text(content)
            dropin = root / "website.conf"
            dropin.write_text(f"[Service]\nExecStart=\nExecStart={active / 'run-app'} live\n")
            release_dir = root / "releases" / TARGET
            assets_name = f"independent-assets-{TARGET}.json"
            source_name = f"independent-source-{TARGET}.tar.gz"
            artifacts = {assets_name: b"{}", source_name: b"synthetic archive"}
            index = b'<link href="./prototype.css?v=new">'

            def digest(data):
                return hashlib.sha256(data).hexdigest()

            def run(args, **_options):
                if args[0] == "aws":
                    destination = Path(args[4])
                    destination.write_bytes(artifacts[destination.name])
                else:
                    frontend = Path(args[-1]) / "frontend"
                    frontend.mkdir()
                    (frontend / "index.html").write_bytes(index)

            plan = {"sha": TARGET, "files": {"frontend/index.html": digest(index)},
                    "before": {"components": {"app": {"revision": BASE}},
                               "assetsSha256": digest(artifacts[assets_name]),
                               "launchers": {name: digest(content.encode()) for name, content in launchers.items()}},
                    "artifacts": {name: {"bytes": len(data), "sha256": digest(data)}
                                  for name, data in artifacts.items()}}
            with patch.multiple(remote, ROOT=root, DROP=dropin, run=run,
                                mount_backup_monitoring=lambda content: content,
                                mount_storefront_admission=lambda content: content):
                _, operations = remote.stage(plan, release_dir)
                self.assertEqual(remote.website_release_dropin(dropin.read_text(), BASE, operations / "run-app"),
                                 f"[Service]\nExecStart=\nExecStart={operations / 'run-app'} live\n")
            self.assertEqual((operations / "run-app").read_text(), remote.normalize_tools_credential_stream(
                f"sha={TARGET}\nops=$release/operations\n{tools_stream}"))
            self.assertEqual((operations / "app-entry.mjs").read_text(),
                             remote.wire_storefront_visitors(launchers["app-entry.mjs"]))
            self.assertIn("prototype.css?v=new", (operations / "check-app.mjs").read_text())

    def test_rejects_unrecognized_or_multiple_website_start_commands(self):
        launcher = remote.ROOT / "releases" / BASE / "operations/run-app"
        for content in ("ExecStart=/usr/bin/other\n",
                        f"ExecStart={launcher} live\nExecStart=/usr/bin/other\n"):
            with self.assertRaisesRegex(remote.ReleaseError, "live_website_launcher_unrecognized"):
                remote.website_launcher(content, BASE)

    def test_table_actions_release_rejects_missing_source_proof_or_a_second_scope(self):
        before, after = "a" * 64, "b" * 64
        approval = {"beforeAssetsSha256": before, "assetsSha256": after}
        plan = {"before": {"assetsSha256": before}, "tableActionsPresentation": approval,
                "files": {remote.TABLE_ACTIONS_STYLESHEET: "c" * 64}}
        self.assertEqual(remote.require_asset_digest(plan, after), "tableActionsPresentation")
        for changed in (plan | {"files": {}}, plan | {"redeemPresentation": approval},
                        plan | {"adapter": {"runtimeFiles": []}}):
            with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_approval_mismatch"):
                remote.require_asset_digest(changed, after)

    def test_presentation_bundle_keeps_other_pages_and_upstream_identical(self):
        base = {name: {"body": "old"} for name in {*remote.REDEEM_PRESENTATION_ASSETS, "/redeem", "/admin"}}
        candidate = base | {name: {"body": "new"} for name in remote.REDEEM_PRESENTATION_ASSETS}
        bundle = lambda assets, revision=remote.PINNED_UPSTREAM: Mock(
            read_bytes=lambda: json.dumps({"revision": revision, "assets": assets}).encode())
        remote.verify_presentation_bundle(bundle(base), bundle(candidate), remote.REDEEM_PRESENTATION_ASSETS)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(base), bundle(candidate | {"/redeem": {"body": "changed"}}),
                                              remote.REDEEM_PRESENTATION_ASSETS)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(base), bundle(candidate, TARGET), remote.REDEEM_PRESENTATION_ASSETS)
        table_assets = remote.PRESENTATION_SCOPES["tableActionsPresentation"][1]
        remote.verify_presentation_bundle(bundle(base), bundle(base | {"/shell.css": {"body": "new"}}), table_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(base), bundle(candidate), table_assets)
        invoice_assets = remote.PRESENTATION_SCOPES["subscriptionInvoicePresentation"][1]
        previous = base | {"/subscription": {"body": "old"}}
        updated = previous | {"/subscription": {"body": "invoice"}}
        remote.verify_presentation_bundle(bundle(previous), bundle(updated), invoice_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(updated | {"/admin": {"body": "changed"}}),
                                              invoice_assets)
        card_assets = remote.PRESENTATION_SCOPES["cardImportPresentation"][1]
        previous = base | {"/admin.js": {"body": "old"}}
        changed = previous | {name: {"body": "new"} for name in card_assets}
        remote.verify_presentation_bundle(bundle(previous), bundle(changed), card_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(changed | {"/workspace": {"body": "new"}}),
                                              card_assets)
        card_plan_assets = remote.PRESENTATION_SCOPES["cardPlanPresentation"][1]
        remote.verify_presentation_bundle(bundle(previous), bundle(changed), card_plan_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(changed | {"/redeem": {"body": "new"}}),
                                              card_plan_assets)
        card_number_assets = remote.PRESENTATION_SCOPES["cardNumberPresentation"][1]
        self.assertEqual(card_number_assets, {"/admin", "/admin.js", "/shell.css"})
        remote.verify_presentation_bundle(bundle(previous), bundle(changed), card_number_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(changed | {"/workspace": {"body": "new"}}),
                                              card_number_assets)
        checkout_assets = remote.PRESENTATION_SCOPES["checkoutDiagnosticPresentation"][1]
        remote.verify_presentation_bundle(bundle(previous), bundle(changed), checkout_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(changed | {"/workspace": {"body": "new"}}),
                                              checkout_assets)
        password_assets = remote.PRESENTATION_SCOPES["actionPasswordPresentation"][1]
        password_candidate = previous | {"/admin.js": {"body": "one-hour confirmation"}}
        remote.verify_presentation_bundle(bundle(previous), bundle(password_candidate), password_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(
                bundle(previous), bundle(password_candidate | {"/subscription": {"body": "changed"}}), password_assets)
        task_history_assets = remote.PRESENTATION_SCOPES["taskHistoryPresentation"][1]
        task_history = previous | {path: {"body": "new"} for path in ("/admin", "/admin.js")}
        remote.verify_presentation_bundle(bundle(previous), bundle(task_history), task_history_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(task_history | {"/workspace": {"body": "new"}}),
                                              task_history_assets)
        admin_workspace_assets = remote.PRESENTATION_SCOPES["rechargeAdminWorkspacePresentation"][1]
        admin_workspace = previous | {path: {"body": "new"} for path in ("/admin", "/admin.js", "/shell.js", "/shell.css")}
        remote.verify_presentation_bundle(bundle(previous), bundle(admin_workspace), admin_workspace_assets)
        with self.assertRaisesRegex(remote.ReleaseError, "recharge_presentation_bundle_scope_mismatch"):
            remote.verify_presentation_bundle(bundle(previous), bundle(admin_workspace | {"/workspace": {"body": "new"}}),
                                              admin_workspace_assets)

    def test_ssm_payload_is_one_quoted_program(self):
        shell = release.script_for({"operation": "preflight", "sha": TARGET})
        self.assertTrue(shell.startswith("set -eu\npython3 - <<'ID_WEBSITE_RELEASE'\n"))
        body, end = shell.split("\n", 2)[2].rsplit("\nID_WEBSITE_RELEASE\n", 1)
        self.assertEqual(end, "")
        compile(body, "<ssm-release>", "exec")
        plan = {"operation": "release", "sha": TARGET,
                "files": {f"server/synthetic-module-{i}.mjs": hashlib.sha256(str(i).encode()).hexdigest()
                          for i in range(250)}}
        parameters = json.dumps({"commands": [release.script_for(plan)], "executionTimeout": ["600"]})
        self.assertLess(len(parameters.encode()), 48 * 1024)

    def test_ssm_program_roundtrips_the_full_plan_and_rejects_a_digest_mismatch(self):
        source = "import sys,json\ndef main(value):\n    global captured\n    captured=value\n"
        plan = {"operation": "inspect", "sha": TARGET, "text": "中文\n'\" $(synthetic) ID_WEBSITE_RELEASE"}
        with patch.object(release.Path, "read_text", return_value=source):
            shell = release.script_for(plan)
        body = shell.split("\n", 2)[2].rsplit("\nID_WEBSITE_RELEASE\n", 1)[0]
        namespace = {"__name__": "remote"}
        exec(compile(body, "<synthetic-ssm>", "exec"), namespace)
        self.assertEqual(namespace["captured"], plan)
        checksum = hashlib.sha256(namespace["program"]).hexdigest()
        rejected = {"__name__": "remote"}
        with self.assertRaisesRegex(RuntimeError, "release_program_digest_mismatch"):
            exec(compile(body.replace(checksum, "0" * 64), "<synthetic-ssm>", "exec"), rejected)
        self.assertNotIn("captured", rejected)

    @patch("remote.stage")
    @patch("remote.snapshot")
    def test_stops_before_staging_if_live_state_changed(self, snapshot, stage):
        before = {"components": {"app": {"revision": BASE}}, "unitSha256": "unit",
                  "gatewaySha256": "gateway", "assetsSha256": "assets", "launchers": {}}
        snapshot.return_value = before | {"unitSha256": "changed"}
        with self.assertRaisesRegex(remote.ReleaseError, "live_baseline_changed"):
            remote.release_website({"sha": TARGET, "before": before})
        stage.assert_not_called()

    def test_manual_workspace_uses_canonical_static_asset_urls_and_keeps_the_page_protected(self):
        files = ("frontend/native-workbench-prototype.mjs", "frontend/native-workbench-prototype.css",
                 "frontend/native-workbench-prototype.html")
        self.assertEqual([remote.website_asset_route(name, {}) for name in files],
                         ["/assets/native-workbench/prototype.mjs", "/assets/native-workbench/prototype.css", None])
        self.assertEqual(remote.website_asset_route("frontend/operations-prototype.js", {}),
                         "/operations-prototype.js")

    def test_website_readback_waits_for_the_restarting_container(self):
        container = {"Id": "synthetic", "Image": "image", "State": {"Running": True, "StartedAt": "now"},
                     "Config": {"Labels": {"org.opencontainers.image.revision": TARGET}}}
        plan = {"sha": TARGET, "before": {"components": {name: {"image": "image"} for name in remote.WEBSITE}}}
        with patch.object(remote, "inspect", side_effect=[remote.ReleaseError("container_metadata_read_failed")] +
                          [container] * len(remote.WEBSITE)), \
                patch.object(remote, "mount_matches", side_effect=RuntimeError("startup readback reached")), \
                patch.object(remote.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "startup readback reached"):
                remote.read_website(plan, Path("/synthetic"), Path("/synthetic/source"))
            sleep.assert_called_once_with(1)

    def test_website_readback_bounds_missing_containers_and_propagates_other_failures(self):
        with patch.object(remote, "inspect", side_effect=remote.ReleaseError("container_metadata_read_failed")), \
                patch.object(remote.time, "monotonic", side_effect=[0, 0, 66]), \
                patch.object(remote.time, "sleep") as sleep:
            with self.assertRaisesRegex(remote.ReleaseError, "website_or_sidecar_readback_failed"):
                remote.read_website({}, Path("/synthetic"), Path("/synthetic/source"))
            sleep.assert_called_once_with(1)
        with patch.object(remote, "inspect", side_effect=remote.ReleaseError("synthetic_permanent_failure")), \
                patch.object(remote.time, "sleep") as sleep:
            with self.assertRaisesRegex(remote.ReleaseError, "synthetic_permanent_failure"):
                remote.read_website({}, Path("/synthetic"), Path("/synthetic/source"))
            sleep.assert_not_called()

    @patch("remote.switch_adapter")
    @patch("remote.install_backup_monitoring")
    @patch("remote.adapter_canary", side_effect=remote.ReleaseError("adapter_canary_failed"))
    @patch("remote.canary")
    @patch("remote.stage", return_value=(Path("/stage/source"), Path("/stage/operations")))
    @patch("remote.snapshot")
    def test_adapter_canary_failure_prevents_production_switch(self, snapshot, stage, canary, adapter_canary,
                                                               install_backup_monitoring, switch_adapter):
        before = {"components": {"app": {"revision": BASE}}, "unitSha256": "unit",
                  "gatewaySha256": "gateway", "assetsSha256": "assets", "launchers": {},
                  "adapterUnit": {"commandSha256": "previous"}}
        snapshot.return_value = before
        plan = {"sha": TARGET, "before": before, "adapter": {"runtimeFiles": []}}
        with patch.object(remote, "check_native_recovery_source"), self.assertRaisesRegex(remote.ReleaseError, "adapter_canary_failed"):
            remote.release_website(plan)
        snapshot.assert_called_once_with(True)
        canary.assert_called_once_with(TARGET, Path("/stage/operations"))
        adapter_canary.assert_called_once_with(plan, *stage.return_value)
        install_backup_monitoring.assert_not_called()
        switch_adapter.assert_not_called()

    def test_website_canary_order_during_adapter_recovery_and_normal_release(self):
        import interrupted_cutover

        root = remote.ROOT / "releases"
        candidate = root / TARGET
        source, operations = candidate / "source", candidate / "operations"
        native, adapter = {"revision": "c" * 40}, {"revision": TARGET}
        baseline = {"components": {"app": {"revision": BASE}}, "unitSha256": "unit",
                    "gatewaySha256": "gateway", "assetsSha256": "assets", "launchers": {}}
        before_override = f"[Service]\nExecStart={root / BASE / 'operations/run-app'}\n"
        pending = Path("/isolated/app-before-switch.conf")
        drop = Mock(spec=Path)
        drop.read_text.return_value = before_override
        drop.stat.return_value.st_mode = 0o100644
        drop.with_name.return_value = pending
        live = {name: {"revision": TARGET} for name in remote.WEBSITE}

        scenarios = ((True, False, False), (True, True, False), (False, False, False),
                     (False, False, True), (False, True, True))
        for interrupted, canary_fails, manual in scenarios:
            with self.subTest(interrupted=interrupted, canary_fails=canary_fails, manual=manual):
                plan = {"sha": TARGET, "before": baseline, "adapter": {"runtimeFiles": []}, "files": {},
                        "artifacts": {}, "qualityRun": "123", "preflightCommand": "fixture"}
                if interrupted:
                    plan["interruptedRelease"] = {"native": native}
                if manual:
                    plan["manualWorkspace"] = {"routingAdapter": True}
                calls = Mock()
                calls.core.cutover.return_value = nullcontext(native)
                calls.core.receipt = {"native": native, "ingressResumed": True}
                calls.canary.return_value = False
                if canary_fails:
                    calls.canary.side_effect = remote.ReleaseError("isolated_app_canary_failed")
                calls.switch_adapter.return_value = adapter
                calls.read_website.return_value = live
                boundaries = (
                    patch.object(remote, "snapshot", return_value=baseline),
                    patch.object(remote, "stage", return_value=(source, operations)),
                    patch.object(remote, "check_native_recovery_source"),
                    patch.object(interrupted_cutover, "InterruptedCutover", return_value=calls.core),
                    patch.object(remote, "canary", calls.canary),
                    patch.object(remote, "adapter_canary", calls.adapter_canary),
                    patch.object(remote, "DROP", drop),
                    patch.object(Path, "is_file", lambda path: path == operations / "run-app"),
                    patch.object(remote.os, "access", return_value=True),
                    patch.object(remote, "require_main"),
                    patch.object(remote, "prepare_backup_recovery", return_value=nullcontext(lambda: {})),
                    patch.object(remote, "switch_adapter", calls.switch_adapter),
                    patch.object(remote, "install_backup_monitoring", calls.install_backup_monitoring),
                    patch.object(remote, "require_native_idle", calls.native_idle),
                    patch.object(remote, "upgrade_manual_workspace", calls.upgrade_workspace),
                    patch.object(remote, "check_manual_routing_options", calls.read_routing_options),
                    patch.object(remote, "check_manual_website_socket", calls.read_broker_socket),
                    patch.object(remote, "digest", return_value="unit"),
                    patch.object(remote, "write_new", calls.write),
                    patch.object(remote.os, "replace", calls.replace),
                    patch.object(remote, "run", calls.run),
                    patch.object(remote, "read_website", calls.read_website),
                    patch.object(remote, "read_backup_monitoring", return_value={}),
                    patch.object(remote, "inspect"),
                    patch.object(remote, "backup_resource_summary", return_value={}),
                    redirect_stdout(io.StringIO()),
                )
                with ExitStack() as stack:
                    for boundary in boundaries:
                        stack.enter_context(boundary)
                    if canary_fails:
                        with self.assertRaisesRegex(remote.ReleaseError, "isolated_app_canary_failed"):
                            remote.release_website(plan)
                    else:
                        receipt = remote.release_website(plan)
                        self.assertTrue(receipt["appCanaryPassed"])
                        if manual:
                            self.assertTrue(receipt["manualWorkspace"]["routingOptionsVerified"])
                            self.assertTrue(receipt["manualWorkspace"]["websiteBrokerVerified"])
                            self.assertTrue(receipt["nativeEngineUnchanged"])
                            self.assertTrue(receipt["otherProtectedComponentsUnchanged"])

                events = [actual[0] for actual in calls.mock_calls]
                if canary_fails:
                    self.assertEqual(events, (["core.prepare", "core.cutover", "switch_adapter", "canary"]
                                              if interrupted else ["canary"]))
                    calls.core.finish.assert_not_called()
                    calls.replace.assert_not_called()
                    calls.run.assert_not_called()
                elif interrupted:
                    self.assertEqual(events[:6], [
                        "core.prepare", "core.cutover", "switch_adapter", "canary", "core.require_paused",
                        "install_backup_monitoring",
                    ])
                    calls.switch_adapter.assert_called_once_with(plan, source, operations, native)
                    self.assertLess(events.index("read_website"), events.index("core.finish"))
                elif manual:
                    self.assertEqual(events[:7], ["canary", "adapter_canary", "install_backup_monitoring",
                                                  "native_idle", "upgrade_workspace", "switch_adapter",
                                                  "read_routing_options"])
                    self.assertLess(events.index("read_website"), events.index("read_broker_socket"))
                else:
                    self.assertEqual(events[:4], ["canary", "adapter_canary", "install_backup_monitoring", "switch_adapter"])
                    calls.core.prepare.assert_not_called()
                if not canary_fails:
                    calls.replace.assert_called_once_with(pending, drop)
                    calls.run.assert_any_call(["systemctl", "restart", remote.UNIT], timeout=55)

    def test_workspace_upgrade_requires_a_distinct_previous_version_and_successful_smoke(self):
        folder = remote.ROOT / "releases" / TARGET
        image = "sha256:" + "c" * 64
        plan = {"sha": TARGET, "manualWorkspace": {"imageId": image, "routingAdapter": True}}
        with patch.object(remote, "manual_host_command", side_effect=[
            {"started": True, "previousRevision": BASE}, {"renewalLifecycleVerified": True},
        ]) as command:
            remote.upgrade_manual_workspace(plan, folder)
            self.assertEqual(command.call_args_list, [call("upgrade", folder, image), call("smoke", folder, image)])
            self.assertEqual(plan["manualWorkspace"]["previousRevision"], BASE)
        with patch.object(remote, "manual_host_command", return_value={"started": True, "previousRevision": TARGET}):
            with self.assertRaisesRegex(remote.ReleaseError, "manual_workspace_upgrade_receipt_mismatch"):
                remote.upgrade_manual_workspace(plan, folder)

    def test_adapter_override_uses_exact_candidate_and_existing_native_runtime(self):
        image = "sha256:" + "c" * 64
        content = remote.adapter_override(TARGET, BASE, image)
        self.assertEqual(content.splitlines(), ["[Service]", "ExecStart=",
            f"ExecStart=/usr/bin/python3 {remote.ROOT}/releases/{TARGET}/source/deploy/recharge-core/run-recharge.py"
            f" adapter {TARGET} {BASE} {image}"])

    def test_payment_approval_recovery_requires_exact_revisions_and_running_images(self):
        components = {
            "app": {"revision": remote.PAYMENT_APPROVAL_RECOVERY_SITE},
            "recharge": {"revision": remote.PAYMENT_APPROVAL_RECOVERY_ADAPTER, "running": True,
                         "image": remote.PAYMENT_APPROVAL_RECOVERY_IMAGES["recharge"]},
            "recharge-native": {"revision": remote.PAYMENT_APPROVAL_RECOVERY_NATIVE, "running": True,
                                "image": remote.PAYMENT_APPROVAL_RECOVERY_IMAGES["recharge-native"]},
        }
        self.assertTrue(remote.is_payment_approval_recovery(components))
        for name, values in (("app", {"revision": TARGET}), ("recharge", {"image": "wrong"}),
                             ("recharge-native", {"running": False}), ("recharge-native", {"revision": TARGET})):
            self.assertFalse(remote.is_payment_approval_recovery(components | {name: components[name] | values}))
        with self.assertRaisesRegex(remote.ReleaseError, "adapter_runtime_identity_mismatch"):
            remote.adapter_unit_state(components)

        adapter = components["recharge"]
        override = remote.adapter_override(adapter["revision"], adapter["revision"], adapter["image"])
        start = override.splitlines()[-1].removeprefix("ExecStart=")
        command = ("{ path=/usr/bin/python3 ; argv[]=" + start +
                   " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=1 ; code=(null) ; status=0/0 }")
        labels = json.dumps({"org.id-business.upstream.revision": remote.PINNED_UPSTREAM,
                             "org.opencontainers.image.revision": adapter["revision"]}).encode()
        ports = {"NetworkSettings": {"Ports": {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "44579"}]}}}
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "adapter.conf"
            path.write_text(override)
            with patch.object(remote, "ADAPTER_DROP", path), patch.object(remote, "inspect", return_value=ports), \
                    patch.object(remote, "run") as run:
                # Simulate the root-owned drop-in without chmod or chown in the test runner.
                real_lstat = Path.lstat
                original = real_lstat(path)
                with patch.object(Path, "lstat", autospec=True, side_effect=lambda value: (
                        Mock(st_mode=original.st_mode, st_uid=0) if value == path else real_lstat(value))):
                    run.side_effect = [labels, b"active", command.encode()]
                    self.assertEqual(remote.adapter_unit_state(components, recovery=True)["overrideSha256"],
                                     remote.digest(path))
                    run.side_effect = [labels, b"active", command.replace(adapter["image"], "wrong").encode()]
                    with self.assertRaisesRegex(remote.ReleaseError, "payment_approval_recovery_adapter_mismatch"):
                        remote.adapter_unit_state(components, recovery=True)

    def test_payment_approval_recovery_checks_mode_even_if_old_cards_are_unhealthy(self):
        adapter = {"id": "fixture-adapter"}
        with patch.object(remote, "run") as run:
            run.side_effect = subprocess.CalledProcessError(1, [], b'{"paymentApprovalsReady":true,"automatic":false}')
            remote.require_manual_payment_approval(adapter)
            run.side_effect = None
            for output in (b'{"paymentApprovalsReady":true,"automatic":true}',
                           b'{"paymentApprovalsReady":false,"automatic":false}'):
                run.return_value = output
                with self.assertRaisesRegex(remote.ReleaseError, "payment_approval_recovery_requires_manual_mode"):
                    remote.require_manual_payment_approval(adapter)

    @patch("release.require_ancestor")
    @patch("release.is_payment_approval_recovery", return_value=True)
    @patch("release.git")
    def test_payment_approval_recovery_accepts_only_operational_changes(self, git, verified, ancestor):
        before = {"components": {}}
        scope = "\n".join(release.PAYMENT_APPROVAL_RECOVERY_CHANGES)
        git.side_effect = [scope, ""]
        release.require_payment_approval_recovery(before, TARGET)
        self.assertEqual(ancestor.call_count, 2)
        git.side_effect = [scope + "\nmodules/recharge/fake.mjs"]
        with self.assertRaisesRegex(RuntimeError, "payment_approval_recovery_scope_mismatch"):
            release.require_payment_approval_recovery(before, TARGET)
        git.side_effect = [scope, "deploy/recharge-core/Dockerfile"]
        with self.assertRaisesRegex(RuntimeError, "payment_approval_recovery_native_sources_changed"):
            release.require_payment_approval_recovery(before, TARGET)
        verified.return_value = False
        with self.assertRaisesRegex(RuntimeError, "payment_approval_recovery_baseline_changed"):
            release.require_payment_approval_recovery(before, TARGET)

    def test_adapter_unit_state_ignores_runtime_timestamps_across_daemon_reload(self):
        image = "sha256:" + "c" * 64
        components = {
            "recharge": {"image": image, "revision": BASE, "running": True},
            "recharge-native": {"image": image, "revision": BASE, "running": True},
        }
        prefix = f"{{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 /releases/{BASE}/run-recharge.py adapter {BASE} ; ignore_errors=no ; "
        before = f"{prefix}start_time=[Thu 2026-11-26 10:55:00 UTC] ; stop_time=[n/a] ; pid=1234 ; code=(null) ; status=0/0 }}\n"
        reloaded = f"{prefix}start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }}\n"
        changed = before.replace(f"adapter {BASE}", f"adapter {TARGET}")
        multiple = before.strip() + " ; " + reloaded.strip() + "\n"
        missing = Path("/nonexistent/id-adapter-dropin-check.conf")

        def read_state(command):
            labels = json.dumps({"org.id-business.upstream.revision": remote.PINNED_UPSTREAM,
                                 "org.opencontainers.image.revision": BASE}).encode()
            with patch.object(remote, "run", side_effect=[labels, b"active\n", command.encode()]), \
                    patch.object(remote, "inspect", return_value={"NetworkSettings": {"Ports": {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "44579"}]}}}), \
                    patch.object(remote, "ADAPTER_DROP", missing):
                return remote.adapter_unit_state(components)

        first = read_state(before)
        self.assertEqual(first, read_state(reloaded))
        self.assertNotEqual(first["commandSha256"], read_state(before.replace("ignore_errors=no", "ignore_errors=yes"))["commandSha256"])
        self.assertIsNone(first["overrideSha256"])
        for invalid in (changed, multiple):
            with self.assertRaisesRegex(remote.ReleaseError, "adapter_unit_launch_mismatch"):
                read_state(invalid)

    def test_runtime_mount_must_match_exact_readonly_source(self):
        source = Path("/opt/id-business-independent/releases") / TARGET / "source"
        mount = {"Source": str(source), "Destination": "/app", "RW": False}
        self.assertTrue(remote.mount_matches({"Mounts": [mount]}, source, "/app"))
        self.assertFalse(remote.mount_matches({"Mounts": [mount | {"RW": True}]}, source, "/app"))
        self.assertFalse(remote.mount_matches({"Mounts": [mount]}, source.parent, "/app"))

    def test_only_the_live_launcher_gets_the_readonly_monitor_mount(self):
        live = '  state=(--mount "type=bind,src=$formal/data,dst=/state")'
        canary = '  state=(--tmpfs "/state:rw,size=32m")'
        launcher = live + "\n" + canary
        result = remote.mount_backup_monitoring(launcher)
        self.assertIn(remote.MONITORING_MOUNT, result)
        self.assertIn(remote.MONITORING_ENV, result)
        self.assertTrue(result.endswith(canary))
        self.assertEqual(remote.mount_backup_monitoring(result), result)
        with self.assertRaisesRegex(remote.ReleaseError, "unexpected_backup_monitoring_launcher"):
            remote.mount_backup_monitoring(canary)

    def test_only_the_live_app_gets_the_private_admission_socket(self):
        live = '  state=(--mount "type=bind,src=$formal/data,dst=/state")'
        canary = '  state=(--tmpfs "/state:rw,size=32m")'
        result = remote.mount_storefront_admission(remote.mount_backup_monitoring(live + "\n" + canary))
        self.assertIn('state+=(-e "ID_VENDURE_ADMISSION_DIRECTORY=/state/vendure-admission")', result)
        self.assertTrue(result.endswith(canary))
        self.assertEqual(remote.mount_storefront_admission(remote.mount_backup_monitoring(result)), result)
        with self.assertRaisesRegex(remote.ReleaseError, "unexpected_storefront_admission_launcher"):
            remote.mount_storefront_admission(result + "\n" + remote.ADMISSION_ENV)

    def test_gateway_launcher_changes_only_its_source_and_mounts_the_admission_socket_readonly(self):
        before, target = "a" * 40, "b" * 40
        old = f"sha={before}\n" + vendure_admission.LAUNCHER_ANCHOR + "\n  node\n"
        new = vendure_admission.stage_launcher(old, before, target)
        self.assertIn(f"sha={target}\n", new)
        self.assertIn(vendure_admission.LAUNCHER_ANCHOR, new)
        self.assertIn('dst=/run/id-vendure-admission,readonly', new)
        self.assertIn('ID_VENDURE_ADMISSION_SOCKET=/run/id-vendure-admission/lookup.sock', new)
        self.assertTrue(new.endswith("\n  node\n"))
        with self.assertRaisesRegex(remote.ReleaseError, "gateway_launcher_changed"):
            vendure_admission.stage_launcher(new, target, before)
        self.assertEqual(vendure_admission.stage_launcher(new, target, before, refresh=True),
                         new.replace(f"sha={target}", f"sha={before}"))
        with self.assertRaisesRegex(remote.ReleaseError, "gateway_launcher_changed"):
            vendure_admission.stage_launcher(old, before, target, refresh=True)
        with self.assertRaisesRegex(remote.ReleaseError, "gateway_launcher_changed"):
            vendure_admission.stage_launcher(new.replace("readonly", "rw"), target, before, refresh=True)
        receipt = "c" * 64
        approved = vendure_admission.stage_launcher(new, target, before, refresh=True, retry_receipt=receipt)
        self.assertIn(f'"ID_VENDURE_RETRY_RECEIPT_SHA256={receipt}"', approved)
        self.assertEqual(vendure_admission.stage_launcher(approved, before, target, refresh=True, retry_receipt=receipt),
                         approved.replace(f"sha={before}", f"sha={target}"))
        with self.assertRaisesRegex(remote.ReleaseError, "gateway_retry_launcher_changed"):
            vendure_admission.stage_launcher(approved, before, target, refresh=True, retry_receipt="d" * 64)

    def test_gateway_refresh_reports_missing_or_unsafe_launcher_before_reading_the_queue(self):
        previous = "a" * 40
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            launcher = root / "releases" / previous / "operations/run-vendure"
            launcher.parent.mkdir(parents=True)
            drop = root / "vendure.conf"
            with patch.object(vendure_admission, "ROOT", root), patch.object(vendure_admission, "DROP", drop), \
                    patch.object(vendure_admission, "ready_socket"), patch.object(vendure_admission, "inspect"), \
                    patch.object(vendure_admission, "identity", return_value={"revision": previous}), \
                    patch.object(vendure_admission, "read_gateway"), \
                    patch.object(vendure_admission.sqlite3, "connect") as connect:
                drop.write_text("ExecStart=/unrelated/run-vendure\n")
                with self.assertRaisesRegex(remote.ReleaseError, "^gateway_service_launcher_mismatch$"):
                    vendure_admission.check_refresh_baseline(TARGET, None)

                drop.write_text(f"ExecStart={launcher}\n")
                with self.assertRaisesRegex(remote.ReleaseError, "^gateway_service_launcher_missing$"):
                    vendure_admission.check_refresh_baseline(TARGET, None)

                retained = root / "retained-launcher"
                retained.write_text("retained launcher\n")
                launcher.symlink_to(retained)
                with self.assertRaisesRegex(remote.ReleaseError, "^gateway_service_launcher_unsafe$"):
                    vendure_admission.check_refresh_baseline(TARGET, None)
                connect.assert_not_called()

    def test_gateway_worker_binding_stays_stable_when_the_same_worker_stops(self):
        started = (b"{ path=/operations/worker ; argv[]=/operations/worker --serve ; ignore_errors=no ; "
                   b"start_time=[Mon 2026-11-16] ; stop_time=[n/a] ; pid=451 ; code=(null) ; status=0/0 }\n")
        stopped = started.replace(b"stop_time=[n/a] ; pid=451 ; code=(null)",
                                  b"stop_time=[Mon 2026-11-16] ; pid=451 ; code=killed")

        def binding(command, launcher_digest="launcher"):
            with patch("vendure_admission.run", side_effect=[vendure_admission.UNIT.encode(), command]), \
                    patch("vendure_admission.digest", return_value=launcher_digest):
                return vendure_admission.worker_binding()

        self.assertEqual(binding(started), binding(stopped))
        self.assertNotEqual(binding(started), binding(stopped.replace(b"--serve", b"--changed")))
        self.assertNotEqual(binding(started), binding(stopped, "modified-launcher"))
        with self.assertRaisesRegex(remote.ReleaseError, "gateway_worker_command_ambiguous"):
            binding(started.strip() + b" ; " + stopped)

    def test_gateway_accepts_only_the_signed_single_pre_execution_failure(self):
        key = bytes(range(32))
        task_id = "11111111-1111-4111-8111-111111111111"

        def fingerprint(purpose, value):
            return hmac.new(key, (purpose + "\0" + value).encode(), hashlib.sha256).hexdigest()

        task = {"id": task_id, "codeRef": "code-reference", "status": "failed", "result": {
            "status": "failed", "evidenceRef": fingerprint("evidence", "codexdaichong:route:" + task_id)}}
        receipt = hashlib.sha256(task_id.encode()).hexdigest()
        db = Mock()

        def set_snapshot(tasks, valid=True, blocked_submissions=None):
            state = {"tasks": tasks}
            if blocked_submissions is not None:
                state["blockedSubmissions"] = blocked_submissions
            payload = json.dumps(state, separators=(",", ":"))
            purpose = "snapshot-with-blocked-submissions" if blocked_submissions else "snapshot"
            signature = fingerprint(purpose, json.dumps([3, payload], separators=(",", ":")))
            db.execute.return_value.fetchone.return_value = (3, payload, signature if valid else "e" * 64)

        with patch.object(vendure_admission, "run", return_value=key.hex().encode()):
            set_snapshot([task])
            vendure_admission.require_reviewed_receipt(db, receipt)
            set_snapshot([task], blocked_submissions=["a" * 64])
            vendure_admission.require_reviewed_receipt(db, receipt)
            with self.assertRaisesRegex(remote.ReleaseError, "gateway_retry_receipt_missing"):
                vendure_admission.require_reviewed_receipt(db, "f" * 64)
            for tasks, error in (
                ([task | {"upstreamJobId": "started"}], "gateway_retry_failure_not_confirmed"),
                ([task | {"result": {"status": "failed", "evidenceRef": "d" * 64}}],
                 "gateway_retry_failure_not_confirmed"),
                ([task, task | {"id": "a-second-attempt"}], "gateway_retry_code_has_other_attempt"),
            ):
                set_snapshot(tasks)
                with self.assertRaisesRegex(remote.ReleaseError, error):
                    vendure_admission.require_reviewed_receipt(db, receipt)
            set_snapshot([task], valid=False)
            with self.assertRaisesRegex(remote.ReleaseError, "gateway_retry_snapshot_mismatch"):
                vendure_admission.require_reviewed_receipt(db, receipt)

    def test_gateway_release_validates_before_cutover_and_returns_both_receipts(self):
        receipt = "e" * 64
        before = {key: None for key in (
            "components", "gatewaySha256", "unitSha256", "assetsSha256", "launchers", "monitoring")}
        plan = {"sha": TARGET, "before": before, "vendureRetryReceipt": receipt}
        release_dir = remote.ROOT / "releases" / TARGET
        staged = (release_dir / "source", release_dir / "operations")
        calls = Mock()
        calls.stage.return_value = staged
        calls.website.return_value = {"mainSha": TARGET}
        calls.gateway.return_value = {"gatewaySha": TARGET}
        with patch.object(remote, "snapshot", return_value=plan["before"]), \
                patch.object(remote, "stage", calls.stage), patch.object(remote, "release_website", calls.website), \
                patch.object(vendure_admission, "check_refresh_baseline", calls.baseline), \
                patch.object(vendure_admission, "cutover", calls.gateway):
            self.assertEqual(remote.release_with_optional_vendure_refresh(plan),
                             {"mainSha": TARGET, "vendureGateway": {"gatewaySha": TARGET}})
        self.assertEqual(calls.mock_calls, [
            call.stage(plan, release_dir), call.baseline(TARGET, receipt),
            call.website(plan, staged=staged), call.gateway(TARGET, release_dir, refresh=True, retry_receipt=receipt),
        ])

    def test_partner_api_wiring_preserves_existing_admission_and_reviewed_receipt(self):
        before, target = "a" * 40, "b" * 40
        old = f"sha={before}\n" + vendure_admission.LAUNCHER_ANCHOR + "\n  node\n"
        mounted = vendure_admission.stage_launcher(old, before, target)
        receipt = "c" * 64
        approved = vendure_admission.stage_launcher(mounted, target, before, refresh=True, retry_receipt=receipt)
        partner = vendure_admission.stage_launcher(approved, before, target, refresh=True, partner_api=True)
        self.assertIn('dst=/run/id-vendure-admission,readonly', partner)
        self.assertIn('dst=/run/id-vendure-admission/partner"', partner)
        self.assertEqual(partner.count(vendure_admission.PARTNER_ENV), 1)
        self.assertIn(f'ID_VENDURE_RETRY_RECEIPT_SHA256={receipt}', partner)
        self.assertEqual(vendure_admission.stage_launcher(partner, target, before, refresh=True, retry_receipt=receipt),
                         partner.replace(f"sha={target}", f"sha={before}"))
        live = '  state=(--mount "type=bind,src=$formal/data,dst=/state")'
        canary = '  state=(--tmpfs "/state:rw,size=32m")'
        admission = remote.mount_storefront_admission(remote.mount_backup_monitoring(live + "\n" + canary))
        enabled = remote.wire_partner_api(admission, True)
        self.assertIn(remote.PARTNER_API_ENV, enabled)
        self.assertEqual(remote.wire_partner_api(enabled, False), enabled)
        self.assertTrue(enabled.endswith(canary))

    def test_partner_ingress_requires_a_rejection_from_the_expected_api(self):
        def error(code, payload):
            return remote.urllib.error.HTTPError(
                f"https://{remote.SITE_HOST}/api/recharge/v1/config", code, "test", {}, io.BytesIO(json.dumps(payload).encode()))

        with patch.object(remote.urllib.request, "urlopen", side_effect=error(401, {"code": "invalid_api_key"})):
            remote.verify_partner_ingress()
        with patch.object(remote.urllib.request, "urlopen", side_effect=error(403, {"code": "forbidden"})):
            with self.assertRaisesRegex(remote.ReleaseError, "partner_api_ingress_not_verified"):
                remote.verify_partner_ingress()

    def test_gateway_refresh_restores_intake_only_before_switch_or_after_success(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        sha = "b" * 40
        with TemporaryDirectory(dir=runtime) as directory, patch.object(
                vendure_admission, "ADMISSION", Path(directory)), patch.object(
                vendure_admission, "UID", os.getuid()):
            marker = Path(directory) / "accept-submissions"
            marker.touch(mode=0o600)
            for failure_after_switch in (False, True):
                with self.assertRaisesRegex(remote.ReleaseError, "simulated_gate_failure"):
                    with vendure_admission.paused_submission_marker(sha, True) as progress:
                        self.assertFalse(marker.exists())
                        progress["switch_started"] = failure_after_switch
                        raise remote.ReleaseError("simulated_gate_failure")
                self.assertEqual(marker.exists(), not failure_after_switch)
            paused = Path(directory) / (".accept-submissions-paused-" + sha[:12])
            paused.rename(marker)
            with vendure_admission.paused_submission_marker(sha, True):
                self.assertFalse(marker.exists())
            self.assertTrue(marker.exists())
            self.assertFalse(paused.exists())

    def test_gateway_drain_fences_writers_and_preserves_tasks(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory:
            file = Path(directory) / vendure_admission.SQLITE_FILENAME
            writer = sqlite3.connect(file, timeout=0)
            try:
                writer.execute("CREATE TABLE vendure_recharge_isolated_state(id INTEGER, revision INTEGER, payload TEXT)")
                table = "vendure_recharge_isolated_state"
                writer.execute(f"INSERT INTO {table} VALUES(1, 3, ?)", ('{"tasks":[{"status":"succeeded"}]}',))
                writer.commit()
                with vendure_admission.lock_idle_queue(file) as retained:
                    self.assertEqual(retained, 1)
                    with self.assertRaisesRegex(sqlite3.OperationalError, "database is locked"):
                        writer.execute(f"UPDATE {table} SET payload = ''")
                writer.execute(f"UPDATE {table} SET payload = ?", ('{"tasks":[{"status":"running"}]}',))
                writer.commit()
                with self.assertRaisesRegex(remote.ReleaseError, "gateway_queue_not_idle"):
                    with vendure_admission.lock_idle_queue(file):
                        self.fail("active tasks must block the gateway cutover")
                self.assertEqual(json.loads(writer.execute(f"SELECT payload FROM {table}").fetchone()[0]),
                                 {"tasks": [{"status": "running"}]})
            finally:
                writer.close()

    @patch.object(vendure_admission, "inspect")
    @patch.object(vendure_admission, "read_idle_queue", side_effect=[(20, 0), (21, 0)])
    @patch.object(vendure_admission, "run")
    @patch.object(vendure_admission, "worker_binding", return_value=(b"original", "launcher-hash"))
    def test_worker_is_started_with_its_original_runtime_and_poll_observed(self, binding, run, queue, inspect):
        inspect.return_value = {"State": {"Running": True}, "Config": {"User": "993:992"}, "Image": "image",
                                "Mounts": [{"Destination": "/app", "Source": "/old/source", "RW": False}]}
        vendure_admission.resume_worker(binding.return_value, ("image", "993:992", "/old/source"), 0)
        run.assert_called_once_with(["systemctl", "start", vendure_admission.WORKER_UNIT], timeout=35)
        self.assertEqual(queue.call_count, 2)

    def test_mysql_projection_requires_the_verified_pair_and_exposes_only_times(self):
        captured = "20261111T073000Z"
        receipt = {
            "capturedAt": captured,
            "verifiedAt": "2026-11-11T07:30:04+00:00",
            "key": f"mysql/daily/independent-recharge/{captured}/{TARGET}/manifest.json",
            "cipherSha256": "a" * 64,
            "blobVersionId": "fixture-blob-version",
            "manifestVersionId": "fixture-manifest-version",
        }
        report = backup_monitoring.mysql_fields(receipt)
        self.assertEqual(set(report), {"capturedAt", "verifiedAt"})
        self.assertEqual(report["verifiedAt"] - report["capturedAt"], 4000)
        self.assertIsNone(backup_monitoring.mysql_fields(receipt | {"manifestVersionId": "null"}))
        self.assertIsNone(backup_monitoring.mysql_fields(receipt | {"verifiedAt": "2026-11-11T07:29:59+00:00"}))
        recovery = {"key": receipt["key"].removesuffix("manifest.json") + "recovery-state.idbackup",
                    "versionId": "fixture-capsule-version", "cipherSha256": "c" * 64, "cipherBytes": 4096}
        paired = receipt | {"recoveryStateStatus": "verified", "recoveryState": recovery}
        self.assertEqual(backup_monitoring.mysql_fields(paired), {
            **report, "recoveryStatus": "verified", "completeAt": report["capturedAt"]
        })
        partial = receipt | {"recoveryStateStatus": "capture_failed",
                             "lastCompleteCapturedAt": "20261111T070000Z",
                             "recoveryStateFailureStage": "services"}
        self.assertEqual(backup_monitoring.mysql_fields(partial), {
            **report, "recoveryStatus": "capture_failed", "recoveryStage": "services",
            "completeAt": report["capturedAt"] - 30 * 60_000
        })
        for invalid in ("20261111T080000Z", "20261131T070000Z", "20261111T073000Z"):
            self.assertNotIn("completeAt", backup_monitoring.mysql_fields(partial | {"lastCompleteCapturedAt": invalid}))
        self.assertNotIn("recoveryStage", backup_monitoring.mysql_fields(
            partial | {"recoveryStateFailureStage": "private source error"}))
        for changes in ({"key": "unrelated/recovery-state.idbackup"}, {"versionId": "null"},
                        {"cipherBytes": 0}, {"cipherBytes": True}, {"cipherSha256": "bad"}):
            self.assertEqual(backup_monitoring.mysql_fields(paired | {"recoveryState": recovery | changes})[
                "recoveryStatus"], "missing")

    def test_only_an_actively_scheduled_release_deferral_enters_retry_observation(self):
        service = {"LoadState": "loaded", "ActiveState": "activating", "SubState": "auto-restart",
                   "Result": "exit-code", "ExecMainStatus": "75"}
        self.assertTrue(backup_monitoring.release_retry_pending(service))
        for changes in ({"SubState": "failed"}, {"ActiveState": "failed"}, {"ExecMainStatus": "1"},
                        {"Result": "start-limit-hit"}, {"LoadState": "not-found"}):
            self.assertFalse(backup_monitoring.release_retry_pending(service | changes))

    def test_backup_resources_read_only_fixed_metadata_and_keep_unknown_memory_distinct(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory:
            root = Path(directory)
            formal = root / "formal"
            private = formal / "private"
            private.mkdir(parents=True)
            (private / "fixture.cred").write_text("synthetic-private-content")
            (formal / "data").mkdir()
            (formal / "data/local-business.sqlite").write_bytes(b"fixture")
            spool = root / "backups/scheduled-recharge"
            spool.mkdir(parents=True)
            (spool / "last-upload.json").write_text(json.dumps({"capturedAt": "20261118T073006Z",
                "verifiedAt": "synthetic-private-content", "recoveryStateStatus": "capture_failed",
                "recoveryStateFailureStage": "source", "wrappedKey": "synthetic-private-content"}))
            for folder in ("pending", ".capture-fixture"):
                (spool / folder).mkdir(parents=True)
                (spool / folder / "encrypted").write_bytes(b"blob")
            unit = b"MemoryPeak=18446744073709551615\nCPUUsageNSec=20\nExecMainStartTimestampMonotonic=30\n"

            def read_memory(path):
                self.assertEqual(str(path), "/proc/meminfo")
                return "MemTotal: 1024 kB\nMemAvailable: 768 kB\n"

            with patch.multiple(remote, ROOT=root, FORMAL=formal, run=Mock(return_value=unit)), \
                    patch.object(Path, "read_text", read_memory):
                report = remote.backup_resource_summary()
            self.assertEqual(report["hostMemoryBytes"]["MemAvailable"], 768 * 1024)
            self.assertIsNone(report["backupService"]["MemoryPeak"])
            self.assertEqual(report["lastUpload"]["capturedAt"], "20261118T073006Z")
            self.assertEqual(report["lastUpload"]["recoveryStateStatus"], "capture_failed")
            self.assertEqual(report["lastUpload"]["recoveryStateFailureStage"], "source")
            self.assertIsNone(report["lastUpload"]["verifiedAt"])
            self.assertEqual(report["backupService"]["CPUUsageNSec"], 20)
            self.assertEqual(report["spool"]["pending"], {"exists": True, "files": 1, "bytes": 4})
            self.assertEqual(report["spool"][".uploaded"], {"exists": False})
            self.assertEqual(report["spool"]["captureBytes"], 4)
            self.assertEqual(report["recoverySourceBytes"]["private"]["files"], 1)
            self.assertEqual(report["sqliteFileBytes"], 7)
            self.assertNotIn("synthetic-private-content", json.dumps(report))

    def test_native_recovery_source_is_verified_before_the_website_switch(self):
        class FixtureRecoveryError(RuntimeError):
            pass

        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        plan = {"before": {"components": {"recharge-native": {"revision": BASE}}}}
        verify = Mock()
        module = {"NATIVE_UNIT": "id-business-independent-recharge-native.service",
                  "RecoveryError": FixtureRecoveryError, "native_source_launcher": verify}
        with TemporaryDirectory(dir=runtime) as directory:
            root = Path(directory)
            with patch.multiple(remote, ROOT=root, run=Mock(return_value=b"captured-unit")), \
                    patch.object(remote.runpy, "run_path", return_value=module) as load:
                remote.check_native_recovery_source(plan, root / "source")
                verify.assert_called_once_with(root, BASE, b"captured-unit")
                verify.side_effect = FixtureRecoveryError("recovery_native_source_mismatch")
                with self.assertRaisesRegex(remote.ReleaseError, "recovery_native_source_mismatch"):
                    remote.check_native_recovery_source(plan, root / "source")
                load.reset_mock()
                remote.check_native_recovery_source(plan | {"rechargeCore": {"assetsSha256": "fixture"}}, root / "source")
                load.assert_not_called()

    def test_process_peak_reads_v1_v2_and_avoids_global_or_traversing_cgroups(self):
        files = {"/proc/123/status": "Name: private-content\nVmHWM: 8 kB\n",
                 "/proc/123/cgroup": "0::/system.slice/fixture\n",
                 "/sys/fs/cgroup/system.slice/fixture/memory.peak": "20480\n"}

        def read(path):
            if str(path) not in files:
                raise FileNotFoundError()
            return files[str(path)]

        with patch.object(Path, "read_text", read):
            self.assertEqual(remote.read_process_memory(123), {"rssPeakBytes": 8192, "cgroupPeakBytes": 20480})
            files["/proc/123/cgroup"] = "5:cpu,memory:/docker/fixture\n"
            files["/sys/fs/cgroup/memory/docker/fixture/memory.max_usage_in_bytes"] = "30720\n"
            self.assertEqual(remote.read_process_memory(123)["cgroupPeakBytes"], 30720)
            for value in ("0::/\n", "0::/../private\n"):
                files["/proc/123/cgroup"] = value
                self.assertIsNone(remote.read_process_memory(123)["cgroupPeakBytes"])
        self.assertNotIn("private-content", json.dumps(remote.read_process_memory(0)))

    def test_resource_window_records_only_owned_containers_and_preserves_zero_available_memory(self):
        snapshot_id, capsule_id = "a" * 12, "b" * 12
        rows = (snapshot_id + " id-recovery-snapshot-" + "c" * 16 + "\n" +
                capsule_id + " id-recovery-capsule-" + "d" * 16 + "\n" +
                "e" * 12 + " unrelated-container\n").encode()
        scans = iter([rows, b""])

        def command(args, **kwargs):
            if args[0] == "systemctl":
                return b"123\n"
            if args[:2] == ["docker", "ps"]:
                return next(scans)
            self.assertEqual(args[:2], ["docker", "inspect"])
            return b"456\n"

        measurements = [{"rssPeakBytes": value, "cgroupPeakBytes": value * 2} for value in (100, 20, 50, 120)]
        with patch.object(remote, "run", side_effect=command), \
                patch.object(remote, "read_process_memory", side_effect=measurements), \
                patch.object(Path, "read_text", side_effect=["MemAvailable: 0 kB\n", "MemAvailable: 64 kB\n"]), \
                patch.object(remote.time, "monotonic", side_effect=[0, 0, 1, 2]), \
                patch.object(remote.time, "sleep"):
            report = remote.observe_backup_resources(2)
        self.assertTrue(report["backupObserved"])
        self.assertTrue(report["peakObserved"])
        self.assertEqual(report["samples"], 2)
        self.assertEqual(report["minHostAvailableBytes"], 0)
        self.assertEqual(report["backupService"][0]["rssPeakBytes"], 120)
        self.assertEqual({row["role"] for row in report["containers"]}, {"snapshot", "capsule"})
        self.assertEqual(report["lastActiveContainers"], 0)
        with self.assertRaisesRegex(remote.ReleaseError, "invalid_backup_observation_window"):
            remote.observe_backup_resources(61)

    @patch("release.require_main")
    @patch("release.require_ancestor")
    @patch("release.remote", return_value=("command", {"synthetic": True}))
    def test_resource_window_is_available_only_in_the_readonly_operation(self, dispatch, ancestor, main):
        env = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "INSPECT_CANARY_SHA": BASE}
        with patch.dict(os.environ, env, clear=True), redirect_stdout(io.StringIO()):
            release.main(sample_backup_resources=True)
        self.assertEqual(dispatch.call_args.args[0], {"operation": "inspect", "sha": TARGET,
            "attemptSha": BASE, "sampleBackupResources": True})
        for change in ({"INSPECT_CANARY_SHA": ""}, {"RELEASE_RECHARGE_CORE": "true"},
                       {"RELEASE_CUSTOMER_PROGRESS": "true"}, {"INSPECT_RELEASE_COMMAND": "existing-command"}):
            dispatch.reset_mock()
            with patch.dict(os.environ, env | change, clear=True), self.assertRaisesRegex(
                    RuntimeError, "backup_observation_requires_readonly_inspection"):
                release.main(sample_backup_resources=True)
            dispatch.assert_not_called()

    @patch("release.require_main")
    @patch("release.require_ancestor")
    @patch("release.remote", return_value=("command", {}))
    def test_manual_workspace_inspection_never_stages_a_release(self, dispatch, ancestor, _main):
        env = {"RELEASE_SHA": TARGET, "QUALITY_RUN_ID": "123", "INSPECT_MANUAL_WORKSPACE_HOST": "true"}
        with patch.dict(os.environ, env, clear=True), redirect_stdout(io.StringIO()):
            release.main()
        dispatch.assert_called_once_with({"operation": "inspect-manual-workspace", "sha": TARGET})
        dispatch.reset_mock()
        with patch.dict(os.environ, env | {"INSPECT_CANARY_SHA": BASE}, clear=True), redirect_stdout(io.StringIO()):
            release.main()
        dispatch.assert_called_once_with({"operation": "inspect-manual-workspace", "sha": TARGET, "attemptSha": BASE})
        ancestor.assert_called_once_with(BASE, TARGET)
        for name in ("INSPECT_RELEASE_COMMAND", "RELEASE_RECHARGE_ADAPTER",
                     "RELEASE_RECHARGE_CORE", "VENDURE_RETRY_RECEIPT_SHA256", "RELEASE_RECHARGE_PARTNER_API",
                     "RELEASE_CUSTOMER_PROGRESS", "RESUME_INTERRUPTED_RELEASE"):
            dispatch.reset_mock()
            with patch.dict(os.environ, env | {name: "true"}, clear=True), self.assertRaisesRegex(
                    RuntimeError, "manual_workspace_inspection_requires_its_own_operation"):
                release.main()
            dispatch.assert_not_called()
        with patch.dict(os.environ, env, clear=True), self.assertRaisesRegex(
                RuntimeError, "manual_workspace_inspection_requires_its_own_operation"):
            release.main(sample_backup_resources=True)
        dispatch.assert_not_called()

    def test_readonly_inspection_shares_the_backup_lock_and_releases_remain_exclusive(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory:
            lock = Path(directory) / "release.lock"
            lock.touch()
            with patch.multiple(remote, LOCK=lock, require_main=Mock(), inspect_canary=Mock(return_value={}), snapshot=Mock(return_value={})), \
                    patch.object(remote.fcntl, "flock") as acquire, redirect_stdout(io.StringIO()):
                remote.main({"operation": "inspect", "sha": TARGET, "attemptSha": BASE, "sampleBackupResources": True})
                self.assertEqual(acquire.call_args.args[1], remote.fcntl.LOCK_SH | remote.fcntl.LOCK_NB)
                with patch("manual_workspace_preflight.summary", return_value={}) as inspect_host:
                    remote.main({"operation": "inspect-manual-workspace", "sha": TARGET})
                    inspect_host.assert_called_once_with()
                    self.assertEqual(acquire.call_args.args[1], remote.fcntl.LOCK_SH | remote.fcntl.LOCK_NB)
                remote.main({"operation": "preflight", "sha": TARGET})
                self.assertEqual(acquire.call_args.args[1], remote.fcntl.LOCK_EX | remote.fcntl.LOCK_NB)

    def test_recovery_receipt_limit_is_bounded_and_projection_stays_small(self):
        runtime = Path(__file__).resolve().parents[2] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=runtime) as directory:
            file = Path(directory) / "receipt.json"
            file.write_text(json.dumps({"fixture": "x" * 2048}))
            file.chmod(0o600)
            self.assertIsNone(backup_monitoring.read_receipt(file, os.geteuid()))
            self.assertIsNotNone(backup_monitoring.read_receipt(file, os.geteuid(), 16384))
            file.write_text(json.dumps({"fixture": "x" * 16384}))
            self.assertIsNone(backup_monitoring.read_receipt(file, os.geteuid(), 16384))

    def test_sheets_projection_uses_timestamped_worker_outcomes(self):
        verified = '{"status":"verified","writes":0,"rows":{"邮箱管理":1,"账号管理":2,"订单管理":3,"客户管理":4}}'
        retry = '{"status":"retry","code":"SHEETS_SYNC_FAILED"}'
        result = backup_monitoring.sheets_fields("\n".join([
            f"2026-11-12T03:04:00.500000000Z {retry}",
            f"2026-11-12T03:00:00.200000000Z {verified}",
            f"2026-11-12T03:02:00.300000000Z {retry}",
            '2026-11-12T03:05:00Z {"status":"verified","private":"fixture-only"}',
            '2026-11-12T03:06:00Z unrelated output',
        ]))
        self.assertEqual(result["at"] - result["verifiedAt"], 240_300)
        self.assertEqual(result["failures"], 2)
        self.assertEqual(set(result), {"at", "verifiedAt", "failures", "integrityFailure"})
        self.assertIsNone(backup_monitoring.sheets_fields('{"status":"verified"}'))
        recovered = backup_monitoring.sheets_fields(
            f"2026-11-12T03:02:00Z {retry}\n2026-11-12T03:04:00Z {verified}")
        self.assertEqual(recovered["verifiedAt"], recovered["at"])
        self.assertEqual(recovered["failures"], 0)
        mismatch = '{"status":"retry","code":"SHEETS_HEADER_MISMATCH"}'
        invalid_source = '{"status":"integrity-failed","code":"SHEETS_SOURCE_REPLACED"}'
        stale = backup_monitoring.sheets_fields(
            f"2026-11-12T03:00:00Z {verified}\n2026-11-12T03:02:00Z {mismatch}")
        self.assertEqual(stale["failures"], 1)
        self.assertTrue(stale["integrityFailure"])
        self.assertTrue(backup_monitoring.sheets_fields(
            f"2026-11-12T03:02:00Z {invalid_source}\n2026-11-12T03:04:00Z {retry}")["integrityFailure"])
        self.assertFalse(backup_monitoring.sheets_fields(
            f"2026-11-12T03:02:00Z {mismatch}\n2026-11-12T03:04:00Z {verified}")["integrityFailure"])

    def test_canary_diagnostic_outputs_only_recognized_indicators_and_locations(self):
        result = remote.canary_diagnostics("AssertionError [ERR_ASSERTION]: synthetic secret input\n"
                                           "at /ops/check-app.mjs:24:5\n"
                                           "prototype.css?v=20261111-confirmed-orders\n"
                                           "  actual: 'private-result-value',\n"
                                           "  operator: 'doesNotMatch'\n")
        self.assertEqual(result, {"indicators": ["assertion"], "frames": [["check-app.mjs", "24", "5"]],
                                  "assets": ["prototype.css?v=20261111-confirmed-orders"],
                                  "assertion": {"code": "ERR_ASSERTION", "operator": "doesNotMatch"}})
        result = remote.canary_diagnostics("AssertionError [ERR_ASSERTION]: private input\n"
                                           "  operator: 'private-operator'\n")
        self.assertEqual(result["assertion"], {"code": "ERR_ASSERTION"})

    def test_canary_checker_outline_masks_source_and_bounds_the_context(self):
        source = (
            "const panelResult = await send('/api/local/commerce?private-query', {method:'GET'}); // private-comment\n"
            "const sessionValue = \x60private-template\u0024{privateToken}\x60;\n"
            r"assert.doesNotMatch(panelResult.body, /private-regex:[0-9]{3}/g);" "\n"
            "assert.equal(panelResult.status, 418);\n"
            "const connection = 'private-literal';\n"
            "assert.equal(panelResult.headers, null);\n"
        )
        with TemporaryDirectory(dir=Path(__file__).parent) as directory:
            checker = Path(directory) / "check-app.mjs"
            checker.write_bytes(source.replace("\n", "\r\n").encode())
            frames = [["check-app.mjs", "3", "7"], ["app-entry.mjs", "71", "5"]]
            report = remote.canary_checker_outline(checker, frames)
            self.assertEqual(report["checkerSha256"], remote.digest(checker))
            self.assertEqual(report["checkerOutline"], [
                {"line": 1, "syntax": 'const <token> = await send("/api/local/commerce?<redacted>", {method:"GET"}); <comment>'},
                {"line": 2, "syntax": "const <token> = <template>;"},
                {"line": 3, "syntax": "assert.doesNotMatch(<token>.body, <regex>);"},
                {"line": 4, "syntax": "assert.equal(<token>.status, <number>);"},
                {"line": 5, "syntax": "const <token> = <string>;"},
            ])
            self.assertEqual(remote.canary_checker_outline(checker, frames[1:]), {})
            self.assertEqual(remote.canary_checker_outline(checker, [["check-app.mjs", "999999", "1"]]), {})
            checker.write_text("assert.equal(cards.card_number, '****1234');\n"
                               "assert.equal(cards.card_number, '1234567890123456');\n")
            self.assertEqual(remote.canary_checker_outline(
                checker, [["check-app.mjs", "1", "7"]]
            )["checkerOutline"], [
                {"line": 1, "syntax": "assert.equal(cards.card_number, <masked-pan>);"},
                {"line": 2, "syntax": "assert.equal(cards.card_number, <pan-like>);"},
            ])
            checker.write_bytes(b" " * 65537)
            self.assertEqual(remote.canary_checker_outline(checker, frames), {})

    @patch("remote.time.sleep")
    @patch("remote.subprocess.run")
    def test_canary_retries_mailbox_unavailable_once_and_requires_success(self, run, sleep):
        unavailable = "RelayError: Vendure 邮箱服务暂时不可用，请重试\n"
        for second_exit in (0, 1):
            with self.subTest(second_exit=second_exit), TemporaryDirectory(dir=Path(__file__).parent) as directory:
                ops = Path(directory)
                run.reset_mock()
                sleep.reset_mock()

                def canary_attempt(command, *, stdout, **kwargs):
                    self.assertEqual(command[-2:], [str(ops / "run-app"), "canary"])
                    if stdout.name.endswith(remote.CANARY_LOG):
                        stdout.write(unavailable.encode())
                        return Mock(returncode=1)
                    return Mock(returncode=second_exit)

                run.side_effect = canary_attempt
                if second_exit:
                    with self.assertRaisesRegex(remote.ReleaseError, "isolated_app_canary_failed"):
                        remote.canary(TARGET, ops)
                else:
                    self.assertTrue(remote.canary(TARGET, ops))
                self.assertEqual(run.call_count, 2)
                self.assertNotEqual(run.call_args_list[0].args[0][4], run.call_args_list[1].args[0][4])
                self.assertLessEqual(run.call_args_list[1].kwargs["timeout"], run.call_args_list[0].kwargs["timeout"])
                self.assertTrue((ops / remote.CANARY_RETRY_LOG).is_file())
                sleep.assert_called_once_with(30)
        self.assertEqual(remote.canary_diagnostics(unavailable)["indicators"], ["vendure_mailbox_unavailable"])

    @patch("remote.subprocess.run")
    def test_canary_does_not_retry_mailbox_authorization_or_page_assertion(self, run):
        for error in ("RelayError: Vendure 邮箱授权无效或权限不足", "AssertionError: page assertion"):
            with self.subTest(error=error), TemporaryDirectory(dir=Path(__file__).parent) as directory:
                ops = Path(directory)
                run.reset_mock()

                def canary_failure(command, *, stdout, **kwargs):
                    stdout.write(error.encode())
                    return Mock(returncode=1)

                run.side_effect = canary_failure
                with self.assertRaisesRegex(remote.ReleaseError, "isolated_app_canary_failed"):
                    remote.canary(TARGET, ops)
                run.assert_called_once()
                self.assertFalse((ops / remote.CANARY_RETRY_LOG).exists())

    def test_canary_uses_exact_target_versions_and_keeps_other_assertions(self):
        old = '<link href="./prototype.css?v=old"><script src="./subscription-management.js?v=old"></script>'
        new = '<link href="./prototype.css?v=new"><script src="./subscription-management.js?v=new"></script>'
        check = ("assert(index.includes('prototype.css?v=old'));\n"
                 r"assert.match(index, /subscription-management\.js\?v=old/);" "\n"
                 "assert(index.includes('overview-prototype.css?v=old'));\n"
                 "assert.equal(response.status, 200);")
        expected = check.replace("'prototype.css?v=old'", "'prototype.css?v=new'") \
            .replace(r"subscription-management\.js\?v=old", r"subscription-management\.js\?v=new")
        self.assertEqual(remote.update_canary_asset_refs(check, old, new), expected)

    def test_canary_repairs_inherited_stale_versions_when_the_index_is_unchanged(self):
        index = '<script src="./prototype.js?v=20261116-loading-layout"></script>'
        stale = ("assert(index.includes('prototype.js?v=20261114-business-recovery'));\n"
                 r"assert.match(index, /prototype\.js\?v=20261114-business-recovery/);" "\n"
                 "assert(index.includes('overview-prototype.js?v=20261114-business-recovery'));\n"
                 "assert.equal(response.status, 200);")
        expected = stale.replace("'prototype.js?v=20261114-business-recovery'",
                                 "'prototype.js?v=20261116-loading-layout'") \
            .replace(r"prototype\.js\?v=20261114-business-recovery", r"prototype\.js\?v=20261116-loading-layout")
        actual = remote.update_canary_asset_refs(stale, index, index)
        self.assertEqual(actual, expected)
        self.assertEqual(remote.update_canary_asset_refs(actual, index, index), expected)


if __name__ == "__main__":
    unittest.main()
