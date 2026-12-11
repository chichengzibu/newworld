/**
 * v4.14 Computer Use / 多模态能力边界 —— 单测
 *
 * 【v4.12 → v4.14 演进】
 * 旧版锁定"能力缺失时如实报告"：ocrFrame/understandFrame 返回 available:false。
 * v4.14 接上视觉模型后，能力真可用了，测试改为锁定两件事：
 *   ① 配置好视觉模型时，真调 visionComplete 并解析出结构化结果（available:true）；
 *   ② 视觉模型失败/未配置时，仍如实降级 available:false + 原因 ——
 *      description 必须为空，绝不能把错误文案拼进 LLM prompt 让模型瞎猜。
 * 截屏不依赖录制、ActionExecutor 不执行时如实说明 —— 这两条 v4.12 红线保留。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

// 共享 mock 状态：视觉调用结果由每个用例设置
const visionMock = vi.hoisted(() => ({ response: { ok: false, content: '', error: 'not configured' } as any }))
const configMock = vi.hoisted(() => ({ settings: { provider: '', model: '' } as any }))
const llmMock = vi.hoisted(() => ({ complete: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/nw-cu-test', getAppPath: () => '/tmp/nw-cu-test', isPackaged: false },
  BrowserWindow: Object.assign(vi.fn(), {
    getAllWindows: vi.fn(() => []),
    getFocusedWindow: vi.fn(() => null),
    fromId: vi.fn(() => null),
  }),
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  desktopCapturer: { getSources: vi.fn(async () => []) },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}))

vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: {
    getInstance: () => ({
      visionComplete: vi.fn(async () => visionMock.response),
      complete: llmMock.complete,
    }),
  },
}))

vi.mock('../../electron/llm/visionSettings', () => ({
  getVisionSettings: () => configMock.settings,
}))

const FAKE_FRAME = { ts: 0, dataUrl: 'data:image/png;base64,AAAA', width: 100, height: 100, byteSize: 4 }

beforeEach(() => {
  visionMock.response = { ok: false, content: '', error: 'vision model not configured' }
  configMock.settings = { provider: '', model: '' }
  llmMock.complete.mockResolvedValue({ ok: false, error: 'no provider' })
})

describe('① 截屏：不依赖录制状态（v4.12 红线保留）', () => {
  it('captureOnce 在未录制时也能取帧', async () => {
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const vision = ScreenVision.getInstance()
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [
      { thumbnail: { toDataURL: () => 'data:image/png;base64,AAAA', getSize: () => ({ width: 1280, height: 720 }) } },
    ])
    const frame = await vision.captureOnce()
    expect(frame).not.toBeNull()
    expect(frame!.width).toBe(1280)
  })

  it('没有可用屏幕源时返回 null', async () => {
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [])
    expect(await ScreenVision.getInstance().captureOnce()).toBeNull()
  })
})

describe('② 视觉模型可用时真解析（v4.14 新能力）', () => {
  it('understandFrame 调 visionComplete 并解析 JSON → available:true', async () => {
    configMock.settings = { provider: 'openai', model: 'gpt-4o' }
    visionMock.response = {
      ok: true,
      content: JSON.stringify({
        description: '一个登录弹窗',
        elements: [{ type: 'button', bbox: { x: 400, y: 500, w: 100, h: 40 }, text: '确定' }],
        clickable: [{ x: 450, y: 520, label: '确定' }],
      }),
    }
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().understandFrame(FAKE_FRAME)
    expect(r.available).toBe(true)
    expect(r.description).toContain('登录弹窗')
    expect(r.elements).toHaveLength(1)
    expect(r.elements[0].text).toBe('确定')
    expect(r.clickable).toHaveLength(1)
  })

  it('容忍 ```json 包裹', async () => {
    visionMock.response = { ok: true, content: '```json\n{"description":"桌面"}\n```' }
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().understandFrame(FAKE_FRAME)
    expect(r.available).toBe(true)
    expect(r.description).toBe('桌面')
  })

  it('ocrFrame 走视觉模型转录 → available:true（零新增依赖）', async () => {
    visionMock.response = { ok: true, content: '欢迎使用\n确定' }
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().ocrFrame(FAKE_FRAME)
    expect(r.available).toBe(true)
    expect(r.text).toContain('确定')
    expect(r.confidence).toBeGreaterThan(0)
  })
})

describe('③ 视觉模型失败时如实降级（安全红线保留）', () => {
  it('调用失败 → available:false + 原因，description 空', async () => {
    visionMock.response = { ok: false, error: 'HTTP 401' }
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().understandFrame(FAKE_FRAME)
    expect(r.available).toBe(false)
    expect(r.unavailableReason).toContain('HTTP 401')
    expect(r.description).toBe('') // 关键：不塞错误文案进 prompt
    expect(r.elements).toEqual([])
  })

  it('输出无法解析 → available:false，不把原始输出当屏幕内容', async () => {
    visionMock.response = { ok: true, content: '抱歉我无法分析这张图' }
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().understandFrame(FAKE_FRAME)
    expect(r.available).toBe(false)
    expect(r.unavailableReason).toContain('无法解析')
    expect(r.description).toBe('')
  })

  it('OCR 失败 → available:false + 原因（不是空字符串冒充"没字"）', async () => {
    visionMock.response = { ok: false, error: 'timeout' }
    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().ocrFrame(FAKE_FRAME)
    expect(r.available).toBe(false)
    expect(r.unavailableReason).toContain('timeout')
    expect(r.text).toBe('')
  })
})

describe('④ ComputerUseHandler：理解不可用时拒绝而非假装成功', () => {
  it('视觉模型不可用 → ok:false + 明确原因 + 替代建议', async () => {
    const { ComputerUseHandler } = await import('../../electron/computeruse/ComputerUseHandler')
    const handler = ComputerUseHandler.getInstance()
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [
      { thumbnail: { toDataURL: () => 'data:image/png;base64,CCCC', getSize: () => ({ width: 640, height: 480 }) } },
    ])
    const result = await handler.run({ instruction: '打开浏览器', maxSteps: 3 })
    expect(result.ok).toBe(false)
    expect(result.steps).toHaveLength(0)
    expect(result.error).toContain('视觉模型')
    expect(result.error).toContain('browser') // 可执行的替代建议
  })

  it('截屏不可用（无屏幕源）→ ok:false 并提示权限', async () => {
    const { ComputerUseHandler } = await import('../../electron/computeruse/ComputerUseHandler')
    const handler = ComputerUseHandler.getInstance()
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [])
    const result = await handler.run({ instruction: '截图看看', maxSteps: 2 })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('屏幕录制权限')
  })
})

describe('⑤ ActionExecutor：不执行时如实说明（v4.12 红线保留）', () => {
  it('autoExecute=false 时 note 说明未开启', async () => {
    const { ActionExecutor } = await import('../../electron/computeruse/ActionExecutor')
    const executor = ActionExecutor.getInstance()
    executor.setAutoExecute(false)
    const r = await executor.execute({ kind: 'click', x: 10, y: 20 })
    expect(r.executed).toBe(false)
    expect(r.note).toContain('dry-run')
  })
})

describe('⑥ ComputerUseHandler：失败和 dry-run 不混淆', () => {
  it('视觉可用但 LLM 无决策时返回 ok:false，不把 stop 当成功', async () => {
    configMock.settings = { provider: 'openai', model: 'gpt-4o' }
    visionMock.response = {
      ok: true,
      content: JSON.stringify({ description: '桌面', elements: [], clickable: [] }),
    }
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [
      { thumbnail: { toDataURL: () => 'data:image/png;base64,AAAA', getSize: () => ({ width: 640, height: 480 }) } },
    ])

    const { ComputerUseHandler } = await import('../../electron/computeruse/ComputerUseHandler')
    const result = await ComputerUseHandler.getInstance().run({ instruction: '打开设置', maxSteps: 2 })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('LLM')
    expect(result.dryRun).toBe(true)
    expect(result.executedActions).toBe(0)
  })

  it('显式 reply 在 dry-run 下成功，但实际动作数仍为 0', async () => {
    configMock.settings = { provider: 'openai', model: 'gpt-4o' }
    visionMock.response = {
      ok: true,
      content: JSON.stringify({ description: '桌面', elements: [], clickable: [] }),
    }
    llmMock.complete.mockResolvedValue({
      ok: true,
      content: '{"action":"reply","payload":{"text":"已完成"}}',
      model: 'test',
      durationMs: 1,
    })
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [
      { thumbnail: { toDataURL: () => 'data:image/png;base64,AAAA', getSize: () => ({ width: 640, height: 480 }) } },
    ])

    const { ComputerUseHandler } = await import('../../electron/computeruse/ComputerUseHandler')
    const result = await ComputerUseHandler.getInstance().run({ instruction: '检查桌面', maxSteps: 2 })

    expect(result.ok).toBe(true)
    expect(result.dryRun).toBe(true)
    expect(result.executedActions).toBe(0)
    expect(result.steps.at(-1)?.decision.action).toBe('reply')
  })

  it('输入动作执行失败时立即返回 ok:false', async () => {
    configMock.settings = { provider: 'openai', model: 'gpt-4o' }
    visionMock.response = {
      ok: true,
      content: JSON.stringify({ description: '桌面', elements: [], clickable: [] }),
    }
    llmMock.complete.mockResolvedValue({
      ok: true,
      content: '{"action":"click","payload":{"x":10,"y":20}}',
      model: 'test',
      durationMs: 1,
    })
    const electron = await import('electron')
    ;(electron as any).desktopCapturer.getSources = vi.fn(async () => [
      { thumbnail: { toDataURL: () => 'data:image/png;base64,AAAA', getSize: () => ({ width: 640, height: 480 }) } },
    ])

    const { ComputerUseHandler } = await import('../../electron/computeruse/ComputerUseHandler')
    const result = await ComputerUseHandler.getInstance().run({
      instruction: '点击按钮',
      maxSteps: 2,
      autoExecute: true,
    })

    expect(result.ok).toBe(false)
    expect(result.dryRun).toBe(false)
    expect(result.executedActions).toBe(0)
    expect(result.error).toContain('人工审批')
  })
})

describe('⑦ Computer Use 技能权限注册', () => {
  it('A5 注册时必须要求 permissionToken', async () => {
    const { SkillRuntime } = await import('../../electron/runtime/skill/SkillRuntime')
    const { A5_SKILL_NAME, registerA5Skill } = await import('../../electron/skill/builtin/A5ComputerUse')
    SkillRuntime.resetInstance()
    registerA5Skill()
    expect(SkillRuntime.getInstance().list().find(skill => skill.name === A5_SKILL_NAME)?.requiresPermission).toBe(true)
  })
})
