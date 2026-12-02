import type { ToolSchema } from './llm.js'
import { isValidTimeZone, parseCron } from './cron.js'
import { validInputName, validWorkspaceFile } from './task-files.js'

type Fields = Record<string, unknown>
type Schema = {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean
  items?: Schema
  enum?: unknown[]
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  maxItems?: number
  pattern?: string
  description?: string
}

export class ToolParameterError extends Error {
  constructor(readonly field: string, expected: string, received?: unknown) {
    super(`${field} ${expected}${received === undefined ? '' : `，收到 ${describe(received)}`}`)
  }
}

function describe(value: unknown): string {
  if (Array.isArray(value)) return '数组'
  if (value !== null && typeof value === 'object') return '对象'
  return (JSON.stringify(value) ?? String(value)).slice(0, 80)
}

function validate(value: unknown, schema: Schema, path: string): void {
  const type = schema.type
  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ToolParameterError(path, '应为对象', value)
    const fields = value as Fields
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(fields, key)) throw new ToolParameterError(`${path}.${key}`, '为必填字段')
    }
    for (const [key, item] of Object.entries(fields)) {
      const child = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined
      if (child) validate(item, child, `${path}.${key}`)
      else if (schema.additionalProperties === false) {
        throw new ToolParameterError(`${path}.${key}`, `不是支持的字段。可用字段为 ${Object.keys(schema.properties ?? {}).join('、')}`)
      }
    }
  } else if (type === 'array') {
    if (!Array.isArray(value)) throw new ToolParameterError(path, '应为数组', value)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      throw new ToolParameterError(path, `应至多包含 ${schema.maxItems} 项`)
    }
    if (schema.items) value.forEach((entry, index) => validate(entry, schema.items!, `${path}[${index}]`))
  } else if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !(type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value))) {
      throw new ToolParameterError(path, type === 'integer' ? '应为整数' : '应为有限数字', value)
    }
    if (schema.minimum !== undefined && value < schema.minimum) throw new ToolParameterError(path, `应至少为 ${schema.minimum}`, value)
    if (schema.maximum !== undefined && value > schema.maximum) throw new ToolParameterError(path, `应至多为 ${schema.maximum}`, value)
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      throw new ToolParameterError(path, `应大于 ${schema.exclusiveMinimum}`, value)
    }
  } else if (type && typeof value !== type) {
    throw new ToolParameterError(path, type === 'string' ? '应为字符串' : '应为布尔值 true 或 false', value)
  }
  if (schema.enum && !schema.enum.includes(value)) {
    throw new ToolParameterError(path, `应为 ${schema.enum.map(describe).join('、')} 之一`, value)
  }
  if (typeof value === 'string' && schema.pattern && !new RegExp(schema.pattern).test(value)) {
    throw new ToolParameterError(path, schema.description || `应符合 ${schema.pattern}`, value)
  }
}

const qid = '[1-9]\\d{0,14}'
export const CHAT_ID = {
  type: 'string', pattern: `^(?:private|group):${qid}$`, description: '应使用会话 ID，例如 private:123456 或 group:123456',
}
export const GROUP_CHAT_ID = {
  ...CHAT_ID, pattern: `^group:${qid}$`, description: '应使用群聊 ID，例如 group:123456',
}

function nonempty(value: unknown, field: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new ToolParameterError(field, '应填写非空字符串', value)
}

function target(value: Fields, path: string): void {
  if (!String(value.chatId).startsWith(`${value.kind}:`)) {
    const number = String(value.chatId).split(':').at(-1)
    throw new ToolParameterError(`${path}.chatId`, `应与 kind 一致，填写 "${value.kind}:${number}"`, value.chatId)
  }
}

export function queryTime(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    return Number.NaN
  }
  return Date.parse(value)
}

export function validateToolArgs(schema: ToolSchema, args: Fields, context: {
  ownerChatId?: string; jobId: string | null; now: number; legacyWorkspaceJob: boolean
} = { jobId: null, now: Date.now(), legacyWorkspaceJob: false }): Fields {
  const { name } = schema
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ToolParameterError('args', '应为 JSON 对象', args)
  const normalized = { ...args }
  if (name === 'ask') {
    if (normalized.jobId === undefined && context.jobId) normalized.jobId = context.jobId
    if (normalized.confirmPlan === true && normalized.target === undefined && context.ownerChatId) {
      normalized.target = { kind: 'private', chatId: context.ownerChatId }
    }
  }
  // 兼容旧模型曾发送的 workspace。实际工作区由 Host 决定。
  if (name === 'dshSession' && typeof normalized.workspace === 'string') delete normalized.workspace
  for (const path of ['target', 'replyScope']) {
    const address = normalized[path] as Fields | undefined
    if ((address?.kind === 'private' || address?.kind === 'group') &&
        typeof address.chatId === 'string' && new RegExp(`^${qid}$`).test(address.chatId)) {
      target(address, path)
    }
  }
  validate(normalized, schema.parameters, 'args')
  if (normalized.target) target(normalized.target as Fields, 'target')
  if (normalized.attachmentTarget) target(normalized.attachmentTarget as Fields, 'attachmentTarget')
  if (normalized.replyScope) target(normalized.replyScope as Fields, 'replyScope')
  if (normalized.text !== undefined) nonempty(normalized.text, 'text')
  if (normalized.mid !== undefined) nonempty(normalized.mid, 'mid')
  for (const field of ['id', 'jobId']) {
    if (normalized[field] !== undefined) nonempty(normalized[field], field)
  }
  if (name === 'sendMessage') {
    const attachments = (normalized.attachments ?? []) as { type: string; source: Fields }[]
    if (!attachments.length) nonempty(normalized.text, 'text')
    attachments.forEach(({ type, source }, index) => {
      const path = `attachments[${index}].source`
      const fields = source.jobId !== undefined ? ['jobId', 'artifactId']
        : ['chatId', 'messageId', type === 'image' ? 'index' : 'name']
      for (const field of Object.keys(source)) {
        if (!fields.includes(field)) throw new ToolParameterError(`${path}.${field}`, '与该附件来源不匹配')
      }
      for (const field of fields) {
        if (field === 'artifactId') {
          if (source.artifactId !== undefined) nonempty(source.artifactId, `${path}.artifactId`)
        } else if (source[field] === undefined) {
          throw new ToolParameterError(`${path}.${field}`, '为必填字段')
        }
      }
      if (source.name !== undefined && !validInputName(source.name as string)) {
        throw new ToolParameterError(`${path}.name`, '应为消息中显示的完整文件名')
      }
      if (source.jobId !== undefined) nonempty(source.jobId, `${path}.jobId`)
    })
  }
  if (name === 'subscription' && normalized.attachmentTarget !== undefined &&
      (normalized.id !== undefined || normalized.dshContinue === true)) {
    throw new ToolParameterError('attachmentTarget', '仅用于新建负责发送 QQ 附件的普通订阅')
  }
  if (name === 'scheduler' && normalized.attachmentTarget !== undefined && normalized.id !== undefined) {
    throw new ToolParameterError('attachmentTarget', '仅用于新建定时')
  }
  if (name === 'scheduler' && normalized.dshTask !== undefined) {
    if (normalized.id !== undefined) throw new ToolParameterError('dshTask', '仅用于新建定时')
    nonempty(normalized.dshTask, 'dshTask')
  }
  if (name === 'ask') {
    if (normalized.jobId === undefined) throw new ToolParameterError('jobId', '为必填字段，请先用 job 创建任务')
    if (normalized.target === undefined) {
      if (normalized.confirmPlan === true) throw new Error('方案确认只能在当前主人的实时私聊中发起')
      throw new ToolParameterError('target', '为必填字段，请填写 kind 和 chatId')
    }
    const address = normalized.target as Fields
    if (normalized.confirmPlan === true && context.ownerChatId && address.chatId !== context.ownerChatId) {
      throw new ToolParameterError('target.chatId', `方案确认请填写 "${context.ownerChatId}" 或省略 target`, address.chatId)
    }
  }
  if (name === 'queryMessages' || name === 'queryHistory') {
    const from = queryTime(normalized.fromTime)
    const before = queryTime(normalized.beforeTime)
    const format = '应为带时区的 ISO 8601 时间，例如 "2026-11-26T19:30:00+08:00"'
    if (Number.isNaN(from)) throw new ToolParameterError('fromTime', format, normalized.fromTime)
    if (Number.isNaN(before)) throw new ToolParameterError('beforeTime', format, normalized.beforeTime)
    if (from !== undefined && before !== undefined && before <= from) {
      throw new ToolParameterError('beforeTime', '应晚于 fromTime', normalized.beforeTime)
    }
  }
  if (name === 'queryJobs' && normalized.toolResultOffset !== undefined && normalized.id === undefined) {
    throw new ToolParameterError('id', '查询工具执行记录时必填，例如 "job-1"')
  }
  if (name === 'subscription' && Array.isArray(normalized.scope)) {
    normalized.scope.forEach((scope: Fields, index) => target({
      ...scope, chatId: /^\d+$/.test(String(scope.chatId)) ? `${scope.kind}:${scope.chatId}` : scope.chatId,
    }, `scope[${index}]`))
  }
  if ((name === 'scheduler' || name === 'subscription') && normalized.id === undefined) {
    if (normalized.status !== undefined) throw new ToolParameterError('id', '取消时必填，请提供已有编号')
    nonempty(normalized.title, 'title')
    nonempty(normalized.triggerAction, 'triggerAction')
    if (name === 'scheduler') nonempty(normalized.jobId, 'jobId')
    const trigger = normalized.trigger as Fields | undefined
    if (!trigger) throw new ToolParameterError('trigger', '为必填字段，请填写触发类型和条件')
    if (name === 'subscription') {
      if (!Array.isArray(normalized.scope) || !normalized.scope.length) throw new ToolParameterError('scope', '应至少填写一个会话')
      if (trigger.type !== 'keyword') nonempty(trigger.instruction, 'trigger.instruction')
      if (trigger.type === 'reply') nonempty(trigger.mid, 'trigger.mid')
    } else if (trigger.type === 'once') {
      if (typeof trigger.at !== 'number' || !Number.isSafeInteger(trigger.at) || trigger.at <= context.now ||
          !Number.isFinite(new Date(trigger.at).getTime())) {
        throw new ToolParameterError('trigger.at', '应为未来的 Unix 毫秒时间戳', trigger.at)
      }
    } else {
      if (typeof trigger.expression !== 'string' || !parseCron(trigger.expression.trim())) {
        throw new ToolParameterError('trigger.expression', '应为合法的 5 段 cron 表达式，例如 "0 9 * * 1-5"', trigger.expression)
      }
      if (typeof trigger.timezone === 'string' && !isValidTimeZone(trigger.timezone.trim())) {
        throw new ToolParameterError('trigger.timezone', '应为有效的 IANA 时区，例如 "Asia/Shanghai"', trigger.timezone)
      }
    }
  }
  if (name === 'dshSession') {
    const { action, sourceFile, sourceImage } = normalized
    const submits = action === 'start' || action === 'continue'
    if (submits && !context.legacyWorkspaceJob) nonempty(normalized.task, 'task')
    if (action === 'bindCurrentFile' && (typeof normalized.workspaceFile !== 'string' || !validWorkspaceFile(normalized.workspaceFile.trim()))) {
      throw new ToolParameterError('workspaceFile', '应为工作区内的相对文件路径，例如 "作业清单.md"')
    }
    if (action !== 'bindCurrentFile' && normalized.workspaceFile !== undefined) {
      throw new ToolParameterError('workspaceFile', '仅用于 bindCurrentFile')
    }
    if (action === 'sendCurrentFile' && normalized.file !== undefined) {
      throw new ToolParameterError('file', '发送当前版本时请省略，重发指定归档请改用 sendFile')
    }
    if (sourceImage) nonempty((sourceImage as Fields).mid, 'sourceImage.mid')
    if (sourceFile) {
      if (!submits) throw new ToolParameterError('sourceFile', '仅用于 start 或 continue')
      const { mid, name: filename } = sourceFile as { mid: string; name: string }
      if (!/^-?\d+$/.test(mid) || !Number.isSafeInteger(Number(mid))) {
        throw new ToolParameterError('sourceFile.mid', '应为 queryMessages 返回的数字消息 ID 字符串', mid)
      }
      if (!validInputName(filename)) throw new ToolParameterError('sourceFile.name', '应为完整文件名，例如 "课程报告.docx"')
    }
    if (action === 'answer' && (!Array.isArray(normalized.answers) || !normalized.answers.length)) {
      throw new ToolParameterError('answers', '应至少填写一项包含 id 和 selected 的回答')
    }
  }
  if (name === 'setOfflineRange' && Object.keys(normalized).length !== 1) {
    throw new ToolParameterError('args', '应且仅应填写 lookbackHours、lastWeekday、dayOfMonth、date 或 action 中的一项')
  }
  if (name === 'setOfflineRange' && typeof normalized.date === 'string') {
    const date = new Date(`${normalized.date}T00:00:00Z`)
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== normalized.date) {
      throw new ToolParameterError('date', '应为有效的北京时间日期 YYYY-MM-DD', normalized.date)
    }
  }
  if (name === 'archiveJobs' && Object.keys(normalized).length !== 1) {
    throw new ToolParameterError('args', '应且仅应填写 jobId 或 all: true 中的一项')
  }
  return normalized
}
