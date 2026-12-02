# 会话设备指纹对齐

## 现象

2026-12-02 的任务 `1796189175997-lash66vxm2n8` 充值成功，但客户在自己电脑上的 ChatGPT 会话被登出。

同样的账号、同样的移动出口 IP，客户之前**手动**用这份 JSON 登录并付款，从来没有掉线。差别不在 IP，而在设备：

| | 手动 | 自动 |
|---|---|---|
| 浏览器 | 客户自己的电脑 | 服务器容器 Chromium |
| UA | 客户的 Chrome 157 | Playwright 自带 Chrome 147 |
| 时区 | Asia/Kuala_Lumpur | 区域配置（如 America/Chicago） |

服务端据此判定为「新设备登录」，付款成功后轮换 session-token 并让原设备失效。

## 改动

`index.js` 在构造任务浏览器上下文时，从 session JSON 的 `statsigContext` 读取导出时的设备信息：

- `userAgent`：使用会话里的 UA（没有再退回真实浏览器 UA）；
- `timezoneId`：按会话 `country` 映射（MY → Asia/Kuala_Lumpur，PH → Asia/Manila，US → America/New_York 等），未知国家退回区域配置；
- `sec-ch-ua` 的版本号跟随实际使用的 UA，避免 UA 与 Client Hints 自相矛盾；
- `locale` 保持区域配置（不动），避免页面切成中文后影响原版选择器。

启动时会打印一行：

```
[Device] 会话设备指纹: UA=Chrome/157, tz=Asia/Kuala_Lumpur
```

## 边界

只改浏览器上下文参数，不动套餐、地区、金额、建单、付款、换卡、重试与提交按钮逻辑；未命中会话信息时行为与之前完全一致。

基准是会话刷新补丁输出 `120a2eb8…`，本补丁输出 `52d669a8…`。
