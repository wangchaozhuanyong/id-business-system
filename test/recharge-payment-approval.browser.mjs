import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { interceptDesign, origin, settle, toggleDesignTheme } from './helpers/offline-design.mjs';

test('super-admin receives a spoken pending order, defers, finds it again and confirms the chosen attempt', async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const actor = { id:'qa-super', email:'admin@example.test', name:'管理员', role:'super', active:true };
  for (const [width, dark] of [[1440,false],[390,true]]) await t.test(String(width), async () => {
    const ctx = await browser.newContext({ viewport:{width,height:850} });
    try {
      await interceptDesign(ctx,{ actor, localFixtures:{}, changeEvents:true, skipRechargeAssets:true });
      await ctx.addInitScript(() => {
        window.spoken = [];
        Object.defineProperty(window,'speechSynthesis',{value:{speak: phrase => window.spoken.push(phrase.text)}});
        Object.defineProperty(window,'SpeechSynthesisUtterance',{value:class { constructor(text) { this.text = text; } }});
        const original = window.fetch.bind(window);
        window.fetch = (input,options) => {
          if (new URL(String(input),location.href).pathname !== '/api/local/change-events') return original(input,options);
          return Promise.resolve(new Response(new ReadableStream({start(controller) {
            window.emitPaymentVersion = (type,version) => controller.enqueue(new TextEncoder().encode('event: ' + type +
              '\ndata: ' + JSON.stringify({schema:1,versions:{'recharge-activity':version,'payment-approvals':version}}) + '\n\n'));
            window.emitPaymentVersion('snapshot','first');
          }}),{headers:{'Content-Type':'text/event-stream'}}));
        };
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      const errors = []; page.on('pageerror',e => errors.push(e.message));
      const actions = [], item = { id:'aa11bb22-1111-2222-3333-aabbccddeeff', plan:'plus', email:'a•••@example.test',
        codeTail:'1111',jobTail:'qwerty',currency:'PHP',amount:'0.00',expires:Date.now()+120000 };
      let rows = [];
      await page.route('**/api/local/recharge-activity**', r => r.fulfill({json:{items:[],unread:0,page:1,pages:1,coverage:'ready'}}));
      await page.route('**/api/admin/payment-approvals**', r => {
        if (r.request().method() === 'POST') { actions.push(r.request().url().split('/').slice(-2)); rows=[]; }
        return r.fulfill({json:{items:rows}});
      });
      await page.goto(origin+'/#/workspace/order/gpt');
      await page.waitForFunction(() => typeof window.emitPaymentVersion === 'function' && window.IDPaymentApprovals);
      if (dark) await toggleDesignTheme(page);
      rows = [item]; await page.evaluate(() => window.emitPaymentVersion('change','second'));
      const popup = page.locator('#payment-approval-toast'), drawer = page.locator('#drawer');
      await popup.getByRole('button',{name:'确认付款',exact:true}).waitFor();
      assert.match(await popup.innerText(),/PHP 0\.00/);
      const box = await popup.boundingBox(); assert(box.x >= 0 && box.x+box.width <= width && box.y>0);
      await page.waitForFunction(() => window.spoken.length === 1);
      await popup.getByRole('button',{name:'稍后处理'}).click();
      assert.deepEqual(actions,[]);
      await page.locator('#recharge-activity-toggle').evaluate(el => el.click());
      await drawer.getByRole('button',{name:'待确认付款',exact:true}).click();
      await drawer.getByRole('button',{name:'确认付款',exact:true}).click();
      const confirmDialog = page.locator('#confirm-dialog');
      await confirmDialog.waitFor({ state: 'visible' });
      assert.deepEqual(actions,[]);
      await confirmDialog.getByRole('button',{name:'取消',exact:true}).click();
      assert.deepEqual(actions,[]);
      await drawer.getByRole('button',{name:'确认付款',exact:true}).click();
      await confirmDialog.getByRole('button',{name:'确认立即付款',exact:true}).click();
      await drawer.getByText('暂无待确认付款。').waitFor();
      assert.deepEqual(actions,[[item.id,'approve']]);
      assert.equal(await page.evaluate(() => window.spoken.length),1);
      assert.deepEqual(errors,[]);
    } finally { await ctx.close(); }
  });
});

test('系统配置按可用宽度排列并发和维护，分区控件及保存按钮完整可见', async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const traffic = await interceptDesign(context);
  const page = await context.newPage();
  await page.route('**/api/admin/payment-approvals/mode', route => route.fulfill({ status: 503, json: {} }));
  await page.route('**/api/admin/region', route => route.fulfill({
    json: { success: true, region: 'MY', label: '马来西亚', currency: 'MYR' }
  }));
  await page.goto(origin + '/#/online-recharge/chatgpt');
  await page.locator('button[data-view="config"]').click();
  const config = page.frameLocator('#main iframe:not([hidden])').locator('#config.active');
  await config.locator('#payment-mode-status').filter({ hasText: '暂时无法核对付款模式' }).waitFor();
  await config.locator('#region_current_badge').filter({ hasText: '马来西亚' }).waitFor();

  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 390) await toggleDesignTheme(page);
    await settle(page);
    const geometry = await config.evaluate(node => {
      const rect = element => element.getBoundingClientRect();
      const input = node.querySelector('#max_concurrent_activations');
      const maintenance = node.querySelector('#maintenance_mode');
      const switchGraphic = maintenance.parentElement.querySelector('.toggle-switch') || maintenance;
      const save = node.querySelector('[onclick="saveAllConfigs()"]');
      const panel = input.closest('.panel');
      const field = rect(input), toggle = rect(switchGraphic);
      const left = rect(node.querySelector('#payment-approval-config'));
      const service = rect(node.querySelector('#hcaptcha_status_hint').closest('.panel'));
      const region = node.querySelector('#region_selector');
      const style = getComputedStyle(region);
      const canvas = document.createElement('canvas').getContext('2d');
      canvas.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      const available = region.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const regionControls = [region, node.querySelector('[onclick="savePaymentRegion()"]'), node.querySelector('#region_current_badge')].map(rect);
      const clipped = [...node.querySelectorAll('input, textarea, select, button, summary')].flatMap(control => {
        const box = rect(control);
        if (!box.width || !box.height || !control.checkVisibility()) return [];
        const section = rect(control.closest('.panel') || node);
        if (box.left >= section.left - 1 && box.right <= section.right + 1 &&
            box.top >= section.top - 1 && box.bottom <= section.bottom + 1) return [];
        return [control.id || control.textContent.trim()];
      });
      return {
        clipped,
        overflow: document.documentElement.scrollWidth - innerWidth,
        sideBySide: field.right <= toggle.left && Math.max(field.top, toggle.top) < Math.min(field.bottom, toggle.bottom),
        stacked: field.bottom <= toggle.top,
        policyBesideService: left.right <= service.left && Math.abs(left.top - service.top) <= 1,
        policyAboveService: left.bottom <= service.top,
        regionFits: canvas.measureText(region.selectedOptions[0].text).width <= available + 1,
        regionInOneRow: Math.max(...regionControls.map(box => box.top)) < Math.min(...regionControls.map(box => box.bottom)),
        saveInPanel: panel.contains(save) && save.checkVisibility()
      };
    });
    assert.deepEqual(geometry.clipped, [], width + 'px 控件超出所属分区');
    assert(geometry.overflow <= 1, width + 'px 整页横向溢出');
    assert(geometry.saveInPanel, width + 'px 并发与维护的保存按钮位置错误');
    assert(width > 900 ? geometry.sideBySide : geometry.stacked, width + 'px 并发输入与维护开关布局错误');
    assert(width > 900 ? geometry.policyBesideService : geometry.policyAboveService, width + 'px 配置分区排列错误');
    assert(geometry.regionFits, width + 'px 地区选择文字被截断');
    if (width === 1440) assert(geometry.regionInOneRow, '桌面地区选择、保存与当前地区应同行');
  }
  assert.deepEqual(traffic.external, []);
});


test('the system configuration tab reads, changes and confirms the actual saved mode', async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());
  for (const [width, dark] of [[1440, false], [390, true]]) await t.test(String(width), async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      await interceptDesign(context);
      let mode = { automatic: false, version: 0 };
      let conflictOnce = false;
      const page = await context.newPage();
      await page.route('**/api/admin/payment-approvals/mode', route => {
        if (route.request().method() === 'PUT') {
          if (conflictOnce) {
            conflictOnce = false;
            mode = { automatic: false, version: mode.version + 1 };
            return route.fulfill({ status: 409, json: { message: '模式已被修改' } });
          }
          const input = route.request().postDataJSON();
          assert.equal(input.version, mode.version);
          mode = { automatic: input.automatic, version: mode.version + 1 };
        }
        return route.fulfill({ json: mode });
      });
      await page.goto(origin + '/#/online-recharge/chatgpt');
      await page.locator('button[data-view="config"]').click();
      const frame = page.frameLocator('#main iframe:not([hidden])');
      const field = frame.locator('#payment-automatic');
      await frame.getByText('逐单人工确认', { exact: true }).waitFor({ timeout: 7000 });
      if (dark) await toggleDesignTheme(page);
      assert.equal(await field.isChecked(), false);
      const help = frame.locator('#payment-approval-config details');
      assert.equal(await help.getAttribute('open'), null);
      const summaryBox = await help.locator('summary').boundingBox();
      const titleBox = await frame.locator('#payment-approval-config .panel-title').boundingBox();
      assert(summaryBox.x >= titleBox.x + titleBox.width && Math.abs(summaryBox.y - titleBox.y) < 16);
      if (width <= 900) {
        assert(summaryBox.width >= 44 && summaryBox.height >= 44);
        const toggleBox = await frame.locator('#payment-approval-config .payment-mode-toggle').boundingBox();
        assert(toggleBox.width >= 44 && toggleBox.height >= 44);
      }
      await help.locator('summary').click();
      assert.equal(await help.getAttribute('open'), '');
      await page.keyboard.press('Escape');
      assert.equal(await help.getAttribute('open'), null);

      await frame.locator('#payment-approval-config').scrollIntoViewIfNeeded();
      await field.check();
      await frame.getByText('有未保存更改', { exact: true }).waitFor({ timeout: 4000 });
      await frame.getByRole('button', { name: '保存付款模式' }).click();
      await frame.getByText('新单自动付款', { exact: true }).waitFor({ timeout: 7000 });
      await frame.locator('#payment-mode-feedback').getByText('已保存：新单自动付款', { exact: true }).waitFor({ timeout: 4000 });
      const toast = frame.locator('#message_container .message-item').filter({ hasText: '已保存：新单自动付款' }).first();
      await toast.waitFor({ timeout: 4000 });
      const toastBox = await toast.boundingBox();
      assert(toastBox.y >= 0 && toastBox.y + toastBox.height <= 900, 'toast must appear within visible viewport');
      assert.deepEqual(mode, { automatic: true, version: 1 });
      const overflow = await frame.locator('body').evaluate(b => b.scrollWidth > document.documentElement.clientWidth + 1);
      assert.equal(overflow, false);

      conflictOnce = true;
      await field.uncheck();
      await frame.getByRole('button', { name: '保存付款模式' }).click();
      await frame.locator('#payment-mode-feedback').getByText('模式已被修改，请核对最新配置。', { exact: true }).waitFor({ timeout: 4000 });
      await frame.getByText('逐单人工确认', { exact: true }).waitFor({ timeout: 4000 });
      assert.equal(await field.isChecked(), false);
    } finally { await context.close(); }
  });
});
