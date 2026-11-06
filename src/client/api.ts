// Luma · 面板与宿主接口的传输层：fetch、类型、格式化。
// 不含业务判断：状态语义在 advice.ts，页面状态在 page.tsx。

/** 宿主半边暴露的接口前缀（与 src/host.ts 的 PREFIX 一致）。 */
export const API = '/luma/api'

/** SnowLuma 下载页兜底地址（后端也会给，接口没回来时用它）。 */
export const DOWNLOAD_PAGE = 'https://github.com/SnowLuma/SnowLuma/releases/latest'

/** 一条日志（宿主侧 LogEntry 的子集）。 */
export interface LogEntry {
  t: number
  time: string
  level: string
  area: string
  text: string
}

/** 登录信息：网关实际登录的号。 */
export interface LoginInfo {
  uin: string
  nickname: string
  mismatch: boolean
}

/** /luma/api/status 的响应。 */
export interface StatusPayload {
  ok: boolean
  state: string
  stateDetail: string
  botQQ: string
  login: LoginInfo | null
  problem: string
  endpoint: { httpUrl: string; wsUrl: string; httpTokenSet: boolean; wsTokenSet: boolean; manual: boolean }
  snowluma: { dir: string; installed: boolean; reason: string; version: string; endpointFound: boolean; httpUrl: string; wsUrl: string }
  configFile: string
  downloadPage: string
  logs: LogEntry[]
}

/** 连接配置（面板里可编辑的那几个字段）。 */
export interface ConfigDraft {
  botQQ: string
  snowluma: { dir: string }
  gateway: { httpUrl: string; wsUrl: string; httpTokenSet?: boolean; wsTokenSet?: boolean; httpToken?: string; wsToken?: string }
}

/** 空配置：接口还没回来时先用它占位。 */
export const EMPTY_DRAFT: ConfigDraft = {
  botQQ: '',
  snowluma: { dir: '' },
  gateway: { httpUrl: '', wsUrl: '', httpToken: '', wsToken: '' },
}

/**
 * 调一次宿主接口；网络或 JSON 出错都包成同一形状，面板只判断 ok。
 * @param path 相对 /luma/api 的路径。
 * @param init fetch 参数（method / body 等）。
 * @returns 解析后的响应体。
 */
export async function callApi<T extends { ok?: boolean; message?: string }>(path: string, init?: RequestInit): Promise<T> {
  try {
    const response = await fetch(API + path, {
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      ...init,
    })
    return (await response.json()) as T
  } catch (error) {
    return { ok: false, message: `宿主接口没响应：${(error as Error).message}` } as T
  }
}

/**
 * 把时间戳格式化成 HH:mm（连接时间的展示用）。
 * @param t 毫秒时间戳。
 * @returns 时:分。
 */
export function formatClock(t: number): string {
  const date = new Date(t)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}
