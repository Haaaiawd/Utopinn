# B11 PR #105 review fix evidence — worldbook fallback title filter

Date: 2026-12-07
Branch: `ui/b11-worldbook-filter`
PR: #105
Review thread: `PRRT_kwDOVf06U87AlWfz` (comment `PRRC_kwDOVf06U88AAAABH4vSbw`, queried through GitHub GraphQL on the real PR; not guessed)
Scope: make the worldbook filter search the same visible title that the list renders for entries with no comment and no primary keyword. No dependency, workspace, or configuration change.

## Product change

- `worldEntryMatchesFilter` now receives the entry map key (`uid`) and includes `entryTitle(uid, entry)` in the lowercase haystack.
- `filterWorldEntries` and `worldEntryVisibleInFilter` both pass their map key into the same matcher, so list filtering and selected-entry visibility use one rule.
- `apps/web/tests/worldbook-filter.test.mjs` adds a regression entry shaped like a newly created untitled entry: empty `comment`, empty `key`, empty `keysecondary`, rendered as `#7`.

## Red proof on the old implementation

The regression test was added before the production fix and run against the old matcher:

```bash
node --test apps/web/tests/worldbook-filter.test.mjs
```

```text
✔ 标题 comment 匹配:大小写不敏感、只回命中条目且保原顺序 (1.394349ms)
✔ 主/次关键词匹配:大小写不敏感,空 query 不过滤 (0.285299ms)
✔ 启用态筛选:enabled/disabled 只按条目 disable 展示,缺省 disable 视为启用 (0.230497ms)
✔ 空结果:有筛选条件但命中 0 条,filter active 保持 true (0.20534ms)
✖ fallback 标题可搜索:无 comment/key 的 #7 与选中可见性同规则 (1.280288ms)
✔ 选中项被过滤:visible 判定为 false,但不改选中 UID 本身 (0.176917ms)
✔ 清除筛选:回默认态后全量按原顺序恢复,输入数组与条目对象未变异 (0.5519ms)
✔ UI 接线钉住:列表只渲过滤结果;选中隐藏提示与一键清除真实挂在页面上 (0.862168ms)
ℹ tests 8
ℹ suites 0
ℹ pass 7
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1117.666169

✖ failing tests:

test at apps/web/tests/worldbook-filter.test.mjs:100:1
✖ fallback 标题可搜索:无 comment/key 的 #7 与选中可见性同规则 (1.280288ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected

  + []
  - [
  -   '7'
  - ]

      at TestContext.<anonymous> (file:///home/haa/Utopinn-ui-b11-20261207/apps/web/tests/worldbook-filter.test.mjs:105:12)
      at Test.runInAsyncScope (node:async_hooks:226:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.processPendingSubtests (node:internal/test_runner/test:974:18)
      at Test.postRun (node:internal/test_runner/test:1542:19)
      at Test.run (node:internal/test_runner/test:1467:12)
      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)
      at async Test.processPendingSubtests (node:internal/test_runner/test:974:7) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: [],
    expected: [ '7' ],
    operator: 'deepStrictEqual',
    diff: 'simple'
  }
RED_EXIT=1
```

The failure is the review bug exactly: searching the visible fallback title `#7` produced `actual: []` instead of entry `7`.

## Green regression result

After the minimal matcher/call-site fix:

```bash
node --test apps/web/tests/worldbook-filter.test.mjs
```

```text
✔ 标题 comment 匹配:大小写不敏感、只回命中条目且保原顺序 (1.359407ms)
✔ 主/次关键词匹配:大小写不敏感,空 query 不过滤 (0.27188ms)
✔ 启用态筛选:enabled/disabled 只按条目 disable 展示,缺省 disable 视为启用 (0.214923ms)
✔ 空结果:有筛选条件但命中 0 条,filter active 保持 true (0.162064ms)
✔ fallback 标题可搜索:无 comment/key 的 #7 与选中可见性同规则 (0.303287ms)
✔ 选中项被过滤:visible 判定为 false,但不改选中 UID 本身 (0.162015ms)
✔ 清除筛选:回默认态后全量按原顺序恢复,输入数组与条目对象未变异 (0.292301ms)
✔ UI 接线钉住:列表只渲过滤结果;选中隐藏提示与一键清除真实挂在页面上 (0.900977ms)
ℹ tests 8
ℹ suites 0
ℹ pass 8
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 625.517046
GREEN_EXIT=0
```

## Full verification

### Web node tests

```bash
cd apps/web
node --test tests/*.test.mjs
```

```text
ℹ tests 223
ℹ pass 223
ℹ fail 0
WEB_ALL_EXIT=0
```

### Web typecheck

```bash
cd apps/web
./node_modules/.bin/tsc -p tsconfig.json --noEmit
```

```text
TSC_EXIT=0
```

### Web production build

The project-local binary for the declared dependency was run directly, avoiding the unrelated PATH-level global Vite installation:

```bash
cd apps/web
./node_modules/.bin/vite build
```

```text
vite v6.4.5 building for production...
✓ 4723 modules transformed.
dist/index.html                     1.62 kB │ gzip:   0.80 kB
dist/assets/index-CuTTxy2h.css     88.02 kB │ gzip:  17.08 kB
dist/assets/index-DABvmdhr.js   1,300.99 kB │ gzip: 344.64 kB
✓ built in 6.56s
VITE_BUILD_EXIT=0
```

Build emitted only the pre-existing chunk-size/dynamic-import warnings.

## Dependency/worktree guards

```bash
git diff --exit-code -- pnpm-workspace.yaml pnpm-lock.yaml package.json apps/web/package.json apps/web/vite.config.ts apps/web/tsconfig.json
```

```text
CONFIG_DEPENDENCY_DIFF_EXIT=0
```

```bash
git diff --check
```

```text
DIFF_CHECK_EXIT=0
```

After staging the three deliverable files:

```bash
git diff --cached --check
```

```text
CACHED_DIFF_CHECK_EXIT=0
```

`.skeinn/*`, `B11-BRIEF.md`, and `B11-REVIEW-FIX-BRIEF.md` are not included in the fix commit.
