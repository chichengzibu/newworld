# inc-291 调研报告 —— 部分失败已发块 id 持久化(openclaw OutboundDeliveryError partial-results 证据融合)

日期: 2026-12-14
迭代: inc-291
主题: 部分失败已发块 id 持久化 —— ChunkSendError.sentChunkIds + 失败事件 partial 证据 + 失败台账持久化 + 死信面板悬停可见(openclaw OutboundDeliveryError partial-results 证据纪律融合等价)

## 一 问题与动机

- inc-236 立分块部分失败语义: 部分块已投递成功而后续块失败时抛 ChunkSendError 携带 sentChunks/totalChunks, 上层可如实记录 已投递至第 N 块. 但错误只携带计数不携带已投递块的平台 id —— 已发块在平台无身份, 运营者无法逐块核对, 重投/对账缺少最直接证据.
- 死信面板已展示部分投递计数(N/M 块), 却无法回答哪些块已投递 —— 证据链在 id 处断裂.
- openclaw 把部分结果作为错误一等证据: OutboundDeliveryError 携带 results/payloadOutcomes/sentBeforeError, isProvenBatchNotSent 以 per-outcome sentBeforeError 逐项判定批次级未发. 计数不足以证据, id 才是可核对身份.

## 二 活体取证

本迭代经 api.github.com 代码搜索与 contents 抓取新鲜取证(fetch-inc291.cjs, 归档于 .tmp-build-logs):

- 代码搜索 OutboundDeliveryError deliver-types.ts: 命中 1 处, src/infra/outbound/deliver-types.ts.
- 抓取归档 inc291-openclaw-src-infra-outbound-deliver-types.ts(6812B): OutboundDeliveryError 携带 results(OutboundDeliveryResult[], 逐条持 messageId 平台 id + outcome + target) / payloadOutcomes(OutboundPayloadDeliveryOutcome[]) / sentBeforeError / stage; 构造函数对证据数组防御拷贝(this.results = [...(options.results ?? [])]) —— 证据不可变纪律.
- 交叉核对存档 inc283-openclaw-src-infra-outbound-deliver-queue-state.ts: isProvenBatchNotSent 对每个 outcome 逐项检查 sentBeforeError 与可证明未发 —— 部分失败证据须逐项持久化方能参与下游判定.
- 检索排除项复核: allowLeadingMalformed 在 openclaw 为定义未被使用(唯一命中定义处, 调用方不传该标志), 我方 v1/v2 malformed 保留行为已与实际行为对齐, 本轮不融合(取证教训: 融合前先验证标志实际用法).

## 三 行业交叉参照

- openclaw: 部分结果为错误一等证据 —— 逐项(results + payloadOutcomes) + 防御拷贝 + 终端判定参与(OutboundAuditTerminal failed/unknown 携带 sentBeforeError 与 results), 错误对象为跨层证据唯一载体.
- 消息队列行业实践(DLQ / partial batch ack): 批次中途失败须可识别成功项, 否则重投将重复已发项或遗漏未发项; 逐项证据是安全重投与人工核对的前提.
- 我方栈既有证据面: DeliveryCertainty(传输层判定) / DispatchAccounting(调度终端核算) / SendFailureLedger(快照持久化) —— sentChunkIds 补齐其中身份证据缺口, 使三层证据从 可能/终端/计数 升级为 可逐块核对的 id 全集.
- 结论: 计数说明发了几块, id 说明发了哪几块. 本轮将部分失败证据从计数升级为 id, 完成 openclaw partial-results 证据纪律的块级等价融合.

## 四 设计与实现

1. MessageChunker.ts(证据源):
   - ChunkSendError 增 sentChunkIds: string[] 字段(空数组 = 通道无法回报 id, 诚实缺位); 构造选项扩为 { cause?, sentChunkIds? }, 证据数组防御拷贝(openclaw 构造函数纪律等价);
   - sendChunksSequentially 的 sendOne 签名扩为 (chunk, index) => Promise<string | void>: 返回的 id trim 非空收集入 sentIds, 失败时随 cause 一并携带; void 返回 = 旧行为兼容.
2. 三证据通道捕获回报(成功路径零改动, 闭包数组原样保留):
   - TelegramChannel: 常规路径与原生引用回落路径均返回捕获的 message_id;
   - DiscordChannel: 成功响应体 id 返回;
   - SlackChannel: 逐块 ts 返回(消息 id 即 ts; 对账路径同样受益);
   - WhatsApp/企微/公众号平台响应不回报身份, sendOne 保持 void(诚实缺位); 飞书/Lark 单消息无分块, 不在本轮范围.
3. ChannelRouter: im:channel:send:fail 事件 partial 对象携带 sentChunkIds(非空才挂 —— 字段缺位 = 诚实缺位, 与台账可选字段纪律一致).
4. 台账持久化(跨重启可见):
   - ChannelSendGuard SendFailureRecord 增可选 sentChunkIds 字段; recordFailure 非空才入记且拷贝([...]) 防引用泄漏;
   - SendFailureLedger 磁盘快照 save/load 双向序列化; 载入逐条校验(非数组 → 缺位 / 非空字符串逐项过滤 / 全滤空 → 缺位 = 旧记录无证据语义 —— 磁盘是不可信输入纪律, 与 deliveryIdentity 同构).
5. UI 死信面板: 部分投递列悬停 title 展示已投递块平台 id 全集(证据可见; 不新增列避免高频健康态噪声).

## 五 偏离与如实声明

- sentChunkIds 仅部分失败错误携带: 全成功路径的身份走 inc-288 回执面(ChannelSendReceipt.platformMessageIds), 不重复建设.
- 通道覆盖: 仅 Telegram/Discord/Slack 回报 id(平台响应自带身份); 其余通道诚实缺位, 不编造.
- resendFailed 不消费 sentChunkIds: 重投仍全量回放载荷; 逐块跳过已发块需重投路径更深重设计(平台幂等键/逐块断点), 记入 backlog.
- 死信面板用悬停 title 而非独立列: 部分失败为低频事件, 加列使高频健康态全为噪声; title 为原生零布局风险形态.
- UI 展示无自动化测试面(el-table-column slot 在视图测试 stub 不渲染), 由类型门禁与人工查看保证.

## 六 测试

- channel-send-guard.test.ts 追加 6 例(返回 id 按序收集 / void 兼容空数组 / 空白 id 诚实过滤 / 重抛保留 sentChunkIds 同一实例 / recordFailure 拷贝入记不随错误对象数组变异 / 空数组与非分块错误字段缺位).
- send-failure-ledger.test.ts 追加 3 例(save-load 往返保真 / 磁盘投毒非数组丢弃条目保留 / 含非字符串逐项过滤).
- telegram-channel.test.ts 与 DiscordChannel.test.ts 与 slack-channel.test.ts 各追加 1 例(真实 HTTP server 与 fetch 桩部分失败 → 错误携带首块平台 id; Slack 例含对账未决路径与投递身份附挂交叉验证).
- ChannelRouter.test.ts 追加 2 例(fail 事件 partial 携带 + 台账入记 / 空 id 字段缺位语义).
- 定向: 12 测试文件 274 passed / 0 failed / 5 skipped(279 例), 零回归.
- 门禁: eslint 0 / vue-tsc 0 / tsc(node) 0.

## 七 全量

- 全量: 7211 passed / 0 failed / 36 skipped(7247 例; 524 文件: 522 passed + 2 既有环境门控 skip, 557.41s; 较 inc-290 基线 7197/0/36 位移恰为 +14 例净增 —— 台账 6 + 持久层 3 + 通道 3 + 路由 2, 零回归; 文件数 524 不变).
