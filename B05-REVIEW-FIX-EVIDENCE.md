# B05 PR #101 review fix evidence — Messenger composer hidden generation

Date: 2026-12-07
Branch: `ui/b05-chat-stage-metadata`
Scope: real Messenger-stage composer submissions must show the existing “feature unavailable” feedback without clearing the draft and without entering generation, script, or chat-write paths. No Messenger backend or new gameplay was added.

## Product change

- `apps/web/src/lib/composerSend.ts` extracts composer routing into a testable decision/dispatch boundary.
  - `decideComposerSend()` classifies input before any side effect.
  - `dispatchComposerSend()` only clears draft/resets composer state after a committed non-Messenger route.
  - `unavailable` routes call only the unavailable feedback handler.
- `apps/web/src/components/stage/StageFrame.tsx` now decides `messengerUnavailable: stageKind === 'messenger'` before the connection gate and before any side-effect dispatch.
  - The original outer gates remain first: empty input, `busy`, `offline`, and live-without-chat still return before routing.
  - `/` remains the existing menu-trigger no-op, not a submission.
  - Normal chat/novel/theater routing is unchanged: `/continue` fast path, other slash commands to STscript, plain text to user-message append then normal generation.

## Red proof on the old implementation

The regression test was added before the fix. The first pre-fix run was red because the production seam did not exist:

```text
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/home/haa/Utopinn-ui-b05-20261207/apps/web/src/lib/composerSend.ts'
ℹ tests 1
ℹ pass 0
ℹ fail 1
RED_EXIT=1
```

After implementing the seam, the old `HEAD` version of `StageFrame.tsx` was injected through the test's `STAGE_FRAME_SOURCE` override. The runtime guard cases passed against the new seam, but the old wiring failed exactly as expected:

```bash
git show HEAD:apps/web/src/components/stage/StageFrame.tsx > /tmp/StageFrame.b05-old.tsx
cd apps/web
STAGE_FRAME_SOURCE=/tmp/StageFrame.b05-old.tsx node --test tests/messenger-composer.test.mjs
```

```text
✔ real messenger /continue fast path: zero generation and zero chat writes
✔ real messenger another slash command: zero generation and zero chat writes
✔ real messenger plain text: zero generation and zero chat writes
✖ StageFrame wires the messenger refusal before connection gate and side-effect dispatch
✔ non-messenger /continue still uses the generation fast path
✔ slash-disabled /continue remains plain text outside real messenger
ℹ tests 6
ℹ pass 5
ℹ fail 1
OLD_SOURCE_RED_EXIT=1
```

The failure output quotes the old implementation order: `setDraft('')` happened before `/continue` called `runGenerate('continue')`, other slash commands called `runScript(v)`, and the Messenger `stageKind` refusal appeared only after those branches.

## Green regression result

```bash
cd apps/web
node --test tests/messenger-composer.test.mjs
```

Final focused run together with the B05 client contract:

```bash
node --test tests/chat-stage.test.mjs tests/messenger-composer.test.mjs
```

```text
✔ normalizeChatStage source pins exactly the four persisted stage values and chat fallback
✔ createChat supports an optional stage and writes it into header.chat_metadata
✔ listAllChats carries normalized stage from the server summary onto ChatSummary
✔ listChatsForChar normalizes per-character rows instead of trusting wire metadata
✔ App keeps the selected chat stage normalized for CenterStage without touching mock StageData
✔ real messenger /continue fast path: zero generation and zero chat writes
✔ real messenger another slash command: zero generation and zero chat writes
✔ real messenger plain text: zero generation and zero chat writes
✔ StageFrame wires the messenger refusal before connection gate and side-effect dispatch
✔ non-messenger /continue still uses the generation fast path
✔ slash-disabled /continue remains plain text outside real messenger
ℹ tests 11
ℹ pass 11
ℹ fail 0
WEB_TARGETED_EXIT=0
```

The three real-Messenger cases assert all of the following counts: generation `0`, slash-script dispatch `0`, user-message/chat-write path `0`, draft clear `0`, composer reset `0`, unavailable feedback `1`, and the original draft text preserved.

## Full verification

### Web node tests

```bash
cd apps/web
node --test tests/*.test.mjs
```

```text
ℹ tests 215
ℹ pass 215
ℹ fail 0
WEB_ALL_EXIT=0
```

### Web typecheck

```bash
cd apps/web
tsc -p tsconfig.json --noEmit
```

```text
TSC_EXIT=0
```

### Web production build

This shell's PATH-level `vite` resolves to an unrelated global Vite 8 installation, so the project-local binary for the declared dependency was run directly. This is the same `vite build` command the package script resolves inside `apps/web`:

```bash
cd apps/web
./node_modules/.bin/vite build
```

```text
vite v6.4.5 building for production...
✓ 4723 modules transformed.
dist/index.html                     1.62 kB │ gzip:   0.80 kB
dist/assets/index-BnzcUOhc.css     87.93 kB │ gzip:  17.06 kB
dist/assets/index-DQcpRPUU.js   1,297.37 kB │ gzip: 343.40 kB
✓ built in 6.25s
LOCAL_VITE_BUILD_EXIT=0
```

Build emitted only the pre-existing chunk-size/dynamic-import warnings.

### Server B05 contract

```bash
cd apps/server
node --test tests/utopinn-chat-stage.test.mjs
```

```text
✔ PUT create persists all four legal stage values and list projects them
✔ PUT create normalizes invalid or missing stage to chat in the new header
✔ legacy headers without stage and legacy invalid stage project chat without rewriting files
✔ POST messages missing-create accepts chat_metadata.stage through the same controlled write path
✔ chat list info cache avoids rereading unchanged large chats and invalidates only updated entries
ℹ tests 5
ℹ pass 5
ℹ fail 0
SERVER_STAGE_EXIT=0
```

The server test printed the existing scratch-backup warning (`no directory exists .../backups`); it did not affect the 5/5 pass result.

## Dependency/worktree guards

```bash
git diff --exit-code -- pnpm-workspace.yaml pnpm-lock.yaml package.json
```

```text
DEPENDENCY_FILES_DIFF_EXIT=0
```

`git diff --check` also exited 0. `.skeinn/*`, `B05-BRIEF.md`, and `B05-REVIEW-FIX-BRIEF.md` were not included in the fix commit.
