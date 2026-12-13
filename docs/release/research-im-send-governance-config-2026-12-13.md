# 调研: 发送失败治理配置化 —— 每通道阈值/冷却配置面(inc-261)

日期: 2026-12-13 · 迭代: inc-261 · 主题: 发送失败治理配置化 · IMConfig.sendGovernance
取证存档: .tmp-build-logs/inc261-openclaw-*(openclaw main 活体实取)

## 一、现状与问题

inc-236 已建 ChannelSendGuard(每通道失败冷却 + 失败台账 dead letter 语义), inc-239/240/241/242 续建台账持久化/快照 UI/投递确定性/冷却门拒绝语义 —— 但治理参数 failureThreshold=3 / cooldownMs=60_000 / maxLedgerEntries=200 为 guard 内硬编码常量(构造器 opts 仅测试注入, 产品配置面无入口)。运维场景变化时(平台限流收紧需调低阈值; 故障期拉长冷却防猛敲; 死信积压需扩容台账)必须改代码。inc-242 调研已将「config-driven 失败治理 + dispatch 核算」挂账(send-context.ts 取证已存 inc257), 本迭代关闭其配置化部分。

## 二、取证(openclaw main, 活体实取)

- extensions/active-memory/config.ts(9830B): circuitBreakerMaxTimeouts 与 circuitBreakerCooldownMs 为可配置参数 —— resolveIntegerOption(原始值, 缺省, {min, max}) 有界整数解析(maxTimeouts 1..20, cooldownMs 5000..600_000), 越界/非法回落缺省; 缺省族常量 DEFAULT_CIRCUIT_BREAKER_COOLDOWN_MS / DEFAULT_CIRCUIT_BREAKER_MAX_TIMEOUTS —— 熔断参数的有界配置纪律(本迭代边界设计直接等价来源)。
- extensions/telegram/src/error-policy.ts(2326B): resolveTelegramErrorPolicy —— topicConfig.errorPolicy || groupConfig.errorPolicy || accountConfig.errorPolicy || always 三层配置解析; errorPolicy always/once/silent + 错误冷却 DEFAULT_ERROR_COOLDOWN_MS = 14_400_000(4h, 错误通知去重面); buildTelegramErrorScopeKey account:chat:thread 作用域键 + shouldSuppressTelegramError 内存作用域冷却(过期裁剪 + scope 超 100 全局裁剪)。
- extensions/telegram/src/sendchataction-401-backoff.ts(10153B): BACKOFF_POLICY = {initialMs: 1000, maxMs: 300_000, factor: 2, jitter: 0.1} —— 401/429 授权退避有界(5min 上限)+ jitter + isSuspended/reset 面 + retirementSignal 提前 abort 退避。
- 代码搜索(cooldownMs / failureThreshold / circuitBreaker / backoffMs / maxAttempts 族): openclaw 无「每通道出站发送失败冷却」可配置项 —— 其冷却族作用于入站重启 / cron 告警 / Telegram 错误通知, 出站靠 durable 队列 + SQLite 死信(24h 保留)。本项目出站发送冷却治理本身为差异化面(inc-236 偏离如实声明一致), 本迭代将该差异化面配置化。
- 业界共识(本仓 electron/agent/RetryPolicy.ts 设计注记已存档调研): 熔断三态 / 连续失败开闸 / 30-60s 冷却 / half-open 放行探测 / 成功才完全关闭; 有界参数配置 + 缺省回落为 resilience4j 类库通行做法。

## 三、方案与实现

1. ChannelSendGuard.ts: 新增 SendGovernancePolicy(failureThreshold? / cooldownMs?) + SEND_GOVERNANCE_BOUNDS(阈值 1..100, 冷却 0..3_600_000ms) + normalizeSendGovernance 纯函数 —— 非对象 → undefined; 逐字段整数 + 有界校验, 非法字段逐项丢弃回落缺省(诚实回落, openclaw parseOptionalPositiveInt / resolveIntegerOption 纪律等价); 全部非法 → undefined(= 跟随 guard 缺省, 不写策略)。
2. ChannelSendGuard 实例面: channelPolicies 每通道覆盖 Map + setChannelPolicy(严格校验, 非法即抛, 与构造器同纪律; 已臂冷却的 cooldownUntil 不追溯重算, 新策略只影响后续臂冷却, 如实声明) / clearChannelPolicy / getEffectivePolicy(覆盖 ?? 缺省, 运行时判定与 UI 检视共用); recordFailure 经 getEffectivePolicy 参与判定(缺位时行为与 inc-236 完全一致); reset() 全量复位含策略(运行面策略随下次 register 按配置重新应用, 复位不丢配置)。maxLedgerEntries 维持 guard 级常量 —— 台账为全通道共享 FIFO, 每通道化无意义(偏离如实声明)。
3. IMConfigStore.ts: IMConfig 增 sendGovernance?: SendGovernancePolicy(类型自 ChannelSendGuard 导入, 单一真源)。
4. ChannelRouter.ts: register 应用每通道策略(normalizeSendGovernance(IMConfigStore.get(meta.kind)?.sendGovernance) → setChannelPolicy); unregister 清除策略覆盖(不残留旧策略)。channel-config:save → refreshChannels → 重注册, 策略自然跟随热更新 —— 零新增 IPC/事件面。
5. ImManagement.vue: 失败冷却阈值(el-input-number 1..100, placeholder 默认 3) + 冷却时长(秒, 0..3600, placeholder 默认 60, 写回 ms 整数) —— 全平台展示(每通道出站路径均消费); setSendGovernance 空值 = 删除键, 两键皆空 = 删除整个 sendGovernance(与 unset 语义一致, 拨动才写)。

**偏离如实声明**:

- openclaw 无每通道出站发送冷却可配置项(出站靠 durable 队列 + 死信) → 本面为差异化面的配置化, 非等价移植;
- 边界取值独立设定: 阈值 1..100(openclaw active-memory 熔断超时计数 1..20 语义不同, 不照搬), 冷却 0..3_600_000ms(宽于 active-memory 5s..10min 区间 —— 出站冷却面向用户可见发送路径, 长冷却有真实运维价值; 0 = 不冷却, guard 构造器既有语义);
- openclaw telegram 三层解析(topic/group/account) → 本项目单账号通道 + 无每群配置面, v1 仅通道级(requireMention 每群覆盖同族已挂账);
- maxLedgerEntries 不配置化(台账全通道共享 FIFO, guard 级常量);
- 已臂冷却不追溯重算(策略变更只影响后续臂冷却, 诚实声明)。

## 四、测试

- tests/unit/channel-send-guard.test.ts +9 例: normalize 合法通过(边界值 1/100 与 0/3_600_000 含); 非法字段逐项丢弃(非整数/越界/非数字, 部分合法保留合法项); 非对象输入诚实 undefined; 每通道阈值覆盖只影响本通道(未配置通道保持缺省 3 次); 冷却时长覆盖 + 期满放行探测(half-open); clearChannelPolicy 回落缺省; setChannelPolicy 严格校验即抛; getEffectivePolicy 部分覆盖; reset 全量复位含策略。33 → 42。
- tests/unit/ChannelRouter.test.ts +4 例: 配置 failureThreshold=1 注册即应用(首次失败即臂冷却); 无配置 → 缺省 3 次/60s; 非法配置值丢弃回落缺省(诚实回落不抛); unregister 清除策略 → 重注册按当时配置重新应用。IMConfigStore 经 vi.hoisted + vi.mock 注入(无磁盘写, 无跨运行污染)。17 → 21。
- tests/unit/views/ImManagement.test.ts +4 例: 全平台对话框展示(feishu/telegram/rocket); setSendGovernance 秒写回 ms / 空值删键 / 双键皆空删整对象; handleSave 携带 sendGovernance 入 payload; 未拨动不携带。81 → 85。
- 回归: send-failure-ledger + dead-letter-auto-retry + channel-length-chunk-wiring + channel-reaction-wiring + im-inbound-receivers + bootstrap-lark-inbound + im-full-roundtrip 7 文件 78 passed 绿。

## 五、验证

- 门禁: vue-tsc 0 错, tsc(node) 0 错, eslint 7 个改动文件 0 错 0 警。
- 定向: channel-send-guard 42 + ChannelRouter 21 + ImManagement 85 = 148 passed 绿; 回归 7 文件 78 passed 绿。
- 全量: 6703 passed / 0 failed / 36 skipped(6739 例; 507 文件: 505 passed + 2 既有环境门控 skip, 514.95s; 较 inc-260 基线 6686/0/36 位移恰为 +17 例净增 —— channel-send-guard 9 + ChannelRouter 4 + ImManagement 4, 零回归; 文件数 507 不变, 无新测试文件; 本轮无瞬态失败)。

## 六、Backlog(如实挂账)

- sendGovernance 每群/每账户覆盖(openclaw telegram topic/group/account 三层解析等价; requireMention 每群覆盖同族挂账);
- dispatch 核算(send-context.ts AsyncLocalStorage + PlatformMessageNotDispatchedError, inc-242 残余, 取证已存 inc257) —— 更大面, 本迭代未含;
- 失败通知去重(failure-notice.ts); 线程参与持久化(openclaw persistent keyed store);
- isBotOwnedThread/requireMentionInBotThreads bot 线程策略 + 线程根作者判定 + 反双计守卫;
- 入站缺 thread_ts 的 conversations.history hydration; first/batched 单次模式(inc-258); Slack 域缺省 off 差异化(inc-258); 每群覆盖 accounts.*(inc-258);
- 其余平台活性原语取证(openclaw 无对应扩展, 需官方平台文档直取, 当前网络不可达); root_id 直发线程接线(inc-257); 跨目标继承禁止(inc-257); quote 文本(inc-255); Slack 父消息删除回落(inc-255); 钉钉 getsendresult(inc-241);
- openclaw-gateway-http-adversarial 测试隔离修复(inc-260 新已知 flake: 全量并发下 OpenClawServer 单例污染, 单文件重跑绿)。
