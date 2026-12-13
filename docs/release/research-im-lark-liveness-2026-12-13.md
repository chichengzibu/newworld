# IM 活性原语对标 · Lark reaction/typing 接线: FeishuFamilyLiveness 单实现双域 调研与实现报告(inc-252)

日期:2026-12-13 ｜ 迭代:inc-252 ｜ 主线:IM 维度对标 —— Lark 自 inc-251 可收可发, 但活性反馈(ack 反应, typing 指示器)仍为 FeishuChannel 独有(inc-249 原语仅飞书通道实现): openclaw 的飞书扩展是单实现双域 —— reactions.ts/typing.ts 状态机域无关, 域参数在客户端层(createConfiguredFeishuClient → resolveSdkDomain 仅切域), 故正确融合形态是共享状态机单实现而非逐通道复制; 本轮按此证据补齐 Lark 活性栈, 飞书/Lark 双通道活性栈就此闭环(inc-249 原语 → inc-250 发送目标 → inc-251 入站 → inc-252 活性原语)。

## 一、现状与问题

inc-249 实现飞书活性原语(reaction ack + typing "Typing" 反应 + backoff 熔断 + 入站事实), 但状态机位于 FeishuChannel 内(ackReactionIds/typingReactionIds 双内存映射 + reaction/typing/resolveTypingToken/typingRequest/feishuApi 五方法约 180 行)。inc-251 接线 Lark 入站后, LarkChannel 可收可发, 但: ① ack 反应未启用(InboundBridge 能力探测 channel?.reaction 为鸭子类型, Lark 未实现 → 不 ack); ② typing 指示器未启用(同理); ③ 群消息活性反馈物理缺失。而 openclaw 的证据指向「单实现双域」: feishu 扩展的 reactions.ts/typing.ts 状态机不含任何域字面量, 域差异收口在客户端工厂层(createConfiguredFeishuClient({cfg, accountId}) 解析账号 domain, resolveSdkDomain: lark → Lark.Domain.Lark, 其余 → Feishu, client.ts 202-205)。若本项目逐通道复制状态机, 双实现将产生漂移(一个域修了纪律另一个漏); 正确形态是把状态机提取为共享类 + 域注入 —— 即 openclaw 单实现双域架构在本项目的等价。

## 二、取证(活体实取, 存档 .tmp-build-logs/inc249-*, inc251-*)

1. inc249-feishu-reactions.ts(openclaw extensions/feishu/src/reactions.ts, 3531B): addReactionFeishu({cfg, messageId, emojiType, accountId}) → createConfiguredFeishuClient({cfg, accountId}) → client.im.messageReaction.create(...); removeReactionFeishu 按 reaction_id 移除 —— 反应代码域无关, 域参数全在客户端工厂。
2. inc249-feishu-typing.ts(extensions/feishu/src/typing.ts, 3702B): typing 经同一 createFeishuClient + typing-backoff 导入实现 —— 同「状态机域无关」证据。
3. inc251-openclaw-client.ts(extensions/feishu/src/client.ts, 15864B): resolveSdkDomain(202-205) domain === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu; 3 行 import * as Lark from '@larksuiteoapi/node-sdk'(一包双域); FEISHU_SDK_ORIGIN = https://open.feishu.cn; 自定义域分支(215-216)。 —— 双域差异 = 域字符串。
4. 本仓 feishu-liveness.test.ts 断言形态: rejects.toThrow('bot not in chat')(171 行)、rejects.toThrow('HTTP 500')(178 行)均子串断言 —— channelLabel 前缀机制(FeishuChannel: / LarkChannel:)保留消息尾部, 既有断言不受影响, 飞书域零测试改动。
5. open.larksuite.com 官方 reaction 文档: 可达(SPA 壳 200), .md 端点 404, 正文客户端渲染不可抓取 —— 如实降级标注, 证据以 openclaw 活体代码 + 本仓 FeishuCallbackServer 同族 KAT(inc-28 官方文档示例逐字节验证)为准。
6. 本仓机制盘点: InboundBridge 能力探测为鸭子类型(159 行 channel?.typing bind / 201 行 channel?.reaction bind) —— Lark 实现原语后零桥接改动自动接入; AckReaction 门控(shouldAckReaction scope)与 TypingIndicator 新鲜度门(TYPING_INDICATOR_MAX_AGE_MS = 2min)均平台无关通用层。

## 三、方案与实现(与 openclaw 的偏离如实声明)

1. 共享类提取: 新增 electron/channel/FeishuFamilyLiveness.ts(241 行) —— reaction/typing 完整状态机自 FeishuChannel 逐字迁移(reaction_id 配对, keepalive 抑制, backoff 熔断 99991400/99991403/429 + HTTP 429, 瞬态吞没, stop 清状态, token 瞬态缺失认输), 域差异收口为 deps 注入接口 {channelLabel, getBaseUrl, getConfig, getAccessToken, logWarn}: 状态机自身域无关 —— 与 openclaw「状态机 + 域参数化客户端」同构。
2. FeishuChannel 重构: liveness 字段(channelLabel 'FeishuChannel', getBaseUrl 固定 https://open.feishu.cn, getConfig 读 im-feishu)+ reaction/typing 一行委托; 删除迁移的五方法与双内存映射(324 → 158 行); send/getAccessToken/healthCheck 不变。
3. LarkChannel 接线: 同构 liveness 字段(channelLabel 'LarkChannel', getBaseUrl = baseUrl() —— apiBaseUrl 配置或 https://open.larksuite.com, 尾斜杠归一)+ 委托。 —— openclaw resolveSdkDomain 域参数化等价; apiBaseUrl 覆盖对 reaction/typing 同样生效(测试钉住)。
4. 错误标签纪律: channelLabel 前缀 —— 飞书错误消息与 inc-249 逐字节一致(channelLabel = 'FeishuChannel'), 既有子串断言('bot not in chat'/'HTTP 500')原样通过; Lark 获得自身标签, 归属诚实。
5. 零桥接/生命周期改动: InboundBridge 鸭子类型探测自动接入 Lark 的 ack/typing 生命周期(ack 门控, typing 新鲜度门, msgRef 透传均通用); bootstrap/factory/UI 零改动 —— 原语即唯一新面。
6. 偏离(如实声明): ① openclaw react 工具面以 listReactions 分页发现自身反应后移除(服务其 react 工具面); 本项目 ack 为 add→remove 配对(AckReaction 句柄仅发送成功后移除), 内存映射即可, 未知键 = 防御性边界如实抛错 —— inc-249 纪律逐字保留。 ② openclaw 账号层多账号(账号选择面); 本项目单账号粒度(inc-251 声明保留), deps 注入形态天然支持未来多实例。 ③ openclaw SDK 客户端为 @larksuiteoapi/node-sdk(SDK 面); 本项目为原生 fetch 面(W7 既有形态), 差异仅在 HTTP 层, 状态机纪律同构。

## 四、测试

1. 新增 tests/unit/lark-liveness.test.ts +16 例(harness 与 feishu-liveness.test.ts 完全镜像: electron-log mock + fetch stub + singleton 复位): reaction 9 例 —— add → POST {base}/im/v1/messages/{id}/reactions {reaction_type:{emoji_type:GLANCE}} 并记录 reaction_id(2 fetch: token+send); remove → DELETE + 记录清除 + 再移除抛错; 未经 add remove → 抛错不发请求; 未映射字形 → 抛错不发请求(封闭枚举); envelope code!==0 → 'bot not in chat' 如实抛错; HTTP 500 → 'HTTP 500' 抛错(LarkChannel 标签前缀); code 0 但无 reaction_id → 抛错(openclaw addReactionFeishu 纪律); 未启用 → 抛错不发请求; apiBaseUrl 覆盖 → 自定义 base 生效(域参数化)。 typing 7 例 —— start → 'Typing' 反应 + 重复 start keepalive no-op; stop → DELETE + 清状态 + 再 stop no-op; backoff 码 99991400 → FeishuBackoffError + 状态未记录可重试; HTTP 429 → FeishuBackoffError(429); 瞬态失败 → resolve 吞没 + 下次 start 重试; 无 msgRef/未启用 → no-op; token 瞬态缺失 → no-op(活性信号永不抛错)。
2. 回归: feishu-liveness.test.ts 27 例经委托全绿 —— 状态机逐字迁移 + channelLabel = 'FeishuChannel' 保留既有断言逐字节, 飞书域零测试改动。
3. 零桥接改动 → channel-typing-wiring/channel-reaction-wiring/bootstrap 相关测试不受影响(全量套件验证)。

## 五、验证

- 门禁: vue-tsc 0 错误; tsc(node) 0 错误; eslint 4 个改动文件 0 错 0 警。
- 全量: 6585 passed / 0 failed / 36 skipped(501 文件: 499 passed + 2 既有环境门控 skip, 499.54s; 较 inc-251 基线 6569/0/36 位移恰为 +16 例净增 —— lark-liveness.test.ts 16 例, 零回归)。
- 攻击面目录表面 7 更新: 防御行追加 Lark 活性原语声明(FeishuFamilyLiveness 单实现双域 + 零桥接改动 + 零新增 IPC/事件面), 测试证据行追加 lark-liveness 测试指针, 缺口行追加 inc-252 关闭项与残余(requireMention 门控, 话题群, 多账号, 引用回复)。
- EOL 纪律: 新增源码/测试/文档维持 CRLF 轮廓; 目录文件维持纯 LF 轮廓。

## 六、backlog(本轮不做, 如实挂账)

requireMention 回复门控(openclaw resolveFeishuReplyPolicy bot.ts 360-435; 飞书默认 scope 仅推 @ 机器人群消息故事实正确, 开启「接收群内所有消息」权限后需门控); 话题群群内回复(root_id, openclaw chat-type.ts topic_group/chat_mode topic); Lark 多账号(openclaw accounts 层账号选择证据已取, 本项目单账号粒度无对应物); 飞书引用回复 threading(parent_id); 其余平台活性原语取证(Rocket.Chat/企微/钉钉/公众号/WhatsApp/QQ); 钉钉 getsendresult 投递结果回查(inc-241 挂账); config-driven 失败治理(inc-242 挂账)。 不可逆清单: operator DSL/minScore 拒绝(inc-224); status-reactions.ts 完整控制器(不移植)。
