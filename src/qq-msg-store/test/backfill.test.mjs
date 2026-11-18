// 游标 / 缺口落盘细则回归：只保留行为表覆盖不到的存储边界。
//
// 分工：
//   - 回补行为（S-02 / S-03 / S-04）在 src/qq-msg-store/test/05-start-reconnect.test.mjs，
//     行为变了改那边；
//   - 这里只放它没测到的：重开 store 后游标与缺口能读回、坏文件按空数据启动并告警。
//
// 跑法：npm run test:backfill（或 npm test）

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
  const dir = mkdtempSync(join(tmpdir(), 'luma-backfill-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { openCursors, openGaps } = await loadSource('qq-msg-store/cursors')

/**
 * 造一个临时数据目录（每个用例一份）。
 * @returns {string} 目录绝对路径。
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), 'luma-backfill-'))
}

/**
 * 收集日志的假出口：坏文件告警靠它断言。
 * @returns {{ log: object, warns: string[] }}
 */
function spyLog() {
  const warns = []
  return { warns, log: { debug() {}, info() {}, warn: (m) => warns.push(String(m)), error() {} } }
}

test('游标与缺口落盘：重开 store 后都能读回来', () => {
  const dir = tempDir()
  const cursors = openCursors({ dataDir: dir })
  cursors.set('group:5', { lastMid: '42', lastSeq: 42, lastAt: 42_000 })
  const gaps = openGaps({ dataDir: dir })
  gaps.record({ chatId: 'group:5', at: 1, reason: '超上限', bf: 'grant' })

  const reopened = openCursors({ dataDir: dir })
  assert.deepEqual(reopened.get('group:5'), { lastMid: '42', lastSeq: 42, lastAt: 42_000 })
  assert.deepEqual(
    reopened.list().map((item) => item.chatId),
    ['group:5'],
  )

  const reopenedGaps = openGaps({ dataDir: dir })
  assert.equal(reopenedGaps.list('group:5').length, 1)
  assert.equal(reopenedGaps.list('group:other').length, 0)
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
