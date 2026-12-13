# 超时预算：别把"慢"当成"错"

## 隔离环境 12 轮实测（唯一成功的那轮很有说服力）

| 套餐 | 结果 | 耗时 | 明细 |
|---|---|---|---|
| Plus R1 | `SESSION_TIMEOUT` | 17.72s | 会话复核 **15.02s** |
| Plus R2 | `CHECKOUT_TIMEOUT` | 35.44s | 建单 **32.49s** |
| Plus R3 | `HTTP_400` | 10.46s | 建单 7.25s |
| Pro100 R1-3 | `pricing_checkout_failed` | 57.7-57.9s | 回退到定价页 UI |
| Pro200 R1 | `CHECKOUT_TIMEOUT` | 35.47s | 建单 **32.68s** |
| Pro200 R2 | `SESSION_TIMEOUT` | 18.10s | 会话复核 **15.01s** |
| **Pro200 R3** | **`ready`** | **41.96s** | **建单 9.34s，币种 PHP，未跳登录** |
| Pro500 R1-3 | `pricing_checkout_failed` | 57.9-60.2s | 回退到定价页 UI |

**12 轮初始会话校验全部 HTTP 200**，`loginRedirect` 全部为 `null`/`false`——**没有一次真的跳登录**。

## 两个数字刚好压在阈值上

```
会话复核   阈值 15000 ms  ←  实测 15.01 / 15.02 s    （差 10 毫秒就判死）
建单       阈值 30000 ms  ←  实测 32.49 / 32.68 s    （Playwright page.evaluate 默认 30s）
```

同一个 Pro200，成功那轮建单只用了 **9.34 秒**。**代码没变，只是网络快了一次。**

## 改动

`chatgpt.js` —— 页面内建单的 `page.evaluate` 补上显式超时（原来吃 Playwright 默认的 30s）：

```js
-                    }, { payload, token: this.token });
+                    }, { payload, token: this.token }, { timeout: 90000 });
```

`checkout-api-session.js` —— 会话复核预算 15s → 45s：

```js
-const SESSION_TIMEOUT_MS = 15000;
+const SESSION_TIMEOUT_MS = 45000;
```

## 为什么安全

- **只放宽等待上限**，不改请求内容、不改重试策略、不改任何判定条件；
- 真失败（HTTP 400、账号限制、套餐不符）照旧报错，只是不再把"响应慢"当成"失败"；
- 建单超时后仍沿用原逻辑重试，付款前依然要人工确认，不会重复扣款。

## 基准

- `chatgpt.js`：`api-page-fetch` 之后的版本（`f8e7b26e…`）
- `checkout-api-session.js`：`session-check-fallback` 之后的版本（`424a9b26…`）
