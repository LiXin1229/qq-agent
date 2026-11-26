// Luma · mock-qq 唯一对外入口：内存态模拟 QQ，供「agent 调试」面板独立跑通 agent。
//
// 不连 SnowLuma、不写 qq-msg-store 的 feed，重启即重置；
// 产出的消息形状与真实 feed 记录（FeedRecord）完全一致。
// agent-loop 的接入点是 setAgent：面板上有人发消息 → 这里回调 → 将来交给 router。
// 目录外部（host.ts）只允许从本文件导入，内部实现可自由重构。

import type { FeedRecord } from '../qq-msg-store/index.js'
import type { ChatProvider, Contact, SendTarget } from '../qq-agent-loop/ports.js'
import { BOT, CHATS, MASTER, actorByUin, chatById, createMockState } from './state.js'
import type { Actor, MockState } from './state.js'

// 目录外部（host.ts）只从这里导入：运行时工厂 + HTTP 路由注册。
export { registerMockRoutes } from './routes.js'
export type { RegisterMockRoutesOptions } from './routes.js'

/** 面板上一个会话的视图：会话资料 + 可扮演的发送者 + 消息概况。 */
export interface MockChatView {
  chatId: string
  kind: 'group' | 'private'
  name: string
  /** master 是否在这个会话里。 */
  ownerIn: boolean
  /** 群成员数（含机器人）；私聊为 2（对方 + 机器人）。 */
  memberCount: number
  /** 面板上可扮演的发送者（人类成员；主人私聊就是主人自己）。 */
  senders: { uin: string; nick: string }[]
  /** 已累积的消息条数。 */
  count: number
  /** 最近一条消息；会话还没消息时为 null。 */
  last: { nick: string; text: string; at: number } | null
}

/** mock-qq 运行时：路由层（mock/routes.ts）与将来的 agent-loop 都只认这一个对象。 */
export interface MockQQ {
  /** ChatProvider 实现：agent-loop 拿到它就能把 mock 世界当真 QQ 用。 */
  provider: ChatProvider
  /** 全部会话的视图（面板左侧列表）。 */
  views(): MockChatView[]
  /** 以某个人类身份发消息（面板发送框入口）；返回落库的消息，非法返回 null。 */
  send(chatId: string, senderUin: string, text: string): FeedRecord | null
  /** 清空全部消息（面板「重置模拟」按钮）。 */
  reset(): void
  /**
   * 设置 agent 消息处理器：人类消息落库后回调。
   * 真实网关会硬过滤机器人自发消息，这里保持同口径：bot 的 sendMessage 不触发。
   */
  setAgent(handler: ((rec: FeedRecord) => void) | null): void
}

/**
 * 建一个模拟 QQ 运行时。
 * @param now 取当前时刻（ms）；测试注入假时钟用，默认 Date.now。
 * @returns 运行时对象。
 */
export function createMockQQ(now: () => number = Date.now, stateFile?: string): MockQQ {
  const state: MockState = createMockState(now, stateFile)
  /** agent 消息处理器（setAgent 设置）；面板消息落库后回调。 */
  let agent: ((rec: FeedRecord) => void) | null = null
  /** provider.onMessage 的订阅者；与 agent 一并在人类消息落库后收到回调。 */
  const subscribers = new Set<(rec: FeedRecord) => void>()

  /**
   * 通知全部订阅者（agent + onMessage 的订阅者）；只对人类消息调用。
   * @param rec 刚落库的消息。
   * @returns 无。
   */
  function emit(rec: FeedRecord): void {
    agent?.(rec)
    for (const handler of subscribers) handler(rec)
  }

  /**
   * 建一个会话的视图。
   * @param chatId 会话 id。
   * @param messages 该会话当前消息。
   * @returns 视图对象。
   */
  function viewOf(chatId: string, messages: FeedRecord[]): MockChatView {
    const chat = chatById(chatId)
    if (!chat) throw new Error(`会话 id 不合法：${chatId}`)
    const senders: { uin: string; nick: string }[] = []
    for (const uin of chat.actors) {
      const actor = actorByUin(uin)
      if (actor) senders.push({ uin: actor.uin, nick: actor.nick })
    }
    const lastRec = messages.length > 0 ? messages[messages.length - 1] : undefined
    return {
      chatId,
      kind: chat.kind,
      name: chat.name,
      ownerIn: chat.actors.includes(MASTER.uin),
      memberCount: chat.actors.length + 1,
      senders,
      count: messages.length,
      last: lastRec ? { nick: lastRec.nick, text: lastRec.text, at: lastRec.at } : null,
    }
  }

  /**
   * 建一个会话的 Contact（provider 的 listContacts / listMembers 用）。
   * @param chat 会话定义。
   * @returns 联系人描述。
   */
  function contactOf(chat: { chatId: string; kind: 'group' | 'private'; name: string; actors: string[] }): Contact {
    return {
      kind: chat.kind,
      chatId: chat.chatId,
      name: chat.name,
      uin: chat.kind === 'private' ? (chat.actors[0] ?? '') : null,
      memberCount: chat.kind === 'group' ? chat.actors.length + 1 : null,
      ownerIn: chat.actors.includes(MASTER.uin),
    }
  }

  const provider: ChatProvider = {
    selfUin: BOT.uin,
    ownerUin: MASTER.uin,
    async sendMessage(target: SendTarget, text: string) {
      // 机器人视角发消息：落库但不触发 agent（与真实网关过滤自发消息同口径）
      const rec = state.append(target.chatId, BOT.uin, text)
      return rec ? { ok: true, mid: rec.mid } : { ok: false, mid: null }
    },
    onMessage(handler: (rec: FeedRecord) => void) {
      subscribers.add(handler)
      return () => {
        subscribers.delete(handler)
      }
    },
    listContacts() {
      return CHATS.map((chat) => contactOf(chat))
    },
    listMembers(chatId: string) {
      const chat = chatById(chatId)
      if (!chat || chat.kind !== 'group') return null
      return chat.actors
        .map((uin) => actorByUin(uin))
        .filter((actor): actor is Actor => actor !== null)
        .map((actor) => ({
          kind: 'private' as const,
          chatId: `private:${actor.uin}`,
          name: actor.nick,
          uin: actor.uin,
          memberCount: null,
          ownerIn: actor.uin === '10000',
        }))
    },
    readMessages(chatId, limit, filters) {
      if (!filters || (filters.fromAt === undefined && filters.toAt === undefined && !filters.mids)) {
        return state.read(chatId, limit) ?? []
      }
      const rows = (state.read(chatId, Infinity) ?? []).filter(record =>
        (!filters.mids || (record.mid && filters.mids.has(record.mid))) &&
        (filters.fromAt === undefined || record.at >= filters.fromAt) &&
        (filters.toAt === undefined || record.at <= filters.toAt))
      return limit === undefined ? rows : rows.slice(-limit)
    },
  }

  return {
    provider,
    views() {
      return CHATS.map((chat) => viewOf(chat.chatId, state.read(chat.chatId) ?? []))
    },
    send(chatId, senderUin, text) {
      const rec = state.append(chatId, senderUin, text)
      if (rec) emit(rec)
      return rec
    },
    reset() {
      state.reset()
    },
    setAgent(handler) {
      agent = handler
    },
  }
}
