# 来源与检索日期

检索日期：2026-12-04。官方页面内容会随模型/限额变化，实施前应重新核对。

## Gemini / AI Studio 官方

1. Gemini API rate limits — https://ai.google.dev/gemini-api/docs/rate-limits
   要点：RPM / input TPM / RPD；限额按 project 而非 API key；RPD 在 Pacific time 午夜 reset；限额依 model/tier 变化且以 AI Studio 页面为准。
2. OpenAI compatibility — https://ai.google.dev/gemini-api/docs/openai
   要点：base URL `https://generativelanguage.googleapis.com/v1beta/openai/`；chat completions、streaming、function calling、structured output、embeddings、list/retrieve models；compatibility beta；`extra_body.google` 可传 Gemini 专有 `thinking_config/cached_content` 等。
3. Generate content API reference — https://ai.google.dev/api/generate-content
   要点：原生 `POST /v1beta/models/{model}:generateContent` 与 `:streamGenerateContent`；response 有 candidates/promptFeedback/usageMetadata/finishReason。
4. Structured outputs — https://ai.google.dev/gemini-api/docs/structured-output
   要点：JSON Schema 子集；schema 过大/复杂会 400；若干约束不由 constrained decoding 强制执行，客户端必须验证。
5. Streaming interactions — https://ai.google.dev/gemini-api/docs/streaming
   要点：SSE 流式事件模型；注意该页偏新 Interactions API，不能把它与 classic `streamGenerateContent` 帧格式混为一谈。

## 仓库内一手证据（本调研引用）

- `apps/server/src/plugins/utopinn-generate.js:502-592` — 产品 generate 主链。
- `apps/server/src/luker-dispatch/runner.js:19-120,378-404` — job/dispatch runner 与错误路径。
- `apps/server/src/endpoints/backends/luker-generation.js:16-20,127-150,437-449,497-614` — job 生命周期、SSE 文本累积、requestMeta、重试回收。
- `apps/server/src/endpoints/backends/chat-completions.js:1,63-75,1113-1142` — legacy compat 面、provider endpoint、dispatch table。
- `apps/server/src/luker-dispatch/providers/chat-completions/makersuite.js:30-37,177-276` — Gemini native dispatch 与错误缺口。
- `apps/server/src/luker-dispatch/providers/chat-completions/openai-compatible.js:739-907` — OpenAI-compatible dispatch 与非 2xx 语义。
- `apps/server/src/services/connection-dispatch.js:4-8,85-195`；`apps/server/src/plugins/utopinn-connection.js:17-22,78-90` — connection profile/probe/models。
- `apps/server/src/endpoints/secrets.js:113-200,212-231,555-719` — secrets 存储、掩码、resolver 四层。
- `apps/server/src/services/quiet-generation.js:1-14,194-238`；`apps/server/src/services/trigger-generation.js:1-13,184-269` — 脚本/后台生成同链证据。
- `apps/web/src/components/stage/StageFrame.tsx:1532-1542,1615-1709` — 客户端写回/ack 与主流式消费。
- `packages/api-client/src/stream.ts:64-113,193-200` — WS stream parser 与 resume 协议。
- `.skeinn/design/generation-api.md:21-33,65-69` — frozen 生成契约。
- `.skeinn/design/shared-secrets.md:147-160,187-201` — 共享 secrets resolver/安全边界。
