// Luma · OneBot 历史消息动作与归一化
//
// 本层只做两件事：调一次 get_group_msg_history / get_friend_msg_history，把原始消息归一化成 FeedRecord。
// 不做重试、不做限流、不做策略——排队与预算在 backfill.ts。
//
// 实时事件与回补共用 toFeedRecord，保证两边写出来的幂等键口径一致（见《QQ消息接收与存储机制》§3.3）。
// 翻页参数用 message_seq（设计文档标了「必须真机验证」；网关不支持时只能取最近 N 条靠 mid 命中）。

import type { FeedRecord } from './types.js'
import type { LogSink } from '../core/logger.js'
import { callAction, errorDetail, failText } from '../onebot/action.js'
import { cqSegments } from '../onebot/image-segments.js'
import type { OneBotEndpoint } from '../onebot/types.js'

/** 网关返回的一条历史消息：OneBot v11 消息事件去掉推送外壳后的形状。 */
export interface HistoryMsg {
  /** QQ 消息 id，幂等主键首选。 */
  message_id?: number | string
  /** SnowLuma 另给的真实消息 id，message_id 缺失时兜底。 */
  real_id?: number | string
  /** OneBot message_seq，翻页锚点。 */
  message_seq?: number | string
  /** 秒级时间戳（个别实现给毫秒，toFeedRecord 会判断）。 */
  time?: number
  /** group / private，历史接口里可能不给，按请求的会话类型覆盖。 */
  message_type?: string
  /** 发送者 QQ 号（sender 里也可能有）。 */
  user_id?: number | string
  /** 群号，私聊没有。 */
  group_id?: number | string
  /** 消息段数组，或字符串形式的 CQ 码。 */
  message?: unknown
  /** 原始 CQ 码文本，message 缺失时兜底。 */
  raw_message?: string
  /** 发送者信息。 */
  sender?: {
    user_id?: number | string
    nickname?: string
    card?: string
    role?: string
  }
}

/** 拉历史时的可选参数。 */
export interface HistoryOptions {
  /** SnowLuma 使用真实 message_id 作为翻页锚点。 */
  messageId?: number
  reverseOrder?: boolean
  /** 单页条数，默认 50。 */
  count?: number
  /** 单次请求超时（毫秒），默认 30 秒。 */
  timeoutMs?: number
  /** 标记调用来源并记录分页请求，不写入消息内容。 */
  trace?: { source: 'store' | 'offline'; log: LogSink }
}

let historyRequestId = 0

/** 归一化一条消息时用到的外部信息。 */
export interface NormalizeOptions {
  /** 机器人 QQ 号：用来判定 atBot，也用来去掉对机器人自己的 @ 文本。 */
  selfUin?: string
}

/**
 * 把未知值收窄成有限数字，非数字返回 null。
 * @param value 原始值（可能是数字字符串）。
 * @returns 数字或 null。
 */
function numberOrNull(value: unknown): number | null {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 把秒级 / 毫秒级时间戳统一成毫秒；缺时间返回 0（调用方按「未知时间」处理）。
 * @param time 网关给的 time 字段。
 * @returns 毫秒时间戳。
 */
function toMillis(time: unknown): number {
  const value = numberOrNull(time)
  if (value === null || value <= 0) return 0
  return Math.round(value > 1e12 ? value : value * 1000)
}

/**
 * 把消息段归一化成纯文字、段类型、@机器人、回复目标。
 * CQ 字符串保留图片占位、@ 和纯文字。
 * @param raw 消息段数组或原始字符串。
 * @param selfUin 机器人 QQ 号（空串表示不知道，此时任何 @ 都按「@某人」记录）。
 * @returns 归一化结果。
 */
function normalizeMessage(
  raw: unknown,
  selfUin: string,
): { text: string; segs: string[]; atBot: boolean; replyTo: string | null } {
  const segs: string[] = []
  const texts: string[] = []
  let atBot = false
  let replyTo: string | null = null

  const segments: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? cqSegments(raw) : []

  for (const item of segments) {
    if (!item || typeof item !== 'object') continue
    const seg = item as { type?: unknown; data?: unknown }
    const type = typeof seg.type === 'string' ? seg.type : ''
    const data = (seg.data && typeof seg.data === 'object' ? seg.data : {}) as Record<string, unknown>
    if (type) segs.push(type)
    switch (type) {
      case 'text':
        texts.push(String(data.text ?? ''))
        break
      case 'at': {
        const qq = String(data.qq ?? '')
        if (selfUin !== '' && qq === selfUin) atBot = true
        else texts.push(`@${String(data.name ?? qq)} `)
        break
      }
      case 'reply':
        replyTo = String(data.id ?? '') || null
        break
      case 'face':
        texts.push('[表情]')
        break
      case 'mface':
        texts.push('[表情包]')
        break
      case 'image':
        texts.push('[图片]')
        break
      case 'record':
        texts.push('[语音]')
        break
      case 'video':
        texts.push('[视频]')
        break
      case 'file':
        texts.push(`[文件 ${String(data.name ?? data.file_name ?? data.file ?? '')}]`)
        break
      case 'json':
      case 'xml':
        texts.push('[卡片消息]')
        break
      case 'poke':
        texts.push('[戳一戳]')
        break
      case 'forward':
        texts.push('[合并转发]')
        break
      default:
        break
    }
  }

  // @ 段自带尾随空格，片段首尾又常有空格：合并后把连续空格收成一个，避免「@李四  一起」
  const text = texts
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+\n/g, '\n')
    .trim()
  return { text, segs, atBot, replyTo }
}

/**
 * 把 OneBot 原始消息归一化成 feed 记录。
 * 实时事件与历史回补都走这一份，保证幂等键（mid / seq / 内容哈希）口径一致。
 * @param msg 原始消息。
 * @param chatId 会话 id（'group:123' | 'private:789'）。
 * @param bf 回补原因；实时消息传 null。
 * @param options.selfUin 机器人 QQ 号，用来判定 atBot。
 * @returns feed 记录。
 */
export function toFeedRecord(
  msg: HistoryMsg,
  chatId: string,
  bf: FeedRecord['bf'],
  options: NormalizeOptions = {},
): FeedRecord {
  const sender = msg.sender ?? {}
  const uid = String(sender.user_id ?? msg.user_id ?? '')
  const messageId = msg.message_id ?? msg.real_id
  const normalized = normalizeMessage(msg.message ?? msg.raw_message, options.selfUin ?? '')

  return {
    v: 1,
    chatId,
    kind: chatId.startsWith('group:') ? 'group' : 'private',
    mid: messageId === undefined || messageId === null || messageId === '' ? null : String(messageId),
    seq: numberOrNull(msg.message_seq),
    at: toMillis(msg.time),
    uid,
    nick: String(sender.card || sender.nickname || uid),
    role: String(sender.role ?? ''),
    text: normalized.text,
    segs: normalized.segs,
    atBot: normalized.atBot,
    replyTo: normalized.replyTo,
    recalled: false,
    src: bf === null ? 'live' : 'backfill',
    bf,
  }
}

/**
 * 从网关响应里取出消息数组（兼容 data.messages 与顶层 messages 两种包法）。
 * @param json 网关响应。
 * @returns 消息数组（非对象条目直接丢弃）。
 */
function messagesOf(json: Record<string, unknown>): HistoryMsg[] {
  const data = json.data && typeof json.data === 'object' ? (json.data as Record<string, unknown>) : {}
  const list = data.messages ?? json.messages
  return Array.isArray(list) ? list.filter((item): item is HistoryMsg => Boolean(item) && typeof item === 'object') : []
}

/**
 * 拉一页历史消息（群 / 私聊共用）。
 * @param endpoint 网关地址。
 * @param action 动作名。
 * @param idField 会话 id 的字段名（group_id / user_id）。
 * @param id 会话号。
 * @param opts 翻页与超时参数。
 * @returns 原始消息数组；失败抛错（错误信息含原因），不重试。
 */
async function fetchHistory(
  endpoint: OneBotEndpoint,
  action: string,
  idField: 'group_id' | 'user_id',
  id: string,
  opts: HistoryOptions,
  phase: 'latest' | 'older' | 'forward',
): Promise<HistoryMsg[]> {
  if (!endpoint.httpUrl) throw new Error('没有 OneBot HTTP 地址：请先在 SnowLuma 控制台里开一个 HTTP 服务')
  const numeric = Number(String(id || '').trim())
  if (!Number.isInteger(numeric) || numeric <= 0) throw new Error(`${idField} 不合法：${id}`)

  const payload: Record<string, unknown> = { [idField]: numeric, count: opts.count ?? 50 }
  if (opts.messageId !== undefined) payload.message_id = opts.messageId
  if (opts.reverseOrder !== undefined) payload.reverse_order = opts.reverseOrder

  // SnowLuma 会在返回群历史前解析群文件地址，含多个文件的一页可能耗时数十秒。
  const timeoutMs = opts.timeoutMs ?? 30_000
  const trace = opts.trace
  const request = trace && `历史请求 #${++historyRequestId} source=${trace.source} action=${action} ${idField}=${numeric} phase=${phase} anchor=${opts.messageId ?? '无'} count=${payload.count}`
  const startedAt = performance.now()
  trace?.log.debug(`${request} 开始 timeout=${timeoutMs}ms`)
  let json: Record<string, unknown>
  try {
    json = await callAction(endpoint, action, payload, timeoutMs)
  } catch (error) {
    trace?.log.warn(`${request} 请求失败 elapsed=${Math.round(performance.now() - startedAt)}ms error=${error instanceof Error ? error.name : 'unknown'}`)
    throw new Error(`${action} 请求失败：${errorDetail(error)}`)
  }
  const elapsed = Math.round(performance.now() - startedAt)
  if (!(json.status === 'ok' || json.retcode === 0)) {
    trace?.log.warn(`${request} OneBot 返回失败 elapsed=${elapsed}ms retcode=${typeof json.retcode === 'number' ? json.retcode : '未知'}`)
    throw new Error(`${action} 失败：${failText(json)}`)
  }
  const messages = messagesOf(json)
  trace?.log.debug(`${request} 完成 elapsed=${elapsed}ms returned=${messages.length}`)
  return messages
}

/**
 * 拉群聊历史。
 * @param endpoint 网关地址。
 * @param groupId 群号。
 * @param opts 翻页与超时参数。
 * @returns 原始消息数组（网关给的顺序，通常按时间升序）。
 */
export async function fetchGroupHistory(
  endpoint: OneBotEndpoint,
  groupId: string,
  opts: HistoryOptions = {},
): Promise<HistoryMsg[]> {
  const page = await fetchHistory(endpoint, 'get_group_msg_history', 'group_id', groupId, opts,
    opts.messageId === undefined ? 'latest' : 'older')
  if (opts.messageId !== undefined || !page.length) return page
  // SnowLuma starts unanchored group history at its latest locally known sequence.
  // Walk forward to include messages sent while the gateway was stopped.
  const count = opts.count ?? 50
  let latest = page.slice().sort((a, b) => Number(a.message_seq) - Number(b.message_seq))
  while (latest.length && count > 0) {
    const last = latest[latest.length - 1]!
    const messageId = Number(last.message_id)
    if (!Number.isSafeInteger(messageId) || !messageId) break
    const forward = await fetchHistory(endpoint, 'get_group_msg_history', 'group_id', groupId,
      { ...opts, messageId, count: Math.max(count, 2), reverseOrder: false }, 'forward')
    const newer = forward.filter(msg => Number(msg.message_seq) > Number(last.message_seq))
      .sort((a, b) => Number(a.message_seq) - Number(b.message_seq))
    if (!newer.length) break
    latest = latest.concat(newer).slice(-count)
    if (forward.length < Math.max(count, 2)) break
  }
  return latest
}

/**
 * 拉私聊历史。
 * @param endpoint 网关地址。
 * @param userId 对方 QQ 号。
 * @param opts 翻页与超时参数。
 * @returns 原始消息数组。
 */
export async function fetchFriendHistory(
  endpoint: OneBotEndpoint,
  userId: string,
  opts: HistoryOptions = {},
): Promise<HistoryMsg[]> {
  return fetchHistory(endpoint, 'get_friend_msg_history', 'user_id', userId, opts,
    opts.messageId === undefined ? 'latest' : 'older')
}
