# 调研: replyToMode 全集与显式回复参照治理(inc-284)

日期: 2026-12-13. 主题: 回复线程化策略全集融合 —— openclaw replyToMode off|first|all|batched 全集接受 + 单次语义折叠如实声明 + IPC channel:send 显式回复参照治理(off 同剥离), 并修复消息查看器快速回复参照断链(内部 UUID 误用 + handler 静默丢弃).

## 一、问题与动机

- inc-258 落地 replyToMode 治理面后仅收 off|all 二值: openclaw 文档全集 off|first|all|batched 中 first/batched 被归一拒收(未知值回落缺省 all), 配置面不完整 —— 外部配置携 first/batched 时被静默改写, 与上游文档面不一致.
- 消息查看器快速回复存在双端断链: 渲染层经 channel:send 携带 replyToId, 但传的是本地存储内部 UUID(randomUUID, 平台不可解析); 主进程 handler 声明该字段但不消费(静默丢弃) —— 引用回复体验名存实亡.
- openclaw 纪律: replyToMode off 亦禁用显式出站回复参照(含 [[reply_to_*]] 手动标签) —— 显式与自动参照同受治理, 无治理盲区.
- 目标: 全集接受(配置面忠实) + 单次语义折叠如实声明 + IPC 显式参照治理接线(含断链修复), 使回复参照治理面与上游文档面对齐.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc284-*)

1. docs/channels/slack/threads-and-sessions.md(12538B): channels.slack.replyToMode 全集 off|first|all|batched, Slack 域缺省 off; channels.slack.channels.<id>.replyToMode 每通道覆盖; replyToModeByChatType 每 direct|group|channel; 遗留回落 channels.slack.dm.replyToMode; off 禁用可选出站回复线程化含显式 [[reply_to_*]] 标签(显式参照同受治理的直接证据).
2. src/auto-reply/reply/reply-reply-reference.ts(1181B): isSingleUseReplyToMode(mode) = first | batched; createReplyReferencePlanner —— off 返回 undefined; 单次模式且 hasReplied 返回 undefined(同投递周期后续回复抑制参照); peek/use/markSent 规划器面(多载荷回合单次语义的消费方).
3. extensions/slack/src/action-threading.ts(1796B): resolveSlackAutoThreadId —— mode off 不线程化; all 携带当前线程; 单次模式且已回复不携带. resolveSlackThreadTsFromContext —— 显式 threadTs 优先, suppressImplicitThread 可抑制隐式线程化(发送端治理纪律).
4. extensions/slack/src/threading.ts(1122B) + src/config/types.ts slack 段(3766B): 入站线程判定(isThreadReply)与通道/账号两层 replyToMode 配置面(replyToModeByChatType 按 chat-type).
5. src/infra/outbound/reply-policy.ts(2926B, 归档名 inc284-openclaw-src-infra-outbound-reply-policy.ts): normalizeOutboundReplyFacts 显式直通 + createReplyToDeliveryPolicy(显式 replyToId 优先 -> 隐式回落 -> 消费清除) —— 显式参照优先序与消费纪律.

## 三、行业交叉参照

- 回复线程化是各 IM 平台机器人的共同配置面: 线程内回复 vs 顶层回复影响通知强度与会话组织(Slack thread_ts / Discord reply reference / Telegram reply_parameters / 飞书 reply 端点).
- 单次使用模式(first/batched)服务多载荷回合: 一个回合多条出站时仅首条携带参照, 避免每条都钉线程. 本项目每事件单回复(一次 handle = 一条出站), 每回合唯一回复即首个回复 —— 单次与 all 可观测等价, 为结构性折叠而非功能缺失.
- 显式参照同受治理(off 亦剥离显式标签)是上游一致纪律: 治理面以通道策略为准, 不因显式意图豁免 —— 本项目 IPC 快速回复接线同此纪律.
- 手动回复标签([[reply_to_current]] / [[reply_to:<id>]])为 agent 输出侧的参照重定向面 —— 本项目回复生成器暂无标签消费面, 如实挂 backlog(不编造).

## 四、设计与实现

- ReplyToMode.ts: ReplyToMode 类型扩为全集 off|first|all|batched; normalizeReplyToMode 收全集(未知值仍诚实回落); 新增 isSingleUseReplyToMode(first|batched, 语义预留面); resolveReplyToMode 优先序不变(每 chat-type ?? 通道级 ?? all), 主动发送无 conversationType 时每 chat-type 覆盖不适用.
- IMConfigStore: replyToMode / replyToModeByChatType 字段类型同步全集 + 注释更新(消费方增 IPC 治理面).
- electron/ipc/channel.ts send handler: replyToId 字符串防御 + trim 非空 -> 经 getMetadata(channelId).kind 解析配置 -> resolveReplyToMode(config, undefined) 非 off 才携带 replyToMessageId(off 剥离); 平台侧归一沿用各通道既有纪律(Slack ts 模式 / Telegram 严格整数 / 飞书 reply 端点).
- ImManagement.vue: 通道级与每 chat-type 下拉扩为全集四选项(诚实标签); setReplyToMode / setReplyToModeByChatType 收全集; 快速回复 replyToId 改取 m.message.providerMessageId(入站平台消息 id), 缺位不携带(出站消息无平台 id, send 不回报 —— 如实顶层发送).
- channelRegistry schema 注释更新(replyToId 已消费面如实记录); 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- 单次语义折叠: first/batched 与 all 在本项目可观测等价(每事件单回复, 唯一回复即首个回复) —— 全集接受为配置面忠实(外部配置不再被静默改写), openclaw createReplyReferencePlanner 多载荷规划器无消费方, 挂 backlog.
- 缺省偏离: openclaw Slack 域缺省 off(threads-and-sessions.md 活体取证), 本项目缺省 all —— 保持 inc-253 至 inc-283 线程/参照链接受体验为默认; 顶层发送可经 off 显式选择(通道级或每 chat-type). 不静默改默认行为.
- 每 chat-type 覆盖对主动发送不适用: IPC 快速回复无 conversationType, 仅通道级 ?? 缺省生效(openclaw 每 chat-type 面服务入站驱动回复, 同构如实).
- openclaw 每通道覆盖(channels.slack.channels.<id>.replyToMode)与账号层(replyToModeByChatType) —— 本项目配置面即每通道(IMConfig 按 channelKind), 通道级覆盖天然等价; 账号层无对应物(单账号通道), 如实声明.
- 快速回复参照仅入站消息可用: 出站消息 send 不回报平台消息 id(IMMessageStore 无 providerMessageId), 回复出站消息时不携带参照 —— 平台证据面限制, 不编造; 台账回执面(platformMessageIds)为后续迭代候选.
- 遗留回落键(channels.slack.dm.replyToMode)无对应物(本项目每 chat-type 面覆盖该语义), 如实记录.
- 缺口面翻转: 攻击面目录表面 7 缺口行 inc-259 残余挂账片段 first/batched 单次模式翻转为配置面已关闭(规划器无消费方仍挂账, 非完全闭合如实); Slack 域缺省 off 差异化片段保留(有意偏离).

## 六、测试

- reply-to-mode.test.ts: 归一全集接受(2 改写 + 2 新增例) + isSingleUseReplyToMode 2 例 + 优先序全集断言(first/batched 每 chat-type 与通道级生效, 主动发送仅通道级), 9 -> 15.
- inbound-bridge.test.ts IB-9b 新增 3 例: first/batched 出站照常携带(折叠) + 每 chat-type first 群会话覆盖生效. 53 -> 56.
- ImManagement.test.ts: 快速回复参照改平台消息 id 断言 + providerMessageId 缺位不携带 1 例 + setter 全集断言(2 改写), 100 -> 101.
- 新增 ipc-channel-send-governance.test.ts 9 例: 缺省携带 / off 剥离 / first 与 batched 折叠携带 / 无参照 / 非字符串防御 / 通道未注册缺位携带 / 每 chat-type 覆盖不适用.
- 定向 4 文件 181 passed 全绿; 门禁: eslint 9 文件 0 错, vue-tsc 0 错, tsc node 0 错.

## 七、全量

- 全量: - 全量: 7089 passed / 0 failed / 36 skipped(7125 例; 520 文件: 518 passed + 2 既有环境门控 skip, 548.89s; 较 inc-283 基线 7070/0/36 位移恰为 +19 例净增 —— 纯函数 6 + IB-9b 3 + 视图 1 + IPC 治理 9, 零回归; 文件数 519 → 520 +1)。
