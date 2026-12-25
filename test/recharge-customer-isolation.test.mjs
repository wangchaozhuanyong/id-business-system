import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { signRechargeAssertion, verifyRechargeAssertion } from '../modules/recharge/assertion.mjs';
import { createCodexdaichongGateway } from '../modules/recharge/codexdaichong/gateway.mjs';
import { createNativeRechargeAdapter } from '../modules/recharge/codexdaichong/native-adapter.mjs';
import { rechargeTaskStepHistory, workspaceTaskDiagnostics } from '../modules/recharge/codexdaichong/progress-presentation.mjs';

test('customer route restrictions reject private cards, credentials, diagnostics and media before native transport', async t => {
  let nativeRequests = 0;
  let tokenRequests = 0;
  const transport = t.mock.method(http, 'request', () => {
    nativeRequests++;
    throw new Error('synthetic-private-native-diagnostic');
  });
  syncBuiltinESMExports();
  t.after(() => { transport.mock.restore(); syncBuiltinESMExports(); });
  const secret = 'synthetic-bridge-secret-for-offline-test-only';
  const customer = { id: 'synthetic-customer', email: 'customer@example.test', admin: false, sensitive: false };
  const adapter = createNativeRechargeAdapter({ nativeUrl: 'http://127.0.0.1:31993', secret,
    async getNativeAdminToken() { tokenRequests++; throw new Error('synthetic-private-token'); }
  });
  async function request(path, actor = customer, extraHeaders = {}) {
    const result = {};
    await adapter.handle({
      url: path, method: 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-id-recharge-assertion': signRechargeAssertion(secret, 'GET', path, actor), ...extraHeaders }
    }, {
      headersSent: false,
      writeHead(status) { this.headersSent = true; result.status = status; },
      end(raw) { result.body = JSON.parse(raw); }
    });
    assert.equal(JSON.stringify(result).includes('synthetic-private'), false);
    return result;
  }
  for (const path of ['/api/admin/cards', '/API/ADMIN/CARDS/', '/api/admin/sessions', '/api/admin/cdks', '/api/admin/cdks/returns/stock',
    '/api/admin/task-logs/original-job', '/api/admin/proxies', '/api/admin/addresses',
    '/api/admin/checkout/generate', '/api/admin/orbitcard/usage',
    '/api/admin/screenshots?path=checkout_debug%2Ffixture.png', '/api/admin/video?path=fixture.webm'])
    assert.equal((await request(path)).status, 403);
  for (const path of ['/debug_screenshots/fixture.png', '/media/fixture.webm', '/admin.js',
    '/api/admin/cards%2F1', '/api/admin/cards?token=synthetic'])
    assert.equal((await request(path)).status, 404);
  const administrator = { ...customer, admin: true };
  for (const path of ['/api/admin/cards', '/api/admin/sessions', '/api/admin/cdks', '/api/admin/orbitcard/usage'])
    assert.equal((await request(path, administrator)).status, 403);
  assert.equal((await request('/api/admin/cdks/returns/stock', { ...administrator, sensitive: true })).status, 403);
  assert.equal((await request('/api/admin/cards', customer, { cookie: 'synthetic=private' })).status, 401);
  assert.equal((await request('/api/admin/cards', customer, { origin: 'https://example.test' })).status, 401);
  let upgradeReply;
  adapter.upgrade({ method: 'GET', url: '/', socket: { remoteAddress: '127.0.0.1' }, headers: {
    'x-id-recharge-assertion': signRechargeAssertion(secret, 'GET', '/', customer)
  } }, { end(value) { upgradeReply = value; } }, Buffer.alloc(0));
  assert.match(upgradeReply, /^HTTP\/1\.1 403/);
  assert.equal(nativeRequests, 0);
  assert.equal(tokenRequests, 0);
});

test('only an authorized workspace status read gets matching, dated and redacted steps', async t => {
  const secret = 'synthetic-bridge-secret-for-offline-test-only';
  const origin = 'https://workspace.example.test';
  const jobKey = 'workspace-task';
  const path = '/api/task-status/' + jobKey;
  const adminPath = '/api/admin/task-logs/' + jobKey;
  const at = Date.parse('2026-11-10T15:13:28Z');
  let returnedJob = jobKey, detailReads = 0, detailUnavailable = false, succeeded = false, savedOrder;
  let nativeCode = 'SYNTHETIC-TZ8F';
  const transport = t.mock.method(http, 'request', (target, callback) => {
    assert.equal(target.method, 'GET');
    assert.ok([path, path + '?view=steps'].includes(target.path));
    const stream = new PassThrough();
    stream.setTimeout = () => {};
    stream.once('finish', () => {
      const body = { success: true, data: { jobKey: returnedJob, status: succeeded ? 'success' : 'failed', progress: succeeded ? 100 : 90,
        isTerminal: true, message: '支付结果未确认，请人工处理', cdkCode: 'private-code' } };
      const reply = Readable.from([Buffer.from(JSON.stringify(body))]);
      reply.statusCode = 200;
      reply.headers = { 'content-type': 'application/json' };
      callback(reply);
    });
    return stream;
  });
  syncBuiltinESMExports();
  t.after(() => { transport.mock.restore(); syncBuiltinESMExports(); });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    detailReads++;
    assert.equal(url.href, 'http://127.0.0.1:31993' + adminPath);
    assert.equal(verifyRechargeAssertion(secret, 'GET', adminPath, options.headers['x-id-recharge-assertion']).admin, true);
    if (detailUnavailable) throw new Error('private-transport');
    let id = 0;
    const step = (offset, source, text, key = jobKey) => ({ id: ++id, ts: at + offset, jobKey: key, source, text });
    return Response.json({
      success: true, task: { jobKey, status: succeeded ? 'success' : 'failed', cardLast4: '0123', cdk: nativeCode,
        tokenPreview: 'account@example.test', createdAt: new Date(at - 1).toISOString(), rawOutput: 'private-raw-output' }, runtimeEntries: [
        step(0, 'task', '任务已创建，CDK=private-code mode=local'),
        step(100, 'task', '开始第 1/3 次尝试'),
        step(200, 'task', '尝试 1 启动自动化 proxy=yes'),
        step(500, 'spawn/a1/stdout', '正在检查代理连通性...'),
        step(800, 'spawn/a1/stdout', '✅ [系统] 代理连接成功! 代理公网 IP: private-exit'),
        step(1000, 'spawn/a1/stdout', 'CHECKOUT_SOURCE: api'),
        step(1100, 'spawn/a1/stdout', '✅ [步骤] Checkout 页面已打开: https://example.test/private-url'),
        step(1200, 'spawn/a1/stdout', '✅ [步骤] Checkout 页面已打开，开始信用卡支付流程...'),
        step(1500, 'spawn/a1/stdout', '[Stripe] Step 2: 填写信用卡字段（iframe 自动识别）...'),
        step(1600, 'spawn/a1/stdout', '[Stripe] ✅ 卡号已填写 (iframe[0])'),
        step(1800, 'spawn/a1/stdout', '[Stripe] Step 6: 填写账单地址与姓名...'),
        step(1900, 'spawn/a1/stdout', '[Stripe] ✅ OpenAI 账单地址已填写，姓名: private-name'),
        step(2000, 'spawn/a1/stdout', '[Stripe] Step 9: 点击订阅/支付...'),
        step(2001, 'spawn/a1/stdout', '[Stripe] Step 9: private-ambiguous-text'),
        step(2100, 'spawn/a1/stdout', '[Stripe] ✅ 已点击提交按钮 (private-button)'),
        step(2200, 'spawn/a1/stdout', '[Stripe] Step 10: 等待支付结果（最长 60s，含 Stripe 处理中）...'),
        step(2300, 'spawn/a1/stdout', '[Stripe] ❌ 检测到明确的银行卡拒付提示'),
        step(2400, 'task', '尝试 1 失败，准备重试'),
        step(2500, 'task', '开始第 2/3 次尝试'),
        step(2600, 'spawn/a2/stdout', '[Stripe] Step 2: 填写信用卡字段（iframe 自动识别）...'),
        step(2700, 'spawn/a2/stdout', '[Stripe] Step 6: 填写账单地址与姓名...', 'unrelated-task'),
        step(2800, 'captcha', '[Stripe] Step 6: 填写账单地址与姓名...'),
        step(2900, 'spawn/a2/stderr', '[Stripe] ✅ 已点击提交按钮 (private-error)'),
        step(3000, 'task', succeeded ? '任务结束 status=success progress=100 message=private-terminal' : '任务结束 status=failed progress=90 message=private-terminal')
      ]
    });
  });
  const gateway = createCodexdaichongGateway({ upstreamUrl: 'http://127.0.0.1:31993', publicOrigin: origin, secret,
    getUnifiedPrincipal: req => ({ id: 'actor', email: 'actor@example.test', admin: req.isAdmin }),
    readWorkspaceOrderReceipt(key) { assert.equal(key, jobKey); return savedOrder; } });
  async function read({ isAdmin = true, details = true, site = 'same-origin' } = {}) {
    const req = Object.assign(Readable.from([]), { method: 'GET', isAdmin,
      url: '/integrations/codexdaichong' + path + (details ? '?view=steps' : ''),
      headers: { 'sec-fetch-site': site }, socket: { remoteAddress: '127.0.0.1' } });
    const { promise, resolve } = Promise.withResolvers();
    const res = Object.assign(new EventEmitter(), { writeHead() {}, end: raw => resolve(JSON.parse(raw)) });
    await gateway.handle(req, res);
    const body = await promise;
    assert.doesNotMatch(JSON.stringify(body), /private-|unrelated-task/);
    return body;
  }
  for (const options of [{ isAdmin: false }, { details: false }, { site: 'cross-site' }]) {
    const { data } = await read(options);
    assert.equal(data.steps, undefined);
    assert.equal(data.stepsAvailable, undefined);
  }
  returnedJob = 'wrong-job';
  assert.equal((await read()).success, false);
  assert.equal(detailReads, 0);
  returnedJob = jobKey;
  const { data } = await read();
  assert.equal(data.manualReview, true);
  assert.equal(data.stepsAvailable, true);
  assert.deepEqual(data.steps, [
    { stage: 'created_browser', at, id: 1 },
    { stage: 'attempt_started', at: at + 100, id: 2, attempt: 1 },
    { stage: 'started', at: at + 200, id: 3, attempt: 1 },
    { stage: 'network_check', at: at + 500, id: 4, attempt: 1 },
    { stage: 'network_ready', at: at + 800, id: 5, attempt: 1 },
    { stage: 'checkout_api_ready', at: at + 1000, id: 6, attempt: 1 },
    { stage: 'checkout_open', at: at + 1200, id: 8, attempt: 1 },
    { stage: 'payment_details', at: at + 1500, id: 9, attempt: 1 },
    { stage: 'card_number_entered', at: at + 1600, id: 10, attempt: 1 },
    { stage: 'billing_details', at: at + 1800, id: 11, attempt: 1 },
    { stage: 'billing_entered', at: at + 1900, id: 12, attempt: 1 },
    { stage: 'payment_submit_attempt', at: at + 2000, id: 13, attempt: 1 },
    { stage: 'payment_submitted', at: at + 2100, id: 15, attempt: 1 },
    { stage: 'payment_check', at: at + 2200, id: 16, attempt: 1 },
    { stage: 'payment_decline_detected', at: at + 2300, id: 17, attempt: 1 },
    { stage: 'worker_retry', at: at + 2400, id: 18, attempt: 1 },
    { stage: 'attempt_started', at: at + 2500, id: 19, attempt: 2 },
    { stage: 'payment_details', at: at + 2600, id: 20, attempt: 2 }
  ]);
  assert.equal(data.terminalAt, at + 3000);
  detailUnavailable = true;
  const fallback = await read();
  assert.equal(fallback.data.manualReview, true);
  assert.equal(fallback.data.steps, undefined);
  assert.equal(fallback.data.stepsAvailable, false);
  assert.equal(detailReads, 2);
  assert.equal(fallback.data.receipt, undefined);
  succeeded = true;
  detailUnavailable = false;
  const complete = (await read()).data.receipt;
  assert.deepEqual(complete, { accountEmail: 'account@example.test', cardLast4: '0123', codeTail: 'TZ8F',
    recordedAt: at - 1, confirmedAt: at + 3000, method: 'card' });
  savedOrder = { orderNo: 'OD-LOCAL-0012', plan: 'Plus', proCardNumber: 'private-pan' };
  assert.deepEqual((await read()).data.receipt, { ...complete, orderNo: 'OD-LOCAL-0012', plan: 'Plus' });
  for (const options of [{ isAdmin: false }, { details: false }, { site: 'cross-site' }]) {
    assert.equal((await read(options)).data.receipt, undefined);
  }
  nativeCode = '[checkout-debug]';
  assert.equal((await read()).data.receipt, undefined);
  nativeCode = 'SYNTHETIC-TZ8F';
  detailUnavailable = true;
  assert.deepEqual((await read()).data.receipt, { orderNo: 'OD-LOCAL-0012', plan: 'Plus' });
});

test('第三方执行路径只显示收到的查询与验证事件', () => {
  const jobKey = 'provider-job';
  const at = Date.parse('2026-11-10T15:13:28Z');
  const text = [
    '任务已创建，CDK=private-code mode=gpt-api',
    'Desolate Open Session 格式检查通过，套餐代码 private-plan',
    '状态轮询第 1 次失败: private-error',
    '订单查询第 2 次：status=processing，message=private-receipt',
    '订单需要人机验证 captcha=private-id url=ready',
    '订单查询第 3 次：status=succeeded，message=private-receipt'
  ];
  const history = rechargeTaskStepHistory({ success: true, task: { jobKey }, runtimeEntries: text.map((line, index) => ({
    id: index + 1, ts: at + index, jobKey, source: 'task', text: line
  })) }, { jobKey, status: 'running' });
  assert.deepEqual(history.steps, [
    { stage: 'created_provider', at, id: 1 },
    { stage: 'provider_input_checked', at: at + 1, id: 2 },
    { stage: 'provider_query_failed', query: 1, at: at + 2, id: 3 },
    { stage: 'provider_query', query: 2, at: at + 3, id: 4 },
    { stage: 'provider_verification', at: at + 4, id: 5 },
    { stage: 'provider_query', query: 3, at: at + 5, id: 6 }
  ]);
  assert.equal(history.terminalAt, undefined);
  assert.doesNotMatch(JSON.stringify(history), /private-/);
});

test('工作台步骤细化覆盖登录与定价环节，并提取脱敏后的卡拒付原因与 CDK 回滚状态', () => {
  const jobKey = 'diag-job';
  const at = Date.parse('2026-12-21T02:31:10Z');
  const entries = [
    [0, 'task', '任务已创建，CDK=private-code mode=local'],
    [1000, 'task', '套餐选路 plan=plus region=PH currency=PHP network=proxy#56'],
    [4000, 'spawn/a1/stdout', '🔐 [步骤] 正在使用 Session 登录 ChatGPT...'],
    [9000, 'spawn/a1/stdout', '✅ [步骤] Session 登录成功: private@example.test'],
    [10000, 'spawn/a1/stdout', '🧭 [步骤] 正在打开定价页并选择升级套餐...'],
    [15000, 'spawn/a1/stdout', '✅ [步骤] 已打开 ChatGPT 定价页 (#pricing)'],
    [16000, 'spawn/a1/stdout', '🌏 [步骤] 正在选择账单地区: 菲律宾...'],
    [17000, 'spawn/a1/stdout', '✅ [步骤] 定价页已显示目标地区价格 (PH)，跳过地区切换'],
    [18000, 'spawn/a1/stdout', '📦 [步骤] 正在点击升级按钮 (套餐: plus)...'],
    [20000, 'spawn/a1/stdout', '✅ [步骤] 已点击升级按钮: /Upgrade to Plus/i'],
    [30000, 'spawn/a1/stdout', '[PaymentRetry] 已预留卡片 #1: ...7072'],
    [35000, 'spawn/a1/stdout', '[Stripe] ❌ 检测到明确的银行卡拒付提示'],
    [35100, 'spawn/a1/stdout', '[Stripe] 拒付原因: Your card number is incorrect. private-card-token'],
    [35200, 'spawn/a1/stdout', '[PaymentRetry] Stripe 拒绝支付，标记卡片已报废 (ID: 17, ...7072)'],
    [36000, 'spawn/a1/stdout', '[PaymentRetry] 已预留卡片 #2: ...9382'],
    [40000, 'spawn/a1/stdout', '[Stripe] ❌ 检测到明确的银行卡拒付提示'],
    [40100, 'spawn/a1/stdout', "[Stripe] 拒付原因: This card type isn't accepted. Try a different card."],
    [40200, 'spawn/a1/stdout', '[PaymentRetry] Stripe 拒绝支付，标记卡片已报废 (ID: 18, ...9382)'],
    [40300, 'spawn/a1/stdout', '[PaymentRetry] 卡池已无更多可用卡（已拒 2 张）'],
    [41000, 'task', 'CDK private-code 已回滚为未使用']
  ].map(([offset, source, text], index) => ({ id: index + 1, ts: at + offset, jobKey, source, text }));

  const body = { success: true, task: { jobKey, status: 'failed' }, runtimeEntries: entries };
  const history = rechargeTaskStepHistory(body, { jobKey, status: 'failed' });
  assert.deepEqual(history.steps.map(step => step.stage), [
    'created_browser', 'route_selected', 'session_login', 'session_login_ok',
    'pricing_open', 'pricing_ready', 'region_select', 'region_ready',
    'plan_click', 'plan_clicked', 'card_reserved', 'payment_decline_detected',
    'card_declined_marked', 'card_reserved', 'payment_decline_detected',
    'card_declined_marked', 'cdk_rolled_back'
  ]);
  const diagnostics = workspaceTaskDiagnostics({ jobKey, status: 'failed', isTerminal: true }, body);
  assert.equal(diagnostics.category, 'card_declined');
  assert.equal(diagnostics.cdkRolledBack, true);
  assert.deepEqual(diagnostics.cardDeclines, [
    { last4: '7072', reason: '卡号不正确' },
    { last4: '9382', reason: '不支持该卡类型' }
  ]);
  assert.match(diagnostics.summary, /尾号 7072（卡号不正确）/);
  assert.match(diagnostics.summary, /尾号 9382（不支持该卡类型）/);
  assert.doesNotMatch(JSON.stringify({ history, diagnostics }), /private-/);
});

test('workspace diagnostics surface Plus zero-trial, discount-offer, and page-load timeout reasons clearly', () => {
  const zeroTrialJob = '1798216772661-zero-trial';
  const zeroTrial = workspaceTaskDiagnostics(
    { jobKey: zeroTrialJob, status: 'manual', isTerminal: true },
    {
      success: true,
      task: { jobKey: zeroTrialJob, status: 'manual' },
      runtimeEntries: [
        { ts: 1000, source: 'attempt', jobKey: zeroTrialJob, text: '❌ [运行时错误]: 该账号为 Plus 0 元购优惠账号，不能继续充值 Plus，请转人工核对' },
        { ts: 1100, source: 'task', jobKey: zeroTrialJob, text: 'CDK KC-SYNTHETIC-ZERO 已回滚为未使用' }
      ]
    }
  );
  assert.equal(zeroTrial.category, 'plus_zero_trial');
  assert.match(zeroTrial.summary, /Plus 0 元购/);
  assert.equal(zeroTrial.cdkRolledBack, true);

  const discountJob = '1798216772662-discount';
  const discount = workspaceTaskDiagnostics(
    { jobKey: discountJob, status: 'manual', isTerminal: true },
    {
      success: true,
      task: { jobKey: discountJob, status: 'manual' },
      runtimeEntries: [
        { ts: 1000, source: 'attempt', jobKey: discountJob, text: '❌ [运行时错误]: 该账号为 Plus 半价优惠账号，不能继续充值 Plus，请转人工核对' },
        { ts: 1100, source: 'task', jobKey: discountJob, text: 'CDK KC-SYNTHETIC-DISC 已回滚为未使用' }
      ]
    }
  );
  assert.equal(discount.category, 'plus_discount_offer');
  assert.match(discount.summary, /Plus 半价优惠/);

  const timeoutJob = '1798216772663-goto-timeout';
  const gotoTimeout = workspaceTaskDiagnostics(
    { jobKey: timeoutJob, status: 'failed', isTerminal: true },
    {
      success: true,
      task: { jobKey: timeoutJob, status: 'failed' },
      runtimeEntries: [
        { ts: 1000, source: 'attempt', jobKey: timeoutJob, text: '❌ [运行时错误]: page.goto: Timeout 30000ms exceeded.' },
        { ts: 1100, source: 'task', jobKey: timeoutJob, text: 'CDK KC-SYNTHETIC-TOUT 已回滚为未使用' }
      ]
    }
  );
  assert.equal(gotoTimeout.category, 'page_load_timeout');
  assert.match(gotoTimeout.summary, /打开 ChatGPT 页面超时/);
  assert.equal(gotoTimeout.beforePayment, true);
});
