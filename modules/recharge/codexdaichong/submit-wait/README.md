# 提交按钮等待补丁

线上 2026-11-30 20:34 的任务 `1796032447680-dtap5yvbdiiu`（Plus / PH / PHP）在 OpenAI Checkout 页填完卡与免税地址后，`Subscribe` 按钮仍是 disabled，执行器三个选择器都判定“暂不可用”，最终以 `manual_intervention`（无法找到提交/支付按钮）结束并回滚 CDK。

原因是按钮先以 disabled 渲染，Stripe 完成校验后才变可用；原逻辑在 disabled 时立即跳过该策略，没有任何等待。

本补丁只改 `stripe-payment.js` 的 `clickCheckoutSubmitButton`：

- 按钮 disabled 或 `aria-disabled="true"` 时最多等待 15 秒，每 500 毫秒复查一次；
- 等待期间每 3 秒轻触支付 iframe 内的输入框（focus/blur），促使 Stripe 完成校验；
- 超时后仍按原逻辑返回失败，并额外输出按钮的 `outerHTML` 片段，便于定位。

基准是 `payment-approval/upstream-payment-approval.patch` 应用后的 `stripe-payment.js`（`0c55f5e2…`），补丁输出为 `9ca156c2…`。付款金额、套餐、地区、换卡与重试逻辑均未改动。
