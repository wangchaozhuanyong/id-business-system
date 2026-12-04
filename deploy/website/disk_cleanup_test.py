import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import disk_cleanup


SHA_A = "a" * 40
SHA_B = "b" * 40
SHA_C = "c" * 40
SHA_D = "d" * 40
SHA_OLD = "e" * 40
SHA_FAILED_DOC = "52a5f810" + "0" * 32

IMG_APP = "sha256:" + "1" * 64
IMG_NATIVE = "sha256:" + "2" * 64
IMG_MANUAL = "sha256:" + "3" * 64
IMG_NODE = "sha256:" + "4" * 64
IMG_MAILBOX = "sha256:" + "5" * 64
IMG_DANGLING = "sha256:" + "6" * 64
IMG_OLD_TAGGED = "sha256:" + "7" * 64


def completed(args, returncode=0, stdout="", stderr=""):
    return subprocess.CompletedProcess(args, returncode, stdout=stdout, stderr=stderr)


class DiskCleanupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.root = self.base / "opt/id-business-independent"
        self.formal = self.root / "formal"
        self.systemd = self.base / "etc/systemd/system"
        self.manual_cfg = self.base / "etc/id-manual-desktop/worker.json"
        self.manual_state = self.base / "var/lib/id-manual-desktop"
        self.var_log = self.base / "var/log"
        self.docker_dir = self.base / "var/lib/docker"
        self.tmp_dir = self.base / "tmp"
        for directory in (
            self.formal / "operations",
            self.formal / "recharge-data/debug_screenshots",
            self.root / "backups/recharge-core-old",
            self.root / "releases" / SHA_A / "operations",
            self.root / "releases" / SHA_B / "operations",
            self.root / "releases" / SHA_OLD / "native-build",
            self.root / "releases" / SHA_OLD / "artifacts",
            self.root / "releases" / SHA_OLD / "source",
            self.root / "releases" / SHA_FAILED_DOC / "operations",
            self.root / "releases" / "custom-keep",
            self.systemd / "id-business-independent-app.service.d",
            self.manual_cfg.parent,
            self.manual_state / "releases" / SHA_C,
            self.var_log,
            self.docker_dir / "containers/abc123def456",
            self.tmp_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)
        self.lock = self.formal / ".application-release.lock"
        self.lock.write_text("", encoding="utf-8")
        (self.formal / "node-image-id").write_text(IMG_NODE + "\n", encoding="utf-8")
        (self.formal / "operations/mailbox-node-image-id").write_text(IMG_MAILBOX + "\n", encoding="utf-8")
        (self.formal / "operations/run-vendure-worker").write_text(
            f'#!/bin/bash\nexec docker run --mount "type=bind,src={self.root}/releases/{SHA_D}/source,dst=/app,readonly" img\n',
            encoding="utf-8",
        )
        self.manual_cfg.write_text(
            json.dumps({"image": IMG_MANUAL, "root": f"{self.manual_state}/releases/{SHA_C}"}),
            encoding="utf-8",
        )
        (self.systemd / "id-business-independent-app.service.d/90-current-release.conf").write_text(
            f"[Service]\nExecStart={self.root}/releases/{SHA_A}/operations/run-app live\n",
            encoding="utf-8",
        )
        (self.root / "releases" / SHA_A / "operations/release.receipt.json").write_text(
            json.dumps({"mainSha": SHA_A, "previousWebsiteSha": SHA_B}),
            encoding="utf-8",
        )
        (self.root / "releases" / SHA_OLD / "artifacts" / f"independent-manual-image-{SHA_OLD}.tar.gz").write_bytes(
            b"x" * 2048
        )
        (self.docker_dir / "containers/abc123def456/abc123def456-json.log").write_bytes(b"0" * 32)

    def tearDown(self):
        self.temp.cleanup()

    def _patch_paths(self):
        return patch.multiple(
            disk_cleanup,
            ROOT=self.root,
            FORMAL=self.formal,
            LOCK=self.lock,
            SYSTEMD_DIR=self.systemd,
            MANUAL_CONFIG=self.manual_cfg,
            MANUAL_STATE=self.manual_state,
            VAR_LOG=self.var_log,
            TMP_DIR=self.tmp_dir,
            DOCKER_DIR=self.docker_dir,
        )

    def test_host_command_roundtrip_and_digest_verification(self):
        cmd = disk_cleanup.host_command(report_only=True)
        self.assertIn("disk_cleanup_digest_mismatch", cmd)
        self.assertIn("--report-only", cmd)
        # Running the packed command unmodified enters host_main and fails cleanly without host lock.
        proc = subprocess.run(
            ["/bin/sh", "-c", cmd],
            capture_output=True,
            text=True,
            env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "LC_ALL": "C"},
            timeout=10,
        )
        self.assertEqual(proc.returncode, 1)
        self.assertIn("release_lock_missing", proc.stderr)

        # Flip one hex char inside the sha256 literal in the command.
        import re
        bad_cmd = re.sub(r"([a-f0-9]{64})", lambda m: ("1" if m[1][0] == "0" else "0") + m[1][1:], cmd, count=1)
        bad = subprocess.run(
            ["/bin/sh", "-c", bad_cmd],
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("disk_cleanup_digest_mismatch", bad.stderr)

    def test_acquire_release_lock_modes_and_busy_or_symlink(self):
        symlink_lock = self.formal / ".symlink-lock"
        symlink_lock.symlink_to(self.lock)
        with self.assertRaisesRegex(RuntimeError, "release_lock_missing"):
            with disk_cleanup.acquire_release_lock(symlink_lock):
                pass

        with self.lock.open("r", encoding="utf-8") as held:
            fcntl.flock(held.fileno(), fcntl.LOCK_SH | fcntl.LOCK_NB)
            try:
                # Shared report-only lock succeeds concurrently with another shared lock.
                with disk_cleanup.acquire_release_lock(self.lock, exclusive=False, wait_seconds=0):
                    pass
                # Exclusive cleanup lock fails when shared lock is held past wait_seconds.
                with self.assertRaisesRegex(RuntimeError, "application_release_lock_busy"):
                    with disk_cleanup.acquire_release_lock(self.lock, exclusive=True, wait_seconds=0):
                        pass
            finally:
                fcntl.flock(held.fileno(), fcntl.LOCK_UN)

    def test_protected_references_and_inventory_classification(self):
        containers = [
            {
                "Name": "/id-business-independent-app",
                "State": {"Running": True, "Status": "running"},
                "Image": IMG_APP,
                "Config": {"Labels": {"org.opencontainers.image.revision": SHA_A}, "Env": ["SECRET=do_not_print"]},
                "Mounts": [{"Source": f"/opt/id-business-independent/releases/{SHA_A}/assets.json"}],
            },
            {
                "Name": "/id-business-independent-recharge-native",
                "State": {"Running": False, "Status": "exited"},
                "Image": IMG_NATIVE,
                "Config": {"Labels": {"org.opencontainers.image.revision": SHA_B}},
                "Mounts": [],
            },
        ]

        def fake_run(args, timeout=25):
            if args[:3] == ["docker", "ps", "-a"]:
                return completed(args, stdout=("1" * 64) + "\n" + ("2" * 64) + "\n")
            if args[:2] == ["docker", "inspect"]:
                return completed(args, stdout=json.dumps(containers))
            if args[:2] == ["systemctl", "list-units"]:
                return completed(args, stdout="id-business-independent-vendure-worker.service loaded active running\n")
            if args[:2] == ["systemctl", "list-unit-files"]:
                return completed(args, stdout="id-business-independent-app.service enabled\n")
            if args[:2] == ["systemctl", "show"]:
                if args[-1] == "id-business-independent-vendure-worker.service":
                    return completed(
                        args,
                        stdout=f"{{ path=/bin/bash ; argv[]=/bin/bash {self.formal}/operations/run-vendure-worker ; }}",
                    )
                return completed(args, stdout="")
            if args[:3] == ["docker", "image", "ls"] and "-f" in args:
                return completed(args, stdout=IMG_DANGLING + "\n")
            if args[:3] == ["docker", "image", "ls"]:
                rows = "\n".join([
                    f"{IMG_APP}\tid-app:latest\t1.2GiB\t2026-12-01 10:00:00",
                    f"{IMG_OLD_TAGGED}\tid-business-independent-recharge:{SHA_OLD}\t4.05GB\t2026-11-20 10:00:00",
                    f"{IMG_DANGLING}\t<none>:<none>\t500MiB\t2026-11-19 10:00:00",
                ])
                return completed(args, stdout=rows + "\n")
            return completed(args, stdout="")

        with self._patch_paths(), patch.object(disk_cleanup, "run_cmd", side_effect=fake_run):
            refs = disk_cleanup.collect_protected_references()
            for expected_sha in (SHA_A, SHA_B, SHA_C, SHA_D):
                self.assertIn(expected_sha, refs["shas"])
            self.assertNotIn(SHA_OLD, refs["shas"])
            for expected_img in (IMG_APP, IMG_NATIVE, IMG_MANUAL, IMG_NODE, IMG_MAILBOX):
                self.assertIn(expected_img, refs["images"])
            self.assertNotIn(IMG_OLD_TAGGED, refs["images"])
            self.assertNotIn(IMG_DANGLING, refs["images"])

            images = disk_cleanup.collect_docker_images(refs["images"])
            by_id = {row["id"]: row for row in images["images"]}
            self.assertEqual(by_id[IMG_APP]["status"], "PROTECTED")
            self.assertEqual(by_id[IMG_OLD_TAGGED]["status"], "UNREFERENCED")
            self.assertEqual(by_id[IMG_DANGLING]["status"], "DANGLING")

            releases = disk_cleanup.collect_releases_inventory(refs["shas"])
            rel_by_name = {row["sha"]: row for row in releases}
            self.assertTrue(rel_by_name[SHA_A]["protected"])
            self.assertTrue(rel_by_name[SHA_B]["protected"])
            self.assertTrue(rel_by_name[SHA_FAILED_DOC]["protected"])
            self.assertTrue(rel_by_name["custom-keep"]["protected"])
            self.assertIn("unrecognized_dir_name", rel_by_name["custom-keep"]["reasons"])
            self.assertFalse(rel_by_name[SHA_OLD]["protected"])
            self.assertEqual(rel_by_name[SHA_OLD]["manualImageTarBytes"], 2048)

    def test_render_report_only_and_safe_cleanup_modes(self):
        calls = []

        def fake_run(args, timeout=25):
            calls.append(list(args))
            if args[:2] == ["df", "-h"]:
                return completed(args, stdout="Filesystem Size Used Avail Use% Mounted on\n/dev/nvme0n1p1 64G 53G 12G 83% /\n")
            if args[:3] == ["docker", "system", "df"]:
                return completed(args, stdout="TYPE TOTAL ACTIVE SIZE RECLAIMABLE\nImages 5 2 10GB 6GB (60%)\n")
            if args[:2] == ["du", "-x"]:
                return completed(args, stdout=f"4096\t{args[-1]}\n")
            if args[:3] == ["docker", "image", "ls"] and "-f" in args:
                return completed(args, stdout="")
            if args[:3] == ["docker", "image", "ls"]:
                return completed(args, stdout="")
            if args[:2] == ["docker", "ps"]:
                return completed(args, stdout="")
            if args[:2] == ["journalctl", "--disk-usage"]:
                return completed(args, stdout="Archived and active journals take up 128.0M in the file system.\n")
            if args[:3] == ["docker", "image", "prune"]:
                return completed(args, stdout="Total reclaimed space: 512MB\n")
            if args[:2] == ["journalctl", "--vacuum-time=7d"]:
                return completed(args, stdout="Vacuuming done, freed 100.0M of archived journals.\n")
            return completed(args, stdout="")

        usage = disk_cleanup.shutil.disk_usage("/")
        with self._patch_paths(), patch.object(disk_cleanup, "run_cmd", side_effect=fake_run):
            report = disk_cleanup.render_report(report_only=True)
            self.assertIn("=== SAFE CLEANUP SKIPPED (report_only=true) ===", report)
            self.assertIn("summary: total=0 protected=0 dangling=0 unreferenced_tagged=0", report)
            self.assertFalse(any(c[:3] == ["docker", "image", "prune"] for c in calls))
            self.assertFalse(any(c[:2] == ["journalctl", "--vacuum-time=7d"] for c in calls))
            self.assertNotIn("do_not_print", report)

            calls.clear()
            with patch.object(disk_cleanup.shutil, "disk_usage", side_effect=[
                usage._replace(free=11 * 1024**3),
                usage._replace(free=13 * 1024**3),
            ]):
                cleaned = disk_cleanup.render_report(report_only=False)
            self.assertIn("=== SAFE CLEANUP ===", cleaned)
            self.assertIn("=== AFTER ===", cleaned)
            self.assertIn("delta=+2.00GiB, release_gate_12GiB=PASS", cleaned)
            self.assertTrue(any(c == ["docker", "image", "prune", "-f"] for c in calls))
            self.assertTrue(any(c == ["journalctl", "--vacuum-time=7d"] for c in calls))

    def test_dispatch_ssm_recovery_and_polling(self):
        responses = [
            subprocess.TimeoutExpired(["aws", "ssm", "send-command"], 45),
            {"Commands": [{"CommandId": "cmd-123", "Comment": "ID disk report-only run 99/1"}]},
            disk_cleanup.AwsError("ssm get-command-invocation", "InvocationDoesNotExist"),
            {"Status": "InProgress"},
            {"Status": "Success", "StandardOutputContent": "=== BEFORE ===\nok\n", "StandardErrorContent": ""},
        ]

        def fake_aws(*args, once=False, timeout=45):
            item = responses.pop(0)
            if isinstance(item, BaseException):
                raise item
            return item

        with patch.dict(os.environ, {"GITHUB_RUN_ID": "99", "GITHUB_RUN_ATTEMPT": "1", "DISK_REPORT_ONLY": "true"}):
            with patch.object(disk_cleanup, "aws", side_effect=fake_aws), patch.object(disk_cleanup.time, "sleep"):
                code = disk_cleanup.main([])
        self.assertEqual(code, 0)
        self.assertEqual(responses, [])


if __name__ == "__main__":
    unittest.main()
