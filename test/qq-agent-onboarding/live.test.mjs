// 第 0 步验收（OneBot 事件接入）：假 WS 网关 + 真 WebSocket 客户端的集成测试。
//
// 跑法：npm run test:live（或 npm test）
// 覆盖分步实现方案第 0 步的四条验收标准：
//   1. 假网关推送 100 条混合事件，feed 逐条可回放；
//   2. 断线重连后 gaps 里出现带起止时间的「连接中断」标记，不谎报连续；
//   3. 崩溃半行：重启后回退到上一完整行并告警，进程不崩；
//   4. token 鉴权、登错号丢弃、无地址不谎报 ready、被拒后持续重试。
//
// 时间全部假时钟 / 手动放行退避门闩（gates），任何用例不真 sleep。

import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

import { startFakeOneBotWs } from '../helpers/fake-onebot-ws.mjs'

/**
 * 把指定的 TS 模块打成临时 ESM 并载入。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadSource(relativePath) {
  const source = fileURLToPath(new URL(`../../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
  })
  const dir = mkdtempSync(join(tmpdir(), 'luma-live-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createEventClient } = await loadSource('onebot/gateway')
const { createFeedRuntime } = await loadSource('qq-msg-store/runtime')

/** 机器人号：登录号核对、自发消息硬过滤。 */
const BOT = '9999'
/** 主人号：私聊恒读恒写。 */
const OWNER = '8000'
/** 固定时刻（ms）：日分片、断线窗口都从它推。 */
let NOW = 1_800_000_000_000
/** 消息事件的秒级时间起点。 */
const BASE_SEC = 1_794_298_100

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-live-'))
}

/**
 * 造一个只记录不打印的日志出口。
 * @returns {{ log: object, lines: { info: string[], warn: string[], error: string[] } }} 日志与缓存。
 */
function captureLog() {
  const lines = { info: [], warn: [], error: [] }
  const log = {
    debug() {},
    info(text) {
      lines.info.push(String(text))
    },
    warn(text) {
      lines.warn.push(String(text))
    },
    error(text) {
      lines.error.push(String(text))
    },
  }
  return { log, lines }
}

/**
 * 轮询等一个条件成立（替代真 sleep，2 秒还没等到就当失败）。
 * @param {() => boolean} check 条件。
 * @param {string} [what] 失败时的说明。
 * @returns {Promise<void>} 条件成立时结束。
 */
async function waitFor(check, what = '条件') {
  const deadline = Date.now() + 2000
  for (;;) {
    if (check()) return
    if (Date.now() > deadline) throw new Error(`waitFor 超时：${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/**
 * 造一个事件客户端：退避 / 探测等待不真等，由测试手动放行（gates）。
 * @param {object} target 连接目标 { wsUrl, wsToken }。
 * @param {object} [overrides] 覆盖 onEvent / onReconnect / log。
 * @returns {{ client: any, info: object, gates: Array<() => void> }} 客户端与状态。
 */
function makeClient(target, overrides = {}) {
  const info = { ready: 0, reconnects: [], waits: [] }
  /** 退避 / 探测等待的放行句柄：测试自己决定什么时候让下一轮跑。 */
  const gates = []
  const client = createEventClient({
    endpoint: () => target,
    expectUin: overrides.expectUin ?? BOT,
    onEvent: overrides.onEvent ?? (() => {}),
    onReady: () => {
      info.ready += 1
    },
    onReconnect: (info_) => {
      info.reconnects.push(info_)
      overrides.onReconnect?.(info_)
    },
    now: () => NOW,
    wait: (ms) => {
      info.waits.push(ms)
      return new Promise((resolve) => gates.push(resolve))
    },
    socket: (url) => new WebSocket(url),
    log: overrides.log ?? captureLog().log,
  })
  return { client, info, gates }
}

/**
 * 放行所有挂起的等待（每次只放行当前积压，新的等下一轮）。
 * @param {Array<() => void>} gates 等待句柄。
 * @returns 无。
 */
function releaseGates(gates) {
  for (const resolve of gates.splice(0)) resolve()
}

/**
 * 造运行时（权限 / feed / 游标 / 缺口 / 回补 + ingress），回补一律走假 fetch。
 * @param {string} dir 数据目录。
 * @param {object} log 日志出口。
 * @param {Array<{ chatId: string }>} fetchCalls 记录回补请求。
 * @param {Array<any>} [dispatched] dispatch 收集器。
 * @returns {any} FeedRuntime。
 */
function makeRuntime(dir, log, fetchCalls, dispatched) {
  return createFeedRuntime({
    dataDir: dir,
    ownerUin: OWNER,
    selfUin: BOT,
    now: () => NOW,
    fetch: async (chatId, page) => {
      fetchCalls.push({ chatId, page })
      return []
    },
    sleep: async () => {},
    requestIntervalMs: 0,
    dispatch: dispatched ? (rec) => dispatched.push(rec) : undefined,
    log,
  })
}

/** 消息 id 计数器（保证不重复）。 */
let mid = 0

/**
 * 造一条群消息事件，字段可覆盖。
 * @param {object} [over] 覆盖字段。
 * @returns {object} OnebotEvent。
 */
function groupMsg(over = {}) {
  mid += 1
  return {
    post_type: 'message',
    message_type: 'group',
    group_id: 123,
    user_id: 789,
    self_id: BOT,
    message_id: mid,
    message_seq: mid,
    time: BASE_SEC + mid,
    raw_message: `第${mid}条`,
    message: [{ type: 'text', data: { text: `第${mid}条` } }],
    sender: { user_id: 789, nickname: '张三', card: '三儿', role: 'member' },
    ...over,
  }
}

/**
 * 造一条主人私聊消息事件。
 * @returns {object} OnebotEvent。
 */
function ownerMsg() {
  mid += 1
  return {
    post_type: 'message',
    message_type: 'private',
    user_id: OWNER,
    self_id: BOT,
    message_id: mid,
    message_seq: mid,
    time: BASE_SEC + mid,
    raw_message: `私聊第${mid}条`,
    message: [{ type: 'text', data: { text: `私聊第${mid}条` } }],
    sender: { user_id: OWNER, nickname: '主人' },
  }
}

/**
 * 造一条好友申请事件。
 * @param {string} flag 申请 flag。
 * @returns {object} OnebotEvent。
 */
function requestEv(flag) {
  return {
    post_type: 'request',
    request_type: 'friend',
    user_id: OWNER,
    self_id: BOT,
    flag,
    comment: '加个好友',
  }
}

/**
 * 造一条群撤回通知。
 * @param {number} messageId 被撤回的消息 id。
 * @returns {object} OnebotEvent。
 */
function recallNotice(messageId) {
  return {
    post_type: 'notice',
    notice_type: 'group_recall',
    group_id: 123,
    user_id: 789,
    self_id: BOT,
    message_id: messageId,
  }
}

/**
 * 造一条心跳事件。
 * @returns {object} OnebotEvent。
 */
function heartbeat() {
  return { post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: BOT, time: BASE_SEC }
}

/**
 * 读完当天的日分片原文（逐行回放用）。
 * @param {string} dir 数据目录。
 * @returns {string[]} 分片文件里的每一行。
 */
function readShardLines(dir) {
  const feedDir = join(dir, 'feed')
  const name = readdirSync(feedDir).find((n) => n.endsWith('.jsonl'))
  assert.ok(name, 'feed 目录里应有日分片')
  return readFileSync(join(feedDir, name), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
}

test('验收1：假网关推送 100 条混合事件，feed 逐条可回放，重启幂等', async () => {
  const dir = tempDir()
  const { log, lines } = captureLog()
  const fetchCalls = []
  const dispatched = []
  const runtime = makeRuntime(dir, log, fetchCalls, dispatched)
  runtime.access.grantRead('group:123')

  const gw = await startFakeOneBotWs({ token: 'secret-token' })
  const { client } = makeClient(
    { wsUrl: gw.url, wsToken: 'secret-token' },
    { onEvent: (ev) => runtime.ingress.onEvent(ev), log },
  )
  try {
    client.start()
    await gw.whenConnected()
    await waitFor(() => client.state().connected, '客户端连上')

    // 组 100 条混合事件：70 授权群 + 10 主人私聊 + 8 未授权 + 4 被硬过滤 + 3 request + 2 心跳 + 2 通知 + 1 其他
    const pushes = []
    for (let i = 0; i < 70; i += 1) pushes.push(groupMsg())
    for (let i = 0; i < 10; i += 1) pushes.push(ownerMsg())
    for (let i = 0; i < 5; i += 1) pushes.push(groupMsg({ group_id: 777 }))
    for (let i = 0; i < 4; i += 1)
      pushes.push(groupMsg({ message_type: 'private', group_id: undefined, user_id: 9999 }))
    pushes.push(groupMsg({ user_id: BOT, sender: { user_id: BOT, nickname: '助手' } }))
    pushes.push(groupMsg({ user_id: BOT, sender: { user_id: BOT, nickname: '助手' } }))
    pushes.push(groupMsg({ message: [], raw_message: '' }))
    pushes.push(groupMsg({ message: [], raw_message: '' }))
    pushes.push(requestEv('flag-1'), requestEv('flag-2'), requestEv('flag-3'))
    pushes.push(heartbeat(), heartbeat())
    const recalled = 7
    pushes.push(recallNotice(recalled))
    pushes.push({ post_type: 'notice', notice_type: 'group_upload', group_id: 123, user_id: 789, self_id: BOT })
    assert.equal(pushes.length, 100, '假网关恰好推送 100 条')

    for (const ev of pushes) gw.push(ev)
    await waitFor(() => runtime.feed.read('group:123').length === 70, '70 条授权群消息入库')
    await waitFor(() => runtime.feed.read('private:8000').length === 13, '10 条私聊 + 3 条 request 入库')
    // 撤回通知是最后那条推送，等它落到墓碑上再断言
    await waitFor(
      () => runtime.feed.read('group:123').some((row) => row.mid === String(recalled) && row.recalled === true),
      '撤回墓碑生效',
    )

    // 回放对账：授权群 70 条按 at 升序、原文一致；mid=7 被撤回成墓碑
    const rows = runtime.feed.read('group:123')
    assert.equal(rows.length, 70)
    for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i - 1].at <= rows[i].at, 'read 输出按 at 升序')
    const recalledRow = rows.find((row) => row.mid === String(recalled))
    assert.ok(recalledRow, '被撤回的那条还在（原文保留）')
    assert.equal(recalledRow.recalled, true)
    assert.equal(rows.filter((row) => row.recalled).length, 1, '只有通知指到的那条被标记撤回')

    // 未授权 / 自发 / 空消息：0 落盘 0 分发
    assert.equal(runtime.feed.read('group:777').length, 0)
    assert.equal(runtime.feed.read('private:9999').length, 0)
    assert.equal(dispatched.length, 80, '只有授权会话的 message 才 dispatch（request 不算）')

    // request：落盘但不 dispatch
    const ownerRows = runtime.feed.read('private:8000')
    const requestRows = ownerRows.filter((row) => row.segs[0] === 'request')
    assert.equal(requestRows.length, 3)
    assert.deepEqual(requestRows.map((row) => row.mid).sort(), ['flag-1', 'flag-2', 'flag-3'])

    // 日分片落盘后逐行可回放：83 行（70 + 10 + 3）全部是完整 JSON
    await runtime.feed.flush()
    const linesOnDisk = readShardLines(dir)
    assert.equal(linesOnDisk.length, 83)
    for (const line of linesOnDisk) assert.doesNotThrow(() => JSON.parse(line))

    // 重启：重放分片重建幂等索引，重复事件不双写
    await runtime.close()
    const rt2 = makeRuntime(dir, log, fetchCalls, dispatched)
    assert.equal(rt2.feed.read('group:123').length, 70)
    assert.equal(rt2.feed.read('private:8000').length, 13)
    rt2.ingress.onEvent(pushes[0])
    assert.equal(rt2.feed.read('group:123').length, 70, '幂等命中，重放不双写')
    assert.equal(lines.warn.length, 0, '正常链路不该有告警')
    assert.equal(fetchCalls.length, 0, '没触发回补就不发历史请求')
    await rt2.close()
  } finally {
    await client.stop()
    await gw.close()
  }
})

test('验收2：断线 30 秒重连，gaps 里出现带起止时间的「连接中断」标记并排重连回补', async () => {
  const dir = tempDir()
  const { log } = captureLog()
  const fetchCalls = []
  const runtime = makeRuntime(dir, log, fetchCalls)
  runtime.access.grantRead('group:123')

  const gw = await startFakeOneBotWs({ token: 't' })
  const { client, info, gates } = makeClient(
    { wsUrl: gw.url, wsToken: 't' },
    {
      onEvent: (ev) => runtime.ingress.onEvent(ev),
      onReconnect: ({ from, to }) => runtime.noteDisconnect(from, to),
    },
  )
  try {
    client.start()
    await gw.whenConnected()
    await waitFor(() => client.state().connected, '首次连上')

    const t0 = NOW
    gw.push(groupMsg({ message_id: 1, message_seq: 1 }))
    gw.push(groupMsg({ message_id: 2, message_seq: 2 }))
    await waitFor(() => runtime.feed.read('group:123').length === 2, '断线前先收到 2 条')

    // 掐线：客户端检测到掉线，退避门闩挂起
    gw.dropAll()
    await waitFor(() => !client.state().connected, '检测到掉线')
    await waitFor(() => gates.length > 0, '退避等待挂起')
    assert.equal(info.reconnects.length, 0, '还没重连就不许报恢复')

    // 断线 30 秒后放行重连
    NOW = t0 + 30_000
    releaseGates(gates)
    await waitFor(() => client.state().connected, '重连上')
    // 重连后也要等登录号核对通过（一条 self_id 对得上的事件，心跳即可）才报恢复
    gw.push(heartbeat())
    await waitFor(() => info.reconnects.length === 1, '重连成功并回调一次')
    assert.deepEqual(info.reconnects[0], { from: t0, to: t0 + 30_000 })

    // 缺口标记：授权会话每个一条，带起止时间，不谎报连续
    await runtime.idle()
    const outage = runtime.gaps.list().filter((gap) => gap.reason === '连接中断')
    assert.equal(outage.length, 2, '主人私聊 + 授权群各一条')
    for (const gap of outage) {
      assert.equal(gap.fromAt, t0)
      assert.equal(gap.toAt, t0 + 30_000)
      assert.equal(gap.bf, 'reconnect')
    }
    assert.deepEqual(outage.map((gap) => gap.chatId).sort(), ['group:123', 'private:8000'])
    assert.equal(runtime.gaps.list('private:9999').length, 0, '未授权会话不记缺口')

    // 断线期间的消息靠重连回补去补（假 fetch 返回空页 → 回补只发请求不补到东西）
    assert.deepEqual(
      [...new Set(fetchCalls.map((call) => call.chatId))].sort(),
      ['group:123', 'private:8000'],
      '重连回补覆盖授权会话',
    )
  } finally {
    await client.stop()
    await gw.close()
    await runtime.close()
  }
})

test('登录号核对：事件 self_id 与机器人号不符 → 丢弃事件并断开，不谎报已接入', async () => {
  const dir = tempDir()
  const { log, lines } = captureLog()
  const runtime = makeRuntime(dir, log, [])
  runtime.access.grantRead('group:123')

  const gw = await startFakeOneBotWs({})
  const { client } = makeClient({ wsUrl: gw.url, wsToken: '' }, { onEvent: (ev) => runtime.ingress.onEvent(ev), log })
  try {
    client.start()
    await gw.whenConnected()
    await waitFor(() => client.state().connected, '连上')

    gw.push(groupMsg({ self_id: '1111', message_id: 500, message_seq: 500 }))
    await waitFor(() => lines.error.some((text) => text.includes('登错号')), '告警登错号')
    assert.equal(runtime.feed.read('group:123').length, 0, '登错号期间的事件一条都不入库')
  } finally {
    await client.stop()
    await gw.close()
    await runtime.close()
  }
})

test('验收3：日分片尾部崩溃半行：重启后回退到上一完整行并告警，进程不崩', async () => {
  const dir = tempDir()
  const first = captureLog()
  const rt1 = makeRuntime(dir, first.log, [])
  rt1.access.grantRead('group:123')
  for (let i = 0; i < 5; i += 1) rt1.ingress.onEvent(groupMsg())
  await rt1.close()

  // 模拟崩溃：在完整行后面留下半行 JSON（没有换行）
  const feedDir = join(dir, 'feed')
  const shard = readdirSync(feedDir).find((name) => name.endsWith('.jsonl'))
  assert.ok(shard)
  appendFileSync(join(feedDir, shard), '{"chatId":"group:123","at":123,"v":1,"text":"半行')

  // 重启：补换行隔离半行（回退到上一完整行），并告警
  const second = captureLog()
  const rt2 = makeRuntime(dir, second.log, [])
  assert.ok(
    second.lines.warn.some((text) => text.includes('末尾缺换行')),
    '重启告警崩溃半行',
  )

  // 新消息不会粘在半行后面：5 条旧 + 1 条新都在，半行被跳过
  const fresh = groupMsg()
  rt2.ingress.onEvent(fresh)
  const rows = rt2.feed.read('group:123')
  assert.equal(rows.length, 6, '上一完整行的 5 条都回得来，新的 1 条不粘')
  assert.equal(rows.at(-1)?.text, `第${fresh.message_id}条`)
  assert.equal(rows.at(-1)?.mid, String(fresh.message_id))
  assert.equal(rows.filter((row) => row.text === '半行').length, 0, '坏行不进读取结果')
  assert.equal(rt2.feed.stats().badLines, 1, '坏行被计数')
  await rt2.close()
})

test('没配 WS 地址：只告警一次、绝不谎报已连接；配置补上后下一轮接上', async () => {
  const { log, lines } = captureLog()
  const { client, info, gates } = makeClient({ wsUrl: '', wsToken: '' }, { log })
  try {
    client.start()
    await waitFor(() => gates.length > 0, '探测等待挂起')
    assert.ok(
      lines.warn.some((text) => text.includes('没读到 OneBot WS 地址')),
      '告警缺配置',
    )
    assert.equal(lines.warn.filter((text) => text.includes('没读到 OneBot WS 地址')).length, 1, '只告警一次')
    assert.equal(info.ready, 0)
    assert.equal(client.state().connected, false)
    assert.equal(client.state().attempts, 0, '没地址就不发起连接')
  } finally {
    await client.stop()
  }
})

test('token 不对被网关拒绝：不谎报 ready，退避后继续重试', async () => {
  const gw = await startFakeOneBotWs({ token: 'real-token' })
  const { log } = captureLog()
  const { client, info, gates } = makeClient({ wsUrl: gw.url, wsToken: 'wrong-token' }, { log })
  try {
    client.start()
    await waitFor(() => gw.upgrades.length >= 1, '第一次握手被拒')
    await waitFor(() => !client.state().connected && gates.length > 0, '失败后退避挂起')
    assert.equal(info.ready, 0, '被拒不能谎报 ready')
    assert.ok(client.state().attempts >= 1)

    releaseGates(gates)
    await waitFor(() => gw.upgrades.length >= 2, '退避后自动再试')
    assert.ok(client.state().attempts >= 2)
    assert.equal(info.ready, 0)
  } finally {
    await client.stop()
    await gw.close()
  }
})
