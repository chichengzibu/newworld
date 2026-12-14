# inc-398 调研报告: 字幕产物消费接线 —— 入站媒体 sidecar 落盘 + 模型可见告知行

日期: 2026-12-15。迭代: inc-398。范围: 本地 CLI 转写产出的结构化字幕(SRT/VTT)从"模型瞬态文本"升级为"本地持久产物": 与源入站媒体同目录同基名落盘(sidecar), 并在模型上下文注入 [入站字幕产物] 告知行。inc-397 Backlog 第 1 项(字幕产物消费/UX 面)闭环。

## 一、问题与动机

inc-397 打通了 CLI 分块字幕的偏移拼接与 AudioCliResult.subtitles 面, 但字幕文档本身仍是"过路内容": 只作为转写文本的一部分进入模型上下文, 用户配置 -osrt 付出的磁盘写入成本没有被消费, 也无法用播放器/字幕工具打开。三个真实缺口:

1. **产物即弃**: 用户 CLI 配了 -osrt, CLI 已把 SRT 写到暂存目录, 读取侧拼接后即丢弃 —— 用户拿不到任何可打开的文件。
2. **模型无告知面**: 转写文本注入后模型不知道"本地存在字幕文件"这一事实, 无法向用户转述路径。
3. **视频面定位缺口**: 视频音轨转写产物若落盘, 应落在原视频旁(用户心智模型), 而非临时音轨文件旁(临时文件即删, 产物成孤儿)。

目标: sidecar 落盘内核(纯函数) + sourcePath 携带面(audio/video 双通道) + 模型告知行 + 诚实降级纪律。

## 二、取证(2026-12-15, .tmp-build-logs/inc398-evidence-subtitle-artifacts.json 归档)

- 代码检索 "srt sidecar" 643072 命中: 与源媒体同目录同基名的 .srt/.vtt 配对为业界成熟惯例(代表: FastPlay, pixcull 等媒体库)。
- 代码检索 "whisper transcript save next to video" language:python 104 命中(代表: instagram-reels-transcriber / Chat-with-Video / MuseCraft): 转写产物持久化到视频旁供后续消费, 与本方 sidecar 落盘同构。
- 仓库检索 openclaw 系 subtitle / srt 关键词 0 命中: 竞品转写面均为纯文本注入模型, 无产物落盘面 —— 本面为差异化超越面。
- 首次两项代码检索调用返回错误(total=-1), 换关键词重查成功; 失败记录如实保留于证据档案。

## 三、行业交叉参照

openclaw / workbuddy / Hermes / deepseek harness / codex 转写面: 均为"音频 → 文本 → 模型上下文"单程, 无字幕文件产物面(取证 0 命中)。whisper.cpp / faster-whisper-server: 有 -osrt 输出能力但产物管理交给用户, 无"与源媒体配对落盘 + 告知"产品化闭环。学术侧(WhisperX 对齐方向)已在 inc-387/394/395 锚定, 本迭代为产品层消费面, 与学术方向互补。结论: sidecar 配对是成熟惯例(取证充分), "产物落盘 + 模型告知行"的组合属本方补位。

## 四、设计与实现

新模块 electron/channel/InboundSubtitleArtifacts.ts(纯函数面, 单测全覆盖):

- subtitleArtifactExtension: WEBVTT 前缀(大小写不敏感) → vtt, 否则 srt(诚实: 不猜测内容, 只看头)。
- resolveSubtitleArtifactPath: 根守卫(源必须在 resolved root + sep 内) + sidecar 命名(同目录同基名 + 扩展名); 空 root / 根外源 / 无基名 → null(不落盘)。
- saveSubtitleArtifact: 永不抛; 空字幕 → error; 目标已存在 → skip 不覆盖(幂等, 防重复转写覆盖用户手改); stat 未命中(ENOENT)以 .catch(() => null) 放行至 writeFile(**测试发现并修复的真实缺陷**: 初版把 stat 异常当失败路径, 首跑产物永远写不进去)。
- formatInboundSubtitleArtifactNotice: 同 label 去重(×N), 行数帽 3, 溢出折叠"还有 N 条字幕产物提示未展示", 路径 200 字符截断, label 兜底"未知资源", 标记 [入站字幕产物]。

携带面(零回归纪律):

- InboundAudioOffload: InboundAudioReadOk.data 与 InboundAudioOffloadCandidate 各增可选 sourcePath; 生产 reader 必附根守卫后绝对路径; splitInboundAudio 条件扩展(...) 落键 —— 测试替身无 sourcePath 时候选形状零回归(单测钉死)。
- InboundVideoOffload: 视频音轨候选 sourcePath = 原视频文件路径(非临时音轨) —— 产物落用户心智位置。

模型接线(LlmReplyGenerator.ts):

- SYSTEM_PROMPT 增 [入站字幕产物] 行语义: 如实转述字幕文件路径供用户打开, 不得编造字幕内容。
- CLI 转写成功且 subtitles 非空且候选带 sourcePath → saveSubtitleArtifact → 成功则收集告知条目; 落盘失败静默跳过(产物面是增强面, 不得拖垮转写主链路)。
- 告知行经 formatInboundSubtitleArtifactNotice 文本化后追加至上下文 textParts 末位(与既有失败告知行同构)。

## 五、偏离如实声明

1. **无新增设置开关**: 产物面由用户自配 CLI 模板(-osrt/-ovtt)天然门控 —— 未配置则无字幕产出、无落盘、无告知行, 全链路零回归; 增设独立开关属重复门控, 挂账 settings 页 UX 时再议。
2. **落盘失败静默跳过**: 不注入失败告知行(与转写失败面不同级 —— 转写失败是主链路事实, 产物落盘失败是增强面故障), 仅 console 级不可观测; 若后续用户反馈需要可见性, 挂账失败事实行扩展。
3. **视频 sidecar 落原视频旁**: 与"产物落临时文件旁"的直觉实现偏离, 依用户心智模型决策(临时音轨即删)。
4. **stat ENOENT 缺陷由测试暴露并修复**: 属实现期内自纠, 非用户面缺陷, 如实记录。
5. **测试侧修正**: inbound-audio-offload 新测试初版以相对路径 'a.opus' 调 reader, 与既有根守卫语义(filePath 相对 cwd 解析, 生产恒传绝对路径)不符, 修正为绝对路径口径 —— 实现语义未动(该语义为 inc-342 起共享契约)。

## 六、测试

- 新增 tests/unit/inbound-subtitle-artifacts.test.ts: 12 测试(扩展名判定 / 根守卫 / sidecar 命名 / 不覆盖 / 空字幕 / 告知行去重封顶截断兜底)。
- tests/unit/inbound-audio-offload.test.ts 增 3 测试(sourcePath 携带面: reader 绝对路径 / split 候选携带 / 替身零回归)。
- tests/unit/llm-reply-generator.test.ts 增 LG-21 组 4 测试(音频面 a.srt sidecar + 告知行 / 已存在产物诚实跳过不覆盖 / 视频面 a.vtt 落原视频旁 + 视频措辞 / 无字幕零回归)。
- 定向五文件联跑: 212 passed / 0 failed。typecheck(vue-tsc) 通过; eslint 改动 7 文件 0 错误。
- 全量套件: 8415 passed passed / 0 failed。

## 七、Backlog 增量

1. settings 页字幕产物 UX 面(产物目录可视/清理策略) —— inc-397 挂账项推进。
2. 固定分段名义偏移 → ffprobe 实测偏移(分块面精度升级)。
3. VTT cue id 跨段重编(当前 SRT 重编, VTT 无序号纪律如实)。
4. 电话语音 VAD 预设(需 ffmpeg bandpass 300-3400Hz)。
5. CLI 段间上下文条件化增强(前段尾文本喂后段 prompt)。
6. anthropic/zhipu 转写 provider(降级优先级)。
