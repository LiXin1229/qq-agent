// 《QQ 消息接收与存储机制预期行为.md》行为验证表单测 · 共用工具
//
// 目录内 01~09 九个文件按行为表分区逐行 1:1 覆盖（A/F/E/G/S/X/C/W/U）；
// 表中「十、真机一次性验证（V-）」是真机手动清单，无法单测，未建文件。
// 源码是 TypeScript，与 test/*.test.mjs 同一套做法：esbuild 打成临时 ESM 再 import。

import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

/** 机器人 QQ 号：自发消息硬过滤、atBot 判定、登录号核对。 */
export const BOT = '9999'
/** 主人 QQ 号：主人私聊恒读写。 */
export const OWNER = '8000'
/** 固定时刻（ms）：日分片、授予/撤销时刻、信号有效期都从它推。 */
export const NOW = 1_700_000_000_000
/** 消息事件的秒级时间起点（at = time * 1000）。 */
export const BASE_SEC = 1_700_000_000

/**
 * 把指定的 TS 模块打成临时 ESM 并载入，测的是 src 里的实现本身。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
export async function loadSource(relativePath) {
  // 本文件位于 src/qq-msg-store/test/，上溯三级到仓库根，再进 src/。
  const source = fileURLToPath(new URL(`../../../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
  })
  const dir = mkdtempSync(join(tmpdir(), 'luma-behavior-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

/**
 * 造一个临时数据目录（每个用例一份，互不干扰）。
 * @param {string} [prefix] 临时目录前缀。
 * @returns {string} 目录绝对路径。
 */
export function tempDir(prefix = 'luma-behavior') {
  return mkdtempSync(join(tmpdir(), `${prefix}-`))
}

/**
 * 假时钟：时间只随 tick 前进，授予/撤销/分片时刻才能被精确断言。
 * @param {number} [start] 起始毫秒。
 * @returns {{ now: () => number, tick: (ms?: number) => void, set: (ms: number) => void }}
 */
export function clock(start = NOW) {
  let t = start
  return {
    now: () => t,
    tick: (ms = 1000) => {
      t += ms
    },
    set: (ms) => {
      t = ms
    },
  }
}

/**
 * 收集日志的假出口：按级别分桶，告警断言靠它。
 * @returns {{ log: object, lines: Record<string, string[]> }}
 */
export function spyLog() {
  const lines = { debug: [], info: [], warn: [], error: [] }
  const log = {
    debug: (m) => lines.debug.push(String(m)),
    info: (m) => lines.info.push(String(m)),
    warn: (m) => lines.warn.push(String(m)),
    error: (m) => lines.error.push(String(m)),
  }
  return { log, lines }
}

/**
 * 把毫秒时间戳格式成本地日期（yyyy-MM-dd），与 feed 分片文件名同一口径。
 * @param {number} ts 毫秒时间戳。
 * @returns {string} 本地日期字符串。
 */
export function localDayKey(ts) {
  const d = new Date(ts)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * 统计一个目录的磁盘字节数（递归），「未授权不落盘」靠它对账。
 * @param {string} dir 目录绝对路径。
 * @returns {number} 字节数。
 */
export function dirSize(dir) {
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    total += entry.isDirectory() ? dirSize(join(dir, entry.name)) : statSync(join(dir, entry.name)).size
  }
  return total
}

/**
 * 轮询等一个条件成立（代替真 sleep，2 秒还没等到就当失败）。
 * @param {() => boolean} check 条件。
 * @param {string} [what] 失败时的说明。
 * @returns {Promise<void>} 条件成立时结束。
 */
export async function waitFor(check, what = '条件') {
  const deadline = Date.now() + 2000
  for (;;) {
    if (check()) return
    if (Date.now() > deadline) throw new Error(`waitFor 超时：${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/**
 * 造一条网关历史消息：mid / seq / at（=time*1000）三件套。
 * @param {number} id 消息号。
 * @param {object} [over] 覆盖字段。
 * @returns {object} HistoryMsg。
 */
export function msg(id, over = {}) {
  return {
    message_id: id,
    real_id: id,
    message_seq: id,
    time: id,
    user_id: 789,
    message: [{ type: 'text', data: { text: `第${id}条` } }],
    sender: { user_id: 789, nickname: '张三', role: 'member' },
    ...over,
  }
}

/**
 * 造一条群消息事件（默认 group:1、非机器人发送），喂给事件入口。
 * @param {object} [over] 覆盖字段。
 * @returns {object} OnebotEvent。
 */
export function ev(over = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    group_id: 1,
    user_id: 789,
    self_id: Number(BOT),
    message_id: 99,
    message_seq: 99,
    time: 1_700_000_100,
    raw_message: '你好',
    message: [{ type: 'text', data: { text: '你好' } }],
    sender: { user_id: 789, nickname: '张三', card: '', role: 'member' },
    ...over,
  }
}

/**
 * 造一条完整的 feed 记录（字段齐全，覆盖任意字段）。
 * @param {object} [over] 覆盖字段。
 * @returns {object} FeedRecord。
 */
export function rec(over = {}) {
  return {
    v: 1,
    chatId: 'group:1',
    kind: 'group',
    mid: '1',
    seq: 1,
    at: 1000,
    uid: '789',
    nick: '张三',
    role: 'member',
    text: '你好',
    segs: ['text'],
    atBot: false,
    replyTo: null,
    recalled: false,
    src: 'live',
    bf: null,
    ...over,
  }
}

/**
 * 假历史网关：按 chatId 配总数，从最新往回翻页（seq 锚点），记录全部请求。
 * totals 是普通对象，测试中途可改（模拟「断线期间又来了新消息」）。
 * @param {Record<string, number>} totals 每个 chatId 的历史总数。
 * @returns {{ calls: Array<{ chatId: string, seq?: number, count: number }>, fetch: Function }}
 */
export function historyGateway(totals) {
  const calls = []
  const fetch = async (chatId, page) => {
    calls.push({ chatId, ...page })
    const total = totals[chatId] ?? 0
    const top = page.seq === undefined ? total : Math.min(page.seq - 1, total)
    if (top <= 0) return []
    const all = Array.from({ length: total }, (_, i) => msg(i + 1))
    return all.filter((item) => item.message_seq <= top).slice(-page.count)
  }
  return { calls, fetch }
}

/**
 * 假 WebSocket 连接：只实现 gateway.ts 用到的事件模型，不开真端口。
 */
export class FakeSocket {
  /**
   * @param {string} url 连接地址。
   */
  constructor(url) {
    this.url = url
    this.listeners = new Map()
    this.closedTimes = 0
  }

  /**
   * 注册事件监听（open / message / error / close）。
   * @param {string} type 事件名。
   * @param {Function} fn 监听函数。
   * @returns 无。
   */
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }

  /**
   * 触发一个事件（测试手动模拟网关行为）。
   * @param {string} type 事件名。
   * @param {object} [event] 事件对象。
   * @returns 无。
   */
  emit(type, event = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }

  /**
   * 关闭连接（只触发一次 close 事件）。
   * @returns 无。
   */
  close() {
    this.closedTimes += 1
    if (this.closedTimes === 1) this.emit('close')
  }
}

/**
 * 假 socket 工厂：每次连接造一个新 FakeSocket 并记录在案。
 * @returns {{ sockets: FakeSocket[], factory: (url: string) => FakeSocket }}
 */
export function fakeSockets() {
  const sockets = []
  return {
    sockets,
    factory: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
  }
}

/**
 * 放行所有挂起的退避等待（每次只放行当前积压，新的等下一轮）。
 * @param {Array<() => void>} gates 等待句柄。
 * @returns 无。
 */
export function releaseGates(gates) {
  for (const resolve of gates.splice(0)) resolve()
}

/**
 * 造一个只记录注册项的假 webServer，并把面板路由挂上去（与 panel.test.mjs 同口径）。
 * @param {object} runtime 感知层运行时。
 * @param {Function} registerRoutes 注册函数（host/routes 的导出）。
 * @param {object} [control] 控制面，给个空壳即可。
 * @returns {{ routes: Map<string, object> }} 路由表。
 */
export function mountPanel(runtime, registerRoutes, control = {}) {
  const routes = new Map()
  const webServer = {
    register(spec) {
      const key = `${spec.kind}:${spec.path}`
      routes.set(key, { kind: spec.kind, path: spec.path, handler: spec.handler })
      return () => routes.delete(key)
    },
  }
  registerRoutes({
    webServer,
    effect(install) {
      install()
    },
    prefix: '/luma/api',
    control,
    runtime,
  })
  return { routes }
}

/**
 * 按路径找路由处理函数（精确优先，其次前缀）。
 * @param {Map<string, object>} routes 路由表。
 * @param {string} path 请求路径（可能带查询串）。
 * @returns {Function} 处理函数。
 */
export function handlerFor(routes, path) {
  const clean = path.split('?')[0] ?? ''
  const exact = routes.get(`exact:${clean}`)
  if (exact) return exact.handler
  let best = null
  for (const spec of routes.values()) {
    if (spec.kind !== 'prefix') continue
    if (clean !== spec.path && !clean.startsWith(`${spec.path}/`)) continue
    if (best === null || spec.path.length > best.path.length) best = spec
  }
  if (best) return best.handler
  throw new Error(`没有注册这个路由：${path}`)
}

/**
 * 调一次面板接口，等响应写完再解析 JSON（绕过前端直调即此口径）。
 * @param {Map<string, object>} routes 路由表。
 * @param {string} path 请求路径。
 * @param {object} [options] method 与 body。
 * @returns {Promise<object>} 响应 JSON。
 */
export async function apiCall(routes, path, options = {}) {
  const handler = handlerFor(routes, path)
  const body = options.body === undefined ? '' : JSON.stringify(options.body)
  const req = {
    method: options.method ?? 'GET',
    url: path,
    async *[Symbol.asyncIterator]() {
      if (body !== '') yield body
    },
  }
  let done
  const finished = new Promise((resolve) => {
    done = resolve
  })
  const res = {
    statusCode: 0,
    text: '',
    setHeader() {},
    end(text) {
      res.text = text
      done()
    },
  }
  handler(req, res)
  await finished
  return JSON.parse(res.text)
}

/**
 * 读 feed 目录里所有日分片的原文行（跳过空行），磁盘对账用。
 * @param {string} dir 数据目录。
 * @returns {string[]} 每行原文。
 */
export function shardLines(dir) {
  const feedDir = join(dir, 'feed')
  let names = []
  try {
    names = readdirSync(feedDir)
  } catch {
    return []
  }
  const lines = []
  for (const name of names.filter((n) => n.endsWith('.jsonl')).sort()) {
    lines.push(
      ...readFileSync(join(feedDir, name), 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== ''),
    )
  }
  return lines
}

/**
 * 往数据目录预写一份 access.json（让会话「重启前就已授权」，避免授予回补的噪声）。
 * @param {string} dir 数据目录。
 * @param {Record<string, { read?: boolean, write?: boolean }>} chats 会话权限表。
 * @returns 无。
 */
export function writeAccessFile(dir, chats) {
  const out = {}
  for (const [chatId, perms] of Object.entries(chats)) {
    out[chatId] = {
      read: perms.read === true,
      write: perms.write === true,
      readGrantedAt: perms.read === true ? 1 : null,
      writeGrantedAt: perms.write === true ? 1 : null,
      revokedReadAt: null,
      revokedWriteAt: null,
    }
  }
  writeFileSync(join(dir, 'access.json'), JSON.stringify({ chats: out }, null, 2), 'utf8')
}
