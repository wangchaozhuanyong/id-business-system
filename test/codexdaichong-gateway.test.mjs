import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { loadCodexdaichongAssets } from '../modules/recharge/codexdaichong/assets.mjs';
import { createCodexdaichongGateway } from '../modules/recharge/codexdaichong/gateway.mjs';
import { createNativeRechargeAdapter } from '../modules/recharge/codexdaichong/native-adapter.mjs';
import { orderCardNumberProjection } from '../server/local-business.mjs';
import { sessionCardNumbers } from '../server/preview.mjs';

const prefix = '/integrations/codexdaichong';
const member = { id: 'u-1', email: 'member@example.test', admin: false, sensitive: false };
const admin = { ...member, id: 'u-2', admin: true, sensitive: true };

test('银行卡池与 Session 列表仅向既有敏感资料角色返回有证据的完整号码', async t => {
  const cardNumber = '1000000000001234';
  const conflictingNumber = '1000000000011234';
  const cards = [{ id: 1, last4: '1234', card_number: cardNumber, card_cvc: 'sample-cvc' },
    { id: 2, last4: '5678', card_number: cardNumber }];
  const sessions = [{ job_key: 'linked', status: 'success', card_last4: '1234' },
    { job_key: 'mismatch', status: 'success', card_last4: '5678' },
    { job_key: 'unlinked', status: 'success', card_last4: '1234', cardNumber },
    { job_key: 'conflicting-archive', status: 'success', card_last4: '1234' },
    { job_key: 'duplicate-job', status: 'success', card_last4: '1234' },
    { job_key: 'from-archive', status: 'success', card_last4: '1234' },
    { job_key: 'running', status: 'running', card_last4: '1234' }];
  const order = { source: '线上代充', product: 'GPT', payment: '银行卡', paymentId: '1234', proCardNumber: cardNumber };
  const orders = ['linked', 'mismatch', 'conflicting-archive', 'duplicate-job', 'from-archive', 'running']
    .map(taskId => ({ ...order, taskId }));
  orders[2].cardId = 'recharge:2';
  orders[4] = { ...orders[4], cardId: 'recharge:1', proCardNumber: '' };
  orders.push({ ...order, taskId: 'duplicate-job', payment: '苹果内购' });
  const cardNumberFor = orderCardNumberProjection({
    featureDocument: name => ({ data: name === 'order-card-archive' ? {
      cards: { 'recharge:1': { number: cardNumber }, 'recharge:2': { number: conflictingNumber } }
    } : undefined })
  });
  const secret = randomBytes(48).toString('base64url');
  const engine = await listen(t, (req, res) => {
    const body = req.url === '/api/admin/cards' ? { cards } : { items: sessions, total: sessions.length };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  const adapter = await listen(t, createNativeRechargeAdapter({ nativeUrl: engine, secret,
    getNativeAdminToken: () => 'fixture' }).handle);
  let actor = admin;
  const lookupCalls = [];
  const gateway = await listen(t, createCodexdaichongGateway({
    upstreamUrl: adapter, publicOrigin: 'https://fixture.example.test', secret, getUnifiedPrincipal: () => actor,
    readSessionCardNumbers(jobKeys) {
      lookupCalls.push([...jobKeys]);
      return sessionCardNumbers(orders, jobKeys, cardNumberFor);
    }
  }).handle);
  const get = path => fetch(gateway + prefix + '/api/admin/' + path);
  for (actor of [member, { ...admin, sensitive: false }]) {
    assert.equal((await get('cards')).status, 403);
    assert.equal((await get('sessions?limit=4')).status, 403);
  }
  assert.deepEqual(lookupCalls, []);
  actor = admin;
  const cardResponse = await get('cards');
  assert.equal(cardResponse.headers.get('cache-control'), 'no-store');
  const actualCards = (await cardResponse.json()).cards;
  assert.deepEqual(actualCards.map(row => row.card_number), [cardNumber, '']);
  assert(!actualCards.some(row => Object.hasOwn(row, 'card_cvc')));
  const sessionResponse = await get('sessions?limit=4');
  assert.equal(sessionResponse.headers.get('cache-control'), 'no-store');
  const actualSessions = await sessionResponse.json();
  assert.equal(actualSessions.total, sessions.length);
  assert.deepEqual(actualSessions.items.map(row => row.cardNumber), [cardNumber, '', '', '', '', cardNumber, '']);
  assert.deepEqual(lookupCalls, [['linked', 'mismatch', 'unlinked', 'conflicting-archive', 'duplicate-job', 'from-archive']]);
});

test('task records show safe summaries without exposing recharge codes, authorization or raw errors', async t => {
  const code = 'KC-SYNTHETIC-HOLD1234';
  const privateData = 'https://checkout.example.test/SECRET-FIXTURE';
  const rows = [
    { jobKey: 'manual-job', status: 'manual', progress: 90, cdk: code, token: 'private-fixture-token',
      message: '付款结果待核实，已转人工确认 ' + privateData, rawOutput: privateData },
    { jobKey: 'failed-job', status: 'failed', progress: 20, message: '未找到套餐升级按钮 ' + privateData },
    { jobKey: 'running-job', status: 'running', progress: 40, cdk: '[checkout-debug]', message: '正在填写账单资料' }
  ];
  const engine = await listen(t, (req, res) => {
    const body = req.url === '/api/admin/data' ? { success: true, logs: rows, manual_holds: [{ cdkCode: code }] }
      : req.url === '/api/admin/task-logs' ? { success: true, tasks: rows }
      : { success: true, task: rows[0], runtimeEntries: [{ text: privateData }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  const gateway = createCodexdaichongGateway({ upstreamUrl: engine, publicOrigin: 'https://fixture.example.test',
    secret: randomBytes(48).toString('base64url'), getUnifiedPrincipal: () => admin });
  const host = await listen(t, gateway.handle);
  const get = async path => {
    const data = await (await fetch(host + prefix + '/api/admin/' + path)).json();
    for (const value of [code, privateData, 'private-fixture-token']) assert(!JSON.stringify(data).includes(value));
    return data;
  };
  const overview = await get('data');
  assert(!Object.hasOwn(overview.logs[0], 'cdk'));
  assert(!Object.hasOwn(overview.manual_holds[0], 'cdkCode'));
  const { tasks } = await get('task-logs');
  assert.equal(tasks[0].cdk, '尾号 1234');
  assert.equal(tasks[0].token, '已记录（隐藏）');
  assert.equal(tasks[0].message, '当时的付款结果未确认');
  assert.equal(tasks[1].message, '定价页未找到套餐升级按钮');
  assert(!Object.hasOwn(tasks[1], 'cdk') && !Object.hasOwn(tasks[1], 'token'));
  assert.equal(tasks[2].cdk, '支付链接调试');
  assert.equal(tasks[2].message, '正在填写支付资料');
  const detail = await get('task-logs/manual-job');
  assert.equal(detail.task.message, tasks[0].message);
  assert.deepEqual(detail.runtimeEntries, []);
});

test('billing history cannot be deleted through the host gateway; queries and exports remain available', async t => {
  const forwarded = [], secret = randomBytes(48).toString('base64url');
  const origin = 'https://billing.example.test';
  const engine = await listen(t, (req, res) => {
    forwarded.push([req.method, req.url]);
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true }));
  });
  let actor = admin;
  const gateway = createCodexdaichongGateway({ upstreamUrl: engine, publicOrigin: origin, secret,
    getUnifiedPrincipal: () => actor });
  const host = await listen(t, gateway.handle);
  for (actor of [admin, { ...admin, sensitive: false }, member]) {
    for (const path of ['/api/admin/billing/7', '/api/admin/billing/failed', '/api/admin/billing/7/',
      '/api/admin/billing/7?audit=1', '/API/ADMIN/BILLING/7', '/api/admin/b%69lling/%37']) {
      const response = await fetch(host + prefix + path, { method: 'DELETE', headers: { Origin: origin } });
      assert.equal(response.status, 403); await response.arrayBuffer();
    }
  }
  assert.deepEqual(forwarded, []);
  actor = admin;
  for (const path of ['/api/admin/billing', '/api/admin/billing/export', '/api/admin/billing/summary/1111']) {
    const response = await fetch(host + prefix + path);
    assert.equal(response.status, 200); await response.arrayBuffer();
  }
  assert.equal(forwarded.length, 3);
  assert(forwarded.every(([method]) => method === 'GET'));
  const assets = await loadCodexdaichongAssets();
  for (const path of ['/admin', '/admin.js'])
    assert.doesNotMatch(String(assets.get(path).body), /delete(?:Failed)?Billing|\/api\/admin\/billing[^\s]*['"`],?\s*\{\s*method:\s*['"]DELETE/i);
});

test('only a committed card-plan write publishes its private version', async t => {
  const origin = 'https://cards.example.test', versions = [];
  let status = 409, marker = '8';
  const engine = await listen(t, (req, res) => {
    assert.equal(req.url, '/api/admin/cards/plan-policy');
    assert.equal(req.method, 'PUT');
    req.resume();
    res.writeHead(status, { 'Content-Type': 'application/json', 'X-ID-Recharge-Card-Plan-Version': marker });
    res.end(JSON.stringify({ success: status === 200 }));
  });
  const gateway = createCodexdaichongGateway({
    upstreamUrl: engine, publicOrigin: origin, secret: randomBytes(48).toString('base64url'),
    getUnifiedPrincipal: () => admin, onCardPlanChange: version => versions.push(version)
  });
  const host = await listen(t, gateway.handle);
  const write = () => fetch(host + prefix + '/api/admin/cards/plan-policy', {
    method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal((await write()).status, 409);
  assert.deepEqual(versions, []);
  status = 200;
  const response = await write();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-id-recharge-card-plan-version'), null);
  assert.deepEqual(versions, [8]);
  marker = 'invalid';
  assert.equal((await write()).status, 200);
  assert.deepEqual(versions, [8]);
});

test('删除关联卡前先留存订单资料；留存失败不会转发删除，未授权请求不触发留存', async t => {
  const origin = 'https://cards.example.test', events = [];
  const engine = await listen(t, (req, res) => {
    events.push('delete');
    assert.equal(req.method, 'DELETE');
    assert.match(req.url, /^\/api\/admin\/cards\/7\/?$/);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  });
  let blocked = true, principal = admin;
  const gateway = createCodexdaichongGateway({
    upstreamUrl: engine, publicOrigin: origin, secret: randomBytes(48).toString('base64url'),
    getUnifiedPrincipal: () => principal,
    beforeCardDelete: async (id, actor) => {
      assert.equal(id, 'recharge:7');
      assert.equal(actor.id, admin.id);
      if (blocked) throw new Error('合成留存失败');
      events.push('archive');
    }
  });
  const host = await listen(t, gateway.handle);
  const remove = (requestOrigin = origin, trailingSlash = '') => fetch(host + prefix + '/api/admin/cards/7' + trailingSlash,
    { method: 'DELETE', headers: { Origin: requestOrigin } });
  assert.equal((await remove()).status, 409);
  assert.deepEqual(events, []);
  blocked = false;
  assert.equal((await remove('https://other.example.test')).status, 403);
  principal = member;
  assert.equal((await remove()).status, 403);
  assert.deepEqual(events, []);
  principal = admin;
  assert.equal((await remove()).status, 200);
  assert.deepEqual(events, ['archive', 'delete']);
  assert.equal((await remove(origin, '/')).status, 200);
  assert.deepEqual(events.slice(2), ['archive', 'delete']);
});

test('冻结卡写入检查拦截重新导入和恢复，其他配置按原入口转发', async t => {
  const origin = 'https://cards.example.test', forwarded = [];
  const engine = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    forwarded.push([req.url, JSON.parse(Buffer.concat(chunks))]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"success":true}');
  });
  const guard = ({ id, kind, data }) => {
    if (id === 'orbitcard:8' || (kind === 'import' && data.cards[0].card_number === '4242424242424242') ||
      (kind === 'config' && Object.hasOwn(data, 'card_pool')))
      throw Object.assign(new Error('冻结银行卡不能重新加入卡池'), { status: 409 });
  };
  const gateway = createCodexdaichongGateway({ upstreamUrl: engine, publicOrigin: origin,
    secret: randomBytes(48).toString('base64url'), getUnifiedPrincipal: () => admin, beforeCardWrite: guard });
  const host = await listen(t, gateway.handle);
  const post = (path, body) => fetch(host + prefix + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const importPath = '/api/admin/cards/import';
  assert.equal((await post(importPath, { cards: [{ card_number: '4242424242424242' }] })).status, 409);
  assert.equal((await post('/api/admin/orbitcard/cards/00%38/restore', {})).status, 409);
  assert.equal((await post('/api/admin/config', { card_pool: [] })).status, 409);
  assert.equal((await post('/api/admin/cards/stop-use', {})).status, 404);
  assert.deepEqual(forwarded, []);
  const config = { maintenance_mode: false };
  assert.equal((await post('/api/admin/config', config)).status, 200);
  const valid = { cards: [{ card_number: '4000000000000002' }] };
  assert.equal((await post(importPath, valid)).status, 200);
  assert.deepEqual(forwarded, [['/api/admin/config', config], [importPath, valid]]);
});

test('browser progress uses only confirmed native receipts and never resends a submission', async (t) => {
  const secret = randomBytes(48).toString('base64url');
  const origin = 'https://recharge.example.test';
  const jobKey = 'fixture-job-1';
  const path = '/api/task-status/' + jobKey;
  let submissions = 0;
  let receipt = { status: 503, body: { success: false, message: '系统维护中，请稍后再试' } };
  let task = { jobKey, status: 'running', isTerminal: false, progress: 100, message: '正在开通中' };
  const engine = await listen(t, async (req, res) => {
    let status = 200;
    let body;
    if (req.url === '/api/run-process') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { cdk: 'KC-SYNTHETIC', session: 'synthetic-session' });
      submissions++;
      ({ status, body } = receipt);
    } else if (decodeURIComponent(req.url).trimEnd() === path) {
      body = { success: true, data: task };
    } else if (req.url === '/api/cdk/query?cdk=KC-SYNTHETIC') {
      body = { success: true, data: { status: '开通中', jobKey } };
    } else {
      assert.equal(req.url, '/api/cdk/query?cdk=KC-USED');
      body = { success: true, data: { status: '已使用', jobKey: null } };
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  const gateway = createCodexdaichongGateway({
    upstreamUrl: engine, publicOrigin: origin, secret, getUnifiedPrincipal: () => member
  });
  const host = await listen(t, gateway.handle);
  const lookup = async (path) => (await fetch(host + prefix + path)).json();
  const submit = () => fetch(host + prefix + '/api/run-process', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cdk: 'KC-SYNTHETIC', session: 'synthetic-session' })
  });

  const maintenance = await submit();
  assert.equal(maintenance.status, 503);
  assert.deepEqual(await maintenance.json(), {
    success: false, notAccepted: true, code: 'maintenance_mode',
    message: '系统维护中，充值任务未启动，请待维护结束后再提交'
  });
  receipt = { status: 503, body: { success: false, message: '其他异常：系统维护中，请稍后再试' } };
  assert.equal((await (await submit()).json()).notAccepted, undefined);
  receipt.body = { success: false, message: '系统维护中，请稍后再试', notAccepted: true, code: 'maintenance_mode', jobKey };
  assert.equal((await (await submit()).json()).notAccepted, undefined);
  receipt.body = { success: false, code: 'recharge_plan_cards_unavailable', execution_started: false, message: 'internal card detail' };
  assert.deepEqual(await (await submit()).json(), {
    success: false, notAccepted: true, code: 'recharge_plan_cards_unavailable',
    message: '该套餐暂无可用银行卡，请稍后再试或联系客服。'
  });
  delete receipt.body.execution_started;
  assert.equal((await (await submit()).json()).notAccepted, undefined);
  receipt = {
    status: 200,
    body: { success: true, jobKey, message: '正在恢复原任务', stage: 'paid', session: 'private-fixture' }
  };
  assert.deepEqual(await (await submit()).json(), { success: true, jobKey });
  receipt.body.message = '任务已启动，正在为您开通中...';
  assert.deepEqual(await (await submit()).json(), { success: true, jobKey, stage: 'preparing' });
  assert.equal(submissions, 7);

  const generic = (await lookup(path)).data;
  assert.equal(generic.stage, undefined);
  assert.equal(generic.progress, 99);
  task = {
    ...task, message: '正在填写银行卡信息...', cdkCode: 'private-code', session: 'private-session',
    cardLast4: '1234', phone: 'private-phone', screenshots: ['private-path'],
    captcha: { status: 'pending', id: 'private-id', url: 'https://example.test/private', expiresAt: '1794270000' }
  };
  const presentedTask = (await lookup(path)).data;
  assert.deepEqual(presentedTask, {
    jobKey, status: 'running', isTerminal: false, progress: 99, stage: 'payment_details',
    captcha: null
  });
  assert.deepEqual(
    await lookup('/api/task-status/%66ixture%2Djob-1%20'),
    await lookup(path),
    'encoded equivalents must receive the same safe projection'
  );
  task.message = '日志提示：支付失败，未支付成功';
  assert.equal((await lookup(path)).data.stage, undefined);
  task.message = '付款成功';
  assert.equal((await lookup(path)).data.stage, 'paid');
  assert.equal((await lookup(path)).data.status, 'running');
  task = { ...task, status: 'failed', isTerminal: true, message: '已转人工核实；内部诊断' };
  const held = await lookup(path);
  assert.equal(held.data.manualReview, true);
  assert.equal(held.data.message, undefined);
  task = { ...task, status: 'success', isTerminal: false };
  assert.equal((await lookup(path)).success, false);
  task.isTerminal = true;
  assert.equal((await lookup(path)).data.progress, 100);
  task.jobKey = 'different-task';
  assert.equal((await lookup(path)).success, false);

  assert.deepEqual((await lookup('/api/cdk/query?cdk=KC-SYNTHETIC')).data, { status: '开通中', jobKey });
  assert.deepEqual((await lookup('/api/cdk/query?cdk=KC-USED')).data, { status: '已使用', jobKey: null });
  assert.equal(submissions, 7);
});

test('proxy import normalizes a complete batch before forwarding and rejects invalid or unauthorized writes', async t => {
  const received = [];
  const secret = randomBytes(48).toString('base64url');
  const engine = await listen(t, async (req, res) => {
    assert.equal(req.url, '/api/admin/recharge-routing/proxies');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    assert.equal(Number(req.headers['content-length']), body.length);
    received.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, added: 1 }));
  });
  const adapter = await listen(t, createNativeRechargeAdapter({ nativeUrl: engine, secret,
    getNativeAdminToken: async actor => { assert.equal(actor.id, admin.id); return 'synthetic'; } }).handle);
  const origin = 'http://proxy-import.test';
  const gateway = createCodexdaichongGateway({ upstreamUrl: adapter, publicOrigin: origin, secret,
    getUnifiedPrincipal: req => req.headers['x-test-role'] === 'admin' ? admin
      : req.headers['x-test-role'] === 'employee' ? member : null });
  const host = await listen(t, (req, res) => { void gateway.handle(req, res); });
  const url = host + prefix + '/api/admin/proxies';
  const raw = 'Socks5://gate.example.test:8082:example-session-{session}:p@ss:word';
  const canonical = 'socks5://example-session-{session}:p%40ss%3Aword@gate.example.test:8082';
  const send = (body, role = 'admin', from = origin, type = 'application/json') => fetch(url, {
    method: 'POST', headers: { Origin: from, 'content-type': type, 'x-test-role': role },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
  assert.equal((await send({ proxies: [raw, canonical], countryCode: 'PH', proxyType: 'mobile' })).status, 200);
  assert.deepEqual(received, [{ proxies: [canonical], countryCode: 'PH', proxyType: 'mobile' }]);
  assert.equal((await send({ proxy_url: raw, countryCode: 'MX' })).status, 200, '保留原单条别名兼容');
  assert.deepEqual(received[1], { proxies: [canonical], countryCode: 'MX' });
  const before = received.length;
  assert.equal((await send({ proxies: [raw], countryCode: 'PH', proxyType: 'socks5' })).status, 400);
  const missing = await send({ proxies: [raw] });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).message, '请选择代理国家');
  const rejected = await send({ proxies: [raw, 'https://api.example.test/extract?id=synthetic'], countryCode: 'EG' });
  assert.equal(rejected.status, 400);
  const message = (await rejected.json()).message;
  assert.match(message, /第 2 行.*整批未保存/);
  assert(!message.includes('p@ss') && !message.includes('synthetic'));
  assert.equal((await send({ proxies: [raw] }, 'employee')).status, 403);
  assert.equal((await send({ proxies: [raw] }, 'guest')).status, 401);
  assert.equal((await send({ proxies: [raw] }, 'admin', 'http://other.test')).status, 403);
  assert.equal((await send('{invalid')).status, 400);
  assert.equal((await send({ proxies: [raw] }, 'admin', origin, 'text/plain')).status, 415);
  assert.equal((await send(JSON.stringify({ proxies: ['x'.repeat(15 * 1024 * 1024)] }))).status, 413);
  assert.equal(received.length, before, '失败批次没有向执行器发送任何条目');
});

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('gateway preserves unified-session JSON requests and blocks the retired provider routes', async (t) => {
  const secret = randomBytes(48).toString('base64url');
  const upstreamRequests = [];
  const engine = await listen(t, async (req, res) => {
    const [payload, signature] = req.headers['x-id-recharge-assertion'].split('.');
    assert.equal(signature, createHmac('sha256', secret).update(payload).digest('base64url'));
    const claim = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.equal(claim.path, req.url);
    assert.equal(claim.method, req.method);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    upstreamRequests.push({
      claim,
      cookie: req.headers.cookie,
      authorization: req.headers.authorization,
      body: Buffer.concat(chunks).toString()
    });
    if (req.url === '/api/task-captcha/fixture') {
      res
        .writeHead(302, {
          Location: 'https://validation.example.test/challenge',
          'Set-Cookie': 'upstream=fixture'
        })
        .end();
    } else {
      res
        .writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'upstream=fixture' })
        .end(
          JSON.stringify(
            req.url === '/api/public/runtime'
              ? { success: true, runtime: { active_foreground_jobs: 0, max_foreground_jobs: 1 } }
              : { success: true }
          )
        );
    }
  });
  let gateway;
  const origin = await listen(t, (req, res) => gateway.handle(req, res));
  gateway = createCodexdaichongGateway({
    upstreamUrl: engine,
    publicOrigin: origin,
    secret,
    getUnifiedPrincipal: (req) => ({ 'id=member': member, 'id=admin': admin })[req.headers.cookie]
  });
  const makeRequest = (path, init) => fetch(origin + prefix + path, init);
  const memberHeaders = { Cookie: 'id=member', Authorization: 'Bearer forged' };
  const adminHeaders = { Cookie: 'id=admin', Origin: origin };

  assert.equal((await makeRequest('/status')).status, 401);
  assert.deepEqual(await (await makeRequest('/status', { headers: memberHeaders })).json(), {
    ready: true,
    admin: false
  });
  assert.equal(
    (await makeRequest('/admin?view=dashboard', { headers: memberHeaders })).status,
    403
  );
  assert.equal((await makeRequest('/api/admin/cards', { headers: memberHeaders })).status, 403);
  assert.equal(
    (await makeRequest('/api/admin/change-password/', { headers: adminHeaders, method: 'POST' }))
      .status,
    404
  );
  assert.equal(
    (await makeRequest('/api/admin/login', { headers: adminHeaders, method: 'POST' })).status,
    404
  );
  assert.equal(
    (await makeRequest('/api/external/cards/push', { headers: adminHeaders, method: 'POST' }))
      .status,
    404
  );
  assert.equal(
    (await makeRequest('/api/cdk/query-batch', { headers: memberHeaders, method: 'POST' })).status,
    403
  );
  const success = await makeRequest('/api/cdk/query-batch', {
    method: 'POST',
    headers: {
      ...memberHeaders,
      Origin: origin,
      'Content-Type': 'application/json',
      'X-ID-Recharge-Assertion': 'forged'
    },
    body: '{"cdks":["fixture"]}'
  });
  assert.deepEqual(await success.json(), { success: true });
  assert.equal(success.headers.get('set-cookie'), null);
  assert.deepEqual(upstreamRequests.at(-1).claim.actor, { ...member, clientIp: '127.0.0.1' });
  assert.equal(upstreamRequests.at(-1).cookie, undefined);
  assert.equal(upstreamRequests.at(-1).authorization, undefined);
  assert.equal(upstreamRequests.at(-1).body, '{"cdks":["fixture"]}');
  assert.equal((await makeRequest('/api/admin/cards', { headers: adminHeaders })).status, 200);
  assert.deepEqual(upstreamRequests.at(-1).claim.actor, { ...admin, clientIp: '127.0.0.1' });
  await makeRequest('/api/public/runtime', { headers: { ...memberHeaders, 'x-forwarded-for': 'spoofed, 203.0.113.17', 'x-real-ip': 'spoofed' } });
  assert.equal(upstreamRequests.at(-1).claim.actor.clientIp, '203.0.113.17');

  const forwardedCount = upstreamRequests.length;
  const captcha = await makeRequest('/api/task-captcha/fixture', {
    headers: memberHeaders,
    redirect: 'manual'
  });
  assert.equal(captcha.status, 404);
  assert.equal(captcha.headers.get('location'), null);
  assert.equal(captcha.headers.get('set-cookie'), null);
  for (const path of ['/api/admin/gpt-api', '/api/admin/gpt-api/status', '/api/admin/gpt-api/test']) {
    assert.equal((await makeRequest(path, { headers: adminHeaders })).status, 404);
    assert.equal((await makeRequest(path, { method: 'POST', headers: { ...adminHeaders, Origin: origin } })).status, 404);
  }
  assert.equal(upstreamRequests.length, forwardedCount);
});

test('invoice queries preserve the Session body and original checker outcome across the gateway and adapter', async t => {
  const path = '/api/public/subscription/check';
  const origin = 'https://invoice.example.test';
  const secret = randomBytes(48).toString('base64url');
  const body = JSON.stringify({ session: '{"accessToken":"synthetic-invoice-fixture"}', timezone_offset_min: 480 });
  const accepted = { success: true, data: { plan: 'ChatGPT Plus', hasActiveSubscription: true } };
  const rejected = { success: false, message: 'Session 无效或已过期，请重新获取 Session' };
  let reply = { status: 200, json: accepted };
  let nativeRequests = 0;
  const engine = await listen(t, async (req, res) => {
    nativeRequests++;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, path);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), body);
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply.json));
  });
  const adapter = await listen(t, createNativeRechargeAdapter({ nativeUrl: engine, secret,
    getNativeAdminToken: () => { throw new Error('invoice query uses no admin token'); } }).handle);
  const gateway = await listen(t, createCodexdaichongGateway({
    upstreamUrl: adapter, publicOrigin: origin, secret,
    getUnifiedPrincipal: req => req.headers.cookie === 'id=member' ? member : null
  }).handle);
  const query = (cookie, from = origin) => fetch(gateway + prefix + path, {
    method: 'POST', headers: { Origin: from, Cookie: cookie, 'Content-Type': 'application/json' }, body
  });
  assert.equal((await query('id=unknown')).status, 401);
  assert.equal((await query('id=member', 'https://other.example.test')).status, 403);
  assert.equal(nativeRequests, 0);
  for (const receipt of [reply, { status: 401, json: rejected }]) {
    reply = receipt;
    const response = await query('id=member');
    assert.equal(response.status, receipt.status);
    assert.deepEqual(await response.json(), receipt.json);
  }
  assert.equal(nativeRequests, 2);
});

test('gateway forwards batch-toggle and single-card toggle directly to upstream', async t => {
  const secret = randomBytes(48).toString('base64url');
  const calls = [];
  const upstream = await listen(t, (req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : null;
      calls.push({ method: req.method, url: req.url, body: parsed });
      if (req.method === 'POST' && req.url === '/api/admin/cards/batch-toggle') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, affected: 2, is_enabled: parsed?.is_enabled }));
      }
      if (req.method === 'PUT' && req.url === '/api/admin/cards/12/toggle') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, is_enabled: parsed?.is_enabled, is_active: parsed?.is_enabled }));
      }
      res.writeHead(404).end();
    });
  });

  const gateway = await listen(t, createCodexdaichongGateway({
    upstreamUrl: upstream, publicOrigin: 'https://example.test', secret,
    getUnifiedPrincipal: () => ({ id: 'admin-1', email: 'admin@example.test', admin: true })
  }).handle);

  // Test batch toggle all cards disabled (一键关闭全部)
  const batchRes = await fetch(gateway + '/integrations/codexdaichong/api/admin/cards/batch-toggle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.test' },
    body: JSON.stringify({ all: true, is_enabled: 0 })
  });
  assert.equal(batchRes.status, 200);
  const batchData = await batchRes.json();
  assert.deepEqual(batchData, { success: true, affected: 2, is_enabled: 0 });
  assert.deepEqual(calls[calls.length - 1], {
    method: 'POST', url: '/api/admin/cards/batch-toggle',
    body: { all: true, is_enabled: 0 }
  });

  // Test single card toggle enabled
  const singleRes = await fetch(gateway + '/integrations/codexdaichong/api/admin/cards/12/toggle', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.test' },
    body: JSON.stringify({ is_enabled: 1 })
  });
  assert.equal(singleRes.status, 200);
  const singleData = await singleRes.json();
  assert.deepEqual(singleData, { success: true, is_enabled: 1, is_active: 1 });
  assert.deepEqual(calls[calls.length - 1], {
    method: 'PUT', url: '/api/admin/cards/12/toggle',
    body: { is_enabled: 1 }
  });
});

test('upstream pages retain the signed-in operations without their own login or external runtime assets', async () => {
  const assets = await loadCodexdaichongAssets();
  assert.equal(assets.has('/admin-login.html'), false);
  for (const path of ['/admin', '/admin.js', '/shell.js', '/redeem', '/workspace'])
    assert.doesNotMatch(String(assets.get(path).body), /gpt_api_|\/api\/(?:admin\/gpt-api|task-captcha)|captchaVerificationBtn/);
  assert.doesNotMatch(assets.get('/admin').body, /orbitcard_config_save/);
  assert.match(assets.get('/admin.js').body, /\/api\/admin\/orbitcard\/config/);
  for (const path of ['/redeem', '/subscription', '/admin']) {
    const page = assets.get(path);
    assert.match(page.csp, /frame-ancestors 'self'/);
    assert.doesNotMatch(page.body, /(?:src|href)="https:\/\/(?:unpkg|fonts\.)/);
    for (const [, script] of page.body.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      assert.doesNotThrow(() => new Script(script));
    }
  }
  assert.match(assets.get('/redeem').body, /\/integrations\/codexdaichong\/api\/run-process/);
  assert.match(assets.get('/redeem').body, /\/integrations\/codexdaichong\/api\/task-status\//);
  assert.doesNotMatch(assets.get('/redeem').body, /\/integrations\/codexdaichong\/socket/);
  assert.doesNotMatch(assets.get('/admin').body, /修改后台密码|绑定 Google Authenticator/);
  assert.match(assets.get('/admin').body, /Session 管理|CDK 管理/);
  const script = assets.get('/admin.js').body;
  assert.doesNotMatch(assets.get('/admin').body, /可在表格中删除单条任务记录/);
  assert.match(assets.get('/admin').body, /已转入人工确认的任务，可在「待人工确认」中核对/);
  assert.doesNotMatch(script, /data-delete-task|deleteAdminTaskLog/);
  assert.match(script, /data-copy-session=/);
  assert.match(script, /data-export-session=/);
  assert.match(script, /\/integrations\/codexdaichong\/api\/admin\/cards\/'\s*\+\s*cardId\s*\+\s*'\/toggle/);
  assert.match(script, /data-label="银行卡号">\$\{escapeHtml\(row.cardNumber/);
  assert.doesNotMatch(assets.get('/admin').body, /<th[^>]*>后四位<\/th>/);
  assert.match(script, /onclick="resolveActivationManualHold\(/);
  assert.doesNotMatch(script, /plus_admin_token|localStorage\./);
  assert.doesNotThrow(() => new Script(script));
});

test('gateway reports workspace activation owner on accepted /api/run-process without affecting recharge reply', async t => {
  const secret = randomBytes(48).toString('base64url');
  const seen = [];
  let failHook = false;
  const upstream = await listen(t, (req, res) => {
    if (req.method === 'POST' && req.url === '/api/run-process') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, jobKey: 'job-accepted-1', message: '任务已启动，正在为您开通中...' }));
    }
    res.writeHead(404).end();
  });
  const gateway = await listen(t, createCodexdaichongGateway({
    upstreamUrl: upstream, publicOrigin: 'https://example.test', secret,
    getUnifiedPrincipal: () => ({ id: 'admin-submitter', email: 'admin@example.test', admin: true }),
    onWorkspaceActivation(event) {
      seen.push(event);
      if (failHook) throw new Error('auxiliary submitter record unavailable');
    }
  }).handle);

  const first = await fetch(gateway + '/integrations/codexdaichong/api/run-process', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.test' },
    body: JSON.stringify({ cdk: 'CODE-1', session: 'tok' })
  });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { success: true, jobKey: 'job-accepted-1', stage: 'preparing' });
  failHook = true;
  const second = await fetch(gateway + '/integrations/codexdaichong/api/run-process', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.test' },
    body: JSON.stringify({ cdk: 'CODE-2', session: 'tok' })
  });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).jobKey, 'job-accepted-1');
  assert.equal(seen.length, 2);
  assert.equal(seen[0].jobKey, 'job-accepted-1');
  assert.equal(seen[0].actor.id, 'admin-submitter');
});
