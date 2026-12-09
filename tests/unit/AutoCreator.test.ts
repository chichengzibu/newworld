import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({
  skillsDir: '',
  warn: vi.fn(),
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({ info: vi.fn(), warn: mocks.warn, error: vi.fn() }),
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

import { AutoCreator } from '../../electron/skill/AutoCreator'
import { validateSkillDraft } from '../../electron/skill/SkillDraftValidator'

describe('AutoCreator draft validation (inc-78)', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'newworld-autocreator-'))
    mocks.skillsDir = root
    vi.clearAllMocks()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('attaches a valid validation result to a well-formed draft', async () => {
    const creator = AutoCreator.getInstance()
    const draft = await creator.createSkill({
      triggerPhrase: '打开设置，保存配置',
      steps: '1. 打开设置页\n2. 点击保存\n3. 确认结果',
    })

    expect(draft.validation.valid).toBe(true)
    expect(draft.validation.errors).toEqual([])
    expect(draft.validation.warnings).toEqual([])
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('flags empty steps as a structural error without blocking draft creation', async () => {
    const creator = AutoCreator.getInstance()
    const draft = await creator.createSkill({
      triggerPhrase: '打开设置，保存配置',
      steps: '',
    })

    expect(draft.validation.valid).toBe(false)
    expect(draft.validation.errors.map(e => e.code)).toContain('no-steps')
    expect(mocks.warn).toHaveBeenCalled()
    // 草稿仍然完整生成:内容、触发词与落盘路径都可用
    expect(draft.content).toContain('## Steps')
    expect(draft.triggers).toEqual(['打开设置', '保存配置'])
  })

  it('keeps the saved draft valid on a read-back round trip', async () => {
    const creator = AutoCreator.getInstance()
    const draft = await creator.createSkill({
      triggerPhrase: '导出报表，导出Excel',
      steps: '1. 点击文件菜单\n2. 选择导出为 Excel',
    })

    const filePath = await creator.saveDraftToDisk(draft)
    const saved = readFileSync(filePath, 'utf-8')
    expect(saved).toBe(draft.content)

    const revalidated = validateSkillDraft(saved)
    expect(revalidated.valid).toBe(true)
    expect(revalidated.errors).toEqual([])
  })
})

describe('AutoCreator 可选元数据 (inc-90)', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'newworld-autocreator-meta-'))
    mocks.skillsDir = root
    vi.clearAllMocks()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('承接消毒后的描述与触发词并进入 frontmatter 与正文', async () => {
    const creator = AutoCreator.getInstance()
    const draft = await creator.createSkill({
      triggerPhrase: '打开设置，保存配置',
      steps: '1. 打开设置页\n2. 点击保存',
      description: '  从设置页\n保存客户配置  ',
      triggers: [' 打开设置 ', '保存配置', '打开设置', '', 42, 'x'.repeat(80)] as unknown as string[],
    })

    expect(draft.description).toBe('从设置页 保存客户配置')
    expect(draft.triggers).toEqual(['打开设置', '保存配置', 'x'.repeat(60)])
    expect(draft.content).toContain('description: 从设置页 保存客户配置')
    expect(draft.content).toContain('- "打开设置"')
    expect(draft.validation.valid).toBe(true)
  })

  it('元数据无效或为空时回落触发短语推导（现行为零回归）', async () => {
    const creator = AutoCreator.getInstance()
    const draft = await creator.createSkill({
      triggerPhrase: '打开设置，保存配置',
      steps: '1. 打开设置页',
      description: '   ',
      triggers: ['  ', 7, null] as unknown as string[],
    })

    expect(draft.description).toBe('打开设置，保存配置')
    expect(draft.triggers).toEqual(['打开设置', '保存配置'])
  })
})