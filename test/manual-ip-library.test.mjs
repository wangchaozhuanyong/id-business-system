import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { createNativeRechargeAdapter } from '../modules/recharge/codexdaichong/native-adapter.mjs';
import { createNativeRechargeRouting, DEFAULT_PLAN_ROUTES } from '../modules/recharge/codexdaichong/native-routing.mjs';
import { createManualRoutingClient } from '../modules/recharge/codexdaichong/manual-routing-client.mjs';
import { createManualRouteTickets } from '../modules/recharge/codexdaichong/manual-routing-service.mjs';
import { createLocalBusinessStore, readJson } from '../server/local-business.mjs';
import {
  bitProxyPrefix,
  createManagedManualRoutes,
  createManualProxyExitProbe,
  normalizeManualBrowserProxy
} from '../server/manual-ip-library.mjs';
import { manualRechargeWindowId } from '../server/manual-browser-records.mjs';
import { createManualRechargeHandler, manualRechargePrefix } from '../server/manual-recharge-workspace.mjs';

const actorA = { id: 'operator-a', role: 'admin', active: true };
const actorB = { id: 'operator-b', role: 'admin', active: true };
const email = 'member@example.test';
const origin = 'http://127.0.0.1:4400';

function saveProxy(store, owner, input) {
  const { version } = store.loadBitBrowserProxies(owner);
  return store.saveBitBrowserProxy({ version, ...input }, owner);
}

function makeHarness(t, {
  store: customStore,
  pool = [],
  poolProbe,
  bitProbe,
  bitExtract,
  now,
  plans = DEFAULT_PLAN_ROUTES
} = {}) {
  const store = customStore || createLocalBusinessStore(':memory:');
  if (!customStore) t.after(() => store.close());

  let currentPlans = { ...plans };
  let policyVersion = 1;
  const selector = createNativeRechargeRouting({
    store: {
      async runQuery(sql, values) {
        if (sql.includes('FROM id_recharge_route_config'))
          return [{ version: policyVersion, plans_json: currentPlans, audit_json: [] }];
        if (sql.includes('JOIN app_config') || sql.includes('FROM id_recharge_proxy_checks')) return [];
        if (sql.includes('FROM proxy_assets p LEFT JOIN'))
          return sql.includes('WHERE p.id = ?') ? pool.filter(row => row.id === values[0]) : pool;
        throw new Error('Unexpected fixture query: ' + sql);
      }
    },
    substituteSession: raw => raw.replace('{session}', 'sticky-pool'),
    probe: poolProbe || (async () => ({ countryCode: 'PH', ip: '8.8.8.10', latencyMs: 120 }))
  });

  const secret = randomBytes(32).toString('hex');
  const adapter = createNativeRechargeAdapter({
    nativeUrl: 'http://127.0.0.1:1',
    secret,
    getNativeAdminToken: () => assert.fail('Manual recharge must not use automatic admin token'),
    manualRoutes: createManualRouteTickets(selector)
  });

  const adapterServer = createHttpServer(adapter.handle);
  const ready = once(adapterServer, 'listening');
  adapterServer.listen(0, '127.0.0.1');

  const launches = [];
  let active = null;

  return ready.then(() => {
    t.after(() => new Promise(resolve => { adapterServer.close(resolve); adapterServer.closeAllConnections(); }));
    const upstreamRoutes = createManualRoutingClient({
      upstreamUrl: 'http://127.0.0.1:' + adapterServer.address().port,
      secret
    });
    const routes = createManagedManualRoutes({
      upstreamRoutes,
      store,
      probe: bitProbe || (async () => ({ ip: '8.8.8.55', countryCode: 'PH', latencyMs: 45, source: 'Cloudflare trace' })),
      extract: bitExtract || (async () => ({ link: 'socks5://ext-user:ext-pass@proxy.invalid:1080', mode: 'static', protocol: 'socks5' })),
      ...(now ? { now } : {})
    });
    const remote = {
      rechargeReady: async () => true,
      async prepareRecharge(_req, spec) {
        launches.push(spec);
        const id = manualRechargeWindowId(actorA.id, spec.email);
        active = { runId: spec.runId, id, viewerUrl: '/manual-workspaces/' + id + '/?run=' + spec.runId };
        return { ...active, country: spec.expectedCountry, exitIp: spec.expectedIp };
      },
      rechargeOccupancy: async () => active,
      async releaseRecharge() { active = null; },
      async releaseLegacyRecharge() {}
    };
    const handle = createManualRechargeHandler({ routes, remote, store, publicOrigin: origin, readJson });

    async function call(pathAndQuery, method, body, owner = actorA) {
      const action = pathAndQuery.split('?', 1)[0];
      const url = manualRechargePrefix + pathAndQuery;
      const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
        url,
        method,
        headers: { 'content-type': 'application/json', origin }
      });
      const result = {};
      await handle(req, { writeHead(status) { result.status = status; }, end(text) { result.data = JSON.parse(text); } }, owner, action);
      return result;
    }

    return {
      store,
      routes,
      launches,
      call,
      setPlans(next) { currentPlans = { ...next }; policyVersion++; },
      clearActive() { active = null; }
    };
  });
}

test('IP library entries filter strictly by assigned plan country and operator boundary', async t => {
  const h = await makeHarness(t, {
    pool: [{
      id: 16,
      is_active: 1,
      label_country_code: 'PH',
      proxy_url: 'socks5://pool-{session}:secret@pool.invalid:1080'
    }]
  });

  const phA = saveProxy(h.store, actorA, {
    name: '菲律宾节点1', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'socks5', link: 'socks5://u1:p1@8.8.8.11:1080'
  }).savedId;
  saveProxy(h.store, actorA, {
    name: '埃及节点1', countryCode: 'EG', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u2:p2@8.8.8.12:8080'
  });
  saveProxy(h.store, actorA, {
    name: '未标国家节点', countryCode: '', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u3:p3@8.8.8.13:8080'
  });
  saveProxy(h.store, actorB, {
    name: '他人菲律宾节点', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u4:p4@8.8.8.14:8080'
  });

  const plusRes = await h.call('routes?plan=plus', 'GET', null, actorA);
  assert.equal(plusRes.status, 200);
  assert.deepEqual(plusRes.data.choices.map(c => c.id), ['16', bitProxyPrefix + phA]);
  assert.equal(plusRes.data.choices[1].name, 'IP库 · 菲律宾节点1（8.8.8.11:1080）');
  assert.equal(plusRes.data.choices[1].countryCode, 'PH');
  assert.equal(plusRes.data.choices[1].protocol, 'socks5');
  assert.doesNotMatch(JSON.stringify(plusRes.data), /u1|p1|u2|p2|u3|p3|u4|p4|他人菲律宾/);

  const pro100Res = await h.call('routes?plan=pro100', 'GET', null, actorA);
  assert.equal(pro100Res.status, 200);
  assert.equal(pro100Res.data.choices.length, 1);
  assert.match(pro100Res.data.choices[0].name, /埃及节点1/);
  assert.equal(pro100Res.data.choices[0].countryCode, 'EG');
});

test('manual IP library probe, session placeholder, dynamic extraction, reference IP and validation work end-to-end', async t => {
  const probedUrls = [];
  const h = await makeHarness(t, {
    bitProbe: async proxyUrl => {
      probedUrls.push(proxyUrl);
      if (proxyUrl.includes('8.8.8.22')) return { ip: '1.1.1.22', countryCode: 'SG', latencyMs: 25 };
      return { ip: '1.1.1.77', countryCode: 'PH', latencyMs: 38 };
    },
    bitExtract: async () => ({ link: 'http://dyn-u:dyn-p@8.8.8.33:9090', mode: 'static', protocol: 'http' })
  });

  const phSessionId = saveProxy(h.store, actorA, {
    name: 'PH动态模板', countryCode: 'PH', kind: 'dynamic_residential',
    mode: 'static', protocol: 'socks5', link: 'socks5://user-{session}:pass1@8.8.8.21:1080'
  }).savedId;
  const phWrongExitId = saveProxy(h.store, actorA, {
    name: 'PH标错节点', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u2:p2@8.8.8.22:8080'
  }).savedId;
  const phDynamicApiId = saveProxy(h.store, actorA, {
    name: 'PH提取接口', countryCode: 'PH', kind: 'mobile',
    mode: 'dynamic', protocol: 'http', link: 'https://extract.example.test/get?token=abc'
  }).savedId;

  // Mismatched actual exit country is rejected
  const mismatch = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + phWrongExitId });
  assert.equal(mismatch.status, 422);
  assert.match(mismatch.data.error, /SG/);

  // Session placeholder in IP library item is substituted once and reused on launch
  const probed = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + phSessionId });
  assert.equal(probed.status, 200);
  assert.equal(probed.data.countryCode, 'PH');
  assert.equal(probed.data.ip, '1.1.1.77');
  assert.match(probed.data.ticket, /^bit-/);
  assert.match(probedUrls.at(-1), /^socks5h:\/\/user-\d{8}:pass1@8\.8\.8\.21:1080$/);

  // Subsequent routes query shows cached reference IP
  const routesAfterProbe = await h.call('routes?plan=plus', 'GET');
  assert.equal(routesAfterProbe.data.choices.find(c => c.id === bitProxyPrefix + phSessionId)?.referenceIp, '1.1.1.77');

  const launched = await h.call('launch', 'POST', { email, plan: 'plus', ticket: probed.data.ticket });
  assert.equal(launched.status, 200);
  assert.equal(h.launches[0].proxyUrl, probedUrls.at(-1));
  assert.equal(h.launches[0].expectedIp, '1.1.1.77');

  // Replaying same ticket fails
  const replay = await h.call('launch', 'POST', { email, plan: 'plus', ticket: probed.data.ticket });
  assert.equal(replay.status, 409);

  // Validate routeBinding succeeds while unchanged, and fails when config or plan changes
  const id = manualRechargeWindowId(actorA.id, email);
  const binding = h.store.manualBrowserRouteBinding(id, launched.data.runId, actorA);
  assert.equal(binding.source, 'bit');
  assert.deepEqual(await h.routes.validate(actorA, { routeBinding: binding }), { ok: true });

  h.clearActive();
  // Dynamic API extraction item probes and launches using extracted URL
  const dynProbe = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + phDynamicApiId });
  assert.equal(dynProbe.status, 200);
  const dynLaunch = await h.call('launch', 'POST', { email, plan: 'plus', ticket: dynProbe.data.ticket });
  assert.equal(dynLaunch.status, 200);
  assert.equal(h.launches.at(-1).proxyUrl, 'http://dyn-u:dyn-p@8.8.8.33:9090');

  // Modifying the saved proxy invalidates existing window binding
  const dynBinding = h.store.manualBrowserRouteBinding(id, dynLaunch.data.runId, actorA);
  saveProxy(h.store, actorA, {
    id: phDynamicApiId, name: 'PH提取接口', countryCode: 'EG', kind: 'mobile',
    mode: 'dynamic', protocol: 'http', link: 'https://extract.example.test/get?token=abc'
  });
  await assert.rejects(h.routes.validate(actorA, { routeBinding: dynBinding }), { status: 409 });

  // Changing plan country invalidates existing window binding
  h.setPlans({ ...DEFAULT_PLAN_ROUTES, plus: 'EG' });
  await assert.rejects(h.routes.validate(actorA, { routeBinding: binding }), { status: 409 });
});

test('auto speed probe compares both proxy pool and IP library and enforces single latest ticket', async t => {
  let poolLatency = 120;
  let bitLatency = 40;
  const h = await makeHarness(t, {
    pool: [{
      id: 16,
      is_active: 1,
      label_country_code: 'PH',
      proxy_url: 'socks5://pool-{session}:secret@8.8.8.16:1080'
    }],
    poolProbe: async () => ({ countryCode: 'PH', ip: '1.1.1.16', latencyMs: poolLatency }),
    bitProbe: async () => ({ countryCode: 'PH', ip: '1.1.1.99', latencyMs: bitLatency })
  });

  saveProxy(h.store, actorA, {
    name: '最快PH库IP', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'socks5', link: 'socks5://u:p@8.8.8.99:1080'
  });

  // IP library faster (40ms < 120ms) -> auto selects IP library
  const bitWins = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: 'auto' });
  assert.equal(bitWins.status, 200);
  assert.equal(bitWins.data.ip, '1.1.1.99');
  assert.match(bitWins.data.name, /最快PH库IP/);

  // Subsequent pool probe invalidates earlier IP library ticket
  poolLatency = 15;
  const poolWins = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: 'auto' });
  assert.equal(poolWins.status, 200);
  assert.equal(poolWins.data.ip, '1.1.1.16');
  assert.equal((await h.call('launch', 'POST', { email, plan: 'plus', ticket: bitWins.data.ticket })).status, 409);

  // Subsequent IP library probe invalidates earlier pool ticket
  bitLatency = 5;
  const bitWinsAgain = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: 'auto' });
  assert.equal(bitWinsAgain.status, 200);
  assert.equal((await h.call('launch', 'POST', { email, plan: 'plus', ticket: poolWins.data.ticket })).status, 409);
  assert.equal((await h.call('launch', 'POST', { email, plan: 'plus', ticket: bitWinsAgain.data.ticket })).status, 200);
});

test('auto speed probe succeeds when proxy pool is empty and only IP library has PH entries', async t => {
  const h = await makeHarness(t, {
    pool: [],
    bitProbe: async () => ({ countryCode: 'PH', ip: '1.1.1.70', latencyMs: 52 })
  });

  saveProxy(h.store, actorA, {
    name: '唯一PH库IP', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u:p@8.8.8.70:8080'
  });

  const probed = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: 'auto' });
  assert.equal(probed.status, 200);
  assert.equal(probed.data.ip, '1.1.1.70');
  const launched = await h.call('launch', 'POST', { email, plan: 'plus', ticket: probed.data.ticket });
  assert.equal(launched.status, 200);
});

test('pure-Node exit probe handles HTTP CONNECT chunked trace, SOCKS5 auth, and rejects private gateways', async t => {
  // 1. Mock HTTP CONNECT proxy with Basic auth + chunked HTTP response
  const httpProxy = createNetServer(socket => {
    let buffer = Buffer.alloc(0);
    let tunneled = false;
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!tunneled) {
        const idx = buffer.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const header = buffer.subarray(0, idx).toString('latin1');
        buffer = buffer.subarray(idx + 4);
        assert.match(header, /^CONNECT www\.cloudflare\.com:443 HTTP\/1\.1/);
        const expectedAuth = Buffer.from('user1:pass1').toString('base64');
        assert.match(header, new RegExp(`Proxy-Authorization: Basic ${expectedAuth}`, 'i'));
        tunneled = true;
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      }
      if (tunneled && buffer.includes('\r\n\r\n')) {
        const body = 'fl=1\nip=1.1.1.88\nloc=PH\n';
        const hexLen = Buffer.byteLength(body).toString(16);
        socket.write(
          'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n' +
          `${hexLen}\r\n${body}\r\n0\r\n\r\n`
        );
      }
    });
  });
  httpProxy.listen(0, '127.0.0.1');
  await once(httpProxy, 'listening');
  t.after(() => httpProxy.close());

  const probeHttp = createManualProxyExitProbe({
    resolve: async () => [{ address: '8.8.8.10', family: 4 }],
    connectTcp: opts => netConnect({ ...opts, host: '127.0.0.1' }),
    connectTls: ({ socket }) => {
      queueMicrotask(() => socket.emit('secureConnect'));
      return socket;
    }
  });
  const httpResult = await probeHttp(`http://user1:pass1@proxy.example.test:${httpProxy.address().port}`);
  assert.equal(httpResult.ip, '1.1.1.88');
  assert.equal(httpResult.countryCode, 'PH');

  // 2. Mock SOCKS5 proxy requiring username/password auth (0x02) + ATYP 0x03 domain connect
  const socksProxy = createNetServer(socket => {
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting' && buffer.length >= 3) {
        assert.deepEqual([...buffer.subarray(0, 3)], [0x05, 0x01, 0x02]);
        buffer = buffer.subarray(3);
        stage = 'auth';
        socket.write(Buffer.from([0x05, 0x02]));
      }
      if (stage === 'auth' && buffer.length >= 2) {
        const uLen = buffer[1];
        if (buffer.length >= 3 + uLen) {
          const pLen = buffer[2 + uLen];
          if (buffer.length >= 3 + uLen + pLen) {
            assert.equal(buffer.subarray(2, 2 + uLen).toString('utf8'), 'suser');
            assert.equal(buffer.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8'), 'spass');
            buffer = buffer.subarray(3 + uLen + pLen);
            stage = 'connect';
            socket.write(Buffer.from([0x01, 0x00]));
          }
        }
      }
      if (stage === 'connect' && buffer.length >= 5) {
        const hostLen = buffer[4];
        if (buffer.length >= 5 + hostLen + 2) {
          assert.equal(buffer.subarray(5, 5 + hostLen).toString('ascii'), 'www.cloudflare.com');
          buffer = buffer.subarray(5 + hostLen + 2);
          stage = 'http';
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 1, 1, 1, 1, 0x01, 0xbb]));
        }
      }
      if (stage === 'http' && buffer.includes('\r\n\r\n')) {
        const body = 'ip=1.1.1.91\nloc=EG\n';
        socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      }
    });
  });
  socksProxy.listen(0, '127.0.0.1');
  await once(socksProxy, 'listening');
  t.after(() => socksProxy.close());

  const socksResult = await probeHttp(`socks5h://suser:spass@proxy.example.test:${socksProxy.address().port}`);
  assert.equal(socksResult.ip, '1.1.1.91');
  assert.equal(socksResult.countryCode, 'EG');

  // 3. Rejects private DNS answers and private IP literals without leaking credentials
  const probePrivateDns = createManualProxyExitProbe({
    resolve: async () => [{ address: '8.8.8.10', family: 4 }, { address: '127.0.0.1', family: 4 }],
    connectTcp: () => assert.fail('must not connect to mixed private DNS')
  });
  await assert.rejects(
    probePrivateDns('socks5h://secret-user:secret-pass@proxy.example.test:1080'),
    error => /出口国家检测失败/.test(error.message) && !error.message.includes('secret-pass')
  );
  assert.equal(normalizeManualBrowserProxy('http://127.0.0.1:8080'), null);
  assert.equal(normalizeManualBrowserProxy('socks5://user:pass@localhost:1080'), null);
});

test('concurrent probe race rejects late completion and rejects invalid/cross-operator bindings', async t => {
  let releaseSlow;
  const h = await makeHarness(t, {
    bitProbe: async proxyUrl => {
      if (proxyUrl.includes('8.8.8.41')) {
        await new Promise(resolve => { releaseSlow = resolve; });
        return { ip: '1.1.1.41', countryCode: 'PH', latencyMs: 50 };
      }
      return { ip: '1.1.1.42', countryCode: 'PH', latencyMs: 30 };
    }
  });

  const slowId = saveProxy(h.store, actorA, {
    name: '慢节点', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u:p@8.8.8.41:8080'
  }).savedId;
  const fastId = saveProxy(h.store, actorA, {
    name: '快节点', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u:p@8.8.8.42:8080'
  }).savedId;
  const otherId = saveProxy(h.store, actorB, {
    name: '他人节点', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u:p@8.8.8.43:8080'
  }).savedId;

  const slowPromise = h.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + slowId });
  await new Promise(resolve => setTimeout(resolve, 15));
  const fastResult = await h.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + fastId });
  assert.equal(fastResult.status, 200);
  releaseSlow();
  const slowResult = await slowPromise;
  assert.equal(slowResult.status, 409);

  // Fast ticket remains valid and launches cleanly
  const launched = await h.call('launch', 'POST', { email, plan: 'plus', ticket: fastResult.data.ticket });
  assert.equal(launched.status, 200);

  // Invalid proxyId and cross-operator access fail closed
  assert.equal((await h.call('probe', 'POST', { email, plan: 'plus', proxyId: 'bit:bad-id' })).status, 400);
  assert.equal((await h.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + otherId }, actorA)).status, 409);
  await assert.rejects(h.routes.validate(actorA, { routeBinding: { source: 'bit', planType: 'plus', proxyId: 'bad' } }), { status: 400 });
});

test('frontend workspace preserves selected IP library option across bitbrowser-proxies SSE updates and protects active tickets', async () => {
  const source = await readFile(new URL('../frontend/manual-recharge-workspace.js', import.meta.url), 'utf8');
  class FakeOption {
    constructor(text, value) { this.text = text; this.value = value; }
  }
  class FakeElement {
    constructor(id = '') {
      this.id = id;
      this.value = '';
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.readOnly = false;
      this.options = [];
      this.dataset = {};
      this.attrs = {};
      this.listeners = new Map();
      this.classList = { toggle() {}, contains: () => false };
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    setAttribute(k, v) { this.attrs[k] = v; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    replaceChildren(...nodes) {
      this.options = nodes;
      if (nodes.length && !nodes.some(n => n.value === this.value)) this.value = nodes[0].value;
    }
    add(node) { this.options.push(node); }
    querySelector(sel) {
      if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
      return new FakeElement();
    }
    querySelectorAll() { return []; }
    scrollIntoView() {}
  }
  const elements = new Map();
  const makeEl = id => { const el = new FakeElement(id); elements.set(id, el); return el; };
  for (const id of [
    'mr-json', 'mr-paste', 'mr-clear', 'mr-email', 'mr-subscription', 'mr-copy', 'mr-auth-message',
    'mr-plan', 'mr-country', 'mr-proxy', 'mr-route-error', 'mr-reload-routes',
    'mr-notes', 'mr-occupancy', 'mr-occupied-text', 'mr-legacy-help',
    'mr-resume', 'mr-release', 'mr-legacy-release', 'mr-reload-slot', 'mr-result',
    'mr-probe', 'mr-launch', 'mr-window-tab', 'mr-window-help', 'bit-address-heading',
    'mr-address-help', 'mr-search-toggle', 'mr-window-search', 'mr-address-search-form',
    'mr-address-search', 'mr-search-close', 'mr-refresh', 'mr-window-panel',
    'mr-list-message', 'mr-open-message', 'mr-pagination', 'mr-address-panel', 'mr-jump'
  ]) makeEl(id);
  const root = new FakeElement('root');
  root.isConnected = true;

  let routeStep = 0;
  const routePayloads = [
    { plans: { plus: 'PH' }, countries: { PH: '菲律宾' }, choices: [{ id: '16', name: '线路 #16', protocol: 'socks5', countryCode: 'PH' }] },
    {
      plans: { plus: 'PH' }, countries: { PH: '菲律宾' },
      choices: [
        { id: '16', name: '线路 #16', protocol: 'socks5', countryCode: 'PH' },
        { id: 'bit:11111111-1111-4111-8111-111111111111', name: 'IP库 · PH节点（8.8.8.8:1080）', protocol: 'socks5', countryCode: 'PH' }
      ]
    },
    {
      plans: { plus: 'PH' }, countries: { PH: '菲律宾' },
      choices: [
        { id: '16', name: '线路 #16', protocol: 'socks5', countryCode: 'PH' },
        { id: 'bit:11111111-1111-4111-8111-111111111111', name: 'IP库 · PH节点（8.8.8.8:1080）', protocol: 'socks5', countryCode: 'PH', referenceIp: '1.1.1.1' },
        { id: 'bit:22222222-2222-4222-8222-222222222222', name: 'IP库 · PH节点2（8.8.4.4:1080）', protocol: 'http', countryCode: 'PH' }
      ]
    }
  ];

  const modules = [];
  const context = {
    Option: FakeOption,
    AbortController,
    AbortSignal,
    TextEncoder,
    URLSearchParams,
    document: { hidden: false, addEventListener() {}, getElementById: id => elements.get(id) || null },
    window: {
      IDDesignModules: modules,
      IDPagination: { defaultPageSize: 20, render: () => '' },
      IDSearchInput: { value: () => '', restore() {}, suspend() {} },
      IDDesignAPI: {
        esc: s => String(s),
        button: () => '',
        titleInfo: () => '',
        icon: () => '',
        state: { route: 'recharge/start', actor: { id: 'operator' }, drafts: new Map() },
        modules: { bitbrowserAddresses: { formatOpenedAt: () => '', addressSearchDraft: '', mount() {}, refreshAddress() {} } }
      },
      addEventListener() {},
      location: { assign() {} }
    },
    fetch: async url => {
      if (url.includes('/routes?plan=plus')) {
        const data = routePayloads[Math.min(routeStep++, routePayloads.length - 1)];
        return { ok: true, status: 200, json: async () => data };
      }
      if (url.includes('/probe')) {
        return { ok: true, status: 200, json: async () => ({ ticket: 'bit-abc', ip: '1.1.1.1', countryCode: 'PH', latencyMs: 30, name: 'IP库 · PH节点', protocol: 'socks5' }) };
      }
      if (url.includes('/occupancy')) return { ok: true, status: 200, json: async () => ({ active: null }) };
      if (url.includes('/windows')) return { ok: true, status: 200, json: async () => ({ items: [], total: 0, page: 1, pageSize: 20 }) };
      return { ok: true, status: 200, json: async () => ({}) };
    },
    setTimeout,
    clearTimeout
  };
  context.window.window = context.window;
  vm.runInNewContext(source, context);

  context.window.IDDesignAPI.modules.manualRecharge.mount(root);
  await new Promise(resolve => setTimeout(resolve, 10));

  // Select Plus plan -> loads initial route list
  elements.get('mr-plan').value = 'plus';
  for (const fn of elements.get('mr-plan').listeners.get('change') || []) fn();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(elements.get('mr-proxy').options.map(o => o.value), ['auto', '16']);

  // SSE bitbrowser-proxies update arrives -> refreshes list with new IP library entry
  const mod = modules.find(m => m.id === 'manual-recharge-windows');
  assert.equal(await mod.onDataChanges(['bitbrowser-proxies']), true);
  assert.deepEqual(elements.get('mr-proxy').options.map(o => o.value), [
    'auto', '16', 'bit:11111111-1111-4111-8111-111111111111'
  ]);

  // User selects the IP library entry and receives another SSE update -> preserves selection
  elements.get('mr-proxy').value = 'bit:11111111-1111-4111-8111-111111111111';
  for (const fn of elements.get('mr-proxy').listeners.get('change') || []) fn();
  assert.equal(await mod.onDataChanges(['bitbrowser-proxies']), true);
  assert.equal(elements.get('mr-proxy').value, 'bit:11111111-1111-4111-8111-111111111111');
  assert.equal(elements.get('mr-proxy').options.length, 4);

  // Probe acquires active ticket -> subsequent SSE update does not wipe active ticket
  elements.get('mr-json').value = JSON.stringify({ user: { email: 'a@b.test' } });
  for (const fn of elements.get('mr-json').listeners.get('input') || []) fn();
  for (const fn of elements.get('mr-probe').listeners.get('click') || []) fn();
  await new Promise(resolve => setTimeout(resolve, 10));
  const beforeCount = routeStep;
  assert.equal(await mod.onDataChanges(['bitbrowser-proxies']), true);
  assert.equal(routeStep, beforeCount);
  context.window.IDDesignAPI.modules.manualRecharge.unmount();
});

test('shared extract+probe timeout budget, lowercase countryCode with corrupt SQLite legacy row, and HTTP CONNECT trailing bytes', async t => {
  // (a) Dynamic extraction and exit probe share a single timeout budget
  let clock = 1_000_000;
  let delayMs = 0;
  const recordedTimeouts = [];
  let probeSeq = 0;
  const budgetHarness = await makeHarness(t, {
    now: () => clock,
    bitExtract: async ({ signal }) => {
      assert.equal(signal instanceof AbortSignal, true);
      assert.equal(signal.aborted, false);
      clock += delayMs;
      return { link: 'socks5://dyn-u:dyn-p@8.8.8.34:1080', mode: 'static', protocol: 'socks5' };
    },
    bitProbe: async (_address, timeoutMs) => {
      recordedTimeouts.push(timeoutMs);
      probeSeq += 1;
      return { ip: `1.1.1.${40 + probeSeq}`, countryCode: 'PH', latencyMs: 25 };
    }
  });
  const dynBudgetId = saveProxy(budgetHarness.store, actorA, {
    name: '共享预算提取IP', countryCode: 'PH', kind: 'static_residential',
    mode: 'dynamic', protocol: 'socks5', link: 'https://extract.example.test/budget?token=1'
  }).savedId;

  const baseProbe = await budgetHarness.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + dynBudgetId });
  assert.equal(baseProbe.status, 200);
  const fullBudget = recordedTimeouts[0];
  assert.ok(fullBudget > 1000);

  delayMs = 450;
  const delayedProbe = await budgetHarness.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + dynBudgetId });
  assert.equal(delayedProbe.status, 200);
  assert.equal(recordedTimeouts[1], fullBudget - 450);

  delayMs = fullBudget + 100;
  const exhaustedProbe = await budgetHarness.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + dynBudgetId });
  assert.equal(exhaustedProbe.status, 200);
  assert.equal(recordedTimeouts[2], 1);

  // (b) Lowercase/whitespace countryCode normalizes cleanly while corrupt legacy links in SQLite do not break valid entries
  const dir = mkdtempSync(join(tmpdir(), 'manual-ip-legacy-'));
  let seedStore;
  let legacyStore;
  t.after(() => {
    try { seedStore?.close(); } catch {}
    try { legacyStore?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'business.db');
  seedStore = createLocalBusinessStore(dbPath);
  saveProxy(seedStore, actorA, {
    name: '初始记录', countryCode: 'PH', kind: 'static_residential',
    mode: 'static', protocol: 'http', link: 'http://u:p@8.8.8.70:8080'
  });
  seedStore.close();
  seedStore = null;

  const domain = `bitbrowser-proxies:${actorA.id}`;
  const version = 2;
  const validLowerId = randomUUID();
  const corruptId = randomUUID();
  const legacyItems = [
    {
      id: validLowerId,
      name: '小写PH合法节点',
      countryCode: ' ph ',
      kind: 'static_residential',
      mode: 'static',
      protocol: 'http',
      link: 'http://u:p@8.8.8.71:8080',
      updatedAt: '2026-11-29T00:00:00.000Z'
    },
    {
      id: corruptId,
      name: '历史损坏链接',
      countryCode: 'ph',
      kind: 'static_residential',
      mode: 'static',
      protocol: 'http',
      link: '::corrupt-not-a-url::',
      updatedAt: '2026-11-29T00:00:00.000Z'
    }
  ];
  const key = readFileSync(`${dbPath}.key`);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(`${domain}:${version}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacyItems), 'utf8'), cipher.final()]);
  const rawDb = new DatabaseSync(dbPath);
  rawDb.prepare('INSERT OR REPLACE INTO business_document (domain, version, payload) VALUES (?, ?, ?)')
    .run(domain, version, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]));
  rawDb.close();

  legacyStore = createLocalBusinessStore(dbPath);
  const loaded = legacyStore.loadBitBrowserProxiesWithLinks(actorA);
  assert.equal(loaded.items.length, 2);
  assert.equal(loaded.items[0].endpoint, '8.8.8.71:8080');
  assert.equal(loaded.items[1].endpoint, '');

  const legacyHarness = await makeHarness(t, {
    store: legacyStore,
    bitProbe: async () => ({ ip: '1.1.1.71', countryCode: 'PH', latencyMs: 31 })
  });
  const listed = await legacyHarness.call('routes?plan=plus', 'GET');
  assert.equal(listed.status, 200);
  const choiceIds = listed.data.choices.map(c => c.id);
  assert.ok(choiceIds.includes(bitProxyPrefix + validLowerId));
  assert.ok(!choiceIds.includes(bitProxyPrefix + corruptId));

  const probedLegacy = await legacyHarness.call('probe', 'POST', { email, plan: 'plus', proxyId: bitProxyPrefix + validLowerId });
  assert.equal(probedLegacy.status, 200);
  const launchedLegacy = await legacyHarness.call('launch', 'POST', { email, plan: 'plus', ticket: probedLegacy.data.ticket });
  assert.equal(launchedLegacy.status, 200);
  const winId = manualRechargeWindowId(actorA.id, email);
  const binding = legacyStore.manualBrowserRouteBinding(winId, launchedLegacy.data.runId, actorA);
  assert.deepEqual(await legacyHarness.routes.validate(actorA, { routeBinding: binding }), { ok: true });

  // (c) HTTP CONNECT preserves trailing bytes arriving in the same chunk as 200 Connection Established via socket.unshift()
  const httpTailProxy = createNetServer(socket => {
    let buffer = Buffer.alloc(0);
    let tunneled = false;
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!tunneled) {
        const idx = buffer.indexOf('\r\n\r\n');
        if (idx < 0) return;
        buffer = buffer.subarray(idx + 4);
        tunneled = true;
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\nEARLY-TLS-BYTES');
        return;
      }
      if (tunneled && buffer.includes('\r\n\r\n')) {
        const body = 'ip=1.1.1.92\nloc=PH\n';
        socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      }
    });
  });
  httpTailProxy.listen(0, '127.0.0.1');
  await once(httpTailProxy, 'listening');
  t.after(() => httpTailProxy.close());

  let sawEarlyBytes = false;
  const probeTail = createManualProxyExitProbe({
    resolve: async () => [{ address: '8.8.8.10', family: 4 }],
    connectTcp: opts => netConnect({ ...opts, host: '127.0.0.1' }),
    connectTls: ({ socket }) => {
      let early = Buffer.alloc(0);
      const consumeEarly = chunk => {
        early = Buffer.concat([early, chunk]);
        if (early.includes('EARLY-TLS-BYTES')) {
          socket.off('data', consumeEarly);
          sawEarlyBytes = true;
          queueMicrotask(() => socket.emit('secureConnect'));
        }
      };
      const initial = socket.read();
      if (initial) consumeEarly(initial);
      if (!sawEarlyBytes) socket.on('data', consumeEarly);
      return socket;
    }
  });
  const tailResult = await probeTail(`http://user1:pass1@proxy.example.test:${httpTailProxy.address().port}`);
  assert.equal(sawEarlyBytes, true);
  assert.equal(tailResult.ip, '1.1.1.92');
  assert.equal(tailResult.countryCode, 'PH');
});
