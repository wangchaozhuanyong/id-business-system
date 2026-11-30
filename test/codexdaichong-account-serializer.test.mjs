import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAccountSerializer } = require('../modules/recharge/codexdaichong/account-serializer.cjs');

test('one account key accepts exactly one owner at a time', () => {
  const serializer = createAccountSerializer();
  assert.equal(serializer.isBusy('email:a@b.test'), false);
  assert.equal(serializer.acquire('email:a@b.test', 'pending:1'), true);
  assert.equal(serializer.acquire('email:a@b.test', 'pending:2'), false);
  assert.equal(serializer.isBusy('email:a@b.test'), true);
  assert.equal(serializer.owner('email:a@b.test'), 'pending:1');
  assert.equal(serializer.acquire('email:other@b.test', 'pending:3'), true);
  assert.equal(serializer.size(), 2);
});

test('adopt only succeeds for the current placeholder and keeps the lock', () => {
  const serializer = createAccountSerializer();
  assert.equal(serializer.acquire('account:acct-1', 'pending:1'), true);
  assert.equal(serializer.adopt('account:acct-1', 'pending:2', 'job-x'), false);
  assert.equal(serializer.adopt('account:acct-1', 'pending:1', 'job-1'), true);
  assert.equal(serializer.owner('account:acct-1'), 'job-1');
  assert.equal(serializer.release('account:acct-1', 'pending:1'), false, 'stale placeholder cannot free the job');
  assert.equal(serializer.release('account:acct-1', 'job-1'), true);
  assert.equal(serializer.isBusy('account:acct-1'), false);
});

test('empty keys never occupy and release is idempotent', () => {
  const serializer = createAccountSerializer();
  assert.equal(serializer.acquire('', 'pending:1'), false);
  assert.equal(serializer.acquire('email:a@b.test', ''), false);
  assert.equal(serializer.acquire('email:a@b.test', 'pending:1'), true);
  assert.equal(serializer.release('email:a@b.test', 'job-9'), false);
  assert.equal(serializer.release('email:a@b.test', 'pending:1'), true);
  assert.equal(serializer.release('email:a@b.test', 'pending:1'), false);
  assert.equal(serializer.size(), 0);
});
