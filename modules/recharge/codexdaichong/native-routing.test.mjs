import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createNativeRechargeRouting, DEFAULT_PLAN_ROUTES, parseExitTrace,
  validatePlanRoutes, migrateRechargeRouting, manualProxyDialOptions } from './native-routing.mjs';
import { normalizeRechargeProxyInput } from './proxy-input.mjs';

function fixture({ rows = [], countries = ['PH'], onProbe, onVerify, onUsage, onPolicy, onObservation,
  measure, throughputProbe, now, failures = [], types = [], seedStats = [], stickyVerification = false } = {}) {
  let version = 1;
  let plans = { ...DEFAULT_PLAN_ROUTES };
  const audit = [];
  const checks = new Map();
  const stats = new Map(seedStats.map(([id, value]) =>
    [id, { success: 0, fail: 0, consecutive: 0, grade: '', failCode: '', ...value }]));
  const labelAudit = [];
  const calls = [];
  const warnings = [];
  const starts = [];
  let proxyTypes = new Map(types);
  const fail = name => { if (failures.includes(name)) throw new Error('private database credentials'); };
  let substitutions = 0;
  const store = {
    async runQuery(sql, values) {
      if (sql.startsWith('SELECT version')) {
        fail('policy');
        await onPolicy?.();
        return [{ version, plans_json: plans, audit_json: audit }];
      }
      if (sql.includes('FROM id_recharge_proxy_checks')) { fail('history-read'); return [...checks.values()]; }
      if (sql.includes('FROM id_recharge_proxy_stats')) {
        fail('stats-read');
        return [...stats.values()].map((entry, index) => ({ proxy_id: [...stats.keys()][index],
          success_count: entry.success, fail_count: entry.fail, consecutive_fail: entry.consecutive }));
      }
      if (sql.startsWith('SELECT p.id, c.config_value')) {
        fail('type-read');
        return rows.filter(row => proxyTypes.has(row.id)).map(row => ({ id: row.id, proxy_type: proxyTypes.get(row.id) }));
      }
      if (sql.includes('FROM proxy_assets p LEFT JOIN id_recharge_proxy_country_labels')) {
        if (sql.includes('WHERE p.id')) {
          fail('proxy-read');
          if (sql.includes('LEFT JOIN app_config c ON')) {
            await onVerify?.();
            return rows.filter(row => row.id === values[1]).map(row => ({ ...row, proxy_type: proxyTypes.get(row.id) }));
          }
          return rows.filter(row => row.id === values[0]);
        }
        fail('pool-read');
        return rows;
      }
      throw new Error('Unexpected query: ' + sql);
    },
    async runExecute(sql, values) {
      if (sql.startsWith('INSERT INTO id_recharge_proxy_checks')) {
        fail('history-write');
        const [proxy_id, config_hash, country_code, exit_ip, check_status, check_source, checked_ms, latency_ms] = values;
        await onObservation?.({ proxyId: proxy_id, status: check_status });
        checks.set(proxy_id, { proxy_id, config_hash, country_code, exit_ip, check_status,
          check_source, latency_ms, checked_ms });
        return { affectedRows: 1 };
      }
      if (sql.startsWith('INSERT INTO id_recharge_proxy_stats')) {
        fail('stats-write');
        const [proxy_id, success, failure, , grade, failCode] = values;
        const current = stats.get(proxy_id) ?? { success: 0, fail: 0, consecutive: 0, grade: '', failCode: '' };
        stats.set(proxy_id, { success: current.success + Number(success), fail: current.fail + Number(failure),
          consecutive: Number(success) ? 0 : current.consecutive + 1, grade, failCode });
        return { affectedRows: 1 };
      }
      if (sql.startsWith('UPDATE id_recharge_route_config')) {
        if (values[2] !== version) return { affectedRows: 0 };
        plans = JSON.parse(values[0]); audit.push(JSON.parse(values[1])); version++;
        return { affectedRows: 1 };
      }
      assert.match(sql, /^UPDATE proxy_assets SET usage_count/);
      fail('usage-write');
      calls.push(['usage', values[0]]);
      await onUsage?.();
      return { affectedRows: 1 };
    },
    async updateProxyAssetCheck(id, value) { fail('status-write'); calls.push(['check', id, value.ok]); },
    async withTransaction(operation) {
      const draft = structuredClone(rows);
      const draftTypes = new Map(proxyTypes);
      const events = [];
      const result = await operation({
        async query(sql, [value]) {
          if (sql.startsWith('SELECT config_value FROM app_config')) {
            const current = draftTypes.get(Number(value.split(':').at(-1)));
            return [current ? [{ config_value: current }] : []];
          }
          assert.match(sql, /FOR UPDATE$/);
          return [draft.filter(row => /WHERE (?:p\.)?id =/.test(sql) ? row.id === value :
            createHash('sha256').update(row.proxy_url).digest('hex') === value)];
        },
        async execute(sql, values) {
          if (sql.startsWith('INSERT INTO proxy_assets')) {
            const id = Math.max(0, ...draft.map(row => row.id)) + 1;
            draft.push({ id, proxy_url: values[0], is_active: 1 });
            return [{ insertId: id }];
          }
          if (sql.startsWith('INSERT INTO app_config')) {
            fail('type-write');
            const [key, type] = values;
            assert.match(key, /^id_recharge_proxy_type:[1-9]\d*$/);
            draftTypes.set(Number(key.split(':').at(-1)), type);
            return [{ affectedRows: 1 }];
          }
          assert.match(sql, /^INSERT INTO id_recharge_proxy_country_labels/);
          fail('label-write');
          const [id, countryCode, event] = values;
          draft.find(row => row.id === id).label_country_code = countryCode;
          events.push(JSON.parse(event));
          return [{ affectedRows: 1 }];
        }
      });
      rows.splice(0, rows.length, ...draft);
      proxyTypes = draftTypes;
      labelAudit.push(...events);
      return result;
    }
  };
  // Injected probes sit behind no real gateway, so stickiness cannot be observed
  // by default; the sticky cases below opt in explicitly.
  const routing = createNativeRechargeRouting({ store, now, chooseOrder: rows => rows, stickyVerification,
    ...(throughputProbe !== undefined && { throughputProbe }),
    onWarning(message) { warnings.push(message); fail('warning'); },
    onStart(message) { starts.push(message); fail('start-log'); },
    substituteSession(raw) {
      return raw.replace(/\{session\}/gi, () => 'synthetic-sticky-' + ++substitutions);
    },
    async probe(proxy, timeout, options) {
      calls.push(['probe', proxy]);
      await onProbe?.({ rows, routing });
      if (measure) return measure(proxy, timeout, options);
      const countryCode = countries.length > 1 ? countries.shift() : countries[0];
      if (countryCode === 'error') throw new Error('socks5://private-user:private-password@private-host');
      return { ip: '8.8.8.8', countryCode, latencyMs: 12, source: 'Cloudflare trace' };
    }
  });
  const request = async (method, path, body) => {
    const response = { statusCode: 200 };
    await routing.handleAdmin({ method, path, body, admin: { email: 'operator@example.test' } }, {
      status(code) { response.statusCode = code; return this; },
      json(payload) { response.payload = payload; }
    });
    return response;
  };
  return { routing, calls, rows, checks, stats, warnings, starts, labelAudit, request, substitutions: () => substitutions };
}
const proxy = (id, enabled = 1, label = null) => ({ id, is_active: enabled, label_country_code: label,
  proxy_url: 'socks5://synthetic-{session}:synthetic-secret@proxy.example.test:' + (1000 + id) });

test('trace accepts public IPv4/IPv6 and rejects ambiguous, private and oversized responses', () => {
  assert.equal(parseExitTrace('ip=8.8.8.8\nloc=PH\n').countryCode, 'PH');
  assert.equal(parseExitTrace('ip=2606:4700:4700::1111\r\nloc=EG\r\n').countryCode, 'EG');
  for (const trace of ['ip=127.0.0.1\nloc=PH', 'ip=10.1.2.3\nloc=PH', 'ip=192.0.2.1\nloc=PH',
    'ip=2001:db8::1\nloc=PH', 'ip=ff02::1\nloc=PH', 'ip=2606:4700::1111%eth0\nloc=PH',
    'ip=8.8.8.8\nloc=XX', 'ip=8.8.8.8\nloc=PH\nloc=EG',
    'ip=8.8.8.8\nip=1.1.1.1\nloc=PH', 'x'.repeat(16385)]) assert.throws(() => parseExitTrace(trace));
});
test('four canonical plans are mandatory and default countries match the authorization', () => {
  assert.deepEqual(validatePlanRoutes(DEFAULT_PLAN_ROUTES), { plus: 'PH', pro100: 'EG', pro200: 'PH', pro500: 'EG' });
  for (const value of [{}, { ...DEFAULT_PLAN_ROUTES, plus: 'ZZ' }, { ...DEFAULT_PLAN_ROUTES, pro_5x: 'EG' }])
    assert.throws(() => validatePlanRoutes(value));
});
test('only an entirely empty pool can use a verified matching direct exit', async () => {
  const f = fixture();
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxy, ''); assert.equal(route.region, 'PH'); assert.equal(route.currency, 'PHP');
  await f.routing.revalidate(route);
  assert.deepEqual(f.calls, [['probe', ''], ['probe', '']]);
  await assert.rejects(fixture({ countries: ['JP'] }).routing.resolve('plus'), /服务器直连出口为 JP/);
  const disabled = fixture({ rows: [proxy(1, 0)] });
  await assert.rejects(disabled.routing.resolve('plus'), /没有启用/);
  assert.equal(disabled.calls.length, 0);
});
test('country mismatch and failed proxies never fall back to direct or expose credentials', async () => {
  const f = fixture({ rows: [proxy(1), proxy(2)], countries: ['JP', 'error'] });
  await assert.rejects(f.routing.resolve('plus'), error => {
    assert.match(error.message, /未找到已核验/);
    assert.doesNotMatch(error.message, /private-|synthetic-secret/); return true;
  });
  assert.ok(f.calls.filter(call => call[0] === 'probe').every(call => call[1]));
  assert.ok(!f.calls.some(call => call[0] === 'usage'));
  assert.ok(!JSON.stringify(await f.routing.view()).includes('synthetic-secret'));
});
test('the live check tries matching labels first and only then unmarked proxies', async () => {
  const rows = [proxy(1), proxy(2, 1, 'MX'), proxy(3, 1, 'PH'), proxy(4, 0, 'PH')];
  const tagged = fixture({ rows });
  assert.equal((await tagged.routing.resolve('plus')).proxyId, 3);
  assert.equal(tagged.substitutions(), 1);
  const fallback = fixture({ rows, countries: ['MX', 'PH'] });
  assert.equal((await fallback.routing.resolve('plus')).proxyId, 1);
  assert.deepEqual(fallback.calls.filter(([type]) => type === 'probe').map(([, url]) => url.split(':').at(-1)),
    ['1003', '1001']);
  const view = await fallback.routing.view();
  assert.deepEqual(view.proxyCountries.slice(0, 2).map(({ code }) => code), ['PH', 'EG']);
  assert.ok(view.proxyCountries.some(({ code, name }) => code === 'MX' && name === '墨西哥'));
  assert.equal(view.proxyLabels.find(label => label.proxyId === 3).countryCode, 'PH');
  assert.equal(view.checks.find(check => check.proxyId === 3).countryCode, 'MX');
  assert.equal(view.proxyLabels.find(label => label.proxyId === 1).countryCode, null);
  const wrongLabel = fixture({ rows: [proxy(1, 1, 'MX')], countries: ['PH'] });
  await assert.rejects(wrongLabel.routing.resolve('plus'), /未找到已核验/);
  assert.equal(wrongLabel.substitutions(), 0);
});
test('country edits during either live probe block the selected route', async () => {
  for (const during of [1, 2]) {
    let probes = 0;
    const f = fixture({ rows: [proxy(1, 1, 'PH')], onProbe: ({ rows }) => {
      if (++probes === during) rows[0].label_country_code = 'MX';
    } });
    if (during === 1) {
      await assert.rejects(f.routing.resolve('plus'), /国家标注在检测期间发生变化/);
      assert.ok(!f.calls.some(([type]) => type === 'usage'));
    } else {
      const route = await f.routing.resolve('plus');
      let launched = false;
      await assert.rejects(f.routing.verifiedStart(route, () => { launched = true; })({}), /国家标注已变更/);
      assert.equal(launched, false);
    }
  }
});
test('batch import requires a country and atomically adds or labels existing proxies', async () => {
  const legacy = proxy(1);
  const other = proxy(2, 1, 'EG');
  const f = fixture({ rows: [legacy, other] });
  const raw = 'gate.example.test:8080:synthetic-user:synthetic-password';
  for (const countryCode of [undefined, 'ZZ', '']) {
    assert.equal((await f.request('POST', '/proxies', { proxies: [raw], countryCode })).statusCode, 400);
  }
  const rejected = await f.request('POST', '/proxies', { proxies: [raw, other.proxy_url], countryCode: 'PH' });
  assert.equal(rejected.statusCode, 409);
  assert.deepEqual(f.rows, [legacy, other]);
  assert.deepEqual(f.labelAudit, []);
  const batch = { proxies: [raw, legacy.proxy_url, raw], countryCode: 'PH' };
  const imported = (await f.request('POST', '/proxies', batch)).payload;
  assert.equal(imported.success, true);
  assert.deepEqual([imported.added, imported.labeled, imported.skipped], [1, 1, 0]);
  assert.deepEqual(f.rows.map(row => row.label_country_code), ['PH', 'EG', 'PH']);
  assert.ok(f.labelAudit.every(event => event.actor === 'operator@example.test' && event.previousCountryCode === null));
  assert.doesNotMatch(JSON.stringify(f.labelAudit), /synthetic-user|synthetic-password|gate\.example/);
  const retried = (await f.request('POST', '/proxies', batch)).payload;
  assert.deepEqual([retried.added, retried.labeled, retried.skipped], [0, 0, 2]);
  assert.equal(f.labelAudit.length, 2);
  const failed = fixture({ failures: ['label-write'] });
  const unavailable = await failed.request('POST', '/proxies', batch);
  assert.equal(unavailable.statusCode, 503);
  assert.doesNotMatch(JSON.stringify(unavailable), /private|synthetic/);
  assert.deepEqual(failed.rows, []);
});
test('editing an existing label detects stale edits and never writes exit observations', async () => {
  const f = fixture({ rows: [proxy(1)] });
  const edit = (id, countryCode, expectedCountryCode) =>
    f.request('PUT', '/proxies/' + id + '/country', { countryCode, expectedCountryCode });
  assert.equal((await edit(99, 'PH', null)).statusCode, 404);
  assert.equal((await edit(1, 'ZZ', null)).statusCode, 400);
  assert.equal((await edit(1, 'PH', undefined)).statusCode, 400);
  assert.deepEqual((await edit(1, 'PH', null)).payload, { success: true, proxyId: 1, countryCode: 'PH' });
  assert.equal((await edit(1, 'MX', null)).statusCode, 409);
  assert.equal((await edit(1, 'MX', 'PH')).statusCode, 200);
  assert.equal((await edit(1, 'MX', 'PH')).statusCode, 200);
  assert.deepEqual(f.labelAudit.map(event => [event.previousCountryCode, event.countryCode]), [[null, 'PH'], ['PH', 'MX']]);
  assert.equal(f.checks.size, 0);
});
test('proxy types apply to the entire new batch and survive relabeling without changing route selection', async () => {
  const legacy = proxy(1, 1, 'PH');
  const f = fixture({ rows: [legacy] });
  const proxies = [proxy(2).proxy_url, proxy(3).proxy_url, legacy.proxy_url];
  const batch = { proxies, countryCode: 'PH', proxyType: 'dedicated_static_residential' };
  const invalid = await f.request('POST', '/proxies', { ...batch, proxyType: 'socks5' });
  assert.equal(invalid.statusCode, 400);
  assert.deepEqual(f.rows, [legacy]);
  const imported = (await f.request('POST', '/proxies', batch)).payload;
  assert.deepEqual([imported.added, imported.skipped, imported.proxyType], [2, 1, batch.proxyType]);
  const expected = [2, 3].map(proxyId => ({ proxyId, proxyType: batch.proxyType }));
  assert.deepEqual((await f.routing.view()).proxyTypes, expected);
  const repeated = (await f.request('POST', '/proxies', { ...batch, proxyType: 'mobile' })).payload;
  assert.equal(repeated.skipped, 3);
  assert.deepEqual((await f.routing.view()).proxyTypes, expected);
  assert.equal((await f.routing.resolve('plus')).proxyId, 1);

  const edit = (id, proxyType, expectedProxyType) => f.request('PUT', '/proxies/' + id + '/type', { proxyType, expectedProxyType });
  assert.equal((await edit(99, 'mobile', null)).statusCode, 404);
  assert.equal((await edit(1, 'mobile', undefined)).statusCode, 400);
  assert.deepEqual((await edit(1, 'mobile', null)).payload, { success: true, proxyId: 1, proxyType: 'mobile' });
  assert.equal((await edit(1, 'static_residential', null)).statusCode, 409);
  assert.equal((await edit(1, 'mobile', null)).statusCode, 200);
  await f.request('PUT', '/proxies/1/country', { countryCode: 'EG', expectedCountryCode: 'PH' });
  assert.deepEqual((await f.routing.view()).proxyTypes, [{ proxyId: 1, proxyType: 'mobile' }, ...expected]);

  const failed = fixture({ failures: ['type-write'] });
  assert.equal((await failed.request('POST', '/proxies', batch)).statusCode, 503);
  assert.deepEqual(failed.rows, []);
  assert.deepEqual(failed.labelAudit, []);
});
test('selected sticky proxy is resolved once and exactly reused immediately before the worker starts', async () => {
  const f = fixture({ rows: [proxy(1)], countries: ['EG'] });
  const route = await f.routing.resolve('pro100');
  let worker;
  await f.routing.verifiedStart(route, async env => { worker = env; })({ PROXY: route.proxy });
  assert.equal(f.substitutions(), 1);
  assert.equal(route.region, 'EG'); assert.equal(route.currency, 'EGP');
  assert.equal(worker.PROXY, route.proxy);
  assert.deepEqual(f.calls.filter(call => call[0] === 'probe').map(call => call[1]), [route.proxy, route.proxy]);
  assert.doesNotMatch(f.routing.describe(route), /synthetic-secret|proxy\.example/);
});

for (const [plan, countryCode] of [['plus', 'PH'], ['pro100', 'EG']]) {
  test(`${countryCode} chooses the lowest current latency, including when the first response is slower`, async () => {
    const first = proxy(1, 1, countryCode), second = proxy(2, 1, countryCode);
    second.proxy_url = second.proxy_url.replace('synthetic-{session}', 'synthetic-static');
    const rows = [first, second, proxy(3, 1, countryCode), proxy(4, 1, countryCode)];
    const completed = [];
    let releaseSlowResponse;
    const waitForSecondProbe = new Promise(resolve => { releaseSlowResponse = resolve; });
    let initialSecondProbe = true;
    const f = fixture({ rows, types: [[1, 'mobile'], [2, 'static_residential']], async measure(url) {
      const id = Number(new URL(url).port) - 1000;
      if (id === 3) return { ip: '1.1.1.1', countryCode: 'JP', latencyMs: 1 };
      if (id === 4) throw new Error('synthetic timeout');
      if (id === 1) {
        completed.push(1);
        releaseSlowResponse();
        return { ip: '8.8.8.8', countryCode, latencyMs: 100 };
      }
      if (initialSecondProbe) {
        initialSecondProbe = false;
        await waitForSecondProbe;
        completed.push(2);
      }
      return { ip: '8.8.4.4', countryCode, latencyMs: 10 };
    } });
    const route = await f.routing.resolve(plan);
    assert.deepEqual(completed, [1, 2]);
    assert.equal(route.proxyId, 2);
    assert.equal(route.ip, '8.8.4.4');
    assert.equal(route.latencyMs, 10);
    assert.deepEqual(f.calls.filter(([kind]) => kind === 'usage'), []);
    const env = { PROXY: first.proxy_url, PAYMENT_REGION_OVERRIDE: countryCode };
    const handedOff = await f.routing.verifiedStart(route, workerEnv => workerEnv)(env);
    assert.deepEqual(handedOff, { ...env, PROXY: second.proxy_url });
    assert.equal(env.PROXY, first.proxy_url);
    assert.deepEqual(f.calls.filter(([kind]) => kind === 'usage'), [['usage', 2]]);
  });
}

test('a same-country IP change keeps the selected proxy for rotating mobile gateways', async () => {
  const counts = new Map();
  const f = fixture({ rows: [proxy(1), proxy(2)], types: [[1, 'dynamic_residential'], [2, 'mobile']], measure(url) {
    const id = Number(new URL(url).port) - 1000;
    const attempts = (counts.get(url) ?? 0) + 1;
    counts.set(url, attempts);
    const ip = id === 1 ? (attempts === 1 ? '8.8.8.8' : '1.1.1.1') : '8.8.4.4';
    return { ip, countryCode: 'PH', latencyMs: id };
  } });
  const primary = await f.routing.resolve('plus');
  const [primaryProbe] = f.calls.filter(([kind]) => kind === 'probe').map(([, url]) => url);
  assert.equal(primary.proxy, primaryProbe);
  const launched = [];
  await f.routing.verifiedStart(primary, env => { launched.push(env.PROXY); })({ PROXY: primary.proxy });
  assert.deepEqual(launched, [primaryProbe], '同国家 IP 轮换继续使用原线路，不再切换备份');
});

test('same-country IP drift is accepted for rotating mobile proxies', async () => {
  let probes = 0;
  const f = fixture({ rows: [proxy(1)], measure() {
    return { ip: ++probes === 1 ? '8.8.8.8' : '8.8.4.4', countryCode: 'PH', latencyMs: 10 };
  } });
  const route = await f.routing.resolve('plus');
  const launched = [];
  await f.routing.verifiedStart(route, env => { launched.push(env.PROXY); })({ PROXY: route.proxy });
  assert.equal(launched.length, 1, '同一线路同国家的 IP 轮换应放行');
  assert.equal(f.substitutions(), 1);
});

test('typed mobile and dynamic gateways without a session template also participate in automatic routing', async () => {
  const rotating = proxy(1, 1, 'PH');
  rotating.proxy_url = rotating.proxy_url.replace('synthetic-{session}', 'synthetic-rotating');
  const f = fixture({ rows: [rotating, proxy(2, 1, 'PH')], types: [[1, 'mobile'], [2, 'dynamic_residential']],
    measure: url => ({ ip: '8.8.8.8', countryCode: 'PH', latencyMs: url.includes('1001') ? 5 : 40 }) });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 1);
  assert.equal(f.calls.filter(([kind]) => kind === 'probe').length, 2);
  assert.equal((await f.routing.checkProxy(1)).countryCode, 'PH');
  await f.routing.checkProxy(2);
  await f.routing.checkProxy(2);
  const probes = f.calls.filter(([kind]) => kind === 'probe').map(([, url]) => url);
  assert.equal(probes[0], rotating.proxy_url);
});

test('reclassifying an accepted static proxy to mobile without a session template still allows launch', async () => {
  const row = proxy(1, 1, 'PH');
  row.proxy_url = row.proxy_url.replace('{session}', 'fixed');
  const f = fixture({ rows: [row], types: [[1, 'static_residential']] });
  const route = await f.routing.resolve('plus');
  const edit = await f.request('PUT', '/proxies/1/type', { proxyType: 'mobile', expectedProxyType: 'static_residential' });
  assert.equal(edit.statusCode, 200);
  const launched = [];
  await f.routing.verifiedStart(route, env => { launched.push(env.PROXY); })({});
  assert.deepEqual(launched, [row.proxy_url]);
});

test('startup spends its remaining budget on the probe and will not launch after slow metadata reads', async () => {
  let time = 0;
  let delaying = false;
  const budgets = [];
  const f = fixture({ rows: [proxy(1)], now: () => time,
    onVerify() { if (delaying) time += 11000; },
    measure(_url, timeout) {
      budgets.push(timeout);
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: 10 };
    }
  });
  const route = await f.routing.resolve('plus');
  delaying = true;
  await assert.rejects(f.routing.verifiedStart(route, () => assert.fail('must not launch'))({}), /核验超时/);
  assert.deepEqual(budgets, [20000, 9000]);
  assert.deepEqual(f.starts, []);
});

test('route selection times out even while a required policy read remains pending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = new Promise(() => {});
  const f = fixture({ rows: [proxy(1)], onPolicy: () => pending });
  const rejected = assert.rejects(f.routing.resolve('plus'), /套餐选路超时/);
  t.mock.timers.tick(20000);
  await rejected;
  assert.deepEqual(f.calls, []);
});

test('a slow observation write does not delay selection and the verified handoff', async () => {
  let releaseWrite;
  let writeBegan;
  const pendingWrite = new Promise(resolve => { releaseWrite = resolve; });
  const startedWrite = new Promise(resolve => { writeBegan = resolve; });
  let pendingWrites = 0;
  const f = fixture({ rows: Array.from({ length: 12 }, (_, index) => proxy(index + 1)), async onObservation() {
    pendingWrites++;
    writeBegan();
    await pendingWrite;
  } });
  let launched = false;
  const result = f.routing.resolve('plus')
    .then(route => f.routing.verifiedStart(route, () => { launched = true; })({}));
  await startedWrite;
  await setImmediate();
  const launchedWhileWritePending = launched;
  const concurrentWrites = pendingWrites;
  releaseWrite();
  await result;
  assert.equal(launchedWhileWritePending, true);
  assert.equal(concurrentWrites, 1);
});

test('a delayed initial observation cannot overwrite the result of startup verification', async () => {
  let releaseWrite;
  let writeBegan;
  const pendingWrite = new Promise(resolve => { releaseWrite = resolve; });
  const startedWrite = new Promise(resolve => { writeBegan = resolve; });
  const written = [];
  let now = 1000;
  const f = fixture({ rows: [proxy(1)], now: () => now, countries: ['PH', 'error'], async onObservation({ status }) {
    written.push(status);
    if (status === 'verified') { writeBegan(); await pendingWrite; }
  } });
  const route = await f.routing.resolve('plus');
  await startedWrite;
  now = 2000;
  await assert.rejects(f.routing.verifiedStart(route, () => assert.fail('must not launch'))({}), /检测失败/);
  releaseWrite();
  await setImmediate();
  assert.deepEqual(written, ['verified', 'failed']);
  assert.equal(f.checks.get(1).check_status, 'failed');
  assert.equal(f.checks.get(1).checked_ms, 2000);
});

test('asynchronous usage accounting does not delay the verified handoff', async () => {
  let releaseUsage;
  let usageBegan;
  const pendingUsage = new Promise(resolve => { releaseUsage = resolve; });
  const startedUsage = new Promise(resolve => { usageBegan = resolve; });
  const f = fixture({ rows: [proxy(1)], async onUsage() { usageBegan(); await pendingUsage; } });
  const route = await f.routing.resolve('plus');
  let launched = false;
  const result = f.routing.verifiedStart(route, () => { launched = true; })({});
  await startedUsage;
  const launchedWhileWritePending = launched;
  releaseUsage();
  await result;
  assert.equal(launchedWhileWritePending, true);
});

test('startup compares IPv6 addresses independently of their text representation', async () => {
  const ips = ['2606:4700:4700::1111', '2606:4700:4700:0:0:0:0:1111'];
  const f = fixture({ rows: [proxy(1)], measure: () => ({ ip: ips.shift(), countryCode: 'PH', latencyMs: 10 }) });
  const route = await f.routing.resolve('plus');
  const workerProxy = await f.routing.verifiedStart(route, env => env.PROXY)({});
  assert.equal(workerProxy, route.proxy);
});
test('changed or disabled proxy and drifting country block child launch', async () => {
  for (const mutation of [row => row.is_active = 0, row => row.proxy_url += '-changed']) {
    const f = fixture({ rows: [proxy(1)] }); const route = await f.routing.resolve('plus');
    mutation(f.rows[0]); let ran = false;
    await assert.rejects(f.routing.verifiedStart(route, () => { ran = true; })({}), /变更或停用/);
    assert.equal(ran, false);
  }
  const f = fixture({ rows: [proxy(1)], countries: ['PH', 'JP'] });
  const route = await f.routing.resolve('plus');
  await assert.rejects(f.routing.revalidate(route), /出口国家发生变化/);
});
test('policy updates use optimistic version checks, preserve audit and freeze accepted jobs', async () => {
  const f = fixture({ rows: [proxy(1)] }); const route = await f.routing.resolve('plus');
  await f.routing.savePolicy({ version: 1, plans: { ...DEFAULT_PLAN_ROUTES, plus: 'EG' } }, 'fixture@example.test');
  await assert.rejects(f.routing.savePolicy({ version: 1, plans: DEFAULT_PLAN_ROUTES }, 'other'), /已被更新/);
  const view = await f.routing.view();
  assert.equal(view.version, 2); assert.equal(view.auditCount, 1); assert.equal(view.billingAddressCountry, 'US');
  assert.equal(route.region, 'PH'); await f.routing.revalidate(route);
  await assert.rejects(f.routing.resolve('pro_5x'), /尚未配置/);
});
test('configuration races during selection fail before a route is accepted', async () => {
  let changed = false;
  const f = fixture({ rows: [proxy(1)], onProbe: async ({ routing }) => {
    if (!changed) { changed = true; await routing.savePolicy({ version: 1, plans: DEFAULT_PLAN_ROUTES }, 'fixture'); }
  } });
  await assert.rejects(f.routing.resolve('plus'), /配置已更新/);
  assert.ok(!f.calls.some(call => call[0] === 'usage'));
});
test('auxiliary storage and logging failures never block a verified route or mark it unhealthy', async () => {
  for (const failures of [['history-read'], ['history-write'], ['status-write'], ['usage-write'],
    ['history-read', 'history-write', 'status-write', 'usage-write', 'warning', 'start-log']]) {
    const f = fixture({ rows: [proxy(1)], failures });
    const route = await f.routing.resolve('plus');
    let started = false;
    await f.routing.verifiedStart(route, () => { started = true; })({ PROXY: route.proxy });
    if (failures.includes('history-read')) await f.routing.view();
    await setImmediate();
    assert.equal(started, true);
    assert.equal(f.calls.filter(call => call[0] === 'probe').length, 2);
    assert.ok(!f.calls.some(call => call[0] === 'check' && call[2] === false));
    assert.ok(f.warnings.length > 0);
    assert.doesNotMatch(JSON.stringify(f.warnings), /private|credentials|synthetic-secret/);
  }
});
test('required policy and pool reads still fail closed without probing or direct fallback', async () => {
  for (const failure of ['policy', 'pool-read', 'type-read', 'proxy-read']) {
    const f = fixture({ rows: [proxy(1)], failures: [failure] });
    await assert.rejects(f.routing.resolve('plus'), error => error.code === 'route_storage_unavailable');
    assert.ok(!f.calls.some(call => call[0] === 'probe' && !call[1]));
    assert.ok(!f.calls.some(call => call[0] === 'usage'));
  }
});
test('a failed live probe remains a failure even when failure records cannot be saved', async () => {
  const f = fixture({ rows: [proxy(1)], countries: ['error'], failures: ['history-write', 'status-write'] });
  await assert.rejects(f.routing.resolve('plus'), error => {
    assert.match(error.message, /未找到已核验/);
    assert.doesNotMatch(error.message, /private|credentials|synthetic-secret/); return true;
  });
  assert.ok(!f.calls.some(call => call[0] === 'usage'));
});
test('each new native outer attempt selects a fresh sticky route in the accepted task country', async () => {
  const f = fixture({ rows: [proxy(1), proxy(2)] });
  const first = await f.routing.resolve('plus');
  await f.routing.savePolicy({ version: 1, plans: { ...DEFAULT_PLAN_ROUTES, plus: 'EG' } }, 'fixture');
  f.rows[0].is_active = 0;
  const second = await f.routing.nextAttempt(first);
  assert.equal(second.region, 'PH'); assert.equal(second.currency, 'PHP');
  assert.equal(second.configVersion, first.configVersion);
  assert.equal(second.proxyId, 2); assert.notEqual(second.proxy, first.proxy);
  assert.equal(f.substitutions(), 3);
  let ran = false;
  await f.routing.verifiedStart(second, () => { ran = true; })({ PROXY: second.proxy });
  assert.equal(ran, true);
  const [initialWinner, initialBackup, ...nextProbes] = f.calls.filter(call => call[0] === 'probe').map(call => call[1]);
  assert.equal(initialWinner, first.proxy);
  assert.notEqual(initialBackup, second.proxy);
  assert.deepEqual(nextProbes, [second.proxy, second.proxy]);
});
test('migration is additive and idempotent without touching upstream payment tables', async () => {
  const sql = [];
  await migrateRechargeRouting({ async query(statement) { sql.push(statement); } });
  assert.equal(sql.length, 5);
  assert.match(sql[0], /^CREATE TABLE IF NOT EXISTS id_recharge_route_config/);
  assert.match(sql[1], /^CREATE TABLE IF NOT EXISTS id_recharge_proxy_checks/);
  assert.match(sql[2], /^CREATE TABLE IF NOT EXISTS id_recharge_proxy_country_labels/);
  assert.match(sql[2], /FOREIGN KEY \(proxy_id\) REFERENCES proxy_assets \(id\) ON DELETE CASCADE/);
  assert.match(sql[3], /^INSERT IGNORE INTO id_recharge_route_config/);
  assert.match(sql[4], /^CREATE TABLE IF NOT EXISTS id_recharge_proxy_stats/);
  // Deliberately no foreign key: the canary runs this migration on a synthetic
  // database that has no proxy_assets, and id_recharge_proxy_checks is keyed
  // the same way for the same reason.
  assert.doesNotMatch(sql[4], /FOREIGN KEY/);
  assert.ok(sql.every(statement => !/^(?:DROP|ALTER|DELETE|TRUNCATE)\b/.test(statement)));
});

const manualProxy = (id, label, enabled = 1) => ({ ...proxy(id, enabled, label),
  proxy_url: 'http://fixture-{session}:example@proxy.example.test:' + (9000 + id) });

test('manual selection ranks HTTP and SOCKS5 together, reuses the fastest session and never probes direct', async () => {
  const f = fixture({ rows: [manualProxy(1, 'PH'), manualProxy(2, 'PH'), manualProxy(3, 'EG'),
    proxy(4, 1, 'PH'), manualProxy(5, null), manualProxy(6, 'PH', 0)],
    measure: url => ({ ip: '1.1.1.1', countryCode: 'PH', latencyMs: url.startsWith('socks5h://') ? 4 : 40 }) });
  const options = await f.routing.manualOptions('plus');
  assert.deepEqual(options.choices.map(row => row.id), ['1', '2', '4']);
  assert.doesNotMatch(JSON.stringify(options), /example@|proxy\.example|fixture-/);
  const result = await f.routing.manualProbe('plus', 'auto');
  assert.equal(result.proxyId, 4);
  assert.equal(result.proxy, f.calls.find(row => row[1].endsWith(':1004'))[1]);
  assert.equal(new URL(result.proxy).protocol, 'socks5h:');
  assert.deepEqual(f.calls.map(call => call[0]), ['probe', 'probe', 'probe']);
  await f.routing.validateManual(result);
  assert.equal(f.substitutions(), 3);
  const empty = fixture();
  await assert.rejects(empty.routing.manualProbe('plus', 'auto'), /没有符合测速条件的线路/);
  assert.equal(empty.calls.length, 0);
});

test('manual routes accept all pool protocols and retain the source protocol and measured URL', async () => {
  const host = 'gateway.example.test';
  const schemes = ['http', 'https', 'socks', 'socks4', 'socks5', 'socks5h'];
  const expected = [`http://${host}:80`, `https://${host}:443`, `socks5h://${host}:1080`,
    `socks4://${host}:1080`, `socks5h://${host}:1080`, `socks5h://${host}:1080`];
  const pool = normalizeRechargeProxyInput(schemes.map(scheme => scheme.toUpperCase() + '://' + host));
  const rows = pool.proxies.map((proxy_url, i) => ({ ...manualProxy(i + 1, 'PH'), proxy_url }));
  const f = fixture({ rows, measure: url => ({
    ip: '8.8.8.8', countryCode: 'PH', latencyMs: url.startsWith('https://') ? 3 : 25
  }) });
  const { choices } = await f.routing.manualOptions('plus');
  assert.deepEqual(choices.map(choice => choice.protocol), schemes);
  assert.doesNotMatch(JSON.stringify(choices), /gateway|:\/\//);
  const fastest = await f.routing.manualProbe('plus', 'auto');
  assert.equal(fastest.protocol, 'https');
  assert.equal(fastest.proxy, expected[1]);
  assert.deepEqual(f.calls.map(call => call[1]).sort(), [...expected].sort());
  for (const [i, choice] of choices.entries()) {
    const route = await f.routing.manualProbe('plus', choice.id);
    assert.equal(route.protocol, schemes[i]);
    assert.equal(route.proxy, expected[i]);
    assert.equal(f.calls.at(-1)[1], route.proxy);
  }
});

test('manual HTTPS preserves TLS, nondefault ports and the exact measured provider session', async () => {
  const row = { ...manualProxy(1, 'PH'), proxy_url: 'https://qa-{session}:p%40ss@gateway.example.test:8443' };
  const f = fixture({ rows: [row], types: [[1, 'mobile']] });
  const route = await f.routing.manualProbe('plus', '1');
  assert.match(route.proxy, /^https:\/\/qa-synthetic-sticky-1:p%40ss@gateway\.example\.test:8443$/);
  assert.equal(f.calls[0][1], route.proxy);
  await f.routing.validateManual(route);
  assert.equal(f.substitutions(), 1);
});

test('manual HTTP and SOCKS dials pin validated public DNS without changing the proxy hostname', async () => {
  const url = 'https://synthetic:password@gateway.example.test:9443';
  const addresses = [{ address: '2001:4860::42', family: 6 }, { address: '8.8.4.4', family: 4 }];
  let calls = 0;
  const dial = await manualProxyDialOptions(url, { resolve: async (host, options) => {
    assert.equal(host, 'gateway.example.test.');
    assert.deepEqual(options, { all: true });
    calls++;
    return addresses;
  } });
  assert.equal(dial.lookup, dial.socketOptions.lookup);
  // HTTP/TLS and the SOCKS client both receive the same dial filter, while
  // the TLS implementation can read the original identity from the URL.
  for (const lookup of [dial.lookup, dial.socketOptions.lookup]) {
    lookup('gateway.example.test', { all: true }, (error, result) => {
      assert.ifError(error);
      assert.deepEqual(result, [addresses[1]]);
    });
    lookup('gateway.example.test', {}, (error, address, family) => {
      assert.ifError(error);
      assert.equal(address, '8.8.4.4');
      assert.equal(family, 4);
    });
    lookup('other.example.test', {}, error => assert.match(error.message, /主机不匹配/));
  }
  assert.equal(calls, 1);
});

test('manual DNS fails closed for a private answer, mixed answer set or private literal', async () => {
  const url = 'socks5h://gateway.example.test:1080';
  for (const [address, family] of [['127.0.0.1', 4], ['169.254.169.254', 4], ['192.0.0.9', 4],
    ['::1', 6], ['2002::1', 6], ['::ffff:192.168.0.1', 6], ['3fff::1', 6]]) {
    await assert.rejects(manualProxyDialOptions(url, { resolve: async () =>
      [{ address: '1.1.1.1', family: 4 }, { address, family }] }), /DNS 含不可用地址/);
  }
  await assert.rejects(manualProxyDialOptions('http://10.0.0.1:8080', { resolve: assert.fail }),
    /DNS 含不可用地址/);
  await assert.rejects(manualProxyDialOptions(url, { timeout: 5, resolve: () => new Promise(() => {}) }), /DNS 查询超时/);
});

test('SOCKS4 preserves the user ID and excludes an unusable configured password or unsupported protocol', async () => {
  const row = { ...manualProxy(1, 'PH'), proxy_url: 'socks4://qa-{session}@gateway.example.test:80' };
  const f = fixture({ rows: [row], types: [[1, 'mobile']] });
  const route = await f.routing.manualProbe('plus', 'auto');
  assert.equal(route.protocol, 'socks4');
  assert.equal(route.proxy, 'socks4://qa-synthetic-sticky-1@gateway.example.test:80');
  assert.equal(f.calls[0][1], route.proxy);
  assert.equal(f.substitutions(), 1);
  for (const url of ['socks4://qa:fixture-password@gateway.example.test', 'future://gateway.example.test:9000']) {
    const excluded = fixture({ rows: [{ ...row, proxy_url: url }] });
    assert.deepEqual((await excluded.routing.manualOptions('plus')).choices, []);
    await assert.rejects(excluded.routing.manualProbe('plus', 'auto'), /代理协议、认证方式/);
    assert.equal(excluded.calls.length, 0);
  }
});

test('manual SOCKS5 uses remote DNS and RFC 1929 byte lengths for both credentials', async () => {
  const makeRow = value => ({ ...manualProxy(1, 'PH'), proxy_url: value });
  const authority = '@gateway.example.test:80';
  for (const scheme of ['socks', 'socks5', 'socks5h']) {
    const username = 'é'.repeat(127) + ':';
    const password = '界'.repeat(85);
    const credentials = encodeURIComponent(username) + ':' + encodeURIComponent(password);
    const raw = scheme + '://' + credentials + authority;
    const f = fixture({ rows: [makeRow(raw)] });
    const result = await f.routing.manualProbe('plus', '1');
    assert.equal(result.proxy, 'socks5h://' + credentials + authority);
    assert.equal(f.calls[0][1], result.proxy);
    const unauth = fixture({ rows: [makeRow(scheme + '://gateway.example.test:1080')] });
    assert.equal((await unauth.routing.manualProbe('plus', '1')).proxy, 'socks5h://gateway.example.test:1080');
  }
  for (const value of ['socks5://gateway.example.test:0', 'socks5://:@gateway.example.test:1080',
    'socks5://user:@gateway.example.test:1080', 'socks5://:password@gateway.example.test:1080',
    'socks5://user:%00@gateway.example.test:1080', 'socks5://user:%zz@gateway.example.test:1080',
    'socks5://' + encodeURIComponent('é'.repeat(128)) + ':x' + authority,
    'socks5://u:' + 'a'.repeat(256) + authority, 'https://bad%3Aname:password@gateway.example.test',
    'socks5h://127.0.0.1:1080']) {
    const f = fixture({ rows: [makeRow(value)] });
    assert.equal((await f.routing.manualOptions('plus')).choices.length, 0);
    await assert.rejects(f.routing.manualProbe('plus', '1'), /所选线路测速未通过/);
    assert.equal(f.calls.length, 0);
  }
});

test('manual pool options include saved fixed-session rows, support single and automatic measurements, and preserve automatic recharge rules', async () => {
  const rows = Array.from({ length: 6 }, (_, index) => {
    const row = proxy(index + 1, 1, 'PH');
    if (index !== 3) row.proxy_url = row.proxy_url.replace('{session}', 'fixed-' + row.id);
    row.last_check_ok = 1;
    row.last_check_ip = '8.8.4.' + row.id;
    return row;
  });
  const types = rows.map(row => [row.id, row.id % 2 ? 'mobile' : 'dynamic_residential']);
  rows.push(proxy(7, 1, 'EG'), proxy(8, 0, 'PH'), { ...proxy(9), last_check_ok: 1, last_check_ip: '8.8.4.9' });
  const f = fixture({ rows, types, measure: url => ({ countryCode: 'PH', ip: '8.8.8.8',
    latencyMs: new URL(url).port === '1006' ? 3 : 22 }) });
  const { choices } = await f.routing.manualOptions('plus');
  assert.deepEqual(choices.map(choice => choice.id), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(choices.map(choice => choice.referenceIp), rows.slice(0, 6).map(row => row.last_check_ip));
  assert.equal(f.calls.length, 0);
  const fixed = await f.routing.manualProbe('plus', '2');
  assert.equal(fixed.proxyId, 2);
  assert.equal(fixed.ip, '8.8.8.8');
  assert.equal(fixed.proxy, rows[1].proxy_url.replace('socks5:', 'socks5h:'));
  assert.deepEqual(f.calls, [['probe', fixed.proxy]]);
  await f.routing.validateManual(fixed);
  const selected = await f.routing.manualProbe('plus', 'auto');
  assert.equal(selected.proxyId, 6);
  assert.equal(f.calls.length, 7);
  await f.routing.validateManual(selected);
  assert.equal(f.substitutions(), 1);
  const automatic = await f.routing.resolve('plus');
  assert.equal(automatic.proxyId, 6);
});

test('manual choice measures only requested row; mismatched country has no measured fallback', async () => {
  const rows = [manualProxy(1, 'PH'), manualProxy(2, 'PH')];
  const f = fixture({ rows, countries: ['EG', 'PH'] });
  await assert.rejects(f.routing.manualProbe('plus', '1'), /所选线路测速未通过/);
  assert.equal(f.calls.length, 1);
  assert(f.calls[0][1].endsWith(':9001'));
  const result = await f.routing.manualProbe('plus', '1');
  assert.equal(result.proxyId, 1);
  assert(f.calls.every(call => call[1].endsWith(':9001')));
});

test('manual auto considers unmarked candidates only after named country candidates fail', async () => {
  const f = fixture({ rows: [manualProxy(1, 'PH'), manualProxy(2, null)], countries: ['EG', 'PH'] });
  const route = await f.routing.manualProbe('plus', 'auto');
  assert.equal(route.proxyId, 2);
  assert.equal(f.calls.filter(c => c[0] === 'probe').length, 2);
  assert.equal((await f.routing.manualOptions('plus')).choices.length, 1);
  await f.routing.checkProxy(2); // An independent existing observation makes its IP available as a hint.
  assert.deepEqual((await f.routing.manualOptions('plus')).choices[1], {
    id: '2', name: '代理池 #2', countryCode: 'PH', protocol: 'http', referenceIp: '8.8.8.8'
  });
});

test('manual ticket configuration recheck catches plan, provider credential, type, country or enable changes', async () => {
  for (const field of ['country', 'url', 'type', 'enabled', 'policy']) {
    const f = fixture({ rows: [manualProxy(1, 'PH')], types: [[1, 'mobile']] });
    const selected = await f.routing.manualProbe('plus', 'auto');
    if (field === 'country') f.rows[0].label_country_code = 'EG';
    if (field === 'url') f.rows[0].proxy_url += '/';
    if (field === 'type') assert.equal((await f.request('PUT', '/proxies/1/type', {
      expectedProxyType: 'mobile', proxyType: 'dynamic_residential' })).statusCode, 200);
    if (field === 'enabled') f.rows[0].is_active = 0;
    if (field === 'policy') await f.routing.savePolicy({ version: 1, plans: { ...DEFAULT_PLAN_ROUTES, plus: 'EG' } }, 'fixture');
    await assert.rejects(f.routing.validateManual(selected), /已变更/);
  }
});

test('a challenged ChatGPT edge downgrades the pick to the CF trace instead of failing it', async () => {
  const f = fixture({ rows: [proxy(1, 1, 'PH')], measure(_url, _timeout, options) {
    if (options?.endpoint === 'chatgpt') throw Object.assign(new Error('challenge'), { code: 'probe_challenged' });
    return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: 40, endpoint: 'cloudflare' };
  } });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 1);
  assert.equal(route.endpoint, 'cloudflare');
  assert.equal(route.grade, 'B');
  assert.equal(f.calls.filter(call => call[0] === 'probe').length, 2);
});

test('a slow line that answers the ChatGPT edge outranks a fast line that only reached the CF trace', async () => {
  const f = fixture({ rows: [proxy(1, 1, 'PH'), proxy(2, 1, 'PH')], measure(_url, _timeout, options) {
    const id = Number(new URL(_url).port) - 1000;
    if (id === 1 && options?.endpoint === 'chatgpt')
      throw Object.assign(new Error('challenge'), { code: 'probe_challenged' });
    if (id === 1) return { ip: '1.1.1.1', countryCode: 'PH', latencyMs: 10, endpoint: 'cloudflare' };
    return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: 400, endpoint: 'chatgpt', http: 'http/2' };
  } });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 2);
  assert.equal(route.grade, 'A');
});

test('two probes of the same gateway returning different exits disqualify the line', async () => {
  let probes = 0;
  const f = fixture({ rows: [proxy(1, 1, 'PH')], stickyVerification: true, measure() {
    probes++;
    return { ip: probes === 1 ? '8.8.8.8' : '1.1.1.1', countryCode: 'PH', latencyMs: 10,
      endpoint: 'chatgpt', http: 'http/2' };
  } });
  await assert.rejects(f.routing.resolve('plus'), /未找到已核验/);
  assert.equal(f.stats.get(1).failCode, 'sticky_failed');
  assert.ok(!f.calls.some(call => call[0] === 'usage'));
});

test('a line that holds the same exit across both probes is accepted as a single primary', async () => {
  const f = fixture({ rows: [proxy(1, 1, 'PH')], stickyVerification: true, measure() {
    return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: 10, endpoint: 'chatgpt', http: 'http/2' };
  } });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 1);
  assert.equal(route.grade, 'A');
  assert.equal(f.calls.filter(call => call[0] === 'probe').length, 2);
});

test('selection probes all eligible proxies in the country and picks the fastest line while reusing its session', async () => {
  const f = fixture({ rows: Array.from({ length: 12 }, (_, index) => proxy(index + 1, 1, 'PH')),
    measure: url => {
      const id = Number(new URL(url).port) - 1000;
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id === 12 ? 5 : 100 + id,
        endpoint: 'chatgpt', http: 'http/2' };
    } });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 12);
  assert.equal(route.latencyMs, 5);
  assert.equal(f.calls.filter(call => call[0] === 'probe').length, 12);
  const launched = [];
  await f.routing.verifiedStart(route, env => { launched.push(env.PROXY); })({});
  assert.deepEqual(launched, [route.proxy]);
  assert.equal(f.substitutions(), 12, 'each proxy session is resolved once during probe and reused at launch');
});

test('a pool where all eligible proxies fail probes every candidate and fails closed', async () => {
  const f = fixture({ rows: Array.from({ length: 12 }, (_, index) => proxy(index + 1, 1, 'PH')),
    countries: ['JP'] });
  await assert.rejects(f.routing.resolve('plus'), /未找到已核验/);
  assert.equal(f.calls.filter(call => call[0] === 'probe').length, 12);
});

test('faster latency outranks higher historical success rate within the same grade', async () => {
  const f = fixture({ rows: [proxy(1, 1, 'PH'), proxy(2, 1, 'PH')],
    seedStats: [[1, { success: 1, fail: 9 }], [2, { success: 9, fail: 1 }]],
    measure: url => {
      const id = Number(new URL(url).port) - 1000;
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id === 1 ? 10 : 80,
        endpoint: 'chatgpt', http: 'http/2' };
    } });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 1);
});

test('measured success rate breaks a tie between two equally graded lines', async () => {
  const f = fixture({ rows: [proxy(1, 1, 'PH'), proxy(2, 1, 'PH')],
    seedStats: [[1, { success: 1, fail: 9 }], [2, { success: 9, fail: 1 }]],
    measure: () => ({ ip: '8.8.8.8', countryCode: 'PH', latencyMs: 10 }) });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 2);
});

test('the line that just failed is excluded from the next outer attempt', async () => {
  const f = fixture({ rows: [proxy(1, 1, 'PH'), proxy(2, 1, 'PH')] });
  const first = await f.routing.resolve('plus');
  const second = await f.routing.nextAttempt(first);
  assert.equal(second.region, first.region);
  assert.notEqual(second.proxyId, first.proxyId);
});

test('the trace parser keeps the endpoint, edge and protocol it measured', () => {
  const body = 'ip=8.8.8.8\nloc=PH\ncolo=MNL\nhttp=http/2\nwarp=off\n';
  assert.deepEqual(parseExitTrace(body, 'chatgpt'), { ip: '8.8.8.8', countryCode: 'PH',
    source: 'Cloudflare trace', endpoint: 'chatgpt', colo: 'MNL', http: 'http/2', warp: 'off' });
  assert.equal(parseExitTrace(body).endpoint, 'cloudflare');
  assert.throws(() => parseExitTrace('<html>challenge</html>', 'chatgpt'));
});

test('cold-start network timeout wave retries once with reused sessions and logs sanitized failure details', async () => {
  const seenUrls = new Map();
  let waveFailuresRemaining = 4; // 2 proxies * (chatgpt + cloudflare fallback) in wave 1
  const fallbackTimeouts = [];
  const f = fixture({
    rows: [proxy(1, 1, 'PH'), proxy(2, 1, 'PH')],
    measure(url, timeout, options) {
      const id = Number(new URL(url).port) - 1000;
      const list = seenUrls.get(id) ?? [];
      list.push(url);
      seenUrls.set(id, list);
      if (options?.endpoint === 'cloudflare') fallbackTimeouts.push(timeout);
      if (waveFailuresRemaining > 0) {
        waveFailuresRemaining--;
        throw new Error('socks5://private-user:private-password@cold-timeout');
      }
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id === 2 ? 120 : 280,
        endpoint: 'chatgpt', http: 'http/2' };
    }
  });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 2);
  assert.equal(f.substitutions(), 2, 'cold-start retry reuses the same resolved proxy sessions');
  assert.ok(seenUrls.get(1).every(url => url === seenUrls.get(1)[0]));
  assert.ok(seenUrls.get(2).every(url => url === seenUrls.get(2)[0]));
  assert.ok(fallbackTimeouts.every(timeout => timeout === 3500), 'CF fallback uses 3500ms budget');
  assert.ok(f.warnings.some(message => /自动复测 1 次/.test(message)));

  const failed = fixture({ rows: [proxy(1, 1, 'PH')], countries: ['error'] });
  await assert.rejects(failed.routing.resolve('plus'), /未找到已核验/);
  assert.ok(failed.warnings.some(message => /套餐选路失败 plan=plus code=recharge_route_unavailable/.test(message)));
  assert.doesNotMatch(JSON.stringify(failed.warnings), /private-|synthetic-secret/);
});

test('direct mode skips non-empty proxy pool, checks local exit country, and persists across plan edits', async () => {
  const probed = [];
  let localCountry = 'PH';
  const f = fixture({
    rows: [
      { id: 1, proxy_url: 'socks5://user:pass@proxy1.example.test:1080', is_active: 1, label_country_code: 'PH' },
      { id: 2, proxy_url: 'socks5://user:pass@proxy2.example.test:1080', is_active: 1, label_country_code: 'EG' }
    ],
    measure(proxy) {
      probed.push(proxy);
      return { ip: '124.217.56.33', countryCode: localCountry, source: 'Cloudflare trace', endpoint: 'chatgpt', http: 'http/2', latencyMs: 120 };
    }
  });
  const initialView = await f.routing.view();
  assert.equal(initialView.routeMode, 'pool');
  assert.equal(initialView.localFallback, 'empty_pool_only');

  await assert.rejects(
    f.routing.savePolicy({ version: 1, plans: DEFAULT_PLAN_ROUTES, mode: 'invalid' }, 'admin'),
    /线路模式/
  );

  await f.routing.savePolicy({ version: 1, plans: DEFAULT_PLAN_ROUTES, mode: 'direct' }, 'admin');
  const directView = await f.routing.view();
  assert.equal(directView.routeMode, 'direct');
  assert.equal(directView.localFallback, 'direct_enabled');

  // Plan-only update preserves direct mode.
  await f.routing.savePolicy({ version: 2, plans: { ...DEFAULT_PLAN_ROUTES, pro100: 'PH' } }, 'admin');
  assert.equal((await f.routing.view()).routeMode, 'direct');

  // Resolve uses direct exit without touching proxy pool entries.
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 0);
  assert.equal(route.proxy, '');
  assert.equal(route.routeMode, 'direct');
  assert.equal(route.countryCode, 'PH');
  assert.deepEqual(probed, [''], 'must only probe direct exit, skipping pool proxies');

  // verifiedStart succeeds in direct mode even with non-empty proxy pool.
  let launchedProxy = 'unset';
  await f.routing.verifiedStart(route, env => { launchedProxy = env.PROXY; })({ PROXY: 'stale' });
  assert.equal(launchedProxy, '');

  // Mismatched local country rejects cleanly with actionable hint.
  localCountry = 'US';
  await assert.rejects(f.routing.resolve('plus'), /本机直连出口为 US，套餐要求 PH/);

  // Switching mode back to pool invalidates an already-resolved direct route on revalidate.
  localCountry = 'PH';
  await f.routing.savePolicy({ version: 3, plans: DEFAULT_PLAN_ROUTES, mode: 'pool' }, 'admin');
  await assert.rejects(f.routing.verifiedStart(route, () => assert.fail('must not launch'))({}), /线路模式已切换/);
});

test('throughput verification demotes low-latency throttled lines, includes diverse proxy types, and reuses sessions', async () => {
  const rows = Array.from({ length: 8 }, (_, index) => proxy(index + 1, 1, 'PH'));
  const types = [
    ...Array.from({ length: 7 }, (_, index) => [index + 1, 'mobile']),
    [8, 'dynamic_residential']
  ];
  const traceUrlById = new Map();
  const throughputUrlById = new Map();
  const f = fixture({
    rows,
    types,
    measure(url) {
      const id = Number(new URL(url).port) - 1000;
      traceUrlById.set(id, url);
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id * 100, endpoint: 'chatgpt', http: 'http/2' };
    },
    async throughputProbe(url) {
      const id = Number(new URL(url).port) - 1000;
      throughputUrlById.set(id, url);
      if (id === 1) return { ok: false, challenged: false, timedOut: true, bytes: 42000, elapsedMs: 5000, speedKbps: 19 };
      if (id === 8) return { ok: true, challenged: false, timedOut: false, bytes: 196608, elapsedMs: 850, speedKbps: 1050 };
      return { ok: true, challenged: false, timedOut: false, bytes: 196608, elapsedMs: 1400 + id * 100, speedKbps: 350 };
    }
  });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 8, 'diverse dynamic_residential candidate #8 beats slower mobile candidates');
  assert.equal(route.throughputMs, 850);
  assert.equal(route.throughputKbps, 1050);
  assert.equal(throughputUrlById.get(8), traceUrlById.get(8), 'throughput probe reuses exact trace-resolved session');
  assert.equal(throughputUrlById.get(1), traceUrlById.get(1));
  assert.equal(f.substitutions(), 8, 'sessions are substituted once, never regenerated');
  assert.match(f.routing.describe(route), /page_ms=850 speed_kbps=1050/);
  await setImmediate();
  assert.equal(f.stats.get(1)?.failCode, 'slow_throughput');
  assert.ok(f.warnings.some(msg => /线路 1 ChatGPT 页面吞吐不达标/.test(msg)));
  const launched = [];
  await f.routing.verifiedStart(route, env => { launched.push(env.PROXY); })({});
  assert.deepEqual(launched, [traceUrlById.get(8)]);
  assert.ok(f.starts.some(msg => /page_ms=850 speed_kbps=1050/.test(msg)));
});

test('throughput verification runs batch 2 when batch 1 stalls and fails safe on CF challenge', async () => {
  const rows = Array.from({ length: 8 }, (_, index) => proxy(index + 1, 1, 'PH'));
  const probedIds = [];
  const f = fixture({
    rows,
    measure(url) {
      const id = Number(new URL(url).port) - 1000;
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id * 50, endpoint: 'chatgpt', http: 'http/2' };
    },
    async throughputProbe(url) {
      const id = Number(new URL(url).port) - 1000;
      probedIds.push(id);
      if (id <= 6) return { ok: false, challenged: false, timedOut: true, bytes: 30000, elapsedMs: 5000, speedKbps: 15 };
      return { ok: true, challenged: false, timedOut: false, bytes: 196608, elapsedMs: 1100, speedKbps: 720 };
    }
  });
  const route = await f.routing.resolve('plus');
  assert.equal(route.proxyId, 7, 'batch 2 finds fast candidate #7 after all 6 batch-1 lines stall');
  assert.equal(probedIds.length, 8);

  // If all lines are challenged (403) vs stalled, challenged lines stay ahead of stalled lines without throwing.
  const f2 = fixture({
    rows: [proxy(1, 1, 'PH'), proxy(2, 1, 'PH')],
    measure(url) {
      const id = Number(new URL(url).port) - 1000;
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id * 50, endpoint: 'chatgpt', http: 'http/2' };
    },
    async throughputProbe(url) {
      const id = Number(new URL(url).port) - 1000;
      if (id === 1) return { ok: false, challenged: false, timedOut: true, bytes: 20000, elapsedMs: 5000, speedKbps: 10 };
      return { ok: false, challenged: true, timedOut: false, bytes: 0, elapsedMs: 600, speedKbps: 0 };
    }
  });
  const fallbackRoute = await f2.routing.resolve('plus');
  assert.equal(fallbackRoute.proxyId, 2, 'challenged line ranks ahead of stalled line');

  // Manual auto probe uses throughput ranking without mutating shared stats.
  const f3 = fixture({
    rows: [manualProxy(1, 'PH'), manualProxy(2, 'PH')],
    measure(url) {
      const id = Number(new URL(url).port) - 9000;
      return { ip: '8.8.8.8', countryCode: 'PH', latencyMs: id * 50, endpoint: 'chatgpt', http: 'http/2' };
    },
    async throughputProbe(url) {
      const id = Number(new URL(url).port) - 9000;
      if (id === 1) return { ok: false, challenged: false, timedOut: true, bytes: 10000, elapsedMs: 5000, speedKbps: 5 };
      return { ok: true, challenged: false, timedOut: false, bytes: 196608, elapsedMs: 900, speedKbps: 800 };
    }
  });
  const manualRoute = await f3.routing.manualProbe('plus', 'auto');
  assert.equal(manualRoute.proxyId, 2);
  await setImmediate();
  assert.equal(f3.stats.size, 0, 'manual probe does not write shared proxy stats');
});
