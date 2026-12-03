# 天道触发标准回正 + 宗门排行榜链路核查报告

分支：`feat/card-tiandao-trigger-mitigation`
PR：https://github.com/Haaaiawd/Utopinn/pull/84
对象卡：`apps/server/default/scaffold/characters/我没想当掌门啊.png`
结论状态：**本地静态条文、打包一致性、账目投影、seed 升级链路、排行榜状态链路已验；真实模型表现未验；未合并、未部署。**

## 0. 本轮性质：回正，不是提高门槛

用户本轮纠正的核心不是“把门槛再抬高”，而是：

- 卡里原本已经规定只有非常巨大的天道级越界才触发；
- 一般脑洞、玩梗、奇葩产业、局部乌龙、钻制度空子本来就不触发；
- 不要在原三条之外再加一套“谨慎判定”。

因此本轮已删除上一轮误加的解释层：

- `意图不算、口嗨不算`；
- `口头威胁、未真正实施的越界计划，均不触发`；
- `只有实际能力与行动已明确越过...`；
- `已由世界自行消化的局部冲突不算`；
- `宁可漏判，不可错罚`；
- `天道不为审判或扫兴，只为世界接住极大想象力` 总原则句。

保留的轻量表述只有：普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回。它没有扩成谨慎清单。

## 1. uid 948 最终触发标准

uid `948` 现在的触发标准就是原三大绝对禁区，原文未改：

1. `体系越界 / 降维打击`；
2. `强闯边界 / 执意离境`；
3. `灭世浩劫 / 生灵涂炭`。

以下原有框架也未改：

- 阶段一「青州皆敌」；
- 阶段二「天命之子」；
- 七日绝对保护期与巅峰对决；
- 正面打穿围剿后降伏天道、获得【天道的通行证】。

【哨戒落账】当前是简短四点：

1. 常驻尺只供每轮衡量，不等于已触发；
2. 普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回；
3. 唯有触犯上述三大绝对禁区，才启动天道纠正；
4. 触发后写成世界接招的大冲突，明确禁区、阶段一落地方式，并用 `_.set` 落账；同案不重复宣布、重复结算。

【偿业】保留当前增趣表述：

- 不是受罚或交作业，而是越界冲突后重新谈世界怎么继续；
- 先停止越界，付同等量级代价：补偿受灾者、封存越界力、立契受枷；
- 灵石只能换补救所需人事物，不能直接付给天道赎罪；
- 成立则「青州皆敌」降「戴罪」，围杀变监视、断市、排斥；
- 封存物可成为后续钥匙；契约带来交易、限制或新势力；救灾与守界长出弟子戏、支线与势力戏；
- 必留一项不可逆代价；只交钱、假封存、暗地继续用均不成立。

真实产物：`.deliverables/tiandao/world-entry-948-after.txt`。

## 2. 宗门排行榜链路核查结论

排行榜不是新造系统，也不是只有一次性剧情。卡内已有完整链路：

1. **状态初始化**：`initStatData` 初始化 `stat_data.宗门榜` 三榜（实力/财富/声望），每榜 43 家，本宗以“新”垫底；
2. **世界书底册**：uid `1078` 提供宗门全谱/三榜底册；
3. **更新规则**：uid `1111` 规定榜随剧情动、全谱开榜、D30/60/90… 例行放榜、升降产出“仙盟放榜”报文；
4. **岁终事件**：uid `1093` 是第 355 天岁终放榜事件；
5. **面板展示**：总簿青州页 `renderRank` 有三榜 tab、本宗高亮、差分提示；
6. **日进提示**：`buildHints` 在 D30/60/90… 且榜存在时提示“今日仙盟放榜，青州页看榜”。

### 发现并修复的真实断点

`applySetLine` 原先只支持一层智能数组路径。世界书要求写：

```js
_.set('stat_data.宗门榜.声望榜.云栖宗',{...});
```

这是“宗门榜 → 声望榜 → 云栖宗”的二层路径，原先不会落到榜数组，导致模型即使按规则写账，总簿也读不到。已做最小修复：

- `applySetLine` 支持三榜按宗名寻址；
- 同宗重复写账会更新同一行，不产生重复行；
- 数字下标写法保持兼容；
- uid `1111` 明确 `N 用宗名，写全四字段`；
- uid `1093` 增加“状态口径”：开写前先读 `stat_data.宗门榜` 与本年名册、势力、资源、设施实绩；账上不是第三十七位就不许照抄第三十七位。

未做的事：没有虚构跨服排行榜，没有把排行榜改成新系统，没有顺手重构玩法。

## 3. 同步产物

- PNG embedded world book uid `948` 与 seed world uid `948` 逐字一致；
- PNG embedded uid `1078/1111/1093` 与 seed world 对应条目逐字一致；
- uid `948` 在 embedded 中为 `constant=true`、`extensions.ignore_budget=true`；
- uid `948` 在 seed 中为 `constant=true`、`ignoreBudget=true`；
- CardApp/JSR 两份 runtime 字节一致；
- `card_app.files=71`；
- PNG 非 `tEXt` 图像 chunk hash 仍为：`7c71443bfe51ba119f3503e0c8539666c37e94b316d0eff4edf8531b37c15ad9`；
- seed manifest 世界书 payload 为：
  - `sha256=ba89762fcc533e14f6acb848835c21c5497256470d48f22b86588f0d66c2d057`
  - `bytes=1806448`

patcher 最终输出：

```text
wrote patched PNG + seeded world + seed manifest
tiandao patch markers: {
  constant: true,
  ignoreBudget: true,
  compensation: true,
  legacyHighBarRemoved: true,
  originalThreeForbiddenZones: true,
  funFirstCompensation: true,
  noSpiritStoneCounter: true,
  chosenOneCondition: true,
  indexTiandao: true,
  gate: true,
  boardNameAddressing: true,
  yearEndReadsState: true,
  manifestSynced: true
}
```

patcher 二次运行前后 PNG/world/manifest 三个 sha256 完全不变：

```text
IDEMPOTENT: PNG/world/manifest hashes unchanged
```

最终文件 hash：

```text
25a062007ab9c970f2d83f067900204003df4277adfdde5ed636163cd9bfdcc9  apps/server/default/scaffold/characters/我没想当掌门啊.png
ba89762fcc533e14f6acb848835c21c5497256470d48f22b86588f0d66c2d057  apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json
45fb557628989e6afa8e3c41d927a4ab368db187a354436edafb0ea4eaf3168b  apps/server/default/_seed/.seed-manifest.json
```

## 4. 验收结果

### 4.1 contract

命令：

```bash
node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs
```

真实结果：

```text
ℹ tests 13
ℹ pass 13
ℹ fail 0
ℹ skipped 0
```

覆盖点包括：

- 三大禁区原文仍在；
- 上一轮误加谨慎条件不存在；
- 偿业增趣表述仍在；
- 旧灵石机制未回归；
- uid `948` embedded/seed 同步且 `ignoreBudget` 生效；
- compact budget 下常驻天道尺与状态契约同时可进 prompt；
- 天道账目幂等；
- 两份 JSR runtime 一致；
- 排行榜状态链路可写、可读、可显示。

### 4.2 PNG / JSR 重建校验

命令：

```bash
node tests/cardapp-repro/rebuild-card-png.mjs --check
```

真实结果核心输出：

```text
card already patched — verifying on-disk PNG
  ✔ both embedded script copies byte-identical
  ✔ card_app.files count still 71 (got 71)
  ✔ zongmen_ui namespace declared
  ✔ PNG size stays near original (9263936 B)

already-patched card verified — all checks passed
```

### 4.3 core MVU/WI 三套

命令：

```bash
node --test packages/core/tests/world-info.test.mjs packages/core/tests/wi-trace.test.mjs packages/core/tests/mvu-settle.test.mjs
```

真实结果：

```text
ℹ tests 80
ℹ pass 80
ℹ fail 0
ℹ skipped 0
```

其中包括既有修复：`ignoreBudget` 条目不消耗后续普通条目的 lore 预算。

### 4.4 server seed-pool + embedded-world-heal

命令：

```bash
cd apps/server && node --test tests/seed-pool.test.mjs tests/embedded-world-heal.test.mjs
```

真实结果：

```text
ℹ tests 25
ℹ pass 22
ℹ fail 0
ℹ skipped 3
```

3 个 skip 均为既有 `apps/web/dist` 未构建前置条件，不是本轮新增失败。

覆盖点包括：

- 旧 release seed pool 可迁移到当前 uid `948` 版本；
- 新账号 provisioning 能拿到当前版本；
- operator-modified pool 不覆盖；
- 已物化到账号目录的同名世界书不被改写；
- fresh pool manifest 对齐。

## 5. 风险与未验

- 未调用真实 LLM；静态断言、WI 扫描和 runtime 投影只证明条文、打包、预算和账目链路正确，不证明模型线上稳定遵守。
- 岁终放榜仍依赖模型按 uid `1093` 的状态口径读取账上现状；现在已有明确文本和测试钉住，但没有真实生成联调。
- 排行榜修复是 CardApp 内部最小断点修复；未验宿主真实聊天中的完整 LLM → MVU → 总簿闭环。
- 未触碰生产 `data/`、既有聊天、SillyTavern 预设/OutputPreprocessing、日务解析器、Utopinn 宿主运行时或 `pnpm-workspace.yaml`。
