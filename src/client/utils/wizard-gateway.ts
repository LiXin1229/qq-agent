// Luma · 设置向导第一步的纯判断：目录检查结果怎么算「通过」、怎么显示。
// 抽成独立文件是为了脱离 React 跑单测（test/qq-agent-onboarding/wizard.test.mjs）。

/** 一次目录检查的结果；dir 记录检查时的输入，用来判断结果是否属于当前目录。 */
export interface GatewayDirCheck {
  dir: string
  installed: boolean
  reason: string
  version: string
}

/** 检查结果提示的语气：成功 / 失败。 */
export type GatewayCheckTone = 'ok' | 'err'

/** 检查结果要显示的一行字。 */
export interface GatewayCheckHint {
  tone: GatewayCheckTone
  text: string
}

/**
 * 启动步骤的目录是否可用。
 * 只认「当前输入目录」的检查结果；没检查过或输入已改，就退回宿主已保存的安装状态。
 * @param dir 输入框里的目录。
 * @param check 最近一次检查结果（null = 还没点过「检查」）。
 * @param savedInstalled 宿主已保存的配置是否指向一个可用目录。
 * @returns 是否放行。
 */
export function isGatewayInstalled(
  dir: string,
  check: GatewayDirCheck | null,
  savedInstalled: boolean,
): boolean {
  const current = dir.trim()
  if (check && check.dir.trim() === current) return check.installed
  return savedInstalled === true
}

/**
 * 检查结果对应的提示；结果不属于当前目录时不给提示。
 * @param dir 输入框里的目录。
 * @param check 最近一次检查结果。
 * @returns 提示（语气 + 文字），或 null。
 */
export function describeGatewayCheck(dir: string, check: GatewayDirCheck | null): GatewayCheckHint | null {
  if (!check || check.dir.trim() !== dir.trim()) return null
  if (check.installed) {
    return { tone: 'ok', text: `✓ 找到了 SnowLuma${check.version ? ` v${check.version}` : ''}` }
  }
  return { tone: 'err', text: check.reason || '这个目录里没有 index.mjs' }
}
