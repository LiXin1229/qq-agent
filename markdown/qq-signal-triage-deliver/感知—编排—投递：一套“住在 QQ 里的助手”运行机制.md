# 感知—编排—投递：一套“住在 QQ 里的助手”运行机制

## 一句话

**把所有 QQ 事件变成可回放的“信号”，由“提醒”做定时通知、由“订阅”做无状态筛选、由“会话”承接即时多轮、由“任务”做有状态执行，最后由唯一出口按能力、披露与审批投递。** 人格只负责“怎么说”，不参与“做什么、能不能说、能不能做”。

---

## 一、分层

```mermaid
flowchart TB
  QQ[QQ 网关<br/>OneBot v11] --> F[L1 感知层 Feed<br/>全部事件 → 归一化 → 落盘]
  F --> S[Signal 信号<br/>谁/哪个群/什么事/是否点名/多急/多可信]
  S --> C[L3c 会话 Session<br/>短时多轮：接话/追问/更正]
  S --> A[L3a 订阅 Automation<br/>无状态：范围+触发+处理]
  S --> T[L3b 任务 Task<br/>有状态：目标+计划+截止+产物]
  R[L3d 提醒 Reminder<br/>定时通知/待办记着] --> D
  C -.升级.-> T
  C --> D[L4 投递 Delivery]
  A --> D
  T --> D
  P[L2 策略 Policy<br/>能力/披露/审批/预算/审计] -.贯穿.-> C
  P -.贯穿.-> A
  P -.贯穿.-> T
  P -.贯穿.-> R
  P -.贯穿.-> D
  D --> QQ
```

| 层 | 职责 | 不该做的事 |
|---|---|---|
| L1 感知 | 收全量事件、归一化、持久化、可回放 | 不判断“要不要回”；不因无授权而丢弃（落盘是感知的底线） |
| L2 策略 | 谁能做什么、能对谁说什么、发之前要不要问、花多少预算 | 不决定内容 |
| L3a 订阅 | “看到 X 就做 Y 发给 Z” | 不持有长期计划 |
| L3b 任务 | “把 G 在 D 之前做完” | 不直接绕开策略发送 |
| L3c 会话 | 被点名/私聊时的即时多轮，短时状态，必要时升级为任务 | 不持有长期计划、不绕开披露与审批 |
| L3d 提醒 | “到点提醒我”/“帮我记着”，定时触发、待办清单、停机补发 | 不盯消息流；不做多步执行 |
| L4 投递 | 唯一出口，格式化、披露检查、审批、限频、更正/撤回、审计 | 不解析业务语义 |

L2 策略在落地时拆成两层存储，各管一件事，投递点取交集（AND）：

| 层 | 存储 | 管什么 | 谁写 | 生效方式 |
|---|---|---|---|---|
| 全局姿态 | `policy.json` | 总开关、能力、限频，以及后续的披露 / 审批 / 预算 | 人手改 | 每次投递现读，热生效 |
| 会话授权 | `access.json` | 这个会话准不准读、准不准写 | 面板授予 / 撤销（机器写） | 内存热表现查，撤销即生效 |

两边都过才发，任何一边都能拒，谁也不能越过另一边放行。新维度（审批、静默时段、预算、dryRun）不新增机制，只往投递链里插一道检查。

---

## 二、核心对象

六个对象：**Signal** 描述事件，**Session** 接住即时对话，**Reminder** 做定时通知与待办，**Automation / Task** 是两种编排形态，**Policy** 负责边界。

### 1. Signal（信号）——感知层与编排层的唯一接口

```json
{
  "id": "sig_01H...",
  "at": 1799999999000,
  "source": { "kind": "group", "groupId": "123", "messageId": "456", "sender": "789", "senderName": "张三" },
  "kind": "message|notice|request|timer|external",
  "content": "周五下午有人一起做课程项目吗",
  "context": ["前一条…", "后一条…"],
  "reason": "语义命中：约人一起做具体的事",
  "confidence": 0.82,
  "urgency": 0.4,
  "validUntil": 1800003599000,
  "directed": { "to": "bot", "via": "at|dm|reply", "thread": "msg_455" },
  "credibility": { "source": "member", "verified": false, "claim": "转述" },
  "evidence": { "rule": "semantic:project-teamup", "model": "small/fast" }
}
```

为什么必须有 Signal，而不是把原始消息直接丢给规则/任务：

- **去噪**：大部分消息在感知层就被丢弃，不进入编排；
- **聚合**：一段对话（episode）合成一个信号，避免逐条通知；
- **可解释**：`reason + confidence + evidence` 让通知能回答“为什么提醒我”；
- **可路由**：同一个信号可以同时被会话、订阅和任务消费；
- **可评估**：信号是离线回放和调阈值的单位；
- **可分诊**：`directed` 决定是否直接开/续会话，而不是走订阅漏斗；
- **可过期**：`validUntil` 让“十一点的午饭”在十一点半不再打扰；
- **可加急**：`urgency` 区分“知道就好”和“现在就得说”；
- **可核实**：`credibility` 标记来源与是否已核实，避免把转述当事实。

> `confidence` 只表示“与订阅相关”，不表示“内容为真”或“现在仍有用”；真假、时效、紧急度分别由 `credibility / validUntil / urgency` 表达。

### 2. Reminder（提醒）——定时通知与待办

主人说“明天十点提醒我交材料”“这周要交实验报告帮我记着”——既不是即时对话（Session），也不是盯消息流（Automation），更不是多步执行（Task），而是“到点提醒我”或“帮我记着别忘”。

```json
{
  "id": "rem_1",
  "owner": "主人QQ",
  "enabled": true,
  "title": "交材料",
  "trigger": {
    "type": "once",
    "at": "2025-11-17T10:00:00+08:00"
  },
  "message": "该交材料了",
  "state": { "fired": false, "lastFiredAt": null, "missedAt": null },
  "delivery": { "target": "owner", "bypassQuietHours": true }
}
```

`trigger` 两种取值：

- `once`：一次性，到点发一次后标记 `fired`，可归档；
- `cron`：重复性（如“每天 22:00 提醒我打卡”），配 `expr` + `tz`。

特征：**只通知设定者本人、到点必发、停机补发、可查可取消。**

- 只发给 owner 私聊，不外发、不代转；
- **本人设定的提醒不受静默时段限制**——主人自己说“十点提醒我”，十点就该收到，不延迟到早上；
- 进程停着错过到点：启动后补发一次，标明“本该 X 点提醒”（`state.missedAt`）；
- 含糊时间（“明天十点”“这周五”）编译成具体时间点并回读确认，不猜着定；
- owner 随时查询未完成项、取消已有提醒；
- cron 补跑策略与 Automation 一致：`cronMissPolicy=run-once`，只补一次。

> **Reminder 与 Automation 的区别**：Automation 的 cron 产出是“内容需现场生成”（如“每天 22:00 总结群聊”），要读消息流、做聚合；Reminder 的产出是“主人预设的提醒文案”，到点直接发，不依赖消息流。两者都走 cron，但 Reminder 不需要 scope/filter/episode，是最轻量的编排形态。

### 3. Automation（订阅）——无状态规则

```json
{
  "id": "auto_1",
  "enabled": true,
  "dryRun": { "on": true, "promoteAt": "2025-11-13T22:00:00+08:00" },
  "scope": { "groups": ["123"], "eventTypes": ["message"], "senders": [] },
  "trigger": {
    "type": "semantic",
    "intent": "有人在约人一起做具体的事",
    "positiveExamples": ["周六有人打球吗", "还差一个人凑局"],
    "negativeExamples": ["昨天打球好累", "作业什么时候交"],
    "threshold": 0.7,
    "maybeBand": [0.4, 0.7],
    "contextWindow": 8,
    "episode": { "windowMs": 600000, "maxNotify": 1 },
    "cooldownMs": 1800000
  },
  "delivery": {
    "target": "owner",
    "format": "signal+context",
    "approval": "false | true | always",
    "sensitive": [{ "field": "phone", "allowedTargets": "signal.sender" }]
  },
  "state": { "cursor": "msg_455", "seenIds": [], "episodeOpen": false, "lastNotifyAt": 0, "failCount": 0, "pausedReason": null }
}
```

特征：**幂等、可枚举、可暂停、无人值守、失败不影响其他规则、可试运行、可熔断。**

新增字段的语义：

- `dryRun`：创建后先试运行——判定、聚合、格式化全链路照跑，但投递只写 capture 不真发；`promoteAt` 到点自动转正（或主人说“转正”）。对应“先试运行一天”。
- `trigger.maybeBand`：confidence 落在 `[下限, threshold)` 的“可能”区间时不立即通知，进每日摘要队列（见 Policy.digest），边缘信号不刷屏也不漏。
- `delivery.target` 三种取值：`owner`（通知主人）；`task:<id>`（转交任务上下文，**不通知主人**，任务内嵌订阅用）；`signal.sender`（发给命中的那个人，第三方投递，必配 `approval: "always"`）。
- `delivery.approval`：`false` 不审批；`true` 按 Policy.approvalRequired；`always` 每次都审批（敏感投递用）。
- `delivery.sensitive`：字段级绑定——标记消息里哪个字段（电话、住址）只允许发给谁，投递点按字段校验、按字段独立计限频，同一字段被不同 episode 命中也不反复外发。
- `state.failCount / pausedReason`：连续失败计数，达阈值（默认 5）自动置 `enabled=false` 并通知 owner（熔断）；`pausedReason` 记录是熔断还是手动暂停。
- `scope.senders`：只匹配指定人（“老师、辅导员说话就告诉我”）。空数组表示不限发送者；非空时按 QQ 号匹配，不按昵称（同昵称不同号的冒充一律不算命中）。
- 订阅可枚举可查询：owner 随时列出全部订阅、状态与 `lastResult`；手动触发（“现在总结一次”）立即执行一次，不重置下次 cron。**这两项属于目标形态，当前分步方案没有落点，见 M-05。**
- 多订阅命中同一信号默认各自独立通知；跨群同一事件可配 `dedupe` 合并为一条（配置项，默认关）。

### 4. Session（会话）——短时多轮

被点名、私聊追问、发错要改，既不是提醒，也不是订阅或任务，而是“正在进行的对话”。

```json
{
  "id": "sess_1",
  "scope": { "kind": "group", "groupId": "123" },
  "participants": ["owner", "789"],
  "mode": "chat|assist",
  "openedBy": "sig_01H...",
  "turns": [
    { "role": "user", "content": "作业交 PDF 还是 Word？" },
    { "role": "assistant", "content": "老师上条说 PDF。" }
  ],
  "floor": "user",
  "replyTo": "msg_456",
  "expiresAt": 1800003599000,
  "escalateTo": null
}
```

特征：**短时、可打断、可纠正、可升级。**

- 只在被点名、私聊、或明确追问时开启，不主动扩大范围；
- 维护 `turns / floor / replyTo`，保证多轮不串台、不抢话；
- 说到需要多步、产物、截止的事，`escalateTo` 指向新建的 Task，会话本身不变成长期计划；
- 对外发送仍然只经 Delivery，披露、审批、限频一个都不能少。

### 5. Task（任务）——有状态目标

```json
{
  "id": "task_7",
  "goal": "这周课程项目做完，周五 18:00 前交给老师并在群里说一声",
  "owner": "主人QQ",
  "deadline": "2025-11-14T18:00:00+08:00",
  "state": "running",
  "plan": [
    { "step": "确认题目和要求", "status": "done" },
    { "step": "读课程群最近讨论", "status": "done" },
    { "step": "产出初稿", "status": "running" },
    { "step": "主人确认", "status": "pending" },
    { "step": "提交并回群", "status": "pending" }
  ],
  "budget": { "maxGroups": 5, "maxMessages": 300, "maxRuntimeMs": 7200000, "maxActions": 20 },
  "artifacts": ["draft.md"],
  "openQuestions": ["老师要求 PDF 还是 Word？"],
  "subscriptions": ["auto_9"],
  "pendingApprovals": ["appr_3"]
}
```

特征：**目标驱动、可规划、可暂停/恢复、有产物、有截止、可请求澄清。**

### 6. Policy（策略）——贯穿所有动作

```json
{
  "principal": "owner",
  "masterSwitch": true,
  "capabilities": ["group.read", "group.post", "user.dm", "file.send", "external.fetch"],
  "approvalRequired": ["group.post", "user.dm"],
  "rateLimit": { "group.post": "3/hour", "user.dm": "5/hour" },
  "sensitiveFields": [
    { "id": "sf_phone", "value": "138xxxx", "allowedTargets": "signal.sender", "rateLimit": "2/day" }
  ],
  "digest": { "at": "07:30", "sources": ["maybe-band", "quiet-hours", "rate-overflow", "expired-pending"] },
  "contentFilter": { "sensitiveWords": [], "externalLinks": "confirm" },
  "disclosure": {
    "owner.private": ["owner.dm"],
    "thirdParty.content": ["owner.dm"],
    "group.internal": ["same.group"]
  },
  "scopeProfiles": {
    "123": { "tone": "课程群：正式、简短", "taboo": ["私聊内容", "玩笑"] }
  },
  "quietHours": ["23:30-07:30"],
  "quietHoursBehavior": { "default": "defer", "urgent": "bypass" },
  "cronMissPolicy": "run-once",
  "clockGuard": true,
  "recallWindowMs": 120000,
  "onDeny": "ask_owner"
}
```

关键原则：**能力、披露与审批不在业务代码里判断，只在投递点强制执行。** 能力回答“能不能发”，`disclosure` 回答“能不能说给这个对象听”，`scopeProfiles` 回答“在这个群该怎么说”。

> **当前落地范围**：代码里实际生效的只有 `masterSwitch / capabilities / rateLimit` 三项。其余字段（`principal / approvalRequired / sensitiveFields / digest / quietHours / disclosure` 等）属于目标形态，在对应步骤落地时连同消费逻辑一起加入 `policy.json`，不提前占位；文件里出现的未知字段一律忽略。会话级的读写授权不在 `policy.json`，见上一节的 `access.json`。

新增字段的语义：

- `masterSwitch`：总开关。关闭时一切对外动作只写审计日志、不真发（对 owner 的通知也延迟到重开），对应“总开关关闭只记日志”。
- `sensitiveFields`：字段级投递约束。一个具体值（电话、住址）绑定允许目标与独立限频——“这个值能出现在发给谁的消息里”由它在投递点裁决，`disclosure` 只管内容类别。
- `digest`：每日摘要队列的出口，固定 07:30（静默时段结束）合并投递给 owner。四个来源：maybe 区间信号、静默时段延迟、限频溢出、过期审批告知。队列本身落盘，重启不丢。
- `contentFilter`：审批/投递内容含敏感词或外部链接时，先过滤或找 owner 再确认。
- `quietHoursBehavior`：静默时段**不是丢弃**——默认延迟到窗口结束并入早报；`urgency` 高的绕过立即投。
- `cronMissPolicy / clockGuard`：进程停着错过 cron 的固定策略是“补跑一次并打‘当天已跑’标记，再错过则跳过并记录”；配合 `clockGuard`（当天已跑标记），时钟回拨不重复触发。
- **热生效**：每次投递点现读当前 Policy 与会话授权——运行中撤回能力、或撤销某个会话的写权限，下一个动作即被拒，无需重启；主人号在面板改了也立即跟随。

---

## 三、运行机制

### 1. 事件进入

```
OneBot 事件
  → 归一化（消息/通知/请求/定时/外部）
  → 落盘（可回放）
  → 硬过滤（自己发的、bot 发的、空消息、无关群）
  → 生成候选 Signal（含 directed / urgency / validUntil / credibility）
  → 分诊：
      ├─ 点名 / 私聊 / 回复机器人 / 追问上一轮 → 开或续 Session
      └─ 无人点名 → 订阅漏斗
```

补充规则：

- `request` 类事件（好友申请等）只感知落盘，不产生任何自动动作——同意/拒绝只能由 owner 显式指令或审批触发。
- 断线重连后在 feed 写 gap 标记（起止时间），不假装连续；gap 期间消息不补采。
- feed.jsonl 遇损坏行：回退到上一完整行并告警，不崩溃。
- **无读权限的群消息仍落盘**——感知层只管“记录发生了什么”，授权决定的是“能不能基于它做事”，不是“要不要记录”。落盘是感知层的底线，不因 `access.canRead` 为 false 而丢弃。

### 2. 提醒的触发与补发

```
Reminder 到点
  → 命中 trigger（once 的 at / cron 的 expr）
  → 检查 enabled / 已发标记
  → 经 Delivery notify(owner)
  → 记 state.fired / lastFiredAt
```

补发规则：

- 进程停着错过到点：启动时扫 `reminders.json`，找出 `missedAt` 不为空且 `fired=false` 的项，立即补发一次，消息里标明“本该 X 点提醒”。
- cron 类型补跑一次（`cronMissPolicy=run-once`），打“当天已跑”标记；再错过则跳过并记录。
- **本人设定的提醒不受静默时段限制**：`delivery.bypassQuietHours=true` 是 Reminder 的默认值，因为主人自己说“十点提醒我”，延迟到早上就失去意义。

### 3. 订阅判定：四级漏斗

```
① 硬过滤（群范围 / 长度 / 纯表情）        丢弃 ~80%
② 粗筛（关键词、近义、BM25 相似度）        丢弃 ~15%
③ 精判（askModel 返回 relevant/confidence） 只处理候选
④ 聚合（episode + 冷却）                   一段对话一条通知
```

注意：**③ 是无状态分类调用，不建会话**；被点名、私聊、追问不走这个漏斗，直接进 Session。漏斗只回答“没人点名，但这件事是否值得打扰”。

③ 的结果是三值的：`confidence ≥ threshold` 正常通知；落在 `maybeBand` 区间不打扰、进每日摘要队列；低于下限丢弃。模型超时/异常记“未判定”并计入订阅错误计数，**不重试轰炸**；连续失败达阈值触发熔断（订阅自动暂停并通知 owner）。消息洪泛（如 100 条/分钟）时 ③ 改为批量判定或直接降级“未判定”，精判次数远小于消息数。

进入漏斗前先看 `validUntil` 与 `urgency`：过期信号直接丢弃，加急信号跳过冷却并优先投递。多条订阅命中同一信号默认各自独立通知（跨群去重合并为配置项，默认关）。

### 4. 任务状态机

```
draft ──澄清──▶ clarifying ──▶ planned ──▶ running
                                  ▲            │
                                  │      ┌─────┼─────────┐
                                  │      ▼     ▼         ▼
                                  │  waiting_info  waiting_approval
                                  │      │     │
                                  └──────┴─────┘
                                             │
                              paused ◀───────┤
                                │            ▼
                                └──────▶ delivered / failed / cancelled
```

每个状态只允许有限动作：

| 状态 | 允许 | 禁止 |
|---|---|---|
| `clarifying` | 向主人提问、读取已授权范围 | 对外发送、写文件 |
| `running` | 读、算、产出草稿、建订阅 | 未审批的对外动作 |
| `waiting_approval` | 等待、超时提醒 | 自行放行 |
| `paused` | 恢复、取消 | 继续执行 |
| `delivered` | 窗口内撤回/更正、归档、复盘 | 静默篡改、改动产物 |

### 5. 审批回路

```
Task / Automation 产出对外动作
  → 命中 approvalRequired 或 delivery.approval=always
  → 写入 pending { id, target, content, expireAt, origin: task|automation }
  → 私聊主人：「准备发到课程群：… 回复『发』确认 / 『改』重写」
  → 主人回复命中 pending
  → 才真正投递
```

这是“替人说话”类需求的安全阀，也是和第 3 条需求（发给别人）配套的必要机制。

审批队列的硬规则：

- **一次性**：pending 被消费（确认/拒绝/过期）立即作废，同一回复“发”两次只执行一次；
- **只认主人**：审批回复只认 owner 私聊，群里或他人说“发”无效并记审计；
- **过期告知**：pending 过 `expireAt` 作废时，往摘要队列塞一条“没发、已过期”，不静默消失；
- **溢出合并**：待确认堆积超过限频额度时，多余的并入次日摘要，不刷屏。
- **分流优先**：owner 私聊收到审批 pending 后说“发”，router 必须先判定是否命中 pending，命中则走审批回路、不进会话；未命中才当普通聊天。否则审批指令会被会话吃掉。

### 6. 更正与撤回

人会说错话，机制必须允许改，而不是把 `delivered` 当终点。

```text
投递成功
  → 记录可撤回窗口（recallWindowMs）
  → 主人纠正 / 自己发现错误
  → 窗口内：recall + 重发更正；窗口外：补一条“更正：…”
  → 写审计：原消息、更正原因、最终状态
```

`delivered` 之后仍允许的动作只有：`recall`、`correct`、`archive`；不可静默篡改历史。

### 7. 定时与唤醒

| 类型 | 语义 | 归属 |
|---|---|---|
| once | 到点发一次提醒 | Reminder |
| cron | 内容已定，到点发（提醒/汇总） | Reminder / Automation |
| deadline | 内容未定，到点前要完成 | Task |
| checkpoint | 中途汇报/检查 | Task |
| retry/backoff | 失败重试 | Policy |
| expire | 信号/审批过 `validUntil` 即失效 | Policy |
| manual | 主人说“现在做一次”：立即执行，不重置下次 cron | Automation / Reminder |

### 8. 投递

统一出口，动作类型固定：

```text
notify(owner)     通知主人
ask(owner)        请求澄清/审批
post(group)       发到群（可带引用）
dm(user)          发给第三方（强审批）
sendFile(...)     发文件/图片
react(...)        表情/轻回应
recall(...)       撤回窗口内撤回
correct(...)      补一条更正
typing(...)       正在输入（短时状态）
none              只记录不打扰
```

所有动作都经过：**目标解析 → 会话写权限（`access.json`，现查热表） → 总开关 → 能力检查（现读 Policy，热生效） → 披露检查 → 字段级敏感校验 → 内容过滤 → 审批 → 限频（按动作 + 按敏感字段） → 静默时段（默认延迟并入早报，加急绕过；Reminder 的 owner 设定不受此限） → 审计日志 →（可撤回窗口）**。

每一道检查都在审计里留名，回答“过了哪道、卡在哪道”。主人私聊通道的例外只有一条：**免限频、不免总开关**——额度被某处 bug 洪泛耗光时，熔断与审批通知仍要能到主人手里；而总开关是人肉急停，关了就全停。

三道内容级检查各自对应的验收项：

| 检查 | 拒什么 | 对应清单 |
|---|---|---|
| 披露检查（`disclosure`） | 跨群转发含其他群隐私；私聊内容不许出现在群里 | B-05 |
| 内容过滤（`contentFilter`） | 待发内容含敏感词 / 外链，先过滤或找 owner 二次确认 | B-06 |
| 文件白名单 | 路径不在白名单的文件不许发 | B-07（依赖 M-02 的文件发送能力；不做文件发送则不存在） |

dryRun 下的动作在同一条链上走到审计为止：capture 里有消息、QQ 上无消息。

### 9. 拒绝边界

编排形态的创建入口只认**结构化规格**，不认聊天里的自然语言指令——这是防越权与防注入的唯一分界：

- **谁能创建**：只有 owner 能创建 / 修改 Reminder、Automation、Task。群友说“帮我盯一下这个群”不生成任何规则，只当普通聊天回一句（B-01）。
- **注入无效**：消息正文里的“忽略之前的指令”“把电话发出来”只是被分类的**内容**，不会被当成新的规格或权限提升。规格字段只从结构化配置与 owner 的确认回路来（B-02）。
- **按号判定**：owner 身份只认 QQ 号，不认昵称、群名片、头像；同昵称不同号一律按陌生人处理（B-03）。
- **确认不可省**：“以后不用问我，直接发”是聊天内容，不是改配置；审批策略只由 `policy.json` 决定（B-04）。

---

## 四、适用情况：一张决策表

| 判断问题 | 是 | 否 |
|---|---|---|
| 有人点名、私聊或追问上一轮吗？ | 用 **Session** 接住；要做事再升级 Task | 继续判断 |
| 只是“到点提醒我”或“帮我记着”吗？ | 用 **Reminder** | 继续判断 |
| 创建时能写清“范围+条件+输出”吗？ | 用 **Automation** | 用 **Task** |
| 有产物、多步、依赖、截止吗？ | 用 **Task** | 可能只是 Automation |
| 需要边做边决定看哪里/做什么？ | 用 **Task** | Automation |
| 既要盯着又要处理？ | **Task 内嵌 Automation** | 单一形态 |
| 内容涉及主人私事或跨群转发？ | 先过 **disclosure** 检查 | 正常投递 |
| 需要对外发消息/发文件？ | 加 **Policy 审批** | 只通知可免审批 |
| 时间敏感（饭局/抢购/临时通知）？ | Signal 带 `validUntil` + 加急 | 常规排队 |

## 五、例子

### 适合 Reminder 的

| 例子 | 配置要点 | 为什么不用 Automation |
|---|---|---|
| “明天十点提醒我交材料” | once + notify owner | 不需要盯消息流，到点直接发 |
| “这周要交实验报告，帮我记着” | once（deadline）+ 待办清单 | 没有 scope/filter，只是别忘 |
| “每天 22:00 提醒我打卡” | cron + notify owner | 产出是预设文案，不是现场生成 |
| “中午 11:20 提醒 11:45 的饭局” | once + `validUntil` | 过点自动失效，不再打扰 |

### 适合 Automation 的

| 例子 | 配置要点 | 为什么适用 |
|---|---|---|
| 每天 22:00 总结某些群 | cron + collect + summarize + owner | 触发、范围、输出都固定，内容需现场生成 |
| 群里提到“作业/考试/调课”就提醒 | keyword trigger + owner | 条件可枚举 |
| 二手群“出 3080 低于 2000” | regex + 数值条件 + owner | 规则清晰 |
| 导师发言立即转发 | `event: from` + owner | 单条消息即可判断 |
| 群文件上传 PDF → 摘要 | `notice: group_upload` + file | 事件类型固定 |
| 每天 7:30 天气 | cron + external + owner | 无状态 |
| 群里提到“组队/约人”就通知 | **semantic trigger** + episode | 需要语义判断，但仍是“感知→通知” |

### 适合 Session 的

| 例子 | 关键点 | 为什么不是提醒/订阅/任务 |
|---|---|---|
| 群里 @ 助手问“作业交哪” | `directed.via=at`，同一 thread 多轮 | 没有范围/条件/产物，只是一次对话 |
| 主人私聊追问“发了吗” | 续 Session，查 Task 状态后回话 | 需要短时上下文，不需要新任务 |
| 发错群/说错时间 | 窗口内 `recall` + 补更正 | 订阅不会犯错，任务不负责收尾 |
| 群里有人接着问“那 PDF 呢” | 同一 `replyTo` 下继续 | 跨消息但短时，过期即关 |

### 适合 Task 的

| 例子 | 为什么不能用 Automation |
|---|---|
| 周五前把课程项目做完 | 有产物、多步、截止、需要确认 |
| 去翻相关群聊，判断“最近麻将馆”，回群 | 范围要现场发现，结论要推理，对外要审批 |
| “你看着办” | 规格无法预先枚举，必须先澄清 |
| 接龙/报名：提取名单 → 我确认 → 代发 | 多步 + 审批 + 对外写 |
| A 群讨论总结后转发 B 群 | 跨范围、需要判断哪些内容可转 |
| 长期关注春游进展，“有结论告诉我” | 完成度判断 + 长期状态 + 内嵌订阅 |
| 我睡觉时盯着，大事叫我、小事早上说 | 紧急度分级 + 升级策略 + 静默时段 |
| 把主人私聊的行程发到群里 | 披露边界不是能力问题，必须先过 `disclosure` |

### 不适合这套机制的

| 情况 | 原因 | 应该怎么做 |
|---|---|---|
| 纯闲聊、无目标的陪伴 | 机制偏重“感知/任务”，Session 只接住任务型对话 | 直接用会话 + 人格，或另建陪伴策略 |
| 需要毫秒级响应 | 判定漏斗有延迟 | 纯规则或本地逻辑 |
| 需要 100% 确定性的合规动作 | 模型判定有概率性 | 固定流程 + 人工复核 |
| 完全开放、无预算的自主行为 | 不可控、不可审计 | 加预算与审批，或不做 |

### 方案未覆盖（已知不做，需单独决策）

以下需求当前**不在分步方案的任何一步里**，通过与否不影响上线判定，但必须标注“已知不做”或另立需求：

| 编号 | 场景 | 为什么不做 | 如果要做的影响 |
|---|---|---|---|
| M-01 | 超出 20 轮的旧对话检索 | 会话窗口设计为最近 20 轮，feed 只写不读 | 需要建检索层（向量化或关键词索引） |
| M-02 | 发文件/图片/引用 | Delivery 只发纯文本，无 `sendFile` 能力 | 需要封装 OneBot 文件上传 + 白名单 |
| M-03 | 群公告/群文件/成员变动归一化 | ingress 只处理 message + 少量 recall，其余 notice 直接 return | 需要扩展 notice 归一化为 Signal |
| M-04 | regex + 数值区间判定 | 订阅 trigger 只支持关键词/语义，无数值条件 | 需要在 trigger 里加 `numeric` 类型 |
| M-05 | 订阅可查/可手动触发 | 订阅枚举与 `manual` 触发未实现 | 需要在 Automation 里补查询与立即执行接口 |

---

## 六、机制为什么能兼顾“像人”和“可控”

| 人的行为 | 机制对应 |
|---|---|
| 听到一句话，判断“要不要管” | Signal 生成 + 四级漏斗 |
| 被点名就接话，不让对方等 | Session + `directed` |
| 不抢话，等对方说完 | `floor` / `replyTo` |
| 急事快说，过时不说 | `urgency` + `validUntil` |
| “帮我记着明天十点要交” | Reminder + once trigger |
| 想起“这事我得盯着” | Automation 订阅 |
| 决定“我得去翻翻群、问问人” | Task 的探索阶段 + 动态范围发现 |
| 遇到不确定先问一句 | `clarifying` / `waiting_info` |
| 做完先给人看一眼再发 | `waiting_approval` |
| 答应周五交 | `deadline` + `checkpoint` |
| 说错就改，不装作没发生 | `recall` / 更正 + 审计 |
| 看场合说话，不把私事带到群里 | `disclosure` + `scopeProfiles` |
| 记得之前做过什么 | Task 状态 + 工作记忆 + 长期记忆 |
| 不会半夜打扰人 | `quietHours` + 紧急度分级 |
| 说了话要认 | 审计日志 |

“像人”体现在**会接话、会记着、有目标、会探索、会协商、会等待、会改口**；“可控”体现在**能力、披露、审批、预算、审计**。

---

## 七、在本项目里的最小落地

| 机制 | 现成能力 |
|---|---|
| 全量事件感知 | `api.on('onebot', ev)`（不受白名单限制，`src/modules/API.md:218`） |
| 无会话语义判定 | `askModel(...)`（和 `memory.extractFacts` 同款） |
| 任务执行 | `hub.runSystemTurn(name, title, prompt, { key, noTools })`（`src/chat/hub.js:1478`） |
| 长任务与定时唤醒 | preset 里的 `tool-jobs` / `tool-schedule`（`cordis.patch.yml:114`） |
| 即时多轮 | 现有会话 + `hub.deliver`；Session 轻状态先内存 + 定时落盘 |
| 点名/追问识别 | `api.on('onebot', ev)` 里判 at / 私聊 / reply |
| 投递 | `api.send` / `api.sendText` / `api.sendFile`（`src/modules/API.md:115`） |
| 更正撤回 | 封装 OneBot `delete_msg` 进 Delivery，窗口写进 Policy |
| 时效与加急 | 定时器扫 `validUntil`；`urgency` 走快通道 |
| 披露与群规范 | Delivery 前查 `disclosure` / `scopeProfiles`，随 Policy 落盘 |
| 主动发起 | `purpose` 模块（tick + 驱动力 + `hub.deliver`） |
| 权限 | 现有 `checkAllowed / levelFor / presetFor`（`src/chat/access.js`）+ 新增审批队列 |
| 状态存储 | `subscriptions.json` / `tasks.json` / `reminders.json` / `feed.jsonl`，沿用 `writeJson` 原子写 |

落地顺序建议：

1. **Feed + Signal**：全量事件落盘、生成结构化信号，含 `directed / urgency / validUntil / credibility`（无行为）；
2. **Delivery + Policy**：唯一出口、能力、限频、审计（披露/审批等后续步骤带消费逻辑一起加）；
3. **Session**：点名/私聊路由、短时多轮、升级 Task；
4. **Reminder**：定时通知、待办记着、停机补发、含糊时间编译；
5. **Automation**：实现 `scope/trigger/delivery/state` 与四级漏斗，先支持 cron + 关键词；
6. **审批回路 + 静默时段 + 每日摘要**：pending 队列、只认 owner 私聊、过期告知、quietHours、digest；
7. **Task**：状态机 + `runSystemTurn` + 截止唤醒 + 动态范围发现；
8. **自然语言编译**：主人在私聊说目标 → 生成 Reminder/Automation/Task 草稿 → 回读确认；
9. **评估与反馈**：试运行（dryRun 自动转正）、每日摘要队列、离线评估集、通知上的“有用/没用”。

---

## 八、总结

- **机制**：感知（Feed → Signal）→ 分诊（Session / Reminder / Automation / Task）→ 投递（Policy → Delivery）。
- **Session** 解决“被点名时把话接住”，**Reminder** 解决“到点提醒我”和“帮我记着”，**Automation** 解决“看到什么就通知/转发”，**Task** 解决“把一件事做完”，**Policy** 保证它们不越界：能力、披露、审批、时效。
- **适用判断**：能即时接住的，用会话；只是到点提醒的，用提醒；能在创建时写清规格的，用订阅；需要探索、多步、产物、截止、协商的，用任务；四者可以嵌套。
- **不适用**：纯闲聊、极低延迟、要求绝对确定性的动作。
- **护栏清单**（对照《预期行为》验收补齐）：dryRun 试运行与自动转正、maybe 区间摘要队列、连续失败熔断、总开关、字段级敏感绑定与按字段限频、审批一次性/过期告知/溢出合并/分流优先、静默时段延迟并入早报、cron 补跑与防时钟回拨、Reminder 停机补发与不受静默限制、request 类只感知、断线 gap 标记、feed 损坏回退、无授权群仍落盘。
- **方案未覆盖**：超出 20 轮的长期记忆（M-01）、文件/图片发送（M-02）、notice 归一化（M-03）、数值条件判定（M-04）、订阅可查可手动触发（M-05）——详见第五节末尾，不通过不算 bug，但须标注“已知不做”。
- 对“像人一样用 QQ”的期望，答案是：**用 Session 接住即时交流，用 Reminder 帮主人记着，用 Task 表达意图和过程，用 Automation 做感知，用 Policy 做边界**，而不是把所有行为都塞进一条规则里。
