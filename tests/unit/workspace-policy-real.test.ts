// @vitest-environment node
/**
 * WorkspacePolicy · 真实实现守卫（不用 mock 钩子）
 * ═══════════════════════════════════════════════════════════════
 * 上一份 workspace-boundary.test.ts 用 mock 钩子验证 ToolGate 的逻辑，
 * 但没验证 WorkspacePolicy 本体：根目录来源、realpath、相对路径、配置读写。
 * 这里直接用真实模块 + TestHost 的真实 userData 目录，锁住：
 *   A. 内置根（复数也认）真在工作区内
 *   B. 用户配置目录真被识别（这是"指定文件夹"的核心）
 *   C. 越界目录真被判定越界
 *   D. 相对路径交回工具内层（不做 cwd 解析，否则合法相对路径全挂）
 *   E. realpath 防 symlink 逃逸
 *   F. Glob/Grep 的 resolveSafeCwd 与 WorkspacePolicy 同源
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { WorkspacePolicy, WORKSPACE_DIRS_KEY } from '../../electron/sandbox/WorkspacePolicy'
import { ConfigStore } from '../../electron/core/ConfigStore'
import { getHost } from '../../electron/platform/runtime'
import { TEST_USER_DATA } from './test-host'

const policy = WorkspacePolicy.getInstance()

beforeEach(() => {
  // 清掉上一个用例可能留下的配置，避免跨用例污染
  try {
    ConfigStore.getInstance().set(WORKSPACE_DIRS_KEY, [])
  } catch {
    /* 首次无配置文件 */
  }
})

afterEach(() => {
  try {
    ConfigStore.getInstance().set(WORKSPACE_DIRS_KEY, [])
  } catch {
    /* ignore */
  }
})

describe('WorkspacePolicy · 真实实现', () => {
  describe('A. 内置根全部识别（含复数历史落盘）', () => {
    const userData = getHost().getPath('userData')

    for (const dir of ['sandbox', 'sandboxes', 'workspace', 'workspaces']) {
      it(`userData/${dir} 判定为工作区内`, () => {
        const p = path.join(userData, dir, 'a.txt')
        const v = policy.checkPath(p)
        expect(v.inside).toBe(true)
        expect(v.matchedRoot).toBeTruthy()
      })
    }

    it('内置根本身（不加子路径）也算工作区内', () => {
      const p = path.join(userData, 'sandbox')
      expect(policy.checkPath(p).inside).toBe(true)
    })
  })

  describe('B. 用户配置的工作目录真被识别 —— "指定文件夹"的核心', () => {
    let tmpDir: string

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(TEST_USER_DATA, 'cfg-dir-'))
    })

    afterEach(() => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        /* Windows 文件占用时忽略 */
      }
    })

    it('配置后目录内的绝对路径判定为工作区内', () => {
      policy.setConfiguredDirs([tmpDir])
      const v = policy.checkPath(path.join(tmpDir, 'note.md'))
      expect(v.inside).toBe(true)
      expect(v.matchedRoot).toBeTruthy()
    })

    it('配置前同一路径判定为越界（证明是配置带来的变化）', () => {
      const outside = path.join(tmpDir, 'note.md')
      expect(policy.checkPath(outside).inside).toBe(false)
    })

    it('配置目录本身也算工作区内', () => {
      policy.setConfiguredDirs([tmpDir])
      expect(policy.checkPath(tmpDir).inside).toBe(true)
    })

    it('getConfiguredDirs 读回的与写入一致', () => {
      policy.setConfiguredDirs([tmpDir, '  ', ''])
      expect(policy.getConfiguredDirs()).toEqual([tmpDir])
    })

    it('配置去重', () => {
      policy.setConfiguredDirs([tmpDir, tmpDir])
      expect(policy.getConfiguredDirs()).toHaveLength(1)
    })

    it('配置非数组时不抛错、按空处理', () => {
      policy.setConfiguredDirs('not-an-array' as never)
      expect(policy.getConfiguredDirs()).toEqual([])
    })
  })

  describe('C. 越界真被判定为越界', () => {
    it('系统临时目录（非内置根、非配置）判定越界', () => {
      const outside = path.join(process.env.TEMP || '/tmp', 'nw-outside-probe.txt')
      expect(policy.checkPath(outside).inside).toBe(false)
    })

    it('匹配的是完整路径段，不是字符串前缀（sandbox-evil 不算 sandbox 内）', () => {
      const userData = getHost().getPath('userData')
      const evil = path.join(userData, 'sandbox-evil', 'a.txt')
      const v = policy.checkPath(evil)
      // 允许在真实盘上不存在时按词法判定；关键是不能误判为 sandbox 内
      expect(v.inside).toBe(false)
      expect(v.matchedRoot).toBeNull()
    })

    it('默认项目目录之外的同级目录仍然越界（不因加了 project 而放宽）', () => {
      const userData = getHost().getPath('userData')
      const sibling = path.join(userData, 'not-a-workspace', 'a.txt')
      expect(policy.checkPath(sibling).inside).toBe(false)
    })
  })

  describe('C2. 默认项目目录（未选文件夹时的落点）', () => {
    it('userData/project 恒在工作区内', () => {
      const defaultDir = policy.getDefaultProjectDir()
      expect(defaultDir).toBe(path.join(getHost().getPath('userData'), 'project'))
      expect(policy.checkPath(path.join(defaultDir, 'note.md')).inside).toBe(true)
    })

    it('未配置任何文件夹时 ensureDefaultProjectDir 真的创建目录', () => {
      const dir = policy.ensureDefaultProjectDir()
      expect(fs.existsSync(dir)).toBe(true)
    })

    it('已配置文件夹时不创建默认目录（不凭空多空目录）', () => {
      const tmpDir = fs.mkdtempSync(path.join(TEST_USER_DATA, 'skip-default-'))
      try {
        const defaultDir = policy.getDefaultProjectDir()
        // 先清掉可能已被前一个用例创建的默认目录
        try { fs.rmSync(defaultDir, { recursive: true, force: true }) } catch { /* ignore */ }
        policy.setConfiguredDirs([tmpDir])
        policy.ensureDefaultProjectDir()
        expect(fs.existsSync(defaultDir)).toBe(false)
      } finally {
        policy.setConfiguredDirs([])
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    })
  })

  describe('D. 相对路径不做 cwd 解析（交回工具内层）', () => {
    it('相对路径一律判 inside=true，由工具自己的 resolveSafePath 兜底', () => {
      for (const rel of ['a.txt', './a.txt', '../outside.txt', 'src/main.ts']) {
        const v = policy.checkPath(rel)
        expect(v.inside).toBe(true)
        expect(v.resolved).toBe(rel)
      }
    })
  })

  describe('E. realpath 防 symlink 逃逸', () => {
    let tmpDir: string
    let linkPath: string

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(TEST_USER_DATA, 'sym-'))
      linkPath = path.join(getHost().getPath('userData'), 'sandbox', 'escape-link')
      try {
        fs.mkdirSync(path.dirname(linkPath), { recursive: true })
        fs.symlinkSync(tmpDir, linkPath, 'dir')
      } catch {
        /* Windows 无权限创建符号链接时跳过 */
      }
    })

    afterEach(() => {
      try {
        fs.unlinkSync(linkPath)
      } catch {
        /* ignore */
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    })

    it('经由 symlink 指向外部目录时判定越界（不被字面路径骗过）', () => {
      if (!fs.existsSync(linkPath)) return // 环境不支持 symlink
      const viaLink = path.join(linkPath, 'secret.txt')
      const v = policy.checkPath(viaLink)
      expect(v.inside).toBe(false)
    })
  })

  describe('F. Glob/Grep 的 cwd 边界与 WorkspacePolicy 同源', () => {
    it('内置 sandbox 内 cwd 可解析', async () => {
      const { resolveSafeCwd } = await import('../../electron/agent/tools/_globInternals')
      const sandbox = path.join(getHost().getPath('userData'), 'sandbox')
      expect(() => resolveSafeCwd(sandbox)).not.toThrow()
    })

    it('未配置的外部目录 cwd 抛错', async () => {
      const { resolveSafeCwd } = await import('../../electron/agent/tools/_globInternals')
      const outside = path.join(process.env.TEMP || '/tmp', 'nw-glob-outside')
      expect(() => resolveSafeCwd(outside)).toThrow(/工作区内/)
    })

    it('配置的工作目录 cwd 可解析 —— 与 Read 口径一致（修历史不一致）', async () => {
      const tmpDir = fs.mkdtempSync(path.join(TEST_USER_DATA, 'glob-cfg-'))
      try {
        const { resolveSafeCwd } = await import('../../electron/agent/tools/_globInternals')
        // 配置前：抛错
        expect(() => resolveSafeCwd(tmpDir)).toThrow(/工作区内/)
        // 配置后：可解析
        policy.setConfiguredDirs([tmpDir])
        expect(() => resolveSafeCwd(tmpDir)).not.toThrow()
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    })
  })

  describe('G. NTFS 交换数据流（ADS）失败关闭（inc-99）', () => {
    const isWin = process.platform === 'win32'
    const sandbox = path.join(getHost().getPath('userData'), 'sandbox')

    it.skipIf(!isWin)('工作区内绝对路径携带 :stream 判定越界', () => {
      expect(policy.checkPath(path.join(sandbox, 'report.xlsx:payload')).inside).toBe(false)
    })

    it.skipIf(!isWin)('::$DATA 默认流形式同样拒绝', () => {
      expect(policy.checkPath(path.join(sandbox, 'report.xlsx::$DATA')).inside).toBe(false)
    })

    it.skipIf(!isWin)('\\?...\\ 扩展长度前缀 + ADS 同样拒绝', () => {
      expect(policy.checkPath('\\\\?\\' + path.join(sandbox, 'x.txt:payload')).inside).toBe(false)
    })

    it.skipIf(!isWin)('resolveAgentPath 对绝对 ADS 路径显式抛错', () => {
      expect(() => policy.resolveAgentPath(path.join(sandbox, 'report.xlsx:payload'))).toThrow(/交换数据流/)
    })

    it.skipIf(!isWin)('resolveAgentPath 对相对 ADS 路径显式抛错', () => {
      expect(() => policy.resolveAgentPath('notes.txt:hidden')).toThrow(/交换数据流/)
    })

    it.skipIf(!isWin)('真实 NTFS 隐藏流不可被解析为工作区路径（主文件零误伤）', () => {
      const f = path.join(sandbox, 'ads-probe.txt')
      try {
        fs.writeFileSync(f, 'main')
        fs.writeFileSync(f + ':adsdata', 'SECRET')
      } catch {
        try { fs.unlinkSync(f) } catch { /* ignore */ }
        return // 非 NTFS 或系统策略禁止 ADS：跳过真实写入部分
      }
      try {
        expect(() => policy.resolveAgentPath(f + ':adsdata')).toThrow(/交换数据流/)
        expect(policy.resolveAgentPath(f)).toBeTruthy()
      } finally {
        try { fs.unlinkSync(f) } catch { /* ignore */ }
      }
    })

    it('普通工作区路径不受影响（无冒号零误伤）', () => {
      expect(policy.checkPath(path.join(sandbox, 'normal file (1).txt')).inside).toBe(true)
    })
  })
})
