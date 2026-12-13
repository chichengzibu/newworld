# inc-304 调研报告 —— Slack 消息动作面(edit/delete/pin, openclaw actions.ts 融合等价, 消息动作面第四平台)

日期: 2026-12-14
迭代: inc-304
主题: 消息动作面平台扩展 —— SlackChannel editMessage/deleteMessage/setPinned(chat.update/chat.delete/pins.add/pins.remove) + 契约注释更新 + Slack 动作面测试(契约/IPC 零变化, 消费面自动生效)

## 一 问题与动机

- inc-302 消息动作面一期落地 Discord + Telegram, inc-303 补齐飞书族置顶。Slack 侧 inc-303 取证仅到 gate 枚举层(message-actions.ts 动作名门控), 实际 API 调用面未取回 —— 本轮补齐取证并实现, Slack 消息动作面从诚实缺位转为全动作支持(edit/delete/pin/unpin)。
- Slack ts 形态消息 id(channel + ts 参照)与契约 chatRef/messageRef 同构, 消费面(消息动作面板)零改动自动生效。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc304-openclaw-slack-actions.ts(24515B):
  1. applySlackMessageEdit(editSlackMessage/editSlackRenderedMessage 共享): client.chat.update {channel, ts, text, blocks?}; SLACK_EDIT_TEXT_MAX_BYTES 编辑字节上限 + 超限截断; native data block 被拒(invalid_blocks)时文本回落重试(fallbackPlan 单消息约束);
  2. deleteSlackMessage: client.chat.delete {channel, ts};
  3. createSlackPinUpdater("add"|"remove"): client.pins.add / pins.remove {channel, timestamp}(pinSlackMessage/unpinSlackMessage 工厂等价);
  4. listSlackPins: client.pins.list {channel} → items(置顶存量盘点面, 本轮不融合, backlog);
- inc304-openclaw-slack-api.ts(3135B): 导出面确认 editSlackMessage/deleteSlackMessage/pinSlackMessage/unpinSlackMessage/listSlackPins 全在 src/actions.ts(实取), 其余为 accounts/blocks/threading 等治理面。
- GitHub code search: slack pins.add total 0(openclaw 以 SDK 方法名 pins.add 调用, 字面量搜索 0 命中 —— SDK 封装形态取证); chat.update total 17 / chat.delete total 5 命中 actions.ts 实取一致。

## 三 行业交叉参照

- Slack 消息动作端点形态: chat.update / chat.delete / pins.add / pins.remove 四端点, 参照均为 {channel, ts} —— 与 Discord(消息 id + channel)同构, 与 Telegram(chat_id + message_id)同构; 契约 chatRef/messageRef 抽象在 Slack 域落地为 channel/ts。
- openclaw 编辑面的 blocks/native data 回落链(SLACK_EDIT_TEXT_MAX_BYTES 截断 + invalid_blocks 文本回落)是其富文本渲染体系产物; 我们的编辑面为纯文本契约(text), 回落链不适用(偏离声明)。
- envelope 纪律: Slack 全动作 ok:false 错误形态统一, 消息动作面无 reaction 的 already_reacted/no_reaction 幂等码 —— message_not_found 等错误如实透传不吞(平台事实可见性优先, 与 inc-302 Telegram message not modified 口径同族)。

## 四 设计与实现

1. SlackChannel.slackApiCall 私有公共调用面(inc-304):
- POST https://slack.com/api/{method} + Bearer 鉴权 + JSON body(与 reaction 同口径);
- 未配置 / 缺 botToken / HTTP 非 2xx / envelope ok:false 抛错(无幂等无操作码, 全量如实透传)。
2. SlackChannel 三方法(openclaw actions.ts 融合等价):
- editMessage: chat.update {channel, ts, text}; 空/全空白 text 抛;
- deleteMessage: chat.delete {channel, ts};
- setPinned: pins.add / pins.remove {channel, ts}(pinned 布尔映射)。
3. 契约注释更新: 消息动作组现状(Discord + Telegram + Slack + 飞书族置顶实现; 飞书族 edit/delete 取证未做)。
4. 消费面零改动: channel:message-action handler 已分派三方法, 消息动作面板对 Slack 通道自动生效; IPC/守卫零变动。

## 五 偏离与如实声明

- openclaw blocks/native data 回落链未融合(我们编辑面为纯文本契约; SLACK_EDIT_TEXT_MAX_BYTES 截断纪律未引入 —— Slack chat.update 超限错误如实透传, 不截断谎称完整);
- listSlackPins 置顶存量盘点未融合(契约读取能力定义先行, backlog);
- message_not_found 不吞(与 openclaw SDK 错误透传一致, 与本项目 Telegram message not modified 口径同族);
- Slack ts 参照形态(messageRef = ts 字符串)如实透传, 不做格式校验(平台拒绝如实, 与 reaction 同纪律);
- 飞书族 edit/delete 仍缺位(im.message.patch/delete 原语取证未做, 契约注释如实)。

## 六 测试

- tests/unit/slack-channel.test.ts 新 describe 5 例: editMessage chat.update(URL/method/Bearer/body 全断言) / 空 text 抛错不发请求 / deleteMessage chat.delete / setPinned pins.add 与 pins.remove 双分支 / envelope ok:false 透传加未配置不发请求;
- 定向 4 文件 120 例全绿(新增 5, 零回归);
- 门禁: eslint 改动 3 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## 七 Backlog 增量

- 移除: Slack chat.update/chat.delete/pins.add 实现(本轮落地);
- 保留/新增: Slack listSlackPins 置顶存量盘点(契约读取能力定义先行); 飞书消息更新/删除原语取证(im.message.patch/delete)与实现; Discord embeds/组件编辑面; Slack blocks 编辑面(blocks 契约扩展设计先行); Telegram message not modified 幂等口径再评估; Discord 用户列表 >100 翻页(可选); 反应审计留痕持久化; Telegram 反应计数面可行性再取证(入站 reaction 事件); 飞书反应删除原语取证; 飞书 listPins 置顶存量盘点; 企微 QQ 反应原语与读取面取证; 逐块反应; 永久模式表通道口径扩展; 断点续投能力声明扩展; 多实例能力合并; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257)。
