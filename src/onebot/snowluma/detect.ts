// Luma · SnowLuma 检测：主人自己解压好的那份在不在、它的 OneBot 端口和 token 是多少、网关活没活。
//
// 只「看」不「管」：不下载、不解压、不启动、不替主人同意协议（EULA 5.4 的边界）。
// 启停、注入机器人号放在 manager.ts（下一阶段），这里只提供最小连接闭环要用的读能力。

import net from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { registerSecret } from '../../core/redact.js'
import type { OneBotEndpoint } from '../types.js'

/** SnowLuma 的下载地址：面板上给主人指路用。 */
// export const DOWNLOAD_PAGE = 'https://github.com/SnowLuma/SnowLuma/releases/latest' // 已失效
export const DOWNLOAD_PAGE = 'https://github.com/XingYunStar/snowluma/releases'

/** 安装检测结果：字段恒定存在，装没装看 installed。 */
export interface InstallInfo {
  /** 目录里有没有 index.mjs。 */
  installed: boolean
  /** 没装 / 装得不对的原因；装好了是空串。 */
  reason: string
  /** 规范化后的目录路径。 */
  dir: string
  /** 入口文件绝对路径。 */
  entry: string
  /** 自带的 node.exe；空 = 用宿主进程的 Node 启动。 */
  nodeExe: string
  /** 版本号，读不到就是 '?'。 */
  version: string
}

/** 从 SnowLuma 配置里读出来的网关地址（带 found 表示至少读到一个）。 */
export interface DetectedEndpoint extends OneBotEndpoint {
  found: boolean
}

/**
 * 读 JSON 文件，坏掉就返回 null（SnowLuma 的配置可能被人手改过）。
 * @param file 文件路径。
 * @returns 解析结果或 null。
 */
function readJsonSafe(file: string): unknown {
  try {
    let text = readFileSync(file, 'utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * 取对象上的某个子对象（不是对象就给空对象）。
 * @param value 未知值。
 * @param key 键名。
 * @returns 子对象，保证可安全读属性。
 */
function objectAt(value: unknown, key: string): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {}
  const child = (value as Record<string, unknown>)[key]
  return child && typeof child === 'object' ? (child as Record<string, unknown>) : {}
}

/**
 * 取对象上的字符串字段。
 * @param value 未知值。
 * @param key 键名。
 * @returns 字符串；不是字符串时给空串。
 */
function stringAt(value: unknown, key: string): string {
  if (!value || typeof value !== 'object') return ''
  const child = (value as Record<string, unknown>)[key]
  return typeof child === 'string' ? child : ''
}

/**
 * 取数组里第一个「enable 不为 false」的元素；都没有就退回第一个元素。
 * @param list 未知值（期望是数组）。
 * @returns 找到的元素；没有则 null。
 */
function pickServer(list: unknown): Record<string, unknown> | null {
  if (!Array.isArray(list)) return null
  const items = list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
  return items.find((item) => item.enable !== false) ?? items[0] ?? null
}

/**
 * 检测 SnowLuma 是否装好。
 * @param dir 主人填的目录。
 * @returns 检测结果。
 */
export function detectInstall(dir: string): InstallInfo {
  const target = String(dir || '').trim()
  if (!target) return { installed: false, reason: '还没填 SnowLuma 目录', dir: '', entry: '', nodeExe: '', version: '' }
  if (/[^\x00-\x7f]/.test(target)) {
    return {
      installed: false,
      reason: '目录里有中文，请换成纯英文路径（例如 D:\\SnowLuma）',
      dir: target,
      entry: '',
      nodeExe: '',
      version: '',
    }
  }
  const entry = join(target, 'index.mjs')
  if (!existsSync(entry)) {
    return {
      installed: false,
      reason: `在 ${target} 里没找到 index.mjs，请确认 SnowLuma 目录位置`,
      dir: target,
      entry: '',
      nodeExe: '',
      version: '',
    }
  }
  const nodeExe = join(target, 'node.exe')
  const release = readJsonSafe(join(target, 'release.json'))
  const pkg = readJsonSafe(join(target, 'package.json'))
  const version = stringAt(release, 'version') || stringAt(pkg, 'version') || '?'
  return { installed: true, reason: '', dir: target, entry, nodeExe: existsSync(nodeExe) ? nodeExe : '', version }
}

/**
 * 从 SnowLuma 的配置里读出机器人号的 OneBot HTTP / WS 地址与 token。
 * 单号覆盖文件 onebot_<uin>.json 里 mode=snapshot 时表示「整份快照」，不再和全局叠加。
 * @param dir SnowLuma 目录。
 * @param uin 机器人 QQ 号。
 * @returns 地址；一个都没读到时 found=false。
 */
export function readOneBotEndpoint(dir: string, uin: string): DetectedEndpoint {
  const cfgDir = join(String(dir || '').trim(), 'config')
  const global = readJsonSafe(join(cfgDir, 'onebot.json'))
  const per = readJsonSafe(join(cfgDir, `onebot_${String(uin || '').trim()}.json`))
  const snapshot = stringAt(per, 'mode') === 'snapshot'
  const sources = snapshot ? [per] : [global, per].filter((item) => item !== null)
  let http: Record<string, unknown> | null = null
  let ws: Record<string, unknown> | null = null
  for (const source of sources) {
    const networks = objectAt(source, 'networks')
    const foundHttp = pickServer(networks.httpServers)
    const foundWs = pickServer(networks.wsServers)
    if (foundHttp) http = foundHttp
    if (foundWs) ws = foundWs
  }
  const httpServer: Record<string, unknown> | null = http
  const wsServer: Record<string, unknown> | null = ws

  /**
   * 监听在 0.0.0.0 / :: 时换成本机回环地址。
   * @param server 配置里的服务项。
   * @returns 可用于连接的 host。
   */
  const hostOf = (server: Record<string, unknown> | null): string => {
    const host = stringAt(server, 'host')
    return !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  }

  /**
   * 取服务项里的端口（可能是数字或字符串）。
   * @param server 配置里的服务项。
   * @returns 端口字符串；读不到给空串。
   */
  const portOf = (server: Record<string, unknown> | null): string => {
    if (!server) return ''
    const port = server.port
    return typeof port === 'number' ? String(port) : typeof port === 'string' ? port : ''
  }

  /**
   * 取服务项里的 path（'/' 等于没有）。
   * @param server 配置里的服务项。
   * @returns 以 / 开头的路径或空串。
   */
  const pathOf = (server: Record<string, unknown> | null): string => {
    const path = stringAt(server, 'path')
    return path && path !== '/' ? (path.startsWith('/') ? path : `/${path}`) : ''
  }

  const httpPort = portOf(httpServer)
  const wsPort = portOf(wsServer)
  const httpToken = stringAt(httpServer, 'accessToken')
  const wsToken = stringAt(wsServer, 'accessToken')
  registerSecret(httpToken)
  registerSecret(wsToken)
  return {
    httpUrl: httpPort ? `http://${hostOf(httpServer)}:${httpPort}${pathOf(httpServer)}` : '',
    wsUrl: wsPort ? `ws://${hostOf(wsServer)}:${wsPort}${pathOf(wsServer)}` : '',
    httpToken,
    wsToken,
    found: Boolean(httpPort || wsPort),
  }
}

/**
 * 从地址里拆 host / port（探端口用）。
 * @param url http(s)/ws(s) 地址。
 * @returns host 与 port；解析不出来给 null。
 */
export function endpointHostPort(url: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(String(url || ''))
    const port = Number(parsed.port || (parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 443 : 80))
    return parsed.hostname && port ? { host: parsed.hostname, port } : null
  } catch {
    return null
  }
}

/**
 * 这个端口现在能不能连上（能连 = 有程序在监听）。
 * @param target host 与 port。
 * @param options.timeoutMs 连接超时。
 * @returns 是否连得上。
 */
export function portOpen(
  target: { host: string; port: number },
  options: { timeoutMs?: number } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 800
  return new Promise<boolean>((resolve) => {
    let settled = false
    const socket = net.connect({ host: target.host, port: target.port })
    /**
     * 收尾：保证只 resolve 一次，并销毁探测用的连接。
     * @param value 结果。
     * @returns 无。
     */
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

/**
 * 网关是不是真的活着（不只看端口，而是真能回一次 OneBot 请求）。
 * 用来判断「已经有一个 SnowLuma 在跑，直接复用」。
 * @param endpoint 网关地址。
 * @param options.timeoutMs 超时。
 * @returns 是否可用。
 */
export async function gatewayHealthy(endpoint: OneBotEndpoint, options: { timeoutMs?: number } = {}): Promise<boolean> {
  if (!endpoint.httpUrl) return false
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`
    const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, '')}/get_login_info`, {
      method: 'POST',
      headers,
      body: '{}',
      signal: AbortSignal.timeout(options.timeoutMs ?? 1500),
    })
    const json = (await response.json().catch(() => null)) as { status?: string; retcode?: number } | null
    return Boolean(json && (json.status === 'ok' || json.retcode === 0))
  } catch {
    return false
  }
}
