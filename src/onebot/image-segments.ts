/** 兼容 OneBot 的 CQ 字符串，保留图片、文件和 @ 的位置。 */
export function cqSegments(message: string): unknown[] {
  return message.split(/(\[CQ:(?:image|at|file)(?:,[^\]]*)?\])/g).flatMap((part): unknown[] => {
    const segment = /^\[CQ:(image|at|file)(?:,([^\]]*))?\]$/.exec(part)
    if (!segment) {
      const text = part.replace(/\[CQ:[^\]]*\]/g, '')
      return text || part === message ? [{ type: 'text', data: { text } }] : []
    }
    const data: Record<string, string> = {}
    for (const field of (segment[2] ?? '').split(',')) {
      const separator = field.indexOf('=')
      if (separator < 0) continue
      const key = field.slice(0, separator)
      if (!['file', 'url', 'qq', 'name', 'file_name', 'file_id', 'file_hash', 'busid', 'bus_id', 'file_size'].includes(key)) continue
      data[key] = field.slice(separator + 1).replace(/&#44;/g, ',').replace(/&#91;/g, '[')
        .replace(/&#93;/g, ']').replace(/&amp;/g, '&')
    }
    return [{ type: segment[1], data }]
  })
}
