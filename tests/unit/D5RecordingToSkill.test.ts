/**
 * P2-T3.3: D5RecordingToSkill 测试 (录屏 → skill.md)
 * 测试 LLM fallback 路径 + 基本流程编排 (无需真机屏幕)
 * P1-4 追加:审计动作时间线融合(时间线区块进入草稿/actionCount 如实/读取异常 fail-soft)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-d5-test') },
}))

const mockVision = {
  isRecording: vi.fn(() => false),
  startRecording: vi.fn().mockResolvedValue(undefined),
  stopRecording: vi.fn().mockResolvedValue({
    frames: [
      { ts: 1000, dataUrl: 'data:image/png;base64,abc' },
      { ts: 2000, dataUrl: 'data:image/png;base64,def' },
    ],
    durationMs: 1000,
  }),
  understandFrame: vi.fn().mockResolvedValue({
    available: true,
    description: '浏览器中打开了一个设置页面',
    elements: [{ type: 'button', bbox: { x: 0, y: 0, w: 10, h: 10 }, text: '保存' }],
    clickable: [{ x: 20, y: 30, label: '保存' }],
  }),
}

const mockCreator = {
  createSkill: vi.fn().mockResolvedValue({
    name: 'test-skill',
    description: 'd',
    content: '## 操作步骤\n1. xxx\nversion: 1.0.0',
  }),
  saveDraftToDisk: vi.fn().mockResolvedValue('/tmp/test/skill.md'),
}

const mockSigner = { sign: vi.fn() }
const mockVersioning = { record: vi.fn() }
const mockHermes = { importContext: vi.fn(() => '\n## 上下文\nxxx') }
const mockRuntime = { register: vi.fn() }
const timelineFake = vi.hoisted(() => ({ readAuditTimeline: vi.fn() }))

vi.mock('../../electron/computeruse/ScreenVision', () => ({
  ScreenVision: { getInstance: () => mockVision },
}))
vi.mock('../../electron/skill/AutoCreator', () => ({
  AutoCreator: { getInstance: () => mockCreator },
}))
vi.mock('../../electron/skill/SkillSigner', () => ({
  SkillSigner: { getInstance: () => mockSigner },
}))
vi.mock('../../electron/skill/SkillVersioning', () => ({
  SkillVersioning: { getInstance: () => mockVersioning },
}))
vi.mock('../../electron/skill/HermesImporter', () => ({
  HermesImporter: { getInstance: () => mockHermes },
}))
vi.mock('../../electron/runtime/skill/SkillRuntime', () => ({
  SkillRuntime: { getInstance: () => mockRuntime },
}))
vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: {
    getInstance: () => ({
      complete: vi.fn().mockResolvedValue({ ok: false, error: 'no provider' }),
    }),
  },
}))
vi.mock('../../electron/computeruse/AuditTimeline', () => ({
  readAuditTimeline: timelineFake.readAuditTimeline,
  AUDIT_PHASE_LABEL: {
    executed: '执行成功',
    failed: '执行失败',
    cancelled: '已取消',
    approved: '已批准未执行',
    requested: '仅请求',
  },
}))

import {
  registerD5RecordingToSkill,
  runD5,
} from '../../electron/skill/builtin/D5RecordingToSkill'

describe('P2-T3.3: D5RecordingToSkill 录屏 → skill.md', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockVision.isRecording.mockReturnValue(false)
    mockVision.stopRecording.mockResolvedValue({
      frames: [{ ts: 1000, dataUrl: 'a' }, { ts: 2000, dataUrl: 'b' }],
      durationMs: 1000,
    })
    mockVision.understandFrame.mockResolvedValue({
      available: true,
      description: '浏览器中打开了一个设置页面',
      elements: [{ type: 'button', bbox: { x: 0, y: 0, w: 10, h: 10 }, text: '保存' }],
      clickable: [{ x: 20, y: 30, label: '保存' }],
    })
    timelineFake.readAuditTimeline.mockReturnValue({
      actions: [],
      corruptLines: 0,
      totalRecords: 0,
      missing: true,
      truncated: false,
    })
  })

  it('正在录制 → 拒绝生成 (避免冲突)', async () => {
    mockVision.isRecording.mockReturnValue(true)
    const r = await runD5({ triggerPhrase: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('请先停止')
  })

  it('录制 0 帧 → 返回明确错误', async () => {
    mockVision.stopRecording.mockResolvedValue({
      frames: [],
      durationMs: 100,
    })
    const r = await runD5({ triggerPhrase: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('0 帧')
  })

  it('完整流程: 录制 → 草稿落盘 → 签名，且不注册假执行器', async () => {
    const r = await runD5({ triggerPhrase: '测试触发词', description: '测试描述' })
    expect(r.ok).toBe(true)
    expect(r.status).toBe('draft-only')
    expect(r.executable).toBe(false)
    expect(r.skillName).toBe('test-skill')
    expect(r.draftPath).toBe('/tmp/test/skill.md')
    expect(r.frameCount).toBe(2)
    expect(r.analyzedFrameCount).toBe(2)
    expect(r.durationMs).toBe(1000)
    expect(r.warning).toContain('动作时间线')
    expect(r.warning).toContain('审计外的手动操作未被捕获')
    // 关键调用都已发生
    expect(mockVision.startRecording).toHaveBeenCalledWith(1)
    expect(mockVision.stopRecording).toHaveBeenCalled()
    expect(mockVision.understandFrame).toHaveBeenCalledTimes(2)
    expect(mockVision.understandFrame.mock.calls[0][0].dataUrl).toBe('a')
    expect(mockVision.understandFrame.mock.calls[1][0].dataUrl).toBe('b')
    expect(mockCreator.createSkill).toHaveBeenCalled()
    expect(mockCreator.createSkill.mock.calls[0][0].steps).toContain('浏览器中打开了一个设置页面')
    expect(mockCreator.createSkill.mock.calls[0][0].steps).toContain('保存')
    expect(mockCreator.saveDraftToDisk).toHaveBeenCalled()
    expect(mockSigner.sign).toHaveBeenCalledTimes(1)
    expect(mockVersioning.record).toHaveBeenCalledTimes(1)
    expect(mockHermes.importContext).toHaveBeenCalled()
    expect(mockRuntime.register).not.toHaveBeenCalled()
  })

  it('视觉模型无法理解任何关键帧 → 不生成假草稿', async () => {
    mockVision.understandFrame.mockResolvedValue({
      available: false,
      unavailableReason: '视觉模型未配置',
      description: '',
      elements: [],
      clickable: [],
    })

    const r = await runD5({ triggerPhrase: '测试触发词' })

    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有关键帧能被视觉模型理解')
    expect(r.error).toContain('视觉模型未配置')
    expect(mockCreator.createSkill).not.toHaveBeenCalled()
    expect(mockCreator.saveDraftToDisk).not.toHaveBeenCalled()
  })

  it('部分关键帧可用 → 明确记录实际参与分析的帧数', async () => {
    mockVision.understandFrame
      .mockResolvedValueOnce({
        available: true,
        description: '第一帧可见',
        elements: [],
        clickable: [],
      })
      .mockResolvedValueOnce({
        available: false,
        unavailableReason: '第二帧理解失败',
        description: '',
        elements: [],
        clickable: [],
      })

    const r = await runD5({ triggerPhrase: '测试触发词' })

    expect(r.ok).toBe(true)
    expect(r.analyzedFrameCount).toBe(1)
    expect(mockCreator.createSkill.mock.calls[0][0].steps).toContain('第一帧可见')
  })

  it('P1-4: 审计动作时间线融合进草稿 —— 时间线区块进入步骤,actionCount 如实上报', async () => {
    timelineFake.readAuditTimeline.mockReturnValue({
      actions: [
        { ts: 1500, planId: 'p1', actionId: 'a1', kind: 'click', phase: 'executed', targetProcess: 'notepad.exe', durationMs: 12 },
        { ts: 1800, planId: 'p2', actionId: 'a2', kind: 'key-press', phase: 'failed', key: 'Ctrl+S', error: 'TARGET_TITLE_CHANGED' },
      ],
      corruptLines: 0,
      totalRecords: 5,
      missing: false,
      truncated: false,
    })
    const r = await runD5({ triggerPhrase: '在记事本里保存文件' })
    expect(r.ok).toBe(true)
    expect(r.actionCount).toBe(2)
    const steps = mockCreator.createSkill.mock.calls[0][0].steps
    expect(steps).toContain('## 动作时间线(系统审计)')
    expect(steps).toContain('[执行成功] click(目标 notepad.exe, 耗时 12ms)')
    expect(steps).toContain('[执行失败] key-press(按键 Ctrl+S, 错误 TARGET_TITLE_CHANGED)')
    expect(steps).toContain('## 关键帧观察')
    expect(timelineFake.readAuditTimeline).toHaveBeenCalledWith(expect.objectContaining({ sinceTs: 1000 }))
  })

  it('P1-4: 审计读取异常 —— fail-soft 不阻塞草稿,actionCount 为 0', async () => {
    timelineFake.readAuditTimeline.mockImplementation(() => {
      throw new Error('host gone')
    })
    const r = await runD5({ triggerPhrase: 'x' })
    expect(r.ok).toBe(true)
    expect(r.actionCount).toBe(0)
    const steps = mockCreator.createSkill.mock.calls[0][0].steps
    expect(steps).toContain('审计文件不存在(Computer Use 从未执行)')
    expect(steps).toContain('## 关键帧观察')
  })

  it('agent 调用录屏技能时需要显式 permissionToken', () => {
    registerD5RecordingToSkill()
    expect(mockRuntime.register).toHaveBeenCalledWith(expect.objectContaining({
      name: 'd5:recording-to-skill',
      requiresPermission: true,
    }))
  })
})
