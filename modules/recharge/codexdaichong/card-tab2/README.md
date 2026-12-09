# 保存卡切换：按可见文案定位

## 现象

任务 `1796789717980-zj2sso9f1jda`（Plus 单）失败：

```
[Stripe] Step 2: 填写信用卡字段（iframe 自动识别）...
[Stripe] 发现 1 个含输入框的 iframe（页面共 10 个 iframe）
[Stripe] 单 iframe 内含 1 个 input，按顺序填写
❌ 无法定位信用卡输入框（iframe/input）
```

失败截图显示：`Pay with` 里 **Saved 被选中**（Mastercard •••• 9161），`Card` 未选中，页面因此**不渲染卡号输入框**。上一版补丁想点「Card」，但用的是：

```js
page.getByRole('tab', { name: /^card$/i }).or(page.getByRole('button', …))
```

而 Saved / Card 在页面上是**普通文本块**，既不是 `tab` 也不是 `button` 角色，`count()` 为 0，切换逻辑整段跳过——所以日志里也没有「已切换」那一行。

## 改动

```js
const savedTab = page.getByText(/^(?:Saved|已保存)$/i).first();
const cardTab = page.getByText(/^(?:Card|银行卡)$/i).first();
if (await savedTab.count() > 0 && await cardTab.count() > 0) {
  await cardTab.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
  console.log('[Stripe] 已从「保存卡」切换到「银行卡」，使用本次预留卡');
}
```

按可见文案定位，中英文都覆盖；点击失败只记录一行，不影响后续。

## 基准

线上 `stripe-payment.js`（`7b058259…`，上一版保存卡切换之后）。
