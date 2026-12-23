const { app, BrowserWindow, Menu, Tray, nativeImage, shell, dialog } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_ROOT = process.env.ID_LOCAL_DATA_ROOT || 'D:\\IDBusinessData';
const PROFILE_DIR = path.join(DATA_ROOT, 'client-profile');
const APP_PORT = Number(process.env.ID_LOCAL_APP_PORT || 4348);
const SUPERVISOR_PORT = Number(process.env.ID_LOCAL_SUPERVISOR_PORT || 4349);
const APP_URL = `http://127.0.0.1:${APP_PORT}/`;
const SUPERVISOR_URL = `http://127.0.0.1:${SUPERVISOR_PORT}`;
const STARTUP_SHORTCUT = process.platform === 'win32' && process.env.APPDATA
  ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'AI订阅管理系统.lnk')
  : null;

// Give this desktop client a dedicated Windows AppUserModelId so it never collides with other Electron apps.
if (process.platform === 'win32') {
  app.setAppUserModelId('com.idbusiness.desktop');
}

// Store ALL Electron cache, cookies, and persistent login sessions on D:\IDBusinessData (never C:).
fs.mkdirSync(PROFILE_DIR, { recursive: true });
app.setPath('userData', PROFILE_DIR);
app.setPath('sessionData', path.join(PROFILE_DIR, 'session'));
app.setPath('cache', path.join(PROFILE_DIR, 'cache'));

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.exit(0);
}

let mainWindow = null;
let tray = null;
let supervisorProcess = null;
let isQuitting = false;
let shutdownCompleted = false;
let lastStatus = null;
let lastTraySignature = '';

const APP_ICON_ICO = path.join(__dirname, 'app-icon.ico');

function loadAppIcon(size = 32) {
  const candidates = [
    path.join(PROJECT_ROOT, 'frontend', 'brand', 'ai-subscription-mark.png'),
    path.join(PROJECT_ROOT, 'frontend', 'brand', 'favicon-32.png'),
    path.join(PROJECT_ROOT, 'frontend', 'brand', 'apple-touch-icon.png'),
    APP_ICON_ICO
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const img = nativeImage.createFromPath(file);
    if (!img.isEmpty()) return size ? img.resize({ width: size, height: size }) : img;
  }
  return nativeImage.createEmpty();
}

function isAutoStartEnabled() {
  if (STARTUP_SHORTCUT) return fs.existsSync(STARTUP_SHORTCUT);
  return app.getLoginItemSettings().openAtLogin;
}

function setAutoStartEnabled(enabled) {
  if (STARTUP_SHORTCUT) {
    if (enabled) {
      fs.mkdirSync(path.dirname(STARTUP_SHORTCUT), { recursive: true });
      const ok = shell.writeShortcutLink(STARTUP_SHORTCUT, 'replace', {
        target: process.execPath,
        args: `"${__dirname}"`,
        cwd: __dirname,
        description: 'AI订阅管理系统（本机常驻版）',
        icon: fs.existsSync(APP_ICON_ICO) ? APP_ICON_ICO : process.execPath,
        iconIndex: 0
      });
      if (!ok) {
        dialog.showErrorBox('开机自启设置失败', '无法写入 Windows 启动目录快捷方式。');
      }
    } else if (fs.existsSync(STARTUP_SHORTCUT)) {
      fs.unlinkSync(STARTUP_SHORTCUT);
    }
    return;
  }
  app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: [__dirname] });
}

function httpRequest(url, method = 'GET', timeout = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, text: body }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.end();
  });
}

async function isSupervisorRunning() {
  try {
    const res = await httpRequest(`${SUPERVISOR_URL}/status`);
    return res.status === 200;
  } catch {
    return false;
  }
}

function resolveNodeBinary() {
  const candidates = [
    process.env.ID_NODE_BIN,
    'E:\\node,s\\node.exe',
    'C:\\Program Files\\nodejs\\node.exe',
    'node'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'node' || fs.existsSync(candidate)) return candidate;
  }
  return 'node';
}

async function ensureSupervisorStarted() {
  if (await isSupervisorRunning()) return;
  const nodeBin = resolveNodeBinary();
  supervisorProcess = spawn(nodeBin, [path.join(PROJECT_ROOT, 'local-server', 'supervisor.mjs')], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, ID_LOCAL_DATA_ROOT: DATA_ROOT },
    stdio: 'ignore',
    windowsHide: true
  });
  supervisorProcess.once('exit', () => {
    supervisorProcess = null;
    if (!isQuitting) {
      setTimeout(() => { void ensureSupervisorStarted(); }, 2000);
    }
  });
}

async function waitForAppReady(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpRequest(`${SUPERVISOR_URL}/status`);
      if (res.json?.checks?.appUp) {
        lastStatus = res.json;
        return true;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function shutdownSupervisorGracefully() {
  try {
    await httpRequest(`${SUPERVISOR_URL}/shutdown`, 'POST', 5000);
  } catch {}
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (!(await isSupervisorRunning())) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (supervisorProcess && !supervisorProcess.killed) {
    try { supervisorProcess.kill(); } catch {}
  }
}

function serviceLabel(key, title) {
  const state = lastStatus?.services?.[key]?.state || 'starting';
  const mark = state === 'running' ? '● 正常'
    : state === 'unconfigured' ? '○ 未配置'
    : state === 'disabled' ? '○ 已停用'
    : state === 'starting' ? '◔ 启动中'
    : '✖ 异常';
  return `${title}：${mark}`;
}

function updateTrayMenu(force = false) {
  if (!tray) return;
  const healthy = Boolean(lastStatus?.checks?.appUp && lastStatus?.checks?.mysqlUp);
  const loginEnabled = isAutoStartEnabled();
  const signature = JSON.stringify([
    healthy,
    loginEnabled,
    lastStatus?.services?.app?.state,
    lastStatus?.services?.mysql?.state,
    lastStatus?.services?.['recharge-native']?.state,
    lastStatus?.services?.['sqlite-drive-backup']?.state,
    lastStatus?.services?.['mysql-drive-backup']?.state
  ]);
  if (!force && signature === lastTraySignature) return;
  lastTraySignature = signature;

  tray.setToolTip(healthy ? 'AI订阅管理系统（本机服务器运行中）' : 'AI订阅管理系统（正在启动/检查服务）');

  const menu = Menu.buildFromTemplate([
    { label: '打开 AI 订阅管理系统', click: () => showWindow() },
    { type: 'separator' },
    { label: serviceLabel('app', '主站服务'), enabled: false },
    { label: serviceLabel('mysql', 'MySQL 数据库'), enabled: false },
    { label: serviceLabel('recharge-native', '自动代充引擎'), enabled: false },
    { label: serviceLabel('sqlite-drive-backup', 'SQLite 谷歌备份'), enabled: false },
    { label: serviceLabel('mysql-drive-backup', 'MySQL 谷歌备份'), enabled: false },
    { label: serviceLabel('sheets-sync', '谷歌表格实时同步'), enabled: false },
    { label: serviceLabel('vendure-gateway', '隐藏邮箱 Vendure 网关'), enabled: false },
    { label: serviceLabel('media-worker', '作品视频解析服务'), enabled: false },
    { type: 'separator' },
    {
      label: '立即执行一次谷歌备份',
      click: async () => {
        try { await httpRequest(`${SUPERVISOR_URL}/backup-now`, 'POST'); } catch {}
      }
    },
    {
      label: '重启后台服务',
      click: async () => {
        try { await httpRequest(`${SUPERVISOR_URL}/restart`, 'POST'); } catch {}
        await new Promise((r) => setTimeout(r, 1500));
        if (await waitForAppReady(30_000)) {
          mainWindow?.reload();
        }
        updateTrayMenu(true);
      }
    },
    { label: '打开本地数据目录 (D:\\IDBusinessData)', click: () => shell.openPath(DATA_ROOT) },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: loginEnabled,
      click: (item) => {
        setAutoStartEnabled(item.checked);
        updateTrayMenu(true);
      }
    },
    { type: 'separator' },
    {
      label: '彻底退出（关闭后台服务）',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    void mainWindow.loadURL(APP_URL);
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  mainWindow.setAlwaysOnTop(false);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'AI订阅管理系统 · 本机常驻版',
    icon: loadAppIcon(64),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
    <!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>正在启动…</title>
    <style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
    font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#0f172a;color:#e2e8f0}
    .card{text-align:center;padding:32px 40px;border-radius:14px;background:#1e293b;box-shadow:0 12px 40px rgba(0,0,0,.35)}
    h1{margin:0 0 8px;font-size:20px}p{margin:0;color:#94a3b8;font-size:14px}</style></head>
    <body><div class="card"><h1>AI 订阅管理系统</h1><p>正在启动本地数据库与业务服务，请稍候…</p></div></body></html>
  `));

  // Clicking X minimizes to system tray instead of exiting, keeping login & background services online 24/7.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Open external links in the default system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(APP_URL)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Auto-recover only when main frame fails to load (never on aborted/subresource requests).
  let reloadTimer = null;
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _desc, validatedURL, isMainFrame) => {
    if (isQuitting || !isMainFrame || errorCode === -3) return;
    if (validatedURL && !validatedURL.startsWith(APP_URL)) return;
    if (reloadTimer) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.loadURL(APP_URL);
      }
    }, 2000);
  });
}

app.on('second-instance', () => showWindow());

app.whenReady().then(async () => {
  createWindow();
  tray = new Tray(loadAppIcon(16));
  tray.on('click', () => showWindow());
  tray.on('double-click', () => showWindow());
  updateTrayMenu(true);

  await ensureSupervisorStarted();
  const ready = await waitForAppReady(30_000);
  updateTrayMenu(true);

  if (ready) {
    await mainWindow.loadURL(APP_URL);
  } else {
    dialog.showErrorBox('启动超时', '本地服务在 30 秒内未就绪，请检查 D:\\IDBusinessData\\logs\\ 日志。');
  }

  setInterval(async () => {
    if (isQuitting) return;
    try {
      const res = await httpRequest(`${SUPERVISOR_URL}/status`);
      if (res.json) {
        lastStatus = res.json;
        updateTrayMenu();
      }
    } catch {
      lastStatus = null;
      updateTrayMenu();
    }
  }, 5000);
});

app.on('before-quit', (event) => {
  if (shutdownCompleted) return;
  event.preventDefault();
  isQuitting = true;
  void shutdownSupervisorGracefully().finally(() => {
    shutdownCompleted = true;
    app.exit(0);
  });
});

app.on('window-all-closed', () => {
  if (isQuitting && shutdownCompleted) app.quit();
});
