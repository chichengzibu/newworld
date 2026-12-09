import { describe, expect, it } from 'vitest'
import { validateSkillDraft, validateInstalledSkill } from '../../electron/skill/SkillDraftValidator'

/** AutoCreator 模板渲染出的标准 frontmatter 草稿(带 draft-only 标注) */
const TEMPLATE_DRAFT = [
  '---',
  'name: export-report',
  'description: 把当前表格导出为 Excel 文件并通知用户',
  'version: 1.0.0',
  'triggers:',
  '  - "导出报表"',
  '  - "导出Excel"',
  'inputs:',
  '  - name: text',
  '    type: string',
  '    description: 用户输入文本',
  'outputs:',
  '  - name: result',
  '    type: string',
  '    description: skill 执行结果',
  '---',
  '',
  '# export-report',
  '',
  '把当前表格导出为 Excel 文件并通知用户',
  '',
  '## When to use this skill',
  '',
  '- 用户说"导出报表"时',
  '- 用户说"导出Excel"时',
  '',
  '## Steps',
  '',
  '1. 点击文件菜单',
  '2. 选择导出为 Excel',
  '',
  '## Implementation notes',
  '',
  '(draft-only: 内容由 AutoCreator 根据当前输入渲染。)',
  '',
].join('\n')

const codes = (issues: Array<{ code: string }>): string[] => issues.map(i => i.code)

describe('SkillDraftValidator', () => {
  it('accepts a well-formed frontmatter draft without errors or warnings', () => {
    const result = validateSkillDraft(TEMPLATE_DRAFT)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    expect(typeof result.checkedAt).toBe('number')
  })

  it('rejects empty content', () => {
    const result = validateSkillDraft('   \n')
    expect(result.valid).toBe(false)
    expect(codes(result.errors)).toEqual(['empty-content'])
  })

  it('accepts New World native format and flags informational warnings', () => {
    const native = [
      '# 导出报表',
      '',
      '## 描述',
      '把当前表格导出为 Excel 文件。',
      '',
      '## 触发关键词',
      '- 导出报表',
      '- 导出Excel',
      '',
      '## 操作步骤',
      '1. 点击文件菜单',
      '2. 选择导出为 Excel',
      '',
    ].join('\n')
    const result = validateSkillDraft(native)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(codes(result.warnings)).toContain('no-frontmatter')
    expect(codes(result.warnings)).toContain('no-draft-marker')
  })

  it('reports no-name when neither frontmatter name nor heading exists', () => {
    const content = [
      '---',
      'description: 一个用于测试的描述文本',
      'triggers:',
      '  - "alpha"',
      '  - "beta"',
      '---',
      '',
      '## Steps',
      '',
      '1. 第一步动作',
      '2. 第二步动作',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(false)
    expect(codes(result.errors)).toContain('no-name')
  })

  it('reports no-description when every description source is empty', () => {
    const content = [
      '---',
      'name: some-skill',
      'triggers:',
      '  - "alpha"',
      '  - "beta"',
      '---',
      '',
      '# some-skill',
      '',
      '## Steps',
      '',
      '1. 第一步动作',
      '2. 第二步动作',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(false)
    expect(codes(result.errors)).toContain('no-description')
  })

  it('uses the lead paragraph under the title as description fallback', () => {
    const content = [
      '# 导出报表',
      '',
      '把当前表格导出为 Excel 文件。',
      '',
      '## 触发关键词',
      '- 导出报表',
      '- 导出Excel',
      '',
      '## 操作步骤',
      '1. 点击文件菜单',
      '2. 选择导出为 Excel',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(true)
    expect(codes(result.errors)).not.toContain('no-description')
  })

  it('reports no-trigger when no trigger signal exists', () => {
    const content = [
      '---',
      'name: quiet-skill',
      'description: 一个没有任何触发信号的技能描述',
      '---',
      '',
      '# quiet-skill',
      '',
      '## Steps',
      '',
      '1. 第一步动作',
      '2. 第二步动作',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(false)
    expect(codes(result.errors)).toContain('no-trigger')
  })

  it('treats a when_to_use section as trigger signal with few-triggers warning', () => {
    const content = [
      '---',
      'name: when-skill',
      'description: 依靠触发条件小节提供触发信号的技能',
      'when_to_use: 当用户要求导出当前表格时',
      '---',
      '',
      '# when-skill',
      '',
      '## 触发条件',
      '',
      '当用户要求导出当前表格时',
      '',
      '## Steps',
      '',
      '1. 第一步动作',
      '2. 第二步动作',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(codes(result.warnings)).toContain('few-triggers')
  })

  it('reports no-steps when the steps section is missing or empty', () => {
    const content = [
      '---',
      'name: stepless',
      'description: 一个没有操作步骤的技能描述',
      'triggers:',
      '  - "alpha"',
      '  - "beta"',
      '---',
      '',
      '# stepless',
      '',
      '## Implementation notes',
      '',
      '(draft-only: 待补步骤)',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(false)
    expect(codes(result.errors)).toContain('no-steps')
  })

  it('warns on unterminated frontmatter instead of failing to parse', () => {
    const content = [
      '---',
      'name: broken-frontmatter',
      'description: frontmatter 没有闭合分隔线的草稿内容',
      '',
      '# broken-frontmatter',
      '',
      '## 触发关键词',
      '- alpha',
      '- beta',
      '',
      '## 操作步骤',
      '1. 第一步动作',
      '2. 第二步动作',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(true)
    expect(codes(result.warnings)).toContain('frontmatter-unterminated')
    expect(codes(result.warnings)).not.toContain('no-frontmatter')
  })

  it('warns on few steps, short description and description equal to name', () => {
    const content = [
      '---',
      'name: save',
      'description: save',
      'triggers:',
      '  - "保存"',
      '---',
      '',
      '# save',
      '',
      '## Steps',
      '',
      '1. 点击保存按钮',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(true)
    const warningCodes = codes(result.warnings)
    expect(warningCodes).toContain('few-steps')
    expect(warningCodes).toContain('short-description')
    expect(warningCodes).toContain('desc-eq-name')
    expect(warningCodes).toContain('few-triggers')
  })

  it('does not misclassify a 触发条件 heading as trigger keywords', () => {
    const content = [
      '# 报表技能',
      '',
      '## 描述',
      '把当前表格导出为 Excel 文件。',
      '',
      '## 触发条件',
      '',
      '当用户提到导出报表时',
      '',
      '## 操作步骤',
      '1. 点击文件菜单',
      '2. 选择导出为 Excel',
      '',
    ].join('\n')
    const result = validateSkillDraft(content)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
  })
})
describe('validateInstalledSkill (inc-79 已安装技能宽松口径)', () => {
  it('accepts a well-formed installed skill without errors or warnings', () => {
    const content = [
      '---',
      'name: export-report',
      'description: 把当前表格导出为 Excel 文件并通知用户',
      'triggers:',
      '  - "导出报表"',
      '  - "导出Excel"',
      '---',
      '',
      '# export-report',
      '',
      '## Instructions',
      '',
      '按第三方技能规范,正文完全自由形式。',
      '',
    ].join('\n')
    const result = validateInstalledSkill(content)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('rejects empty content as the only hard error', () => {
    const result = validateInstalledSkill('  \n ')
    expect(result.valid).toBe(false)
    expect(codes(result.errors)).toEqual(['empty-content'])
    expect(result.warnings).toEqual([])
  })

  it('downgrades missing description and triggers to warnings', () => {
    const content = [
      '---',
      'name: only-name',
      '---',
      '',
    ].join('\n')
    const result = validateInstalledSkill(content)
    expect(result.valid).toBe(true)
    const warningCodes = codes(result.warnings)
    expect(warningCodes).toContain('no-description')
    expect(warningCodes).toContain('no-trigger')
    expect(warningCodes).not.toContain('no-name')
  })

  it('flags no-name when neither frontmatter name nor heading exists', () => {
    const content = [
      '---',
      'description: 一个没有名称字段但目录名兜底的技能',
      'when_to_use: 当用户提到导出时',
      '---',
      '',
      '正文。',
      '',
    ].join('\n')
    const result = validateInstalledSkill(content)
    expect(result.valid).toBe(true)
    expect(codes(result.warnings)).toContain('no-name')
  })

  it('does not apply draft-only checks to installed skills', () => {
    // 单步骤、无 draft-only 标注、无示例/陷阱小节 —— 草稿口径会告警,安装口径不告警
    const content = [
      '# 极简技能',
      '',
      '## 描述',
      '只做一件事的技能。',
      '',
      '## 触发关键词',
      '- 极简',
      '',
      '## 操作步骤',
      '1. 做一件事',
      '',
    ].join('\n')
    const installed = validateInstalledSkill(content)
    expect(installed.valid).toBe(true)
    expect(installed.warnings).toEqual([])

    const draft = validateSkillDraft(content)
    expect(draft.warnings.map(w => w.code)).toContain('few-steps')
    expect(draft.warnings.map(w => w.code)).toContain('no-draft-marker')
  })
})
