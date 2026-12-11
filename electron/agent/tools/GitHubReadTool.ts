/**
 * New World - read_github_repos / read_github_issues / read_github_issue / read_github_pulls / read_github_pull 工具（inc-50 + inc-55：GitHub 只读能力进入 agent 工具环）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这些工具】
 *
 * GitHub 连接器（只读 v1，inc-48/49）此前只有 D3RemoteCommand 一个消费者，
 * agent 主工具环看不到真实仓库/issue。本工具把「我的仓库有哪些」「这个
 * issue 说的什么」变成模型可调用的能力 —— 对编码智能体平台，这是把
 * 远程协作上下文借进本地办公流的刚需路径。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；令牌、分页、限流、错误语义都在
 *     GitHubConnector/GitHubClient 内部 —— 工具绝不伪造仓库或 issue。
 *   · 拆成三个工具而非 action 枚举：仓库列举（limit 可选）、issue 列表
 *     （owner/repo/state 可选，缺省仓库兜底）、单 issue 详情（number 必填）
 *     参数形状不同，独立 schema 让模型选择更直接。
 *   · PR 读取（inc-55）沿用同一取舍：read_github_pulls（owner/repo/state/limit 可选）、
 *     read_github_pull（number 必填）；已合并 PR 的 state 是 closed，工具层以
 *     「已合并」如实区分，不把 closed 假装成合并。
 *   · 只暴露只读 verb list_repos / list_issues / get_issue / list_pulls / get_pull；写操作
 *     （创建/评论/合并/关闭/重开）在 GitHubWriteTool（confirm 门控），本文件不掺和。
 *   · 授权面 = 设置页 GitHub 令牌配置：未配置时显式失败「GitHub 未接入」，
 *     工具自身不另设开关（与 read_webdav_files / read_email 同款先例）。
 */

import { GitHubConnector } from '../../connector/GitHubConnector'
import { wrapUntrustedConnectorResult } from './untrustedContent'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

/** list_repos 仓库条目（连接器产物视图） */
interface GitHubRepoView {
  fullName: string
  name: string
  owner: string
  description?: string
  url: string
  isPrivate: boolean
  isFork: boolean
  language?: string
  stars: number
  openIssues: number
  updatedAt?: string
}

/** issue 条目（连接器产物视图；isPullRequest 如实标注 issues 端点混含的 PR） */
interface GitHubIssueView {
  number: number
  title: string
  state: string
  author?: string
  createdAt?: string
  updatedAt?: string
  comments: number
  url: string
  labels: string[]
  body?: string
  isPullRequest: boolean
}

/** PR 条目（连接器产物视图；merged/draft 如实 —— 已合并的 PR state 仍是 closed） */
interface GitHubPullRequestView {
  number: number
  title: string
  state: string
  merged: boolean
  draft: boolean
  author?: string
  createdAt?: string
  updatedAt?: string
  comments: number
  url: string
  labels: string[]
  body?: string
  head?: string
  base?: string
  additions?: number
  deletions?: number
  changedFiles?: number
}

/** limit 参数透传：仅接受有限数字，其余交给连接器缺省（30） */
function toLimitArg(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

/** owner/repo/state 字符串参数透传：非字符串/空白 → 不传（缺省仓库由连接器兜底） */
function toTextArg(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  return t === '' ? undefined : t
}

export const GitHubReposToolMetadata = {
  name: 'read_github_repos',
  description:
    '只读 GitHub 仓库列表（用户 PAT 可访问的仓库，按最近更新排序）。' +
    '用户未在设置中配置 GitHub 访问令牌时显式失败「GitHub 未接入」—— ' +
    '此时如实告知用户需先在设置里配置 GitHub 令牌，不要编造仓库。' +
    '只读：本工具仅查询；创建 issue / 评论请用 create_github_issue / comment_github_issue。',
  parametersJson: {
    type: 'object',
    properties: {
      limit: {
        type: 'number',
        description: '返回仓库数量上限（缺省由连接器决定，最多 100）',
      },
    },
    required: [],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class GitHubReposTool implements PiPiTool {
  metadata = GitHubReposToolMetadata
  private github: GitHubConnector

  constructor(github: GitHubConnector = new GitHubConnector()) {
    this.github = github
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const intentArgs: Record<string, unknown> = {}
    const limit = toLimitArg(args.limit)
    if (limit !== undefined) intentArgs.limit = limit
    const result = await this.github.execute({ verb: 'list_repos', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub 仓库列表读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_github_repos', this.format(result.data)) }
  }

  /** 连接器 data（list_repos 产物）→ 模型可读文本；形状不符时如实处理，不猜内容 */
  private format(data: unknown): string {
    const d = data as { hasMore?: boolean; repos?: GitHubRepoView[] }
    const repos = Array.isArray(d?.repos) ? d.repos : []
    if (repos.length === 0) {
      return 'GitHub 仓库列表为空（令牌可访问范围内没有仓库）。'
    }
    const scope = d?.hasMore
      ? '本页 ' + repos.length + ' 个仓库，还有更多未列出'
      : '共 ' + repos.length + ' 个仓库'
    const lines = repos.map((r) => {
      const lang = r.language ? '（' + r.language + '）' : ''
      const flags = (r.isPrivate ? '私有 ' : '公开 ') + (r.isFork ? 'fork' : '')
      const desc = r.description ? ' —— ' + r.description : ''
      return '- ' + r.fullName + lang + ' ★' + r.stars + ' [' + flags.trim() + '] issue ' + r.openIssues + desc
    })
    return 'GitHub 仓库（' + scope + '）：\n' + lines.join('\n')
  }
}

export const GitHubIssuesToolMetadata = {
  name: 'read_github_issues',
  description:
    '只读 GitHub 仓库 issue 列表。owner/repo 缺省时用设置里的缺省仓库；state 支持 open/closed/all（缺省 open）。' +
    'PR 会以 [PR] 如实标注。用户未配置 GitHub 访问令牌时显式失败「GitHub 未接入」—— ' +
    '此时如实告知，不要编造 issue。',
  parametersJson: {
    type: 'object',
    properties: {
      owner: {
        type: 'string',
        description: '仓库拥有者（缺省用设置里的缺省仓库）',
      },
      repo: {
        type: 'string',
        description: '仓库名（缺省用设置里的缺省仓库）',
      },
      state: {
        type: 'string',
        description: 'issue 状态过滤：open/closed/all（缺省 open）',
      },
      limit: {
        type: 'number',
        description: '返回数量上限（缺省由连接器决定，最多 100）',
      },
    },
    required: [],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class GitHubIssuesTool implements PiPiTool {
  metadata = GitHubIssuesToolMetadata
  private github: GitHubConnector

  constructor(github: GitHubConnector = new GitHubConnector()) {
    this.github = github
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const intentArgs: Record<string, unknown> = {}
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    const state = toTextArg(args.state)
    const limit = toLimitArg(args.limit)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    if (state !== undefined) intentArgs.state = state
    if (limit !== undefined) intentArgs.limit = limit
    const result = await this.github.execute({ verb: 'list_issues', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub issue 列表读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_github_issues', this.format(result.data)) }
  }

  /** 连接器 data（list_issues 产物）→ 模型可读文本 */
  private format(data: unknown): string {
    const d = data as { owner?: string; repo?: string; state?: string; hasMore?: boolean; issues?: GitHubIssueView[] }
    const issues = Array.isArray(d?.issues) ? d.issues : []
    const scopeLabel = d?.owner && d?.repo ? d.owner + '/' + d.repo : '(未知仓库)'
    const stateLabel = d?.state ?? 'open'
    if (issues.length === 0) {
      return 'GitHub issue 列表为空：' + scopeLabel + '（state=' + stateLabel + '）没有匹配的 issue。'
    }
    const scope = d?.hasMore
      ? '本页 ' + issues.length + ' 条，还有更多未列出'
      : '共 ' + issues.length + ' 条'
    const lines = issues.map((i) => {
      const kind = i.isPullRequest ? '[PR]' : '[issue]'
      const labels = Array.isArray(i.labels) && i.labels.length > 0 ? ' 标签:' + i.labels.join('/') : ''
      return '- ' + kind + ' #' + i.number + ' ' + i.title + '（' + i.state + '，' + i.comments + ' 评论）' + labels
    })
    return 'GitHub issue（' + scopeLabel + '，state=' + stateLabel + '，' + scope + '）：\n' + lines.join('\n')
  }
}

export const GitHubIssueToolMetadata = {
  name: 'read_github_issue',
  description:
    '只读 GitHub 单个 issue 详情（含正文与标签）。number 为 issue 编号（取自 read_github_issues 结果）；owner/repo 缺省时用设置里的缺省仓库。' +
    '用户未配置 GitHub 访问令牌时显式失败「GitHub 未接入」—— ' +
    '此时如实告知，不要编造 issue 内容。',
  parametersJson: {
    type: 'object',
    properties: {
      owner: {
        type: 'string',
        description: '仓库拥有者（缺省用设置里的缺省仓库）',
      },
      repo: {
        type: 'string',
        description: '仓库名（缺省用设置里的缺省仓库）',
      },
      number: {
        type: 'number',
        description: 'issue 编号（必填，正整数，取自 read_github_issues 结果）',
      },
    },
    required: ['number'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class GitHubIssueTool implements PiPiTool {
  metadata = GitHubIssueToolMetadata
  private github: GitHubConnector

  constructor(github: GitHubConnector = new GitHubConnector()) {
    this.github = github
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const number = args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, result: '', error: 'read_github_issue 需要 number 参数（issue 编号，正整数，取自 read_github_issues 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'get_issue', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub issue 详情读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_github_issue', this.format(result.data)) }
  }

  /** 连接器 data（get_issue 产物）→ 模型可读文本 */
  private format(data: unknown): string {
    const d = data as { owner?: string; repo?: string; issue?: GitHubIssueView }
    const issue = d?.issue
    if (!issue || typeof issue.number !== 'number') {
      return 'GitHub issue 详情读取结果形状不符（缺少 issue 字段），不猜内容。'
    }
    const scopeLabel = d?.owner && d?.repo ? d.owner + '/' + d.repo : '(未知仓库)'
    const kind = issue.isPullRequest ? 'PR' : 'issue'
    const labels = Array.isArray(issue.labels) && issue.labels.length > 0
      ? '\n标签：' + issue.labels.join('、')
      : ''
    const body = typeof issue.body === 'string' && issue.body.trim() !== '' ? issue.body : '(正文为空)'
    return kind + ' #' + issue.number + '「' + issue.title + '」（' + scopeLabel + '，' + issue.state + '，' + issue.comments + ' 评论）' + labels + '：\n' + body
  }
}

export const GitHubPullsToolMetadata = {
  name: 'read_github_pulls',
  description:
    '只读 GitHub 仓库 PR 列表。owner/repo 缺省时用设置里的缺省仓库；state 支持 open/closed/all（缺省 open）。' +
    '已合并的 PR 如实标注「已合并」（其 state 为 closed），草稿 PR 标注「草稿」。' +
    '用户未配置 GitHub 访问令牌时显式失败「GitHub 未接入」—— 此时如实告知，不要编造 PR。' +
    '只读：本工具仅查询 PR；合并用 merge_github_pull，关闭用 close_github_pull（均经用户确认门）。',
  parametersJson: {
    type: 'object',
    properties: {
      owner: {
        type: 'string',
        description: '仓库拥有者（缺省用设置里的缺省仓库）',
      },
      repo: {
        type: 'string',
        description: '仓库名（缺省用设置里的缺省仓库）',
      },
      state: {
        type: 'string',
        description: 'PR 状态过滤：open/closed/all（缺省 open）',
      },
      limit: {
        type: 'number',
        description: '返回数量上限（缺省由连接器决定，最多 100）',
      },
    },
    required: [],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class GitHubPullsTool implements PiPiTool {
  metadata = GitHubPullsToolMetadata
  private github: GitHubConnector

  constructor(github: GitHubConnector = new GitHubConnector()) {
    this.github = github
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const intentArgs: Record<string, unknown> = {}
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    const state = toTextArg(args.state)
    const limit = toLimitArg(args.limit)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    if (state !== undefined) intentArgs.state = state
    if (limit !== undefined) intentArgs.limit = limit
    const result = await this.github.execute({ verb: 'list_pulls', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub PR 列表读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_github_pulls', this.format(result.data)) }
  }

  /** 连接器 data（list_pulls 产物）→ 模型可读文本；已合并/草稿如实标注，不猜内容 */
  private format(data: unknown): string {
    const d = data as { owner?: string; repo?: string; state?: string; hasMore?: boolean; pulls?: GitHubPullRequestView[] }
    const pulls = Array.isArray(d?.pulls) ? d.pulls : []
    const scopeLabel = d?.owner && d?.repo ? d.owner + '/' + d.repo : '(未知仓库)'
    const stateLabel = d?.state ?? 'open'
    if (pulls.length === 0) {
      return 'GitHub PR 列表为空：' + scopeLabel + '（state=' + stateLabel + '）没有匹配的 PR。'
    }
    const scope = d?.hasMore
      ? '本页 ' + pulls.length + ' 条，还有更多未列出'
      : '共 ' + pulls.length + ' 条'
    const lines = pulls.map((p) => {
      const status = p.merged ? '已合并' : p.draft ? '草稿' : p.state
      const author = p.author ? '，' + p.author : ''
      const labels = Array.isArray(p.labels) && p.labels.length > 0 ? ' 标签:' + p.labels.join('/') : ''
      return '- #' + p.number + ' ' + p.title + '（' + status + author + '，' + p.comments + ' 评论）' + labels
    })
    return 'GitHub PR（' + scopeLabel + '，state=' + stateLabel + '，' + scope + '）：\n' + lines.join('\n')
  }
}

export const GitHubPullToolMetadata = {
  name: 'read_github_pull',
  description:
    '只读 GitHub 单个 PR 详情（含正文、标签、分支与增删行数）。number 为 PR 编号（取自 read_github_pulls 结果）；owner/repo 缺省时用设置里的缺省仓库。' +
    '已合并的 PR 如实标注「已合并」（其 state 为 closed）。' +
    '用户未配置 GitHub 访问令牌时显式失败「GitHub 未接入」—— 此时如实告知，不要编造 PR 内容。' +
    '只读：本工具仅查询 PR；合并用 merge_github_pull，关闭用 close_github_pull（均经用户确认门）。',
  parametersJson: {
    type: 'object',
    properties: {
      owner: {
        type: 'string',
        description: '仓库拥有者（缺省用设置里的缺省仓库）',
      },
      repo: {
        type: 'string',
        description: '仓库名（缺省用设置里的缺省仓库）',
      },
      number: {
        type: 'number',
        description: 'PR 编号（必填，正整数，取自 read_github_pulls 结果）',
      },
    },
    required: ['number'],
  },
  requiresPermission: false,
  sideEffect: false,
  domain: 'connector',
}

export class GitHubPullTool implements PiPiTool {
  metadata = GitHubPullToolMetadata
  private github: GitHubConnector

  constructor(github: GitHubConnector = new GitHubConnector()) {
    this.github = github
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const number = args.number
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
      return { ok: false, result: '', error: 'read_github_pull 需要 number 参数（PR 编号，正整数，取自 read_github_pulls 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'get_pull', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub PR 详情读取失败' }
    }
    return { ok: true, result: wrapUntrustedConnectorResult('read_github_pull', this.format(result.data)) }
  }

  /** 连接器 data（get_pull 产物）→ 模型可读文本；分支/增删行/正文如实，不猜内容 */
  private format(data: unknown): string {
    const d = data as { owner?: string; repo?: string; pull?: GitHubPullRequestView }
    const pull = d?.pull
    if (!pull || typeof pull.number !== 'number') {
      return 'GitHub PR 详情读取结果形状不符（缺少 pull 字段），不猜内容。'
    }
    const scopeLabel = d?.owner && d?.repo ? d.owner + '/' + d.repo : '(未知仓库)'
    const status = pull.merged ? '已合并' : pull.draft ? '草稿' : pull.state
    const author = pull.author ? '，' + pull.author : ''
    const branches = pull.head && pull.base ? '，' + pull.head + ' → ' + pull.base : ''
    const stats = typeof pull.additions === 'number' || typeof pull.deletions === 'number'
      ? '，+' + (pull.additions ?? 0) + '/-' + (pull.deletions ?? 0) + (typeof pull.changedFiles === 'number' ? '，' + pull.changedFiles + ' 个文件' : '')
      : ''
    const labels = Array.isArray(pull.labels) && pull.labels.length > 0
      ? '\n标签：' + pull.labels.join('、')
      : ''
    const body = typeof pull.body === 'string' && pull.body.trim() !== '' ? pull.body : '(正文为空)'
    return 'PR #' + pull.number + '「' + pull.title + '」（' + scopeLabel + '，' + status + author + branches + stats + '，' + pull.comments + ' 评论）' + labels + '：\n' + body
  }
}
