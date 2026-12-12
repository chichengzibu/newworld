# IM 活性反馈栈 · config-driven 隐式提及开关：IMConfigStore 扩展 + 策略层消费 + UI 开关面 调研与实现报告（inc-248）

日期：2026-12-12 ｜ 迭代：inc-248 ｜ 主线：IM 维度对标 —— inc-247 隐式提及策略层落地后, 把策略输入从硬编码缺省升级为按通道可配置(openclaw implicitMentions 配置面等价), 并补 UI 开关使用户可达

## 一、现状与问题

inc-247 落地了隐式提及策略层(reply_to_bot 三平台证据 + resolveImplicitMentionDecision), 但策略输入 v1 无配置 —— allowlist 不过滤, 收集到的种类一律计入(等价 openclaw shipped defaults 全 true)。openclaw 的对应能力是 channels.<channel>.implicitMentions 配置面: 三可选布尔(replyToBot/quotedBot/threadParticipation), zod strictObject 严格校验, account → channel → defaults → shipped 四层解析, UI hint 文案明确「unset flags preserve the channel defaults」。本项目缺该配置面意味着用户无法按通道关闭「回复 bot 即确认」行为。本轮补齐: schema 扩展 + 运行时归一 + 策略消费接线 + UI 开关。

## 二、取证（活体实取, 存档 .tmp-build-logs/inc248-*）

1. src/config/zod-schema.implicit-mentions.ts(实取): ChannelImplicitMentionsSchema = z.strictObject({ replyToBot: z.boolean().optional(), quotedBot: z.boolean().optional(), threadParticipation: z.boolean().optional() }) —— 三可选布尔, strictObject 未知键报错(本项目以归一层丢弃等价落地)。
2. src/config/types.implicit-mentions.ts(实取): ChannelImplicitMentionsConfig = z.input<typeof ChannelImplicitMentionsSchema> —— 类型即 schema 形态。
3. src/config/implicit-mentions.ts(inc-247 已取, 复核): SHIPPED_IMPLICIT_MENTION_DEFAULTS 三开关全 true; resolveChannelImplicitMentions 解析顺序 account → channel → defaults → shipped; 每项以 !== false 语义落地(缺位 = 允许)。
4. src/plugin-sdk/channel-config-ui-hints.ts(9961B 实取): createChannelImplicitMentionsUiHints —— 组级 label「Implicit Mentions」+ help「Control which reply, quote, and thread-participation signals count as mentions. Unset flags preserve the channel defaults.」; 逐 flag label/help(如 replyToBot:「Treat replies to the bot's own messages as implicit mentions when the channel reports that signal.」)。
5. docs/channels/groups.md(inc-247 已取, 复核): 各通道 implicitMentions 开关缺省即 enabled; native 显式提及不受开关影响; LINE 只读 defaults 块不读通道块 —— 配置面层级语义。

## 三、方案与实现（与 openclaw 的偏离如实声明）

1. MentionDetection.ts += normalizeImplicitMentionsConfig(raw: unknown)(纯函数无 IO): 只收三个显式布尔键, 未知键丢弃; 非布尔值按缺位丢弃; 非对象 → 空对象。openclaw 靠 zod schema 在配置加载期校验, 本项目 IMConfigStore 为通用 JSON 清洗(sanitizeJsonValue 无字段类型校验), 故以纯函数归一层在消费点兜底 —— 运行时等价 zod 严格性的宽松落地(坏值不抛错, 按缺位处理 = 允许, 与 shipped defaults 方向一致)。
2. IMConfigStore: IMConfig += implicitMentions?: ImplicitMentionsConfig(类型自 MentionDetection 导入, 同目录零环)。normalizeConfigs 为通用 JSON 清洗无字段白名单, 新字段原样通过; channel-config IPC save 为透传(set(args.config) 无白名单), IPC 契约零改动。
3. InboundBridge: 每事件读 IMConfigStore.get(ev.channelKind)?.implicitMentions → normalizeImplicitMentionsConfig → resolveImplicitMentionDecision 的 policy 输入。配置缺位 → 空对象 → allowlist 全允许(等价 shipped defaults); 配置显式 false → 该种类被过滤 → 群回复不再 ack。
   - 偏离①: openclaw account → channel → defaults → shipped 四层解析本项目无对应物 —— IMConfigStore 单账号通道粒度, 只读本通道配置; defaults 层语义由 shipped defaults(全允许)承载。
   - 偏离②: 证据收集不受开关影响(接收端始终收集事实, 策略层过滤)—— openclaw 两层纪律本身如此; Slack threadParticipation 在 openclaw 有收集前开关短路优化, 本项目 v1 无该证据源, 不适用。
4. ImManagement.vue: 编辑/添加通道弹窗在「启用」项之前新增「回复 bot 即确认」开关节 —— 仅 Telegram/Discord/Slack 三平台展示(仅产出隐式证据的平台); 开关语义与 !== false 一致: 渲染态按「缺位亦允许」(undefined !== false → 开), 拨动才写显式布尔, 缺位不写(openclaw「unset flags preserve defaults」同构)。
   - 偏离③: openclaw UI 暴露三开关(replyToBot/quotedBot/threadParticipation), 因其 bundled 通道产出更多种类; 本项目 v1 仅产出 reply_to_bot, UI 只暴露此开关 —— 死开关不展示(诚实 UI), schema 三字段全保留(策略面预留, 证据源落地即生效)。
5. setImplicitMention(kind, value) 写入函数: formData.implicitMentions 惰性展开合并, 只写显式布尔。

## 四、测试

1. MentionDetection.test.ts +4 例: 非对象 → 空对象(undefined/null/字符串/数字) / 显式布尔保留 + 缺位键保持缺位 / 非布尔值丢弃(按缺位) / 未知键丢弃。
2. channel-reaction-wiring.test.ts +3 例: 配置 replyToBot: false + 隐式事实 → 不 ack(allowlist 拦截) / 配置 replyToBot: true + 隐式事实 → ack(显式允许) / 配置形态非法(replyToBot: 'yes') → 按缺位处理仍 ack(运行时归一层)。
3. ImManagement.test.ts +3 例: 编辑 telegram 通道 → 隐式提及节展示 + 拨关保存携带 implicitMentions.replyToBot = false / 未拨动 → 保存不携带 implicitMentions / 飞书平台 → 不展示该节。
4. 集群 12 文件(活性栈 11 + views/ImManagement)246 例: 241 passed / 0 failed / 5 skipped(既有环境门控)绿(新增 10 例净增, 零回归)。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 7 个改动文件 0 错 0 警。
- 全量：6523 passed / 0 failed / 36 skipped（498 文件: 496 passed + 2 既有环境门控 skip, 503.28s; 较 inc-247 基线 6513/0/36 位移恰为 +10 例净增 —— MentionDetection 4 + channel-reaction-wiring 3 + ImManagement 3, 零回归, 首跑即全绿）。
- 攻击面目录表面 7 更新：防御行追加 config-driven 隐式提及开关声明(运行时归一层 + IPC 透传零契约改动 + UI 死开关不展示, 零新增 IPC/事件面)；测试证据行追加新测试指针；缺口行追加残余(quotedBot/threadParticipation UI 随证据源落地、account/defaults 层级)。
- EOL 纪律：源码/测试/文档维持 CRLF 轮廓，目录文件按其纯 LF 轮廓修改。

## 六、backlog（本轮不做，如实挂账）

quotedBot/threadParticipation 证据源落地(quoted_bot 种类 + 持久化线程参与缓存)与对应 UI 开关; openclaw account/defaults 配置层级(本项目单账号粒度无对应物, 如需多账号再议); bot-owned threads 策略(requireMentionInBotThreads); Slack typing —— 无公开 API 诚实边界; 其余平台活性原语取证(Rocket.Chat/企微/飞书/钉钉/公众号/WhatsApp/QQ); 钉钉 getsendresult 投递结果回查面(inc-241 挂账); config-driven 失败治理参数(inc-242 挂账)。
