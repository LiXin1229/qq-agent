# 感知—编排—投递：一套“住在 QQ 里的助手”运行机制

## 一句话

**把所有 QQ 事件变成可回放的“信号”，由“订阅”做无状态筛选、由“任务”做有状态执行，最后由唯一出口按权限投递。** 人格只负责“怎么说”，不参与“做什么、能不能做”。

---

## 一、分层

```mermaid
flowchart TB
  QQ[QQ 网关<br/>OneBot v11] --> F[L1 感知层 Feed<br/>全部事件 → 归一化 → 落盘]
  F --> S[Signal 信号<br/>谁/哪个群/什么事/为什么相关/证据]
  S --> A[L3a 订阅 Automation<br/>无状态：范围+触发+处理]
  S --> T[L3b 任务 Task<br/>有状态：目标+计划+截止+产物]
  A --> D[L4 投递 Delivery]
  T --> D
  P[L2 策略 Policy<br/>能力/审批/预算/审计] -.贯穿.-> A
  P -.贯穿.-> T
  P -.贯穿.-> D
  D --> QQ
```

| 层 | 职责 | 不该做的事 |
|---|---|---|
| L1 感知 | 收全量事件、归一化、持久化、可回放 | 不判断“要不要回” |
| L2 策略 | 谁能做什么、发之前要不要问、花多少预算 | 不决定内容 |
| L3a 订阅 | “看到 X 就做 Y 发给 Z” | 不持有长期计划 |
| L3b 任务 | “把 G 在 D 之前做完” | 不直接绕开策略发送 |
| L4 投递 | 唯一出口，格式化、审批、限频、审计 | 不解析业务语义 |

---

## 二、核心对象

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
  "evidence": { "rule": "semantic:project-teamup", "model": "small/fast" }
}
```

为什么必须有 Signal，而不是把原始消息直接丢给规则/任务：

- **去噪**：大部分消息在感知层就被丢弃，不进入编排；
- **聚合**：一段对话（episode）合成一个信号，避免逐条通知；
- **可解释**：`reason + confidence + evidence` 让通知能回答“为什么提醒我”；
- **可路由**：同一个信号可以同时被“通知我”和“某个任务”消费；
- **可评估**：信号是离线回放和调阈值的单位。

### 2. Automation（订阅）——无状态规则

```json
{
  "id": "auto_1",
  "enabled": true,
  "scope": { "groups": ["123"], "eventTypes": ["message"] },
  "trigger": {
    "type": "semantic",
    "intent": "有人在约人一起做具体的事",
    "positiveExamples": ["周六有人打球吗", "还差一个人凑局"],
    "negativeExamples": ["昨天打球好累", "作业什么时候交"],
    "threshold": 0.7,
    "contextWindow": 8,
    "episode": { "windowMs": 600000, "maxNotify": 1 },
    "cooldownMs": 1800000
  },
  "delivery": { "target": "owner", "format": "signal+context", "approval": false },
  "state": { "cursor": "msg_455", "seenIds": [], "episodeOpen": false, "lastNotifyAt": 0 }
}
```

特征：**幂等、可枚举、可暂停、无人值守、失败不影响其他规则。**

### 3. Task（任务）——有状态目标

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

### 4. Policy（策略）——贯穿所有动作

```json
{
  "principal": "owner",
  "capabilities": ["group.read", "group.post", "user.dm", "file.send", "external.fetch"],
  "approvalRequired": ["group.post", "user.dm"],
  "rateLimit": { "group.post": "3/hour", "user.dm": "5/hour" },
  "quietHours": ["23:30-07:30"],
  "onDeny": "ask_owner"
}
```

关键原则：**能力与审批不在业务代码里判断，只在投递点强制执行。**

---

## 三、运行机制

### 1. 事件进入

```
OneBot 事件
  → 归一化（消息/通知/请求/定时/外部）
  → 落盘（可回放）
  → 硬过滤（自己发的、bot 发的、空消息、无关群）
  → 生成候选信号
```

### 2. 订阅判定：四级漏斗

```
① 硬过滤（群范围 / 长度 / 纯表情）        丢弃 ~80%
② 粗筛（关键词、近义、BM25 相似度）        丢弃 ~15%
③ 精判（askModel 返回 relevant/confidence） 只处理候选
④ 聚合（episode + 冷却）                   一段对话一条通知
```

注意：**③ 是无状态分类调用，不建会话**；只有需要“深入处理”时才交给 Task。

### 3. 任务状态机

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
| `delivered` | 归档、复盘 | 改动产物 |

### 4. 审批回路

```
Task 产出结果
  → 命中 approvalRequired
  → 写入 pending { id, target, content, expireAt }
  → 私聊主人：「准备发到课程群：… 回复『发』确认 / 『改』重写」
  → 主人回复命中 pending
  → 才真正投递
```

这是“替人说话”类需求的安全阀，也是和第 3 条需求（发给别人）配套的必要机制。

### 5. 定时与唤醒

| 类型 | 语义 | 归属 |
|---|---|---|
| cron | 内容已定，到点发 | Automation |
| deadline | 内容未定，到点前要完成 | Task |
| checkpoint | 中途汇报/检查 | Task |
| retry/backoff | 失败重试 | Policy |

### 6. 投递

统一出口，动作类型固定：

```text
notify(owner)     通知主人
ask(owner)        请求澄清/审批
post(group)       发到群（可带引用）
dm(user)          发给第三方（强审批）
sendFile(...)     发文件/图片
none              只记录不打扰
```

所有动作都经过：**目标解析 → 能力检查 → 审批 → 限频 → 静默时段 → 审计日志**。

---

## 四、适用情况：一张决策表

| 判断问题 | 是 | 否 |
|---|---|---|
| 创建时能写清“范围+条件+输出”吗？ | 用 **Automation** | 用 **Task** |
| 有产物、多步、依赖、截止吗？ | 用 **Task** | 可能只是 Automation |
| 需要边做边决定看哪里/做什么？ | 用 **Task** | Automation |
| 既要盯着又要处理？ | **Task 内嵌 Automation** | 单一形态 |
| 需要对外发消息/发文件？ | 加 **Policy 审批** | 只通知可免审批 |

## 五、例子

### 适合 Automation 的

| 例子 | 配置要点 | 为什么适用 |
|---|---|---|
| 每天 22:00 总结某些群 | cron + collect + summarize + owner | 触发、范围、输出都固定 |
| 群里提到“作业/考试/调课”就提醒 | keyword trigger + owner | 条件可枚举 |
| 二手群“出 3080 低于 2000” | regex + 数值条件 + owner | 规则清晰 |
| 导师发言立即转发 | `event: from` + owner | 单条消息即可判断 |
| 群文件上传 PDF → 摘要 | `notice: group_upload` + file | 事件类型固定 |
| 每天 7:30 天气 | cron + external + owner | 无状态 |
| 指定时间提醒我发消息 | cron + notify | 纯定时 |
| 群里提到“组队/约人”就通知 | **semantic trigger** + episode | 需要语义判断，但仍是“感知→通知” |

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

### 不适合这套机制的

| 情况 | 原因 | 应该怎么做 |
|---|---|---|
| 普通闲聊、即时应答 | 机制偏重“感知/任务”，聊天就是聊天 | 直接用会话 + 人格 |
| 需要毫秒级响应 | 判定漏斗有延迟 | 纯规则或本地逻辑 |
| 需要 100% 确定性的合规动作 | 模型判定有概率性 | 固定流程 + 人工复核 |
| 完全开放、无预算的自主行为 | 不可控、不可审计 | 加预算与审批，或不做 |

---

## 六、机制为什么能兼顾“像人”和“可控”

| 人的行为 | 机制对应 |
|---|---|
| 听到一句话，判断“要不要管” | Signal 生成 + 四级漏斗 |
| 想起“这事我得盯着” | Automation 订阅 |
| 决定“我得去翻翻群、问问人” | Task 的探索阶段 + 动态范围发现 |
| 遇到不确定先问一句 | `clarifying` / `waiting_info` |
| 做完先给人看一眼再发 | `waiting_approval` |
| 答应周五交 | `deadline` + `checkpoint` |
| 记得之前做过什么 | Task 状态 + 工作记忆 + 长期记忆 |
| 不会半夜打扰人 | `quietHours` + 紧急度分级 |
| 说了话要认 | 审计日志 |

“像人”体现在**有目标、会探索、会协商、会等待**；“可控”体现在**能力、审批、预算、审计**。

---

## 七、在本项目里的最小落地

| 机制 | 现成能力 |
|---|---|
| 全量事件感知 | `api.on('onebot', ev)`（不受白名单限制，`src/modules/API.md:218`） |
| 无会话语义判定 | `askModel(...)`（和 `memory.extractFacts` 同款） |
| 任务执行 | `hub.runSystemTurn(name, title, prompt, { key, noTools })`（`src/chat/hub.js:1478`） |
| 长任务与定时唤醒 | preset 里的 `tool-jobs` / `tool-schedule`（`cordis.patch.yml:114`） |
| 投递 | `api.send` / `api.sendText` / `api.sendFile`（`src/modules/API.md:115`） |
| 主动发起 | `purpose` 模块（tick + 驱动力 + `hub.deliver`） |
| 权限 | 现有 `checkAllowed / levelFor / presetFor`（`src/chat/access.js`）+ 新增审批队列 |
| 状态存储 | `subscriptions.json` / `tasks.json` / `feed.jsonl`，沿用 `writeJson` 原子写 |

落地顺序建议：

1. **Feed + Signal**：先把全量事件落盘、生成结构化信号（无行为）；
2. **Automation**：实现 `scope/trigger/delivery/state` 与四级漏斗，先支持 cron + 关键词；
3. **Delivery + Policy**：唯一出口、审批队列、限频、审计；
4. **Task**：状态机 + `runSystemTurn` + 截止唤醒 + 动态范围发现；
5. **自然语言编译**：主人在私聊说目标 → 生成 Automation/Task 草稿 → 回读确认；
6. **评估与反馈**：试运行、离线评估集、通知上的“有用/没用”。

---

## 八、总结

- **机制**：感知（Feed → Signal）→ 编排（Automation / Task）→ 投递（Policy → Delivery）。
- **Automation** 解决“看到什么就通知/转发”，**Task** 解决“把一件事做完”，**Policy** 保证两者都不越界。
- **适用判断**：能在创建时写清规格的，用订阅；需要探索、多步、产物、截止、协商的，用任务；两者可以嵌套。
- **不适用**：普通闲聊、极低延迟、要求绝对确定性的动作。
- 对“像人一样用 QQ”的期望，答案是：**用 Task 表达意图和过程，用 Automation 做感知，用 Policy 做边界**，而不是把所有行为都塞进一条规则里。