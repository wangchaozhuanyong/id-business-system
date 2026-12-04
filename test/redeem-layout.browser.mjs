import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { toggleDesignTheme, interceptDesign, origin, root, settle } from './helpers/offline-design.mjs';

function fixtureSession() {
  const part = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  return JSON.stringify({
    user: { id: 'layout-fixture', email: 'layout@example.test' },
    account: { planType: 'plus' },
    accessToken: [part({ typ: 'JWT', alg: 'RS256' }), part({
      iss: 'https://auth.openai.com', aud: ['https://api.openai.com/v1'], scp: ['model.request'],
      exp: Math.floor(Date.now() / 1000) + 3600,
      'https://api.openai.com/auth': { chatgpt_account_id: 'fixture', chatgpt_user_id: 'fixture' }
    }), 'synthetic'].join('.')
  });
}

async function checkMobileTicket(container) {
  const { ticket, change, title, help, code, plan } = await container.locator('#step1').evaluate(step => {
    const box = selector => step.querySelector(selector).getBoundingClientRect().toJSON();
    const range = document.createRange();
    range.selectNodeContents(step.querySelector('#workspace-code-title'));
    return { ticket: step.getBoundingClientRect().toJSON(), change: box('#backToStep1'),
      title: range.getBoundingClientRect().toJSON(), help: box('.title-help summary'),
      code: box('#cdkInput'), plan: box('#workspaceVerifiedPlan') };
  });
  assert(change.width >= 44 && change.height >= 44 && change.x >= ticket.x && change.right <= ticket.right &&
    change.y >= ticket.y && change.bottom <= ticket.bottom,
    '更换按钮应留在票券内并保有触控空间');
  for (const other of [title, help, code, plan]) {
    assert(change.left >= other.right || change.right <= other.left || change.bottom <= other.top || change.top >= other.bottom,
      `更换按钮不能遮挡票券标题、说明、兑换码或套餐（${JSON.stringify({ change, other })}）`);
  }
  assert(plan.y >= code.bottom && plan.bottom <= ticket.bottom, '已确认套餐完整显示在兑换码下方');
}

test('兑换开通允许先填账号或先验码，在独立页和嵌入页验证表单、剪贴板与详情抽屉', { timeout: 120_000 }, async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL, headless: true });
  t.after(() => browser.close());
  const output = process.env.ID_LAYOUT_QA_OUTPUT || path.join(root, '.runtime/redeem-layout-20261108');
  await mkdir(output, { recursive: true });
  const baseline = process.env.ID_REDEEM_QA_BASELINE === '1';
  const oldAssets = baseline ? JSON.parse(await readFile(path.join(output, 'before-assets.json'), 'utf8')).assets : null;
  const results = [];
  const prefix = '/integrations/codexdaichong';
  for (const width of baseline ? [1440] : [1440, 1024, 768, 390, 320]) for (const theme of baseline ? ['light'] : ['light', 'dark']) {
    const height = { 320: 568, 390: 844 }[width] || 900;
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    if (!baseline) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const intercepted = await interceptDesign(context);
    const mutations = [];
    let verifications = 0;
    await context.route(origin + prefix + '/api/**', async route => {
      const resource = new URL(route.request().url()).pathname.slice((prefix + '/api/').length);
      if (resource === 'verify-cdk') {
        verifications++;
        return route.fulfill({ json: { success: true, data: { plan_type: 'plus', plan_label: 'Plus（离线验收）' } } });
      }
      if (route.request().method() !== 'GET') { mutations.push(resource); return route.abort(); }
      return intercepted.handle(route);
    });
    await context.route(origin + prefix + '/**', async route => {
      const url = new URL(route.request().url()), resource = url.pathname.slice(prefix.length);
      if (resource.startsWith('/api/')) return route.fallback();
      if (resource === '/workspace') {
        let asset = oldAssets?.[resource];
        if (!asset) {
          const { loadCodexdaichongAssets } = await import('../modules/recharge/codexdaichong/assets.mjs');
          asset = (await loadCodexdaichongAssets()).get(resource);
        }
        const html = asset.body.toString().replace('<html ', `<html data-id-theme="${theme}" `);
        return route.fulfill({ body: html, contentType: asset.type, headers: { 'Content-Security-Policy': asset.csp } });
      }
      if (oldAssets?.[resource]) return route.fulfill({ body: oldAssets[resource].body, contentType: oldAssets[resource].type });
      return route.fallback();
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.goto(origin + prefix + '/workspace');
    await page.locator('body[data-standalone]').waitFor();
    await page.locator('#step1 .title-with-help').waitFor();
    await settle(page);
    const measure = () => page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      return { page: rect('.page-shell'), toolbar: rect('.workspace-recharge-heading'), step1: rect('#step1'), step2: rect('#step2'), codeLabel: rect('label[for="cdkInput"]'), accountLabel: rect('label[for="tokenInput"]'), code: rect('#cdkInput'), verify: rect('#redeemBtn'), account: rect('#tokenInput'), summary: rect('.workspace-recharge-summary'), submit: rect('#startBtn'), overflow: document.documentElement.scrollWidth > innerWidth, theme: document.documentElement.dataset.idTheme };
    });
    const initial = await measure();
    if (!baseline) {
      assert(!initial.overflow, `${width} ${theme}: page overflow`);
      assert.equal(initial.theme, theme);
      assert(initial.step1.height > 0 && initial.step2.height > 0);
      assert(initial.accountLabel.width > 0 && initial.accountLabel.y >= 0 && initial.accountLabel.bottom <= height,
        '未验码时，首屏应看得到账号资料标签');
      assert(initial.account.width >= 140 && initial.account.height >= 72 && initial.account.right <= width &&
        initial.account.y + 44 <= height,
      `独立页首屏应露出可直接粘贴 JSON 的输入框（${width}×${height}，实际 ${JSON.stringify(initial.account)}）`);
      assert(initial.code.width >= 145 && initial.code.right <= width);
      assert(initial.verify.right <= width && initial.verify.height >= (width <= 900 ? 44 : 36));
      assert(await page.locator('#cdkInput').evaluate(input => input.labels.length > 0));
      assert(await page.getByRole('textbox', { name: '账号资料（JSON）', exact: true }).isEditable());
      assert(await page.locator('#startBtn').isDisabled());
    }
    if (baseline || [1440, 390, 320].includes(width)) await page.screenshot({ path: path.join(output, `${baseline ? 'before' : 'after'}-${width}-${theme}.png`), fullPage: true });
    results.push({ width, theme, initial });
    if (baseline) { await context.close(); continue; }
    const help = page.locator('#step2 .title-with-help summary');
    await help.click();
    assert.equal((await measure()).step2.height, initial.step2.height, 'Help must not change layout');
    await page.getByRole('link', { name: '如何获取账号资料？', exact: true }).click();
    await page.locator('#workspaceGuide:not([hidden])').waitFor();
    assert(await page.locator('#flowStatusBadge').isHidden());
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', { name: '自助充值', exact: true }).click();
    const codeInput = page.locator('#cdkInput');
    const pasteCode = page.getByRole('button', { name: '粘贴验证', exact: true });
    const clearCode = page.getByRole('button', { name: '清空兑换码' });
    const pasteAccount = page.locator('[data-workspace-clipboard="tokenInput"] [data-paste]');
    const clearAccount = page.locator('[data-workspace-clipboard="tokenInput"] [data-clear]');
    const clipboard = value => page.evaluate(text => navigator.clipboard.writeText(text), value);
    const checkTouch = async button => {
      const box = await button.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width && box.height >= (width <= 900 ? 44 : 36),
        '可操作的按钮在屏内且有足够的点击高度');
    };
    assert(await pasteAccount.isVisible() && await pasteAccount.isEnabled(), '未验码即可粘贴账号资料');
    await checkTouch(pasteCode);
    if (width === 1440 && theme === 'light') {
      await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'readText', {
        configurable: true,
        writable: true,
        value: () => Promise.reject(new DOMException('Clipboard unavailable', 'NotAllowedError'))
      }));
      await pasteCode.click();
      await page.locator('#cdkInputClipboardStatus').filter({ hasText: /粘贴/ }).waitFor();
      assert.equal(await codeInput.inputValue(), '');
      await page.evaluate(() => {
        navigator.clipboard.readText = () => new Promise(resolve => { window.finishClipboardRead = resolve; });
      });
      await pasteCode.click();
      await page.waitForFunction(() => typeof window.finishClipboardRead === 'function');
      await codeInput.fill('NEW-TYPED-CODE');
      await page.evaluate(() => window.finishClipboardRead('LATE-CLIPBOARD-CODE'));
      await settle(page);
      assert.equal(await codeInput.inputValue(), 'NEW-TYPED-CODE');
      await clearCode.click();
      await page.evaluate(() => { delete window.finishClipboardRead; });
      await pasteCode.click();
      await page.waitForFunction(() => typeof window.finishClipboardRead === 'function');
      await page.getByRole('button', { name: '使用说明', exact: true }).click();
      await page.getByRole('button', { name: '自助充值', exact: true }).click();
      await page.evaluate(() => window.finishClipboardRead('LATE-FROM-PREVIOUS-VIEW'));
      await settle(page);
      assert.equal(await codeInput.inputValue(), '', '离开页面后才返回的剪贴板内容不会触发新验证');
      await page.evaluate(() => { delete navigator.clipboard.readText; delete window.finishClipboardRead; });
    }
    await codeInput.fill('EDITABLE-CODE');
    await checkTouch(clearCode);
    await clearCode.click();
    assert.equal(await codeInput.inputValue(), '');
    assert.equal(verifications, 0, '编辑或清除未粘贴的文本不会提前验证');
    const json = fixtureSession();
    const accountFirst = theme === 'dark';
    if (accountFirst) {
      await clipboard(json);
      await pasteAccount.click();
      await page.locator('#workspaceAccount').filter({ hasText: 'layout@example.test' }).waitFor();
      await page.locator('#workspaceMembership').filter({ hasText: /plus/i }).waitFor();
      assert.equal(await page.locator('#tokenInput').inputValue(), json);
      assert(await page.locator('#startBtn').isDisabled(), '仅有有效账号资料时不能提交充值');
      assert.equal(verifications, 0, '填入账号不会触发验码');
    }
    await clipboard(' LAYOUT-ONLY ');
    if (theme === 'dark') {
      await codeInput.focus();
      await page.keyboard.press('ControlOrMeta+v');
    } else {
      await pasteCode.click();
    }
    await page.locator('#workspaceVerifiedPlan:not([hidden])').waitFor();
    assert.equal(verifications, 1, '粘贴按钮和系统粘贴均只验证一次');
    assert(await pasteCode.isHidden());
    assert(await clearCode.isHidden());
    await page.locator('#tokenInput').waitFor();
    assert(!(await page.locator('#tokenInput').isDisabled()));
    await page.evaluate(() => scrollTo(0, 0));
    await settle(page);
    const unlocked = await measure();
    results.at(-1).verified = unlocked;
    assert(unlocked.account.height >= 72 && unlocked.account.width >= 140 && unlocked.account.right <= width);
    assert(unlocked.submit.right <= width && unlocked.submit.height >= (width <= 900 ? 44 : 36));
    assert(!unlocked.overflow);
    if (width > 600) {
      assert(unlocked.step1.height < initial.step1.height, '桌面验码后票券应收紧、突出账号资料');
    } else {
      await checkMobileTicket(page);
      assert(unlocked.account.y + 44 <= height, `手机验码后首屏仍能直接填写原 JSON 输入框（${width}×${height}）`);
    }
    assert(await page.locator('#tokenInput').evaluate(input => input.labels.length > 0));
    await checkTouch(pasteAccount);
    assert.equal(await page.locator('#tokenInput').inputValue(), accountFirst ? json : '');
    assert.equal(await page.locator('#startBtn').isEnabled(), accountFirst,
      '有效兑换码须搭配有效账号资料，先填写的资料直接复用');

    await page.locator('#tokenInput').fill('invalid fixture');
    await page.locator('#workspaceAccountHint').filter({ hasText: /JSON|资料/ }).waitFor();
    assert(await page.locator('#startBtn').isDisabled());
    await clipboard(json);
    await pasteAccount.click();
    await page.locator('#workspaceAccount').filter({ hasText: 'layout@example.test' }).waitFor();
    await page.locator('#workspaceMembership').filter({ hasText: /plus/i }).waitFor();
    await page.getByRole('button', { name: '复制目标账号邮箱' }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'layout@example.test');
    await checkTouch(clearAccount);
    await clearAccount.click();
    assert.equal(await page.locator('#tokenInput').inputValue(), '');
    assert.equal(await page.locator('#workspaceAccount').textContent(), '填写后显示');
    assert(await page.locator('#startBtn').isDisabled());
    await clipboard(json);
    await pasteAccount.click();
    await page.locator('#workspaceAccount').filter({ hasText: 'layout@example.test' }).waitFor();
    await page.locator('#startBtn:not([disabled])').waitFor();
    await page.getByRole('button', { name: '兑换码查询', exact: true }).click();
    await page.locator('#querySection').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#queryInput').inputValue(), 'LAYOUT-ONLY');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const query = await page.locator('#querySection').boundingBox();
    assert(query.x >= 0 && query.width >= Math.min(200, width * .8) && query.x + query.width <= width);
    await page.getByRole('button', { name: '自助充值', exact: true }).click();
    assert.equal(await page.locator('#tokenInput').inputValue(), json);
    assert.equal(verifications, 1);
    assert.deepEqual(mutations, [], 'No recharge or payment request may be submitted');
    assert.deepEqual(errors, []);
    assert.deepEqual(intercepted.unavailable, []);
    assert.deepEqual(intercepted.external, []);
    await context.close();
  }
  if (!baseline) for (const [width, height] of [[1440, 900], [390, 844], [375, 667], [320, 568]]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const intercepted = await interceptDesign(context, { localFixtures: {}, actor: { id: 'fixture', name: '离线验收', role: 'admin' } });
    let verifications = 0;
    await context.route(origin + prefix + '/api/verify-cdk', route => {
      verifications++;
      return route.fulfill({ json: { success: true, data: { plan_type: 'plus', plan_label: 'Plus（离线验收）' } } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin + '/#/workspace/recharge');
    const frame = page.frameLocator('#main > [data-page-region]:not([hidden]) .recharge-integration__content iframe:not([hidden])');
    await frame.locator('[data-recharge-workspace] #step1').waitFor();
    if (theme === 'dark') await toggleDesignTheme(page);
    await settle(page);
    assert.equal(await frame.locator('.workspace-recharge-standalone-title').count(), 0, 'Embedded view uses the host title');
    const geometry = await frame.locator('body').evaluate(body => {
      const rect = selector => body.querySelector(selector).getBoundingClientRect().toJSON();
      return { step1: rect('#step1'), step2: rect('#step2'), code: rect('#cdkInput'), account: rect('#tokenInput'), overflow: document.documentElement.scrollWidth > innerWidth, theme: document.documentElement.dataset.idTheme };
    });
    assert.equal(geometry.theme, theme);
    assert(!geometry.overflow);
    assert(geometry.step1.width > 0 && geometry.account.height >= 72);
    const input = frame.getByRole('textbox', { name: '账号资料（JSON）', exact: true });
    const inputBox = await input.boundingBox();
    assert(await input.isEditable() && inputBox.y >= 0 && inputBox.y + 44 <= height,
      `嵌入站点后也能在首屏看到可粘贴的账号资料输入框（${width}×${height}，实际 ${JSON.stringify(inputBox)}）`);
    await page.screenshot({ path: path.join(output, `entry-embedded-${width}-${theme}.png`) });
    if (width <= 390) {
      await page.evaluate(() => navigator.clipboard.writeText('EMBEDDED-ONLY'));
      await frame.getByRole('button', { name: '粘贴验证', exact: true }).click();
      await frame.locator('#workspaceVerifiedPlan:not([hidden])').waitFor();
      assert.equal(verifications, 1);
      await page.evaluate(() => scrollTo(0, 0));
      await settle(page);
      const verifiedInput = await input.boundingBox();
      await checkMobileTicket(frame);
      assert(await input.isEditable() && verifiedInput.y + 44 <= height,
        `嵌入页验码成功后输入框仍在首屏（${width}×${height}，实际 ${JSON.stringify(verifiedInput)}）`);
      await page.screenshot({ path: path.join(output, `verified-embedded-${width}-${theme}.png`) });
    }
    if (width === 390 && theme === 'light') {
      const jobKey = 'isolated-viewport-test';
      await context.route(origin + prefix + '/api/run-process', route =>
        route.fulfill({ json: { success: true, jobKey, stage: 'preparing' } }));
      const now = Date.now();
      await context.route(url => url.pathname === prefix + '/api/task-status/' + jobKey, route =>
        route.fulfill({ json: { success: true, data: {
          jobKey, status: 'success', progress: 100, terminalAt: now,
          receipt: { orderNo: 'OD-LOCAL-0123', accountEmail: 'layout@example.test', plan: 'Plus',
            method: 'card', codeTail: 'ONLY', cardLast4: '0000', recordedAt: now, confirmedAt: now }
        } } }));
      await frame.locator('#tokenInput').fill(fixtureSession());
      await frame.locator('#startBtn').click();
      await frame.locator('#workspaceResultPanel').waitFor();
      await frame.getByRole('button', { name: '查看充值详情' }).click();
      const dialog = frame.getByRole('dialog', { name: '充值详情' });
      await dialog.waitFor();
      const [sheet, close, copy] = await Promise.all([
        dialog.boundingBox(), dialog.getByRole('button', { name: '关闭' }).boundingBox(),
        dialog.getByRole('button', { name: '复制订单信息' }).boundingBox()
      ]);
      assert(sheet.x >= 0 && sheet.x + sheet.width <= width && sheet.width >= width * .75);
      const topbar = await page.locator('.topbar').boundingBox();
      assert(close.y >= topbar.y + topbar.height && copy.y + copy.height <= height + 1,
        '关闭和复制均位于宿主顶栏下方的可见区域');
      await dialog.getByText('兑换码及支付卡尾号', { exact: true }).click();
      assert(await dialog.getByText('0000', { exact: false }).isVisible());
      await page.screenshot({ path: path.join(output, 'receipt-embedded-390.png') });
      await page.keyboard.press('Escape');
      assert(await dialog.isHidden());
    }
    await page.screenshot({ path: path.join(output, `after-embedded-${width}-${theme}.png`), fullPage: true });
    results.push({ width, theme, embedded: true, geometry });
    assert.deepEqual(intercepted.external, []);
    assert.deepEqual(intercepted.unavailable, []);
    await context.close();
  }
  await writeFile(path.join(output, baseline ? 'before-geometry.json' : 'geometry.json'), JSON.stringify(results, null, 2));
});
