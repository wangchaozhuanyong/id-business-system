# -*- coding: utf-8 -*-
"""Production host disk breakdown, protected-reference scan, and safe baseline cleanup."""

import argparse
import base64
from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import lzma
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import time

REGION = "ap-northeast-1"
INSTANCE = "i-0838cebf64f0e2a89"
ROOT = Path("/opt/id-business-independent")
FORMAL = ROOT / "formal"
LOCK = FORMAL / ".application-release.lock"
SYSTEMD_DIR = Path("/etc/systemd/system")
MANUAL_CONFIG = Path("/etc/id-manual-desktop/worker.json")
MANUAL_STATE = Path("/var/lib/id-manual-desktop")
VAR_LOG = Path("/var/log")
TMP_DIR = Path("/tmp")
DOCKER_DIR = Path("/var/lib/docker")

MIN_RELEASE_FREE_BYTES = 12 * 1024**3
LOCK_WAIT_SECONDS = 60
MAX_READ_BYTES = 512 * 1024

SHA40 = re.compile(r"[a-f0-9]{40}")
IMAGE_SHA = re.compile(r"sha256:[a-f0-9]{64}")
UNIT_NAME = re.compile(r"id-(?:business-independent|manual)[a-zA-Z0-9_.@-]*\.service")


def release_path_regex():
    roots = "|".join(re.escape(str(path)) for path in (ROOT, MANUAL_STATE))
    return re.compile(rf"(?:{roots})/releases/([a-f0-9]{{40}})(?:[/\s;}}\"']|$)")


def script_path_regex():
    root = re.escape(str(ROOT))
    return re.compile(rf"({root}/(?:releases/[a-f0-9]{{40}}|formal/operations|formal/ops)/[^\s;{{}}'\"]+)")

STATIC_PROTECTED_SHAS = {
    "7fd2aa2c0b68237a0454f7710023d6eee2c141d6": "baseline:payment_approval_recovery_site",
    "1f5368d46183e6d6852a56fe0e8a1b303f2c50e9": "baseline:payment_approval_recovery_adapter",
    "45ba71fbd4054669a029ab2b565f49ceb6a3242b": "baseline:payment_approval_recovery_native",
    "b4c42f63bc0b06570feea30e821fa3750d33ad83": "baseline:asset_metadata_repair",
}
STATIC_PROTECTED_PREFIXES = {
    "52a5f810": "documented:failed_core_20261116",
    "2c68fc1f": "documented:failed_core_20261126",
    "d7a9b229": "documented:interrupted_release_20261127",
}
STATIC_PROTECTED_IMAGES = {
    "sha256:8ed5efc0b6b4190e62bebc8d798a728b0d52884129ff8463efaf4ee164c4cac9": "baseline:payment_approval_recovery_recharge",
    "sha256:eec2a83a677987807c627ba0708e0cea94a1e5b411341b63242c1d1554020506": "baseline:payment_approval_recovery_native",
}


class AwsError(RuntimeError):
    def __init__(self, operation, code):
        super().__init__(f"AWS {operation}: {code}")
        self.code = code


def run_cmd(args, timeout=25):
    return subprocess.run(
        list(args),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def format_bytes(num_bytes, signed=False):
    if num_bytes is None:
        return "unknown"
    sign = "+" if signed and num_bytes >= 0 else ("-" if num_bytes < 0 else "")
    value = float(abs(num_bytes))
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if value < 1024.0 or unit == "TiB":
            if unit == "B":
                return f"{sign}{int(value)}B"
            return f"{sign}{value:.2f}{unit}"
        value /= 1024.0
    return f"{sign}{abs(num_bytes)}B"


def parse_docker_size(text):
    match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)\s*(B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB)", (text or "").strip())
    if not match:
        return 0
    num = float(match[1])
    unit = match[2]
    scale = {
        "B": 1,
        "kB": 1000,
        "KB": 1000,
        "KiB": 1024,
        "MB": 1000**2,
        "MiB": 1024**2,
        "GB": 1000**3,
        "GiB": 1024**3,
        "TB": 1000**4,
        "TiB": 1024**4,
    }[unit]
    return int(num * scale)


def read_safe_text(path, limit=MAX_READ_BYTES, under=None):
    if not path.exists() or path.is_symlink():
        return None
    if under is not None:
        try:
            if not path.resolve().is_relative_to(under.resolve()):
                return None
        except OSError:
            return None
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
        return None
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        return None
    return raw.decode("utf-8", errors="replace")


def du_bytes(path, timeout=25):
    if not path.exists() or path.is_symlink():
        return None
    try:
        proc = run_cmd(["du", "-x", "-s", "-B1", str(path)], timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    first = proc.stdout.strip().splitlines()[-1].split()[0]
    return int(first) if first.isdigit() else None


def du_children(parent, limit=20, timeout=25):
    if not parent.is_dir() or parent.is_symlink():
        return []
    items = []
    try:
        entries = [entry for entry in parent.iterdir() if not entry.is_symlink()]
    except OSError:
        return []
    for entry in entries:
        size = du_bytes(entry, timeout=timeout)
        items.append((size if size is not None else -1, entry.name))
    items.sort(key=lambda pair: (-pair[0], pair[1]))
    return items[:limit]


@contextmanager
def acquire_release_lock(lock_path=LOCK, exclusive=True, wait_seconds=LOCK_WAIT_SECONDS):
    if lock_path.is_symlink() or not lock_path.is_file():
        raise RuntimeError("release_lock_missing")
    mode = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
    with lock_path.open("r", encoding="utf-8") as lock_file:
        deadline = time.monotonic() + max(0, wait_seconds)
        while True:
            try:
                fcntl.flock(lock_file.fileno(), mode | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("application_release_lock_busy") from None
                time.sleep(1)
        try:
            yield
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def _scan_text_refs(text, source_label, shas, images):
    if not text:
        return
    for sha in release_path_regex().findall(text):
        shas[sha].add(source_label)
    for image in IMAGE_SHA.findall(text):
        images[image].add(source_label)


def _extract_receipt_refs(sha, shas, images):
    receipt_path = ROOT / "releases" / sha / "operations/release.receipt.json"
    raw = read_safe_text(receipt_path, under=ROOT)
    if not raw:
        return
    try:
        data = json.loads(raw)
    except ValueError:
        return
    if not isinstance(data, dict):
        return
    tag = f"receipt:{sha[:8]}"
    for key in ("previousWebsiteSha", "mainSha"):
        value = data.get(key)
        if isinstance(value, str) and SHA40.fullmatch(value):
            shas[value].add(f"{tag}:{key}")
    adapter = data.get("adapter")
    if isinstance(adapter, dict):
        rev = adapter.get("revision")
        img = adapter.get("image")
        if isinstance(rev, str) and SHA40.fullmatch(rev):
            shas[rev].add(f"{tag}:adapter")
        if isinstance(img, str) and IMAGE_SHA.fullmatch(img):
            images[img].add(f"{tag}:adapter")
    core = data.get("rechargeCore")
    if isinstance(core, dict) and isinstance(core.get("native"), dict):
        rev = core["native"].get("revision")
        img = core["native"].get("image")
        if isinstance(rev, str) and SHA40.fullmatch(rev):
            shas[rev].add(f"{tag}:native")
        if isinstance(img, str) and IMAGE_SHA.fullmatch(img):
            images[img].add(f"{tag}:native")
    manual = data.get("manualWorkspace")
    if isinstance(manual, dict):
        prev = manual.get("previousRevision")
        img = manual.get("imageId")
        if isinstance(prev, str) and SHA40.fullmatch(prev):
            shas[prev].add(f"{tag}:manual_prev")
        if isinstance(img, str) and IMAGE_SHA.fullmatch(img):
            images[img].add(f"{tag}:manual")


def collect_protected_references():
    shas = defaultdict(set)
    images = defaultdict(set)
    containers = []
    warnings = []

    for sha, reason in STATIC_PROTECTED_SHAS.items():
        shas[sha].add(reason)
    for image, reason in STATIC_PROTECTED_IMAGES.items():
        images[image].add(reason)

    # 1. Inspect all Docker containers (running and stopped).
    try:
        ps_proc = run_cmd(["docker", "ps", "-a", "--no-trunc", "--format", "{{.ID}}"], timeout=15)
        if ps_proc.returncode != 0:
            warnings.append("docker_ps_failed")
        else:
            ids = [line.strip() for line in ps_proc.stdout.splitlines() if re.fullmatch(r"[a-f0-9]{12,64}", line.strip())]
            if ids:
                insp = run_cmd(["docker", "inspect", *ids], timeout=20)
                if insp.returncode != 0:
                    warnings.append("docker_inspect_failed")
                else:
                    for item in json.loads(insp.stdout):
                        name = str(item.get("Name", "")).lstrip("/")
                        state = item.get("State") or {}
                        running = bool(state.get("Running"))
                        status = str(state.get("Status") or ("running" if running else "stopped"))
                        image_id = item.get("Image")
                        labels = (item.get("Config") or {}).get("Labels") or {}
                        revision = labels.get("org.opencontainers.image.revision")
                        mount_shas = set()
                        for mount in item.get("Mounts") or []:
                            src = mount.get("Source")
                            if isinstance(src, str):
                                for m_sha in release_path_regex().findall(src):
                                    mount_shas.add(m_sha)
                                    shas[m_sha].add(f"mount:{name}")
                        if isinstance(image_id, str) and IMAGE_SHA.fullmatch(image_id):
                            images[image_id].add(f"container:{name}({status})")
                        if isinstance(revision, str) and SHA40.fullmatch(revision):
                            shas[revision].add(f"container:{name}")
                        containers.append({
                            "name": name,
                            "running": running,
                            "status": status,
                            "image": image_id if isinstance(image_id, str) else "",
                            "revision": revision if isinstance(revision, str) else "",
                            "mountShas": sorted(mount_shas),
                        })
    except (OSError, ValueError, subprocess.SubprocessError):
        warnings.append("docker_inventory_unavailable")

    # 2. Scan systemd unit ExecStart and launcher scripts for release paths and image IDs.
    unit_names = set()
    for verb_args in (
        ["systemctl", "list-units", "--all", "--plain", "--no-legend", "id-business-independent*.service", "id-manual-*.service"],
        ["systemctl", "list-unit-files", "--plain", "--no-legend", "id-business-independent*.service", "id-manual-*.service"],
    ):
        try:
            proc = run_cmd(verb_args, timeout=10)
            if proc.returncode in (0, 1):
                for line in proc.stdout.splitlines():
                    token = line.split()[0] if line.split() else ""
                    if UNIT_NAME.fullmatch(token):
                        unit_names.add(token)
        except (OSError, subprocess.SubprocessError):
            warnings.append("systemctl_list_unavailable")

    for unit in sorted(unit_names):
        try:
            proc = run_cmd(["systemctl", "show", "-p", "ExecStart", "--value", unit], timeout=8)
            if proc.returncode == 0 and proc.stdout:
                _scan_text_refs(proc.stdout, f"systemd:{unit}", shas, images)
                for script in script_path_regex().findall(proc.stdout):
                    content = read_safe_text(Path(script), under=ROOT)
                    _scan_text_refs(content, f"launcher:{Path(script).name}", shas, images)
        except (OSError, subprocess.SubprocessError):
            warnings.append(f"systemctl_show_failed:{unit}")

    if SYSTEMD_DIR.is_dir() and not SYSTEMD_DIR.is_symlink():
        for dropin_dir in sorted(SYSTEMD_DIR.glob("id-*.service.d")):
            if dropin_dir.is_dir() and not dropin_dir.is_symlink():
                for conf in sorted(dropin_dir.glob("*.conf")):
                    _scan_text_refs(read_safe_text(conf, under=SYSTEMD_DIR), f"dropin:{dropin_dir.name}/{conf.name}", shas, images)
        for unit_file in sorted(SYSTEMD_DIR.glob("id-*.service")):
            _scan_text_refs(read_safe_text(unit_file, under=SYSTEMD_DIR), f"unitfile:{unit_file.name}", shas, images)

    # 3. Scan manual worker config and formal pinned node image files.
    manual_raw = read_safe_text(MANUAL_CONFIG)
    if manual_raw:
        try:
            manual_cfg = json.loads(manual_raw)
        except ValueError:
            manual_cfg = None
        if isinstance(manual_cfg, dict):
            img = manual_cfg.get("image")
            if isinstance(img, str) and IMAGE_SHA.fullmatch(img):
                images[img].add("manual-worker-config")
            for key in ("root", "desktop", "assets", "site_packages"):
                val = manual_cfg.get(key)
                if isinstance(val, str):
                    _scan_text_refs(val + "/", f"manual-worker:{key}", shas, images)

    for label, path in (
        ("formal:node-image-id", FORMAL / "node-image-id"),
        ("formal:mailbox-node-image-id", FORMAL / "operations/mailbox-node-image-id"),
    ):
        text = read_safe_text(path, limit=4096, under=FORMAL)
        if text:
            for image in IMAGE_SHA.findall(text):
                images[image].add(label)

    # 4. Expand rollback targets from active release receipts.
    for active_sha in list(shas):
        _extract_receipt_refs(active_sha, shas, images)

    return {
        "shas": {k: sorted(v) for k, v in shas.items()},
        "images": {k: sorted(v) for k, v in images.items()},
        "containers": sorted(containers, key=lambda c: c["name"]),
        "warnings": sorted(set(warnings)),
    }


def classify_release_reason(sha, protected_shas):
    reasons = list(protected_shas.get(sha, ()))
    if not SHA40.fullmatch(sha):
        reasons.append("unrecognized_dir_name")
    prefix = sha[:8]
    if prefix in STATIC_PROTECTED_PREFIXES:
        reasons.append(STATIC_PROTECTED_PREFIXES[prefix])
    return sorted(set(reasons))


def collect_docker_images(protected_images):
    result = {"images": [], "danglingIds": set(), "warnings": []}
    try:
        dangling_proc = run_cmd(["docker", "image", "ls", "-f", "dangling=true", "-q", "--no-trunc"], timeout=15)
        if dangling_proc.returncode == 0:
            result["danglingIds"] = {
                line.strip() for line in dangling_proc.stdout.splitlines() if IMAGE_SHA.fullmatch(line.strip())
            }
        ls_proc = run_cmd(
            ["docker", "image", "ls", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}"],
            timeout=15,
        )
        if ls_proc.returncode != 0:
            result["warnings"].append("docker_image_ls_failed")
            return result
        for line in ls_proc.stdout.splitlines():
            parts = line.split("\t")
            if len(parts) != 4:
                continue
            img_id, repo_tag, size_text, created = parts
            size_bytes = parse_docker_size(size_text)
            reasons = protected_images.get(img_id, [])
            if reasons:
                status = "PROTECTED"
            elif img_id in result["danglingIds"] or repo_tag == "<none>:<none>":
                status = "DANGLING"
            else:
                status = "UNREFERENCED"
            result["images"].append({
                "id": img_id,
                "repoTag": repo_tag,
                "sizeText": size_text,
                "sizeBytes": size_bytes,
                "created": created[:19],
                "status": status,
                "reasons": reasons,
            })
        result["images"].sort(key=lambda item: (-item["sizeBytes"], item["repoTag"], item["id"]))
    except (OSError, subprocess.SubprocessError):
        result["warnings"].append("docker_image_ls_unavailable")
    return result


def collect_releases_inventory(protected_shas):
    releases_dir = ROOT / "releases"
    rows = []
    if not releases_dir.is_dir() or releases_dir.is_symlink():
        return rows
    try:
        entries = [entry for entry in releases_dir.iterdir() if entry.is_dir() and not entry.is_symlink()]
    except OSError:
        return rows
    for entry in entries:
        sha = entry.name
        total_bytes = du_bytes(entry) or 0
        native_build_bytes = du_bytes(entry / "native-build") or 0
        artifacts_bytes = du_bytes(entry / "artifacts") or 0
        source_bytes = du_bytes(entry / "source") or 0
        manual_runtime_bytes = du_bytes(entry / "manual-runtime") or 0
        manual_image_tar_bytes = 0
        artifacts_dir = entry / "artifacts"
        if artifacts_dir.is_dir() and not artifacts_dir.is_symlink():
            for tar_path in artifacts_dir.glob("independent-manual-image-*.tar.gz"):
                if tar_path.is_file() and not tar_path.is_symlink():
                    manual_image_tar_bytes += tar_path.stat().st_size
        has_receipt = (entry / "operations/release.receipt.json").is_file()
        try:
            mtime = datetime.fromtimestamp(entry.lstat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%d")
        except OSError:
            mtime = "unknown"
        reasons = classify_release_reason(sha, protected_shas)
        rows.append({
            "sha": sha,
            "totalBytes": total_bytes,
            "nativeBuildBytes": native_build_bytes,
            "artifactsBytes": artifacts_bytes,
            "manualImageTarBytes": manual_image_tar_bytes,
            "sourceBytes": source_bytes,
            "manualRuntimeBytes": manual_runtime_bytes,
            "hasReceipt": has_receipt,
            "mtime": mtime,
            "protected": bool(reasons),
            "reasons": reasons,
        })
    rows.sort(key=lambda r: (-r["totalBytes"], r["sha"]))
    return rows


def collect_large_container_logs(limit=5, min_bytes=10 * 1024**2):
    containers_dir = DOCKER_DIR / "containers"
    if not containers_dir.is_dir() or containers_dir.is_symlink():
        return []
    logs = []
    try:
        for log_file in containers_dir.glob("*/*-json.log"):
            if log_file.is_file() and not log_file.is_symlink():
                size = log_file.lstat().st_size
                if size >= min_bytes:
                    logs.append((size, log_file.parent.name[:12]))
    except OSError:
        return []
    logs.sort(key=lambda item: (-item[0], item[1]))
    return logs[:limit]


def disk_snapshot(path="/"):
    usage = shutil.disk_usage(path)
    df_proc = run_cmd(["df", "-h", str(path)], timeout=10)
    df_line = df_proc.stdout.strip().splitlines()[-1] if df_proc.returncode == 0 and df_proc.stdout.strip() else ""
    docker_df_proc = run_cmd(["docker", "system", "df"], timeout=15)
    docker_df = docker_df_proc.stdout.strip() if docker_df_proc.returncode == 0 else "docker system df unavailable"
    return {
        "totalBytes": usage.total,
        "usedBytes": usage.used,
        "freeBytes": usage.free,
        "dfLine": df_line,
        "dockerDf": docker_df,
    }


def render_report(report_only=False):
    lines = []
    before = disk_snapshot("/")
    lines.append("=== BEFORE ===")
    if before["dfLine"]:
        lines.append(before["dfLine"])
    gate_ok = "PASS" if before["freeBytes"] > MIN_RELEASE_FREE_BYTES else "BLOCKED"
    lines.append(
        f"root_free={format_bytes(before['freeBytes'])} ({before['freeBytes']} bytes), "
        f"release_gate_12GiB={gate_ok}"
    )

    lines.append("--- top root dirs (same fs) ---")
    for path in (ROOT, DOCKER_DIR, MANUAL_STATE, VAR_LOG, Path("/usr"), TMP_DIR, Path("/root"), Path("/home")):
        size = du_bytes(path)
        if size is not None:
            lines.append(f"  {format_bytes(size):>10}  {path}")

    for title, directory, limit in (
        ("top /opt/id-business-independent", ROOT, 12),
        ("top formal dirs", FORMAL, 12),
        ("top formal/recharge-data", FORMAL / "recharge-data", 10),
        ("top backups", ROOT / "backups", 15),
        ("top /var/lib/docker", DOCKER_DIR, 8),
        ("top /var/lib/id-manual-desktop", MANUAL_STATE, 10),
        ("top /var/lib/id-manual-desktop/releases", MANUAL_STATE / "releases", 10),
        ("top /var/log", VAR_LOG, 10),
    ):
        children = du_children(directory, limit=limit)
        if children:
            lines.append(f"--- {title} ---")
            for size, name in children:
                lines.append(f"  {format_bytes(size if size >= 0 else None):>10}  {name}")

    large_logs = collect_large_container_logs()
    if large_logs:
        lines.append("--- docker container logs >= 10MiB ---")
        for size, cid in large_logs:
            lines.append(f"  {format_bytes(size):>10}  container:{cid}")

    try:
        j_proc = run_cmd(["journalctl", "--disk-usage"], timeout=10)
        if j_proc.returncode == 0 and j_proc.stdout.strip():
            lines.append("journal: " + j_proc.stdout.strip())
    except (OSError, subprocess.SubprocessError):
        pass

    lines.append("--- docker system df ---")
    lines.extend(before["dockerDf"].splitlines())

    refs = collect_protected_references()
    lines.append("=== PROTECTED REFERENCES ===")
    if refs["warnings"]:
        lines.append("warnings: " + ", ".join(refs["warnings"]))
    lines.append("--- containers (docker ps -a) ---")
    for c in refs["containers"]:
        rev = c["revision"][:12] if c["revision"] else "-"
        img = c["image"][:19] if c["image"] else "-"
        mounts = ",".join(s[:12] for s in c["mountShas"]) or "-"
        lines.append(f"  {c['name']} | {c['status']} | rev={rev} | img={img} | mounts={mounts}")
    lines.append(f"protected_shas={len(refs['shas'])}:")
    for sha in sorted(refs["shas"]):
        lines.append(f"  {sha[:12]}  [{', '.join(refs['shas'][sha])}]")
    lines.append(f"protected_images={len(refs['images'])}:")
    for img in sorted(refs["images"]):
        lines.append(f"  {img[:19]}  [{', '.join(refs['images'][img])}]")

    docker_inv = collect_docker_images(refs["images"])
    lines.append("=== DOCKER IMAGES INVENTORY ===")
    if docker_inv["warnings"]:
        lines.append("warnings: " + ", ".join(docker_inv["warnings"]))
    by_status = defaultdict(int)
    for item in docker_inv["images"]:
        by_status[item["status"]] += 1
    lines.append(
        f"summary: total={len(docker_inv['images'])} protected={by_status['PROTECTED']} "
        f"dangling={by_status['DANGLING']} unreferenced_tagged={by_status['UNREFERENCED']}"
    )
    for item in docker_inv["images"][:30]:
        note = f" ({', '.join(item['reasons'])})" if item["reasons"] else ""
        lines.append(
            f"  [{item['status']}{note}] {item['sizeText']:>8} | {item['id'][:19]} | {item['repoTag']} | {item['created']}"
        )
    if len(docker_inv["images"]) > 30:
        lines.append(f"  ... ({len(docker_inv['images']) - 30} more images omitted)")

    releases = collect_releases_inventory(refs["shas"])
    lines.append("=== RELEASES INVENTORY ===")
    prot_rel = [r for r in releases if r["protected"]]
    cand_rel = [r for r in releases if not r["protected"]]
    lines.append(
        f"releases_total={len(releases)} ({format_bytes(sum(r['totalBytes'] for r in releases))}), "
        f"protected={len(prot_rel)} ({format_bytes(sum(r['totalBytes'] for r in prot_rel))}), "
        f"candidate_old={len(cand_rel)} ({format_bytes(sum(r['totalBytes'] for r in cand_rel))})"
    )
    lines.append(
        "candidate_subtotals: "
        f"native-build={format_bytes(sum(r['nativeBuildBytes'] for r in cand_rel))}, "
        f"manual-image-tar={format_bytes(sum(r['manualImageTarBytes'] for r in cand_rel))}, "
        f"source={format_bytes(sum(r['sourceBytes'] for r in cand_rel))}, "
        f"manual-runtime={format_bytes(sum(r['manualRuntimeBytes'] for r in cand_rel))}"
    )
    shown = []
    seen = set()
    for row in prot_rel + cand_rel:
        if len(shown) >= 25 and row["sha"] not in seen:
            continue
        seen.add(row["sha"])
        shown.append(row)
    shown.sort(key=lambda r: (-r["totalBytes"], r["sha"]))
    for row in shown:
        tag = f"PROTECTED({','.join(row['reasons'])})" if row["protected"] else "CANDIDATE"
        lines.append(
            f"  [{tag}] {format_bytes(row['totalBytes']):>9} | {row['sha'][:12]} | {row['mtime']} | "
            f"rcpt={'Y' if row['hasReceipt'] else 'N'} | "
            f"nb={format_bytes(row['nativeBuildBytes'])} mimg={format_bytes(row['manualImageTarBytes'])} "
            f"src={format_bytes(row['sourceBytes'])}"
        )
    if len(releases) > len(shown):
        lines.append(f"  ... ({len(releases) - len(shown)} smaller candidate releases omitted)")

    if report_only:
        lines.append("=== SAFE CLEANUP SKIPPED (report_only=true) ===")
        return "\n".join(lines)

    lines.append("=== SAFE CLEANUP ===")
    try:
        prune_proc = run_cmd(["docker", "image", "prune", "-f"], timeout=120)
        lines.append(f"docker_image_prune_rc={prune_proc.returncode}")
        for out_line in (prune_proc.stdout or "").splitlines()[-4:]:
            lines.append("  " + out_line)
        if prune_proc.returncode != 0 and prune_proc.stderr:
            lines.append("  stderr: " + prune_proc.stderr.strip()[:300])
    except (OSError, subprocess.SubprocessError) as error:
        lines.append(f"docker_image_prune_error={type(error).__name__}")

    try:
        vac_proc = run_cmd(["journalctl", "--vacuum-time=7d"], timeout=60)
        lines.append(f"journalctl_vacuum_rc={vac_proc.returncode}")
        combined = ((vac_proc.stdout or "") + "\n" + (vac_proc.stderr or "")).strip().splitlines()
        for out_line in combined[-4:]:
            lines.append("  " + out_line)
    except (OSError, subprocess.SubprocessError) as error:
        lines.append(f"journalctl_vacuum_error={type(error).__name__}")

    after = disk_snapshot("/")
    reclaimed = after["freeBytes"] - before["freeBytes"]
    after_gate = "PASS" if after["freeBytes"] > MIN_RELEASE_FREE_BYTES else "BLOCKED"
    lines.append("=== AFTER ===")
    if after["dfLine"]:
        lines.append(after["dfLine"])
    lines.append(
        f"root_free={format_bytes(after['freeBytes'])} ({after['freeBytes']} bytes), "
        f"delta={format_bytes(reclaimed, signed=True)}, release_gate_12GiB={after_gate}"
    )
    lines.append("--- docker system df ---")
    lines.extend(after["dockerDf"].splitlines())
    return "\n".join(lines)


def host_main(report_only=False):
    try:
        with acquire_release_lock(LOCK, exclusive=not report_only):
            print(render_report(report_only=report_only), flush=True)
        return 0
    except RuntimeError as error:
        print(str(error), file=sys.stderr, flush=True)
        return 1


def aws(*args, once=False, timeout=45):
    env = os.environ | ({"AWS_MAX_ATTEMPTS": "1"} if once else {})
    result = subprocess.run(
        ["aws", "--region", REGION, "--no-cli-pager", "--cli-connect-timeout", "8",
         "--cli-read-timeout", "20", *args, "--output", "json"],
        capture_output=True,
        text=True,
        env=env,
        timeout=timeout,
    )
    if result.returncode:
        match = re.search(r"An error occurred \(([^)]+)\)", result.stderr)
        raise AwsError(" ".join(args[:2]), match.group(1) if match else "response_unavailable")
    return json.loads(result.stdout)


def recover_command(comment, started):
    for _ in range(3):
        result = aws("ssm", "list-commands", "--filters", f"key=InvokedAfter,value={started}")
        ids = [row["CommandId"] for row in result.get("Commands", []) if row.get("Comment") == comment]
        if len(ids) == 1:
            return ids[0]
        if ids:
            break
        time.sleep(3)
    raise RuntimeError("ssm_dispatch_unconfirmed_check_by_comment_before_retry")


def host_command(report_only=False):
    source = Path(__file__).read_bytes()
    encoded = base64.b85encode(lzma.compress(source)).decode("ascii")
    checksum = hashlib.sha256(source).hexdigest()
    extra_arg = ", '--report-only'" if report_only else ""
    loader = (
        "import base64, hashlib, lzma, subprocess, sys\n"
        f"d = lzma.decompress(base64.b85decode({encoded!r}))\n"
        f"if hashlib.sha256(d).hexdigest() != {checksum!r}:\n"
        "    raise SystemExit('disk_cleanup_digest_mismatch')\n"
        f"raise SystemExit(subprocess.run([sys.executable, '-B', '-', '--host-run'{extra_arg}], input=d).returncode)"
    )
    return f"set -eu\npython3 -c {shlex.quote(loader)}\n"


def dispatch_ssm(report_only=False):
    run_id = os.environ.get("GITHUB_RUN_ID", "manual")
    attempt = os.environ.get("GITHUB_RUN_ATTEMPT", "1")
    mode_label = "report-only" if report_only else "safe-cleanup"
    comment = f"ID disk {mode_label} run {run_id}/{attempt}"
    started = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    command = host_command(report_only=report_only)
    try:
        sent = aws(
            "ssm", "send-command",
            "--instance-ids", INSTANCE,
            "--document-name", "AWS-RunShellScript",
            "--timeout-seconds", "300",
            "--comment", comment,
            "--parameters", json.dumps({"commands": [command], "executionTimeout": ["300"]}),
            once=True,
        )
        command_id = sent["Command"]["CommandId"]
    except AwsError as error:
        if error.code not in {"response_unavailable", "InternalServerError", "RequestTimeout", "ServiceUnavailable"}:
            raise
        command_id = recover_command(comment, started)
    except (subprocess.TimeoutExpired, json.JSONDecodeError):
        command_id = recover_command(comment, started)
    print(f"SSM command ({mode_label}): {command_id}", flush=True)
    for _ in range(65):
        time.sleep(5)
        try:
            invocation = aws(
                "ssm", "get-command-invocation",
                "--command-id", command_id,
                "--instance-id", INSTANCE,
            )
        except AwsError as error:
            if error.code == "InvocationDoesNotExist":
                continue
            raise
        status = invocation["Status"]
        if status in ("Pending", "InProgress", "Delayed", "Cancelling"):
            continue
        print("status:", status, flush=True)
        stdout = invocation.get("StandardOutputContent") or ""
        stderr = invocation.get("StandardErrorContent") or ""
        if stdout:
            print(stdout, flush=True)
        if stderr:
            print("--- stderr ---", flush=True)
            print(stderr[:4000], flush=True)
        return 0 if status == "Success" else 1
    print(f"disk cleanup timed out: {command_id}", file=sys.stderr, flush=True)
    return 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host-run", action="store_true", help="Execute directly on the production host.")
    parser.add_argument("--report-only", action="store_true", help="Collect read-only report without pruning.")
    args = parser.parse_args(argv)
    report_only = args.report_only or os.environ.get("DISK_REPORT_ONLY", "").strip().lower() in ("1", "true", "yes")
    if args.host_run:
        return host_main(report_only=report_only)
    return dispatch_ssm(report_only=report_only)


if __name__ == "__main__":
    raise SystemExit(main())
