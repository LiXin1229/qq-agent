// Luma · 投递策略（全局姿态）
//
// Policy 是「整体能不能发、发多快」的唯一配置来源，落在 <dataDir>/policy.json：
//   - 每次投递都现读文件，改完不用重启，下一条动作立即生效（设计文档要求的热生效）；
//   - 文件不存在 / JSON 坏掉 / 字段类型不对时退回默认值，不阻塞投递；
//   - 审批 / 披露 / 敏感字段等维度等对应步骤落地时，带着消费逻辑一起回到这里，不提前占位。
//
// 与「会话权限」（access.json，见 core/store/access.ts）的分工：
//   Policy 管全局姿态（人手调、热生效），access 管单个会话的读写授权（机器写、撤销即生效）；
//   两边都过才发，任何一边都能拒，谁也不能越过另一边放行。
//
// 默认值刻意与设计文档对齐：群消息 3 条/小时、私聊 5 条/小时，总开关默认开。

import { join } from 'node:path'

import { readJson } from '../core/store.js'

/** Policy 文件名。 */
export const POLICY_FILE = 'policy.json'

/** 策略结构：只有这三项在投递链路里生效，其余维度后续步骤再带回来。 */
export interface Policy {
  /** 总开关：关闭时一切对外动作只写审计、不真发（主人通道也不例外）。 */
  masterSwitch: boolean
  /** 允许的动作能力，例如 group.post / user.dm。 */
  capabilities: string[]
  /** 限频规则，例如 { "group.post": "3/hour" }；主人通道免限频（保底通知不受洪泛拖累）。 */
  rateLimit: Record<string, string>
}

/** 默认策略：总开关开、群 3 条/小时、私聊 5 条/小时。 */
export const DEFAULT_POLICY: Policy = {
  masterSwitch: true,
  capabilities: ['group.read', 'group.post', 'user.dm'],
  rateLimit: { 'group.post': '3/hour', 'user.dm': '5/hour' },
}

/**
 * 把未知值收窄成字符串数组；不是数组时用默认值，空数组保持为空。
 * @param value 外部值。
 * @param fallback 默认值。
 * @returns 收窄后的数组。
 */
function asStringArray(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback]
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/**
 * 把未知值收窄成「能力 → 限频规则」表；缺字段用默认值，显式空对象表示不限频。
 * @param value 外部值。
 * @param fallback 默认值。
 * @returns 收窄后的限频表。
 */
function asRateLimit(value: unknown, fallback: Record<string, string>): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ...fallback }
  const out: Record<string, string> = {}
  for (const [key, rule] of Object.entries(value as Record<string, unknown>)) {
    if (typeof rule === 'string' && rule.trim() !== '') out[key.trim()] = rule.trim()
  }
  return out
}

/**
 * 把外部数据收窄成完整 Policy；缺字段填默认值。
 * 文件里多出来的未知字段（比如旧版占位字段）直接忽略，不报错。
 * @param raw 未知结构。
 * @returns 完整策略。
 */
export function normalizePolicy(raw: unknown): Policy {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    masterSwitch: typeof src.masterSwitch === 'boolean' ? src.masterSwitch : DEFAULT_POLICY.masterSwitch,
    capabilities: asStringArray(src.capabilities, DEFAULT_POLICY.capabilities),
    rateLimit: asRateLimit(src.rateLimit, DEFAULT_POLICY.rateLimit),
  }
}

/** 策略读取出口。 */
export interface PolicyStore {
  /** policy.json 的绝对路径（面板 / 排障用）。 */
  file: string
  /** 现读当前策略；读不到用默认值。 */
  current(): Policy
}

/**
 * 打开策略存储。
 * 不缓存：文件很小，每次投递读一次，才能保证改完 Policy 下一条动作即生效。
 * @param options.dataDir 插件数据目录。
 * @returns 策略出口。
 */
export function createPolicyStore(options: { dataDir: string }): PolicyStore {
  const file = join(options.dataDir, POLICY_FILE)
  return {
    file,
    current(): Policy {
      return normalizePolicy(readJson<unknown>(file, null))
    },
  }
}
