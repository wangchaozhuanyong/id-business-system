# 会话校验回退：`/api/auth/session` 返回 {} 时不再判死

## 现象

线上 API 建单每次都失败，`CHECKOUT_API_RESULT` 固定为：

```json
{"phase":"session-check","httpStatus":200,"code":"SESSION_INVALID",
 "message":"真实会话未返回有效用户信息","requestId":"...-MNL","latencyMs":1346}
```

`httpStatus` 是 200，说明请求通了；失败原因是响应里没有 `user`。

## 实测

本地用同一份 Session（`expires` 到 2027-03-11、首页 `loggedIn: true`、`#pricing` 弹窗正常渲染）验证：

```
rawSession:            {"status":200,"len":2,"body":"{}"}
readCheckoutSession:   SESSION_INVALID   ← 旧代码
```

**ChatGPT 的 `/api/auth/session` 对这类会话只回 `{}`**，与账号、代理、地区都无关。旧代码硬性要求 `data.user`，于是 API 建单在任何账号上都不可能成功，只能回退 UI。

## 改动

`checkout-api-session.js` 里，`data.user` 缺失时不再直接判死，而是**回退到导入凭据**：

```js
if (!data || typeof data !== 'object' || Array.isArray(data) || !data.user || ...) {
    const fallbackToken = String(accessToken || '').trim();
    const snapshotUser = sessionData && typeof sessionData === 'object' ? sessionData.user : null;
    if (!fallbackToken || !snapshotUser || ...) fail('SESSION_INVALID', '真实会话未返回有效用户信息');
    const snapshotError = validateFreshToken(fallbackToken, sessionData);
    if (snapshotError) fail(snapshotError, ...);   // 过期/格式无效仍然报错
    console.log('[Session] /api/auth/session 未返回用户，回退导入凭据继续建单');
    return { accessToken: fallbackToken, user: snapshotUser, source: 'snapshot' };
}
```

保留的约束：

- 真实接口一旦返回可用 `user`，仍走真实分支（优先使用服务端轮换后的令牌）；
- 回退时**仍校验**导入的 `accessToken` 未过期、格式正确；
- 导入凭据也缺失或过期时，照旧抛 `SESSION_INVALID` / `SESSION_TOKEN_EXPIRED`，不会静默继续。

## 本地验证

```
[Session] /api/auth/session 未返回用户，回退导入凭据继续建单
readCheckoutSession: { ok: true, source: "snapshot", accessTokenSame: true, userEmail: "nfo33ar@icloud.com" }

API 建单（本地 MY 出口 + country=MY + currency=MYR）:
  status: 200
  checkout_session_id: oaics_ebe406403964481db06a9cc1598955be
```

## 基准

`checkout-api-session.js` 上游原版（无既有补丁修改），sha256 `23aabc18…`。
