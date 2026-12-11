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
//        inc-216 起: golden 集 v2(用户锚点/忠实标签/更新关系/否定纪律) → v3 产物(memory-quality-baseline-v3.json)。
//        v1/v2 产物为 golden v1 时代历史基线, 冻结在库不再再生。
//        inc-217 起: 混合裁决 + 置换探针 → v4 产物(memory-quality-baseline-v4.json)。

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
import {
  parseRelationJudge,
  scoreRelationExtractionSemantic,
  autoMatchRelations,
  parseRelationVerify,
  combineHybridMatches,
  RELATION_VERIFY_SYSTEM_PROMPT,
  buildRelationVerifyUserPrompt,
} from '../../electron/hermes/MemoryJudge'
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
  fs.readFileSync(path.join(__dirname, '..', '..', 'benchmarks', 'memory-quality', 'v2', 'annotations.json'), 'utf8'),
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

interface HybridCandidate {
  extractedIndex: number
  goldenIndex: number
  extracted: { from: string; to: string; label: string }
  golden: { from: string; to: string; label: string }
}
interface HybridRecord {
  id: string
  autoMatches: Array<{ extracted: number; golden: number }>
  verifyCandidates: number
  contract: boolean | null
  raw: string
  score: ReturnType<typeof scoreRelationExtractionSemantic> | null
  permAgreement: number | null
  permContract: boolean | null
  permRaw: string
}
const hybrids: HybridRecord[] = []

// 置换探针辅助(inc-217): FNV-1a 种子 + xorshift32 + Fisher-Yates —— golden 顺序扰动的确定性来源
function shuffleWithSeed<T>(items: ReadonlyArray<T>, seedText: string): { items: T[]; order: number[] } {
  let seed = 2166136261
  for (let i = 0; i < seedText.length; i++) {
    seed ^= seedText.charCodeAt(i)
    seed = Math.imul(seed, 16777619)
  }
  const rand = (): number => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 4294967296
  }
  const arr = items.slice()
  const order = items.map((_, i) => i)
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const ti = arr[i]
    const tj = arr[j]
    arr[i] = tj
    arr[j] = ti
    const oi = order[i]
    const oj = order[j]
    order[i] = oj
    order[j] = oi
  }
  return { items: arr, order }
}

// 匹配集合一致率(Jaccard) —— 两种输入顺序下裁决路径的稳定性度量
function matchSetAgreement(a: Array<{ extracted: number; golden: number }>, b: Array<{ extracted: number; golden: number }>): number {
  const ka = new Set(a.map((m) => m.extracted + ':' + m.golden))
  const kb = new Set(b.map((m) => m.extracted + ':' + m.golden))
  if (ka.size === 0 && kb.size === 0) return 1
  let inter = 0
  for (const k of ka) if (kb.has(k)) inter++
  return inter / (ka.size + kb.size - inter)
}

const round4 = (x: number): number => Math.round(x * 10000) / 10000
const avg = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length)

describe('记忆质量真实评测基线(golden v2, 门禁 NW_MEMORY_QUALITY=1)', () => {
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

      // (a3) 混合裁决(inc-217): 确定性精确匹配打底 + 未匹配残余逐对 LLM 校验 —— 单次分配任务分解为独立对判定, 根治分配不稳定
      let hybridAuto: ReturnType<typeof autoMatchRelations> | null = null
      const hybridCandidates: HybridCandidate[] = []
      let hybridResult: ReturnType<typeof scoreRelationExtractionSemantic> | null = null
      let hybridRaw = ''
      let hybridContract: boolean | null = null
      let hybridFinalMatches: Array<{ extracted: number; golden: number }> = []
      let permAgreement: number | null = null
      let permContract: boolean | null = null
      let permRaw = ''
      if (parsed) {
        hybridAuto = autoMatchRelations(parsed.relations, scenario.relations)
        for (const ei of hybridAuto.unmatchedExtracted) {
          for (const gi of hybridAuto.unmatchedGolden) {
            hybridCandidates.push({ extractedIndex: ei, goldenIndex: gi, extracted: parsed.relations[ei], golden: scenario.relations[gi] })
          }
        }
        let hybridVerified: ReturnType<typeof parseRelationVerify> = null
        if (hybridCandidates.length > 0) {
          const verifyRes = await client.chat({
            model: MODEL,
            messages: [
              { role: 'system', content: RELATION_VERIFY_SYSTEM_PROMPT },
              { role: 'user', content: buildRelationVerifyUserPrompt(hybridCandidates) },
            ],
            temperature: 0,
            maxTokens: 600,
          })
          expect(verifyRes.ok, '混合校验传输失败: ' + (verifyRes.error ?? '')).toBe(true)
          hybridRaw = verifyRes.content
          hybridVerified = parseRelationVerify(verifyRes.content, hybridCandidates.length)
          hybridContract = hybridVerified !== null
        }
        hybridFinalMatches = combineHybridMatches(hybridAuto, hybridVerified, hybridCandidates)
        hybridResult = scoreRelationExtractionSemantic(hybridFinalMatches, parsed.relations.length, scenario.relations.length)
      }

      // (a4) 置换探针(inc-217): golden 顺序确定性扰动后重跑混合裁决 —— 匹配集合一致率 = 裁决稳定性信号(自动门禁前提)
      if (parsed && hybridAuto) {
        const { items: shuffled, order: permOrder } = shuffleWithSeed(scenario.relations, scenario.id)
        const permAuto = autoMatchRelations(parsed.relations, shuffled)
        const permCandidates: HybridCandidate[] = []
        for (const ei of permAuto.unmatchedExtracted) {
          for (const gi of permAuto.unmatchedGolden) {
            permCandidates.push({ extractedIndex: ei, goldenIndex: gi, extracted: parsed.relations[ei], golden: shuffled[gi] })
          }
        }
        let permVerified: ReturnType<typeof parseRelationVerify> = null
        if (permCandidates.length > 0) {
          const permRes = await client.chat({
            model: MODEL,
            messages: [
              { role: 'system', content: RELATION_VERIFY_SYSTEM_PROMPT },
              { role: 'user', content: buildRelationVerifyUserPrompt(permCandidates) },
            ],
            temperature: 0,
            maxTokens: 600,
          })
          expect(permRes.ok, '置换校验传输失败: ' + (permRes.error ?? '')).toBe(true)
          permRaw = permRes.content
          permVerified = parseRelationVerify(permRes.content, permCandidates.length)
          permContract = permVerified !== null
        }
        const permMatches = combineHybridMatches(permAuto, permVerified, permCandidates)
        const remapped = permMatches.map((m) => ({ extracted: m.extracted, golden: permOrder[m.golden] }))
        permAgreement = matchSetAgreement(hybridFinalMatches, remapped)
      }

      hybrids.push({
        id: scenario.id,
        autoMatches: hybridAuto?.matches ?? [],
        verifyCandidates: hybridCandidates.length,
        contract: hybridContract,
        raw: hybridRaw,
        score: hybridResult,
        permAgreement,
        permContract,
        permRaw,
      })
      if (hybridResult) {
        console.log(
          `  ${scenario.id} 混合: auto ${hybridAuto?.matches.length ?? 0} + 候选 ${hybridCandidates.length}` +
            ` → F1 ${hybridResult.f1.toFixed(3)}` +
            (permAgreement !== null ? ` / 置换一致率 ${permAgreement.toFixed(3)}` : ''),
        )
      }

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

  it('真实评测: 写出基线 v4 产物(golden v2 + 单裁决 + 混合裁决 + 置换探针)', async (ctx) => {
    if (!ENABLED) return ctx.skip('[SKIP] NW_MEMORY_QUALITY!=1 — 真实评测门禁未开')
    if (!MODEL_PRESENT) return ctx.skip(`[SKIP] Ollama 缺模型 ${MODEL}`)
    expect(OLLAMA_UP).toBe(true)
    expect(records.length).toBe(annotations.scenarios.length)
    expect(semantics.length).toBe(annotations.scenarios.length)
    expect(hybrids.length).toBe(annotations.scenarios.length)

    const semanticPicks = (pick: (s: SemanticRelationScore) => number): number => {
      const xs = semantics.filter((r) => r.semantic !== null).map((r) => pick(r.semantic as SemanticRelationScore))
      return xs.length === 0 ? 0 : round4(avg(xs))
    }
    const hybridPicks = (pick: (s: NonNullable<HybridRecord['score']>) => number): number => {
      const xs = hybrids.filter((h) => h.score !== null).map((h) => pick(h.score as NonNullable<HybridRecord['score']>))
      return xs.length === 0 ? 0 : round4(avg(xs))
    }
    const hybridContractDenom = hybrids.filter((h) => h.contract !== null).length
    const permDenom = hybrids.filter((h) => h.permAgreement !== null).length
    const baselineV4 = {
      version: 4,
      artifact: 'memory-quality-baseline-v4',
      generatedAt: new Date().toISOString(),
      generator: 'tests/integration/memory-quality-live.test.ts (NW_MEMORY_QUALITY=1)',
      goldenSet: 'benchmarks/memory-quality/v2/annotations.json version ' + annotations.version,
      model: MODEL,
      judges: {
        singleCall: {
          method: 'LLM-as-judge (RELATION_JUDGE_SYSTEM_PROMPT, temperature 0, 一对一分配)',
          note: '语义天花板与严格地板(MemoryQuality)并列记录 —— 不替代严格分; 单判分配在 9b 实测不稳定(完美匹配对可能丢失, 跨上下文不一致)',
        },
        hybrid: {
          method: '确定性精确匹配(autoMatchRelations, 与 MemoryQuality 同口径) + 未匹配残余逐对校验(RELATION_VERIFY_SYSTEM_PROMPT) + 一对一再合并(combineHybridMatches)',
          reference: 'System One 决策模型优先 2612.09244; 评审团不必然优于单判 2612.11523',
        },
        permutationProbe: {
          method: 'golden 顺序确定性扰动(FNV-1a 种子 = 场景 id)后重跑混合裁决, 匹配集合 Jaccard 一致率',
          note: '裁决稳定性度量 —— 一致率 1 = 裁决不随输入顺序漂移; 自动门禁前提信号',
        },
      },
      runtime: { provider: 'ollama-native (LlmClient → OllamaAdapter, 与生产链路同型)', think: false, numCtx: 8192, temperature: 0 },
      scenarios: records.map((r, i) => ({
        ...r,
        extraction: {
          ...r.extraction,
          relationsSemantic: semantics[i].semantic,
          relationsSemanticRaw: semantics[i].raw,
          relationsSemanticContract: semantics[i].contract,
          relationsHybrid: {
            autoMatches: hybrids[i].autoMatches,
            verifyCandidates: hybrids[i].verifyCandidates,
            contract: hybrids[i].contract,
            score: hybrids[i].score,
            raw: hybrids[i].raw,
          },
          relationsPermutation: {
            agreement: hybrids[i].permAgreement,
            contract: hybrids[i].permContract,
            raw: hybrids[i].permRaw,
          },
        },
      })),
      overall: {
        entityF1Avg: round4(avg(records.map((r) => r.extraction.entities.f1))),
        relationF1Avg: round4(avg(records.map((r) => r.extraction.relations.f1))),
        relationF1SemanticAvg: semanticPicks((s) => s.f1),
        relationPrecisionSemanticAvg: semanticPicks((s) => s.precision),
        relationRecallSemanticAvg: semanticPicks((s) => s.recall),
        relationF1HybridAvg: hybridPicks((s) => s.f1),
        relationPrecisionHybridAvg: hybridPicks((s) => s.precision),
        relationRecallHybridAvg: hybridPicks((s) => s.recall),
        hybridContractRate: hybridContractDenom === 0 ? null : round4(hybrids.filter((h) => h.contract).length / hybridContractDenom),
        permutationAgreementAvg: permDenom === 0 ? null : round4(avg(hybrids.filter((h) => h.permAgreement !== null).map((h) => h.permAgreement as number))),
        communityScoreAvg: round4(avg(records.map((r) => r.community.score.score))),
        extractContractHoldRate: round4(records.filter((r) => r.extraction.contractHeld).length / records.length),
        summaryContractHoldRate: round4(records.filter((r) => r.community.contractHeld).length / records.length),
      },
      notes: [
        ...QUALITY_NOTES,
        '无重试纪律: JSON 契约失败计 0 并原样记录(rawOutput 在场), 不靠重试抬分。',
        '混合裁决(inc-217): 确定性精确匹配打底 + 未匹配残余逐对 yes/no 校验 —— 单次分配任务分解为独立对判定, 根治分配不稳定; 严格/语义/混合三口径并列记录不混用。',
        '置换探针(inc-217): golden 顺序扰动后重跑混合裁决 —— 一致率度量裁决稳定性; 评审团不盲目集成(2612.11523), 稳定性信号供后续自动门禁。',
        '抽取契约未保持(parsed=null)时语义/混合维度记 null(无物可判), 不计 0。',
        'golden v2(inc-216): 用户锚点事实 + 忠实标签 + 更新关系 + 否定纪律 —— v1 标注对这三类事实欠采。',
        'v1/v2/v3 产物为历史基线(冻结在库); v4 起随混合裁决再生。',
      ],
    }

    const outPath = path.join(__dirname, '..', '..', 'docs', 'release', 'memory-quality-baseline-v4.json')
    fs.writeFileSync(outPath, JSON.stringify(baselineV4, null, 2) + '\n', 'utf8')

    // 回读结构断言(数字合理性, 非质量阈值)
    const back = JSON.parse(fs.readFileSync(outPath, 'utf8')) as typeof baselineV4
    expect(back.version).toBe(4)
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
      const sem = s.extraction.relationsSemantic
      if (sem !== null) {
        expect(sem.f1).toBeGreaterThanOrEqual(0)
        expect(sem.f1).toBeLessThanOrEqual(1)
      }
      const hyb = s.extraction.relationsHybrid.score
      if (hyb !== null) {
        expect(hyb.f1).toBeGreaterThanOrEqual(0)
        expect(hyb.f1).toBeLessThanOrEqual(1)
      }
      const perm = s.extraction.relationsPermutation.agreement
      if (perm !== null) {
        expect(perm).toBeGreaterThanOrEqual(0)
        expect(perm).toBeLessThanOrEqual(1)
      }
    }
    console.log('  v4 产物已写出: ' + outPath)
  }, 30000)
})
