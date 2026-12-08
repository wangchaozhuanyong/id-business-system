import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { toggleDesignTheme, interceptDesign, origin } from './helpers/offline-design.mjs';

const playwright = process.env.ID_RECHARGE_QA_PLAYWRIGHT;
const { chromium } = await import(playwright ? pathToFileURL(playwright).href : 'playwright');
const actor = { id: 'fixture', name: '离线验收管理员', role: 'admin' };
const api = '/integrations/codexdaichong/api/';
const output = process.env.ID_RECHARGE_QA_OUTPUT;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = () => JSON.stringify({
  user: { id: 'fixture', email: 'fixture@example.test' },
  accessToken: [encode({ typ: 'JWT', alg: 'RS256' }), encode({
    iss: 'https://auth.openai.com', aud: ['https://api.openai.com/v1'], scp: ['model.request'],
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/auth': { chatgpt_account_id: 'fixture', chatgpt_user_id: 'fixture' }
  }), 'synthetic'].join('.')
});
const frameOf = page => page.frameLocator('iframe[data-view="redeem"]:visible');

test('兑换开通在深浅主题、宽窄屏按实际任务展开，帮助和导航可操作', { timeout: 120_000 }, async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  if (output) await mkdir(output, { recursive: true });
  const metrics = [];
  for (const width of [1920, 1440, 1024, 901, 900, 768, 390, 320]) for (const dark of [false, true]) {
    await t.test(`${width}px ${dark ? '深色' : '浅色'}`, async () => {
      const height = { 320: 568, 390: 844, 1920: 1080 }[width] || 900;
      const context = await browser.newContext({ viewport: { width, height } });
      try {
        const traffic = await interceptDesign(context, { actor, localFixtures: {} });
        const plans = ['plus', 'pro100', 'pro200', 'pro500'].map((plan, index) => ({
          plan, availableCards: index, remainingUses: index === 3 ? null : 2 * index
        }));
        await context.route(origin + api + 'workspace/stock', route =>
          route.fulfill({ json: { success: true, plans } }));
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + '/#/workspace/recharge');
        if (dark) await toggleDesignTheme(page);
        const frame = frameOf(page);
        await frame.locator('#workspaceLogViewport').waitFor();
        await frame.locator('.workspace-stock-list li[data-available]').nth(3).waitFor();
        assert.equal(await frame.locator('.workspace-stock-list li[data-available]').count(), 4);
        assert.equal(await frame.locator('.workspace-stock-list li[data-available="true"]').count(), 3);
        assert.equal(await frame.locator('.workspace-stock-heading').count(), 0);
        const outline = frame.getByRole('list', { name: '充值流程' });
        assert.deepEqual(await outline.getByRole('listitem').allTextContents(),
          ['验证兑换码等待输入', '核对目标账号', '提交并查看结果']);
        assert.equal(await outline.locator('[aria-current="step"]').count(), 1);
        if (dark) await frame.locator('html[data-id-theme="dark"]').waitFor();
        await frame.locator('body').evaluate(() => Promise.allSettled(document.getAnimations()
          .filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished)));
        const layout = await frame.locator('body').evaluate(() => {
          const box = selector => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right };
          };
          return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth,
            page: box('.page-shell'), form: box('.workspace-recharge-form'), panel: box('.workspace-recharge-progress'),
            log: box('#workspaceLogViewport'), input: box('#tokenInput'), code: box('#cdkInput'),
            stock: box('.workspace-stock'), step1: box('#step1'), step2: box('#step2'), submit: box('#startBtn'),
            nav: box('.tab-nav'), lastTab: box('.tab-nav button:last-child'), invoice: box('.tab-nav [data-tab="invoice"]'),
            progressHeading: box('#workspace-progress-title'), badge: box('#flowStatusBadge'),
            progressHelp: box('.workspace-progress-heading summary') };
        });
        metrics.push({ width, dark, ...layout });
        assert(!layout.overflow, '嵌入页不得横向溢出');
        assert(layout.form.x >= 8 && layout.panel.right <= layout.width - 8, '有效内容与外框留白');
        assert(layout.stock.bottom + 8 <= layout.step1.y, '先展示库存，再开始验码');
        assert(layout.stock.height > 0 && layout.code.width >= 140);
        const account = frame.getByRole('textbox', { name: '账号资料（JSON）', exact: true });
        const accountBounds = await account.boundingBox();
        assert(await account.isEditable() && await frame.locator('#startBtn').isDisabled(),
          '未验码即可填写账号资料，提交须等待验码');
        assert(accountBounds && layout.input.height >= 72 && accountBounds.x >= 0 &&
          accountBounds.x + accountBounds.width <= width && accountBounds.y >= 0 && accountBounds.y + 44 <= height,
        `首屏应露出可粘贴的 JSON 输入框（${width}×${height}，实际 ${JSON.stringify(accountBounds)}）`);
        assert(layout.log.height > 0 && layout.log.height <= 270, '未提交时的日志仅呈现紧凑的流程引导');
        assert.equal(await frame.locator('#workspaceLogRefresh').isHidden(), true, '无记录时收起日志工具');
        if (layout.width <= 600) {
          assert(layout.progressHelp.width >= 44 && layout.progressHelp.height >= 44, '手机说明保留触控空间');
          assert.equal(await frame.getByRole('link', { name: '发票助手', exact: true }).count(), 0);
          assert(await frame.getByRole('button', { name: '发票助手', exact: true }).isVisible());
          assert(layout.invoice.right <= layout.width && layout.invoice.height >= 44, '发票助手页签不超出边界并保留触控区');
          assert(layout.panel.y >= layout.form.bottom + 8, '手机按表单、进度的顺序排列');
        } else if (layout.width >= 1000) {
          assert(layout.panel.x >= layout.form.right + 12, '桌面进度放在操作区右侧');
          assert(layout.form.width >= layout.panel.width * 1.10, '填写区宽于辅助进度栏');
        }
        assert(layout.badge.x >= layout.progressHeading.right + 4 ||
          layout.badge.y >= layout.progressHeading.bottom, '标题与状态不重叠');
        const emptyHeight = await page.locator('iframe[data-view="redeem"]:visible').evaluate(node => node.offsetHeight);
        for (const [selector, text] of [
          ['.workspace-progress-heading', '提交后，这里会显示当前处理阶段和结果。']
        ]) {
          const trigger = frame.locator(selector + ' .title-help summary');
          const note = frame.getByText(text, { exact: false });
          assert.equal(await note.isVisible(), false, '用途说明默认收起');
          await trigger.scrollIntoViewIfNeeded();
          const before = await frame.locator('#workspaceLogViewport').boundingBox();
          await trigger.click();
          await note.waitFor();
          assert.deepEqual(await frame.locator('#workspaceLogViewport').boundingBox(), before, '打开说明不推动正文');
          await trigger.click();
          assert.equal(await note.isVisible(), false, '再次点击关闭说明');
          await trigger.focus();
          await page.keyboard.press('Enter');
          await note.waitFor();
          await page.keyboard.press('Escape');
          assert.equal(await note.isVisible(), false, 'Escape 关闭说明');
          await trigger.click();
          await note.waitFor();
          await frame.locator('#workspace-progress-title').click();
          assert.equal(await note.isVisible(), false, '点击外部关闭说明');
        }
        assert.equal(await page.locator('iframe[data-view="redeem"]:visible').evaluate(node => node.offsetHeight), emptyHeight);
        if (output && [1920, 1440, 390].includes(width)) {
          await frame.locator('#workspace-progress-title').click();
          await page.screenshot({ path: `${output}/empty-${width}-${dark ? 'dark' : 'light'}.png`, fullPage: true });
        }
        if (width === 1920) {
          await page.setViewportSize({ width, height: 900 });
          await frame.locator('body').evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
          const resized = await frame.locator('.page-shell').evaluate(node => node.offsetHeight);
          assert(resized <= layout.page.height + 1, '缩矮宿主不得触发嵌入页持续增高');
          await page.setViewportSize({ width, height: 1080 });
        }
        if ([1440, 390].includes(width)) {
          await frame.locator('#flowStatusBadge').evaluate(node => { node.className = 'flow-badge manual'; });
          assert.equal(await frame.locator('.workspace-progress-idle').isVisible(), true, '待核对提示直接可见');
          for (const state of ['running', 'success', 'error', 'review']) {
            await frame.locator('#taskProgress').evaluate((node, state) => {
              node.dataset.state = state;
              node.style.display = 'block';
              document.getElementById('taskProgressText').textContent = '隔离布局验证：实际处理阶段或结果。';
            }, state);
            assert.equal(await frame.locator('#flowStatusBadge').isVisible(), true, `${state} 保留首行状态`);
            assert.equal(await frame.locator('#taskProgressText').isVisible(), true, `${state} 结果保持可见`);
            assert.equal(await frame.locator('.workspace-progress-idle').isVisible(), false, '有详细结果时不重复显示待核对提示');
            const gap = await frame.locator('#taskProgress').evaluate(node => {
              const toolbar = document.querySelector('.workspace-log-toolbar');
              return node.getBoundingClientRect().top - toolbar.getBoundingClientRect().bottom;
            });
            assert(gap >= 0, `${state} 进度与结果位于两行标题下方（实测间距 ${gap}px）`);
          }
          await frame.locator('#taskProgress').evaluate(node => {
            delete node.dataset.state;
            node.style.display = 'none';
            document.getElementById('taskProgressText').textContent = '';
            document.getElementById('flowStatusBadge').className = 'flow-badge pending';
          });
        }
        await frame.getByRole('button', { name: '兑换码查询', exact: true }).click();
        await frame.locator('#queryInput').waitFor();
        for (const [tab, selector] of [['兑换码查询', '#querySection'], ['使用说明', '#workspaceGuide']]) {
          await frame.getByRole('button', { name: tab, exact: true }).click();
          await page.waitForFunction(() => {
            const iframe = document.querySelector('iframe[data-view="redeem"]:not([hidden])');
            if (!iframe) return false;
            const contentHeight = iframe.contentDocument.body.offsetHeight;
            const expectedHeight = Math.max(290, contentHeight);
            return Number(iframe.dataset.measuredHeight) === contentHeight &&
              Math.abs(iframe.offsetHeight - expectedHeight) <= 1;
          });
          const region = await frame.locator(selector).evaluate(node => {
            const rect = node.getBoundingClientRect();
            return { x: rect.x, right: rect.right, width: rect.width, overflow: document.documentElement.scrollWidth > innerWidth };
          });
          assert(region.x >= 0 && region.right <= layout.width && region.width >= Math.min(200, layout.width * .8));
          assert(!region.overflow);
          if (output && (width === 1920 || width === 390))
            await page.screenshot({ path: `${output}/${selector.slice(1)}-${width}-${dark ? 'dark' : 'light'}.png`, fullPage: true });
        }
        await frame.getByRole('button', { name: '自助充值', exact: true }).click();
        assert.equal(await frame.locator('#workspaceLogEmpty').isVisible(), true);
        assert.deepEqual(errors, []);
        assert.deepEqual(traffic.external, []);
      } finally { await context.close(); }
    });
  }
  if (output) await writeFile(`${output}/layout.json`, JSON.stringify(metrics, null, 2));
});

test('本次任务日志自动追加、去重、断线恢复、暂停跟随，刷新只读取一次', { timeout: 45_000 }, async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const traffic = await interceptDesign(context, { actor, localFixtures: {} });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const jobKey = 'workspace-log-fixture';
  let next = { status: 'running', stage: 'payment_details', progress: 37, stepsAvailable: true, steps: [] };
  let reads = 0, submissions = 0, hold = null;
  await context.route(url => url.pathname === api + 'verify-cdk', route => route.fulfill({ json: {
    success: true, data: { plan_type: 'plus', plan_label: 'Plus' }
  } }));
  await context.route(url => url.pathname === api + 'run-process', route => {
    submissions++;
    return route.fulfill({ json: { success: true, jobKey, stage: 'preparing' } });
  });
  await context.route(url => url.pathname === api + 'task-status/' + jobKey, async route => {
    assert.equal(new URL(route.request().url()).search, '?view=steps');
    reads++;
    if (hold) await hold;
    return next ? route.fulfill({ json: { success: true, data: { jobKey, ...next,
      message: 'PRIVATE-RAW-LOG', rawOutput: 'PRIVATE-RAW-OUTPUT', session: 'PRIVATE-SESSION' } } })
      : route.fulfill({ status: 503, json: { success: false } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  await page.goto(origin + '/#/workspace/recharge');
  const frame = frameOf(page);
  const entries = frame.locator('#workspaceLogEntries');
  const refresh = frame.locator('#workspaceLogRefresh');
  const idle = () => frame.locator('#workspaceLogRefresh:not([disabled])').waitFor();
  await frame.locator('#cdkInput').fill('KC-FIXTURE');
  await frame.locator('#redeemBtn').click();
  await entries.locator('li[data-event-source="page"]').filter({ hasText: /开始验证兑换码/ }).waitFor();
  await entries.locator('li[data-event-source="receipt"]').filter({ hasText: /兑换码验证通过，已确认套餐/ }).waitFor();
  assert.equal(submissions, 0, '验码不提交充值任务');
  await frame.locator('#tokenInput').fill(session());
  await frame.locator('#startBtn').click();
  await entries.getByText(/账号资料格式检查通过/).waitFor();
  await entries.getByText(/服务已受理提交/).waitFor();
  await entries.getByText(/正在填写支付资料/).waitFor();
  await frame.locator('#workspaceLogStatus').filter({ hasText: /等待执行事件/ }).waitFor();
  await idle();
  assert.equal(await frame.locator('#flowStatusBadge').isVisible(), true, '运行中的状态保留在第一行');
  const logHelp = frame.locator('.workspace-log-toolbar .title-help summary');
  const logNote = frame.getByText('执行步骤使用原任务的记录时间', { exact: false });
  assert(await logNote.isHidden());
  await logHelp.focus();
  await page.keyboard.press('Enter');
  await logNote.waitFor();
  await page.keyboard.press('Escape');
  assert(await logNote.isHidden());
  assert(await refresh.isVisible() && await frame.locator('#workspaceLogFollow').isVisible());
  const originalCount = await entries.locator('li').count();
  await refresh.click();
  await idle();
  assert.equal(await entries.locator('li').count(), originalCount, '同一状态不重复刷屏');
  assert.match(await entries.locator('time').first().textContent(), /^\d{2}:\d{2}:\d{2}$/);

  let release;
  hold = new Promise(resolve => { release = resolve; });
  const beforeSlowRead = reads;
  await refresh.click();
  await frame.getByRole('button', { name: '刷新中…', exact: true }).waitFor();
  assert.equal(await refresh.isEnabled(), false);
  await page.clock.fastForward(5100);
  assert.equal(reads, beforeSlowRead + 1, '慢请求期间不能重复轮询');
  release(); hold = null;
  await idle();

  next = undefined;
  await refresh.click();
  await entries.getByText(/连接暂时中断/).waitFor();
  await idle();
  const offlineCount = await entries.locator('li').count();
  await refresh.click();
  await idle();
  assert.equal(await entries.locator('li').count(), offlineCount, '连续断线仅提示一次');
  assert.equal(await frame.locator('#taskProgressPercent').textContent(), '37%');
  next = { status: 'running', stage: 'paying', progress: 50 };
  await page.clock.fastForward(15500);
  await entries.getByText(/连接已恢复/).waitFor();
  await entries.getByText(/正在付款/).waitFor();
  await idle();
  // Fill the bounded timeline using real transitions before checking scroll anchoring.
  for (let i = 0; i < 28; i++) {
    next = { status: 'running', stage: i % 2 ? 'paying' : 'payment_details', progress: 50 };
    await refresh.click();
    await idle();
  }
  const viewport = frame.locator('#workspaceLogViewport');
  assert(await viewport.evaluate(node => node.scrollHeight - node.clientHeight > 24),
    '测试日志必须足够长，滚回顶部时超过自动跟随的 24px 阈值');
  assert(await viewport.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 2));
  await viewport.evaluate(node => { node.scrollTop = 0; });
  await frame.locator('#workspaceLogLatest:not([hidden])').waitFor();
  assert.equal(await frame.locator('#workspaceLogFollow').isChecked(), false);
  const panelHeight = await frame.locator('.workspace-recharge-progress').evaluate(node => node.offsetHeight);
  next = { status: 'running', stage: 'paid', progress: 80 };
  await refresh.click();
  await idle();
  assert.equal(await viewport.evaluate(node => node.scrollTop), 0, '查看旧记录时不能抢回底部');
  assert.equal(await frame.locator('.workspace-recharge-progress').evaluate(node => node.offsetHeight), panelHeight, '日志增长不得撑高页面');
  await frame.locator('#workspaceLogLatest').click();
  assert.equal(await frame.locator('#workspaceLogFollow').isChecked(), true);
  assert(await viewport.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 2));
  const openedAt = Date.parse('2026-11-10T15:14:37Z');
  const steps = [
    { stage: 'checkout_open', at: openedAt, attempt: 1, id: 1 },
    { stage: 'payment_submit_attempt', at: openedAt + 500, attempt: 1, id: 2 },
    { stage: 'payment_submitted', at: openedAt + 1000, attempt: 1, id: 3 },
    { stage: 'PRIVATE-NATIVE-TEXT', at: openedAt + 2000 }
  ];
  next = { status: 'running', progress: 85, stepsAvailable: false };
  await refresh.click();
  await frame.locator('#workspaceLogStatus').filter({ hasText: /执行记录暂不可读/ }).waitFor();
  await idle();
  next = { status: 'running', progress: 85, stepsAvailable: true, steps };
  const beforeAutoUpdate = reads;
  await page.clock.fastForward(1600);
  await entries.getByText(/第 1 次尝试 · 结账页面已打开/).waitFor();
  assert(reads > beforeAutoUpdate, '执行记录在两秒内自动读取');
  await entries.getByText(/执行记录读取已恢复/).waitFor();
  await idle();
  const checkout = entries.locator('li').filter({ hasText: '结账页面已打开' });
  assert.equal(await checkout.getAttribute('data-event-source'), 'execution');
  assert.equal(await checkout.locator('time').textContent(), '23:14:37');
  await entries.getByText(/正在尝试提交付款表单/).waitFor();
  await entries.getByText(/已发起付款，等待结果确认/).waitFor();
  await refresh.click();
  await idle();
  assert.equal(await checkout.count(), 1, '重复回读同一原始事件只显示一行');
  assert.equal(await entries.evaluate(node => [...node.querySelectorAll('time')].every((time, i, times) =>
    i === 0 || time.dateTime >= times[i - 1].dateTime)), true);
  next = { status: 'success', progress: 100, renewalUnconfirmed: true, stepsAvailable: true, steps, terminalAt: openedAt + 3000 };
  await page.clock.fastForward(5100);
  await frame.locator('#workspaceResultPanel:not([hidden])').waitFor();
  assert.equal(await frame.locator('[data-receipt-field="orderNo"]').first().textContent(), '待同步');
  const copiedAt = openedAt + 3000;
  next.receipt = { orderNo: 'OD-LOCAL-0123', accountEmail: 'fixture@example.test', plan: 'Plus', method: 'card',
    codeTail: 'AB12', cardLast4: '4321', recordedAt: openedAt, confirmedAt: copiedAt };
  const beforeDetail = reads;
  await frame.locator('#workspaceReceiptOpen').click();
  const dialog = frame.locator('#workspaceReceiptDialog[open]');
  await dialog.getByText('OD-LOCAL-0123').waitFor();
  await dialog.getByText('兑换码及支付卡尾号').click();
  await dialog.getByText('4321', { exact:true }).waitFor();
  await dialog.getByRole('button', { name: '复制订单信息' }).click();
  await dialog.getByText('订单信息已复制').waitFor();
  const excerpt = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  assert.match(excerpt, /^订单：OD-LOCAL-0123\n套餐：Plus\n充值方式：ChatGPT 信用卡充值\n卡尾：AB12\n记录时间：2026\/11\/10 23:14:37\n状态：充值成功\n账号：f\*\*\*@example.test\n页面参考号（非订单号）：flow_[a-f0-9-]{36}$/);
  assert.doesNotMatch(excerpt, /fixture@example|4321|KC-FIXTURE|PRIVATE-/);
  assert.equal(reads, beforeDetail + 1, '订单尚未入单时打开详情只补读一次，复制完整回执不发请求');
  await frame.locator('#workspaceReceiptClose').click();
  if (output) await page.screenshot({ path: `${output}/result-desktop.png`, fullPage: true });
  await frame.locator('#workspaceLogTab').click();
  await entries.getByText(/开通成功/).waitFor();
  assert.equal(await frame.locator('#flowStatusBadge').isVisible(), true, '完成状态保留在第一行');
  assert.equal(await entries.locator('li[data-tone="success"] time').textContent(), '23:14:40');
  assert.equal(await refresh.isEnabled(), false);
  assert.doesNotMatch(await frame.locator('body').innerText(), /PRIVATE-/);
  const finalReads = reads;
  await page.clock.fastForward(6000);
  assert.equal(reads, finalReads, '结束后停止轮询');
  assert.equal(submissions, 1, '刷新不重复提交充值');
  const finalText = await entries.innerText();
  await frame.getByRole('button', { name: '兑换码查询', exact: true }).click();
  await frame.getByRole('button', { name: '自助充值', exact: true }).click();
  assert.equal(await entries.innerText(), finalText, '页签切换保留本次日志');
  if (output) await page.screenshot({ path: `${output}/completed-desktop.png`, fullPage: true });
  await frame.locator('#backToStep1').click();
  assert.equal(await entries.locator('li').count(), 0, '更换兑换码隔离上次记录');
  assert.equal(await frame.locator('#workspaceLogEmpty').isVisible(), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(traffic.external, []);
});

test('普通切页保留填写内容，锁屏销毁；静止任务降低读取频率并按版本变化更新', { timeout: 50_000 }, async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await interceptDesign(context, { actor, localFixtures: {} });
  const jobKey = 'retained-fixture';
  let reads = 0, verifies = 0, submissions = 0, stage = 'preparing';
  await context.route(url => url.pathname === api + 'verify-cdk', route => {
    verifies++;
    if (route.request().postDataJSON()?.cdk === 'UNAVAILABLE-FIXTURE')
      return route.fulfill({ json: { success: false, message: '离线验收：兑换码无效' } });
    return route.fulfill({ json: { success: true, data: { plan_type: 'pro200', plan_label: 'Pro 200' } } });
  });
  await context.route(url => url.pathname === api + 'run-process', route => {
    submissions++;
    return route.fulfill({ json: { success: true, jobKey } });
  });
  await context.route(url => url.pathname === api + 'task-status/' + jobKey, route => {
    reads++;
    return route.fulfill({ json: { success: true, data: { jobKey, status: 'running', progress: 10, stage, steps: [] } } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.goto(origin + '/#/workspace/recharge');
  const frame = frameOf(page);
  await frame.locator('#cdkInput').waitFor();
  const fixture = JSON.parse(session());
  const prepared = JSON.stringify({ ...fixture, account: { planType: 'plus' } });
  const accountInput = frame.locator('#tokenInput');
  await accountInput.fill(prepared);
  await frame.locator('#workspaceAccount').filter({ hasText: 'fixture@example.test' }).waitFor();
  assert.equal(await frame.locator('#workspaceMembership').textContent(), 'Plus');
  assert(await frame.locator('#startBtn').isDisabled());
  assert.equal(verifies, 0);
  const returnToForm = async () => {
    await page.goto(origin + '/#/overview');
    await page.locator('iframe[data-view="redeem"][hidden]').waitFor({ state: 'attached' });
    await page.goto(origin + '/#/workspace/recharge');
    await accountInput.waitFor();
  };
  await returnToForm();
  assert.equal(await accountInput.inputValue(), prepared, '未验码时切换页面也保留已填写资料');
  await frame.locator('#cdkInput').fill('UNAVAILABLE-FIXTURE');
  await frame.locator('#redeemBtn').click();
  await frame.getByText('离线验收：兑换码无效', { exact: true }).waitFor();
  assert.equal(await accountInput.inputValue(), prepared, '验码失败时保留已填写账号');
  assert.equal(await frame.locator('#workspaceMembership').textContent(), 'Plus');
  assert(await frame.locator('#startBtn').isDisabled());
  assert.equal(submissions, 0);
  const code = 'RETAINED-FIXTURE';
  await frame.locator('#cdkInput').evaluate((node, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, code);
  await frame.locator('#workspaceVerifiedPlan:not([hidden])').waitFor();
  assert.equal(await accountInput.inputValue(), prepared);
  assert(await frame.locator('#startBtn').isEnabled(), '验码成功后直接使用已经填写并识别的账号');
  let json;
  for (const [raw, label, detail] of [
    ['free', '免费用户'], ['plus', 'Plus'], ['pro_5x', 'Pro 100'], ['pro200', 'Pro 200'],
    ['pro', 'Pro 500', 'chatgpt_pro_50x'], ['pro', 'Pro（档位未注明）'], ['', '未提供']
  ]) {
    json = JSON.stringify({ ...fixture, account: { planType: raw, entitlement: { subscription_plan: detail } } });
    await frame.locator('#tokenInput').fill(json);
    assert.equal(await frame.locator('#workspaceMembership').textContent(), label);
    assert.equal(await frame.locator('#workspacePlan').textContent(), 'Pro 200', '当前会员不应改写兑换码套餐');
  }
  await returnToForm();
  assert.equal(await frame.locator('#tokenInput').inputValue(), json);
  assert.equal(await frame.locator('#cdkInput').inputValue(), code);
  assert.equal(verifies, 2, '切页和更换账号资料不会重复验证兑换码');
  assert.equal(submissions, 0);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const secret of [code, fixture.accessToken, 'fixture@example.test']) assert(!stored.includes(secret));
  await page.clock.fastForward(60_000);
  assert.equal(reads, 0, '空闲页一分钟内没有任务读取');
  await frame.locator('#startBtn').click();
  await frame.locator('#workspaceLogRefresh:not([disabled])').waitFor();
  assert.equal(reads, 1);
  const increment = async ms => {
    const before = reads;
    await page.clock.fastForward(ms);
    await page.waitForFunction(() => {
      const frame = document.querySelector('iframe[data-view=redeem]');
      return !frame.contentDocument.getElementById('workspaceLogRefresh').disabled;
    });
    assert.equal(reads, before + 1);
  };
  for (const ms of [1500, 3000, 6000, 10000, 15000]) await increment(ms);
  const stable = reads;
  await page.clock.fastForward(10000);
  assert.equal(reads, stable, '长时间没有新进度时不按旧 1.5 秒间隔读取');
  stage = 'paying';
  await page.evaluate(() => {
    document.querySelector('iframe[data-view=redeem]').contentWindow.postMessage({
      source: 'id-recharge-shell', type: 'data-change', scopes: ['recharge-activity']
    }, location.origin);
  });
  await page.clock.fastForward(100);
  await frame.locator('#taskProgressText').filter({ hasText: '正在付款' }).waitFor();
  assert.equal(reads, stable + 1, '变更唤醒读回应早于下一次兜底');
  const setVisible = async visible => {
    await page.evaluate(visible => document.querySelector('iframe[data-view=redeem]').contentWindow.postMessage({
      source: 'id-recharge-shell', type: 'visibility', visible
    }, location.origin), visible);
    await page.waitForFunction(value => document.querySelector('iframe[data-view=redeem]').contentWindow.idRechargeVisible === value, visible);
  };
  await setVisible(false);
  const hiddenReads = reads;
  await page.clock.fastForward(60_000);
  assert.equal(reads, hiddenReads);
  await setVisible(true);
  await frame.locator('#workspaceLogRefresh:not([disabled])').waitFor();
  assert.equal(reads, hiddenReads + 1);
  assert.equal(submissions, 1);
  await page.evaluate(() => window.IDDesignAPI.clearPageRegions());
  assert.equal(await page.locator('iframe[data-view=redeem]').count(), 0, '登录身份清理销毁持有敏感输入的文档');
});

test('工作台布局对齐、内部发票助手与免刷新闭环', { timeout: 60_000 }, async t => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await interceptDesign(context, { actor, localFixtures: {} });
  const jobKey = 'job-loop-1';
  let next = { status: 'failed', stage: 'paying', progress: 65, message: '发卡行拒绝交易' };
  const sessionJson = session();
  await context.route(url => url.pathname === api + 'verify-cdk', route =>
    route.fulfill({ json: { success: true, data: { plan_type: 'plus', plan_label: 'Plus' } } }));
  await context.route(url => url.pathname === api + 'run-process', route =>
    route.fulfill({ json: { success: true, jobKey, stage: 'preparing' } }));
  await context.route(url => url.pathname === api + 'task-status/' + jobKey, route =>
    route.fulfill({ json: { success: true, data: { jobKey, ...next, terminalAt: '2026-12-08T16:00:00Z' } } }));
  await context.route(url => url.pathname === api + 'public/subscription/check', route =>
    route.fulfill({ json: { success: true, data: { hasActiveSubscription: true, email: 'loop@example.test', plan: 'Plus', expiresAtDisplay: '2027-01-01', remainingDaysDisplay: '24 天', autoRenew: '已开启' } } }));

  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(origin + '/#/workspace/recharge');
  const frame = frameOf(page);
  await frame.locator('.workspace-stock-list li').first().waitFor();

  // 1. Desktop alignment: stock cards (no heading) align with left form, progress starts at top aligned with stock
  const boxes = await frame.locator('body').evaluate(() => {
    const r = sel => document.querySelector(sel).getBoundingClientRect();
    return { stock: r('.workspace-stock'), form: r('.workspace-recharge-form'), progress: r('.workspace-recharge-progress') };
  });
  assert.equal(await frame.locator('.workspace-stock-heading').count(), 0, '套餐库存标题已移除');
  assert(Math.abs(boxes.stock.x - boxes.form.x) <= 2, '套餐库存左边缘与左侧表单对齐');
  assert(Math.abs(boxes.stock.right - boxes.form.right) <= 2, '套餐库存右边缘与左侧表单对齐');
  assert(Math.abs(boxes.progress.y - boxes.stock.y) <= 2, '右侧充值进度顶部与套餐库存顶部齐平');
  assert.equal(await frame.getByRole('button', { name: '复制客户充值链接' }).count(), 0);
  assert.equal(await frame.getByRole('link', { name: '预览客户充值页（新标签页）' }).count(), 0);

  // 2. Internal invoice assistant tab & unified 1320px width
  await frame.getByRole('button', { name: '发票助手', exact: true }).click();
  await frame.locator('#workspaceInvoice:not([hidden])').waitFor();
  const invoiceWidth = await frame.locator('#workspaceInvoice').evaluate(n => n.getBoundingClientRect().width);
  const redeemTabWidth = await frame.locator('.workspace-recharge-heading').evaluate(n => n.clientWidth);
  assert(invoiceWidth <= 1320 && invoiceWidth >= 900 && redeemTabWidth >= invoiceWidth);
  await frame.locator('#invoiceSessionInput').fill(sessionJson);
  await frame.locator('#invoiceCheckBtn').click();
  await frame.locator('#invoiceResultCard:not([hidden])').waitFor();
  assert.equal(await frame.locator('#invoiceActiveBadge').textContent(), '订阅有效');
  await frame.getByRole('button', { name: '自助充值', exact: true }).click();
  assert.equal(await frame.locator('#invoiceSessionInput').inputValue(), '', '离开页签清空敏感会话');

  // 3. Failed -> reset without page reload -> success -> next order without page reload
  await frame.locator('#cdkInput').fill('LOOP-CODE-1111');
  await frame.locator('#redeemBtn').click();
  await frame.locator('#tokenInput').fill(sessionJson);
  await frame.locator('#startBtn:not([disabled])').click();
  await frame.locator('#workspaceOutcomeBar[data-state="failed"]:not([hidden])').waitFor();
  await frame.locator('#workspaceNextOrderBtn').click();
  assert.equal(await frame.locator('#cdkInput').inputValue(), '');
  assert.equal(await frame.locator('#tokenInput').inputValue(), '');
  assert(await frame.locator('#workspaceOutcomeBar').isHidden());

  next = {
    status: 'success', stage: 'completed', progress: 100,
    receipt: { orderNo: 'OD-LOOP-999', accountEmail: 'l***@example.test', plan: 'plus', method: 'card', cardLast4: '8888', confirmedAt: '2026-12-08T16:00:00Z' }
  };
  await frame.locator('#cdkInput').fill('LOOP-CODE-2222');
  await frame.locator('#redeemBtn').click();
  await frame.locator('#tokenInput').fill(sessionJson);
  await frame.locator('#startBtn:not([disabled])').click();
  await frame.locator('#workspaceResultPanel:not([hidden])').waitFor();
  await frame.getByRole('button', { name: '继续充值下一笔', exact: true }).click();
  assert.equal(await frame.locator('#cdkInput').inputValue(), '');
  assert.equal(await frame.locator('#tokenInput').inputValue(), '');
  assert(await frame.locator('#workspaceResultPanel').isHidden());
});
