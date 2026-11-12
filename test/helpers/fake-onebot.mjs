// 假 OneBot HTTP 网关（测试工具）：记录每次动作调用，按 handler 回包。
//
// 用法：
//   const gw = await startFakeOneBot({ handler: (action, body) => ({ status: 'ok', retcode: 0, data: {} }) })
//   gw.state.calls          // 收到过的请求，断言路径 / body / token 用
//   gw.state.offline = true // 模拟网关连不上（直接断连接）
//   gw.close()
//
// handler 返回普通值 → 当成 JSON 回包；返回 { __http: 'raw', status, text } → 原样回指定 HTTP 状态与文本（测非 JSON）。

import http from 'node:http'

/**
 * 启动一个假网关，监听随机端口。
 * @param {object} options 选项。
 * @param {(action: string, body: object) => any} [options.handler] 动作处理函数（可 async）。
 * @param {boolean} [options.offline] 是否一上来就模拟断线。
 * @returns {Promise<{ port: number, state: object, close: () => void }>} 端口、可变状态、关闭函数。
 */
export async function startFakeOneBot(options = {}) {
  const state = {
    /** 收到过的请求：{ path, action, method, headers, body }。 */
    calls: [],
    /** 动作处理函数；测试中途可以换。 */
    handler: options.handler ?? (() => ({ status: 'ok', retcode: 0 })),
    /** true = 收到请求直接断开连接（模拟网关不在）。 */
    offline: options.offline === true,
  }

  const server = http.createServer((req, res) => {
    // 客户端超时中止时会在 res 上抛错误事件，吞掉避免测试进程被带崩
    res.on('error', () => {})
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', async () => {
      let parsed = {}
      try {
        parsed = JSON.parse(body || '{}')
      } catch {
        parsed = {}
      }
      const path = String(req.url || '')
      state.calls.push({
        path,
        action: path.replace(/^\/+/, ''),
        method: req.method,
        headers: { ...req.headers },
        body: parsed,
      })
      if (state.offline) {
        res.destroy()
        return
      }
      let out
      try {
        out = await state.handler(path.replace(/^\/+/, ''), parsed)
      } catch (error) {
        out = { __http: 'raw', status: 500, text: String(error?.message ?? error) }
      }
      if (out && typeof out === 'object' && out.__http === 'raw') {
        res.statusCode = out.status ?? 200
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.end(String(out.text ?? ''))
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(out === undefined ? {} : out))
    })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    state,
    close: () => {
      server.closeAllConnections?.()
      server.close()
    },
  }
}
