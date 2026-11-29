# 内容供给与新账户播种

- Kind: system / operations
- Status: implemented(2026-11-28,PR #75/#77/#78/#79 后)
- 作用面:`apps/server/default/{content,scaffold,_seed}`、`content-manager.js`、`services/{account-provisioning,seed-content}.js`、`scripts/seed-accounts.js`

## 结论先行

Utopinn 的内容供给不再是「代码里写死 default/content」。

当前三层模型：

1. **`default/content/` = 上游资产包**。保持 SillyTavern/Luker 兼容面，不再往里塞 Utopinn 自己的发布内容。
2. **`default/scaffold/` = 发布方单文件命名空间**。由 `index.json` 声明，适合角色卡 PNG、主题、背景、预设、世界书等「一个条目=一个文件」的内容。当前发布 starter card:`characters/我没想当掌门啊.png`。
3. **`default/_seed/` = 新账户目录载荷池**。承载 scaffold 表达不了的目录树，例如大型世界书 JSON。首次启动物化到 `<dataRoot>/_seed/`；已有 `<dataRoot>/_seed/` 永远归运营者，不被合并或覆盖。CardApp 资产树不再走池:自含卡把全部文件内嵌在 `card_app.files`,首挂/导入时由 `ensureCardAppAssets`/`extractCardAppFiles` 抽到 `card-apps/<name>/`(避免旧池目录影子盖新卡——磁盘文件在场即权威)。

额外包通过 `config.yaml` 的 `contentSources` 声明，`contentSourcesAllowlist` 显式放行 server 目录与 dataRoot 之外的挂载根。后声明来源优先于先声明来源；配置包优先于 scaffold,scaffold 优先于 upstream content。

## 为什么不是别的方案

| 备选 | 判断 |
|---|---|
| 继续把发布卡塞进 `default/content` | 弃。上游资产与发布内容权属混杂,已经造成 `default_*` 旧卡泄漏/重复发卡。 |
| 只用 `_library` 共享卡池当新手内容 | 弃。`_library` 是实例级只读共享+写时物化；新手 starter 应该一进账号就是可私有编辑的本地副本，不依赖共享池存在。 |
| 只在注册接口里特殊拷贝一次 | 弃。账户创建入口有注册、OAuth、admin create、bootstrap default-user 四个；特殊路径注定漏。统一 `provisionNewAccount` 才是正确边界。 |

## 不变量

- **copy-only,不是 merged-read**:`_seed` 不作为任何用户 API 的读面；读池会绕过 per-user 隔离。
- **never overwrite**：目标已存在就跳过，用户修改永远赢。
- **atomic publish**：先复制到 `.seed-*` staging sibling，完整后 mkdir/rename/link 发布；中途失败不留半截目录毒害 skip-on-exists。
- **quota-aware**：播种前按 entry 估算字节并走 `checkUserStorageQuota({fresh:true})` 预留；会超配额的条目整个跳过并报告，不部分拷贝。
- **non-fatal**：内容包坏了不能阻止账户创建；错误进 report/log,可后用 backfill 补。
- **统一入口**：注册、OAuth  signup、admin create、bootstrap default-user 都只经 `provisionNewAccount`,顺序固定为 `checkForNewContent` → `seedUserDirectories`。
- **backfill 是维护动作**:`scripts/seed-accounts.js` 用同一 pool 补存量账户；`--dry-run` 必须真只读(不建 config、不初始化 storage、不创建 default-user)。

## 操作口径

换新 starter card:

1. 替换 `default/scaffold/characters/<name>.png`(CardApp 树在卡内 `card_app.files`,随卡更新)。
2. 同步替换 companion world/book 载荷(`default/_seed/worlds/` 等)。
3. 不要重新往 `default/content/index.json` 加 `default_*` 发布卡;也不要把 CardApp 目录塞回 `_seed/card-apps/`——在场即权威会影子内嵌文件。
4. 若要让已有账户收到新版本，最稳是换新文件名；同名文件因 `content.log` 与 never-overwrite 不会重发。卡内 App 树更新同理:删掉账户的 `card-apps/<name>/`,下次挂载从内嵌 files 重抽。

补存量账户：

```bash
node apps/server/scripts/seed-accounts.js --dataRoot <dataRoot> --dry-run
node apps/server/scripts/seed-accounts.js --dataRoot <dataRoot>
```

## 假完整陷阱

- 列表里看到 starter card 但 `card-apps/` 或世界书缺一半——这通常意味着用了非原子拷贝或绕过 `provisionNewAccount`。
- 注册返回 200 就声称播种成功——播种是 non-fatal,必须看 seed report/backfill report。
- dry-run 创建了目录或用户——这不是 dry-run,是写操作。
