/** 兼容 OneBot 的 CQ 字符串，保留图片及其位置，其余 CQ 码仍然省略。 */
export function cqImageSegments(message: string): unknown[] {
  return message.split(/(\[CQ:image(?:,[^\]]*)?\])/g).flatMap((part): unknown[] => {
    const image = /^\[CQ:image(?:,([^\]]*))?\]$/.exec(part)
    if (!image) {
      const text = part.replace(/\[CQ:[^\]]*\]/g, '')
      return text || part === message ? [{ type: 'text', data: { text } }] : []
    }
    const data: { file?: string; url?: string } = {}
    for (const field of (image[1] ?? '').split(',')) {
      const separator = field.indexOf('=')
      if (separator < 0) continue
      const key = field.slice(0, separator)
      if (key !== 'file' && key !== 'url') continue
      data[key] = field.slice(separator + 1).replace(/&#44;/g, ',').replace(/&#91;/g, '[')
        .replace(/&#93;/g, ']').replace(/&amp;/g, '&')
    }
    return [{ type: 'image', data }]
  })
}
