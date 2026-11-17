// Luma · 投递唯一出口（分步实现方案第 2 步）
//
// 所有对外发送都必须走这里，顺序固定：
//   目标解析 → 会话写权限 → masterSwitch → capabilities → 网关地址 → 限频 → 发送 → 审计
//
// 两层权限在这里收口，取交集（AND），谁都只能拒、不能越过对方放行：
//   - access（access.json 热表）：这个会话准不准写，机器授予 / 撤销，撤销下一条即生效；
//   - policy（policy.json 全局姿态）：整体准不准、发多快，人手改、热生效。
// 主人私聊通道：access 恒可写（代码短路）、限频豁免（保底通知不被洪泛拖累），
//   但总开关 / 能力检查照拦——那是人肉急停与全局姿态。
//
//   - Policy 每次现读（src/delivery/policy.ts），改文件不用重启；
//   - 限频按动作做内存滑动窗口（重启清零，本步不落盘）；
//   - 每次尝试都写 <dataDir>/delivery.jsonl：谁、发到哪、内容、每道检查的结果；
//   - 披露 / 审批 / 敏感字段等后续维度到对应步骤再往这条管道里插检查。
//
// 默认传输就是 OneBot HTTP（callAction）。测试注入 send 即可换成假网关。

import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

import type { LogSink } from '../core/logger.js'
import { redact } from '../core/redact.js'
import { callAction, errorDetail, failText } from '../onebot/action.js'
import type { OneBotEndpoint } from '../onebot/types.js'
import { createPolicyStore } from './policy.js'
import type { Policy } from './policy.js'

/** 投递目标：私聊某人，或发到某个群。 */
export type DeliveryTarget = { kind: 'private'; userId: string } | { kind: 'group'; groupId: string }

/** 会话写权限出口：AccessStore（core/store/access.ts）结构上就满足它。 */
export interface DeliveryAccess {
  /** 该会话现在能不能写（access.json 热表；主人私聊恒 true）。 */
  canWrite(chatId: string): boolean
  /** 主人私聊的会话 id（形如 private:10001）；没配主人号时为空串。 */
  ownerChatId(): string
}

/** 投递结果：sent 表示真的发出去了，其余都只写审计。 */
export type DeliveryStatus = 'sent' | 'blocked' | 'rate-limited' | 'failed'

/** 单道检查的结果。skip 表示前序检查未通过，这一道没有执行。 */
export interface DeliveryCheck {
  /** 检查名：target / masterSwitch / capability / endpoint / rateLimit / send。 */
  name: string
  /** 通过 / 失败 / 未执行。 */
  status: 'pass' | 'fail' | 'skip'
  /** 给审计和排障看的说明。 */
  detail: string
}

/** 一次投递请求。 */
export interface DeliveryRequest {
  /** 发到哪。 */
  target: DeliveryTarget
  /** 消息正文（纯文本，auto_escape）。 */
  text: string
  /** 谁发起的：self-test / session / automation / task / owner，写进审计的 who。 */
  origin: string
  /** 为什么发：写进审计的 why，面板与排障用。 */
  reason?: string
}

/** 一次投递的结果。 */
export interface DeliveryResult {
  /** 是否真的发出（等价于 status === 'sent'）。 */
  ok: boolean
  /** 结果分类。 */
  status: DeliveryStatus
  /** 面向调用方的一句话。 */
  message: string
  /** 解析出的 OneBot 动作；目标不合法时为 null。 */
  action: string | null
  /** 解析出的能力；目标不合法时为 null。 */
  capability: string | null
  /** 被哪道权限闸拦下：'writePerm' = 会话写权限（行为表 W-02）；未被闸拦时为 null。 */
  gate: 'writePerm' | null
  /** 被闸拦下时的投递目标（结构化拒绝的一部分，编排层据此汇报是哪个会话拒的）；未被拦时为 null。 */
  target: DeliveryTarget | null
  /** 本次审计记录 id（delivery.jsonl 里可查）。 */
  auditId: string
  /** 每道检查的结果（未执行的标记 skip）。 */
  checks: DeliveryCheck[]
  /** 网关 retcode（拿到响应时有）。 */
  retcode?: number
}

/** 一条投递审计。 */
export interface DeliveryAuditEntry {
  /** 尝试时刻（ms）。 */
  at: number
  /** 审计 id。 */
  id: string
  /** 谁发起的（对应 DeliveryRequest.origin）。 */
  who: string
  /** 为什么发（对应 DeliveryRequest.reason）。 */
  why: string
  /** 发到哪。 */
  target: DeliveryTarget
  /** OneBot 动作；目标不合法时为 null。 */
  action: string | null
  /** 能力；目标不合法时为 null。 */
  capability: string | null
  /** 消息正文（落盘前统一过 redact）。 */
  content: string
  /** 每道检查的结果。 */
  checks: DeliveryCheck[]
  /** 最终结果。 */
  result: DeliveryStatus
  /** 网关 retcode。 */
  retcode?: number
  /** 网关失败说明。 */
  gatewayMessage?: string
}

/** 传输函数签名：默认是 callAction，测试可注入假网关。 */
export type DeliveryTransport = (
  endpoint: OneBotEndpoint,
  action: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
) => Promise<Record<string, unknown>>

/** 创建投递出口的依赖。 */
export interface DeliveryOptions {
  /** 插件数据目录：policy.json 与 delivery.jsonl 都放这里。 */
  dataDir: string
  /** 现读 OneBot 地址（面板改端口后下一条动作生效）。 */
  endpoint: () => OneBotEndpoint
  /** 传输实现；默认 OneBot HTTP。 */
  send?: DeliveryTransport
  /** 取当前时刻，默认 Date.now；测试注入假时钟。 */
  now?: () => number
  /** 单次请求超时（ms），默认 5000。 */
  timeoutMs?: number
  /** 会话写权限热表；每次投递现取，撤销下一条即生效。
   *  不注入时本道检查记 skip 并放行（单测 / 降级路径用；宿主装配恒注入）。 */
  access?: () => DeliveryAccess | undefined
  /** 日志出口。 */
  log?: LogSink
}

/** 投递出口。 */
export interface Delivery {
  /** 投递一条消息；不会抛异常，失败都落在返回值与审计里。 */
  deliver(request: DeliveryRequest): Promise<DeliveryResult>
  /** policy.json 的绝对路径。 */
  policyFile: string
  /** delivery.jsonl 的绝对路径。 */
  auditFile: string
}

/** 检查顺序：审计里固定的字段顺序，方便人读。 */
const CHECK_ORDER = ['target', 'access', 'masterSwitch', 'capability', 'endpoint', 'rateLimit', 'send'] as const

/** 解析后的目标：动作、能力、参数名与服务端 id。 */
interface ResolvedTarget {
  /** access.json 用的会话 id（group:123 / private:456）。 */
  chatId: string
  /** 私聊 userId / 群 groupId。 */
  id: number
  /** OneBot 参数名。 */
  idField: 'user_id' | 'group_id'
  /** OneBot 动作名。 */
  action: 'send_private_msg' | 'send_group_msg'
  /** Policy 能力名。 */
  capability: 'user.dm' | 'group.post'
}

/** 限频规则解析结果。 */
interface RateLimit {
  /** 窗口内最多几条。 */
  max: number
  /** 窗口长度（ms）。 */
  windowMs: number
}

/** 时间单位 → 毫秒。 */
const RATE_UNITS: Record<string, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  分钟: 60_000,
  小时: 3_600_000,
  天: 86_400_000,
}

/**
 * 把投递目标解析成 OneBot 动作与能力；id 必须是正整数。
 * @param target 投递目标。
 * @returns 解析结果；不合法时返回 null。
 */
function resolveTarget(target: DeliveryTarget): ResolvedTarget | null {
  const raw = target.kind === 'private' ? target.userId : target.groupId
  const text = String(raw ?? '').trim()
  if (!/^\d{1,12}$/.test(text)) return null
  const id = Number(text)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  return target.kind === 'private'
    ? {
        chatId: `private:${id}`,
        id,
        idField: 'user_id',
        action: 'send_private_msg',
        capability: 'user.dm',
      }
    : { chatId: `group:${id}`, id, idField: 'group_id', action: 'send_group_msg', capability: 'group.post' }
}

/**
 * 解析 "3/hour" 这类限频规则。
 * @param rule 规则文本。
 * @returns 解析结果；格式不认识时返回 null。
 */
function parseRateRule(rule: string): RateLimit | null {
  const match = /^(\d+)\s*\/\s*([a-z\u4e00-\u9fa5]+)$/i.exec(rule.trim())
  if (!match) return null
  const max = Number(match[1] ?? '')
  const windowMs = RATE_UNITS[(match[2] ?? '').toLowerCase()]
  if (!Number.isSafeInteger(max) || max <= 0 || windowMs === undefined) return null
  return { max, windowMs }
}

/**
 * 给审计用的一句话目标描述。
 * @param target 投递目标。
 * @returns 形如「私聊 10002」/「群 123456」。
 */
function describeTarget(target: DeliveryTarget): string {
  return target.kind === 'private' ? `私聊 ${target.userId}` : `群 ${target.groupId}`
}

/**
 * 创建投递出口。
 * @param options 见 DeliveryOptions。
 * @returns 投递出口；policy / 限频窗口 / 审计 id 都封装在闭包里。
 */
export function createDelivery(options: DeliveryOptions): Delivery {
  const now = options.now ?? Date.now
  const log = options.log
  const send = options.send ?? callAction
  const timeoutMs = Math.max(1, options.timeoutMs ?? 5000)
  const policies = createPolicyStore({ dataDir: options.dataDir })
  const auditFile = join(options.dataDir, 'delivery.jsonl')

  /** 按动作统计的滑动窗口：key 是 capability，值是窗口内的投递时刻。 */
  const buckets = new Map<string, number[]>()
  /** 审计 id 的自增序号：同一毫秒内多次投递也能区分。 */
  let seq = 0

  /**
   * 追加一条审计；写失败只告警，不影响投递结果。
   * @param entry 完整审计记录。
   * @returns 无。
   */
  function recordAudit(entry: DeliveryAuditEntry): void {
    try {
      mkdirSync(options.dataDir, { recursive: true })
      appendFileSync(auditFile, `${redact(JSON.stringify(entry))}\n`, 'utf8')
    } catch (error) {
      log?.warn(`投递审计写入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 现读 Policy 并做限频检查（只读不写窗口）。
   * @param capability 能力名。
   * @param rule 限频规则；没配置时传 undefined。
   * @param at 当前时刻。
   * @returns 是否通过、说明、解析出的规则与窗口内已用次数。
   */
  function checkRate(
    capability: string,
    rule: string | undefined,
    at: number,
  ): { ok: boolean; detail: string; limit: RateLimit | null; hits: number[] } {
    if (rule === undefined) return { ok: true, detail: '未配置限频', limit: null, hits: [] }
    const limit = parseRateRule(rule)
    if (limit === null) return { ok: true, detail: `规则无效：${rule}，未限频`, limit: null, hits: [] }
    const hits = (buckets.get(capability) ?? []).filter((time) => at - time < limit.windowMs)
    buckets.set(capability, hits)
    return {
      ok: hits.length < limit.max,
      detail: `已用 ${hits.length}/${limit.max}（${rule}）`,
      limit,
      hits,
    }
  }

  /**
   * 投递一条消息：所有检查、发送与审计都在这里收口。
   * @param request 投递请求。
   * @returns 投递结果（不抛异常）。
   */
  async function deliver(request: DeliveryRequest): Promise<DeliveryResult> {
    const at = now()
    seq += 1
    const auditId = `dlv_${at}_${seq}`
    const checks = new Map<string, DeliveryCheck>()
    let action: string | null = null
    let capability: string | null = null
    /** 被哪道权限闸拦下（当前只有 writePerm）；未被闸拦时保持 null。 */
    let gate: 'writePerm' | null = null
    /** 被闸拦下时的投递目标；未被拦时保持 null。 */
    let gatedTarget: DeliveryTarget | null = null

    /**
     * 记一道检查。
     * @param name 检查名。
     * @param status 结果。
     * @param detail 说明。
     * @returns 无。
     */
    const mark = (name: string, status: DeliveryCheck['status'], detail: string): void => {
      checks.set(name, { name, status, detail })
    }

    /**
     * 收尾：补齐未执行的检查 → 写审计 → 记日志 → 返回结果。
     * @param status 结果分类。
     * @param message 一句话说明。
     * @param extra 网关附加信息。
     * @returns 投递结果。
     */
    const finish = (
      status: DeliveryStatus,
      message: string,
      extra: { retcode?: number; gatewayMessage?: string } = {},
    ): DeliveryResult => {
      const list = CHECK_ORDER.map(
        (name): DeliveryCheck => checks.get(name) ?? { name, status: 'skip', detail: '未执行（前序未通过）' },
      )
      const entry: DeliveryAuditEntry = {
        at,
        id: auditId,
        who: request.origin,
        why: request.reason ?? '',
        target: request.target,
        action,
        capability,
        content: request.text,
        checks: list,
        result: status,
        ...extra,
      }
      recordAudit(entry)
      if (status === 'sent') log?.info(`投递成功：${request.origin} → ${describeTarget(request.target)}`)
      else log?.warn(`投递未发出（${status}）：${describeTarget(request.target)}；${message}`)
      return {
        ok: status === 'sent',
        status,
        message,
        action,
        capability,
        gate,
        target: gatedTarget,
        auditId,
        checks: list,
        ...(extra.retcode === undefined ? {} : { retcode: extra.retcode }),
      }
    }

    const resolved = resolveTarget(request.target)
    if (resolved === null) {
      mark('target', 'fail', `目标不合法：${describeTarget(request.target)}`)
      return finish('blocked', '投递目标不合法：QQ 号 / 群号要是正整数')
    }
    action = resolved.action
    capability = resolved.capability
    mark('target', 'pass', describeTarget(request.target))

    // 会话写权限（access.json 热表）：每次投递现取，撤销下一条即生效。
    // 拒绝走结构化 gate（行为表 W-02）：{gate:"writePerm", target} 返回编排层，
    // 不是抛异常、不是静默吞——Task 据此汇报「这个群现在不允许我说话」
    const access = options.access?.()
    const isOwner = access !== undefined && access.ownerChatId() === resolved.chatId
    if (access === undefined) {
      mark('access', 'skip', '未接入权限表（单测 / 降级路径）')
    } else if (!access.canWrite(resolved.chatId)) {
      mark('access', 'fail', `${resolved.chatId} 无写权限`)
      gate = 'writePerm'
      gatedTarget = request.target
      return finish('blocked', `会话未授权写入：${resolved.chatId}`)
    } else {
      mark('access', 'pass', isOwner ? `${resolved.chatId}（主人通道，恒可写）` : resolved.chatId)
    }

    // 每次投递现读 Policy：改文件后下一条动作立即生效
    const policy: Policy = policies.current()
    if (!policy.masterSwitch) {
      mark('masterSwitch', 'fail', '总开关关闭')
      return finish('blocked', '总开关关闭：本次只写审计，没有发出')
    }
    mark('masterSwitch', 'pass', '开启')

    if (!policy.capabilities.includes(capability)) {
      mark('capability', 'fail', `缺少 ${capability}`)
      return finish('blocked', `缺少投递能力：${capability}`)
    }
    mark('capability', 'pass', capability)

    const endpoint = options.endpoint()
    if (!endpoint.httpUrl) {
      mark('endpoint', 'fail', '没有 OneBot HTTP 地址')
      return finish('failed', 'SnowLuma 配置里没读到 OneBot HTTP 地址：在 SnowLuma 控制台里给它开一个 HTTP 服务')
    }
    mark('endpoint', 'pass', endpoint.httpUrl)

    if (isOwner) {
      // 保底通道不受限频拖累：额度被某处 bug 洪泛耗光时，熔断 / 审批通知仍要能到主人手里
      mark('rateLimit', 'pass', '主人通道免限频')
    } else {
      const rate = checkRate(capability, policy.rateLimit[capability], at)
      if (!rate.ok) {
        mark('rateLimit', 'fail', rate.detail)
        return finish('rate-limited', `触发限频：${capability} ${policy.rateLimit[capability] ?? ''}；本次只写审计`)
      }
      mark('rateLimit', 'pass', rate.detail)
      if (rate.limit !== null) buckets.set(capability, [...rate.hits, at])
    }

    const payload: Record<string, unknown> = {
      [resolved.idField]: resolved.id,
      message: request.text,
      auto_escape: true,
    }
    let json: Record<string, unknown>
    try {
      json = await send(endpoint, action, payload, timeoutMs)
    } catch (error) {
      const detail = errorDetail(error)
      mark('send', 'fail', detail)
      log?.warn(`投递请求失败：${detail}`)
      return finish('failed', `没连上 QQ 网关：${error instanceof Error ? error.message : String(error)}`)
    }

    const ok = json.status === 'ok' || json.retcode === 0
    const retcode = typeof json.retcode === 'number' ? json.retcode : undefined
    if (!ok) {
      const reason = failText(json)
      mark('send', 'fail', `retcode=${String(json.retcode ?? '')} ${reason}`)
      return finish('failed', `发送失败：${reason}`, {
        ...(retcode === undefined ? {} : { retcode }),
        gatewayMessage: reason,
      })
    }
    mark('send', 'pass', retcode === undefined ? '网关已接受' : `retcode=${retcode}`)
    return finish('sent', '消息已发出', retcode === undefined ? {} : { retcode })
  }

  return { deliver, policyFile: policies.file, auditFile }
}
