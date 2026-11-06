# snowluma-qq-agent · 设计文档

> DeepSeek Harness（DSH）插件。把一个 AI 助手接进 QQ，先做文字聊天。

## 1. 项目定位

- 形态：DSH 插件，和参考项目 `dsh-aurabot-qq` 一致（`cordis.patch.yml` 挂载 + `package.json` 的 `dsh` 字段）。
- 范围：**只做聊天**。聊天中枢能力对齐 `dsh-aurabot-qq`，但不带语音回复、表情包、记忆、心情、空间、B站、翻唱、生图等独立模块。
- 架构：**严格分层**，这是和参考项目最大的区别。
- 语言：**源码一律 TypeScript**，由脚本预打包成 JS 产物交给 DSH。参考项目是纯 JS 源码直发，我们不走那条路。

## 2. 架构总览

```
┌─ 构建层  scripts/ ────────────────────────────────────────┐
│  build-host.mjs    src/host.ts → dist/host.js (ESM)        │
│  build-client.mjs  src/client/index.tsx → client/client.js │
│  约束：只有产物进 DSH，源码（.ts/.tsx）永远不被 DSH 加载     │
└───────────────────────────────────────────────────────────┘
┌─ OneBot 服务层  src/onebot/ ──────────────────────────────┐
│  client.ts     纯协议：WS 收事件 + HTTP/WS 发接口 + 断线重连 │
│  events.ts     事件 / 消息段解析（纯函数）                  │
│  snowluma/     SnowLuma 检测 / 启停 / 注入 / 协议同意       │
│  对外：{ call, start, stop, restart, state }              │
│  约束：不 import 任何 DSH 代码、不 import 聊天代码           │
└──────────────────────────┬───────────────────────────────┘
                           │ onebot.call(...) / onEvent(...)
┌──────────────────────────▼───────────────────────────────┐
│ 聊天中枢  src/chat/hub.ts ─────────────────────────────────┤
│  收：事件 → 白名单 / 群聊策略 → 拼文案 → 喂 DSH 会话         │
│  发：会话结束 → 拆条 → 发回 QQ                              │
│  约束：通过 createHub({...}) 注入的能力接口访问上下层        │
└──────────────────────────┬───────────────────────────────┘
                           │ 注入的 dsh 能力 / 回调
┌──────────────────────────▼───────────────────────────────┐
│ DSH 连接层  src/host.ts + cordis.patch.yml ────────────────┤
│  apply(ctx)：配置、会话生命周期、preset、面板接口 /luma/api/* │
│  约束：只通过 hub 的接口操作聊天，不碰 OneBot 协议            │
└───────────────────────────────────────────────────────────┘
```

## 3. 分层约束

1. 每层对外只暴露「工厂函数 + 返回值」，内部实现不跨层 import。
2. 层与层之间传**纯数据结构**（事件对象、OneBot 消息段数组），不传宿主对象。
3. 依赖方向单向：OneBot 层 ← 聊天中枢 ← DSH 连接层。
4. 每层可独立测试：`test/` 里用「假 DSH 宿主 + 模拟 OneBot」。
5. **类型跟着层走**：OneBot 的协议类型放 `src/onebot/types.ts`，聊天层的放 `src/chat/types.ts`；上层可以 `import type` 下层的类型，反方向不允许。跨层只允许类型导入（`import type`），运行时依赖必须走工厂函数的参数。
6. 分层边界用类型兜住：工厂函数的入参用 `interface` 描述「我需要的能力」，不写 `any`，也不引用上层模块。

## 4. 语言与构建

### 4.1 基本决定

- DSH 只认 JS 入口：宿主半边读 `package.json` 的 `main`，网页半边读 `exports["./client"]`。因此**源码可以是 TS，产物必须是 JS**，且构建是必经步骤，不能依赖运行时转译（不引入 tsx / ts-node）。
- 两份产物、两个入口、两条打包路径：

| 半边 | 源码 | 打包器 | 产物 | DSH 读取位置 |
|---|---|---|---|---|
| 宿主 | `src/host.ts`（递归 `import` 同一棵树） | esbuild，`bundle: true`、`format: 'esm'`、`platform: 'node'`、`target: 'node22'`、`packages: 'external'`、`sourcemap: 'inline'` | `dist/host.js` | `package.json` 的 `main` / `exports["."]` |
| 网页 | `src/client/index.tsx` | esbuild，`format: 'cjs'`，`react` 标 external，整体塞进 `window.__ModuleLoader__.load({ id, factory })` | `client/client.js` | `exports["./client"]`（由 `dsh.client` 声明为浏览器插件） |

- 宿主产物打成**单文件 ESM**：`src/**` 的内部模块全部内联，`node:*` 与任何 `node_modules` 保持 external（`packages: 'external'`）。好处是 DSH 只需加载一个文件，不用关心源码目录结构；也避免把 DSH 自己的包重复打进去。
- 产物**提交进仓库**（`dist/host.js`、`client/client.js`），因为 DSH 直接读它们，`link:` 安装时也不会有别的构建时机。`.gitignore` 不得忽略 `dist/`。
- 不引入运行时 npm 依赖。协议层用 Node 自带 `fetch` / `WebSocket`，配置校验手写类型收窄函数，不引 zod。

### 4.2 脚本

```
scripts/
├── build-host.mjs     一次构建宿主产物
├── build-client.mjs   一次构建网页产物（保留现有的 class-script 包装）
└── dev.mjs            并行 watch 两份产物；宿主不自动重启
```

`package.json` 的 scripts 约定：

```json
{
  "main": "./dist/host.js",
  "exports": {
    ".": "./dist/host.js",
    "./client": "./client/client.js",
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./package.json": "./package.json"
  },
  "files": ["dist", "client", "cordis.patch.yml"],
  "scripts": {
    "build": "npm run build:host && npm run build:client",
    "build:host": "node scripts/build-host.mjs",
    "build:client": "node scripts/build-client.mjs",
    "dev": "node scripts/dev.mjs",
    "typecheck": "tsc -p tsconfig.node.json --noEmit && tsc -p tsconfig.client.json --noEmit"
  }
}
```

### 4.3 类型检查

两半的编译环境不同（一边 Node、一边 DOM + JSX），所以拆三份配置，避免用一份大配置互相污染：

| 文件 | 作用 | 关键项 |
|---|---|---|
| `tsconfig.json` | 编辑器兜底（让两条链都能跳转、补全） | `include: ["src"]`，`lib: ["ES2022", "DOM", "DOM.Iterable"]`，`jsx: "react"` |
| `tsconfig.node.json` | 真正检查宿主半边 | `include: ["src/**/*.ts"]` + `exclude: ["src/client"]`，`module/moduleResolution: "NodeNext"`，`types: ["node"]`，`noEmit: true` |
| `tsconfig.client.json` | 真正检查网页半边 | `include: ["src/client"]`，`lib: ["ES2022", "DOM", "DOM.Iterable"]`，`jsx: "react"`，`noEmit: true` |

共同基线：`strict: true`、`noUncheckedIndexedAccess: true`、`verbatimModuleSyntax: true`。`verbatimModuleSyntax` 强制写 `import type`，正好对上第 3 节第 5 条。`jsx` 用 `"react"` 而不是 `"react-jsx"`：esbuild 侧是 `jsx: 'transform'`，产物走 `React.createElement`，模块表里只有 `react`、没有 `react/jsx-runtime`。

DSH 宿主服务的类型（`ctx.webServer` / `ctx.timer` / `ctx.agents` …）没有稳定的公开类型导出，也不想把插件钉死在某个 DSH 版本上，所以用**本地最小声明** `src/types/host-context.ts`（纯 `type`/`interface`，运行时零成本）描述 `apply(ctx)` 需要的那几个服务。它随实现增长，不作为对外 API。

### 4.4 开发回路

- 改 `src/client/**`：`npm run dev` 重打 `client/client.js`，DSH 的 `client-hmr` 按 mtime 热替换，1~2 秒生效。
- 改 `src/**`（宿主侧）：`dev` 只负责重打 `dist/host.js`，**必须重启 DSH** 才生效（宿主无代码热替换）。
- 改 `cordis.patch.yml` / `package.json` 的 `dsh` 字段：同样需要重启。
- 忘记构建是最常见的坑：产物过期时表现是「改了没反应」。所以「提交前 build」写进第 10 节规范。

## 5. 目录结构

```
snowluma-qq-agent/
├── src/
│   ├── host.ts               DSH 连接层入口（apply(ctx)，只做装配）
│   ├── types/
│   │   └── host-context.ts   DSH 宿主服务的最小类型声明（type-only，不产出代码）
│   ├── host/
│   │   ├── control.ts        连接控制面：状态机 / 地址解析 / 登录核对 / 状态快照（不认 HTTP）
│   │   └── routes.ts         /luma/api/* 的 HTTP 语义（只转发给 control，不做业务判断）
│   ├── onebot/
│   │   ├── types.ts          OneBot v11 事件 / 消息段的纯类型
│   │   ├── client.ts         OneBot v11 客户端
│   │   ├── events.ts         事件 / 消息段的解析（纯函数，无依赖）
│   │   └── snowluma/
│   │       ├── detect.ts     安装检测 / 读 OneBot 端口与 token / 探活
│   │       └── manager.ts    启停 / 注入 / EULA 同意（未实现）
│   ├── chat/
│   │   ├── hub.ts            聊天中枢
│   │   ├── types.ts          聊天层内部结构（会话键、待发消息等）
│   │   ├── inbound.ts        消息解析（文字 / 图片 / @ / 引用 / 合并转发）
│   │   ├── reply.ts          回复解析（拆条 / 沉默 / 引用编号 / 气泡间隔）
│   │   ├── group-policy.ts   群聊回不回、怎么回的决策
│   │   ├── access.ts         白名单 + 权限档位 + preset 选择
│   │   ├── mentions.ts       @ 与 <at:QQ> 展开
│   │   ├── commands.ts       主人命令（/silent /active /model /status …）
│   │   └── chat-model.ts     按聊天选模型
│   ├── core/
│   │   ├── config.ts         配置读写 + 默认值 + 面板字段合并
│   │   ├── llm.ts            模型探测（看图 / 思考强度）
│   │   ├── store.ts          数据目录 / JSON 读写
│   │   ├── logger.ts         日志（面板可见）
│   │   ├── redact.ts         敏感信息脱敏
│   │   └── net.ts            图片下载 / 附件取字节
│   └── client/               网页面板源码（不是产物目录）
│       ├── index.tsx         面板注册入口
│       ├── page.tsx          面板容器：取数、保存、模块路由
│       ├── panels/           各模块界面（connect.tsx / chat.tsx）
│       ├── api.ts            /luma/api 传输层与类型
│       ├── advice.ts         状态 → 一句话文案（逻辑阶段搬到宿主）
│       ├── ui.tsx            公共 UI 组件
│       └── styles.css        样式（由 esbuild 以 text loader 打进产物）
├── dist/host.js              构建产物（提交）
├── client/client.js          构建产物（提交）
├── scripts/
│   ├── build-host.mjs
│   ├── build-client.mjs
│   └── dev.mjs
├── tsconfig.json
├── tsconfig.node.json
├── tsconfig.client.json
├── cordis.patch.yml          挂载声明（persona 先留空位）
├── package.json
├── README.md
└── test/                     假 DSH 宿主 + 模拟 OneBot
```

命名规则：宿主编译单元一律 `.ts`；只有需要 JSX 的 `src/client/index.tsx` 是 `.tsx`；`scripts/` 保持 `.mjs`（构建脚本本身不该被自己打包，也不参与 `typecheck`）。

## 6. 聊天功能范围

| 能力 | 决定 |
|---|---|
| 私聊 / 群聊 / @ 必回 / 引用回复 | ✅ 保留 |
| 群聊插话策略（话题相关度 + 防刷屏刹车） | ✅ 保留 |
| 连发合并（攒一段再回）+ 正在输入提示 | ✅ 保留 |
| 每个 QQ 会话 = 一个 DSH 会话，侧栏可看可插手 | ✅ 保留 |
| 合并转发展开、引用消息解析 | ✅ 保留 |
| 白名单 + 权限档位 | ✅ 保留 |
| 主人命令（/silent /active /model /status） | ✅ 保留 |
| 图片（看图模型收图） | ✅ 增强阶段 |
| 语音转文字（QQ 自带 `fetch_ptt_text`） | ✅ 增强阶段 |
| 语音回复（TTS） | ❌ 不做 |
| 表情包（收 / 发） | ❌ 不做 |
| 记忆 / 心情 / 空间 / B站 / 翻唱 / 生图 | ❌ 不做 |

## 7. 人格预留

- `cordis.patch.yml` 先只挂一个共用 preset，persona 插件的 `prefix` 写 `{{luma_persona}}`。
- `src/host.ts` 暂不注册这个变量（DSH 里变量为空 ≈ 没有人格）。
- 以后加人格只需两处：`host.ts` 注册 `luma_persona` 变量 + 放人格 md 文件，preset 不动。

## 8. SnowLuma 管理

复刻参考项目 `src/snowluma/manager.js` 的能力（TS 重写，分两个文件）：

- `detect.ts`：检测安装、读 SnowLuma 配置拿 OneBot 端口 / token、探活网关。（先做，OneBot 层最小闭环只靠它）
- `manager.ts`：启停进程（后台运行，不弹窗）、只注入机器人号、`/api/processes` 核对、连上后 `get_login_info` 复核、EULA 协议全文展示由用户本人勾选、控制台密码自动生成。

## 9. 数据目录

`%USERPROFILE%\.dsh\plugins-data\luma\`：配置、会话映射（`sessions.json`）、聊天流水、日志。
重装、升级不丢。

## 10. 实施顺序

0. **构建管线迁移**：`src/host.js` → `src/host.ts`，加 `scripts/build-host.mjs` 与 `scripts/dev.mjs`，拆三份 tsconfig，`package.json` 的 `main` / `exports` / `files` / scripts 改指向 `dist/host.js`，补 `@types/node`。完成标志：`npm run build` 出 `dist/host.js` 且产物里无 `deepseek-ai` 残留、插件仍能被 DSH 挂载。
1. 骨架：`package.json` + `cordis.patch.yml` + 三层目录 + `host.ts` 最小 apply。（已完成）
2. OneBot 服务层：`client.ts` + `events.ts` + 最小 SnowLuma 检测 / 连接。（已完成：连接可按配置自动建立与重连，事件已解析进日志，尚未投给聊天层）
3. 聊天中枢：`inbound` → `access` → `hub`（私聊先通，再群聊）。← 当前进度
4. 面板：最小状态页 → 连接向导 → 设置。（连接页已完成；聊天页待接）
5. 命令、图片、语音转文字等增强。
6. 测试：假 DSH 宿主 + 模拟 OneBot 端到端。

## 11. 开发规范

- 每个函数要有注释，解释其作用；导出函数写显式返回类型，不靠推断。
- `strict` 全开，不使用 `any`；不确定的外部数据先当 `unknown`，再用收窄函数转成协议类型。
- 安全默认：总开关关、试运行开；不手动打开，一句都不会发到 QQ。
- 层与层之间不跨层 import（`import type` 除外），违反时在 code review 里拦下。
- 不手改产物（`dist/host.js`、`client/client.js`）；提交前必须 `npm run typecheck && npm run build`，并把产物一起提交。
- 只有 `scripts/*.mjs` 允许 JS；`src/` 下新增文件必须是 `.ts` / `.tsx`。

## 12. 从当前骨架迁移的清单

| 动作 | 位置 |
|---|---|
| 重命名 + 加类型 | `src/host.js` → `src/host.ts`（`name` 用 `export const name = 'luma'`，`apply(ctx: HostContext)`） |
| 新增 | `scripts/build-host.mjs`、`scripts/dev.mjs`、`tsconfig.node.json`、`tsconfig.client.json`、`src/types/host-context.ts` |
| 改 | `package.json`：`main` → `./dist/host.js`、`exports["."]` 同上、`files` 加 `dist`、scripts 拆 `build:host` / `build:client`；`devDependencies` 加 `@types/node` |
| 改 | `tsconfig.json` 退化为编辑器兜底（不再承担 typecheck） |
| 不需改 | `cordis.patch.yml`（只写插件名，与入口路径无关）、`PANEL_ID`、网页产物包装逻辑 |
| 同步文档 | `dev-guide.md` 里所有 `src/host.js`、`npm run build` 的说法；`dev-history.md` 的进度表 |
