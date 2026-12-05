# 原版核心的生产运行配套

本目录只包含外围部署代码。203 个追踪文件全部按 `4e9bb201cf481d4bcc85da34970fc26c63ab818a` 及 `modules/recharge/codexdaichong/*/manifest.json` 记录的八份精确补丁核验；清单、基准与结果哈希以 `prepare.mjs` 和各自 manifest 为准，当前 `originalFiles` 为 193。归还和选路边界分别见 `docs/RECHARGE_CODE_RETURNS_20261108.md` 和 `docs/RECHARGE_PLAN_ROUTING_20261108.md`。

- `Dockerfile`：从既有固定 Node 24 镜像重新构建，安装原版锁定依赖、Chromium 和按现网状态选择的可选 Python 配套。构建上下文为 `source/`（确定 main 的归档）、`upstream/`（固定原仓库）、`engine/`（未改写原版加两份版本标记）。构建时必须设置 `org.opencontainers.image.revision` 和 `org.id-business.upstream.revision` 标签。
- `entry.mjs`：私有 stdin 依次接收数据库密码、既有桥接密钥、原运行设置 JSON，adapter 额外接收宿主签发的短期网络证明。原版角色启动前全量核验；宿主预检专用库后直接运行原版 server.js，不向原进程预加载监控；adapter 不加载或替换任何原版执行函数。
- `entry.mjs migrate-native-routing` 使用同一私有输入与已核验镜像执行幂等迁移。保留套餐配置与实测记录，新增独立的 `id_recharge_proxy_country_labels` 表及标注审计。执行前须确认原版 `proxy_assets` 表已初始化，并完成入口暂停、空闲核验和加密备份。隔离合成数据库对应 `migrate-canary-routing`，回执为 `per-plan-routing-v3`、4 张表（新增 `id_recharge_proxy_stats` 保存选路滚动统计）。
- `run-recharge.py native <main-sha>`：在独立 bridge 容器运行原版，直连同一受管 MySQL 的私网接口，端口只映射至宿主 `127.0.0.1:44579`。共享内存为 2 GiB，精确挂载私有截图/录像、导出及 data 目录，保留 Python 原路径 /app/data，源码来自确定镜像。
- `run-recharge.py adapter <main-sha>`：外围容器继续使用原 `127.0.0.1:44575` 接入地址，数据库仍为宿主回环；宿主真实 inspect 后签发 30 秒证明，容器不挂载 Docker socket。两个角色使用独立 systemd 服务，adapter 停止不影响原版进程。
- `capture-options.mjs`：只通过私有管道将旧原版及其父进程的白名单配置交给 `systemd-creds encrypt`；有效原生签名设置保留，原设置缺失时派生稳定内存签名值。密钥不出现在 Docker 参数、源码、发布回执或本机备份。
- `snapshot.py` / `seal-backup.mjs`：在服务器项目私有备份目录保存 AES-256-GCM 逻辑备份，绑定正式 SHA。SQL 明文只经过管道，不落盘；独立解密校验只输出字节数和摘要。恢复生产数据必须另行授权。
- `health.mjs`：从本容器子进程读取内存配置，执行只读签名健康检查，仅输出就绪状态。

正式 unit 延用平台加密 credential `independent-mysql-app`、`independent-recharge-bridge`，新增同平台加密的配置快照 `independent-recharge-options`（保存原值，不轮换）。切换前先保留旧容器唯一的截图、录像、导出文件，目标为 `formal/recharge-data/{debug_screenshots,product_files,data}`，权限 `0700`。禁止复制整个旧源码目录或覆盖已有同名文件。

发布沿用现有正式锁和 app 金丝雀流程。先在外围暂停新充值受理，并确认商城 worker 不再领取，再检查原版活动任务、待核对付款和资产锁均为空。构建与隔离金丝雀通过、加密备份验证和媒体保留完成后，停止旧原版、启动新 native，再启动 adapter、同 SHA 网站与商城回读服务。核对真实文件、数据库身份、健康和客户拒绝访问银行卡后再解除临时受理暂停。

第三方代充移除需要同批切换 native、adapter 和网站。切换前在旧版确认第三方在途订单已结清，并核对自有卡池及各套餐线路可用。切换后核对第三方配置和验证码接口均已下线，确认原验码及任务查询接口可用。数据库历史回执继续供对账使用。旧加密运行配置中的第三方轮询参数仍可读入，执行器已无相关消费者。

本次四份补丁的正式切换使用现有 `production-website-release.yml` 的 `include_recharge_core` 选项。传入已通过 quality 的当前 main 完整 SHA。宿主在同一发布锁内准备网站、重建原生镜像并运行合成 MySQL 金丝雀。正式检查通过后暂时关闭商城受理并等现有队列空闲，再按 native、adapter、网站和商城执行器顺序切换。只有读回通过才恢复受理。失败时按原 Actions 和 SSM 回执核对受理与各组件版本。

银行卡套餐配置复用 `app_config`，无需表结构迁移。首次启用前先批量分配旧卡，再开启「仅使用已设置套餐的卡」。设置过的卡始终只用于允许的套餐。发布前在隔离数据库验收同套餐取卡、并发占用、原子导入、版本冲突及同套餐缺卡的未受理回执。

现有商城维护模式和充值码配置不会因部署自动改变。本轮发布不产生测试订单、真实付款或通知，不自动回滚生产。所有命令、镜像和实际回执按确定 main SHA 记录；未确认的步骤不得记为完成。

入口暂停由 `release-gate.py` 精确添加和移除本次 SHA 标记，只挡充值变更请求。Caddy 2.11 起支持信号重载；现网 2.10 且管理 API 关闭时使用同一容器的短暂重启，不升级网关或开放管理 API。重载后必须核对同容器、同镜像、同挂载，以及三个变更路由的固定响应和 `Retry-After`；不能只凭 HTTP 503 判定暂停生效。正式保护记录允许本次网关重启改变启动时间，MySQL 和媒体服务仍要求原容器及启动时间不变。

宿主 native 启动器使用独立 flock 与唯一容器名/端口阻止并发启动；Docker 查询失败直接停止该次启动。数据库只读预检发生在启动前的短生命周期容器中；启动后不再持有数据库监控连接，不因辅助监控断线杀死正在付款的原版进程。服务明确停止仍按原信号退出。

未使用码归还发布另执行 `entry.mjs migrate-native-code-returns`，只创建一张幂等回执附属表。隔离金丝雀先验证新增迁移和与原占用条件更新的八次并发竞争，再允许正式切换；不在生产库创建测试充值码。
