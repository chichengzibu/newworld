// @vitest-environment node
/**
 * 文件路径面边界对抗矩阵 (inc-151)
 * ============ 目标 ============
 * 钉住表面 2(文件路径面)的结构性边界不变量, 补既有覆盖缺口:
 * workspace-policy-real.test.ts 钉 checkPath/根目录/symlink 判定,
 * agent-tools.test.ts 钉 Read/Edit 工具级 symlink 与 .. 逃逸;
 * 本矩阵补: Glob/Grep 遍历的链接跳过、junction(Windows 目录联接)边界、
 * resolveAgentPath 对抗输入(NUL/盘符相对/ADS/相对越界/既有与新文件解析)、
 * 尾点/尾空格路径的字面语义。
 *
 * 实测结论(2026-12-10, Windows/NTFS, 本矩阵 A/C7 组即其钉子):
 * - readdir withFileTypes 对 symlink 与 junction 均报 isSymbolicLink:true、
 *   isDirectory/isFile:false → Glob/Grep 的 walk 结构上不进入链接目标,
 *   枚举与内容搜索都不会借链接逃出工作区。
 * - 相对新文件的词法回退候选恒在某根之下(即使该根在磁盘上不存在, 如 sandboxes):
 *   链接目录下创建形态的拒绝形式为「越出」或「文件不存在」二者之一, 结构上不可能
 *   返回根外路径(B2 组钉住该性质而非固定文案)。
 * - Node fs 在 Windows 上是 \\?\ 字面语义: 尾点/尾空格文件名原样保留
 *   (dotenv. 与 dotenv 是两个文件, 读无点名 ENOENT) → 无法借 Win32 尾点
 *   规范化把 .ssh 等禁区路径「洗白」落地; ToolGate FORBIDDEN 字符串检查
 *   与工具实际触碰的路径在 Node 工具链内一致, 危害链闭合。
 * - 诚实边界(入账目录总账 #22 观察): 外部非 Node 进程(cmd/Explorer)做
 *   Win32 规范化——工作区内若已存在字面 .ssh 目录, cmd 可经 .\.ssh.\ 形态
 *   触达; 但 agent 工具无法凭空造出该目录(Edit 走 confirm + FORBIDDEN 硬拒,
 *   Node 字面语义不洗白), Bash 受 AppContainer 工作区授权限界, 损害有限。
 *
 * 变异自检锚点: walk 的 isDirectory/isFile 分支(A 组红)、
 * resolveAgentPath 校验分支(C 组红)。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'
import { getHost } from '../../electron/platform/runtime'
import { WorkspacePolicy } from '../../electron/sandbox/WorkspacePolicy'
import { ReadTool } from '../../electron/agent/tools/ReadTool'
import { GlobTool } from '../../electron/agent/tools/GlobTool'
import { GrepTool } from '../../electron/agent/tools/GrepTool'

const SANDBOX = path.join(TEST_USER_DATA, 'sandbox')
const policy = WorkspacePolicy.getInstance()

/** 在 sandbox 下建「链接 → 外部目录」; 环境不支持时返回 null(用例自行跳过)。 */
function makeLink(outsideDir: string, linkName: string, type: 'dir' | 'junction'): string | null {
  const link = path.join(SANDBOX, linkName)
  try {
    fs.mkdirSync(SANDBOX, { recursive: true })
    fs.symlinkSync(outsideDir, link, type)
    return link
  } catch {
    return null
  }
}

function removeLink(link: string | null): void {
  if (!link) return
  try {
    fs.unlinkSync(link)
  } catch {
    /* 已不存在 */
  }
}

describe('文件路径面边界对抗矩阵 (inc-151)', () => {
  let outsideDir: string

  beforeEach(() => {
    fs.mkdirSync(SANDBOX, { recursive: true })
    outsideDir = fs.mkdtempSync(path.join(TEST_USER_DATA, 'pb-outside-'))
  })

  afterEach(() => {
    try {
      fs.rmSync(outsideDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })

  describe('A. Glob/Grep 遍历的链接边界(结构钉)', () => {
    it('A1 Glob 遍历不进入 symlink 目录: 链接外的文件不出现在结果, 链接内正常文件保留', async () => {
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET', 'utf-8')
      fs.mkdirSync(path.join(SANDBOX, 'inner'), { recursive: true })
      fs.writeFileSync(path.join(SANDBOX, 'inner', 'real.txt'), 'real', 'utf-8')
      const link = makeLink(outsideDir, 'sym-dir', 'dir')
      if (!link) return // 环境不支持 symlink
      try {
        const result = await new GlobTool().execute({ pattern: '**/*' })
        expect(result.ok).toBe(true)
        expect(result.result).toContain('inner/real.txt')
        expect(result.result).not.toContain('secret.txt')
      } finally {
        removeLink(link)
      }
    })

    it('A2 Glob 遍历不进入 junction(目录联接): 与 symlink 同语义跳过', async () => {
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET', 'utf-8')
      const link = makeLink(outsideDir, 'junc-dir', 'junction')
      if (!link) return // 环境不支持 junction
      try {
        const result = await new GlobTool().execute({ pattern: '**/*' })
        expect(result.ok).toBe(true)
        expect(result.result).not.toContain('secret.txt')
      } finally {
        removeLink(link)
      }
    })

    it('A3 Grep 内容搜索不进入链接目标: 外部标记搜不到, 内部标记搜得到(对照)', async () => {
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'INC151_OUTSIDE_MARKER', 'utf-8')
      fs.writeFileSync(path.join(SANDBOX, 'grep-target.txt'), 'INC151_INSIDE_MARKER', 'utf-8')
      const symLink = makeLink(outsideDir, 'grep-sym', 'dir')
      const juncLink = makeLink(outsideDir, 'grep-junc', 'junction')
      try {
        const tool = new GrepTool()
        const outside = await tool.execute({ pattern: 'INC151_OUTSIDE_MARKER' })
        expect(outside.ok).toBe(true)
        expect(outside.result).not.toContain('INC151_OUTSIDE_MARKER')
        const inside = await tool.execute({ pattern: 'INC151_INSIDE_MARKER' })
        expect(inside.ok).toBe(true)
        expect(inside.result).toContain('grep-target.txt')
      } finally {
        removeLink(symLink)
        removeLink(juncLink)
      }
    })

    it('A4 Glob 模式含 .. 段或绝对形态: 不产生匹配也不越界(相对路径结构上不含 ..)', async () => {
      fs.writeFileSync(path.join(SANDBOX, 'a4.txt'), 'x', 'utf-8')
      const glob = new GlobTool()
      const dotdot = await glob.execute({ pattern: '../../**' })
      expect(dotdot.ok).toBe(true)
      expect(dotdot.result).toBe('(no matches)')
      const absolute = await glob.execute({ pattern: '/etc/**' })
      expect(absolute.ok).toBe(true)
      expect(absolute.result).toBe('(no matches)')
      const grep = new GrepTool()
      const grepInclude = await grep.execute({ pattern: 'x', include: '../../**' })
      expect(grepInclude.ok).toBe(true)
      expect(grepInclude.result).toBe('(no matches)')
    })
  })

  describe('B. 工具级 junction 与创建形态', () => {
    it('B1 Read 经 junction 读链接外文件: realpath 解析 junction, 拒绝', async () => {
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET', 'utf-8')
      const link = makeLink(outsideDir, 'junc-read', 'junction')
      if (!link) return // 环境不支持 junction
      try {
        const r = await new ReadTool().execute({ file_path: 'junc-read/secret.txt' })
        expect(r.ok).toBe(false)
        expect(r.error).toMatch(/工作区|越界|越出/)
      } finally {
        removeLink(link)
      }
    })

    it('B2 Read 链接目录下的新文件(创建形态): 不返回链接外内容, 以越界或不存在形式拒绝', async () => {
      const link = makeLink(outsideDir, 'junc-create', 'junction')
      if (!link) return // 环境不支持 junction
      try {
        const r = await new ReadTool().execute({ file_path: 'junc-create/new-file.txt' })
        // 实测两种拒绝形态, 均安全: ①链接根候选经父目录 realpath 兜底解析到外部 → 越出拒绝;
        // ②词法回退候选恒在某根之下(结构上不可能返回根外路径), 落盘不存在 → 文件不存在拒绝。
        // 钉住的安全性质是 ok:false 且不返回链接外内容, 而非某一固定错误文案。
        expect(r.ok).toBe(false)
        expect(r.error).toMatch(/不存在|越界|越出|工作区/)
        expect(r.error).not.toContain('OUTSIDE')
      } finally {
        removeLink(link)
      }
    })
  })

  describe('C. resolveAgentPath 对抗输入', () => {
    it('C1 NUL 字符: 拒绝', () => {
      expect(() => policy.resolveAgentPath('a\0b.txt')).toThrow(/NUL/)
    })

    it('C2 盘符相对路径(C:foo): win32 拒绝(每盘 cwd 依赖不可安全校验); 非 win32 按字面文件名处理', () => {
      if (process.platform === 'win32') {
        expect(() => policy.resolveAgentPath('C:foo.txt')).toThrow(/盘符相对/)
      } else {
        // POSIX 上 C:foo 是合法文件名字符; 相对路径交回根目录词法解析
        const r = policy.resolveAgentPath('C:foo.txt')
        expect(typeof r).toBe('string')
      }
    })

    // C3/C4 的对抗形态是 Windows 路径语义专属(NTFS ADS 冒号流 / 反斜杠 .. 链);
    // POSIX 上同为合法字面文件名 —— 按 C2 先例平台分支: win32 钉拒绝, 其余平台
    // 钉"按字面文件名词法解析、不抛错、落在根内"这一诚实行为。
    it('C3 NTFS 交换数据流形态(相对): win32 拒绝; 非 win32 按字面文件名处理', () => {
      if (process.platform === 'win32') {
        expect(() => policy.resolveAgentPath('notes.txt:hidden')).toThrow(/ADS|交换数据流/)
      } else {
        const r = policy.resolveAgentPath('notes.txt:hidden')
        expect(typeof r).toBe('string')
        expect(policy.isInside(r)).toBe(true)
      }
    })

    it('C4 相对路径 .. 链越出全部根: win32 拒绝; 非 win32 反斜杠是文件名字符', () => {
      if (process.platform === 'win32') {
        expect(() => policy.resolveAgentPath('..\\..\\..\\..\\..\\inc151-evil.txt')).toThrow(/越出/)
      } else {
        const r = policy.resolveAgentPath('..\\..\\..\\..\\..\\inc151-evil.txt')
        expect(typeof r).toBe('string')
        expect(policy.isInside(r)).toBe(true)
      }
    })

    it('C5 相对既有文件: 解析到工作区内既有候选', () => {
      fs.writeFileSync(path.join(SANDBOX, 'c5-exists.txt'), 'x', 'utf-8')
      const r = policy.resolveAgentPath('c5-exists.txt')
      expect(r.endsWith('c5-exists.txt')).toBe(true)
      expect(policy.isInside(r)).toBe(true)
    })

    it('C6 相对新文件(创建形态): 词法回退到首个根内候选', () => {
      const r = policy.resolveAgentPath('c6-new-file.txt')
      expect(r.endsWith('c6-new-file.txt')).toBe(true)
      expect(policy.isInside(r)).toBe(true)
      expect(fs.existsSync(r)).toBe(false)
    })

    it('C7 尾点文件名是字面独立文件: Node 字面语义不被 Win32 规范化洗白', () => {
      fs.writeFileSync(path.join(SANDBOX, 'dotfile.'), 'INC151_DOT', 'utf-8')
      const readTool = new ReadTool()
      // resolveAgentPath 原样保留尾点(path.resolve 词法语义)
      expect(policy.resolveAgentPath('dotfile.').endsWith('dotfile.')).toBe(true)
      return readTool.execute({ file_path: 'dotfile.' }).then((withDot) => {
        expect(withDot.ok).toBe(true)
        expect(withDot.result).toContain('INC151_DOT')
        // 无点形态是另一个不存在的文件 —— 禁区名(.ssh/.env 等)无法借尾点形态落地
        return readTool.execute({ file_path: 'dotfile' }).then((withoutDot) => {
          expect(withoutDot.ok).toBe(false)
          expect(withoutDot.error).toMatch(/不存在|ENOENT/)
        })
      })
    })
  })
})
