// Luma · 设置向导第四步的纯逻辑：怎么认机器人号、进程列表怎么显示、按钮何时可点。
// 抽成独立文件是为了脱离 React / 浏览器跑单测（test/wizard.test.mjs）。

import type { SnowLumaProcess } from '../api'

/** 进程列表一行要显示的内容。 */
export interface ProcessLine {
  /** 是否就是配置里的机器人号。 */
  bot: boolean
  /** 整行文字。 */
  text: string
}

/** 进程列表只需要读取这几个字段。 */
type ProcessInfo = Pick<SnowLumaProcess, 'pid' | 'name' | 'uin' | 'nickname' | 'error'>

/**
 * 判断一个进程是不是机器人号（空 uin 一律不算）。
 * @param proc 进程信息（只用到 uin）。
 * @param botQQ 机器人 QQ 号。
 * @returns 是否就是机器人号。
 */
export function isBotProcess(proc: Pick<SnowLumaProcess, 'uin'>, botQQ: string): boolean {
  const uin = proc.uin.trim()
  return uin.length > 0 && uin === botQQ.trim()
}

/**
 * 生成进程列表的一行文字：pid · 进程名 · 登录的号（昵称）· 会不会碰 · 错误。
 * @param proc 进程信息。
 * @param botQQ 机器人 QQ 号。
 * @returns 是否机器人进程 + 整行文字。
 */
export function describeProcess(proc: ProcessInfo, botQQ: string): ProcessLine {
  const bot = isBotProcess(proc, botQQ)
  const uin = proc.uin.trim()
  const who = uin ? `${uin}${proc.nickname ? `（${proc.nickname}）` : ''}` : '认不出登录的号'
  const mark = uin ? (bot ? ' · 机器人号' : ' · 不会碰') : ''
  const error = proc.error ? ` · ${proc.error}` : ''
  return { bot, text: `pid ${proc.pid} · ${proc.name || 'QQ'} · ${who}${mark}${error}` }
}

/**
 * 第四步「接入机器人号」「看看有哪些 QQ 进程」能不能点。
 * @param running SnowLuma 是否在运行。
 * @param busy 是否有同类操作正在进行。
 * @returns 是否可点。
 */
export function canOperateAttachStep(running: boolean, busy: boolean): boolean {
  return running && !busy
}
