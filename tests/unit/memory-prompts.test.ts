/**
 * MemoryPrompts 提示词契约测试(inc-213) —— 三件事:
 *   ① 构建器逐字迁移钉住: 编号起点/截断/分节结构/上限与 MemoryDistiller 原逻辑一致;
 *   ② system 提示词契约标记在场: JSON 形状 + 类别白名单 + factIndex 语义(改契约必须重跑评测的护栏);
 *   ③ 防漂移源码检查: MemoryDistiller 不再内联这两个常量, 必须引用 MemoryPrompts 构建器
 *      —— 生产链路与真实模型评测基线共用同一份提示词, 手抄漂移是评测失效的根因。
 */
// @vitest-environment node
import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
  GRAPH_EXTRACT_SYSTEM_PROMPT,
  COMMUNITY_SUMMARY_SYSTEM_PROMPT,
  buildGraphExtractUserPrompt,
  buildCommunityUserPrompt,
} from '../../electron/hermes/MemoryPrompts'

describe('MemoryPrompts: 图谱抽取 user 载荷(逐字迁移钉住)', () => {
  it('事实从 0 编号 + trim + 200 字截断, 换行连接', () => {
    const facts = [
      { id: 'a', value: '  我现在在用 Electron。  ' },
      { id: 'b', value: 'x'.repeat(250) },
    ]
    const expected = ['0. 我现在在用 Electron。', '1. ' + 'x'.repeat(200)].join('\n')
    expect(buildGraphExtractUserPrompt(facts)).toBe(expected)
  })

  it('空数组 → 空串(调用方已挡空批, 构建器不越权)', () => {
    expect(buildGraphExtractUserPrompt([])).toBe('')
  })

  it('null/undefined 值按空串处理(与旧逻辑 (f.value ?? "") 一致)', () => {
    const facts = [{ id: 'a', value: '' as string }, { id: 'b', value: '  ' }]
    expect(buildGraphExtractUserPrompt(facts)).toBe('0. \n1. ')
  })
})

describe('MemoryPrompts: 社区摘要 user 载荷(逐字迁移钉住)', () => {
  it('实体/关系分节 + 成员 1 起编号 + 关系三元组箭头行', () => {
    const members = [
      { name: 'New World', kind: 'project' },
      { name: 'Alice', kind: 'person' },
    ]
    const relations = [{ from: 'Alice', to: 'New World', label: '负责' }]
    const expected = [
      '## 实体',
      '1. New World (project)',
      '2. Alice (person)',
      '## 关系',
      'Alice --负责--> New World',
    ].join('\n')
    expect(buildCommunityUserPrompt(members, relations)).toBe(expected)
  })

  it('关系为空 → 显式 (无) 标注', () => {
    const expected = ['## 实体', '1. Vite (tool)', '## 关系', '(无)'].join('\n')
    expect(buildCommunityUserPrompt([{ name: 'Vite', kind: 'tool' }], [])).toBe(expected)
  })

  it('成员上限 30 / 关系上限 40(防提示词膨胀)', () => {
    const members = Array.from({ length: 35 }, (_, i) => ({ name: 'E' + i, kind: 'other' }))
    const relations = Array.from({ length: 45 }, (_, i) => ({ from: 'A', to: 'B' + i, label: 'l' }))
    const lines = buildCommunityUserPrompt(members, relations).split('\n')
    expect(lines.filter((l) => /^\d+\. E/.test(l)).length).toBe(30)
    expect(lines.filter((l) => l.includes('--l-->')).length).toBe(40)
  })
})

describe('MemoryPrompts: system 提示词契约标记', () => {
  it('抽取契约: JSON 形状 + 类别白名单 + factIndex 语义 + 只输出 JSON 纪律', () => {
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('"entities"')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('"relations"')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('person(人员)/tool(工具)/project(项目)/place(地点)/org(组织)/concept(概念)/other(其他)')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('factIndex')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('只输出一个 JSON 对象')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('{"entities":[],"relations":[]}')
  })

  it('摘要契约: JSON 形状 + 不虚构纪律 + 稀疏兜底', () => {
    expect(COMMUNITY_SUMMARY_SYSTEM_PROMPT).toContain('"title"')
    expect(COMMUNITY_SUMMARY_SYSTEM_PROMPT).toContain('"summary"')
    expect(COMMUNITY_SUMMARY_SYSTEM_PROMPT).toContain('不要虚构')
    expect(COMMUNITY_SUMMARY_SYSTEM_PROMPT).toContain('只输出一个 JSON 对象')
    expect(COMMUNITY_SUMMARY_SYSTEM_PROMPT).toContain('{"title":"","summary":""}')
  })
})

describe('MemoryPrompts: 图谱抽取契约 v2(inc-216 规则标记在场)', () => {
  it('第一人称锚点: 代词解析为「用户」实体', () => {
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('「我/本人/me」一律解析为实体「用户」')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('代词本身不作为实体名')
  })

  it('谓词规范原则: 简洁规范 + 句面压缩 + 同批同标签', () => {
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('谓词简洁规范')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('压缩句面形式')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('同一关系在本批内用同一标签')
  })

  it('否定纪律: 不再/没有/从不 不抽正向关系', () => {
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('否定不抽')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('不再/没有/从不')
  })

  it('状态更新: 新状态关系 + 原状态同句断言一并抽出 + 不互相覆盖', () => {
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('改为/换成/迁移到')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('抽新状态关系')
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('不互相覆盖')
  })

  it('JSON 契约形状不变(inc-213 红线: 解析侧 parseGraphExtraction 零改动)', () => {
    expect(GRAPH_EXTRACT_SYSTEM_PROMPT).toContain('{"entities":[{"name":"实体名","kind":"类别"}],"relations":[{"from":"实体A名","to":"实体B名","label":"关系","confidence":0.9,"factIndex":0}]}')
  })
})

describe('MemoryPrompts: 防漂移源码检查(inc-213 重构边界)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'hermes', 'MemoryDistiller.ts'), 'utf8')

  it('MemoryDistiller 不再内联图谱抽取/社区摘要 system 常量', () => {
    expect(src).not.toMatch(/const GRAPH_EXTRACT_SYSTEM_PROMPT = `/)
    expect(src).not.toMatch(/const COMMUNITY_SUMMARY_SYSTEM_PROMPT = `/)
  })

  it('MemoryDistiller 从 MemoryPrompts 引入常量与构建器, 调用点使用构建器', () => {
    expect(src).toMatch(/import \{[^}]*GRAPH_EXTRACT_SYSTEM_PROMPT[^}]*\} from '\.\/MemoryPrompts'/)
    expect(src).toMatch(/import \{[^}]*buildGraphExtractUserPrompt[^}]*\} from '\.\/MemoryPrompts'/)
    expect(src).toMatch(/import \{[^}]*buildCommunityUserPrompt[^}]*\} from '\.\/MemoryPrompts'/)
    expect(src).toContain('buildGraphExtractUserPrompt(facts)')
    expect(src).toContain('buildCommunityUserPrompt(members, relations)')
  })

  it('迁移范围外: 冲突裁决提示词仍内联(adjudicateConflict 不在本批)', () => {
    expect(src).toMatch(/const CONFLICT_SYSTEM_PROMPT = `/)
  })
})
