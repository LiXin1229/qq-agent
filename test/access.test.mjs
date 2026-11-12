// 权限模型单测：设计 §2.2 规则表逐行覆盖，时间全部注入，不碰真磁盘以外的东西。
//
// 跑法：npm run test:access（或 npm test）
// 源码是 TypeScript，这里用 esbuild 把模块打成临时 ESM 再 import，测的是实现本身。

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'luma-access-mod-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { createAccessStore } = await loadSource('core/store/access')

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
 * 收集日志的假出口：坏文件告警靠它断言。
 * @returns {{ log: object, warns: string[] }}
 */
function spyLog() {
  const warns = []
  return {
    warns,
    log: { debug() {}, info() {}, warn: (msg) => warns.push(String(msg)), error() {} },
  }
}

/**
 * 读回 access.json（文件不存在时返回 null）。
 * @param {string} dir 数据目录。
 * @returns {any} 解析后的内容。
 */
function readAccessFile(dir) {
  const file = join(dir, 'access.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

test('主人私聊恒为读 + 写，授予/撤销都是空操作，且不写进 access.json', () => {
  const dir = tempDir()
  const c = clock()
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })

  assert.equal(access.ownerChatId(), 'private:10001')
  assert.equal(access.canRead('private:10001'), true)
  assert.equal(access.canWrite('private:10001'), true)

  assert.deepEqual(access.grantRead('private:10001'), { changed: false })
  assert.deepEqual(access.revokeWrite('private:10001'), { changed: false })
  assert.equal(access.canRead('private:10001'), true)
  assert.equal(access.canWrite('private:10001'), true)

  assert.equal(existsSync(join(dir, 'access.json')), false, '磁盘上不该有主人私聊的条目')
  assert.deepEqual(access.list(), [])
})

test('未授权会话默认既不读也不写；没配主人号时不做短路', () => {
  const access = createAccessStore({ dataDir: tempDir(), ownerUin: '', now: () => 0 })
  assert.equal(access.ownerChatId(), '')
  assert.equal(access.canRead('private:10001'), false, '主人号为空时不能凭 chatId 猜')
  assert.equal(access.canRead('group:123'), false)
  assert.equal(access.canWrite('group:123'), false)
  assert.deepEqual(access.list(), [])
})

test('授予读权限：changed 为 true，热表立即生效，并落盘带上授予时刻', () => {
  const dir = tempDir()
  const c = clock()
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })

  assert.deepEqual(access.grantRead('group:123'), { changed: true })
  assert.equal(access.canRead('group:123'), true)
  assert.equal(access.canWrite('group:123'), false, '读权限不隐含写权限')

  const saved = readAccessFile(dir)
  assert.equal(saved.chats['group:123'].read, true)
  assert.equal(saved.chats['group:123'].write, false)
  assert.equal(saved.chats['group:123'].readGrantedAt, c.now())
  assert.equal(saved.chats['group:123'].revokedReadAt, null)
})

test('重复授予读权限：changed 为 false，access.json 不重写', () => {
  const dir = tempDir()
  const c = clock()
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })
  access.grantRead('group:123')

  const file = join(dir, 'access.json')
  const content = readFileSync(file, 'utf8')
  const mtime = statSync(file).mtimeMs
  c.tick(60_000)

  assert.deepEqual(access.grantRead('group:123'), { changed: false })
  assert.equal(readFileSync(file, 'utf8'), content, '文件内容不该变')
  assert.equal(statSync(file).mtimeMs, mtime, '文件不该被重写')
  assert.equal(JSON.parse(content).chats['group:123'].readGrantedAt, 1_700_000_000_000, '授予时刻不该被刷新')
})

test('撤销读权限：立即不可读，记录撤销时刻，保留原授予时刻', () => {
  const dir = tempDir()
  const c = clock()
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })
  access.grantRead('group:123')
  const grantedAt = c.now()

  c.tick(5_000)
  assert.deepEqual(access.revokeRead('group:123'), { changed: true })
  assert.equal(access.canRead('group:123'), false)
  assert.deepEqual(access.revokeRead('group:123'), { changed: false }, '重复撤销是空操作')

  const saved = readAccessFile(dir)
  assert.equal(saved.chats['group:123'].read, false)
  assert.equal(saved.chats['group:123'].readGrantedAt, grantedAt)
  assert.equal(saved.chats['group:123'].revokedReadAt, grantedAt + 5_000)
})

test('只读不写：观察模式，能消费不能发言', () => {
  const access = createAccessStore({ dataDir: tempDir(), ownerUin: '10001', now: () => 0 })
  access.grantRead('group:456')
  assert.equal(access.canRead('group:456'), true)
  assert.equal(access.canWrite('group:456'), false)
})

test('只写不读：单向广播，能发言但收不到', () => {
  const dir = tempDir()
  const c = clock()
  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: c.now })
  assert.deepEqual(access.grantWrite('group:789'), { changed: true })
  assert.equal(access.canWrite('group:789'), true)
  assert.equal(access.canRead('group:789'), false)

  const saved = readAccessFile(dir)
  assert.equal(saved.chats['group:789'].writeGrantedAt, c.now())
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

test('access.json 写坏：按空权限启动、不崩溃、日志有告警', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'access.json'), '{"chats": {"group:123": {"read": tr', 'utf8')
  const { log, warns } = spyLog()

  const access = createAccessStore({ dataDir: dir, ownerUin: '10001', now: () => 0, log })
  assert.equal(access.canRead('group:123'), false)
  assert.deepEqual(access.list(), [])
  assert.equal(warns.length, 1)
  assert.match(warns[0], /access\.json/)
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
