# 调研: 发送调度核算(inc-270)

日期: 2026-12-13. 主题: DispatchAccounting 调度终端核算 —— openclaw deliver-types.ts 调度核算等价.

## 一、问题与动机

- inc-239 死信台账 + inc-241 投递确定性已回答「能否重投」与「有无重复投递风险」, 但发送路径缺统一终端态核算视图.
- 派发前拒绝(通道缺位/冷却门)、失败前部分投递、歧义投递四类事实散落在 rejectedByCooldown/partial/certainty 各布尔字段, 没有单一分类回答「这条消息在调度链路的哪一段死掉」.
- openclaw 以结构化终端分类承载该语义: 未派发错误 + 四终端(sent/suppressed/failed/unknown) + 失败阶段 + sentBeforeError 调度不确定性.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc270-research-raw2.json)

1. src/infra/outbound/deliver-types.ts(6812B):
   - PlatformMessageNotDispatchedError: code OPENCLAW_PLATFORM_MESSAGE_NOT_DISPATCHED, retryable 缺省 true; retryable=false 为「平台派发前拒绝」(isPlatformMessageRejectedError 判定族); 空消息回落缺省文案.
   - OutboundAuditTerminal 四终端: sent / suppressed(reasonCode) / failed(failureStage + sentBeforeError) / unknown(failureStage + sentBeforeError).
   - OutboundDeliveryError.sentBeforeError 派生: 显式标志 OR 有结果 OR 失败载荷先前投递(歧义批次的保守口径).
   - 抑制原因码 7 项: cancelled_by_message_sending_hook / cancelled_by_reply_payload_sending_hook / empty_after_*_hook / no_visible_payload / adapter_returned_no_send / adapter_returned_no_identity.
2. src/audit/audit-event-types.ts(10491B): AuditMessageFailureStage = platform_send | queue | unknown(阶段枚举原值).
3. openclaw 上游 extensions/feishu send-context.ts(2865B, 与 inc257 归档逐字节一致): AsyncLocalStorage 环境权威绑定, assertCurrent 终局交接失败转 not-dispatched(retryable 仅重启原因可传); 环境绑定层服务于跨缓存客户端的调用权威隔离.
4. openclaw 上游 agents/command delivery-authority.ts(3230B): 投递守卫 prepare/release + restart-only abort —— 依赖会话源权威体系.
5. 代码搜索(本轮 api.github.com search): PlatformMessageNotDispatchedError 命中 20 文件(src/infra/outbound 族 + 各扩展出站路径) —— 调度核算为 openclaw 出站面基础设施而非孤立工具.

## 三、行业交叉参照

- 投递不确定性语义与 HTTP 幂等族一致: 4xx 拒绝于处理前(确定未投递可安全重试), 5xx/超时歧义(可能已被平台处理, 重试有重复风险) —— 与 RFC 9110 幂等语义同族(inc-269 已取 RFC 9110, 本轮沿用口径).
- 抑制(intentional suppression)与失败(failure)分立为审计一等公民: 本端有意抑制(冷却门)不污染失败率口径, openclaw reasonCode 族与本项目 suppressed/cooldown-gate 同构.
- 本项目既有 DeliveryCertainty 三态(确定未投递/可能已投递/未知)为判定基座 —— 本轮不重复造判定, 只做终端态投影(单一判定源纪律).

## 四、设计与实现

- 新模块 electron/channel/DispatchAccounting.ts: PlatformMessageNotDispatchedError(code PICLAW_ 前缀 + retryable + 类型守卫) + DispatchFailureStage(platform_send/queue/unknown 沿用 openclaw 原值) + DispatchSuppressionReason(cooldown-gate/channel-missing) + DispatchTerminal 四终端联合 + classifyDispatchTerminal 纯函数 + isDispatchTerminal 磁盘校验(与投递确定性同纪律).
- 判定顺序: 冷却门/通道缺位 → suppressed(门判定优先于错误文本); not-dispatched 错误 → failed/queue; 其余经 DeliveryCertainty —— definitely-not-delivered → failed(preflight 判据为 queue, 其余 platform_send), possibly-delivered/unknown → unknown 终端(不猜).
- sentBeforeError 派生: ChunkSendError sentChunks > 0 本端事实(facts.sentChunks 注入面优先); 5xx 族「可能已投递」不证明「已先前投递」—— sentBeforeError 保持 false, 歧义由 unknown 终端承担(与 openclaw 部分投递事实的诚实区分).
- 接线: ChannelSendGuard.recordFailure 附 dispatch 终端; recordCooldownRejection 附 suppressed/cooldown-gate; 新 recordNotDispatched(未派发终端恒 failed/queue, 不臂冷却 —— 无真实通道可保护, 载荷保留供通道重注册后重投).
- ChannelRouter.send 通道缺位路径: 构造 PlatformMessageNotDispatchedError 并入台账(此前该路径不留痕 —— 本轮起死信台账可见「消息因通道缺位未派发」且可重投).
- SendFailureLedger coerce/save 增 dispatch 字段(逐条 isDispatchTerminal 校验, 非法丢弃); SendFailureRecordView 与 electron-api.d.ts 同步(附加可选字段, 台账 schemaVersion 维持 1 —— 与 inc-241 certainty 先例一致).
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- openclaw 以 AsyncLocalStorage 环境绑定隔离调用权威(signal/handoff/onPlatformSendDispatch 跨缓存客户端); 本项目单进程单写者, 发送为同步调用链(ChannelRouter.send → channel.send), 环境绑定层无对应面 —— 错误类型与终端分类落地, 绑定层不做(无死表面).
- openclaw delivery-authority 依赖会话源权威体系(prepare/release + restart-only abort); 本项目无对应面, 不移植.
- 抑制原因仅实现有对应面者(cooldown-gate/channel-missing); openclaw hook 取消/空载荷/adapter 无身份族在本项目无对应机制, 不编造.
- openclaw sentBeforeError 含「有结果 OR 失败载荷先前投递」多源派生; 本项目发送为单消息同步路径, 派生源仅分块部分投递本端事实(更简, 如实声明).
- sent 终端由调用方构造(recordSuccess 路径不入台账), 联合保留分类面完整性供磁盘校验与未来扩展.

## 六、测试

- 新增 tests/unit/dispatch-accounting.test.ts 18 例(DA-1 错误类 3 / DA-2 抑制与未派发 4 / DA-3 确定性映射 8 / DA-4 派生与校验 3).
- channel-send-guard 42 → 47 例(inc-270 接线 5 例: recordFailure 三形态 dispatch / recordCooldownRejection suppressed / recordNotDispatched 不臂冷却 + 载荷保留).
- send-failure-ledger 11 → 14 例(dispatch 往返保真 / 投毒丢弃 / 旧快照向后兼容).
- ChannelRouter 21 → 22 例(通道缺位未派发终端入台账 + 载荷保留 + 不臂冷却).
- 过程修复如实记录: 错误类构造器 options 由必填改可选(测试暴露缺省调用崩溃); TS2532 sentChunks 可选字段以 ?? 0 收口.

## 七、全量

- 全量: 6834 passed / 0 failed / 36 skipped(6870 例; 513 文件: 511 passed + 2 既有环境门控 skip, 519.05s; 较 inc-269 基线 6807/0/36 位移恰为 +27 例净增 —— dispatch-accounting 18 + channel-send-guard 5 + send-failure-ledger 3 + ChannelRouter 1, 零回归; 文件数 512 → 513)。