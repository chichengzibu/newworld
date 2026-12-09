import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({
  skillsDir: '',
  sign: vi.fn(),
  record: vi.fn(),
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  understandFrame: vi.fn(),
  complete: vi.fn(),
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}))

vi.mock('../../electron/runtime/bridge/EventBus', () => ({
  EventBus: { getInstance: () => ({ publish: vi.fn() }) },
}))

vi.mock('../../electron/skill/SkillManager', () => ({
  SkillManager: {
    getSkillsDir: () => mocks.skillsDir,
  },
}))

vi.mock('../../electron/skill/SkillSigner', () => ({
  SkillSigner: { getInstance: () => ({ sign: mocks.sign }) },
}))

vi.mock('../../electron/skill/SkillVersioning', () => ({
  SkillVersioning: { getInstance: () => ({ record: mocks.record }) },
}))

vi.mock('../../electron/skill/HermesImporter', () => ({
  HermesImporter: {
    getInstance: () => ({ importContext: vi.fn(() => '\n## 历史上下文\n团队策略:测试码') }),
  },
}))

vi.mock('../../electron/computeruse/ScreenVision', () => ({
  ScreenVision: {
    getInstance: () => ({
      isRecording: () => false,
      startRecording: mocks.startRecording,
      stopRecording: mocks.stopRecording,
      understandFrame: mocks.understandFrame,
    }),
  },
}))

vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: {
    getInstance: () => ({ complete: mocks.complete }),
  },
}))

import { runD5 } from '../../electron/skill/builtin/D5RecordingToSkill'

describe('D5 recording draft integration', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'newworld-d5-integration-'))
    mocks.skillsDir = root
    vi.clearAllMocks()
    mocks.stopRecording.mockResolvedValue({
      frames: [
        { ts: 1000, dataUrl: 'data:image/png;base64,first' },
        { ts: 2000, dataUrl: 'data:image/png;base64,last' },
      ],
      durationMs: 1000,
    })
    mocks.understandFrame.mockResolvedValue({
      available: true,
      description: '浏览器中打开了客户设置页面',
      elements: [{ type: 'button', text: '保存设置', bbox: { x: 1, y: 2, w: 3, h: 4 } }],
      clickable: [{ x: 10, y: 20, label: '保存设置' }],
    })
    mocks.complete.mockResolvedValue({ ok: false, error: 'no provider' })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('writes the observed frames into a signed draft without stale stub text', async () => {
    const result = await runD5({
      triggerPhrase: '打开客户设置并保存',
      description: '从设置页保存客户配置',
    })

    expect(result.ok).toBe(true)
    expect(result.status).toBe('draft-only')
    expect(result.executable).toBe(false)

    // inc-78: 落盘/签名前对最终内容(含 Hermes 关联记忆)复验,结果随返回值呈现
    expect(result.draftValidation?.valid).toBe(true)
    expect(result.draftValidation?.errors).toEqual([])
    expect(result.draftPath).toBeTruthy()

    const content = readFileSync(result.draftPath!, 'utf-8')
    expect(content).toContain('## 关键帧观察')
    expect(content).toContain('浏览器中打开了客户设置页面')
    expect(content).toContain('保存设置')
    expect(content).toContain('draft-only')
    expect(content).toContain('团队策略:测试码')
    expect(content).not.toContain('W6 stub')

    expect(mocks.sign).toHaveBeenCalledTimes(1)
    expect(mocks.sign).toHaveBeenCalledWith(result.skillName, content)
    expect(mocks.record).toHaveBeenCalledTimes(1)
  })

  it('adopts LLM-structured draft metadata and falls back on invalid output', async () => {
    mocks.complete.mockResolvedValue({
      ok: true,
      model: 'test-model',
      durationMs: 10,
      content: '```json\n{"description": "从客户设置页保存配置", "triggers": ["打开客户设置", "保存客户配置"], "steps": "1. 打开客户设置页\\n2. 点击保存设置\\n3. 核对保存结果"}\n```',
    })
    const result = await runD5({
      triggerPhrase: '打开客户设置并保存',
      description: '从设置页保存客户配置',
    })

    expect(result.ok).toBe(true)
    expect(result.llmDraftMetadata).toBe(true)
    expect(result.warning).toContain('LLM 归纳')
    const content = readFileSync(result.draftPath!, 'utf-8')
    expect(content).toContain('description: 从客户设置页保存配置')
    expect(content).toContain('- "打开客户设置"')
    expect(content).toContain('点击保存设置')

    // 无效 JSON 输出 → 回落基础文本，不标注元数据来源
    mocks.complete.mockResolvedValue({ ok: true, model: 'test-model', durationMs: 10, content: 'not json at all' })
    const fallback = await runD5({ triggerPhrase: '打开客户设置并保存' })
    expect(fallback.ok).toBe(true)
    expect(fallback.llmDraftMetadata).toBe(false)
    const fallbackContent = readFileSync(fallback.draftPath!, 'utf-8')
    expect(fallbackContent).toContain('用户填写的描述')
    expect(fallbackContent).not.toContain('description: 从客户设置页保存配置')
  })
})
