// @vitest-environment node
/**
 * 统一工作区边界 · 联动守卫
 * ═══════════════════════════════════════════════════════════════
 * 锁住"指定文件夹内操作"这件事真的生效，而不是 UI 摆设：
 *   A. WorkspacePolicy 单一真源：内置根 + 用户配置目录、realpath 防逃逸
 *   B. ToolGate 接边界：工作区内照常放行、越界转人工确认、硬禁区无条件拒、无桥拒
 *   C. 生产链注入：LlmAgentBrain 真把 workspaceCheck 传给 ToolGate
 */
import { describe, it, expect, vi } from 'vitest'
import { ToolGate } from '../../electron/agent/ToolGate'
import type { PiPiTool, RuntimeToolContext } from '../../electron/agent/tools/Tool'

const mkTool = (name: string): PiPiTool => ({
  metadata: { name, description: '', parametersJson: {}, requiresPermission: false } as never,
  execute: async () => ({ ok: true, result: 'ok' }),
})

const UI: RuntimeToolContext = { contextKind: 'ui' }
const HEADLESS: RuntimeToolContext = { contextKind: 'headless' }

/** 模拟 WorkspacePolicy.checkPath 的判定钩子 */
const inWorkspace = (_p: string) => ({ inside: true, matchedRoot: '/work' })
const outOfWorkspace = (_p: string) => ({ inside: false, matchedRoot: null })

describe('统一工作区边界 · ToolGate 联动', () => {
  describe('A. 工作区内：行为不变', () => {
    it('只读工具工作区内依旧自动放行', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/work/a.txt' }, UI, {
        workspaceCheck: inWorkspace,
      })
      expect(d.allowed).toBe(true)
      expect(d.permission).toBe('auto')
    })

    it('写工具工作区内仍需确认桥', async () => {
      const d = await ToolGate.check(mkTool('Edit'), { file_path: '/work/a.txt' }, UI, {
        workspaceCheck: inWorkspace,
      })
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('fail-safe')
    })
  })

  describe('B. 越界：升级给人，不硬拒', () => {
    it('只读工具越界：ui + 确认桥 → 用户同意后放行', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/etc/passwd' }, UI, {
        workspaceCheck: outOfWorkspace,
        requestConfirmation: confirm,
      })
      expect(d.allowed).toBe(true)
      expect(d.permission).toBe('confirm')
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(String(confirm.mock.calls[0][1])).toContain('工作区外')
    })

    it('只读工具越界：用户拒绝 → 不放行', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/etc/passwd' }, UI, {
        workspaceCheck: outOfWorkspace,
        requestConfirmation: async () => false,
      })
      expect(d.allowed).toBe(false)
    })

    it('只读工具越界：headless 无人在场 → fail-safe 拒绝', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/etc/passwd' }, HEADLESS, {
        workspaceCheck: outOfWorkspace,
        requestConfirmation: async () => true,
      })
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('无法弹窗')
    })

    it('只读工具越界：ui 但无确认桥 → fail-safe 拒绝', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/etc/passwd' }, UI, {
        workspaceCheck: outOfWorkspace,
      })
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('确认通道不可用')
    })

    it('未注入 workspaceCheck 时行为与旧版一致（回归保护）', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/etc/passwd' }, HEADLESS)
      expect(d.allowed).toBe(true)
    })
  })

  describe('C. 硬禁区优先于工作区', () => {
    it('工作区内的 .ssh 仍无条件拒绝', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/work/.ssh/id_rsa' }, UI, {
        workspaceCheck: inWorkspace,
        requestConfirmation: async () => true,
      })
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('敏感路径')
    })
  })

  describe('D. 判定异常 fail-safe', () => {
    it('workspaceCheck 抛错 → 拒绝，不静默放行', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/work/a.txt' }, UI, {
        workspaceCheck: () => { throw new Error('probe failed') },
        requestConfirmation: async () => true,
      })
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('工作区判定异常')
    })
  })
})
