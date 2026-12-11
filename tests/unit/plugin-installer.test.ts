// @vitest-environment node
/**
 * PluginInstaller ZIP 安装测试(本地安装 v1)
 * 盯的是加固与诚实失败:zip-slip 拒绝、符号链接拒绝、清单唯一性、
 * 入口存在性、id 冲突拒绝、条目数上限;成功路径提交到 pluginsDir/<id>/。
 * 解压机制与技能包共用 core/safeArchive,这里只验插件域口径。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import JSZip from 'jszip'
import { TestHost, TEST_USER_DATA } from './test-host'

const PLUGINS_DIR = path.join(TEST_USER_DATA, 'plugins')

async function freshInstaller() {
  vi.resetModules()
  const runtime = await import('../../electron/platform/runtime')
  runtime.setHost(new TestHost())
  fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
  fs.mkdirSync(PLUGINS_DIR, { recursive: true })
  const { PluginInstaller } = await import('../../electron/plugin/PluginInstaller')
  return PluginInstaller.createForTest(PLUGINS_DIR)
}

const VALID_MANIFEST = {
  id: 'demo-plugin',
  name: 'Demo Plugin',
  version: '1.0.0',
  description: 'test plugin for installer',
  main: 'index.mjs',
}

async function writeZip(
  name: string,
  populate: (zip: JSZip) => void,
  generateOpts: Record<string, unknown> = {},
): Promise<string> {
  const zip = new JSZip()
  populate(zip)
  const target = path.join(TEST_USER_DATA, name)
  fs.writeFileSync(target, await zip.generateAsync({ type: 'nodebuffer', ...generateOpts }))
  return target
}

describe('PluginInstaller zip install', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('installs a valid plugin archive into pluginsDir/<id>', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('demo.zip', zip => {
      zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      zip.file('index.mjs', 'export default function main() { return "ok" }\n')
      zip.file('lib/helper.mjs', 'export const helper = 1\n')
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pluginId).toBe('demo-plugin')
    expect(result.dir).toBe(path.join(PLUGINS_DIR, 'demo-plugin'))
    expect(fs.existsSync(path.join(result.dir, 'plugin.json'))).toBe(true)
    expect(fs.existsSync(path.join(result.dir, 'index.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(result.dir, 'lib', 'helper.mjs'))).toBe(true)
  })

  it('supports archives with a single wrapping folder (root = manifest dirname)', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('nested.zip', zip => {
      const root = zip.folder('demo-plugin')!
      root.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      root.file('index.mjs', 'export default function main() {}\n')
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 包裹层不应被提交:目标目录里直接是清单与入口
    expect(fs.existsSync(path.join(result.dir, 'plugin.json'))).toBe(true)
    expect(fs.existsSync(path.join(result.dir, 'index.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(result.dir, 'demo-plugin'))).toBe(false)
  })

  it('rejects zip-slip entries and writes nothing outside the temp root', async () => {
    const installer = await freshInstaller()
    const escapedName = `newworld-plugin-escape-${process.pid}.txt`
    const escapedPath = path.join(os.tmpdir(), escapedName)
    fs.rmSync(escapedPath, { force: true })
    const zipPath = await writeZip('slip.zip', zip => {
      zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      zip.file(`../${escapedName}`, 'escaped')
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('路径越界')
    expect(fs.existsSync(escapedPath)).toBe(false)
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('rejects symlink entries', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip(
      'symlink.zip',
      zip => {
        zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
        zip.file('evil-link', '/etc/passwd')
        // JSZip 仅在 platform=UNIX 时写入 unix 属性;file(name,data) 返回链式实例,
        // 必须用单参 getter 取回文件对象再设置 mode(十进制数值)
        const link = zip.file('evil-link')
        link!.unixPermissions = 0o120777
      },
      { platform: 'UNIX' },
    )

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('符号链接')
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('rejects an archive without plugin.json', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('no-manifest.zip', zip => {
      zip.file('index.mjs', 'export default function main() {}\n')
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('plugin.json')
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('rejects an archive with multiple plugin.json manifests', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('two-manifests.zip', zip => {
      zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      zip.file('nested/plugin.json', JSON.stringify({ ...VALID_MANIFEST, id: 'other-plugin' }))
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('多个 plugin.json')
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('rejects an invalid manifest (bad id)', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('bad-manifest.zip', zip => {
      zip.file('plugin.json', JSON.stringify({ ...VALID_MANIFEST, id: 'Bad Id!' }))
      zip.file('index.mjs', 'export default function main() {}\n')
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('id')
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('rejects when the declared entry module is missing', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('missing-entry.zip', zip => {
      zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      // 不写 index.mjs
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('入口模块不存在')
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('refuses to overwrite an existing plugin id', async () => {
    const installer = await freshInstaller()
    // 预置同名插件目录
    const existing = path.join(PLUGINS_DIR, 'demo-plugin')
    fs.mkdirSync(existing, { recursive: true })
    fs.writeFileSync(path.join(existing, 'marker.txt'), 'keep me')

    const zipPath = await writeZip('collision.zip', zip => {
      zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      zip.file('index.mjs', 'export default function main() {}\n')
    })
    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('插件已存在')
    // 旧目录原封不动
    expect(fs.readFileSync(path.join(existing, 'marker.txt'), 'utf-8')).toBe('keep me')
    expect(fs.existsSync(path.join(existing, 'index.mjs'))).toBe(false)
  })

  it('rejects archives exceeding the entry count limit', async () => {
    const installer = await freshInstaller()
    const zipPath = await writeZip('too-many.zip', zip => {
      zip.file('plugin.json', JSON.stringify(VALID_MANIFEST))
      zip.file('index.mjs', 'export default function main() {}\n')
      for (let i = 0; i < 200; i++) zip.file(`files/${i}.txt`, 'x')
    })

    const result = await installer.installFromZip(zipPath)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('条目数')
    expect(fs.readdirSync(PLUGINS_DIR)).toEqual([])
  })

  it('rejects non-zip and missing files honestly', async () => {
    const installer = await freshInstaller()

    const missing = await installer.installFromZip(path.join(TEST_USER_DATA, 'nope.zip'))
    expect(missing.ok).toBe(false)
    if (missing.ok) return
    expect(missing.error).toContain('不存在')

    const notZip = path.join(TEST_USER_DATA, 'fake.tar')
    fs.writeFileSync(notZip, 'not a zip')
    const wrongExt = await installer.installFromZip(notZip)
    expect(wrongExt.ok).toBe(false)
    if (wrongExt.ok) return
    expect(wrongExt.error).toContain('.zip')
  })
})
