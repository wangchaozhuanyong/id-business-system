import { clickMailboxCommand, selectMailboxFilter } from './helpers/mailbox-toolbar.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { root, origin, interceptDesign, settle, toggleDesignTheme } from './helpers/offline-design.mjs';
const { chromium } = await import(process.env.ID_RECHARGE_QA_PLAYWRIGHT ? pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href : 'playwright');
const output = process.env.ID_LAYOUT_QA_OUTPUT || path.join(root, '.runtime/mailbox-rows-20261107');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL, headless: true }), results = [];
const providers = ['google', 'apple', 'microsoft'];
const fixture = Array.from({ length: 2003 }, (_, i) => ({
  id: `fixture-${i}`, email: i === 0 ? 'layout-0000.with-a-long-synthetic-address@example.test' : `layout-${String(i).padStart(4, '0')}@example.test`,
  label: i === 0 ? '合成资料：长备注用于检查换行，不是真实邮箱。'.repeat(2) : `合成记录 ${i}`,
  provider: providers[i % 3], active: i !== 2, authFailed: i === 3,
  expiresAt: i === 1 ? '2020-01-01T00:00:00Z' : '2099-01-01T00:00:00Z', lastQueriedAt: '2026-11-07T03:00:00Z'
}));
const registeredRows = [...fixture].reverse();
try {
  for (const width of (process.env.ID_QA_WIDTHS || '1440,1024,901,900,768,390,320').split(',').map(Number)) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });
    const requests = await interceptDesign(context, { localFixtures: {}, actor: { id: 'synthetic', name: '离线验收', role: 'admin' } });
    let rows = registeredRows, fail = false, failCodes = false, metadataReads = 0;
    const codeReads = [], singleReads = [], mutations = [], errors = [];
    await context.route(origin + '/api/local/tools/mailbox-pool', route => {
      const request = route.request();
      if (request.method() === 'GET') {
        metadataReads++;
        return route.fulfill(fail ? { status: 502, json: { error: '合成读取失败，请重试' } } : { json: { version: 1, defaultValidDays: 30, items: rows } });
      }
      if (request.method() === 'POST') {
        const { id, ids, version } = request.postDataJSON();
        if (ids) {
          codeReads.push({ ids, version });
          if (failCodes) return route.fulfill({ status: 503, json: { error: '合成取码失败' } });
          return route.fulfill({ json: { version, items: ids.map(id => ({ id, code: `SYNTHETIC-${id}-LAYOUT-ONLY` })) } });
        }
        singleReads.push(id);
        return route.fulfill({ json: { code: `SYNTHETIC-${id}-LAYOUT-ONLY` } });
      }
      mutations.push(request.method());
      return route.fulfill({ status: 422, json: { error: '本测试不执行写入' } });
    });
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/#/overview');
    if (theme === 'dark') await toggleDesignTheme(page);
    const drawer = page.locator('#plugin-tool-host');
    await page.goto(origin + '/#/plugins/mailboxes');
    await drawer.locator('#ops-mailbox-pool').waitFor();
    const pool = drawer.locator('#ops-mailbox-pool'), list = pool.locator('.online-tool-mail-list');
    const waitCodes = () => page.waitForFunction(() => {
      const codes = [...document.querySelectorAll('[data-mailbox-code]')];
      return codes.length && codes.every(n => n.textContent.startsWith('SYNTHETIC-'));
    });
    const measure = async label => {
      await settle(page);
      const geometry = await drawer.evaluate(el => {
        const body = el.querySelector('.drawer-body'), viewport = el.querySelector('.online-tool-mail-list');
        const rows = [...el.querySelectorAll('.mailbox-account')].map(n => {
          const r = n.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom };
        });
        const pager = el.querySelector('[data-pagination="operations-mailbox-pool"]');
        const clipped = pager ? [...pager.querySelectorAll('button,input,select')].some(n => { const r = n.getBoundingClientRect(), p = pager.getBoundingClientRect(); return r.width > 0 && (r.left < p.left - 1 || r.right > p.right + 1); }) : false;
        return { rows, overflow: el.scrollWidth > el.clientWidth + 1 || body.scrollWidth > body.clientWidth + 1, clipped, tableOverflow: viewport ? viewport.scrollWidth > viewport.clientWidth : false };
      });
      assert(!geometry.overflow && !geometry.clipped, `${width}/${theme}/${label} overflow`);
      assert(geometry.rows.every((r, i, all) => !i || (Math.abs(r.x - all[0].x) < 1 && r.y >= all[i-1].bottom - 1)), '每个账号必须独占一行');
      if (width <= 900) assert(!geometry.tableOverflow, "手机记录所有内容纵向可达");
      else assert(geometry.rows.every(r => r.height <= 54), `所有记录单行显示，不被长内容撑高 ${width}/${theme}/${label}`);
      results.push({ width, theme, label, geometry, codeReads: codeReads.length });
      if ([1440,390].includes(width)) await page.screenshot({ path: path.join(output, `${label}-${width}-${theme}.png`) });
    };
    await waitCodes();
    assert.equal(await pool.locator('.mailbox-account').count(), 20);
    assert.deepEqual(codeReads, [{ version: 1, ids: fixture.slice(0,20).map(r => r.id) }], '当前页查询码只发送一次请求');
    await measure('first-page');
    const firstRow = pool.locator('.mailbox-account').first();
    const rowHeight = (await firstRow.boundingBox()).height;
    const compact = await firstRow.evaluate(row => {
      const code = row.querySelector('[data-mailbox-code]'), copy = row.querySelector('[data-action="ops-mailbox-pool-copy-query"]');
      const c = code.getBoundingClientRect(), b = copy.getBoundingClientRect();
      const email = row.querySelector('strong');
      return { codeElided: code.scrollWidth > code.clientWidth && getComputedStyle(code).textOverflow === 'ellipsis', emailElided: email.scrollWidth > email.clientWidth, title: email.title, copy: copy.textContent, centerDifference: Math.abs((c.top+c.bottom-b.top-b.bottom)/2), codeHeight:c.height };
    });
    if (width > 900) assert(compact.codeElided && compact.emailElided);
    else {
      await firstRow.getByRole("button", {name:"更多资料"}).click();
      assert(await firstRow.locator("[data-label=最近查询]").isVisible());
      await firstRow.getByRole("button", {name:"收起资料"}).click();
    }
    assert.equal(compact.title, fixture[0].email);
    assert.equal(compact.copy, '复制查询');
    if (width > 900) assert(compact.centerDifference < 1 && compact.codeHeight <= 20);
    await pool.locator('.mailbox-account__more').first().click();
    const actions = page.getByRole('menu', { name: '邮箱操作', exact: true });
    await actions.getByRole('menuitem', { name: '仅复制当前码', exact: true }).waitFor();
    await settle(page);
    assert.equal((await firstRow.boundingBox()).height, rowHeight, '浮层操作不能撑高数据行');
    assert(await actions.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && [...el.querySelectorAll('button')].every(button => { const b = button.getBoundingClientRect(); return b.left >= r.left && b.right <= r.right && b.width >= 44; });
    }), `浮层操作必须完整可用 ${width}/${theme}`);
    await page.keyboard.press('Escape');
    assert.equal(await actions.count(), 0);
    assert.equal(await firstRow.getByRole('button', { name: '绑定邮箱', exact: true }).count(), 0);
    await firstRow.locator('.mailbox-account__more').click();
    await actions.getByRole('menuitem', { name: '更新邮箱', exact: true }).click();
    assert.equal(await actions.count(), 0);
    const operation = page.locator('#drawer[open]');
    assert(await operation.locator('#ops-managed-pool-form').isVisible());
    await operation.getByLabel('查看应用专用密码说明', { exact: true }).click();
    assert(await operation.locator('#ops-managed-pool-form [data-mailbox-credential-help] a[href="https://myaccount.google.com/apppasswords"]').isVisible());
    await operation.getByLabel('查看应用专用密码说明', { exact: true }).press('Escape');
    const editorRect = await operation.locator('#ops-managed-pool-form').boundingBox();
    assert(editorRect.y >= (await operation.locator('.drawer-body').boundingBox()).y - 1 && editorRect.y < 900);
    await operation.getByRole('button', { name: '取消', exact: true }).click();
    const cellCopy = firstRow.locator('.mailbox-account__code [data-action="ops-mailbox-pool-copy-existing"]');
    assert.equal(await cellCopy.isEnabled(), true);
    await cellCopy.click();
    await page.locator('#toast').getByText('买家查询码已复制', { exact: true }).waitFor();
    await page.waitForFunction(async () => await navigator.clipboard.readText() === 'SYNTHETIC-fixture-0-LAYOUT-ONLY');
    assert.deepEqual(singleReads, [fixture[0].id], '手动复制继续使用既有单条读取');
    await pool.getByRole('button', { name: '下一页', exact: true }).click(); await waitCodes();
    assert.equal(await pool.locator('.mailbox-account').first().locator('strong').textContent(), fixture[20].email);
    await measure('second-page');
    for (const size of [10,50]) {
      const before = codeReads.length;
      await pool.getByLabel('每页条数', { exact: true }).selectOption(String(size)); await waitCodes();
      assert.equal(await pool.locator('.mailbox-account').count(), size);
      assert.deepEqual(codeReads.slice(before), [{ version: 1, ids: fixture.slice(0,size).map(r => r.id) }]);
    }
    await pool.locator('.mailbox-account__more').first().click();
    await actions.waitFor();
    await pool.locator('.online-tool-mail-list').evaluate(element => {
      const scrollable = node => node && node.scrollHeight > node.clientHeight + 1 &&
        ['auto', 'scroll'].includes(getComputedStyle(node).overflowY);
      const container = [element, element.closest('.drawer-body')].find(scrollable) || document.scrollingElement;
      container.scrollTop = container.scrollHeight;
    });
    await settle(page);
    const triggerVisible = await firstRow.locator('.mailbox-account__more').evaluate(element => new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        resolve(entry.intersectionRatio > 0);
      });
      observer.observe(element);
    }));
    if (!triggerVisible) {
      assert.equal(await actions.count(), 0, '滚动后操作按钮离开可见区域时关闭菜单');
    } else if (await actions.isVisible()) {
      assert(await actions.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), '共享菜单跟随可见操作按钮且不越出屏幕');
      await page.keyboard.press('Escape');
    }
    await actions.waitFor({ state: 'hidden' });
    await pool.locator('.pagination-jump summary').click();
    await pool.getByLabel('跳至页码', { exact: true }).fill('41');
    await pool.getByRole('button', { name: '跳转', exact: true }).click(); await waitCodes();
    assert.equal(await pool.locator('.mailbox-account').count(), 3);
    assert.equal(await pool.locator('.mailbox-account').last().locator('strong').textContent(), fixture[2002].email);
    assert(await pool.getByRole('button', { name: '下一页', exact: true }).isDisabled());
    await measure('last-page');
    await pool.locator('.mailbox-account__more').last().click();
    await actions.waitFor();
    await settle(page);
    assert(await actions.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), '末行操作浮层不能越出屏幕');
    await page.keyboard.press('Escape');
    const lastMore = pool.locator('.mailbox-account').last().locator('.mailbox-account__more');
    await lastMore.scrollIntoViewIfNeeded();
    const scrollBeforeOperation = await page.evaluate(() => ({ window: scrollY, panel: document.querySelector('#plugin-tool-host .drawer-body').scrollTop }));
    await lastMore.click();
    await actions.getByRole('menuitem', { name: '更新邮箱', exact: true }).click();
    await operation.locator('#ops-managed-pool-form').waitFor();
    await operation.getByRole('button', { name: '取消', exact: true }).click();
    await operation.waitFor({ state: 'hidden' });
    assert.equal(await actions.count(), 0);
    assert.equal(await pool.locator('[data-pagination="operations-mailbox-pool"]').getAttribute('data-page'), '41', '关闭行操作保留最后一页');
    assert.equal(await pool.locator('.mailbox-account').count(), 3);
    assert.deepEqual(await page.evaluate(() => ({ window: scrollY, panel: document.querySelector('#plugin-tool-host .drawer-body').scrollTop })), scrollBeforeOperation, '关闭抽屉保留列表滚动位置');
    const readsBeforeReturn = codeReads.length;
    const metadataBeforeReturn = metadataReads;
    await page.goto(origin + '/#/plugins/websites');
    assert.equal(await page.locator('[data-mailbox-code]').count(), 0);
    await page.goto(origin + '/#/plugins/mailboxes');
    await drawer.locator('#ops-mailbox-pool').waitFor(); await waitCodes();
    assert.deepEqual(codeReads.slice(readsBeforeReturn), [{ version: 1, ids: fixture.slice(2000).map(r => r.id) }],
      '切回复用列表资料，只为最后一页重新取码一次');
    assert.equal(metadataReads, metadataBeforeReturn);
    if (width === 1440 && theme === 'light') {
      await page.goBack();
      await pool.waitFor({ state: 'detached' });
      await page.goForward();
      await waitCodes();
      assert.deepEqual(codeReads.slice(readsBeforeReturn + 1), [{ version: 1, ids: fixture.slice(2000).map(r => r.id) }],
        '浏览器前进、后退各只挂载一次当前页面');
      assert.equal(metadataReads, metadataBeforeReturn);
    }
    assert.equal(await pool.getByLabel('每页条数', { exact: true }).inputValue(), '50');
    assert.equal(await pool.locator('[data-pagination="operations-mailbox-pool"]').getAttribute('data-page'), '41');
    await pool.getByLabel('搜索邮箱池', { exact: true }).fill('layout-1999');
    await page.waitForFunction(() => document.querySelectorAll('#ops-mailbox-pool .mailbox-account').length === 1);
    await waitCodes();
    assert.equal(await pool.locator('.mailbox-account').count(), 1);
    assert.equal(await pool.locator('.mailbox-account strong').textContent(), fixture[1999].email);
    await measure('search');
    await pool.getByLabel('搜索邮箱池', { exact: true }).fill('');
    await selectMailboxFilter(page, 'provider', 'apple');
    await selectMailboxFilter(page, 'status', 'expired'); await waitCodes();
    assert.equal(await pool.locator('.mailbox-account').count(), 1);
    await pool.getByLabel('搜索邮箱池', { exact: true }).fill('不存在');
    await pool.getByText('没有匹配的邮箱', { exact: true }).waitFor(); await measure('no-match');
    // The title help opens in the top layer, includes actual official destinations, and never shifts the form.
    await pool.getByLabel('查看邮箱池说明', { exact: true }).click();
    const help = pool.locator('#mailbox-pool-help');
    await help.getByRole('link', { name: '前往 Google 生成应用专用密码', exact: true }).waitFor();
    for (const [name, href] of [['前往 Google 生成应用专用密码','https://myaccount.google.com/apppasswords'], ['打开 Apple 账户设置','https://account.apple.com/'], ['打开 Outlook 设置邮箱','https://outlook.live.com/mail/']]) {
      assert.equal(await help.getByRole('link', { name, exact: true }).getAttribute('href'), href);
      assert.equal(await help.getByRole('link', { name, exact: true }).getAttribute('target'), '_blank');
    }
    if ([1440,390].includes(width)) await page.screenshot({ path: path.join(output, `help-${width}-${theme}.png`) });
    await pool.getByLabel('查看邮箱池说明', { exact: true }).press('Escape');
    await clickMailboxCommand(page, '绑定邮箱');
    const editor = operation.locator('#ops-managed-pool-form');
    await editor.locator('#ops-managed-email').fill('draft@example.test');
    const fieldTop = (await editor.locator('#ops-managed-email').boundingBox()).y;
    for (const provider of providers) {
      await editor.locator('#ops-managed-provider').selectOption(provider);
      const href = provider === 'google' ? 'https://myaccount.google.com/apppasswords' : provider === 'apple' ? 'https://account.apple.com/' : 'https://outlook.live.com/mail/';
      const trigger = editor.getByLabel(provider === 'microsoft' ? '查看收信服务商说明' : '查看应用专用密码说明', { exact: true });
      await trigger.click();
      await editor.locator(`a[href="${href}"]`).last().waitFor();
      assert(await editor.locator(`a[href="${href}"]`).last().isVisible(), `${width}/${theme}/${provider} 指引应可查看`);
      assert.equal((await editor.locator('#ops-managed-email').boundingBox()).y, fieldTop, '说明和服务商切换不挤动邮箱输入');
      await trigger.press('Escape');
    }
    await operation.getByRole('button', { name: '取消', exact: true }).click();
    await clickMailboxCommand(page, '批量导入');
    await editor.getByLabel('查看收信服务商说明', { exact: true }).click();
    for (const provider of providers) {
      await editor.locator('#ops-managed-batch-provider').selectOption(provider);
      assert(await editor.locator('[data-mailbox-batch-help] a').first().isVisible());
    }
    await operation.getByRole('button', { name: '取消', exact: true }).click();
    await clickMailboxCommand(page, '绑定邮箱');
    assert.equal(await editor.locator('#ops-managed-email').inputValue(), 'draft@example.test');
    await operation.getByRole('button', { name: '取消', exact: true }).click();
    await pool.getByLabel('搜索邮箱池', { exact: true }).fill(''); await waitCodes();
    fail = true;
    await clickMailboxCommand(page, '刷新');
    await pool.getByText('合成读取失败，请重试', { exact: false }).waitFor();
    assert.equal(await pool.locator('.mailbox-account').count(), 1, '刷新失败保留已有结果');
    if (width === 1440 && theme === 'light') {
      fail = false;
      failCodes = true;
      await pool.getByRole('button', { name: '重试', exact: true }).click();
      await pool.locator('[data-mailbox-code]').getByText('读取失败', { exact: true }).waitFor();
      await pool.locator('.mailbox-account__more').click();
      await actions.getByRole('menuitem', { name: '仅复制当前码', exact: true }).click();
      await waitCodes();
      assert.deepEqual(singleReads, [fixture[0].id, fixture[1].id]);
    }
    fail = false; rows = [];
    if (failCodes) await clickMailboxCommand(page, '刷新');
    else await pool.getByRole('button', { name: '重试', exact: true }).click();
    await pool.getByText('邮箱池暂无记录', { exact: true }).waitFor(); await measure('empty');
    assert.deepEqual(errors, []); assert.deepEqual(mutations, []);
    assert.deepEqual(requests.external, []); assert.deepEqual(requests.unavailable, []);
    await context.close();
  }
  await writeFile(path.join(output, 'geometry.json'), JSON.stringify(results,null,2));
  console.log(JSON.stringify({ status:'passed', scenarios:results.length, records:fixture.length, widths:new Set(results.map(r=>r.width)).size, themes:2 }));
} finally { await browser.close(); }
