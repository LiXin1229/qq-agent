// Luma · OneBot 事件接入（分步实现方案第 0 步）：连 SnowLuma 的正向 WS，收全量事件。
//
// 职责刻意收窄：
//   - 只负责「连接 → 收事件 → 回调 onEvent」，不解析、不过滤、不落盘（那是 qq-msg-store/ingress.ts 的事）；
//   - 断线自动重连：指数退避（默认 5s 起步、60s 封顶），每次尝试都现读 endpoint，
//     面板里改了 SnowLuma 目录 / 机器人号，下一轮自动生效；
//   - 「曾经连上过 → 掉线 → 再连上」视为断线窗口，回调 onReconnect({ from, to })，
//     由装配层记缺口并排 reconnect 回补（连接层自己不知道 feed 与回补）；
//   - 登录号核对：事件 self_id 与期望机器人号不符时丢弃该事件并断开，
//     按最长退避重试——主人换回正确的登录号后能自愈；
//   - onReady / onReconnect 都以「登录号核对通过」为前提（配了 expectUin 时以第一条
//     self_id 对得上的事件为准）：连的不是助手自己的号，上层绝不据此拉历史（行为表 S-01）；
//   - token 走 URL 查询参数 access_token：Node 自带的 WebSocket 不支持自定义请求头，
//     OneBot v11 允许查询参数鉴权。
//
// 没配 WS 地址时不是错误：记一条告警后定期重探（用户改好 SnowLuma 配置即自动接上）。

import type { LogSink } from '../core/logger.js'
import type { OnebotEvent } from './types.js'

/** 浏览器式 WebSocket 的最小形态（Node ≥ 22 自带，这里只用到这几个成员）。 */
export interface RawSocket {
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void
}

/** 造一条连接的工厂；默认用全局 WebSocket，测试注入假件。 */
export type SocketFactory = (url: string) => RawSocket

/** 连接目标：从 SnowLuma 配置读出来的 WS 地址与 token。 */
export interface GatewayTarget {
  wsUrl: string
  wsToken: string
}

/** 断线窗口：从检测到掉线到重新连上。 */
export interface ReconnectInfo {
  /** 检测到掉线的时刻（ms）。 */
  from: number
  /** 重新连上的时刻（ms）。 */
  to: number
}

/** 创建事件客户端需要的依赖。 */
export interface EventClientOptions {
  /** 每次尝试都现读（配置改了下一轮生效）。 */
  endpoint: () => GatewayTarget
  /** 收到一个事件就回调（不解析、不过滤——那是 ingress 的事）。 */
  onEvent: (ev: OnebotEvent) => void
  /** 期望的机器人号：事件 self_id 不符时丢弃并断开；空串表示不核对。 */
  expectUin?: string | (() => string)
  /** 第一次「连接就绪且登录号核对通过」时回调（装配层在这里排 restart 回补）。 */
  onReady?: () => void
  /** 曾经就绪过、掉线后再连上且核对通过时回调（装配层记缺口、排 reconnect 回补）。 */
  onReconnect?: (info: ReconnectInfo) => void
  /** 取当前时刻，默认 Date.now；测试注入假时钟。 */
  now?: () => number
  /** 退避 / 探测等待，默认 setTimeout；测试注入免真等。 */
  wait?: (ms: number) => Promise<void>
  /** 重试退避起步间隔（ms），默认 5000。 */
  retryBaseMs?: number
  /** 重试退避封顶（ms），默认 60000。 */
  retryMaxMs?: number
  /** 没配 WS 地址时的重探间隔（ms），默认 30000。 */
  probeMs?: number
  /** 建连超时（ms），默认 10000。 */
  connectTimeoutMs?: number
  /** 造连接的工厂；不传用全局 WebSocket（没有全局对象时客户端不启动并告警）。 */
  socket?: SocketFactory
  /** 日志出口。 */
  log?: LogSink
}

/** 事件客户端出口。 */
export interface EventClient {
  /** 开始连接循环（幂等：已启动再调是空操作）。 */
  start(): void
  /** 停止：断开当前连接并等循环真正退出。 */
  stop(): Promise<void>
  /** 运行时状态快照。 */
  state(): { connected: boolean; attempts: number }
}

/**
 * 真等待：生产环境用，unref 保证不拖住宿主退出。
 * @param ms 毫秒。
 * @returns 到点后 resolve。
 */
function defaultWait(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * 默认连接工厂：用 Node 自带的全局 WebSocket。
 * @returns 工厂；没有全局对象（Node < 22）时返回 null。
 */
function defaultSocketFactory(): SocketFactory | null {
  const candidate = (globalThis as { WebSocket?: unknown }).WebSocket
  if (typeof candidate !== 'function') return null
  const Ctor = candidate as new (url: string) => RawSocket
  return (url: string): RawSocket => new Ctor(url)
}

/**
 * 取地址里的 host:port（日志里只出现这个，不出现 token）。
 * @param url 完整地址。
 * @returns host:port；解析不出来返回原文。
 */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * 把 token 拼进地址查询参数（WebSocket 没法带自定义请求头）。
 * @param wsUrl WS 地址。
 * @param token 访问令牌；空串不拼。
 * @returns 拼好的地址。
 */
function withToken(wsUrl: string, token: string): string {
  const clean = wsUrl.trim()
  if (token === '') return clean
  return `${clean}${clean.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`
}

/**
 * 创建 OneBot 事件客户端。
 * @param options 见 EventClientOptions。
 * @returns 事件客户端。
 */
export function createEventClient(options: EventClientOptions): EventClient {
  const now = options.now ?? Date.now
  const log = options.log
  const retryBaseMs = Math.max(0, options.retryBaseMs ?? 5000)
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? 60_000)
  const probeMs = Math.max(1, options.probeMs ?? 30_000)
  const connectTimeoutMs = Math.max(1, options.connectTimeoutMs ?? 10_000)
  const wait = options.wait ?? defaultWait
  const factory: SocketFactory | null = options.socket ?? defaultSocketFactory()
  /** 取当前配置的机器人号，运行中改号时下一条事件即时采用新值。 */
  const expectedUin = (): string => {
    const expected = options.expectUin
    return (typeof expected === 'function' ? expected() : expected ?? '').trim()
  }

  let started = false
  let stopped = false
  let connected = false
  let attempts = 0
  /** onReady 是否已触发过：触发过之后，「掉线→再连上」才算 onReconnect（而不是第一次就绪）。 */
  let everReady = false
  let warnedNoUrl = false
  /** 已经为哪个地址告过「连不上」：同一地址的连续失败只告警一次，避免退避封顶后每分钟刷一条。 */
  let warnedFailHost = ''
  let consecutiveFails = 0
  let loopDone: Promise<void> = Promise.resolve()
  /** 检测到掉线的时刻；null 表示当前在线或从没连上过。 */
  let disconnectedAt: number | null = null
  /** 当前连接；登错号时要从消息回调里把它关掉。 */
  let current: RawSocket | null = null
  /** stop 时放行所有在等的退避 / 探测。 */
  let release: () => void = () => {}
  const stopSignal = new Promise<void>((resolve) => {
    release = resolve
  })

  /**
   * 等待，但 stop 优先：停客户端不必等完退避。
   * @param ms 本来要等多久。
   * @returns 无。
   */
  async function waitOrStop(ms: number): Promise<void> {
    await Promise.race([wait(ms), stopSignal])
  }

  /**
   * 处理一条推送：JSON → 事件 → onEvent。非 JSON、非事件、登错号都就地丢弃。
   * @param data 一帧原文（只可能是文本帧，二进制帧直接丢）。
   * @returns 该事件是否证明了登录号正确（self_id 与期望一致）——onReady / onReconnect 的触发依据。
   */
  function handleMessage(data: unknown): boolean {
    if (typeof data !== 'string') return false
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      log?.warn('OneBot 推来的不是 JSON，已丢弃')
      return false
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const ev = parsed as Record<string, unknown>
    // echo 是 WS 动作响应（将来在 WS 上调动作才有），不是事件
    if (typeof ev.echo === 'string' && ev.echo !== '') return false
    if (typeof ev.post_type !== 'string') return false

    const expected = expectedUin()
    const self = ev.self_id
    if (expected !== '' && self !== undefined && self !== null && String(self) !== expected) {
      log?.error(`OneBot 登错号：事件 self_id=${String(self)}，期望 ${expected}。断开连接并丢弃该事件`)
      // 按最长退避重试：主人换回正确登录号后能自愈
      consecutiveFails = 99
      try {
        current?.close()
      } catch {
        // 已断开
      }
      return false
    }
    options.onEvent(ev as OnebotEvent)
    // 登录号核对通过的判据：没配 expectUin 无需核对；配了就要有一条 self_id 对得上的事件
    // （没带 self_id 的事件照常投给 onEvent，但证明不了登录号，就绪继续等）
    return expected === '' || (self !== undefined && self !== null)
  }

  /**
   * 连一次并等到它关闭（建连失败也在这条 promise 里收尾）。
   * @param target 连接目标。
   * @returns 连接关闭后 resolve。
   */
  function connectOnce(make: SocketFactory, target: GatewayTarget): Promise<void> {
    return new Promise<void>((resolve) => {
      const url = withToken(target.wsUrl, target.wsToken)
      let sock: RawSocket
      try {
        sock = make(url)
      } catch (err) {
        log?.warn(`OneBot WS 地址不合法，无法连接：${err instanceof Error ? err.message : String(err)}`)
        consecutiveFails += 1
        resolve()
        return
      }
      current = sock
      let settled = false
      let opened = false
      /** 本次连接是否已通过登录号核对（没配 expectUin 时建连即视为通过）。 */
      let verified = expectedUin() === ''

      /**
       * 连接就绪（登录号核对通过才算）：首次触发 onReady；之后每次「掉线→再连上」触发 onReconnect。
       * 核对通过前绝不触发——连的不是助手自己的号时，上层不该据此拉历史（行为表 S-01）。
       * @returns 无。
       */
      const markReady = (): void => {
        const at = now()
        if (!everReady) {
          everReady = true
          log?.info(`OneBot 事件连接已建立：${hostOf(target.wsUrl)}`)
          options.onReady?.()
          return
        }
        const from = disconnectedAt
        if (from !== null) {
          log?.info(`OneBot 事件连接已恢复（断线 ${Math.round((at - from) / 1000)} 秒）`)
          options.onReconnect?.({ from, to: at })
        }
        disconnectedAt = null
      }

      /** 收尾：只 resolve 一次，停掉建连超时定时器。 */
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (current === sock) current = null
        resolve()
      }

      // 建连超时：握手不完就断掉，交给 close 收尾（防止半连接把循环挂死）
      const timer = setTimeout(() => {
        log?.warn(`OneBot WS 建连超时（${connectTimeoutMs}ms），本轮放弃`)
        try {
          sock.close()
        } catch {
          // 已经死了
        }
      }, connectTimeoutMs)
      timer.unref?.()

      sock.addEventListener('open', () => {
        clearTimeout(timer)
        opened = true
        connected = true
        consecutiveFails = 0
        // 连上过就清掉告警记忆：以后再掉线是新一轮故障，值得再告警一次
        warnedFailHost = ''
        // 没配 expectUin 时无从核对，建连即视为就绪；配了就等第一条 self_id 对得上的事件
        if (verified) markReady()
      })

      sock.addEventListener('message', (event) => {
        if (!opened) return
        // 登录号核对通过的第一条事件才触发就绪；登错号（核对不通过）在 handleMessage 里断开
        if (handleMessage(event.data) && !verified) {
          verified = true
          markReady()
        }
      })

      sock.addEventListener('error', () => {
        if (opened) return
        // 同一次故障只告警一条：退避封顶后每轮都刷 warn 会把面板和终端刷满，
        // 排障要的重复信息降级到 debug（面板按级别过滤仍看得到）
        const host = hostOf(target.wsUrl)
        if (warnedFailHost !== host) {
          warnedFailHost = host
          log?.warn(`OneBot WS 连不上：${host}（自动重试中，同一地址连续失败不再重复告警）`)
        } else {
          log?.debug(`OneBot WS 仍连不上：${host}（第 ${consecutiveFails + 1} 次失败）`)
        }
        // 握手被拒（token 不对）时有的实现只发 error 不发 close：
        // 主动收尾，让主循环照常退避重试，别在这条死连接上干等
        try {
          sock.close()
        } catch {
          // 已经死了
        }
        finish()
      })

      sock.addEventListener('close', () => {
        if (opened) {
          opened = false
          connected = false
          disconnectedAt = now()
        } else {
          consecutiveFails += 1
        }
        finish()
      })

      // 停机兜底：某些失败路径（握手被拒后连接被掐断）不保证触发 close，
      // 等它就等成了挂死——stop 时主动收尾，让主循环能退出
      void stopSignal.then(() => {
        try {
          sock.close()
        } catch {
          // 已断开
        }
        finish()
      })
    })
  }

  /**
   * 主循环：读地址 → 连 → 等它断 → 退避 → 再来。
   * @returns 无。
   */
  async function loop(make: SocketFactory): Promise<void> {
    while (!stopped) {
      const target = options.endpoint()
      if (!target.wsUrl) {
        if (!warnedNoUrl) {
          warnedNoUrl = true
          log?.warn('SnowLuma 配置里没读到 OneBot WS 地址：暂时收不到实时事件，配置改好后会自动接上')
        }
        await waitOrStop(probeMs)
        continue
      }
      warnedNoUrl = false
      attempts += 1
      await connectOnce(make, target)
      if (stopped) break
      const backoff = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(consecutiveFails, 30))
      await waitOrStop(backoff)
    }
  }

  return {
    start(): void {
      if (started) return
      started = true
      if (factory === null) {
        log?.error('当前 Node 没有 WebSocket 全局对象，OneBot 事件接入不可用（需要 Node ≥ 22）')
        return
      }
      loopDone = loop(factory)
    },

    async stop(): Promise<void> {
      stopped = true
      release()
      try {
        current?.close()
      } catch {
        // 已断开
      }
      await loopDone
    },

    state(): { connected: boolean; attempts: number } {
      return { connected, attempts }
    },
  }
}
