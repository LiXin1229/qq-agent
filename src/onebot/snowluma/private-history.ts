import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { LogSink } from '../../core/logger.js'
import { fetchFriendHistory, type HistoryMsg } from '../../qq-msg-store/history.js'
import type { OneBotEndpoint } from '../types.js'

interface PrivateHistoryOptions {
  dir: string
  botQQ: string
  userId: string
  count: number
  messageId?: number
  canRead(): boolean
  log?: LogSink
  historyLog?: LogSink
}

/**
 * 拉取一页私聊历史。QQ 漫游历史不足一页时，用当前账号的 SnowLuma 缓存补齐。
 * 缓存只读，锚点必须属于同一会话，重叠消息优先使用网关返回的版本。
 */
export async function fetchSnowLumaPrivateHistory(
  endpoint: OneBotEndpoint,
  options: PrivateHistoryOptions,
): Promise<HistoryMsg[]> {
  const { dir, botQQ, userId, count, messageId, canRead, log, historyLog } = options
  if (!canRead()) return []
  const page = await fetchFriendHistory(endpoint, userId, {
    count, messageId, trace: historyLog && { source: 'store', log: historyLog },
  })
  if (!canRead()) return []
  if (page.length >= count || !dir || !/^\d+$/.test(botQQ)) return page
  const file = join(dir, 'data', botQQ, 'messages.db')
  const cacheLog = `私聊历史缓存 private:${userId} anchor=${messageId ?? '无'} gateway=${page.length}`
  if (!existsSync(file)) {
    historyLog?.debug(`${cacheLog} 数据库不存在`)
    return page
  }

  try {
    const { DatabaseSync } = await import('node:sqlite')
    if (!canRead()) return []
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const peer = Number(userId)
      const rows = db.prepare(`
        SELECT data FROM messages
        WHERE is_group = 0 AND session_id = ? AND data IS NOT NULL
          AND (? IS NULL OR (timestamp, message_hash) <= (
            SELECT timestamp, message_hash FROM messages
            WHERE is_group = 0 AND session_id = ? AND message_hash = ?
          ))
        ORDER BY timestamp DESC, message_hash DESC
        LIMIT ?
      `).all(peer, messageId ?? null, peer, messageId ?? null, count)

      const cached = rows.flatMap(({ data }) => {
        if (typeof data !== 'string') return []
        try {
          const msg = JSON.parse(data) as HistoryMsg | null
          return msg?.message_type === 'private' && msg.message_id != null ? [msg] : []
        } catch {
          return []
        }
      })
      if (!cached.length) {
        historyLog?.debug(`${cacheLog} 未找到可用记录`)
        return page
      }
      const messages = new Map(cached.map(msg => [String(msg.message_id), msg]))
      for (const msg of page) messages.set(String(msg.message_id ?? msg.real_id ?? ''), msg)
      const merged = [...messages.values()].sort((a, b) =>
        Number(a.time ?? 0) - Number(b.time ?? 0) ||
        Number(a.message_id ?? a.real_id) - Number(b.message_id ?? b.real_id),
      ).slice(-count)
      historyLog?.debug(`${cacheLog} cached=${cached.length} returned=${merged.length}`)
      return merged
    } finally {
      db.close()
    }
  } catch (error) {
    log?.warn(`读取 SnowLuma 私聊 ${userId} 缓存失败：${error instanceof Error ? error.message : String(error)}`)
    return page
  }
}
