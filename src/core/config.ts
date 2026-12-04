// Luma · 配置读写：默认值、类型收窄、合并面板提交的补丁。
//
// 不做 zod：字段就那么几个，手写收窄函数已经够用，也避免引入运行时依赖。
// 配置落在 ~/.dsh/plugins-data/luma/config.json，面板可以通过 /luma/api/config 改。

import { configFile, readJson, writeJson } from './store.js'

/** SnowLuma 相关的配置。 */
export interface SnowLumaConfig {
  /** 主人自己解压出来的 SnowLuma 目录；空 = 还没填。 */
  dir: string
  /** 插件装载（= 启动 DSH）时顺手启动 SnowLuma；面板上的开关，默认关。 */
  autoStart: boolean
  /** SnowLuma 控制台（WebUI）端口：调它的管理接口要用，默认 5099。 */
  webuiPort: number
  /** 控制台密码：插件自动生成并保存，用来登录它的管理接口（接入机器人号、同意协议）。 */
  webuiPassword: string
  /** 密码是插件自动生成的（面板可以显示出来，主人自己设的则显示为空）。 */
  passwordAuto: boolean
}

export interface OwnerRoundBudget {
  softRounds: number
  hardRounds: number
  noProgressRounds: number
}

export const DEFAULT_OWNER_ROUND_BUDGET: OwnerRoundBudget = { softRounds: 8, hardRounds: 12, noProgressRounds: 3 }
// 默认工具日志最大字符数，0 表示不截断。
export const DEFAULT_TOOL_LOG_MAX_CHARS = 200

function normalizeToolLogMaxChars(value: unknown, fallback = DEFAULT_TOOL_LOG_MAX_CHARS): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function normalizeOwnerRoundBudget(raw: unknown, fallback = DEFAULT_OWNER_ROUND_BUDGET): OwnerRoundBudget {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const positive = (value: unknown, defaultValue: number) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : defaultValue
  const hardRounds = positive(src.hardRounds, fallback.hardRounds)
  return {
    softRounds: Math.min(positive(src.softRounds, fallback.softRounds), hardRounds),
    hardRounds,
    noProgressRounds: positive(src.noProgressRounds, fallback.noProgressRounds),
  }
}

/** 插件全部配置。 */
export interface LumaConfig {
  agentEnabled: boolean
  /** 机器人 QQ 号；用来在 SnowLuma 里认出该注入哪个 QQ 进程。 */
  botQQ: string
  /** 主人 QQ 号；权限判断用，插件只服务这个号。 */
  userQQ: string
  /** 插件装载（= 启动 DSH）时用已保存的机器人号自动接入；面板开关，默认关。 */
  autoAttach: boolean
  ownerRoundBudget: OwnerRoundBudget
  /** Agent 工具日志的参数和结果摘要长度，0 表示不截断。 */
  toolLogMaxChars: number
  snowluma: SnowLumaConfig
}

/** 默认配置：全部为空。空目录 = 没装 SnowLuma。 */
export const DEFAULT_CONFIG: LumaConfig = {
  agentEnabled: true,
  botQQ: '',
  userQQ: '',
  autoAttach: false,
  ownerRoundBudget: DEFAULT_OWNER_ROUND_BUDGET,
  toolLogMaxChars: DEFAULT_TOOL_LOG_MAX_CHARS,
  snowluma: { dir: '', autoStart: false, webuiPort: 5099, webuiPassword: '', passwordAuto: false },
}

/**
 * 把未知值收窄成字符串（去掉首尾空白），非字符串一律当空。
 * @param value 外部传进来的值。
 * @returns 收窄后的字符串。
 */
function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 把未知值收窄成布尔（只有真正的 true / false 才算数）。
 * @param value 外部传进来的值。
 * @param fallback 不是布尔时用的默认值。
 * @returns 收窄后的布尔。
 */
function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 把未知值收窄成合法端口号（1–65535）。
 * @param value 外部传进来的值（数字或数字字符串）。
 * @param fallback 不合法时用的默认端口。
 * @returns 收窄后的端口。
 */
function asPort(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback
}

/**
 * 把外部数据收窄成配置对象，缺字段填默认值。
 * 用于「读文件」和「读面板提交的 JSON」两处。
 * @param raw 未知结构。
 * @returns 完整配置。
 */
export function normalizeConfig(raw: unknown): LumaConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const snowluma = (src.snowluma && typeof src.snowluma === 'object' ? src.snowluma : {}) as Record<string, unknown>
  const autoStart = asBoolean(snowluma.autoStart, DEFAULT_CONFIG.snowluma.autoStart)
  return {
    agentEnabled: asBoolean(src.agentEnabled, true),
    botQQ: asString(src.botQQ),
    userQQ: asString(src.userQQ),
    // 自动接入依赖 SnowLuma 在运行：没开自动启动时这个开关没有意义，统一收成 false
    autoAttach: autoStart ? asBoolean(src.autoAttach, DEFAULT_CONFIG.autoAttach) : false,
    ownerRoundBudget: normalizeOwnerRoundBudget(src.ownerRoundBudget),
    toolLogMaxChars: normalizeToolLogMaxChars(src.toolLogMaxChars),
    snowluma: {
      dir: asString(snowluma.dir),
      autoStart,
      webuiPort: asPort(snowluma.webuiPort, DEFAULT_CONFIG.snowluma.webuiPort),
      webuiPassword: asString(snowluma.webuiPassword),
      passwordAuto: asBoolean(snowluma.passwordAuto, DEFAULT_CONFIG.snowluma.passwordAuto),
    },
  }
}

/**
 * 用面板提交的补丁覆盖现有配置：只认出现且是字符串的字段，其余保持原值。
 * @param base 现有配置。
 * @param patch 面板提交的未知结构。
 * @returns 合并后的新配置（不写盘）。
 */
export function mergeConfig(base: LumaConfig, patch: unknown): LumaConfig {
  const src = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>
  const pick = (obj: Record<string, unknown>, key: string, fallback: string): string => {
    const value = obj[key]
    return typeof value === 'string' ? value.trim() : fallback
  }
  const pickBoolean = (obj: Record<string, unknown>, key: string, fallback: boolean): boolean => {
    const value = obj[key]
    return typeof value === 'boolean' ? value : fallback
  }
  const pickPort = (obj: Record<string, unknown>, key: string, fallback: number): number => {
    return asPort(obj[key], fallback)
  }
  const snowluma = (src.snowluma && typeof src.snowluma === 'object' ? src.snowluma : {}) as Record<string, unknown>
  const autoStart = pickBoolean(snowluma, 'autoStart', base.snowluma.autoStart)
  return {
    agentEnabled: base.agentEnabled,
    botQQ: pick(src, 'botQQ', base.botQQ),
    userQQ: pick(src, 'userQQ', base.userQQ),
    // 自动接入依赖 SnowLuma 在运行：没开自动启动时这个开关没有意义，统一收成 false
    autoAttach: autoStart ? pickBoolean(src, 'autoAttach', base.autoAttach) : false,
    ownerRoundBudget: normalizeOwnerRoundBudget(src.ownerRoundBudget, base.ownerRoundBudget),
    toolLogMaxChars: normalizeToolLogMaxChars(src.toolLogMaxChars, base.toolLogMaxChars),
    snowluma: {
      dir: pick(snowluma, 'dir', base.snowluma.dir),
      autoStart,
      webuiPort: pickPort(snowluma, 'webuiPort', base.snowluma.webuiPort),
      webuiPassword: pick(snowluma, 'webuiPassword', base.snowluma.webuiPassword),
      passwordAuto: pickBoolean(snowluma, 'passwordAuto', base.snowluma.passwordAuto),
    },
  }
}

/**
 * 读配置：文件不存在或字段坏了都退回默认值。
 * @returns 完整配置。
 */
export function loadConfig(): LumaConfig {
  return normalizeConfig(readJson<unknown>(configFile(), DEFAULT_CONFIG))
}

/**
 * 写配置：先收窄再落盘，保证磁盘上永远是完整结构。
 * @param next 待保存的配置（可以是任意结构）。
 * @returns 实际写进去的配置。
 */
export function saveConfig(next: unknown): LumaConfig {
  const config = normalizeConfig(next)
  writeJson(configFile(), config)
  return config
}
