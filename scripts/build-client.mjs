// 客户端打包脚本：把 src/client/index.tsx 打成 DSH 能直接跑的 classic script。
//
// DSH 的网页插件不认 ESM 入口，只认一种产物：
//   window.__ModuleLoader__.load({ id: 包名, factory: (require) => exports })
// 其中 require 由模块表提供（react 等 external 依赖从它拿），factory 在首次 require 时才物化。
// 所以这里先用 esbuild 打成 CJS（react 保持 external，产出 require("react")），
// 再把整段 CJS 代码塞进 factory 函数体里：局部 module / exports / require 正好对上。
//
// 用法：
//   node scripts/build-client.mjs                 构建一次（生产模式）
//   node scripts/build-client.mjs --watch        监听源码，改一次重打一次（开发时用这个）

import { build, context } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = join(ROOT, 'src/client/index.tsx')
const OUT = join(ROOT, 'client/client.js')
const WATCH = process.argv.includes('--watch')

/** 读插件清单：包名就是模块 id，必须和 factory 注册的 id 一致。 */
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

/**
 * 把 esbuild 的 CJS 产物包成 DSH 认的自注册脚本。
 * @param code esbuild 打出来的 CJS 代码（里面用 require("react") 取依赖）。
 * @returns 可直接当 classic script 执行的文本。
 */
function wrap(code) {
  return `// 生成文件，不要手改。源码在 src/client/index.tsx，改完运行 npm run build。
window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg.name)},
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
${code}
    return module.exports
  },
})
`
}

/** 把构建结果写到 client/client.js，并打印产物大小。 */
const writeBundle = {
  name: 'luma-write-bundle',
  setup(builder) {
    builder.onEnd((result) => {
      if (result.errors.length > 0 || result.outputFiles === undefined) return
      const output = wrap(result.outputFiles[0].text)
      mkdirSync(dirname(OUT), { recursive: true })
      writeFileSync(OUT, output)
      console.log(`client bundle -> ${OUT} (${(Buffer.byteLength(output) / 1024).toFixed(1)} KiB)`)
    })
  },
}

const options = {
  entryPoints: [ENTRY],
  bundle: true,
  // CJS：产物里用 require("react") 取依赖，正好由 factory 的 require 参数提供。
  format: 'cjs',
  platform: 'browser',
  target: ['chrome110'],
  // classic 转换：产出 React.createElement，不引入 react/jsx-runtime（模块表里只有 react）。
  jsx: 'transform',
  // CSS 当文本导入：样式集中在 src/client/styles.css，由页面注入 <style>，
  // 这样 DSH 仍然只加载 client.js 一个文件，不额外产出 .css。
  // 图片打成 data URI，同样内联进 client.js，避免插件再带额外静态资源。
  loader: { '.css': 'text', '.png': 'dataurl' },
  // react 和 DSH 的共享 UI 基元都由宿主的模块表提供，不能打进插件包里：
  // 打进包会复制一份实例，且 CSS Modules 会被 text loader 变成字符串而失效。
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
  define: {
    'process.env.LUMA_DEV_MODE': JSON.stringify(WATCH ? '1' : '0'),
    // 版本号在构建时从 package.json 注入，源码里不写死。
    'process.env.LUMA_VERSION': JSON.stringify(pkg.version),
  },
  write: false,
  sourcemap: 'inline',
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [writeBundle],
}

if (WATCH) {
  const ctx = await context(options)
  await ctx.watch()
  console.log('watching src/client/ ... 改完保存即可，DSH 会热替换插件（不用重启）')
} else {
  await build(options)
}
