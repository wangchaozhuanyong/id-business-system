# 合并卡输入框：一个 input 也要能填

## 现象

Plus 单（`1796826782488`）走 UI 定价页进入结账页后失败：

```
[Stripe] Step 2: 填写信用卡字段（iframe 自动识别）...
[Stripe] 发现 1 个含输入框的 iframe（页面共 10 个 iframe）
[Stripe] 单 iframe 内含 1 个 input，按顺序填写
❌ 无法定位信用卡输入框（iframe/input）
```

同一个账号的 Pro 单（API 建单）是：

```
[Stripe] ✅ 卡号/有效期/CVC 已填写 (单 iframe 多 input)
```

## 原因

原版只处理两种情况：

1. **≥3 个含 input 的 iframe** → 分别填卡号 / 有效期 / CVC；
2. **单个 iframe 内 ≥3 个 input** → 按顺序填。

而 Plus 的 UI 结账页用的是 **Stripe 合并卡输入框**：**一个 iframe、一个 input**，卡号、有效期、CVC 都在同一个输入框里分段输入。`count === 1` 落到了回退分支，回退也找不到独立字段，于是判定「无法定位」。

## 改动

在 `count >= 3` 之后补一个分支：

```js
if (count === 1) {
  const single = inputs.first();
  await single.click();
  await single.fill('').catch(() => {});
  await single.pressSequentially(cardNumber, { delay: 60 });
  await single.pressSequentially(cardExpiry, { delay: 60 });
  await single.pressSequentially(cardCvc, { delay: 60 });
  console.log('[Stripe] ✅ 合并卡输入框已填写（卡号+有效期+CVC 同一框）');
  return { ok: true };
}
```

Stripe 的合并框会自动格式化并跳段，连续键入即可；失败时仍走原有回退路径（frame 扫描），行为不变。

## 基准

线上 `stripe-payment.js`（`a7840655…`，国家/州选项点击之后）。
