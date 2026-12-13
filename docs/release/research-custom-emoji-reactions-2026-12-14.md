# inc-296 调研报告 —— custom_emoji 消费面(openclaw 数字判别纪律融合等价, custom:<id> 标记约定)

日期: 2026-12-14
迭代: inc-296
主题: custom_emoji(付费自定义表情)消费面 —— 允许集 custom:<id> 标记回传 + Telegram reaction 纯数字判别 custom_emoji_id payload + 反应面板会话自定义表情呈现与按 id 提交(openclaw reactMessageTelegram 数字判别纪律等价)

## 一 问题与动机

- inc-295 允许反应预取落地时, custom_emoji(付费自定义表情)被声明为 v1 不消费: 自定义 id 无 UI 呈现形态, 不编造; 消费面留 backlog。这造成两处诚实缺口:
  1. 会话允许集里若有 custom_emoji 项, 预取面直接丢弃 —— 用户看不到本会话可用的自定义表情, 也就无法使用;
  2. 即使知道 id, 提交面也缺位 —— inc-294 reaction 原语 add 分支恒落 [{type:emoji, emoji}] payload, Telegram 平台对 custom_emoji 需要 [{type:custom_emoji, custom_emoji_id}] 形态, 数字 id 经 emoji 类型提交会被平台拒绝。
- openclaw 两处均有成熟纪律: 提交侧 reactMessageTelegram 以 /^\d+$/ 判别纯数字落 custom_emoji payload; 列表侧 emoji-list 动作以 {identifier, type:'custom_emoji'} 形态回传; 错误提示侧引导「直接传 emoji-list 回报的数字 custom_emoji_id」。
- 本轮闭合 backlog 首位: custom_emoji 消费面全链路(提取 → 契约 → 通道 payload → IPC 透传 → UI 呈现与提交)。

## 二 活体取证

本迭代经 api.github.com 代码搜索与 contents 抓取新鲜取证(fetch-inc296.cjs / fetch-inc296b.cjs / fetch-inc296c.cjs / fetch-inc296d.cjs, 归档于 .tmp-build-logs):

- 代码搜索 custom_emoji_id: 19 命中(send-forum-topics / forum-topic-metadata / status-reaction-variants / send-actions / rich-blocks-html / channel-actions / action-runtime / rich-block-model / bot-handlers.event-bindings 等)—— custom_emoji 为 openclaw Telegram 面一等公民。
- 代码搜索 setCustomEmojiReaction: 0 命中 —— 上游无独立自定义表情原语, 统一经 setMessageReaction 的 ReactionType 多态提交(数字判别是唯一提交路径, 与 Telegram Bot API 7.0+ ReactionType[] 多态口径一致)。
- 抓取归档 inc296-openclaw-telegram-send-actions.ts(7090B): reactMessageTelegram 提交纪律 ——
  1. trimmedEmoji = emoji.trim(); remove 或空 → reaction: [](整体清除);
  2. /^\d+$/.test(trimmedEmoji) → [{type:'custom_emoji', custom_emoji_id: trimmedEmoji}];
  3. 否则 → [{type:'emoji', emoji: resolveTelegramReactionEmoji(trimmed) ?? trimmed}](表外回落原样, 平台拒绝口径);
  4. REACTION_INVALID 错误 → warning「Reaction unavailable: X」不抛错(降级语义)。
- 抓取归档 inc296-openclaw-telegram-action-runtime.ts(29439B): emoji-list 动作 —— allowed ?? TELEGRAM_DEFAULT_REACTIONS 截断 limit 后回传, emoji 类型 {name, identifier}, custom_emoji 类型 {identifier: custom_emoji_id, type:'custom_emoji'}; allowed 缺位附 note「All standard Telegram reactions are allowed.」。反应失败提示拼接允许集样本: emoji 全集 + 「numeric custom IDs <id>, <id>」—— 失败后引导用户按 id 重试。
- 抓取归档 inc296-openclaw-telegram-channel-actions.ts(12208B): 工具 schema emoji 参数描述 ——「use a supported Unicode reaction, or pass the numeric custom_emoji_id identifier returned by action:"emoji-list" directly as emoji. arbitrary Unicode may be rejected by Telegram.」—— 数字 id 直传是上游文档化的唯一自定义表情提交路径。
- 交叉核对 inc-295 轮归档 inc295-openclaw-extensions-telegram-src-status-reaction-variants.ts: extractTelegramAllowedReactions 以 custom:<id> 键去重 —— 本轮标记约定与该键形态同源。

## 三 行业交叉参照

- Telegram Bot API 7.0+(ReactionType 多态): setMessageReaction 的 reaction 参数为 ReactionType[] 数组, emoji 与 custom_emoji 多态共存; custom_emoji_id 为 64 位整数 id(付费表情, 超级群/频道主可添加)。平台无表情名原语 —— available_reactions 仅回报 id, 名称/贴纸资产面不在 Bot API 内(任何实现都拿不到名字, 不编造)。
- 数字 id 与 emoji 字形的判别边界: emoji 码点均非 ASCII 数字, /^\d+$/ 判别无歧义(openclaw 口径, 本平台等价融合)。
- 「失败后引导重试」是 openclaw 反应面的闭环设计(REACTION_INVALID → 允许集样本提示); 本平台 inc-295 预取面已把允许集前置可见, 同纪律的另一解(预防优于补救), 两解并存不冲突。

## 四 设计与实现

1. 标记约定(单一事实源, 三处同源):
   - electron/channel/TelegramReactionEmoji.ts 导出 TELEGRAM_CUSTOM_REACTION_PREFIX = 'custom:';
   - electron/contracts/types.ts Channel.allowedReactions 注释声明 custom:<id> 标记回传约定;
   - src/views/ImManagement.vue 本地 CUSTOM_REACTION_PREFIX 常量(渲染进程不可导入 electron 模块, 注释声明同源)。
2. 提取面(TelegramReactionEmoji.extractTelegramAllowedReactionEmoji): custom_emoji 类型 → id trim 后非空 → custom:<id> 入集(与 emoji 归一项共享去重保序); id 缺位/非字符串/空 → 跳过(无 id 不编造标记); 与 openclaw custom:<id> 键去重形态等价。
3. 提交面(TelegramChannel.reaction): trimmed 纯数字(/^\d+$/) → [{type:'custom_emoji', custom_emoji_id: trimmed}]; 否则 [{type:'emoji', emoji: trimmed}](原样提交, 平台拒绝如实透传 —— 与 inc-294 纪律一致); remove → [](不变)。openclaw 数字判别纪律等价。
4. IPC 面(channel:message-react): 无改动 —— emoji 1-64 码点有界校验天然覆盖数字 id(19 位 int64 字符串), 原样透传纪律覆盖; 测试 H 钉住纯数字透传契约。
5. UI 面(ImManagement.vue 反应面板):
   - allowedCustomReactions computed: 允许集内 custom: 前缀项剥离前缀为原始 id;
   - 新增「本会话自定义表情」行: 每 id 一枚按钮(完整 id 呈现 + title 全文), 点击按原始 id 提交(复用 applyReaction);
   - 自定义输入 placeholder 更新「自定义 emoji 或 custom_emoji_id」; 注记补纯数字判别说明;
   - 预设过滤(isReactionDisallowed)不受标记项影响(预设无 custom: 前缀, 比较自然不命中)。

## 五 偏离与如实声明

- openclaw emoji 类型提交经 resolveTelegramReactionEmoji ?? trimmed 回落(表外原样); 我方直接原样提交 ref.emoji.trim() —— 表外 emoji 由平台拒绝并如实透传(inc-294 纪律), 无本地查表改写, 行为等价且少一层间接。
- openclaw emoji-list 动作有 limit 截断(TELEGRAM_EMOJI_LIST_LIMIT); 我方预取面回传全集无截断 —— 信息更全(会话允许集有界, 无截断必要), 无 limit 语义可对标, 如实声明。
- 自定义表情呈现为完整数字 id: 平台无名称/资产原语(getChat available_reactions 仅回报 id), 不编造名称; 呈现形态为「完整 id + title 全文」, 诚实可见。
- 移除下拉仍仅列预设: Telegram 移除语义为整体清除本 bot 反应(reaction: []), custom id 移除与 emoji 移除同归整体清除, UI 不单设 custom 移除入口(平台语义覆盖, 不制造虚假粒度)。
- openclaw REACTION_INVALID 降级为 warning 不抛错; 我方维持抛错透传(inc-294 既定纪律, 调用方/面板如实呈现平台事实)—— 有意偏离, 声明在案。

## 六 测试

- tests/unit/telegram-reaction-emoji.test.ts: custom_emoji 消费用例重写 —— custom:<id> 标记 / 重复 id 去重 / id 缺位与非字符串跳过 / 非对象项跳过 / 前缀常量断言。
- tests/unit/channel-reaction-wiring.test.ts: add 纯数字 emoji(带两端空白)→ custom_emoji payload 真往返断言(trim + type + id)。
- tests/unit/telegram-channel.test.ts: getChat 回报 custom_emoji → custom:<id> 标记(去重保序, emoji 项共存)。
- tests/unit/ipc-message-react.test.ts: H 纯数字 emoji 原样透传(handler 不改写, 通道侧判别)。
- 定向 5 文件 81 passed; 三道门禁(eslint / vue-tsc / tsc node)全 0; 全量基线见提交记录。

## 七 Backlog 增量

- 自定义表情名称/资产面取证: userbot(mtproto) 或 Bot API 未来版本的名称原语 —— 当前平台无此原语, 维持 id 呈现。
- Discord/Slack/飞书族预取原语取证(backlog 原候选 3 顺位)。
- edit/unsend/pin 动作面(PROVIDER_WRITE 档治理设计先行)/ 逐块反应 / 反应审计留痕。
- 永久模式表通道口径扩展(Slack 下划线错误码 / 飞书族 / 企微措辞取证后融合)。
- 断点续投能力声明扩展(WhatsApp / 企微 / 公众号)。
