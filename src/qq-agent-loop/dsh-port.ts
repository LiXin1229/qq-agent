import type { CurrentDshFile, WordDelivery } from './types.js'

/** DSH 工作区的稳定标识和显示信息。 */
export interface DshWorkspace {
  id: string
  title: string
  path: string
}

/** 创建会话时明确选定的工作目录。 */
export interface DshLocation {
  cwd: string
  workspaceId?: string
}

/** DSH 一组普通追问的内容。 */
export interface DshQuestion {
  id: string
  question: string
  multiSelect?: boolean
  options?: { label: string; description?: string }[]
  intent?: unknown
}

export interface DshAnswer {
  id: string
  selected: string[]
  custom?: string
}

export interface DshQuestionRequest {
  sessionId: string
  questions: DshQuestion[]
  callId?: string
  signal?: AbortSignal
}

export type DshApprovalDecision = 'once' | 'reject' | 'desktop'

export interface DshApprovalRequest {
  sessionId: string
  toolName: string
  grantFull?: () => boolean
  signal?: AbortSignal
}

/** 用提交请求或者原生追问 ID 关联 DSH 的本轮结果。 */
export type DshTurn = { requestId: string } | { callId: string }

export type DshResult = {
  state: 'done' | 'failed' | 'stopped' | 'interrupted'
  text: string
  /** 本轮通过 DSH present 明确交付的文件。 */
  presentedFiles?: string[]
  archived?: string[]
  skippedArtifacts?: string[]
  currentFile?: CurrentDshFile
  wordDelivery?: WordDelivery
}

/** QQ Agent 使用的宿主会话接口。 */
export interface DshSessionPort {
  available(): boolean
  workspaces(): DshWorkspace[]
  create(location: DshLocation): Promise<string>
  submit(sessionId: string, requestId: string, text: string, signal: AbortSignal): Promise<void>
  result(sessionId: string, turn: DshTurn): Promise<DshResult>
  stop(sessionId: string, turn: DshTurn): boolean
  answer(sessionId: string, callId: string, answers: DshAnswer[]): Promise<boolean>
  onQuestion(handler: (request: DshQuestionRequest) => Promise<DshAnswer[]> | undefined): () => void
  onApproval(handler: (sessionId: string, waiting: boolean) => void): () => void
  onApprovalRequest?(handler: (request: DshApprovalRequest) => Promise<DshApprovalDecision> | undefined): () => void
}
