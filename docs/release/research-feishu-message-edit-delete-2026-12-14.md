# inc-305 调研报告 —— 飞书族消息编辑/删除(im.message.update/delete 融合等价, 消息动作面四平台全动作达成)

日期: 2026-12-14
迭代: inc-305
主题: 消息动作面收官 —— FeishuFamilyLiveness editMessage/deleteMessage(PATCH/DELETE im/v1/messages) + 双域委托 + 契约注释更新(四平台全动作) + 飞书编辑/删除测试(契约/IPC 零变化, 消费面自动生效)

## 一 问题与动机

- inc-302~304 后消息动作面已覆盖 Discord/Telegram/Slack/飞书族置顶, 仅剩飞书族 edit/delete 诚实缺位(inc-303/304 取证未定位到独立原语文件, 挂账)。本轮定向取证(im.message.patch / im.message.delete 精确搜索)命中 send.ts 与 streaming-card.ts —— 原语存在, 融合落地, 消息动作面四平台全动作达成。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- inc305-openclaw-feishu-send.ts(16434B): 消息编辑双路径 —— 卡片消息 im.message.patch(path {message_id}, data {content:卡 JSON}) + assertFeishuApiSuccess; 文本消息 im.message.update(path {message_id}, data {msg_type post, content post 构建}) + buildFeishuPostMessageContent 富文本构建 + assertFeishuPostWithinEnvelope 信封校验。
- inc305-openclaw-feishu-streaming-card.ts(17388B): 流式卡片丢弃路径 im.message.delete(path {message_id}) + code !== 0 抛错(与本项目 feishuApi 口径同构) —— 删除原语消费面实证。
- GitHub code search: im.message.patch total 1(send.ts) / im.message.delete total 3(streaming-card.ts + traces) / updateMessage deleteMessage 字面量 total 0(SDK 方法名形态, 与 inc-304 Slack pins.add 同族取证现象)。

## 三 行业交叉参照

- 飞书消息更新的双端点形态: 卡片 PATCH(content 卡 JSON)与文本 UPDATE(msg_type post)分离; 我们的编辑面为纯文本契约, 以 PATCH /im/v1/messages/{id} + msg_type text + content {text} 口径落地(端点同 PATCH, openclaw post 形态为其富文本渲染体系产物, 偏离声明)。
- 删除原语在 openclaw 的消费面为流式卡片丢弃(discard)而非用户动作 —— 端点同构(im.message.delete), 语义迁移到我们的 deleteMessage 无差异(平台端点不携带语义)。
- 双域共享纪律复用(inc-252): editMessage/deleteMessage 状态机域无关, FeishuChannel/LarkChannel deps 注入(会话参照 void 如实, 与 typing/setPinned 同纪律)。

## 四 设计与实现

1. FeishuFamilyLiveness(inc-252 双域共享):
- editMessage(messageRef, text): PATCH /open-apis/im/v1/messages/{message_id} body msg_type text + content JSON.stringify(text); 空/全空白 text 抛; 未配置/无 token 抛错(setPinned 同纪律); code !== 0 抛错透传;
- deleteMessage(messageRef): DELETE /open-apis/im/v1/messages/{message_id}(无 body); 同纪律;
- feishuApi 方法联合扩展 PATCH(inc-299 GET 扩展同族机制)。
2. FeishuChannel/LarkChannel 委托: editMessage/deleteMessage 锚定消息 id, 会话参照不使用(void 如实声明)。
3. 契约注释更新: 消息动作组现状 = 四平台全动作实现(Discord + Telegram + Slack + 飞书族 edit/delete/pin 全量)。
4. 消费面零改动: channel:message-action handler 已分派, 消息动作面板编辑/删除按钮对飞书族自动生效; IPC/守卫零变动。

## 五 偏离与如实声明

- 编辑 content 口径 msg_type text(openclaw 文本走 post 富文本 + 卡片走 patch 卡 JSON 双路径; 我们纯文本契约单路径, 端点同 PATCH);
- openclaw assertFeishuPostWithinEnvelope 信封校验未融合(纯文本编辑面体量小, 平台拒绝如实透传);
- 飞书删除原语 openclaw 消费面为流式卡片丢弃(语义迁移无差异, 如实记录);
- 飞书族编辑/删除作用域为 bot 自身消息(平台权限事实, 拒绝如实透传);
- Lark 域同口径(域注入点差异唯一, 测试钉住)。

## 六 测试

- tests/unit/feishu-liveness.test.ts 新 describe 5 例: editMessage PATCH(URL/method/Bearer/body msg_type+content 全断言) / 空与全空白 text 抛错不发请求 / deleteMessage DELETE 无 body / Lark 域委托同口径 / code !== 0 抛错透传加未配置零请求;
- 定向 4 文件 125 例全绿(新增 5, 零回归);
- 门禁: eslint 改动 5 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## 七 Backlog 增量

- 移除: 飞书消息更新/删除原语实现(本轮落地, 消息动作面四平台全动作达成);
- 保留/新增: Slack listSlackPins 置顶存量盘点(契约读取能力定义先行); 飞书 listPins 置顶存量盘点; Discord embeds/组件编辑面; Slack blocks 编辑面(blocks 契约扩展设计先行); 飞书 post 富文本编辑形态(契约扩展设计先行); Telegram message not modified 幂等口径再评估; Discord 用户列表 >100 翻页(可选); 反应审计留痕持久化; Telegram 反应计数面可行性再取证(入站 reaction 事件); 飞书反应删除原语取证; 企微 QQ 反应原语与读取面取证; 逐块反应; 永久模式表通道口径扩展; 断点续投能力声明扩展; 多实例能力合并; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257)。
