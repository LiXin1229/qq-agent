// 优先识别代码、链接和转义，避免把其中的符号当作强调标记。
const INLINE_MARKDOWN = new RegExp([
  /\\(?<escaped>[`*_~\[\]<>#+.!-])/,
  /(?<!`)(?<ticks>`+)(?!`)(?<code>.+?)(?<!`)\k<ticks>(?!`)/,
  /\[(?<label>[^\[\]]+)\]\((?<url>https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/,
  /https?:\/\/[^\s<>「」【】]+/,
  /(?<!\*)(?<stars>\*{1,3})(?![\s*])(?<starred>[^*]*?[^\s*])\k<stars>(?!\*)/,
  /(?<!\w)(?<underscores>_{1,3})(?![\s_])(?<underlined>[^_]*?[^\s_])\k<underscores>(?!\w)/,
  /(?<!~)~~(?![\s~])(?<struck>[^~]*?[^\s~])~~(?!~)/,
].map(pattern => pattern.source).join('|'), 'g')

function renderInline(match: RegExpMatchArray): string {
  const { escaped, code, label, url, stars, starred, underscores, underlined, struck } = match.groups!
  if (escaped !== undefined) return escaped
  if (code !== undefined) return code
  if (label !== undefined) return `${formatInline(label)}（${url}）`
  const emphasized = starred ?? underlined
  if (emphasized !== undefined) {
    const content = formatInline(emphasized)
    return (stars ?? underscores)!.length > 1 ? `「${content}」` : content
  }
  if (struck !== undefined) return `（划去：${formatInline(struck)}）`
  return match[0]
}

function formatInline(text: string): string {
  let result = ''
  let offset = 0
  for (const match of text.matchAll(INLINE_MARKDOWN)) {
    const start = match.index!
    result += text.slice(offset, start) + renderInline(match)
    offset = start + match[0].length
  }
  return result + text.slice(offset)
}

/** 将 Agent 常用的 Markdown 排版转成 QQ 可读的纯文本，代码块内保留原文。 */
export function formatQQText(text: string): string {
  let fence: string | undefined
  const lines = text.split(/\r?\n/).flatMap(line => {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
      if (!closing?.startsWith(fence)) return [line]
      fence = undefined
      return []
    }
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (opening && (opening[1]!.startsWith('~') || !opening[2]!.includes('`'))) {
      fence = opening[1]
      return []
    }

    const heading = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1]
    if (heading) return [`【${formatInline(heading)}】`]
    if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) return ['────────']
    return [formatInline(line.replace(/^(\s*)[-+*][ \t]+/, '$1• ').replace(/^ {0,3}>[ \t]+/, '│ '))]
  })
  const formatted = lines.join('\n')
  return formatted.trim() ? formatted : text
}
