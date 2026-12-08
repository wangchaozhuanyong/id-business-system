# 订阅与优惠号只读探测

## 目的

为「免费号 / 优惠号 / 升级」分流规则取样：在看代码之前先拿到真实数据，避免判断规则写偏导致误停或误充。

## 采样内容

登录成功后打印一行：

```
[PlanProbe] {"accountPlan":"plus","offerPlus":true,"crossedPrices":3,"plusText":"Plus 限时 RM 99.90 RM 0 / 月 …"}
```

| 字段 | 来源 |
|---|---|
| `accountPlan` | `/backend-api/accounts/check/v4-2023-04-27` 的 `account.plan_type` / `account.plan.id` |
| `crossedPrices` | 定价页上带删除线的价格元素数量（`s`、`del`、`line-through`） |
| `plusText` | Plus 卡片文本（截断 240 字），用于核对是否有「领取免费优惠」 |
| `offerPlus` | `crossedPrices > 0` 或文案命中「领取免费优惠 / Claim free offer」 |

## 行为影响

**没有行为影响**：

- 不参与任何 if 判断，只打印；
- 失败只输出一行 `[PlanProbe] 跳过`；
- 探测里会打开一次 `#pricing`，之后原有流程照旧（该页面本来在 UI 回退时也会打开）。

## 基准

线上 `index.js`（`79f7cc4b…`，建单诊断取值之后）。
