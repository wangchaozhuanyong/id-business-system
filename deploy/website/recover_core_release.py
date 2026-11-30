"""Recover the recharge periphery after a failed native cutover (gate off, adapter and worker on)."""
import base64
import json
import re
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

SHELL = r"""
set -eu
sha='__SHA__'
root=/opt/id-business-independent
admission="$root/formal/data/vendure-admission"
source="$root/releases/$sha/source"
echo '=== GATE ==='
if [ -f "$source/deploy/recharge-core/release-gate.py" ]; then
  python3 "$source/deploy/recharge-core/release-gate.py" disable "$sha" || echo 'gate-disable-failed'
else
  echo 'gate-script-missing'
fi
echo '=== ADMISSION MARKER ==='
if [ -e "$admission/.recharge-core-pause-$sha" ] && [ ! -e "$admission/accept-submissions" ]; then
  ln "$admission/.recharge-core-pause-$sha" "$admission/accept-submissions" && rm -f "$admission/.recharge-core-pause-$sha"
  echo 'marker-restored'
else
  echo 'marker-unchanged'
fi
echo '=== SERVICES ==='
systemctl start id-business-independent-recharge.service || echo 'adapter-start-failed'
systemctl start id-business-independent-vendure-worker.service || echo 'worker-start-failed'
sleep 4
systemctl is-active id-business-independent-recharge.service id-business-independent-recharge-native.service id-business-independent-vendure-worker.service || true
echo '=== CONTAINERS ==='
docker ps --format '{{.Names}}|{{.Status}}'
echo '=== ADMISSION DIR ==='
ls -la "$admission"
echo '=== GATE MARK ==='
grep -c 'BEGIN ID CORE RELEASE' "$root/formal/gateway/Caddyfile" || true
"""


def aws(*args, timeout=30):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    sha = sys.argv[1] if len(sys.argv) > 1 else ""
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        print("invalid sha", file=sys.stderr)
        return 2
    encoded = base64.b64encode(SHELL.replace("__SHA__", sha).encode("utf-8")).decode("ascii")
    command = "echo " + encoded + " | base64 -d | bash"
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "recover recharge periphery",
               "--parameters", json.dumps({"commands": [command]}),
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
    print("recovery timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
