# 会话 Cookie 完整性：oai-did、_account，以及分块 cookie 的域

## 线上日志暴露的第一层

两次真实任务（`plus` 与 `pro200`）都有这行：

```
[Session] 已注入 2 个 Cookie（session-token 4789 字符）
```

紧接着满屏 `检测到登录页跳转 ... next=%2F`——**连首页都跳登录**。

原因一：`collectCookieSpecs()` 只从顶层读设备指纹，而导入的会话 JSON 把它放在 `statsigContext` 里：

```js
const deviceId = String(sessionData?.deviceId || sessionData?.device_id || sessionData?.['oai-did'] || '').trim();
```

顶层没有 → 空串 → `oai-did` 从未注入。
原因二：`_account` 整份文件里没有任何处设置。

## 补上之后仍然跳登录，于是查到第二层

补上 `oai-did` 和 `_account` 后本地实测：cookie 从 2 个变成 16 个，`oai-did` 和 `_account` 都在，但**首页照样跳登录**。

把 cookie 全部 dump 出来才看见问题：

```
session-token.0 | domain=chatgpt.com  | 3936
session-token.1 | domain=chatgpt.com  | 853
session-token.0 | domain=.chatgpt.com | 3933   ← 站点自己重写的
session-token.1 | domain=.chatgpt.com | 856    ← 站点自己重写的
```

**同一个 token 存在两套分块、两个域。** 浏览器会把同名 cookie 都发出去，服务端拼出来的 token 是坏的，于是判定未登录。

第二套是怎么来的：`toPlaywrightCookie()` 把所有 `__Secure-` 前缀 cookie 都用宿主独占的 `url` 形式写入（domain 为 `chatgpt.com`）。`installChatGptSession()` 内部会开一个校验页访问真实接口，ChatGPT 发现会话后用自己的分块规则（3933）重写——写入的是 `.chatgpt.com`。两个域不同，于是并存。

`__Secure-` 前缀只要求 `secure`，**不要求宿主独占**；要求宿主独占的是 `__Host-`。

## 改动（`session-auth.js`，三处）

1. `deviceId` 也读 `sessionData.statsigContext.deviceId` 与 `sessionJson.statsigContext.deviceId`
2. 新增 `_account`，值取 `sessionData.account.id`
3. `__Secure-` cookie 改用域形式，让站点重写覆盖同一份而不是另建一份：

```js
+    if (name.startsWith('__Host-')) {
+        return { ...base, url: CHATGPT_COOKIE_URL };
+    }
+
+    if (name.startsWith('__Secure-')) {
+        return { ...base, domain: '.chatgpt.com', path: '/' };
+    }
```

## 本地实测（同一份会话 JSON，同一台机器）

| 注入写法 | 分块 cookie | 首页 | 建单 | 结账页 |
|---|---|---|---|---|
| 只注入 session-token 两块（修复前线上） | 2 块 | ❌ 跳登录 | — | — |
| + `oai-did` `_account`，仍用 `url` 形式 | **4 块（两套并存）** | ❌ 跳登录 | 200 | ❌ 跳登录 |
| **+ 域形式 `.chatgpt.com`** | **2 块** | ✅ 登录 | **200 / 2.8 秒** | ✅ **打开** |

结账页实际内容：

```
配置你的套餐  Pro 订阅套餐
选择你的用量级别：MYR 420 标准 / MYR 999.90 更高使用额度 / MYR 2,100 最高使用额度
使用以下方式付款 …
选中 MYR 999.90 后：月付 MYR 925.83 + Service Tax (8%) MYR 74.07 = 今日应付 MYR 999.90
```

三个档位可点，税额与合计自洽。全程未填卡、未提交。

## 为什么安全

- 只影响注入 cookie 的域与取值来源，不改 token 校验、不改登录判定、不改任何充值步骤；
- `_account` 与 `oai-did` 的值都来自客户自己导入的会话 JSON；
- 已有同名 cookie 时不覆盖（`seenNames` 挡住）；
- `__Host-` 前缀仍保持宿主独占的 `url` 形式，符合规范。

## 基准

`session-auth.js` 输入为 `session-timing` 之后的版本（`dda6a636…`）。
