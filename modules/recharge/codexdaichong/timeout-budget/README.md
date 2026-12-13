# 超时预算：只放宽真的那条超时

## 这一版修正了什么

上一版给 `page.evaluate` 补了第三个参数 `{ timeout: 90000 }`，那是错的：

```
playwright-core 1.59.1（项目锁定版本）
  page.evaluate(fn, arg)              → 正常
  page.evaluate(fn, arg, { timeout }) → Error: Too many arguments.
```

`1.59.1` 的 `evaluate` 只接受两个参数，第三个会直接抛 `Too many arguments`。而调用处是：

```js
} catch (_) {
    pagePost = null;          // ← 异常在这里被吞掉
}
const response = pagePost && pagePost.status > 0 ? ... : await this.request.post(..., { timeout: 30000 });
```

异常被吞掉 → `pagePost` 永远是 `null` → **页面内建单请求根本发不出去**，每一单都退回 `APIRequestContext`（Node 的 TLS 指纹），而那正是会返回 `unusual activity` 400 的那条路。

**这是我上一版引入的回归，已撤回。** 现在这个补丁只保留真正存在的那条超时。

## 保留的改动

`checkout-api-session.js`：

```js
-const SESSION_TIMEOUT_MS = 15000;
+const SESSION_TIMEOUT_MS = 45000;
```

依据是隔离环境实测：`SESSION_TIMEOUT` 报错全部落在 **15.01 / 15.02 秒**，紧贴 15 秒阈值，属于「差十几毫秒被判死」。

## 关于 `CHECKOUT_TIMEOUT` 的更正

之前把 30 秒说成 `page.evaluate` 的默认超时，这个说法不成立——`1.59.1` 的 `evaluate` 没有超时参数。实测里的 32.49 / 32.68 秒来自测试脚本自己的计时，不是引擎超时。

真正需要 30 秒以上等待的是**页面内建单**，它受页面侧控制，与 Playwright 的 `evaluate` 超时无关。因此这一版不再试图改它。

## 验证

- `checkout-api-session.js` 输入为 `session-check-fallback` 之后的版本（`424a9b26…`）
- 全链 30 个补丁依次 apply 通过
- 只有一处数值改动，不涉及任何其他行为
