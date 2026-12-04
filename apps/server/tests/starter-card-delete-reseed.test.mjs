/**
 * Starter-card deletion persistence (node:test).
 *
 * 账户在 starter 供给机制落地前已经存在(或 content.log 丢失)时,卡文件可能
 * 在场但 content.log 没有交付记录。此时删除 starter 后,下一次全量
 * checkForNewContent 不得把它当「未交付内容」重新拷回。删除路径必须显式
 * 把匹配的内容包角色条目标记为已交付/已拒绝。
 *
 * Run: node --test apps/server/tests/starter-card-delete-reseed.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const serverDir = path.resolve(import.meta.dirname, '..');
const WEB_INDEX = path.join(serverDir, '..', 'web', 'dist', 'index.html');
const SKIP_NO_SPA = fs.existsSync(WEB_INDEX) ? false : 'apps/web/dist not built — run the web build first';
const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'utopinn-starter-delete-'));
const dataRoot = path.join(scratchRoot, 'data');
fs.mkdirSync(dataRoot, { recursive: true });
const configPath = path.join(scratchRoot, 'config.yaml');
fs.writeFileSync(configPath, 'enableUserAccounts: true\n');

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(configPath);
globalThis.DATA_ROOT = dataRoot;
const { getUserDirectories } = await import('../src/users.js');
const { initStorage } = await import('../src/storage/index.js');
await initStorage({ mode: 'fs', directoriesByHandle: getUserDirectories });
const contentManager = await import('../src/endpoints/content-manager.js');

const STARTER_FILE = '我没想当掌门啊.png';
const STARTER_INDEX_NAME = `characters/${STARTER_FILE}`;

test('a deleted starter card is recorded and is not reseeded even when content.log was missing the delivery', async () => {
    const dirs = getUserDirectories('tester');
    await contentManager.checkForNewContent([dirs]);
    const cardPath = path.join(dirs.characters, STARTER_FILE);
    assert.ok(fs.existsSync(cardPath), 'fixture: starter card must first be provisioned');

    // Legacy-account shape: the card exists without a matching delivery line.
    fs.writeFileSync(path.join(dirs.root, 'content.log'), '');
    fs.unlinkSync(cardPath);

    assert.equal(typeof contentManager.recordCharacterContentDeletion, 'function',
        'content-manager must export the deletion-recording seam');
    await contentManager.recordCharacterContentDeletion(dirs, STARTER_FILE);
    await contentManager.checkForNewContent([dirs]);

    assert.ok(!fs.existsSync(cardPath), 'deleted starter card must stay deleted across the boot-time content pass');
    const log = fs.readFileSync(path.join(dirs.root, 'content.log'), 'utf8');
    assert.ok(log.split('\n').includes(STARTER_INDEX_NAME), 'deletion must suppress future delivery in content.log');
});

test('both character-delete surfaces wire the suppression seam', () => {
    const utopinn = readFileSync(path.join(serverDir, 'src/plugins/utopinn-library.js'), 'utf8');
    const legacy = readFileSync(path.join(serverDir, 'src/endpoints/characters.js'), 'utf8');
    assert.match(utopinn, /recordCharacterContentDeletion/);
    assert.match(legacy, /recordCharacterContentDeletion/);
});

// ---------------------------------------------------------------------------
// Endpoint-level regression: real server, real DELETE, real restart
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
        if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
        try {
            const res = await fetch(`${base}/csrf-token`);
            if (res.ok) return;
        } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('server did not become ready');
}

function seedStoredItem(dataRoot, key, value) {
    const storageDir = path.join(dataRoot, '_storage');
    fs.mkdirSync(storageDir, { recursive: true });
    const file = crypto.createHash('sha256').update(key).digest('hex');
    fs.writeFileSync(path.join(storageDir, file), JSON.stringify({ key, value }));
}

async function startServer(dataRoot, configPath, port) {
    const env = { ...process.env, LUKER_SKIP_WEBPACK: '1' };
    for (const key of Object.keys(env)) {
        if (/^(SILLYTAVERN_|LUKER_)/.test(key) && key !== 'LUKER_SKIP_WEBPACK') delete env[key];
    }
    const child = spawn(process.execPath, [
        'server.js', '--dataRoot', dataRoot, '--port', String(port), '--configPath', configPath,
    ], { cwd: serverDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => { log += d.toString(); });
    child.stderr.on('data', (d) => { log += d.toString(); });
    const base = `http://127.0.0.1:${port}`;
    await waitReady(base, child);
    return {
        base,
        log: () => log,
        async stop() {
            child.kill('SIGTERM');
            await new Promise((r) => setTimeout(r, 500));
            if (child.exitCode === null) child.kill('SIGKILL');
        },
    };
}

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
    async csrf(base) {
        const res = await this.request(base, '/csrf-token');
        return (await res.json()).token;
    }
}

async function listCharacterDirs(session, base) {
    const res = await session.request(base, '/api/utopinn/characters');
    const body = await res.text();
    assert.equal(res.status, 200, `character list failed\n${body}`);
    const json = JSON.parse(body);
    return { total: json.total, dirs: json.items.map((x) => x.charDir) };
}

test('e2e: utopinn DELETE removes the starter card and a same-data-root server restart does not reseed it', { skip: SKIP_NO_SPA, timeout: 120_000 }, async () => {
    const port = await reservePort();
    const dir = path.join(scratchRoot, `delete-restart-${port}`);
    const dataRoot = path.join(dir, 'data');
    const configPath = path.join(dir, 'config.yaml');
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(configPath, 'enableUserAccounts: true\n');
    seedStoredItem(dataRoot, 'luker:admin-settings:v1', {
        accountRegistration: { enabled: true, requireInviteCode: false },
    });

    let server = await startServer(dataRoot, configPath, port);
    const session = new Session();
    try {
        let token = await session.csrf(server.base);
        const register = await session.request(server.base, '/api/users/register', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-csrf-token': token },
            body: JSON.stringify({ handle: 'restartacc', name: 'restartacc', password: 'test-pass-1234' }),
        });
        assert.equal(register.status, 200, `registration failed\n${await register.text()}`);

        const before = await listCharacterDirs(session, server.base);
        assert.deepEqual(before.dirs, ['我没想当掌门啊']);

        token = await session.csrf(server.base);
        const del = await session.request(server.base, `/api/utopinn/characters/${encodeURIComponent('我没想当掌门啊')}`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json', 'x-csrf-token': token },
            body: JSON.stringify({ delete_chats: true }),
        });
        assert.equal(del.status, 204, `delete failed\n${await del.text()}`);
        assert.deepEqual(await listCharacterDirs(session, server.base), { total: 0, dirs: [] });
    } finally {
        await server.stop();
    }

    server = await startServer(dataRoot, configPath, port);
    try {
        assert.deepEqual(await listCharacterDirs(session, server.base), { total: 0, dirs: [] });
        assert.ok(!fs.existsSync(path.join(dataRoot, 'restartacc', 'characters', STARTER_FILE)),
            'starter PNG must not reappear on disk after restart');
    } catch (error) {
        error.message += `\n--- restarted server log ---\n${server.log().slice(-2000)}`;
        throw error;
    } finally {
        await server.stop();
    }
});
