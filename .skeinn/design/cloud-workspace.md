# 云端工作区迁移运行真相

- Kind: operations / verification
- Status: current(2026-11-28,为把开发工作区迁到云上而整理)
- 适用范围:Linux/macOS/WSL/云主机上的源码工作区;生产部署另见 `admin-surface.md` 的分发红线。

## 目标

云端 clone 后能尽快进入可开发状态：依赖装齐、protocol 构建、web/server 能测、server 能用隔离 dataRoot 启起来、SKEINN 上下文能读。

## 最小启动链

```bash
git clone <repo> Utopinn
cd Utopinn

# Node:根 package.json 与 apps/server 都要求 >=24。
# 本机历史 shell 里可能仍有 Node 22,先确认:
node --version

# workspace 依赖。
pnpm install
# pnpm 10+ 对 better-sqlite3 这类原生依赖默认不跑 build。
# 若 storage/sqlite 相关测试报缺 binding:
#   pnpm approve-builds
# 或在 pnpm-workspace.yaml 配 onlyBuiltDependencies 后重装。

# protocol/dist 是运行时消费的 gitignored 构建产物;clone 后必须先构建,
# 否则 CLI/CardApp 桥的 isPanelMethod 白名单会把新 ctx 方法当 bad_request。
pnpm --filter @utopinn/protocol build

# 基础验收
pnpm --filter @utopinn/web typecheck
pnpm --filter @utopinn/web test
pnpm test
```

## 起服务端

```bash
mkdir -p /tmp/uto-data
cd apps/server
node server.js --dataRoot /tmp/uto-data --port 8000
```

Web SPA 由同一服务端 `:8000` 直供;不需要单独 vite dev server 才能用正式前端。`apps/web` 的 vite dev 只用于前端快速开发。

常见环境变量/开关:

- `LUKER_SERVE_LEGACY=1` 才挂载旧 jQuery UI;默认不挂,直开端口看到 kernel 状态页或 SPA 入口是正常。
- `LUKER_SKIP_WEBPACK=1` 可在无需 legacy 编译时跳过 webpack;若使用 prebuilt bundle,走 `LUKER_PREBUILT_BUNDLES_DIR=<output>`。
- `E2E_SCRATCH_ROOT` / `E2E_READY_TIMEOUT_MS` 主要服务 e2e harness,不要依赖默认数据根跑测试。

## dataRoot / scratch 纪律

- **WSL2 下别把 dataRoot 放 `/mnt/d`**。9P 高并发 I/O 会让进程进 D 态卡死(`p9_client_rpc`);代码树可以在 `/mnt/d`,运行数据必须放 `/tmp` 或 Linux 原生盘。
- 云主机上 dataRoot 应放在云盘/本地 ext4/xfs 这类 POSIX 文件系统，不放对象存储挂载盘。sqlite 与 atomic rename 都依赖正常文件系统语义。
- 测试必须使用临时 dataRoot。不要让 e2e 写进开发库。

## 账户/秘密/注册配置

- 首次启动会在 dataRoot 初始化目录与 `config.yaml`;config 改动(尤其 `enableUserAccounts`)通常需要重启进程。
- `enableUserAccounts: false` 且注册关闭时保留单用户免密自动登录语义;一旦打开注册,bootstrap default-user 不再自动登录,避免访客掉进宿主账户。
- `accountRegistration.enabled` 默认关;公网/共享环境若开户,优先 `requireInviteCode` + admin 铸码。
- secrets 是用户私域,不能随 starter/content 播种复制;迁入云端时不要把开发机 secrets 当代码资产提交。
- 公网暴露前必须 TLS 或隧道终结;HTTP 明文只适合受信 LAN。

## SKEINN 在云端

- 入口命令是 `skeinn context`。若全局 CLI 不在 PATH,使用仓库内 `cli/bin/skeinn.js` 的绝对路径;不要从 Utopinn 猜相对路径。
- `.skeinn/tasks.json` 是协作事实源;迁移工作区时它和 design/capabilities 一样必须进 git。
- Keeper 校验通过不代表任务证据永真;涉及运行行为的结论仍以当前代码和测试为准。

## 已知环境坑

- pnpm isolated 布局下根 `node_modules/@utopinn` 为空是正常;判 CLI 链接看 `apps/cli/node_modules/@utopinn`。
- 若 `Cannot find package '@utopinn/*'`,优先 `pnpm install --force` 或删 node_modules 重装;lockfile 未变时 pnpm 可能不补缺失链接。
- 本 repo 当前 workspace 不是纯 pnpm:`apps/server` 仍带 npm package-lock。不要删锁文件强行统一,除非单独发起依赖治理任务。
- Node 22 可以跑一部分单测,但不是声明支持面;不要在云端把 Node 22 当生产/验收环境。

## 迁移最小验收清单

1. `git status` 干净,`git rev-parse HEAD` 与预期 main 对齐。
2. `node --version >= 24`。
3. `pnpm --filter @utopinn/protocol build` 成功。
4. `pnpm --filter @utopinn/web typecheck` 与 `pnpm --filter @utopinn/web test` 成功。
5. 临时 dataRoot 起 server,打开 `/` 能看到 `LoginLanding` 或按当前账户配置进入 shell。
6. `skeinn context` 能输出 active task 与 work map。
