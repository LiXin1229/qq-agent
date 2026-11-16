// Luma · 游标与缺口的小读写封装（纯逻辑，不依赖 DSH / OneBot）
//
// 两个文件：
//   cursors.json  每会话一格游标，平铺成 { "group:123": { lastMid, lastSeq, lastAt } }（设计 §5.3）
//   gaps.json     补不回来的缺口数组，回答「为什么更早/某段时间没有了」（设计 §5.4）
//
// 读写口径：载入一次进内存，每次变更整体原子落盘（core/store.ts 的 writeJson）；
// 文件写坏时按空数据处理并告警，进程不崩。

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { LogSink } from '../core/logger.js'
import { readJson, writeJson } from '../core/store.js'
import type { Cursor, Gap } from './types.js'

/** 游标出口：回补 worker 只用 get / set。 */
export interface CursorStore {
  /** 读某会话的游标；没有返回 null。 */
  get(chatId: string): Cursor | null
  /** 写某会话游标并落盘。 */
  set(chatId: string, cursor: Cursor): void
  /** 删掉某会话游标并落盘；本来没有就返回 false。 */
  remove(chatId: string): boolean
  /** 列出全部游标，按 lastAt 降序（最近活跃在前，供开机回补排优先级）。 */
  list(): Array<{ chatId: string } & Cursor>
}

/** 缺口出口。 */
export interface GapStore {
  /** 追加一条缺口并落盘。 */
  record(gap: Gap): void
  /** 清空某会话的缺口并落盘，返回删掉的条数。 */
  clear(chatId: string): number
  /** 列出缺口（可按会话过滤），按 at 升序。 */
  list(chatId?: string): Gap[]
}

/** 打开游标 / 缺口存储需要的依赖。 */
export interface StoreOptions {
  /** 插件数据根目录（cursors.json / gaps.json 直接落在它下面）。 */
  dataDir: string
  /** 日志出口：文件写坏时告警。 */
  log?: LogSink
}

/** 游标文件内容：平铺的 chatId → Cursor。 */
type CursorFile = Record<string, unknown>

/** 缺口文件内容：一个数组。 */
interface GapFile {
  gaps?: unknown
}

/**
 * 把未知值收窄成有限数字，非数字返回 null。
 * @param value 原始值。
 * @returns 数字或 null。
 */
function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 把文件里的一格收窄成 Cursor，字段类型不对一律按默认值。
 * @param raw 原始值。
 * @returns 收窄后的游标。
 */
function normalizeCursor(raw: unknown): Cursor {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    lastMid: typeof src.lastMid === 'string' && src.lastMid !== '' ? src.lastMid : null,
    lastSeq: numberOrNull(src.lastSeq),
    lastAt: numberOrNull(src.lastAt) ?? 0,
  }
}

/**
 * 把文件里的一条收窄成 Gap，缺关键字段的直接丢弃（返回 null）。
 * @param raw 原始值。
 * @returns 缺口或 null。
 */
function normalizeGap(raw: unknown): Gap | null {
  if (!raw || typeof raw !== 'object') return null
  const src = raw as Record<string, unknown>
  if (typeof src.chatId !== 'string' || src.chatId === '') return null
  if (typeof src.reason !== 'string') return null
  if (typeof src.at !== 'number' || !Number.isFinite(src.at)) return null
  const bf = src.bf === 'grant' || src.bf === 'restart' || src.bf === 'reconnect' ? src.bf : 'grant'
  return {
    chatId: src.chatId,
    at: src.at,
    reason: src.reason,
    fromMid: typeof src.fromMid === 'string' ? src.fromMid : null,
    bf,
    fromAt: numberOrNull(src.fromAt),
    toAt: numberOrNull(src.toAt),
  }
}

/**
 * 打开游标存储：启动时载入 cursors.json，变更即整体落盘。
 * @param options 见 StoreOptions。
 * @returns 游标出口。
 */
export function openCursors(options: StoreOptions): CursorStore {
  const file = join(options.dataDir, 'cursors.json')
  const fallback: CursorFile = {}
  const raw = readJson<CursorFile>(file, fallback)
  if (raw === fallback && existsSync(file)) options.log?.warn(`cursors.json 读取失败，已按空游标处理：${file}`)

  /** 内存热数据：worker 每页都要 get，不碰磁盘。 */
  const table = new Map<string, Cursor>()
  for (const [chatId, value] of Object.entries(raw ?? {})) table.set(chatId, normalizeCursor(value))

  /**
   * 把内存整体写成 cursors.json（原子写）。
   * @returns 无。
   */
  function persist(): void {
    const out: Record<string, Cursor> = {}
    for (const [chatId, cursor] of table) out[chatId] = cursor
    writeJson(file, out)
  }

  return {
    get(chatId: string): Cursor | null {
      return table.get(chatId) ?? null
    },

    set(chatId: string, cursor: Cursor): void {
      table.set(chatId, normalizeCursor(cursor))
      persist()
    },

    remove(chatId: string): boolean {
      if (!table.delete(chatId)) return false
      persist()
      return true
    },

    list(): Array<{ chatId: string } & Cursor> {
      return [...table.entries()].map(([chatId, cursor]) => ({ chatId, ...cursor })).sort((a, b) => b.lastAt - a.lastAt)
    },
  }
}

/**
 * 打开缺口存储：启动时载入 gaps.json，追加即整体落盘。
 * @param options 见 StoreOptions。
 * @returns 缺口出口。
 */
export function openGaps(options: StoreOptions): GapStore {
  const file = join(options.dataDir, 'gaps.json')
  const fallback: GapFile = { gaps: [] }
  const raw = readJson<GapFile>(file, fallback)
  if (raw === fallback && existsSync(file)) options.log?.warn(`gaps.json 读取失败，已按空缺口处理：${file}`)

  /** 内存里的缺口列表（按追加顺序）。 */
  const items: Gap[] = []
  if (Array.isArray(raw?.gaps)) {
    for (const value of raw.gaps) {
      const gap = normalizeGap(value)
      if (gap) items.push(gap)
    }
  }

  /**
   * 把内存整体写成 gaps.json（原子写）。
   * @returns 无。
   */
  function persist(): void {
    writeJson(file, { gaps: items })
  }

  return {
    record(gap: Gap): void {
      const normalized = normalizeGap(gap)
      if (normalized === null) return
      items.push(normalized)
      persist()
    },

    clear(chatId: string): number {
      let removed = 0
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i]?.chatId !== chatId) continue
        items.splice(i, 1)
        removed += 1
      }
      if (removed > 0) persist()
      return removed
    },

    list(chatId?: string): Gap[] {
      const out = chatId === undefined ? [...items] : items.filter((gap) => gap.chatId === chatId)
      return out.sort((a, b) => a.at - b.at)
    },
  }
}
