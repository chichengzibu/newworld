# inc-301 调研报告 —— Discord 移除本 bot 全部反应(openclaw removeOwnReactionsDiscord 融合等价, 组合原语契约扩展)

日期: 2026-12-14
迭代: inc-301
主题: 反应动作面闭环 —— Channel.removeOwnMessageReactions 可选能力 + Discord me 过滤顺序删除实现 + channel:reaction-remove-own IPC + 反应面板清除按钮(确认门禁)

## 一 问题与动机

- inc-294~296 闭合单 emoji 反应写入面(add/remove 逐 emoji), inc-299/300 闭合读取面(存量盘点 + 操作者明细)。但「本 bot 在这条消息上加过的所有反应」无法一次性清除 —— 逐 emoji 移除要求调用方先枚举再逐个删, 审计清理场景(撤回误加反应/会话切换清场)成本高于语义成本。
- openclaw removeOwnReactionsDiscord 提供组合原语: 读消息反应 → me 过滤 → 逐个 DELETE。本轮以契约可选能力融合, 保持诚实缺位纪律(无原语平台不实现)。

## 二 活体取证

本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):

- GitHub code search removeOwnReactions total=7: 命中全在 extensions/discord/(send.ts / send.reactions.ts / runtime-api.ts / actions/runtime.ts 及测试)与 plugin-sdk 守卫测试 —— removeOwnReactions 为 openclaw Discord 扩展独有组合原语, 无跨平台等价物。
- GitHub code search feishu remove reaction total=8, 取回 extensions/feishu/src/reactions.ts(3315B)与 inc-298 归档 inc298-openclaw-feishu-reactions.ts 同尺寸同内容 —— openclaw 飞书扩展只有 listReactionsFeishu 枚举, 无 remove/reactions 删除面(飞书反应删除原语未在 openclaw 消费)。
- GitHub code search slack reaction remove total=20: 命中为 Slack 单数 reactions.remove 消费(inc-246 已取证口径), 无 remove-all 组合原语; Slack 无独立反应枚举端点(inc-298 结论) → 组合原语不可构造。
- 复用 inc-298/300 归档: inc298-openclaw-discord-send-reactions.ts removeOwnReactionsDiscord 全文 —— getChannelMessage → reactions[] 中 reaction.me 真值过滤 → buildReactionIdentifier 标识符 → Set 去重 → Promise.all 逐个 deleteOwnMessageReaction; 空集直接返回 {ok:true, removed:[]}。

## 三 行业交叉参照

- 组合原语的平台可行性谱: Discord 可构造(GET 消息 me 标志 + 逐 emoji DELETE @me) / Telegram 原语天然覆盖(reaction:[ ] 空列表即整体清除本 bot 反应, inc-244 已取证) / Slack 不可构造(无枚举端点) / 飞书族 openclaw 未消费(删除原语存在性未取证, 不编造)。
- 契约以可选能力表达: 不谎称全平台支持, IPC supported=false 诚实缺位; Telegram 不实现是语义覆盖而非能力缺位(如实声明, 避免消费面误读)。
- 破坏性动作治理: 清除全部反应不可逆, UI 侧确认对话框门禁 + 显式按钮(与审计读取的低频显式触发同族纪律)。

## 四 设计与实现

1. 契约(electron/contracts/types.ts):
- Channel.removeOwnMessageReactions?(params: {chatRef; messageRef}): Promise<readonly string[]> —— 移除该消息上本 bot 附加的全部反应, 回报移除清单(平台原生形态标识符); 抛错 = 平台事实; Telegram 不实现(reaction remove 语义已覆盖)/Slack 飞书无原语不实现, 如实声明。
2. DiscordChannel.removeOwnMessageReactions(openclaw removeOwnReactionsDiscord 融合等价):
- GET /channels/{ch}/messages/{msg}(Bot 鉴权) → reactions[] → me === true 过滤 → 标识符构造(name:id / name, 空标识跳过, 与 listMessageReactions 同源) → 顺序逐个 DELETE reactions/{emoji}/@me;
- 去重纪律: 同标识符只删一次(openclaw Set 语义等价, 数组 includes 实现);
- 无 me 反应 / reactions 缺位 → [](诚实空集, 不发 DELETE); HTTP 非 2xx / GET 失败抛错透传;
- 偏离声明: openclaw Promise.all 并行删除, 我们顺序删除(本项目无重试治理面, 顺序对限流更稳, 如实声明)。
3. IPC 新通道 channel:reaction-remove-own:
- registry 常量 reactionRemoveOwn + ReactionRemoveOwnRequest/ReactionRemoveOwnView + schema 映射(channel 域 14 → 15);
- handler: 三参照必填 trim / 通道缺位与无原语 supported=false / removed 拷贝透传 / 平台错误透传(与 inc-299 同构);
- 守卫三处同步: registry expectedCount 14→15 / split-guard channel.ts 19→20(标题 channel15+5 + 归档注释) / event-channel-guard 金丝雀 297→298。
4. preload 桥 + d.ts: CHANNEL_REACTION_REMOVE_OWN 常量 + channel.reactionRemoveOwn 方法 + 渲染端类型同步。
5. UI(ImManagement.vue 反应审计面板): 「清除我的反应」按钮 + ElMessageBox.confirm 确认门禁(破坏性动作) + 结果提示(清除 N 个 / 诚实空集 / 无原语提示 Telegram 用移除按钮 / 失败透传) + 成功后清审计态(防残留读数错位, 与选中切换清态同纪律)。

## 五 偏离与如实声明

- 顺序删除替代 openclaw Promise.all 并行(无重试治理面下限流优先);
- Telegram 不实现该原语(reaction remove 即整体清除, 语义覆盖而非缺位, UI 无原语提示如实引导);
- 飞书族不实现(openclaw 未消费删除面, 原语存在性未取证, 不编造不实现);
- Slack 不实现(无枚举端点, 组合原语不可构造, inc-298 平台事实复用);
- 移除清单为平台原生形态标识符(Discord name:id / name), 不强归一(与读取面同纪律);
- DELETE 部分成功后续失败会抛错(已删部分不回滚) —— 平台无事务语义, 如实透传不谎称原子。

## 六 测试

- tests/unit/channel-reaction-wiring.test.ts +4: me 过滤顺序删除(URL/@me/去重后清单) / 无 me 反应诚实空集不发 DELETE 加 reactions 缺位加未配置 / DELETE 非 2xx 抛错透传加未配置不发请求 / 重复 me 标识符去重只删一次;
- tests/unit/ipc-message-reactions.test.ts +5(新 describe): removed 拷贝透传 / 空集诚实 / 无原语与通道缺位 supported=false / 参照缺位拒绝加 trim 归一 / 平台错误透传;
- 守卫三处计数同步(registry 15 / split 20 / 金丝雀 298);
- 定向 6 文件 277 例全绿(基线 268 + 新增 9, 零回归);
- 门禁: eslint 改动 13 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## 七 Backlog 增量

- 移除: Discord removeOwnReactions 等价(本轮落地);
- 保留/新增: Discord 用户列表 >100 翻页(可选); 反应审计留痕持久化; Telegram 反应计数面可行性再取证(入站 reaction 事件); 飞书反应删除原语取证(im.messageReaction.delete 存在性与消费面); 企微 QQ 反应原语与读取面取证; edit/unsend/pin 动作面; 逐块反应; 永久模式表通道口径扩展; 断点续投能力声明扩展; 多实例能力合并; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257)。
