"""Read-only binlog Query inspection and audited checkpoint advance for CDC recovery."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time

INSTANCE = "i-0838cebf64f0e2a89"
CHECKPOINT = Path("/state/recharge-events.checkpoint.json")
HOST_CHECKPOINT = Path("/opt/id-business-independent/formal/data/recharge-events.checkpoint.json")
HOST_BACKUP_DIR = Path("/opt/id-business-independent/formal/backups")
APP_CONTAINER = "id-business-independent-app"
DATABASE = "id_redesign_codexdaichong_prod"
CREDENTIAL = "independent-recharge-events"
SUBSCRIBER_SERVER_ID = 3511012
PROBE_SERVER_ID = 3511099
ALT_PROBE_SERVER_ID = 3511098
BINLOG = re.compile(r"[A-Za-z0-9_.-]{1,160}\Z")
BOOTSTRAP_CREATE = re.compile(
    r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(?:`[A-Za-z0-9_]+`|[A-Za-z0-9_]+)\s*"
    r"\([^;\x00]*\)\s+ENGINE\s*=\s*INNODB"
    r"(?:\s+DEFAULT\s+CHARSET\s*=\s*UTF8MB4(?:\s+COLLATE\s*=\s*UTF8MB4_[A-Za-z0-9_]+)?)?\s*;?",
    re.IGNORECASE | re.ASCII,
)
EXPECTED_ACTIVATION_LOCK_DDL = re.compile(
    r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+`?activation_account_locks`?\s*\(\s*"
    r"`?account_key`?\s+VARCHAR\s*\(\s*255\s*\)\s+NOT\s+NULL\s+PRIMARY\s+KEY\s*,\s*"
    r"`?job_key`?\s+VARCHAR\s*\(\s*64\s*\)\s+NOT\s+NULL\s*,\s*"
    r"`?acquired_at`?\s+TIMESTAMP\s+NOT\s+NULL\s+DEFAULT\s+CURRENT_TIMESTAMP\s*,\s*"
    r"`?expires_at`?\s+TIMESTAMP\s+NOT\s+NULL\s*,\s*"
    r"KEY\s+`?idx_activation_account_lock_expiry`?\s*\(\s*`?expires_at`?\s*\)\s*\)\s*"
    r"ENGINE\s*=\s*InnoDB\s+DEFAULT\s+CHARSET\s*=\s*utf8mb4\s+COLLATE\s*=\s*utf8mb4_unicode_ci\s*;?",
    re.IGNORECASE | re.ASCII,
)
DDL_TABLE_NAME = re.compile(
    r"^(?:CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE)\s+`?([A-Za-z0-9_]+)`?",
    re.IGNORECASE | re.ASCII,
)
KNOWN_TABLES = frozenset((
    "task_logs",
    "billing_records",
    "cdk_codes",
    "card_assets",
    "orbitcard_card_usage",
    "orbitcard_card_recharges",
    "ip_bans",
    "app_config",
    "phone_assets",
    "activation_account_locks",
    "id_recharge_proxy_checks",
    "id_recharge_route_config",
    "id_recharge_code_returns",
    "id_payment_approvals",
))

INSPECT_SHELL = r"""
set -euo pipefail
systemd-creds decrypt --name=independent-recharge-events /opt/id-business-independent/formal/private/independent-recharge-events.cred - \
  | docker exec -i -e PYTHONPATH=/external-events-runtime id-business-independent-app \
    python3 -B -c "$(printf '%s' '__SELF_B64__' | base64 -d)" --in-app-inspect
"""

APPLY_SHELL = r"""
set -euo pipefail
tmp_script="$(mktemp)"
chmod 0600 "$tmp_script"
trap 'rm -f "$tmp_script"' EXIT
printf '%s' '__SELF_B64__' | base64 -d > "$tmp_script"
python3 -B "$tmp_script" --host-apply
"""


def aws(*args, timeout=30):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def _decode_query(value):
    if isinstance(value, (bytes, bytearray)):
        return value.decode("utf-8", errors="replace").strip()
    return str(value or "").strip()


def _has_disallowed_sql_tokens(query):
    return any(token in query for token in ("/*", "--", "#")) or bool(re.search(r"\bSELECT\b", query, re.IGNORECASE))


def repeated_bootstrap_create(event, database):
    """Mirror recharge_cdc.repeated_bootstrap_create exactly without importing runtime-only deps."""
    if event.schema != database.encode("ascii") or event.error_code or hasattr(event, "ddl_xid"):
        return False
    query = _decode_query(event.query)
    if _has_disallowed_sql_tokens(query):
        return False
    return BOOTSTRAP_CREATE.fullmatch(query) is not None


def is_expected_activation_lock_ddl(event, database):
    """Verify exact normalized CREATE TABLE IF NOT EXISTS activation_account_locks DDL."""
    if event.schema != database.encode("ascii") or event.error_code:
        return False
    query = _decode_query(event.query)
    if _has_disallowed_sql_tokens(query):
        return False
    return EXPECTED_ACTIVATION_LOCK_DDL.fullmatch(query) is not None


def classify_unexpected_query(event, database):
    """Classify an unexpected QueryEvent without exposing raw SQL or arbitrary identifiers."""
    query = _decode_query(event.query)
    upper = query.upper()
    has_ddl_xid = hasattr(event, "ddl_xid")
    other_schema = event.schema != database.encode("ascii")
    match = DDL_TABLE_NAME.match(query)
    table = match.group(1).lower() if match and match.group(1).lower() in KNOWN_TABLES else "other"
    if upper == "COMMIT":
        category = "statement_commit"
    elif EXPECTED_ACTIVATION_LOCK_DDL.fullmatch(query):
        category = "activation_account_locks_ddl"
    elif BOOTSTRAP_CREATE.fullmatch(query):
        category = "bootstrap_create_with_ddl_xid" if has_ddl_xid else "bootstrap_create_other"
    else:
        category = "other_statement_or_ddl"
    return {
        "category": category,
        "knownTable": table,
        "hasDdlXid": has_ddl_xid,
        "hasError": bool(event.error_code),
        "otherSchema": other_schema,
    }


def load_private_json(path):
    try:
        with open(path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
                return None, None
            raw = stream.read(4097)
        if len(raw) > 4096:
            return None, None
        return json.loads(raw), info
    except (FileNotFoundError, ValueError, PermissionError, OSError):
        return None, None


def validate_saved_checkpoint(saved):
    if not isinstance(saved, dict) or not isinstance(saved.get("source"), str) or not saved["source"] or \
            not isinstance(saved.get("database"), str) or type(saved.get("snapshotDone")) is not bool:
        return None
    position = saved.get("position")
    if not isinstance(position, dict):
        return None
    file, offset = position.get("file"), position.get("position")
    if not isinstance(file, str) or not BINLOG.fullmatch(file) or type(offset) is not int or offset < 4:
        return None
    return {"file": file, "position": offset}


def inspect_stream(saved, metadata, logs, events_iter, database=DATABASE, reader=None):
    """Scan forward Query and Rotate events from checkpoint to HEAD and build a redacted report."""
    pos = validate_saved_checkpoint(saved)
    if not pos:
        return {"status": "checkpoint_invalid_or_missing"}
    source, active_db, fmt, image, row_metadata, _server_id = metadata
    report = {
        "sourceMatches": saved["source"] == source,
        "databaseMatches": saved["database"] == active_db and active_db == database,
        "rowMetadataMatches": (fmt, image, row_metadata) == ("ROW", "FULL", "FULL"),
        "snapshotAcknowledged": saved["snapshotDone"],
        "checkpoint": pos,
    }
    if not report["sourceMatches"] or not report["databaseMatches"]:
        return {**report, "status": "source_mismatch"}
    if not report["rowMetadataMatches"]:
        return {**report, "status": "row_metadata_mismatch"}
    if not report["snapshotAcknowledged"]:
        return {**report, "status": "snapshot_not_done"}
    start_file, start_pos = pos["file"], pos["position"]
    if not logs or start_file not in logs or start_pos > logs[start_file]:
        return {**report, "status": "position_unavailable"}
    head_file = list(logs)[-1]
    report["head"] = {"file": head_file, "position": logs[head_file]}

    current_file = start_file
    rotations = 0
    begin_count = 0
    rollback_count = 0
    bootstrap_repeat_count = 0
    activation_lock_matches = 0
    activation_lock_event = None
    unexpected_count = 0
    unexpected_queries = []

    for event in events_iter:
        if hasattr(event, "next_binlog"):
            next_file = getattr(event, "next_binlog", None)
            if isinstance(next_file, str) and BINLOG.fullmatch(next_file) and next_file != current_file:
                current_file = next_file
                rotations += 1
            continue
        if not hasattr(event, "query"):
            continue
        event_file = getattr(reader, "log_file", None) or current_file
        if isinstance(event_file, str) and BINLOG.fullmatch(event_file):
            current_file = event_file
        raw = _decode_query(event.query)
        upper = raw.upper()
        if upper == "BEGIN":
            begin_count += 1
            continue
        if upper == "ROLLBACK":
            rollback_count += 1
            continue
        if repeated_bootstrap_create(event, database):
            bootstrap_repeat_count += 1
            continue
        end_pos = int(event.packet.log_pos)
        has_ddl_xid = hasattr(event, "ddl_xid")
        if activation_lock_event is None and unexpected_count == 0 and is_expected_activation_lock_ddl(event, database):
            activation_lock_matches += 1
            activation_lock_event = {
                "file": event_file,
                "endPosition": end_pos,
                "hasDdlXid": has_ddl_xid,
            }
            continue
        unexpected_count += 1
        if len(unexpected_queries) < 50:
            unexpected_queries.append({
                "index": unexpected_count,
                "file": event_file,
                "endPosition": end_pos,
                **classify_unexpected_query(event, database),
            })

    summary = {
        **report,
        "finalFile": current_file,
        "reachedHeadFile": current_file == head_file,
        "rotationsCount": rotations,
        "beginCount": begin_count,
        "rollbackCount": rollback_count,
        "bootstrapRepeatCount": bootstrap_repeat_count,
        "activationLockMatches": activation_lock_matches,
        "activationLockEvent": activation_lock_event,
        "unexpectedCount": unexpected_count,
        "unexpectedQueries": unexpected_queries,
    }
    if unexpected_count > 0:
        return {**summary, "status": "unexpected_queries_require_review"}
    if activation_lock_event and activation_lock_event["hasDdlXid"]:
        return {
            **summary,
            "targetPosition": {"file": activation_lock_event["file"], "position": activation_lock_event["endPosition"]},
            "status": "ready_to_advance_activation_lock_ddl",
        }
    if activation_lock_event:
        return {**summary, "status": "activation_lock_missing_ddl_xid"}
    return {**summary, "status": "already_clean_no_blocking_ddl"}


def in_app_inspect():
    import pymysql
    from pymysqlreplication import BinLogStreamReader
    from pymysqlreplication.event import QueryEvent, RotateEvent

    saved, _ = load_private_json(CHECKPOINT)
    pos = validate_saved_checkpoint(saved)
    if not pos:
        return {"status": "checkpoint_invalid_or_missing"}
    password = sys.stdin.buffer.readline(256).strip().decode("ascii")
    if not re.fullmatch(r"[0-9a-f]{64}", password):
        return {"status": "credential_unavailable"}

    settings = {
        "host": "127.0.0.1",
        "port": 44576,
        "user": "id_recharge_events",
        "password": password,
        "ssl_ca": "/run/recharge-mysql-ca.pem",
        "ssl_verify_cert": True,
        "connect_timeout": 10,
        "read_timeout": 45,
        "write_timeout": 10,
        "charset": "utf8mb4",
    }
    try:
        with pymysql.connect(**settings, database=DATABASE, autocommit=True) as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT @@server_uuid, DATABASE(), @@binlog_format, "
                    "@@binlog_row_image, @@binlog_row_metadata, @@server_id"
                )
                metadata = cursor.fetchone()
                cursor.execute("SHOW BINARY LOGS")
                logs = {row[0]: int(row[1]) for row in cursor.fetchall()}
    except pymysql.MySQLError as error:
        if error.args and error.args[0] in (1044, 1045, 1142, 1227):
            return {"status": "reader_access_denied"}
        return {"status": "mysql_read_unavailable"}

    mysql_server_id = int(metadata[5])
    probe_id = PROBE_SERVER_ID if mysql_server_id != PROBE_SERVER_ID else ALT_PROBE_SERVER_ID
    reader = None
    try:
        reader = BinLogStreamReader(
            connection_settings=settings,
            server_id=probe_id,
            only_schemas=[DATABASE],
            only_events=[QueryEvent, RotateEvent],
            log_file=pos["file"],
            log_pos=pos["position"],
            resume_stream=True,
            blocking=False,
            verify_checksum=True,
            enable_logging=False,
        )
        report = inspect_stream(saved, metadata, logs, reader, database=DATABASE, reader=reader)
    except Exception as error:
        return {"status": "binlog_scan_failed", "errorType": type(error).__name__}
    finally:
        if reader is not None:
            reader.close()

    after, _ = load_private_json(CHECKPOINT)
    if after != saved:
        return {"status": "checkpoint_changed_during_read"}
    return report


def _run_in_app_inspect_from_host():
    with subprocess.Popen(
        [
            "systemd-creds",
            "decrypt",
            "--name=" + CREDENTIAL,
            "/opt/id-business-independent/formal/private/" + CREDENTIAL + ".cred",
            "-",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as secret:
        run = subprocess.run(
            [
                "docker",
                "exec",
                "-i",
                "-e",
                "PYTHONPATH=/external-events-runtime",
                APP_CONTAINER,
                "python3",
                "-B",
                "-c",
                Path(__file__).read_text(),
                "--in-app-inspect",
            ],
            stdin=secret.stdout,
            capture_output=True,
            timeout=180,
        )
        secret.stdout.close()
        if secret.wait(timeout=5) or run.returncode:
            raise RuntimeError("inspect_failed")
        return json.loads(run.stdout.decode("utf-8"))


def count_active_cdc_pids(proc_root=Path("/proc"), self_pid=None):
    current_pid = str(os.getpid() if self_pid is None else self_pid)
    pids = []
    for path in Path(proc_root).glob("[0-9]*/cmdline"):
        if path.parent.name == current_pid:
            continue
        try:
            args = path.read_bytes().split(b"\x00")
            if any(arg == b"recharge_cdc.py" or arg.endswith(b"/recharge_cdc.py") for arg in args):
                pids.append(path.parent.name)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            pass
    return len(pids)


def _active_cdc_pids_in_app():
    out = subprocess.check_output(
        [
            "docker",
            "exec",
            APP_CONTAINER,
            "python3",
            "-B",
            "-c",
            Path(__file__).read_text(),
            "--in-app-active-cdc",
        ],
        text=True,
        timeout=15,
    ).strip()
    return int(out)


def _fsync_dir(directory):
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _atomic_write_private(path, data, mode, uid, gid):
    fd, filename = tempfile.mkstemp(prefix="." + path.name + ".pending-", dir=path.parent)
    temporary = Path(filename)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        os.chown(temporary, uid, gid)
        os.replace(temporary, path)
        _fsync_dir(path.parent)
    finally:
        if temporary.exists():
            temporary.unlink()


def host_apply(
    checkpoint_path=HOST_CHECKPOINT,
    backup_dir=HOST_BACKUP_DIR,
    inspect_fn=_run_in_app_inspect_from_host,
    active_cdc_fn=_active_cdc_pids_in_app,
    stamp=None,
):
    """Archive checkpoint.json and atomically advance past verified activation_account_locks DDL."""
    before_report = inspect_fn()
    if before_report.get("status") != "ready_to_advance_activation_lock_ddl":
        return {"applied": False, "reason": "precondition_failed", "inspect": before_report}
    if not (
        before_report.get("sourceMatches") is True
        and before_report.get("databaseMatches") is True
        and before_report.get("rowMetadataMatches") is True
        and before_report.get("snapshotAcknowledged") is True
        and before_report.get("unexpectedCount") == 0
    ):
        return {"applied": False, "reason": "invariant_failed", "inspect": before_report}
    act = before_report.get("activationLockEvent") or {}
    target = before_report.get("targetPosition") or {}
    if not (
        act.get("hasDdlXid") is True
        and target == {"file": act.get("file"), "position": act.get("endPosition")}
        and isinstance(target.get("file"), str)
        and BINLOG.fullmatch(target["file"])
        and type(target.get("position")) is int
        and target["position"] >= 4
    ):
        return {"applied": False, "reason": "target_invalid", "inspect": before_report}

    if active_cdc_fn() != 0:
        return {"applied": False, "reason": "cdc_process_active"}

    if checkpoint_path.is_symlink():
        return {"applied": False, "reason": "checkpoint_symlink_forbidden"}
    with open(checkpoint_path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or (info.st_mode & 0o777) != 0o600:
            return {"applied": False, "reason": "checkpoint_permissions_invalid"}
        raw = stream.read(4097)
    if len(raw) > 4096:
        return {"applied": False, "reason": "checkpoint_too_large"}
    before_digest = hashlib.sha256(raw).hexdigest()
    saved = json.loads(raw.decode("utf-8"))
    if saved.get("position") != before_report.get("checkpoint") or saved.get("snapshotDone") is not True:
        return {"applied": False, "reason": "checkpoint_mismatch_host_vs_app"}

    if backup_dir.is_symlink():
        return {"applied": False, "reason": "backup_dir_symlink_forbidden"}
    backup_dir.mkdir(mode=0o700, exist_ok=True)
    ts = stamp or time.strftime("%Y%m%dT%H%M%SZ", time.gmtime()) + "-" + str(time.time_ns() % 1_000_000_000)
    archive_path = backup_dir / f"recharge-events.checkpoint-{ts}.json"
    _atomic_write_private(archive_path, raw, 0o600, info.st_uid, info.st_gid)

    with open(checkpoint_path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as stream:
        current_bytes = stream.read(4097)
    if hashlib.sha256(current_bytes).hexdigest() != before_digest:
        return {"applied": False, "reason": "checkpoint_changed_before_replace", "archive": str(archive_path)}

    updated = {**saved, "position": {"file": target["file"], "position": target["position"]}}
    encoded = json.dumps(updated, separators=(",", ":")).encode("utf-8")
    _atomic_write_private(checkpoint_path, encoded, 0o600, info.st_uid, info.st_gid)

    after_report = inspect_fn()
    if after_report.get("status") != "already_clean_no_blocking_ddl" or after_report.get("checkpoint") != target:
        return {
            "applied": True,
            "verifiedClean": False,
            "archive": str(archive_path),
            "beforeInspect": before_report,
            "afterInspect": after_report,
        }
    return {
        "applied": True,
        "verifiedClean": True,
        "archive": str(archive_path),
        "beforePosition": saved["position"],
        "afterPosition": target,
        "beforeSha256": before_digest,
        "afterSha256": hashlib.sha256(encoded).hexdigest(),
        "beforeInspect": before_report,
        "afterInspect": after_report,
    }


def render_shell(mode):
    self_b64 = base64.b64encode(Path(__file__).read_bytes()).decode("ascii")
    template = INSPECT_SHELL if mode == "inspect" else APPLY_SHELL
    return template.replace("__SELF_B64__", self_b64)


def run_ssm(shell, comment, instance=INSTANCE, require_applied=False):
    encoded = base64.b64encode(shell.encode("utf-8")).decode("ascii")
    command = "echo " + encoded + " | base64 -d | bash"
    sent = aws(
        "ssm",
        "send-command",
        "--instance-ids",
        instance,
        "--document-name",
        "AWS-RunShellScript",
        "--comment",
        comment,
        "--parameters",
        json.dumps({"commands": [command]}),
        "--query",
        "Command.CommandId",
        "--output",
        "text",
    )
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(72):
        time.sleep(5)
        polled = aws(
            "ssm",
            "get-command-invocation",
            "--command-id",
            command_id,
            "--instance-id",
            instance,
            "--query",
            "[Status,StandardOutputContent,StandardErrorContent]",
            "--output",
            "json",
        )
        if polled.returncode:
            continue
        status, stdout, stderr = json.loads(polled.stdout)
        if status in ("Pending", "InProgress", "Delayed"):
            continue
        print("status:", status)
        print(stdout)
        if stderr:
            print("--- stderr ---")
            print(stderr[:4000])
        if status != "Success":
            return 1
        if require_applied:
            receipt = json.loads(stdout.strip().splitlines()[-1])
            return 0 if receipt.get("applied") and receipt.get("verifiedClean") else 1
        return 0
    print("command timed out", file=sys.stderr)
    return 1


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "--in-app-inspect":
        print(json.dumps(in_app_inspect()))
        return 0
    if mode == "--in-app-active-cdc":
        print(count_active_cdc_pids())
        return 0
    if mode == "--host-apply":
        result = host_apply()
        print(json.dumps(result))
        return 0 if result.get("applied") and result.get("verifiedClean") else 1
    if mode == "--inspect":
        return run_ssm(render_shell("inspect"), "inspect recharge CDC binlog events")
    if mode == "--apply":
        return run_ssm(
            render_shell("apply"),
            "advance recharge CDC checkpoint past activation_account_locks DDL",
            require_applied=True,
        )
    print("usage: recover_event_checkpoint.py [--inspect | --apply]", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
