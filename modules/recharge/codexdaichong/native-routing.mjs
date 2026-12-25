import { createHash, randomInt, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { lookup as lookupGateway } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';
import { bitBrowserCountryOptions } from '../bitbrowser/countries.mjs';
import { isProxyType } from '../bitbrowser/proxy-types.mjs';
import { normalizeRechargeProxyInput } from './proxy-input.mjs';

export const ROUTE_REGIONS = Object.freeze({
  PH: { label: '菲律宾', currency: 'PHP' },
  EG: { label: '埃及', currency: 'EGP' },
  MY: { label: '马来西亚', currency: 'MYR' },
  SG: { label: '新加坡', currency: 'SGD' },
  US: { label: '美国', currency: 'USD' }
});
export const DEFAULT_PLAN_ROUTES = Object.freeze({ plus: 'PH', pro100: 'EG', pro200: 'PH', pro500: 'EG' });
export const ROUTE_MODES = Object.freeze(['pool', 'direct']);
const planKeys = Object.keys(DEFAULT_PLAN_ROUTES);
function routeModeFromAudit(audit) {
  if (!Array.isArray(audit)) return 'pool';
  for (let index = audit.length - 1; index >= 0; index--) {
    const mode = audit[index]?.mode;
    if (mode === 'pool' || mode === 'direct') return mode;
  }
  return 'pool';
}
// Configuration fingerprint for detecting proxy changes, not a password hash:
// collision resistance and speed are what matter here, and key stretching
// would only slow every selection.
// codeql[js/insufficient-password-hash]
const fingerprint = value => createHash('sha256').update(value).digest('hex');
const directHash = fingerprint('id-recharge-direct-network-v1');
// ChatGPT sits behind its own Cloudflare rules; the CF marketing site does not.
// Probing the marketing trace only proves the line is up and the exit country
// is right, so it is kept as a downgraded second opinion, never the primary.
const traceEndpoints = Object.freeze({
  chatgpt: 'https://chatgpt.com/cdn-cgi/trace',
  cloudflare: 'https://www.cloudflare.com/cdn-cgi/trace'
});
const throughputEndpoint = 'https://chatgpt.com/?mweb_fallback=1';
const throughputTargetBytes = 192 * 1024;
const throughputMinBytes = 64 * 1024;
const throughputTimeoutMs = 5000;
const throughputMinKbps = 80;
const throughputMinRemainingMs = 2000;
const throughputBatchSize = 6;
const throughputMaxCandidates = 12;
// Probe eligible proxies in moderated waves (7.5 s per trace covers cold mobile/residential
// gateway session allocation while keeping total selection inside the 20 s budget).
const probeTimeoutMs = 7500;
const fallbackProbeTimeoutMs = 3500;
const coldRetryMinRemainingMs = 4000;
const selectionTimeoutMs = 20000;
const probeConcurrency = 9;
const stickyProbeLimit = 2;
const gradeRanks = Object.freeze({ A: 2, B: 1, C: 0 });
const neutralHistoryRate = 0.7;
const historySampleFloor = 3;
const maxPendingProbeRecords = 128;
const selectionTimeoutMessage = '套餐选路超时，任务未启动';
const startupTimeoutMessage = '启动前线路核验超时，未启动充值';
const proxyCountriesByCode = new Map(bitBrowserCountryOptions.map(country => [country.code, country]));
const proxyTypePrefix = 'id_recharge_proxy_type:';
const proxyColumns = 'p.id, p.proxy_url, p.is_active, l.country_code AS label_country_code';
const proxyTable = 'FROM proxy_assets p LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id';
const proxyWithLabel = `SELECT ${proxyColumns} ${proxyTable}`;
const proxyWithType = `SELECT ${proxyColumns}, c.config_value AS proxy_type ${proxyTable}
  LEFT JOIN app_config c ON c.config_key = CONCAT(?, p.id)`;

export class RechargeRouteError extends Error {
  constructor(message, code = 'recharge_route_unavailable') {
    super(message);
    this.code = code;
    this.publicMessage = '当前套餐的充值线路暂不可用，请联系客服处理。';
  }
}

export function validatePlanRoutes(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== planKeys.length ||
      !planKeys.every(plan => Object.hasOwn(value, plan) && typeof value[plan] === 'string' && Object.hasOwn(ROUTE_REGIONS, value[plan])))
    throw new RechargeRouteError('请为四种套餐分别选择有效支付地区', 'invalid_route_config');
  return Object.fromEntries(planKeys.map(plan => [plan, value[plan]]));
}

function publicIp(value) {
  const kind = isIP(value);
  if (kind === 4) {
    const [a, b, c] = value.split('.').map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
      !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)))) && !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
  }
  return kind === 6 && /^[23][0-9a-f]{0,3}:/i.test(value) && !/^2001:db8/i.test(value) && !value.includes('%');
}

const nonPublicProxyAddresses = new BlockList();
nonPublicProxyAddresses.addSubnet('192.0.0.0', 24, 'ipv4');
nonPublicProxyAddresses.addSubnet('192.88.99.0', 24, 'ipv4');
nonPublicProxyAddresses.addSubnet('2001::', 23, 'ipv6');
nonPublicProxyAddresses.addSubnet('2002::', 16, 'ipv6');
nonPublicProxyAddresses.addSubnet('3fff::', 20, 'ipv6');

const gatewayHost = value => value.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

// The adapter shares the host network. Resolve the configured provider once,
// reject mixed public/private answers, and use that answer for the actual dial.
// The URL and TLS hostname stay unchanged for authentication and verification.
export async function manualProxyDialOptions(proxy, { resolve = lookupGateway, timeout = 3000 } = {}) {
  const target = new URL(proxy);
  const host = gatewayHost(target.hostname);
  const family = isIP(host);
  let records;
  if (family) {
    records = [{ address: host, family }];
  } else {
    let timer;
    try {
      records = await Promise.race([
        resolve(host + '.', { all: true }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new RechargeRouteError('代理网关 DNS 查询超时')), timeout);
        })
      ]);
    } finally { clearTimeout(timer); }
  }
  if (!records.length || records.length > 64 || records.some(({ address, family }) =>
    !publicIp(address) || isIP(address) !== family || nonPublicProxyAddresses.check(address, 'ipv' + family)))
    throw new RechargeRouteError('代理网关 DNS 含不可用地址');
  const pinned = records.find(record => record.family === 4) ?? records[0];
  const lookup = (name, options, callback) => {
    if (gatewayHost(name) !== host) return callback(new RechargeRouteError('代理网关主机不匹配'));
    if (options.all) return callback(null, [pinned]);
    callback(null, pinned.address, pinned.family);
  };
  return { lookup, socketOptions: { lookup } };
}

export function parseExitTrace(body, endpoint = 'cloudflare') {
  if (typeof body !== 'string' || Buffer.byteLength(body) > 16384)
    throw new RechargeRouteError('出口检测返回无效资料');
  const ips = [...body.matchAll(/^ip=([^\r\n]+)$/gm)].map(match => match[1].trim());
  const countries = [...body.matchAll(/^loc=([A-Z]{2})\r?$/gm)].map(match => match[1]);
  if (ips.length !== 1 || countries.length !== 1 || !publicIp(ips[0]) || countries[0] === 'XX')
    throw new RechargeRouteError('无法核实公网出口及国家');
  const field = name => {
    const match = body.match(new RegExp('^' + name + '=([^\\r\\n]+)$', 'm'));
    return match ? match[1].trim() : '';
  };
  return { ip: ips[0], countryCode: countries[0], source: 'Cloudflare trace',
    endpoint, colo: field('colo').slice(0, 32), http: field('http').slice(0, 16),
    warp: field('warp').slice(0, 16) };
}

/** A line only reaches A when the ChatGPT edge itself answered with a trace. */
export function gradeOf(result) {
  if (!result) return 'C';
  return result.endpoint === 'chatgpt' && ['http/1.1', 'http/2', 'http/3'].includes(result.http ?? '')
    ? 'A' : 'B';
}

/**
 * The one selection standard, shared by live routing and the offline canary so
 * the numbers an operator reads are the numbers the pool is judged by.
 */
export function judgeExit({ result = null, country = '', sticky = true } = {}) {
  const fails = [];
  if (!result || !result.ip || !result.countryCode) fails.push('unreachable');
  else {
    if (!publicIp(result.ip)) fails.push('not_public');
    if (result.countryCode === 'XX') fails.push('ambiguous_country');
    else if (country && result.countryCode !== country) fails.push('country_mismatch');
  }
  if (!fails.length && !sticky) fails.push('sticky_failed');
  return { grade: fails.length ? 'C' : gradeOf(result), fails };
}

/** Fixed public destination only. Proxy authentication is never sent as destination data. */
export function createExitProbe(engineDir, { lookup = dnsLookup } = {}) {
  const require = createRequire(join(engineDir, 'package.json'));
  const axios = require('axios');
  const { ProxyAgent } = require('proxy-agent');
  return async (proxy, timeoutMs = probeTimeoutMs, { manual = false, endpoint = 'chatgpt' } = {}) => {
    const started = performance.now();
    const timeout = Math.max(1, Math.min(probeTimeoutMs, timeoutMs));
    const signal = AbortSignal.timeout(timeout);
    const address = traceEndpoints[endpoint] ?? traceEndpoints.cloudflare;
    let agent;
    try {
      const dial = manual ? await manualProxyDialOptions(proxy, { timeout: Math.min(3000, timeout) }) : {};
      signal.throwIfAborted();
      const dialProxy = typeof proxy === 'string' ? proxy.replace(/^socks5?:\/\//i, 'socks5h://') : proxy;
      agent = dialProxy ? new ProxyAgent({ getProxyForUrl: () => dialProxy, ...dial }) : undefined;
      const result = await axios.get(address, {
        ...(agent ? { httpAgent: agent, httpsAgent: agent } : {}),
        // SOCKS4 carries an IPv4 destination. Match the browser relay's local
        // lookup even when the target also has an IPv6 record.
        ...(manual && proxy?.startsWith('socks4://') && {
          lookup: (host, options, callback) => lookup(host, { ...options, family: 4 }, callback)
        }),
        proxy: false, timeout, signal,
        maxRedirects: 0, maxContentLength: 16384, maxBodyLength: 16384,
        responseType: 'text', transformResponse: [value => value],
        headers: { Accept: 'text/plain' }, validateStatus: status => status >= 200 && status < 500
      });
      // A bot wall or challenge answers with HTML instead of the trace fields.
      if (typeof result.data !== 'string' || !/^ip=/m.test(result.data))
        throw new RechargeRouteError('出口检测被挑战', 'probe_challenged');
      return { ...parseExitTrace(result.data, endpoint), latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      if (error instanceof RechargeRouteError) throw error;
      // Axios errors can contain proxy credentials. Only emit a fixed diagnostic.
      throw new RechargeRouteError('出口国家检测失败，请检查线路后重试');
    } finally { agent?.destroy(); }
  };
}

/**
 * Measures real bulk page download throughput against ChatGPT's bootstrap URL
 * on the exact already-resolved proxy session so low-latency but severely
 * bandwidth-throttled peers (~20 KB/s) are eliminated before Chromium launches.
 */
export function createThroughputProbe(engineDir, { lookup = dnsLookup } = {}) {
  const require = createRequire(join(engineDir, 'package.json'));
  const axios = require('axios');
  const { ProxyAgent } = require('proxy-agent');
  return async (proxy, timeoutMs = throughputTimeoutMs, { manual = false } = {}) => {
    const started = performance.now();
    const timeout = Math.max(1000, Math.min(throughputTimeoutMs, timeoutMs));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let agent;
    let bytes = 0;
    let firstByteMs = 0;
    let status = 0;
    let cfMitigated = '';
    let ended = false;
    try {
      const dial = manual ? await manualProxyDialOptions(proxy, { timeout: Math.min(2500, timeout) }) : {};
      if (controller.signal.aborted) throw new Error('aborted');
      const dialProxy = typeof proxy === 'string' ? proxy.replace(/^socks5?:\/\//i, 'socks5h://') : proxy;
      agent = dialProxy ? new ProxyAgent({ getProxyForUrl: () => dialProxy, ...dial }) : undefined;
      const response = await axios.get(throughputEndpoint, {
        ...(agent ? { httpAgent: agent, httpsAgent: agent } : {}),
        ...(manual && proxy?.startsWith('socks4://') && {
          lookup: (host, options, callback) => lookup(host, { ...options, family: 4 }, callback)
        }),
        proxy: false,
        timeout,
        signal: controller.signal,
        maxRedirects: 2,
        responseType: 'stream',
        decompress: false,
        validateStatus: code => code >= 200 && code < 500,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          'Accept-Encoding': 'identity'
        }
      });
      status = Number(response.status) || 0;
      cfMitigated = String(response.headers?.['cf-mitigated'] || '');
      const challenged = status === 403 || Boolean(cfMitigated);
      if (challenged || status < 200 || status >= 300) {
        response.data?.destroy();
        const elapsedMs = Math.round(performance.now() - started);
        return { ok: false, challenged, timedOut: false, status, bytes: 0, firstByteMs: elapsedMs, elapsedMs, speedKbps: 0 };
      }
      await new Promise((resolve, reject) => {
        const stream = response.data;
        const finish = () => {
          stream.removeAllListeners();
          resolve();
        };
        stream.on('data', chunk => {
          if (!firstByteMs) firstByteMs = Math.round(performance.now() - started);
          bytes += chunk.length;
          if (bytes >= throughputTargetBytes) {
            stream.destroy();
            finish();
          }
        });
        stream.on('end', () => { ended = true; finish(); });
        stream.on('close', finish);
        stream.on('error', err => {
          if (bytes >= throughputTargetBytes) finish();
          else reject(err);
        });
      });
      const elapsedMs = Math.round(performance.now() - started);
      const transferSec = Math.max(0.05, (elapsedMs - (firstByteMs || elapsedMs)) / 1000);
      const speedKbps = bytes > 0 ? Math.round((bytes / 1024) / transferSec) : 0;
      const enoughBytes = bytes >= throughputTargetBytes || (ended && bytes >= throughputMinBytes);
      const ok = enoughBytes && speedKbps >= throughputMinKbps;
      return { ok, challenged: false, timedOut: false, status, bytes, firstByteMs, elapsedMs, speedKbps };
    } catch {
      const elapsedMs = Math.round(performance.now() - started);
      const transferSec = Math.max(0.05, (elapsedMs - (firstByteMs || elapsedMs)) / 1000);
      const speedKbps = bytes > 0 ? Math.round((bytes / 1024) / transferSec) : 0;
      return { ok: false, challenged: false, timedOut: true, status, bytes, firstByteMs, elapsedMs, speedKbps };
    } finally {
      clearTimeout(timer);
      agent?.destroy();
    }
  };
}

export async function migrateRechargeRouting(connection) {
  const migration = await readFile(new URL('./routing-migration.sql', import.meta.url), 'utf8');
  for (const sql of migration.split(/;\s*(?:\n|$)/).map(value => value.trim()).filter(Boolean))
    await connection.query(sql);
  await connection.query(await readFile(new URL('./proxy-country-labels-migration.sql', import.meta.url), 'utf8'));
  await connection.query(`INSERT IGNORE INTO id_recharge_route_config
    (singleton_id, version, plans_json, audit_json) VALUES (1, 1, ?, ?)`, [
    JSON.stringify(DEFAULT_PLAN_ROUTES),
    JSON.stringify([{ version: 1, actor: 'migration', at: new Date().toISOString(), plans: DEFAULT_PLAN_ROUTES }])
  ]);
  // Rolling per-proxy counters. Selection history used to be write-only.
  await connection.query(await readFile(new URL('./ip-selection-migration.sql', import.meta.url), 'utf8'));
}

const json = value => typeof value === 'string' ? JSON.parse(value) : value;
const safeId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const labelOf = row => row?.label_country_code ?? null;
const comparableIp = ip => isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname : ip;
const proxyRouteName = id => id ? `proxy#${id}` : 'direct';
const allowsProxyTemplate = () => true;

function maskedExit(ip) {
  if (isIP(ip) === 4) return `***.***.${ip.split('.').slice(-2).join('.')}`;
  return `IPv6:…:${comparableIp(ip).slice(1, -1).split(':').at(-1) || '0'}`;
}

// The managed browser relay requires an explicit port. Normalize before the
// probe and retain that exact URL (including the resolved provider session).
const manualTransports = Object.freeze({
  http: 'http', https: 'https', socks4: 'socks4',
  socks: 'socks5h', socks5: 'socks5h', socks5h: 'socks5h'
});
function manualBrowserProxy(raw) {
  if (typeof raw !== 'string' || raw.length > 2048 || !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ||
      /[\s\\?#]/.test(raw)) return null;
  try {
    // HTTP uses WHATWG DNS/IDN normalization; the opaque SOCKS scheme does
    // not. Parse the same authority as HTTP but retain the explicit SOCKS port.
    const source = new URL(raw);
    const protocol = source.protocol.slice(0, -1);
    if (!Object.hasOwn(manualTransports, protocol)) return null;
    const transport = manualTransports[protocol];
    const socks = transport === 'socks4' || transport === 'socks5h';
    const url = socks ? new URL('http:' + raw.slice(raw.indexOf(':') + 1)) : source;
    const port = source.port || (socks ? '1080' : transport === 'https' ? '443' : '80');
    if (!url.hostname || url.pathname !== '/' || port === '0') return null;
    const host = gatewayHost(url.hostname);
    if (isIP(host) ? !publicIp(host) : !host.includes('.') || /(?:^|\.)(?:local|localhost|internal|lan|home\.arpa)$/i.test(host))
      return null;
    const user = decodeURIComponent(url.username), pass = decodeURIComponent(url.password);
    if (/[\x00-\x1f\x7f]/.test(user + pass) || (raw.includes('@') && !user)) return null;
    // SOCKS4 has only a USERID; a configured password must not be silently
    // discarded. Other authenticated transports require both fields.
    if (transport === 'socks4' ? Boolean(pass) : Boolean(user) !== Boolean(pass)) return null;
    if (!socks && user.includes(':')) return null;
    if (transport === 'socks5h' && Math.max(Buffer.byteLength(user), Buffer.byteLength(pass)) > 255) return null;
    const auth = user ? encodeURIComponent(user) + (pass ? ':' + encodeURIComponent(pass) : '') + '@' : '';
    const address = transport + '://' + auth + url.hostname.replace(/\.$/, '') + ':' + port;
    return address.length <= 2048 ? { protocol, address } : null;
  } catch { return null; }
}

function requireProxyCountry(value) {
  if (!proxyCountriesByCode.has(value))
    throw new RechargeRouteError('请选择有效的代理国家', 'invalid_proxy_country');
  return value;
}
function requireProxyType(value) {
  if (!isProxyType(value))
    throw new RechargeRouteError('请选择代理类型', 'invalid_proxy_type');
  return value;
}
const shuffle = rows => {
  const result = [...rows];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1); [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

/** Only resolves the startup environment. It never starts, cancels or retries payment. */
export function createNativeRechargeRouting({ store, engineDir, probe, throughputProbe, substituteSession, now = Date.now,
  chooseOrder = shuffle, stickyVerification = false,
  onWarning = message => console.warn('[Recharge routing] ' + message),
  onStart = message => console.info('[Recharge routing] ' + message) }) {
  const exitProbe = probe ?? createExitProbe(engineDir);
  const throughputCheck = throughputProbe !== undefined
    ? throughputProbe
    : (probe ? null : (engineDir ? createThroughputProbe(engineDir) : null));
  const substitute = substituteSession ?? (() => {
    const rawSubstitute = createRequire(join(engineDir, 'package.json'))('./proxy-pool').substituteProxySession;
    return raw => String(rawSubstitute(raw)).replace(/^socks5?:\/\//i, 'socks5h://');
  })();
  // Keep measured backup sessions private and scoped to the accepted attempt.
  const alternatives = new WeakMap();
  const pendingProbeRecords = new Map();
  const activeProbeWrites = new Map();
  let drainingProbeRecords = false;
  const query = async (sql, values = []) => {
    try { return await store.runQuery(sql, values); }
    catch { throw new RechargeRouteError('套餐选路资料尚未就绪，请检查路由迁移', 'route_storage_unavailable'); }
  };
  const execute = async (sql, values = []) => {
    try { return await store.runExecute(sql, values); }
    catch { throw new RechargeRouteError('无法保存选路资料，请稍后核对', 'route_storage_unavailable'); }
  };
  // Observation and usage records are auxiliary. Their errors must never turn a
  // successful live probe into a failed route or expose a database/proxy error.
  const report = (log, message) => {
    try { log(message)?.catch?.(() => {}); } catch { /* Logging is auxiliary too. */ }
  };
  const auxiliary = async (message, operation) => {
    try { return await operation(); }
    catch { report(onWarning, message); }
  };
  async function readBeforeDeadline(deadline, read, message) {
    const remaining = deadline - now();
    if (remaining <= 0) throw new RechargeRouteError(message);
    let timer;
    try {
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new RechargeRouteError(message)), remaining);
      });
      const result = await Promise.race([limit, read()]);
      if (now() >= deadline) throw new RechargeRouteError(message);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
  async function policy() {
    const [row] = await query('SELECT version, plans_json, audit_json FROM id_recharge_route_config WHERE singleton_id = 1');
    if (!row || !Number.isSafeInteger(Number(row.version)) || Number(row.version) < 1)
      throw new RechargeRouteError('套餐选路配置未初始化', 'route_storage_unavailable');
    const audit = json(row.audit_json);
    return {
      version: Number(row.version),
      plans: validatePlanRoutes(json(row.plans_json)),
      mode: routeModeFromAudit(audit),
      audit
    };
  }
  async function observations() {
    return await auxiliary('检测历史读取失败，本次以实时出口检测为准', async () => {
      const rows = await query(`SELECT proxy_id, config_hash, country_code, exit_ip, check_status,
        check_source, UNIX_TIMESTAMP(checked_at)*1000 AS checked_ms, latency_ms FROM id_recharge_proxy_checks`);
      return rows.map(row => ({ proxyId: Number(row.proxy_id), configHash: row.config_hash,
        countryCode: row.country_code, ip: row.exit_ip, status: row.check_status,
        source: row.check_source, checkedAt: new Date(Number(row.checked_ms)).toISOString(),
        latencyMs: row.latency_ms == null ? null : Number(row.latency_ms) }));
    }) ?? [];
  }
  // Rolling per-proxy counters are auxiliary: a failed read or write only warns.
  async function proxyStats() {
    const rows = await auxiliary('代理历史统计读取失败，本次以实时检测为准', () =>
      query(`SELECT proxy_id, success_count, fail_count, consecutive_fail
        FROM id_recharge_proxy_stats`)) ?? [];
    return new Map(rows.map(row => [Number(row.proxy_id), {
      success: Number(row.success_count) || 0,
      fail: Number(row.fail_count) || 0,
      consecutiveFail: Number(row.consecutive_fail) || 0
    }]));
  }
  async function saveStats(id, { ok, grade, failCode = '' }) {
    if (!id) return;
    const at = now();
    await auxiliary('代理历史统计保存失败', () => execute(`INSERT INTO id_recharge_proxy_stats
      (proxy_id, success_count, fail_count, consecutive_fail, last_grade, last_fail_code, last_success_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?, FROM_UNIXTIME(? / 1000), FROM_UNIXTIME(? / 1000))
      ON DUPLICATE KEY UPDATE
        success_count = success_count + VALUES(success_count),
        fail_count = fail_count + VALUES(fail_count),
        consecutive_fail = IF(VALUES(success_count) > 0, 0, consecutive_fail + 1),
        last_grade = VALUES(last_grade),
        last_fail_code = VALUES(last_fail_code),
        last_success_at = COALESCE(VALUES(last_success_at), last_success_at),
        last_used_at = VALUES(last_used_at)`,
    [id, ok ? 1 : 0, ok ? 0 : 1, ok ? 0 : 1, grade, failCode, ok ? at : null, at]));
  }
  function historyRate(stats, id) {
    const entry = stats?.get(Number(id));
    const samples = (entry?.success ?? 0) + (entry?.fail ?? 0);
    return samples >= historySampleFloor ? entry.success / samples : neutralHistoryRate;
  }
  // Sticky check: the same resolved gateway must hand back the same exit twice.
  // The extracted address is never visible to us, so this is the only proof that
  // the session holds through the checkout instead of rotating mid-payment.
  async function stickyExit(resolved, first, timeout, options) {
    const again = await exitProbe(resolved, timeout, { ...options, endpoint: first.endpoint ?? 'cloudflare' });
    return comparableIp(again?.ip ?? '') === comparableIp(first.ip ?? '') ? again : null;
  }
  async function saveCheck(id, hash, result, checkedAt, status) {
    await execute(`INSERT INTO id_recharge_proxy_checks
      (proxy_id, config_hash, country_code, exit_ip, check_status, check_source, checked_at, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?, FROM_UNIXTIME(? / 1000), ?)
      ON DUPLICATE KEY UPDATE config_hash=VALUES(config_hash), country_code=VALUES(country_code),
      exit_ip=VALUES(exit_ip), check_status=VALUES(check_status), check_source=VALUES(check_source),
      checked_at=VALUES(checked_at), latency_ms=VALUES(latency_ms)`,
    [id, hash, result?.countryCode ?? '', result?.ip ?? '', status, 'Cloudflare trace', checkedAt, result?.latencyMs ?? null]);
  }
  async function recordProbe(id, { hash, result, checkedAt }) {
    if (!result) {
      await auxiliary('出口检测失败记录保存失败', () => saveCheck(id, hash, null, checkedAt, 'failed'));
      await saveStats(id, { ok: false, grade: 'C', failCode: 'probe_failed' });
      if (id) await auxiliary('代理检测状态保存失败', () =>
        store.updateProxyAssetCheck(id, { ok: false, error: '出口国家检测失败' }));
      return;
    }
    await auxiliary('出口检测成功，检测记录保存失败', () => saveCheck(id, hash, result, checkedAt, 'verified'));
    await saveStats(id, { ok: true, grade: gradeOf(result) });
    if (id) await auxiliary('出口检测成功，代理检测状态保存失败', () =>
      store.updateProxyAssetCheck(id, { ok: true, ip: result.ip, latencyMs: result.latencyMs }));
  }
  function writeProbeInOrder(id, observation) {
    const previous = activeProbeWrites.get(id) ?? Promise.resolve();
    const writing = previous.then(() => recordProbe(id, observation));
    activeProbeWrites.set(id, writing);
    return writing.finally(() => {
      if (activeProbeWrites.get(id) === writing) activeProbeWrites.delete(id);
    });
  }
  async function drainProbeRecords() {
    drainingProbeRecords = true;
    try {
      while (pendingProbeRecords.size) {
        const [id, observation] = pendingProbeRecords.entries().next().value;
        pendingProbeRecords.delete(id);
        await writeProbeInOrder(id, observation);
      }
    } finally {
      drainingProbeRecords = false;
    }
  }
  function saveAutomaticProbe(id, observation) {
    // Keep the latest pending observation per proxy and use one background writer.
    pendingProbeRecords.delete(id);
    pendingProbeRecords.set(id, observation);
    if (pendingProbeRecords.size > maxPendingProbeRecords)
      pendingProbeRecords.delete(pendingProbeRecords.keys().next().value);
    if (!drainingProbeRecords) void drainProbeRecords();
  }
  async function measureExit(id, raw, resolved, timeout, options) {
    const hash = id ? fingerprint(raw.trim()) : directHash;
    let result;
    try {
      result = await exitProbe(resolved, timeout, { ...options, endpoint: 'chatgpt' });
    } catch {
      if (options?.skipFallback?.()) throw new RechargeRouteError('出口国家检测失败，请检查线路后重试');
      // Anything the ChatGPT edge refuses (challenge, bot wall, timeout) falls
      // back to the CF trace: that still proves the exit country, but such a
      // line is only ever a downgraded candidate, never the primary pick.
      result = await exitProbe(resolved, Math.min(timeout, fallbackProbeTimeoutMs), { ...options, endpoint: 'cloudflare' });
    }
    if (!publicIp(result?.ip ?? '') || !/^[A-Z]{2}$/.test(result?.countryCode ?? '') || result.countryCode === 'XX')
      throw new RechargeRouteError('检测服务没有提供可核实的国家');
    return { ...result, configHash: hash };
  }
  async function inspectExit(id, raw, resolved, timeout, waitForObservation = true, options = {}) {
    let result;
    try { result = await measureExit(id, raw, resolved, timeout, options); }
    catch { result = null; }
    const hash = result?.configHash ?? (id ? fingerprint(raw.trim()) : directHash);
    const observation = { hash, result, checkedAt: now() };
    if (waitForObservation) {
      pendingProbeRecords.delete(id);
      await writeProbeInOrder(id, observation);
    } else {
      saveAutomaticProbe(id, observation);
    }
    if (!result) throw new RechargeRouteError('出口国家检测失败，请检查线路后重试');
    return { ...result, checkedAt: new Date(observation.checkedAt).toISOString() };
  }
  async function proxies({ includeLastCheck = false } = {}) {
    const fields = includeLastCheck ? proxyColumns + ', p.last_check_ok, p.last_check_ip' : proxyColumns;
    return query(`SELECT ${fields} ${proxyTable} ORDER BY p.sort_order ASC, p.id ASC`);
  }
  async function readProxyTypes(id) {
    return query(`SELECT p.id, c.config_value AS proxy_type FROM proxy_assets p
      JOIN app_config c ON c.config_key = CONCAT(?, p.id)` + (id === undefined ? '' : ' WHERE p.id = ?'),
    id === undefined ? [proxyTypePrefix] : [proxyTypePrefix, id]);
  }
  async function currentProxy(id) {
    const rows = await query(proxyWithLabel + ' WHERE p.id = ?', [id]);
    return rows[0];
  }
  async function writeProxyCountry(connection, id, countryCode, previousCountryCode, actor) {
    const event = JSON.stringify({ countryCode, previousCountryCode, actor: String(actor || 'admin').slice(0, 254),
      at: new Date(now()).toISOString() });
    await connection.execute(`INSERT INTO id_recharge_proxy_country_labels (proxy_id, country_code, audit_json)
      VALUES (?, ?, JSON_ARRAY(CAST(? AS JSON)))
      ON DUPLICATE KEY UPDATE country_code = ?, audit_json = JSON_ARRAY_APPEND(audit_json, '$', CAST(? AS JSON))`,
    [id, countryCode, event, countryCode, event]);
  }
  async function writeProxyType(connection, id, proxyType) {
    await connection.execute(`INSERT INTO app_config (config_key, config_value) VALUES (?, ?)
      ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`, [proxyTypePrefix + id, proxyType]);
  }
  async function importProxies(body, actor) {
    const countryCode = requireProxyCountry(body?.countryCode);
    // Existing import clients may omit the classification.
    const proxyType = body.proxyType === undefined ? undefined : requireProxyType(body.proxyType);
    let urls;
    try { ({ proxies: urls } = normalizeRechargeProxyInput(body?.proxies)); }
    catch (error) { throw new RechargeRouteError(error.message, 'invalid_proxy_input'); }
    if (urls.some(url => Buffer.byteLength(url) > 65535 || new URL(url).hostname.length > 255))
      throw new RechargeRouteError('代理地址超出长度限制，整批未保存', 'invalid_proxy_input');
    return store.withTransaction(async connection => {
      let added = 0, labeled = 0, skipped = 0;
      const ids = [];
      for (const url of urls) {
        const hash = fingerprint(url);
        const [[existing]] = await connection.query(proxyWithLabel + ' WHERE p.proxy_url_hash = ? FOR UPDATE', [hash]);
        const previousCountryCode = labelOf(existing);
        if (existing && previousCountryCode === countryCode) { skipped++; continue; }
        if (existing && previousCountryCode !== null)
          throw new RechargeRouteError('存在已标注为其他国家的代理，整批未保存。请到已保存代理核对标注。',
            'proxy_country_conflict');
        let id = existing?.id;
        if (existing) labeled++;
        else {
          const { protocol, hostname } = new URL(url);
          const [result] = await connection.execute(`INSERT INTO proxy_assets
            (proxy_url, proxy_url_hash, protocol, host, is_active, sort_order) VALUES (?, ?, ?, ?, 1, ?)`,
          [url, hash, protocol.slice(0, -1), hostname, now() % 1000000]);
          id = result.insertId;
          ids.push(Number(id));
          added++;
          if (proxyType) await writeProxyType(connection, id, proxyType);
        }
        await writeProxyCountry(connection, id, countryCode, previousCountryCode, actor);
      }
      const message = [`新增 ${added} 条代理`, labeled ? `补标 ${labeled} 条` : '', skipped ? `跳过重复 ${skipped} 条` : '']
        .filter(Boolean).join('，');
      return { added, labeled, skipped, ids, message, ...(proxyType && { proxyType }) };
    });
  }
  async function setProxyType(id, body) {
    if (!safeId(id)) throw new RechargeRouteError('代理编号无效', 'invalid_proxy');
    const proxyType = requireProxyType(body?.proxyType);
    const expected = body?.expectedProxyType;
    if (expected !== null) requireProxyType(expected);
    return store.withTransaction(async connection => {
      const [[proxy]] = await connection.query('SELECT id FROM proxy_assets WHERE id = ? FOR UPDATE', [id]);
      if (!proxy) throw new RechargeRouteError('代理不存在', 'proxy_not_found');
      const [[saved]] = await connection.query('SELECT config_value FROM app_config WHERE config_key = ?', [proxyTypePrefix + id]);
      const current = isProxyType(saved?.config_value) ? saved.config_value : null;
      if (current !== proxyType) {
        if (current !== expected)
          throw new RechargeRouteError('代理类型已被更新，请重新打开后核对', 'proxy_type_conflict');
        await writeProxyType(connection, id, proxyType);
      }
      return { proxyId: id, proxyType };
    });
  }
  async function setProxyCountry(id, body, actor) {
    if (!safeId(id)) throw new RechargeRouteError('代理编号无效', 'invalid_proxy');
    const countryCode = requireProxyCountry(body?.countryCode);
    const expected = body?.expectedCountryCode;
    if (expected !== null) requireProxyCountry(expected);
    return store.withTransaction(async connection => {
      const [[row]] = await connection.query(proxyWithLabel + ' WHERE p.id = ? FOR UPDATE', [id]);
      if (!row) throw new RechargeRouteError('代理不存在', 'proxy_not_found');
      const previousCountryCode = labelOf(row);
      if (previousCountryCode !== countryCode) {
        if (previousCountryCode !== expected)
          throw new RechargeRouteError('代理国家已被更新，请重新打开标注后核对', 'proxy_country_conflict');
        await writeProxyCountry(connection, id, countryCode, previousCountryCode, actor);
      }
      return { proxyId: id, countryCode };
    });
  }
  async function checkProxy(id) {
    if (!safeId(id)) throw new RechargeRouteError('代理编号无效', 'invalid_proxy');
    const row = await currentProxy(Number(id));
    if (!row) throw new RechargeRouteError('代理不存在', 'invalid_proxy');
    const resolved = substitute(String(row.proxy_url));
    const result = await inspectExit(Number(id), String(row.proxy_url), resolved, 10000);
    return { ok: true, ...result, configHash: undefined };
  }
  async function resolve(planType) {
    const started = now();
    const deadline = started + selectionTimeoutMs;
    try {
      const config = await readBeforeDeadline(deadline, policy, selectionTimeoutMessage);
      const country = Object.hasOwn(config.plans, planType) ? config.plans[planType] : '';
      if (!country) throw new RechargeRouteError('该套餐尚未配置支付地区', 'plan_route_missing');
      const base = { planType, region: country, currency: ROUTE_REGIONS[country].currency,
        configVersion: config.version, routeMode: config.mode };
      return await selectRoute(base, true, deadline);
    } catch (error) {
      const reason = error instanceof RechargeRouteError ? error.message : '未知选路异常';
      const code = error instanceof RechargeRouteError ? error.code : 'recharge_route_unavailable';
      report(onWarning, `套餐选路失败 plan=${planType} code=${code} elapsed_ms=${Math.max(0, now() - started)} reason=${reason}`);
      throw error;
    }
  }
  // Re-enter only at the upstream outer-attempt proxy selection point. The
  // accepted task's country stays fixed; every new attempt gets a fresh route.
  // The line that just failed is demoted, never picked first again.
  async function nextAttempt(route) {
    return selectRoute({ planType: route.planType, region: route.region,
      currency: route.currency, configVersion: route.configVersion,
      routeMode: route.routeMode || 'pool' }, false,
    now() + selectionTimeoutMs, new Set([route.proxyId]));
  }
  async function rankCandidates(base, rows, deadline, measureProxy, materialize,
    { exclude = new Set(), stats = new Map(), allowColdRetry = false } = {}) {
    const pending = chooseOrder(rows.filter(row => !exclude.has(Number(row.id))));
    if (!pending.length) return [];
    const prepared = pending.map(row => ({
      id: Number(row.id),
      raw: String(row.proxy_url),
      labelCountryCode: labelOf(row),
      proxyType: row.proxyType ?? null,
      resolved: null
    }));
    async function runWave(entries) {
      const ranked = [];
      const attempted = [];
      let next = 0;
      let anyReachable = false;
      async function measure() {
        while (next < entries.length && now() < deadline) {
          const entry = entries[next++];
          if (entry.resolved === null) entry.resolved = materialize(entry.raw);
          const remaining = deadline - now();
          if (remaining <= 0) break;
          attempted.push(entry);
          let result;
          try {
            result = await measureProxy(entry.id, entry.raw, entry.resolved, remaining, {
              skipFallback: () => ranked.some(item => item.grade === 'A')
            });
          } catch { continue; }
          anyReachable = true;
          if (result.countryCode !== base.region || !Number.isFinite(result.latencyMs) ||
              result.latencyMs < 0 || result.latencyMs > remaining) continue;
          ranked.push(Object.freeze({ ...base, ...result, grade: gradeOf(result),
            proxyId: entry.id, proxy: entry.resolved, labelCountryCode: entry.labelCountryCode,
            ...(entry.proxyType ? { proxyType: entry.proxyType } : {}) }));
        }
      }
      await Promise.all(Array.from({ length: Math.min(probeConcurrency, entries.length) }, measure));
      return { ranked, attempted, anyReachable };
    }
    let { ranked, attempted, anyReachable } = await runWave(prepared);
    if (allowColdRetry && !ranked.length && !anyReachable && attempted.length &&
        (deadline - now()) >= coldRetryMinRemainingMs) {
      report(onWarning, `首轮选路 ${attempted.length} 条候选均无网络响应，复用已热身会话自动复测 1 次 route_ref=${base.routeRef || 'manual'}`);
      ({ ranked } = await runWave(attempted));
    }
    // Grade first (ChatGPT edge > CF fallback), then lowest measured latency.
    return ranked.sort((a, b) =>
      gradeRanks[b.grade] - gradeRanks[a.grade] ||
      a.latencyMs - b.latencyMs ||
      historyRate(stats, b.proxyId) - historyRate(stats, a.proxyId) ||
      a.proxyId - b.proxyId);
  }
  async function eligibleRows(active, country, { manualBrowser = false, loadTypes = readProxyTypes } = {}) {
    const countryCandidates = active.filter(row => labelOf(row) === country || labelOf(row) === null);
    const types = new Map(countryCandidates.length ? (await loadTypes()).map(row => [Number(row.id), row.proxy_type]) : []);
    // A manual window uses the exact measured URL, including any fixed session
    // already saved by the operator. The worker checks its exit again at launch.
    if (manualBrowser) return countryCandidates.map(row => ({ ...row, proxyType: types.get(Number(row.id)) || null }))
      .filter(row => row.proxyType === null || isProxyType(row.proxyType));
    return countryCandidates
      .map(row => ({ ...row, proxyType: types.get(Number(row.id)) || null }))
      .filter(row => allowsProxyTemplate(String(row.proxy_url), row.proxyType));
  }
  async function rankCountry(base, candidates, measureProxy, {
    deadline = now() + selectionTimeoutMs, materialize = substitute, exclude = new Set(),
    stats = new Map(), allowColdRetry = false
  } = {}) {
    const country = base.region;
    const rank = rows => rankCandidates(base, rows, deadline, measureProxy, materialize, { exclude, stats, allowColdRetry });
    let ranked = await rank(candidates.filter(row => labelOf(row) === country));
    if (!ranked.length) ranked = await rank(candidates.filter(row => labelOf(row) === null));
    return ranked;
  }
  async function selectRoute(base, requireCurrentPolicy, deadline = now() + selectionTimeoutMs, exclude = new Set()) {
    base = { ...base, routeRef: randomUUID() };
    const country = base.region;
    const read = operation => readBeforeDeadline(deadline, operation, selectionTimeoutMessage);
    const policyChanged = async () => requireCurrentPolicy && (await read(policy)).version !== base.configVersion;
    if (base.routeMode === 'direct') {
      const result = await inspectExit(0, '', '', Math.min(probeTimeoutMs, deadline - now()), false);
      if (result.countryCode !== country)
        throw new RechargeRouteError(`本机直连出口为 ${result.countryCode}，套餐要求 ${country}（请切换电脑代理节点或开启 TUN 模式）`);
      if (await policyChanged())
        throw new RechargeRouteError('选路配置在检测期间发生变化，请重新提交');
      return Object.freeze({ ...base, ...result, proxyId: 0, proxy: '' });
    }
    const rows = await read(proxies);
    if (!rows.length) {
      const result = await inspectExit(0, '', '', Math.min(probeTimeoutMs, deadline - now()), false);
      if (result.countryCode !== country)
        throw new RechargeRouteError(`代理池为空；服务器直连出口为 ${result.countryCode}，套餐要求 ${country}`);
      if ((await read(proxies)).length || await policyChanged())
        throw new RechargeRouteError('选路配置在检测期间发生变化，请重新提交');
      return Object.freeze({ ...base, ...result, proxyId: 0, proxy: '' });
    }
    const active = rows.filter(row => Number(row.is_active) === 1);
    if (!active.length) throw new RechargeRouteError('代理池存在条目，但没有启用的代理；未改为直连');
    const candidates = await eligibleRows(active, country, { loadTypes: () => read(readProxyTypes) });
    const stats = await proxyStats();
    const traceRanked = await rankCountry(base, candidates,
      (id, raw, resolved, timeout, options) => inspectExit(id, raw, resolved, timeout, false, options),
      { deadline, exclude, stats, allowColdRetry: true });
    const ranked = await rankByThroughput(traceRanked, deadline, base.routeRef, { manual: false, recordStats: true });
    const { selected, backups } = stickyVerification
      ? await keepSticky(ranked, deadline, base.routeRef)
      : { selected: ranked[0] ?? null, backups: ranked.slice(1) };
    if (now() >= deadline) throw new RechargeRouteError(selectionTimeoutMessage);
    if (!selected)
      throw new RechargeRouteError(`未找到已核验的 ${ROUTE_REGIONS[country].label}（${country}）可用出口，任务未启动`);
    await read(() => verifySelectedProxy(selected, '代理或国家标注在检测期间发生变化，请重新提交'));
    if (await policyChanged()) throw new RechargeRouteError('套餐地区配置已更新，请重新提交');
    alternatives.set(selected, backups);
    return selected;
  }
  function pickThroughputBatch(candidates, limit) {
    if (candidates.length <= limit) return [...candidates];
    const picked = [];
    const seen = new Set();
    const add = item => {
      if (!item || seen.has(item.proxyId) || picked.length >= limit) return;
      seen.add(item.proxyId);
      picked.push(item);
    };
    const primaryType = candidates[0]?.proxyType || null;
    const seenTypes = new Set(primaryType ? [primaryType] : []);
    const diverse = [];
    for (const candidate of candidates) {
      const type = candidate.proxyType || null;
      if (type && !seenTypes.has(type)) {
        seenTypes.add(type);
        diverse.push(candidate);
        if (diverse.length >= Math.min(2, Math.max(0, limit - 2))) break;
      }
    }
    for (const candidate of candidates) {
      if (picked.length >= limit - diverse.length) break;
      add(candidate);
    }
    for (const candidate of diverse) add(candidate);
    for (const candidate of candidates) add(candidate);
    return picked;
  }
  async function rankByThroughput(ranked, deadline, routeRef, { manual = false, recordStats = true } = {}) {
    if (!throughputCheck || !ranked.length || (deadline - now()) < throughputMinRemainingMs) return ranked;
    const verifiedFast = [];
    const challenged = [];
    const slowOrFailed = [];
    const testedIds = new Set();
    const maxToTest = Math.min(ranked.length, throughputMaxCandidates);
    while (testedIds.size < maxToTest && !verifiedFast.length) {
      const remaining = deadline - now();
      const probeBudget = Math.min(throughputTimeoutMs, remaining - 800);
      if (probeBudget < 1500) break;
      const untestedPool = ranked.filter(item => !testedIds.has(item.proxyId));
      const batch = pickThroughputBatch(untestedPool, Math.min(throughputBatchSize, maxToTest - testedIds.size));
      if (!batch.length) break;
      for (const item of batch) testedIds.add(item.proxyId);
      const measured = await Promise.all(batch.map(async candidate => {
        try {
          const result = await throughputCheck(candidate.proxy, probeBudget, { manual });
          return { candidate, result };
        } catch {
          return { candidate, result: { ok: false, challenged: false, timedOut: true, bytes: 0, elapsedMs: probeBudget, speedKbps: 0 } };
        }
      }));
      for (const { candidate, result } of measured) {
        if (result?.ok) {
          verifiedFast.push(Object.freeze({
            ...candidate,
            throughputMs: Number.isFinite(result.elapsedMs) ? result.elapsedMs : candidate.latencyMs,
            throughputKbps: Number.isFinite(result.speedKbps) ? result.speedKbps : 0
          }));
        } else if (result?.challenged) {
          challenged.push(candidate);
        } else {
          slowOrFailed.push({ candidate, bytes: Number(result?.bytes) || 0, elapsedMs: Number(result?.elapsedMs) || 0, speedKbps: Number(result?.speedKbps) || 0 });
          if (recordStats && candidate.proxyId) {
            void auxiliary('吞吐降权统计保存失败', () =>
              saveStats(candidate.proxyId, { ok: false, grade: 'C', failCode: 'slow_throughput' }));
          }
          report(onWarning, `线路 ${candidate.proxyId} ChatGPT 页面吞吐不达标（bytes=${Number(result?.bytes) || 0} elapsed_ms=${Number(result?.elapsedMs) || 0} speed_kbps=${Number(result?.speedKbps) || 0}），已降权 route_ref=${routeRef || 'manual'}`);
        }
      }
    }
    const untested = ranked.filter(item => !testedIds.has(item.proxyId));
    verifiedFast.sort((a, b) =>
      a.throughputMs - b.throughputMs ||
      gradeRanks[b.grade] - gradeRanks[a.grade] ||
      a.latencyMs - b.latencyMs ||
      a.proxyId - b.proxyId);
    slowOrFailed.sort((a, b) => b.bytes - a.bytes || a.candidate.latencyMs - b.candidate.latencyMs);
    if (!verifiedFast.length && slowOrFailed.length) {
      report(onWarning, `吞吐复核未检出达标线路（tested=${testedIds.size} challenged=${challenged.length} slow=${slowOrFailed.length}），已将慢线后置 route_ref=${routeRef || 'manual'}`);
    }
    return [...verifiedFast, ...challenged, ...untested, ...slowOrFailed.map(item => item.candidate)];
  }
  // The gateway is all we ever see; the extracted address never reaches us. Two
  // probes of the same resolved URL must report the same exit, otherwise the
  // session is not sticky and a payment in flight would change IP mid-checkout.
  async function keepSticky(ranked, deadline, routeRef) {
    const contenders = ranked.slice(0, stickyProbeLimit);
    if (!contenders.length) return { selected: null, backups: [] };
    const confirmed = await Promise.all(contenders.map(async candidate => {
      const remaining = deadline - now();
      if (remaining <= 0) return { candidate, again: null };
      try { return { candidate, again: await stickyExit(candidate.proxy, candidate, remaining, {}) }; }
      catch { return { candidate, again: null }; }
    }));
    const kept = [];
    for (const { candidate, again } of confirmed) {
      if (again) { kept.push(candidate); continue; }
      await saveStats(candidate.proxyId, { ok: false, grade: 'C', failCode: 'sticky_failed' });
      report(onWarning, `线路 ${candidate.proxyId} 两次探测出口不一致，已退出选择 route_ref=${routeRef}`);
    }
    return { selected: kept[0] ?? null, backups: kept.slice(1) };
  }
  async function verifySelectedProxy(route, message) {
    const [row] = await query(proxyWithType + ' WHERE p.id = ?', [proxyTypePrefix, route.proxyId]);
    if (!row || Number(row.is_active) !== 1 || labelOf(row) !== route.labelCountryCode ||
        fingerprint(String(row.proxy_url).trim()) !== route.configHash)
      throw new RechargeRouteError(message);
    if (!allowsProxyTemplate(String(row.proxy_url), row.proxy_type))
      throw new RechargeRouteError('已选代理类型要求可复用的会话占位符，未启动充值');
    return String(row.proxy_url);
  }
  async function revalidate(route, timeout = probeTimeoutMs, deadline = now() + timeout) {
    const changed = '已选代理或国家标注已变更或停用，未启动充值';
    const confirmDirect = async () => {
      if (route.routeMode === 'direct') {
        const current = await policy();
        if (current.mode !== 'direct') throw new RechargeRouteError('线路模式已切换，请重新提交');
        return '';
      }
      if ((await proxies()).length) throw new RechargeRouteError('代理池状态已变化，请重新选择执行线路');
      return '';
    };
    const verify = () => route.proxyId ? verifySelectedProxy(route, changed) : confirmDirect();
    const raw = await readBeforeDeadline(deadline, verify, startupTimeoutMessage);
    const remaining = deadline - now();
    if (remaining <= 0) throw new RechargeRouteError(startupTimeoutMessage);
    const result = await inspectExit(route.proxyId, raw, route.proxy, Math.min(timeout, remaining), false);
    if (result.countryCode !== route.region) throw new RechargeRouteError('启动前出口国家发生变化，未启动充值');
    // 移动代理每次连接都可能换 IP；只要国家一致、代理配置未变，就继续。
    if (route.proxyId && comparableIp(result.ip) !== comparableIp(route.ip))
      console.warn(`[Route] 启动前出口 IP 变化：选路 ${route.ip} → 实际 ${result.ip}（国家一致，继续）`);
    await readBeforeDeadline(deadline, verify, startupTimeoutMessage);
    return result;
  }
  function verifiedStart(route, run) {
    return async env => {
      const deadline = now() + selectionTimeoutMs;
      let failure;
      for (const candidate of [route, ...(alternatives.get(route) ?? [])]) {
        const remaining = deadline - now();
        if (remaining <= 0) break;
        let confirmed;
        try { confirmed = await revalidate(candidate, remaining, deadline); }
        catch (error) {
          if (error.code !== 'recharge_route_unavailable') throw error;
          failure ??= error;
          continue;
        }
        if (now() >= deadline) break;
        const running = run({ ...env, PROXY: candidate.proxy });
        if (candidate !== route)
          report(onWarning, `测速首选线路 ${route.proxyId} 已改用实测备用线路 ${candidate.proxyId} route_ref=${route.routeRef}`);
        const throughputNote = Number.isFinite(candidate.throughputMs)
          ? ` page_ms=${candidate.throughputMs} speed_kbps=${candidate.throughputKbps ?? 0}`
          : '';
        report(onStart, `代理线路已交接 route_ref=${route.routeRef} network=${proxyRouteName(candidate.proxyId)} country=${confirmed.countryCode} checked_exit=${maskedExit(confirmed.ip)}${throughputNote}`);
        if (candidate.proxyId) void auxiliary('代理使用次数保存失败', () =>
          execute('UPDATE proxy_assets SET usage_count = usage_count + 1 WHERE id = ?', [candidate.proxyId]));
        return running;
      }
      throw failure ?? new RechargeRouteError(startupTimeoutMessage);
    };
  }
  // A manual probe never reserves a payment attempt or changes the shared
  // pool's health/usage counters.
  async function manualCandidates(country) {
    const rows = [];
    for (const row of await proxies({ includeLastCheck: true })) {
      if (Number(row.is_active) !== 1) continue;
      const proxy = manualBrowserProxy(String(row.proxy_url).replace(/\{session\}/gi, 'session'));
      if (proxy) rows.push({ ...row, protocol: proxy.protocol });
    }
    return eligibleRows(rows, country, { manualBrowser: true });
  }
  async function manualOptions(plan) {
    const config = await policy();
    if (plan && !Object.hasOwn(config.plans, plan))
      throw new RechargeRouteError('请选择已配置套餐', 'invalid_plan');
    const country = config.plans[plan];
    const candidates = country ? await manualCandidates(country) : [];
    const checks = candidates.length ? await observations() : [];
    const byId = new Map(checks.map(check => [check.proxyId, check]));
    const choices = [];
    for (const row of candidates) {
      const check = byId.get(Number(row.id));
      const currentCheck = check?.status === 'verified' && check.countryCode === country &&
        check.configHash === fingerprint(row.proxy_url.trim()) && publicIp(check.ip);
      if (labelOf(row) !== country && !currentCheck) continue;
      // Older pool records may have an IP but no country-verified observation.
      // Display it only for an independently labeled row; probing still verifies both.
      const referenceIp = currentCheck ? check.ip :
        (!check && Number(row.last_check_ok) === 1 && publicIp(row.last_check_ip) ? row.last_check_ip : '');
      choices.push({ id: String(row.id), name: '代理池 #' + row.id, countryCode: country, protocol: row.protocol,
        ...(referenceIp && { referenceIp }) });
    }
    return { plans: config.plans, countries: Object.fromEntries(Object.entries(ROUTE_REGIONS)
      .map(([code, region]) => [code, region.label])), choices };
  }
  async function manualProbe(plan, proxyId) {
    const config = await policy();
    if (!Object.hasOwn(config.plans, plan) || (proxyId !== 'auto' && !/^[1-9]\d{0,15}$/.test(proxyId)))
      throw new RechargeRouteError('请选择有效套餐和执行线路', 'invalid_plan');
    const base = { planType: plan, region: config.plans[plan], configVersion: config.version };
    let candidates = await manualCandidates(base.region);
    if (proxyId !== 'auto') {
      candidates = candidates.filter(row => String(row.id) === proxyId);
      if (candidates.length && labelOf(candidates[0]) === null &&
          !(await manualOptions(plan)).choices.some(choice => choice.id === proxyId)) candidates = [];
    }
    const manualDeadline = now() + selectionTimeoutMs;
    const traceRanked = await rankCountry(base, candidates, (id, raw, address, timeout) => {
      if (!address) throw new RechargeRouteError('所选代理不支持手动浏览器');
      return measureExit(id, raw, address, timeout, { manual: true });
    }, { deadline: manualDeadline, materialize: raw => manualBrowserProxy(substitute(raw))?.address });
    const [selected] = proxyId === 'auto'
      ? await rankByThroughput(traceRanked, manualDeadline, 'manual', { manual: true, recordStats: false })
      : traceRanked;
    if (!selected) {
      if (proxyId !== 'auto') throw new RechargeRouteError('所选线路测速未通过，请重测或改选线路');
      if (!candidates.length) throw new RechargeRouteError('没有符合测速条件的线路，请核对代理池的国家、启用状态、代理协议、认证方式及会话配置。');
      throw new RechargeRouteError('没有测到符合套餐国家的可用出口，请核对线路连通性和出口国家。');
    }
    const source = candidates.find(row => Number(row.id) === selected.proxyId);
    const route = Object.freeze({ ...selected, proxyType: source.proxyType, protocol: source.protocol });
    await validateManual(route);
    return route;
  }
  async function validateManual(route) {
    const [row, types, config] = await Promise.all([currentProxy(route.proxyId), readProxyTypes(route.proxyId), policy()]);
    const currentType = types.find(type => Number(type.id) === route.proxyId)?.proxy_type || null;
    if (!row || Number(row.is_active) !== 1 || currentType !== route.proxyType || labelOf(row) !== route.labelCountryCode ||
        fingerprint(row.proxy_url.trim()) !== route.configHash || config.version !== route.configVersion ||
        config.plans[route.planType] !== route.region)
      throw new RechargeRouteError('套餐或代理配置已变更，请重新测速', 'route_version_conflict');
  }
  async function savePolicy(body, actor) {
    if (!body || Object.keys(body).some(key => !['version', 'plans', 'mode'].includes(key)) ||
        !Number.isSafeInteger(body.version) || body.version < 1 || body.version >= Number.MAX_SAFE_INTEGER)
      throw new RechargeRouteError('套餐地区配置版本无效', 'invalid_route_config');
    if (body.mode !== undefined && !ROUTE_MODES.includes(body.mode))
      throw new RechargeRouteError('请选择有效的线路模式', 'invalid_route_config');
    const plans = validatePlanRoutes(body.plans);
    const event = {
      version: body.version + 1,
      actor: String(actor || 'admin').slice(0, 254),
      at: new Date(now()).toISOString(),
      plans,
      ...(body.mode !== undefined && { mode: body.mode })
    };
    const result = await execute(`UPDATE id_recharge_route_config SET plans_json = ?,
      audit_json = JSON_ARRAY_APPEND(audit_json, '$', CAST(? AS JSON)), version = version + 1
      WHERE singleton_id = 1 AND version = ?`, [JSON.stringify(plans), JSON.stringify(event), body.version]);
    if (Number(result.affectedRows) !== 1)
      throw new RechargeRouteError('配置已被更新，请刷新后重试', 'route_version_conflict');
    return policy();
  }
  async function view() {
    const [config, rows, checked, types] = await Promise.all([policy(), proxies(), observations(),
      auxiliary('代理类型读取失败', readProxyTypes)]);
    const byId = new Map(rows.map(row => [Number(row.id), row]));
    const checks = checked.filter(check => {
      const row = byId.get(check.proxyId);
      return check.proxyId === 0 || (row && fingerprint(String(row.proxy_url).trim()) === check.configHash);
    }).map(({ configHash, ...value }) => value);
    const usedCountries = new Set(Object.values(config.plans));
    const proxyCountries = [...Array.from(usedCountries, code => proxyCountriesByCode.get(code)),
      ...bitBrowserCountryOptions.filter(({ code }) => !usedCountries.has(code))];
    const proxyLabels = rows.map(row => ({ proxyId: Number(row.id), countryCode: labelOf(row) }));
    const proxyTypes = types?.filter(row => isProxyType(row.proxy_type))
      .map(row => ({ proxyId: Number(row.id), proxyType: row.proxy_type }));
    return { ...config, routeMode: config.mode, audit: config.audit.slice(-10), auditCount: config.audit.length,
      regions: ROUTE_REGIONS, checks, proxyCountries, proxyLabels, ...(proxyTypes && { proxyTypes }),
      localFallback: config.mode === 'direct' ? 'direct_enabled' : 'empty_pool_only', billingAddressCountry: 'US' };
  }
  async function checkLocal() {
    const result = await inspectExit(0, '', '', 10000);
    return { ok: true, ...result, configHash: undefined };
  }
  async function handleAdmin(req, res) {
    try {
      const path = req.path.replace(/\/+$/, '') || '/';
      if (req.method === 'GET' && path === '/') return res.json({ success: true, ...await view() });
      if (req.method === 'PUT' && path === '/') {
        await savePolicy(req.body, req.admin?.email);
        return res.json({ success: true, ...await view() });
      }
      if (req.method === 'POST' && path === '/check-local') {
        if (Object.keys(req.body || {}).length) throw new RechargeRouteError('不支持的检测参数', 'invalid_probe');
        return res.json({ success: true, ...await checkLocal() });
      }
      if (req.method === 'POST' && path === '/proxies')
        return res.json({ success: true, ...await importProxies(req.body, req.admin?.email) });
      const countryEdit = /^\/proxies\/([1-9]\d*)\/country$/.exec(path);
      if (req.method === 'PUT' && countryEdit)
        return res.json({ success: true, ...await setProxyCountry(Number(countryEdit[1]), req.body, req.admin?.email) });
      const typeEdit = /^\/proxies\/([1-9]\d*)\/type$/.exec(path);
      if (req.method === 'PUT' && typeEdit)
        return res.json({ success: true, ...await setProxyType(Number(typeEdit[1]), req.body) });
      const match = /^\/proxies\/([1-9]\d*)\/check$/.exec(path);
      if (req.method === 'POST' && match) {
        if (Object.keys(req.body || {}).length) throw new RechargeRouteError('不支持的检测参数', 'invalid_probe');
        return res.json({ success: true, ...await checkProxy(Number(match[1])) });
      }
      return res.status(404).json({ success: false, message: '接口不存在' });
    } catch (error) {
      const conflicts = ['route_version_conflict', 'proxy_country_conflict', 'proxy_type_conflict'];
      const status = conflicts.includes(error.code) ? 409 : error.code === 'proxy_not_found' ? 404
        : error.code?.startsWith('invalid_') ? 400 : 503;
      return res.status(status).json({ success: false, code: error.code || 'route_storage_unavailable',
        message: error instanceof RechargeRouteError ? error.message : '选路资料未就绪，请检查运行配置' });
    }
  }
  return {
    resolve, nextAttempt, revalidate, checkProxy,
    manualOptions, manualProbe, validateManual,
    view, savePolicy, checkLocal, handleAdmin,
    verifiedStart,
    describe(route) {
      const throughputNote = Number.isFinite(route.throughputMs)
        ? ` page_ms=${route.throughputMs} speed_kbps=${route.throughputKbps ?? 0}`
        : '';
      return `套餐选路 plan=${route.planType} region=${route.region} currency=${route.currency} network=${proxyRouteName(route.proxyId)} country=${route.countryCode} phase=selected route_ref=${route.routeRef}${throughputNote}`;
    }
  };
}
