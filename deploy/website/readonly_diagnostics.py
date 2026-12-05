"""Read-only production diagnostics over SSM. Never writes business data or restarts anything."""
import base64
import json
from pathlib import Path
import re
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

SHELL = r"""
set +e
echo '=== HOST MEMORY ==='
free -m
echo '=== HOST OOM (dmesg best effort) ==='
dmesg -T 2>/dev/null | grep -iE 'out of memory|oom-kill|killed process' | tail -20
echo '=== DOCKER MEMORY ==='
docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.MemPerc}}'
echo '=== MANUAL WORKSPACE UNITS (24h) ==='
journalctl --unit 'id-manual-workspace@*' --since '-24h' --no-pager 2>/dev/null | tail -60
echo '=== RECHARGE TASK MARKERS (12h) ==='
docker logs --since 12h id-business-independent-recharge-native 2>&1 | grep -E '\[Task ' | tail -60
echo '=== RECHARGE TASK RESULT LINES (12h) ==='
docker logs --since 12h id-business-independent-recharge-native 2>&1 \
  | grep -E '\[PaymentRetry\]|\[Stripe\]|支付|成功|失败|待核对|待确认|订阅|Checkout|SESSION_TIMEOUT|CHECKOUT_SOURCE' | tail -140
echo '=== TASK MATCH __TASK_FILTER__ ==='
if [ -n "__TASK_FILTER__" ]; then
  docker logs --since 12h id-business-independent-recharge-native 2>&1 | grep -E "__TASK_FILTER__" | tail -220
fi
echo '=== APP LOG: manual recharge / cookie lines ==='
docker logs --since 12h id-business-independent-app 2>&1 | grep -E '手动充值|登录自检|sessionCheck|未登录' | tail -60
echo '=== BROWSER POOL ERRORS (24h, with context) ==='
docker logs --since 24h id-business-independent-recharge-native 2>&1 | grep -A12 'BrowserPool' | tail -160
echo '=== BROWSER POOL PROFILE / SHM ==='
docker exec id-business-independent-recharge-native sh -c 'id; df -h /dev/shm; ls -ld /candidate/.runtime/codexdaichong/data/browser-pool /candidate/.runtime/codexdaichong/data/browser-pool/slot-0 2>&1; ls -l /candidate/.runtime/codexdaichong/data/browser-pool 2>&1 | head -12' 2>&1 | tail -25
echo '=== CHROMIUM PROBE ==='
docker exec id-business-independent-recharge-native sh -c 'ls -1 /root/.cache/ms-playwright 2>/dev/null || ls -1 /ms-playwright 2>/dev/null || echo no-playwright-dir' 2>&1 | tail -8
echo '=== ADAPTER LOG TAIL ==='
docker logs --tail 80 id-business-independent-recharge 2>&1 | tail -60
echo '=== NATIVE RUNTIME VERSION ==='
docker inspect -f '{{.Config.Image}} started={{.State.StartedAt}}' id-business-independent-recharge-native 2>&1
docker exec id-business-independent-recharge-native sh -c 'echo tierPattern=$(grep -c tierPattern /candidate/.runtime/codexdaichong/pricing-checkout.js 2>/dev/null); echo deviceProfile=$(grep -c "会话设备指纹" /candidate/.runtime/codexdaichong/index.js 2>/dev/null); echo checkoutProbe=$(grep -c "CheckoutProbe" /candidate/.runtime/codexdaichong/index.js 2>/dev/null)' 2>&1
echo '=== APP EVENT SUBSCRIBER LOGS ==='
docker logs --since 12h id-business-independent-app 2>&1 | grep -E 'recharge_event_subscriber|order-sync' | tail -40
echo '=== EVENT CHECKPOINT FILE ==='
ls -la /opt/id-business-independent/formal/data/recharge-events.checkpoint.json 2>&1
echo '=== EVENT CHECKPOINT INSPECT ==='
systemd-creds decrypt --name=independent-recharge-events /opt/id-business-independent/formal/private/independent-recharge-events.cred - 2>/dev/null \
  | docker exec -i -e PYTHONPATH=/external-events-runtime id-business-independent-app \
    python3 -B -c "$(printf '%s' '__INSPECT_CHECKPOINT_B64__' | base64 -d)" --in-app 2>&1
echo '=== DISK ==='
df -h /opt /var
"""


def aws(*args, timeout=30):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def render_shell(task=""):
    checkpoint_inspector = base64.b64encode(
        Path(__file__).with_name("inspect_event_checkpoint.py").read_bytes()
    ).decode("ascii")
    return SHELL.replace("__TASK_FILTER__", task).replace("__INSPECT_CHECKPOINT_B64__", checkpoint_inspector)


def main():
    instance = sys.argv[1] if len(sys.argv) > 1 else INSTANCE
    task = sys.argv[2] if len(sys.argv) > 2 else ""
    if task and not re.fullmatch(r"[A-Za-z0-9_.:-]{1,120}", task):
        print("invalid task pattern", file=sys.stderr)
        return 2
    shell = render_shell(task)
    encoded = base64.b64encode(shell.encode("utf-8")).decode("ascii")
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
        print(stdout)
        if stderr:
            print("--- stderr ---")
            print(stderr[:4000])
        return 0 if status == "Success" else 1
    print("diagnostics timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
