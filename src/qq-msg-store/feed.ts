// Luma · feed 存储：授权会话的全量事件，按天分片 append-only（本层不依赖 DSH / OneBot）
//
// 设计见《QQ 消息接收与存储机制》§三：
//   - 一行一条 JSON，落在 <dataDir>/feed/YYYY-MM-DD.jsonl，按写入时刻分片；
//   - 落盘顺序是到达顺序，读取端一律按 at 排序（回补会插入更早的消息）；
//   - 幂等 key = chatId + '#' + (mid || seq || sha1(at|uid|text))，回补与实时流必然重叠；
//   - 内存缓冲批量写（200ms 或 50 条），flush 责任交给宿主生命周期，不挂 process.on('exit')；
//   - 启动时给「没有换行结尾」的分片补一个 '\n'，避免崩溃留下的半行吞掉重启后的第一条记录；
//   - 单进程写假设：多实例会撞幂等索引，本层不做分布式。

import { createHash } from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { LogSink } from '../core/logger.js'
import type { FeedRecord } from './types.js'

/** 日分片文件名：feed/YYYY-MM-DD.jsonl。 */
const SHARD_PATTERN = /^\d{4}-\d{2}-\d{2}\.jsonl$/

/** 启动时重建幂等索引回放的最近天数。 */
const INDEX_DAYS = 2

/** 读取时筛选用的一组条件（全部可选，都给就是交集）。 */
export interface ReadOptions {
  /** 只读取该发送者的消息。 */
  uid?: string
  /** 只读取这些消息 ID 对应的记录。 */
  mids?: ReadonlySet<string>
  /** 起始事件时间（含）。 */
  fromAt?: number
  /** 结束事件时间（含）。 */
  toAt?: number
  /** 只取按 at 升序后的最后 limit 条（即「最近 N 条」）。 */
  limit?: number
}

/** feed 出口：写入、读取、撤回墓碑、刷盘。 */
export interface Feed {
  /** 实时路径：去重后进缓冲，返回新增条数（幂等命中不计）。 */
  append(recs: FeedRecord[]): number
  /** 回补路径：同上，语义上强调「已经有就跳过」。 */
  appendIfAbsent(recs: FeedRecord[]): number
  /** 按会话读取：只按 chatId 过滤，输出一律按 at 升序。 */
  read(chatId: string, opts?: ReadOptions): FeedRecord[]
  /** 返回各会话已保存记录的最新消息时间，含待刷盘记录。 */
  latestMessageTimes(): ReadonlyMap<string, number>
  /** 撤回墓碑：把该会话该 mid 的行改成 recalled:true，原文保留；找不到返回 false。 */
  markRecalled(chatId: string, mid: string): boolean
  /** 按会话清除：重写日分片剔除该会话的行（先写临时文件再改名），返回删除条数。 */
  removeChat(chatId: string): Promise<number>
  /** 把缓冲全部落盘（并发调用自动排队，等的是队列尾）。 */
  flush(): Promise<void>
  /** 运行时体检数字：读取遇到的坏行数、未落盘条数、日分片个数。 */
  stats(): { badLines: number; buffered: number; files: number }
  /** 停定时器并强制 flush，之后不再写盘。 */
  close(): Promise<void>
}

/** 打开 feed 需要的依赖。 */
export interface OpenFeedOptions {
  /** 插件数据根目录；日分片实际落在 <dataDir>/feed/ 下。 */
  dataDir: string
  /** 取当前时刻，默认 Date.now；测试注入假时钟（分片日期、保留期都靠它）。 */
  now?: () => number
  /** 定时刷盘间隔（ms），默认 200。 */
  flushIntervalMs?: number
  /** 缓冲到多少条立即刷盘，默认 50。 */
  flushThreshold?: number
  /** 日分片保留天数，默认 30；超期在启动和跨天时删除。 */
  retentionDays?: number
  /** 日志出口：刷盘失败、清理失败时告警。 */
  log?: LogSink
}

/** 缓冲里的一条：带上写入当天，保证跨天 flush 仍能分到正确分片。 */
interface Pending {
  rec: FeedRecord
  day: string
}

/**
 * 幂等键：chatId + '#' + (mid || seq || sha1(at|uid|text))。
 * 三级回退保证「mid 缺失退 seq，两者都缺失退内容哈希」。
 * @param rec feed 记录。
 * @returns 幂等键。
 */
export function idempotencyKey(rec: FeedRecord): string {
  const id =
    rec.mid ||
    (rec.seq !== null ? String(rec.seq) : createHash('sha1').update(`${rec.at}|${rec.uid}|${rec.text}`).digest('hex'))
  return `${rec.chatId}#${id}`
}

/**
 * 把毫秒时间戳格式化成本地日期（yyyy-MM-dd），分片文件名用。
 * @param ts 毫秒时间戳。
 * @returns 本地日期字符串。
 */
function dayKey(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * 解析一行 JSONL；空行返回 null 且不算坏行，结构不对返回 null 且算坏行。
 * @param line 一行原文。
 * @returns 记录或 null。
 */
function parseLine(line: string): FeedRecord | null {
  if (line.trim() === '') return null
  try {
    const value = JSON.parse(line) as FeedRecord
    if (value && typeof value.chatId === 'string' && typeof value.at === 'number') return value
  } catch {
    // 半行写入是崩溃后的正常现象，交给调用方计数
  }
  return null
}

function recordLatestMessageTime(times: Map<string, number>, chatId: string, at: number): void {
  if (Number.isFinite(at) && at > (times.get(chatId) ?? -Infinity)) times.set(chatId, at)
}

/**
 * 打开 feed：确保目录存在、清理超期分片、重放最近两天重建幂等索引。
 * @param options 见 OpenFeedOptions。
 * @returns feed 出口。
 */
export function openFeed(options: OpenFeedOptions): Feed {
  const now = options.now ?? Date.now
  const flushIntervalMs = options.flushIntervalMs ?? 200
  const flushThreshold = options.flushThreshold ?? 50
  const retentionDays = Math.max(1, options.retentionDays ?? 30)
  const log = options.log
  const feedDir = join(options.dataDir, 'feed')
  mkdirSync(feedDir, { recursive: true })

  /** 幂等索引：只保留最近两天的 key，启动时重放重建。 */
  const index = new Set<string>()
  /** 待写缓冲。 */
  const buffer: Pending[] = []
  /** 正在写入磁盘的一批（读取时要合并，避免刚 flush 就「消失」）。 */
  const inflight: FeedRecord[] = []
  /** 已读分片的时间摘要，追加或清除消息后重新计算对应分片。 */
  const shardMessageTimes = new Map<string, ReadonlyMap<string, number>>()
  /** 读取时遇到的坏行（file#line 去重，重复 read 不重复计数）。 */
  const badKeys = new Set<string>()
  /** 写入途中被撤回的记录，等这批写完再补墓碑。 */
  const pendingRecall = new Map<string, { chatId: string; mid: string }>()
  /** 写盘队列：所有批次串行执行，保证落盘顺序。 */
  let writing: Promise<void> = Promise.resolve()
  /** 定时刷盘句柄。 */
  let timer: ReturnType<typeof setTimeout> | null = null
  let closed = false

  /**
   * 列出当前所有日分片文件名（升序 = 时间升序）。
   * @returns 文件名数组。
   */
  function shardNames(): string[] {
    try {
      return readdirSync(feedDir)
        .filter((name) => SHARD_PATTERN.test(name))
        .sort()
    } catch {
      return []
    }
  }

  /**
   * 读一个日分片的全部行（读不到就当空文件）。
   * @param name 分片文件名。
   * @returns 行数组。
   */
  function readShard(name: string): string[] {
    try {
      return readFileSync(join(feedDir, name), 'utf8').split('\n')
    } catch {
      return []
    }
  }

  /**
   * 保证分片以换行结尾：崩溃可能留下没有换行的半行，重启后新记录会直接粘在它后面，
   * 连带把重启后的第一条也变成坏行而永久丢失。这里只补一个 '\n'，不改动任何已有内容。
   * @param name 分片文件名。
   * @returns 无。
   */
  function ensureTrailingNewline(name: string): void {
    const path = join(feedDir, name)
    let fd: number | null = null
    try {
      const size = statSync(path).size
      if (size === 0) return
      fd = openSync(path, 'r+')
      const last = Buffer.alloc(1)
      readSync(fd, last, 0, 1, size - 1)
      if (last[0] === 0x0a) return
      writeSync(fd, '\n', size)
      log?.warn(`feed 分片 ${name} 末尾缺换行（疑似崩溃半行），已补换行隔离，读取时会跳过该行`)
    } catch (err) {
      log?.warn(`feed 分片补换行失败：${name} ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }

  /**
   * 删除超过保留期的日分片。
   * @returns 无。
   */
  function cleanup(): void {
    const keep = new Set<string>()
    for (let i = 0; i < retentionDays; i += 1) keep.add(dayKey(now() - i * 86_400_000))
    for (const name of shardNames()) {
      if (keep.has(name.slice(0, 10))) continue
      try {
        unlinkSync(join(feedDir, name))
      } catch {
        log?.warn(`feed 分片删除失败，保留：${name}`)
      }
    }
  }

  /**
   * 重放最近两天的分片，重建幂等索引（坏行跳过，不告警刷屏）。
   * @returns 无。
   */
  function rebuildIndex(): void {
    const recent = new Set<string>()
    for (let i = 0; i < INDEX_DAYS; i += 1) recent.add(dayKey(now() - i * 86_400_000))
    for (const name of shardNames()) {
      if (!recent.has(name.slice(0, 10))) continue
      for (const line of readShard(name)) {
        const rec = parseLine(line)
        if (rec) index.add(idempotencyKey(rec))
      }
    }
  }

  /**
   * 在日分片里找到某条消息并把 recalled 改成 true（先写临时文件再改名）。
   * @param chatId 会话 id。
   * @param mid 消息 id。
   * @returns 找到并处理返回 true。
   */
  function patchShard(chatId: string, mid: string): boolean {
    for (const name of shardNames().reverse()) {
      const path = join(feedDir, name)
      let text: string
      try {
        text = readFileSync(path, 'utf8')
      } catch {
        continue
      }
      const lines = text.split('\n')
      let hit = false
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        if (line === undefined || !line.includes(mid)) continue
        const rec = parseLine(line)
        if (!rec || rec.chatId !== chatId || rec.mid !== mid) continue
        if (rec.recalled) return true
        lines[i] = JSON.stringify({ ...rec, recalled: true })
        hit = true
      }
      if (!hit) continue
      try {
        const tmp = `${path}.tmp-${process.pid}`
        writeFileSync(tmp, lines.join('\n'), 'utf8')
        renameSync(tmp, path)
        return true
      } catch (err) {
        log?.warn(`feed 撤回墓碑写入失败：${name} ${err instanceof Error ? err.message : String(err)}`)
        return false
      }
    }
    return false
  }

  /**
   * 停掉定时器（刷盘前先停，避免重复触发）。
   * @returns 无。
   */
  function clearTimer(): void {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  /**
   * 安排一次定时刷盘（已有定时器就不重复安排）。
   * @returns 无。
   */
  function scheduleFlush(): void {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, flushIntervalMs)
    timer.unref?.()
  }

  /**
   * 开一个写批次：同步把缓冲挪到 inflight，再排进串行写的队列。
   * 同步挪走的好处是 stats().buffered 立刻归零，测试与面板都不用等 IO。
   * @returns 排队尾的 promise。
   */
  function startBatch(): Promise<void> {
    clearTimer()
    if (buffer.length === 0) return writing
    const batch = buffer.splice(0, buffer.length)
    for (const item of batch) inflight.push(item.rec)

    const byDay = new Map<string, string[]>()
    for (const { rec, day } of batch) {
      const line = JSON.stringify(rec)
      const lines = byDay.get(day)
      if (lines === undefined) byDay.set(day, [line])
      else lines.push(line)
    }

    /** 一批写完（成功或失败）都要把它从 inflight 摘掉。 */
    const settle = (): void => {
      for (const { rec } of batch) {
        const at = inflight.indexOf(rec)
        if (at >= 0) inflight.splice(at, 1)
      }
    }

    /** 真正写盘：按天追加；失败则把这一批放回缓冲等下次。 */
    const write = async (): Promise<void> => {
      try {
        for (const [day, lines] of byDay) {
          const name = `${day}.jsonl`
          await appendFile(join(feedDir, name), lines.map((line) => `${line}\n`).join(''), 'utf8')
            .finally(() => shardMessageTimes.delete(name))
        }
        if (pendingRecall.size > 0) {
          for (const { chatId, mid } of pendingRecall.values()) patchShard(chatId, mid)
          pendingRecall.clear()
        }
      } catch (err) {
        buffer.unshift(...batch)
        log?.warn(`feed 写盘失败，${batch.length} 条放回缓冲：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        settle()
      }
    }

    writing = writing.then(write, write)
    return writing
  }

  /**
   * 刷盘：把当前缓冲全部交给写队列，并等队列跑完。
   * @returns 队列尾的 promise。
   */
  async function flush(): Promise<void> {
    const tail = startBatch()
    await tail
  }

  /**
   * 写入一批记录：按幂等键去重后进缓冲，达到阈值立即开批次。
   * @param recs 待写记录。
   * @returns 真正新增的条数。
   */
  function push(recs: FeedRecord[]): number {
    let added = 0
    for (const rec of recs) {
      const key = idempotencyKey(rec)
      if (index.has(key)) continue
      index.add(key)
      buffer.push({ rec, day: dayKey(now()) })
      added += 1
    }
    if (added === 0) return 0
    if (buffer.length >= flushThreshold) void startBatch()
    else scheduleFlush()
    return added
  }

  // 启动顺序：先清超期分片，再给残留的坏尾巴补换行，最后重建索引（避免把马上要删的分片读进内存）。
  cleanup()
  for (const name of shardNames()) ensureTrailingNewline(name)
  rebuildIndex()

  return {
    append(recs: FeedRecord[]): number {
      return push(recs)
    },

    appendIfAbsent(recs: FeedRecord[]): number {
      return push(recs)
    },

    read(chatId: string, opts: ReadOptions = {}): FeedRecord[] {
      const seen = new Set<string>()
      const out: FeedRecord[] = []

      /** 合流用：条件命中且没重复才收进结果。 */
      const take = (rec: FeedRecord): void => {
        if (rec.chatId !== chatId) return
        if (opts.uid !== undefined && rec.uid !== opts.uid) return
        if (opts.mids && (!rec.mid || !opts.mids.has(rec.mid))) return
        if (opts.fromAt !== undefined && rec.at < opts.fromAt) return
        if (opts.toAt !== undefined && rec.at > opts.toAt) return
        const key = idempotencyKey(rec)
        if (seen.has(key)) return
        seen.add(key)
        out.push(rec)
      }

      for (const name of shardNames()) {
        const lines = readShard(name)
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]
          if (line === undefined || line.trim() === '') continue
          const rec = parseLine(line)
          if (rec === null) {
            badKeys.add(`${name}:${i}`)
            continue
          }
          take(rec)
        }
      }
      for (const rec of inflight) take(rec)
      for (const item of buffer) take(item.rec)

      out.sort((a, b) => a.at - b.at)
      return opts.limit !== undefined && out.length > opts.limit ? out.slice(-opts.limit) : out
    },

    latestMessageTimes(): ReadonlyMap<string, number> {
      const times = new Map<string, number>()
      for (const name of shardNames()) {
        let shardTimes = shardMessageTimes.get(name)
        if (shardTimes === undefined) {
          const lines = readShard(name)
          const latest = new Map<string, number>()
          for (const line of lines) {
            const rec = parseLine(line)
            if (rec) recordLatestMessageTime(latest, rec.chatId, rec.at)
          }
          shardTimes = latest
          if (lines.length > 0) shardMessageTimes.set(name, shardTimes)
        }
        for (const [chatId, at] of shardTimes) recordLatestMessageTime(times, chatId, at)
      }
      for (const { chatId, at } of inflight) recordLatestMessageTime(times, chatId, at)
      for (const { rec } of buffer) recordLatestMessageTime(times, rec.chatId, rec.at)
      return times
    },

    markRecalled(chatId: string, mid: string): boolean {
      for (const rec of buffer) {
        if (rec.rec.chatId === chatId && rec.rec.mid === mid) {
          rec.rec.recalled = true
          return true
        }
      }
      for (const rec of inflight) {
        if (rec.chatId === chatId && rec.mid === mid) {
          rec.recalled = true
          pendingRecall.set(`${chatId}#${mid}`, { chatId, mid })
          return true
        }
      }
      return patchShard(chatId, mid)
    },

    async removeChat(chatId: string): Promise<number> {
      // 先等写队列排空，避免重写分片后还有旧批次把行写回来
      await flush()
      let removed = 0

      /**
       * 从内存里摘掉一条该会话的记录，并同步删掉幂等索引里的 key。
       * @param rec 记录。
       * @returns 摘掉返回 true。
       */
      const drop = (rec: FeedRecord): boolean => {
        if (rec.chatId !== chatId) return false
        index.delete(idempotencyKey(rec))
        removed += 1
        return true
      }

      for (let i = buffer.length - 1; i >= 0; i -= 1) {
        const item = buffer[i]
        if (item !== undefined && drop(item.rec)) buffer.splice(i, 1)
      }
      for (let i = inflight.length - 1; i >= 0; i -= 1) {
        const rec = inflight[i]
        if (rec !== undefined && drop(rec)) inflight.splice(i, 1)
      }

      // 逐分片重写：过滤该会话的行，先写临时文件再改名，中断不会留下半删状态
      for (const name of shardNames()) {
        const path = join(feedDir, name)
        let text: string
        try {
          text = readFileSync(path, 'utf8')
        } catch {
          continue
        }
        const lines = text.split('\n')
        const kept: string[] = []
        let hit = false
        for (const line of lines) {
          if (line.trim() === '') continue
          const rec = parseLine(line)
          if (rec !== null && rec.chatId === chatId) {
            hit = true
            index.delete(idempotencyKey(rec))
            removed += 1
            continue
          }
          kept.push(line)
        }
        if (!hit) continue
        try {
          const tmp = `${path}.tmp-${process.pid}-rm`
          writeFileSync(tmp, kept.map((line) => `${line}\n`).join(''), 'utf8')
          renameSync(tmp, path)
          shardMessageTimes.delete(name)
        } catch (err) {
          log?.warn(`feed 清除 ${chatId} 失败：${name} ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      return removed
    },

    flush,

    stats(): { badLines: number; buffered: number; files: number } {
      return { badLines: badKeys.size, buffered: buffer.length, files: shardNames().length }
    },

    async close(): Promise<void> {
      if (closed) return
      closed = true
      clearTimer()
      await flush()
    },
  }
}
