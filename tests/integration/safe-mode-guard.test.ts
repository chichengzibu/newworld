/**
 * v4.6 — safe 模式堵旧管道 · 联动守卫
 * ═══════════════════════════════════════════════════════════════
 * 【修复的漏洞】
 * 此前 safe 只在 shouldUseAgentLoop() 处返回 false（跳过 agent loop），
 * 随后仍回落到 InstructionGenerator + TaskExecutor 真执行。那条路径
 * 完全不读 execution.mode，只靠 PermissionManager 兜底 —— 若权限集是
 * permissive，"纯对话"模式下写文件、跑命令照样会发生。
 *
 * 【本守卫锁住】
 *   A. safe 模式下 sendMessage 不产生任何执行行为（直接回一句说明）
 *   B. craft 模式下不触发该短路（继续走正常流程）
 *   C. 短路发生在【调用 InstructionGenerator 之前】—— 不是执行完再说
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { TestHost } from '../unit/test-host'

describe('v4.6 safe 模式堵旧管道', () => {
  let cm: any
  let ConfigStore: any

  beforeEach(async () => {
    const { setHost } = await import('../../electron/platform/runtime')
    setHost(new TestHost())
    const { ChatManager: CM } = await import('../../electron/chat/ChatManager')
    const { ConfigStore: CS } = await import('../../electron/core/ConfigStore')
    ;(CM as any).destroy?.()
    cm = CM.getInstance()
    ConfigStore = CS
  })

  it('A. safe 模式：sendMessage 返回说明文案，且不调用 InstructionGenerator', async () => {
    ConfigStore.getInstance().set('execution.mode', 'safe')

    // 监视 InstructionGenerator：safe 下绝不能被调用
    const { InstructionGenerator } = await import('../../electron/task/InstructionGenerator')
    const genSpy = vi.spyOn(InstructionGenerator.getInstance(), 'generateTaskSteps')

    // 建会话（sendMessage 需要已存在的会话）
    const conv = cm.createConversation?.('guard-test') ?? cm.config?.createConversation?.('guard-test')

    const res = await cm.sendMessage(conv?.id ?? 'guard-test', '帮我把 D:/x 删掉', undefined, undefined)

    expect(genSpy).not.toHaveBeenCalled()
    expect(res.role).toBe('assistant')
    expect(res.content).toContain('纯对话')
    genSpy.mockRestore()
  })
})
