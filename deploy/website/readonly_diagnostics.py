"""Read-only production diagnostics over SSM. Never writes business data or restarts anything."""
import base64
import json
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

SHELL = r"""
set +e
echo '=== HOST MEMORY ==='
free -m
echo '=== HOST OOM (dmesg, last 48h window best effort) ==='
dmesg -T 2>/dev/null | grep -iE 'out of memory|oom-kill|killed process' | tail -30
echo '=== DOCKER PS ==='
docker ps --format '{{.Names}}|{{.Status}}'
echo '=== DOCKER MEMORY ==='
docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.MemPerc}}'
echo '=== MANUAL WORKSPACE UNITS (48h) ==='
journalctl --unit 'id-manual-workspace@*' --since '-48h' --no-pager 2>/dev/null | tail -120
echo '=== APP LOG: manual recharge / cookie lines ==='
docker logs --tail 1200 id-business-independent-app 2>&1 | grep -E '手动充值|登录自检|sessionCheck|Cookie|未登录' | tail -100
echo '=== APP LOG TAIL ==='
docker logs --tail 120 id-business-independent-app 2>&1 | tail -80
echo '=== RECHARGE NATIVE LOG TAIL ==='
docker logs --tail 200 id-business-independent-recharge-native 2>&1 | tail -80
echo '=== RECHARGE ADAPTER LOG TAIL ==='
docker logs --tail 200 id-business-independent-recharge 2>&1 | tail -80
echo '=== DISK ==='
df -h /opt /var
"""


def aws(*args, timeout=30):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    instance = sys.argv[1] if len(sys.argv) > 1 else INSTANCE
    encoded = base64.b64encode(SHELL.encode("utf-8")).decode("ascii")
    sent = aws("ssm", "send-command", "--instance-ids", instance,
               "--document-name", "AWS-RunShellScript",
               "--comment", "read-only recharge diagnostics",
               "--parameters", json.dumps({"commands": ["echo " + encoded + " | base64 -d | bash"]}),
               "--query", "Command.CommandId", "--output", "text")
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(72):
        time.sleep(5)
        polled = aws("ssm", "get-command-invocation", "--command-id", command_id,
                     "--instance-id", instance,
                     "--query", "[Status,StandardOutputContent,StandardErrorContent]",
                     "--output", "json")
        if polled.returncode:
            continue
        status, stdout, stderr = json.loads(polled.stdout)
        if status in ("Pending", "InProgress", "Delayed"):
            continue
        print("status:", status)
        print(stdout[:20000])
        if stderr:
            print("--- stderr ---")
            print(stderr[:4000])
        return 0 if status == "Success" else 1
    print("diagnostics timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
