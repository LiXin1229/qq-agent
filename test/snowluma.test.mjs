// SnowLuma 管理自检：假 DSH 宿主 + 假 SnowLuma 控制台，不需要真的 QQ / SnowLuma。
//
// 跑法：npm test
// 覆盖：目录检测 / 配置落盘 / 只给机器人号注入 / 密码自愈与脱敏 / 启停 / 撤销接入 / 自测发送 / 接入对账 / 状态与日志。
//
// 依赖 dist/host.js（由 npm test 先 build:host），所以断言的是「DSH 真正会加载的那份产物」。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

/** 机器人号：测试里配置和假控制台都用它。 */
const BOT_UIN = '10001'
/** 控制台密码：和假控制台对上。 */
const WEBUI_PASSWORD = 'Fake-pass-1234'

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
 * 起一个假 SnowLuma 控制台：登录换 token、进程列表、刷新账号、注入 / 撤销注入。
 * state.processes 可以在用例中途改，用来模拟「QQ 退出」「登错号」；state.offline 用来模拟「SnowLuma 停了」。
 * @param {{ processes?: object[], password?: string, failUnload?: number[] }} options 进程列表、控制台密码与撤销会失败的 pid。
 * @returns {Promise<{ port: number, state: object, close: () => void }>}
 */
async function startFakeWebui(options = {}) {
  const password = options.password ?? WEBUI_PASSWORD
  const failUnload = new Set(options.failUnload ?? [])
  const state = {
    processes: [...(options.processes ?? [])],
    loaded: [],
    unloaded: [],
    refreshed: [],
    logins: 0,
    agreementRequired: false,
    offline: false,
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      if (state.offline) {
        res.destroy()
        return
      }
      const path = String(req.url || '').split('?')[0]
      res.setHeader('content-type', 'application/json')
      if (path === '/api/status') {
        res.end(JSON.stringify({ success: true }))
        return
      }
      if (path === '/api/login') {
        state.logins += 1
        if (state.agreementRequired) {
          res.statusCode = 403
          res.end(JSON.stringify({ success: false, message: '请先阅读并同意用户协议与隐私政策' }))
          return
        }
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
        res.end(JSON.stringify({ list: state.processes }))
        return
      }
      const refresh = /^\/api\/processes\/(\d+)\/refresh$/.exec(path)
      if (refresh) {
        const pid = Number(refresh[1])
        state.refreshed.push(pid)
        const proc = state.processes.find((item) => item.pid === pid) ?? null
        res.end(JSON.stringify({ success: Boolean(proc), process: proc }))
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
        const pid = Number(unload[1])
        if (failUnload.has(pid)) {
          res.end(JSON.stringify({ success: false, message: '撤销失败' }))
          return
        }
        state.unloaded.push(pid)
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
 * 造一个「主人自己解压的 SnowLuma」目录（只有入口和版本号，够检测用）。
 * @param {string} entry index.mjs 的内容；默认是个什么都不做的假入口。
 * @returns {string} SnowLuma 目录。
 */
function makeSnowLumaDir(entry = '// 假入口') {
  const dir = mkdtempSync(join(tmpdir(), 'luma-snowluma-'))
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), entry)
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '9.9.9' }))
  return dir
}

/**
 * 假 SnowLuma 入口：起来后在指定端口上冒充控制台，并写一行 boot.log（用来数启动了几次）。
 * 15 秒后自动退出，防止测试异常退出时留下孤儿进程。
 * @param {number} port 控制台端口。
 * @returns {string} index.mjs 的内容。
 */
function fakeSnowLumaEntry(port) {
  return [
    "import http from 'node:http'",
    "import { appendFileSync } from 'node:fs'",
    "appendFileSync('./boot.log', 'boot\\n')",
    'http.createServer((req, res) => {',
    "  res.setHeader('content-type', 'application/json')",
    "  if (String(req.url).startsWith('/api/status')) { res.end(JSON.stringify({ success: true })); return }",
    "  if (String(req.url).startsWith('/api/login')) { res.end(JSON.stringify({ success: true, token: 'fake-token' })); return }",
    '  res.end(JSON.stringify({ success: true, list: [] }))',
    `}).listen(${port}, '127.0.0.1')`,
    'setTimeout(() => process.exit(0), 15000)',
  ].join('\n')
}

/**
 * 取一个当前空闲的本地端口（分配完立刻释放，给假 SnowLuma 用）。
 * @returns {Promise<number>} 端口号。
 */
async function freePort() {
  const server = http.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

/**
 * 在 SnowLuma 目录里写一份 OneBot HTTP 配置（插件只从这里读网关地址）。
 * @param {string} dir SnowLuma 目录。
 * @param {number} port 假 OneBot HTTP 服务端口。
 * @param {string} token 访问令牌。
 * @returns {void}
 */
function writeOneBotConfig(dir, port, token = 'ob-token-xyz') {
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(
    join(dir, 'config', 'onebot.json'),
    JSON.stringify({ networks: { httpServers: [{ host: '127.0.0.1', port, accessToken: token }] } }),
  )
}

/**
 * 起一个假 OneBot HTTP 网关，记录每次动作调用（路径 / 请求头 / 请求体）。
 * @param {{ response?: unknown, offline?: boolean }} options 网关返回值；offline=true 时直接断连。
 * @returns {Promise<{ port: number, state: object, close: () => void }>}
 */
async function startFakeOneBot(options = {}) {
  const state = {
    calls: [],
    response: options.response ?? { status: 'ok', retcode: 0 },
    offline: options.offline === true,
  }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      let parsed = {}
      try {
        parsed = JSON.parse(body || '{}')
      } catch {
        parsed = {}
      }
      state.calls.push({ path: String(req.url || ''), method: req.method, headers: { ...req.headers }, body: parsed })
      if (state.offline) {
        res.destroy()
        return
      }
      res.setHeader('content-type', 'application/json')
      if (String(req.url).includes('/get_login_info')) {
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 1 } }))
        return
      }
      const value = typeof state.response === 'function' ? state.response(parsed) : state.response
      res.end(JSON.stringify(value))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, state, close: () => server.close() }
}

/**
 * 这个端口上还有没有一个能回话的 HTTP 服务（验证插件卸载时子进程确实被停掉）。
 * @param {number} port 端口。
 * @returns {Promise<boolean>} 还能连上。
 */
async function portReachable(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(400) })
    return response.status > 0
  } catch {
    return false
  }
}

/**
 * 造一份「假控制台已就位」的基础配置。
 * @param {string} dir SnowLuma 目录。
 * @param {number} port 控制台端口。
 * @param {object} patch 覆盖 snowluma 字段。
 * @returns {object} 配置对象。
 */
function baseConfig(dir, port, patch = {}) {
  return {
    botQQ: BOT_UIN,
    userQQ: '10002',
    snowluma: { dir, autoStart: false, webuiPort: port, webuiPassword: WEBUI_PASSWORD, ...patch },
  }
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
async function mountHost(services = {}, plugin) {
  const host = makeHost()
  host.ctx.get = (name) => services[name]
  const module = plugin ?? await import('../dist/host.js')
  assert.equal(module.name, 'luma')
  module.apply(host.ctx)
  assert.ok(host.routes.has('/luma/api/status'), '状态接口没注册')
  return host
}

const snowlumaDir = makeSnowLumaDir()

test('目录检查：有 index.mjs 就认，没有就说清原因', async () => {
  useDataDir(undefined)
  const host = await mountHost()
  try {
    const ok = await call(host.routes, '/luma/api/snowluma/check', {
      url: `/luma/api/snowluma/check?dir=${encodeURIComponent(snowlumaDir)}`,
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.installed, true)
    assert.equal(ok.version, '9.9.9')

    const missing = await call(host.routes, '/luma/api/snowluma/check', {
      url: `/luma/api/snowluma/check?dir=${encodeURIComponent(join(snowlumaDir, 'nope'))}`,
    })
    assert.equal(missing.installed, false)
    assert.match(missing.reason, /index\.mjs/)
  } finally {
    host.dispose()
  }
})

test('清空插件数据：配置和日志回到初始状态', async () => {
  const dataDir = useDataDir({
    botQQ: BOT_UIN,
    userQQ: '10002',
    autoAttach: true,
    snowluma: { dir: snowlumaDir, autoStart: true, webuiPort: 5099, webuiPassword: WEBUI_PASSWORD, passwordAuto: true },
  })
  mkdirSync(join(dataDir, 'logs'), { recursive: true })
  writeFileSync(join(dataDir, 'logs', 'luma-old.log'), '旧日志')
  const host = await mountHost()
  try {
    const reset = await call(host.routes, '/luma/api/reset', { method: 'POST' })
    assert.equal(reset.ok, true)
    assert.equal(reset.config.botQQ, '')
    assert.equal(reset.config.userQQ, '')
    assert.equal(reset.config.snowluma.dir, '')
    assert.equal(existsSync(join(dataDir, 'config.json')), false, 'config.json 应该被删掉')
    assert.equal(existsSync(join(dataDir, 'logs', 'luma-old.log')), false, '旧日志应该被删掉')

    const after = await call(host.routes, '/luma/api/config')
    assert.equal(after.config.botQQ, '')
    assert.equal(after.config.snowluma.autoStart, false)
  } finally {
    host.dispose()
  }
})

test('控制台密码丢了但 SnowLuma 还留着旧凭据：自动删旧凭据并生成新密码', async () => {
  const dir = makeSnowLumaDir()
  writeFileSync(join(dir, 'config', 'webui.json'), JSON.stringify({ pw: '旧密码' }))
  const dataDir = useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir, webuiPort: 1, webuiPassword: '', passwordAuto: false },
  })
  const host = await mountHost()
  try {
    await call(host.routes, '/luma/api/status')
    const healed = await waitFor(async () => {
      const cfg = await call(host.routes, '/luma/api/config')
      return cfg.config.snowluma.webuiPassword ? cfg.config : null
    })
    assert.ok(healed, '应该自动生成并保存新密码')
    assert.equal(healed.snowluma.passwordAuto, true)
    assert.equal(existsSync(join(dir, 'config', 'webui.json')), false, '旧凭据应该被删掉')
    assert.ok(
      readFileSync(join(dataDir, 'config.json'), 'utf8').includes(healed.snowluma.webuiPassword),
      '新密码应该落盘',
    )
  } finally {
    host.dispose()
  }
})

test('保存配置会落盘（目录 / 机器人号 / 自动启动）', async () => {
  const dataDir = useDataDir(undefined)
  const host = await mountHost()
  try {
    const saved = await call(host.routes, '/luma/api/config', {
      method: 'POST',
      body: { botQQ: BOT_UIN, snowluma: { dir: snowlumaDir, autoStart: true } },
    })
    assert.equal(saved.ok, true)
    assert.equal(saved.config.botQQ, BOT_UIN)
    assert.equal(saved.config.snowluma.autoStart, true)

    const disk = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
    assert.equal(disk.snowluma.dir, snowlumaDir, '配置没写到数据目录')
    assert.equal(disk.snowluma.autoStart, true)
  } finally {
    host.dispose()
  }
})

test('接入只给机器人号注入，主人的主号不碰', async () => {
  const webui = await startFakeWebui({
    processes: [
      {
        pid: 11,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: '20002', nickname: '主人的号' },
      },
      {
        pid: 22,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '机器人号' },
      },
      { pid: 33, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: null },
    ],
  })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(result.ok, true, result.message)
    assert.deepEqual(webui.state.loaded, [22], '注入的应该只有机器人号那个进程')

    const list = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(list.ok, true)
    assert.equal(list.list.length, 3)
    assert.equal(list.list.find((item) => item.pid === 22).uin, BOT_UIN)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('切到另一个助理号：先撤销旧注入，再注入新号', async () => {
  const webui = await startFakeWebui({
    processes: [
      {
        pid: 51,
        name: 'QQ.exe',
        injected: true,
        connected: true,
        loggedIn: true,
        account: { uin: '30003', nickname: '旧助理' },
      },
      {
        pid: 52,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '新助理' },
      },
    ],
  })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST', body: { pid: 52 } })
    assert.equal(result.ok, true, result.message)
    assert.deepEqual(webui.state.unloaded, [51], '应该先撤销旧助理号的注入')
    assert.deepEqual(webui.state.loaded, [52], '再注入新助理号')
  } finally {
    host.dispose()
    webui.close()
  }
})

test('切换时撤销旧注入失败：中止本次注入', async () => {
  const webui = await startFakeWebui({
    failUnload: [51],
    processes: [
      {
        pid: 51,
        name: 'QQ.exe',
        injected: true,
        connected: true,
        loggedIn: true,
        account: { uin: '30003', nickname: '旧助理' },
      },
      {
        pid: 52,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '新助理' },
      },
    ],
  })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST', body: { pid: 52 } })
    assert.equal(result.ok, false)
    assert.match(result.message, /撤销 pid 51/)
    assert.deepEqual(webui.state.loaded, [], '撤销失败时不能再注入新号')
  } finally {
    host.dispose()
    webui.close()
  }
})

test('认不出号的进程不止一个时拒绝注入', async () => {
  const webui = await startFakeWebui({
    processes: [
      { pid: 41, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: null },
      { pid: 42, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: null },
    ],
  })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(result.ok, false)
    assert.match(result.message, /认不出/)
    assert.deepEqual(webui.state.loaded, [], '认不出号时宁可不注入')
  } finally {
    host.dispose()
    webui.close()
  }
})

test('机器人号退出登录（唯一进程认不出号）时拒绝接入', async () => {
  const webui = await startFakeWebui({
    processes: [{ pid: 61, name: 'QQ.exe', injected: false, connected: false, loggedIn: false, account: null }],
  })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(result.ok, false)
    assert.match(result.message, /未登录/)
    assert.deepEqual(webui.state.loaded, [], '认不出号时不能注入，也不能谎报已接入')
    const status = await call(host.routes, '/luma/api/status')
    assert.equal(status.snowluma.attach.ok, false)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('状态轮询不登录；密码错误后也不反复尝试', async () => {
  // 假控制台的密码和插件存的不一样：登录必然失败
  const webui = await startFakeWebui({ processes: [], password: '另一个密码-abcd' })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    // 面板每 2 秒轮询一次 /status：只该探「在不在跑」，绝不该打 /api/login
    await call(host.routes, '/luma/api/status')
    await sleep(200)
    assert.equal(webui.state.logins, 0, '状态轮询触发了登录')

    const first = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(first.ok, false)
    assert.match(first.message, /密码/)
    assert.equal(webui.state.logins, 1, '第一次操作应该登录一次')

    // 密码没变，第二次操作不该再打 /api/login（否则会耗尽尝试次数被锁）
    const second = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(second.ok, false)
    assert.equal(webui.state.logins, 1, '密码错误后不该反复尝试登录')
  } finally {
    host.dispose()
    webui.close()
  }
})

test('在 SnowLuma 控制台确认协议后可以直接重试读取进程', async () => {
  const webui = await startFakeWebui()
  webui.state.agreementRequired = true
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    const first = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(first.ok, false)
    assert.match(first.message, /在 SnowLuma 控制台阅读并同意/)
    assert.equal(webui.state.logins, 1)

    webui.state.agreementRequired = false
    const second = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(second.ok, true)
    assert.deepEqual(second.list, [])
    assert.equal(webui.state.logins, 2)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('日志与状态里不出现明文控制台密码', async () => {
  const webui = await startFakeWebui({ processes: [] })
  useDataDir({
    botQQ: BOT_UIN,
    snowluma: { dir: snowlumaDir, webuiPort: webui.port, webuiPassword: WEBUI_PASSWORD },
  })
  const host = await mountHost()
  try {
    // 触发一次控制台登录（会用到密码）
    const listed = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(listed.ok, true)

    const status = await call(host.routes, '/luma/api/status')
    const logs = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=200' })
    const dump = JSON.stringify({ status, logs })
    assert.ok(!dump.includes(WEBUI_PASSWORD), '日志里出现了明文控制台密码')

    // 「显示密码」是唯一会返回密码的地方，且标记为自动生成之外也要能读
    const shown = await call(host.routes, '/luma/api/snowluma/password')
    assert.equal(shown.ok, true)
    assert.equal(shown.password, WEBUI_PASSWORD)
  } finally {
    host.dispose()
    webui.close()
  }
})

// ---------- 启动 / 停止 ----------

test('启动 SnowLuma：目录没装好时拒绝启动，也不会留下进程', async () => {
  useDataDir(baseConfig(join(snowlumaDir, 'nope'), 1))
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/start')
    assert.equal(result.ok, false)
    assert.match(result.message, /index\.mjs/)
    const status = await call(host.routes, '/luma/api/status')
    assert.equal(status.snowluma.owns, false)
  } finally {
    host.dispose()
  }
})

test('启动 SnowLuma：控制台已经在跑时不再起第二个实例', async () => {
  const webui = await startFakeWebui()
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/start')
    assert.equal(result.ok, true)
    assert.match(result.message, /已经在运行/)
    const status = await waitFor(async () => {
      const s = await call(host.routes, '/luma/api/status')
      return s.snowluma.running ? s : null
    })
    assert.ok(status, '状态里应该显示 SnowLuma 在运行')
    assert.equal(status.snowluma.owns, false, '已有实例不该被插件接管')
    assert.equal(status.snowluma.starting, false)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('启动 SnowLuma：真拉起进程时自动生成密码，重复点不重起，卸载只停自己启的那个', async () => {
  const port = await freePort()
  const dir = makeSnowLumaDir(fakeSnowLumaEntry(port))
  const dataDir = useDataDir(baseConfig(dir, port, { webuiPassword: '' }))
  const host = await mountHost()
  try {
    const before = await call(host.routes, '/luma/api/snowluma/password')
    assert.equal(before.password, '')

    const result = await call(host.routes, '/luma/api/snowluma/start')
    assert.equal(result.ok, true, result.message)
    assert.match(result.message, /已启动/)

    const shown = await call(host.routes, '/luma/api/snowluma/password')
    assert.equal(shown.auto, true)
    assert.ok(shown.password.length >= 10, '自动生成的密码至少 10 位')
    assert.match(shown.password, /[a-z]/)
    assert.match(shown.password, /[A-Z]/)
    assert.match(shown.password, /[^A-Za-z0-9\s]/)
    assert.ok(readFileSync(join(dataDir, 'config.json'), 'utf8').includes(shown.password), '新密码要落盘')

    const status = await waitFor(async () => {
      const s = await call(host.routes, '/luma/api/status')
      return s.snowluma.owns ? s : null
    })
    assert.ok(status, '状态里应该显示 owns=true')

    const again = await call(host.routes, '/luma/api/snowluma/start')
    assert.equal(again.ok, true)
    assert.match(again.message, /已经在运行/)
    assert.equal(readFileSync(join(dir, 'boot.log'), 'utf8').trim(), 'boot', '不该 spawn 第二个实例')

    host.dispose()
    const gone = await waitFor(async () => ((await portReachable(port)) ? null : true), 4000)
    assert.ok(gone, '插件卸载后自己启动的 SnowLuma 应该被停掉')
  } finally {
    host.dispose()
  }
})

// ---------- 撤销接入 ----------

test('撤销接入：接入后再调 /snowluma/unload，会撤销刚注入的那一个', async () => {
  const webui = await startFakeWebui({
    processes: [
      {
        pid: 71,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const attached = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(attached.ok, true, attached.message)
    const undone = await call(host.routes, '/luma/api/snowluma/unload', { method: 'POST' })
    assert.equal(undone.ok, true, undone.message)
    assert.deepEqual(webui.state.unloaded, [71])
    const status = await call(host.routes, '/luma/api/status')
    assert.equal(status.snowluma.attach.ok, false)
    assert.match(status.snowluma.attach.message, /已撤销 pid 71/)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('撤销接入：不传 pid 时按机器人号找回，指定 pid 就撤指定那个', async () => {
  const webui = await startFakeWebui({
    processes: [
      {
        pid: 81,
        name: 'QQ.exe',
        injected: true,
        connected: true,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const found = await call(host.routes, '/luma/api/snowluma/unload', { method: 'POST' })
    assert.equal(found.ok, true, found.message)
    assert.deepEqual(webui.state.unloaded, [81])

    const specified = await call(host.routes, '/luma/api/snowluma/unload', { method: 'POST', body: { pid: 82 } })
    assert.equal(specified.ok, true, specified.message)
    assert.deepEqual(webui.state.unloaded, [81, 82])

    webui.state.processes.splice(0)
    const none = await call(host.routes, '/luma/api/snowluma/unload', { method: 'POST' })
    assert.equal(none.ok, false)
    assert.match(none.message, /没有可撤销的接入/)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('撤销接入：控制台撤销失败时不谎报已撤销', async () => {
  const webui = await startFakeWebui({
    failUnload: [91],
    processes: [
      {
        pid: 91,
        name: 'QQ.exe',
        injected: true,
        connected: true,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/unload', { method: 'POST' })
    assert.equal(result.ok, false)
    assert.match(result.message, /撤销失败/)
    assert.deepEqual(webui.state.unloaded, [])
  } finally {
    host.dispose()
    webui.close()
  }
})

// ---------- OneBot HTTP 自测发送 ----------

/** 在指定构建模式下验证真实收发、写权限和模拟消息隔离。 */
async function verifyAgentGateway(t, devMode) {
  let plugin
  if (devMode) {
    const { outputFiles } = await build({
      entryPoints: ['src/host.ts'],
      bundle: true,
      format: 'esm',
      platform: 'node',
      write: false,
      define: { 'process.env.LUMA_DEV_MODE': '"1"' },
    })
    plugin = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  }
  let ws
  class TestSocket extends EventTarget {
    constructor() {
      super()
      queueMicrotask(() => {
        this.dispatchEvent(new Event('open'))
        ws = this
      })
    }
    close() {
      this.dispatchEvent(new Event('close'))
    }
  }
  const originalSocket = globalThis.WebSocket
  globalThis.WebSocket = TestSocket
  t.after(() => {
    if (originalSocket) globalThis.WebSocket = originalSocket
    else delete globalThis.WebSocket
  })
  const httpCalls = []
  const firstReply = Promise.withResolvers()
  const firstTyping = Promise.withResolvers()
  let loginUin = Number(BOT_UIN)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname
    httpCalls.push({ path, headers: options.headers, body: JSON.parse(options.body) })
    if (path === '/set_input_status') {
      await firstTyping.promise
      return Response.json({ retcode: 1404, message: 'unknown action' })
    }
    const data = path === '/get_login_info' ? { user_id: loginUin } : { messages: [], message_id: 42 }
    return Response.json({ retcode: 0, data })
  })
  const dir = makeSnowLumaDir()
  writeFileSync(join(dir, 'config', 'onebot.json'), JSON.stringify({
    networks: {
      httpServers: [{ host: '127.0.0.1', port: 31001, accessToken: 'agent-token' }],
      wsServers: [{ host: '127.0.0.1', port: 31002 }],
    },
  }))
  useDataDir(baseConfig(dir, 0))
  const results = []
  let calls = 0
  const host = await mountHost({
    agentDefaultModel: { currentSelection: () => ({ provider: 'test', model: 'test' }) },
    llm: {
      async *stream({ messages }) {
        const last = messages.at(-1)
        if (last.role === 'tool') {
          results.push(JSON.parse(last.content[0].text))
        } else if (last.content[0].text.includes('测试模拟联调')) {
          yield { type: 'text-delta', text: '模拟回复' }
        } else if (++calls === 1) {
          await firstReply.promise
          yield { type: 'text-delta', text: '收到' }
        } else {
          yield {
            type: 'tool-call-delta',
            name: 'sendMessage',
            argumentsDelta: JSON.stringify({ target: { kind: 'group', chatId: 'group:30001' }, text: '群消息' }),
          }
        }
      },
    },
  }, plugin)
  /** 发一条来自管理员的 OneBot 私聊推送。 */
  function pushOwner(messageId) {
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
      post_type: 'message', message_type: 'private', self_id: Number(BOT_UIN),
      user_id: 10002, message_id: messageId, time: Math.floor(Date.now() / 1000),
      message: '请处理', raw_message: '请处理',
    }) }))
  }
  /** 通过面板接口修改群写权限。 */
  function setGroupWrite(write) {
    return call(host.routes, '/luma/api/access', {
      method: 'PUT', url: '/luma/api/access/group%3A30001', body: { write },
    })
  }
  const waitForOwner = (probe) => waitFor(probe, 10000)
  try {
    assert.equal(host.routes.has('/luma/api/mock/chats'), devMode)
    assert.equal(host.routes.has('/luma/api/agent/state'), devMode)
    assert.ok(await waitFor(() => ws), '应该连到 WebSocket')
    pushOwner(1)
    const typingCalls = () => httpCalls.filter((item) => item.path === '/set_input_status')
    const typing = await waitForOwner(() => typingCalls()[0])
    assert.deepEqual(typing.body, { user_id: 10002, event_type: 1 })
    assert.equal(typing.headers.authorization, 'Bearer agent-token')
    assert.equal(calls, 1, '模型调用不等待输入状态接口返回')
    firstReply.resolve()
    const sent = await waitFor(() => httpCalls.find((item) => item.path === '/send_private_msg'))
    assert.ok(sent, '输入状态接口挂起期间仍应回复管理员私聊')
    assert.deepEqual(sent.body, { user_id: 10002, message: '收到', auto_escape: true })
    assert.equal(sent.headers.authorization, 'Bearer agent-token')
    assert.equal(typingCalls().length, 1)
    firstTyping.resolve()

    assert.equal((await setGroupWrite(true)).write, true)
    pushOwner(2)
    await waitForOwner(() => results.length === 1)
    assert.equal(results[0].ok, true)
    const sentGroups = () => httpCalls.filter((item) => item.path === '/send_group_msg')
    assert.deepEqual(sentGroups().map((item) => item.body), [
      { group_id: 30001, message: '群消息', auto_escape: true },
    ])

    assert.equal((await setGroupWrite(false)).write, false)
    pushOwner(3)
    await waitForOwner(() => results.length === 2)
    assert.match(results[1].error, /未开启写权限/)
    assert.equal(sentGroups().length, 1)

    assert.equal((await setGroupWrite(true)).write, true)
    const authorizedTypingCount = typingCalls().length
    loginUin = 90001
    pushOwner(4)
    await waitForOwner(() => results.length === 3)
    assert.match(results[2].error, /登录号与机器人 QQ 不一致/)
    assert.equal(sentGroups().length, 1)
    assert.equal(typingCalls().length, authorizedTypingCount)

    if (devMode) {
      const previousCalls = httpCalls.filter((item) => item.path.startsWith('/send_')).length
      const reply = await call(host.routes, '/luma/api/mock/send', {
        method: 'POST',
        body: { chatId: 'private:10000', senderUin: '10000', text: '测试模拟联调' },
      })
      assert.equal(reply.ok, true)
      assert.ok(await waitForOwner(async () => {
        const { chats } = await call(host.routes, '/luma/api/mock/chats')
        return chats.some((chat) => chat.chatId === 'private:10000' && chat.last?.text === '模拟回复')
      }))
      assert.equal(httpCalls.filter((item) => item.path.startsWith('/send_')).length, previousCalls)
      assert.equal(typingCalls().length, authorizedTypingCount)
    }
  } finally {
    firstReply.resolve()
    firstTyping.resolve()
    host.dispose()
  }
}

test('生产 Agent 从 OneBot 实时收发，群聊写权限撤销后立即拒发', (t) => verifyAgentGateway(t, false))
test('开发 Agent 同时接入 OneBot 和独立的模拟 QQ', (t) => verifyAgentGateway(t, true))

test('自测发送：走 SnowLuma 配置里的 OneBot HTTP 地址，把消息发给管理员号', async () => {
  const webui = await startFakeWebui()
  const onebot = await startFakeOneBot()
  const dir = makeSnowLumaDir()
  writeOneBotConfig(dir, onebot.port, 'ob-token-xyz')
  useDataDir(baseConfig(dir, webui.port))
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/test-send')
    assert.equal(result.ok, true, result.message)
    assert.equal(result.message, '自测消息已发出')

    const sent = onebot.state.calls.find((item) => item.path === '/send_private_msg')
    assert.ok(sent, '应该真的调了 send_private_msg')
    assert.equal(sent.method, 'POST')
    assert.equal(sent.body.user_id, 10002)
    assert.equal(sent.body.auto_escape, true)
    assert.match(sent.body.message, /【Luma 自测】/)
    assert.equal(sent.headers.authorization, 'Bearer ob-token-xyz')
  } finally {
    host.dispose()
    webui.close()
    onebot.close()
  }
})

test('自测发送：号码、网关返回和网关连不上都给出能操作的原因', async () => {
  const webui = await startFakeWebui()
  const onebot = await startFakeOneBot()
  const dir = makeSnowLumaDir()
  writeOneBotConfig(dir, onebot.port)
  const cfg = baseConfig(dir, webui.port)
  cfg.botQQ = ''
  cfg.userQQ = ''
  useDataDir(cfg)
  const host = await mountHost()
  try {
    const noBot = await call(host.routes, '/luma/api/snowluma/test-send')
    assert.equal(noBot.ok, false)
    assert.match(noBot.message, /机器人 QQ 号要 5~11 位纯数字/)

    await call(host.routes, '/luma/api/config', { method: 'POST', body: { botQQ: BOT_UIN, userQQ: BOT_UIN } })
    const same = await call(host.routes, '/luma/api/snowluma/test-send')
    assert.equal(same.ok, false)
    assert.match(same.message, /不能相同/)

    await call(host.routes, '/luma/api/config', { method: 'POST', body: { userQQ: '10002' } })
    onebot.state.response = { status: 'failed', retcode: 100, message: '号不对' }
    const failed = await call(host.routes, '/luma/api/snowluma/test-send')
    assert.equal(failed.ok, false)
    assert.match(failed.message, /发送失败：号不对/)

    onebot.state.offline = true
    const offline = await call(host.routes, '/luma/api/snowluma/test-send')
    assert.equal(offline.ok, false)
    assert.match(offline.message, /没连上 QQ 网关/)
  } finally {
    host.dispose()
    webui.close()
    onebot.close()
  }
})

test('自测发送：目录、运行状态、网关地址三道前置检查都在发送前拦住', async () => {
  const onebot = await startFakeOneBot()
  const dir = makeSnowLumaDir()

  useDataDir(baseConfig(join(dir, 'nope'), 1))
  const badDirHost = await mountHost()
  try {
    const result = await call(badDirHost.routes, '/luma/api/snowluma/test-send')
    assert.equal(result.ok, false)
    assert.match(result.message, /index\.mjs/)
  } finally {
    badDirHost.dispose()
  }

  const noEndpointDir = makeSnowLumaDir()
  useDataDir(baseConfig(noEndpointDir, 1))
  const stoppedHost = await mountHost()
  try {
    const result = await call(stoppedHost.routes, '/luma/api/snowluma/test-send')
    assert.equal(result.ok, false)
    assert.match(result.message, /SnowLuma 没在运行/)
  } finally {
    stoppedHost.dispose()
  }

  const webui = await startFakeWebui()
  useDataDir(baseConfig(noEndpointDir, webui.port))
  const noHttpHost = await mountHost()
  try {
    const result = await call(noHttpHost.routes, '/luma/api/snowluma/test-send')
    assert.equal(result.ok, false)
    assert.match(result.message, /没读到 OneBot HTTP 地址/)
  } finally {
    noHttpHost.dispose()
    webui.close()
  }

  assert.equal(onebot.state.calls.length, 0, '前置检查没过就不该发消息')
  onebot.close()
})

// ---------- 重置控制台密码 ----------

test('重置控制台密码：目录没装好时直接拒绝', async () => {
  useDataDir(baseConfig(join(snowlumaDir, 'nope'), 1))
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/reset-password')
    assert.equal(result.ok, false)
    assert.match(result.message, /index\.mjs/)
  } finally {
    host.dispose()
  }
})

test('重置控制台密码：删旧凭据、换成新的强密码并重新拉起 SnowLuma', async () => {
  const port = await freePort()
  const dir = makeSnowLumaDir(fakeSnowLumaEntry(port))
  writeFileSync(join(dir, 'config', 'webui.json'), JSON.stringify({ pw: '旧密码' }))
  const dataDir = useDataDir(baseConfig(dir, port))
  const host = await mountHost()
  try {
    const result = await call(host.routes, '/luma/api/snowluma/reset-password')
    assert.equal(result.ok, true, result.message)

    const shown = await call(host.routes, '/luma/api/snowluma/password')
    assert.notEqual(shown.password, WEBUI_PASSWORD, '应该换成新密码')
    assert.equal(shown.auto, true)
    assert.ok(shown.password.length >= 10)
    assert.match(shown.password, /[a-z]/)
    assert.match(shown.password, /[A-Z]/)
    assert.match(shown.password, /[^A-Za-z0-9\s]/)
    assert.ok(readFileSync(join(dataDir, 'config.json'), 'utf8').includes(shown.password))
    assert.equal(existsSync(join(dir, 'config', 'webui.json')), false, '旧凭据应该被删掉')
    assert.equal(readFileSync(join(dir, 'boot.log'), 'utf8').trim(), 'boot', '应该用新密码重新拉起一次')
  } finally {
    host.dispose()
  }
})

// ---------- 接入状态对账 ----------

test('接入对账：机器人号的 QQ 进程退出后，状态自动更正为未接入', async () => {
  const gonePid = 999999
  const webui = await startFakeWebui({
    processes: [
      {
        pid: gonePid,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const attached = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(attached.ok, true, attached.message)
    const corrected = await waitFor(async () => {
      const s = await call(host.routes, '/luma/api/status')
      return s.snowluma.attach.ok === false ? s : null
    })
    assert.ok(corrected, '对账应该把已接入更正成未接入')
    const logs = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=200' })
    assert.ok(logs.logs.some((entry) => entry.text.includes('已退出，接入状态已更正为未接入')))
  } finally {
    host.dispose()
    webui.close()
  }
})

test('接入对账：确认登录的不是机器人号时自动撤销注入', async () => {
  const pid = process.pid
  const webui = await startFakeWebui({
    processes: [
      {
        pid,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const attached = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(attached.ok, true, attached.message)

    // 同一个进程后来登成了别人的号：主人的号绝不能留在 hook 上
    webui.state.processes[0].account.uin = '99999'
    webui.state.processes[0].injected = true
    webui.state.processes[0].connected = true

    const corrected = await waitFor(async () => {
      const s = await call(host.routes, '/luma/api/status')
      return s.snowluma.attach.ok === false && /不是机器人号/.test(s.snowluma.attach.message) ? s : null
    })
    assert.ok(corrected, '对账应该撤销身份不对的注入')
    assert.ok(webui.state.unloaded.includes(pid), '应该真的调了 unload')
    assert.match(corrected.snowluma.attach.message, /已撤销接入/)
  } finally {
    host.dispose()
    webui.close()
  }
})

test('接入对账：SnowLuma 停掉后接入随之失效，且轮询不去登录', async () => {
  const pid = process.pid
  const webui = await startFakeWebui({
    processes: [
      {
        pid,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const attached = await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })
    assert.equal(attached.ok, true, attached.message)
    const loginsBefore = webui.state.logins

    webui.state.offline = true
    const corrected = await waitFor(async () => {
      const s = await call(host.routes, '/luma/api/status')
      return s.snowluma.attach.ok === false && s.snowluma.running === false ? s : null
    })
    assert.ok(corrected, 'SnowLuma 停了应该把接入作废')
    assert.equal(webui.state.logins, loginsBefore, '轮询不该触发登录')
    const logs = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=200' })
    assert.ok(logs.logs.some((entry) => entry.text.includes('SnowLuma 已停止，机器人号的接入一并失效')))
  } finally {
    host.dispose()
    webui.close()
  }
})

// ---------- 状态快照 / 日志 ----------

test('状态快照：目录 / 网关地址 / 运行 / 控制台 / 接入各字段都给到面板', async () => {
  const webui = await startFakeWebui({
    processes: [
      {
        pid: 101,
        name: 'QQ.exe',
        injected: false,
        connected: false,
        loggedIn: true,
        account: { uin: BOT_UIN, nickname: '小鱼' },
      },
    ],
  })
  const onebot = await startFakeOneBot()
  const dir = makeSnowLumaDir()
  writeOneBotConfig(dir, onebot.port)
  useDataDir(baseConfig(dir, webui.port))
  const host = await mountHost()
  try {
    const listed = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(listed.ok, true, listed.message ?? '')
    const status = await waitFor(async () => {
      const s = await call(host.routes, '/luma/api/status')
      return s.snowluma.running ? s : null
    })
    assert.ok(status)
    assert.equal(status.ok, true)
    assert.equal(status.botQQ, BOT_UIN)
    assert.equal(status.botNickname, '小鱼')
    assert.equal(status.snowluma.installed, true)
    assert.equal(status.snowluma.version, '9.9.9')
    assert.equal(status.snowluma.dir, dir)
    assert.equal(status.snowluma.endpointFound, true)
    assert.equal(status.snowluma.httpUrl, `http://127.0.0.1:${onebot.port}`)
    assert.equal(status.snowluma.running, true)
    assert.equal(status.snowluma.starting, false)
    assert.equal(status.snowluma.owns, false)
    assert.equal(status.snowluma.autoStart, false)
    assert.equal(status.snowluma.webui.url, `http://127.0.0.1:${webui.port}/`)
    assert.equal(status.snowluma.webui.loggedIn, true)
    assert.equal(status.snowluma.webui.code, '')
    assert.equal(status.snowluma.webui.passwordAuto, false)
    assert.equal(status.snowluma.attach.ok, false)
    assert.ok(status.configFile.endsWith('config.json'))
    assert.match(status.downloadPage, /^https:\/\//)
    assert.ok(Array.isArray(status.logs))
  } finally {
    host.dispose()
    webui.close()
    onebot.close()
  }
})

test('日志接口：带级别 / 区域 / 时间，limit 会钳到 1~500', async () => {
  useDataDir(baseConfig(snowlumaDir, 1))
  const host = await mountHost()
  try {
    await call(host.routes, '/luma/api/config', { method: 'POST', body: { botQQ: BOT_UIN } })
    await call(host.routes, '/luma/api/config', { method: 'POST', body: { userQQ: '10002' } })
    await call(host.routes, '/luma/api/snowluma/attach', { method: 'POST' })

    const all = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=200' })
    assert.ok(all.logs.length >= 3)
    for (const entry of all.logs) {
      assert.ok(['debug', 'info', 'warn', 'error'].includes(entry.level))
      assert.match(entry.time, /^\d{2}:\d{2}:\d{2}$/)
      assert.ok(entry.area)
      assert.ok(entry.text)
    }
    const levels = new Set(all.logs.map((entry) => entry.level))
    assert.ok(levels.has('info'))
    assert.ok(levels.has('warn'), '失败的接入应该留一条 warn')

    const one = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=1' })
    assert.equal(one.logs.length, 1)
    const two = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=2' })
    assert.equal(two.logs.length, 2)
    const negative = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=-5' })
    assert.equal(negative.logs.length, 1, '负数应该钳到 1')
    const zero = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=0' })
    assert.ok(zero.logs.length >= 3, '0 按默认 200 处理')
    const bad = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=abc' })
    assert.ok(bad.logs.length >= 3, '非法 limit 应该用默认 200')
    const huge = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=99999' })
    assert.ok(huge.logs.length <= 500)
  } finally {
    host.dispose()
  }
})

// ---------- 接口守卫 / 配置收窄 ----------

// /logs/open 的 POST 会真的调 explorer.exe 打开窗口，属于系统交互，自动化只覆盖它的 POST 守卫。
test('接口守卫：清空 / 打开日志文件夹只收 POST，GET 不动数据也不开窗口', async () => {
  const dataDir = useDataDir(baseConfig(snowlumaDir, 1))
  const host = await mountHost()
  try {
    const reset = await call(host.routes, '/luma/api/reset')
    assert.equal(reset.ok, false)
    assert.match(reset.message, /请用 POST/)
    assert.equal(existsSync(join(dataDir, 'config.json')), true, 'GET 不该清空数据')

    const opened = await call(host.routes, '/luma/api/logs/open')
    assert.equal(opened.ok, false)
    assert.match(opened.message, /请用 POST/)
  } finally {
    host.dispose()
  }
})

test('配置收窄：没开自动启动时自动接入被强制关掉，端口与字符串被规整', async () => {
  const dataDir = useDataDir(baseConfig(snowlumaDir, 1))
  const host = await mountHost()
  try {
    const off = await call(host.routes, '/luma/api/config', {
      method: 'POST',
      body: { autoAttach: true, snowluma: { autoStart: false, webuiPort: 99999 } },
    })
    assert.equal(off.config.autoAttach, false)
    assert.equal(off.config.snowluma.webuiPort, 1, '非法端口应该保留原值')

    const on = await call(host.routes, '/luma/api/config', {
      method: 'POST',
      body: { botQQ: '  12345  ', autoAttach: true, snowluma: { autoStart: true } },
    })
    assert.equal(on.config.botQQ, '12345')
    assert.equal(on.config.autoAttach, true)

    const disk = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
    assert.equal(disk.botQQ, '12345')
    assert.equal(disk.autoAttach, true)
  } finally {
    host.dispose()
  }
})

test('保存配置：控制台密码改动只记「已改动」，日志和状态里不出现明文', async () => {
  const newPassword = 'Brand-New-Pass-987!'
  useDataDir(baseConfig(snowlumaDir, 1))
  const host = await mountHost()
  try {
    const saved = await call(host.routes, '/luma/api/config', {
      method: 'POST',
      body: { snowluma: { webuiPassword: newPassword } },
    })
    assert.equal(saved.config.snowluma.webuiPassword, newPassword)
    const logs = await call(host.routes, '/luma/api/logs', { url: '/luma/api/logs?limit=200' })
    const dump = JSON.stringify(logs.logs)
    assert.match(dump, /不打印/)
    assert.ok(!dump.includes(newPassword), '日志里不该出现明文密码')
    const status = await call(host.routes, '/luma/api/status')
    assert.ok(!JSON.stringify(status).includes(newPassword), '状态里不该出现明文密码')
  } finally {
    host.dispose()
  }
})

test('密码不对：读进程列表会提示去点「重置密码」，且不会反复登录', async () => {
  const webui = await startFakeWebui({ password: '另一个密码-abcd', processes: [] })
  useDataDir(baseConfig(snowlumaDir, webui.port))
  const host = await mountHost()
  try {
    const first = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(first.ok, false)
    assert.match(first.message, /请点击「重置密码」/)
    const second = await call(host.routes, '/luma/api/snowluma/processes')
    assert.equal(second.ok, false)
    assert.equal(webui.state.logins, 1)
  } finally {
    host.dispose()
    webui.close()
  }
})
