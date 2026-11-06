// Luma · 状态语义：把 /status 的字段翻译成「一句话说清现状」。
//
// 逻辑阶段会搬到宿主半边（control.ts 直接产出 advice），这里先临时承担这层映射；
// 界面上所有状态文案都只从这里出，页面本身不做判断。

import type { StatusPayload } from './api'

/** 状态区要渲染的内容：徽标 + 一句话原因。 */
export interface Advice {
  /** 与 CSS 的配色对应：ok 绿 / wait 黄 / warn 黄 / bad 红 / idle 灰。 */
  tone: 'ok' | 'wait' | 'warn' | 'bad' | 'idle'
  /** 徽标文字（未配置 / 连接中 / 已连接 …）。 */
  badge: string
  /** 一句话说清原因（含该做什么）；已连接、连接中时为空。 */
  reason: string
  /** 原因里带「去下载 SnowLuma」这个动作（目录里没找到时面板会在提示条后加下载链接）。 */
  download?: boolean
}

/** 输入框里这个目录的即时检查结果（还没保存的新值也能判）。 */
export interface DirCheck {
  /** 检查的是哪个目录。 */
  dir: string
  /** 目录里有没有 index.mjs。 */
  installed: boolean
}

/**
 * 把 /status 的字段翻译成状态区内容。
 * @param status 状态响应。
 * @param dirty 表单是否有未保存的修改（有修改时要提示「请重新连接」）。
 * @param dirCheck 输入框目录的即时检查结果；没有就退回状态里已保存的目录。
 * @returns 状态区内容。
 */
export function adviceOf(status: StatusPayload, dirty = false, dirCheck: DirCheck | null = null): Advice {
  const { state, login, botQQ, snowluma, endpoint } = status
  /** 目录以输入框为准（可能是还没保存的新值）。 */
  const dir = dirCheck ? dirCheck.dir : snowluma.dir
  /** 这个目录里有没有 SnowLuma。 */
  const installed = dirCheck ? dirCheck.installed : snowluma.installed

  // 什么都没填：首次使用的降级形态（未来向导接管这一步）
  if (!botQQ && !dir && !endpoint.wsUrl) {
    return { tone: 'idle', badge: '未配置', reason: '还没配置，填好下面两项就能连上' }
  }
  if (state === 'connected') {
    if (login?.mismatch) {
      return { tone: 'warn', badge: '号不对', reason: `连上的是 ${login.uin}，不是机器人号 ${botQQ}` }
    }
    if (dirty) {
      return { tone: 'warn', badge: '配置已修改', reason: '配置被修改，请重新连接' }
    }
    return { tone: 'ok', badge: '已连接', reason: '' }
  }
  if (state === 'connecting') {
    return { tone: 'wait', badge: '连接中', reason: '' }
  }
  if (!botQQ) {
    return { tone: 'bad', badge: '未连接', reason: '还没填机器人 QQ 号' }
  }
  if (!endpoint.wsUrl) {
    if (!dir) {
      return { tone: 'bad', badge: '未连接', reason: '还没填 SnowLuma 目录' }
    }
    if (!installed) {
      return { tone: 'bad', badge: '未连接', reason: `在 ${dir} 里没找到 index.mjs`, download: true }
    }
    return { tone: 'bad', badge: '未连接', reason: `SnowLuma 里还没接入 ${botQQ}，确认这个号已登录` }
  }
  // 地址有了但没连上：最常见的原因是 SnowLuma 没运行
  return { tone: 'bad', badge: '未连接', reason: '连不上 QQ 网关，SnowLuma 可能没启动' }
}

/**
 * 状态点配色：正常绿、进行中 / 值得注意黄、失败红、未配置灰。
 * @param tone 状态语气。
 * @returns 状态点的修饰类名。
 */
export function toneDot(tone: Advice['tone']): string {
  if (tone === 'ok') return 'ok'
  if (tone === 'warn' || tone === 'wait') return 'warn'
  if (tone === 'bad') return 'err'
  return ''
}
