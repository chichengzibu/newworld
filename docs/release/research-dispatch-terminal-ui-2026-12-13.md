# 调研: 调度终端态 UI 可视化(inc-271)

日期: 2026-12-13. 主题: 调度终端标签列 —— inc-270 DispatchAccounting 用户面闭合(openclaw audit-event-row.ts 扁平结局编码呈现等价).

## 一、问题与动机

- inc-270 将调度核算四终端(sent/suppressed/failed/unknown)与阶段枚举(platform_send/queue/unknown)落入死信台账, 但数据无用户面: 台账视图只暴露投递确定性列, 运维最需要知道的「这条消息死在调度链路哪一段」不可见.
- 运维分流语义: 本端抑制/通道缺位/未派发 = 请求未离开本机, 可安全重投; 派发失败 = 平台侧确定失败, 需排查; 投递不明 = 可能已被平台处理, 重投有重复风险. 此前需读原始 dispatch 结构才能判断.
- openclaw 以审计表一等公民承载同语义: message_outcome/reason_code/failure_stage 扁平编码列族, 人类可查询.

## 二、活体取证(本轮 api.github.com / raw main 实取, 归档 .tmp-build-logs/inc271-*)

1. src/audit/audit-event-types.ts(10491B):
   - AuditEventStatus 七态(started/succeeded/failed/cancelled/timed_out/blocked/unknown); AuditMessageFailureStage = platform_send | queue | unknown(阶段枚举原值, inc-270 已沿用).
   - AUDIT_OUTBOUND_MESSAGE_SUPPRESSED_REASONS 五项冻结表(hook 取消/空载荷/无可见载荷族) —— 抑制原因枚举即展示词表.
2. src/audit/audit-event-row.ts(15826B): 消息审计行列族 = direction/channel/conversation_kind/message_outcome/reason_code/delivery_kind/failure_stage/duration_ms/result_count —— 扁平化规范化结局码列; 行解码逐列校验(坏行如实抛) —— 终端/原因/阶段三维一行且坏数据不掩盖的展示纪律.
3. docs/cli/audit.md(21407B): 台账记录身份/次序/来源/动作/状态与规范化结局码 —— 人类可查询的结局编码面.
4. 代码搜索(本轮 search/code): OutboundAuditTerminal 消费者 = outbound-audit.ts 与 delivery-queue 族; deliveryKind 消费者含 audit-event-row.ts 与 docs/cli/audit.md —— 结局编码由审计写入面与查询面共同消费(归档 inc271-research-raw.json).

## 三、行业交叉参照

- 审计表扁平结局码列族与 HTTP 状态码列、日志级别列同构: 少量可枚举结局码 + 一眼分流, 优于把原始 JSON 倾倒进 UI.
- el-tag 类型语义 info/warning/danger 与本项目台账既有口径(投递确定性列同族)一致: info = 本端/可恢复, warning = 投递歧义, danger = 平台侧确定失败.
- openclaw 为 headless CLI 查询面, 本项目为 GUI 台账 —— 等价形态是表格列 + 标签, 而非查询 CLI.

## 四、设计与实现

- 新模块 src/utils/dispatchTerminalDisplay.ts: 纯函数 describeDispatchTerminal(dispatch) —— 无 IO, 不重复判定(判定源仍为 inc-270 DispatchAccounting, 本轮只做展示投影, 单一判定源纪律).
- 映射: suppressed + cooldown-gate → 本端抑制(info); suppressed + channel-missing → 通道缺位(info); failed + queue → 未派发(info); failed + platform_send/unknown → 派发失败(danger); unknown → 投递不明(warning).
- 非法/缺位形态(含 inc-270 前旧记录无核算字段) → undefined: 不渲染标签, 不编造(与投递确定性列同纪律).
- ImManagement.vue 死信台账表新增「调度终端」列(宽 100, 紧随投递确定性列) + 面板提示增两行说明终端语义.
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- openclaw 为 headless CLI + 持久审计表, 本项目为 GUI 台账列 —— 等价形态为列呈现, 不移植 CLI 查询面.
- sent 终端不在失败台账渲染(recordSuccess 路径不入台账); 映射函数保留 sent 分支返回 undefined 以保分类面完整性.
- 抑制原因仅渲染本项目有对应面的 cooldown-gate/channel-missing; openclaw hook 取消/空载荷族无对应机制, 未知原因返回 undefined 不编造标签.
- 旧台账记录(inc-270 前)无 dispatch 字段 → 不渲染标签, 如实留白而非追认编造.

## 六、测试

- 新增 tests/unit/dispatch-terminal-display.test.ts 6 例(五类映射分支 + 非法形态不编造).
- ImManagement 视图回归 85 例绿; 定向合计 91 passed.
- 过程修复如实记录: 测试导入路径首写 ../utils 层级错误已修正; 提示文案锚点首试因行内缩进差异 count=0, 改无缩进锚点命中.

## 七、全量

- 全量: 6840 passed / 0 failed / 36 skipped(6876 例; 514 文件: 512 passed + 2 既有环境门控 skip, 521.51s; 较 inc-270 基线 6834/0/36 位移恰为 +6 例净增 —— dispatch-terminal-display 6, 零回归; 文件数 513 → 514)。
