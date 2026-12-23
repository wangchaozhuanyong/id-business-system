import { request as httpRequest } from 'node:http';
import { isIP } from 'node:net';
import { Transform } from 'node:stream';
import { signRechargeAssertion } from '../assertion.mjs';
import { loadCodexdaichongAssets } from './assets.mjs';
import { probeCodexdaichongRuntime } from './runtime-health.mjs';
import { normalizeRechargeProxyInput } from './proxy-input.mjs';
import { isProxyType } from '../bitbrowser/proxy-types.mjs';
import {
  isPlanCardRejection, originalRechargeNeedsReview, originalRechargeStage, readsRechargePresentation,
  rechargeBrowserPresentation, rechargeTaskStepHistory, workspaceSuccessReceipt, workspaceTaskDiagnostics,
  RECHARGE_STAGE_LABELS
} from './progress-presentation.mjs';

export const CODEXDAICHONG_PREFIX = '/integrations/codexdaichong';
const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const readMethods = new Set(['GET', 'HEAD']);
const externalCardPush = '/api/external/cards/push';
const publicRoutes = [
  /^\/api\/public\/(payment-region|runtime|subscription\/check)$/,
  /^\/api\/(verify-cdk|run-process)$/,
  /^\/api\/cdk\/(query|query-batch|download)$/,
  /^\/api\/task-status\/[^/]+$/
];
const separateIdentity =
  /^\/api\/admin\/(?:login(?:\/|$)|2fa(?:\/|$)|security(?:\/|$)|secondary(?:\/|$)|verify-secondary$|change-(?:secondary-)?password$)/i;
const requestHeaders = ['accept', 'content-type', 'content-length', 'user-agent', 'range'];
const responseHeaders = [
  'content-type',
  'content-disposition',
  'content-length',
  'content-range',
  'accept-ranges',
  'retry-after'
];

function respond(res, status, message) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify({ ready: false, success: false, message }));
}

function recordRechargeResponse(status, body, report) {
  if (!report) return;
  let outcome;
  if (isPlanCardRejection(status, body) || (status === 503 && body?.success === false &&
      body.message === '银行卡池暂无可用卡片，请先在后台「银行卡池」导入银行卡后再试'))
    outcome = 'recharge_cards';
  if (status === 409 && body?.success === false && body.code === 'recharge_route_unavailable' && body.execution_started === false) {
    outcome = 'recharge_route';
    // 诊断：公开提示只有一句「线路暂不可用」，真实原因必须落日志才能排查。
    try {
      console.error('[RechargeRoute] ' + JSON.stringify({
        message: String(body.message || '').slice(0, 300),
        code: body.code,
        detail: body.detail || body.reason || null,
      }));
    } catch { /* ignore */ }
  }
  if (outcome) {
    try { report(outcome); } catch {}
  }
}

function observeRouteRejection(reply, report) {
  const chunks = [];
  let size = 0;
  reply.on('data', chunk => {
    size += chunk.length;
    if (size <= 4096) chunks.push(chunk);
  });
  reply.once('end', () => {
    if (size > 4096) return;
    try { recordRechargeResponse(reply.statusCode, JSON.parse(Buffer.concat(chunks)), report); } catch {}
  });
}

async function readPresentationJson(stream, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('充值回执超过处理上限');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

function browserTaskRow(value) {
  const row = value || {};
  const progress = Number(row.progress);
  return { id: row.id, jobKey: row.jobKey, time: row.time, createdAt: row.createdAt, displayTime: row.displayTime,
    updatedAt: row.updatedAt, status: row.status, progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0,
    cardLast4: /^\d{4}$/.test(row.cardLast4) ? row.cardLast4 : '' };
}

const taskFailureSummaries = [
  [/未找到.*升级按钮|没有.*升级按钮/i, '定价页未找到套餐升级按钮'],
  [/等待 Checkout 页面超时|未跳转到 Checkout/i, '等待结账页超时'],
  [/无法(?:创建|打开)(?:官方)?\s*Checkout|API 创建 Checkout 失败|无法获取支付链接/i, '未能打开官方结账页'],
  [/金额校验失败/, '付款金额校验失败'],
  [/Session.*(?:无效|过期|未生效|登录失败|响应异常)|缺少 AccessToken/i, 'Session 未通过验证'],
  [/代理.*(?:失败|超时|异常)|浏览器连接被代理.*关闭/i, '代理连接异常'],
  [/未满足资格|不具备.*资格|无法升级/, '账号未满足套餐升级条件'],
  [/0 元购|半价优惠|0 元试用/, '账号触发优惠套餐限制']
];

function browserTaskMessage(task) {
  const message = typeof task?.message === 'string' ? task.message : '';
  if (task?.status === 'running') return RECHARGE_STAGE_LABELS[originalRechargeStage(message)] ?? '正在处理';
  if (task?.status === 'success') return message.startsWith('开通成功，但自动续订取消状态未确认')
    ? '开通成功，自动续订状态待核对' : '开通成功';
  if (task?.status === 'manual' || (task?.status === 'failed' && originalRechargeNeedsReview(message))) {
    if (/(?:支付|付款|扣款)结果(?:待核实|未确认|无法确认|未知)/.test(message)) return '当时的付款结果未确认';
    return taskFailureSummaries.find(([pattern]) => pattern.test(message))?.[1] ?? '任务曾转人工核对';
  }
  if (task?.status === 'failed')
    return taskFailureSummaries.find(([pattern]) => pattern.test(message))?.[1] ?? '本次开通未完成';
  return task?.status === 'maintenance' ? '任务因维护结束' : undefined;
}

function browserTaskListRow(value) {
  const row = value || {};
  const code = typeof row.cdk === 'string' ? row.cdk.trim() : '';
  const cdk = code === '[checkout-debug]' ? '支付链接调试'
    : /^[A-Za-z0-9_-]{8,32}$/.test(code) ? '尾号 ' + code.slice(-4)
    : code ? '已记录' : undefined;
  return {
    ...browserTaskRow(row), cdk,
    token: typeof row.token === 'string' && row.token.trim() ? '已记录（隐藏）' : undefined,
    message: browserTaskMessage(row)
  };
}

const savedCardNumber = (number, last4) => typeof number === 'string' && /^\d{12,19}$/.test(number) &&
  typeof last4 === 'string' && /^\d{4}$/.test(last4) && number.endsWith(last4) ? number : '';

function browserAdminData(route, body, actor, readSessionCardNumbers) {
  if (route === '/api/admin/cards') {
    return { ...body, cards: Array.isArray(body.cards) ? body.cards.map(({ card_cvc, card_number, ...card }) => ({
      ...card, card_number: actor.sensitive ? savedCardNumber(card_number, card.last4) : ''
    })) : [] };
  }
  if (route === '/api/admin/sessions') {
    const rows = Array.isArray(body) ? body : Array.isArray(body.items) ? body.items : [];
    const jobKeys = new Set(rows.filter(row => row?.status === 'success' && typeof row.job_key === 'string')
      .map(row => row.job_key));
    let numbers;
    try {
      if (actor.sensitive && jobKeys.size) numbers = readSessionCardNumbers?.(jobKeys);
    } catch { /* Keep the Session list available when its order evidence cannot be read. */ }
    const items = rows.map(row => ({ ...row, cardNumber: row?.status === 'success'
      ? savedCardNumber(numbers?.get(row.job_key), row.card_last4) : '' }));
    return Array.isArray(body) ? items : { ...body, items };
  }
  if (route === '/api/admin/data') {
    const { telegram, hcaptcha, ...data } = body;
    const { phone_pool, ...settings } = data.config || {};
    return { ...data,
      config: { ...settings, phone_pool: actor.sensitive ? phone_pool || [] :
        phone_pool?.map(({ key, ...phone }) => phone) || [] },
      logs: Array.isArray(data.logs) ? data.logs.map(browserTaskRow) : [],
      manual_holds: Array.isArray(data.manual_holds) ? data.manual_holds.map(({ cdkCode, ...row }) => row) : [],
      ...(actor.sensitive && { telegram, hcaptcha })
    };
  }
  if (route === '/api/admin/task-logs')
    return { success: body.success, tasks: Array.isArray(body.tasks) ? body.tasks.map(browserTaskListRow) : [] };
  return { success: body.success,
    task: { ...browserTaskRow(body.task), message: browserTaskMessage(body.task) }, runtimeEntries: [] };
}

function browserAdminProjection(method, path) {
  if (method !== 'GET') return false;
  const route = path.toLowerCase().replace(/\/+$/, '');
  return route === '/api/admin/cards' || route === '/api/admin/sessions' || route === '/api/admin/data' || route === '/api/admin/task-logs' ||
    route.startsWith('/api/admin/task-logs/') ? route : false;
}

async function writeRechargePresentation(reply, res, path, report, readWorkspaceTask, onActivation) {
  let body;
  try {
    body = await readPresentationJson(reply, 128 * 1024);
  } catch {
    if (!res.destroyed) respond(res, 502, '暂时无法确认充值回执，请用原兑换码查询。');
    return;
  }
  if (path === '/api/run-process') recordRechargeResponse(reply.statusCode, body, report);
  if (res.destroyed) return;
  const projected = rechargeBrowserPresentation(path, reply.statusCode, body);
  if (path === '/api/run-process' && projected?.success && projected.jobKey && onActivation) {
    try { onActivation(projected.jobKey); } catch {}
  }
  if (readWorkspaceTask && projected.success && projected.data) {
    projected.data.stepsAvailable = false;
    try {
      Object.assign(projected.data, await readWorkspaceTask(projected.data));
    } catch {
      // The operator can still see the original status when the event history cannot be read.
    }
  }
  if (res.destroyed) return;
  res.writeHead(reply.statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...filterHeaders(reply.headers, ['retry-after'])
  });
  res.end(JSON.stringify(projected));
}

function classify(path) {
  if (!path.startsWith('/api/')) return 'asset';
  if (/^\/api\/admin\/gpt-api(?:\/|$)/i.test(path)) return 'blocked';
  if (separateIdentity.test(path.replace(/\/+$/, ''))) return 'blocked';
  if (path.startsWith('/api/admin/') || path === '/api/workspace/stock') return 'admin';
  if (path === externalCardPush) return 'external-card-push';
  if (publicRoutes.some((pattern) => pattern.test(path))) return 'public';
  return 'blocked';
}

function parsePath(url = '') {
  const raw = url.slice(CODEXDAICHONG_PREFIX.length);
  const pathname = raw.split('?', 1)[0];
  // Express decodes individual parameters. Reject separators and dot segments before policy matching.
  if (
    !pathname.startsWith('/') ||
    /%(?:00|25|2e|2f|5c)/i.test(pathname) ||
    pathname.includes('//') ||
    pathname.includes('\\') ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(pathname)
  )
    return null;
  return { raw, pathname };
}

function safePrincipal(principal) {
  if (
    !principal ||
    typeof principal.id !== 'string' ||
    principal.id.length < 1 ||
    principal.id.length > 128 ||
    typeof principal.email !== 'string' ||
    principal.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+$/.test(principal.email)
  )
    return null;
  if (!principal.id.trim()) return null;
  return {
    id: principal.id,
    email: principal.email,
    admin: principal.admin === true,
    sensitive: principal.admin === true && principal.sensitive === true
  };
}

function filterHeaders(source, names) {
  return Object.fromEntries(
    names.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]]))
  );
}

function clientAddress(req) {
  const peer = req.socket.remoteAddress;
  // The formal gateway connects over loopback and appends the real peer to XFF.
  // Ignore forwarded claims from external peers and take only the final hop.
  if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) {
    const forwarded = req.headers['x-forwarded-for'];
    const address = typeof forwarded === 'string' ? forwarded.split(',').at(-1).trim() : '';
    if (isIP(address)) return address;
  }
  return isIP(peer ?? '') ? peer : undefined;
}

/**
 * The independent host supplies the verified session and permission mapping.
 * This factory does not authenticate users, start the upstream, or open a database.
 */
export function createCodexdaichongGateway({
  upstreamUrl,
  secret,
  getUnifiedPrincipal,
  getExternalCardPrincipal,
  publicOrigin,
  legacyNotificationLocked,
  onRechargeOutcome,
  onWorkspaceActivation,
  beforeCardDelete,
  beforeCardWrite,
  readSessionCardNumbers,
  readWorkspaceOrderReceipt,
  onCardPlanChange,
  assets = loadCodexdaichongAssets
}) {
  const upstream = new URL(upstreamUrl);
  const origin = new URL(publicOrigin);
  if (
    upstream.protocol !== 'http:' ||
    upstream.hostname !== '127.0.0.1' ||
    !upstream.port ||
    upstream.pathname !== '/' ||
    upstream.search ||
    upstream.hash ||
    upstream.username ||
    upstream.password ||
    !['https:', 'http:'].includes(origin.protocol) ||
    typeof secret !== 'string' ||
    Buffer.byteLength(secret) < 32 ||
    typeof getUnifiedPrincipal !== 'function'
  )
    throw new TypeError('充值模块需要独立回环服务、桥接密钥和统一会话验证');

  let assetsPromise;
  const target = (req, method, path, actor, extraHeaders = {}) => {
    const clientIp = clientAddress(req);
    return {
      hostname: upstream.hostname,
      port: upstream.port,
      method,
      path,
      headers: {
        ...filterHeaders(req.headers, requestHeaders),
        ...extraHeaders,
        ...(isIP(clientIp) ? { 'x-real-ip': clientIp } : {}),
        'x-id-recharge-assertion': signRechargeAssertion(secret, method, path,
          clientIp ? { ...actor, clientIp } : actor)
      }
    };
  };

  async function readWorkspaceTask(task, actor) {
    const path = '/api/admin/task-logs/' + encodeURIComponent(task.jobKey);
    let body;
    try {
      const reply = await fetch(new URL(path, upstream), {
        redirect: 'error', signal: AbortSignal.timeout(2500),
        headers: {
          accept: 'application/json',
          'x-id-recharge-assertion': signRechargeAssertion(secret, 'GET', path, actor)
        }
      });
      if (reply.ok && reply.body) body = await readPresentationJson(reply.body, 4 * 1024 * 1024);
      else await reply.body?.cancel();
    } catch { /* Order evidence can still be available if original runtime logs have expired. */ }
    const history = rechargeTaskStepHistory(body, task);
    const view = history ? { ...history, stepsAvailable: true } : { stepsAvailable: false };
    if (task.status === 'success') {
      let savedOrder;
      try { savedOrder = readWorkspaceOrderReceipt?.(task.jobKey); }
      catch { /* The original terminal task remains authoritative if order sync is unavailable. */ }
      const receipt = workspaceSuccessReceipt(task, body, history, savedOrder);
      if (Object.keys(receipt).length) view.receipt = receipt;
    } else if (task.isTerminal) {
      const diagnostics = workspaceTaskDiagnostics(task, body);
      if (diagnostics) {
        view.diagnostics = diagnostics;
        // If the task failed before any payment submission and CDK was already rolled back,
        // let the authenticated workspace show a clear retryable failure instead of a false manual hold.
        if (diagnostics.beforePayment === true) view.manualReview = false;
      }
    }
    return view;
  }

  function canMutate(req) {
    return req.headers.origin === origin.origin && req.headers['sec-fetch-site'] !== 'cross-site';
  }

  async function upstreamJson(method, path, actor, body) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      accept: 'application/json',
      'x-id-recharge-assertion': signRechargeAssertion(secret, method, path, actor),
      ...(payload !== undefined ? { 'content-type': 'application/json' } : {})
    };
    const reply = await fetch(new URL(path, upstream), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers,
      ...(payload !== undefined ? { body: payload } : {})
    });
    const data = reply.body ? await readPresentationJson(reply.body, 4 * 1024 * 1024).catch(() => null) : null;
    return { status: reply.status, ok: reply.ok, data };
  }

  function triggerAddressReplenishAsync(actor) {
    if (!actor?.admin) return;
    const path = '/api/admin/addresses/auto-replenish/check';
    void fetch(new URL(path, upstream), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-id-recharge-assertion': signRechargeAssertion(secret, 'POST', path, actor)
      },
      body: '{}'
    }).then(r => r.body?.cancel()).catch(() => {});
  }

  async function handleCardBatchDelete(req, res, actor) {
    if (!actor.sensitive) return respond(res, 403, '没有敏感资料权限');
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      return respond(res, 415, '请使用 JSON 提交资料');
    let body;
    try { body = await readPresentationJson(req, 256 * 1024); }
    catch { return respond(res, 400, '批量删除参数无效'); }
    const rawIds = Array.isArray(body?.ids) ? body.ids : [];
    const ids = [...new Set(rawIds.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (!ids.length) return respond(res, 400, '请选择至少一张要删除的银行卡');
    if (ids.length > 500) return respond(res, 400, '单次最多批量删除 500 张银行卡');
    let deleted = 0;
    let missing = 0;
    const failed = [];
    for (const id of ids) {
      if (beforeCardDelete) {
        try { await beforeCardDelete('recharge:' + id, actor); }
        catch {
          failed.push({ id, error: '历史订单银行卡资料尚未留存，未删除' });
          continue;
        }
      }
      try {
        const reply = await upstreamJson('DELETE', '/api/admin/cards/' + id, actor);
        if (reply.ok) deleted++;
        else if (reply.status === 404) missing++;
        else failed.push({ id, error: reply.data?.error || reply.data?.message || '删除失败' });
      } catch {
        failed.push({ id, error: '删除请求超时或连接异常' });
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ success: true, total: ids.length, deleted, missing, failed }));
  }

  async function handleAddressBatchDelete(req, res, actor) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      return respond(res, 415, '请使用 JSON 提交资料');
    let body;
    try { body = await readPresentationJson(req, 256 * 1024); }
    catch { return respond(res, 400, '批量删除参数无效'); }
    const region = String(body?.region || 'US').toUpperCase();
    if (!/^[A-Z]{2}$/.test(region)) return respond(res, 400, '地区参数无效');
    const scope = typeof body?.scope === 'string' ? body.scope : '';
    if (scope === 'unbound') {
      const reply = await upstreamJson('DELETE', '/api/admin/addresses/unbound?region=' + encodeURIComponent(region), actor);
      if (!reply.ok || !reply.data?.success)
        return respond(res, reply.status || 502, reply.data?.error || reply.data?.message || '清空未使用地址失败');
      const deleted = Number(reply.data.count || 0);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ success: true, scope, total: deleted, deleted, missing: 0, failed: [] }));
    }
    let ids = [];
    if (scope === 'bound' || scope === 'all') {
      const listed = await upstreamJson('GET', '/api/admin/addresses?region=' + encodeURIComponent(region), actor);
      if (!listed.ok || !Array.isArray(listed.data?.addresses))
        return respond(res, 502, '无法读取地址池列表，未执行删除');
      ids = listed.data.addresses
        .filter(row => scope === 'all' || Number(row.is_bound) === 1)
        .map(row => Number(row.id))
        .filter(id => Number.isSafeInteger(id) && id > 0);
      if (!ids.length) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ success: true, scope, total: 0, deleted: 0, missing: 0, failed: [] }));
      }
    } else {
      const rawIds = Array.isArray(body?.ids) ? body.ids : [];
      ids = [...new Set(rawIds.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
      if (!ids.length) return respond(res, 400, '请选择至少一条要删除的地址');
      if (ids.length > 500) return respond(res, 400, '单次最多批量删除 500 条地址');
    }
    let deleted = 0;
    let missing = 0;
    const failed = [];
    const concurrency = 6;
    for (let i = 0; i < ids.length; i += concurrency) {
      const slice = ids.slice(i, i + concurrency);
      await Promise.all(slice.map(async (id) => {
        try {
          const reply = await upstreamJson('DELETE', '/api/admin/addresses/' + id, actor);
          if (reply.ok) deleted++;
          else if (reply.status === 404) missing++;
          else failed.push({ id, error: reply.data?.error || reply.data?.message || '删除失败' });
        } catch {
          failed.push({ id, error: '删除请求异常' });
        }
      }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ success: true, scope: scope || 'selected', total: ids.length, deleted, missing, failed }));
  }

  async function handle(req, res) {
    const path = parsePath(req.url);
    if (!path || !allowedMethods.has(req.method)) return respond(res, 404, '页面不存在');
    const scope = classify(path.pathname);
    if (scope === 'blocked') return respond(res, 404, '页面不存在');
    const external = scope === 'external-card-push';
    if (external && (typeof getExternalCardPrincipal !== 'function' || req.method !== 'POST')) {
      return respond(res, 404, '页面不存在');
    }
    // Machine access requires the host service identity and the original upstream API key.
    if (external && (req.headers.origin || req.headers.cookie)) {
      return respond(res, 403, '此入口用于服务间调用');
    }
    const resolvePrincipal = external ? getExternalCardPrincipal : getUnifiedPrincipal;
    const actor = safePrincipal(await resolvePrincipal(req));
    if (!actor) return respond(res, 401, '请通过统一账号登录');
    if ((scope === 'admin' || external || path.pathname === '/admin') && !actor.admin) {
      return respond(res, 403, '当前账号没有充值管理权限');
    }
    if (!external && !readMethods.has(req.method) && !canMutate(req))
      return respond(res, 403, '请求来源未通过校验');
    if (req.method === 'DELETE') {
      let decoded;
      try { decoded = decodeURIComponent(path.pathname); }
      catch { return respond(res, 404, '页面不存在'); }
      if (/^\/api\/admin\/billing(?:\/|$)/i.test(decoded))
        return respond(res, 403, '账单是历史付款依据，不能删除；可查询或导出核对');
    }
    if (/^\/api\/admin\/cards\/stop-use\/?$/i.test(path.pathname))
      return respond(res, 404, '页面不存在');
    if (req.method === 'POST' && /^\/api\/admin\/cards\/batch-delete\/?$/i.test(path.pathname))
      return handleCardBatchDelete(req, res, actor);
    if (req.method === 'POST' && /^\/api\/admin\/addresses\/batch-delete\/?$/i.test(path.pathname))
      return handleAddressBatchDelete(req, res, actor);
    const deletedCard = req.method === 'DELETE' && /^\/api\/admin\/cards\/([^/]+)\/?$/i.exec(path.pathname);
    if (deletedCard && beforeCardDelete) {
      let id;
      try { id = decodeURIComponent(deletedCard[1]); }
      catch { return respond(res, 400, '银行卡编号无效'); }
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
        return respond(res, 400, '银行卡编号无效');
      try { await beforeCardDelete('recharge:' + id, actor); }
      catch { return respond(res, 409, '历史订单银行卡资料尚未留存，未删除银行卡，请核对后重试'); }
    }
    if (legacyNotificationLocked && /^\/api\/admin\/telegram(?:\/test)?\/?$/i.test(path.pathname)) {
      try {
        if (legacyNotificationLocked()) return respond(res, 409, '代充业务通知已进入统一接管，请在系统设置查看');
      } catch { return respond(res, 503, '暂时无法确认通知配置状态'); }
    }
    if (path.pathname === '/status' && readMethods.has(req.method)) {
      const result = await probeCodexdaichongRuntime({
        upstreamUrl: upstream.origin,
        secret,
        actor,
        clientIp: clientAddress(req)
      });
      if (!result.ready) {
        console.warn('[codexdaichong-gateway] /status unavailable:', result.reason || 'unknown');
        return respond(res, 503, 'ChatGPT 充值服务未就绪');
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      return res.end(
        req.method === 'HEAD' ? undefined : JSON.stringify({ ready: true, admin: actor.admin })
      );
    }
    if (scope === 'asset') {
      if (!readMethods.has(req.method)) return respond(res, 404, '页面不存在');
      assetsPromise ??= Promise.resolve()
        .then(assets)
        .catch((error) => {
          assetsPromise = undefined;
          throw error;
        });
      const asset = (await assetsPromise).get(path.pathname);
      if (!asset) return respond(res, 404, '页面不存在');
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'no-referrer',
        ...(asset.csp ? { 'Content-Security-Policy': asset.csp } : {})
      });
      res.end(req.method === 'HEAD' ? undefined : asset.body);
      return;
    }
    const extraHeaders = external ? filterHeaders(req.headers, ['x-api-key']) : {};
    let bufferedBody;
    if (beforeCardWrite && req.method === 'POST') {
      const restore = /^\/api\/admin\/orbitcard\/cards\/([^/]+)\/restore\/?$/i.exec(path.pathname);
      const kind = external || /^\/api\/admin\/cards\/import\/?$/i.test(path.pathname) ? 'import'
        : /^\/api\/admin\/config\/?$/i.test(path.pathname) ? 'config' : '';
      if (restore || kind) {
        let data, id;
        try {
          if (restore) {
            const cardId = Number(decodeURIComponent(restore[1]));
            if (!Number.isSafeInteger(cardId) || cardId <= 0) return respond(res, 400, '银行卡编号无效');
            id = 'orbitcard:' + cardId;
          }
          else {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
              return respond(res, 415, '请使用 JSON 提交资料');
            data = await readPresentationJson(req, 15 * 1024 * 1024);
          }
        } catch { return respond(res, 400, '无法读取银行卡池操作'); }
        try { await beforeCardWrite({ id, kind, data }); }
        catch (error) {
          return error.status === 409 ? respond(res, 409, error.message) : respond(res, 503, '暂时无法核对银行卡冻结状态');
        }
        if (kind) {
          bufferedBody = Buffer.from(JSON.stringify(data));
          extraHeaders['content-length'] = String(bufferedBody.length);
        }
      }
    }
    if (req.method === 'POST' && path.pathname === '/api/admin/proxies') {
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
        return respond(res, 415, '请使用 JSON 提交代理资料');
      const chunks = [];
      let length = 0;
      try {
        for await (const chunk of req) {
          length += chunk.length;
          if (length <= 15 * 1024 * 1024) chunks.push(chunk);
        }
        if (length > 15 * 1024 * 1024) return respond(res, 413, '单次代理资料过大，请分批导入');
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return respond(res, 400, '代理资料格式不正确'); }
        if (!data || typeof data !== 'object' || Array.isArray(data))
          return respond(res, 400, '代理资料格式不正确');
        if (typeof data.countryCode !== 'string' || !data.countryCode)
          return respond(res, 400, '请选择代理国家');
        if (data.proxyType !== undefined && !isProxyType(data.proxyType))
          return respond(res, 400, '请选择代理类型');
        let batch;
        try { batch = normalizeRechargeProxyInput(data.proxies ?? data.proxy_url ?? data.proxy ?? ''); }
        catch (error) { return respond(res, 400, error.message); }
        bufferedBody = Buffer.from(JSON.stringify({ proxies: batch.proxies, countryCode: data.countryCode, proxyType: data.proxyType }));
        extraHeaders['content-type'] = 'application/json';
        extraHeaders['content-length'] = String(bufferedBody.length);
      } catch { return respond(res, 400, '代理资料读取失败，请重试'); }
    }
    const upstreamRequest = httpRequest(
      target(req, req.method, path.raw, actor, extraHeaders),
      (reply) => {
        if (reply.statusCode >= 300 && reply.statusCode < 400) {
          reply.resume();
          respond(res, 502, '充值服务返回了无效跳转');
          return;
        }
        const projectedAdmin = reply.statusCode === 200 && browserAdminProjection(req.method, path.pathname);
        if (projectedAdmin) {
          void readPresentationJson(reply, 8 * 1024 * 1024).then(body => {
            if (res.destroyed) return;
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(browserAdminData(projectedAdmin, body, actor, readSessionCardNumbers)));
          }).catch(() => { if (!res.destroyed) respond(res, 502, '暂时无法读取代充资料'); });
          return;
        }
        if (readsRechargePresentation(req.method, path.pathname, reply.statusCode, reply.headers['content-type'])) {
          const readTask = req.method === 'GET' && actor.admin && req.headers['sec-fetch-site'] !== 'cross-site' &&
            path.raw === path.pathname + '?view=steps' ? task => readWorkspaceTask(task, actor) : undefined;
          const onActivation = req.method === 'POST' && path.pathname === '/api/run-process'
            ? jobKey => {
                if (actor.id && onWorkspaceActivation) onWorkspaceActivation({ jobKey, actor });
                triggerAddressReplenishAsync(actor);
              }
            : undefined;
          void writeRechargePresentation(reply, res, path.pathname, onRechargeOutcome, readTask, onActivation).catch(() => {
            if (res.destroyed) return;
            if (res.headersSent) res.destroy();
            else respond(res, 502, '暂时无法确认充值回执，请用原兑换码查询。');
          });
          return;
        }
        res.writeHead(reply.statusCode, {
          ...filterHeaders(reply.headers, responseHeaders),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        if (onRechargeOutcome && req.method === 'POST' && path.pathname === '/api/run-process' && reply.statusCode === 409)
          observeRouteRejection(reply, onRechargeOutcome);
        if (onCardPlanChange && actor.sensitive && reply.statusCode === 200 &&
            ((req.method === 'PUT' && path.pathname === '/api/admin/cards/plan-policy') ||
             (req.method === 'POST' && path.pathname === '/api/admin/cards/import'))) {
          const value = reply.headers['x-id-recharge-card-plan-version'];
          if (typeof value === 'string' && /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value))) {
            try { onCardPlanChange(Number(value)); } catch { /* The native write is already committed. */ }
          }
        }
        reply.on('error', () => res.destroy());
        reply.pipe(res);
      }
    );
    upstreamRequest.setTimeout(180_000, () => upstreamRequest.destroy());
    upstreamRequest.on('error', () => {
      if (!res.headersSent) respond(res, 502, '无法连接 ChatGPT 充值服务');
      else res.destroy();
    });
    res.once('close', () => {
      if (!res.writableFinished) upstreamRequest.destroy();
    });
    if (bufferedBody) upstreamRequest.end(bufferedBody);
    else req.pipe(upstreamRequest);
  }

  async function upgrade(req, socket, head) {
    const reject = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    if (parsePath(req.url)?.raw !== '/socket' || !canMutate(req)) return reject();
    const actor = safePrincipal(await getUnifiedPrincipal(req));
    if (!actor || socket.destroyed) return reject();
    const proxy = httpRequest(
      target(req, 'GET', '/', actor, {
        ...filterHeaders(req.headers, [
          'sec-websocket-key',
          'sec-websocket-version',
          'sec-websocket-protocol'
        ]),
        upgrade: 'websocket',
        connection: 'Upgrade'
      })
    );
    let upgraded = false;
    proxy.once('upgrade', (res, engineSocket, engineHead) => {
      upgraded = true;
      const accept = res.headers['sec-websocket-accept'];
      if (!accept || socket.destroyed) {
        engineSocket.destroy();
        return reject();
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Accept: ' +
          accept +
          '\r\n\r\n'
      );
      async function sessionIsCurrent() {
        try {
          const current = safePrincipal(await getUnifiedPrincipal(req));
          return (
            current?.id === actor.id &&
            current.admin === actor.admin &&
            current.sensitive === actor.sensitive
          );
        } catch {
          return false;
        }
      }
      // Revalidate before forwarding task traffic, even between idle checks.
      function guardedPipe(source, destination, initial) {
        const guard = new Transform({
          transform(chunk, _encoding, done) {
            sessionIsCurrent().then((valid) => {
              if (valid && !source.destroyed && !destination.destroyed) return done(null, chunk);
              source.destroy();
              destination.destroy();
              done();
            });
          }
        });
        source.once('close', () => guard.destroy());
        destination.once('close', () => guard.destroy());
        if (initial.length) guard.write(initial);
        source.pipe(guard).pipe(destination);
      }
      socket.on('error', () => engineSocket.destroy());
      engineSocket.on('error', () => socket.destroy());
      socket.once('close', () => engineSocket.destroy());
      engineSocket.once('close', () => socket.destroy());
      let checkingSession = false;
      const sessionCheck = setInterval(async () => {
        if (checkingSession || socket.destroyed) return;
        checkingSession = true;
        if (!(await sessionIsCurrent())) socket.destroy();
        checkingSession = false;
      }, 15_000);
      sessionCheck.unref();
      socket.once('close', () => clearInterval(sessionCheck));
      guardedPipe(socket, engineSocket, head);
      guardedPipe(engineSocket, socket, engineHead);
    });
    proxy.once('response', (res) => {
      res.resume();
      reject();
    });
    proxy.setTimeout(5000, () => proxy.destroy());
    proxy.once('error', reject);
    socket.once('close', () => {
      if (!upgraded) proxy.destroy();
    });
    proxy.end();
  }

  return {
    handle: (req, res) =>
      handle(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else respond(res, 503, 'ChatGPT 充值模块暂不可用');
      }),
    upgrade: (req, socket, head) => upgrade(req, socket, head).catch(() => socket.destroy())
  };
}
