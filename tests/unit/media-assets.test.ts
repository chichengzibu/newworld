// @vitest-environment node
/**
 * 媒体资产加载(mediaAssets)回归 —— 图片占位 v1 的纯逻辑与 fail-closed 边界。
 * 盯的是:魔数识别(不信扩展名)、PNG/JPEG/GIF 尺寸解析、workspace 路径限制、
 * 超大拒绝、非图片拒绝 —— 缺图/坏图/越界绝不生成半成品。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TestHost, TEST_USER_DATA } from './test-host'
import { setHost } from '../../electron/platform/runtime'
import {
  MAX_MEDIA_BYTES,
  gifDimensions,
  jpegDimensions,
  loadImageAsset,
  pngDimensions,
  sniffImageFormat,
} from '../../electron/agent/artifacts/mediaAssets'
import { createTestGif, createTestPng } from './mediaFixtures'

const WORKSPACE = path.join(TEST_USER_DATA, 'workspace')

function pngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function jpegWithSof0(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0,
    0x00, 0x11,
    0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
  ])
}

describe('sniffImageFormat', () => {
  it('PNG 魔数 → png', () => {
    expect(sniffImageFormat(pngHeader(1, 1))).toBe('png')
  })
  it('JPEG 魔数 → jpeg', () => {
    expect(sniffImageFormat(jpegWithSof0(1, 1))).toBe('jpeg')
  })
  it('非图片 / 过短 → null', () => {
    expect(sniffImageFormat(Buffer.from('not an image at all!!!!'))).toBeNull()
    expect(sniffImageFormat(Buffer.from([0x89, 0x50]))).toBeNull()
  })
  it('GIF89a / GIF87a 魔数 → gif', () => {
    expect(sniffImageFormat(createTestGif(4, 4))).toBe('gif')
    const gif87 = Buffer.concat([Buffer.from('GIF87a', 'ascii'), Buffer.alloc(4)])
    expect(sniffImageFormat(gif87)).toBe('gif')
  })
})

describe('pngDimensions / jpegDimensions', () => {
  it('PNG IHDR 宽高', () => {
    expect(pngDimensions(pngHeader(640, 480))).toEqual({ width: 640, height: 480 })
  })
  it('PNG 缺 IHDR / 过短 → null', () => {
    expect(pngDimensions(Buffer.alloc(24))).toBeNull()
    expect(pngDimensions(Buffer.alloc(10))).toBeNull()
  })
  it('JPEG SOF0 宽高', () => {
    expect(jpegDimensions(jpegWithSof0(800, 600))).toEqual({ width: 800, height: 600 })
  })
  it('JPEG 到 SOS 无 SOF / 非 SOI → null', () => {
    expect(jpegDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull()
    expect(jpegDimensions(Buffer.from([0x00, 0x01, 0x02, 0x03]))).toBeNull()
  })
})

describe('gifDimensions', () => {
  it('LSD 宽高(小端 uint16)', () => {
    expect(gifDimensions(createTestGif(320, 240))).toEqual({ width: 320, height: 240 })
  })
  it('缺 LSD(过短)→ null', () => {
    expect(gifDimensions(Buffer.from('GIF89a', 'ascii'))).toBeNull()
    expect(gifDimensions(createTestGif(8, 8).subarray(0, 6))).toBeNull()
  })
  it('非 GIF 魔数 → null', () => {
    expect(gifDimensions(pngHeader(4, 4))).toBeNull()
  })
  it('零宽高 → null', () => {
    const zero = createTestGif(8, 8)
    zero.writeUInt16LE(0, 6)
    expect(gifDimensions(zero)).toBeNull()
  })
})

describe('loadImageAsset', () => {
  beforeEach(() => {
    setHost(new TestHost())
    fs.mkdirSync(WORKSPACE, { recursive: true })
  })
  afterEach(() => {
    for (const f of fs.readdirSync(WORKSPACE)) {
      fs.rmSync(path.join(WORKSPACE, f), { force: true, recursive: true })
    }
  })

  it('workspace 内相对路径的真实 PNG → 加载成功并带回尺寸', async () => {
    const png = createTestPng(120, 80)
    fs.writeFileSync(path.join(WORKSPACE, 'logo.png'), png)
    const r = await loadImageAsset('logo.png')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.asset.format).toBe('png')
    expect(r.asset.width).toBe(120)
    expect(r.asset.height).toBe(80)
    expect(r.asset.buffer.equals(png)).toBe(true)
  })

  it('workspace 内绝对路径 → 加载成功', async () => {
    const png = createTestPng(10, 10)
    fs.writeFileSync(path.join(WORKSPACE, 'abs.png'), png)
    const r = await loadImageAsset(path.join(WORKSPACE, 'abs.png'))
    expect(r.ok).toBe(true)
  })

  it('路径穿越(../../)→ 拒绝', async () => {
    const r = await loadImageAsset('../../evil.png')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('工作区')
  })

  it('workspace 外绝对路径 → 拒绝', async () => {
    // win32 的 C:\ 盘符路径在 POSIX 上是合法相对文件名, 同一字符串测不到同一条
    // 边界; 用各平台自己的绝对路径形态钉住同一语义(词法越界拒绝先于存在性检查)。
    const outside = process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/hostname'
    const r = await loadImageAsset(outside)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('工作区')
  })

  it('文件不存在 → 拒绝', async () => {
    const r = await loadImageAsset('nope.png')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('不存在')
  })

  it('非图片文件(即使 .png 扩展名)→ 按文件头拒绝', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'fake.png'), 'this is text not a png')
    const r = await loadImageAsset('fake.png')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('PNG/JPEG')
  })

  it('workspace 内真实 GIF → 加载成功并带回尺寸与字节', async () => {
    const gif = createTestGif(64, 48)
    fs.writeFileSync(path.join(WORKSPACE, 'anim.gif'), gif)
    const r = await loadImageAsset('anim.gif')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.asset.format).toBe('gif')
    expect(r.asset.width).toBe(64)
    expect(r.asset.height).toBe(48)
    expect(r.asset.buffer.equals(gif)).toBe(true)
  })

  it('非图片文件(即使 .gif 扩展名)→ 拒绝文案含 GIF', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'fake.gif'), 'this is text not a gif')
    const r = await loadImageAsset('fake.gif')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('PNG/JPEG/GIF')
  })

  it('超过 8 MiB → 拒绝', async () => {
    fs.writeFileSync(path.join(WORKSPACE, 'big.png'), Buffer.alloc(MAX_MEDIA_BYTES + 1, 0x89))
    const r = await loadImageAsset('big.png')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('MiB')
  })

  it('空路径 / data: URL → 拒绝', async () => {
    expect((await loadImageAsset('  ')).ok).toBe(false)
    const dataUrl = await loadImageAsset('data:image/png;base64,AAAA')
    expect(dataUrl.ok).toBe(false)
    if (dataUrl.ok) return
    expect(dataUrl.error).toContain('data:')
  })
})
