#!/usr/bin/env node
// Offline canary for the shared proxy pool.
//
// It never starts the site, the database or a payment. It only measures exits
// with the same standard the live selector uses, then prints the numbers an
// operator needs in order to decide whether the pool is still usable and
// whether the probe window should change.
//
//   node ip-canary.mjs --self-test
//   node ip-canary.mjs --country PH --from-db --engine /app          # 容器内，直读线上池
//   node ip-canary.mjs --country PH --proxies proxies.txt --engine /path/to/codexdaichong
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createExitProbe, judgeExit } from './native-routing.mjs';

const WINDOW = 5;
const MIN_QUALIFIED = 3;
const PROBE_TIMEOUT_MS = 3500;

export const thresholds = Object.freeze({
  hardFailRate: 0.35,      // above this the pool needs replacing, not tuning
  stickyFailRate: 0.10,    // above this the session is not held by the provider
  chatgptPassRate: 0.50,   // below this the pool is widely flagged
  aGradeShare: 0.40,       // below this raise the window to 8
  selectionP95Ms: 5000
});

function parseArgs(argv) {
  const out = new Map();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out.set(token.slice(2), next); i++; }
    else out.set(token.slice(2), 'true');
  }
  return out;
}

function percentile(values, ratio) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest-rank: the median of ten samples is the fifth, not the sixth.
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))];
}

/** How many sliding groups of `size` end up with enough usable lines. */
function windowCoverage(samples, size) {
  if (samples.length < size) return null;
  let groups = 0;
  let covered = 0;
  for (let offset = 0; offset + size <= samples.length; offset += size) {
    const slice = samples.slice(offset, offset + size);
    const qualified = slice.filter(sample => sample.grade !== 'C').length;
    groups++;
    if (qualified >= MIN_QUALIFIED) covered++;
  }
  return groups ? covered / groups : null;
}

export function summarise(samples, { country, elapsedMs }) {
  const total = samples.length;
  const failed = samples.filter(sample => sample.grade === 'C');
  const passed = samples.filter(sample => sample.grade !== 'C');
  const stickyChecked = samples.filter(sample => sample.sticky !== null);
  const stickyFailed = samples.filter(sample => sample.sticky === false);
  const endpointCounts = { chatgpt: 0, cloudflare: 0 };
  for (const sample of passed) endpointCounts[sample.endpoint] = (endpointCounts[sample.endpoint] ?? 0) + 1;

  const reasons = {};
  for (const sample of failed)
    for (const reason of sample.fails) reasons[reason] = (reasons[reason] ?? 0) + 1;

  const latencies = samples.map(sample => sample.ms).filter(Number.isFinite);
  const gradeCounts = { A: 0, B: 0, C: 0 };
  for (const sample of samples) gradeCounts[sample.grade]++;

  return {
    country: country || '',
    total,
    passed: passed.length,
    failed: failed.length,
    hardFailRate: total ? failed.length / total : 0,
    stickyChecked: stickyChecked.length,
    stickyFailed: stickyFailed.length,
    stickyFailRate: stickyChecked.length ? stickyFailed.length / stickyChecked.length : 0,
    chatgptPassRate: total ? (endpointCounts.chatgpt ?? 0) / total : 0,
    aGradeShare: total ? gradeCounts.A / total : 0,
    endpointCounts,
    gradeCounts,
    reasons,
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    coverage5: windowCoverage(samples, WINDOW),
    coverage8: windowCoverage(samples, 8),
    elapsedMs
  };
}

export function advise(summary) {
  const notes = [];
  if (!summary.total) return ['没有样本，无法判断。'];
  if (summary.hardFailRate > thresholds.hardFailRate)
    notes.push(`硬淘汰率 ${(summary.hardFailRate * 100).toFixed(1)}% 超过 ${thresholds.hardFailRate * 100}%：更换代理池或更换提取时段，调窗口救不回来。`);
  if (summary.stickyFailRate > thresholds.stickyFailRate)
    notes.push(`粘性失败率 ${(summary.stickyFailRate * 100).toFixed(1)}% 超过 ${thresholds.stickyFailRate * 100}%：网关没有粘住会话，联系供应商核对会话保持时长。`);
  if (summary.chatgptPassRate < thresholds.chatgptPassRate)
    notes.push(`ChatGPT 端点通过率 ${(summary.chatgptPassRate * 100).toFixed(1)}% 低于 ${thresholds.chatgptPassRate * 100}%：这个池整体已被标记，优先换池。`);
  if (summary.coverage5 !== null && summary.coverage5 < 0.75)
    notes.push(`5 条窗口下凑够 1 主 2 备的比例只有 ${(summary.coverage5 * 100).toFixed(1)}%：把 candidateWindow 调到 8。`);
  else if (summary.aGradeShare < thresholds.aGradeShare && summary.coverage5 !== null)
    notes.push(`A 级占比 ${(summary.aGradeShare * 100).toFixed(1)}% 偏低但 5 条窗口已够用：保持 5，先换时段再看。`);
  if (summary.p95 !== null && summary.p95 > thresholds.selectionP95Ms)
    notes.push(`探测 P95 ${summary.p95}ms 超过 ${thresholds.selectionP95Ms}ms：继续收紧 probeTimeoutMs。`);
  if (!notes.length) notes.push('各项在合格线内：保持 candidateWindow = 5，按周复测一次。');
  return notes;
}

export function formatReport(summary) {
  const pct = value => (value * 100).toFixed(1) + '%';
  const lines = [
    '# 代理池金丝雀报告',
    '',
    '| 指标 | 实测 | 合格线 |',
    '|---|---|---|',
    `| 样本 | ${summary.total} | — |`,
    `| 硬淘汰率 | ${pct(summary.hardFailRate)} | < ${pct(thresholds.hardFailRate)} |`,
    `| 粘性失败率 | ${pct(summary.stickyFailRate)}（${summary.stickyFailed}/${summary.stickyChecked}） | < ${pct(thresholds.stickyFailRate)} |`,
    `| ChatGPT 端点通过率 | ${pct(summary.chatgptPassRate)} | > ${pct(thresholds.chatgptPassRate)} |`,
    `| A 级占比 | ${pct(summary.aGradeShare)} | ≥ ${pct(thresholds.aGradeShare)} |`,
    `| 等级分布 | A ${summary.gradeCounts.A} / B ${summary.gradeCounts.B} / C ${summary.gradeCounts.C} | — |`,
    `| 端点分布 | chatgpt ${summary.endpointCounts.chatgpt ?? 0} / cloudflare ${summary.endpointCounts.cloudflare ?? 0} | — |`,
    `| 探测 P50 / P95 | ${summary.p50 ?? '-'}ms / ${summary.p95 ?? '-'}ms | P95 < ${thresholds.selectionP95Ms}ms |`,
    `| 5 条窗口达标组 | ${summary.coverage5 === null ? '-' : pct(summary.coverage5)} | ≥ 75% |`,
    `| 8 条窗口达标组 | ${summary.coverage8 === null ? '-' : pct(summary.coverage8)} | 参考 |`
  ];
  const reasons = Object.entries(summary.reasons);
  if (reasons.length) {
    lines.push('', '| 淘汰原因 | 次数 |', '|---|---|');
    for (const [reason, count] of reasons.sort((a, b) => b[1] - a[1]))
      lines.push(`| ${reason} | ${count} |`);
  }
  lines.push('', '## 结论', '');
  for (const note of advise(summary)) lines.push('- ' + note);
  return lines.join('\n');
}

// Deterministic synthetic samples so --self-test is reproducible and proves the
// report renders every branch without touching a real proxy.
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function syntheticSamples(count, { seed = 20261204, country = 'PH' } = {}) {
  const random = mulberry32(seed);
  const samples = [];
  for (let index = 0; index < count; index++) {
    const roll = random();
    const ms = 300 + Math.round(random() * 2400);
    let sample;
    if (roll < 0.55) {
      const sticky = random() > 0.08;
      sample = { id: index + 1, endpoint: 'chatgpt', sticky,
        result: { ip: '198.51.' + (index % 200) + '.' + (10 + (index % 90)), countryCode: country,
          endpoint: 'chatgpt', http: 'http/2' }, ms };
    } else if (roll < 0.70) {
      const sticky = random() > 0.06;
      sample = { id: index + 1, endpoint: 'cloudflare', sticky,
        result: { ip: '203.0.' + (index % 200) + '.' + (10 + (index % 90)), countryCode: country,
          endpoint: 'cloudflare', http: 'http/2' }, ms };
    } else if (roll < 0.90) {
      sample = { id: index + 1, endpoint: null, sticky: null,
        result: { ip: '1.1.1.' + (10 + (index % 90)), countryCode: 'JP', endpoint: 'cloudflare' }, ms };
    } else {
      sample = { id: index + 1, endpoint: null, sticky: null, result: null, ms };
    }
    const judged = judgeExit({ result: sample.result, country, sticky: sample.sticky !== false });
    samples.push({ id: sample.id, grade: judged.grade, fails: judged.fails,
      endpoint: sample.endpoint, sticky: sample.sticky, ms: sample.ms });
  }
  return samples;
}

// Read-only pool snapshot straight from the recharge database. It runs inside
// the container, so a proxy credential never leaves it: the report carries only
// pool ids, grades and exit countries.
async function proxiesFromDatabase({ engine, country, limit }) {
  const require = createRequire(join(engine, 'package.json'));
  const mysql = require('mysql2/promise');
  const missing = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'].filter(name => !process.env[name]);
  if (missing.length) throw new Error('缺少数据库连接变量：' + missing.join(', '));
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectTimeout: 5000
  });
  try {
    const sql = `SELECT p.id, p.proxy_url
      FROM proxy_assets p
      LEFT JOIN id_recharge_proxy_country_labels l ON l.proxy_id = p.id
      WHERE p.is_active = 1 AND (l.country_code = ? OR l.country_code IS NULL)
      ORDER BY p.sort_order ASC, p.id ASC` + (limit ? ' LIMIT ?' : '');
    const [rows] = await connection.query(sql, limit ? [country, limit] : [country]);
    return rows.map(row => ({
      id: Number(row.id),
      url: String(row.proxy_url).replace(/\{session\}/gi, () => randomUUID())
    }));
  } finally {
    await connection.end();
  }
}

async function runReal({ country, proxies, engine }) {
  const probe = createExitProbe(engine);
  const samples = [];
  const startedAt = Date.now();
  for (const [index, entry] of proxies.entries()) {
    const url = typeof entry === 'string' ? entry : entry.url;
    const id = typeof entry === 'string' ? index + 1 : entry.id;
    const probeStart = Date.now();
    let result = null;
    let endpoint = null;
    try {
      result = await probe(url, PROBE_TIMEOUT_MS, { endpoint: 'chatgpt' });
      endpoint = 'chatgpt';
    } catch {
      try {
        result = await probe(url, PROBE_TIMEOUT_MS, { endpoint: 'cloudflare' });
        endpoint = 'cloudflare';
      } catch {
        result = null;
      }
    }
    let sticky = null;
    if (result) {
      try {
        const again = await probe(url, PROBE_TIMEOUT_MS, { endpoint });
        sticky = again?.ip === result.ip;
      } catch { sticky = false; }
    }
    const judged = judgeExit({ result, country, sticky: sticky !== false });
    samples.push({ id, grade: judged.grade, fails: judged.fails, endpoint, sticky,
      ms: Date.now() - probeStart });
  }
  return summarise(samples, { country, elapsedMs: Date.now() - startedAt });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.has('self-test')) {
    const country = args.get('country') ?? 'PH';
    const summary = summarise(syntheticSamples(50, { country }), { country, elapsedMs: 0 });
    if (args.has('json')) console.log(JSON.stringify(summary, null, 2));
    else console.log(formatReport(summary));
    return;
  }
  const country = args.get('country') ?? 'PH';
  const engine = args.get('engine');
  const limit = args.has('count') ? Number(args.get('count')) : null;
  if (!engine) {
    console.error('真实模式需要 --engine <原版目录>；代理来源用 --from-db 或 --proxies <文件>，离线自检用 --self-test。');
    process.exitCode = 2;
    return;
  }
  let proxies;
  if (args.has('from-db')) {
    proxies = await proxiesFromDatabase({ engine, country, limit });
  } else {
    const proxyFile = args.get('proxies');
    if (!proxyFile) {
      console.error('请用 --from-db 直接读取充值库的代理池，或 --proxies <文件> 指定列表。');
      process.exitCode = 2;
      return;
    }
    const lines = (await readFile(proxyFile, 'utf8')).split(/\r?\n/)
      .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    proxies = limit ? lines.slice(0, limit) : lines;
  }
  if (!proxies.length) {
    console.error('没有可测的启用线路，请核对 proxy_assets 的启用状态与国家标注。');
    process.exitCode = 2;
    return;
  }
  const summary = await runReal({ country, proxies, engine });
  if (args.has('json')) console.log(JSON.stringify(summary, null, 2));
  else console.log(formatReport(summary));
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
    process.argv[1]?.endsWith('ip-canary.mjs')) await main();
