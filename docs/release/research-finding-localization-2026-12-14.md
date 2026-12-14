# 调研报告: 诊断结果面板中文化映射面 —— checkId 身份键 -> i18n 模板映射(inc-361)

## 一 问题与动机

AudioCliDetection.ts 产出的 finding.message / finding.fixHint 全部是英文硬编码串(如 "cli command not found: whisper-cli")。中文用户面对英文诊断无法直接行动 —— 诊断面板是「识别-定位-恢复」链路的入口, 文案不可读则链路断裂。inc-349 设计时已预留 checkId 作为比较身份键(注释写明「过滤与白名单面(openclaw checkId 纪律)」), inc-359 兑现了过滤面; 本迭代将 checkId 升级为渲染端 i18n 模板映射键: checkId 身份键 -> i18n 模板, 动态数据(command / token / path / candidates)以具名插值承载, 未知 checkId 原串降级回退(未来检查项前向兼容)。

backlog 出处: inc-360 报告五「原串键无显示名: 诊断结果面板中文化映射面 backlog 挂账; 原串是稳定身份键(inc-359 checkId 同口径), 不发明文案」—— 本面兑现, 原串从临时口径升级为降级回退口径。

对标结论: GNU gettext msgid/msgstr 纪律(消息以稳定身份键索引, 译文与代码分离); ICU MessageFormat simple argument 插值形态; Nielsen 启发式 #9 恢复链路文案可读性前提。

## 二 取证

- 本地证据(行号为改动前基线):
  - finding 文案全集(electron/llm/AudioCliDetection.ts L160-232): 4 checkId 5 变体 —— command-not-found(error, message/fixHint 均含动态 command 名) / ffmpeg-not-found(error, 均静态) / placeholder-unset(info, 双变体共用 checkId 以 path 区分 language/prompt) / candidates-detected(info, message = 'detected local CLIs: ' + 候选列表, 列表不在 finding 内);
  - 插值源确认(AudioCliDiagnosticView, useAudioCliSettings.ts L42): command: string | null 字段已在渲染端镜像 —— command-not-found 的动态数据有真实来源, 无需主进程改动;
  - formatHistoryFindings(useAudioCliSettings.ts L327): 差分行 message 串接, 原 doc 注释「checkId 是比较身份键不上 UI」本迭代后过时, 同步更新; Settings.vue L553-554 差分行调用点同步传 diagnostic;
  - 导出面(inc-358)保持原串: 证据面机器可读优先, 本地化是渲染端视图关注点 —— 声明;
  - i18n 测试 harness(tests/unit/i18n.test.ts): createI18n + toAst(baseCompile) 与生产 precompileI18nPlugin 路径一致 —— 新插值安全测试即真实编译路径的活体实验;
  - vue-i18n 11.4.25 + @intlify/message-compiler 11.4.25(package.json 确认安装版本)。
- 调研笔记: .tmp-build-logs/inc361-research-notes.md。

## 三 行业交叉参照

- GNU gettext msgid/msgstr: 消息以稳定身份键(msgid)索引, 译文目录与代码分离 —— checkId 即 msgid, i18n 键即 msgstr 索引; format string 纪律(占位符名跨语言稳定)与具名插值同构(知识引用)。
- ICU MessageFormat simple argument({name} 占位): 学术与行业标准插值形态, vue-i18n named 插值与其同构; unicode.org 不可达, 知识引用如实声明。
- kubectl / k8s apimachinery field.Error(inc-360 归档 .tmp-build-logs/k8s-field-errors.go): 身份 vs 呈现分离先例 —— checkId 是身份, message 是呈现, 本面只动呈现不动身份。
- openclaw health-contract 英文消息口径: 循本仓 inc-349 研究文档引用, 仓库侧未活体复核, 如实声明。
- Nielsen 启发式 #9(广为人知概念): 错误文案可读性是「从错误中恢复」的前提 —— 中文化映射是恢复链路的一环。
## 四 设计与实现

1. 映射函数(composable, formatHistorySource 后插入): formatFindingMessage / formatFindingFixHint —— switch checkId 五分支(command-not-found / ffmpeg-not-found / placeholder-unset / candidates-detected / default 原串); findingPlaceholderToken 私有辅助(path endsWith('language') 推导 {{Language}} / {{Prompt}}); CANDIDATES_MESSAGE_PREFIX 常量('detected local CLIs: ', 主进程生成契约)。
2. 具名插值承载动态数据: command(diagnostic.command) / token + path(placeholder 双变体) / candidates(前缀提取)。token 以插值值传递, locale 串内无裸双花括号(inc-344 纪律); 插值值原样插入不再解析(vue-i18n 11.4.25 实测)。
3. i18n 8 键 x 2 locale(cliFindingPath 键后): cliDiagMsgCommandNotFound / cliDiagHintCommandNotFound / cliDiagMsgFfmpegNotFound / cliDiagHintFfmpegNotFound / cliDiagMsgPlaceholderUnset / cliDiagHintPlaceholderUnset / cliDiagMsgCandidates / cliDiagHintCandidates; fixHint 文案一律声明「检测不会自动修改配置」(inc-347 只读检测纪律)。
4. 未知 checkId 原串降级回退: 未来检查项(新 checkId)在未翻译前呈现原串, 不破坏旧客户端口径 —— 前向兼容契约。
5. Settings.vue 三点接入: 活动面板环(cliActiveDiagnostic) + 历史展开环(row.diagnostic) + 差分行(formatHistoryFindings 加传 row.diagnostic)—— inc-357「展开面与活动面板同口径」纪律延续。
6. formatHistoryFindings 签名扩展(items, diagnostic?)向后兼容: 单参调用仍可用(原串回退路径覆盖)。
7. 导出面保持原串: 证据面机器可读优先; 本地化是渲染端视图关注点, 不污染导出信封。
8. 无 IPC / 无通道 / 无金丝雀变更(312 不变); BUILTIN_TOOLS 42 不变。

## 五 偏离与如实声明

- 无新增上游活体抓取: 本配置权威源为项目自身 harness(vue-i18n 11.4.25 + @intlify/message-compiler 11.4.25), 新 i18n 插值安全测试走 createI18n + toAst 真实编译路径, 等价于对生产 precompileI18nPlugin 路径的活体实验 —— 强于抓上游源码; GNU gettext / ICU MessageFormat / openclaw 为知识或文档引用, 均如实声明。
- candidates 前缀提取契约耦合: CANDIDATES_MESSAGE_PREFIX 是主进程生成契约('detected local CLIs: ' 前缀), 由 audio-cli-detection.test.ts 守护(该测试断言完整 message 形态); 前缀不匹配时原串回退, 契约漂移不致 UI 崩溃。
- 导出面原串声明: 导出信封(inc-358)entries 保持原始 finding 串 —— 机器可读优先; UI 与导出文案不同口径是有意为之(本地化是视图关注点)。
- 未知 checkId 原串回退: 新检查项上线但未翻译时呈现英文原串 —— 有意降级而非空白, 与 inc-359 checkId 过滤原串呈现同口径。
- token 以 path endsWith('language') 推导: 双变体共用 checkId, path 是判别依据; 若未来新增其他 path 变体, 默认 {{Prompt}} —— 推导规则如实声明。
- 差分行同口径: formatHistoryFindings 加传 diagnostic, 三呈现点(活动面板/历史展开/差分行)文案一致。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 10 新例覆盖映射逻辑全分支。
## 六 测试

- 新增单测 11 例: use-audio-cli-settings.test.ts 新 describe [inc-361] 10 例(spy t 记录调用模式, 覆盖五 checkId 分支 + 无 diagnostic 回退 + 前缀不匹配回退 + 未知 checkId 回退 + formatHistoryFindings 本地化串接与向后兼容单参) + i18n.test.ts 插值安全 1 例({{Language}}/{{Prompt}} 作具名插值值原样传递实测 + zh/en locale 切换)。
- sampleWithTokens 扩展 5 键(cliDiagMsgCommandNotFound / cliDiagHintCommandNotFound / cliDiagMsgPlaceholderUnset / cliDiagHintPlaceholderUnset / cliDiagMsgCandidates): token 对称审计自动覆盖新键的 zh/en 插值 token 集合一致性。
- 定向 4 文件 99 例全绿(use-audio-cli-settings + i18n + i18n-key-audit + audio-cli-detection 前缀契约守护)。
- vue-tsc --noEmit 通过; eslint 改动 6 文件通过。
- 全量 Vitest 7980 passed, 0 failed, 36 skipped, 565 文件, 时长 608.20s。

## 七 Backlog 增量

- category 显示面(inc-357 预留字段兑现; 显示名映射循本面 checkId -> i18n 同构)。
- 过滤配置会话持久化面; 过滤面历史应用评估。
- finding CI 白名单面(openclaw CI allowlist 等价); docsUrl 字段面; warning 级检查面(旧配置格式/废弃键检查); severity 启动行为面(需产品决策); 启动诊断时间戳显示面。
- 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面。
- RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文化迁移)。