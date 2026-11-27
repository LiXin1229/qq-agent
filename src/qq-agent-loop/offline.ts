import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import type { FeedRecord } from '../qq-msg-store/index.js'
import { DEFAULT_TIMEZONE, zoneOffsetMs } from './cron.js'
import type { ToolSchema } from './llm.js'

export type HistoryPage = (
  chatId: string,
  seq: number | undefined,
  count: number,
  messageId?: number,
) => Promise<FeedRecord[]>

interface OfflineChat {
  chatId: string
  pull: { messageId?: number; seq?: number; done: boolean; bytes: number }
  records: FeedRecord[]
  count?: number
  consumed: number
}

export interface OfflineRequest {
  until: number
  from?: number
  askedAt?: number
  since: number | null
  chats: OfflineChat[]
}

export function newOfflineRequest(until: number, chatIds: string[]): OfflineRequest {
  return {
    until,
    since: null,
    chats: chatIds.map((chatId) => ({
      chatId,
      pull: { done: false, bytes: 0 },
      records: [],
      consumed: 0,
    })),
  }
}

export const AUTO_OFFLINE_LIMIT = 100
const MAX_BATCH_MESSAGES = 20
const MAX_BATCH_SPAN_MS = 2 * 60 * 60 * 1000

export const rangeTool: ToolSchema = {
  name: 'setOfflineRange',
  description:
    '只根据主人本条明确回复选择回补范围。一天前用 lookbackHours=24，上周三之后用 lastWeekday=3，24号之后用 dayOfMonth=24，全部或拒绝用 action=all 或 skip。只传一项。',
  parameters: {
    type: 'object',
    properties: {
      lookbackHours: { type: 'number', exclusiveMinimum: 0 },
      lastWeekday: { type: 'integer', minimum: 1, maximum: 7, description: '上个自然周，周一为1' },
      dayOfMonth: { type: 'integer', minimum: 1, maximum: 31, description: '最近一次已经到达的几号' },
      date: { type: 'string', description: '明确指定的北京时间 YYYY-MM-DD，含当天' },
      action: { type: 'string', enum: ['all', 'skip'] },
    },
    additionalProperties: false,
  },
}

export function resolveRange(
  args: Record<string, unknown>,
  from: number,
  until: number,
  replyAt: number,
): number | 'skip' {
  if (Object.keys(args).length !== 1) throw new Error('请选择一个时间范围')
  if (args.action === 'skip' || args.lookbackHours === 0) return 'skip'
  if (args.action === 'all') return from
  if (typeof args.lookbackHours === 'number' && Number.isFinite(args.lookbackHours) && args.lookbackHours > 0) {
    return Math.max(from, Math.floor(until - args.lookbackHours * 3600000))
  }
  const day = new Date(replyAt + zoneOffsetMs(DEFAULT_TIMEZONE, replyAt))
  day.setUTCHours(0, 0, 0, 0)
  const weekday = args.lastWeekday
  const dom = args.dayOfMonth
  if (typeof weekday === 'number' && Number.isInteger(weekday) && weekday >= 1 && weekday <= 7) {
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7) - 8 + weekday)
  } else if (typeof dom === 'number' && Number.isInteger(dom) && dom >= 1 && dom <= 31) {
    while (day.getUTCDate() !== dom) day.setUTCDate(day.getUTCDate() - 1)
  } else if (typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date)) {
    day.setTime(Date.parse(args.date + 'T00:00:00Z'))
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== args.date) throw new Error('日期无效')
  } else throw new Error('时间范围无效')
  return Math.max(from, day.getTime() - zoneOffsetMs(DEFAULT_TIMEZONE, day.getTime()))
}

// Each checkpoint owns exactly the first pull.bytes bytes. Replaying a page after
// a crash overwrites any uncommitted tail before advancing the durable cursor.
function appendPage(file: string, offset: number, records: FeedRecord[]): number {
  if (!records.length) return offset
  const data = Buffer.from(records.map((rec) => JSON.stringify(rec)).join('\n') + '\n')
  if (!existsSync(file)) {
    if (offset !== 0) throw new Error('缺少已保存的回补消息')
    writeFileSync(file, '')
  }
  const fd = openSync(file, 'r+')
  try {
    let written = 0
    while (written < data.length) written += writeSync(fd, data, written, data.length - written, offset + written)
  } finally {
    closeSync(fd)
  }
  return offset + data.length
}

function backlogFile(file: string, request: OfflineRequest, index: number) {
  return `${file}.offline-${request.until}-${index}.jsonl`
}

export function clearOfflineFiles(file: string | undefined, request: OfflineRequest | undefined) {
  if (file && request) request.chats.forEach((_, index) => rmSync(backlogFile(file, request, index), { force: true }))
}

interface OfflineOptions {
  stateFile?: string
  fetch: HistoryPage
  current(): boolean
  readable(chatId: string): boolean
  eligible?(rec: FeedRecord): boolean
  save(): void
}

export async function pullOffline(request: OfflineRequest, options: OfflineOptions): Promise<boolean> {
  const since = request.since ?? request.from
  if (since === undefined) return false
  const { until } = request
  for (const [index, chat] of request.chats.entries()) {
    const file = options.stateFile && backlogFile(options.stateFile, request, index)
    if (!options.current()) return false
    while (!chat.pull.done && options.readable(chat.chatId)) {
      const page = await options.fetch(chat.chatId, chat.pull.seq, 50, chat.pull.messageId)
      if (!options.current()) return false
      if (!options.readable(chat.chatId)) break
      page.sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0))
      const oldest = page[0]
      const next = oldest?.seq
      const done = page.length < 50 || !oldest || oldest.at < since
      if (!done && (next == null || next === chat.pull.seq)) {
        throw new Error('历史分页未前进，已保留拉取进度')
      }
      const records = page.filter(
        (rec) => rec.at >= since && rec.at <= until && rec.seq !== chat.pull.seq && (options.eligible?.(rec) ?? true),
      )
      if (file) chat.pull.bytes = appendPage(file, chat.pull.bytes, records)
      else chat.records.push(...records)
      chat.count = (chat.count ?? 0) + records.length
      chat.pull.done = done
      chat.pull.messageId = Number(oldest?.mid) || undefined
      chat.pull.seq = next ?? undefined
      options.save()
    }
  }
  return true
}

export function backlogRecords(stateFile: string | undefined, request: OfflineRequest, index: number): FeedRecord[] {
  const chat = request.chats[index]!
  const file = stateFile && backlogFile(stateFile, request, index)
  let records = chat.records.slice()
  if (file && chat.pull.bytes) {
    const data = readFileSync(file)
    if (data.length < chat.pull.bytes) throw new Error('已保存的回补消息不完整')
    const pulled: FeedRecord[] = data
      .subarray(0, chat.pull.bytes)
      .toString('utf8')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line))
    records = records.concat(pulled)
  }
  return records
}

export async function processOffline(
  request: OfflineRequest,
  options: OfflineOptions & {
    individual?(chatId: string): boolean
    consume(records: FeedRecord[]): Promise<boolean>
  },
): Promise<boolean> {
  const { since } = request
  if (since === null || !(await pullOffline(request, options))) return false
  for (const [index, chat] of request.chats.entries()) {
    if (!options.current()) return false
    if (!options.readable(chat.chatId)) continue
    let records = backlogRecords(options.stateFile, request, index)
    records = records.filter((rec) => rec.at >= since)
    records.sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0))
    while (chat.consumed < records.length && options.readable(chat.chatId)) {
      if (!options.current()) return false
      const start = chat.consumed
      let end = start + 1
      if (!options.individual?.(chat.chatId)) {
        const until = records[start]!.at + MAX_BATCH_SPAN_MS
        while (end < records.length && end - start < MAX_BATCH_MESSAGES && records[end]!.at < until) end++
      }
      if (!(await options.consume(records.slice(start, end))) || !options.current()) return false
      chat.consumed = end
      options.save()
    }
  }
  return true
}
