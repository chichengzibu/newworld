// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import JSZip from 'jszip'
import { TestHost, TEST_USER_DATA } from './test-host'

const SKILLS_DIR = path.join(TEST_USER_DATA, 'skills')

async function freshLoader() {
  vi.resetModules()
  const runtime = await import('../../electron/platform/runtime')
  runtime.setHost(new TestHost())
  fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
  fs.mkdirSync(SKILLS_DIR, { recursive: true })
  const { SkillLoader } = await import('../../electron/skill/SkillLoader')
  return SkillLoader.getInstance()
}

async function writeZip(name: string, populate: (zip: JSZip) => void): Promise<string> {
  const zip = new JSZip()
  populate(zip)
  const target = path.join(TEST_USER_DATA, name)
  fs.writeFileSync(target, await zip.generateAsync({ type: 'nodebuffer' }))
  return target
}

describe('SkillLoader ZIP import hardening', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('rejects an entry that escapes the extraction root before writing', async () => {
    const loader = await freshLoader()
    const escapedName = `newworld-zip-slip-${process.pid}.txt`
    const escapedPath = path.join(os.tmpdir(), escapedName)
    fs.rmSync(escapedPath, { force: true })
    const zipPath = await writeZip('slip.zip', zip => {
      zip.file('SKILL.md', '---\nname: safe\ndescription: test\n---\n')
      zip.file(`../${escapedName}`, 'escaped')
    })

    const result = await loader.importSkillFromZip(zipPath)

    expect(result.success).toBe(false)
    expect(result.error).toContain('路径越界')
    expect(fs.existsSync(escapedPath)).toBe(false)
    expect(loader.getAllSkills()).toEqual([])
  })

  it('imports a normal skill archive with its bundled resources', async () => {
    const loader = await freshLoader()
    const zipPath = await writeZip('valid.zip', zip => {
      zip.file('example/SKILL.md', '---\nname: Example\ndescription: Archive import test\n---\n## Steps\n1. Verify\n')
      zip.file('example/references/guide.md', '# Guide\n')
    })

    const result = await loader.importSkillFromZip(zipPath)

    expect(result.success).toBe(true)
    expect(result.skillId).toBeTruthy()
    expect(fs.existsSync(path.join(SKILLS_DIR, result.skillId!, 'SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.join(SKILLS_DIR, result.skillId!, 'references', 'guide.md'))).toBe(true)
    expect(loader.getAllSkills()).toHaveLength(1)
  })

  it('rejects an archive with too many entries before extraction', async () => {
    const loader = await freshLoader()
    const zipPath = await writeZip('too-many.zip', zip => {
      zip.file('SKILL.md', '---\nname: Too Many\ndescription: test\n---\n')
      for (let i = 0; i < 2_001; i++) zip.file(`files/${i}.txt`, 'x')
    })

    const result = await loader.importSkillFromZip(zipPath)

    expect(result.success).toBe(false)
    expect(result.error).toContain('条目数')
    expect(loader.getAllSkills()).toEqual([])
  })
})

describe('SkillLoader ZIP import chain hardening (inc-192)', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('rejects an archive with absolute-path entries before extraction', async () => {
    const loader = await freshLoader()
    const zipPath = await writeZip('abs-entry.zip', (zip) => {
      zip.file('SKILL.md', '---\nname: safe\ndescription: test\n---\n')
      zip.file('/abs-evil.txt', 'x')
    })

    const result = await loader.importSkillFromZip(zipPath)

    expect(result.success).toBe(false)
    expect(result.error).toContain('不安全路径')
    expect(loader.getAllSkills()).toEqual([])
  })

  it('rejects an archive with NUL-byte entry names before extraction', async () => {
    const loader = await freshLoader()
    const zipPath = await writeZip('nul-entry.zip', (zip) => {
      zip.file('SKILL.md', '---\nname: safe\ndescription: test\n---\n')
      zip.file('nul\0evil.txt', 'x')
    })

    const result = await loader.importSkillFromZip(zipPath)

    expect(result.success).toBe(false)
    expect(result.error).toContain('不安全路径')
    expect(loader.getAllSkills()).toEqual([])
  })

  it('rejects an archive without any skill document', async () => {
    const loader = await freshLoader()
    const zipPath = await writeZip('no-doc.zip', (zip) => {
      zip.file('readme.txt', 'this archive has no skill doc')
    })

    const result = await loader.importSkillFromZip(zipPath)

    expect(result.success).toBe(false)
    expect(result.error).toContain('未找到')
    expect(loader.getAllSkills()).toEqual([])
  })
})

describe('SkillLoader URL import download cap (inc-192)', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('rejects oversized zip download by content-length before reading the body', async () => {
    const loader = await freshLoader()
    const arrayBufferSpy = vi.fn()
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (k: string) => (k === 'content-length' ? String(128 * 1024 * 1024) : null) },
      arrayBuffer: arrayBufferSpy,
      body: null,
    })) as any
    const r = await loader.importSkillFromUrl('https://evil.example/big.zip')
    expect(r.success).toBe(false)
    expect(r.error).toContain('下载内容超过')
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(loader.getAllSkills()).toEqual([])
  })

  it('readBodyCapped: over-cap stream aborts, within-cap concatenates, no-stream fallback enforces cap', async () => {
    const runtime = await import('../../electron/platform/runtime')
    runtime.setHost(new TestHost())
    const { readBodyCapped } = await import('../../electron/skill/SkillLoader')

    const overRes = {
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(20))
          c.close()
        },
      }),
    } as any
    await expect(readBodyCapped(overRes, 10)).rejects.toThrow('下载内容超过')

    const okRes = {
      body: new ReadableStream({
        start(c) {
          c.enqueue(Uint8Array.from([1, 2, 3, 4, 5]))
          c.enqueue(Uint8Array.from([6, 7, 8, 9, 10]))
          c.close()
        },
      }),
    } as any
    const out = await readBodyCapped(okRes, 10)
    expect(Array.from(out)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

    const fallbackOver = { body: null, arrayBuffer: async () => new Uint8Array(11).buffer } as any
    await expect(readBodyCapped(fallbackOver, 10)).rejects.toThrow('下载内容超过')
  })

  it('imports md skill from stream body (regression)', async () => {
    const loader = await freshLoader()
    const md = '---\nname: Url Skill\ndescription: url import test\n---\n## Steps\n1. Verify\n'
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => null },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(md))
          c.close()
        },
      }),
    })) as any
    const r = await loader.importSkillFromUrl('https://example.com/skill.md')
    expect(r.success).toBe(true)
    expect(r.skillId).toBeTruthy()
    expect(loader.getAllSkills()).toHaveLength(1)
  })

  it('imports zip skill from stream body (regression)', async () => {
    const loader = await freshLoader()
    const zipPath = await writeZip('url-skill.zip', (zip) => {
      zip.file('example/SKILL.md', '---\nname: Url Zip\ndescription: url zip import\n---\n## Steps\n1. Verify\n')
    })
    const zipBytes = fs.readFileSync(zipPath)
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => null },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(zipBytes))
          c.close()
        },
      }),
    })) as any
    const r = await loader.importSkillFromUrl('https://example.com/skill.zip')
    expect(r.success).toBe(true)
    expect(loader.getAllSkills()).toHaveLength(1)
  })
})
