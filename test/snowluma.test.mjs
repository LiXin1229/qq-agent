// SnowLuma 管理自检：假 DSH 宿主 + 假 SnowLuma 控制台，不需要真的 QQ / SnowLuma。
//
// 跑法：npm test
// 覆盖：目录检测 → 配置落盘 → 只给机器人号注入 → 认不出号时不乱注入 → 日志里没有明文密码。
//
// 依赖 dist/host.js（由 npm test 先 build:host），所以断言的是「DSH 真正会加载的那份产物」。

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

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
 * 起一个假 SnowLuma 控制台：登录换 token、进程列表、注入 / 撤销注入。
 * @param {{ processes?: object[], password?: string, failUnload?: number[] }} options 进程列表、控制台密码与撤销会失败的 pid。
 * @returns {Promise<{ port: number, state: { loaded: number[], unloaded: number[] }, close: () => void }>}
 */
async function startFakeWebui(options = {}) {
  const password = options.password ?? WEBUI_PASSWORD
  const processes = options.processes ?? []
  const failUnload = new Set(options.failUnload ?? [])
  const state = { loaded: [], unloaded: [], logins: 0 }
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
        state.logins += 1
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
 * @returns {string} SnowLuma 目录。
 */
function makeSnowLumaDir() {
  const dir = mkdtempSync(join(tmpdir(), 'luma-snowluma-'))
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), '// 假入口')
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '9.9.9' }))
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
      { pid: 11, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: { uin: '20002', nickname: '主人的号' } },
      { pid: 22, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: { uin: BOT_UIN, nickname: '机器人号' } },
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
      { pid: 51, name: 'QQ.exe', injected: true, connected: true, loggedIn: true, account: { uin: '30003', nickname: '旧助理' } },
      { pid: 52, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: { uin: BOT_UIN, nickname: '新助理' } },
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
      { pid: 51, name: 'QQ.exe', injected: true, connected: true, loggedIn: true, account: { uin: '30003', nickname: '旧助理' } },
      { pid: 52, name: 'QQ.exe', injected: false, connected: false, loggedIn: true, account: { uin: BOT_UIN, nickname: '新助理' } },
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
    assert.match(result.message, /退出登录/)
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
