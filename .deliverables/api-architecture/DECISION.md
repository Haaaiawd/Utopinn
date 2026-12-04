# 一页决策摘要

**三句话结论**

1. Utopinn 的主聊天、群聊、CLI、CardApp、STscript/后台生成已经基本收敛到同一条服务端 job/dispatch 链，所以“多供应商多模型顺延”应该做成通用能力，不该做 Gemini 专用补丁。
2. 推荐方案是 **生成任务上层 attempt orchestrator**：配置层只描述用户顺序，provider adapter 只翻译协议，orchestrator 统一处理失败分类、冷却、流式安全和一次性落账。
3. 当前最大现实 blocker 不是“没有 fallback”，而是 Gemini/OpenAI-compatible 错误语义和流解析不可靠：429 可能被伪装成正常流、Gemini native 甚至可能没有 terminal frame；必须先修这些，否则模型池会把失败误判成成功或卡死。

**推荐落地顺序**：先修 upstream error semantics 与 Gemini preset/stream → 再加默认关闭的单链 failover → 最后做 cooldown/quotaScope/UI 审计。默认关闭时行为必须完全不变；不支持中途流式拼接。

**最大风险**：跨供应商 fallback 会把同一 prompt 发给多家供应商，并且 Gemini 限额按 project 而非 key；产品必须明示这一点，不能暗示多 key 可以绕过平台限额。
