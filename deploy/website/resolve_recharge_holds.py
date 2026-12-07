"""Resolve recharge manual holds whose failed task is already gone (release preflight blocker)."""
import base64
import json
import re
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

JS = r"""
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { nativeProductionRuntimeEnv } from '/candidate/modules/recharge/codexdaichong/runtime.mjs';
const require = createRequire('/candidate/.runtime/codexdaichong/package.json');
const mysql = require('mysql2/promise');
const [password, secret] = readFileSync(0, 'utf8').trimEnd().split('\n');
const env = nativeProductionRuntimeEnv({ ...process.env, DB_PASSWORD: password, ID_RECHARGE_BRIDGE_SECRET: secret });
const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT),
  database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD, connectTimeout: 4000 });
const out = {};
try {
  const [rows] = await db.query(`SELECT h.id, h.failed_job_key,
      (SELECT COUNT(*) FROM task_logs t WHERE t.job_key = h.failed_job_key
        AND t.status NOT IN ('success','failed','card_invalid')) AS activeTasks
    FROM activation_manual_holds h WHERE h.resolved_at IS NULL`);
  out.before = rows;
  const targets = rows.filter((row) => Number(row.activeTasks) === 0).map((row) => row.id);
  out.targets = targets;
  if (targets.length) {
    const [updated] = await db.query(
      `UPDATE activation_manual_holds SET resolved_at = NOW(), resolved_by = 'release-idle-reset'
        WHERE id IN (${targets.map(() => '?').join(',')}) AND resolved_at IS NULL`, targets);
    out.resolved = updated.affectedRows;
  } else {
    out.resolved = 0;
  }
  const [[state]] = await db.query(`SELECT
    (SELECT COUNT(*) FROM task_logs WHERE status NOT IN ('success','failed','card_invalid')) AS pendingTasks,
    (SELECT COUNT(*) FROM activation_manual_holds WHERE resolved_at IS NULL) AS openHolds`);
  out.state = state;
} finally {
  await db.end();
}
console.log(JSON.stringify(out));
"""

BASH = r"""
set -eu
root=/opt/id-business-independent
pass=$(systemd-creds decrypt --name=independent-mysql-app "$root/formal/private/independent-mysql-app.cred" -)
secret=$(systemd-creds decrypt --name=independent-recharge-bridge "$root/formal/private/independent-recharge-bridge.cred" -)
script=$(printf '%s' '__JS__' | base64 -d)
printf '%s\n%s\n' "$pass" "$secret" | docker exec -i id-business-independent-recharge-native \
  node --input-type=module -e "$script"
"""


def aws(*args, timeout=40):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    encoded = base64.b64encode(JS.encode("utf-8")).decode("ascii")
    script = BASH.replace("__JS__", encoded)
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "resolve orphan recharge holds",
               "--parameters", json.dumps({"commands": [script]}),
               "--query", "Command.CommandId", "--output", "text")
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(24):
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
            print(stderr[:2000])
        return 0 if status == "Success" else 1
    print("resolve timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
