// Luma · 会话读写权限（本层不依赖任何 DSH / OneBot 代码）
//
// 设计见《QQ 消息接收与存储机制》§二：每个会话两个独立开关，
//   读权限 = 允许接收、存储、消费该会话的消息（事件入口第一道闸，管到落盘）；
//   写权限 = 允许向该会话发送任何内容（投递层唯一出口检查）。
//
// 三条硬规则：
//   1. 主人私聊恒为读 + 写，由代码短路保证，不写进 access.json（隐私面最小）；
//   2. 权限一律查内存热表，每次现查当下值，不缓存判定结果（撤销立即生效）；
//   3. 只有 false → true / true → false 才算变更，重复授予不重写文件。

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { LogSink } from '../core/logger.js'
import { dataDir as lumaDataDir, readJson, writeJson } from '../core/store.js'

/** 一个会话的权限记录（access.json 的一格）。 */
export interface ChatPerms {
  /** 读权限：允许接收、存储、消费该会话的消息。 */
  read: boolean
  /** 写权限：允许向该会话发送任何内容。 */
  write: boolean
  /** 读权限授予时刻（ms），历史回补的起点判定用；从未授予为 null。 */
  readGrantedAt: number | null
  /** 写权限授予时刻（ms）。 */
  writeGrantedAt: number | null
  /** 读权限撤销时刻（ms），用来解释「这段时间为什么没有该会话的消息」。 */
  revokedReadAt: number | null
  /** 写权限撤销时刻（ms）。 */
  revokedWriteAt: number | null
}

/** 权限出口：事件入口与投递层只用这几个方法，不碰存储细节。 */
export interface AccessStore {
  /** 该会话现在能不能读（主人私聊恒为 true）。 */
  canRead(chatId: string): boolean
  /** 该会话现在能不能写（主人私聊恒为 true）。 */
  canWrite(chatId: string): boolean
  /** 授予读权限；返回是否真的发生了 false → true（回补队列靠它触发）。 */
  grantRead(chatId: string): { changed: boolean }
  /** 撤销读权限（已存数据保留，只是停止接收与消费）。 */
  revokeRead(chatId: string): { changed: boolean }
  /** 授予写权限。 */
  grantWrite(chatId: string): { changed: boolean }
  /** 撤销写权限（立即生效，投递层下次检查就拒）。 */
  revokeWrite(chatId: string): { changed: boolean }
  /** 列出所有落过盘的会话权限（不含主人私聊），按 chatId 排序。 */
  list(): Array<{ chatId: string } & ChatPerms>
  /** 主人私聊的会话 id（形如 private:10001）；没配主人号时为空串。 */
  ownerChatId(): string
}

/** 创建权限表所需的依赖。 */
export interface AccessOptions {
  /** 数据目录；不传则用 store.ts 的 dataDir()（受 LUMA_DATA_DIR 影响）。 */
  dataDir?: string
  /** 主人 QQ 号（来自配置）；为空时不做「主人私聊恒读写」短路。
   *  传函数时每次现取（面板改号后立即生效，与 Policy 热生效口径一致）。 */
  ownerUin: string | (() => string)
  /** 取当前时刻，默认 Date.now；测试注入假时钟。 */
  now?: () => number
  /** 日志出口；access.json 坏掉时在这里告警。 */
  log?: LogSink
}

/** 文件名：权限落在数据目录下的 access.json。 */
const ACCESS_FILE = 'access.json'

/** 文件内容形状：只有 chats 一层，id 形如 'group:123' / 'private:789'。 */
interface AccessFile {
  chats: Record<string, unknown>
}

/**
 * 造一份空权限：读写都关、四个时刻都空。
 * @returns 新的权限对象（每次调用都是新实例，避免共享引用）。
 */
function emptyPerms(): ChatPerms {
  return {
    read: false,
    write: false,
    readGrantedAt: null,
    writeGrantedAt: null,
    revokedReadAt: null,
    revokedWriteAt: null,
  }
}

/**
 * 把未知值收窄成毫秒时间戳（只认有限数字，其余当 null）。
 * @param value 文件里读到的原始值。
 * @returns 可用的时间戳或 null。
 */
function asTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 把文件里的一格收窄成 ChatPerms，字段类型不对一律按默认值。
 * @param raw access.json 里单个会话的原始值。
 * @returns 收窄后的权限。
 */
function normalizePerms(raw: unknown): ChatPerms {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    read: src.read === true,
    write: src.write === true,
    readGrantedAt: asTime(src.readGrantedAt),
    writeGrantedAt: asTime(src.writeGrantedAt),
    revokedReadAt: asTime(src.revokedReadAt),
    revokedWriteAt: asTime(src.revokedWriteAt),
  }
}

/**
 * 创建权限表：启动时载入 access.json 建内存热表，之后每次变更刷热表 + 原子落盘。
 * @param options 见 AccessOptions。
 * @returns 权限出口。
 */
export function createAccessStore(options: AccessOptions): AccessStore {
  const file = join(options.dataDir ?? lumaDataDir(), ACCESS_FILE)
  const now = options.now ?? Date.now
  const log = options.log

  /**
   * 现取主人私聊的会话 id（配置改号后立即跟随，不缓存）。
   * @returns 形如 private:10001；没配主人号时为空串。
   */
  function currentOwnerId(): string {
    const uin = typeof options.ownerUin === 'function' ? options.ownerUin() : options.ownerUin
    return uin ? `private:${uin}` : ''
  }

  /** 内存热表：事件入口每条消息都要查，所以只查这里、不查磁盘。 */
  const table = new Map<string, ChatPerms>()

  /** readJson 的 fallback 用一个固定对象，靠引用相等判断「文件在但读不出来」。 */
  const fallback: AccessFile = { chats: {} }
  const raw = readJson<AccessFile>(file, fallback)
  if (raw === fallback && existsSync(file)) {
    log?.warn(`access.json 读取失败，已按「全部未授权」处理：${file}`)
  }
  const chats = raw && typeof raw.chats === 'object' && raw.chats !== null ? raw.chats : {}
  for (const [chatId, value] of Object.entries(chats)) table.set(chatId, normalizePerms(value))

  /**
   * 判断是不是主人私聊（恒读写、不可关的那一格）。
   * @param chatId 会话 id。
   * @returns 是主人私聊返回 true。
   */
  function isOwner(chatId: string): boolean {
    const ownerId = currentOwnerId()
    return ownerId !== '' && chatId === ownerId
  }

  /**
   * 取一格权限，没有就按空权限建一格（调用方随后改字段）。
   * @param chatId 会话 id。
   * @returns 热表里的权限对象（可直接改）。
   */
  function ensure(chatId: string): ChatPerms {
    const existing = table.get(chatId)
    if (existing !== undefined) return existing
    const fresh = emptyPerms()
    table.set(chatId, fresh)
    return fresh
  }

  /**
   * 把热表整体写成 access.json（原子写：先临时文件再改名）。
   * @returns 无。
   */
  function persist(): void {
    const out: Record<string, ChatPerms> = {}
    for (const [chatId, perms] of table) out[chatId] = perms
    writeJson(file, { chats: out })
  }

  return {
    canRead(chatId: string): boolean {
      if (isOwner(chatId)) return true
      return table.get(chatId)?.read === true
    },

    canWrite(chatId: string): boolean {
      if (isOwner(chatId)) return true
      return table.get(chatId)?.write === true
    },

    grantRead(chatId: string): { changed: boolean } {
      if (isOwner(chatId) || table.get(chatId)?.read === true) return { changed: false }
      const perms = ensure(chatId)
      perms.read = true
      perms.readGrantedAt = now()
      perms.revokedReadAt = null
      persist()
      return { changed: true }
    },

    revokeRead(chatId: string): { changed: boolean } {
      const perms = table.get(chatId)
      if (isOwner(chatId) || perms?.read !== true) return { changed: false }
      perms.read = false
      perms.revokedReadAt = now()
      persist()
      return { changed: true }
    },

    grantWrite(chatId: string): { changed: boolean } {
      if (isOwner(chatId) || table.get(chatId)?.write === true) return { changed: false }
      const perms = ensure(chatId)
      perms.write = true
      perms.writeGrantedAt = now()
      perms.revokedWriteAt = null
      persist()
      return { changed: true }
    },

    revokeWrite(chatId: string): { changed: boolean } {
      const perms = table.get(chatId)
      if (isOwner(chatId) || perms?.write !== true) return { changed: false }
      perms.write = false
      perms.revokedWriteAt = now()
      persist()
      return { changed: true }
    },

    list(): Array<{ chatId: string } & ChatPerms> {
      const ownerId = currentOwnerId()
      return [...table.entries()]
        .filter(([chatId]) => chatId !== ownerId)
        .map(([chatId, perms]) => ({ chatId, ...perms }))
        .sort((a, b) => (a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0))
    },

    ownerChatId(): string {
      return currentOwnerId()
    },
  }
}
