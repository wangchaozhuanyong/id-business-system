import { createCipheriv, createHash, publicEncrypt, randomBytes, randomUUID, constants as cryptoConstants } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, renameSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGoogleBackupRequest } from '../server/backup/cloud-drive.mjs';
import { selectPrunableBackups } from '../server/backup/cloud-worker.mjs';
import { readWorkerReceipt } from '../server/monitoring-worker-receipts.mjs';
import { ensureDataDirectories, loadDriveConfig, loadMysqlCreds, PATHS } from './config.mjs';

const FILES_API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const INTERVAL_MS = 30 * 60 * 1000;
const RECEIPT_REFRESH_MS = 60 * 1000;
const CHUNK_SIZE = 1024 * 1024;
const PREFIX = '新版MySQL全量-';
const SUFFIX = '.idbackup';

function runMysqldump(creds) {
  const dumpExe = join(PATHS.mysqlBinDir, 'mysqldump.exe');
  if (!existsSync(dumpExe)) throw new Error('MYSQLDUMP_NOT_FOUND');
  return new Promise((resolve, reject) => {
    const child = execFile(dumpExe, [
      '--protocol=TCP',
      `-h${creds.host || '127.0.0.1'}`,
      `-P${creds.port}`,
      `-u${creds.user}`,
      '--single-transaction',
      '--skip-lock-tables',
      '--no-tablespaces',
      '--set-gtid-purged=OFF',
      '--databases', creds.database
    ], {
      env: { ...process.env, MYSQL_PWD: creds.password },
      maxBuffer: 128 * 1024 * 1024,
      encoding: 'buffer',
      timeout: 120_000
    }, (error, stdout, stderr) => {
      if (error) {
        const msg = stderr?.toString('utf8')?.trim() || error.message;
        return reject(new Error('MYSQLDUMP_FAILED: ' + msg.slice(0, 200)));
      }
      resolve(stdout);
    });
    child.on('error', reject);
  });
}

function sealMysqlBuffer(plainBuffer, recipientPem, { database, capturedAt }) {
  const plainSha256 = createHash('sha256').update(plainBuffer).digest('hex');
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  const wrappedKey = publicEncrypt({
    key: recipientPem,
    padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: 'sha256'
  }, key);
  key.fill(0);
  const header = Buffer.from(JSON.stringify({
    format: 'independent-mysql-drive-v1',
    database,
    capturedAt,
    plainBytes: plainBuffer.length,
    plainSha256,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    wrappedKey: wrappedKey.toString('base64')
  }), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length, 0);
  const archive = Buffer.concat([Buffer.from('IDMY', 'ascii'), len, header, encrypted]);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  return { archive, sha256, size: archive.length, plainSha256, plainBytes: plainBuffer.length };
}

async function readJson(response) {
  const text = await response.text();
  return JSON.parse(text);
}

async function uploadAndVerifyToDrive(request, { folder, source, batchId, filePath, size, sha256 }) {
  const idRes = await readJson(await request(`${FILES_API}/generateIds?count=1&space=drive&type=files`));
  const remoteId = idRes.ids?.[0];
  if (!remoteId) throw new Error('DRIVE_ID_INVALID');
  const appProperties = { format: 'independent-mysql-drive-v1', source, batch: batchId };
  const initRes = await request(`${UPLOAD_API}?uploadType=resumable&supportsAllDrives=true`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-upload-content-type': 'application/octet-stream',
      'x-upload-content-length': String(size)
    },
    body: JSON.stringify({
      id: remoteId,
      name: `${PREFIX}${batchId}${SUFFIX}`,
      mimeType: 'application/octet-stream',
      parents: [folder],
      appProperties
    })
  });
  const location = initRes.headers.get('location');
  await initRes.body?.cancel();
  if (!location) throw new Error('DRIVE_SESSION_INVALID');

  const input = await open(filePath, 'r');
  try {
    let offset = 0;
    while (offset < size) {
      const bytes = Buffer.alloc(Math.min(CHUNK_SIZE, size - offset));
      const { bytesRead } = await input.read(bytes, 0, bytes.length, offset);
      if (bytesRead !== bytes.length) throw new Error('DRIVE_LOCAL_FILE_CHANGED');
      const part = await request(location, {
        method: 'PUT',
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(bytes.length),
          'content-range': `bytes ${offset}-${offset + bytes.length - 1}/${size}`
        },
        body: bytes
      }, [308]);
      await part.body?.cancel();
      offset += bytes.length;
    }
  } finally {
    await input.close();
  }

  const meta = await readJson(await request(
    `${FILES_API}/${remoteId}?supportsAllDrives=true&fields=id,parents,size,sha256Checksum,trashed,appProperties`
  ));
  if (meta.id !== remoteId || meta.trashed || meta.size !== String(size) || meta.sha256Checksum !== sha256) {
    throw new Error('DRIVE_VERIFY_MISMATCH');
  }
  return { remoteId, sha256, size };
}

async function pruneOldMysqlBackups(request, { folder, source, excludeId }) {
  const q = `'${folder}' in parents and trashed = false`;
  const list = await readJson(await request(
    `${FILES_API}?supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=200&fields=files(id,name,size,createdTime,modifiedTime,appProperties)&q=${encodeURIComponent(q)}`
  ));
  const mine = (list.files || []).filter(file =>
    file.name?.startsWith(PREFIX) && file.name?.endsWith(SUFFIX) &&
    file.appProperties?.format === 'independent-mysql-drive-v1' &&
    file.appProperties?.source === source
  );
  const prunable = selectPrunableBackups(mine, { excludeIds: new Set([excludeId]) });
  for (const file of prunable) {
    await request(`${FILES_API}/${file.id}?supportsAllDrives=true`, { method: 'DELETE' }, [404]).catch(() => {});
  }
}

async function writeUnifiedBackupReceipt(mysqlState) {
  mkdirSync(PATHS.receiptsDir, { recursive: true });
  const driveReceipt = await readWorkerReceipt(PATHS.driveOutboxDir, 'backup');
  const now = Date.now();
  const report = {
    at: now,
    mysqlTimerActive: true,
    mysqlAttemptFailed: Boolean(mysqlState.lastFailed),
    drive: driveReceipt,
    mysql: mysqlState.lastVerified ? {
      capturedAt: mysqlState.lastVerified.capturedAt,
      verifiedAt: mysqlState.lastVerified.verifiedAt,
      recoveryStatus: 'verified',
      completeAt: mysqlState.lastVerified.capturedAt
    } : null
  };
  const tmp = join(PATHS.receiptsDir, `.backup-status.${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n');
  renameSync(tmp, join(PATHS.receiptsDir, 'backup-status.json'));
}

const statePath = join(PATHS.backupsDir, 'mysql-drive-state.json');
function loadState() {
  if (!existsSync(statePath)) return { lastVerified: null, lastFailed: false, lastSha: null };
  try { return JSON.parse(readFileSync(statePath, 'utf8')); }
  catch { return { lastVerified: null, lastFailed: false, lastSha: null }; }
}
function saveState(state) {
  const tmp = statePath + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, statePath);
}

async function runOnce(state) {
  const creds = loadMysqlCreds();
  const driveConfig = loadDriveConfig();
  if (!creds || !driveConfig) {
    throw new Error('BACKUP_CONFIG_MISSING');
  }
  const recipientPath = driveConfig.recipientFile || PATHS.recipientFile;
  const recipientPem = readFileSync(recipientPath, 'utf8');
  const request = createGoogleBackupRequest({ oauth: driveConfig.oauth });
  const capturedAt = Date.now();
  const dump = await runMysqldump(creds);
  const sealed = sealMysqlBuffer(dump, recipientPem, { database: creds.database, capturedAt });
  const batchId = `${new Date(capturedAt).toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const archiveFile = join(PATHS.mysqlOutboxDir, `${batchId}${SUFFIX}`);
  writeFileSync(archiveFile, sealed.archive);
  try {
    const uploaded = await uploadAndVerifyToDrive(request, {
      folder: driveConfig.folder,
      source: driveConfig.source,
      batchId,
      filePath: archiveFile,
      size: sealed.size,
      sha256: sealed.sha256
    });
    const verifiedAt = Date.now();
    state.lastVerified = {
      batchId,
      remoteId: uploaded.remoteId,
      sha256: uploaded.sha256,
      size: uploaded.size,
      plainBytes: sealed.plainBytes,
      plainSha256: sealed.plainSha256,
      capturedAt,
      verifiedAt
    };
    state.lastFailed = false;
    state.lastSha = sealed.plainSha256;
    saveState(state);
    await pruneOldMysqlBackups(request, {
      folder: driveConfig.folder,
      source: driveConfig.source,
      excludeId: uploaded.remoteId
    }).catch(() => {});
    await writeUnifiedBackupReceipt(state);
    console.log(JSON.stringify({ status: 'mysql_drive_backup_verified', ...state.lastVerified }));
    return state.lastVerified;
  } finally {
    if (existsSync(archiveFile)) {
      try { unlinkSync(archiveFile); } catch {}
    }
  }
}

async function main() {
  ensureDataDirectories();
  const once = process.argv.includes('--once');
  const state = loadState();
  if (once) {
    await runOnce(state);
    return;
  }
  const shutdown = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => shutdown.abort());

  // Periodically refresh the unified receipt so monitoring stays current.
  const refreshTimer = setInterval(() => {
    void writeUnifiedBackupReceipt(state).catch(() => {});
  }, RECEIPT_REFRESH_MS);
  refreshTimer.unref();

  let nextBackupAt = 0;
  while (!shutdown.signal.aborted) {
    if (Date.now() >= nextBackupAt) {
      try {
        await runOnce(state);
        nextBackupAt = Date.now() + INTERVAL_MS;
      } catch (error) {
        state.lastFailed = true;
        saveState(state);
        await writeUnifiedBackupReceipt(state).catch(() => {});
        console.error(JSON.stringify({ status: 'mysql_drive_backup_failed', error: error.message }));
        nextBackupAt = Date.now() + 2 * 60 * 1000;
      }
    }
    await delay(15_000, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
