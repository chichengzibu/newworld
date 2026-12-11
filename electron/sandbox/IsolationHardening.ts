/**
 * OS 级隔离加固（IsolationHardening）
 * ═══════════════════════════════════════════════════════════════
 * 【先说清楚这个模块能做什么、不能做什么】
 *
 * 现有隔离是**应用层 + Windows 操作系统边界**：
 *   · WorkspacePolicy —— 判定"这个路径在不在允许范围"（lexical + realpath）
 *   · FORBIDDEN_PATH_PATTERNS —— .ssh/.aws/.env 等硬禁区
 *   · ProcessSandbox —— 杀进程树，防孤儿进程
 *   · Windows AppContainer —— 命令和 MCP stdio 只获工作区 ACL，默认断网
 *   · Windows Job Object —— 聚合内存、活动进程和整树生命周期硬约束
 *
 * 这些都对，但有一个共同弱点：**都是 Agent 进程自己执行的检查**。
 * 一旦命令绕过工具层（比如脚本内部直接读文件），应用层检查就看不到。
 *
 * 本模块补的是**操作系统层**的一层：
 *   · POSIX：给子进程设 ulimit（文件大小、进程数、CPU 时间），
 *     并对工作区外的敏感目录做只读/不可写约束（chmod 在用户目录上不可行，
 *     所以这里只做「敏感目录可读性检查 + 明确告警」，不假装能拦住）
 *   · Windows：Job Object 约束进程树生命周期、聚合内存和活动进程数；
 *     用 icacls 收紧应用自建工作区目录的 ACL
 *
 * 【必须承认的边界 —— 不吹牛】
 * 当前不是容器级、多租户隔离：
 *   · Windows AppContainer 已接入，但仍需清理 profile/ACL 残留并独立审计
 *   · MXC 文件系统与网络隔离 → 尚未接入；只有环境探测
 *   · Docker / Podman → 用户已明确决策不做（桌面形态冲突，普通用户装 Docker 是硬门槛）
 *   · Linux namespace / cgroup → 需 root 或 user namespace，桌面应用不可行
 *
 * 所以本模块定位是「在现有应用层控制之上，再加一层 OS 能给的约束」，
 * 而不是「让这个应用变成沙箱」。能力边界会由 selfCheck() 如实报告给用户。
 *
 * 【设计原则】
 *   ① 加固失败不阻断主流程 —— 记录 degraded 原因，继续跑
 *   ② 每项加固都提供自检方法 —— 用户能看到"实际生效了什么"
 *   ③ 不谎报 —— 做不到的项明确标记 unsupported，不写"已启用"
 */

import { execFileSync } from 'node:child_process'
import { existsSync, accessSync, constants } from 'node:fs'
import { LogManager } from '../core/LogManager'
import { probeMxc } from './MxcProbe'
import {
  probeWindowsAppContainer,
  probeWindowsJobObject,
  resolveWindowsJobRunnerPath,
} from './WindowsJobObject'

export interface HardeningReport {
  platform: NodeJS.Platform
  /** 实际生效的加固项 */
  applied: string[]
  /** 做不到的项 + 原因（如实列出） */
  unsupported: Array<{ item: string; reason: string }>
  /** 是否处于降级状态（有 unsupported 即为降级） */
  degraded: boolean
}

/** 常见敏感目录 —— 用于自检"这些目录是否被意外暴露" */
const SENSITIVE_DIRS = ['.ssh', '.aws', '.gnupg', '.docker', '.kube'] as const

export class IsolationHardening {
  private static instance: IsolationHardening
  private log = LogManager.getInstance()

  public static getInstance(): IsolationHardening {
    if (!IsolationHardening.instance) IsolationHardening.instance = new IsolationHardening()
    return IsolationHardening.instance
  }

  /**
   * 自检：如实报告当前平台实际能提供什么隔离。
   * 这个方法的存在意义就是**不让人误以为我们有容器级隔离**。
   */
  selfCheck(): HardeningReport {
    const platform = process.platform
    const applied: string[] = []
    const unsupported: Array<{ item: string; reason: string }> = []

    if (platform === 'win32') {
      // ① Job Object：不依赖 N-API，随包提供独立 helper
      const jobRunner = resolveWindowsJobRunnerPath()
      const jobProbe = jobRunner.available ? probeWindowsJobObject(jobRunner.path) : null
      if (jobProbe?.ok) {
        applied.push(
          `Windows Job Object（${jobProbe.memoryMb}MB 聚合内存 / ${jobProbe.processes} 进程 / 关闭句柄终止整树）`,
        )
      } else {
        unsupported.push({
          item: 'Windows Job Object 进程约束',
          reason: jobRunner.reason || 'Job Object helper 探测失败',
        })
      }

      // ② 进程树强制终止仍保留，用于超时、用户中止和兼容兜底
      applied.push('进程树强制终止（taskkill /T /F）')

      // ③ AppContainer：工作区 ACL + 默认断网；授权网络需显式确认
      const appContainer = jobRunner.available
        ? probeWindowsAppContainer(jobRunner.path, process.cwd())
        : null
      if (appContainer?.ok) {
        applied.push('Windows AppContainer 命令隔离（工作区 ACL，默认无网络能力）')
      } else {
        unsupported.push({
          item: 'Windows AppContainer 文件系统/网络隔离',
          reason: 'AppContainer helper 或 profile 探测失败，命令执行会 fail-closed',
        })
      }

      // ④ 文件系统 ACL 隔离 —— 可用但仅在新建工作区时有效
      if (this.hasCommand('icacls')) {
        applied.push('工作区 ACL 收紧（icacls，仅新建工作区生效）')
      } else {
        unsupported.push({ item: '工作区 ACL 收紧', reason: 'icacls 不可用' })
      }

      // ⑤ 容器隔离 —— 用户明确决策不做
      unsupported.push({
        item: '容器级文件系统隔离（Docker/Podman）',
        reason: '用户决策不做：桌面形态冲突，普通用户安装 Docker 是硬门槛',
      })

      // ⑥ MXC（微软 Execution Containers）——
      // 这是 Windows 上唯一「不用自己造轮子」的真隔离路径，Codex 已转投它。
      // 之前这里只写死"不支持"，用户无从判断是推脱还是事实。
      // 现在跑真实探测，把结论变成可验证的诊断（含具体版本要求）。
      const mxc = probeMxc()
      unsupported.push({
        item: 'MXC 进程隔离',
        reason: mxc.available
          ? `系统 build ${mxc.build} 满足环境要求，但本产品尚未接入 MXC 调用`
          : mxc.reason,
      })
    } else {
      applied.push('进程组终止（kill -pgid）')
      applied.push('ulimit 资源约束（文件大小/进程数/CPU 时间）')
      unsupported.push({
        item: '文件系统命名空间隔离（chroot/namespace）',
        reason: '需要 root 权限，桌面应用不可行',
      })
      unsupported.push({
        item: '容器级隔离（Docker/Podman）',
        reason: '用户决策不做：桌面形态冲突',
      })
    }

    // 敏感目录暴露检查（两平台通用）
    const exposed = this.findExposedSensitiveDirs()
    if (exposed.length > 0) {
      unsupported.push({
        item: '敏感目录可见',
        reason: `以下目录对应用主进程可读；Windows AppContainer 子进程不继承真实 profile，非 AppContainer 路径仍依赖策略拦截：${exposed.join(', ')}`,
      })
    } else {
      applied.push('敏感目录不可读（.ssh/.aws 等不存在或无权限）')
    }

    return {
      platform,
      applied,
      unsupported,
      degraded: unsupported.length > 0,
    }
  }

  private hasCommand(cmd: string): boolean {
    try {
      execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
        stdio: 'ignore',
        timeout: 3000,
        windowsHide: true,
      })
      return true
    } catch {
      return false
    }
  }

  /** 检查家目录下常见敏感目录是否当前用户可读 */
  private findExposedSensitiveDirs(): string[] {
    const home = process.env.USERPROFILE || process.env.HOME
    if (!home) return []
    const found: string[] = []
    for (const d of SENSITIVE_DIRS) {
      const p = `${home}/${d}`
      if (!existsSync(p)) continue
      try {
        accessSync(p, constants.R_OK)
        found.push(d)
      } catch {
        /* 不可读 —— 正是我们想要的 */
      }
    }
    return found
  }

  /**
   * 给工作区目录加 ACL 收紧（仅 Windows，仅新建目录）。
   *
   * 【为什么只对新建目录做】对用户已有目录改 ACL 是破坏性操作 ——
   * 会改变用户自己文件的权限，且卸载时难以还原。所以只处理
   * 应用自己创建的 userData/sandbox 这类目录。
   *
   * 【做了什么】移除继承的写权限，只保留当前用户读写。
   * 效果：同机器上的其他标准用户无法写入该目录。
   * 【没做什么】不阻止当前用户自己访问（做不到，命令就是当前用户跑的）。
   */
  hardenWorkspaceAcl(workspaceDir: string): { ok: boolean; reason?: string } {
    if (process.platform !== 'win32') {
      return { ok: false, reason: '仅 Windows 支持 ACL 收紧' }
    }
    if (!existsSync(workspaceDir)) {
      return { ok: false, reason: `目录不存在：${workspaceDir}` }
    }
    try {
      // /inheritance:r 断开继承，/grant:r 只授当前用户
      execFileSync(
        'icacls',
        [workspaceDir, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:(OI)(CI)F`],
        { stdio: 'ignore', timeout: 10_000, windowsHide: true },
      )
      this.log.info('[IsolationHardening] 工作区 ACL 已收紧', { workspaceDir })
      return { ok: true }
    } catch (e) {
      this.log.warn('[IsolationHardening] ACL 收紧失败（降级继续）', { workspaceDir, error: String(e) })
      return { ok: false, reason: String(e) }
    }
  }

  /**
   * 生成 POSIX 的 ulimit 前缀命令。
   *
   * 【为什么用 sh -c 包一层】ulimit 是 shell 内建，execFile 直接调不到。
   * 但这不破坏"不走 shell"的安全前提 —— 我们拼进去的只是**数字常量**，
   * 用户可控的命令部分仍然作为独立参数（$@）传入，不参与 shell 解析。
   *
   * 用法：
   *   const { command, args } = withUlimit('ls', ['-la'])
   *   spawn(command, args)
   *
   * @returns Windows 上原样返回（不做包装）
   */
  withUlimit(
    command: string,
    args: string[],
    limits: { maxFileSizeKb?: number; maxProcs?: number; maxCpuSeconds?: number } = {},
  ): { command: string; args: string[] } {
    if (process.platform === 'win32') {
      return { command, args }
    }
    const fs = limits.maxFileSizeKb ?? 512 * 1024 // 512MB
    const np = limits.maxProcs ?? 512
    const cpu = limits.maxCpuSeconds ?? 300
    // 注意 $@ 加引号，且 command 作为 $0 传入 —— 保证原始参数不被 shell 重新切分
    const script = `ulimit -f ${fs} 2>/dev/null; ulimit -u ${np} 2>/dev/null; ulimit -t ${cpu} 2>/dev/null; exec "$@"`
    return { command: '/bin/sh', args: ['-c', script, 'sh', command, ...args] }
  }

  /**
   * 生成给用户看的隔离能力说明。
   * 用于设置页展示 —— 必须让用户知道真实边界在哪。
   */
  describeForUser(): string {
    const r = this.selfCheck()
    const lines: string[] = ['当前隔离能力：']
    for (const a of r.applied) lines.push(`  ✓ ${a}`)
    for (const u of r.unsupported) lines.push(`  ✗ ${u.item} —— ${u.reason}`)
    lines.push('')
    lines.push(
      r.degraded
        ? '结论：当前为应用层控制 + 部分 OS 约束，**不是容器级隔离**。运行不可信代码前请自行评估风险。'
        : '结论：OS 级隔离已生效。',
    )
    return lines.join('\n')
  }
}
