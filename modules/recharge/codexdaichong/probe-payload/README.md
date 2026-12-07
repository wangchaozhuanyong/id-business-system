# 建单诊断记录 payload 取值

## 目的

Pro 200 / Pro 500 在上游 `plan-registry.js` 里的 `checkoutPlanName` 是空字符串，所以 API 建单每次都报「plan_name 未配置」并回退 UI。

要真正走 API，必须先知道 ChatGPT 页面自己用的 plan_name。诊断原来只记录请求**头名**和 payload **键名**，看不到值。

## 改动

`[CheckoutProbe]` 增加四个非敏感取值：

```
[CheckoutProbe] request headers=[…] bodyKeys=[…] bodyLength=142
  plan_name=… country=PH currency=PHP ui_mode=custom
```

只记录 `plan_name`、`billing_details.country`、`billing_details.currency`、`checkout_ui_mode` 四个字段，**不记录** Authorize、Cookie 或任何凭据。

## 用途

拿到真实 plan_name 后写进 `plan-registry.js` 的 `pro200/pro500.checkoutPlanName`，让 API 建单真正跑一次，用日志判断它是能通过，还是被 `unusual activity` 拒绝。

## 基准

线上 `index.js`（`7c17e087…`，建单诊断补丁之后），本补丁只改日志一行。
