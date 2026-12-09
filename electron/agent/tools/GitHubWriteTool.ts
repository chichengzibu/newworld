/**
 * New World - create_github_issue / comment_github_issue / merge_github_pull / close_github_pull / reopen_github_pull / close_github_issue / reopen_github_issue 工具（inc-51 + inc-56 + inc-57：GitHub 写入路径，confirm 门控）
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这些工具】
 *
 * GitHub 连接器的写入路径 v1（issue 创建 + 评论，inc-51）落地后，需要进入
 * agent 工具环的入口 —— 模型替用户建 issue 或对既有 issue 跟进。与只读的
 * read_github_* 不同，写入是真实世界副作用：内容创建后对仓库所有协作者
 * 可见，所以安全模型必须是「用户知情并确认」（与 send_email / write_webdav_file
 * 同款先例）。PR 写入（inc-56）同理：合并/关闭是 PR 处理闭环的另一半——只读 PR
 * 之后能就地处理，而不是把用户推回 GitHub 网页。
 *
 * 【安全模型】requiresPermission: true → ToolGate 'confirm' 档：
 *   · UI 场景：每次创建/评论前弹确认（目标仓库/issue 在确认语境中可见）；
 *   · headless / 定时任务 / IM 入站上下文：无法弹窗，一律拒绝（fail-safe）——
 *     agent 绝不静默写 GitHub；
 *   · 确认可被调用方显式预授权，不存在全局旁路。
 *
 * 【设计取舍】
 *   · 薄适配层：参数校验 + 结果格式化；owner/repo 缺省仓库兜底、labels 形状
 *     校验、422 字段级原因与「GitHub 未接入」显式失败语义都在
 *     GitHubConnector/GitHubClient 内部 —— 工具绝不伪造创建/评论结果。
 *   · 写入 verb：创建/评论（inc-51）+ 合并/关闭/重开 PR（inc-56）+ 关闭/重开 issue
 *     （inc-57）；指派/标签变更/删除等仍未接入，连接器如实声明「暂未接入」，本层不假装。
 *   · 授权面 = 设置页 GitHub 令牌配置：未配置时显式失败「GitHub 未接入」，
 *     工具自身不另设开关。
 */

import { GitHubConnector } from '../../connector/GitHubConnector'
import type { PiPiTool, ToolExecResult, RuntimeToolContext } from './Tool'

/** create_issue 产物视图（issue 摘要子集） */
interface CreatedIssueView {
  number: number
  title: string
  state: string
  url: string
}

/** comment_issue 产物视图 */
interface CreatedCommentView {
  id: number
  author?: string
  url: string
}

/** owner/repo 字符串参数透传：非字符串/空白 → 不传（缺省仓库由连接器兜底） */
function toTextArg(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  return t === '' ? undefined : t
}

export const GitHubCreateIssueToolMetadata = {
  name: 'create_github_issue',
  description:
    '创建 GitHub issue（写入操作）。owner/repo 缺省时用设置里的缺省仓库；title 必填非空；body/labels 可选。' +
    '这是写操作：内容创建后对仓库所有协作者可见，执行前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '用户未配置 GitHub 访问令牌时显式失败「GitHub 未接入」；labels 须已存在于仓库（否则 GitHub 返回校验错误）—— ' +
    '不要伪造创建结果。',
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
      title: {
        type: 'string',
        description: 'issue 标题（必填，非空）',
      },
      body: {
        type: 'string',
        description: 'issue 正文（可选，Markdown）',
      },
      labels: {
        type: 'array',
        items: { type: 'string' },
        description: '标签数组（可选，如 ["bug","p1"]；标签须已存在于仓库）',
      },
    },
    required: ['title'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubCreateIssueTool implements PiPiTool {
  metadata = GitHubCreateIssueToolMetadata
  private github: GitHubConnector

  constructor(github: GitHubConnector = new GitHubConnector()) {
    this.github = github
  }

  async execute(
    args: Record<string, unknown>,
    _ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const title = typeof args.title === 'string' ? args.title.trim() : ''
    if (!title) {
      return { ok: false, result: '', error: 'create_github_issue 需要 title 参数（issue 标题，非空字符串）' }
    }
    const intentArgs: Record<string, unknown> = { title }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    if (typeof args.body === 'string' && args.body.trim() !== '') intentArgs.body = args.body
    if (args.labels !== undefined) intentArgs.labels = args.labels
    const result = await this.github.execute({ verb: 'create_issue', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub issue 创建失败' }
    }
    const data = result.data as { owner?: string; repo?: string; issue?: CreatedIssueView } | undefined
    const issue = data?.issue
    const scope = data?.owner && data?.repo ? data.owner + '/' + data.repo : '(未知仓库)'
    const number = issue && typeof issue.number === 'number' ? '#' + issue.number : ''
    const titlePart = issue && issue.title ? '「' + issue.title + '」' : ''
    const urlPart = issue && issue.url ? '：' + issue.url : ''
    return { ok: true, result: '已在 GitHub 创建 issue：' + scope + number + titlePart + urlPart }
  }
}

export const GitHubCommentIssueToolMetadata = {
  name: 'comment_github_issue',
  description:
    '评论 GitHub issue（写入操作）。owner/repo 缺省时用设置里的缺省仓库；number 为 issue/PR 编号（issue 取自 read_github_issues，PR 取自 read_github_pulls —— PR 会话评论与 issue 评论同一端点）；body 必填非空。' +
    '这是写操作：评论发布后对仓库所有协作者可见，执行前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '用户未配置 GitHub 访问令牌时显式失败「GitHub 未接入」—— 不要伪造评论结果。',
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
      body: {
        type: 'string',
        description: '评论正文（必填，非空，Markdown）',
      },
    },
    required: ['number', 'body'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubCommentIssueTool implements PiPiTool {
  metadata = GitHubCommentIssueToolMetadata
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
      return { ok: false, result: '', error: 'comment_github_issue 需要 number 参数（issue 编号，正整数，取自 read_github_issues 结果）' }
    }
    const body = typeof args.body === 'string' ? args.body.trim() : ''
    if (!body) {
      return { ok: false, result: '', error: 'comment_github_issue 需要 body 参数（评论正文，非空字符串）' }
    }
    const intentArgs: Record<string, unknown> = { number, body }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'comment_issue', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub issue 评论失败' }
    }
    const data = result.data as { owner?: string; repo?: string; number?: number; comment?: CreatedCommentView } | undefined
    const comment = data?.comment
    const scope = data?.owner && data?.repo ? data.owner + '/' + data.repo : '(未知仓库)'
    const numberPart = typeof data?.number === 'number' ? '#' + data.number : ''
    const author = comment && comment.author ? '（评论者 ' + comment.author + '）' : ''
    const url = comment && comment.url ? '：' + comment.url : ''
    return { ok: true, result: '已在 GitHub issue ' + scope + numberPart + author + ' 发表评论' + url }
  }
}

/** merge_pull 产物视图（合并结果子集） */
interface MergeResultView {
  sha: string
  merged: boolean
  message?: string
}

/** close/reopen 产物视图（PR/issue 状态变更共用的 issue 摘要子集） */
interface PullStateView {
  number: number
  title: string
  state: string
  url: string
}

/** PR/issue 状态变更结果格式化（close/reopen 共用，inc-57 泛化；形状不符时不猜结果） */
function formatStateChange(data: unknown, label: string, kind: 'PR' | 'issue'): string {
  const d = data as { owner?: string; repo?: string; issue?: PullStateView } | undefined
  const issue = d?.issue
  if (!issue || typeof issue !== 'object') {
    return 'GitHub ' + kind + ' 状态变更响应形状不符（缺少 issue 字段），不猜结果。'
  }
  const scope = d?.owner && d?.repo ? d.owner + '/' + d.repo : '(未知仓库)'
  const titlePart = issue.title ? '「' + issue.title + '」' : ''
  const urlPart = issue.url ? '：' + issue.url : ''
  return label + ' GitHub ' + kind + '：' + scope + ' #' + issue.number + titlePart + '（state=' + issue.state + '）' + urlPart
}

export const GitHubMergePullToolMetadata = {
  name: 'merge_github_pull',
  description:
    '合并 GitHub PR（写入操作，不可轻易撤回）。owner/repo 缺省时用设置里的缺省仓库；number 为 PR 编号（取自 read_github_pulls 结果）；' +
    'merge_method 可选 merge/squash/rebase（缺省由仓库设置决定）；commit_title 可选。' +
    '这是写操作：合并前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    'PR 有合并冲突、检查未过或分支保护拒绝时 GitHub 会失败（HTTP 405 带原因）—— 如实把原因告知用户，不要重试绕过，也不要伪造合并结果。',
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
      merge_method: {
        type: 'string',
        description: '合并方式（可选：merge/squash/rebase；缺省由仓库设置决定）',
      },
      commit_title: {
        type: 'string',
        description: '合并提交标题（可选，非空才生效）',
      },
    },
    required: ['number'],
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubMergePullTool implements PiPiTool {
  metadata = GitHubMergePullToolMetadata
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
      return { ok: false, result: '', error: 'merge_github_pull 需要 number 参数（PR 编号，正整数，取自 read_github_pulls 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const mergeMethod = toTextArg(args.merge_method)
    if (mergeMethod !== undefined) intentArgs.merge_method = mergeMethod
    const commitTitle = toTextArg(args.commit_title)
    if (commitTitle !== undefined) intentArgs.commit_title = commitTitle
    const result = await this.github.execute({ verb: 'merge_pull', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub PR 合并失败' }
    }
    const data = result.data as { owner?: string; repo?: string; number?: number; result?: MergeResultView } | undefined
    const merged = data?.result
    if (!merged || !merged.sha) {
      return { ok: false, result: '', error: 'GitHub 合并响应形状不符（缺少 sha），不猜结果。' }
    }
    const scope = data?.owner && data?.repo ? data.owner + '/' + data.repo : '(未知仓库)'
    const numberPart = typeof data?.number === 'number' ? '#' + data.number : ''
    const methodPart = mergeMethod !== undefined ? '，合并方式 ' + mergeMethod : ''
    const confirmPart = merged.merged === true ? '' : '（注意：GitHub 未确认 merged=true）'
    const messagePart = merged.message ? '：' + merged.message : ''
    return { ok: true, result: '已合并 GitHub PR：' + scope + numberPart + methodPart + '，合并提交 ' + merged.sha.slice(0, 7) + confirmPart + messagePart }
  }
}

export const GitHubClosePullToolMetadata = {
  name: 'close_github_pull',
  description:
    '关闭 GitHub PR（写入操作；只关闭、不合并 —— 不产生任何合并提交）。owner/repo 缺省时用设置里的缺省仓库；number 为 PR 编号（取自 read_github_pulls 结果）。' +
    '这是写操作：关闭前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '误关可用 reopen_github_pull 重开；不要伪造关闭结果。',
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
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubClosePullTool implements PiPiTool {
  metadata = GitHubClosePullToolMetadata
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
      return { ok: false, result: '', error: 'close_github_pull 需要 number 参数（PR 编号，正整数，取自 read_github_pulls 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'close_pull', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub PR 关闭失败' }
    }
    return { ok: true, result: formatStateChange(result.data, '已关闭', 'PR') }
  }
}

export const GitHubReopenPullToolMetadata = {
  name: 'reopen_github_pull',
  description:
    '重开 GitHub PR（写入操作；close_github_pull 的逆操作，state 回到 open）。owner/repo 缺省时用设置里的缺省仓库；number 为 PR 编号（取自 read_github_pulls 结果）。' +
    '这是写操作：重开前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '不要伪造重开结果。',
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
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubReopenPullTool implements PiPiTool {
  metadata = GitHubReopenPullToolMetadata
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
      return { ok: false, result: '', error: 'reopen_github_pull 需要 number 参数（PR 编号，正整数，取自 read_github_pulls 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'reopen_pull', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub PR 重开失败' }
    }
    return { ok: true, result: formatStateChange(result.data, '已重开', 'PR') }
  }
}

export const GitHubCloseIssueToolMetadata = {
  name: 'close_github_issue',
  description:
    '关闭 GitHub issue（写入操作；只关闭、不删除 —— issue 内容与评论完整保留）。owner/repo 缺省时用设置里的缺省仓库；number 为 issue 编号（取自 read_github_issues 结果）。' +
    '这是写操作：关闭前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '误关可用 reopen_github_issue 重开；不要伪造关闭结果。',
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
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubCloseIssueTool implements PiPiTool {
  metadata = GitHubCloseIssueToolMetadata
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
      return { ok: false, result: '', error: 'close_github_issue 需要 number 参数（issue 编号，正整数，取自 read_github_issues 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'close_issue', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub issue 关闭失败' }
    }
    return { ok: true, result: formatStateChange(result.data, '已关闭', 'issue') }
  }
}

export const GitHubReopenIssueToolMetadata = {
  name: 'reopen_github_issue',
  description:
    '重开 GitHub issue（写入操作；close_github_issue 的逆操作，state 回到 open）。owner/repo 缺省时用设置里的缺省仓库；number 为 issue 编号（取自 read_github_issues 结果）。' +
    '这是写操作：重开前会经过用户确认门（UI 场景弹确认框；无人值守场景一律拒绝）。' +
    '不要伪造重开结果。',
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
  requiresPermission: true,
  sideEffect: true,
  domain: 'connector',
}

export class GitHubReopenIssueTool implements PiPiTool {
  metadata = GitHubReopenIssueToolMetadata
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
      return { ok: false, result: '', error: 'reopen_github_issue 需要 number 参数（issue 编号，正整数，取自 read_github_issues 结果）' }
    }
    const intentArgs: Record<string, unknown> = { number }
    const owner = toTextArg(args.owner)
    const repo = toTextArg(args.repo)
    if (owner !== undefined) intentArgs.owner = owner
    if (repo !== undefined) intentArgs.repo = repo
    const result = await this.github.execute({ verb: 'reopen_issue', args: intentArgs }, {})
    if (!result.ok) {
      return { ok: false, result: '', error: result.error ?? 'GitHub issue 重开失败' }
    }
    return { ok: true, result: formatStateChange(result.data, '已重开', 'issue') }
  }
}



