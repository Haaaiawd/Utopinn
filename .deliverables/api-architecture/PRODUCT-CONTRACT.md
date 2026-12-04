# 产品契约：通用多供应商/多模型顺延池

日期：2026-12-04。目标：用户可定义一套顺序，前一个模型不可用则顺延；默认关闭时旧行为不变。

## 1. 默认关闭与兼容

- `fallbackChains` 缺省、为空、`enabled:false`、或可用条目少于 2 个时，系统必须执行**单 attempt**，请求体、WS 帧序列、job 状态、写回/ack/persist 行为与当前一致。
- 不迁移现有 profile，不改 `activeModel` 语义；开启功能后，未绑定 chain 的 profile 仍完全走旧路径。
- legacy `/api/backends/chat-completions/generate` 不获得新能力；它是 harness/legacy compat 面（`apps/server/src/endpoints/backends/chat-completions.js:1`）。新能力只承诺给 `/api/utopinn/*` 产品链。

## 2. 作用域

**支持**：

1. **用户级 chain 定义**：chain 属于某个 handle 的 settings，不随卡导出。
2. **连接/profile 绑定**：一个 profile 可指定默认 chain；chain 首项通常就是该 profile/model。
3. **单次任务显式覆盖（高级/API-first）**：请求可带 `fallback_chain_id` 或 `fallback_policy_override`，用于 CLI/诊断/后台任务；不进入卡内容。

**不支持**：

- **卡作用域默认 chain**：卡是可移植内容，profile/secretId/quota 是部署私有环境；把 chain 存进卡会造成跨实例失效和泄露配置拓扑。
- **preset 内嵌 chain**：preset 应继续只管采样/prompt/structured output；把连接拓扑塞入 preset 会混淆导入导出与共享语义。
- **全局跨用户共享 chain**：chain 可引用共享 key，但 chain 本身不共享；每个用户的顺序、冷却和审计独立。

## 3. 候选条目字段

chain entry 最小契约：

```json
{
  "profileId": "prof_xxx",
  "modelId": "gemini-2.5-flash",
  "enabled": true,
  "timeoutMs": 60000,
  "quotaScope": "ai-studio-project-a",
  "capabilities": {
    "streaming": true,
    "tools": false,
    "structuredOutput": true,
    "vision": false,
    "reasoning": false
  },
  "limits": {"concurrency": 1, "rpmHint": null, "rpdHint": null},
  "recovery": {"cooldownMs": null, "resetTimezone": "America/Los_Angeles"}
}
```

规则：

- 只存 `secretId` 所在 profile 的引用；**永不内联 API key**。
- `quotaScope` 用户可手填。默认可用 `profileId/modelId` 作为保守隔离域；不能用 key 明文做 scope。Gemini 因官方按 project 计限，UI 应提示同 project 多 key 需填相同 scope。
- capabilities 用于跳过必然不兼容候选；探测结果可缓存，但用户可手改。
- entry 可指向不同 protocol/provider；orchestrator 必须把 messages/json_schema/tools 转成该 provider 当前支持的 dispatch body，不能假设完全等价。

## 4. 失败分类：什么顺延，什么不顺延

### 可顺延（默认）

- DNS/connect/TLS/socket reset 等网络错误。
- attempt timeout、空流、upstream 连接中途断开。
- HTTP `408/409/425/429/500/502/503/504`。
- 明确的 quota/rate-limit/`RESOURCE_EXHAUSTED`。
- 非流式请求得到空输出或 malformed upstream response。
- unknown error：**仅在尚未向客户端发出任何内容 delta 前**可顺延。

### 不可顺延（默认）

- 用户 abort/cancel；abort 必须立即停止整条 chain。
- HTTP `400/401/403/404/422` 等确定性配置/权限/请求错误；它们需要用户修复，自动换模型会掩盖误配。若用户显式允许“auth failure 也顺延”，可作为高级非默认选项。
- prompt/schema/tools 确定性不兼容：应在 attempt 前按 capabilities 跳过，而不是试错。
- safety refusal/finishReason=SAFETY、内容过滤或模型正常拒绝：这是模型回答语义，不是可用性失败。
- 已经向客户端发出正文/reasoning/tool-call delta 后的任何错误（默认 streaming-safe 模式）。

## 5. 流式切换与一次性落账

### 默认模式：`failover-before-first-content`

- attempt 未产生用户可见 delta 前失败：丢弃该 attempt 的全部内部缓冲，切换下一候选；客户端只看到后续成功流。
- attempt 已产生正文/reasoning/tool-call delta 后失败：**不顺延**；job 按当前语义失败/保留部分文本，由用户手动重试。
- 优点：无重复文本、无拼接污染、无需长时间缓冲。

### 非流/后台模式：atomic failover

- quiet/trigger/background 本来 `stream:false` 或等待终态（`quiet-generation.js:201-209`、`trigger-generation.js:191-198`），可把每个 attempt 当原子单位；上游错误/空输出后可安全顺延。
- 成功前不写 chat；最终只有一个成功 attempt 的文本进入既有 persist/ack 链。

### 不做“无缝 mid-stream splice”

不同模型 token 边界、风格、reasoning/tool 语义不同；中途拼接无法保证不重复、不漏字、不重复计费。若未来要强 mid-stream failover，只能缓冲到流结束再发，等价非流化，延迟代价是首 token 延迟变成完整生成延迟；不作为默认产品承诺。

### 落账/计费

- 对外仍只有一个 job id；attempts 是 job 内部审计。
- 只有最终成功 attempt 进入 writeBack/ack/persist；失败 attempt 不写消息、不产生 swipe、不触发 MVU 结算。
- usage 若上游返回则按 attempt 记录并汇总展示；失败 attempt 的 usage 标 `reported_by_upstream`，不得推测。无法取得 usage 时不得虚构。
- 审计字段：`attemptIndex, profileId, profileName, modelId, protocol, startedAt, endedAt, timeoutMs, upstreamStatus, errorClass, retryable, firstBytesAt, chars, usage?, cooldownUntil?`。**不记录 key、Authorization、完整 prompt/messages**；最多记录 prompt hash/字节数用于诊断。

## 6. 恢复与节流

- 客户端无法准确知道 Gemini project 剩余 quota；只能做保守 failure-driven cooldown。
- `429` 有 `Retry-After` 时优先采用；无则按 errorClass 使用指数退避 + jitter。
- 若能从错误文本明确识别 daily quota/RPD，冷却到下一个 Pacific midnight（注意 Pacific 有 DST，必须用 `America/Los_Angeles` TZ，不是固定 UTC-8）；不能识别则使用较短保守冷却。
- 冷却键：`quotaScope + modelId`。无 `quotaScope` 时退化为 `profileId + modelId`，避免不同用户/共享 key 意外互相影响。
- 不用主动“试生成”探活：会消耗配额。冷却结束后采用 half-open——下一个真实请求单attempt试水，失败则延长冷却。
- 并发窗口按 entry `limits.concurrency` 和 quotaScope 聚合；多用户共享 key 时这是实例级资源，不能只按单用户计数。

## 7. UI/诊断契约

- 连接页新增 AI Studio/Gemini preset，但底层仍落通用 profile/chain 字段。
- 用户可拖拽排序 chain entries、启停单项、查看 cooldownUntil/lastErrorClass。
- 生成错误楼/diag 面板显示“尝试了哪些 profile/model、在哪一类失败、为何停止/顺延”，不显示 key 或完整 prompt。
- 默认 UI 不暴露高级 mid-stream failover；只提供“首内容前顺延”开关说明。
