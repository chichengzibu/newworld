# inc-303 调研报告 —— 飞书族置顶原语(setPinned, openclaw pins.ts 融合等价, 消息动作面平台补齐)

日期: 2026-12-14
迭代: inc-303
主题: 消息动作面平台补齐 —— FeishuFamilyLiveness.setPinned(im/v1/pins POST/DELETE) + FeishuChannel/LarkChannel 双域委托 + 飞书族置顶测试(契约零变化, IPC 零变化)

## 一 问题与动机

- inc-302 落地消息动作面一期(Discord + Telegram)后, 飞书族 setPinned 诚实缺位(supported=false)。inc-303 取证发现 openclaw extensions/feishu/src/pins.ts 有完整置顶原语面(im.pin.create/delete/list) —— 飞书族置顶可融合, 本轮补齐 setPinned。
- 本轮为契约零变化迭代: Channel.setPinned 可选能力 inc-302 已定义, IPC channel:message-action 分派已就绪, 仅平台实现补齐 —— 消费面(消息动作面板置顶按钮)自动生效。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc303-openclaw-feishu-pins.ts(2526B): createPinFeishu(im.pin.create data {message_id}, 返回 normalizePin 形态 messageId/chatId/operatorId/operatorIdType/createTime 可缺位) / removePinFeishu(im.pin.delete path {message_id}) / listPinsFeishu(im.pin.list 分页 chat_id + start_time/end_time + page_size 钳制 1..100 + page_token, has_more/page_token 回报); assertFeishuApiSuccess 口径(与本项目 feishuApi code !== 0 抛错同构)。
- inc303-openclaw-slack-channel-actions.ts(18496B) + inc303-openclaw-slack-message-actions.ts(3139B): Slack 消息动作面为 gate 枚举形态(actions 配置门控 messages/pins 组 → edit/delete/pin/unpin/list-pins 动作名), 实际 API 调用面在 actions.ts/api.ts(本轮未取回实现, Slack 侧取证留后续迭代)。
- GitHub code search: slack chat.delete total 5 / slack pins total 15 / feishu message delete total 40(feishu pins.ts 命中置顶面; 消息删除原语未定位独立文件, 取证未做如实挂账)。

## 三 行业交叉参照

- 飞书置顶端点形态: POST /open-apis/im/v1/pins(body {message_id}) / DELETE /open-apis/im/v1/pins/{message_id} —— 与 Discord pins 端点同构(置顶锚定消息 id, 会话语义由应用侧持有), openclaw SDK 调用(im.pin.*)为同端点封装。
- openclaw listPinsFeishu 分页枚举面(page_size 钳制 1..100 + page_token)是置顶存量盘点能力 —— 本轮不融合(backlog 挂账): 置顶存量盘点非本轮范围, 且契约无对应读取能力定义(契约扩展设计先行纪律)。
- 双域共享纪律复用(inc-252): FeishuChannel/LarkChannel 各注入 deps 闭包, setPinned 状态机域无关(仅 API base 差异由 deps.getBaseUrl 收敛)。

## 四 设计与实现

1. FeishuFamilyLiveness.setPinned(messageRef, pinned)(openclaw pins.ts 融合等价):
- pin → POST /open-apis/im/v1/pins body {message_id}(openclaw im.pin.create 等价);
- unpin → DELETE /open-apis/im/v1/pins/{message_id}(openclaw im.pin.delete 等价, messageRef encodeURIComponent);
- 未配置 / 无 token 抛错(与 reaction/listMessageReactions 同纪律); 平台 code !== 0 抛错透传(feishuApi 既有口径)。
2. FeishuChannel/LarkChannel.setPinned 委托(inc-252 双域共享):
- 置顶锚定消息 id, 会话参照 chatRef 不使用(void 如实声明, 与 typing/listMessageReactions 同纪律)。
3. 契约注释更新: setPinned 能力组现状(Discord + Telegram + 飞书族实现; Slack 取证未做; edit/delete 飞书族取证未做)。
4. 消费面零改动: channel:message-action handler 已分派 setPinned, 消息动作面板置顶/取消置顶按钮自动生效(无原语诚实提示分支不再触发于飞书族)。

## 五 偏离与如实声明

- listPinsFeishu 分页枚举面未融合(backlog: 置顶存量盘点需契约读取能力定义先行);
- Slack edit/delete/pin 未实现(动作面取证仅到 gate 枚举层, 实际 API 调用面未取回, 不编造);
- 飞书族 editMessage/deleteMessage 未实现(im.message.patch/delete 原语未定位取证, 不编造; 契约注释如实);
- 置顶无通知参数(飞书 pin API 无 disable_notification 等价参数, 平台事实);
- createPin 返回的 pin 形态(operatorId 等)未消费(契约 setPinned 为 void, 最小面; 如实声明)。

## 六 测试

- tests/unit/feishu-liveness.test.ts 新 describe 4 例: pin → POST im/v1/pins(URL/method/Bearer/body 全断言) / unpin → DELETE 无 body / Lark 域委托同口径(域注入点差异唯一) / 平台 code !== 0 抛错透传加未配置不发请求;
- 定向 5 文件 233 例全绿(新增 4, 零回归);
- 门禁: eslint 改动 5 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## 七 Backlog 增量

- 移除: 飞书族 setPinned(本轮落地);
- 保留/新增: 飞书 listPins 置顶存量盘点(契约读取能力定义先行); Slack chat.update/chat.delete/pins.add 实际调用面取证与实现; 飞书消息更新/删除原语取证(im.message.patch/delete)与实现; Discord embeds/组件编辑面; Telegram message not modified 幂等口径再评估; Discord 用户列表 >100 翻页(可选); 反应审计留痕持久化; Telegram 反应计数面可行性再取证(入站 reaction 事件); 飞书反应删除原语取证; 企微 QQ 反应原语与读取面取证; 逐块反应; 永久模式表通道口径扩展; 断点续投能力声明扩展; 多实例能力合并; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257)。
