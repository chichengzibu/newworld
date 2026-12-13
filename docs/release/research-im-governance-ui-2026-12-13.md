# 调研: IM 治理开关面 —— 群聊提及门控(requireMention) + 回复引用治理(replyToMode) UI 化(inc-259)

日期: 2026-12-13 · 迭代: inc-259 · 主题: IM 治理面 · UI 开关面(renderer)
取证存档: .tmp-build-logs/inc259-extensions.json, inc259-ext-dirs.json, list-inc259*.mjs(openclaw main 活体实取)

## 一、现状与问题

inc-247/248 已建隐式提及策略与 implicitMentions UI 开关面(仅产出证据的三平台展示), inc-254 建 GroupReplyPolicy + IMConfig.requireMention 通道配置, inc-258 建 ReplyToMode 纯函数 + replyToMode/replyToModeByChatType 配置面 —— 但 requireMention 与 replyToMode 均无 UI 出口: 用户只能手改配置文件, 配置闭环断裂。本迭代把治理面 UI 化, 补齐配置闭环。

原计划延续「其余平台活性原语取证」(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ), 活体枚举后证据路径弱, 转向 UI 主题(见二)。

## 二、取证(openclaw main, 活体实取)

- extensions 全量枚举(inc259-extensions.json, 199 项): 消息通道扩展仅 discord/feishu/slack/telegram/whatsapp(+slack-huddles 变体); 无 rocket.chat/dingtalk/wecom/wechat-mp 扩展 —— 本项目其余平台的活性原语取证在 openclaw 无对应物, 该证据路径弱, 挂账。
- extensions/tencent/src = 404(inc259-ext-dirs.json): tencent/ 为腾讯模型 provider(api.ts/index.ts), 非 QQ 通道扩展。
- extensions/whatsapp/src 162 文件仅 reaction 族(channel-react-action.ts/reaction-level.ts/reaction-target.ts/approval-reactions.ts), 无 typing/presence 文件 —— 活性原语在他平台证据不足。
- openclaw 本体为配置文件驱动(无 GUI 配置面): requireMention/replyToMode/replyToModeByChatType/implicitMentions 均为 channels.<id>.* 配置键(docs/channels/*.md); 本项目 GUI 配置面是差异化优势 —— UI 化是放大既有优势而非补课。
- 本项目消费面事实: requireMention 由 InboundBridge ack 门消费(inc-254); replyToMode/replyToModeByChatType 由同通道回复路径消费(inc-258); implicitMentions 三平台已有 UI 先例(inc-248, 死开关不展示纪律)。

## 三、方案与实现

1. src/views/ImManagement.vue 编辑对话框:
 - 群聊提及门控 el-form-item + el-switch(全平台展示): formData.requireMention === true 显式布尔绑定; setRequireMention 写显式 true/false(缺位 = false, 逐条回复既有行为保留)。openclaw channels.<channel>.requireMention 等价。
 - 回复引用治理(仅 REPLY_METADATA_KINDS = im-feishu/im-lark/im-telegram/im-slack/im-discord 展示, 死开关不展示纪律同 inc-248): 回复引用 el-select(正常携带(回复参照/线程) = all / 顶层发送(剥离回复参照) = off); 私聊引用覆盖 + 群聊引用覆盖 el-select(空值 = 跟随通道级(缺位)/all/off)。
 - setReplyToMode: 归一收显式 off/all, 非法值诚实回落 all(resolveReplyToMode 同构); setReplyToModeByChatType: 空值 → 删除键(缺位保留通道级语义, openclaw unset 等价), off/all → 写键。
2. 零新增 IPC/事件面: 配置经既有 handleSave → IMConfigStore.set 透传(与 inc-248 implicitMentions 同路径)。

**偏离如实声明**:

- 回复引用治理仅五消费平台展示: Rocket.Chat/钉钉/企微/公众号无回复元数据消费路径(InboundBridge 同通道回复路径未接线), 不展示死开关;
- first/batched 模式不入 UI(v1 仅 off/all, inc-258 已声明);
- 每群覆盖 accounts.*/groups.<chatId> 不入 UI(单账号通道模型, inc-258 已声明);
- requireMention 不做每群覆盖(backlog)。

## 四、测试

- tests/unit/views/ImManagement.test.ts +6 例(全文件 78 例): requireMention 全平台展示(im-feishu/im-telegram/im-rocket 回环); setRequireMention true/false 显式写; 回复引用三面仅五平台展示(im-rocket/im-dingtalk 不展示); setReplyToMode 归一(off 保留/非法值回落 all); setReplyToModeByChatType 空值删键({group:"off"} → {group:"off",direct:"all"} → {direct:"all"}); handleSave payload 携带三配置(requireMention:true/replyToMode:"off"/replyToModeByChatType:{group:"off"})。
- 回归: reply-to-mode.test.ts + inbound-bridge.test.ts 35 passed(2 文件)。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 2 个改动文件 0 错 0 警。
- 定向: ImManagement.test.ts 78 passed(1 文件); 回归 35 passed(2 文件)。
- 全量: 6671 passed / 0 failed / 36 skipped(6707 例; 506 文件: 504 passed + 2 既有环境门控 skip, 509.13s; 较 inc-258 基线 6665/0/36 位移恰为 +6 例净增 —— ImManagement 视图 6 例, 零回归)。

## 六、Backlog(如实挂账)

- first/batched 单次模式(多 payload 投递周期模型, inc-258 挂账);
- Slack 域缺省 off 差异化(inc-258 挂账); 每群覆盖 accounts.*/groups.<chatId>(inc-258 挂账);
- requireMention 每群覆盖(本迭代挂账); bot 线程策略(inc-256 挂账);
- 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ)—— openclaw 无对应扩展, 需转向官方平台文档直取(open.feishu.cn 等当前网络不可达, 持续挂账);
- root_id 直发线程接线/chat_mode 检测与 hydration(inc-257 挂账); 跨目标继承禁止 + 话题自动锚点(inc-257 挂账);
- quote 文本(inc-255 挂账); Slack 父消息删除回落(inc-255 挂账);
- 钉钉 getsendresult(inc-241 挂账); config-driven 失败治理 + dispatch 核算(inc-242 挂账)。
