# 充值成功后自动关闭自动续费

## 需求

2026-12-07 用户确认：**所有套餐**在自动充值成功后都要关闭自动续费，默认全部「到期不续」。取消后订阅仍有效到本周期结束，不影响客户已购买的时长。

## 现状

原版已经有取消接口，但只在后台「续费管理」页面由管理员手动点击时才会调用：

```js
// subscription-check.js
const CANCEL_SUBSCRIPTION_URL = 'https://chatgpt.com/backend-api/subscriptions/cancel';
async function cancelAutoRenew(accessToken, options) { … }
```

自动充值任务成功之后不会去关，客户到期会被 OpenAI 自动扣款。

## 改动

`server.js` 的总任务完成分支，在 `finalStatus === 'success'` 之后新增：

```js
if (finalStatus === 'success') {
  try {
    const sessionRow = await store.getSessionByJobKey(task.jobKey);
    const sessionToken = sessionRow?.session_payload ? normalizeSessionToken(sessionRow.session_payload) : '';
    if (sessionToken) {
      const cancelResult = await cancelAutoRenew(sessionToken, {});
      console.log(cancelResult.ok
        ? '[AutoCancel] 充值成功后已关闭自动续费（到期不续）'
        : `[AutoCancel] 关闭自动续费失败：${cancelResult.error || '未知原因'}`);
    } else {
      console.log('[AutoCancel] 未找到可用会话，跳过关闭自动续费');
    }
  } catch (error) {
    console.log(`[AutoCancel] 关闭自动续费异常：${error.message}`);
  }
}
```

行为约定：

- 用本次任务的 `session_payload`（会话回写后的最新会话），不额外读取客户资料；
- 取消失败**不影响任务结果**，只写一行 `[AutoCancel]` 日志；
- 只调原版 `cancelAutoRenew`，不新增外部接口、不改付款、换卡、重试、订阅核验。

## 基准

本补丁的基准是线上运行中的 `server.js`（`0cd82554…`，即会话刷新补丁之后的真实文件），不是链式重放的结果——`returns` 补丁含零上下文 hunk，在本地与 CI 重放都会错位。补丁只插入 19 行，其余内容逐字节不变。
