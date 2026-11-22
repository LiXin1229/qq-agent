// qq-agent-loop 的 cron 计算测试。
//
// 只测纯函数：解析、下一次触发时间、时区格式化；不启动 agent，也不等真实时间。

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

/**
 * 把指定的 TS 模块打包成临时 ESM 文件并 import。
 * @param {string} relativePath 相对 src/ 的路径（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadModule(relativePath) {
  const source = fileURLToPath(new URL(`../../../src/${relativePath}.ts`, import.meta.url))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'node',
  })
  const dir = mkdtempSync(join(tmpdir(), 'qq-agent-cron-test-'))
  const file = join(dir, 'bundle.mjs')
  writeFileSync(file, result.outputFiles[0].text, 'utf8')
  try {
    return await import(pathToFileURL(file).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 2026-11-22 00:00:00 UTC = 上海时间 08:00（周日）。 */
const FROM = Date.UTC(2026, 10, 22, 0, 0, 0)

test('parseCron：接受常见语法，拒绝非法输入', async () => {
  const { parseCron } = await loadModule('qq-agent-loop/cron')

  const spec = parseCron('*/15 9-18 * * 1-5')
  assert.ok(spec)
  assert.deepEqual([...spec.minutes], [0, 15, 30, 45])
  assert.deepEqual([...spec.hours], [9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
  assert.equal(spec.dayRestricted, false)
  assert.equal(spec.weekdayRestricted, true)
  assert.deepEqual([...spec.weekdays], [1, 2, 3, 4, 5])

  // 7 等价于周日
  assert.deepEqual([...parseCron('0 0 * * 7').weekdays], [0])

  assert.equal(parseCron('* * * *'), null)
  assert.equal(parseCron('60 * * * *'), null)
  assert.equal(parseCron('* * * * 8'), null)
  assert.equal(parseCron('a * * * *'), null)
  assert.equal(parseCron('*/0 * * * *'), null)
})

test('nextCronRun：按 Asia/Shanghai 计算下一次时间', async () => {
  const { nextCronRun } = await loadModule('qq-agent-loop/cron')

  // 每 5 分钟：08:05 上海 = 00:05 UTC
  assert.equal(nextCronRun('*/5 * * * *', FROM), Date.UTC(2026, 10, 22, 0, 5, 0))
  // 每天 09:00：2026-11-22 09:00 上海 = 01:00 UTC
  assert.equal(nextCronRun('0 9 * * *', FROM), Date.UTC(2026, 10, 22, 1, 0, 0))
  // 工作日 09:00：2026-11-22 是周日，下一次是 11-23（周一）
  assert.equal(nextCronRun('0 9 * * 1-5', FROM), Date.UTC(2026, 10, 23, 1, 0, 0))
  // 闰年 2 月 29 日 00:00 上海：2028-02-28 16:00 UTC
  assert.equal(nextCronRun('0 0 29 2 *', FROM), Date.UTC(2028, 1, 28, 16, 0, 0))
  // 非法表达式给 null
  assert.equal(nextCronRun('bad cron', FROM), null)
})

test('formatZoned：输出东八区可读时间', async () => {
  const { formatZoned } = await loadModule('qq-agent-loop/cron')
  assert.equal(formatZoned(Date.UTC(2026, 10, 22, 1, 5, 0)), '2026-11-22 09:05')
})
