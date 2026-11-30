/**
 * New World — 能力联动守卫：browser 真接线 + screen 诚实降级
 * ═══════════════════════════════════════════════════════════════
 * 【本测试存在的理由】
 * 项目两次踩过「功能写好了但没被真实使用」的坑：
 *   · dispatchToAgent 曾零生产调用（能力在 harness 里，不在主链路）；
 *   · ChatManager 曾硬关关键词路 → 记忆召回恒空。
 * 已有的 memory-reaches-llm.test.ts 守记忆链路；本文件补另外两条：
 *
 *   链路 A：LlmAgentBrain 的 tool loop 真把 browser 工具接进去了
 *           —— 不是「BrowserTool 单测能跑」，而是 brain 输出
 *              {name:'browser', arguments:{action:'navigate', url}} 时，
 *              BrowserTool.execute() 真被调用，且参数原样落到 BrowserSession。
 *
 *   链路 B：screen 理解失败时诚实降级
 *           —— 视觉模型未配置 / 调用失败 / 输出无法解析时，
 *              ScreenVision.understandFrame().description 恒为空串，
 *              ScreenTool 不给 LLM 编造描述，
 *              ComputerUseHandler 能力探测失败明确 ok:false + 原因。
 *
 * 【不联网】LLM 全部走 prototype mock；截屏走 mock 的 desktopCapturer。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ── 共享 mock 状态（vi.mock factory 是 hoisted 的，必须用 vi.hoisted） ──
const bs = vi.hoisted(() => ({
  navigate: vi.fn(),
  snapshot: vi.fn(),
  click: vi.fn(),
  fill: vi.fn(),
  waitFor: vi.fn(),
  assertState: vi.fn(),
  scroll: vi.fn(),
  close: vi.fn(),
  clearCookies: vi.fn(),
}))
const configMock = vi.hoisted(() => ({ settings: { provider: '', model: '' } as any }))

// ── electron：完整 mock（含 desktopCapturer，链路 B 截屏需要） ──
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((key: string) => `/tmp/newworld-wiring-guard-${key}`),
    getAppPath: () => '/tmp',
    getVersion: () => '0.0.0',
    getName: () => 'newworld',
    on: vi.fn(), off: vi.fn(),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), {
    getAllWindows: vi.fn(() => []),
    getFocusedWindow: vi.fn(() => null),
    fromId: vi.fn(() => null),
  }),
  desktopCapturer: { getSources: vi.fn(async () => []) },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  },
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

// ── BrowserSession：假 session，用来断言 brain → tool → session 的参数流 ──
vi.mock('../../electron/browser/BrowserSession', () => ({
  BrowserSession: { getInstance: () => bs },
}))

// ── 视觉配置：默认未配置（链路 B 的降级前提） ──
vi.mock('../../electron/llm/visionSettings', () => ({
  getVisionSettings: () => configMock.settings,
}))

import { LlmClient } from '../../electron/llm/LlmClient'
import type { LlmStreamChunk, LlmToolCall } from '../../electron/llm/types'
import { LlmAgentBrain } from '../../electron/agent/LlmAgentBrain'
import { BrowserTool } from '../../electron/agent/tools/BrowserTool'
import { ScreenTool } from '../../electron/agent/tools/ScreenTool'

const FAKE_FRAME = {
  ts: 0,
  dataUrl: 'data:image/png;base64,AAAA',
  width: 1280,
  height: 720,
  byteSize: 4,
}

const SNAPSHOT = {
  url: 'https://example.com/wiring-probe',
  title: '探针页',
  text: '探针正文',
  elements: [{ ref: 'nw0', tag: 'button', text: '提交', visible: true }],
  truncated: false,
}

// 保留原方法引用（模块加载后、任何用例改写前）
const origStream = LlmClient.prototype.streamChat
const origVision = LlmClient.prototype.visionComplete

beforeEach(async () => {
  vi.clearAllMocks()
  configMock.settings = { provider: '', model: '' }

  // 假屏幕源：captureOnce 不依赖录制状态，给一帧即可走 understandFrame。
  const electron = await import('electron') as any
  if (!electron.desktopCapturer) {
    electron.desktopCapturer = { getSources: vi.fn() }
  }
  electron.desktopCapturer.getSources = vi.fn(async () => [
    { thumbnail: { toDataURL: () => FAKE_FRAME.dataUrl, getSize: () => ({ width: 1280, height: 720 }) } },
  ])

  // 视觉默认失败（未配置）—— 每个用例可覆盖
  LlmClient.prototype.visionComplete = (async () => ({
    ok: false, content: '', error: 'vision model not configured',
  })) as never
})

afterEach(() => {
  LlmClient.prototype.streamChat = origStream
  LlmClient.prototype.visionComplete = origVision
})

// ════════════════════ 链路 A：browser 真被 brain 调用 ════════════════════
describe('链路 A — browser 工具真的被 LlmAgentBrain 的 tool loop 调用', () => {
  const TARGET_URL = 'https://example.com/wiring-probe'

  const browserNavigateCall = (): LlmToolCall => ({
    id: 'call_browser_navigate',
    type: 'function',
    function: {
      name: 'browser',
      arguments: JSON.stringify({ action: 'navigate', url: TARGET_URL }),
    },
  })

  /** 第一轮吐 browser tool_call，第二轮给最终答复（把 tool loop 跑完整） */
  const streamWithBrowserCall = () => {
    let emitted = false
    return (async function* () {
      if (!emitted) {
        emitted = true
        yield { type: 'tool_call', toolCall: browserNavigateCall() } as LlmStreamChunk
        yield { type: 'done' } as LlmStreamChunk
      } else {
        yield { type: 'content', delta: '已打开', accumulated: '已打开' } as LlmStreamChunk
        yield { type: 'done' } as LlmStreamChunk
      }
    }) as never
  }

  beforeEach(() => {
    bs.navigate.mockResolvedValue({ ok: true, action: 'navigate', snapshot: SNAPSHOT, message: '已打开探针页' })
  })

  it('A1: run() 输出 browser tool_call → BrowserTool.execute 真跑，navigate 参数原样传到 BrowserSession', async () => {
    LlmClient.prototype.streamChat = streamWithBrowserCall()
    const executeSpy = vi.spyOn(BrowserTool.prototype, 'execute')

    try {
      const r = await LlmAgentBrain.getInstance().run('打开探针页', {
        maxIterations: 2,
        contextKind: 'ui',
        requestToolConfirmation: async () => true,
      })

      // ① brain 的 tool loop 真调用了 BrowserTool.execute ——
      //    这是「工具写在注册表里」和「工具真被调用」的分界线。
      expect(executeSpy).toHaveBeenCalledTimes(1)
      expect(executeSpy).toHaveBeenCalledWith(
        { action: 'navigate', url: TARGET_URL },
        expect.objectContaining({ contextKind: 'ui' }),
      )

      // ② 参数一路传到 BrowserSession.navigate（不是被截断/改写）
      expect(bs.navigate).toHaveBeenCalledTimes(1)
      expect(bs.navigate).toHaveBeenCalledWith(TARGET_URL)

      // ③ 工具账如实记录成功
      expect(r.toolCalls).toEqual([expect.objectContaining({ name: 'browser', ok: true })])
    } finally {
      executeSpy.mockRestore()
    }
  })

  it('A2: browser 出现在 LLM 收到的 tools schema 里（模型看得到才算接线）', async () => {
    let tools: any[] = []
    LlmClient.prototype.streamChat = (async function* (req: any) {
      tools = req.tools ?? []
      yield { type: 'content', delta: 'ok', accumulated: 'ok' } as LlmStreamChunk
      yield { type: 'done' } as LlmStreamChunk
    }) as never

    await LlmAgentBrain.getInstance().run('列出工具', { maxIterations: 1 })

    const browserSchema = tools.find(t => t.function?.name === 'browser')
    expect(browserSchema).toBeDefined()
    expect(browserSchema.function.parameters.properties).toHaveProperty('action')
    expect(browserSchema.function.parameters.properties).toHaveProperty('url')
  })

  it('A3: 对照 — 权限门拦下 browser 时 execute 零调用（证明 A1 的调用确实过了 tool loop 的门）', async () => {
    LlmClient.prototype.streamChat = streamWithBrowserCall()
    const executeSpy = vi.spyOn(BrowserTool.prototype, 'execute')

    try {
      const r = await LlmAgentBrain.getInstance().run('打开探针页', {
        maxIterations: 2,
        contextKind: 'ui',
        // 不传 requestToolConfirmation → ToolGate fail-safe 拒绝
      })

      expect(executeSpy).not.toHaveBeenCalled()
      expect(bs.navigate).not.toHaveBeenCalled()
      expect(r.toolCalls).toEqual([expect.objectContaining({ name: 'browser', ok: false })])
    } finally {
      executeSpy.mockRestore()
    }
  })
})

// ════════════════════ 链路 B：screen 失败时诚实降级 ════════════════════
describe('链路 B — screen 理解失败时诚实降级，绝不编造屏幕描述', () => {
  it('B1: 视觉模型未配置/调用失败 → understandFrame 返回 available:false 且 description 为空串', async () => {
    LlmClient.prototype.visionComplete = (async () => ({
      ok: false, content: '', error: 'vision model not configured',
    })) as never

    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().understandFrame(FAKE_FRAME)

    expect(r.available).toBe(false)
    expect(r.description).toBe('') // 红线：绝不把错误文案塞进 description 喂给模型
    expect(r.elements).toEqual([])
    expect(r.clickable).toEqual([])
    expect(r.unavailableReason).toContain('视觉模型调用失败')
    expect(r.unavailableReason).toContain('vision model not configured')
  })

  it('B2: 视觉输出无法解析 → 不把原始输出当屏幕内容', async () => {
    LlmClient.prototype.visionComplete = (async () => ({
      ok: true, content: '抱歉我无法分析这张图',
    })) as never

    const { ScreenVision } = await import('../../electron/computeruse/ScreenVision')
    const r = await ScreenVision.getInstance().understandFrame(FAKE_FRAME)

    expect(r.available).toBe(false)
    expect(r.description).toBe('')
    expect(r.unavailableReason).toContain('无法解析')
  })

  it('B3: ScreenTool 返回给 LLM 的结果里没有编造的屏幕描述', async () => {
    LlmClient.prototype.visionComplete = (async () => ({
      ok: false, content: '', error: 'HTTP 401',
    })) as never

    const r = await new ScreenTool().execute({ prompt: '读出弹窗按钮' })

    expect(r.ok).toBe(false)
    expect(r.result).toBe('') // 不可信观察包装都不该出现 —— 没有任何"看以看见了"的字段
    expect(JSON.stringify(r)).not.toContain('画面描述')
    expect(JSON.stringify(r)).not.toContain('<<<screen_observation>>>')
    expect(r.error).toContain('屏幕理解不可用')
    expect(r.error).toContain('HTTP 401')
  })

  it('B4: ComputerUseHandler 能力探测失败 → ok:false + 明确原因，不返回假 ok:true', async () => {
    LlmClient.prototype.visionComplete = (async () => ({
      ok: false, content: '', error: 'vision model not configured',
    })) as never

    const { ComputerUseHandler } = await import('../../electron/computeruse/ComputerUseHandler')
    const r = await ComputerUseHandler.getInstance().run({
      id: 'cu-guard-wiring-1',
      instruction: '打开浏览器',
      maxSteps: 3,
    })

    expect(r.ok).toBe(false)
    expect(r.steps).toEqual([]) // 一步都没走 —— 不会基于占位描述"瞎猜后成功"
    expect(r.hitMaxSteps).toBe(false)
    expect(r.finalOutput).toBeUndefined()
    expect(r.error).toContain('视觉模型')
    expect(r.error).toContain('browser') // 给出可执行的替代路径
  })
})
