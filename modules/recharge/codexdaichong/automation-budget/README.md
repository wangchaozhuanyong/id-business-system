# 自动化总预算补丁（automation-budget）

在 checkout-first-pass 之后追加：

- `index.js`：worker 启动时设 `globalThis.__AUTOMATION_DEADLINE__ = Date.now() + AUTOMATION_BUDGET_MS(默认 180000)`。
- `stripe-payment.js`：
  - 新增 `remainingAutomationBudget()` / `automationTimeout(fallback)`；
  - 选区、税区、账单标题、提交按钮等步骤等待改为 `automationTimeout(...)`（已设总预算时用剩余时间，未设时回退原上限）；
  - 账单总预算由固定 15000ms 改为 `automationTimeout(15000)`；
  - 人工确认 `authorizeSubmit` 等待期间暂停总预算（返回后把等待时长加回截止时间）。
