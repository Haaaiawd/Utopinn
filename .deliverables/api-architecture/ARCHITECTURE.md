# Utopinn API 调用体系与通用模型池架构调研

日期：2026-12-04；分支：`research/api-call-architecture`；基线：main `846d8fa`。本文件区分 **事实**（有 `file:line`）、**推断**、**待验证**。

## 0. 结论先行

**推荐：在生成任务/job 编排层做通用 attempt orchestrator，而不是在单个协议适配器内部或只在配置层做链式别名。** 理由：Utopinn 的主聊天、群聊、CLI、CardApp、STscript `/gen`、`/trigger`、后台触发都已经收敛到同一条“服务端组装 → `runLukerDispatch` → provider dispatch → job/WS/落账”链；只有在 job 编排层才能同时处理跨供应商候选、失败分类、流式安全、冷却恢复、审计和一次性落账。配置层负责表达“用户定义顺序”，适配器继续只负责协议翻译。

Gemini/AI Studio 不应做成孤立 special case；但第一阶段可以以 Gemini 免费层限额为最急用例，用通用字段建模协议、endpoint、key 引用、模型、能力、超时、配额域和冷却策略。

## 1. 现状调用链

### 1.1 产品主链（事实）

1. Web `runGenerate` 组装 `{charDir, chatName, type, presetName?, profile_id?, model?, user}`，POST `/api/utopinn/generate`；选中连接档案时显式带 `profile_id/model`（`apps/web/src/components/stage/StageFrame.tsx:1631-1641`）。群聊分支同样带 profile/model 且 `clientWriteBack:true`（`StageFrame.tsx:1441-1450`）。
2. `packages/api-client` / Web 用 job id 走 WS ticket 流：POST 后连接 `/api/ws-delivery`，子协议 `luker-ws-ticket.<ticket>`，发送 `{type:'resume', request_id, from_seq:1}`（`apps/web/src/api/generate.ts:77-80`；共享实现 `packages/api-client/src/stream.ts:193-200`）。
3. 服务端 `/api/utopinn/generate` 在 `apps/server/src/plugins/utopinn-generate.js`：线协议词汇是 `normal|continue|impersonate|swipe|regenerate|quiet`（`packages/protocol/src/generation.ts:25-34`；Web 类型别名 `apps/web/src/api/chats.ts:72`）。服务端按 `body.type ?? 'normal'` 驱动组装（`utopinn-generate.js:461-471`），不是硬白名单校验。它调用 `buildGenerationContext` 做服务端 prompt 组装，再用 `presetToDispatchParams` 与 `resolveConnectionDispatch` 形成派发体，最后进入 `runLukerDispatch`（`utopinn-generate.js:411-486,805-808`；三处同构收敛注释见 `quiet-generation.js:194-199`、`trigger-generation.js:184-190`）。
4. `runLukerDispatch` 创建/回收 generation job、绑定 AbortController、异步执行 provider dispatch，并把上游帧写成 job 事件（`apps/server/src/luker-dispatch/runner.js:19-120`；错误路径 `runner.js:378-404`）。job 是内存 Map：最大 128 个、2h TTL、8000 帧、ack 宽限 15s（`apps/server/src/endpoints/backends/luker-generation.js:16-20`）。
5. provider 选择表在兼容层 `apps/server/src/endpoints/backends/chat-completions.js`：`CHAT_COMPLETION_DISPATCH_TABLE` 含 12 个专用 dispatch 和 13 个 OpenAI-compatible 源；`MAKERSUITE` 与 `VERTEXAI` 都走 `dispatchMakerSuite`（`chat-completions.js:1113-1142`）。`/generate` legacy 兼容口仍存在，但文件头明确“compat 面：harness/legacy UI 专用，产品调用走 /api/utopinn/*”（`chat-completions.js:1`）。
6. WS 层把 job 事件转成 `head/chunk/end/error` 帧。上游响应头只白名单转发 `ratelimit-*`、`x-ratelimit-*`、`anthropic-ratelimit-*`、`retry-after`、`x-request-id` 等（`apps/server/src/luker-dispatch/context.js:33-52`，注释说明用途 `context.js:201-226`）。
7. 完成不是服务端立即无条件写盘：主浏览器路径由客户端把文本写回聊天，消息里的 `luker_generation_id` 触发 job ack；服务端 15s 兜底只为防止 tab 丢失（`StageFrame.tsx:1532-1542`）。无客户端写盘的 trigger 路径显式 ack 后调用 `persistJobReplyText`（`apps/server/src/services/trigger-generation.js:244-269`）。job 文本累积、回收重试清空事件/文本、requestMeta 等在 `luker-generation.js:497-614`。

**架构含义（推断）**：job/attempt 边界是天然插入点；provider adapter 以下太迟，客户端太重。

### 1.2 各生成类型是否共用一链（事实 + 限定）

- 普通聊天、regenerate/swipe/continue/impersonate/quiet：都经 `/api/utopinn/generate` 同一动词面（`packages/protocol/src/generation.ts:25-34`）。
- 群聊：Web 走服务端 group orchestration，但每个成员仍 POST generate/stream/writeBack 同一 job 链（`StageFrame.tsx:1434-1510`）。
- CardApp 辅助生成：CLI host `runCardGeneration` POST `/api/utopinn/generate`（`apps/cli/cardapp-host.mjs:591-619`）；api-client host 也走 generation client（`packages/api-client/src/cardapp-host.ts:386`）。
- STscript `/gen`：`runQuietGeneration` 明确“与 POST /api/utopinn/generate 的 type:'quiet' 同链”，并动态复用 `resolveConnectionDispatch/selectChatCompletionDispatch/runLukerDispatch`（`apps/server/src/services/quiet-generation.js:1-14,24-44,194-238`）。
- STscript `/trigger` 与越界 `/swipe`：`runTriggerGeneration` 同样经 `buildGenerationContext → resolveConnectionDispatch → runLukerDispatch`，但 `stream:false` 且服务端直接 persist（`trigger-generation.js:1-13,184-219,244-269`）。
- TH `generate` 复用 quiet-generation；`generateRaw` 目前是最小面/不支持完整自定义（`apps/server/src/plugins/utopinn-th.js:1003-1107`）。
- **title / summary / translate：在当前产品动词面没有独立 type 或专用 `/api/utopinn` 生成动词**。它们若存在，也是 legacy/ST 扩展语义，不在新薄客户端主契约里。事实边界：产品 wire contract 只定义上述六动词（`packages/protocol/src/generation.ts:25-34`）；服务端按未知字符串进入组装而非硬校验，因此更不能把 title/summary/translate 当作既有产品动词。**待验证**：若未来恢复这些功能，应作为 quiet/background task 的用途标签复用同链，而不是新建 provider 调用链。

### 1.3 配置、profile、preset 合并（事实）

连接档案是现行产品配置中心：

- profile 形状：`{id,name,format:'openai'|'anthropic',baseUrl,secretId,models:{checked,manual,lastProbe},disabled}`，另有 `connection.activeModel={profileId,modelId}` 指针（`apps/server/src/services/connection-dispatch.js:4-8,85-127`）。
- `/api/utopinn/connection/test` 与 `/api/utopinn/models` 负责 probe/list；分类含 `not_configured/unreachable/timeout/auth_failed/http_error/unsupported`，模型清单有 30s cache/stale fallback（`apps/server/src/plugins/utopinn-connection.js:17-22,78-90`）。
- `resolveConnectionDispatch(oaiSettings, presetDoc, request.body)` 是三处生成链共用入口；profile 命中时压入覆盖袋，未命中走旧单槽（`apps/server/src/services/connection-dispatch.js:164-195`；`quiet-generation.js:194-199`、`trigger-generation.js:184-190` 是三处同构调用点）。`profile_id`/`profileName` 会写入 job requestMeta（`luker-generation.js:437-449`）。
- Web 连接 UI 的 `PROFILE_PRESETS` 只有 openai 格式：OpenAI/DeepSeek/OpenRouter/Moonshot/Groq/Custom；anthropic 格式：Anthropic/Custom，**没有 Gemini/AI Studio preset**（`apps/web/src/components/shell/Overlays.tsx:1059-1072`）。这是用户“预设 AI Studio 接入”抱怨的直接证据。
- format `openai` 映射到 custom/OpenAI-compatible 密钥池；format `anthropic` 映射到 Claude 密钥池（`apps/server/src/services/connection-dispatch.js:10-14,67-76`；密钥池枚举在 `apps/server/src/endpoints/secrets.js:17-34`）。

**字段丢失风险（事实/推断）**：连接系统当前 format 只有两类，Gemini 不在其内；`makersuite/vertexai` 被明确列为不可干净迁移的特殊派发源（`connection-dispatch.js:230-238`）。preset 仍承担采样/后处理/JSON schema 等参数；profile 承担 endpoint/key/model。若简单把 Gemini 当 `format:'openai'` 的 custom endpoint，可工作但会丢失 Gemini 原生能力语义（安全设置、thinking/caching、原生 schema 差异）；若当 `makersuite` 旧源，连接档案 UI/模型 probe 又没有一等支持。**待验证**：Gemini OpenAI-compatible endpoint 对 Utopinn 现有 prompt/tools/json_schema 的实际覆盖率。

### 1.4 Gemini 现状（事实）

- 服务器常量里已有 `API_MAKERSUITE=https://generativelanguage.googleapis.com`（`chat-completions.js:63-75`）；`MAKERSUITE`/`VERTEXAI` 都进入 `dispatchMakerSuite`（`chat-completions.js:1113-1142`）。
- `luker-dispatch/providers/chat-completions/makersuite.js` 使用 `generateContent` / `streamGenerateContent`，且 native safety settings 当前固定使用五类 `OFF`（`makersuite.js:14-24,167-179,239`；安全阈值常量为 OFF，见 `apps/server/src/constants.js:167-188`）。
- 原生非流响应经 `normalizeGeminiResponseToOAI` 转 OAI 形（`chat-completions.js:266` 附近）；server-side job 累积器可解析 Gemini SSE 的 `candidates[0].content.parts[*].text`（`luker-generation.js:127-150`）。
- 但薄客户端通用 stream parser 只解析 OpenAI 形 `choices[0].delta.content` / `message.content`（`packages/api-client/src/stream.ts:64-113`）。因此 Gemini 原生 SSE 即使服务端可积累，浏览器渐进显示也可能为空。**推断**：这会导致用户体感“调不了/太老”或只有在服务端兜底落账后才看到结果；需要用 mock probe 实证。

### 1.5 重试、超时、429、abort、fallback 真行为（事实）

- 当前产品链没有通用 automatic retry/fallback。`runLukerDispatch` 一次选择 dispatch，一次执行；error 即发 error frame、fail job（`runner.js:378-404`）。
- OpenAI-compatible 上游非 2xx：先发 `head`，把错误 body 当普通 `chunk`，再 `end`，不是 `error` frame（`apps/server/src/luker-dispatch/providers/chat-completions/openai-compatible.js:862-887`）。这意味着 429/5xx 在流协议里不是机器可分类的 error；通常只能靠 head.status 或最终空文本失败间接识别。**这是模型池必须先修的错误语义缺口。**
- Gemini native streaming 分支更弱：`if (stream)` 在任何 `!resp.ok` 检查前直接 pipe 上游 body（`makersuite.js:421-425`），pipe 结束会发正常 `end`（`apps/server/src/luker-dispatch/response-stream.js:17-35,41-52`）。**事实：Gemini stream 的 429/quota failure 会被当作正常流结束/空文本，而不是结构化可顺延错误；非流分支才有 error envelope（`makersuite.js:426-440`）。**
- provider fetch 使用 `ctx.signal`，没有统一 per-attempt timeout 字段（OpenAI-compatible fetch `openai-compatible.js:855-860`；Gemini `makersuite.js:177-190`）。
- abort 是 job 级 AbortController；回收同一 job id 时会 abort 上一尝试并清空事件/text（`luker-generation.js:556-569`）。用户 abort 不应触发 fallback，否则违背取消语义。
- legacy 客户端曾有 `request-retry.js` 读取 `Retry-After` 的注释线索（`context.js:209-211`），但新薄客户端主链没有等价通用重试器。**待验证**：legacy 重试只影响旧 UI harness，不应作为产品语义依赖。

### 1.6 Key 存储、脱敏、暴露面（事实）

- secrets 是 per-user `secrets.json`，`SecretManager(directories)` 定位到 user root（`apps/server/src/endpoints/secrets.js:118-135`）。文件明文保存 `{id,value,label,active}`，原子写（`secrets.js:212-231`）；**没有加密 at rest**。
- 默认响应只回掩码：末 3 位可见，短 key 全星；`allowKeysExposure` 默认 false（`secrets.js:113,186-200`）。
- resolver 四层：显式 `secret_id` 本人槽 → 本人 active → 共享档 active 且 ACL 放行 → 空；`proxy_password` 在 provider 调用点仍最优先（`secrets.js:667-719`）。
- 共享 secrets 是实例级 `<dataRoot>/_shared/secrets.json`，ACL `all|handles|none`，设计/实现 evidence 见 `secrets.js:573-664` 与 `.skeinn/design/shared-secrets.md:147-160`。
- connection profile 只存 `secretId` 引用，不回显 key（profile 形状 `apps/server/src/services/connection-dispatch.js:4-8,85-127`）。
- 日志风险：OpenAI-compatible dispatch 会 `console.debug('Chat Completion request:', requestBody)`（`openai-compatible.js:853`），requestBody 不含 Authorization，但含完整 messages；错误 body 也直接 `console.error`（`openai-compatible.js:870-873`）。这不符合“审计不记录完整提示词”的未来要求，需要日志分级/脱敏策略。

## 2. SKEINN 在本调用体系中的实际职责与冲突

**事实**：SKEINN 不是运行时 API 调用组件；没有 provider dispatch、密钥解析、job 执行或流式投递职责。它是项目连续性/任务/设计文档基础设施。证据：`AGENTS.md` 的 SKEINN 段只要求用 CLI 恢复上下文/维护任务；`.skeinn/design/generation-api.md` 是冻结契约文档，记录“服务端唯一组装 `/api/utopinn/generate` + job + WS”的架构决策（`generation-api.md:21-33,65-69`）；`.skeinn/design/shared-secrets.md` 是共享密钥设计/验收边界（`shared-secrets.md:147-160,187-201`）。

**纠偏**：brief/续上下文称“focused TASK-066 是本调研任务，结束关闭”。实际 `skeinn context` 显示 TASK-066 标题是“预设全 apiId 编辑面 + prompt manager + instruct/context/sysprompt 编辑器”，验收和 touches 都是 studio/presets/settings，不是本调研；且已有独立进度。不能把 TASK-066 当作本任务关闭。正确做法：本调研只在交付物与 git commit 留证；若宿主需要 SKEINN 任务化，应新开/重绑任务，而不是误关 TASK-066。

**潜在冲突**：本地存在 `feat/provider-fallback-quota` 分支/工作区，但当前 `git diff main...feat/provider-fallback-quota` 为空、分支看起来已落后于 main（`f05831e` 是 main 祖先）。因此未发现正在进行的实现冲突；仍应先确认该工作区是否只是停泊，再派实施。

## 3. 三种通用化方案比较

| 方案 | 覆盖范围 | 失败语义 | 流式安全 | 兼容/迁移 | 测试成本 | 判断 |
|---|---|---|---|---|---|---|
| 1. 协议适配器内部 attempt runner | 理论上所有经 adapter 的调用；但要逐 adapter 包一遍 | 只能看到传输/status，缺少 job/落账/用途语义 | 已发 chunk 无法撤回；adapter 不知道客户端可见性 | 侵入每个 provider，Gemini/OpenAI/Claude 分叉加剧 | 每 provider 都要 mock 矩阵 | **不推荐单独采用** |
| 2. 生成任务上层 orchestrator | 覆盖主聊天/群聊/CLI/CardApp/quiet/trigger/后台，因为都过 `runLukerDispatch` | 能统一分类 pre-head/post-head/empty/timeout/abort，写 attempt audit | 可选择“首内容前 failover”或“非流原子 failover”，并控制 job 一次性落账 | 默认关闭时不动现有 dispatch；配置层只做候选解析 | 集中在 fake dispatch/mock fetch + job 生命周期测试 | **推荐** |
| 3. 配置层链式别名 | 只解决“下一个是谁”的解析，不解决执行 | 无法识别 429/空流/中途错误 | 无保护 | 配置迁移简单但能力虚假 | 配置测试容易，行为测试仍缺 | **只适合作为 orchestrator 的输入模型** |

**推荐细化**：

- 配置层：profile 继续表达单供应商连接；新增用户级 fallback chain/pool，条目只引用 `{profileId, modelId}` 与策略字段，不内联 key。
- 编排层：在 `runLukerDispatch`/job 外层加 attempt runner。每个 attempt 独立 dispatch body、AbortController、upstream status/error class、usage/bytes/耗时；job 仍只有一个对外 id。
- 适配层：先修错误语义，把 upstream status/error class 以结构化方式传给 orchestrator；不要把 fallback 写进 makersuite/openai-compatible。
- 默认关闭：feature flag 缺失或 chain 长度 `<2` 时严格走现有单 attempt 逻辑。

## 4. Gemini/AI Studio 关键架构事实

官方检索日均为 2026-12-04，完整链接见 `SOURCES.md`。

- 原生 `POST /v1beta/models/{model}:generateContent` 与 `:streamGenerateContent` 仍是官方方法；response 含 `candidates`、`promptFeedback`、`usageMetadata`（`https://ai.google.dev/api/generate-content`）。
- OpenAI-compatible base URL 是 `https://generativelanguage.googleapis.com/v1beta/openai/`；chat completions、streaming、function calling、structured output、embeddings、list/retrieve model 均有官方示例，但页面明确 compatibility 仍 beta（`https://ai.google.dev/gemini-api/docs/openai`）。
- `reasoning_effort` 会映射到 Gemini thinking level/budget；Gemini 专有功能可经 `extra_body.google` 传 `thinking_config/cached_content` 等。
- Rate limits 三维度 RPM / input TPM / RPD；**按 project 不是按 API key**；RPD 在 Pacific time 午夜 reset；限额随 model/tier 变且以 AI Studio 页面为准（`https://ai.google.dev/gemini-api/docs/rate-limits`）。
- 结构化输出是 JSON Schema 子集；复杂 schema 可能 400，`minLength/maxLength/minProperties/maxProperties/uniqueItems/contains/minContains/maxContains` 不被 constrained decoding 强制执行，需要客户端验证（`https://ai.google.dev/gemini-api/docs/structured-output`）。

**架构含义**：Gemini 候选条目必须记录 `protocol`（native/openai-compatible）、`quotaScope`（用户可标 project 名）、`capabilities`（streaming/tools/structuredOutput/vision/reasoning）以及 reset/cooldown 策略。不能假设“多 key = 多配额”，因为官方限额按 project。

## 5. 必须优先修的现状缺口

1. 连接 UI 无 AI Studio preset（`apps/web/src/components/shell/Overlays.tsx:1059-1072`）。
2. Gemini native streaming 错误路径不可分类（错误 body 被当正常流 pipe）（`makersuite.js:421-440`）。
3. OpenAI-compatible 非 2xx 被伪装成正常 stream end（`openai-compatible.js:869-887`）。
4. 客户端 stream parser 不理解 Gemini native SSE（`packages/api-client/src/stream.ts:64-113`）。
5. 无统一 timeout/retry/fallback/attempt audit；429 只是上游文本或 head status。
6. secrets 明文落盘且 debug 日志可能含完整 prompt；模型池审计不能再扩大暴露面。

## 6. 推荐架构草图

```text
settings.oai_settings.connection
  profiles[]                         现有：endpoint/format/secretId/models
  activeModel {profileId,modelId}     现有
  fallbackChains[] (新增,默认空/off)
    {id,name,enabled,entries:[
      {profileId,modelId,quotaScope?,capabilities?,timeoutMs?,weight?}
    ], policy:{...}}

POST /api/utopinn/generate / quiet / trigger / group
  → resolveConnectionDispatch(...)    只解析首候选与顺序，不执行重试
  → generation job orchestrator       新增 attempt loop（默认 1 次=旧行为）
      attempt 1 → provider dispatch
      classify terminal outcome
      if retryable and safe → attempt 2 ...
  → job events/WS                     对外仍一个 job；attempt 审计内部/诊断可见
  → existing writeBack/ack/persist    不变，保证只落一次
```

这一方案服从“服务端大脑 + 薄客户端”和 frozen generation-api 契约，不另造第二套 provider 体系。
