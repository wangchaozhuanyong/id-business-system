import { statfs } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { beijingDay, monitorPath, normalizeRechargeRuntimeProbe, orderReaderReviewReasons } from './monitoring-policy.mjs';
import { projectRechargeMonitoring } from './monitoring-recharge.mjs';
import { readBackupMonitorReceipt, readSheetsSyncStatus, readWorkerReceipt } from './monitoring-worker-receipts.mjs';
import { buildProxyReadiness } from './command-center.mjs';
import { managedMailboxQueryRoute, storefrontMailboxQueryRoute } from './tools/mailbox-pool.mjs';

const minute = 60_000;
const day = 24 * 60 * minute;
const ammoCheckInterval = 30 * minute;
const orderSyncTimeout = 10 * minute;
const mailboxPaths = new Set([managedMailboxQueryRoute, storefrontMailboxQueryRoute, '/api/local/apple-relay/public-query']);
const privateReads = new Set(['/api/local/saved-totp/secret', '/api/local/subscription-card-reveal',
  '/api/local/subscription-card-copy']);

function counter(map, at) {
  const cutoff = Math.floor(at / minute);
  if (!map.has(cutoff)) map.set(cutoff, { total: 0, failures: 0 });
  for (const key of map.keys()) if (key < cutoff - 9) map.delete(key);
  return map.get(cutoff);
}
function counts(map, at, length = 10) {
  const cutoff = Math.floor(at / minute) - length + 1;
  const total = { total: 0, failures: 0 };
  for (const [key, row] of map) if (key >= cutoff) {
    total.total += row.total;
    total.failures += row.failures;
  }
  return total;
}

export function createMonitoringSources({ monitor, databasePath, externalProbe = false, runtimeProbe, rechargeClient,
  getFinance, syncEnabled, syncViaEvents = false, workerReceiptDirectory, backupReceiptDirectory, clock = Date.now,
  readDisk = statfs, readReceipt = readWorkerReceipt, readBackupReceipt = readBackupMonitorReceipt,
  readSheetsReceipt, onResourceSample, readOrderPending }) {
  const startedAt = clock();
  const dataDirectory = dirname(databasePath);
  const workerReports = typeof workerReceiptDirectory === 'string' && isAbsolute(workerReceiptDirectory) &&
    resolve(workerReceiptDirectory) !== resolve(dataDirectory);
  const backupReports = typeof backupReceiptDirectory === 'string' && isAbsolute(backupReceiptDirectory) &&
    resolve(backupReceiptDirectory) !== resolve(dataDirectory);
  const api = new Map(), mailbox = new Map(), logins = new Map(), privateAccess = new Map();
  const refusals = new Map();
  let orderSync = { failures: 0, at: null, lastSuccessAt: null };
  let mailboxSuccess = null, mailboxFailure = null;
  let adminSources = { sources: [], externalProbe: null };
  let orderReader = { state: 'waiting', at: startedAt };
  let timer, deliveryTimer, active = false, closed = false;
  let lastDigest;
  let lastAmmoCheckAt = 0;
  let cachedAmmoSamples = [];

  function recordHttp(path, status, actor) {
    const now = clock();
    if (path.startsWith('/api/local/') && path !== monitorPath && (status < 400 || status >= 500)) {
      const row = counter(api, now);
      row.total++;
      if (status >= 500) row.failures++;
    }
    if (mailboxPaths.has(path) && (status < 400 || status >= 500)) {
      if (status >= 500) mailboxFailure = now;
      else if (status >= 200 && status < 300) mailboxSuccess = now;
      const row = counter(mailbox, now);
      row.total++;
      if (status >= 500) row.failures++;
    }
    if (actor && status >= 200 && status < 300 && (privateReads.has(path) ||
        /^\/integrations\/codexdaichong\/api\/admin\/(?:sessions\/[a-zA-Z0-9_-]+|cards)(?:\/)?$/.test(path))) {
      if (privateAccess.size < 1000 || privateAccess.has(actor.id)) {
        if (!privateAccess.has(actor.id)) privateAccess.set(actor.id, new Map());
        counter(privateAccess.get(actor.id), now).total++;
      }
    }
  }

  function recordAuth(event) {
    const now = clock();
    if (event.kind === 'admin_access') {
      try { monitor.observe([{ code: 'admin_access', scope: randomUUID(), status: 'bad' }]); } catch {}
      return;
    }
    const bucket = counter(logins, now);
    bucket.total++;
    if (event.kind === 'limited') bucket.failures++;
    bucket.accounts ??= new Map();
    if (event.accountKey && (bucket.accounts.size < 2000 || bucket.accounts.has(event.accountKey)))
      bucket.accounts.set(event.accountKey, (bucket.accounts.get(event.accountKey) ?? 0) + 1);
  }

  function recordRecharge(outcome) {
    if (!['recharge_cards', 'recharge_route'].includes(outcome)) return;
    if (outcome === 'recharge_cards' && monitor.legacyStatus().phase !== 'managed') return;
    const now = clock();
    const window = Math.floor(now / (15 * minute));
    const previous = refusals.get(outcome);
    refusals.set(outcome, { code: outcome, scope: 'window-' + window, status: 'bad',
      count: previous?.window === window ? previous.count + 1 : 1, at: now, window });
  }

  function recordOrderSync(success) {
    const at = clock();
    orderSync = { failures: success ? 0 : orderSync.failures + 1, at,
      lastSuccessAt: success ? at : orderSync.lastSuccessAt };
  }

  function recordOrderSyncReader(state, detail) {
    const reason = state === 'review' && Object.hasOwn(orderReaderReviewReasons, detail) ? detail : undefined;
    if (state === 'connected' || orderReader.state !== state || orderReader.reason !== reason)
      orderReader = { state, reason, at: clock() };
  }

  function orderSyncSample(now, orderPending, ledgerUnavailable) {
    const sample = (status, reason, count = orderSync.failures) => ({ code: 'order_sync', status, count, reason });
    if (!syncEnabled) return sample('disabled', 'sync_disabled');
    if (syncViaEvents) {
      if (orderReader.state === 'review') return sample('bad', orderReader.reason || 'sync_reader_review');
      if (now - orderReader.at > orderSyncTimeout) return sample('bad', 'sync_reader_stale');
    }
    if (orderSync.failures >= 3) return sample('bad', 'sync_failed');
    const lastFailureAt = Math.max(orderSync.failures ? orderSync.at : 0, orderPending?.lastTechnicalFailureAt || 0);
    if (lastFailureAt && now - lastFailureAt > orderSyncTimeout)
      return sample('bad', 'sync_readback_stale', orderSync.failures || null);
    if (ledgerUnavailable) return sample('unknown', 'sync_ledger_unavailable');
    if (!syncViaEvents && !orderSync.at && !orderPending?.technicalPending) return sample('unknown', 'sync_missing');
    if (!syncViaEvents && orderSync.at && now - orderSync.at > orderSyncTimeout)
      return sample('bad', 'sync_stale');
    if (syncViaEvents && orderReader.state !== 'connected') return sample('unknown', 'sync_reader_waiting');
    if (orderSync.failures) return sample('unknown', 'recovering');
    if (orderPending?.technicalPending > 0) return sample('unknown', 'sync_readback_pending');
    return sample('ok', syncViaEvents ? 'sync_reader_active' : undefined);
  }

  function usageSamples(now) {
    const apiWindow = counts(api, now);
    const mailboxWindow = counts(mailbox, now);
    const accounts = new Map();
    for (const [bucket, row] of logins) if (bucket >= Math.floor(now / minute) - 4) {
      for (const [key, count] of row.accounts ?? []) accounts.set(key, (accounts.get(key) ?? 0) + count);
    }
    const attempts = counts(logins, now, 5);
    const maxAttempts = Math.max(0, ...accounts.values());
    const access = Math.max(0, ...[...privateAccess.values()].map(window => counts(window, now).total));
    for (const [id, window] of privateAccess) if (!counts(window, now).total) privateAccess.delete(id);
    return [
      { code: 'api_errors', status: apiWindow.total < 50 ? 'unknown' :
        apiWindow.failures >= 5 && apiWindow.failures / apiWindow.total >= 0.05 ? 'bad' : 'ok', count: apiWindow.failures,
      reason: apiWindow.total < 50 ? 'insufficient_requests' : undefined },
      { code: 'mailbox', status: mailboxWindow.failures >= 3 ? 'bad' :
        mailboxWindow.total - mailboxWindow.failures >= 2 && mailboxWindow.failures === 0 ? 'ok' : 'unknown', count: mailboxWindow.failures,
      reason: mailboxWindow.failures < 3 && (mailboxWindow.failures || mailboxWindow.total < 2) ? 'mailbox_samples' : undefined },
      { code: 'login_abuse', status: maxAttempts >= 5 || attempts.failures >= 12 ? 'bad' : 'ok',
        count: maxAttempts >= 5 ? maxAttempts : attempts.failures },
      { code: 'sensitive_reads', status: access >= 20 ? 'bad' : 'ok', count: access }
    ];
  }

  async function background(now) {
    const results = await Promise.allSettled([
      readDisk(dataDirectory), workerReports && !backupReports && readReceipt(workerReceiptDirectory, 'backup'),
      readSheetsSyncStatus({
        workerDirectory: workerReports ? workerReceiptDirectory : undefined,
        collectorDirectory: backupReports ? backupReceiptDirectory : undefined,
        now, startedAt, readWorker: readReceipt, readCollector: readSheetsReceipt
      }),
      backupReports && readBackupReceipt(backupReceiptDirectory),
      syncEnabled && Promise.resolve().then(() => readOrderPending?.())
    ]);
    const [disk, backup, sheets, report, orderPending] = results.map(row => row.status === 'fulfilled' ? row.value : null);
    const { pending = null, oldestPendingAt = null, lastImportedAt = null,
      reviewPending = null, oldestReviewAt = null } = orderPending || {};
    const available = disk && disk.blocks > 0 ? Math.round(100 * disk.bavail / disk.blocks) : null;
    const job = (code, receipt, stale, configured = workerReports) => ({ code, status: !configured ? 'disabled' :
      !receipt || receipt.at > now + minute ? 'unknown' :
      receipt.integrityFailure || receipt.failures >= 3 || now - receipt.at > stale ? 'bad' :
        receipt.verifiedAt && receipt.failures === 0 ? 'ok' : 'unknown', count: receipt?.failures,
      reason: !configured ? 'receipt_disabled' : !receipt ? 'receipt_missing' :
        receipt.at > now + minute ? 'receipt_future' : receipt.integrityFailure ? 'integrity_failed' :
        now - receipt.at > stale ? 'receipt_stale' : !receipt.verifiedAt ? 'verification_missing' :
        receipt.failures > 0 && receipt.failures < 3 ? 'recovering' : undefined });
    const output = [
      { code: 'disk_space', status: available === null ? 'unknown' : available < 15 ? 'bad' : 'ok', count: available,
        reason: available === null ? 'disk_unavailable' : undefined },
      { code: 'sheets', status: sheets?.state === 'unconfigured' ? 'disabled' : sheets?.state === 'healthy' ? 'ok' :
        ['stale', 'failed'].includes(sheets?.state) ? 'bad' : 'unknown',
        count: sheets?.failures ?? undefined, reason: sheets?.reason },
      orderSyncSample(now, orderPending, results[4].status === 'rejected')
    ];
    if (!backupReports) {
      output.push(job('backup', backup, 20 * minute),
        { code: 'recharge_backup', status: 'disabled', reason: 'receipt_disabled' });
    } else if (!report || report.at > now + minute || now - report.at > 3 * minute) {
      for (const code of ['backup', 'recharge_backup'])
        output.push({ code, status: 'bad', reason: 'backup_collector_unavailable' });
    } else {
      const drive = report.drive;
      output.push(drive ? job('backup', drive, 20 * minute, true) :
        { code: 'backup', status: 'bad', reason: 'receipt_missing' });
      const mysql = report.mysql;
      const age = mysql && now - mysql.capturedAt;
      const reason = !report.mysqlTimerActive ? 'mysql_timer_inactive' :
        report.mysqlAttemptFailed && !report.mysqlAttemptDeferred ? 'mysql_attempt_failed' :
        !mysql ? 'receipt_missing' :
        mysql.verifiedAt > now + minute ? 'receipt_future' :
        age > 35 * minute ? 'mysql_backup_stale' :
        mysql.recoveryStatus === 'capture_failed' ? 'recovery_state_capture_failed' :
        mysql.recoveryStatus === 'missing' ? 'recovery_state_missing' :
        report.mysqlAttemptDeferred ? 'mysql_release_deferred' : undefined;
      output.push({ code: 'recharge_backup', status: reason === 'mysql_release_deferred' ? 'unknown' : reason ? 'bad' : 'ok',
        reason, completeAt: mysql?.completeAt, recoveryStage: mysql?.recoveryStage,
        count: mysql ? Math.max(0, Math.floor(age / minute)) : undefined });
    }
    let finance;
    try {
      finance = getFinance?.()?.read()?.data;
      const enabled = finance?.settings.enabled && finance.settings.provider !== 'disabled';
      output.push({ code: 'exchange_rates', status: !enabled ? 'disabled' : finance.state.failures >= 3 ? 'bad' :
        finance.state.failures === 0 && finance.state.lastSuccessAt ? 'ok' : 'unknown', count: finance?.state.failures,
        reason: !enabled ? 'rates_disabled' : finance.state.failures > 0 && finance.state.failures < 3 ? 'recovering' :
          !finance.state.lastSuccessAt && finance.state.failures < 3 ? 'rates_missing' : undefined });
    } catch { output.push({ code: 'exchange_rates', status: 'unknown', reason: 'rates_unavailable' }); }
    const status = code => output.find(row => row.code === code)?.status || 'unknown';
    const oldest = oldestPendingAt && now - oldestPendingAt >= 15 * minute;
    const orderState = status('order_sync');
    adminSources = { sources: [
      { key: 'orders', state: pending > 0 && orderState === 'ok' ? 'watch' : orderState,
        lastSuccessAt: orderSync.lastSuccessAt || lastImportedAt, pending, oldestPendingAt, reviewPending, oldestReviewAt,
        problem: orderState === 'bad' ? '最近的订单读取未完成' : oldest ? '有任务待处理超过 15 分钟' :
          pending > (reviewPending ?? 0) ? '有订单回执等待处理' : orderState === 'unknown' ? '等待来源确认' : '' },
      { key: 'rates', state: status('exchange_rates'), lastSuccessAt: Date.parse(finance?.state?.lastSuccessAt) || null,
        pending: null, problem: finance?.state?.failures > 0 ? '最近未能取得有效汇率' : '' },
      { key: 'mailbox', state: usageSamples(now).find(row => row.code === 'mailbox').status, lastSuccessAt: mailboxSuccess,
        pending: null, problem: mailboxFailure > (mailboxSuccess || 0) ? '最近一次邮箱查询未成功' : '' },
      { key: 'sheets', state: sheets?.state === 'retrying' ? 'watch' : status('sheets'),
        lastSuccessAt: sheets?.verifiedAt ?? null, pending: null,
        problem: sheets?.reason === 'receipt_stale' ? '最近没有收到同步结果' :
          sheets?.state === 'no_receipt' ? '等待收到首次同步结果' :
            ['failed', 'retrying'].includes(sheets?.state) ? '表格同步未完成' : '' }
    ], externalProbe: { at: monitor.probeAt() || null, state: !externalProbe ? 'disabled' :
      !monitor.probeAt() ? 'unknown' : now - monitor.probeAt() > 4 * minute ? 'stale' : 'connected' } };
    if (onResourceSample) void Promise.resolve().then(() => onResourceSample(available, report)).catch(() => {});
    return output;
  }

  async function checkRechargeRuntime() {
    const startedAt = performance.now();
    const probe = await Promise.resolve().then(runtimeProbe).catch(() => null);
    const code = 'recharge_runtime';
    if (probe?.ready) return { code, status: 'ok' };
    return { code, status: 'bad', runtimeProbe: normalizeRechargeRuntimeProbe(
      { reason: probe?.reason, durationMs: Math.round(performance.now() - startedAt) }, clock()) };
  }

  async function checkAmmoReadiness(now) {
    if (typeof rechargeClient?.readWorkspaceStock !== 'function' ||
        typeof rechargeClient?.readProxies !== 'function' ||
        typeof rechargeClient?.readRouting !== 'function') {
      return [];
    }
    if (lastAmmoCheckAt && now - lastAmmoCheckAt < ammoCheckInterval) {
      return cachedAmmoSamples;
    }
    lastAmmoCheckAt = now;
    const windowId = Math.floor(now / ammoCheckInterval);
    const [stockRes, proxiesRes, routingRes] = await Promise.allSettled([
      rechargeClient.readWorkspaceStock(),
      rechargeClient.readProxies(),
      rechargeClient.readRouting()
    ]);
    const samples = [];
    const stock = stockRes.status === 'fulfilled' ? stockRes.value : null;
    if (Array.isArray(stock?.plans) && monitor.legacyStatus().phase === 'managed') {
      const lowPlans = stock.plans.filter(row =>
        Number.isSafeInteger(row?.availableCards) &&
        (row.availableCards === 0 || (Number.isSafeInteger(row.remainingUses) && row.remainingUses < 3))
      );
      if (lowPlans.length > 0) {
        samples.push({
          code: 'recharge_cards',
          scope: 'ammo-cards-' + windowId,
          status: 'bad',
          count: lowPlans.length,
          reason: 'card_stock_low'
        });
      }
    }
    const proxies = proxiesRes.status === 'fulfilled' ? proxiesRes.value : null;
    const routing = routingRes.status === 'fulfilled' ? routingRes.value : null;
    if (proxies && routing) {
      const readiness = buildProxyReadiness(routing, proxies);
      const deadConfigured = readiness.routeMode === 'direct'
        ? []
        : readiness.countries.filter(c => c.usedByPlans.length > 0 && c.healthy === 0);
      if (deadConfigured.length > 0) {
        samples.push({
          code: 'recharge_route',
          scope: 'ammo-route-' + windowId,
          status: 'bad',
          count: deadConfigured.length,
          reason: 'route_proxies_down'
        });
      }
    }
    cachedAmmoSamples = samples;
    return samples;
  }

  async function recharge(now) {
    if (!runtimeProbe) return ['recharge_runtime', 'recharge_review', 'recharge_stuck', 'recharge_burst']
      .map(code => ({ code, status: 'disabled', reason: 'runtime_disabled' }));
    const [runtime, tasks, ammo] = await Promise.all([
      checkRechargeRuntime(),
      Promise.resolve().then(() => rechargeClient.get('/api/admin/task-logs?limit=200')).catch(() => null),
      checkAmmoReadiness(now).catch(() => [])
    ]);
    const result = [runtime, ...ammo];
    for (const code of ['recharge_cards', 'recharge_route']) {
      const row = refusals.get(code);
      if (row && now - row.at < 15 * minute) result.push(row);
    }
    if (!Array.isArray(tasks?.tasks)) return [...result,
      ...['recharge_review', 'recharge_stuck', 'recharge_burst']
        .map(code => ({ code, status: 'unknown', reason: 'tasks_unavailable' }))];
    const projection = projectRechargeMonitoring(tasks.tasks, now, monitor.legacyStatus().since);
    const output = [...result, ...projection.samples];
    const hasReviewReading = projection.samples.some(row => row.code === 'recharge_review');
    const noReading = { status: 'unknown', reason: projection.complete ? 'tasks_empty' : 'tasks_incomplete' };
    // This unscoped reading marks a completed scan. It carries no recovery evidence for a task.
    output.push({ code: 'recharge_review', ...(hasReviewReading ? { status: 'ok' } : noReading) });
    if (!projection.samples.some(row => row.code === 'recharge_stuck'))
      output.push({ code: 'recharge_stuck', ...noReading });
    const dayKey = beijingDay(now - day);
    if (projection.complete && lastDigest !== dayKey && new Date(now + 8 * 60 * minute).getUTCHours() >= 9) {
      const cohort = projection.rows.filter(row => beijingDay(row.createdAt) === dayKey);
      if (cohort.every(row => row.review || ['success', 'failed'].includes(row.status))) {
        output.push({ code: 'digest', scope: dayKey, status: 'bad', summary: {
          success: cohort.filter(row => row.status === 'success').length,
          failure: cohort.filter(row => row.status === 'failed').length,
          review: cohort.filter(row => row.review).length,
          open: monitor.activeCount()
        } });
      }
    }
    return output;
  }

  async function tick() {
    if (active || closed) return;
    active = true;
    try {
      const now = clock();
      const site = monitor.probeAt();
      const output = usageSamples(now);
      if (!externalProbe || now - (site || startedAt) > 4 * minute || !site)
        output.push({ code: 'external_probe', status: !externalProbe ? 'disabled' :
          now - (site || startedAt) > 4 * minute ? 'bad' : 'unknown',
          reason: !externalProbe ? 'probe_disabled' : now - (site || startedAt) > 4 * minute ? 'probe_stale' : 'probe_missing' });
      if (!externalProbe || !site) for (const code of ['public_site', 'tls_expiry'])
        output.push({ code, status: 'unknown', reason: !externalProbe ? 'probe_disabled' : 'probe_missing' });
      const results = await Promise.allSettled([background(now), recharge(now)]);
      for (const result of results) if (result.status === 'fulfilled') output.push(...result.value);
      if (closed) return;
      monitor.observe(output);
      lastDigest = output.find(item => item.code === 'digest')?.scope || lastDigest;
    } finally { active = false; }
  }

  return { recordHttp, recordAuth, recordRecharge, recordOrderSync, recordOrderSyncReader, tick, adminView: () => adminSources,
    start() {
      if (closed || timer) return;
      const collect = () => void tick().catch(() => {});
      collect();
      timer = setInterval(collect, minute);
      deliveryTimer = setInterval(() => void monitor.dispatch().catch(() => {}), 2000);
      timer.unref();
      deliveryTimer.unref();
    },
    close() { closed = true; clearInterval(timer); clearInterval(deliveryTimer); }
  };
}
