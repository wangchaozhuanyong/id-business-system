import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeManualProxyUrl, parseLocalManualSessionJson } from '../server/manual-local-browser.mjs';

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const sampleJwt = (email = 'demo@example.test', accountId = 'acc-123') => [
  encode({ alg: 'RS256', typ: 'JWT' }),
  encode({
    exp: Math.floor(Date.now() / 1000) + 3600,
    'https://api.openai.com/profile': { email },
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_user_id: 'user-1', chatgpt_plan_type: 'free' }
  }),
  'sig'
].join('.');

test('parseLocalManualSessionJson prefers accessToken zero-logout mode and builds token-only snapshot', () => {
  const token = sampleJwt('manual-user@example.test', 'acc-999');
  const parsed = parseLocalManualSessionJson(JSON.stringify({
    accessToken: token,
    sessionToken: 'secret-session-cookie-should-not-enter-snapshot',
    user: { email: 'Manual-User@Example.Test', id: 'user-1' },
    account: { id: 'acc-999', planType: 'free' },
    statsigContext: { deviceId: 'dev-1' }
  }));
  assert.equal(parsed.email, 'manual-user@example.test');
  assert.equal(parsed.authMode, 'access_token_only');
  assert.equal(parsed.accountId, 'acc-999');
  assert.equal(parsed.deviceId, 'dev-1');
  assert.equal(parsed.snapshot.accessToken, token);
  assert.equal(parsed.snapshot.sessionToken, undefined);
  assert.equal(JSON.stringify(parsed.snapshot).includes('secret-session-cookie'), false);
});

test('parseLocalManualSessionJson supports sessionToken-only fallback and rejects empty/invalid payloads', () => {
  const cookieOnly = parseLocalManualSessionJson(JSON.stringify({
    user: { email: 'cookie-only@example.test' },
    sessionToken: 'synthetic-session-token'
  }));
  assert.equal(cookieOnly.authMode, 'session_cookie');
  assert.equal(cookieOnly.email, 'cookie-only@example.test');

  assert.throws(() => parseLocalManualSessionJson('{bad'), /JSON 格式无效/);
  assert.throws(() => parseLocalManualSessionJson(JSON.stringify({ user: { email: 'a@b.test' } })), /缺少有效/);
  assert.throws(() => parseLocalManualSessionJson(JSON.stringify({ accessToken: 'x.y.z' })), /缺少有效邮箱/);
});

test('normalizeManualProxyUrl accepts SOCKS5, HTTP and colon-delimited credentials', () => {
  assert.equal(
    normalizeManualProxyUrl('socks5://user-1:pass-1@gate.example.test:8082'),
    'socks5h://user-1:pass-1@gate.example.test:8082'
  );
  assert.equal(
    normalizeManualProxyUrl('http://user-1:pass-1@gate.example.test:8080'),
    'http://user-1:pass-1@gate.example.test:8080'
  );
  assert.equal(
    normalizeManualProxyUrl('gate.example.test:8080:user1:pass1'),
    'http://user1:pass1@gate.example.test:8080'
  );
  assert.equal(normalizeManualProxyUrl('not-a-proxy'), '');
});
