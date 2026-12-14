# inc-336 调研报告 —— attempt 计数跨重启累计: 台账血缘即计数单源(自动/手动共享同一尝试预算)

日期: 2026-12-14
迭代: inc-336
主题: 尝试计数持久累计 —— considerEntry 起点 attempt = 血缘条目数 + 1(sourceId 指向本条目的入账数), 预算耗尽诚实不再排期; 零新增存储(台账血缘天然持久化, inc-331 已落盘)

## 一 问题与动机

- inc-330/331 声明的挂账: 调度 attempt 为内存态, 重启后 resume 从 attempt=1 重新退避 —— 重启即刷新尝试预算, 与 openclaw 死信 attempts 持久累计语义不符。
- openclaw ingress kernel attempts/last_attempt_at 落库(inc-330 取证在案): 尝试计数跨重启累计是死信队列的基本纪律。
- 本方台账血缘(sourceId)已持久化(inc-331): 重投尝试逐次入账 —— 计数单源天然存在, 无需新增调度状态文件。

## 二 活体取证

- 复用 inc-330 归档 .tmp-build-logs/inc330-openclaw-ingress-kernel.ts: attempts 计数随条目落库(recordAttempt 递增 last_attempt_at) —— 累计语义锚点。
- 复用 inc-331 实现事实: AttachDeliveryLedger 落盘 + sourceId 血缘字段(inc-328) —— 计数派生数据源。
- 如实声明: 复用既有取证与实现事实, 未新增 GitHub 抓取。

## 三 行业交叉参照

- openclaw attempts 独立持久列 ↔ 本方血缘条目派生计数: 存储形态不同(本方零新增存储), 语义对齐(跨重启累计/重启后收口进度不清零)。
- openclaw attempts 计全部尝试 ↔ 本方自动/手动重投共享同一预算(血缘不区分来源) —— 语义如实声明: 手动重投也消耗自动预算, 防绕过收口。
- 有界环逐出(100 条)可能裁剪旧血缘 → 计数少计预算放宽 —— 与 openclaw prune 后 attempts 同损, 有界性代价一致(如实声明)。

## 四 设计与实现

1. considerEntry: prior = listEntries 中 sourceId 指向本条目的入账数; prior ≥ attemptCapNow() 诚实不再排期; 排期起点 attempt = prior + 1 —— 退避档位与收口判定天然承接历史进度。
2. fire 续排逻辑零改动: 真实链路每次 resubmit 入账血缘, state.attempt 与 prior 自然同步(state.attempt = prior + 1 恒等)。
3. 单测替身(resubmit 不入账)下 prior 恒 0 → 既有 20 例行为零变化 —— 实现向后兼容由测试面证明。
4. 观测面免费获得: status() 快照 attempt 重启后即为累计值; resume 逐条目经 considerEntry 同判定。

## 五 偏离与如实声明

- 血缘不区分自动/手动来源: 手动重投同样消耗尝试预算(防手动绕过收口的语义选择, openclaw attempts 亦计全部尝试)。
- 有界环逐出裁剪旧血缘时计数少计(预算放宽) —— 与 openclaw prune 同损, 有界性代价一致。
- 内存中在途调度(state.attempt 独立递增)与持久 prior 在异常路径(落盘失败)可能短暂不一致 —— 以台账落盘成功为前提(inc-331 落盘失败非致命已声明), 重启后以血缘为准收敛。

## 六 测试

- tests/unit/attach-auto-retry.test.ts +3 例: prior=2 起点退避档位后移(7200ms 首触发) / prior ≥ 上限诚实不再排期 / prior = 上限-1 末次尝试排期一次失败后收口。
- 定向 attach-auto-retry 23 例全绿(既有 20 例零修正 —— 替身不入账 prior 恒 0 向后兼容证明), 实现面零修正。
- 三道门禁: eslint 改动 2 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7449 passed, 0 failed, 16 skipped, 497 文件, 时长 480.71

## 七 Backlog 增量

- 落盘防抖与原子写; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
