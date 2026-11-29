# SharedDoc 单一事实源

- Kind: system / contract
- Status: implemented(2026-11-27,PR #70 后)
- 作用面:`apps/web/src/lib/sharedDoc.ts`、`apps/web/src/kernel/docStores.ts`、Preset/QuickReply/Automation 编辑面

## 问题

多个编辑面同时读写同一服务端文档时，旧实现让每个 surface 各持一份快照并做整档盲 PUT。结果是典型的 last-write-wins:一个面板保存成功，却把另一个面板刚写完的字段静默回滚。预设档、QuickReply 绑定、chat metadata 都是高频受害面。

## 决策

服务端文档在前端必须有**单 key 单事实源**。`createSharedDocStore` 为每类文档维护:

- `doc`:UI 看到的 optimistic doc;
- `synced`:最后一次被服务端确认的文档;
- `pending`:尚未持久化的 mutation fn FIFO;
- 串行 op chain:flush/reload/mutate 按 key 串行,chain 永不因单次失败永久拒掉。

写语义固定为 **fresh-base rebase**:

1. `mutate(key,fn)` 同步落到 optimistic doc,受控输入不被微任务回滚;
2. debounce/flush 时先 GET 当前服务端 fresh doc;
3. 把 pending mutation 依序重新应用到 fresh base;
4. PUT 合并后的文档;
5. 成功只 retire 本次写入覆盖的 batch,写入期间新输入留给下一轮。

`reload` 同样是 GET 后 rebase pending:外部写入可见，但本地未保存输入不被吃掉。React 侧经 `useSyncExternalStore` 读取稳定 snapshot;null-key snapshot 也必须 referentially stable,避免无意义 rerender。

## 当前应用

- preset docs:`presetDocs` / `usePresetDoc` / `mutatePresetDoc`,PresetDocEditor、PresetPanel、AutomationPanel 共写同一档;
- QuickReply settings:`qrSettings` 全局与卡 scope;
- QuickReply chat config:`qrChatCfg` 写 `chat_metadata.quickReply`;
- out-of-lane 写发生后必须 `invalidate` 对应 key,不允许继续拿旧 optimistic doc 当真。

## 备选与拒绝

| 备选 | 判断 |
|---|---|
| 每个面板各自 GET/PUT | 弃。就是原 bug。 |
| 服务端 JSON Patch 先行 | 暂缓。前端 mutation 是整档语义,且很多文档未定义 patch 协议;先消灭盲写，再谈更细粒度。 |
| 只在保存时禁用其他面板 | 弃。把架构问题推给用户协调。 |

## 假完整陷阱

- 保存按钮返回 200 但另一个面板的字段被回滚——这不是成功，是数据丢失。
- `pending=[]` 清空在 PUT 返回前执行——写入飞行中的新输入会被整批吃掉。
- 失败后的 serial chain 永久 reject——之后所有 flush/reload 都静默坏死。
