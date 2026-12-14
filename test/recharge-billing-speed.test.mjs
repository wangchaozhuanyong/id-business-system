import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// 账单地址提速补丁：只允许改填写顺序与等待上限，不允许动校验/确认逻辑。
const PATCH = new URL('../modules/recharge/codexdaichong/billing-speed/upstream-billing-speed.patch', import.meta.url);
const MANIFEST = new URL('../modules/recharge/codexdaichong/billing-speed/manifest.json', import.meta.url);
const text = readFileSync(PATCH, 'utf8');
const added = text.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
const removed = text.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---'));

test('邮编块被移到城市之后', () => {
  const iCity = text.indexOf('filled.city =');
  const iPostalAdded = text.indexOf('+    filled.postal =');
  assert.ok(iCity >= 0 && iPostalAdded > iCity, `顺序不对: city=${iCity} postal=${iPostalAdded}`);
  assert.ok(!removed.join('\n').includes('filled.city'), '不应改动城市这一行');
  assert.ok(!added.join('\n').includes('filled.city'), '城市仍是上下文行，不应被重写');
});

test('不动校验、确认与提交', () => {
  const joined = removed.join('\n');
  for (const token of ['authorizeSubmit', 'ensureCheckoutTaxFreeAmount',
    'isOpenAiBillingFormComplete', 'readBillingFieldStatus', 'selectBillingRegions']) {
    assert.ok(!joined.includes(token), `不应删除 ${token}`);
  }
});

test('只收紧等待上限', () => {
  const pairs = [
    ['maxWaitMs = 18000', 'maxWaitMs = 8000'],
    ['maxWaitMs: 15000', 'maxWaitMs: 8000'],
    ['CHECKOUT_READY_WAIT_MS || 45000', 'CHECKOUT_READY_WAIT_MS || 20000'],
    ['timeout: 10000', 'timeout: 3000'],
    ['directWait = 2500', 'directWait = 1500'],
    ['BILLING_REGION_WAIT_MS = 6000', 'BILLING_REGION_WAIT_MS = 3000'],
    ['timeoutMs = 15000', 'timeoutMs = 5000'],
  ];
  for (const [oldVal, newVal] of pairs) {
    assert.ok(removed.some((l) => l.includes(oldVal)), `旧值未出现: ${oldVal}`);
    assert.ok(added.some((l) => l.includes(newVal)), `新值未出现: ${newVal}`);
  }
});

test('清单与补丁一致', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const files = [...text.matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(files, Object.keys(manifest.files).sort());
  assert.deepEqual(files, ['stripe-payment.js']);
});
