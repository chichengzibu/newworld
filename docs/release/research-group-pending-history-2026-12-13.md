# 调研: 群消息待处理历史窗口(inc-278)

日期: 2026-12-13. 主题: ChannelHistoryWindow 群消息待处理历史窗口 —— 门控静默记录 + 分派侧上下文注入 + groupHistoryLimit 配置面 + LlmReplyGenerator 消费(openclaw chatHistories 融合等价).

## 一、问题与动机

- inc-254 的门控静默路径只留日志回执 —— 未被提及的群消息被静默丢弃后, 其内容对模型完全不可见; 用户随后 @机器人 提问时, 模型看不到静默期群内已发生的讨论, 回答缺乏上下文.
- openclaw 将门控静默消息记入通道历史窗口(chatHistories) —— 后续任一带上下文请求可将静默期内容作为待处理上下文注入提示词, 静默不再等于失忆.
- 行业平台级机制: 代码搜索(search/code) pendingHistory 命中 49 文件 —— 待处理历史为跨平台基座能力而非通道内孤立实现.

## 二、活体取证(本轮 api.github.com contents 端点实取, 归档 .tmp-build-logs/inc278-*)

1. extensions/feishu/src/bot.ts(62301B): 行 432-450 门控静默消息 → createChannelHistoryWindow({historyMap: chatHistories}).record({historyKey, limit, entry}), entry 形状 {sender, body, timestamp, messageId}, body 为发送者名加冒号加内容拼接, 仅非广播群; 行 924-951 分派 → buildPendingContext 包装当前消息 + buildInboundHistory; 行 1608-1613 历史参数进入 turn 管线; 行 1378-1383 广播组收养时清空历史; 行 313-314 historyLimit = resolvePromptHistoryLimit(feishuCfg?.historyLimit ?? cfg.messages?.groupChat?.historyLimit); 行 345 groupHistoryKey = isGroup ? (groupSession?.peerId ?? ctx.chatId) : undefined. 行 405-416 亦佐证 inc-276 群 ?? 账户级联.
2. src/auto-reply/reply/history.ts(9147B): HISTORY_CONTEXT_MARKER 与 CURRENT_MESSAGE_MARKER 双标记; MAX_HISTORY_KEYS = 1000; record = 追加 + 溢出头部裁剪 + 键级 LRU(删除后重设移尾)与条目淘汰; buildHistoryContext 空史原样返回当前消息, 否则 [历史标记, 历史文本, 空行, 当前标记, 当前消息] 拼接; buildInboundHistory 按 limit 尾部切片 + 形状重建; clear 上限大于 0 时置空数组.
3. src/auto-reply/reply/history.types.ts(528B): HistoryEntry {sender, body, timestamp?, messageId?, media?, structuredContext?}.
4. src/auto-reply/reply/history-limit.ts(621B): DEFAULT_GROUP_HISTORY_LIMIT = 50, MAX_PROMPT_HISTORY_LIMIT = 200; resolvePromptHistoryLimit: MAX_SAFE_INTEGER 哨兵回落缺省; 有限数 trunc 后夹取 [0, 200]; 否则 0.
5. src/channels/turn/history-window.ts(1813B): ChannelHistoryWindow 工厂 —— record / buildHistoryContext / buildInboundHistory / clear 四操作面.

## 三、行业交叉参照

- openclaw plugin-sdk 导出 reply-history 族 —— 待处理历史为面向扩展的公共能力面.
- 历史窗口为平台级机制(49 文件命中), 通道层仅持有 historyMap 引用并注入 turn 管线参数.
- historyLimit 两层配置: 通道级 feishuCfg.historyLimit ?? 全局 messages.groupChat.historyLimit, 经 resolvePromptHistoryLimit 归一 —— 本项目单账号通道收敛为通道级一层(IMConfig.groupHistoryLimit), 全局层无对应物.

## 四、设计与实现

- ChannelHistoryWindow.ts(新, 14 导出): 双标记与 openclaw 同文本; CHANNEL_HISTORY_MAX_KEYS = 1000; DEFAULT_GROUP_HISTORY_LIMIT = 50; MAX_PROMPT_HISTORY_LIMIT = 200; HistoryEntry {sender, body, timestamp?, messageId?}; resolvePromptHistoryLimit 原语义等价; 模块级 historyMap(键级 LRU 纪律: 删除后重设移尾); makeHistoryKey = channelId 竖线 conversationId(任一侧空 → undefined 不记录); recordGroupHistoryEntry 返回布尔; readGroupHistory 尾部切片 + 形状重建; formatHistoryEntry = sender 加冒号加 body; buildGroupHistoryContext 上限不大于 0 或空史原样返回当前消息, 否则双标记拼接; clearGroupHistory / resetGroupHistory / groupHistoryKeyCount 测试断言面.
- InboundBridge.ts: 门控静默路径在日志回执前记录群消息条目(sender = from ?? unknown, body = cleanContent, timestamp 取接收时刻, messageId 取平台消息 ID); 分派路径群消息且上限大于 0 时, 先读历史构建 historyContext 注入 ReplyContext, 再记录当前消息; ReplyContext 新增 historyContext 可选字段.
- LlmReplyGenerator.ts: 用户内容取 historyContext ?? (信封拼接) ?? cleanContent; SYSTEM_PROMPT 增补标记语义说明(历史段仅供上下文, 当前消息才是应答对象).
- IMConfigStore.ts: IMConfig 增 groupHistoryLimit 可选字段(缺省 50 / 上限 200 / 0 禁用).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- HistoryEntry 无 media 与 structuredContext 字段(openclaw 形状裁剪; 本项目通道暂无该两类内容载体).
- 无广播组概念 —— openclaw 广播组收养清空历史(行 1378-1383)无对应物; 本项目群会话一对一历史, 收养语义随未来广播组功能再议.
- 分派侧记录在本层(InboundBridge)而非 turn 管线(openclaw 在 turn 管线内记录) —— 本项目无独立 turn 管线, 分派即消费终点.
- 内存态不持久化 —— openclaw chatHistories 同为进程内存(重启清零), 同构非退化; 持久化列为候选迭代.
- 配置面仅通道级一层, openclaw 全局 groupChat.historyLimit 第二层无对应物.
- 键为 channelId 竖线 conversationId 二维(openclaw historyKey 含群会话 peerId 优先) —— 本项目 conversationId 即群会话 ID, 二维已足够.
- 大小写不敏感群键匹配(openclaw feishu 有)未实现, 记残余.

## 六、测试

- channel-history-window.test.ts +15 新增(CHW-1 3: resolvePromptHistoryLimit 哨兵 / 夹取 / 非法回落; CHW-2 5: record 追加 / 溢出裁剪 / 键级 LRU / 条目淘汰 / 空键不记录; CHW-3 2: 空史原样返回 / 双标记拼接; CHW-4 4: 切片重建 / 上限 0 禁用 / clear / reset; CHW-5 1: 键计数), 0 → 15.
- inbound-bridge.test.ts +6(IB-13: 门控静默记录 / 门控加提及上下文注入核心 / 分派记录 / 上限 0 禁用 / 会话隔离 / 直聊不记录), 43 → 49.
- llm-reply-generator.test.ts +2(LG-4: historyContext 优先于 cleanContent / 缺省回落), 7 → 9. 定向 3 文件 73 passed 绿.
- 过程修复如实: ① inbound() 助手 cleanContent 缺省不随 message 覆盖, IB-13 前三例断言文本不符 —— 补 cleanContent 覆盖修复; ② 同测试内二次 set() 为合并语义(实现核实 { ...existing, ...patch }), 未带 requireMention 键时前值泄漏致第二条消息仍被门控 —— 第二处 set() 显式 requireMention: false 修复.

## 七、全量

- 全量: 6953 passed / 0 failed / 36 skipped(6989 例; 517 文件: 515 passed + 2 既有环境门控 skip, 547.36s; 较 inc-277 基线 6930/0/36 位移恰为 +23 例净增 —— CHW 15 + IB-13 6 + LG 2, 零回归; 文件数 516 → 517).
