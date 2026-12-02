# 天道触发可靠性 + 灵石缓和后果核查报告

分支：`feat/card-tiandao-trigger-mitigation`  
PR：https://github.com/Haaaiawd/Utopinn/pull/84  
对象卡：`apps/server/default/scaffold/characters/我没想当掌门啊.png`  
结论状态：**本地代码/静态链路已验；真实模型表现未验；未合并、未部署。**

## 1. 真实触发链路

1. 玩家行动进入聊天楼层。
2. `apps/server/src/services/generate-context.js` 组装提示词时，将聊天文本按新到旧序送入 `packages/core` 的世界书引擎 `checkWorldInfo`。
3. 世界书来源经 `mergeLoreSources` 合并；角色主书名来自 `extensions.world` / 内嵌 `character_book` 派生名。
4. 若 `worlds/我没想当掌门啊｜世界书 v1.8.json` 已物化，优先读取该文件；只有在物化文件缺失时，才把卡内 `character_book` 即时转换兜底。
5. 被激活的条目进入 prompt。是否“已经越界”仍由模型根据条目文本裁决；引擎本身没有“ severity counter / 偏离阈值”。
6. 触发后，模型应在正文中写后果，并用 `_.set('stat_data...', ...)` 落账。服务端 MVU settle 与 CardApp 账簿链都按同一批 `_.set` 命令投影；本项目使用**扣除后的绝对余额**，因此同一楼层重复投影不会把同一笔费用再次扣减。
7. 玩家在面板/正文看到后果；本次新增的 CardApp 门线只在 `stat_data.天道.状态` 非「平静」时回显：`天道:<状态>·<案>·缓<n>石`。没有新增 UI 或新 state namespace。

## 2. 原机制为什么可能不触发

### 实测到的静态触发缺口

改动前 uid `948`「底层公理｜青州边界迷雾与天道纠正法则」：

- `constant=false`
- 只靠关键词：`天道`、`青州边界`、`出青州`、`迷雾`、`天道纠正`、`天命之子`、`降维打击`、`毁灭世界` 等
- `preventRecursion=true`

用真实世界书 + core WI 引擎做静态扫描，改动前结果是：

| 输入类型 | uid 948 是否激活 |
|---|---:|
| 普通「俺寻思」经营/玩梗 | 否 |
| 语义降维但不写「降维打击」 | 否 |
| 明确写「降维打击」 | 是 |
| 明确写「离开青州」 | 是 |
| 语义灭世但不写「毁灭世界」 | 否 |
| 明确写「毁灭世界」 | 是 |

因此原机制的关键问题不是“条目写错了”，而是**规则本身经常不在上下文里**：玩家已经把世界玩偏，但只要没说中关键词，模型根本看不到三大禁区与两阶段后果，更谈不上稳定触发。

### 冲突/覆盖核查

全书检索「天道/天命之子/青州皆敌/毁灭世界/降维打击」只命中 uid `36`、`956`、`1004` 与 uid `948`。前三者分别是轮盘框架、系统宿主事件、保险条款事件，均未提供另一套天道纠正后果，也未覆盖 uid `948`；真正的稀释风险来自关键词激活失败与常驻长条目预算挤压，而不是文本冲突。

### 预算层面的第二处隐患

本卡有多个常驻条目；uid `900` 的状态契约很长，按真实 tokenizer 测量会迅速吃光世界书预算。若只把 uid `948` 改成 constant，扩容后的天道条目在预算排序中仍可能被挤掉。因此本次同时设置：

- `constant=true`
- `ignoreBudget=true`（内嵌书为 `extensions.ignore_budget=true`；种子 world 文件为 `ignoreBudget=true`）

这保证天道公理作为边界安全尺至少进入模型裁决上下文。它不等于每轮都触发后果；条目正文明确写了普通玩梗不得借天道惩罚。

## 3. 本次最小改法

### 世界书 uid 948

保留原有三大禁区、两阶段惩戒、降伏天道框架，新增两段操作规则：

- `【哨戒落账：常驻尺，不等于已触发】`
  - 常驻只用于每轮衡量是否越界；
  - 普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，不得借天道惩罚；
  - 只有实际行动满足三大禁区之一才宣布触发；
  - 触发当轮必须写清禁区与阶段一的真实影响，并用 `_.set` 写 `stat_data.天道`；
  - 同一场 `案` 禁止重复宣布、重复收费；
  - 未越红线保持「平静」。

- `【破财消灾：灵石可缓和，不可抹账】`
  - 玩家必须明确选择花钱；
  - 形式可写成供奉天地、赔偿受灾者、委托大派作法赎罪；
  - 首轮至少 100 灵石才有明显缓和，少于 100 只能买短暂喘息；
  - 必须把 `stat_data.资源.灵石` 改成扣除后的新余额，并写 `stat_data.天道.缓和` 累计已付；
  - 效果是降压/推迟/争取窗口，不是抹账：全域围杀可降为排斥、断市、通缉、高价黑市与大派施压；未催生天命之子可推迟至多七天或削弱外援；已诞生的天命之子不能买没；
  - 至少保留一项真实代价；不花钱仍按原双重惩戒推进。

before/after 全文见：

- `.deliverables/tiandao/world-entry-948-before.txt`
- `.deliverables/tiandao/world-entry-948-after.txt`

### CardApp / JSR

只补状态承载与门线回显，不新增 UI：

- `initStatData` 增加默认：
  - `天道: { 状态:'平静', 事由:'', 起:0, 案:'', 缓和:0 }`
- `normalizeStatData` 透出 `tiandao` 字段；
- `gateLine` 在天道非平静时追加：
  - `｜天道:<状态>·<案>·缓<n>石`
- CardApp `index.js` 改动后重基到两份 JSR runtime；两份脚本保持字节一致。
- 未改 `stateNamespaces`，仍是既有 `zongmen_ui`；未新增权限。

### 种子世界书与 manifest

同步修改：

- 卡内 embedded `character_book` uid `948`
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json` uid `948`
- `apps/server/default/_seed/.seed-manifest.json` 指纹

`apps/server/default/content/default_我没想当掌门啊.png` 核查后未作为本次源修改：`default/content/index.json` 没有声明它，`default/scaffold/index.json` 声明的是本次修改的 scaffold 卡；content-manager 规则也是 scaffold 优先。它主要被旧 golden/repro 脚本显式引用，不是新账户种子卡源。

## 4. 缓和费用为什么不会重复扣

本次规则要求写**扣除后的绝对余额**，例如余额 310、支付 100 后写：

```js
_.set('stat_data.资源.灵石',210);
_.set('stat_data.天道.缓和',100);
```

不是写“扣 100”这种增量命令。因此：

- 同一楼层重复渲染/重复 settle：再次写 210，结果仍是 210；
- 重生成/换分支：先回滚到分支 baseline，再重放该分支自己的 `_.set` 行；不会把另一分支或上一轮的同一笔费用叠加；
- 花钱分支与未花钱分支可直接区分：余额与 `stat_data.天道.缓和` 不同。

## 5. 实测结果

### 新增契约测试

命令：

```bash
node --test tests/cardapp-repro/tiandao-contract.test.mjs
```

结果：第一轮为 7/7；第二轮扩展后 tiandao/starter 合计 **10/10 通过**。

覆盖点：

- embedded/seed uid 948 内容一致；
- uid 948 为 constant 且 ignoreBudget；
- 普通「俺寻思」不触发惩罚的反向约束写入条目；
- 语义降维、语义强闯边界、语义灭世（均不依赖原精确触发词）都会让 uid 948 进入 prompt 裁决上下文；
- normal/swipe/regenerate/continue 四类生成触发下均可进入裁决上下文；
- CardApp 落账、重复应用同一批绝对值命令不重复扣费；
- paid/unpaid 分支余额与缓和数可区分；
- 门线能回显活跃天道案与缓和灵石数；
- server MVU settle 重复投影不重复扣费；
- 两份 JSR runtime 字节一致且携带同一改动；
- PNG 非 `tEXt` 图像 chunk 与 git base 字节一致。

### 既有回归

```bash
node tests/cardapp-repro/rebuild-card-png.mjs --check
```

结果：通过。关键输出包括两份脚本字节一致、bundle 可解析、`card_app.files` 仍为 71 个、PNG 大小正常。

```bash
node --test tests/cardapp-repro/starter-card-contract.test.mjs
```

结果：**2/2 通过**。

```bash
cd packages/core && node --test tests/mvu-settle.test.mjs tests/world-info.test.mjs tests/wi-trace.test.mjs
```

结果：**80/80 通过**（新增 ignoreBudget 不消耗后续预算的 synthetic engine test）。

```bash
cd apps/server && node --test tests/seed-pool.test.mjs tests/embedded-world-heal.test.mjs
```

结果：**22 通过 / 3 skipped / 0 fail**。3 个 skip 原因是 `apps/web/dist` 未构建的既有 e2e 前置条件，与本次改动无关；新增的真实注册升级回归不受 SPA 构建影响，已实际执行。


## 5A. 第二轮 Devin Review 复核与修复（2025-12-02）

### Review 1：升级后新账号仍拿旧 seed world —— 成立，已修

复核证据：原 `reconcileSeedPool` 对 payload hash 不符只报 `presumed operator-modified`，而 `seedUserDirectories` 对目标文件 copy-only；因此旧安装升级后新账号会复制旧池书。用 base 版世界书字节重建验证过缺陷：旧书 `1803780` bytes / sha256 `9226a722cb2224bce63adf5c90ceebf7445b6258771d26a4f263e3fd74cfa693`，在新代码修复前只会 stale-report，随后新注册账号拿到 `constant=false, ignoreBudget=false` 的旧 uid 948。

修复采用最小 provenance-aware migration，而不是覆盖用户文件：

- `apps/server/src/services/seed-content.js:365-405` 增加单文件字节指纹校验、同目录原子 rename 发布、旧字节 `_seed/_retired/` 备份。
- `apps/server/src/services/seed-content.js:547-593` 只在“池内旧 manifest 指纹过该文件 + 当前字节仍精确等于旧官方 payload + shipped 源文件精确等于新 manifest”三重 provenance 成立时迁移；否则仍按 operator-modified 报告且不写。
- 迁移成功后推进池内 `.seed-manifest.json`，形成下一次升级链；manifest 本身被运维改坏时无法证明来源，系统退化为只读报告，宁漏勿改。
- 迁移只写 `<dataRoot>/_seed/...`；不会打开或覆盖任何账号目录下已物化世界书。`seedUserDirectories` 的 never-overwrite 边界保持不变。
- `apps/server/src/server-main.js:1143-1145` 将迁移写入启动日志。

回归：

- `apps/server/tests/seed-pool.test.mjs:95-144` 用当前 JSON 字节级重建 base 版 payload，并断言 fixture sha256 必须是 `9226a722...`，防止拿合成文本假装旧版本。
- `apps/server/tests/seed-pool.test.mjs:687-711` 真实启动 server：预置 base 版 `_seed` 池 → boot 迁移 → 调 `/api/users/register` → 新账号拿到 `constant=true / ignoreBudget=true`、含缓和与正确天命条件的 uid 948。
- `apps/server/tests/seed-pool.test.mjs:796-849` 证明迁移幂等、旧字节被备份、已有用户书 byte-identical 不动。
- `apps/server/tests/seed-pool.test.mjs:852-872` 证明 operator-modified pool 文件不迁移、不覆盖，只报告 stale。

### Review 2：“天命之子”升级条件主客体写反 —— 成立，已修

原 uid 948 阶段二条件是“若世界意志围剿仍压不住玩家”。第一轮新增哨戒段误写成“玩家仍压不住世界意志”。本轮统一为原文方向：

```text
若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子' ...
```

同步面：

- embedded PNG `character_book`；
- seed world JSON；
- `tests/cardapp-repro/patch-tiandao-card.mjs:35-50`：patcher 遇到已有 `RULE_MARK` 不再直接返回；会发现并纠正错误句，若正确句/错误句都不在则 throw 防漂移；
- `.seed-manifest.json` 已按新世界书重新生成；
- PNG/两份 JSR 已重打。

防反转断言在 `tests/cardapp-repro/tiandao-contract.test.mjs:91-92` 与注册回归 `apps/server/tests/seed-pool.test.mjs:699-700`：正确句必须存在，错误句必须不存在。

### Review 3：`ignoreBudget` 常驻天道仍挤占状态契约 —— 成立，已修

复核证据：原 `checkWorldInfo` 先把 `entry.content` 追加进累计文本，之后才在 `!entry.ignoreBudget` 时做预算拒绝；因此 exempt 条目自己不会被拒绝，却仍消耗后续非 exempt 条目的预算。掌门卡真实 token 量级：uid 1085 约 553、uid 948 约 1737、uid 900 状态契约约 6694、uid 940 约 310。用紧凑 lore budget 8000 做对照：不计 uid 948 时 1085+900 可共存；计入后被挤掉的是低 order 的 uid 900。

选择修共享引擎而非压缩文案：uid 948 需要保留禁区、落账、缓和等完整规则，而 `ignoreBudget` 的语义本来就应是“不消耗 lore budget”。修复为 `packages/core/src/world-info/engine.ts:483-538`：只有非 `ignoreBudget` 条目追加到 `newBudgetedContent`；exempt 条目仍照常进入 `worldInfoBefore`，只是不参与后续预算计数。递归扫描的既有 upstream 行为未顺手改。

回归：

- `packages/core/tests/world-info.test.mjs:202-214` synthetic engine test：500-token exempt 条目不再挤掉 60-token 普通条目。
- `tests/cardapp-repro/tiandao-contract.test.mjs:120-128` 真实掌门卡 + 真实 core WI 引擎 + compact budget 8000：uid 948 与 uid 900 必须同时激活。
- core WI/MVU 全量相关测试 80/80 通过，证明既有 `ignoreBudget` 放行行为、分组、递归、timed effects 未坏。

### 三项负向注入 / 还原

以下均为真实执行结果，不是推断：

1. seed migration：临时把 migration provenance 条件改为 `false && ...`。
   - 注入后：`reconcile: unchanged prior-release world payload migrates...` 失败，`the proven prior-release world must migrate`，`0 !== 1`（exit 1）。
   - 还原后：同一 focused test 通过，1/1 pass，exit 0。
2. 天命条件反转：临时调换 patcher 的 wrong/right 常量并重打产物。
   - 注入后：`tiandao entry is a synchronized budget-proof constant...` 失败，实际文本含“玩家仍压不住世界意志...”，不满足正确句 regex（exit 1）。
   - 还原 patcher 并重打产物后：同一 focused test 通过，1/1 pass，exit 0。
3. ignoreBudget 计数：临时恢复“exempt 文本也追加进预算累计”并重建 core。
   - 注入后：真实掌门卡 compact-budget test 失败，输出 `state contract uid 900 displaced under compact budget; activated=1085,948,940`（exit 1）。这正是 before 行为。
   - 还原并重建 core 后：同一 focused test 通过，1/1 pass，exit 0；after 行为为 uid 948 与 uid 900 同时激活。

## 6. 分层结论

### 实测

- 静态/core WI 引擎：uid 948 改后会在普通与三类语义越界输入下进入 prompt 裁决上下文。
- 静态/core WI 引擎：normal/swipe/regenerate/continue 下均可进入。
- CardApp helper 级账目：`stat_data.资源.灵石` 与 `stat_data.天道.缓和` 可真实落账；重复应用绝对值命令不会重复扣费。
- core MVU settle：同一文本重复投影幂等。
- PNG 打包：非 tEXt 图像数据未变；两份 JSR copy 字节一致。

### 代码核过

- 新账户种子链使用 scaffold 卡 + `_seed` 世界书；两者本次已同步。
- 若物化 world 文件缺失，运行时可用卡内 embedded book 兜底。
- 已物化的同名 world 文件优先于 embedded fallback。

### 未验 / 限制

- **真实模型是否严格遵守“普通玩梗不惩罚、严重越界才触发”未验**；本次没有调用真实 LLM。静态测试只能证明规则进入裁决上下文、且条文中存在明确否定约束。
- 换预设/换模型后的实际叙事表现未验；世界书链路本身不依赖某个 ST 预设，但模型服从度不可静态保证。
- 开局忘连 API 与本次世界书触发链无关，未做在线联调。
- 既有聊天与账号目录下已经物化的同名 world 文件仍优先且不会被自动覆盖；本次只迁移 `<dataRoot>/_seed` 池内可证明未修改的旧官方 payload。旧安装升级后的**新账号**会使用迁移后的 pool payload；既有账号既有书不自动改写，这是刻意保留的用户数据边界。
- 未合并 PR，未部署。
