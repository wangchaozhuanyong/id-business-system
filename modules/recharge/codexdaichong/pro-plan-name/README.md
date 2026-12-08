# Pro 200 的 API plan_name

## 背景

Pro 200 / Pro 500 在上游 `plan-registry.js` 里 `checkoutPlanName` 是空字符串，所以每次 API 建单都报「plan_name 未配置」并回退 UI。

## 取值来源

2026-12-08 的任务 `1796703374451-5ikyzwurc4r6`，`[CheckoutProbe]` 记录了 ChatGPT 结账页真实请求的 payload：

```
plan_name=chatgptpro country=PH currency=PHP ui_mode=custom
```

也就是说 Pro 200 走的是通用 `chatgptpro`，具体档位由结账页的用量选择（radio）决定。

## 改动

```js
pro200: { …, checkoutPlanName: 'chatgptpro', … }
```

只改这一个字段。Pro 100 仍用 `chatgptprolite`，Plus 仍是 `chatgptplusplan`；Pro 500 暂不填——它的真实 plan_name 还没有从页面拿到，等抓到后再补，避免填错导致建单异常。

## 影响

改完之后 `plan=pro200` 的 API 建单会真正发出请求，日志里会出现 `CHECKOUT_SOURCE: api`（成功）或 `unusual activity`（被拒）。UI 回退逻辑不变，API 失败仍然自动走网页流程。

基准是原版 `plan-registry.js`（`58bc5a26…`，此前没有任何补丁改过它）。
