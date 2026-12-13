# 调研: 跨尝试身份复用与重复容忍合并(inc-283)

日期: 2026-12-13. 主题: Slack 未知发送对账的跨尝试闭环 —— 跨尝试身份稳定复用 + 扫描侧重复容忍合并(openclaw deliveryIntentId/queueId 稳定复用 + partial-reply-reconciliation 融合等价), 闭合 inc-282 挂账的孤儿标记残余.

## 一、问题与动机

- inc-282 重投前对账门落地后, 重投路径仍每次尝试生成新投递身份: 原尝试对账未决而重投再失败时, 原消息标记成为孤儿(原消息可能确实已在平台, 新条目身份无法对账它), 重复投递风险仍未闭合.
- openclaw 队列模型全程稳定身份: deliveryIntentId 即 queueId, 跨重试乃至跨进程重启复用(reusePendingDeliveryIntent: true), recovery 对账以同一 queueId 查询 —— 跨尝试对账在队列模型内是天然能力.
- 目标: 单进程直发模型下的融合等价 —— 台账持久携带投递身份, 重投回放复用该身份, 多次尝试的标记同身份; 扫描侧对同身份重复消息做重复容忍合并(多次投递尝试各自发帖), 投递结论从冲突拒绝升级为 sent + duplicated 如实声明.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc283-*)

1. src/infra/outbound/deliver.partial-reply-reconciliation.integration.test.ts(4721B, 本轮关键新证据): deliveryIntentId 即队列条目 id(cron-direct-delivery:v1:partial-reply-recovery), deliver 携 reusePendingDeliveryIntent: true 开关 —— pending 投递复用原意图 id; 重开进程后 recovery 调 reconcileUnknownSend({ queueId: deliveryIntentId, payloads }), identityless chunk 经对账终结而非重发, 条目 pending -> completed(replay 未被调用); 对账结论携 receipt(platformMessageIds) —— 结论面比单 messageId 更丰富.
2. extensions/slack/src/fork.ts(8432B) + fork.test.ts(13854B): Slack 线程 /fork 会话绑定面(线程分叉 + chat.getPermalink); 测试中的 message_not_found 为 permalink 查询失败时的兜底声明(committed binding 保留), 并非父消息删除回落语义 —— Slack 父消息删除回落证据仍不可取(如实记录, 继续挂 backlog).
3. src/infra/outbound/ 目录清单(约 230 文件): delivery-queue 族含 recovery-params/policy/coordinator 拆分, queueId 搜索命中 24 文件 —— 身份为队列族跨层共享契约.
4. 代码搜索: parent_deleted / thread_parent_deleted 仓库 0 命中 —— 父删除回落面上游亦无证据.

## 三、行业交叉参照

- 跨重试稳定幂等身份是至少一次投递系统的标配: 支付网关幂等键(同键重试返回同一结局)、消息代理稳定投递标签、MTA 队列 id —— 重试身份复用使「是否已发过这一条」跨尝试可回答.
- openclaw reconcileUnknownSend 结论携 receipt(平台消息 id 集合) —— 比我们 messageId 单值更丰富; 本项目结论面为 sent/unresolved 二态 + messageId + duplicated 的融合子集, 不编造 receipt 面.
- 重复容忍合并 vs 冲突拒绝(openclaw conflict 档): openclaw 的冲突拒绝服务队列终结(需判定唯一合法终态 messageId); 我们的对账问题是二元的(是否已投递) —— 同身份同 part 坐标多消息即投递发生的事实证明(可能重复), 合并 + duplicated 如实声明是对「是否已投递」问题的超越面, 同时保留 partCount 不一致的防御守卫.

## 四、设计与实现

- ChannelMessage 增可选字段 deliveryIdentity(出站可携带; 具备对账能力的通道重投回放时复用为本次尝试投递身份, 不具备的通道如实忽略 —— opt-in 消费纪律 replyQuoteText 同构; 常规发送不携带).
- SlackChannel.send(): msg.deliveryIdentity trim 非空则复用为本次尝试身份, 空白/缺位回落 randomUUID(缺位纪律不变).
- SlackDeliveryReconcile 扫描: 同签名同 partIndex 异 messageId 由冲突拒绝改为重复计数 +1(签名校验已通过, 非标记碰撞); 覆盖完整时 sent 结论携 duplicated: true(messageId 取首见消息); partCount 不一致防御守卫保留(签名校验后不可达, 防御性保留).
- SlackReconciliationResult 与 Channel.reconcileUnknownSend 结论 sent 变体增 duplicated?: boolean.
- ChannelRouter.resendFailed: 重投回放增补 deliveryIdentity(台账携带); 对账证明已发结论 duplicated 透传(返回值 + warn 日志重复投递声明).
- IPC/UI: SendFailureResendView 与 electron-api.d.ts 增 duplicated; ImManagement 对账终结提示区分重复投递变体(如实提示人工核对).
- DeadLetterAutoRetry 零改动(自动重投复用 resendFailed, 身份回放与对账门自然生效).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- messageId 取首见消息(API 返回序, Slack 默认新帖在前) —— 存在重复投递时该值非必然按时间序第一帖; duplicated 标志为如实声明面, 不假装精确时序.
- openclaw 结论携 receipt(平台消息 id 集合) —— 本项目不编造 receipt 面, 以 duplicated 标志承载重复事实(平台证据面差异, 如实记录).
- conflict 证据档与证据序契约保留(RANK 不变, 测试钉住序); 扫描合并后 conflict 仅由不可达的 partCount 防御分支产生 —— 契约兼容面不变.
- 身份复用无确定性门槛(无条件复用, openclaw 同): definitely-not-delivered 条目其身份下无标记, 复用无害且语义更干净(新尝试标记延续同一身份谱系).
- 重投回放携带身份后, 若该次重投再歧义失败, 其内联对账(inc-280)以同身份扫描 —— 两次尝试的标记并集覆盖全部 part 时可在线内证明已发(合并语义天然覆盖该场景; 未设专项端到端测试, 由扫描合并单测覆盖逻辑, 如实声明).
- Slack 父消息删除回落证据仍不可取(fork.test.ts message_not_found 非该语义, parent_deleted 搜索 0 命中) —— 继续挂 backlog, 不编造.

## 六、测试

- slack-delivery-reconcile.test.ts: 冲突测试改写为重复容忍合并断言(complete + sent + duplicated + 首见 messageId) + 新增 2 例(多 part 其一重复 / reconcileUnknownSlackSend duplicated 传递), 35 -> 37.
- slack-channel.test.ts SI-9 新增 2 例: 复用身份标记签名同构 / 空白身份诚实回落随机. 21 -> 23.
- ChannelRouter.test.ts inc-283 新增 3 例: 重投回放携带台账身份 / 对账证明已发重复投递 duplicated=true 条目终结 / 无重复缺位(旧语义不变).
- 定向 4 文件 104 passed 全绿 + 视图回归 100 全绿; 门禁: eslint 10 文件 0 错, vue-tsc 0 错(过程中一处局部断言类型补全 duplicated, 如实记录), tsc node 0 错.

## 七、全量

- 全量: 7070 passed / 0 failed / 36 skipped(7106 例; 519 文件: 517 passed + 2 既有环境门控 skip, 549.34s; 较 inc-282 基线 7063/0/36 位移恰为 +7 例净增 —— 扫描合并 2 + SI-9 2 + 对账门 3, 零回归; 文件数 519 → 519 不变)。
