import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExpiringRenewals, buildProxyReadiness, commandCenterPrefix, createCommandCenterHandler } from '../server/command-center.mjs';
import { createMonitoringSources } from '../server/monitoring-sources.mjs';

function mockResponse() {
  let statusCode = 200;
  let headers = {};
  let body = '';
  return {
    writeHead(code, hdrs = {}) { statusCode = code; headers = hdrs; },
    end(chunk = '') { body = String(chunk || ''); },
    result() { return { status: statusCode, headers, json: body ? JSON.parse(body) : null }; }
  };
}

function makeRequest(method, url, body, headers = {}) {
  return { method, url, headers: { ...headers }, _body: body };
}

function makeStore() {
  const now = Date.parse('2026-12-26T02:00:00+08:00');
  return {
    now,
    load(name) {
      if (name === 'commerce') {
        return {
          data: {
            customers: [
              { id: 'c1', name: '张三', wechat: 'wx_zhangsan', email: 'vip@example.test', source: '微信', tags: ['老客'], ownerId: 'emp-1' },
              { id: 'c2', name: '李四', telegram: '@lisi_tg', email: 'other@example.test', ownerId: 'emp-2' }
            ],
            tenants: [
              { id: 't1', name: '王租户', whatsapp: '+6012345678', ownerId: 'emp-1' }
            ],
            orders: [
              {
                id: 'o1', orderNo: 'OD-20261201-01', product: 'GPT', plan: 'Plus',
                email: 'vip@example.test', customerId: 'c1', customer: '张三',
                cardLast4: '7072', saleAmount: '168', saleCurrency: 'CNY',
                expiry: '2026-12-27 12:00', createdAt: '2026-11-27 12:00', ownerId: 'emp-1'
              },
              // Already renewed later -> should NOT appear in 3-day expiring radar
              {
                id: 'o2', orderNo: 'OD-20261125-01', product: 'GPT', plan: 'Pro 100',
                email: 'renewed@example.test', customerId: 'c2', customer: '李四',
                saleAmount: '680', saleCurrency: 'CNY',
                expiry: '2026-12-27 08:00', createdAt: '2026-11-27 08:00', ownerId: 'emp-2'
              },
              {
                id: 'o3', orderNo: 'OD-20261225-02', product: 'GPT', plan: 'Pro 100',
                email: 'renewed@example.test', customerId: 'c2', customer: '李四',
                saleAmount: '680', saleCurrency: 'CNY',
                expiry: '2027-01-27 08:00', createdAt: '2026-12-25 08:00', ownerId: 'emp-2'
              }
            ]
          }
        };
      }
      if (name === 'inventory') {
        return {
          data: {
            accounts: [
              { id: 'a1', type: 'gpt', email: 'vip@example.test', password: 'SECRET-PASSWORD-123', totp: 'SECRET-TOTP', status: '正常', used: true }
            ],
            mailboxes: [
              { id: 'm1', type: 'google', email: 'stock@example.test', password: 'SECRET-MAIL-PASSWORD', status: '正常', used: false }
            ]
          }
        };
      }
      return { data: null };
    },
    loadManagedMailboxPool() {
      return { items: [{ id: 'p1', email: 'vip@example.test', queryCode: 'QCODE-9988', password: 'IMAP-SECRET-PASSWORD' }] };
    },
    featureDocument(name) {
      if (name === 'finance-rates') {
        return { data: { latestRates: { PHP: 0.125, EGP: 0.145, USD: 7.25 } } };
      }
      return { data: null };
    }
  };
}

function makeClient() {
  const resolved = [];
  return {
    resolved,
    async get(path) {
      if (path.startsWith('/api/admin/task-logs')) {
        return { tasks: [{ jobKey: 'job-1', accountEmail: 'vip@example.test', planType: 'plus', cdkCode: 'KC-VIP-0001', cardLast4: '7072', status: 'success' }] };
      }
      if (path === '/api/admin/cards') {
        return {
          cards: [
            { id: 10, last4: '7072', card_number: '4111111111117072', cvc: '999', card_holder: 'ALICE', is_active: 1, status: '正常', usage_count: 2, allowed_plans: ['plus'] }
          ]
        };
      }
      if (path === '/api/admin/billing') {
        return {
          records: [
            { card_id: 10, card_last4: '7072', status: 'success', amount: 1100, currency: 'PHP', payment_time: '2026-12-25 10:00:00' },
            { card_id: 10, card_last4: '7072', status: 'failed', amount: 1100, currency: 'PHP', payment_time: '2026-12-25 10:05:00' }
          ]
        };
      }
      return {};
    },
    async listCodes() {
      return [{ cdk: 'KC-VIP-0001', plan_type: 'plus', used_at: null }];
    },
    async readWorkspaceStock() {
      return {
        success: true,
        plans: [
          { plan: 'plus', availableCards: 2, remainingUses: 6 },
          { plan: 'pro100', availableCards: 1, remainingUses: 1 },
          { plan: 'pro200', availableCards: 0, remainingUses: 0 },
          { plan: 'pro500', availableCards: 1, remainingUses: 2 }
        ]
      };
    },
    async readAddressReplenishStatus() {
      return { enabled: true, minUnused: 10, replenishCount: 20, unusedCount: 35, usedCount: 1, totalCount: 36 };
    },
    async readProxies() {
      return {
        proxies: [
          { id: 1, is_active: 1, status: 'ok' },
          { id: 2, is_active: 1, status: 'ok' },
          { id: 3, is_active: 1, status: 'error' }
        ]
      };
    },
    async readRouting() {
      return {
        routeMode: 'pool',
        plans: { plus: 'PH', pro100: 'EG', pro200: 'PH', pro500: 'EG' },
        regions: { PH: { label: '菲律宾' }, EG: { label: '埃及' } },
        proxyLabels: [{ proxyId: 1, countryCode: 'PH' }, { proxyId: 2, countryCode: 'PH' }, { proxyId: 3, countryCode: 'EG' }],
        checks: [{ proxyId: 1, status: 'verified', countryCode: 'PH' }, { proxyId: 2, ok: true, countryCode: 'PH' }, { proxyId: 3, status: 'failed', countryCode: 'EG' }]
      };
    },
    async pendingPaymentApprovals() { return { items: [] }; },
    async readPaymentApprovalMode() { return { automatic: true, version: 1 }; },
    async listManualHolds() {
      return {
        holds: [
          { id: 101, accountEmail: '888888@flashcast.com.my', planType: 'plus', reason: 'Your card number is incorrect', createdAt: '2026-12-20T00:00:00Z' },
          { id: 102, accountEmail: 'real-recent@example.test', planType: 'pro200', reason: '需核对', createdAt: '2026-12-26T01:30:00+08:00' }
        ]
      };
    },
    async generateDirectCode(planType) {
      return { success: true, cdks: ['KC-DIRECT-' + planType.toUpperCase()] };
    },
    async resolveManualHold(id) {
      resolved.push(id);
      return { success: true };
    }
  };
}

test('command-center search finds orders, customers, assets, recharge records without leaking secrets and enforces employee scope', async () => {
  const store = makeStore();
  const client = makeClient();
  const handle = createCommandCenterHandler({ store, client, readJson: req => Promise.resolve(req._body), clock: () => store.now });

  const superRes = mockResponse();
  await handle(makeRequest('GET', commandCenterPrefix + 'search?q=vip@example.test'), superRes, commandCenterPrefix + 'search', { id: 'sup-1', role: 'super' });
  const superData = superRes.result();
  assert.equal(superData.status, 200);
  assert.deepEqual(superData.json.groups.map(g => g.key), ['orders', 'customers', 'assets', 'recharge']);
  const serialized = JSON.stringify(superData.json);
  assert(!serialized.includes('SECRET-PASSWORD-123'));
  assert(!serialized.includes('SECRET-TOTP'));
  assert(!serialized.includes('IMAP-SECRET-PASSWORD'));

  const empRes = mockResponse();
  await handle(makeRequest('GET', commandCenterPrefix + 'search?q=other@example.test'), empRes, commandCenterPrefix + 'search', { id: 'emp-1', role: 'employee' });
  assert.equal(empRes.result().status, 200);
  assert.deepEqual(empRes.result().json.groups, []);
});

test('command-center readiness reports card danger/warn, dead EG route, address stock, stale holds, and deduplicated 3-day expiring renewals', async () => {
  const store = makeStore();
  const client = makeClient();
  const handle = createCommandCenterHandler({ store, client, readJson: req => Promise.resolve(req._body), clock: () => store.now });

  const res = mockResponse();
  await handle(makeRequest('GET', commandCenterPrefix + 'readiness'), res, commandCenterPrefix + 'readiness', { id: 'sup-1', role: 'super' });
  const { status, json } = res.result();
  assert.equal(status, 200);
  assert.equal(json.overallLevel, 'danger');
  assert.equal(json.cards.plans.find(p => p.plan === 'pro200').level, 'danger');
  assert.equal(json.cards.plans.find(p => p.plan === 'pro100').level, 'warn');
  assert.equal(json.cards.plans.find(p => p.plan === 'plus').level, 'ok');
  assert.equal(json.proxies.countries.find(c => c.code === 'EG').level, 'danger');
  assert.equal(json.proxies.countries.find(c => c.code === 'PH').healthy, 2);
  assert.equal(json.addresses.unusedCount, 35);
  assert.equal(json.safety.manualHoldsCount, 2);
  assert.equal(json.safety.staleHoldsCount, 1);
  assert.equal(json.expiringRenewals.length, 1);
  assert.equal(json.expiringRenewals[0].email, 'vip@example.test');
});

test('command-center customer-lookup, direct-cdk, card-ledger, and cleanup-test-holds enforce role boundaries and redact PAN/CVC', async () => {
  const store = makeStore();
  const client = makeClient();
  const handle = createCommandCenterHandler({ store, client, readJson: req => Promise.resolve(req._body), clock: () => store.now });

  const lookupRes = mockResponse();
  await handle(makeRequest('GET', commandCenterPrefix + 'customer-lookup?email=vip@example.test'), lookupRes, commandCenterPrefix + 'customer-lookup', { id: 'adm-1', role: 'admin' });
  assert.equal(lookupRes.result().status, 200);
  assert.equal(lookupRes.result().json.found, true);
  assert.equal(lookupRes.result().json.customer.name, '张三');
  assert.equal(lookupRes.result().json.inventoryMatch.queryCode, 'QCODE-9988');

  const directOk = mockResponse();
  await handle(makeRequest('POST', commandCenterPrefix + 'direct-cdk', { planType: 'plus' }), directOk, commandCenterPrefix + 'direct-cdk', { id: 'adm-1', role: 'admin' });
  assert.equal(directOk.result().status, 200);
  assert.equal(directOk.result().json.cdk, 'KC-DIRECT-PLUS');

  const directDenied = mockResponse();
  await handle(makeRequest('POST', commandCenterPrefix + 'direct-cdk', { planType: 'plus' }), directDenied, commandCenterPrefix + 'direct-cdk', { id: 'fin-1', role: 'finance' });
  assert.equal(directDenied.result().status, 403);

  const ledgerOk = mockResponse();
  await handle(makeRequest('GET', commandCenterPrefix + 'card-ledger'), ledgerOk, commandCenterPrefix + 'card-ledger', { id: 'fin-1', role: 'finance' });
  const ledger = ledgerOk.result();
  assert.equal(ledger.status, 200);
  assert.equal(ledger.json.items.length, 1);
  assert.equal(ledger.json.items[0].last4, '7072');
  assert.equal(ledger.json.items[0].successCharges, 1);
  assert.equal(ledger.json.items[0].declinedCharges, 1);
  assert.equal(ledger.json.items[0].estimatedCny, 137.5);
  assert.equal(ledger.json.items[0].linkedOrderCount, 1);
  assert(!JSON.stringify(ledger.json).includes('4111111111117072'));
  assert(!JSON.stringify(ledger.json).includes('999'));

  const ledgerDenied = mockResponse();
  await handle(makeRequest('GET', commandCenterPrefix + 'card-ledger'), ledgerDenied, commandCenterPrefix + 'card-ledger', { id: 'adm-1', role: 'admin' });
  assert.equal(ledgerDenied.result().status, 403);

  const previewRes = mockResponse();
  await handle(makeRequest('POST', commandCenterPrefix + 'cleanup-test-holds', { mode: 'preview', filter: 'stale_24h' }), previewRes, commandCenterPrefix + 'cleanup-test-holds', { id: 'sup-1', role: 'super' });
  assert.equal(previewRes.result().status, 200);
  assert.equal(previewRes.result().json.matchedCount, 1);
  assert.equal(previewRes.result().json.recentProtectedCount, 1);
  assert.deepEqual(client.resolved, []);

  const execRes = mockResponse();
  await handle(makeRequest('POST', commandCenterPrefix + 'cleanup-test-holds', { mode: 'execute', filter: 'stale_24h' }), execRes, commandCenterPrefix + 'cleanup-test-holds', { id: 'sup-1', role: 'super' });
  assert.equal(execRes.result().status, 200);
  assert.equal(execRes.result().json.resolvedCount, 1);
  assert.deepEqual(client.resolved, [101]);

  const cleanupDenied = mockResponse();
  await handle(makeRequest('POST', commandCenterPrefix + 'cleanup-test-holds', { mode: 'preview' }), cleanupDenied, commandCenterPrefix + 'cleanup-test-holds', { id: 'adm-1', role: 'admin' });
  assert.equal(cleanupDenied.result().status, 403);
});

test('monitoring-sources proactive ammo watcher emits recharge_cards and recharge_route when stock low or route dead', async () => {
  const observed = [];
  const monitor = {
    observe(samples) { observed.push(...samples); },
    probeAt: () => null,
    activeCount: () => 0,
    legacyStatus: () => ({ phase: 'managed', since: 0 }),
    dispatch: async () => {}
  };
  const client = makeClient();
  const sources = createMonitoringSources({
    monitor,
    databasePath: '/tmp/test.sqlite',
    runtimeProbe: async () => ({ ready: true }),
    rechargeClient: client,
    readDisk: async () => ({ blocks: 100, bavail: 80 }),
    clock: () => Date.parse('2026-12-26T02:00:00Z')
  });
  await sources.tick();
  assert(observed.some(s => s.code === 'recharge_cards' && s.status === 'bad' && s.reason === 'card_stock_low'));
  assert(observed.some(s => s.code === 'recharge_route' && s.status === 'bad' && s.reason === 'route_proxies_down'));
  assert.equal(buildProxyReadiness({ routeMode: 'direct', plans: { plus: 'EG' } }, { proxies: [] }).level, 'ok');
  assert.equal(buildExpiringRenewals({ orders: [] }).length, 0);
});
