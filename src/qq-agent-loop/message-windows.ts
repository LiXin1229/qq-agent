import { existsSync, readJson, writeJson } from '../core/store.js'

/** 主人私聊的固定静默窗口：最后一条消息之后等 5 秒再唤醒。 */
export const OWNER_QUIET_SECONDS = 5
/**
 * 「自动」窗口的默认规则；message-windows.json 的 rules 可逐项覆盖。
 * quietSeconds 为常态窗口；最近 120 秒消息数达到 burstCount 时改用 burstSeconds；
 * 近 1 小时消息数达到 busyCount 且活跃时段（5 分钟粒度）达到 busyPeriods 时改用 busySeconds。
 */
const defaults = { quietSeconds: 7, burstSeconds: 30, busySeconds: 180, burstCount: 5, busyCount: 60, busyPeriods: 4 }
type Rules = typeof defaults
type Config = { version?: number; rules: Partial<Rules>; conversations: Record<string, number | 'auto'> }
const initial: Config = { version: 2, rules: defaults, conversations: {} }

export function createMessageWindows(file: string, now: () => number) {
  if (!existsSync(file)) writeJson(file, initial)
  else {
    const config = readJson<Config>(file, initial)
    if (config?.version === undefined && config?.rules?.quietSeconds === 5) {
      writeJson(file, { ...config, version: 2, rules: { ...config.rules, quietSeconds: defaults.quietSeconds } })
    }
  }
  // One counter per second. Only the most recent hour contributes.
  const traffic = new Map<string, Map<number, number>>()
  function observe(chatId: string) {
    const second = Math.floor(now() / 1000)
    const counts = traffic.get(chatId) ?? new Map<number, number>()
    traffic.set(chatId, counts)
    for (const key of counts.keys()) if (key <= second - 3600) counts.delete(key)
    counts.set(second, (counts.get(second) ?? 0) + 1)
  }
  function settings(chatId: string, config = readJson<Config>(file, initial)) {
    const rules = { ...defaults }
    for (const key of Object.keys(defaults) as (keyof Rules)[]) {
      const value = config?.rules?.[key]
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483) rules[key] = value
    }
    const second = Math.floor(now() / 1000)
    let hourly = 0
    let recent = 0
    const periods = new Set<number>()
    for (const [key, count] of traffic.get(chatId) ?? []) {
      if (key <= second - 3600) continue
      hourly += count
      periods.add(Math.floor(key / 300))
      if (key > second - 120) recent += count
    }
    let recommendedSeconds = rules.quietSeconds
    if (hourly >= rules.busyCount && periods.size >= rules.busyPeriods) recommendedSeconds = rules.busySeconds
    else if (recent >= rules.burstCount) recommendedSeconds = rules.burstSeconds
    const override = overrideOf(config, chatId)
    return { recommendedSeconds, seconds: override ?? recommendedSeconds }
  }
  /**
   * 取某个会话的窗口覆盖值；没配、配成 'auto' 或数值不合法都算没有覆盖。
   * @param config 当前配置。
   * @param chatId 会话 id。
   * @returns 合法的覆盖秒数，或 undefined（跟随推荐值）。
   */
  function overrideOf(config: Config, chatId: string): number | undefined {
    const override = config?.conversations?.[chatId]
    return typeof override === 'number' && Number.isSafeInteger(override) && override >= 0 && override <= 2147483
      ? override : undefined
  }
  /**
   * 修改某个会话的窗口：'auto' 表示删除覆盖、跟随推荐值，数字表示固定秒数。
   * @param chatId 会话 id（group:123 / private:789）。
   * @param value 'auto' 或 0~2147483 的整数秒。
   * @returns 保存结果。
   */
  function setConversation(chatId: string, value: number | 'auto'): { ok: boolean; message?: string } {
    if (!/^(group|private):\d+$/.test(chatId)) return { ok: false, message: '会话 id 不合法' }
    if (value !== 'auto' && (!Number.isSafeInteger(value) || value < 0 || value > 2147483)) {
      return { ok: false, message: '窗口秒数不合法' }
    }
    const config = readJson<Config | null>(file, initial) ?? initial
    const conversations = { ...(config.conversations ?? {}) }
    if (value === 'auto') delete conversations[chatId]
    else conversations[chatId] = value
    writeJson(file, { ...config, version: 2, rules: config.rules ?? defaults, conversations })
    return { ok: true }
  }
  function snapshot(chatIds: string[], ownerChatId?: string) {
    const config = readJson<Config>(file, initial)
    return Object.fromEntries(chatIds.map(id => [id, id === ownerChatId
      ? { recommendedSeconds: OWNER_QUIET_SECONDS, seconds: OWNER_QUIET_SECONDS, override: undefined }
      : { ...settings(id, config), override: overrideOf(config, id) }]))
  }
  return { observe, settings, snapshot, setConversation, clear: () => traffic.clear() }
}
