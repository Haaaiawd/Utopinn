// native node modules
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import dns from 'node:dns';
import process from 'node:process';
import http from 'node:http';
import https from 'node:https';

import cors from 'cors';
import { csrfSync } from 'csrf-sync';
import express from 'express';
import compression from 'compression';
import cookieSession from 'cookie-session';
import multer from 'multer';
import responseTime from 'response-time';
import helmet from 'helmet';
import bodyParser from 'body-parser';
import storage from 'node-persist';
import { ByteBudgetLedger } from './util/byte-budget.js';

// Timestamp all console output and capture to circular log buffer.
// JSON.stringify throws on circular references / BigInt — if the wrapper ever
// throws, callers see a TypeError from console.error and (worst case) the
// uncaughtException handler re-enters the same wrapper, re-throws, and Node
// aborts with an empty stderr. So: serialize defensively, and never let buffer
// bookkeeping interfere with the underlying console call.
const BACKEND_LOG_MAX = 500;
// Byte budget for the backend log buffer. Entries serialize whole objects
// with JSON.stringify, so full provider bodies produce ~0.5 MB entries and
// 500 of them would retain ~250 MB. 128 MB caps that at ~3% of Node's ~4 GB
// default old-space while keeping the post-mortem tail of backend logs
// useful. This buffer also ships inside /api/debug-export bundles, so the
// bound protects bundle sizes too.
const BACKEND_LOG_BYTE_BUDGET_BYTES = 128 * 1024 * 1024;
export const backendLogBuffer = [];
const backendLogLedger = new ByteBudgetLedger(BACKEND_LOG_BYTE_BUDGET_BYTES);
let backendLogCounter = 0;
function serializeLogArg(value) {
    if (typeof value === 'string') return value;
    try {
        const serialized = JSON.stringify(value);
        if (serialized !== undefined) return serialized;
    } catch { /* fall through */ }
    try {
        return util.inspect(value, { depth: 4, maxArrayLength: 100, breakLength: 140 });
    } catch {
        return String(value);
    }
}
['log', 'warn', 'error'].forEach((level) => {
    const original = console[level].bind(console);
    console[level] = (...args) => {
        const ts = new Date().toISOString();
        try {
            const entry = { id: ++backendLogCounter, ts, level, message: args.map(serializeLogArg).join(' ') };
            if (backendLogBuffer.length >= BACKEND_LOG_MAX) {
                backendLogLedger.untrack(backendLogBuffer[0]);
                backendLogBuffer.shift();
            }
            backendLogBuffer.push(entry);
            backendLogLedger.track(entry);
            // Byte budget: evict oldest first; the newest entry always
            // survives so a single oversized line is still captured.
            while (backendLogLedger.isOver() && backendLogBuffer.length > 1) {
                backendLogLedger.untrack(backendLogBuffer[0]);
                backendLogBuffer.shift();
            }
        } catch { /* never let log capture wreck the underlying console call */ }
        original(`[${ts}]`, ...args);
    };
});

// Node diagnostic reports — written on fatal V8 errors, uncaught exceptions,
// and OS signals. These are the only artefact left behind when a native
// module SEGVs and the process aborts without flushing stderr (the rename
// silent-crash class of bug). Reports land in <DATA_ROOT>/diagnostic-reports
// as JSON containing the native stack, JS stack, heap snapshot pointers,
// and open libuv handles. Always-on; cost is zero until something crashes.
try {
    const reportDir = path.join(globalThis.DATA_ROOT || '.', 'diagnostic-reports');
    fs.mkdirSync(reportDir, { recursive: true });
    process.report.directory = reportDir;
    process.report.reportOnFatalError = true;
    process.report.reportOnUncaughtException = true;
    process.report.reportOnSignal = true;
} catch (error) {
    console.warn('Failed to configure Node diagnostic reports:', error);
}

// local library imports
import './fetch-patch.js';
import { HAS_WASM } from './runtime-capabilities.js';
import { serverDirectory } from './server-directory.js';

import { serverEvents, EVENT_NAMES } from './server-events.js';
import { loadPlugins } from './plugin-loader.js';
import {
    initUserStorage,
    getCookieSecret,
    getCookieSessionName,
    ensurePublicDirectoriesExist,
    getUserDirectories,
    getUserDirectoriesList,
    migrateSystemPrompts,
    migrateUserData,
    requireLoginMiddleware,
    enforceUserQuotaMiddleware,
    setUserDataMiddleware,
    shouldRedirectToLogin,
    cleanUploads,
    getSessionCookieAge,
    verifySecuritySettings,
    loginPageMiddleware,
    loginAutoLoginMiddleware,
    tryAutoLogin,
    migratePublicOverrides,
    isRequestAdmin,
    toKey,
} from './users.js';
import { initStorage, getStorageEngine } from './storage/index.js';
import { maybeFailFast } from './storage/fail-fast.js';

import getWebpackServeMiddleware from './middleware/webpack-serve.js';
import basicAuthMiddleware from './middleware/basicAuth.js';
import getWhitelistMiddleware from './middleware/whitelist.js';
import accessLoggerMiddleware, { getAccessLogPath, migrateAccessLog } from './middleware/accessLogWriter.js';
import multerMonkeyPatch from './middleware/multerMonkeyPatch.js';
import initRequestProxy from './request-proxy.js';
import initPrivateRequestFilter from './private-request-filter.js';
import cacheBuster from './middleware/cacheBuster.js';
import corsProxyMiddleware from './middleware/corsProxy.js';
import hostWhitelistMiddleware from './middleware/hostWhitelist.js';
import userCssMiddleware from './middleware/userCss.js';
import { storageErrorHandler } from './middleware/storage-errors.js';
import {
    getVersion,
    checkRemoteVersion,
    isUpdateCheckDisabled,
    color,
    removeColorFormatting,
    getSeparator,
    safeReadFileSync,
    setupLogLevel,
    setWindowTitle,
    getConfigValue,
    ensureDirectory,
} from './util.js';
import { installLogCapture } from './log-capture.js';
import { getBufferForHandle as getInspectorBufferForHandle } from './request-inspector.js';
import {
    UPLOADS_DIRECTORY,
    SERVER_PLUGINS_DIRECTORY,
    DEFAULT_USER,
    setGlobalExtensionsDirectory,
    setServerPluginsDirectory,
    setBackupsDirectory,
} from './constants.js';

// Routers
import { router as usersPublicRouter } from './endpoints/users-public.js';
import { router as syncRouter } from './endpoints/sync.js';
import { syncWriteGateMiddleware } from './sync/in-progress-gate.js';
import { startSyncService } from './sync/sync-service.js';
import { router as storageHealthRouter } from './endpoints/storage-health.js';
import { cardRuntimePublicRouter } from './card-runtime/index.js';
import { createRendererCaptureRouter } from './endpoints/renderer-capture.js';
import { init as statsInit, onExit as statsOnExit } from './endpoints/stats.js';
import { checkForNewContent } from './endpoints/content-manager.js';
import { provisionSeedPool } from './services/seed-content.js';
import { provisionNewAccount } from './services/account-provisioning.js';
import { init as settingsInit } from './endpoints/settings.js';
import { ServerStartup, setupPrivateEndpoints } from './server-startup.js';
import { webServer, shutdownKernelFibers } from './kernel-boot.js';
import { diskCache } from './endpoints/characters.js';
import { migrateFlatSecrets } from './endpoints/secrets.js';
import { migrateGroupChatsMetadataFormat } from './endpoints/groups.js';
import { initializeAllUserMetadata } from './endpoints/image-metadata.js';
import { applyPendingSafeMode } from './safe-mode.js';

// Unrestrict console logs display limit
util.inspect.defaultOptions.maxArrayLength = null;
util.inspect.defaultOptions.maxStringLength = null;
util.inspect.defaultOptions.depth = 4;
installLogCapture();

/** @type {import('./command-line.js').CommandLineArguments} */
const cliArgs = globalThis.COMMAND_LINE_ARGS;

setGlobalExtensionsDirectory(cliArgs.globalExtensionsPath);
setServerPluginsDirectory(cliArgs.serverPluginsPath);
setBackupsDirectory(cliArgs.backupsPath);

if (!cliArgs.enableIPv6 && !cliArgs.enableIPv4) {
    console.error('error: You can\'t disable all internet protocols: at least IPv6 or IPv4 must be enabled.');
    process.exit(1);
}

// Set keep-alive preference for all HTTP/HTTPS requests.
http.globalAgent = new http.Agent({ keepAlive: cliArgs.enableKeepAlive });
https.globalAgent = new https.Agent({ keepAlive: cliArgs.enableKeepAlive });

const app = express();
// Root for Luker-shipped scaffolding (e.g. bundled skills under
// default/skills/global/). Endpoints that consume bundled content read it
// via req.app.get('lukerDefaultRoot') so tests can override per-request.
app.set('lukerDefaultRoot', path.join(serverDirectory, 'default'));
app.use(helmet({
    contentSecurityPolicy: false,
}));
// Allow JS Self-Profiling API in supported browsers.
// We send both legacy and mode-based directives for broader Chromium compatibility.
app.use((_, res, next) => {
    res.setHeader('Document-Policy', 'js-profiling, js-profiling-mode=lazy');
    next();
});
app.use(compression({
    filter: (req, res) => {
        const contentType = String(res.getHeader('Content-Type') || '');
        if (contentType.includes('text/event-stream') || contentType.includes('application/x-ndjson')) {
            return false;
        }
        return compression.filter(req, res);
    },
}));
app.use(responseTime());

// In-flight request tracker — when the process exits unexpectedly (signal,
// uncaught exception escaping a handler, native abort, stray process.exit),
// the exit hook below dumps whatever requests were still running so we know
// which endpoint took the server down.
const inFlightRequests = new Map();
// 关机 drain 用:postSetupTasks 注入 listening 中的 http(s) servers;
// exitProcess 时停止接入 + 有界等在途 + dispose 内核 fiber。
const httpServers = [];
const SHUTDOWN_DRAIN_TIMEOUT_MS = 10_000;
let inFlightSeq = 0;
app.use((req, res, next) => {
    const id = ++inFlightSeq;
    inFlightRequests.set(id, {
        id,
        method: req.method,
        path: req.path,
        startedAt: Date.now(),
    });
    const cleanup = () => inFlightRequests.delete(id);
    res.on('finish', cleanup);
    res.on('close', cleanup);
    next();
});

const corsEnabled = getConfigValue('cors.enabled', true, 'boolean');
if (corsEnabled) {
    const corsOrigin = getConfigValue('cors.origin', 'null');
    const corsMethods = getConfigValue('cors.methods', ['OPTIONS']);
    const corsAllowedHeaders = getConfigValue('cors.allowedHeaders', []);
    const corsExposedHeaders = getConfigValue('cors.exposedHeaders', []);
    const corsCredentials = getConfigValue('cors.credentials', false, 'boolean');
    const corsMaxAge = getConfigValue('cors.maxAge', null, 'number');

    /** @type {cors.CorsOptions} */
    const corsOptions = {
        origin: corsOrigin,
        methods: corsMethods,
        credentials: corsCredentials,
    };
    if (Array.isArray(corsAllowedHeaders) && corsAllowedHeaders.length > 0) {
        corsOptions.allowedHeaders = corsAllowedHeaders;
    }
    if (Array.isArray(corsExposedHeaders) && corsExposedHeaders.length > 0) {
        corsOptions.exposedHeaders = corsExposedHeaders;
    }
    if (corsMaxAge !== null && Number.isInteger(corsMaxAge)) {
        corsOptions.maxAge = corsMaxAge;
    }
    app.use(cors(corsOptions));
}

if (cliArgs.listen && cliArgs.basicAuthMode) {
    app.use(basicAuthMiddleware);
}

if (cliArgs.whitelistMode) {
    const whitelistMiddleware = await getWhitelistMiddleware();
    app.use(whitelistMiddleware);
}

app.use(hostWhitelistMiddleware);

if (cliArgs.listen) {
    app.use(accessLoggerMiddleware());
}

app.use(cookieSession({
    name: getCookieSessionName(),
    sameSite: 'lax',
    httpOnly: true,
    maxAge: getSessionCookieAge(),
    secret: getCookieSecret(globalThis.DATA_ROOT),
}));

app.use(setUserDataMiddleware);

// CSRF Protection //
if (!cliArgs.disableCsrf) {
    const csrfSyncProtection = csrfSync({
        getTokenFromState: (req) => {
            if (!req.session) {
                console.error('(CSRF error) getTokenFromState: Session object not initialized');
                return;
            }
            return req.session.csrfToken;
        },
        getTokenFromRequest: (req) => {
            return req.headers['x-csrf-token']?.toString();
        },
        storeTokenInState: (req, token) => {
            if (!req.session) {
                console.error('(CSRF error) storeTokenInState: Session object not initialized');
                return;
            }
            req.session.csrfToken = token;
        },
        skipCsrfProtection: (req) => {
            // CORS proxy passthroughs were the original carve-out.
            if (cliArgs.enableCorsProxy && /^\/proxy\//.test(req.path)) return true;
            // LAN sync `/session/*` is the cross-peer protocol: those
            // routes either authenticate via bearer token (`requireSyncToken`)
            // or via the user's basic-auth credentials forwarded by the
            // initiating peer (`/session/offer`). CSRF protection assumes
            // browser-driven cross-site attacks, which doesn't apply when
            // every legitimate caller is another Luker server's fetch()
            // (with no shared cookie jar). Without this carve-out, a server-
            // side `/pair/accept` call to the peer's `/session/offer` is
            // rejected with "Invalid CSRF token" — the peer has no way to
            // know the initiator's session-bound token.
            //
            // Limited to `/api/sync/v1/session/*` deliberately: the admin
            // routes (`/backends`, `/pair/start`, `/pair/accept`, etc.) are
            // browser-driven from the user's own page and remain CSRF-
            // gated.
            if (/^\/api\/sync\/v1\/session\//.test(req.path)) return true;
            return false;
        },
        size: 32,
    });

    app.get('/csrf-token', (req, res) => {
        res.json({
            'token': csrfSyncProtection.generateToken(req),
        });
    });

    // Customize the error message
    csrfSyncProtection.invalidCsrfTokenError.message = color.red('Invalid CSRF token. Please refresh the page and try again.');
    csrfSyncProtection.invalidCsrfTokenError.stack = undefined;

    app.use(csrfSyncProtection.csrfSynchronisedProtection);
} else {
    console.warn('\nCSRF protection is disabled. This will make your server vulnerable to CSRF attacks.\n');
    app.get('/csrf-token', (req, res) => {
        res.json({
            'token': 'disabled',
        });
    });
}

// Static files
// 新 SPA 产物:apps/web/dist 存在即由服务端直接供应(默认产品面),
// frame-ancestors/资产全部同源,不经 dev 代理。legacy 壳仅 LUKER_SERVE_LEGACY=1。
const WEB_DIST = path.join(serverDirectory, '..', 'web', 'dist');
const WEB_INDEX = path.join(WEB_DIST, 'index.html');
const serveWebSpa = process.env.LUKER_SERVE_LEGACY !== '1' && fs.existsSync(WEB_INDEX);

// Host index page
app.get('/', cacheBuster.middleware, async (request, response) => {
    // SPA mode serves the shell to guests too: AuthGate is the auth
    // boundary and renders LoginLanding for anyone without a session —
    // the same contract every history-fallback route below already
    // follows (none of them redirect). Bouncing guests '/' → '/login'
    // while loginAutoLoginMiddleware bounces them right back on a
    // passwordless bootstrap account was the anonymous redirect loop.
    // The 302 only makes sense for the legacy jQuery UI, whose login
    // form is a separate page the shell itself cannot render.
    if (!serveWebSpa && shouldRedirectToLogin(request)) {
        const query = request.url.split('?')[1];
        const redirectUrl = query ? `/login?${query}` : '/login';
        return response.redirect(redirectUrl);
    }

    if (serveWebSpa) {
        // The SPA route is also where the auto-login attempt must run: the
        // legacy flow reached it through the /login page, but the SPA's
        // /login redirects to '/' on success — so if '/' never attempted,
        // a lone passwordless account (single-operator instance) could
        // never establish a session at all. The cookie-session middleware
        // emits the session cookie on this same response. tryAutoLogin
        // itself honours the ?noauto opt-out and the registration-enabled
        // guard inside singleUserLogin; every failure still ends in the
        // shell, exactly like the login page's own fallback.
        try {
            const { basicAuthMode } = globalThis.COMMAND_LINE_ARGS;
            await tryAutoLogin(request, basicAuthMode);
        } catch (error) {
            console.error('Error during auto-login:', error);
        }
        return response.sendFile(WEB_INDEX);
    }
    if (process.env.LUKER_SERVE_LEGACY === '1') {
        return response.sendFile('index.html', { root: path.join(serverDirectory, 'public') });
    }
    // Kernel-only deployment: the legacy index is brand chrome we don't ship
    // by default — the status page at /_kernel is the canonical landing.
    return response.redirect('/_kernel');
});

// Callback endpoint for OAuth PKCE flows (e.g. OpenRouter)
app.get('/callback/:source?', (request, response) => {
    const source = request.params.source;
    const query = request.url.split('?')[1];
    const searchParams = new URLSearchParams();
    source && searchParams.set('source', source);
    query && searchParams.set('query', query);
    const path = `/?${searchParams.toString()}`;
    return response.redirect(307, path);
});

// Host login page.
// SPA mode: the new front end owns /login (LoginGate renders handle+password
// against POST /api/users/login). Only the legacy shell keeps its own page,
// and in that mode public/ is mounted below, so its assets resolve.
// Serving public/login.html here while public/ is NOT mounted was the bug:
// the page's style.css / css/login.css / img/logo.png then fell through to the
// SPA history fallback and were answered with index.html, leaving the page
// completely unstyled (all form controls measured 0x0) — a blank grey screen.
// Both branches sit behind the same loginAutoLoginMiddleware: the
// auto-login check (single passwordless user, Authelia/Authentik headers,
// per-user Basic auth, ?noauto opt-out) ran on the legacy page and must run
// on the SPA path too — only the page sent afterwards differs.
if (serveWebSpa) {
    app.get('/login', loginAutoLoginMiddleware, (_req, res) => res.sendFile(WEB_INDEX));
} else {
    app.get('/login', loginPageMiddleware);
}

// Host frontend assets.
// LUKER_SERVE_LEGACY=1 keeps serving the bundled jQuery UI from public/
// (e2e browser harness + golden-diff capture need it; set in _lib/server.js).
// Default off: kernel-only deployments get a minimal status page at /.
const webpackMiddleware = getWebpackServeMiddleware();
app.use(webpackMiddleware);
app.use(userCssMiddleware);
if (process.env.LUKER_SERVE_LEGACY === '1') {
    app.use(express.static(path.join(serverDirectory, 'public'), {}));
} else {
    const kernelStatusPage = `<!doctype html><meta charset="utf-8"><title>Utopinn kernel</title>
<body style="font:13px/1.6 system-ui,sans-serif;max-width:560px;margin:64px auto;color:#ddd;background:#141414">
<h1 style="font-size:20px">Utopinn kernel</h1>
<p>服务端内核在运行,但未找到 Web SPA 产物(apps/web/dist)。</p>
<ul>
<li>构建 SPA:<code>pnpm --filter @utopinn/web build</code> 后重启即自动挂载</li>
<li>开发模式:<code>pnpm --filter @utopinn/web dev</code></li>
<li>CLI:<code>node apps/cli/utopinn-cli.mjs doctor --server http://&lt;host&gt;:${process.env.SERVER_PORT || ''}</code></li>
<li>诊断:<code>GET /api/utopinn/diag/stats</code></li>
<li>旧 UI(仅参考):以 <code>LUKER_SERVE_LEGACY=1</code> 重启</li>
</ul></body>`;
    app.get('/_kernel', (_req, res) => res.type('html').send(kernelStatusPage));
    if (serveWebSpa) {
        // Legacy shell assets stay reachable even when the SPA is the front end:
        // style.css, css/, img/, webfonts/, sound/ … are referenced by cached
        // pages, old bookmarks and the legacy login page.
        //
        // Deliberately mounted per-subdirectory rather than as the whole public/
        // root: public/ also contains the 785KB legacy index.html, and exposing it
        // at /index.html would let a stale page shadow the SPA shell. Mounting only
        // the asset directories keeps exactly what the old markup needs and nothing
        // that can hijack a route.
        // login.html also references root-level legacy files. Serve them only
        // when the SPA does not already provide that name, otherwise a legacy
        // file shadows the SPA's own asset: /favicon.ico would resolve to
        // public/favicon.ico (Luker's, 25140B) instead of the SPA's 15086B icon,
        // and the browser tab would show Luker's icon on a Utopinn deployment.
        // Express resolves routes in registration order, so the guard has to be
        // here, before the mounts below.
        //
        // manifest.json is deliberately excluded: only the legacy pages reference
        // it, the SPA declares /site.webmanifest, and in SPA mode /login no longer
        // serves those pages — so there is no consumer left, and serving it just
        // leaked Luker's web manifest ("name": "Luker") into a Utopinn install.
        //
        // Serving the whole public/ root would additionally expose the 785KB
        // legacy index.html at /index.html.
        for (const rootFile of ['style.css', 'favicon.ico']) {
            const file = path.join(serverDirectory, 'public', rootFile);
            const spaFile = path.join(WEB_DIST, rootFile);
            if (fs.existsSync(file) && !fs.existsSync(spaFile)) {
                app.get(`/${rootFile}`, (_req, res) => res.sendFile(file));
            }
        }
        // Directory name is 'sounds' (plural) — that is what
        // public/scripts/luker-keep-alive.js requests for its silent keep-alive
        // media. Guarded by existsSync so a trimmed checkout still boots.
        for (const assetDir of ['css', 'img', 'webfonts', 'sounds', 'lib', 'locales', 'presets']) {
            const dir = path.join(serverDirectory, 'public', assetDir);
            if (fs.existsSync(dir)) {
                app.use(`/${assetDir}`, express.static(dir, { index: false }));
            }
        }
        app.use(express.static(WEB_DIST, { index: false }));
        // SPA history fallback: non-API/static-root GETs → index.html.
        // Static roots are mounted above, so what lands here is a shell route
        // (chat/hub/studio…).
        //
        // The asset-extension guard lives INSIDE the fallback handler, not in a
        // preceding middleware, and that placement is load-bearing. Real file
        // routes are registered after this block — /backgrounds/* and
        // /characters/* come from the userDataRouter in server-startup.js,
        // /thumbnail/*, /card-runtime/*, /tokenizers/* from further down. A
        // guard mounted as its own app.use() here would answer those with 404
        // before they ever ran, breaking chat backgrounds, character avatars and
        // CardApp bridge scripts. Scoping the check to "this request was about to
        // receive index.html" keeps every real handler reachable.
        //
        // Why the check exists at all: a request that looks like a real file
        // (.css/.js/.png/…) must never be answered with index.html. The browser
        // accepts it as Content-Type text/html, the stylesheet silently fails to
        // parse, and the page renders unstyled — which is exactly how the login
        // page went blank grey. A 404 shows up in devtools instead of silence.
        const STATIC_ASSET_RE = /\.(css|js|mjs|map|json|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|mp3|wav|ogg|mp4|webm|txt|xml)$/i;
        app.get(/^\/(?!api(\/|-extension)|card-runtime\/|characters\/|csrf-token|login|callback|lib\/|tokenizers|thumbnail|backgrounds\/|user\/|User%20Avatars|_kernel|assets\/|version|favicon).*$/, (req, res, next) => {
            if (STATIC_ASSET_RE.test(req.path)) {
                return res.status(404).type('text/plain').send('Not found');
            }
            if (req.method !== 'GET' && req.method !== 'HEAD') return next();
            res.sendFile(WEB_INDEX);
        });
    }
    // No else-branch '/' handler: the index route above already covers every
    // mode — SPA shell, legacy index, or a redirect here to /_kernel.
}

// Tokenizer libs and data — let the browser run tokenization directly instead
// of going through /api/tokenizers/* for every count. Read-only static assets.
app.use('/lib/tokenizers/web-tokenizers', express.static(
    path.join(serverDirectory, 'node_modules/@agnai/web-tokenizers/lib'),
    { maxAge: '7d', immutable: true },
));
app.use('/lib/tokenizers/js-tiktoken', express.static(
    path.join(serverDirectory, 'node_modules/js-tiktoken/dist'),
    { maxAge: '7d', immutable: true },
));
app.use('/tokenizers', express.static(
    path.join(serverDirectory, 'src/tokenizers'),
    { maxAge: '7d', immutable: true },
));

// js-tiktoken's chunk module does `import base64 from 'base64-js'` (bare specifier),
// which browsers can't resolve without an import map or bundler. Synthesize a
// single-file ESM that inlines base64-js as an IIFE shim. Computed once, cached
// in memory, auto-updates when js-tiktoken / base64-js change on disk.
let __tiktokenBundle = null;
function getTiktokenBundle() {
    if (__tiktokenBundle) return __tiktokenBundle;
    const distDir = path.join(serverDirectory, 'node_modules/js-tiktoken/dist');
    const chunkName = fs.readdirSync(distDir).find(f => f.startsWith('chunk-') && f.endsWith('.js'));
    if (!chunkName) throw new Error('Could not locate js-tiktoken chunk file');
    const base64js = fs.readFileSync(path.join(serverDirectory, 'node_modules/base64-js/index.js'), 'utf8');
    let chunk = fs.readFileSync(path.join(distDir, chunkName), 'utf8');
    const shim = `const base64 = (() => { const exports = {}; const module = { exports };\n${base64js}\nreturn module.exports; })();`;
    chunk = chunk.replace(/^import base64 from 'base64-js';/m, shim);
    __tiktokenBundle = chunk;
    return __tiktokenBundle;
}
app.get('/lib/tokenizers/js-tiktoken-bundle.js', (_req, res) => {
    try {
        res.type('application/javascript')
            .set('Cache-Control', 'public, max-age=3600, must-revalidate')
            .send(getTiktokenBundle());
    } catch (err) {
        console.error('Failed to synthesize js-tiktoken bundle:', err);
        res.status(500).type('text/plain').send('// js-tiktoken bundle synthesis failed: ' + err.message);
    }
});

// @agnai/sentencepiece-js ships pure CommonJS (`var fs = require('fs')` and
// `exports.SentencePieceProcessor = ...`), which browsers can't load natively.
// Wrap the raw dist in an ESM module with local `require`/`exports`/`module`/
// `__filename`/`__dirname` shims. The NODE-only branches inside Emscripten's
// init never execute in browser, so the fs stub never gets called.
let __sentencepieceBundle = null;
function getSentencepieceBundle() {
    if (__sentencepieceBundle) return __sentencepieceBundle;
    const src = fs.readFileSync(
        path.join(serverDirectory, 'node_modules/@agnai/sentencepiece-js/dist/index.js'),
        'utf8',
    );
    const wrapped = [
        '// Auto-synthesized ESM wrapper around @agnai/sentencepiece-js CommonJS dist.',
        '// __spFileCache lets the adapter pre-stash model bytes by URL, so the inner',
        '// `.load(url)` -> `fs__namespace.readFileSync(url)` sync call resolves to a',
        '// real buffer instead of throwing.',
        'const __spFileCache = new Map();',
        'const __fsShim = {',
        '    readFileSync(url) {',
        '        const buf = __spFileCache.get(url);',
        '        if (!buf) throw new Error("sentencepiece-js fs shim: no cached buffer for " + url + " — adapter must prefetch via __spFileCache.set() before sp.load()");',
        '        return buf;',
        '    },',
        '};',
        'const exports = {};',
        'const module = { exports };',
        'const __filename = "";',
        'const __dirname = "";',
        'const require = (id) => {',
        '    if (id === "fs") return __fsShim;',
        // Emscripten boilerplate at index.js:93 dereferences require("url").URL
        // when `typeof document === "undefined"` (module-worker scope). Without
        // this, sentencepiece init throws "require(...).URL is not a constructor"
        // inside the worker and every encode call silently rejects.
        '    if (id === "url") return { URL };',
        '    if (id === "path" || id === "module") return {};',
        '    throw new Error("sentencepiece-js bundle: unshimmed require(" + JSON.stringify(id) + ")");',
        '};',
        src,
        'const __SP_Processor = exports.SentencePieceProcessor;',
        'const __SP_cleanText = exports.cleanText;',
        'export { __SP_Processor as SentencePieceProcessor, __SP_cleanText as cleanText, __spFileCache };',
        'export default exports.default ?? exports;',
    ].join('\n');
    __sentencepieceBundle = wrapped;
    return __sentencepieceBundle;
}
app.get('/lib/tokenizers/sentencepiece-js-bundle.js', (_req, res) => {
    try {
        res.type('application/javascript')
            .set('Cache-Control', 'public, max-age=3600, must-revalidate')
            .send(getSentencepieceBundle());
    } catch (err) {
        console.error('Failed to synthesize sentencepiece-js bundle:', err);
        res.status(500).type('text/plain').send('// sentencepiece-js bundle synthesis failed: ' + err.message);
    }
});

// Public API
app.use('/api/users', usersPublicRouter);
// Public storage probe: mounted BEFORE requireLoginMiddleware so external
// monitors (k8s, load balancers, uptime checks) can poll without
// credentials. Returns engine kind + latency on success, 503 on ping failure.
app.use('/api/storage', storageHealthRouter);

// LAN-sync protocol. Mounted alongside the public router so peer-to-peer
// session traffic (`/session/*`, bearer-token auth) is reachable without a
// logged-in browser cookie. `isBasicAuthExemptRequest` lets `/health` and
// the `/session/*` paths through basic auth; session routes check their
// own token and offers their pairing credential.
app.use('/api/sync/v1', syncRouter);

// Card runtime public surface: serves untrusted card-embedded assets and the
// mount-scoped CDN proxy to sandboxed WebViews/iframes. Mounted BEFORE
// requireLoginMiddleware deliberately — authorization is the unguessable
// mountId capability minted via POST /api/card-runtime/mounts (which IS
// session+CSRF gated), so card code never needs nor receives user session
// authority. GET-only surface, so CSRF does not apply; a session cookie that
// reaches these routes anyway is ignored by every handler.
app.use('/card-runtime', cardRuntimePublicRouter);

// Everything below this line requires authentication
app.use(requireLoginMiddleware);
app.use(enforceUserQuotaMiddleware);

// Body parsing runs AFTER every access control above (Basic Auth, IP
// whitelist, host validation, cookie session, CSRF, account login,
// storage quota) so an unauthorized request is
// rejected before a single body byte is buffered. Authenticated users
// legitimately post large payloads (character imports, chat exports,
// settings saves), so the generous limit applies only inside the trust
// boundary.
app.use(bodyParser.json({ limit: '500mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '500mb' }));

app.post('/api/ping', (request, response) => {
    if (request.query.extend && request.session) {
        request.session.touch = Date.now();
    }

    response.sendStatus(204);
});

// Debug export endpoint.
// One-shot bundle export for troubleshooting: assembles every payload on the
// server so the browser never has to stringify the full ring buffer. The client
// posts its frontend-only fields (console logs, perf marks, UA/viewport, etc.)
// and gets back a single attachment combining everything below, with secrets
// redacted in one place.
const DEBUG_EXPORT_REDACT_PATTERNS = [
    { pattern: /sk-[a-zA-Z0-9]{20,}/g, replacement: 'sk-***REDACTED***' },
    { pattern: /Bearer\s+[a-zA-Z0-9\-_.]{20,}/g, replacement: 'Bearer ***REDACTED***' },
    { pattern: /(api[_-]?key|apikey|token|secret|password|passwd)\s*[=:]\s*["']?[^\s"',&]+/gi, replacement: '$1=***REDACTED***' },
    { pattern: /eyJ[a-zA-Z0-9\-_]{20,}\.[a-zA-Z0-9\-_]{20,}\.[a-zA-Z0-9\-_]{20,}/g, replacement: '***JWT-REDACTED***' },
    { pattern: /\b[a-f0-9]{40,}\b/gi, replacement: '***HEX-TOKEN-REDACTED***' },
];

function redactDebugExportString(input) {
    let out = String(input);
    for (const { pattern, replacement } of DEBUG_EXPORT_REDACT_PATTERNS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}

function redactDebugExportValue(value) {
    if (typeof value === 'string') return redactDebugExportString(value);
    if (Array.isArray(value)) return value.map(redactDebugExportValue);
    if (value && typeof value === 'object') {
        const cleaned = {};
        for (const [k, v] of Object.entries(value)) cleaned[k] = redactDebugExportValue(v);
        return cleaned;
    }
    return value;
}

// On-demand capture of the renderer behind the embedded webview. Mounted
// after requireLoginMiddleware so the admin predicate can read request.user.
app.use('/api/debug/capture', createRendererCaptureRouter({ isAdmin: isRequestAdmin }));

app.post('/api/debug/export', (request, response) => {
    const handle = String(request?.user?.profile?.handle || '');
    const isAdmin = isRequestAdmin(request);
    const client = (request.body && typeof request.body === 'object') ? request.body : {};

    const bundle = {
        exportedAt: new Date().toISOString(),
        scope: isAdmin ? 'admin' : 'user',
        client: {
            userAgent: typeof client.userAgent === 'string' ? client.userAgent : '',
            viewport: client.viewport && typeof client.viewport === 'object' ? client.viewport : null,
            devicePixelRatio: client.devicePixelRatio ?? null,
            platform: typeof client.platform === 'string' ? client.platform : '',
            language: typeof client.language === 'string' ? client.language : '',
            online: typeof client.online === 'boolean' ? client.online : null,
            connectionType: typeof client.connectionType === 'string' ? client.connectionType : '',
            memoryGB: client.memoryGB ?? null,
        },
        frontendLogs: Array.isArray(client.frontendLogs) ? client.frontendLogs : [],
        performanceMarks: Array.isArray(client.performanceMarks) ? client.performanceMarks : [],
        performanceMeasures: Array.isArray(client.performanceMeasures) ? client.performanceMeasures : [],
        requestInspector: handle ? getInspectorBufferForHandle(handle) : [],
    };

    if (isAdmin) {
        bundle.backendLogs = backendLogBuffer;
        bundle.runtime = {
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            uptime: process.uptime(),
            memory: process.memoryUsage(),
            cwd: serverDirectory,
        };
    }

    const redacted = redactDebugExportValue(bundle);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="luker-debug-${ts}.json"`);
    response.end(JSON.stringify(redacted, null, 2));
});

if (cliArgs.enableCorsProxy) {
    app.use('/proxy/:url(*)', corsProxyMiddleware);
} else {
    app.use('/proxy/:url(*)', async (_, res) => {
        const message = 'CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.';
        console.log(message);
        res.status(404).send(message);
    });
}

// File uploads — re-ensure destination per request so the upload doesn't
// ENOENT if the directory is removed after process start.
const uploadsPath = path.join(cliArgs.dataRoot, UPLOADS_DIRECTORY);
app.use(multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => {
            ensureDirectory(uploadsPath);
            cb(null, uploadsPath);
        },
    }),
    limits: { fieldSize: 500 * 1024 * 1024 },
}).single('avatar'));
app.use(multerMonkeyPatch);

// Sync write gate. Gated write requests hold a per-user reader slot; a sync
// snapshot or reconcile takes the writer side and new writes wait until it
// releases. Mounted after the sync router so /api/sync/v1/* is unaffected,
// after requireLoginMiddleware so request.user is populated, and after the
// multipart parser so an upload streams into the uploads directory before
// its request takes a slot. Every router that writes synced data is mounted
// below this line by setupPrivateEndpoints.
app.use(syncWriteGateMiddleware());

app.get('/version', async function (_, response) {
    const data = await getVersion();
    response.send({ ...data, updateCheckDisabled: isUpdateCheckDisabled() });
});

app.post('/api/system/update-check', async function (_, response) {
    const data = await checkRemoteVersion();
    response.send(data);
});

setupPrivateEndpoints(app);

// Storage-layer typed errors (StorageReadOnlyError / ConflictError /
// NotFoundError) thrown or forwarded by any of the routers above are mapped
// to clean HTTP responses here. Must come AFTER all route mounts and BEFORE
// `apply404Middleware` (which is registered by `.then(apply404Middleware)`
// after `preSetupTasks`) so unhandled errors don't fall through to a generic
// 500. Anything not recognized is passed through to Express's default error
// handler.
app.use(storageErrorHandler);

/**
 * Tasks that need to be run before the server starts listening.
 * @returns {Promise<void>}
 */
async function preSetupTasks() {
    const version = await getVersion();

    // Print formatted header
    console.log();
    console.log(`Utopinn ${version.pkgVersion}`);
    if (version.gitBranch && version.commitDate) {
        const date = new Date(version.commitDate);
        const localDate = date.toLocaleString('en-US', { timeZoneName: 'short' });
        console.log(`Running '${version.gitBranch}' (${version.gitRevision}) - ${localDate}`);
        checkRemoteVersion().then((remoteData) => {
            if (!remoteData.isLatest && ['staging', 'release'].includes(version.gitBranch)) {
                console.log('INFO: A newer tagged Utopinn version is available.');
                console.log('      Pull latest tags/changes to update.');
            }
        });
    }
    console.log();
    if (!HAS_WASM) {
        console.log(color.yellow('Runtime: WebAssembly unavailable (JITless). HTTP uses node-fetch; local inference, AVIF/WebP images, and non-OpenAI exact tokenization are degraded.'));
    }

    const directories = await getUserDirectoriesList();

    // Schema migrations must complete before downstream readers run, because
    // diskCache.verify / initializeAllUserMetadata / settingsInit / statsInit
    // all consume whatever shape these migrations leave behind.
    await migrateGroupChatsMetadataFormat(directories);

    // Content seeding can add new characters/worlds; finish before the
    // metadata/cache stages scan those directories.
    await checkForNewContent(directories);

    migrateFlatSecrets(directories);
    cleanUploads();
    migrateAccessLog();

    // IO-bound, mutually-independent: each touches disjoint state
    // (diskCache → character PNGs, settingsInit → settings backups,
    // statsInit → stats DB, initializeAllUserMetadata → avatar metadata).
    // Running serially on Android wastes hundreds of ms per user; the JS
    // event loop happily interleaves these fs reads.
    await Promise.all([
        diskCache.verify(directories),
        settingsInit(),
        statsInit(),
        initializeAllUserMetadata(directories),
    ]);

    // If the native launcher's boot watchdog left a sentinel (i.e. the
    // previous launch never produced a successful /api/ping), expand each
    // user's `disabledExtensions` to cover every third-party extension on
    // disk before any client connects. Re-enabling happens one-by-one from
    // the regular extensions UI.
    try {
        await applyPendingSafeMode(globalThis.DATA_ROOT);
    } catch (err) {
        console.warn('safe-mode: failed to apply pending sentinel', err?.message || err);
    }

    const cleanupPlugins = await loadPlugins(app, SERVER_PLUGINS_DIRECTORY);
    const consoleTitle = process.title;

    let isExiting = false;
    const exitProcess = async () => {
        if (isExiting) return;
        isExiting = true;
        try {
            // 1) 停止接入新连接;closeIdleConnections 清 keep-alive 空闲 socket
            //    (WS 升级后的 socket 由插件 fiber dispose 终止,见 shutdownKernelFibers)。
            for (const server of httpServers) {
                try {
                    server.close();
                    server.closeIdleConnections?.();
                } catch { /* already closed */ }
            }
            // 2) 有界等在途请求排空(默认 10s;生成中的流式回复属于在途)
            const deadline = Date.now() + SHUTDOWN_DRAIN_TIMEOUT_MS;
            while (inFlightRequests.size > 0 && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
            // 3) 插件 fiber 反序 dispose:路由摘除/定时器清理/WS terminate/写冲刷
            //    全部走各自 ctx.effect disposer(plugins/utopinn-delivery.js 等)。
            await shutdownKernelFibers();
        } catch (drainErr) {
            console.error('shutdown drain error:', drainErr?.message || drainErr);
        }
        await statsOnExit();
        if (typeof cleanupPlugins === 'function') {
            await cleanupPlugins();
        }
        diskCache.dispose();
        setWindowTitle(consoleTitle);
        process.exit();
    };

    // Set up event listeners for a graceful shutdown
    process.on('SIGINT', exitProcess);
    process.on('SIGTERM', exitProcess);
    process.on('uncaughtException', (err) => {
        console.error('Uncaught exception:', err);
        exitProcess();
    });
    // Express 4 does not forward async route handler rejections to
    // `next(err)`, so any unhandled rejection inside an `async` route would,
    // by Node defaults, transition to `uncaughtException` and tear the
    // process down. Log them and keep the server alive instead — a single
    // failing request should never take the whole server with it.
    process.on('unhandledRejection', (reason) => {
        console.error('Unhandled promise rejection:', reason);
    });
    // Make every process exit auditable: a silent crash with no stderr
    // output is otherwise indistinguishable from a clean shutdown. The
    // exit-hook writes straight to stderr.fd because the console wrapper
    // may already be torn down at that point, and it dumps any in-flight
    // requests so the offending endpoint is identifiable.
    process.on('beforeExit', (code) => {
        console.warn('Process beforeExit', { code, intentionalShutdown: isExiting });
    });
    process.on('exit', (code) => {
        try {
            const lines = [`Process exit code=${code} intentionalShutdown=${isExiting}`];
            if (inFlightRequests.size > 0) {
                lines.push(`  in-flight requests (${inFlightRequests.size}):`);
                for (const r of inFlightRequests.values()) {
                    lines.push(`    - ${r.method} ${r.path} (${Date.now() - r.startedAt}ms)`);
                }
            }
            process.stderr.write(lines.join('\n') + '\n');
        } catch { /* ignore */ }
    });

    // Add private request filter.
    const requestFilterOptions = {
        listen: cliArgs.listen,
        enabled: !!getConfigValue('privateAddressWhitelist.enabled', false, 'boolean'),
        privateAddressWhitelist: getConfigValue('privateAddressWhitelist.allowedRanges', ['127.0.0.0/8', '::1/128']),
        logBlocked: !!getConfigValue('privateAddressWhitelist.log.blockedRequests', true, 'boolean'),
        logAllowed: !!getConfigValue('privateAddressWhitelist.log.allowedRequests', false, 'boolean'),
        allowUnresolvedHosts: !!getConfigValue('privateAddressWhitelist.allowUnresolvedHosts', false, 'boolean'),
        enableKeepAlive: cliArgs.enableKeepAlive,
        requestProxyEnabled: !!cliArgs.requestProxyEnabled,
    };
    initPrivateRequestFilter(requestFilterOptions);

    // Add request proxy.
    initRequestProxy({ enabled: cliArgs.requestProxyEnabled, url: cliArgs.requestProxyUrl, bypass: cliArgs.requestProxyBypass, enableKeepAlive: cliArgs.enableKeepAlive, privateRequestFilterEnabled: requestFilterOptions.enabled });

    // Wait for frontend libs to compile
    await webpackMiddleware.runWebpackCompiler({ pruneCache: true });
}

/**
 * Tasks that need to be run after the server starts listening.
 * @param {import('./server-startup.js').ServerStartupResult} result The result of the server startup
 * @returns {Promise<void>}
 */
async function postSetupTasks(result) {
    startSyncService().catch(error => console.error('[sync] scheduler start failed', error));

    // Mount the WS delivery layer. Every /api/ws-delivery upgrade must
    // carry a single-use ticket via `Sec-WebSocket-Protocol:
    // luker-ws-ticket.<ticket>`. Tickets are minted on
    // `POST /api/ws-ticket` (see wsTicketRouter mount in server-startup.js)
    // which is gated by the full HTTP middleware stack — Basic Auth,
    // cookieSession, setUserData, requireLogin, CSRF — so the WS channel
    // is trusted the moment the upgrade completes.
    // WS 面已插件化:plugins/utopinn-delivery.js 经 webServer.registerUpgrade
    // 贡献 /api/ws-delivery(票验/心跳/订阅去重原样)。这里只需把统一
    // upgradeListener 挂上 —— 命中表才接管 socket,未命中不动。
    if (result.servers && result.servers.length > 0) {
        httpServers.push(...result.servers);
        for (const server of result.servers) {
            server.on('upgrade', webServer.upgradeListener());
        }
    }

    const browserLaunchHostname = await cliArgs.getBrowserLaunchHostname(result);
    const browserLaunchUrl = cliArgs.getBrowserLaunchUrl(browserLaunchHostname);
    const browserLaunchApp = String(getConfigValue('browserLaunch.browser', 'default') ?? '');
    const isAndroid = process.platform === 'android';

    if (cliArgs.browserLaunchEnabled && !isAndroid) {
        try {
            // TODO: This should be converted to a regular import when support for Node 18 is dropped
            const openModule = await import('open');
            const { default: open, apps } = openModule;

            function getBrowsers() {
                return {
                    'firefox': apps.firefox,
                    'chrome': apps.chrome,
                    'edge': apps.edge,
                    'brave': apps.brave,
                };
            }

            const validBrowsers = getBrowsers();
            const appName = validBrowsers[browserLaunchApp.trim().toLowerCase()];
            const openOptions = appName ? { app: { name: appName } } : {};

            console.log(`Launching in a browser: ${browserLaunchApp}...`);
            await open(browserLaunchUrl.toString(), openOptions);
        } catch (error) {
            console.error('Failed to launch the browser. Open the URL manually.', error);
        }
    } else if (cliArgs.browserLaunchEnabled && isAndroid) {
        console.log('Skipping automatic browser launch on Android runtime.');
    }

    if (cliArgs.heartbeatInterval > 0) {
        // Convert seconds to milliseconds for the timer
        const intervalMs = cliArgs.heartbeatInterval * 1000;
        const heartbeatPath = path.join(globalThis.DATA_ROOT, 'heartbeat.json');

        console.log(`Heartbeat enabled. Updating ${color.green(heartbeatPath)} every ${cliArgs.heartbeatInterval} seconds`);

        const writeHeartbeat = () => {
            try {
                fs.writeFileSync(heartbeatPath, JSON.stringify({ timestamp: Date.now() }));
            } catch (err) {
                console.error(`Failed to write heartbeat file at ${color.green(heartbeatPath)}:`, err.message);
            }
        };

        // Write immediately
        writeHeartbeat();

        // Loop using the converted milliseconds
        setInterval(writeHeartbeat, intervalMs).unref();
    }

    setWindowTitle('Utopinn WebServer');

    let logListen = 'Utopinn is listening on';

    if (result.useIPv6 && !result.v6Failed) {
        logListen += color.green(
            ' IPv6: ' + cliArgs.getIPv6ListenUrl().host,
        );
    }

    if (result.useIPv4 && !result.v4Failed) {
        logListen += color.green(
            ' IPv4: ' + cliArgs.getIPv4ListenUrl().host,
        );
    }

    const goToLog = `Go to: ${color.blue(browserLaunchUrl)} to open Utopinn`;
    const plainGoToLog = removeColorFormatting(goToLog);

    console.log(logListen);
    if (cliArgs.listen) {
        console.log();
        console.log('To limit connections to internal localhost only ([::1] or 127.0.0.1), change the setting in config.yaml to "listen: false".');
        console.log('Check the "access.log" file in the data directory to inspect incoming connections:', color.green(getAccessLogPath()));
    }
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');
    console.log(goToLog);
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');

    setupLogLevel();
    installLogCapture();
    serverEvents.emit(EVENT_NAMES.SERVER_STARTED, { url: browserLaunchUrl });
}

/**
 * Registers a not-found error response if a not-found error page exists. Should only be called after all other middlewares have been registered.
 */
function apply404Middleware() {
    const notFoundWebpage = safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'url-not-found.html')) ?? '';
    app.use((req, res) => {
        res.status(404).send(notFoundWebpage);
    });
}

/**
 * Sets the DNS resolution order based on the command line arguments.
 */
function setDnsResolutionOrder() {
    try {
        if (cliArgs.dnsPreferIPv6) {
            dns.setDefaultResultOrder('ipv6first');
            console.log('Preferring IPv6 for DNS resolution');
        } else {
            dns.setDefaultResultOrder('ipv4first');
            console.log('Preferring IPv4 for DNS resolution');
        }
    } catch (error) {
        console.warn('Failed to set DNS resolution order. Possibly unsupported in this Node version.');
    }
}

// User storage module needs to be initialized before starting the server
let createdDefaultUser = false;
initUserStorage(globalThis.DATA_ROOT)
    .then(async (result) => {
        ({ createdDefaultUser } = result);
        await setDnsResolutionOrder();
        await ensurePublicDirectoriesExist();
        // <dataRoot>/_seed is operator-owned once it exists: the shipped
        // default/_seed payload materializes only on a fresh install, so
        // an operator pool is never merged or overwritten. A provisioning
        // failure warns without holding startup — a broken starter card
        // must not take the server down.
        try {
            const { provisioned, errors, reconcile } = await provisionSeedPool();
            if (provisioned) {
                console.info('Provisioned _seed pool from the shipped default/_seed payload.');
            }
            for (const failure of errors) {
                console.warn(`_seed pool provisioning failed for ${failure.source}:`, failure.error);
            }
            for (const retired of reconcile?.retired ?? []) {
                console.info(`_seed pool: retired stale entry ${retired.entry} → ${retired.quarantinedTo}`);
            }
            for (const migrated of reconcile?.migrated ?? []) {
                console.info(`_seed pool: migrated seed payload ${migrated.entry} → shipped release copy (old bytes at ${migrated.backedUpTo})`);
            }
            for (const stale of reconcile?.stale ?? []) {
                console.warn(`_seed pool: ${stale.entry} — ${stale.reason}`);
            }
            for (const failure of reconcile?.errors ?? []) {
                console.warn(`_seed pool reconcile failed for ${failure.source}:`, failure.error);
            }
        } catch (error) {
            console.warn('_seed pool provisioning failed (starter card companions may be missing):', error);
        }
    })
    .then(migrateUserData)
    .then(migrateSystemPrompts)
    .then(migratePublicOverrides)
    .then(verifySecuritySettings)
    .then(() => initStorage({
        mode: getConfigValue('storage.mode', 'fs'),
        directoriesByHandle: getUserDirectories,
        mysql: getConfigValue('storage.mysql', null),
        postgres: getConfigValue('storage.postgres', null),
        acquireTimeoutMs: getConfigValue('storage.acquireTimeoutMs', 30000),
        retries: { transient: getConfigValue('storage.retries.transient', 3) },
    }))
    // Optional crash-on-boot: when storage.failFast=true, ping the engine
    // once and exit(1) on failure so the server doesn't accept traffic on a
    // broken storage stack. Default is false (lazy connect).
    .then(() => maybeFailFast(getStorageEngine(), getConfigValue('storage.failFast', false)))
    // Cross-mode restore scratch sweep — best-effort, runs in the background
    // so a slow disk doesn't block server start. Removes _xrestore_<id>
    // dirs under <dataRoot>/_storage-migrations/ older than 24h (left over
    // when a previous cross-mode restore was SIGKILL'd mid-run).
    .then(() => {
        import('./storage/migration/gc-scratch.js')
            .then(({ gcScratch }) => gcScratch({
                dataRoot: globalThis.DATA_ROOT,
                maxAgeMs: 24 * 3600 * 1000,
            }))
            .then((counts) => {
                if (counts.scanned > 0) {
                    console.info(`[gc-scratch] swept ${counts.removed}/${counts.scanned} stale scratch dirs (kept ${counts.kept}, errors ${counts.errors})`);
                }
            })
            .catch((err) => {
                console.warn('[gc-scratch] sweep failed (non-fatal):', err?.message || err);
            });
    })
    .then(async () => {
        if (!createdDefaultUser) {
            return;
        }
        // initUserStorage just created the bootstrap account — that IS
        // account creation, so the starter payload applies to it exactly
        // like a registration (skel semantics; same quota reservation as
        // users-public). Only NEW accounts: an existing default-user is
        // never backfilled at boot — scripts/seed-accounts.js stays the
        // deliberate backfill path. A copy failure warns and continues,
        // matching the registration block.
        //
        // This must run AFTER initStorage: the scaffold/content pass routes
        // repo-backed types (settings, presets, worlds) through the storage
        // engine — before init it cannot deliver them at all. It still runs
        // BEFORE preSetupTasks' all-users content sweep, which then finds
        // this account already current (its content.log says so).
        try {
            const directories = getUserDirectories(DEFAULT_USER.handle);
            const profile = await storage.getItem(toKey(DEFAULT_USER.handle));
            await provisionNewAccount(directories, { profile });
        } catch (error) {
            console.error(`Seed content copy failed for ${DEFAULT_USER.handle}:`, error);
        }
    })
    .then(preSetupTasks)
    .then(apply404Middleware)
    .then(() => new ServerStartup(app, cliArgs).start())
    .then(postSetupTasks);
