import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createVendureGatewayServer } from '../local-server/vendure-gateway-local.mjs';
import { createVendureMailboxProvider } from '../server/apple-relay/vendure-provider.mjs';
import { consumeVendureMail } from '../modules/external-events/vendure-mail.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('local Vendure gateway forwards allowlisted POST routes, streams SSE, strips extra headers, and rejects others with 404', async (t) => {
  const seenAdmin = [];
  const seenShop = [];
  const adminServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.once('end', () => {
      seenAdmin.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { icloudPrimaryAccounts: [{ id: '1', email: 'primary@icloud.com', status: 'ACTIVE' }] } }));
    });
  });
  const shopServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.once('end', () => {
      seenShop.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (req.url === '/storefront-realtime/mail-events') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
        res.write('event: ready\ndata: {"version":1,"cursor":"42","reconcile":true}\n\n');
        setTimeout(() => {
          if (!res.destroyed) {
            res.write('event: mail\ndata: {"eventId":"11111111-1111-4111-8111-111111111111","cursor":"43"}\n\n');
          }
        }, 25);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { ok: true } }));
    });
  });

  const adminPort = await listen(adminServer);
  const shopPort = await listen(shopServer);
  const gateway = createVendureGatewayServer({
    adminUpstream: `http://127.0.0.1:${adminPort}`,
    shopUpstream: `http://127.0.0.1:${shopPort}`
  });
  const gwPort = await listen(gateway);
  t.after(async () => {
    gateway.close();
    adminServer.close();
    shopServer.close();
  });

  // 1. Disallowed methods & paths return 404 without touching upstream.
  for (const [method, path] of [['GET', '/admin-api'], ['GET', '/shop-api'], ['POST', '/unknown'], ['POST', '/admin-api?x=1']]) {
    const r = await fetch(`http://127.0.0.1:${gwPort}${path}`, { method });
    assert.equal(r.status, 404);
  }
  assert.equal(seenAdmin.length, 0);
  assert.equal(seenShop.length, 0);

  // 2. Admin API works through createVendureMailboxProvider and strips cookie/authorization headers.
  const provider = createVendureMailboxProvider({
    adminUrl: `http://127.0.0.1:${gwPort}/admin-api`,
    shopUrl: `http://127.0.0.1:${gwPort}/shop-api`,
    apiKey: 'synthetic-test-key'
  });
  const primaries = await provider.primaryAccounts();
  assert.equal(primaries.length, 1);
  assert.equal(primaries[0].email, 'primary@icloud.com');
  assert.equal(seenAdmin[0].headers['vendure-api-key'], 'synthetic-test-key');

  const rawCheck = await fetch(`http://127.0.0.1:${gwPort}/shop-api`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'secret=1', authorization: 'Bearer leaked' },
    body: JSON.stringify({ query: '{ ok }' })
  });
  assert.equal(rawCheck.status, 200);
  assert.equal(seenShop[0].headers.cookie, undefined);
  assert.equal(seenShop[0].headers.authorization, undefined);

  // 3. SSE mail-events stream works cleanly through consumeVendureMail.
  const controller = new AbortController();
  let changes = 0;
  let lastCursor = '';
  await assert.rejects(
    consumeVendureMail({
      shopUrl: `http://127.0.0.1:${gwPort}/shop-api`,
      queryCode: 'BUY-ABCD-1234',
      signal: controller.signal,
      onChange() {
        changes++;
        if (changes >= 2) controller.abort();
      },
      onCursor(cursor) { lastCursor = cursor; }
    }),
    /mail_event_stream_unavailable/
  );
  assert.equal(changes, 2);
  assert.equal(lastCursor, '43');
});
