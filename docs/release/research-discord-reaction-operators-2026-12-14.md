# inc-300 调研报告 —— Discord 反应操作者明细(openclaw listMessageReactionUsers 融合等价 + 封顶纪律, opt-in 消费)

日期: 2026-12-14
迭代: inc-300
主题: 反应审计留痕面二期 —— Channel.listMessageReactions includeOperators opt-in 参数 + Discord 逐 emoji 用户列表拉取(封顶) + ChannelReactionOperator.name 显示名 + IPC/反应面板消费面

## 一 问题与动机

- inc-299 落地了反应读取面一期: Discord/飞书可盘点反应存量(emoji + count), 但 Discord 的 operators 明细缺位(v1 不拉用户列表, N+1 成本如实挂账)。
- openclaw fetchReactionsDiscord 实际上逐反应拉了用户列表(listMessageReactionUsers), 摘要含 users:[{id, username, tag}] —— 操作者可见是审计留痕面的完整形态: 「谁对这条消息做了什么反应」。
- 本轮把该能力以 opt-in 方式融合进来: 缺省仍为存量盘点(零 N+1 自动触发), 显式勾选才拉明细, 且加封顶纪律收束 openclaw 的无上限 N+1。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc300-openclaw-discord-api-reactions.ts(1193B): listMessageReactionUsers —— Routes.channelMessageReaction(channelId, messageId, encodedEmoji) GET + query, 返回 Array<{id, username?, discriminator?}>; 同文件 createOwnMessageReaction/deleteOwnMessageReaction(put/delete @me, inc-244 已取证口径一致)。
- inc300-openclaw-discord-send-types.ts(4291B): DiscordReactionUser {id, username?, tag?}; DiscordReactionSummary {emoji:{id,name,raw}, count, users}; DiscordReactOpts 含 retry/signal/timeoutMs(openclaw rest-scheduler 治理面, 我们无对应物, 如实声明)。
- 复用 inc-298 轮归档: inc298-openclaw-discord-send-reactions.ts(3352B) fetchReactionsDiscord 全文 —— limit 钳制 [1,100] 缺省 100, 逐反应 await 拉用户(openclaw 无 emoji 类型数封顶); tag 口径 username 且 discriminator 存在则 username#discriminator 否则 username。

GitHub code search 命中(listMessageReactionUsers total=3): extensions/discord/src/internal/api.reactions.ts / send.reactions.ts / internal/api.test.ts —— 该原语为 openclaw Discord 扩展独有, 无跨平台等价物(与 inc-298 预取原语结论同族)。

## 三 行业交叉参照

- 反应操作者读取的调用成本模型: 每 emoji 类型一次用户列表请求(Discord)vs 分页枚举自带操作者(飞书 im.messageReaction.list)。契约以 includeOperators opt-in 表达成本差异 —— 调用方显式付费, 平台不替用户决定。
- openclaw 的 N+1 无封顶(消息上有多少 emoji 类型就拉多少次); 我们的封顶纪律(emoji 类型数 8, 每类型 limit 100)是对开放平台限流的收束, 超出部分 operators 诚实缺位而非截断谎称完整。
- Discord 新用户名体系(discriminator 统一为 0)是 2023 后的平台事实: username#0 形态无信息量, 只留 username —— openclaw tag 口径的如实精化。

## 四 设计与实现

1. 契约(electron/contracts/types.ts):
- ChannelReactionOperator 增 name?: string(openclaw DiscordReactionUser.tag 融合等价; 平台可回报者, 缺位不编造);
- Channel.listMessageReactions params 增 includeOperators?: boolean —— opt-in 操作者明细, 缺省/false 仅存量盘点; 实现可忽略该参数(飞书族操作者逐实例自带, 无额外成本, FeishuChannel/LarkChannel 签名同步扩展并如实声明 void 忽略)。
2. DiscordChannel.listMessageReactions(inc-300):
- includeOperators true → 逐 emoji GET /channels/{ch}/messages/{msg}/reactions/{emoji}?limit=100(openclaw listMessageReactionUsers 等价);
- operators 映射: kind=user; name = username 存在时取 username(discriminator 缺位或 0)或 username#discriminator(其余); username 缺位则 name 键不造;
- 封顶纪律: REACTION_OPERATOR_MAX_EMOJIS = 8(emoji 类型数), REACTION_OPERATOR_USER_LIMIT = 100(单类型用户数, Discord API 上限同 openclaw); 超出封顶的摘要 operators 缺位(诚实);
- 错误纪律: HTTP 非 2xx 抛错透传 / 用户列表响应非数组抛错(平台事实) / 缺省路径与 inc-299 完全一致(零回归)。
3. IPC(channel:message-reactions, 通道数不变无守卫变动):
- MessageReactionsRequest 增 includeOperators?: boolean; handler 严格 === true 判别(非严格 true 不透传, 缺省口径不变);
- MessageReactionSummaryView operators 增 name?: string; 视图拷贝 name !== undefined 才造键(不造空键)。
4. preload 桥 + d.ts: messageReactions 请求/响应类型同步(includeOperators / name)。
5. UI(ImManagement.vue 反应审计面板): 「含操作者明细」checkbox(缺省关, opt-in 语义可视化); 请求携带 includeOperators; title 明细优先显示 name(o.name || o.id || 未知)。

## 五 偏离与如实声明

- 封顶 8 emoji 类型为 New World 自有纪律(openclaw 无封顶): 成本收束优先, 超出者 operators 缺位如实(不截断谎称完整);
- name 口径 discriminator 0 只留 username(openclaw tag 无 0 特判): Discord 新用户名体系精化, 如实声明;
- openclaw 用户条目可含 tag 字段独立形态, 我们归一为 name 单字段(契约最小扩展, 不缺信息);
- 飞书族忽略 includeOperators(操作者逐实例自带): 参数无额外语义, 签名如实扩展不谎称生效;
- Discord 用户列表分页(>100 用户)不翻第二页: limit 100 为 Discord 单页上限, 超出部分不拉(如实挂账 backlog 可选翻页);
- openclaw rest-scheduler 重试/超时治理面无对应物(我们的 fetch 直连, 错误透传), 不在本轮范围。

## 六 测试

- tests/unit/ipc-message-reactions.test.ts +3: F includeOperators true 透传原语 / F2 非严格 true 不透传(缺省口径不变) / G operators name 拷贝纪律(有则透传, 无则不造键);
- tests/unit/channel-reaction-wiring.test.ts +4: 逐 emoji 用户列表 URL limit 100 加 name 口径(discriminator 0/1234/缺位) / 封顶纪律(10 类型只拉前 8, 请求 9 次) / 用户列表非数组抛错 / 缺省不拉用户列表(N+1 不自动触发);
- 定向 6 文件 268 例全绿(基线 261 + 新增 7, 零回归);
- 门禁: eslint 改动 11 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## 七 Backlog 增量

- 移除: Discord 用户列表 N+1 封顶消费(本轮落地);
- 保留/新增: Discord removeOwnReactions 等价(移除本 bot 全部反应, 契约语义扩展设计先行); Discord 用户列表 >100 翻页(可选); 反应审计留痕持久化; Telegram 反应计数面可行性再取证(入站 reaction 事件); 企微 QQ 反应原语与读取面取证; edit/unsend/pin 动作面; 逐块反应; 永久模式表通道口径扩展; 断点续投能力声明扩展; 多实例能力合并; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257)。
