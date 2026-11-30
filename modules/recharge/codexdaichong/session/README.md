# 会话刷新与账号串行补丁（线上自动代充）

基准：锁定版本 `4e9bb201cf481d4bcc85da34970fc26c63ab818a`。
应用顺序在六份既有补丁之后（payment-approval 之后）。

- `session-auth.js` 输入为 `plus-trial` 补丁后的 `3f6ff7860098b80ece01cc758996ecb815102437`；
- `server.js` 输入为 `payment-approval` 补丁后的 `e055fc4b4f44aa9a0fb9676901b7f0726c6d8850`；
- `mysql-store.js` 输入为 `card-plans` 补丁后的 `4347510ba6c4182a8c3e6b879e91d350fa91204c`；
- `index.js` 未被前序补丁修改，输入为原版 `aee01415ac2600951e9f7825690447929dca193e`。

## 解决什么

线上自动代充「JSON 点进去是登录状态，操作一会儿自动登出」。

原实现在两层把 `/api/auth/session` 固定成导入时的快照：

- Playwright `context.route` 直接 `fulfill` 本地 JSON；
- 页面 `window.fetch` 补丁无条件返回同一份快照。

结果是服务端刚签发的新 `accessToken` 从未被采用，页面一直用导出时的旧 token；
旧 token 到期后页面内任何鉴权请求返回 401，ChatGPT 前端自行登出，表现为“操作后自动登出”。
另外所有 chatgpt.com 请求都被强制写入旧 `Authorization`，包括 Stripe 托管页。

同时，每次任务都新建 context 且不保存会话，ChatGPT 轮换后的 Cookie 随进程丢弃，
下一次任务继续用数据库里的旧 JSON，必然“一操作就掉”。

## 改了什么

### `session-auth.js`

1. `verifyRealSessionApi` 通过后，采用响应里的 `accessToken`、`user`、`expires`。
2. 删除 `/api/auth/session`、`/api/auth/csrf` 的 `route.fulfill`；
   页面 `fetch` 先走真实请求，失败才回退到导入快照（Cookie 完全失效时仍能看到登录壳）。
3. `Authorization` 只在请求本身没有该头时补充，且不再注入 `pay.openai.com`。
4. Cookie 注入、分块规则、登录跳转守卫保持原样。

### `index.js`

5. 在 `finally` 关闭 context 之前调用 `persistRefreshedSession(store, process.env.JOB_KEY, context, sessionData)`；
   回读 `storageState()`，只保留 `chatgpt.com` 域 Cookie，按 NextAuth 规则拼回 `sessionToken`，
   写入当前任务的 `task_logs.session_payload`。失败或没有 `JOB_KEY` 时静默跳过，不改变任务结果。

回写逻辑放在 `../session-writeback.cjs`，由 manifest 的 `implementationSha256` 单独核验。

### `server.js` / `mysql-store.js`

6. 账号串行分两层：进程内串行器 `../account-serializer.cjs`（manifest 的 `serializerSha256` 核验）+ 数据库锁表。
   同一 `accountKey`（账号 ID 优先，否则邮箱）同时只允许一个自动充值任务。
7. `mysql-store.js` 在 `ensureReady()` 中幂等创建：

   ```sql
   CREATE TABLE IF NOT EXISTS activation_account_locks (
     account_key VARCHAR(255) NOT NULL PRIMARY KEY,
     job_key VARCHAR(64) NOT NULL,
     acquired_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
     expires_at TIMESTAMP NOT NULL,
     KEY idx_activation_account_lock_expiry (expires_at)
   )
   ```

8. `handleActivationRequest` 在占用 CDK 之前依次抢占进程内位置和数据库锁；任一被占用都返回 409
   `account_task_running`，不创建任务、不占用 CDK、不发起付款。数据库锁不可用（表未建或连接失败）时
   记录警告并回退为进程内串行，不阻断业务。
9. 任务创建后把占位 `pending:<uuid>` 换成正式 `jobKey`；`finally` 按 `jobKey` 释放两层锁，
   迟到的旧任务不能释放新任务的占用。数据库锁带 45 分钟 TTL，崩溃遗留的锁会在到期后被下一次抢占回收。

## 验证

- `node --test test/codexdaichong-session-writeback.test.mjs`
- `node --test test/codexdaichong-account-serializer.test.mjs`
- `node --test test/codexdaichong-upstream-parity.test.mjs`（Linux CI，含锁表 SQL 断言）
- 本地补丁链（依次应用 8 份补丁）结果：
  `session-auth.js` = `41385d536c66abae16e4f4725ddbf308e74160ba`，
  `index.js` = `120a2eb8859f2981d5be435e409f9a7751d6564b`，
  `mysql-store.js` = `02f0c2d99acbd6b83000f54b2ac4ec6f607c4fc2`，
  `server.js` = `0cd82554e6a43e0593cd0daeb39a0e9c24a25bf0`。

数据库锁的真实并发、过期回收与迁移只在受管 MySQL 金丝雀验证；本机不启动数据库。
