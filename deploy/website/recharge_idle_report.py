"""Release orphaned card locks that block the recharge release preflight (read-only report first)."""
import base64
import json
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
  const [[state]] = await db.query(`SELECT
    (SELECT COUNT(*) FROM task_logs WHERE status NOT IN ('success','failed','card_invalid')) AS pendingTasks,
    (SELECT COUNT(*) FROM activation_manual_holds WHERE resolved_at IS NULL) AS openHolds,
    (SELECT COUNT(*) FROM cdk_codes WHERE used_at IS NOT NULL AND type = '自助'
      AND NOT EXISTS (SELECT 1 FROM task_logs t WHERE t.cdk_code = cdk_codes.cdk_code)) AS orphanCodes,
    (SELECT COUNT(*) FROM card_assets WHERE in_use = 1) AS cardsInUse,
    (SELECT COUNT(*) FROM phone_assets WHERE in_use = 1) AS phonesInUse,
    (SELECT COUNT(*) FROM pool_emails WHERE registered = 0 AND in_use = 1) AS emailsInUse,
    (SELECT COUNT(*) FROM orbitcard_card_usage WHERE in_use = 1) AS orbitcardInUse`);
  out.state = state;
  const [cards] = await db.query(`SELECT id, in_use FROM card_assets WHERE in_use = 1`);
  out.cards = cards;
  // 选路依赖代理池：总条目、启用数、按国家标注分组
  const [[proxyTotals]] = await db.query(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN p.is_active = 1 THEN 1 ELSE 0 END) AS active
    FROM proxy_assets p`);
  // GROUP BY 直接引用列，避免 COALESCE 混排排序规则导致聚合报错。
  const [proxyByCountry] = await db.query(`SELECT l.country_code AS country,
      COUNT(*) AS total,
      SUM(CASE WHEN p.is_active = 1 THEN 1 ELSE 0 END) AS active
    FROM proxy_assets p
    LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id
    GROUP BY l.country_code ORDER BY total DESC`);
  out.proxyTotals = proxyTotals;
  out.proxyByCountry = proxyByCountry.map(row => ({ ...row, country: row.country ?? '(未标注)' }));
  // 与发布前置的 --require-idle 判定对应：任一非零都会挡住发布。
  const [[assetLocks]] = await db.query(`SELECT
      (SELECT COUNT(*) FROM phone_assets WHERE in_use = 1) AS phoneInUse,
      (SELECT COUNT(*) FROM card_assets WHERE in_use = 1) AS cardInUse,
      (SELECT COUNT(*) FROM pool_emails WHERE registered = 0 AND in_use = 1) AS emailInUse,
      (SELECT COUNT(*) FROM orbitcard_card_usage WHERE in_use = 1) AS orbitInUse`);
  out.assetLocks = assetLocks;
  const [tasks] = await db.query(`SELECT job_key, status, cdk_code, created_at FROM task_logs
    WHERE status NOT IN ('success','failed','card_invalid') LIMIT 10`);
  out.pending = tasks;
  const [holds] = await db.query(`SELECT id, failed_job_key, resolved_at FROM activation_manual_holds
    WHERE resolved_at IS NULL LIMIT 10`);
  out.holds = holds;
  const [timing] = await db.query(`SELECT job_key, status, created_at, updated_at,
      TIMESTAMPDIFF(SECOND, created_at, updated_at) AS seconds
    FROM task_logs ORDER BY created_at DESC LIMIT 8`);
  out.timing = timing;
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
               "--comment", "report recharge idle blockers",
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
    print("report timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
