import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { interceptDesign, origin } from './helpers/offline-design.mjs';

test('GPT/Claude/Apple/Gemini copy formats, 30-day query-code reset, suffixes, and Google-to-Gemini registration', { timeout: 60_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());

  const actor = { id: 'admin-1', name: '超级管理员', role: 'super' };
  const suffixStore = {
    version: 1,
    relayQuery: '',
    googleCredentials: '',
    managedQuery: '',
    gptAccount: '',
    claudeAccount: '',
    appleBalance: '',
    geminiAccount: '',
    grokAccount: ''
  };

  const inventory = {
    version: 1,
    data: {
      mailboxes: [
        {
          id: 'MAIL-G-1',
          type: 'google',
          email: 'christophercampbellkatb6@gmail.com',
          password: '1rLoNKbhBhT',
          totp: 'FUUX3K2Z7H7MJJZOTH244MGUJWEF6O4D',
          auxiliary: 'malakaireedmuvm@hotmail.com',
          phone: '+12025550101',
          country: '美国',
          status: '正常',
          health: 'normal',
          inventoryState: 'available',
          usageLinks: [],
          version: 1
        },
        {
          id: 'MAIL-R-1',
          type: 'relay',
          email: 'gpt-relay@icloud.com',
          status: '正常',
          health: 'normal',
          inventoryState: 'available',
          usageLinks: [],
          version: 1
        },
        {
          id: 'APPLE-1',
          type: 'apple',
          email: 'apple-bal@icloud.com',
          password: 'apple-pass-1',
          phone: '',
          security1: '答案1',
          security2: '',
          security3: '答案3',
          appStoreRegion: 'US',
          appleOpeningBalance: 50,
          status: '正常',
          health: 'normal',
          inventoryState: 'available',
          usageLinks: [],
          version: 1
        }
      ],
      accounts: [
        {
          id: 'GPT-1',
          type: 'gpt',
          email: 'gpt-relay@icloud.com',
          password: 'gpt-pass-1',
          totp: '',
          country: '美国',
          status: '正常',
          health: 'normal',
          inventoryState: 'available',
          usageLinks: [],
          version: 1
        },
        {
          id: 'CLAUDE-1',
          type: 'claude',
          email: 'claude-pool@gmail.com',
          password: 'claude-pass-1',
          country: '美国',
          status: '正常',
          health: 'normal',
          inventoryState: 'available',
          usageLinks: [],
          version: 1
        }
      ],
      batches: [
        {
          id: 'BATCH-1',
          kind: 'account',
          purpose: '客户下单',
          actorId: actor.id,
          actorName: actor.name,
          time: '2026-12-10 14:00',
          items: [
            { id: 'CLAIM-1', assetId: 'GPT-1', type: 'gpt', identity: 'gpt-relay@icloud.com', status: 'pending', claimedAt: '2026-12-10 14:00' }
          ]
        }
      ],
      returns: [],
      imports: [],
      registrations: [],
      undo: [],
      tableSettings: []
    }
  };

  const resetCalls = [];
  await interceptDesign(context, {
    actor,
    localFixtures: {
      inventory,
      'tools/mailbox-pool': { version: 3, inventoryVersion: 1, defaultValidDays: 30, items: [{ id: 'POOL-CLAUDE-1', email: 'claude-pool@gmail.com', active: true, expiresAt: '2026-12-20T00:00:00.000Z' }] }
    }
  });

  await context.route(origin + '/api/local/inventory', async route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: inventory });
    const body = req.postDataJSON();
    inventory.version += 1;
    if (body?.data) inventory.data = body.data;
    return route.fulfill({ json: { saved: true, version: inventory.version, data: inventory.data } });
  });

  await context.route(origin + '/api/local/tools/mailbox-delivery', async route => {
    const req = route.request();
    if (req.method() === 'GET') return route.fulfill({ json: suffixStore });
    if (req.method() === 'PUT') {
      const body = req.postDataJSON();
      suffixStore.version += 1;
      for (const [k, v] of Object.entries(body)) {
        if (k !== 'version' && Object.hasOwn(suffixStore, k)) suffixStore[k] = v;
      }
      return route.fulfill({ json: suffixStore });
    }
    return route.fallback();
  });

  await context.route(origin + '/api/local/tools/mailbox-pool', async route => {
    const req = route.request();
    if (req.method() === 'GET') {
      return route.fulfill({
        json: { version: 3, inventoryVersion: 1, defaultValidDays: 30, items: [{ id: 'POOL-CLAUDE-1', email: 'claude-pool@gmail.com', active: true, expiresAt: '2026-12-20T00:00:00.000Z' }] }
      });
    }
    if (req.method() === 'PUT') {
      const body = req.postDataJSON();
      resetCalls.push({ kind: 'pool', body });
      return route.fulfill({
        json: {
          version: 4,
          inventoryVersion: 1,
          defaultValidDays: 30,
          items: [{ id: 'POOL-CLAUDE-1', email: 'claude-pool@gmail.com', active: true, expiresAt: '2027-01-09T00:00:00.000Z' }],
          results: [{ id: 'POOL-CLAUDE-1', email: 'claude-pool@gmail.com', status: 'success' }],
          issuedCode: 'MBX-NEW-30D-CLAUDE'
        }
      });
    }
    return route.fallback();
  });

  await context.route(origin + '/api/local/apple-relay/code-delivery-reset', async route => {
    const body = route.request().postDataJSON();
    resetCalls.push({ kind: 'relay', body });
    return route.fulfill({
      json: {
        results: [{ id: 'MAIL-R-1', email: 'gpt-relay@icloud.com', status: 'success' }],
        issued: { queryCode: 'BUY-NEW-30D-GPT', codeExpiresAt: '2027-01-09T00:00:00.000Z', email: 'gpt-relay@icloud.com' }
      }
    });
  });

  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async text => { window.__copied.push(text); } }
    });
  });

  // 1. Configure account copy suffixes on GPT page and test GPT copy (missing 2FA -> 无, 30d relay reset)
  await page.goto(origin + '/#/accounts/gpt');
  const suffixBtn = page.getByRole('button', { name: '复制后缀设置', exact: true });
  if (await suffixBtn.isVisible().catch(() => false)) {
    await suffixBtn.click();
  } else {
    await page.locator('[data-action="inventory-toolbar-more"]').click();
    await page.getByRole('menuitem', { name: '复制后缀设置', exact: true }).click();
  }
  await page.locator('#mailbox-delivery-gptAccount').fill('GPT专属后缀');
  await page.locator('#mailbox-delivery-claudeAccount').fill('Claude专属后缀');
  await page.locator('#mailbox-delivery-appleBalance').fill('苹果ID后缀');
  await page.locator('#mailbox-delivery-geminiAccount').fill('Gemini后缀');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.locator('#drawer').waitFor({ state: 'hidden' });

  await page.locator('[data-action="inventory-account-copy"][data-id="GPT-1"]').click();
  await page.waitForFunction(() => window.__copied.length === 1);
  assert.equal((await page.evaluate(() => window.__copied.at(-1))), 'gpt-relay@icloud.com----gpt-pass-1----无----BUY-NEW-30D-GPT\nGPT专属后缀');
  assert.equal(resetCalls.at(-1).kind, 'relay');
  assert.equal(resetCalls.at(-1).body.email, 'gpt-relay@icloud.com');

  // 2. Test extraction batch detail copy
  await page.goto(origin + '/#/workspace/extractions/BATCH-1');
  await page.locator('[data-action="inventory-item-copy"][data-id="CLAIM-1"]').click();
  await page.waitForFunction(() => window.__copied.length === 2);
  assert.equal((await page.evaluate(() => window.__copied.at(-1))), 'gpt-relay@icloud.com----gpt-pass-1----无----BUY-NEW-30D-GPT\nGPT专属后缀');

  // 3. Test Claude copy (format: 账号----查询码 + 30d pool reset + suffix) & no password column
  await page.goto(origin + '/#/accounts/claude');
  assert.equal(await page.getByRole('columnheader', { name: '账号密码', exact: true }).count(), 0);
  await page.locator('[data-action="inventory-account-copy"][data-id="CLAUDE-1"]').click();
  await page.waitForFunction(() => window.__copied.length === 3);
  assert.equal((await page.evaluate(() => window.__copied.at(-1))), 'claude-pool@gmail.com----MBX-NEW-30D-CLAUDE\nClaude专属后缀');
  assert.equal(resetCalls.at(-1).kind, 'pool');
  assert.equal(resetCalls.at(-1).body.validDays, 30);

  // 4. Test Apple ID Balance copy (format: 账号 密码 电话 密保1 密保2 密保3 + 无 + suffix)
  await page.goto(origin + '/#/accounts/apple-balances');
  await page.locator('[data-action="inventory-account-copy"][data-id="APPLE-1"]').click();
  await page.waitForFunction(() => window.__copied.length === 4);
  assert.equal((await page.evaluate(() => window.__copied.at(-1))), 'apple-bal@icloud.com apple-pass-1 无 答案1 无 答案3\n苹果ID后缀');

  // 5. Test Google Mailbox -> Register Gemini -> Gemini columns & copy
  await page.goto(origin + '/#/mailboxes/google');
  await page.locator('[data-action="inventory-register-gemini"][data-id="MAIL-G-1"]').click();
  await page.getByRole('button', { name: '确认注册', exact: true }).click();
  await page.getByText('已将 christophercampbellkatb6@gmail.com 注册到 Gemini 账号').waitFor();

  await page.goto(origin + '/#/accounts/gemini');
  await page.getByRole('columnheader', { name: '2FA 密钥', exact: true }).waitFor();
  await page.getByRole('columnheader', { name: '辅助邮箱', exact: true }).waitFor();
  await page.getByText('malakaireedmuvm@hotmail.com', { exact: true }).waitFor();
  await page.locator('[data-action="inventory-account-copy"]').first().click();
  await page.waitForFunction(() => window.__copied.length === 5);
  assert.equal(
    await page.evaluate(() => window.__copied.at(-1)),
    'christophercampbellkatb6@gmail.com----1rLoNKbhBhT----malakaireedmuvm@hotmail.com----FUUX3K2Z7H7MJJZOTH244MGUJWEF6O4D\nGemini后缀'
  );
});
