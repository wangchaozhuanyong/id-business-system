"""Read-only reproduction of the release preflight checks plus route errors."""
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
echo "=== ROUTE ERRORS (APP LOG, 6h) ==="
journalctl -u id-business-independent-app --since '6 hours ago' --no-pager 2>/dev/null \
  | grep -aiE 'RechargeRouteError|充值线路|route|选路|proxy|proxy_assets' | tail -50 || true
echo "=== ROUTE ERRORS (RECHARGE LOG, 6h) ==="
journalctl -u id-business-independent-recharge --since '6 hours ago' --no-pager 2>/dev/null \
  | grep -aiE 'RechargeRouteError|充值线路|route|选路' | tail -30 || true
echo "=== PROXY TABLES ==="
mysql -N -B -e "SHOW TABLES LIKE '%proxy%'" 2>&1 || true
echo "=== ROUTE CONFIG ==="
mysql -N -B -e "SELECT config_key, LEFT(config_value, 200) FROM app_config WHERE config_key LIKE '%route%' OR config_key LIKE '%region%'" 2>&1 || true
"""


def aws(*args, timeout=60):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "dump route errors",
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
