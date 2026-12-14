# 调研报告: 过滤配置会话持久化面 —— 三轴过滤态 ConfigStore 持久化 + 谓词精化(inc-364)

## 一 问题与动机

inc-359 过滤面(severity 复选框 + checkId 下拉)与 inc-363 category 过滤面落地后, 过滤状态是纯会话内状态 —— 重启应用即丢失, 用户每次都要重设。本地优先架构下用户偏好应跨越会话存活(ConfigStore 本就是为此而生)。本迭代补齐过滤面家族最后一块: 三轴状态(severity 三布尔 + checkId + category)持久化到 ConfigStore 五键 + 启动恢复。

关键联动发现: inc-353 配置变更失效面的 isAudioCliDiagnosticConfigKey 谓词按 nova.audio.cli. 前缀匹配 —— 过滤键若落在该前缀子路径, 每次过滤切换都会误触发启动诊断缓存失效 + 300ms 防抖复核。过滤是纯渲染端视图态, 诊断从不读取, 触发失效复核属语义误触。本迭代谓词精化排除过滤子路径(语义修正), 保持契约陈述为真。

## 二 取证

- 本地证据(行号为改动前基线):
  - ConfigStore(electron/core/ConfigStore.ts L281-326): get 点号嵌套路径遍历无键约束(过滤五键无需主进程键注册); set = parseConfigKey + sanitizeJsonValue + saveConfig 即时落盘 + emitChange(inc-353 监听基座);
  - 加载/保存判例(useAudioCliSettings.ts L94-146): loadAudioCliSettings 的 Promise.all + 逐键 typeof 防御 + catch 静默回退不阻塞设置页; saveAudioCliSettings 的 config.set 写回;
  - Settings.vue onMounted(L1666-1667): 显式拉取模式(void loadAudioCliSettings() + void loadAudioCliStartupDiagnostic()) —— 过滤恢复循同模式显式挂载;
  - inc-353 谓词(AudioCliStartupDiagnostic.ts L110-117): 前缀匹配 + '*' 整体替换命中; main.ts L371-388 onDidChange 失效 + 300ms 防抖复核。
- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw 代码搜索 savedFilters/persistedFilter: 0 命中 —— openclaw doctor 过滤是每次调用 CLI flag(--only/--skip), 无会话持久化; 本方持久化是相对 openclaw doctor UX 的差异化(如实声明);
  - microsoft/vscode src/vs/platform/storage/common/storage.ts(sha=02d86e1, 归档 .tmp-build-logs/vscode-storage-interface-inc364.ts 30826 bytes): IStorageService 是 UI 状态持久化中枢; L85-86 文档「ensure it is stored before the application shuts down」关机前落盘时机纪律;
  - VS Code / JetBrains / 浏览器 DevTools 过滤状态跨会话保持为行业共识(知识声明)。

## 三 行业交叉参照

- VS Code IStorageService: UI 状态持久化中枢 + 关机前落盘纪律 —— 本方逐键即时落盘(write-through)在关机安全性上严格更强(无 onWillSave 窗口期); 恢复逐键 typeof 防御循键类型读取纪律。
- openclaw doctor: 过滤是每次调用 CLI flag 无会话持久化 —— 本方会话持久化是 UX 差异化(本地优先偏好跨会话存活)。
- SonarQube 问题列表 / GitHub code scanning alerts: 过滤状态用户会话保持(产品知识声明)。
- 学术侧无直接对应: 视图状态持久化属工程惯例非学术议题(如实声明)。
## 四 设计与实现

1. 键位(五键): nova.audio.cli.filter.severityInfo / .severityWarning / .severityError(boolean)+ .checkId / .category(string, 空串 = 全部)。ConfigStore 点号嵌套原生支持, 独立布尔/字符串键免 JSON 解析防御(wavRequired 布尔先例), 家族前缀内聚。
2. 恢复: loadAudioCliFilterSettings 显式挂载(onMounted, 循 loadAudioCliSettings 拉取判例), Promise.all 五 gets + 逐键 typeof 防御(severity 非布尔回 true, 过滤键非字符串回空串), catch 保持默认不阻塞设置页。
3. 写回: 三 watchers(severity deep + checkId + category)+ cliFilterLoaded 写回门 + fail-open(持久化失败不影响会话内过滤状态)。
4. 写回时序消解: load 赋值会触发 watch(pre flush 微任务在 finally 之后执行), 裸守卫挡不住 load 自身的写回 —— 以「赋值 -> await nextTick() 等待 flush -> finally 开放写回门」序列消解, 避免每次挂载 5 次冗余落盘。
5. 谓词精化(inc-353 语义修正): isAudioCliDiagnosticConfigKey 排除 nova.audio.cli.filter. 子路径(新增 AUDIO_CLI_FILTER_KEY_PREFIX 常量); 过滤切换不再触发诊断失效与复核; 既有五键与 '*' 行为不变(reset/importAll 仍触发复核)。键过滤与 VS Code IConfigurationChangeEvent.affectsConfiguration 同构(谓词 doc 本就引用)。
6. 无新 IPC 通道(CONFIG_GET/CONFIG_SET 既有, 312 不变); BUILTIN_TOOLS 42 不变; 无新 i18n 键(无新用户可见文案)。

## 五 偏离与如实声明

- 谓词精化是行为变化: 过滤五键不再触发诊断复核 —— 这是语义修正(过滤是纯视图态, 诊断从不读取, 旧行为属误触), 非回归。
- 在飞变更语义: load 期间的用户变更被持久化状态覆盖(last-write-wins at load boundary, 毫秒级窗口)—— 如实声明。
- load 写回 nextTick 消解依赖 Vue pre-flush 微任务时序; 未来 Vue 版本若改变 watcher flush 时序需复核该序列(当前版本行为由单测锁定)。
- openclaw 无会话持久化(代码搜索 0 命中)—— 本方持久化是差异化设计, 非 openclaw 既有行为复刻。
- 学术侧无直接对应(视图状态持久化属工程惯例)—— 如实声明。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 8 新例覆盖恢复/防御/写回/门/fail-open 全分支。

## 六 测试

- 谓词扩展 5 断言: audio-cli-startup-diagnostic.test.ts 谓词测试扩展过滤子路径五键 false 断言(severity 三键 + checkId + category)。
- 新增单测 8 例: use-audio-cli-settings.test.ts 新 describe [inc-364](加载恢复 / 无持久化值默认 / 损坏值逐键回退 / severity 切换写三布尔键 / checkId 与 category 各自写回 / load 前不写回 / load 赋值本身不触发写回 / 持久化失败 fail-open)。
- 定向 6 文件 153 例全绿(use-audio-cli-settings + audio-cli-startup-diagnostic + i18n + i18n-key-audit + audio-cli-detection + audio-cli-settings)。
- vue-tsc --noEmit 通过; eslint 改动 5 文件通过。
- 全量 Vitest 7998 passed, 0 failed, 36 skipped, 565 文件, 时长 602.58s。

## 七 Backlog 增量

- warning 级检查面(旧配置格式/废弃键检查, category 独立维度信息增益的真正兑现点); finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 过滤面历史应用评估; 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面。
- 安全模式请求取消面; RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文化迁移); 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面。