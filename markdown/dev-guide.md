# 开发速览：怎么最快看到改动效果

这个插件分成两半，改动的生效速度完全不同。记住一条就够：**改界面不用重启，改宿主必须重启**。

| 你改了什么 | 生效方式 | 大概耗时 |
|---|---|---|
| `src/client/**`（面板、侧栏、样式、交互） | 保存 → 自动重打 `client/client.js` → DSH 热替换插件 | 1~2 秒 |
| `src/host.ts`、`src/onebot/**`、`src/chat/**`、`src/core/**`（Node 侧） | 自动重打 `dist/host.js` 后**重启 DSH**（完全退出再打开） | 几秒 |
| `cordis.patch.yml`、`package.json` 的 `dsh` 字段 | 重启 DSH | 几秒 |

> 源码全是 TypeScript，DSH 只读产物：宿主读 `dist/host.js`，网页读 `client/client.js`。所以 Node 侧的改动**必须构建**，`npm run dev` 会自动重打，但不会帮你重启 DSH。

---

## 0. 一次性准备

### 0.1 安装插件（用链接方式，改源码原地生效）

DSH Desktop 自带 CLI，不一定在 PATH 上。先**完全退出 Desktop**（含托盘），再装：

```powershell
& "<DESKTOP 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add <仓库绝对路径>
# 例如：... dsh.cmd plugin --profile desktop add D:\Projects\luma-qq-agent
```

装完重开 Desktop。links 安装的意思是 profile 里记的是 `link:<仓库路径>`，读的是原目录，**不会复制代码**，所以之后改源码不用重新 `add`。

> 用 npm 全局装过 `dsh` 的话，上面的 `& "..."` 换成 `dsh` 即可。
> 管理插件前必须先退出 Desktop，否则会撞 profile 写锁。

### 0.2 装开发依赖

```powershell
cd D:\Projects\luma-qq-agent
npm install
```

### 0.3 先构建一次

`dist/host.js` 和 `client/client.js` 都是**构建产物**，不进编辑器手改：

```powershell
npm run build          # = build:host + build:client
npm run typecheck      # 宿主半边与网页半边各查一遍
```

---

## 1. 改界面：保存即生效

开一个终端常驻：

```powershell
cd D:\Projects\luma-qq-agent
npm run dev
```

它同时监听两半：改 `src/client/` 重打 `client/client.js`，改 `src/` 其余部分重打 `dist/host.js`（esbuild 增量，几十毫秒）。

DSH 的 `client-hmr`（web 组合包自带）会持续比对每个插件 bundle 的 **mtime / ctime / 大小**，发现变化就把该插件的浏览器模块整段替换、重新挂载。所以：

```
改 src/client/index.tsx → 保存 → Desktop 里的面板自己刷新
```

不用重启 Desktop，也不用刷新页面。

注意事项：

- 热替换是**替换整个插件模块**，不是局部刷新。插件自己的模块级状态会丢（React 组件内的 state 也归零）——这通常正好是你想要的。
- 如果某次没生效（极少），窗口 `Ctrl+R` 刷新一次，仍然不用重启 Desktop。
- 别把 `npm run dev` 和 `npm run build` 同时开着跑同一个输出，等它退出再手动 build。

## 2. 改宿主：重启 Host

`src/host.ts` 编译出的 `dist/host.js` 跑在 DSH 的 Node 进程里，**没有代码热替换**。改完先 `npm run build:host`（`npm run dev` 开着就自动打了），再重启 Desktop；或者另起一个前台 profile：

```powershell
# 适合宿主侧密集开发：只杀这个进程，Desktop 不打断
& "<DESKTOP 安装目录>\resources\runtime\cli\bin\dsh.cmd" --profile web
```

用前台 profile 时记得把插件也装进那个 profile（`plugin --profile web add <路径>`），并且宿主侧的报错直接打在终端上，比翻 Desktop 日志快。

配置类改动（`cordis.patch.yml`、`package.json` 的 `dsh.*`）同样属于 Host 侧，必须重启。

---

## 3. 排查：界面没变化 / 侧栏没入口

按这个顺序看，基本一次定位：

| 现象 | 先查什么 |
|---|---|
| 侧栏根本没有入口 | `plugin --profile desktop list` 里有没有本插件；profile 的 `cordis.patch.yml` / `package.json` 的 `dsh.profile.bundles` 里有没有它 |
| 有入口但点开空白 / 报错 | Desktop 里 `Ctrl+Shift+I` 开 DevTools，看 console 和 network |
| console 报 `client.js` 404 | 忘了 `npm run build`，或者产物没提交（git 里 `client/client.js` 应当被跟踪） |
| console 报模块 id 不匹配 | `package.json` 的 `name` 与产物里 `window.__ModuleLoader__.load({ id })` 不一致：重跑 `npm run build` |
| 面板挂上但位置不对 / 盖住别人 | 注册参数问题：`sidebar.panellist` 用 `id` + `order`，`main` 用 `key`，两边 id 必须相同 |
| 保存了但界面不动 | `npm run dev` 是不是退出了；产物 mtime 有没有变（`Get-Item client/client.js`） |
| 改了宿主没反应 | 只重启了 DSH 没重新构建，或只构建没重启：先看 `dist/host.js` 的 mtime |
| 宿主侧报 `Cannot find module .../dist/host.js` | 没跑过 `npm run build:host` |

几条固定事实，省得每次重新猜：

- 宿主半边入口 = `package.json` 的 `main` → `dist/host.js`（源码是 `src/host.ts`，产物别手改）。
- 网页半边源码 = `src/client/index.tsx`，产物是 `client/client.js`。
- 网页半边入口 = `exports["./client"]` → `client/client.js`，由 `dsh.client` 声明成浏览器插件。
- 产物必须是 **classic script**，第一句是 `window.__ModuleLoader__.load({ id, factory })`；`react` 走 `dsh.client.external`，由 factory 的 `require` 提供，不要自己再打一份 React 进去。
- HMR 轮询间隔约 0.5 秒；判定只看文件 mtime / ctime / 大小，不看内容，所以「内容一样但重写了一次」也会触发替换。

---

## 4. 提交前

```powershell
npm run build      # 产物要和源码一起提交
npm run typecheck
git status         # 确认 dist/host.js 与 client/client.js 都跟着更新
```

## 5. 改名要同时改三处

给插件改名（`package.json` 的 `name`）时：

1. `package.json` → `name`
2. `cordis.patch.yml` → `insert[].name`
3. 重跑 `npm run build`（factory id 从 `name` 生成，不重跑就对不上）

面板 id（侧栏入口和页面共用的那个）在 `src/client/index.tsx` 的 `PANEL_ID`，和包名无关，改名不用动它。
