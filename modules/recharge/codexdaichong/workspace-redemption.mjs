// This function is embedded only in the authenticated redemption workspace.
export function setupRedemptionWorkspace({ labels, presentation, readTask, decodeClaims, reset }) {
  const byId = id => document.getElementById(id);
  const logTab = byId('workspaceLogTab'), resultTab = byId('workspaceResultTab');
  const dialog = byId('workspaceReceiptDialog'), copyEmail = byId('workspaceCopyEmail');
  const stockList = byId('workspaceStockList');
  const { textTime, planLabel, accountSummary } = presentation;
  let result, email = '', stockDirty = true, stockRequest, lastStockRead = 0;
  const visible = () => window.idRechargeVisible && !document.hidden && byId('redeemSection').checkVisibility();

  function showAccount(session, validatedEmail, emptyLabel = '填写后显示') {
    const account = accountSummary(session, { decodeClaims, validatedEmail, emptyLabel });
    email = account.email;
    byId('workspaceAccount').textContent = email || emptyLabel;
    copyEmail.hidden = !email;
    copyEmail.textContent = '复制';
    byId('workspaceMembership').textContent = account.plan;
  }
  copyEmail.addEventListener('click', async () => {
    if (!email) return;
    const current = email;
    try { await navigator.clipboard.writeText(current); if (current === email) copyEmail.textContent = '已复制'; }
    catch { if (current === email) byId('workspaceAccountHint').textContent = '复制失败，请手动复制上方邮箱。'; }
  });

  function selectResult(show) {
    show = Boolean(show && result);
    logTab.setAttribute('aria-pressed', String(!show));
    resultTab.setAttribute('aria-pressed', String(show));
    resultTab.disabled = !result;
    byId('workspaceLogPanel').hidden = show;
    byId('workspaceResultPanel').hidden = !show;
  }
  logTab.addEventListener('click', () => selectResult(false));
  resultTab.addEventListener('click', () => selectResult(true));
  function values() {
    const r = result.receipt;
    const plan = planLabel(r.plan) || result.plan;
    return { orderNo: r.orderNo || '待同步', account: r.accountEmail || result.email || '未取得',
      plan: plan || '待确认', method: r.method === 'card' ? 'ChatGPT 信用卡充值' : '待核对',
      cardTail: r.codeTail || result.codeTail || '未取得', paymentTail: r.cardLast4 || '未取得',
      confirmedAt: textTime(r.confirmedAt || result.terminalAt), recordedAt: textTime(r.recordedAt),
      status: '充值成功', reference: result.reference };
  }
  function paintReceipt() {
    const fields = values();
    for (const note of document.querySelectorAll('[data-receipt-renewal]')) {
      note.textContent = result.renewalUnconfirmed ? '自动续订取消状态未确认，请到目标账号账单页核对。' : '';
      note.hidden = !result.renewalUnconfirmed;
    }
    for (const output of document.querySelectorAll('[data-receipt-field]')) {
      output.textContent = fields[output.dataset.receiptField];
    }
  }
  function feedback(message) {
    for (const output of document.querySelectorAll('[data-receipt-feedback]')) output.textContent = message;
  }
  function clearResult() {
    result = undefined;
    if (dialog.open) dialog.close();
    const more = dialog.querySelector('details');
    if (more) more.open = false;
    for (const output of document.querySelectorAll('[data-receipt-field]')) output.textContent = '—';
    feedback('');
    selectResult(false);
  }
  function showResult(data, code, plan) {
    result = { jobKey: data.jobKey, email, plan, reference: 'flow_' + crypto.randomUUID(),
      codeTail: code?.length > 4 && /[a-z0-9]{4}$/i.test(code) ? code.slice(-4) : '',
      terminalAt: data.terminalAt, renewalUnconfirmed: data.renewalUnconfirmed === true, receipt: data.receipt || {} };
    paintReceipt();
    selectResult(true);
    stockDirty = true;
    void refreshStock();
  }
  function completeReceipt() {
    const current = result;
    if (!current) return;
    const r = current.receipt;
    if (r.orderNo && r.confirmedAt && r.recordedAt && r.method && (r.method !== 'card' || r.cardLast4)) return;
    if (!current.pending) current.pending = readTask(current.jobKey, true).then(data => {
      if (current === result && data.status === 'success' && data.receipt) {
        Object.assign(current.receipt, data.receipt);
        paintReceipt();
      }
    }).catch(() => {}).finally(() => { current.pending = undefined; });
    return current.pending;
  }
  function positionDialog() {
    if (!dialog.open || !window.frameElement) return;
    const frame = window.frameElement.getBoundingClientRect();
    const visibleTop = Math.max(0, parent.document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0);
    const top = Math.max(0, visibleTop - frame.top);
    const height = Math.max(0, Math.min(frame.bottom, parent.innerHeight) - Math.max(visibleTop, frame.top));
    dialog.style.top = top + 'px';
    dialog.style.height = height + 'px';
  }
  byId('workspaceReceiptOpen').addEventListener('click', () => {
    if (!result) return;
    feedback('');
    dialog.showModal();
    positionDialog();
    if (window.frameElement) {
      parent.addEventListener('scroll', positionDialog, true);
      parent.addEventListener('resize', positionDialog);
    }
    void completeReceipt();
  });
  function detachDialog() {
    if (window.frameElement) {
      parent.removeEventListener('scroll', positionDialog, true);
      parent.removeEventListener('resize', positionDialog);
    }
  }
  dialog.addEventListener('close', detachDialog);
  window.addEventListener('pagehide', detachDialog);
  byId('workspaceReceiptClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom) dialog.close();
  });
  for (const button of document.querySelectorAll('[data-copy-receipt]')) button.addEventListener('click', async () => {
    const current = result;
    if (!current) return;
    const orderText = async () => {
      await completeReceipt();
      if (current !== result) throw new Error();
      return presentation.orderText(values());
    };
    try {
      // Reserve the clipboard write during the click, including on browsers that require user activation.
      if (window.ClipboardItem && navigator.clipboard.write) {
        const blob = orderText().then(value => new Blob([value], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } else await navigator.clipboard.writeText(await orderText());
      if (current === result) feedback('订单信息已复制');
    } catch { if (current === result) feedback('复制失败，请在充值详情中核对信息。'); }
  });
  for (const button of document.querySelectorAll('[data-copy-delivery]')) button.addEventListener('click', async () => {
    const current = result;
    if (!current) return;
    const deliveryText = async () => {
      await completeReceipt();
      if (current !== result) throw new Error();
      const v = values();
      const lines = [
        '您的 ChatGPT 订阅已充值成功！',
        '开通账号：' + v.account,
        '开通套餐：' + v.plan,
        '开通时间：' + v.confirmedAt,
        '使用提示：如页面仍显示旧套餐，请刷新 ChatGPT 页面或重新打开即可生效。如有问题随时联系客服。'
      ];
      return lines.join('\n');
    };
    try {
      if (window.ClipboardItem && navigator.clipboard.write) {
        const blob = deliveryText().then(value => new Blob([value], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } else await navigator.clipboard.writeText(await deliveryText());
      if (current === result) feedback('客户交付话术已复制，可直接发送给客户');
    } catch { if (current === result) feedback('复制失败，请手动整理交付信息。'); }
  });
  byId('workspaceResultReset').addEventListener('click', () => { reset(); byId('cdkInput').focus(); });

  async function refreshStock() {
    if (!stockList || stockRequest || !visible() || (!stockDirty && Date.now() - lastStockRead < 60_000)) return;
    lastStockRead = Date.now();
    stockDirty = false;
    stockRequest = true;
    try {
      const response = await fetch('/api/workspace/stock', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error();
      const body = await response.json();
      if (!body.success || !Array.isArray(body.plans)) throw new Error();
      const rows = Object.keys(labels).map(plan => {
        const row = body.plans.find(item => item?.plan === plan);
        if (!Number.isSafeInteger(row?.availableCards) || row.availableCards < 0 ||
            !(row.remainingUses === null || Number.isSafeInteger(row.remainingUses) && row.remainingUses >= 0)) throw new Error();
        const item = document.createElement('li'), name = document.createElement('strong');
        const capacity = document.createElement('span'), cards = document.createElement('small');
        const amount = document.createElement('b'), unit = document.createElement('span');
        const available = row.availableCards > 0 && row.remainingUses !== 0;
        name.textContent = labels[plan];
        amount.textContent = !available ? '0' : row.remainingUses === null ? '∞' : String(row.remainingUses);
        unit.textContent = !available ? '暂无库存' : row.remainingUses === null ? '未设次数上限' : '次';
        capacity.className = 'workspace-stock-capacity';
        if (available && row.remainingUses !== null) capacity.append('可充值');
        capacity.append(amount, unit);
        const availableLabel = document.createElement('span');
        availableLabel.textContent = '可用 ';
        cards.append(availableLabel, row.availableCards + ' 张卡');
        item.dataset.available = String(available);
        item.append(name, capacity, cards);
        return item;
      });
      stockList.replaceChildren(...rows);
    } catch {
      const item = document.createElement('li'), again = document.createElement('button');
      item.textContent = '库存暂时无法读取 ';
      again.type = 'button'; again.className = 'btn-secondary'; again.textContent = '重试';
      again.addEventListener('click', () => { stockDirty = true; void refreshStock(); });
      item.append(again); stockList.replaceChildren(item);
    } finally {
      stockRequest = false;
      if (stockDirty) void refreshStock();
    }
  }
  function invalidateStock() { stockDirty = true; void refreshStock(); }
  return { showAccount, showResult, clearResult, refreshStock, invalidateStock, visible };
}
