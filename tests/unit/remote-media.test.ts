// @vitest-environment node

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  MEDIA_REMOTE_MAX_FILENAME_LENGTH,
  deriveRemoteMediaFileName,
  isRemoteMediaUrl,
  loadRemoteMedia,
  type RemoteMediaFetch,
} from '../../electron/core/media/RemoteMedia'

/**
 * inc-341: 远程媒体加载内核单测 —— 协议守卫 / 文件名推导(消毒/截断/contentType 推导)
 * / 流式下载(字节上限/超时/空 body/HTTP 失败/临时目录清理)。
 * openclaw loadWebMedia web 面融合等价纪律。
 */

function countRemoteDirs(): number {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('nw-remote-')).length
}

function cleanupDirOf(filePath: string): void {
  fs.rmSync(path.dirname(filePath), { recursive: true, force: true })
}

function chunksFetch(chunks: Uint8Array[], contentType?: string): RemoteMediaFetch {
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === 'content-type' && contentType ? contentType : null) },
    body: (async function* () {
      for (const chunk of chunks) yield chunk
    })(),
  })
}

describe('inc-341: isRemoteMediaUrl 协议守卫', () => {
  it('http/https 通过(含首尾空白修剪)', () => {
    expect(isRemoteMediaUrl('https://x.example/a.jpg')).toBe(true)
    expect(isRemoteMediaUrl('http://x.example')).toBe(true)
    expect(isRemoteMediaUrl('  https://x.example/a.jpg  ')).toBe(true)
  })

  it('非 http 协议/畸形/非字符串一律诚实拒绝', () => {
    expect(isRemoteMediaUrl('file:///etc/passwd')).toBe(false)
    expect(isRemoteMediaUrl('data:text/plain,hi')).toBe(false)
    expect(isRemoteMediaUrl('ftp://x.example/a')).toBe(false)
    expect(isRemoteMediaUrl('')).toBe(false)
    expect(isRemoteMediaUrl('   ')).toBe(false)
    expect(isRemoteMediaUrl('not a url')).toBe(false)
    expect(isRemoteMediaUrl(42)).toBe(false)
    expect(isRemoteMediaUrl(null)).toBe(false)
    expect(isRemoteMediaUrl(undefined)).toBe(false)
  })
})

describe('inc-341: deriveRemoteMediaFileName 文件名推导', () => {
  it('URL pathname basename(查询/片段剥离)', () => {
    expect(deriveRemoteMediaFileName('https://x.example/a/b/clip.mp4?v=2#frag')).toBe('clip.mp4')
  })

  it('percent 解码(中文文件名还原; 畸形保留原文)', () => {
    expect(deriveRemoteMediaFileName('https://x.example/%E6%8A%A5%E5%91%8A.pdf')).toBe('报告.pdf')
    expect(deriveRemoteMediaFileName('https://x.example/%zz.jpg')).toBe('%zz.jpg')
  })

  it('无扩展名 → contentType 推导; 未知类型不造扩展名', () => {
    expect(deriveRemoteMediaFileName('https://x.example/download', 'image/png; charset=binary')).toBe('download.png')
    expect(deriveRemoteMediaFileName('https://x.example/download')).toBe('download')
    expect(deriveRemoteMediaFileName('https://x.example/download', 'application/octet-stream')).toBe('download')
  })

  it('空路径/纯点名 → remote-media 回退(+ 推导扩展名)', () => {
    expect(deriveRemoteMediaFileName('https://x.example/')).toBe('remote-media')
    expect(deriveRemoteMediaFileName('..')).toBe('remote-media')
    expect(deriveRemoteMediaFileName('..', 'image/jpeg')).toBe('remote-media.jpg')
  })

  it('文件系统非法字符 → _; 控制字符剔除', () => {
    expect(deriveRemoteMediaFileName('https://x.example/a%7Cb.jpg')).toBe('a_b.jpg')
    expect(deriveRemoteMediaFileName('https://x.example/a%01b.jpg')).toBe('ab.jpg')
  })

  it('超长截断保留扩展名', () => {
    const name = deriveRemoteMediaFileName('https://x.example/' + 'a'.repeat(200) + '.jpg')
    expect(name.length).toBeLessThanOrEqual(MEDIA_REMOTE_MAX_FILENAME_LENGTH)
    expect(name.endsWith('.jpg')).toBe(true)
    expect(name.startsWith('aaa')).toBe(true)
  })
})

describe('inc-341: loadRemoteMedia 流式下载', () => {
  it('成功: chunk 拼接/contentType 归一/唯一临时目录/文件命名', async () => {
    const result = await loadRemoteMedia({
      url: 'https://x.example/clip.png',
      maxBytes: 1024,
      fetchImpl: chunksFetch([Buffer.from('abc'), Buffer.from('de')], 'image/png'),
    })
    try {
      expect(result.fileName).toBe('clip.png')
      expect(result.contentType).toBe('image/png')
      expect(result.sizeBytes).toBe(5)
      expect(fs.readFileSync(result.filePath).toString()).toBe('abcde')
      expect(path.basename(path.dirname(result.filePath))).toMatch(/^nw-remote-/)
    } finally {
      cleanupDirOf(result.filePath)
    }
  })

  it('contentType 去参数小写 + 无扩展名推导', async () => {
    const result = await loadRemoteMedia({
      url: 'https://x.example/photo',
      maxBytes: 1024,
      fetchImpl: chunksFetch([Buffer.from('x')], 'IMAGE/GIF; charset=binary'),
    })
    try {
      expect(result.contentType).toBe('image/gif')
      expect(result.fileName).toBe('photo.gif')
    } finally {
      cleanupDirOf(result.filePath)
    }
  })

  it('fetchImpl 收到修剪后 URL 与 AbortSignal', async () => {
    let seenUrl = ''
    let sawSignal = false
    const fetchImpl: RemoteMediaFetch = async (url, init) => {
      seenUrl = url
      sawSignal = init.signal instanceof AbortSignal
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: (async function* () {
          yield Buffer.from('x')
        })(),
      }
    }
    const result = await loadRemoteMedia({ url: '  https://x.example/a.bin  ', maxBytes: 10, fetchImpl })
    try {
      expect(seenUrl).toBe('https://x.example/a.bin')
      expect(sawSignal).toBe(true)
      expect(result.fileName).toBe('a.bin')
    } finally {
      cleanupDirOf(result.filePath)
    }
  })

  it('协议守卫: file:/畸形 URL throw 且不建临时目录', async () => {
    const before = countRemoteDirs()
    await expect(loadRemoteMedia({ url: 'file:///etc/passwd', maxBytes: 1024 })).rejects.toThrow(/http or https/)
    await expect(loadRemoteMedia({ url: 'not a url', maxBytes: 1024 })).rejects.toThrow(/http or https/)
    expect(countRemoteDirs()).toBe(before)
  })

  it('非法 maxBytes/timeoutMs throw', async () => {
    await expect(loadRemoteMedia({ url: 'https://x.example/a', maxBytes: 0 })).rejects.toThrow(/maxBytes/)
    await expect(loadRemoteMedia({ url: 'https://x.example/a', maxBytes: -1 })).rejects.toThrow(/maxBytes/)
    await expect(loadRemoteMedia({ url: 'https://x.example/a', maxBytes: Number.NaN })).rejects.toThrow(/maxBytes/)
    await expect(loadRemoteMedia({ url: 'https://x.example/a', maxBytes: 10, timeoutMs: 0 })).rejects.toThrow(/timeoutMs/)
  })

  it('HTTP 非 2xx throw + 临时目录清理', async () => {
    const before = countRemoteDirs()
    const fetchImpl: RemoteMediaFetch = async () => ({
      ok: false,
      status: 404,
      headers: { get: () => null },
      body: null,
    })
    await expect(loadRemoteMedia({ url: 'https://x.example/gone.png', maxBytes: 1024, fetchImpl })).rejects.toThrow(/HTTP 404/)
    expect(countRemoteDirs()).toBe(before)
  })

  it('body 缺位 throw', async () => {
    const before = countRemoteDirs()
    const fetchImpl: RemoteMediaFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: null,
    })
    await expect(loadRemoteMedia({ url: 'https://x.example/a.png', maxBytes: 1024, fetchImpl })).rejects.toThrow(/no body/)
    expect(countRemoteDirs()).toBe(before)
  })

  it('空 body throw + 临时目录清理', async () => {
    const before = countRemoteDirs()
    await expect(loadRemoteMedia({ url: 'https://x.example/empty.png', maxBytes: 1024, fetchImpl: chunksFetch([]) })).rejects.toThrow(/empty/)
    expect(countRemoteDirs()).toBe(before)
  })

  it('字节超限 throw + 部分文件清理; 恰达上限通过', async () => {
    const before = countRemoteDirs()
    await expect(loadRemoteMedia({ url: 'https://x.example/big.png', maxBytes: 4, fetchImpl: chunksFetch([Buffer.from('abcdef')]) })).rejects.toThrow(/exceeds 4 bytes/)
    expect(countRemoteDirs()).toBe(before)
    const result = await loadRemoteMedia({ url: 'https://x.example/exact.png', maxBytes: 5, fetchImpl: chunksFetch([Buffer.from('abcde')]) })
    try {
      expect(result.sizeBytes).toBe(5)
    } finally {
      cleanupDirOf(result.filePath)
    }
  })

  it('超时中止(AbortSignal 接线)+ 明确报错 + 临时目录清理', async () => {
    const before = countRemoteDirs()
    const fetchImpl: RemoteMediaFetch = async (_url, init) => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      body: (async function* () {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 5_000)
          const onAbort = () => {
            clearTimeout(t)
            reject(new Error('aborted'))
          }
          if (init.signal.aborted) onAbort()
          else init.signal.addEventListener('abort', onAbort, { once: true })
        })
        yield new Uint8Array(0)
      })(),
    })
    await expect(loadRemoteMedia({ url: 'https://x.example/slow.png', maxBytes: 1024, timeoutMs: 30, fetchImpl })).rejects.toThrow(/timed out after 30ms/)
    expect(countRemoteDirs()).toBe(before)
  })
})
