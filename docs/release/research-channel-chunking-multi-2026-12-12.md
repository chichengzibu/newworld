# 多通道长度限制分块接线 调研与实现报告（inc-235）

日期：2026-12-12 ｜ 迭代：inc-235 ｜ 主题：其余通道长度上限取证与分块接线（Slack / WhatsApp / 企业微信 / 公众号）+ UTF-8 字节模式

## 一、现状与问题

inc-234 给 Telegram/Discord 接了分块，其余 9 通道仍把 msg.text 原样直发。本轮逐一取证后确认两类真实投递缺陷：

- 截断型：Slack chat.postMessage 超 40000 字符静默截断（响应带 message_truncated 警告）；企业微信 text content 超 2048 字节截断；公众号客服消息同族口径。用户丢尾部内容且无感知。
- 拒绝型：WhatsApp text body 生态共识上限 4096 字符，超限报错。

另有五通道取证后确认无可靠上限证据，按「不猜限制」纪律不接线（见第二节与第六节）。

## 二、竞品与官方口径（逐通道证据）

1. Slack —— 双源充分：
   - 官方 api.slack.com/methods/chat.postMessage 实取（112261B）："The text field of a message should have no more than 40,000 characters. We truncate really long messages"；错误码表 message_truncated "The text field of a message should have no more than 40,000 characters. We truncate really long messages"。
   - openclaw extensions/slack/src/limits.ts（706B 全量实取）：SLACK_TEXT_LIMIT = 8000（实际分块值，注释：Slack 推荐 ≤ 4000，更长回复可拆分因 API 只返回一个时间戳）；SLACK_MESSAGE_TEXT_RECOMMENDED_LIMIT = 4000；SLACK_MESSAGE_TEXT_HARD_LIMIT = 40000；SLACK_EDIT_TEXT_MAX_BYTES = 4000（UTF-8 字节，chat.update 文档写 4000 字符但实测超 4000 字节拒绝）。
   - 取值：8000 码点（openclaw 实际分块值，位于推荐 4000 与硬限 40000 之间）。
2. WhatsApp —— 双源 + openclaw 兜底：
   - activepieces packages/pieces/community/whatsapp assertMaxLength({ value: body, maxLength: 4096 })；zammad whatsapp 插件 body validation "length:1,4096" + footer maxlength 4096（两个独立平台仓库）。
   - openclaw src/auto-reply/chunk.ts（16922B 实取）：DEFAULT_CHUNK_LIMIT = 4000（resolveTextChunkLimit 无通道配置时的全通道兜底默认）；extensions/whatsapp/src/send.ts 走 markdownToWhatsAppChunks(text, textLimit, ...)。
   - 取值：4000 码点（openclaw 保守值，低于生态 4096）。
3. 企业微信 —— 官方一手：
   - developer.work.weixin.qq.com/document/path/90236 实取（1.86MB SSR 全文）：text 消息 content「消息内容，最长不超过2048个字节，超过将截断（支持id转译）」；markdown「markdown内容，最长不超过2048个字节，必须是utf8编码」；textcard content 同 2048 字节。
   - 社区印证：CmcOrg WxUtil.java 三处 subWithMaxByteLengthAndConsumer(content, 2048)（公众号/企微/企微客服文本）。
   - 取值：2048 UTF-8 字节（官方直取；字节口径 —— 必须字节模式分块）。
4. 公众号 —— 社区多源（官方不可达，证据级如实降级）：
   - 官方旧 wiki mp.weixin.qq.com/wiki mp1458782314 返回 404（既有已知：公众号开发文档无稳定公开抓取面）。
   - CmcOrg-20230301/CmcOrg WxUtil.java doTextSend 2048 字节截断 + Kar-20240901/Be-20240901 WxUtil.java 同构（不同组织同口径）+ TeXTech-GTNH AlertDeliveryTransport.java custom/send 文本 truncate 1900 字符（保守值，低于 2048）。
   - 企业微信同族官方 2048 字节口径交叉佐证（腾讯系平台纪律一致）。
   - 取值：2048 UTF-8 字节；证据级低于官方直取，代码注释与本文如实标注。
5. openclaw 飞书（不接线依据）：extensions/feishu/src/markdown.ts FEISHU_POST_MAX_BYTES = 30 * 1024（30KB 富文本 post 字节上限，Buffer.byteLength utf8）+ assertFeishuPostWithinEnvelope 超限抛错 + 自适应收缩分块；chunkFeishuMarkdown 注释「Keep every platform chunk independently valid Markdown, including fences」—— 与我们 inc-234 围栏纪律同构（强佐证）。但我们的飞书/Lark 通道走 msg_type=text 文本消息路径，30KB 是富文本 post 上限，文本消息上限官方文档未取到（open.feishu.cn 为 SPA）→ 不接线，残余。
6. QQ（不接线依据）：tencent-connect/bot-docs post_messages.md 实取（4398B）：content 字段无长度上限记载，只有频率限制（每子频道每秒 5 条、每频道每天主动推送 20 条/2 个子频道）→ 无官方上限可接，残余。
7. 钉钉（不接线依据）：open.dingtalk.com 文档页为 SPA 壳（7287B 仅 meta）；jumpserver dingtalk SDK 与 zhinjs dingtalk 适配器实取均无上限常量；opendingtalk 官方 SDK 仓抓取 ECONNRESET → 无证据，残余。
8. Rocket.Chat（不接线依据）：自托管平台，官方文档无消息硬上限记载；openclaw extensions 目录实取（160+ 项）无 rocket 扩展 → 无竞品源，残余。
9. openclaw 覆盖面实取：extensions 目录含 slack/whatsapp/feishu/telegram/discord/tencent/googlechat/matrix/mattermost/msteams/signal/imessage/irc/line/nextcloud-talk/synology-chat/twitch/x/zalo/sms 等 160+ 项；无 dingtalk/公众号/企微/rocket 扩展 —— 上述四通道无竞品实现可对表，只能走官方/社区证据。

## 三、方案与实现

1. MessageChunker 新增 unit: 'utf8bytes' 计量模式：
   - utf8Len 纯码点迭代实现（0x7F/0x7FF/0xFFFF 阈值，代理对 4 字节），零依赖不引 Buffer。
   - 超长行拆分在字节模式下按码点 UTF-8 字节数贪心装箱 —— 码点是最小拆分单元，天然不劈半字符（测试用 Buffer.from/toStr 往返自洽钉住）。
   - 围栏预留按字节计（closeLine 字节数 + 1，LF 恒 1 字节），闭合行在字节预算内永远放得下。
   - 终止性守卫：极小 maxChars（容量 < 重开行 + 2）时跳过重开；容量耗尽且块空时强制取 1 码点（单码点可超极小上限，openclaw 同款边界，正常配置 ≥ 2000 不触发）。
2. 潜伏死循环修复：旧拆分路径在极小 maxChars + 围栏打开组合下，重开行可被反复放置-推块而游标不推进（无限循环风险）。新条件「重开行 + 1 < capacity 才放置」+ 强制取码点兜底保证终止，并以 MC-6 极小上限测试为回归守卫。
3. 四通道接线（沿用 inc-234 模式：顺序逐块、任一块失败即抛、空文本 0 请求）：
   - SlackChannel：SLACK_TEXT_CHUNK_LIMIT = 8000（码点）。
   - WhatsAppChannel：WHATSAPP_TEXT_CHUNK_LIMIT = 4000（码点）。
   - WechatWorkChannel：WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES = 2048 + unit utf8bytes（官方实取）。
   - WeChatChannel：WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES = 2048 + unit utf8bytes（社区多源，注释标注证据级）。
4. 常量注释全部携带证据出处（官方 URL/仓库文件/数值），目录与台账同步。

## 四、与 openclaw 的偏离与超越项

偏离（有意为之，均有理由）：
1. openclaw 用 config-driven resolveTextChunkLimit(channel) 动态解析上限；我们以具名常量硬编码（SlackChannel 等文件内）。理由：我们的 IMConfigStore 尚无 per-channel limit 字段，常量最简且证据可溯；待配置面扩展后再升级（见第六节 backlog）。
2. openclaw chunkText 按字符串 .length（UTF-16 单元）切分；我们提供 codepoints 与 utf8bytes 双计量模式。理由：企微/公众号官方口径是 UTF-8 字节，UTF-16 长度对 CJK 会高估一倍导致过度分块，对 emoji 组合会误判。
3. openclaw slack 有编辑路径的字节截断（SLACK_EDIT_TEXT_MAX_BYTES）；我们暂无消息编辑需求，未引入。

超越项：
1. UTF-8 字节模式分块：openclaw 全库不存在按字节上限分块的实现（其 chunkText 只有 .length 口径），企微/公众号 2048 字节上限在 openclaw 无对应能力；我们 utf8bytes 模式 + 码点贪心装箱为独有。
2. 证据级如实标注：公众号通道官方文档不可达，我们在代码注释与本报告明确标注「社区多源、无官方一手」，不伪装成官方口径。
3. 终止性守卫 + 回归测试：极小上限场景的守卫是 openclaw chunk.ts 未覆盖的边界；测试过程中发现并修复了旧拆分路径的潜伏死循环（重开行放置不推进游标），以 MC-6 测试钉住。

## 五、验证

- 集群测试（先跑）：message-chunker / channel-length-chunk-wiring / WhatsAppChannel / telegram-channel / DiscordChannel / qq-channel 共 6 文件 61 passed / 8 skipped（69 项），0 失败。
- 门禁：vue-tsc 0 错误；tsc（node 配置）0 错误；eslint 0 错误（仅既有 MODULE_TYPELESS 警告）。
- 全量 Vitest：Test Files 486 passed | 2 skipped (488)；Tests 6326 passed | 36 skipped (6362)；Duration 494.67s；0 失败。
- 新增测试：MC-6 describe 7 项（utf8bytes 计量、字节贪心装箱、围栏字节预留、极小上限守卫、死循环回归）；channel-length-chunk-wiring.test.ts 5 项（Slack 9000 字符拆 2 块 8000+1000、空文本 0 请求、WhatsApp 5000 拆 2 块、企微 3000 CJK 字节分块 + gettoken、公众号 2500 CJK 字节分块 + cgi-bin/token）。
- 过程事件如实记录：MC-6 极小上限断言首版写错（误判每块应含连续 x，实际 closer 会填入块尾剩余空间），修正为全量计数断言；tmp 调试文件已删除。此为测试断言错误，非产品代码缺陷。

## 六、本轮不做（诚实残余）

1. 钉钉：官方文档 SPA 不可抓取，SDK 与竞品仓库均无上限常量 —— 无证据不接线。
2. 飞书/Lark 文本消息：openclaw 30KB 为富文本 post 上限，我们的 text 消息路径上限官方未取到 —— 不接线；富文本路径若未来引入再对表。
3. QQ：官方 post_messages.md 实取确认无内容长度上限，仅频率限制 —— 无可接上限，维持直发。
4. Rocket.Chat：自托管无文档硬上限，openclaw 无对应扩展 —— 无源不接线。
5. 失败冷却（openclaw 60s 纪律）与部分成功语义：inc-234 backlog 延续，属通道层健壮性下一主题。
6. 企微/公众号/WhatsApp 时间戳面取证、QQ GROUP_MESSAGE_CREATE 事件页、发送者时区上报：延续既有 backlog。
7. config-driven 上限：待 IMConfigStore 扩展字段后实施。

## 参考

- 实取存档：.tmp-build-logs/inc235-research-raw1.json … raw10.json（api.slack.com chat.postMessage、openclaw limits.ts、openclaw chunk.ts、企微官方文档 90236、tencent-connect bot-docs post_messages.md、activepieces/zammad whatsapp 校验、CmcOrg/Kar/TeXTech WxUtil、openclaw extensions 目录清单等）。
- 实取脚本：.tmp-build-logs/fetch-research-inc235[a-j].mjs。
- 代码变更：electron/channel/MessageChunker.ts、SlackChannel.ts、WhatsAppChannel.ts、WechatWorkChannel.ts、WeChatChannel.ts；tests/unit/message-chunker.test.ts（MC-6）、tests/unit/channel-length-chunk-wiring.test.ts（新增）。
