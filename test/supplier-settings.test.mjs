import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalBusinessStore } from '../server/local-business.mjs';

const baseSettings = () => ({ mailboxTypes: [], costSettings: { currency: 'CNY' } });

test('供应商设置通过 settings 文档保存、记录审计并在其他设置写入时保留', () => {
  const store = createLocalBusinessStore(':memory:');
  try {
    const suppliers = [{ id: 'SUP-1', name: '供应商34343', active: true }];
    store.saveBatch([{
      domain: 'settings',
      version: 0,
      data: { ...baseSettings(), suppliers },
      action: 'suppliers_save'
    }]);
    assert.deepEqual(store.load('settings').data.suppliers, suppliers);
    assert.equal(store.audit()[0].action, 'suppliers_save');
    assert.match(store.audit()[0].summary, /保存供应商设置/);

    // Other settings saves without suppliers must retain existing suppliers.
    store.saveBatch([{
      domain: 'settings',
      version: 1,
      data: { ...baseSettings(), costSettings: { currency: 'USD' } },
      action: 'fee_rules_save'
    }]);
    assert.deepEqual(store.load('settings').data.suppliers, suppliers);

    // Invalid suppliers payload is rejected with 400.
    assert.throws(
      () => store.saveBatch([{
        domain: 'settings',
        version: 2,
        data: { ...baseSettings(), suppliers: [{ id: 'SUP-1', name: ' 空白 ', active: true }] },
        action: 'suppliers_save'
      }]),
      (error) => error.status === 400 && error.message.includes('供应商设置')
    );
  } finally {
    store.close();
  }
});
