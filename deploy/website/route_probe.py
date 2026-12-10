"""Read-only: how many proxies can actually be selected for each plan region."""
import json
import subprocess
import sys
import time

INSTANCE = "i-0838cebf64f0e2a89"

BASH = r"""
set -u
root=/opt/id-business-independent
pass=$(systemd-creds decrypt --name=independent-mysql-app "$root/formal/private/independent-mysql-app.cred" -)
cat > /tmp/route_probe.mjs <<'EOF'
import { createRequire } from 'node:module';
const require = createRequire('/candidate/.runtime/codexdaichong/package.json');
const mysql = require('mysql2/promise');
const password = process.env.DB_PASSWORD;
const db = await mysql.createConnection({
  host: process.env.DB_HOST || '172.17.0.2',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'id_redesign_recharge',
  password,
  database: process.env.DB_NAME || 'id_redesign_codexdaichong_prod',
  connectTimeout: 5000
});
const out = {};
const [[totals]] = await db.query('SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM proxy_assets');
out.totals = totals;
const [byLabel] = await db.query(`SELECT l.country_code, COUNT(*) AS n, SUM(p.is_active = 1) AS a
  FROM proxy_assets p LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id
  GROUP BY l.country_code`);
out.byLabel = byLabel;
const [types] = await db.query(`SELECT c.config_value AS type, COUNT(*) AS n
  FROM proxy_assets p LEFT JOIN app_config c ON c.config_key = CONCAT('id_recharge_proxy_type:', p.id)
  GROUP BY c.config_value`);
out.types = types;
const [routes] = await db.query(`SELECT config_key, LEFT(config_value, 120) AS value FROM app_config
  WHERE config_key LIKE '%route%' OR config_key LIKE '%region%'`);
out.routes = routes;
const [[probeRows]] = await db.query(`SELECT COUNT(*) AS sets FROM id_recharge_proxy_probes`).catch(() => [[{ sets: 'no_table' }]]);
out.probeRows = probeRows;
console.log(JSON.stringify(out));
await db.end();
EOF
docker cp /tmp/route_probe.mjs id-business-independent-recharge-native:/tmp/route_probe.mjs
docker exec -e DB_PASSWORD="$pass" id-business-independent-recharge-native node /tmp/route_probe.mjs
rm -f /tmp/route_probe.mjs
"""


def aws(*args, timeout=60):
    return subprocess.run(["aws", *args], capture_output=True, text=True, timeout=timeout)


def main():
    sent = aws("ssm", "send-command", "--instance-ids", INSTANCE,
               "--document-name", "AWS-RunShellScript",
               "--comment", "probe route candidates",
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
            print(stderr[:2000])
        return 0 if status == "Success" else 1
    print("timed out", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
