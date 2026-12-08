# 订阅探测：放宽 Plus 卡片匹配

## 现象

第一次探测上线后，四单里只有一行有效数据：

```
[PlanProbe] {"accountPlan":"plus","offerPlus":false,"crossedPrices":0,"plusText":""}
```

`accountPlan` 正常（PLUS 号返回 `plus`），但 `plusText` 是空、`crossedPrices` 是 0——说明**没定位到 Plus 卡片**。

## 原因

原来的选择器要求卡片里有一行**恰好等于** `Plus`：

```js
.filter({ hasText: /^Plus$/m })
```

真实页面的标题是「Plus 限时」（截图里也带「⏱ 限时」徽标），整行精确匹配命中不了，`innerText()` 拿到空串。

## 改动

```js
.filter({ hasText: /\bPlus\b/ })
.filter({ has: page.locator('button') })
.filter({ hasNotText: /\bPro\b/ })
```

- 改成包含匹配；
- 保留「卡片内要有按钮」这一条，避免匹配到顶部导航；
- 用 `hasNotText: /\bPro\b/` 把 Pro 卡片排除（Pro 卡里也常出现 "Plus" 字样）。

其余逻辑（`accountPlan` 读取、`crossedPrices` 计数、`offerPlus` 判定）不变。

## 基准

线上 `index.js`（`06a07caa…`，只读探测首次上线之后）。
