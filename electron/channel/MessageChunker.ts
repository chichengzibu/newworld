/**
 * New World - electron/channel/MessageChunker (inc-234 / inc-235)
 *
 * 通道长度限制分块纪律：IM 平台对单条消息文本有硬上限（或静默截断上限），
 * 超长直发要么被平台拒绝（Telegram > 4096、Discord > 2000 → 400），
 * 要么被静默截断（Slack > 40000 字符截断 + message_truncated 警告、
 * 企业微信/公众号 text content > 2048 字节截断）——两种都是投递缺陷。
 * 本模块把出站文本按行优先切分为达限内的块，供各通道顺序发送。
 *
 * 【计量单位】unit: 'codepoints'（默认，码点数）/ 'utf8bytes'（UTF-8 字节数）。
 * 字节上限通道（企业微信/公众号官方口径为字节）必须用 utf8bytes，
 * 否则 CJK 三字节字符会超限。utf8Len 为纯码点迭代实现，零依赖。
 *
 * 【对标来源】
 *  - openclaw extensions/telegram/src/text-chunk-limit.ts：TELEGRAM 4000（4096 留余量）。
 *  - openclaw extensions/discord/src/chunk.ts：DISCORD 2000 + 17 软行；FENCE_RE；
 *    closeLine 预留；reopen 两档降级；CRLF 边界纪律。
 *  - openclaw extensions/slack/src/limits.ts（706B 全量实取）：SLACK_TEXT_LIMIT = 8000
 *    （实际分块值）+ SLACK_MESSAGE_TEXT_RECOMMENDED_LIMIT = 4000 + 硬限 40000 截断。
 *  - openclaw src/auto-reply/chunk.ts（共享 SDK，16922B 实取）：DEFAULT_CHUNK_LIMIT = 4000
 *    （无通道配置时的全通道兜底）；chunkMarkdownText 围栏重开 + closeLine 预留同构。
 *  - WhatsApp：activepieces assertMaxLength(body, 4096) + zammad length:1,4096 双源；
 *    openclaw 兜底 4000 取保守值。
 *  - 企业微信官方 developer.work.weixin.qq.com/document/path/90236 实取（1.86MB SSR）：
 *    text 消息 content "最长不超过2048个字节，超过将截断"；markdown/textcard 同 2048 字节。
 *  - 公众号：官方文档不可达（旧 wiki 404），社区多源 2048 字节（CmcOrg WxUtil.java
 *    subWithMaxByteLengthAndConsumer(content, 2048) + Kar-20240901 同构 + TeXTech 保守 1900），
 *    企微同族官方口径交叉佐证 —— 证据级低于官方直取，如实标注。
 *  - Discord 官方 message.mdx "up to 2000 characters"；Telegram 4096 notifiers 库佐证。
 *
 * 【算法】行优先累积：整行放得下就整行放；仅当单行自身超限时才拆分该行
 * （按码点拆，不劈代理对；字节模式下按码点 UTF-8 字节数贪心装箱）。
 *
 * 【代码围栏适配】块边界落在未闭合围栏内时：当前块末尾补 closeLine（缩进 + marker），
 * 下一块开头重开（优先完整开启行，放不进降级 closeLine，再放不进放弃重开）。
 * 围栏内累积预留 closeLine + 1 空间（LF 单字节），保证补行永远放得下。
 *
 * 【CRLF 纪律】输入归一化（CRLF → LF、裸 CR → ''），输出块不含裸 CR。
 *
 * 【终止性】极小 maxChars（< closeLine + 2）下重开行放不下时跳过重开；
 * 容量耗尽且块空时强制取 1 码点 —— 单码点可能超极小上限（openclaw 同款边界），
 * 正常配置（≥ 2000）不触发。
 *
 * 【不加块序号标记】openclaw 亦不加，保持正文干净。
 */

/** Telegram Bot API sendMessage 文本硬上限 4096，留余量取 4000（对标 openclaw）。 */
export const TELEGRAM_TEXT_CHUNK_LIMIT = 4000

/** Discord 消息 content 官方上限 2000（官方文档 "up to 2000 characters"）。 */
export const DISCORD_TEXT_CHUNK_LIMIT = 2000

/** Discord 客户端裁切/折叠过长消息的软行数上限（对标 openclaw DEFAULT_MAX_LINES）。 */
export const DISCORD_SOFT_MAX_LINES = 17

/**
 * Slack chat.postMessage：官方硬限 40000 字符（超过静默截断 + message_truncated 警告，
 * api.slack.com/methods/chat.postMessage 实取），推荐值 4000；
 * openclaw 实际分块值 SLACK_TEXT_LIMIT = 8000（extensions/slack/src/limits.ts，
 * 注释：更长回复可拆分，因 API 只返回一个时间戳）。取 openclaw 实际值。
 */
export const SLACK_TEXT_CHUNK_LIMIT = 8000

/**
 * WhatsApp Cloud API text body：生态共识上限 4096 字符（activepieces assertMaxLength 4096 +
 * zammad length:1,4096 双源）；openclaw 共享 SDK DEFAULT_CHUNK_LIMIT = 4000
 * （src/auto-reply/chunk.ts 无配置兜底默认）。取 openclaw 保守值。
 */
export const WHATSAPP_TEXT_CHUNK_LIMIT = 4000

/**
 * 企业微信应用消息 text/markdown/textcard content：官方上限 2048 字节，超过截断
 * （developer.work.weixin.qq.com/document/path/90236 实取："消息内容，最长不超过2048个字节，
 * 超过将截断"）。字节上限 —— 接线必须带 unit: 'utf8bytes'。
 */
export const WECHAT_WORK_TEXT_CHUNK_LIMIT_BYTES = 2048

/**
 * 公众号客服消息（message/custom/send）text content：上限 2048 字节。
 * 官方文档不可达（旧 wiki 404），社区多源：CmcOrg WxUtil.java
 * subWithMaxByteLengthAndConsumer(content, 2048) + Kar-20240901 同构 +
 * TeXTech 保守 truncate 1900 字符；企业微信同族官方 2048 字节口径交叉佐证。
 * 证据级低于官方直取（无官方一手源），如实标注。字节上限 —— unit: 'utf8bytes'。
 */
export const WECHAT_MP_TEXT_CHUNK_LIMIT_BYTES = 2048

/** 计量单位：码点数（默认）或 UTF-8 字节数。 */
export type ChunkUnit = 'codepoints' | 'utf8bytes'

/** 代码围栏开启/闭合行：0-3 空格 + 3 个以上反引号或波浪号 + 可选 info（CommonMark 语法）。 */
const FENCE_LINE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/

interface FenceState {
  open: boolean
  /** 开启行的 marker（反引号或波浪号串） */
  marker: string
  /** 闭合行 = 缩进 + marker（openclaw closeLine 等价） */
  closerLine: string
  /** 完整重开行 = 原开启行（含 info） */
  reopenFull: string | null
  /** 降级重开行 = closerLine（丢 info，openclaw reopenLine 降级档） */
  reopenDegraded: string | null
}

/** 单串 UTF-8 字节数（纯码点迭代，零依赖；代理对码点 4 字节）。 */
function utf8Len(s: string): number {
  let bytes = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number
    if (cp <= 0x7f) bytes += 1
    else if (cp <= 0x7ff) bytes += 2
    else if (cp <= 0xffff) bytes += 3
    else bytes += 4
  }
  return bytes
}

function cpLen(s: string): number {
  return Array.from(s).length
}

export interface ChunkForChannelLimitOpts {
  /** 软行数上限（超过即提前换块）；0 或缺省 = 不启用。Discord 接线 17。 */
  softMaxLines?: number
  /** 计量单位：码点数（默认）或 UTF-8 字节数（企微/公众号字节上限通道）。 */
  unit?: ChunkUnit
}

/**
 * 把文本切分为不超过 maxChars（按 unit 计量）的块。
 * 空文本 / 纯空白返回空数组（调用方不应发送空消息）。
 * 保真性：各块按序以 LF join 后，剔除补写的围栏闭合行与重开行即还原归一化输入。
 */
export function chunkForChannelLimit(
  text: string,
  maxChars: number,
  opts: ChunkForChannelLimitOpts = {},
): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new Error(`chunkForChannelLimit: maxChars 必须为正整数，收到 ${maxChars}`)
  }
  const unit: ChunkUnit = opts.unit ?? 'codepoints'
  if (unit !== 'codepoints' && unit !== 'utf8bytes') {
    throw new Error(`chunkForChannelLimit: unit 非法，收到 ${unit}`)
  }
  const measure = (s: string): number => (unit === 'utf8bytes' ? utf8Len(s) : cpLen(s))
  const softMaxLines =
    Number.isInteger(opts.softMaxLines) && (opts.softMaxLines as number) > 0
      ? (opts.softMaxLines as number)
      : 0
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '')
  if (normalized.trim() === '') return []
  const lines = normalized.split('\n')

  const chunks: string[] = []
  let cur: string[] = []
  let curLen = 0
  let curLineCount = 0
  let fence: FenceState = { open: false, marker: '', closerLine: '', reopenFull: null, reopenDegraded: null }
  /** 下一块开头待放置的围栏重开行档位；围栏关闭时置 null */
  let pendingReopen: 'full' | 'degraded' | null = null

  const addItem = (s: string): void => {
    curLen += (cur.length > 0 ? 1 : 0) + measure(s)
    cur.push(s)
    curLineCount += 1
  }

  /** 围栏内累积预留闭合行空间后的容量（openclaw charLimit 纪律等价；LF 恒 1 字节）。 */
  const capacity = (): number =>
    fence.open && fence.closerLine ? maxChars - (measure(fence.closerLine) + 1) : maxChars

  /** 行软上限：围栏内再让出一行给闭合行（openclaw lineLimit 纪律等价）。 */
  const lineCap = (): number =>
    softMaxLines > 0 ? Math.max(1, softMaxLines - (fence.open ? 1 : 0)) : Number.POSITIVE_INFINITY

  const pushCur = (): void => {
    if (cur.length > 0) {
      if (fence.open && fence.closerLine) {
        const need = curLen + 1 + measure(fence.closerLine)
        if (need <= maxChars) {
          cur.push(fence.closerLine)
          curLen += measure(fence.closerLine)
        }
      }
      chunks.push(cur.join('\n'))
    }
    cur = []
    curLen = 0
    curLineCount = 0
    pendingReopen = fence.open && fence.reopenFull !== null ? 'full' : fence.open && fence.reopenDegraded !== null ? 'degraded' : null
  }

  /** 围栏行状态迁移（CommonMark：闭合需同字符且长度不小于开启，info 为空）。 */
  const applyFenceLine = (line: string): void => {
    const m = FENCE_LINE_RE.exec(line)
    if (!m) return
    const indent = m[1]
    const marker = m[2]
    const info = m[3]
    if (!fence.open) {
      fence = {
        open: true,
        marker,
        closerLine: indent + marker,
        reopenFull: line,
        reopenDegraded: indent + marker,
      }
      return
    }
    if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && info.trim() === '') {
      fence = { open: false, marker: '', closerLine: '', reopenFull: null, reopenDegraded: null }
    }
  }

  /**
   * 当前块为空且有重开需求时放置重开行。
   * 返回 'shared'（重开与即将入块的内容共块）/ 'solo'（重开独占一块）/ 'none'。
   */
  const tryPlaceReopen = (nextLineLen: number): 'shared' | 'solo' | 'none' => {
    if (cur.length > 0 || pendingReopen === null) return 'none'
    const candidates: string[] = []
    if (pendingReopen === 'full' && fence.reopenFull !== null) candidates.push(fence.reopenFull)
    if (fence.reopenDegraded !== null && !candidates.includes(fence.reopenDegraded)) {
      candidates.push(fence.reopenDegraded)
    }
    if (candidates.length === 0) return 'none'
    for (const c of candidates) {
      if (measure(c) + 1 + nextLineLen <= capacity()) {
        addItem(c)
        return 'shared'
      }
    }
    const solo = candidates.find((c) => measure(c) <= maxChars)
    if (solo === undefined) return 'none'
    cur.push(solo)
    curLen = measure(solo)
    curLineCount = 1
    pushCur()
    return 'solo'
  }

  for (const line of lines) {
    const lineLen = measure(line)
    let placed = false
    // 每行最多两轮：第一轮处理重开 + 容量检查，推块后第二轮在新块上落行
    for (let attempt = 0; attempt < 2 && !placed; attempt += 1) {
      if (lineLen > maxChars) break // 超长行走下方拆分路径，不进容量循环
      const reopen = tryPlaceReopen(lineLen)
      if (reopen === 'solo') {
        // 重开独占块已发出；本行无重开直接入新块
        addItem(line)
        applyFenceLine(line)
        if (curLen >= maxChars) pushCur()
        placed = true
        break
      }
      // 'shared' / 'none'：继续容量检查
      const sep = cur.length > 0 ? 1 : 0
      if (cur.length > 0 && (curLen + sep + lineLen > capacity() || curLineCount >= lineCap())) {
        pushCur()
        continue // 新块上重试（可能需要重开）
      }
      addItem(line)
      applyFenceLine(line)
      if (curLen >= maxChars) pushCur()
      placed = true
      break
    }
    if (placed) continue

    // 超长行路径：按码点拆分逐片入块；字节模式按码点 UTF-8 字节数贪心装箱
    const cps = Array.from(line)
    let i = 0
    while (i < cps.length) {
      if (cur.length === 0 && pendingReopen !== null) {
        const c = pendingReopen === 'full' && fence.reopenFull !== null ? fence.reopenFull : fence.reopenDegraded
        // 仅当重开后仍留得下至少 1 单位内容才放置（极小上限跳过重开，保证终止）
        if (c !== null && measure(c) + 1 < capacity()) addItem(c)
      }
      const sep = cur.length > 0 ? 1 : 0
      const room = capacity() - curLen - sep
      if (room <= 0) {
        if (cur.length > 0) {
          pushCur()
          continue
        }
        // 容量耗尽且块空（极小 maxChars）：强制取 1 码点保证终止（单码点可超极小上限）
        cur.push(cps[i])
        curLen = measure(cps[i])
        curLineCount = 1
        i += 1
        if (curLen >= maxChars) pushCur()
        continue
      }
      let take = 0
      let used = 0
      if (unit === 'codepoints') {
        take = Math.min(room, cps.length - i)
        used = take
      } else {
        while (i + take < cps.length) {
          const b = utf8Len(cps[i + take])
          if (used + b > room) break
          used += b
          take += 1
        }
        if (take === 0) {
          if (cur.length > 0) {
            pushCur()
            continue
          }
          take = 1 // 单码点超剩余空间且块空：强制取 1（openclaw 同款边界）
          used = utf8Len(cps[i])
        }
      }
      cur.push(cps.slice(i, i + take).join(''))
      curLen += sep + used
      curLineCount += 1
      i += take
      if (curLen >= capacity()) pushCur()
    }
    // 拆分片不是完整行，但整行本身可能是围栏行：按整行迁移一次状态
    applyFenceLine(line)
    if (curLen >= maxChars) pushCur()
  }
  pushCur()
  return chunks
}

/**
 * 分块发送部分失败错误（inc-236）。
 *
 * 对标 openclaw src/infra/outbound/deliver-types.ts —— 其注释明确：
 * "Error carrying partial delivery results when an outbound send fails mid-batch"
 * （OutboundDeliveryError 携带 results / payloadOutcomes / sentBeforeError）。
 * 块级等价：部分块已投递成功、后续块失败时，错误携带 sentChunks / totalChunks，
 * 上层可如实记录「已投递至第 N 块」而非整条按全败处理。
 * [inc-291] 对标 openclaw OutboundDeliveryError partial-results 证据：sentChunkIds 携带
 * 失败前已实际投递块的平台 id（sentBeforeError 的 id 全集），供上层持久保留证据,
 * 为重投/对账提供依据（空数组 = 通道无法回报 id, 诚实缺位）。
 * message 恒含原始错误文本（保全既有测试的子串匹配纪律）。
 */
export class ChunkSendError extends Error {
  readonly sentChunks: number
  readonly totalChunks: number
  /** [inc-291] 失败前已成功投递块的平台 id 全集（空数组 = 通道无法回报 id, 诚实缺位） */
  readonly sentChunkIds: string[]

  constructor(
    message: string,
    sentChunks: number,
    totalChunks: number,
    options?: { cause?: unknown; sentChunkIds?: string[] },
  ) {
    super(message, options)
    this.name = 'ChunkSendError'
    this.sentChunks = sentChunks
    this.totalChunks = totalChunks
    this.sentChunkIds = [...(options?.sentChunkIds ?? [])]
  }
}

/** 类型守卫：是否分块部分失败错误 */
export function isChunkSendError(e: unknown): e is ChunkSendError {
  return e instanceof ChunkSendError
}

/**
 * [inc-292] 断点续投序数归一 —— 仅正整数可信; 其余(undefined/NaN/负数/小数/非数字)一律回落 0(全量发送)。
 * 纯函数无 IO, 通道消费面与重投路径共用。
 */
export function normalizeResumeAfterChunks(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0
}

/**
 * 顺序分块发送（inc-236）：逐块 await；任一块失败抛出携带已发块数的 ChunkSendError
 * （openclaw sentBeforeError 部分失败语义的块级等价）。sendOne 自身抛 ChunkSendError
 * 时原样重抛（保留已构造的部分信息）。空数组 → 0 次调用。
 * [inc-291] sendOne 可返回该块平台 id（Promise<string | void>）：返回的 id 收集入
 * 错误 sentChunkIds（trim 非空）—— sentBeforeError 的块级证据面；
 * void 返回 = 通道无法回报 id（诚实缺位, sentChunkIds 为空数组）。
 * [inc-292] options.resumeAfterChunks —— 逐块断点续投: 台账部分失败证据证明前 N 块已投递时,
 * 跳过前 N 块不调用 sendOne(不重复投递); 块序号与错误索引仍按原始位置(证据口径不变);
 * N >= chunks.length → 零次调用(无剩余可发, 按成功返回); 非法 N 归一为 0(诚实回落全量发送)。
 * 前提: 分块器输出是 (text, limit) 的确定函数 —— 重投以同一原文重分块, 块边界与原次一致,
 * 跳过位置方可信(确定性分块纪律, 见文件头【算法】)。
 */
export async function sendChunksSequentially(
  chunks: readonly string[],
  sendOne: (chunk: string, index: number) => Promise<string | void>,
  options?: { resumeAfterChunks?: number },
): Promise<void> {
  const resumeFrom = normalizeResumeAfterChunks(options?.resumeAfterChunks)
  const sentIds: string[] = []
  for (let i = 0; i < chunks.length; i++) {
    if (i < resumeFrom) continue
    try {
      const returnedId = await sendOne(chunks[i], i)
      if (typeof returnedId === 'string' && returnedId.trim() !== '') sentIds.push(returnedId.trim())
    } catch (e) {
      if (isChunkSendError(e)) throw e
      const msg = e instanceof Error ? e.message : String(e)
      throw new ChunkSendError(
        `ChunkSendError: ${i}/${chunks.length} chunks sent before failure: ${msg}`,
        i,
        chunks.length,
        { cause: e, sentChunkIds: sentIds },
      )
    }
  }
}
