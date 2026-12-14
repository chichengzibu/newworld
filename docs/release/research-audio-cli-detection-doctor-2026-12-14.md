# 调研报告: CLI 自动检测面 —— openclaw doctor/best-effort 融合等价(inc-346)

日期: 2026-12-14
迭代: inc-346
主题: 对标 openclaw 音频 CLI 自动检测与 doctor 诊断纪律(whisper-cli → whisper 检测序 / 跨平台 best-effort 二进制检测 / ~ 展开 / doctor 报告缺失命令与精确配置路径不发明命令), 融合为本地 CLI 转写面的检测诊断模块 + 转写执行路径 doctor 级错误增强。检测只报告, 不自动应用。

## 一 问题与动机

- inc-344/345 挂账兑现: CLI 回退面依赖用户显式配置 nova.audio.cli.command, 命令缺位时仅得到难懂的 ENOENT —— openclaw doctor 纪律正是报告缺失命令与精确配置路径并附检测候选, 让用户一眼可修。
- openclaw 交叉参照: whisper 族自动检测序(whisper-cli → whisper)、跨平台 best-effort 二进制检测(PATH ~ 展开或显式全路径)、doctor 报告缺失命令/args 与精确配置路径不发明命令 —— 均为直接对标物。
- IPC 纪律面(核实 vitest/registry): 新增命名通道需同步 registry + 三守卫 + d.ts + preload 多点; 仓库文化是配置类面走通用 config IPC 不轻增通道(inc-343/344/345 均零新通道)。故本面走"新检测/诊断模块 + 执行路径错误增强"纪律路径, 不新增 IPC 通道。

## 二 取证

- inc344-research-notes.md / inc324 doc(复用, openclaw 纪律活体): whisper 族自动检测序 whisper-cli(观测 Metal/CUDA 后优先)→ whisper(Python CLI); best-effort 跨 macOS/Linux/Windows 检测; 放 PATH(~ 展开)或显式全路径; doctor 报告缺失命令/args 与精确配置路径不发明命令; 不完整条目记录失败而不启动二进制; 全部失败 → 附件失败结果 + 警告日志。
- inc346-research-notes.md(本轮新增): 决策记录(无 IPC 纪律路径 / 检测只报告不自动应用 / 复用 CliSpawnImpl 缝)。
- 本方 AudioCliTranscription.ts(inc-344/345 融合内核): CliSpawnImpl/defaultSpawnCli spawn 缝; audioCliSettings 三键(command/args/wavRequired); 生成器 provider→CLI 级联。

## 三 行业交叉参照

- openclaw 检测序 whisper-cli → whisper ↔ 本方 AUDIO_CLI_CANDIDATES 候选序逐项等价(上游纪律直接采纳, 非自创)。
- openclaw best-effort 跨平台检测 ↔ 本方 cliLookupInvocation(win32 where / 其他 which)+ findCliOnPath(exit 0 + 首行路径)纪律等价。
- openclaw doctor 报告不发明命令 ↔ 本方 diagnoseAudioCli 只报告 issues/suggestions 永不改配置(detection never changes configuration automatically)。
- ~ 展开: openclaw 纪律(PATH ~ 展开或显式全路径)↔ 本方 expandTildePath 逐项等价。

## 四 设计与实现

1. 新 electron/llm/AudioCliDetection.ts:
   - AUDIO_CLI_DETECT_TIMEOUT_MS = 5s; AUDIO_CLI_CANDIDATES = ['whisper-cli', 'whisper'](openclaw 候选序)。
   - expandTildePath(command, homeDir): ~ / ~/… / ~\… → homedir + slice(1), 其余原样。
   - cliLookupInvocation(command): win32 → {bin: 'where', args: [command]}, 其余 which。
   - findCliOnPath(command, opts): exit 0 + 首个非空行 trim → 完整路径; 超时/spawnError/非零/空输出 → null; 永不抛。
   - detectAudioCliCandidates(opts): 逐候选 findCliOnPath, 单候选失败不影响其余(永不抛)。
   - diagnoseAudioCli(opts): 读配置 + 命令在位 + wavRequired 时 ffmpeg 在位 → issues 点名精确配置路径(nova.audio.cli.command / nova.audio.cli.wavRequired); suggestions 只报告检测候选不自动改配置(doctor 不发明命令纪律)。永不抛。
2. 转写执行路径增强(AudioCliTranscription.ts): command ~ 展开后 spawn(openclaw ~ 展开纪律); spawnError 含 ENOENT → findCliOnPath 复核 → 确实缺位 → doctor 级错误 'cli command not found: CMD (check nova.audio.cli.command: place it in PATH or configure a full path)' + 候选检测结果 '; detected: name@path'(openclaw doctor 报告价值); 复核在位(race)→ 保留原 spawnError 形态诚实。仅失败路径付查找成本。
3. 复用: CliSpawnImpl/defaultSpawnCli 缝复用 AudioCliTranscription(spawn 纪律不重复); 循环 import 以 type-only + 函数声明调用期解析安全。
4. 不做自动应用: whisper-cli 需显式模型路径(不可发明), whisper Python 首跑触发模型下载(重副作用)—— 检测只报告, 配置仍显式(与 hasAudioCliConfig 门控文化一致)。

## 五 偏离与如实声明

- 非 openclaw 直接移植: openclaw 检测面依赖其配置面/通道面; 本方走"无新增 IPC 通道"纪律路径(三守卫 registry 钉死), 检测/诊断模块为已测试的主进程面 + 执行路径错误增强。
- 检测 best-effort 依赖 PATH 语义, 与实际 spawn 可能不一致 → race: ENOENT 复核在位 → 保留原 spawnError 形态(诚实不伪造"缺位")。
- diagnoseAudioCli 生产暴露面(Settings 诊断按钮 / 启动检查)需 IPC 注册 → 与三守卫登记面一并挂账(如实声明, 本轮不做)。
- 检测只报告不自动应用: 偏离 openclaw 潜在自动配置 —— whisper-cli 需显式模型路径不可发明, whisper Python 首跑触发模型下载重副作用, 自动应用不诚实。
- 检测模块测试用正斜杠假路径(C:/tools/x.exe)避反斜杠转义雷区; 反斜杠形态用 String.fromCharCode(92) 构造。

## 六 测试

- tests/unit/audio-cli-detection.test.ts 新增 17 例: 常量钉死(5s + 候选序)/ expandTildePath 2(含反斜杠形态、缺省 homeDir)/ cliLookupInvocation(win32 where 分支)/ findCliOnPath 5(首行路径含多行 / 非零 / exit 0 空输出 / spawnError+超时 / 自定义超时透传)/ detectAudioCliCandidates 2(部分命中 / 全缺位)/ diagnoseAudioCli 6(未配置 / 命令在位无问题 / 缺位点名配置路径 / wavRequired+ffmpeg 缺位 / wavRequired+ffmpeg 在位 / ~ 命令收到展开路径)。
- tests/unit/audio-cli-transcription.test.ts +5 例(inc-346 ~ 展开与 doctor 级 ENOENT 面): ~ 展开 spawn 收到展开命令 / ENOENT 确实缺位 doctor 消息点名精确配置路径且不含 detected: + 暂存清理 / ENOENT 候选检出附检测候选报告 / ENOENT 复核在位 race 保留原 spawnError / 非 ENOENT 形态不变且不复核; 原 ENOENT 用例同步更新为 doctor 级消息语义。
- 定向 6 文件 118/118 通过(含 Settings.test.ts 17 例回归); 门禁: eslint 改动 4 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7863 passed, 0 failed, 36 skipped, 559 文件, 时长 603.52s。

## 七 Backlog 增量

- 本轮兑现: CLI 自动检测面(openclaw doctor/best-effort 等价)—— inc-344/345 挂账清理(检测诊断模块 + 执行路径 doctor 级错误增强)。
- 继续挂账: diagnoseAudioCli 生产暴露面(Settings 诊断按钮 / 启动检查, IPC 登记面连同三守卫); provider 转写面时长限制面(API 侧限制); language 提示配置化; echoTranscript 出站回显面; {{Language}}/{{Prompt}} 占位符面; onWarning 生产接线面(LogManager); 归一产物复用面; 转写质量反馈面; 格式探测面(ffprobe 流信息 → 自动归一决策); 理解缓存面; 理解自动路由面; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面。
- 本轮新增挂账: 无(检测模块为纯新增主进程模块, 生产暴露面已如实挂账)。