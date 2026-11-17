// Luma · 设置向导第一步的纯校验：两个 QQ 号的格式与互不相同。
// 抽成独立文件是为了能脱离 React / 浏览器跑单测（test/qq-agent-onboarding/wizard.test.mjs）。

/** 第一步的校验结果。 */
export interface QQCheck {
  /** 机器人号合法：5~11 位纯数字。 */
  botOk: boolean
  /** 主人号合法：5~11 位纯数字。 */
  ownerOk: boolean
  /** 两个号填成了同一个。 */
  same: boolean
  /** 能不能进下一步：两个号都合法且不相同。 */
  ok: boolean
}

/** QQ 号的合法形态：5~11 位 ASCII 数字。 */
const QQ_PATTERN = /^\d{5,11}$/

/**
 * 校验向导第一步的两个 QQ 号（首尾空白先去掉）。
 * @param botQQ 机器人 QQ 号。
 * @param ownerQQ 主人 QQ 号。
 * @returns 分项结果与总判断。
 */
export function checkQQ(botQQ: string, ownerQQ: string): QQCheck {
  const bot = botQQ.trim()
  const owner = ownerQQ.trim()
  const botOk = QQ_PATTERN.test(bot)
  const ownerOk = QQ_PATTERN.test(owner)
  const same = bot.length > 0 && bot === owner
  return { botOk, ownerOk, same, ok: botOk && ownerOk && !same }
}
