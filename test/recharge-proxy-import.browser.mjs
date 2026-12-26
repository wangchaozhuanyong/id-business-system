import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { interceptDesign, origin, root, settle, toggleDesignTheme } from './helpers/offline-design.mjs';
import { tableColumnAlignment } from './helpers/table-column-alignment.mjs';

const activePage = '#main > [data-page-region]:not([hidden])';
const proxyRoute = '#/online-recharge/proxies';
const proxyLink = '#sidebar a[href="' + proxyRoute + '"]';

async function openProxyFromSidebar(page) {
  if (page.viewportSize().width <= 900) await page.locator('#nav-toggle').click();
  const group = page.locator('#sidebar .nav-group').filter({ has: page.getByRole('button', { name: '代充工作台', exact: true }) });
  const toggle = group.getByRole('button', { name: '代充工作台', exact: true });
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  const link = group.getByRole('link', { name: '代理池', exact: true });
  assert.equal(await page.locator(proxyLink).count(), 1);
  assert.equal(await link.innerText(), '代理池');
  await link.click();
  await page.waitForURL('**/' + proxyRoute);
  assert.equal(await link.getAttribute('aria-current'), 'page');
}

async function assertProxyLayout(frame, width) {
  const geometry = await frame.locator('#proxies').evaluate(node => {
    const bounds = (element) => {
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const field = id => ({
      label: bounds(node.querySelector('label[for="' + id + '"]')),
      control: bounds(node.querySelector('#' + id))
    });
    const input = node.querySelector('#proxy_add_input');
    const listPanel = node.querySelector('#proxy_pool_body').closest('.panel');
    const listHeader = listPanel.querySelector('.proxy-pool-list-header');
    const refreshBtn = listHeader.querySelector('[onclick*="loadProxyPool"]');
    const checkBtn = listHeader.querySelector('[onclick*="testAllSavedProxies"]');
    return {
      country: field('proxy_add_country'), type: field('proxy_add_type'), address: field('proxy_add_input'),
      save: bounds(node.querySelector('[onclick*="saveProxyPool"]')),
      entry: bounds(input.closest('.panel')), list: bounds(listPanel),
      listTitle: bounds(listHeader.querySelector('.panel-title')),
      searchLabel: bounds(listHeader.querySelector('label[for="proxy_pool_search"]')),
      searchInput: bounds(listHeader.querySelector('#proxy_pool_search')),
      selectedCount: bounds(listHeader.querySelector('#proxy_pool_selected_count')),
      batchDelete: bounds(listHeader.querySelector('#proxy_pool_batch_delete_btn')),
      refreshBtn: bounds(refreshBtn),
      checkBtn: bounds(checkBtn)
    };
  });
  const { country, type, address, save, entry, list, listTitle, searchLabel, searchInput, selectedCount, batchDelete, refreshBtn, checkBtn } = geometry;
  const reason = JSON.stringify({ width, geometry });
  assert(searchLabel.right - searchLabel.left <= 2 && searchLabel.bottom - searchLabel.top <= 2,
    '搜索代理 sr-only 标签应视觉隐藏 ' + reason);
  if (width >= 1440) {
    const items = [listTitle, searchInput, selectedCount, batchDelete, refreshBtn, checkBtn];
    const centerY = b => (b.top + b.bottom) / 2;
    const ys = items.map(centerY);
    assert(Math.max(...ys) - Math.min(...ys) <= 4, '桌面端已保存代理头部与工具栏应在同一行 ' + reason);
    for (let i = 1; i < items.length; i++) {
      assert(items[i - 1].right <= items[i].left + 1, '桌面端单行控件不应重叠 ' + reason);
    }
  }
  for (const field of [country, type, address]) {
    assert(field.label.bottom <= field.control.top + 1, '字段名称应位于控件上方 ' + reason);
  }
  if (width > 900) {
    assert(entry.right < list.left && Math.abs(entry.top - list.top) <= 2, '操作面板位于左侧，数据表位于右侧 ' + reason);
    assert(country.control.bottom <= type.label.top && type.control.bottom <= address.label.top + 1,
      '左侧操作栏内国家、类型与地址依次纵向排列 ' + reason);
  } else {
    assert(Math.max(country.control.bottom, type.control.bottom) <= address.label.top + 1,
      '窄屏批量地址应位于国家与类型下方 ' + reason);
    assert(entry.bottom <= list.top + 1 && Math.abs(entry.left - list.left) <= 1 && Math.abs(entry.right - list.right) <= 1,
      '窄屏操作面板应在列表上方 ' + reason);
  }
  assert(address.control.bottom <= save.top + 1 && save.bottom <= entry.bottom,
  '保存操作应在表单内 ' + reason);
}

test('代理国家和类型必选，批量保存、补录类型及慢响应保留后续输入', { timeout: 90_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const output = root + '/.runtime/proxy-types/browser';
  await mkdir(output, { recursive: true });
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const actor = { id: 'proxy-admin', role: 'admin', name: '代理池管理员' };
    const { external } = await interceptDesign(context, { actor, localFixtures: {} });
    let fail = true, editFail = true, typeConflict = true, release, pending;
    const writes = [], edits = [], typeEdits = [];
    const proxy = id => ({
      id, is_active: true, protocol: 'socks5', proxy_url_masked: 'socks5://proxy-' + id + '.example.test:1080'
    });
    const rows = [proxy(1), proxy(2)];
    const labels = new Map([[1, null], [2, 'PH']]);
    const types = new Map([[2, 'dynamic_residential']]);
    const checks = [{ proxyId: 2, status: 'verified', countryCode: 'MX', ip: '203.0.113.42',
      checkedAt: '2026-11-11T02:00:00.000Z', latencyMs: 32 }];
    const api = origin + '/integrations/codexdaichong/api/admin/';
    await context.route(api + 'recharge-routing', route => route.fulfill({ json: {
      success: true, version: 1, audit: [], auditCount: 0, checks,
      regions: { PH: { label: '菲律宾', currency: 'PHP' }, EG: { label: '埃及', currency: 'EGP' } },
      plans: { plus: 'PH', pro100: 'EG', pro200: 'PH', pro500: 'EG' },
      proxyCountries: [{ code: 'PH', name: '菲律宾' }, { code: 'EG', name: '埃及' }, { code: 'MX', name: '墨西哥' }],
      proxyLabels: Array.from(labels, ([proxyId, countryCode]) => ({ proxyId, countryCode })),
      proxyTypes: Array.from(types, ([proxyId, proxyType]) => ({ proxyId, proxyType }))
    } }));
    await context.route(api + 'recharge-routing/proxies/*/country', route => {
      const id = Number(new URL(route.request().url()).pathname.split('/').at(-2));
      const body = route.request().postDataJSON();
      edits.push(body);
      if (editFail) return route.fulfill({ status: 503, json: { success: false, message: '合成标注失败' } });
      labels.set(id, body.countryCode);
      return route.fulfill({ json: { success: true, proxyId: id, countryCode: body.countryCode } });
    });
    await context.route(api + 'recharge-routing/proxies/1/type', route => {
      const body = route.request().postDataJSON();
      typeEdits.push(body);
      if (typeConflict) {
        typeConflict = false;
        types.set(1, 'static_residential');
        return route.fulfill({ status: 409, json: { success: false, message: '合成类型冲突' } });
      }
      types.set(1, body.proxyType);
      return route.fulfill({ json: { success: true, proxyId: 1, proxyType: body.proxyType } });
    });
    await context.route(api + 'recharge-routing/proxies/1/check', route => {
      const result = { proxyId: 1, status: 'verified', countryCode: 'MX', ip: '203.0.113.17',
        checkedAt: '2026-11-11T02:05:00.000Z' };
      checks.push(result);
      return route.fulfill({ json: { success: true, ok: true, latencyMs: 30, ...result } });
    });
    const deletedIds = [];
    await context.route(api + 'proxies/*', async route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      const id = Number(new URL(route.request().url()).pathname.split('/').at(-1));
      deletedIds.push(id);
      const index = rows.findIndex(item => item.id === id);
      if (index >= 0) rows.splice(index, 1);
      labels.delete(id);
      types.delete(id);
      return route.fulfill({ json: { success: true } });
    });
    await context.route(api + 'proxies', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { success: true, proxies: rows } });
      const body = route.request().postDataJSON();
      writes.push(body);
      if (pending) await pending;
      if (fail) return route.fulfill({ status: 503, json: { success: false, message: '合成失败' } });
      for (const _ of body.proxies) {
        const id = rows.length + 1;
        rows.push(proxy(id));
        labels.set(id, body.countryCode);
        types.set(id, body.proxyType);
      }
      return route.fulfill({ json: { success: true, added: body.proxies.length, proxyType: body.proxyType, message: '已保存代理' } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/#/online-recharge/chatgpt');
    const frame = page.frameLocator(activePage + ' iframe:not([hidden])');
    await frame.locator('#querySection').waitFor();
    if (theme === 'dark') await toggleDesignTheme(page);
    assert.equal(await page.getByRole('navigation', { name: 'ChatGPT 充值功能' })
      .getByRole('button', { name: '代理池', exact: true }).count(), 0);
    await openProxyFromSidebar(page);
    const input = frame.locator('#proxy_add_input');
    await input.waitFor();
    assert.equal(await page.locator(activePage).getByRole('navigation', { name: 'ChatGPT 充值功能' }).count(), 0);
    const country = frame.getByRole('combobox', { name: '代理国家', exact: true });
    const type = frame.getByRole('combobox', { name: '代理类型', exact: true });
    await country.locator('option[value="MX"]').waitFor({ state: 'attached' });
    assert.deepEqual(await country.locator('option').allTextContents(), ['请选择代理国家', '菲律宾（PH）', '埃及（EG）', '墨西哥（MX）']);
    assert(await country.getAttribute('required') !== null);
    assert(await type.getAttribute('required') !== null);
    assert.deepEqual(await type.locator('option').allTextContents(), ['请选择代理类型', '动态住宅', '静态住宅', '独享静态住宅', '移动代理']);
    await assertProxyLayout(frame, width);
    assert.equal(await frame.locator('#proxy_pool_scroll_hint').isVisible(), false);
    const legacy = frame.locator('#proxy_country_1');
    const legacyType = frame.locator('#proxy_type_1');
    const measured = frame.locator('#proxy_ip_2');
    await legacy.getByText('待标注', { exact: true }).waitFor();
    await frame.getByRole('columnheader', { name: '标注国家', exact: true }).waitFor();
    await frame.getByRole('columnheader', { name: '代理类型', exact: true }).waitFor();
    await legacyType.getByText('未设置', { exact: true }).waitFor();
    await frame.locator('#proxy_type_2').getByText('动态住宅', { exact: true }).waitFor();
    await frame.locator('#proxy_type_2').getByText('仅手动 · 缺 {session}', { exact: true }).waitFor();
    await frame.getByRole('columnheader', { name: '实测出口', exact: true }).waitFor();
    await frame.locator('#proxy_country_2').getByText('国家不一致', { exact: true }).waitFor();
    assert.deepEqual(await measured.locator(':scope > *').allTextContents(), ['203.0.113.42', '墨西哥（MX）']);
    assert.equal(await frame.locator('#proxy_check_2').innerText(), '活跃');
    assert.equal(await frame.locator('#proxy_lat_2').innerText(), '32ms');
    await settle(page);
    await page.screenshot({ path: `${output}/proxy-types-${width}-${theme}.png` });
    if (await frame.locator('html').evaluate(() => innerWidth <= 900)) {
      const geometry = await legacyType.evaluate(node => {
        const cell = node.closest('td'), viewport = cell.closest('.table-container');
        return { label: cell.dataset.fieldLabel, width: viewport.clientWidth, content: viewport.scrollWidth };
      });
      assert.equal(geometry.label, '代理类型');
      assert(geometry.content <= geometry.width + 1, '手机代理记录按字段换行展示');
    } else {
      const columns = await tableColumnAlignment(frame.locator('.proxy-pool-table'));
      assert(columns.measurements >= 7, '应测量普通值及代理协议、地址和实测出口文字');
      assert.deepEqual(columns.findings, [], '代理表头与同列实际文字应对齐');
    }
    const hint = frame.locator('#proxy_add_hint');
    const save = frame.getByRole('button', { name: '保存到代理池', exact: true });
    const raw = 'Socks5://gate.example.test:8082:example-res-country-ph-session-12345678:synthetic-pass';
    const canonical = 'socks5://example-res-country-ph-session-12345678:synthetic-pass@gate.example.test:8082';
    await input.fill(raw + '\n' + canonical);
    await input.dispatchEvent('paste');
    await hint.filter({ hasText: /已识别 1 条.*去重 1 条/ }).waitFor();
    assert.equal(await input.inputValue(), canonical);
    await save.click();
    await hint.filter({ hasText: '请选择代理国家' }).waitFor();
    assert.equal(writes.length, 0);
    await country.selectOption('PH');
    await save.click();
    await hint.filter({ hasText: '请选择代理类型' }).waitFor();
    assert.equal(writes.length, 0);
    await type.selectOption('dedicated_static_residential');
    await save.click();
    await hint.filter({ hasText: '输入已保留' }).waitFor();
    assert.equal(await input.inputValue(), canonical);
    assert.equal(await country.inputValue(), 'PH');
    assert.equal(await type.inputValue(), 'dedicated_static_residential');
    assert.deepEqual(writes[0], { proxies: [canonical], countryCode: 'PH', proxyType: 'dedicated_static_residential' });
    fail = false;
    await save.click();
    await frame.locator('#proxy_country_3').getByText('菲律宾（PH）', { exact: true }).waitFor();
    await frame.locator('#proxy_type_3').getByText('独享静态住宅', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), '');
    assert.equal(await country.inputValue(), '');
    assert.equal(await type.inputValue(), '');
    assert.equal(writes.length, 2);
    await legacy.getByRole('button', { name: '补标', exact: true }).click();
    const editor = legacy.getByRole('combobox', { name: '代理国家标注', exact: true });
    await editor.selectOption('EG');
    await legacy.getByRole('button', { name: '保存标注', exact: true }).click();
    await legacy.getByText('合成标注失败', { exact: true }).waitFor();
    assert.equal(await editor.inputValue(), 'EG');
    editFail = false;
    await legacy.getByRole('button', { name: '保存标注', exact: true }).click();
    await legacy.getByText('埃及（EG）', { exact: true }).waitFor();
    assert.deepEqual(edits.at(-1), { countryCode: 'EG', expectedCountryCode: null });
    await frame.locator('#proxy_row_1').getByRole('button', { name: '检测', exact: true }).click();
    await legacy.getByText('国家不一致', { exact: true }).waitFor();
    await frame.locator('#proxy_ip_1').getByText('墨西哥（MX）', { exact: true }).waitFor();
    assert.equal(await frame.locator('#proxy_check_1').innerText(), '活跃');
    assert.equal(labels.get(1), 'EG');
    await legacyType.getByRole('button', { name: '设置类型', exact: true }).click();
    const typeEditor = legacyType.getByRole('combobox', { name: '已保存代理类型' });
    await typeEditor.selectOption('mobile');
    await legacyType.getByRole('button', { name: '保存类型', exact: true }).click();
    await legacyType.getByText('合成类型冲突', { exact: true }).waitFor();
    assert.equal(await typeEditor.inputValue(), 'mobile');
    await legacyType.getByRole('button', { name: '取消', exact: true }).click();
    await legacyType.getByRole('button', { name: '修改类型', exact: true }).click();
    assert.equal(await typeEditor.inputValue(), 'mobile');
    await legacyType.getByRole('button', { name: '保存类型', exact: true }).click();
    await legacyType.getByText('移动代理', { exact: true }).waitFor();
    assert.deepEqual(typeEdits, [
      { proxyType: 'mobile', expectedProxyType: null },
      { proxyType: 'mobile', expectedProxyType: 'static_residential' }
    ]);

    const invalid = raw + '\nhttps://api.example.test/extract?id=synthetic';
    await country.selectOption('MX');
    await type.selectOption('static_residential');
    await input.fill(invalid);
    await save.click();
    assert.match(await hint.innerText(), /第 2 行.*整批未保存/);
    assert.equal(writes.length, 2);
    assert.equal(await input.inputValue(), invalid);
    await input.fill(raw.replace('8082', '8083') + '\n' + raw.replace('8082', '8084'));
    pending = new Promise(resolve => { release = resolve; });
    await save.click();
    await frame.locator('#proxy_add_input[data-saving="true"]').waitFor();
    await input.fill('gate.example.test:1080:next-user:next-synthetic-pass');
    await country.selectOption('EG');
    await type.selectOption('mobile');
    release();
    await frame.locator('#proxy_add_input[data-saving="true"]').waitFor({ state: 'detached' });
    assert.equal(await input.inputValue(), 'gate.example.test:1080:next-user:next-synthetic-pass');
    assert.equal(await country.inputValue(), 'EG');
    assert.equal(await type.inputValue(), 'mobile');
    assert.deepEqual([writes.at(-1).countryCode, writes.at(-1).proxyType, writes.at(-1).proxies.length], ['MX', 'static_residential', 2]);
    for (const id of [4, 5]) await frame.locator('#proxy_type_' + id).getByText('静态住宅', { exact: true }).waitFor();
    await input.focus();
    await input.blur();
    const pendingInput = await input.inputValue();
    assert.equal(pendingInput, 'socks5://next-user:next-synthetic-pass@gate.example.test:1080');
    await page.evaluate(() => { location.hash = '/online-recharge/chatgpt'; });
    await frame.locator('#querySection').waitFor();
    await openProxyFromSidebar(page);
    await input.waitFor();
    assert.equal(await input.inputValue(), pendingInput);
    assert.equal(await country.inputValue(), 'EG');
    assert.equal(await type.inputValue(), 'mobile');
    assert.equal(writes.length, 3, '返回保留录入状态，不能重复保存');
    await type.selectOption('mobile');
    await hint.filter({ hasText: /仅可用于手动充值/ }).waitFor();
    const search = frame.locator('#proxy_pool_search');
    const batchDelete = frame.locator('#proxy_pool_batch_delete_btn');
    const batchCheck = frame.locator('#proxy_pool_batch_check_btn');
    const batchTypeSelect = frame.locator('#proxy_pool_batch_type_select');
    const batchTypeBtn = frame.locator('#proxy_pool_batch_type_btn');
    const selectedCount = frame.locator('#proxy_pool_selected_count');
    assert.equal(await batchDelete.isDisabled(), true);
    assert.equal(await batchCheck.isDisabled(), true);
    assert.equal(await batchTypeSelect.isDisabled(), true);
    assert.equal(await batchTypeBtn.isDisabled(), true);
    await search.fill('203.0.113.42');
    await search.press('Enter');
    await frame.locator('#proxy_pool_body tr').first().waitFor();
    assert.equal(await frame.locator('#proxy_pool_body tr').count(), 1);
    assert(await frame.locator('#proxy_row_2').isVisible());
    await search.fill('菲律宾');
    await search.press('Enter');
    await frame.locator('#proxy_row_3').waitFor();
    assert.equal(await frame.locator('#proxy_pool_body tr').count(), 2);
    if (width > 900) await frame.locator('#proxy_select_all').check();
    else await frame.locator('#proxy_select_all_btn').click();
    await selectedCount.filter({ hasText: '已选 2 条' }).waitFor();
    assert.equal(await batchDelete.isDisabled(), false);
    assert.equal(await batchCheck.isDisabled(), false);
    assert.equal(await batchTypeSelect.isDisabled(), false);
    assert.equal(await batchTypeBtn.isDisabled(), true);
    await batchTypeSelect.selectOption('static_residential');
    assert.equal(await batchTypeBtn.isDisabled(), false);
    await batchTypeSelect.selectOption('');
    assert.equal(await batchTypeBtn.isDisabled(), true);
    page.once('dialog', dialog => dialog.accept());
    await batchDelete.click();
    await frame.locator('#proxy_pool_body').getByText('没有匹配的代理，请调整搜索关键词').waitFor();
    assert.deepEqual(deletedIds.sort((a, b) => a - b), [2, 3]);
    await selectedCount.filter({ hasText: '已选 0 条' }).waitFor();
    assert.equal(await batchDelete.isDisabled(), true);
    assert.equal(await batchCheck.isDisabled(), true);
    assert.equal(await batchTypeSelect.isDisabled(), true);
    assert.equal(await batchTypeBtn.isDisabled(), true);
    await search.fill('');
    await frame.locator('#proxy_row_1').waitFor();
    assert.equal(await frame.locator('#proxy_pool_body tr').count(), 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await input.evaluate(node => node.ownerDocument.documentElement.scrollWidth <= node.ownerDocument.defaultView.innerWidth), true);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    await context.close();
  }
});

test('代理池直达和侧栏沿用充值代理管理角色范围', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const role of ['super', 'admin', 'finance', 'employee', 'supervisor', 'registrar']) {
    await t.test(role, async t => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      t.after(() => context.close());
      await interceptDesign(context, { actor: { id: 'proxy-' + role, name: '代理池角色验证', role }, localFixtures: {} });
      const page = await context.newPage();
      page.setDefaultTimeout(4500);
      const requests = [];
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/integrations/codexdaichong/api/admin/proxies') requests.push(url.pathname);
      });
      await page.goto(origin + '/' + proxyRoute);
      if (['super', 'admin'].includes(role)) {
        await page.frameLocator(activePage + ' iframe:not([hidden])').locator('#proxies.active #proxy_add_input').waitFor();
        assert.equal(await page.locator(proxyLink).getAttribute('aria-current'), 'page');
        return;
      }
      await page.getByText('当前账号无权打开此页面', { exact: true }).waitFor();
      const group = page.locator('#sidebar').getByRole('button', { name: '代充工作台', exact: true });
      if (await group.count() && await group.getAttribute('aria-expanded') === 'false') await group.click();
      assert.equal(await page.locator(proxyLink).count(), 0);
      assert.equal(await page.locator(activePage + ' iframe').count(), 0);
      assert.deepEqual(requests, []);
    });
  }
});

test('批量检测选中与批量修改代理类型按所选行执行并更新列表', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const actor = { id: 'proxy-admin', role: 'admin', name: '代理池管理员' };
  await interceptDesign(context, { actor, localFixtures: {} });
  const rows = [
    { id: 1, is_active: true, protocol: 'socks5', proxy_url_masked: 'socks5://user-fixed-1:***@gate.example.test:8082' },
    { id: 2, is_active: true, protocol: 'socks5', proxy_url_masked: 'socks5://user-{session}:***@gate.example.test:8082' }
  ];
  const labels = new Map([[1, 'PH'], [2, 'PH']]);
  const types = new Map([[1, 'mobile'], [2, 'mobile']]);
  const checks = [];
  const checkedIds = [];
  const typeUpdates = [];
  const api = origin + '/integrations/codexdaichong/api/admin/';
  await context.route(api + 'recharge-routing', route => route.fulfill({ json: {
    success: true, version: 1, audit: [], auditCount: 0, checks,
    regions: { PH: { label: '菲律宾', currency: 'PHP' }, EG: { label: '埃及', currency: 'EGP' } },
    plans: { plus: 'PH', pro100: 'EG', pro200: 'PH', pro500: 'EG' },
    proxyCountries: [{ code: 'PH', name: '菲律宾' }, { code: 'EG', name: '埃及' }],
    proxyLabels: Array.from(labels, ([proxyId, countryCode]) => ({ proxyId, countryCode })),
    proxyTypes: Array.from(types, ([proxyId, proxyType]) => ({ proxyId, proxyType }))
  } }));
  await context.route(api + 'proxies', route => route.fulfill({ json: { success: true, proxies: rows } }));
  await context.route(api + 'recharge-routing/proxies/*/check', route => {
    const id = Number(new URL(route.request().url()).pathname.split('/').at(-2));
    checkedIds.push(id);
    const entry = { proxyId: id, status: 'verified', countryCode: 'PH', ip: '203.0.113.10' + id,
      checkedAt: '2026-12-10T15:00:00.000Z', latencyMs: 25 };
    const next = checks.filter(item => item.proxyId !== id);
    next.push(entry);
    checks.splice(0, checks.length, ...next);
    return route.fulfill({ json: { success: true, ok: true, ...entry } });
  });
  await context.route(api + 'recharge-routing/proxies/*/type', route => {
    const id = Number(new URL(route.request().url()).pathname.split('/').at(-2));
    const body = route.request().postDataJSON();
    typeUpdates.push({ id, ...body });
    types.set(id, body.proxyType);
    return route.fulfill({ json: { success: true, proxyId: id, proxyType: body.proxyType } });
  });

  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(origin + '/' + proxyRoute);
  const frame = page.frameLocator(activePage + ' iframe:not([hidden])');
  await frame.locator('#proxy_type_1').getByText('仅手动 · 缺 {session}', { exact: true }).waitFor();
  assert.equal(await frame.locator('#proxy_type_2').getByText('仅手动 · 缺 {session}', { exact: true }).count(), 0);

  await frame.locator('input.proxy-row-checkbox[data-proxy-select="1"]').check();
  await frame.locator('#proxy_pool_batch_check_btn').click();
  await frame.locator('#proxy_ip_1').getByText('菲律宾（PH）', { exact: true }).waitFor();
  assert.deepEqual(checkedIds, [1]);

  await frame.locator('#proxy_pool_batch_type_select').selectOption('static_residential');
  await frame.locator('#proxy_pool_batch_type_btn').click();
  await frame.locator('#proxy_type_1').getByText('静态住宅', { exact: true }).waitFor();
  assert.equal(await frame.locator('#proxy_type_1').getByText('仅手动 · 缺 {session}', { exact: true }).count(), 0);
  assert.deepEqual(typeUpdates, [{ id: 1, proxyType: 'static_residential', expectedProxyType: 'mobile' }]);

  await frame.locator('#proxy_add_type').selectOption('mobile');
  const addInput = frame.locator('#proxy_add_input');
  await addInput.fill(
    'gate.ipdeep.com:8082:d7234158000-mob-country-ph-session-59195470-sessiontime-10:caFdUW06\n' +
    'gate.ipdeep.com:8082:d7234158000-mob-country-ph-session-59195471-sessiontime-10:caFdUW06'
  );
  await addInput.dispatchEvent('paste');
  await frame.locator('#proxy_add_hint').filter({ hasText: /已自动将 2 条固定会话转为 \{session\}），去重 1 条/ }).waitFor();
  assert.equal(
    await addInput.inputValue(),
    'socks5://d7234158000-mob-country-ph-session-{session}-sessiontime-10:caFdUW06@gate.ipdeep.com:8082'
  );
});
