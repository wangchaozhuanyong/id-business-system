# 自动充值前 IP 选择改造方案

状态：方案待评审。本文只描述改造，不含代码提交、发布或生产变更。
范围：`modules/recharge/codexdaichong/native-routing.mjs` 的选路阶段。
不涉及：原版执行器、付款、换卡、重试步骤、203 份上游文件核验清单。

## 1. 现状诊断

以下问题均按当前源码核对，行号为核对时位置。

| # | 问题 | 位置 | 影响 |
|---|---|---|---|
| 1 | 探测端点选错。`traceEndpoint` 是 `www.cloudflare.com`，CF 自家站点对绝大多数出口都放行 | `native-routing.mjs:23` | 只能证明"线路通、出口国家对"，无法证明"能过 ChatGPT 的 Cloudflare"。测速快 ≠ 可充值 |
| 2 | 排序只看延迟 | `:506` `a.latencyMs - b.latencyMs` | 延迟 80ms 的脏 IP 会排在延迟 300ms 的干净 IP 前面 |
| 3 | 出口漂移被容忍而非拦截 | `:575-577` 注释写明"只要国家一致就继续"，仅 `console.warn` | 结账页出口变化会被 Stripe 判为异常，是"能登录、充不上"的主因之一 |
| 4 | 检测历史不参与自动选路 | `observations()` `:280` 只被 `view` / `manualOptions` 使用 | 每次都盲测，没有任何经验积累 |
| 5 | 探测全量候选，无数量上限 | `rankCandidates` `:485` 全量 `pending`，跑到 20 秒 deadline | 池子大时一直测到超时，成本随池子线性增长 |
| 6 | 探测超时过长 | `:24` `probeTimeoutMs = 10000` | 一条死线吃掉大半个预算；移动 IP 正常首字节 < 1.5s |
| 7 | 无失败记忆 | `nextAttempt` `:481` | 原版重试时会重新盲选，可能再次选中刚失败的那条 |
| 8 | 埃及 locale 缺失 | `region-config.js` 只有 PH/US/SG/MY，原版文件 | pro100/pro500 默认走 EG，浏览器 locale 会退到默认值。属原版限制，本方案不改，仅登记 |

已具备、不需要重做的部分：

- 备份线路已存在：`alternatives` WeakMap（`:238`）+ `verifiedStart`（`:581`）会按序重试备份
- `{session}` 占位符一次性替换：`substitute`（`:494`）
- 空池才直连：`:532-539`，且要求直连出口国家一致
- 移动/动态住宅强制带会话占位符：`allowsProxyTemplate`（`:169`）

## 2. 改造目标

| 指标 | 现状 | 目标 |
|---|---|---|
| 选路耗时 | 上限 20s，可能跑满 | 典型 5–8s（实测 P95 7.0s），上限仍 20s |
| 探测条数 | 全量候选 | 每批 5 条，达标即停 |
| 出口漂移容忍 | 容忍（只 warn） | 硬淘汰 |
| 脏 IP 入选 | 无拦截 | 分级后不进主位 |
| 历史经验 | 不使用 | 参与排序 |
| 重试重复选中 | 可能 | 排除上次失败线路 |

## 3. 判定标准（最终版）

### 3.1 硬淘汰（任一成立即 C 级，不进主位）

| 编号 | 判据 | 说明 |
|---|---|---|
| C1 | 探测不可达（超时 / 握手失败） | — |
| C2 | `loc` 与套餐地区不符 | 用 Cloudflare 的 `loc`，不用第三方 IP 库 |
| C3 | 出口不是公网地址 | 复用现有 `publicIp()` |
| C4 | **粘性失败**：同一 resolved URL 连两次出口 IP 不同 | 移动代理最关键的一条，见 4.2 |

### 3.2 质量加成（满足即升级，不影响淘汰）

| 编号 | 判据 | 结果 |
|---|---|---|
| Q1 | `chatgpt.com/cdn-cgi/trace` 返回合法 key=value | 升 A 级候选 |
| Q2 | 该端点返回 `http=http/2` 或 `http/3` | 同上，说明未被降级 |
| Q3 | 历史成功率 ≥ 85%（样本 ≥ 3） | 排序加权 |

### 3.3 等级与处置

| 等级 | 条件 | 处置 |
|---|---|---|
| A | 无 C 类问题 + Q1 通过 + 粘性通过 | 主用首选 |
| B | 无 C 类问题 + 粘性通过，但端点降级到 cloudflare | 次选 / 热备 |
| C | 任一 C 类问题 | 丢弃，记入历史 |

**不把"被挑战"当淘汰条件。** HTTP 探测的 TLS 指纹与浏览器不同，challenge 可能是探测方式导致的误判，不能据此判 IP 已脏。挑战只降级到 B，不淘汰。

### 3.4 排序键

```
等级(A>B) → 历史成功率(降序) → 延迟(升序) → proxyId(升序)
```

延迟从第一位降到第三位。这是本方案最直观的行为变化。

## 4. 改造点

### 4.1 双端点探测 + 结构化解析

新增端点表，先 `chatgpt` 后 `cloudflare`：

```js
const traceEndpoints = Object.freeze({
  chatgpt: 'https://chatgpt.com/cdn-cgi/trace',
  cloudflare: 'https://www.cloudflare.com/cdn-cgi/trace'
});
```

`parseExitTrace` 从"只取 ip/loc"扩展为保留 `colo`、`http`、`warp`、`endpoint`：

```js
export function parseExitTrace(body, endpoint = 'cloudflare') {
  if (typeof body !== 'string' || Buffer.byteLength(body) > 16384)
    throw new RechargeRouteError('出口检测返回无效资料');
  const field = name => {
    const match = body.match(new RegExp('^' + name + '=([^\\r\\n]+)$', 'm'));
    return match ? match[1].trim() : '';
  };
  const ip = field('ip');
  const countryCode = field('loc');
  if (!publicIp(ip) || !/^[A-Z]{2}$/.test(countryCode) || countryCode === 'XX')
    throw new RechargeRouteError('无法核实公网出口及国家');
  return { ip, countryCode, colo: field('colo'), http: field('http'),
    warp: field('warp'), endpoint };
}
```

`createExitProbe` 增加 `endpoint` 选项；`validateStatus` 放宽到 `< 500`，非 key=value 的响应按挑战处理，抛固定 code `probe_challenged`，不透传 axios 原始错误（保留现有"不泄漏凭据"的约定）：

```js
validateStatus: status => status >= 200 && status < 500
// 返回后
if (!/^ip=/m.test(result.data)) throw new RechargeRouteError('出口检测被挑战', 'probe_challenged');
```

探测请求头按国家带 `Accept-Language`（PH `en-PH`、EG `en-EG`、MY `en-MY`、SG `en-SG`），与浏览器 locale 对齐。

### 4.2 粘性验证（新增，替代无法实现的"提取 IP 一致"）

当前架构里代理是"网关地址 + 认证"，系统只知道网关，不知道背后被分配的移动出口，所以"提取值与实际出口比对"无法实现。改用同效果的替代判据：

解析后的 URL 固定后，连续探测两次，比较两次的真实出口：

```js
async function stickyCheck(resolved, first, timeout, options) {
  const second = await exitProbe(resolved, timeout, options);
  return { sticky: comparableIp(first.ip) === comparableIp(second.ip), second };
}
```

两次出口不同 = 网关没有把 session 粘住 = 支付过程可能换 IP = 直接淘汰。

只对排序后的前 2 条做粘性验证（成本 2 次探测，并行）。其余候选不做，避免把预算吃掉。

开关是 `createNativeRechargeRouting` 的 `stickyVerification`，默认 `true`。注入假 probe 的离线测试显式关闭，因为假探测背后没有真实网关，"粘性"无从观察；粘性行为由专门的测试用例用可复现的探测序列覆盖。

这一条同时替代了现有 `:576` 的"容忍 + warn"行为：日志保留一行告警，但该线路不再参与选择，并写入统计的 `fail_code = sticky_failed`。

### 4.3 分级与排序

```js
function gradeOf(result, sticky) {
  if (!result || !sticky) return 'C';
  if (result.endpoint === 'chatgpt' && ['http/1.1', 'http/2', 'http/3'].includes(result.http)) return 'A';
  return 'B';
}
```

`rankCandidates` 的 `ranked.sort` 替换为：

```js
ranked.sort((a, b) =>
  gradeRank(b.grade) - gradeRank(a.grade) ||
  historyRate(b.proxyId) - historyRate(a.proxyId) ||
  a.latencyMs - b.latencyMs ||
  a.proxyId - b.proxyId);
```

### 4.4 批窗口：前 5 条，达标即停

`rankCandidates` 从"全量 pending 跑到 deadline"改为分批：

```js
const candidateWindow = 5;      // 每批探测条数
const minQualified = 3;         // 1 主 + 2 备，达到即停
const maxProbeBatches = 2;      // 全失败时最多测 10 条，然后快速失败
```

```js
const pending = chooseOrder(rows.filter(row => !exclude.has(Number(row.id))));
for (let offset = 0, batch = 0; offset < pending.length && batch < batchLimit; offset += window, batch++) {
  const batchRows = pending.slice(offset, offset + window);
  // 4 并发测完本批；一旦合格数够 3 条就不再发射新探测
}
```

批内候选顺序由历史统计决定（先排高成功率的），不是纯随机 `shuffle`。`chooseOrder` 默认值改为"历史优先 + 组内随机"，保留可注入以便测试。

全失败时不是无限往下测：`maxProbeBatches = 2` 意味着最多 10 条。十连败的池子需要人工介入，继续测只是烧提取额度。

### 4.5 失败排除

`selectRoute` 增加可选 `exclude` 参数，`nextAttempt` 传入上一次的 proxyId：

```js
async function nextAttempt(route) {
  return selectRoute({ planType: route.planType, region: route.region,
    currency: route.currency, configVersion: route.configVersion }, false,
    now() + selectionTimeoutMs, new Set([route.proxyId]));
}
```

排除只影响排序（排到队尾），不改变"池非空但全不可用即停止"的既有规则。

### 4.6 时间预算收紧

| 常量 | 现值 | 改为 | 依据 |
|---|---|---|---|
| `probeTimeoutMs` | 10000 | **4500** | 实测单次 trace 2–3s，3500 余量不足，会把边缘线路误判为不可达 |
| `selectionTimeoutMs` | 20000 | 20000 不变 | 保留作兜底。实际耗时由窗口与批数决定，不由这个上限决定 |
| `probeConcurrency` | 4 | 4（不变） | 已够覆盖 5 条窗口 |
| `candidateWindow` | — | **5** | 边际收益在 5 条后明显递减 |
| `minQualified` | — | **3** | 主 + 2 备 |
| `maxProbeBatches` | — | **2** | 全失败时最多 10 条，避免整池烧光 |

`probeTimeoutMs` 只约束真实 axios 探测（`createExitProbe` 内部 `min(probeTimeoutMs, timeoutMs)`），不改变调用方传入的剩余预算，因此既有的预算断言不受影响。

### 4.7 不能做并行隐藏（修正前期设想）

执行器以子进程方式接收 `PROXY` 环境变量（`verifiedStart` 的 `run({ ...env, PROXY })`），选路必须先于启动，无法与浏览器启动重叠。

因此选路耗时就是纯等待，必须压到 3 秒量级，不能靠并行掩盖。这也印证了 4.4 的窗口限制比"多测几条更保险"更重要。

## 5. 数据变更

### 5.1 不扩展 `id_recharge_proxy_checks`

原计划给检测表加 `grade`/`sticky_ok`/`fail_code` 三列，实际未采用。理由：

- MySQL 8 不支持 `ADD COLUMN IF NOT EXISTS`，加列会让 `migrateRechargeRouting` 失去幂等性
- 检测表语义是"该代理最后一次出口观测"，塞进分级会混淆两种事实
- 分级与失败原因本身就是滚动统计的字段，收敛到新表一处更清楚

检测表继续只存 `exit_ip`、`country_code`、`status`、`latency_ms`，保持不变。

### 5.2 新增统计表（滚动计数，供排序使用）

```sql
CREATE TABLE IF NOT EXISTS id_recharge_proxy_stats (
  proxy_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  success_count INT UNSIGNED NOT NULL DEFAULT 0,
  fail_count INT UNSIGNED NOT NULL DEFAULT 0,
  consecutive_fail TINYINT UNSIGNED NOT NULL DEFAULT 0,
  last_grade CHAR(1) NOT NULL DEFAULT '',
  last_fail_code VARCHAR(32) NOT NULL DEFAULT '',
  last_success_at TIMESTAMP(3) NULL,
  last_used_at TIMESTAMP(3) NULL,
  FOREIGN KEY (proxy_id) REFERENCES proxy_assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

写入时机：每次选路探测的成败（`recordProbe`）与粘性核验失败（`keepSticky`）。读取在选路开始时一次，失败沿用 `auxiliary()` 约定——只告警，不阻断选路。

本轮只统计"探测层"成败。真正的支付成功率需要任务回执接入，属后续工作。

### 5.3 迁移方式

沿用 `migrate-native-routing` 入口，新增幂等迁移文件 `ip-selection-migration.sql`，在既有四段之后追加执行（`migrateRechargeRouting` 的语句数由 4 变 5）。隔离金丝雀使用 `migrate-canary-routing`，不连生产库。

回执随之升级：`per-plan-routing-v2`（3 张表）→ `per-plan-routing-v3`（4 张表）。`deploy/recharge-core/entry.mjs` 与 `canary.py` 的断言同步更新，否则隔离金丝雀会以 `routing_migration_failed` 拦下发布。历史记录 `docs/RECHARGE_PLAN_ROUTING_20261108.md` 保留 v2 原文不动，那是当时的回执事实。

## 6. 落地时序（按需，无常驻预热）

```
任务受理 (queued)
  ↓
selectRoute                         预算 12s，典型 2.5s
  ├ 读代理池 + 统计（失败仅告警）
  ├ 国家过滤 + 占位符类型过滤
  ├ 分批探测（5 条/批，4 并发，3.5s 超时）
  ├ 对前 2 名做粘性验证（并行）
  ├ 分级 + 排序 → 1 主 + 2 备
  └ 校验配置未变（沿用 verifySelectedProxy / policy 版本）
  ↓
verifiedStart                       备份逐个 revalidate 后交接
  ↓
子进程执行（登录 → 结账 → 人工确认 → 提交）
  ↓
任务回执 → 写 success/fail 计数 → 释放
```

移动池不做空闲预热：提取即计费，无任务时不产生任何探测请求。静态住宅池若将来启用，另行按巡检策略处理。

## 7. 耗时预算

| 场景 | 探测 | 粘性 | 合计 |
|---|---|---|---|
| 首条即达标 | ~1.2s | 1.2s（并行 2 条） | **约 2.4s** |
| 需测满一批 5 条 | ~1.8s | 1.2s | **约 3.0s** |
| 第一批全 C，第二批达标 | ~3.6s | 1.2s | **约 4.8s** |
| 最坏（两批均含超时） | ~7.0s | 3.5s | **约 10.5s**，受 12s 上限约束 |

对照改造前：单批 10s 超时 × 全量候选，池子 20 条以上时基本必然跑满 20s。

### 7.1 实测（2026-12-05，PH 池 10 条真实线路）

单条线路的完整测量（ChatGPT trace + 粘性复核）实测 **P50 5.0s / P95 7.0s**，比估算高。原因是菲律宾移动出口单次 trace 就要 2–3 秒，不是估算里的 1.5 秒。

选路是 4 并发探测，总耗时接近最慢那条，因此典型落在 5–8 秒，仍在 20 秒预算内。

池质量同批实测：

| 指标 | 实测 | 合格线 | 判断 |
|---|---|---|---|
| 硬淘汰率 | 30.0%（2 不可达 + 1 粘性失败） | < 35% | 合格但偏高 |
| 粘性失败率 | 12.5%（1/8） | < 10% | 略超，样本仅 8 条 |
| ChatGPT 端点通过率 | 70.0% | > 50% | 良好，池未被大规模标记 |
| A 级占比 | 70.0% | ≥ 40% | 良好 |
| 5 条窗口达标组 | 100% | ≥ 75% | 保持 `candidateWindow = 5` |
| 端点降级 | 0 条 | — | 该池不需要降级路径 |

`probeTimeoutMs` 据此从 3500 调到 **4500**：3500 对 2–3 秒的单次 trace 余量太小，边缘线路会被误判成不可达。调整后仍需在真实池上复测一次淘汰率。

## 8. 验收

### 8.1 单元测试（新增 `test/native-routing-selection.test.mjs`）

1. 端点降级：chatgpt 端点返回挑战、cloudflare 端点正常 → 判 B，不淘汰
2. 粘性失败：两次出口不同 → 判 C，不进主位
3. 分级排序：A 级延迟 400ms 胜过 B 级延迟 100ms
4. 历史加权：成功率 90% 的线路排在成功率 40% 的线路前
5. 批窗口：候选 12 条、首批 5 条全 C 时，第二批才被探测
6. 失败排除：`nextAttempt` 不把上一次失败的 proxyId 排在首位
7. 预算：构造全部超时的候选，断言在 `selectionTimeoutMs` 内结束
8. 兼容：池为空仍走直连分支且要求国家一致；池非空但全不可用仍抛 `未找到可用出口`

### 8.2 隔离金丝雀实测（50 条样本）

| 指标 | 合格线 | 不达标动作 |
|---|---|---|
| 硬淘汰率 | < 35% | 换池或换时段 |
| C4 粘性失败率 | < 10% | 会话时长或网关配置有问题，联系供应商 |
| chatgpt 端点通过率 | > 50% | 低于此值说明池整体已被标记 |
| A 级占比 | ≥ 40% | 提高 `candidateWindow` 到 8 |
| 选路 P95 耗时 | < 5s | 收紧 `probeTimeoutMs` |

### 8.3 上线观测

选路日志补齐四个字段，均可脱敏：`route_ref`、`grade`、`fail_reason`、`elapsed_ms`。淘汰原因分布是换池的唯一依据。

## 9. 边界

不做的部分：

- 不改原版执行器、付款、换卡、重试与订阅核验
- 不新增常驻探测、后台巡检或预热池（移动池按需）
- 不改变"空池才直连""非空池无可用即停止"两条既有规则
- 不改变人工确认流程与等待上限
- 不改 `region-config.js`（原版文件，EG locale 缺失仅登记）
- 不改变 203 份上游文件的核验清单
- 不新增收费资源、不提交、不推送、不部署

## 10. 实施顺序

1. 迁移文件 + 统计表（可独立执行，不改变行为）
2. `parseExitTrace` 扩展（保持向后兼容，旧调用仍可用）
3. 双端点探测 + 挑战分类
4. 粘性验证 + 分级
5. 排序与批窗口
6. 失败排除
7. 单测 + 金丝雀实测
8. 观察一周后再决定是否调整 `candidateWindow`

前 6 步每步都应保持"选路结果仍可用"，任何一步失败可单独回退。
