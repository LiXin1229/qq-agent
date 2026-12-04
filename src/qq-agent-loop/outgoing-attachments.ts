import { readFile } from 'node:fs/promises'
import type { FeedRecord } from '../qq-msg-store/index.js'
import type { MessageImage, SendTarget } from './ports.js'
import type { ToolRuntime } from './tools.js'
import { imageMediaType } from './image-media.js'

const MAX_IMAGE_BYTES = 5 * 1024 * 1024

type MessageSource = { chatId: string; messageId: string }
type JobSource = { jobId: string; artifactId?: string }
export type Attachment =
  | { type: 'image'; source: (MessageSource & { index: number }) | JobSource }
  | { type: 'file'; source: (MessageSource & { name: string }) | JobSource }

export type Delivery = { status: 'sent' | 'failed' | 'unconfirmed'; mid?: string | null; error?: string; duplicate?: boolean }
export type AttachmentDeliveries = Map<string, Delivery>

function findSource(runtime: ToolRuntime, { chatId, messageId }: MessageSource) {
  if (runtime.canRead?.(chatId) === false) return undefined
  const records = runtime.provider.readMessages(chatId, undefined, { mids: new Set([messageId]) })
    .filter(record => record.chatId === chatId && record.mid === messageId)
  const [record] = records
  return records.length === 1 && record && !record.recalled ? record : undefined
}

function messageCurrent(runtime: ToolRuntime, record: FeedRecord, source: MessageSource) {
  const latest = findSource(runtime, source)
  return latest?.at === record.at && latest.uid === record.uid
}

function unavailable(error: string): Delivery {
  return { status: 'failed', error }
}

export async function deliverAttachments(
  runtime: ToolRuntime, target: SendTarget, text: string, attachments: Attachment[], formatCaption: (text: string) => string,
) {
  const { provider } = runtime
  const owner = provider.ownerUin
  const bot = provider.selfUin
  const current = () => runtime.alive?.() !== false && provider.ownerUin === owner && provider.selfUin === bot
  const writable = () => runtime.canWrite?.(target.chatId) ??
    provider.listContacts().some(contact => contact.chatId === target.chatId && contact.canWrite !== false)
  const delivery = runtime.attachmentDeliveries ?? new Map<string, Delivery>()
  const results: Delivery[] = []
  const images = new Map<string, { image: MessageImage; current: () => boolean; indexes: number[] }>()
  const files: { index: number; attachment: Extract<Attachment, { type: 'file' }>; key: string; current: () => boolean }[] = []
  const allowed = (attachment: Attachment) => current() && writable() && Boolean(
    runtime.isOwnerWake?.() || runtime.canDeliverAttachment?.(target, attachment),
  )
  const textKey = `${target.chatId}\u0000${text}`
  const captionKey = JSON.stringify([target.chatId, 'text', text])
  const sentText = runtime.sentTexts?.get(textKey)
  const previousCaption = delivery.get(captionKey) ?? (sentText === undefined ? undefined : { status: 'sent' as const, mid: sentText })
  const caption = !previousCaption && text ? formatCaption(text) : ''

  for (const [index, attachment] of attachments.entries()) {
    if (!allowed(attachment)) {
      results[index] = unavailable(writable() ? '当前请求未授权发送此附件' : '目标会话未开启写权限')
      continue
    }
    const { source } = attachment
    const reference = 'jobId' in source ? [source.jobId, source.artifactId]
      : [source.chatId, source.messageId, 'index' in source ? source.index : source.name]
    const key = JSON.stringify([target.chatId, attachment.type, reference])
    const previous = delivery.get(key)
    if (previous) {
      results[index] = { ...previous, duplicate: true }
      continue
    }
    if (attachment.type === 'file') {
      files.push({ index, attachment, key, current: () => allowed(attachment) })
      continue
    }
    const pending = images.get(key)
    if (pending) {
      pending.indexes.push(index)
      continue
    }
    try {
      const resolved = await resolveImage(runtime, attachment.source, () => allowed(attachment))
      images.set(key, { ...resolved, indexes: [index] })
    } catch (error) {
      results[index] = unavailable(error instanceof Error ? error.message : '读取原图失败')
    }
  }

  for (const [key, item] of images) {
    if (item.current()) continue
    images.delete(key)
    for (const index of item.indexes) results[index] = unavailable('图片来源或投递授权已失效')
  }
  let textResult: Delivery | undefined = previousCaption ? { ...previousCaption, duplicate: true } : undefined
  let mid = previousCaption?.mid ?? results.find(item => item?.mid !== undefined)?.mid ?? null
  const hasAuthorizedSource = attachments.some(allowed)
  if (images.size || caption) {
    let result: Delivery
    const stillCurrent = () => attachments.some(allowed) && [...images.values()].every(item => item.current())
    try {
      if (!hasAuthorizedSource || !stillCurrent()) {
        result = unavailable('目标会话不可写或本轮附件发送未授权')
      } else {
        const payload = [...images.values()].map(item => item.image)
        const sent = provider.sendImages
          ? await provider.sendImages(target, caption, payload, stillCurrent)
          : await provider.sendMessage(target, caption)
        result = 'ok' in sent && !sent.ok ? unavailable('文字发送失败') : { status: 'sent', mid: sent.mid }
      }
    } catch {
      result = { status: 'unconfirmed', error: 'QQ 网关未确认图文送达，请核对目标会话' }
    }
    for (const [key, item] of images) {
      delivery.set(key, result)
      for (const [position, index] of item.indexes.entries()) results[index] = position ? { ...result, duplicate: true } : result
    }
    if (caption) {
      textResult = result
      if (result.status !== 'failed') delivery.set(captionKey, result)
      if (result.status === 'sent' && typeof result.mid === 'string') runtime.sentTexts?.set(textKey, result.mid)
    }
    mid = result.mid ?? mid
  }

  for (const { index, attachment, key, current } of files) {
    const previous = delivery.get(key)
    if (previous) {
      results[index] = { ...previous, duplicate: true }
      continue
    }
    const resolved = await resolveFile(runtime, attachment.source, current).catch((error: unknown) =>
      unavailable(error instanceof Error ? error.message : '读取文件失败'),
    )
    if ('status' in resolved) {
      results[index] = resolved
    } else if (!resolved.current()) {
      results[index] = unavailable('文件来源或投递授权已失效')
    } else {
      try {
        await provider.sendFile!(target, resolved.file, resolved.current)
        results[index] = { status: 'sent' }
      } catch {
        results[index] = { status: 'unconfirmed', error: 'QQ 网关未确认文件送达，请核对目标会话' }
      }
      delivery.set(key, results[index]!)
    }
  }
  const all = [...results, ...(textResult ? [textResult] : [])]
  const ok = all.every(result => result.status === 'sent')
  return { ok, mid, ...(textResult ? { text: textResult } : {}), attachments: results,
    ...(!ok ? { error: '部分或全部内容未确认送达，请按各项结果处理' } : {}) }
}

async function resolveFile(
  runtime: ToolRuntime, source: Extract<Attachment, { type: 'file' }>['source'], current: () => boolean,
) {
  if (!runtime.provider.sendFile) return unavailable('当前 QQ 网关不支持发送文件')
  if (!current()) return unavailable('文件投递授权已失效')
  if ('jobId' in source) return resolveArtifact(runtime, source, current)
  const record = findSource(runtime, source)
  if (!record?.segs.includes('file')) return unavailable('找不到文件消息，或来源会话不可读、消息已撤回')
  const reader = record.kind === 'group' ? runtime.provider.readGroupFile : runtime.provider.readPrivateFile
  if (!reader) return unavailable('当前 QQ 网关不支持读取此会话的文件')
  const data = await reader.call(runtime.provider, record, source.name, runtime.signal ?? AbortSignal.timeout(120_000))
  return { file: { data, name: source.name }, current: () => current() && messageCurrent(runtime, record, source) }
}

async function resolveImage(
  runtime: ToolRuntime, source: Extract<Attachment, { type: 'image' }>['source'], current: () => boolean,
) {
  const { provider } = runtime
  if (!provider.sendImages) throw new Error('当前 QQ 网关不支持发送图片')
  if ('jobId' in source) {
    const archive = await resolveArtifact(runtime, source, current)
    if (archive.file.bytes > MAX_IMAGE_BYTES) throw new Error('归档图片超过 5 MiB')
    const data = await readFile(archive.file.path, { signal: runtime.signal })
    const mediaType = imageMediaType(data)
    if (!mediaType || data.length > MAX_IMAGE_BYTES) throw new Error('归档图片格式或大小不受支持')
    return { image: { data, mediaType }, current: archive.current }
  }
  const record = findSource(runtime, source)
  if (!provider.readImages || !record || record.segs.filter(segment => segment === 'image').length <= source.index) {
    throw new Error('找不到指定的原图，或来源会话不可读、消息已撤回')
  }
  const stillCurrent = () => current() && messageCurrent(runtime, record, source)
  const [image] = await provider.readImages(record, 1, MAX_IMAGE_BYTES, 'ownerQuery', source.index)
  if (!image || !stillCurrent()) throw new Error('未能读取指定的 QQ 原图')
  return { image, current: stillCurrent }
}

async function resolveArtifact(runtime: ToolRuntime, source: JobSource, current: () => boolean) {
  const active = runtime.store.job(source.jobId)
  const job = active ?? runtime.archivedJob?.(source.jobId)
  const binding = job?.dsh
  if (!job || !binding || binding.ownerUin !== runtime.provider.ownerUin ||
      binding.botUin !== runtime.provider.selfUin || runtime.filePlanBlocked?.(source.jobId)) {
    throw new Error('找不到当前账号可交付的任务')
  }
  const version = source.artifactId ? undefined : active?.dsh?.currentFile
  const id = source.artifactId ?? (version?.status === 'ready' ? version.artifactId : undefined)
  if (!id) throw new Error('当前版本尚未发布，请等待任务完成或指定历史归档 ID')
  const stillCurrent = () => {
    if (!current() || runtime.filePlanBlocked?.(source.jobId)) return false
    const live = runtime.store.job(source.jobId)
    const latest = live ?? runtime.archivedJob?.(source.jobId)
    const latestBinding = latest?.dsh
    return latest?.storageId === job.storageId && latestBinding?.ownerUin === binding.ownerUin &&
      latestBinding.botUin === binding.botUin && latestBinding.artifacts?.includes(id) === true &&
      (!version || (!runtime.currentFileBusy?.(source.jobId) && live?.dsh?.currentFile === version))
  }
  const file = await runtime.files?.artifact(job, id)
  if (!file || !stillCurrent()) throw new Error('归档文件不可用或版本已变更')
  return { file, current: stillCurrent }
}
