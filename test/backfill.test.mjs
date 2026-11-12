// 回补 worker 单测：命中游标即停、翻到头记缺口、上限、串行限速、与 live 重叠去重、单页失败不拖垮队列。
//
// 跑法：npm run test:backfill（或 npm test）
// 网关用注入的假 fetch 模拟（按 seq 往回翻页），时间用假时钟 + 假 sleep，全程不真等。

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'luma-backfill-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createBackfillWorker } = await loadSource('store/backfill')
const { openCursors, openGaps } = await loadSource('store/cursors')
const { openFeed } = await loadSource('store/feed')

/** 每种原因的上限：测试里按需覆盖。 */
const LIMITS = { grant: 500, restart: 200, reconnect: 50 }

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-backfill-'))
}

/**
 * 假时钟：sleep 只推进它，不真等。
 * @param {number} start 起始毫秒。
 * @returns {{ now: () => number, advance: (ms: number) => void }}
 */
function clock(start = 1_700_000_000_000) {
  let t = start
  return {
    now: () => t,
    advance: (ms) => {
      t += ms
    },
  }
}

/**
 * 造一条网关历史消息：mid / seq / at（毫秒）三件套。
 * @param {number} id 消息号。
 * @returns {object} HistoryMsg。
 */
function msg(id) {
  return {
    message_id: id,
    real_id: id,
    message_seq: id,
    time: id,
    user_id: 789,
    message: [{ type: 'text', data: { text: `第${id}条` } }],
    sender: { user_id: 789, nickname: '张三', role: 'member' },
  }
}

/**
 * 造一页消息：从 from 往下数 count 条（模拟网关按 seq 往回翻）。
 * @param {number} from 起始消息号（含）。
 * @param {number} count 条数。
 * @returns {object[]} 消息数组（升序）。
 */
function pageFrom(from, count) {
  return Array.from({ length: count }, (_, i) => msg(from - count + 1 + i))
}

/**
 * 收集日志的假出口。
 * @returns {{ log: object, warns: string[] }}
 */
function spyLog() {
  const warns = []
  return { warns, log: { debug() {}, info() {}, warn: (m) => warns.push(String(m)), error() {} } }
}

/**
 * 打开一套依赖（feed / cursors / gaps）。
 * @param {string} dir 数据目录。
 * @param {object} [extra] 额外选项（例如 log）。
 * @returns {object} 依赖。
 */
function openStores(dir, extra = {}) {
  return {
    feed: openFeed({ dataDir: dir, now: () => 1_700_000_000_000 }),
    cursors: openCursors({ dataDir: dir }),
    gaps: openGaps({ dataDir: dir }),
    ...extra,
  }
}

test('命中游标：在含 lastMid 的那一页停，不再多发请求，游标前移到最新', async () => {
  const dir = tempDir()
  const stores = openStores(dir)
  stores.cursors.set('group:1', { lastMid: '5', lastSeq: 5, lastAt: 5000 })

  const calls = []
  const fetch = async (chatId, page) => {
    calls.push({ chatId, ...page })
    return page.seq === undefined ? pageFrom(10, 5) : pageFrom(5, 5)
  }
  const worker = createBackfillWorker({
    ...stores,
    fetch,
    limits: LIMITS,
    pageSize: 5,
    sleep: async () => {},
  })
  const progress = []
  worker.onProgress((p) => progress.push(p))

  worker.enqueue({ chatId: 'group:1', reason: 'restart' })
  await worker.idle()

  assert.equal(calls.length, 2, '命中后不该再翻第三页')
  assert.equal(calls[0].seq, undefined, '第一页不带 seq')
  assert.equal(calls[1].seq, 6, '第二页以本页最早一条的 seq 为锚点')
  assert.equal(stores.feed.read('group:1').length, 10)
  assert.deepEqual(stores.gaps.list(), [], '命中游标不算缺口')
  assert.equal(stores.cursors.get('group:1').lastMid, '10')
  assert.deepEqual(progress.at(-1), { chatId: 'group:1', done: 10, total: 200 })
  await stores.feed.close()
})

test('翻到头未命中：记「回溯不到游标」，并带上原游标 mid', async () => {
  const dir = tempDir()
  const stores = openStores(dir)
  stores.cursors.set('group:2', { lastMid: '999', lastSeq: 999, lastAt: 999_000 })

  const fetch = async (_chatId, page) => (page.seq === undefined ? pageFrom(3, 2) : [])
  const worker = createBackfillWorker({ ...stores, fetch, limits: LIMITS, pageSize: 2, sleep: async () => {} })

  worker.enqueue({ chatId: 'group:2', reason: 'restart' })
  await worker.idle()

  const [gap] = stores.gaps.list('group:2')
  assert.equal(gap.reason, '回溯不到游标')
  assert.equal(gap.fromMid, '999')
  assert.equal(gap.bf, 'restart')
  assert.equal(stores.feed.read('group:2').length, 2)
  await stores.feed.close()
})

test('上限：grant 配 500、每页 50 且无限深时恰好 10 次请求，超出记「超上限」', async () => {
  const dir = tempDir()
  const stores = openStores(dir)

  const calls = []
  const fetch = async (_chatId, page) => {
    calls.push(page)
    const top = page.seq === undefined ? 10_000 : page.seq - 1
    return pageFrom(top, page.count)
  }
  const worker = createBackfillWorker({ ...stores, fetch, limits: LIMITS, sleep: async () => {} })

  worker.enqueue({ chatId: 'group:3', reason: 'grant' })
  await worker.idle()

  assert.equal(calls.length, 10)
  assert.equal(calls[0].seq, undefined)
  assert.equal(calls[1].seq, 9951)
  assert.equal(stores.feed.read('group:3').length, 500)
  const [gap] = stores.gaps.list('group:3')
  assert.equal(gap.reason, '超上限')
  assert.equal(stores.cursors.get('group:3').lastMid, '10000')
  await stores.feed.close()
})

test('限速与串行：会话 A 跑完才轮到 B，相邻请求间隔 ≥ 500ms（假时钟）', async () => {
  const dir = tempDir()
  const c = clock()
  const stores = openStores(dir, { now: c.now })
  const timeline = []
  const sleeps = []
  /** 每个会话已经答过几页；答满两页后返回空页表示到底。 */
  const served = new Map()

  const fetch = async (chatId, page) => {
    timeline.push({ chatId, at: c.now() })
    const n = (served.get(chatId) ?? 0) + 1
    served.set(chatId, n)
    if (n > 2) return []
    return pageFrom(chatId === 'group:A' ? 20 - (n - 1) * 2 : 10 - (n - 1) * 2, 2)
  }
  const worker = createBackfillWorker({
    ...stores,
    fetch,
    limits: LIMITS,
    pageSize: 2,
    sleep: async (ms) => {
      sleeps.push(ms)
      c.advance(ms)
    },
    now: c.now,
  })

  worker.enqueue({ chatId: 'group:A', reason: 'restart' })
  worker.enqueue({ chatId: 'group:B', reason: 'restart' })
  await worker.idle()

  assert.deepEqual(
    timeline.map((item) => item.chatId),
    ['group:A', 'group:A', 'group:A', 'group:B', 'group:B', 'group:B'],
    '严格串行，不交叉',
  )
  for (let i = 1; i < timeline.length; i += 1) {
    assert.ok(timeline[i].at - timeline[i - 1].at >= 500, `第 ${i} 次请求间隔不足 500ms`)
  }
  assert.equal(sleeps.length, 5, '每个请求前等一次（第一次除外）')
  assert.ok(sleeps.every((ms) => ms === 500))
  await stores.feed.close()
})

test('与 live 重叠：先有 live 的 mid，回补再遇到同一 mid 不产生重复行', async () => {
  const dir = tempDir()
  const c = clock()
  const { feed, cursors, gaps } = openStores(dir, { now: c.now })

  feed.append([
    {
      v: 1,
      chatId: 'group:4',
      kind: 'group',
      mid: '10',
      seq: 10,
      at: 10_000,
      uid: '789',
      nick: '张三',
      role: 'member',
      text: '第10条',
      segs: ['text'],
      atBot: false,
      replyTo: null,
      recalled: false,
      src: 'live',
      bf: null,
    },
  ])
  await feed.flush()

  const worker = createBackfillWorker({
    feed,
    cursors,
    gaps,
    limits: LIMITS,
    pageSize: 3,
    sleep: async () => {},
    fetch: async (_chatId, page) => (page.seq === undefined ? pageFrom(10, 3) : []),
  })

  worker.enqueue({ chatId: 'group:4', reason: 'grant' })
  await worker.idle()

  const rows = feed.read('group:4')
  assert.equal(rows.length, 3, '10/9/8 三条，live 那条被幂等挡住')
  assert.deepEqual(
    rows.map((row) => row.mid),
    ['8', '9', '10'],
  )
  await feed.close()
})

test('单页失败：记日志、不写游标、继续下一个会话，idle 正常返回', async () => {
  const dir = tempDir()
  const { log, warns } = spyLog()
  const stores = openStores(dir, { log })
  let aCalls = 0

  const fetch = async (chatId, page) => {
    if (chatId === 'group:bad') {
      aCalls += 1
      if (aCalls === 1) return pageFrom(2, 2)
      throw new Error('网关 500')
    }
    return page.seq === undefined ? [msg(1)] : []
  }
  const worker = createBackfillWorker({ ...stores, fetch, limits: LIMITS, pageSize: 2, sleep: async () => {} })

  worker.enqueue({ chatId: 'group:bad', reason: 'restart' })
  worker.enqueue({ chatId: 'group:good', reason: 'restart' })
  await worker.idle()

  assert.ok(
    warns.some((line) => line.includes('gateway') || line.includes('500')),
    '失败要记日志',
  )
  assert.equal(stores.cursors.get('group:bad'), null, '失败不写游标')
  assert.equal(stores.cursors.get('group:good').lastMid, '1', '下一个会话照常补')
  assert.equal(stores.feed.read('group:good').length, 1)
  await stores.feed.close()
})

test('游标与缺口落盘：重开 store 后都能读回来', async () => {
  const dir = tempDir()
  const stores = openStores(dir)
  stores.cursors.set('group:5', { lastMid: '42', lastSeq: 42, lastAt: 42_000 })
  stores.gaps.record({ chatId: 'group:5', at: 1, reason: '超上限', bf: 'grant' })

  const reopened = openCursors({ dataDir: dir })
  assert.deepEqual(reopened.get('group:5'), { lastMid: '42', lastSeq: 42, lastAt: 42_000 })
  assert.deepEqual(
    reopened.list().map((item) => item.chatId),
    ['group:5'],
  )

  const gaps = openGaps({ dataDir: dir })
  assert.equal(gaps.list('group:5').length, 1)
  assert.equal(gaps.list('group:other').length, 0)
})

test('坏文件：cursors.json / gaps.json 写坏后按空数据启动并告警', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'cursors.json'), '{"group:1": {"lastMi', 'utf8')
  writeFileSync(join(dir, 'gaps.json'), '{"gaps": [', 'utf8')
  const { log, warns } = spyLog()

  const cursors = openCursors({ dataDir: dir, log })
  const gaps = openGaps({ dataDir: dir, log })

  assert.equal(cursors.get('group:1'), null)
  assert.deepEqual(cursors.list(), [])
  assert.deepEqual(gaps.list(), [])
  assert.equal(warns.length, 2)
})
