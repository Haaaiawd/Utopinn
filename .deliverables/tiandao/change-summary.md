# change-summary — card-tiandao-trigger-mitigation

## 本轮方向

旧「破财消灾：灵石可缓和，不可抹账」方案已被用户否决并移除；uid `948` 现改为「偿业：天道不收钱」。灵石只能购买救灾、材料、阵法、人力等补救所需人事物，不能作为付给天道的赎罪价码。

## 改动文件

- `apps/server/default/scaffold/characters/我没想当掌门啊.png`
  - embedded world book uid `948` 删除灵石付款、100 灵石阈值、`stat_data.天道.缓和`、付钱推迟天命等旧表述；
  - uid `948` 替换为偿业规则：先停止越界，补偿受灾者、封存越界力、立契受枷；成立最多把「青州皆敌」降为「戴罪」；天命未生可止，已生不抹，只可断援、隔离或留谈判口；
  - 哨戒落账示例删除 `'缓和':0`，`天道` 只保留 `状态/事由/起/案`；
  - CardApp `initStatData` 不再初始化 `天道.缓和`；`normalizeStatData` 不再透出 `mitigated`；`gateLine` 只显示 `｜天道:<状态>·<案>`；
  - 两份 JSR runtime 从同一 CardApp 代码重基，保持字节一致；
  - PNG 非 tEXt 图像 chunk 保持不变，`card_app.files=71`。
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json`
  - 同步 uid `948` 的 constant/ignoreBudget/content，与 embedded 书逐字一致。
- `apps/server/default/_seed/.seed-manifest.json`
  - 更新世界书 payload 指纹：`sha256=4a0a18c002f8ce4f3f9ece502b714cd8869b78b9f88beac09381d32d971d200d`，`bytes=1805811`。
- `tests/cardapp-repro/patch-tiandao-card.mjs`
  - patcher 改为偿业版本；幂等同步 embedded PNG、seed world、CardApp、两份 JSR 与 manifest。
- `tests/cardapp-repro/tiandao-contract.test.mjs`
  - 删除“100 灵石换缓和”“缓100石”等旧断言；
  - 新增戴罪状态、同案保留、越界物封存/契约/长期义务落账断言；
  - 保留并扩展绝对值命令重复投影幂等、分支不串账、compact budget、trigger type 覆盖；
  - 新增反向断言：不得含 100 灵石、付给天道、缓和费、`stat_data.天道.缓和`、缓 n 石、付钱推迟天命等旧机制。
- `tests/cardapp-repro/starter-card-contract.test.mjs`
  - 新增无旧灵石机制、无额外 UI/namespace 的反向契约。
- `apps/server/tests/seed-pool.test.mjs`
  - base pool 升级与 reconcile 测试改为断言新账号/迁移池拿到偿业版 uid `948`，并反向禁止旧灵石机制。
- `.deliverables/tiandao/world-entry-948-after.txt`
  - 已更新为真实 embedded 产物。
- `.deliverables/tiandao/REPORT.md`
  - 已更新为本轮实施、验收、负向注入与限制说明。

## 行为变化

- 天道公理仍是 constant + ignoreBudget 的常驻裁决尺；常驻不等于触发。
- 普通「俺寻思」不罚；只有三大禁区进入后果裁决。
- 触发后仍先写 `青州皆敌`，围剿压不住才推进 `天命之子`；降伏天道拿通行证框架不变。
- 缓和不再收钱，改为偿业：先停止越界，再付同等量级真实代价。
- 成立时 `天道.状态` 可降为 `戴罪`，但同一场 `案` 保留；围杀变监视、断市、排斥，伤痕不抹。
- 未诞生天命之子可因真正完成止业而不生；已诞生不抹、不削弱七日保护，只可断援、隔离或留谈判口。
- 代价落进既有自然账簿：`行囊` 记越界物消耗/封存契，`牵扯` 记天道契约/监视，`日务` 记修复/守界/看守义务，`资源/设施/名册/势力/渠道队/主线` 记实际代价。
- 灵石只有明确用于救灾、材料、阵法、人力等补救时才扣，并写扣除后绝对余额。
- 旧聊天若已有 `天道.缓和`，只兼容忽略，不继续写入或回显，也不主动重写历史。

## 验证摘要

- `node --test tests/cardapp-repro/tiandao-contract.test.mjs tests/cardapp-repro/starter-card-contract.test.mjs`：**11/11 pass**
- `node tests/cardapp-repro/rebuild-card-png.mjs --check`：**pass**
- `node --test packages/core/tests/world-info.test.mjs packages/core/tests/wi-trace.test.mjs packages/core/tests/mvu-settle.test.mjs`：**80/80 pass**
- `cd apps/server && node --test tests/seed-pool.test.mjs tests/embedded-world-heal.test.mjs`：**22 pass / 3 skipped / 0 fail**；3 个 skip 是既有缺少 `apps/web/dist` 前置条件
- patcher 二次运行后 PNG/world/manifest 三个 sha256 不变，幂等。
- 负向注入已实测：恢复 `天道.缓和` 导致 2 个新测试失败；删除封存/契约约束导致 1 个新测试失败；还原后 contract、rebuild、core、server 全部转绿。

## 未验

- 未调用真实 LLM；模型服从度、普通俺寻思是否绝对不罚、三类语义越界是否稳定进入正确叙事裁决仍未验。
- 未触碰生产 `data/`、既有聊天或线上容器；账号目录内既有已物化同名 world 文件不会自动更新。
- 未改 SillyTavern 预设/OutputPreprocessing、日务解析器、Utopinn 宿主运行时或 `pnpm-workspace.yaml`。
