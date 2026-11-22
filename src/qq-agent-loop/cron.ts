// Luma · 最小 cron 解析器（分钟级，5 段：分 时 日 月 周）。
//
// 只支持调试需要的语法：*、数字、a-b、*/n、a-b/n、逗号列表；周 0-6（周日=0，也接受 7）。
// 时区按固定偏移换算：中国无夏令时，取一次偏移即可；对 DST 时区会在找到候选后再校正一次。

/** 默认时区（与宿主运行环境一致）。 */
export const DEFAULT_TIMEZONE = 'Asia/Shanghai'

/** 一分钟的毫秒数。 */
const MINUTE = 60_000

/** 最多向后找多少天（覆盖闰年 2 月 29 日等稀疏条件）。 */
const MAX_LOOKAHEAD_DAYS = 366 * 5

/** 解析后的 cron 表达式（各字段都是取值集合）。 */
export interface CronSpec {
  /** 分钟（0-59）。 */
  minutes: Set<number>
  /** 小时（0-23）。 */
  hours: Set<number>
  /** 日（1-31）。 */
  days: Set<number>
  /** 月（1-12）。 */
  months: Set<number>
  /** 周（0-6，周日=0）。 */
  weekdays: Set<number>
  /** 日字段是否被限制（不是 *）。 */
  dayRestricted: boolean
  /** 周字段是否被限制（不是 *）。 */
  weekdayRestricted: boolean
}

/**
 * 解析 5 段 cron 表达式。
 * @param expression 形如 "*\/5 9-18 * * 1-5"。
 * @returns 解析结果；语法不合法返回 null。
 */
export function parseCron(expression: string): CronSpec | null {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const [minuteText, hourText, dayText, monthText, weekdayText] = fields
  if (!minuteText || !hourText || !dayText || !monthText || !weekdayText) return null

  const minutes = parseField(minuteText, 0, 59)
  const hours = parseField(hourText, 0, 23)
  const days = parseField(dayText, 1, 31)
  const months = parseField(monthText, 1, 12)
  const rawWeekdays = parseField(weekdayText, 0, 7)
  if (!minutes || !hours || !days || !months || !rawWeekdays) return null

  const weekdays = new Set<number>()
  for (const value of rawWeekdays) weekdays.add(value === 7 ? 0 : value)

  return {
    minutes,
    hours,
    days,
    months,
    weekdays,
    dayRestricted: dayText !== '*',
    weekdayRestricted: weekdayText !== '*',
  }
}

/**
 * 解析单个字段为取值集合。
 * @param text 字段原文，例如 "1-5/2,9"。
 * @param min 允许的最小值。
 * @param max 允许的最大值。
 * @returns 取值集合；越界或语法错误返回 null。
 */
function parseField(text: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    if (part === '') return null
    const segments = part.split('/')
    if (segments.length > 2) return null
    const rangeText = segments[0] ?? ''
    const stepText = segments[1]
    if (stepText !== undefined && !/^\d+$/.test(stepText)) return null
    const step = stepText === undefined ? 1 : Number(stepText)
    if (step <= 0) return null

    let start: number
    let end: number
    if (rangeText === '*') {
      start = min
      end = max
    } else if (rangeText.includes('-')) {
      const bounds = rangeText.split('-')
      if (bounds.length !== 2) return null
      const left = bounds[0] ?? ''
      const right = bounds[1] ?? ''
      if (!isDigits(left) || !isDigits(right)) return null
      start = Number(left)
      end = Number(right)
    } else if (isDigits(rangeText)) {
      start = Number(rangeText)
      // "5/2" 表示从 5 开始按步长走到上界
      end = stepText === undefined ? start : max
    } else {
      return null
    }

    if (start < min || end > max || end < start) return null
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return values.size > 0 ? values : null
}

/**
 * 判断一段文本是否全为数字。
 * @param text 待判断文本。
 * @returns 非空且全为数字时为 true。
 */
function isDigits(text: string): boolean {
  return text !== '' && /^\d+$/.test(text)
}

/**
 * 计算 cron 表达式在 from 之后的下一次触发时间。
 * @param expression 5 段 cron 表达式。
 * @param from 起始时间戳（ms），返回值严格大于它。
 * @param timezone IANA 时区，默认 Asia/Shanghai。
 * @returns 下一次触发时间（ms）；表达式非法或 5 年内无解时返回 null。
 */
export function nextCronRun(expression: string, from: number, timezone = DEFAULT_TIMEZONE): number | null {
  const spec = parseCron(expression)
  if (!spec) return null

  const offset = zoneOffsetMs(timezone, from)
  // cursor 是「墙上时间」的毫秒值：用 UTC 存取器读出来就是目标时区的年月日时分。
  let cursor = Math.floor((from + offset) / MINUTE) * MINUTE + MINUTE
  const deadline = cursor + MAX_LOOKAHEAD_DAYS * 24 * 60 * MINUTE

  while (cursor <= deadline) {
    const date = new Date(cursor)
    const month = date.getUTCMonth() + 1
    if (!spec.months.has(month)) {
      // 整月不匹配：直接跳到下个月 1 号 0 点
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0)
      continue
    }

    const day = date.getUTCDate()
    const dayMatch = spec.days.has(day)
    const weekdayMatch = spec.weekdays.has(date.getUTCDay())
    const dayOk = spec.dayRestricted && spec.weekdayRestricted ? dayMatch || weekdayMatch : dayMatch && weekdayMatch
    if (!dayOk) {
      // 整天不匹配：直接跳到第二天 0 点
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), day + 1, 0, 0)
      continue
    }

    if (!spec.hours.has(date.getUTCHours())) {
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), day, date.getUTCHours() + 1, 0)
      continue
    }

    if (!spec.minutes.has(date.getUTCMinutes())) {
      cursor += MINUTE
      continue
    }

    // 找到候选：从墙上时间换回真实时间戳（DST 时区按候选时刻再校正一次偏移）
    const candidate = cursor - zoneOffsetMs(timezone, cursor - offset)
    if (candidate > from) return candidate
    cursor += MINUTE
  }

  return null
}

/** 时区格式化器缓存（Intl 构造较贵）。 */
const offsetFormatters = new Map<string, Intl.DateTimeFormat>()

/**
 * 判断时区名是否可用。
 * @param timezone IANA 时区名。
 * @returns 可用返回 true。
 */
export function isValidTimeZone(timezone: string): boolean {
  try {
    formatterFor(timezone)
    return true
  } catch {
    return false
  }
}

/**
 * 取某时区在某一时刻相对 UTC 的偏移（毫秒）。
 * @param timezone IANA 时区名。
 * @param at 时间戳（ms）。
 * @returns 偏移毫秒数（东八区为 +8h）。
 */
export function zoneOffsetMs(timezone: string, at: number): number {
  const parts = formatterFor(timezone).formatToParts(at)
  let year = 1970
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let second = 0
  for (const part of parts) {
    const value = Number(part.value)
    if (part.type === 'year') year = value
    else if (part.type === 'month') month = value
    else if (part.type === 'day') day = value
    else if (part.type === 'hour') hour = value
    else if (part.type === 'minute') minute = value
    else if (part.type === 'second') second = value
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  return wall - Math.floor(at / 1000) * 1000
}

/**
 * 取（或创建）某时区的格式化器。
 * @param timezone IANA 时区名。
 * @returns Intl 格式化器；非法时区会抛 RangeError。
 */
function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = offsetFormatters.get(timezone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    offsetFormatters.set(timezone, formatter)
  }
  return formatter
}

/**
 * 把时间戳格式化成目标时区的 yyyy-MM-dd HH:mm（给提示词与工具回显用）。
 * @param ts 时间戳（ms）。
 * @param timezone IANA 时区，默认 Asia/Shanghai。
 * @returns 可读的本地时间。
 */
export function formatZoned(ts: number, timezone = DEFAULT_TIMEZONE): string {
  const date = new Date(ts + zoneOffsetMs(timezone, ts))
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

/**
 * 补两位。
 * @param value 数字。
 * @returns 两位字符串。
 */
function pad(value: number): string {
  return String(value).padStart(2, '0')
}
