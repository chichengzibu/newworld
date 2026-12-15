/**
 * New World - SubtitleTranslation 单测(inc-400 字幕翻译产物面)
 *
 * 纯函数面: 内容行提取(srt/vtt 过滤口径) / prompt 构建 / 译文解析(编号剥离 + 行数校验) /
 * 结构保持回注入(时间码零接触) / 目标语言文件名安全化。
 * 编排面(mkdtemp 真 fs + complete 替身缝): 正常落盘 / 补全抛错永不外抛 / 行数不符放弃 /
 * 已存在不覆盖 / 无内容行 / 行数帽 / 文件名安全化派生。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as nodePath from 'node:path'
import {
  extractSubtitleTextLines,
  buildSubtitleTranslationPrompt,
  parseTranslatedLines,
  reinjectTranslatedSubtitle,
  sanitizeSubtitleTranslateTarget,
  translateSubtitleArtifact,
  SUBTITLE_TRANSLATE_MAX_LINES,
  SUBTITLE_TRANSLATE_MAX_TOKENS,
} from '../../electron/channel/SubtitleTranslation'

const SRT = ['1', '00:00:00,000 --> 00:00:02,000', 'hello', ''].join(String.fromCharCode(10))
const VTT = ['WEBVTT', '', '00:00:00.000 --> 00:00:02.000', 'hola', ''].join(String.fromCharCode(10))

describe('extractSubtitleTextLines', () => {
  it('srt: 去 cue 序号/时间码/空行, 内容行按序保留', () => {
    expect(extractSubtitleTextLines(SRT, 'srt')).toEqual(['hello'])
  })

  it('vtt: WEBVTT 头行跳过, 内容行保留', () => {
    expect(extractSubtitleTextLines(VTT, 'vtt')).toEqual(['hola'])
  })

  it('NOTE 块等内容行保留(与 subtitleContentToPlainText 同口径, 不猜语义)', () => {
    const doc = ['WEBVTT', '', 'NOTE', 'comment line', '00:00:01.000 --> 00:00:02.000', 'text'].join(String.fromCharCode(10))
    expect(extractSubtitleTextLines(doc, 'vtt')).toEqual(['NOTE', 'comment line', 'text'])
  })

  it('多行内容保序', () => {
    const doc = ['1', '00:00:00,000 --> 00:00:01,000', 'alpha', '2', '00:00:01,000 --> 00:00:02,000', 'beta'].join(String.fromCharCode(10))
    expect(extractSubtitleTextLines(doc, 'srt')).toEqual(['alpha', 'beta'])
  })
})

describe('buildSubtitleTranslationPrompt', () => {
  it('含目标语言 + 行数约束 + 编号行', () => {
    const p = buildSubtitleTranslationPrompt(['hello', 'world'], 'zh')
    expect(p).toContain('zh')
    expect(p).toContain('2 行')
    expect(p).toContain('1. hello')
    expect(p).toContain('2. world')
  })
})

describe('parseTranslatedLines', () => {
  it('编号前缀剥离: 点号/顿号/半括号形态', () => {
    expect(parseTranslatedLines('1. 你好\n2. 世界', 2)).toEqual(['你好', '世界'])
    expect(parseTranslatedLines('1、你好\n2、世界', 2)).toEqual(['你好', '世界'])
    expect(parseTranslatedLines('1) hi\n2) there', 2)).toEqual(['hi', 'there'])
  })

  it('裸行(无编号)直接通过', () => {
    expect(parseTranslatedLines('你好\n世界', 2)).toEqual(['你好', '世界'])
  })

  it('小数形态不误伤: 3.5 kg 保留原样', () => {
    expect(parseTranslatedLines('3.5 kg is heavy', 1)).toEqual(['3.5 kg is heavy'])
  })

  it('行数不符 → null(全有或全无)', () => {
    expect(parseTranslatedLines('只有一行', 2)).toBeNull()
    expect(parseTranslatedLines('一\n二\n三', 2)).toBeNull()
  })

  it('非字符串 → null', () => {
    expect(parseTranslatedLines(undefined as unknown as string, 1)).toBeNull()
  })
})

describe('reinjectTranslatedSubtitle', () => {
  it('时间码/cue 序号逐字不动, 内容行按序替换', () => {
    const out = reinjectTranslatedSubtitle(SRT, ['你好'], 'srt')
    expect(out).not.toBeNull()
    expect(out!.split(String.fromCharCode(10))).toEqual(['1', '00:00:00,000 --> 00:00:02,000', '你好', ''])
  })

  it('WEBVTT 头保留', () => {
    const out = reinjectTranslatedSubtitle(VTT, ['你好'], 'vtt')
    expect(out!.startsWith('WEBVTT')).toBe(true)
    expect(out).toContain('你好')
  })

  it('行数不符 → null', () => {
    expect(reinjectTranslatedSubtitle(SRT, ['一', '二'], 'srt')).toBeNull()
  })
})

describe('sanitizeSubtitleTranslateTarget', () => {
  it('路径非法字符剥离, CJK 保留', () => {
    expect(sanitizeSubtitleTranslateTarget('en:zh*?')).toBe('enzh')
    expect(sanitizeSubtitleTranslateTarget('简体中文')).toBe('简体中文')
  })

  it('全非法字符 → 空串', () => {
    expect(sanitizeSubtitleTranslateTarget('///' + String.fromCharCode(92).repeat(3))).toBe('')
  })
})

describe('translateSubtitleArtifact 编排', () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc400-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('正常路径: 译文 sidecar 落盘(<基名>.<目标>.srt), 时间码逐字一致', async () => {
    const artifactPath = nodePath.join(root, 'a.srt')
    await writeFile(artifactPath, SRT, 'utf8')
    const complete = vi.fn(async (_prompt: string, _o: { maxTokens: number }) => '你好')
    const res = await translateSubtitleArtifact({ subtitles: SRT, artifactPath, target: 'zh', complete })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.translatedPath).toBe(nodePath.join(root, 'a.zh.srt'))
    const doc = await readFile(res.translatedPath, 'utf8')
    expect(doc.split(String.fromCharCode(10))).toEqual(['1', '00:00:00,000 --> 00:00:02,000', '你好', ''])
    // prompt 纪律: 含目标语言与编号行
    const prompt = complete.mock.calls[0][0]
    expect(prompt).toContain('zh')
    expect(prompt).toContain('1. hello')
    expect(complete.mock.calls[0][1].maxTokens).toBe(SUBTITLE_TRANSLATE_MAX_TOKENS)
  })

  it('补全抛错 → ok:false 永不外抛', async () => {
    const artifactPath = nodePath.join(root, 'a.srt')
    const complete = vi.fn(async () => {
      throw new Error('model boom')
    })
    const res = await translateSubtitleArtifact({ subtitles: SRT, artifactPath, target: 'zh', complete })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('model boom')
  })

  it('行数不符 → ok:false, 不落盘', async () => {
    const artifactPath = nodePath.join(root, 'a.srt')
    const complete = vi.fn(async () => '一\n二')
    const res = await translateSubtitleArtifact({ subtitles: SRT, artifactPath, target: 'zh', complete })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('line count mismatch')
    let exists = true
    try { await readFile(nodePath.join(root, 'a.zh.srt')) } catch { exists = false }
    expect(exists).toBe(false)
  })

  it('译文已存在 → 不覆盖(inc-398 同纪律)', async () => {
    const artifactPath = nodePath.join(root, 'a.srt')
    const translatedPath = nodePath.join(root, 'a.zh.srt')
    await writeFile(translatedPath, 'user content', 'utf8')
    const complete = vi.fn(async () => '你好')
    const res = await translateSubtitleArtifact({ subtitles: SRT, artifactPath, target: 'zh', complete })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('already exists')
    expect(await readFile(translatedPath, 'utf8')).toBe('user content')
  })

  it('无内容行(纯时间码文档) → ok:false', async () => {
    const docOnly = ['1', '00:00:00,000 --> 00:00:02,000', ''].join(String.fromCharCode(10))
    const complete = vi.fn(async () => '')
    const res = await translateSubtitleArtifact({ subtitles: docOnly, artifactPath: nodePath.join(root, 'a.srt'), target: 'zh', complete })
    expect(res.ok).toBe(false)
    expect(complete).not.toHaveBeenCalled()
  })

  it('行数帽 ' + String(SUBTITLE_TRANSLATE_MAX_LINES) + ' → 超出诚实放弃(不调用补全)', async () => {
    const lines = Array.from({ length: SUBTITLE_TRANSLATE_MAX_LINES + 1 }, (_v, i) => 'line-' + String(i))
    const doc = lines.join(String.fromCharCode(10))
    const complete = vi.fn(async () => '')
    const res = await translateSubtitleArtifact({ subtitles: doc, artifactPath: nodePath.join(root, 'a.srt'), target: 'zh', complete })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('cap')
    expect(complete).not.toHaveBeenCalled()
  })

  it('目标语言文件名安全化: 非法字符剥离后派生路径', async () => {
    const artifactPath = nodePath.join(root, 'a.srt')
    const complete = vi.fn(async () => 'hola')
    const res = await translateSubtitleArtifact({ subtitles: SRT, artifactPath, target: 'e:s', complete })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.translatedPath).toBe(nodePath.join(root, 'a.es.srt'))
  })

  it('空文档 → ok:false', async () => {
    const complete = vi.fn(async () => '')
    const res = await translateSubtitleArtifact({ subtitles: '   ', artifactPath: nodePath.join(root, 'a.srt'), target: 'zh', complete })
    expect(res.ok).toBe(false)
  })
})
