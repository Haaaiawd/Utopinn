import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url).pathname;
const helperPath = join(SRC, 'lib/connectionReadiness.ts');
const app = readFileSync(join(SRC, 'App.tsx'), 'utf8');
const stage = readFileSync(join(SRC, 'components/stage/StageFrame.tsx'), 'utf8');
const overlays = readFileSync(join(SRC, 'components/shell/Overlays.tsx'), 'utf8');
const shellI18n = readFileSync(join(SRC, 'features/shell.ts'), 'utf8');

const profile = (overrides = {}) => ({
    id: 'default',
    name: 'OpenAI',
    format: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    secretId: null,
    models: { checked: ['gpt-4-turbo'], manual: [] },
    ...overrides,
});

const secretsWith = (entries, shared = null) => ({
    secrets: { api_key_custom: entries },
    shared: { api_key_custom: shared },
});

async function loadHelper() {
    assert.ok(existsSync(helperPath), 'src/lib/connectionReadiness.ts must exist');
    return import('../src/lib/connectionReadiness.ts');
}


test('legacy single-slot connection without a profile is non-blocking and not ready', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: null,
        secrets: secretsWith([]),
        legacySource: 'openai',
    });
    assert.equal(r.status, 'legacy');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, false);
});

test('no profile and no legacy source is a soft no-profile state', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: null,
        secrets: secretsWith([]),
        legacySource: '',
    });
    assert.equal(r.status, 'no-profile');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, false);
});

test('profile without a usable credential is the only credential hard block', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile(),
        secrets: secretsWith([]),
    });
    assert.equal(r.status, 'missing-credential');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, true);
});

test('credential-bearing untested profile warns but does not block generation', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({ secretId: 'sec-1' }),
        secrets: secretsWith([{ id: 'sec-1', value: '********123', label: 'mine', active: false }]),
    });
    assert.equal(r.status, 'untested');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, false);
});

test('failed probe warns but does not replace generation availability', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({
            secretId: 'sec-1',
            models: {
                checked: ['gpt-4-turbo'],
                manual: [],
                lastProbe: { at: 2, ok: false, items: [] },
            },
        }),
        secrets: secretsWith([{ id: 'sec-1', value: '********123', label: 'mine', active: false }]),
    });
    assert.equal(r.status, 'failed');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, false);
});

test('profile with credentials but no model is a hard block', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({ secretId: 'sec-1', models: { checked: [], manual: [] } }),
        secrets: secretsWith([{ id: 'sec-1', value: '********123', label: 'mine', active: false }]),
    });
    assert.equal(r.status, 'no-model');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, true);
});

test('a selected model plus a stale successful probe is not ready without a credential', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({
            models: {
                checked: ['gpt-4-turbo'],
                manual: [],
                lastProbe: { at: 1, ok: true, items: [{ id: 'gpt-4-turbo' }] },
            },
        }),
        secrets: secretsWith([]),
    });
    assert.equal(r.status, 'missing-credential');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, true);
});

test('a credential without a successful probe is untested, not connected', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({ secretId: 'sec-1' }),
        secrets: secretsWith([{ id: 'sec-1', value: '********123', label: 'mine', active: false }]),
    });
    assert.equal(r.status, 'untested');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, false);
});

test('explicit secret id hit plus successful probe is ready', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({
            secretId: 'sec-1',
            models: {
                checked: ['gpt-4-turbo'],
                manual: [],
                lastProbe: { at: 1, ok: true, items: [{ id: 'gpt-4-turbo' }] },
            },
        }),
        secrets: secretsWith([{ id: 'sec-1', value: '********123', label: 'mine', active: false }]),
    });
    assert.equal(r.status, 'ready');
    assert.equal(r.ready, true);
    assert.equal(r.blocking, false);
});

test('resolver fallback semantics count active user and shared secrets as credentials', async () => {
    const { resolveProfileCredential } = await loadHelper();
    assert.equal(resolveProfileCredential(profile(), secretsWith([
        { id: 'active-1', value: '********123', label: 'active', active: true },
    ])), 'user');
    assert.equal(resolveProfileCredential(profile(), secretsWith([], { label: 'instance', active: true })), 'shared');
});

test('a failed probe remains a failure even though a model id is selected', async () => {
    const { resolveConnectionReadiness } = await loadHelper();
    const r = resolveConnectionReadiness({
        profile: profile({
            secretId: 'sec-1',
            models: {
                checked: ['gpt-4-turbo'],
                manual: [],
                lastProbe: { at: 2, ok: false, items: [] },
            },
        }),
        secrets: secretsWith([{ id: 'sec-1', value: '********123', label: 'mine', active: false }]),
    });
    assert.equal(r.status, 'failed');
    assert.equal(r.ready, false);
    assert.equal(r.blocking, false);
});

test('shell hydrates secrets and exposes one readiness projection', () => {
    assert.match(app, /listSecrets/, 'App must fetch the masked secrets projection with connection state');
    assert.match(app, /resolveConnectionReadiness/, 'App must derive readiness instead of inferring it from a model name');
    assert.match(app, /connectionReadiness/, 'Shell context must expose the readiness projection');
    assert.match(app, /legacySource: connSource/, 'App must pass the legacy single-slot source into readiness');
});

test('settings profile rows replace success-only active copy with readiness state', () => {
    assert.match(overlays, /resolveConnectionReadiness/, 'settings rows must use the shared readiness projection');
    assert.match(overlays, /data-profile-readiness/, 'settings row state must be addressable');
    assert.doesNotMatch(shellI18n, /'st\.conn\.activeBadge': '生效中'/, 'active selection copy must not claim a working connection');
});

test('composer exposes readiness and gates generation before clearing the draft', () => {
    assert.match(stage, /data-connection-readiness/, 'composer readiness notice must be addressable');
    assert.match(stage, /connectionGate/, 'composer must have an explicit generation gate');
    const sendStart = stage.indexOf('const send = useCallback');
    const sendBody = stage.slice(sendStart);
    const gateAt = sendBody.indexOf('if (!connectionGate()) return;');
    const dispatchAfterGate = sendBody.indexOf('await dispatchComposerSend(decision, composerHandlers);', gateAt);
    assert.ok(
        sendStart > -1 && gateAt > -1 && dispatchAfterGate > gateAt,
        'the normal send path must evaluate the gate before dispatching a draft-clearing send',
    );
    assert.match(stage, /openSettings\('api'\)/, 'blocked sending must guide to the API settings');
    assert.match(stage, /connectionReadiness\.blocking/, 'generation gate must use the explicit blocking bit');
    assert.match(stage, /status !== 'legacy'/, 'legacy single-slot connections must not render the hard warning');
});

test('readiness copy exists in both shipped locales', () => {
    for (const key of ['legacy', 'missingCredential', 'untested', 'ready', 'failed']) {
        assert.match(shellI18n, new RegExp(`'conn\\.state\\.${key}': '[^']+'`), `missing zh copy for ${key}`);
    }
    assert.match(shellI18n, /'conn\.state\.legacy': 'Legacy connection'/);
    assert.match(shellI18n, /'conn\.state\.missingCredential': 'Connection not configured'/);
    assert.match(shellI18n, /'conn\.state\.untested': 'Not tested'/);
    assert.match(shellI18n, /'conn\.state\.ready': 'Connected'/);
    assert.match(shellI18n, /'conn\.state\.failed': 'Connection failed'/);
    assert.match(shellI18n, /'conn\.configure': '配置连接'/);
    assert.match(shellI18n, /'conn\.configure': 'Configure connection'/);
});
