# inc-295 调研报告 —— 会话允许反应预取(openclaw resolveTelegramAllowedReactions 融合等价, 点击前已知纪律)

日期: 2026-12-14
迭代: inc-295
主题: 会话允许反应预取 —— Telegram getChat available_reactions 归一解析 + channel:allowed-reactions IPC + 反应面板预设按会话允许集过滤(openclaw status-reaction-variants.ts 三层纪律融合等价)

## 一 问题与动机

- inc-294 消息反应操作面一期落地后, 非法 emoji 的拒绝发生在点击之后: 用户点预设/提交自定义 → 平台拒绝 → 错误透传。体验缺陷是「点了才知道不行」, 且 Telegram 各会话允许的反应集不同(群主/超级群可配置 available_reactions), 同一预设在 A 会话可用 B 会话被拒。
- openclaw 把允许集解析做在动作之前: resolveTelegramAllowedReactions 以消息上下文优先、getChat 回落, 解析出会话允许集后, 动作面按允许集选择/过滤反应(resolveTelegramReactionVariant 按 allowedEmojiReactions 筛候选)。点击前已知, 而非点了才被拒。
- 本轮闭合 inc-294 backlog 首位: 预取面落地, 反应面板预设与移除下拉按会话允许集诚实过滤; 无预取原语的通道诚实退化(不过滤, 平台拒绝仍如实透传)。

## 二 活体取证

本迭代经 api.github.com 代码搜索与 contents 抓取新鲜取证(fetch-inc295.cjs, 归档于 .tmp-build-logs):

- 代码搜索 resolveTelegramAllowedReactions: 命中 4 处(status-reaction-variants.ts / send-actions.ts / bot-message-context.ts / status.test.ts)—— 允许集解析为 openclaw 反应动作的前置纪律, 消费面覆盖状态反应与人工反应两处。
- 代码搜索 allowed_reactions(raw): 0 命中 —— 上游经 grammy 类型(ReactionTypeEmoji/ReactionTypeCustomEmoji)消费, 无裸字段直读。
- 抓取归档 inc295-openclaw-extensions-telegram-src-status-reaction-variants.ts(5740B), 三层纪律:
  1. TELEGRAM_SUPPORTED_REACTION_EMOJI_LIST 73 枚支持表(官方 available reactions 全集口径, 含 ZWJ 序列形如「❤‍🔥」「👨‍💻」);
  2. resolveTelegramReactionEmoji: trim + 剥离变体选择符(U+FE0E 文本呈现/U+FE0F emoji 呈现)后查表 —— 同一字形两种呈现形态归一(Telegram 平台两种形态都会回报);
  3. extractTelegramAllowedReactions: available_reactions 缺位 → undefined(未知); 非数组 → [](诚实空集); emoji 类型逐项查表(表外丢弃), custom_emoji 以 custom:<id> 键去重; resolveTelegramAllowedReactions 消息上下文优先/getChat 回落/均无 → null。
- 交叉核对 inc-292 轮归档 inc292-openclaw-extensions-telegram-src-send-actions.ts: getTelegramAllowedReactions 经 context.api.getChat(chatId) 预取 —— 本轮 TelegramChannel.allowedReactions 即该路径的块级等价(getChat → available_reactions)。

## 三 行业交叉参照

- Telegram Bot API Chat.available_reactions(Bot API 7.0+): 会话级反应允许集, 超级群可配置; 私有群/频道缺省全集。缺位语义 = 未知而非全集 —— openclaw undefined/null 纪律与本平台诚实缺位纪律同构。
- 变体选择符归一是 IM emoji 处理的通用坑: 同一字形 U+FE0E/U+FE0F 两种码点形态在平台回报与用户输入间不一致(openclaw 以剥离归一, 我方等价融合; 我方 inc-246 Slack shortcode 映射同族问题不同解)。
- 「点击前已知」优于「点了才被拒」是表单/操作面通用纪律(与 inc-294 canReact 能力显隐同族): 能力与允许集可见性前置, 减少必然失败的操作引导。

## 四 设计与实现

1. 新模块 electron/channel/TelegramReactionEmoji.ts:
   - TELEGRAM_SUPPORTED_REACTION_EMOJIS: 73 枚支持表(openclaw 原文融合, 从归档程序化提取零转录误差);
   - normalizeTelegramReactionEmoji: trim + 剥离 U+FE0E/U+FE0F 后查表, 表外/非法 → undefined(诚实不猜);
   - extractTelegramAllowedReactionEmoji: available_reactions 缺位 → undefined / 非数组 → [] / emoji 类型逐项归一去重保序 / custom_emoji 与非对象项跳过(v1 不消费, 如实声明)。
2. 契约(electron/contracts/types.ts): Channel.allowedReactions?(chatRef) 可选能力 —— 返回归一后允许集或 undefined(平台未回报不编造), 抛错 = 平台事实; 与 typing/reaction/reconcileUnknownSend/supportsChunkResume 同族 opt-in 纪律。
3. TelegramChannel.allowedReactions: getChat(chat_id) → available_reactions 提取; 未配置抛错(requireConfig 既有纪律)。
4. IPC channel:allowed-reactions(registry 常量 + AllowedReactionsRequest/View schema 编译期断言覆盖):
   - 参照必填(trim)/通道缺位与无原语 → supported=false(诚实缺位非错误)/原语 undefined → allowed 缺位/平台错误如实透传/回报数组拷贝返回(不改通道引用)。
5. preload 桥: CHANNEL_ALLOWED_REACTIONS + allowedReactions; electron-api.d.ts 同步。
6. 消息查看器 UI(src/views/ImManagement.vue):
   - 选中消息即预取(独立于面板显隐, 失败静默退化不过滤);
   - 预设按钮不在允许集 → 禁用 + 原生 title「该会话不允许此反应」;
   - 移除下拉只列允许集内预设(不允许的移除无意义);
   - 自定义输入不过滤(premium custom_emoji 不在 emoji 支持表内, 过滤会误伤; 平台拒绝仍如实透传 —— 如实声明);
   - 取消选中清预取态。
7. 三方一致性守卫同步: registry expectedCount 12→13 / split-guard channel.ts 17→18 / event-guard 金丝雀 295→296。

## 五 偏离与如实声明

- v1 仅 Telegram 实现预取: Discord(Slash Command 交互消息允许集需 guild 上下文, openclaw 无对应预取实现)/Slack(无预取原语)/飞书族(未取证)诚实 supported=false; 其余通道预取面留 backlog。
- custom_emoji(付费自定义表情)不消费: id 无 UI 呈现形态不编造; 消费面(含自定义输入按 custom id 提交)留 backlog。
- 消息上下文优先路径未实现(openclaw 从入站消息 chat 对象直接取, 免一次 getChat): 我方消息查看器行无平台 chat 对象快照, 统一走 getChat 回落路径(每选中一次一请求, 量级可接受; 优化留 backlog)。
- 状态反应变体表(TELEGRAM_STATUS_REACTION_VARIANTS 13 状态族)不移植: 我方 ack 反应为单一 👀(inc-244 既定), 无状态机多 emoji 需求(不移植清单入账)。
- 预取失败/通道无原语 → 不过滤(诚实退化): 平台仍在反应时拒绝非法字形并透传 —— 退化路径与 inc-294 行为一致, 不回退。
- UI 禁用态/提示无自动化测试面(el-button disabled 与原生 title 在视图测试 stub 不渲染), 由类型门禁与人工查看保证; 解析纪律与 handler 纪律以测试矩阵钉住。

## 六 测试

- 新增 tests/unit/telegram-reaction-emoji.test.ts 7 例(支持表 73 枚/变体选择符归一/表外与非法输入/缺位与非数组/逐项归一去重/custom 不消费与非对象跳过/非对象 chat)。
- telegram-channel.test.ts 追加 3 例(真实 HTTP server: getChat 回报归一集含表外丢弃与变体归一/平台未回报 undefined/getChat 失败抛错透传)。
- 新增 tests/unit/ipc-allowed-reactions.test.ts 6 例(全集透传/undefined 缺位/无原语与缺位 supported=false/参照缺位拒绝/原语抛错透传/trim 归一)。
- 守卫计数三处同步(registry 13/split 18/金丝雀 296)。
- 定向: 7 测试文件 239 passed / 0 failed, 零回归。
- 门禁: eslint 改动 15 文件 0 错 0 警 / vue-tsc 0 错 / tsc(node) 0 错。

## Backlog 增量

- custom_emoji 消费面(id 呈现形态 + 自定义输入按 id 提交)。
- 入站消息 chat 对象快照免 getChat 优化(openclaw 消息上下文优先路径)。
- Discord/Slack/飞书族预取原语取证与实现。
- 既有挂账延续: 自定义 emoji 移除语义; 逐块反应; edit/unsend/pin 动作面; 反应审计留痕; 多实例能力合并; 永久模式表通道口径扩展; 断点续投能力声明扩展; 出站锚定引用/编辑; imageDepth 守卫; createReplyReferencePlanner 接线; live preview 编辑面; 历史窗口持久化/UI 面板; conversations.history hydration; QQ/WhatsApp 回执面(未取证); Slack 父消息删除回落(未取证); 钉钉 getsendresult(inc-241); openclaw-gateway-http-adversarial 隔离修复; Slack 域缺省 off(有意偏离); accounts.*(无对应物); root_id 直发(inc-257); 跨目标继承(inc-257); 全集消费面 UI(逐块独立面)。
