import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { interceptDesign, origin, settle, toggleDesignTheme } from './helpers/offline-design.mjs';

const mount = '/integrations/codexdaichong';
const api = origin + mount + '/api/';
const routes = { workspace: 'workspace/recharge', online: 'online-recharge/chatgpt' };
const region = '#main > [data-page-region]:not([hidden])';
const frameSelector = region + ' iframe:not([hidden])';
const marker = 'OFFLINE-RENEWAL-SAMPLE';
const session = JSON.stringify({ user: { email: 'renewal@example.test' }, accessToken: marker });
const output = process.env.ID_LAYOUT_QA_OUTPUT;

async function fixture(browser, role, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: width === 1440 ? 900 : 844 }, serviceWorkers: 'block' });
  const traffic = await interceptDesign(context, {
    actor: { id: 'renewal-' + role, role, name: '续费验收' }, localAuthUi: true,
    localFixtures: { 'auth/security': { passwordConfirmed: false, bound: true, requiredForExistingActions: true } }
  });
  const writes = [], errors = [], exposedUrls = [];
  let reply, expectedSession;
  await context.route(origin + mount + '/status', route => route.fulfill({ json: {
    ready: true, admin: ['super', 'admin'].includes(role)
  } }));
  await context.route(api + '**', async route => {
    const request = route.request();
    if (request.method() === 'GET' || request.method() === 'HEAD') return route.fallback();
    const resource = request.url().slice(api.length);
    writes.push(resource);
    if (reply && ['admin/subscription/cancel-auto-renew', 'admin/subscription/enable-auto-renew'].includes(resource)) {
      assert.equal(request.method(), 'POST');
      const payload = request.postDataJSON();
      assert.equal(payload.session, expectedSession);
      assert(Number.isFinite(payload.timezone_offset_min));
      return route.fulfill(await reply(resource));
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', request => {
    if (request.url().includes(marker)) exposedUrls.push(new URL(request.url()).pathname);
  });
  return { page, context, traffic, writes, errors, exposedUrls, respond(handler, submitted = session) {
    reply = handler;
    expectedSession = submitted;
  } };
}

async function openPage(page, entry) {
  await page.goto(origin + '/#/' + routes[entry]);
  const frame = page.frameLocator(frameSelector);
  const tab = entry === 'online'
    ? page.locator(region + ' [data-action="ops-integrated-view"][data-view="cancel_renewal"]')
    : frame.locator('.tab-nav [data-tab="renewal"]');
  await tab.click();
  const form = frame.locator((entry === 'online' ? '#cancel_renewal' : '#workspaceRenewal') + ' .renewal-management');
  await form.waitFor();
  return { form, frame };
}

test('两个续费入口的权限、动作和数据范围一致', { timeout: 90_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const role of ['employee', 'admin', 'super']) await t.test(role, async t => {
    const f = await fixture(browser, role);
    t.after(() => f.context.close());
    if (role === 'employee') {
      for (const route of Object.values(routes)) {
        await f.page.goto(origin + '/#/' + route);
        await f.page.locator('#main').waitFor();
        await settle(f.page);
        assert.equal(await f.page.locator(region + ' [data-view="cancel_renewal"]').count(), 0);
        for (const frame of f.page.frames()) assert.equal(await frame.locator('[data-tab="renewal"]:visible').count(), 0);
      }
      const knownRole = f.page.waitForResponse(origin + '/api/local/auth/session');
      await f.page.goto(origin + mount + '/workspace?tab=renewal');
      await knownRole;
      await f.page.locator('body[data-standalone]').waitFor();
      await settle(f.page);
      assert(await f.page.locator('[data-tab="renewal"]').isHidden());
      assert(await f.page.locator('#workspaceRenewal').isHidden());
      assert(await f.page.locator('#cancel_renewal_session').isDisabled());
    } else for (const entry of Object.keys(routes)) {
      const { form, frame } = await openPage(f.page, entry);
      const input = form.locator('#cancel_renewal_session');
      const cancel = form.getByRole('button', { name: '取消自动续费' });
      const enable = form.getByRole('button', { name: '开启自动续费' });
      assert.equal(await input.inputValue(), '', '不要从另一入口转移 Session');
      assert(await cancel.isDisabled() && await enable.isDisabled(), '空输入不能提交');
      if (role === 'admin') {
        assert(await input.isDisabled(), '查看权限不能粘贴账号资料');
        await form.getByText(/超级管理员/).waitFor();
        continue;
      }
      const before = f.writes.length;
      await input.fill(session);
      await settle(f.page);
      assert.equal(f.writes.length, before, '打开或填写续费表单不得发送请求');
      assert(await frame.locator('html').evaluate((_, marker) => [localStorage, sessionStorage].every(storage =>
        !Object.values(storage).some(value => value.includes(marker))), marker));
      f.page.once('dialog', dialog => dialog.dismiss());
      await cancel.click();
      assert.equal(f.writes.length, before, '撤销确认不得执行操作');
      const action = entry === 'workspace' ? 'cancel-auto-renew' : 'enable-auto-renew';
      const submit = entry === 'workspace' ? cancel : enable;
      const started = Promise.withResolvers(), release = Promise.withResolvers();
      t.after(() => release.resolve());
      let challenge = entry === 'workspace';
      f.respond(async () => {
        if (challenge) {
          challenge = false;
          return { status: 403, json: { code: 'SECURITY_CONFIRMATION_REQUIRED', message: '需要确认本次操作' } };
        }
        started.resolve();
        await release.promise;
        return { json: { success: true, data: {
          email: 'renewal@example.test', plan: 'Pro 200', autoRenew: entry === 'workspace' ? '已关闭' : '已开启',
          subscriptionChannel: '网页', expiresAtDisplay: '2027-01-01', message: '合成续费操作已完成'
        } } };
      });
      f.page.once('dialog', dialog => dialog.accept());
      await submit.click();
      const expectedWrites = entry === 'workspace' ? 2 : 1;
      if (entry === 'workspace') {
        const verification = f.page.getByRole('dialog', { name: '确认重要操作' });
        await verification.waitFor();
        assert.equal(f.writes.length, before + 1, '完成宿主二次确认前不得重试');
        await verification.getByLabel('当前登录密码').fill('offline-form-fixture');
        await verification.getByRole('button', { name: '确认', exact: true }).click();
      }
      await started.promise;
      assert(await cancel.isDisabled() && await enable.isDisabled());
      await form.locator('#cancel_renewal_hint').getByText(/正在处理/).waitFor();
      release.resolve();
      const result = frame.locator('#cancel_renewal_result');
      await result.getByText('合成续费操作已完成', { exact: true }).waitFor();
      await result.getByText('renewal@example.test', { exact: true }).waitFor();
      await result.getByText('Pro 200', { exact: true }).waitFor();
      assert.deepEqual(f.writes.slice(before), Array(expectedWrites).fill('admin/subscription/' + action));
      assert.doesNotMatch(await result.innerText(), new RegExp(marker));
      await form.getByRole('button', { name: '清空', exact: true }).click();
      assert.equal(await input.inputValue(), '');
      assert(await result.isHidden());
      await input.fill(session);
      f.respond(async () => ({ status: 503, json: { success: false, message: '合成服务暂不可用' } }));
      f.page.once('dialog', dialog => dialog.accept());
      await submit.click();
      await form.locator('#cancel_renewal_hint').getByText(/合成服务暂不可用/).waitFor();
      assert(await submit.isEnabled());
      assert.deepEqual(f.writes.slice(before), Array(expectedWrites + 1).fill('admin/subscription/' + action));
      if (entry === 'workspace') await frame.getByRole('button', { name: '使用说明', exact: true }).click();
      else await f.page.locator(region + ' [data-view="query"][data-action="ops-integrated-view"]').click();
      const reopened = await openPage(f.page, entry);
      assert.equal(await reopened.form.locator('#cancel_renewal_session').inputValue(), '', '离开时清除续费资料');
      assert(await reopened.form.locator('#cancel_renewal_result').isHidden());
      assert.equal(await reopened.form.locator('#cancel_renewal_hint').textContent(), '');
    }
    if (role !== 'super') assert.deepEqual(f.writes, []);
    assert.deepEqual(f.exposedUrls, []);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.traffic.external, []);
  });
});

test('续费表单和兑换开通页签在宽窄屏与深浅主题下可操作', { timeout: 100_000 }, async t => {
  if (output) await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) {
    await t.test(width + 'px ' + theme, async t => {
      const f = await fixture(browser, 'super', width);
      t.after(() => f.context.close());
      for (const entry of Object.keys(routes)) {
        const { frame, form } = await openPage(f.page, entry);
        if (theme === 'dark' && entry === 'workspace') await toggleDesignTheme(f.page);
        if (theme === 'dark') await frame.locator('html[data-id-theme="dark"]').waitFor({ state: 'attached' });
        await form.locator('textarea:enabled').waitFor();
        assert.equal(await form.locator('#cancel_renewal_hint').textContent(), '');
        const help = form.locator('details.title-help');
        assert.equal(await help.locator('.title-description').isVisible(), false);
        const inputTop = (await form.locator('textarea').boundingBox()).y;
        await help.locator('summary').click();
        await help.locator('.title-description').getByText(/App Store/).waitFor();
        assert.equal((await form.locator('textarea').boundingBox()).y, inputTop);
        await help.locator('summary').press('Escape');
        await help.locator('.title-description').waitFor({ state: 'hidden' });
        if (entry === 'workspace') {
          assert.deepEqual(await frame.locator('.tab-nav [data-tab]:visible').allTextContents()
            .then(values => values.map(value => value.trim())), ['自助充值', '兑换码查询', '续费管理', '使用说明']);
          await frame.getByRole('link', { name: '发票助手' }).waitFor();
          const tabsFit = await frame.locator('.workspace-recharge-heading').evaluate(heading => {
            const tabs = [...heading.querySelectorAll('[data-tab]:not([hidden])')];
            const last = tabs.at(-1).getBoundingClientRect();
            const invoice = heading.querySelector('a').getBoundingClientRect();
            return tabs.every(tab => getComputedStyle(tab).fontSize === '14px') && last.right <= invoice.left + 1;
          });
          assert(tabsFit, '四个页签应保持系统字号，与发票助手分开显示');
        }
        const geometry = await form.evaluate(form => {
          const bounds = node => node.getBoundingClientRect().toJSON();
          const buttons = [...form.querySelectorAll('.renewal-management__actions button')].filter(node => node.checkVisibility());
          return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth + 1,
            input: bounds(form.querySelector('textarea')), actions: buttons.map(bounds) };
        });
        assert(!geometry.overflow);
        assert(geometry.input.height >= 96 && geometry.input.height <= 192);
        assert(geometry.actions.length >= 3 && geometry.actions.every(button =>
          button.x >= 0 && button.right <= geometry.width + 1 && button.height >= (width === 1440 ? 32 : 44)),
        JSON.stringify(geometry));
        const capture = output && width !== 320 && (entry === 'workspace' ? theme === 'dark' : theme === 'light');
        if (capture) {
          if (entry === 'workspace') {
            await form.getByLabel('账号资料').fill(JSON.stringify({ user: { email: 'renewal@example.test' } }, null, 2));
            assert(await form.getByRole('button', { name: '开启自动续费' }).isEnabled());
          }
          await form.getByRole('heading', { name: '自动续费设置' }).click();
          await f.page.mouse.move(width - 1, 1);
          await f.page.screenshot({ path: join(output, entry + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
        }
        const before = f.writes.length;
        const receipt = {
          email: 'renewal@example.test', plan: 'Plus', subscriptionChannel: '网页版',
          expiresAtDisplay: '2027-01-01', autoRenew: '已开启', message: '自动续费已开启'
        };
        await form.getByLabel('账号资料').fill(session);
        assert.equal(f.writes.length, before, '正常切页和填写不发送续费操作');
        f.respond(async () => ({ json: { success: true, data: receipt } }));
        f.page.once('dialog', dialog => dialog.accept());
        await form.getByRole('button', { name: '开启自动续费' }).click();
        const details = form.locator('#cancel_renewal_detail');
        await details.getByText(receipt.email, { exact: true }).waitFor();
        assert.deepEqual(await details.locator('dt').allTextContents(), ['账号', '套餐', '订阅渠道', '到期时间', '自动续费']);
        assert(await details.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        if (capture && entry === 'workspace') {
          await f.page.mouse.move(width - 1, 1);
          await form.locator('#cancel_renewal_result').screenshot({
            path: join(output, entry + '-receipt-' + width + '-' + theme + '.png'), animations: 'disabled'
          });
        }
        assert.deepEqual(f.writes.slice(before), ['admin/subscription/enable-auto-renew']);
      }
      assert.deepEqual(f.writes, Array(2).fill('admin/subscription/enable-auto-renew'));
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.traffic.external, []);
    });
  }
});

test('切离续费表单后清除资料，过期的二次核验不能重发原操作', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const entry of Object.keys(routes)) await t.test(entry, async t => {
    const f = await fixture(browser, 'super');
    t.after(() => f.context.close());
    const { form } = await openPage(f.page, entry);
    const enable = form.getByRole('button', { name: '开启自动续费' });
    const hint = form.locator('#cancel_renewal_hint');
    await form.getByLabel('账号资料').fill(session);
    f.respond(async () => ({ status: 502, json: { success: false, message: '合成返回：Bearer ' + marker } }));
    f.page.once('dialog', dialog => dialog.accept());
    await enable.click();
    await hint.getByText(/未能确认/).waitFor();
    assert.doesNotMatch(await hint.textContent(), new RegExp(marker));
    f.respond(async () => ({
      status: 403, json: { code: 'SECURITY_CONFIRMATION_REQUIRED', message: '需要重新确认' }
    }));
    f.page.once('dialog', dialog => dialog.accept());
    await enable.click();
    const verification = f.page.getByRole('dialog', { name: '确认重要操作' });
    await verification.waitFor();
    await f.page.goto(origin + '/#/' + (entry === 'workspace' ? routes.online : routes.workspace));
    const frame = f.page.frameLocator(frameSelector);
    await frame.locator(entry === 'workspace' ? 'body[data-recharge-query]' : 'body[data-recharge-workspace]').waitFor();
    await verification.getByLabel('当前登录密码').fill('offline-form-fixture');
    await verification.getByRole('button', { name: '确认', exact: true }).click();
    await verification.waitFor({ state: 'hidden' });
    const { form: restored } = await openPage(f.page, entry);
    await settle(f.page);
    assert.equal(await restored.getByLabel('账号资料').inputValue(), '');
    assert.equal(await restored.locator('#cancel_renewal_hint').textContent(), '');
    assert(await restored.locator('#cancel_renewal_result').isHidden());
    assert.deepEqual(f.writes, Array(2).fill('admin/subscription/enable-auto-renew'));
    assert.deepEqual(f.traffic.external, []);
    assert.deepEqual(f.errors, []);
  });
});

test('目标账号 Session 返回 401 后只读核验后台身份，只有后台登录确已失效才锁屏', { timeout: 50_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const entry of Object.keys(routes)) await t.test(entry, async t => {
    const f = await fixture(browser, 'super');
    t.after(() => f.context.close());
    const hostDocument = f.page.waitForResponse(response => response.url() === origin + '/' &&
      response.request().resourceType() === 'document');
    const { form } = await openPage(f.page, entry);
    const signedInHtml = await (await hostDocument).text();
    const input = form.getByLabel('账号资料'), submit = form.getByRole('button', { name: '取消自动续费' });
    const hint = form.locator('#cancel_renewal_hint'), action = 'admin/subscription/cancel-auto-renew';
    const rejected = { status: 401, json: { success: false, message: '目标账号 Session 已过期，请重新粘贴账号资料。' } };
    let reads = 0, loginState = 'active', locked = 0;
    await f.context.route(origin + '/api/local/auth/session', route => {
      assert.equal(route.request().method(), 'GET');
      if (!route.request().frame().parentFrame()) return route.fulfill({ json: { configured: true, actor: null } });
      reads++;
      if (loginState === 'active') return route.fulfill({ json: { configured: true, actor: { id: 'renewal-super', role: 'super' } } });
      if (loginState === 'unknown') return route.fulfill({ status: 503, json: { error: '身份服务暂不可用' } });
      return entry === 'workspace' ? route.fulfill({ status: 401, json: { error: '登录已过期' } })
        : route.fulfill({ json: { configured: true, actor: null } });
    });
    await f.context.route(url => url.origin === origin && url.pathname === '/' && url.searchParams.has('auth_reason'), route => {
      locked++;
      return route.fulfill({ contentType: 'text/html', body: signedInHtml.replace(/<meta name="id-local-actor"[^>]*>/, '') });
    });
    await input.fill(session);
    f.respond(() => rejected);
    f.page.once('dialog', dialog => dialog.accept());
    await submit.click();
    await hint.getByText(rejected.json.message).waitFor();
    assert.equal(reads, 1);
    assert.equal(locked, 0);
    assert.deepEqual(f.writes, [action]);
    assert.equal(await f.page.evaluate(() => window.IDLocalAuth.getState().status), 'signed-in');
    assert.equal(await input.inputValue(), session);
    const replacement = JSON.stringify({ user: { email: 'replacement@example.test' } });
    await input.fill(replacement);
    assert.equal(await hint.innerText(), '');
    assert(await submit.isEnabled());
    assert.deepEqual(f.writes, [action], '重新填写资料不会自动重发');

    f.respond(() => rejected, replacement);
    loginState = 'unknown';
    f.page.once('dialog', dialog => dialog.accept());
    await submit.click();
    await hint.getByText(/暂时无法核对后台登录状态/).waitFor();
    assert.equal(reads, 2);
    assert.equal(locked, 0);
    assert.deepEqual(f.writes, [action, action]);
    assert.equal(await input.inputValue(), replacement);

    loginState = 'expired';
    f.page.once('dialog', dialog => dialog.accept());
    await submit.click();
    await f.page.locator('#local-auth-email').waitFor();
    assert.equal(await f.page.evaluate(() => window.IDLocalAuth.getState().status), 'signed-out');
    assert(await f.page.locator('.app-shell').isHidden());
    assert.equal(reads, 3);
    assert.equal(locked, 1);
    assert.deepEqual(f.writes, [action, action, action]);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.traffic.external, []);
  });
});
