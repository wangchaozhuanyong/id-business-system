import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { interceptDesign, origin, settle } from './helpers/offline-design.mjs';

const proxyRoute = '#/online-recharge/proxies';
const chatRoute = '#/online-recharge/chatgpt';
const poolApi = origin + '/integrations/codexdaichong/api/admin/proxies';
const serviceStatus = origin + '/integrations/codexdaichong/status';
const activeRegion = '#main > [data-page-region]:not([hidden])';
const activeFrame = activeRegion + ' iframe:not([hidden])';
const savedHost = 'saved-line.example.test';
const successfulPool = { success: true, proxies: [
  { id: 23, is_active: true, protocol: 'http', proxy_url_masked: 'http://' + savedHost + ':8080' }
] };

async function workbench(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  await interceptDesign(context, {
    actor: { id: 'proxy-reviewer', name: '代理池验收', role: 'admin' },
    localFixtures: {}, localAuthUi: true
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  return { context, page, frame: page.frameLocator(activeFrame) };
}

async function go(page, route) {
  await page.evaluate(route => { location.hash = route; }, route);
  await page.locator(activeRegion + '[data-page-region="' + route.slice(2) + '"]').waitFor();
}

test('代理池回访保留当前输入，权限撤回后不再显示上一轮代理数据', { timeout: 20000 }, async t => {
  const { context, page, frame } = await workbench(t);
  let accessStatus = 200;
  await context.route(serviceStatus, route => route.fulfill(accessStatus === 200
    ? { json: { ready: true, admin: true } }
    : { status: accessStatus, json: { success: false } }));
  await context.route(poolApi, route => route.fulfill(accessStatus === 200 ? { json: successfulPool }
    : { status: 403, json: { success: false, message: '当前账号没有充值权限' } }));
  await page.goto(origin + '/' + proxyRoute);
  const row = frame.getByText(savedHost);
  const input = frame.locator('#proxy_add_input');
  await row.waitFor();
  await frame.locator('#proxy_add_country').selectOption('PH');
  await frame.locator('#proxy_add_type').selectOption('mobile');
  const draft = 'http://draft-only.example.test:8080';
  await input.fill(draft);
  await go(page, chatRoute);
  await frame.locator('#queryInput').waitFor();
  await go(page, proxyRoute);
  await row.waitFor();
  assert.equal(await input.inputValue(), draft);
  assert.equal(await frame.locator('#proxy_add_country').inputValue(), 'PH');
  assert.equal(await frame.locator('#proxy_add_type').inputValue(), 'mobile');

  await go(page, chatRoute);
  await frame.locator('#queryInput').waitFor();
  accessStatus = 503;
  await go(page, proxyRoute);
  const retry = page.locator(activeRegion).getByRole('button', { name: '重新检查服务' });
  await retry.waitFor();
  assert.equal(await input.isVisible(), false);
  accessStatus = 200;
  await retry.click();
  await input.waitFor();
  assert.equal(await input.inputValue(), draft);
  assert.equal(await frame.locator('#proxy_add_country').inputValue(), 'PH');
  assert.equal(await frame.locator('#proxy_add_type').inputValue(), 'mobile');
  await go(page, chatRoute);
  await frame.locator('#queryInput').waitFor();
  accessStatus = 403;
  await go(page, proxyRoute);
  await page.locator(activeRegion).getByText(/当前账号没有充值权限|当前账号无权/).first().waitFor();
  assert.equal(await row.isVisible(), false);
  assert.equal(await frame.getByRole('button', { name: '保存到代理池' }).isVisible(), false);
});

test('代理池旧请求的服务认证错误不清空 ChatGPT 草稿，统一登录失效仍锁定工作台', { timeout: 20000 }, async t => {
  const { context, page, frame } = await workbench(t);
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  let response = 'success';
  await context.route(poolApi, async route => {
    if (response === 'delayed-service-error') {
      await release.promise;
      return route.fulfill({ status: 401, json: { success: false, message: '服务认证无效' } });
    }
    if (response === 'expired') {
      return route.fulfill({ status: 401, json: { success: false, message: '请通过统一账号登录' } });
    }
    return route.fulfill({ json: successfulPool });
  });
  await page.goto(origin + '/' + proxyRoute);
  await frame.getByText(savedHost).waitFor();
  const refresh = frame.locator('#proxies').getByRole('button', { name: '刷新', exact: true });
  response = 'delayed-service-error';
  await Promise.all([page.waitForRequest(request => request.url() === poolApi), refresh.click()]);
  await go(page, chatRoute);
  const query = frame.locator('#queryInput');
  const draft = 'current-query-draft';
  await query.fill(draft);
  const verifiedSession = page.waitForResponse(r => r.url() === origin + '/api/local/auth/session');
  release.resolve();
  assert.equal((await (await verifiedSession).json()).actor.id, 'proxy-reviewer');
  await settle(page);
  assert.equal(new URL(page.url()).searchParams.has('auth_reason'), false);
  assert.equal(await query.inputValue(), draft);

  response = 'success';
  await go(page, proxyRoute);
  await frame.getByText(savedHost).waitFor();
  await context.route(origin + '/api/local/auth/session', route => route.fulfill({
    json: { configured: true, actor: null, reason: 'expired' }
  }));
  response = 'expired';
  await refresh.click();
  await page.waitForURL(url => url.searchParams.has('auth_reason'));
});

test('代理列表首次读取失败会显示错误，恢复后可以在原入口重试', { timeout: 20000 }, async t => {
  const { context, page, frame } = await workbench(t);
  let available = false;
  const error = '代理列表暂时无法读取';
  await context.route(poolApi, route => route.fulfill(available ? { json: successfulPool }
    : { status: 503, json: { success: false, message: error } }));
  await page.goto(origin + '/' + proxyRoute);
  const message = /代理.*(?:未能加载|读取失败|暂时无法读取|暂不可用|加载失败)/;
  const region = page.locator(activeRegion);
  // The host handles frame startup failures; the table can retry a failed list read in place.
  await Promise.any([
    region.getByText(message).first().waitFor(),
    frame.getByText(message).first().waitFor()
  ]);
  available = true;
  const hostRetry = region.getByRole('button', { name: /重新检查服务|重新读取|重试/ }).first();
  if (await hostRetry.isVisible()) await hostRetry.click();
  else await frame.locator('#proxies').getByRole('button', { name: /刷新|重试/ }).first().click();
  await frame.getByText(savedHost).waitFor();
  assert.equal(await frame.locator('#proxy_pool_body').getByText('加载中...').isVisible(), false);
});
