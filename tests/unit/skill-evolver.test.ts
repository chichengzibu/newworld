/**
 * SkillEvolver 测试
 *
 * 【守的三条底线】
 *   ① 修订是**增量**的 —— 不能在补充新步骤时把原有步骤弄丢
 *      （整篇重写等于重新生成，会抹掉之前累积的所有修正，GEPA 价值归零）
 *   ② 每次修订前必须留存旧版本 —— 否则改坏了无法回滚
 *   ③ 回滚本身也要记一次修订 —— 否则"回滚后发现更糟"就回不来了
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { SkillEvolver, parseFrontmatter } = await import('../../electron/skill/SkillEvolver')

const SAMPLE = `---
name: analyze-nginx-log
description: 分析 Nginx 访问日志，找出异常请求
when_to_use: 用户要求分析日志或排查异常流量时
---

## 关键词
- nginx
- 日志

## 操作步骤
1. 读取日志文件
2. 解析 JSON 或 common 格式

## 示例
分析 /var/log/nginx/access.log
`

describe('SkillEvolver', () => {
  let dir: string
  let skillFile: string
  const evolver = SkillEvolver.getInstance()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'skill-evolve-'))
    skillFile = join(dir, 'SKILL.md')
    writeFileSync(skillFile, SAMPLE, 'utf8')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('read 能解析 frontmatter 与正文', () => {
    const cur = evolver.read(skillFile)
    expect(cur).not.toBeNull()
    expect(cur!.meta.name).toBe('analyze-nginx-log')
    expect(cur!.meta.revision).toBe(1)
    expect(cur!.body).toContain('## 操作步骤')
  })

  it('修订是增量：原有步骤必须保留', () => {
    const r = evolver.revise(skillFile, ['检查 access.log 中的 404 条目'], '用户纠正：漏了 404 检查')
    expect(r.ok).toBe(true)
    expect(r.revision).toBe(2)

    const after = evolver.read(skillFile)!
    // 原有两条步骤还在
    expect(after.body).toContain('读取日志文件')
    expect(after.body).toContain('解析 JSON 或 common 格式')
    // 新步骤编号接续，不是重新从 1 开始
    expect(after.body).toContain('3. 检查 access.log 中的 404 条目')
  })

  it('修订前留存旧版本（.history 里有快照）', () => {
    evolver.revise(skillFile, ['新步骤'], '测试')
    const hist = evolver.listHistory(skillFile)
    expect(hist.length).toBe(1)
    expect(hist[0].revision).toBe(1)
    expect(existsSync(hist[0].file)).toBe(true)
    // 快照内容是修订前的原文
    expect(readFileSync(hist[0].file, 'utf8')).toContain('## 示例')
  })

  it('多次修订 → revision 递增，历史累积', () => {
    evolver.revise(skillFile, ['步骤A'], '第一次')
    evolver.revise(skillFile, ['步骤B'], '第二次')
    const cur = evolver.read(skillFile)!
    expect(cur.meta.revision).toBe(3)
    const hist = evolver.listHistory(skillFile)
    expect(hist.length).toBe(2)
    // 正文里两条都在
    expect(cur.body).toContain('步骤A')
    expect(cur.body).toContain('步骤B')
  })

  it('回滚能恢复到历史版本，且回滚本身也记一次修订', () => {
    evolver.revise(skillFile, ['不该加的步骤'], '误加')
    const historyBefore = evolver.listHistory(skillFile)
    const rev1File = historyBefore.find((h) => h.revision === 1)!

    const r = evolver.rollback(skillFile, rev1File.file)
    expect(r.ok).toBe(true)
    expect(r.revision).toBe(3) // rev2 是误加，回滚记为 rev3

    const after = evolver.read(skillFile)!
    expect(after.body).not.toContain('不该加的步骤')
    expect(after.body).toContain('## 示例')
    expect(after.meta.revisions!.some((x) => x.source === 'rollback')).toBe(true)
  })

  it('回滚后可再次回滚回来（历史没被销毁）', () => {
    evolver.revise(skillFile, ['步骤X'], '加X')
    const h1 = evolver.listHistory(skillFile)
    const rev1 = h1.find((h) => h.revision === 1)!
    // 回滚到 rev1（rev2 的内容进 history）
    evolver.rollback(skillFile, rev1.file)
    // 现在 history 里应有：rev1 快照 + rev2 快照
    const h2 = evolver.listHistory(skillFile)
    expect(h2.length).toBe(2)
    const rev2 = h2.find((h) => h.revision === 2)!
    // 回滚回 rev2
    const r = evolver.rollback(skillFile, rev2.file)
    expect(r.ok).toBe(true)
    expect(evolver.read(skillFile)!.body).toContain('步骤X')
  })

  it('文件不存在 → 明确报错，不崩', () => {
    const r = evolver.revise(join(dir, 'nope.md'), ['x'], 'test')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('不存在')
  })

  it('空补充内容 → 拒绝，不产生空修订', () => {
    const r = evolver.revise(skillFile, ['', '   '], 'test')
    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有要补充')
    // revision 没变
    expect(evolver.read(skillFile)!.meta.revision).toBe(1)
    expect(evolver.listHistory(skillFile)).toHaveLength(0)
  })

  it('没有操作步骤小节时新建一个', () => {
    writeFileSync(skillFile, `---\nname: x\ndescription: y\nwhen_to_use: z\n---\n\n随便写点内容\n`, 'utf8')
    const r = evolver.revise(skillFile, ['第一步'], '补步骤')
    expect(r.ok).toBe(true)
    expect(evolver.read(skillFile)!.body).toContain('## 操作步骤')
    expect(evolver.read(skillFile)!.body).toContain('1. 第一步')
  })

  it('parseFrontmatter 对无 frontmatter 的文件不崩', () => {
    const r = parseFrontmatter('纯文本没有 frontmatter')
    expect(r.meta).toEqual({})
    expect(r.body).toBe('纯文本没有 frontmatter')
  })

  it('修订与回滚都保留未解析的 frontmatter 字段', () => {
    writeFileSync(skillFile, `---
name: guarded-skill
description: 保留权限字段
when_to_use: 用户要求受控操作时
allowed-tools: [Read, Bash]
user-invocable: true
custom-owner: team-a
---

## 操作步骤
1. 原步骤
`, 'utf8')

    expect(evolver.revise(skillFile, ['新增步骤'], '补充').ok).toBe(true)
    let raw = readFileSync(skillFile, 'utf8')
    expect(raw).toContain('allowed-tools: [Read, Bash]')
    expect(raw).toContain('user-invocable: true')
    expect(raw).toContain('custom-owner: team-a')

    const history = evolver.listHistory(skillFile)
    expect(evolver.rollback(skillFile, history[0].file).ok).toBe(true)
    raw = readFileSync(skillFile, 'utf8')
    expect(raw).toContain('allowed-tools: [Read, Bash]')
    expect(raw).toContain('user-invocable: true')
    expect(raw).toContain('custom-owner: team-a')
  })
})
