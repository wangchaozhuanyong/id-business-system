# 账单首轮候选补丁（checkout-first-pass）

从 148b33e6 的补丁链（含 `billing-speed` 与 `checkout-load-fast`）之后追加：

- `stripe-payment.js`：按页面顺序首轮填齐账单字段（country → line1 → 等 state/city/postal 出现 →
  填 state/name/city/postal），统一回读后只补缺项；税区未生效时不再做整段重试。
  首轮计时日志 `[Timing] 账单首轮 N ms 缺项=…`。
- `chatgpt.js`：网页定价页回退路径的相应调整。

基线（148b33e6 链尾）：
- chatgpt.js `1c4f2683…`、stripe-payment.js `954bb339…`
候选：
- chatgpt.js `998caab9…`、stripe-payment.js `e905998c…`

## 注意（观测中发现的待办，尚未修复）

- `fillOpenAiCheckoutBilling` 内有 `deadline = startedAt + 15000` 硬编码总预算；
- `readOpenAiBillingInput` 用严格相等比较（邮编 +4 / 街道规范化可能误判缺项）；
- `isCustomCheckoutCardReady` 未识别已保存卡（Saved/Card）视图。

以上按最终修复方案在后续步骤处理。
