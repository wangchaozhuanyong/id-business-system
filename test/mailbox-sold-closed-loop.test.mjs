import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inventoryCanExtract, inventoryHealthTime, inventoryListTime, inventoryMatches, mailHealth
} from '../modules/inventory/list.mjs';
import { businessListQuery, readInventoryPage } from '../server/business-lists.mjs';
import { checkInventoryHistory } from '../server/inventory-history.mjs';
import { captureInventoryHealthRecovery, prepareInventoryHealthRecovery } from '../server/inventory-health-recovery.mjs';
import { checkInventoryEntryFields } from '../server/inventory-entry-fields.mjs';
import { preparePersonalInventory } from '../server/personal-subscriptions.mjs';
import { availableRegistrationMailbox, planMailboxRotations } from '../server/tools/mailbox-pool.mjs';

const actor = { id: 'admin-1', name: '管理员', role: 'admin' };

test('已出售邮箱在列表规则、计数与筛选中归入已出售表格且不可提取', () => {
  const soldGoogle = {
    id: 'mail-sold-1',
    type: 'google',
    email: 'sold@gmail.com',
    status: '正常',
    health: 'sold',
    healthChangedAt: '2026-12-07 15:00',
    inventoryState: 'available',
    createdAt: '2026-12-01 10:00',
    inventoryHistory: [{ id: 'h-1', action: '健康状态变化', detail: 'sold', time: '2026-12-07 15:00' }]
  };
  const normalGoogle = {
    id: 'mail-ok-1',
    type: 'google',
    email: 'ok@gmail.com',
    status: '正常',
    health: 'normal',
    inventoryState: 'available',
    createdAt: '2026-12-02 10:00'
  };

  const usedSoldGoogle = {
    ...soldGoogle,
    id: 'mail-sold-used-1',
    email: 'usedsold@gmail.com',
    inventoryState: 'used'
  };
  const deadUsedGoogle = {
    ...soldGoogle,
    id: 'mail-dead-used-1',
    email: 'deadused@gmail.com',
    health: 'dead',
    inventoryState: 'used'
  };
  const normalUsedGoogle = {
    ...normalGoogle,
    id: 'mail-used-ok-1',
    email: 'usedok@gmail.com',
    inventoryState: 'used'
  };

  assert.equal(mailHealth(soldGoogle), '已出售');
  assert.equal(inventoryHealthTime(soldGoogle), '2026-12-07 15:00');
  assert.equal(inventoryListTime(soldGoogle, 'sold')[0], '2026-12-07 15:00');
  assert.equal(inventoryCanExtract(soldGoogle, { at: Date.now() }), false);
  assert.equal(inventoryCanExtract(normalGoogle, { at: Date.now() }), true);

  // 已出售和死号从「全部」「已使用」移出，只在各自页签显示
  assert.equal(inventoryMatches(soldGoogle, { tab: 'sold' }, { mail: true }), true);
  assert.equal(inventoryMatches(soldGoogle, { tab: 'all' }, { mail: true }), false);
  assert.equal(inventoryMatches(usedSoldGoogle, { tab: 'used' }, { mail: true }), false);
  assert.equal(inventoryMatches(deadUsedGoogle, { tab: 'used' }, { mail: true }), false);
  assert.equal(inventoryMatches(deadUsedGoogle, { tab: 'all' }, { mail: true }), false);
  assert.equal(inventoryMatches(deadUsedGoogle, { tab: 'dead' }, { mail: true }), true);
  assert.equal(inventoryMatches(normalUsedGoogle, { tab: 'used' }, { mail: true }), true);
  assert.equal(inventoryMatches(soldGoogle, { tab: 'available' }, { mail: true }), false);
  assert.equal(inventoryMatches(soldGoogle, { tab: 'sold', status: '已出售' }, { mail: true }), true);

  assert.ok(businessListQuery('inventory/page', { type: 'google', page: 1, pageSize: 20, tab: 'sold' }));

  const page = readInventoryPage(
    { type: 'google', tab: 'sold', page: 1, pageSize: 20 },
    { version: 1, data: { mailboxes: [soldGoogle, usedSoldGoogle, deadUsedGoogle, normalGoogle, normalUsedGoogle], accounts: [], batches: [], registrationRecords: [] } },
    { orders: [] }
  );
  assert.equal(page.counts.sold, 2);
  assert.equal(page.counts.dead, 1);
  assert.equal(page.counts.used, 1);
  assert.equal(page.counts.available, 1);
  assert.equal(page.stockTotal, 2);
  assert.equal(page.available, 1);
  assert.equal(page.rows.length, 2);
});

test('已出售邮箱不可再被提取、不可用已提取/已使用邮箱出售，且支持状态撤回', () => {
  const soldMailbox = {
    id: 'mail-1',
    type: 'google',
    email: 'sold@gmail.com',
    status: '正常',
    health: 'sold',
    inventoryState: 'available',
    version: 2,
    inventoryHistory: [{ id: 'ev-1', action: '健康状态变化', detail: 'sold', time: '2026-12-07 15:00' }]
  };

  const extractError = checkInventoryHistory(
    { mailboxes: [soldMailbox], accounts: [], batches: [] },
    { mailboxes: [{ ...soldMailbox, inventoryState: 'claimed', used: true, claimId: 'c-1' }], accounts: [], batches: [] }
  );
  assert.match(extractError, /不可提取/);

  const claimedMailbox = { ...soldMailbox, health: 'normal', inventoryState: 'claimed', used: true, claimId: 'c-1', version: 1, inventoryHistory: [] };
  const sellClaimedError = checkInventoryHistory(
    { mailboxes: [claimedMailbox], accounts: [], batches: [] },
    { mailboxes: [{ ...claimedMailbox, health: 'sold' }], accounts: [], batches: [] }
  );
  assert.match(sellClaimedError, /不可出售/);

  const usedMailbox = { ...soldMailbox, health: 'normal', inventoryState: 'used', used: true, version: 1, inventoryHistory: [] };
  const linkedAccount = { id: 'acc-pack-1', type: 'claude', email: 'sold@gmail.com', sourceMailboxId: 'mail-1', health: 'normal', inventoryState: 'used', used: true, version: 1, inventoryHistory: [] };
  const sellUsedError = checkInventoryHistory(
    { mailboxes: [usedMailbox], accounts: [linkedAccount], batches: [] },
    {
      mailboxes: [{ ...usedMailbox, health: 'sold' }],
      accounts: [{ ...linkedAccount, health: 'sold', soldWithMailboxId: 'mail-1' }],
      batches: []
    }
  );
  assert.equal(sellUsedError, undefined);

  // 死号不可出售；单独出售账号不可行；已出售可恢复回正常库存
  const deadMailbox = { ...soldMailbox, health: 'dead', version: 1, inventoryHistory: [] };
  assert.match(checkInventoryHistory(
    { mailboxes: [deadMailbox], accounts: [], batches: [] },
    { mailboxes: [{ ...deadMailbox, health: 'sold' }], accounts: [], batches: [] }
  ), /死号/);
  assert.match(checkInventoryHistory(
    { mailboxes: [], accounts: [linkedAccount], batches: [] },
    { mailboxes: [], accounts: [{ ...linkedAccount, health: 'sold' }], batches: [] }
  ), /关联邮箱/);
  assert.equal(checkInventoryHistory(
    { mailboxes: [soldMailbox], accounts: [{ ...linkedAccount, health: 'sold', soldWithMailboxId: 'mail-1' }], batches: [] },
    { mailboxes: [{ ...soldMailbox, health: 'normal' }], accounts: [{ ...linkedAccount, health: 'normal' }], batches: [] }
  ), undefined);

  const beforeDoc = { mailboxes: [{ ...soldMailbox, health: 'normal', version: 1, inventoryHistory: [] }], accounts: [] };
  const afterDoc = { mailboxes: [soldMailbox], accounts: [] };
  const change = captureInventoryHealthRecovery(beforeDoc, afterDoc, (row) => `fp-${row.id}-${row.version}`);
  assert.equal(change?.before, 'normal');
  assert.equal(change?.after, 'sold');
  const recovered = prepareInventoryHealthRecovery(afterDoc, change, (row) => `fp-${row.id}-${row.version}`, { orders: [] }, [], {});
  assert.equal(recovered.next.health, 'normal');
});

test('已出售邮箱不可用于注册、新建订阅账号、辅助邮箱关联或查询码重置', () => {
  const soldMailbox = {
    id: 'mail-sold-2',
    type: 'google',
    email: 'sold2@gmail.com',
    status: '正常',
    health: 'sold',
    inventoryState: 'available',
    createdById: 'reg-1',
    version: 2
  };
  const baseDoc = { mailboxes: [soldMailbox], accounts: [], registrationRecords: [] };

  // 1. 新建库存订阅账号（如 GPT/Claude/Gemini/Grok）使用已出售邮箱时应被阻止
  const createGptError = checkInventoryEntryFields(
    baseDoc,
    {
      ...baseDoc,
      accounts: [{
        id: 'acc-1', type: 'gpt', email: 'sold2@gmail.com', source: '自己注册',
        acquisitionMethod: 'self_registered', status: '正常', inventoryState: 'available'
      }]
    },
    'inventory_create'
  );
  assert.match(createGptError, /已出售/);

  // 客户自有账号不受限制
  const customerOwnedError = checkInventoryEntryFields(
    baseDoc,
    {
      ...baseDoc,
      accounts: [{
        id: 'acc-2', type: 'gpt', email: 'sold2@gmail.com', source: '客户提供',
        accountSource: '客户自有', status: '正常', inventoryState: 'available'
      }]
    },
    'inventory_create'
  );
  assert.equal(customerOwnedError, undefined);

  // 2. 微软邮箱不可将已出售邮箱关联为系统内辅助邮箱
  const msError = checkInventoryEntryFields(
    baseDoc,
    {
      mailboxes: [
        soldMailbox,
        {
          id: 'ms-1', type: 'microsoft', email: 'ms1@outlook.com', password: 'secret',
          auxiliary: 'sold2@gmail.com', source: '自己注册', status: '正常',
          microsoftSecurity: {
            loginMode: 'password', recoveryAccess: 'inventory', twoStep: 'unknown',
            verificationMethods: ['email'], recoveryMailboxId: 'mail-sold-2'
          }
        }
      ],
      accounts: []
    },
    'inventory_create'
  );
  assert.match(msError, /辅助邮箱/);

  // 3. 个人订阅账号来源关联阻止已出售邮箱
  const personalError = preparePersonalInventory(
    baseDoc,
    {
      ...baseDoc,
      accounts: [{
        id: 'gem-1', type: 'gemini', email: 'sold2@gmail.com', loginMethod: 'google',
        source: '自己注册', status: '正常', inventoryState: 'available', sourceMailboxId: 'mail-sold-2'
      }]
    },
    'inventory_create',
    actor
  );
  assert.match(personalError, /来源邮箱/);

  // 4. 邮箱查询码池与注册源阻止已出售邮箱
  assert.equal(availableRegistrationMailbox(soldMailbox), false);
  const rotation = planMailboxRotations(
    {
      version: 1,
      data: {
        defaultValidDays: 7,
        items: [{
          id: 'pool-1', provider: 'google', email: 'sold2@gmail.com', appPassword: 'app-pass',
          active: true, authFailed: false, queryCode: 'MBX-old', expiresAt: '2026-12-30T00:00:00.000Z'
        }]
      }
    },
    { version: 1, data: { mailboxes: [soldMailbox] } },
    { scope: 'google', mode: 'single', ids: ['mail-sold-2'], version: 1, inventoryVersion: 1 }
  );
  assert.equal(rotation.results[0].status, 'skipped');
  assert.equal(rotation.results[0].reason, '邮箱已出售');
});
