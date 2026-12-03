/**
 * Seed pool hardening — staged publish, quota reservation, dry-run honesty,
 * and starter-card visibility (node:test).
 *
 * Coverage for the PR review findings on seedUserDirectories / the
 * seed-accounts maintenance script:
 *
 *  - A failed nested copy must not leave a partial destination directory
 *    behind: the copy stages into a sibling `.seed-*` directory and publishes
 *    only a complete entry, so a repaired source is picked up by the next
 *    backfill pass instead of being skipped forever.
 *  - Starter entries reserve quota through checkUserStorageQuota (the same
 *    accounting shared-card installation uses). An entry that would push the
 *    account over quota is skipped and reported — registration still
 *    succeeds and the account never ends up over quota.
 *  - `seed-accounts.js --dry-run` must be truly read-only: no config file is
 *    created or migrated, no `_storage` directory is created, and no
 *    bootstrap `default-user` is inserted into an empty store.
 *  - The release seed pool actually delivers a usable card: the freshly
 *    registered user sees the character document in the library list and can
 *    open it — not just have a `card-apps/` asset directory on disk.
 *
 * The in-process tests drive services/seed-content.js directly against a
 * scratch DATA_ROOT; the quota test additionally boots node-persist +
 * checkUserStorageQuota on a scratch store. The end-to-end tests spawn a
 * real `node server.js` (same harness as login-spa-fallback.test.mjs) and
 * the script tests spawn the CLI itself.
 *
 * Run: node --test apps/server/tests/seed-pool.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const serverDir = path.resolve(import.meta.dirname, '..');
const WEB_INDEX = path.join(serverDir, '..', 'web', 'dist', 'index.html');
const SEED_ACCOUNTS_SCRIPT = path.join(serverDir, 'scripts', 'seed-accounts.js');
const DEFAULT_CONTENT_DIR = path.join(serverDir, 'default', 'content');
const DEFAULT_SCAFFOLD_DIR = path.join(serverDir, 'default', 'scaffold');
const WORLD_BOOK_NAME = '我没想当掌门啊｜世界书 v1.8.json';
const WORLD_BOOK_REL = `worlds/${WORLD_BOOK_NAME}`;
const BASE_WORLD_SHA256 = '9226a722cb2224bce63adf5c90ceebf7445b6258771d26a4f263e3fd74cfa693';

const hasSpa = fs.existsSync(WEB_INDEX);
const SKIP_NO_SPA = hasSpa ? false : 'apps/web/dist not built — run pnpm --filter @utopinn/web build first';

const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'utopinn-seed-pool-'));

// ---------------------------------------------------------------------------
// Fixtures + helpers
// ---------------------------------------------------------------------------

/** Minimal UserDirectoryList shape seedUserDirectories consumes — keys are USER_DIRECTORY_TEMPLATE keys. */
function makeUserDirs(root) {
    return {
        root,
        characters: path.join(root, 'characters'),
        worlds: path.join(root, 'worlds'),
        cardApps: path.join(root, 'card-apps'),
    };
}

/** Write a seed pool entry under <dataRoot>/_seed/<subdir>/<name>. */
function makeSeedEntry(dataRoot, subdir, name, files) {
    const dir = path.join(dataRoot, '_seed', subdir, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
        const file = path.join(dir, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
    return dir;
}

function listRelativeFiles(dir) {
    const out = [];
    const walk = (current, prefix) => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                walk(path.join(current, entry.name), rel);
            } else {
                out.push(rel);
            }
        }
    };
    walk(dir, '');
    return out.sort();
}

/**
 * Reconstruct the official pre-tiandao seed world byte-for-byte from the
 * current shipped JSON. The byte hash assertion is part of the fixture:
 * if any unrelated world content changes, the migration test must be
 * re-based deliberately instead of silently testing a synthetic payload.
 */
function makeBaseTiandaoWorldBuffer() {
    const currentPath = path.join(serverDir, 'default', '_seed', 'worlds', WORLD_BOOK_NAME);
    const world = JSON.parse(fs.readFileSync(currentPath, 'utf8'));
    const entry = Object.values(world.entries).find(e => Number(e.uid) === 948);
    assert.ok(entry, 'uid 948 must exist in the shipped world book');
    entry.content = entry.content.replace('天道不为审判或扫兴，只为世界接住极大想象力：意图不算、口嗨不算、已由世界自行消化的局部冲突不算；宁可漏判，不可错罚。\n', '');
    const start = entry.content.indexOf('【哨戒落账：常驻尺，不等于已触发】');
    const end = entry.content.indexOf('【终极造化：降伏天道，至高自由】');
    assert.ok(start >= 0 && end > start, 'tiandao inserted block boundaries must be present');
    entry.content = entry.content.slice(0, start) + entry.content.slice(end);
    entry.constant = false;
    entry.ignoreBudget = false;
    const boardRule = Object.values(world.entries).find(e => Number(e.uid) === 1111);
    assert.ok(boardRule, 'uid 1111 must exist in the shipped world book');
    boardRule.content = boardRule.content.replace('（财富榜/声望榜同构；N 用宗名，写全四字段）', '（财富榜/声望榜同构）');
    const yearEnd = Object.values(world.entries).find(e => Number(e.uid) === 1093);
    assert.ok(yearEnd, 'uid 1093 must exist in the shipped world book');
    yearEnd.content = yearEnd.content.replace('\n**状态口径**：开写前先读 stat_data.宗门榜 与本年名册、势力、资源、设施实绩：三榜名次、升降、批语与本宗位置一律按账上现状改写；账上不是第三十七位就不许照抄第三十七位，别宗升降也只按已发生剧情落笔。\n', '');
    // The base file had no trailing newline; the first-round patcher added one.
    const buf = Buffer.from(JSON.stringify(world, null, 4), 'utf8');
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), BASE_WORLD_SHA256,
        'fixture must reproduce the official base-release world bytes');
    return buf;
}

/** Materialize a pre-upgrade `_seed` pool carrying the official base world + provenance manifest. */
function makeBaseSeedPool(dataRoot, { mutateWorld = null } = {}) {
    const seedRoot = path.join(dataRoot, '_seed');
    const worldsDir = path.join(seedRoot, 'worlds');
    fs.mkdirSync(worldsDir, { recursive: true });
    const baseWorld = makeBaseTiandaoWorldBuffer();
    const worldBytes = mutateWorld ? mutateWorld(Buffer.from(baseWorld)) : baseWorld;
    const worldFile = path.join(worldsDir, WORLD_BOOK_NAME);
    fs.writeFileSync(worldFile, worldBytes);
    const readmeBytes = fs.readFileSync(path.join(serverDir, 'default', '_seed', 'README.md'));
    fs.writeFileSync(path.join(seedRoot, 'README.md'), readmeBytes);
    const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
    fs.writeFileSync(path.join(seedRoot, '.seed-manifest.json'), JSON.stringify({
        version: 1,
        payload: {
            'README.md': { sha256: hash(readmeBytes), bytes: readmeBytes.length },
            [WORLD_BOOK_REL]: { sha256: BASE_WORLD_SHA256, bytes: baseWorld.length },
        },
        retired: {},
    }, null, 2));
    return { seedRoot, worldFile, baseWorld, worldBytes };
}

function worldUid948(doc) {
    return Object.values(doc.entries ?? {}).find(e => Number(e.uid) === 948);
}

/** node-persist record: one file named sha256(key), JSON {key, value}. */
function seedStoredItem(dataRoot, key, value) {
    const storageDir = path.join(dataRoot, '_storage');
    fs.mkdirSync(storageDir, { recursive: true });
    const file = crypto.createHash('sha256').update(key).digest('hex');
    fs.writeFileSync(path.join(storageDir, file), JSON.stringify({ key, value }));
}

function seedAdminSettings(dataRoot, settings) {
    seedStoredItem(dataRoot, 'luker:admin-settings:v1', settings);
}

function storageFiles(dataRoot) {
    const storageDir = path.join(dataRoot, '_storage');
    return fs.existsSync(storageDir) ? fs.readdirSync(storageDir) : [];
}

/** Recursive byte total, same walk semantics as getDirectorySizeBytes. */
function dirSizeBytes(dir) {
    let total = 0;
    const stack = [dir];
    while (stack.length > 0) {
        const current = stack.pop();
        if (!fs.existsSync(current)) continue;
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(full);
            } else if (entry.isFile()) {
                total += fs.statSync(full).size;
            }
        }
    }
    return total;
}

/**
 * Byte total of the files a content index actually declares — what
 * checkForNewContent can seed into an account. Summing declared entries
 * (not dirSizeBytes of the source dir) keeps the quota budget honest when
 * a directory ships undeclared fixtures, e.g. default/content/ still
 * carries the retired default_* card PNG for the test corpus.
 */
function declaredIndexBytes(dir) {
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    let total = 0;
    for (const entry of index) {
        total += fs.statSync(path.join(dir, entry.filename)).size;
    }
    return total;
}

// ---------------------------------------------------------------------------
// Service-level tests (in-process, no server)
// ---------------------------------------------------------------------------

test('staged publish: a failed nested copy leaves no partial directory, and backfill completes after the source is repaired', async () => {
    const dataRoot = path.join(scratchRoot, 'svc-atomic');
    fs.mkdirSync(dataRoot, { recursive: true });
    makeSeedEntry(dataRoot, 'card-apps', '卡A', {
        'index.js': 'export const x = 1;',
        'assets/立绘/掌门.webp': crypto.randomBytes(256),
    });
    const dirs = makeUserDirs(path.join(dataRoot, 'tester'));

    globalThis.DATA_ROOT = dataRoot;
    const { seedUserDirectories } = await import('../src/services/seed-content.js');

    // Force the nested copy to fail mid-way: the implementation stages with
    // fs.promises.cp, so rejecting its first call is the deterministic
    // equivalent of the unreadable-asset failure from the report — and works
    // regardless of uid / filesystem permission semantics.
    const realCp = fs.promises.cp;
    let first = true;
    fs.promises.cp = async (...args) => {
        if (first) {
            first = false;
            throw Object.assign(new Error('simulated nested copy failure'), { code: 'EACCES' });
        }
        return realCp.apply(fs.promises, args);
    };
    let report;
    try {
        report = await seedUserDirectories(dirs);
    } finally {
        fs.promises.cp = realCp;
    }

    const dest = path.join(dirs.cardApps, '卡A');
    assert.equal(report.errors.length, 1, 'the failed entry must be reported');
    assert.equal(report.copied.length, 0);
    assert.ok(!fs.existsSync(dest), 'no partial destination may be published');
    const residue = fs.existsSync(dirs.cardApps)
        ? fs.readdirSync(dirs.cardApps).filter(n => n.startsWith('.seed-'))
        : [];
    assert.deepEqual(residue, [], 'failed staging copies must be cleaned up');

    // After the source is repaired the same call completes the card — this is
    // the backfill property fs.cp's early mkdir broke.
    const second = await seedUserDirectories(dirs);
    assert.deepEqual(second.errors, []);
    assert.deepEqual(second.copied, [dest]);
    assert.deepEqual(listRelativeFiles(dest), ['assets/立绘/掌门.webp', 'index.js']);
});

test('staged publish: an unreadable nested source directory publishes nothing (skipped when the FS ignores permission bits)', async (t) => {
    const dataRoot = path.join(scratchRoot, 'svc-eacces');
    fs.mkdirSync(dataRoot, { recursive: true });
    const entryDir = makeSeedEntry(dataRoot, 'card-apps', '卡B', {
        'index.js': 'x',
        'assets/secret.bin': 'secret',
    });
    const dirs = makeUserDirs(path.join(dataRoot, 'tester'));
    globalThis.DATA_ROOT = dataRoot;
    const { seedUserDirectories } = await import('../src/services/seed-content.js');

    const nested = path.join(entryDir, 'assets');
    fs.chmodSync(nested, 0o000);
    let report;
    try {
        // Some filesystems (and uid 0) ignore permission bits — probe before
        // asserting so the case degrades to a skip instead of a false fail.
        fs.readdirSync(nested);
        t.skip(`permission bits not enforced here (uid ${typeof process.geteuid === 'function' ? process.geteuid() : '?'})`);
    } catch {
        report = await seedUserDirectories(dirs);
    } finally {
        fs.chmodSync(nested, 0o755);
    }
    if (!report) return;

    const dest = path.join(dirs.cardApps, '卡B');
    assert.equal(report.errors.length, 1);
    assert.ok(!fs.existsSync(dest), 'no partial destination may be published');

    const second = await seedUserDirectories(dirs);
    assert.deepEqual(second.errors, []);
    assert.deepEqual(listRelativeFiles(dest), ['assets/secret.bin', 'index.js']);
});

test('quota: an entry that would exceed the account quota is skipped, reported, and never lands', async () => {
    const dataRoot = path.join(scratchRoot, 'svc-quota');
    const storageDir = path.join(dataRoot, '_storage');
    fs.mkdirSync(storageDir, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'config.yaml'), 'enableUserAccounts: true\n');
    makeSeedEntry(dataRoot, 'card-apps', 'fits', { 'a.bin': crypto.randomBytes(70_000) });
    makeSeedEntry(dataRoot, 'card-apps', 'too-big', { 'b.bin': crypto.randomBytes(70_000) });

    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.join(dataRoot, 'config.yaml'));
    const { default: storage } = await import('node-persist');
    await storage.init({ dir: storageDir, ttl: false, expiredInterval: 0 });

    globalThis.DATA_ROOT = dataRoot;
    const { checkUserStorageQuota } = await import('../src/users.js');
    const { seedUserDirectories } = await import('../src/services/seed-content.js');

    const dirs = makeUserDirs(path.join(dataRoot, 'quota-user'));
    const user = {
        profile: { handle: 'quota-user', admin: false, storageQuotaBytes: 100_000 },
        directories: dirs,
    };
    const report = await seedUserDirectories(dirs, {
        checkQuota: (bytes) => checkUserStorageQuota(user, bytes, { fresh: true }),
    });

    assert.deepEqual(report.copied, [path.join(dirs.cardApps, 'fits')]);
    assert.equal(report.quotaSkipped.length, 1, 'the oversized entry must be reported');
    assert.equal(report.quotaSkipped[0].destination, path.join(dirs.cardApps, 'too-big'));
    assert.equal(report.quotaSkipped[0].bytes, 70_000);
    assert.match(report.quotaSkipped[0].message, /[Qq]uota/);
    assert.ok(!fs.existsSync(report.quotaSkipped[0].destination));
    assert.deepEqual(report.errors, []);
    assert.ok(dirSizeBytes(dirs.root) <= 100_000, 'seeding must never push the account over quota');
});

test('file entries publish whole via link and never clobber user content; dryRun reports without writing', async () => {
    const dataRoot = path.join(scratchRoot, 'svc-files');
    fs.mkdirSync(dataRoot, { recursive: true });
    const seedFile = path.join(dataRoot, '_seed', 'worlds');
    fs.mkdirSync(seedFile, { recursive: true });
    fs.writeFileSync(path.join(seedFile, 'atlas.json'), '{"entries":{}}');
    fs.mkdirSync(path.join(dataRoot, '_seed', 'characters'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, '_seed', 'characters', 'atlas.png'), 'PNG-BYTES');

    const dirs = makeUserDirs(path.join(dataRoot, 'tester'));
    globalThis.DATA_ROOT = dataRoot;
    const { seedUserDirectories } = await import('../src/services/seed-content.js');

    const report = await seedUserDirectories(dirs);
    assert.equal(report.errors.length, 0);
    assert.equal(report.copied.length, 2);
    const destFile = path.join(dirs.worlds, 'atlas.json');
    assert.equal(fs.readFileSync(destFile, 'utf8'), '{"entries":{}}');
    assert.equal(fs.readFileSync(path.join(dirs.characters, 'atlas.png'), 'utf8'), 'PNG-BYTES');

    // Existing destination always wins — user content is never replaced.
    fs.writeFileSync(destFile, '{"user":true}');
    const second = await seedUserDirectories(dirs);
    assert.equal(second.copied.length, 0);
    assert.equal(second.skipped.length, 2);
    assert.equal(fs.readFileSync(destFile, 'utf8'), '{"user":true}');

    // dryRun reports the same plan while writing nothing.
    const freshDirs = makeUserDirs(path.join(dataRoot, 'dry'));
    const dry = await seedUserDirectories(freshDirs, { dryRun: true });
    assert.equal(dry.copied.length, 2);
    assert.ok(!fs.existsSync(freshDirs.root), 'dryRun must not create the account tree');
});

test('service: createUserFromOAuth provisions the full starter payload — scaffold card + pool book + mountable CardApp', async () => {
    // The OAuth callback is not hermetic — it exchanges codes with
    // github/discord — so coverage drives createUserFromOAuth (the real
    // seam, exported for tests) with a synthetic profile. The starter
    // card embeds its CardApp tree in card_app.files, so the account's
    // card-apps/<name>/ does not exist until the first mount extracts it.
    const dataRoot = path.join(scratchRoot, 'svc-oauth');
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'config.yaml'), 'enableUserAccounts: true\n');

    // Config path is process-wide: an earlier test may have set it already
    // (its config also enables user accounts, so it is equivalent). Only
    // set ours when nothing is set — getConfig() exits on an unset path.
    const { setConfigFilePath, getConfigFilePath } = await import('../src/util.js');
    if (!getConfigFilePath()) {
        setConfigFilePath(path.join(dataRoot, 'config.yaml'));
    }
    const { default: storage } = await import('node-persist');
    await storage.init({ dir: path.join(dataRoot, '_storage'), ttl: false, expiredInterval: 0 });

    globalThis.DATA_ROOT = dataRoot;
    const { getUserDirectories } = await import('../src/users.js');
    // Repo sinks (settings/presets/worlds seeded by the content pass)
    // resolve through the storage engine — same fs mode the server uses.
    const { initStorage } = await import('../src/storage/index.js');
    await initStorage({ mode: 'fs', directoriesByHandle: getUserDirectories });

    // Materialize the pool the way first boot does (provisionSeedPool
    // copies default/_seed → <dataRoot>/_seed).
    const { provisionSeedPool } = await import('../src/services/seed-content.js');
    await provisionSeedPool();
    const { createUserFromOAuth } = await import('../src/endpoints/users-public.js');
    const { createMount, entryFileExists } = await import('../src/card-runtime/mounts.js');

    // No avatar fields — the profile-picture fetch is skipped, keeping the
    // call hermetic.
    const user = await createUserFromOAuth('github',
        { id: '7', login: 'octo', name: 'Octo', email: 'octo@example.test' }, {});

    const directories = getUserDirectories(user.handle);
    assert.ok(fs.existsSync(path.join(directories.characters, '我没想当掌门啊.png')),
        'the scaffold starter card must land in characters/');

    // Mounting extracts card_app.files into card-apps/<name>/ — the path
    // that used to 404 with card_app_assets_missing when the asset tree
    // shipped separately.
    const mount = await createMount({ handle: user.handle, directories, charId: '我没想当掌门啊' });
    assert.ok(mount.id, 'the starter card must mint a mount, not fail card_app_assets_missing');
    assert.ok(entryFileExists(mount), 'the manifest entry file must exist on disk');
    assert.ok(fs.existsSync(path.join(directories.cardApps, '我没想当掌门啊', 'index.js')),
        'first mount must extract the embedded CardApp tree');
});

// ---------------------------------------------------------------------------
// Script-level tests: --dry-run honesty
// ---------------------------------------------------------------------------

function runSeedAccounts(args) {
    return spawnSync(process.execPath, [SEED_ACCOUNTS_SCRIPT, ...args], {
        cwd: serverDir,
        encoding: 'utf8',
        env: { ...process.env },
    });
}

test('--dry-run creates nothing: no config file, no _storage, no account tree', () => {
    const dataRoot = path.join(scratchRoot, 'script-dry-nostore');
    fs.mkdirSync(dataRoot, { recursive: true });
    makeSeedEntry(dataRoot, 'card-apps', '卡X', { 'index.js': 'x' });
    const configPath = path.join(dataRoot, 'config.yaml');

    const run = runSeedAccounts(['--dry-run', '--dataRoot', dataRoot, '--configPath', configPath]);
    assert.equal(run.status, 0, `dry run must exit 0\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`);

    // The store was absent, so there was nothing to enumerate — and dry-run
    // must not have initialized it or inserted the bootstrap default-user.
    assert.ok(!fs.existsSync(path.join(dataRoot, '_storage')), 'no _storage dir may be created');
    assert.ok(!fs.existsSync(configPath), 'no config file may be created');
    const leftovers = fs.readdirSync(dataRoot).filter(n => n !== '_seed');
    assert.deepEqual(leftovers, [], `unexpected writes: ${leftovers.join(', ')}`);
});

test('--dry-run reports the plan against an existing store but writes nothing', () => {
    const dataRoot = path.join(scratchRoot, 'script-dry-store');
    fs.mkdirSync(dataRoot, { recursive: true });
    makeSeedEntry(dataRoot, 'card-apps', '卡X', { 'index.js': 'x', 'assets/a.bin': 'aa' });
    seedStoredItem(dataRoot, 'user:alice', { handle: 'alice', name: 'Alice', admin: false, enabled: true });
    const configPath = path.join(dataRoot, 'config.yaml');
    const before = storageFiles(dataRoot);

    const run = runSeedAccounts(['--dry-run', '--dataRoot', dataRoot, '--configPath', configPath]);
    assert.equal(run.status, 0, `dry run must exit 0\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    assert.match(run.stdout, /would copy/, 'the plan must be reported');
    assert.match(run.stdout, /alice/);
    assert.match(run.stdout, /dry run/i);

    // Nothing landed: no account tree, no config, no bootstrap user record.
    assert.ok(!fs.existsSync(path.join(dataRoot, 'alice')), 'dry run must not create the account tree');
    assert.ok(!fs.existsSync(configPath), 'dry run must not create the config file');
    assert.deepEqual(storageFiles(dataRoot).sort(), before.sort(), 'no records may be added to the store');

    // Control: the real run DOES deliver the entry — the dry-run assertions
    // above mean something only because the write path is actually exercised.
    const real = runSeedAccounts(['--dataRoot', dataRoot, '--configPath', configPath]);
    assert.equal(real.status, 0, `real run must exit 0\nstdout:\n${real.stdout}\nstderr:\n${real.stderr}`);
    assert.match(real.stdout, /copied/);
    assert.ok(fs.existsSync(path.join(dataRoot, 'alice', 'card-apps', '卡X', 'index.js')));
    assert.ok(fs.existsSync(configPath), 'a real run creates the missing config as before');
});

test('--dry-run does not create or migrate a config — a minimal file stays byte-identical', () => {
    const dataRoot = path.join(scratchRoot, 'script-dry-nomig');
    fs.mkdirSync(dataRoot, { recursive: true });
    makeSeedEntry(dataRoot, 'card-apps', '卡Y', { 'index.js': 'y' });
    const configPath = path.join(dataRoot, 'config.yaml');
    const minimal = `dataRoot: ${JSON.stringify(dataRoot)}\nenableUserAccounts: true\n`;
    fs.writeFileSync(configPath, minimal);

    const run = runSeedAccounts(['--dry-run', '--configPath', configPath]);
    assert.equal(run.status, 0, `dry run must exit 0\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    assert.equal(fs.readFileSync(configPath, 'utf8'), minimal, 'dry run must not rewrite the config');
});

// ---------------------------------------------------------------------------
// End-to-end: real server
// ---------------------------------------------------------------------------

async function reservePort() {
    const net = await import('node:net');
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

async function waitReady(base, child, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`server exited early with code ${child.exitCode}`);
        }
        try {
            const res = await fetch(`${base}/csrf-token`);
            if (res.ok) return;
        } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error('server did not become ready');
}

/**
 * Same harness as login-spa-fallback.test.mjs: spawn `node server.js` in SPA
 * mode against a scratch dataRoot + --configPath. options.seed(dataRoot) runs
 * before boot; fn receives (base, {log, configPath, dataRoot}).
 */
async function withRealServer(fn, { seed } = {}) {
    const port = await reservePort();
    const dir = path.join(scratchRoot, `run-${port}`);
    const dataRoot = path.join(dir, 'data');
    const configPath = path.join(dir, 'config.yaml');
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(configPath, 'enableUserAccounts: true\n');
    if (seed) {
        await seed(dataRoot);
    }

    const env = { ...process.env, LUKER_SKIP_WEBPACK: '1' };
    for (const key of Object.keys(env)) {
        if (/^(SILLYTAVERN_|LUKER_)/.test(key) && key !== 'LUKER_SKIP_WEBPACK') {
            delete env[key];
        }
    }

    const child = spawn(process.execPath, [
        'server.js', '--dataRoot', dataRoot, '--port', String(port), '--configPath', configPath,
    ], {
        cwd: serverDir, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', d => { log += d.toString(); });
    child.stderr.on('data', d => { log += d.toString(); });

    const base = `http://127.0.0.1:${port}`;
    try {
        await waitReady(base, child);
        await fn(base, { log: () => log, configPath, dataRoot });
    } catch (err) {
        err.message += `\n--- server log ---\n${log.slice(-2000)}`;
        throw err;
    } finally {
        child.kill('SIGTERM');
        await new Promise(r => setTimeout(r, 500));
        if (child.exitCode === null) child.kill('SIGKILL');
    }
}

/** Minimal cookie jar for the register → authenticated-GET flow. */
class Session {
    cookies = new Map();
    absorb(res) {
        for (const c of res.headers.getSetCookie()) {
            const [pair] = c.split(';');
            const eq = pair.indexOf('=');
            if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
        }
    }
    header() {
        return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    async request(base, url, init = {}) {
        const headers = { ...(init.headers || {}), cookie: this.header() };
        const res = await fetch(`${base}${url}`, { ...init, headers, redirect: 'manual' });
        this.absorb(res);
        return res;
    }
}

async function registerUser(base, handle, password = 'test-pass-1234') {
    const session = new Session();
    const tokenRes = await session.request(base, '/csrf-token');
    const { token } = await tokenRes.json();
    const res = await session.request(base, '/api/users/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': token },
        body: JSON.stringify({ handle, name: handle, password }),
    });
    return { session, res };
}

test('e2e: registration skips an over-quota seed entry, reports it, and keeps the account under quota', { skip: SKIP_NO_SPA }, async () => {
    // defaultUserQuotaBytes leaves ~512KB of headroom over the content the
    // registration flow itself provisions (the merged default/scaffold +
    // default/content indexes, plus a slack allowance for
    // settings/content.log). The 200KB card fits; the 2MB one does not.
    const contentBytes = declaredIndexBytes(DEFAULT_CONTENT_DIR) + declaredIndexBytes(DEFAULT_SCAFFOLD_DIR);
    const quota = contentBytes + 512_000;

    await withRealServer(async (base, ctx) => {
        const { session, res } = await registerUser(base, 'seedquota');
        assert.equal(res.status, 200, `registration must succeed even when a seed entry does not fit\n${await res.text()}`);

        const accountRoot = path.join(ctx.dataRoot, 'seedquota');
        assert.ok(fs.existsSync(path.join(accountRoot, 'card-apps', '小卡', 'index.js')),
            'the entry that fits must be delivered');
        assert.ok(!fs.existsSync(path.join(accountRoot, 'card-apps', '大卡')),
            'the over-quota entry must be skipped entirely — no partial publish');
        assert.ok(dirSizeBytes(accountRoot) <= quota,
            'the account must not end up over its quota after seeding');
        assert.match(ctx.log(), /over quota/i, 'the skip must be logged');
    }, {
        seed: (dataRoot) => {
            seedAdminSettings(dataRoot, {
                accountRegistration: { enabled: true, requireInviteCode: false },
                storage: { defaultUserQuotaBytes: quota },
            });
            makeSeedEntry(dataRoot, 'card-apps', '小卡', { 'index.js': 'x', 'assets/p.png': crypto.randomBytes(200_000) });
            makeSeedEntry(dataRoot, 'card-apps', '大卡', { 'index.js': 'x', 'assets/p.png': crypto.randomBytes(2_000_000) });
        },
    });
});

test('e2e: a newly registered user sees the starter card in the library and can open it', { skip: SKIP_NO_SPA }, async () => {
    // The release starter card ships via default/scaffold/ (the operator-owned
    // release namespace — see default/scaffold/README.md): checkForNewContent
    // copies `characters/我没想当掌门啊.png` into every new account, and the
    // _seed pool pairs it with `card-apps/<name>/` (the CardApp assets scaffold
    // cannot carry). Assert the scaffold index really supplies that document —
    // if this check fails it is a product decision, not something a test may
    // silently paper over.
    const index = JSON.parse(fs.readFileSync(path.join(DEFAULT_SCAFFOLD_DIR, 'index.json'), 'utf8'));
    const charEntries = index.filter(e => e.type === 'character');
    assert.equal(charEntries.length, 1, 'default/scaffold must declare exactly one starter character');
    const [charEntry] = charEntries;
    assert.ok(fs.existsSync(path.join(DEFAULT_SCAFFOLD_DIR, charEntry.filename)),
        `the character document ${charEntry.filename} must exist in default/scaffold`);
    const charDir = path.basename(charEntry.filename, path.extname(charEntry.filename));

    await withRealServer(async (base) => {
        const { session, res } = await registerUser(base, 'cardviewer');
        const registerBody = await res.text();
        assert.equal(res.status, 200, `registration failed\n${registerBody}`);

        const list = await session.request(base, '/api/utopinn/characters');
        const listBody = await list.text();
        assert.equal(list.status, 200, `character list failed\n${listBody}`);
        const { items } = JSON.parse(listBody);
        const card = items.find(i => i.charDir === charDir);
        assert.ok(card, `${charDir} must appear in the new user's character list`);
        assert.equal(card.readable, true, 'the card must parse, not just be listed');

        // Regression for the duplicate-starter-card bug: the account must end
        // up with exactly one card carrying the starter name — no second copy
        // from the retired upstream `default_*` content entry, and no double
        // delivery when the _seed pool also ships a same-named character PNG.
        const sameName = items.filter(i => i.name === charDir || i.charDir === charDir);
        assert.equal(sameName.length, 1, `exactly one ${charDir} card expected, got: ${sameName.map(i => i.charDir).join(', ')}`);
        assert.ok(!items.some(i => i.charDir.startsWith('default_')),
            `no legacy default_-prefixed card may be seeded: ${items.map(i => i.charDir).join(', ')}`);

        const detail = await session.request(base, `/api/utopinn/characters/${encodeURIComponent(charDir)}`);
        const detailBody = await detail.text();
        assert.equal(detail.status, 200, `opening the card failed\n${detailBody}`);
        const doc = JSON.parse(detailBody);
        assert.ok(doc.name || doc.data?.name, 'the opened card must carry a name');
    }, {
        seed: (dataRoot) => {
            seedAdminSettings(dataRoot, {
                accountRegistration: { enabled: true, requireInviteCode: false },
            });
            // The CardApp asset side of the release pool — same directory the
            // release ships for the 掌门 card (name matches the card's own).
            makeSeedEntry(dataRoot, 'card-apps', '我没想当掌门啊', {
                'index.js': 'export default {};',
                'style.css': 'body{margin:0}',
                'assets/立绘/掌门.webp': crypto.randomBytes(64),
            });
            // The live pool also carries a same-named character PNG. It must
            // lose to the scaffold card (seedUserDirectories never overwrites)
            // instead of producing a second library entry — this fixture keeps
            // the original duplicate-delivery shape pinned.
            const seedChars = path.join(dataRoot, '_seed', 'characters');
            fs.mkdirSync(seedChars, { recursive: true });
            fs.writeFileSync(path.join(seedChars, '我没想当掌门啊.png'), 'STALE-SEED-PNG');
        },
    });
});

test('e2e: upgraded base seed pool migrates before registration and the new account gets uid 948 v2', async () => {
    await withRealServer(async (base, ctx) => {
        const { res } = await registerUser(base, 'tiandaoupgrade');
        const registerBody = await res.text();
        assert.equal(res.status, 200, `registration failed\n${registerBody}`);

        const accountWorld = path.join(ctx.dataRoot, 'tiandaoupgrade', 'worlds', WORLD_BOOK_NAME);
        assert.ok(fs.existsSync(accountWorld), 'the migrated pool world must be copied into the new account');
        const entry = worldUid948(JSON.parse(fs.readFileSync(accountWorld, 'utf8')));
        assert.equal(entry.constant, true, 'new account must receive the constant tiandao ruler');
        assert.equal(entry.ignoreBudget, true, 'new account must receive the budget-exempt tiandao ruler');
        assert.match(entry.content, /唯有触犯以下【三大绝对禁区】，方会激活【天道纠正机制】：/);
        assert.match(entry.content, /普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回，不触发天道纠正/);
        assert.match(entry.content, /唯有触犯上述三大绝对禁区，才启动天道纠正/);
        assert.match(entry.content, /触发后把后果写成世界接招的大冲突/);
        assert.doesNotMatch(entry.content, /意图不算、口嗨不算/);
        assert.doesNotMatch(entry.content, /宁可漏判，不可错罚/);
        assert.doesNotMatch(entry.content, /未真正实施的越界计划/);
        assert.match(entry.content, /【偿业：天道不收钱】/);
        assert.match(entry.content, /偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续/);
        assert.match(entry.content, /补偿受灾者、封存越界力、立契受枷/);
        assert.match(entry.content, /封存物可成为后续钥匙/);
        assert.match(entry.content, /若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子'/);
        assert.doesNotMatch(entry.content, /破财消灾：灵石可缓和，不可抹账/);
        assert.doesNotMatch(entry.content, /stat_data\.天道\.缓和/);
        assert.doesNotMatch(entry.content, /玩家仍压不住世界意志，才把 状态 改成 '天命之子'/);
        assert.match(ctx.log(), /migrated seed payload .*worlds\/我没想当掌门啊/,
            'the boot log must report the provenance-aware migration');
    }, {
        seed: (dataRoot) => {
            seedAdminSettings(dataRoot, {
                accountRegistration: { enabled: true, requireInviteCode: false },
            });
            makeBaseSeedPool(dataRoot);
        },
    });
});

test('e2e: an admin-created account gets the full starter payload and the starter card mounts', { skip: SKIP_NO_SPA }, async () => {
    // /api/users/create previously ran only checkForNewContent — the
    // scaffold PNG landed but the _seed pool (card-apps/<name>/) never did,
    // so mounting the starter card failed with card_app_assets_missing.
    // provisionNewAccount now runs both passes for every creation path; the
    // asset tree itself ships inside the card and materializes on mount.
    const adminPassword = 'admin-pass-1234';
    const adminSalt = crypto.randomBytes(16).toString('base64');
    const adminHash = crypto.scryptSync(adminPassword.normalize(), adminSalt, 64).toString('base64');

    await withRealServer(async (base, ctx) => {
        const postJson = (token, body) => ({
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-csrf-token': token },
            body: JSON.stringify(body),
        });
        const csrfToken = async (session) =>
            (await (await session.request(base, '/csrf-token')).json()).token;

        // Sign in as the seeded admin and create the account through the
        // admin endpoint — not registration, not bootstrap.
        const admin = new Session();
        const adminToken = await csrfToken(admin);
        const login = await admin.request(base, '/api/users/login',
            postJson(adminToken, { handle: 'admin', password: adminPassword }));
        assert.equal(login.status, 200, `admin login failed\n${await login.text()}`);

        const create = await admin.request(base, '/api/users/create',
            postJson(adminToken, { handle: 'newbie', name: 'Newbie', password: 'newbie-pass-1234' }));
        assert.equal(create.status, 200, `admin create failed\n${await create.text()}`);

        const accountRoot = path.join(ctx.dataRoot, 'newbie');
        assert.ok(fs.existsSync(path.join(accountRoot, 'characters', '我没想当掌门啊.png')),
            'the scaffold starter card must land in characters/');

        // The mount that used to return card_app_assets_missing now succeeds.
        const newbie = new Session();
        const newbieToken = await csrfToken(newbie);
        const newbieLogin = await newbie.request(base, '/api/users/login',
            postJson(newbieToken, { handle: 'newbie', password: 'newbie-pass-1234' }));
        assert.equal(newbieLogin.status, 200, `newbie login failed\n${await newbieLogin.text()}`);

        const mount = await newbie.request(base, '/api/card-runtime/mounts',
            postJson(newbieToken, { charId: '我没想当掌门啊' }));
        const mountBody = await mount.text();
        assert.equal(mount.status, 201, `mount must succeed — the embedded CardApp tree extracts on demand\n${mountBody}`);
        assert.ok(JSON.parse(mountBody).mountId, 'the mount bundle carries a mountId');
        assert.ok(fs.existsSync(path.join(accountRoot, 'card-apps', '我没想当掌门啊', 'index.js')),
            'first mount must extract the embedded CardApp tree');
    }, {
        seed: (dataRoot) => {
            // A store with one admin account: the bootstrap default-user is
            // not created (keys.length > 0), so this exercises only the
            // admin creation path.
            seedStoredItem(dataRoot, 'user:admin', {
                handle: 'admin', name: 'Admin', created: Date.now(),
                password: adminHash, salt: adminSalt, admin: true, enabled: true,
            });
        },
    });
});

// ---------------------------------------------------------------------------
// reconcileSeedPool — upgrade-aware pool maintenance (PR #81 review finding:
// a pool provisioned by the previous release keeps shadowing the new PNG's
// embedded CardApp tree for every NEW account).
// ---------------------------------------------------------------------------

/** sha256 inventory matching seed-content.js's hashTreeSha256 shape. */
function fileInventory(dir) {
    const inv = {};
    for (const rel of listRelativeFiles(dir)) {
        const buf = fs.readFileSync(path.join(dir, rel));
        inv[rel] = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
    }
    return inv;
}

function writeManifest(sourceDir, manifest) {
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, '.seed-manifest.json'), JSON.stringify(manifest));
}

test('reconcile: unchanged prior-release world payload migrates; existing user books stay untouched', async () => {
    const dataRoot = path.join(scratchRoot, 'reconcile-world-migrate');
    const fixture = makeBaseSeedPool(dataRoot);

    // A lived-in account already has the same old book materialized. Pool
    // maintenance must never reach into that account or rewrite its copy.
    const existingWorld = path.join(dataRoot, 'existing-user', 'worlds', WORLD_BOOK_NAME);
    fs.mkdirSync(path.dirname(existingWorld), { recursive: true });
    fs.writeFileSync(existingWorld, fixture.baseWorld);
    const existingBefore = fs.readFileSync(existingWorld);

    globalThis.DATA_ROOT = dataRoot;
    const { provisionSeedPool } = await import('../src/services/seed-content.js');
    const first = await provisionSeedPool();
    assert.equal(first.reason, 'exists');
    assert.deepEqual(first.reconcile.errors, []);
    assert.equal(first.reconcile.migrated.length, 1, 'the proven prior-release world must migrate');
    assert.equal(first.reconcile.migrated[0].entry, WORLD_BOOK_REL);

    const migrated = JSON.parse(fs.readFileSync(fixture.worldFile, 'utf8'));
    const entry = worldUid948(migrated);
    assert.equal(entry.constant, true);
    assert.equal(entry.ignoreBudget, true);
    assert.match(entry.content, /唯有触犯以下【三大绝对禁区】，方会激活【天道纠正机制】/);
    assert.match(entry.content, /本条常驻只供每轮衡量是否越界，不等于已经触发/);
    assert.match(entry.content, /普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回，不触发天道纠正/);
    assert.match(entry.content, /唯有触犯上述三大绝对禁区，才启动天道纠正/);
    assert.match(entry.content, /【偿业：天道不收钱】/);
    assert.match(entry.content, /偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续/);
    assert.match(entry.content, /补偿受灾者、封存越界力、立契受枷/);
    assert.match(entry.content, /封存物可成为后续钥匙/);
    assert.match(entry.content, /若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子'/);
    assert.doesNotMatch(entry.content, /天道不为审判或扫兴，只为世界接住极大想象力/);
    assert.doesNotMatch(entry.content, /意图不算、口嗨不算/);
    assert.doesNotMatch(entry.content, /宁可漏判，不可错罚/);
    assert.doesNotMatch(entry.content, /未真正实施的越界计划/);
    assert.doesNotMatch(entry.content, /实际能力与行动已明确越过/);
    assert.doesNotMatch(entry.content, /破财消灾：灵石可缓和，不可抹账/);
    assert.doesNotMatch(entry.content, /stat_data\.天道\.缓和/);

    const backup = path.join(fixture.seedRoot, first.reconcile.migrated[0].backedUpTo);
    assert.ok(fs.existsSync(backup), 'the old release bytes are preserved in quarantine backup');
    assert.equal(fs.readFileSync(backup).equals(fixture.baseWorld), true);
    assert.equal(fs.readFileSync(existingWorld).equals(existingBefore), true,
        'an already-materialized user world book must remain byte-identical');

    const second = await provisionSeedPool();
    assert.equal(second.reconcile.manifestMatch, true, 'migration rewrites the pool provenance manifest');
    assert.deepEqual(second.reconcile.migrated, [], 'migration is idempotent');
    assert.deepEqual(second.reconcile.stale, [], 'migrated pool is clean at the shipped manifest level');
});

test('reconcile: operator-modified prior world payload is preserved and reported, never migrated', async () => {
    const dataRoot = path.join(scratchRoot, 'reconcile-world-modified');
    const marker = Buffer.from('\n<!-- operator local edit -->\n', 'utf8');
    const fixture = makeBaseSeedPool(dataRoot, {
        mutateWorld: (buf) => Buffer.concat([buf, marker]),
    });
    const before = fs.readFileSync(fixture.worldFile);

    globalThis.DATA_ROOT = dataRoot;
    const { provisionSeedPool } = await import('../src/services/seed-content.js');
    const report = await provisionSeedPool();
    assert.equal(report.reason, 'exists');
    assert.deepEqual(report.reconcile.migrated, [], 'a hash mismatch is operator content, not release debris');
    assert.ok(report.reconcile.stale.some(s => s.entry === WORLD_BOOK_REL && /presumed operator-modified/.test(s.reason)),
        `modified world must be reported stale: ${JSON.stringify(report.reconcile.stale)}`);
    assert.equal(fs.readFileSync(fixture.worldFile).equals(before), true,
        'operator-modified pool bytes must not be overwritten');
});

test('reconcile: release-debris card-apps entry quarantined to _retired; operator-modified copy kept + reported', async () => {
    const dataRoot = path.join(scratchRoot, 'reconcile-stale');
    const debris = makeSeedEntry(dataRoot, 'card-apps', 'OldApp', {
        'index.js': 'old release code',
        'assets/x.bin': crypto.randomBytes(64),
    });
    const debrisFiles = listRelativeFiles(debris);
    makeSeedEntry(dataRoot, 'card-apps', 'Tweaked', { 'index.js': 'operator edit' });

    const fixtureSrc = path.join(scratchRoot, 'reconcile-src');
    writeManifest(fixtureSrc, {
        version: 1,
        payload: {},
        retired: { 'card-apps/OldApp': fileInventory(debris) },
    });

    globalThis.DATA_ROOT = dataRoot;
    const { reconcileSeedPool } = await import('../src/services/seed-content.js');
    const report = await reconcileSeedPool(path.join(dataRoot, '_seed'), { sourceDir: fixtureSrc });

    assert.equal(report.manifestMatch, false, 'pool carries no manifest copy');
    assert.deepEqual(report.errors, []);
    assert.equal(report.retired.length, 1, 'debris retired');
    assert.equal(report.retired[0].entry, 'card-apps/OldApp');
    assert.ok(!fs.existsSync(debris), 'stale dir moved out of card-apps/');
    const moved = path.join(dataRoot, '_seed', report.retired[0].quarantinedTo);
    assert.deepEqual(listRelativeFiles(moved), debrisFiles, 'quarantine preserves the bytes (recoverable, not deleted)');
    assert.equal(report.stale.length, 1);
    assert.equal(report.stale[0].entry, 'card-apps/Tweaked');
    assert.ok(fs.existsSync(path.join(dataRoot, '_seed', 'card-apps', 'Tweaked')),
        'a copy matching no known payload is presumed operator-modified and preserved');

    // And the account-creation pass no longer seeds the retired entry.
    const dirs = makeUserDirs(path.join(dataRoot, 'newuser'));
    const { seedUserDirectories } = await import('../src/services/seed-content.js');
    const seeded = await seedUserDirectories(dirs);
    assert.deepEqual(seeded.copied.filter(d => d.includes('OldApp')), [], 'retired entry never reaches new accounts');
    assert.ok(fs.existsSync(path.join(dirs.cardApps, 'Tweaked')), 'the kept stale entry still seeds (explicit operator call pending)');
});

test('reconcile: a pool copy identical to the shipped card\'s embedded files retires as redundant', async () => {
    const dataRoot = path.join(scratchRoot, 'reconcile-embedded');
    const seedRoot = path.join(dataRoot, '_seed');
    globalThis.DATA_ROOT = dataRoot;

    // Materialize the pool entry exactly the way a mount would extract it —
    // same decoder, so the embedded-inventory comparison is byte-honest.
    const { readCardFromPng } = await import('@utopinn/formats');
    const card = JSON.parse(readCardFromPng(fs.readFileSync(
        path.join(serverDir, 'default', 'scaffold', 'characters', '我没想当掌门啊.png'))));
    const { ensureCardAppAssets } = await import('../src/card-runtime/mounts.js');
    const dirs = { cardApps: path.join(seedRoot, 'card-apps') };
    assert.equal(await ensureCardAppAssets(card, dirs, '我没想当掌门啊'), true, 'embedded tree extracts');
    const extracted = path.join(seedRoot, 'card-apps', '我没想当掌门啊');
    assert.ok(fs.existsSync(path.join(extracted, 'index.js')));

    const { reconcileSeedPool } = await import('../src/services/seed-content.js');
    const report = await reconcileSeedPool(seedRoot);   // default sourceDir = shipped manifest
    assert.equal(report.retired.length, 1);
    assert.equal(report.retired[0].entry, 'card-apps/我没想当掌门啊');
    assert.ok(!fs.existsSync(extracted), 'redundant pool copy quarantined');
    assert.ok(report.stale.some(s => s.entry === 'worlds/我没想当掌门啊｜世界书 v1.8.json' || s.entry === 'README.md'),
        'missing declared payload still reported');
});

test('provision: fresh pool carries .seed-manifest.json; next boot reconciles clean at this manifest level', async () => {
    const dataRoot = path.join(scratchRoot, 'provision-marked');
    globalThis.DATA_ROOT = dataRoot;
    const { provisionSeedPool } = await import('../src/services/seed-content.js');
    const first = await provisionSeedPool();
    assert.equal(first.reason, 'provisioned');
    assert.ok(fs.existsSync(path.join(dataRoot, '_seed', '.seed-manifest.json')), 'manifest shipped inside the pool');

    const second = await provisionSeedPool();
    assert.equal(second.reason, 'exists');
    assert.equal(second.reconcile.manifestMatch, true, 'pool provably provisioned at this manifest level');
    assert.deepEqual(second.reconcile.retired, []);
    assert.deepEqual(second.reconcile.stale, [], 'a fresh pool has no drift');
});
