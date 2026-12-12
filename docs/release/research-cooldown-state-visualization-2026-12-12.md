# 失败冷却态可视化 调研与实现报告（inc-240）

日期：2026-12-12 ｜ 迭代：inc-240 ｜ 主线：出站失败治理收尾（inc-236 失败冷却+台账 → inc-239 死信持久化+重投 → inc-240 冷却态可视化）

## 一、现状与问题

inc-236 给 ChannelSendGuard 建了每通道失败冷却（连续 3 次失败臂冷却 60s + 期满探测 half-open），inc-239 把台账持久化并加了检视/重投面板。但冷却状态本身对用户不可见 —— 通道被冷却时 UI 上没有任何信号，用户不知道「现在发不出去是因为在冷却、还有多久恢复」。台账残余挂账项「冷却态无 UI 可视化」本轮关闭。

## 二、竞品口径（openclaw 活体实取，存档 .tmp-build-logs/inc240-research-raw1.json + inc236-research-raw3.json）

1. src/infra/channels-status-issues.ts（4167B 实取）：通道退化以结构化 status issues 暴露 —— { channel, accountId, kind, message, fix }，每条带可操作的修复指引；优先级纪律「Dead ingress outranks the restart-pending short-circuit —— 把退化藏在『状态可能过期』后面正是静默损失不可见的原因」；terminal-disconnect/blocked 类问题明确「需要操作员行动」。
2. src/gateway/channel-health-policy.ts（9292B 实取，inc-240 新取证）：evaluateChannelHealth 原因词表（unmanaged/terminal-disconnect/blocked/ingress-unavailable/startup-connect-grace/not-running/busy/stuck/stale-socket/reconnect-grace）；纪律「Absence is unknown, never fine」—— 缺位不是健康；「传输活性与入站准入是独立失败域」不得合并掩盖；注释明言共享常量让后台健康监视器与按需就绪探针「两个面一致评估通道生命周期窗口」—— 面间一致性纪律。
3. src/gateway/channel-health-monitor.ts（7776B 实取）：重启冷却 = DEFAULT_COOLDOWN_CYCLES(2) × CHECK_INTERVAL(5min) 按 channel:account 作用域；冷却窗内跳过重启；terminal-disconnect/blocked 跳过自动恢复交操作员 —— 冷却是显式有界行为而非静默挂起。
4. openclaw UI 先例（inc240-research-raw1 cooldownUntil 搜索）：cooldownUntil 契约出现在 models-auth-status 与 ui/src/pages/chat/components/chat-model-provider-heading.tsx 等 —— openclaw 在 UI 面直接暴露冷却截止时间（用户可见倒计时形态），本项目冷却面板同精神。

## 三、方案与实现

1. 真源不变：ChannelSendGuard 是冷却状态唯一真源（内存 states），不新增存储 —— 可视化只读快照，零新状态。
2. ChannelSendGuard.snapshotAll()：导出 SendGuardChannelState { channelId, inCooldown, cooldownUntil?, remainingMs, consecutiveFailures }；仅有失败历史的通道出现（不编造健康通道 —— 与 openclaw「absence is unknown never fine」同精神：快照只报告已知失败状态，健康断言由 UI 结合登记表得出）；注入时钟确定性；按 channelId 排序稳定输出。
3. IPC channel:send-guard-state：handler 合并 ChannelRouter.listMetadata()（displayName）与 snapshotAll —— 渲染端不需要知道通道类型映射；零请求参数。
4. 接线同 inc-239 全链路：preload 常量 CHANNEL_SEND_GUARD_STATE + agentRuntime.sendGuardState + electron-api.d.ts 类型 + channelRegistry 登记（类型级键匹配强制）+ ipc handler。
5. UI：ImManagement.vue 状态仪表板新增「失败冷却」面板（入站连通性与死信台账之间 —— 状态在前、记录在后）：
   - 仅列出有失败历史的通道（consecutiveFailures > 0）；空态如实显示「当前没有通道处于失败冷却，出站通道健康」；
   - 冷却中行：danger 标签「冷却中 · Xs 后探测」+ 红色边框；未臂冷却但有失败：warning 标签「连续失败 N 次」；
   - 倒计时本地 tick（1s interval，按 cooldownUntil 绝对截止计算）—— 无轮询风暴；归零后自动向 IPC 刷新一次（探测结果以主进程为真源，不本地编造成功清零/失败重臂）；无冷却时定时器停止，组件卸载清理；
   - 面板头说明臂冷却阈值/时长/探测语义（用户可理解为什么被冷却、多久恢复 —— openclaw fix 指引纪律的轻量形态）。

## 四、测试

1. channel-send-guard.test.ts 追加 4 例（describe「inc-240: snapshotAll 冷却状态快照」）：无失败历史 → 空快照；未达阈值 → 行驻留 inCooldown=false + consecutiveFailures 准确；达阈值臂冷却 → inCooldown + cooldownUntil + remainingMs 注入时钟确定性 + 期满行仍驻留（成功/reset 才清）；recordSuccess 清零回空 + 多通道排序。
2. 金丝雀同步：ipc-channel-registry channel 域 9→10；ipc-event-channel-guard registry 总数 292→293；ipc-split-guard channel.ts 14→15。
3. 集群 5 文件（channel-send-guard + ipc-channel-registry + ipc-event-channel-guard + ipc-split-guard + ipc-contract-guard）224 passed / 0 failed 绿（新增 4 例）。

## 五、验证

- 门禁：vue-tsc 0 错误；tsc node 0 错误；eslint 11 个改动文件 0 错 0 警。
- 全量：- 全量: 6380 passed / 0 failed / 36 skipped(490 文件: 488 passed + 2 既有环境门控 skip, 492.86s; 较 inc-239 基线 6376/0/490 位移恰为 +4 例净增, 零回归, 首跑即全绿)。
- 攻击面目录表面 7 更新：防御行追加冷却态可见性声明；测试证据行追加 snapshotAll 指针；缺口行关闭「冷却态无 UI 可视化」残余（「确定未投递」分类与重投自动调度仍开放，如实保留）。
- EOL 纪律：源码/测试文件维持各自工作区轮廓（CRLF 文件保持 CRLF，三个金丝雀测试按其 HEAD 纯 LF 轮廓修改）。

## 六、backlog（本轮不做，如实挂账）

「确定未投递」错误分类（需逐平台错误码取证）；重投自动重试调度（openclaw resubmitted 后 5 分钟内 runtime 重试对标）；config-driven 冷却/保留龄参数（待 IMConfigStore 扩展字段）；冷却态跨进程重启可见（冷却是内存态，重启清零 —— openclaw channel-health-monitor 同为内存态，行为对标一致，如需持久化再评估）。
