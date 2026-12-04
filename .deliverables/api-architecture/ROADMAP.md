# 落地路线：小 PR、可独立验收、可回滚

原则：先修可分类错误和 Gemini 可用性，再做最小通用 failover；不要一开始把 UI/存储定型为 Gemini-only。

## PR-0：调研决策固化（本研究分支）

- 改：`.deliverables/api-architecture/*`。
- 不改：源码、main、生产数据。
- 验收：六文档齐全，关键事实带 file:line；SKEINN TASK-066 误配已记录。
- 回滚：删文档分支。

## PR-1：upstream 错误语义修正（先做，独立价值）

- 改：
  - OpenAI-compatible 非 2xx 不再伪装成正常 end；向 runner/job 传结构化 `{status,bodySnippet,errorClass}`（`openai-compatible.js:869-887` 当前行为是反例）。
  - Gemini native stream 非 2xx 不得再被 pipe 成正常 end；必须向 orchestrator 传结构化 errorClass/status（`makersuite.js:421-440`）。
  - 错误 body 只保留 snippet/status，不把完整上游错误无界写入日志。
- 不改：provider 参数映射、fallback 配置、UI。
- 验收：mock fetch 429/500/401/network abort 下，job failed 且 errorClass 正确；stream 429 不再伪装成功。
- 回滚：单文件级 revert；默认行为仍是一次失败，只是错误更诚实。

## PR-2：Gemini 连接 preset + 流解析修复

- 改：
  - Web `PROFILE_PRESETS` 增 AI Studio/Gemini（`apps/web/src/components/shell/Overlays.tsx:1059-1072` 当前缺席）；优选 OpenAI-compatible endpoint 作为默认，因现有 profile format 体系只有 openai/anthropic。
  - `packages/api-client/src/stream.ts` 增加 Gemini native SSE delta 解析，或服务端统一把 Gemini chunk 规范化后再给客户端；二选一，需测试决定。
  - connection probe/models 支持 Gemini endpoint 的 `/models`。
- 不改：fallback orchestrator。
- 验收：Gemini mock stream 下浏览器逐字显示、job completed、只落一楼；非流 quiet 可返回文本。
- 回滚：preset 可删；解析修正独立 revert。

## PR-3：attempt audit + per-attempt timeout（无自动顺延）

- 改：在 job/orchestrator 层记录单 attempt 元数据；加 `timeoutMs` 入口但默认等于当前行为/较大值；diag/jobs 详情显示结构化 upstream status/errorClass。
- 不改：仍只尝试一个 profile/model；用户无感知。
- 验收：job detail 有 attempt[0]；timeout mock 能稳定 failed；无 key/prompt 明文。
- 回滚：审计字段 additive，可安全移除。

## PR-4：最小通用 failover（默认关闭）

- 改：
  - settings 增加用户级 `fallbackChains`（默认空）与 profile 绑定字段。
  - orchestrator 实现首内容前 failover + atomic non-stream failover；abort 不顺延。
  - 只允许 retryable class；deterministic/auth error 不顺延。
- 不改：mid-stream splice、卡/preset 作用域、quota 自动识别之外的复杂恢复。
- 验收：
  1. chain off： golden/现有 e2e 行为不变。
  2. mock A 429 pre-head → B 成功：客户端只收到 B 文本，聊天只落一楼。
  3. mock A 已输出正文后断流：不切换，job failed/partial 语义明确。
  4. quiet/trigger 非流 A empty/429 → B 成功：只 persist 一次。
  5. abort 后无后续 attempt。
- 回滚：flag off 即恢复；配置 additive 可留空。

## PR-5：cooldown/quotaScope/恢复策略

- 改：failure-driven cooldown、Retry-After 解析、Pacific midnight RPD 策略（TZ-aware）、并发窗口、diag 冷却面。
- 不改：不做主动探活生成、不做绕过平台限制的多 project 自动化。
- 验收：429+Retry-After 后 entries 冷却；同一 quotaScope 多 key 被正确一起节流；冷却结束 half-open。
- 回滚：禁用 cooldown 即退回即时重试（但仍有 max attempts）。

## PR-6：Web 排序/恢复 UI 与审计可视化

- 改：连接页 chain 编辑、拖拽排序、启停、cooldown/lastError 显示；diag attempt 列表。
- 不改：卡导入导出格式、preset schema。
- 验收：用户能完全在 UI 建 Gemini→DeepSeek→OpenAI 顺序；刷新后顺序保持；key 不明文显示。
- 回滚：UI hidden feature flag；服务端仍接受 API 配置。

## 明确不做（本期）

- 不实现 mid-stream 模型拼接。
- 不把 chain 存进角色卡或预设导入包。
- 不自动创建/轮换多个 Google project；只支持用户显式配置多个合规 profile/quotaScope。
- 不在 legacy compat 面扩展新能力。
