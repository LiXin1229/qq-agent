import { BlockList, isIPv4 } from 'node:net'
import type { FeedRecord } from '../qq-msg-store/index.js'
import type { HistoryMsg } from '../qq-msg-store/history.js'
import { cqSegments } from './image-segments.js'

const MAX_BYTES = 25 * 1024 * 1024
const MAX_FOLDERS = 32
const nonPublic = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(address, prefix)

type Action = (name: string, payload: Record<string, unknown>) => Promise<unknown>
type FileFields = {
  name?: unknown; file_name?: unknown; file?: unknown; file_id?: unknown; busid?: unknown; bus_id?: unknown
  file_size?: unknown; file_hash?: unknown; group_id?: unknown; uploader?: unknown; upload_time?: unknown
}
type FileMessage = HistoryMsg & { target_id?: number | string }

function messageFiles(raw: unknown): FileFields[] {
  const segments = Array.isArray(raw) ? raw : typeof raw === 'string' ? cqSegments(raw) : []
  return segments.flatMap((item: unknown) => {
    const segment = item as { type?: unknown; data?: FileFields } | null
    return segment?.type === 'file' && segment.data ? [segment.data] : []
  })
}

function onlyFile(files: FileFields[], label: string): FileFields | undefined {
  if (files.length > 1) throw new Error(`找到多份符合来源的同名${label}，请确认原文件或重新发送`)
  return files[0]
}

function namedFile(message: FileMessage, name: string, label: string) {
  const match = onlyFile(messageFiles(message.message ?? message.raw_message)
    .filter(file => (file.name ?? file.file_name ?? file.file) === name), label)
  if (typeof match?.file_id === 'string' && match.file_id) return { ...match, file_id: match.file_id }
}

function sameTime(message: FileMessage, record: FeedRecord): boolean {
  const time = Number(message.time)
  return record.at > 0 && (time === record.at || time === Math.floor(record.at / 1000))
}

/** 优先使用原消息的文件 ID。旧消息缺失时，用上传者、时间和文件名核对群文件列表。 */
async function locateGroupFile(groupId: number, record: FeedRecord, name: string, action: Action) {
  const message = await action('get_msg', { message_id: Number(record.mid) }).catch(() => null) as FileMessage | null
  if (message && String(message.message_id) === record.mid && message.message_type === 'group' &&
      String(message.sender?.user_id ?? message.user_id) === record.uid &&
      (message.group_id != null ? String(message.group_id) === String(groupId) :
        sameTime(message, record))) {
    const match = namedFile(message, name, '群文件')
    if (match) return match
  }

  const folders = new Set<string>([''])
  const matches = new Map<string, FileFields>()
  let visited = 0
  for (const folder of folders) {
    if (visited === MAX_FOLDERS) throw new Error('群文件目录过多，无法确认唯一来源，请重新发送原文件')
    visited += 1
    const listing = await action(folder ? 'get_group_files_by_folder' : 'get_group_root_files',
      { group_id: groupId, ...(folder ? { folder_id: folder } : {}) }) as {
        files?: FileFields[]; folders?: { folder_id?: unknown }[]
      } | null
    if (!Array.isArray(listing?.files) || !Array.isArray(listing?.folders)) throw new Error('群文件列表不可用')
    for (const file of listing.files) {
      const time = Number(file?.upload_time)
      const at = time > 1e12 ? time : time * 1000
      if (file?.file_name === name && String(file.uploader) === record.uid &&
          (file.group_id == null || String(file.group_id) === String(groupId)) &&
          time > 0 && Math.abs(at - record.at) <= 60_000 && typeof file.file_id === 'string' && file.file_id) {
        matches.set(file.file_id, file)
      }
    }
    for (const entry of listing.folders) {
      if (typeof entry?.folder_id === 'string' && entry.folder_id) folders.add(entry.folder_id)
    }
  }
  return onlyFile([...matches.values()], '群文件')
}

async function locatePrivateFile(peerId: number, selfUin: string, record: FeedRecord, name: string, action: Action) {
  const peer = String(peerId)
  const outgoing = record.uid === selfUin
  if (!outgoing && record.uid !== peer) return

  const matches = (message: FileMessage | null, scoped: boolean): message is FileMessage => {
    if (!message || (message.message_type ?? (scoped ? 'private' : '')) !== 'private' ||
        String(message.message_id ?? message.real_id) !== record.mid ||
        String(message.sender?.user_id ?? message.user_id) !== record.uid ||
        (message.time != null && !sameTime(message, record))) return false
    const recipient = String(message.target_id ?? 0)
    if (recipient !== '0') return recipient === (outgoing ? peer : selfUin)
    return !outgoing || scoped
  }

  const anchor = { message_id: Number(record.mid) }
  const message = await action('get_msg', anchor).catch(() => null) as FileMessage | null
  if (matches(message, false)) {
    const file = namedFile(message, name, '私聊文件')
    if (file) return file
  }

  // get_msg 依赖网关消息缓存，历史接口按对话和消息 ID 查找原件。
  const history = await action('get_friend_msg_history', { user_id: peerId, ...anchor, count: 1 })
    .catch(() => null) as { messages?: FileMessage[] } | null
  const original = Array.isArray(history?.messages) ? history.messages.find(item => matches(item, true)) : undefined
  if (original) return namedFile(original, name, '私聊文件')
}

function validDownloadUrl(url: URL): boolean {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return false
  const host = url.hostname
  if (host === 'multimedia.nt.qq.com.cn' || host === 'gchat.qpic.cn' ||
      host.endsWith('.ftn.qq.com') || host.endsWith('.weiyun.com')) return true
  // 兼容 OneBot 网关返回的传统 QQ 文件地址：群文件走 /ftn_handler/，私聊文件走 /asn.com/qqdownloadftnv5。
  return isIPv4(host) && !nonPublic.check(host) &&
    /^\/(?:ftn_handler\/[a-f\d]{32,}|asn\.com\/qqdownloadftnv5)\/?$/i.test(url.pathname)
}

async function download(source: unknown, bytes: number, label: string, signal: AbortSignal): Promise<Uint8Array> {
  let url = typeof source === 'string' ? URL.parse(source) : null
  let response: Response | undefined
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    if (!url || !validDownloadUrl(url)) throw new Error(`QQ 网关返回了无法使用的${label}下载地址`)
    response = await fetch(url, { signal, redirect: 'manual' }).catch(() => undefined)
    if (!response || response.status < 300 || response.status >= 400) break
    const location = response.headers.get('location')
    await response.body?.cancel()
    url = location ? URL.parse(location, url.href) : null
  }
  if (!response?.ok || !response.body) throw new Error(`${label}下载失败，文件可能已失效`)
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body.cancel()
    throw new Error(`${label}超过 25 MiB 下载上限`)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BYTES) {
        await reader.cancel()
        throw new Error(`${label}超过 25 MiB 下载上限`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!total || (bytes > 0 && bytes !== total)) throw new Error(`下载的${label}大小与原文件不符`)
  return Buffer.concat(chunks, total)
}

export async function readGroupFile(groupId: number, record: FeedRecord, name: string, action: Action, signal: AbortSignal) {
  const file = await locateGroupFile(groupId, record, name, action)
  if (!file) throw new Error('群文件已失效或找不到与原消息匹配的文件，请重新发送原文件')
  const bytes = Number(file.file_size)
  if (bytes > MAX_BYTES) throw new Error('群文件超过 25 MiB 下载上限')
  const busid = Number(file.busid ?? file.bus_id)
  const data = await action('get_group_file_url', {
    group_id: groupId, file_id: file.file_id, ...(Number.isSafeInteger(busid) ? { busid } : {}),
  }) as { url?: unknown } | null
  return download(data?.url, bytes, '群文件', signal)
}

export async function readPrivateFile(peerId: number, selfUin: string, record: FeedRecord, name: string,
  action: Action, signal: AbortSignal) {
  const file = await locatePrivateFile(peerId, selfUin, record, name, action)
  if (!file) throw new Error('找不到与原消息匹配且可下载的私聊文件，请重新发送原文件')
  // get_private_file_url 依赖文件校验值，缺失时网关会直接拒绝。
  if (typeof file.file_hash !== 'string' || !file.file_hash) {
    throw new Error('私聊文件缺少文件校验值，无法下载，请重新发送原文件')
  }
  const bytes = Number(file.file_size)
  if (bytes > MAX_BYTES) throw new Error('私聊文件超过 25 MiB 下载上限')
  const data = await action('get_private_file_url', {
    user_id: peerId, file_id: file.file_id, file_hash: file.file_hash,
  }) as { url?: unknown } | null
  return download(data?.url, bytes, '私聊文件', signal)
}
