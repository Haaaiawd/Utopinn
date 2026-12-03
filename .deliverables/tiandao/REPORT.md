# 天道触发可靠性 + 「偿业」机制实施报告

分支：`feat/card-tiandao-trigger-mitigation`  
PR：https://github.com/Haaaiawd/Utopinn/pull/84  
对象卡：`apps/server/default/scaffold/characters/我没想当掌门啊.png`  
结论状态：**本地静态链路、账目投影、打包一致性与 seed 升级链路已验；真实模型表现未验；未合并、未部署。**

## 0. 本轮方向变更

旧方案「破财消灾：灵石可缓和，不可抹账」已被用户否决。原因不是实现细节，而是机制方向不合适：它会把天道降格成收费窗口，让玩家把严重越界理解成可计算、可重复购买的消费项目。

本轮已把 uid `948` 中该整段删除，替换为用户确认的「偿业」机制：

> 先停止越界，付同等量级代价：补偿受灾者、封存越界力、立契受枷。灵石只能换补救所需人事物。成立则「青州皆敌」降「戴罪」：围杀变监视、断市、排斥；天命未生可止，已生不抹，只可断援、隔离或留谈判口。同案不重复结算；_.set 写 stat_data.天道 与损耗，必留一项不可逆代价。

三种形式不是三套系统，只是同一条规则的证据：

- **补**：救人、赔偿、重建、归还、供养幸存者、长期修复；
- **封**：拆毁、封印、缴出或主动束缚越界力量/知识/器物；
- **枷**：立可被世界执行的天道契约，限制未来行为、开放监视、承担修复期限、押上设施或弟子。

灵石没有被删除出世界经济；它只是不能再作为“付给天道的赎罪价码”。只有叙事明确把灵石用于救灾、材料、阵法、人力、赔偿或运输等补救资源时，才允许按**扣除后的绝对余额**写 `stat_data.资源.灵石`。

## 1. 保持不变的天道框架

本轮没有改掉既有框架：

- 普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子不触发天道惩罚，仍由世界自我修正；
- 只有三大禁区进入裁决：体系越界/降维打击、强闯边界/执意离境、灭世浩劫/生灵涂炭；
- 双重惩戒仍是「青州皆敌」与「天命之子」；
- 天命之子条件保持为「若世界意志围剿仍压不住玩家」，没有再次反转；
- 正面打穿围剿后降伏天道、取得通行证的终极路径保留；
- uid `948` 仍为 `constant=true` 且 `ignoreBudget=true`，作为常驻裁决尺进入上下文；常驻不等于已触发。

## 2. 本轮实际改动

### 2.1 uid 948：删除灵石缓和，替换为偿业

已同步修改两处同源内容，且测试断言二者逐字一致：

- 卡内 embedded `character_book` uid `948`；
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json` uid `948`。

删除的旧机制包括但不限于：

- 「破财消灾：灵石可缓和，不可抹账」标题与整段；
- 首轮至少 100 灵石、少于 100 只能买喘息；
- `stat_data.天道.缓和` 累计计数；
- 花钱推迟/削弱天命之子；
- 以余额与「缓和数」区分分支的表述；
- 哨戒示例里的 `'缓和':0`。

当前哨戒落账示例只写：

```js
_.set('stat_data.天道',{'状态':'青州皆敌','事由':'<具体禁区>','起':<触发日>,'案':'D<触发日>-<短名>'});
```

`天道` 最小状态因此只剩：

```js
{
  '状态': '平静',   // 平静 / 青州皆敌 / 戴罪 / 天命之子
  '事由': '',
  '起': 0,
  '案': ''
}
```

真实产物已同步到 `.deliverables/tiandao/world-entry-948-after.txt`；改动前快照仍在 `world-entry-948-before.txt`。

### 2.2 自然账簿落账，不新开经济/数值系统

偿业不新增功德、业力、天道好感、货币或第二套经济。代价归位：

| 事实 | 账位 |
|---|---|
| 天道案状态、事由、起日、案名 | `stat_data.天道` |
| 天道契约、监视、天命之子盯梢 | `stat_data.牵扯` |
| 修复、赎修、守界、看守封口的长期义务 | `stat_data.日务` |
| 越界物消耗/封存、封印契、赔偿收据、证据 | `stat_data.行囊` |
| 灵石、声望、士气等实际损耗 | `stat_data.资源` |
| 弟子伤害、信任、长期差事 | `stat_data.名册` |
| 封禁阵占用、设施损坏、重建进度 | `stat_data.设施` |
| 敌视、断市、公署施压、商业恢复 | `stat_data.势力` / `宗门榜` / `渠道队` |
| 世界级伤痕与后续走向 | `stat_data.主线` / `山门事` |

测试中的成功偿业样例投影为：`天道.状态='戴罪'` 且 `案` 仍是 `D5-二向箔`；越界残片在 `行囊` 变为 `已消耗`；新增 `封越界契`；`牵扯.青州天道` 记禁启约束；`日务` 记看守/救济义务；灵石只以绝对余额 `210` 体现实际补救成本。

### 2.3 CardApp / JSR 只做减法

已改 embedded CardApp `index.js`，并从同一源码重基两份 JSR runtime：

- `initStatData` 不再初始化 `天道.缓和`；
- `normalizeStatData` 不再透出 `mitigated` 或任何灵石缓和计数；
- `gateLine` 只显示 `｜天道:<状态>·<案>`；不再有「缓 n 石」；
- 未新增 namespace、UI、按钮、货币、功德/业力数值；
- `stateNamespaces` 仍为 `['zongmen_ui']`；
- `card_app.files` 仍为 71；
- `extensions.tavern_helper.scripts[0].content` 与 `extensions.TavernHelper_scripts[0].content` 字节一致。

旧聊天如果已有 `stat_data.天道.缓和`，当前策略是**兼容忽略**：不继续透出、不回显、不把它当作机制输入；不主动重写既有聊天。

### 2.4 patcher / PNG / seed / manifest

`tests/cardapp-repro/patch-tiandao-card.mjs` 已改为偿业版本，并具备：

- 对旧「破财消灾」块或当前块做整段替换，幂等；
- 同步 embedded book、seed world、CardApp、两份 JSR；
- 更新 `.seed-manifest.json` 中世界书 payload 的 sha256/bytes；
- 保持 PNG 非 `tEXt` 图像 chunk 不变。

当前指纹：

- scaffold PNG sha256：`8f9f1042beb8d9caa89bc18491131785fe23e3b10fc290fef379b5256ab61ec8`
- seed world sha256：`4a0a18c002f8ce4f3f9ece502b714cd8869b78b9f88beac09381d32d971d200d`
- seed manifest 中世界书 payload：`sha256=4a0a18c002f8ce4f3f9ece502b714cd8869b78b9f88beac09381d32d971d200d`，`bytes=1805811`
- PNG 非 `tEXt` chunk 聚合 hash 仍为测试钉住的 `7c71443bfe51ba119f3503e0c8539666c37e94b316d0eff4edf8531b37c15ad9`

patcher 二次运行后 PNG/world/manifest 三个 sha256 完全不变，幂等性已实测。

## 3. 触发与升级链路现状

### 3.1 触发链路

1. 玩家行动进入聊天楼层；
2. 服务端组装提示词时调用 core WI 引擎；
3. uid `948` 作为 constant + ignoreBudget 条目进入上下文；
4. 模型根据条目判断是否实际行动构成三大禁区之一；
5. 触发后用 `_.set` 写 `stat_data.天道` 与自然账簿；
6. CardApp 门线在状态非「平静」时回显 `天道:<状态>·<案>`。

注意：静态测试只能证明 uid `948` 在上下文中，不能证明真实模型一定不会罚普通「俺寻思」或一定会正确裁决语义越界。

### 3.2 seed pool 升级链路

第二轮已建立的 provenance-aware migration 保持有效：

- 只有 pool 内旧 manifest 指纹、当前字节、shipped 新字节三重精确匹配时才迁移旧 release world；
- 旧字节备份进 `_seed/_retired/`；
- operator-modified pool 不覆盖，只报告 stale；
- 已物化到账号目录的同名世界书绝不自动改写；
- 新注册账号经真实 server 回归验证能拿到偿业版 uid `948`。

base-world fixture 仍精确还原官方 pre-tiandao 字节 `9226a722cb2224bce63adf5c90ceebf7445b6258771d26a4f263e3fd74cfa693`，说明本轮替换没有破坏升级对照夹具。

## 4. 测试与验收结果

### 4.1 先红后绿

先把契约测试改成偿业目标态，未改实现前运行：

```bash
node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs
```

结果：`7 pass / 4 fail`。失败项为：

1. `starter card has no retired spirit-stone mitigation mechanism or extra UI surface`；
2. `tiandao entry is a synchronized budget-proof constant in embedded and seeded books`；
3. `CardApp ledger records compensation in natural books exactly once and projects only status plus case`；
4. `both JSR runtimes carry the same tiandao-aware card code without the retired mitigation counter`。

这证明新测试确实能抓住旧灵石机制，而不是写完后立即通过的空断言。

### 4.2 最终验收

全部真实运行，非摘录自旧结果：

| 命令 | 结果 |
|---|---|
| `node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs` | **11/11 pass** |
| `node tests/cardapp-repro/rebuild-card-png.mjs --check` | **pass**；两份 JSR 字节一致、`card_app.files=71`、非 `tEXt` 图像 chunk 不变、bundle 可解析 |
| `node --test packages/core/tests/world-info.test.mjs packages/core/tests/wi-trace.test.mjs packages/core/tests/mvu-settle.test.mjs` | **80/80 pass** |
| `cd apps/server && node --test tests/seed-pool.test.mjs tests/embedded-world-heal.test.mjs` | **22 pass / 3 skipped / 0 fail** |

3 个 skip 均为既有前置条件：缺少 `apps/web/dist`，测试输出提示需先构建 web；与本轮改动无关。

### 4.3 关键行为断言

最终测试覆盖：

- embedded/seed uid `948` 逐字一致，且 constant/ignoreBudget 同步；
- 普通俺寻思、体系越界语义、强闯边界语义、灭世浩劫语义下 uid `948` 都能进入静态扫描结果；
- `normal/swipe/regenerate/continue` trigger 类型下 uid `948` 均在场；
- compact lore budget 下 uid `948` 与状态契约 uid `900` 同时存在；
- 成功偿业落账为「戴罪 + 同案保留 + 越界物封存/契 + 天道契约/监视 + 长期日务 + 绝对余额损耗」；
- 同一批绝对值命令重复投影不重复扣资源、不重复新增封存契/牵扯/日务；
- 分支重放只重放当前分支命令，未偿业分支不混入戴罪、封印契、契约或修复义务；
- 门线显示 `｜天道:戴罪·D5-二向箔`，不显示 `缓 n 石`；
- 反向断言禁止 uid `948` 含「100 灵石 / 付给天道 / 缓和费 / stat_data.天道.缓和 / 缓 n 石 / 花钱推迟天命」等旧机制；
- server MVU 对同一批偿业绝对值命令第二次投影 `modified=false`。

## 5. 本轮负向注入与还原

### 注入 1：恢复灵石缓和状态

操作：直接临时改 PNG 内 CardApp `initStatData`，把 `'天道'` 初始对象恢复出 `'缓和': 0`；不改测试。随后运行同两份 contract 测试。

结果：命令 exit=`1`，`9 pass / 2 fail`。失败项：

- `starter card has no retired spirit-stone mitigation mechanism or extra UI surface`；
- `CardApp ledger records compensation in natural books exactly once and projects only status plus case`。

首个失败断言明确为：`initStatData must not seed 天道.缓和`。

随后用事前备份恢复 PNG。

### 注入 2：删除封存/契约约束

操作：临时从 embedded + seed uid `948` 同步删除「封是拆毁、封印、缴出或主动束缚越界力量/知识/器物；枷是立可被世界执行的天道契约……」这段约束；不改测试。随后运行同两份 contract 测试。

结果：命令 exit=`1`，`10 pass / 1 fail`。失败项：

- `tiandao entry is a synchronized budget-proof constant in embedded and seeded books`。

失败原因正是不再匹配 `/拆毁、封印、缴出或主动束缚越界力量\/知识\/器物/`。

随后用事前备份恢复 PNG/world/manifest。

### 还原后复测

还原后重新运行：

- contract：**11/11 pass**；
- rebuild check：**pass**；
- core MVU/WI 三套：**80/80 pass**；
- server seed-pool + embedded-world-heal：**22 pass / 3 skipped / 0 fail**。

还原后的三个文件 sha256 与注入前一致：

```text
8f9f1042beb8d9caa89bc18491131785fe23e3b10fc290fef379b5256ab61ec8  apps/server/default/scaffold/characters/我没想当掌门啊.png
4a0a18c002f8ce4f3f9ece502b714cd8869b78b9f88beac09381d32d971d200d  apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json
89df23e2fb9cc4b2723bd85f31cd6ea5b4c641d72baa20f7f069951d960e0831  apps/server/default/_seed/.seed-manifest.json
```

## 6. 明确未验与边界

- **未调用真实 LLM。** 不知道真实模型在具体预设、温度、模型供应商下是否稳定遵守「普通不罚 / 三区触发 / 先止实偿 / 同案不重复结算」。本报告不声称真实模型已验证。
- 静态 WI 扫描只证明 uid `948` 在上下文；它不证明模型不会误判普通俺寻思，也不证明模型一定会写出理想叙事。
- 未触碰生产 `data/`、既有聊天、SillyTavern 预设/OutputPreprocessing、日务解析器或 Utopinn 宿主运行时。
- 账号内已物化世界书不会被自动改写；只有 seed pool migration 影响未来新账号 provisioning。
- `apps/server/default/content/default_我没想当掌门啊.png` 仍不是本轮源：`default/content/index.json` 未声明它，scaffold 卡才是新账号种子源。
- 旧聊天中如已存在 `天道.缓和`，只会作为惰性历史数据被忽略；本轮不迁移、不清洗、不重写既有聊天。

## 7. 交付物索引

- 真实改动后 uid `948`：`.deliverables/tiandao/world-entry-948-after.txt`
- 改动前 uid `948` 快照：`.deliverables/tiandao/world-entry-948-before.txt`
- 汇总：`.deliverables/tiandao/change-summary.md`
- patcher：`tests/cardapp-repro/patch-tiandao-card.mjs`
- 契约测试：`tests/cardapp-repro/tiandao-contract.test.mjs`、`tests/cardapp-repro/starter-card-contract.test.mjs`
