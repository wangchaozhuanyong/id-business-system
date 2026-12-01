# 结账提速补丁

线上 2026-12-01 的任务 `1796118436933-x1ulkep6x97r` 从开始到付款前用了约 4 分 40 秒，其中两块是纯等待：

1. **Step 5 等待账单地址表单 25 秒**：`waitForBillingFields(page, 25000)` 的选择器没命中当前 OpenAI 结账页的地址控件（`input[autocomplete*="address"]`、`select[name*="country"]` 这类新写法），于是把 25 秒等满，后续 `fillOpenAiBillingDirect` 又重新定位并填写成功。
2. **选择国家/州的定时器未清理**：`Promise.race` 的 `attempt` 已经先返回，25 秒/20 秒的兜底定时器仍在跑，事后打印「选择国家超时（25s）/ 选择州超时（20s）」，把日志和观感都带偏了。

本补丁只改 `stripe-payment.js`：

- `waitForBillingFields` 超时 25 秒 → 8 秒；
- 补上 `input[autocomplete*="address"]`、`input[name*="address" i]`、`select[name*="country" i]`、`select[name*="administrativeArea" i]` 等选择器；
- 国家/州 race 成功后 `clearTimeout`，不再误报超时。

国家的目标固定为 `United States`，州/城市/邮编仍按每次从地址库取到的值动态选择，不写死任何州。付款金额、套餐、地区、换卡、重试、提交按钮等待逻辑均未改动。

基准是 `submit-wait` 补丁输出 `08f1bff1…`，本补丁输出 `277ec41e…`。
