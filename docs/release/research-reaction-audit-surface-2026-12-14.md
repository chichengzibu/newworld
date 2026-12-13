# inc-299 调研报告 —— 反应审计留痕面一期(openclaw 读取原语融合等价, 契约扩展设计先行)

日期: 2026-12-14
迭代: inc-299
主题: 消息反应读取面 —— Channel.listMessageReactions 可选能力 + Discord fetchReactionsDiscord / 飞书 listReactionsFeishu 融合等价实现 + channel:message-reactions IPC + 反应面板显式读取(审计留痕消费面)

## 一 问题与动机

- inc-294/295/296 闭合了反应写入面(附加/移除/允许集过滤/自定义表情); inc-298 取证发现 openclaw 还有读取面原语: fetchReactionsDiscord(消息反应存量 + 用户列表)与 listReactionsFeishu(分页枚举 + 操作者信息)。写入之后「这条消息上现在有什么反应、谁加的」不可见 —— 审计留痕面缺位。
- 读取面是反应链路的只读闭环: 操作者能看见平台侧反应事实(存量计数 + 飞书操作者明细), 而非盲操作。本轮以契约扩展设计先行落地一期。

## 二 活体取证

取证材料复用 inc-298 轮归档(.tmp-build-logs, 均为 api.github.com 活体实取):

- inc298-openclaw-discord-send-reactions.ts(3352B):
  1. fetchReactionsDiscord: GET 消息 → message.reactions[] → buildReactionIdentifier 构造标识符(自定义 {id,name} → name:id, 标准 → name)→ 逐反应 listMessageReactionUsers(用户列表, limit 封顶 100); 摘要形态 {emoji:{id,name,raw}, count, users:[{id,username,tag}]};
  2. removeOwnReactionsDiscord: 读消息反应 → reaction.me 过滤 → 逐个 DELETE(移除本 bot 全部反应组合原语)—— 留 backlog 专项。
- inc298-openclaw-feishu-reactions.ts(3315B): listReactionsFeishu —— im.messageReaction.list 分页枚举(emojiType 过滤可选), 行形态 {reactionId, emojiType, operatorType: app/user/unknown, operatorId}; 分页纪律: has_more → page_token 必备缺位抛错; 重复 token 抛错(seenPageTokens 环守卫)。
- inc298-openclaw-discord-send-shared.ts(13348B): buildReactionIdentifier —— emoji.id && emoji.name → name:id, 否则 name ?? ''(标识符构造口径)。
- 平台事实(契约能力边界依据): Telegram Bot API 无反应枚举原语(机器人不可见谁反应了); Slack 无 get-reactions 端点(反应随消息体携带, 无独立读取原语)。两平台不实现, IPC 诚实 supported=false。

## 三 行业交叉参照

- 反应读取的三种形态谱: 无原语(Telegram) / 存量+用户(Discord, N+1 调用成本) / 分页明细+操作者(飞书)。契约以平台原生形态如实回报, 不强行归一(与 inc-298 emoji 形态不归一判断同族)。
- 分页环守卫(seenPageTokens)是开放 API 分页枚举的通用防御: 缺 token 抛错 + 重复 token 抛错, openclaw 口径等价融合。
- 审计面读取是低频操作 —— 显式按钮触发优于自动拉取(与 inc-295 预取的自动性区分: 预取是写操作的前置知识, 读取是独立审计意图)。

## 四 设计与实现

1. 契约(electron/contracts/types.ts):
   - ChannelReactionOperator { id; kind: 'app' | 'user' | 'unknown' }(openclaw feishu operator 等价);
   - ChannelReactionSummary { emoji(平台原生形态); count; operators?(缺位 = 未回报, 不编造) };
   - Channel.listMessageReactions?(params: {chatRef; messageRef}) 可选能力 —— 无枚举原语平台不实现, 返回数组(空数组 = 诚实空集), 抛错 = 平台事实。
2. DiscordChannel.listMessageReactions(openclaw fetchReactionsDiscord 一期等价):
   - GET /channels/{ch}/messages/{msg}(Bot 鉴权) → reactions[] → 标识符构造(name:id / name, 空标识跳过) + count;
   - 用户列表 N+1 v1 不拉(审计面 v1 = 存量盘点, operators 缺位, 偏离声明);
   - 非数组 → [](诚实空集, inc-295 纪律一致); 未配置/HTTP 非 2xx 抛错。
3. FeishuFamilyLiveness.listMessageReactions(openclaw listReactionsFeishu 等价, inc-252 双域共享):
   - feishuApi 方法联合扩展 GET(查询串调用方拼 path);
   - 分页枚举: has_more → page_token 缺位抛错/重复抛错(环守卫); 行提取(空 emoji_type 跳过 —— 偏离声明);
   - 按 emoji_type 聚合: 首现序保序, count = 实例数, operators = 逐实例明细(operator_type 非 app/user → unknown, operator_id 缺位空串)。
   - FeishuChannel / LarkChannel 委托(与 reaction/typing 同模式)。
4. IPC channel:message-reactions(registry 常量 + MessageReactionsRequest/View + schema 穷尽):
   - 三参照必填 trim; 通道缺位/无原语 → supported=false(诚实缺位非错误);
   - 原语回报逐条拷贝(view 新对象, 与 inc-295 拷贝纪律同构); 平台错误透传。
   - 守卫三处同步: registry expectedCount 13→14 / split-guard channel.ts 18→19(标题与归档注释同步)/ event-guard 金丝雀 296→297。
5. preload 桥 CHANNEL_MESSAGE_REACTIONS + agentRuntime.messageReactions + d.ts 同步。
6. UI(ImManagement.vue 反应面板):
   - 「读取反应」显式按钮 + 结果行(emoji ×count, title 操作者明细) + 诚实注记(无原语/空集/失败);
   - 选中切换与清除选中清审计态(防残留读数错位); 会话参照与快速回复/反应操作同源纪律。

## 五 偏离与如实声明

- Discord 用户列表(listMessageReactionUsers N+1)v1 不拉: openclaw 拉取(limit 封顶); 我方审计面 v1 = 存量盘点, operators 缺位如实(不编造), 用户列表留 backlog(成本与收益权衡)。
- 飞书空 emoji_type 行跳过: openclaw 保留空形态; 我方无标识无呈现价值跳过(偏离声明)。
- Telegram/Slack 不实现读取原语: 平台事实(无枚举原语), supported=false 诚实缺位 —— 与 inc-298 取证结论一致。
- 审计读取显式按钮触发(非自动): 低频操作不自动打平台(与预取的自动性有意区分, 设计判断声明)。
- removeOwnReactionsDiscord(移除本 bot 全部反应)本轮不消费: 契约语义扩展(逐 emoji 移除 vs 全量移除)需设计先行, 留 backlog。
- 飞书/Lark 聚合顺序为首现序(稳定可解释), 非平台排序(平台未回报排序语义)。

## 六 测试

- 新增 tests/unit/ipc-message-reactions.test.ts 8 例: A 回报透传 / A2 拷贝纪律 / B 无原语 supported=false / B2 通道缺位 / C 参照缺位拒绝 / C2 trim 归一 / D 空数组诚实空集 / E 错误透传。
- channel-reaction-wiring.test.ts 追加 2 例: Discord 读取映射(标准+自定义标识符+空标识跳过) / reactions 缺位空集+未配置抛错。
- feishu-liveness.test.ts 追加 5 例: 单页聚合(URL/method/鉴权头断言) / 分页环守卫(重复 token 抛错+page_token 携带) / 缺 token 抛错 / operator 缺位 unknown+空 emoji_type 跳过 / 未配置抛错。
- 守卫三处计数同步(registry 14 / split 19 / 金丝雀 297)。
- 定向 6 文件 261 例零回归(修正 2 例断言正则中文化); 三道门禁(eslint 17 文件 / vue-tsc / tsc node)全 0; 全量基线见提交记录。

## 七 Backlog 增量

- Discord 用户列表(listMessageReactionUsers N+1 封顶消费, operators 明细补齐)。
- Discord removeOwnReactions 等价(移除本 bot 全部反应, 契约语义扩展设计先行)。
- Telegram 反应计数面可行性再取证(Bot API 更新流 reaction 事件若可得, 入站侧计数累积为超越面)。
- 反应审计留痕持久化(读取快照落盘供历史检视, 存储设计先行)。
- 企微/QQ 反应原语与读取面取证(未取证不声明)。
- edit/unsend/pin 动作面(PROVIDER_WRITE 档治理设计先行)/ 逐块反应。
- 永久模式表通道口径扩展 / 断点续投能力声明扩展。
