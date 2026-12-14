# 结账页加载提速：去掉空等与重复的验证清理

## 依据

真实时间线（19:37:31 → 19:40:59）：

```
19:38:34  已通过接口取得结账页面
19:38:34  结账页面已打开
19:38:34  正在等待支付表单
19:38:42  正在填写支付资料        ← 这一段 8 秒
```

接口建单只是拿到 `checkout_session_id`，结账页仍要在浏览器里加载（HTML、JS、Stripe iframe）。`openApiCheckout` 里的顺序是：

```js
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});   // 空等
await page.waitForTimeout(2000);                                                 // 固定 2 秒
const captchaResult = await clearHumanVerification(page, { requireCheckoutReady: true, ... });
```

`networkidle` 在有长连接时会一直等到 30 秒超时；2 秒是纯睡眠；而下面 `clearHumanVerification` 本来就会轮询等支付表单就绪——前两个等待是重复的。

## 改动

**1. `chatgpt.js` `openApiCheckout`：去掉 `networkidle` 与固定 2 秒**

```diff
         await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
-        await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
-        await page.waitForTimeout(2000);
+        // 表单就绪由下面的 clearHumanVerification 轮询确认；不再等 networkidle 与固定 2 秒。
```

**2. `stripe-payment.js` Step 0：已就绪就不再重复清一轮验证**

`openApiCheckout` 刚做过一次 `clearHumanVerification(requireCheckoutReady)`；`completeStripeCardPayment` 的 Step 0 又做一次。改为先探一次「支付表单是否已就绪」，是就直接跳过：

```diff
-        const captchaClear = await clearHumanVerification(page, {
-            phase: 'pre-fill-card',
-            ...
-        });
+        const captchaClear = await isCheckoutPaymentReady(page).catch(() => false)
+            ? { cleared: true, skipped: true, via: 'already-ready' }
+            : await clearHumanVerification(page, { ...原参数... });
```

未就绪时仍走原来的完整流程（人机验证、登录门、等待支付表单），判定不变。

## 为什么不会导致充值失败

- 两次 `clearHumanVerification` 的返回结构一样：`{ cleared: true }`；后续判断 `if (!captchaClear.cleared)` 不变，`captchaClear.sessionRequired` 只在未就绪分支才可能为真，不受影响。
- 删掉 `networkidle` 后，如果你担心页面没加载完：紧接着的 `clearHumanVerification` 会每 800ms 轮询直到支付表单出现（默认 60 秒），比原来更明确。
- 未就绪时行为与原版完全一致，只是不再白等。

## 基准

`chatgpt.js` 输入为 `api-page-fetch` 之后的版本（`f8e7b26e…`）；
`stripe-payment.js` 输入为 `billing-speed` 之后的版本（`739e8b34…`）。
