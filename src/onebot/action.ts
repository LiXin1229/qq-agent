// Luma · OneBot v11 HTTP 动作：直连 SnowLuma 的 HTTP 接口发消息。
//
// 这里不建 WebSocket 连接（事件订阅还没重写），只做「调一次动作、看返回值」这一件事。
// 地址与 token 来自 SnowLuma 的配置（见 snowluma/detect.ts 的 readOneBotEndpoint）。

import type { OneBotEndpoint } from './types.js'

/**
 * 调一次 OneBot HTTP 动作。
 * @param endpoint 网关地址（必须有 httpUrl）。
 * @param action 动作名，例如 send_private_msg。
 * @param payload 动作参数。
 * @param timeoutMs 超时（毫秒）。
 * @param signal 调用方的取消信号。
 * @returns 网关返回的 JSON；连不上 / 不是 JSON 时抛错。
 */
export async function callAction(
  endpoint: OneBotEndpoint,
  action: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`
  const timeout = AbortSignal.timeout(timeoutMs)
  const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, '')}/${action}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  })
  const text = await response.text()
  try {
    const json = JSON.parse(text) as unknown
    return json && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  } catch {
    throw new Error(`HTTP ${response.status}：网关返回的不是 JSON`)
  }
}

/**
 * 取网关响应里的一句话（失败时给主人看）。
 * @param json 网关响应。
 * @returns 说明文字；网关没给就用通用措辞。
 */
export function failText(json: Record<string, unknown>): string {
  const message = typeof json.message === 'string' ? json.message : ''
  const wording = typeof json.wording === 'string' ? json.wording : ''
  return message || wording || '网关没有说明原因'
}

/**
 * 把原始错误拼成一行可读文本：带错误类型、消息和 cause（fetch 的真实原因藏在 cause 里）。
 * @param error catch 到的任意值。
 * @returns 一行说明。
 */
export function errorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const cause = (error as { cause?: unknown }).cause
  const causeText = cause instanceof Error ? cause.message : cause ? String(cause) : ''
  return causeText ? `${error.name}: ${error.message}（原因：${causeText}）` : `${error.name}: ${error.message}`
}
