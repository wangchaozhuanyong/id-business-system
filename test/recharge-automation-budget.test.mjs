import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const budgetPatch = read('../modules/recharge/codexdaichong/automation-budget/upstream-automation-budget.patch');
const budgetManifest = JSON.parse(read('../modules/recharge/codexdaichong/automation-budget/manifest.json'));
const firstPassManifest = JSON.parse(read('../modules/recharge/codexdaichong/checkout-first-pass/manifest.json'));

test('automation-budget 覆盖五个文件并声明了总预算', () => {
  const files = Object.keys(budgetManifest.files).sort();
  assert.deepEqual(files, ['chatgpt.js', 'index.js', 'payment-retry.js', 'plan-registry.js', 'pricing-checkout.js', 'session-auth.js', 'stripe-payment.js']);
  assert.ok(budgetPatch.includes('remainingAutomationBudget'));
  assert.ok(budgetPatch.includes('automationTimeout'));
  assert.ok(budgetPatch.includes('__AUTOMATION_DEADLINE__'));
});

test('预算与卡片截止取最小、审批等待有心跳', () => {
  assert.ok(budgetPatch.includes('approvalCard.deadline'));
  assert.ok(budgetPatch.includes('[Keepalive] 等待人工确认'));
});

test('卡号完整性校验与 Link 必填邮箱', () => {
  assert.ok(budgetPatch.includes('verifyCardNumberInput'));
  assert.ok(budgetPatch.includes('卡号填写不完整'));
  assert.ok(budgetPatch.includes('fillLinkEmailField'));
  assert.ok(budgetPatch.includes('Link 邮箱已填写'));
  assert.ok(budgetPatch.includes('optional'));
});

test('manifest 与 patch 摘要一致，且原基准衔接 checkout-first-pass', () => {
  assert.equal(createHash('sha256').update(budgetPatch).digest('hex'), budgetManifest.patchSha256);
  assert.equal(budgetManifest.files['stripe-payment.js'].original, firstPassManifest.files['stripe-payment.js'].approved);
  assert.equal(budgetManifest.files['chatgpt.js'].original, firstPassManifest.files['chatgpt.js'].approved);
});
