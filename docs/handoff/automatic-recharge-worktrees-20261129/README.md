# 自动充值工作树交接

这批资料来自 24 棵本地工作树。每棵保留自己的 Git 基线，补丁已在该基线的隔离索引中验证可以重建。

仓库公开，交接只包含通过检查的文本源码、测试和文档。截图、日志、运行目录、被标记的内容等仍保存在原工作树。原工作树的运行状态、上游副本和配置由接手方按需要单独核对。

## 在另一台电脑查看

先取回交接分支。

    git fetch origin handoff/automatic-recharge-worktrees-20261129

打开分支中的本目录，按 `manifest.json` 找到目标工作树的 `base` 和补丁。用该基线新建独立工作树。若有 `staged.patch`，先在新工作树使用 `git apply --index` 应用。接着用 `git apply` 应用 `working.patch`。

交接分支用于审阅和接续。每个草稿需按当前代码、已批准的充值范围和测试结果单独处理。

## 草稿列表

| 原工作树 | 基线 | 纳入的文件 | 本地保留项 |
| --- | --- | ---: | ---: |
| `checkout-debug-workspace-20261115` | `f94f02dd` | 39 | 1 |
| `claude-order-history-backfill-20261111` | `6b814597` | 3 | 0 |
| `confirmed-orders-release-ready-20261111` | `5547dd5c` | 39 | 0 |
| `data-integrity-audit-20261113` | `a506d13d` | 26 | 4 |
| `data-integrity-closeout-20261114` | `6c0e3a93` | 19 | 0 |
| `data-integrity-integration-20261114` | `a48c2287` | 19 | 0 |
| `dead-account-material-correction-20261112` | `0c10c700` | 48 | 18 |
| `full-bank-card-display-20261120` | `f54a7390` | 53 | 1 |
| `order-supplement-layout-20261121` | `10515d29` | 87 | 1 |
| `recharge-activity-20261112` | `7c5aa4a9` | 11 | 0 |
| `recharge-card-pool-reuse-20261114` | `01d029e8` | 26 | 10 |
| `recharge-code-plan-single-line-20261119` | `45ba71fb` | 3 | 0 |
| `recharge-invoice-release-20261113` | `4f49095e` | 3 | 0 |
| `recharge-live-progress-20261116` | `38655046` | 7 | 11 |
| `recharge-origin-isolation-20261115` | `38655046` | 4 | 2 |
| `recharge-review-recovery-20261116` | `18ca7897` | 8 | 0 |
| `recharge-support-completion-20261116` | `d584666b` | 17 | 1 |
| `recharge-task-columns-20261116` | `d584666b` | 4 | 1 |
| `recovery-closeout-20261114` | `2b80239d` | 17 | 0 |
| `site-foundation-closeout-20261113` | `350f5081` | 87 | 2 |
| `site-visual-v2-20261113` | `4f49095e` | 29 | 140 |
| `table-action-width-20261112` | `7c5aa4a9` | 14 | 0 |
| `uniform-control-borders-20261113` | `0a033adf` | 35 | 3 |
| `vendure-pro500-20261120` | `f54a7390` | 16 | 1 |
