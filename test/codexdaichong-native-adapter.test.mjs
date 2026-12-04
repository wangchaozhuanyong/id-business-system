import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import { signRechargeAssertion } from '../modules/recharge/assertion.mjs';
import {
  createNativeCardStop, createNativeRechargeAdapter, createNativeAdminTokenIssuer, readRedeemStock, startNativeRechargeAdapter
} from '../modules/recharge/codexdaichong/native-adapter.mjs';
import { createOrderRechargeClient } from '../server/order-recharge-client.mjs';
import { createLocalCodexdaichongGateway } from '../modules/recharge/codexdaichong/local-gateway.mjs';
import { nativeManagerAccess } from '../server/access-roles.mjs';
import { verifyNativeNetworkIsolation } from '../modules/recharge/codexdaichong/native-network.mjs';

const nativeAuth = createRequire(import.meta.url)('../.upstream/codexdaichong/admin-auth.js');
const customer = { id: 'synthetic-customer', email: 'customer@example.test', admin: false, sensitive: false };
const admin = { ...customer, admin: true };
const superUser = { ...admin, sensitive: true };
async function listen(t, handler) {
  const server = createServer(handler);
  const sockets = new Set();
  server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); return new Promise((resolve) => server.close(resolve)); });
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

test('兑换库存按套餐共享使用计数、准入和复用上限计算，读取异常不回报零库存', async () => {
  const policy = { version: 3, strict: true, reuseLimits: { plus: 3, pro100: 2, pro200: 1, pro500: 1 } };
  let includePolicy = true;
  const pool = { async execute({ sql }, params) {
    assert.deepEqual(params, ['id_recharge_card_plan_policy', 'id_recharge_card_plans:']);
    assert.match(sql, /card\.is_active = 1 AND card\.in_use = 0 AND card\.status = '正常'/);
    assert.match(sql, /card\.cooldown_until IS NULL OR card\.cooldown_until < NOW\(\)/);
    assert.doesNotMatch(sql, /FOR (?:UPDATE|SHARE)|card_number|card_cvc|card_holder/i);
    return [[
      ...(includePolicy ? [{ kind: 'policy', setting: JSON.stringify(policy) }] : []),
      { kind: 'pool', setting: 'plus,pro100', uses: 1, cards: 2 },
      { kind: 'pool', setting: 'plus', uses: 3, cards: 1 },
      { kind: 'pool', setting: null, uses: 0, cards: 1 },
      { kind: 'pool', setting: '', uses: 0, cards: 1 }
    ]];
  } };
  assert.deepEqual(await readRedeemStock(pool), [
    { plan: 'plus', availableCards: 2, remainingUses: 4 },
    { plan: 'pro100', availableCards: 2, remainingUses: 2 },
    { plan: 'pro200', availableCards: 0, remainingUses: 0 },
    { plan: 'pro500', availableCards: 0, remainingUses: 0 }
  ]);
  policy.strict = false;
  assert.deepEqual((await readRedeemStock(pool)).map(row => [row.availableCards, row.remainingUses]),
    [[3, 7], [3, 4], [1, 1], [1, 1]]);
  policy.reuseLimits = null;
  policy.strict = true;
  assert.deepEqual((await readRedeemStock(pool)).map(row => [row.availableCards, row.remainingUses]),
    [[3, null], [2, null], [0, 0], [0, 0]]);
  policy.reuseLimits = { plus: -1 };
  await assert.rejects(() => readRedeemStock(pool), /上限/);
  includePolicy = false;
  await assert.rejects(() => readRedeemStock(pool), /规则/);
});

test('兑换页管理员只能取得只读套餐库存摘要，读取不触发原执行器', async t => {
  const secret = randomBytes(48).toString('base64url');
  const path = '/api/workspace/stock';
  let reads = 0, unavailable = false;
  const plans = [{ plan: 'plus', availableCards: 2, remainingUses: 4 }];
  const adapter = createNativeRechargeAdapter({ nativeUrl: 'http://127.0.0.1:1', secret,
    getNativeAdminToken: () => assert.fail('库存查询不需要原服务凭据'),
    redeemStock: async () => {
      reads++;
      if (unavailable) throw new Error('fixture-private-database-details');
      return plans;
    } });
  const { url } = await listen(t, adapter.handle);
  const call = (actor, method = 'GET', target = path) => fetch(url + target, { method,
    headers: { 'x-id-recharge-assertion': signRechargeAssertion(secret, method, target, actor) } });
  assert.equal((await fetch(url + path)).status, 401);
  assert.equal((await call(customer)).status, 403);
  assert.equal((await call(admin, 'POST')).status, 405);
  assert.equal((await call(admin, 'GET', path + '?card=1')).status, 405);
  assert.equal(reads, 0);
  for (const actor of [admin, superUser]) {
    const result = await call(actor);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await result.json(), { success: true, plans });
  }
  let actor;
  const gateway = createLocalCodexdaichongGateway({ upstreamUrl: url, secret,
    publicOrigin: 'https://fixture.example.test', getActor: () => actor });
  const host = await listen(t, gateway.handle);
  const throughPage = () => fetch(host.url + '/integrations/codexdaichong' + path);
  assert.equal(nativeManagerAccess(null, path, 'GET'), false);
  assert.equal((await throughPage()).status, 401);
  actor = { ...customer, active: true, role: 'employee' };
  assert.equal(nativeManagerAccess(actor, path, 'GET'), false);
  assert.equal((await throughPage()).status, 401);
  for (const role of ['admin', 'super']) {
    actor = { ...customer, active: true, role };
    assert.equal(nativeManagerAccess(actor, path, 'GET'), true);
    assert.deepEqual(await (await throughPage()).json(), { success: true, plans });
  }
  unavailable = true;
  const failed = await call(admin);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { success: false, message: '套餐库存暂时无法读取' });
});

test('direct signed requests cannot delete billing history at the native adapter', async t => {
  const secret = randomBytes(48).toString('base64url'), forwarded = [];
  const engine = await listen(t, (req, res) => {
    forwarded.push([req.method, req.url]);
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: true }));
  });
  const adapter = createNativeRechargeAdapter({ nativeUrl: engine.url, secret,
    getNativeAdminToken: async () => randomBytes(32).toString('hex') });
  const { url } = await listen(t, adapter.handle);
  for (const actor of [superUser, admin, customer]) {
    for (const path of ['/api/admin/billing/7', '/api/admin/billing/failed', '/api/admin/billing/7/',
      '/api/admin/billing/7?audit=1', '/API/ADMIN/BILLING/7', '/api/admin/b%69lling/%37']) {
      const response = await fetch(url + path, { method: 'DELETE', headers: {
        'x-id-recharge-assertion': signRechargeAssertion(secret, 'DELETE', path, actor)
      } });
      assert.equal(response.status, 403); await response.arrayBuffer();
    }
  }
  assert.deepEqual(forwarded, []);
  for (const path of ['/api/admin/billing', '/api/admin/billing/export', '/api/admin/billing/summary/1111']) {
    const response = await fetch(url + path, { headers: {
      'x-id-recharge-assertion': signRechargeAssertion(secret, 'GET', path, admin)
    } });
    assert.equal(response.status, 200); await response.arrayBuffer();
  }
  assert.equal(forwarded.length, 3);
  assert(forwarded.every(([method]) => method === 'GET'));
});

test('managed stop leaves active work locked, preserves both kinds of card records, and can retry', async t => {
  const number = '4242424242424242', secret = randomBytes(32).toString('hex');
  const cards = { card_assets: { id: 7, canUse: 1, inUse: 1 }, orbitcard_card_usage: { id: 8, canUse: 1, inUse: 0 } };
  const events = [];
  const db = {
    async beginTransaction() { events.push('begin'); },
    async commit() { events.push('commit'); },
    async rollback() { assert.fail('Unexpected rollback'); },
    release() { events.push('release'); },
    async execute({ sql }, params) {
      assert.doesNotMatch(sql, /\bDELETE\s+FROM\b|locked_(?:at|by)|in_use\s*=(?=\s*1)/i);
      const table = sql.includes('orbitcard_card_usage') ? 'orbitcard_card_usage' : 'card_assets';
      assert.ok(params.includes(number));
      if (sql.startsWith('UPDATE')) {
        assert.match(sql, /AND in_use = 0/);
        if (!cards[table].inUse) cards[table].canUse = 0;
        return [{ affectedRows: cards[table].inUse ? 0 : 1 }];
      }
      assert.match(sql, /FOR UPDATE$/);
      return [[{ id: cards[table].id, canUse: cards[table].canUse }]];
    }
  };
  const adapter = createNativeRechargeAdapter({ nativeUrl: 'http://127.0.0.1:1', secret,
    getNativeAdminToken: async () => assert.fail('This operation stays in the adapter'),
    stopCardUse: createNativeCardStop({ getConnection: async () => db }) });
  const { url } = await listen(t, adapter.handle);
  const client = createOrderRechargeClient({ upstreamUrl: url, secret });
  const path = '/api/admin/cards/stop-use';
  const rejected = await fetch(url + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-id-recharge-assertion': signRechargeAssertion(secret, 'POST', path, superUser) },
    body: JSON.stringify({ refs: ['recharge:7'], number }) });
  assert.equal(rejected.status, 403);
  const service = { ...superUser, id: 'order-reconciliation' };
  const readback = await fetch(url + path, {
    headers: { 'x-id-recharge-assertion': signRechargeAssertion(secret, 'GET', path, service) }
  });
  assert.equal(readback.status, 405);
  assert.deepEqual(events, []);
  assert.deepEqual(await client.stopCardUse(['recharge:7'], number),
    { state: 'pending', refs: ['recharge:7', 'orbitcard:8'] });
  assert.equal(cards.card_assets.canUse, 1);
  assert.equal(cards.orbitcard_card_usage.canUse, 0);
  cards.card_assets.inUse = 0;
  assert.deepEqual(await client.stopCardUse(['recharge:7', 'orbitcard:8'], number),
    { state: 'stopped', refs: ['recharge:7', 'orbitcard:8'] });
  assert.equal(cards.card_assets.canUse, 0);
  assert.deepEqual(events, ['begin', 'commit', 'release', 'begin', 'commit', 'release']);
});

test('a card reference missing from the readback remains pending', async () => {
  const connection = {
    async beginTransaction() {},
    async execute({ sql }) { return sql.startsWith('UPDATE') ? [{ affectedRows: 0 }] : [[]]; },
    async commit() {},
    release() {}
  };
  const stop = createNativeCardStop({ getConnection: async () => connection });
  assert.deepEqual(await stop({ refs: ['recharge:7'], number: '4242424242424242' }), { state: 'pending', refs: [] });
});

test('the outer adapter uses native authentication without exposing its token or granting customers card access', async (t) => {
  const nativeSecret = randomBytes(32).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const requests = [];
  const raw = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    if (req.url.startsWith('/api/admin/')) {
      const token = req.headers.authorization?.slice(7);
      const verified = nativeAuth.verifySignedToken(token, { expectedSub: 'admin', secret: nativeSecret });
      assert.equal(verified.pv, 7);
      assert.equal(verified.email, customer.email);
      assert(verified.exp - verified.iat <= 15_000);
    } else assert.equal(req.headers.authorization, undefined);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'native-private=never-forward' });
    res.end(JSON.stringify({ success: true, accepted: true }));
  });
  const getNativeAdminToken = createNativeAdminTokenIssuer({
    issueSignedToken: nativeAuth.issueSignedToken, secret: nativeSecret, readPasswordVersion: async () => 7
  });
  const adapter = createNativeRechargeAdapter({ nativeUrl: raw.url, secret, getNativeAdminToken });
  const host = await listen(t, adapter.handle);
  const request = (path, actor = customer, body) => {
    const method = body ? 'POST' : 'GET';
    return fetch(host.url + path, { method, headers: {
      'x-id-recharge-assertion': signRechargeAssertion(secret, method, path, actor),
      ...(body ? { 'content-type': 'application/json' } : {})
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
  };
  assert.equal((await fetch(host.url + '/api/admin/cards')).status, 401);
  assert.equal((await request('/api/admin/cards')).status, 403);
  assert.equal((await request('/api/admin/cards', admin)).status, 403);
  assert.equal((await request('/API/ADMIN/CARDS/', admin)).status, 403);
  assert.equal((await request('/api/admin/sessions', admin)).status, 403);
  assert.equal((await request('/api/admin/recharge-routing', customer)).status, 403);
  assert.equal((await fetch(host.url + '/api/admin/recharge-routing', { method: 'PUT', headers: {
    'x-id-recharge-assertion': signRechargeAssertion(secret, 'PUT', '/api/admin/recharge-routing', admin)
  } })).status, 403);
  assert.equal((await request('/api/admin/login', superUser, {})).status, 404);
  assert.equal((await request('/api/admin/cards?token=forged', superUser)).status, 404);
  assert.equal((await request('/api/admin/cards%2Fother', superUser)).status, 404);
  for (const path of ['/api/admin/gpt-api', '/api/admin/gpt-api/test', '/api/admin/gpt-api/status', '/api/task-captcha/fixture']) {
    assert.equal((await request(path, superUser)).status, 404);
    assert.equal((await request(path, superUser, {})).status, 404);
  }
  assert.equal(requests.length, 0);
  const session = await request('/api/admin/session', admin);
  assert.equal((await session.json()).token, null);
  assert.equal(requests.length, 0);
  const cards = await request('/api/admin/cards', superUser);
  assert.equal(cards.status, 200);
  assert.equal(cards.headers.get('set-cookie'), null);
  assert.equal(JSON.stringify(await cards.json()).includes('native-private'), false);
  const body = { cdk: 'synthetic-code', session: 'synthetic-session' };
  assert.equal((await request('/api/run-process', customer, body)).status, 200);
  assert.deepEqual(JSON.parse(requests.at(-1).body), body);
  assert.equal(requests.at(-1).headers['x-id-recharge-assertion'], undefined);
  await request('/api/run-process', { ...customer, clientIp: '203.0.113.15' }, body);
  assert.equal(requests.at(-1).headers['x-real-ip'], '203.0.113.15');
  assert.equal((await request('/api/admin/screenshots?path=fixture.png')).status, 403);
  assert.equal((await request('/api/admin/video?path=fixture.webm')).status, 403);
  assert.equal((await request('/api/admin/screenshots?path=checkout_debug%2Ffixture.png', admin)).status, 200);
  assert.equal(requests.at(-1).path, '/api/admin/screenshots?path=checkout_debug%2Ffixture.png');
  assert.equal((await request('/api/admin/orbitcard/products', admin)).status, 200);
  assert.equal((await request('/api/admin/orbitcard/config', customer)).status, 403);
  assert.equal((await request('/api/admin/orbitcard/config', admin)).status, 200);
  for (const action of ['check', 'commit', 'receipt']) {
    const path = '/api/admin/cdks/returns/' + action;
    assert.equal((await request(path, superUser, { synthetic: true })).status, 403, '普通管理签名不能直接调用归还内部接口');
    assert.equal((await request(path, { ...superUser, id: 'order-reconciliation' }, { synthetic: true })).status, 200);
  }
});

test('network preflight rejects public, host-network, stopped, wrong-port and UDP-only native services', async () => {
  const base = { nativeUrl: 'http://127.0.0.1:31993', container: 'synthetic-native' };
  const safe = { containerId: 'a'.repeat(64), running: true, networkMode: 'private-native', ports: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '31993' }] } };
  await assert.rejects(startNativeRechargeAdapter({ nativeUrl: base.nativeUrl }, 31993), /不同端口/);
  assert.deepEqual(await verifyNativeNetworkIsolation({ ...base, inspect: async () => safe }), { isolated: true });
  for (const state of [
    { ...safe, running: false }, { ...safe, networkMode: 'host' }, { ...safe, networkMode: 'container:other' },
    { ...safe, ports: { '3000/tcp': [{ HostIp: '0.0.0.0', HostPort: '31993' }] } },
    { ...safe, ports: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '31994' }] } },
    { ...safe, ports: { '3000/udp': [{ HostIp: '127.0.0.1', HostPort: '31993' }] } }
  ]) await assert.rejects(verifyNativeNetworkIsolation({ ...base, inspect: async () => state }));
  await assert.rejects(verifyNativeNetworkIsolation({ ...base, inspect: async () => { throw new Error('private diagnostic'); } }),
    (error) => !error.message.includes('private diagnostic'));
});

test('adapter shutdown closes upgraded tunnels without changing or restarting the native service', async (t) => {
  const raw = await listen(t, (_req, res) => res.end());
  let nativeSocket;
  raw.server.on('upgrade', (req, socket) => {
    nativeSocket = socket;
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.once('end', () => socket.destroy());
    socket.resume();
  });
  // Reserve a random free test port; no original engine or database is started.
  const reserve = await listen(t, (_req, res) => res.end());
  const port = reserve.server.address().port;
  await new Promise((resolve) => reserve.server.close(resolve));
  const secret = randomBytes(32).toString('hex');
  const adapter = await startNativeRechargeAdapter({ nativeUrl: raw.url, secret, getNativeAdminToken: async () => '' }, port);
  t.after(() => adapter.close());
  const request = httpRequest({ hostname: '127.0.0.1', port, path: '/', headers: {
    connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
    'sec-websocket-key': randomBytes(16).toString('base64'),
    'x-id-recharge-assertion': signRechargeAssertion(secret, 'GET', '/', admin)
  } });
  request.end();
  const [, client] = await once(request, 'upgrade', { signal: AbortSignal.timeout(3000) });
  const closed = once(client, 'close', { signal: AbortSignal.timeout(3000) });
  const nativeClosed = once(nativeSocket, 'close', { signal: AbortSignal.timeout(3000) });
  await adapter.close();
  await closed;
  await nativeClosed;
  assert(nativeSocket.destroyed);
});
