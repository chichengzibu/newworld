/**
 * New World - InboundSubtitleArtifacts 单测(inc-398 字幕产物消费接线)
 *
 * 纯函数面(格式探测 / 根守卫路径解析 / 告知行有界纪律) + 真实 fs 落盘面
 * (成功 sidecar / 已存在不覆盖 / 根外拒绝 / 空字幕拒绝 / 写失败诚实)。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  subtitleArtifactExtension,
  resolveSubtitleArtifactPath,
  saveSubtitleArtifact,
  formatInboundSubtitleArtifactNotice,
  INBOUND_SUBTITLE_ARTIFACT_NOTICE_MAX,
  INBOUND_SUBTITLE_ARTIFACT_PATH_MAX_CHARS,
} from '../../electron/channel/InboundSubtitleArtifacts'

const SRT = '1\n00:00:00,000 --> 00:00:02,000\nhello\n'
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhola\n'

describe('subtitleArtifactExtension', () => {
  it('WEBVTT 头(大小写不敏感 + 前导空白容忍) → vtt; 其余 → srt', () => {
    expect(subtitleArtifactExtension(VTT)).toBe('vtt')
    expect(subtitleArtifactExtension('  webvtt\n\n00:00:00.000 --> 00:00:01.000')).toBe('vtt')
    expect(subtitleArtifactExtension(SRT)).toBe('srt')
    expect(subtitleArtifactExtension('')).toBe('srt')
  })
})

describe('resolveSubtitleArtifactPath', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc398-art-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('根内源文件 → 同目录同基名 + 格式扩展名(sidecar 约定)', () => {
    const src = path.join(root, 'msg-1', 'a.opus')
    expect(resolveSubtitleArtifactPath(src, SRT, root)).toBe(path.join(root, 'msg-1', 'a.srt'))
    expect(resolveSubtitleArtifactPath(src, VTT, root)).toBe(path.join(root, 'msg-1', 'a.vtt'))
  })

  it('根外 / 无根 / 源即根本身 / 空源 → null(诚实拒绝)', () => {
    const outside = path.join(os.tmpdir(), 'elsewhere', 'a.opus')
    expect(resolveSubtitleArtifactPath(outside, SRT, root)).toBeNull()
    expect(resolveSubtitleArtifactPath(path.join(root, 'a.opus'), SRT, '')).toBeNull()
    expect(resolveSubtitleArtifactPath(root, SRT, root)).toBeNull()
    expect(resolveSubtitleArtifactPath('', SRT, root)).toBeNull()
  })

  it('前缀相似目录不误放(根守卫含分隔符)', () => {
    const sibling = root + '-evil'
    expect(resolveSubtitleArtifactPath(path.join(sibling, 'a.opus'), SRT, root)).toBeNull()
  })

  it('无扩展名源文件 → 全基名 + 扩展名', () => {
    const src = path.join(root, 'audio')
    expect(resolveSubtitleArtifactPath(src, SRT, root)).toBe(path.join(root, 'audio.srt'))
  })
})

describe('saveSubtitleArtifact(真实 fs)', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc398-save-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('成功 → 落盘 utf8 + 尾换行补齐', async () => {
    const src = path.join(root, 'a.opus')
    await writeFile(src, Buffer.alloc(16, 65))
    const res = await saveSubtitleArtifact({ sourcePath: src, subtitles: SRT.trimEnd(), root })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.artifactPath).toBe(path.join(root, 'a.srt'))
      expect(await readFile(res.artifactPath, 'utf8')).toBe(SRT.trimEnd() + '\n')
    }
    // vtt 格式探测联动
    const src2 = path.join(root, 'b.mp4')
    await writeFile(src2, Buffer.alloc(16, 65))
    const res2 = await saveSubtitleArtifact({ sourcePath: src2, subtitles: VTT.trimEnd(), root })
    expect(res2.ok).toBe(true)
    if (res2.ok) expect(res2.artifactPath.endsWith('.vtt')).toBe(true)
  })

  it('已存在 → 诚实跳过不覆盖(用户可见文件不悄悄替换)', async () => {
    const src = path.join(root, 'a.opus')
    await writeFile(src, Buffer.alloc(16, 65))
    const existing = path.join(root, 'a.srt')
    await writeFile(existing, 'user content')
    const res = await saveSubtitleArtifact({ sourcePath: src, subtitles: SRT, root })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('already exists')
    expect(await readFile(existing, 'utf8')).toBe('user content')
  })

  it('空字幕 / 根外源 → 诚实拒绝', async () => {
    const src = path.join(root, 'a.opus')
    await writeFile(src, Buffer.alloc(16, 65))
    const r1 = await saveSubtitleArtifact({ sourcePath: src, subtitles: '  ', root })
    expect(r1.ok).toBe(false)
    const r2 = await saveSubtitleArtifact({ sourcePath: path.join(os.tmpdir(), 'x-a.opus'), subtitles: SRT, root })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error).toContain('outside')
  })

  it('写失败(目录不存在) → ok:false 不抛', async () => {
    const src = path.join(root, 'no-dir', 'a.opus')
    const res = await saveSubtitleArtifact({ sourcePath: src, subtitles: SRT, root })
    expect(res.ok).toBe(false)
  })
})

describe('formatInboundSubtitleArtifactNotice', () => {
  it('空列表 / 全无效项 → 空串(诚实不编造)', () => {
    expect(formatInboundSubtitleArtifactNotice([])).toBe('')
    expect(formatInboundSubtitleArtifactNotice([null as any, { label: 'a', artifactPath: '  ' }])).toBe('')
  })

  it('形态: [入站字幕产物] 语音/视频 选词 + label 兜底', () => {
    const line = formatInboundSubtitleArtifactNotice([
      { label: 'a.opus', artifactPath: 'C:\\media\\a.srt' },
      { label: 'b.mp4', artifactPath: 'C:\\media\\b.srt', itemNoun: 'video' },
      { label: '', artifactPath: 'C:\\media\\c.srt' },
    ])
    expect(line).toContain('[入站字幕产物] 语音 a.opus: 字幕已存: C:\\media\\a.srt')
    expect(line).toContain('视频 b.mp4: 字幕已存: C:\\media\\b.srt')
    expect(line).toContain('语音 未知资源: 字幕已存:')
  })

  it('[inc-400] translated 标志 → 字幕翻译已存文案; 缺省条目文案不变(零回归)', () => {
    const line = formatInboundSubtitleArtifactNotice([
      { label: 'a.opus', artifactPath: 'C:\\media\\a.srt' },
      { label: 'a.opus', artifactPath: 'C:\\media\\a.zh.srt', translated: true },
    ])
    expect(line).toContain('语音 a.opus: 字幕已存: C:\\media\\a.srt')
    expect(line).toContain('语音 a.opus: 字幕翻译已存: C:\\media\\a.zh.srt')
  })

  it('去重聚合(×N) + 封顶 + 溢出折叠 + 路径 200 字符截断', () => {
    expect(INBOUND_SUBTITLE_ARTIFACT_NOTICE_MAX).toBe(3)
    expect(INBOUND_SUBTITLE_ARTIFACT_PATH_MAX_CHARS).toBe(200)
    const notices = [
      { label: 'a.opus', artifactPath: '/m/a.srt' },
      { label: 'a.opus', artifactPath: '/m/a.srt' },
      { label: 'b.opus', artifactPath: '/m/b.srt' },
      { label: 'c.opus', artifactPath: '/m/c.srt' },
      { label: 'd.opus', artifactPath: '/m/d.srt' },
    ]
    const line = formatInboundSubtitleArtifactNotice(notices)
    expect(line).toContain('(×2)')
    expect(line).toContain('还有 1 条字幕产物提示未展示')
    const longPath = '/m/' + 'x'.repeat(300) + '.srt'
    const clipped = formatInboundSubtitleArtifactNotice([{ label: 'a.opus', artifactPath: longPath }])
    expect(clipped).toContain('字幕已存: ' + longPath.slice(0, INBOUND_SUBTITLE_ARTIFACT_PATH_MAX_CHARS))
    expect(clipped).not.toContain('x'.repeat(INBOUND_SUBTITLE_ARTIFACT_PATH_MAX_CHARS - 2))
    expect(clipped.length).toBeLessThan(longPath.length)
  })
})
