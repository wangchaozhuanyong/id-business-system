import { isIP } from 'node:net';
import { signRechargeAssertion } from '../modules/recharge/assertion.mjs';
import {
  rechargeManualReviewReason, storefrontRechargeCode, storefrontRechargePlan
} from '../modules/recharge/vendure/admission.mjs';

const service = Object.freeze({
  id: 'order-reconciliation', email: 'order-reconciliation@localhost', admin: true, sensitive: true
});
const readPaths = /^\/api\/(?:workspace\/stock|admin\/(?:cards|cdks(?:\/returns\/stock)?|billing|sessions|orbitcard\/usage|task-logs(?:\/[a-zA-Z0-9_-]+)?|addresses\/auto-replenish|proxies|recharge-routing|activation-manual-holds|payment-approvals\/mode))$/;
const maximumResponseBytes = 4 * 1024 * 1024;

async function readBoundedJson(response) {
  if (Number(response.headers.get('content-length')) > maximumResponseBytes) {
    await response.body?.cancel();
    throw new Error('代充资料响应超过处理上限');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maximumResponseBytes) throw new Error('代充资料响应超过处理上限');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function createOrderRechargeClient(config, fetchImpl = fetch) {
  const upstream = config && new URL(config.upstreamUrl);
  async function request(method, path, body, actor = service, monitoring = false, maintenance = false) {
    if (!upstream || upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' ||
        upstream.pathname !== '/' || upstream.username || upstream.password || !upstream.port ||
        typeof config.secret !== 'string' || Buffer.byteLength(config.secret) < 32)
      throw new Error('代充资料接口未配置');
    const target = new URL(path, upstream);
    const orbitRead = target.pathname !== '/api/admin/orbitcard/usage' ||
      [...target.searchParams.keys()].every((name) => ['page_size', 'keyword', 'recharge_status'].includes(name));
    const monitoringPath = monitoring && (method === 'GET' && ['/api/admin/data', '/api/admin/payment-approvals'].includes(path) ||
      method === 'POST' && path === '/api/admin/telegram');
    const storefrontVerify = actor.id === 'vendure-admission' && method === 'POST' && path === '/api/verify-cdk';
    const storefrontLookup = actor.id === 'vendure-admission' && method === 'GET' && target.pathname === '/api/cdk/query' &&
      target.searchParams.size === 1 && storefrontRechargeCode(target.searchParams.get('cdk'));
    const maintenanceWrite = maintenance && (
      method === 'POST' && path === '/api/admin/cards/import' ||
      method === 'PUT' && path === '/api/admin/cards/plan-policy' ||
      method === 'POST' && path === '/api/admin/recharge-routing/proxies' ||
      method === 'POST' && path === '/api/admin/cdks/generate' ||
      method === 'POST' && /^\/api\/admin\/activation-manual-holds\/[1-9]\d*\/resolve$/.test(path)
    );
    if (target.origin !== upstream.origin || target.hash ||
        !(method === 'GET' && readPaths.test(target.pathname) && orbitRead ||
          method === 'POST' && /^\/api\/admin\/cdks\/returns\/(check|commit|receipt)$/.test(path) ||
          method === 'POST' && path === '/api/admin/cards/stop-use' ||
          monitoringPath || storefrontVerify || storefrontLookup || maintenanceWrite))
      throw new Error('不支持此代充资料操作');
    const response = await fetchImpl(target, {
      method, redirect: 'error', signal: AbortSignal.timeout(6000),
      headers: {
        'x-id-recharge-assertion': signRechargeAssertion(config.secret, method, path, actor),
        ...(body && { 'content-type': 'application/json' })
      },
      ...(body && { body: JSON.stringify(body) })
    });
    if (!response.ok && !(storefrontVerify && [403, 409].includes(response.status)) &&
        !(storefrontLookup && response.status === 404))
      throw Object.assign(new Error('代充资料暂时无法读取'), { upstreamStatus: response.status });
    const result = await readBoundedJson(response);
    if (!result || (!storefrontVerify && !storefrontLookup && result.success === false))
      throw new Error('代充资料操作未确认');
    return result;
  }
  return Object.freeze({
    get: (path) => request('GET', path),
    writeCardMaintenance(method, path, body, actor) {
      if (!['finance', 'super'].includes(actor.role) || path === '/api/admin/recharge-routing/proxies')
        throw new Error('当前账号无权维护银行卡');
      return request(method, path, body, { id: actor.id, email: actor.email, admin: true, sensitive: true }, false, true);
    },
    addBusinessProxy(body, actor) {
      if (actor.role !== 'supervisor') throw new Error('当前账号无权登记业务 IP');
      return request('POST', '/api/admin/recharge-routing/proxies', body,
        { id: actor.id, email: actor.email, admin: true, sensitive: false }, false, true);
    },
    ...(upstream && { async stopCardUse(refs, number) {
      const result = await request('POST', '/api/admin/cards/stop-use', { refs, number });
      if (!['pending', 'stopped', 'not_used'].includes(result.state) || !Array.isArray(result.refs) ||
          result.refs.some(id => typeof id !== 'string' || !/^(recharge|orbitcard):[1-9]\d{0,19}$/.test(id)))
        throw new Error('卡池停用未确认');
      return { state: result.state, refs: result.refs };
    } }),
    pendingPaymentApprovals: () => request('GET', '/api/admin/payment-approvals', undefined, service, true),
    readPaymentApprovalMode(actor) {
      if (actor?.role !== 'super') throw new Error('仅超级管理员可读取付款确认模式');
      return request('GET', '/api/admin/payment-approvals/mode', undefined,
        { id: actor.id || 'super-operator', email: actor.email || 'super@localhost', admin: true, sensitive: true });
    },
    readWorkspaceStock: () => request('GET', '/api/workspace/stock'),
    readAddressReplenishStatus: () => request('GET', '/api/admin/addresses/auto-replenish'),
    readProxies: () => request('GET', '/api/admin/proxies'),
    readRouting: () => request('GET', '/api/admin/recharge-routing'),
    listManualHolds: (limit = 200) => {
      const bounded = Math.min(500, Math.max(1, Number(limit) || 200));
      return request('GET', `/api/admin/activation-manual-holds?limit=${bounded}`);
    },
    generateDirectCode(planType, actor) {
      if (!['admin', 'super'].includes(actor?.role)) throw new Error('当前账号无权直充发码');
      const canonical = storefrontRechargePlan(planType);
      if (!canonical) throw new Error('请选择有效的充值套餐');
      return request('POST', '/api/admin/cdks/generate', { count: 1, plan_type: canonical },
        { id: actor.id || 'admin-operator', email: actor.email || 'admin@localhost', admin: true, sensitive: true }, false, true);
    },
    resolveManualHold(id, actor) {
      if (actor?.role !== 'super') throw new Error('仅超级管理员可解除历史人工挂起');
      const numeric = Number(id);
      if (!Number.isSafeInteger(numeric) || numeric <= 0) throw new Error('人工挂起记录编号无效');
      return request('POST', `/api/admin/activation-manual-holds/${numeric}/resolve`, {},
        { id: actor.id || 'super-operator', email: actor.email || 'super@localhost', admin: true, sensitive: true }, false, true);
    },
    readLegacyNotificationSettings: () => request('GET', '/api/admin/data', undefined, service, true),
    async disableLegacyBusinessNotifications({ adminChat, groupChat, notifyAdmin, notifyGroup }) {
      await request('POST', '/api/admin/telegram', {
        admin_chat_id: adminChat, group_chat_id: groupChat, notify_admin: notifyAdmin, notify_group: notifyGroup,
        on_success: false, on_failure: false, on_card_pool_empty: false
      }, service, true);
    },
    async listCodes() {
      const result = await request('GET', '/api/admin/cdks');
      if (!Array.isArray(result)) throw new Error('代充码列表格式不正确');
      return result;
    },
    async listCodeStock() {
      const result = await request('GET', '/api/admin/cdks/returns/stock');
      if (!Array.isArray(result.items)) throw new Error('代充库存格式不正确');
      return result.items;
    },
    async verifyStorefrontCode(code, clientIp) {
      const normalized = storefrontRechargeCode(code);
      if (!normalized || (clientIp !== undefined && !isIP(clientIp)))
        throw new Error('商城验码资料无效');
      const actor = {
        id: 'vendure-admission', email: 'vendure-admission@localhost', admin: false, sensitive: false,
        ...(clientIp && { clientIp })
      };
      const value = await request('POST', '/api/verify-cdk', { cdk: normalized }, actor);
      if (value.success === true) {
        const plan = storefrontRechargePlan(value.data?.plan_type);
        if (value.data?.type !== '自助' || !plan) return null;
        return { plan, status: value.data.status === 'processing' ? 'reserved' : 'available' };
      }

      if (value.message === '无效 CDK') return null;
      const manualReview = value.code === rechargeManualReviewReason;
      let status;
      if (value.message === '该 CDK 已使用') status = 'used';
      else if (manualReview || (typeof value.message === 'string' && value.message.includes('冷静'))) status = 'reserved';
      else throw new Error('原版验码结果暂不可确认');

      // The original verify response omits the plan for unavailable codes.
      const path = '/api/cdk/query?' + new URLSearchParams({ cdk: normalized });
      const details = await request('GET', path, undefined, actor);
      const plan = storefrontRechargePlan(details.data?.planType);
      if (details.success !== true || details.data?.type !== '自助' || !plan) return null;
      return { plan, status, ...(manualReview && { reason: rechargeManualReviewReason }) };
    },
    async checkReturns(items) {
      const result = await request('POST', '/api/admin/cdks/returns/check', { items });
      if (!Array.isArray(result.items)) throw new Error('归还核对资料无效');
      return result.items;
    },
    async commitReturn(item) { return (await request('POST', '/api/admin/cdks/returns/commit', item)).receipt; },
    async returnReceipt(item) { return (await request('POST', '/api/admin/cdks/returns/receipt', item)).receipt; }
  });
}

export async function readPoolCards(client, { includeNumbers = false } = {}) {
  const { cards } = await client.get('/api/admin/cards');
  if (!Array.isArray(cards)) throw new Error('代充卡池格式不正确');
  return cards.filter((row) => Number.isSafeInteger(Number(row.id)) && Number(row.id) > 0 &&
    /^\d{4}$/.test(row.last4)).map((row) => ({
    id: 'recharge:' + row.id,
    last4: row.last4,
    ...(includeNumbers && { number: row.card_number }),
    active: Number(row.is_active) === 1 && (!row.status || row.status === '正常'),
    usageCount: Number.isSafeInteger(row.usage_count) && row.usage_count >= 0 ? row.usage_count : null,
    lastUsedAt: row.last_used_at || null,
    status: String(row.status || '正常')
  }));
}
