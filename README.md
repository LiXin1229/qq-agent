# QQ 助手

QQ 助手 是 DeepSeek Harness（DSH）的插件，把 DSH 接进 QQ。
装上之后，在 QQ 里私聊它就能让它干活；授权会话后，它也能看群消息、到点提醒、持续推进跨天的任务。

## 能做什么

- **QQ 收发**：在 QQ 里直接对话，助手用 QQ 回复。
- **群消息感知**：授权某个群后，助手能读取该群的新消息，并回补断开期间的历史消息。
- **定时提醒**：说清时间点或周期，到点由助手主动发消息。
- **长期任务**：订阅群消息、等待回答、分步推进，任务进度跨多次唤醒保留。

## 能力边界

- **只服务管理员号**：只有配置的管理员 QQ 能指挥助手，其他号的消息不会触发它。
- **默认无会话权限**：每个群、每个私聊都要在「会话权限」里手动授权；未授权的会话不读取、不落盘。
- **需自备 SnowLuma**：插件不内置 QQ 协议实现，需要先装好 SnowLuma，并用助手 QQ 号登录。
- **「聊天」页仍是占位**：目前聊天发生在 QQ 里，面板只负责配置、授权和调试。

## 前置条件

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows（SnowLuma 的进程管理依赖 Windows） |
| DSH Desktop | 已安装并可正常打开 |
| QQ 号 | 准备两个：一个当助手（机器人号），一个当管理员（指挥助手的号），两者不能相同 |
| SnowLuma | [下载最新版](https://github.com/SnowLuma/SnowLuma/releases/latest)，解压到**纯英文路径**（例如 `D:\SnowLuma`），并用助手 QQ 号登录 |

## 安装

1. 完全退出 DSH Desktop（包括托盘图标）。
2. 在 PowerShell 中执行下面的命令，把两个占位路径换成实际值：

```powershell
& "<DSH Desktop 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add https://gitee.com/isomer1229/qq-agent.git
```

3. 重新打开 DSH Desktop，侧栏出现「QQ助手」入口即安装成功。

插件以链接方式安装，DSH 直接读取仓库里的构建产物；构建、开发和测试见[开发指南](./markdown/dev-guide.md)。
