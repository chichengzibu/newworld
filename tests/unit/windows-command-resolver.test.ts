import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PACKAGE_MANAGER_CLI_ENV,
  resolveWindowsAppContainerCommand,
  resolveWindowsPackageManagerCommand,
} from '../../electron/sandbox/WindowsCommandResolver'
import { runInSandbox } from '../../electron/sandbox/ProcessSandbox'

describe('Windows package-manager command resolver', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const directory of tempDirs.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-win-command-'))
    tempDirs.push(root)
    const node = path.join(root, 'node.exe')
    const npmWrapper = path.join(root, 'npm.cmd')
    const npmCli = path.join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    fs.mkdirSync(path.dirname(npmCli), { recursive: true })
    fs.writeFileSync(node, '')
    fs.writeFileSync(npmWrapper, '@echo off\r\n')
    fs.writeFileSync(npmCli, '')
    return { root, node, npmWrapper, npmCli }
  }

  it('resolves npm.cmd to node and npm-cli.js without a shell', () => {
    const f = fixture()
    const resolved = resolveWindowsPackageManagerCommand(
      f.npmWrapper,
      ['install', '--ignore-scripts', 'name with spaces'],
      f.root,
    )

    expect(resolved.command).toBe(f.node)
    expect(resolved.args.slice(0, 3)).toEqual(['-e', expect.any(String), '--'])
    expect(resolved.args.slice(3)).toEqual(['install', '--ignore-scripts', 'name with spaces'])
    expect(resolved.env).toEqual({ [PACKAGE_MANAGER_CLI_ENV]: f.npmCli })
    expect(resolved.shim).toBe('npm')
  })

  it('finds npm on PATH and preserves every argument boundary', () => {
    const f = fixture()
    const resolved = resolveWindowsPackageManagerCommand(
      'npm',
      ['run', 'build', '--', '--flag=a&b'],
      f.root,
    )

    expect(resolved.command).toBe(f.node)
    expect(resolved.args.slice(3)).toEqual(['run', 'build', '--', '--flag=a&b'])
    expect(resolved.env).toEqual({ [PACKAGE_MANAGER_CLI_ENV]: f.npmCli })
    expect(resolved.shim).toBe('npm')
  })

  it('leaves unrelated and unresolvable batch commands unchanged', () => {
    expect(resolveWindowsPackageManagerCommand('tool.cmd', ['--version'], '')).toEqual({
      command: 'tool.cmd',
      args: ['--version'],
    })
    expect(resolveWindowsPackageManagerCommand('npm', ['--version'], '')).toEqual({
      command: 'npm',
      args: ['--version'],
    })
  })

  it('maps AppContainer git to the bundled runtime and grants only its resource directory', () => {
    const f = fixture()
    const runtime = path.join(f.root, 'resources', 'git-runtime.cjs')
    fs.mkdirSync(path.dirname(runtime), { recursive: true })
    fs.writeFileSync(runtime, '')
    const resolved = resolveWindowsAppContainerCommand('git', ['status', '--short'], {
      appContainer: true,
      gitRuntimePath: runtime,
    })
    expect(resolved.command).toBe(process.execPath)
    expect(resolved.args.slice(0, 3)).toEqual(['-e', expect.any(String), '--'])
    expect(resolved.args.slice(3)).toEqual(['status', '--short'])
    expect(resolved.shim).toBe('git')
    expect(resolved.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      NW_GIT_RUNTIME_PATH: runtime,
    })
    expect(resolved.readOnlyGrantPaths).toEqual([path.dirname(runtime)])
  })

  it('loads the bundled Git runtime without CommonJS path resolution', () => {
    const f = fixture()
    const runtime = path.join(f.root, 'resources', 'git-runtime.cjs')
    fs.mkdirSync(path.dirname(runtime), { recursive: true })
    fs.writeFileSync(runtime, "process.stdout.write(process.argv.slice(2).join('|'))\n")
    const resolved = resolveWindowsAppContainerCommand('git', ['status', 'name with spaces'], {
      appContainer: true,
      gitRuntimePath: runtime,
      electronRuntime: false,
    })

    const result = spawnSync(resolved.command, resolved.args, {
      encoding: 'utf8',
      env: { ...process.env, ...resolved.env },
      windowsHide: true,
    })

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toBe('status|name with spaces')
  })

  it('fails closed when the bundled Git runtime is missing', () => {
    const f = fixture()
    const resolved = resolveWindowsAppContainerCommand('git', ['--version'], {
      appContainer: true,
      gitRuntimePath: path.join(f.root, 'missing', 'git-runtime.cjs'),
    })
    expect(resolved.command).toBe('git')
    expect(resolved.unavailableReason).toContain('bundled Git runtime is missing')
  })

  it('adds the Electron AppContainer stdio workaround only for the Electron runtime', () => {
    const f = fixture()
    const runtime = path.join(f.root, 'resources', 'git-runtime.cjs')
    fs.mkdirSync(path.dirname(runtime), { recursive: true })
    fs.writeFileSync(runtime, '')
    const resolved = resolveWindowsAppContainerCommand('git', ['--version'], {
      appContainer: true,
      gitRuntimePath: runtime,
      electronRuntime: true,
    })
    expect(resolved.args[0]).toBe('--no-stdio-init')
    expect(resolved.args[1]).toBe('-e')
    expect(typeof resolved.args[2]).toBe('string')
  })

  it('does not rewrite git outside AppContainer isolation', () => {
    expect(
      resolveWindowsAppContainerCommand('git', ['--version'], { appContainer: false }),
    ).toEqual({ command: 'git', args: ['--version'] })
  })

  it.skipIf(process.platform !== 'win32')(
    'rejects AppContainer Git before process launch when the runtime is absent',
    async () => {
      const f = fixture()
      const result = await runInSandbox('git', ['--version'], {
        cwd: f.root,
        isolation: 'windows-appcontainer',
        windowsGitRuntimePath: path.join(f.root, 'missing', 'git-runtime.cjs'),
        enforceLimits: false,
      })
      expect(result.ok).toBe(false)
      expect(result.isolation).toBe('none')
      expect(result.stderr).toContain('bundled Git runtime is missing')
    },
  )
})
