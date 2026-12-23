export const routingAdminPanel = `
<div class="panel payment-approval-panel" id="payment-approval-config">
  <div class="panel-header payment-mode-header">
    <div class="title-with-help"><h2 class="panel-title">充值付款</h2>
      <details class="title-help"><summary aria-label="查看充值付款说明">ⓘ</summary>
      <div class="title-description">开关开启＝新受理的充值自动付款；开关关闭＝由超级管理员逐笔确认（含 0 元订阅）。待确认提醒使用系统监控的充值 Telegram 渠道。</div></details></div>
    <div class="payment-mode-summary">
      <span class="payment-mode-summary-label">当前生效</span>
      <span id="payment-mode-status" class="status-badge payment-mode-badge" role="status" data-mode="loading">正在读取…</span>
    </div>
  </div>
  <div class="toggle-field payment-mode-field">
    <label class="toggle-label payment-mode-label" for="payment-automatic">
      <span class="payment-mode-title">自动付款</span>
      <span id="payment-mode-choice-hint" class="payment-mode-choice-hint">正在读取当前付款规则…</span>
    </label>
    <div class="payment-mode-switch-wrap">
      <span id="payment-mode-switch-state" class="payment-mode-switch-state" aria-hidden="true">读取中</span>
      <span class="toggle-control payment-mode-toggle">
        <input id="payment-automatic" type="checkbox" role="switch" class="toggle-input" disabled>
        <span class="toggle-switch"></span>
      </span>
    </div>
  </div>
  <div class="payment-mode-footer">
    <span id="payment-mode-feedback" class="payment-mode-feedback" role="status" aria-live="polite"></span>
    <button id="payment-mode-save" type="button" class="btn btn-primary" onclick="savePaymentMode()" disabled><i data-lucide="save"></i><span id="payment-mode-save-label">保存付款模式</span></button>
  </div>
</div>
<div class="panel recharge-routing-panel" id="recharge-routing-panel">
  <h2 class="panel-title">套餐支付线路</h2>
  <p>支付地区决定币种和所需出口国家。代理池模式会测速匹配可用代理；切到本机直连时直接走电脑当前网络／TUN 代理并跳过代理池测速（仍保留单次出口国家核验，原有代理池条目无需删除）。</p>
  <div class="form-group route-mode-field"><label for="route_execution_mode">线路模式</label>
    <select class="asset-input" id="route_execution_mode" aria-label="线路模式">
      <option value="pool">代理池自动选路（测速匹配国家）</option>
      <option value="direct">本机直连（走电脑代理／TUN，跳过代理池测速）</option>
    </select>
  </div>
  ${Object.entries({ plus: 'Plus', pro100: 'Pro 100', pro200: 'Pro 200', pro500: 'Pro 500' }).map(([key, label]) => `
  <div class="form-group"><label for="route_plan_${key}">${label} 支付地区</label>
    <select class="asset-input" id="route_plan_${key}" aria-label="${label} 支付地区"><option value="">加载中…</option></select>
  </div>`).join('')}
  <div class="embedded-control-row">
    <button type="button" class="btn btn-primary" onclick="saveRechargeRouting(this)">保存线路配置</button>
    <button type="button" class="btn btn-secondary" onclick="loadRechargeRouting().catch(error => showMessage(error.message, 'error'))">刷新线路配置</button>
    <button type="button" class="btn btn-secondary" onclick="checkRechargeLocal(this)">检测本机出口</button>
  </div>
  <p id="route_config_status" role="status">正在载入套餐线路配置…</p>
  <p id="route_local_status" role="status"></p>
  <p id="route_config_history"></p>
  <div id="route_plan_readiness" class="route-plan-readiness" aria-label="各套餐可用线路概览"></div>
</div>`;

export const checkoutServerDiagnostic = `
<section id="checkout-server-diagnostic" class="checkout-server-diagnostic" aria-labelledby="checkout-server-title">
  <div class="checkout-server-toolbar embedded-control-row">
    <h2 class="panel-title" id="checkout-server-title">服务器直连诊断</h2>
    <p>实测充值服务器的公网出口，并与当前套餐和代理池状态核对。无需 Session，检测不会创建浏览器调试任务。</p>
    <button type="button" class="btn btn-secondary" id="checkout-server-check" onclick="checkCheckoutServer()">检测服务器直连</button>
  </div>
  <dl class="checkout-server-facts">
    <div><dt>套餐要求</dt><dd id="checkout-server-required">—</dd></div>
    <div><dt>代理池</dt><dd id="checkout-server-pool">—</dd></div>
    <div><dt>服务器出口</dt><dd id="checkout-server-exit">—</dd></div>
    <div><dt>检测时间</dt><dd id="checkout-server-checked">—</dd></div>
  </dl>
  <p class="checkout-server-result" id="checkout-server-result" role="status">尚未检测服务器出口。</p>
</section>`;
