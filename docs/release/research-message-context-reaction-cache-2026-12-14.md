# inc-297 调研报告 —— 消息上下文快照与允许集有界缓存(openclaw 双路径融合等价 + 跨消息缓存超越面)

日期: 2026-12-14
迭代: inc-297
主题: 免 getChat 消息上下文优化 —— 入站消息 chat 对象 available_reactions 机会性种子(openclaw resolveTelegramAllowedReactions 消息上下文优先路径等价) + TelegramAllowedReactionCache 有界 TTL 缓存(重复预取免平台往返, 上游 0 命中超越面)

## 一 问题与动机

- inc-295 允许反应预取落地时声明: 消息上下文优先路径未实现 —— 查看器行无 chat 对象快照, 每次选中消息都 getChat 往返一次。两处损耗:
  1. 同一会话重复选中多条消息, 允许集反复 getChat(平台 API 调用放大, 长会话下体验与配额双输);
  2. openclaw 的 resolveTelegramAllowedReactions 是双路径: 消息上下文 chat 对象优先(平台若随消息回报 available_reactions 即免 getChat), getChat 回落。我方只有回落路径。
- 本轮闭合 backlog「免 getChat 消息上下文优化」: 种子路径(对标融合) + 有界 TTL 缓存(超越面)同时落地。

## 二 活体取证

本迭代经 api.github.com 代码搜索与 contents 抓取新鲜取证(fetch-inc297.cjs, 归档于 .tmp-build-logs):

- 代码搜索 resolveTelegramAllowedReactions: 4 命中(status-reaction-variants.ts / send-actions.ts / bot-message-context.ts / status.test.ts)—— 与 inc-295 轮一致, 消费面稳定。
- 抓取归档 inc297-openclaw-telegram-bot-message-context.ts(20219B): 状态反应控制器的允许集解析 ——
  1. resolveTelegramAllowedReactions({ chat: msg.chat, chatId, getChat: (id) => bot.api.getChat(id) }): 入站消息 msg.chat 直接作为消息上下文传入 —— 平台随消息回报 available_reactions 即免 getChat, 否则 getChat 回落;
  2. 解析结果按消息记忆(allowedStatusReactionEmojisPromise 单 promise 复用): 同一条消息的状态反应生命周期内只解析一次;
  3. 解析失败 logVerbose + null(降级不阻断): 允许集是优化信息不是反应前提。
- 交叉核对 inc295 归档 status-reaction-variants.ts: resolveTelegramAllowedReactions 实现 —— extractTelegramAllowedReactions(params.chat) 先于 getChat, fromMessage !== undefined 即短路返回; getChat 结果 ?? null。双路径纪律钉死。
- 搜索结论: openclaw 无跨消息/跨会话允许集缓存(状态控制器缓存是单消息单 promise)—— 跨消息缓存为上游 0 命中超越面, 如实声明。

## 三 行业交叉参照

- Telegram Bot API: available_reactions 是 Chat 对象字段; getChat 是事实来源, 入站消息内嵌 chat 对象字段集精简(此字段常态缺位)—— openclaw 消息上下文路径本质是机会性优化而非保证路径。我方种子纪律与之同构: 回报即消费, 缺位不编造。
- 缓存陈旧度治理是 IM 配置面的通用问题: 会话管理员可变更 available_reactions 配置, 任何缓存都必须有 TTL 上界与失效语义; openclaw 单消息记忆无陈旧问题(生命周期短), 我方跨消息缓存以 TTL 5 分钟约束(缺省, 可注入)。
- 错误不缓存是诚实纪律的同族延伸: 平台错误是事实不是稳态, 缓存错误会制造虚假稳态; 未知(undefined)缓存则是避免无谓重试(重试结果同为未知)。

## 四 设计与实现

1. 新模块 electron/channel/TelegramAllowedReactionCache.ts:
   - TelegramAllowedReactionCache(ttlMs = 5 分钟, limit = 64 会话): Map 条目 { allowed: readonly string[] | undefined; atMs }。
   - get: 缺位或过期 → undefined(miss, 过期条目懒删); 命中 → 条目(allowed 可为 undefined = 未知)。
   - put: 同键覆盖重插(刷新插入序与时刻, 不误占新位); 超限按插入序逐出最旧(内存有界)。
   - 常量 TELEGRAM_ALLOWED_REACTIONS_CACHE_TTL_MS / TELEGRAM_ALLOWED_REACTIONS_CACHE_LIMIT 导出可见。
2. TelegramChannel:
   - TelegramChannelOptions(allowedReactionsCacheTtlMs / allowedReactionsCacheLimit, 缺省即生产口径; 测试注入验证边界)。
   - allowedReactions: 缓存命中即免平台往返; 未命中 getChat → extract → 入缓存(未知同样入缓存; 抛错不入缓存)。契约 Channel.allowedReactions 签名与语义零变化(调用方/UI 无感知)。
   - seedAllowedReactionsFromChat(chatRef, chat): extract 非 undefined 即入缓存(平台未回报跳过不编造); 同键覆盖(getChat 新鲜结果优先于种子)。
3. TelegramPoller:
   - TelegramUpdate.message.chat 类型增 available_reactions?: unknown(机会性声明, 注释钉死「常态缺位不编造」)。
   - TelegramPollerOptions.onChatSnapshot?: (chatRef, chat) => void; 分发循环内平台回报才调 sink, 种子先于消息过滤(chat 上下文独立于消息体是否被消费 —— bot 消息/空文本被过滤的会话同样积累快照), sink 错误非致命(不阻断入站分发)。
4. bootstrap: startPoller 接线 onChatSnapshot → channel.seedAllowedReactionsFromChat(通道实例已在作用域, 类型守卫后直调)。

## 五 偏离与如实声明

- openclaw 消息上下文路径在状态反应生命周期内消费; 我方种子入跨消息缓存(TTL 5 分钟)—— 消费窗口更长, 陈旧度以 TTL 约束(会话管理员变更配置最长 5 分钟后可见)。有意设计, 声明在案。
- openclaw 单消息 promise 记忆不移植: 我方缓存粒度是会话(天然覆盖消息级), 无单消息记忆必要。
- 种子路径收益声明: 入站消息内嵌 chat 常态缺 available_reactions(Telegram 字段集精简), 种子为机会路径; 跨消息缓存才是重复预取场景的主要优化面(上游 0 命中超越面)。
- getChat 失败不缓存(下次调用重试): 与 openclaw 解析失败降级 null 不同 —— 我方失败经 IPC 透传呈现平台事实, 不静默降级(与 inc-294/inc-295 透传纪律一致)。
- 缓存进程内不持久: 重启即失(允许集是易变平台状态, 无持久必要); 如实声明。

## 六 测试

- 新增 tests/unit/telegram-allowed-reaction-cache.test.ts 7 例: 常量可见 / 命中(含未知缓存) / TTL 过期懒删 / 同键覆盖刷新不占新位 / 上限逐出最旧 / clear。
- telegram-channel.test.ts 追加 7 例(真往返): 重复预取 getChat 仅一次 / 未知缓存 / 失败不缓存重试 / 种子免 getChat(含 custom_emoji 标记与变体选择符归一) / 种子缺位跳过回落 / TTL 过期重拉 / 上限逐出重拉。
- telegram-poller.test.ts 追加 3 例(真往返): 回报即种子(chatRef 与 chat 对象断言) / 缺位不种子 / 被过滤消息同样种子(先于消息过滤)。
- 定向 3 文件 70 passed 零回归; 三道门禁(eslint / vue-tsc / tsc node)全 0; 全量基线见提交记录。

## 七 Backlog 增量

- Discord/Slack/飞书族预取原语取证(顺位前移: 缓存模块平台无关, 后续平台接入即享)。
- 自定义表情名称/资产面取证(userbot 或未来 Bot API 原语)。
- edit/unsend/pin 动作面(PROVIDER_WRITE 档治理设计先行)/ 逐块反应 / 反应审计留痕。
- 永久模式表通道口径扩展(Slack 下划线错误码 / 飞书族 / 企微措辞取证后融合)。
- 断点续投能力声明扩展(WhatsApp / 企微 / 公众号)。
- 种子路径消费率观测面(缓存命中/种子命中/回落三态计数可见性, 若后续有真实用户反馈需要再上)。
