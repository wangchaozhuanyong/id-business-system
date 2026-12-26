import { managesBusiness } from './access-roles.mjs';
import { storefrontRechargePlan } from '../modules/recharge/vendure/admission.mjs';

export const commandCenterPrefix = '/api/local/command-center/';

const PLAN_KEYS = ['plus', 'pro100', 'pro200', 'pro500'];
const PLAN_LABELS = Object.freeze({
  plus: 'Plus',
  pro100: 'Pro 100',
  pro200: 'Pro 200',
  pro500: 'Pro 500'
});

const PRODUCT_ORDER_ROUTES = Object.freeze({
  GPT: 'orders/gpt',
  'Claude Pro': 'orders/claude',
  'Claude Max': 'orders/claude',
  Claude: 'orders/claude',
  Gemini: 'orders/gemini',
  Grok: 'orders/grok'
});

const ACCOUNT_ROUTES = Object.freeze({
  gpt: 'accounts/gpt',
  claude: 'accounts/claude',
  gemini: 'accounts/gemini',
  grok: 'accounts/grok'
});

const MAILBOX_ROUTES = Object.freeze({
  google: 'mailboxes/google',
  microsoft: 'mailboxes/microsoft',
  relay: 'mailboxes/relay',
  apple: 'accounts/apple-balances'
});

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(body));
}

function cleanText(value, limit = 200) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, limit);
}

function normalizeEmail(value) {
  const text = cleanText(value, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : '';
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
    return Date.parse(trimmed.replace(' ', 'T') + '+08:00');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return Date.parse(trimmed + 'T23:59:59+08:00');
  }
  return Date.parse(trimmed);
}

function isCancelledOrder(order) {
  const status = String(order?.status || '').trim();
  return status === '已撤单' || status === '已取消' || order?.cancelled === true || Boolean(order?.cancelledAt);
}

function extractCustomerContact(customer) {
  if (!customer || typeof customer !== 'object') return '';
  const parts = [];
  if (customer.wechat) parts.push('微信 ' + cleanText(customer.wechat, 60));
  if (customer.telegram) parts.push('TG ' + cleanText(customer.telegram, 60));
  if (customer.whatsapp) parts.push('WA ' + cleanText(customer.whatsapp, 60));
  if (customer.phone) parts.push('电话 ' + cleanText(customer.phone, 40));
  if (!parts.length && customer.contact) parts.push(cleanText(customer.contact, 80));
  return parts.join(' · ');
}

function extractOrderEmail(order) {
  return cleanText(order?.email || order?.account || order?.accountEmail || '', 254);
}

function extractOrderCardLast4(order) {
  const candidates = [order?.cardLast4, order?.paymentCardLast4, order?.cardNumber, order?.card];
  for (const raw of candidates) {
    const digits = String(raw || '').replace(/\D+/g, '');
    if (digits.length >= 4) return digits.slice(-4);
  }
  return '';
}

function safeLoadDocument(store, name) {
  try {
    return store?.load?.(name)?.data || null;
  } catch {
    return null;
  }
}

function safeLoadFeature(store, name) {
  try {
    return store?.featureDocument?.(name)?.data || null;
  } catch {
    return null;
  }
}

function safeLoadManagedMailboxes(store) {
  try {
    const doc = store?.loadManagedMailboxPool?.();
    if (Array.isArray(doc?.items)) return doc.items;
    if (Array.isArray(doc?.data?.items)) return doc.data.items;
    return [];
  } catch {
    return [];
  }
}

function loadLatestCnyRates(store) {
  const rates = { CNY: 1 };
  const doc = safeLoadFeature(store, 'finance-rates');
  const candidates = [
    ...(Array.isArray(doc?.history) ? doc.history : []),
    ...(Array.isArray(doc?.snapshots) ? doc.snapshots : []),
    ...(doc?.latest ? [doc.latest] : []),
    ...(doc?.state?.latest ? [doc.state.latest] : [])
  ];
  const latestMap = doc?.latestRates || doc?.rates || doc?.state?.rates;
  if (latestMap && typeof latestMap === 'object' && !Array.isArray(latestMap)) {
    for (const [currency, entry] of Object.entries(latestMap)) {
      const code = String(currency || '').toUpperCase();
      const value = Number(typeof entry === 'object' ? (entry?.CNY ?? entry?.rate ?? entry?.toCny ?? entry?.value) : entry);
      if (/^[A-Z]{3}$/.test(code) && Number.isFinite(value) && value > 0) rates[code] = value;
    }
  }
  for (const snap of candidates) {
    if (!snap || typeof snap !== 'object') continue;
    const base = String(snap.base || snap.from || '').toUpperCase();
    const quote = String(snap.quote || snap.to || '').toUpperCase();
    const rate = Number(snap.rate ?? snap.value);
    if (base && quote === 'CNY' && Number.isFinite(rate) && rate > 0) {
      rates[base] = rate;
    } else if (base === 'CNY' && quote && Number.isFinite(rate) && rate > 0) {
      rates[quote] = 1 / rate;
    }
    const table = snap.rates || snap.quotes;
    if (table && typeof table === 'object' && !Array.isArray(table)) {
      for (const [pair, rawVal] of Object.entries(table)) {
        const val = Number(typeof rawVal === 'object' ? (rawVal?.rate ?? rawVal?.CNY ?? rawVal?.value) : rawVal);
        if (!Number.isFinite(val) || val <= 0) continue;
        const upper = String(pair).toUpperCase();
        if (/^[A-Z]{3}\/CNY$/.test(upper)) rates[upper.slice(0, 3)] = val;
        else if (/^CNY\/[A-Z]{3}$/.test(upper)) rates[upper.slice(4)] = 1 / val;
        else if (/^[A-Z]{3}$/.test(upper) && base === 'CNY') rates[upper] = 1 / val;
        else if (/^[A-Z]{3}$/.test(upper) && !base) rates[upper] = val;
      }
    }
  }
  return rates;
}

function classifyManualHold(hold, nowMs) {
  const createdMs = parseTimestamp(hold?.createdAt || hold?.created_at);
  const ageHours = Number.isFinite(createdMs) ? Math.max(0, Math.round(((nowMs - createdMs) / 3_600_000) * 10) / 10) : 0;
  const reason = cleanText(hold?.reason || '', 260);
  const email = cleanText(hold?.accountEmail || hold?.account_email || '', 254).toLowerCase();
  const isStale = ageHours >= 24;
  const emailLocal = email.split('@')[0] || '';
  const isTest = /\b(?:test|debug|mock|demo)\b|乱写|测试|验证卡|card number is incorrect|this card type isn't accepted/i.test(reason) ||
    /\b(?:test|debug|mock|demo)\b/i.test(emailLocal) ||
    /^888888@flashcast\./i.test(email) ||
    ageHours >= 72;
  return {
    id: Number(hold.id),
    accountEmail: email,
    planType: cleanText(hold?.planType || hold?.plan_type || 'plus', 24),
    cdkCode: cleanText(hold?.cdkCode || hold?.cdk_code || '', 64),
    failedJobKey: cleanText(hold?.failedJobKey || hold?.failed_job_key || '', 80),
    reason,
    createdAt: hold?.createdAt || hold?.created_at || null,
    ageHours,
    isStale,
    isTest,
    category: isTest ? 'test_or_aged' : isStale ? 'stale_24h' : 'recent'
  };
}

export function buildExpiringRenewals(commerceData, nowMs = Date.now(), daysAhead = 3) {
  const orders = Array.isArray(commerceData?.orders) ? commerceData.orders : [];
  const customers = Array.isArray(commerceData?.customers) ? commerceData.customers : [];
  const tenants = Array.isArray(commerceData?.tenants) ? commerceData.tenants : [];
  const customerById = new Map();
  const customerByName = new Map();
  for (const row of [...customers, ...tenants]) {
    if (!row || typeof row !== 'object') continue;
    if (row.id) customerById.set(String(row.id), row);
    if (row.name) customerByName.set(String(row.name).trim().toLowerCase(), row);
  }
  const latestExpiryByKey = new Map();
  const validOrders = [];
  for (const order of orders) {
    if (!order || isCancelledOrder(order)) continue;
    const expiryMs = parseTimestamp(order.expiry || order.endDate || order.expiresAt);
    if (!Number.isFinite(expiryMs)) continue;
    const email = extractOrderEmail(order).toLowerCase();
    const product = cleanText(order.product || 'GPT', 40);
    const key = `${product}::${email || order.customerId || order.id}`;
    const prev = latestExpiryByKey.get(key) ?? -Infinity;
    if (expiryMs > prev) latestExpiryByKey.set(key, expiryMs);
    validOrders.push({ order, expiryMs, email, product, key });
  }
  const windowStart = nowMs - 24 * 3_600_000;
  const windowEnd = nowMs + daysAhead * 24 * 3_600_000;
  const items = [];
  const seenKeys = new Set();
  for (const entry of validOrders) {
    // Skip older orders for the same email+product if a newer renewal already extends beyond windowEnd.
    if (latestExpiryByKey.get(entry.key) > entry.expiryMs) continue;
    if (entry.expiryMs < windowStart || entry.expiryMs > windowEnd) continue;
    if (seenKeys.has(entry.key)) continue;
    seenKeys.add(entry.key);
    const { order } = entry;
    const customer = customerById.get(String(order.customerId || '')) ||
      customerByName.get(String(order.customer || order.customerName || '').trim().toLowerCase()) || null;
    const remainingHours = Math.round((entry.expiryMs - nowMs) / 3_600_000);
    items.push({
      orderId: String(order.id || ''),
      orderNo: cleanText(order.orderNo || '', 64),
      product: entry.product,
      plan: cleanText(order.plan || '', 40),
      email: extractOrderEmail(order),
      customerId: String(customer?.id || order.customerId || ''),
      customerName: cleanText(customer?.name || order.customer || order.customerName || '未关联客户', 80),
      customerContact: extractCustomerContact(customer) || cleanText(order.customerContact || '', 80),
      saleAmount: cleanText(order.saleAmount ?? order.amount ?? '', 24),
      saleCurrency: cleanText(order.saleCurrency || order.currency || 'CNY', 8),
      expiry: cleanText(order.expiry || order.endDate || '', 32),
      expiryMs: entry.expiryMs,
      remainingHours,
      urgency: remainingHours <= 0 ? 'expired_today' : remainingHours <= 24 ? 'urgent_24h' : 'soon_72h',
      orderRoute: order.id ? `orders/detail/${encodeURIComponent(order.id)}` : (PRODUCT_ORDER_ROUTES[entry.product] || 'orders/gpt')
    });
  }
  items.sort((a, b) => a.expiryMs - b.expiryMs);
  return items.slice(0, 15);
}

export function buildProxyReadiness(routingData, proxyData) {
  const plans = routingData?.plans && typeof routingData.plans === 'object' ? routingData.plans : {};
  const regions = routingData?.regions && typeof routingData.regions === 'object' ? routingData.regions : {};
  const routeMode = routingData?.routeMode || routingData?.mode || 'pool';
  const proxyList = Array.isArray(proxyData?.proxies) ? proxyData.proxies : [];
  const labelMap = new Map();
  for (const row of Array.isArray(routingData?.proxyLabels) ? routingData.proxyLabels : []) {
    if (row?.proxyId && row?.countryCode) labelMap.set(Number(row.proxyId), String(row.countryCode).toUpperCase());
  }
  const checkMap = new Map();
  for (const row of Array.isArray(routingData?.checks) ? routingData.checks : []) {
    if (Number.isSafeInteger(Number(row?.proxyId))) checkMap.set(Number(row.proxyId), row);
  }
  const byCountry = new Map();
  const configuredCountries = new Set(Object.values(plans).map(code => String(code || '').toUpperCase()).filter(Boolean));
  for (const code of configuredCountries) {
    byCountry.set(code, {
      code,
      label: regions[code]?.label || code,
      total: 0,
      active: 0,
      healthy: 0,
      usedByPlans: PLAN_KEYS.filter(plan => String(plans[plan] || '').toUpperCase() === code)
    });
  }
  for (const proxy of proxyList) {
    const id = Number(proxy.id);
    const check = checkMap.get(id);
    const code = (labelMap.get(id) || String(check?.countryCode || proxy.country || proxy.country_code || 'UNKNOWN')).toUpperCase();
    if (!byCountry.has(code)) {
      byCountry.set(code, {
        code,
        label: regions[code]?.label || code,
        total: 0,
        active: 0,
        healthy: 0,
        usedByPlans: PLAN_KEYS.filter(plan => String(plans[plan] || '').toUpperCase() === code)
      });
    }
    const bucket = byCountry.get(code);
    bucket.total++;
    const enabled = Number(proxy.is_active) === 1 || proxy.is_active === true;
    if (enabled) bucket.active++;
    const statusText = String(proxy.status || '').toLowerCase();
    const checkStatus = String(check?.status || '').toLowerCase();
    const okByCheck = check
      ? (check.ok === true || checkStatus === 'verified' || checkStatus === 'ok'
        ? true
        : (check.ok === false || checkStatus === 'failed' || checkStatus === 'error' ? false : null))
      : null;
    const okByStatus = statusText === 'ok' || statusText === 'active' || statusText === '可用' || statusText === '正常';
    const failByStatus = statusText === 'error' || statusText === 'failed' || statusText === '失效' || statusText === '异常';
    const healthy = enabled && (okByCheck === true || (okByCheck === null && okByStatus && !failByStatus));
    if (healthy) bucket.healthy++;
  }
  const countries = [...byCountry.values()].sort((a, b) => {
    const aUsed = a.usedByPlans.length > 0 ? 0 : 1;
    const bUsed = b.usedByPlans.length > 0 ? 0 : 1;
    if (aUsed !== bUsed) return aUsed - bUsed;
    return a.code.localeCompare(b.code);
  }).map(item => ({
    ...item,
    level: routeMode === 'direct' ? 'ok'
      : item.usedByPlans.length > 0 && item.healthy === 0 ? 'danger'
        : item.usedByPlans.length > 0 && item.healthy < 3 ? 'warn'
          : item.total > 0 && item.healthy === 0 ? 'warn' : 'ok'
  }));
  const overallLevel = routeMode === 'direct' ? 'ok'
    : countries.some(c => c.level === 'danger') ? 'danger'
      : countries.some(c => c.level === 'warn') ? 'warn' : 'ok';
  return {
    routeMode,
    plans,
    totalProxies: proxyList.length,
    countries,
    level: overallLevel
  };
}

export function createCommandCenterHandler({ store, client, publicOrigin, readJson, clock = Date.now }) {
  const sameOrigin = (request) => {
    if (!publicOrigin) return true;
    const origin = request.headers.origin;
    if (origin && origin !== publicOrigin) return false;
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) return false;
    return true;
  };

  async function handleSearch(request, response, url, actor) {
    const query = cleanText(url.searchParams.get('q') || '', 120);
    const started = Date.now();
    if (!query) return sendJson(response, 200, { query: '', groups: [], elapsedMs: 0 });
    const needle = query.toLowerCase();
    const role = actor?.role || 'admin';
    const isManager = managesBusiness(actor) || !actor;
    const canSeeOrders = isManager || role === 'finance' || role === 'employee';
    const canSeeCustomers = isManager || role === 'employee';
    const canSeeInventory = isManager || role === 'registrar';
    const canSeeRecharge = isManager;

    const commerce = (canSeeOrders || canSeeCustomers) ? safeLoadDocument(store, 'commerce') : null;
    const inventory = canSeeInventory ? safeLoadDocument(store, 'inventory') : null;
    const managedMailboxes = canSeeInventory ? safeLoadManagedMailboxes(store) : [];
    const groups = [];

    if (canSeeOrders && Array.isArray(commerce?.orders)) {
      const matches = [];
      for (const order of commerce.orders) {
        if (!order) continue;
        if (role === 'employee' && order.ownerId && actor?.id && order.ownerId !== actor.id) continue;
        const email = extractOrderEmail(order);
        const last4 = extractOrderCardLast4(order);
        const haystack = [
          order.orderNo, email, order.customer, order.customerName, order.customerContact,
          order.product, order.plan, last4, order.cdkCode, order.taskId, order.notes
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(needle)) continue;
        matches.push({
          id: String(order.id || ''),
          title: [order.orderNo || '无单号', order.product || 'GPT', order.plan].filter(Boolean).join(' · '),
          subtitle: [email, order.customer || order.customerName, order.expiry ? `到期 ${order.expiry}` : '', last4 ? `尾号 ${last4}` : ''].filter(Boolean).join(' · '),
          badge: cleanText(order.status || (isCancelledOrder(order) ? '已撤单' : '有效'), 20),
          route: order.id ? `orders/detail/${encodeURIComponent(order.id)}` : (PRODUCT_ORDER_ROUTES[order.product] || 'orders/gpt')
        });
        if (matches.length >= 6) break;
      }
      if (matches.length) groups.push({ key: 'orders', label: '订单记录', items: matches });
    }

    if (canSeeCustomers && commerce) {
      const matches = [];
      const orderCounts = new Map();
      for (const order of Array.isArray(commerce.orders) ? commerce.orders : []) {
        if (!order || isCancelledOrder(order) || !order.customerId) continue;
        orderCounts.set(String(order.customerId), (orderCounts.get(String(order.customerId)) || 0) + 1);
      }
      const list = [
        ...(Array.isArray(commerce.customers) ? commerce.customers.map(c => ({ ...c, _kind: '客户' })) : []),
        ...(Array.isArray(commerce.tenants) ? commerce.tenants.map(t => ({ ...t, _kind: '租户' })) : [])
      ];
      for (const item of list) {
        if (!item) continue;
        if (role === 'employee' && item.ownerId && actor?.id && item.ownerId !== actor.id) continue;
        const contact = extractCustomerContact(item);
        const haystack = [item.id, item.name, item.wechat, item.telegram, item.whatsapp, item.phone, item.email, item.contact, item.notes]
          .filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(needle)) continue;
        const count = orderCounts.get(String(item.id || '')) || 0;
        matches.push({
          id: String(item.id || ''),
          title: `${cleanText(item.name || item.id, 60)}`,
          subtitle: [contact, count ? `历史 ${count} 单` : '', cleanText(item.notes || '', 50)].filter(Boolean).join(' · '),
          badge: item._kind,
          route: item._kind === '租户' ? 'customers/tenants' : 'customers/list'
        });
        if (matches.length >= 6) break;
      }
      if (matches.length) groups.push({ key: 'customers', label: '客户与租户', items: matches });
    }

    if (canSeeInventory) {
      const matches = [];
      for (const row of Array.isArray(inventory?.accounts) ? inventory.accounts : []) {
        if (!row) continue;
        const haystack = [row.email, row.notes, row.notes2, row.auxiliary, row.type, row.status].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(needle)) continue;
        matches.push({
          id: String(row.id || row.email || ''),
          title: cleanText(row.email || row.id, 120),
          subtitle: [String(row.type || '').toUpperCase() + ' 账号', cleanText(row.status || '', 24), cleanText(row.notes || '', 50)].filter(Boolean).join(' · '),
          badge: row.used ? '已使用' : '库存中',
          route: ACCOUNT_ROUTES[String(row.type || '').toLowerCase()] || 'accounts/gpt'
        });
        if (matches.length >= 6) break;
      }
      for (const row of Array.isArray(inventory?.mailboxes) ? inventory.mailboxes : []) {
        if (matches.length >= 8) break;
        if (!row) continue;
        const haystack = [row.email, row.notes, row.auxiliary, row.type, row.status].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(needle)) continue;
        matches.push({
          id: String(row.id || row.email || ''),
          title: cleanText(row.email || row.id, 120),
          subtitle: ['邮箱库存', cleanText(row.status || '', 24), cleanText(row.notes || '', 50)].filter(Boolean).join(' · '),
          badge: row.used ? '已使用' : '可提取',
          route: MAILBOX_ROUTES[String(row.type || '').toLowerCase()] || 'mailboxes/google'
        });
      }
      for (const row of managedMailboxes) {
        if (matches.length >= 10) break;
        if (!row) continue;
        const haystack = [row.email, row.queryCode, row.alias, row.note, row.notes].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(needle)) continue;
        matches.push({
          id: String(row.id || row.email || ''),
          title: cleanText(row.email || row.alias || row.id, 120),
          subtitle: ['收信邮箱池', row.queryCode ? `查询码 ${cleanText(row.queryCode, 24)}` : ''].filter(Boolean).join(' · '),
          badge: '邮箱查询',
          route: 'plugins/mailboxes'
        });
      }
      if (matches.length) groups.push({ key: 'assets', label: '账号与邮箱资产', items: matches.slice(0, 6) });
    }

    if (canSeeRecharge && client) {
      const [taskRes, cdkRes] = await Promise.all([
        Promise.resolve().then(() => client.get('/api/admin/task-logs?limit=120')).catch(() => null),
        Promise.resolve().then(() => client.listCodes()).catch(() => null)
      ]);
      const matches = [];
      for (const task of Array.isArray(taskRes?.tasks) ? taskRes.tasks : []) {
        const haystack = [task.accountEmail, task.email, task.cdkCode, task.jobKey, task.planType, task.cardLast4, task.status]
          .filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(needle)) continue;
        matches.push({
          id: String(task.jobKey || task.id || ''),
          title: `${cleanText(task.accountEmail || task.email || task.cdkCode || task.jobKey, 100)}`,
          subtitle: [PLAN_LABELS[task.planType] || task.planType, task.cdkCode ? `码 ${task.cdkCode}` : '', task.cardLast4 ? `卡尾 ${task.cardLast4}` : ''].filter(Boolean).join(' · '),
          badge: cleanText(task.status || '任务', 20),
          route: 'online-recharge/chatgpt'
        });
        if (matches.length >= 4) break;
      }
      for (const row of Array.isArray(cdkRes) ? cdkRes : []) {
        if (matches.length >= 6) break;
        const code = String(row.cdk || row.code || '');
        if (!code.toLowerCase().includes(needle)) continue;
        matches.push({
          id: code,
          title: code,
          subtitle: [PLAN_LABELS[row.plan_type] || row.plan_type || '自助', row.used_at ? '已使用' : '未使用'].filter(Boolean).join(' · '),
          badge: '兑换码',
          route: role === 'super' ? 'online-recharge/cdks' : 'workspace/recharge'
        });
      }
      if (matches.length) groups.push({ key: 'recharge', label: '代充任务与兑换码', items: matches });
    }

    return sendJson(response, 200, { query, groups, elapsedMs: Date.now() - started });
  }

  async function handleReadiness(request, response, actor) {
    const role = actor?.role || 'admin';
    const isManager = managesBusiness(actor) || !actor;
    if (!isManager && role !== 'finance') {
      return sendJson(response, 403, { error: '当前账号无权读取战备看板' });
    }
    const nowMs = clock();
    const commerce = safeLoadDocument(store, 'commerce');
    const expiringRenewals = buildExpiringRenewals(commerce, nowMs, 3);

    const [stockRes, proxiesRes, routingRes, addressRes, approvalsRes, modeRes, holdsRes] = await Promise.all([
      client ? Promise.resolve().then(() => client.readWorkspaceStock()).catch(() => null) : null,
      client && isManager ? Promise.resolve().then(() => client.readProxies()).catch(() => null) : null,
      client && isManager ? Promise.resolve().then(() => client.readRouting()).catch(() => null) : null,
      client && isManager ? Promise.resolve().then(() => client.readAddressReplenishStatus()).catch(() => null) : null,
      client && role === 'super' ? Promise.resolve().then(() => client.pendingPaymentApprovals()).catch(() => null) : null,
      client && role === 'super' ? Promise.resolve().then(() => client.readPaymentApprovalMode(actor)).catch(() => null) : null,
      client && isManager ? Promise.resolve().then(() => client.listManualHolds(200)).catch(() => null) : null
    ]);

    const plans = PLAN_KEYS.map(plan => {
      const row = Array.isArray(stockRes?.plans) ? stockRes.plans.find(item => item?.plan === plan) : null;
      const availableCards = Number.isSafeInteger(row?.availableCards) ? row.availableCards : null;
      const remainingUses = row?.remainingUses === null ? null : Number.isSafeInteger(row?.remainingUses) ? row.remainingUses : null;
      const level = availableCards === null ? 'unknown'
        : (availableCards === 0 || remainingUses === 0) ? 'danger'
          : (remainingUses !== null && remainingUses < 3) ? 'warn' : 'ok';
      return { plan, label: PLAN_LABELS[plan], availableCards, remainingUses, level };
    });
    const cardsLevel = plans.some(p => p.level === 'danger') ? 'danger'
      : plans.some(p => p.level === 'warn') ? 'warn'
        : plans.every(p => p.level === 'unknown') ? 'unknown' : 'ok';

    const proxies = (routingRes || proxiesRes) ? buildProxyReadiness(routingRes, proxiesRes) : null;

    const addresses = addressRes ? {
      enabled: addressRes.enabled !== false,
      minUnused: Number(addressRes.minUnused ?? 10),
      replenishCount: Number(addressRes.replenishCount ?? 20),
      unusedCount: Number(addressRes.unusedCount ?? 0),
      usedCount: Number(addressRes.usedCount ?? 0),
      totalCount: Number(addressRes.totalCount ?? 0),
      lastReplenishedAt: addressRes.lastReplenishedAt || null,
      level: Number(addressRes.unusedCount ?? 0) === 0 ? 'danger'
        : Number(addressRes.unusedCount ?? 0) < Number(addressRes.minUnused ?? 10) ? 'warn' : 'ok'
    } : null;

    const classifiedHolds = Array.isArray(holdsRes?.holds)
      ? holdsRes.holds.map(row => classifyManualHold(row, nowMs))
      : null;
    const safety = {
      automatic: typeof modeRes?.automatic === 'boolean' ? modeRes.automatic : null,
      pendingApprovalsCount: Array.isArray(approvalsRes?.items) ? approvalsRes.items.length : null,
      manualHoldsCount: classifiedHolds ? classifiedHolds.length : null,
      staleHoldsCount: classifiedHolds ? classifiedHolds.filter(h => h.isStale || h.isTest).length : null,
      level: (Array.isArray(approvalsRes?.items) && approvalsRes.items.length > 0) ? 'warn'
        : (classifiedHolds && classifiedHolds.length > 0) ? 'warn' : 'ok'
    };

    const levels = [cardsLevel, proxies?.level, addresses?.level, safety.level].filter(Boolean);
    const overallLevel = levels.includes('danger') ? 'danger' : levels.includes('warn') ? 'warn' : 'ok';

    return sendJson(response, 200, {
      generatedAt: nowMs,
      overallLevel,
      cards: { level: cardsLevel, plans },
      proxies,
      addresses,
      safety,
      expiringRenewals
    });
  }

  async function handleCustomerLookup(request, response, url, actor) {
    if (!managesBusiness(actor) && actor) {
      return sendJson(response, 403, { error: '当前账号无权查询老客户关联' });
    }
    const email = normalizeEmail(url.searchParams.get('email') || '');
    if (!email) return sendJson(response, 400, { error: '请提供有效的邮箱地址' });

    const commerce = safeLoadDocument(store, 'commerce');
    const inventory = safeLoadDocument(store, 'inventory');
    const managedMailboxes = safeLoadManagedMailboxes(store);
    const orders = Array.isArray(commerce?.orders) ? commerce.orders : [];
    const customers = [
      ...(Array.isArray(commerce?.customers) ? commerce.customers.map(c => ({ ...c, kind: '客户' })) : []),
      ...(Array.isArray(commerce?.tenants) ? commerce.tenants.map(t => ({ ...t, kind: '租户' })) : [])
    ];

    const matchedOrders = orders
      .filter(order => order && !isCancelledOrder(order) && extractOrderEmail(order).toLowerCase() === email)
      .sort((a, b) => (parseTimestamp(b.createdAt || b.start || b.expiry) || 0) - (parseTimestamp(a.createdAt || a.start || a.expiry) || 0));

    let customer = customers.find(c => cleanText(c.email || '', 254).toLowerCase() === email) || null;
    if (!customer && matchedOrders.length) {
      const latest = matchedOrders[0];
      customer = customers.find(c =>
        (latest.customerId && String(c.id) === String(latest.customerId)) ||
        (latest.customer && String(c.name || '').trim().toLowerCase() === String(latest.customer).trim().toLowerCase())
      ) || null;
    }

    const accountMatch = (Array.isArray(inventory?.accounts) ? inventory.accounts : [])
      .find(row => cleanText(row?.email || '', 254).toLowerCase() === email);
    const mailboxMatch = (Array.isArray(inventory?.mailboxes) ? inventory.mailboxes : [])
      .find(row => cleanText(row?.email || '', 254).toLowerCase() === email);
    const poolMatch = managedMailboxes
      .find(row => cleanText(row?.email || row?.alias || '', 254).toLowerCase() === email);

    const last = matchedOrders[0] || null;
    return sendJson(response, 200, {
      found: Boolean(customer || matchedOrders.length || accountMatch || mailboxMatch || poolMatch),
      email,
      customer: customer ? {
        id: String(customer.id || ''),
        kind: customer.kind || '客户',
        name: cleanText(customer.name || '', 80),
        contact: extractCustomerContact(customer),
        source: cleanText(customer.source || '', 40),
        tags: Array.isArray(customer.tags) ? customer.tags.slice(0, 6).map(t => cleanText(t, 24)) : []
      } : null,
      history: {
        totalOrders: matchedOrders.length,
        recentOrders: matchedOrders.slice(0, 5).map(o => ({
          id: String(o.id || ''),
          orderNo: cleanText(o.orderNo || '', 64),
          product: cleanText(o.product || '', 30),
          plan: cleanText(o.plan || '', 30),
          saleAmount: cleanText(o.saleAmount ?? '', 24),
          saleCurrency: cleanText(o.saleCurrency || 'CNY', 8),
          expiry: cleanText(o.expiry || '', 32),
          createdAt: cleanText(o.createdAt || o.start || '', 32)
        }))
      },
      lastOrder: last ? {
        id: String(last.id || ''),
        orderNo: cleanText(last.orderNo || '', 64),
        product: cleanText(last.product || '', 30),
        plan: cleanText(last.plan || '', 30),
        saleAmount: cleanText(last.saleAmount ?? '', 24),
        saleCurrency: cleanText(last.saleCurrency || 'CNY', 8),
        expiry: cleanText(last.expiry || '', 32)
      } : null,
      inventoryMatch: (accountMatch || mailboxMatch || poolMatch) ? {
        kind: accountMatch ? `${String(accountMatch.type || '').toUpperCase()} 成品号` : mailboxMatch ? '邮箱库存' : '收信邮箱池',
        status: cleanText(accountMatch?.status || mailboxMatch?.status || '已接入', 24),
        queryCode: poolMatch?.queryCode ? cleanText(poolMatch.queryCode, 32) : ''
      } : null
    });
  }

  async function handleDirectCdk(request, response, actor) {
    if (!actor || !['admin', 'super'].includes(actor.role)) {
      return sendJson(response, 403, { error: '仅管理员可使用内部直充发码' });
    }
    if (!sameOrigin(request)) return sendJson(response, 403, { error: '请求来源不受信任' });
    if (!client) return sendJson(response, 503, { error: '代充服务未接入' });
    let body;
    try {
      body = readJson ? await readJson(request) : {};
    } catch {
      return sendJson(response, 400, { error: '请求体格式无效' });
    }
    const planType = storefrontRechargePlan(body?.planType || body?.plan_type || '');
    if (!planType) return sendJson(response, 400, { error: '请选择有效的充值套餐（Plus / Pro 100 / Pro 200 / Pro 500）' });
    try {
      const result = await client.generateDirectCode(planType, actor);
      const cdk = Array.isArray(result?.cdks) ? String(result.cdks[0] || '').trim() : '';
      if (!cdk) throw new Error('代充服务未返回新兑换码');
      return sendJson(response, 200, {
        success: true,
        cdk,
        planType,
        planLabel: PLAN_LABELS[planType] || planType
      });
    } catch (error) {
      return sendJson(response, 502, { error: error?.message || '直充发码失败，请稍后重试' });
    }
  }

  async function handleCardLedger(request, response, actor) {
    if (actor && !['finance', 'super'].includes(actor.role)) {
      return sendJson(response, 403, { error: '仅超级管理员与财务可查看单卡资金账本' });
    }
    if (!client) return sendJson(response, 503, { error: '代充服务未接入' });
    const [cardsRes, billingRes] = await Promise.all([
      Promise.resolve().then(() => client.get('/api/admin/cards')).catch(() => null),
      Promise.resolve().then(() => client.get('/api/admin/billing')).catch(() => null)
    ]);
    if (!cardsRes && !billingRes) {
      return sendJson(response, 502, { error: '暂时无法读取银行卡与账单资料' });
    }
    const cards = Array.isArray(cardsRes?.cards) ? cardsRes.cards : [];
    const bills = Array.isArray(billingRes?.records) ? billingRes.records
      : Array.isArray(billingRes?.billing) ? billingRes.billing
        : Array.isArray(billingRes?.items) ? billingRes.items
          : Array.isArray(billingRes) ? billingRes : [];
    const commerce = safeLoadDocument(store, 'commerce');
    const orders = Array.isArray(commerce?.orders) ? commerce.orders.filter(o => o && !isCancelledOrder(o)) : [];
    const fxRates = loadLatestCnyRates(store);

    const ledgerMap = new Map();
    const ensureEntry = (key, seed = {}) => {
      if (!ledgerMap.has(key)) {
        ledgerMap.set(key, {
          key,
          cardId: seed.cardId || null,
          last4: seed.last4 || '',
          holder: seed.holder || '',
          status: seed.status || '历史卡',
          isActive: seed.isActive ?? false,
          usageCount: seed.usageCount ?? 0,
          allowedPlans: seed.allowedPlans || [],
          successCharges: 0,
          declinedCharges: 0,
          foreignTotals: {},
          estimatedCny: 0,
          missingFxCurrencies: [],
          linkedOrderCount: 0,
          linkedOrderNos: [],
          lastChargeAt: seed.lastUsedAt || null
        });
      }
      return ledgerMap.get(key);
    };

    const byCardId = new Map();
    const byLast4 = new Map();
    for (const card of cards) {
      const last4 = String(card.last4 || String(card.card_number || '').slice(-4) || '').replace(/\D+/g, '').slice(-4);
      const id = Number(card.id);
      const entry = ensureEntry(`card:${id}`, {
        cardId: id,
        last4,
        holder: cleanText(card.card_holder || card.holder_name || card.holder || '', 60),
        status: cleanText(card.status || (Number(card.is_active) === 1 ? '正常' : '已关闭'), 24),
        isActive: Number(card.is_active) === 1,
        usageCount: Number(card.usage_count || 0),
        allowedPlans: Array.isArray(card.allowed_plans) ? card.allowed_plans : [],
        lastUsedAt: card.last_used_at || null
      });
      if (Number.isSafeInteger(id) && id > 0) byCardId.set(id, entry);
      if (last4) {
        if (!byLast4.has(last4)) byLast4.set(last4, []);
        byLast4.get(last4).push(entry);
      }
    }

    for (const bill of bills) {
      if (!bill || typeof bill !== 'object') continue;
      const billCardId = Number(bill.card_id || bill.cardId);
      const billLast4 = String(bill.card_last4 || bill.cardLast4 || '').replace(/\D+/g, '').slice(-4);
      let entry = Number.isSafeInteger(billCardId) && byCardId.has(billCardId) ? byCardId.get(billCardId) : null;
      if (!entry && billLast4 && byLast4.get(billLast4)?.length === 1) {
        entry = byLast4.get(billLast4)[0];
      }
      if (!entry) {
        const key = billCardId ? `card:${billCardId}` : `last4:${billLast4 || 'unknown'}`;
        entry = ensureEntry(key, { cardId: billCardId || null, last4: billLast4 || '----', status: '已移出卡池' });
        if (billLast4) {
          if (!byLast4.has(billLast4)) byLast4.set(billLast4, []);
          if (!byLast4.get(billLast4).includes(entry)) byLast4.get(billLast4).push(entry);
        }
      }
      const statusStr = String(bill.status || bill.charge_status || '').toLowerCase();
      const succeeded = ['success', 'succeeded', 'paid', '扣款成功', '成功'].includes(statusStr);
      const failed = ['failed', 'declined', 'error', '扣款失败', '失败', '拒付'].includes(statusStr);
      if (succeeded) {
        entry.successCharges++;
        const amount = Number(bill.amount);
        const currency = String(bill.currency || 'USD').toUpperCase();
        if (Number.isFinite(amount) && amount > 0) {
          entry.foreignTotals[currency] = Math.round(((entry.foreignTotals[currency] || 0) + amount) * 100) / 100;
          const rate = fxRates[currency];
          if (Number.isFinite(rate) && rate > 0) {
            entry.estimatedCny = Math.round((entry.estimatedCny + amount * rate) * 100) / 100;
          } else if (!entry.missingFxCurrencies.includes(currency)) {
            entry.missingFxCurrencies.push(currency);
          }
        }
      } else if (failed) {
        entry.declinedCharges++;
      }
      const paidAt = bill.payment_time || bill.created_at || bill.updated_at || null;
      if (paidAt && (!entry.lastChargeAt || (parseTimestamp(paidAt) || 0) > (parseTimestamp(entry.lastChargeAt) || 0))) {
        entry.lastChargeAt = paidAt;
      }
    }

    for (const order of orders) {
      const last4 = extractOrderCardLast4(order);
      if (!last4) continue;
      const candidates = byLast4.get(last4);
      if (!candidates || candidates.length !== 1) continue;
      const entry = candidates[0];
      entry.linkedOrderCount++;
      if (order.orderNo && entry.linkedOrderNos.length < 5) {
        entry.linkedOrderNos.push(cleanText(order.orderNo, 48));
      }
    }

    const items = [...ledgerMap.values()].sort((a, b) => {
      if (b.estimatedCny !== a.estimatedCny) return b.estimatedCny - a.estimatedCny;
      if (b.successCharges !== a.successCharges) return b.successCharges - a.successCharges;
      return (b.cardId || 0) - (a.cardId || 0);
    });

    const summary = {
      totalCards: items.length,
      activeCards: items.filter(i => i.isActive).length,
      totalSuccessCharges: items.reduce((s, i) => s + i.successCharges, 0),
      totalDeclinedCharges: items.reduce((s, i) => s + i.declinedCharges, 0),
      totalEstimatedCny: Math.round(items.reduce((s, i) => s + i.estimatedCny, 0) * 100) / 100
    };

    return sendJson(response, 200, {
      generatedAt: clock(),
      fxRatesUsed: fxRates,
      summary,
      items
    });
  }

  async function handleCleanupHolds(request, response, actor) {
    if (!actor || actor.role !== 'super') {
      return sendJson(response, 403, { error: '仅超级管理员可清理历史人工挂起记录' });
    }
    if (!sameOrigin(request)) return sendJson(response, 403, { error: '请求来源不受信任' });
    if (!client) return sendJson(response, 503, { error: '代充服务未接入' });
    let body;
    try {
      body = readJson ? await readJson(request) : {};
    } catch {
      return sendJson(response, 400, { error: '请求体格式无效' });
    }
    const mode = body?.mode === 'execute' ? 'execute' : 'preview';
    const filter = ['stale_24h', 'test_only', 'all'].includes(body?.filter) ? body.filter : 'stale_24h';
    const explicitIds = Array.isArray(body?.ids)
      ? new Set(body.ids.map(Number).filter(n => Number.isSafeInteger(n) && n > 0))
      : null;

    let holdsRes;
    try {
      holdsRes = await client.listManualHolds(500);
    } catch {
      return sendJson(response, 502, { error: '暂时无法读取人工挂起队列' });
    }
    const nowMs = clock();
    const all = (Array.isArray(holdsRes?.holds) ? holdsRes.holds : []).map(row => classifyManualHold(row, nowMs));
    const matched = all.filter(row => {
      if (explicitIds && explicitIds.size > 0) return explicitIds.has(row.id);
      if (filter === 'all') return true;
      if (filter === 'test_only') return row.isTest;
      return row.isStale || row.isTest;
    });

    if (mode === 'preview') {
      return sendJson(response, 200, {
        mode: 'preview',
        filter,
        totalCount: all.length,
        matchedCount: matched.length,
        recentProtectedCount: all.filter(r => !r.isStale && !r.isTest).length,
        items: matched.slice(0, 100)
      });
    }

    const batch = matched.slice(0, 100);
    const resolvedIds = [];
    const failedIds = [];
    for (const row of batch) {
      try {
        await client.resolveManualHold(row.id, actor);
        resolvedIds.push(row.id);
      } catch {
        failedIds.push(row.id);
      }
    }
    return sendJson(response, 200, {
      success: true,
      mode: 'execute',
      filter,
      resolvedCount: resolvedIds.length,
      failedCount: failedIds.length,
      remainingCount: Math.max(0, all.length - resolvedIds.length),
      resolvedIds,
      failedIds
    });
  }

  return async function handleCommandCenter(request, response, route, actor) {
    const sub = route.slice(commandCenterPrefix.length);
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (sub === 'search' && request.method === 'GET') return handleSearch(request, response, url, actor);
    if (sub === 'readiness' && request.method === 'GET') return handleReadiness(request, response, actor);
    if (sub === 'customer-lookup' && request.method === 'GET') return handleCustomerLookup(request, response, url, actor);
    if (sub === 'direct-cdk' && request.method === 'POST') return handleDirectCdk(request, response, actor);
    if (sub === 'card-ledger' && request.method === 'GET') return handleCardLedger(request, response, actor);
    if (sub === 'cleanup-test-holds' && request.method === 'POST') return handleCleanupHolds(request, response, actor);
    return sendJson(response, 404, { error: '未找到对应的指挥台接口' });
  };
}
