// Luma · 事件入口：权限闸 → 硬过滤 → 落盘 → 分发（纯逻辑，不碰连接层）
//
// 设计见《QQ 消息接收与存储机制》§3.5：
//   onEvent(ev):
//     1. 解析 chatId（群 / 私聊；撤回通知按群或好友）
//     2. 查权限热表：无读权限 → 直接 return（不落盘、不分发）
//     3. 硬过滤：自己发的、空消息
//     4. feed.append 落盘，只有真正新增（非幂等命中）才 dispatch
//
// request 类事件只感知落盘、不分发（同意/拒绝必须由主人显式指令或审批触发）；
// notice 类只处理撤回，改成墓碑，不新增行。
// 感知层不做业务过滤（头衔、连发合并属于编排层），但权限属于准入，必须在这一层。

import type { AccessStore } from './access.js'
import type { LogSink } from '../core/logger.js'
import type { OnebotEvent } from '../onebot/types.js'
import { toFeedRecord } from './history.js'
import type { Feed } from './feed.js'
import type { FeedRecord } from './types.js'

/** 事件入口出口。 */
export interface Ingress {
  /** 连接层每收到一个事件就调一次；内部不抛错（只记日志）。 */
  onEvent(ev: OnebotEvent): void
}

/** 创建事件入口需要的依赖。 */
export interface IngressOptions {
  /** 权限热表：读权限是准入闸。 */
  access: AccessStore
  /** feed：授权会话的消息落这里。 */
  feed: Feed
  /** 落盘后的分发出口（Signal 生成 / 会话路由接在这里）。 */
  dispatch: (rec: FeedRecord) => void
  /** 机器人自己的 QQ 号：用来硬过滤自发消息。 */
  selfUin: string | (() => string)
  /** 日志出口：单个事件处理异常时告警，不打断连接。 */
  log?: LogSink
}

/**
 * 把 OneBot 事件解析成会话 id；解析不出来（心跳等）返回 null。
 * @param ev 事件。
 * @returns 'group:123' / 'private:789' / null。
 */
function chatIdOf(ev: OnebotEvent): string | null {
  const groupId = ev.group_id === undefined || ev.group_id === null ? '' : String(ev.group_id)
  const userId = ev.user_id === undefined || ev.user_id === null ? '' : String(ev.user_id)

  if (ev.post_type === 'message' || ev.post_type === 'message_sent') {
    if (ev.message_type === 'group' && groupId !== '') return `group:${groupId}`
    if (ev.message_type === 'private' && userId !== '') return `private:${userId}`
    return null
  }
  if (ev.post_type === 'request') {
    if (groupId !== '') return `group:${groupId}`
    if (userId !== '') return `private:${userId}`
    return null
  }
  if (ev.post_type === 'notice') {
    if (ev.notice_type === 'group_recall' && groupId !== '') return `group:${groupId}`
    if (ev.notice_type === 'friend_recall' && userId !== '') return `private:${userId}`
    return null
  }
  return null
}

/**
 * 判断是不是机器人自己发的（自己发的不入库，避免自问自答）。
 * @param ev 事件。
 * @param selfUin 机器人 QQ 号。
 * @returns 是自发消息返回 true。
 */
function isSelf(ev: OnebotEvent, selfUin: string): boolean {
  if (ev.post_type === 'message_sent') return true
  if (selfUin === '') return false
  return String(ev.user_id ?? '') === selfUin || String(ev.sender?.user_id ?? '') === selfUin
}

/**
 * 判断消息是否为空（没有段、也没有原始文本）。
 * @param ev 事件。
 * @returns 空消息返回 true。
 */
function isEmpty(ev: OnebotEvent): boolean {
  const hasRaw = typeof ev.raw_message === 'string' && ev.raw_message.trim() !== ''
  const message = ev.message
  if (Array.isArray(message)) return message.length === 0 && !hasRaw
  if (typeof message === 'string') return message.trim() === '' && !hasRaw
  return message === undefined || message === null ? !hasRaw : false
}

/**
 * 创建事件入口。
 * @param options 见 IngressOptions。
 * @returns 事件入口（onEvent）。
 */
export function createIngress(options: IngressOptions): Ingress {
  const { access, feed, dispatch, selfUin, log } = options
  /** 实时处理使用当前配置的机器人号。 */
  const currentSelfUin = (): string => typeof selfUin === 'function' ? selfUin() : selfUin

  /**
   * 处理一条 request：只落盘，不触发任何自动动作。
   * @param ev 事件。
   * @param chatId 会话 id。
   * @returns 无。
   */
  function handleRequest(ev: OnebotEvent, chatId: string): void {
    const rec = toFeedRecord(ev, chatId, null, { selfUin: currentSelfUin() })
    rec.text = JSON.stringify(ev)
    rec.segs = ['request']
    rec.mid = typeof ev.flag === 'string' && ev.flag !== '' ? ev.flag : rec.mid
    feed.append([rec])
  }

  /**
   * 处理 notice：只认撤回，其余忽略。
   * @param ev 事件。
   * @param chatId 会话 id。
   * @returns 无。
   */
  function handleNotice(ev: OnebotEvent, chatId: string): void {
    if (ev.notice_type !== 'group_recall' && ev.notice_type !== 'friend_recall') return
    const mid = ev.message_id === undefined || ev.message_id === null ? '' : String(ev.message_id)
    if (mid === '') return
    feed.markRecalled(chatId, mid)
  }

  /**
   * 事件主流程：解析会话 → 权限闸 → 硬过滤 → 落盘 → 分发。
   * @param ev 事件。
   * @returns 无。
   */
  function handle(ev: OnebotEvent): void {
    const chatId = chatIdOf(ev)
    if (chatId === null) return
    if (!access.canRead(chatId)) return

    if (ev.post_type === 'notice') {
      handleNotice(ev, chatId)
      return
    }
    if (ev.post_type === 'request') {
      handleRequest(ev, chatId)
      return
    }
    if (ev.post_type !== 'message' && ev.post_type !== 'message_sent') return
    const botUin = currentSelfUin()
    if (isSelf(ev, botUin) || isEmpty(ev)) return

    const rec = toFeedRecord(ev, chatId, null, { selfUin: botUin })
    // 幂等命中（重复投递）不再分发，避免下游把同一条处理两次
    if (feed.append([rec]) > 0) {
      log?.debug(`${chatId} [${rec.src}] ${rec.nick}(${rec.uid}): ${rec.text}`)
      dispatch(rec)
    }
  }

  return {
    onEvent(ev: OnebotEvent): void {
      try {
        handle(ev)
      } catch (error) {
        log?.warn(`事件入口处理失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
  }
}
