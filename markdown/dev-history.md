# Luma · 开发历史

> 记录「已经做了什么、为什么这么做、验证到什么程度」。
> 目标与分层见 [design.md](./design.md)，日常开发流程见 [dev-guide.md](./dev-guide.md)。

当前版本：`snowluma-qq-agent@0.1.0`（骨架阶段 + 构建管线）
最后更新：2026-11-04

---

## 1. 总体进度

| 阶段（对应 design.md 第 10 节） | 状态 | 说明 |
|---|---|---|
| 0. 构建管线：全 TS 源码 + 脚本打包 | ✅ 完成 | `src/host.ts` → `dist/host.js`；`src/client/index.tsx` → `client/client.js`；三份 tsconfig、`npm run dev` 双 watch |
| 1. 骨架：package.json + cordis.patch.yml + 三层目录 + host 最小 apply | ✅ 完成 | 侧栏入口 + 占位面板已验证；三层业务目录（`onebot/`、`chat/`、`core/`）尚未建 |
| 2. OneBot 服务层：client + SnowLuma 检测 / 连接 | ⬜ 未开始 | `onebot/client.ts` 还只是设计文档里的一行 |
| 3. 聊天中枢：inbound → access → hub | ⬜ 未开始 | |
| 4. 面板：状态页 → 连接向导 → 设置 | ⬜ 未开始 | 只有占位页，未接任何接口 |
| 5. 命令、图片、语音转文字等增强 | ⬜ 未开始 | |
| 6. 测试：假 DSH 宿主 + 模拟 OneBot | ⬜ 未开始 | 只有一次性冒烟脚本，未入库 |

一句话：**插件已经能被 DSH 装上、侧栏出现入口、点开是 Luma 面板（占位）；源码已全部转为 TypeScript 并走「先构建产物、再交给 DSH」的流程；聊天相关功能都还没写**。

---

## 2. 时间线

### ① 事实核对（动工前）

先确认「插件到底由什么构成」，避免照抄参考项目的表面结构：

- 参考项目 `dsh-aurabot-qq`：`package.json` 的 `dsh.bundle.patch` / `dsh.client`、`cordis.patch.yml` 的 `insert` 行、`client/client.js` 用 `window.__ModuleLoader__.load({ id, factory })` 注册，`apply` 里 `slots.inject('main')` + `slots.inject('sidebar.panellist')`。
- harness 文档：
  - `docs/subsystems/slots.zh.md`：slot 的 cardinality / scope，`ctx.slots.inject()` 等声明 + `ctx.slots.register()` 贡献。
  - `packages/preset/agent-preset/skills/cordis-plugin-development/references/ui-plugin.md`：浏览器产物的形态与纪律（无副作用 factory、`ctx.effect` 管生命周期、不替换 root）。
  - `.agents/notes/implemented/architecture/2026-07-23-client-plugin-loading-model.zh.md`：网页插件是「一个 host graph row + 一份自注册 classic script」，HMR 的 rev 取 bundle 的 mtime / ctime / 大小。
- 结论：
  - 侧栏入口 = `sidebar.panellist`（list，需要 `id` + 可选 `order` + `label`）
  - 面板 = `main`（keyed，`key` 必须等于入口的 `id`）
  - 网页半边必须有对应的 host row 才可能被装载 —— 官方纯 UI 包也写着 `export function apply(): void {}`

### ② 骨架落地（第一版）

新增文件与职责：

| 文件 | 职责 |
|---|---|
| `package.json` | 插件清单：`main`（宿主半边）、`exports["./client"]`（网页半边）、`dsh.bundle.patch`、`dsh.client`、`build` / `dev` / `typecheck` 脚本 |
| `cordis.patch.yml` | 挂载声明，只 insert 插件本体（persona preset 留到后续） |
| `src/host.js` | 宿主半边最小骨架：`export const name` + 空 `apply()` |
| `src/client/index.tsx` | 网页半边源码：注册侧栏入口 + 占位面板 |
| `scripts/build-client.mjs` | esbuild 打包：CJS 产物包进 `__ModuleLoader__.load` 的 factory |
| `client/client.js` | 构建产物（提交进仓库，DSH 直接读它） |
| `tsconfig.json` / `.gitignore` | 类型检查配置；忽略 `node_modules` |

关键决策：

1. **客户端用 TSX，但要自己打包**。DSH 不认 ESM 入口，只认 classic script 自注册。做法：esbuild 打 `format: 'cjs'`（`react` external → 产出 `require("react")`），再把整段代码塞进 `factory: (require) => { var module = { exports: {} } ... return module.exports }`，局部变量正好对上 CJS 语义。
2. **宿主半边保持纯 JS**。design.md 写的就是 `src/host.js`，Node 端不打包，改完重启生效。（→ 后于第 ⑦⑧ 条推翻）
3. **命名**：插件 id 与包名一致；面板 id（`PANEL_ID`）独立于包名。

验证：`npm run build` 产出 16.7 KiB；`npm run typecheck` 通过；用假模块加载器 + 假 slots 冒烟，确认 factory id、`inject: ['slots']`、`main[key=luma]` 与 `sidebar.panellist[id=luma]` 均注册成功。

### ③ 环境排查（要把插件装进 Desktop）

- `dsh` 不在 PATH，npm 全局也没有 → 确认实际用的是 **DSH Desktop 0.2.1-rc.3**，装在 `D:\software\dsh`，自带 CLI 在 `resources\runtime\cli\bin\dsh.cmd`。
- `~/.dsh/profiles` 下只有 `desktop`，其中已用 `link:` 装过 `dsh-aurabot-qq`。
- 结论：本地开发一律用 `link:` 安装（读原目录，改源码不用重装），管理插件前必须完全退出 Desktop。

### ④ 开发回路

- 新增 `npm run dev`（esbuild `context().watch()`），保存即重打 `client/client.js`。
- 机制：DSH 的 `client-hmr` 轮询每个插件 bundle 的文件元数据（约 0.5s），变化即整段替换该插件的浏览器模块 → 面板自动重挂，不用重启 Desktop。
- 宿主侧无代码热替换：改 `src/host.js` 必须重启；密集开发时可另起 `--profile web` 前台跑。
- 以上整理成 `markdown/dev-guide.md`。

### ⑤ 从手写类型切到官方 slots 类型

第一版为了零依赖，在 `index.tsx` 里手写了最小 `SlotsAPI` / `LumaClientContext`。这会漏掉编译期检查（slot 名、必填 props、key/id 配对），所以改为官方类型：

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'    // main
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'  // ctx.slots
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'   // sidebar.panellist 的 props
```

- 版本**钉死** `0.2.1-rc.3`（与在跑的 Desktop 完全一致）。用 `^` 会漂到 `0.2.2-alpha.3`，slot props 可能已经变了。
- 类型包只在 `devDependencies`，`import type` 会被完全擦除；已核验产物里不含任何 `deepseek-ai` 字样。
- 类型立刻抓到问题：`sidebar.panellist` 的组件 props 必须同时有 `size` 和 `active`，因此把图标拆成纯展示的 `ChatGlyph` + 槽位组件 `LumaIcon`。

验证：`tsc --noEmit` 通过；产物 16.9 KiB；冒烟脚本（`ctx.slots` 形态）确认注册行为不变。

### ⑥ 改名 `luma-qq-agent` → `snowluma-qq-agent`

改名要同时改三处：`package.json` 的 `name`、`cordis.patch.yml` 的 `insert[].name`，并重跑 `npm run build`（factory id 从包名生成）。侧栏显示名同时改为 `qq-agent`；`PANEL_ID` 仍是 `luma`，与包名无关。

已用 `link:D:/Projects/luma-qq-agent` 装入 `desktop` profile，并出现在其 `dsh.profile.bundles` 中。

### ⑦ 设计文档改为「全 TS 源码 + 脚本打包」

起因：宿主半边一直是 `.js`，而客户端是 `.tsx`，两套写法不一致；同时宿主侧以后会拆成十几个模块，裸 JS + 手写 JSDoc 顶不住跨层类型约束。

改动（只动文档，不碰代码）：

- `design.md` 新增第 4 节「语言与构建」，写明：DSH 只认 JS 入口，源码可以且应当是 TS，产物必须预构建，**不引入 tsx / ts-node 之类运行时转译**。
- 双产物对照表：宿主 `esbuild → ESM 单文件 → dist/host.js`；网页 `esbuild → CJS + __ModuleLoader__ 包装 → client/client.js`。
- `package.json` 目标形态：`main` / `exports["."]` 指向 `./dist/host.js`，`files` 换成 `dist`，scripts 拆 `build:host` / `build:client`。
- 拆分三份 tsconfig，并新增 `src/types/host-context.ts` 作为 DSH 宿主服务的最小类型声明（不钉死 DSH 版本）。
- 第 3 节分层约束加两条：类型跟着层走；跨层只允许 `import type`。
- 第 10 节实施顺序插入「第 0 步：构建管线迁移」，第 12 节给出逐文件迁移清单。

### ⑧ 构建管线落地 + 迁移清单执行

按 ⑦ 的清单改代码：

| 文件 | 变化 |
|---|---|
| `src/host.ts` | 由 `src/host.js` 迁移而来，`apply(ctx: HostContext): void`，注释里点明「DSH 加载的是 dist/host.js，改完要 build + 重启」 |
| `src/host.js` | 删除，避免两份入口并存 |
| `src/types/host-context.ts` | 新增：`Disposable` / `RouteKind` / `RouteSpec` / `WebServerService` / `TimerService` / `HostContext`，纯类型 |
| `scripts/build-host.mjs` | 新增：`format:'esm'`、`platform:'node'`、`target:node22`、`packages:'external'`、`sourcemap:'inline'`、`write:false` + 手写文件（为了加 banner 和打印体积）、支持 `--watch` |
| `scripts/dev.mjs` | 新增：并行 spawn 两个 `--watch`，任一退出即整体退出，SIGINT/SIGTERM 统一清理 |
| `tsconfig.json` | 退化为编辑器兜底（`include: ["src"]`，DOM + ES2022） |
| `tsconfig.node.json` | 新增：`NodeNext` + `types: ["node"]` + `verbatimModuleSyntax`，`exclude: ["src/client"]` |
| `tsconfig.client.json` | 新增：DOM + `DOM.Iterable` + `jsx: "react"`，`include: ["src/client"]` |
| `package.json` | `main` / `exports["."]` → `./dist/host.js`；`files` → `dist`；scripts 拆四份；devDeps 加 `@types/node@^22` |
| `cordis.patch.yml` | 只改注释（挂载内容与入口路径无关） |
| `markdown/dev-guide.md` | 生效方式表、构建步骤、排查表（补「改了宿主没反应」）、固定事实、提交前检查全部同步 |

关键决策与踩点：

1. **宿主产物用 `packages: 'external'`**，本地模块内联、`node_modules` 不打包。宿主目前零运行时依赖，以后加依赖也不会把 DSH 自己的包重复打进去。
2. **单文件 ESM**：DSH 只需加载一个文件，`src/` 的目录结构对加载方不可见，以后拆文件不用改 `package.json`。
3. **`sourcemap: 'inline'`**：只产出一个文件，不用往 `files` 里加 `.map`；代价是 2.9 KiB 产物里有大半是 sourcemap。
4. **相对导入写 `.js` 后缀**（`from './types/host-context.js'`）：`moduleResolution: NodeNext` 的要求，esbuild 会正确回落到 `.ts`；写成无后缀在 typecheck 阶段就会报错。
5. **`jsx: "react"` 不能改成 `"react-jsx"`**：客户端产物由 esbuild `jsx: 'transform'` 生成 `React.createElement`，模块表里只有 `react`，没有 `react/jsx-runtime`。
6. **产物继续提交进仓库**（`dist/host.js` 与 `client/client.js`），`.gitignore` 不得忽略 `dist/`；否则 `link:` 安装 + 重启 DSH 时会找不到入口。

---

## 3. 已实现功能（可验证）

| 功能 | 实现位置 | 验证方式 |
|---|---|---|
| 插件可被 DSH 安装挂载 | `package.json`（`main` → `dist/host.js`、`dsh` 字段）、`cordis.patch.yml` | `desktop` profile 的 `package.json` 里有 `snowluma-qq-agent: link:...`，且 `bundles` 含它 |
| 宿主产物构建 | `scripts/build-host.mjs` → `dist/host.js`（2.9 KiB） | `npm run build:host`；`node -e "import('./dist/host.js')"` 可加载 |
| 侧栏出现入口 | `src/client/index.tsx` 的 `sidebar.panellist`：`id=luma`、`order=20`、`label=qq-agent` | 冒烟脚本确认注册参数；装好后侧栏「自动化任务」下方出现入口 |
| 点入口跳转新面板 | `main`：`key=luma` 的占位页（标题 + 状态说明） | 同上 |
| 保存即生效的开发回路 | `npm run dev`（`scripts/dev.mjs`）= 两个 esbuild watch | 两个构建脚本各自单跑已验证；`dev.mjs` 仅做了语法检查，常驻行为未实测 |
| 类型安全（双半边） | `tsconfig.node.json` / `tsconfig.client.json` | `npm run typecheck` 无输出 |
| 构建产物体积 | `dist/host.js` + `client/client.js` | 2.9 KiB / 16.9 KiB（均含内联 sourcemap） |

宿主半边目前**不做任何事**：不连 OneBot、不建会话、不注册接口、不注册工具。

---

## 4. 未实现 / 已知偏差

| 项 | 说明 |
|---|---|
| `src/onebot/`、`src/chat/`、`src/core/` | design.md 的分层目录还没建（骨架阶段刻意只放最小文件）；`src/types/` 已先落地 |
| `/luma/api/*` | 面板目前不读任何后端接口；`HostContext` 里的 `webServer` 只是类型声明，未 inject |
| `src/host.ts` 的 `inject` | 没有声明依赖服务（空 apply 用不到），`webServer` / `timer` 等留到 OneBot 阶段再加 |
| 人格 / preset | `cordis.patch.yml` 只挂本体，未挂 `@deepseek-ai/agent-preset`，未注册 `luma_persona` 变量 |
| 数据目录 | 尚未使用 `%USERPROFILE%\.dsh\plugins-data\luma\` |
| 文案本地化 | 面板文案硬编码中文，未走 Client locale 服务（官方要求，发市场前需补） |
| 测试 | 没有 `test/` 目录；冒烟脚本是一次性的临时脚本，未入库 |
| `README.md` | design.md 的目录里有，尚未写 |
| `@types/node` 版本 | 装的是 `^22`，与 `engines.node >= 22.12` 对齐；升 Node 时要一起升 |

---

## 5. 验证记录

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 两份配置均通过，无诊断 |
| `npm run build` | `host bundle -> dist/host.js (2.9 KiB)`；`client bundle -> client/client.js (16.9 KiB)` |
| `node -e "import('./dist/host.js')"` | `name = luma`、`apply` 为 function，用一个假 ctx 调 `apply` 不报错 |
| 产物纯净度 | `dist/host.js` / `client/client.js` 均无 `deepseek-ai` 字样（类型导入已擦除） |
| `node --check scripts/*.mjs` | `build-host.mjs`、`dev.mjs` 语法通过 |
| 假模块加载器冒烟（客户端） | factory id = `snowluma-qq-agent`；`inject = ['slots']`；注册 `main:luma`、`sidebar.panellist:luma/label=qq-agent` |

未做：在 Desktop 里重启后实测新 `main` 入口（需要完全退出 Desktop，本轮未执行）。

---

## 6. 下一步（按 design.md 第 10 节）

1. `src/core/store.ts`（数据目录 + JSON 读写）、`src/core/config.ts`（默认值：`enabled=false`、`dryRun=true`、OneBot 端点、`masterQQ`）、`src/core/logger.ts`（面板可见的环形日志）。
2. `src/onebot/types.ts`（OneBot v11 事件 / 消息段）、`src/onebot/client.ts`（HTTP `call` + WS 收事件 + 退避重连，照参考项目 200 行版本 TS 化）、`src/onebot/snowluma/detect.ts`（安装检测 + 读端口/token）。
3. `src/host.ts` 真正接线：`inject: ['webServer', 'timer']` → 读配置 → 起客户端 → `/luma/api/status`（state / selfId / 端点脱敏 / 最近日志）→ `ctx.effect` 收尾 `stop()`。
4. 面板把占位页换成状态页（状态点、机器人号、最近日志），热替换即可看到。
5. 之后才是 `src/chat/`（`inbound` → `access` → `hub`，私聊先通）与 `test/`（假 DSH 宿主 + 模拟 OneBot）。
6. 顺手补：`README.md`、面板文案走 locale。
