# QQ 聊天助手

DeepSeek Harness（DSH）插件。

## 开发要求

1. 基本框架和 `dsh-aurabot-qq` 一致
  - 同样以插件形式安装到 DSH 中
  - 使用方式和 `dsh-aurabot-qq` 基本相同
2. 模块功能和 `dsh-aurabot-qq` 有差异
  - 目前阶段预期实现的模块有 `聊天` 功能
3. 采用分层架构
  - 分层实现OneBot服务层、dsh连接层

### 预期功能

#### 聊天

该阶段实现最基本的文字聊天功能

## 参考项目

[dsh-aurabot-qq，QQ机器人插件](./dsh-aurabot-qq/)
[deepseek-harness，dsh客户端源码](./deepseek-harness/)

## 文档

[文档目录](./markdown/)
  - [设计文档，仅供参考，以对话要求为准](./markdown/design.md)
  - [开发历史文档](./markdown/dev-history.md)

## 开发规范

- 使用 typescript
- 每个函数要有注释，解释其作用
- 当开发者说 `总结本次修改内容` 时，结合上下文和 [开发历史文档](./markdown/dev-history.md)，更新 [开发历史文档](./markdown/dev-history.md)

### UI规范
- 使用 [dsh UI风格 skill](./deepseek-harness/.agents/skills/dsh-ui-style)
- button 不要使用 title 属性
