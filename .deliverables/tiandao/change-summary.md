# change-summary — card-tiandao-trigger-mitigation

## 本轮方向

本轮按用户纠正执行：**不是提高天道门槛，也不是新增谨慎判定层，而是把触发标准回正为卡里原有的三大绝对禁区**。上一轮误加的“意图不算、口嗨不算、未真正实施不算、实际能力已越过才算、宁可漏判不可错罚、世界已消化不算”等二次判定已全部删除。

保留的只有一条原方向的轻量表述：普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回。它没有被扩成谨慎清单。三大禁区、阶段一/二、降伏天道奖励逐字不动；「偿业」保留“先止、实偿、留疤、缓敌”和后续玩法，不退回灵石缓和。

## uid 948 当前定稿

1. 删除 uid `948` 顶部误加的总原则：
   `天道不为审判或扫兴，只为世界接住极大想象力：意图不算、口嗨不算、已由世界自行消化的局部冲突不算；宁可漏判，不可错罚。`
2. 【哨戒落账】回到简短四点：
   - 常驻尺只供每轮衡量，不等于已触发；
   - 普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回；
   - 唯有触犯三大绝对禁区才启动天道纠正；
   - 触发后把后果写成世界接招的大冲突，并按要求落账、同案不重复结算。
3. 【偿业】保留增趣表述：封存物可成为后续钥匙，契约带来交易/限制/新势力，救灾与守界长出弟子戏、支线与势力戏。
4. 旧灵石缓和机制未回归。

## 宗门排行榜核查与最小断点修复

排行榜不是新增系统，也不是只有一次性剧情：卡内已有 `initStatData` 三榜初始化、总簿青州页三榜 UI、D30/60/90… 例行放榜提示，以及 uid `1078/1111/1093` 的世界书链路。

发现并修复的真实断点：CardApp `applySetLine` 原先只把一层智能数组当作数组路径处理；`stat_data.宗门榜.声望榜.云栖宗` 这种“榜名 → 宗名”的二层路径不会落到榜数组，模型按世界书写账后面板读不到。现在：

- uid `1111` 明确 `N 用宗名，写全四字段`；
- `applySetLine` 支持三榜按宗名寻址，重复写同宗不新增重复行；数字下标旧写法仍兼容；
- uid `1093` 岁终放榜事件新增“状态口径”：开写前必须读 `stat_data.宗门榜` 与本年名册/势力/资源/设施实绩，账上不是第三十七位就不许照抄第三十七位。

这不是跨服排行榜，也没有重构玩法系统；只是修通已有状态、叙事和总簿展示链路。

## 同步产物

- `apps/server/default/scaffold/characters/我没想当掌门啊.png`
  - embedded world book uid `948` 与 seed world 逐字一致；
  - embedded uid `1078/1111/1093` 与 seed world 对应条目逐字一致；
  - CardApp/JSR 两份 runtime 保持字节一致；
  - `card_app.files=71`；
  - PNG 非 `tEXt` 图像 chunk 保持原 hash。
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json`
  - uid `948/1111/1093` 已同步。
- `apps/server/default/_seed/.seed-manifest.json`
  - 世界书 payload 更新为 `sha256=ba89762fcc533e14f6acb848835c21c5497256470d48f22b86588f0d66c2d057`，`bytes=1806448`。
- `tests/cardapp-repro/patch-tiandao-card.mjs`
  - 幂等删除上一轮误加高门槛句；
  - 同步天道、榜写法、岁终状态口径、embedded/seed/JSR/manifest。
- `.deliverables/tiandao/world-entry-948-after.txt`
  - 已更新为真实 embedded/seed uid `948` 产物。

## 测试改动

- `tiandao-contract.test.mjs`：删除上一轮高门槛谨慎清单断言；现在钉住三大禁区原文、简短哨戒、误加谨慎条件不存在、偿业增趣句存在、旧灵石机制未回归。
- `starter-card-contract.test.mjs`：新增排行榜链路回归：三榜 43 家开谱、经营状态可伴随榜行写账、按宗名写账幂等、数字下标兼容、normalize/rankRows/renderRank/buildHints 可读、uid `1078/1111/1093` embedded/seed 同步。
- `seed-pool.test.mjs`：迁移断言改成原三条禁区版本；base-world fixture 继续精确还原官方 pre-tiandao 字节。

## 未验

- 未调用真实 LLM；静态断言和 runtime 投影测试只证明条文、打包与状态链路正确，不证明模型线上稳定遵守。
- 未触碰生产 `data/`、既有聊天、SillyTavern 预设/OutputPreprocessing、日务解析器、Utopinn 宿主运行时或 `pnpm-workspace.yaml`。
