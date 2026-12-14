# 调研报告: 入站语音理解面 —— 本地 CLI 转写回退面(inc-344)

日期: 2026-12-14
迭代: inc-344
主题: 对标 openclaw 语音 CLI 回退纪律(provider 优先 → 本地 whisper 族 CLI 级联 + 暂存/清理纪律 + 字面参数插值), 融合为本地优先的 CLI 转写回退面: provider 未配置或转写失败时, 用户显式配置的 whisper 族本地 CLI 回退转写, 结果诚实级联。

## 一 问题与动机

- inc-343 挂账兑现: provider 转写面仅覆盖拥有 OpenAI 兼容 ASR 端点的用户; 本地 whisper 用户(无云端密钥)的语音理解仍是盲区 —— openclaw 的 provider 优先 → 本地 CLI 回退级联正是对这一缺位的补齐。
- openclaw 纪律(inc324-openclaw-media-understanding-doc.md 既有归档 + 本轮活体实取): CLI 条目为非空 command + 非空 args; 字面参数 + 模板插值; 暂存文件运行拥有、处理后移除; provider auth 先于本地 CLI; 自动检测序 whisper-cli → whisper Python(turbo)。
- 用户价值: 无任何云端 ASR 密钥的用户, 本地装有 whisper-cli 即可开启语音理解; 已配 provider 的用户获得 provider 故障时的弹性回退。本地优先平台的语音理解不应依赖云端。

## 二 取证

归档于 .tmp-build-logs/(本轮活体实取, 全部为上游 README 原文或搜索快照):

- inc344-whispercpp-readme.md(41KB, whisper.cpp 活体 README): whisper-cli -m 模型 -f 音频; 仅支持 16-bit WAV 输入 —— mp3/opus 需先经 ffmpeg -ar 16000 -ac 1 -c:a pcm_s16le 转换(预归一面的必要性由此实证, 挂账)。
- inc344-whispercpp-cli-readme.md: -otxt/--output-txt 输出转写文本; -of FNAME 输出文件为 FNAME.txt(基名不含扩展名); -np 无打印。
- inc344-openai-whisper-readme.md: OpenAI 官方 whisper Python CLI, 位置参数音频, --model turbo, --language/--task; 结果走 stdout。
- inc344-whisper-ctranslate2-readme.md: Softcatala/whisper-ctranslate2(1382 星)OpenAI 客户端兼容, --output_dir/--model_directory。
- inc344-ctranslate2-search.json: SYSTRAN/faster-whisper 27490 星为引擎库无官方 CLI —— CLI 回退面以 whisper.cpp / whisper Python / whisper-ctranslate2 三家为主。
- inc324-openclaw-media-understanding-doc.md(既有归档复用): CLI 条目纪律、暂存/清理纪律、provider 先于本地 CLI、自动检测序、echoTranscript 默认 false。
- probe344-i18n2.cjs / probe344-i18n3.cjs(运行时实证): vue-i18n @intlify 消息编译器把 locale 串内 {{name}} 当命名占位符(连续出现报 Not allowed nest placeholder); {'字面'} 转义语法解析通过且渲染出原始双花括号文本 —— locale 内占位符示例须走该转义。

## 三 行业交叉参照

- whisper-cli 输出契约: -of 基名 → 基名.txt 输出文件是 whisper.cpp 族事实标准; OpenAI whisper Python CLI 走 stdout。本方面向两家契约: 结果优先读 OutputBase.txt 文件, 回退 stdout trim —— 一套执行器兼容两族输出形态。
- 16-bit WAV 约束: whisper.cpp 系强制 WAV 输入(openclaw 以 ffmpeg 预归一对冲)。本方首轮如实文档声明 + 预归一挂账, 不静默转换 —— 静默转码会掩盖格式问题且引入 ffmpeg 依赖面。
- 字面插值 vs shell 拼接: openclaw CLI 条目为字面参数 + 模板插值; 本方面向 argv 数组做字面占位符替换(split/join 非正则), 全程无 shell —— 不继承 shell 注入面, 亦不受 shell 引号语义差异影响。
- 级联诚实: provider 失败 → CLI → 仍失败 → 诚实跳过事实行兜底, 与 inc-342 图片卸载、inc-343 provider 转写同构的诚实降级纪律族; 错误逐层点名(退出码 + stderr 详情 / 超时毫秒 / ENOENT), 不伪造转写内容。

## 四 设计与实现

- 新增 electron/llm/audioCliSettings.ts: 两键 nova.audio.cli.command + nova.audio.cli.args(JSON 字符串数组字符串)。getAudioCliEntry 对 command 空/args 非法 JSON/非数组/含非字符串元素/空数组一律返回 null —— 解析失败按未配置如实处理; setAudioCliEntry 非数组 args 归一存 [] 后读取为 null; hasAudioCliConfig 门控。ConfigStore.get/set 通用面, 不新增 IPC。
- 新增 electron/llm/AudioCliTranscription.ts: AUDIO_CLI_TIMEOUT_MS 60s; buildCliInvocation 纯函数三面占位符 {{AudioPath}} / {{OutputDir}} / {{OutputBase}} 字面替换(单参数多次出现全替换, 未知 token 原样保留); stagingExtension 取原扩展名小写无扩展名回落 .bin; defaultSpawnCli 执行器(spawn 无 shell、windowsHide、stdio ignore/pipe/pipe、超时 kill、settled 守卫、stdout 封顶 1MB); transcribeWithCli 主流程: 守卫(entry/bytes)→ mkdtemp 暂存 → 写暂存音频 → 占位符替换 → spawn → 结果分支(超时/ spawn 失败/非零退出/输出文件优先/stdout 回退/空结果)→ 尽力清理(移除失败经 onWarning 点名)—— 永不抛异常。
- 生成器接线(electron/channel/LlmReplyGenerator.ts): 门控 hasAudioConfig() || audioCli; transcribe 回调内 provider 先行(res.ok 直返; 失败且未配 CLI 保持原错误形态), 配置了 CLI 则级联 transcribeWithCli, 双失败诚实抛出由卸载面跳过。
- 设置面: 新增 src/composables/useAudioCliSettings.ts(镜像 useAudioSettings, 保存前校验非空 args 须为 JSON 字符串数组); Settings.vue 增 CLI 配置簇(command 输入 + args 模板输入 + 保存按钮, 复用 vision-config CSS 簇); zh/en locale 各 9 键。
- 复用纪律: AudioTranscription.ts 的 sanitizeTranscriptionFileName 与 isUint8ArrayBytes(realm 无关字节守卫, 本轮补导出)直接复用, 不重复实现。

## 五 偏离与如实声明

- 无自动检测: openclaw doctor/best-effort(whisper-cli → whisper Python 自动探测)未实现, 本方仅显式配置 —— 自动检测面挂账。doctor 不发明命令纪律族保留至该面。
- 无 whisper.cpp 16-bit WAV 预归一: whisper-cli 仅 WAV(本轮实证), 本方不静默调用 ffmpeg; opus/mp3 输入配 whisper-cli 将非零退出并如实点名 —— 预归一挂账(与 wav 转码兼容面合并)。
- 未知占位符 token 原样保留: 偏离 openclaw 未设占位符置空 quirks, 如实声明(置空会静默改变用户命令语义, 保留更可调试)。
- {{Language}} / {{Prompt}} 占位符未做: language 提示配置化已在挂账清单, 占位符随该面一并兑现。
- onWarning 生产未接线: 缝已留(暂存清理失败警告), 主进程纯模块不挂 LogManager, 生产接线面挂账。
- 超时无 tree-kill: 单进程 kill; whisper 族 CLI 通常无子进程树, 如后续出现包装脚本场景再挂账。
- AudioCliResult 独立于 LlmResponse: provider 联合类型不适配 CLI 面, 诚实分离而非强行适配。
- Settings.vue 模板无直接单测: composable 7 例覆盖逻辑面, 模板接线由 vue-tsc + 人工验收覆盖。
- locale 字面占位符示例: 首版 cliDesc / cliArgsPlaceholder 直接写 {{AudioPath}} 等, 被 vue-i18n 编译为命名占位符致 Settings.vue 挂载编译失败(Settings.test.ts 17 例红); 改 {'...'} 字面转义语法修复, 渲染核对为原样双花括号文本(probe344-i18n2/3 实证), 重跑全量 0 failed。

## 六 测试

- 新增 tests/unit/audio-cli-transcription.test.ts 14 例: 常量 1 / buildCliInvocation 3(三面占位符含单参数多次 / 未知 token 保留 / 无占位符直传) / stagingExtension 1 / transcribeWithCli 9(输出文件优先 + 暂存清理 + 无警告 / 暂存字节与扩展名保留 / stdout 回退 trim / 非零退出点名码 + stderr 详情 / spawn 失败 ENOENT / 超时点名毫秒 / 空结果 / 空字节守卫 spawn 不调 / entry 无效守卫)。
- 新增 tests/unit/audio-cli-settings.test.ts 11 例: 未配置 / command 空 / 合法(command trim) / 非法 JSON / 非数组 / 非字符串元素 / 空数组 / ConfigStore 抛错防御 / set 往返 / 非数组 args 归一 / set 抛错。
- 新增 tests/unit/use-audio-cli-settings.test.ts 7 例(composable 镜像): 初始 1 / 加载 3(成功/非字符串/异常) / 保存 4(成功含 trim 与提示 / 非法 JSON 拒绝不保存 / 非数组拒绝 / 异常携带错误信息)。
- llm-reply-generator.test.ts +4 例(LG-9): provider 未配置 + CLI 已配置 → CLI 转写并入理解行(command/fileName 透传核对) / provider 已配置但失败 + CLI → 级联成功 / 双失败 → 诚实跳过主回复不受影响 / 双未配置 → 不转写。
- 定向 8 文件 113/113 通过(含 Settings.test.ts 17 例回归 —— locale 字面转义修复后); 门禁: eslint 改动 12 文件 0 错 0 警; vue-tsc 0 错; tsc(node) 0 错; 全量 Vitest 7821 passed, 0 failed, 36 skipped, 558 文件, 时长 591.78s。

## 七 Backlog 增量

- 本轮兑现: 本地 whisper CLI 转写回退面 —— inc-343 挂账清理。
- 继续挂账: wav 转码兼容面(ffmpeg 预归一, whisper.cpp 16-bit WAV 已实证)+ 时长上限; language 提示配置化; echoTranscript 出站回显面; CLI 自动检测面(openclaw doctor/best-effort 等价); {{Language}}/{{Prompt}} 占位符面; onWarning 生产接线面(LogManager); 理解缓存面; 理解自动路由面; 视频抽帧(理解面); 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面; voiceIntentDegradedToFile 结果面显性化; 封面上传独立 race 超时; mediaBuffer 内存面; 下载进度 onProgress 接入; 重定向策略显式声明; 历史面理解行覆盖; collectInboundReplyImages 生产断流清理评估; 卸载封顶超时配置化; 多图描述批量面; .silk/.amr 格式支持; audioSettings 主进程侧直测面; LlmClient.transcribeAudio 总线事件面评估; 多段语音消息合并转写面; 转写时长/字数用户可配置面。
- 本轮新增挂账: 无(本轮挂账均已并入上列清单)。