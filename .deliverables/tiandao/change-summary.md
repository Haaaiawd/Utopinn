# change-summary — card-tiandao-trigger-mitigation

## 本轮方向

本轮是用户对体验基调的纠正，不是机制重做：天道不是审判系统，也不是用来扫兴的惩罚闸门；它是世界为极大想象力「接招」的机制。触发门槛必须高，宁可漏判，不可错罚；普通脑洞、玩梗、口头威胁和未实施的越界计划不能因“看起来离谱”而触发。

「偿业」方向保持不变，没有回到花钱缓和方案；本轮只把偿业从“受罚/交作业”的语感改成“越界冲突后重新谈世界怎么继续”的后续玩法。

## 规则文本改动

uid `948` 的三大禁区定义、阶段一/二叙事框架、最终降伏天道奖励均未改。实际改动只在三处：

1. **【天道原则】附近新增一句总原则**
   `天道不为审判或扫兴，只为世界接住极大想象力：意图不算、口嗨不算、已由世界自行消化的局部冲突不算；宁可漏判，不可错罚。`

2. **【哨戒落账】补足高门槛与反例**
   - 普通「俺寻思」、荒诞产业、钻空子、玩梗、口头威胁、未真正实施的越界计划均不触发；
   - 能由世界自我修正、圆成喜剧/新事件/新规矩的局部冲突，先让世界接住；
   - 只有实际能力与行动已明确越过三大禁区之一，才宣布触发；
   - 即便触发，也先让具体角色、势力或异象接招，写成新的冲突与戏，不写“你违规了，系统处罚你”。

3. **【偿业】改成衍生玩法表述**
   - 保留先停止越界、实偿、留疤、缓敌、自然账簿落账与同案不重复结算；
   - 明确偿业不是受罚或交作业，而是重新谈世界怎么继续；
   - 「戴罪」表示天道仍在盯这场大戏，不是道德判词；
   - 封存物可成为后续钥匙，契约带来交易/限制/新势力，救灾与守界长出弟子戏、支线与势力戏；
   - 仍要求真实代价与不可逆代价，不变成免费回档。

## 同步产物

- `apps/server/default/scaffold/characters/我没想当掌门啊.png`
  - embedded world book uid `948` 已同步上述文本；
  - CardApp/JSR 未扩新 UI、未改 namespace；两份 JSR runtime 保持字节一致；
  - `card_app.files=71`；
  - PNG 非 `tEXt` 图像 chunk 保持不变。
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json`
  - seed world uid `948` 与 embedded 书逐字一致。
- `apps/server/default/_seed/.seed-manifest.json`
  - 世界书 payload 更新为 `sha256=cf12a842b1dd1c65a863ccc4747cc335facc1dcea9c0caabb7a34eeb4e8dd291`，`bytes=1806521`。
- `tests/cardapp-repro/patch-tiandao-card.mjs`
  - patcher 幂等同步总原则、哨戒落账、偿业文本及 embedded/seed/JSR/manifest。
- `tests/cardapp-repro/tiandao-contract.test.mjs`
  - 新增高门槛、意图/口嗨不算、世界自我修正优先、边界反例、偿业衍生玩法的静态断言；
  - 新增低门槛/纯惩罚措辞的反向断言；
  - 继续禁止旧灵石机制。
- `tests/cardapp-repro/starter-card-contract.test.mjs`
  - 继续钉住无旧灵石机制、无额外 UI/namespace、`card_app.files=71`。
- `apps/server/tests/seed-pool.test.mjs`
  - seed 升级链路断言新账号/迁移池拿到高门槛增趣版 uid `948`；
  - base-world fixture 会剥离本轮新增总原则，以保持官方 pre-tiandao 字节对照不被污染。
- `.deliverables/tiandao/world-entry-948-after.txt`
  - 已更新为真实 embedded/seed 产物。

## 验证摘要

- 先改测试、未同步产物时运行 contract：**10 pass / 2 fail**，确认新增断言能红。
- `node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs`：**12/12 pass**
- `node tests/cardapp-repro/rebuild-card-png.mjs --check`：**pass**
- `node --test packages/core/tests/world-info.test.mjs packages/core/tests/wi-trace.test.mjs packages/core/tests/mvu-settle.test.mjs`：**80/80 pass**
- `cd apps/server && node --test tests/seed-pool.test.mjs tests/embedded-world-heal.test.mjs`：**22 pass / 3 skipped / 0 fail**；3 个 skip 是既有缺少 `apps/web/dist` 前置条件。
- patcher 二次运行后 PNG/world/manifest 三个 sha256 不变，幂等。
- 负向注入已实测：
  - 删除高门槛总原则：**10 pass / 2 fail**，还原后 **12/12 pass**；
  - 把偿业改成纯惩罚/扣完即结束：**10 pass / 2 fail**，还原后 **12/12 pass**。

## 未验

- 未调用真实 LLM；静态断言只证明条文存在、打包同步与落账投影正确，不证明模型已稳定遵守。
- 未触碰生产 `data/`、既有聊天、SillyTavern 预设/OutputPreprocessing、日务解析器、Utopinn 宿主运行时或 `pnpm-workspace.yaml`。
- 账号内已物化世界书不会被自动改写；seed pool migration 只影响未来新账号 provisioning。
