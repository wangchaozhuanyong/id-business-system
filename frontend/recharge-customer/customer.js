import { createRedemptionPresentation, redemptionPlanLabels } from '../../modules/recharge/codexdaichong/redemption-presentation.mjs';

(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const live = document.body.hasAttribute('data-customer-read');
  const presentation = createRedemptionPresentation(redemptionPlanLabels);
  const productName = plan => {
    const name = presentation.planLabel(plan);
    return name ? 'ChatGPT ' + name : '';
  };
  const statusLabels = { available: '可用', reserved: '处理中或暂不可用', used: '兑换码已使用', review: '结果待核对' };
  const samples = new Map([
    ['DEMO-PLUS', { plan: 'plus', email: 'lin@example.test', currentPlan: 'free' }],
    ['DEMO-PRO100', { plan: 'pro100', email: 'chen@example.test', currentPlan: 'plus' }],
    ['DEMO-PRO200', { plan: 'pro200', email: 'sun@example.test', currentPlan: 'pro100' }],
    ['DEMO-PRO500', { plan: 'pro500', email: 'wu@example.test', currentPlan: 'pro200' }]
  ]);
  const records = new Map();
  const keyOf = input => input.value.trim().toUpperCase();
  const stages = ['已受理', '正在确认订阅', '充值完成'];
  let view = 'redeem', verifiedCode = '', verifiedPlan = '', receipt, pasteRevision = 0;
  let verifyRequest, queryRequest;
  const code = el('code'), json = el('session-json');
  const set = (id, text) => { el(id).textContent = text; };
  function feedback(id, message = '', state = '') {
    set(id, message);
    el(id).dataset.state = state;
  }
  function readAccount() {
    if (!json.value.trim()) return {};
    if (json.value.length > json.maxLength) return { error: '账号资料过长，请核对后重新粘贴。' };
    let value;
    try { value = JSON.parse(json.value); }
    catch { return { error: 'JSON 格式不完整，请重新粘贴。' }; }
    const account = presentation.accountSummary(value, {
      decodeClaims: encoded => JSON.parse(new TextDecoder().decode(
        Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))))
    });
    if (!account.email) return { error: '账号资料中没有可识别的邮箱。' };
    if (!live && !account.email.toLowerCase().endsWith('.test'))
      return { error: '设计预览使用示例账号。可点击「填入示例」体验。' };
    return account;
  }
  function render(clearNotice = true) {
    const phase = receipt?.status || 'editing', editing = !receipt;
    const account = editing ? readAccount() : receipt;
    const product = productName(verifiedPlan);
    if (clearNotice) feedback('submit-feedback');
    set('account-email', account?.email || '待填写');
    el('copy-email').hidden = !account?.email;
    set('current-plan', account?.plan || '待识别');
    set('redeem-plan', product || '验码后显示');
    set('side-plan', product || '待确认');
    set('side-title', phase === 'complete' ? '充值成功' : '充值进度');
    el('side-title').parentElement.hidden = live;
    set('side-state', phase === 'complete' ? '已完成' : phase === 'running' ? '办理中' : product ? '已验码' : '待验码');
    code.readOnly = !editing;
    json.readOnly = !editing;
    el('sample').disabled = !editing;
    el('verify').disabled = !editing || Boolean(product);
    set('verify', product ? '已验证' : code.value.trim() ? '验证兑换码' : '粘贴验证');
    el('paste-json').disabled = !editing;
    el('clear-json').disabled = !editing || !json.value;
    el('submit').disabled = live || !editing || !product || !account?.email || records.has(verifiedCode);
    if (editing) feedback('json-feedback', account.error || '', account.error ? 'error' : '');
    el('initial-progress').hidden = live || phase !== 'editing';
    el('running-progress').hidden = phase !== 'running';
    el('result').hidden = phase !== 'complete';
    document.body.dataset.phase = phase;
  }
  function select(tab) {
    ++pasteRevision;
    view = tab;
    for (const name of ['redeem', 'query']) {
      const active = tab === name, button = el('tab-' + name);
      el(name + '-view').hidden = !active;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    if (tab === 'query' && verifiedCode && !el('query-code').value) el('query-code').value = verifiedCode;
  }
  for (const tab of ['redeem', 'query']) {
    const button = el('tab-' + tab);
    button.addEventListener('click', () => select(tab));
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'redeem' : event.key === 'End' ? 'query' : tab === 'redeem' ? 'query' : 'redeem';
      select(next);
      el('tab-' + next).focus();
    });
  }
  async function pasteInto(input, id) {
    const revision = ++pasteRevision;
    const current = () => revision === pasteRevision && view === 'redeem' && !receipt;
    try {
      const value = await navigator.clipboard.readText();
      if (!current()) return false;
      if (!value.trim()) { feedback(id, '剪贴板为空，请在输入框中粘贴。', 'error'); return false; }
      input.value = value.trim();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    } catch {
      if (current()) { feedback(id, '请在输入框中手动粘贴。', 'error'); input.focus(); }
      return false;
    }
  }
  async function readStatus(key, signal) {
    if (key.length > code.maxLength) return { error: '兑换码过长，请核对后重试。' };
    const response = await fetch('/api/recharge/customer/status', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
      cache: 'no-store', redirect: 'error', signal, body: JSON.stringify({ code: key })
    });
    if (response.status === 429) return { error: '查询过于频繁，请稍后重试。' };
    if (response.status === 400 || response.status === 404) return { error: '未找到可用的本站兑换码，请核对后重试。' };
    if (!response.ok) throw new Error();
    const { plan, status } = await response.json();
    if (!Object.hasOwn(redemptionPlanLabels, plan) || !Object.hasOwn(statusLabels, status)) throw new Error();
    return { plan, status };
  }
  async function verify() {
    if (receipt) return;
    const key = keyOf(code), sample = samples.get(key);
    verifyRequest?.abort();
    if (live) {
      verifiedCode = verifiedPlan = '';
      render();
      if (!key) return feedback('code-feedback', '请填写兑换码。', 'error');
      const request = new AbortController();
      verifyRequest = request;
      feedback('code-feedback', '正在核对兑换码…');
      const result = await readStatus(key, request.signal).catch(() => ({ error: '暂时无法核对兑换码，请稍后重试。' }));
      if (request.signal.aborted || verifyRequest !== request || keyOf(code) !== key) return;
      verifyRequest = undefined;
      code.setAttribute('aria-invalid', String(Boolean(result.error)));
      if (result.status === 'available') {
        verifiedCode = key;
        verifiedPlan = result.plan;
      }
      feedback('code-feedback', result.error || statusLabels[result.status] + ' · ' + productName(result.plan),
        result.error ? 'error' : result.status === 'available' ? 'success' : '');
      render();
      return;
    }
    verifiedCode = sample ? key : '';
    verifiedPlan = sample?.plan || '';
    code.setAttribute('aria-invalid', String(!sample));
    feedback('code-feedback', sample ? '兑换码有效，套餐为 ' + productName(sample.plan) + '。' : '请核对示例兑换码，或点击「填入示例」。', sample ? 'success' : 'error');
    render();
    if (records.has(verifiedCode)) {
      feedback('code-feedback', '此码已有订单，可在「查询进度」查看。');
      el('query-code').value = verifiedCode;
      select('query');
      query();
      el('tab-query').focus();
    }
  }
  code.addEventListener('input', () => {
    ++pasteRevision;
    verifyRequest?.abort();
    verifiedCode = verifiedPlan = '';
    code.removeAttribute('aria-invalid');
    feedback('code-feedback');
    render();
  });
  code.addEventListener('paste', event => {
    if (!event.clipboardData || receipt) return;
    event.preventDefault();
    code.value = event.clipboardData.getData('text/plain').trim();
    ++pasteRevision;
    verify();
  });
  code.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); verify(); } });
  el('verify').addEventListener('click', async () => {
    if (code.value.trim() || await pasteInto(code, 'code-feedback')) verify();
  });
  json.addEventListener('input', () => { ++pasteRevision; feedback('email-feedback'); render(); });
  el('paste-json').addEventListener('click', () => { void pasteInto(json, 'json-feedback'); });
  el('clear-json').addEventListener('click', () => { ++pasteRevision; json.value = ''; feedback('email-feedback'); render(); json.focus(); });
  el('copy-email').addEventListener('click', async () => {
    const value = readAccount().email;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      if (readAccount().email === value) feedback('email-feedback', '邮箱已复制。', 'success');
    } catch { if (readAccount().email === value) feedback('email-feedback', '请选中目标邮箱手动复制。', 'error'); }
  });
  el('sample').addEventListener('click', () => {
    if (live) return;
    ++pasteRevision;
    const unused = [...samples.keys()].filter(key => !records.has(key));
    const next = unused.includes(keyOf(code)) ? keyOf(code) : unused[0];
    if (!next) {
      feedback('code-feedback', '四张示例兑换码均已使用，可在「查询进度」查看记录。');
      return;
    }
    const sample = samples.get(next);
    code.value = next;
    json.value = JSON.stringify({ user: { email: sample.email }, account: { planType: sample.currentPlan } }, null, 2);
    feedback('email-feedback');
    verify();
  });
  function progress(index) {
    el('progress-list').replaceChildren(...stages.map((title, n) => {
      const row = document.createElement('li');
      row.textContent = title;
      row.dataset.state = n < index ? 'done' : n === index ? 'active' : 'pending';
      if (n === index) row.setAttribute('aria-current', 'step');
      return row;
    }));
  }
  function paintReceipt() {
    const fields = { 'result-email': receipt.email, 'result-plan': receipt.product, 'result-order': receipt.order,
      'detail-order': receipt.order, 'detail-account': receipt.email, 'detail-plan': receipt.product,
      'result-time': receipt.confirmedAt, 'detail-status': '充值成功（示例）', 'detail-time': receipt.confirmedAt, 'detail-ref': receipt.reference };
    for (const [id, value] of Object.entries(fields)) set(id, value);
  }
  el('submit').addEventListener('click', () => {
    if (live) return;
    const a = readAccount();
    if (!verifiedCode || verifiedCode !== keyOf(code) || !a.email || receipt || records.has(verifiedCode)) return;
    ++pasteRevision;
    const number = String(records.size + 1).padStart(4, '0');
    const record = { code: verifiedCode, email: a.email, plan: a.plan, product: productName(verifiedPlan),
      order: 'DEMO-' + number, reference: 'demo_flow_' + number, time: presentation.textTime(Date.now()), status: 'running' };
    records.set(verifiedCode, record);
    receipt = record;
    json.value = '';
    progress(0);
    render();
    el('running-progress').scrollIntoView({ block: 'nearest' });
    window.setTimeout(() => { if (receipt === record) progress(1); }, 700);
    window.setTimeout(() => {
      record.status = 'complete';
      record.confirmedAt = presentation.textTime(Date.now());
      if (!el('query-result').hidden && keyOf(el('query-code')) === record.code) query();
      if (receipt !== record) return;
      paintReceipt();
      render();
      if (view === 'redeem') {
        el('result').tabIndex = -1;
        el('result').focus({ preventScroll: true });
        el('result').scrollIntoView({ block: 'nearest' });
      }
    }, 1700);
  });
  async function query() {
    el('query-result').hidden = true;
    const key = keyOf(el('query-code')), sample = samples.get(key), record = records.get(key);
    queryRequest?.abort();
    if (live) {
      if (!key) return feedback('query-feedback', '请填写要查询的兑换码。', 'error');
      const request = new AbortController();
      queryRequest = request;
      feedback('query-feedback', '正在查询…');
      const result = await readStatus(key, request.signal).catch(() => ({ error: '暂时无法查询，请稍后重试。' }));
      if (request.signal.aborted || queryRequest !== request || keyOf(el('query-code')) !== key) return;
      queryRequest = undefined;
      feedback('query-feedback', result.error, result.error ? 'error' : '');
      if (result.error) return;
      set('query-status', statusLabels[result.status]);
      set('query-plan', productName(result.plan));
      el('query-result').hidden = false;
      return;
    }
    if (!sample) {
      feedback('query-feedback', key ? '未找到示例记录，请核对兑换码。' : '请填写要查询的兑换码。', 'error');
      return;
    }
    feedback('query-feedback');
    set('query-status', !record ? '尚未提交' : record.status === 'running' ? '正在办理' : '已完成（示例）');
    set('query-plan', productName(sample.plan));
    set('query-order', record?.order || '—');
    queryCopy.hidden = record?.status !== 'complete';
    el('query-result').hidden = false;
  }
  el('query-code').addEventListener('input', () => {
    queryRequest?.abort();
    el('query-result').hidden = true;
    feedback('query-feedback');
  });
  el('query-code').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); query(); }
  });
  el('query-submit').addEventListener('click', query);
  const dialog = el('details');
  el('details-open').addEventListener('click', () => { feedback('detail-feedback'); dialog.showModal(); });
  el('details-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => el('details-open').focus());
  const queryCopy = document.createElement('button');
  queryCopy.type = 'button';
  queryCopy.className = 'button outline';
  queryCopy.style.marginBlockStart = '12px';
  queryCopy.textContent = '复制订单信息';
  queryCopy.hidden = true;
  el('query-result').append(queryCopy);
  for (const [button, target] of [[el('copy-receipt'), 'copy-feedback'], [el('detail-copy'), 'detail-feedback'], [queryCopy, 'query-feedback']]) {
    button.addEventListener('click', async () => {
      const recordForButton = () => button === queryCopy ? records.get(keyOf(el('query-code'))) : receipt;
      const record = recordForButton();
      if (record?.status !== 'complete') return;
      const content = presentation.orderText({ orderNo: record.order, plan: record.product,
        method: 'ChatGPT 信用卡充值', cardTail: record.code.slice(-4), recordedAt: record.time,
        status: '充值成功（示例）', account: record.email, reference: record.reference });
      try {
        await navigator.clipboard.writeText(content);
        if (record === recordForButton()) feedback(target, '已复制订单，账号已脱敏。', 'success');
      } catch {
        if (record === recordForButton()) feedback(target, '无法访问剪贴板，可选中订单信息手动复制。', 'error');
      }
    });
  }
  el('start-over').addEventListener('click', () => {
    receipt = undefined; verifiedCode = verifiedPlan = ''; code.value = ''; json.value = '';
    el('query-code').value = ''; el('query-result').hidden = true;
    for (const id of ['code-feedback', 'copy-feedback', 'email-feedback', 'query-feedback']) feedback(id);
    code.removeAttribute('aria-invalid'); render(); code.focus();
  });
  if (live) {
    set('mode-label', '客户自助服务');
    el('sample').hidden = true;
    el('service-notice').hidden = false;
    el('submit').hidden = true;
    el('query-order-row').hidden = true;
  }
  window.addEventListener('pagehide', () => {
    ++pasteRevision;
    verifyRequest?.abort();
    queryRequest?.abort();
    json.value = '';
    if (live) {
      code.value = el('query-code').value = '';
      verifiedCode = verifiedPlan = '';
      el('query-result').hidden = true;
      feedback('query-feedback');
      feedback('code-feedback');
      feedback('email-feedback');
    }
    if (!receipt) render();
  });
  for (const form of document.forms) form.addEventListener('submit', event => event.preventDefault());
  select('redeem');
  render();
})();
