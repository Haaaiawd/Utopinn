// Admin overview effective data root — real isolated server process.
//
// Contract under test:
//   · server booted with --dataRoot <override> reports the normalized runtime
//     root on POST /api/users/overview (admin-only);
//   · POST /api/users/config/get still returns the config file's original
//     scalar (`dataRoot: ./data`), because config is the configured value,
//     not proof of where this process reads/writes;
//   · guests and non-admin handles still receive 403 and never receive the
//     absolute root in the response body.
//
// Run: node --test apps/server/tests/admin-overview-data-root.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const serverDir = path.resolve(import.meta.dirname, '..');

function seedUser(dataRoot, user) {
    const key = `user:${user.handle}`;
    const file = crypto.createHash('sha256').update(key).digest('hex');
    fs.mkdirSync(path.join(dataRoot, '_storage'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, '_storage', file), JSON.stringify({ key, value: user }));
}

function userRecord({ handle, password, admin }) {
    const salt = crypto.randomBytes(16).toString('base64');
    return {
        handle,
        name: handle,
        created: 1765000000000,
        password: crypto.scryptSync(password.normalize(), salt, 64).toString('base64'),
        salt,
        admin,
        enabled: true,
    };
}

async function reservePort() {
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
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error('server did not become ready');
}

class Session {
    constructor(base) {
        this.base = base;
        this.cookies = new Map();
        this.csrf = '';
    }
    async init() {
        const res = await this.request('GET', '/csrf-token');
        assert.equal(res.status, 200, 'csrf-token should be publicly reachable');
        this.csrf = (await res.json()).token;
        assert.ok(this.csrf, 'csrf token expected');
        return this;
    }
    absorbCookies(res) {
        const list = typeof res.headers.getSetCookie === 'function'
            ? res.headers.getSetCookie()
            : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
        for (const item of list) {
            const pair = String(item).split(';')[0];
            const eq = pair.indexOf('=');
            if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
    }
    async request(method, pathname, body) {
        const headers = {};
        if (this.cookies.size) {
            headers.cookie = [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
        }
        if (this.csrf) headers['x-csrf-token'] = this.csrf;
        if (body !== undefined) headers['content-type'] = 'application/json';
        const res = await fetch(this.base + pathname, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            redirect: 'manual',
        });
        this.absorbCookies(res);
        return res;
    }
    post(pathname, body = {}) {
        return this.request('POST', pathname, body);
    }
    async login(handle, password) {
        const res = await this.post('/api/users/login', { handle, password });
        assert.equal(res.status, 200, `${handle} login should succeed`);
    }
}

async function readForbiddenWithoutPath(res, forbiddenPath, label) {
    assert.equal(res.status, 403, `${label} must stay forbidden`);
    const body = await res.text();
    assert.ok(!body.includes(forbiddenPath), `${label} response must not contain the effective data root`);
}

function createIsolatedServerCheckout(root) {
    fs.mkdirSync(root, { recursive: true });
    fs.copyFileSync(path.join(serverDir, 'server.js'), path.join(root, 'server.js'));
    for (const entry of ['default', 'node_modules', 'plugins', 'plugins.js', 'public', 'package.json', 'webpack.config.js']) {
        const source = path.join(serverDir, entry);
        if (fs.existsSync(source)) fs.symlinkSync(source, path.join(root, entry));
    }
    fs.mkdirSync(path.join(root, 'backups'), { recursive: true });
    fs.mkdirSync(path.join(root, 'src'));
    for (const entry of fs.readdirSync(path.join(serverDir, 'src'))) {
        const source = path.join(serverDir, 'src', entry);
        const target = path.join(root, 'src', entry);
        if (entry === 'server-directory.js') {
            // The bootstrap copy must be physical: serverDirectory is derived
            // from this module's location, while every other import may resolve
            // back to the real source tree through symlinks.
            fs.copyFileSync(source, target);
        } else {
            fs.symlinkSync(source, target);
        }
    }
}

test('admin overview reports the effective --dataRoot while config stays configured and non-admins get no path', async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'uto-b13-overview-'));
    const configPath = path.join(scratch, 'config.yaml');
    // Deliberately keep dot segments in the CLI argument. The API must expose
    // the normalized effective root, not this spelling and not config's ./data.
    const dataRootArg = `${scratch}/nested/../effective-root`;
    const effectiveDataRoot = path.resolve(dataRootArg);
    fs.writeFileSync(configPath, 'dataRoot: ./data\nenableUserAccounts: true\nlisten: false\nbrowserLaunch:\n  enabled: false\n', 'utf8');
    fs.mkdirSync(path.dirname(effectiveDataRoot), { recursive: true });

    seedUser(effectiveDataRoot, userRecord({ handle: 'root-admin', password: 'admin-pass-b13', admin: true }));
    seedUser(effectiveDataRoot, userRecord({ handle: 'plain-user', password: 'user-pass-b13', admin: false }));

    const port = await reservePort();
    const env = { ...process.env, LUKER_SKIP_WEBPACK: '1' };
    for (const key of Object.keys(env)) {
        if (/^(SILLYTAVERN_|LUKER_)/.test(key) && key !== 'LUKER_SKIP_WEBPACK') delete env[key];
    }
    const child = spawn(process.execPath, [
        'server.js',
        '--dataRoot', dataRootArg,
        '--port', String(port),
        '--configPath', configPath,
        '--listen=false',
        '--whitelist=127.0.0.1',
    ], {
        cwd: serverDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let serverLog = '';
    child.stdout.on('data', chunk => { serverLog += String(chunk); });
    child.stderr.on('data', chunk => { serverLog += String(chunk); });

    const base = `http://127.0.0.1:${port}`;
    try {
        await waitReady(base, child);
        assert.match(serverLog, /Using data root:/, 'server must report the data root it opened');

        const admin = await new Session(base).init();
        await admin.login('root-admin', 'admin-pass-b13');
        const overviewRes = await admin.post('/api/users/overview');
        const overviewText = await overviewRes.text();
        assert.equal(overviewRes.status, 200, `admin overview failed: ${overviewText}`);
        const overview = JSON.parse(overviewText);
        assert.equal(overview.server?.effectiveDataRoot, effectiveDataRoot);
        assert.notEqual(overview.server?.effectiveDataRoot, './data');

        const configRes = await admin.post('/api/users/config/get');
        const configText = await configRes.text();
        assert.equal(configRes.status, 200, `admin config/get failed: ${configText}`);
        const config = JSON.parse(configText);
        const configuredDataRoot = /^dataRoot:\s*(.+)$/m.exec(config.content)?.[1]?.trim();
        assert.equal(configuredDataRoot, './data', 'config.yaml must continue to expose the configured scalar');

        const member = await new Session(base).init();
        await member.login('plain-user', 'user-pass-b13');
        await readForbiddenWithoutPath(await member.post('/api/users/overview'), effectiveDataRoot, 'non-admin overview');
        await readForbiddenWithoutPath(await member.post('/api/users/config/get'), effectiveDataRoot, 'non-admin config/get');

        const guest = await new Session(base).init();
        await readForbiddenWithoutPath(await guest.post('/api/users/overview'), effectiveDataRoot, 'guest overview');
        await readForbiddenWithoutPath(await guest.post('/api/users/config/get'), effectiveDataRoot, 'guest config/get');
    } catch (error) {
        error.message += `\n--- server log ---\n${serverLog.slice(-3000)}`;
        throw error;
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => setTimeout(resolve, 500));
        if (child.exitCode === null) child.kill('SIGKILL');
        fs.rmSync(scratch, { recursive: true, force: true });
    }
});

test('empty LUKER_DATA_ROOT overview matches the account storage root at the server cwd', async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'uto-b13-empty-root-'));
    const isolatedServerDir = path.join(scratch, 'server-checkout');
    createIsolatedServerCheckout(isolatedServerDir);
    const expectedEffectiveRoot = fs.realpathSync(isolatedServerDir);
    const accountStorageDir = path.join(expectedEffectiveRoot, '_storage');
    const configPath = path.join(scratch, 'config.yaml');
    fs.writeFileSync(configPath, 'dataRoot: ./configured-but-unused\nenableUserAccounts: true\nlisten: false\nbrowserLaunch:\n  enabled: false\n', 'utf8');

    seedUser(expectedEffectiveRoot, userRecord({ handle: 'empty-root-admin', password: 'admin-pass-empty-b13', admin: true }));
    assert.ok(fs.existsSync(accountStorageDir), 'seeded account storage must exist only at the isolated server cwd');

    const port = await reservePort();
    const env = { ...process.env, LUKER_SKIP_WEBPACK: '1' };
    for (const key of Object.keys(env)) {
        if (/^(SILLYTAVERN_|LUKER_)/.test(key) && key !== 'LUKER_SKIP_WEBPACK') delete env[key];
    }
    env.LUKER_DATA_ROOT = '';
    const child = spawn(process.execPath, [
        'server.js',
        '--port', String(port),
        '--configPath', configPath,
        '--listen=false',
        '--whitelist=127.0.0.1',
    ], {
        cwd: isolatedServerDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let serverLog = '';
    child.stdout.on('data', chunk => { serverLog += String(chunk); });
    child.stderr.on('data', chunk => { serverLog += String(chunk); });

    const base = `http://127.0.0.1:${port}`;
    try {
        await waitReady(base, child);

        const admin = await new Session(base).init();
        // Login can only succeed if the storage engine read the account file
        // seeded in <isolated server cwd>/_storage; neither config's dataRoot
        // nor the fallback ./data contains this user.
        await admin.login('empty-root-admin', 'admin-pass-empty-b13');
        const overviewRes = await admin.post('/api/users/overview');
        const overviewText = await overviewRes.text();
        assert.equal(overviewRes.status, 200, `admin overview failed: ${overviewText}`);
        const overview = JSON.parse(overviewText);
        assert.equal(overview.server?.effectiveDataRoot, path.dirname(accountStorageDir));
        assert.equal(overview.server?.effectiveDataRoot, expectedEffectiveRoot);
        assert.notEqual(overview.server?.effectiveDataRoot, path.join(expectedEffectiveRoot, 'data'));
    } catch (error) {
        error.message += `\n--- server log ---\n${serverLog.slice(-3000)}`;
        throw error;
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => setTimeout(resolve, 500));
        if (child.exitCode === null) child.kill('SIGKILL');
        fs.rmSync(scratch, { recursive: true, force: true });
    }
});
