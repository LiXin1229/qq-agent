// 连接闭环自检：假 DSH 宿主 + 假 SnowLuma 网关（HTTP + WS），不需要真的 QQ。
//
// 跑法：npm test
// 覆盖：从 SnowLuma 配置读地址 → WS 连上 → 核对登录号 → 号不对的提示 → 保存配置重连 / 断开 →
//       WS 事件解析进日志 → 日志里没有明文 token。
//
// 依赖 dist/host.js（由 npm test 先 build:host），所以断言的是「DSH 真正会加载的那份产物」。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

/** 网关自称登录的 QQ 号：和测试里配置的机器人号对上 / 对不上都用它。 */
const GATEWAY_UIN = 10001
const GATEWAY_NICK = 'Luma测试号'
const HTTP_TOKEN = 'http-secret-token'
const WS_TOKEN = 'ws-secret-token'

/**
 * 等一下。
 * @param {number} ms 毫秒。
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 反复取值直到为真或超时。
 * @param {() => unknown | Promise<unknown>} probe 探测函数。
 * @param {number} timeoutMs 最长等待。
 * @returns 最后一次的真值；超时给 null。
 */
async function waitFor(probe, timeoutMs = 6000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const value = await probe()
    if (value) return value
    await sleep(100)
  }
  return null
}

/**
 * 组一个服务端 → 客户端的文本帧（服务端帧不加掩码）。
 * @param {string} text 文本。
 * @returns {Buffer} 完整帧。
 */
function wsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const len = payload.length
  let header
  if (len < 126) header = Buffer.from([0x81, len])
  else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

/**
 * 起一个假 OneBot 网关：HTTP 接口 + 正向 WS（握手后推一条私聊事件）。
 * @returns {Promise<{ httpUrl: string, wsUrl: string, close: () => void }>}
 */
async function startGateway() {
  const httpServer = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const action = String(req.url || '').replace(/^\//, '')
      res.setHeader('content-type', 'application/json')
      if (action === 'get_login_info') {
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: GATEWAY_UIN, nickname: GATEWAY_NICK } }))
        return
      }
      res.end(JSON.stringify({ status: 'failed', retcode: 1404, message: `假网关没实现 ${action}` }))
    })
  })
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const httpPort = httpServer.address().port

  const sockets = new Set()
  const wsServer = net.createServer((socket) => {
    socket.once('data', (handshake) => {
      const key = /Sec-WebSocket-Key: (.*)/i.exec(handshake.toString('latin1'))?.[1]?.trim()
      const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      sockets.add(socket)
      socket.on('data', () => {})
      socket.on('error', () => {})
      // 握手后推一条私聊，验证「WS → 事件解析 → 日志」这段是真的通的
      setTimeout(() => {
        socket.write(
          wsTextFrame(
            JSON.stringify({
              post_type: 'message',
              message_type: 'private',
              self_id: GATEWAY_UIN,
              user_id: 20002,
              message: [{ type: 'text', data: { text: '你好 Luma' } }],
              sender: { nickname: '主人' },
            }),
          ),
        )
      }, 200)
    })
    socket.on('error', () => {})
  })
  await new Promise((resolve) => wsServer.listen(0, '127.0.0.1', resolve))
  const wsPort = wsServer.address().port

  return {
    httpUrl: `http://127.0.0.1:${httpPort}`,
    wsUrl: `ws://127.0.0.1:${wsPort}`,
    close() {
      for (const socket of sockets) socket.destroy()
      httpServer.close()
      wsServer.close()
    },
  }
}

/**
 * 起一个假 SnowLuma 控制台：登录换 token、进程列表、注入 / 撤销注入。
 * @param {{ processes?: object[], password?: string }} options 进程列表与控制台密码。
 * @returns {Promise<{ port: number, state: { loaded: number[], unloaded: number[] }, close: () => void }>}
 */
async function startFakeWebui(options = {}) {
  const password = options.password ?? 'Fake-pass-1234'
  const processes = options.processes ?? []
  const state = { loaded: [], unloaded: [] }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const path = String(req.url || '').split('?')[0]
      res.setHeader('content-type', 'application/json')
      if (path === '/api/status') {
        res.end(JSON.stringify({ success: true }))
        return
      }
      if (path === '/api/login') {
        const ok = JSON.parse(body || '{}').password === password
        res.statusCode = ok ? 200 : 401
        res.end(JSON.stringify(ok ? { success: true, token: 'fake-token' } : { success: false, message: '密码不对' }))
        return
      }
      if (req.headers['x-snowluma-token'] !== 'fake-token') {
        res.statusCode = 401
        res.end(JSON.stringify({ message: '需要登录' }))
        return
      }
      if (path === '/api/processes') {
        res.end(JSON.stringify({ list: processes }))
        return
      }
      const load = /^\/api\/processes\/(\d+)\/load$/.exec(path)
      if (load) {
        state.loaded.push(Number(load[1]))
        res.end(JSON.stringify({ success: true }))
        return
      }
      const unload = /^\/api\/processes\/(\d+)\/unload$/.exec(path)
      if (unload) {
        state.unloaded.push(Number(unload[1]))
        res.end(JSON.stringify({ success: true }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ message: '没有这个接口' }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, state, close: () => server.close() }
}

/**
 * 造一个「主人自己解压的 SnowLuma」目录，config/onebot*.json 里写好端口与 token。
 * @param {{ httpUrl: string, wsUrl: string }} gateway 假网关地址。
 * @returns {string} SnowLuma 目录。
 */
function makeSnowLumaDir(gateway) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-snowluma-'))
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), '// 假入口')
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '9.9.9' }))
  writeFileSync(
    join(dir, 'config', 'onebot.json'),
    JSON.stringify({
      networks: {
        httpServers: [
          { enable: true, host: '0.0.0.0', port: Number(new URL(gateway.httpUrl).port), path: '/', accessToken: HTTP_TOKEN },
        ],
        wsServers: [
          { enable: true, host: '127.0.0.1', port: Number(new URL(gateway.wsUrl).port), path: '/', accessToken: WS_TOKEN },
        ],
      },
    }),
  )
  return dir
}

/**
 * 造一个假 DSH 宿主：记录注册的路由，effect 返回的清理函数统一收着。
 * @returns {{ ctx: object, routes: Map<string, Function>, dispose: () => void }}
 */
function makeHost() {
  const routes = new Map()
  const disposers = []
  return {
    routes,
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      effect(install) {
        const disposer = install()
        if (typeof disposer === 'function') disposers.push(disposer)
      },
      on() {
        return () => {}
      },
      get() {
        return undefined
      },
      webServer: {
        register(spec) {
          routes.set(spec.path, spec.handler)
          return () => routes.delete(spec.path)
        },
      },
    },
    dispose() {
      for (const disposer of disposers.splice(0)) {
        try {
          disposer()
        } catch {
          // 清理失败不影响断言
        }
      }
    },
  }
}

/**
 * 建一个独立的数据目录，并写入配置。
 * @param {object} config 配置内容（会写进 config.json）。
 * @returns {string} 数据目录。
 */
function useDataDir(config) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-data-'))
  process.env.LUMA_DATA_DIR = dir
  if (config) writeFileSync(join(dir, 'config.json'), JSON.stringify(config))
  return dir
}

/**
 * 调一次面板接口（直接喂给注册的 handler）。
 * @param {Map<string, Function>} routes 路由表。
 * @param {string} path 路径（不含查询串）。
 * @param {{ method?: string, body?: unknown, url?: string }} options 请求参数。
 * @returns {Promise<any>} 响应体。
 */
function call(routes, path, options = {}) {
  const handler = routes.get(path)
  assert.ok(handler, `路由没注册：${path}`)
  return new Promise((resolve) => {
    const chunks = []
    const req = {
      url: options.url ?? path,
      method: options.method ?? 'GET',
      async *[Symbol.asyncIterator]() {
        if (options.body !== undefined) yield Buffer.from(JSON.stringify(options.body))
      },
    }
    const res = {
      statusCode: 0,
      setHeader() {},
      end(chunk) {
        if (chunk) chunks.push(Buffer.from(String(chunk)))
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      },
    }
    handler(req, res)
  })
}

/**
 * 加载产物（DSH 真正会加载的 dist/host.js）并挂上假宿主。
 * @returns {Promise<{ routes: Map<string, Function>, dispose: () => void }>}
 */
async function mountHost() {
  const host = makeHost()
  const module = await import('../dist/host.js')
  assert.equal(module.name, 'luma')
  module.apply(host.ctx)
  assert.ok(host.routes.has('/luma/api/status'), '状态接口没注册')
  return host
}

let gateway
let snowlumaDir

before(async () => {
  gateway = await startGateway()
  snowlumaDir = makeSnowLumaDir(gateway)
})

after(() => {
  gateway.close()
})

test('从 SnowLuma 配置读出地址、连上 WS 并核对登录号', async () => {
  useDataDir({ botQQ: String(GATEWAY_UIN), snowluma: { dir: snowlumaDir } })
  const host = await mountHost()
  try {
    const connected = await waitFor(async () => {
      const status = await call(host.routes, '/luma/api/status')
      return status.state === 'connected' ? status : null
    })
    assert.ok(connected, '等不到 connected 状态')

    const loggedIn = await waitFor(async () => {
      const status = await call(host.routes, '/luma/api/status')
      return status.login ? status : null
    })
    assert.ok(loggedIn, '没拿到登录号')
    assert.equal(loggedIn.login.uin, String(GATEWAY_UIN))
    assert.equal(loggedIn.login.nickname, GATEWAY_NICK)
    assert.equal(loggedIn.login.mismatch, false)
    assert.equal(loggedIn.problem, '')

    // 地址是从 SnowLuma 配置里自动读的，不是面板填的
    assert.equal(loggedIn.endpoint.wsUrl, gateway.wsUrl)
    assert.equal(loggedIn.endpoint.httpUrl, gateway.httpUrl)
    assert.equal(loggedIn.endpoint.manual, false)
    assert.equal(loggedIn.snowluma.installed, true)
    assert.equal(loggedIn.snowluma.version, '9.9.9')
    assert.equal(loggedIn.snowluma.endpointFound, true)
  } finally {
    host.dispose()
  }
})

test('WS 事件按 OneBot 结构解析进日志', async () => {
  useDataDir({ botQQ: String(GATEWAY_UIN), snowluma: { dir: snowlumaDir } })
  const host = await mountHost()
  try {
    const line = await waitFor(async () => {
      const { logs } = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=50' })
      return (logs || []).find((entry) => entry.text.includes('message/private'))
    })
    assert.ok(line, '日志里没有收到私聊事件')
    assert.match(line.text, /message\/private 20002 ← 20002\(主人\): 你好 Luma/)
  } finally {
    host.dispose()
  }
})

test('连上的号不是机器人号时断开并给出提示', async () => {
  useDataDir({ botQQ: '20002', snowluma: { dir: snowlumaDir } })
  const host = await mountHost()
  try {
    // 号不对就不该继续用这条连接：应该自己断开，并在提示里说清楚是哪个号
    const wrong = await waitFor(async () => {
      const status = await call(host.routes, '/luma/api/status')
      if (status.state !== 'stopped') return null
      return /不是机器人号 20002/.test(status.problem) ? status : null
    })
    assert.ok(wrong, '没识别出号不对并断开')
    assert.match(wrong.problem, new RegExp(`上一次连上的是 ${GATEWAY_UIN}`))
  } finally {
    host.dispose()
  }
})

test('面板保存配置会落盘并重连，断开立即生效', async () => {
  const dataDir = useDataDir(undefined)
  const host = await mountHost()
  try {
    const idle = await call(host.routes, '/luma/api/status')
    assert.equal(idle.state, 'stopped', '没配地址时不应该自己连')
    assert.match(idle.problem, /没填|没找到|没读到/)

    const saved = await call(host.routes, '/luma/api/config', {
      method: 'POST',
      body: { botQQ: String(GATEWAY_UIN), gateway: { wsUrl: gateway.wsUrl } },
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.config.gateway.wsUrl, gateway.wsUrl)

    const disk = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
    assert.equal(disk.gateway.wsUrl, gateway.wsUrl, '配置没写到数据目录')

    const reconnected = await waitFor(async () => {
      const status = await call(host.routes, '/luma/api/status')
      return status.state === 'connected' ? status : null
    })
    assert.ok(reconnected, '保存配置后没重连')

    const off = await call(host.routes, '/luma/api/disconnect', { method: 'POST' })
    assert.equal(off.ok, true)
    const stopped = await call(host.routes, '/luma/api/status')
    assert.equal(stopped.state, 'stopped')
  } finally {
    host.dispose()
  }
})

test('面板可以打开「自动启动」并手动启动 SnowLuma', async () => {
  const dataDir = useDataDir({ botQQ: String(GATEWAY_UIN), snowluma: { dir: snowlumaDir } })
  const host = await mountHost()
  try {
    const saved = await call(host.routes, '/luma/api/config', {
      method: 'POST',
      body: { snowluma: { autoStart: true } },
    })
    assert.equal(saved.config.snowluma.autoStart, true)
    const disk = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
    assert.equal(disk.snowluma.autoStart, true, '开关没写到数据目录')

    // 假网关已经在监听：不该再 spawn 第二个实例，直接报告在运行
    const started = await call(host.routes, '/luma/api/snowluma/start', { method: 'POST' })
    assert.equal(started.ok, true)
    assert.match(started.message, /已经在运行|已启动/)

    const running = await waitFor(async () => {
      const status = await call(host.routes, '/luma/api/status')
      return status.snowluma.running ? status : null
    })
    assert.ok(running, '状态里没显示 SnowLuma 在运行')
    assert.equal(running.snowluma.autoStart, true)
    assert.equal(running.snowluma.starting, false)
  } finally {
    host.dispose()
  }
})

test('接入只给机器人号注入，主人的主号不碰', async () => {
  const webui = await startFakeWebui({
    password: 'fake-pw',
    processes: [
      { pid: 11, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: { uin: '20002', nickname: '主人的号' } },
      { pid: 22, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: { uin: String(GATEWAY_UIN), nickname: GATEWAY_NICK } },
      { pid: 33, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: null },
    ],
  })
  useDataDir({
    botQQ: String(GATEWAY_UIN),
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: 'fake-pw' },
  })
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(result.ok, true, result.message)
    assert.deepEqual(webui.state.loaded, [22], '注入的应该只有机器人号那个进程')

    const list = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(list.ok, true)
    assert.equal(list.list.length, 3)
    assert.equal(list.list.find((item) => item.pid === 22).uin, String(GATEWAY_UIN))
  } finally {
    host.dispose()
    webui.close()
  }
})

test('认不出号的进程连上后不是机器人号：撤销注入并断开', async () => {
  const webui = await startFakeWebui({
    password: 'fake-pw',
    processes: [{ pid: 33, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: null }],
  })
  useDataDir({
    botQQ: '20002',
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: 'fake-pw' },
  })
  const host = await mountHost()
  try {
    const attached = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(attached.ok, true, attached.message)
    assert.deepEqual(webui.state.loaded, [33], '认不出号时也只注入那一个候选进程')

    const undone = await waitFor(() => (webui.state.unloaded.length ? webui.state.unloaded : null))
    assert.deepEqual(undone, [33], '核对发现不是机器人号就该撤销注入')

    const status = await waitFor(async () => {
      const next = await call(host.routes, '/luma/api/status')
      return next.state === 'stopped' ? next : null
    })
    assert.ok(status, '号不对时应该断开连接')
    assert.match(status.problem, /不是机器人号 20002/)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('日志与面板接口里没有明文 token', async () => {
  useDataDir({ botQQ: String(GATEWAY_UIN), snowluma: { dir: snowlumaDir } })
  const host = await mountHost()
  try {
    await waitFor(async () => {
      const status = await call(host.routes, '/luma/api/status')
      return status.state === 'connected'
    })
    const status = await call(host.routes, '/luma/api/status')
    const logs = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=200' })
    const dump = JSON.stringify({ status: status.logs, logs })
    assert.ok(!dump.includes(HTTP_TOKEN), '日志里出现了 HTTP token')
    assert.ok(!dump.includes(WS_TOKEN), '日志里出现了 WS token')
    assert.equal(status.endpoint.httpTokenSet, true)
    assert.equal(status.endpoint.wsTokenSet, true)
  } finally {
    host.dispose()
  }
})
