"""Report and reclaim disk space on the production host (read-only report + safe cleanup)."""
import json
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

BASH = r"""
set -eu
root=/opt/id-business-independent
echo "=== BEFORE ==="
df -h / | tail -n 1
echo "--- top runtime dirs ---"
du -sh "$root/.runtime"/* 2>/dev/null | sort -rh | head -n 8 || true
echo "--- docker disk ---"
docker system df 2>/dev/null || true
echo "=== CLEANUP ==="
# 只清未打标签的悬空镜像与 7 天前日志；有标签的发布镜像一律保留。
docker image prune -f 2>&1 | tail -n 2 || true
journalctl --vacuum-time=7d 2>&1 | tail -n 2 || true
echo "=== AFTER ==="
df -h / | tail -n 1
docker system df 2>/dev/null || true
"""


def aws(*args, timeout=60):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "report and reclaim disk space",
               "--parameters", json.dumps({"commands": [BASH]}),
               "--query", "Command.CommandId", "--output", "text")
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(48):
        time.sleep(5)
        polled = aws("ssm", "get-command-invocation", "--command-id", command_id,
                     "--instance-id", INSTANCE,
                     "--query", "[Status,StandardOutputContent,StandardErrorContent]",
                     "--output", "json")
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
        return 0 if status == "Success" else 1
    print("disk cleanup timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
