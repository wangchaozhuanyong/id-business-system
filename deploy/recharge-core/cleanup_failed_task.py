"""Delete one failed manual recharge task on the production host (explicit user request)."""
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
const jobKey = process.argv[process.argv.length - 1];
const db = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT),
  database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD, connectTimeout: 4000 });
const out = {};
try {
  const [tasks] = await db.query('SELECT id, job_key, status, cdk_code, created_at FROM task_logs WHERE job_key = ?', [jobKey]);
  out.tasks = tasks;
  const [holds] = await db.query('SELECT id, failed_job_key, cdk_code, resolved_at FROM activation_manual_holds WHERE failed_job_key = ?', [jobKey]);
  out.holds = holds;
  if (tasks.length && tasks.every((row) => row.status === 'manual')) {
    const [deleted] = await db.query('DELETE FROM task_logs WHERE job_key = ? AND status = ?', [jobKey, 'manual']);
    out.deleted = deleted.affectedRows;
  } else {
    out.deleted = 0;
    out.skipped = 'task_not_manual_or_missing';
  }
  const [resolved] = await db.query("UPDATE activation_manual_holds SET resolved_at = NOW(), resolved_by = 'failed-task-cleanup' WHERE failed_job_key = ? AND resolved_at IS NULL", [jobKey]);
  out.holdsResolved = resolved.affectedRows;
  const [[state]] = await db.query(`SELECT
    (EXISTS(SELECT 1 FROM task_logs WHERE status NOT IN ('success','failed','card_invalid'))) AS pendingTasks,
    (EXISTS(SELECT 1 FROM activation_manual_holds WHERE resolved_at IS NULL)) AS openHolds,
    (EXISTS(SELECT 1 FROM cdk_codes AS code WHERE code.used_at IS NOT NULL AND code.type = '自助'
      AND NOT EXISTS(SELECT 1 FROM task_logs AS task WHERE task.cdk_code = code.cdk_code))) AS orphanCodes,
    (EXISTS(SELECT 1 FROM phone_assets WHERE in_use = 1) OR EXISTS(SELECT 1 FROM card_assets WHERE in_use = 1)
      OR EXISTS(SELECT 1 FROM pool_emails WHERE registered = 0 AND in_use = 1)
      OR EXISTS(SELECT 1 FROM orbitcard_card_usage WHERE in_use = 1)) AS assetsLocked`);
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
  node --input-type=module -e "$script" -- '__JOB__'
"""


def aws(*args, timeout=30):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    job = sys.argv[1] if len(sys.argv) > 1 else "1796032447680-dtap5yvbdiiu"
    if not re.fullmatch(r"[0-9]{10,16}-[a-z0-9]{8,24}", job):
        print("invalid job key", file=sys.stderr)
        return 2
    encoded = base64.b64encode(JS.encode("utf-8")).decode("ascii")
    script = BASH.replace("__JS__", encoded).replace("__JOB__", job)
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "delete failed manual recharge task",
               "--parameters", json.dumps({"commands": [script]}),
               "--query", "Command.CommandId", "--output", "text")
    if sent.returncode:
        print(sent.stderr, file=sys.stderr)
        return 1
    command_id = sent.stdout.strip()
    print("SSM command:", command_id, flush=True)
    for _ in range(36):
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
    print("cleanup timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
