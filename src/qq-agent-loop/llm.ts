// Luma · agent-loop 与模型之间的最小契约。
//
// 这里刻意不依赖 dsh 的 llm 包类型：agent-loop 只需要「发一段对话、拿回文字和工具调用」。
//   - 生产：createHostLlm 把宿主 ctx.get('llm').stream 适配成 LlmClient；
//   - 测试：直接给一个脚本化的假 LlmClient，就能回放 S1.md 的全流程。

/** 一段文字块。 */
export interface AgentTextBlock {
  type: 'text'
  text: string
}

/** 一段工具调用块（assistant 消息里原样回传，arguments 是 JSON 字符串）。 */
export interface AgentToolCallBlock {
  type: 'tool-call'
  id: string
  name: string
  arguments: string
}

/** 消息里可能出现的块。 */
export type AgentContentBlock = AgentTextBlock | AgentToolCallBlock

/** 发给模型的一条消息（只用到 role / content / toolCallId）。 */
export type AgentMessage =
  | { role: 'user'; content: AgentContentBlock[] }
  | { role: 'assistant'; content: AgentContentBlock[] }
  | { role: 'tool'; toolCallId: string; content: AgentContentBlock[] }

/** 给模型看的工具声明（JSON Schema）。 */
export interface ToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** 模型一次回复解析后的结果。 */
export interface LlmReply {
  /** 文字部分（没有就为空串）。 */
  text: string
  /** 工具调用（没有就为空数组）。 */
  toolCalls: { id: string; name: string; args: Record<string, unknown> }[]
}

/** agent-loop 依赖的模型客户端。 */
export interface LlmClient {
  /**
   * 跑一次模型请求。
   * @param input system / 对话历史 / 工具声明 / 中止信号。
   * @returns 文字 + 工具调用。
   */
  chat(input: { system: string; messages: AgentMessage[]; tools: ToolSchema[]; signal?: AbortSignal }): Promise<LlmReply>
}

/** 宿主 llm 服务的最小形态（只声明用到的 stream）。 */
export interface HostLlmService {
  stream(options: Record<string, unknown>): AsyncIterable<HostLlmChunk>
}

/** 宿主 stream 吐出的 chunk（字段与我们用到的部分一致）。 */
export interface HostLlmChunk {
  type: string
  index?: number
  text?: string
  id?: string
  name?: string
  argumentsDelta?: string
  /** finish 原因：宿主给的是 { kind, failure } 对象。 */
  reason?: string | { kind?: string; failure?: { code?: string; message?: string } }
  /** finish 的补充说明（部分适配器放在这里）。 */
  message?: string
}

/** 宿主「默认模型」服务的最小形态。 */
export interface HostDefaultModel {
  currentSelection(): { provider: string; model: string; reasoningEffort?: string }
}

/** 生产环境的 LlmClient 配置。 */
export interface HostLlmOptions {
  /** 取 llm 服务；插件启动时可能还没注册，所以每次调用再取。 */
  getLlm: () => HostLlmService | undefined
  /** 取默认模型选择（provider / model / reasoningEffort）。 */
  getModel: () => HostDefaultModel | undefined
  /** 单次回复的输出上限，默认 2048。 */
  maxTokens?: number
}

/**
 * 把宿主的 llm.stream 适配成 LlmClient。
 * @param options 见 HostLlmOptions。
 * @returns 可直接交给 agent-loop 的客户端。
 */
export function createHostLlm(options: HostLlmOptions): LlmClient {
  /** 没有 id 的工具调用补一个稳定唯一 id，避免多轮之间撞车。 */
  let fallbackCallSeq = 0
  /** 消息 id 序号：宿主会把消息当持久实体看待，id / source 必须齐全。 */
  let messageSeq = 0

  return {
    async chat({ system, messages, tools, signal }) {
      const service = options.getLlm()
      if (!service) throw new Error('宿主没有 llm 服务，无法唤醒 agent')
      const selection = options.getModel()?.currentSelection()
      if (!selection) throw new Error('宿主没有默认模型，无法唤醒 agent')
      /** 本轮的固定路由（闭包内使用，避免二次收窄）。 */
      const route = { provider: selection.provider, model: selection.model }

      /**
       * 给消息补上宿主要求的 id 与 source。
       * LlmRuntime 会读 assistant 消息的 source.replayState，缺 source 会直接抛错。
       * @param message agent 侧的精简消息。
       * @returns 宿主可接受的完整消息。
       */
      function stamp(message: AgentMessage): Record<string, unknown> {
        messageSeq += 1
        const base = { ...message, id: `agent-msg-${messageSeq}` }
        if (message.role === 'assistant') {
          return { ...base, source: { kind: 'model', provider: route.provider, model: route.model } }
        }
        if (message.role === 'tool') {
          return { ...base, source: { kind: 'tool', callId: message.toolCallId } }
        }
        return { ...base, source: { kind: 'user' } }
      }

      let text = ''
      /** 按 index 聚合流式工具调用。 */
      const calls = new Map<number, { id: string; name: string; args: string }>()
      const chunks = service.stream({
        provider: route.provider,
        model: route.model,
        reasoningEffort: selection.reasoningEffort,
        system,
        messages: messages.map(stamp),
        tools,
        maxTokens: options.maxTokens ?? 2048,
        signal,
      })
      for await (const chunk of chunks) {
        if (chunk.type === 'text-delta') {
          text += chunk.text ?? ''
        } else if (chunk.type === 'tool-call-delta') {
          const index = chunk.index ?? 0
          const entry = calls.get(index) ?? { id: '', name: '', args: '' }
          if (chunk.id) entry.id = chunk.id
          if (chunk.name) entry.name = chunk.name
          if (chunk.argumentsDelta) entry.args += chunk.argumentsDelta
          calls.set(index, entry)
        } else if (chunk.type === 'finish') {
          const kind = typeof chunk.reason === 'string' ? chunk.reason : chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') {
            const failure = typeof chunk.reason === 'object' ? chunk.reason?.failure?.message : undefined
            throw new Error(failure || chunk.message || `模型请求未完成（${kind}）`)
          }
        }
      }

      const toolCalls = [...calls.values()]
        .filter((call) => call.name)
        .map((call) => ({
          id: call.id || `call-${++fallbackCallSeq}`,
          name: call.name,
          args: parseArgs(call.args),
        }))
      return { text, toolCalls }
    },
  }
}

/**
 * 把工具参数 JSON 字符串解析成对象；解析失败时返回空对象（由工具自己报参数错）。
 * @param raw 原始 JSON 字符串。
 * @returns 参数对象。
 */
function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
