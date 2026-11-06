// Luma · 配置读写：默认值、类型收窄、合并面板提交的补丁。
//
// 不做 zod：字段就那么几个，手写收窄函数已经够用，也避免引入运行时依赖。
// 配置落在 ~/.dsh/plugins-data/luma/config.json，面板可以通过 /luma/api/config 改。

import { configFile, readJson, writeJson } from './store.js'

/** SnowLuma 相关的配置（这轮只用到安装目录，启停留给 manager 阶段）。 */
export interface SnowLumaConfig {
  /** 主人自己解压出来的 SnowLuma 目录；空 = 还没填。 */
  dir: string
}

/** OneBot 网关地址：留空则从 SnowLuma 的配置里自动读。 */
export interface GatewayConfig {
  /** OneBot v11 HTTP 接口地址，例如 http://127.0.0.1:3000。 */
  httpUrl: string
  /** OneBot v11 正向 WS 地址，例如 ws://127.0.0.1:3001。收事件必须靠它。 */
  wsUrl: string
  /** HTTP 接口的 access token。 */
  httpToken: string
  /** WS 的 access token。 */
  wsToken: string
}

/** 插件全部配置。 */
export interface LumaConfig {
  /** 机器人 QQ 号；用来核对网关连上的到底是不是机器人。 */
  botQQ: string
  snowluma: SnowLumaConfig
  gateway: GatewayConfig
}

/** 默认配置：全部为空。空目录 = 没装 SnowLuma，空地址 = 自动读。 */
export const DEFAULT_CONFIG: LumaConfig = {
  botQQ: '',
  snowluma: { dir: '' },
  gateway: { httpUrl: '', wsUrl: '', httpToken: '', wsToken: '' },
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
 * 把外部数据收窄成配置对象，缺字段填默认值。
 * 用于「读文件」和「读面板提交的 JSON」两处。
 * @param raw 未知结构。
 * @returns 完整配置。
 */
export function normalizeConfig(raw: unknown): LumaConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const snowluma = (src.snowluma && typeof src.snowluma === 'object' ? src.snowluma : {}) as Record<string, unknown>
  const gateway = (src.gateway && typeof src.gateway === 'object' ? src.gateway : {}) as Record<string, unknown>
  return {
    botQQ: asString(src.botQQ),
    snowluma: { dir: asString(snowluma.dir) },
    gateway: {
      httpUrl: asString(gateway.httpUrl),
      wsUrl: asString(gateway.wsUrl),
      httpToken: asString(gateway.httpToken),
      wsToken: asString(gateway.wsToken),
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
  const snowluma = (src.snowluma && typeof src.snowluma === 'object' ? src.snowluma : {}) as Record<string, unknown>
  const gateway = (src.gateway && typeof src.gateway === 'object' ? src.gateway : {}) as Record<string, unknown>
  return {
    botQQ: pick(src, 'botQQ', base.botQQ),
    snowluma: { dir: pick(snowluma, 'dir', base.snowluma.dir) },
    gateway: {
      httpUrl: pick(gateway, 'httpUrl', base.gateway.httpUrl),
      wsUrl: pick(gateway, 'wsUrl', base.gateway.wsUrl),
      httpToken: pick(gateway, 'httpToken', base.gateway.httpToken),
      wsToken: pick(gateway, 'wsToken', base.gateway.wsToken),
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
