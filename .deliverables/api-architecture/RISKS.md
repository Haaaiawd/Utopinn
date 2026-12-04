# 风险清单

## 1. 兼容风险

- **高：流式重复/污染**。若 mid-stream 切换，客户端已收 delta 无法撤回，模型风格/token 边界不同会重复或漏内容。缓解：默认只允许 first-content 前 failover；mid-stream 不承诺。
- **高：非 2xx 当前被包装成正常流**。OpenAI-compatible 已把 error body 当 chunk+end（`openai-compatible.js:869-887`）；若不先修，orchestrator 会把失败当成功或空输出。
- **中：Gemini native 与 OpenAI-compatible 能力不等价**。structured output/schema/tools/thinking/caching 语义不同；capabilities 不匹配时必须 skip，不可静默降级。
- **中：fallback chain 配置迁移**。新增 settings 字段必须 additive；缺省为空。
- **低：旧 UI harness**。compat 面继续存在，不能因新能力改变 legacy 测试语义。

## 2. 安全/隐私风险

- secrets 明文存 per-user `secrets.json`（`secrets.js:212-231`），共享档也是明文落盘；模型池扩大 key 使用面但不改变此事实。缓解：只存 secretId 引用；审计不记录 key；长期另案做加密/系统 keyring。
- debug 日志会记录完整 chat requestBody（`openai-compatible.js:853`），fallback 会放大同一 prompt 被多家供应商接收的暴露面。产品必须在 UI 明示：chain 跨供应商意味着 prompt 会发送给多个供应商。
- attempt audit 若记录完整 error body，可能含上游回显的敏感请求片段；只存 snippet/errorClass/status。
- `quotaScope` 不应使用 key 明文或不可逆性不足的简单 hash；采用用户标签/profileId。

## 3. 合规风险

- Gemini rate limit 按 project 而非 key（官方 rate-limits 文档）。多 key 同 project 不会增加配额；UI 不得暗示“多 key 绕过限额”。
- 不设计自动创建项目、规避配额、伪造用量等机制。多 project/multi-key 只能是用户显式、合规配置的连接。
- 跨供应商 fallback 会将同一段聊天内容发给不同第三方；用户必须显式开启并理解。

## 4. 多实例/并发风险

- generation jobs 是单进程内存 Map（`luker-generation.js:16-20`）；cooldown/concurrency 若也只放内存，重启即丢，多实例部署不一致。短期私有单实例可接受；产品设计需声明。
- 共享 secret 可被多个 handle 使用；quotaScope 的并发窗口必须是实例级而非单用户，否则共享 key 会被超额并发。
- 多浏览器/CLI 同时生成时，fallback 不应产生全局 thundering herd；需要 per-entry concurrency + jitter。

## 5. 观测缺口

- 当前 upstream status/headers 虽白名单转发，但 job detail 缺少结构化 errorClass/attempt 历史。
- Gemini native stream 错误路径会把上游错误 body 当普通流 pipe 并 end（`makersuite.js:421-425` + `response-stream.js:17-35`），导致“空成功/延迟失败”。
- usage 跨供应商口径不一；不能聚合为准确成本，只能展示 reported tokens。
- 客户端 parser 不支持 Gemini native delta（`packages/api-client/src/stream.ts:64-113`），会掩盖真实流式状态。

## 6. 项目/任务管理风险

- SKEINN TASK-066 实际不是本调研任务，而是 preset 编辑面任务；误关闭会破坏 continuity。已在 ARCHITECTURE.md §2 记录。
- `feat/provider-fallback-quota` 工作区存在但当前相对 main 无 diff；若有人恢复该分支，可能与本方案重叠，实施前必须先对齐。
