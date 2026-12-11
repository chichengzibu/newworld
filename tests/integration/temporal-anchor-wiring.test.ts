// @vitest-environment node
/**
 * 时间锚点接线测试(inc-229) —— LlmAgentBrain 系统提示注入。
 *
 * 守的是: brain.run 的 LLM 请求系统消息含时间上下文段(模型获得时间换算基准,
 * memory_search 时间窗/referenceDate 等时间能力在模型侧可用)。
 * 最小 harness 与 agent-brain-poc 同源: mock LlmClient.streamChat 捕获请求,
 * test-host 提供 userData 隔离, 确认桥放行 RBAC。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { TEST_USER_DATA } from '../unit/test-host'
import { LlmAgentBrain } from '../../electron/agent/LlmAgentBrain'
import { LlmClient } from '../../electron/llm/LlmClient'
import { activatePermissiveForTest } from '../unit/auto-confirm'

// 路径一致性依赖 test-host 副作用(userData → TestHost 目录), 显式引用防 tree-shake 移除
void TEST_USER_DATA

beforeEach(() => {
  activatePermissiveForTest()
})

describe('LlmAgentBrain 时间锚点注入', () => {
  it('run 的 LLM 请求系统消息含时间上下文段', async () => {
    let captured: { messages?: Array<{ role: string; content: string }> } | null = null
    const mockStream = async function* (this: LlmClient, req: any, _signal?: AbortSignal) {
      captured = req
      const text = 'OK'
      yield { type: 'content', delta: text, accumulated: text, provider: 'openai-compatible', model: 'm' } as any
      yield { type: 'done', provider: 'openai-compatible', model: 'm' } as any
    }
    const origStream = LlmClient.prototype.streamChat
    // @ts-ignore 替换方法(与 agent-brain-poc 同手法)
    LlmClient.prototype.streamChat = mockStream
    try {
      const brain = LlmAgentBrain.getInstance()
      const result = await brain.run('你好', {
        provider: 'openai-compatible',
        model: 'm',
        tools: [],
        maxIterations: 2,
      })
      expect(result.content).toBe('OK')
      expect(captured).toBeTruthy()
      const sys = captured!.messages!.find((m) => m.role === 'system')
      expect(sys).toBeTruthy()
      expect(sys!.content).toContain('## 时间上下文')
      expect(sys!.content).toContain('当前时间:')
      expect(sys!.content).toContain('epoch ms')
      expect(sys!.content).toContain('以此时刻为基准换算')
    } finally {
      // @ts-ignore 还原
      LlmClient.prototype.streamChat = origStream
    }
  }, 30000)
})
