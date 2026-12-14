# 国家/州：选中并回读确认，重新定位后再选州

## 现象

任务 `1796804531404-x8ed4uwt27yn`（Pro 200，API 建单成功）在账单地址这一步卡住：

```
✅ 订单创建成功 (session: oaics_014ef8bee03c4f7884...)
```

之后一直停住，最后落到「无法将定价页切换到目标地区」。

## 原因

原来的做法是「找到国家控件 → 点开下拉 → 命中选项就往下走」，有两个缺口：

1. **选完国家后没有回读确认**。下拉点了、选项也点了，但控件实际可能没提交值（点击未提交、弹层被重绘、值被页面重置），流程却当作已选中继续往下。
2. **选了国家后仍用旧控件操作州**。国家的切换会让页面重建州控件（原生 select 换选项集，或整块 DOM 替换），继续操作切换前的旧句柄等于对着已脱离文档的元素点击。

## 改法

`stripe-payment.js` 里把「选国家/州」改成带确认的两步：

```js
async function selectBillingRegions(page, address, deadline) {
    const country = await selectBillingRegion(page, 'country', BILLING_COUNTRY_ALIASES, deadline);
    if (!country) return 'country';
    // Selecting the country can replace the state field. Re-discover it under the same billing form.
    const scope = await billingRegionScope(country);
    const stateAliases = [normalizeStateFullName(address.state), address.state];
    return await selectBillingRegion(page, 'state', stateAliases, deadline, scope) ? null : 'state';
}
```

要点：

- **每轮循环都重新定位控件**，不缓存句柄；
- 选中后**回读控件真实值**，与别名比对，`matches` 为真才算成功；
- 州控件的查找范围限定在**同一个 `<form>`** 内（`billingRegionScope`），避免拿到同一帧里别的 listbox；
- 原生 `select` 走 `selectOption`；自定义下拉走控件关联的 popup（`aria-controls` / `aria-owns` / `aria-activedescendant`），既支持同帧也支持 iframe 内的弹层；
- 所有操作前都检查 `Date.now() < deadline`，**超时后不再点任何东西**；
- 失败时返回具体字段名，调用方直接报 `账单地址未完整填写 (缺失: country)` 或 `(缺失: state)`。

校验环节也补了一道：免税金额达标后仍要再读一次国家/州，**被页面重置的地址不能通过**：

```js
const region = await readBillingRegionStatus(page, address);
if (region.country && region.state) return retry;
const missing = region.country ? 'state' : 'country';
return { ok: false, due: retry.due, error: `账单地址未完整填写 (缺失: ${missing})` };
```

`fillOpenAiCheckoutBilling` 返回的 `filled` 对象不再自报 `country`/`state`，改为由 `readBillingRegionStatus` 实际回读得出，避免「点过就算填过」。

## 验证

`test/recharge-billing-region.browser.mjs`（9 项，离线，无真实站点）：

| 用例 | 覆盖点 |
|---|---|
| native state is found after country replaces its choices | 换国后州控件被重建仍能选到 |
| custom selectors use the associated popup in the control frame | iframe 内自定义下拉用关联弹层 |
| a timed-out picker does not click an option that appears afterward | 超时后迟到的选项不再被点击 |
| clicking an option without committing its value does not count as selection | 点击未提交不算选中 |
| typeahead text and a conflicting submitted value do not pass readback | 键入文本与冲突值都不算通过回读 |
| a listbox elsewhere in the same frame is not a fallback for the billing field | 同帧其它 listbox 不被当作账单控件 |
| country and state from different frames cannot satisfy one address | 跨帧拼凑不算完整 |
| a neighboring form cannot supply the missing billing state | 相邻表单不能补州 |
| a state reset after text filling cannot pass verification or reach the amount guard | 填完文本后被重置的州不能过校验 |

两个成功用例耗时约 0.7 秒。

该用例已登记在 `test/check-ui-contract.mjs` 的 `browsers` 列表，随 `npm` 之外的离线检查一起运行。

## 真实页面待确认

离线用例构造的是已知形态。真实 Pro 200 页面在切换到 PH 后，州控件的标签可能变成 Province 之类，需要实测确认 `normalizeStateFullName` + 州代码/全名的别名集合能命中。
