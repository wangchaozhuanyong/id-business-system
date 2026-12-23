import { spawn, execFile } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveNativeAdminTokenSecret } from '../modules/recharge/codexdaichong/native-secret.mjs';
import {
  ensureDataDirectories,
  loadDriveConfig,
  loadMysqlCreds,
  loadOrCreateBridgeSecret,
  loadRechargeOptions,
  loadSheetsConfig,
  PATHS,
  PORTS,
  PROJECT_ROOT
} from './config.mjs';

ensureDataDirectories();

const LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function pruneOldLogs() {
  try {
    const cutoff = Date.now() - LOG_RETENTION_MS;
    for (const name of readdirSync(PATHS.logsDir)) {
      if (!name.endsWith('.log')) continue;
      const full = join(PATHS.logsDir, name);
      try {
        if (statSync(full).mtimeMs < cutoff) unlinkSync(full);
      } catch {}
    }
  } catch {}
}

function redactLogText(text) {
  return text
    .replace(/(^\s*-\s*cookie:\s*).+$/gim, '$1[REDACTED]')
    .replace(/(__Secure-next-auth\.session-token(?:\.\d+)?=)[^\s;'"\\]+/gi, '$1[REDACTED]')
    .replace(/("(?:accessToken|sessionToken|cookieHeader|refresh_token|client_secret|password)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{20,}/g, '$1[REDACTED]');
}

function logStream(name) {
  const day = new Date().toISOString().slice(0, 10);
  const stream = createWriteStream(join(PATHS.logsDir, `${name}-${day}.log`), { flags: 'a' });
  return {
    write(chunk) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      stream.write(redactLogText(text));
    },
    end() {
      stream.end();
    }
  };
}

function tcpOpen(port, host = '127.0.0.1', timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function waitForPort(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await tcpOpen(port)) return true;
    await delay(300);
  }
  return false;
}

async function waitForPortClosed(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await tcpOpen(port))) return true;
    await delay(250);
  }
  return false;
}

function killProcessTree(child) {
  if (!child || !child.pid) return Promise.resolve();
  const pid = child.pid;
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 8000
      }, () => resolve());
    });
  }
  try { child.kill('SIGTERM'); } catch {}
  return Promise.resolve();
}

const services = new Map();
let shuttingDown = false;
let restarting = false;

function setStatus(name, patch) {
  const current = services.get(name) || { name, state: 'stopped', pid: null, restarts: 0, lastError: '', updatedAt: Date.now() };
  services.set(name, { ...current, ...patch, updatedAt: Date.now() });
}

function spawnManaged(name, command, args, options = {}) {
  let child = null;
  let backoff = 2000;
  let stopped = false;
  let retryTimer = null;

  const start = () => {
    if (shuttingDown || stopped || child) return;
    const out = logStream(name);
    setStatus(name, { state: 'starting', lastError: '' });
    child = spawn(command, args, {
      cwd: options.cwd || PROJECT_ROOT,
      env: options.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    const currentChild = child;
    setStatus(name, { state: 'running', pid: currentChild.pid });
    currentChild.stdout?.on('data', (chunk) => out.write(chunk));
    currentChild.stderr?.on('data', (chunk) => out.write(chunk));
    const startedAt = Date.now();
    currentChild.once('exit', (code, signal) => {
      out.end();
      const ranMs = Date.now() - startedAt;
      if (child === currentChild) child = null;
      setStatus(name, { state: 'stopped', pid: null, lastError: code ? `exit=${code}` : (signal || '') });
      if (shuttingDown || stopped) return;
      backoff = ranMs > 30_000 ? 2000 : Math.min(backoff * 2, 30_000);
      setStatus(name, { restarts: (services.get(name)?.restarts || 0) + 1 });
      retryTimer = setTimeout(() => { retryTimer = null; start(); }, backoff);
    });
  };

  start();
  return {
    async stop() {
      stopped = true;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      const target = child;
      if (!target) return;
      const exited = new Promise((resolve) => target.once('exit', resolve));
      await killProcessTree(target);
      await Promise.race([exited, delay(5000)]);
    },
    async restart(readyPort) {
      await this.stop();
      if (readyPort) await waitForPortClosed(readyPort, 5000);
      stopped = false;
      backoff = 2000;
      start();
      if (readyPort) await waitForPort(readyPort, 15_000);
    },
    startIfStopped() {
      if (!child && !shuttingDown) {
        stopped = false;
        start();
      }
    }
  };
}

let mysqlOwned = false;
let mysqlChild = null;
const managers = new Map();

function findFullChromePath() {
  try {
    const entries = readdirSync(PATHS.playwrightBrowsersDir)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse();
    for (const dir of entries) {
      const candidate = join(PATHS.playwrightBrowsersDir, dir, 'chrome-win64', 'chrome.exe');
      if (existsSync(candidate)) return candidate;
    }
  } catch {}
  return '';
}

function hasLocalPlaywrightBrowsers() {
  try {
    return readdirSync(PATHS.playwrightBrowsersDir).some((name) => name.startsWith('chromium'));
  } catch {
    return false;
  }
}

async function ensureMysql() {
  if (await tcpOpen(PORTS.mysql)) {
    setStatus('mysql', { state: 'running', pid: mysqlChild?.pid || null, note: mysqlOwned ? 'managed' : 'external-or-existing' });
    return true;
  }
  const mysqld = join(PATHS.mysqlBinDir, 'mysqld.exe');
  if (!existsSync(mysqld) || !existsSync(PATHS.mysqlIni)) {
    setStatus('mysql', { state: 'error', lastError: 'mysqld.exe 或 my.ini 不存在' });
    return false;
  }
  const out = logStream('mysql');
  setStatus('mysql', { state: 'starting', lastError: '' });
  mysqlOwned = true;
  mysqlChild = spawn(mysqld, [`--defaults-file=${PATHS.mysqlIni}`, '--console'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  const currentMysql = mysqlChild;
  currentMysql.stdout?.on('data', (chunk) => out.write(chunk));
  currentMysql.stderr?.on('data', (chunk) => out.write(chunk));
  currentMysql.once('exit', (code) => {
    out.end();
    if (mysqlChild === currentMysql) mysqlChild = null;
    setStatus('mysql', { state: 'stopped', pid: null, lastError: code ? `exit=${code}` : '' });
    if (!shuttingDown && mysqlOwned) {
      setStatus('mysql', { restarts: (services.get('mysql')?.restarts || 0) + 1 });
      setTimeout(() => { void ensureMysql(); }, 3000);
    }
  });
  const ok = await waitForPort(PORTS.mysql, 20_000);
  setStatus('mysql', { state: ok ? 'running' : 'error', pid: mysqlChild?.pid || null, note: 'managed' });
  return ok;
}

async function stopMysqlGracefully() {
  if (!mysqlOwned && !(await tcpOpen(PORTS.mysql))) return;
  if (!mysqlOwned) return;
  const creds = loadMysqlCreds();
  const mysqladmin = join(PATHS.mysqlBinDir, 'mysqladmin.exe');
  const target = mysqlChild;
  const exited = target ? new Promise((resolve) => target.once('exit', resolve)) : Promise.resolve();
  if (creds?.rootPassword && existsSync(mysqladmin)) {
    await new Promise((resolve) => {
      execFile(mysqladmin, [
        '--protocol=TCP', '-h127.0.0.1', `-P${PORTS.mysql}`, '-uroot', 'shutdown'
      ], { env: { ...process.env, MYSQL_PWD: creds.rootPassword }, timeout: 12_000, windowsHide: true }, () => resolve());
    });
  }
  await Promise.race([exited, waitForPortClosed(PORTS.mysql, 10_000)]);
  if (mysqlChild && !mysqlChild.killed) {
    await killProcessTree(mysqlChild);
  }
}

async function startAll() {
  pruneOldLogs();
  const bridgeSecret = loadOrCreateBridgeSecret();
  const mysqlOk = await ensureMysql();
  const mysqlCreds = loadMysqlCreds();
  const rechargeOptions = loadRechargeOptions();
  const hasCodexRuntime = existsSync(join(PATHS.codexdaichongDir, 'server.js')) &&
    existsSync(join(PATHS.codexdaichongDir, 'node_modules'));

  if (mysqlOk && mysqlCreds && hasCodexRuntime) {
    mkdirSync(join(PATHS.rechargeRuntimeDir, 'data'), { recursive: true });
    mkdirSync(join(PATHS.rechargeRuntimeDir, 'debug_screenshots'), { recursive: true });
    mkdirSync(join(PATHS.rechargeRuntimeDir, 'product_files'), { recursive: true });

    // Filter out Linux-specific paths imported from EC2 recharge-options.json.
    const cleanOptions = Object.fromEntries(
      Object.entries(rechargeOptions).filter(([key, val]) =>
        !['PATH', 'HOME', 'PLAYWRIGHT_BROWSERS_PATH'].includes(key) &&
        !(typeof val === 'string' && val.startsWith('/'))
      )
    );
    const fullChromePath = findFullChromePath();
    const nativeEnv = {
      ...process.env,
      ...cleanOptions,
      TMP: PATHS.tmpDir,
      TEMP: PATHS.tmpDir,
      ...(hasLocalPlaywrightBrowsers() ? { PLAYWRIGHT_BROWSERS_PATH: PATHS.playwrightBrowsersDir } : {}),
      ...(fullChromePath ? { CHROMIUM_FULL_PATH: fullChromePath } : {}),
      NODE_OPTIONS: '--dns-result-order=ipv4first',
      PORT: String(PORTS.rechargeNative),
      HOST: '127.0.0.1',
      DB_HOST: mysqlCreds.host || '127.0.0.1',
      DB_PORT: String(mysqlCreds.port || PORTS.mysql),
      DB_NAME: mysqlCreds.database,
      DB_USER: mysqlCreds.user,
      DB_PASSWORD: mysqlCreds.password,
      ID_RECHARGE_BRIDGE_SECRET: bridgeSecret,
      ADMIN_TOKEN_SECRET: resolveNativeAdminTokenSecret({ ID_RECHARGE_BRIDGE_SECRET: bridgeSecret }),
      ID_RECHARGE_RUNTIME_MODE: 'production',
      // 仅使用 accessToken + SSR 水合注入，不发送客户 sessionToken Cookie，避免触发原浏览器登出。
      ACCESS_TOKEN_ONLY: rechargeOptions.ACCESS_TOKEN_ONLY ?? '1',
      // 本地默认关闭全程 WebM 实时录屏编码以降低 Chrome 渲染开销并缩短收尾耗时（仍保留全部成功/失败 PNG 截图）。
      RECORD_VIDEO: rechargeOptions.RECORD_VIDEO ?? '0',
      // Windows 下常驻浏览器池（connectOverCDP + 持久化 slot-0）会触发 OpenAI Plus Sentinel HTTP 400；
      // 改为独立冷启动完整 Chrome（browser-standalone.js + CHROMIUM_FULL_PATH）。
      BROWSER_POOL: process.platform === 'win32'
        ? (rechargeOptions.LOCAL_BROWSER_POOL ?? '0')
        : (rechargeOptions.BROWSER_POOL ?? '1'),
      BROWSER_POOL_SIZE: rechargeOptions.BROWSER_POOL_SIZE ?? '1'
    };

    managers.set('recharge-native', spawnManaged(
      'recharge-native',
      process.execPath,
      [join(PATHS.codexdaichongDir, 'server.js')],
      { cwd: PATHS.codexdaichongDir, env: nativeEnv }
    ));

    await waitForPort(PORTS.rechargeNative, 30_000);

    managers.set('recharge-adapter', spawnManaged(
      'recharge-adapter',
      process.execPath,
      [join(PROJECT_ROOT, 'local-server', 'recharge-adapter-local.mjs')],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          PORT: String(PORTS.rechargeAdapter),
          ID_RECHARGE_NATIVE_URL: `http://127.0.0.1:${PORTS.rechargeNative}`,
          ID_RECHARGE_BRIDGE_SECRET: bridgeSecret
        }
      }
    ));
    await waitForPort(PORTS.rechargeAdapter, 10_000);
  } else {
    setStatus('recharge-native', { state: 'disabled', lastError: hasCodexRuntime ? 'MySQL未就绪' : '缺少代充运行时' });
    setStatus('recharge-adapter', { state: 'disabled', lastError: hasCodexRuntime ? 'MySQL未就绪' : '缺少代充运行时' });
  }

  managers.set('vendure-gateway', spawnManaged(
    'vendure-gateway',
    process.execPath,
    [join(PROJECT_ROOT, 'local-server', 'vendure-gateway-local.mjs')],
    {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        PORT: String(PORTS.vendureGateway),
        NODE_OPTIONS: '--dns-result-order=ipv4first'
      }
    }
  ));
  await waitForPort(PORTS.vendureGateway, 10_000);

  const mediaWorkerDir = join(PROJECT_ROOT, 'modules', 'tools', 'media-worker');
  if (existsSync(PATHS.mediaYtdlpPython) && existsSync(join(mediaWorkerDir, 'server.py'))) {
    managers.set('media-worker', spawnManaged(
      'media-worker',
      PATHS.mediaYtdlpPython,
      [
        '-B',
        join(mediaWorkerDir, 'server.py'),
        '--host=127.0.0.1',
        `--port=${PORTS.mediaWorker}`,
        '--f2-bridge',
        join(mediaWorkerDir, 'f2_bridge.py')
      ],
      {
        cwd: mediaWorkerDir,
        env: {
          ...process.env,
          TMP: PATHS.tmpDir,
          TEMP: PATHS.tmpDir,
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONUNBUFFERED: '1',
          MEDIA_RESOLVER_PORT: String(PORTS.mediaWorker),
          ...(existsSync(PATHS.mediaF2Python) ? { F2_PYTHON: PATHS.mediaF2Python } : {})
        }
      }
    ));
    await waitForPort(PORTS.mediaWorker, 10_000);
  } else {
    setStatus('media-worker', { state: 'unconfigured', lastError: '等待初始化视频解析环境' });
  }

  const appArgs = [
    join(PROJECT_ROOT, 'server', 'preview.mjs'),
    '--local-data',
    '--data-dir', PATHS.sqliteDir,
    '--port', String(PORTS.app)
  ];
  if (managers.has('recharge-adapter')) {
    appArgs.push('--codexdaichong-url', `http://127.0.0.1:${PORTS.rechargeAdapter}`, '--recharge-order-sync');
  }
  if (managers.has('media-worker')) {
    appArgs.push('--media-resolver-url', `http://127.0.0.1:${PORTS.mediaWorker}`);
  }
  for (const [flag, file] of [
    ['--website-analytics-config', PATHS.websiteAnalyticsConfigFile],
    ['--website-cloudflare-config', PATHS.websiteCloudflareConfigFile],
    ['--website-storefront-visitors-config', PATHS.websiteStorefrontVisitorsConfigFile],
    ['--website-visits-secret-file', PATHS.websiteVisitsSecretFile],
    ['--microsoft-mailbox-config', PATHS.microsoftMailboxConfigFile]
  ]) {
    if (existsSync(file)) appArgs.push(flag, file);
  }
  const appChromePath = findFullChromePath();
  managers.set('app', spawnManaged('app', process.execPath, appArgs, {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      TMP: PATHS.tmpDir,
      TEMP: PATHS.tmpDir,
      ID_RECHARGE_BRIDGE_SECRET: bridgeSecret,
      ID_LOCAL_ENABLE_MFA: '1',
      ID_LOCAL_ENABLE_MONITORING: '1',
      ID_LOCAL_PERSIST_SESSIONS: '1',
      ID_LOCAL_DESKTOP_MANUAL: '1',
      ID_LOCAL_MANUAL_TMP_DIR: PATHS.tmpDir,
      ...(hasLocalPlaywrightBrowsers() ? { PLAYWRIGHT_BROWSERS_PATH: PATHS.playwrightBrowsersDir } : {}),
      ...(appChromePath ? { CHROMIUM_FULL_PATH: appChromePath } : {}),
      ID_MONITOR_BACKUP_RECEIPTS_DIR: PATHS.receiptsDir,
      ID_MONITOR_WORKER_RECEIPTS_DIR: PATHS.driveOutboxDir
    }
  }));
  await waitForPort(PORTS.app, 15_000);

  const driveConfig = loadDriveConfig();
  if (driveConfig) {
    managers.set('sqlite-drive-backup', spawnManaged(
      'sqlite-drive-backup',
      process.execPath,
      [join(PROJECT_ROOT, 'server', 'backup', 'cloud-cli.mjs'), 'run', '--config', PATHS.driveConfigFile],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          TMP: PATHS.tmpDir,
          TEMP: PATHS.tmpDir,
          ID_MONITOR_WORKER_RECEIPTS_DIR: PATHS.driveOutboxDir
        }
      }
    ));
    if (mysqlOk && mysqlCreds) {
      managers.set('mysql-drive-backup', spawnManaged(
        'mysql-drive-backup',
        process.execPath,
        [join(PROJECT_ROOT, 'local-server', 'mysql-drive-backup.mjs')],
        { cwd: PROJECT_ROOT, env: { ...process.env, TMP: PATHS.tmpDir, TEMP: PATHS.tmpDir } }
      ));
    }
  } else {
    setStatus('sqlite-drive-backup', { state: 'unconfigured', lastError: '等待导入 Google Drive 备份配置' });
    setStatus('mysql-drive-backup', { state: 'unconfigured', lastError: '等待导入 Google Drive 备份配置' });
  }

  const sheetsConfig = loadSheetsConfig();
  if (sheetsConfig) {
    managers.set('sheets-sync', spawnManaged(
      'sheets-sync',
      process.execPath,
      [join(PROJECT_ROOT, 'server', 'backup', 'sheets-cli.mjs'), 'run', '--config', PATHS.sheetsConfigFile],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          TMP: PATHS.tmpDir,
          TEMP: PATHS.tmpDir,
          ID_MONITOR_WORKER_RECEIPTS_DIR: PATHS.driveOutboxDir
        }
      }
    ));
  } else {
    setStatus('sheets-sync', { state: 'unconfigured', lastError: '等待配置 Google 表格同步' });
  }
}

async function restartOrdered() {
  if (restarting || shuttingDown) return;
  restarting = true;
  try {
    await ensureMysql();
    const order = [
      ['recharge-native', PORTS.rechargeNative],
      ['recharge-adapter', PORTS.rechargeAdapter],
      ['vendure-gateway', PORTS.vendureGateway],
      ['media-worker', PORTS.mediaWorker],
      ['app', PORTS.app],
      ['sqlite-drive-backup', null],
      ['mysql-drive-backup', null],
      ['sheets-sync', null]
    ];
    for (const [name, port] of order) {
      const mgr = managers.get(name);
      if (mgr) await mgr.restart(port);
    }
  } finally {
    restarting = false;
  }
}

function readBackupSummary() {
  const file = join(PATHS.receiptsDir, 'backup-status.json');
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

const controlServer = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.url === '/status' && req.method === 'GET') {
    const appUp = await tcpOpen(PORTS.app);
    const mysqlUp = await tcpOpen(PORTS.mysql);
    res.end(JSON.stringify({
      ok: appUp,
      appUrl: `http://127.0.0.1:${PORTS.app}`,
      dataRoot: PATHS.root,
      ports: PORTS,
      checks: { appUp, mysqlUp },
      services: Object.fromEntries(services),
      backup: readBackupSummary()
    }, null, 2));
    return;
  }
  if (req.url === '/restart' && req.method === 'POST') {
    void restartOrdered();
    res.end(JSON.stringify({ restarted: true }));
    return;
  }
  if (req.url === '/backup-now' && req.method === 'POST') {
    spawn(process.execPath, [join(PROJECT_ROOT, 'local-server', 'mysql-drive-backup.mjs'), '--once'], {
      cwd: PROJECT_ROOT, stdio: 'ignore', windowsHide: true, env: { ...process.env, TMP: PATHS.tmpDir, TEMP: PATHS.tmpDir }
    });
    // Restart sqlite-drive-backup so it immediately runs a tick (subject to cloud-worker change detection).
    void managers.get('sqlite-drive-backup')?.restart(null);
    res.end(JSON.stringify({ triggered: true, targets: ['mysql', 'sqlite'] }));
    return;
  }
  if (req.url === '/shutdown' && req.method === 'POST') {
    res.end(JSON.stringify({ shuttingDown: true }));
    void shutdown();
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'Not Found' }));
});

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  controlServer.close();
  await Promise.allSettled([...managers.values()].map((mgr) => mgr.stop()));
  await stopMysqlGracefully();
  process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

controlServer.listen(PORTS.supervisor, '127.0.0.1', () => {
  console.log(`ID 本地服务管理器已启动：http://127.0.0.1:${PORTS.supervisor}/status`);
  void startAll();
});
