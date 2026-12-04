import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { interceptDesign, origin, settle, toggleDesignTheme } from './helpers/offline-design.mjs';

const code = 'KC-OFFLINE-DISPLAY';
const jobKey = 'offline-recharge-display';
const email = 'offline-recharge@example.test';
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const account = JSON.stringify({
  user: { email },
  accessToken: [
    encode({ typ: 'JWT', alg: 'RS256' }),
    encode({
      iss: 'https://auth.openai.com',
      aud: 'https://api.openai.com/v1',
      'https://api.openai.com/auth': { chatgpt_account_id: 'offline', chatgpt_user_id: 'offline' },
      scp: ['model.request'],
      exp: Math.floor(Date.now() / 1000) + 3600
    }),
    'offline-fixture-signature'
  ].join('.')
});
const api = origin + '/integrations/codexdaichong/api/';

const queryEntries = [
  ['online', 'online-recharge/chatgpt'],
  ['workspace', 'workspace/recharge']
];
const visibleFrame = '#main > [data-page-region]:not([hidden]) .recharge-integration__content iframe:not([hidden])';
const queryOutput = process.env.ID_LAYOUT_QA_OUTPUT;

test('两个站内查询入口共用单笔和批量界面，展示当前查询结果并隔离过期响应', { timeout: 100000 }, async t => {
  const { chromium } = await import(process.env.ID_RECHARGE_QA_PLAYWRIGHT
    ? pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href : 'playwright');
  if (queryOutput) await mkdir(queryOutput, { recursive: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) {
    await t.test(width + 'px ' + theme, async t => {
      const context = await browser.newContext({ viewport: { width, height: width > 900 ? 900 : 844 }, serviceWorkers: 'block' });
      t.after(() => context.close());
      const traffic = await interceptDesign(context, { actor: { id: 'queries', role: 'super', name: '查询验收' }, localFixtures: {} });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const singleCode = 'KC-QA-QUERY', otherCode = 'KC-QA-SECOND', lateCode = 'KC-QA-OLD';
      let pending, pendingBatch, failBatch, emptyBatch;
      const errors = [], reads = [], writes = [];
      page.on('pageerror', e => errors.push(e.message));
      await context.route(api + '**', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.pathname.endsWith('/cdk/query')) {
          assert.equal(req.method(), 'GET');
          const code = url.searchParams.get('cdk');
          reads.push(code);
          if (code === lateCode) {
            const wait = pending;
            wait.started.resolve();
            await wait.release.promise;
            return route.fulfill({ status: 404, json: { success: false, message: '旧查询回执' } })
              .finally(() => wait.finished.resolve());
          }
          if (code === 'KC-QA-MISSING') return route.fulfill({ status: 404, json: { success: false, message: '未找到此兑换码' } });
          return route.fulfill({ json: { success: true, data: { status: '已使用', planLabel: 'Pro 200', accountEmail: 'query@example.test',
            usedAt: '2026-12-01 10:15:00' } } });
        }
        if (url.pathname.endsWith('/cdk/query-batch')) {
          assert.equal(req.method(), 'POST');
          const { cdks } = req.postDataJSON();
          writes.push(cdks);
          const wait = pendingBatch;
          if (wait) {
            wait.started.resolve();
            await wait.release.promise;
          }
          if (failBatch) return route.fulfill({ status: 503, json: { success: false, message: '批量查询服务暂不可用' } });
          const results = emptyBatch ? [] : cdks.map((cdk, i) => ({ cdk, status: i ? '未使用' : '已使用', planLabel: i ? 'Plus' : 'Pro 200',
            accountEmail: i ? '' : 'query@example.test', usedAt: i ? '' : '2026-12-01 10:15:00' }));
          return route.fulfill({ json: { success: true, data: {
            summary: { total: results.length, unused: results.length ? 1 : 0, used: results.length ? 1 : 0 }, results
          } } }).finally(() => wait?.finished.resolve());
        }
        if (req.method() !== 'GET') {
          writes.push(url.pathname);
          return route.abort();
        }
        return route.fallback();
      });
      t.after(() => { pending?.release.resolve(); pendingBatch?.release.resolve(); });
      const frame = page.frameLocator(visibleFrame);
      const capture = async (entry, mode) => {
        if (!queryOutput || width === 320 || (entry === 'online' ? theme !== 'light' : theme !== 'dark')) return;
        await page.mouse.move(width - 1, 1);
        await page.screenshot({ path: join(queryOutput, entry + '-' + mode + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
      };
      for (const [entry, path] of queryEntries) {
        await page.goto(origin + '/#/' + path);
        if (entry === 'workspace') await frame.getByRole('button', { name: '兑换码查询', exact: true }).click();
        const query = frame.locator('#querySection.recharge-query-editor');
        const heading = query.getByRole('heading', { name: '查询充值结果' });
        const single = query.getByLabel('兑换码', { exact: true }), batch = query.getByLabel('批量兑换码', { exact: true });
        const status = query.locator('#queryStatusMessage'), results = query.locator('#batchQueryResults');
        const singleTab = query.getByRole('tab', { name: '单个查询' }), batchTab = query.getByRole('tab', { name: '批量查询' });
        await heading.waitFor();
        if (entry === 'online' && theme === 'dark') await toggleDesignTheme(page);
        if (theme === 'dark') await frame.locator('html[data-id-theme="dark"]').waitFor({ state: 'attached' });
        assert.equal(await single.inputValue(), '', '首次打开该入口不能显示其他入口的兑换码');
        const help = query.locator('.recharge-query-title .title-help');
        await help.locator('summary').click();
        await help.locator('.title-description').waitFor();
        await help.locator('summary').press('Escape');
        await help.locator('.title-description').waitFor({ state: 'hidden' });
        const readCount = reads.length;
        await query.locator('#queryBtn').click();
        await status.getByText(/请输入.*码/).waitFor();
        assert.equal(reads.length, readCount);
        await single.fill('KC-QA-MISSING');
        await query.locator('#queryBtn').click();
        await status.getByText('未找到此兑换码', { exact: true }).waitFor();
        await single.fill(singleCode);
        await single.press('Enter');
        await status.getByText('query@example.test', { exact: true }).waitFor();
        await status.getByText('Pro 200', { exact: true }).waitFor();
        await status.getByText('已使用', { exact: true }).waitFor();
        const fields = status.locator('.query-row');
        const positions = await fields.evaluateAll(nodes => nodes.map(n => {
          const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
        }));
        assert(positions.length >= 4);
        if (width > 900) assert(Math.abs(positions[0].top - positions[1].top) <= 1 && positions[0].right <= positions[1].left);
        else assert(positions[0].bottom <= positions[1].top + 1);
        await capture(entry, 'single');

        pending = { started: Promise.withResolvers(), release: Promise.withResolvers(), finished: Promise.withResolvers() };
        await single.fill(lateCode);
        await query.locator('#queryBtn').click();
        await pending.started.promise;
        await singleTab.press('ArrowRight');
        assert.equal(await batchTab.getAttribute('aria-selected'), 'true');
        assert(await batchTab.evaluate(node => node === document.activeElement));
        const writeCount = writes.length;
        await query.locator('#batchQueryBtn').click();
        await status.getByText(/请输入.*码|至少.*个/).waitFor();
        assert.equal(writes.length, writeCount);
        await batch.fill([singleCode, otherCode, singleCode].join('\n'));
        await query.locator('#batchQueryCount').getByText(/2 个/).waitFor();
        failBatch = true;
        await query.locator('#batchQueryBtn').click();
        await status.getByText('批量查询服务暂不可用', { exact: true }).waitFor();
        assert.equal(await batch.inputValue(), [singleCode, otherCode, singleCode].join('\n'));
        failBatch = false;
        emptyBatch = true;
        await query.locator('#batchQueryBtn').click();
        await results.getByText(/共 0 个|没有查询结果|暂无查询结果/).waitFor();
        assert.equal(await results.locator('.batch-query-row').count(), 0);
        emptyBatch = false;
        await batch.fill([singleCode, otherCode].join('\n'));
        await query.locator('#batchQueryBtn').click();
        await results.getByText(otherCode, { exact: true }).waitFor();
        assert.equal(await results.locator('.batch-query-row').count(), 2);
        assert.deepEqual(writes.slice(writeCount), Array.from({ length: 3 }, () => [singleCode, otherCode]));
        pending.release.resolve();
        await pending.finished.promise;
        await settle(page);
        assert(await results.isVisible());
        assert.equal(await status.getByText('旧查询回执', { exact: true }).isVisible(), false);
        const rowFields = results.getByRole('table').getByRole('row').filter({ hasText: singleCode }).getByRole('cell');
        assert.deepEqual(await rowFields.evaluateAll(nodes => nodes.map(n => n.dataset.label)), ['兑换码', '状态', '套餐', '充值账号', '使用时间']);
        assert.equal(await results.locator('.batch-query-columns').isVisible(), width > 900);
        assert(await query.evaluate(n => n.scrollWidth <= n.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
        await capture(entry, 'batch');

        const pendingCode = 'KC-QA-BEFORE-NAVIGATION-' + entry.toUpperCase();
        pendingBatch = { started: Promise.withResolvers(), release: Promise.withResolvers(), finished: Promise.withResolvers() };
        await batch.fill(pendingCode);
        await query.locator('#batchQueryBtn').click();
        await pendingBatch.started.promise;
        const [, otherPath] = queryEntries.find(([name]) => name !== entry);
        await page.goto(origin + '/#/' + otherPath);
        await frame.locator(entry === 'online' ? 'body[data-recharge-workspace]' : 'body[data-recharge-query]').waitFor();
        await page.goto(origin + '/#/' + path);
        await batch.waitFor();
        assert.equal(await batchTab.getAttribute('aria-selected'), 'true');
        assert.equal(await batch.inputValue(), pendingCode);
        assert(await query.locator('#batchQueryBtn').isEnabled(), '返回后应能立即发起新查询');
        pendingBatch.release.resolve();
        await pendingBatch.finished.promise;
        pendingBatch = undefined;
        await settle(page);
        assert.equal(await results.getByText(pendingCode, { exact: true }).count(), 0,
          '离开本入口前发出的回执不能在返回后生成结果');
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(traffic.external, []);
    });
  }
});

test('recharge shortcuts and server-reported progress work on desktop and touch screens', async (t) => {
  const { chromium } = await import(process.env.ID_RECHARGE_QA_PLAYWRIGHT
    ? pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href : 'playwright');
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    await t.test(width + 'px', { timeout: 40_000 }, async (t) => {
      const mobile = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: mobile });
      t.after(() => context.close());
      const routes = await interceptDesign(context, {
        actor: { id: 'display-fixture', name: '离线验收管理员', role: 'admin' }, localFixtures: {}
      });
      await context.addInitScript(() => {
        window.clipboardFixture = { value: '', denied: false };
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            async readText() {
              if (window.clipboardFixture.denied) throw new DOMException('Denied', 'NotAllowedError');
              return window.clipboardFixture.value;
            },
            async writeText(value) {
              if (window.clipboardFixture.denied) throw new DOMException('Denied', 'NotAllowedError');
              window.clipboardFixture.copied = value;
            }
          }
        });
      });

      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      await page.clock.install();
      const errors = [];
      const submissions = [];
      const verifyCodes = [];
      let socketAttempts = 0;
      let taskReads = 0;
      let reenterRunningCode = false;
      let task = { status: 'running', stage: 'payment_details', progress: 25 };
      let taskAvailable = true;
      let rejection = mobile ? 'plan-cards' : 'maintenance';
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('websocket', () => socketAttempts++);
      await page.route(api + 'verify-cdk', (route) => {
        verifyCodes.push(route.request().postDataJSON());
        if (verifyCodes.at(-1).cdk === 'INVALID') {
          return route.fulfill({ json: { success: false, message: '兑换码无效' } });
        }
        const data = { plan_type: 'plus', plan_label: 'Plus' };
        if (reenterRunningCode) Object.assign(data, { status: 'processing', jobKey });
        return route.fulfill({ json: { success: true, data } });
      });
      await page.route(api + 'run-process', (route) => {
        submissions.push(route.request().postDataJSON());
        if (rejection) {
          const json = rejection === 'maintenance'
            ? { success: false, notAccepted: true, code: 'maintenance_mode', message: '系统维护中，充值任务未启动，请待维护结束后再提交' }
            : rejection === 'plan-cards'
              ? { success: false, notAccepted: true, code: 'recharge_plan_cards_unavailable', message: '该套餐暂无可用银行卡，请稍后再试或联系客服。' }
              : { success: false, message: 'Offline upstream unavailable' };
          return route.fulfill({ status: rejection === 'maintenance' || rejection === 'plan-cards' ? 503 : 200, json });
        }
        return route.fulfill({ json: { success: true, jobKey, stage: 'preparing' } });
      });
      await page.route(url => url.origin + url.pathname === api + 'task-status/' + jobKey, (route) => {
        taskReads++;
        return taskAvailable
          ? route.fulfill({ json: { success: true, data: { jobKey, ...task } } })
          : route.fulfill({ status: 503, json: { success: false } });
      });
      await page.route(api + 'cdk/query?*', (route) =>
        route.fulfill({ json: { success: true, data: { status: '开通中', planLabel: 'Plus', jobKey } } })
      );
      await page.route(api + 'cdk/query-batch', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: { results: [{ cdk: code, status: '未使用' }], summary: { total: 1, unused: 1 } }
          }
        })
      );

      await page.goto(origin + '/#/workspace/recharge');
      const frame = page.frameLocator('#main > [data-page-region]:not([hidden]) .recharge-integration__content iframe:not([hidden])');
      if (mobile) await toggleDesignTheme(page);
      const codeInput = frame.locator('#cdkInput');
      const accountInput = frame.locator('#tokenInput');
      const pasteCode = frame.locator('#redeemBtn');
      const pasteAccount = frame.locator('[data-workspace-clipboard="tokenInput"] [data-paste]');
      const clearCode = frame.locator('[data-workspace-clipboard="cdkInput"] [data-clear]');
      const clearAccount = frame.getByRole('button', { name: '清空账号资料' });
      const submit = frame.locator('#startBtn');
      const status = frame.locator('#statusMessage');
      const stage = frame.locator('#taskProgressText');
      const hint = frame.locator('#taskProgressHint');
      const title = frame.locator('#taskProgressTitle');
      const press = (button) => mobile ? button.tap() : button.click();
      const clipboard = (value, denied = false) =>
        frame.locator('html').evaluate((_html, fixture) => Object.assign(window.clipboardFixture, fixture), { value, denied });
      const waitForText = (target, message) => target.getByText(message, { exact: true }).waitFor();
      const advancePoll = () => page.clock.runFor(5200);

      await pasteCode.waitFor();
      const clientLink = frame.getByRole('link', { name: '预览客户充值页（新标签页）' });
      const copyClientLink = frame.getByRole('button', { name: '复制客户充值链接' });
      assert.equal(await clientLink.getAttribute('href'), '/recharge/redeem');
      await press(copyClientLink);
      await waitForText(copyClientLink, '链接已复制');
      assert.equal(await frame.locator('html').evaluate(() => window.clipboardFixture.copied), origin + '/recharge/redeem');
      await clipboard('', true);
      await press(copyClientLink);
      const manualClientLink = frame.getByRole('textbox', { name: '手动复制客户充值链接' });
      assert.equal(await manualClientLink.inputValue(), origin + '/recharge/redeem');
      await clipboard('');
      await press(copyClientLink);
      assert(await pasteAccount.isVisible() && await pasteAccount.isEnabled());
      assert(await clearAccount.isVisible() && await clearAccount.isDisabled());
      assert(await submit.isDisabled());
      assert.equal(await frame.locator('#workspaceConfirm').count(), 0);
      const fitsTouch = button => button.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.height >= 44 && box.left >= 0 && box.right <= innerWidth;
      });
      if (mobile) assert(await fitsTouch(pasteCode));
      await clipboard(' ');
      await press(pasteCode);
      await frame.locator('#cdkInputClipboardStatus').getByText(/剪贴板没有可粘贴的文本|请复制.*兑换码/).waitFor();
      await codeInput.fill(code);
      assert.equal(await codeInput.inputValue(), code);
      await press(clearCode);
      assert.equal(await codeInput.inputValue(), '');
      assert.equal(await clearCode.isDisabled(), true);
      assert.deepEqual(verifyCodes, []);
      await clipboard(' ' + code + '\n');
      await press(pasteCode);
      await frame.locator('#workspaceVerifiedPlan').getByText(/Plus/).waitFor();
      assert.deepEqual(verifyCodes, [{ cdk: code }]);
      assert.equal(await pasteCode.isVisible(), false);
      if (mobile) assert(await fitsTouch(pasteAccount));
      await clipboard(account);
      await press(pasteAccount);
      assert.equal(await accountInput.inputValue(), account);
      await waitForText(frame.locator('#workspaceAccount'), email);
      assert.equal(await submit.isEnabled(), true);
      assert.deepEqual(submissions, []);
      await press(frame.getByRole('button', { name: '更换兑换码' }));
      assert.equal(await accountInput.inputValue(), account);
      assert(await submit.isDisabled());
      await codeInput.fill('INVALID');
      await codeInput.press('Enter');
      const codeFeedback = frame.locator('#workspaceCodeFeedback');
      await waitForText(codeFeedback, '兑换码无效');
      assert(await codeFeedback.isVisible());
      if (mobile) assert((await codeFeedback.boundingBox()).y < page.viewportSize().height);
      await codeInput.fill(code);
      await codeInput.press('Enter');
      await frame.locator('#workspaceVerifiedPlan').waitFor({ state: 'visible' });
      assert.equal(await accountInput.inputValue(), account);
      await clipboard('', true);
      await press(pasteAccount);
      await frame.locator('#tokenInputClipboardStatus').getByText(/无法读取剪贴板/).waitFor();
      assert.equal(await accountInput.inputValue(), account);
      await press(clearAccount);
      assert.equal(await accountInput.inputValue(), '');
      assert(await clearAccount.isVisible() && await clearAccount.isDisabled());
      assert.equal(await frame.locator('#workspaceAccount').textContent(), '填写后显示');
      assert.equal(await frame.locator('#workspaceMembership').textContent(), '填写后显示');
      assert.equal(await frame.locator('#workspacePlan').textContent(), 'Plus');
      assert.equal(await submit.isDisabled(), true);
      assert.deepEqual(submissions, []);
      await clipboard(account);
      await press(pasteAccount);

      await press(submit);
      await status.getByText(mobile ? /该套餐暂无可用银行卡/ : /系统维护中，充值任务未启动/).waitFor();
      assert.equal(await accountInput.inputValue(), account);
      assert.equal(await submit.isEnabled(), true);
      assert.deepEqual(submissions, [{ cdk: code, session: account }]);
      assert.equal(taskReads, 0);

      rejection = '';
      await press(submit);
      await waitForText(stage, '正在填写支付资料');
      await waitForText(title, '开通中');
      assert.equal(await frame.locator('#taskProgressPercent').textContent(), '25%');
      assert.equal(await frame.locator('#statusMessage').isVisible(), false);
      assert.equal(await accountInput.inputValue(), '');
      await waitForText(frame.locator('#workspaceAccount'), email);
      assert.equal(await pasteCode.isVisible(), false);
      assert.equal(await pasteAccount.isDisabled(), true);
      assert.equal(await submit.isDisabled(), true);
      assert.equal(await frame.locator('#taskProgress').evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
      assert.equal(submissions.length, 2);

      taskAvailable = false;
      await advancePoll();
      await hint.getByText(/正在重新连接/).waitFor();
      assert.equal(await stage.textContent(), '正在填写支付资料');
      assert.equal(await submit.isDisabled(), true);
      taskAvailable = true;
      task = { status: 'running', stage: 'paying', progress: 40, captcha: { id: 'offline-captcha', stage: 'awaiting_captcha' } };
      await advancePoll();
      await waitForText(stage, '正在付款');
      assert.equal(await frame.locator('#captchaVerificationPanel').count(), 0);
      assert.equal(context.pages().length, 1);
      task = { status: 'running', stage: 'private stage fixture', progress: 100, captcha: null };
      await advancePoll();
      await waitForText(stage, '处理中');
      await hint.getByText(/无需重复提交/).waitFor();
      assert.equal(await frame.locator('#taskProgressPercent').textContent(), '99%');

      task = mobile
        ? { status: 'failed', manualReview: true, progress: 90, message: 'private diagnostic fixture' }
        : { status: 'success', renewalUnconfirmed: true, progress: 100, message: 'private diagnostic fixture' };
      await advancePoll();
      if (!mobile) {
        await frame.locator('#workspaceResultPanel').getByText('充值成功', { exact: true }).waitFor();
        assert.equal(await frame.locator('#workspaceResultTab').getAttribute('aria-pressed'), 'true');
        await press(frame.getByRole('button', { name: '实时步骤', exact: true }));
      }
      await waitForText(title, mobile ? '开通结果待核对' : '开通成功');
      assert.equal(await frame.locator('#taskProgressPercent').textContent(), mobile ? '99%' : '100%');
      if (!mobile) await hint.getByText(/自动续订取消状态未确认/).waitFor();
      assert.equal(await frame.getByText('private diagnostic fixture').count(), 0);
      assert.equal(await pasteAccount.isDisabled(), true);
      assert.equal(await submit.isDisabled(), true);

      task = { status: 'running', stage: 'subscription_check', progress: 90 };
      await press(frame.getByRole('button', { name: '兑换码查询', exact: true }));
      assert.equal(await frame.locator('#queryInput').inputValue(), code);
      const readsBeforeQuery = taskReads;
      await press(frame.locator('#queryBtn'));
      await waitForText(frame.locator('.query-result-card'), '正在确认订阅状态');
      assert.equal(taskReads, readsBeforeQuery + 1);
      await press(frame.getByRole('tab', { name: '批量查询', exact: true }));
      await frame.locator('#batchQueryInput').fill(code);
      await press(frame.locator('#batchQueryBtn'));
      await waitForText(frame.locator('.batch-query-row'), '未使用');
      assert.equal(taskReads, readsBeforeQuery + 1);
      await press(frame.getByRole('button', { name: '自助充值', exact: true }));
      await waitForText(title, mobile ? '开通结果待核对' : '开通成功');

      if (!mobile) {
        await page.reload();
        reenterRunningCode = true;
        await accountInput.fill(account);
        await waitForText(frame.locator('#workspaceAccount'), email);
        await codeInput.fill(code);
        await press(frame.locator('#redeemBtn'));
        await waitForText(stage, '正在确认订阅状态');
        assert.equal(await accountInput.inputValue(), '');
        assert.equal(await frame.locator('#workspaceAccount').textContent(), '未取得');
        assert(await frame.locator('#workspaceCopyEmail').isHidden());
        assert.equal(await submit.isDisabled(), true);
        assert.equal(submissions.length, 2);

        await page.reload();
        reenterRunningCode = false;
        rejection = 'unknown';
        await codeInput.fill(code);
        await press(frame.locator('#redeemBtn'));
        await accountInput.fill(account);
        await press(submit);
        await status.getByText(/提交结果暂时无法确认/).waitFor();
        assert.equal(await accountInput.inputValue(), '');
        assert.equal(await submit.isDisabled(), true);
        assert.equal(await pasteAccount.isDisabled(), true);
        assert.equal(submissions.length, 3);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(routes.external, []);
      assert.equal(socketAttempts, 0);
    });
  }
});
