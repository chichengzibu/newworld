/**
 * 技能自进化（Skill Self-Improvement）
 * ═══════════════════════════════════════════════════════════════
 * 【这个文件补的是什么】
 * 项目已有完整技能生成链路：
 *   observeExecution → analyzeAndGenerateSkill → saveSkillFromProposal → SKILL.md
 *
 * 但技能**存下来就固定了**。用户在用的过程中发现"这个技能漏了一步"，
 * 只能重新生成一份新的（或手工改文件），没有"在原有基础上修订"的正规路径。
 *
 * Hermes Agent（Nous Research）把这条叫 GEPA —— 技能在使用中持续打磨，
 * 每次修订留版本记录可回滚，能力随时间复利。差距就在这里。
 *
 * 【设计要点】
 *   1. 修订不是覆盖，是"追加版本 + 更新正文"
 *   2. 每次修订前把旧 SKILL.md 存到 .history/<timestamp>.md
 *   3. frontmatter 里维护 revision 计数与 updated_at
 *   4. 回滚 = 从 history 取回，且回滚本身也记一次版本（可再回滚）
 *   5. 修订只做"增量补充"，不做整篇重写 —— 整篇重写等于重新生成，
 *      会丢掉之前累积的所有修正
 */

import { readFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, lstatSync } from 'node:fs'
import { writeFileAtomic } from '../core/atomicWrite'
import { join, dirname } from 'node:path'
import { LogManager } from '../core/LogManager'

export interface SkillRevisionEntry {
  /** 修订时间戳（毫秒） */
  at: number
  /** 这次改了什么（人可读） */
  note: string
  /** 触发来源：观察沉淀 / 用户纠正 / 回滚 */
  source: 'observation' | 'correction' | 'rollback'
  /** 修订后的 revision 号 */
  revision: number
}

export interface SkillFrontmatter {
  name: string
  description: string
  when_to_use: string
  /** 自进化：第几次修订 */
  revision?: number
  updated_at?: string
  /** 修订历史（frontmatter 里只留摘要，全文在 .history/） */
  revisions?: SkillRevisionEntry[]
}

/** 解析 SKILL.md 的 frontmatter（只支持本项目用到的简单 key: value 与数组） */
export function parseFrontmatter(text: string): { meta: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta: Record<string, unknown> = {}
  const lines = m[1].split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const kv = /^(\w+):\s*(.*)$/.exec(line)
    if (!kv) { i++; continue }
    const [, key, rawVal] = kv
    // 数组块（revisions: 后面跟 - 开头行）
    if (rawVal.trim() === '') {
      const arr: unknown[] = []
      let j = i + 1
      while (j < lines.length && /^\s+-\s/.test(lines[j])) {
        const itemText = lines[j].replace(/^\s+-\s/, '')
        try {
          arr.push(JSON.parse(itemText))
        } catch {
          arr.push(itemText)
        }
        j++
      }
      if (arr.length > 0) { meta[key] = arr; i = j; continue }
      meta[key] = ''
      i++
      continue
    }
    meta[key] = rawVal.trim()
    i++
  }
  return { meta, body: m[2] ?? '' }
}

function renderFrontmatter(meta: SkillFrontmatter): string {
  const lines: string[] = ['---']
  lines.push(`name: ${meta.name}`)
  lines.push(`description: ${meta.description}`)
  lines.push(`when_to_use: ${meta.when_to_use}`)
  if (meta.revision !== undefined) lines.push(`revision: ${meta.revision}`)
  if (meta.updated_at) lines.push(`updated_at: ${meta.updated_at}`)
  if (meta.revisions && meta.revisions.length > 0) {
    lines.push('revisions:')
    // 只保留最近 10 条，避免 frontmatter 无限膨胀
    for (const r of meta.revisions.slice(-10)) {
      lines.push(`  - ${JSON.stringify(r)}`)
    }
  }
  lines.push('---')
  return lines.join('\n')
}

/**
 * Update only evolution-owned frontmatter fields while preserving every
 * other line verbatim. A skill may contain security-relevant fields such as
 * `allowed-tools`, `user-invocable`, or app-specific metadata that this
 * module does not parse. Re-serializing the whole block would silently drop
 * those fields during a routine step correction.
 */
function withEvolutionFrontmatter(
  source: string,
  meta: SkillFrontmatter,
  body: string,
): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source)
  if (!match) return `${renderFrontmatter(meta)}\n${body}`

  const kept: string[] = []
  let skippingRevisions = false
  for (const line of match[1].split(/\r?\n/)) {
    if (/^revisions:\s*$/.test(line)) {
      skippingRevisions = true
      continue
    }
    if (skippingRevisions && /^\s+-\s/.test(line)) continue
    skippingRevisions = false
    if (/^(revision|updated_at):/.test(line)) continue
    kept.push(line)
  }

  kept.push(`revision: ${meta.revision ?? 1}`)
  if (meta.updated_at) kept.push(`updated_at: ${meta.updated_at}`)
  if (meta.revisions && meta.revisions.length > 0) {
    kept.push('revisions:')
    for (const revision of meta.revisions.slice(-10)) {
      kept.push(`  - ${JSON.stringify(revision)}`)
    }
  }

  return `---\n${kept.join('\n').trimEnd()}\n---\n${body}`
}

export class SkillEvolver {
  private static instance: SkillEvolver
  private log = LogManager.getInstance()

  public static getInstance(): SkillEvolver {
    if (!SkillEvolver.instance) SkillEvolver.instance = new SkillEvolver()
    return SkillEvolver.instance
  }

  /** history 目录：与 SKILL.md 同级，叫 .history */
  private historyDir(skillFile: string): string {
    return join(dirname(skillFile), '.history')
  }

  /**
   * 读取技能当前状态
   * @returns null 表示文件不存在
   */
  read(skillFile: string): { meta: SkillFrontmatter; body: string; raw: string } | null {
    if (!existsSync(skillFile)) return null
    const raw = readFileSync(skillFile, 'utf8')
    const { meta, body } = parseFrontmatter(raw)
    return {
      meta: {
        name: String(meta.name ?? ''),
        description: String(meta.description ?? ''),
        when_to_use: String(meta.when_to_use ?? ''),
        revision: typeof meta.revision === 'number' ? meta.revision : Number(meta.revision) || 1,
        updated_at: meta.updated_at ? String(meta.updated_at) : undefined,
        revisions: Array.isArray(meta.revisions) ? (meta.revisions as SkillRevisionEntry[]) : [],
      },
      body,
      raw,
    }
  }

  /**
   * 把当前版本快照存进 .history/
   * @returns 快照文件路径
   */
  private snapshot(skillFile: string, revision: number): string {
    const dir = this.historyDir(skillFile)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const target = join(dir, `rev-${revision}-${Date.now()}.md`)
    copyFileSync(skillFile, target)
    return target
  }

  /**
   * 增量修订技能
   *
   * 【为什么是增量】整篇重写 = 重新生成，会丢掉之前所有累积修正。
   * GEPA 的价值恰恰在"每次只补一条"，所以这里只往正文追加/替换局部。
   *
   * @param addition 要补充进"操作步骤"的内容（一句话一条）
   * @param note     这次修订的原因，写进 revision 记录
   */
  revise(
    skillFile: string,
    addition: string[],
    note: string,
    source: SkillRevisionEntry['source'] = 'correction',
  ): { ok: boolean; revision?: number; historyFile?: string; error?: string } {
    try {
      const cur = this.read(skillFile)
      if (!cur) return { ok: false, error: `技能文件不存在：${skillFile}` }

      const prevRev = cur.meta.revision ?? 1
      const added = addition.map((s) => s.trim()).filter(Boolean)
      if (added.length === 0) return { ok: false, error: '没有要补充的内容' }

      // 先校验内容再快照，避免一次失败的空修订留下孤立历史文件。
      const snapshotPath = this.snapshot(skillFile, prevRev)

      // 从正文里抽出"操作步骤"小节，把新步骤追加进去
      let body = cur.body
      const stepSectionRe = /(##\s*操作步骤\s*\r?\n)([\s\S]*?)(?=\r?\n##\s|\s*$)/
      const m = stepSectionRe.exec(body)
      if (m) {
        const existing = m[2].trimEnd()
        const lastNum = Math.max(
          0,
          ...existing
            .split(/\r?\n/)
            .map((l) => /^(\d+)\./.exec(l.trim()))
            .filter(Boolean)
            .map((x) => Number((x as RegExpExecArray)[1])),
        )
        const newLines = added.map((s, i) => `${lastNum + i + 1}. ${s}`).join('\n')
        body = body.replace(stepSectionRe, `$1${existing}\n${newLines}\n`)
      } else {
        // 没有操作步骤小节就新建一个
        body = `${body.trimEnd()}\n\n## 操作步骤\n${added.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n`
      }

      const nextRev = prevRev + 1
      const entry: SkillRevisionEntry = {
        at: Date.now(),
        note,
        source,
        revision: nextRev,
      }
      const nextMeta: SkillFrontmatter = {
        ...cur.meta,
        revision: nextRev,
        updated_at: new Date().toISOString(),
        revisions: [...(cur.meta.revisions ?? []), entry],
      }

      // 原子写：技能文件是唯一副本，写到一半被强杀会让技能彻底坏掉
      writeFileAtomic(skillFile, withEvolutionFrontmatter(cur.raw, nextMeta, body))
      this.log.info('[SkillEvolver] 技能已修订', {
        file: skillFile,
        from: prevRev,
        to: nextRev,
        note,
        added: added.length,
      })
      return { ok: true, revision: nextRev, historyFile: snapshotPath }
    } catch (e) {
      this.log.error('[SkillEvolver] 修订失败', e)
      return { ok: false, error: String(e) }
    }
  }

  /** 列出可回滚的历史版本（从新到旧） */
  listHistory(skillFile: string): Array<{ file: string; revision: number; at: number }> {
    const dir = this.historyDir(skillFile)
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => {
        const m = /^rev-(\d+)-(\d+)\.md$/.exec(f)
        if (!m) return null
        const file = join(dir, f)
        try {
          if (!lstatSync(file).isFile()) return null
        } catch {
          return null
        }
        return { file, revision: Number(m[1]), at: Number(m[2]) }
      })
      .filter((x): x is { file: string; revision: number; at: number } => x !== null)
      .sort((a, b) => b.at - a.at)
  }

  /**
   * 回滚到某个历史版本。
   * 【注意】回滚本身也记一次修订 —— 否则"回滚了发现更糟"就无法再回滚回来。
   */
  rollback(skillFile: string, targetHistoryFile: string): { ok: boolean; revision?: number; error?: string } {
    try {
      if (!existsSync(targetHistoryFile)) return { ok: false, error: '历史版本不存在' }
      const cur = this.read(skillFile)
      if (!cur) return { ok: false, error: '当前技能文件不存在' }

      const prevRev = cur.meta.revision ?? 1
      this.snapshot(skillFile, prevRev) // 先存当前状态

      const restored = readFileSync(targetHistoryFile, 'utf8')
      const parsed = parseFrontmatter(restored)
      const nextRev = prevRev + 1
      const entry: SkillRevisionEntry = {
        at: Date.now(),
        note: `回滚到 rev-${/(\d+)/.exec(targetHistoryFile)?.[1] ?? '?'}`,
        source: 'rollback',
        revision: nextRev,
      }
      const nextMeta: SkillFrontmatter = {
        name: String(parsed.meta.name ?? cur.meta.name),
        description: String(parsed.meta.description ?? cur.meta.description),
        when_to_use: String(parsed.meta.when_to_use ?? cur.meta.when_to_use),
        revision: nextRev,
        updated_at: new Date().toISOString(),
        revisions: [...(cur.meta.revisions ?? []), entry],
      }
      // 原子写：回滚同样是整文件覆盖，必须原子
      writeFileAtomic(skillFile, withEvolutionFrontmatter(restored, nextMeta, parsed.body))
      this.log.info('[SkillEvolver] 技能已回滚', { file: skillFile, to: targetHistoryFile, revision: nextRev })
      return { ok: true, revision: nextRev }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  }
}
