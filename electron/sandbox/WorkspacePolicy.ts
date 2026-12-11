/**
 * WorkspacePolicy — 统一工作区边界（单一真源）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这一层】
 * 此前"哪些目录允许 Agent 碰"散落在四处、口径不一致：
 *   · ReadTool / EditTool / WriteTool 各自检查 userData/{sandbox,workspace}（单数）
 *   · commandDecide.isCwdInSandbox 检查 {sandbox,sandboxes,workspace,workspaces}（复数）
 *   · ApprovalGate 的 workspace 档 precheckByTier 直接 return null（不检查）
 *   · agent.trusted-dirs 配置只在命令层读，且不做 realpath
 * 结果：文件工具和命令工具看到的边界不同，"指定文件夹"名存实亡。
 *
 * 【本模块做什么】
 * 提供唯一一份边界判定，供 ToolGate（所有路径型工具）与命令层共用：
 *   · 根 = userData 的 sandbox/sandboxes/workspace/workspaces（兼容历史落盘）
 *       + 用户显式配置的工作目录（ConfigStore 'agent.workspace-dirs'）
 *   · realpath 优先（防 symlink 逃逸），父目录 realpath 兜底，最后词法降级
 *   · 不做 UI 判定 —— "越界怎么办"由调用方决定（ToolGate 走确认桥，命令层走 deny）
 *
 * 【不做什么】
 *   · 不替代 ReadTool 等工具自己的 resolveSafePath（那是路径解析 + 存在性校验）
 *   · 不替代 FORBIDDEN_PATH_PATTERNS 硬禁区（.ssh/.aws/.env 等，那是无条件 deny）
 *   · 不改 PermissionManager 的能力级 RBAC（那是"能不能读/写"，这是"在哪读写"）
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { getHost } from '../platform/runtime'
import { ConfigStore } from '../core/ConfigStore'

export const WORKSPACE_DIRS_KEY = 'agent.workspace-dirs'

/** 内置根（历史落盘位置，全部兼容） */
const BUILTIN_ROOT_NAMES = ['sandbox', 'sandboxes', 'workspace', 'workspaces'] as const

/**
 * 【v4.6 默认项目目录】未选择任何工作目录时使用 userData/project。
 *
 * 参考 WorkBuddy：不选文件夹也能干活，但默认落在应用指定的目录里，
 * 而不是散落到进程 cwd 或整个磁盘。
 *
 * 与 Codex 的差别（有意为之）：Codex 用 `worktrees/{4位hex}/{repo}` 随机桶，
 * 目的是避免多个 worktree 并行创建时的锁竞争 —— New World 是单会话模型，
 * 不做 worktree 并行，因此用可读的固定名 `project`。随机码在这里只会让
 * 用户找不到文件，没有收益。（注：随机码与"记忆/归档"无关，纯隔离用。）
 */
export const DEFAULT_PROJECT_DIR_NAME = 'project'

export interface WorkspacePathVerdict {
  /** true = 落在允许的工作区内；false = 越界 */
  inside: boolean
  /** 命中的根（用于提示文案）；未命中为 null */
  matchedRoot: string | null
  /** 判定用的规范化路径 */
  resolved: string
}

/** realpath 优先、父目录兜底、最后词法降级 —— 与 commandDecide.resolveSafe 同语义 */
function resolveSafe(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    try {
      const parent = path.dirname(p)
      if (parent !== p) return path.join(fs.realpathSync(parent), path.basename(p))
    } catch {
      /* 父目录也取不到，走词法 */
    }
    return path.resolve(p)
  }
}

function norm(p: string): string {
  return resolveSafe(p).replace(/[\\/]+$/, '').toLowerCase()
}

/**
 * 【NTFS 交换数据流（ADS）边界】Windows 文件名本身禁止 `:`（盘符除外），
 * 但 `report.xlsx:payload`、`file::$DATA` 这类形式会经 Win32 API 读写隐藏流：
 * realpath 与前缀检查看起来仍是普通的“工作区内”路径，实际触碰的却是隐藏流，
 * 可被提示注入用来把数据藏进常规文件列表与内容审计看不到的地方（ steganography 面）。
 * 失败关闭：剥离合法前缀（`\\?\`、盘符 `X:`、`\\?\UNC\`）后路径仍含 `:` 即视为 ADS。
 * 仅 win32 生效；POSIX 上 `:` 是合法文件名字符，不做此判定。
 */
export function hasAlternateDataStream(p: string): boolean {
  if (process.platform !== 'win32') return false
  let rest = p
  if (rest.startsWith('\\\\?\\')) rest = rest.slice(4)
  if (/^[a-z]:/i.test(rest)) rest = rest.slice(2)
  if (rest.startsWith('UNC\\')) rest = rest.slice(4)
  return rest.includes(':')
}

export class WorkspacePolicy {
  private static instance: WorkspacePolicy
  private constructor() {}

  static getInstance(): WorkspacePolicy {
    if (!WorkspacePolicy.instance) WorkspacePolicy.instance = new WorkspacePolicy()
    return WorkspacePolicy.instance
  }

  /** 当前生效的根目录（内置 + 默认项目目录 + 用户配置），已去重 */
  getRoots(): string[] {
    const userData = getHost().getPath('userData')
    // 刻意【不】把 process.cwd() 加进来：ReadTool 等历史实现认 cwd 会让
    // 整个仓库可读写，那是老口径的宽松之处，新边界不继承。
    const roots: string[] = [
      ...BUILTIN_ROOT_NAMES.map((d) => path.join(userData, d)),
      // 【v4.6】默认项目目录：没选文件夹时也有一个固定、可找到的落点
      path.join(userData, DEFAULT_PROJECT_DIR_NAME),
    ]
    try {
      const configured = ConfigStore.getInstance().get(WORKSPACE_DIRS_KEY)
      if (Array.isArray(configured)) {
        for (const d of configured) {
          if (typeof d === 'string' && d.trim()) roots.push(d.trim())
        }
      }
    } catch {
      /* 配置不可用 → 只用内置根，不因此放行也不因此拒绝 */
    }
    return Array.from(new Set(roots.map((r) => path.resolve(r))))
  }

  /** 默认项目目录的绝对路径（设置页展示 + 首次使用时创建） */
  getDefaultProjectDir(): string {
    return path.join(getHost().getPath('userData'), DEFAULT_PROJECT_DIR_NAME)
  }

  /**
   * 确保默认项目目录存在（幂等）。仅当用户没有配置任何工作目录时才创建 ——
   * 已选文件夹的人不需要这个默认落点，避免凭空多一个空目录。
   */
  ensureDefaultProjectDir(): string {
    const dir = this.getDefaultProjectDir()
    if (this.getConfiguredDirs().length === 0) {
      try {
        fs.mkdirSync(dir, { recursive: true })
      } catch {
        /* 建不出来时仍返回路径，工具执行时会如实报错 */
      }
    }
    return dir
  }

  /** 用户显式配置的工作目录（设置页读写用；不含内置根） */
  getConfiguredDirs(): string[] {
    try {
      const v = ConfigStore.getInstance().get(WORKSPACE_DIRS_KEY)
      return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) : []
    } catch {
      return []
    }
  }

  setConfiguredDirs(dirs: string[]): void {
    const clean = Array.isArray(dirs)
      ? Array.from(new Set(dirs.filter((d): d is string => typeof d === 'string' && d.trim().length > 0).map((d) => d.trim())))
      : []
    ConfigStore.getInstance().set(WORKSPACE_DIRS_KEY, clean)
  }

  /**
   * 判定一个路径是否落在工作区内。
   *
   * 【相对路径为什么不在这里判】Agent 工具（Read/Edit/Write）的参数常是
   * "hello.txt" 这类相对路径，由工具自己的 resolveSafePath 按
   * sandbox → workspace → cwd 顺序解析。若这里先 path.resolve 成 cwd 下的
   * 绝对路径，会把所有合法相对路径误判为"越界"，然后弹确认或直接拒绝。
   * 所以相对路径交回工具内层边界判定，本层只管绝对路径。
   */
  checkPath(input: string): WorkspacePathVerdict {
    if (!path.isAbsolute(input)) {
      return { inside: true, matchedRoot: null, resolved: input }
    }
    const resolved = path.resolve(input)
    // NTFS 交换数据流失败关闭：见 hasAlternateDataStream 注释（inc-99）
    if (hasAlternateDataStream(resolved)) {
      return { inside: false, matchedRoot: null, resolved }
    }
    const real = norm(resolved)
    for (const root of this.getRoots()) {
      const rootNorm = norm(root)
      if (real === rootNorm) return { inside: true, matchedRoot: root, resolved }
      if (real.startsWith(rootNorm + path.sep.toLowerCase())) return { inside: true, matchedRoot: root, resolved }
      if (real.startsWith(rootNorm + '/')) return { inside: true, matchedRoot: root, resolved }
    }
    return { inside: false, matchedRoot: null, resolved }
  }

  /**
   * Resolve an Agent file argument against the current workspace roots.
   *
   * Relative paths prefer an existing file inside any allowed root, then fall
   * back to the first root for create/not-found behavior. Every selected path
   * goes through checkPath(), including realpath resolution, so `..`, absolute
   * paths and symlink escapes cannot bypass the boundary.
   */
  resolveAgentPath(input: string): string {
    const raw = input.trim()
    if (!raw) throw new Error('file_path 不能为空')
    if (raw.includes('\0')) throw new Error('file_path 含 NUL 字符')
    if (hasAlternateDataStream(raw)) {
      throw new Error(`file_path 不允许 NTFS 交换数据流(ADS)路径: ${raw}`)
    }

    // On Windows, drive-relative paths such as `C:foo` depend on per-drive cwd
    // and are too ambiguous to validate safely.
    if (process.platform === 'win32' && /^[a-z]:/i.test(raw) && !path.isAbsolute(raw)) {
      throw new Error(`file_path 不能使用盘符相对路径: ${raw}`)
    }

    if (path.isAbsolute(raw)) {
      const verdict = this.checkPath(raw)
      if (!verdict.inside) {
        throw new Error(`file_path 必须在工作区内(sandbox/workspace 或设置中配置的工作目录): ${raw}`)
      }
      return verdict.resolved
    }

    const candidates = this.getRoots().map((root) => path.resolve(root, raw))
    const existingCandidates = candidates.filter((candidate) => fs.existsSync(candidate))
    const existing = existingCandidates.find((candidate) => this.checkPath(candidate).inside)
    if (existing) return existing
    if (existingCandidates.length > 0) {
      throw new Error(`file_path 越出工作区: ${raw}`)
    }

    const lexical = candidates.find((candidate) => this.checkPath(candidate).inside)
    if (lexical) return lexical

    throw new Error(`file_path 越出工作区: ${raw}`)
  }

  isInside(input: string): boolean {
    return this.checkPath(input).inside
  }
}
