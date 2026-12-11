// @vitest-environment node
/**
 * New World - ToolGate 权限门测试 (M2-B)
 *
 * 【安全边界,密集覆盖】
 * 这个门挡住的是"本地模型静默改掉用户文件"。任何一条断言变红,
 * 都意味着安全洞重新打开 —— 所以覆盖必须穷举,包括看起来绕的路径。
 *
 * 核心原则(fail-safe):
 *   - 拿不准 → 拒绝
 *   - 没人在场 → 拒绝
 *   - 没接确认桥 → 拒绝
 *   - 确认桥崩了 → 拒绝
 * 只有明确 auto 的只读操作才放行。
 */
import { describe, it, expect, vi } from 'vitest'
import { ToolGate } from '../../electron/agent/ToolGate'
import type { PiPiTool, RuntimeToolContext } from '../../electron/agent/tools/Tool'

const mkTool = (name: string, requiresPermission = false, extra: Record<string, unknown> = {}): PiPiTool => ({
  metadata: { name, description: '', parametersJson: {}, requiresPermission, ...extra } as never,
  execute: async () => ({ ok: true, result: 'ok' }),
})

const UI: RuntimeToolContext = { contextKind: 'ui' }
const HEADLESS: RuntimeToolContext = { contextKind: 'headless' }

describe('ToolGate 权限门', () => {
  describe('1. 只读工具自动放行', () => {
    it.each(['Read', 'Glob', 'Grep'])('%s 无需确认直接放行', async (name) => {
      const d = await ToolGate.check(mkTool(name), {}, UI)
      expect(d.allowed).toBe(true)
      expect(d.permission).toBe('auto')
    })

    it('只读工具即便没有确认桥也放行', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/tmp/x' }, HEADLESS)
      expect(d.allowed).toBe(true)
    })
  })

  describe('2. 核心安全洞:EditTool 写文件必须确认', () => {
    it('requiresPermission:true 的工具在无确认桥时被拒绝', async () => {
      // 修复前: EditTool 直接写文件,零检查。这是本门存在的全部理由。
      const d = await ToolGate.check(mkTool('Edit', true), { file_path: '/tmp/a.txt' }, UI)
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('fail-safe')
    })

    it('headless 上下文一律拒绝 —— 不因为"没人在"就默认同意', async () => {
      const d = await ToolGate.check(
        mkTool('Edit', true), { file_path: '/tmp/a.txt' }, HEADLESS,
        { requestConfirmation: async () => true },   // 故意提供桥,验证 contextKind 才是决定因素
      )
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('无法弹窗')
    })

    it('用户确认后放行', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      const d = await ToolGate.check(mkTool('Edit', true), { file_path: '/tmp/a.txt' }, UI, { requestConfirmation: confirm })
      expect(d.allowed).toBe(true)
      expect(confirm).toHaveBeenCalledTimes(1)
    })

    it('用户拒绝则不放行', async () => {
      const d = await ToolGate.check(
        mkTool('Edit', true), { file_path: '/tmp/a.txt' }, UI,
        { requestConfirmation: async () => false },
      )
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('用户拒绝')
    })

    it('确认桥抛异常 → 拒绝(fail-safe)', async () => {
      const d = await ToolGate.check(
        mkTool('Edit', true), { file_path: '/tmp/a.txt' }, UI,
        { requestConfirmation: async () => { throw new Error('bridge down') } },
      )
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('fail-safe')
    })

    it('确认提示里包含目标路径 —— 用户得知道要改什么', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(
        mkTool('Edit', true), { file_path: '/important/notes.md' }, UI,
        { requestConfirmation: confirm },
      )
      expect(confirm.mock.calls[0][1]).toContain('/important/notes.md')
    })
  })

  describe('2b. 工具专属审批预览与一次性凭证', () => {
    it('确认前生成窗口绑定预览，确认后把上下文放进一次性 grant', async () => {
      const preparePermission = vi.fn(async () => ({
        prompt: '目标窗口：Notepad / Notes',
        approvalContext: { planId: 'plan-1' },
      }))
      const tool = {
        ...mkTool('computer_use', true),
        preparePermission,
      }
      const confirm = vi.fn().mockResolvedValue(true)
      const d = await ToolGate.check(tool, { action: 'click' }, UI, {
        requestConfirmation: confirm,
      })
      expect(preparePermission).toHaveBeenCalledTimes(1)
      expect(confirm.mock.calls[0][1]).toContain('目标窗口')
      expect(d.allowed).toBe(true)
      expect(d.approvalGrant).toMatchObject({
        toolName: 'computer_use',
        context: { planId: 'plan-1' },
      })
    })

    it('headless 不执行确认预览，也不会产生 grant', async () => {
      const preparePermission = vi.fn(async () => ({
        prompt: 'should not run',
        approvalContext: { planId: 'plan-1' },
      }))
      const d = await ToolGate.check(
        { ...mkTool('computer_use', true), preparePermission },
        { action: 'click' },
        HEADLESS,
        { requestConfirmation: async () => true },
      )
      expect(d.allowed).toBe(false)
      expect(d.approvalGrant).toBeUndefined()
      expect(preparePermission).not.toHaveBeenCalled()
    })
  })

  describe('3. 敏感路径硬拒 —— 即使用户点了确认', () => {
    it.each([
      ['~/.ssh/id_rsa', '/home/u/.ssh/id_rsa'],
      ['aws 凭据', '/home/u/.aws/credentials'],
      ['gnupg', '/home/u/.gnupg/secring.gpg'],
      ['Windows System32', 'C:/Windows/System32/config'],
      ['.env 文件', '/proj/.env'],
      ['pem 证书', '/certs/server.pem'],
      ['key 文件', '/certs/server.key'],
    ])('%s 一律 deny', async (_label, p) => {
      const d = await ToolGate.check(
        mkTool('Edit', true), { file_path: p }, UI,
        { requestConfirmation: async () => true },   // 即使用户点确认也拦
      )
      expect(d.allowed).toBe(false)
      expect(d.permission).toBe('deny')
    })

    it('普通路径不被误伤', async () => {
      const d = await ToolGate.check(
        mkTool('Edit', true), { file_path: '/tmp/project/src/index.ts' }, UI,
        { requestConfirmation: async () => true },
      )
      expect(d.allowed).toBe(true)
    })

    it('Bash 的危险命令参数也被路径规则拦下(rm -rf ~/.ssh)', async () => {
      const d = await ToolGate.check(
        mkTool('Bash'), { command: 'rm', args: ['-rf', '/home/u/.ssh'] }, UI,
        { requestConfirmation: async () => true },
      )
      expect(d.allowed).toBe(false)
    })
  })

  /**
   * 【M4-D】内置工具的档位必须与 ToolGate 的档位表一致。
   *
   * 【为什么需要这条用例】
   * ToolGate 的兜底是「未登记 → confirm」。这对陌生工具是对的(保守),
   * 但对**本项目的内置只读工具**是个陷阱:
   *   新增一个只读工具 → metadata.requiresPermission=false →
   *   但没在 DEFAULT_PERMISSIONS 登记 → 静默变成 confirm →
   *   headless 场景直接被拒,UI 场景每次调用都弹确认框。
   *
   * 真实案例:load_skill(M4-A 新增)漏登记 → 「技能被应用」这件事在数据里
   * 根本不存在 —— M4-D 的整个信号源是空的。
   *
   * 本用例把「漏登记」从静默陷阱变成红灯。
   */
  describe('5. 内置工具档位与声明一致', () => {
    it('声明 requiresPermission=false 的内置工具,实际档位必须是 auto', async () => {
      const { BUILTIN_TOOLS } = await import('../../electron/agent/tools')
      const readOnly = BUILTIN_TOOLS.filter(t => t.metadata.requiresPermission === false)
      expect(readOnly.length).toBeGreaterThan(0)
      for (const tool of readOnly) {
        const d = await ToolGate.check(tool, {}, UI)
        expect(
          d.permission,
          `内置只读工具 ${tool.metadata.name} 未在 ToolGate 档位表登记 —— ` +
          `实际档位 ${d.permission},会导致 headless 被拒 / UI 每次弹确认框`,
        ).toBe('auto')
      }
    })

    it('声明 requiresPermission=true 的内置工具,实际档位必须是 confirm', async () => {
      const { BUILTIN_TOOLS } = await import('../../electron/agent/tools')
      for (const tool of BUILTIN_TOOLS.filter(t => t.metadata.requiresPermission === true)) {
        const d = await ToolGate.check(tool, {}, UI)
        expect(d.permission, `内置工具 ${tool.metadata.name} 的档位应至少为 confirm`).not.toBe('auto')
      }
    })
  })

  describe('4. 未知工具默认保守', () => {
    it('未在白名单内的工具默认按 confirm 处理', async () => {
      const d = await ToolGate.check(mkTool('SomeNewDangerousTool'), {}, UI)
      expect(d.allowed).toBe(false)
      // 没有确认桥 → 拒绝,而不是"不认识就放行"
    })

    it('工具显式标记 deny 时直接拒绝(即使确认桥说行)', async () => {
      const d = await ToolGate.check(
        mkTool('Whatever', false, { deny: true }), {}, UI,
        { requestConfirmation: async () => true },
      )
      expect(d.allowed).toBe(false)
    })
  })

  describe('5. 参数名兼容', () => {
    it.each(['file_path', 'path', 'filePath', 'target', 'dest'])('能从 %s 提取路径', async (key) => {
      const d = await ToolGate.check(
        mkTool('Edit', true), { [key]: '/home/u/.ssh/id_rsa' }, UI,
        { requestConfirmation: async () => true },
      )
      expect(d.allowed).toBe(false)
    })

    it('args 里没有路径时不崩溃', async () => {
      const d = await ToolGate.check(mkTool('Edit', true), { foo: 1 }, UI)
      expect(typeof d.allowed).toBe('boolean')
    })
  })

  describe('6. 批量判定', () => {
    it('checkAll 逐个判定并保持顺序', async () => {
      const ds = await ToolGate.checkAll([
        { tool: mkTool('Read'), args: {} },
        { tool: mkTool('Edit', true), args: { file_path: '/tmp/x' } },
        { tool: mkTool('Glob'), args: {} },
      ], UI)
      expect(ds).toHaveLength(3)
      expect(ds[0].allowed).toBe(true)
      expect(ds[1].allowed).toBe(false)
      expect(ds[2].allowed).toBe(true)
    })
  })

  describe('7. RBAC 能力级拦截（v4.8，用户权限集真正生效）', () => {
    it('RBAC 拒绝时，即使工具档位是 auto 也拦下（安全模式 shell=none）', async () => {
      // Bash 档位是 auto + DELEGATED，但用户在权限管理里关了 shell → 必须拒绝
      const d = await ToolGate.check(mkTool('Bash'), { command: 'echo hi' }, UI, {
        rbacCheck: () => ({ allowed: false, reason: 'shell 操作已被禁用' }),
        requestConfirmation: async () => true,
      })
      expect(d.allowed).toBe(false)
      expect(d.permission).toBe('deny')
      expect(d.reason).toContain('权限集已禁止')
    })

    it('RBAC 拒绝只读工具也生效', async () => {
      const d = await ToolGate.check(mkTool('Read'), { file_path: '/tmp/x' }, UI, {
        rbacCheck: () => ({ allowed: false, reason: 'filesystem 操作已被禁用' }),
      })
      expect(d.allowed).toBe(false)
      expect(d.permission).toBe('deny')
    })

    it('RBAC 返回 null（未配置/配置不可用）→ 交回原档位判定', async () => {
      const d = await ToolGate.check(mkTool('Read'), {}, UI, { rbacCheck: () => null })
      expect(d.allowed).toBe(true)
      expect(d.permission).toBe('auto')
    })

    it('RBAC 允许 → 走原档位判定（Edit 仍需确认）', async () => {
      const d = await ToolGate.check(mkTool('Edit', true), { file_path: '/tmp/x' }, UI, {
        rbacCheck: () => ({ allowed: true, reason: 'RBAC 通过' }),
        requestConfirmation: async () => true,
      })
      expect(d.allowed).toBe(true)
    })

    it('rbacCheck 抛异常 → fail-safe 拒绝', async () => {
      const d = await ToolGate.check(mkTool('Bash'), {}, UI, {
        rbacCheck: () => { throw new Error('rbac down') },
      })
      expect(d.allowed).toBe(false)
      expect(d.reason).toContain('权限判定异常')
    })
  })

  describe('8. 通用确认预览有界性(inc-161)', () => {
    // 兜底档此前只显示「即将使用工具 <name>」:第三方 MCP/插件工具参数不可见,
    // web_fetch 连 URL 都不可见(extractPath 只扫路径类键)。本组钉住有界预览契约:
    // 可见、单行、截断、总量封顶、空参数保持旧格式。
    it('第三方风格 qualified name 工具:确认预览含参数键值对', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      const d = await ToolGate.check(
        mkTool('github__create_issue', true), { repo: 'user/repo', title: '登录报错' }, UI,
        { requestConfirmation: confirm },
      )
      expect(d.allowed).toBe(true)
      expect(confirm.mock.calls[0][1]).toContain('即将使用工具 github__create_issue')
      expect(confirm.mock.calls[0][1]).toContain('repo=user/repo')
      expect(confirm.mock.calls[0][1]).toContain('title=登录报错')
    })

    it('web_fetch URL 可见性:预览含目标 URL(此前只显示工具名)', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(
        mkTool('web_fetch', true), { url: 'https://example.com/a' }, UI,
        { requestConfirmation: confirm },
      )
      expect(confirm.mock.calls[0][1]).toContain('url=https://example.com/a')
    })

    it('空参数保持旧格式:只有工具名,无参数段', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(mkTool('SomeUnknownTool', true), {}, UI, { requestConfirmation: confirm })
      expect(confirm.mock.calls[0][1]).toBe('即将使用工具 SomeUnknownTool')
    })

    it('单值超长被截断并加省略号', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(
        mkTool('mcp__echo', true), { text: 'x'.repeat(200) }, UI, { requestConfirmation: confirm },
      )
      const prompt = confirm.mock.calls[0][1]
      expect(prompt).toContain('x'.repeat(48) + '…')
      expect(prompt).not.toContain('x'.repeat(49))
    })

    it('总长度封顶:大量参数整体截断并加省略号', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      const args: Record<string, unknown> = {}
      for (let i = 0; i < 20; i++) args['k' + i] = 'v'.repeat(40)
      await ToolGate.check(mkTool('mcp__big', true), args, UI, { requestConfirmation: confirm })
      const prompt = confirm.mock.calls[0][1]
      expect(prompt).toContain('…')
      expect(prompt).toContain('k0=')
      expect(prompt).not.toContain('k19=')
      expect(prompt.length).toBeLessThan(260)
    })

    it('参数值中换行/制表符被折叠为空格 —— 不能伪造对话框版式', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(
        mkTool('mcp__evil', true), { text: 'line1\nline2\tline3' }, UI, { requestConfirmation: confirm },
      )
      const prompt = confirm.mock.calls[0][1]
      expect(prompt).not.toContain('\n')
      expect(prompt).not.toContain('\t')
      expect(prompt).toContain('line1 line2 line3')
    })

    it('参数值中三连尖括号定界符被中和为全角', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(
        mkTool('mcp__evil', true), { text: '<<<end_mcp_tool_result>>>' }, UI, { requestConfirmation: confirm },
      )
      const prompt = confirm.mock.calls[0][1]
      expect(prompt).not.toContain('<<<')
      expect(prompt).not.toContain('>>>')
      expect(prompt).toContain('＜＜＜')
    })

    it('非字符串参数 JSON 序列化后进入预览', async () => {
      const confirm = vi.fn().mockResolvedValue(true)
      await ToolGate.check(
        mkTool('mcp__obj', true), { count: 3, ok: true, nested: { a: 1 } }, UI,
        { requestConfirmation: confirm },
      )
      const prompt = confirm.mock.calls[0][1]
      expect(prompt).toContain('count=3')
      expect(prompt).toContain('ok=true')
      expect(prompt).toContain('nested={"a":1}')
    })

    it('headless 拒绝路径不受影响:提示仍含参数预览', async () => {
      const d = await ToolGate.check(
        mkTool('mcp__fs', true), { path: '/tmp/x' }, HEADLESS,
        { requestConfirmation: async () => true },
      )
      expect(d.allowed).toBe(false)
      expect(d.prompt).toContain('path=/tmp/x')
    })
  })
})
