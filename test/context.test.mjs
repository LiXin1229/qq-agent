// 消费边界单测：撤销读即时生效（含 revokedReadAt 留痕）、directed 新鲜度判定、过期积压的数据面前提。
//
// 跑法：npm run test:context（或 npm test）

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'luma-context-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createAccessStore } = await loadSource('core/store/access')
const { openFeed } = await loadSource('store/feed')
const { readContext, isFreshDirected, FRESH_DIRECTED_MS } = await loadSource('store/context')

/** 主人号：初始化 access store 用。 */
const OWNER = '8000'
/** 固定的「现在」：所有 at 都相对它算。 */
const NOW = 1_700_000_000_000

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-context-'))
}

/**
 * 造一条 feed 记录，字段可覆盖。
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
    at: NOW,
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

test('readContext：撤销读后立即返回空，access.json 里留下撤销时刻', async () => {
  const dir = tempDir()
  const access = createAccessStore({ dataDir: dir, ownerUin: OWNER })
  access.grantRead('group:123')
  const feed = openFeed({ dataDir: dir, now: () => NOW })
  feed.append([
    rec({ mid: 'm1', at: NOW - 3000 }),
    rec({ mid: 'm2', at: NOW - 2000 }),
    rec({ mid: 'm3', at: NOW - 1000 }),
  ])
  await feed.flush()

  assert.deepEqual(
    readContext(feed, access, 'group:123').map((item) => item.mid),
    ['m1', 'm2', 'm3'],
  )
  assert.deepEqual(
    readContext(feed, access, 'group:123', { limit: 1 }).map((item) => item.mid),
    ['m3'],
    '窗口与条数参数要透传',
  )

  access.revokeRead('group:123')
  assert.deepEqual(readContext(feed, access, 'group:123'), [], '撤销读后消费链整体跳过，不缓存旧结果')

  const saved = JSON.parse(readFileSync(join(dir, 'access.json'), 'utf8'))
  assert.equal(saved.chats['group:123'].read, false)
  assert.equal(typeof saved.chats['group:123'].revokedReadAt, 'number', '停用区间要可解释')
  assert.deepEqual(readContext(feed, access, 'private:789'), [], '没授权过的会话也读不到')
  await feed.close()
})

test('isFreshDirected：live 恒真，backfill 按 10 分钟边界', () => {
  const cases = [
    { name: 'live 很久以前也真', rec: rec({ src: 'live', bf: null, at: NOW - 3 * 3600_000 }), expect: true },
    { name: 'backfill 刚拿到', rec: rec({ src: 'backfill', bf: 'restart', at: NOW }), expect: true },
    { name: 'backfill 9 分钟前', rec: rec({ src: 'backfill', bf: 'restart', at: NOW - 9 * 60_000 }), expect: true },
    {
      name: 'backfill 正好 10 分钟',
      rec: rec({ src: 'backfill', bf: 'restart', at: NOW - FRESH_DIRECTED_MS }),
      expect: true,
    },
    { name: 'backfill 11 分钟前', rec: rec({ src: 'backfill', bf: 'restart', at: NOW - 11 * 60_000 }), expect: false },
    { name: 'backfill 一小时前', rec: rec({ src: 'backfill', bf: 'grant', at: NOW - 3600_000 }), expect: false },
    { name: '时间在未来也算新鲜', rec: rec({ src: 'backfill', bf: 'grant', at: NOW + 60_000 }), expect: true },
  ]

  for (const item of cases) assert.equal(isFreshDirected(item.rec, NOW), item.expect, item.name)
})

test('过期积压的数据面前提：上下文都留着，只有新鲜的才允许开/续会话', async () => {
  const dir = tempDir()
  const access = createAccessStore({ dataDir: dir, ownerUin: OWNER })
  access.grantRead('group:123')
  const feed = openFeed({ dataDir: dir, now: () => NOW })
  feed.append([
    rec({
      mid: 'dinner',
      at: NOW - 30 * 60_000,
      text: '11:45 有人一起吃饭吗',
      src: 'backfill',
      bf: 'restart',
      atBot: true,
    }),
    rec({
      mid: 'homework',
      at: NOW - 5 * 60_000,
      text: '作业周五交',
      src: 'backfill',
      bf: 'restart',
      atBot: true,
    }),
    rec({ mid: 'live-old', at: NOW - 3 * 3600_000, text: '昨晚的闲聊', src: 'live', bf: null }),
  ])
  await feed.flush()

  const context = readContext(feed, access, 'group:123')
  assert.equal(context.length, 3, '上下文要能回答「之前群里说了什么」，过期的也不删')

  const openable = context.filter((item) => isFreshDirected(item, NOW)).map((item) => item.mid)
  assert.deepEqual(openable, ['live-old', 'homework'], '过期饭局不打扰，新作业与实时消息照常')
  await feed.close()
})
