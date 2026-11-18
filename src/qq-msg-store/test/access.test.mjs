// 权限模型细则回归：只保留行为表覆盖不到的边界。
//
// 分工：
//   - 契约（A-01 ~ A-06）在 src/qq-msg-store/test/01-access.test.mjs，行为变了改那边；
//   - 这里只放实现细则：没配主人号不做短路、撤销写、重启恢复与排序、坏字段逐格收窄。
//
// 跑法：npm run test:access（或 npm test）
// 源码是 TypeScript，这里用 esbuild 把模块打成临时 ESM 再 import，测的是实现本身。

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
  const dir = mkdtempSync(join(tmpdir(), 'luma-access-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createAccessStore } = await loadSource('qq-msg-store/access')

/**
 * 造一个临时数据目录（每个用例一份，互不干扰）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-access-'))
}

/**
 * 假时钟：时间往前走由 tick 控制，权限记录的四个时刻才能被断言。
 * @param {number} start 起始毫秒。
 * @returns {{ now: () => number, tick: (ms?: number) => void }}
 */
function clock(start = 1_700_000_000_000) {
  let t = start
  return {
    now: () => t,
    tick: (ms = 1000) => {
      t += ms
    },
  }
}

/**
 * 读回 access.json（文件不存在时返回 null）。
 * @param {string} dir 数据目录。
 * @returns {any} 解析后的内容。
 */
function readAccessFile(dir) {
  const file = join(dir, 'access.json')
  return JSON.parse(readFileSync(file, 'utf8'))
}

test('没配主人号时不做短路：不能凭 chatId 猜出主人', () => {
  const access = createAccessStore({ dataDir: tempDir(), ownerUin: '', now: () => 0 })
  assert.equal(access.ownerChatId(), '')
  assert.equal(access.canRead('private:10001'), false, '主人号为空时不能凭 chatId 猜')
  assert.equal(access.canRead('group:123'), false)
  assert.equal(access.canWrite('group:123'), false)
  assert.deepEqual(access.list(), [])
})

test('撤销写权限：同一进程内立即生效，并记录撤销时刻', () => {
  const dir = tempDir()
  const c = clock()
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })
  access.grantWrite('group:789')
  c.tick(2_000)

  assert.deepEqual(access.revokeWrite('group:789'), { changed: true })
  assert.equal(access.canWrite('group:789'), false, '不需要等异步，热表当场就变')
  assert.deepEqual(access.revokeWrite('group:789'), { changed: false })

  const saved = readAccessFile(dir)
  assert.equal(saved.chats['group:789'].write, false)
  assert.equal(saved.chats['group:789'].revokedWriteAt, 1_700_000_002_000)
})

test('重启后从 access.json 恢复权限；list 不包含主人私聊且按 chatId 排序', () => {
  const dir = tempDir()
  const c = clock()
  const first = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })
  first.grantWrite('group:9')
  first.grantRead('group:1')
  first.grantRead('private:789')

  const second = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })
  assert.equal(second.canRead('group:1'), true)
  assert.equal(second.canRead('private:789'), true)
  assert.equal(second.canWrite('group:9'), true)

  const ids = second.list().map((item) => item.chatId)
  assert.deepEqual(ids, ['group:1', 'group:9', 'private:789'])
  assert.equal(second.list()[0].readGrantedAt, c.now())
})

test('access.json 字段类型不对：逐格收窄，坏字段按默认值', () => {
  const dir = tempDir()
  writeFileSync(
    join(dir, 'access.json'),
    JSON.stringify({
      chats: {
        'group:1': { read: 'yes', write: true, readGrantedAt: '昨天', revokedWriteAt: 1234 },
        'group:2': '不是对象',
      },
    }),
    'utf8',
  )
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: () => 0 })

  assert.equal(access.canRead('group:1'), false, '字符串 "yes" 不算授权')
  assert.equal(access.canWrite('group:1'), true)
  assert.equal(access.list()[0].readGrantedAt, null)
  assert.equal(access.list()[0].revokedWriteAt, 1234)
  assert.equal(access.canRead('group:2'), false)
})
