import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DATA_ROOT = resolve(process.env.ID_LOCAL_DATA_ROOT || 'D:\\IDBusinessData');

export const PATHS = Object.freeze({
  root: DATA_ROOT,
  sqliteDir: join(DATA_ROOT, 'sqlite'),
  mysqlDir: join(DATA_ROOT, 'mysql'),
  mysqlDataDir: join(DATA_ROOT, 'mysql', 'data'),
  mysqlIni: join(DATA_ROOT, 'mysql', 'my.ini'),
  mysqlBinDir: join(DATA_ROOT, 'mysql-bin', 'PFiles64', 'MySQL', 'MySQL Server 8.4', 'bin'),
  privateDir: join(DATA_ROOT, 'private'),
  mysqlCredsFile: join(DATA_ROOT, 'private', 'mysql.json'),
  bridgeCredsFile: join(DATA_ROOT, 'private', 'bridge.json'),
  driveConfigFile: join(DATA_ROOT, 'private', 'google-drive-backup.json'),
  sheetsConfigFile: join(DATA_ROOT, 'private', 'google-sheets-sync.json'),
  appleRelayConfigFile: join(DATA_ROOT, 'sqlite', 'local-apple-relay.json'),
  websiteAnalyticsConfigFile: join(DATA_ROOT, 'private', 'website-analytics.json'),
  websiteCloudflareConfigFile: join(DATA_ROOT, 'private', 'website-cloudflare.json'),
  websiteStorefrontVisitorsConfigFile: join(DATA_ROOT, 'private', 'website-storefront-visitors.json'),
  websiteVisitsSecretFile: join(DATA_ROOT, 'private', 'website-visits-secret.json'),
  microsoftMailboxConfigFile: join(DATA_ROOT, 'private', 'microsoft-mailbox.json'),
  recipientFile: join(DATA_ROOT, 'private', 'recipient.pem'),
  rechargeOptionsFile: join(DATA_ROOT, 'private', 'recharge-options.json'),
  attachmentsDir: join(DATA_ROOT, 'attachments'),
  rechargeRuntimeDir: join(DATA_ROOT, 'recharge-runtime'),
  mediaWorkerDir: join(DATA_ROOT, 'media-worker'),
  mediaYtdlpPython: join(DATA_ROOT, 'media-worker', 'ytdlp-venv', 'Scripts', 'python.exe'),
  mediaF2Python: join(DATA_ROOT, 'media-worker', 'f2-venv', 'Scripts', 'python.exe'),
  backupsDir: join(DATA_ROOT, 'backups'),
  driveOutboxDir: join(DATA_ROOT, 'backups', 'drive-outbox'),
  mysqlOutboxDir: join(DATA_ROOT, 'backups', 'mysql-outbox'),
  receiptsDir: join(DATA_ROOT, 'backups', 'receipts'),
  logsDir: join(DATA_ROOT, 'logs'),
  tmpDir: join(DATA_ROOT, 'tmp'),
  playwrightBrowsersDir: join(DATA_ROOT, 'playwright-browsers'),
  clientProfileDir: join(DATA_ROOT, 'client-profile'),
  codexdaichongDir: join(PROJECT_ROOT, '.runtime', 'codexdaichong')
});

export const PORTS = Object.freeze({
  app: Number(process.env.ID_LOCAL_APP_PORT || 4348),
  supervisor: Number(process.env.ID_LOCAL_SUPERVISOR_PORT || 4349),
  rechargeAdapter: Number(process.env.ID_LOCAL_RECHARGE_ADAPTER_PORT || 4350),
  rechargeNative: Number(process.env.ID_LOCAL_RECHARGE_NATIVE_PORT || 3000),
  mysql: Number(process.env.ID_LOCAL_MYSQL_PORT || 13306),
  vendureGateway: Number(process.env.ID_LOCAL_VENDURE_GATEWAY_PORT || 44570),
  mediaWorker: Number(process.env.ID_LOCAL_MEDIA_WORKER_PORT || 8787)
});

export function ensureDataDirectories() {
  for (const dir of [
    PATHS.root, PATHS.sqliteDir, PATHS.mysqlDir, PATHS.mysqlDataDir, PATHS.privateDir,
    PATHS.attachmentsDir, PATHS.rechargeRuntimeDir, PATHS.backupsDir,
    PATHS.driveOutboxDir, PATHS.mysqlOutboxDir, PATHS.receiptsDir,
    PATHS.logsDir, PATHS.tmpDir, PATHS.playwrightBrowsersDir, PATHS.clientProfileDir
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function loadOrCreateBridgeSecret() {
  ensureDataDirectories();
  if (existsSync(PATHS.bridgeCredsFile)) {
    const parsed = JSON.parse(readFileSync(PATHS.bridgeCredsFile, 'utf8'));
    if (typeof parsed?.secret === 'string' && parsed.secret.length >= 64) return parsed.secret;
  }
  const secret = randomBytes(32).toString('hex');
  writeFileSync(PATHS.bridgeCredsFile, JSON.stringify({ secret }, null, 2) + '\n');
  return secret;
}

export function loadMysqlCreds() {
  if (!existsSync(PATHS.mysqlCredsFile)) return null;
  return JSON.parse(readFileSync(PATHS.mysqlCredsFile, 'utf8'));
}

export function loadDriveConfig() {
  if (!existsSync(PATHS.driveConfigFile)) return null;
  return JSON.parse(readFileSync(PATHS.driveConfigFile, 'utf8'));
}

export function loadSheetsConfig() {
  if (!existsSync(PATHS.sheetsConfigFile)) return null;
  return JSON.parse(readFileSync(PATHS.sheetsConfigFile, 'utf8'));
}

export function loadRechargeOptions() {
  if (!existsSync(PATHS.rechargeOptionsFile)) return {};
  return JSON.parse(readFileSync(PATHS.rechargeOptionsFile, 'utf8'));
}
