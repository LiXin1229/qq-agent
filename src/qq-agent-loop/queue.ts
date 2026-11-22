// Luma · agent-loop 的串行队列。
//
// 每次唤醒都会跑多轮模型 + 工具，同一时刻只允许一个唤醒在跑：
// 这样两步之间（比如「问了主人」和「建了订阅」）不会交错，实体状态始终一致。
// 后来的唤醒排队等待，面板上能看到队列长度。

/** 串行队列：push 立即返回，任务按入队顺序逐个跑完。 */
export interface SerialQueue {
  /** 排一个任务；内部自动开始 drain。 */
  push(task: () => Promise<void>): void
  /** 排队中 + 正在跑的任务数（空闲为 0）。 */
  size(): number
  /** 等队列彻底空闲。 */
  idle(): Promise<void>
}

/**
 * 建一个串行队列。
 * @returns 队列实例。
 */
export function createSerialQueue(): SerialQueue {
  /** 待跑任务，先进先出。 */
  const pending: (() => Promise<void>)[] = []
  /** 是否已经有一个 drain 在跑。 */
  let running = false
  /** idle() 的等待者，队列空闲时统一唤醒。 */
  let waiters: (() => void)[] = []

  /**
   * 逐个跑完队列里的任务；失败由任务自己处理，队列只保证继续往后跑。
   * @returns 队列跑空时 resolve。
   */
  async function drain(): Promise<void> {
    if (running) return
    running = true
    while (pending.length > 0) {
      const task = pending.shift()
      if (!task) break
      try {
        await task()
      } catch {
        // 任务内部已经记过错误日志；这里只保证队列不中断
      }
    }
    running = false
    const waiting = waiters
    waiters = []
    for (const resolve of waiting) resolve()
  }

  return {
    push(task) {
      pending.push(task)
      void drain()
    },

    size() {
      return pending.length + (running ? 1 : 0)
    },

    idle() {
      if (!running && pending.length === 0) return Promise.resolve()
      return new Promise<void>((resolve) => {
        waiters.push(resolve)
      })
    },
  }
}
