# change-summary — card-tiandao-trigger-mitigation

## 改动文件

- `apps/server/default/scaffold/characters/我没想当掌门啊.png`
  - embedded world book uid `948` 改为常驻且绕过 WI 预算丢弃；
  - uid `948` 增补「哨戒落账」与「破财消灾」规则；
  - CardApp `index.js` 增加 `stat_data.天道` 初始状态、normalize 透出与门线回显；
  - 两份 JSR runtime 从同一 CardApp 代码重基，保持字节一致；
  - PNG 非 tEXt 图像 chunk 保持不变。
- `apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json`
  - 同步 uid `948` 的 constant/ignoreBudget/content。
- `apps/server/default/_seed/.seed-manifest.json`
  - 更新世界书 payload 指纹。
- `tests/cardapp-repro/patch-tiandao-card.mjs`
  - 新增可重复、幂等的 PNG/seed patch 与 JSR rebase 脚本。
- `tests/cardapp-repro/tiandao-contract.test.mjs`
  - 新增天道触发、账目幂等、分支可区分、JSR 同步与 PNG 完整性契约测试；第二轮补正确天命条件防反转断言和真实掌门卡 compact-budget 回归。
- `apps/server/src/services/seed-content.js`
  - 第二轮新增 provenance-aware seed payload migration：只有池内旧 manifest 指纹 + 当前字节 + shipped 新字节三重精确匹配时才迁移；旧字节备份到 `_seed/_retired/`；operator-modified pool 与账号内已物化世界书绝不覆盖。
- `apps/server/src/server-main.js`
  - 启动日志报告 seed payload migration。
- `apps/server/tests/seed-pool.test.mjs`
  - 第二轮新增 base-pool 升级 + 真实注册回归、migration 幂等/备份/既有用户书不动、operator-modified pool 不覆盖测试。
- `packages/core/src/world-info/engine.ts`
  - 第二轮修正 `ignoreBudget` 计数契约：exempt 条目仍进入注入结果，但不消耗后续非 exempt 条目的 lore budget。
- `packages/core/tests/world-info.test.mjs`
  - 第二轮新增 synthetic ignoreBudget 预算隔离测试。
- `apps/server/default/_seed/README.md`
  - 记录 pool payload migration 的 provenance 边界。

## 行为变化

- 天道公理不再依赖玩家精确说出「天道/降维打击/毁灭世界」等关键词才进入上下文。
- 常驻只代表“裁决尺在场”，不代表正常玩梗触发惩罚；条目明确要求普通「俺寻思」照常由世界自我修正。
- 三大禁区触发后应写入 `stat_data.天道`，避免只在叙事里提名词。
- 玩家可花灵石缓和后果：真实扣减 `stat_data.资源.灵石`，累计写入 `stat_data.天道.缓和`；缓和不是取消，至少保留一项代价。
- 花钱/不花钱分支可由余额与缓和数区分；绝对余额写入 + 分支重放避免同一笔费用重复扣减。

## 验证摘要

- tiandao + starter card contract：10/10 通过
- rebuild-card-png --check：通过
- core MVU/WI 相关：80/80 通过
- seed-pool + embedded-world-heal：22 通过、3 skipped、0 fail
- 三项负向注入均已验证：seed migration 关闭、天命条件反转、ignoreBudget 旧计数各自导致对应测试失败；还原后 focused tests 全部转绿。

## 未验

- 未调用真实 LLM；模型服从度、换预设/换模型后的实际表现标记为未验。
- 未触碰生产 `data/`、既有聊天或线上容器；账号目录内既有已物化同名 world 文件不会自动更新。旧安装升级后的新账号会通过 pool migration 拿到新 uid 948，operator-modified pool 不会被覆盖。
