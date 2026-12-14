# 调研报告: 分块转写段间上下文条件化面 —— 前段尾部注入的 prompt 参数产品化(inc-392)

## 一 问题与动机

inc-386 兑现分块转写面后, 各段独立转写再拼接 —— 前段转写结果对后段无任何条件化作用, 长音频切段后术语/专名/人名连续性丢失。行业共识方向为段间上下文携带: OpenAI /audio/transcriptions prompt 参数官方语义 continue a previous audio segment; whisper.cpp C API initial_prompt 先例; 学术 contextual biasing 方向。本面兑现 backlog 段间上下文拼接(whisperX conditioning)项, 落地最轻产品化形态: 前段已得文本尾部 → 后段 prompt 条件化。

## 二 取证

(2026-12-15, 官方文档活体 + GitHub 代码检索 + 学术检索 + 生产先例归档; 调研笔记 .tmp-build-logs/inc392-research-notes.md, 抓取 inc392-fetch.cjs 至 fetch4.cjs, 3 次重试 + 4s 退避)

- deepset-ai/haystack Whisper 组件文档(inc392-evidence-haystack-whisper-md.txt 8243B, L182-184 活体): prompt 参数官方语义 An optional text to guide the model style or continue a previous audio segment + 语言匹配纪律 prompt should match the audio language。
- GitHub 代码搜索 continue a previous audio segment(inc392-evidence-search-prompt-phrase.json, total_count 2484): SDK 生态对此参数语义广泛收敛; 搜索 initial_prompt chunk(inc392-evidence-search-initial-prompt-chunk.json, total_count 15968): whisper.cpp 生态段间上下文先例密集。

- whisper.cpp C API(inc392-evidence-whispercpp-whisper-h.txt 38340B, L527-534 活体): initial_prompt 参数 + carry_initial_prompt 开关(always prepend initial_prompt to every decode window, may reduce conditioning on previous text)+ 224 token 帽(whisper_n_text_ctx()/2, typically 224)—— 权衡注释直接支撑本方有界尾部注入设计。
- 学术锚点(inc392-evidence-arxiv-contextual-biasing.xml 12552B, 5 篇): 2310.04657 Spike-Triggered Mandarin / 2306.00804 Adaptive Transducer Streaming / 2305.05271 Robust Acoustic+Semantic / 2408.10524 XCB / 2401.08835 Guided Attention —— 学术主流 contextual biasing 为模型内偏置。
- 生产先例: vim-ai chat.py L103 initial_prompt(inc392-evidence-vimai-chat-py.txt 10480B); whisperX VAD + 段间方向(inc-387/390 调研复用); 项目内 CLI 面 Prompt 模板机制(AudioCliTranscription.ts entry.prompt + 占位符替换 + 空值丢参)同方向先例。
- openclaw: 无分块面(CLI 面截断/节点面跳过), 无段间上下文方向; Hermes/codex/deepseek harness/workbuddy: 无分块转写段间上下文面公开证据(如实声明)。

## 三 行业交叉参照

- whisper.cpp carry_initial_prompt: 全窗口携带 vs 本方有界尾部注入(≤200 字符)—— whisper.h 官方权衡注释显示全窗口携带可能削弱对前文的原生 conditioning; 本方仅注入前段已得文本尾部, 保留模型原生长上下文能力。
- 学术 contextual biasing(5 篇 arxiv): 模型内偏置(热词表/浅融合/引导注意力)需模型权重或解码层改动; 本方为 API 参数层零依赖形态 —— 最轻产品化, 与学术方向正交互补。
- OpenAI 官方 prompt 参数语言匹配纪律(prompt should match the audio language)—— 本方 prompt 为前段转写结果, 天然同语言, 结构上满足纪律。
- openclaw/Hermes/codex/deepseek harness/workbuddy: 均无分块段间上下文公开实现 —— 方向空白面, 本方兑现构成差异化优势。

## 四 设计与实现

- CHUNKED_CONTEXT_MAX_CHARS = 200(导出常量): 与 inc-385 200 字符纪律同源; whisper 224 token 帽安全余量(whisper.h L530); 中文 200 字符约 120-200 token。
- buildChunkedContextPrompt(texts) 纯函数(导出): join 空格 → trim → 尾 200 截断; 空/全空白/非数组 → undefined(诚实缺位, prompt 不传); 取拼接尾部而非仅末段 —— 末段空文本(中段静音正常, inc-386 allowEmptyText)时自动回退更早非空段尾部。
- buildTranscriptionForm prompt 可选字段: tail 四态(language+prompt / 仅 language / 仅 prompt / 皆无)—— 字段序 language 先 prompt 后 closing; prompt 缺省字节逐位不变(inc-343 字节级确定性零回归, 测试钉死)。

- uploadTranscriptionBytes prompt 透传: 缺省时单次面字节不变(单次无段间概念)。
- transcribeChunkedViaProvider 循环接线: i 大于 0 → buildChunkedContextPrompt(texts) → 非 undefined 才传 prompt; i = 0 恒不传(恒无前文, 诚实缺位)。
- provider 门控不新增: TRANSCRIPTION_PROVIDERS 已门控 openai + openai-compatible(皆循 OpenAI schema, haystack/.NET 生态证据); anthropic/zhipu 面已挂账。

## 五 偏离与如实声明

- v1 缺省启用无旋钮: 挂账(现场如现副作用后补开关)。
- CLI 面分块不在本迭代范围: 挂账(CLI 面 Prompt 模板机制可复用)。
- 尾部 200 字符 vs 224 token 帽: 中文 200 字符约 120-200 token 为换算估计, 留安全余量。
- prompt 面不承诺转写质量增益: 增益依赖 provider 侧模型行为, 本方只交付条件化注入面。
- 既有测试零回归: 分块测试只断言 content/calls/segmentSeconds 不断言请求体字节, prompt 接线零冲击; inc-343 form 测试不受影响。

## 六 测试

- 净增 12 例: buildChunkedContextPrompt 纯函数 5 例(空数组/非数组、全空白、正常 join trim、超 200 尾截断、末段空回退更早非空段尾部); buildTranscriptionForm prompt 4 例(仅 prompt、language+prompt 序、缺省无字段、缺省字节逐位一致); 分块循环 3 例(首段无 prompt、次段 prompt 等于首段文本、三段逐段累积)。
- 定向: tests/unit/audio-transcription.test.ts 76 passed。
- 全量: 576 文件 8333 passed, 耗时 604.44s(vue-tsc 门禁通过)。

## 七 Backlog 增量

- 兑现: 段间上下文拼接(whisperX conditioning 方向)—— 本迭代 prompt 条件化面。
- 新挂账: prompt 条件化旋钮面(v1 缺省启用评估 + 现场反馈); CLI 面分块(Prompt 模板机制复用)。
- 既有挂账不变(anthropic/zhipu 转写面、provider 归一格式面等)。