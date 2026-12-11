"""Remove one receipt-less release directory left behind by a failed attempt."""
import json
import re
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"


def main():
    sha = sys.argv[1] if len(sys.argv) > 1 else ""
    if not re.fullmatch(r"[a-f0-9]{40}", sha):
        print("invalid sha", file=sys.stderr)
        return 2
    sha12 = sha[:12]
    script = f"""
set -eu
root=/opt/id-business-independent
target="$root/releases/{sha}"
if [ -d "$target" ]; then
  [ ! -f "$target/operations/release.receipt.json" ] || {{ echo has_receipt; exit 2; }}
  rm -rf "$target"
  echo removed_release_dir
fi
for leftover in \\
  "$root/formal/operations/run-vendure-worker-{sha}" \\
  "/etc/systemd/system/id-business-independent-recharge-native.service.d/.99-id-managed-native-release.conf.{sha12}" \\
  "/etc/systemd/system/id-business-independent-vendure-worker.service.d/.99-id-managed-worker-release.conf.{sha12}" \\
  "/etc/systemd/system/id-business-independent-recharge-adapter.service.d/.99-id-managed-adapter-release.conf.{sha12}" \\
  "/etc/systemd/system/id-business-independent-app.service.d/.99-id-managed-app-release.conf.{sha12}"; do
  if [ -e "$leftover" ] || [ -L "$leftover" ]; then
    rm -f "$leftover"
    echo "removed:$leftover"
  fi
done
echo done
"""
    sent = subprocess.run(["aws", "ssm", "send-command", "--instance-ids", INSTANCE,
                           "--document-name", "AWS-RunShellScript",
                           "--comment", "reset receipt-less release directory",
                           "--parameters", json.dumps({"commands": [script]}),
                           "--query", "Command.CommandId", "--output", "text"],
                          capture_output=True, text=True, timeout=60)
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(24):
        time.sleep(5)
        polled = subprocess.run(["aws", "ssm", "get-command-invocation", "--command-id", command_id,
                                 "--instance-id", INSTANCE,
                                 "--query", "[Status,StandardOutputContent,StandardErrorContent]",
                                 "--output", "json"], capture_output=True, text=True, timeout=60)
        if polled.returncode:
            continue
        status, stdout, stderr = json.loads(polled.stdout)
        if status in ("Pending", "InProgress", "Delayed"):
            continue
        print("status:", status)
        print(stdout)
        if stderr:
            print("--- stderr ---")
            print(stderr[:2000])
        return 0 if status == "Success" else 1
    print("reset timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
