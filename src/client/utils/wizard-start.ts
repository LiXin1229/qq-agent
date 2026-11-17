// Luma · 设置向导第 1 步的纯逻辑：启动按钮能不能点、协议同意是否记住。
// 抽成独立文件是为了脱离 React / 浏览器跑单测（test/qq-agent-onboarding/wizard.test.mjs）。

/** 协议同意记录的 localStorage key。 */
export const CONSENT_KEY = 'luma.wizard.consent'

/** 只用到 getItem / setItem 的存储接口；浏览器传 localStorage，测试传假的。 */
export interface ConsentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * 取浏览器的 localStorage；隐私模式下访问它本身就可能抛错。
 * @returns localStorage，取不到时 null。
 */
export function getConsentStorage(): ConsentStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * 读协议同意状态。
 * @param storage 存储；null 或读取失败都按未同意处理。
 * @returns 是否同意过。
 */
export function readConsent(storage: ConsentStorage | null): boolean {
  if (!storage) return false
  try {
    return storage.getItem(CONSENT_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 记住协议同意；写不进去也不影响本次流程。
 * @param storage 存储。
 * @returns 无。
 */
export function rememberConsent(storage: ConsentStorage | null): void {
  if (!storage) return
  try {
    storage.setItem(CONSENT_KEY, '1')
  } catch {
    // 隐私模式下写不进去，下次重新勾选即可
  }
}

/**
 * 第 1 步的「下一步」能不能点：目录可用、SnowLuma 已运行，且用户本人已勾选同意协议。
 * @param installed 目录是否可用。
 * @param running SnowLuma 是否在运行。
 * @param consented 是否已同意协议。
 * @returns 是否放行。
 */
export function canLeaveLaunchStep(installed: boolean, running: boolean, consented: boolean): boolean {
  return installed && running && consented
}

/**
 * 「启动 SnowLuma」按钮能不能点：目录可用、已同意协议、没在运行、也不在启动中。
 * @param installed 目录是否可用。
 * @param running 是否已在运行。
 * @param starting 是否正在启动。
 * @param consented 是否已同意协议。
 * @returns 是否可点。
 */
export function canStartSnowLuma(
  installed: boolean,
  running: boolean,
  starting: boolean,
  consented: boolean,
): boolean {
  return installed && consented && !running && !starting
}
