# inc-331 调研报告 —— 附件投递台账持久化: 入账落盘 + 启动恢复 + 5 分钟窗自动重试续投(openclaw 死信持久化纪律融合等价)

日期: 2026-12-14
迭代: inc-331
主题: 台账从内存面升级为持久化面 —— 入账即落盘 userData/attach-delivery-ledger.json + 启动加载(损坏/畸形诚实过滤) + 调度器 resume() 启动恢复窗内条目

## 一 问题与动机

- inc-327~330 台账/重投/自动重试均为内存面: 重启后投递历史与血缘全部同逝, UI 面板空态 —— openclaw 死信队列 sqlite 持久化, 重启后继续可查可重试。
- openclaw 死信文案语义: 运行通道重启后仍会在窗内继续重试持久化的失败事件 —— 本方等价能力挂账至此兑现。
- 附件重投载荷为本地文件引用: 恢复重投仍需文件存在, 缺位由 FileTransferManager 既有检查面诚实回报(不双重口径)。

## 二 活体取证

- 复用 inc-327 归档 .tmp-build-logs/inc327-openclaw-dead-letters.ts: 死信条目含 attempts/failedAt 持久字段(重启后可见可解释) —— 本方台账条目本就含 atMs/outcomes/sourceId, 持久化即对齐。
- 复用 inc-330 归档 .tmp-build-logs/inc330-openclaw-publication-retry.ts: resume() 语义(重启/启动后 pending 即续跑) —— 本方 resume(entries, now) 窗内续投等价。
- 复用 inc-330 归档 inc330-openclaw-ingress-kernel.ts: attempts/last_attempt_at 落库计数面(kernel 持有队列状态而非内存类) —— 持久化分层依据。
- 仓库内既有落盘纪律: IMPermissionManager(storePath = userData/im-permissions.json; mkdirSync recursive + writeFileSync; load try/catch warn 从空开始) —— 本方逐段同构。
- 如实声明: 本轮复用前三迭代归档 + 仓库内既有模式, 未新增 GitHub 抓取(主题为本方既有能力持久化, 参照物已取证在案)。

## 三 行业交叉参照

- openclaw ingress 队列 sqlite 持久化 ↔ 本方 JSON 有界环落盘: 形态不同(100 条有界台账无需数据库), 语义对齐(重启可查/可重试)。
- openclaw 死信 attempts 跨重启累计 ↔ 本方 attempt 计数为调度器内存态, 重启后 resume 从 attempt=1 重新退避(如实声明: 窗内语义已覆盖, 累计计数挂账)。
- IMPermissionManager 落盘纪律 ↔ 本方逐段同构(hasHost 守卫为本方新增: 宿主未注入退化纯内存, 单测面零污染)。

## 四 设计与实现

1. AttachDeliveryLedger: record() 逐出后同步 persist()(有界环整表写); clear() 同步清盘; 构造期 loadFromDisk() —— 无宿主/缺位静默, 损坏 warn 从空, 畸形条目逐条 sanitize 过滤(缺关键键/类型不符诚实丢弃); seq 以加载条数复位降低 id 碰撞。
2. AttachAutoRetry.resume(entries, now): 窗内(now-atMs ≤ maxDelayMs=5min)失败条目重新入自动重试窗, 已被血缘成功取代者同纪律跳过; 返回排期数(观测面)。
3. channel.ts 注册尾部恢复桥: resume(台账.list()) —— 启动时窗内条目续投; 异常非致命不影响 IPC 注册与活桥订阅。
4. 单测纪律: 台账测试注入 mkdtemp 临时宿主(setHost)真实驱动落盘面; 无宿主测试面(其余 490+ 文件)自动 no-op 零污染。无新增 IPC invoke 通道(305 不动)。

## 五 偏离与如实声明

- openclaw attempt 计数跨重启累计; 本方调度 attempt 为内存态, resume 后从 attempt=1 重新退避(5 分钟窗语义下影响可忽略, 挂账)。
- 落盘为同步 writeFileSync(IMPermissionManager 同纪律): 台账有界 100 条体量小, 防抖/原子写挂账 backlog。
- 损坏文件不备份不删除: warn 后从空开始, 下次入账覆盖为健康文件(openclaw/本仓库既有先例一致)。
- 超窗(>5 分钟)持久化条目不自动重试: 手动重投面仍可处置, 诚实声明于 resume 注释。
- 自动重试排期本身仍内存面(重启丢排期, 由恢复桥重建) —— 与 openclaw 运行态一致。

## 六 测试

- tests/unit/attach-delivery-ledger.test.ts +5 例: record 落盘新实例恢复(含 sourceId 血缘) / 有界环逐出同步落盘 / 损坏文件诚实从空 / 畸形条目逐条过滤 / clear 同步清盘; beforeEach 注入 mkdtemp 宿主 + 单例复位走真实加载路径。
- tests/unit/attach-auto-retry.test.ts +2 例: resume 窗内条目重新入窗超窗跳过 / 已被血缘成功条目 resume 不让重试。
- 定向: 台账/调度/投递 3 文件 39 例 + 三 IPC 守卫 189 例全绿, 实现面零修正。
- 三道门禁: eslint 改动 5 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7435 passed, 0 failed, 16 skipped, 497 文件, 时长 480.44s

## 七 Backlog 增量

- 自动重试 UI 开关与 pending/nextRetryAt 观测面板; attempt 计数跨重启累计; 落盘防抖与原子写; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
