import { BlockList, isIPv4 } from 'node:net'
import type { FeedRecord } from '../qq-msg-store/index.js'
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
  file_size?: unknown; group_id?: unknown; uploader?: unknown; upload_time?: unknown
}

function messageFiles(raw: unknown): FileFields[] {
  const segments = Array.isArray(raw) ? raw : typeof raw === 'string' ? cqSegments(raw) : []
  return segments.flatMap((item: unknown) => {
    const segment = item as { type?: unknown; data?: FileFields } | null
    return segment?.type === 'file' && segment.data ? [segment.data] : []
  })
}

function onlyFile(files: FileFields[]): FileFields | undefined {
  if (files.length > 1) throw new Error('找到多份符合来源的同名群文件，请确认原文件或重新发送')
  return files[0]
}

/** 优先使用原消息的文件 ID。旧消息缺失时，用上传者、时间和文件名核对群文件列表。 */
async function locateFile(groupId: number, record: FeedRecord, name: string, action: Action) {
  const message = await action('get_msg', { message_id: Number(record.mid) }).catch(() => null) as {
    message_type?: unknown; message_id?: unknown; group_id?: unknown; time?: unknown
    sender?: { user_id?: unknown }; user_id?: unknown; message?: unknown; raw_message?: unknown
  } | null
  if (message && String(message.message_id) === record.mid && message.message_type === 'group' &&
      String(message.sender?.user_id ?? message.user_id) === record.uid &&
      (message.group_id != null ? String(message.group_id) === String(groupId) :
        record.at > 0 && (Number(message.time) === record.at || Number(message.time) === Math.floor(record.at / 1000)))) {
    const match = onlyFile(messageFiles(message.message ?? message.raw_message)
      .filter(file => (file.name ?? file.file_name ?? file.file) === name))
    if (typeof match?.file_id === 'string' && match.file_id) return match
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
  return onlyFile([...matches.values()])
}

function validDownloadUrl(url: URL): boolean {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return false
  const host = url.hostname
  if (host === 'multimedia.nt.qq.com.cn' || host === 'gchat.qpic.cn' ||
      host.endsWith('.ftn.qq.com') || host.endsWith('.weiyun.com')) return true
  // 兼容 OneBot 网关返回的传统 QQ 群文件地址。
  return isIPv4(host) && !nonPublic.check(host) && /^\/ftn_handler\/[a-f\d]{32,}\/?$/i.test(url.pathname)
}

async function download(source: unknown, bytes: number, signal: AbortSignal): Promise<Uint8Array> {
  let url = typeof source === 'string' ? URL.parse(source) : null
  let response: Response | undefined
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    if (!url || !validDownloadUrl(url)) throw new Error('QQ 网关返回了无法使用的群文件下载地址')
    response = await fetch(url, { signal, redirect: 'manual' }).catch(() => undefined)
    if (!response || response.status < 300 || response.status >= 400) break
    const location = response.headers.get('location')
    await response.body?.cancel()
    url = location ? URL.parse(location, url.href) : null
  }
  if (!response?.ok || !response.body) throw new Error('群文件下载失败，文件可能已失效')
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body.cancel()
    throw new Error('群文件超过 25 MiB 下载上限')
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
        throw new Error('群文件超过 25 MiB 下载上限')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!total || (bytes > 0 && bytes !== total)) throw new Error('下载的群文件大小与原文件不符')
  return Buffer.concat(chunks, total)
}

export async function readGroupFile(groupId: number, record: FeedRecord, name: string, action: Action, signal: AbortSignal) {
  const file = await locateFile(groupId, record, name, action)
  if (!file) throw new Error('群文件已失效或找不到与原消息匹配的文件，请重新发送原文件')
  const bytes = Number(file.file_size)
  if (bytes > MAX_BYTES) throw new Error('群文件超过 25 MiB 下载上限')
  const busid = Number(file.busid ?? file.bus_id)
  const data = await action('get_group_file_url', {
    group_id: groupId, file_id: file.file_id, ...(Number.isSafeInteger(busid) ? { busid } : {}),
  }) as { url?: unknown } | null
  return download(data?.url, bytes, signal)
}
