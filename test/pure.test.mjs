// 纯逻辑单测：直接测 src/ 下的工具函数，不需要 DSH 宿主、假控制台或构建产物。
//
// 跑法：npm test
// 源码是 TypeScript，这里用 esbuild 把每个模块打成临时 ESM 再 import，
// 保证测的是实现本身，而不是复制一份逻辑。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'luma-pure-'))
  const file = join(dir, 'mod.mjs')
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { passwordProblems, generatePassword, pickBotProcess, describeProcessListError } =
  await loadSource('onebot/snowluma/manager')
const { DEFAULT_CONFIG, normalizeConfig, mergeConfig } = await loadSource('core/config')
const { detectInstall, readOneBotEndpoint, endpointHostPort } = await loadSource('onebot/snowluma/detect')

/**
 * 造一个最小进程条目（挑进程时只用到 pid 和 uin）。
 * @param {number} pid 进程号。
 * @param {string} uin 登录的 QQ 号。
 * @returns {object} 进程条目。
 */
function proc(pid, uin) {
  return { pid, uin, injected: false, connected: false }
}

// ---------- 控制台密码强度 ----------

test('密码强度：逐条指出不合规项，合格的密码返回空数组', () => {
  assert.deepEqual(passwordProblems(''), ['至少 10 位', '要有小写字母', '要有大写字母', '要有符号（比如 ! @ #）'])
  assert.ok(passwordProblems('abcdefghij').includes('要有大写字母'))
  assert.ok(passwordProblems('Abcdefghij').includes('要有符号（比如 ! @ #）'))
  assert.ok(passwordProblems('Abcdefgh1# ').includes('不能有空格'))
  assert.deepEqual(passwordProblems('Abcdefgh1#!'), [])
})

test('自动生成的密码满足 SnowLuma 规则，且每次都不一样', () => {
  const a = generatePassword()
  const b = generatePassword()
  assert.deepEqual(passwordProblems(a), [])
  assert.deepEqual(passwordProblems(b), [])
  assert.notEqual(a, b)
})

// ---------- 挑机器人号进程 ----------

test('挑机器人号进程：多个声称是机器人号时拒绝，认不出号时宁可不接', () => {
  const bot = '10001'
  const only = pickBotProcess([proc(1, bot), proc(2, '20002')], bot)
  assert.equal(only.proc.pid, 1)
  assert.equal(only.reason, '')

  const duplicated = pickBotProcess([proc(1, bot), proc(2, bot)], bot)
  assert.equal(duplicated.proc, null)
  assert.match(duplicated.reason, /有多个进程声称是机器人号/)

  const unknownMany = pickBotProcess([proc(1, ''), proc(2, '')], bot)
  assert.equal(unknownMany.proc, null)
  assert.match(unknownMany.reason, /认不出/)

  const loneUnknown = pickBotProcess([proc(7, '')], bot)
  assert.equal(loneUnknown.proc, null)
  assert.match(loneUnknown.reason, /未登录/)

  const empty = pickBotProcess([], bot)
  assert.equal(empty.proc, null)
  assert.match(empty.reason, /请打开 10001 的 QQ 客户端/)
})

test('读进程列表失败：普通错误原样返回', () => {
  assert.equal(describeProcessListError(new Error('连不上')), '连不上')
})

// ---------- 配置归一化 / 合并 ----------

test('配置归一化：空值 / 非法端口 / 自动接入依赖自动启动', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG)
  const cfg = normalizeConfig({
    botQQ: '  10001  ',
    userQQ: 123,
    autoAttach: true,
    snowluma: { autoStart: false, webuiPort: 70000, webuiPassword: '   pw   ', passwordAuto: 'yes' },
  })
  assert.equal(cfg.botQQ, '10001')
  assert.equal(cfg.userQQ, '', '非字符串一律为空')
  assert.equal(cfg.autoAttach, false, '没开自动启动时自动接入强制 false')
  assert.equal(cfg.snowluma.webuiPort, DEFAULT_CONFIG.snowluma.webuiPort)
  assert.equal(cfg.snowluma.webuiPassword, 'pw')
  assert.equal(cfg.snowluma.passwordAuto, false)
})

test('配置合并：只认出现且类型正确的字段，端口越界保留原值', () => {
  const base = normalizeConfig({
    botQQ: '10001',
    userQQ: '10002',
    autoAttach: true,
    snowluma: { autoStart: true, webuiPort: 6000 },
  })
  const merged = mergeConfig(base, {
    botQQ: '  20002  ',
    userQQ: 999,
    snowluma: { webuiPort: 0, dir: '  D:\\SnowLuma  ' },
  })
  assert.equal(merged.botQQ, '20002')
  assert.equal(merged.userQQ, '10002', '非字符串保留原值')
  assert.equal(merged.snowluma.webuiPort, 6000, '非法端口保留原值')
  assert.equal(merged.snowluma.dir, 'D:\\SnowLuma')
  assert.equal(merged.autoAttach, true, '自动启动开着时保留自动接入')
})

test('主人私聊轮数预算可部分更新，软上限不会超过硬上限', () => {
  const base = normalizeConfig({ ownerRoundBudget: { softRounds: 5, hardRounds: 12, noProgressRounds: 3 } })
  const merged = mergeConfig(base, { ownerRoundBudget: { hardRounds: 4, noProgressRounds: 0 } })
  assert.deepEqual(merged.ownerRoundBudget, { softRounds: 4, hardRounds: 4, noProgressRounds: 3 })
  assert.deepEqual(normalizeConfig({ ownerRoundBudget: { softRounds: '8', hardRounds: -1 } }).ownerRoundBudget,
    { softRounds: 8, hardRounds: 12, noProgressRounds: 3 })
})

test('配置合并：关掉自动启动时，自动接入一并被收窄', () => {
  const base = normalizeConfig({ autoAttach: true, snowluma: { autoStart: true } })
  const merged = mergeConfig(base, { snowluma: { autoStart: false } })
  assert.equal(merged.autoAttach, false)
})

// ---------- 目录检测 / OneBot 地址 ----------

test('目录检测：空目录 / 中文路径 / 缺入口 / 正常安装', () => {
  assert.equal(detectInstall('').installed, false)
  assert.match(detectInstall('D:\\中文目录').reason, /中文/)
  const dir = mkdtempSync(join(tmpdir(), 'luma-detect-'))
  assert.match(detectInstall(dir).reason, /index\.mjs/)
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(join(dir, 'index.mjs'), '// x')
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '1.2.3' }))
  const inst = detectInstall(dir)
  assert.equal(inst.installed, true)
  assert.equal(inst.version, '1.2.3')
})

test('读 OneBot 地址：全局配置 + 单号覆盖 + snapshot 模式', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luma-endpoint-'))
  mkdirSync(join(dir, 'config'), { recursive: true })
  writeFileSync(
    join(dir, 'config', 'onebot.json'),
    JSON.stringify({
      networks: {
        httpServers: [{ host: '0.0.0.0', port: 3000, accessToken: 'global-tok', path: '/' }],
        wsServers: [{ host: '127.0.0.1', port: 3001 }],
      },
    }),
  )
  const global = readOneBotEndpoint(dir, '10001')
  assert.equal(global.found, true)
  assert.equal(global.httpUrl, 'http://127.0.0.1:3000')
  assert.equal(global.wsUrl, 'ws://127.0.0.1:3001')
  assert.equal(global.httpToken, 'global-tok')

  writeFileSync(
    join(dir, 'config', 'onebot_10001.json'),
    JSON.stringify({
      networks: { httpServers: [{ host: '127.0.0.1', port: '4000', accessToken: 'per-tok', path: 'ob' }] },
    }),
  )
  const merged = readOneBotEndpoint(dir, '10001')
  assert.equal(merged.httpUrl, 'http://127.0.0.1:4000/ob')
  assert.equal(merged.httpToken, 'per-tok')
  assert.equal(merged.wsUrl, 'ws://127.0.0.1:3001', '单号文件没写的部分仍用全局配置')

  writeFileSync(
    join(dir, 'config', 'onebot_10001.json'),
    JSON.stringify({ mode: 'snapshot', networks: { httpServers: [{ host: '::', port: 5000 }] } }),
  )
  const snapshot = readOneBotEndpoint(dir, '10001')
  assert.equal(snapshot.httpUrl, 'http://127.0.0.1:5000')
  assert.equal(snapshot.httpToken, '')
  assert.equal(snapshot.wsUrl, '', 'snapshot 模式不再和全局叠加')

  const none = readOneBotEndpoint(mkdtempSync(join(tmpdir(), 'luma-empty-')), '10001')
  assert.equal(none.found, false)
  assert.equal(none.httpUrl, '')
})

test('从地址里拆 host / port：解析不了就返回 null', () => {
  assert.deepEqual(endpointHostPort('http://127.0.0.1:3000/ob'), { host: '127.0.0.1', port: 3000 })
  assert.deepEqual(endpointHostPort('ws://localhost:4000'), { host: 'localhost', port: 4000 })
  assert.equal(endpointHostPort(''), null)
  assert.equal(endpointHostPort('不是地址'), null)
})
