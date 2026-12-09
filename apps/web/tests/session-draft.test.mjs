/**
 * B08 composer draft rescue — pure storage-contract tests.
 * The helpers live in LoginLanding.tsx to stay inside the slice's three-file
 * product budget; because that module contains JSX, this test bundles the real
 * product module with the repo's existing esbuild dependency and executes the
 * bundle (the same pattern as worldbook-filter.test.mjs). Zero network/DOM.
 *
 * Run: node --test apps/web/tests/session-draft.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const WEB_ROOT = new URL('../', import.meta.url).pathname;
const SRC = join(WEB_ROOT, 'src');

async function loadLoginLandingModule() {
    const require = createRequire(import.meta.url);
    const vitePkg = dirname(require.resolve('vite/package.json', { paths: [WEB_ROOT] }));
    const esbuildPath = require.resolve('esbuild', { paths: [vitePkg] });
    const esbuild = await import(pathToFileURL(esbuildPath).href);
    const built = await esbuild.build({
        absWorkingDir: WEB_ROOT,
        entryPoints: ['src/components/shell/LoginLanding.tsx'],
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        write: false,
        jsx: 'automatic',
        logLevel: 'silent',
    });
    const dir = mkdtempSync(join(tmpdir(), 'utopinn-b08-draft-'));
    const file = join(dir, 'LoginLanding.mjs');
    writeFileSync(file, built.outputFiles[0].text);
    try {
        return await import(pathToFileURL(file).href);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const mod = await loadLoginLandingModule();
const {
    COMPOSER_DRAFT_MAX_CHARS,
    composerDraftKey,
    saveComposerDraft,
    consumeComposerDraft,
    markComposerDraftRescue,
    consumeComposerDraftRescue,
} = mod;

const memStore = () => {
    const m = new Map();
    return {
        _map: m,
        setItem: (k, v) => m.set(k, String(v)),
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        removeItem: (k) => m.delete(k),
    };
};

test('helpers are exported from the real product module', () => {
    for (const fn of [composerDraftKey, saveComposerDraft, consumeComposerDraft, markComposerDraftRescue, consumeComposerDraftRescue]) {
        assert.equal(typeof fn, 'function');
    }
    assert.ok(COMPOSER_DRAFT_MAX_CHARS > 1000);
});

test('draft key contains the encoded account identity and chat id', () => {
    const key = composerDraftKey('acct-a', 'card/room one');
    assert.ok(key.includes(encodeURIComponent('acct-a')));
    assert.ok(key.includes(encodeURIComponent('card/room one')));
    assert.ok(!key.endsWith('card/room one'), 'chat slashes must be encoded inside the key');
    assert.equal(composerDraftKey('', 'chat'), null);
    assert.equal(composerDraftKey('acct-a', ''), null);
});

test('dot-bearing account/chat scopes cannot collide across the key delimiter', () => {
    assert.notEqual(composerDraftKey('a', 'b.c'), composerDraftKey('a.b', 'c'));
    const store = memStore();
    saveComposerDraft('a', 'b.c', 'first scope', store);
    saveComposerDraft('a.b', 'c', 'second scope', store);
    assert.equal(consumeComposerDraft('a', 'b.c', store), 'first scope');
    assert.equal(consumeComposerDraft('a.b', 'c', store), 'second scope');
});

test('same account + same chat round-trips unsent text and consumes once', () => {
    const store = memStore();
    assert.equal(saveComposerDraft('acct-a', 'card/chat-1', 'hello 草稿', store), true);
    const key = composerDraftKey('acct-a', 'card/chat-1');
    assert.deepEqual(Object.keys(JSON.parse(store.getItem(key))).sort(), ['createdAt', 'text']);
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', store), 'hello 草稿');
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', store), null);
    assert.equal(store.getItem(key), null);
});

test('cross-account and cross-chat reads are refused without consuming the original', () => {
    const store = memStore();
    saveComposerDraft('acct-a', 'card/chat-1', 'private draft', store);
    assert.equal(consumeComposerDraft('acct-b', 'card/chat-1', store), null);
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-2', store), null);
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', store), 'private draft');
});

test('empty text clears the slot instead of leaving a restorable empty draft', () => {
    const store = memStore();
    const key = composerDraftKey('acct-a', 'card/chat-1');
    saveComposerDraft('acct-a', 'card/chat-1', 'x', store);
    assert.ok(store.getItem(key));
    assert.equal(saveComposerDraft('acct-a', 'card/chat-1', '', store), true);
    assert.equal(store.getItem(key), null);
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', store), null);
});

test('overlong input is truncated at the bounded length on write', () => {
    const store = memStore();
    const long = `>${'x'.repeat(COMPOSER_DRAFT_MAX_CHARS + 20)}TAIL`;
    assert.equal(saveComposerDraft('acct-a', 'card/chat-1', long, store), true);
    const restored = consumeComposerDraft('acct-a', 'card/chat-1', store);
    assert.equal(restored.length, COMPOSER_DRAFT_MAX_CHARS);
    assert.ok(!restored.endsWith('TAIL'));
});

test('corrupt JSON and wrong shapes are consumed, rejected, and never thrown through', () => {
    const store = memStore();
    const key = composerDraftKey('acct-a', 'card/chat-1');
    store.setItem(key, '{not-json');
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', store), null);
    assert.equal(store.getItem(key), null);

    for (const bad of [
        JSON.stringify({ text: 'x', account: 'acct-a' }),
        JSON.stringify({ text: '' }),
        JSON.stringify({ text: 'x', createdAt: 'tomorrow' }),
        JSON.stringify(['x']),
    ]) {
        store.setItem(key, bad);
        assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', store), null);
        assert.equal(store.getItem(key), null);
    }
});

test('storage exceptions degrade quietly: no crash, no fake restore, no login blocker', () => {
    const boom = {
        getItem() { throw new Error('denied'); },
        setItem() { throw new Error('denied'); },
        removeItem() { throw new Error('denied'); },
    };
    assert.equal(saveComposerDraft('acct-a', 'card/chat-1', 'x', boom), false);
    assert.equal(consumeComposerDraft('acct-a', 'card/chat-1', boom), null);
    assert.equal(markComposerDraftRescue('acct-a', 'card/chat-1', boom), false);
    assert.equal(consumeComposerDraftRescue('acct-a', boom), null);
});

test('rescue pointer round-trips the original chat once and is account-scoped', () => {
    const store = memStore();
    assert.equal(markComposerDraftRescue('acct-a', 'card/chat-1', store), true);
    assert.equal(consumeComposerDraftRescue('acct-b', store), null, 'other account must not consume or see it');
    assert.equal(consumeComposerDraftRescue('acct-a', store), 'card/chat-1');
    assert.equal(consumeComposerDraftRescue('acct-a', store), null);
});

test('corrupt rescue pointers are rejected and consumed', () => {
    const store = memStore();
    markComposerDraftRescue('acct-a', 'card/chat-1', store);
    const rescueKey = [...store._map.keys()].find((k) => k.includes('rescue'));
    store.setItem(rescueKey, JSON.stringify({ chatId: 'card/chat-1', text: 'must not carry draft text' }));
    assert.equal(consumeComposerDraftRescue('acct-a', store), null);
    assert.equal(store.getItem(rescueKey), null);
});

test('product wiring keeps expiry distinct from guest/unreachable and never mounts shell for it', () => {
    const app = readFileSync(join(SRC, 'App.tsx'), 'utf8');
    const stage = readFileSync(join(SRC, 'components/stage/StageFrame.tsx'), 'utf8');
    assert.match(app, /setPhase\('expired'\)/);
    assert.match(app, /if \(phase === 'expired'\)[\s\S]*?<LoginLanding expired=/);
    assert.match(app, /if \(phase === 'authed'\) return <Shell \/>/);
    assert.match(stage, /addEventListener\('utopinn:auth-expired', captureExpired\)/);
    assert.match(stage, /consumeComposerDraft\(nextScope\.account, nextScope\.chatId\)/);
    assert.match(app, /consumeComposerDraftRescue\(account\)/);
});
