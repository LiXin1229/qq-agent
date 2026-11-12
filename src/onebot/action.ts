// Luma · OneBot v11 HTTP 动作：直连 SnowLuma 的 HTTP 接口发消息。
//
// 这里不建 WebSocket 连接（事件订阅还没重写），只做「调一次动作、看返回值」这一件事。
// 地址与 token 来自 SnowLuma 的配置（见 snowluma/detect.ts 的 readOneBotEndpoint）。

import type { LogSink } from '../core/logger.js'
import type { OneBotEndpoint } from './types.js'

/** 一次动作调用的结果：给面板的一句话。 */
export interface ActionResult {
  /** 网关有没有接受这次动作。 */
  ok: boolean
  /** 面向主人的说明。 */
  message: string
}

/**
 * 调一次 OneBot HTTP 动作。
 * @param endpoint 网关地址（必须有 httpUrl）。
 * @param action 动作名，例如 send_private_msg。
 * @param payload 动作参数。
 * @param timeoutMs 超时（毫秒）。
 * @returns 网关返回的 JSON；连不上 / 不是 JSON 时抛错。
 */
export async function callAction(
  endpoint: OneBotEndpoint,
  action: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`
  const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, '')}/${action}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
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

/**
 * 用机器人号给某个 QQ 发一条私聊消息。
 * @param endpoint 网关地址（没有 httpUrl 时直接返回失败）。
 * @param userId 接收者的 QQ 号。
 * @param message 消息正文（纯文本）。
 * @param options.timeoutMs 超时（默认 5 秒）。
 * @param options.log 日志出口（传了就把连不上的原始错误记进去）。
 * @returns 发送结果与一句话说明。
 */
export async function sendPrivateMessage(
  endpoint: OneBotEndpoint,
  userId: string,
  message: string,
  options: { timeoutMs?: number; log?: LogSink } = {},
): Promise<ActionResult> {
  if (!endpoint.httpUrl) {
    return { ok: false, message: 'SnowLuma 配置里没读到 OneBot HTTP 地址：在 SnowLuma 控制台里给它开一个 HTTP 服务' }
  }
  const uin = Number(String(userId || '').trim())
  if (!Number.isInteger(uin) || uin <= 0) return { ok: false, message: '接收消息的 QQ 号不合法' }

  let json: Record<string, unknown>
  try {
    json = await callAction(
      endpoint,
      'send_private_msg',
      { user_id: uin, message, auto_escape: true },
      options.timeoutMs ?? 5000,
    )
  } catch (error) {
    // 面板只显示一句话，这里把原始错误（含 fetch 的 cause）进日志，方便排障
    options.log?.error(`send_private_msg 请求失败：${errorDetail(error)}`)
    return { ok: false, message: `没连上 QQ 网关：${(error as Error).message}` }
  }

  const ok = json.status === 'ok' || json.retcode === 0
  return ok ? { ok: true, message: '自测消息已发出' } : { ok: false, message: `发送失败：${failText(json)}` }
}
