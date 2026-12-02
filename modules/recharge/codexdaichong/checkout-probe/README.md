# 建单请求诊断

## 用途

同一账号、同一移动代理下，API 建单稳定 400 `unusual activity`，而页面点击建单能成功。差异在请求本身，不在 IP。

本补丁在任务页面挂 `request` / `response` 监听，只针对 `/backend-api/payments/checkout`，记录：

- 请求头**名称列表**（排除 `authorization`、`cookie`，不记录任何头的值）；
- payload 的**键名列表**与长度（不记录值）；
- 响应状态码。

日志形如：

```
[CheckoutProbe] request headers=["accept","content-type","oai-device-id","openai-sentinel-chat-requirements-token",…] bodyKeys=["billing_details","checkout_ui_mode","entry_point","plan_name"] bodyLength=142
[CheckoutProbe] response status=200
```

## 目的

把页面真实请求的头名与我们的 API 请求对比，确认是否缺 `openai-sentinel-*` 这类页面 SDK 生成的校验头；确认后即可按同样结构补齐 API 请求。

## 边界

只记录、不修改任何请求与流程；不打印任何凭据、token 或头的值；建单、付款、换卡、重试逻辑不变。

基准是设备指纹补丁输出 `52d669a8…`，本补丁输出 `7c17e087…`。
