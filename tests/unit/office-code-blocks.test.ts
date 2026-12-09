// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { setHost } from '../../electron/platform/runtime'
import { TestHost, TEST_USER_DATA } from './test-host'
import { CreateArtifactTool } from '../../electron/agent/tools/CreateArtifactTool'
import { parseMarkdownBlocks, splitMarkdownSections } from '../../electron/agent/artifacts/officeContent'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')
const tool = new CreateArtifactTool()

function runContaining(xml: string, needle: string): string {
  const runs = xml.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []
  const hit = runs.find(run => run.includes(needle))
  expect(hit, `no run containing ${needle}`).toBeTruthy()
  return hit as string
}

beforeEach(() => {
  setHost(new TestHost())
  fs.mkdirSync(WORKSPACE, { recursive: true })
})

afterEach(() => {
  for (const name of fs.readdirSync(WORKSPACE)) {
    fs.rmSync(path.join(WORKSPACE, name), { recursive: true, force: true })
  }
})

describe('parseMarkdownBlocks code fences', () => {
  it('parses fenced code blocks with language and surrounding blocks', () => {
    const blocks = parseMarkdownBlocks([
      '# 标题',
      '',
      '```js',
      'const a = 1',
      '```',
      '',
      '收尾段落',
    ].join('\n'))
    expect(blocks).toEqual([
      { kind: 'heading', level: 1, text: '标题' },
      { kind: 'code', lang: 'js', text: 'const a = 1' },
      { kind: 'paragraph', text: '收尾段落' },
    ])
  })

  it('preserves indentation and blank lines inside fences', () => {
    const blocks = parseMarkdownBlocks([
      '```python',
      'def f():',
      '',
      '    return 1',
      '```',
    ].join('\n'))
    expect(blocks).toEqual([
      { kind: 'code', lang: 'python', text: 'def f():\n\n    return 1' },
    ])
  })

  it('supports tilde fences, longer fences and info strings', () => {
    expect(parseMarkdownBlocks('~~~\nabc\n~~~')).toEqual([
      { kind: 'code', lang: '', text: 'abc' },
    ])
    expect(parseMarkdownBlocks('````\n```js\n```\n````')).toEqual([
      { kind: 'code', lang: '', text: '```js\n```' },
    ])
    expect(parseMarkdownBlocks('```python title=demo.py\nprint(1)\n```')).toEqual([
      { kind: 'code', lang: 'python', text: 'print(1)' },
    ])
  })

  it('keeps non-fence lines literal', () => {
    const blocks = parseMarkdownBlocks('正文 ```inline``` 结尾\n\n`` 太短 ``\n\n```foo`bar')
    expect(blocks).toEqual([
      { kind: 'paragraph', text: '正文 ```inline``` 结尾' },
      { kind: 'paragraph', text: '`` 太短 ``' },
      { kind: 'paragraph', text: '```foo`bar' },
    ])
  })

  it('runs an unterminated fence to the end and handles CRLF and empty blocks', () => {
    expect(parseMarkdownBlocks('前言\n\n```js\nx = 1\ny = 2')).toEqual([
      { kind: 'paragraph', text: '前言' },
      { kind: 'code', lang: 'js', text: 'x = 1\ny = 2' },
    ])
    expect(parseMarkdownBlocks('```js\r\nconst a = 1\r\n```')).toEqual([
      { kind: 'code', lang: 'js', text: 'const a = 1' },
    ])
    expect(parseMarkdownBlocks('```\n```')).toEqual([
      { kind: 'code', lang: '', text: '' },
    ])
  })
})

describe('splitMarkdownSections', () => {
  it('splits on blank lines outside fences but not inside them', () => {
    expect(splitMarkdownSections('A\n\n```js\nx\n\ny\n```\n\nB')).toEqual([
      'A',
      '```js\nx\n\ny\n```',
      'B',
    ])
  })

  it('matches the legacy blank-line split without fences', () => {
    expect(splitMarkdownSections('a\n\n \nb\n\n\nc')).toEqual(['a', 'b', 'c'])
    expect(splitMarkdownSections('  a  \n\nb')).toEqual(['a', 'b'])
  })

  it('keeps an unterminated fence in one section', () => {
    expect(splitMarkdownSections('A\n\n```js\nx\n\ny')).toEqual(['A', '```js\nx\n\ny'])
  })
})

describe('document code block rendering', () => {
  it('renders fenced code as shaded monospace paragraphs without literal markers', async () => {
    const result = await tool.execute({
      type: 'document',
      filename: '代码块保真',
      content: [
        '# 部署说明',
        '',
        '执行以下命令：',
        '',
        '```bash',
        'npm run build',
        '',
        '    npm run verify',
        '```',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)

    const zip = await JSZip.loadAsync(fs.readFileSync(result.artifacts![0].path))
    const xml = await zip.file('word/document.xml')!.async('string')

    expect(xml).not.toContain('```')
    expect(xml.match(/<w:shd[^>]*E9EFF5/g) ?? []).toHaveLength(3)
    expect(xml.match(/<w:keepLines\b/g) ?? []).toHaveLength(4)
    expect(runContaining(xml, 'npm run build')).toContain('Consolas')
    expect(runContaining(xml, 'npm run verify')).toContain('Consolas')
    expect(xml).toContain('xml:space="preserve"')
  })
})

describe('presentation code block rendering', () => {
  it('renders a fence with inner blank lines on one slide as a monospace box', async () => {
    const result = await tool.execute({
      type: 'presentation',
      filename: '代码块分页',
      content: [
        '第一页要点',
        '',
        '```python',
        'def f():',
        '',
        '    return 1',
        '```',
        '',
        '第二页要点',
      ].join('\n'),
    })
    expect(result.ok, result.error).toBe(true)

    const zip = await JSZip.loadAsync(fs.readFileSync(result.artifacts![0].path))
    const slideNames = Object.keys(zip.files)
      .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort()
    expect(slideNames).toHaveLength(3)

    const first = await zip.file('ppt/slides/slide1.xml')!.async('string')
    const second = await zip.file('ppt/slides/slide2.xml')!.async('string')
    const third = await zip.file('ppt/slides/slide3.xml')!.async('string')
    expect(first).toContain('第一页要点')
    expect(first).not.toContain('def f')
    expect(second).toContain('def f():')
    expect(second).toContain('return 1')
    expect(second).not.toContain('```')
    expect(second).toContain('Consolas')
    expect(second).toContain('E9EFF5')
    expect(third).toContain('第二页要点')
  })

  it('titles a code-only slide with the fence language', async () => {
    const result = await tool.execute({
      type: 'presentation',
      filename: '纯代码页',
      content: '```js\nconst a = 1\n```',
    })
    expect(result.ok, result.error).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(result.artifacts![0].path))
    const slide = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(slide).toContain('代码示例（js）')
    expect(slide).toContain('const a = 1')
    expect(slide).not.toContain('未命名')
  })

  it('keeps bullets below the code box on the same slide', async () => {
    const result = await tool.execute({
      type: 'presentation',
      filename: '代码要点同页',
      content: '部署清单\n- 先执行构建\n```bash\nnpm run build\n```',
    })
    expect(result.ok, result.error).toBe(true)
    const zip = await JSZip.loadAsync(fs.readFileSync(result.artifacts![0].path))
    const slide = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(slide).toContain('部署清单')
    expect(slide).toContain('先执行构建')
    expect(slide).toContain('npm run build')
    expect(slide).toContain('Consolas')
  })
})
