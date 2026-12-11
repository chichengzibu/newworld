/**
 * New World - Connector / GitHubConnector（inc-48）
 *
 * GitHub 连接器。inc-48 起接入第一层真实能力：只读仓库列举与 issue 读取
 * （协议层见 github/GitHubClient，零第三方依赖）。P0-9 的「GitHub」缺口
 * 由此进入真实能力序列（日历/邮件/云盘之后），把编码智能体平台的仓库/issue
 * 感知借为本地办公上下文源。
 *
 * 【v1 能力边界（如实，不假装全支持）】
 *   · list_repos —— 令牌可访问的仓库列表（按 updated 排序；仅第一页，
 *     hasMore 如实声明是否还有更多）
 *   · list_issues —— 仓库 issue 列表（state 过滤；PR 混入以 isPullRequest 如实标注）
 *   · get_issue   —— 单个 issue 详情（含正文与标签）
 *   · list_pulls  —— 仓库 PR 列表（state 过滤；已合并/草稿如实标注，inc-55）
 *   · get_pull    —— 单个 PR 详情（含正文、标签、分支与增删行数，inc-55）
 *   · merge_pull  —— 合并 PR（PUT .../pulls/{number}/merge，inc-56；冲突/检查未过/
 *     分支保护拒绝时如实透出 GitHub 原因；确认门控在上层 ToolGate）
 *   · close_pull / reopen_pull —— 关闭/重开 PR（issue 状态端点 PATCH .../issues/{number}，
 *     只改状态不产生合并提交；关闭 ≠ 合并，inc-56）
 *   · close_issue / reopen_issue —— 关闭/重开 issue（同一状态端点，inc-57；只改状态不删除内容）
 *   · create_issue / comment_issue —— 写入路径 v1（inc-51）：issue 创建与评论；
 *     确认门控在上层 agent 工具环/ToolGate（confirm 档），本层做参数校验与
 *     错误包装；指派/标签变更/删除等其余写操作仍如实返回「暂未接入」
 *   · 未配置令牌时所有 verb 维持「GitHub 未接入」语义
 *
 * 【配置】GitHubConfigStore（加密 store，含访问令牌；后续增量接 IPC/设置页）：
 *   { enabled?, token?, label?, defaultOwner?, defaultRepo? }
 *   defaultOwner/defaultRepo 存在时，list_issues/get_issue 可省略对应参数。
 *
 * 【纪律】请求失败一律 ok:false 带真实原因；令牌只进 GitHubClient 的
 * Authorization 头，不进日志与错误消息（与邮件/日历/云盘同纪律）。
 */

import { LogManager } from '../core/LogManager'
import {
  GitHubConfigStore,
  isGitHubConfigured,
  type GitHubConfig,
} from './GitHubConfigStore'
import {
  GitHubClient,
  GITHUB_ISSUE_STATES,
  GITHUB_MERGE_METHODS,
  GITHUB_PR_STATES,
  type GitHubCreateIssueInput,
  type GitHubIssueCommentSummary,
  type GitHubIssuePage,
  type GitHubIssueState,
  type GitHubIssueStateTarget,
  type GitHubIssueSummary,
  type GitHubMergeMethod,
  type GitHubMergePullInput,
  type GitHubMergeResult,
  type GitHubPullRequestPage,
  type GitHubPullRequestSummary,
  type GitHubPrState,
  type GitHubRepoPage,
} from './github/GitHubClient'
import type {
  Connector,
  ConnectorIntent,
  ConnectorContext,
  ConnectorResult,
} from '../contracts/types'

/** 统一的"未接入"结果 —— 显式失败，绝不伪造数据（与邮件/日历/云盘同语义） */
function unavailable(verb: string): ConnectorResult {
  return {
    ok: false,
    error: 'GitHub 未接入：无法执行 ' + verb + '。配置 GitHub 访问令牌（PAT）后即可读取仓库与 issue。',
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 最小客户端接口（GitHubClient 结构满足；测试注入假实现） */
export interface GitHubClientLike {
  listRepos(limit?: number): Promise<GitHubRepoPage>
  listIssues(owner: string, repo: string, state: GitHubIssueState, limit?: number): Promise<GitHubIssuePage>
  getIssue(owner: string, repo: string, number: number): Promise<GitHubIssueSummary>
  listPullRequests(owner: string, repo: string, state: GitHubPrState, limit?: number): Promise<GitHubPullRequestPage>
  getPullRequest(owner: string, repo: string, number: number): Promise<GitHubPullRequestSummary>
  setIssueState(owner: string, repo: string, number: number, state: GitHubIssueStateTarget): Promise<GitHubIssueSummary>
  mergePullRequest(owner: string, repo: string, number: number, input: GitHubMergePullInput): Promise<GitHubMergeResult>
  createIssue(owner: string, repo: string, input: GitHubCreateIssueInput): Promise<GitHubIssueSummary>
  createIssueComment(owner: string, repo: string, number: number, body: string): Promise<GitHubIssueCommentSummary>
}

export type GitHubClientFactory = (cfg: GitHubConfig) => GitHubClientLike

function defaultClientFactory(cfg: GitHubConfig): GitHubClientLike {
  return new GitHubClient({ token: cfg.token as string })
}

/** 字符串参数归一：非字符串/空白 → '' */
function toText(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

/** 参数取值序：args 优先，缺省仓库配置兜底；都无 → '' */
function firstText(...values: unknown[]): string {
  for (const v of values) {
    const t = toText(v)
    if (t) return t
  }
  return ''
}

/** limit 参数归一：仅接受有限数字，其余交给协议层缺省（30） */
function toLimit(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

export class GitHubConnector implements Connector {
  public readonly id: string = 'github'
  private log = LogManager.getInstance()
  private clientFactory: GitHubClientFactory

  constructor(clientFactory: GitHubClientFactory = defaultClientFactory) {
    this.clientFactory = clientFactory
  }

  async execute(
    intent: ConnectorIntent,
    _ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    switch (intent.verb) {
      case 'list_repos':
        return this.listRepos(intent)
      case 'list_issues':
        return this.listIssues(intent)
      case 'get_issue':
        return this.getIssue(intent)
      case 'list_pulls':
        return this.listPulls(intent)
      case 'get_pull':
        return this.getPull(intent)
      case 'merge_pull':
        return this.mergePull(intent)
      case 'close_pull':
        return this.closePull(intent)
      case 'reopen_pull':
        return this.reopenPull(intent)
      case 'close_issue':
        return this.closeIssue(intent)
      case 'reopen_issue':
        return this.reopenIssue(intent)
      case 'create_issue':
        return this.createIssue(intent)
      case 'comment_issue':
        return this.commentIssue(intent)
      default:
        return { ok: false, error: 'unknown verb: ' + intent.verb }
    }
  }

  /** 读取配置；未启用/未配置令牌返回 null（维持「GitHub 未接入」语义） */
  private loadConfig(): GitHubConfig | null {
    const cfg = GitHubConfigStore.getInstance().get()
    if (cfg.enabled === false) return null
    if (!isGitHubConfigured(cfg)) return null
    return cfg
  }

  private async listRepos(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    try {
      const client = this.clientFactory(cfg)
      const page = await client.listRepos(toLimit(intent.args.limit))
      return { ok: true, data: { count: page.repos.length, hasMore: page.hasMore, repos: page.repos } }
    } catch (error) {
      this.log.warn('GitHubConnector: 仓库列表读取失败', errorMessage(error))
      return { ok: false, error: '读取 GitHub 仓库列表失败：' + errorMessage(error) }
    }
  }

  private async listIssues(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'list_issues 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const rawState = intent.args.state
    let state: GitHubIssueState = 'open'
    if (rawState !== undefined) {
      if (typeof rawState !== 'string' || !(GITHUB_ISSUE_STATES as readonly string[]).includes(rawState)) {
        return { ok: false, error: 'list_issues state 必须是 open/closed/all' }
      }
      state = rawState as GitHubIssueState
    }
    try {
      const client = this.clientFactory(cfg)
      const page = await client.listIssues(owner, repo, state, toLimit(intent.args.limit))
      return {
        ok: true,
        data: { owner, repo, state, count: page.issues.length, hasMore: page.hasMore, issues: page.issues },
      }
    } catch (error) {
      this.log.warn('GitHubConnector: issue 列表读取失败', errorMessage(error))
      return { ok: false, error: '读取 GitHub issue 列表失败：' + errorMessage(error) }
    }
  }

  private async getIssue(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'get_issue 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const number = intent.args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, error: 'get_issue 缺少 number 参数（issue 编号，正整数）' }
    }
    try {
      const client = this.clientFactory(cfg)
      const issue = await client.getIssue(owner, repo, number)
      return { ok: true, data: { owner, repo, issue } }
    } catch (error) {
      this.log.warn('GitHubConnector: issue 详情读取失败', errorMessage(error))
      return { ok: false, error: '读取 GitHub issue 失败：' + errorMessage(error) }
    }
  }

  /**
   * 列举仓库 PR（inc-55 PR 读取 v1）。state 缺省 open；owner/repo 缺省仓库兜底；
   * 已合并/草稿以 merged/draft 如实透出（state 仍是 open/closed）。
   */
  private async listPulls(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'list_pulls 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const rawState = intent.args.state
    let state: GitHubPrState = 'open'
    if (rawState !== undefined) {
      if (typeof rawState !== 'string' || !(GITHUB_PR_STATES as readonly string[]).includes(rawState)) {
        return { ok: false, error: 'list_pulls state 必须是 open/closed/all' }
      }
      state = rawState as GitHubPrState
    }
    try {
      const client = this.clientFactory(cfg)
      const page = await client.listPullRequests(owner, repo, state, toLimit(intent.args.limit))
      return {
        ok: true,
        data: { owner, repo, state, count: page.pulls.length, hasMore: page.hasMore, pulls: page.pulls },
      }
    } catch (error) {
      this.log.warn('GitHubConnector: PR 列表读取失败', errorMessage(error))
      return { ok: false, error: '读取 GitHub PR 列表失败：' + errorMessage(error) }
    }
  }

  /** 单个 PR 详情（inc-55）。number 正整数；merged/draft/分支/增删行如实透出。 */
  private async getPull(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'get_pull 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const number = intent.args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, error: 'get_pull 缺少 number 参数（PR 编号，正整数）' }
    }
    try {
      const client = this.clientFactory(cfg)
      const pull = await client.getPullRequest(owner, repo, number)
      return { ok: true, data: { owner, repo, pull } }
    } catch (error) {
      this.log.warn('GitHubConnector: PR 详情读取失败', errorMessage(error))
      return { ok: false, error: '读取 GitHub PR 失败：' + errorMessage(error) }
    }
  }

  /**
   * 合并 PR（写入路径 v1，inc-56）。number 正整数；merge_method 白名单 merge/squash/rebase
   * （缺省不发，由 GitHub 仓库设置决定）；commit_title 非空才透传。确认门控在上层
   * ToolGate（confirm 档），本层做参数校验与错误包装，绝不伪造合并结果。
   */
  private async mergePull(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'merge_pull 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const number = intent.args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, error: 'merge_pull 缺少 number 参数（PR 编号，正整数）' }
    }
    const input: GitHubMergePullInput = {}
    if (intent.args.merge_method !== undefined) {
      const m = toText(intent.args.merge_method)
      if (!m || !(GITHUB_MERGE_METHODS as readonly string[]).includes(m)) {
        return { ok: false, error: 'merge_pull merge_method 必须是 merge/squash/rebase' }
      }
      input.mergeMethod = m as GitHubMergeMethod
    }
    if (intent.args.commit_title !== undefined) {
      if (typeof intent.args.commit_title !== 'string') {
        return { ok: false, error: 'merge_pull commit_title 参数必须是字符串（合并提交标题）' }
      }
      if (intent.args.commit_title.trim() !== '') input.commitTitle = intent.args.commit_title
    }
    try {
      const client = this.clientFactory(cfg)
      const result = await client.mergePullRequest(owner, repo, number, input)
      return { ok: true, data: { owner, repo, number, result } }
    } catch (error) {
      this.log.warn('GitHubConnector: PR 合并失败', errorMessage(error))
      return { ok: false, error: '合并 GitHub PR 失败：' + errorMessage(error) }
    }
  }

  /** 关闭 PR（写入路径 v1，inc-56）。close ≠ merge —— 只改状态，不产生合并提交。 */
  private async closePull(intent: ConnectorIntent): Promise<ConnectorResult> {
    return this.setStateChange(intent, 'closed', 'close_pull', 'PR')
  }

  /** 重开 PR（close_pull 的逆操作，inc-56）。state 回到 open。 */
  private async reopenPull(intent: ConnectorIntent): Promise<ConnectorResult> {
    return this.setStateChange(intent, 'open', 'reopen_pull', 'PR')
  }

  /** 关闭 issue（写入路径 v1，inc-57）。只改状态、不删除内容；误关可用 reopen_issue 重开。 */
  private async closeIssue(intent: ConnectorIntent): Promise<ConnectorResult> {
    return this.setStateChange(intent, 'closed', 'close_issue', 'issue')
  }

  /** 重开 issue（close_issue 的逆操作，inc-57）。state 回到 open。 */
  private async reopenIssue(intent: ConnectorIntent): Promise<ConnectorResult> {
    return this.setStateChange(intent, 'open', 'reopen_issue', 'issue')
  }

  /** PR/issue 状态变更共用路径（inc-56/inc-57）：issue 状态端点只改状态，绝不伪造合并/删除。 */
  private async setStateChange(intent: ConnectorIntent, state: GitHubIssueStateTarget, verb: string, kind: 'PR' | 'issue'): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: verb + ' 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const number = intent.args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, error: verb + ' 缺少 number 参数（' + kind + ' 编号，正整数）' }
    }
    try {
      const client = this.clientFactory(cfg)
      const issue = await client.setIssueState(owner, repo, number, state)
      return { ok: true, data: { owner, repo, number, issue } }
    } catch (error) {
      const label = state === 'closed' ? '关闭' : '重开'
      this.log.warn('GitHubConnector: ' + kind + ' ' + label + '失败', errorMessage(error))
      return { ok: false, error: label + ' GitHub ' + kind + ' 失败：' + errorMessage(error) }
    }
  }

  /**
   * 创建 issue（写入路径 v1，inc-51）。title 必填非空；body 可选（非空才透传）；
   * labels 必须是非空字符串数组（缺省不传）。确认门控在上层 ToolGate（confirm 档），
   * 本层做参数校验与错误包装，绝不伪造创建结果。
   */
  private async createIssue(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'create_issue 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const title = toText(intent.args.title)
    if (!title) {
      return { ok: false, error: 'create_issue 缺少 title 参数（issue 标题，非空字符串）' }
    }
    const input: GitHubCreateIssueInput = { title }
    if (intent.args.body !== undefined) {
      if (typeof intent.args.body !== 'string') {
        return { ok: false, error: 'create_issue body 参数必须是字符串（issue 正文）' }
      }
      if (intent.args.body.trim() !== '') input.body = intent.args.body
    }
    if (intent.args.labels !== undefined) {
      const labels = intent.args.labels
      if (!Array.isArray(labels) || labels.some((l) => typeof l !== 'string' || !l.trim())) {
        return { ok: false, error: 'create_issue labels 参数必须是非空字符串数组（如 ["bug","p1"]）' }
      }
      if (labels.length > 0) input.labels = labels.map((l) => (l as string).trim())
    }
    try {
      const client = this.clientFactory(cfg)
      const issue = await client.createIssue(owner, repo, input)
      return { ok: true, data: { owner, repo, issue } }
    } catch (error) {
      this.log.warn('GitHubConnector: issue 创建失败', errorMessage(error))
      return { ok: false, error: '创建 GitHub issue 失败：' + errorMessage(error) }
    }
  }

  /** 创建 issue 评论（写入路径 v1，inc-51）。number 正整数；body 必填非空。 */
  private async commentIssue(intent: ConnectorIntent): Promise<ConnectorResult> {
    const cfg = this.loadConfig()
    if (!cfg) return unavailable(intent.verb)
    const owner = firstText(intent.args.owner, cfg.defaultOwner)
    const repo = firstText(intent.args.repo, cfg.defaultRepo)
    if (!owner || !repo) {
      return {
        ok: false,
        error: 'comment_issue 缺少 owner/repo 参数（仓库路径，如 octocat/hello-world；配置缺省仓库后可省略）',
      }
    }
    const number = intent.args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, error: 'comment_issue 缺少 number 参数（issue 编号，正整数）' }
    }
    const body = typeof intent.args.body === 'string' ? intent.args.body.trim() : ''
    if (!body) {
      return { ok: false, error: 'comment_issue 缺少 body 参数（评论正文，非空字符串）' }
    }
    try {
      const client = this.clientFactory(cfg)
      const comment = await client.createIssueComment(owner, repo, number, body)
      return { ok: true, data: { owner, repo, number, comment } }
    } catch (error) {
      this.log.warn('GitHubConnector: issue 评论失败', errorMessage(error))
      return { ok: false, error: '评论 GitHub issue 失败：' + errorMessage(error) }
    }
  }
}
