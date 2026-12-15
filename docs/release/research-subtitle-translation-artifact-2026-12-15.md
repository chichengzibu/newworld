# inc-400 调研报告: 字幕翻译产物面 —— 时间码零接触的 LLM 逐行翻译与译文 sidecar

日期: 2026-12-15。迭代: inc-400。范围: 入站语音/视频字幕产物的翻译消费面(配置门控 LLM 逐行翻译 → 译文 sidecar 落盘 → 模型告知行), 打通 inc-397/398/399 字幕链路的最后一环(产出 → 持久化 → 精度 → 翻译消费)。

## 一、问题与动机

inc-398 让字幕 sidecar 真实落盘, inc-399 让时间轴精确, 但产物仍是"单一语言"的: 用户收到英文语音的字幕文件后, 最高频的后续诉求就是翻译(字幕翻译为海量生态, 见二取证)。三个真实缺口:

1. **产物消费断头**: 用户拿到 .srt/.vtt 后需自行寻找翻译工具 —— 产品内闭环缺失。
2. **LLM 直译整份文档的时间码风险**: 让模型翻译整份 SRT/VTT, 时间码/cue 序号易被改写或丢弃, 产出畸形文档比不翻译更坏。
3. **竞品空白**: 五家竞品转写面均无字幕产物(inc-397/398 取证), 更无译文产物面 —— 差异化超越点。

目标: 配置门控(nova.audio.subtitle.translateTo)的译文 sidecar 面; 时间码零接触纪律; 失败静默降级。

## 二、取证(2026-12-15, .tmp-build-logs/inc400-evidence-subtitle-translation.json 归档)

- 代码检索 srt subtitle translate timecode preserve linter 198 命中: 时间码保持为字幕工具族公认约束(代表: editonny docs/validation.md / creator-skills subtitle-editor SKILL.md / VideoSubtitleRemover)。
- 代码检索 llm translate subtitle lines json output parse 103 命中: LLM 逐行字幕翻译 + 结构化解析为真实实践(代表: andee CLAUDE.md / agency-orchestrator CLAUDE.md)。
- 代码检索 subtitle translation sidecar target language srt 6665 命中: 目标语言译文 sidecar 为海量生态(代表: SmartSub scenario-language.mjs / stepcast backend/models.py / ClassNoteAI)。

## 三、行业交叉参照

字幕工具族(subtitle-assist / Aegisub 系 / editonny)以"结构保护 + 文本替换"为翻译管线纪律 —— 本方将其产品化为"提取内容行 → LLM 逐行翻译 → 行数校验 → 回注入"。SmartSub / stepcast 等以目标语言为译文文件命名维度 —— 本方 <基名>.<目标>.<ext> 同构。竞品五家: 无字幕产物面(inc-397/398 取证 0 命中), 更无译文面 —— 本面为超越点。学术侧无直接对标(机器翻译字幕为工程实践主导), WhisperX 对齐方向已在 inc-387/394/395 锚定, 与本面互补。

## 四、设计与实现

配置面(新模块 electron/llm/subtitleTranslateSettings.ts, 与 audioCliSettings 同构):

- nova.audio.subtitle.translateTo: 读取归一(非字符串/空/纯空白/超长 >32 → '' 关闭); 写入 trim 存储; ConfigStore 抛错防御。

翻译内核(新模块 electron/channel/SubtitleTranslation.ts, 纯函数 + 编排):

- extractSubtitleTextLines: 与 subtitleContentToPlainText 同过滤口径(去空行/时间码/SRT cue 序号/WEBVTT 头; NOTE 块等内容行保留), 保序逐行。
- buildSubtitleTranslationPrompt: 编号列表 + 行数一致硬约束 + 禁编号禁评论禁空行。
- parseTranslatedLines: 去空行 → 剥离列表编号前缀(点号/顿号/半括号; (?!\d) 守卫防 '3.5' 形态误伤) → 行数校验全有或全无。
- reinjectTranslatedSubtitle: 原文档逐行遍历, 内容行按序替换为译文, 时间码/cue 序号/WEBVTT 头/空行逐字不动; 行数不符 → null; 行尾统一 \n(与 stitchSubtitleSegments 产出同构)。
- sanitizeSubtitleTranslateTarget: 逐字符过滤(路径非法字符 \\ / : * ? " < > | + 控制字符 <32/127 剥离); no-control-regex 纪律等价实现(eslint 首跑暴露后改写, 如实声明)。
- translateSubtitleArtifact 编排(永不抛): 空文档/零内容行/超 400 行帽/非法目标 → ok:false; complete 缝 → 行数校验 → 回注入 → 已存在不覆盖(stat ENOENT 放行纪律) → 落盘 <基名>.<目标>.<ext>。

接线(LlmReplyGenerator + InboundSubtitleArtifacts):

- inc-398 saved.ok 分支后追加: 目标语言已配置 → translateSubtitleArtifact(补全缝缺省 LlmClient.getInstance().complete, vision 卸载同源; opts.translateSubtitleComplete 单测 DI) → 成功 → 告知条目收集(translated 标志)。
- 告知行: InboundSubtitleArtifactNotice.translated 严格 true → '字幕翻译已存' 文案; 与原 '字幕已存' 条目并存(去重键 label+path 天然分立); SYSTEM_PROMPT 增译文条目语义(时间码与原文档一致, 仅内容行翻译)。
- UI: settings 语音区增 '字幕翻译目标语言' 输入行(useAudioSettings 加载/保存 + zh/en i18n)。

## 五、偏离如实声明

1. **单补全整文档翻译**: 未做分块翻译(400 行帽内单次补全, maxTokens 4096); 超限诚实放弃 —— 分块翻译的段间一致性成本高于收益, 挂账。
2. **目标语言自由文本**: 未做预设语言下拉(灵活性与护栏的权衡; 文件名安全化兜底); 预设档挂账。
3. **行尾归一 \n**: 回注入产出统一 LF(原文档 CRLF 时不保留) —— 与 stitchSubtitleSegments 同构, 字幕播放器无感, 如实声明。
4. **翻译失败静默跳过**: 与 inc-398 落盘失败同纪律(增强面不打扰主链路); 用户可见性挂账 settings 诊断面。
5. **测试期发现的 mock 陷阱如实记录**: vitest vi.mock 工厂缺具名导出时访问即抛错(运行时行为), LG 测试 mock 初版漏常量导出致编排器 try/catch 吞错静默失败; 修复为 importOriginal 保留真实常量(audioSettings mock 先例同构)。教训入证据档案。

## 六、测试

- 新增 tests/unit/subtitle-translation.test.ts: 23 测试(纯函数 15: 提取口径/prompt/编号剥离含 3.5 守卫/行数校验/回注入时间码零接触/安全化; 编排 8: 正常落盘时间码逐字一致/补全抛错永不外抛/行数不符不落盘/已存在不覆盖/零内容行/行数帽/文件名安全化派生/空文档)。
- 新增 tests/unit/subtitle-translate-settings.test.ts: 9 测试(读取归一六形态 + set 往返/关闭语义/抛错防御)。
- tests/unit/inbound-subtitle-artifacts.test.ts 增 1(translated 文案 + 缺省零回归)。
- tests/unit/llm-reply-generator.test.ts 增 LG-22 组 3(配置后译文 sidecar + 双告知行并存 / 行数不符静默跳过 / 未配置零回归补全缝不调用)。
- 定向五文件联跑: 189 passed / 0 failed; typecheck(vue-tsc) 通过; eslint 改动 12 文件 0 错误(no-control-regex 首跑暴露后逐字符实现改写)。
- 全量套件: 8459 passed / 0 failed / 36 skipped(578 文件通过, 2 文件跳过, 共 580 文件, ~610s)

## 七、Backlog 增量

1. 分块翻译(>400 行帽音频的段间一致性方案)与翻译进度可见性。
2. 目标语言预设档下拉(常用语言一键) + 翻译失败诊断面(静默跳过的用户可见性)。
3. 字幕产物 UX: settings 页产物目录可视/清理策略(inc-398 挂账推进)。
4. 探测惰性化(inc-399 挂账): 固定分段面检出字幕产物再探测。
5. mcp-lifecycle 时序 flaky 测试加固(inc-399 挂账)。
6. VTT cue id 跨段重编 / 电话语音 VAD 预设 / CLI 段间上下文增强(既有挂账)。
