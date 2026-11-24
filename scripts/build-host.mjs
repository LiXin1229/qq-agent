// 宿主打包脚本：把 src/host.ts 及其引用的模块打成 DSH 能直接加载的单个 ESM 文件。
//
// 和网页半边的区别：
//   - 宿主跑在 DSH 的 Node 进程里，入口由 package.json 的 main 指向，必须是 JS；
//   - 打成单文件 ESM 后，DSH 不用关心 src/ 的目录结构；
//   - node_modules（含 @deepseek-ai/*）保持 external，避免把 DSH 自己的包重复打进来。
//
// 用法：
//   node scripts/build-host.mjs                 构建一次（生产模式）
//   node scripts/build-host.mjs --watch        监听源码，改一次重打一次（仍需重启 DSH 才生效）

import { build, context } from 'esbuild'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = join(ROOT, 'src/host.ts')
const OUT = join(ROOT, 'dist/host.js')
const WATCH = process.argv.includes('--watch')

/** 产物顶部的一行提示：防止有人直接改 dist/host.js。 */
const BANNER = '// 生成文件，不要手改。源码在 src/host.ts，改完运行 npm run build:host。\n'

/**
 * 把 esbuild 的输出写到 dist/host.js，并打印产物体积。
 * 用 write:false + 手写文件，才能既加 banner 又拿到最终体积。
 */
const writeBundle = {
  name: 'luma-write-host',
  setup(builder) {
    builder.onEnd((result) => {
      if (result.errors.length > 0 || result.outputFiles === undefined) return
      const output = BANNER + result.outputFiles[0].text
      mkdirSync(dirname(OUT), { recursive: true })
      writeFileSync(OUT, output)
      console.log(`host bundle -> ${OUT} (${(Buffer.byteLength(output) / 1024).toFixed(1)} KiB)`)
    })
  },
}

const options = {
  entryPoints: [ENTRY],
  bundle: true,
  // 宿主是 Node ESM（package.json 里 type: module），产物直接用 import/export。
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  // 第三方包一律 external：运行时由 DSH 的 node_modules 提供。
  packages: 'external',
  define: { 'process.env.LUMA_DEV_MODE': JSON.stringify(WATCH ? '1' : '0') },
  write: false,
  sourcemap: 'inline',
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [writeBundle],
}

if (WATCH) {
  const ctx = await context(options)
  await ctx.watch()
  console.log('watching src/ (host) ... 改完保存会重打 dist/host.js，但必须重启 DSH 才生效')
} else {
  await build(options)
}
