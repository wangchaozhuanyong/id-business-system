# API 建单改走页面内 fetch

## 现象

2026-12-01 的两次自动代充任务，UI 流程都能打开 Checkout，但 API 建单稳定返回：

```
[-] 订单创建失败 (Status: 400)
[Warn] API Checkout 失败: API 创建 Checkout 失败: Our systems have detected unusual activity. Please try again later.
```

同一账号、同一代理、同一会话，页面能建单、API 不能，说明不是账号资格或地区限制。

## 原因

原版 `openApiCheckout` 用 `page.context().request`（Playwright APIRequestContext，底层 Node undici）发 POST。它共享 cookie，但 **TLS/HTTP2 指纹是 Node 的，不是 Chrome 的**。Cloudflare 对 `backend-api` 的 bot 判定会看这层指纹，指纹不一致时按「异常活动」拒绝；页面内 `fetch` 走 Chrome 网络栈，指纹与会话一致，才能通过。

## 改动

`createCheckoutSession` 增加可选 `page` 参数：

- 页面在 `chatgpt.com` 时，优先用 `page.evaluate` 里的 `fetch('/backend-api/payments/checkout', …)` 建单（同源、同 cookie、同 TLS 指纹、带 Bearer）；
- 页面内请求失败（status 0 或抛错）时，回退到原来的 `APIRequestContext.post`，行为与未打补丁时一致；
- 解析、错误文案、`CHECKOUT_API_RESULT` 日志格式全部沿用原逻辑。

`openApiCheckout` 把 `page` 传进去，其余流程（打开支付链接、登录态校验、人机验证）不变。

## 边界

- 不改套餐、地区、币种、金额、换卡、重试、付款确认；
- 不改变「API 优先、失败回退 UI」的总流程；
- 建单请求仍然只发一次，不做重试。

基准是 0 元试用补丁输出 `5ea9f883…`，本补丁输出 `f8e7b26e…`。
