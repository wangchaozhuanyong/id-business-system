# 国家/州：点开下拉后直接命中选项

## 现象

任务 `1796804531404-x8ed4uwt27yn`（Pro 200，API 建单成功）在账单地址这一步卡住：

```
✅ 订单创建成功 (session: oaics_014ef8bee03c4f7884...)
✅ 卡号/有效期/CVC 已填写 (单 iframe 多 input)
✅ 街道地址: 45 Elm Street / ✅ 城市: Concord / ✅ 邮编: 03301
⚠️ 选择国家超时（25s）
⚠️ 选择州超时（20s）
⚠️ 账单字段未全部填写: state, country
⚠️ 仍为含税 9990，免税应约 8919.69
❌ 账单税区未生效
```

税区不重算，最终转人工。

## 原因

国家/州是 Stripe 托管页的自定义下拉，**输入框不接受键入**（上次加的键盘快速路径因此无效），而原版的做法是点开下拉后**扫描整张选项列表逐条比对**，国家 25 秒、州 20 秒全部超时。

## 改动

点开下拉后直接按 ARIA 角色取选项：

```js
await field.click({ timeout: 4000 });
await page.waitForTimeout(500);
for (const label of optionLabels) {
  const option = page.getByRole('option', { name: new RegExp(`^${escaped}$`, 'i') }).first();
  if (await option.count() > 0) {
    await option.click({ timeout: 3000 });
    console.log(`  [Stripe] 直接点选国家: ${label}`);
    return true;
  }
}
```

州同理（`stateFullName`、`stateRaw` 依次尝试）。

命中即返回（约 1-2 秒）；没命中才落回原有 `<select>` / 列表 / 键盘兜底路径，行为不变。

## 基准

线上 `stripe-payment.js`（`29117ace…`，容器点击版保存卡切换之后）。
