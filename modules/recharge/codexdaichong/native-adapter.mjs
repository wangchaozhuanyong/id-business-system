// release: routing group 2026-12-05 (ChatGPT edge probe and sticky check)
import { createServer, request as httpRequest } from 'node:http';
import { verifyRechargeAssertion } from '../assertion.mjs';
import { handleManualRouting } from './manual-routing-service.mjs';
import { manualRoutingPrefix } from './manual-routing-client.mjs';
import { validateRuntimeOrigin } from './runtime-health.mjs';

import { approvalPath, handleApproval } from './payment-approval-api.mjs';

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const publicPaths = [
  /^\/api\/public\/(payment-region|runtime|subscription\/check)$/,
  /^\/api\/(verify-cdk|run-process)$/,
  /^\/api\/cdk\/(query|query-batch|download)$/,
  /^\/api\/task-status\/[^/]+$/
];
// Match the original sensitive operations; product browsing keeps its existing staff permission.
const sensitivePaths = /^\/api\/admin\/(?:sessions|cards|cdks)(?:\/|$)|^\/api\/admin\/orbitcard\/(?:usage|sync|cards\/[^/]+\/(?:restore|plan))(?:\/|$)/;
const identityPaths = /^\/api\/(?:admin\/(?:login|2fa|security|secondary|verify-secondary|change-password|change-secondary-password)(?:\/|$)|public\/admin-paths$)/;
const requestHeaders = ['accept', 'content-type', 'content-length', 'user-agent', 'range', 'x-real-ip'];
const responseHeaders = ['content-type', 'content-disposition', 'content-length', 'content-range', 'accept-ranges', 'retry-after',
  'x-id-recharge-card-plan-version'];
const pick = (headers, names) => Object.fromEntries(names.filter((name) => headers[name] !== undefined).map((name) => [name, headers[name]]));
const cardStopPath = '/api/admin/cards/stop-use';
const redeemStockPath = '/api/workspace/stock';
const addressAutoReplenishPath = '/api/admin/addresses/auto-replenish';
const addressAutoReplenishCheckPath = '/api/admin/addresses/auto-replenish/check';
const addressAutoReplenishConfigKey = 'id_recharge_address_auto_replenish';
const defaultAddressAutoReplenish = Object.freeze({ enabled: true, minUnused: 10, replenishCount: 20 });
const stockPlans = ['plus', 'pro100', 'pro200', 'pro500'];

// Read the policy and eligible pool in one consistent snapshot. Group before
// leaving MySQL so card identifiers and payment credentials are never selected.
export async function readRedeemStock(pool) {
  const [rows] = await pool.execute({ timeout: 3000, sql: `
    SELECT 'policy' AS kind, config_value AS setting, 0 AS uses, 0 AS cards
    FROM app_config WHERE config_key = ?
    UNION ALL
    SELECT 'pool', CASE WHEN assignment.config_key IS NULL THEN NULL ELSE COALESCE(assignment.config_value, '') END AS setting,
           card.usage_count, COUNT(*)
    FROM card_assets AS card
    LEFT JOIN app_config AS assignment ON assignment.config_key = CONCAT(?, card.id)
    WHERE card.is_active = 1 AND card.in_use = 0 AND card.status = '正常'
      AND (card.cooldown_until IS NULL OR card.cooldown_until < NOW())
    GROUP BY setting, card.usage_count` },
  ['id_recharge_card_plan_policy', 'id_recharge_card_plans:']);
  const policy = JSON.parse(rows.find(row => row.kind === 'policy')?.setting ?? 'null');
  if (!Number.isSafeInteger(policy?.version) || policy.version < 0 || typeof policy.strict !== 'boolean')
    throw new Error('银行卡套餐规则尚未确认');
  const limits = policy.reuseLimits;
  if (limits != null && (Array.isArray(limits) || Object.keys(limits).length !== stockPlans.length ||
      !stockPlans.every(plan => Number.isSafeInteger(limits[plan]) && limits[plan] >= 1 && limits[plan] <= 20)))
    throw new Error('银行卡套餐复用上限尚未确认');

  const plans = stockPlans.map(plan => ({ plan, availableCards: 0, remainingUses: 0 }));
  for (const row of rows.filter(row => row.kind === 'pool')) {
    const uses = Number(row.uses), count = Number(row.cards);
    if (row.uses == null || !Number.isSafeInteger(uses) || uses < 0 || !Number.isSafeInteger(count) || count <= 0)
      throw new Error('银行卡使用次数尚未确认');
    const allowed = row.setting === null ? (policy.strict ? [] : stockPlans) : row.setting.split(',');
    for (const item of plans) {
      const limit = limits?.[item.plan];
      if (!allowed.includes(item.plan) || (limit != null && uses >= limit)) continue;
      item.availableCards += count;
      item.remainingUses = limit == null ? null : item.remainingUses + (limit - uses) * count;
    }
  }
  return plans;
}

function reply(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ success: false, message }));
}

function checkedPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') ||
      /[\\\x00-\x20#]/.test(raw) || /%(?:00|25|2e|2f|5c)/i.test(raw.split('?')[0])) return null;
  const url = new URL(raw, 'http://127.0.0.1');
  if (url.pathname.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(raw.split('?')[0]) ||
      [...url.searchParams.keys()].some((key) => key.toLowerCase() === 'token')) return null;
  return url.pathname.toLowerCase().replace(/\/+$/, '') || '/';
}

async function cardStopCommand(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return null;
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4096) return null;
      chunks.push(chunk);
    }
    const { refs, number } = JSON.parse(Buffer.concat(chunks).toString());
    if (!Array.isArray(refs) || refs.length > 100 || refs.some(id =>
      typeof id !== 'string' || !/^(recharge|orbitcard):[1-9]\d{0,19}$/.test(id)) ||
      (number !== undefined && (typeof number !== 'string' || !/^\d{12,19}$/.test(number))) ||
      (!refs.length && !number)) return null;
    return { refs: [...new Set(refs)], number };
  } catch {
    return null;
  }
}

export function createNativeCardStop(pool) {
  return async ({ refs, number }) => {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const matched = [];
      let pending = false;
      for (const [prefix, table, key, value, active] of [
        ['recharge:', 'card_assets', 'id', 'is_active = 0', 'is_active <> 0'],
        ['orbitcard:', 'orbitcard_card_usage', 'card_id', "status = 'RETIRED'", "status NOT IN ('RETIRED', 'PROVIDER_DELETED')"]
      ]) {
        const ids = refs.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length));
        const identity = key + ' IN (' + ids.map(() => '?').join(', ') + ')';
        const criteria = [...(ids.length ? [number ? '(' + identity + " AND (card_number IS NULL OR card_number = ''))" : identity] : []),
          ...(number ? ['card_number = ?'] : [])];
        if (!criteria.length) continue;
        const where = '(' + criteria.join(' OR ') + ')';
        const params = [...ids, ...(number ? [number] : [])];
        await connection.execute({ sql: 'UPDATE ' + table + ' SET ' + value + ' WHERE ' + where +
          ' AND in_use = 0 AND ' + active, timeout: 3000 }, params);
        const [rows] = await connection.execute({ sql: 'SELECT ' + key + ' AS id, (' + active +
          ') AS canUse FROM ' + table + ' WHERE ' + where + ' FOR UPDATE', timeout: 3000 }, params);
        matched.push(...rows.map(row => prefix + row.id));
        if (rows.some(row => Number(row.canUse) !== 0) || ids.some(id => !rows.some(row => String(row.id) === id))) pending = true;
      }
      await connection.commit();
      return { state: pending ? 'pending' : matched.length || refs.length ? 'stopped' : 'not_used', refs: matched };
    } catch (failure) {
      await connection.rollback().catch(() => {});
      throw failure;
    } finally {
      connection.release();
    }
  };
}

export function createNativeAddressReplenisher(pool, { nativeUrl, getNativeAdminToken }) {
  const native = new URL(validateRuntimeOrigin(nativeUrl));
  let inflight = null;
  let lastReplenishedAt = null;
  let lastAdded = 0;
  let lastCheckAt = null;
  let manualClearPauseUntil = 0;

  function normalizeConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...defaultAddressAutoReplenish };
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : defaultAddressAutoReplenish.enabled;
    const minUnused = Number.isSafeInteger(raw.minUnused) && raw.minUnused >= 1 && raw.minUnused <= 100
      ? raw.minUnused : defaultAddressAutoReplenish.minUnused;
    const replenishCount = Number.isSafeInteger(raw.replenishCount) && raw.replenishCount >= 1 && raw.replenishCount <= 100
      ? raw.replenishCount : defaultAddressAutoReplenish.replenishCount;
    return { enabled, minUnused, replenishCount };
  }

  async function readConfig() {
    try {
      const [rows] = await pool.execute(
        { sql: 'SELECT config_value FROM app_config WHERE config_key = ? LIMIT 1', timeout: 3000 },
        [addressAutoReplenishConfigKey]
      );
      if (rows.length === 1 && rows[0].config_value) {
        return normalizeConfig(JSON.parse(rows[0].config_value));
      }
    } catch { /* Use defaults if not configured yet. */ }
    return { ...defaultAddressAutoReplenish };
  }

  async function readCounts() {
    const [rows] = await pool.execute({
      timeout: 3000,
      sql: `SELECT
              SUM(CASE WHEN COALESCE(is_bound, 0) = 0 THEN 1 ELSE 0 END) AS unusedCount,
              SUM(CASE WHEN COALESCE(is_bound, 0) = 1 THEN 1 ELSE 0 END) AS usedCount,
              COUNT(*) AS totalCount
            FROM tax_free_addresses
            WHERE region = 'US' AND is_active = 1`
    });
    const row = rows[0] || {};
    return {
      unusedCount: Number(row.unusedCount || 0),
      usedCount: Number(row.usedCount || 0),
      totalCount: Number(row.totalCount || 0)
    };
  }

  async function readStatus() {
    const [config, counts] = await Promise.all([readConfig(), readCounts()]);
    return {
      ...config,
      ...counts,
      lastReplenishedAt,
      lastAdded,
      lastCheckAt,
      pausedAfterClear: Date.now() < manualClearPauseUntil
    };
  }

  async function updateConfig(patch) {
    const current = await readConfig();
    const next = normalizeConfig({
      enabled: patch?.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
      minUnused: patch?.minUnused !== undefined ? Number(patch.minUnused) : current.minUnused,
      replenishCount: patch?.replenishCount !== undefined ? Number(patch.replenishCount) : current.replenishCount
    });
    await pool.execute(
      {
        sql: `INSERT INTO app_config (config_key, config_value) VALUES (?, ?)
              ON DUPLICATE KEY UPDATE config_value = VALUES(config_value)`,
        timeout: 3000
      },
      [addressAutoReplenishConfigKey, JSON.stringify(next)]
    );
    if (next.enabled) manualClearPauseUntil = 0;
    return readStatus();
  }

  function callNativeGenerate(count, token) {
    return new Promise((resolve, reject) => {
      const payload = Buffer.from(JSON.stringify({ count }));
      const req = httpRequest({
        hostname: native.hostname,
        port: native.port,
        method: 'POST',
        path: '/api/admin/addresses/generate-random-us',
        headers: {
          'content-type': 'application/json',
          'content-length': String(payload.length),
          authorization: 'Bearer ' + token
        }
      }, (res) => {
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => { bytes += chunk.length; if (bytes <= 65536) chunks.push(chunk); });
        res.once('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (res.statusCode >= 200 && res.statusCode < 300 && data?.success) resolve(data);
            else reject(new Error(data?.message || data?.error || '地址自动补充失败'));
          } catch {
            reject(new Error('地址自动补充返回无效'));
          }
        });
      });
      req.setTimeout(15_000, () => req.destroy(new Error('地址自动补充超时')));
      req.once('error', reject);
      req.end(payload);
    });
  }

  async function checkAndReplenish({ force = false, respectClearPause = false } = {}) {
    if (inflight) return inflight;
    inflight = (async () => {
      const config = await readConfig();
      const counts = await readCounts();
      const now = Date.now();
      lastCheckAt = now;
      if (!force && !config.enabled) {
        return { replenished: false, added: 0, reason: 'disabled', ...config, ...counts, lastReplenishedAt, lastAdded, lastCheckAt };
      }
      if (!force && respectClearPause && now < manualClearPauseUntil) {
        return { replenished: false, added: 0, reason: 'paused_after_clear', ...config, ...counts, lastReplenishedAt, lastAdded, lastCheckAt };
      }
      if (!force && counts.unusedCount >= config.minUnused) {
        return { replenished: false, added: 0, reason: 'sufficient', ...config, ...counts, lastReplenishedAt, lastAdded, lastCheckAt };
      }
      if (!force && lastReplenishedAt && now - lastReplenishedAt < 30_000) {
        return { replenished: false, added: 0, reason: 'cooldown', ...config, ...counts, lastReplenishedAt, lastAdded, lastCheckAt };
      }
      const token = await getNativeAdminToken({ admin: true, email: 'address-replenisher@local' });
      const generated = await callNativeGenerate(config.replenishCount, token);
      lastReplenishedAt = Date.now();
      lastAdded = Number(generated?.count || 0);
      const nextCounts = await readCounts();
      return { replenished: lastAdded > 0, added: lastAdded, reason: 'replenished', ...config, ...nextCounts, lastReplenishedAt, lastAdded, lastCheckAt };
    })().finally(() => { inflight = null; });
    return inflight;
  }

  return {
    readStatus,
    updateConfig,
    checkAndReplenish,
    markManualClear() {
      manualClearPauseUntil = Date.now() + 10 * 60_000;
    }
  };
}

/** Use the pinned module's own signing function; the native token never leaves the server. */
export function createNativeAdminTokenIssuer({ issueSignedToken, readPasswordVersion, secret }) {
  if (typeof issueSignedToken !== 'function' || typeof readPasswordVersion !== 'function' ||
      typeof secret !== 'string' || secret.trim().length < 32)
    throw new TypeError('原版管理接口需要已有的独立签名配置');
  return async (actor) => {
    if (!actor?.admin) throw new Error('没有充值管理权限');
    const version = await readPasswordVersion();
    if (!Number.isSafeInteger(version) || version < 1) throw new Error('无法核对原版管理版本');
    return issueSignedToken({ sub: 'admin', permissions: ['admin'], pv: version, email: actor.email },
      15_000, secret.trim()).token;
  };
}

/** Separate transport only. Never patches, imports or wraps the native payment implementation. */
export function createNativeRechargeAdapter({ nativeUrl, secret, getNativeAdminToken, stopCardUse, manualRoutes, paymentApprovals, redeemStock, addressReplenisher }) {
  const native = new URL(validateRuntimeOrigin(nativeUrl));
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32 || typeof getNativeAdminToken !== 'function')
    throw new TypeError('原版外围接入需要服务签名和原生鉴权');
  function principal(req) {
    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.cookie || req.headers.origin) return null;
    return verifyRechargeAssertion(secret, req.method, req.url, req.headers['x-id-recharge-assertion']);
  }
  async function handle(req, res) {
    const actor = principal(req);
    if (!actor) return reply(res, 401, '服务认证无效');
    const path = checkedPath(req.url);
    if (!path || !methods.has(req.method) || identityPaths.test(path)) return reply(res, 404, '接口不存在');
    if (path === approvalPath || path.startsWith(approvalPath + '/'))
      return handleApproval(req, res, actor, paymentApprovals);
    if (path.startsWith(manualRoutingPrefix)) return handleManualRouting(req, res, actor, manualRoutes);
    if (/^\/api\/admin\/gpt-api(?:\/|$)/.test(path)) return reply(res, 404, '接口不存在');
    const admin = path.startsWith('/api/admin/') || path === redeemStockPath;
    const external = path === '/api/external/cards/push';
    if (!admin && !external && !publicPaths.some((pattern) => pattern.test(path)))
      return reply(res, 404, '接口不存在');
    if (path.startsWith('/api/admin/cdks/returns') && actor.id !== 'order-reconciliation')
      return reply(res, 403, '归还接口仅供受管业务服务调用');
    if ((admin || external) && !actor.admin) return reply(res, 403, '没有充值管理权限');
    if (path === redeemStockPath) {
      if (req.method !== 'GET' || req.url !== redeemStockPath) return reply(res, 405, '仅支持读取套餐库存');
      if (!redeemStock) return reply(res, 503, '套餐库存暂时无法读取');
      try {
        const plans = await redeemStock();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ success: true, plans }));
      } catch { return reply(res, 503, '套餐库存暂时无法读取'); }
    }
    if (req.method === 'DELETE') {
      let decoded;
      try { decoded = decodeURIComponent(path); }
      catch { return reply(res, 404, '接口不存在'); }
      if (/^\/api\/admin\/billing(?:\/|$)/i.test(decoded))
        return reply(res, 403, '账单是历史付款依据，不能删除；可查询或导出核对');
    }
    if (sensitivePaths.test(path) && !actor.sensitive) return reply(res, 403, '没有敏感资料权限');
    if (path === cardStopPath) {
      if (actor.id !== 'order-reconciliation') return reply(res, 403, '仅供银行卡管理服务调用');
      if (req.method !== 'POST' || req.url !== cardStopPath) return reply(res, 405, '不支持此操作');
      if (!stopCardUse) return reply(res, 503, '卡池停用服务尚未启用');
      const command = await cardStopCommand(req);
      if (!command) return reply(res, 400, '请选择可核对的银行卡');
      const result = await stopCardUse(command);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ success: true, ...result }));
    }
    if (path === addressAutoReplenishPath) {
      if (!addressReplenisher) {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(JSON.stringify({ success: true, ...defaultAddressAutoReplenish, supported: false }));
        }
        return reply(res, 503, '地址自动补池服务尚未启用');
      }
      if (req.method === 'GET') {
        const status = await addressReplenisher.readStatus();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ success: true, supported: true, ...status }));
      }
      if (req.method === 'PUT') {
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
          return reply(res, 415, '请提交 JSON 配置');
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 4096) return reply(res, 413, '配置内容过大');
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return reply(res, 400, '配置格式不正确'); }
        const status = await addressReplenisher.updateConfig(body);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ success: true, supported: true, ...status }));
      }
      return reply(res, 405, '不支持此操作');
    }
    if (path === addressAutoReplenishCheckPath) {
      if (req.method !== 'POST') return reply(res, 405, '不支持此操作');
      if (!addressReplenisher) return reply(res, 503, '地址自动补池服务尚未启用');
      let force = false;
      if (/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size <= 4096) chunks.push(chunk);
        }
        try {
          const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
          force = body?.force === true;
        } catch { /* ignore */ }
      }
      const result = await addressReplenisher.checkAndReplenish({ force });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ success: true, ...result }));
    }
    if (req.method === 'DELETE' && path === '/api/admin/addresses/unbound') {
      addressReplenisher?.markManualClear?.();
    }
    if (path === '/api/admin/recharge-routing' && req.method === 'PUT' && !actor.sensitive)
      return reply(res, 403, '没有套餐地区配置权限');
    if (path === '/api/admin/session') {
      if (!['GET', 'HEAD'].includes(req.method)) return reply(res, 405, '不支持此操作');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ success: true, refreshed: false,
        token: null, expiresAt: null, issuedAt: null, permissions: ['admin'], email: actor.email }));
    }
    const headers = pick(req.headers, requestHeaders);
    if (actor.clientIp) headers['x-real-ip'] = actor.clientIp;
    if (admin) headers.authorization = 'Bearer ' + await getNativeAdminToken(actor);
    if (external && req.headers['x-api-key']) headers['x-api-key'] = req.headers['x-api-key'];
    // Keep the existing admin import entry on the managed, transactional write path.
    const nativePath = req.method === 'POST' && path === '/api/admin/proxies'
      ? '/api/admin/recharge-routing/proxies' : req.url;
    const upstream = httpRequest({ hostname: native.hostname, port: native.port, method: req.method,
      path: nativePath, headers }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400) {
        response.resume();
        return reply(res, 502, '原版服务返回无效跳转');
      }
      res.writeHead(response.statusCode, { ...pick(response.headers, responseHeaders),
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(180_000, () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) reply(res, 502, '充值服务暂不可用');
      else res.destroy();
    });
    // A transport disconnect does not cancel or resubmit a native recharge task.
    req.on('aborted', () => upstream.destroy());
    res.once('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  }
  function upgrade(req, socket, head) {
    const actor = principal(req);
    const reject = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    if (!actor?.admin || req.method !== 'GET' || req.url !== '/') return reject();
    const upstream = httpRequest({ hostname: native.hostname, port: native.port, method: 'GET', path: '/',
      headers: { ...pick(req.headers, ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']),
        connection: 'Upgrade', upgrade: 'websocket' } });
    let connected = false;
    upstream.once('upgrade', (response, remote, remoteHead) => {
      connected = true;
      if (!response.headers['sec-websocket-accept'] || socket.destroyed) { remote.destroy(); return reject(); }
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        response.headers['sec-websocket-accept'] + '\r\n\r\n');
      if (head.length) remote.write(head);
      if (remoteHead.length) socket.write(remoteHead);
      remote.on('error', () => socket.destroy());
      socket.on('error', () => remote.destroy());
      remote.once('close', () => socket.destroy());
      socket.once('close', () => remote.destroy());
      socket.pipe(remote).pipe(socket);
    });
    upstream.once('response', (response) => { response.resume(); reject(); });
    upstream.setTimeout(5000, () => upstream.destroy());
    upstream.once('error', reject);
    socket.once('close', () => { if (!connected) upstream.destroy(); });
    upstream.end();
  }
  return { handle: (req, res) => handle(req, res).catch(() => {
    if (!res.headersSent) reply(res, 503, '充值服务暂不可用');
    else res.destroy();
  }), upgrade };
}

export async function startNativeRechargeAdapter(options, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('外围接入端口无效');
  if (new URL(validateRuntimeOrigin(options.nativeUrl)).port === String(port))
    throw new TypeError('外围接入与原版服务必须使用不同端口');
  const adapter = createNativeRechargeAdapter(options);
  const server = createServer(adapter.handle);
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', adapter.upgrade);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  let closing;
  return {
    server,
    close() {
      closing ??= new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        // closeAllConnections deliberately excludes upgraded sockets.
        for (const socket of sockets) socket.destroy();
      });
      return closing;
    }
  };
}
