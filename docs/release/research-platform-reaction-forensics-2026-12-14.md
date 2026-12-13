# inc-298 调研报告 —— Discord/Slack/飞书族预取原语取证与 Discord 反应归一融合(openclaw normalizeReactionEmoji 等价)

日期: 2026-12-14
迭代: inc-298
主题: 预取原语取证收口 —— Discord/Slack/飞书族无允许集原语(0 命中诚实缺位结论) + Discord 反应 emoji 归一融合(openclaw send.shared.ts normalizeReactionEmoji 等价: 自定义显示形态解包 + 变体选择符剥离)

## 一 问题与动机

- inc-295 允许反应预取落地时声明: v1 仅 Telegram 实现, Discord/Slack/飞书族诚实 supported=false, 预取原语取证留 backlog。本轮收口该取证: 回答「其余平台是否真的没有允许集原语」, 避免缺位声明停留在推测。
- 取证同时发现 Discord 反应面的真实融合缺口: openclaw normalizeReactionEmoji 对自定义表情显示形态 <a?:name:id> 解包为 name:id 标识符 + 变体选择符剥离; 我方 DiscordChannel.reaction 仅 trim + encodeURIComponent —— 自定义表情带尖括号提交会被 Discord 端点拒绝(显示形态非端点接受形态), 带变体选择符的 emoji 提交形态与平台归一口径不一致。

## 二 活体取证

本迭代经 api.github.com 代码搜索与 contents 抓取新鲜取证(fetch-inc298.cjs / fetch-inc298b.cjs / fetch-inc298c.cjs / fetch-inc298d.cjs, 归档于 .tmp-build-logs):

- 代码搜索 allowed_reactions path:extensions/discord: 0 命中; path:extensions/slack: 0 命中 —— Discord/Slack 扩展无允许集原语(与平台 API 事实一致: Discord REST 无通道级反应允许集端点, Slack reactions.add/remove 无允许集查询)。
- 代码搜索 reactions path:extensions/discord: 36 命中; 抓取归档 inc298-openclaw-discord-send-reactions.ts(3352B): react/remove 经 normalizeReactionEmoji 编码后 PUT/DELETE; 另有 removeOwnReactionsDiscord(读消息反应 → me 过滤 → 逐个删除 = 移除本 bot 全部反应)与 fetchReactionsDiscord(反应读取面含用户列表)—— 读取/审计面原语存在, 留 backlog 反应审计留痕消费。
- 抓取归档 inc298-openclaw-discord-send-shared.ts(13348B): normalizeReactionEmoji 纪律 —— trim/空抛错; /^<a?:([^:>]+):(\d+)>$/ 命中 → name:id 标识符; 否则剥离 U+FE0E/U+FE0F; 最后 encodeURIComponent。buildReactionIdentifier: {id,name} → name:id 或 name(读取面标识符构造)。
- 飞书: 代码搜索 path:extensions/feishu reaction 30 命中; 抓取归档 inc298-openclaw-feishu-reactions.ts(3315B) —— im.messageReaction.create(emoji_type)/delete(reaction_id)/list(分页+操作者信息)。飞书反应模型是 emoji_type 封闭枚举(无 Unicode 字形允许集概念), 无允许集原语; 我方 inc-249/252 已实现 reaction(emoji_type 封闭枚举 + FeishuFamilyLiveness 双域共享), 与 openclaw 模型同构。
- Slack: 我方 inc-246 已有 normalizeSlackEmojiName shortcode 映射(👀 → eyes)+ 幂等纪律(already_reacted/no_reaction 视为无操作), 与 openclaw 取证口径一致, 无缺口。
- 取证结论: 允许集预取原语 Telegram 独有(available_reactions 是 Telegram 会话级配置能力); Discord/Slack/飞书族 supported=false 是平台事实非实现欠账, 缺位声明成立。

## 三 行业交叉参照

- Discord 自定义表情两种形态: 显示形态 <:name:id>(消息渲染用)与端点形态 name:id(reactions 端点 URL 段用)—— 混用即 404/400; openclaw 以解包归一, 我方等价融合。
- 变体选择符剥离是跨平台通用纪律(Telegram inc-295 / Discord inc-298 同族): 同一字形 U+FE0E/U+FE0F 两种码点形态, 平台归一后提交避免形态不一致拒绝。
- 飞书 emoji_type 枚举制 vs Telegram/Unicode 字形制: 中文平台生态的枚举制(飞书/企微)与 Unicode 制是两套心智, 契约层以各平台原语语义如实声明, 不强行归一(与 inc-246 Slack shortcode 映射同族判断)。

## 四 设计与实现

1. 新模块 electron/channel/DiscordReactionEmoji.ts:
   - normalizeDiscordReactionEmoji(raw): 非字符串 → undefined; trim 空 → undefined; /^<a?:([^:>]+):(\d+)>$/ 命中 → name:id; 否则剥离 U+FE0E/U+FE0F; 剥后空 → undefined(诚实拒绝)。
   - 纯函数无副作用; 编码留通道侧(偏离声明: openclaw normalize 含 encodeURIComponent, 我方拆分归一与编码两职责)。
2. DiscordChannel.reaction 消费: ref.emoji → normalizeDiscordReactionEmoji → undefined 抛错(需要非空 emoji 纪律不变)→ encodeURIComponent 拼 URL。PUT/DELETE 语义与鉴权零变化。
3. 契约注记: Channel.allowedReactions 注释补取证结论(Discord/Slack/飞书族无允许集原语, inc-298 活体取证 0 命中, supported=false 诚实缺位)—— 缺位声明从推测升级为取证事实。
4. UI 无变化: 反应面板自定义输入本就接受任意 1-64 码点字符串, name:id / <:name:id> 输入经通道归一即正确提交; Discord 无允许集预取 → 面板不过滤(与 inc-295 诚实退化纪律一致)。

## 五 偏离与如实声明

- 归一与编码拆分: openclaw normalizeReactionEmoji 单函数含 encodeURIComponent; 我方模块纯函数(归一)+ 通道编码 —— 职责拆分, 行为等价(URL 形态一致), 声明在案。
- openclaw 空输入抛错在 normalize 内; 我方空/仅变体选择符归一为 undefined, 通道侧抛错 —— 失败时机后移一层, 错误语义不变(需要非空 emoji), 声明在案。
- 非数字 id 显示形态(<:party:abc>)不解包原样透传: openclaw 正则同口径(id 必须数字), 平台拒绝如实透传, 不猜。
- 飞书/Lark 族与企微/QQ 不在本轮范围: 飞书取证结论为无允许集原语(模型不同构); 企微/QQ 反应原语与允许集面此前未取证, 维持 backlog。
- openclaw Discord 读取面原语(removeOwnReactions/fetchReactions)本轮不消费: 属反应审计留痕面, 留 backlog 专项(契约扩展需设计先行)。

## 六 测试

- 新增 tests/unit/discord-reaction-emoji.test.ts 5 例: 自定义显示形态解包(<: 与 <a: 与 trim)/裸 name:id 通过/变体选择符剥离(U+2764 两形态 + ZWJ 序列表外形)/空与仅变体选择符与非字符串 undefined/非数字 id 不解包原样透传。
- channel-reaction-wiring.test.ts Discord 段追加 2 例(真 fetch mock): <:party:123456789> → URL 含 party%3A123456789; U+2764 U+FE0F → URL 含 %E2%9D%A4(无 FE0F)。
- 定向 2 文件 33 passed 零回归; 三道门禁(eslint / vue-tsc / tsc node)全 0; 全量基线见提交记录。

## 七 Backlog 增量

- 反应审计留痕面消费(openclaw fetchReactionsDiscord/listReactionsFeishu 等价读取原语 + IPC + 查看器呈现, 契约扩展设计先行)。
- Discord removeOwnReactions 等价(移除本 bot 全部反应, 读+删组合原语, 契约语义扩展设计先行)。
- 企微/QQ 反应原语与允许集面取证(未取证不声明)。
- 自定义表情名称/资产面取证(userbot 或未来 Bot API 原语)。
- edit/unsend/pin 动作面(PROVIDER_WRITE 档治理设计先行)/ 逐块反应。
- 永久模式表通道口径扩展(Slack 下划线错误码 / 飞书族 / 企微措辞取证后融合)。
- 断点续投能力声明扩展(WhatsApp / 企微 / 公众号)。
