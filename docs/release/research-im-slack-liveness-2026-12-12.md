# IM 活性反馈栈 · Slack 扩展：reactions shortcode 原语 + auth.test 身份 + app_mention mention 事实 调研与实现报告（inc-246）

日期：2026-12-12 ｜ 迭代：inc-246 ｜ 主线：IM 维度对标 —— inc-243/244/245 活性反馈栈（typing → DM ack → group-mentions ack）向第三平台 Slack 扩展

## 一、现状与问题

活性反馈栈此前仅覆盖 Telegram/Discord 两平台：inc-243 typing 指示器、inc-244 ack 反应（DM）、inc-245 mention 检测解锁 group-mentions。Slack 是本项目已支持的主要 IM 平台（Socket Mode 入站 + Web API 出站均已实现），但活性栈完全缺位：reaction 无 shortcode 归一（原始 Unicode 字形会被 Slack 静默丢弃）、无 bot 身份（mention 检测无从谈起）、无 app_mention 事件级寻址处理、入站消息缺 providerMessageId / conversationType 事实（ack scope 无从解析）。本轮补齐这些，使活性栈第三次平台扩展落地。

## 二、取证（活体实取，存档 .tmp-build-logs/inc246-research-raw1.json，3 文件约 100KB）

1. openclaw extensions/slack/src/actions.ts（25379B 实取）：SLACK_EMOJI_SHORTNAME_BY_GLYPH 字形→shortcode 映射（31 项，含 👀→eyes 与 ZWJ technologist 系列）；normalizeSlackEmojiName：trim → 空抛错 → 剥首尾冒号 → 剥肤色修饰符（🏻-🏿 映射 2-6，仅当 shortname 已知才组合 shortname::skin-tone-N）→ 剥变化选择符（FE0E/FE0F）→ 映射查询 → 未知字形原样透传（无回归）；createSlackReactionUpdater(method, unchangedError)：client.reactions[method]({channel, timestamp: messageId, name})，add 吞 already_reacted、remove 吞 no_reaction（按方法幂等），其余抛错。
2. openclaw extensions/slack/src/monitor/message-handler/prepare.ts（55486B 实取）：ack 调用点 isMentionableGroup: isRoom；ackReactionMessageTs = message.ts（reaction 参照 = 平台消息 ts）；canDetectMention = groupThreadConfigured || Boolean(ctx.botUserId) || mentionRegexes.length > 0；explicitlyMentionedBotUser = botUserId 属于 mentionedUserIds（以 <@id 或 <@id|label 正则解析）；opts.source === app_mention → explicitlyMentioned；subteam mention（<!subteam^...>）需 usergroups.list 查询 → backlog。
3. openclaw src/auto-reply/reply/mentions.ts（15451B 实取）：matchesMentionWithExplicit = 显式 || mentionRegexes.some(test) —— hasAnyMention 单独不构成 wasMentioned；Slack 无 everyone 计入路径（<!channel>/<!everyone> 不计）—— 与 Discord mention_everyone 计入语义不对称，忠实平台差异，如实声明。
4. Slack 平台边界：无公开 typing API（typing 指示器无从落地）—— 诚实边界而非缺陷；api.slack.com 官方文档本机不可达，取证一律以 openclaw 源码为准（已记录）。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. MentionDetection.ts += hasSlackBotMention({text, botUserId?, eventType?})（纯函数无 IO）：eventType === app_mention → true（Slack 已把应用寻址给 bot，无需身份）；否则要求 botUserId 非空，扫描文本中 <@botId 出现处，边界纪律 —— id 后必须 > 或 |（<@U1234 不匹配 U123，与 openclaw 正则词界等价）；<!channel>/<!everyone> 不计（openclaw Slack 无 everyone 计入路径，与 Discord 不对称忠实）。
2. SlackChannel.ts += reaction(action, ref) 原生原语 + normalizeSlackEmojiName（openclaw 等价）：POST https://slack.com/api/reactions.add 或 reactions.remove，JSON body {channel: chatRef, timestamp: messageRef, name: shortcode}，Authorization Bearer botToken；envelope ok:false 纪律 —— add 仅吞 already_reacted、remove 仅吞 no_reaction（跨方法码不吞，如实抛错），非 2xx 如实抛错；空 emoji / 未启用 / 缺 botToken 抛错。
   - 偏离声明：openclaw 走 @slack/bolt SDK 的 client.reactions[method]；本项目 Slack 通道历来 fetch 原生（与 send 同纪律），故将 openclaw 的映射与幂等纪律移植进 fetch 原语，语义等价。
3. SlackSocketReceiver.ts：auth.test 惰性身份 —— apps.connections.open 验证后，有 botToken 才发 auth.test，成功记 botUserId；失败非致命（warn 一次，mention 检测关闭 canDetectMention false，重连时再试，token 不进日志）；事件过滤 += app_mention（message + app_mention，subtype/bot 消息仍过滤）；onMessage 事实接线 += providerMessageId = event.ts（reaction 参照 = ts，openclaw ackReactionMessageTs 等价）、conversationType（channel_type im→direct，其余→group，缺位→undefined 诚实不猜）、wasMentioned = hasSlackBotMention、canDetectMention = Boolean(botUserId)。
4. 诚实边界：Slack 无 typing API → 无 typing 指示器（诚实边界）；subteam mention（<!subteam^>）需 usergroups.list → backlog；其余平台（Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ）本轮仍无活性原语证据，一律不启用。

## 四、测试

1. MentionDetection.test.ts +6 例：app_mention 事件类型 true（有无身份均 true）；<@U123> / <@U123|label> 文本提及 true；边界（<@U1234 不匹配 U123）；无身份一律 false；<!channel>/<!everyone> 不计；纯文本/空文本 false。
2. channel-reaction-wiring.test.ts +7 例：add → reactions.add URL + body（channel/timestamp/name）+ Bearer token；remove → reactions.remove；already_reacted（add）/ no_reaction（remove）幂等 resolve；跨方法码不吞 → 如实抛错；channel_not_found 抛错 + 未启用通道抛错不发请求；:eyes: 剥冒号 → eyes / 未知字形 🀄 原样透传；空 emoji 抛错不发请求。
3. im-inbound-receivers.test.ts +1 例：auth.test 返回 U_BOT → 群消息 <@U_BOT>（ts 111.222）→ providerMessageId 111.222 / conversationType group / canDetectMention true / wasMentioned true；im 私聊 → direct / 不提及 false；app_mention 事件 → true；<!channel> 文本 → false。
4. 集群 11 文件（MentionDetection + channel-reaction-wiring + im-inbound-receivers + inbound-bridge + telegram-poller + ack-reaction + telegram-channel + DiscordChannel + typing-indicator + channel-typing-wiring + ipc-contract-guard）151 例：146 passed / 0 failed / 5 skipped（既有环境门控）绿（新增 14 例净增，零回归）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 6 个改动文件 0 错 0 警。
- 全量：6496 passed / 0 failed / 36 skipped（498 文件: 496 passed + 2 既有环境门控 skip, 500.90s; 较 inc-245 基线 6482/0/36 位移恰为 +14 例净增 —— MentionDetection 6 + channel-reaction-wiring 7 + im-inbound-receivers 1, 零回归, 首跑即全绿）。
- 攻击面目录表面 7 更新：防御行追加 Slack 活性栈声明（auth.test 惰性身份一次尝试纪律 + shortcode 归一 + 按方法幂等纪律，零新增 IPC/事件面）；测试证据行追加新测试指针；缺口行追加残余（Slack 无 typing API / subteam mention / 其余平台取证）。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓，目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

Slack typing —— 无公开 API，诚实边界（非缺陷）；subteam mention（<!subteam^>）需 usergroups.list 查询；auth.test 失败重试策略（当前每生命周期一次，与 inc-245 getMe 同纪律）；其余平台活性原语取证（Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ）与 providerMessageId/conversationType 接线推广；implicit mention 策略（reply_to_bot / quoted_bot，openclaw mention-policy.md）；config-driven typing/retry/ack 参数（待 IMConfigStore 扩展字段）；钉钉 getsendresult 投递结果回查面（inc-241 挂账）；config-driven 失败治理参数（inc-242 挂账）。
