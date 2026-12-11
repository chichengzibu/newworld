import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { SkillManager } from './SkillManager'
import { validateSkillDraft, type DraftValidationResult } from './SkillDraftValidator'

export interface SkillDraft {
  id: string
  name: string
  description: string
  content: string
  triggers: string[]
  source: 'recording' | 'conversation' | 'template'
  createdAt: number
  /** inc-78: 生成时结构验证结果;errors 为结构缺陷,warnings 为质量提示 */
  validation: DraftValidationResult
}

export interface AutoCreatorInput {
  triggerPhrase: string
  steps: string
  skillName?: string
  /** 【inc-90】可选描述（如 LLM 语义归纳，来自 D5）；未提供或消毒后无效时回落 triggerPhrase */
  description?: string
  /** 【inc-90】可选触发词列表；未提供或消毒后为空时回落 triggerPhrase 切分 */
  triggers?: string[]
}

/**
 * AutoCreator: 把已整理的用户输入渲染为 SKILL.md 草稿。
 * 签名和版本记录由完成全部内容拼装的调用方统一执行，避免同一正文
 * 在追加记忆上下文前先被签名一次。
 */
export class AutoCreator {
  private static instance: AutoCreator
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()

  private constructor() {}

  public static getInstance(): AutoCreator {
    if (!AutoCreator.instance) AutoCreator.instance = new AutoCreator()
    return AutoCreator.instance
  }

  async createSkill(input: AutoCreatorInput): Promise<SkillDraft> {
    const id = randomUUID().slice(0, 8)
    const name = input.skillName ?? this.slugify(input.triggerPhrase)
    // 【inc-90】可选元数据（LLM 语义归纳等）：提供且消毒后有效才用，否则回落触发短语推导（现行为）。
    const description = this.sanitizeDescription(input.description) ?? input.triggerPhrase
    const triggers = this.sanitizeTriggers(input.triggers)
      ?? input.triggerPhrase.split(/[,，;；]/).map(t => t.trim()).filter(Boolean)

    const content = this.renderTemplate(name, description, triggers, input.steps)

    // inc-78: 生成时结构验证——草稿本就 draft-only,验证不阻塞生成,
    // 结果附着在草稿上供调用方(AutoCreator 消费链 / D5 / 日志)如实呈现。
    const validation = validateSkillDraft(content)
    if (!validation.valid) {
      this.log.warn(`AutoCreator: ${name} 草稿结构验证发现 ${validation.errors.length} 个错误: ${validation.errors.map(e => e.code).join(', ')}`)
    }

    const draft: SkillDraft = {
      id,
      name,
      description,
      content,
      triggers,
      source: 'recording',
      createdAt: Date.now(),
      validation,
    }

    void this.bus.publish('skill:auto-created', { id, name })
    this.log.info(`AutoCreator: ${name} 草稿生成`)
    return draft
  }

  async saveDraftToDisk(draft: SkillDraft): Promise<string> {
    const skillsDir = path.join(SkillManager.getSkillsDir(), draft.name)
    if (!fs.existsSync(skillsDir)) fs.mkdirSync(skillsDir, { recursive: true })
    const filePath = path.join(skillsDir, 'SKILL.md')
    fs.writeFileSync(filePath, draft.content, 'utf-8')
    this.log.info(`AutoCreator: ${draft.name} 已保存 ${filePath}`)
    return filePath
  }

  private renderTemplate(name: string, description: string, triggers: string[], steps: string): string {
    const triggerLines = triggers.map(t => `  - "${t}"`).join('\n')
    const triggerHintLines = triggers.map(t => `- 用户说"${t}"时`).join('\n')
    return [
      '---',
      `name: ${name}`,
      `description: ${description}`,
      'version: 1.0.0',
      'triggers:',
      triggerLines,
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
      `# ${name}`,
      '',
      description,
      '',
      '## When to use this skill',
      '',
      triggerHintLines,
      '',
      '## Steps',
      '',
      steps,
      '',
      '## Implementation notes',
      '',
      '(draft-only: 内容由 AutoCreator 根据当前输入渲染。请核对动作、预期结果和失败检查后再启用；该草稿尚未经过可执行链路验证。)',
      '',
    ].join('\n')
  }

  /**
   * 【inc-90】描述消毒：空白/换行折叠为单空格（frontmatter 单行），截断 160 字；
   * 非字符串或空返回 null（调用方回落 triggerPhrase）。
   */
  private sanitizeDescription(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const collapsed = value.replace(/\s+/g, ' ').trim()
    if (!collapsed) return null
    return collapsed.slice(0, 160)
  }

  /**
   * 【inc-90】触发词消毒：去掉引号/换行/反斜杠（模板以双引号内嵌），每条截断 60 字、
   * 去重、最多 6 条；非数组或消毒后为空返回 null（调用方回落 triggerPhrase 切分）。
   */
  private sanitizeTriggers(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null
    const cleaned: string[] = []
    for (const item of value) {
      if (typeof item !== 'string') continue
      const t = item.replace(/[\r\n"\\]/g, '').trim().slice(0, 60)
      if (t && !cleaned.includes(t)) cleaned.push(t)
      if (cleaned.length >= 6) break
    }
    return cleaned.length > 0 ? cleaned : null
  }

  private slugify(text: string): string {
    const slug = text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30)
    return slug || 'skill-' + randomUUID().slice(0, 4)
  }
}
