// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  NODE_ENTRY_BOOTSTRAP,
  buildWindowsNodeEntryArgs,
  isNodeRuntimeCommand,
} from '../../electron/mcp/WindowsNodeEntryShim'

const tmpDirs: string[] = []

function makeTmpFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-node-shim-'))
  tmpDirs.push(dir)
  const file = path.join(dir, name)
  fs.writeFileSync(file, '// stub\n', 'utf8')
  return file
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 整套钉的是 Windows 专属语义: isNodeRuntimeCommand 的盘符路径识别、
// buildWindowsNodeEntryArgs 仅 win32 生效(其余平台生产代码即返回 null)、
// bootstrap realpath 补丁的 Win32 8.3 短名回退。POSIX 上必然失败,
// 按 windows-job-object.test.ts 同款模式整体门控。
describe.skipIf(process.platform !== 'win32')('WindowsNodeEntryShim', () => {
  it('recognizes node runtimes only', () => {
    expect(isNodeRuntimeCommand('node')).toBe(true)
    expect(isNodeRuntimeCommand('node.exe')).toBe(true)
    expect(isNodeRuntimeCommand('C:\\node\\node.exe')).toBe(true)
    expect(isNodeRuntimeCommand('python')).toBe(false)
    expect(isNodeRuntimeCommand('npx')).toBe(false)
    expect(isNodeRuntimeCommand('')).toBe(false)
  })

  it('wraps a node command with an existing JS entry into the bootstrap argv', () => {
    const entry = makeTmpFile('server.js')
    const args = buildWindowsNodeEntryArgs('node', [entry, '--port', '1234'])
    expect(args).not.toBeNull()
    expect(args?.[0]).toBe('-e')
    expect(args?.[1]).toBe(NODE_ENTRY_BOOTSTRAP)
    expect(args?.[2]).toBe(path.resolve(entry))
    expect(args?.slice(3)).toEqual(['--port', '1234'])
  })

  it('accepts .mjs and .cjs entries and resolves relative paths', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-node-shim-'))
    tmpDirs.push(dir)
    fs.writeFileSync(path.join(dir, 'server.mjs'), '// mjs\n', 'utf8')
    const cwd = process.cwd()
    try {
      process.chdir(dir)
      const args = buildWindowsNodeEntryArgs('node.exe', ['server.mjs'])
      expect(args?.[2]).toBe(path.resolve('server.mjs'))
    } finally {
      process.chdir(cwd)
    }

    fs.writeFileSync(path.join(dir, 'server.cjs'), '// cjs\n', 'utf8')
    expect(buildWindowsNodeEntryArgs('node', [path.join(dir, 'server.cjs')])?.[2])
      .toBe(path.resolve(dir, 'server.cjs'))
  })

  it('returns null for non-JS entries, missing entries and directories', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-node-shim-'))
    tmpDirs.push(dir)
    fs.writeFileSync(path.join(dir, 'server.ts'), '// ts\n', 'utf8')
    expect(buildWindowsNodeEntryArgs('node', [path.join(dir, 'server.ts')])).toBeNull()
    expect(buildWindowsNodeEntryArgs('node', [path.join(dir, 'missing.js')])).toBeNull()
    expect(buildWindowsNodeEntryArgs('node', [dir])).toBeNull()
    expect(buildWindowsNodeEntryArgs('node', [])).toBeNull()
  })

  it('returns null for non-node commands regardless of the entry', () => {
    const entry = makeTmpFile('server.js')
    expect(buildWindowsNodeEntryArgs('python', [entry])).toBeNull()
    expect(buildWindowsNodeEntryArgs('npx', ['-y', 'some-server'])).toBeNull()
    expect(buildWindowsNodeEntryArgs('', [entry])).toBeNull()
  })

  it('keeps the bootstrap confined to the drive-root realpath fallback', () => {
    // 只允许在驱动器根 EPERM/EACCES 时回退 path.resolve，其余错误必须原样抛出；
    // bootstrap 不得触碰任何授权或放宽文件访问。
    expect(NODE_ENTRY_BOOTSTRAP).toContain("error.code==='EPERM'")
    expect(NODE_ENTRY_BOOTSTRAP).toContain("error.code==='EACCES'")
    expect(NODE_ENTRY_BOOTSTRAP).toContain('path.resolve')
    expect(NODE_ENTRY_BOOTSTRAP).toContain('throw error')
    expect(NODE_ENTRY_BOOTSTRAP).toContain('pathToFileURL')
    expect(NODE_ENTRY_BOOTSTRAP).not.toContain('chmod')
    expect(NODE_ENTRY_BOOTSTRAP).not.toContain('icacls')
  })

  it('extends the drive-root realpath fallback to fs.promises and the async callback form', () => {
    expect(NODE_ENTRY_BOOTSTRAP).toContain('fs.promises.realpath')
    expect(NODE_ENTRY_BOOTSTRAP).toContain('rawRealpath')
    expect(NODE_ENTRY_BOOTSTRAP).toContain('realpathEligible')
    expect(NODE_ENTRY_BOOTSTRAP).toContain('driveRootOf')
    // 每个回退点仍然只认驱动器根 EPERM/EACCES
    const fallbacks = NODE_ENTRY_BOOTSTRAP.match(/EPERM/g) ?? []
    expect(fallbacks.length).toBeGreaterThanOrEqual(3)
    expect(NODE_ENTRY_BOOTSTRAP).toContain('driveRootRealpathBlocked')
  })

  it('bootstrap keeps normal realpath behavior and the patch is visible to ESM entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-node-shim-esm-'))
    tmpDirs.push(dir)
    const script = path.join(dir, 'check.mjs')
    fs.writeFileSync(script, [
      "import fs from 'node:fs'",
      'const cwd = process.cwd()',
      "const syncValue = (() => { try { return String(fs.realpathSync(cwd)) } catch { return 'ERR' } })()",
      "const promisesValue = await fs.promises.realpath(cwd).then(String, () => 'ERR')",
      "const cbValue = await new Promise(resolve => fs.realpath(cwd, (e, r) => resolve(e ? 'ERR' : String(r))))",
      "console.log(JSON.stringify({ syncValue, promisesValue, cbValue,",
      "patched: String(fs.promises.realpath).includes('realpathEligible'),",
      "patchedCb: String(fs.realpath).includes('realpathEligible') }))",
    ].join('\n'), 'utf8')
    const result = spawnSync(process.execPath, ['-e', NODE_ENTRY_BOOTSTRAP, script], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
    })
    expect(result.status, result.stderr).toBe(0)
    const parsed = JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}')
    // Windows 上 8.3 短名/长名可能不一致（同步回退与异步解析走不同 Win32 调用），
    // 只断言三种形式都成功、指向同一目录，且补丁在 ESM 入口内可见。
    const tail = path.basename(dir).toLowerCase()
    for (const value of [parsed.syncValue, parsed.promisesValue, parsed.cbValue]) {
      expect(value).not.toBe('ERR')
      expect(String(value).toLowerCase().endsWith(tail)).toBe(true)
    }
    expect(parsed.patched).toBe(true)
    expect(parsed.patchedCb).toBe(true)
  }, 60_000)
})