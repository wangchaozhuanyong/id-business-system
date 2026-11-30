import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { persistRefreshedSession, sessionTokenFromCookies } =
  require('../modules/recharge/codexdaichong/session-writeback.cjs');

test('session-token chunks are reassembled in NextAuth order', () => {
  assert.equal(sessionTokenFromCookies([
    { name: '__Secure-next-auth.session-token.1', value: 'B' },
    { name: '__Secure-next-auth.session-token.0', value: 'A' },
    { name: '__Secure-next-auth.session-token.2', value: 'C' }
  ]), 'ABC');
  assert.equal(sessionTokenFromCookies([
    { name: '__Secure-next-auth.session-token', value: 'plain' },
    { name: '__Secure-next-auth.session-token.0', value: 'ignored' }
  ]), 'plain', 'a single token wins over stale chunks');
  assert.equal(sessionTokenFromCookies([]), '');
  assert.equal(sessionTokenFromCookies(null), '');
});

test('refreshed cookies are written back for the current job only', async () => {
  const writes = [];
  const store = { updateTaskLog: async (jobKey, patch) => { writes.push([jobKey, patch]); } };
  const context = {
    storageState: async () => ({
      cookies: [
        { name: '__Secure-next-auth.session-token', value: 'new-token', domain: 'chatgpt.com' },
        { name: '__Host-next-auth.csrf-token', value: 'csrf', domain: 'chatgpt.com' },
        { name: 'unrelated', value: 'x', domain: 'example.com' }
      ]
    })
  };
  const merged = await persistRefreshedSession(store, 'job-1', context,
    { accessToken: 'old', user: { email: 'a@b.test' } });
  assert.equal(merged.sessionToken, 'new-token');
  assert.equal(merged.cookies.length, 2);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 'job-1');
  assert.equal(JSON.parse(writes[0][1].sessionPayload).sessionToken, 'new-token');
  assert.equal(JSON.parse(writes[0][1].sessionPayload).accessToken, 'old');
});

test('missing job key, store or cookies leaves the task untouched', async () => {
  let calls = 0;
  const store = { updateTaskLog: async () => { calls++; } };
  const empty = { storageState: async () => ({ cookies: [] }) };
  assert.equal(await persistRefreshedSession(store, '', empty, {}), null);
  assert.equal(await persistRefreshedSession(store, 'job', { storageState: async () => { throw new Error('closed'); } }, {}), null);
  assert.equal(await persistRefreshedSession(null, 'job', empty, {}), null);
  assert.equal(await persistRefreshedSession(store, 'job', empty, { accessToken: 'a' }), null);
  assert.equal(calls, 0);
});
