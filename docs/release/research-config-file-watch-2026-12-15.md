# 调研报告: 配置文件监视面 —— config.json 外部编辑失效(inc-377)

## 一 问题与动机

仓内零 fs.watch(rg 全仓零命中, 已核验): config.json 被应用外编辑(用户编辑器直改/
其他进程写入)后, 内存配置陈旧, 无任何失效路径 —— 消费端(nova.audio.cli.* 启动诊断)
只在应用内 set/delete/reset/importAll 路径失效, 外部编辑永远不被感知。本面补文件监视
面: 监视 userData 目录 -> 过滤 config.json -> 300ms 防抖 -> 从盘重载(校验 + 合并 +
sanitize) -> 与旧内存差异 -> 发 fileWatch 事件(复用 inc-376 差异收集基座)。VS Code
settings.json watcher 等价(外部编辑失效面)。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-15, 令牌认证):
  - microsoft/vscode src/vs/platform/configuration/common/configurationModels.ts
    (归档 .tmp-build-logs/vscode-configuration-models-inc376.ts): L585-591 ——
    fileService.watch(extUri.dirname(userSettingsResource)) 目录监视 + 资源本体监视
    (symlink 场景 issue #118134) + onDidFilesChange 按资源包含过滤 + CREATE/COPY
    操作补偿; L599-601 loadConfiguration 解析失败回落空模型。目录监视直接先例。
  - chokidar README(sha=ddc1d00259453f20d95f514dd85ea83625a95dbb, 归档
    .tmp-build-logs/chokidar-readme-inc377.md, 13566 bytes): L16 编辑器原子写
    (atomic)与大文件分块写(awaitWriteFinish); L72-73 awaitWriteFinish
    stabilityThreshold 2000 / atomic 100(unlink + add 在 100ms 内合并为一次变更);
    L157 atomic 原生后端默认 true。防抖/合并语义强先例。
  - microsoft/vscode src/vs/workbench/services/configuration/browser/configurationService.ts
    (99891 bytes, 归档 .tmp-build-logs/vscode-workbench-config-service-inc377.ts):
    workbench 层仅注入 IFileService(L29/L134), 直接 watch 零命中 —— 监视由平台层
    ConfigurationModel(前条证据)+ 文件服务 IFileWatch 承担, workbench 消费
    onDidChangeConfiguration。监视侧代码级证据采平台层。
- 本地证据(行号为改动前基线):
  - 仓内零 fs.watch(rg 全仓零命中)。
  - electron/core/ConfigStore.ts: loadConfig 有 corrupt 隔离恢复路径但无运行时外部
    编辑路径; saveConfig 原子写(临时文件 + rename -> 目录模式监视必选); inc-376
    collectChangedLeafKeys/collectAllLeafKeys 差异基座直接复用。
  - electron/main.ts L371-388: onDidChange 诊断接线(失效 + 300ms 防抖复核)——
    fileWatch 事件自动复用此链。
  - tests/unit/config-store-change.test.ts: 8 例(inc-376 基线, 零改动)。

## 三 行业交叉参照

- VS Code ConfigurationModel: 目录监视 + 资源包含过滤 + 解析失败回落 —— 监视侧
  直接先例; 本面采目录模式 + filename 过滤同构。
- chokidar: atomic/awaitWriteFinish 合并语义 —— 300ms 防抖设计依据(窗口内突发
  写合并为一次重载)。
- 差异声明: VS Code 走 IFileService 抽象(跨平台后端 inotify/FSEvents/
  ReadDirectoryChangesW + 轮询兜底), 本面直接用 node fs.watch, 平台差异以目录模式
  + filename 过滤 + 防抖覆盖; awaitWriteFinish 尺寸稳定轮询未实现, 300ms 防抖为
  简化等价; 解析失败 VS Code 回落空模型, 本面 fail-safe 保旧内存(运行时更保守)。
- 学术侧无直接对应(配置文件监视属配置管理工程实践) —— 如实声明。

## 四 设计与实现

1. startFileWatch()/stopFileWatch()(ConfigStore.ts): watch(dirname(configPath),
   { persistent: false }, cb) 目录模式 + filename 过滤(config.json) —— 原子写在
   文件级监视下事件不可靠, 目录模式必选; persistent:false 防 vitest worker 与进程
   退出挂起; 幂等; watcher.on('error') 记日志不崩。显式启动而非构造自动: 避免影响
   既有测试与纯读取消费场景。
2. scheduleExternalReload: 300ms 防抖, 窗口内多次文件事件共享一次重载(chokidar
   atomic/awaitWriteFinish 合并语义等价)。
3. handleExternalConfigChange fail-safe: existsSync -> JSON.parse ->
   isPlainJsonObject -> schemaVersion(Number.isInteger 且 >=1; 高于当前版本拒载镜像
   loadConfig 只读保护) -> mergeWithDefaults 合并 -> sanitizeJsonValue 显式 sanitize
   -> schemaVersion/version 归一(循 loadConfig) -> collectChangedLeafKeys 差异 ->
   换内存 -> 非空差异才发 fileWatch 事件。任一环失败保内存 + warn 不碰盘(与
   loadConfig 的 corrupt 隔离恢复不同: 运行时外部编辑保守处理, 防一次坏写丢配置)。
4. 自写抑制 = 空差异纪律: 自存后内存已更新, 监视器处理重载差异天然为空 -> 无事件;
   无需 lastWrittenRaw/时间戳跟踪(比内容/时间戳跟踪更诚实, 无时钟依赖)。
5. ConfigChangeSource 增 fileWatch; destroy() 接 stopFileWatch(); main.ts onDidChange
   块后接 startFileWatch()(VS Code settings.json watcher 等价), 消费端自动复用
   失效 + 防抖复核链。
6. 零新 IPC 通道(315 不变); 零 preload/渲染端/类型改动。

## 五 偏离与如实声明

- 探针实证教训(本轮): mergeWithDefaults 会重引入 defaults 的 undefined 键
  (window.x/window.y)—— 既有差异路径(reset/importAll)均在 saveConfig sanitize 后
  计算差异故无噪声; 外部重载路径不经 saveConfig, 必须显式 sanitizeJsonValue, 否则
  每次外部重载产生伪差异键。首轮单测 affectedKeys 精确集合断言即为此而设(如实记录)。
- VS Code 解析失败回落空模型(替换内存); 本面 fail-safe 保旧内存(防一次坏写丢
  配置)—— 语义差异, 运行时更保守。
- 无 schemaVersion 的 legacy 文件在运行时监视路径拒载(仅启动路径带快照迁移)——
  保守差异。
- symlink 附加监视(issue #118134)未实现(单配置文件无 symlink 场景)。
- chokidar awaitWriteFinish 尺寸稳定轮询未实现; 300ms 防抖为简化等价。
- 自写抑制靠空差异纪律而非内容/时间戳跟踪 —— 更诚实, 无时钟依赖; 外部进程同内容
  回写天然无事件(测试覆盖)。
- 真实 fs.watch 集成为本文件唯一时序依赖用例(8s 轮询 deadline, 默认 15s 超时);
  若不稳须查因而非删例。
- 学术侧无直接对应 —— 如实声明。

## 六 测试

- 新增 tests/unit/config-store-file-watch.test.ts: 8 例(外部写重载精确差异事件 /
  自写空差异不发 / corrupt fail-safe 保内存不碰盘 / 更高版本 schemaVersion 保护 /
  缺失与零值 schemaVersion 拒载 / start/stop 幂等 / 真实 fs.watch 集成 / 外部同内容
  写不发事件)。
- config-store-change.test.ts 零改动 8 例回归全绿; audio-cli-startup-diagnostic.test.ts
  零改动 23 例回归全绿。
- 定向 3 文件 39 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 3 文件通过。
- 全量 Vitest 8108 passed, 0 failed, 36 skipped, 572 文件, 时长 591.96s。

## 七 Backlog 增量

- 配置文件监视面兑现(本面; 变更基座 inc-376 后首个失效面升级项)。本轮不做(backlog
  如实挂账): 防抖窗口内拉取语义面; 派生态刷新通用接线面; provider 转写面时长限制面;
  echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面;
  理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest
  转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键
  路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证;
  永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源;
  媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
