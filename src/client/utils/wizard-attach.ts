// Luma · 设置向导第 2 步的纯逻辑：怎么认助理号、进程列表怎么显示、按钮何时可点。
// 抽成独立文件是为了脱离 React / 浏览器跑单测（test/qq-agent-onboarding/wizard.test.mjs）。

import type { SnowLumaProcess } from '../api'

/** 进程列表一行要显示的内容。 */
export interface ProcessLine {
  /** 是否就是配置里的助理号。 */
  bot: boolean
  /** 整行文字。 */
  text: string
}

/** 进程列表只需要读取这几个字段。 */
type ProcessInfo = Pick<SnowLumaProcess, 'pid' | 'name' | 'uin' | 'nickname' | 'error' | 'injected' | 'connected'>

/**
 * 判断一个进程是不是助理号（空 uin 一律不算）。
 * @param proc 进程信息（只用到 uin）。
 * @param botQQ 助理 QQ 号。
 * @returns 是否就是助理号。
 */
export function isBotProcess(proc: Pick<SnowLumaProcess, 'uin'>, botQQ: string): boolean {
  const uin = proc.uin.trim()
  return uin.length > 0 && uin === botQQ.trim()
}

/**
 * 一个 uin 是不是能当助理号：5~11 位纯数字（空串 / "0" / 异常值都不算）。
 * @param uin 进程登录的 QQ 号。
 * @returns 是否可以设置为助理号。
 */
export function isKnownQQ(uin: string): boolean {
  return /^\d{5,11}$/.test(String(uin || '').trim())
}

/**
 * 某一行的「设为助理号并注入」能不能点：SnowLuma 在运行、没有同类操作、且 uin 可识别。
 * @param proc 进程信息（只用到 uin）。
 * @param running SnowLuma 是否在运行。
 * @param busy 是否有同类操作正在进行。
 * @returns 是否可点。
 */
export function canInjectProcess(proc: Pick<SnowLumaProcess, 'uin'>, running: boolean, busy: boolean): boolean {
  return running && !busy && isKnownQQ(proc.uin)
}

/**
 * 生成进程列表的一行文字：pid · 进程名 · 登录的号（昵称）· 会不会碰 · 注入状态 · 错误。
 * @param proc 进程信息。
 * @param botQQ 助理 QQ 号。
 * @returns 是否助理进程 + 整行文字。
 */
export function describeProcess(proc: ProcessInfo, botQQ: string): ProcessLine {
  const bot = isBotProcess(proc, botQQ)
  const uin = proc.uin.trim()
  const who = uin ? `${uin}${proc.nickname ? `（${proc.nickname}）` : ''}` : '未登录的QQ号'
  // const state = proc.connected ? ' · 已连接' : proc.injected ? ' · 已注入' : ''
  const error = proc.error ? ` · ${proc.error}` : ''
  return { bot, text: `pid ${proc.pid} · ${proc.name || 'QQ'} · ${who}${error}` }
}
