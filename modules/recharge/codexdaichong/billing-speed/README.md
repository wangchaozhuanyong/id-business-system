# 账单地址提速：只改顺序与等待上限，不改判定

## 依据

真实任务的时间线（19:37:31 → 19:40:59，208 秒）：

| 段 | 耗时 | 内容 |
|---|---|---|
| 19:37:44 → 19:38:34 | 50s | 从「服务已受理」到「已通过接口取得结账页面」 |
| 19:38:57 → 19:40:34 | **97s** | 「正在填写账单资料」→「账单地址已填写」 |
| 19:40:34 → 19:40:57 | 23s | 读应付 → 等提交按钮可用 → 建确认请求 |
| 19:40:57 → 19:40:59 | 2s | 人工拒绝，立即结束 |

账单地址那一段代码里是一串带超时的重试：选区 6s、等标题 10s、四个字段各 2.5s、税额重算 18s、失败再重选 6s 再等 15s。真正需要做的只有填 4 个输入框。

## 改动

**1. 字段顺序：街道先填**（`fillOpenAiBillingDirect`）

原来先填邮编、再填街道。街道一填会触发 Stripe 的地址联想/重算，把先填的邮编冲掉，于是进入「缺字段 → 再填」的循环，多跑一遍上面的超时。

```js
-    const directWait = 2500;
-    filled.postal = await fillFirstVisibleSelector(... postal ...);
+    const filledAt = Date.now();
+    const directWait = 1500;
+    // 街道先填：先填邮编再填街道，Stripe 的地址联想/重算会把邮编冲掉。
     filled.line1 = await fillBillingLine1Strict(page, address.line1);
     ...
+    if (filled.line1) {
+        await dismissAddressAutocomplete(page);
+        await page.waitForTimeout(400);
+    }
     filled.city = ...
+    filled.postal = ...          // 移到城市之后
+    console.log(`  [Timing] 账单字段填写 ${Date.now() - filledAt}ms`);
```

**2. 等待上限收紧**（只改数值，判定与回退全部保留）

| 位置 | 原值 | 新值 |
|---|---|---|
| `BILLING_REGION_WAIT_MS` | 6000 | 6000（保持，2026-12-14 实测压到 3s 会报缺失 state，已回退） |
| `locateOpenAiBillingHeading` / `getBillingInputsBelowHeading` 标题等待 | 10000 | 3000 |
| `fillFirstVisibleSelector` 单字段 | 2500 | 1500 |
| `waitForCheckoutTaxRecalculation` 默认 | 18000 | 8000 |
| 失败重试等待 | 15000 | 8000 |
| `waitForSubmitEnabled` | 15000 | 5000 |
| `CHECKOUT_READY_WAIT_MS` 缺省 | 45000 | 20000 |

**3. 加一行耗时打点**：`[Timing] 账单字段填写 N ms`，下一单能看出实际花在哪。

## 为什么不会导致充值失败

- **没有改任何判定**：字段校验（`isOpenAiBillingFormComplete`、`readBillingFieldStatus`）、税额判定（`ensureCheckoutTaxFreeAmount`）、确认闸门（`authorizeSubmit`）、提交与回执逻辑都原样保留。
- **超时只是上限变小**：原来的「超时 → 报错 / 重试」分支全部还在，只是等待变短。真失败时行为和以前一致。
- **顺序改动是修正而非新逻辑**：三个字段仍然都填，且填完后的回读校验会把没填上的当「缺失」再补。
- **唯一的新增**是 400ms 的稳定等待与一行日志。

## 基准

`stripe-payment.js` 输入为 `addr-pick` 之后的版本（`8da7b037…`）。
