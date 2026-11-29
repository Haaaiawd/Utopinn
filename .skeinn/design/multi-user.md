# 多用户(私有部署):现状证据 + 差距 + 推荐方案

- Kind: design / system
- Status: implemented(2026-11-28 更新:TASK-073 隔离收口 + PR #71~#75 邀请码注册/登录落地页/新账户播种已落地;G3/G6 为已知部署注意项)
- 缘起:宿主想把服务开给同学用(LAN/私网部署,非公网 SaaS)。需要多账户 + 数据隔离。
- 结论先行:**服务端多用户栈已完整继承 Luker/ST,不需要重造。薄客户端登录动词、SPA 第一方登录面、邀请码自助注册与新账户 starter 播种都已补齐。**端到端隔离由 `apps/server/tests/multi-account-isolation.test.mjs` 钉死;注册仍不是开放 SaaS 账号系统,而是私有实例的可控开户面。

## 1. 现状证据(文件:行)

### 1.1 账户模型与目录隔离

| 证据 | 位置 |
|---|---|
| `ENABLE_ACCOUNTS = getConfigValue('enableUserAccounts', false)` 模块加载期定死 | `apps/server/src/users.js:31` |
| `DEFAULT_USER = {handle:'default-user', admin:true, enabled:true}` | `apps/server/src/constants.js:73-81` |
| `USER_DIRECTORY_TEMPLATE`:root='' + 26 个子目录(characters/chats/worlds/secrets 等) | `apps/server/src/constants.js:34-67` |
| `getUserDirectories(handle)` → `<dataRoot>/<handle>/<subdir>`,带缓存 | `apps/server/src/users.js:781-795` |
| 账户 store:node-persist @ `<dataRoot>/_storage`,key=`user:<handle>` | `apps/server/src/users.js:29,654-668` |
| 首启无用户时自动创建 DEFAULT_USER | `apps/server/src/users.js:664-667` |
| accounts-off:每请求 `request.user = DEFAULT_USER`(隐式 admin) | `apps/server/src/users.js:1078-1085` |
| `isRequestAdmin`:accounts-off → 任何人都是 admin | `apps/server/src/users.js:1323-1328` |

**即:`default-user/` 不是"写死单用户",它是 default-user 这个 handle 的目录;开 accounts 后新 handle 各自拿到 `<dataRoot>/<handle>/` 全套目录(建号时 `ensurePublicDirectoriesExist` + `checkForNewContent` 播种默认 SETTINGS,users-admin.js:924-928)。**

### 1.2 认证链(HTTP)

中间件顺序(`apps/server/src/server-main.js`):
```
helmet → compression → CORS(:245-270)
→ basicAuth(仅 listen&&basicAuthMode 时挂载,:272-274)
→ whitelist IP 白名单(:276-279) → hostWhitelist(:281) → accessLog(:283-285)
→ cookieSession(session-<hostname hash>,secret 存 <dataRoot>/cookie-secret.txt,:287-293;users.js:675-715)
→ setUserDataMiddleware(session.handle→request.user+directories;version 校验,密码变更即踢 session,users.js:1076-1140)
→ CSRF csrfSync(:298-351,豁免 /proxy/* 与 /api/sync/v1/session/*)
→ 公共路由:/api/users(public)、/api/storage(health)、/api/sync/v1、/card-runtime(:533-553)
→ requireLoginMiddleware(:556;无 request.user → 403)
→ enforceUserQuotaMiddleware(:557;写路径配额,users.js:1148-1200,前缀表 :37-64)
→ bodyParser 500mb(:566) → 全部私有路由(server-startup.js:64-179)
```

| 机制 | 位置 | 状态 |
|---|---|---|
| `POST /api/users/login`(scrypt 校验,限流 5/min,OAuth-only 账户拒密码登录) | `users-public.js:654-713` | ✅ 现成 |
| `POST /api/users/list`(登录页用户清单;`enableDiscreetLogin` 隐藏) | `users-public.js:620-652` | ✅ |
| `POST /api/users/register`(限流;`adminSettings.accountRegistration.enabled` 门控) | `users-public.js:353-420` | ✅ 默认关 |
| `POST /api/users/recover-step1/2`(6 位码打到服务端 console) | `users-public.js:715-816` | ✅ |
| OAuth GitHub/Discord(start/callback,auto-create 可控) | `users-public.js:422-618` | ✅ 默认关 |
| `tryAutoLogin`:单用户无密码自动登录 + Authelia/Authentik SSO 头 + perUserBasicAuth | `users.js:849-895,903-991` | ✅ |
| `GET /login` → `public/login.html`(旧 jQuery 页,恒可服务,不依赖 LUKER_SERVE_LEGACY) | `server-main.js:394` + `users.js:1215-1233` | ✅ |
| `GET /` 未登录 → `shouldRedirectToLogin` → /login | `server-main.js:369-380` + `users.js:838-840` | ✅ |

**注意:`resolveUserFromBasicAuth`(users.js:1002-1036)只被 `basicUserLogin` 经 `tryAutoLogin` 消费,即只在 `GET /login` 路径上把 Basic 头翻译成 session.handle。裸 Basic 头调 API 不会鉴权——薄客户端必须走「先 login 拿 cookie」路径。**

### 1.3 WS / 生成任务隔离

| 证据 | 位置 |
|---|---|
| `POST /api/ws-ticket` 铸一次性 256-bit 票,TTL 30s,绑 `req.user.profile.handle` | `ws-ticket-router.js:22-46,86-92` |
| WS `/api/ws-delivery` upgrade:`Sec-WebSocket-Protocol: luker-ws-ticket.<t>` → `verifyWsTicket` → `ws.userHandle` | `plugins/utopinn-delivery.js:38-46,108-135` |
| 订阅任务经 `getTaskByRequestId(requestId, ws.userHandle)` 按 handle 校验 owner | `utopinn-delivery.js:166-179` + `luker-generation.js:480-489` |
| generationJobs 按 `job.handle` 过滤(list/get/active 全路径) | `luker-generation.js:511-512,1508-1529,1535-1559` |

### 1.4 管理面(admin)与自助面(private)

| 面 | 路由(`POST /api/users/*`) | 位置 |
|---|---|---|
| 生命周期 | `/get /create /delete(purge) /enable /disable /promote /demote /set-quota /slugify` | `users-admin.js:705-994` |
| 总览 | `/overview`(用户+存储字节+配额+security 告警) | `users-admin.js:323-381` |
| 实例设置 | `/settings/get|save`(默认配额/注册开关/OAuth 配置) | `users-admin.js:383-401` + `admin-settings.js:9-36` |
| config.yaml | `/config/get|save`(YAML 校验 + 安全闸:liste 无认证层拒存) | `users-admin.js:403-512` |
| 自助 | `/me /logout /change-avatar /change-password /change-name /backup /restore-backup /lan-migration/* /announcements/me/* /storage/inspect` | `users-private.js:977-1875` |
| 安全启动闸 | listen && 无任何认证层 → exit(1);admin 无密码 → 自动铸随机密码打 stderr | `users.js:182-281` |

Web SPA 已接:`apps/web/src/api/admin.ts`(285-373 全动词)+ `account.ts`(getMe/changeName/changePassword);`features/admin.tsx` i18n 已含 "Login gate ON/OFF" 横幅与 handle 管理文案。

### 1.5 数据隔离度

- **目录级**:characters/chats/groups/worlds/presets(instruct/context/sysprompt/reasoning/novelAI/koboldAI/openAI/textGen)/settings.json/secrets.json/extensions/vectors/themes/backups/user(图片/文件)/thumbnails —— 全部 `<dataRoot>/<handle>/` 下,互不可见。
- **存储引擎**:sqlite = `<handle>/luker-storage.sqlite`;mysql/postgres = 单库 `handle` 列隔离(`default/config.yaml:8-21`)。
- **secrets**:每 handle 独立 `secrets.json`(`endpoints/secrets.js:118-135`)。
- **缓存键**:diskCache/ETag 的 `?account=<handle>` 参数只是隐私校验(characters.js:2444),不是越权通道。
- **card-runtime**:public 面靠不可猜 mountId 能力(server-main.js:546-553),不带 session 权限,天然不跨户。

## 2. 差距(Gap)

| # | 缺口 | 影响 | 证据 |
|---|---|---|---|
| G1 | ~~**薄客户端无 login 动词**~~ **已补(TASK-071)**:api-client 长出 `account` 域 + 真 cookie 罐;mobile session.ts login/logout/me + SecureStore jar;CLI `login/logout/whoami` + 0600 session 档 | 剩余:mobile 登录屏 UI(api 层已通) | `packages/api-client/src/account.ts`;`apps/mobile/src/api/session.ts:260-311`;`apps/cli/utopinn-cli.mjs:1205-1287` |
| G2 | ~~**SPA 无登录页**~~ **已补并升级(PR #73/#74)**:匿名 `/` 与 `/login` 在 SPA 模式直接服务 `apps/web`;`AuthGate` 不挂载 shell,改渲染独立 `LoginLanding`(品牌列+表单列,移动键盘可达);在途会话失效仍由 `LoginGate` 接管。legacy 模式保留独立 `/login` 页 | 收口 | `apps/web/src/components/shell/LoginLanding.tsx`;`LoginGate.tsx`;`server-main.js` SPA 分支 |
| G3 | **default-user 仍是 admin 且无密码**;listen+accounts 首次启动会自动铸随机密码打 stderr(安全闸已有),但宿主体验是"密码在日志里" | 首次开放部署的操作摩擦 | `users.js:200-263` |
| G4 | ~~**新 handle 从空目录开始**~~ **已补(PR #75/#78)**:所有新账户统一经 `provisionNewAccount`——先 scaffold/content 单文件,再 `<dataRoot>/_seed` 目录载荷;starter card、CardApp tree、世界书可随注册落账号,失败不阻断开户且可 backfill | 收口 | `services/account-provisioning.js`;`services/seed-content.js`;`scripts/seed-accounts.js` |
| G5 | 账户开关是**模块加载期常量**,config/save 热更后必须重启进程 | admin UI 改 enableUserAccounts 需重启 | `users.js:31`;users-admin.js:500-504 已标 restartRecommended |
| G6 | HTTP 明文:LAN 可接受,公网/校园网必须 TLS 或隧道 | secret/密码/聊天内容过路明文 | `ssl.enabled:false` 默认;`default/config.yaml:91-100` |

## 3. 推荐方案

### 3.1 部署配置(私有部署推荐基线)

```yaml
listen: true
enableUserAccounts: true       # 主开关
whitelistMode: false           # 同学 IP 不固定就关;固定可留 true + 加段
basicAuthMode: false           # 不需要
perUserBasicAuth: false        # 不需要(cookie+login 更顺)
enableDiscreetLogin: true      # 不向外广播用户清单
sessionTimeout: 604800         # 7 天,-1=400 天也行
securityOverride: false        # 保留安全闸
ssl: 或交给 frp/cloudflared/Caddy 终结
```
改 config 需重启(G5)。admin UI `/api/users/config/save` 有安全闸,不会写出自杀配置。

### 3.2 开户流程(私有部署:admin 建号或邀请码自助注册)

**默认仍不开放注册。**两条合规路径:

1. **admin 建号**:`accountRegistration.enabled=false` 时,宿主在管理视图 `/api/users/create` 逐人建号(handle+显示名+初始密码),可选 `set-quota`。
2. **邀请码自助注册**:确实要让朋友自己开户时,打开 `accountRegistration.enabled`,并建议同时打开 `requireInviteCode`。admin 在管理面铸码(`/api/users/invites/create`,可设 maxUses/expiresAt/note)、撤销(`/invites/revoke`)、查看使用轨迹(`/invites/list`);访客在 SPA 注册表单提交 handle/显示名/密码/邀请码。邀请码消费在进程内写队列里序列化,最后一次使用不能双花;建号失败会回滚账户并退还邀请码, cheap validation 失败不消耗次数。

- `default-user`:开 accounts 后仍是首个 admin + 兜底(不可删)。**建议宿主给它设密码**;首次 listen 自动铸密码打 stderr 只是兜底,不是好体验。
- 朋友登录:浏览器 → `http://host:port/` 或 `/login` → SPA `LoginLanding` → handle+密码 → 进 shell。SPA 模式不再把访客弹到 legacy jQuery 登录页;legacy 模式才保留旧页。
- 注册开放时,单密码 bootstrap default-user 不再被 `singleUserLogin` 自动登录——否则所有访客都会直接掉进宿主账户。registration-off 的单人免密自动登录保留。

### 3.3 客户端补齐(按优先级)——TASK-071 落地状态

> **已落地(TASK-071,2026-11-22;SPA 面 2026-11-27 再升级)**:1-4 完成。api-client/mobile/CLI 登录链实弹验证(:18998 隔离实例,双 handle 隔离 + perm-403 保活全过);Web SPA 先有 `LoginGate`,后由 PR #73/#74 升级为匿名整页 `LoginLanding`。
> 实现时纠出的隐藏坑:**`/csrf-token` 必须带当前 cookie 去取**(cookie-session
> 把 csrfToken 存 session 内,不带 cookie 就换了匿名 session——perm-403 的
> autoReauth 会把登录态登出)。三家客户端(api-client/mobile/CLI)已同款修法。

1. **api-client 加 account 域**(所有薄客户端受益):
   ```
   client.account.login(handle, password)  // GET /csrf-token(autoSession 已有)
                                           // → POST /api/users/login {handle,password}
                                           // → 响应 Set-Cookie 收入 jar(已有)
   client.account.logout()                 // POST /api/users/logout
   client.account.me()                     // GET /api/users/me
   ```
   要点:login 是 CSRF 保护的 POST —— `fetchCsrfToken` 必须先跑(index.ts:140-152 已有);login 成功后**同一 cookie jar 直接可用**,无需额外动作。403 时 autoReauth 重试逻辑已就位。
2. **mobile**:session.ts 已有 jar + CSRF 轮换;补 login 屏(server URL 已有 SecureStore 持久化,加 handle+password 字段;cookie 也落 SecureStore 免重登)。403→重登录。
3. **CLI**:`utopinn-cli.mjs` 同款握手,加 `--login/--handle/--password` 或交互式 login 子命令。
4. **Web SPA**:**已完成**。`/login` 与匿名 `/` 在 SPA 模式都服务 `apps/web`;`AuthGate` 对游客只渲染 `LoginLanding`,不挂 shell DOM。登录/注册都走 `/api/users/*` 真接口,错误码本地化;`auth-expired` 仍由 `LoginGate` 接管。

### 3.4 数据播种(已实现,语义见 content-provisioning.md)

新账户不再从空目录开始。统一入口是 `provisionNewAccount(directories)`:

1. `checkForNewContent` 播 scaffold/content index 声明的单文件(当前 starter card PNG);
2. `seedUserDirectories` 播 `<dataRoot>/_seed` 目录载荷(当前 CardApp tree 与世界书)。

语义:copy-only、never overwrite、atomic publish、quota-aware、non-fatal。**不复制 secrets/chats**;settings 只走 content/scaffold 的正常设置播种。存量账户补播用 `scripts/seed-accounts.js`,先 `--dry-run` 再实跑。详细红线与操作口径见 `.skeinn/design/content-provisioning.md`。

### 3.5 安全边界提醒

#### 3.5.1 隔离洞审计(TASK-073,已修/残余清单)

**已修**:
- `luker-generation.js createGenerationJob`:`job_id` 由客户端供且全局键控,回收旧 job 前**未校 owner**——B 重发 A 的 job_id 会 abort A 的在途上游、清掉 A 的事件缓冲并嫁接 persistTarget。现为 fail-closed:异主 job_id → `null`(runner 报 500),本人重试语义不变。回归:`multi-account-isolation.test.mjs` 子测试 12。

**审计过、确认隔离(无需修)**:
- job 读面/abort:`getTaskByRequestId(requestId, expectedOwner)` 异主 throw forbidden;WS 订阅绑 `ws.userHandle`。
- chat_state/izumi/mvu:repo key 含 handle,B 打 A 的 `{avatar_url,file_name}` → 404。
- card-runtime mounts:mint/list/revoke 按 `request.user.profile.handle`;public `/card-runtime/m/:id` 是**能力制**(不可猜 mountId),匿名可读为刻意设计——mountId 不经 API 向异主泄露。
- shared secrets:`<dataRoot>/_shared/secrets.json`,`share.mode` 缺省 none(不落共享档);`handles` 名单逐条放行;admin 六动词 `requireAdminMiddleware` 挡普通用户;promote 是**复制**非转移。
- script runs/TH/诊断:`meta.handle` 归属校验,diag admin-only。

**残余注意项(文档级,非代码洞)**:
- 生成 job 事件流里若客户端猜中他人 `requestId`,subscribe 面已由 `getTaskByRequestId` 挡;create 面本任务已挡 —— 两层都在,无残余。
- `GET /login` 的 `perUserBasicAuth`/SSO 头路径未在本测试覆盖(部署可选功能,默认关)。
- 账户目录若先手工落盘再 admin create 同名 handle,旧数据归新账户(§3.6,已记)。

- **accounts-off 时人人 admin**(`isRequestAdmin` users.js:1324)——listen 开给同学前 `enableUserAccounts` 必须 true,否则朋友能读 config.yaml、管插件、看任意 handle 存储。
- recover 流程把 6 位码打到**服务端 console**——私有部署下只有宿主能看到,等于"找宿主要重置码",可接受。
- `/api/users/list` 公开列用户 → `enableDiscreetLogin: true`。
- `session.version` 随密码/salt 变化失效(users.js:1063-1068,1114-1126)——改密即踢全端,自然正确。
- sync(`/api/sync/v1`)是独立 bearer-token 体系,跨设备同步按 handle 作用域,不受 accounts 影响;`/card-runtime` mountId 能力制同理,无需改动。
- 公告 `/announcements`(admin 发,用户 `/announcements/me/*` 收)可当"宿主通知栏"顺手用。

### 3.6 迁移注意

- 现有 `default-user/` 数据零迁移——handle 机制本来就活在,只是开闸。
- 若 dataRoot 里已有手工建的 `<handle>/` 目录但 `_storage` 无 `user:<handle>` 记录 → 该目录不会被认领;admin `/create` 建同名 handle 时会复用目录(ensurePublicDirectoriesExist 幂等),旧数据直接归该账户——可作为"把 default-user 数据迁给新账户"的手工路径:`mv default-user myhandle` + admin create `myhandle`。**但 settings.json/secrets.json 会随之过户,接受即合理。**
- 切换 storage.mode 后这套隔离语义不变(handle 列),无需额外处理。
