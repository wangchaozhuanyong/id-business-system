export const renewalManagementPanel = `
  <div class="renewal-management">
    <section class="renewal-management__form" aria-labelledby="renewal-setup-title">
      <div class="renewal-management__heading">
        <div class="title-with-help">
          <h2 id="renewal-setup-title">自动续费设置</h2>
          <details class="title-help">
            <summary aria-label="查看自动续费设置说明">ⓘ</summary>
            <div class="title-description" role="note">使用目标账号的 Session JSON 或 AccessToken 管理 ChatGPT Plus 或 Pro 的自动续费。通过 App Store 或 Google Play 订阅的账号，请到对应平台办理。</div>
          </details>
        </div>
        <p id="cancel_renewal_hint" class="renewal-management__feedback" role="status" aria-live="polite"></p>
      </div>
      <label for="cancel_renewal_session" class="workspace-sr-only">账号资料</label>
      <textarea id="cancel_renewal_session" class="import-textarea" rows="5" autocomplete="off" spellcheck="false"
        placeholder="粘贴目标账号的 Session JSON 或 AccessToken" disabled></textarea>
      <div class="renewal-management__actions">
        <button type="button" id="cancel_renewal_btn" class="btn btn-danger" disabled>取消自动续费</button>
        <button type="button" id="enable_renewal_btn" class="btn btn-success" disabled>开启自动续费</button>
        <button type="button" id="clear_renewal_btn" class="btn btn-secondary" disabled>清空</button>
      </div>
    </section>
    <section id="cancel_renewal_result" class="renewal-management__result" aria-labelledby="renewal-result-title" hidden>
      <h3 id="renewal-result-title">操作结果</h3>
      <p id="cancel_renewal_status" role="status"></p>
      <dl id="cancel_renewal_detail" class="renewal-management__details"></dl>
    </section>
  </div>`;

// Embedded in both recharge documents. Only the owning form receives its submitted receipt.
export function setupRenewalManagement({ cancel, enable }) {
  if (window.idRechargeRenewalManagement) return window.idRechargeRenewalManagement;
  const panel = document.querySelector('.renewal-management');
  if (!panel) return;
  const find = id => panel.querySelector('#' + id);
  const input = find('cancel_renewal_session');
  const cancelButton = find('cancel_renewal_btn'), enableButton = find('enable_renewal_btn');
  const clearButton = find('clear_renewal_btn'), hint = find('cancel_renewal_hint');
  const result = find('cancel_renewal_result'), status = find('cancel_renewal_status'), details = find('cancel_renewal_detail');
  const restricted = '请先登录后台账号后再管理自动续费。';
  let allowed = false, accessHint = restricted, revision = 0, pending;

  function updateControls() {
    input.disabled = !allowed;
    input.readOnly = pending === revision;
    cancelButton.disabled = enableButton.disabled = !allowed || pending !== undefined || !input.value.trim();
    clearButton.disabled = !allowed || (!input.value && !hint.textContent && result.hidden);
  }
  function resetFeedback() {
    revision++;
    hint.textContent = allowed ? '' : accessHint;
    delete hint.dataset.state;
    status.textContent = '';
    details.replaceChildren();
    result.hidden = true;
    updateControls();
  }
  function clear() {
    input.value = '';
    resetFeedback();
  }
  function setAccess(canManage, message) {
    const next = canManage === true;
    if (allowed && next) return;
    allowed = next;
    accessHint = typeof message === 'string' && message.trim() ? message.trim() : restricted;
    clear();
  }
  function displayText(value, fallback) {
    if (typeof value !== 'string' || !value.trim()) return fallback;
    const text = value.trim();
    // Provider errors may contain serialized responses or authentication material.
    const credential = /(?:\btoken|access[_-]?token|session[_-]?token|refresh[_-]?token|authorization|cookie)["']?\s*[:=]|\bBearer\s+\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;
    if (text.startsWith('{') || credential.test(text)) return fallback;
    if (input.value.trim() && text.includes(input.value.trim())) return fallback;
    // Retain the upstream status code while omitting raw provider response bodies.
    return text.replace(/(\([45]\d\d\))\s*[：:][\s\S]*$/, '$1').slice(0, 400);
  }
  function showResult(data) {
    const fallback = '请核对目标账号的自动续费状态。';
    status.textContent = displayText(data?.message, fallback);
    const rows = [['账号', 'email'], ['套餐', 'plan'], ['订阅渠道', 'subscriptionChannel'],
      ['到期时间', 'expiresAtDisplay'], ['自动续费', 'autoRenew']];
    for (const [label, field] of rows) {
      const row = document.createElement('div'), term = document.createElement('dt'), value = document.createElement('dd');
      term.textContent = label;
      value.textContent = displayText(data?.[field], '—');
      row.append(term, value);
      details.append(row);
    }
    result.hidden = false;
  }
  async function submit(operation, confirmation) {
    if (!allowed || pending !== undefined || !input.value.trim() || window.idRechargeVisible === false || !panel.checkVisibility()) return;
    if (!window.confirm(confirmation)) return;
    resetFeedback();
    const submitted = revision;
    const isCurrent = () => allowed && pending === submitted && submitted === revision && panel.isConnected && panel.checkVisibility() &&
      window.idRechargeVisible !== false;
    pending = submitted;
    hint.textContent = '正在处理，请稍候…';
    hint.dataset.state = 'pending';
    updateControls();
    try {
      const data = await operation(input.value.trim(), isCurrent);
      if (isCurrent()) {
        hint.textContent = '';
        delete hint.dataset.state;
        showResult(data);
      }
    } catch (error) {
      if (isCurrent()) {
        const uncertain = '未能确认本次操作结果，请核对目标账号的自动续费状态。';
        hint.textContent = error instanceof TypeError ? uncertain : displayText(error?.message, uncertain);
        hint.dataset.state = 'error';
      }
    } finally {
      pending = undefined;
      updateControls();
    }
  }

  input.addEventListener('input', resetFeedback);
  cancelButton.addEventListener('click', () => submit(cancel, '确认要关闭该账号的自动续费吗？当前计费周期内仍可继续使用。'));
  enableButton.addEventListener('click', () => submit(enable, '确认要开启该账号的自动续费吗？'));
  clearButton.addEventListener('click', clear);
  window.addEventListener('pagehide', clear);
  clear();
  window.idRechargeRenewalManagement = Object.freeze({ setAccess, clear });
  return window.idRechargeRenewalManagement;
}
