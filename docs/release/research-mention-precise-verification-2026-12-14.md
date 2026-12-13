# inc-314 调研报告 —— mention 精确核对消费面(wasMentioned bot open_id 校验融合, 存在性启发降级保留)

日期: 2026-12-14
迭代: inc-314
主题: wasMentioned 精确核对 —— FeishuCallbackServer getBotOpenId 身份提供者注入(inc-313 身份面消费) + isFeishuBroadcastMention 广播提及判定 + 身份未知存在性启发诚实降级

## 一 问题与动机

- inc-249 挂账: wasMentioned 为 mentions 数组非空的存在性启发 —— 当时事实约束为无 bot open_id 来源。inc-313 身份面达成后, openclaw 按 bot open_id 校验后声明的精确语义可融合(群内他人互 at 不再误判机器人在场)。

## 二 活体取证

- 本轮新增取证(api.github.com 活体实取, 归档 .tmp-build-logs):
  · inc314-openclaw-feishu-mention.ts(3835B): 三函数实证 —— isFeishuBroadcastMention(key @all/@_all 小写归一 或 id.open_id/user_id/union_id 任一 trim 小写等于 all); extractMentionTargets(过滤广播 + 过滤 bot 自身 open_id 后提取他人提及目标); isMentionForwardRequest(转发请求判定: 存在他人提及 且 (单聊 或 含 bot 提及))。另 normalizeFeishuMentionSource 提及渲染归一(@ key → <at user_id> 标签, 正则按 key 长度降序防前缀误替, 命令源区间保护)。
  · inc-313 取证件复用: probe.ts bot/v3/info 身份来源(本轮消费面直接引用 inc-313 身份面, 无新增来源依赖)。

## 三 行业交叉参照

- openclaw 三消费面分层: ① wasMentioned/requireMention 门控(本轮融合); ② extractMentionTargets 他人提及提取(出站 at 渲染场景, 我们出站 at 渲染面未建, 挂账); ③ isMentionForwardRequest 转发判定(消息转发治理场景, 挂账)。
- 广播提及口径: openclaw 渲染校验排除 @all(渲染无意义)但 ack/门控语义包含机器人 —— 我们沿 inc-249 既定 ack 口径(两形态 @all key 与 id all 均计入), 与 openclaw 门控语义一致。
- 提及渲染归一(normalizeFeishuMentionSource): LLM 命令源语义设施(@ key 还原为 <at> 标签供模型理解) —— 我们入站文本为原文直注, 渲染归一为后续 LLM 上下文优化项(挂账)。

## 四 设计与实现

1. FeishuCallbackServerOptions.getBotOpenId 可选注入(一般为通道 botOpenId(), inc-313 身份面); 类字段 + 构造器承接。
2. parseFeishuEventPayload 增 botOpenId 参数; wasMentioned = resolveFeishuWasMentioned(mentions, botOpenId) —— 身份已知: mentions 含 bot open_id 或广播提及(isFeishuBroadcastMention openclaw 等价: key @all/@_all 或 id 三元 all); 身份未知: 存在性启发(inc-249 原语义, 不倒退不编造)。
3. bootstrap 双实例接线: startFeishuCallback/startLarkCallback getBotOpenId → router.get(通道).botOpenId()(每请求活读, 身份探测完成即时生效, 无需重启端点)。
4. 行为变更面: 仅身份已知且群内 mentions 全为他人时 wasMentioned 由 true 变 false(精确核对意图行为); 身份未知路径逐字保留原语义(既有测试零改动全绿实证)。

## 五 偏离与如实声明

- 精确核对仅在身份已知时生效: bot open_id 未解析(探测失败/未启动)期间存在性启发回落 —— 不倒退不编造, 与 inc-249 行为一致; 退避重试族挂账(inc-313 已声明)。
- @all 计入 wasMentioned: 沿 inc-249 ack 口径(openclaw 渲染校验排除但门控语义包含) —— 有意口径差异, 如实记录。
- extractMentionTargets/isMentionForwardRequest/提及渲染归一不融合: 分别为出站 at 渲染/转发治理/LLM 上下文设施, 当前能力面无对应消费方, 挂账。
- mention 核对不改变消息投递: wasMentioned 为活性事实字段(下游门控消费), 本轮不引入 requireMention 门控行为(通知语义, 挂账)。

## 六 测试

- feishu-callback-server.test.ts +5 例: 身份已知含 bot open_id true / 仅他人 false(精确排除) / 广播两形态(@all key 与 id all)true / 无 mentions false / 身份未知存在性回落 true(不倒退)。合计 76 例全绿。
- 既有 mention 用例(存在性语义)零改动全绿 —— 回落路径逐字保留实证。
- 三道门禁: eslint 改动 3 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7211 passed, 0 failed, 16 skipped, 483 文件, 时长 463.92s

## 七 Backlog 增量

- extractMentionTargets 他人提及提取(出站 at 渲染面建时融合); isMentionForwardRequest 转发判定(消息转发治理); 提及渲染归一(LLM 上下文优化); requireMention 门控行为(通知语义如需要再评估); 退避重试族(身份探测失败后台恢复); 多账号身份键路由; fetchMessage 作者核对与 chatId 回落成本再评估; 落盘防抖合并写; Discord pins >50 before 游标翻页; Slack pinned_message_info 快照消费面; 置顶/反应事件常驻面板形态; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投能力声明扩展。
