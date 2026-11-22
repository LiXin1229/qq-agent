// Luma · 日志：按天写文件 + 内存环形缓冲给面板看。所有文本先脱敏。
//
// 为什么不直接 console.log：宿主跑在 DSH 的 Node 进程里，面板要能看到「刚才发生了什么」，
// 所以必须留一份在内存里，由 /luma/api/logs 读出来。

import { appendFileSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

import { dataDir, ensureDir } from './store.js'
import { redact } from './redact.js'

/** 日志级别（数值越大越严重，面板按级别过滤时用）。 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** 一条日志：面板原样展示，不再解析。 */
export interface LogEntry {
  /** 毫秒时间戳。 */
  t: number
  /** 已格式化的 HH:mm:ss。 */
  time: string
  level: LogLevel
  /** 来源标签：core / onebot / snowluma。 */
  area: string
  /** 已脱敏的正文。 */
  text: string
}

/** 面向某个区域的日志出口（logger.child(...) 的返回值）。 */
export interface LogSink {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

/** 日志器：负责写文件、留缓冲、转发给 DSH 自己的 logger。 */
export interface Logger {
  /** 取一个带区域标签的日志出口。 */
  child(area: string): LogSink
  /** 取最近的若干条（新的在后）。 */
  recent(limit?: number): LogEntry[]
  /** 清空内存缓冲和日志文件（调试用「清空插件数据」）。 */
  clear(): void
}

/** DSH 宿主 logger 的最小形态（没有也不影响插件日志）。 */
export interface DshLoggerHost {
  logger?: {
    info?(message: string): void
    warn?(message: string): void
    error?(message: string): void
  }
}

/** 内存里保留多少条给面板。 */
const RING_SIZE = 500
const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error']

/**
 * 把任意参数拼成一行文本：Error 取 message，对象走 JSON。
 * @param value 单个参数。
 * @returns 可直接写进日志的字符串。
 */
function format(value: unknown): string {
  if (value instanceof Error) return value.message
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * 创建日志器。
 * @param options.dsh DSH 宿主上下文（有 logger 就同步转一份过去，方便在 DSH 终端里看）。
 * @param options.retainDays 日志文件保留天数，超期在下次写日志时清理。
 * @returns 日志器。
 */
export function createLogger(options: { dsh?: DshLoggerHost; retainDays?: number } = {}): Logger {
  const retainDays = options.retainDays ?? 14
  const ring: LogEntry[] = []
  let lastCleanup = 0

  /**
   * 删掉超过保留天数的日志文件（最多 6 小时做一次）。
   * @returns 无。
   */
  function cleanup(): void {
    const now = Date.now()
    if (now - lastCleanup < 6 * 3600_000) return
    lastCleanup = now
    const dir = ensureDir(dataDir('logs'))
    try {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (now - statSync(path).mtimeMs > retainDays * 86400_000) unlinkSync(path)
      }
    } catch {
      // 清理失败不影响写日志
    }
  }

  /**
   * 写一条日志：脱敏 → 进环形缓冲 → 追加文件 → 转给 DSH。
   * @param level 级别。
   * @param area 区域标签。
   * @param message 未脱敏的正文。
   * @returns 写入的那条记录。
   */
  function write(level: LogLevel, area: string, message: string): LogEntry {
    const text = redact(message)
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
    const entry: LogEntry = { t: now.getTime(), time, level, area, text }
    ring.push(entry)
    if (ring.length > RING_SIZE) ring.shift()
    try {
      appendFileSync(
        join(ensureDir(dataDir('logs')), `luma-${day}.log`),
        `${day} ${time} [${level}] [${area}] ${text}\n`,
        'utf8',
      )
    } catch {
      // 磁盘满 / 权限不足时只留内存里的
    }
    try {
      const host = options.dsh?.logger
      const line = `luma[${area}]: ${text}`
      if (level === 'error') host?.error?.(line)
      else if (level === 'warn') host?.warn?.(line)
      else if (level === 'info') host?.info?.(line)
    } catch {
      // DSH logger 形状变了也不影响本插件日志
    }
    cleanup()
    return entry
  }

  return {
    child(area: string): LogSink {
      const sink = {} as LogSink
      for (const level of LEVELS) {
        sink[level] = (...args: unknown[]): void => {
          write(level, area, args.map(format).join(' '))
        }
      }
      return sink
    },
    recent(limit = 200): LogEntry[] {
      return ring.slice(-limit)
    },
    clear(): void {
      ring.length = 0
      try {
        rmSync(dataDir('logs'), { recursive: true, force: true })
      } catch {
        // 删不掉就留着，不影响配置重置
      }
    },
  }
}
