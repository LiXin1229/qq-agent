# QQ 助手

QQ 助手 是 DeepSeek Harness 的插件，可以把 DSH 接进 QQ。
装上之后，在 QQ 里私聊它就能让它干活；授权会话后，它也能看群消息、到点提醒、持续推进跨天的任务。

## 能做什么

- **QQ 消息读取与发送**：在 QQ 里直接对话，助手用 QQ 回复；可以识图、读取和发送文件。
- **群消息感知**：授权某个群后，助手能读取该群的新消息，并回补断开期间的历史消息。
- **定时提醒**：说清时间点或周期，到点由助手主动发消息。
- **长期任务**：订阅群消息、等待回答、分步推进，任务进度跨多次唤醒保留。

## 能力边界

- **只服务管理员号**：只有配置的管理员 QQ 能指挥助手，其他号的消息不会触发它。
- **默认无会话权限**：每个群、每个私聊都要在「会话权限」里手动授权；未授权的会话不读取、不落盘，无写权限的会话不会发送任何消息。

## 准备

- 两个 QQ 号：一个当助手（机器人号），一个当管理员（指挥助手的号），两者不能相同。

## 快速开始

### 安装 DSH（deepseek harness）

1. 打开 [DeepSeek Harness 下载页](https://www.deepseek.com/harness/)，下载 **Windows 版本**。
2. 按提示完成安装并启动 DSH Desktop；首次启动时按引导配置模型 API Key（也可以稍后在「设置 → 模型」里填）。
3. 记下 DSH Desktop 的安装目录，下一步安装插件要用到。

### 安装 QQ 助手 插件

在 PowerShell 中执行下面的命令，把两个占位路径换成实际值：

```powershell
& "<DSH Desktop 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add https://gitee.com/isomer1229/qq-agent.git
```

比如：
```powershell
& "D:\software\dsh\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add https://gitee.com/isomer1229/qq-agent.git
```

随后看到 DSH Desktop 侧栏出现「QQ 助手」入口即安装成功。

### 接入 QQ

在 DSH Desktop 中，点击「QQ 助手」入口，跟随向导进行操作。
