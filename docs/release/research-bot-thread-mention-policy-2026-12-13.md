# 调研: bot 线程提及策略(inc-274)

日期: 2026-12-13. 主题: 入站提及门控的 bot 线程三态覆盖 —— resolveBotThreadMentionPolicy 等价实现 + 本地出站所有权跟踪, 闭合 inc-272/273 挂账「requireMentionInBotThreads 记 backlog」.

## 一、问题与动机

- 群聊回复门控(requireMention)已在 inc-254 落地, 隐式提及策略层已在 inc-247/248 建成, 但 bot 自有线程(bot 发起的线程, 如话题回复/线程根)的回复场景留白: 用户在 bot 线程内发言是否仍需 @ bot, 无独立策略面.
- openclaw 配置契约 src/config/types.telegram.ts 含 requireMentionInBotThreads?: boolean 字段(github 代码搜索命中 83 文件), 本项目治理面无对应字段, inc-272/273 连续两轮如实挂账, 本轮闭合.
- 语义要点: 该字段是三态覆盖 —— 缺位时完全跟随通道级 requireMention; true 时线程内强制提及且隐式提及族收窄为仅原生提及; false 时线程内豁免提及. 覆盖关系而非叠加关系, 归一器必须保留缺位语义(显式 false 不得与未设置混淆).

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc274-*)

1. src/channels/mention-gating.ts(3961B) 策略原语实取: resolveBotThreadMentionPolicy —— 非 bot 线程或覆盖缺位时原样透传; 否则 requireMention 取覆盖值, 且覆盖为 true 时 implicitMentionKinds 过滤为仅 native(reply_to_bot / quoted_bot / bot_thread_participant 三类隐式提及被屏蔽), false 时种类原样保留. 隐式提及四族: reply_to_bot / quoted_bot / bot_thread_participant / native.
2. docs/plugins/sdk-channel-plugins/mention-policy.md(7074B): 两层架构纪律 —— 插件自有证据收集(reply-to-bot 检测 / 引用检测 / 线程参与 / bot 线程所有权检测与通道配置继承) + 共享策略评估(requireMention / 显式提及 / 隐式允许族 / 命令旁路 / 最终跳过判定). 本项目 InboundBridge 即共享评估层, 所有权判定为通道自有面.
3. extensions/feishu/src/bot-thread-mentions.ts(2872B): 飞书所有权判定 —— 取线程根消息, senderType 为 app 且发送者为本 bot(appId 或 openId 匹配)即 bot 线程; 配置继承 group ?? account 两级; rootId 单独出现可能是内联引用, 需线程元数据佐证.
4. extensions/slack/src/monitor/message-handler/prepare-thread-mentions.ts(3499B): Slack 所有权判定 —— 快路径 parent_user_id 为 bot; 慢路径取 thread starter 判作者; 另见 sent-thread-cache 参与持久化(本项目 SlackThreadParticipation inc-260 → inc-262 同路径先例).

## 三、行业交叉参照

- 证据收集与策略评估两层分离是通道插件通用纪律(openclaw SDK 文档明示): 所有权判定因平台而异(飞书查根消息作者 / Slack 查 parent_user_id 或 starter), 策略合并语义应共享而非每通道重抄 —— 本项目 BotThreadOwnership(本地证据) + resolveBotThreadMentionPolicy(共享策略) + InboundBridge(接线) 同构.
- 三态覆盖(boolean 或 undefined)是配置系统保留「跟随上层」语义的通用模式(防火墙规则继承链 / ESLint 配置层级等); 归一化必须区分显式 false 与未设置 —— normalizeRequireMentionInBotThreads 只收显式 true/false.

## 四、设计与实现

- NEW electron/channel/BotThreadOwnership.ts: 本地出站所有权跟踪 —— 有界 LRU Map(上限 2000 条, 插入序即 LRU 序, delete+set 移尾), recordBotThreadOwnership(channelId, conversationId, threadId) 在 ChannelRouter 发送成功路径单点收口(仅 message.threadId 非空时记录), isBotThreadOwned 空参 false, clearBotThreadOwnership 供测试/重置.
- MentionDetection.ts: resolveBotThreadMentionPolicy 原语义等价(kinds: readonly string[]), 接线于 resolveImplicitMentionDecision 之后.
- GroupReplyPolicy.ts: normalizeRequireMentionInBotThreads —— 仅显式 true/false 通过, 其余归 undefined(保留三态).
- IMConfigStore.ts: 配置字段 requireMentionInBotThreads?: boolean.
- InboundBridge.ts: isBotOwnedThread 判定 → botThreadPolicy; mentionDecision 消费 botThreadPolicy.implicitMentionKinds, groupReplyDecision 消费 botThreadPolicy.requireMention.
- ImManagement.vue: 群聊提及门控表单项后新增三态选择「bot 线程提及」(跟随通道门控 / 要求提及(隐式失效) / 免提及), 写回显式 true/false 或删除字段.
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- 所有权判定偏离: openclaw 经平台消息读取面查线程根作者(飞书 getMessage / Slack getThreadStarter); 本项目通道无消息读取 API, 以本地出站跟踪近似 —— 本机在该线程发送过携带 threadId 的消息即认定其拥有该线程. 参与近似语义(出站即所有权), 与根作者判定在「bot 未发言但线程被第三方开启」场景不同, 如实声明.
- v1 内存跟踪无持久化: 重启后丢失已记录线程(退化为跟随通道级策略, 安全方向 —— 未跟踪线程不会误豁免); 持久化路径与 SlackThreadParticipation inc-260 → inc-262 同, 记 backlog.
- LRU 上限 2000 条为容量护栏, 溢出逐出最旧未触达条目(退化为跟随, 同上安全方向).

## 六、测试

- NEW tests/unit/bot-thread-ownership.test.ts 5 例: 记录后可查且未知组合 false / 空参诚实忽略与 false / 超界淘汰最旧未触达条目 / 重记录触达移尾 / clear 后全部失权.
- MentionDetection.test.ts +5 策略例: 非所有权线程原样透传 / 所有权线程且配置缺位透传 / true 提升 requireMention 且隐式过滤为仅 native / true 且仅隐式种类过滤为空(种类缺位保持缺位) / false 降为免提及且隐式种类不变, 33 → 38.
- group-reply-policy.test.ts +3 归一例: 显式 true/false 原样保留(三态) / 缺位保持 undefined / 非布尔一律 undefined, 8 → 11.
- inbound-bridge.test.ts +6 IB-10 接线例: 免提及 + 本机发送过的线程 + 无提及正常回复 / 免提及 + 未发送过的线程仍门控静默 / 要求提及 + 所有权线程隐式失效静默 / 要求提及 + 未发送过的线程隐式有效对照 / 要求提及 + 所有权线程显式提及不受影响 / 无 threadId 无覆盖作用面, 26 → 32; 预发送经真实 ChannelRouter.getInstance().send 记录所有权后 sendSpy.mockClear() 再断言.
- 过程修复如实: IB-10 首跑 3 失败 —— 预发送被 spy 计数污染断言, mockClear 修正后全绿.

## 七、全量

- 全量: 6878 passed / 0 failed / 36 skipped(6914 例; 515 文件: 513 passed + 2 既有环境门控 skip, 527.26s; 较 inc-273 基线 6859/0/36 位移恰为 +19 例净增 —— bot-thread-ownership 5 + MentionDetection 策略 5 + group-reply-policy 归一 3 + inbound-bridge IB-10 6, 零回归; 文件数 514 → 515).
