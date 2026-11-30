/**
 * 工作区边界生产链守卫
 * ═══════════════════════════════════════════════════════════════
 * 防止"边界逻辑写好了但没接进生产链"——这是本项目反复出现的问题
 * （见 memory-reaches-llm.test.ts / capability-wiring-guard.test.ts）。
 *
 * 这里直接验证 LlmAgentBrain 源码里的注入点存在：
 *   · ToolGate.check 的 hooks 里有 workspaceCheck
 *   · workspaceCheck 真调 WorkspacePolicy.checkPath（单一真源，不是另写一套）
 * 若有人重构时删掉注入，本测试立刻红。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const brainSrc = readFileSync(resolve(__dirname, '../../electron/agent/LlmAgentBrain.ts'), 'utf8')
const gateSrc = readFileSync(resolve(__dirname, '../../electron/agent/ToolGate.ts'), 'utf8')

describe('工作区边界 · 生产链接线守卫', () => {
  it('LlmAgentBrain 真的把 workspaceCheck 注入 ToolGate', () => {
    expect(brainSrc).toMatch(/ToolGate\.check\(/)
    expect(brainSrc).toMatch(/workspaceCheck:\s*\(/)
  })

  it('注入的 workspaceCheck 调的是 WorkspacePolicy.checkPath，不是另写一套', () => {
    expect(brainSrc).toMatch(/WorkspacePolicy\.getInstance\(\)\.checkPath\(/)
  })

  it('ToolGate 真消费 workspaceCheck（不是只有接口声明）', () => {
    expect(gateSrc).toMatch(/hooks\?\.workspaceCheck/)
    expect(gateSrc).toMatch(/outsideWorkspace/)
  })

  it('越界走确认桥而非硬放行', () => {
    expect(gateSrc).toMatch(/permission === 'auto' && !outsideWorkspace/)
  })
})
