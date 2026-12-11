# 社区检测与分层摘要调研报告(inc-210 · GraphRAG 式社区层)

- 日期: 2026-12-12
- 范围: 社区检测、社区摘要(community reports)、摘要存储与增量更新三个能力面
- 动机: inc-209 调研报告 §五 点名的下一迭代候选 —— GraphRAG 式社区检测与分层摘要; Graphiti 官方对照表的知识结构维度含「entity clusters & community summaries」, 本项目图谱只有点边局部视图, 全局性问题无法回答
- 方法: 开源项目数据经 GitHub REST API 实时抓取(2026-12-11T16:08Z UTC, 即本地 12-12 00:08), 论文元数据经 arXiv API 实时抓取; 机制描述以论文/官方 README 为准, 标注为「论文口径」的内容未经本地复现验证

## 一、开源与工业现状(GitHub API 实时数据, 2026-12-12)

| 项目 | Stars | 最近推送 | 定位 | 可取机制 |
|---|---|---|---|---|
| microsoft/graphrag | 37004 | 2026-12-10 | 模块化图 RAG 系统(GraphRAG 官方实现) | Leiden 层次社区检测 + 社区报告(逐级摘要) + map-reduce 全局问答 —— 本轮取「社区检测+摘要」地基, 层次与全局问答见 §五 |
| getzep/graphiti | 33476 | 2026-12-11 | Agent 实时知识图谱引擎 | 官方对照表知识结构维度: 「Entity clusters & community summaries」—— 社区是其实时图引擎的内置维度, 本项目 inc-209 已对齐其实体/关系层, 本轮补社区层 |
| topoteretes/cognee | 33956 | 2026-12-11 | Agent 记忆 SDK(图+向量) | 认知架构式记忆管线; 图+向量双栈参照 |
| gusye1234/nano-graphrag | 4019 | 2026-01-27 | 极简可魔改 GraphRAG 实现 | 证明 GraphRAG 管线可被压缩到单文件量级 —— 自研 TypeScript 内核的可行性背书 |

搜索 'graphrag community summary' 按 stars 排序仅见零星小项目(≤7 star) —— 社区摘要机制已被头部项目吸收为标配, 独立创业空间消失, 印证「内建于记忆栈」路线。

判断: 社区层是 GraphRAG 系(微软官方)与 Graphiti(实时图引擎)的共同维度; 本项目以确定性算法自研而非引入 Python 图引擎依赖, 与 nano-graphrag 的「可魔改极简实现」精神同向。

## 二、学术实现(arXiv API 实时数据, 2026-12-12)

| 论文 | 发表 | 与本迭代的关系 |
|---|---|---|
| From Local to Global: A Graph RAG Approach to Query-Focused Summarization (2404.16130) | 2024-04-24 | 本迭代的机制蓝本: 对图做社区检测, 对每个社区做 LLM 摘要(community reports), 全局问题走社区摘要 map-reduce; 论文口径: 在全局理解类问题上显著优于向量 RAG 基线 |
| RAPTOR: Recursive Abstractive Processing for Tree-Organized Retrieval (2401.18059) | 2024-01-31 | 递归摘要树: 聚类+摘要逐层向上, 检索可同时命中叶子与高层摘要 —— 「分层」语义的学术出处; 本项目的层次嵌套列入 §五(本轮平坦单层) |
| Zep: A Temporal Knowledge Graph Architecture for Agent Memory (2501.13956) | 2025-01-20 | inc-208/209 已融合的双时间轴与实体层是社区层的材料基础 —— 无实体图谱则社区检测无从谈起 |

勘误记录(诚实披露): 初次抓取时误记 RAPTOR 为 2401.17940 —— 实时验证该文为天体物理论文, 正确 id 为 2401.18059(已实时验证标题); 另有一个猜测 id(2410.30613)无法解析, 已从报告剔除。抓取快照的 arxivNote 字段留有记录。

## 三、本项目现状盘点(代码实查)

迭代前已有(inc-207/208/209):

- 融合检索 + 冲突闸 + 反思合成(inc-207); 双时间轴事实层 + 失效回放 + 时效调整(inc-208)
- 实体关系图谱: 确定性实体 id + LLM 抽取 + 提及式溯源 + ×1.2 召回加成(inc-209)
- 语义记忆存储簇: vector-cache / temporal-facts / entity-graph 三件套(N1-N3 纪律)

缺口(本迭代要补的):

1. 图谱只有点边局部视图 —— 「这批记忆整体在讲什么」「这些实体分属哪些主题」无法回答
2. 无主题簇聚合: 同一主题散落在多条记忆中, 无法作为一个整体被摘要/引用
3. 摘要类记忆产物只有反思合成(话题级), 缺图结构驱动的社区级摘要

## 四、本迭代方案(inc-210 范围)

### ① 社区检测纯函数内核(electron/hermes/GraphCommunity.ts)

- 算法: 确定性标签传播(每节点采纳邻居众数标签, 平手取小, 固定顺序扫描) —— 而非 GraphRAG 原版 Leiden
- 取舍(诚实记录): Leiden 需 modularity 优化+层次合并且迭代顺序敏感; 标签传播完全确定性(可测试可复现)、近线性、300 实体/1000 关系规模毫秒级; 代价是平坦单层与无 modularity 保证(致密图可能并成大连通块) —— 层次嵌套与模块度切分列入 §五
- 材料纪律: 只连仍有效关系(validUntil null); 悬空端点/自环/平行边一律防御
- 契约: 社区 id = 'com_' + FNV-1a(成员 id 字典序 join) —— 成员不变则 id 恒定(摘要免重做); memberIds 按重要度降序(摘要取材), fingerprint 按字典序(变更检测), 展示与身份解耦
- 摘要解析防御: parseCommunitySummary 与 parseGraphExtraction 同款纪律(围栏剥离/大括号定位/字段强转/长度钳制)

### ② 社区摘要存储(electron/hermes/CommunityStore.ts)

- N1-N3 纪律同款; 路径 userData/hermes-memory/community-summaries.json(schema v1) —— 语义记忆簇第四件套
- 容量 200, 淘汰纪律 updatedAt 升序(最久未更新先走)
- 存取契约: 本存储只做存取与有界性; 指纹比对/是否重摘要由调用方决定
- remove(id): 同步剪枝入口 —— 测试抓出孤儿记录问题后新增(见下)

### ③ 摘要管线(MemoryDistiller.summarizeCommunity + HermesAdapter.buildCommunitySummaries)

- 空闲窗驱动(调度器图谱阶段之后), 不在写入热路径
- 闸: 实体总数 < 6 → noRun; 社区成员 < 3 → 不参与摘要; 单轮 ≤ 3 个社区(COMMUNITY_BATCH_CAP); 单社区成员取材 ≤ 20(重要度序)
- 增量纪律: 指纹未变 → 不调 LLM(skipped); 成员变更 → 重新摘要覆盖
- 失败按社区 fail-open: 单社区 LLM 失败只计 failed, 不拖垮本轮其他社区; 整体异常捕获(红线同 buildEntityGraph)
- 同步剪枝(测试抓出的设计修正): 社区成员变更后旧指纹记录成为孤儿 —— 每轮摘要后删除指纹与当前任何检测社区不匹配的记录, 宁缺毋错, 下轮重摘要补回
- 本轮不接召回 —— 社区摘要是全局视图底座, 查询面走工具面批次(§五)

### ④ 调度器接线(electron/hermes/MemoryCuratorScheduler.ts)

- 社区阶段为增量阶段(curate → evolve → reflect → graph → community 第五级): 失败只记日志, 不计退避, 不改 ran
- CuratorRunReport.community 仅在 ran 且社区 ran 时上报 {summaries, skipped}

### ⑤ 测试(tests/unit/graph-community + community-store + community-wiring 三文件)

- 内核 23 例: 链/三角/星型收敛、不连通块划分、材料纪律(自环/悬空/失效/平行边)、确定性与顺序无关性、指纹契约、成员与社区排序、解析防御 6 例
- 存储 10 例: 持久化往返、按 id 覆盖、坏文件三态、容量淘汰、成员反查、remove 剪枝、clear 不复活
- 接线 10 例: 实体不足闸、摘要入库与指纹自洽、未变跳过、成员变更增量、LLM 失败 fail-open、批量上限、调度器四态
- 测试抓出一个真实设计缺陷: 孤儿摘要记录(成员变更后旧指纹记录残留) —— 以同步剪枝修正

## 五、本轮不做(诚实记录)

- 层次嵌套社区(RAPTOR/Leiden 层级): 平坦单层是确定性算法的诚实边界; 层次需模块度优化或递归划分, 依赖社区规模积累 —— 下一迭代候选
- 大连通块切分(模块度): 标签传播在致密图上可能并成一个块; 切分需 modularity 判据, 与层次嵌套同批
- 召回侧融合(全局问题): 社区摘要进入检索属召回语义变更, 须先有摘要质量评测 —— 后续批次
- LLM 摘要质量评测: 本轮只验证接线正确性, 未评测摘要忠实度/覆盖率; 与 inc-209 抽取质量评测同批做(标注集+回归)
- 工具面/UI 暴露(社区查询作内置工具): 新攻击面, 须同批更新攻击面盘点目录 —— 与 inc-208 as-of/inc-209 图谱查询工具面同批
- MemGPT 式换页: 与 inc-207/208/209 §五 同一判断

## 六、验证计划

- 新增单测三文件共 43 例(内核 23 + 存储 10 + 接线 10); 记忆簇 28 文件 355 例回归全绿
- 既有门禁全量: 双 tsconfig vue-tsc, eslint 变更文件, 攻击面目录守卫(5/5 —— 本轮无新工具面), 构建门禁, 全量 Vitest(基线 5957 passed / 0 failed / 469 文件 / 32 skip)

## 参考(实时抓取元数据)

- GitHub API: repos/microsoft/graphrag, repos/getzep/graphiti, repos/topoteretes/cognee, repos/gusye1234/nano-graphrag, search/repositories?q=graphrag+community+summary
- arXiv API: 2404.16130, 2401.18059, 2501.13956(2401.17940 为误记已剔除, 见 §二 勘误)
- Graphiti README 社区机制原文: 对照表「Entity clusters & community summaries / Temporal context graph — entities, facts with validity windows, episodes, communities」
- 原始抓取快照: .tmp-build-logs/inc210-research-raw.json(gitignored, 本地留存, 含 arxivNote 勘误字段)
- 本地代码: electron/hermes/(GraphCommunity, CommunityStore, MemoryDistiller, HermesAdapter, MemoryCuratorScheduler)
