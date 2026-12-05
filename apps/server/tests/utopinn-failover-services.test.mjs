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
const { getTaskByRequestId, acknowledgeGenerationJobsForRequest, persistJobReplyText } = await import('../src/endpoints/backends/luker-generation.js');
const { resolveConnectionDispatch } = await import('../src/services/connection-dispatch.js');
const { runLukerDispatch } = await import('../src/luker-dispatch/runner.js');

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



async function startToolOnlyUpstream(t, hits) {
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const side = req.url.includes('/pa/') ? 'pa' : 'pb';
            hits.push({ side, url: req.url, body });
            res.writeHead(200, { 'content-type': 'application/json' });
            if (side === 'pa') {
                res.end(JSON.stringify({
                    id: 'chatcmpl-tool-only',
                    choices: [{
                        message: {
                            role: 'assistant',
                            content: null,
                            tool_calls: [{
                                id: 'call_lookup',
                                type: 'function',
                                function: { name: 'lookup_status', arguments: '{"scope":"current"}' },
                            }],
                        },
                        finish_reason: 'tool_calls',
                    }],
                    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
                }));
                return;
            }
            res.end(JSON.stringify({
                choices: [{ message: { role: 'assistant', content: 'fallback must not be called' }, finish_reason: 'stop' }],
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

test('real non-stream provider tool-only reply is terminal success: no fallback and no blank chat floor', async (t) => {
    const fixture = await makeTempFsEngine();
    const hits = [];
    const origin = await startToolOnlyUpstream(t, hits);
    try {
        await initStorage({ mode: 'fs', directoriesByHandle: () => fixture.dirs });
        await getPresetRepo().save(fixture.handle, 'openai', 'Default', PRESET);
        await getSettingsRepo().save(fixture.handle, {
            preset_settings_openai: 'Default',
            power_user: {},
            oai_settings: {
                stream_openai: false,
                connection_profiles: [
                    profile('pa', 'model-a', `${origin}/pa/v1`, { fallbackChainId: 'chain-tool-only' }),
                    profile('pb', 'model-b', `${origin}/pb/v1`),
                ],
                connection: {
                    activeModel: { profileId: 'pa', modelId: 'model-a' },
                    fallbackChains: [{
                        id: 'chain-tool-only', name: 'Tool-only chain', enabled: true,
                        entries: [
                            { profileId: 'pa', modelId: 'model-a', enabled: true },
                            { profileId: 'pb', modelId: 'model-b', enabled: true },
                        ],
                    }],
                },
            },
        });
        const floor = { name: 'User', is_user: true, is_system: false, send_date: '2026-01-01T00:00:00.000Z', mes: 'hi tool', swipes: ['hi tool'], swipe_id: 0, swipe_info: [{}] };
        await getChatRepo().save(fixture.handle, 'Alice', 'tool-chat', { user_name: 'User', chat_metadata: {} }, [floor], null);

        const memoryChat = [];
        const trigger = await runTriggerGeneration({
            handle: fixture.handle,
            directories: fixture.dirs,
            charDir: 'Alice',
            chatName: 'tool-chat',
            card: CARD,
            type: 'normal',
            userName: 'User',
            chat: memoryChat,
            timeoutMs: 10_000,
        });

        assert.equal(trigger.text, '');
        assert.equal(trigger.persisted, false, 'tool-only protocol output has no persistable chat text');
        assert.equal(trigger.floorIndex, null);
        assert.deepEqual(hits.map(hit => hit.side), ['pa'], 'usable tool-only output must not fail over to the backup provider');
        const job = getTaskByRequestId(trigger.jobId, fixture.handle);
        assert.equal(job.status, 'completed');
        assert.equal(job.attempts.length, 1);
        assert.equal(job.attempts[0].errorClass, null);
        const rawEvents = (job.events ?? [])
            .filter(entry => entry?.data?.kind === 'chunk')
            .map(entry => Buffer.from(entry.data.data ?? '').toString('utf8'))
            .join('');
        assert.match(rawEvents, /tool_calls/, 'the original non-stream tool_calls response must remain published to the client');
        const kinds = (job.events ?? []).map(entry => entry?.data?.kind);
        assert.equal(kinds.filter(kind => kind === 'end').length, 1);
        assert.equal(kinds.includes('error'), false);
        const chat = await getChatRepo().get(fixture.handle, 'Alice', 'tool-chat');
        const messages = chat?.body ?? chat?.messages ?? chat?.chat?.slice(1) ?? [];
        assert.equal(messages.length, 1, 'tool-only success must not persist a blank assistant floor');
    } finally {
        fixture.cleanup();
    }
});

test('mixed-profile streaming Claude failover delivers text and persists reply with winning api/model metadata', async (t) => {
    const fixture = await makeTempFsEngine();
    try {
        await initStorage({ mode: 'fs', directoriesByHandle: () => fixture.dirs });
        const floor = { name: 'User', is_user: true, is_system: false, send_date: '2026-01-01T00:00:00.000Z', mes: 'hi mixed', swipes: ['hi mixed'], swipe_id: 0, swipe_info: [{}] };
        await getChatRepo().save(fixture.handle, 'Alice', 'mixed-chat', { user_name: 'User', chat_metadata: {} }, [floor], null);

        const pa = profile('pa', 'model-a', 'http://pa.invalid/v1', { fallbackChainId: 'chain-mixed' });
        const pb = profile('pb', 'model-b', 'http://pb.invalid/v1', { format: 'anthropic' });
        const oai = {
            stream_openai: true,
            connection_profiles: [pa, pb],
            connection: {
                activeModel: { profileId: 'pa', modelId: 'model-a' },
                fallbackChains: [{
                    id: 'chain-mixed', name: 'Mixed chain', enabled: true,
                    entries: [
                        { profileId: 'pa', modelId: 'model-a', enabled: true },
                        { profileId: 'pb', modelId: 'model-b', enabled: true },
                    ],
                }],
            },
        };
        const conn = resolveConnectionDispatch(oai, {}, { profile_id: 'pa' });
        const jobId = `mixed-persist-${process.pid}-${Date.now()}`;
        const persistTarget = {
            kind: 'character',
            avatar_url: 'Alice.png',
            file_name: 'mixed-chat.jsonl',
            char_name: 'Alice',
        };
        const request = {
            method: 'POST',
            url: '/internal/mixed-failover-test',
            headers: { 'x-luker-request-id': jobId },
            user: { profile: { handle: fixture.handle, name: 'User' }, directories: fixture.dirs },
            utopinnProfile: { id: 'pa', name: 'Profile pa' },
            once() { return this; },
            body: {
                ...conn.body,
                messages: [{ role: 'user', content: 'mixed failover persistence probe' }],
                stream: true,
                type: 'normal',
                luker_generation: { job_id: jobId, persist_target: persistTarget },
            },
        };
        const response = {
            statusCode: 200,
            headers: {},
            body: undefined,
            status(c) { this.statusCode = c; return this; },
            setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
            json(b) { this.body = b; return this; },
            send(b) { this.body = b; return this; },
            end() { return this; },
        };
        const encode = new TextEncoder();
        const claudeSse = (payload) => encode.encode(`data: ${JSON.stringify(payload)}\n\n`);
        await runLukerDispatch(request, response, {
            endpoint: 'mixed-failover-test',
            fallback: conn.fallback,
            select: () => async (ctx) => {
                if (ctx.body.profile_id === 'pa') {
                    ctx.emit.head({ status: 429, headers: {} });
                    const err = new Error('rate limited');
                    err.upstreamStatus = 429;
                    err.errorClass = 'rate_limit';
                    ctx.emit.error(err);
                    return;
                }
                ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
                ctx.emit.chunk(claudeSse({ type: 'message_start', message: { id: 'msg_mixed', role: 'assistant' } }));
                ctx.emit.chunk(claudeSse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'mixed Claude persisted text' } }));
                ctx.emit.chunk(claudeSse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } }));
                ctx.emit.end();
            },
        });
        assert.equal(response.statusCode, 200);

        let job = null;
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
            job = getTaskByRequestId(jobId, fixture.handle);
            if (job && ['awaiting_ack', 'completed', 'failed', 'cancelled'].includes(String(job.status))) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(job?.status, 'awaiting_ack', JSON.stringify({ error: job?.error, events: job?.events }));
        assert.equal(job.text, 'mixed Claude persisted text');
        assert.equal(job.requestMeta.api, 'claude');
        assert.equal(job.requestMeta.profileId, 'pb');
        const publicChunks = (job.events ?? [])
            .filter(entry => entry?.data?.kind === 'chunk')
            .map(entry => Buffer.from(entry.data.data ?? '').toString('utf8'))
            .join('');
        assert.match(publicChunks, /text_delta/, 'the client-visible stream still carries the winning native Claude frame');

        acknowledgeGenerationJobsForRequest(request, [jobId]);
        const persisted = await persistJobReplyText(job, job.text, job.id, job.modelName);
        assert.equal(persisted, true);
        const chat = await getChatRepo().get(fixture.handle, 'Alice', 'mixed-chat');
        const messages = chat?.body ?? chat?.messages ?? [];
        assert.equal(messages.length, 2);
        assert.equal(messages[1]?.mes, 'mixed Claude persisted text');
        assert.equal(messages[1]?.extra?.api, 'claude', 'saved reply metadata uses the successful Claude candidate source');
        assert.equal(messages[1]?.extra?.model, 'model-b');
    } finally {
        fixture.cleanup();
    }
});
