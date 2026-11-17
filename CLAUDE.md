# QQ 聊天助手

DeepSeek Harness（DSH）插件。
让用户可以通过 QQ 指挥助手干活，助手拥有操作 QQ 的部分能力。

## 开发要求

1. 基本框架和 `dsh-aurabot-qq` 一致
  - 同样以插件形式安装到 DSH 中
  - 使用方式和 `dsh-aurabot-qq` 基本相同
2. 代码组织方式和 `dsh-aurabot-qq` 并非一比一复刻

### 预期功能

#### 聊天

该阶段实现最基本的文字聊天功能

## 参考项目

[dsh-aurabot-qq，QQ机器人插件](./dsh-aurabot-qq/)
[deepseek-harness，dsh客户端源码](./deepseek-harness/)

## 文档

[文档目录](./markdown/)
  - [开发历史文档](./markdown/dev-history.md)
  - [dsh-aurabot-qq 模块拆分参考方案](./markdown/模块拆分参考方案一.md)

[旧文档目录 没有参考价值](./markdown/archive/)

### 文档和单测

- [QQ消息接收存储机制文档](./markdown/qq-msg-receive-store.md) 和 [测试用例](./test/qq-msg-receive-store/) 是对应关系。

## 开发规范

- 使用 typescript
- 每个函数要有注释，解释其作用
- 当开发者说 `总结本次修改内容` 时，结合上下文和 [开发历史文档](./markdown/dev-history.md)，更新 [开发历史文档](./markdown/dev-history.md)

### UI规范
- 使用 [dsh UI风格 skill](./deepseek-harness/.agents/skills/dsh-ui-style)
- button 不要使用 title 属性
