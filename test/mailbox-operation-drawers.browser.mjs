import { clickMailboxCommand } from './helpers/mailbox-toolbar.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { interceptDesign, origin } from './helpers/offline-design.mjs';

test('邮箱池行操作使用右侧抽屉，查询、授权、状态、查询码和关闭保护保持完整', { timeout: 90_000 }, async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch();
  let release, releaseOAuth, releaseRotation, startRotation;
  t.after(async () => { release?.(); releaseOAuth?.(); releaseRotation?.(); await browser.close(); });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await interceptDesign(context, { localFixtures: {}, actor: { id: 'drawer-admin', name: '合成管理员', role: 'admin' } });
  let snapshot = { version: 1, inventoryVersion: 0, defaultValidDays: 7, items: ['google', 'apple', 'microsoft', 'google', 'relay'].map((provider, index) => ({
    id: `drawer-${index}`, email: `drawer-${index}@example.test`, label: '仅用于离线界面测试', provider,
    active: true, authorizationPending: index === 3, expiresAt: '2099-01-01T00:00:00Z'
  })) };
  let fail = true, oauthStarts = 0, slow = false, requestStarted, slowOAuth = false, oauthRequested, queryStatus = 200;
  const writes = [], errors = [];
  let lastRotation;
  await context.route(origin + '/api/local/tools/mailbox-pool/delivery-receipt', route =>
    route.fulfill({ json: { ...snapshot, status: 'saved', results: lastRotation } }));
  await context.route(origin + '/api/local/tools/mailbox-pool', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: snapshot });
    const command = request.postDataJSON();
    if (request.method() === 'POST') {
      const { id, ids, version } = command;
      const code = id => `MBX-SYNTHETIC-${id}`;
      return route.fulfill({ json: ids ? { version, items: ids.map(id => ({ id, code: code(id) })) } : { code: code(id) } });
    }
    writes.push(command);
    if (command.action === 'rotate-delivery' && startRotation) {
      const started = startRotation; startRotation = undefined;
      const hold = new Promise(resolve => { releaseRotation = resolve; });
      started();
      await hold;
    }
    if (fail) { fail = false; return route.fulfill({ status: 503, json: { error: '合成保存失败，请重试' } }); }
    const id = command.action === 'rotate-delivery' ? command.ids[0] : command.id;
    snapshot = { ...snapshot, version: snapshot.version + 1, items: snapshot.items.map(row => row.id === id
      ? { ...row, active: command.action === 'status' ? command.active : row.active, authorizationPending: false } : row) };
    if (command.action === 'rotate-delivery') lastRotation = [{ id, email: snapshot.items.find(row => row.id === id).email, status: 'success' }];
    return route.fulfill({ json: { ...snapshot, ...(command.action === 'rotate-delivery' ? { issuedCode: 'MBX-SYNTHETIC-NEW-CODE',
      results: lastRotation } : {}) } });
  });
  await context.route(origin + '/api/local/tools/mailbox-query', async route => {
    if (slow) { requestStarted?.(); await new Promise(resolve => { release = resolve; }); }
    if (queryStatus !== 200) return route.fulfill({ status: queryStatus, json: { error: '合成查询码已失效' } });
    return route.fulfill({ json: { primaryEmail: 'q***@example.test', codeExpiresAt: '2099-01-01T00:00:00Z',
      items: [{ subject: slow ? '迟到的合成邮件' : '合成验证码邮件',
      extractedCode: '000000', body: '<p>虚构邮件内容</p><script>window.mailInjected=true</script><a href="https://example.test/verify">验证按钮</a>' }] } });
  });
  await context.route(origin + '/api/local/tools/mailbox-microsoft/start', async route => {
    oauthStarts++;
    if (slowOAuth) { oauthRequested?.(); await new Promise(resolve => { releaseOAuth = resolve; }); }
    return route.fulfill({ json: { authorizationId: 'synthetic-authorization', authorizationUrl: 'https://authorization.invalid/test' } });
  });
  await context.route('https://authorization.invalid/**', route => route.fulfill({ body: '离线合成授权页面' }));
  await context.route(origin + '/api/local/tools/mailbox-microsoft/finish', route => route.fulfill({ json: { ...snapshot, status: 'saved' } }));
  const evidence = new URL('../.runtime/mailbox-redesign-20261112/drawers/', import.meta.url);
  if (process.env.ID_MAILBOX_DRAWER_SCREENSHOTS === '1') await mkdir(evidence, { recursive: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  async function bounded(promise, label) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + '未开始或未完成')), 5000);
      })]);
    } finally { clearTimeout(timer); }
  }
  const drawer = page.locator('#drawer');
  const pool = page.locator('#ops-mailbox-pool');
  const row = id => pool.locator('.mailbox-account').filter({ has: page.locator('strong', { hasText: `drawer-${id}@example.test` }) });
  async function bindRow(id) {
    if (await row(id).locator('.mailbox-account__more').count()) {
      await more(id, '更新邮箱');
    } else {
      await row(id).getByRole('button', { name: '绑定邮箱', exact: true }).click();
      await drawer.locator('[data-mailbox-operation]').waitFor();
    }
  }
  async function more(id, label) {
    await row(id).locator('.mailbox-account__more').click();
    await page.getByRole('menu', { name: '邮箱操作', exact: true }).getByRole('menuitem', { name: label, exact: true }).click();
    await drawer.locator('[data-mailbox-operation]').waitFor();
  }
  async function close() {
    await drawer.locator(':is([data-action="drawer-close"], [data-action="ops-mailbox-pool-cancel"]):visible').first().click();
    await drawer.waitFor({ state: 'hidden' });
  }
  async function submit() {
    const response = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/local/tools/mailbox-pool');
    await drawer.locator('button[form="ops-managed-pool-form"]').click();
    return (await response).status();
  }
  await page.goto(origin + '/#/plugins/mailboxes');
  await pool.waitFor();
  await row(0).waitFor();
  await pool.getByRole('searchbox', { name: '搜索邮箱池' }).fill('drawer-');
  const listBefore = await pool.locator('.mailbox-account').count();
  await row(0).getByRole('button', { name: '查询', exact: true }).click();
  await drawer.getByText('合成验证码邮件', { exact: true }).waitFor();
  assert.equal(await page.locator('#ops-managed-mail-query').count(), 1, '复用查询表单，无重复编号');
  assert.equal(await pool.isVisible(), true, '行内查询不替换邮箱池页面');
  assert.equal(await page.evaluate(() => window.mailInjected), undefined);
  const optionAlignment = await drawer.locator('#ops-managed-mail-query').evaluate(form => Math.abs(form.querySelector('#ops-managed-query-limit').getBoundingClientRect().top - form.querySelector('[type="submit"]').getBoundingClientRect().top));
  assert(optionAlignment <= 1, '查询封数和查询按钮在同一视觉行');
  assert.equal(await drawer.locator('#ops-managed-query-code').isVisible(), false, '按行查询无需再次填写查询码');
  if (process.env.ID_MAILBOX_DRAWER_SCREENSHOTS === '1') await drawer.screenshot({ path: fileURLToPath(new URL('query-1440.png', evidence)) });
  await close();
  assert.equal(await pool.getByRole('searchbox', { name: '搜索邮箱池' }).inputValue(), 'drawer-');
  assert.equal(await pool.locator('.mailbox-account').count(), listBefore);
  assert.equal(await page.locator('#ops-mailbox-query-panel #ops-managed-query-code').inputValue(), '');
  await clickMailboxCommand(page, '邮箱查询');
  await drawer.locator('#ops-managed-query-code').fill('MBX-SYNTHETIC-MANUAL');
  await drawer.getByRole('button', { name: '查询邮件', exact: true }).click();
  const mailResults = drawer.locator('#ops-managed-query-results');
  await mailResults.getByText(/q\*\*\*@example.test.*查询码到期/).waitFor();
  assert.equal(await drawer.locator('#ops-managed-mail-query').getAttribute('data-bound-mailbox'), null);
  queryStatus = 404;
  await drawer.getByRole('button', { name: '立即刷新', exact: true }).click();
  await drawer.getByText('合成查询码已失效', { exact: true }).waitFor();
  assert.equal(await mailResults.getByText('合成验证码邮件', { exact: true }).count(), 0);
  assert.equal(await mailResults.locator('a,button').count(), 0);
  queryStatus = 200;
  await close();
  await bindRow(0);
  assert.match(await drawer.locator('.mailbox-operation-summary').innerText(), /drawer-0@example.test/);
  await drawer.locator('#ops-managed-app-password').fill('synthetic-app-credential');
  assert.equal(await submit(), 503);
  await drawer.getByRole('alert').getByText('合成保存失败，请重试', { exact: true }).waitFor();
  assert.equal(await drawer.locator('#ops-managed-app-password').inputValue(), 'synthetic-app-credential');
  assert.equal(await submit(), 200);
  await drawer.locator('#ops-managed-pool-form').waitFor({ state: 'detached' });
  await close();
  await bindRow(0);
  assert.equal(await drawer.locator('#ops-managed-app-password').inputValue(), '');
  await close();
  await row(0).locator('.mailbox-account__more').click();
  await page.getByRole('menuitem', { name: '重置查询码', exact: true }).click();
  const confirm = page.locator('#confirm-dialog[open]');
  assert.equal(writes.at(-1).action, 'credential');
  await confirm.getByRole('button', { name: '确认重置', exact: true }).click();
  await drawer.getByText('已重置', { exact: true }).waitFor();
  await close();
  await more(0, '停用');
  assert.equal(writes.at(-1).action, 'rotate-delivery', '打开启停抽屉不会立即写入');
  await drawer.getByRole('button', { name: '确认停用', exact: true }).click();
  await row(0).getByText('已停用', { exact: true }).waitFor();
  await close();
  await bindRow(2);
  assert.equal(await drawer.locator('[data-mailbox-operation="oauth"]').count(), 1);
  assert.equal(oauthStarts, 0, '进入授权抽屉不提前执行 OAuth');
  const popupEvent = page.waitForEvent('popup');
  await drawer.getByRole('button', { name: '前往 Microsoft 授权', exact: true }).click();
  const popup = await bounded(popupEvent, '打开授权窗口');
  await drawer.getByRole('button', { name: '核对并保存授权', exact: true }).waitFor();
  assert.equal(oauthStarts, 1);
  await bounded(popup.close(), '关闭首次授权窗口');
  await close();
  await bindRow(4);
  assert.equal(await drawer.locator('[data-mailbox-operation="relay"]').count(), 1);
  assert(page.url().endsWith('#/plugins/mailboxes'));
  await close();
  await bindRow(3);
  assert.equal(await drawer.locator('#ops-managed-email').inputValue(), 'drawer-3@example.test');
  await close();

  slowOAuth = true;
  const oauthStarted = new Promise(resolve => { oauthRequested = resolve; });
  await bindRow(2);
  const delayedPopupEvent = page.waitForEvent('popup');
  await drawer.getByRole('button', { name: '前往 Microsoft 授权', exact: true }).click();
  const delayedPopup = await bounded(delayedPopupEvent, '打开延迟授权窗口');
  await bounded(oauthStarted, '延迟授权请求');
  const popupClosed = delayedPopup.waitForEvent('close');
  await close();
  await bounded(popupClosed, '关闭授权窗口');
  await bindRow(1);
  releaseOAuth();
  assert.equal(await drawer.locator('#ops-managed-app-password').count(), 1);
  assert.equal(await drawer.getByRole('button', { name: '核对并保存授权', exact: true }).count(), 0, '迟到授权不覆盖其他操作');
  await close();
  slowOAuth = false;

  for (const width of [1440, 390, 320]) for (const dark of [false, true]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForFunction(() => innerWidth > 900 || document.querySelector('#sidebar').getBoundingClientRect().right <= 0);
    await page.evaluate(dark => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, dark);
    await bindRow(1);
    const dismiss = page.locator('.toast-dismiss:visible');
    if (await dismiss.count()) await dismiss.click();
    const layout = await drawer.evaluate(node => {
      const r = node.getBoundingClientRect(), footer = node.querySelector('.drawer-footer').getBoundingClientRect();
      const fields = [...node.querySelectorAll('.field')].filter(field => field.checkVisibility());
      return { fits: r.left >= 0 && r.right <= innerWidth && footer.bottom <= innerHeight,
        noOverflow: node.scrollWidth <= node.clientWidth, fields: fields.length };
    });
    assert(layout.fits && layout.noOverflow, JSON.stringify({ width, dark, layout }));
    if (process.env.ID_MAILBOX_DRAWER_SCREENSHOTS === '1' && !dark && width !== 320)
      await page.screenshot({ path: fileURLToPath(new URL(`authorization-${width}.png`, evidence)) });
    await close();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  slow = true;
  const started = new Promise(resolve => { requestStarted = resolve; });
  await row(1).getByRole('button', { name: '查询', exact: true }).click();
  await bounded(started, '延迟邮件查询');
  await close();
  await bindRow(1);
  const finished = page.waitForResponse(r => new URL(r.url()).pathname === '/api/local/tools/mailbox-query');
  release();
  await finished;
  assert.equal(await drawer.getByText('迟到的合成邮件', { exact: true }).count(), 0);
  assert.equal(await drawer.locator('#ops-managed-app-password').count(), 1);
  await close();
  slow = false;
  await page.evaluate(() => {
    window.syntheticClipboardWrites = 0;
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { async writeText() { window.syntheticClipboardWrites++; throw new Error('合成复制失败'); } } });
  });
  for (const leaveRoute of [false, true]) {
    const sent = new Promise(resolve => { startRotation = resolve; });
    await pool.locator('[data-action="ops-mailbox-pool-copy-query"][data-id="drawer-1"]').click();
    await bounded(sent, '延迟查询码重置');
    if (leaveRoute) {
      await page.goto(origin + '/#/customers/list');
      await page.locator('#main[data-layout-route="customers/list"]').waitFor();
      await page.goto(origin + '/#/plugins/mailboxes');
    }
    await clickMailboxCommand(page, '邮箱查询');
    await drawer.locator('#ops-managed-query-code').fill('MBX-SYNTHETIC-NEW-QUERY');
    const returned = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/local/tools/mailbox-pool');
    releaseRotation();
    await bounded(returned.then(response => response.finished()), '延迟查询码回执结束');
    await page.waitForFunction(() => !window.IDLocalData.writesPending(scope => scope === 'tools/mailbox-pool'));
    assert.equal(await page.evaluate(() => window.syntheticClipboardWrites), 0);
    assert.equal(await drawer.locator('#ops-managed-query-code').inputValue(), 'MBX-SYNTHETIC-NEW-QUERY');
    await close();
    const rotations = writes.filter(command => command.action === 'rotate-delivery').length;
    await pool.getByRole('button', { name: '核对上次重置', exact: true }).click();
    await drawer.getByText('已重置', { exact: true }).waitFor();
    assert.equal(writes.filter(command => command.action === 'rotate-delivery').length, rotations);
    await close();
  }
  await page.goto(origin + '/#/overview');
  await page.getByRole('button', { name: '在线工具', exact: true }).click();
  await page.evaluate(() => window.IDDesignModules.find(module => module.id === 'operations').onClick('tool-open', { dataset: { name: '邮箱查询与邮箱池' } }));
  await drawer.getByRole('tab', { name: '邮箱池管理', exact: true }).click();
  await row(1).locator('.mailbox-account__more').click();
  await page.getByRole('menu', { name: '邮箱操作', exact: true }).getByRole('menuitem', { name: '更新邮箱', exact: true }).click();
  assert.equal(await drawer.locator('#ops-mailbox-pool #ops-managed-pool-form').isVisible(), true, '已有在线工具抽屉内继续使用原表单，不破坏父界面');
  await pool.getByRole('button', { name: '取消', exact: true }).click();
  await row(1).getByRole('button', { name: '查询', exact: true }).click();
  await drawer.getByText('合成验证码邮件', { exact: true }).waitFor();
  assert.equal(await drawer.getByRole('tab', { name: '邮件查询', exact: true }).getAttribute('aria-selected'), 'true');
  const drafts = await page.evaluate(() => JSON.stringify([...window.IDDesignAPI.state.drafts.values()]));
  assert(!drafts.includes('synthetic-app-credential') && !drafts.includes('MBX-SYNTHETIC') && !drafts.includes('合成验证码邮件'));
  assert.deepEqual(errors, []);
});

test('首次绑定、服务商教程、批量导入及设置抽屉保留输入并隔离迟到响应', { timeout: 90_000 }, async t => {
  const { chromium } = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const browser = await chromium.launch();
  let release, releaseMicrosoft, microsoftStarted;
  t.after(async () => { release?.(); releaseMicrosoft?.(); await browser.close(); });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await interceptDesign(context, { localFixtures: {}, actor: { id: 'binding-admin', name: '离线验收', role: 'admin' } });
  let snapshot = { version: 1, defaultValidDays: 30, items: [] };
  let failure = 0, slow = false, started;
  const writes = [], errors = [];
  let microsoftStarts = 0, microsoftFinishes = 0;
  await context.route(origin + '/api/local/tools/mailbox-microsoft/start', async route => {
    microsoftStarts++;
    microsoftStarted();
    await new Promise(resolve => { releaseMicrosoft = resolve; });
    return route.fulfill({ json: { authorizationId: 'synthetic-batch', authorizationUrl: 'https://authorization.invalid/batch' } });
  });
  await context.route(origin + '/api/local/tools/mailbox-microsoft/finish', route => {
    microsoftFinishes++;
    return route.fulfill({ json: { ...snapshot, status: 'pending' } });
  });
  await context.route(origin + '/api/local/tools/mailbox-pool', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: snapshot });
    const body = request.postDataJSON();
    if (request.method() === 'POST') return route.fulfill({ json: { version: body.version,
      items: body.ids.map(id => ({ id, code: 'MBX-SYNTHETIC-' + id })) } });
    writes.push(body);
    if (slow) { started(); await new Promise(resolve => { release = resolve; }); }
    if (failure) {
      if (failure === 409) snapshot = { ...snapshot, version: snapshot.version + 1 };
      return route.fulfill({ status: failure, json: { error: failure === 409 ? '资料已更新，请核对后重试' : '合成验证失败，请检查密码后重试' } });
    }
    if (body.action === 'settings' && body.version !== snapshot.version)
      return route.fulfill({ status: 409, json: { error: '资料已更新，请核对后重试' } });
    snapshot = { ...snapshot, version: snapshot.version + 1 };
    if (body.action === 'create') snapshot.items.push({ id: 'bound-' + snapshot.version, email: body.email,
      label: body.label, provider: body.provider, active: true, expiresAt: '2099-01-01T00:00:00Z' });
    if (body.action === 'settings') snapshot.defaultValidDays = body.validDays;
    const result = body.action === 'batch' ? { batch: [{ line: 1, success: true, issuedCode: 'MBX-SYNTHETIC-BATCH' },
      { line: 2, success: false, error: '合成第二行验证失败' }] }
      : body.action === 'create' ? { issuedCode: 'MBX-SYNTHETIC-CREATED' }
      : { updatedExistingCount: body.applyExisting ? snapshot.items.length : 0 };
    return route.fulfill({ json: { ...snapshot, ...result } });
  });
  await context.route('https://myaccount.google.com/**', route => route.fulfill({ body: '离线教程跳转占位' }));
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  const drawer = page.locator('#drawer'), pool = page.locator('#ops-mailbox-pool');
  const form = drawer.locator('#ops-managed-pool-form');
  const password = drawer.locator('#ops-managed-app-password');
  const provider = drawer.locator('#ops-managed-provider');
  const email = drawer.locator('#ops-managed-email');
  const credentialHelp = drawer.locator('.field').filter({ has: page.locator('#ops-managed-app-password') }).locator('.title-help');
  async function bind() {
    await clickMailboxCommand(page, '绑定邮箱');
    await drawer.locator('[data-mailbox-operation="create"]').waitFor();
    assert.equal(await pool.locator('#ops-managed-pool-form').count(), 0);
  }
  async function close() {
    await drawer.locator('[data-action="drawer-close"]:visible').first().click();
    await drawer.waitFor({ state: 'hidden' });
  }
  async function settings() {
    await pool.getByRole('button', { name: '邮箱池更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '查询码设置', exact: true }).click();
    await drawer.locator('#mailbox-delivery-validity-form').waitFor();
  }
  async function submit(id = 'ops-managed-pool-form') {
    const response = page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/local/tools/mailbox-pool');
    await drawer.locator(`button[form="${id}"]`).click();
    return (await response).status();
  }
  await page.goto(origin + '/#/plugins/mailboxes');
  await pool.getByText('邮箱池暂无记录', { exact: true }).waitFor();
  for (const width of [1440, 390, 320]) for (const dark of [false, true]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(dark => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, dark);
    await page.waitForFunction(() => innerWidth > 900 || document.querySelector('#sidebar').getBoundingClientRect().right <= 0);
    await bind();
    await provider.selectOption('google');
    assert.equal(await drawer.locator('.title-help[open]').count(), 0, '说明默认收起');
    const before = await password.boundingBox();
    await credentialHelp.locator('summary').click();
    await credentialHelp.locator('.title-description:popover-open').waitFor();
    assert.equal(await credentialHelp.locator('ol > li').count(), 3);
    assert.deepEqual(await password.boundingBox(), before, '教程浮层不挤动字段');
    const geometry = await form.evaluate(node => {
      const fields = [...node.querySelectorAll('.field')].filter(n => n.checkVisibility());
      return fields.every(field => {
        const label = field.querySelector(':scope > label').getBoundingClientRect();
        const control = field.querySelector('.field-control').getBoundingClientRect();
        const help = field.querySelector('.title-help > summary')?.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(field.querySelector(':scope > label'));
        return control.top >= label.bottom && Math.abs(label.left - control.left) < 1 && (!help || (help.left >= label.right - 1 && help.left - text.getBoundingClientRect().right <= 8));
      });
    });
    assert(geometry, `单列上置标签及右侧说明 ${width}/${dark}`);
    const footer = await drawer.locator('.drawer-footer').boundingBox();
    assert(footer.x >= 0 && footer.x + footer.width <= width && footer.y + footer.height <= 900);
    if (process.env.ID_MAILBOX_DRAWER_SCREENSHOTS === '1' && width !== 320) {
      const evidence = new URL('../.runtime/mailbox-redesign-20261112/drawers/', import.meta.url);
      await mkdir(evidence, { recursive: true });
      await page.screenshot({ path: fileURLToPath(new URL(`binding-help-${width}-${dark ? 'dark' : 'light'}.png`, evidence)) });
    }
    await page.keyboard.press('Escape');
    assert.equal(await credentialHelp.getAttribute('open'), null);
    assert(await drawer.isVisible());
    await close();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await bind();
  await email.fill('binding@example.test');
  await password.fill('synthetic-binding-secret');
  await credentialHelp.locator('summary').click();
  const links = await credentialHelp.locator('a').evaluateAll(nodes => nodes.map(a => ({ href: a.href, target: a.target, rel: a.rel })));
  assert(links.some(a => a.href === 'https://myaccount.google.com/signinoptions/two-step-verification'));
  assert(links.some(a => a.href === 'https://myaccount.google.com/apppasswords'));
  assert(links.every(a => a.target === '_blank' && a.rel.includes('noopener')));
  const popupEvent = page.waitForEvent('popup');
  await credentialHelp.locator('a[href="https://myaccount.google.com/apppasswords"]').click();
  const popup = await popupEvent;
  await popup.waitForLoadState();
  assert.equal(popup.url(), 'https://myaccount.google.com/apppasswords');
  await popup.close();
  assert.equal(await email.inputValue(), 'binding@example.test');
  assert.equal(await password.inputValue(), 'synthetic-binding-secret');
  await provider.selectOption('apple');
  assert.equal(await password.inputValue(), '', '切换服务商清理密码');
  assert.equal(await credentialHelp.locator('a[href="https://account.apple.com/"]').count(), 1);
  await password.fill('synthetic-apple-secret');
  await provider.selectOption('microsoft');
  assert.equal(await password.inputValue(), '');
  assert.equal(await password.isVisible(), false);
  assert.equal(await drawer.getByRole('button', { name: '连接 Microsoft 并添加', exact: true }).count(), 1);
  assert.equal(await drawer.locator('a[href="https://outlook.live.com/mail/"]').count(), 1);
  await provider.selectOption('google');
  await password.fill('synthetic-binding-secret');
  failure = 422;
  assert.equal(await submit(), 422);
  await drawer.getByRole('alert').waitFor();
  assert.equal(await password.inputValue(), 'synthetic-binding-secret');
  failure = 409;
  assert.equal(await submit(), 409);
  await page.waitForFunction(() => document.querySelector('#ops-managed-pool-form [name="ops-managed-version"]').value === document.querySelector('#ops-mailbox-pool').dataset.version);
  failure = 0;
  assert.equal(await submit(), 200);
  assert.equal(writes.at(-1).version, 2, '版本冲突后使用刷新版本重试');
  await form.waitFor({ state: 'detached' });
  await drawer.getByText('MBX-SYNTHETIC-CREATED', { exact: true }).waitFor();
  await close();
  await bind();
  assert.equal(await password.inputValue(), '');
  await close();
  await pool.getByRole('button', { name: '批量导入', exact: true }).click();
  const batch = drawer.locator('#ops-managed-batch');
  await batch.fill(Array(51).fill('batch@example.test----synthetic-batch-secret').join('\n'));
  const count = writes.length;
  await drawer.getByRole('button', { name: '验证并导入', exact: true }).click();
  await drawer.getByText('每批可导入 1 至 50 个邮箱', { exact: true }).waitFor();
  assert.equal(writes.length, count);
  await batch.fill('batch@example.test----synthetic-batch-secret----合成第一行\ninvalid@example.test----synthetic-batch-secret');
  assert.equal(await submit(), 200);
  await drawer.getByText('第 2 行：合成第二行验证失败', { exact: true }).waitFor();
  await close();
  await settings();
  const validity = drawer.locator('#mailbox-delivery-days');
  await validity.fill('14');
  await close();
  await page.goto(origin + '/#/mailboxes/google');
  await page.locator('[data-action="mailbox-delivery-validity"]').click();
  assert.equal(await validity.inputValue(), '14', '两个入口使用同一个草稿');
  snapshot = { ...snapshot, version: snapshot.version + 1, defaultValidDays: 60 };
  assert.equal(await submit('mailbox-delivery-validity-form'), 409);
  await drawer.getByText(/当前保存为 60 天/).waitFor();
  assert.equal(await validity.inputValue(), '14');
  assert.equal(await drawer.getByRole('button', { name: '保存设置', exact: true }).isDisabled(), true);
  await close();
  await page.goto(origin + '/#/plugins/mailboxes');
  await settings();
  await drawer.getByText(/当前保存为 60 天/).waitFor();
  assert.equal(await validity.inputValue(), '14');
  await drawer.getByRole('button', { name: '按当前版本继续', exact: true }).click();
  assert.equal(await submit('mailbox-delivery-validity-form'), 200);
  assert.equal(writes.at(-1).applyExisting, undefined);
  await drawer.waitFor({ state: 'hidden' });
  assert.equal(snapshot.defaultValidDays, 14);
  await pool.getByRole('button', { name: '批量导入', exact: true }).click();
  await drawer.locator('#ops-managed-batch-provider').selectOption('microsoft');
  await drawer.locator('#ops-managed-batch').fill('first@example.test----合成一\nsecond@example.test----合成二');
  const batchStarted = new Promise(resolve => { microsoftStarted = resolve; });
  const batchPopupEvent = page.waitForEvent('popup');
  await drawer.getByRole('button', { name: '开始逐个授权', exact: true }).click();
  const batchPopup = await batchPopupEvent;
  await batchStarted;
  const batchPopupClosed = batchPopup.waitForEvent('close');
  await close();
  await batchPopupClosed;
  await settings();
  await validity.fill('60');
  const lateAuthorization = page.waitForResponse(r => r.url().endsWith('/mailbox-microsoft/start'));
  releaseMicrosoft();
  await lateAuthorization;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(microsoftStarts, 1, '关闭批量授权后不再发起下一条');
  assert.equal(microsoftFinishes, 0, '关闭后的迟到授权不再提交核对');
  assert.equal(await validity.inputValue(), '60');
  await close();
  await bind();
  await email.fill('late@example.test');
  await password.fill('synthetic-late-secret');
  slow = true;
  const sent = new Promise(resolve => { started = resolve; });
  await drawer.getByRole('button', { name: '验证并添加', exact: true }).click();
  await sent;
  await close();
  await settings();
  await validity.fill('45');
  const received = page.waitForResponse(r => r.request().method() === 'PUT');
  release();
  await received;
  await pool.getByText('late@example.test', { exact: true }).waitFor();
  assert.equal(await validity.inputValue(), '45', '迟到保存不覆盖新的操作');
  assert.equal(await drawer.getByText('MBX-SYNTHETIC-CREATED', { exact: true }).count(), 0);
  const drafts = await page.evaluate(() => JSON.stringify([...window.IDDesignAPI.state.drafts.values()]));
  assert(!/synthetic-(binding|apple|batch|late)-secret|MBX-SYNTHETIC/.test(drafts), '敏感输入不进入草稿');
  assert.deepEqual(errors, []);
});
