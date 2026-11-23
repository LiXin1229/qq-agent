// Luma · mock-qq 的世界定义与消息内存态（host 侧，不落盘、重启即重置）。
//
// 目的：在面板上提供一个「agent 调试」用的模拟 QQ——不连 SnowLuma、不写 qq-msg-store，
// 但产出的消息形状与真实 feed 完全一致（FeedRecord），agent-loop 将来直接消费。
//
// 世界设定（5 个会话，覆盖路由矩阵的全部路径）：
//   1. private:10000 主人私聊            —— master 必定唤醒路径
//   2. private:20001 同学A 私聊          —— 他人私聊
//   3. private:20002 同事B 私聊          —— 他人私聊
//   4. group:30001 大肥鱼测试群（主人在） —— 群聊 + master 在场（名字与 S1 例子一致，不含「测试群」全名）
//   5. group:30002 摸鱼群（主人不在）    —— 群聊 + master 不在场

import { readFileSync } from 'node:fs'
import { existsSync, writeJson } from '../core/store.js'
import type { FeedRecord } from '../qq-msg-store/index.js'

/** 一个参与者的资料。 */
export interface Actor {
  /** QQ 号。 */
  uin: string
  /** 昵称。 */
  nick: string
}

/** 一个会话的静态定义。 */
export interface ChatDef {
  /** 会话 id：'group:123' | 'private:789'。 */
  chatId: string
  /** 会话类型。 */
  kind: 'group' | 'private'
  /** 显示名：群名 / 私聊对方的昵称。 */
  name: string
  /** 会话里的人类参与者（uin 列表）；机器人不算在内。私聊 = 对方一人，群聊 = 群成员。 */
  actors: string[]
}

/** 机器人自己。 */
export const BOT: Actor = { uin: '88888', nick: 'Luma' }
/** master：主人私聊恒可发，群聊里只在 actors 含他时在场。 */
export const MASTER: Actor = { uin: '10000', nick: '主人' }

/** 全部人类参与者：面板上可扮演的发送者就从这个表里来。 */
export const ACTORS: Record<string, Actor> = {
  master: MASTER,
  tongxueA: { uin: '20001', nick: '同学A' },
  tongshiB: { uin: '20002', nick: '同事B' },
  lurenC: { uin: '30003', nick: '路人C' },
}

/** 全部会话定义：顺序就是面板上的展示顺序。 */
export const CHATS: ChatDef[] = [
  { chatId: 'private:10000', kind: 'private', name: '主人私聊', actors: ['10000'] },
  { chatId: 'private:20001', kind: 'private', name: '同学A私聊', actors: ['20001'] },
  { chatId: 'private:20002', kind: 'private', name: '同事B私聊', actors: ['20002'] },
  { chatId: 'group:30001', kind: 'group', name: '大肥鱼测试群', actors: ['10000', '20001', '20002'] },
  { chatId: 'group:30002', kind: 'group', name: '摸鱼群（主人不在）', actors: ['20001', '30003'] },
]

/**
 * 按 uin 找参与者资料。
 * @param uin QQ 号。
 * @returns 参与者；不在世界里（含机器人）返回 null。
 */
export function actorByUin(uin: string): Actor | null {
  if (uin === BOT.uin) return BOT
  for (const actor of Object.values(ACTORS)) {
    if (actor.uin === uin) return actor
  }
  return null
}

/**
 * 按会话 id 找会话定义。
 * @param chatId 会话 id。
 * @returns 会话定义；不存在返回 null。
 */
export function chatById(chatId: string): ChatDef | null {
  return CHATS.find((chat) => chat.chatId === chatId) ?? null
}

/**
 * 某个 uin 是不是这个会话的合法发送者（群成员 / 私聊对方 / 机器人）。
 * @param chat 会话定义。
 * @param uin 发送者 QQ 号。
 * @returns 是否合法。
 */
export function canSend(chat: ChatDef, uin: string): boolean {
  return uin === BOT.uin || chat.actors.includes(uin)
}

/** 消息内存态：append / read / reset，全部同步、无 IO。 */
export interface MockState {
  /** 往某会话追加一条消息；会话或发送者不合法时返回 null。 */
  append(chatId: string, uin: string, text: string): FeedRecord | null
  /** 读某会话最近的消息（按时间升序返回最后 limit 条）；会话不存在返回 null。 */
  read(chatId: string, limit?: number): FeedRecord[] | null
  /** 清空全部消息（重置世界用）。 */
  reset(): void
}

/**
 * 建一个消息内存态。
 * @param now 取当前时刻（ms）；测试注入假时钟用，默认 Date.now。
 * @returns 内存态对象。
 */
export function createMockState(now: () => number = Date.now, file?: string): MockState {
  /** 每会话的消息列表；key 是 chatId。 */
  const messages = new Map<string, FeedRecord[]>()
  /** 全局递增的消息序号，mid 与 seq 都从它来。 */
  let counter = 0
  if (file && existsSync(file)) {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    counter = saved.counter
    for (const [chatId, records] of saved.messages) messages.set(chatId, records)
  }
  function save(): void {
    if (file) writeJson(file, { counter, messages: [...messages] })
  }

  /**
   * 确保某会话的消息列表存在。
   * @param chatId 会话 id。
   * @returns 消息列表；会话不存在返回 null。
   */
  function bucketOf(chatId: string): FeedRecord[] | null {
    const chat = chatById(chatId)
    if (!chat) return null
    let bucket = messages.get(chatId)
    if (!bucket) {
      bucket = []
      messages.set(chatId, bucket)
    }
    return bucket
  }

  return {
    append(chatId, uin, text) {
      const chat = chatById(chatId)
      if (!chat || !canSend(chat, uin)) return null
      const actor = actorByUin(uin)
      if (!actor) return null
      counter += 1
      const rec: FeedRecord = {
        v: 1,
        chatId,
        kind: chat.kind,
        mid: `mock-${counter}`,
        seq: counter,
        at: now(),
        uid: actor.uin,
        nick: actor.nick,
        role: chat.kind === 'group' ? 'member' : '',
        text,
        segs: text === '' ? [] : ['text'],
        // 与真实网关的归一化口径对齐：消息以 @机器人 开头才算 @ 了机器人
        atBot: /^\s*@Luma\b/.test(text),
        replyTo: null,
        recalled: false,
        src: 'live',
        bf: null,
      }
      const bucket = bucketOf(chatId)
      if (!bucket) return null
      bucket.push(rec)
      save()
      return rec
    },
    read(chatId, limit = 200) {
      const bucket = messages.get(chatId)
      if (bucket === undefined) return chatById(chatId) ? [] : null
      return limit >= bucket.length ? [...bucket] : bucket.slice(bucket.length - limit)
    },
    reset() {
      messages.clear()
      save()
    },
  }
}
