import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advise, formatReport, summarise, syntheticSamples, thresholds } from './ip-canary.mjs';
import { gradeOf, judgeExit } from './native-routing.mjs';

const exit = (over = {}) => ({ ip: '8.8.8.8', countryCode: 'PH', endpoint: 'chatgpt', http: 'http/2', ...over });

test('a line graded A must have answered the ChatGPT edge itself', () => {
  assert.equal(gradeOf(exit()), 'A');
  assert.equal(gradeOf(exit({ endpoint: 'cloudflare' })), 'B');
  assert.equal(gradeOf(exit({ http: '' })), 'B');
  assert.equal(gradeOf(null), 'C');
});

test('the shared standard rejects an unverified exit before it reaches grading', () => {
  assert.deepEqual(judgeExit({ result: exit(), country: 'PH' }).fails, []);
  assert.deepEqual(judgeExit({ result: null, country: 'PH' }).fails, ['unreachable']);
  assert.deepEqual(judgeExit({ result: exit({ ip: '10.0.0.1' }), country: 'PH' }).fails, ['not_public']);
  assert.deepEqual(judgeExit({ result: exit({ countryCode: 'JP' }), country: 'PH' }).fails, ['country_mismatch']);
  assert.deepEqual(judgeExit({ result: exit({ countryCode: 'XX' }), country: 'PH' }).fails, ['ambiguous_country']);
  assert.deepEqual(judgeExit({ result: exit(), country: 'PH', sticky: false }).fails, ['sticky_failed']);
  assert.equal(judgeExit({ result: exit(), country: 'PH', sticky: false }).grade, 'C');
  assert.equal(judgeExit({ result: exit(), country: 'PH', sticky: true }).grade, 'A');
  assert.equal(judgeExit({ result: exit({ endpoint: 'cloudflare' }), country: 'PH' }).grade, 'B');
});

test('the summary counts every rejection reason and both window sizes', () => {
  const samples = [
    { grade: 'A', fails: [], endpoint: 'chatgpt', sticky: true, ms: 100 },
    { grade: 'A', fails: [], endpoint: 'chatgpt', sticky: true, ms: 200 },
    { grade: 'B', fails: [], endpoint: 'cloudflare', sticky: true, ms: 300 },
    { grade: 'C', fails: ['unreachable'], endpoint: null, sticky: null, ms: 400 },
    { grade: 'C', fails: ['sticky_failed'], endpoint: 'chatgpt', sticky: false, ms: 500 },
    { grade: 'C', fails: ['country_mismatch'], endpoint: null, sticky: null, ms: 600 },
    { grade: 'C', fails: ['country_mismatch'], endpoint: null, sticky: null, ms: 700 },
    { grade: 'C', fails: ['country_mismatch'], endpoint: null, sticky: null, ms: 800 },
    { grade: 'C', fails: ['country_mismatch'], endpoint: null, sticky: null, ms: 900 },
    { grade: 'C', fails: ['country_mismatch'], endpoint: null, sticky: null, ms: 1000 }
  ];
  const summary = summarise(samples, { country: 'PH', elapsedMs: 1000 });
  assert.equal(summary.total, 10);
  assert.equal(summary.passed, 3);
  assert.equal(summary.hardFailRate, 0.7);
  assert.equal(summary.stickyChecked, 4);
  assert.equal(summary.stickyFailRate, 0.25);
  assert.equal(summary.chatgptPassRate, 0.2);
  assert.equal(summary.aGradeShare, 0.2);
  assert.deepEqual(summary.gradeCounts, { A: 2, B: 1, C: 7 });
  assert.deepEqual(summary.reasons, { unreachable: 1, sticky_failed: 1, country_mismatch: 5 });
  assert.equal(summary.coverage5, 0.5);
  assert.equal(summary.coverage8, 1);
  assert.equal(summary.p50, 500);
});

test('a healthy pool keeps the five-line window and a weak pool is told to widen it', () => {
  const healthy = summarise(Array.from({ length: 20 }, (_, i) => ({
    grade: 'A', fails: [], endpoint: 'chatgpt', sticky: true, ms: 400 + i })), { country: 'PH' });
  assert.match(advise(healthy).join('\n'), /保持 candidateWindow = 5/);

  const weak = summarise(Array.from({ length: 20 }, (_, i) => ({
    grade: i % 5 === 0 ? 'A' : 'C', fails: i % 5 === 0 ? [] : ['unreachable'],
    endpoint: i % 5 === 0 ? 'chatgpt' : null, sticky: i % 5 === 0, ms: 500 })), { country: 'PH' });
  assert.match(advise(weak).join('\n'), /硬淘汰率/);
  assert.match(advise(weak).join('\n'), /candidateWindow 调到 8/);
});

test('the report renders counts, thresholds and the closing advice', () => {
  const report = formatReport(summarise(syntheticSamples(20), { country: 'PH', elapsedMs: 0 }));
  assert.match(report, /^# 代理池金丝雀报告/);
  assert.match(report, /\| 样本 \| 20 \|/);
  assert.match(report, new RegExp('\\| 硬淘汰率 \\|.*\\| < ' + (thresholds.hardFailRate * 100).toFixed(1) + '%'));
  assert.match(report, /## 结论/);
});

test('the self test is deterministic and exercises every branch', () => {
  const first = syntheticSamples(50);
  const second = syntheticSamples(50);
  assert.deepEqual(first, second);
  const grades = new Set(first.map(sample => sample.grade));
  assert.deepEqual([...grades].sort(), ['A', 'B', 'C']);
  assert.ok(first.some(sample => sample.sticky === false));
  assert.ok(first.some(sample => sample.fails.includes('unreachable')));
  assert.ok(first.some(sample => sample.fails.includes('country_mismatch')));
});
