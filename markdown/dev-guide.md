# QQ Agent 开发指南

首次在仓库根目录运行 `npm install`。如果插件还没装进 DSH Desktop，完全退出 Desktop（含托盘），再执行以下命令：

```powershell
& "<Desktop 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "<仓库绝对路径>"
```

插件以链接方式安装，DSH 直接读取这个仓库里的构建产物。

## 取消链接安装（改用 GitHub 版本）

先完全退出 Desktop（含托盘），再删掉 node_modules 里的链接：

```powershell
$p = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\snowluma-qq-agent"
$item = Get-Item -LiteralPath $p -Force
if ($item.LinkType) { $item.Delete() } else { Remove-Item -LiteralPath $p -Recurse -Force }
```

`LinkType` 有值才是链接，只删链接本身；为空说明已经是 GitHub 版的普通目录（此时没有链接可取消，直接对链接用 `Delete()` 会报「目录不是空的」）。不要对链接用 `Remove-Item -Recurse`，PowerShell 5 下会连带删除链接指向的真实仓库内容。

删完再装 GitHub 版本：

```powershell
& "<Desktop 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add https://github.com/LiXin1229/qq-agent
```

如果跳过删链接直接 add，会报 `EPERM ... rename 'snowluma-qq-agent_tmp_xxx'`：Windows 不能用重命名覆盖已存在的链接，此时补做上面的删除再 add 即可。

## 构建命令

| 命令 | 构建方式 | 真实 QQ 网关 | 「agent 调试」 |
| --- | --- | --- | --- |
| `npm run dev` | 持续监听宿主和网页源码 | 接入 | 显示，使用独立的模拟 QQ |
| `npm run build` | 一次性构建生产版 | 接入 | 隐藏 |

在开发模式下，可以用管理员 QQ 私聊助手联调，也可以在「agent 调试」里发送模拟消息。两边的任务、订阅和定时状态各自保存。

## 改动何时生效

- 改网页源码后，`client/client.js` 会自动重建，DSH 面板热更新。
- 改宿主源码后，`dist/host.js` 会自动重建，完全退出并重新打开 DSH 后生效。
- 提交前先在开发终端按 `Ctrl+C` 停掉监听，再执行 `npm run build` 和 `npm run typecheck`。构建产物随源码提交。切换模式后重启 DSH，让宿主和网页加载同一模式的产物。
