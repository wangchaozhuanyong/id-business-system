import { createDecipheriv, createHash, privateDecrypt, constants as cryptoConstants } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { ensureDataDirectories, loadMysqlCreds, PATHS, PROJECT_ROOT } from './config.mjs';

ensureDataDirectories();

const bundlePath = process.argv[2] || join(PATHS.backupsDir, 'aws-live-bundle.enc');
const privateKeyPath = join(PATHS.privateDir, 'migration-transfer-private.pem');

if (!existsSync(bundlePath)) {
  console.error('找不到加密迁移包：' + bundlePath);
  process.exit(1);
}
if (!existsSync(privateKeyPath)) {
  console.error('找不到本机解密私钥：' + privateKeyPath);
  process.exit(1);
}

const raw = readFileSync(bundlePath);
if (raw.subarray(0, 4).toString('ascii') !== 'IDMG') {
  throw new Error('迁移包文件头格式无效');
}
const headerLen = raw.readUInt32BE(4);
const header = JSON.parse(raw.subarray(8, 8 + headerLen).toString('utf8'));
const cipherBytes = raw.subarray(8 + headerLen);

const privateKeyPem = readFileSync(privateKeyPath, 'utf8');
const aesKey = privateDecrypt({
  key: privateKeyPem,
  padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
  oaepHash: 'sha256'
}, Buffer.from(header.wrappedKey, 'base64'));

const decipher = createDecipheriv('aes-256-gcm', aesKey, Buffer.from(header.iv, 'base64'));
decipher.setAuthTag(Buffer.from(header.tag, 'base64'));
const plainTarGz = Buffer.concat([decipher.update(cipherBytes), decipher.final()]);
aesKey.fill(0);

const actualSha = createHash('sha256').update(plainTarGz).digest('hex');
if (header.plainSha256 && actualSha !== header.plainSha256) {
  throw new Error(`SHA-256 校验不匹配: expected=${header.plainSha256} actual=${actualSha}`);
}
console.log(`✅ 迁移包解密并校验通过（${(plainTarGz.length / 1024 / 1024).toFixed(2)} MiB，SHA-256=${actualSha.slice(0, 16)}…）`);

const stageDir = join(PATHS.backupsDir, '_migration_stage');
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });
const tarGzPath = join(stageDir, 'bundle.tar.gz');
writeFileSync(tarGzPath, plainTarGz);

execFileSync('python', [
  '-c',
  'import tarfile, sys; tarfile.open(sys.argv[1], "r:gz", encoding="utf-8").extractall(sys.argv[2])',
  tarGzPath,
  stageDir
], { stdio: 'inherit' });

function copyIfExists(src, dst) {
  if (!existsSync(src)) return false;
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  return true;
}

function copyTree(src, dst) {
  if (!existsSync(src)) return 0;
  mkdirSync(dst, { recursive: true });
  let count = 0;
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, entry.name);
    const d = join(dst, entry.name);
    if (entry.isDirectory()) count += copyTree(s, d);
    else if (entry.isFile()) { copyFileSync(s, d); count++; }
  }
  return count;
}

// 1. Restore SQLite + key + auth + relay files into D:\IDBusinessData\sqlite
const sqliteFiles = [
  'local-business.sqlite',
  'local-business.sqlite.key',
  'local-auth.json',
  'local-auth.json.security.json',
  'local-apple-relay.json'
];
for (const name of sqliteFiles) {
  const ok = copyIfExists(join(stageDir, 'sqlite', name), join(PATHS.sqliteDir, name));
  console.log(`  [SQLite] ${name}: ${ok ? '已导入' : '无此文件（跳过）'}`);
}

// 2. Restore decrypted secrets (bridge, recharge-options, Google Drive backup config & recipient.pem)
const secretsDir = join(stageDir, 'secrets');
if (existsSync(join(secretsDir, 'independent-recharge-bridge.txt'))) {
  const secret = readFileSync(join(secretsDir, 'independent-recharge-bridge.txt'), 'utf8').trim();
  if (secret.length >= 64) {
    writeFileSync(PATHS.bridgeCredsFile, JSON.stringify({ secret }, null, 2) + '\n');
    console.log('  [Secret] bridge secret: 已同步');
  }
}
if (existsSync(join(secretsDir, 'independent-recharge-options.txt'))) {
  const opts = JSON.parse(readFileSync(join(secretsDir, 'independent-recharge-options.txt'), 'utf8').trim());
  writeFileSync(PATHS.rechargeOptionsFile, JSON.stringify(opts, null, 2) + '\n');
  console.log('  [Secret] recharge-options: 已同步');
}

// 3. Restore Google Drive backup config + recipient.pem + checkpoint (rewriting paths to D:\IDBusinessData)
const driveSrcDir = join(stageDir, 'google-drive-backup');
if (existsSync(join(driveSrcDir, 'recipient.pem'))) {
  copyFileSync(join(driveSrcDir, 'recipient.pem'), PATHS.recipientFile);
  console.log('  [Google Drive] recipient.pem: 已同步');
}
if (existsSync(join(driveSrcDir, 'outbox', 'checkpoint.json'))) {
  copyFileSync(join(driveSrcDir, 'outbox', 'checkpoint.json'), join(PATHS.driveOutboxDir, 'checkpoint.json'));
  console.log('  [Google Drive] outbox/checkpoint.json: 已同步（断点无缝延续）');
}
const driveConfigCandidates = [
  join(secretsDir, 'google-drive-backup-config.json'),
  join(driveSrcDir, 'config.json'),
  join(driveSrcDir, 'backup-config.json')
];
const foundDriveConfig = driveConfigCandidates.find(p => existsSync(p));
if (foundDriveConfig) {
  const parsed = JSON.parse(readFileSync(foundDriveConfig, 'utf8'));
  const localDriveConfig = {
    ...parsed,
    dataDir: PATHS.sqliteDir,
    outbox: PATHS.driveOutboxDir,
    recipientFile: PATHS.recipientFile
  };
  writeFileSync(PATHS.driveConfigFile, JSON.stringify(localDriveConfig, null, 2) + '\n');
  console.log('  [Google Drive] google-drive-backup.json: 已同步并重写为 D:\\IDBusinessData 路径');
} else {
  console.warn('  ⚠️ 未在迁移包中找到 Google Drive JSON 配置文件，请检查导出清单');
}

// 4. Restore recharge-data & attachments
const copiedRecharge = copyTree(join(stageDir, 'recharge-data'), PATHS.rechargeRuntimeDir);
console.log(`  [Recharge Data] 已同步 ${copiedRecharge} 个文件`);
const copiedAttachments = copyTree(join(stageDir, 'attachments'), PATHS.attachmentsDir);
if (copiedAttachments) console.log(`  [Attachments] 已同步 ${copiedAttachments} 个附件`);

// 5. Import MySQL dump into local portable MySQL 8.4 (127.0.0.1:13306)
const mysqlSqlPath = join(stageDir, 'mysql.sql');
const creds = loadMysqlCreds();
if (existsSync(mysqlSqlPath) && creds) {
  const mysqlExe = join(PATHS.mysqlBinDir, 'mysql.exe');
  const sqlBuf = readFileSync(mysqlSqlPath);
  execFileSync(mysqlExe, [
    '--protocol=TCP', `-h${creds.host || '127.0.0.1'}`, `-P${creds.port}`,
    `-u${creds.user}`, creds.database
  ], {
    input: sqlBuf,
    env: { ...process.env, MYSQL_PWD: creds.password },
    stdio: ['pipe', 'inherit', 'inherit']
  });
  // Ensure id_recharge_proxy_stats table exists so routing stats no longer warn.
  const statsMigration = readFileSync(join(PROJECT_ROOT, 'modules', 'recharge', 'codexdaichong', 'ip-selection-migration.sql'), 'utf8');
  execFileSync(mysqlExe, [
    '--protocol=TCP', `-h${creds.host || '127.0.0.1'}`, `-P${creds.port}`,
    `-u${creds.user}`, creds.database
  ], {
    input: statsMigration,
    env: { ...process.env, MYSQL_PWD: creds.password },
    stdio: ['pipe', 'inherit', 'inherit']
  });
  const counts = execFileSync(mysqlExe, [
    '--protocol=TCP', `-h${creds.host || '127.0.0.1'}`, `-P${creds.port}`,
    `-u${creds.user}`, creds.database, '-Nse',
    `SELECT CONCAT('cdk_codes=',(SELECT COUNT(*) FROM cdk_codes),
      ', card_assets=',(SELECT COUNT(*) FROM card_assets),
      ', proxy_assets=',(SELECT COUNT(*) FROM proxy_assets),
      ', task_logs=',(SELECT COUNT(*) FROM task_logs),
      ', id_recharge_proxy_stats=',(SELECT COUNT(*) FROM id_recharge_proxy_stats));`
  ], {
    env: { ...process.env, MYSQL_PWD: creds.password },
    encoding: 'utf8'
  });
  console.log(`✅ MySQL 导入完成：${counts.trim()}`);
}

// 6. Clean up temporary decrypted staging directory
rmSync(stageDir, { recursive: true, force: true });

// 7. Verify SQLite business data readability
try {
  const out = execFileSync(process.execPath, [
    join(PROJECT_ROOT, 'server', 'business-reconcile-cli.mjs'),
    '--data-dir', PATHS.sqliteDir
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  console.log('✅ SQLite 业务库对账验证通过（摘要前 600 字符）：\n' + out.slice(0, 600));
} catch (error) {
  console.warn('ℹ️ SQLite 对账脚本返回状态码 ' + error.status + '，输出：\n' + (error.stdout || error.stderr || error.message).slice(0, 600));
}
