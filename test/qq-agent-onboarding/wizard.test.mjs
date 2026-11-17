// 设置向导第 1 步（启动 SnowLuma）/ 第 2 步（接入助手 QQ 号）/ 第 3 步（完成）的单测：只测纯逻辑，不碰 React / 浏览器。
//
// 跑法：npm test
// 源码是 TypeScript，这里先用 esbuild 打包成临时 ESM 再 import，
// 保证测的是 src/client/utils 下的实现本身，而不是复制一份逻辑。

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

const UTILS = new URL('../../src/client/utils/', import.meta.url)

/**
 * 把指定的 TS 工具文件打成临时 ESM 并载入。
 * @param {string} name 工具文件名（不含扩展名）。
 * @returns {Promise<Record<string, any>>} 模块导出。
 */
async function loadUtil(name) {
  const source = fileURLToPath(new URL(`${name}.ts`, UTILS))
  const result = buildSync({
    entryPoints: [source],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    write: false,
    logLevel: 'silent',
  })
  const dir = mkdtempSync(join(tmpdir(), 'luma-wizard-'))
  const file = join(dir, `${name}.mjs`)
  writeFileSync(file, result.outputFiles[0].text)
  return import(pathToFileURL(file).href)
}

const { checkQQ } = await loadUtil('wizard-validate')
const { describeGatewayCheck, isGatewayInstalled } = await loadUtil('wizard-gateway')
const { canLeaveLaunchStep, canStartSnowLuma, readConsent, rememberConsent } = await loadUtil('wizard-start')
const { canInjectProcess, describeProcess, isBotProcess, isKnownQQ } = await loadUtil('wizard-attach')

test('两个合法且不同的号：可以进下一步', () => {
  assert.deepEqual(checkQQ('123456789', '987654321'), {
    botOk: true,
    ownerOk: true,
    same: false,
    ok: true,
  })
})

test('5 位和 11 位是合法长度边界', () => {
  assert.equal(checkQQ('12345', '12345678901').ok, true)
})

test('4 位或 12 位都不合法', () => {
  assert.deepEqual(checkQQ('1234', '123456'), {
    botOk: false,
    ownerOk: true,
    same: false,
    ok: false,
  })
  assert.deepEqual(checkQQ('123456', '123456789012'), {
    botOk: true,
    ownerOk: false,
    same: false,
    ok: false,
  })
})

test('非纯数字字符一律不合法', () => {
  for (const bad of ['1234a', '123 45', '１２３４５', '+12345', '12345.6', '-12345']) {
    assert.equal(checkQQ(bad, '987654321').botOk, false, bad)
  }
})

test('空值不合法，也不会被当成两个号相同', () => {
  assert.deepEqual(checkQQ('', ''), { botOk: false, ownerOk: false, same: false, ok: false })
  assert.deepEqual(checkQQ('   ', ''), { botOk: false, ownerOk: false, same: false, ok: false })
})

test('两个号相同：不能进下一步', () => {
  const result = checkQQ('123456789', '123456789')
  assert.equal(result.botOk, true)
  assert.equal(result.ownerOk, true)
  assert.equal(result.same, true)
  assert.equal(result.ok, false)
})

test('首尾空白会被忽略', () => {
  assert.deepEqual(checkQQ(' 123456789 ', '\t987654321\n'), {
    botOk: true,
    ownerOk: true,
    same: false,
    ok: true,
  })
})

test('前导 0 仍然算合法数字', () => {
  assert.equal(checkQQ('00001', '00002').ok, true)
})

// ---------- 第 1 步：目录 ----------

test('目录检查通过且是当前目录：第 1 步放行', () => {
  const check = { dir: 'C:\\Aurabot\\snowluma', installed: true, reason: '', version: '1.2.3' }
  assert.equal(isGatewayInstalled(check.dir, check, false), true)
})

test('没点过检查：退回宿主已保存的安装状态', () => {
  assert.equal(isGatewayInstalled('C:\\Aurabot\\snowluma', null, true), true)
  assert.equal(isGatewayInstalled('C:\\Aurabot\\snowluma', null, false), false)
})

test('改了目录但没重新检查：不认旧结果，退回已保存状态', () => {
  const old = { dir: 'C:\\old', installed: true, reason: '', version: '' }
  assert.equal(isGatewayInstalled('C:\\new', old, false), false)
  assert.equal(isGatewayInstalled('C:\\new', old, true), true)
  assert.equal(describeGatewayCheck('C:\\new', old), null)
})

test('目录首尾空白不影响结果匹配', () => {
  const check = { dir: 'C:\\Aurabot\\snowluma', installed: true, reason: '', version: '' }
  assert.equal(isGatewayInstalled('  C:\\Aurabot\\snowluma  ', check, false), true)
  assert.deepEqual(describeGatewayCheck(' C:\\Aurabot\\snowluma ', check), {
    tone: 'ok',
    text: '✓ 找到了 SnowLuma',
  })
})

test('检查通过：有版本号就带上，没有就只说找到了', () => {
  const base = { dir: 'C:\\a', installed: true, reason: '' }
  assert.deepEqual(describeGatewayCheck('C:\\a', { ...base, version: '2.0.0' }), {
    tone: 'ok',
    text: '✓ 找到了 SnowLuma v2.0.0',
  })
  assert.deepEqual(describeGatewayCheck('C:\\a', { ...base, version: '' }), {
    tone: 'ok',
    text: '✓ 找到了 SnowLuma',
  })
})

test('检查失败：优先显示后端原因，没原因给默认提示', () => {
  const base = { dir: 'C:\\a', installed: false, version: '' }
  assert.deepEqual(describeGatewayCheck('C:\\a', { ...base, reason: '目录里有中文' }), {
    tone: 'err',
    text: '目录里有中文',
  })
  assert.deepEqual(describeGatewayCheck('C:\\a', { ...base, reason: '' }), {
    tone: 'err',
    text: '这个目录里没有 index.mjs',
  })
})

test('空目录：检查结果直接提示先填目录', () => {
  const check = { dir: '', installed: false, reason: '先填 SnowLuma 目录', version: '' }
  assert.equal(isGatewayInstalled('', check, false), false)
  assert.deepEqual(describeGatewayCheck('', check), { tone: 'err', text: '先填 SnowLuma 目录' })
})

// ---------- 第 1 步：协议同意 ----------

/**
 * 建一个最小的假 localStorage。
 * @param {Record<string, string>} initial 初始内容。
 * @returns {object} 带 dump 方便断言。
 */
function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => {
      data.set(key, value)
    },
    dump: () => Object.fromEntries(data),
  }
}

test('目录可用、已启动且已同意：第 1 步才能进下一步', () => {
  assert.equal(canLeaveLaunchStep(true, true, true), true)
  assert.equal(canLeaveLaunchStep(true, true, false), false)
  assert.equal(canLeaveLaunchStep(true, false, true), false)
  assert.equal(canLeaveLaunchStep(false, true, true), false)
})

test('启动按钮：目录可用、已同意、未运行、不在启动中才可点', () => {
  assert.equal(canStartSnowLuma(true, false, false, true), true)
  assert.equal(canStartSnowLuma(true, false, false, false), false)
  assert.equal(canStartSnowLuma(false, false, false, true), false)
  assert.equal(canStartSnowLuma(true, true, false, true), false)
  assert.equal(canStartSnowLuma(true, false, true, true), false)
})

test('协议同意：只认记录过的 1', () => {
  assert.equal(readConsent(fakeStorage()), false)
  assert.equal(readConsent(fakeStorage({ 'luma.wizard.consent': '1' })), true)
  assert.equal(readConsent(fakeStorage({ 'luma.wizard.consent': '0' })), false)
})

test('协议同意：存储不可用或读取失败都按未同意', () => {
  assert.equal(readConsent(null), false)
  const broken = {
    getItem() {
      throw new Error('denied')
    },
    setItem() {},
  }
  assert.equal(readConsent(broken), false)
})

test('记住协议同意：写入 1', () => {
  const storage = fakeStorage()
  rememberConsent(storage)
  assert.deepEqual(storage.dump(), { 'luma.wizard.consent': '1' })
})

test('记住协议同意：写入失败不抛错', () => {
  assert.doesNotThrow(() => rememberConsent(null))
  const broken = {
    getItem: () => null,
    setItem() {
      throw new Error('denied')
    },
  }
  assert.doesNotThrow(() => rememberConsent(broken))
})

// ---------- 第 2 步：接入助手 QQ 号 ----------

test('只有 uin 等于机器人号才算机器人进程', () => {
  assert.equal(isBotProcess({ uin: '123456789' }, '123456789'), true)
  assert.equal(isBotProcess({ uin: '123456789' }, ' 123456789 '), true)
  assert.equal(isBotProcess({ uin: '987654321' }, '123456789'), false)
  assert.equal(isBotProcess({ uin: '' }, ''), false)
  assert.equal(isBotProcess({ uin: '   ' }, '   '), false)
})

test('助理号进程：整行显示 pid / 进程 / 号（昵称）', () => {
  const line = describeProcess(
    { pid: 1234, name: 'QQ.exe', uin: '123456789', nickname: '小鱼', error: '' },
    '123456789',
  )
  assert.deepEqual(line, { bot: true, text: 'pid 1234 · QQ.exe · 123456789（小鱼）' })
})

test('别的号进程：整行不额外标注', () => {
  const line = describeProcess(
    { pid: 5678, name: 'QQ.exe', uin: '987654321', nickname: '', error: '' },
    '123456789',
  )
  assert.deepEqual(line, { bot: false, text: 'pid 5678 · QQ.exe · 987654321' })
})

test('还没选助理号：不把其他进程标成管理员号', () => {
  const line = describeProcess(
    { pid: 5678, name: 'QQ.exe', uin: '987654321', nickname: '', error: '' },
    '',
  )
  assert.deepEqual(line, { bot: false, text: 'pid 5678 · QQ.exe · 987654321' })
})

test('认不出号的进程：不标注会碰 / 不会碰', () => {
  const line = describeProcess({ pid: 9, name: '', uin: '', nickname: '', error: '' }, '123456789')
  assert.deepEqual(line, { bot: false, text: 'pid 9 · QQ · 未登录的QQ号' })
})

test('进程行的错误信息附在最后', () => {
  const line = describeProcess({ pid: 9, name: 'QQ.exe', uin: '', nickname: '', error: '读取失败' }, '123456789')
  assert.equal(line.text, 'pid 9 · QQ.exe · 未登录的QQ号 · 读取失败')
})

test('只有 5~11 位纯数字的 uin 才能设为助理号', () => {
  assert.equal(isKnownQQ('12345'), true)
  assert.equal(isKnownQQ('12345678901'), true)
  assert.equal(isKnownQQ('1234'), false)
  assert.equal(isKnownQQ('123456789012'), false)
  assert.equal(isKnownQQ(''), false)
  assert.equal(isKnownQQ('0'), false)
})

test('注入按钮：已运行、不在操作中且 uin 可识别才可点', () => {
  assert.equal(canInjectProcess({ uin: '123456789' }, true, false), true)
  assert.equal(canInjectProcess({ uin: '' }, true, false), false)
  assert.equal(canInjectProcess({ uin: '123456789' }, false, false), false)
  assert.equal(canInjectProcess({ uin: '123456789' }, true, true), false)
})
