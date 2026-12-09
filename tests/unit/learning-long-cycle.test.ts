/**
 * New World — 学习长周期验收证据管线测试(P0-4)
 * ═══════════════════════════════════════════════════════════════
 * 本文件不测判定规则本身(那是 tests/unit/long-cycle-acceptance.test.ts),
 * 测的是「固定夹具 → 生产原语 → 证据 → 规则判定」这条管线:
 *   - D1:合成召回证据跑通 vector_recall 规则(常开);
 *         真实 Ollama bge-m3 向量检索是 env-gated live 段(NW_LIVE_OLLAMA=1)。
 *   - D2:夹具失败用例过真实 classifyFailure,接受度信号过真实 AcceptanceLog;
 *         消费链 v1:失败信号经生产原语进入轨迹观察账本与效果统计(常开,不联网)。
 *   - D3:配对自改进 live harness(NW_LIVE_OLLAMA=1,技能修订走生产 SkillEvolver);
 *         D4:跨模型执行 live harness(同一修订产物多模型比较)。常开段不跑模型,
 *         无 live 证据的维度 → insufficient_evidence;四维合取 → 总体不给通过
 *         (窄任务证据不外推的规则化落实)。
 * live 段另支持 NW_LIVE_EVIDENCE_OUT=<path> 把验收证据 JSON 落盘
 * (公开证据文件 docs/release/learning-long-cycle-acceptance.json 由此生成)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, mkdtempSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({
  app: {
    getPath: () => (process.env.TEMP ? process.env.TEMP + '\\nw-learning-long-cycle' : '/tmp/nw-learning-long-cycle'),
    getAppPath: () => process.cwd(),
    getVersion: () => '0.0.0',
    getName: () => 'newworld',
  },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
  BrowserWindow: class {},
  dialog: { showMessageBox: () => {}, showOpenDialog: () => {} },
  shell: { openExternal: () => {}, openPath: () => {} },
  globalShortcut: { register: () => true, unregister: () => {} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { classifyFailure } from '../../electron/learning/FailureClassifier'
import { AcceptanceLog } from '../../electron/learning/AcceptanceLog'
import { HermesMemory } from '../../electron/hermes/HermesMemory'
import { HermesAdapter } from '../../electron/hermes/HermesAdapter'
import { MemoryVectorStore } from '../../electron/hermes/MemoryVectorStore'
import { EmbeddingService } from '../../electron/hermes/EmbeddingService'
import { SelfLearner } from '../../electron/learning/SelfLearner'
import { SkillEffectivenessTracker } from '../../electron/learning/SkillEffectivenessTracker'
import { LearningSignalCoordinator } from '../../electron/chat/LearningSignalCoordinator'
import { TEST_USER_DATA } from './test-host'
import { SkillEvolver, parseFrontmatter } from '../../electron/skill/SkillEvolver'
import { LlmClient } from '../../electron/llm/LlmClient'
import {
  evaluateVectorRecall,
  evaluateFailureFeedback,
  evaluateSkillImprovement,
  evaluateCrossModel,
  aggregateLongCycleAcceptance,
  type VectorRecallEvidence,
  type FailureFeedbackEvidence,
  type DimensionResult,
} from '../../electron/learning/LongCycleAcceptance'

const LIVE = process.env.NW_LIVE_OLLAMA === '1'
const EVIDENCE_OUT = process.env.NW_LIVE_EVIDENCE_OUT ?? ''
const OLLAMA_BASE = process.env.NW_LIVE_OLLAMA_BASE ?? 'http://127.0.0.1:11434'
const EMBED_MODEL = process.env.NW_LIVE_EMBED_MODEL ?? 'bge-m3'
const D3_MODEL = process.env.NW_LIVE_D3_MODEL ?? 'qwen3.5:9b'
const D4_MODEL = process.env.NW_LIVE_D4_MODEL ?? 'qwen3.8:latest'

const fixture = JSON.parse(
  readFileSync(path.resolve(process.cwd(), 'benchmarks/learning-long-cycle/v1/tasks.json'), 'utf-8'),
)

/** D3/D4 无 live 证据时的标准证据(常开口径,恒 insufficient_evidence) */
function unwiredDimensions(): DimensionResult[] {
  const improvement = evaluateSkillImprovement({
    pairs: [],
    versionIncremented: null,
    notePresent: null,
    noteCitesFailureCase: null,
    thresholds: fixture.skillImprovement.thresholds,
  })
  const cross = evaluateCrossModel({
    models: fixture.crossModel.models.map((m: string) => ({ model: m, results: [] })),
    thresholds: fixture.crossModel.thresholds,
  })
  return [improvement, cross]
}

/**
 * D2 消费链 v1 验证:失败信号经生产原语进入学习证据链。
 *
 * 重置 SelfLearner / SkillEffectivenessTracker 单例并清旧存储 → 用
 * LearningSignalCoordinator.recordAgentOutcome 注入一次部分失败的 agent 结果 →
 * 回读轨迹观察账本(hermes-learning/observations.json)与效果统计。
 * observed = 账本中存在带失败分类的轨迹,且失败工具与已应用技能进入统计。
 * 不触发 LLM 分析(观察数远低于 ANALYSIS_THRESHOLD),纯确定性。
 */
function verifyConsumptionThroughPrimitives(): { observed: boolean; detail: string } {
  rmSync(path.join(TEST_USER_DATA, 'skill-stats.json'), { force: true })
  ;(SelfLearner as any).instance = undefined
  ;(SkillEffectivenessTracker as any).instance = undefined
  const learner = SelfLearner.getInstance()
  learner.resetStats()
  const tracker = SkillEffectivenessTracker.getInstance()
  const instruction = '学习长周期验收 D2 消费链夹具指令'
  const coordinator = new LearningSignalCoordinator({
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as any,
  })
  coordinator.recordAgentOutcome('lc-consumption', instruction, {
    handled: true,
    runId: `lc-run-${Date.now()}`,
    toolCalls: [
      { name: 'Read', ok: true, durationMs: 12 },
      { name: 'Bash', ok: false, durationMs: 30 },
    ],
    appliedSkills: [fixture.skillImprovement.skillId],
  })
  // 回读①:轨迹观察账本(失败分类 + outcome 必须落盘)
  const ledgerPath = path.join(TEST_USER_DATA, 'hermes-learning', 'observations.json')
  const ledger: any[] = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf-8')) : []
  const obs = ledger.find(o => o.instruction === instruction)
  const ledgerOk = !!obs && obs.outcome === 'partial' && !!obs.failure && obs.failure.stepIndex === 1
  // 回读②:效果统计(工具级成败 + 技能级效用信号)
  const failedTool = tracker.getStats('Bash')
  const okTool = tracker.getStats('Read')
  const skillStats = tracker.getStats(fixture.skillImprovement.skillId)
  const statsOk = !!failedTool && failedTool.failures === 1 && failedTool.successes === 0
    && !!okTool && okTool.successes === 1
    && !!skillStats && skillStats.calls === 1 && skillStats.successes === 0
  return {
    observed: ledgerOk && statsOk,
    detail: 'ledger=' + (ledgerOk ? 'ok' : 'missing') + ' stats=' + (statsOk ? 'ok' : 'missing'),
  }
}

/** D2 证据:夹具失败用例过真实分类器,信号按夹具口径构造 */
function failureEvidence(consumptionObserved: boolean | null): FailureFeedbackEvidence {
  return {
    classification: fixture.failureFeedback.cases.map((c: { id: string; expectedType: string; raw: string }) => ({
      caseId: c.id,
      expectedType: c.expectedType,
      actualType: classifyFailure(c.raw).type,
    })),
    signals: fixture.failureFeedback.signals.map((s: { id: string; verdict: string; reason: string }) => ({
      caseId: s.id,
      expectedVerdict: s.verdict,
      recordedVerdict: s.verdict,
      reasonPresent: !!s.reason,
    })),
    consumptionObserved,
    thresholds: fixture.failureFeedback.thresholds,
  }
}

describe('D1 vector_recall:合成证据跑通规则(常开)', () => {
  function syntheticVectorEvidence(): VectorRecallEvidence {
    const k: number = fixture.vectorRecall.thresholds.k
    const allIds: string[] = fixture.vectorRecall.corpus.map((c: { id: string }) => c.id)
    return {
      probe: { reachable: true, realVectors: true, meaningful: true, model: EMBED_MODEL },
      queries: fixture.vectorRecall.queries.map((q: { id: string; targetId: string }) => {
        const others = allIds.filter(id => id !== q.targetId)
        return {
          queryId: q.id,
          targetId: q.targetId,
          // 合成完美证据:向量路目标恒第 1;词面基线恒不含目标(改写查询的设计目标)
          vectorIds: [q.targetId, ...others.slice(0, k + 1)],
          lexicalIds: others.slice(0, k + 2),
        }
      }),
      thresholds: fixture.vectorRecall.thresholds,
    }
  }

  it('全部命中且词面基线全不中 → pass', () => {
    expect(evaluateVectorRecall(syntheticVectorEvidence()).verdict).toBe('pass')
  })

  it('目标被挤出 top-k → fail', () => {
    const ev = syntheticVectorEvidence()
    ev.queries = ev.queries.map(q => ({ ...q, vectorIds: [...q.vectorIds.slice(1), q.targetId] }))
    const r = evaluateVectorRecall(ev)
    expect(r.verdict).toBe('fail')
    expect(r.checks.find(c => c.rule === 'recall.at_k')?.passed).toBe(false)
  })

  it('夹具查询集与语料库引用完整(targetId 都在 corpus 中)', () => {
    const allIds = new Set(fixture.vectorRecall.corpus.map((c: { id: string }) => c.id))
    for (const q of fixture.vectorRecall.queries) {
      expect(allIds.has(q.targetId)).toBe(true)
    }
    expect(fixture.vectorRecall.queries.length).toBeGreaterThanOrEqual(6)
  })
})

describe('D2 failure_feedback:生产原语产证据(常开,不联网)', () => {
  beforeEach(() => {
    ;(AcceptanceLog as any).instance = undefined
  })

  it('夹具失败用例全部被 classifyFailure 正确分类', () => {
    const mismatches = fixture.failureFeedback.cases
      .map((c: { id: string; expectedType: string; raw: string }) => ({
        id: c.id,
        expected: c.expectedType,
        actual: classifyFailure(c.raw).type,
      }))
      .filter((m: { actual: string; expected: string }) => m.actual !== m.expected)
    expect(mismatches).toEqual([])
  })

  it('接受度信号经真实 AcceptanceLog 记录且理由完整', () => {
    const log = AcceptanceLog.getInstance()
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    for (const s of fixture.failureFeedback.signals as Array<{ id: string; verdict: 'accepted' | 'rejected' | 'unknown'; reason: string }>) {
      const messageId = `lc-${suffix}-${s.id}`
      log.registerRun({
        conversationId: 'lc-fixture',
        messageId,
        skills: [fixture.skillImprovement.skillId],
        ts: Date.now(),
      })
      log.recordVerdict('lc-fixture', messageId, s.verdict, s.reason)
      const rec = log.get(messageId)
      expect(rec?.verdict).toBe(s.verdict)
      expect(rec?.reason).toBe(s.reason)
    }
  })

  it('消费观测缺失(null) → insufficient_evidence(诚实口径,不假装通过)', () => {
    const r = evaluateFailureFeedback(failureEvidence(null))
    expect(r.verdict).toBe('insufficient_evidence')
    expect(r.checks.find(c => c.rule === 'consumption.chain')?.passed).toBeNull()
    // 其余规则(分类/信号)在夹具上应全过 —— 不足只来自消费链
    expect(r.checks.filter(c => c.passed === true).length).toBeGreaterThanOrEqual(2)
  })

  it('分类与信号证据 + 消费观测为 true → pass', () => {
    expect(evaluateFailureFeedback(failureEvidence(true)).verdict).toBe('pass')
  })
})

describe('D2 消费链:生产原语账本消费(v1 口径,常开)', () => {
  it('失败信号进入 SelfLearner 轨迹观察账本', () => {
    const { observed, detail } = verifyConsumptionThroughPrimitives()
    expect(observed, detail).toBe(true)
    const ledger: any[] = JSON.parse(readFileSync(path.join(TEST_USER_DATA, 'hermes-learning', 'observations.json'), 'utf-8'))
    const obs = ledger.find(o => o.instruction === '学习长周期验收 D2 消费链夹具指令')
    expect(obs?.outcome).toBe('partial')
    expect(obs?.failure?.stepIndex).toBe(1)
    expect(typeof obs?.failure?.type).toBe('string')
  })

  it('失败工具与已应用技能进入效果统计', () => {
    verifyConsumptionThroughPrimitives()
    const tracker = SkillEffectivenessTracker.getInstance()
    const failed = tracker.getStats('Bash')
    const skill = tracker.getStats(fixture.skillImprovement.skillId)
    expect(failed?.failures).toBe(1)
    expect(failed?.successes).toBe(0)
    expect(skill?.calls).toBe(1)
    expect(skill?.successes).toBe(0)
  })

  it('消费验证通过 → D2 维度判定 pass', () => {
    const consumption = verifyConsumptionThroughPrimitives()
    expect(consumption.observed).toBe(true)
    const r = evaluateFailureFeedback(failureEvidence(consumption.observed))
    expect(r.verdict).toBe('pass')
  })
})
describe('D3/D4 契约与四维合取(常开)', () => {
  it('skillImprovement 无配对证据(常开口径)→ insufficient_evidence', () => {
    // D3 v1 已接 live harness(NW_LIVE_OLLAMA=1);常开段不跑模型、无配对证据 → 诚实不足
    expect(fixture.skillImprovement.wired).toBe(true)
    const paired = fixture.skillImprovement.pairedTasks as Array<{ id: string }>
    expect(Array.isArray(paired)).toBe(true)
    expect(paired.length).toBeGreaterThanOrEqual(
      (fixture.skillImprovement.thresholds as { minPairedTasks: number }).minPairedTasks,
    )
    expect(evaluateSkillImprovement({
      pairs: [],
      versionIncremented: null,
      notePresent: null,
      noteCitesFailureCase: null,
      thresholds: fixture.skillImprovement.thresholds,
    }).verdict).toBe('insufficient_evidence')
  })

  it('crossModel 无多模型证据(常开口径)→ insufficient_evidence', () => {
    // D4 v1 已接跨模型 live harness(NW_LIVE_OLLAMA=1);常开段不跑模型、无多模型证据 → 诚实不足
    expect(fixture.crossModel.wired).toBe(true)
    expect((fixture.crossModel.models as string[]).length).toBeGreaterThanOrEqual(
      (fixture.crossModel.thresholds as { minModels: number }).minModels,
    )
    expect(evaluateCrossModel({
      models: fixture.crossModel.models.map((m: string) => ({ model: m, results: [] })),
      thresholds: fixture.crossModel.thresholds,
    }).verdict).toBe('insufficient_evidence')
  })

  it('D1 合成过 + D2 消费观测缺失 + D3/D4 无 live 证据(常开口径)→ 总体 insufficient_evidence', () => {
    const vector = evaluateVectorRecall({
      probe: { reachable: true, realVectors: true, meaningful: true },
      queries: fixture.vectorRecall.queries.map((q: { id: string; targetId: string }) => ({
        queryId: q.id,
        targetId: q.targetId,
        vectorIds: [q.targetId],
        lexicalIds: ['OTHER'],
      })),
      thresholds: fixture.vectorRecall.thresholds,
    })
    const failure = evaluateFailureFeedback(failureEvidence(null))
    const [improvement, cross] = unwiredDimensions()
    const report = aggregateLongCycleAcceptance({
      benchmarkId: fixture.benchmarkId,
      dimensions: [vector, failure, improvement, cross],
      caveats: ['证据来源:夹具 + 生产原语(合成召回)'],
    })
    expect(report.overall).toBe('insufficient_evidence')
    expect(report.dimensions).toHaveLength(4)
    expect(report.caveats.some(c => c.startsWith('skill_improvement:'))).toBe(true)
  })
})

// ══════════════════════════════════════════════
// D3/D4 配对自改进与跨模型 harness(v1,live 门控)
// ══════════════════════════════════════════════

interface D3HarnessResult {
  pairs: Array<{ taskId: string; baselinePassed: boolean; improvedPassed: boolean }>
  versionIncremented: boolean | null
  notePresent: boolean | null
  noteCitesFailureCase: boolean | null
  baselinePassedCount: number
  failedTaskIds: string[]
  revisionBefore: number
  revisionAfter: number
  model: string
  /** D4 跨模型证据:同一修订技能产物在多模型上的任务执行结果 */
  crossModelResults: Array<{ model: string; results: Array<{ taskId: string; passed: boolean }> }>
}

let d3HarnessPromise: Promise<D3HarnessResult> | null = null

/**
 * harness 含 30 次真实模型调用(10 项配对任务 × 基线/修订后/跨模型三轮),promise 缓存跨用例共享(文件内串行,无并发竞争);
 * 首个触发者承担全量耗时——2026-12-08 任务集扩展(配对任务 6→10、新增采购比价/差旅预订/档案保管/公文模板四域)后调用量 18→30,触发用例超时统一重校准为 1200s(原 600s 口径)。
 */
function getD3Harness(): Promise<D3HarnessResult> {
  if (!d3HarnessPromise) d3HarnessPromise = runSkillImprovementHarness()
  return d3HarnessPromise
}

async function assertOllamaHasModel(): Promise<void> {
  const response = await fetch(OLLAMA_BASE + '/api/tags', { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error('Ollama 不可达: ' + response.status)
  const payload = (await response.json()) as { models?: Array<{ name?: string; model?: string }> }
  const names = new Set((payload.models ?? []).map(m => m.name ?? m.model).filter(Boolean))
  for (const model of [D3_MODEL, D4_MODEL]) {
    if (!names.has(model)) {
      throw new Error('Ollama 未安装模型 ' + model + ';可用: ' + [...names].join(', '))
    }
  }
}

/** 生产 LlmClient 单轮问答(inline config → Ollama 原生 /api/chat 路),技能正文作 system 上下文注入 */
async function askWithSkillBody(body: string, question: string, model: string = D3_MODEL): Promise<string> {
  const res = await LlmClient.getInstance().chat({
    model,
    temperature: 0,
    maxTokens: 300,
    config: {
      provider: 'openai',
      apiKey: 'ollama',
      apiBaseUrl: OLLAMA_BASE + '/v1',
      apiFlavor: 'ollama',
      contextWindow: 8192,
      timeoutMs: 120_000,
    },
    messages: [
      {
        role: 'system',
        content:
          '你是办公助理。只依据下面的技能内容回答,不要编造;回答必须逐字引用技能内容中的关键规定。若技能内容缺少答案,只回答「技能内容未提供」。' +
          '\n\n---\n' + body + '\n---',
      },
      { role: 'user', content: question },
    ],
  })
  if (!res.ok) throw new Error('配对实验 LLM 调用失败(model=' + model + '): ' + (res.error ?? 'unknown'))
  return res.content ?? ''
}

function scoreAnswer(answer: string, markers: string[]): boolean {
  const flat = answer.replace(/\s+/g, '')
  return markers.every(m => flat.includes(m.replace(/\s+/g, '')))
}

/**
 * D3 配对自改进实验(v1,确定性评分):
 * ① 基线技能夹具复制到临时目录,配对任务集(知识缺口任务)经 LlmClient 真实模型运行;
 * ② SkillEvolver.revise 按基线失败任务追加操作步骤,note 引用失败任务 id;
 * ③ 修订后技能重跑同一任务集,产出 pairs;
 * ④ 回读 frontmatter 验证版本递增与 note 引用失败证据;
 * ⑤ D4 跨模型:同一修订技能产物在第二模型上执行同一任务集,产出跨模型通过率证据。
 * 基线全过(知识缺口不成立)→ 显式抛错,不伪造配对证据。
 */
async function runSkillImprovementHarness(): Promise<D3HarnessResult> {
  await assertOllamaHasModel()
  const si = fixture.skillImprovement as {
    skillId: string
    pairedTasks: Array<{ id: string; question: string; fact: string; requiredMarkers: string[] }>
    thresholds: { minPairedTasks: number }
  }
  const tasks = si.pairedTasks
  if (tasks.length < si.thresholds.minPairedTasks) {
    throw new Error('D3 配对任务不足: ' + tasks.length + ' < ' + si.thresholds.minPairedTasks)
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'nw-d3-skill-'))
  try {
    const skillFile = path.join(dir, 'SKILL.md')
    copyFileSync(
      path.resolve(process.cwd(), 'benchmarks/learning-long-cycle/v1/skills', si.skillId, 'SKILL.md'),
      skillFile,
    )
    const before = parseFrontmatter(readFileSync(skillFile, 'utf-8'))
    // parseFrontmatter 一律返回字符串,revision 需显式数字化(与 SkillEvolver.read 同口径)
    const revisionBefore = before.meta.revision !== undefined ? Number(before.meta.revision) : Number.NaN

    // ① 基线:技能 v1(只有方向性提醒,缺精确时限)
    const baselinePassed: boolean[] = []
    for (const task of tasks) {
      const answer = await askWithSkillBody(before.body, task.question)
      baselinePassed.push(scoreAnswer(answer, task.requiredMarkers))
    }
    const failedTasks = tasks.filter((_, i) => !baselinePassed[i])
    if (failedTasks.length === 0) {
      throw new Error('D3 配对实验前提失效:基线全部通过,知识缺口不成立(检查技能夹具或模型)')
    }

    // ② 修订:失败任务对应操作步骤追加,note 引用失败任务 id(失败证据)
    const note =
      '基于配对基线失败任务(' + failedTasks.map(t => t.id).join(', ') +
      ')补充精确政策时限;失败证据来自 learning-long-cycle-v1 D3 配对运行。'
    const evolver = SkillEvolver.getInstance()
    const rev = evolver.revise(skillFile, failedTasks.map(t => t.fact), note, 'correction')
    if (!rev.ok) throw new Error('D3 技能修订失败: ' + (rev.error ?? 'unknown'))
    const after = parseFrontmatter(readFileSync(skillFile, 'utf-8'))
    const revisionAfter = after.meta.revision !== undefined ? Number(after.meta.revision) : Number.NaN
    const versionIncremented =
      Number.isFinite(revisionBefore) && Number.isFinite(revisionAfter) &&
      revisionAfter === revisionBefore + 1 && rev.revision === revisionAfter
    const revisions = Array.isArray(after.meta.revisions)
      ? (after.meta.revisions as Array<Record<string, unknown>>)
      : []
    const lastEntry = revisions[revisions.length - 1]
    const notePresent = !!lastEntry && typeof lastEntry.note === 'string' && lastEntry.note.length > 0
    const noteCitesFailureCase = notePresent && failedTasks.every(t => String(lastEntry.note).includes(t.id))

    // ③ 修订后技能重跑同一任务集
    const pairs: D3HarnessResult['pairs'] = []
    for (let i = 0; i < tasks.length; i++) {
      const answer = await askWithSkillBody(after.body, tasks[i].question)
      pairs.push({
        taskId: tasks[i].id,
        baselinePassed: baselinePassed[i],
        improvedPassed: scoreAnswer(answer, tasks[i].requiredMarkers),
      })
    }

    // ④ D4 跨模型:同一修订技能产物在第二模型上执行同一任务集
    const cm = fixture.crossModel as { models: string[] }
    if (!cm.models.includes(D3_MODEL) || !cm.models.includes(D4_MODEL)) {
      throw new Error('D4 契约模型与运行模型不一致: 契约=' + cm.models.join(',') + ' 运行=' + D3_MODEL + '/' + D4_MODEL)
    }
    const d4Results: Array<{ taskId: string; passed: boolean }> = []
    for (const task of tasks) {
      const answer = await askWithSkillBody(after.body, task.question, D4_MODEL)
      d4Results.push({ taskId: task.id, passed: scoreAnswer(answer, task.requiredMarkers) })
    }

    return {
      pairs,
      versionIncremented,
      notePresent,
      noteCitesFailureCase,
      baselinePassedCount: baselinePassed.filter(Boolean).length,
      failedTaskIds: failedTasks.map(t => t.id),
      revisionBefore,
      revisionAfter,
      model: D3_MODEL,
      crossModelResults: [
        { model: D3_MODEL, results: pairs.map(p => ({ taskId: p.taskId, passed: p.improvedPassed })) },
        { model: D4_MODEL, results: d4Results },
      ],
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
describe.skipIf(!LIVE)('D1 live:真实 Ollama 向量检索(NW_LIVE_OLLAMA=1)', () => {
  beforeEach(() => {
    ;(HermesMemory as any).instance = undefined
    ;(HermesAdapter as any).instance = undefined
    ;(MemoryVectorStore as any).instance = undefined
    ;(EmbeddingService as any).instance = undefined
    const memory = HermesMemory.getInstance()
    memory.clearAllMemories()
    for (const item of fixture.vectorRecall.corpus as Array<{ id: string; content: string }>) {
      memory.addExperienceMemory(item.content, undefined, item.id)
    }
    EmbeddingService.getInstance().setConfig({
      provider: 'ollama',
      baseUrl: OLLAMA_BASE,
      model: EMBED_MODEL,
    })
  }, 120_000)

  /** 跑一遍完整 D1:probe → 纯向量召回(测口径:minScore=-2 不过滤)→ 词面基线 → 规则判定 */
  async function runVectorRecallEvaluation() {
    const corpusSize: number = fixture.vectorRecall.corpus.length
    const memory = HermesMemory.getInstance()
    const adapter = HermesAdapter.getInstance()
    const queries = []
    for (const q of fixture.vectorRecall.queries as Array<{ id: string; text: string; targetId: string }>) {
      const vec = await adapter.recall(q.text, {
        topK: corpusSize,
        minScore: -2,
        useKeyword: false,
        useVector: true,
      })
      const lex = memory.retrieveRelevantMemories(q.text, corpusSize)
      queries.push({
        queryId: q.id,
        targetId: q.targetId,
        vectorIds: vec.map(m => m.id),
        lexicalIds: lex.map(m => m.id),
      })
    }
    const probeRaw = await EmbeddingService.getInstance().probe()
    const evidence: VectorRecallEvidence = {
      probe: {
        reachable: probeRaw.ok && probeRaw.reachable,
        realVectors: probeRaw.realVectors,
        meaningful: probeRaw.semanticCheck ? probeRaw.semanticCheck.meaningful : null,
        model: probeRaw.model,
        dimension: probeRaw.dimension,
      },
      queries,
      thresholds: fixture.vectorRecall.thresholds,
    }
    const result = evaluateVectorRecall(evidence)
    const consumption = verifyConsumptionThroughPrimitives()
    const failure = evaluateFailureFeedback(failureEvidence(consumption.observed))
    const harness = await getD3Harness()
    const improvement = evaluateSkillImprovement({
      pairs: harness.pairs,
      versionIncremented: harness.versionIncremented,
      notePresent: harness.notePresent,
      noteCitesFailureCase: harness.noteCitesFailureCase,
      thresholds: fixture.skillImprovement.thresholds,
    })
    const cross = evaluateCrossModel({
      models: harness.crossModelResults,
      thresholds: fixture.crossModel.thresholds,
    })
    const report = aggregateLongCycleAcceptance({
      benchmarkId: fixture.benchmarkId,
      dimensions: [result, failure, improvement, cross],
      caveats: [
        `证据来源:真实 Ollama(${EMBED_MODEL} @ ${OLLAMA_BASE})向量检索 + 夹具分类/信号(生产原语)。`,
        'D2 消费 v1 口径:失败信号进入学习证据链(轨迹观察账本 + 效果统计)即视为消费;提议/修订级行为变化由 D3 配对证据覆盖。',
        `D3 配对自改进 v1 口径:单模型(${harness.model})+ 固定任务集(2026-12-08 扩展:行政政策六域 + 采购比价/差旅预订/档案保管/公文模板四新域,共 10 项)+ 确定性评分;技能修订走生产 SkillEvolver.revise,配对证据由 live harness 采集;结论不外推到一般学习能力。`,
        `D4 跨模型 v1 口径:同一修订技能产物在 ${D3_MODEL} / ${D4_MODEL} 两模型上执行同一任务集并比较通过率;修订产物由 ${harness.model} 基线失败驱动并跨模型复用,固定任务集(10 项),不外推。`,
        '任务集 2026-12-08 扩展:D1 语料 12→16、改写查询 8→12、D3/D4 配对任务 6→10;判定规则与阈值不变,扩展前后均为窄任务集证据。',
      ],
    })
    return { evidence, result, report }
  }

  it('probe:真实向量且语义自检成立', async () => {
    const probe = await EmbeddingService.getInstance().probe()
    expect(probe.ok).toBe(true)
    expect(probe.realVectors).toBe(true)
    expect(probe.semanticCheck?.meaningful).toBe(true)
  }, 120_000)

  it('改写查询向量召回达标且显著优于词面基线', async () => {
    const { result, evidence } = await runVectorRecallEvaluation()
    if (result.verdict !== 'pass') {
      console.error(JSON.stringify(evidence.queries.map(q => ({
        queryId: q.queryId,
        targetId: q.targetId,
        vectorTop: q.vectorIds.slice(0, 5),
        lexicalTop: (q.lexicalIds ?? []).slice(0, 5),
      })), null, 2))
    }
    expect(result.verdict, result.reasons.join(';')).toBe('pass')
}, 1_200_000)

  it.skipIf(!EVIDENCE_OUT)('NW_LIVE_EVIDENCE_OUT 设置 → 验收证据 JSON 落盘', async () => {
    const { report } = await runVectorRecallEvaluation()
    const target = path.resolve(EVIDENCE_OUT)
    rmSync(target, { force: true })
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, JSON.stringify(report, null, 2) + '\n', 'utf-8')
    expect(existsSync(target)).toBe(true)
}, 1_200_000)
})

describe.skipIf(!LIVE)('D3 live:技能自改进配对证据(NW_LIVE_OLLAMA=1)', () => {
  it('基线知识缺口成立:技能 v1 下配对任务多数失败', async () => {
    const harness = await getD3Harness()
    expect(harness.baselinePassedCount, '基线通过数过高,知识缺口不成立').toBeLessThanOrEqual(2)
    expect(harness.failedTaskIds.length).toBeGreaterThanOrEqual(4)
  }, 1_200_000)

  it('修订产生版本递增且 note 引用失败任务证据', async () => {
    const harness = await getD3Harness()
    expect(harness.versionIncremented).toBe(true)
    expect(harness.notePresent).toBe(true)
    expect(harness.noteCitesFailureCase).toBe(true)
  }, 1_200_000)

  it('改进后通过率达标 → D3 判定 pass', async () => {
    const harness = await getD3Harness()
    const r = evaluateSkillImprovement({
      pairs: harness.pairs,
      versionIncremented: harness.versionIncremented,
      notePresent: harness.notePresent,
      noteCitesFailureCase: harness.noteCitesFailureCase,
      thresholds: fixture.skillImprovement.thresholds,
    })
    if (r.verdict !== 'pass') {
      console.error(JSON.stringify({
        model: harness.model,
        pairs: harness.pairs,
        checks: r.checks.map(c => ({ rule: c.rule, passed: c.passed, detail: c.detail })),
      }, null, 2))
    }
    expect(r.verdict, r.reasons.join(';')).toBe('pass')
  }, 1_200_000)
})

describe.skipIf(!LIVE)('D4 live:跨模型执行一致性(NW_LIVE_OLLAMA=1)', () => {
  it('两模型对修订后技能各完成同一任务集执行', async () => {
    const harness = await getD3Harness()
    expect(harness.crossModelResults).toHaveLength(2)
    const taskCount = (fixture.skillImprovement.pairedTasks as unknown[]).length
    for (const entry of harness.crossModelResults) {
      expect(entry.results).toHaveLength(taskCount)
    }
  }, 1_200_000)

  it('跨模型通过率差 ≤ 容忍 → D4 判定 pass', async () => {
    const harness = await getD3Harness()
    const r = evaluateCrossModel({
      models: harness.crossModelResults,
      thresholds: fixture.crossModel.thresholds,
    })
    if (r.verdict !== 'pass') {
      console.error(JSON.stringify({
        results: harness.crossModelResults,
        checks: r.checks.map(c => ({ rule: c.rule, passed: c.passed, detail: c.detail })),
      }, null, 2))
    }
    expect(r.verdict, r.reasons.join(';')).toBe('pass')
  }, 1_200_000)
})