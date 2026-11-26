import type { AgentMessage, LlmReply } from './llm.js'

type ToolCall = Pick<LlmReply['toolCalls'][number], 'name' | 'args'>
type Fields = Record<string, unknown>

/** 对象字段顺序不同也视为同一次查询或操作。 */
function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)))
  })
}

function records(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value]
}

/** 任务账本的新增查询记录本身不构成进展。 */
function jobFacts(value: unknown): unknown[] {
  return records(value).map(item => {
    const { updatedAt, toolExecutionCount, toolExecutionResults, ...facts } = item as Fields
    return facts
  })
}

/** 按实际返回的资料逐条判重，查询过同一条消息换关键词仍只算一次。 */
function evidence({ name, args }: ToolCall, result: Fields): unknown[] {
  if (result.ok !== true) return []
  switch (name) {
    case 'queryMessages':
      return records(result.messages).map(message => [result.chatId, message])
    case 'queryContacts':
      return [...records(result.chats), ...records(result.members).map(member => [result.chatId, member])]
    case 'queryJobs':
      return [...jobFacts(result.jobs ?? result.job), ...records(result.imageSources).map(source => [args.id, source])]
    case 'queryHistory':
      return records(result.records)
    case 'readMessageImages': {
      const source = [result.chatId, result.mid]
      return Number(result.attached ?? 0) > 0 ? [source, [...source, 'original']] :
        Number(result.cached ?? 0) > 0 ? [source] : []
    }
    case 'archiveJobs':
      return Number(result.archivedCount) > 0 ? [args] : []
    case 'subscription':
      return result.subscription ? [result.subscription] : [args]
    case 'scheduler':
      return result.scheduler ? [result.scheduler] : [args]
    case 'dshSession':
      if (args.action === 'list' || args.action === 'status') return jobFacts(result.jobs ?? result.job)
      if (args.action === 'files') return records(result.files).map(file => [result.jobId, file])
      return [args, ...records(result.text).map(text => [result.jobId, result.state, text])]
    default:
      // 已确认成功的操作按语义参数去重，忽略每次生成的新消息 ID 等回执字段。
      return [args]
  }
}

/** 从本次唤醒的工具结果计算进展，DSH 挂起再恢复时沿用同一份预算。 */
export function createRoundProgress(history: readonly AgentMessage[]) {
  const seen = new Set<string>()
  let progressed = false
  let rounds = 0
  let stalledRounds = 0

  function record(call: ToolCall, result: Fields): void {
    for (const item of evidence(call, result)) {
      const key = fingerprint([call.name, item])
      if (seen.has(key)) continue
      seen.add(key)
      progressed = true
    }
  }

  function finishRound(): void {
    rounds += 1
    stalledRounds = progressed ? 0 : stalledRounds + 1
    progressed = false
  }

  const calls = new Map<string, ToolCall>()
  for (const message of history) {
    if (message.role === 'assistant') {
      if (calls.size) finishRound()
      calls.clear()
      for (const block of message.content) {
        if (block.type === 'tool-call') calls.set(block.id, { name: block.name, args: JSON.parse(block.arguments) as Fields })
      }
    } else if (message.role === 'tool') {
      const call = calls.get(message.toolCallId)
      const block = message.content[0]
      if (call && block?.type === 'text') record(call, JSON.parse(block.text) as Fields)
    }
  }
  if (calls.size) finishRound()

  return { record, finishRound, get rounds() { return rounds }, get stalledRounds() { return stalledRounds } }
}
