## 先定规则：改动类型 → 版本位

| 改动类型 | 升哪一位 | 例子 | 说明 |
|---|---|---|---|
| 新功能、新面板、新接口（不破坏旧行为） | MINOR | `1.0.0 → 1.1.0` | 一次攒一批，别每个功能都发 |
| 修 bug、文案、性能、依赖升级 | PATCH | `1.1.0 → 1.1.1` | 随时可发 |
| 破坏性变更：配置结构、数据目录、接口签名、最低 DSH 版本 | MAJOR | `1.1.1 → 2.0.0` | 必须带迁移 |
| 纯内部重构、无用户可感知变化 | PATCH | `1.1.1 → 1.1.2` | 也可以并进下个 MINOR |

预发布用后缀：`1.1.0-beta.1` → `1.1.0-rc.1` → `1.1.0`，tag 一律 `v` 前缀。

## 分支分工

| 分支 | 作用 | 规则 |
|---|---|---|
| `master` | 正式线，用户装的就是它 | 只接受 release / hotfix 合并，永远可安装 |
| `beta` | 下个版本的集成分支 | 新功能先进这里，攒够再收尾 |
| `release/x.y.z` | 从 `beta` 拉出的收尾分支 | **只修 bug，不加功能** |
| `hotfix/x.y.z` | 从 `master` 拉出，修线上紧急 bug | 修完同时合回 `master` 和 `beta` |

流转关系：

```
feature/* ──► beta ──► release/1.1.0 ──► (rc tag) ──► v1.1.0 ──► master
                                     └──────────────────────► beta（同步）

master ──► hotfix/1.1.1 ──► v1.1.1 ──► master + beta
```

## A. 新功能发版：`1.0.0 → 1.1.0`

```powershell
# 开发阶段：功能都提交到 beta
git checkout beta
# ...改代码、写测试、commit...

# 收尾：拉版本分支
git checkout -b release/1.1.0 beta
npm version 1.1.0 --no-git-tag-version
# 在 CHANGELOG.md 顶部加「## 1.1.0（正式版）」

npm run typecheck
npm test
npm run build

git add -A
git commit -m "release: v1.1.0"
git tag -a v1.1.0-rc.1 -m "v1.1.0-rc.1"
git push origin v1.1.0-rc.1
git push origin-github v1.1.0-rc.1
```

rc 装到真实环境跑几天，没新问题再收正式：

```powershell
git tag -a v1.1.0 -m "v1.1.0"
git checkout master
git merge --no-ff release/1.1.0 -m "merge: release/1.1.0"
git push origin master --follow-tags
git push origin-github master --follow-tags
git push origin beta
git push origin-github beta
```

## B. 修 bug 发版：`1.1.0 → 1.1.1`

先分清 bug 在哪：

- **还没发布、只在 beta 上**：直接提交到 `beta`，跟下个版本一起发，不单独占版本号。
- **已经发布、用户能碰到**：走 hotfix，立刻发 patch。

```powershell
git checkout -b hotfix/1.1.1 master
npm version 1.1.1 --no-git-tag-version
# CHANGELOG.md 顶部加「## 1.1.1（正式版）」

npm run typecheck
npm test
npm run build

git add -A
git commit -m "release: v1.1.1"
git tag -a v1.1.1 -m "v1.1.1"

git checkout master
git merge --no-ff hotfix/1.1.1
git push origin master --follow-tags
git push origin-github master --follow-tags

# 关键：同步回 beta，否则下次发版会把这次修复弄丢
git checkout beta
git merge --no-ff hotfix/1.1.1
git push origin beta
git push origin-github beta
```

## C. 破坏性变更：`1.x → 2.0.0`

这类发版的核心不是版本号，而是**迁移**。你的项目已经有现成范式：[message-windows.ts](../src/qq-agent-loop/message-windows.ts) 用 `version: 2` 标记配置结构，读到旧结构就迁移后写回：

```ts
if (config?.version === undefined && config?.rules?.quietSeconds === 5) {
  writeJson(file, { ...config, version: 2, rules: { ...config.rules, quietSeconds: defaults.quietSeconds } })
}
```

发 MAJOR 时按这个套路做三件事：

1. 每个持久化结构加 `version` 字段，旧数据读进来先迁移；
2. 迁移逻辑必须配单测（放对应模块的 `test/` 下，和现有惯例一致）；
3. CHANGELOG 那节开头单独写一段「⚠️ 升级注意：……」说明会自动迁移什么、哪些需要手动处理。

## CHANGELOG 的写法约定

- 一个版本一节，新的在最上面，标题固定 `## x.y.z（正式版 / 正式候选版 / 测试版）`。
- 正式版只写**用户能感知**的变化，内部重构不写。
- 修 bug 写清「之前怎样 → 现在怎样」，不要只写「修复若干问题」。
- beta / rc 的条目在转正式版时合并进正式版那一节，不重复堆叠。

## 你这个项目特有的三条约束

1. **只有推 `master` 才算发布**。没有更新检查器，用户装的是分支，tag 只是标记和 Release 载体。
2. **`beta` 用户拿不到**。README 只给了 master 地址，所以 beta 目前只是自测线；真想让别人试，得单独给命令：`plugin add https://github.com/LiXin1229/qq-agent#beta`（或 `#v1.1.0-beta.1`）。
3. **构建产物必须随发布提交**。`dist/host.js` 和 `client/client.js` 不在 `.gitignore` 里，发布前一定要 `npm run build`，并在 `git show --stat` 里确认这两个文件在发布提交内——否则版本号变了，用户跑的还是旧代码。

## 建议的节奏

- PATCH：随时发，修完就发。
- MINOR：攒一批功能再发，避免用户频繁升级。
- 每个版本一个 tag + 一个 Release，`package.json` 的 `version` 与 tag 严格一致。
- rc 至少自己用真实 QQ 号跑一遍再转正式。