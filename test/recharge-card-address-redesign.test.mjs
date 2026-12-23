import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCodexdaichongGateway } from '../modules/recharge/codexdaichong/gateway.mjs';
import { createNativeAddressReplenisher, createNativeRechargeAdapter } from '../modules/recharge/codexdaichong/native-adapter.mjs';

const prefix = '/integrations/codexdaichong';
const publicOrigin = 'https://fixture.example.test';
const superActor = { id: 'u-super', email: 'super@example.test', admin: true, sensitive: true };
const managerActor = { id: 'u-admin', email: 'admin@example.test', admin: true, sensitive: false };

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('POST /api/admin/cards/batch-delete enforces sensitive auth, preserves beforeCardDelete snapshots, and handles partial failure', async t => {
  const secret = randomBytes(48).toString('base64url');
  const deletedOnEngine = [];
  const engine = await listen(t, (req, res) => {
    const match = req.method === 'DELETE' && /^\/api\/admin\/cards\/(\d+)$/.exec(req.url);
    if (match) {
      const id = Number(match[1]);
      if (id === 999) {
        res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, error: '卡片不存在' }));
        return;
      }
      deletedOnEngine.push(id);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true }));
      return;
    }
    res.writeHead(404).end();
  });
  const adapter = await listen(t, createNativeRechargeAdapter({
    nativeUrl: engine,
    secret,
    getNativeAdminToken: () => 'fixture-token'
  }).handle);
  let actor = managerActor;
  const archived = [];
  const gateway = await listen(t, createCodexdaichongGateway({
    upstreamUrl: adapter,
    publicOrigin,
    secret,
    getUnifiedPrincipal: () => actor,
    beforeCardDelete(cardRef) {
      archived.push(cardRef);
      if (cardRef === 'recharge:2') throw new Error('archive failed');
    }
  }).handle);

  const post = (body) => fetch(gateway + prefix + '/api/admin/cards/batch-delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: publicOrigin, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body)
  });

  // Non-sensitive manager rejected
  assert.equal((await post({ ids: [1] })).status, 403);

  actor = superActor;
  assert.equal((await post({ ids: [] })).status, 400);

  const res = await post({ ids: [1, 2, 3, 999, 1] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.total, 4);
  assert.equal(data.deleted, 2);
  assert.equal(data.missing, 1);
  assert.equal(data.failed.length, 1);
  assert.equal(data.failed[0].id, 2);
  assert.deepEqual(archived, ['recharge:1', 'recharge:2', 'recharge:3', 'recharge:999']);
  assert.deepEqual(deletedOnEngine, [1, 3]);
});

test('POST /api/admin/addresses/batch-delete supports selected ids, bound scope, and unbound scope', async t => {
  const secret = randomBytes(48).toString('base64url');
  let addresses = [
    { id: 10, region: 'US', is_bound: 0 },
    { id: 11, region: 'US', is_bound: 1 },
    { id: 12, region: 'US', is_bound: 1 },
    { id: 13, region: 'US', is_bound: 0 }
  ];
  const engine = await listen(t, (req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/api/admin/addresses')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, addresses }));
      return;
    }
    if (req.method === 'DELETE' && req.url.startsWith('/api/admin/addresses/unbound')) {
      const before = addresses.length;
      addresses = addresses.filter(a => a.is_bound === 1);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, count: before - addresses.length }));
      return;
    }
    const del = req.method === 'DELETE' && /^\/api\/admin\/addresses\/(\d+)$/.exec(req.url);
    if (del) {
      const id = Number(del[1]);
      const idx = addresses.findIndex(a => a.id === id);
      if (idx < 0) {
        res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false }));
        return;
      }
      addresses.splice(idx, 1);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true }));
      return;
    }
    res.writeHead(404).end();
  });
  const adapter = await listen(t, createNativeRechargeAdapter({
    nativeUrl: engine,
    secret,
    getNativeAdminToken: () => 'fixture-token'
  }).handle);
  const gateway = await listen(t, createCodexdaichongGateway({
    upstreamUrl: adapter,
    publicOrigin,
    secret,
    getUnifiedPrincipal: () => managerActor
  }).handle);

  const post = (body) => fetch(gateway + prefix + '/api/admin/addresses/batch-delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: publicOrigin, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body)
  });

  // Delete all bound (used) addresses
  const boundRes = await post({ scope: 'bound', region: 'US' });
  assert.equal(boundRes.status, 200);
  const boundData = await boundRes.json();
  assert.equal(boundData.deleted, 2);
  assert.deepEqual(addresses.map(a => a.id), [10, 13]);

  // Delete specific selected id
  const selRes = await post({ ids: [10], region: 'US' });
  assert.equal(selRes.status, 200);
  assert.equal((await selRes.json()).deleted, 1);
  assert.deepEqual(addresses.map(a => a.id), [13]);

  // Delete remaining unbound
  const unboundRes = await post({ scope: 'unbound', region: 'US' });
  assert.equal(unboundRes.status, 200);
  assert.equal((await unboundRes.json()).deleted, 1);
  assert.equal(addresses.length, 0);
});

test('createNativeAddressReplenisher auto-replenishes below threshold and respects manual clear pause', async t => {
  let unusedCount = 4;
  let usedCount = 3;
  let savedConfig = null;
  let generatedCalls = 0;

  const engine = await listen(t, async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/admin/addresses/generate-random-us') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const { count } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      generatedCalls++;
      unusedCount += count;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, count }));
      return;
    }
    res.writeHead(404).end();
  });

  const pool = {
    async execute(query, params = []) {
      const sql = typeof query === 'string' ? query : query.sql;
      if (sql.includes('SELECT config_value FROM app_config')) {
        return [savedConfig ? [{ config_value: savedConfig }] : []];
      }
      if (sql.includes('INSERT INTO app_config')) {
        savedConfig = params[1];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('FROM tax_free_addresses')) {
        return [[{ unusedCount, usedCount, totalCount: unusedCount + usedCount }]];
      }
      throw new Error('Unexpected SQL: ' + sql);
    }
  };

  const replenisher = createNativeAddressReplenisher(pool, {
    nativeUrl: engine,
    getNativeAdminToken: async () => 'fixture-token'
  });

  // Below default minUnused (10) -> replenishes 20
  const r1 = await replenisher.checkAndReplenish();
  assert.equal(r1.replenished, true);
  assert.equal(r1.added, 20);
  assert.equal(r1.unusedCount, 24);
  assert.equal(generatedCalls, 1);

  // Sufficient now -> no-op
  const r2 = await replenisher.checkAndReplenish();
  assert.equal(r2.replenished, false);
  assert.equal(r2.reason, 'sufficient');
  assert.equal(generatedCalls, 1);

  // Manual clear sets pause window for background timer checks
  unusedCount = 0;
  replenisher.markManualClear();
  const r3 = await replenisher.checkAndReplenish({ respectClearPause: true });
  assert.equal(r3.replenished, false);
  assert.equal(r3.reason, 'paused_after_clear');
  assert.equal(generatedCalls, 1);

  // Force replenish bypasses clear pause and cooldown
  const r4 = await replenisher.checkAndReplenish({ force: true });
  assert.equal(r4.replenished, true);
  assert.equal(r4.added, 20);
  assert.equal(generatedCalls, 2);

  // Disable via config update
  const updated = await replenisher.updateConfig({ enabled: false, minUnused: 8, replenishCount: 15 });
  assert.equal(updated.enabled, false);
  assert.equal(updated.minUnused, 8);
  assert.equal(updated.replenishCount, 15);
  unusedCount = 2;
  const r5 = await replenisher.checkAndReplenish();
  assert.equal(r5.replenished, false);
  assert.equal(r5.reason, 'disabled');
  assert.equal(generatedCalls, 2);
});
