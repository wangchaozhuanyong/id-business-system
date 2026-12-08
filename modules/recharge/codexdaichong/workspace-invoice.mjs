import { workspaceIcon } from './workspace-guide.mjs';

const invoiceGuideSteps = [
  ['登录 ChatGPT 账号', '使用已开通 Plus / Pro 的账号登录 chatgpt.com。'],
  ['进入订阅与账单', '点击左下角头像 → Settings（设置）→ Account（账户）→ Manage（管理订阅）。'],
  ['查看付款记录', '在 Stripe 账单页面找到对应扣款记录，点击 View invoice / Download invoice 下载 PDF 发票。'],
  ['修改账单信息（可选）', '如需公司抬头或税号，可在 Billing 页面更新 Billing details，后续发票将按新信息生成。']
];

export const workspaceInvoicePanel = `
  <div class="workspace-invoice">
    <section class="workspace-invoice__form" aria-label="发票助手">
      <label for="invoiceSessionInput" class="workspace-sr-only">账号资料</label>
      <div class="workspace-invoice__editor">
        <textarea id="invoiceSessionInput" class="import-textarea" rows="5" autocomplete="off" spellcheck="false"
          placeholder="粘贴目标账号的 Session JSON（保留 user、expires、accessToken 等完整字段）。发票由 OpenAI 官方账单系统出具，本工具仅在内部查询订阅信息与提供账单入口，Session 仅用于本次查询，不会被保存。"></textarea>
        <div class="workspace-clipboard-actions" data-workspace-clipboard="invoiceSessionInput">
          <button type="button" class="btn-secondary" data-paste aria-label="粘贴账号资料">粘贴</button>
          <button type="button" class="btn-secondary" data-clear aria-label="清空账号资料" disabled>清空</button>
        </div>
        <p class="field-hint workspace-clipboard-status" id="invoiceSessionInputClipboardStatus" role="status"></p>
      </div>
      <div class="workspace-invoice__actions">
        <button type="button" id="invoiceCheckBtn" class="btn-primary" disabled>
          <span class="btn-text">查询订阅</span>
          <span class="loader"></span>
        </button>
      </div>
      <p id="invoiceStatusMessage" class="workspace-invoice__feedback" role="status" aria-live="polite"></p>
      <details class="subscription-guide-panel workspace-invoice__guide">
        <summary>发票下载步骤指引</summary>
        <ol class="workspace-invoice__steps">
          ${invoiceGuideSteps.map(([title, desc], i) => `
            <li>
              <span class="workspace-step-number" aria-hidden="true">${i + 1}</span>
              <div><strong>${title}</strong><p>${desc}</p></div>
            </li>`).join('')}
        </ol>
      </details>
    </section>
    <aside class="workspace-invoice__result" aria-labelledby="workspace-invoice-result-title">
      <div class="workspace-invoice__result-head">
        <h3 id="workspace-invoice-result-title">订阅与账单信息</h3>
        <span id="invoiceActiveBadge" class="flow-badge pending" role="status">待查询</span>
      </div>
      <p id="invoiceEmptyState" class="workspace-invoice__empty">粘贴目标账号的 Session JSON 后点击「查询订阅」，即可核对当前套餐、到期时间及账单入口。</p>
      <dl id="invoiceResultCard" class="workspace-invoice__details" hidden></dl>
      <div class="workspace-invoice__billing-actions">
        <a id="invoiceBillingLink" href="https://chatgpt.com/account/manage" target="_blank" rel="noopener noreferrer" class="btn-secondary">
          ${workspaceIcon('external-link')}<span>打开 OpenAI 账单页面</span>
        </a>
        <a href="https://chatgpt.com/api/auth/session" target="_blank" rel="noopener noreferrer" class="btn-secondary">
          ${workspaceIcon('arrow-up-right')}<span>打开账号资料页</span>
        </a>
      </div>
    </aside>
  </div>`;

export function setupWorkspaceInvoice({ validateSessionInput, checkUrl }) {
  if (window.idRechargeInvoice) return window.idRechargeInvoice;
  const panel = document.querySelector('.workspace-invoice');
  if (!panel) return;
  const find = id => document.getElementById(id);
  const input = find('invoiceSessionInput');
  const checkBtn = find('invoiceCheckBtn');
  const statusEl = find('invoiceStatusMessage');
  const badgeEl = find('invoiceActiveBadge');
  const emptyEl = find('invoiceEmptyState');
  const resultEl = find('invoiceResultCard');
  let activeRequest;

  function setStatus(message, state = '') {
    statusEl.textContent = message;
    if (state) statusEl.dataset.state = state;
    else delete statusEl.dataset.state;
  }

  function setLoading(loading) {
    checkBtn.classList.toggle('is-loading', loading);
    checkBtn.disabled = loading || !input.value.trim();
    input.readOnly = loading;
  }

  function resetResult() {
    resultEl.replaceChildren();
    resultEl.hidden = true;
    emptyEl.hidden = false;
    badgeEl.textContent = '待查询';
    badgeEl.className = 'flow-badge pending';
  }

  function clear() {
    activeRequest?.abort();
    activeRequest = undefined;
    input.value = '';
    setStatus('');
    resetResult();
    setLoading(false);
  }

  function renderResult(data) {
    const active = Boolean(data?.hasActiveSubscription);
    badgeEl.textContent = active ? '订阅有效' : '未订阅 / 已过期';
    badgeEl.className = 'flow-badge ' + (active ? 'success' : 'pending');
    const rows = [
      ['账号', data?.email || '—'],
      ['账号 ID', data?.accountId || '—'],
      ['套餐', data?.plan || '—'],
      ['订阅渠道', data?.subscriptionChannel || '—'],
      ['货币', data?.currency || '—'],
      ['到期时间', data?.expiresAtDisplay || '—'],
      ['剩余天数', data?.remainingDaysDisplay || '—'],
      ['自动续费', data?.autoRenew || '—'],
      ['曾付费', data?.hasPreviouslyPaid || '—'],
      ['查询时间', data?.queriedAtDisplay || '—']
    ];
    resultEl.replaceChildren(...rows.map(([label, value]) => {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = String(value);
      row.append(dt, dd);
      return row;
    }));
    emptyEl.hidden = true;
    resultEl.hidden = false;
  }

  async function checkSubscription() {
    if (activeRequest || !panel.checkVisibility()) return;
    const sessionCheck = validateSessionInput(input.value);
    if (!sessionCheck.valid) {
      setStatus(sessionCheck.message, 'error');
      return;
    }
    const request = new AbortController();
    activeRequest = request;
    setLoading(true);
    setStatus('正在查询订阅状态…', 'pending');
    resetResult();
    try {
      const response = await fetch(checkUrl, {
        method: 'POST',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(50000)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: sessionCheck.session,
          timezone_offset_min: -new Date().getTimezoneOffset()
        })
      });
      const rawText = await response.text();
      if (activeRequest !== request) return;
      let payload;
      try { payload = rawText ? JSON.parse(rawText) : {}; }
      catch { throw new Error('服务返回格式异常，请稍后重试'); }
      if (!response.ok || !payload.success) {
        if (response.status === 401) {
          if (payload.message === '请通过统一账号登录') {
            clear();
            setStatus('ID 系统登录已失效，请重新登录后再查询。', 'error');
            window.idRechargeReport?.('session-expired');
            return;
          }
          if (payload.message === '服务认证无效') throw new Error('充值服务认证失败，请联系管理员。');
          if (payload.message === 'Session 无效或已过期，请重新获取 Session') {
            setStatus('OpenAI 拒绝了本次订阅查询（401）。请在 ChatGPT 退出并重新登录，再复制新的 Session 后查询。', 'error');
            return;
          }
          throw new Error('订阅查询未获授权（401），请核对登录状态。');
        }
        throw new Error(payload.message || '查询失败');
      }
      setStatus('');
      renderResult(payload.data);
    } catch (error) {
      if (activeRequest === request) {
        const message = error?.name === 'TimeoutError'
          ? '订阅查询超时，可以重新查询或打开官方账单页面。'
          : (error?.message || '查询失败，请稍后重试');
        setStatus(message, 'error');
      }
    } finally {
      if (activeRequest === request) {
        activeRequest = undefined;
        setLoading(false);
      }
    }
  }

  input.addEventListener('input', () => {
    activeRequest?.abort();
    activeRequest = undefined;
    setStatus('');
    resetResult();
    setLoading(false);
  });
  checkBtn.addEventListener('click', checkSubscription);
  window.addEventListener('pagehide', clear);
  setLoading(false);
  window.idRechargeInvoice = { clear };
  return window.idRechargeInvoice;
}
