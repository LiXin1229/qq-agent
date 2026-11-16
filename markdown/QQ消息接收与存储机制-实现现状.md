# QQ 消息接收与存储机制 · 实现现状

> 本文记录**代码里已经做到什么**，不是设计方案。设计看《[QQ 消息接收与存储机制](./QQ消息接收与存储机制.md)》，工程拆解看《[落地方案](./QQ消息接收与存储机制落地方案.md)》，验收口径看《[预期行为](./QQ消息接收与存储机制预期行为.md)》。
> 范围：感知层（L1）的实时接入与存储治理。聊天中枢尚未接入，见文末「尚未完成」。

---

## 一、一句话现状

授权会话的消息能**实时进来、落盘、能按会话回补、能查缺口、能一键清除并留痕**；权限一开就自动补历史，一关就立即停止接收与消费。实时入口走 SnowLuma 的正向 WS（`onebot/gateway.ts`）：断线指数退避自动重连，重连后给授权会话记「连接中断」缺口（带起止时间）并排 `reconnect` 回补。

---

## 二、分层与文件

```
src/
  core/store.ts          数据目录 + 原子 JSON 读写
  core/store/access.ts   权限热表 + access.json（准入闸）
  onebot/gateway.ts      OneBot 事件接入：正向 WS、token 鉴权、重连、登录号核对
  store/types.ts         FeedRecord / Cursor / Gap
  store/feed.ts          日分片追加、幂等、缓冲、保留期、墓碑、按会话清除
  store/cursors.ts       cursors.json / gaps.json
  store/backfill.ts      回补 worker：串行队列、翻页、上限、游标、缺口
  store/ingress.ts       事件入口：权限 → 硬过滤 → 落盘 → 分发
  store/context.ts       消费边界：readContext + isFreshDirected
  store/audit.ts         audit.jsonl 留痕
  store/runtime.ts       上面的单例装配（路由与面板只认它）
  host/routes.ts         /luma/api/* 的 HTTP 语义
  host.ts                建运行时、注入 fetch、接事件网关、启动回补、挂生命周期
```

依赖方向：`core/` 不认 OneBot / DSH；`store/` 只以 `import type` 与归一化函数单向依赖 `onebot/`；时间一律注入 `now()`，测试不真 sleep。

---

## 三、数据流

```mermaid
flowchart LR
  subgraph 回补["回补"]
    R[runtime.start / 授予读权限 / 重连] --> BW[backfill worker]
    BW -->|HTTP: get_group_msg_history / get_friend_msg_history| GW[SnowLuma OneBot]
    GW --> BW
    BW -->|appendIfAbsent| F[(feed 日分片)]
    BW --> C[(cursors.json)]
    BW --> G[(gaps.json)]
  end
  subgraph 实时["实时"]
    WS[OneBot 事件<br/>gateway.ts 正向 WS] --> IN[ingress.onEvent]
    IN -->|权限闸 + 硬过滤| F
    IN -->|新增才 dispatch| D[dispatch 挂点]
    WS -.->|断线窗口| G
  end
  面板[面板 /luma/api] --> RT[runtime]
  RT --> F
  RT --> C
  RT --> G
```

三条入口，一个出口：

| 入口 | 谁触发 | 写到哪 |
|---|---|---|
| 回补 `grant` | 面板授予读权限且真的从关到开 | feed + cursors + gaps |
| 回补 `restart` | 插件启动（SnowLuma 起来后）、面板启动 SnowLuma 成功、事件网关首次连上 | 同上 |
| 实时 `live` | `onebot/gateway.ts` 收到 WS 推送 → `ingress.onEvent` | feed，新增才 dispatch |
| 回补 `reconnect` | 断线重连成功后（`runtime.noteDisconnect`，先记「连接中断」缺口） | feed + gaps（带起止时间） |

---

## 四、关键机制

### 1. 权限是准入闸（`core/store/access.ts`）

- `canRead` / `canWrite` 每次现查内存热表，撤销即时生效，不缓存；
- **主人私聊恒读恒写**（`private:<userQQ>` 短路），且不写进 `access.json`；
- `grantRead` 只在「false → true」时返回 `changed: true`，这就是回补的触发器；
- 撤销读不删已存数据，只停止接收与消费。

### 2. 事件入口（`store/ingress.ts`）

入口由 `onebot/gateway.ts` 驱动：正向 WS 连 SnowLuma，事件原样转给 `onEvent`（空消息 / 登错号的过滤在两侧各有一道——网关丢错号，入口丢自发与空消息）。`onEvent(ev)` 的处理顺序：

1. 解析 `chatId`：`group:<群号>` / `private:<QQ号>`；心跳等解析不出的直接忽略；
2. **权限闸**：没有读权限 → 直接 return（不落盘、不 dispatch）；
3. 硬过滤：`message_sent` 与 `user_id` = 机器人号的自发消息、空消息；
4. `feed.append` 落盘，**只有真正新增（幂等命中不算）才 dispatch**。

分类处理：

| 事件 | 行为 |
|---|---|
| `message`（群 / 私聊） | 归一化后落盘，新增则 dispatch |
| `request`（好友 / 加群） | 只落盘：`text` 存整段事件 JSON、`segs=['request']`、`mid=flag`；**不 dispatch**（同意/拒绝只能由主人显式指令触发） |
| `notice` | 只认 `group_recall` / `friend_recall` → `markRecalled` 改墓碑，不新增行；其余忽略 |
| 其他 | 忽略 |

### 3. feed 存储（`store/feed.ts`）

- **日分片**：`<dataDir>/feed/YYYY-MM-DD.jsonl`，按**写入时刻**分片；读取一律按 `at` 升序（回补会插入更早的消息）；
- **幂等键**：`chatId#(mid || seq || sha1(at|uid|text))` 三级回退，回补与实时必然重叠也不会双写；
- **缓冲**：50 条或 200ms 批量落盘；`flush()` 并发调用自动排队；`close()` 停定时器并强刷，不挂 `process.on('exit')`；
- **保留期**：默认 30 天，启动与跨天时清理旧分片；
- **坏行容错**：读取跳过坏行并计数；启动时给没有换行结尾的分片补 `\n`，避免崩溃半行吞掉重启后第一条；
- **撤回墓碑**：`markRecalled` 改 `recalled: true`，原文保留，不删行；
- **按会话清除**：`removeChat` 先 `flush`，摘掉 buffer/inflight 里的该会话记录与幂等索引，再逐分片过滤重写（临时文件 + `rename`）；
- 单进程写假设，不做多实例。

### 4. 游标与缺口（`store/cursors.ts`）

- `Cursor = { lastMid, lastSeq, lastAt }`：回补完成后写「本次拉到的最新一条」，下次从这里往上接；
- `Gap = { chatId, at, reason, fromMid?, bf, fromAt?, toAt? }`：明确回答「更早的为什么没有」；`bf` 记是哪次回补发现的（`grant` / `restart` / `reconnect`）。

| gap.reason | 含义 |
|---|---|
| `超上限` | 已拉满本次上限（grant 500 / restart 200 / reconnect 50） |
| `回溯不到游标` | 有游标但翻到网关尽头也没命中，中间有断层 |
| `grant回补到头` | 首次授予、无游标，翻到网关尽头 |
| `连接中断` | 实时 WS 掉线到重连的窗口，起止时间落在 `fromAt` / `toAt`，窗口内的消息靠 `reconnect` 回补补 |
| `启动回补到头` | 开机 / 重连、无游标，翻到网关尽头 |

### 5. 回补 worker（`store/backfill.ts`）

- 全局单 worker，FIFO **串行**：一个会话拉完才轮到下一个；相邻请求间隔 500ms，单页 50 条；
- 从**最新一页往回**翻，以本页最早一条的 `message_seq` 作锚点；
- 停止条件：命中游标 / 返回空页 / 不足一页 / 锚点无效 / 达到上限；
- 落作业结果：命中或到头写游标；未命中且到头或超限写缺口；
- `onProgress` 供面板显示 `done/total`，`onDone`（含 `error` 标记）供装配层清进度；
- 单页失败：只 `log.warn` 后结束本次作业——**不重试、不写游标、不记缺口**（重试与熔断留给策略层）；
- 与实时流重叠靠 `appendIfAbsent` 去重。

### 6. 启动回补（`store/runtime.ts` 的 `start()`）

- 对象：**主人私聊**（不在 `access.list()` 里，单独加）+ 所有 `read: true` 的会话；
- 原因固定 `restart`，上限 200 条；
- 时机：排在 `control.start()` 之后（SnowLuma 起来再拉，否则连不上），面板 `/snowluma/start` 成功后再排一次；事件网关首次连上（`onReady`，此时登录号已核对）再排一次；
- 可重复调用：已有游标时命中即停，不会重复入库。

### 7. 消费边界（`store/context.ts`）

- `readContext(feed, access, chatId, opts)`：每次现查 `canRead`，无权返回空数组——撤销读后上下文 / 订阅 / 任务整体跳过；
- `isFreshDirected(rec, now)`：`live` 恒真；回补来的按「`at` 距现在 ≤ 10 分钟」判定，超时的只进上下文、不允许据此开或续会话。

### 8. 留痕（`store/audit.ts`）

- `<dataDir>/audit.jsonl`，一次动作一行，append-only、不轮转；
- 写入前统一过 `redact`；
- 目前只记 `feed.remove`（聊天记录清除），带删除条数、游标与缺口是否一并删除、触发来源；
- 前端二次确认只是体验，直接调 API 也会留痕。

---

## 五、磁盘布局

数据根目录：`$LUMA_DATA_DIR`，默认为 `<DSH_HOME>/plugins-data/luma`。

```
<dataDir>/
  config.json           插件配置（SnowLuma 目录、机器人与主人号、端口、自动启动）
  access.json           会话权限热表（不含主人私聊）
  cursors.json          每会话游标
  gaps.json             缺口数组
  audit.jsonl           不可恢复动作留痕
  feed/
    2026-11-16.jsonl    当天的消息分片
    2026-11-15.jsonl    保留期内的旧分片
```

---

## 六、面板接口

前缀 `/luma/api`。

| 方法 | 路径 | 作用 | 备注 |
|---|---|---|---|
| GET | `/access` | 主人会话 id + 所有落过盘的权限 | `chats` 不含主人私聊 |
| PUT | `/access/:chatId` | 改读 / 写权限，body 形如 `{ "read": true }` | 授予读且真的变更时自动排 `grant` 回补 |
| GET | `/backfill` | 回补进度快照 `{ current, pending, last }` | 面板 2 秒轮询 |
| GET | `/gaps?chatId=` | 缺口列表，可按会话过滤 | 不传 `chatId` 返回全部 |
| DELETE | `/feed/:chatId` | 删该会话消息 + 游标 + 缺口并留痕 | 非 DELETE 一律拒绝 |

`:chatId` 需 URL 编码（`group%3A123`）。前缀路由注册时不带尾斜杠，按路径段边界匹配。

---

## 七、测试覆盖

`npm test` 共 **127 例**，全部用假宿主 / 假 SnowLuma / 假 OneBot / 假 OneBot WS，不碰真 QQ。与本文直接相关的文件：

| 文件 | 覆盖 |
|---|---|
| `test/access.test.mjs` | 主人短路、授予/撤销、重启恢复、坏文件容错 |
| `test/live.test.mjs` | 假 WS 网关推 100 条混合事件、重启幂等、断线 30 秒重连 + 缺口 + 回补、崩溃半行、token 被拒 / 没配地址不谎报 ready |
| `test/feed.test.mjs` | 幂等三级回退、乱序读取、坏行、崩溃半行、日切与保留期、缓冲、墓碑、窗口读取 |
| `test/history.test.mjs` | 群/私聊历史请求参数、响应兼容、失败路径、`toFeedRecord` 归一化 |
| `test/backfill.test.mjs` | 命中游标、翻到头、上限、限速串行、与 live 重叠、单页失败、落盘恢复 |
| `test/ingress.test.mjs` | 未授权全丢、授权落盘与分发、request 只落盘、撤回墓碑、混合回放、重启幂等 |
| `test/context.test.mjs` | 撤销读即时生效、10 分钟新鲜度、过期积压只进上下文 |
| `test/panel.test.mjs` | 授权 → 回补 → 游标、撤销读、清除 + audit、日志脱敏、启动回补 |

---

## 八、尚未完成

| 项 | 影响 |
|---|---|
| `dispatch` 目前是空实现 | 落盘后没有 Signal 生成 / 会话路由；`runtime.dispatch` 由装配层注空函数 |
| 回补不重试 | 单页失败即结束本次作业，网关抖动会留下空档（断线窗口靠 `reconnect` 回补重排，单页失败仍不重试） |
| 回补不过自发过滤 | 网关历史里机器人自己发的消息会入库（`live` 路径会过滤，两条路径暂不对称） |
| 单进程假设 | 多实例共用数据目录会撞幂等索引 |

补充说明：

- 主人私聊的 `restart` 上限是 200 条；DSH 关闭期间超过 200 条时，更早的会留「超上限」缺口。
- `access` 里没有「主人私聊」这一格，也无法撤销主人的读写——这是设计上的短路，不是遗漏。
