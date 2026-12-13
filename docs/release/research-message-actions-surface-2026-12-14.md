# inc-302 调研报告 —— 消息动作面一期(edit/delete/pin/unpin, PROVIDER_WRITE 治理, openclaw 消息原语融合等价)

日期: 2026-12-14
迭代: inc-302
主题: 消息动作面 —— Channel.editMessage/deleteMessage/setPinned 可选能力组 + Discord PATCH/DELETE/pins 与 Telegram editMessageText/deleteMessage/pinChatMessage 实现 + channel:message-action IPC + 消息动作面板(分级门禁)

## 一 问题与动机

- 反应面(inc-244~301)闭合后, 消息本体在平台侧仍是只读盲区: bot 发出的消息无法编辑(发错字只能重发)、无法撤回删除、无法置顶沉淀关键信息。
- openclaw 各平台扩展均有消息动作原语: Discord editChannelMessage/deleteChannelMessage/pinChannelMessage/unpinChannelMessage(api.messages.ts), Telegram editMessageText 族(send-edit.ts)与 pinChatMessage(delivery.pin.ts)。本轮以可选能力组融合一期(Discord + Telegram), 保持诚实缺位与 PROVIDER_WRITE 治理纪律。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc302-openclaw-discord-api-messages.ts(2603B): editChannelMessage(PATCH Routes.channelMessage) / deleteChannelMessage(DELETE) / pinChannelMessage(PUT channelMessagesPin) / unpinChannelMessage(DELETE channelMessagesPin, messageMutation 工厂同构); normalizeDiscordMessageId —— /^[0-9]+$/ 十进制校验非法即抛(消息 id 形态前置防御)。
- inc302-openclaw-telegram-delivery-pin.ts(1124B): maybePinFirstDeliveredMessage —— pinChatMessage(chatId, messageId, {disable_notification: !notify}), notify 缺省关 → 静默置顶; 失败策略 required 抛错否则日志(投递辅助语义)。
- inc302-openclaw-telegram-send-edit.ts(9033B): editMessageTelegram/editMessageReplyMarkupTelegram —— editMessageText 族, message not modified 幂等吞错纪律(isTelegramMessageNotModifiedError 不记日志不抛)。
- GitHub code search 命中面: discord edit/delete/pin 命中 send.messages.ts/runtime.messaging.messages.ts 等动作运行时分发; telegram editMessageText total 33 / pinChatMessage 命中 send-actions.ts 与 bot/delivery.pin.ts; slack chat.update 命中 actions.ts/send.ts(单数 chat.update/pins.add 口径, 未取回实现, 取证未做如实挂账); feishu patch 命中面宽泛(message-send.ts/client.ts 等, 未定位到独立消息更新原语, 取证未做如实挂账)。

## 三 行业交叉参照

- 消息动作的原语谱: Discord 完整四动作(edit/delete/pin/unpin 独立端点) / Telegram 完整四动作(editMessageText/deleteMessage/pinChatMessage/unpinChatMessage, 单数 Bot API 风格) / Slack chat.update/chat.delete/pins.add(取证未做) / 飞书(取证未做)。契约以三方法可选能力组表达(edit/delete/setPinned 布尔并集 pin/unpin), 平台端点差异在实现内收敛。
- 破坏性治理分级: 删除不可逆(确认对话框门禁) / 编辑经输入确认(prompt 门禁, 内容显式) / 置顶可逆(直发)。与 inc-301 清除反应确认门禁同族纪律(PROVIDER_WRITE 档治理设计先行)。
- 消息 id 形态前置校验是开放平台通用防御: Discord 十进制 / Telegram 数字 —— 非法 id 不打平台即抛(成本前置, openclaw normalizeDiscordMessageId 等价融合)。
- 静默置顶(disable_notification)是 Telegram 侧通知治理事实: openclaw notify 缺省关等价, 避免置顶打扰会话成员。

## 四 设计与实现

1. 契约(electron/contracts/types.ts):
- editMessage?(params: {chatRef; messageRef; text}) / deleteMessage?(params: {chatRef; messageRef}) / setPinned?(params: {chatRef; messageRef; pinned}) —— 可选能力组, 无对应原语平台不实现; 抛错 = 平台事实; 一期 Discord + Telegram(取证在案), Slack/飞书族不实现(取证未做, 不编造)。
2. DiscordChannel(openclaw api.messages.ts 融合等价):
- editMessage: PATCH /channels/{ch}/messages/{msg} body {content}; 十进制校验; 空 text 抛;
- deleteMessage: DELETE 同端点; 十进制校验;
- setPinned: PUT/DELETE /channels/{ch}/pins/{msg}(messageMutation 等价); 十进制校验;
- 未配置 / HTTP 非 2xx 抛错透传(与既有方法同纪律)。
3. TelegramChannel(openclaw send-edit.ts / delivery.pin.ts 融合等价):
- editMessage: editMessageText {chat_id, message_id, text}; 数字校验(message_id Number 化); 空 text 抛;
- deleteMessage: deleteMessage {chat_id, message_id};
- setPinned: pinChatMessage 携 disable_notification: true(静默置顶, openclaw notify 缺省关等价) / unpinChatMessage 无该参数(平台事实如实);
- 平台错误如实透传(callTelegramApi envelope 纪律); message not modified 幂等吞错未融合(Telegram 编辑未变更内容时平台回报 400 message is not modified —— 我们如实抛错不吞, 偏离声明)。
4. IPC 新通道 channel:message-action:
- registry 常量 messageAction + MessageActionRequest/MessageActionView + schema 映射(channel 域 15 → 16);
- handler: 三参照必填 trim / action 四值白名单 / edit 非空 text 诚实拒绝(内容不 trim 透传) / 通道缺位与无原语 supported=false / 平台错误透传;
- 守卫三处同步: registry expectedCount 15→16 / split-guard channel.ts 20→21(标题 channel16+5 + 归档注释) / event-channel-guard 金丝雀 298→299。
5. preload 桥 + d.ts: CHANNEL_MESSAGE_ACTION 常量 + channel.messageAction 方法 + 渲染端类型同步。
6. UI(ImManagement.vue 消息动作面板): 编辑内容(prompt textarea 门禁, 预填当前内容, 非空校验) / 置顶与取消置顶(可逆直发) / 删除消息(确认对话框 warning 门禁, 成功后清选中态); 门控 = 有平台消息 id; 结果提示三分支(成功/无原语/失败透传)。

## 五 偏离与如实声明

- message not modified 幂等吞错未融合(openclaw 吞, 我们如实抛错 —— 平台事实可见性优先, 调用方自决);
- Slack/飞书族不实现(chat.update/消息更新原语取证未做, 不编造; backlog 挂账);
- setPinned 布尔并集 pin/unpin(openclaw 两独立函数, 契约最小面);
- Discord editMessage 仅 content 字段(embeds/组件编辑不在一期, 平台支持但消费面未取证);
- 删除/编辑/置顶作用域为 bot 自身消息(平台权限事实: bot 只能编辑删除自己的消息, Discord 置顶需权限 —— 平台拒绝如实透传);
- Telegram pin 静默(disable_notification true)为缺省口径(openclaw notify 对象可选, 我们一期固定静默, 如实声明)。

## 六 测试

- tests/unit/ipc-message-action.test.ts 新文件 6 例: A edit 分派 text 透传 / B delete/pin/unpin 分派 pinned 映射 / C 无原语与通道缺位 supported=false / D 参照缺位非法 action 空 text 诚实拒绝 / E 平台错误透传 / F trim 归一;
- tests/unit/channel-reaction-wiring.test.ts +3: Discord editMessage(PATCH content + 十进制校验 + 空 text 不发请求) / deleteMessage 与 setPinned(URL/method 全断言) / Telegram 四原语(editMessageText/deleteMessage/pinChatMessage 静默/unpinChatMessage 无该参数 + 数字校验);
- 守卫三处计数同步(registry 16 / split 21 / 金丝雀 299);
- 定向 7 文件 286 例全绿(基线 277 + 新增 9, 零回归);
- 门禁: eslint 改动 15 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## 七 Backlog 增量

- 移除: edit/unsend/pin 动作面一期(Discord + Telegram 落地);
- 保留/新增: Slack chat.update/chat.delete/pins.add 原语取证与实现; 飞书消息更新/删除原语取证(im.message.patch/delete)与实现; Discord embeds/组件编辑面; Telegram message not modified 幂等口径再评估; Discord 用户列表 >100 翻页(可选); 反应审计留痕持久化; Telegram 反应计数面可行性再取证(入站 reaction 事件); 飞书反应删除原语取证; 企微 QQ 反应原语与读取面取证; 逐块反应; 永久模式表通道口径扩展; 断点续投能力声明扩展; 多实例能力合并; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257)。
