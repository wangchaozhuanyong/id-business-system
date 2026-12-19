import { spawn, execFile } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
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
  PATHS,
  PORTS,
  PROJECT_ROOT
} from './config.mjs';

ensureDataDirectories();

function logStream(name) {
  const day = new Date().toISOString().slice(0, 10);
  return createWriteStream(join(PATHS.logsDir, `${name}-${day}.log`), { flags: 'a' });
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

const services = new Map();
let shuttingDown = false;

function setStatus(name, patch) {
  const current = services.get(name) || { name, state: 'stopped', pid: null, restarts: 0, lastError: '', updatedAt: Date.now() };
  services.set(name, { ...current, ...patch, updatedAt: Date.now() });
}

function spawnManaged(name, command, args, options = {}) {
  let child = null;
  let backoff = 2000;
  let stopped = false;

  const start = () => {
    if (shuttingDown || stopped) return;
    const out = logStream(name);
    setStatus(name, { state: 'starting', lastError: '' });
    child = spawn(command, args, {
      cwd: options.cwd || PROJECT_ROOT,
      env: options.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    setStatus(name, { state: 'running', pid: child.pid });
    child.stdout?.on('data', (chunk) => out.write(chunk));
    child.stderr?.on('data', (chunk) => out.write(chunk));
    const startedAt = Date.now();
    child.once('exit', (code, signal) => {
      out.end();
      const ranMs = Date.now() - startedAt;
      child = null;
      setStatus(name, { state: 'stopped', pid: null, lastError: code ? `exit=${code}` : (signal || '') });
      if (shuttingDown || stopped) return;
      backoff = ranMs > 30_000 ? 2000 : Math.min(backoff * 2, 30_000);
      setStatus(name, { restarts: (services.get(name)?.restarts || 0) + 1 });
      setTimeout(start, backoff);
    });
  };

  start();
  return {
    stop() {
      stopped = true;
      if (child && !child.killed) {
        try { child.kill('SIGTERM'); } catch {}
      }
    },
    restart() {
      if (child && !child.killed) {
        try { child.kill('SIGTERM'); } catch {}
      } else {
        stopped = false;
        start();
      }
    }
  };
}

let mysqlOwned = false;
let mysqlChild = null;
const managers = new Map();

async function ensureMysql() {
  if (await tcpOpen(PORTS.mysql)) {
    setStatus('mysql', { state: 'running', pid: null, note: 'external-or-existing' });
    return true;
  }
  const mysqld = join(PATHS.mysqlBinDir, 'mysqld.exe');
  if (!existsSync(mysqld) || !existsSync(PATHS.mysqlIni)) {
    setStatus('mysql', { state: 'error', lastError: 'mysqld.exe 或 my.ini 不存在' });
    return false;
  }
  const out = logStream('mysql');
  setStatus('mysql', { state: 'starting' });
  mysqlOwned = true;
  mysqlChild = spawn(mysqld, [`--defaults-file=${PATHS.mysqlIni}`, '--console'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  mysqlChild.stdout?.on('data', (chunk) => out.write(chunk));
  mysqlChild.stderr?.on('data', (chunk) => out.write(chunk));
  mysqlChild.once('exit', (code) => {
    out.end();
    mysqlChild = null;
    setStatus('mysql', { state: 'stopped', pid: null, lastError: code ? `exit=${code}` : '' });
  });
  const ok = await waitForPort(PORTS.mysql, 20_000);
  setStatus('mysql', { state: ok ? 'running' : 'error', pid: mysqlChild?.pid || null });
  return ok;
}

async function stopMysqlGracefully() {
  if (!mysqlOwned || !mysqlChild) return;
  const creds = loadMysqlCreds();
  const mysqladmin = join(PATHS.mysqlBinDir, 'mysqladmin.exe');
  if (creds?.rootPassword && existsSync(mysqladmin)) {
    await new Promise((resolve) => {
      execFile(mysqladmin, [
        '--protocol=TCP', '-h127.0.0.1', `-P${PORTS.mysql}`, '-uroot', 'shutdown'
      ], { env: { ...process.env, MYSQL_PWD: creds.rootPassword }, timeout: 10_000 }, () => resolve());
    });
  }
  if (mysqlChild && !mysqlChild.killed) {
    try { mysqlChild.kill('SIGTERM'); } catch {}
  }
}

async function startAll() {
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
    const nativeEnv = {
      ...process.env,
      ...cleanOptions,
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
      BROWSER_POOL: rechargeOptions.BROWSER_POOL ?? '1',
      BROWSER_POOL_SIZE: rechargeOptions.BROWSER_POOL_SIZE ?? '1'
    };

    managers.set('recharge-native', spawnManaged(
      'recharge-native',
      process.execPath,
      [join(PATHS.codexdaichongDir, 'server.js')],
      { cwd: PATHS.codexdaichongDir, env: nativeEnv }
    ));

    await waitForPort(PORTS.rechargeNative, 15_000);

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

  const appArgs = [
    join(PROJECT_ROOT, 'server', 'preview.mjs'),
    '--local-data',
    '--data-dir', PATHS.sqliteDir,
    '--port', String(PORTS.app)
  ];
  if (managers.has('recharge-adapter')) {
    appArgs.push('--codexdaichong-url', `http://127.0.0.1:${PORTS.rechargeAdapter}`);
  }
  managers.set('app', spawnManaged('app', process.execPath, appArgs, {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      ID_RECHARGE_BRIDGE_SECRET: bridgeSecret,
      ID_LOCAL_ENABLE_MFA: '1',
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
        env: { ...process.env, ID_MONITOR_WORKER_RECEIPTS_DIR: PATHS.driveOutboxDir }
      }
    ));
    if (mysqlOk && mysqlCreds) {
      managers.set('mysql-drive-backup', spawnManaged(
        'mysql-drive-backup',
        process.execPath,
        [join(PROJECT_ROOT, 'local-server', 'mysql-drive-backup.mjs')],
        { cwd: PROJECT_ROOT, env: process.env }
      ));
    }
  } else {
    setStatus('sqlite-drive-backup', { state: 'unconfigured', lastError: '等待导入 Google Drive 备份配置' });
    setStatus('mysql-drive-backup', { state: 'unconfigured', lastError: '等待导入 Google Drive 备份配置' });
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
    for (const mgr of managers.values()) mgr.restart();
    res.end(JSON.stringify({ restarted: true }));
    return;
  }
  if (req.url === '/backup-now' && req.method === 'POST') {
    spawn(process.execPath, [join(PROJECT_ROOT, 'local-server', 'mysql-drive-backup.mjs'), '--once'], {
      cwd: PROJECT_ROOT, stdio: 'ignore', windowsHide: true
    });
    res.end(JSON.stringify({ triggered: true }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'Not Found' }));
});

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  controlServer.close();
  for (const mgr of managers.values()) mgr.stop();
  await delay(1000);
  await stopMysqlGracefully();
  process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

controlServer.listen(PORTS.supervisor, '127.0.0.1', () => {
  console.log(`ID 本地服务管理器已启动：http://127.0.0.1:${PORTS.supervisor}/status`);
  void startAll();
});
