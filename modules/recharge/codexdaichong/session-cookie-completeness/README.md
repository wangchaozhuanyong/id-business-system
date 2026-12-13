# 会话 Cookie 完整性：把 oai-did 和 _account 真正注进去

## 线上日志暴露的事实

两次真实任务（`plus` 与 `pro200`，都是 PH/PHP）的日志里都有这一行：

```
[Session] 已注入 2 个 Cookie（session-token 4789 字符）
```

**只有 2 个 cookie**，就是 session-token 被 NextAuth 拆成的两块。紧接着就是满屏：

```
[Warn] 检测到登录页跳转，正在拉回 ChatGPT: https://chatgpt.com/auth/login?next=%2F
```

注意 `next=%2F` 是**首页**。连首页都会跳登录，说明会话在页面侧根本没被认出来——不是结账页特有的问题。

## 为什么只有 2 个

`collectCookieSpecs()` 里设备指纹只读顶层字段：

```js
const deviceId = String(sessionData?.deviceId || sessionData?.device_id || sessionData?.['oai-did'] || '').trim();
```

但导入的会话 JSON 把设备指纹放在 `statsigContext` 里：

```json
"statsigContext": { "deviceId": "3f783632-85ae-43bb-b0ec-ef8da55badba", "country": "MY" }
```

顶层没有 `deviceId` → 取到空串 → `oai-did` **从来没有被注入过**。

`_account` 更彻底：整个文件里没有任何地方设置它。而 `_account` 是 ChatGPT 用来解析「当前是哪个工作区」的 cookie，缺它时 SSR 页面会直接跳登录。

## 改动

`session-auth.js` 的 `collectCookieSpecs()`：

1. `oai-did` 除了顶层字段，也读 `sessionData.statsigContext.deviceId` 和 `sessionJson.statsigContext.deviceId`
2. 新增 `_account`，值取 `sessionData.account.id`

```js
+    const deviceId = String(
+        sessionData?.deviceId
+        || sessionData?.device_id
+        || sessionData?.['oai-did']
+        || sessionData?.statsigContext?.deviceId
+        || sessionJson?.statsigContext?.deviceId
+        || ''
+    ).trim();
+
+    const accountId = String(
+        sessionData?.account?.id
+        || sessionData?.accountId
+        || sessionData?.account_id
+        || ''
+    ).trim();
+    if (accountId && !seenNames.has('_account')) {
+        push('_account', accountId);
+    }
```

## 为什么安全

- 只影响**注入哪些 cookie**，不改 token 校验、不改登录判定、不改任何充值步骤；
- 两个值都来自客户自己导入的会话 JSON，不引入外部数据；
- 已经存在同名 cookie（例如客户导出了完整 `cookies[]`）时不会覆盖，`seenNames` 会挡住；
- 注入失败仍走原来的错误分支。

## 本地可复现的对照

同一个会话 JSON：

| Cookie 集合 | 首页 | `/backend-api/me` | 结账页 |
|---|---|---|---|
| 仅 session-token 两块（**当前线上**） | 跳登录 | 未测 | 跳登录 |
| + `oai-did` + `_account`（**本补丁**） | **正常登录** | **200** | 仍可能被拒 |

也就是说这个补丁解决的是「连首页都跳登录」，让后续步骤有页面可操作；结账页是否放行还要看下一轮实测。

## 基准

`session-auth.js` 输入为 `session-timing` 之后的版本（`dda6a636…`）。
