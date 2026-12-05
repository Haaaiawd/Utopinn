// PR-4 minimal generic failover integration tests (default-off).
// Run: node --test tests/utopinn-failover.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getConfigFilePath, reloadConfigCache, setConfigFilePath } from '../src/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HANDLE = 'failover-user';
const encoder = new TextEncoder();

let runLukerDispatch;
let getTaskByRequestId;
let acknowledgeGenerationJobsForRequest;
let failGenerationJob;
let resolveConnectionDispatch;
let createUpstreamHttpError;

function sse(payload) {
    return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}
function delta(text) {
    return { choices: [{ delta: { content: text } }] };
}
function fakeResponse() {
    return {
        statusCode: 200,
        headers: {},
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        setHeader(key, value) { this.headers[String(key).toLowerCase()] = value; return this; },
        json(body) { this.body = body; return this; },
        send(body) { this.body = body; return this; },
        end() { return this; },
    };
}
function fakeRequest({ requestId, body }) {
    return {
        headers: { 'x-luker-request-id': requestId },
        body,
        user: { profile: { handle: HANDLE }, directories: {} },
        once() { return this; },
    };
}
async function waitForTerminalJob(requestId, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const job = getTaskByRequestId(requestId, HANDLE);
        if (job && ['awaiting_ack', 'completed', 'failed', 'cancelled'].includes(String(job.status))) return job;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return getTaskByRequestId(requestId, HANDLE);
}
function cleanupSuccessJob(req, job) {
    if (job?.status === 'awaiting_ack') acknowledgeGenerationJobsForRequest(req, [job.id]);
}
function eventsOfKind(job, kind) {
    return (job?.events ?? []).filter(entry => entry?.data?.kind === kind);
}
function chunkText(job) {
    return eventsOfKind(job, 'chunk')
        .map(entry => Buffer.from(entry.data.data ?? '').toString('utf8'))
        .join('');
}

test.before(async () => {
    if (!getConfigFilePath()) setConfigFilePath(path.resolve(__dirname, '../default/config.yaml'));
    reloadConfigCache();
    ({ runLukerDispatch } = await import('../src/luker-dispatch/runner.js'));
    ({ getTaskByRequestId, acknowledgeGenerationJobsForRequest, failGenerationJob } = await import('../src/endpoints/backends/luker-generation.js'));
    ({ resolveConnectionDispatch } = await import('../src/services/connection-dispatch.js'));
    ({ createUpstreamHttpError } = await import('../src/luker-dispatch/upstream-errors.js'));
});

function profile(id, model, extra = {}) {
    return {
        id,
        name: `Profile ${id}`,
        format: 'openai',
        baseUrl: `http://${id}.test/v1`,
        secretId: `secret-${id}`,
        models: { checked: [model], manual: [] },
        ...extra,
    };
}
function oaiWithChain(chain, profiles = [profile('pa', 'model-a'), profile('pb', 'model-b')]) {
    // PR-4 is binding-based: a chain existing in user settings is inert until
    // the selected profile names it (or the request explicitly overrides it).
    const boundProfiles = profiles.map((item, index) => index === 0
        ? { ...item, fallbackChainId: 'chain-main' }
        : item);
    return {
        stream_openai: true,
        connection_profiles: boundProfiles,
        connection: {
            activeModel: { profileId: 'pa', modelId: 'model-a' },
            fallbackChains: chain ? [chain] : [],
        },
    };
}
function chain(entries, extra = {}) {
    return { id: 'chain-main', name: 'Main chain', enabled: true, entries, ...extra };
}
function entry(profileId, modelId, extra = {}) {
    return { profileId, modelId, enabled: true, ...extra };
}

function resolveFailoverBody(requestId, oai, requestInput = {}) {
    const conn = resolveConnectionDispatch(oai, {}, { profile_id: 'pa', ...requestInput });
    const body = {
        ...conn.body,
        messages: [{ role: 'user', content: 'FAILOVER_PROMPT_SENTINEL_8c229e' }],
        stream: true,
        type: 'normal',
        luker_generation: { job_id: requestId, persist_target: { kind: 'none' } },
    };
    return { body, fallback: conn.fallback, profile: conn.profile };
}

async function runFailoverCase({ requestId, oai, dispatchImpl, requestInput = {}, mutateBody = null }) {
    const { body, fallback } = resolveFailoverBody(requestId, oai, requestInput);
    if (mutateBody) mutateBody(body);
    const req = fakeRequest({ requestId, body });
    req.utopinnProfile = { id: 'pa', name: 'Profile pa' };
    const res = fakeResponse();
    await runLukerDispatch(req, res, {
        endpoint: 'failover-test',
        select: () => dispatchImpl,
        fallback,
    });
    const job = await waitForTerminalJob(requestId);
    return { req, res, job, requestId };
}

test('chain off or absent: retryable upstream failure remains the old single attempt', async () => {
    const requestId = `fo-off-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(null);
    const calls = [];
    const { job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 429, headers: {} });
            ctx.emit.error(createUpstreamHttpError({ providerName: 'Mock', status: 429, bodyText: '{"error":"rate limited"}' }));
        },
    });
    assert.equal(job.status, 'failed');
    assert.deepEqual(calls, ['pa']);
    assert.equal(job.attempts.length, 1);
});

test('streaming A 429 before any content failovers to B; client-visible stream contains only B', async () => {
    const requestId = `fo-stream-429-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.head({ status: 429, headers: { 'retry-after': '1' } });
                ctx.emit.error(createUpstreamHttpError({ providerName: 'MockA', status: 429, bodyText: '{"error":"rate limited"}' }));
                return;
            }
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            ctx.emit.chunk(sse(delta('B answer')));
            ctx.emit.chunk(sse({ usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack', JSON.stringify({ error: job.error, events: job.events }));
    assert.equal(job.text, 'B answer');
    assert.deepEqual(calls, ['pa', 'pb']);
    assert.equal(eventsOfKind(job, 'error').length, 0, 'failed attempt error must not enter the client event channel');
    assert.match(chunkText(job), /B answer/);
    assert.doesNotMatch(chunkText(job), /rate limited/);
    assert.equal(job.attempts.length, 2);
    assert.equal(job.attempts[0].attemptIndex, 0);
    assert.equal(job.attempts[0].profileId, 'pa');
    assert.equal(job.attempts[0].modelId, 'model-a');
    assert.equal(job.attempts[0].errorClass, 'rate_limit');
    assert.equal(job.attempts[0].retryable, true);
    assert.equal(job.attempts[1].attemptIndex, 1);
    assert.equal(job.attempts[1].profileId, 'pb');
    assert.equal(job.attempts[1].modelId, 'model-b');
    assert.equal(job.attempts[1].errorClass, null);
    assert.equal(job.attempts[1].usage?.total_tokens, 5);
    const auditJson = JSON.stringify(job.attempts);
    assert.equal(auditJson.includes('FAILOVER_PROMPT_SENTINEL_8c229e'), false);
    assert.equal(auditJson.includes('secret-pa'), false);
    cleanupSuccessJob(req, job);
});

test('streaming head then non-content metadata failure may failover before first visible delta', async () => {
    const requestId = `fo-head-metadata-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: {} });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.chunk(sse({ id: 'chatcmpl-empty-metadata', choices: [{ delta: {} }] }));
                const err = new Error('socket hang up');
                err.name = 'FetchError';
                ctx.emit.error(err);
                return;
            }
            ctx.emit.chunk(sse(delta('after metadata failover')));
            ctx.emit.end();
        },
    });
    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'after metadata failover');
    assert.deepEqual(calls, ['pa', 'pb']);
    assert.equal(eventsOfKind(job, 'error').length, 0);
    cleanupSuccessJob(req, job);
});

test('streaming failure after visible content does not switch model and remains failed/partial', async () => {
    const requestId = `fo-midstream-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: {} });
            ctx.emit.chunk(sse(delta('partial A')));
            const err = new Error('upstream socket reset');
            err.name = 'FetchError';
            ctx.emit.error(err);
        },
    });
    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'network');
    assert.equal(job.text, 'partial A');
    assert.deepEqual(calls, ['pa']);
    assert.equal(job.attempts.length, 1);
    assert.equal(job.attempts[0].retryable, false, 'once visible content was published the same failure is not failover-retryable');
    assert.match(chunkText(job), /partial A/);
    assert.doesNotMatch(chunkText(job), /model-b|B answer/);
});

test('non-stream A 429 atomically failovers to B and only the success terminal enters job events', async () => {
    const requestId = `fo-nonstream-429-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        mutateBody(body) { body.stream = false; },
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.head({ status: 429, headers: {} });
                ctx.emit.error(createUpstreamHttpError({ providerName: 'MockA', status: 429, bodyText: '{"error":"rate limited"}' }));
                return;
            }
            ctx.emit.head({ status: 200, headers: { 'content-type': 'application/json' } });
            ctx.emit.chunk(JSON.stringify({ choices: [{ message: { content: 'quiet B' } }] }));
            ctx.emit.end();
        },
    });
    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'quiet B');
    assert.deepEqual(calls, ['pa', 'pb']);
    assert.equal(eventsOfKind(job, 'error').length, 0);
    assert.equal(eventsOfKind(job, 'end').length, 1, 'exactly one successful terminal end');
    assert.equal(job.attempts.length, 2);
    cleanupSuccessJob(req, job);
});

test('non-stream empty output failovers atomically to B', async () => {
    const requestId = `fo-nonstream-empty-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        mutateBody(body) { body.stream = false; },
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: {} });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.chunk(JSON.stringify({ choices: [{ message: { content: '' } }] }));
            } else {
                ctx.emit.chunk(JSON.stringify({ choices: [{ message: { content: 'recovered quiet' } }] }));
            }
            ctx.emit.end();
        },
    });
    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'recovered quiet');
    assert.deepEqual(calls, ['pa', 'pb']);
    assert.equal(job.attempts[0].errorClass, 'empty_output');
    cleanupSuccessJob(req, job);
});

test('deterministic statuses and safety do not failover; retryable statuses do', async () => {
    async function one(statusOrError, label) {
        const requestId = `fo-matrix-${label}-${process.pid}-${Date.now()}`;
        const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
        const calls = [];
        const { req, job } = await runFailoverCase({
            requestId,
            oai,
            dispatchImpl: async (ctx) => {
                calls.push(ctx.body.profile_id);
                if (ctx.body.profile_id !== 'pa') {
                    ctx.emit.head({ status: 200, headers: {} });
                    ctx.emit.chunk(sse(delta(`${label} recovered`)));
                    ctx.emit.end();
                    return;
                }
                ctx.emit.head({ status: typeof statusOrError === 'number' ? statusOrError : 200, headers: {} });
                if (statusOrError === 'safety') {
                    ctx.emit.chunk(sse({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }));
                    ctx.emit.end();
                } else if (statusOrError === 'network') {
                    const err = new Error('connect failed');
                    err.name = 'FetchError';
                    ctx.emit.error(err);
                } else {
                    ctx.emit.error(createUpstreamHttpError({ providerName: 'MockA', status: statusOrError, bodyText: '{"error":"x"}' }));
                }
            },
        });
        cleanupSuccessJob(req, job);
        return { calls, job };
    }

    for (const status of [400, 401, 403, 404, 422]) {
        const r = await one(status, `s${status}`);
        assert.deepEqual(r.calls, ['pa'], `${status} must not failover`);
        assert.equal(r.job.status, 'failed');
    }
    const safety = await one('safety', 'safety');
    assert.deepEqual(safety.calls, ['pa'], 'safety refusal must not failover');
    assert.equal(safety.job.status, 'failed');

    for (const status of [408, 409, 425, 429, 500, 502, 503, 504]) {
        const r = await one(status, `s${status}`);
        assert.deepEqual(r.calls, ['pa', 'pb'], `${status} must failover`);
        assert.equal(r.job.text, `s${status} recovered`);
    }
    const network = await one('network', 'network');
    assert.deepEqual(network.calls, ['pa', 'pb'], 'network must failover');
});

test('user abort stops the chain without later attempts', async () => {
    const requestId = `fo-abort-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { body, fallback } = resolveFailoverBody(requestId, oai);
    const req = fakeRequest({ requestId, body });
    const res = fakeResponse();
    await runLukerDispatch(req, res, {
        endpoint: 'failover-test',
        fallback,
        select: () => async (ctx) => {
            calls.push(ctx.body.profile_id);
            await new Promise((_resolve, reject) => {
                ctx.signal.addEventListener('abort', () => {
                    const err = new Error('The user aborted a request.');
                    err.name = 'AbortError';
                    reject(err);
                }, { once: true });
            });
        },
    });
    let running = null;
    for (let i = 0; i < 100; i++) {
        running = getTaskByRequestId(requestId, HANDLE);
        if (running?.abortController) break;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(running?.abortController, 'first attempt controller should be active');
    running.abortController.abort('client abort');
    failGenerationJob(running, 'aborted by client', { upstreamStatus: null, errorClass: 'aborted' });
    const job = await waitForTerminalJob(requestId);
    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'aborted');
    assert.deepEqual(calls, ['pa']);
    assert.equal(job.attempts.length, 1);
});

test('disabled chain, single usable entry, or unmatched override strictly use the old single attempt path', async () => {
    for (const [label, chainSpec, requestInput] of [
        ['disabled', chain([entry('pa', 'model-a'), entry('pb', 'model-b')], { enabled: false }), {}],
        ['single', chain([entry('pa', 'model-a'), entry('missing', 'model-x')]), {}],
        ['bad-override', chain([entry('pa', 'model-a'), entry('pb', 'model-b')]), { fallback_chain_id: 'missing-chain' }],
    ]) {
        const requestId = `fo-inactive-${label}-${process.pid}-${Date.now()}`;
        const oai = oaiWithChain(chainSpec);
        const calls = [];
        const { job } = await runFailoverCase({
            requestId,
            oai,
            requestInput,
            dispatchImpl: async (ctx) => {
                calls.push(ctx.body.profile_id);
                ctx.emit.head({ status: 429, headers: {} });
                ctx.emit.error(createUpstreamHttpError({ providerName: 'Mock', status: 429, bodyText: '{}' }));
            },
        });
        assert.deepEqual(calls, ['pa'], label);
        assert.equal(job.attempts.length, 1, label);
    }
});

test('explicit fallback_chain_id selects that chain order; entry capabilities skip incompatible candidates only when enough candidates remain', async () => {
    const requestId = `fo-explicit-chain-${process.pid}-${Date.now()}`;
    const profiles = [profile('pa', 'model-a'), profile('pb', 'model-b'), profile('pc', 'model-c')];
    const oai = oaiWithChain(null, profiles);
    oai.connection.fallbackChains = [
        chain([entry('pa', 'model-a'), entry('pb', 'model-b')]),
        chain([
            entry('pa', 'model-a', { capabilities: { streaming: false } }),
            entry('pb', 'model-b', { capabilities: { streaming: true } }),
            entry('pc', 'model-c', { capabilities: { streaming: true } }),
        ], { id: 'chain-explicit' }),
    ];
    const calls = [];
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        requestInput: { fallback_chain_id: 'chain-explicit' },
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: {} });
            if (ctx.body.profile_id === 'pb') {
                ctx.emit.head({ status: 429, headers: {} });
                ctx.emit.error(createUpstreamHttpError({ providerName: 'MockB', status: 429, bodyText: '{}' }));
                return;
            }
            ctx.emit.chunk(sse(delta('explicit C')));
            ctx.emit.end();
        },
    });
    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'explicit C');
    assert.deepEqual(calls, ['pb', 'pc'], 'streaming:false A is skipped before dispatch; explicit chain order is pb then pc');
    cleanupSuccessJob(req, job);
});

test('per-attempt timeout failovers before content; malformed non-stream is retryable', async () => {
    const timeoutRequestId = `fo-timeout-${process.pid}-${Date.now()}`;
    const timeoutOai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const timeoutCalls = [];
    const timeoutCase = await runFailoverCase({
        requestId: timeoutRequestId,
        oai: timeoutOai,
        mutateBody(body) { body.luker_generation.timeout_ms = 25; },
        dispatchImpl: async (ctx) => {
            timeoutCalls.push(ctx.body.profile_id);
            if (ctx.body.profile_id === 'pa') {
                await new Promise(() => {});
                return;
            }
            ctx.emit.head({ status: 200, headers: {} });
            ctx.emit.chunk(sse(delta('after timeout')));
            ctx.emit.end();
        },
    });
    assert.equal(timeoutCase.job.status, 'awaiting_ack');
    assert.equal(timeoutCase.job.text, 'after timeout');
    assert.deepEqual(timeoutCalls, ['pa', 'pb']);
    assert.equal(timeoutCase.job.attempts[0].errorClass, 'timeout');
    assert.equal(timeoutCase.job.attempts[0].retryable, true);
    cleanupSuccessJob(timeoutCase.req, timeoutCase.job);

    const malformedRequestId = `fo-malformed-${process.pid}-${Date.now()}`;
    const malformedCalls = [];
    const malformedCase = await runFailoverCase({
        requestId: malformedRequestId,
        oai: timeoutOai,
        mutateBody(body) { body.stream = false; },
        dispatchImpl: async (ctx) => {
            malformedCalls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: { 'content-type': 'application/json' } });
            ctx.emit.chunk(ctx.body.profile_id === 'pa'
                ? 'this is not json'
                : JSON.stringify({ choices: [{ message: { content: 'valid after malformed' } }] }));
            ctx.emit.end();
        },
    });
    assert.equal(malformedCase.job.status, 'awaiting_ack');
    assert.equal(malformedCase.job.text, 'valid after malformed');
    assert.deepEqual(malformedCalls, ['pa', 'pb']);
    assert.equal(malformedCase.job.attempts[0].errorClass, 'malformed_response');
    assert.equal(malformedCase.job.attempts[0].retryable, true);
    cleanupSuccessJob(malformedCase.req, malformedCase.job);
});

test('when every candidate fails the final surfaced classification is the last real upstream error', async () => {
    const requestId = `fo-all-fail-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            const status = ctx.body.profile_id === 'pa' ? 429 : 500;
            ctx.emit.head({ status, headers: {} });
            ctx.emit.error(createUpstreamHttpError({ providerName: 'Mock', status, bodyText: '{"error":"terminal"}' }));
        },
    });
    assert.equal(job.status, 'failed');
    assert.equal(job.upstreamStatus, 500);
    assert.equal(job.errorClass, 'server_error');
    assert.deepEqual(calls, ['pa', 'pb']);
    assert.equal(job.attempts.length, 2);
    assert.equal(eventsOfKind(job, 'error').length, 1, 'discarded attempt errors do not enter job events');
    assert.equal(eventsOfKind(job, 'end').length, 0);
});

test('mixed OpenAI→Claude streaming failover uses the winning candidate protocol for public text and reply metadata', async () => {
    const requestId = `fo-mixed-claude-${process.pid}-${Date.now()}`;
    const pa = profile('pa', 'model-a');
    const pb = profile('pb', 'model-b', { format: 'anthropic' });
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]), [pa, pb]);
    const claudeFrame = (payload) => sse(payload);
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.head({ status: 429, headers: {} });
                ctx.emit.error(createUpstreamHttpError({ providerName: 'MockA', status: 429, bodyText: '{"error":"rate limited"}' }));
                return;
            }
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            ctx.emit.chunk(claudeFrame({ type: 'message_start', message: { id: 'msg_mock', role: 'assistant' } }));
            ctx.emit.chunk(claudeFrame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
            ctx.emit.chunk(claudeFrame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude fallback answer' } }));
            ctx.emit.chunk(claudeFrame({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } }));
            ctx.emit.chunk(claudeFrame({ type: 'message_stop' }));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack', JSON.stringify({ error: job.error, events: job.events }));
    assert.equal(job.text, 'Claude fallback answer');
    assert.equal(job.requestMeta.api, 'claude', 'persisted reply metadata must use the winning candidate source, not the discarded primary');
    assert.equal(job.requestMeta.profileId, 'pb');
    assert.equal(job.modelName, 'model-b');
    assert.equal(job.attempts.length, 2);
    assert.equal(job.attempts[1].protocol, 'claude');
    assert.match(chunkText(job), /text_delta/);
    cleanupSuccessJob(req, job);
});

test('post-content content_filter publishes error without a preceding success end', async () => {
    const requestId = `fo-filter-end-order-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: {} });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.chunk(sse(delta('partial before filter')));
                ctx.emit.chunk(sse({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }));
                ctx.emit.end();
                return;
            }
            ctx.emit.chunk(sse(delta('must not recover safety')));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'safety');
    assert.deepEqual(calls, ['pa'], 'safety/content_filter is terminal and never failovers');
    const kinds = (job.events ?? []).map(entry => entry?.data?.kind);
    assert.equal(kinds.filter(kind => kind === 'error').length, 1);
    assert.equal(kinds.includes('end'), false, 'filtered streams must never publish a success end before the terminal error');
    assert.equal(job.text, 'partial before filter');
});

test('native Claude message_delta stop_reason refusal is safety and stops the chain', async () => {
    const requestId = `fo-claude-refusal-${process.pid}-${Date.now()}`;
    const pa = profile('pa', 'model-a', { format: 'anthropic' });
    const pb = profile('pb', 'model-b');
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]), [pa, pb]);
    const calls = [];
    const { job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.chunk(sse({ type: 'message_start', message: { id: 'msg_refusal', role: 'assistant' } }));
                ctx.emit.chunk(sse({ type: 'message_delta', delta: { stop_reason: 'refusal', stop_sequence: null }, usage: { output_tokens: 1 } }));
                ctx.emit.chunk(sse({ type: 'message_stop' }));
                ctx.emit.end();
                return;
            }
            ctx.emit.chunk(sse(delta('must not recover refusal')));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'safety');
    assert.deepEqual(calls, ['pa'], 'native Claude refusal must not be mistaken for empty retryable output');
    assert.equal(job.attempts.length, 1);
    assert.equal(job.attempts[0].errorClass, 'safety');
});

test('HTTP-200 SSE provider error before content is classified as upstream failure and may failover', async () => {
    const requestId = `fo-provider-error-pre-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.chunk(sse({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
                ctx.emit.end();
                return;
            }
            ctx.emit.chunk(sse(delta('recovered after provider error')));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'recovered after provider error');
    assert.deepEqual(calls, ['pa', 'pb']);
    assert.equal(job.attempts[0].errorClass, 'server_error', 'provider error envelope must not degrade to empty_output');
    assert.equal(job.attempts[0].retryable, true);
    assert.equal(eventsOfKind(job, 'error').length, 0);
    cleanupSuccessJob(req, job);
});

test('HTTP-200 SSE provider error after visible content is terminal failure and never switches model', async () => {
    const requestId = `fo-provider-error-post-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    const calls = [];
    const { job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            calls.push(ctx.body.profile_id);
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.chunk(sse(delta('partial before provider error')));
                ctx.emit.chunk(sse({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
                ctx.emit.end();
                return;
            }
            ctx.emit.chunk(sse(delta('must not switch after visible content')));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'server_error');
    assert.equal(job.text, 'partial before provider error');
    assert.deepEqual(calls, ['pa']);
    const kinds = (job.events ?? []).map(entry => entry?.data?.kind);
    assert.equal(kinds.filter(kind => kind === 'error').length, 1);
    assert.equal(kinds.includes('end'), false, 'failed post-content streams must not expose a success end');
});

test('fallback candidate does not inherit primary provider authentication headers', async () => {
    const requestId = `fo-header-boundary-${process.pid}-${Date.now()}`;
    const oai = oaiWithChain(chain([entry('pa', 'model-a'), entry('pb', 'model-b')]));
    oai.custom_include_headers = 'Authorization: Bearer primary-token\nX-Trace: keep-me';
    const seen = new Map();
    const { req, job } = await runFailoverCase({
        requestId,
        oai,
        dispatchImpl: async (ctx) => {
            seen.set(ctx.body.profile_id, {
                headers: ctx.body.custom_include_headers,
                secretId: ctx.body.secret_id,
            });
            ctx.emit.head({ status: ctx.body.profile_id === 'pa' ? 429 : 200, headers: {} });
            if (ctx.body.profile_id === 'pa') {
                ctx.emit.error(createUpstreamHttpError({ providerName: 'MockA', status: 429, bodyText: '{"error":"rate limited"}' }));
                return;
            }
            ctx.emit.chunk(sse(delta('header boundary recovered')));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack');
    assert.match(String(seen.get('pa')?.headers || ''), /primary-token/, 'primary attempt keeps its configured headers');
    assert.equal(seen.get('pb')?.secretId, 'secret-pb', 'fallback uses its own profile credential slot');
    assert.doesNotMatch(String(seen.get('pb')?.headers || ''), /primary-token|Authorization/i, 'fallback must not inherit primary authentication');
    assert.match(String(seen.get('pb')?.headers || ''), /X-Trace:\s*keep-me/, 'non-authentication custom headers may survive');
    cleanupSuccessJob(req, job);
});
