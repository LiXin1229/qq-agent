## 例子

- S1 master->agent: 测试群里有新消息就通知我
- S2 master->agent: 二胡音乐会观众群里要是有人找拼车去成都音乐厅就告诉我

- Q1 master->agent: 你可以看哪些群和人的消息
- Q2 master->agent: 看看测试群有没有作业消息
- Q3 master->agent: 看看测试群里有谁
- Q4 master->agent: 分析测试群2959919848的发言，判断是否有重要信息

- R1 master->agent: 明天下午提醒我去导员办公室
- R2 master->agent: 每天先整理一下下一天的天气情况，当我需要时告诉我天气情况，如果是雨天就在早上直接通知我

## 模型

Job 是一个长期任务的执行上下文，工具调用是 Job 的基本工作单元
通过多个的工具调用的组合来执行复杂的连续、定时任务以及实现特定行为

### 任务（Job）

```ts
/** 任务生命周期状态（机器可读，用于调度与面板展示） */
type JobState =
  /** 还不明确，待补充信息 */
  | 'needs_info'
  /** 正在执行 */
  | 'running'
  /** 执行成功 */
  | 'succeeded'
  /** 执行失败 */
  | 'failed'
  /** 已取消 */
  | 'cancelled'

interface Job {
  /** 任务id */
  id: string
  /** 任务名称 */
  name: string
  /** 任务描述 */
  description: string
  /** 当前情况摘要（给AI提供参考的文本，任务进度变化后实时更新） */
  abstract: string
  /** 当前状态 */
  state: JobState
  /** 工具执行数组 */
  toolExecutionResults: ToolExecutionResult[]
}

interface ToolExecutionResult {
  toolName: string
  toolDescription: string
  params: any
  returns: any
}
```

### 任务的创建

工具调用是 Job 唯一的创建入口：AI 判断当前消息需要长期推进时，调用 `job` 工具新建并拿到 id，再用 `subscription` / `scheduler` / `ask` 挂到该 Job 上。

1. **本轮当前 Job**：`job` 新建成功后，插件把本轮上下文的当前 Job 指向该 id，本轮后续的工具执行记录都追加进它的 `toolExecutionResults`；因此 `ask` 里的 `jobId` 直接取新建的 id。
2. **唤醒不重建**：由订阅或定时触发的一轮，当前 Job 取触发源的 `jobId`，上下文携带该 Job 的详情（含最近的工具执行记录），AI 继续往原 Job 追加。
3. **不重复创建**：每轮上下文已带 Job 摘要列表，AI 须先确认没有覆盖同一意图的 Job，已有则用 `job` 更新而非新建。

### 订阅（Subscription）

```ts
interface Subscription {
  /** 订阅id */
  id: string
  /** 标题（如：订阅测试群消息） */
  title: string
  /** 关联jobId */
  jobId: string
  /** 盯哪些群/私聊 */
  scope: Scope[]
  /** 触发器 */
  trigger: SubscriptionTrigger
  /** 是否只触发一次 */
  once: boolean
  /** 触发判断成功后要执行的操作 */
  triggerAction: string

  /** 是否还活着；取消或触发完 once 后置为 ended */
  status: 'active' | 'ended'
  /** 触发次数 */
  triggeredCount: number
  /** 最近触发时间 */
  lastTriggeredAt: number | null
}

type Scope = {
  /** 会话类型 */
  kind: 'group' | 'private'
  /** 会话 id：'group:123' | 'private:789'。 */
  chatId: string
  /** 监听发送者qq号，如果为私聊则为 null，如果为群聊任意消息则为空数组 */
  senders: string[] | null
}

type SubscriptionTrigger =
  | {
      /** 关键词触发器 */
      type: 'keyword'
      /** 关键词列表，为空数组时所有消息都触发 */
      keywords: string[]
    }
  | {
      /** 语义触发器 */
      type: 'semantic'
      /** 订阅触发条件（如：和作业有关） */
      instruction: string
    }
  | {
      /** 回复触发器：由 ask 内部创建，AI 无需填写 */
      type: 'reply'
      /** 问题消息 id；匹配对它的引用回复，不作为触发的直接依据 */
      mid: string | null
      /** 订阅触发条件（如：能否回答“测试群指的是 大肥鱼测试群 吗”这个问题） */
      instruction: string
    }
```

### 定时（Scheduler）

```ts
interface Scheduler {
  /** 定时id */
  id: string
  /** 文字描述（如：8月19日13时通知管理员去导员办公室） */
  description: string
  /** 触发器。 */
  trigger: SchedulerTrigger
  /** 关联事务id */
  jobId: string

  /** once 触发后即为 fired；cron 到点后仍为 pending；ended 为结束 */
  status: 'pending' | 'fired' | 'ended'
  /** 最后触发时间 */
  lastFiredAt: number | null
}

/** 触发器：一次性（具体时间点）或重复（每天 HH:mm） */
type SchedulerTrigger = { type: 'once'; at: number } | { type: 'cron'; expr: string }
```

## 工具

```ts
/** 查人或群 */
type QueryContactsTool = {
  name: 'queryContacts'
  description: '查询机器人所在且已授予读权限的会话（群 / 好友），返回归一化后的列表；也可展开某个群的成员'
  params: {
    /** 查什么：all=群 + 好友（默认）/ group=群 / friend=好友 / member=某群成员 */
    scope?: 'all' | 'group' | 'friend' | 'member'
    /**
     * 精确指定会话：'group:123' | 'private:789'。
     * scope=member 时必填，且必须是群（也接受纯群号）。
     */
    chatId?: string
    /** 关键字：群名 / 群号 / 好友昵称 / 备注 / QQ 号，先模糊过滤再截断 */
    keyword?: string
    /** 最多返回条数：群 / 好友默认 50，成员默认 100；上限 200 */
    limit?: number
    /** 透传 SnowLuma 的 no_cache，只对 member 生效；默认 false（用缓存更快） */
    noCache?: boolean
  }
  returns: Contact[]
}

/** 查消息 */
type QueryMessagesTool = {
  name: 'queryMessages'
  description: '查询机器人所在会话的历史消息，返回归一化后的消息记录'
  params: {
    /** 会话 id：'group:123' | 'private:789' */
    chatId: string
    /** 返回条数，默认 50 */
    limit?: number
  }
  returns: SignalMessage[]
}

/** 任务详情：任务 + 关联的订阅与定时 */
type JobDetail = Job & {
  /** 该任务关联的订阅列表 */
  subscriptions: Subscription[]
  /** 该任务关联的定时列表 */
  schedulers: Scheduler[]
}

/** 查任务 */
type QueryJobsTool = {
  name: 'queryJobs'
  description: '查询任务的摘要列表；指定 id 时返回该任务详情，含最近的工具执行记录及关联的订阅、定时'
  params: {
    /** 任务 id：填了就返回该任务详情，其余过滤条件失效 */
    id?: string
    /** 按状态过滤：不填为全部 */
    state?: JobState
    /** 关键字：匹配任务名称 / 描述 / 摘要 */
    keyword?: string
    /** 指定 id 时返回的执行记录条数，默认 10；不指定 id 时忽略 */
    historyLimit?: number
    /** 最多返回条数，默认 20，上限 100 */
    limit?: number
  }
  /** 不指定 id 时为摘要：toolExecutionResults、subscriptions、schedulers 均为空数组 */
  returns: JobDetail[]
}

/** 查订阅 */
type QuerySubscriptionsTool = {
  name: 'querySubscriptions'
  description: '查询订阅的列表或详情，可按关联任务过滤；用于确认某个任务挂了哪些订阅、还剩几条活着'
  params: {
    /** 订阅 id：填了就返回该条详情 */
    id?: string
    /** 只看某个任务下的订阅 */
    jobId?: string
    /** 按存活状态过滤：不填为全部 */
    status?: 'active' | 'ended'
    /** 关键字：匹配标题 / 触发条件 */
    keyword?: string
    /** 最多返回条数，默认 50，上限 200 */
    limit?: number
  }
  returns: Subscription[]
}

/** 查定时 */
type QuerySchedulersTool = {
  name: 'querySchedulers'
  description: '查询定时的列表或详情，可按关联任务过滤'
  params: {
    /** 定时 id：填了就返回该条详情 */
    id?: string
    /** 只看某个任务下的定时 */
    jobId?: string
    /** 按状态过滤：不填为全部 */
    status?: 'pending' | 'fired' | 'ended'
    /** 最多返回条数，默认 50，上限 200 */
    limit?: number
  }
  /** 额外含 nextRunAt：由 trigger 实时计算的下次触发时间（once 时等于 at） */
  returns: Scheduler[]
}

/** 创建或更新任务 */
type JobTool = {
  name: 'job'
  description: '创建或更新长期任务（Job）。一次性问答不要创建；需要挂订阅 / 定时、等待补充信息、跨多轮推进时才创建'
  params: {
    /** 任务 id：不填为新建，填了为更新该任务 */
    id?: string
    /** 任务名称：新建时必填 */
    name?: string
    /** 任务描述：建议写入 master 的原话与判断依据 */
    description?: string
    /** 当前情况摘要：任务进度变化后实时更新 */
    abstract?: string
    /** 当前状态：新建时默认 needs_info */
    state?: JobState
  }
  returns: {
    ok: boolean
    /** 新建或更新后的任务 id */
    id: string
  }
}

/** 发消息 */
type SendMessageTool = {
  name: 'sendMessage'
  description: '向指定会话发送文字消息'
  params: {
    /** 发到哪 */
    target: SendTarget
    /** 消息内容 */
    text: string
  }
  returns: {
    ok: boolean
    /** 投递成功时的消息 id，失败为 null */
    mid: string | null
  }
}

/** 投递目标：私聊某人，或发到某个群 */
type SendTarget = { kind: 'private'; chatId: string } | { kind: 'group'; chatId: string }

/**
 * 提问
 * 一次调用完成2件事：发消息、建一次性订阅。
 * 订阅参数由程序固定，不需要 AI 填写：once = true；scope 取 replyScope
 */
type AskTool = {
  name: 'ask'
  description: '向指定会话发送问题，并自动挂一个一次性回复订阅；调用后本轮结束，收到回复后带问题上下文唤醒任务'
  params: {
    /** 关联任务 id */
    jobId: string
    /** 问题发到哪：私聊某人或某个群 */
    target: SendTarget
    /** 问题原文，原样作为消息内容发出 */
    text: string
    /** 等谁回复 */
    replyScope: Scope
  }
  returns: {
    /** 发消息与建订阅是否都成功 */
    ok: boolean
    /** 关联任务 id */
    jobId: string
  }
}

/** 订阅工具 */
type SubscriptionTool = {
  name: 'subscription'
  description: '设置或更新一个订阅事件，监听助手所在群聊或者私聊的消息，满足条件则触发AI下一轮思考'
  params: {
    /** 订阅 id：不填为新建，填了为更新该订阅（只更新填了的字段） */
    id?: string
    /** 标题（如：订阅测试群消息）：新建时必填 */
    title?: string
    /** 关联 jobId：新建时必填 */
    jobId?: string
    /** 盯哪些群/私聊 */
    scope?: Scope[]
    /** 触发器 */
    trigger?: SubscriptionTrigger
    /** 是否只触发一次 */
    once?: boolean
    /** 触发判断成功后要执行的操作 */
    triggerAction?: string
  }
  returns: {
    ok: boolean
    id: string
  }
}

/** 触发订阅工具 */
type TriggerSubscriptionTool = {
  name: 'triggerSubscription'
  description: '触发指定订阅'
  params: {
    /** 订阅 id */
    id: string
  }
  returns: {
    ok: boolean
    /** 下一步要执行的操作 */
    triggerAction: string
  }
}

/** 定时工具 */
type SchedulerTool = {
  name: 'scheduler'
  description: '设置或更新一个定时事件，凡是一段时间后执行的事情（包括调用工具或者定时AI进行下一轮思考都使用这个工具）'
  params: {
    /** 定时 id：不填为新建，填了为更新该定时（只更新填了的字段） */
    id?: string
    /** 文字描述（如：8月19日13时通知管理员去导员办公室）：新建时必填 */
    description?: string
    /** 触发器 */
    trigger?: SchedulerTrigger
    /** 关联 jobId：新建时必填 */
    jobId?: string
  }
  returns: {
    ok: boolean
    id: string
    /** 由 trigger 实时计算的下次触发时间（once 时等于 at）；供 AI 核对时间换算是否正确 */
    nextRunAt: number
  }
}

/** 取消工具 */
type CancelTool = {
  name: 'cancel'
  description: '取消一个订阅、定时或整个任务；取消任务会一并停止其关联的订阅和定时，并把任务置为 cancelled'
  params: {
    /** 取消什么：subscription=订阅 / scheduler=定时 / job=整个任务 */
    type: 'subscription' | 'scheduler' | 'job'
    /** 对应 id：订阅 id / 定时 id / 任务 id */
    id: string
    /** 取消原因 */
    reason?: string
  }
  returns: {
    ok: boolean
    /** 实际取消的数量；取消 job 时包含连带取消的订阅与定时 */
    cancelled: number
  }
}
```

## 运行时机制

### 消息路由

| 消息来源 | 路由方式 |
| --- | --- |
| master 私聊消息 | 必定唤醒（正常聊天轮），AI 结合上下文判断是否顺带触发了 reply / semantic 订阅，是则调用 `triggerSubscription` |
| 群/他人消息，scope 匹配的订阅为 keyword（含空关键词全匹配） | 程序机械判定，命中即触发 → 唤醒执行 triggerAction |
| 群/他人消息，scope 匹配的订阅为 semantic / reply | 唤醒一个判定轮：AI 判断是否满足 instruction，满足则调用 `triggerSubscription` 继续，不满足则直接结束 |

已知代价：semantic 订阅的 scope 内每条消息都会消耗一轮 AI 判定；后续可用便宜模型预筛优化。

### 循环终止

- AI 调用工具 → 程序执行 → 进入下一轮；AI 输出纯文本（无工具调用）→ 本轮结束
- master 发起的轮：文本回复发给 master；订阅/定时触发的轮：文本存入执行记录
- 安全阀：单次唤醒最多 15 轮，超限强制结束并把 Job 置为 failed

### 上下文注入

每轮唤醒时由程序注入（现取，不缓存）：

- 当前时间（含时区），如 `2026-11-22 14:30 (Asia/Shanghai)`
- master 资料（城市等，来自配置文件；天气等场景使用）

### 串行队列

每个 Job 一个 FIFO 队列，触发事件入队，上一轮结束才处理下一个；处理队头时可把积压的同源消息合并进本轮上下文（缓解问题 2 的消息洪峰）。

## 需要解决的问题

1. 需求不明确的 job 添加超时处理（P2）

2. 群里短时间来大量消息（P1）

3. toolExecutionResults 无限增长（P1）
