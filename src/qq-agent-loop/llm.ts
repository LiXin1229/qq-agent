// Luma · agent-loop 与模型之间的最小契约。
//
// 这里刻意不依赖 dsh 的 llm 包类型：agent-loop 只需要「发一段对话、拿回文字和工具调用」。
//   - 生产：createHostLlm 把宿主 ctx.get('llm').stream 适配成 LlmClient；
//   - 测试：直接给一个脚本化的假 LlmClient，就能回放 S1.md 的全流程。

import type { MessageImage } from './ports.js'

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

/** DSH 附件服务保存后的图片引用。 */
interface ImageAttachment {
  attachmentId: string
  mediaType: MessageImage['mediaType']
  bytes: number
  width: number
  height: number
}

/** 图片只附在实际模型请求上，QQ 待执行队列仍保存文字对话和消息 ID。 */
export type ImageContextBlock = AgentTextBlock | {
  type: 'image'; attachment: ImageAttachment; sourceIndex: number; imageIndex: number
}

/** 同一条 QQ 消息里的图片，按原始段顺序加载。 */
export interface ImageSource {
  label: string
  count: number
  read(limit: number, maxBytes: number): Promise<(MessageImage | null)[]>
}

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
  toolCalls: { id: string; name: string; args: Record<string, unknown>; argsError?: string }[]
}

/** agent-loop 依赖的模型客户端。 */
export interface LlmClient {
  /**
   * 跑一次模型请求。
   * @param input system / 对话历史 / 工具声明 / 中止信号。
   * @returns 文字 + 工具调用。
   */
  chat(input: {
    system: string; messages: AgentMessage[]; tools: ToolSchema[]; signal?: AbortSignal;
    imageContext?: ImageContextBlock[]
  }): Promise<LlmReply>
  /** 只在宿主可以识图时取图并登记附件。 */
  prepareImages?(sources: ImageSource[], alive: () => boolean): Promise<ImageContextBlock[]>
}

/** 宿主 llm 服务的最小形态（只声明用到的 stream）。 */
export interface HostLlmService {
  stream(options: Record<string, unknown>): AsyncIterable<HostLlmChunk>
  resolveModelInfo?(provider: string, model: string): Promise<{ inputModalities?: readonly string[] } | undefined>
}

/** DSH 图片附件服务的最小接口。 */
export interface HostAttachments {
  imageLimits: { maxImageBytes: number; maxImagesPerMessage: number; maxMessageImageBytes: number }
  saveImage(input: MessageImage): Promise<ImageAttachment>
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
  getAttachments?: () => HostAttachments | undefined
  /** 单次回复的输出上限，默认 2048。 */
  maxTokens?: number
}

export const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** 生成图片状态说明，让模型能区分附件、缺失图片与超出上限的图片。 */
function imageNote(text: string): AgentTextBlock {
  return { type: 'text', text }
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
    async prepareImages(sources, alive) {
      const selection = options.getModel()?.currentSelection()
      const service = options.getLlm()
      const model = selection && await service?.resolveModelInfo?.(selection.provider, selection.model).catch(() => undefined)
      if (!model?.inputModalities?.includes('image')) {
        return [imageNote('当前 DSH 默认模型未启用图片输入，本轮未读取 QQ 图片。')]
      }
      const attachments = options.getAttachments?.()
      if (!attachments?.imageLimits || !attachments.saveImage) {
        return [imageNote('当前 DSH 没有可用的图片附件服务，本轮未读取 QQ 图片。')]
      }
      let remaining = Math.min(MAX_IMAGES, attachments.imageLimits.maxImagesPerMessage)
      let remainingBytes = attachments.imageLimits.maxMessageImageBytes
      const maxBytes = Math.min(MAX_IMAGE_BYTES, attachments.imageLimits.maxImageBytes, remainingBytes)
      const requests = sources.map((source, sourceIndex) => {
        const limit = Math.min(remaining, source.count)
        remaining -= limit
        return { source, sourceIndex, limit, images: limit && alive() ? source.read(limit, maxBytes).catch(() => []) : [] }
      })
      const context: ImageContextBlock[] = []
      for (const { source, sourceIndex, limit, images } of requests) {
        const loaded = await images
        for (let index = 0; index < limit; index += 1) {
          if (!alive()) return []
          const label = `${source.label}的第 ${index + 1} 张图片`
          const image = loaded[index]
          if (image && image.data.byteLength <= remainingBytes) {
            const attachment = await attachments.saveImage(image).catch(() => null)
            if (attachment) {
              remainingBytes -= image.data.byteLength
              context.push(imageNote(`${label}如下。`), { type: 'image', attachment, sourceIndex, imageIndex: index + 1 })
              continue
            }
          }
          context.push(imageNote(`${label}未能读取。`))
        }
        if (limit < source.count) context.push(imageNote(`${source.label}另有 ${source.count - limit} 张图片超出本轮上限。`))
      }
      return context
    },
    async chat({ system, messages, tools, signal, imageContext }) {
      const service = options.getLlm()
      if (!service) throw new Error('宿主没有 llm 服务，无法唤醒 agent')
      const selection = options.getModel()?.currentSelection()
      if (!selection) throw new Error('宿主没有默认模型，无法唤醒 agent')
      /** 本轮的固定路由（闭包内使用，避免二次收窄）。 */
      const route = { provider: selection.provider, model: selection.model }
      const limits = imageContext?.some(block => block.type === 'image') ? options.getAttachments?.()?.imageLimits : undefined
      let remainingImages = Math.min(MAX_IMAGES, limits?.maxImagesPerMessage ?? MAX_IMAGES)
      let remainingBytes = limits?.maxMessageImageBytes ?? MAX_IMAGES * MAX_IMAGE_BYTES
      const attached = imageContext?.map(block => {
        if (block.type === 'text') return block
        if (remainingImages <= 0 || block.attachment.bytes > remainingBytes ||
            block.attachment.bytes > (limits?.maxImageBytes ?? MAX_IMAGE_BYTES)) {
          return imageNote('该图片超出当前请求的附件上限。')
        }
        remainingImages -= 1
        remainingBytes -= block.attachment.bytes
        return { type: 'image', attachment: block.attachment }
      })

      /**
       * 给消息补上宿主要求的 id 与 source。
       * LlmRuntime 会读 assistant 消息的 source.replayState，缺 source 会直接抛错。
       * @param message agent 侧的精简消息。
       * @returns 宿主可接受的完整消息。
       */
      function stamp(message: AgentMessage, index: number): Record<string, unknown> {
        messageSeq += 1
        const base = { ...message, id: `agent-msg-${messageSeq}` }
        if (message.role === 'assistant') {
          return { ...base, source: { kind: 'model', provider: route.provider, model: route.model } }
        }
        if (message.role === 'tool') {
          return { ...base, source: { kind: 'tool', callId: message.toolCallId } }
        }
        const content = index === 0 && attached
          ? [...message.content, ...attached]
          : message.content
        return { ...base, content, source: { kind: 'user' } }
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
            const failure = typeof chunk.reason === 'object' ? chunk.reason.failure : undefined
            throw Object.assign(new Error(failure?.message || chunk.message || `模型请求未完成（${kind}）`), {
              code: failure?.code,
            })
          }
        }
      }

      const toolCalls = [...calls.values()]
        .filter((call) => call.name)
        .map((call) => ({
          id: call.id || `call-${++fallbackCallSeq}`,
          name: call.name,
          ...parseArgs(call.args),
        }))
      return { text, toolCalls }
    },
  }
}

/**
 * 保留解析错误，避免无效参数被当作合法的空对象执行。
 * @param raw 原始 JSON 字符串。
 * @returns 参数对象。
 */
function parseArgs(raw: string): Pick<LlmReply['toolCalls'][number], 'args' | 'argsError'> {
  if (!raw.trim()) return { args: {} }
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' && !Array.isArray(value)
      ? { args: value as Record<string, unknown> } : { args: {}, argsError: '应为 JSON 对象，例如 {}' }
  } catch {
    return { args: {}, argsError: '不是有效的 JSON，请重新填写完整的 JSON 对象' }
  }
}
