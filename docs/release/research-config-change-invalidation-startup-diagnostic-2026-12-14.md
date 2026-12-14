# 调研报告: 启动诊断配置变更失效面 —— ConfigStore 变更监听基座 + 代际守卫(inc-353)
日期: 2026-12-14
迭代: inc-353
主题: ConfigStore 此前无任何配置变更通知机制; 启动音频 CLI 诊断结果进程级缓存自启动后不再更新, 配置变更后面板呈现陈旧结果(inc-351 来源标签如实声明但未修复)。本轮建变更监听基座(onDidChange, VS Code onDidChangeConfiguration 等价), 接线启动诊断缓存失效 + 代际守卫(旧代际在飞结果晚到自动作废) + 防抖复核, 渲染端保存后同步失效重拉。

## 一 问题与动机

- 启动诊断(inc-348/349/351)结果进程级缓存(AudioCliStartupDiagnostic.ts stored), 自应用启动后不再更新: 用户修改 nova.audio.cli.* 配置后, 设置页面板仍显示启动时的旧结果。
- inc-351 来源标签以「启动后的配置变更可能未反映」如实声明此陈旧性 —— 声明诚实但不等于修复; 用户修复配置后看到旧 finding 会误导排查方向。
- 基座缺口: ConfigStore 四条变更路径(set/delete/reset/importAll)均无监听/通知机制, 任何「配置变更后刷新派生态」的需求都无从接线。
- 接缝预留: inc-348 模块 resetStartupAudioCliDiagnostic() 注释明言「未来配置变更失效面」—— 本轮兑现。
- 竞态识别: 设置页保存一次经 IPC 触发五次 config.set(五键) —— 若每次变更都立即重跑诊断, 一次保存最多五次 spawn 链; 且旧代际在飞结果晚到可能回写陈旧缓存。需防抖合并 + 代际守卫。

## 二 取证

- VS Code 配置变更事件基座(本轮 GitHub 活体核实, 归档 .tmp-build-logs/vscode-configuration.ts, microsoft/vscode main 分支 src/vs/platform/configuration/common/configuration.ts):
  - L170-173: IConfigurationService 声明 readonly onDidChangeConfiguration: Event<IConfigurationChangeEvent> —— 事件式配置变更基座, 与本轮 onDidChange(listener) 同构。
  - L74-81: IConfigurationChangeEvent 含 source(ConfigurationTarget 变更来源)/ affectedKeys: ReadonlySet<string> / change: IConfigurationChange { keys: string[] } / affectsConfiguration(configuration, overrides?): boolean —— 键集合 + 按配置节过滤。
  - 同构映射: 本方 ConfigChangeRecord { key } 单键记录 ↔ affectedKeys 键集合; audio CLI 监听器谓词 isAudioCliDiagnosticConfigKey ↔ affectsConfiguration('nova.audio.cli.*') 过滤。
- openclaw doctor repair-then-re-detect(归档 openclaw-doctor-health-contract.md, inc-348/349): 新鲜度靠重跑提供, 不靠缓存猜测 —— 本轮防抖复核即此纪律的配置变更触发版。
- k8s observedGeneration / systemd unit 状态(前轮报告取证): 缓存态诚实纪律 —— 回写/呈现前先校验世代; 本轮代际守卫同构(旧代际在飞结果晚到自动作废不回写)。
## 三 行业交叉参照

- VS Code onDidChangeConfiguration ↔ 本方 ConfigStore.onDidChange: 事件式基座 + 监听器订阅/退订; 差异: VS Code 事件携带键批次(affectedKeys 集合)与变更来源(source), 本方为单键记录 + '*' 整体替换哨兵(无多 target 场景, 批次维度挂账)。
- VS Code affectsConfiguration(配置节过滤) ↔ 本方 isAudioCliDiagnosticConfigKey 谓词: 监听器自行过滤关心的键前缀, 基座不做领域假设(基座通用, 领域过滤在消费方)。
- openclaw repair-then-re-detect ↔ 本方防抖复核: 配置变更后自动重跑诊断刷新缓存, 新鲜度靠重跑提供; 窗口内多次变更(五键保存)共享一次复核。
- k8s observedGeneration ↔ 本方 generation 代际守卫: 回写前校验世代, 旧代际在飞结果晚到自动作废并以最新世代重试(抖动停止时收敛)。
- pull-or-run 既有语义 ↔ 失效后拉取: 缓存失效后下次拉取自动补跑(在飞共享), 渲染端保存后重拉与主进程防抖复核自然合并, 不产生多余 spawn 链。

## 四 设计与实现

1. ConfigStore 变更基座(electron/core/ConfigStore.ts): ConfigChangeRecord { key } 导出接口('*' 表整体替换); changeListeners Set + onDidChange(listener) 返回退订函数; emitChange 遍历监听器副本, 单监听器异常 catch + warn 日志不阻塞其他监听器与写入本身; 四条变更路径接线 —— set/delete(实际删除时)发精确键, reset/importAll 发 '*'(均在 saveConfig 后触发)。
2. 代际守卫(electron/llm/AudioCliStartupDiagnostic.ts): generation 计数; reset 递增(测试隔离与生产失效接线复用同一入口); run 捕获启动世代, 成功回调时世代已变 → 结果不入缓存, 以最新世代重试; inflight 清空以引用相等判定(旧代际完成不误清新一代在飞)。
3. 键谓词(同模块): AUDIO_CLI_CONFIG_KEY_PREFIX = 'nova.audio.cli.'; isAudioCliDiagnosticConfigKey(key)(前缀命中或 '*' 命中)。
4. 主进程接线(electron/main.ts, 启动诊断块后): onDidChange → 谓词未命中直接返回; 命中 → 立即失效(reset, 下次 pull-or-run 即反映最新配置)+ 防抖复核(300ms 窗口内多次变更共享一次复核; 复核经 pull-or-run 在飞共享, 与渲染端重拉自然合并); 复核日志与启动日志同构(issues 走 warn, 健康走 info, 失败 non-fatal)。
5. 渲染端(src/composables/useAudioCliSettings.ts): saveAudioCliSettings 成功后本地启动结果置 null + 重拉(pull-or-run 与防抖复核共享在飞结果), 面板单一结果面不再呈现陈旧启动结果; 失败不动缓存(配置未保存, 结果仍有效)。
6. 无新 IPC 通道(复用 config.set + nova:audio:cli:startup); 守卫计数 310 不变; 无新 i18n 键; Settings.vue 不动; d.ts 不动。
7. 测试: config-store-change.test.ts 新文件 5 例(set 精确键 / delete 实际删除发而键不存在不发 / reset+importAll 发 '*' / 退订 / 多监听器全收且单监听器异常不阻塞); audio-cli-startup-diagnostic.test.ts 3 新例(谓词 / 运行期间 reset 旧代际作废重试 / 旧代际完成不误清新一代在飞); use-audio-cli-settings.test.ts 2 新例(保存成功清空重拉回填 / 保存失败不动)。
## 五 偏离与如实声明

- 基座为单键记录而非 VS Code 式键批次(affectedKeys 集合)与来源(source): 本方场景(音频 CLI 前缀过滤 + 整体替换哨兵)单键足够; 批次与来源维度挂账候选。
- 防抖窗口 300ms 为经验值: 五键保存在毫秒级完成, 窗口远大于写入耗时; 窗口内拉取返回旧缓存属诚实边缘(来源标签声明 + 按需诊断永远新鲜), 挂账候选。
- 外部直改 config.json(应用外文件编辑)不触发失效: 无文件监视基座, VS Code settings.json 文件监视等价面挂账。
- 渲染端重拉在防抖窗口内到达时经 pull-or-run 立即起新跑(反映最终配置), 防抖复核随后共享该在飞结果 —— 两路径合并不冲突, 以测试锁住。
- 测试断言修正: 保存成功后瞬态清空态在微任务内即被重拉回填(mock 立即解析), 不可观测; 以「重拉调用次数 + 新结果回填」锁住行为, 清空注释如实声明。
- inc-353 describe 初版缺 beforeEach 模块状态隔离(前一 describe 末例残留 stored 被命中), 已补 —— 测试隔离纪律如实记录。

## 六 测试

- config-store-change.test.ts 新 5 例: set 发精确键 / delete 实际删除发事件而键不存在不发 / reset 与 importAll 发 '*' 整体替换 / 退订后停止接收 / 多监听器全收且单监听器异常不阻塞其他监听器与写入本身。
- audio-cli-startup-diagnostic.test.ts 新 3 例: 谓词(前缀与 '*' 命中, 其他键不命中)/ 运行期间 reset 旧代际结果作废自动以最新世代重试 / 旧代际完成不误清新一代在飞(晚到旧结果作废并共享新跑)。
- use-audio-cli-settings.test.ts 新 2 例: save 成功清空本地启动结果并重拉(新结果回填, 来源标签 true)/ save 失败启动结果保持不动。
- 定向: 4 文件 65 例全绿(含 audio-cli-settings 主进程配置模块回归)。门禁: eslint 改动 7 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7910 passed, 0 failed, 36 skipped, 561 文件, 时长 602.46s。

## 七 Backlog 增量

- 本轮兑现: 启动诊断配置变更失效面(ConfigStore 变更基座 + 代际守卫 + 防抖复核 + 渲染端失效重拉)—— inc-352 backlog 首项兑现, 同时交付基座供后续派生态刷新接线复用。
- 继续挂账: 启动诊断历史持久化面; finding 过滤面(checkId/severity, openclaw skip/only 等价); finding CI 白名单面; docsUrl 字段面(需文档站点); warning 级检查面(旧配置格式/废弃键); severity 启动行为面(需产品决策, 不自动阻断); 安全模式请求取消面; RecoveryBanner i18n 化面; provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面; 诊断结果面板中文化映射面; 诊断历史对比面; prompt 长度截断面; 模型在位检测面; 占位符模板极端形态 hazard 盘点面; 启动诊断时间戳显示面; 面板折叠/展开面。
- 本轮新增挂账: 变更基座批次化面(ConfigChangeRecord 升级为 affectedKeys 集合 + 来源维度, VS Code IConfigurationChangeEvent 完全等价); config.json 文件监视面(应用外编辑失效, VS Code settings.json watcher 等价); 防抖窗口内拉取语义面(窗口内 pull 返回旧缓存的显式陈旧标记或等待语义); 派生态刷新通用接线面(基座已就位, 其他缓存派生态如转写配置/视觉配置可复用 onDidChange 接线)。