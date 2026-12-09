# 档位回读：点不动就停，绝不用错档位付款

## 问题（本地已复现）

用真实会话在本地跑四个套餐：

| 套餐 | API 建单 | 档位 | 结果 |
|---|---|---|---|
| Pro 200 | ✅ | ✅ 选中 US$200 | 正常 |
| Pro 500 | ✅ | ✅ 选中 US$500 | 正常 |
| **Pro 100** | ✅ | ❌ **点不动** | **页面停在 US$200** |
| Plus | ❌ 400 | — | API 不走这条 |

Pro 100 那单的截图显示 `US$100 标准` 卡片是**灰的（disabled）**，点击后金额仍是 `US$200.00`。三个 radio 的实际状态：

```
index 0 "US$100 标准"        checked=false   ← 灰，点不动
index 1 "US$200 更高使用额度" checked=true
index 2 "US$500 最高使用额度" checked=false
```

**对照原代码**：`verifyProPricingCheckout` 只检查「能不能读出金额」，读得到就放行——于是「想买 100、实际选中 200」会**继续走到付款**，这是真实的资金风险。

## 改动

在金额核对之后加一段**档位回读**：

```js
const tierIndex = { '100': 0, '200': 1, '500': 2 }[String(tier).replace(/\D/g, '')];
if (tierIndex !== undefined) {
  const radios = group.getByRole('radio').filter({ visible: true });
  let checkedIndex = -1;
  for (let i = 0; i < await radios.count(); i += 1) {
    if (await radios.nth(i).isChecked()) { checkedIndex = i; break; }
  }
  if (radioCount >= 3 && checkedIndex !== tierIndex) {
    throw new Error(`结账页选中的档位与目标 Pro ${tier} 不一致（当前: …），已停止开通`);
  }
}
```

规则：

1. Pro 组的档位顺序固定为 **100 / 200 / 500**，用 `isChecked()` 回读实际选中的索引；
2. 索引与目标不符 → **立即停止**，不填卡、不提交；
3. 档位组不足 3 项时（页面改版）跳过索引校验，保留原有金额逻辑。

## 验证

本地已用真实会话确认：Pro 200 / Pro 500 能选中正确档位；Pro 100 因账号侧禁用而点不动——这条保护会让它**明确报错**而不是按 200 付款。

## 基准

线上 `pricing-checkout.js`（`242c8a86…`，Pro 金额诊断之后）。
