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
}

/**
 * 把 /status 的字段翻译成状态区内容。
 * @param status 状态响应。
 * @returns 状态区内容。
 */
export function adviceOf(status: StatusPayload): Advice {
  const { state, login, botQQ, snowluma, endpoint } = status

  // 什么都没填：首次使用的降级形态（未来向导接管这一步）
  if (!botQQ && !snowluma.dir && !endpoint.wsUrl) {
    return { tone: 'idle', badge: '未配置', reason: '还没配置，填好下面两项就能连上' }
  }
  if (state === 'connected') {
    if (login?.mismatch) {
      return { tone: 'warn', badge: '号不对', reason: `连上的是 ${login.uin}，不是机器人号 ${botQQ}` }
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
    if (!snowluma.dir) {
      return { tone: 'bad', badge: '未连接', reason: '还没填 SnowLuma 目录' }
    }
    if (!snowluma.installed) {
      return { tone: 'bad', badge: '未连接', reason: '这个目录里没有 SnowLuma' }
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
