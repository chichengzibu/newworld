/**
 * New World - Connector / github / GitHubClient（inc-48）
 *
 * GitHub REST API 客户端（只读五 verb + 写入五 verb 子集），零第三方依赖，fetch 纪律延续 WebDavClient/IcsFeed
 * （AbortSignal.timeout + 有界读体 + 超限即断）。P0-9 的「GitHub」缺口由此进入真实能力
 * 序列（日历/邮件/云盘之后），把编码智能体平台的仓库/issue 感知借为本地办公上下文源。
 *
 * 【v1 能力边界（如实，不假装全支持）】
 *   · listRepos  —— 令牌可访问的仓库（GET /user/repos，按 updated 排序）；
 *   · listIssues —— 仓库 issue 列表（GET /repos/{owner}/{repo}/issues；该端点混含 PR，
 *     以 isPullRequest 如实标注，不假装没有）；
 *   · getIssue   —— 单个 issue 详情（GET /repos/{owner}/{repo}/issues/{number}）；
 *   · listPullRequests —— 仓库 PR 列表（GET /repos/{owner}/{repo}/pulls，inc-55 PR 读取 v1）；
 *   · getPullRequest —— 单个 PR 详情（GET /repos/{owner}/{repo}/pulls/{number}；
 *     state/merged/draft 三态如实——已合并的 PR state 仍是 closed，以 merged 区分）；
 *   · createIssue —— 创建 issue（POST /repos/{owner}/{repo}/issues，inc-51 写入路径 v1；
 *     确认门控在上层 agent 工具环/ToolGate，本层只做协议与校验）；
 *   · createIssueComment —— 创建 issue 评论（POST .../issues/{number}/comments）；
 *   · setIssueState —— 修改 issue/PR 状态（PATCH .../issues/{number}，inc-56；issue 端点
 *     同时覆盖 PR：state=closed 关闭、state=open 重开，关闭 ≠ 合并）；
 *   · mergePullRequest —— 合并 PR（PUT .../pulls/{number}/merge，inc-56；merge_method
 *     白名单 merge/squash/rebase，缺省由仓库设置决定；405 拒绝时读体透出原因）；
 *   · 指派/标签变更/删除等其余写操作仍不在本层，连接器层将如实返回「暂未接入」；
 *   · 分页仅第一页（per_page 上限 100 为 API 硬限制），hasMore 依 Link 头 rel="next"
 *     如实声明，不假装没有更多；
 *   · Bearer 令牌只进 Authorization 头，绝不进 URL、日志与错误消息；
 *   · 401 回固定文案（不回显服务器文本）；403 区分「速率限制耗尽」与「拒绝访问」；
 *   · 超时（默认 15s）与响应体积上限（默认 4MB）防失控服务器。
 *
 * 【可测试性】fetchImpl 可注入（缺省全局 fetch）；URL 构造、编码、状态码分支、
 * 有界读体、字段映射全部可确定性单测。
 */

/** 单请求超时（连接+响应整体） */
export const GITHUB_TIMEOUT_MS = 15_000
/** JSON 响应体积上限（4MB 已属超大列表，防失控服务器） */
export const GITHUB_RESPONSE_MAX_BYTES = 4 * 1024 * 1024
/** per_page 硬上限（GitHub API 限制；超限钳制到该值而非报错——API 语义即如此） */
export const GITHUB_PER_PAGE_MAX = 100
/** 缺省每页条数 */
export const GITHUB_DEFAULT_PAGE_SIZE = 30

/** GitHub REST API 根地址 */
const GITHUB_API_BASE = 'https://api.github.com'

/** 注入点：与全局 fetch 同签名（测试用假实现回放状态码/流/超时） */
export type GitHubFetch = (url: string, init: RequestInit) => Promise<Response>

export interface GitHubClientOptions {
  /** GitHub 访问令牌（fine-grained 或 classic PAT；配置层加密存储，仅本层见明文） */
  token: string
  timeoutMs?: number
  maxResponseBytes?: number
  fetchImpl?: GitHubFetch
}

/** issue 过滤状态（API 只接受这三个值） */
export const GITHUB_ISSUE_STATES = ['open', 'closed', 'all'] as const
export type GitHubIssueState = (typeof GITHUB_ISSUE_STATES)[number]

/** PR 过滤状态（GET /pulls 的 state 参数只接受这三个值） */
export const GITHUB_PR_STATES = ['open', 'closed', 'all'] as const
export type GitHubPrState = (typeof GITHUB_PR_STATES)[number]

/** 仓库摘要（收窄视图——只取办公场景真正用到的字段，不把整个 API 对象抛给上层） */
export interface GitHubRepoSummary {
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

/** issue 摘要（收窄视图；isPullRequest 如实标注 issues 端点混含的 PR） */
export interface GitHubIssueSummary {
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
  /** issues 端点混含 PR（带 pull_request 键的对象）——如实标注，不假装没有 */
  isPullRequest: boolean
}

/** 列表结果：条目 + hasMore（Link 头 rel="next" 如实声明，首页语义显式化） */
export interface GitHubRepoPage {
  repos: GitHubRepoSummary[]
  hasMore: boolean
}
export interface GitHubIssuePage {
  issues: GitHubIssueSummary[]
  hasMore: boolean
}

/** PR 摘要（收窄视图；state/merged/draft 三态如实 —— 已合并的 PR state 仍是 closed） */
export interface GitHubPullRequestSummary {
  number: number
  title: string
  /** open/closed（已合并的 PR 也是 closed，见 merged） */
  state: string
  /** 已合并为 true（state 仍是 closed，展示层需以此区分「已合并」与「已关闭」） */
  merged: boolean
  /** 草稿 PR 为 true */
  draft: boolean
  author?: string
  createdAt?: string
  updatedAt?: string
  comments: number
  url: string
  labels: string[]
  body?: string
  /** 头分支名（如 feature/x） */
  head?: string
  /** 基分支名（如 main） */
  base?: string
  additions?: number
  deletions?: number
  changedFiles?: number
}
export interface GitHubPullRequestPage {
  pulls: GitHubPullRequestSummary[]
  hasMore: boolean
}

/** create_issue 入参（收窄：title 必填非空；body/labels 可选） */
export interface GitHubCreateIssueInput {
  title: string
  body?: string
  labels?: string[]
}

/** 评论摘要（收窄视图；只取评论端点确定字段，不把整个 API 对象抛给上层） */
export interface GitHubIssueCommentSummary {
  id: number
  author?: string
  createdAt?: string
  body: string
  url: string
}

/** issue/PR 状态目标值（PATCH /issues/{number} 的 state；open 即重开） */
export const GITHUB_ISSUE_STATE_TARGETS = ['open', 'closed'] as const
export type GitHubIssueStateTarget = (typeof GITHUB_ISSUE_STATE_TARGETS)[number]

/** PR 合并方式（PUT /pulls/{number}/merge 的 merge_method 白名单） */
export const GITHUB_MERGE_METHODS = ['merge', 'squash', 'rebase'] as const
export type GitHubMergeMethod = (typeof GITHUB_MERGE_METHODS)[number]

/** 合并入参（收窄：merge_method 缺省不发该字段，由 GitHub 仓库设置决定；commit_title 非空才透传） */
export interface GitHubMergePullInput {
  mergeMethod?: GitHubMergeMethod
  commitTitle?: string
}

/** 合并结果（PUT /pulls/{number}/merge 产物；sha 是合并提交，message 是 GitHub 确认文案） */
export interface GitHubMergeResult {
  sha: string
  merged: boolean
  message?: string
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
}

/** owner/repo 段校验：非空、不含 /（GitHub 名称不可能含斜杠，含斜杠说明参数拼错） */
function validateName(raw: unknown, label: string): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) {
    throw new Error('GitHub ' + label + ' 不能为空')
  }
  if (value.includes('/')) {
    throw new Error('GitHub ' + label + ' 不能包含 /（仓库路径应为 owner 与 repo 两段）')
  }
  return value
}

/** per_page 钳制：非数 → 缺省 30；越界 → [1, 100]（API 硬限制，钳制而非报错） */
function clampPerPage(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return GITHUB_DEFAULT_PAGE_SIZE
  return Math.min(GITHUB_PER_PAGE_MAX, Math.max(1, Math.floor(limit)))
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** 仓库条目收窄；必填字段缺失 → 显式失败（API 形状异常比半套数据更好归因） */
function toRepoSummary(raw: unknown): GitHubRepoSummary {
  if (!raw || typeof raw !== 'object') {
    throw new Error('GitHub 仓库条目形状异常（期望对象）')
  }
  const r = raw as Record<string, unknown>
  const fullName = asString(r.full_name)
  const name = asString(r.name)
  const ownerRaw = r.owner
  const owner = ownerRaw && typeof ownerRaw === 'object' ? asString((ownerRaw as Record<string, unknown>).login) : undefined
  const url = asString(r.html_url)
  if (!fullName || !name || !owner || !url) {
    throw new Error('GitHub 仓库条目缺少必填字段（full_name/name/owner.login/html_url）')
  }
  return {
    fullName,
    name,
    owner,
    ...(asString(r.description) !== undefined ? { description: asString(r.description) } : {}),
    url,
    isPrivate: r.private === true,
    isFork: r.fork === true,
    ...(asString(r.language) !== undefined ? { language: asString(r.language) } : {}),
    stars: asNumber(r.stargazers_count) ?? 0,
    openIssues: asNumber(r.open_issues_count) ?? 0,
    ...(asString(r.updated_at) !== undefined ? { updatedAt: asString(r.updated_at) } : {}),
  }
}

/** issue 条目收窄；PR 混入如实标注；必填字段缺失 → 显式失败 */
function toIssueSummary(raw: unknown): GitHubIssueSummary {
  if (!raw || typeof raw !== 'object') {
    throw new Error('GitHub issue 条目形状异常（期望对象）')
  }
  const r = raw as Record<string, unknown>
  const number = asNumber(r.number)
  const title = asString(r.title)
  const state = asString(r.state)
  const url = asString(r.html_url)
  if (number === undefined || !title || !state || !url) {
    throw new Error('GitHub issue 条目缺少必填字段（number/title/state/html_url）')
  }
  const userRaw = r.user
  const author = userRaw && typeof userRaw === 'object' ? asString((userRaw as Record<string, unknown>).login) : undefined
  const labelsRaw = r.labels
  const labels = Array.isArray(labelsRaw)
    ? labelsRaw
        .map((l) => (l && typeof l === 'object' ? asString((l as Record<string, unknown>).name) : undefined))
        .filter((l): l is string => !!l)
    : []
  return {
    number,
    title,
    state,
    ...(author !== undefined ? { author } : {}),
    ...(asString(r.created_at) !== undefined ? { createdAt: asString(r.created_at) } : {}),
    ...(asString(r.updated_at) !== undefined ? { updatedAt: asString(r.updated_at) } : {}),
    comments: asNumber(r.comments) ?? 0,
    url,
    labels,
    ...(asString(r.body) !== undefined ? { body: asString(r.body) } : {}),
    isPullRequest: 'pull_request' in r,
  }
}

/** 评论条目收窄；必填字段缺失 → 显式失败（与 issue 摘要同纪律） */
function toCommentSummary(raw: unknown): GitHubIssueCommentSummary {
  if (!raw || typeof raw !== 'object') {
    throw new Error('GitHub 评论条目形状异常（期望对象）')
  }
  const r = raw as Record<string, unknown>
  const id = asNumber(r.id)
  const body = asString(r.body)
  const url = asString(r.html_url)
  if (id === undefined || body === undefined || !url) {
    throw new Error('GitHub 评论条目缺少必填字段（id/body/html_url）')
  }
  const userRaw = r.user
  const author = userRaw && typeof userRaw === 'object' ? asString((userRaw as Record<string, unknown>).login) : undefined
  return {
    id,
    ...(author !== undefined ? { author } : {}),
    ...(asString(r.created_at) !== undefined ? { createdAt: asString(r.created_at) } : {}),
    body,
    url,
  }
}

/** PR 条目收窄；merged/draft 如实；必填字段缺失 → 显式失败（与 issue 摘要同纪律） */
function toPullRequestSummary(raw: unknown): GitHubPullRequestSummary {
  if (!raw || typeof raw !== 'object') {
    throw new Error('GitHub PR 条目形状异常（期望对象）')
  }
  const r = raw as Record<string, unknown>
  const number = asNumber(r.number)
  const title = asString(r.title)
  const state = asString(r.state)
  const url = asString(r.html_url)
  if (number === undefined || !title || !state || !url) {
    throw new Error('GitHub PR 条目缺少必填字段（number/title/state/html_url）')
  }
  const userRaw = r.user
  const author = userRaw && typeof userRaw === 'object' ? asString((userRaw as Record<string, unknown>).login) : undefined
  const labelsRaw = r.labels
  const labels = Array.isArray(labelsRaw)
    ? labelsRaw
        .map((l) => (l && typeof l === 'object' ? asString((l as Record<string, unknown>).name) : undefined))
        .filter((l): l is string => !!l)
    : []
  const headRaw = r.head
  const head = headRaw && typeof headRaw === 'object' ? asString((headRaw as Record<string, unknown>).ref) : undefined
  const baseRaw = r.base
  const base = baseRaw && typeof baseRaw === 'object' ? asString((baseRaw as Record<string, unknown>).ref) : undefined
  return {
    number,
    title,
    state,
    merged: r.merged === true,
    draft: r.draft === true,
    ...(author !== undefined ? { author } : {}),
    ...(asString(r.created_at) !== undefined ? { createdAt: asString(r.created_at) } : {}),
    ...(asString(r.updated_at) !== undefined ? { updatedAt: asString(r.updated_at) } : {}),
    comments: asNumber(r.comments) ?? 0,
    url,
    labels,
    ...(asString(r.body) !== undefined ? { body: asString(r.body) } : {}),
    ...(head !== undefined ? { head } : {}),
    ...(base !== undefined ? { base } : {}),
    ...(asNumber(r.additions) !== undefined ? { additions: asNumber(r.additions) } : {}),
    ...(asNumber(r.deletions) !== undefined ? { deletions: asNumber(r.deletions) } : {}),
    ...(asNumber(r.changed_files) !== undefined ? { changedFiles: asNumber(r.changed_files) } : {}),
  }
}

export class GitHubClient {
  private readonly token: string
  private readonly timeoutMs: number
  private readonly maxResponseBytes: number
  private readonly fetchImpl: GitHubFetch

  constructor(opts: GitHubClientOptions) {
    if (!opts.token || !opts.token.trim()) {
      throw new Error('GitHub 客户端需要访问令牌')
    }
    this.token = opts.token.trim()
    this.timeoutMs = opts.timeoutMs ?? GITHUB_TIMEOUT_MS
    this.maxResponseBytes = opts.maxResponseBytes ?? GITHUB_RESPONSE_MAX_BYTES
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init))
  }

  /** 请求 URL（不含凭据；错误消息可直接展示） */
  private buildUrl(pathname: string, query?: Record<string, string | number>): string {
    let url = GITHUB_API_BASE + pathname
    if (query) {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(query)) {
        params.append(key, String(value))
      }
      url += '?' + params.toString()
    }
    return url
  }

  /**
   * 有界读体：content-length 已知且超限 → 读取前即拒；
   * 未知/未超 → 边读边计，超限取消流并显式失败（WebDavClient 同款纪律）。
   */
  private async readBounded(res: Response, maxBytes: number, what: string): Promise<Buffer> {
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(what + '超过大小上限 ' + maxBytes + ' 字节')
    }
    if (!res.body) {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > maxBytes) {
        throw new Error(what + '超过大小上限 ' + maxBytes + ' 字节')
      }
      return buf
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value?.byteLength ?? 0
        if (total > maxBytes) {
          try {
            await reader.cancel()
          } catch {
            /* ignore */
          }
          throw new Error(what + '超过大小上限 ' + maxBytes + ' 字节')
        }
        if (value) chunks.push(value)
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* ignore */
      }
    }
    return Buffer.concat(chunks)
  }

  /** 发送 GET 并做状态码纪律检查；返回 Response（体由调用方有界读取后解析 JSON） */
  private async send(pathname: string, query?: Record<string, string | number>): Promise<Response> {
    const url = this.buildUrl(pathname, query)
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          // 令牌只进此处 —— URL/日志/错误消息永不出现
          Authorization: 'Bearer ' + this.token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'follow',
      })
    } catch (err) {
      if (isAbortError(err)) {
        throw new Error('GitHub 请求超时（' + this.timeoutMs + 'ms）')
      }
      throw new Error('GitHub 请求失败：' + (err instanceof Error ? err.message : String(err)))
    }
    await this.assertStatus(res, url)
    return res
  }

  /**
   * 状态码纪律检查（GET/POST 共用，inc-51 抽出防写路径漂移）：
   * 401 固定文案（不回显服务器文本）；403 区分速率限制耗尽与拒绝访问；
   * 404 显式；写路径 422 是高频校验错误 —— 有界读体提取 GitHub 字段级
   * 原因（供 agent 自我纠正）；其它非 2xx 显式报状态码。
   */
  private async assertStatus(res: Response, url: string, forWrite = false): Promise<void> {
    if (res.status === 401) {
      // 固定文案：不回显服务器文本，不含令牌
      throw new Error('GitHub 认证失败：请核对访问令牌是否有效且未过期')
    }
    if (res.status === 403) {
      // 速率限制耗尽与权限拒绝分开归因（X-RateLimit-Remaining: 0 是 API 的明确信号）
      const remaining = res.headers.get('x-ratelimit-remaining')
      if (remaining === '0') {
        const resetRaw = res.headers.get('x-ratelimit-reset')
        const reset = resetRaw !== null && /^\d+$/.test(resetRaw) ? Number(resetRaw) : undefined
        const resetHint = reset !== undefined ? '，服务器重置时间 ' + new Date(reset * 1000).toISOString() : ''
        throw new Error('GitHub API 速率限制已耗尽（HTTP 403，剩余配额 0）' + resetHint)
      }
      throw new Error('GitHub 拒绝访问（HTTP 403）：' + url)
    }
    if (res.status === 404) {
      throw new Error('GitHub 资源不存在（HTTP 404）：' + url + '（仓库/issue 可能不存在，或令牌无权访问私有资源）')
    }
    if (res.status === 422) {
      if (forWrite) {
        throw new Error('GitHub 请求校验失败（HTTP 422）：' + url + '（' + (await this.describeWriteError(res, 'GitHub 校验失败')) + '）')
      }
      throw new Error('GitHub 请求校验失败（HTTP 422）：' + url)
    }
    if (res.status === 405 && forWrite) {
      // 写路径 405 的高频场景是 PR 合并被拒（冲突/检查未过/分支保护）—— GitHub 会在
      // 体里给出 message，有界读体如实透出，供 agent 自我纠正（与 422 同纪律）。
      throw new Error('GitHub 拒绝该写操作（HTTP 405）：' + url + '（' + (await this.describeWriteError(res, 'GitHub 未给出拒绝原因')) + '）')
    }
    if (!res.ok) {
      throw new Error('GitHub 服务器返回 HTTP ' + res.status + '：' + url)
    }
  }

  /** 写路径 4xx 体提取（422 校验/405 拒绝共用，inc-56 泛化）：GitHub message + errors[] 字段级原因（有界读 64KB；解析失败兜底 fallback；绝不回显令牌） */
  private async describeWriteError(res: Response, fallback: string): Promise<string> {
    try {
      const buf = await this.readBounded(res, 64 * 1024, '错误响应')
      const parsed: unknown = JSON.parse(buf.toString('utf8'))
      if (!parsed || typeof parsed !== 'object') return fallback
      const r = parsed as Record<string, unknown>
      const message = asString(r.message) ?? ''
      const errorsRaw = Array.isArray(r.errors) ? r.errors : []
      const details: string[] = []
      for (const e of errorsRaw) {
        if (!e || typeof e !== 'object') continue
        const er = e as Record<string, unknown>
        const field = asString(er.field) ?? ''
        const msg = asString(er.message) ?? asString(er.code) ?? ''
        const joined = [field, msg].filter((p) => p !== '').join('：')
        if (joined !== '') details.push(joined)
      }
      const parts = [message, ...details].filter((p) => p !== '')
      return parts.length > 0 ? parts.join('；') : fallback
    } catch {
      return fallback
    }
  }

  /** 发送写路径 JSON（POST/PATCH/PUT 共用，inc-56 泛化）并做状态码纪律检查（422/405 提取字段级原因）；返回 Response */
  private async sendJson(pathname: string, method: 'POST' | 'PATCH' | 'PUT', body: unknown): Promise<Response> {
    const url = this.buildUrl(pathname)
    let res: Response
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          // 令牌只进此处 —— URL/日志/错误消息永不出现
          Authorization: 'Bearer ' + this.token,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'follow',
      })
    } catch (err) {
      if (isAbortError(err)) {
        throw new Error('GitHub 请求超时（' + this.timeoutMs + 'ms）')
      }
      throw new Error('GitHub 请求失败：' + (err instanceof Error ? err.message : String(err)))
    }
    await this.assertStatus(res, url, true)
    return res
  }

  /** 有界读体 + JSON 解析；非法 JSON → 显式失败 */
  private async readJson(res: Response, what: string): Promise<unknown> {
    const buf = await this.readBounded(res, this.maxResponseBytes, what)
    try {
      return JSON.parse(buf.toString('utf8'))
    } catch {
      throw new Error(what + '不是合法 JSON')
    }
  }

  /** Link 头是否含 rel="next"（GitHub 分页的唯一诚实信号） */
  private hasMore(res: Response): boolean {
    const link = res.headers.get('link')
    if (!link) return false
    return /rel="?next"?/.test(link)
  }

  /**
   * 列举令牌可访问的仓库（GET /user/repos，按 updated 排序）。
   * 仅第一页（per_page 钳制 [1,100]）；hasMore 如实声明是否还有更多。
   */
  async listRepos(limit?: number): Promise<GitHubRepoPage> {
    const perPage = clampPerPage(limit)
    const res = await this.send('/user/repos', { per_page: perPage, sort: 'updated' })
    const data = await this.readJson(res, '仓库列表响应')
    if (!Array.isArray(data)) {
      throw new Error('GitHub 仓库列表响应形状异常（期望数组）')
    }
    return { repos: data.map(toRepoSummary), hasMore: this.hasMore(res) }
  }

  /**
   * 列举仓库 issue（GET /repos/{owner}/{repo}/issues）。
   * state 只接受 open/closed/all；PR 混入以 isPullRequest 如实标注；仅第一页。
   */
  async listIssues(
    owner: string,
    repo: string,
    state: GitHubIssueState = 'open',
    limit?: number,
  ): Promise<GitHubIssuePage> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    const s = state === undefined ? 'open' : state
    if (!(GITHUB_ISSUE_STATES as readonly string[]).includes(s)) {
      throw new Error('GitHub issue 状态必须是 open/closed/all')
    }
    const perPage = clampPerPage(limit)
    const res = await this.send(
      '/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/issues',
      { state: s, per_page: perPage },
    )
    const data = await this.readJson(res, 'issue 列表响应')
    if (!Array.isArray(data)) {
      throw new Error('GitHub issue 列表响应形状异常（期望数组）')
    }
    return { issues: data.map(toIssueSummary), hasMore: this.hasMore(res) }
  }

  /** 单个 issue 详情（GET /repos/{owner}/{repo}/issues/{number}）。number 必须为正整数。 */
  async getIssue(owner: string, repo: string, number: number): Promise<GitHubIssueSummary> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    if (!Number.isInteger(number) || number <= 0) {
      throw new Error('GitHub issue 编号必须是正整数')
    }
    const res = await this.send('/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/issues/' + number)
    const data = await this.readJson(res, 'issue 详情响应')
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('GitHub issue 详情响应形状异常（期望对象）')
    }
    return toIssueSummary(data)
  }

  /**
   * 列举仓库 PR（GET /repos/{owner}/{repo}/pulls，inc-55 PR 读取 v1）。
   * state 只接受 open/closed/all；仅第一页；merged/draft 如实透出。
   */
  async listPullRequests(
    owner: string,
    repo: string,
    state: GitHubPrState = 'open',
    limit?: number,
  ): Promise<GitHubPullRequestPage> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    const s = state === undefined ? 'open' : state
    if (!(GITHUB_PR_STATES as readonly string[]).includes(s)) {
      throw new Error('GitHub PR 状态必须是 open/closed/all')
    }
    const perPage = clampPerPage(limit)
    const res = await this.send(
      '/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/pulls',
      { state: s, per_page: perPage },
    )
    const data = await this.readJson(res, 'PR 列表响应')
    if (!Array.isArray(data)) {
      throw new Error('GitHub PR 列表响应形状异常（期望数组）')
    }
    return { pulls: data.map(toPullRequestSummary), hasMore: this.hasMore(res) }
  }

  /** 单个 PR 详情（GET /repos/{owner}/{repo}/pulls/{number}）。number 必须为正整数。 */
  async getPullRequest(owner: string, repo: string, number: number): Promise<GitHubPullRequestSummary> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    if (!Number.isInteger(number) || number <= 0) {
      throw new Error('GitHub PR 编号必须是正整数')
    }
    const res = await this.send('/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/pulls/' + number)
    const data = await this.readJson(res, 'PR 详情响应')
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('GitHub PR 详情响应形状异常（期望对象）')
    }
    return toPullRequestSummary(data)
  }

  /**
   * 修改 issue/PR 状态（PATCH /repos/{owner}/{repo}/issues/{number}，inc-56 写入路径 v1）。
   * GitHub 的 issue 端点同时覆盖 PR：state=closed 关闭、state=open 重开；只改状态，
   * 不产生合并提交（关闭 ≠ 合并，如实区分）。确认门控在上层（ToolGate confirm）。
   */
  async setIssueState(owner: string, repo: string, number: number, state: GitHubIssueStateTarget): Promise<GitHubIssueSummary> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    if (!Number.isInteger(number) || number <= 0) {
      throw new Error('GitHub issue 编号必须是正整数')
    }
    if (!(GITHUB_ISSUE_STATE_TARGETS as readonly string[]).includes(state)) {
      throw new Error('GitHub issue 状态目标必须是 open/closed')
    }
    const res = await this.sendJson(
      '/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/issues/' + number,
      'PATCH',
      { state },
    )
    const data = await this.readJson(res, '修改 issue 状态响应')
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('GitHub 修改 issue 状态响应形状异常（期望对象）')
    }
    return toIssueSummary(data)
  }

  /**
   * 合并 PR（PUT /repos/{owner}/{repo}/pulls/{number}/merge，inc-56 写入路径 v1）。
   * merge_method 仅接受 merge/squash/rebase（缺省不发该字段，由 GitHub 仓库设置决定）；
   * commit_title 非空才透传。合并不可轻易撤回——确认门控在上层（ToolGate confirm）；
   * 冲突/检查未过/分支保护拒绝时 GitHub 返回 405，有界读体透出原因供 agent 自我纠正。
   */
  async mergePullRequest(owner: string, repo: string, number: number, input: GitHubMergePullInput = {}): Promise<GitHubMergeResult> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    if (!Number.isInteger(number) || number <= 0) {
      throw new Error('GitHub PR 编号必须是正整数')
    }
    const payload: Record<string, unknown> = {}
    if (input.mergeMethod !== undefined) {
      if (!(GITHUB_MERGE_METHODS as readonly string[]).includes(input.mergeMethod)) {
        throw new Error('GitHub 合并方式必须是 merge/squash/rebase')
      }
      payload.merge_method = input.mergeMethod
    }
    if (typeof input.commitTitle === 'string' && input.commitTitle.trim() !== '') {
      payload.commit_title = input.commitTitle.trim()
    }
    const res = await this.sendJson(
      '/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/pulls/' + number + '/merge',
      'PUT',
      payload,
    )
    const data = await this.readJson(res, '合并 PR 响应')
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('GitHub 合并 PR 响应形状异常（期望对象）')
    }
    const d = data as Record<string, unknown>
    const sha = asString(d.sha)
    if (!sha) {
      throw new Error('GitHub 合并 PR 响应缺少必填字段（sha）')
    }
    return {
      sha,
      merged: d.merged === true,
      ...(asString(d.message) !== undefined ? { message: asString(d.message) } : {}),
    }
  }

  /**
   * 创建 issue（POST /repos/{owner}/{repo}/issues，inc-51 写入路径 v1）。
   * title 必填非空；body 非空才入请求体；labels 仅非空数组时透传（逐项非空字符串）。
   * 确认门控在上层（ToolGate confirm）；本层只做协议与校验，绝不伪造创建结果。
   */
  async createIssue(owner: string, repo: string, input: GitHubCreateIssueInput): Promise<GitHubIssueSummary> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (!title) {
      throw new Error('GitHub issue 标题不能为空')
    }
    const payload: Record<string, unknown> = { title }
    if (typeof input.body === 'string' && input.body.trim() !== '') {
      payload.body = input.body
    }
    if (input.labels !== undefined) {
      const labels = input.labels
      if (!Array.isArray(labels) || labels.some((l) => typeof l !== 'string' || !l.trim())) {
        throw new Error('GitHub issue 标签必须是非空字符串数组')
      }
      if (labels.length > 0) {
        payload.labels = labels.map((l) => l.trim())
      }
    }
    const res = await this.sendJson('/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/issues', 'POST', payload)
    const data = await this.readJson(res, '创建 issue 响应')
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('GitHub 创建 issue 响应形状异常（期望对象）')
    }
    return toIssueSummary(data)
  }

  /** 创建 issue 评论（POST /repos/{owner}/{repo}/issues/{number}/comments）。body 必填非空。 */
  async createIssueComment(owner: string, repo: string, number: number, body: string): Promise<GitHubIssueCommentSummary> {
    const o = validateName(owner, 'owner')
    const r = validateName(repo, 'repo')
    if (!Number.isInteger(number) || number <= 0) {
      throw new Error('GitHub issue 编号必须是正整数')
    }
    const text = typeof body === 'string' ? body.trim() : ''
    if (!text) {
      throw new Error('GitHub 评论正文不能为空')
    }
    const res = await this.sendJson(
      '/repos/' + encodeURIComponent(o) + '/' + encodeURIComponent(r) + '/issues/' + number + '/comments',
      'POST',
      { body: text },
    )
    const data = await this.readJson(res, '创建评论响应')
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('GitHub 创建评论响应形状异常（期望对象）')
    }
    return toCommentSummary(data)
  }
}
