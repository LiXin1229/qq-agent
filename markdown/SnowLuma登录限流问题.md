# SnowLuma 控制台「登录尝试过多」：根因与解决

## 现象

面板里点「接入机器人号」或「看看有哪些 QQ 进程」时，提示：

> 登录尝试过多，请 108 秒后重试

即使只点了一次也会出现；有时面板刚打开、什么都没点，状态里就已经是登录失败。

## 结论

这句提示来自 SnowLuma 控制台的 `/api/login`（只有它做了登录尝试限流），**不是 `/api/processes` 被限流**。

点按钮只是把已经存在的锁定状态显示出来。真正的问题是：**插件把「登录」当成了「健康检查」，面板每 2 秒轮询状态时，后台每 8 秒就打一次 `/api/login`**。密码一旦对不上，这个失败会永远重复，登录尝试额度被迅速耗光，触发 SnowLuma 的锁定倒计时。

## 根因链路

1. 面板每 2 秒轮询一次 `/status`（`src/client/page.tsx` 的 `refresh`）。
2. 每次 `/status` 都会触发后台登录检查（`src/host/control.ts` 的 `refreshWebuiLogin`，限到 8 秒一次）。
3. 该检查直接调用 `webui.login()`（`src/onebot/snowluma/manager.ts` 的 `canLogin`）。
4. `login()` 只有成功才缓存 token（`src/onebot/snowluma/webui.ts`）。密码不对、`mustChangePassword`、已进入冷却等失败状态不会缓存，于是每 8 秒都会真实打一次 `/api/login`。
5. SnowLuma 对登录尝试计数，超过阈值就返回「登录尝试过多，请 N 秒后重试」。锁定期间后台探针仍在继续打，若它按滑动窗口计数，冷却时间会被不断续上——面板开着时倒计时可能一直停在 100 多秒。

常见的触发前提：

- 之前手动在 SnowLuma 控制台设过密码，和插件保存的密码对不上；
- SnowLuma 首次运行要求先手动改一次密码（`must-change`）；
- 重置密码后 SnowLuma 尚未真正重启完成。

## 解决方法

核心原则：**健康检查必须无副作用、可无限重复；登录是有次数配额的一次性动作，二者必须解耦。**

### 1. 状态探测不再登录

- `/status` 只探测「控制台在不在」（`webui.running()` 无鉴权、不计数）。
- 删除 `control.ts` 的 `refreshWebuiLogin` 与 8 秒检查。
- `webui` 状态改为读取 `snowluma.loginState()`，语义是「最近一次已知的登录结论」，从未验证过时为 `unknown`。

### 2. 登录改为按需触发

只有以下时机允许真正调用 `login()`：

- SnowLuma 启动成功 / 重置密码后（刚由插件交过去密码，登录一次必成）；
- 用户动作：接入机器人号、读进程列表、显示密码；
- 任意接口收到 401（token 失效）后，下次操作重登一次。

### 3. `login()` 内部加安全网

在 `src/onebot/snowluma/webui.ts`：

- **single-flight**：并发调用共享同一个 Promise，不会同时打多次 `/api/login`。
- **限流冷却**：响应 429 或提示含「尝试过多」时，按 `Retry-After`（其次提示里的「N 秒」）记录 `cooldownUntil`；冷却期内直接抛缓存错误，**不再发送请求**。
- **确定性失败冻结**：密码不对（`unauthorized`）、要求先改密码（`must-change`）重试不会成功，冻结到密码变更、`resetToken()` 或重启才解除。
- **token 失效标记**：接口 401 只清 token 并标为 `stale`，下次操作自动重登一次，不主动循环重试。
- `resetToken()` 同时解除封锁、恢复 `unknown`。

### 4. 前端适配

- `StatusPayload.snowluma.webui` 增加 `code`（`unknown / unauthorized / must-change / locked / stale` 等）。
- 「接入」按钮不再要求「已登录」——未知状态下登录只能靠点击触发，若按旧逻辑禁用会形成死锁。
- 红色告警只在确定失败（`unauthorized / must-change / locked`）时显示；`unknown`、`stale` 不误报。
- 冷却中的提示按剩余秒数实时刷新。

## 行为变化

| 场景 | 修改前 | 修改后 |
| --- | --- | --- |
| 面板打开、未做任何操作 | 每 8 秒尝试登录一次 | 不登录，显示「还没验证」 |
| 密码不对 | 无限重复登录，最终被锁定 | 只尝试一次并冻结，直到重置密码/重启 |
| 撞上限流 | 冷却期间仍持续尝试，可能续锁 | 冷却期内完全不发请求，倒计时正常走 |
| 首次点「接入」 | 可能因未登录被禁用 | 点击时按需登录，一次完成验证与接入 |

## 验证

- `npm run typecheck` 通过。
- `npm run test:snowluma` 通过，新增回归用例：
  - `/status` 轮询期间 `/api/login` 调用次数为 0；
  - 密码错误时第二次操作不再增加登录次数。

## 已经踩中锁定怎么办

1. 关掉面板页（停止 2 秒轮询），等冷却结束。
2. 在「连接」页点「重置为自动密码」：停 SnowLuma → 删旧凭据 → 用插件生成的密码重启，并清掉旧 token。
3. 若提示「要求先在控制台改一次密码」，先照 SnowLuma 的提示改一次，再回来重置。

## 涉及文件

- `src/onebot/snowluma/webui.ts`：登录状态机、single-flight、冷却与冻结、被动 `loginState()`
- `src/onebot/snowluma/manager.ts`：`loginState()`、启动成功后登录一次
- `src/host/control.ts`：`/status` 不再触发登录，状态增加 `code`
- `src/client/api.ts`：`StatusPayload` 增加 `code`
- `src/client/panels/connect.tsx`：接入按钮与告警条件适配未知状态
- `test/snowluma.test.mjs`：状态轮询不登录 / 失败不重试的回归测试
