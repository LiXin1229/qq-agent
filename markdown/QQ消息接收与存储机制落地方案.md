# QQ 消息接收与存储机制 · 落地方案

> 本文是《[QQ 消息接收与存储机制](./QQ消息接收与存储机制.md)》的工程展开：把设计落成模块、接口、步骤和验收标准。
> 面向代码：luma 本体 `src/`（TypeScript）。上游：[分步实现方案](./分步实现方案.md)（本方案对应其中第 0～1 步的感知层部分）。
> 测试约定沿用现状：假宿主 + 假 SnowLuma 控制台 + 假 OneBot 网关，`node --test`，不碰真 QQ。

---

## 一、现状盘点与依赖关系

已有的、直接复用：

| 现成能力 | 位置 | 用法 |
|---|---|---|
| 数据目录与原子 JSON 读写 | `src/core/store.ts` 的 `dataDir()` / `readJson()` / `writeJson()` | access.json、cursors.json、gaps.json 全走它 |
| OneBot HTTP 动作调用 | `src/onebot/action.ts` 的 `callAction()`（目前私有） | 导出后供 history 拉取复用 |
| 假网关测试模式 | `test/snowluma.test.mjs` 的 `startFakeWebui` / 假 OneBot | 扩展出假 history 接口 |
| 插件生命周期钩子 | `src/host.ts` 的 `ctx.effect(cleanup)` | feed 缓冲的 flush 挂在这里，不是 `process.on('exit')` 硬挂 |

还没有的（本方案要建的）：事件接收连接、权限模型、feed 存储、回补 worker、面板权限页。

**依赖关系**（关键结论：前三步不依赖连接重写，可先行开发验收）：

```
步骤1 access.ts ──┐
步骤2 feed.ts ────┼──▶ 步骤4 backfill.ts ──▶ 步骤6 消费边界 ──▶ 步骤7 面板
步骤3 history.ts ─┘            ▲
                               │ 依赖「登录号核对通过」信号
步骤5 事件入口 ◀── 分步实现方案第 0 步（OneBot 连接重写）
```

步骤 1～3 是纯逻辑 + 假网关可测的，连接重写（另一个工作流）并行推进时互不阻塞；步骤 5 是两者的汇合点。

---

## 二、模块与文件布局

```
src/
  core/store.ts         数据目录 + 原子 JSON 读写（已有，本方案只复用）
  core/store/access.ts  权限模型 + 热表 + access.json 落盘（纯逻辑，无 OneBot 依赖）
  store/types.ts        FeedRecord / Cursor / Gap 等共享类型
  store/feed.ts         feed 追加、幂等、日切、保留期、按 at 排序读取（纯逻辑）
  store/cursors.ts      cursors.json / gaps.json 的小读写封装（纯逻辑）
  store/backfill.ts     回补 worker：队列、限速、上限、游标、缺口（依赖 history.ts）
  store/ingress.ts      事件入口：权限检查 → 落盘 → 分发（纯逻辑，消费连接层给的事件）
  store/context.ts      消费边界：readContext（带权限闸）+ isFreshDirected（10 分钟新鲜度）
  store/audit.ts        不可恢复动作留痕：audit.jsonl，一次动作一行（写前过 redact）
  store/runtime.ts      感知层运行时装配：权限 / feed / 游标 / 缺口 / 回补 / 事件入口的单例，供路由与面板使用
  onebot/history.ts     get_group_msg_history / get_friend_msg_history 封装 + 归一化
test/
  access.test.mjs       权限规则表全分支
  feed.test.mjs         幂等 / 坏行 / 乱序 / 日切 / 保留期
  backfill.test.mjs     假 history 网关：命中游标 / 翻到头 / 限速 / 串行
  ingress.test.mjs      假事件流：未授权丢弃 / 授权落盘 / request 只落盘
  context.test.mjs      撤销读即时生效 / directed 新鲜度 / 过期积压前提
  panel.test.mjs        面板路由端到端：授权→回补→游标、撤销读即时生效、清除+audit、日志脱敏
```

`core/store.ts` 是文件（JSON 读写工具），`core/store/` 是目录（权限等基础数据模块）；两者并存，新增模块放进目录，不往 `core/store.ts` 里堆。

`package.json` 的 `test` 聚合脚本同步加上本文提到的新测试文件（每个文件再配一条 `test:<name>` 单跑）；纯逻辑三件（access / feed / cursors）也可并入 `test:pure`，二选一，以文件粒度清晰为先。

分层约束（沿用现有注释头惯例）：

- `core/` 不 import 任何 OneBot / DSH 代码；`store/` 只以 `import type` 与 `history.ts` 的 `toFeedRecord` 单向依赖 `onebot/`；时间一律注入 `now: () => number`，测试不真 sleep；
- `onebot/history.ts` 只做「调一次动作、归一化返回」，不做重试、不做策略；
- `store/backfill.ts` 通过注入的 `fetch` 函数拿历史（测试可替身），只复用 `history.ts` 的 `toFeedRecord` 做归一化；

---

## 三、共享类型定义（store/types.ts）

```ts
/** feed 一行记录：设计文档 §3.2 的 TypeScript 形状。 */
export interface FeedRecord {
  v: 1
  chatId: string            // 'group:123' | 'private:789'
  kind: 'group' | 'private'
  mid: string | null        // QQ 消息 ID，幂等主键首选
  seq: number | null        // OneBot message_seq，翻页用
  at: number                // 事件时间 ms；落盘顺序≠at 顺序，读取端排序
  uid: string
  nick: string
  role: string
  text: string              // 归一化纯文字（@昵称 / [图片]）
  segs: string[]            // 消息段类型
  atBot: boolean
  replyTo: string | null
  recalled: boolean
  src: 'live' | 'backfill'
  bf: 'grant' | 'restart' | 'reconnect' | null
}

/** 每会话游标：cursors.json 的一格。 */
export interface Cursor { lastMid: string | null; lastSeq: number | null; lastAt: number }

/** 补不回来的缺口：gaps.json 的一格。 */
export interface Gap {
  chatId: string
  at: number
  reason: string            // 'grant回补到头' | '回溯不到游标' | '超上限'
  fromMid?: string | null
  bf: 'grant' | 'restart' | 'reconnect'
}
```

---

## 四、分步实现

### 步骤 1：`core/store/access.ts` 权限模型（纯逻辑）

**做什么**

```ts
export interface ChatPerms {
  read: boolean; write: boolean
  readGrantedAt: number | null; writeGrantedAt: number | null
  revokedReadAt: number | null; revokedWriteAt: number | null
}

export interface AccessStore {
  canRead(chatId: string): boolean        // 查热表当下值，不缓存结果
  canWrite(chatId: string): boolean
  grantRead(chatId: string): { changed: boolean }   // false→true 才 changed，回补队列靠它触发
  revokeRead(chatId: string): { changed: boolean }
  grantWrite(chatId: string): { changed: boolean }
  revokeWrite(chatId: string): { changed: boolean }
  list(): Array<{ chatId: string } & ChatPerms>
  ownerChatId(): string                    // 'private:<主人uin>'，恒读写不可关
}
```

要点：

- `createAccessStore({ dataDir, ownerUin, now })`：启动 `readJson` 载入 `access.json` 建热表 `Map`；每次变更刷热表 + `writeJson` 落盘（沿用原子写）；
- 主人私聊 `private:<ownerUin>` **不进 access.json**，`canRead/canWrite` 里短路返回 true——「恒为读+写，不可关」由代码保证，不靠数据；
- `grantRead` 返回 `changed` 而不是直接调回补：谁监听、何时入队是装配层（host.ts）的事；
- `ownerUin` 从现有配置（control 管理的机器人号同源配置面）传入，access.ts 不读配置文件。

**验收标准**

1. 规则表（设计 §2.2）逐行有单测：主人私聊恒读写、未授权默认丢弃、只读不写、只写不读、撤销读、撤销写，共 ≥ 8 个用例全绿；
2. `grantRead` 对已授权会话再调一次返回 `changed:false`，access.json 不重写（比对 mtime 或写次数）；
3. 改权限后热表立即生效：同一进程内 `grantWrite` 后马上 `canWrite() === true`，无异步等待；
4. access.json 写坏（手工塞非法 JSON）后重启：`readJson` 回退默认值，进程不崩，日志有告警；
5. 磁盘上查不到主人私聊的权限条目（隐私面最小化的直接体现）。

### 步骤 2：`store/feed.ts`（纯逻辑）

**做什么**

```ts
export function idempotencyKey(r: FeedRecord): string
// chatId + '#' + (mid || seq || sha1(at|uid|text))，三级回退

export interface Feed {
  append(recs: FeedRecord[]): number            // live 路径：缓冲批量写，返回新增条数（幂等命中不计）
  appendIfAbsent(recs: FeedRecord[]): number    // 回补路径：查幂等索引后写
  read(chatId: string, opts?: { fromAt?: number; toAt?: number; limit?: number }): FeedRecord[]
                                                // 只按 chatId 过滤，输出按 at 升序（live/backfill 混排）
  markRecalled(chatId: string, mid: string): boolean   // 撤回墓碑：改 recalled 不删行
  flush(): Promise<void>
  stats(): { badLines: number; buffered: number; files: number }
  close(): Promise<void>                        // flush + 停定时器
}
export function openFeed(opts: {
  dataDir: string
  now?: () => number                            // 默认 Date.now，测试注入假时钟
  flushIntervalMs?: number                      // 默认 200
  flushThreshold?: number                       // 默认 50
  retentionDays?: number                        // 默认 14
}): Feed
```

要点：

- 幂等索引：内存 `Set<key>`，启动时重放最近 2 天日分片重建，容量按「2 天 × 实测条数」观察后定上限；
- 缓冲写：内存数组 + 定时器（200ms）或条数（50）触发 `fs.appendFile`；`close()` 强制 flush；**进程级 exit 钩子不挂**，flush 责任交给宿主生命周期的 `ctx.effect(cleanup)`（见步骤 5）；
- 日切：写路径发现 `now()` 跨天就换文件，顺手删超保留期的分片；启动时也清一次；
- 坏行：读取逐行 `JSON.parse`，失败跳过并 `badLines++`，不抛错；
- `read` 一律 `at` 排序后返回，调用方永远不需要自己排。

**验收标准**

1. 幂等三级各有用例：同 mid 重复 append 只落一行；mid 缺失退 seq；两者都缺失退内容哈希（同内容同时刻同人只落一行）；
2. 回补插入更早消息后 `read` 输出按 `at` 升序，live 与 backfill 混排正确（构造乱序写入 ≥ 3 组）；
3. 手工在日分片尾部写半行 JSON：`read` 跳过该行、`stats().badLines === 1`、进程不崩；
4. 假时钟跨天：写满两天数据后日分片有两个文件；把保留期设 1 天再触发清理，旧分片被删；
5. 缓冲行为：写入 30 条不 flush（未到阈值未到时间），`close()` 后全部在盘；写入 51 条立即自动 flush；
6. `markRecalled` 后 `read` 返回该行 `recalled: true` 且原文还在。

### 步骤 3：`onebot/history.ts` 动作封装（假网关可测）

**做什么**

- 把 `action.ts` 的私有 `callAction` 导出（或抽到 `onebot/call.ts`），`sendPrivateMessage` 改引用，行为不变；
- 新增：

```ts
export async function fetchGroupHistory(
  endpoint: OneBotEndpoint, groupId: string,
  opts: { seq?: number; count?: number; timeoutMs?: number },
): Promise<HistoryMsg[]>          // 失败抛错，不重试

export async function fetchFriendHistory(...)  // 同形

export function toFeedRecord(msg: HistoryMsg, chatId: string, bf: FeedRecord['bf']): FeedRecord
// 纯函数：OneBot 原始消息 → FeedRecord（text 归一化、segs 提取、atBot/replyTo 判定）
```

要点：

- `toFeedRecord` 单独导出为纯函数，ingress（步骤 5）对实时事件用同一个函数归一化——**实时与回补的归一化只有一份代码**，保证幂等键口径一致；
- 翻页参数从 `HistoryMsg.seq` 取，响应为空数组视为「到头」。

**验收标准**

1. 假网关收到 `get_group_msg_history` 的请求体、token、翻页参数与预期一致（对照 SnowLuma 实际协议字段）；
2. `toFeedRecord` 对含 @、回复、图片、表情的混合消息段产出正确的 `text / segs / atBot / replyTo`（用录制样本做表驱动测试，≥ 6 组）；
3. 网关 500 / 超时 / 非 JSON 三种失败路径抛错且错误信息含原因（沿用 `errorDetail` 风格）；
4. 现有 `sendPrivateMessage` 用例不回归。

### 步骤 4：`store/backfill.ts` 回补 worker

**做什么**

```ts
export type BackfillReason = 'grant' | 'restart' | 'reconnect'

export interface BackfillWorker {
  enqueue(job: { chatId: string; reason: BackfillReason }): void
  onProgress(cb: (p: { chatId: string; done: number; total: number }) => void): void
  idle(): Promise<void>              // 测试等它跑完
}

export function createBackfillWorker(opts: {
  feed: Feed
  cursors: { get(chatId): Cursor | null; set(chatId, cur): void }
  gaps: { record(gap: Gap): void }
  fetch: (chatId: string, page: { seq?: number; count: number }) => Promise<HistoryMsg[]>
  limits: { grant: number; restart: number; reconnect: number }   // 默认 500 / 200 / 50
  requestIntervalMs?: number          // 默认 500
  sleep?: (ms: number) => Promise<void>   // 测试注入不真等
  log?: LogSink
}): BackfillWorker
```

要点：

- 全局单 worker：队列 FIFO，一个会话拉完再下一个；`restart` 作业按游标最近活跃排序插队（装配层排好序再入队即可，worker 不做排序）；
- 算法即设计 §5.3：从最新往回翻页直到命中游标 `lastMid` 或翻到头或达上限；命中游标 → 剩余页丢弃；翻到头未命中 → `gaps.record`；
- 回补完成写游标 `cursors.json[chatId]`（`writeJson` 原子写）；
- 拉到的记录经 `toFeedRecord(msg, chatId, reason)` → `feed.appendIfAbsent`；
- 限速用注入的 `sleep`，每页之间等一次。

**验收标准**

1. 命中游标：假网关按 seq 翻页，worker 在命中 `lastMid` 的那一页停，不再多发请求（断言请求次数）；
2. 翻到头未命中：`gaps.json` 出现该会话记录，`reason` 正确；
3. 上限：grant 作业配 500、假网关每页 50 且无限深，请求恰好 10 页后停，超出部分记 gap（reason: 超上限）；
4. 限速与串行：两个会话入队，请求时间线为「会话 A 全部请求 → 会话 B 全部请求」，且相邻请求间隔 ≥ 500ms（用假时钟断言，不真等）；
5. 回补与 live 重叠：先 live 写入 mid=X，回补再遇到 mid=X，`appendIfAbsent` 跳过，`read` 无重复行；
6. 回补期间 worker 崩不了：假网关某页抛错 → 该会话记失败并继续下一个会话（错误计数与重试策略本步先记日志，不做自动重试）。

### 步骤 5：`store/ingress.ts` 事件入口（汇合点，前置 = 连接重写）

**做什么**

```ts
export function createIngress(opts: {
  access: AccessStore
  feed: Feed
  dispatch: (rec: FeedRecord) => void      // 下游（Signal 生成 / 会话路由）的挂点，本步只保证调用顺序
  selfUin: string                          // 机器人号：硬过滤自发消息
}): { onEvent(ev: OnebotEvent): void }
```

处理顺序（设计 §3.5，一行不许改）：

```
解析 chatId → canRead? 否→return（不落盘不分发）
            → 硬过滤（自发 / bot / 空消息）
            → toFeedRecord(ev, chatId, null) → feed.append
            → dispatch(rec)
```

要点：

- **request 类事件只落盘不分发**：ingress 对 `request` 类直接写 feed（含原始 JSON 进 text 或附加字段）后 return，不调 `dispatch`——「同意/拒绝只能由主人触发」在入口处硬件保证；
- `markRecalled` 的触发也在这里：收到 notice 撤回事件 → `feed.markRecalled(chatId, mid)`；
- 装配（host.ts）：`ctx.effect(cleanup)` 里调 `feed.close()`，卸载即 flush——**不挂 `process.on('exit')`**，插件生命周期归宿主管；
- 连接层（另一个工作流重写）只负责把 WS/HTTP 事件回调到 `onEvent`，并在「连接就绪 + 登录号核对通过」时通知装配层触发 restart 回补、重连成功时触发 reconnect 回补。

**验收标准**

1. 未授权群/私聊发 100 条：feed 0 行、`dispatch` 0 次、数据目录磁盘体积无增长；
2. 授权会话正常落盘且 `dispatch` 每条一次；自发消息（`uid === selfUin`）被硬过滤；
3. request 类事件（好友申请）落盘但 `dispatch` 不被调用；
4. 撤回 notice 到达后 `read` 中该 mid 的行 `recalled: true`；
5. 假事件流回放（录制 100 条混合事件）全量入库，与回放输入逐条对账；
6. 集成链路冒烟：假网关推事件 → ingress → feed 落盘 →（重启进程）→ feed 重放幂等索引重建成功。

### 步骤 6：消费边界（读取面，对接 Signal 前的最后一层）

**做什么**

- `feed.read` 已提供 `src / bf` 标注，本步在 `store/context.ts` 补一个面向下游的薄封装：

```ts
export function readContext(feed: Feed, access: AccessStore, chatId: string, opts?): FeedRecord[]
// canRead(chatId) 为 false → 返回 []（撤销读后消费链全部跳过，每次现查热表）

export function isFreshDirected(rec: FeedRecord, now: number): boolean
// backfill 来的 directed 信号：at 距 now ≤ 10 分钟才算「新鲜」，否则只进上下文不开会话
```

- `validUntil` 过滤不在本层做（那是 Signal 生成的事，对接分步实现方案第 1 步），本层只保证数据面干净。

**验收标准**

1. 撤销读后 `readContext` 返回空数组，且 access.json 里 `revokedReadAt` 有值可解释停用区间；
2. `isFreshDirected`：backfill 中 at 在 10 分钟内的 directed 记录返回 true，11 分钟前返回 false；live 记录恒 true；
3. 表驱动测试「停机期间过期饭局 → 下游不提醒」的数据面前提：过期记录能被识别（下游过滤逻辑的下一条单测在 Signal 步骤补）。

### 步骤 7：面板与路由

**做什么**

- `host/routes.ts` 新增（HTTP 语义，不做业务判断，沿用现有风格）：

| 路由 | 方法 | 语义 |
|---|---|---|
| `/luma/api/access` | GET | 列出会话权限（含授予/撤销时刻） |
| `/luma/api/access/:chatId` | PUT | 改读/写开关 |
| `/luma/api/backfill` | GET | 回补进度（内存态，轮询） |
| `/luma/api/gaps` | GET | 缺口列表 |
| `/luma/api/feed/:chatId` | DELETE | 按会话清除（二次确认由前端做，audit 后端记） |

- 装配层把 `grantRead` 的 `changed:true` 接到 backfill 队列，进度回调挂到路由可读的状态上；
- 落地时新增 `store/runtime.ts`（`createFeedRuntime`）承担这层装配：`setAccess` 统一改权限并在首次开读时入队回补，`backfillState()` 给 `/backfill` 提供「正在同步 / 排队数 / 上次完成」快照，`removeChat()` 把 feed 行、游标、缺口一起删并写 audit；
- 为清除补三个 store 方法：`feed.removeChat`（重写日分片剔除行，先写临时文件再改名）、`cursors.remove`、`gaps.clear`；
- 新增 `store/audit.ts`：`audit.jsonl` append-only，写入前过 `redact`；
- 面板新增「会话权限」模块页（`src/client/panels/access.tsx`）：读写开关、回补进度条（「正在同步历史：123/500」）、缺口查看、按会话清除（输入会话 id 二次确认）。

**验收标准**

1. 面板给新群开读权限：access.json 更新、回补启动、进度可见、完成后游标写入（端到端假网关联调用例）；
2. 关读权限后 1 秒内（无重启）假网关再推消息不入库；
3. DELETE 清除后：日分片中无该会话行、游标与缺口一并删、audit 里有一条「清除动作本身」的留痕；
4. 未过二次确认的 DELETE 直接调 API 也执行——但 audit 有记录（前端确认是体验，后端留痕是底线）；
5. 面板操作全程日志无明文敏感内容（沿用 redact 约定）。

---

## 五、测试策略

| 测试文件 | 性质 | 假件 |
|---|---|---|
| `access.test.mjs` | 纯逻辑 | 临时目录 + 注入 `now` |
| `feed.test.mjs` | 纯逻辑 | 临时目录 + 假时钟（跨天、保留期不真等） |
| `backfill.test.mjs` | 集成 | 假 history 网关（可配深度/翻页/抛错）+ 注入 sleep |
| `ingress.test.mjs` | 集成 | 录制事件流回放 |
| `panel.test.mjs` | 集成 | 假 webServer（只记录注册项）+ 假 history 网关 |

统一原则：

- **时间全部注入**：跨天、保留期清理、限速间隔、10 分钟新鲜度都用假时钟断言，任何用例不真 sleep 超过 1 秒；
- **假 history 网关**独立成一个可复用的测试工具（参照 `startFakeWebui` 的 state 可变风格），支持：指定总深度、按 seq 翻页、指定页抛错、限流模拟；
- `npm test` 聚合脚本扩到 10 个文件，CI 总时长控制在现有量级。

## 六、真机验证清单（一次性，做完关闭）

设计文档里标了「必须真机验证一次」的项，集中在 history 接口：

1. `get_group_msg_history` 的回溯深度上限（能翻多少页）；
2. 是否支持 `message_seq` 翻页（不支持则回补深度受单次返回条数限制，`limits` 默认值要下调）；
3. 是否有限流（有则 `requestIntervalMs` 上调）；
4. `get_friend_msg_history` 对非好友、对主人是否都可用；
5. 撤回 notice 事件里 `message_id` 与消息事件里 `message_id` 的口径是否一致（`markRecalled` 的匹配前提）。

验证结果只改配置默认值，不改结构。

## 七、风险与工程注意

| 风险 | 处理 |
|---|---|
| 幂等索引内存无上限 | 启动重放限最近 2 天；上线后按实测条数定 `Set` 上限，超限淘汰最旧（LRU 不必，按 chatId 前缀粗粒度淘汰即可） |
| flush 依赖宿主生命周期 | `ctx.effect(cleanup)` 是唯一 flush 挂点；DSH 强杀进程时丢 ≤ 200ms 缓冲，属可接受损失（坏行回退兜底） |
| 连接重写进度不确定 | 步骤 1～4 与其并行，步骤 5 是汇合点；ingress 用纯函数 + 注入 dispatch，连接层好了插上就跑 |
| 单实例假设 | feed 按单进程写设计，多实例会撞幂等索引——在代码注释与本文档声明假设，不做分布式 |
| 清除不可恢复 | DELETE 路由后端必写 audit；compaction 实现为「重写日分片剔除行」，先写新文件再改名，中断不产生半删状态 |

---

## 八、与设计文档验收的对应

设计 §九 的验收标准全部映射到本方案步骤：

| 设计验收项 | 本方案步骤 |
|---|---|
| 未授权 100 条 0 落盘 | 步骤 5-1 |
| 授予回补 500 条 + 能答「授权前聊了什么」 | 步骤 4-3 + 步骤 6（上下文含 backfill） |
| 关机 30 分钟缺口补齐、不丢不重 | 步骤 4-1/5 + 步骤 2-1（幂等） |
| 过期饭局不提醒 / 作业通知带标注 | 数据面在步骤 6，过滤在 Signal 步骤（分步实现方案第 1 步） |
| 撤销读：全链停用 | 步骤 6-1 |
| 撤销写：结构化拒绝 `gate:"writePerm"` | 投递层（分步实现方案第 2 步），本方案只保证 `canWrite` 现查可用 |
| 连跑一周无 OOM、无饥饿 | 步骤 2 幂等索引上限 + 步骤 4 串行限速；上线后观察项 |
