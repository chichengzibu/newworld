/**
 * v4.8 收敛守卫 · 只允许存在一套 AgentBrain
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这条守卫】
 * 此前存在两套并行 brain：
 *   ① AgentBrainImpl  —— 纯 stub，think 只回"未接入真实模型"占位文案
 *   ② LlmAgentBrain   —— 真实 tool loop
 * main.ts 先注册 ①、再注册 ②，而 registerAgent 是直接赋值 →
 * ① 从未生效，是纯死代码。但它同时把 4 个配套模块（AgentConfig /
 * AgentLogger / AgentMetrics / AgentEventBus）和 6 个类型养活着，
 * 让整个 agent 目录看起来比实际复杂得多。
 *
 * 删除后，如果有人再引入 "stub brain 兜底"，下面这些断言会红。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'

const root = resolve(__dirname, '../..')
const agentDir = join(root, 'electron/agent')

describe('v4.8 收敛守卫：只有一套 brain', () => {
  it('AgentBrain.ts 已删除（不再有 stub 实现）', () => {
    expect(existsSync(join(agentDir, 'AgentBrain.ts'))).toBe(false)
  })

  it('agent 目录里没有第二个 *Brain 实现（除 LlmAgentBrain / SubtaskOrchestrator）', () => {
    const brains = readdirSync(agentDir)
      .filter((f) => /Brain.*\.ts$/.test(f))
      .filter((f) => f !== 'LlmAgentBrain.ts')
    expect(brains).toEqual([])
  })

  it('main.ts 只注册一次 agent，且注册的是 LlmAgentBrain', () => {
    const src = readFileSync(join(root, 'electron/main.ts'), 'utf8')
    const calls = src.match(/registerAgent\(/g) ?? []
    expect(calls.length).toBe(1)
    expect(src).toMatch(/registerAgent\(LlmAgentBrain\.getInstance\(\)\)/)
  })

  it('main.ts 不再 import 已删除的 AgentBrain', () => {
    const src = readFileSync(join(root, 'electron/main.ts'), 'utf8')
    expect(src).not.toMatch(/^import .*from '\.\/agent\/AgentBrain'/m)
    // 代码里不再有对 AgentBrainImpl 的引用（注释里提到历史是允许的）
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/AgentBrainImpl/)
  })

  it('孤儿配套模块已清理（AgentConfig/AgentLogger/AgentMetrics/AgentEventBus）', () => {
    for (const f of ['AgentConfig.ts', 'AgentLogger.ts', 'AgentMetrics.ts', 'AgentEventBus.ts']) {
      expect(existsSync(join(agentDir, f))).toBe(false)
    }
  })

  it('AgentTypes 只保留 ToolMetadata（其余类型随 stub 一起清掉）', () => {
    const src = readFileSync(join(agentDir, 'AgentTypes.ts'), 'utf8')
    const exported = src.match(/export interface (\w+)/g) ?? []
    expect(exported).toEqual(['export interface ToolMetadata'])
  })

  it('ComputerUseHandler 不再依赖 stub brain', () => {
    const src = readFileSync(join(root, 'electron/computeruse/ComputerUseHandler.ts'), 'utf8')
    // 只看代码：import 与调用，不管注释里对历史的说明
    expect(src).not.toMatch(/^import .*AgentBrain/m)
    expect(src).not.toMatch(/this\.brain\.think/)
  })

  it('D3RemoteCommand 不再依赖 stub brain', () => {
    const src = readFileSync(join(root, 'electron/skill/builtin/D3RemoteCommand.ts'), 'utf8')
    expect(src).not.toMatch(/^import .*AgentBrain/m)
    expect(src).not.toMatch(/brain\.think/)
  })
})
