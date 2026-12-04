import type { MessageImage } from './ports.js'

/** 识别支持投递或交给宿主解码的常见图片格式。 */
export function imageMediaType(data: Buffer): MessageImage['mediaType'] | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  const prefix = data.toString('ascii', 0, 6)
  if (prefix === 'GIF87a' || prefix === 'GIF89a') return 'image/gif'
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return undefined
}
