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
  | grep -aiE 'RechargeRouteError|充值线路|route|选路|proxy' | tail -50 || true
echo "=== ROUTE ERRORS (CONTAINER LOGS, 6h) ==="
for c in id-business-independent-app id-business-independent-recharge id-business-independent-recharge-native; do
  echo "--- $c ---"
  docker logs --since 6h "$c" 2>&1 | grep -aiE 'RechargeRouteError|充值线路|route|选路|proxy_assets|代理池' | tail -25 || true
done
echo "=== ROUTE CONFIG (DB via container) ==="
docker exec id-business-independent-recharge-native node -e '
const fs=require("fs");
const {createRequire}=require("module");
const req=createRequire("/candidate/.runtime/codexdaichong/package.json");
const mysql=req("mysql2/promise");
(async()=>{
  const db=await mysql.createConnection({host:process.env.DB_HOST||"172.17.0.2",port:+(process.env.DB_PORT||3306),user:process.env.DB_USER||"id_redesign_recharge",password:process.env.DB_PASSWORD,database:process.env.DB_NAME||"id_redesign_codexdaichong_prod",connectTimeout:4000});
  const [rows]=await db.query("SELECT config_key, LEFT(config_value,200) AS v FROM app_config WHERE config_key LIKE \"%route%\" OR config_key LIKE \"%region%\"");
  const [[counts]]=await db.query("SELECT COUNT(*) AS total, SUM(is_active=1) AS active FROM proxy_assets");
  const [byCountry]=await db.query("SELECT l.country_code, COUNT(*) AS n, SUM(p.is_active=1) AS a FROM proxy_assets p LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id=p.id GROUP BY l.country_code");
  console.log(JSON.stringify({routeRows:rows,proxyTotals:counts,proxyByCountry:byCountry}));
  await db.end();
})().catch(e=>{console.log("ERR",e.message)});
' 2>&1 | tail -5 || true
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
