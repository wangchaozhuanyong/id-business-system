# 保存卡切换：点卡片容器并回读输入框

## 现象

任务 `1796795384677-8s7oudk53wtm`（Plus 单）仍然失败：

```
[Stripe] Step 2: 填写信用卡字段（iframe 自动识别）...
[Stripe] 发现 1 个含输入框的 iframe（页面共 12 个 iframe）
[Stripe] 单 iframe 内含 1 个 input，按顺序填写
❌ 无法定位信用卡输入框（iframe/input）
```

而且日志里**没有**「已切换」那一行——说明切换分支根本没进去，或者点了没效果。

## 原因

上一版按可见文案点了 `Card` 文本本身：

```js
await cardTab.click();   // getByText('Card').first()
```

页面上是一个**卡片容器**（图标 + 标题 + 边框），点里面的纯文本不一定冒泡到可点击区域，所以页面状态没变，Stripe 依然停在 Saved，卡号输入框不渲染。

## 改动

```js
const cardBox = cardTab.locator('xpath=..');                       // 卡片容器
const boxClicked = await cardBox.click({ timeout: 4000 })
  .then(() => true).catch(() => false);
if (!boxClicked) await cardTab.click({ timeout: 4000 }).catch(() => {});
await page.waitForTimeout(900);
const cardInputs = await page
  .locator('input[autocomplete="cc-number"], input[name="cardnumber"], input[aria-label*="card" i]')
  .count().catch(() => 0);
console.log(`[Stripe] 已尝试切到「银行卡」（容器点击=${boxClicked}，卡号输入框=${cardInputs} 个）`);
```

关键点：

1. **先点容器**（可点击区域），失败才点文本；
2. **回读卡号输入框数量**并打进日志——这是判断「切换是否真的生效」的唯一可靠信号，下次一看数字就知道成没成。

## 基准

线上 `stripe-payment.js`（`6a6ca381…`，按文案点击的上一版）。
