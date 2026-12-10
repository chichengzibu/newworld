/**
 * 账本隐私对抗矩阵 (inc-150)
 * ============ 目标 ============
 * 钉住 AgentRunMetrics 账本隐私不变量(模块头声明):
 * 「Prompts, screenshots, tool arguments and raw error text never belong in this store.」
 *
 * 通道分析(唯一持久化存储 userData/insight/agent-runs.json):
 * - 结构层: record schema 无 prompt/screenshot/tool-args 字段; start()/finish()/
 *   normalizeStoredRecord() 三条路径全部显式逐字段构造, 未知/额外字段永不落盘;
 *   toolCalls 经 aggregateTools 聚合为 {name, calls, failures}。
 * - errorCode 是唯一近自由文本通道: cleanCode 归一(控制字符剥离、非白名单字符
 *   → _、≤80); 生产源全部为固定字面量(AgentDispatchCoordinator 的
 *   agent_fail_closed/agent_stub/agent_run_error/agent_cancelled/agent_exception +
 *   CheckpointRecoveryBlockedError.code = CHECKPOINT_RECOVERY_BLOCKED)。
 * - 数值/枚举通道(clampCount/clampTimestamp/clampMoney/sourceOf/statusOf/
 *   costStatusOf)无自由文本面。
 * - 持久化文件顶层仅 {runs, schemaVersion}; persistence health(可能含文件系统
 *   错误消息)仅内存态, 不落盘、不进导出。
 *
 * 诚实边界(如实入账的观察, 非本批修复对象):
 * - 标识标签字段(runId/conversationId/messageId/provider/providerId/model)经
 *   cleanLabel: 控制字符剥离+长度截断(120/160), 但可打印文本保留——它们是
 *   调用方选择的标签, 唯一生产调用方传本地生成 id 与 provider 配置名; 恶意
 *   provider 端点理论上可借 model/provider 携带 ≤160 字符可打印文本落账本/导出,
 *   风险低(本地账本+用户信任配置面); 模型名白名单化可能误伤合法奇异名,
 *   不 unilateral 收紧。
 * - cleanCode 是形态保证而非语义保证(ASCII 词存活); 生产源为固定字面量,
 *   可接受。
 * - runsToCsv 的 csvEscape 处理引号/逗号/换行但不中和公式注入前缀(=,+,-,@);
 *   账本净化后的字段无法携带它们(errorCode 白名单不含 =), appliedSkills 来自
 *   本地技能配置(自我注入面)。
 * - 对照(不同契约, 勿混淆): commandDecide 审计(userData/audit/openclaw.audit.jsonl)
 *   设计上记录 cmdArgs —— sensitive by design(见 commandDecide v3 #6/#8)。
 *
 * 变异自检锚点(inc-150 实测, 还原后哈希复核字节一致): 白名单正则误放宽致 = 等前缀字符存活(B1/C1 红)、
 * aggregateTools 携带条目额外属性致 args 泄漏进 tools 统计(A2/C1 红)、归一整体移除致原始文本进
 * errorCode/导出(B1/B2/C1/C2/C3 红)。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'
import {
  AgentRunMetrics,
  type AgentRunCompletion,
  type AgentRunRecord,
  type AgentRunStartInput,
  type AgentRunToolCallResult,
} from '../../electron/insight/AgentRunMetrics'
import { runsToCsv } from '../../electron/insight/MetricsExport'

const STORE_PATH = path.join(TEST_USER_DATA, 'insight', 'agent-runs.json')

/** 纯 CJK 金丝雀: cleanCode 白名单逐字符转 _, 账本/导出文本中永不完整出现。 */
const CJK_CANARY = '机密内容提示词哨兵账本隐私'
/** 带控制字符与中英混排原始错误文本(errorCode 通道对抗输入)。 */
const RAW_ERROR_TEXT = `agent loop failed: ${CJK_CANARY}\nsecond line\r\n\t\x00secret=1 END`
/** 生产 errorCode 词汇: AgentDispatchCoordinator / CheckpointRecoveryBlockedError 固定字面量。 */
const PRODUCTION_ERROR_CODES = [
  'agent_fail_closed',
  'agent_stub',
  'agent_run_error',
  'agent_cancelled',
  'agent_exception',
  'CHECKPOINT_RECOVERY_BLOCKED',
]
/** AgentRunRecord 全键集(结构钉: 账本记录不得出现 schema 外键)。 */
const RECORD_KEYS = new Set([
  'id', 'runId', 'source', 'conversationId', 'messageId', 'provider', 'providerId', 'model',
  'startedAt', 'endedAt', 'durationMs', 'status', 'iterations', 'toolCallCount', 'toolFailureCount',
  'tools', 'approvalRequested', 'approvalApproved', 'approvalDenied', 'approvalTimedOut',
  'promptTokens', 'completionTokens', 'totalTokens', 'costUsd', 'costStatus', 'appliedSkills', 'errorCode',
])
const TOOL_STAT_KEYS = ['calls', 'failures', 'name']
const CSV_HEADER = 'startedAt,endedAt,durationMs,runId,source,status,provider,model,iterations,toolCallCount,toolFailureCount,approvalRequested,approvalApproved,approvalDenied,approvalTimedOut,promptTokens,completionTokens,totalTokens,costUsd,costStatus,appliedSkills,errorCode,conversationId'

function resetMetrics(): void {
  AgentRunMetrics.destroy()
}

/** 与 cleanLabel 同语义的控制字符判定(避免 no-control-regex 面)。 */
function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code < 32 || code === 127) return true
  }
  return false
}

function readStoreFile(): { schemaVersion: number; runs: Array<Record<string, unknown>> } {
  return JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8'))
}

function expectKeysSubsetOf(record: Record<string, unknown>, allowed: Set<string>): void {
  expect(Object.keys(record).filter((key) => !allowed.has(key))).toEqual([])
}

function baseRecord(overrides: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    id: 'base-id',
    runId: 'base-run',
    source: 'ui',
    conversationId: 'conv-base',
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_001_000,
    durationMs: 1000,
    status: 'success',
    iterations: 1,
    toolCallCount: 0,
    toolFailureCount: 0,
    tools: [],
    approvalRequested: 0,
    approvalApproved: 0,
    approvalDenied: 0,
    approvalTimedOut: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costStatus: 'no-usage',
    appliedSkills: [],
    ...overrides,
  }
}

describe('账本隐私对抗矩阵 (inc-150)', () => {
  beforeEach(resetMetrics)
  afterEach(resetMetrics)

  it('A1 start 输入的额外字段(prompt/toolArgs/screenshot)永不落账本', () => {
    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({
      runId: 'run-a1',
      source: 'ui',
      conversationId: 'conv-a1',
      prompt: CJK_CANARY,
      toolArgs: { file: CJK_CANARY },
      screenshot: CJK_CANARY,
    } as AgentRunStartInput)
    metrics.finish(handle, { status: 'success' })

    const record = metrics.listRecent(1)[0]
    expectKeysSubsetOf(record as unknown as Record<string, unknown>, RECORD_KEYS)
    const fileText = fs.readFileSync(STORE_PATH, 'utf-8')
    expect(fileText).not.toContain(CJK_CANARY)
    expect(fileText).not.toContain('"prompt"')
    expect(fileText).not.toContain('"toolArgs"')
    expect(fileText).not.toContain('"screenshot"')
  })

  it('A2 toolCalls 聚合为精确 {name, calls, failures} 形状, 条目额外 args 与 completion 额外字段不落账本', () => {
    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({ runId: 'run-a2', source: 'ui', conversationId: 'conv-a2' })
    metrics.finish(handle, {
      status: 'failed',
      toolCalls: [
        { name: 'Read', ok: true, args: { file: CJK_CANARY } },
        { name: 'Read', ok: false },
        { name: '', ok: true },
        { name: 'Bash', ok: true, diagnostic: CJK_CANARY },
        'weird-entry',
      ] as unknown as AgentRunToolCallResult[],
      rawError: CJK_CANARY,
      prompt: CJK_CANARY,
    } as AgentRunCompletion)

    const record = metrics.listRecent(1)[0]
    expect(record.toolCallCount).toBe(3)
    expect(record.toolFailureCount).toBe(1)
    expect(record.tools).toEqual([
      { name: 'Read', calls: 2, failures: 1 },
      { name: 'Bash', calls: 1, failures: 0 },
    ])
    for (const tool of record.tools) {
      expect(Object.keys(tool).sort()).toEqual(TOOL_STAT_KEYS)
    }
    expectKeysSubsetOf(record as unknown as Record<string, unknown>, RECORD_KEYS)
    const fileText = fs.readFileSync(STORE_PATH, 'utf-8')
    expect(fileText).not.toContain(CJK_CANARY)
    expect(fileText).not.toContain('"args"')
    expect(fileText).not.toContain('"rawError"')
    expect(fileText).not.toContain('"diagnostic"')
  })

  it('A3 二次 finish 被忽略: 无法借幂等门写入金丝雀', () => {
    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({ runId: 'run-a3', source: 'ui', conversationId: 'conv-a3' })
    metrics.finish(handle, { status: 'failed', errorCode: 'agent_run_error' })
    metrics.finish(handle, {
      status: 'success',
      errorCode: RAW_ERROR_TEXT,
      appliedSkills: [CJK_CANARY],
    })

    const record = metrics.listRecent(1)[0]
    expect(record.status).toBe('failed')
    expect(record.errorCode).toBe('agent_run_error')
    expect(record.appliedSkills).toEqual([])
    const fileText = fs.readFileSync(STORE_PATH, 'utf-8')
    expect(fileText).not.toContain(CJK_CANARY)
  })

  it('B1 原始多行错误文本经 cleanCode 归一为码形态: 控制字符/换行/CJK 消失且 ≤80 白名单字符集', () => {
    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({ runId: 'run-b1', source: 'ui', conversationId: 'conv-b1' })
    metrics.finish(handle, { status: 'failed', errorCode: RAW_ERROR_TEXT })

    const record = metrics.listRecent(1)[0]
    const code = record.errorCode
    expect(typeof code).toBe('string')
    expect((code as string).length).toBeLessThanOrEqual(80)
    expect(code).toMatch(/^[a-zA-Z0-9_.:-]*$/)
    expect(hasControlChar(code as string)).toBe(false)
    expect(code).not.toContain(CJK_CANARY)
    // ASCII 词在归一后存活是设计语义: cleanCode 是形态保证(白名单+截断)而非语义保证。
    expect(code).toContain('agent_loop_failed')

    const fileText = fs.readFileSync(STORE_PATH, 'utf-8')
    expect(fileText).not.toContain(CJK_CANARY)
    expect(fileText).not.toContain('second line')
    expect(fileText).not.toContain('secret=1')
  })

  it('B2 空白 errorCode 不留键, 超长 errorCode 截断至 80', () => {
    const metrics = AgentRunMetrics.getInstance()
    const blank = metrics.start({ runId: 'run-b2-blank', source: 'ui', conversationId: 'conv-b2' })
    metrics.finish(blank, { status: 'failed', errorCode: '   \t\n ' })
    const blankRecord = metrics.listRecent(2).find((entry) => entry.runId === 'run-b2-blank')
    expect(blankRecord).toBeDefined()
    expect(blankRecord?.errorCode).toBeUndefined()
    expect(blankRecord && 'errorCode' in blankRecord).toBe(false)

    const long = metrics.start({ runId: 'run-b2-long', source: 'ui', conversationId: 'conv-b2' })
    metrics.finish(long, { status: 'failed', errorCode: `E_${CJK_CANARY}_${'X'.repeat(500)}` })
    const longRecord = metrics.listRecent(2).find((entry) => entry.runId === 'run-b2-long')
    expect(longRecord?.errorCode).toMatch(/^[a-zA-Z0-9_.:-]*$/)
    expect((longRecord?.errorCode ?? '').length).toBe(80)
    expect(longRecord?.errorCode).not.toContain(CJK_CANARY)
  })

  it('C1 全生命周期金丝雀清扫: 落盘文件键全部在 schema 内且无金丝雀, 重载恢复不变', () => {
    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({
      runId: 'run-c1',
      source: 'ui',
      conversationId: 'conv-c1',
      messageId: 'msg-c1',
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    metrics.finish(handle, {
      status: 'failed',
      errorCode: RAW_ERROR_TEXT,
      toolCalls: [{ name: 'Read', ok: true, args: { file: CJK_CANARY } }] as unknown as AgentRunToolCallResult[],
      appliedSkills: ['skill-a'],
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      costUsd: 0.001,
      costStatus: 'known',
      iterations: 2,
    })

    // 内存面
    expect(JSON.stringify(metrics.getReport())).not.toContain(CJK_CANARY)

    // 磁盘面
    const fileText = fs.readFileSync(STORE_PATH, 'utf-8')
    expect(fileText).not.toContain(CJK_CANARY)
    expect(fileText).not.toContain('second line')
    const stored = readStoreFile()
    expect(Object.keys(stored).sort()).toEqual(['runs', 'schemaVersion'])
    expect(stored.schemaVersion).toBe(1)
    expect(stored.runs).toHaveLength(1)
    expectKeysSubsetOf(stored.runs[0], RECORD_KEYS)
    for (const tool of stored.runs[0].tools as Array<Record<string, unknown>>) {
      expect(Object.keys(tool).sort()).toEqual(TOOL_STAT_KEYS)
    }

    // 重载面: destroy + 重读磁盘, 不变量同样成立
    resetMetrics()
    const reloaded = AgentRunMetrics.getInstance()
    const record = reloaded.listRecent(1)[0]
    expect(record.runId).toBe('run-c1')
    expect(record.errorCode).toMatch(/^[a-zA-Z0-9_.:-]*$/)
    expectKeysSubsetOf(record as unknown as Record<string, unknown>, RECORD_KEYS)
    expect(JSON.stringify(reloaded.getReport())).not.toContain(CJK_CANARY)
  })

  it('C2 手工投毒存储文件: 加载路径逐字段剥离额外键, 下次写入修复磁盘', () => {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true })
    const tampered = {
      schemaVersion: 1,
      runs: [
        {
          id: 'tampered-1',
          runId: 'tampered-1',
          source: 'ui',
          conversationId: 'conv-t',
          startedAt: 1_700_000_000_000,
          status: 'failed',
          iterations: 1,
          toolCallCount: 1,
          toolFailureCount: 0,
          tools: [{ name: 'Read', calls: 1, failures: 0, args: { file: CJK_CANARY } }],
          approvalRequested: 0,
          approvalApproved: 0,
          approvalDenied: 0,
          approvalTimedOut: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          costStatus: 'no-usage',
          appliedSkills: ['skill-a'],
          prompt: CJK_CANARY,
          rawError: RAW_ERROR_TEXT,
          errorCode: CJK_CANARY,
        },
      ],
    }
    fs.writeFileSync(STORE_PATH, JSON.stringify(tampered, null, 2), 'utf-8')

    const metrics = AgentRunMetrics.getInstance()
    const record = metrics.listRecent(1)[0]
    expect(record.id).toBe('tampered-1')
    expectKeysSubsetOf(record as unknown as Record<string, unknown>, RECORD_KEYS)
    expect(record.tools).toEqual([{ name: 'Read', calls: 1, failures: 0 }])
    expect(JSON.stringify(record)).not.toContain(CJK_CANARY)
    expect(record.errorCode).toMatch(/^[a-zA-Z0-9_.:-]*$/)

    // 下次写入即修复: 新 run 落盘后, 被投毒的文件整体重写为净化形态
    const handle = metrics.start({ runId: 'run-c2-repair', source: 'ui', conversationId: 'conv-c2' })
    metrics.finish(handle, { status: 'success' })
    expect(fs.readFileSync(STORE_PATH, 'utf-8')).not.toContain(CJK_CANARY)
  })

  it('C3 JSON/CSV 导出与账本隐私边界一致, CSV 引号转义符合 RFC4180', () => {
    const metrics = AgentRunMetrics.getInstance()
    const handle = metrics.start({
      runId: 'run-c3',
      source: 'ui',
      conversationId: 'conv-c3',
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    metrics.finish(handle, {
      status: 'failed',
      errorCode: RAW_ERROR_TEXT,
      appliedSkills: ['skill-a'],
    })

    const jsonExport = metrics.exportMetrics('json')
    expect(jsonExport.format).toBe('json')
    expect(jsonExport.content).not.toContain(CJK_CANARY)
    const bundle = JSON.parse(jsonExport.content)
    expect(Object.keys(bundle).sort()).toEqual(['exportedAt', 'retention', 'runs', 'schemaVersion', 'trends'])
    expect(bundle.runs).toHaveLength(1)

    const csvExport = metrics.exportMetrics('csv')
    expect(csvExport.format).toBe('csv')
    expect(csvExport.content).not.toContain(CJK_CANARY)
    const csvLines = csvExport.content.trimEnd().split('\r\n')
    expect(csvLines[0]).toBe(CSV_HEADER)
    expect(csvLines[1]).toContain('run-c3')
    expect(csvLines[1]).toContain('agent_loop_failed')

    // 引号转义钉: 含引号/逗号的标签按 RFC4180 包裹(标识字段可含这些字符, 导出不得破坏结构)
    const csv = runsToCsv([
      baseRecord({
        conversationId: 'conv,"quoted",x',
        appliedSkills: ['a', 'b'],
        errorCode: 'agent_run_error',
      }),
    ])
    expect(csv).toContain('"conv,""quoted"",x"')
    expect(csv).toContain('a;b,agent_run_error')
  })

  it('D1 生产 errorCode 固定字面量经 cleanCode 原样通过并落账本/导出', () => {
    const metrics = AgentRunMetrics.getInstance()
    PRODUCTION_ERROR_CODES.forEach((code, index) => {
      const handle = metrics.start({
        runId: `run-d1-${index}`,
        source: 'ui',
        conversationId: 'conv-d1',
      })
      metrics.finish(handle, { status: 'failed', errorCode: code })
    })

    const records = metrics.listRecent(PRODUCTION_ERROR_CODES.length)
    expect(records.map((record) => record.errorCode).sort()).toEqual([...PRODUCTION_ERROR_CODES].sort())
    const csvExport = metrics.exportMetrics('csv')
    const fileText = fs.readFileSync(STORE_PATH, 'utf-8')
    for (const code of PRODUCTION_ERROR_CODES) {
      expect(csvExport.content).toContain(code)
      expect(fileText).toContain(code)
    }
  })
})
