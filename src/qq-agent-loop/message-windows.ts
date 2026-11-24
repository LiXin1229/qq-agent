import { existsSync, readJson, writeJson } from '../core/store.js'

const defaults = { quietSeconds: 5, burstSeconds: 30, busySeconds: 180, burstCount: 5, busyCount: 90, busyPeriods: 6 }
type Rules = typeof defaults
type Config = { rules: Partial<Rules>; conversations: Record<string, number | 'auto'> }
const initial: Config = { rules: defaults, conversations: {} }

export function createMessageWindows(file: string, now: () => number) {
  if (!existsSync(file)) writeJson(file, initial)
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
    const override = config?.conversations?.[chatId]
    const seconds = typeof override === 'number' && Number.isSafeInteger(override) && override >= 0 && override <= 2147483
      ? override : recommendedSeconds
    return { recommendedSeconds, seconds }
  }
  function snapshot(chatIds: string[]) {
    const config = readJson<Config>(file, initial)
    return Object.fromEntries(chatIds.map(id => [id, settings(id, config)]))
  }
  return { observe, settings, snapshot, clear: () => traffic.clear() }
}
