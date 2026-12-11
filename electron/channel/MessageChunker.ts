/**
 * New World - electron/channel/MessageChunker (inc-234)
 *
 * 通道长度限制分块纪律：IM 平台对单条消息文本有硬上限，超长直发会被平台拒绝
 * （Telegram Bot API 文本硬限 4096，Discord 消息 content 官方上限 2000）。
 * 本模块把出站文本按行优先切分为 <= maxChars 的块，供各通道顺序发送。
 *
 * 【对标来源】
 *  - openclaw extensions/discord/src/chunk.ts：DEFAULT_MAX_CHARS = 2000；
 *    FENCE_RE 围栏语法；closeLine = 缩进 + marker；围栏内预留 closeLine 空间
 *    （charLimit = maxChars - (closeLine.length + 1)）；reopen 放不下时降级
 *    丢弃语言标记（reopenLine = line 或 closeLine 两档）；CRLF 边界纪律。
 *  - openclaw extensions/telegram/src/text-chunk-limit.ts：
 *    TELEGRAM_TEXT_CHUNK_LIMIT = 4000（平台硬限 4096 之下留余量）。
 *  - Discord 官方文档 discord/discord-api-docs developers/resources/message.mdx：
 *    content 字段 "Message contents (up to 2000 characters)"。
 *  - Telegram Bot API 硬限 4096：notifiers 库 providers/telegram.py max_length=4096
 *    交叉验证（core.telegram.org 本环境不可达，双源佐证，详见调研文档）。
 *
 * 【算法】行优先累积：整行放得下就整行放；仅当单行自身超限时才按码点拆分
 * （Array.from，不用 UTF-16 索引，避免劈开代理对；与 openclaw 字素簇切分相比
 * 是适配偏离，组合符可能被拆到相邻两块，见调研文档）。
 *
 * 【代码围栏适配】块边界落在未闭合围栏内时：当前块末尾补 closeLine
 * （缩进 + marker，与 openclaw 相同），下一块开头重开围栏 —— 优先完整开启行
 * （缩进 + marker + info），放不进则降级为 closeLine（openclaw 同款降级），
 * 再放不进则放弃重开（残余，见调研文档）。围栏内累积预留 closeLine + 1 空间，
 * 保证补行永远放得下（openclaw 预留纪律的等价实现）。
 *
 * 【软行数上限】openclaw 对 Discord 有 maxLines = 17 软上限（客户端会裁切/折叠
 * 过长的消息）；本模块以 softMaxLines 选项等价承接，仅 Discord 通道接线。
 *
 * 【CRLF 纪律】输入先归一化为 LF 再切分，输出块内不含裸 CR；
 * openclaw 的"块边界丢弃 CRLF 的 CR"在归一化前提下天然满足。
 *
 * 【不加块序号标记】openclaw 亦不加 "[1/3]" 类标记，保持正文干净。
 */

/** Telegram Bot API sendMessage 文本硬上限 4096，留余量取 4000（对标 openclaw）。 */
export const TELEGRAM_TEXT_CHUNK_LIMIT = 4000

/** Discord 消息 content 官方上限 2000（官方文档 "up to 2000 characters"）。 */
export const DISCORD_TEXT_CHUNK_LIMIT = 2000

/** Discord 客户端裁切/折叠过长消息的软行数上限（对标 openclaw DEFAULT_MAX_LINES）。 */
export const DISCORD_SOFT_MAX_LINES = 17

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

function cpLen(s: string): number {
  return Array.from(s).length
}

export interface ChunkForChannelLimitOpts {
  /** 软行数上限（超过即提前换块）；0 或缺省 = 不启用。Discord 接线 17。 */
  softMaxLines?: number
}

/**
 * 把文本切分为不超过 maxChars（码点数）的块。
 * 空文本 / 纯空白返回空数组（调用方不应发送空消息）。
 * 保真性：各块按序以 "\n" join 后，剔除补写的围栏闭合行与重开行即还原归一化输入。
 */
export function chunkForChannelLimit(
  text: string,
  maxChars: number,
  opts: ChunkForChannelLimitOpts = {},
): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new Error(`chunkForChannelLimit: maxChars 必须为正整数，收到 ${maxChars}`)
  }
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
  /** 下一块开头待放置的围栏重开行（完整档优先，降级档位备选）；围栏关闭时置 null */
  let pendingReopen: 'full' | 'degraded' | null = null

  const addItem = (s: string): void => {
    curLen += (cur.length > 0 ? 1 : 0) + cpLen(s)
    cur.push(s)
    curLineCount += 1
  }

  /** 围栏内累积预留闭合行空间后的容量（openclaw charLimit 纪律等价）。 */
  const capacity = (): number =>
    fence.open && fence.closerLine ? maxChars - (cpLen(fence.closerLine) + 1) : maxChars

  /** 行软上限：围栏内再让出一行给闭合行（openclaw lineLimit 纪律等价）。 */
  const lineCap = (): number =>
    softMaxLines > 0 ? Math.max(1, softMaxLines - (fence.open ? 1 : 0)) : Number.POSITIVE_INFINITY

  const pushCur = (): void => {
    if (cur.length > 0) {
      if (fence.open && fence.closerLine) {
        const need = curLen + 1 + cpLen(fence.closerLine)
        if (need <= maxChars) {
          cur.push(fence.closerLine)
          curLen += cpLen(fence.closerLine)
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
   * 返回 'shared'（重开与即将入块的内容共块）/ 'solo'（重开独占一块，
   * 内容行随后无重开入新块）/ 'none'（无需重开或放不进，放弃）。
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
      if (cpLen(c) + 1 + nextLineLen <= capacity()) {
        addItem(c)
        return 'shared'
      }
    }
    const solo = candidates.find((c) => cpLen(c) <= maxChars)
    if (solo === undefined) return 'none'
    cur.push(solo)
    curLen = cpLen(solo)
    curLineCount = 1
    pushCur()
    return 'solo'
  }

  for (const line of lines) {
    const lineLen = cpLen(line)
    let placed = false
    // 每行最多两轮：第一轮处理重开 + 容量检查，推块后第二轮在新块上落行
    for (let attempt = 0; attempt < 2 && !placed; attempt += 1) {
      if (lineLen > maxChars) break // 超长行走下方拆分路径，不进容量循环
      const reopen = tryPlaceReopen(lineLen)
      if (reopen === 'solo') {
        // 重开独占块已发出（pushCur 已重置 pendingReopen）；本行无重开直接入新块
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

    // 超长行路径：按码点拆分逐片入块；片间块边界按 pendingReopen 续接围栏
    const cps = Array.from(line)
    let i = 0
    while (i < cps.length) {
      if (cur.length === 0 && pendingReopen !== null) {
        const c = pendingReopen === 'full' && fence.reopenFull !== null ? fence.reopenFull : fence.reopenDegraded
        if (c !== null && cpLen(c) < maxChars) addItem(c)
      }
      const sep = cur.length > 0 ? 1 : 0
      const room = capacity() - curLen - sep
      if (room <= 0) {
        pushCur()
        continue
      }
      const take = Math.min(room, cps.length - i)
      cur.push(cps.slice(i, i + take).join(''))
      curLen += sep + take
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
