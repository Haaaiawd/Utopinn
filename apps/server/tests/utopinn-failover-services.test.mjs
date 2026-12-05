// PR-4 service-level atomicity proof for quiet/trigger non-stream generation.
// Run: node --test tests/utopinn-failover-services.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getConfigFilePath, reloadConfigCache, setConfigFilePath } from '../src/util.js';
import { initStorage, getChatRepo, getSettingsRepo, getPresetRepo } from '../src/storage/index.js';
import { makeTempFsEngine } from './storage/harness/fs-harness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
if (!getConfigFilePath()) setConfigFilePath(path.resolve(__dirname, '../default/config.yaml'));
reloadConfigCache();
process.env.LUKER_PERFORMANCE_USEDISKCACHE = 'false';
process.env.LUKER_PERFORMANCE_USE_DISK_CACHE = 'false';

const { runQuietGeneration } = await import('../src/services/quiet-generation.js');
const { runTriggerGeneration } = await import('../src/services/trigger-generation.js');
const { getTaskByRequestId } = await import('../src/endpoints/backends/luker-generation.js');

const CARD = {
    name: 'Alice',
    description: 'A failover-test character.',
    data: {
        name: 'Alice', description: 'A failover-test character.', personality: 'calm',
        scenario: 'a test room', first_mes: 'Hello.', mes_example: '', extensions: {},
    },
};
const PRESET = {
    openai_model: 'ignored-by-profile-chain',
    openai_max_context: 8192,
    openai_max_tokens: 80,
    prompts: [
        { identifier: 'main', role: 'system', content: 'You are {{char}}.' },
        { identifier: 'chatHistory', role: 'system', marker: true, content: '' },
    ],
    prompt_order: [{
        character_id: 100001,
        order: ['main', 'chatHistory'].map(identifier => ({ identifier, enabled: true })),
    }],
};

function profile(id, model, baseUrl, extra = {}) {
    return {
        id, name: `Profile ${id}`, format: 'openai', baseUrl,
        secretId: null, models: { checked: [model], manual: [] }, ...extra,
    };
}

async function startUpstream(t, hits) {
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const side = req.url.includes('/pa/') ? 'pa' : 'pb';
            hits.push({ side, url: req.url, body });
            if (side === 'pa') {
                res.writeHead(429, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'pa rate limited' } }));
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
                choices: [{ message: { role: 'assistant', content: 'service B atomic text' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
            }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}`;
}

test('quiet and trigger non-stream A 429 atomically failover to B; trigger persists exactly one B floor', async (t) => {
    const fixture = await makeTempFsEngine();
    const hits = [];
    const origin = await startUpstream(t, hits);
    try {
        await initStorage({ mode: 'fs', directoriesByHandle: () => fixture.dirs });
        await getPresetRepo().save(fixture.handle, 'openai', 'Default', PRESET);
        await getSettingsRepo().save(fixture.handle, {
            preset_settings_openai: 'Default',
            power_user: {},
            oai_settings: {
                stream_openai: false,
                connection_profiles: [
                    profile('pa', 'model-a', `${origin}/pa/v1`, { fallbackChainId: 'chain-service' }),
                    profile('pb', 'model-b', `${origin}/pb/v1`),
                ],
                connection: {
                    activeModel: { profileId: 'pa', modelId: 'model-a' },
                    fallbackChains: [{
                        id: 'chain-service', name: 'Service chain', enabled: true,
                        entries: [
                            { profileId: 'pa', modelId: 'model-a', enabled: true },
                            { profileId: 'pb', modelId: 'model-b', enabled: true },
                        ],
                    }],
                },
            },
        });
        const floor = (name, mes, isUser = true) => ({ name, is_user: isUser, is_system: false, send_date: '2026-01-01T00:00:00.000Z', mes, swipes: [mes], swipe_id: 0, swipe_info: [{}] });
        await getChatRepo().save(fixture.handle, 'Alice', 'quiet-chat', { user_name: 'User', chat_metadata: {} }, [floor('User', 'hi quiet')], null);
        await getChatRepo().save(fixture.handle, 'Alice', 'trigger-chat', { user_name: 'User', chat_metadata: {} }, [floor('User', 'hi trigger')], null);

        const quiet = await runQuietGeneration({
            handle: fixture.handle,
            directories: fixture.dirs,
            charDir: 'Alice',
            chatName: 'quiet-chat',
            card: CARD,
            prompt: 'quiet failover probe',
            params: {},
            userName: 'User',
            timeoutMs: 10_000,
        });
        assert.equal(quiet.text, 'service B atomic text');
        const quietJob = getTaskByRequestId(quiet.jobId, fixture.handle);
        assert.equal(quietJob.status, 'completed');
        assert.equal(quietJob.attempts.length, 2);
        assert.equal(quietJob.attempts[0].errorClass, 'rate_limit');
        assert.equal(quietJob.attempts[1].modelId, 'model-b');
        assert.equal((quietJob.events ?? []).filter(entry => entry?.data?.kind === 'error').length, 0);
        const quietChat = await getChatRepo().get(fixture.handle, 'Alice', 'quiet-chat');
        assert.equal((quietChat?.body ?? quietChat?.messages ?? quietChat?.chat?.slice(1) ?? []).length, 1, 'quiet keeps persist_target none and writes no floor');

        const memoryChat = [];
        const trigger = await runTriggerGeneration({
            handle: fixture.handle,
            directories: fixture.dirs,
            charDir: 'Alice',
            chatName: 'trigger-chat',
            card: CARD,
            type: 'normal',
            userName: 'User',
            chat: memoryChat,
            timeoutMs: 10_000,
        });
        assert.equal(trigger.text, 'service B atomic text');
        assert.equal(trigger.persisted, true);
        const triggerJob = getTaskByRequestId(trigger.jobId, fixture.handle);
        assert.equal(triggerJob.status, 'completed');
        assert.equal(triggerJob.attempts.length, 2);
        assert.equal(triggerJob.attempts[1].usage?.total_tokens, 9);
        const triggerChat = await getChatRepo().get(fixture.handle, 'Alice', 'trigger-chat');
        const messages = triggerChat?.body ?? triggerChat?.messages ?? triggerChat?.chat?.slice(1) ?? [];
        assert.equal(messages.length, 2, 'only the winning attempt may persist one floor');
        assert.equal(messages[1]?.mes, 'service B atomic text');
        assert.equal((messages[1]?.swipes ?? []).length, 1, 'no failed-attempt swipe side effect');

        assert.deepEqual(hits.map(hit => hit.side), ['pa', 'pb', 'pa', 'pb']);
    } finally {
        fixture.cleanup();
    }
});
