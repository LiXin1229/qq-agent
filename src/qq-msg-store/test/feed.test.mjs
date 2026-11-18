// feed 存储细则回归：只保留行为表覆盖不到的边界。
//
// 分工：
//   - 契约（F-01 ~ F-07）在 src/qq-msg-store/test/02-feed.test.mjs，行为变了改那边；
//   - 这里只放实现细则：崩溃半行补换行、保留期删旧分片、墓碑落盘与缓冲可见、
//     按时间窗口 / limit 读取、目录里只认 yyyy-MM-dd.jsonl。
//
// 跑法：npm run test:feed（或 npm test）
// 时间全部由假时钟给，跨天与保留期都不真等；源码用 esbuild 打成临时 ESM 后 import。

import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'luma-feed-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { openFeed } = await loadSource('qq-msg-store/feed')

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-feed-'))
}

/**
 * 假时钟：分片日期、保留期都从它推导，跨天只需 tick 一天。
 * @param {number} start 起始毫秒（默认本地 2025-11-12 10:00）。
 * @returns {{ now: () => number, tick: (ms?: number) => void }}
 */
function clock(start = new Date(2025, 10, 12, 10, 0, 0).getTime()) {
  let t = start
  return {
    now: () => t,
    tick: (ms = 86_400_000) => {
      t += ms
    },
  }
}

/**
 * 把毫秒时间戳格式化成本地日期（和 feed 内部的分片命名口径一致）。
 * @param {number} ts 毫秒时间戳。
 * @returns {string} yyyy-MM-dd。
 */
function dayKey(ts) {
  const d = new Date(ts)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * 造一条最小可用记录，字段可覆盖。
 * @param {object} over 覆盖字段。
 * @returns {object} FeedRecord。
 */
function rec(over = {}) {
  return {
    v: 1,
    chatId: 'group:123',
    kind: 'group',
    mid: 'm1',
    seq: 1,
    at: 1000,
    uid: '789',
    nick: '张三',
    role: 'member',
    text: 'hello',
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
 * 读某天的分片内容（拆成非空行）。
 * @param {string} dir 数据目录。
 * @param {string} day 日期。
 * @returns {string[]} 行数组。
 */
function shardLines(dir, day) {
  const file = join(dir, 'feed', `${day}.jsonl`)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean)
}

test('崩溃残留半行：重启补换行，后续记录不粘连', async () => {
  const dir = tempDir()
  const c = clock()
  const first = openFeed({ dataDir: dir, now: c.now })
  first.append([rec({ mid: 'a1' })])
  await first.close()

  const shard = join(dir, 'feed', `${dayKey(c.now())}.jsonl`)
  appendFileSync(shard, '{"chatId":"group:123","at":', 'utf8')

  const feed = openFeed({ dataDir: dir, now: c.now })
  feed.append([rec({ mid: 'a2', at: 2000 })])
  await feed.close()

  const lines = shardLines(dir, dayKey(c.now()))
  assert.equal(lines.length, 3, '半行被换行封口，新记录独立成行')
  assert.deepEqual(
    lines.map((line) => {
      try {
        return JSON.parse(line).mid
      } catch {
        return 'bad'
      }
    }),
    ['a1', 'bad', 'a2'],
  )

  const again = openFeed({ dataDir: dir, now: c.now })
  assert.deepEqual(
    again.read('group:123').map((item) => item.mid),
    ['a1', 'a2'],
    '重启后新消息仍可读，没被半行吞掉',
  )
  await again.close()
})

test('日切与保留期：跨天产生两个分片，保留期 1 天时旧分片被删', async () => {
  const dir = tempDir()
  const c = clock()
  const feed = openFeed({ dataDir: dir, now: c.now })

  feed.append([rec({ mid: 'd1' })])
  await feed.flush()
  c.tick()
  feed.append([rec({ mid: 'd2' })])
  await feed.flush()

  assert.equal(feed.stats().files, 2)
  assert.deepEqual(
    feed.read('group:123').map((item) => item.mid),
    ['d1', 'd2'],
  )
  await feed.close()

  const again = openFeed({ dataDir: dir, now: c.now, retentionDays: 1 })
  assert.equal(again.stats().files, 1)
  assert.deepEqual(readdirSync(join(dir, 'feed')), [`${dayKey(c.now())}.jsonl`])
  await again.close()
})

test('撤回墓碑：改 recalled 不删原文，重启后仍生效', async () => {
  const dir = tempDir()
  const c = clock()
  const feed = openFeed({ dataDir: dir, now: c.now })

  feed.append([rec({ mid: 'r1' })])
  await feed.flush()
  assert.equal(feed.markRecalled('group:123', 'r1'), true)

  const [hit] = feed.read('group:123')
  assert.equal(hit.recalled, true)
  assert.equal(hit.text, 'hello', '原文不能删')
  assert.equal(feed.markRecalled('group:123', '不存在'), false)
  await feed.close()

  const again = openFeed({ dataDir: dir, now: c.now })
  assert.equal(again.read('group:123')[0].recalled, true, '墓碑要落盘，重启不丢')
  await again.close()
})

test('撤回墓碑：还没落盘的缓冲记录也能标记', async () => {
  const dir = tempDir()
  const c = clock()
  const feed = openFeed({ dataDir: dir, now: c.now })

  feed.append([rec({ mid: 'live1' })])
  assert.equal(feed.stats().buffered, 1)
  assert.equal(feed.markRecalled('group:123', 'live1'), true)
  await feed.close()

  const [line] = shardLines(dir, dayKey(c.now()))
  assert.equal(JSON.parse(line).recalled, true)
})

test('按时间窗口与尾部条数读取', async () => {
  const dir = tempDir()
  const c = clock()
  const feed = openFeed({ dataDir: dir, now: c.now })

  feed.append(Array.from({ length: 5 }, (_, i) => rec({ mid: `w${i}`, seq: i, at: (i + 1) * 1000 })))
  await feed.flush()

  assert.deepEqual(
    feed.read('group:123', { fromAt: 2000, toAt: 4000 }).map((item) => item.mid),
    ['w1', 'w2', 'w3'],
  )
  assert.deepEqual(
    feed.read('group:123', { limit: 2 }).map((item) => item.mid),
    ['w3', 'w4'],
    'limit 取最近 N 条',
  )
  await feed.close()
})

test('目录里已有别的文件时只认 yyyy-MM-dd.jsonl 分片', async () => {
  const dir = tempDir()
  const c = clock()
  mkdirSync(join(dir, 'feed'), { recursive: true })
  writeFileSync(join(dir, 'feed', 'notes.txt'), '无关文件', 'utf8')
  const feed = openFeed({ dataDir: dir, now: c.now })

  feed.append([rec({ mid: 'x1' })])
  await feed.flush()
  assert.equal(feed.stats().files, 1)
  assert.equal(existsSync(join(dir, 'feed', 'notes.txt')), true)
  await feed.close()
})
