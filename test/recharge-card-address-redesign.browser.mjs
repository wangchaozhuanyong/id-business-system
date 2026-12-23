import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { interceptDesign, origin, settle, toggleDesignTheme } from './helpers/offline-design.mjs';

test('银行卡池 5 态分表统计、停用与报废区分、右侧导入抽屉及一键批量删除', { timeout: 60_000 }, async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const prefix = origin + '/integrations/codexdaichong/api/admin/cards';

  for (const [width, dark] of [[1440, false], [390, true]]) {
    await t.test(`${width}-${dark ? 'dark' : 'light'}`, async t => {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      t.after(() => context.close());
      const traffic = await interceptDesign(context, {
        actor: { id: 'card-redesign-super', name: '离线超管', role: 'super' },
        localFixtures: { 'card-types': { version: 1, items: [{ id: 'type-1', name: '样例卡', active: true }], assignments: {} } }
      });

      const policy = { version: 2, strict: true, reuseLimits: { plus: 4, pro100: 1, pro200: 1, pro500: 1 } };
      let cards = [
        { id: 1, last4: '1111', card_number: '4111111111111111', is_active: 1, status: '正常', usage_count: 1, allowed_plans: ['plus'] },
        { id: 2, last4: '2222', card_number: '4222222222222222', is_active: 1, status: '正常', usage_count: 4, allowed_plans: ['plus'] },
        { id: 3, last4: '3333', card_number: '4333333333333333', is_active: 0, status: '已报废', usage_count: 0, allowed_plans: ['pro100'] },
        { id: 4, last4: '4444', card_number: '4444444444444444', is_active: 0, status: '正常', usage_count: 0, allowed_plans: ['pro200'] },
        { id: 5, last4: '5555', card_number: '4555555555555555', is_active: 1, status: '正常', usage_count: 0, allowed_plans: ['pro100', 'pro200'] }
      ];
      const batchDeletes = [];
      await context.route(prefix, route =>
        route.fulfill({ json: { success: true, cards, planPolicy: policy } }));
      await context.route(prefix + '/batch-delete', route => {
        const body = route.request().postDataJSON();
        batchDeletes.push(body.ids);
        const drop = new Set(body.ids);
        cards = cards.filter(c => !drop.has(c.id));
        return route.fulfill({ json: { success: true, total: body.ids.length, deleted: body.ids.length, missing: 0, failed: [] } });
      });

      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(origin + '/#/staff/finance/cards');
      if (dark) await toggleDesignTheme(page);
      const frame = page.frameLocator('iframe[data-view="cards"]:visible');
      await frame.locator('#card_pool_list_body tr').first().waitFor();

      // 1. Mutually exclusive 5-tab counts: all=5, available=2 (id 1,5), exhausted=1 (id 2), retired=1 (id 3), disabled=1 (id 4)
      assert.equal(await frame.locator('[data-card-tab-count="all"]').textContent(), '5');
      assert.equal(await frame.locator('[data-card-tab-count="available"]').textContent(), '2');
      assert.equal(await frame.locator('[data-card-tab-count="exhausted"]').textContent(), '1');
      assert.equal(await frame.locator('[data-card-tab-count="retired"]').textContent(), '1');
      assert.equal(await frame.locator('[data-card-tab-count="disabled"]').textContent(), '1');

      // 2. Per-plan remaining quota pills: Plus=3次/1张, Pro 100=1次/1张, Pro 200=1次/1张, Pro 500=0次/0张
      const quotasText = await frame.locator('#card_pool_plan_quotas').textContent();
      assert.match(quotasText, /Plus\s*3 次\/1 张/);
      assert.match(quotasText, /Pro 100\s*1 次\/1 张/);
      assert.match(quotasText, /Pro 200\s*1 次\/1 张/);
      assert.match(quotasText, /Pro 500\s*0 次\/0 张/);

      // 3. Manually disabled card (id 4) renders "已关闭" (NOT "已报废") and appears under "已关闭" tab
      await frame.locator('[data-card-tab="disabled"]').click();
      assert.equal(await frame.locator('#card_pool_list_body tr').count(), 1);
      assert.match(await frame.locator('#card_pool_list_body tr').first().textContent(), /4444444444444444/);
      assert.match(await frame.locator('#card_pool_list_body tr .status-disabled').textContent(), /已关闭/);
      assert.equal(await frame.locator('#card_pool_list_body tr .status-failed').count(), 0);

      // 4. Right-side import drawer opens smoothly, closes with Escape, and has zero horizontal overflow
      await frame.getByRole('button', { name: '批量导入', exact: true }).click();
      const drawer = frame.locator('#card_pool_import_box');
      await drawer.waitFor({ state: 'visible' });
      const drawerGeometry = await drawer.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return {
          position: getComputedStyle(node).position,
          rightDelta: Math.abs(innerWidth - rect.right),
          overflow: node.scrollWidth > node.clientWidth + 1
        };
      });
      assert.equal(drawerGeometry.position, 'fixed');
      assert(drawerGeometry.rightDelta <= 2, '批量导入抽屉必须贴右侧展开');
      assert.equal(drawerGeometry.overflow, false);
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });

      // 5. Switch back to "全部" and use smart one-click delete for retired + exhausted (id 3 & id 2)
      await frame.locator('[data-card-tab="all"]').click();
      const batchDelBtn = frame.locator('#card_plan_batch_delete');
      assert.equal(await batchDelBtn.textContent(), '一键删报废/用满 (2)');
      await batchDelBtn.click();
      await frame.locator('#admin_confirm_ok').click();
      await frame.locator('[data-card-tab-count="all"]').getByText(/^3$/).waitFor();
      assert.deepEqual(batchDeletes[0].sort((a, b) => a - b), [2, 3]);
      assert.equal(await frame.locator('[data-card-tab-count="retired"]').textContent(), '0');
      assert.equal(await frame.locator('[data-card-tab-count="exhausted"]').textContent(), '0');

      // 6. Select-all checkbox + batch delete remaining selected
      await frame.locator('#card_pool_select_all').check();
      assert.equal(await batchDelBtn.textContent(), '删除所选 3 张');
      await batchDelBtn.click();
      await frame.locator('#admin_confirm_ok').click();
      await frame.locator('[data-card-tab-count="all"]').getByText(/^0$/).waitFor();
      assert.deepEqual(batchDeletes[1].sort((a, b) => a - b), [1, 4, 5]);

      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      assert.deepEqual(errors, []);
      assert.deepEqual(traffic.external, []);
    });
  }
});

test('免税地址池区分已使用/未使用、解锁已使用删除、批量清空、右侧抽屉新增与自动补池开关', { timeout: 60_000 }, async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const base = origin + '/integrations/codexdaichong/api/admin/addresses';

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const traffic = await interceptDesign(context, {
    actor: { id: 'addr-redesign-super', name: '离线超管', role: 'super' }
  });

  let addresses = [
    { id: 101, region: 'US', line1: '100 Main St', city: 'Salem', state: 'Oregon', postal_code: '97301', country: 'US', is_bound: 0 },
    { id: 102, region: 'US', line1: '200 Pine St', city: 'Wilmington', state: 'Delaware', postal_code: '19801', country: 'US', is_bound: 1, bound_card_id: 88, bound_at: '2026-12-21T02:00:00Z' },
    { id: 103, region: 'US', line1: '300 Oak Ave', city: 'Missoula', state: 'Montana', postal_code: '59801', country: 'US', is_bound: 1, bound_card_id: 89, bound_at: '2026-12-21T03:00:00Z' }
  ];
  let autoState = { enabled: true, minUnused: 10, replenishCount: 20, supported: true };
  const batchCalls = [];
  let replenishChecks = 0;

  await context.route(base + '?*', route =>
    route.fulfill({ json: { success: true, addresses } }));
  await context.route(base + '/auto-replenish', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      autoState = { ...autoState, enabled: Boolean(body.enabled) };
    }
    return route.fulfill({ json: { success: true, ...autoState } });
  });
  await context.route(base + '/auto-replenish/check', route => {
    replenishChecks++;
    addresses.push({ id: 200 + replenishChecks, region: 'US', line1: '999 Auto St', city: 'Portland', state: 'Oregon', postal_code: '97201', country: 'US', is_bound: 0 });
    return route.fulfill({ json: { success: true, replenished: true, added: 1 } });
  });
  await context.route(base + '/batch-delete', route => {
    const body = route.request().postDataJSON();
    batchCalls.push(body);
    if (body.scope === 'bound') {
      const before = addresses.length;
      addresses = addresses.filter(a => Number(a.is_bound) !== 1);
      return route.fulfill({ json: { success: true, deleted: before - addresses.length } });
    }
    const drop = new Set(body.ids || []);
    const before = addresses.length;
    addresses = addresses.filter(a => !drop.has(a.id));
    return route.fulfill({ json: { success: true, deleted: before - addresses.length } });
  });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(origin + '/integrations/codexdaichong/admin?view=tax_addresses');
  await page.locator('#address_list_body tr').first().waitFor();

  // 1. 3-tab counts
  assert.equal(await page.locator('[data-address-tab-count="all"]').textContent(), '3');
  assert.equal(await page.locator('[data-address-tab-count="unused"]').textContent(), '1');
  assert.equal(await page.locator('[data-address-tab-count="used"]').textContent(), '2');

  // 2. Switch to "已使用" tab: delete button is ENABLED (unlocked!), shows bound_card_id
  await page.locator('[data-address-tab="used"]').click();
  assert.equal(await page.locator('#address_list_body tr').count(), 2);
  const firstUsedRow = page.locator('#address_list_body tr').first();
  assert.match(await firstUsedRow.textContent(), /已使用/);
  assert.match(await firstUsedRow.textContent(), /卡 #88/);
  assert.equal(await firstUsedRow.locator('button[title="删除归档此已使用地址"]').isDisabled(), false);

  // 3. One-click clear used addresses
  await page.locator('#address_clear_used_btn').click();
  await page.locator('#admin_confirm_ok').click();
  await page.locator('[data-address-tab-count="used"]').getByText(/^0$/).waitFor();
  assert.equal(batchCalls[0].scope, 'bound');

  // 4. Right-side drawer for 手动新增 opens & closes on Escape
  await page.getByRole('button', { name: '手动新增', exact: true }).click();
  const formDrawer = page.locator('#address_form_box');
  await formDrawer.waitFor({ state: 'visible' });
  assert.equal(await formDrawer.evaluate(n => getComputedStyle(n).position), 'fixed');
  await page.keyboard.press('Escape');
  await formDrawer.waitFor({ state: 'hidden' });

  // 5. Manual replenish button adds address + auto-replenish toggle works
  await page.locator('#address_replenish_now_btn').click();
  await page.locator('[data-address-tab-count="unused"]').getByText(/^2$/).waitFor();
  assert.equal(replenishChecks, 1);

  await page.locator('#address_auto_replenish_btn').click();
  await page.locator('#address_auto_replenish_btn').getByText(/自动补池：已关闭/).waitFor();
  assert.equal(autoState.enabled, false);

  // 6. Select all in "未使用" tab + delete selected
  await page.locator('[data-address-tab="unused"]').click();
  await page.locator('#address_select_all').check();
  await page.locator('#address_batch_delete_btn').click();
  await page.locator('#admin_confirm_ok').click();
  await page.locator('[data-address-tab-count="all"]').getByText(/^0$/).waitFor();
  assert.equal(batchCalls[1].ids.length, 2);

  await settle(page);
  assert.deepEqual(errors, []);
  assert.deepEqual(traffic.external, []);
});
