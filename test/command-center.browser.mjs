import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { interceptDesign, origin, settle, toggleDesignTheme } from './helpers/offline-design.mjs';

function makeSessionJson(email = 'vip@example.test', expOffsetSec = 3600 * 72) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return JSON.stringify({
    user: { id: 'user-vip', email },
    account: { id: 'acct-vip', planType: 'free' },
    accessToken: [
      part({ typ: 'JWT', alg: 'RS256' }),
      part({
        iss: 'https://auth.openai.com',
        aud: ['https://api.openai.com/v1'],
        scp: ['model.request'],
        exp: Math.floor(Date.now() / 1000) + expOffsetSec,
        'https://api.openai.com/auth': { chatgpt_account_id: 'acct-vip', chatgpt_user_id: 'user-vip', chatgpt_plan_type: 'free' }
      }),
      'sig'
    ].join('.')
  });
}

test('Phase 1 & 2: 5-center sidebar, Ctrl+K palette, command center readiness, smart recharge handoff & card ledger', { timeout: 90_000 }, async t => {
  const playwrightUrl = process.env.ID_RECHARGE_QA_PLAYWRIGHT
    ? pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href
    : 'playwright';
  const mod = await import(playwrightUrl);
  const { chromium } = mod.default || mod;
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());

  const copied = [];
  await context.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async text => { window.__copied.push(String(text)); },
        write: async items => {
          for (const item of items) {
            const blob = await item.getType('text/plain');
            window.__copied.push(await blob.text());
          }
        }
      }
    });
  });

  const actor = { id: 'super-1', name: '超级管理员', role: 'super' };
  const traffic = await interceptDesign(context, {
    actor,
    localFixtures: {
      commerce: { version: 1, data: { orders: [], customers: [], tenants: [] } },
      inventory: { version: 1, data: { mailboxes: [], accounts: [], batches: [] } },
      'card-types': { version: 1, items: [{ id: 'ct-1', name: '测试卡', active: true }], assignments: {} }
    }
  });

  let cleanupExecuted = false;
  await context.route('**/api/local/command-center/**', async route => {
    const url = new URL(route.request().url());
    const sub = url.pathname.slice('/api/local/command-center/'.length);
    if (sub === 'search') {
      const q = url.searchParams.get('q') || '';
      return route.fulfill({
        json: {
          query: q,
          elapsedMs: 3,
          groups: q.includes('vip') ? [{
            key: 'orders',
            label: '订单记录',
            items: [{ id: 'o1', title: 'OD-20261226-01 · GPT · Plus', subtitle: 'vip@example.test · 张三', badge: '有效', route: 'orders/gpt' }]
          }] : []
        }
      });
    }
    if (sub === 'readiness') {
      return route.fulfill({
        json: {
          generatedAt: Date.now(),
          overallLevel: 'danger',
          cards: {
            level: 'warn',
            plans: [
              { plan: 'plus', label: 'Plus', availableCards: 2, remainingUses: 6, level: 'ok' },
              { plan: 'pro100', label: 'Pro 100', availableCards: 1, remainingUses: 1, level: 'warn' },
              { plan: 'pro200', label: 'Pro 200', availableCards: 0, remainingUses: 0, level: 'danger' },
              { plan: 'pro500', label: 'Pro 500', availableCards: 1, remainingUses: 3, level: 'ok' }
            ]
          },
          proxies: {
            routeMode: 'pool',
            totalProxies: 28,
            level: 'danger',
            countries: [
              { code: 'PH', label: '菲律宾', total: 18, active: 18, healthy: 17, usedByPlans: ['plus', 'pro200'], level: 'ok' },
              { code: 'EG', label: '埃及', total: 10, active: 10, healthy: 0, usedByPlans: ['pro100', 'pro500'], level: 'danger' }
            ]
          },
          addresses: { enabled: true, minUnused: 10, replenishCount: 20, unusedCount: 35, usedCount: 1, totalCount: 36, level: 'ok' },
          safety: {
            automatic: true,
            pendingApprovalsCount: 0,
            manualHoldsCount: cleanupExecuted ? 0 : 12,
            staleHoldsCount: cleanupExecuted ? 0 : 10,
            level: cleanupExecuted ? 'ok' : 'warn'
          },
          expiringRenewals: [{
            orderId: 'o1', orderNo: 'OD-20261226-01', product: 'GPT', plan: 'Plus',
            email: 'vip@example.test', customerName: '张三', customerContact: '微信 wx_zhangsan',
            saleAmount: '168', saleCurrency: 'CNY', expiry: '2026-12-27 12:00',
            remainingHours: 18, urgency: 'urgent_24h', orderRoute: 'orders/gpt'
          }]
        }
      });
    }
    if (sub === 'customer-lookup') {
      return route.fulfill({
        json: {
          found: true,
          email: 'vip@example.test',
          customer: { id: 'c1', name: '张三', contact: '微信 wx_zhangsan' },
          history: { totalOrders: 3, recentOrders: [] },
          lastOrder: { orderNo: 'OD-1', product: 'GPT', plan: 'Plus', saleAmount: '168', saleCurrency: 'CNY', expiry: '2026-12-27' },
          inventoryMatch: { kind: '收信邮箱池', status: '已接入', queryCode: 'QCODE-8899' }
        }
      });
    }
    if (sub === 'direct-cdk') {
      return route.fulfill({ json: { success: true, cdk: 'KC-DIRECT-PLUS-9999', planType: 'plus', planLabel: 'Plus' } });
    }
    if (sub === 'card-ledger') {
      return route.fulfill({
        json: {
          generatedAt: Date.now(),
          summary: { totalCards: 1, activeCards: 1, totalSuccessCharges: 3, totalDeclinedCharges: 1, totalEstimatedCny: 412.5 },
          items: [{
            key: 'card:1', cardId: 1, last4: '7072', holder: 'ALICE', status: '正常',
            successCharges: 3, declinedCharges: 1, foreignTotals: { PHP: 3300 }, estimatedCny: 412.5,
            linkedOrderCount: 3, linkedOrderNos: ['OD-1', 'OD-2']
          }]
        }
      });
    }
    if (sub === 'cleanup-test-holds') {
      const body = route.request().postDataJSON();
      if (body.mode === 'preview') {
        return route.fulfill({
          json: {
            mode: 'preview', filter: body.filter, totalCount: 12, matchedCount: 10, recentProtectedCount: 2,
            items: [{ id: 501, accountEmail: '888888@flashcast.com.my', planType: 'plus', reason: 'test', ageHours: 96 }]
          }
        });
      }
      cleanupExecuted = true;
      return route.fulfill({ json: { success: true, resolvedCount: 10, failedCount: 0, remainingCount: 2, resolvedIds: [501] } });
    }
    return route.fallback();
  });

  await context.route('**/integrations/codexdaichong/api/verify-cdk', route =>
    route.fulfill({ json: { success: true, data: { plan_type: 'plus', plan_label: 'Plus', status: 'unused' } } })
  );
  await context.route('**/integrations/codexdaichong/api/run-process', route =>
    route.fulfill({ json: { success: true, jobKey: 'job-hand-1' } })
  );
  await context.route('**/integrations/codexdaichong/api/task-status/job-hand-1**', route =>
    route.fulfill({
      json: {
        success: true,
        data: {
          jobKey: 'job-hand-1', status: 'failed', isTerminal: true, progress: 55,
          diagnostics: { summary: '该账号触发免费试用活动，请手动操作', accountVerifiedFree: true, cdkRolledBack: true }
        }
      }
    })
  );

  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  // 1. Verify 5 Core Centers + Today Command Center readiness + 3-day expiring renewals + holds cleanup
  await page.goto(origin + '/#/overview');
  await page.locator('[data-readiness-card="cards"]').waitFor();
  const navGroups = await page.locator('#sidebar .nav-heading').allTextContents();
  assert.deepEqual(navGroups, ['今日指挥台', '代充工作台', '订单与续费', '资产与发码库', '财务与运维']);

  await page.locator('[data-readiness-card="proxies"]').getByText('埃及 0/10').waitFor();
  await page.locator('[data-readiness-card="addresses"]').getByText('未使用 35').waitFor();
  await page.getByText('3 天内到期续费快催（1）').waitFor();

  // Copy renewal reminder script
  await page.locator('[data-action="overview-copy-renewal-script"]').click();
  const scripts = await page.evaluate(() => window.__copied);
  assert(scripts.some(text => text.includes('vip@example.test') && text.includes('168 CNY')));

  // Cleanup historical manual holds preview & execute
  await page.locator('[data-action="overview-cleanup-holds"]').click();
  await page.locator('#drawer').getByText('#501 · 888888@flashcast.com.my').waitFor();
  await page.locator('[data-action="overview-cleanup-holds-execute"]').click();
  await page.locator('#drawer').waitFor({ state: 'hidden' });
  await page.locator('[data-readiness-card="safety"]').getByText('人工挂起 0').waitFor();

  // 2. Verify Ctrl+K Global Command Palette
  await page.keyboard.press('Control+k');
  const palette = page.locator('#command-palette-dialog');
  await palette.waitFor();
  await page.locator('#command-palette-input').fill('vip');
  await palette.getByText('OD-20261226-01 · GPT · Plus').waitFor();
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });

  // Verify dark mode & mobile width don't overflow
  await toggleDesignTheme(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '390px overview should not overflow');
  await page.setViewportSize({ width: 1440, height: 900 });
  await toggleDesignTheme(page);

  // 3. Verify Smart Recharge Workbench: direct-cdk + customer intel + failure -> in-memory handoff to manual
  await page.evaluate(() => window.IDDesignAPI.go('workspace/recharge'));
  const wsFrame = page.frameLocator('#main > [data-page-region="workspace/recharge"]:not([hidden]) iframe:not([hidden])');
  await wsFrame.locator('#workspaceDirectBar').waitFor();
  await wsFrame.locator('[data-direct-plan="plus"]').click();
  await wsFrame.locator('#workspaceVerifiedPlan').getByText('已锁定套餐 · Plus').waitFor();

  const rawJson = makeSessionJson('vip@example.test', 3600 * 72);
  await wsFrame.locator('#tokenInput').fill(rawJson);
  await wsFrame.locator('#workspaceCustomerIntel').getByText(/老客 · 张三/).waitFor();
  await wsFrame.locator('#workspaceCustomerIntel').getByText(/Token 有效/).waitFor();
  await wsFrame.locator('#workspaceCustomerIntel').getByText(/QCODE-8899/).waitFor();

  await wsFrame.locator('#startBtn').click();
  await wsFrame.locator('#workspaceTransferManualBtn').waitFor();
  await wsFrame.locator('#workspaceTransferManualBtn').click();

  // Verify in-memory handoff reached #/recharge/start cleanly with ZERO storage leaks
  await page.waitForURL('**/#/recharge/start');
  const manualFrame = page.frameLocator('#main > [data-page-region="recharge/start"]:not([hidden]) iframe:not([hidden])');
  await manualFrame.locator('#protoParsedEmail').getByText('vip@example.test', { exact: true }).waitFor();
  const storedLeaks = await page.evaluate(() => ({
    local: Object.values(localStorage).join(' '),
    session: Object.values(sessionStorage).join(' '),
    hash: location.hash
  }));
  assert(!storedLeaks.local.includes('user-vip') && !storedLeaks.session.includes('user-vip') && !storedLeaks.hash.includes('user-vip'));

  // 4. Verify Per-Card Financial Ledger Drawer
  await page.evaluate(() => window.IDDesignAPI.go('staff/finance/cards'));
  const cardsFrame = page.frameLocator('#main > [data-page-region="staff/finance/cards"]:not([hidden]) iframe[data-view="cards"]:not([hidden])');
  await cardsFrame.locator('#open_card_ledger_btn').click();
  await cardsFrame.locator('#card_ledger_drawer').getByText('•••• 7072').waitFor();
  await cardsFrame.locator('#card_ledger_summary').getByText('¥412.50').waitFor();
  await cardsFrame.locator('#card_ledger_body').getByText('¥412.50').waitFor();
  await page.keyboard.press('Escape');

  assert.deepEqual(errors, []);
  assert.deepEqual(traffic.external, []);
  assert.deepEqual(traffic.unavailable, []);
});
