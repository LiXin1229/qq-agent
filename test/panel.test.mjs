// 面板与路由端到端单测：授权 → 回补 → 游标、撤销读即时生效、按会话清除 + 留痕、日志脱敏。
//
// 跑法：npm run test:panel（或 npm test）
// 不起真 HTTP：用一个只记录注册项的假 webServer，直接调用路由处理函数；
// 回补用注入的假 fetch，sleep 不真等，时钟固定。

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

/**
 * 把指定的 TS 模块打成临时 ESM 并载入。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadSource(relativePath) {
  const source = fileURLToPath(new URL(`../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
  })
  const dir = mkdtempSync(join(tmpdir(), 'luma-panel-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createFeedRuntime } = await loadSource('qq-msg-store/runtime')
const { registerRoutes } = await loadSource('host/routes')
const { createLiveChatProvider } = await loadSource('onebot/chat-provider')

/** 固定时刻：feed 的日分片与保留期都靠它。 */
const NOW = 1_700_000_000_000
/** 机器人号。 */
const BOT = '9999'
/** 主人号。 */
const OWNER = '8000'

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-panel-'))
}

/**
 * 造一条网关历史消息。
 * @param {number} id 消息号。
 * @returns {object} HistoryMsg。
 */
function msg(id) {
  return {
    message_id: id,
    real_id: id,
    message_seq: id,
    time: 1_700_000_000 + id,
    user_id: 789,
    message: [{ type: 'text', data: { text: `第${id}条` } }],
    sender: { user_id: 789, nickname: '张三', role: 'member' },
  }
}

/**
 * 假网关：一共 total 条消息，按 seq 往回翻页。
 * @param {number} total 总条数。
 * @returns {{ fetch: Function, calls: object[] }} 假 fetch 与请求记录。
 */
function gateway(total) {
  const calls = []
  const all = Array.from({ length: total }, (_, index) => msg(index + 1))
  return {
    calls,
    fetch: async (chatId, page) => {
      calls.push({ chatId, ...page })
      const top = page.seq === undefined ? total : page.seq - 1
      if (top <= 0) return []
      return all.filter((item) => item.message_seq <= top).slice(-page.count)
    },
  }
}

/**
 * 造一条群消息事件（撤销权限后喂给事件入口）。
 * @param {object} [over] 覆盖字段。
 * @returns {object} OnebotEvent。
 */
function ev(over = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    group_id: 1,
    user_id: 789,
    self_id: BOT,
    message_id: 99,
    message_seq: 99,
    time: 1_700_000_100,
    raw_message: '撤销后新消息',
    message: [{ type: 'text', data: { text: '撤销后新消息' } }],
    sender: { user_id: 789, nickname: '张三', card: '', role: 'member' },
    ...over,
  }
}

/**
 * 收集日志的假出口。
 * @returns {{ log: object, lines: string[] }} 假日志与收集到的原文。
 */
function spyLog() {
  const lines = []
  const push = (message) => lines.push(String(message))
  return { lines, log: { debug: push, info: push, warn: push, error: push } }
}

/**
 * 造一个只记录注册项的假 webServer，并把路由挂上去。
 * @param {object} runtime 感知层运行时。
 * @param {Function} [listSessionContacts] 会话列表查询。
 * @returns {{ routes: Map<string, object>, cleanup: Array<Function> }} 路由表与卸载函数。
 */
function mount(runtime, listSessionContacts) {
  const routes = new Map()
  const cleanup = []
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
      const disposable = install()
      if (typeof disposable === 'function') cleanup.push(disposable)
    },
    prefix: '/luma/api',
    // 现有的控制面接口在这个用例里不会被调用，给个空壳即可
    control: {},
    runtime,
    listSessionContacts,
  })
  return { routes, cleanup }
}

test('会话页读取未授权的群和好友，单个列表失败不影响另一个列表与授权', async (t) => {
  const history = gateway(0)
  const runtime = createFeedRuntime({ dataDir: tempDir(), ownerUin: OWNER, selfUin: BOT, fetch: history.fetch })
  const account = { botQQ: BOT, userQQ: OWNER }
  let login = BOT
  let friendsAvailable = true
  const actions = {
    get_login_info: () => ({ user_id: Number(login) }),
    get_group_list: () => [{ group_id: 123, group_name: '测试群' }, { group_id: 'invalid' }],
    get_friend_list: () =>
      friendsAvailable
        ? [
            { user_id: 456, nickname: '小林', remark: '同事' },
            { user_id: BOT, nickname: '助手' },
          ]
        : null,
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    const action = new URL(url).pathname.slice(1)
    const data = actions[action]()
    return Response.json(data === null ? { retcode: 100, message: '好友列表不可用' } : { retcode: 0, data })
  })
  const live = createLiveChatProvider({
    runtime,
    account: () => account,
    endpoint: () => ({ httpUrl: 'http://gateway.invalid' }),
    active: () => true,
    agentEnabled: () => false,
  })
  const { routes, cleanup } = mount(runtime, live.listSessionContacts)
  t.after(async () => {
    cleanup.forEach((dispose) => dispose())
    await runtime.close()
  })

  const groupsPath = '/luma/api/sessions/groups'
  const friendsPath = '/luma/api/sessions/friends'
  assert.deepEqual(await call(routes, groupsPath), { ok: true, contacts: [{ chatId: 'group:123', name: '测试群' }] })
  assert.deepEqual(await call(routes, friendsPath), {
    ok: true,
    contacts: [{ chatId: 'private:456', name: '同事', nickname: '小林' }],
  })
  assert.deepEqual(runtime.access.list(), [])
  assert.deepEqual(history.calls, [])

  friendsAvailable = false
  assert.deepEqual(await call(routes, friendsPath), { ok: false, message: '好友列表不可用' })
  assert.equal((await call(routes, groupsPath)).ok, true)
  const write = await call(routes, '/luma/api/access/group%3A123', { method: 'PUT', body: { write: true } })
  assert.equal(write.write, true)
  assert.equal(write.read, false)
  assert.equal(write.backfillStarted, false)

  login = OWNER
  assert.equal((await call(routes, groupsPath)).ok, false)
})

/**
 * 按路径找路由（精确优先，其次前缀）。
 * @param {Map<string, object>} routes 路由表。
 * @param {string} path 请求路径（可能带查询串）。
 * @returns {Function} 处理函数。
 */
function handlerFor(routes, path) {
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
 * 调一次面板接口，等响应写完再解析 JSON。
 * @param {Map<string, object>} routes 路由表。
 * @param {string} path 请求路径。
 * @param {object} [options] method 与 body。
 * @returns {Promise<object>} 响应 JSON。
 */
async function call(routes, path, options = {}) {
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
 * 读 feed 目录里所有日分片的原文。
 * @param {string} dir 数据目录。
 * @returns {string} 拼接后的全文。
 */
function shardText(dir) {
  const feedDir = join(dir, 'feed')
  let names = []
  try {
    names = readdirSync(feedDir)
  } catch {
    return ''
  }
  return names.map((name) => readFileSync(join(feedDir, name), 'utf8')).join('\n')
}

test('面板授权：写 access.json、启动回补、进度可见、完成后写游标；撤销读 1 秒内新消息不入库', async () => {
  const dir = tempDir()
  const { fetch } = gateway(10)
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    fetch,
    pageSize: 5,
    sleep: async () => {},
    limits: { grant: 50, restart: 50, reconnect: 50 },
  })
  const { routes, cleanup } = mount(runtime)
  try {
    const initial = await call(routes, '/luma/api/access')
    assert.equal(initial.ok, true)
    assert.equal(initial.owner, `private:${OWNER}`)
    assert.deepEqual(initial.chats, [], '还没授权任何会话')

    const changed = await call(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { read: true } })
    assert.equal(changed.ok, true)
    assert.equal(changed.read, true, '读权限已开')
    assert.equal(changed.write, false, '写权限不受影响')
    assert.equal(changed.backfillStarted, true, '首次授予应启动回补')

    const running = await call(routes, '/luma/api/backfill')
    assert.equal(running.ok, true)
    assert.ok(running.pending >= 1, '回补已入队')

    await runtime.idle()

    assert.equal(runtime.feed.read('group:1').length, 10, '历史消息全部入库')
    assert.equal(runtime.cursors.get('group:1')?.lastMid, '10', '游标指向最新一条')
    const accessFile = JSON.parse(readFileSync(join(dir, 'access.json'), 'utf8'))
    assert.equal(accessFile.chats['group:1'].read, true, 'access.json 已落盘')

    const settled = await call(routes, '/luma/api/backfill')
    assert.equal(settled.current, null, '跑完后不再显示同步中')
    assert.equal(settled.pending, 0)
    assert.equal(settled.last?.chatId, 'group:1')

    const gaps = await call(routes, '/luma/api/gaps?chatId=group%3A1')
    assert.equal(gaps.ok, true)
    assert.equal(gaps.gaps.length, 1)
    assert.equal(gaps.gaps[0].reason, 'grant回补到头')

    // 撤销读：事件入口第一道闸立刻关掉，新消息不落盘、不分发
    const revoked = await call(routes, '/luma/api/access/group%3A1', { method: 'PUT', body: { read: false } })
    assert.equal(revoked.ok, true)
    assert.equal(revoked.read, false)
    const before = runtime.feed.read('group:1').length
    runtime.ingress.onEvent(ev())
    await runtime.feed.flush()
    assert.equal(runtime.feed.read('group:1').length, before, '撤销后新消息不入库')
  } finally {
    for (const dispose of cleanup) dispose()
    await runtime.close()
  }
})

test('会话活跃时间包含待刷盘消息，并随权限撤销和记录清除更新', async (t) => {
  const runtime = createFeedRuntime({ dataDir: tempDir(), ownerUin: OWNER, selfUin: BOT, now: () => NOW, fetch: gateway(0).fetch })
  const { routes, cleanup } = mount(runtime)
  t.after(async () => {
    cleanup.forEach((dispose) => dispose())
    await runtime.close()
  })
  const activity = () => call(routes, '/luma/api/sessions/activity')
  const first = 'group:1'
  const second = 'group:2'
  runtime.access.grantRead(first)
  runtime.access.grantRead(second)
  runtime.ingress.onEvent(ev({ group_id: 1, time: NOW / 1000 + 1 }))
  runtime.ingress.onEvent(ev({ group_id: 2, time: NOW / 1000 + 2 }))
  await runtime.feed.flush()
  assert.deepEqual((await activity()).lastMessageAt, { [first]: NOW + 1000, [second]: NOW + 2000 })

  runtime.ingress.onEvent(ev({ group_id: 1, message_id: 100, time: NOW / 1000 + 3 }))
  const updated = { [first]: NOW + 3000, [second]: NOW + 2000 }
  assert.deepEqual((await activity()).lastMessageAt, updated)
  await runtime.feed.flush()
  assert.deepEqual((await activity()).lastMessageAt, updated)

  await call(routes, '/luma/api/access/group%3A2', { method: 'PUT', body: { read: false } })
  assert.equal(runtime.feed.read(second).length, 1)
  assert.deepEqual((await activity()).lastMessageAt, { [first]: NOW + 3000 })

  await call(routes, '/luma/api/feed/group%3A1', { method: 'DELETE' })
  assert.deepEqual(await activity(), { ok: true, lastMessageAt: {} })
})

test('按会话清除：日分片无该会话行、游标缺口一并删、audit 留痕（不经前端确认也执行）', async () => {
  const dir = tempDir()
  const { fetch } = gateway(10)
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    fetch,
    pageSize: 5,
    sleep: async () => {},
    limits: { grant: 50, restart: 50, reconnect: 50 },
  })
  const { routes, cleanup } = mount(runtime)
  try {
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()
    assert.equal(runtime.feed.read('group:1').length, 10)
    assert.equal(runtime.cursors.get('group:1')?.lastMid, '10')
    assert.equal(runtime.gaps.list('group:1').length, 1)

    // 另一个会话的数据不能被顺手删掉
    runtime.setAccess('group:2', { read: true })
    await runtime.idle()
    const otherBefore = runtime.feed.read('group:2').length

    // 非 GET / DELETE 方法会被拒绝
    const wrong = await call(routes, '/luma/api/feed/group%3A1', { method: 'POST' })
    assert.equal(wrong.ok, false)

    // GET 给调试页读取：按时间升序返回该会话最近 limit 条
    const listed = await call(routes, '/luma/api/feed/group%3A1?limit=5')
    assert.equal(listed.ok, true)
    assert.equal(listed.chatId, 'group:1')
    assert.equal(listed.messages.length, 5, 'limit 生效')
    assert.ok(
      listed.messages.every((item) => item.chatId === 'group:1'),
      '只返回该会话的消息',
    )
    const times = listed.messages.map((item) => item.at)
    assert.deepEqual(
      times,
      [...times].sort((a, b) => a - b),
      '按 at 升序',
    )

    const result = await call(routes, '/luma/api/feed/group%3A1', { method: 'DELETE' })
    assert.equal(result.ok, true)
    assert.equal(result.removed, 10, '删掉的条数与回补入库一致')
    assert.equal(result.cursors, true, '游标一并删')
    assert.equal(result.gaps, 1, '缺口一并删')

    assert.equal(runtime.feed.read('group:1').length, 0)
    assert.equal(runtime.cursors.get('group:1'), null)
    assert.deepEqual(runtime.gaps.list('group:1'), [])
    assert.equal(runtime.feed.read('group:2').length, otherBefore, '别的会话不受影响')

    const shards = shardText(dir)
    assert.ok(!shards.includes('"chatId":"group:1"'), '日分片里不再出现该会话的行')
    assert.ok(shards.includes('"chatId":"group:2"'), '别的会话的行还在')

    const auditFile = readFileSync(join(dir, 'audit.jsonl'), 'utf8')
    const entries = auditFile
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(entries.length, 1)
    assert.equal(entries[0].action, 'feed.remove')
    assert.equal(entries[0].chatId, 'group:1')
    assert.equal(entries[0].removed, 10)
    assert.equal(entries[0].via, 'api')
  } finally {
    for (const dispose of cleanup) dispose()
    await runtime.close()
  }
})

test('权限变更的日志不出现明文敏感值', async () => {
  const dir = tempDir()
  const spy = spyLog()
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    log: spy.log,
    fetch: async () => [],
    pageSize: 5,
    sleep: async () => {},
    limits: { grant: 50, restart: 50, reconnect: 50 },
  })
  const { cleanup } = mount(runtime)
  try {
    runtime.setAccess('group:token=abcdefgh', { read: true })
    await runtime.idle()
    assert.ok(spy.lines.length > 0, '确实写了日志')
    for (const line of spy.lines) {
      assert.ok(!line.includes('abcdefgh'), `日志里出现了明文：${line}`)
    }
  } finally {
    for (const dispose of cleanup) dispose()
    await runtime.close()
  }
})

test('启动回补：主人私聊与已授权会话各补一次 restart，重复调用不重复入库', async () => {
  const dir = tempDir()
  const { fetch, calls } = gateway(5)
  const runtime = createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    fetch,
    pageSize: 5,
    sleep: async () => {},
    limits: { grant: 50, restart: 50, reconnect: 50 },
  })
  try {
    // 先让群拿到读权限并补完，游标落在最新一条
    runtime.setAccess('group:1', { read: true })
    await runtime.idle()
    calls.length = 0

    runtime.start()
    assert.equal(runtime.backfillState().pending, 2, '主人私聊 + 已授权群各一次')
    await runtime.idle()

    const chats = [...new Set(calls.map((item) => item.chatId))].sort()
    assert.deepEqual(chats, ['group:1', `private:${OWNER}`], '两个会话各拉了一次历史')
    assert.equal(runtime.feed.read(`private:${OWNER}`).length, 5, '主人私聊历史入库')
    assert.ok(runtime.cursors.get(`private:${OWNER}`), '主人私聊游标已写')

    const gaps = runtime.gaps.list(`private:${OWNER}`)
    assert.equal(gaps[0]?.reason, '启动回补到头', '首次启动补到网关尽头要留痕')
    assert.equal(gaps[0]?.bf, 'restart')

    // 再补一次（比如面板里重新启动 SnowLuma）：有游标了，只拉一页就停，不产生重复行
    calls.length = 0
    runtime.start()
    await runtime.idle()
    assert.equal(runtime.feed.read(`private:${OWNER}`).length, 5, '重复回补不新增行')
    assert.ok(calls.length <= 2, '命中游标就停，每个会话最多一次请求')
  } finally {
    await runtime.close()
  }
})
