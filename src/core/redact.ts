// Luma · 脱敏：token、密码、Cookie 不许原样出现在日志和面板接口里。

/** 固定规则：常见的「看起来就是密钥」的写法，一律抹成 ***。 */
const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // Authorization: Bearer xxx（要先于下面的 key=value，否则只剩 "Bearer" 被抹掉）
  [/(Authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  // key=value / key: value
  [
    /((?:access[_-]?token|token|password|passwd|pwd|secret|api[_-]?key|cookie|authorization)["']?\s*[:=]\s*["']?)([^\s"',;&]{4,})/gi,
    '$1***',
  ],
  // Bearer xxx
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, '$1***'],
  // sk- 开头的密钥
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, 'sk-***'],
  // URL 查询参数里的 token
  [/([?&](?:token|access_token|key)=)[^&\s]+/gi, '$1***'],
]

/** 运行时登记的敏感值（比如当前 OneBot token）：出现就整段替换。 */
const known = new Set<string>()

/**
 * 登记一个敏感值，之后所有日志 / 接口文本里出现它都会被抹掉。
 * @param value 敏感值；短于 6 字符的不登记（太容易误伤正常文本）。
 * @returns 无。
 */
export function registerSecret(value: unknown): void {
  const text = String(value ?? '')
  if (text.length >= 6) known.add(text)
}

/**
 * 把一段文本里已知的敏感值、常见密钥写法全部替换成 ***。
 * @param text 原始文本（任意类型，内部转字符串）。
 * @returns 脱敏后的文本。
 */
export function redact(text: unknown): string {
  let out = String(text ?? '')
  for (const value of known) {
    if (value && out.includes(value)) out = out.split(value).join('***')
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep)
  return out
}
