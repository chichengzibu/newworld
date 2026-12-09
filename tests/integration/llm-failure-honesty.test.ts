/**
 * New World — 无模型时的兜底诚实性（v4.8 从 AgentBrainImpl 迁移到 LlmAgentBrain）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么这条值得单独钉】
 * v4.8 删除了 AgentBrainImpl（纯 stub，其注册总被 LlmAgentBrain 覆盖）。
 * 删掉之后，"没配模型 / 模型调用失败"时用户看到的唯一回复，就是
 * LlmAgentBrain.think() 的 catch 分支。
 *
 * 而旧回复是 `[LlmAgentBrain error] xxx` —— 用户看不懂那是什么，
 * 也不知道该做什么。这属于本项目最在意的缺陷:「看起来在工作，其实没有」。
 *
 * 本测试锁住 catch 分支必须：
 *   ① 明说"没有真正处理你的请求"
 *   ② 给出可操作下一步（服务地址、模型名、凭据）
 *   ③ 带 stub 标记，让会话层能把它标成占位答复
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { LlmAgentBrain } from '../../electron/agent/LlmAgentBrain'

describe('v4.8 无模型时的兜底必须诚实', () => {
  /** 让 run() 必然抛错：把内部 runs 用坏配置驱动，或直接打桩 */
  function brainThatThrows(): LlmAgentBrain {
    const brain = LlmAgentBrain.getInstance()
    // 直接替换 run，模拟"没有可用 provider"这条真实失败路径
    ;(brain as unknown as { run: () => Promise<never> }).run = async () => {
      throw new Error('no LLM provider configured')
    }
    return brain
  }

  it('回复正文要明说「没有真正处理」,不能看起来像正常答复', async () => {
    const d = await brainThatThrows().think({ content: '帮我把桌面 PDF 归档', conversationId: 'c1' } as never)
    const payload = d.payload as { text: string; stub?: boolean }

    expect(typeof payload.text).toBe('string')
    expect(payload.text).toContain('没有真正处理')
    // 旧文案是 `[LlmAgentBrain error] ...`，用户看不懂
    expect(payload.text).not.toMatch(/^\[LlmAgentBrain error\]/)
  })

  it('要给出可操作的下一步，并说明本地回环端点可无密钥', async () => {
    const d = await brainThatThrows().think({ content: '你好', conversationId: 'c2' } as never)
    const payload = d.payload as { text: string }
    expect(payload.text).toMatch(/模型管理|API Key|provider/i)
    expect(payload.text).toMatch(/服务地址|模型名/)
    expect(payload.text).toMatch(/本机|回环|OpenAI-compatible/i)
  })

  it('带 stub 标记 —— 让会话层能把它标成「占位答复」而不是正常消息', async () => {
    const d = await brainThatThrows().think({ content: '你好', conversationId: 'c3' } as never)
    expect((d.payload as { stub?: boolean }).stub).toBe(true)
  })

  it('失败原因如实透传，不吞掉', async () => {
    const d = await brainThatThrows().think({ content: '你好', conversationId: 'c4' } as never)
    expect((d.payload as { text: string }).text).toContain('no LLM provider configured')
  })
})
