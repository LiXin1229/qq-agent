// Luma · agent-loop 对「聊天世界」的全部依赖抽象（纯类型 + 接口，无实现）。
//
// agent-loop（router / loop / tools）只面向这里的 ChatProvider 编程，不认识
// OneBot、SnowLuma 或 qq-msg-store：
//   - 调试模式：注入 src/mock-qq/ 的内存实现（createMockQQ 返回值即实现本接口）；
//   - 真实模式：将来由 onebot action + feed dispatch 组一个实现注入，agent-loop 零改动。
//
// 消息形状复用 qq-msg-store 的 FeedRecord（只 import type，编译后无运行时代码），
// 这样 mock 世界产出的消息和真实网关落盘的消息结构完全一致，agent 消费端不用适配。

import type { FeedRecord } from '../qq-msg-store/index.js'

/** 从 QQ 网关取出的有界图片数据。 */
export interface MessageImage {
  data: Uint8Array
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
}

/** 投递目标：发到某个群，或私聊某人。 */
export interface SendTarget {
  kind: 'group' | 'private'
  chatId: string
}

/** 经过任务存储校验、可交给本机 QQ 网关的文件。 */
export interface OwnerFile {
  path: string
  name: string
}

export type OutgoingFile = OwnerFile | { data: Uint8Array; name: string }

/** DSH 任务的 QQ 文件来源：群文件或私聊文件，由 chatId 前缀区分。 */
export interface GroupFileSource {
  chatId: string
  mid: string
  name: string
}

/** 一个会话（群或私聊）的归一化描述，queryContacts 工具的返回单元。 */
export interface Contact {
  /** 会话类型。 */
  kind: 'group' | 'private'
  /** 会话 id：'group:123' | 'private:789'。 */
  chatId: string
  /** 显示名：群名 / 好友昵称。 */
  name: string
  /** 对方 QQ 号；群聊为 null。 */
  uin: string | null
  /** 群成员数；私聊为 null。 */
  memberCount: number | null
  /** master 是否在这个会话里（主人私聊恒为 true）。 */
  ownerIn: boolean
  /** 会话的读写权限。群成员条目和未提供权限信息的适配层可省略。 */
  canRead?: boolean
  canWrite?: boolean
}

/** ChatProvider：agent-loop 眼里的 QQ。实现方负责保证各方法的返回形状一致。 */
export interface ChatProvider {
  /** 机器人自己的 QQ 号。 */
  readonly selfUin: string
  /** master 的 QQ 号（路由「master 私聊必唤醒」用）。 */
  readonly ownerUin: string
  /** 发一条文字消息；返回投递结果与消息 id。 */
  sendMessage(target: SendTarget, text: string): Promise<{ ok: boolean; mid: string | null }>
  /** 将文字和原图作为同一条 QQ 消息投递。 */
  sendImages?(target: SendTarget, text: string, images: MessageImage[], current: () => boolean): Promise<{ mid: string | null }>
  sendFile?(target: SendTarget, file: OutgoingFile, current: () => boolean): Promise<void>
  /** 从宿主文件系统上传附件到当前主人私聊。 */
  sendOwnerFile?(ownerUin: string, file: OwnerFile, current: () => boolean): Promise<void>
  /** 通知主人私聊正在输入；异步检查后仅在回复仍在处理时发送。 */
  notifyTyping?(chatId: string, isReplyPending: () => boolean): Promise<void>
  /** 订阅新消息事件；返回退订函数。每条消息回调一次，形状与 feed 落盘记录一致。 */
  onMessage(handler: (rec: FeedRecord) => void): () => void
  /** 列出具有读权限或写权限的会话。 */
  listContacts(): Contact[]
  /** 为当前有读权限或写权限的会话补全显示名。 */
  resolveContacts?(): Promise<Contact[]>
  /** 按名称或 ID 查找会话。 */
  searchContacts?(keyword: string): Promise<Contact[]>
  /** 展开某个群的成员；会话不存在或不是群时返回 null。 */
  listMembers(chatId: string): Contact[] | null | Promise<Contact[] | null>
  /** 读取同一会话内符合筛选条件的消息（按时间升序返回最后 limit 条）。 */
  readMessages(chatId: string, limit?: number, filters?: { fromAt?: number; toAt?: number; mids?: ReadonlySet<string> }): FeedRecord[]
  /** 按消息段顺序取图，失败的段保留空位。 */
  readImages?(record: FeedRecord, limit: number, maxBytes: number, source?: 'ownerQuery' | 'subscription', offset?: number): Promise<(MessageImage | null)[]>
  /** 重新核对会话和来源消息后，从网关下载群文件。 */
  readGroupFile?(record: FeedRecord, name: string, signal: AbortSignal): Promise<Uint8Array>
  /** 重新核对会话和来源消息后，从网关下载私聊文件。 */
  readPrivateFile?(record: FeedRecord, name: string, signal: AbortSignal): Promise<Uint8Array>
}
