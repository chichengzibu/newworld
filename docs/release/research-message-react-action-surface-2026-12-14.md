# inc-294 调研报告 —— 消息反应操作面一期(openclaw message action react 等价消费面, inc-244 原语的人工消费闭合)

日期: 2026-12-14
迭代: inc-294
主题: 消息反应操作面一期 —— 消息查看器锚定平台消息 id 调通道 reaction 原语(IPC channel:message-react + canReact 能力可见 + 预设/自定义附加与逐 emoji 移除)

## 一 问题与动机

- inc-244 落地了消息反应原语(Telegram setMessageReaction / Discord PUT reactions/@me / Slack reactions.add / 飞书族), 但唯一消费面是 ack 句柄(入站自动 👀)—— 原语存在而人不可用: 运营者无法对任何消息(入站或出站)附加/移除反应。
- inc-290 出站回执展示面落地时明确铺垫: "出站锚定可见面, 为引用/反应/编辑铺垫"; inc-292 闭合了断点续投; 本轮闭合反应消费面 —— 回执证据链(平台 id 可见可复制)升级为平台 id 可操作。
- openclaw 将 react 作为通道消息动作一等面(message-action-names.ts: react 条目 readPolicy conversation-read / targetMode to), 动作面覆盖 send/react/edit/unsend/pin 等全集; 本轮取 react 一期, edit/unsend/pin 留 backlog(各自需要独立平台原语取证与治理设计)。

## 二 活体取证

取证材料为既有归档复核 + 本轮契约核对:

- .tmp-build-logs/inc292-openclaw-src-channels-plugins-message-action-names.ts(5789B, inc-292 轮实取): CHANNEL_MESSAGE_ACTION_DEFINITIONS 含 react(readPolicy: CONVERSATION_READ)/reactions(TARGETED_RETRIEVAL)/edit(PROVIDER_WRITE)/unsend 等 —— react 为读政策最轻的写动作(不发送内容), 适合一期落地; edit/unsend/pin 为 PROVIDER_WRITE(平台写操作, 需更重治理)。
- .tmp-build-logs/inc292-openclaw-extensions-telegram-src-send-actions.ts(7090B): reactMessageTelegram 经 setMessageReaction(chatId, messageId, reactions), 附加 = [{type:emoji, emoji}], 移除 = 空列表(无逐 emoji 移除原语); getTelegramAllowedReactions 以 getChat 预取会话允许反应集 —— 我方 v1 不预取(平台拒绝非法字形时诚实透传错误), 预取面留 backlog。
- 我方原语契约核对(electron/contracts/types.ts inc-244): reaction?(action: 'add' | 'remove', ref: ChannelReactionRef) 可选能力, chatRef(会话参照)+ messageRef(平台消息 id)+ emoji 三参照; 实现面 TelegramChannel/DiscordChannel/SlackChannel/FeishuChannel/LarkChannel 五通道(FeishuFamilyLiveness 同族)。
- 消费数据面核对: IMMessageStore.StoredMessage 携带 channelId(实例 id) + message(ChannelMessage 含 to/providerMessageId); 出站 providerMessageId/providerMessageIds 由 inc-285/288 回执回填, 入站为平台自身身份 —— 双向锚定数据已备。
- 会话参照纪律核对(快速回复面板 inc-284 修复注释): 回复/操作目标是原会话 chat_id(to)而非发送者 —— 本轮 chatRef 取同一字段链(message.to || to || sender 兜底), 不与既有修复相悖。

## 三 行业交叉参照

- Slack reactions.add/remove 与 Discord PUT/DELETE reactions/{emoji}/@me 的语义差异(逐 emoji vs 整体清除)是平台事实, inc-244 契约注释已声明; 本轮 UI 以原生注记如实呈现, 不做假统一。
- openclaw message action 的 readPolicy/targetMode 事实矩阵表明: 反应类动作的风险面低于内容发送(不产生新消息内容), 治理重心在参照有效性而非审批 —— 本轮 handler 以参照必填校验 + 能力诚实拒绝为治理面, 不设审批(与 ack 句柄同风险级, 如实声明)。
- 能力可见性纪律(我方既有): channel:list 健康/启用可见 → 本轮 canReact 同族并入, UI 不为必然拒绝的操作制造点击引导。

## 四 设计与实现

1. IPC 契约(electron/ipc/channelRegistry.ts + channel.ts):
   - channelChannels.messageReact = 'channel:message-react'(schema 键集编译期断言自动覆盖);
   - MessageReactRequest { channelId, chatRef, messageRef, emoji, action?: 'add' | 'remove' } + MessageReactView { ok, error? };
   - handler 校验纪律: 三参照必填(trim 非空)/emoji 1-64 码点有界/action 非法值诚实归一 add/通道缺位与无原语诚实拒绝/原语抛错平台事实透传 —— 不制造假成功。
2. 能力可见面: ChannelListItemView 增 canReact: boolean(handler 以 typeof channel.reaction === 'function' 判定); channel:list 消费面同步(electron-api.d.ts list 行类型)。
3. preload 桥: channels.ts CHANNEL_MESSAGE_REACT + agentRuntime.ts messageReact(与 threadOwnershipList 同族形态)。
4. 消息查看器 UI(src/views/ImManagement.vue):
   - 反应面板显隐双条件: 选中消息带 providerMessageId 且所在通道 canReact(实例 id 经健康检查合并 instanceId 锚定)—— 诚实显隐;
   - 预设五枚(👍 ✅ 🎉 👀 ❤️)一键附加 + 自定义 emoji 输入附加(同门有界) + 逐 emoji 移除(下拉选预设);
   - 平台移除语义差异原生注记(Discord 逐 emoji / Telegram 整体清除);
   - 会话参照与快速回复同源纪律(to = 原会话 chat_id, 非发送者);
   - ChannelInfo 增 instanceId/canReact 字段(channel:list 合并), 不与配置驱动行形态相悖。
5. 出站多块声明: 反应锚定主 id(platformMessageIds[0], 首块) —— 逐块反应 UI 留 backlog(多块消息逐块反应的产品语义未定义, 不编造)。

## 五 偏离与如实声明

- v1 不预取 Telegram 会话允许反应集(openclaw getTelegramAllowedReactions): 非法字形由平台拒绝诚实透传; 预取面(点击前过滤不可用 emoji)留 backlog。
- 自定义 emoji 移除未提供(移除下拉仅预设): 自定义移除需先附加再知平台 id 形态, v1 语义未闭合; 留 backlog, 不编造。
- 反应操作不设审批: 与 ack 句柄同风险级(不发送内容, 平台写操作可逆); openclaw react readPolicy 亦为最轻档。审计面(操作留痕)留 backlog。
- edit/unsend/pin 未引入: PROVIDER_WRITE 档动作需独立治理设计(编辑内容重写/撤回不可逆), 留 backlog。
- 多实例同 kind 通道: 能力按实例 id 锚定(channel:list 每实例一行), UI 合并按 kind 取首行 —— 单实例部署形态如实, 多实例合并语义留 backlog。
- UI 面板/注记无自动化测试面(el-table/ElMessage 在视图测试 stub 不渲染), 由类型门禁与人工查看保证; handler 纪律以 IPC 测试矩阵钉住。

## 六 测试

- 新增 tests/unit/ipc-message-react.test.ts 8 例(A 合法 add 参照全集透传 / B remove 不改写 / B2 非法 action 归一 add / C 参照缺位拒绝 / D emoji 空与超界拒绝 / E 通道缺位与无原语诚实拒绝 / F 原语抛错透传 / G trim 归一)。
- tests/unit/ipc-channel-registry.test.ts channel 域 expectedCount 11 → 12(三方一致性守卫: registry 常量 ↔ handler 注册 ↔ preload 字面量)。
- 定向: 2 测试文件 164 passed / 0 failed, 零回归。
- 门禁: eslint 改动文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## Backlog 增量

- Telegram 会话允许反应预取面(getTelegramAllowedReactions 等价, 点击前过滤不可用 emoji)。
- 自定义 emoji 移除语义闭合; 逐块反应产品语义定义后落地。
- edit/unsend/pin 动作面(PROVIDER_WRITE 档治理设计先行); 反应操作审计留痕。
- 多实例同 kind 通道的能力合并语义。
- 既有挂账延续: 永久模式表通道口径扩展(Slack/飞书族/企微); 断点续投能力声明扩展 WhatsApp/企微/公众号; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257); 全集消费面 UI(逐块独立面)。
