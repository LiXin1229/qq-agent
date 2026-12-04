import type { MessageImage } from '../qq-agent-loop/ports.js'
import { imageMediaType } from '../qq-agent-loop/image-media.js'
import { cqSegments } from './image-segments.js'

const QQ_IMAGE_HOSTS = new Set(['multimedia.nt.qq.com.cn', 'gchat.qpic.cn', 'c2cpicdw.qpic.cn'])

interface ImageFields {
  url?: unknown
  file?: unknown
}

/** 从 OneBot 消息保留有序的图片段，包括缺少下载地址的段。 */
export function messageImages(raw: unknown): ImageFields[] {
  const segments: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? cqSegments(raw) : []
  return segments.flatMap(item => {
    const segment = item as { type?: unknown; data?: ImageFields } | null
    return segment?.type === 'image' ? [segment.data ?? {}] : []
  })
}

/** 只从 QQ 图片服务器下载，边读边执行大小上限。 */
async function download(source: unknown, maxBytes: number, signal: AbortSignal): Promise<MessageImage | null> {
  const url = typeof source === 'string' ? URL.parse(source) : null
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || !QQ_IMAGE_HOSTS.has(url.hostname)) return null

  const response = await fetch(url, { signal, redirect: 'error', headers: { referer: 'https://im.qq.com/' } })
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    return null
  }
  if (!response.body) return null

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const data = Buffer.concat(chunks, size)
  const type = imageMediaType(data)
  return type ? { data, mediaType: type } : null
}

/** 下载原始链接，失效时让 SnowLuma 按图片文件标识刷新一次。 */
export async function readImage(
  image: ImageFields,
  maxBytes: number,
  signal: AbortSignal,
  refresh: (file: string) => Promise<ImageFields | null>,
): Promise<MessageImage | null> {
  const choices = new Set<unknown>()
  const attempt = async (source: unknown) => {
    if (choices.has(source) || signal.aborted) return null
    choices.add(source)
    return download(source, maxBytes, signal).catch(() => null)
  }
  const direct = await attempt(image.url) ?? await attempt(image.file)
  if (direct || signal.aborted || typeof image.file !== 'string' || !/^[\w.{}-]{1,255}$/.test(image.file)) return direct
  const refreshed = await refresh(image.file).catch(() => null)
  return refreshed ? await attempt(refreshed.url) ?? await attempt(refreshed.file) : null
}
