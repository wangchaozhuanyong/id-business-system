import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { interceptDesign, origin, settle } from './helpers/offline-design.mjs';

const cdkRoute = '#/online-recharge/cdks';
const chatRoute = '#/online-recharge/chatgpt';
const apiRoot = origin + '/integrations/codexdaichong/api/';
const listApi = apiRoot + 'admin/cdks';
const activeRegion = '#main > [data-page-region]:not([hidden])';
const activeFrame = activeRegion + ' iframe:not([hidden])';

async function openCdks(t, { changeEvents = false } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await interceptDesign(context, {
    actor: { id: 'cdk-reviewer', name: 'CDK 验收', role: 'super' },
    localFixtures: {}, localAuthUi: true, changeEvents
  });
  if (changeEvents) {
    await context.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (new URL(String(url), location.href).pathname !== '/api/local/change-events') return fetch(url, options);
        const stream = new ReadableStream({ start(controller) {
          const emit = (event, version) => {
            const payload = JSON.stringify({ schema: 1, versions: { 'recharge-codes': String(version) } });
            controller.enqueue(new TextEncoder().encode('event: ' + event + '\ndata: ' + payload + '\n\n'));
          };
          emit('snapshot', 1);
          window.emitCdkChange = version => emit('change', version);
        } });
        return Promise.resolve(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }));
      };
    });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  if (changeEvents) await page.clock.install();
  const requests = [];
  page.on('request', request => {
    if (request.url().startsWith(apiRoot)) {
      requests.push(request.method() + ' ' + new URL(request.url()).pathname.slice(new URL(apiRoot).pathname.length));
    }
  });
  const list = { status: 200, code: 'OFFLINE-CDK-INITIAL', gate: null };
  await context.route(listApi, async route => {
    if (list.gate) await list.gate.promise;
    return route.fulfill({
      status: list.status,
      json: list.status === 200 ? [{ code: list.code, plan_type: 'plus', status: 'unused' }]
        : { success: false, message: list.status === 403 ? '当前账号无权读取激活码' : '激活码列表暂不可用' }
    });
  });
  await page.goto(origin + '/' + cdkRoute);
  const frame = page.frameLocator(activeFrame);
  const row = code => frame.locator('#cdk_body').getByText(code, { exact: true });
  await row(list.code).waitFor();
  return { page, frame, row, list, requests };
}

async function go(page, route) {
  await page.evaluate(route => { location.hash = route; }, route);
  await page.locator(activeRegion + '[data-page-region="' + route.slice(2) + '"]').waitFor();
  if (route === chatRoute) await page.frameLocator(activeFrame).locator('#queryInput').waitFor();
}

test('CDK 首开、手动刷新和版本通知只读取当前列表，保留当前表单', { timeout: 20000 }, async t => {
  const { page, frame, row, list, requests } = await openCdks(t, { changeEvents: true });
  // The general admin dashboard schedules its next read after three seconds.
  await page.clock.fastForward(3500);
  await settle(page);
  assert.deepEqual(requests, ['GET admin/session', 'GET admin/cdks']);
  const count = frame.locator('#cdk_count');
  await count.fill('7');
  const document = await page.locator(activeFrame).evaluateHandle(node => node.contentDocument);
  requests.length = 0;
  list.code = 'OFFLINE-CDK-REFRESH';
  await frame.locator('#cdks').getByRole('button', { name: '刷新', exact: true }).click();
  await row(list.code).waitFor();
  assert.deepEqual(requests, ['GET admin/cdks']);

  requests.length = 0;
  list.code = 'OFFLINE-CDK-SYNC';
  await page.waitForFunction(() => window.IDChangeSync?.status().connected);
  await page.evaluate(() => window.emitCdkChange(2));
  await page.waitForFunction(() => window.IDChangeSync.status().changes === 1);
  await row(list.code).waitFor();
  await settle(page);
  assert.equal(await count.inputValue(), '7');
  assert.equal(await page.locator(activeFrame).evaluate((node, original) => node.contentDocument === original, document), true);
  assert.deepEqual(requests, ['GET admin/cdks']);

  await go(page, chatRoute);
  requests.length = 0;
  list.code = 'OFFLINE-CDK-WHILE-HIDDEN';
  await page.evaluate(() => window.emitCdkChange(3));
  await page.waitForFunction(() => {
    const sync = window.IDChangeSync.status();
    return sync.changes === 2 && sync.pending === 0 && !sync.refreshing;
  });
  await settle(page);
  assert.equal(requests.includes('GET admin/cdks'), false);
  await go(page, cdkRoute);
  await row(list.code).waitFor();
  assert.equal(requests.filter(read => read === 'GET admin/cdks').length, 1);

  list.status = 403;
  await Promise.all([page.waitForResponse(listApi), page.evaluate(() => window.emitCdkChange(4))]);
  await page.locator(activeRegion).getByText(/无权|没有.*权限/).first().waitFor();
  assert.equal(await row(list.code).isVisible(), false);
});

test('CDK 回访时隐藏旧码直到列表再次授权，失去敏感权限后保持隐藏', { timeout: 20000 }, async t => {
  const { page, frame, row, list } = await openCdks(t);
  const original = await page.locator(activeFrame).evaluateHandle(node => node.contentDocument);
  await frame.locator('#cdk_search').fill('OFFLINE-CDK');
  const initial = list.code;
  await go(page, chatRoute);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  list.gate = gate;
  list.code = 'OFFLINE-CDK-RECHECKED';
  await Promise.all([page.waitForRequest(listApi), go(page, cdkRoute)]);
  assert.equal(await row(initial).isVisible(), false);
  gate.resolve();
  await row(list.code).waitFor();
  assert.equal(await frame.locator('#cdk_search').inputValue(), 'OFFLINE-CDK');
  assert.equal(await page.locator(activeFrame).evaluate((node, doc) => node.contentDocument === doc, original), true);
  await go(page, chatRoute);
  // The service-status endpoint still authorizes ordinary admin views after sensitive access is revoked.
  list.status = 403;
  await Promise.all([page.waitForResponse(listApi), go(page, cdkRoute)]);
  await page.locator(activeRegion).getByText(/无权|没有.*权限/).first().waitFor();
  assert.equal(await row(list.code).isVisible(), false);
  assert.equal(await frame.locator('#cdk_count').isVisible(), false);
});

test('CDK 回访列表暂不可用时隐藏原内容，重试成功后恢复原文档和草稿', { timeout: 20000 }, async t => {
  const { page, frame, row, list } = await openCdks(t);
  const original = await page.locator(activeFrame).evaluateHandle(node => node.contentDocument);
  await frame.locator('#cdk_count').fill('11');
  await frame.locator('#cdk_plan_type').selectOption('pro200');
  await go(page, chatRoute);
  list.status = 503;
  await Promise.all([page.waitForResponse(listApi), go(page, cdkRoute)]);
  const retry = page.locator(activeRegion).getByRole('button', { name: '重新检查服务' });
  await retry.waitFor();
  assert.equal(await row(list.code).isVisible(), false);
  list.status = 200;
  list.code = 'OFFLINE-CDK-RECOVERED';
  await Promise.all([page.waitForResponse(listApi), retry.click()]);
  await row(list.code).waitFor();
  assert.equal(await frame.locator('#cdk_count').inputValue(), '11');
  assert.equal(await frame.locator('#cdk_plan_type').inputValue(), 'pro200');
  assert.equal(await page.locator(activeFrame).evaluate((node, doc) => node.contentDocument === doc, original), true);
});
