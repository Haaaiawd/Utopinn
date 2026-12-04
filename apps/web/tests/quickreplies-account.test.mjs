/**
 * quickreplies named-doc account query regression test.
 * The read gate requires ?account=<authenticated handle>; these tests pin
 * that the handle comes from /api/users/me on every read (haa/default-user)
 * and that a failed me lookup cannot fall back to a stale/default account.
 *
 * Run: node --test apps/web/tests/quickreplies-account.test.mjs
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { listNamedDocs, getNamedDoc } from '../src/api/namedDocs.ts';

const realFetch = globalThis.fetch;
let handle = 'haa';
let meStatus = 200;
let meCalls = 0;
let namedDocUrls = [];

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

beforeEach(() => {
    handle = 'haa';
    meStatus = 200;
    meCalls = 0;
    namedDocUrls = [];
    globalThis.fetch = async (input) => {
        const url = String(input);
        if (url === '/csrf-token') return json({ token: 'test-csrf' });
        if (url === '/api/users/me') {
            meCalls += 1;
            if (meStatus !== 200) return json({ error: 'unauthorized' }, meStatus);
            return json({ handle, name: handle, avatar: '', admin: false, password: true });
        }
        if (url.startsWith('/api/utopinn/named-docs/quick-replies')) {
            namedDocUrls.push(url);
            if (url.includes('/quick-replies/')) return json({ version: 2, name: 'Main', qrList: [], idIndex: 0 });
            return json({ names: ['Main'] });
        }
        throw new Error(`unexpected fetch: ${url}`);
    };
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

test('list uses the authenticated haa handle, not a hardcoded default-user', async () => {
    assert.deepEqual(await listNamedDocs('quick-replies'), ['Main']);
    assert.equal(namedDocUrls[0], '/api/utopinn/named-docs/quick-replies?account=haa');
});

test('accounts-off/default-user is natural when me says default-user', async () => {
    handle = 'default-user';
    assert.deepEqual(await listNamedDocs('quick-replies'), ['Main']);
    assert.equal(namedDocUrls[0], '/api/utopinn/named-docs/quick-replies?account=default-user');
});

test('switching users re-reads me instead of reusing a stale handle', async () => {
    await listNamedDocs('quick-replies');
    handle = 'other-user';
    await listNamedDocs('quick-replies');
    assert.equal(meCalls, 2, 'no cached account across reads');
    assert.deepEqual(namedDocUrls, [
        '/api/utopinn/named-docs/quick-replies?account=haa',
        '/api/utopinn/named-docs/quick-replies?account=other-user',
    ]);
});

test('get encodes both resource name and current account handle', async () => {
    handle = 'haa+test';
    const doc = await getNamedDoc('quick-replies', '晨间 例程');
    assert.equal(doc.name, 'Main');
    assert.equal(namedDocUrls[0], '/api/utopinn/named-docs/quick-replies/%E6%99%A8%E9%97%B4%20%E4%BE%8B%E7%A8%8B?account=haa%2Btest');
});

test('me failure blocks the named-doc read; no default-user fallback or cross-account probe', async () => {
    meStatus = 401;
    await assert.rejects(() => listNamedDocs('quick-replies'));
    assert.deepEqual(namedDocUrls, [], 'resource must not be requested with a guessed account');
});
