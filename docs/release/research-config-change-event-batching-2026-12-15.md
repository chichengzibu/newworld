# 调研报告: 变更基座批次化面 —— 配置变更事件批次化升级(inc-376)

## 一 问题与动机

inc-353 交付的 ConfigStore 变更基座(VS Code onDidChangeConfiguration 等价)为单键记录: ConfigChangeRecord { key }, set/delete 发精确键, reset/importAll 发 '*' 伪键表整体替换。无来源维度, 无键集合过滤能力 —— 对比 VS Code IConfigurationChangeEvent(affectedKeys 集合 + source + affectsConfiguration 方法)与 Spring Cloud EnvironmentChangeEvent(新旧差异键集合)缺批次化维度: 监听器只能逐键过滤, 整体替换事件粒度过粗('*' 命中一切, 无法按节过滤), 空变更也会触发失效。本面升级事件形状为完全等价: affectedKeys 集合 + source 维度 + affectsConfiguration 节过滤; reset/importAll 改发新旧差异叶键集合(空差异不发事件), '*' 伪键退役。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-15, 令牌认证):
  - microsoft/vscode src/vs/platform/configuration/common/configuration.ts(sha=935a8caa, 归档 .tmp-build-logs/vscode-configuration-latest-inc376.ts): L74-81 IConfigurationChangeEvent { source: ConfigurationTarget; affectedKeys: ReadonlySet<string>; change: IConfigurationChange; affectsConfiguration(configuration, overrides?) } —— 事件带键集合 + 来源维度 + 节过滤方法。
  - microsoft/vscode src/vs/platform/configuration/common/configurationModels.ts(归档 .tmp-build-logs/vscode-configuration-models-inc376.ts): L1332-1397 ConfigurationChangeEvent 实现 —— affectsConfiguration 以 marker 拼接串做段感知匹配: 命中当且仅当 精确键 或 其后继字符为段点, 即 精确匹配 或 section + '.' 前缀, 不做裸 startsWith 过度匹配(nova.audio.cliX 不命中 nova.audio.cli.command)。
  - spring-cloud/spring-cloud-commons EnvironmentChangeEvent.java(sha=f55ccb1a, 归档 .tmp-build-logs/spring-environment-change-event-inc376.java): 「Key set that represents the difference between old and new versions of the Environment」—— 键集合语义为新旧差异集, 整体替换场景的批次化先例。
- 本地证据(行号为改动前基线):
  - electron/core/ConfigStore.ts: ConfigChangeRecord { key }(L26-30); emitChange(key) 单键事件(L328-338); set/delete 发精确键, reset/importAll 发 '*'(L313/355/386/406); 默认配置无 nova 分支(文件内 nova 零匹配)。
  - electron/main.ts L371-372: 唯一消费者, isAudioCliDiagnosticConfigKey(change.key) 谓词过滤(含 inc-364/366 视图态排除: filter.* 子路径与 acknowledgedCheckIds 不触发失效)。
  - tests/unit/config-store-change.test.ts: 既有 5 例(inc-353 基线); tests/unit/audio-cli-startup-diagnostic.test.ts: 谓词契约测试(整体替换判定为 true 等)。

## 三 行业交叉参照

- VS Code IConfigurationChangeEvent: 事件形状完全等价目标(affectedKeys + source + affectsConfiguration); 实现侧段感知语义照取(精确匹配 或 section + '.' 前缀)。
- Spring Cloud EnvironmentChangeEvent: 新旧差异键集合语义 —— reset/importAll 改发差异集的设计依据; 空差异不发事件口径同构。
- 差异声明: VS Code 的 source 为 ConfigurationTarget(多配置目标: 用户/全局/工作区); 本仓单配置文件, 简化为变更路径枚举; overrides? 参数(值级前后对比)未实现。
- 学术侧无直接对应(配置变更事件批次化属配置管理工程实践) —— 如实声明。

## 四 设计与实现

1. 事件升级(ConfigStore.ts): ConfigChangeRecord { affectedKeys: ReadonlySet<string>; source: ConfigChangeSource; affectsConfiguration(section): boolean } + 新导出 ConfigChangeSource = 'set'|'delete'|'reset'|'importAll'。
2. 差异收集: collectChangedLeafKeys 递归收集(纯对象递归, 数组视为叶子值整体比较, 键序无关深比较 deepEqualJsonValue); 新增/移除分支经 collectAllLeafKeys 整体枚举(保证叶键粒度); emitChange 空差异直接跳过。
3. 节过滤: recordAffectsSection —— 精确键 或 section + '.' 段前缀(VS Code ConfigurationChangeEvent.affectsConfiguration 同语义), 不做裸 startsWith 过度匹配。
4. 变更路径: set/delete 发精确键集合(循 inc-353 无条件触发语义, 保守失效); reset/importAll 先捕获旧配置再收集差异, 发受影响叶键集合; '*' 伪键退役。
5. 消费端: main.ts 诊断接线改 Array.from(change.affectedKeys).some(isAudioCliDiagnosticConfigKey) —— inc-364/366 视图态排除语义原样保留; 谓词文件 AudioCliStartupDiagnostic.ts 零改动。
6. 零新 IPC 通道(315 不变); 零 store/preload/类型改动; 事件形状仅主进程内部。

## 五 偏离与如实声明

- 差异收集实现教训(本轮): 一侧分支整体缺位时不可直接加顶层路径 —— 须枚举分支下叶键(collectAllLeafKeys), 否则 reset/importAll 事件粒度粗('nova' 而非 'nova.audio.cli.command')。首轮单测捕获并修复(如实记录)。
- set/delete 循 inc-353 无条件触发(同值写入亦发事件); VS Code 仅在值实际变更时发 —— 保守方向差异(不漏失效), 本轮未对齐 VS Code 抑制语义(会改 inc-353 测试契约)。
- '*' 伪键退役但消费端 isAudioCliDiagnosticConfigKey 整体替换判定分支保留(既有测试即契约, 不删)。
- VS Code overrides? 值级前后对比未实现; source 为变更路径枚举而非 ConfigurationTarget(单配置文件语境)。
- collectChangedLeafKeys 数组视为叶子值整体比较(不做元素级差异) —— 配置数组为整体替换语义, 元素级差异无消费端收益, 如实简化。
- 组件无单测先例(本仓纪律); config-store-change.test.ts 为本面测试载体。
- 学术侧无直接对应 —— 如实声明。

## 六 测试

- tests/unit/config-store-change.test.ts 全量重写: 5 例 → 8 例(set 精确键集合+source / delete 实际删除发事件 / reset+importAll 差异键集合+source / 空差异不发事件 / affectsConfiguration 段感知语义(含非段前缀不命中金丝雀) / 退订 / 多监听器异常隔离 / importAll 差异仅含实际变更叶路径)。
- audio-cli-startup-diagnostic.test.ts 零改动 23 例回归全绿(谓词契约不变)。
- 定向 2 文件 31 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 3 文件通过。
- 全量 Vitest 8100 passed, 0 failed, 36 skipped, 571 文件, 时长 591.00s。

## 七 Backlog 增量

- 变更基座批次化面兑现(本面; inc-352/353 变更基座首个升级项)。本轮不做(backlog 如实挂账): config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。