/**
 * inc-79 技能结构健康检查 —— SkillLoader 集成
 * ═══════════════════════════════════════════════════════════════
 * 启动加载与所有导入(文件/URL/ZIP/目录)都汇聚到 loadSkill,
 * 这里钉住「quality 附着到技能条目」的完整链路:
 *   ① 良构技能 → valid 且零告警
 *   ② 缺描述/触发信号 → 告警但不影响加载与启用(fail-soft)
 *   ③ 空文档 → empty-content 结构缺陷
 *   ④ NW 原生中文格式 → 与 frontmatter 格式同口径
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getHost } from '../../electron/platform/runtime'
import { SkillLoader } from '../../electron/skill/SkillLoader'
import { ConfigStore } from '../../electron/core/ConfigStore'

const TEST_USER_DATA = getHost().getPath('userData')
const SKILLS_DIR = path.join(TEST_USER_DATA, 'skills')

const OK_ID = `quality-ok-${process.pid}`
const BAD_ID = `quality-bad-${process.pid}`
const EMPTY_ID = `quality-empty-${process.pid}`
const NATIVE_ID = `quality-native-${process.pid}`

function writeSkill(id: string, content: string): void {
  const dir = path.join(SKILLS_DIR, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), content, 'utf-8')
}

function resetLoader() {
  ;(SkillLoader as unknown as { instance: SkillLoader | null }).instance = null
}

describe('inc-79 技能加载侧结构健康检查', () => {
  beforeEach(() => {
    fs.mkdirSync(SKILLS_DIR, { recursive: true })
    resetLoader()
  })

  afterEach(() => {
    resetLoader()
    for (const id of [OK_ID, BAD_ID, EMPTY_ID, NATIVE_ID]) {
      const dir = path.join(SKILLS_DIR, id)
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
    }
    try { ConfigStore.getInstance().set('skills.extraDirs', []) } catch { /* ignore */ }
  })

  it('attaches a clean quality result to a well-formed skill', () => {
    writeSkill(OK_ID, [
      '---',
      'name: 良构技能',
      'description: 一个结构完整的已安装技能',
      'triggers:',
      '  - "导出报表"',
      '  - "导出Excel"',
      '---',
      '',
      '## Instructions',
      '',
      '按规范执行。',
      '',
    ].join('\n'))

    const loader = SkillLoader.getInstance()
    loader.reloadSkills()

    const skill = loader.getSkill(OK_ID)
    expect(skill).toBeDefined()
    expect(skill!.quality?.valid).toBe(true)
    expect(skill!.quality?.errors).toEqual([])
    expect(skill!.quality?.warnings).toEqual([])
  })

  it('flags missing description and triggers as warnings without blocking load', () => {
    writeSkill(BAD_ID, [
      '---',
      'name: 缺信息技能',
      '---',
      '',
    ].join('\n'))

    const loader = SkillLoader.getInstance()
    loader.reloadSkills()

    const skill = loader.getSkill(BAD_ID)
    expect(skill).toBeDefined()
    expect(skill!.enabled).toBe(true)
    expect(skill!.quality?.valid).toBe(true)
    const warningCodes = (skill!.quality?.warnings ?? []).map(w => w.code)
    expect(warningCodes).toContain('no-description')
    expect(warningCodes).toContain('no-trigger')
  })

  it('reports empty documents as a structural error', () => {
    writeSkill(EMPTY_ID, '   \n')

    const loader = SkillLoader.getInstance()
    loader.reloadSkills()

    const skill = loader.getSkill(EMPTY_ID)
    expect(skill).toBeDefined()
    expect(skill!.quality?.valid).toBe(false)
    expect((skill!.quality?.errors ?? []).map(e => e.code)).toEqual(['empty-content'])
  })

  it('applies the same quality checks to New World native format', () => {
    writeSkill(NATIVE_ID, [
      '# 原生格式技能',
      '',
      '## 描述',
      'New World 原生中文格式,无 frontmatter。',
      '',
      '## 触发关键词',
      '- 原生格式',
      '',
      '## 操作步骤',
      '1. 做一件事',
      '',
    ].join('\n'))

    const loader = SkillLoader.getInstance()
    loader.reloadSkills()

    const skill = loader.getSkill(NATIVE_ID)
    expect(skill).toBeDefined()
    expect(skill!.quality?.valid).toBe(true)
    expect(skill!.quality?.warnings).toEqual([])
  })
})