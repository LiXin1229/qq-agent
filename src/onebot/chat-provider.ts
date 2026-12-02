import { pathToFileURL } from 'node:url'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatProvider } from '../qq-agent-loop/index.js'
import type { LogSink } from '../core/logger.js'
import { fetchFriendHistory, fetchGroupHistory, toFeedRecord, readContext, type FeedRecord, type FeedRuntime } from '../qq-msg-store/index.js'
import { callAction, failText } from './action.js'
import { readGroupFile, readPrivateFile } from './message-files.js'
import { messageImages, readImage } from './images.js'
import { formatQQText } from './qq-text.js'
import type { OneBotEndpoint } from './types.js'
import type { MessageImage, OutgoingFile, SendTarget } from '../qq-agent-loop/ports.js'

interface LiveChatOptions {
  runtime: FeedRuntime
  account: () => { botQQ: string; userQQ: string }
  endpoint: () => OneBotEndpoint
  active: () => boolean
  agentEnabled?: () => boolean
  historyLog?: LogSink
}

export interface SessionContact {
  chatId: string
  name: string
  nickname?: string
}

const ACTION_TIMEOUT_MS = 5000
const SESSION_LIST_TIMEOUT_MS = 15000
const CONTACT_LOOKUP_TIMEOUT_MS = 2500
const CONTACT_CACHE_MS = 30000
const IMAGE_TIMEOUT_MS = 8000
const FILE_TIMEOUT_MS = 120000

/** 从规范会话 ID 中取出数字 QQ 号或群号。 */
function targetId(chatId: string, kind: 'group' | 'private'): number | null {
  if (!chatId.startsWith(kind + ':')) return null
  const id = chatId.slice(kind.length + 1)
  return /^[1-9]\d{0,14}$/.test(id) ? Number(id) : null
}

/** 调用 OneBot 动作并返回成功响应的数据。 */
async function action(endpoint: OneBotEndpoint, name: string, payload: Record<string, unknown>, signal?: AbortSignal,
  timeoutMs = ACTION_TIMEOUT_MS): Promise<unknown> {
  const result = await callAction(endpoint, name, payload, timeoutMs, signal)
  if (result.retcode !== undefined ? result.retcode !== 0 : result.status !== 'ok') {
    throw new Error(failText(result))
  }
  return result.data
}

async function fetchSessionContacts(target: OneBotEndpoint, kind: 'group' | 'private', selfUin: string,
  timeoutMs: number, signal?: AbortSignal): Promise<SessionContact[]> {
  const group = kind === 'group'
  const data = await action(target, group ? 'get_group_list' : 'get_friend_list', {}, signal, timeoutMs)
  if (!Array.isArray(data)) throw new Error(group ? 'QQ 网关返回的群列表无效' : 'QQ 网关返回的好友列表无效')
  return data.flatMap((entry): SessionContact[] => {
    const id = String((group ? entry?.group_id : entry?.user_id) ?? '')
    const chatId = `${kind}:${id}`
    if (targetId(chatId, kind) === null || (!group && id === selfUin)) return []
    const nickname = typeof entry.nickname === 'string' ? entry.nickname.trim() : ''
    const label = group ? entry.group_name : entry.remark
    const name = (typeof label === 'string' ? label.trim() : '') || nickname || id
    return [{ chatId, name, ...(nickname && nickname !== name ? { nickname } : {}) }]
  })
}

/** 连接 Agent 和已授权的真实 QQ 会话，实时事件由消息存储入口分发。 */
export function createLiveChatProvider({ runtime, account, endpoint, active, agentEnabled = () => true, historyLog }: LiveChatOptions) {
  const { access, feed } = runtime
  const listeners = new Set<Parameters<ChatProvider['onMessage']>[0]>()

  /** 核对 HTTP 动作连接的登录号，并提供一个检查连接配置是否仍有效的函数。 */
  const agentActive = () => active() && agentEnabled()
  async function verifyEndpoint(signal?: AbortSignal, available = agentActive) {
    const currentAccount = account()
    const target = endpoint()
    /** 在异步校验后重新确认账号和网关配置，防止旧请求使用已更换的连接。 */
    const isCurrent = (): boolean => {
      if (!available() || account() !== currentAccount) return false
      const current = endpoint()
      return current.httpUrl === target.httpUrl && current.httpToken === target.httpToken
    }
    if (!available() || !target.httpUrl || !currentAccount.botQQ || !currentAccount.userQQ) {
      throw new Error('QQ 网关或账号尚未配置')
    }
    const login = await action(target, 'get_login_info', {}, signal) as { user_id?: unknown } | null | undefined
    if (String(login?.user_id ?? '') !== currentAccount.botQQ) throw new Error('OneBot HTTP 登录号与机器人 QQ 不一致')
    if (!isCurrent()) throw new Error('QQ 连接配置已变更')
    return { target, isCurrent }
  }

  let contactLookup: {
    account: ReturnType<LiveChatOptions['account']>
    target: OneBotEndpoint
    chatIds: string
    expiresAt: number
    names: Promise<Map<string, string>>
  } | undefined

  async function fetchContactNames(contacts: ReturnType<ChatProvider['listContacts']>) {
    const signal = AbortSignal.timeout(CONTACT_LOOKUP_TIMEOUT_MS)
    const names = new Map<string, string>()
    const verified = await verifyEndpoint(signal).catch(() => undefined)
    if (!verified) return names
    const { target, isCurrent } = verified
    const allowed = new Set(contacts.map(contact => contact.chatId))
    const kinds = new Set(contacts.map(contact => contact.kind))
    await Promise.all([...kinds].map(async kind => {
      const directory = await fetchSessionContacts(target, kind, provider.selfUin, CONTACT_LOOKUP_TIMEOUT_MS, signal)
        .catch(() => [])
      for (const { chatId, name } of directory) {
        if (allowed.has(chatId) && chatId !== `${kind}:${name}`) names.set(chatId, name)
      }
    }))
    if (!isCurrent()) return new Map<string, string>()

    await Promise.all(contacts.map(async ({ chatId, kind, name, uin }) => {
      if (kind !== 'private' || name !== chatId || names.has(chatId) || !uin || uin === provider.selfUin ||
          !(access.canRead(chatId) || access.canWrite(chatId)) || signal.aborted) return
      const info = await action(target, 'get_stranger_info', { user_id: Number(uin) }, signal)
        .catch(() => null) as { user_id?: unknown; nickname?: unknown } | null
      if (String(info?.user_id) === uin && typeof info?.nickname === 'string' && info.nickname.trim()) {
        names.set(chatId, info.nickname.trim())
      }
    }))
    return isCurrent() ? names : new Map<string, string>()
  }

  async function deliverMessage(destination: SendTarget, text: string, images: MessageImage[],
    current: () => boolean = () => true) {
    const { kind, chatId } = destination
    const id = targetId(chatId, kind)
    if (id === null) throw new Error(`投递目标无效：${chatId}`)
    if (!access.canWrite(chatId)) throw new Error(`会话未开启写权限：${chatId}`)
    const { target, isCurrent } = await verifyEndpoint()
    if (!isCurrent()) throw new Error('QQ 连接配置已变更')
    if (!access.canWrite(chatId)) throw new Error(`会话未开启写权限：${chatId}`)
    if (!current()) throw new Error('附件来源或本轮发送授权已失效')
    const group = kind === 'group'
    const formatted = text ? formatQQText(text) : ''
    const message = images.length ? [
      ...(formatted ? [{ type: 'text', data: { text: formatted } }] : []),
      ...images.map(image => ({ type: 'image', data: { file: `base64://${Buffer.from(image.data).toString('base64')}` } })),
    ] : formatted
    const at = Date.now()
    const data = await action(target, group ? 'send_group_msg' : 'send_private_msg', {
      [group ? 'group_id' : 'user_id']: id,
      message,
      ...(images.length ? {} : { auto_escape: true }),
    }, undefined, images.length ? FILE_TIMEOUT_MS : ACTION_TIMEOUT_MS) as { message_id?: string | number } | null | undefined
    const mid = data?.message_id == null ? null : String(data.message_id)
    // 已确认发送的消息只写入历史，不走实时消息分发。
    if (isCurrent() && access.canRead(chatId)) {
      feed.append([{
        v: 1, chatId, kind, mid, seq: null, at, uid: provider.selfUin, nick: 'Luma', role: '',
        text: images.length ? [formatted, ...images.map(() => '[图片]')].filter(Boolean).join(' ') : formatted,
        segs: [...(images.length && !formatted ? [] : ['text']), ...images.map(() => 'image')],
        atBot: false, replyTo: null, recalled: false, src: 'live', bf: null,
      }])
    }
    return { ok: true, mid }
  }

  async function deliverFile({ kind, chatId }: SendTarget, file: OutgoingFile, current: () => boolean) {
    const id = targetId(chatId, kind)
    if (id === null) throw new Error(`投递目标无效：${chatId}`)
    const check = () => {
      if (!access.canWrite(chatId)) throw new Error(`会话未开启写权限：${chatId}`)
      if (!current()) throw new Error('附件来源或本轮发送授权已失效')
    }
    check()
    const { target, isCurrent } = await verifyEndpoint()
    let directory: string | undefined
    try {
      let path: string
      if ('path' in file) {
        path = file.path
      } else {
        directory = await mkdtemp(join(tmpdir(), 'luma-qq-upload-'))
        path = join(directory, 'attachment')
        await writeFile(path, file.data, { flag: 'wx' })
      }
      if (!isCurrent()) throw new Error('QQ 连接配置已变更')
      check()
      const group = kind === 'group'
      await action(target, group ? 'upload_group_file' : 'upload_private_file', {
        [group ? 'group_id' : 'user_id']: id, file: pathToFileURL(path).href, name: file.name,
      }, undefined, FILE_TIMEOUT_MS)
    } finally {
      if (directory) await rm(join(directory, 'attachment'), { force: true })
        .then(() => rmdir(directory!)).catch(() => undefined)
    }
  }

  const provider: ChatProvider = {
    get selfUin() {
      return account().botQQ
    },
    get ownerUin() {
      return account().userQQ
    },
    sendMessage(destination, text) {
      return deliverMessage(destination, text, [])
    },
    sendImages: deliverMessage,
    sendFile: deliverFile,
    sendOwnerFile(ownerUin, file, current) {
      const chatId = `private:${ownerUin}`
      return deliverFile({ kind: 'private', chatId }, file,
        () => current() && ownerUin === provider.ownerUin && chatId === access.ownerChatId())
    },
    async notifyTyping(chatId, isReplyPending) {
      const id = targetId(chatId, 'private')
      if (id === null || chatId !== access.ownerChatId() || !access.canWrite(chatId)) return
      const { target } = await verifyEndpoint()
      if (!isReplyPending() || !access.canWrite(chatId)) return
      await action(target, 'set_input_status', { user_id: id, event_type: 1 })
    },
    onMessage(handler) {
      listeners.add(handler)
      return () => { listeners.delete(handler) }
    },
    listContacts() {
      const owner = access.ownerChatId()
      const sessions: { chatId: string; read: boolean; write: boolean }[] = access.list().filter(entry => entry.read || entry.write)
      if (owner) sessions.unshift({ chatId: owner, read: true, write: true })
      return sessions.map(({ chatId, read, write }) => {
        const kind = chatId.startsWith('group:') ? 'group' : 'private'
        const uin = kind === 'private' ? chatId.slice('private:'.length) : null
        const name = read && uin ? readContext(feed, access, chatId, { uid: uin, limit: 1 })[0]?.nick : null
        return { chatId, kind, name: name || chatId, uin, memberCount: null, ownerIn: chatId === owner,
          canRead: read === true, canWrite: write === true }
      })
    },
    async resolveContacts() {
      const contacts = provider.listContacts()
      const currentAccount = account()
      const target = endpoint()
      if (!agentActive() || !target.httpUrl || contacts.length === 0) return contacts
      const chatIds = contacts.map(contact => contact.chatId).sort().join(',')
      if (!contactLookup || contactLookup.account !== currentAccount || contactLookup.chatIds !== chatIds ||
          contactLookup.target.httpUrl !== target.httpUrl || contactLookup.target.httpToken !== target.httpToken ||
          contactLookup.expiresAt <= Date.now()) {
        contactLookup = { account: currentAccount, target, chatIds, expiresAt: Date.now() + CONTACT_CACHE_MS,
          names: fetchContactNames(contacts) }
      }
      const names = await contactLookup.names
      const current = endpoint()
      if (!agentActive() || account() !== currentAccount || current.httpUrl !== target.httpUrl ||
          current.httpToken !== target.httpToken) return provider.listContacts()
      return provider.listContacts().map(contact => ({ ...contact, name: names.get(contact.chatId) ?? contact.name }))
    },
    async listMembers(chatId) {
      const id = targetId(chatId, 'group')
      if (id === null) return null
      if (!access.canRead(chatId)) throw new Error(`会话未开启读权限，无法查看群成员：${chatId}`)
      const { target, isCurrent } = await verifyEndpoint()
      if (!access.canRead(chatId)) throw new Error(`会话未开启读权限，无法查看群成员：${chatId}`)
      const data = await action(target, 'get_group_member_list', { group_id: id })
      if (!isCurrent()) return null
      if (!access.canRead(chatId)) throw new Error(`会话未开启读权限，无法查看群成员：${chatId}`)
      if (!Array.isArray(data)) throw new Error('OneBot 返回的群成员列表无效')
      return data.flatMap((member) => {
        const uin = String(member?.user_id ?? '')
        if (targetId(`private:${uin}`, 'private') === null) return []
        const name = String(member.card || member.nickname || uin)
        return [{ chatId: `private:${uin}`, kind: 'private' as const, name, uin, memberCount: null, ownerIn: uin === provider.ownerUin }]
      })
    },
    readMessages(chatId, limit, filters) {
      return readContext(feed, access, chatId, { ...filters, limit })
    },
    async readGroupFile(record, name, signal) {
      const { chatId, mid } = record
      const id = targetId(chatId, 'group')
      if (id === null || !mid || !/^-?\d+$/.test(mid) || !Number.isSafeInteger(Number(mid))) {
        throw new Error('无效的群文件来源消息')
      }
      const authorized = () => access.canRead(chatId) && !record.recalled &&
        feed.read(chatId, { fromAt: record.at, toAt: record.at })
          .some(message => message.mid === mid && message.uid === record.uid && !message.recalled && message.segs.includes('file'))
      if (!authorized()) throw new Error('群消息不可读取或已撤回')
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(FILE_TIMEOUT_MS)])
      const { target, isCurrent } = await verifyEndpoint(deadline)
      const check = () => {
        deadline.throwIfAborted()
        if (!isCurrent() || !authorized()) throw new Error('QQ 账号或群文件读取权限已变更')
      }
      const data = await readGroupFile(id, record, name, async (method, payload) => {
        check()
        try {
          return await action(target, method, payload, deadline)
        } catch {
          throw new Error('QQ 网关未能获取群文件信息')
        }
      }, deadline)
      check()
      return data
    },
    /** 与 readGroupFile 同构：先核对会话权限与原消息，再经 get_private_file_url 下载私聊文件。 */
    async readPrivateFile(record, name, signal) {
      const { chatId, mid } = record
      const peerId = targetId(chatId, 'private')
      if (peerId === null || !mid || !/^-?\d+$/.test(mid) || !Number.isSafeInteger(Number(mid))) {
        throw new Error('无效的私聊文件来源消息')
      }
      const authorized = () => access.canRead(chatId) && !record.recalled &&
        feed.read(chatId, { fromAt: record.at, toAt: record.at })
          .some(message => message.mid === mid && message.uid === record.uid && !message.recalled && message.segs.includes('file'))
      if (!authorized()) throw new Error('私聊消息不可读取或已撤回')
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(FILE_TIMEOUT_MS)])
      const { target, isCurrent } = await verifyEndpoint(deadline)
      const check = () => {
        deadline.throwIfAborted()
        if (!isCurrent() || !authorized()) throw new Error('QQ 账号或私聊文件读取权限已变更')
      }
      const data = await readPrivateFile(peerId, provider.selfUin, record, name, async (method, payload) => {
        check()
        try {
          return await action(target, method, payload, deadline)
        } catch {
          throw new Error('QQ 网关未能获取私聊文件信息')
        }
      }, deadline)
      check()
      return data
    },
    async readImages(record, limit, maxBytes, source, offset = 0) {
      const { chatId, kind, mid } = record
      const id = targetId(chatId, kind)
      if (id === null || !mid || !/^-?\d+$/.test(mid) || !Number.isSafeInteger(Number(mid))) return []
      const offline = record.src === 'backfill' && (record.bf === 'restart' || record.bf === 'reconnect')
      const ownerQuery = source === 'ownerQuery'
      const liveSubscription = source === 'subscription' && record.src === 'live'
      const canRead = () => {
        if (record.recalled || !access.canRead(chatId) || (kind === 'private' && record.uid !== String(id))) return false
        if (!ownerQuery && !liveSubscription && !offline &&
            (record.src !== 'live' || chatId !== access.ownerChatId() || record.uid !== provider.ownerUin)) return false
        const stored = feed.read(chatId, { fromAt: record.at, toAt: record.at })
          .find(message => message.mid === mid && message.uid === record.uid)
        // 订阅回补可直接从历史分页取消息，独立于 feed 的落盘进度。
        return stored ? !stored.recalled : offline && !ownerQuery
      }
      if (!canRead()) return []

      const signal = AbortSignal.timeout(IMAGE_TIMEOUT_MS)
      const { target, isCurrent } = await verifyEndpoint(signal)
      if (!canRead()) return []
      const message = await action(target, 'get_msg', { message_id: Number(mid) }, signal) as {
        message_id?: unknown; group_id?: unknown; time?: number | string; user_id?: unknown; sender?: { user_id?: unknown };
        message_type?: unknown; message?: unknown; raw_message?: unknown
      } | null
      if (!isCurrent() || !canRead() || message?.message_type !== kind || String(message.message_id) !== mid ||
          String(message.sender?.user_id ?? message.user_id) !== record.uid) return []
      if (kind === 'group') {
        // OneBot 11 的 get_msg 响应不保证包含群号。缺省时，以已定位的会话记录核对发送时间。
        const time = Number(message.time)
        if (message.group_id != null ? String(message.group_id) !== String(id) :
          !(time > 0 && (time === record.at || time === Math.floor(record.at / 1000)))) return []
      }

      const images = await Promise.all(messageImages(message.message ?? message.raw_message).slice(offset, offset + limit)
        .map(image => readImage(image, maxBytes, signal, async file => {
          if (!isCurrent() || !canRead()) return null
          return await action(target, 'get_image', { file }, signal) as { url?: unknown; file?: unknown } | null
        })))
      return isCurrent() && canRead() ? images : []
    },
  }

  return {
    provider,
    async listSessionContacts(kind: 'group' | 'private'): Promise<SessionContact[]> {
      const { target, isCurrent } = await verifyEndpoint(undefined, active)
      const contacts = await fetchSessionContacts(target, kind, provider.selfUin, SESSION_LIST_TIMEOUT_MS)
      if (!isCurrent()) throw new Error('QQ 连接配置已变更')
      return contacts
    },
    async historyPage(chatId: string, _seq: number | undefined, count: number, messageId?: number) {
      if (!access.canRead(chatId)) return []
      historyLog?.debug(`离线订阅回补 ${chatId} 校验网关连接 seq=${_seq ?? '无'} anchor=${messageId ?? '无'} count=${count}`)
      const { target, isCurrent } = await verifyEndpoint()
      const [kind, id] = chatId.split(':')
      const fetch = kind === 'group' ? fetchGroupHistory : fetchFriendHistory
      const page = await fetch(target, id!, { count, messageId, trace: historyLog && { source: 'offline', log: historyLog } })
      if (!isCurrent() || !access.canRead(chatId)) throw new Error('回补期间账号或权限已变更')
      return page.map(msg => toFeedRecord(msg, chatId, 'restart', { selfUin: provider.selfUin }))
    },
    /** 仅分发通过入库权限检查的实时消息。 */
    dispatch(rec: FeedRecord) {
      if (rec.src !== 'live' || !access.canRead(rec.chatId)) return
      for (const handler of listeners) handler(rec)
    },
  }
}
