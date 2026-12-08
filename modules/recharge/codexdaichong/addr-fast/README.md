# 账单国家/州快速选择

## 现象

API 建单成功之后（任务 `1796709126714-2xeb9wj856bt`），结账页的国家和州选不上：

```
[Stripe] 选择国家超时（25s），继续填后续字段
[Stripe] 选择州超时（20s），继续后续步骤
[Stripe] ⚠️ 账单字段未全部填写: state, country
[Stripe] ⚠️ 仍为含税 9990，免税应约 8919.69
```

失败截图显示：Country or region 仍是 `Philippines`，Province 为空，邮编 99503 被判 `Your postal code is invalid.`——美国邮编配菲律宾国家，必然无效，税区也就不会重算。

## 原因

API 建单后的页面是 Stripe 托管 Checkout，国家和州是**自定义 combobox**。原版先找 `<select>`、再走 combobox 列表点选，列表渲染慢，整段 25s/20s 超时后被 race 截断，键盘兜底根本没轮到执行。

## 改动

在两个函数里把**键盘路径提到最前**（找到字段后立刻试）：

1. 点击控件 → 键入 `United States` / 州全名 → 等 700ms → `ArrowDown` + 回车；
2. 国家用 `getCurrentBillingCountryValue()` 回读确认（`US` 或 `United States`），州用选中项确认；
3. 成功即返回（约 2 秒）；失败才落回原来的 `<select>` / 列表 / 键盘兜底路径，行为不变。

## 效果

- 国家、州能真正选上 → 邮编有效 → 税区重算成免税价；
- 原来 25s + 20s 的超时被快速路径取代，地址阶段从 132 秒回到十几秒。

## 基准

线上 `stripe-payment.js`（`277ec41e…`，结账提速补丁之后），补丁只新增两段快速路径，原有逻辑与超时都保留。
