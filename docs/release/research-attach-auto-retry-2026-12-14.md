# inc-330 调研报告 —— 附件自动重试窗: 指数退避 + kind 终态即停 + in-flight 互斥(openclaw publication-retry 融合等价)

日期: 2026-12-14
迭代: inc-330
主题: 投递失败附件自动重试 —— AttachAutoRetry 调度器(2s 起指数退避, 5 分钟封顶, ±20% 抖动, 尝试上限 5) + 台账入账事件驱动 + 已被血缘取代感知

## 一 问题与动机

- inc-328 重投为纯手动面: 失败附件需用户发现并点击重投 —— openclaw 语义为运行通道默认 5 分钟窗内自动重试, 本方等价能力挂账至此兑现。
- 并发重投重复上传风险(in-flight 互斥挂账)与自动重试同根: 调度器 states 占位天然提供互斥纪律。
- openclaw 死信文案原文: "The running channel retries it within 5 minutes by default (longer if configured)" —— 5 分钟为本方延迟封顶等价锚点。

## 二 活体取证

- .tmp-build-logs/inc330-openclaw-publication-retry.ts(5728B, src/gateway/openclaw-id/publication-retry.ts):
  · PUBLICATION_RETRY_INITIAL_MS=2000 / PUBLICATION_RETRY_MAX_MS=5*60000 —— 初始与封顶锚点。
  · delayFor(n)=min(max, initial*2^(n-1)) * (0.8+0.2*random) —— 指数退避 + ±20% 抖动防同步风暴。
  · running/rerun 互斥: 执行中再触发不并发, 收敛后按需再跑。
  · outcome.retryable 门控: 可重试才续排; 拒绝态(不可重试)保持 pending 不空转。
  · timer.unref() 不阻止进程退出; nextRetryAt() 可观测。
- .tmp-build-logs/inc330-openclaw-ingress-kernel.ts(20045B): attempts/last_attempt_at 计数面(重投审计字段), 定时调度不在 kernel —— 与本方台账/调度器分层一致。
- 检索归档: inc330-search-next-retry(3 命中) / inc330-search-retry-ingress(0) / inc330-search-ingress-queue(68)。

## 三 行业交叉参照

- openclaw delayFor 公式 ↔ 本方逐字同构(初始 2s/封顶 5min/±20% 抖动)。
- openclaw retryable 门控 ↔ 本方 kind 门控: upload-failed/upload-partial 续排; resubmitted/not-found/nothing-to-resubmit/no-upload-surface 终态即停 —— 语义对齐但判据不同(见偏离声明)。
- openclaw running/rerun ↔ 本方 states 占位互斥: 同条目排期内/执行中不重复排期; 重投入账事件回环由占位吸收(简化: 无 rerun 补跑, 后续入账事件自然再驱动, 如实声明)。

## 四 设计与实现

1. 新模块 electron/channel/AttachAutoRetry.ts: createAttachAutoRetry({ resubmit, getEntry, listEntries, 可注入 random/延迟参数 }) → { consider(id), stop(), pending() }。纯依赖注入, 单测假定时器 + 确定性随机全驱动。
2. 已被取代感知: 排期前扫描台账血缘(sourceId 指向本条目且逐路径全部成功) → 手动重投成功后自动让位, 不重复上传。
3. channel.ts 接线: 惰性单例(首个入账事件到达才构建, 构造期零 bootstrap 绑定求值 —— inc-328 教训纪律) + inc-329 事件桥订阅内驱动 consider(投递/重投入账同源事件面复用, 无新增 wire)。
4. 无新增 IPC invoke 通道(调度器为进程内面; pending()/nextRetryAt 观测面挂账 UI 迭代) —— 三处计数守卫不动。

## 五 偏离与如实声明

- openclaw 以 outcome.retryable 区分可重试/拒绝; 本方上传结果无 retryable 标志 —— 以尝试上限 ATTACH_RETRY_MAX_ATTEMPTS=5 诚实收口(累计排期约 55.8s, 均在 5 分钟窗内), 避免对永久性失败(文件已删/根外路径)无限重试。
- openclaw rerun 补跑(执行中再触发收敛后再跑一轮)简化为占位互斥跳过 —— 后续入账事件自然再驱动, 不丢语义只丢即时性(如实声明)。
- 自动重试为进程内默认开启行为(与 openclaw 同), 无 UI 开关(挂账); stop() 提供进程级清理面。
- 台账仍内存面: 重启后排期与条目同逝(持久化挂账)。

## 六 测试

- tests/unit/attach-auto-retry.test.ts 新文件 7 例: 首延迟 1800ms 触发一次成功即停 / 连续失败指数退避加倍(1800→3600→7200→14400→28800)达上限收口 / 终态 kind 一次即停 / 已被血缘取代不自动重试 / in-flight 互斥重复 consider 不重复排期 / stop 清空 / 全成功缺位空 id 不排期。
- 定向 5 文件 213 例全绿(新模块 + 台账 + 三 IPC 守卫), 实现面零修正。
- 三道门禁: eslint 改动 4 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7428 passed, 0 failed, 16 skipped, 497 文件, 时长 479.22s

## 七 Backlog 增量

- 台账持久化; 自动重试 UI 开关与 pending/nextRetryAt 观测面板; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 落盘防抖; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
