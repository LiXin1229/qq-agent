// 假 OneBot WS 网关：用 node:http 手写最小握手与文本帧（服务端→客户端单向推送）。
//
// 用途：给 test/qq-agent-onboarding/live.test.mjs 提供一个「真的能连」的本地 WS 服务——
// 客户端是 Node 自带的真 WebSocket，握手 / 关闭 / 断线都走真实协议栈，不需要 ws 依赖。
// 客户端发来的帧（ping / close）一律不回，断线模拟直接 destroy socket。

import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

/** WS 握手的固定魔法串。 */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/**
 * 按协议把一段文本编码成一个未分片的文本帧（服务端不掩码）。
 * @param {string} text 原文。
 * @returns {Buffer} 帧。
 */
function textFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const len = payload.length
  let header
  if (len < 126) {
    header = Buffer.from([0x81, len])
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

/**
 * 起一个假 WS 网关（监听 127.0.0.1 随机端口）。
 * @param {object} [options] 选项。
 * @param {string} [options.token] 要求的 access_token；query 里不匹配就拒绝握手。
 * @returns {Promise<object>} 网关句柄：url / push / dropAll / whenConnected / close。
 */
export function startFakeOneBotWs(options = {}) {
  const token = options.token ?? ''
  const server = createServer()
  /** 已完成握手的连接。 */
  const sockets = new Set()
  /** 每次 upgrade 的完整 url（断言 token 用）。 */
  const upgrades = []
  /** whenConnected 的等待者。 */
  const waiters = new Set()

  server.on('upgrade', (req, socket) => {
    upgrades.push(req.url ?? '')
    if (token !== '') {
      const match = /[?&]access_token=([^&]*)/.exec(req.url ?? '')
      if (!match || decodeURIComponent(match[1]) !== token) {
        // end（先刷出响应再关）而不是 write+destroy：destroy 可能把 403 丢掉，客户端只会看到重置
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
    }
    const key = req.headers['sec-websocket-key'] ?? ''
    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    socket.setNoDelay(true)
    sockets.add(socket)
    for (const waiter of waiters) waiter()
    waiters.clear()
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => sockets.delete(socket))
    // 客户端发来的帧：只回 close（完成关闭握手，客户端 stop 才收得到 close 事件），其余忽略
    socket.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      let offset = 0
      while (offset + 2 <= buf.length) {
        const opcode = buf[offset] & 0x0f
        let len = buf[offset + 1] & 0x7f
        const masked = (buf[offset + 1] & 0x80) !== 0
        offset += 2
        if (len === 126) {
          len = buf.readUInt16BE(offset)
          offset += 2
        } else if (len === 127) {
          len = Number(buf.readBigUInt64BE(offset))
          offset += 8
        }
        if (masked) offset += 4
        offset += len
        if (opcode === 0x08) {
          socket.write(Buffer.from([0x88, 0x00]))
          socket.end()
          sockets.delete(socket)
          return
        }
      }
    })
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        /** 客户端要连的地址。 */
        url: `ws://127.0.0.1:${port}`,
        /** 每次 upgrade 收到的 url（含查询参数）。 */
        upgrades,
        /** 当前握手完成的连接数。 */
        connections: () => sockets.size,
        /**
         * 推一个事件对象给所有在线连接。
         * @param {object} obj 会被 JSON.stringify 的对象。
         * @returns 无。
         */
        push(obj) {
          const frame = textFrame(JSON.stringify(obj))
          for (const socket of sockets) socket.write(frame)
        },
        /** 模拟网关断线：直接掐掉所有连接。 */
        dropAll() {
          for (const socket of sockets) socket.destroy()
        },
        /** 等至少一条连接握手完成（断开前的轮询等待也一并解决）。 */
        whenConnected: () =>
          new Promise((done) => {
            if (sockets.size > 0) {
              done()
              return
            }
            waiters.add(done)
          }),
        /** 关掉整个假网关。 */
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy()
            server.close(() => done())
          }),
      })
    })
  })
}
