// Luma · OneBot 事件 / 消息段的解析（纯函数，不依赖任何外部模块）
//
// 这一层只做「把协议数据变成一个能读的结构」，不做业务判断（白名单、回不回都在 chat/ 层）。

import type { OneBotEvent, OneBotMessage, OneBotSegment } from './types.js'

/**
 * 把消息本体统一成消息段数组。字符串形态（CQ 码）当作一段 text，不解析 CQ 码。
 * @param message 事件里的 message 字段。
 * @returns 消息段数组；没有消息时是空数组。
 */
export function segmentsOf(message: OneBotMessage | undefined): OneBotSegment[] {
  if (Array.isArray(message)) return message
  if (typeof message === 'string' && message) return [{ type: 'text', data: { text: message } }]
  return []
}

/**
 * 取一个消息段里的字符串字段。
 * @param segment 消息段。
 * @param key data 里的键名。
 * @returns 字符串值；不是字符串时给空串。
 */
function dataString(segment: OneBotSegment, key: string): string {
  const value = segment.data?.[key]
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

/**
 * 把消息段拼成纯文本：text 段原样拼，其它段用 [图片] / [at:123] 之类的占位符，
 * 这样日志和后续的上下文拼装都不会丢结构信息。
 * @param message 事件里的 message 字段。
 * @returns 可直接展示的一行文本。
 */
export function plainText(message: OneBotMessage | undefined): string {
  return segmentsOf(message)
    .map((segment) => {
      if (segment.type === 'text') return dataString(segment, 'text')
      if (segment.type === 'at') return `[at:${dataString(segment, 'qq')}]`
      if (segment.type === 'reply') return `[reply:${dataString(segment, 'id')}]`
      return `[${segment.type}]`
    })
    .join('')
}

/**
 * 收集消息里 @ 到的 QQ 号（不含 @全体成员）。
 * @param message 事件里的 message 字段。
 * @returns QQ 号字符串数组，按出现顺序。
 */
export function atTargets(message: OneBotMessage | undefined): string[] {
  const out: string[] = []
  for (const segment of segmentsOf(message)) {
    if (segment.type !== 'at') continue
    const qq = dataString(segment, 'qq')
    if (qq && qq !== 'all') out.push(qq)
  }
  return out
}

/**
 * 取消息引用的那条消息 id（引用回复）。
 * @param message 事件里的 message 字段。
 * @returns 消息 id 字符串；没有引用时是空串。
 */
export function replyIdOf(message: OneBotMessage | undefined): string {
  for (const segment of segmentsOf(message)) {
    if (segment.type === 'reply') return dataString(segment, 'id')
  }
  return ''
}

/**
 * 判断事件属于哪种会话，并给出会话键。
 * 会话键是「一个 QQ 会话对应一个 DSH 会话」的索引，下一步做聊天时直接用。
 * @param event 原始事件。
 * @returns chat 类型、chatId 和键；不是消息事件时 chat 为 other、键为空串。
 */
export function chatOf(event: OneBotEvent): { chat: 'private' | 'group' | 'other'; chatId: string; key: string } {
  if (event.post_type !== 'message' && event.post_type !== 'message_sent') return { chat: 'other', chatId: '', key: '' }
  if (event.message_type === 'group' && event.group_id !== undefined) {
    const chatId = String(event.group_id)
    return { chat: 'group', chatId, key: `group:${chatId}` }
  }
  if (event.message_type === 'private' && event.user_id !== undefined) {
    const chatId = String(event.user_id)
    return { chat: 'private', chatId, key: `private:${chatId}` }
  }
  return { chat: 'other', chatId: '', key: '' }
}

/**
 * 给日志用的一句话摘要：类型 + 谁发的 + 说了什么（截断）。
 * @param event 原始事件。
 * @returns 一行描述。
 */
export function describeEvent(event: OneBotEvent): string {
  const post = event.post_type || '?'
  if (post !== 'message' && post !== 'message_sent') {
    const extra = event.notice_type || event.request_type || event.meta_event_type || ''
    return `${post}${extra ? '/' + String(extra) : ''}`
  }
  const { chat, chatId } = chatOf(event)
  const who = String(event.user_id ?? '?')
  const name = event.sender?.card || event.sender?.nickname || ''
  const text = plainText(event.message)
  const short = text.length > 60 ? `${text.slice(0, 60)}…` : text
  return `${post}/${chat} ${chatId} ← ${who}${name ? `(${name})` : ''}: ${short}`
}
