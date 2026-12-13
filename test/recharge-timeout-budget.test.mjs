import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// 项目锁定的 playwright-core 是 1.59.1，page.evaluate 只接受两个参数。
// 传第三个 { timeout } 会抛 Too many arguments，而调用处的 catch 会把异常吞掉，
// 结果是页面内建单请求永远发不出去、每单都退回 APIRequestContext。
// 这条测试守住补丁不要再引入第三个参数。
const PATCH = new URL('../modules/recharge/codexdaichong/timeout-budget/upstream-timeout-budget.patch', import.meta.url);
const MANIFEST = new URL('../modules/recharge/codexdaichong/timeout-budget/manifest.json', import.meta.url);

test('超时补丁不给 page.evaluate 传第三个参数', () => {
  const patch = readFileSync(PATCH, 'utf8');
  const added = patch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));

  for (const line of added) {
    assert.ok(
      !/page\.evaluate/.test(line),
      `补丁不应改动 page.evaluate：${line.trim()}`,
    );
    assert.ok(
      !/\},\s*\{[^}]*timeout/.test(line),
      `补丁不应给 evaluate 追加 options 对象：${line.trim()}`,
    );
  }
});

test('超时补丁只放宽会话复核预算', () => {
  const patch = readFileSync(PATCH, 'utf8');
  const added = patch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
  const removed = patch.split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---'));

  assert.equal(removed.length, 1, '应只移除一行');
  assert.equal(added.length, 1, '应只新增一行');
  assert.match(removed[0], /const SESSION_TIMEOUT_MS = 15000;/);
  assert.match(added[0], /const SESSION_TIMEOUT_MS = 45000;/);
  assert.doesNotMatch(patch, /chatgpt\.js/, '不应再触碰 chatgpt.js');
});

test('清单与补丁改动文件一致', () => {
  const patch = readFileSync(PATCH, 'utf8');
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map((match) => match[1]).sort();
  assert.deepEqual(files, Object.keys(manifest.files).sort());
  assert.deepEqual(files, ['checkout-api-session.js']);
});
