import { createRequire } from 'node:module';
import { join } from 'node:path';
import { adapterPaymentApprovals } from '../modules/recharge/codexdaichong/payment-approval-api.mjs';
import { createNativeAddressReplenisher, createNativeAdminTokenIssuer, createNativeCardStop, readRedeemStock, startNativeRechargeAdapter } from '../modules/recharge/codexdaichong/native-adapter.mjs';
import { createNativeRechargeRouting } from '../modules/recharge/codexdaichong/native-routing.mjs';
import { createManualRouteTickets } from '../modules/recharge/codexdaichong/manual-routing-service.mjs';
import { resolveNativeAdminTokenSecret } from '../modules/recharge/codexdaichong/native-secret.mjs';
import { loadMysqlCreds, loadOrCreateBridgeSecret, PATHS, PORTS } from './config.mjs';

const creds = loadMysqlCreds();
if (!creds) throw new Error('缺少本地 MySQL 凭据：' + PATHS.mysqlCredsFile);

const secret = process.env.ID_RECHARGE_BRIDGE_SECRET || loadOrCreateBridgeSecret();
const nativeUrl = process.env.ID_RECHARGE_NATIVE_URL || `http://127.0.0.1:${PORTS.rechargeNative}`;
const port = Number(process.env.PORT || PORTS.rechargeAdapter);
const directory = PATHS.codexdaichongDir;

const requireFromCopy = createRequire(join(directory, 'package.json'));
const nativeAuth = requireFromCopy('./admin-auth.js');
const nativeSecret = resolveNativeAdminTokenSecret({ ...process.env, ID_RECHARGE_BRIDGE_SECRET: secret });

const pool = requireFromCopy('mysql2/promise').createPool({
  host: creds.host || '127.0.0.1',
  port: Number(creds.port || PORTS.mysql),
  database: creds.database,
  user: creds.user,
  password: creds.password,
  connectionLimit: 4,
  connectTimeout: 5000
});

const getNativeAdminToken = createNativeAdminTokenIssuer({
  issueSignedToken: nativeAuth.issueSignedToken,
  secret: nativeSecret,
  async readPasswordVersion() {
    const [rows] = await pool.execute(
      { sql: 'SELECT config_value FROM app_config WHERE config_key = ?', timeout: 3000 },
      ['admin_password_version']
    );
    return rows.length === 1 ? Number(rows[0].config_value) : NaN;
  }
});

const manualRoutes = createManualRouteTickets(createNativeRechargeRouting({
  engineDir: directory,
  store: {
    async runQuery(sql, values = []) {
      const [rows] = await pool.execute({ sql, timeout: 3000 }, values);
      return rows;
    }
  }
}));

const addressReplenisher = createNativeAddressReplenisher(pool, {
  nativeUrl,
  getNativeAdminToken
});

const adapter = await startNativeRechargeAdapter({
  nativeUrl,
  secret,
  getNativeAdminToken,
  manualRoutes,
  paymentApprovals: adapterPaymentApprovals(pool),
  stopCardUse: createNativeCardStop(pool),
  redeemStock: () => readRedeemStock(pool),
  addressReplenisher
}, port);

console.log(`本地代充适配器已就绪：http://127.0.0.1:${port} -> ${nativeUrl}`);

// Peripheral automatic low-water-mark US tax-free address stock check (non-blocking, respects manual clear pause).
const initialAddressCheck = setTimeout(() => {
  void addressReplenisher.checkAndReplenish({ respectClearPause: true }).catch(() => {});
}, 3000);
initialAddressCheck.unref();
const addressCheckInterval = setInterval(() => {
  void addressReplenisher.checkAndReplenish({ respectClearPause: true }).catch(() => {});
}, 10 * 60_000);
addressCheckInterval.unref();

let closing;
const stop = () => {
  clearTimeout(initialAddressCheck);
  clearInterval(addressCheckInterval);
  closing ??= adapter.close().finally(() => pool.end()).catch(() => { process.exitCode = 1; });
  return closing;
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
