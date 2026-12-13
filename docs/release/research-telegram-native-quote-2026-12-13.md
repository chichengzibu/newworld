# 调研: Telegram 原生引用面(inc-279)

日期: 2026-12-13. 主题: TelegramNativeQuote 原生引用面 —— 引用候选构造 + reply_parameters 引用参数 + 引用拒绝回落(inc279 归档: native-quote.ts / reply-parameters.ts / delivery.replies.ts, openclaw 融合等价).

## 一、问题与动机

- inc-255 接线的引用回复为 legacy 路径(reply_to_message_id + allow_sending_without_reply), quote 路径(reply_parameters 引用文本)当时如实声明不接线 —— 引用面只完成一半.
- openclaw 的引用生产者面: 入站消息文本构造引用候选(截断 1024 UTF-16 码元, position 0, 实体切片), 回复发送时按 replyToId 解析候选, 引用文本仅在回复目标存在时携带; 引用被 Telegram 拒绝(quote not found / QUOTE_TEXT_INVALID)时不得丢弃回复目标, 以 legacy 参照重试一次.
- 本项目价值: 群聊中 bot 回复显式引用入站消息原文前缀, 引用与回复目标绑定; 引用被拒时回落纪律保证回复目标不因引用漂移而丢失(模型引用可能与源文本漂移 —— openclaw 注释明言).

## 二、活体取证(本轮 api.github.com contents 端点实取, 归档 .tmp-build-logs/inc279-*)

1. extensions/telegram/src/bot/native-quote.ts(3164B, sha 81da95f): TELEGRAM_NATIVE_QUOTE_MAX_LENGTH = 1024; buildTelegramNativeQuoteCandidate —— trim 空检 → truncateUtf16Safe(source, maxLength) → 截后再 trim 空检, 候选 {text, position: 0}(前缀引用纪律); sliceTelegramEntitiesForQuote 实体裁剪(偏移/长度夹取到引用范围, 空段跳过); addTelegramNativeQuoteCandidate 按 messageId 键控首写不覆盖; resolveReplyQuoteForSend 解析优先序 —— replyToId 命中缓存候选(text 非空)优先, 否则回落显式引用字段.
2. extensions/telegram/src/reply-parameters.ts(5560B, sha 8c86401): buildTelegramThreadReplyParams —— 引用文本仅在引用源 === 回复目标时生效(replyQuoteMessageId === replyToMessageId 绑定); 无引用文本且非 nativeReply → legacy reply_to_message_id + allow_sending_without_reply; 有引用 → reply_parameters{message_id, quote, quote_position?, quote_entities?, allow_sending_without_reply}; quote_position 有限数 → Math.trunc. QUOTE_PARAM_RE = 正则(quote not found / QUOTE_TEXT_INVALID / quote text invalid, 大小写不敏感). withTelegramNativeQuoteFallback —— 请求失败且参数含原生引用目标且为引用参数错误 → warn 后剥离 reply_parameters 恢复 legacy 参照重试一次, 其余错误原样上抛; getTelegramNativeQuoteReplyMessageId 读 reply_parameters.message_id 有限数.
3. extensions/telegram/src/bot/delivery.replies.ts(32188B, sha a29363f) 生产者面佐证: 回复投递时 resolveReplyQuoteForSend 解析 → buildTelegramSendParams 携带(replyToMessageId 存在才带 quote?.text); quoteOnlyOnFirstChunk 多块仅首块引用; 缓存键 replyQuoteByMessageId 由分发管线维护.
4. 代码搜索(search/code, 令牌鉴权): withTelegramNativeQuoteFallback 命中 4 文件(reply-parameters.ts 定义 + send-location / draft-stream-message / send-prepared 消费); replyQuoteText 命中 14 文件; replyQuoteMessageId 命中 9 文件 —— 引用面为 telegram 扩展级完整机制.

## 三、行业交叉参照

- 引用面三段式: 候选构造(入站时刻, 1024 前缀 + position 0 + 实体切片) → 缓存键控(replyQuoteByMessageId, 首写不覆盖) → 发送解析(replyToId 优先于显式字段).
- 引用与回复目标绑定纪律: 引用源 !== 回复目标时引用不生效(replyQuoteText 仅 replyToMessageId 存在时携带) —— 引用是回复的修饰, 不是独立消息.
- 引用拒绝不得丢弃回复目标: 模型引用可能漂移, 拒绝引用参数时回落 legacy 参照重试, 回复目标与话题路由保留(注释原文纪律).
- first-chunk-only 与引用同纪律: 多块文本仅首块携带引用(quoteOnlyOnFirstChunk + 物理分块剥离).

## 四、设计与实现

- TelegramNativeQuote.ts(新, 9 导出): TELEGRAM_NATIVE_QUOTE_MAX_LENGTH = 1024; truncateUtf16Safe(不切断代理对, plugin-sdk 实现未取证做等价纪律); buildTelegramNativeQuoteCandidate(trim 空检 → 截断 → 截后再空检, position 恒 0); isTelegramQuoteParamError(QUOTE_PARAM_RE 原正则等价, 大小写不敏感); getTelegramNativeQuoteReplyMessageId(reply_parameters.message_id 有限数); buildTelegramReplyParameters(有引用文本 → reply_parameters{message_id, quote, quote_position?, allow_sending_without_reply}, 无引用 → legacy 参照, 单源模型绑定纪律在构造器内); stripTelegramNativeQuoteParams(剥离 reply_parameters 恢复 legacy 参照); withTelegramNativeQuoteFallback(成功 → 原参数; 引用被拒 → onFallback 回调 + legacy 重试一次; 其余错误上抛).
- contracts/types.ts: ChannelMessage 增 replyQuoteText / replyQuotePosition 可选字段 —— 出站携带(入站不产出), 仅 Telegram 消费, 其余平台如实忽略(opt-in 消费纪律, 与 threadId/rootMessageId 同模式).
- InboundBridge.ts(生产者): 同通道非 off 回复组装时, providerMessageId 存在即自入站原文构造候选并携带(position 0); 通用产出不做通道分支, 消费侧 opt-in(与 replyToMessageId 产出纪律同构).
- TelegramChannel.ts(消费者): 首块参照经 buildTelegramReplyParameters 统一构造; reply_parameters 路径经 withTelegramNativeQuoteFallback 包装(引用被拒回落 legacy 重试); legacy / 无参照路径直发(inc-255 纪律字节级不变).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- 无 entities: openclaw 实体切片入 quote_entities —— 本项目 ChannelMessage 不携带 entities, 引用为纯文本(未来接线循 sliceTelegramEntitiesForQuote 裁剪纪律, 记 backlog).
- 无 messageId 缓存: openclaw replyQuoteByMessageId 支持回复任意历史消息 —— 本项目单轮架构回复目标恒为当前入站消息, 引用文本组装时直取; DeadLetterAutoRetry 重发出站消息本身, 引用随消息携带无需缓存.
- 无 nativeReply 分支: openclaw 无引用文本仍保留 reply_parameters(draft-stream 面) —— 本项目 v1 无 draft-stream 面, 无引用 → legacy 参照(inc-255 纪律不变).
- truncateUtf16Safe: openclaw plugin-sdk 实现未取证, 本项目等价纪律(尾位孤立高代理项丢弃半对).
- 生产者通用产出(各通道出站均携带候选, 仅 Telegram 消费) —— openclaw 引用面为 telegram 扩展内聚; 本项目以 opt-in 消费纪律等价, 未来其他平台原生引用接线时生产者面现成.

## 六、测试

- telegram-native-quote.test.ts +30 新增(TQ-1 截断 4: 限内 / 超长 / 代理对半对丢弃 / 非法界; TQ-2 候选 5: 正常 / 空检 / 1024 截断 / 自定义 maxLength / 截后空白; TQ-3 参数构造 6: 引用分支 / trim / position trunc / 非有限不携带 / 空白 legacy / 无引用 legacy; TQ-4 判别 4: quote not found / 大小写不敏感 / 字符串形态 / 无关错误; TQ-5 读取 3; TQ-6 恢复 2; TQ-7 回落 6: 成功单次 / 引用被拒重试 / legacy 标签 / 非引用错误不重试 / 无引用目标不重试 / 重试失败上抛), 0 → 30.
- telegram-channel.test.ts +6(TG-6: 引用携带 reply_parameters / 非法目标一并丢弃 / 引用被拒回落 legacy 重试成功 / 非引用错误不重试 / 多块仅首块 / position trunc), 17 → 23.
- inbound-bridge.test.ts +4(IB-14: 候选携带 position 0 / 超 1024 截断前缀 / replyToMode off 一并剥离 / 无目标无引用), 49 → 53. 定向 3 文件 106 passed 绿.
- 过程修复如实: TQ-7 重试用例初版设计缺陷(request 恒抛非引用错误, 回落不触发致调用次数断言失败) —— 改为首抛引用错误再抛其他错误, 重试链路真实覆盖.

## 七、全量

- 全量: 6993 passed / 0 failed / 36 skipped(7029 例; 518 文件: 516 passed + 2 既有环境门控 skip, 549.10s; 较 inc-278 基线 6953/0/36 位移恰为 +40 例净增 —— TQ 30 + TG-6 6 + IB-14 4, 零回归; 文件数 517 → 518).
