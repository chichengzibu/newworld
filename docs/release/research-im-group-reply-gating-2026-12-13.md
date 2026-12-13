# 调研: 群聊回复门控(requireMention 分派纪律) —— inc-254

日期: 2026-12-13 · 迭代: inc-254 · 主题: IM 入站面 · 群聊回复门控
取证存档: .tmp-build-logs/inc254-*(openclaw main 活体实取)

## 一、现状与问题

InboundBridge 当前对每条放行消息一律生成回复: 群聊场景机器人逐条应答(ack 反应虽已按 mention 门控, inc-245/247, 但回复本体无门控)。群消息量大的群里表现为机器人刷屏; 竞品(openclaw 等)均有「仅被提及时才回复」的策略开关。本项目 IMConfig 无对应配置面, 亦无决策原语 —— 此为唯一缺位环节(mention 检测/隐式提及决策/接收端事实均已建)。

## 二、取证(openclaw main, 活体实取)

- extensions/feishu/src/policy.ts resolveFeishuReplyPolicy(265-292, 存档 inc254-openclaw-feishu-policy.ts 10919B): 三层解析 requireMention = groups.<chatId>.requireMention ?? channels.<ch>.requireMention ?? (groupPolicy !== open); 注释明言 open 策略下缺省 false —— 非文本消息(图片等)无法携带 @ 提及仍需送达 agent, allowlist 策略下缺省 true(准入 + 提及双重门); 发送者激活 ingress(resolveFeishuGroupSenderActivationIngressAccess)携带 mentionFacts {canDetectMention, wasMentioned} + policy.activation.requireMention。
- extensions/feishu/src/bot.ts(360, 405-425, 1401, 存档 inc253-openclaw-bot.ts): DM 永不要求提及(requireMention 初始 false, 仅群覆盖); 未提及 → did not mention bot 不分派(记入 pending history, 非静默丢弃); 分派条件 ctx.mentionedBot || !requireMention(1401); resolveBotThreadMentionPolicy(bot-owned 线程可单独配置 requireMentionInBotThreads)。
- 本项目现状: MentionDetection.ts(inc-245/247)已有 mention 检测 + 隐式提及决策(ack 门消费); FeishuCallbackServer(inc-249/253)输出 canDetectMention/wasMentioned/conversationType 事实; TelegramPoller/DiscordGatewayReceiver/SlackSocketReceiver 已接线 conversationType + mention 事实。回复本体门控为唯一缺位。

## 三、方案与实现

1. 新增 electron/channel/GroupReplyPolicy.ts(纯函数无 IO): normalizeGroupRequireMention 只收显式 true(与 normalizeImplicitMentionsConfig 同纪律); resolveGroupReplyDecision —— 非群 → 分派(DM 永不门控); 群 + 门控关 → 分派; 群 + 门控开 + 事实缺位 → 分派(保持可响应不静默); 群 + 门控开 + 可检测 + 有效提及 → 分派; 群 + 门控开 + 可检测 + 无提及 → 静默(suppressReason mention-required)。
2. IMConfig + requireMention?: boolean 字段(通道级开关, 缺省关 = 保持既有逐条回复行为, 显式 opt-in)。
3. InboundBridge 接线: 隐式提及决策前移至 typing 门之前(一次计算 ack 门与回复门两处复用); 回复门控先于 typing/ack/回复生成 —— 静默时不 typing 不 ack 不生成不发送, log.info 诚实回执(原因 + 通道 + 会话); 零新增事件面。
4. MentionDetection.ts 文档诚实更新(决策消费者由「仅 ack 门」改为「ack 门 + 回复门两处复用」)。

**偏离如实声明**:

- openclaw 有 account/groups.<chatId> 两层覆盖 + 缺省随 groupPolicy 准入策略; 本项目单账号通道 + 准入面独立(IMInboundGuard/权限管理器), v1 仅通道级布尔, 缺省 false;
- canDetectMention=false 不静默(openclaw 飞书该事实恒 true 无此分支; 本项目泛化 —— 无法评估提及则保持可响应, 与 ack 门控「缺事实不 ack」方向相反: ack 宁缺毋假, 门控宁响应勿缄默, 语义均如实);
- requireMentionInBotThreads / pending history 记录未接线(本项目无 bot-owned 线程证据面与 pending history 机制, 留 backlog);
- 配置 UI 开关面未建(配置层先行, UI 开关留 backlog —— inc-248 implicitMentions 有 UI 面先例可随)。

## 四、测试

- 新增 tests/unit/group-reply-policy.test.ts 8 例: GRP-1 归一 6 形态收口(undefined/{}/false/非布尔字符串/数字/null → false; 显式 true → true); GRP-2 决策表 6 例(直聊永不门控/会话类型缺位/门控关/事实缺位不静默/有效提及/无提及静默 mention-required)。
- tests/unit/inbound-bridge.test.ts +5 例(IB-5): 门控静默(不生成不发送)/提及放行/缺省关保持既有/直聊永不门控/事实缺位不静默; beforeEach 增 IMConfigStore 单例重置。
- 回归: channel-reaction-wiring + channel-typing-wiring + bootstrap-lark-inbound + channel-length-chunk-wiring + feishu-callback-server + feishu-liveness 6 文件 126 例全绿(ack/typing 生命周期零漂移)。
- 定向: group-reply-policy + inbound-bridge 2 文件 27 例绿。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 6 个改动文件 0 错 0 警。
- 定向: 27 passed(group-reply-policy 8 + inbound-bridge 19); 回归 126 passed(6 文件)。
- 全量: 6614 passed / 0 failed / 36 skipped(503 文件: 501 passed + 2 既有环境门控 skip, 498.84s; 较 inc-253 基线 6601/0/36 位移恰为 +13 例净增 —— group-reply-policy 8 + inbound-bridge 5, 零回归)。

## 六、Backlog(如实挂账)

- 每群覆盖(openclaw groups.<chatId>.requireMention 两层配置面) + bot 线程策略(requireMentionInBotThreads / resolveBotThreadMentionPolicy, 需 bot-owned 线程证据);
- 配置 UI 开关面(随 inc-248 implicitMentions UI 先例);
- pending history 机制(openclaw 未提及消息记入 pending history 供后续上下文; 本项目无对应机制);
- 其余平台 reply_to 接线与线程模式(inc-253 挂账)继续挂账; 其余平台活性原语取证继续挂账。
