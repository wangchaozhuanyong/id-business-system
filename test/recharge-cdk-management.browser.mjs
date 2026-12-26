import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { interceptDesign, origin, root, settle, toggleDesignTheme } from './helpers/offline-design.mjs';

const route = '#/online-recharge/cdks';
const chat = '#/online-recharge/chatgpt';
const api = origin + '/integrations/codexdaichong/api/admin/cdks';
const region = '#main > [data-page-region]:not([hidden])';
const activeFrame = region + ' iframe:not([hidden])';
const output = join(root, '.runtime/cdk-management-design-20261202');
const longCode = 'KC-QA-' + 'LONGCODE'.repeat(7);
const usedCode = 'KC-QA-REDEEMED';
const row = (code, plan_type = 'plus', status = 'unused') => ({ code, plan_type, status, shipped: status === 'used' });

async function roleContext(browser, role, viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const traffic = await interceptDesign(context, role ? {
    actor: { id: 'qa-' + role, role, name: 'CDK 管理验收' }, localFixtures: {}
  } : {});
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  return { context, page, traffic, frame: page.frameLocator(activeFrame) };
}

async function checkLayout(view, width) {
  const geometry = await view.evaluate(node => {
    const box = element => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const tools = node.querySelector('.cdk-tools');
    const cell = node.querySelector('#cdk_body .cdk-copy').closest('td');
    return {
      query: box(tools.querySelector('.table-toolbar-filters')), generation: box(tools.querySelector('.cdk-generate')),
      fields: [...tools.querySelectorAll('label[for]')].map(label => [box(label), box(label.control)]),
      toolbar: [...node.querySelectorAll('.batch-actions > button')].map(box),
      list: box(node.querySelector('#cdk_body').closest('.table-container')),
      row: box(cell.closest('tr')), code: box(cell.querySelector('code')),
      rowAction: box(cell.closest('tr').querySelector('.btn-delete')),
      frameWidth: innerWidth, pageWidth: document.documentElement.scrollWidth
    };
  });
  const { query, generation, fields, toolbar, list } = geometry;
  const detail = JSON.stringify(geometry);
  assert.equal(fields.length, 5);
  for (const [label, input] of fields) assert(label.bottom <= input.top + 1 && Math.abs(label.left - input.left) <= 1, detail);
  if (width > 900) {
    assert(query.right < generation.left && Math.abs(query.bottom - generation.bottom) <= 1, detail);
    assert(toolbar.every(box => Math.abs(box.top - toolbar[0].top) <= 1), detail);
  } else {
    assert(query.bottom <= generation.top && toolbar[0].bottom <= toolbar[2].top + 1, detail);
    assert(geometry.code.right <= geometry.row.right + 1 && geometry.code.left >= geometry.row.left - 1, detail);
  }
  assert.equal(toolbar.length, 4);
  assert(toolbar.every(box => box.left >= 0 && box.right <= geometry.frameWidth + 1), detail);
  assert(geometry.rowAction.left >= list.left - 1 && geometry.rowAction.right <= list.right + 1,
    '长码不能挤出行操作 ' + detail);
  assert(geometry.pageWidth <= geometry.frameWidth + 1 && list.top - Math.max(...toolbar.map(box => box.bottom)) >= 8, detail);
}

test('CDK 管理通过侧栏独立访问，查询、生成、选码复制及批量导入使用原接口', { timeout: 90000 }, async t => {
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) {
    await t.test(width + 'px ' + theme, async t => {
      const { context, page, frame, traffic } = await roleContext(browser, 'super', { width, height: width > 900 ? 900 : 844 });
      t.after(() => context.close());
      const errors = [], writes = [], copies = [];
      page.on('pageerror', error => errors.push(error.message));
      await context.exposeBinding('writeFixtureClipboard', (_, text) => copies.push(text));
      await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: value => window.writeFixtureClipboard(value) }
      }));
      const rows = [row(longCode), row(usedCode, 'pro100', 'used'), row('KC-QA-PRO200', 'pro200')];
      await context.route(api + '**', async requestRoute => {
        const request = requestRoute.request();
        const path = new URL(request.url()).pathname.slice(new URL(api).pathname.length);
        if (!path && request.method() === 'GET') return requestRoute.fulfill({ json: rows });
        const body = request.postData() ? request.postDataJSON() : null;
        writes.push({ method: request.method(), path, body });
        if (path === '/generate' && request.method() === 'POST') {
          const generated = Array.from({ length: body.count }, (_, i) => row('KC-QA-NEW-' + (i + 1), body.plan_type));
          rows.push(...generated);
        } else if (path.endsWith('/ship') && request.method() === 'POST') {
          const item = rows.find(item => item.code === decodeURIComponent(path.split('/')[1]));
          assert(item);
          item.shipped = true;
        } else if (path === '/import' && request.method() === 'POST') {
          rows.push(...body.cdks.map(code => row(code)));
        } else {
          return requestRoute.fulfill({ status: 405, json: { success: false } });
        }
        return requestRoute.fulfill({ json: { success: true, insertedCount: body?.cdks?.length || 0 } });
      });
      await page.goto(origin + '/' + chat);
      await frame.locator('#querySection').waitFor();
      const tabs = page.getByRole('navigation', { name: 'ChatGPT 充值功能' });
      assert.equal(await tabs.getByRole('button', { name: 'CDK 管理', exact: true }).count(), 0);
      if (width <= 900) await page.locator('#nav-toggle').click();
      const group = page.locator('#sidebar .nav-group').filter({ has: page.getByRole('button', { name: '代充工作台', exact: true }) });
      const link = group.getByRole('link', { name: 'CDK 管理', exact: true });
      assert.equal(await page.locator('#sidebar a[href="' + route + '"]').count(), 1);
      await link.click();
      await page.waitForURL('**/' + route);
      const view = frame.locator('#cdks.active');
      const table = view.locator('#cdk_body');
      await table.getByText(longCode, { exact: true }).waitFor();
      assert.equal(await link.getAttribute('aria-current'), 'page');
      assert.equal(await page.locator(region).getByRole('navigation', { name: 'ChatGPT 充值功能' }).count(), 0);
      if (theme === 'dark') {
        await toggleDesignTheme(page);
        await frame.locator('html[data-id-theme="dark"]').waitFor({ state: 'attached' });
      }
      await settle(page);
      await checkLayout(view, width);
      await page.mouse.move(width - 1, 1);
      if (width <= 900) await page.waitForFunction(() => document.getElementById('sidebar').getBoundingClientRect().right <= 0);
      await page.screenshot({ path: join(output, 'cdk-' + width + '-' + theme + '.png'), animations: 'disabled' });

      const search = view.getByLabel('搜索激活码', { exact: true });
      const status = view.locator('[data-filter="cdk"]'), plan = view.locator('[data-filter="cdk_plan_type_filter"]');
      await search.fill('QA-NO-MATCH');
      await table.getByText('没有符合条件的激活码', { exact: true }).waitFor();
      await search.fill('');
      await table.getByText(longCode, { exact: true }).waitFor();
      assert.equal(await table.locator('.cdk-copy code').count(), rows.length);
      await search.fill('REDEEMED');
      await table.getByText(longCode, { exact: true }).waitFor({ state: 'hidden' });
      assert.equal(await table.locator('tr').count(), 1);
      await search.fill('');
      await status.locator('.filter-trigger').click();
      await status.getByRole('button', { name: '已使用', exact: true }).click();
      await plan.locator('.filter-trigger').click();
      await plan.getByRole('button', { name: 'Pro 100', exact: true }).click();
      assert.deepEqual(await table.locator('.cdk-copy code').allTextContents(), [usedCode]);
      await status.locator('.filter-trigger').click();
      await status.getByRole('button', { name: '全部状态', exact: true }).click();
      await plan.locator('.filter-trigger').click();
      await plan.getByRole('button', { name: '全部套餐', exact: true }).click();

      const actions = view.locator('.batch-actions');
      await actions.getByRole('button', { name: '选中本页未使用' }).click();
      const selected = [longCode, 'KC-QA-PRO200'];
      assert.equal(await table.locator('input:checked').count(), selected.length);
      await actions.getByRole('button', { name: '复制', exact: true }).click();
      await table.locator('tr').filter({ hasText: longCode }).locator('[title="已出库"]').waitFor();
      assert.deepEqual(copies, [selected.join('\n')]);
      assert.deepEqual(writes.map(entry => entry.path).sort(), selected.map(code => '/' + code + '/ship').sort());

      await view.getByLabel('生成套餐', { exact: true }).selectOption('pro500');
      await view.getByLabel('数量', { exact: true }).fill('2');
      await view.getByRole('button', { name: '生成', exact: true }).click();
      await table.getByText('KC-QA-NEW-2', { exact: true }).waitFor();
      assert.deepEqual(writes.at(-1), { method: 'POST', path: '/generate', body: { count: 2, plan_type: 'pro500' } });
      await view.getByRole('button', { name: '批量导入', exact: true }).click();
      const importBox = view.locator('#cdk_import_box');
      const hint = importBox.locator('.title-help');
      await hint.locator('.title-description').waitFor({ state: 'hidden' });
      await hint.locator('summary').click();
      await hint.locator('.title-description').waitFor();
      await hint.locator('summary').press('Escape');
      await hint.locator('.title-description').waitFor({ state: 'hidden' });
      const importLayout = await importBox.evaluate(box => {
        const input = box.querySelector('textarea').getBoundingClientRect();
        const submit = box.querySelector('.import-actions > button').getBoundingClientRect();
        const batch = box.parentElement.querySelector('.batch-actions').getBoundingClientRect();
        return input.width > 0 && input.bottom <= submit.top + 1 && submit.bottom <= batch.top + 1 &&
          input.left >= 0 && input.right <= innerWidth + 1 && submit.right <= innerWidth + 1;
      });
      assert(importLayout, '导入输入、提交和列表批量操作应按顺序完整可见');
      const imported = ['KC-QA-IMPORT-A', 'KC-QA-IMPORT-B'];
      await importBox.locator('textarea').fill(imported.join(',') + '\n' + imported[0]);
      await importBox.getByRole('button', { name: '解析并导入' }).click();
      await table.getByText(imported[1], { exact: true }).waitFor();
      assert.deepEqual(writes.at(-1), { method: 'POST', path: '/import', body: { cdks: imported } });
      assert.equal(writes.length, 4);
      assert.deepEqual(traffic.external, []);
      assert.deepEqual(errors, []);
    });
  }
});

test('CDK 直达仅向超级管理员和设计预览展示，其他角色不加载激活码', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const role of [null, 'super', 'admin', 'finance', 'supervisor', 'employee', 'registrar']) await t.test(role || '设计预览', async t => {
    const { context, page, frame } = await roleContext(browser, role, { width: 1280, height: 900 });
    t.after(() => context.close());
    let reads = 0;
    await context.route(api, route => { reads++; return route.fulfill({ json: [] }); });
    await page.goto(origin + '/' + route);
    const link = page.locator('#sidebar a[href="' + route + '"]');
    if (!role || role === 'super') {
      await frame.locator('#cdks.active #cdk_search').waitFor();
      await frame.locator('#cdk_body').getByText('暂无激活码', { exact: true }).waitFor();
      assert(reads > 0);
      assert.equal(await link.getAttribute('aria-current'), 'page');
      return;
    }
    await page.getByText('当前账号无权打开此页面', { exact: true }).waitFor();
    const group = page.locator('#sidebar').getByRole('button', { name: '代充工作台', exact: true });
    if (await group.count() && await group.getAttribute('aria-expanded') === 'false') await group.click();
    assert.equal(await link.count(), 0);
    assert.equal(await page.locator(activeFrame).count(), 0);
    assert.equal(reads, 0);
  });
});
