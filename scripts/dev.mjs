// 开发脚本：同时 watch 宿主与网页两份产物。
//
// 生效速度完全不同：
//   - client/client.js 变化 → DSH 的 client-hmr 自动热替换插件，1~2 秒生效；
//   - dist/host.js 变化    → 必须重启 DSH（宿主没有代码热替换）。
//
// 用法：
//   npm run dev  持续构建开发版，提供真实 QQ 网关和 agent 调试页

import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 两个 watch 子进程：任一退出就整体退出，避免静默失效。 */
const children = [
  { label: 'host', script: 'scripts/build-host.mjs' },
  { label: 'client', script: 'scripts/build-client.mjs' },
].map(({ label, script }) => {
  const child = spawn(process.execPath, [join(ROOT, script), '--watch'], {
    cwd: ROOT,
    stdio: 'inherit',
  })
  child.on('exit', (code) => {
    console.log(`[${label}] watch 退出（code ${code ?? 0}）`)
    shutdown(code ?? 0)
  })
  return child
})

/** 依次结束所有子进程再退出，防止留下孤儿进程占着端口或文件。 */
function shutdown(code) {
  for (const child of children) child.kill()
  process.exit(code)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

console.log('watching src/ ... 网页半边保存即生效；宿主半边保存后需重启 DSH')
