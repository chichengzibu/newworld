# 来源声誉透明 v1 — 调研与设计（inc-417）

日期: 2026-12-18 · 范围: G3 生态三件套余项「来源声誉」(competitive-gap-audit-2026-12-17 §2 第 12 行、§4 路线图 #3)

## 1. 问题

审计对技能生态维度的判定（第 12 行）是「私有链路持平 / 公开生态缺失」，缺三项：公开市场层、来源声誉、独立评测。其中：

- **公开市场层**需要外部托管后端（发布/版本/审核管线 + 服务端），不是单仓可交付；
- **独立评测**需要裁判模型校准（κ 一致性），同样有外部依赖；
- **来源声誉**是唯一能在本仓内闭环的：用户当前对技能源看不到任何元数据事实 —— 有多少条目、许可证标注是否完备、索引是否还在更新。

审计里的「来源声誉」是差距描述，不是「声誉评分」的需求。本切片的口径：**元数据透明，不是声誉分**。

## 2. 行业参照

| 对象 | 做法 | 对 NW 的启示 |
| --- | --- | --- |
| Claude / anthropic skills 市场 | 官方标记 + 源仓库链接 + 逐条 LICENSE，无声誉分〔知识库〕 | 展示事实、不打分；许可证是重要元数据项 |
| WorkBuddy 技能市场 | 商业闭源，审核是信任主体〔仓内 12-09 §4.2〕 | 审核队列是长线，v1 先做透明 |
| GitHub 生态（stars/downloads） | 代理信号，但刷量常见、公信力存疑〔知识库〕 | 不引入评分类信号，避免古德哈特定律 |
| npm registry | 逐包元数据（license/发布日期/版本）公开 | licenseCoverage/latestDate 正是这类事实的源级聚合视图 |

结论：没有一家竞品把「来源声誉」做成评分；做的都是可核验事实的呈现。NW 沿用同一纪律。

## 3. 设计决策

1. **信号从索引条目算出，不新增网络请求**：`computeSourceReputation(entries)` 纯函数 —— entryCount（条目数，与 sources[].count 同口径）、licenseCoverage（标注了非空 license 的条目占比，0-1，四位小数）、latestDate（索引提供的最新日期，原样字符串）。
2. **缺失就是缺失**：空条目 → 全零 + null；源完全不提供日期 → latestDate=null，UI 显示「—」；抓取失败的源不附加任何信号（没有条目就没有信号，不编造零值）。
3. **附加字段，零契约变更**：`SkillHubIndex.sources[].reputation` 可选；IPC 信封透传 sources（hubRecommend/hubRefresh），零新通道、零 preload 变更、零设置页签。
4. **老缓存补齐只在内存、不落盘**：getCached() 对升级前写入的缓存用同一份条目补齐信号 —— 升级后第一次打开来源对话框就能看到，不必等下一次联网刷新；磁盘上的老格式原样，下次 refresh 才落新格式。
5. **展示层合并定义 × 运行时状态**：useSkillHub.sourceRows = allSources（源定义）× hubIndex.sources（最近一次索引状态），对话框每源一行；覆盖率百分比取整显示。

## 4. 安全与信任边界

- 信号是**描述性元数据，不是信任判定**。安装信任仍由 inc-415 信任门（官方/内置·社区/自定义·未审核 + SKILL.md 启发式安全扫描）承担；reputation 信号绝不作为自动安装或放宽门的依据。
- 披露文案明示「这不是声誉评分」，写在用户看得见的地方（对话框表格下方）。
- licenseCoverage 只反映索引是否标注许可证，不代表许可证真的可用（逐条 LICENSE 文本校验不在本切片）。

## 5. 接线面

- `electron/skill/SkillHub.ts`：SourceReputationSignals 类型 + computeSourceReputation 纯函数 + refresh() 附加 + getCached() 老缓存补齐
- `src/composables/useSkillHub.ts`：sourceRows 计算属性（定义 × 运行时状态合并，展示文案在此拼装）
- `src/views/SkillsView.vue`：来源对话框「许可证覆盖 / 最近更新」两列 + 元数据透明披露
- 测试：`tests/unit/skill-hub-source-reputation.test.ts` 9 例 + `tests/unit/skill-hub.test.ts` sourceRows 2 例 + e2e SH2 新列断言

## 6. 测试策略

- 纯函数：空条目 / 全带许可证与日期 / 部分占比（空串与纯空格不计）/ 无日期 null / entryCount 口径一致
- refresh：spy fetchSource（不联网）—— 成功源附加信号、失败源不附加
- getCached：老缓存补齐（验证不落盘）/ 新缓存已带信号不重算不覆盖 / sources 缺失的老格式不报错
- e2e SH2：新列头与披露文案在真实 Electron 下可见

## 7. 教训（钉住）

- **升级兼容要设计进去**：给缓存索引加字段，就存在老缓存；要么补齐（本切片选择），要么 UI 优雅降级，不能让用户看到一片空白。
- **命名必须配口径披露**：叫「reputation」但不是评分 —— 披露不写在用户看得见的地方，就名不副实。

## 8. 残余

- 公开市场层（发布/版本/审核管线）需外部托管后端，不在本切片。
- 独立评测需裁判校准（κ 一致性），不在本切片。
- 热度类信号（downloads/stars）：两个内置源索引都不提供，不编造；未来源提供时可按同模式聚合。
- latestDate 是字符串比较（ISO 日期下即时间序）；若某源用非 ISO 日期，新旧排序可能不准 —— 这是尽力而为的透明，不假装精确。
