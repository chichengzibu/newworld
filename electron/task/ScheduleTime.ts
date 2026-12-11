/**
 * 定时任务的纯时间计算。
 *
 * 调度状态只依赖传入的 now，不读取系统时钟或模块级状态，便于在启动补跑、
 * 休眠唤醒和单元测试中复用同一套规则。
 */

export type ScheduleType = 'once' | 'daily' | 'weekly' | 'monthly' | 'cron'

export interface ScheduleDefinition {
  scheduleType: ScheduleType
  scheduleValue: string
  /**
   * 【inc-91】IANA 时区（如 Asia/Shanghai）；未提供/空串 = 系统本地时区。
   * 仅对 daily/weekly/monthly/cron 生效；once 是绝对时间，不参与时区换算（即使携带也忽略）。
   * DST 口径：墙钟时间不存在（春进）→ 自动跳到下一个有效时间；
   * 墙钟时间出现两次（秋退）→ 取第一次。
   */
  timezone?: string
}

interface CronField {
  values: Set<number>
  wildcard: boolean
}

interface ParsedCron {
  minute: CronField
  hour: CronField
  dayOfMonth: CronField
  month: CronField
  dayOfWeek: CronField
  dayOfMonthWildcard: boolean
  dayOfWeekWildcard: boolean
}

const CRON_LIMITS: Record<keyof ParsedCron, [number, number]> = {
  minute: [0, 59],
  hour: [0, 23],
  dayOfMonth: [1, 31],
  month: [1, 12],
  dayOfWeek: [0, 7],
  dayOfMonthWildcard: [0, 0],
  dayOfWeekWildcard: [0, 0],
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_CRON_SEARCH_DAYS = 366 * 5

function parseNumber(value: string, label: string, min: number, max: number): number {
  if (!/^\d+$/.test(value)) throw new Error(`${label} 必须是数字: ${value}`)
  const parsed = Number(value)
  if (parsed < min || parsed > max) throw new Error(`${label} 超出范围 ${min}-${max}: ${value}`)
  return parsed
}

function addCronValue(target: Set<number>, value: number, min: number, max: number): void {
  target.add(max === 7 && value === 7 && min === 0 ? 0 : value)
}

function parseCronField(raw: string, label: string, min: number, max: number): CronField {
  const text = raw.trim()
  if (!text) throw new Error(`${label} 不能为空`)
  const values = new Set<number>()
  let wildcard = false

  for (const part of text.split(',')) {
    if (!part) throw new Error(`${label} 含空列表项`)
    const stepSplit = part.split('/')
    if (stepSplit.length > 2) throw new Error(`${label} 步长格式非法: ${part}`)
    const base = stepSplit[0]
    const step = stepSplit.length === 2 ? parseNumber(stepSplit[1], `${label}步长`, 1, max - min + 1) : 1

    let start: number
    let end: number
    if (base === '*') {
      wildcard = true
      start = min
      end = max
    } else if (base.includes('-')) {
      const [from, to, extra] = base.split('-')
      if (extra !== undefined) throw new Error(`${label} 范围格式非法: ${part}`)
      start = parseNumber(from, label, min, max)
      end = parseNumber(to, label, min, max)
      if (start > end) throw new Error(`${label} 范围起点不能大于终点: ${part}`)
    } else {
      start = parseNumber(base, label, min, max)
      end = stepSplit.length === 2 ? max : start
    }

    for (let value = start; value <= end; value += step) {
      addCronValue(values, value, min, max)
    }
  }

  if (values.size === 0) throw new Error(`${label} 没有有效值`)
  return { values, wildcard }
}

function parseCron(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error('Cron 表达式必须是 5 段: 分 时 日 月 周')
  const minute = parseCronField(fields[0], '分钟', ...CRON_LIMITS.minute)
  const hour = parseCronField(fields[1], '小时', ...CRON_LIMITS.hour)
  const dayOfMonth = parseCronField(fields[2], '日期', ...CRON_LIMITS.dayOfMonth)
  const month = parseCronField(fields[3], '月份', ...CRON_LIMITS.month)
  const dayOfWeek = parseCronField(fields[4], '星期', ...CRON_LIMITS.dayOfWeek)

  return {
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    dayOfMonthWildcard: dayOfMonth.wildcard,
    dayOfWeekWildcard: dayOfWeek.wildcard,
  }
}

function startOfMinute(date: Date): Date {
  const next = new Date(date)
  next.setSeconds(0, 0)
  return next
}

function matchesCronDayParts(cron: ParsedCron, month: number, day: number, weekday: number): boolean {
  if (!cron.month.values.has(month)) return false

  const dayOfMonthMatch = cron.dayOfMonth.values.has(day)
  const dayOfWeekMatch = cron.dayOfWeek.values.has(weekday)
  // Vixie cron: when both day fields are restricted, either one matching is enough.
  if (!cron.dayOfMonthWildcard && !cron.dayOfWeekWildcard) {
    return dayOfMonthMatch || dayOfWeekMatch
  }
  return dayOfMonthMatch && dayOfWeekMatch
}

function matchesCronDay(cron: ParsedCron, date: Date): boolean {
  return matchesCronDayParts(cron, date.getMonth() + 1, date.getDate(), date.getDay())
}

function nextCronExecution(expression: string, after: Date): Date | null {
  const cron = parseCron(expression)
  const candidate = startOfMinute(after)
  candidate.setMinutes(candidate.getMinutes() + 1)

  for (let offset = 0; offset <= MAX_CRON_SEARCH_DAYS; offset++) {
    const day = new Date(candidate)
    day.setDate(candidate.getDate() + offset)

    if (!matchesCronDay(cron, day)) continue

    const minHour = offset === 0 ? candidate.getHours() * 60 + candidate.getMinutes() : 0
    for (const hour of [...cron.hour.values].sort((a, b) => a - b)) {
      for (const minute of [...cron.minute.values].sort((a, b) => a - b)) {
        if (hour * 60 + minute < minHour) continue
        const result = new Date(day)
        result.setHours(hour, minute, 0, 0)
        if (result.getTime() > after.getTime()) return result
      }
    }
  }

  return null
}

function parseTime(value: string): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) throw new Error('时间格式必须是 HH:mm')
  const hours = parseNumber(match[1], '小时', 0, 23)
  const minutes = parseNumber(match[2], '分钟', 0, 59)
  return [hours, minutes]
}

function parseWeekly(value: string): { day: number; hours: number; minutes: number } {
  const [dayText, timeText, extra] = value.split(',')
  if (extra !== undefined || !dayText || !timeText) throw new Error('每周格式必须是 星期,HH:mm')
  const day = parseNumber(dayText.trim(), '星期', 0, 7)
  const [hours, minutes] = parseTime(timeText.trim())
  return { day: day === 7 ? 0 : day, hours, minutes }
}

function parseMonthly(value: string): { day: number; hours: number; minutes: number } {
  const [dayText, timeText, extra] = value.split(',')
  if (extra !== undefined || !dayText || !timeText) throw new Error('每月格式必须是 日期,HH:mm')
  const day = parseNumber(dayText.trim(), '日期', 1, 31)
  const [hours, minutes] = parseTime(timeText.trim())
  return { day, hours, minutes }
}

// ==================== 【inc-91】IANA 时区支持 ====================

const timeZoneFormatterCache = new Map<string, Intl.DateTimeFormat>()

function timeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = timeZoneFormatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    timeZoneFormatterCache.set(timeZone, formatter)
  }
  return formatter
}

interface WallParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

/** instant 在给定时区的墙钟分量（en-US + hourCycle h23 规避 24 点边界）。 */
function wallPartsOf(instant: Date, timeZone: string): WallParts {
  const parts = timeZoneFormatter(timeZone).formatToParts(instant)
  const get = (type: string): number => Number(parts.find(part => part.type === type)?.value)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  }
}

/** 时区在 instantMs 处的偏移：墙钟按 UTC 看待后减去 instant 本身（如 Asia/Shanghai = +8h）。 */
function zoneOffsetMs(instantMs: number, timeZone: string): number {
  const wall = wallPartsOf(new Date(instantMs), timeZone)
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - instantMs
}

/** IANA 时区有效性（以 Intl 支持为准）。 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/**
 * 墙钟分量 → 时刻：定点迭代消化 DST 偏移漂移，再往返校验。
 * 墙钟时间出现两次（秋退）返回第一次；不存在（春进）返回 null（调用方跳过）。
 */
function wallToInstant(wall: WallParts, timeZone: string): Date | null {
  const wallAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute)
  let instant = wallAsUtc - zoneOffsetMs(wallAsUtc, timeZone)
  for (let i = 0; i < 3; i++) {
    const next = wallAsUtc - zoneOffsetMs(instant, timeZone)
    if (next === instant) break
    instant = next
  }
  const back = wallPartsOf(new Date(instant), timeZone)
  if (
    back.year !== wall.year || back.month !== wall.month || back.day !== wall.day ||
    back.hour !== wall.hour || back.minute !== wall.minute
  ) {
    return null
  }
  return new Date(instant)
}

/** 从 after 在目标时区的墙钟日期起推进 dayOffset 天（墙钟分量的 UTC 算术等价墙历法推进）。 */
function wallDayFrom(after: Date, timeZone: string, dayOffset: number): WallParts {
  const base = wallPartsOf(after, timeZone)
  const stepped = new Date(Date.UTC(base.year, base.month - 1, base.day + dayOffset))
  return {
    year: stepped.getUTCFullYear(),
    month: stepped.getUTCMonth() + 1,
    day: stepped.getUTCDate(),
    hour: 0,
    minute: 0,
  }
}

function weekdayOfWallDay(parts: WallParts): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
}

/**
 * daily/weekly/monthly/cron 在目标时区的下一次执行：候选生成在墙钟空间完成，
 * 最后一步才把墙钟时间换算为时刻（不存在的墙钟时间自然跳过）。严格晚于 after。
 */
function calculateNextRunInZone(definition: ScheduleDefinition, after: Date, timeZone: string): Date | null {
  const afterMs = after.getTime()

  switch (definition.scheduleType) {
    case 'daily': {
      const [hours, minutes] = parseTime(definition.scheduleValue)
      // 从今天起依次尝试：今天的墙钟时间已过或不存在（极端 DST）时自动滚动到下一天。
      for (let dayOffset = 0; dayOffset <= 3; dayOffset++) {
        const wall = wallDayFrom(after, timeZone, dayOffset)
        wall.hour = hours
        wall.minute = minutes
        const next = wallToInstant(wall, timeZone)
        if (next && next.getTime() > afterMs) return next
      }
      return null
    }

    case 'weekly': {
      const { day, hours, minutes } = parseWeekly(definition.scheduleValue)
      // 最多尝试两周：命中星期的墙钟时间不存在（极端 DST）时跳到下一周。
      for (let dayOffset = 0; dayOffset <= 13; dayOffset++) {
        const wall = wallDayFrom(after, timeZone, dayOffset)
        if (weekdayOfWallDay(wall) !== day) continue
        wall.hour = hours
        wall.minute = minutes
        const next = wallToInstant(wall, timeZone)
        if (next && next.getTime() > afterMs) return next
      }
      return null
    }

    case 'monthly': {
      const { day, hours, minutes } = parseMonthly(definition.scheduleValue)
      const base = wallPartsOf(after, timeZone)
      for (let offset = 0; offset <= 24; offset++) {
        const stepped = new Date(Date.UTC(base.year, base.month - 1 + offset, 1))
        const year = stepped.getUTCFullYear()
        const month = stepped.getUTCMonth() + 1
        // 2 月 30 日等不存在日期会滚动到下一月，必须跳过而不是提前执行。
        const probe = new Date(Date.UTC(year, month - 1, day))
        if (probe.getUTCMonth() !== month - 1) continue
        const next = wallToInstant({ year, month, day, hour: hours, minute: minutes }, timeZone)
        if (next && next.getTime() > afterMs) return next
      }
      return null
    }

    case 'cron': {
      const cron = parseCron(definition.scheduleValue)
      const hoursList = [...cron.hour.values].sort((a, b) => a - b)
      const minutesList = [...cron.minute.values].sort((a, b) => a - b)
      for (let dayOffset = 0; dayOffset <= MAX_CRON_SEARCH_DAYS; dayOffset++) {
        const wall = wallDayFrom(after, timeZone, dayOffset)
        if (!matchesCronDayParts(cron, wall.month, wall.day, weekdayOfWallDay(wall))) continue
        for (const hour of hoursList) {
          for (const minute of minutesList) {
            const next = wallToInstant({ ...wall, hour, minute }, timeZone)
            if (next && next.getTime() > afterMs) return next
          }
        }
      }
      return null
    }

    default:
      // once 不进入时区路径（绝对时间）；此分支不可达，保留以保证穷尽。
      return null
  }
}

/**
 * 返回严格晚于 after 的下一次执行时间。无效定义会抛错；没有下一次时返回 null。
 * 【inc-91】携带 timezone 时先校验 IANA 有效性；daily/weekly/monthly/cron 按该时区墙钟计算，
 * once 仍为绝对时间（文档化口径）。
 */
export function calculateNextRun(definition: ScheduleDefinition, after: Date = new Date()): Date | null {
  const nowMs = after.getTime()

  const timeZone = definition.timezone?.trim()
  if (timeZone) {
    if (!isValidTimeZone(timeZone)) throw new Error(`无效时区: ${definition.timezone}`)
    if (definition.scheduleType !== 'once') {
      return calculateNextRunInZone(definition, after, timeZone)
    }
  }

  switch (definition.scheduleType) {
    case 'once': {
      const target = new Date(definition.scheduleValue)
      if (Number.isNaN(target.getTime())) throw new Error('执行时间格式非法')
      return target.getTime() > nowMs ? target : null
    }

    case 'daily': {
      const [hours, minutes] = parseTime(definition.scheduleValue)
      const next = new Date(after)
      next.setHours(hours, minutes, 0, 0)
      if (next.getTime() <= nowMs) next.setDate(next.getDate() + 1)
      return next
    }

    case 'weekly': {
      const { day, hours, minutes } = parseWeekly(definition.scheduleValue)
      const next = new Date(after)
      next.setHours(hours, minutes, 0, 0)
      let delta = (day - next.getDay() + 7) % 7
      if (delta === 0 && next.getTime() <= nowMs) delta = 7
      next.setDate(next.getDate() + delta)
      return next
    }

    case 'monthly': {
      const { day, hours, minutes } = parseMonthly(definition.scheduleValue)
      for (let offset = 0; offset <= 24; offset++) {
        const next = new Date(
          after.getFullYear(),
          after.getMonth() + offset,
          day,
          hours,
          minutes,
          0,
          0,
        )
        // 2 月 30 日等不存在日期会滚动到下一月，必须跳过而不是提前执行。
        if (next.getDate() !== day || next.getTime() <= nowMs) continue
        return next
      }
      return null
    }

    case 'cron':
      return nextCronExecution(definition.scheduleValue, after)
  }
}

export function validateSchedule(definition: ScheduleDefinition): string | null {
  try {
    calculateNextRun(definition, new Date(0))
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function millisecondsUntilNextRun(
  definition: ScheduleDefinition,
  now: Date = new Date(),
): number | null {
  const next = calculateNextRun(definition, now)
  return next ? Math.max(0, next.getTime() - now.getTime()) : null
}

export { DAY_MS }
