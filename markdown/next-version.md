# 下个版本改动

集中记录下个版本要做的改动。版本定位、分支流转和发版步骤见 [release-guide.md](./release-guide.md)，开发与构建见 [dev-guide.md](./dev-guide.md)。

## 目标版本

- 版本号：`1.1.0`（当前 `1.0.1`，新功能走 MINOR）
- 集成分支：`beta`；收尾时从 `beta` 拉 `release/1.1.0`

## 改动清单

1. 面板显示版本号

2. agent 为每次启动或续跑生成一条简短回执  已完成

3. 别的会话可以发图片、文件

4. 修复任务描述变了，实际触发规则还在用旧配置的问题  已完成

## 验收要点

## 发布前检查

- [ ] `npm run typecheck` 通过
- [ ] `npm test` 通过
- [ ] `npm run build` 通过，且 `dist/host.js`、`client/client.js` 在发布提交内
- [ ] 用户可感知的变化已并入 CHANGELOG.md 顶部对应版本小节
- [ ] 已解决的讨论或旧方案移入 [archive](./archive/)

## 说明

- 本文件只记录**未发布**的改动；发布后把结论浓缩进 CHANGELOG，本文件清空或归档。
- 单个功能需要完整设计（方案、预期行为、模块落点）时，仍可另建 `markdown/<功能名>/` 目录，并在上表「模块」列链接过去。
