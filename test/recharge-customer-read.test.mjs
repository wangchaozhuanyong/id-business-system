import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createCustomerRechargeRead, customerRechargeStatusPath } from '../server/recharge-customer-read.mjs';
import { rechargeCodeItemId } from '../server/recharge-code-returns.mjs';

const code = 'KC-ABCDEFGHJKLMNPQ';
const origin = 'https://id.example.test';

function fixture() {
  const row = { id: 'issued-1', status: 'issued', plan: 'pro100', codes: [code] };
  const data = { requests: [row] };
  const upstream = { plan: 'pro_5x', status: 'available', accountEmail: 'someone@example.test', session: 'ignored' };
  let calls = 0;
  const handle = createCustomerRechargeRead({
    readIssued: () => data, origin, readSource: request => request.source,
    transport: { verifyStorefrontCode: async (value, ip) => {
      assert.equal(value, code);
      assert.equal(ip, '192.0.2.14');
      calls++;
      return upstream;
    } }
  });
  async function check({
    method = 'POST', url = customerRechargeStatusPath, source = '192.0.2.14',
    headers = {}, body = { code }
  } = {}) {
    const request = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(request, { method, url, source,
      headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers } });
    const result = {};
    await handle(request, {
      writeHead(status, fields) { Object.assign(result, { status, headers: fields }); },
      end(body) { result.data = JSON.parse(body); }
    });
    return result;
  }
  return { check, data, row, upstream, calls: () => calls };
}

test('customer status uses the issued plan and exposes only the customer status enum', async () => {
  const f = fixture();
  const available = await f.check({ body: { code: code.toLowerCase() } });
  assert.equal(available.status, 200);
  assert.equal(available.headers['Cache-Control'], 'no-store');
  assert.deepEqual(available.data, { plan: 'pro100', status: 'available' });
  f.upstream.status = 'used';
  assert.deepEqual((await f.check()).data, { plan: 'pro100', status: 'used' });
  f.upstream.status = 'reserved';
  f.upstream.reason = 'manual_review_required';
  assert.deepEqual((await f.check()).data, { plan: 'pro100', status: 'review' });
  f.upstream.plan = 'plus';
  assert.equal((await f.check()).status, 503);
});

test('only issued ordinary codes that are outside return flow can reach the upstream', async () => {
  const f = fixture();
  f.row.status = 'pending';
  assert.equal((await f.check()).status, 404);
  f.row.status = 'issued';
  f.data.partnerReservedCodes = [code];
  assert.equal((await f.check()).status, 404);
  f.data.partnerReservedCodes = [];
  f.row.returns = [{ itemId: rechargeCodeItemId(f.row.id, code), state: 'pending' }];
  assert.equal((await f.check()).status, 404);
  f.row.returns[0].state = 'returned';
  assert.equal((await f.check()).status, 404);
  assert.equal(f.calls(), 0);
});

test('customer read denies cross-origin, ambiguous inputs, and excessive attempts', async () => {
  const f = fixture();
  assert.equal((await f.check({ method: 'GET' })).status, 405);
  assert.equal((await f.check({ source: null })).status, 403);
  assert.equal((await f.check({ headers: { origin: 'https://other.example.test' } })).status, 403);
  assert.equal((await f.check({ headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await f.check({ url: customerRechargeStatusPath + '?extra=1' })).status, 403);
  assert.equal((await f.check({ body: { code, session: 'unexpected' } })).status, 400);
  assert.equal((await f.check({ body: { code: 'x'.repeat(257) } })).status, 400);
  for (let i = 0; i < 22; i++) assert.equal((await f.check()).status, 200);
  assert.equal((await f.check()).status, 429);
  assert.equal(f.calls(), 22);
});
