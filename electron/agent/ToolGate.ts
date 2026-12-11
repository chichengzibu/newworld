/**
 * New World - 工具权限门 (M2-B)
 *
 * 【要修的安全洞】
 * EditTool.ts:56 标注了 `requiresPermission: true`,但这个字段在整个 run loop
 * 里【从未被读取】—— 只有 listTools() 把它暴露给外部查看。
 * 后果: EditTool 写文件(EditTool.ts:119-120)没有任何确认、没有 diff 预览、
 * 没有 dry-run。本地小模型跑偏时,可以在用户完全无感知的情况下改掉
 * sandbox/workspace 里的任意文件。
 *
 * 与 BashTool 的对比很刺眼:
 *   BashTool → commandDecide.execCommand() → 三层决策(AUTO 13 / CONFIRM 20 / deny)
 *              + secrets 路径段 guard + cwd 沙箱检查 + fail-closed 审计
 *   EditTool  → 直接写,零检查
 *
 * 【设计:权限是 Harness 的横切关注点】
 * 不在每个工具里各写一套检查(那正是当前分裂的原因),而是统一调度:
 *   工具声明元数据 → ToolGate 判定 → 执行 or 拒绝。
 * BashTool 自己的 commandDecide 保留(它有更细的命令级白名单),
 * 但 ToolGate 作为兜底层,确保任何新工具都不会"忘记检查"。
 *
 * 【fail-safe 原则】
 * 判定不确定时一律 CONFIRM 而非放行。安全边界上,"不知道"不等于"可以"。
 */
import { LogManager } from '../core/LogManager'
import type { PiPiTool, RuntimeToolContext, ToolApprovalGrant } from './tools/Tool'
import type { ContextKind } from './tools/constants'
import { oneLineUntrustedField } from './tools/untrustedContent'

export type ToolPermission = 'auto' | 'confirm' | 'deny'

export interface ToolGateDecision {
  allowed: boolean
  permission: ToolPermission
  reason: string
  /** 需要人工确认时的提示文案 */
  prompt?: string
  /** One-shot grant passed to the tool only after explicit approval. */
  approvalGrant?: ToolApprovalGrant
}

/**
 * RBAC 判定结果（由主进程注入，ToolGate 本身不直接依赖 PermissionManager）。
 * - allowed=false → 工具被当前激活权限集禁止，直接 deny
 * - 返回 null → 没有配置/没有激活权限集，交回 ToolGate 原有档位判定
 */
export interface ToolRbacDecision {
  allowed: boolean
  reason: string
}

/**
 * 工作区边界判定结果（由主进程注入，ToolGate 本身不依赖 fs/userData）。
 * - inside=true  → 工作区内，照常按档位判定
 * - inside=false → 越界：转人工确认（不硬拒），与 Codex workspace-write 档语义一致
 * - null         → 未配置/判定不可用，交回原有档位判定（与 rbacCheck 同款 fail-open 边界）
 */
export interface WorkspaceCheckDecision {
  inside: boolean
  matchedRoot?: string | null
}

export interface ToolGateHooks {
  /**
   * 【统一工作区边界】只对路径型工具的参数做"是否在工作区内"判定。
   * 生产由 LlmAgentBrain 注入 WorkspacePolicy.checkPath；单测不注入 = 不改变既有行为。
   * 越界时走 requestConfirmation（升级给人），不直接 deny —— 硬禁区另有 FORBIDDEN_PATH_PATTERNS。
   */
  workspaceCheck?: (path: string) => WorkspaceCheckDecision | null
  /**
   * 【v4.8】RBAC 能力级检查（用户在「设置 → 权限管理」选的安全/标准/全量）。
   * 按工具名映射到 category/action，不传 resource —— 避免把 sandbox/workspace
   * 路径误判为不在 safe 模板的 $HOME/Documents 白名单里。
   * 注入回调而非在 ToolGate 内 import PermissionManager，是为了让单测(node 环境、
   * 无 electron userData)能独立验证档位逻辑；生产由 LlmAgentBrain 注入真实判定。
   */
  rbacCheck?: (toolName: string) => ToolRbacDecision | null
  /**
   * 请求用户确认。仅 contextKind==='ui' 时才会被调用 ——
   * headless / scheduler / im_inbound 无法弹窗,一律按拒绝处理
   * (与 commandDecide 的既有策略一致:不因为"没人在"就默认同意)。
   */
  requestConfirmation?: (toolName: string, prompt: string) => Promise<boolean>
  /**
   * 调用方显式声明"这些写操作已预先获得授权"。
   *
   * 用于确实无人值守但已在上层做过授权的场景(如用户为某个定时任务
   * 单独授权过)。这是【显式注入】而非全局开关 ——
   * 生产调用方不传就是拒绝,不存在可被误用的旁路。
   */
  preApproved?: boolean
}

const log = LogManager.getInstance()

/**
 * 内置工具的默认权限。
 * 依据:只读无副作用 → auto;写/删 → confirm;不可逆且破坏性强 → deny。
 */
const DEFAULT_PERMISSIONS: Record<string, ToolPermission> = {
  // 只读:无副作用
  Read: 'auto',
  Glob: 'auto',
  Grep: 'auto',
  // 【M4-D 补登】load_skill 是只读(读技能正文文件,无副作用)。
  //   此前漏登 → 落到兜底 'confirm' → headless 场景【直接被拒】,
  //   UI 场景每加载一次技能就弹一次确认框。
  //   症状:「技能被应用」这件事在数据里根本不存在(M4-D 的信号源),
  //   且只读操作被当成有副作用,徒增打断。
  load_skill: 'auto',
  // 【v4.18】memory_read 是只读（读本地记忆文件，无副作用）。
  //   不登记就会落兜底 'confirm'，重现 load_skill 当年那个坑：
  //   查一次记忆弹一次确认框 —— 而渐进式披露的设计前提是
  //   "模型每轮都可能读记忆"，弹确认等于把这个功能废掉。
  memory_read: 'auto',
  // 【v4.18】memory_write 是**写**操作 —— 会让后续所有会话的上下文改变。
  // 按项目规则（写/删 → confirm）就该是 confirm，这里不搞特殊豁免。
  //
  // 【为什么不给 auto】记忆自编辑刻意不加防投毒限制（见 MemoryWriteTool 头部），
  // 那"用户知情"就是唯一的拦阻点。模型要改记忆时弹一次确认，
  // 成本是偶尔一次点击，收益是"记忆被改写"这件事用户至少看见过。
  // 若将来改为 auto，等于把追溯责任完全推给审计日志，需要重新评估。
  memory_write: 'confirm',
  // 【inc-211】memory_graph / memory_community / memory_timeline 是深度记忆的只读查询
  // （实体图谱/社区摘要/时序回放 —— 纯读派生索引，无副作用）。
  // 不登记就会落兜底 'confirm'，重现 load_skill 当年的坑：模型查一次记忆结构弹一次确认框，
  // 查询面形同虚设（headless 直接被拒）。
  memory_graph: 'auto',
  memory_community: 'auto',
  memory_timeline: 'auto',
  // 【inc-223】memory_search 是模型主动记忆搜索（关键词召回摘要菜单 —— 纯只读无副作用，
  //   与 memory_read/深度记忆查询同威胁模型）。不登记就会落兜底 'confirm'，重现 load_skill 当年的坑：
  //   模型搜一次记忆弹一次确认框，主动搜索形同虚设（headless 直接被拒）。
  memory_search: 'auto',
  // web_search 的档位由其 metadata 声明决定（requiresPermission:true → confirm），不登记于此表。
  // 【inc-41】read_email / read_calendar 是只读连接器读取（IMAP/ICS 出站拉取，无本地副作用）。
  //   授权面是设置页的账号/订阅配置本身（未配置时连接器显式失败「未接入」），
  //   不登记就会落兜底 'confirm'，重现 load_skill 当年的坑：读一次邮件弹一次确认框，
  //   headless 场景直接被拒。
  read_email: 'auto',
  read_calendar: 'auto',
  // 【inc-52】find_calendar_free_slots 是基于 ICS 订阅真实日程的只读闲忙计算（无新凭据、无本地副作用），
  //   授权面同 read_calendar（设置页订阅配置）；不登记会落兜底 'confirm'。
  find_calendar_free_slots: 'auto',
  // 【inc-46】read_webdav_files / read_webdav_file 是只读云盘读取（WebDAV 出站拉取，无本地副作用）。
  //   授权面是设置页的 WebDAV 账号配置本身（未配置时连接器显式失败「云盘未接入」），
  //   不登记就会落兜底 'confirm'，重现 load_skill 当年的坑。
  read_webdav_files: 'auto',
  read_webdav_file: 'auto',
  // 【inc-50】read_github_repos / read_github_issues / read_github_issue 是只读 GitHub 读取（REST 出站拉取，无本地副作用）。
  //   授权面是设置页的 GitHub 令牌配置本身（未配置时连接器显式失败「GitHub 未接入」），
  //   不登记就会落兜底 'confirm'，重现 load_skill 当年的坑。
  read_github_repos: 'auto',
  read_github_issues: 'auto',
  read_github_issue: 'auto',
  // 【inc-55】read_github_pulls / read_github_pull 是只读 GitHub PR 读取（REST 出站拉取，无本地副作用）。
  //   授权面同 read_github_issue（设置页 GitHub 令牌配置）；不登记会落兜底 'confirm'。
  read_github_pulls: 'auto',
  read_github_pull: 'auto',
  // 【inc-51】create_github_issue / comment_github_issue 是**写**操作 —— 真实在 GitHub 上创建内容，
  //   对仓库所有协作者可见。未登记时会落兜底 'confirm'，这里显式登记只为表格自解释
  //   （与 send_email / write_webdav_file 同模式）：每次创建/评论前必须让用户看见对象。
  create_github_issue: 'confirm',
  comment_github_issue: 'confirm',
  // 【inc-56】merge_github_pull / close_github_pull / reopen_github_pull 是**写**操作 —— 真实改动 GitHub 上的 PR 状态（合并不可轻易撤回）。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释（与 create_github_issue 同模式）：每次合并/关闭/重开前必须让用户看见对象。
  merge_github_pull: 'confirm',
  close_github_pull: 'confirm',
  reopen_github_pull: 'confirm',
  // 【inc-57】close_github_issue / reopen_github_issue 是**写**操作 —— 真实改动 GitHub 上的 issue 状态。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释（与 close_github_pull 同模式）。
  close_github_issue: 'confirm',
  reopen_github_issue: 'confirm',
  // 【inc-58】download_email_attachment 是**写**操作 —— 真实在本地工作区落盘新建文件。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释（与 write_webdav_file 同模式）：每次下载前必须让用户看见目标路径。
  download_email_attachment: 'confirm',
  // 【inc-60】delete_webdav_file 是**高危**写操作 —— 云盘删除不可恢复（多数服务器无回收站）。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释（与 write_webdav_file 同模式）：每次删除前必须让用户看见完整路径。
  delete_webdav_file: 'confirm',
  // 【inc-61】create_webdav_folder 是**写**操作 —— 真实在云盘创建目录（破坏性低但留下真实痕迹）。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释（与 write_webdav_file 同模式）：每次创建前必须让用户看见完整路径。
  create_webdav_folder: 'confirm',
  // 【inc-42】send_email 是**写**操作 —— 真实外发邮件，不可撤回。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释
  //   （与 memory_write 同模式）：每次发送前必须让用户看见。
  send_email: 'confirm',
  // 【inc-47】write_webdav_file 是**写**操作 —— 真实上传云盘，会覆盖目标路径既有内容。
  //   未登记时会落兜底 'confirm'，这里显式登记只为表格自解释
  //   （与 send_email 同模式）：每次上传前必须让用户看见目标路径。
  write_webdav_file: 'confirm',
  // 【P3】委派本身不直接读写文件:它只派生子代理,子代理的每次工具调用仍走各自权限门,
  // 因此不构成提权。若标 confirm,headless/定时任务会因无人确认而整体拒绝编排。
  parallel_subtasks: 'auto',
  // 写:需要用户知情
  Edit: 'confirm',
  Write: 'confirm',
  // 执行:走 BashTool 自己的 commandDecide 分档,这里只兜底敏感路径
  Bash: 'auto',
  // Desktop input has its own foreground-window preview and always asks the
  // user for one action at a time. Registering it explicitly keeps it out of
  // the unknown-tool fallback while preserving the confirm requirement.
  computer_use: 'confirm',
}

/**
 * 无论档位如何都必须查敏感路径的工具 —— 它们的参数里能藏文件路径。
 * Bash 在列:`rm -rf ~/.ssh` 的路径藏在 args 数组里,不扫就会漏。
 *
 * 【Glob / Grep 为何不在这里】它们的越界由工具内层 resolveSafeCwd 硬拒
 * (不走"问人"路径)。若同时放进本集合,ToolGate 先问人并获批,内层仍会
 * 硬拒 —— "批准了还是失败"是比直接拒绝更糟的体验。故只保留统一由
 * WorkspacePolicy 判定的 4 个工具,Glob/Grep 的边界在 _globInternals 内同源。
 */
const ALWAYS_PATH_CHECKED = new Set(['Bash', 'Edit', 'Write', 'Read'])

/**
 * 【不重复拦截】已有更细权限层的工具 —— ToolGate 只做敏感路径兜底,
 * 权限决策交还给它自己那套(命令级白名单/档位)。
 *
 * BashTool → commandDecide.execCommand: AUTO 13 项 / CONFIRM 20 项 / deny,
 * 且带 fail-closed 审计留痕。若 ToolGate 先拦,BashTool 那套永远跑不到,
 * 既重复实现又让审计链断掉 —— contextKind 贯穿机制正是靠它验证的。
 */
const DELEGATED_PERMISSION = new Set(['Bash'])

/** 路径逃逸检查:所有路径型工具都必须过这一关。
 *  agent 工具的合法根是 sandbox / workspace;process.cwd() 在开发态下
 *  等于整个仓库可读(ReadTool.ts:31),这里额外拦掉明显不该碰的路径。 */
const FORBIDDEN_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws([\\/]|$)/i,
  /(^|[\\/])\.gnupg([\\/]|$)/i,
  /(^|[\\/])Windows([\\/])System32([\\/])/i,
  /(^|[\\/])\.env(\.|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /id_rsa/i,
  // 【inc-148 对抗矩阵】经典凭据库 —— 与 SECRETS_GUARD_PATTERNS(constants.ts)同类的
  // 本层投影:.netrc/.npmrc/.pypirc/.git-credentials 为文件形态,.docker/.kube 为目录
  // 形态;段匹配,my.npmrc/.dockerignore 等近似名不误伤。工作区内的凭据库文件同样拦截
  // (.env 既有先例:工作区内 .env 不因"在工作区内"洗白)。
  /(^|[\\/])\.netrc([\\/]|$)/i,
  /(^|[\\/])\.npmrc([\\/]|$)/i,
  /(^|[\\/])\.pypirc([\\/]|$)/i,
  /(^|[\\/])\.git-credentials([\\/]|$)/i,
  /(^|[\\/])\.docker([\\/]|$)/i,
  /(^|[\\/])\.kube([\\/]|$)/i,
]

/**
 * 从 args 里尽力提取待检查的路径串。
 *
 * 不只是单个 path 字段:Bash 的参数是数组(`rm -rf ~/.ssh`),
 * 只认字符串键会让危险路径从 args 数组里溜过去 —— 这是一个真实的绕过。
 * 故对所有字符串值做扁平化扫描。
 */
function extractPaths(args: Record<string, unknown>): string[] {
  const out: string[] = []
  const push = (v: unknown): void => {
    if (typeof v === 'string' && v.length > 0) out.push(v)
    else if (Array.isArray(v)) v.forEach(push)
  }
  for (const key of ['file_path', 'path', 'filePath', 'target', 'dest', 'destination']) {
    push(args[key])
  }
  // Bash 的 command / args 也要查 —— "rm -rf ~/.ssh" 里路径藏在 args 数组中
  push(args.command)
  push(args.args)
  return out
}

/** 取第一个路径(用于生成确认提示) */
function extractPath(args: Record<string, unknown>): string | null {
  return extractPaths(args)[0] ?? null
}

export class ToolGate {
  /**
   * 判定一个工具调用是否放行。
   *
   * @param tool 工具实例(读其 metadata.requiresPermission 与名称)
   * @param args LLM 传入的参数
   * @param ctx  显式执行上下文(决定能否弹窗)
   * @param hooks 确认桥(headless 场景不传)
   */
  static async check(
    tool: PiPiTool,
    args: Record<string, unknown>,
    ctx: RuntimeToolContext | undefined,
    hooks?: ToolGateHooks,
  ): Promise<ToolGateDecision> {
    const name = tool.metadata?.name ?? 'unknown'

    // ① 工具自身显式声明 deny —— 尊重工具作者的判断
    if ((tool.metadata as { deny?: boolean })?.deny === true) {
      return { allowed: false, permission: 'deny', reason: `工具 ${name} 被标记为禁止执行` }
    }

    // ①bis 【v4.8】RBAC 能力级检查 —— 用户配置的权限集真正生效的地方。
    // 放在档位判定之前：即使某工具档位是 auto(如 Bash/Read)，只要用户在
    // 「设置 → 权限管理」把对应能力关掉(safe 模板 shell=none / filesystem=read)，
    // 就必须拒绝。只判能力级别、不传 resource，避免路径白名单误伤 workspace。
    if (hooks?.rbacCheck) {
      let rbac: ToolRbacDecision | null = null
      try {
        rbac = hooks.rbacCheck(name) ?? null
      } catch (e) {
        // 判定回调异常 → fail-safe 拒绝(与确认桥异常一致)
        return {
          allowed: false,
          permission: 'deny',
          reason: `权限判定异常,已拒绝(${(e as Error).message})`,
        }
      }
      if (rbac && !rbac.allowed) {
        log.warn(`ToolGate: RBAC 拒绝 ${name} —— ${rbac.reason}`)
        return { allowed: false, permission: 'deny', reason: `权限集已禁止:${rbac.reason}` }
      }
    }

    // ② 权限档位:metadata.requiresPermission 为真 → 至少 confirm
    //
    // 【口径说明 — 别只改一半】
    // `requiresPermission: false` 并不等于「auto」:它只说明"这个工具没有声明
    // 需要权限",具体档位仍查 DEFAULT_PERMISSIONS,查不到就落到兜底 'confirm'。
    // 兜底是**故意的** —— 陌生工具默认保守(见 ToolGate.test.ts「未知工具默认保守」),
    // 且不能由工具自己声明来降档:声明 false 的工具未必真的无副作用
    // (例:D1ScreenshotQA 声明 false,但截图本身是可见的隐私面)。
    //
    // → 代价:**新增只读工具必须在本表登记**,否则会静默变成 confirm
    //   (headless 被拒 / UI 每次弹窗)。tests/unit/ToolGate.test.ts 有
    //   「内置工具档位与声明一致」用例盯着这件事,漏登记会红。
    const declared = (tool.metadata as { requiresPermission?: boolean })?.requiresPermission === true
    const permission: ToolPermission = declared
      ? 'confirm'
      : (DEFAULT_PERMISSIONS[name] ?? 'confirm')

    if (permission === 'deny') {
      return { allowed: false, permission: 'deny', reason: `工具 ${name} 不允许执行` }
    }

    // ③ 路径逃逸检查。
    //   confirm 级工具必查;Bash/Read 即使是 auto 也必查 ——
    //   "rm -rf ~/.ssh" 里的路径藏在 args 数组,不扫就会漏。
    if (permission === 'confirm' || ALWAYS_PATH_CHECKED.has(name)) {
      for (const p of extractPaths(args)) {
        for (const re of FORBIDDEN_PATH_PATTERNS) {
          if (re.test(p)) {
            log.warn(`ToolGate: 拒绝 ${name} 访问敏感路径 ${p}`)
            return {
              allowed: false,
              permission: 'deny',
              reason: `拒绝访问敏感路径(匹配安全规则:${p})`,
            }
          }
        }
      }
    }

    // ③bis 【统一工作区边界】越界 → 升级给人确认（不是硬拒）。
    //  放在硬禁区之后：.ssh/.aws 等依旧无条件 deny，不会因为"在工作区内"被洗白。
    //  放在 auto 之前：Read/Glob 这类只读工具越界也必须问人，否则 auto 直接放行 = 边界形同虚设。
    //  只对能拿到路径的工具生效；拿不到路径（如 web_search）不适用本判定。
    let outsideWorkspace = false
    let workspacePrompt = ''
    if (hooks?.workspaceCheck && ALWAYS_PATH_CHECKED.has(name)) {
      const paths = extractPaths(args)
      for (const p of paths) {
        let verdict: WorkspaceCheckDecision | null = null
        try {
          verdict = hooks.workspaceCheck(p)
        } catch (e) {
          // 判定器异常 → fail-safe 拒绝（与 rbacCheck 确认桥异常同款语义）
          return {
            allowed: false, permission: 'deny',
            reason: `工作区判定异常,已拒绝(${(e as Error).message})`,
          }
        }
        if (verdict && !verdict.inside) {
          outsideWorkspace = true
          workspacePrompt = `${name} 要访问工作区外的路径: ${p}`
          break
        }
      }
    }

    // ④ auto 直接放行 —— 但越界例外，转人工确认
    if (permission === 'auto' && !outsideWorkspace) {
      return { allowed: true, permission: 'auto', reason: '只读操作,自动放行' }
    }

    // ④bis 已委托的工具:Bash 由 commandDecide 按命令档位决策(它有更细的
    //      AUTO/CONFIRM/deny 三层 + fail-closed 审计留痕)。ToolGate 在此
    //      重复拦一次既无必要,又会让审计链断裂 —— 放行给它判断。
    if (DELEGATED_PERMISSION.has(name)) {
      return { allowed: true, permission: 'confirm', reason: '交由工具自身的权限层(commandDecide)决策' }
    }

    // ⑤ confirm:必须有人在场并明确同意
    //  越界工具用专门的提示文案，让用户知道"这是工作区外"而不只是普通确认
    const contextKind: ContextKind = ctx?.contextKind ?? 'headless'
    let prompt = outsideWorkspace ? workspacePrompt : buildPrompt(name, args)
    let approvalContext: unknown

    if (contextKind === 'ui' && !outsideWorkspace && tool.preparePermission) {
      try {
        const prepared = await tool.preparePermission(args, ctx)
        if (!prepared || typeof prepared.prompt !== 'string' || !prepared.prompt.trim()) {
          throw new Error('permission preview returned an empty prompt')
        }
        prompt = prepared.prompt
        approvalContext = prepared.approvalContext
      } catch (e) {
        const reason = `工具 ${name} 的确认预览失败，已拒绝：${(e as Error).message}`
        log.warn(reason)
        return { allowed: false, permission: 'confirm', reason, prompt }
      }
    }

    if (contextKind !== 'ui') {
      // 无 UI 上下文 → 无法获得用户确认 → 拒绝(不默认放行)。
      //
      // 【为什么不留"豁免开关"】
      // 曾考虑过 globalThis.__newworldHeadlessExempt 之类的测试后门,
      // 但那是把安全边界建立在"没人会写这行代码"的约定上 ——
      // 任何人加一行赋值就能绕过 fail-safe。已废弃该方向。
      // 需要在非 UI 上下文预授权的,必须由调用方【显式传参】
      // opts.preApprovedToolConfirm,走与 requestToolConfirmation 同构的
      // 注入路径:生产调用方不传就是拒绝,不存在可被误用的全局旁路。
      if (hooks?.preApproved) {
        return {
          allowed: true,
          permission: 'confirm',
          reason: '调用方已声明预授权(显式注入)',
          approvalGrant: {
            toolName: name,
            approvedAt: Date.now(),
            ...(approvalContext !== undefined ? { context: approvalContext } : {}),
          },
        }
      }
      return {
        allowed: false,
        permission: 'confirm',
        reason: `${name} 需要用户确认,但当前上下文(${contextKind})无法弹窗,已拒绝`,
        prompt,
      }
    }

    if (!hooks?.requestConfirmation) {
      // 有 UI 但没接确认桥 → 仍然拒绝(缺桥 ≠ 免确认)
      log.warn(`ToolGate: ${name} 需要确认但未接入确认桥,已拒绝`)
      return {
        allowed: false,
        permission: 'confirm',
        reason: `${name} 需要确认但确认通道不可用,已拒绝(fail-safe)`,
        prompt,
      }
    }

    try {
      const ok = await hooks.requestConfirmation(name, prompt)
      return ok
        ? {
            allowed: true,
            permission: 'confirm',
            reason: '用户已确认',
            approvalGrant: {
              toolName: name,
              approvedAt: Date.now(),
              ...(approvalContext !== undefined ? { context: approvalContext } : {}),
            },
          }
        : { allowed: false, permission: 'confirm', reason: '用户拒绝执行', prompt }
    } catch (e) {
      log.warn(`ToolGate: 确认桥异常(${e instanceof Error ? e.message : e}),按拒绝处理`)
      return {
        allowed: false,
        permission: 'confirm',
        reason: '确认过程出错,已拒绝(fail-safe)',
        prompt,
      }
    }
  }

  /** 批量判定 —— 供未来"执行前预览整个计划"用 */
  static async checkAll(
    tools: Array<{ tool: PiPiTool; args: Record<string, unknown> }>,
    ctx: RuntimeToolContext | undefined,
    hooks?: ToolGateHooks,
  ): Promise<ToolGateDecision[]> {
    const out: ToolGateDecision[] = []
    for (const { tool, args } of tools) {
      out.push(await ToolGate.check(tool, args, ctx, hooks))
    }
    return out
  }
}

function buildPrompt(name: string, args: Record<string, unknown>): string {
  const p = extractPath(args)
  if (name === 'Edit') {
    return p
      ? `即将修改文件:${p}`
      : '即将修改文件'
  }
  if (name === 'Bash') {
    const cmd = typeof args.command === 'string' ? args.command : '(未提供)'
    return `即将执行命令:${cmd}`
  }
  // create_artifact 的路径由工具自己固定在 userData/workspace，args 里只有文件名；
  // 提示里把「文件类型 + 文件名」说清楚，用户才知道自己确认的是哪份成品。
  if (name === 'create_artifact') {
    const type = typeof args.type === 'string' ? args.type : '未知类型'
    const file = typeof args.filename === 'string' ? args.filename : '未命名'
    return `即将生成成品文件:${file}（${type}）`
  }
  // create_artifact_batch 同理:路径固定在 workspace;它的确认预览由工具
  // preparePermission 给出(几份/类型/占位符),这里只是预览缺失时的兜底。
  if (name === 'create_artifact_batch') {
    const type = typeof args.type === 'string' ? args.type : '未知类型'
    const count = Array.isArray(args.items) ? args.items.length : 0
    return `即将批量生成 ${count} 份成品文件（${type}）`
  }
  if (name === 'computer_use') {
    const action = typeof args.action === 'string' ? args.action : '未知动作'
    return `即将对当前前台窗口执行桌面动作：${action}`
  }
  // write_webdav_file 的目标路径在 args.path；提示里说清「要往云盘上传哪个文件」，
  // 用户确认的才是具体对象而非笼统的工具名。
  if (name === 'write_webdav_file') {
    const path = typeof args.path === 'string' ? args.path : '(未提供)'
    return `即将上传文本文件到云盘:${path}`
  }
  // 【inc-59】send_email 确认预览：收件人/主题必须可见；带附件时附件清单必须可见 ——
  //   盲确认一封「发了什么完全不可见」的外发邮件是不可接受的。
  if (name === 'send_email') {
    const to = typeof args.to === 'string' && args.to.trim() ? args.to.trim() : '(未提供)'
    const subject = typeof args.subject === 'string' && args.subject.trim() ? args.subject.trim() : '(无主题)'
    const atts = Array.isArray(args.attachments) ? args.attachments : []
    const attPart = atts.length
      ? '，含附件 ' + atts.length + ' 个（' + atts.map((a) => (typeof a === 'string' && a.trim() ? a.trim() : '?')).join('、') + '）'
      : ''
    // inc-62：带 HTML 正文时在确认语境中点明 —— 富文本渲染效果与纯文本回退差异大，用户应知情
    const htmlPart = typeof args.html === 'string' && args.html.trim() ? '，含 HTML 正文' : ''
    return `即将发送邮件：收件人 ${to}，主题「${subject}」${htmlPart}${attPart}`
  }
  // create_github_issue / comment_github_issue 的确认预览：说清「要往哪个仓库创建什么/
  // 评论哪个 issue」，用户确认的才是具体对象而非笼统的工具名。
  if (name === 'create_github_issue') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const title = typeof args.title === 'string' ? args.title : '(未提供)'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    return `即将在 GitHub 创建 issue:${where}「${title}」`
  }
  if (name === 'comment_github_issue') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const number = typeof args.number === 'number' ? args.number : '?'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    return `即将评论 GitHub issue:${where}#${number}`
  }
  // 【inc-56】PR 写入预览：合并/关闭/重开的对象与合并方式必须在确认语境中可见
  if (name === 'merge_github_pull') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const number = typeof args.number === 'number' ? args.number : '?'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    const method = typeof args.merge_method === 'string' && args.merge_method !== '' ? args.merge_method : '仓库设置'
    return `即将合并 GitHub PR：${where}#${number}（合并方式：${method}）`
  }
  if (name === 'close_github_pull') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const number = typeof args.number === 'number' ? args.number : '?'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    return `即将关闭 GitHub PR（仅关闭不合并）：${where}#${number}`
  }
  if (name === 'reopen_github_pull') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const number = typeof args.number === 'number' ? args.number : '?'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    return `即将重开 GitHub PR：${where}#${number}`
  }
  // 【inc-57】issue 关闭/重开预览：对象必须在确认语境中可见
  if (name === 'close_github_issue') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const number = typeof args.number === 'number' ? args.number : '?'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    return `即将关闭 GitHub issue（仅关闭不删除）：${where}#${number}`
  }
  if (name === 'reopen_github_issue') {
    const owner = typeof args.owner === 'string' ? args.owner : ''
    const repo = typeof args.repo === 'string' ? args.repo : ''
    const number = typeof args.number === 'number' ? args.number : '?'
    const where = owner && repo ? owner + '/' + repo : '(缺省仓库)'
    return `即将重开 GitHub issue：${where}#${number}`
  }
  // 【inc-58】附件下载预览：目标路径必须在确认语境中可见
  if (name === 'download_email_attachment') {
    const uid = typeof args.uid === 'string' ? args.uid : '?'
    const index = typeof args.index === 'number' ? args.index : '?'
    const target = typeof args.path === 'string' ? args.path : '(未提供)'
    return `即将下载邮件附件到工作区：${target}（uid=${uid}，附件 #${index}）`
  }
  // 【inc-60】云盘删除预览：完整路径 + 「不可恢复」必须在确认语境中可见 ——
  //   删除是迄今最危险的写操作，盲确认一个路径不可接受。
  if (name === 'delete_webdav_file') {
    const path = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '(未提供)'
    return `即将删除云盘文件（不可恢复）：${path}`
  }
  // 【inc-61】云盘目录创建预览：完整目录路径必须在确认语境中可见（与删除同模式，破坏性较低）。
  if (name === 'create_webdav_folder') {
    const path = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '(未提供)'
    return `即将创建云盘目录：${path}`
  }
  // 【inc-161】通用兜底预览(第三方 MCP/插件工具与未编写专属预览的内置工具,如 memory_write/web_fetch/browser/screen):
  //   此前只显示工具名 —— 第三方工具只见 qualified name 而参数不可见,web_fetch 连 URL 都不可见
  //   (extractPath 只扫路径类键,不扫 url)。盲确认不可接受(与 inc-59 send_email 同标准)。
  //   有界预览契约由 tests/unit/ToolGate.test.ts describe 8 钉住。
  return `即将使用工具 ${name}${buildGenericArgsPreview(args)}`
}

/**
 * 【inc-161】通用参数有界预览(第三方 MCP/插件工具与未编写专属预览的内置工具共用)。
 * 三层有界,由 tests/unit/ToolGate.test.ts describe 8 钉住:
 *   ① 单行化 —— oneLineUntrustedField(ASCII <<< >>> 三连中和为全角、
 *      [\r\n\t]+ 折叠为单空格),防参数值借换行伪造确认框版式或定界符形态;
 *   ② 每值截断 —— 每值至多 48 字符,超出以省略号标记;
 *   ③ 总量封顶 —— 累计长度触顶即整体截断并加省略号,防超大参数(base64/大文本)
 *      撑爆确认框与 IPC 载荷。
 * 非字符串值先 JSON 序列化再走同一管线(序列化失败回退 String())。
 */
const GENERIC_PREVIEW_VALUE_LIMIT = 48
const GENERIC_PREVIEW_TOTAL_LIMIT = 160

function buildGenericArgsPreview(args: Record<string, unknown>): string {
  const entries = Object.entries(args ?? {})
  if (entries.length === 0) return ''
  const parts: string[] = []
  let used = 0
  let truncated = false
  for (const [key, value] of entries) {
    let text: string
    if (typeof value === 'string') {
      text = value
    } else {
      try {
        const serialized = JSON.stringify(value)
        text = serialized === undefined ? String(value) : serialized
      } catch {
        text = String(value)
      }
    }
    const oneLine = oneLineUntrustedField(text)
    const clipped = oneLine.length > GENERIC_PREVIEW_VALUE_LIMIT
      ? `${oneLine.slice(0, GENERIC_PREVIEW_VALUE_LIMIT)}…`
      : oneLine
    const piece = `${key}=${clipped}`
    if (used + piece.length + 1 > GENERIC_PREVIEW_TOTAL_LIMIT) {
      truncated = true
      break
    }
    parts.push(piece)
    used += piece.length + 1 // 计入 join 分隔符,保守不超量
  }
  return `（参数：${parts.join('、')}${truncated ? '…' : ''}）`
}
