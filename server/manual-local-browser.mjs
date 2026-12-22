import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMysqlCreds, PATHS, PORTS } from '../local-server/config.mjs';
import { createNativeRechargeRouting, ROUTE_REGIONS } from '../modules/recharge/codexdaichong/native-routing.mjs';
import { NativeBrowserError, parseProxyServerConfig } from './native-chrome-runner.mjs';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ENGINE_DIR = join(PROJECT_ROOT, '.runtime', 'codexdaichong');
const CHATGPT_ORIGIN = 'https://chatgpt.com';
const PRICING_LANDING_URL = `${CHATGPT_ORIGIN}/?mweb_fallback=1#pricing`;

const COUNTRY_TIMEZONES = Object.freeze({
  PH: 'Asia/Manila',
  EG: 'Africa/Cairo',
  MY: 'Asia/Kuala_Lumpur',
  SG: 'Asia/Singapore',
  US: 'America/Los_Angeles'
});

const PROXY_TYPE_LABELS = Object.freeze({
  mobile: '移动',
  static_residential: '静态住宅',
  dynamic_residential: '动态住宅',
  dedicated_static_residential: '独享静态住宅'
});

const activeSessions = new Map();
let mysqlPoolPromise = null;

function safeTrim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function decodeJwtPayload(token) {
  try {
    const parts = safeTrim(token).split('.');
    if (parts.length < 2) return null;
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

export function parseLocalManualSessionJson(rawInput) {
  const raw = safeTrim(rawInput);
  if (!raw) throw new NativeBrowserError(400, '请粘贴 ChatGPT 授权 JSON');
  if (Buffer.byteLength(raw, 'utf8') > 65_000) {
    throw new NativeBrowserError(400, '请粘贴 65 KB 以内的单账号授权 JSON');
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new NativeBrowserError(400, 'JSON 格式无效，请粘贴完整内容');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new NativeBrowserError(400, '授权 JSON 结构无效');
  }

  const accessToken = safeTrim(data.accessToken || data.access_token);
  const sessionToken = safeTrim(
    data.sessionToken || data.session_token || data['__Secure-next-auth.session-token']
  );
  const cookies = Array.isArray(data.cookies)
    ? data.cookies.filter(item => item && typeof item === 'object' && safeTrim(item.name) && safeTrim(item.value))
    : [];
  const cookieHeader = safeTrim(data.cookieHeader || data.cookie_header);

  if (!accessToken && !sessionToken && !cookies.length && !cookieHeader) {
    throw new NativeBrowserError(400, '授权 JSON 缺少有效的 accessToken 或 sessionToken');
  }

  const claims = accessToken ? decodeJwtPayload(accessToken) : null;
  const authClaims = claims?.['https://api.openai.com/auth'] || {};
  const profileClaims = claims?.['https://api.openai.com/profile'] || {};

  const email = safeTrim(data.user?.email || profileClaims.email).toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new NativeBrowserError(400, '授权 JSON 缺少有效邮箱');
  }

  const accountId = safeTrim(data.account?.id || data.account?.account_id || authClaims.chatgpt_account_id);
  const userId = safeTrim(data.user?.id || authClaims.chatgpt_user_id || authClaims.user_id);
  const plan = safeTrim(
    data.account?.planType || data.account?.plan_type || data.planType || authClaims.chatgpt_plan_type || 'free'
  );
  const deviceId = safeTrim(data.statsigContext?.deviceId || data.deviceId || data.device_id);
  const csrfToken = safeTrim(data.csrfToken || data.csrf_token || data['__Host-next-auth.csrf-token']);
  const expires = safeTrim(data.expires) || (
    Number.isFinite(claims?.exp) ? new Date(claims.exp * 1000).toISOString() : new Date(Date.now() + 86400_000).toISOString()
  );

  // Build clean token-only snapshot (never includes sessionToken or cookies)
  const snapshot = {
    user: {
      ...(data.user && typeof data.user === 'object' ? data.user : {}),
      ...(userId ? { id: userId } : {}),
      email
    },
    ...(data.account && typeof data.account === 'object'
      ? { account: data.account }
      : accountId ? { account: { id: accountId, planType: plan } } : {}),
    ...(accessToken ? { accessToken } : {}),
    authProvider: safeTrim(data.authProvider) || 'openai',
    expires
  };

  return {
    email,
    plan,
    accountId,
    userId,
    deviceId,
    csrfToken,
    accessToken,
    sessionToken,
    cookies,
    cookieHeader,
    snapshot,
    authMode: accessToken ? 'access_token_only' : 'session_cookie'
  };
}

function getEngineRequire() {
  if (!existsSync(join(ENGINE_DIR, 'package.json'))) {
    throw new NativeBrowserError(503, '本地代充运行环境尚未就绪，请先启动本地服务');
  }
  return createRequire(join(ENGINE_DIR, 'package.json'));
}

async function getMysqlPool() {
  if (mysqlPoolPromise) return mysqlPoolPromise;
  const creds = loadMysqlCreds();
  if (!creds?.user || !creds?.database) return null;
  const req = getEngineRequire();
  const mysql = req('mysql2/promise');
  const pool = mysql.createPool({
    host: creds.host || '127.0.0.1',
    port: Number(creds.port || PORTS.mysql),
    user: creds.user,
    password: creds.password,
    database: creds.database,
    connectionLimit: 4,
    waitForConnections: true
  });
  mysqlPoolPromise = Promise.resolve(pool);
  return pool;
}

function createReadonlyRoutingStore(pool) {
  return {
    async runQuery(sql, values = []) {
      const [rows] = await pool.query(sql, values);
      return rows;
    },
    async runExecute(sql, values = []) {
      const [result] = await pool.execute(sql, values);
      return result;
    },
    async updateProxyAssetCheck() {}
  };
}

export function normalizeManualProxyUrl(rawInput) {
  const raw = safeTrim(rawInput);
  if (!raw) return '';
  if (/^(?:https?|socks5h?|socks4):\/\//i.test(raw)) {
    const parsed = parseProxyServerConfig(raw);
    if (!parsed?.host || !parsed?.port) return '';
    return raw.replace(/^socks5?:\/\//i, 'socks5h://');
  }
  const parsed = parseProxyServerConfig(raw);
  if (!parsed?.host || !parsed?.port) return '';
  const proto = (parsed.protocol || 'http:').replace(/^socks5?:$/i, 'socks5h:');
  const auth = parsed.username
    ? `${encodeURIComponent(parsed.username)}:${encodeURIComponent(parsed.password || '')}@`
    : '';
  return `${proto}//${auth}${parsed.host}:${parsed.port}`;
}

export async function listLocalManualIpChoices({ actor, store } = {}) {
  const choices = [];
  let version = 0;

  // 1. Auto-fastest options matching shared recharge pool countries
  choices.push({ id: 'auto:PH', name: '自动测速 · 菲律宾最快线路', countryCode: 'PH', endpoint: '推荐 · Plus / Pro' });
  choices.push({ id: 'auto:EG', name: '自动测速 · 埃及最快线路', countryCode: 'EG', endpoint: '自动选路' });

  // 2. Shared MySQL proxy pool (supports SOCKS5 / HTTP / mobile / residential)
  try {
    const pool = await getMysqlPool();
    if (pool) {
      const [rows] = await pool.query(`
        SELECT p.id, p.protocol, p.host, l.country_code AS label_cc,
               c.country_code AS check_cc, c.exit_ip, c.latency_ms,
               t.config_value AS proxy_type
        FROM proxy_assets p
        LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id
        LEFT JOIN id_recharge_proxy_checks c ON c.proxy_id = p.id
        LEFT JOIN app_config t ON t.config_key = CONCAT('id_recharge_proxy_type:', p.id)
        WHERE p.is_active = 1
        ORDER BY FIELD(COALESCE(l.country_code, c.country_code, 'ZZ'), 'PH', 'EG', 'US', 'SG', 'MY'), p.id ASC
      `);
      for (const row of rows) {
        const cc = safeTrim(row.label_cc || row.check_cc).toUpperCase();
        const typeLabel = PROXY_TYPE_LABELS[row.proxy_type] || '';
        const proto = safeTrim(row.protocol || 'socks5').toUpperCase();
        const exitHint = row.exit_ip ? `上次出口 ${row.exit_ip}` : (row.host || '');
        const latencyHint = Number.isFinite(Number(row.latency_ms)) && Number(row.latency_ms) > 0
          ? `${Math.round(Number(row.latency_ms))}ms`
          : '';
        choices.push({
          id: `pool:${row.id}`,
          name: [`代理池 #${row.id}`, typeLabel, proto].filter(Boolean).join(' · '),
          countryCode: cc,
          endpoint: [exitHint, latencyHint].filter(Boolean).join(' · ')
        });
      }
    }
  } catch (error) {
    console.warn('[ManualLocal] 读取共享代理池失败:', error.message);
  }

  // 3. Personal saved BitBrowser proxies (both HTTP and SOCKS5)
  try {
    if (actor && store) {
      const personal = store.loadBitBrowserProxies(actor);
      version = personal.version || 0;
      for (const item of personal.items || []) {
        if (item.mode === 'static' && ['http', 'https', 'socks5'].includes(String(item.protocol || '').toLowerCase())) {
          choices.push({
            id: item.id,
            name: `${item.name || '个人线路'} (${String(item.protocol || 'http').toUpperCase()})`,
            countryCode: item.countryCode || '',
            endpoint: item.endpoint || ''
          });
        }
      }
    }
  } catch { /* Personal proxy store is optional */ }

  // 4. Local direct network option
  choices.push({ id: 'direct', name: '本机直连（不走代理）', countryCode: '', endpoint: '直接连接' });

  return { version, choices, desktopMode: true };
}

async function resolveProxyChoice({ proxyId, proxyVersion, customProxyUrl, actor, store }) {
  const choice = safeTrim(proxyId);
  if (!choice) throw new NativeBrowserError(400, '请选择执行 IP');

  if (choice === 'direct') {
    return { proxyUrl: '', country: '', ip: '', label: '本机直连', verified: true };
  }

  if (choice === 'custom') {
    const normalized = normalizeManualProxyUrl(customProxyUrl);
    if (!normalized) throw new NativeBrowserError(400, '请输入有效的 SOCKS5 或 HTTP 代理地址');
    return { proxyUrl: normalized, country: '', ip: '', label: '自定义代理', verified: false };
  }

  if (choice.startsWith('auto:')) {
    const targetCountry = choice.slice('auto:'.length).toUpperCase();
    if (!Object.hasOwn(ROUTE_REGIONS, targetCountry)) {
      throw new NativeBrowserError(400, '不支持的自动选路国家');
    }
    const pool = await getMysqlPool();
    if (!pool) throw new NativeBrowserError(503, '共享代理池数据库未连接，请改选自定义代理或直连');
    const routing = createNativeRechargeRouting({
      store: createReadonlyRoutingStore(pool),
      engineDir: ENGINE_DIR,
      onWarning: msg => console.warn('[ManualLocal/Route]', msg),
      onStart: msg => console.info('[ManualLocal/Route]', msg)
    });
    // Map country to a configured plan or probe directly via manualProbe/resolve
    const view = await routing.view();
    const matchedPlan = Object.entries(view.plans || {}).find(([, cc]) => cc === targetCountry)?.[0];
    let route;
    if (matchedPlan) {
      route = await routing.resolve(matchedPlan);
    } else {
      // Fallback: pick first active proxy labeled with targetCountry
      const [rows] = await pool.query(`
        SELECT p.id, p.proxy_url FROM proxy_assets p
        JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id
        WHERE p.is_active = 1 AND l.country_code = ?
        ORDER BY p.id ASC LIMIT 1
      `, [targetCountry]);
      if (!rows.length) {
        throw new NativeBrowserError(422, `代理池暂无已启用的 ${ROUTE_REGIONS[targetCountry].label}（${targetCountry}）代理`);
      }
      const req = getEngineRequire();
      const { substituteProxySession } = req('./proxy-pool.js');
      const resolved = String(substituteProxySession(String(rows[0].proxy_url))).replace(/^socks5?:\/\//i, 'socks5h://');
      return {
        proxyUrl: resolved,
        country: targetCountry,
        ip: '',
        label: `代理池 #${rows[0].id} (${targetCountry})`,
        verified: false
      };
    }
    return {
      proxyUrl: route.proxy,
      country: route.countryCode || targetCountry,
      ip: route.ip || '',
      label: `代理池 #${route.proxyId} (${route.countryCode || targetCountry} · ${route.latencyMs}ms)`,
      verified: Boolean(route.ip && isIP(route.ip))
    };
  }

  if (choice.startsWith('pool:')) {
    const id = Number(choice.slice('pool:'.length));
    if (!Number.isSafeInteger(id) || id <= 0) throw new NativeBrowserError(400, '代理编号无效');
    const pool = await getMysqlPool();
    if (!pool) throw new NativeBrowserError(503, '共享代理池数据库未连接');
    const [rows] = await pool.query(`
      SELECT p.id, p.proxy_url, p.is_active, l.country_code AS label_cc
      FROM proxy_assets p
      LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id
      WHERE p.id = ? LIMIT 1
    `, [id]);
    const row = rows[0];
    if (!row || Number(row.is_active) !== 1) {
      throw new NativeBrowserError(409, '所选代理已停用或不存在，请刷新线路列表');
    }
    const req = getEngineRequire();
    const { substituteProxySession } = req('./proxy-pool.js');
    const resolved = String(substituteProxySession(String(row.proxy_url))).replace(/^socks5?:\/\//i, 'socks5h://');
    return {
      proxyUrl: resolved,
      country: safeTrim(row.label_cc).toUpperCase(),
      ip: '',
      label: `代理池 #${row.id}${row.label_cc ? ` (${row.label_cc})` : ''}`,
      verified: false
    };
  }

  // Personal saved BitBrowser proxy
  if (actor && store) {
    const proxy = store.useBitBrowserProxy({ id: choice, version: proxyVersion }, actor);
    const normalized = normalizeManualProxyUrl(proxy?.link);
    if (!normalized) throw new NativeBrowserError(400, '所选个人线路代理地址无效');
    return {
      proxyUrl: normalized,
      country: safeTrim(proxy.countryCode).toUpperCase(),
      ip: '',
      label: proxy.name || '个人线路',
      verified: false
    };
  }

  throw new NativeBrowserError(400, '未识别的执行 IP 选项');
}

function findDesktopChromeExecutable() {
  const candidates = [
    process.env.CHROMIUM_FULL_PATH,
    join(PATHS.playwrightBrowsersDir, 'chromium-1217', 'chrome-win64', 'chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function buildCookieEntries(session) {
  const list = [];
  if (session.sessionToken) {
    const CHUNK_SIZE = 3936;
    if (session.sessionToken.length > CHUNK_SIZE) {
      for (let i = 0, part = 0; i < session.sessionToken.length; i += CHUNK_SIZE, part++) {
        list.push({
          name: `__Secure-next-auth.session-token.${part}`,
          value: session.sessionToken.slice(i, i + CHUNK_SIZE),
          url: CHATGPT_ORIGIN,
          secure: true,
          httpOnly: true,
          sameSite: 'Lax'
        });
      }
    } else {
      list.push({
        name: '__Secure-next-auth.session-token',
        value: session.sessionToken,
        url: CHATGPT_ORIGIN,
        secure: true,
        httpOnly: true,
        sameSite: 'Lax'
      });
    }
  }
  if (session.csrfToken) {
    list.push({
      name: '__Host-next-auth.csrf-token',
      value: session.csrfToken,
      url: CHATGPT_ORIGIN,
      secure: true,
      httpOnly: true,
      sameSite: 'Lax'
    });
  }
  if (session.deviceId) {
    list.push({
      name: 'oai-did',
      value: session.deviceId,
      domain: '.chatgpt.com',
      path: '/',
      secure: true
    });
  }
  for (const item of session.cookies || []) {
    const name = safeTrim(item.name);
    const value = String(item.value ?? '');
    if (!name || !value) continue;
    if (name.startsWith('__Host-') || name.startsWith('__Secure-')) {
      list.push({
        name,
        value,
        url: CHATGPT_ORIGIN,
        secure: true,
        httpOnly: item.httpOnly === true,
        sameSite: ['Strict', 'Lax', 'None'].includes(item.sameSite) ? item.sameSite : 'Lax'
      });
    } else {
      list.push({
        name,
        value,
        domain: safeTrim(item.domain) || '.chatgpt.com',
        path: safeTrim(item.path) || '/',
        secure: item.secure !== false,
        httpOnly: item.httpOnly === true
      });
    }
  }
  return list;
}

async function attachZeroLogoutRoutes(context, session) {
  const snapshotJson = JSON.stringify(session.snapshot);
  const hydratedSnippet = `"authStatus":"logged_in","session":${snapshotJson}`;

  // 1. /api/auth/session -> always return clean token-only snapshot without touching cookies
  await context.route(`${CHATGPT_ORIGIN}/api/auth/session*`, async (route) => {
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        headers: { 'cache-control': 'no-store' },
        body: snapshotJson
      });
    } catch {
      await route.continue().catch(() => {});
    }
  });

  // 2. HTML document hydration on chatgpt.com/ and /checkout/* (never blocks Stripe / 3DS / APIs)
  await context.route(`${CHATGPT_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();
    const resourceType = req.resourceType();

    // Auto-attach Bearer token on ChatGPT backend-api requests missing Authorization
    if (url.includes('/backend-api/') && session.accessToken) {
      const headers = { ...req.headers() };
      const hasAuth = Object.keys(headers).some(k => k.toLowerCase() === 'authorization');
      if (!hasAuth) {
        headers.authorization = `Bearer ${session.accessToken}`;
      }
      if (session.accountId && !Object.keys(headers).some(k => k.toLowerCase() === 'chatgpt-account-id')) {
        headers['chatgpt-account-id'] = session.accountId;
      }
      return route.continue({ headers }).catch(() => {});
    }

    // Hydrate logged_out SSR snippet on main & checkout documents only
    if (method === 'GET' && resourceType === 'document') {
      const pathname = (() => { try { return new URL(url).pathname; } catch { return ''; } })();
      if (pathname === '/' || pathname.startsWith('/checkout/')) {
        try {
          const upstream = await route.fetch({ timeout: 30_000 });
          const contentType = upstream.headers()['content-type'] || '';
          if (upstream.status() === 200 && contentType.includes('text/html')) {
            const html = await upstream.text();
            if (html.includes('"authStatus":"logged_out","session":null')) {
              const patched = html.replace('"authStatus":"logged_out","session":null', hydratedSnippet);
              const headers = { ...upstream.headers() };
              delete headers['content-length'];
              delete headers['content-encoding'];
              return route.fulfill({ status: 200, headers, body: patched });
            }
            return route.fulfill({ response: upstream });
          }
          return route.fulfill({ response: upstream });
        } catch {
          return route.continue().catch(() => {});
        }
      }
    }

    return route.continue().catch(() => {});
  });
}

export async function launchLocalDesktopManualSession({
  sessionJson,
  proxyId,
  proxyVersion,
  customProxyUrl = '',
  ownerId,
  actor,
  store
} = {}) {
  const session = parseLocalManualSessionJson(sessionJson);
  const routeInfo = await resolveProxyChoice({ proxyId, proxyVersion, customProxyUrl, actor, store });

  const req = getEngineRequire();
  const { chromium } = req('playwright');
  const { preparePlaywrightProxy } = req('./playwright-proxy.js');

  const tmpBase = process.env.ID_LOCAL_MANUAL_TMP_DIR || PATHS.tmpDir;
  await mkdir(tmpBase, { recursive: true });
  const profileId = `desktop_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const userDataDir = join(tmpBase, `manual-chrome-${profileId}`);
  await mkdir(userDataDir, { recursive: true });

  let proxyCleanup = async () => {};
  let context = null;

  try {
    const preparedProxy = routeInfo.proxyUrl
      ? await preparePlaywrightProxy(routeInfo.proxyUrl)
      : { proxyConfig: undefined, cleanup: async () => {} };
    proxyCleanup = preparedProxy.cleanup;

    const executablePath = findDesktopChromeExecutable();
    const timezoneId = COUNTRY_TIMEZONES[routeInfo.country] || 'Asia/Manila';

    context = await chromium.launchPersistentContext(userDataDir, {
      ...(executablePath ? { executablePath } : {}),
      headless: false,
      viewport: null,
      locale: 'en-US',
      timezoneId,
      ...(preparedProxy.proxyConfig ? { proxy: preparedProxy.proxyConfig } : {}),
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1360,900'
      ],
      ignoreDefaultArgs: ['--enable-automation']
    });

    // Set lightweight anti-detection flag only
    await context.addInitScript(() => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      } catch {}
    });

    if (session.authMode === 'access_token_only') {
      if (session.deviceId) {
        await context.addCookies([{
          name: 'oai-did',
          value: session.deviceId,
          domain: '.chatgpt.com',
          path: '/',
          secure: true
        }]).catch(() => {});
      }
      await attachZeroLogoutRoutes(context, session);
    } else {
      const cookies = buildCookieEntries(session);
      if (cookies.length) await context.addCookies(cookies);
    }

    const page = context.pages()[0] || await context.newPage();

    const record = {
      profileKey: profileId,
      ownerId: String(ownerId || 'local-operator'),
      email: session.email,
      plan: session.plan,
      authMode: session.authMode,
      routeInfo,
      userDataDir,
      context,
      proxyCleanup,
      startedAt: Date.now(),
      closed: false
    };

    const cleanup = async () => {
      if (record.closed) return;
      record.closed = true;
      activeSessions.delete(profileId);
      try { await record.proxyCleanup(); } catch {}
      setTimeout(() => {
        rm(userDataDir, { recursive: true, force: true }).catch(() => {});
      }, 1500).unref();
    };

    context.on('close', () => { void cleanup(); });
    activeSessions.set(profileId, record);

    // Navigate directly to ChatGPT pricing page (never kill browser on slow load or Cloudflare shield)
    await page.goto(PRICING_LANDING_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
    await page.bringToFront().catch(() => {});

    return {
      ok: true,
      desktopWindow: true,
      profileKey: profileId,
      account: { email: session.email, plan: session.plan },
      authMode: session.authMode,
      proxy: {
        label: routeInfo.label,
        exitInfo: {
          verified: routeInfo.verified,
          country: routeInfo.country,
          ip: routeInfo.ip,
          mode: routeInfo.proxyUrl ? 'proxy' : 'direct'
        }
      },
      loginVerification: {
        status: 'matched',
        actualEmail: session.email,
        message: session.authMode === 'access_token_only'
          ? '已弹出本机完整 Chrome 桌面窗（仅 accessToken 无登出模式），请直接在新窗口手动选择套餐并付款'
          : '已弹出本机完整 Chrome 桌面窗（Cookie 会话模式），请直接在新窗口手动操作'
      }
    };
  } catch (error) {
    if (context) {
      try { await context.close(); } catch {}
    }
    try { await proxyCleanup(); } catch {}
    rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    if (error instanceof NativeBrowserError) throw error;
    throw new NativeBrowserError(500, `本机 Chrome 桌面窗启动失败：${error?.message || '未知错误'}`);
  }
}

export function getActiveLocalDesktopSession(profileKey, ownerId) {
  const rec = activeSessions.get(String(profileKey || ''));
  if (!rec || rec.closed || rec.ownerId !== String(ownerId || '')) return null;
  return {
    profileKey: rec.profileKey,
    email: rec.email,
    plan: rec.plan,
    authMode: rec.authMode,
    startedAt: rec.startedAt,
    proxy: {
      label: rec.routeInfo.label,
      exitInfo: {
        verified: rec.routeInfo.verified,
        country: rec.routeInfo.country,
        ip: rec.routeInfo.ip,
        mode: rec.routeInfo.proxyUrl ? 'proxy' : 'direct'
      }
    }
  };
}

export async function closeLocalDesktopManualSession(profileKey, ownerId) {
  const rec = activeSessions.get(String(profileKey || ''));
  if (!rec || rec.ownerId !== String(ownerId || '')) return false;
  try {
    await rec.context.close();
  } catch {}
  return true;
}

export async function closeAllLocalDesktopManualSessions() {
  const all = [...activeSessions.values()];
  await Promise.all(all.map(async rec => {
    try { await rec.context.close(); } catch {}
  }));
}
