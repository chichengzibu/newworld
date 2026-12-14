import { describe, it, expect } from 'vitest'
import {
  splitInboundVideos,
  offloadInboundVideoDescriptions,
  formatInboundVideoUnderstanding,
  videoFramePathsToDataUrls,
  INBOUND_VIDEO_OFFLOAD_MAX_COUNT,
  INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO,
  INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS,
  INBOUND_VIDEO_OFFLOAD_MAX_CHARS,
  INBOUND_VIDEO_OFFLOAD_MAX_BYTES,
} from '../../electron/channel/InboundVideoOffload'
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

/**
 * inc-389: 视频抽帧理解面单元测试 —— 单读单遍分拆(根守卫/常规文件/尺寸帽) +
 * 逐项理解(抽帧缝/描述缝 DI + 超时 + 诚实跳过 + 暂存清理) + 理解行 + dataUrl。
 * 预算面 openclaw video 取齐(120s / 500 字符 / 50MB; 取证 inc324 文档活体)。
 */

describe('inc-389: 视频卸载常量与纪律', () => {
  it('常量钉死(openclaw video 预算面)', () => {
    expect(INBOUND_VIDEO_OFFLOAD_MAX_COUNT).toBe(2)
    expect(INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO).toBe(4)
    expect(INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS).toBe(120_000)
    expect(INBOUND_VIDEO_OFFLOAD_MAX_CHARS).toBe(500)
    expect(INBOUND_VIDEO_OFFLOAD_MAX_BYTES).toBe(50 * 1024 * 1024)
  })
})

describe('inc-389: splitInboundVideos 单读单遍分拆', () => {
  it('视频事实 → 候选; 非视频/缺 path/缺文件诚实跳过', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-split-'))
    try {
      const file = path.join(root, 'a.mp4')
      await writeFile(file, Buffer.from('fake-video'))
      const out = await splitInboundVideos({
        media: [
          { kind: 'video', fileName: 'a.mp4', path: file },
          { kind: 'image', fileName: 'b.png', path: file },
          { kind: 'video', fileName: 'c.mp4' },
          { kind: 'video', fileName: 'd.mp4', path: path.join(root, 'missing.mp4') },
        ],
        root,
      })
      expect(out.candidates).toHaveLength(1)
      expect(out.candidates[0].videoPath).toBe(file)
      expect(typeof out.candidates[0].label).toBe('string')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('根守卫: 根外路径拒绝; root 缺位 → 空', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-root-'))
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-outside-'))
    try {
      const outside = path.join(outsideDir, 'x.mp4')
      await writeFile(outside, Buffer.from('x'))
      const out = await splitInboundVideos({ media: [{ kind: 'video', path: outside }], root })
      expect(out.candidates).toHaveLength(0)
      const out2 = await splitInboundVideos({ media: [{ kind: 'video', path: outside }] })
      expect(out2.candidates).toHaveLength(0)
    } finally {
      await rm(outsideDir, { recursive: true, force: true })
      await rm(root, { recursive: true, force: true })
    }
  })

  it('封顶 INBOUND_VIDEO_OFFLOAD_MAX_COUNT = 2', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-cap-'))
    try {
      const media: Array<Record<string, unknown>> = []
      for (let i = 0; i < 3; i += 1) {
        const file = path.join(root, 'v' + String(i) + '.mp4')
        await writeFile(file, Buffer.from('x'))
        media.push({ kind: 'video', fileName: 'v' + String(i) + '.mp4', path: file })
      }
      const out = await splitInboundVideos({ media, root })
      expect(out.candidates).toHaveLength(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('inc-389: offloadInboundVideoDescriptions 逐项理解', () => {
  const cand = (label: string, videoPath: string) => ({ label, videoPath })

  it('正常 → 每视频抽帧+描述 → 结果行; 暂存确定性清理', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-off-'))
    try {
      const seen: string[] = []
      const out = await offloadInboundVideoDescriptions({
        candidates: [cand('a.mp4', '/fake/a.mp4'), cand('b.mp4', '/fake/b.mp4')],
        stagingRoot: root,
        extractFrames: async (inputPath, outputDir) => {
          seen.push(inputPath)
          const p = path.join(outputDir, 'frame-000.jpg')
          await writeFile(p, Buffer.from('frame'))
          return [p]
        },
        describeFrames: async (framePaths) => 'desc of ' + String(framePaths.length),
      })
      expect(seen).toEqual(['/fake/a.mp4', '/fake/b.mp4'])
      expect(out).toEqual([
        { label: 'a.mp4', description: 'desc of 1' },
        { label: 'b.mp4', description: 'desc of 1' },
      ])
      const entries = await readdir(root)
      expect(entries).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('抽帧 throw / 描述 throw / 空描述 → 诚实跳过', async () => {
    const out = await offloadInboundVideoDescriptions({
      candidates: [
        cand('a.mp4', '/fake/a.mp4'),
        cand('b.mp4', '/fake/b.mp4'),
        cand('c.mp4', '/fake/c.mp4'),
      ],
      extractFrames: async (inputPath) => {
        if (inputPath === '/fake/a.mp4') throw new Error('ffmpeg missing')
        if (inputPath === '/fake/b.mp4') return ['/fake/frame-b.jpg']
        return ['/fake/frame-c.jpg']
      },
      describeFrames: async (framePaths) => {
        if (framePaths[0] === '/fake/frame-b.jpg') throw new Error('vision down')
        return ''
      },
    })
    expect(out).toEqual([])
  })

  it('maxChars 截断 + maxCount 封顶', async () => {
    const out = await offloadInboundVideoDescriptions({
      candidates: [
        cand('a.mp4', '/fake/a.mp4'),
        cand('b.mp4', '/fake/b.mp4'),
        cand('c.mp4', '/fake/c.mp4'),
      ],
      maxCount: 1,
      maxChars: 5,
      extractFrames: async () => ['/fake/frame.jpg'],
      describeFrames: async () => 'longdesc12345',
    })
    expect(out).toEqual([{ label: 'a.mp4', description: 'longd' }])
  })

  it('超时 → 诚实跳过', async () => {
    const out = await offloadInboundVideoDescriptions({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      timeoutMs: 30,
      extractFrames: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return ['/fake/frame.jpg']
      },
      describeFrames: async () => 'x',
    })
    expect(out).toEqual([])
  })
})

describe('inc-389: formatInboundVideoUnderstanding 理解行', () => {
  it('形态 + 空 + 无效', () => {
    expect(formatInboundVideoUnderstanding([
      { label: 'a.mp4', description: 'desc1' },
      { label: 'b.mp4', description: 'desc2' },
    ])).toBe('[入站视频理解] 视频 a.mp4: desc1 / 视频 b.mp4: desc2')
    expect(formatInboundVideoUnderstanding([])).toBe('')
    expect(formatInboundVideoUnderstanding(null as never)).toBe('')
    expect(formatInboundVideoUnderstanding([{ label: '', description: '' }])).toBe('')
  })
})

describe('inc-389: videoFramePathsToDataUrls', () => {
  it('帧文件 → jpeg dataUrl(空项跳过)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-url-'))
    try {
      const p = path.join(root, 'frame-000.jpg')
      await writeFile(p, Buffer.from('abc'))
      const out = await videoFramePathsToDataUrls([p, ''])
      expect(out).toHaveLength(1)
      expect(out[0]).toBe('data:image/jpeg;base64,' + Buffer.from('abc').toString('base64'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
