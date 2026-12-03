# 天道高门槛增趣定调 + 「偿业」衍生玩法实施报告

分支：`feat/card-tiandao-trigger-mitigation`
PR：https://github.com/Haaaiawd/Utopinn/pull/84
对象卡：`apps/server/default/scaffold/characters/我没想当掌门啊.png`
结论状态：**本地静态条文、打包一致性、账目投影、seed 升级链路已验；真实模型表现未验；未合并、未部署。**

## 0. 本轮性质：用户纠正体验基调

本轮不是推翻「偿业」机制，也不是回到花钱缓和。用户最新反馈的核心是体验定调：

> 这个标准一定要定高一点，不要随便什么都罚....我们有趣的地方就相当于这些冲突啊，这些想象力。天道这是不是为了惩罚，而是说增加趣味性...偿业这些也是

因此本轮把 uid `948` 的解释框架调成：

- 天道不是审判系统，而是世界为极大想象力「接招」的机制；
- 触发门槛必须高：宁可漏判，不可错罚；
- 意图、口嗨、玩梗、口头威胁、未真正实施的计划都不算；
- 能由世界自行消化、圆成喜剧/新事件/新规矩的局部冲突，优先让世界接住；
- 即便真的触发，也先写成具体角色、势力、异象参与的新冲突，而不是“系统处罚通知”；
- 偿业也不是受罚/交作业，而是越界冲突之后重新谈世界怎么继续，并长出后续玩法。

已按 `MITIGATION-DESIGN.md` 保持「偿业」方向：灵石仍只能购买补救所需人事物，不能作为付给天道的赎罪价码。

## 1. 保持不动的框架

本轮没有修改以下内容：

- 三大禁区定义：体系越界/降维打击、强闯边界/执意离境、灭世浩劫/生灵涂炭；
- “引爆几座矿坑死伤千人”等原有不触发示例仍有效，局部伤亡不得随意升级为天道案；
- 阶段一「青州皆敌」与阶段二「天命之子」的既有叙事框架；
- 天命之子七日绝对保护与巅峰对决框架；
- 正面打穿围剿后降伏天道、取得通行证奖励；
- uid `948` 的 `constant=true`、`ignoreBudget=true` 常驻尺属性；
- CardApp/JSR 的「戴罪」门线方式；未扩新 UI。

## 2. uid 948 实际文本改动

改动范围只含【天道原则】附近一句总原则、【哨戒落账】、【偿业】三段。

### 2.1 新增总原则

在【天道原则】原有宽宏大量示例之后、三大禁区之前新增：

```text
天道不为审判或扫兴，只为世界接住极大想象力：意图不算、口嗨不算、已由世界自行消化的局部冲突不算；宁可漏判，不可错罚。
```

### 2.2 【哨戒落账】高门槛化

当前关键条文：

```text
普通「俺寻思」、荒诞产业、钻空子、玩梗、口头威胁、未真正实施的越界计划，均不触发；能由世界自我修正、圆成喜剧、新事件或新规矩的局部冲突，先让世界接住。只有实际能力与行动已明确越过三大禁区之一，才宣布触发；即便触发，也先让具体角色、势力或异象接招，写成新的冲突与戏，不写“你违规了，系统处罚你”。
```

落账命令与“同案不重复宣布、重复结算”不变：

```js
_.set('stat_data.天道',{'状态':'青州皆敌','事由':'<具体禁区>','起':<触发日>,'案':'D<触发日>-<短名>'});
```

### 2.3 【偿业】从处罚语感改成后续玩法

当前关键条文：

```text
偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续。
```

保留的硬约束：

- 先停止越界；
- 付同等量级真实代价；
- 补偿受灾者、封存越界力、立契受枷；
- 灵石只能换补救所需人事物；
- 同案不重复结算；
- 必留一项不可逆代价；
- 只交钱、假封存、暗地继续用均不成立；
- 破约或再启封唤醒同一案。

新增/明确的体验方向：

- 「戴罪」表示天道仍在盯这场大戏，不是道德判词；
- 偿业不是扣完代价就结束；
- 封存物可成为后续钥匙；
- 契约带来交易、限制或新势力；
- 救灾与守界长出弟子戏、支线与势力戏。

真实产物已同步到 `.deliverables/tiandao/world-entry-948-after.txt`；改动前快照仍在 `world-entry-948-before.txt`。

## 3. 同步实现

### 3.1 embedded / seed / patcher / manifest

`tests/cardapp-repro/patch-tiandao-card.mjs` 已更新并实际执行。它同步：

- 卡内 embedded `character_book` uid `948`；
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json` uid `948`；
- CardApp `index.js` 与两份 JSR runtime；
- `.seed-manifest.json` 中世界书 payload 指纹。

patcher 输出：

```text
wrote patched PNG + seeded world + seed manifest
tiandao patch markers: {
  constant: true,
  ignoreBudget: true,
  compensation: true,
  highBar: true,
  funFirstCompensation: true,
  noSpiritStoneCounter: true,
  chosenOneCondition: true,
  indexTiandao: true,
  gate: true,
  manifestSynced: true
}
```

patcher 二次运行前后三个 sha256 完全不变，幂等：

```text
31b3b2bda22caa8da325e1e210bf9f5679f795873c773196a4e94f510a44aa43  apps/server/default/scaffold/characters/我没想当掌门啊.png
cf12a842b1dd1c65a863ccc4747cc335facc1dcea9c0caabb7a34eeb4e8dd291  apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json
bba2cfd9c008209e78a2b0b7afd79accc86391ca1568b7416ce816aa044d15f1  apps/server/default/_seed/.seed-manifest.json
```

manifest 当前世界书 payload：

```json
{
  "sha256": "cf12a842b1dd1c65a863ccc4747cc335facc1dcea9c0caabb7a34eeb4e8dd291",
  "bytes": 1806521
}
```

### 3.2 CardApp / JSR 不扩 UI

本轮没有为天道增加任何新界面、按钮、namespace 或货币数值：

- `stateNamespaces` 仍为 `['zongmen_ui']`；
- `card_app.files` 仍为 71；
- `extensions.tavern_helper.scripts[0].content` 与 `extensions.TavernHelper_scripts[0].content` 字节一致；
- `gateLine` 仍只在状态非「平静」时回显 `｜天道:<状态>·<案>`；
- 旧灵石缓和计数仍不存在：`天道.缓和`、`mitigated`、`缓 n 石` 均未回归。

PNG 非 `tEXt` 图像 chunk 仍由测试钉住：

```text
7c71443bfe51ba119f3503e0c8539666c37e94b316d0eff4edf8531b37c15ad9
```

### 3.3 seed pool 升级链路

`apps/server/tests/seed-pool.test.mjs` 已同步断言：

- 新账号与迁移后的 seed pool 都拿到高门槛增趣版 uid `948`；
- base-world fixture 会剥离本轮新增总原则，继续精确还原官方 pre-tiandao 字节 `9226a722cb2224bce63adf5c90ceebf7445b6258771d26a4f263e3fd74cfa693`；
- operator-modified pool 不覆盖；
- 已物化到账号目录的同名世界书仍绝不自动改写。

## 4. 测试更新

`tests/cardapp-repro/tiandao-contract.test.mjs` 新增两类静态断言。

### 4.1 边界示例与高门槛正向断言

测试现在明确要求条文中存在：

- `普通「俺寻思」`
- `荒诞产业`
- `钻空子`
- `玩梗`
- `口头威胁`
- `未真正实施的越界计划`
- `意图不算、口嗨不算`
- `宁可漏判，不可错罚`
- `已由世界自行消化的局部冲突不算`
- `先让世界接住`
- `实际能力与行动已明确越过三大禁区之一`

### 4.2 偿业衍生玩法与反向断言

测试现在明确要求条文中存在：

- `偿业不是受罚或交作业`
- `封存物可成为后续钥匙`
- `契约带来交易、限制或新势力`
- `救灾与守界长出弟子戏、支线与势力戏`

并反向禁止低门槛/纯惩罚措辞：

- `看起来很离谱即触发`
- `口头威胁也触发`
- `未实施的计划也算越界`
- `偿业是系统处罚`
- `偿业只是惩罚`
- `戴罪是道德判词`

同时继续禁止旧灵石机制：`破财消灾`、100 灵石阈值、`付给天道`、`缓和费`、`stat_data.天道.缓和`、`缓 n 石`、付钱推迟天命等。

## 5. 验收结果

### 5.1 先红后绿

先更新契约测试、尚未同步 PNG/world 时运行：

```bash
node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs
```

真实结果：

```text
ℹ tests 12
ℹ pass 10
ℹ fail 2
```

失败项：

```text
✖ tiandao entry is a synchronized budget-proof constant in embedded and seeded books
✖ tiandao high-bar tone statically pins boundary examples and derivative play
```

这证明新增高门槛/增趣断言不是空断言。

### 5.2 最终 contract

还原并同步产物后真实运行：

```bash
node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs
```

结果：

```text
ℹ tests 12
ℹ pass 12
ℹ fail 0
ℹ skipped 0
```

### 5.3 PNG / JSR 重建校验

```bash
node tests/cardapp-repro/rebuild-card-png.mjs --check
```

结果：

```text
card already patched — verifying on-disk PNG
  ✔ both embedded script copies byte-identical
  ✔ card_app.files count still 71 (got 71)
  ✔ zongmen_ui namespace declared
  ✔ PNG size stays near original (9261968 B)

already-patched card verified — all checks passed
```

### 5.4 core MVU/WI 三套

```bash
node --test packages/core/tests/world-info.test.mjs packages/core/tests/wi-trace.test.mjs packages/core/tests/mvu-settle.test.mjs
```

结果：

```text
ℹ tests 80
ℹ pass 80
ℹ fail 0
ℹ skipped 0
```

### 5.5 server seed-pool + embedded-world-heal

```bash
cd apps/server && node --test tests/seed-pool.test.mjs tests/embedded-world-heal.test.mjs
```

结果：

```text
ℹ tests 25
ℹ pass 22
ℹ fail 0
ℹ skipped 3
```

3 个 skip 均为既有前置条件：`apps/web/dist` 未构建；输出原文为：

```text
apps/web/dist not built — run pnpm --filter @utopinn/web build first
```

关键通过项包括：

```text
✔ e2e: upgraded base seed pool migrates before registration and the new account gets uid 948 v2
✔ reconcile: unchanged prior-release world payload migrates; existing user books stay untouched
✔ reconcile: operator-modified prior world payload is preserved and reported, never migrated
```

## 6. 负向注入与还原

### 6.1 注入：删掉高门槛总原则

操作：临时从 embedded + seed uid `948` 删除：

```text
天道不为审判或扫兴，只为世界接住极大想象力：意图不算、口嗨不算、已由世界自行消化的局部冲突不算；宁可漏判，不可错罚。
```

不改测试，运行两份 contract。真实结果：

```text
ℹ tests 12
ℹ pass 10
ℹ fail 2
```

失败项：

```text
✖ tiandao entry is a synchronized budget-proof constant in embedded and seeded books
✖ tiandao high-bar tone statically pins boundary examples and derivative play
AssertionError [ERR_ASSERTION]: missing high-bar/fun-first rule text: 意图不算、口嗨不算
```

随后从事前备份恢复 PNG/world/manifest。

### 6.2 注入：把偿业写成纯惩罚

操作：临时把 embedded + seed uid `948` 中：

```text
偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续。
```

替换为“偿业是系统处罚，玩家必须交作业赎罪”，并把衍生玩法句替换为“三者只是惩罚执行方式，扣完代价即结束”。不改测试，运行两份 contract。真实结果：

```text
ℹ tests 12
ℹ pass 10
ℹ fail 2
```

失败摘要：

```text
✖ tiandao entry is a synchronized budget-proof constant in embedded and seeded books
  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续/.
✖ tiandao high-bar tone statically pins boundary examples and derivative play
  AssertionError [ERR_ASSERTION]: missing high-bar/fun-first rule text: 偿业不是受罚或交作业
```

随后从事前备份恢复 PNG/world/manifest。

### 6.3 还原后复测

还原后重新运行 contract：

```text
ℹ tests 12
ℹ pass 12
ℹ fail 0
```

还原后的最终指纹即第 3.1 节列出的三个 sha256；patcher 二次运行不再改变它们。

## 7. 明确未验与边界

- **未调用真实 LLM。** 本报告不声称模型已经稳定遵守高门槛、世界接招或偿业衍生玩法。
- 静态断言只证明：条文存在、embedded/seed 同步、JSR/CardApp 打包一致、自然账簿投影正确、seed 迁移链路能分发新版文本。
- WI 扫描测试只证明 uid `948` 作为 constant 在场，不证明模型不会误判普通俺寻思。
- 未触碰生产 `data/`、既有聊天、SillyTavern 预设/OutputPreprocessing、日务解析器、Utopinn 宿主运行时或 `pnpm-workspace.yaml`。
- 账号内已物化世界书不会被自动改写；seed pool migration 只影响未来新账号 provisioning。
- 旧聊天中如已存在 `天道.缓和`，仍只作为惰性历史数据被忽略；本轮不迁移、不清洗、不重写既有聊天。

## 8. 交付物索引

- 真实改动后 uid `948`：`.deliverables/tiandao/world-entry-948-after.txt`
- 改动前 uid `948` 快照：`.deliverables/tiandao/world-entry-948-before.txt`
- 汇总：`.deliverables/tiandao/change-summary.md`
- patcher：`tests/cardapp-repro/patch-tiandao-card.mjs`
- 契约测试：`tests/cardapp-repro/tiandao-contract.test.mjs`、`tests/cardapp-repro/starter-card-contract.test.mjs`
