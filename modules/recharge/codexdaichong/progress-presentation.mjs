export const RECHARGE_STAGE_LABELS = Object.freeze({
  preparing: '任务已受理，正在准备开通',
  payment_details: '正在填写支付资料',
  payment_approval: '等待商家确认付款，请勿重复提交',
  paying: '正在付款',
  paid: '付款已确认，等待开通结果',
  subscription_check: '正在确认订阅状态'
});

export const RECHARGE_STEP_LABELS = Object.freeze({
  created_browser: '任务已登记，交给浏览器执行流程',
  created_provider: '任务已登记，交给第三方执行流程',
  attempt_started: '开始本次执行尝试',
  route_selected: '已选中充值线路',
  started: '正在启动本次自动化',
  browser_started: '独立浏览器已启动',
  worker_retry: '本次尝试未完成，服务准备重试',
  network_check: '正在检查线路连接',
  network_ready: '线路连接已确认',
  account_prepare: '正在准备开通资料',
  session_login: '正在登录 ChatGPT 账号',
  session_login_ok: 'ChatGPT 账号登录成功',
  pricing_open: '正在打开套餐定价页',
  pricing_reload: '定价页未渲染，正在强制重载',
  pricing_ready: '套餐定价页已就绪',
  personal_switch: '正在切换到个人套餐',
  personal_ready: '已切换到个人套餐',
  region_select: '正在选择账单地区',
  region_ready: '账单地区价格已确认',
  plan_click: '正在点击升级套餐按钮',
  plan_clicked: '已点击升级按钮',
  checkout_api_ready: '已通过接口取得结账页面',
  checkout_page_ready: '已通过网页流程取得结账页面',
  checkout_wait: '正在等待结账页面',
  checkout_open: '结账页面已打开',
  card_reserved: '已从卡池预留银行卡',
  payment_form: '正在等待支付表单',
  payment_method: '正在选择支付方式',
  payment_method_selected: '信用卡支付方式已选中',
  payment_details: '正在填写支付资料',
  card_number_entered: '卡号字段已填写',
  card_expiry_entered: '有效期字段已填写',
  card_security_entered: '安全码字段已填写',
  card_fields_entered: '银行卡字段已填写',
  billing_form_wait: '正在等待账单地址表单',
  billing_details: '正在填写账单资料',
  tax_recalc: '正在核对免税应付金额',
  tax_ready: '免税应付金额已确认',
  billing_entered: '账单地址已填写',
  terms_check: '正在检查服务协议',
  terms_selected: '服务协议已勾选',
  amount_checked: '已读取提交前的应付金额',
  payment_submit_attempt: '正在尝试提交付款表单',
  payment_submitted: '已发起付款，等待结果确认',
  payment_check: '正在核对付款结果',
  payment_decline_detected: '支付页出现明确的银行卡拒付提示',
  card_declined_marked: '银行卡被拒，已标记停用',
  card_retry: '本次执行进入换卡重试',
  verification_detected: '已检测到人机验证',
  verification_passed: '验证已通过，继续核对付款结果',
  subscription_check: '正在确认订阅状态',
  cdk_rolled_back: '任务未扣费，兑换码已自动退回未使用',
  provider_input_checked: '第三方流程已通过账号资料格式检查',
  provider_query: '已收到第三方订单查询回执',
  provider_query_failed: '本次第三方订单查询未取得回执',
  provider_verification: '第三方回执要求完成验证'
});

const workerSteps = [
  [/^🚀 \[Browser(?:\/standalone)?\] 已启动/, 'browser_started'],
  [/^正在检查代理连通性\.\.\.$/, 'network_check'],
  [/^✅ \[系统\] 代理连接成功! 代理公网 IP: /, 'network_ready'],
  [/^\[1\] 准备自助充值流程\.\.\.$/, 'account_prepare'],
  [/^🔐 \[步骤\] 正在使用 Session 登录 ChatGPT\.\.\.$/, 'session_login'],
  [/^✅ \[步骤\] Session 登录成功: /, 'session_login_ok'],
  [/^🧭 \[步骤\] 正在打开定价页并选择升级套餐\.\.\.$/, 'pricing_open'],
  [/^\[Info\] 定价页内容未出现（疑似首页），强制重新加载 #pricing\.\.\.$/, 'pricing_reload'],
  [/^✅ \[步骤\] 已打开 ChatGPT 定价页 \(#pricing\)$/, 'pricing_ready'],
  [/^🔄 \[步骤\] (?:正在切换到「个人 \/ Personal」套餐\.\.\.|检测到 Business 标签，正在切换到 Personal\.\.\.)$/, 'personal_switch'],
  [/^✅ \[步骤\] 已切换到个人套餐 \(Personal\)$/, 'personal_ready'],
  [/^🌏 \[步骤\] 正在选择账单地区: /, 'region_select'],
  [/^✅ \[步骤\] (?:已切换到目标地区: |定价页已显示目标地区价格 )/, 'region_ready'],
  [/^📦 \[步骤\] 正在点击升级按钮 /, 'plan_click'],
  [/^✅ \[步骤\] 已点击升级按钮: /, 'plan_clicked'],
  [/^CHECKOUT_SOURCE: api$/, 'checkout_api_ready'],
  [/^CHECKOUT_SOURCE: ui$/, 'checkout_page_ready'],
  [/^💳 \[步骤\] 等待跳转到 Checkout 配置套餐页/, 'checkout_wait'],
  [/^✅ \[步骤\] Checkout 页面已打开，开始信用卡支付流程\.\.\.$/, 'checkout_open'],
  [/^\[PaymentRetry\] 已预留卡片 #[1-9]\d*: /, 'card_reserved'],
  [/^\[Stripe\] Step 0: 等待 Checkout 支付页就绪\.\.\.$/, 'payment_form'],
  [/^\[Stripe\] Step 1: 选择信用卡支付方式\.\.\.$/, 'payment_method'],
  [/^\[Stripe\] ✅ 已选择信用卡支付方式 \([^\r\n]+\)$/, 'payment_method_selected'],
  [/^\[Stripe\] Step 2(?: \(重试\))?: 填写(?:信用卡字段（iframe 自动识别）|新信用卡)\.\.\.$/, 'payment_details'],
  [/^\[Stripe\] ✅ 卡号已填写 \(iframe\[0\]\)$/, 'card_number_entered'],
  [/^\[Stripe\] ✅ 有效期已填写 \(iframe\[1\]\)$/, 'card_expiry_entered'],
  [/^\[Stripe\] ✅ CVC 已填写 \(iframe\[2\]\)$/, 'card_security_entered'],
  [/^\[Stripe\] ✅ 卡号\/有效期\/CVC 已填写 \((?:单 iframe 多 input|frame 扫描回退)\)$/, 'card_fields_entered'],
  [/^\[Stripe\] Step 5: 等待账单地址表单出现\.\.\.$/, 'billing_form_wait'],
  [/^\[Stripe\] Step 6: 填写账单地址与姓名\.\.\.$/, 'billing_details'],
  [/^\[Stripe\] 等待税区重算/, 'tax_recalc'],
  [/^\[Stripe\] ✅ (?:免税后应付|税区已更新，应付): /, 'tax_ready'],
  [/^\[Stripe\] ✅ (?:(?:OpenAI 账单地址已填写，姓名: .+)|账单地址已填写)$/, 'billing_entered'],
  [/^\[Stripe\] Step 8: 检查服务协议\.\.\.$/, 'terms_check'],
  [/^\[Stripe\] ✅ 已勾选服务协议$/, 'terms_selected'],
  [/^\[Stripe\] 提交前确认应付: /, 'amount_checked'],
  [/^\[Stripe\] Step 9: 点击订阅\/支付\.\.\.$/, 'payment_submit_attempt'],
  [/^\[Stripe\] ✅ 已点击提交按钮 \([^\r\n]+\)$/, 'payment_submitted'],
  [/^\[Stripe\] ❌ 检测到明确的银行卡拒付提示$/, 'payment_decline_detected'],
  [/^\[PaymentRetry\] Stripe 拒绝支付，标记卡片已报废 /, 'card_declined_marked'],
  [/^\[Stripe\] 换卡重试 #[1-9]\d*：更换卡号并重新提交\.\.\.$/, 'card_retry'],
  [/^\[Stripe\] 检测到(?: hCaptcha 弹层，开始自动处理|人机验证弹层，开始第 [1-9]\d* 次自动处理)\.\.\.$/, 'verification_detected'],
  [/^\[Stripe\] ✅ (?:人机验证已通过，继续等待支付结果|提交后人机验证已通过|提交后 hCaptcha 已由视觉求解器通过)$/, 'verification_passed'],
  [/^\[Stripe\] Step 10: 等待支付结果（最长 [1-9]\d*s，含 Stripe 处理中）\.\.\.$/, 'payment_check']
];

function taskLogStep(text) {
  const created = /^任务已创建，CDK=[^\r\n]+ mode=(local|gpt-api)$/.exec(text);
  if (created) return { stage: created[1] === 'local' ? 'created_browser' : 'created_provider' };

  if (/^套餐选路 plan=/.test(text)) return { stage: 'route_selected' };
  if (/^CDK [^\r\n]+ 已回滚为未使用$/.test(text)) return { stage: 'cdk_rolled_back' };

  const attempt = /^(?:开始第 ([1-9]\d{0,2})\/[1-9]\d{0,2} 次尝试|尝试 ([1-9]\d{0,2}) 启动自动化 proxy=(?:yes|no)|尝试 ([1-9]\d{0,2}) 失败，准备重试)$/.exec(text);
  if (attempt) return {
    stage: attempt[1] ? 'attempt_started' : attempt[2] ? 'started' : 'worker_retry',
    attempt: Number(attempt[1] || attempt[2] || attempt[3])
  };

  if (/^Desolate Open Session 格式检查通过，套餐代码 /i.test(text) ||
      text === 'Session 本機格式／有效期檢查通過；上游將於代充任務中驗證登入狀態')
    return { stage: 'provider_input_checked' };
  const query = /^(?:订单查询第 ([1-9]\d{0,5}) 次：status=|状态轮询第 ([1-9]\d{0,5}) 次失败: )/.exec(text);
  if (query) return { stage: query[1] ? 'provider_query' : 'provider_query_failed', query: Number(query[1] || query[2]) };
  if (/^订单需要人机验证 captcha=[^\r\n]+ url=(?:ready|pending)$/.test(text))
    return { stage: 'provider_verification' };
  return null;
}

const declineReasonRules = [
  [/card type (?:isn['’]t|is not) (?:accepted|supported)|unsupported card|不支持(?:该|此)卡/i, '不支持该卡类型'],
  [/card number is (?:incorrect|invalid)/i, '卡号不正确'],
  [/security code is incorrect|incorrect cvc|cvc is incorrect|安全码错误/i, '安全码（CVC）错误'],
  [/insufficient funds|余额不足/i, '卡内余额不足'],
  [/expired|expiration (?:year|month|date) is (?:invalid|in the past)/i, '卡片有效期无效或已过期'],
  [/do not honor/i, '发卡行拒绝交易（Do Not Honor）'],
  [/(?:try|use) (?:a different|another) card/i, '支付通道要求更换银行卡'],
  [/card (?:was|has been) (?:declined|rejected)|payment was (?:declined|not approved)|transaction (?:was )?declined|银行卡被拒绝/i, '银行卡被发卡行或 Stripe 拒付']
];

function classifyDeclineReason(raw) {
  const text = String(raw || '');
  return declineReasonRules.find(([pattern]) => pattern.test(text))?.[1] || '支付页明确拒付';
}

/** Whitelisted, credential-free terminal failure diagnostics for the authenticated staff workspace. */
export function workspaceTaskDiagnostics(task, body) {
  if (!task || task.status === 'running' || task.status === 'success') return null;
  if (body?.success !== true || body.task?.jobKey !== task.jobKey || !Array.isArray(body.runtimeEntries)) return null;
  const entries = body.runtimeEntries.filter(entry =>
    entry?.jobKey === task.jobKey && typeof entry.text === 'string');
  if (!entries.length) return null;

  let currentCardLast4 = '';
  let pendingDeclineReason = '';
  const cardDeclines = [];
  let cdkRolledBack = false;
  let accountVerifiedFree = false;
  let cardPoolEmpty = false;
  let captchaFailed = false;
  let checkoutAlertFailed = false;
  let timeoutVerifiedFree = false;
  let alreadySubscribed = false;
  let sessionInvalid = false;
  let plusZeroTrial = false;
  let plusDiscountOffer = false;
  let pageLoadTimeout = false;
  let checkoutRejected400 = false;
  let checkoutTimeout = false;
  let paymentSubmitted = false;

  for (const entry of entries) {
    const text = entry.text.trim();
    if (entry.source === 'task') {
      if (/^CDK [^\r\n]+ 已回滚为未使用$/.test(text)) cdkRolledBack = true;
      continue;
    }
    if (/^PAYMENT_SUBMIT_DISPATCH$/.test(text) || /^\[Stripe\] ✅ 已点击提交按钮/.test(text)) {
      paymentSubmitted = true;
    }
    if (/^\[CheckoutProbe\] response status=400\b/.test(text) || /OpenAI 拒绝创建结账会话|Checkout could not be completed|unusual activity/i.test(text)) {
      checkoutRejected400 = true;
    }
    if (/等待 Checkout 页面超时/.test(text)) {
      checkoutTimeout = true;
    }
    const reserved = /^\[PaymentRetry\] 已预留卡片 #[1-9]\d*: \.\.\.(\d{4})$/.exec(text);
    if (reserved) {
      currentCardLast4 = reserved[1];
      pendingDeclineReason = '';
      continue;
    }
    const stripeReason = /^\[Stripe\] 拒付原因: (.+)$/.exec(text);
    if (stripeReason) {
      pendingDeclineReason = classifyDeclineReason(stripeReason[1]);
      continue;
    }
    const rejected = /^\[PaymentRetry\] Stripe 拒绝支付，标记卡片已报废 \(ID: \d+, \.\.\.(\d{4})\)$/.exec(text);
    if (rejected) {
      cardDeclines.push({ last4: rejected[1], reason: pendingDeclineReason || '支付页明确拒付' });
      pendingDeclineReason = '';
      continue;
    }
    if (/^\[Stripe\] ❌ 检测到明确的银行卡拒付提示$/.test(text) && currentCardLast4 && !pendingDeclineReason) {
      pendingDeclineReason = '支付页明确拒付';
    }
    if (/已核实账号仍为免费版/.test(text)) accountVerifiedFree = true;
    if (/卡池无可用卡|卡池已无更多可用卡/.test(text)) cardPoolEmpty = true;
    if (/人机验证无法自动通过|触发人机验证（hCaptcha）|提交后人机验证未能自动通过/.test(text)) captchaFailed = true;
    if (/^\[Stripe\] ⚠️ 支付页提示失败，未扣费/.test(text)) {
      checkoutAlertFailed = true;
      const reason = classifyDeclineReason(text);
      if (currentCardLast4 && !cardDeclines.some(item => item.last4 === currentCardLast4)) {
        cardDeclines.push({ last4: currentCardLast4, reason });
      }
    }
    if (/^\[Stripe\] ⚠️ 支付结果等待超时，未扣费/.test(text)) timeoutVerifiedFree = true;
    if (/已是\s*(?:Plus|Pro)|已有生效订阅|已是付费会员/i.test(text)) alreadySubscribed = true;
    if (/Session 无效|Session 已过期|未登录|需要重新登录/i.test(text)) sessionInvalid = true;
    if (/Plus\s*0\s*元购|0\s*元购优惠账号|0\s*元试用/i.test(text)) plusZeroTrial = true;
    if (/Plus\s*半价优惠|半价优惠账号/i.test(text)) plusDiscountOffer = true;
    if (/page\.goto:\s*Timeout/i.test(text)) pageLoadTimeout = true;
  }

  let category = '';
  let summary = '';
  if (task.endedBeforePayment) {
    category = 'ended_before_payment';
    summary = '本次执行在付款提交前已结束，未发起扣费。';
  } else if (plusZeroTrial && !paymentSubmitted) {
    category = 'plus_zero_trial';
    summary = '该账号为 Plus 0 元购（首月免费试用）优惠账号，系统已按规则停止常规 Plus 充值，未发起扣费。';
  } else if (plusDiscountOffer && !paymentSubmitted) {
    category = 'plus_discount_offer';
    summary = '该账号为 Plus 半价优惠账号，系统已按规则停止常规 Plus 充值，未发起扣费。';
  } else if (alreadySubscribed) {
    category = 'already_subscribed';
    summary = '目标账号当前已有生效订阅，未重复发起扣费。';
  } else if (sessionInvalid) {
    category = 'session_invalid';
    summary = '账号 Session 无效或已过期，请重新获取最新账号资料后再提交。';
  } else if (pageLoadTimeout && !paymentSubmitted) {
    category = 'page_load_timeout';
    summary = '代理线路打开 ChatGPT 页面超时，未进入付款环节，可直接重试（系统将自动重新选路）。';
  } else if (checkoutRejected400 && !paymentSubmitted) {
    category = 'checkout_rejected';
    summary = 'OpenAI 拒绝创建结账会话（HTTP 400 / 风控拦截，多为出口 IP 波动导致），未进入付款环节，可直接重试。';
  } else if (checkoutTimeout && !paymentSubmitted) {
    category = 'checkout_timeout';
    summary = '点击升级后未能跳转到结账页面（超时未进入付款），可直接重试。';
  } else if (cardDeclines.length && !captchaFailed) {
    category = 'card_declined';
    const parts = cardDeclines.slice(0, 5).map(item => `尾号 ${item.last4}（${item.reason}）`);
    summary = `银行卡被拒：${parts.join('、')}${cardPoolEmpty ? '，卡池无更多可用卡' : ''}。`;
  } else if (cardPoolEmpty) {
    category = 'card_pool_empty';
    summary = '当前套餐银行卡池暂无可用卡片，未发起扣费。';
  } else if (checkoutAlertFailed) {
    category = 'checkout_alert';
    summary = '支付页明确提示支付失败，已核实账号仍为免费版（未扣费）。';
  } else if (captchaFailed) {
    category = 'captcha_required';
    const declineNote = cardDeclines.length
      ? `（前序拒付：${cardDeclines.slice(0, 3).map(item => `尾号 ${item.last4} ${item.reason}`).join('、')}）`
      : '';
    summary = `提交后触发人机验证（hCaptcha / Cloudflare），自动化无法通过${declineNote}。`;
  } else if (timeoutVerifiedFree) {
    category = 'timeout_free';
    summary = '支付结果等待超时，但已核实目标账号仍为免费版（未扣费）。';
  }

  if (!category && !cdkRolledBack && !accountVerifiedFree && !cardDeclines.length) return null;
  const beforePayment = !paymentSubmitted && cdkRolledBack && task.status === 'failed';
  return {
    ...(category ? { category, summary } : {}),
    ...(cardDeclines.length ? { cardDeclines: cardDeclines.slice(0, 5) } : {}),
    ...(cdkRolledBack ? { cdkRolledBack: true } : {}),
    ...(accountVerifiedFree ? { accountVerifiedFree: true } : {}),
    ...(beforePayment ? { beforePayment: true } : {})
  };
}

const originalStages = new Map([
  ['正在填写支付资料', 'payment_details'],
  ['正在填写银行卡信息', 'payment_details'],
  ['正在填写账单资料', 'payment_details'],
  ['等待商家确认付款，请勿重复提交', 'payment_approval'],
  ['正在付款', 'paying'],
  ['正在执行付款', 'paying'],
  ['付款成功', 'paid'],
  ['支付成功', 'paid'],
  ['正在确认订阅', 'subscription_check'],
  ['正在核对订阅状态', 'subscription_check']
]);

const originalStatuses = new Set(['running', 'success', 'failed', 'manual', 'maintenance']);
const jobKeyPattern = /^[A-Za-z0-9_-]{1,128}$/;
const taskStatusPath = /^\/api\/task-status\/([^/]+)$/;

function readTaskJobKey(path) {
  const parameter = taskStatusPath.exec(path)?.[1];
  if (!parameter) return null;
  try {
    const jobKey = decodeURIComponent(parameter).trim();
    return jobKeyPattern.test(jobKey) ? jobKey : null;
  } catch {
    return null;
  }
}

export function originalRechargeStage(message) {
  const value = typeof message === 'string' ? message.trim() : '';
  return originalStages.get(value.replace(/[。.!！…]+$/, '')) ?? 'processing';
}

export function originalRechargeNeedsReview(message) {
  return /转人工|人工确认|人工核|待核实|结果.*(?:未知|不明)|(?:付款|支付|扣款)结果(?:未确认|无法确认|等待超时)|Data too long for column ['"]error_message['"]|processing.*timeout/i.test(
    String(message ?? '')
  );
}

/** Project only fixed display steps from a matching task's dated runtime records. */
export function rechargeTaskStepHistory(body, { jobKey, status }) {
  if (body?.success !== true || body.task?.jobKey !== jobKey || !Array.isArray(body.runtimeEntries)) return null;
  const steps = [];
  let terminalAt;
  for (const entry of body.runtimeEntries) {
    if (entry?.jobKey !== jobKey || typeof entry.text !== 'string' ||
        !Number.isSafeInteger(entry.ts) || entry.ts <= 0 || entry.ts > 8.64e15) continue;
    const text = entry.text.trim();
    let step;
    if (entry.source === 'task') {
      const terminal = /^任务结束 status=(success|failed|manual|maintenance) progress=\d+(?: |$)/.exec(text);
      if (terminal && terminal[1] === status) terminalAt = entry.ts;
      step = taskLogStep(text);
    } else {
      const worker = /^spawn\/a([1-9]\d{0,2})\/stdout$/.exec(entry.source);
      if (worker) {
        const stage = workerSteps.find(([pattern]) => pattern.test(text))?.[1] ||
          (originalRechargeStage(text) === 'subscription_check' ? 'subscription_check' : null);
        if (stage) step = { stage, attempt: Number(worker[1]) };
      }
    }
    if (!step) continue;
    const previous = steps.at(-1);
    if (previous?.stage === step.stage && previous.attempt === step.attempt && previous.query === step.query) continue;
    steps.push({ ...step, at: entry.ts, ...(Number.isSafeInteger(entry.id) && entry.id > 0 && { id: entry.id }) });
  }
  return { steps: steps.slice(-160), ...(terminalAt === undefined ? {} : { terminalAt }) };
}

/** Whitelisted fields for the authenticated workspace's terminal order receipt. */
export function workspaceSuccessReceipt(task, body, history, order) {
  if (task.status !== 'success' || !task.isTerminal) return {};
  const native = body?.success === true && body.task?.jobKey === task.jobKey && body.task.status === 'success'
    ? body.task : undefined;
  const nativeCode = typeof native?.cdk === 'string' ? native.cdk.trim() : '';
  if (/^(?:\[checkout-debug\]$|ADMIN_PRODUCT_GEN:)/i.test(nativeCode)) return {};
  const receipt = {};
  if (order?.orderNo) receipt.orderNo = order.orderNo;
  if (order?.plan) receipt.plan = order.plan;

  const emails = [native?.tokenPreview, order?.accountEmail].filter(value => typeof value === 'string')
    .map(value => value.trim()).filter(value => value.length <= 254 && /^[^\s@<>\x00-\x1f]+@[a-z0-9.-]+\.[a-z0-9-]+$/i.test(value));
  if (new Set(emails.map(value => value.toLowerCase())).size === 1) receipt.accountEmail = emails[0];
  const tails = [native?.cardLast4, order?.cardLast4].filter(value => typeof value === 'string' && /^\d{4}$/.test(value));
  if (new Set(tails).size === 1) receipt.cardLast4 = tails[0];
  if (/^[a-z0-9_-]{5,32}$/i.test(nativeCode)) receipt.codeTail = nativeCode.slice(-4);
  else if (order?.codeTail) receipt.codeTail = order.codeTail;

  const created = typeof native?.createdAt === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(native.createdAt)
    ? Date.parse(native.createdAt) : NaN;
  const creationStep = history?.steps.find(step => ['created_browser', 'created_provider'].includes(step.stage));
  if (Number.isFinite(created)) receipt.recordedAt = created;
  else if (creationStep) receipt.recordedAt = creationStep.at;
  const confirmed = history?.terminalAt ?? order?.confirmedAt;
  if (Number.isSafeInteger(confirmed) && confirmed > 0 && (!receipt.recordedAt || confirmed >= receipt.recordedAt))
    receipt.confirmedAt = confirmed;
  if (order?.method === 'card' || (native && !native.gptApiOrderId && history?.steps.some(step =>
    step.stage === 'payment_method_selected' || (step.stage === 'created_browser' && receipt.cardLast4)))) receipt.method = 'card';
  return receipt;
}

export function readsRechargePresentation(method, path, status, contentType) {
  if (method === 'GET') return taskStatusPath.test(path);
  return (
    method === 'POST' &&
    path === '/api/run-process' &&
    (status === 200 || status === 503) &&
    /^application\/json\b/i.test(contentType ?? '')
  );
}

export function isPlanCardRejection(status, body) {
  return status === 503 && body?.success === false &&
    body.code === 'recharge_plan_cards_unavailable' && body.execution_started === false;
}

/** Add display facts at the browser boundary. The original executor and merchant transport are unchanged. */
export function rechargeBrowserPresentation(path, httpStatus, body) {
  if (path === '/api/run-process') {
    if (isPlanCardRejection(httpStatus, body)) return {
      success: false, notAccepted: true, code: 'recharge_plan_cards_unavailable',
      message: '该套餐暂无可用银行卡，请稍后再试或联系客服。'
    };
    // This exact response is returned by the pinned engine before code reservation or dispatch.
    if (
      httpStatus === 503 &&
      body?.success === false &&
      Object.keys(body).length === 2 &&
      body.message === '系统维护中，请稍后再试'
    ) {
      return {
        success: false,
        notAccepted: true,
        code: 'maintenance_mode',
        message: '系统维护中，充值任务未启动，请待维护结束后再提交'
      };
    }
    if (httpStatus === 200 && body?.success === true &&
        typeof body.jobKey === 'string' && jobKeyPattern.test(body.jobKey)) {
      return {
        success: true,
        jobKey: body.jobKey,
        ...(body.message === '任务已启动，正在为您开通中...' ? { stage: 'preparing' } : {})
      };
    }
    return { success: false, message: '暂时无法确认充值回执，请用原兑换码查询。' };
  }

  const jobKey = readTaskJobKey(path);
  const task = body?.data;
  if (
    !jobKey ||
    httpStatus !== 200 ||
    body?.success !== true ||
    task?.jobKey !== jobKey ||
    !originalStatuses.has(task.status) ||
    task.isTerminal !== (task.status !== 'running')
  ) {
    return { success: false, message: '暂时无法核对任务进度，请用原兑换码查询。' };
  }
  const manualReview =
    task.status === 'manual' ||
    (task.status === 'failed' && originalRechargeNeedsReview(task.message));
  const endedBeforePayment = task.status === 'failed' && task.message === '本次执行已在付款提交前结束';
  const stage = task.status === 'running' ? originalRechargeStage(task.message) : 'processing';
  const progress = Number.isFinite(task.progress)
    ? Math.max(0, Math.min(task.status === 'success' ? 100 : 99, Math.round(task.progress)))
    : undefined;
  const renewalUnconfirmed =
    task.status === 'success' &&
    task.message === '开通成功，但自动续订取消状态未确认，请到目标账户账单页核对';
  return {
    success: true,
    data: {
      jobKey,
      status: task.status,
      isTerminal: task.isTerminal,
      ...(progress === undefined ? {} : { progress }),
      ...(stage !== 'processing' ? { stage } : {}),
      ...(manualReview ? { manualReview: true } : {}),
      ...(endedBeforePayment ? { endedBeforePayment: true } : {}),
      ...(renewalUnconfirmed ? { renewalUnconfirmed: true } : {}),
      ...(Object.hasOwn(task, 'captcha') ? { captcha: null } : {})
    }
  };
}
