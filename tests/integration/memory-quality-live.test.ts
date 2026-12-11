// New World 记忆质量真实评测基线(inc-213) —— 真实模型 × 真实提示词契约 × 真实评分内核。
//
// 【定位】inc-212 交付了评测尺子(MemoryQuality)与 golden 标注集; 本文件第一次把尺子
// 对准真实模型 —— 生产同款提示词(MemoryPrompts) + 生产同款解析(parseGraphExtraction /
// parseCommunitySummary) + 生产同款评分(MemoryQuality), 产出可入库的诚实基线。
//
// 【门禁】NW_MEMORY_QUALITY=1 才执行, 默认全量跑时显式 SKIP(不污染电池信号)。
// 用法:  $env:NW_MEMORY_QUALITY='1'; npx vitest run tests/integration/memory-quality-live.test.ts
// 覆盖:  NW_MQ_MODEL=<tag> 指定模型(默认 qwen3.5:9b)。
//
// 【诚实纪律】无重试 —— JSON 契约失败计 0 并原样记录; 传输失败(ok=false)硬断言暴露;
// 基线不是门禁, 不设质量阈值断言(阈值属后续自动门禁批次, 见调研报告 §五)。
// 产物:  docs/release/memory-quality-baseline-v1.json(入库, 随评测再生)。
//        inc-215 追加 v2 产物: 关系语义裁决维度(memory-quality-baseline-v2.json)。

import { describe, it, expect, beforeAll } from 'vitest'
import { vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((k: string) => `/tmp/newworld-memory-quality-test-${k}`),
    getName: () => 'newworld',
    getVersion: () => '4.2.0',
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    encryptString: vi.fn((s: string) => Buffer.from(s, 'utf-8')),
    decryptString: vi.fn((b: Buffer) => b.toString('utf-8')),
  },
}))

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

import { LlmConfigStore } from '../../electron/llm/LlmConfigStore'
import { LlmClient } from '../../electron/llm/LlmClient'
import {
  GRAPH_EXTRACT_SYSTEM_PROMPT,
  COMMUNITY_SUMMARY_SYSTEM_PROMPT,
  buildGraphExtractUserPrompt,
  buildCommunityUserPrompt,
  RELATION_JUDGE_SYSTEM_PROMPT,
  buildRelationJudgeUserPrompt,
} from '../../electron/hermes/MemoryPrompts'
import { parseGraphExtraction } from '../../electron/hermes/EntityGraph'
import { parseCommunitySummary } from '../../electron/hermes/GraphCommunity'
import {
  scoreEntityExtraction,
  scoreRelationExtraction,
  scoreCommunitySummary,
  QUALITY_NOTES,
} from '../../electron/hermes/MemoryQuality'
import { parseRelationJudge, scoreRelationExtractionSemantic } from '../../electron/hermes/MemoryJudge'
import type { SemanticRelationScore } from '../../electron/hermes/MemoryJudge'

const ENABLED = process.env.NW_MEMORY_QUALITY === '1'
const OLLAMA_HOST = 'http://localhost:11434'
const MODEL = process.env.NW_MQ_MODEL || 'qwen3.5:9b'

// ── golden 标注集(与 memory-quality.test.ts 同款 fs 读入, 不依赖 resolveJsonModule) ──
interface ScenarioAnnotations {
  id: string
  name: string
  memories: Array<{ id: string; content: string }>
  entities: Array<{ name: string; kind: string }>
  relations: Array<{ from: string; to: string; label: string }>
  community?: {
    memberNames: string[]
    corpus: string[]
    faithfulSummary?: { title: string; summary: string }
    fabricatedSummary?: { title: string; summary: string }
  }
}
const annotations = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', 'benchmarks', 'memory-quality', 'v1', 'annotations.json'), 'utf8'),
) as { version: number; scenarios: ScenarioAnnotations[] }

// ── 运行期状态(文件内串行, 声明序即执行序) ──
let OLLAMA_UP = false
let MODEL_PRESENT = true

interface LiveUsage { promptTokens?: number; completionTokens?: number }
interface LiveScenarioRecord {
  id: string
  name: string
  extraction: {
    durationMs: number
    usage: LiveUsage | null
    contractHeld: boolean
    rawOutput: string
    parsed: { entities: unknown[]; relations: unknown[] } | null
    entities: ReturnType<typeof scoreEntityExtraction>
    relations: ReturnType<typeof scoreRelationExtraction>
  }
  community: {
    durationMs: number
    usage: LiveUsage | null
    contractHeld: boolean
    rawOutput: string
    parsed: { title: string; summary: string } | null
    score: ReturnType<typeof scoreCommunitySummary>
  }
}
const records: LiveScenarioRecord[] = []

interface SemanticRecord {
  id: string
  semantic: ReturnType<typeof scoreRelationExtractionSemantic> | null
  raw: string
  contract: boolean
}
const semantics: SemanticRecord[] = []

const round4 = (x: number): number => Math.round(x * 10000) / 10000
const avg = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length)

describe('记忆质量真实评测基线(inc-213, 门禁 NW_MEMORY_QUALITY=1)', () => {
  beforeAll(async () => {
    if (!ENABLED) return
    // 门禁已开 → host 可达性硬断言(连不上就大声失败, 与 ollama-real-link 同语义)
    const r = await fetch(`${OLLAMA_HOST}/api/version`, { signal: AbortSignal.timeout(5000) })
    expect(r.ok).toBe(true)
    OLLAMA_UP = true
    // 模型在位探测(tags 单点故障不阻塞, 交给用例暴露)
    try {
      const res = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(5000) })
      if (res.ok) {
        const body = (await res.json()) as { models?: Array<{ name: string }> } | null
        const tags = (body?.models ?? []).map((m) => m.name)
        if (!tags.includes(MODEL) && !tags.includes(MODEL + ':latest')) {
          MODEL_PRESENT = false
          console.warn(`[SKIP] Ollama 缺模型 ${MODEL} (在位: ${tags.length ? tags.join(', ') : '无'}) — 用例显式 SKIP`)
        }
      }
    } catch {
      // tags 探测失败 → MODEL_PRESENT 保持 true 兜底
    }
    const store = LlmConfigStore.getInstance()
    store.set('openai-compatible', {
      apiKey: '',
      apiBaseUrl: 'http://localhost:11434/v1',
      defaultModel: MODEL,
      enabled: true,
    })
  })

  for (const scenario of annotations.scenarios) {
    it(`真实评测: ${scenario.id} 图谱抽取 + 社区摘要`, async (ctx) => {
      if (!ENABLED) return ctx.skip('[SKIP] NW_MEMORY_QUALITY!=1 — 真实评测门禁未开')
      if (!MODEL_PRESENT) return ctx.skip(`[SKIP] Ollama 缺模型 ${MODEL}`)
      const client = LlmClient.getInstance()

      // (a) 图谱抽取: golden 记忆 → 生产同款载荷 → 生产同款解析 → 生产同款评分
      const facts = scenario.memories.map((m) => ({ id: m.id, value: m.content }))
      const exRes = await client.chat({
        model: MODEL,
        messages: [
          { role: 'system', content: GRAPH_EXTRACT_SYSTEM_PROMPT },
          { role: 'user', content: buildGraphExtractUserPrompt(facts) },
        ],
        temperature: 0,
        maxTokens: 500,
      })
      expect(exRes.ok, '抽取传输失败: ' + (exRes.error ?? '')).toBe(true)
      const parsed = parseGraphExtraction(exRes.content)
      const entScore = scoreEntityExtraction(parsed?.entities ?? [], scenario.entities)
      const relScore = scoreRelationExtraction(parsed?.relations ?? [], scenario.relations)
      // (a2) 关系语义裁决(inc-215): LLM 判「抽取与 golden 是否记录同一事实」—— 语义天花板, 与严格地板并列记录
      let semanticResult: ReturnType<typeof scoreRelationExtractionSemantic> | null = null
      let semanticRaw = ''
      let semanticContract = false
      if (parsed) {
        const judgeRes = await client.chat({
          model: MODEL,
          messages: [
            { role: 'system', content: RELATION_JUDGE_SYSTEM_PROMPT },
            { role: 'user', content: buildRelationJudgeUserPrompt(parsed.relations, scenario.relations) },
          ],
          temperature: 0,
          maxTokens: 400,
        })
        expect(judgeRes.ok, '裁决传输失败: ' + (judgeRes.error ?? '')).toBe(true)
        semanticRaw = judgeRes.content
        const judged = parseRelationJudge(judgeRes.content, parsed.relations.length, scenario.relations.length)
        semanticContract = judged !== null
        semanticResult = scoreRelationExtractionSemantic(judged?.matches ?? [], parsed.relations.length, scenario.relations.length)
      }
      semantics.push({ id: scenario.id, semantic: semanticResult, raw: semanticRaw, contract: semanticContract })

      // (b) 社区摘要: 输入 = golden 成员实体 + 内部关系(摘要质量单独度量; 聚类质量不在本基线范围)
      const memberNames = scenario.community?.memberNames ?? []
      const members = scenario.entities.filter((e) => memberNames.includes(e.name))
      const commRes = await client.chat({
        model: MODEL,
        messages: [
          { role: 'system', content: COMMUNITY_SUMMARY_SYSTEM_PROMPT },
          { role: 'user', content: buildCommunityUserPrompt(members, scenario.relations) },
        ],
        temperature: 0,
        maxTokens: 300,
      })
      expect(commRes.ok, '摘要传输失败: ' + (commRes.error ?? '')).toBe(true)
      const commParsed = parseCommunitySummary(commRes.content)
      const commScore = scoreCommunitySummary({
        title: commParsed?.title ?? '',
        summary: commParsed?.summary ?? '',
        memberNames,
        corpus: scenario.community?.corpus ?? [],
      })

      records.push({
        id: scenario.id,
        name: scenario.name,
        extraction: {
          durationMs: exRes.durationMs,
          usage: exRes.usage ? { promptTokens: exRes.usage.promptTokens, completionTokens: exRes.usage.completionTokens } : null,
          contractHeld: parsed !== null,
          rawOutput: exRes.content,
          parsed: parsed ? { entities: parsed.entities, relations: parsed.relations } : null,
          entities: entScore,
          relations: relScore,
        },
        community: {
          durationMs: commRes.durationMs,
          usage: commRes.usage ? { promptTokens: commRes.usage.promptTokens, completionTokens: commRes.usage.completionTokens } : null,
          contractHeld: commParsed !== null && (!!commParsed.title || !!commParsed.summary),
          rawOutput: commRes.content,
          parsed: commParsed,
          score: commScore,
        },
      })
      console.log(
        `  ${scenario.id}: 实体 F1 ${entScore.f1.toFixed(3)} (P ${entScore.precision.toFixed(3)} R ${entScore.recall.toFixed(3)})` +
          ` / 关系 F1 ${relScore.f1.toFixed(3)} (P ${relScore.precision.toFixed(3)} R ${relScore.recall.toFixed(3)})` +
          ` / 摘要 ${commScore.score.toFixed(3)} (cov ${commScore.coverage.toFixed(3)} gnd ${commScore.grounding.toFixed(3)})` +
          ` / 耗时 ${exRes.durationMs}+${commRes.durationMs}ms`,
      )
    }, 240000)
  }

  it('真实评测: 写出基线产物 docs/release/memory-quality-baseline-v1.json', async (ctx) => {
    if (!ENABLED) return ctx.skip('[SKIP] NW_MEMORY_QUALITY!=1 — 真实评测门禁未开')
    if (!MODEL_PRESENT) return ctx.skip(`[SKIP] Ollama 缺模型 ${MODEL}`)
    expect(OLLAMA_UP).toBe(true)
    expect(records.length).toBe(annotations.scenarios.length)

    const baseline = {
      version: 1,
      artifact: 'memory-quality-baseline-v1',
      generatedAt: new Date().toISOString(),
      generator: 'tests/integration/memory-quality-live.test.ts (NW_MEMORY_QUALITY=1)',
      goldenSet: 'benchmarks/memory-quality/v1/annotations.json version ' + annotations.version,
      model: MODEL,
      modelSelection:
        '2026-12-12 本机探针从 qwen3.5:9b / qwen3.8-27b-q4km / qwen3.8 中选定: qwen3.5:9b 抽取 ~10s / 摘要 ~3s,' +
        '是唯一落在生产超时预算内(GRAPH_EXTRACT_TIMEOUT_MS 15s / COMMUNITY_SUMMARY_TIMEOUT_MS 20s)的模型,' +
        '且关系 F1 为三者最高; 27b 变体实体抽取更稳但耗时 46-63s 在生产管线必然超时。' +
        '可用 NW_MQ_MODEL 覆盖复测; 探针数据与选型论证见 docs/release/research-live-memory-baseline-2026-12-12.md。',
      runtime: {
        provider: 'ollama-native (LlmClient → OllamaAdapter, 与生产链路同型)',
        think: false,
        numCtx: 8192,
        temperature: 0,
      },
      scenarios: records,
      overall: {
        entityPrecisionAvg: round4(avg(records.map((r) => r.extraction.entities.precision))),
        entityRecallAvg: round4(avg(records.map((r) => r.extraction.entities.recall))),
        entityF1Avg: round4(avg(records.map((r) => r.extraction.entities.f1))),
        kindAccuracyAvg: round4(avg(records.filter((r) => r.extraction.entities.kindAccuracy !== null).map((r) => r.extraction.entities.kindAccuracy as number))),
        relationPrecisionAvg: round4(avg(records.map((r) => r.extraction.relations.precision))),
        relationRecallAvg: round4(avg(records.map((r) => r.extraction.relations.recall))),
        relationF1Avg: round4(avg(records.map((r) => r.extraction.relations.f1))),
        communityScoreAvg: round4(avg(records.map((r) => r.community.score.score))),
        communityCoverageAvg: round4(avg(records.map((r) => r.community.score.coverage))),
        communityGroundingAvg: round4(avg(records.map((r) => r.community.score.grounding))),
        extractContractHoldRate: round4(records.filter((r) => r.extraction.contractHeld).length / records.length),
        summaryContractHoldRate: round4(records.filter((r) => r.community.contractHeld).length / records.length),
      },
      notes: [
        ...QUALITY_NOTES,
        '无重试纪律: JSON 契约失败计 0 并原样记录(rawOutput 在场), 不靠重试抬分。',
        '社区摘要输入 = golden 成员实体 + 内部关系 —— 单独度量摘要质量; 聚类质量不在本基线范围。',
        '关系匹配为严格归一化三元组口径: 标签词表变体(使用 vs 技术栈)计 missed+spurious; 语义别名匹配在 backlog。',
        'coverage/grounding 为词汇启发式, 非语义忠实度; LLM judge 在 backlog。',
        '本文件为基线非门禁: 不设质量阈值断言; 自动质量门禁阈值在 backlog。',
      ],
    }

    const outPath = path.join(__dirname, '..', '..', 'docs', 'release', 'memory-quality-baseline-v1.json')
    fs.writeFileSync(outPath, JSON.stringify(baseline, null, 2) + '\n', 'utf8')

    // 回读结构断言(数字合理性, 非质量阈值)
    const back = JSON.parse(fs.readFileSync(outPath, 'utf8')) as typeof baseline
    expect(back.scenarios.length).toBe(annotations.scenarios.length)
    expect(back.model).toBe(MODEL)
    expect(back.generatedAt).toBeTruthy()
    for (const s of back.scenarios) {
      for (const v of [s.extraction.entities.f1, s.extraction.relations.f1, s.community.score.score, s.community.score.coverage, s.community.score.grounding]) {
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
      }
      expect(s.extraction.rawOutput.length).toBeGreaterThan(0)
      expect(s.community.rawOutput.length).toBeGreaterThan(0)
    }
    console.log('  基线产物已写出: ' + outPath)
  }, 30000)
  it('真实评测: 写出基线 v2 产物(含关系语义裁决维度)', async (ctx) => {
    if (!ENABLED) return ctx.skip('[SKIP] NW_MEMORY_QUALITY!=1 — 真实评测门禁未开')
    if (!MODEL_PRESENT) return ctx.skip(`[SKIP] Ollama 缺模型 ${MODEL}`)
    expect(OLLAMA_UP).toBe(true)
    expect(records.length).toBe(annotations.scenarios.length)
    expect(semantics.length).toBe(annotations.scenarios.length)

    const semanticRound = (xs: number[]): number =>
      xs.length === 0 ? 0 : Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10000) / 10000
    const semanticPicks = (pick: (s: SemanticRelationScore) => number): number =>
      semanticRound(semantics.filter((r) => r.semantic !== null).map((r) => pick(r.semantic as SemanticRelationScore)))
    const baselineV2 = {
      version: 2,
      artifact: 'memory-quality-baseline-v2',
      generatedAt: new Date().toISOString(),
      generator: 'tests/integration/memory-quality-live.test.ts (NW_MEMORY_QUALITY=1)',
      goldenSet: 'benchmarks/memory-quality/v1/annotations.json version ' + annotations.version,
      model: MODEL,
      judge: {
        method: 'LLM-as-judge (RELATION_JUDGE_SYSTEM_PROMPT, temperature 0, 一对一分配)',
        reference: 'MT-Bench 2306.05685 裁决纪律; rubric 伪影警惕 2609.02942',
        note: '语义天花板与严格地板(MemoryQuality)并列记录 —— 不替代严格分; v1 产物为 inc-213 历史原样在库',
      },
      runtime: { provider: 'ollama-native (LlmClient → OllamaAdapter, 与生产链路同型)', think: false, numCtx: 8192, temperature: 0 },
      scenarios: records.map((r, i) => ({
        ...r,
        extraction: {
          ...r.extraction,
          relationsSemantic: semantics[i].semantic,
          relationsSemanticRaw: semantics[i].raw,
          relationsSemanticContract: semantics[i].contract,
        },
      })),
      overall: {
        entityF1Avg: round4(avg(records.map((r) => r.extraction.entities.f1))),
        relationF1Avg: round4(avg(records.map((r) => r.extraction.relations.f1))),
        relationF1SemanticAvg: semanticPicks((s) => s.f1),
        relationPrecisionSemanticAvg: semanticPicks((s) => s.precision),
        relationRecallSemanticAvg: semanticPicks((s) => s.recall),
        relationSemanticContractRate: round4(semantics.filter((r) => r.contract).length / semantics.length),
        communityScoreAvg: round4(avg(records.map((r) => r.community.score.score))),
        extractContractHoldRate: round4(records.filter((r) => r.extraction.contractHeld).length / records.length),
        summaryContractHoldRate: round4(records.filter((r) => r.community.contractHeld).length / records.length),
      },
      notes: [
        ...QUALITY_NOTES,
        '无重试纪律: JSON 契约失败计 0 并原样记录(rawOutput 在场), 不靠重试抬分。',
        '语义分依赖模型: 不同裁决模型对同一 golden 集可能给出不同结果 —— 与严格分并列记录, 不混用。',
        '抽取契约未保持(parsed=null)时语义维度记 null(无物可判), 不计 0。',
        'v1(memory-quality-baseline-v1.json)形状冻结于 inc-213, 随评测再生(实测分数可复现, 仅时间戳/时长随运行变化); v2 在同一次运行上追加关系语义裁决维度。',
      ],
    }

    const outPath = path.join(__dirname, '..', '..', 'docs', 'release', 'memory-quality-baseline-v2.json')
    fs.writeFileSync(outPath, JSON.stringify(baselineV2, null, 2) + '\n', 'utf8')

    // 回读结构断言(数字合理性, 非质量阈值)
    const back = JSON.parse(fs.readFileSync(outPath, 'utf8')) as typeof baselineV2
    expect(back.version).toBe(2)
    expect(back.scenarios.length).toBe(annotations.scenarios.length)
    expect(back.model).toBe(MODEL)
    for (const s of back.scenarios) {
      const sem = s.extraction.relationsSemantic
      if (sem !== null) {
        expect(sem.f1).toBeGreaterThanOrEqual(0)
        expect(sem.f1).toBeLessThanOrEqual(1)
      }
    }
    console.log('  v2 产物已写出: ' + outPath)
  }, 30000)
})
