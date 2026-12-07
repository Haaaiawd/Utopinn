# B13 PR #103 review fix evidence — empty data root

Date: 2026-12-07
Branch: `ui/b13-admin-data-root`
Scope: `effectiveDataRoot` must follow the same empty-string semantics as the real storage bootstrap. With `LUKER_DATA_ROOT` present but empty, account storage resolves under the server working directory; the admin overview must not substitute `<server cwd>/data`.

## Product change

- `apps/server/src/endpoints/users-admin.js` now uses nullish fallback:
  `path.resolve(String(globalThis.DATA_ROOT ?? './data'))`.
- `apps/server/tests/admin-overview-data-root.test.mjs` adds a real isolated server regression:
  - builds a symlink-backed isolated server checkout in the test scratch directory;
  - seeds an admin account only in `<isolated server cwd>/_storage`;
  - boots with `LUKER_DATA_ROOT=''` and no `--dataRoot`;
  - proves the account can log in (therefore the storage engine really read that `_storage`);
  - asserts overview reports the isolated server cwd, not `<cwd>/data`.

## Red proof on the old `||` implementation

Command:

```bash
node --test apps/server/tests/admin-overview-data-root.test.mjs
```

Output with the final regression test and the old `||` expression fault-injected back into `users-admin.js` (the fixed file was byte-for-byte restored afterward):

```text
RED_FINAL_EXIT=1
✔ admin overview reports the effective --dataRoot while config stays configured and non-admins get no path (4643.070686ms)
✖ empty LUKER_DATA_ROOT overview matches the account storage root at the server cwd (3920.297633ms)
ℹ tests 2
ℹ suites 0
ℹ pass 1
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 8638.327597

✖ failing tests:

test at apps/server/tests/admin-overview-data-root.test.mjs:222:1
✖ empty LUKER_DATA_ROOT overview matches the account storage root at the server cwd (3920.297633ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  + actual - expected

  + '/home/haa/.hermes/profiles/media/cache/scratch/uto-b13-empty-root-9gcXPu/server-checkout/data'
  - '/home/haa/.hermes/profiles/media/cache/scratch/uto-b13-empty-root-9gcXPu/server-checkout'
```

This is the reviewed bug exactly: storage/login used `<server cwd>/_storage`, while overview reported `<server cwd>/data`.

## Green focused regression

Command after the one-line fix:

```bash
node --test apps/server/tests/admin-overview-data-root.test.mjs
```

Output:

```text
GREEN_FINAL_EXIT=0
✔ admin overview reports the effective --dataRoot while config stays configured and non-admins get no path (4985.46845ms)
✔ empty LUKER_DATA_ROOT overview matches the account storage root at the server cwd (3939.498741ms)
ℹ tests 2
ℹ suites 0
ℹ pass 2
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 9006.059178
```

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
./node_modules/.bin/tsc -p tsconfig.json --noEmit
```

```text
TSC_EXIT=0
```

### Web production build

The project-local declared binary was run directly so the unrelated PATH-level Vite installation could not be picked up:

```bash
cd apps/web
./node_modules/.bin/vite build
```

```text
vite v6.4.5 building for production...
✓ 4723 modules transformed.
dist/index.html                     1.62 kB │ gzip:   0.80 kB
dist/assets/index-BnzcUOhc.css     87.93 kB │ gzip:  17.06 kB
dist/assets/index-DX9JAwe7.js   1,297.93 kB │ gzip: 343.54 kB
✓ built in 6.10s
VITE_BUILD_EXIT=0
```

Build emitted only the pre-existing dynamic-import/chunk-size warnings.

## Dependency/workspace/config guard

Checked both the PR diff and the remaining worktree diff for:

`pnpm-workspace.yaml`, `pnpm-lock.yaml`, `package.json`, `apps/web/package.json`, `apps/server/package.json`, `apps/server/default/config.yaml`, `apps/web/vite.config.ts`, `apps/web/tsconfig.json`.

```text
PR_DEP_CONFIG_DIFF_EXIT=0 WORKTREE_DEP_CONFIG_DIFF_EXIT=0
```
