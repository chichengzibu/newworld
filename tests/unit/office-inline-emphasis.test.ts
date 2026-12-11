// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { setHost } from '../../electron/platform/runtime'
import { TestHost, TEST_USER_DATA } from './test-host'
import { CreateArtifactTool } from '../../electron/agent/tools/CreateArtifactTool'
import { parseInlineEmphasis } from '../../electron/agent/artifacts/officeContent'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')
const tool = new CreateArtifactTool()

function runContaining(xml: string, needle: string): string {
  const runs = xml.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []
  const hit = runs.find(run => run.includes(needle))
  expect(hit, `no run containing ${needle}`).toBeTruthy()
  return hit as string
}

describe('parseInlineEmphasis', () => {
  it('splits bold / italic / bold-italic / code into styled spans', () => {
    expect(parseInlineEmphasis('这是**重点**内容')).toEqual([
      { text: '这是' }, { text: '重点', bold: true }, { text: '内容' },
    ])
    expect(parseInlineEmphasis('*斜体*')).toEqual([{ text: '斜体', italics: true }])
    expect(parseInlineEmphasis('***重点斜体***')).toEqual([{ text: '重点斜体', bold: true, italics: true }])
    expect(parseInlineEmphasis('执行`npm run`命令')).toEqual([
      { text: '执行' }, { text: 'npm run', code: true }, { text: '命令' },
    ])
  })

  it('keeps plain text, unmatched markers and space-delimited asterisks literal', () => {
    expect(parseInlineEmphasis('普通文本')).toEqual([{ text: '普通文本' }])
    expect(parseInlineEmphasis('**未闭合')).toEqual([{ text: '**未闭合' }])
    expect(parseInlineEmphasis('5 * 3 * 4')).toEqual([{ text: '5 * 3 * 4' }])
    expect(parseInlineEmphasis('foo_bar_baz')).toEqual([{ text: 'foo_bar_baz' }])
    expect(parseInlineEmphasis('')).toEqual([])
  })

  it('protects asterisks inside code spans and allows internal spaces in bold', () => {
    expect(parseInlineEmphasis('`a*b`')).toEqual([{ text: 'a*b', code: true }])
    expect(parseInlineEmphasis('**重点 内容**')).toEqual([{ text: '重点 内容', bold: true }])
  })
})

describe('document inline emphasis rendering', () => {
  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })

  afterEach(() => {
    for (const name of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, name), { recursive: true, force: true })
    }
  })

  it('renders bold/italic/code as styled runs without literal markers', async () => {
    const result = await tool.execute({
      type: 'document',
      filename: '行内样式保真',
      content: [
        '# 月度报告**要点**',
        '',
        '本月营收**增长 20%**，环比*稳步上升*，详见`revenue.csv`。',
        '',
        '- 第一**关键**结论',
        '',
        '| 指标 | 说明 |',
        '| --- | --- |',
        '| 营收 | **创历史新高** |',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)

    const zip = await JSZip.loadAsync(fs.readFileSync(result.artifacts![0].path))
    const xml = await zip.file('word/document.xml')!.async('string')

    expect(xml).not.toContain('**增长 20%**')
    expect(xml).not.toContain('*稳步上升*')
    expect(xml).not.toContain('**要点**')
    expect(xml).not.toContain('**关键**')
    expect(xml).not.toContain('**创历史新高**')

    expect(runContaining(xml, '增长 20%')).toContain('<w:b/>')
    expect(runContaining(xml, '稳步上升')).toContain('<w:i/>')
    expect(runContaining(xml, 'revenue.csv')).toContain('Consolas')
    expect(runContaining(xml, '创历史新高')).toContain('<w:b/>')
  })
})
