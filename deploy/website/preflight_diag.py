"""Read-only reproduction of the release preflight checks, with each failure named."""
import json
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

BASH = r"""
set -u
root=/opt/id-business-independent
echo "=== DISK ==="
df -B1 "$root" 2>&1 | tail -2 || true
echo "=== FREE_BYTES ==="
python3 -c "import shutil;print(shutil.disk_usage('$root').free)" 2>&1 || true
echo "=== DROPIN ==="
ls -la /etc/systemd/system/id-business-independent-website.service.d/ 2>&1 || true
cat /etc/systemd/system/id-business-independent-website.service.d/*.conf 2>&1 | head -30 || true
echo "=== CONTAINERS ==="
docker ps --format '{{.Names}}|{{.Status}}' 2>&1 | sort || true
echo "=== SIDECAR REVISIONS ==="
for c in id-business-independent-app id-business-independent-drive-backup id-business-independent-sheets-sync id-business-independent-recharge id-business-independent-recharge-native; do
  rev=$(docker inspect "$c" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || echo missing)
  echo "$c=$rev"
done
echo "=== GATEWAY FILES ==="
ls -la /opt/id-business-independent/formal/private/ 2>&1 | head -20 || true
grep -rl '# BEGIN ID CORE RELEASE ' /opt/id-business-independent/formal/private/ 2>/dev/null || echo "no-gate-file"
echo "=== RELEASES ==="
ls -1 "$root/releases" 2>&1 | tail -6 || true
"""


def aws(*args, timeout=60):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "reproduce release preflight",
               "--parameters", json.dumps({"commands": [BASH]}),
               "--query", "Command.CommandId", "--output", "text")
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(30):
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
            print(stderr[:3000])
        return 0 if status == "Success" else 1
    print("timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
