import { currencies } from '../modules/finance/accounting.mjs';
import { automaticGptOrder } from '../modules/orders/order-opening.mjs';
import { lookupRechargeCodeOwner } from './recharge-code-requests.mjs';
import { rechargePlanLabels, validMoney } from './order-policy.mjs';
import { readRechargeAdmission, rechargeAdmissionConflict, rechargeAdmissionPending,
  rechargeCodeKey, rechargeEvidenceConflict } from './recharge-order-admission.mjs';
import { renewalAssociationIssue, renewalExpiryIssue } from './recharge-renewal.mjs';

export const orderSyncRoute = '/api/local/order-sync';
const domain = 'order-sync';
const maxSessionPages = 3;
const maxBillPages = 3;
const maxChecks = 6;
const retryAfter = 15 * 60_000;
const readbackFailure = '本次回读未确认，可重试';
const taskRemoved = '原代充任务已移除，请人工核对';
const isRemovedTask = row => !row?.orderNo && Array.isArray(row?.needs) &&
  row.needs.length === 1 && row.needs[0] === taskRemoved;
const failedReadback = row => !row.excluded && row.needs?.includes(readbackFailure);
const retryable = row => !row.excluded && row.needs?.some(issue =>
  [readbackFailure, rechargeAdmissionPending, rechargeAdmissionConflict, rechargeEvidenceConflict].includes(issue));
const pendingRetry = row => retryable(row) || (!row.excluded && !row.orderNo && !row.checkedAt);
const hasReadbackNeeds = row => row.needs?.some(issue => issue !== renewalExpiryIssue && issue !== renewalAssociationIssue);
const orderPending = row => !row.excluded && (!row.orderNo || hasReadbackNeeds(row));
const fallbackRules = Object.freeze({
  currency: 'CNY', version: 1, cardIssueUsd: '0.5', cardPercent: '0.008', cardPerPaymentUsd: '0.3'
});
const beijing = (time) => new Date(time + 28800000).toISOString().slice(0, 16);
const canonical = (value) => {
  const compact = typeof value === 'string' ? value.toLowerCase().replace(/[ _-]/g, '') : '';
  return ({ chatgptplusplan: 'plus', chatgptplus: 'plus', chatgptpro100: 'pro100',
    chatgptpro200: 'pro200', chatgptpro500: 'pro500', pro5x: 'pro100', pro20x: 'pro200', pro50x: 'pro500' })[compact] || compact;
};
const emailValid = (value) => typeof value === 'string' && value.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
const utcInstant = (value) => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const jobPattern = /^[A-Za-z0-9_-]{1,120}$/;
const expiryFor = (start) => {
  const [year, month, day] = start.slice(0, 10).split('-').map(Number);
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10) + start.slice(10);
};

function providerReceipt(task) {
  if (!task.gptApiOrderId || !task.gptApiRaw) return null;
  let raw;
  try { raw = JSON.parse(task.gptApiRaw); } catch { return null; }
  const open = raw?.status === 'succeeded' && String(raw.orderId) === String(task.gptApiOrderId);
  const legacy = raw?.status === 'success' && String(raw.id) === String(task.gptApiOrderId);
  if (!open && !legacy) return null;
  const paidAmount = String((open ? raw.payment?.amount : raw.amount) ?? '');
  const paidCurrency = String((open ? raw.payment?.currency : raw.currency) ?? '').toUpperCase();
  return {
    email: open ? raw.targetEmail : raw.recharge_account,
    plan: canonical(open ? raw.planCode : raw.plan),
    completedAt: utcInstant(open ? raw.completedAt : raw.settled_at),
    tail: raw.card_last4,
    ...(validMoney(paidAmount) && /[1-9]/.test(paidAmount) && currencies.includes(paidCurrency) &&
      { paidAmount, paidCurrency })
  };
}

export function rechargeOrderEvidence(task, {
  bills = [], codes = [], cards = [], orbitCards = [], ownerData, submittedOwner = '', runtimeEntries = [], now = Date.now()
} = {}) {
  if (task?.status !== 'success' || !jobPattern.test(task.jobKey || '')) return null;
  const created = utcInstant(task.createdAt);
  const provider = providerReceipt(task);
  const code = typeof task.cdk === 'string' && task.cdk ? task.cdk.trim() : '';
  const codeKey = rechargeCodeKey(code);
  const codePlan = codeKey ? codes.find((row) => rechargeCodeKey(row.code) === codeKey)?.plan_type : '';
  const matched = code && Number.isFinite(created) ? bills.filter((row) =>
    row.status === 'success' && codeKey && rechargeCodeKey(row.cdk_code) === codeKey && row.stripe_session_id &&
    (!task.cardLast4 || row.card_last4 === task.cardLast4) &&
    utcInstant(row.payment_time) >= created && utcInstant(row.payment_time) <= now &&
    utcInstant(row.payment_time) - created <= 24 * 3600000) : [];
  const bill = matched.length === 1 ? matched[0] : null;
  const orbitLinks = orbitCards.flatMap((card) => (Array.isArray(card.recharges) ? card.recharges : []).filter((row) =>
    row.jobKey === task.jobKey && row.orderId != null && String(row.orderId) === String(task.gptApiOrderId) &&
    ['success', 'succeeded'].includes(row.status)).map((row) => ({ cardId: card.cardId, ...row })));
  const orbit = orbitLinks.length === 1 && Number.isSafeInteger(orbitLinks[0].cardId) && orbitLinks[0].cardId > 0 ? orbitLinks[0] : null;
  const evidencePlan = canonical(provider?.plan || bill?.plan_type || orbit?.planType);
  const codeCanonical = canonical(codePlan);
  const conflict = new Set([codeCanonical, provider?.plan, canonical(bill?.plan_type), canonical(orbit?.planType)]
    .filter(Boolean)).size > 1;
  const plan = conflict ? '' : Object.hasOwn(rechargePlanLabels, evidencePlan || codeCanonical)
    ? rechargePlanLabels[evidencePlan || codeCanonical] : '';
  const emails = [provider?.email, bill?.email, orbit?.accountEmail, task.tokenPreview].filter(emailValid);
  const [email] = emails;
  const verifiedEmails = new Set(emails.map(value => value.trim().toLowerCase()));
  const tails = [...new Set([task.cardLast4, provider?.tail, bill?.card_last4, orbit?.cardLast4].filter(Boolean))];
  const tail = tails.length === 1 && /^\d{4}$/.test(tails[0]) ? tails[0] : '';
  const rawPan = typeof bill?.card_number === 'string' ? bill.card_number : '';
  const matchingCards = /^\d{12,19}$/.test(rawPan)
    ? cards.filter((card) => card.card_number === rawPan && Number.isSafeInteger(Number(card.id)) && card.last4 === tail) : [];
  const card = matchingCards.length === 1 ? matchingCards[0] : null;
  const cardId = tail && orbit && orbit.cardLast4 === tail ? 'orbitcard:' + orbit.cardId
    : card && !orbit ? 'recharge:' + card.id : '';
  const savedNumber = card?.card_number || (orbit && orbitCards.find(row => Number(row.cardId) === orbit.cardId)?.cardNumber) || rawPan;
  const terminal = runtimeEntries.find((entry) => entry.jobKey === task.jobKey && entry.source === 'task' &&
    /^任务结束 status=success progress=100(?: |$)/.test(entry.text) && Number.isSafeInteger(entry.ts));
  const billCompleted = utcInstant(bill?.payment_time);
  const taskUpdated = utcInstant(task.updatedAt);
  const validTaskUpdated = Number.isFinite(taskUpdated) && Number.isFinite(created) &&
    taskUpdated >= created && taskUpdated <= now && taskUpdated - created <= 24 * 3600000 ? taskUpdated : NaN;
  const completed = [provider?.completedAt, terminal?.ts, billCompleted, validTaskUpdated]
    .find((ts) => Number.isFinite(ts) && ts >= created && ts <= now);
  const start = Number.isFinite(completed) ? beijing(completed) : '';
  const billAmount = bill && bill.amount != null ? String(bill.amount).trim() : '';
  const billCurrency = bill && typeof bill.currency === 'string' ? bill.currency.trim().toUpperCase() : '';
  const billPaid = Boolean(bill && validMoney(billAmount) && /[1-9]/.test(billAmount) && currencies.includes(billCurrency));
  const paidAmount = provider?.paidAmount || (billPaid ? billAmount : '');
  const paidCurrency = provider?.paidAmount ? provider.paidCurrency : (billPaid ? billCurrency : '');
  const owner = lookupRechargeCodeOwner(ownerData, code);
  const submitterId = !owner && typeof submittedOwner === 'string' ? submittedOwner.trim() : '';
  const firstUse = cardId && orbit && Number.isSafeInteger(orbit.useNumber) && orbit.useNumber >= 1
    ? orbit.useNumber === 1
    : cardId && card && Number(card.usage_count) === 1 && bill &&
      Math.abs(utcInstant(card.last_used_at) - utcInstant(bill.payment_time)) < 60000 ? true : undefined;
  const needs = [
    !emailValid(email) && '邮箱证据待核对',
    !plan && '套餐证据待核对',
    !start && '开通时间待核对',
    !paidAmount && '实扣金额待核对',
    !tail && '卡尾待核对',
    !cardId && '银行卡归属待核对',
    !code && '充值码待核对',
    typeof firstUse !== 'boolean' && '首次开卡费待核对'
  ].filter(Boolean);
  return {
    jobKey: task.jobKey, email: email?.trim() || '', plan, start,
    completedAt: start ? new Date(completed).toISOString() : '',
    expiry: start ? expiryFor(start) : '',
    paidAmount, paidCurrency,
    paymentId: tail, cardId, employeeId: owner?.employeeId || submitterId || '',
    code, rechargeCode: code,
    ...(/^\d{12,19}$/.test(savedNumber || '') && tail && savedNumber.endsWith(tail) && { proCardNumber: savedNumber }),
    firstUse, needs, conflict: conflict || verifiedEmails.size > 1,
    codeRenewal: Boolean(code && (bill || provider) && emailValid(email) && verifiedEmails.size === 1 && plan && start)
  };
}

export function buildRechargeOrder(evidence, settings, at) {
  const { jobKey, email, plan, start, expiry, completedAt, paidAmount, paidCurrency, paymentId, cardId, employeeId, rechargeCode, code } = evidence;
  return {
    product: 'GPT', businessType: '续费', accountSource: '客户自有', accountId: '',
    taskId: jobKey, source: '线上代充', email, plan, payment: '银行卡', paymentId, cardId,
    rechargeCode: rechargeCode || code || '',
    entitlementStatus: 'active',
    ...(evidence.proCardNumber && { proCardNumber: evidence.proCardNumber }),
    paidAmount, paidCurrency, paidConfirmed: Boolean(paidAmount && paidCurrency),
    receiptConfirmed: false, costConfirmed: false, costBasis: 'standard',
    costSettings: { ...fallbackRules, ...settings?.costSettings, currency: 'CNY' }, rates: {},
    saleCurrency: 'CNY', saleAmount: settings?.orderPrices?.GPT?.[plan]?.CNY || '',
    emailCostAmount: '0', emailCostCurrency: 'CNY', start, expiry, rechargeCompletedAt: completedAt,
    createdAt: beijing(at).replace('T', ' '), createdBy: '自动充值', createdById: employeeId, rechargeOwnerId: employeeId,
    updatedBy: '', updatedById: '', customerId: '', notes: '', version: 1,
    refunds: [], bankReturns: [], corrections: [], financialEvidence: paidAmount && paidCurrency ? [{
      kind: 'payment', amount: paidAmount, currency: paidCurrency, payment: '银行卡', cardId,
      at: completedAt || ''
    }] : [],
    issueFeeSnapshot: { cardId, applied: false, pending: true }
  };
}

const publicSummary = ({ jobKey, needs, orderNo }) => ({ jobKey, needs, orderNo: orderNo || '' });

export function readWorkspaceOrderReceipt(store, jobKey) {
  if (!store || !jobPattern.test(jobKey)) return null;
  const matches = (store.featureDocument(domain).data?.rows || []).filter(row => row.jobKey === jobKey);
  const [link] = matches;
  if (matches.length !== 1 || link.excluded || !/^OD-LOCAL-\d{1,12}$/.test(link.orderNo || '') ||
      link.needs?.some(reason => [rechargeAdmissionConflict, rechargeEvidenceConflict, rechargeAdmissionPending].includes(reason))) return null;
  const orders = (store.load('commerce').data?.orders || []).filter(order => order.taskId === jobKey && automaticGptOrder(order));
  const [order] = orders;
  if (orders.length !== 1 || order.orderNo !== link.orderNo) return null;
  const code = rechargeCodeKey(order.rechargeCode || order.cdk);
  if (!code) return null;
  const cardLast4 = typeof order.paymentId === 'string' && /^\d{4}$/.test(order.paymentId) ? order.paymentId : '';
  const confirmedAt = utcInstant(order.rechargeCompletedAt);
  return {
    orderNo: order.orderNo,
    ...(Object.values(rechargePlanLabels).includes(order.plan) && { plan: order.plan }),
    ...(emailValid(order.email) && { accountEmail: order.email.trim() }),
    ...(code.length > 4 && /^[A-Z0-9]{4}$/.test(code.slice(-4)) && { codeTail: code.slice(-4) }),
    ...(cardLast4 && { cardLast4 }),
    ...(cardLast4 && order.payment === '银行卡' && /^recharge:[1-9]\d*$/.test(order.cardId) && { method: 'card' }),
    ...(Number.isFinite(confirmedAt) && { confirmedAt })
  };
}

export function createRechargeOrderSync({ store, client, publicOrigin, quoteService, background = false, onStatus, clock = Date.now }) {
  const startAt = clock();
  let running;
  let lastError = '';
  async function readBills(date) {
    const bills = [];
    let more = false;
    for (let page = 1; page <= maxBillPages; page++) {
      const result = await client.get('/api/admin/billing?status=success&start_date=' + date + '&page=' + page);
      if (!Array.isArray(result.records)) throw new Error('代充账单格式不正确');
      bills.push(...result.records);
      if (page * 20 >= result.total || !result.records.length) break;
      more ||= page === maxBillPages;
    }
    return { bills, more };
  }

  async function scan(apply, selected, retry, committed) {
    let checkpoint = store.featureDocument(domain);
    if (apply && !checkpoint.data) checkpoint = store.saveFeatureDocument(domain, checkpoint.version, { since: startAt, rows: [] });
    let saved = checkpoint.data || { since: startAt, rows: [] };
    const jobs = new Set(selected || []);
    let more = false;
    let nextOffset = 100;
    for (let page = 0; !selected && page < maxSessionPages; page++) {
      const offset = page === 0 ? 0 : (saved.scanOffset || 100) + (page - 1) * 100;
      const result = await client.get('/api/admin/sessions?limit=100&offset=' + offset);
      if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total))
        throw new Error('代充 Session 记录格式不正确');
      for (const row of result.items)
        if (row.status === 'success' && jobPattern.test(row.job_key || '')) jobs.add(row.job_key);
      if (offset + result.items.length >= result.total || !result.items.length) {
        nextOffset = 100;
        break;
      }
      nextOffset = offset + 100;
      more = page === maxSessionPages - 1;
    }
    if (apply && !selected) saved = store.rememberRechargeSessions([...jobs], nextOffset, clock());
    const prior = new Map(saved.rows.map((row) => [row.jobKey, row]));
    if (!selected) {
      for (const row of saved.rows) {
        if (hasReadbackNeeds(row) && !row.excluded && (retry || !isRemovedTask(row))) jobs.add(row.jobKey);
      }
    }
    const candidates = [...jobs].filter((id) => {
      const row = prior.get(id);
      if (!selected && !retry && isRemovedTask(row)) return false;
      return !row?.excluded && !(row?.orderNo && !hasReadbackNeeds(row)) &&
        (selected || !row?.checkedAt || (retry && retryable(row)) || clock() - row.checkedAt >= retryAfter);
    })
      .sort((a, b) => (prior.get(a)?.checkedAt || 0) - (prior.get(b)?.checkedAt || 0));
    if (!candidates.length) return { rows: [], more, checked: !selected };
    const date = beijing(saved.since).slice(0, 10);
    let sharedCodes, shared;
    async function evidenceSources() {
      shared ??= Promise.allSettled([client.get('/api/admin/cards'), readBills(date)])
        .then(([cardResult, billingResult]) => {
          if (committed && [cardResult, billingResult].some(result => result.status !== 'fulfilled'))
            throw new Error('committed_evidence_unavailable');
          more ||= billingResult.status === 'fulfilled' && billingResult.value.more;
          return {
            cards: cardResult.status === 'fulfilled' && Array.isArray(cardResult.value?.cards) ? cardResult.value.cards : [],
            bills: billingResult.status === 'fulfilled' ? billingResult.value.bills : []
          };
        });
      return shared;
    }
    const ownerData = store.featureDocument('recharge-codes').data;
    const submitters = saved.submitters && typeof saved.submitters === 'object' ? saved.submitters : null;
    const settings = store.load('settings').data;
    const rows = [];
    for (const jobKey of candidates.slice(0, maxChecks)) {
      const checkedAt = clock();
      const previous = prior.get(jobKey);
      const firstPendingAt = previous && orderPending(previous) ? previous.firstPendingAt || previous.checkedAt : null;
      const saveStatus = (fields, details) => {
        const row = { jobKey, checkedAt, ...(firstPendingAt && { firstPendingAt }), ...fields };
        return apply ? store.applyRechargeOrder({ since: saved.since, row, ...details }) : row;
      };
      let result;
      let taskRead = false;
      try {
        const { task, runtimeEntries } = await client.get('/api/admin/task-logs/' + jobKey);
        taskRead = true;
        if (task?.jobKey !== jobKey) {
          if (committed || prior.has(jobKey)) throw new Error('未取得对应的代充任务');
          continue;
        }
        if (task.status !== 'success') continue;
        if (!rechargeCodeKey(task.cdk)) {
          if (apply) saveStatus({ excluded: true, needs: [] });
          continue;
        }
        if (apply && committed) store.rememberRechargeSessions([jobKey], saved.scanOffset, checkedAt);
        const codes = await (sharedCodes ??= Promise.resolve().then(() => client.listCodes()));
        if (!Array.isArray(codes)) throw new Error('代充码列表格式不正确');
        const admission = await readRechargeAdmission(task, codes, client);
        if (!admission.code) {
          rows.push(publicSummary(saveStatus({ needs: [admission.needs] })));
          continue;
        }
        const { cards, bills } = await evidenceSources();
        let orbitCards = [];
        if (typeof task.gptApiOrderId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(task.gptApiOrderId)) {
          try {
            const related = await client.get('/api/admin/orbitcard/usage?page_size=20&recharge_status=success&keyword=' +
              encodeURIComponent(task.gptApiOrderId));
            if (Array.isArray(related.cards)) orbitCards = related.cards;
          } catch (error) { if (committed) throw error; }
        }
        const evidence = rechargeOrderEvidence(task, {
          bills, codes: [admission.code], cards, orbitCards, ownerData,
          submittedOwner: submitters?.[jobKey], runtimeEntries, now: checkedAt
        });
        if (evidence.conflict) {
          rows.push(publicSummary(saveStatus({ needs: [rechargeEvidenceConflict] })));
          continue;
        }
        const completed = utcInstant(evidence.completedAt);
        const created = utcInstant(task.createdAt);
        if (!(completed >= saved.since || !Number.isFinite(completed) && created >= saved.since)) {
          if (apply) saveStatus({
            excluded: Number.isFinite(completed),
            needs: Number.isFinite(completed) ? [] : ['无法确认该任务在启用后开通']
          });
          continue;
        }
        const order = buildRechargeOrder(evidence, settings, checkedAt);
        if (apply && quoteService?.enabled && order.start && order.paidCurrency) {
          try { order.fxSnapshot = await quoteService.snapshotFor(order); } catch {}
          if (!order.fxSnapshot) evidence.needs.push('订单汇率尚未取得');
        }
        result = saveStatus({ needs: evidence.needs }, { order, admission: admission.code,
          firstUse: evidence.firstUse, codeRenewal: evidence.codeRenewal });
      } catch (error) {
        result = saveStatus({ needs: [!taskRead && error.upstreamStatus === 404
          ? taskRemoved : readbackFailure] });
      }
      rows.push(publicSummary(result));
    }
    return { rows, more: more || candidates.length > maxChecks, checked: true };
  }
  function run({ apply = false, jobKeys, retry = false, committed = false } = {}) {
    if (running) return Promise.reject(Object.assign(new Error('同步正在进行，请稍后查看'), { status: 409 }));
    running = scan(apply, jobKeys, retry, committed).then(({ checked, ...result }) => {
      const saved = apply ? store.featureDocument(domain).data?.rows || [] : [];
      if (apply) {
        const failed = result.rows.some(failedReadback);
        const pendingReadback = saved.some(failedReadback);
        if (failed || pendingReadback) lastError = '有代充任务暂未取得入单回执，可重试读取';
        else if (checked) lastError = '';
        if (failed) onStatus?.(false);
        else if (checked && !pendingReadback) onStatus?.(true);
      }
      return retry ? { ...result, pending: saved.filter(pendingRetry).length } : result;
    }).catch((error) => {
      if (apply) {
        lastError = '最近一轮读取失败，等待重试';
        onStatus?.(false);
      }
      throw error;
    }).finally(() => { running = undefined; });
    return running;
  }
  async function handle(request, response, actor) {
    const send = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    if (!['admin', 'super'].includes(actor?.role)) return send(403, { error: '没有同步订单的权限' });
    if (request.headers['sec-fetch-site'] === 'cross-site') return send(403, { error: '请求来源未通过校验' });
    if (request.method === 'GET') {
      const data = store.featureDocument(domain).data;
      return send(200, { background, running: Boolean(running), since: new Date(data?.since ?? startAt).toISOString(), lastError,
        rows: (data?.rows || []).filter((row) => !row.excluded).slice(-100).reverse().map(publicSummary) });
    }
    if (request.method !== 'POST' || request.headers.origin !== (publicOrigin || `http://${request.headers.host}`))
      return send(403, { error: '请求来源未通过校验' });
    try {
      let raw = '';
      for await (const chunk of request) {
        raw += chunk;
        if (raw.length > 1024) throw new Error('请求过长');
      }
      const { mode, jobKeys } = JSON.parse(raw);
      if (mode === 'retry') {
        if (!background) return send(409, { error: '自动入单尚未启用' });
        if (jobKeys !== undefined) return send(400, { error: '请重试系统记录的待入单任务' });
        return send(200, await run({ apply: true, retry: true }));
      }
      if (!['preview', 'apply'].includes(mode)) return send(400, { error: '请选择预览或同步' });
      if ((mode === 'apply' || jobKeys !== undefined) && (!Array.isArray(jobKeys) || !jobKeys.length ||
        jobKeys.length > maxChecks || jobKeys.some((id) => typeof id !== 'string' || !jobPattern.test(id))))
        return send(400, { error: '请选择已核对的代充任务' });
      return send(200, await run({ apply: mode === 'apply', jobKeys: jobKeys && [...new Set(jobKeys)] }));
    } catch (error) {
      return send(error.status === 409 ? 409 : 503, { error: error.status === 409 ? error.message : '代充资料暂时无法同步' });
    }
  }
  return { handle, run,
    healthView() {
      const stored = store.featureDocument(domain).data;
      if (!stored) return null;
      let pending = 0, oldestPendingAt = null, lastImportedAt = null;
      let technicalPending = 0, lastTechnicalFailureAt = null, reviewPending = 0, oldestReviewAt = null;
      for (const row of stored.rows || []) {
        if (row.excluded) continue;
        if (orderPending(row)) {
          pending++;
          const pendingAt = row.firstPendingAt || row.checkedAt;
          if (pendingAt && (!oldestPendingAt || pendingAt < oldestPendingAt)) oldestPendingAt = pendingAt;
          if (failedReadback(row)) {
            technicalPending++;
            if (row.checkedAt > (lastTechnicalFailureAt || 0)) lastTechnicalFailureAt = row.checkedAt;
          } else if (row.checkedAt && hasReadbackNeeds(row)) {
            reviewPending++;
            if (!oldestReviewAt || pendingAt < oldestReviewAt) oldestReviewAt = pendingAt;
          }
        } else if (row.checkedAt > (lastImportedAt || 0)) lastImportedAt = row.checkedAt;
      }
      return { pending, oldestPendingAt, lastImportedAt, technicalPending, lastTechnicalFailureAt, reviewPending, oldestReviewAt };
    },
    eventBoundary() {
      let current = store.featureDocument(domain);
      if (!current.data) current = store.saveFeatureDocument(domain, current.version, { since: startAt, rows: [] });
      if (!Number.isFinite(current.data.since) || current.data.since <= 0) throw new Error('入单启用边界无效');
      return Math.floor(current.data.since / 1000);
    },
    pendingJobs: () => (store.featureDocument(domain).data?.rows || []).filter(orderPending).map(row => row.jobKey),
    async runCommitted(command) {
      const result = await run({ ...command, committed: true });
      if (result.rows.some(failedReadback)) throw new Error('committed_readback_unavailable');
      return result;
    }
  };
}
