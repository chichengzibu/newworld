# 调研报告: args 空元素检查面 —— audio-cli/args-empty-element(inc-367)

## 一 问题与动机

parseAudioCliArgs(inc-365 有效性单一真源)只校验「JSON 非空字符串数组」—— 空串与纯空白元素是合法字符串, 通过校验后经 getAudioCliEntry -> buildTranscribeArgs -> spawn 原样传入 CLI(AudioCliTranscription.ts L104-120 仅做占位符展开与整对 omit, 无空元素过滤)。空 argv 元素在 OS 层面合法无意义, 但对解释位置参数/文件名的 CLI 行为不可预测(whisper 族容忍, 用户配置命令族未必)。doctor 的职责: 点名「配置了但可疑」的事实, 不自动移除(检测只报告不改配置纪律)。

checkId 身份键面已闭环: 新 checkId 自动进过滤下拉(inc-359)与确认管理面(inc-366 allowlist)—— 用户若接受空元素为既定, 可确认排除, 两面咬合零 UI 结构变更。

## 二 取证

- 本地证据(行号为改动前基线):
  - audioCliSettings.ts: parseAudioCliArgs 有效性判定(空串元素合法通过)+ getAudioCliArgsDiagnostic 原语({present, valid} 二值);
  - AudioCliDetection.ts: 5 产出点 + args-invalid-format 块(L196-206)+ candidates-detected 动态数据 message 先例(L262-264);
  - AudioCliTranscription.ts L104-120: buildTranscribeArgs 仅占位符展开与整对 omit, 无空元素过滤(透传语义实证);
  - audio-cli-settings.test.ts: 8 处 toEqual 精确断言(形状扩展须同步)+ detection 测试 mock 原语活体镜像(L48-58)。
- 外部证据(GitHub 代码搜索 + contents 接口, 2026-12-14, 令牌认证):
  - openclaw/openclaw "empty argument argv" 290 命中: 头部命中 apps/macos/Sources/OpenClaw/ProcessArguments.swift(sha=7942851, 归档 .tmp-build-logs/openclaw-process-arguments-inc367.swift 2430 bytes)为 KERN_PROCARGS2 内核 argv 解析, 非参数构造校验 —— openclaw 无空 argv 元素直接检查, 如实声明;
  - openclaw doctor 纪律(inc-365 归档 doctor-model-reference-check.ts sha=44ef0d5): 「配置了但可疑 = warning」定级直接支持本面;
  - whisper.cpp "argv empty string" 0 命中: 本地 whisper 族 CLI 无空参数特殊处理(透传语义), 支持 warning + recommended 定级。

## 三 行业交叉参照

- openclaw doctor-model-reference-check: 「配置了但可疑 = warning」(未知 provider warning)—— 本面空元素 = 合法配置中的可疑垃圾, warning 定级同构; 严格于 error(转写功能存活)。
- Node child_process: 空串参数原样传递(OS 层面合法 argv)—— 透传是平台行为, doctor 点名是唯一点名面(知识声明)。
- 严格解析型 CLI: 空串可能被视为无意义位置参数或报错 —— 行为不可预测, hence 点名而非自动移除(检测只报告不改配置, 严格于自动补救面)。
- 学术侧无直接对应: argv hygiene 属工程实践(如实声明)。
## 四 设计与实现

1. 原语扩展: getAudioCliArgsDiagnostic 返回 {present, valid, emptyCount} —— emptyCount 仅 valid=true 有意义(无效格式优先计 0; 未配置计 0); parseAudioCliArgs 单一真源不动(行为不变, audio-cli-settings.test.ts 全分支守护)。
2. 空元素口径: a.trim() === ''(覆盖空串与纯空白 —— 与 present 口径 trim() !== '' 一致)。
3. 检测产出点: args-invalid-format 之后 —— present && valid && emptyCount > 0 -> audio-cli/args-empty-element(warning + recommended: 功能存活空元素属可疑垃圾建议清理; 不同于 args-invalid-format 的 fix-now —— 彼为配置被静默禁用即意图失效)。
4. count 渲染: candidates-detected 先例(身份键内动态数据入 message + 渲染端切片重渲): message 前缀 'nova.audio.cli.args contains ' + count + 后缀; 渲染端切片取 Number, 非有限数或非正回退原串(前向兼容回退纪律)。
5. i18n 两新键 zh/en 对称(cliDiagMsgArgsEmptyElement {count} 具名插值 / cliDiagHintArgsEmptyElement 静态)。
6. 零 UI 结构变更: checkId 自动进过滤下拉与确认管理面(inc-359/366 面 checkId 驱动); Settings.vue 无改动。
7. 无新 IPC 通道(312 不变); BUILTIN_TOOLS 42 不变; 无新配置键(谓词不动)。

## 五 偏离与如实声明

- openclaw 无空 argv 元素直接检查(290 命中属内核/fixture/perf 上下文)—— 本面为自身 doctor 点名纪律的延伸而非竞品机制融合, 竞品锚点仅定级语义(如实声明)。
- 不自动移除: buildTranscribeArgs 保持透传语义(检测只报告不改配置)—— 自动移除会改变 CLI 调用语义, 不入范围, 声明。
- count 入 message(切片解析先例): finding 契约无 count 字段 —— 增字段会影响历史/导出信封形状(inc-355/358 纪律), 切片先例是动态数据既定渲染路径(同 candidates-detected)。
- warning 而非 error: 转写功能存活(空元素不致静默禁用), 定级与 config-value-unused 同构。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 3 新例覆盖 count 具名/静态 hint/回退路径。
- 学术侧无直接对应(argv hygiene 属工程实践)—— 如实声明。

## 六 测试

- audio-cli-settings.test.ts: 既有 8 处 toEqual 断言补 emptyCount(形状扩展同步)+ 2 新分支(空串元素计数 / 纯空白元素计数)。
- audio-cli-detection.test.ts: mock 原语活体镜像同步扩展 emptyCount + 新 describe 3 例(空串元素点名 / 纯空白计数 / 健康镜像不误触)。
- use-audio-cli-settings.test.ts: 新 describe 3 例(message count 具名插值 / fixHint 静态键 / 消息不符形态与 count 非正回退)。
- i18n parity 与 i18n-key-audit 自动覆盖两新键对称性与存在性({count} 具名插值无裸双花括号)。
- 定向 6 文件 189 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 8 文件通过。
- 全量 Vitest 8034 passed, 0 failed, 36 skipped, 565 文件, 时长 602.23s。

## 七 Backlog 增量

- args 空元素检查面兑现(本面)。本轮不做(backlog 如实挂账): docsUrl 字段面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面; 过滤面历史应用评估; 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面; 安全模式请求取消面; RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文 化迁移); 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面。