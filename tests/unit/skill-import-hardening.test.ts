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
