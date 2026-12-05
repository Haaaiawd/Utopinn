// PR-3 attempt audit + opt-in per-attempt timeout integration tests.
// Run: node --test tests/utopinn-attempt-audit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { getConfigFilePath, reloadConfigCache, setConfigFilePath } from '../src/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HANDLE = 'audit-user';
const encoder = new TextEncoder();

let runLukerDispatch;
let getTaskByRequestId;
let acknowledgeGenerationJobsForRequest;
let failGenerationJob;
let createUpstreamHttpError;
let applyUtopinnGenerate;

let sequence = 0;
let server;
let baseUrl;

function fakeRequest({ requestId, body, handle = HANDLE, profile = true }) {
    const req = {
        headers: {
            'x-luker-request-id': requestId,
            authorization: 'Bearer SENTINEL_AUTHORIZATION_KEY_9f8e7d6c',
        },
        body,
        user: { profile: { handle }, directories: {} },
    };
    if (profile) {
        req.utopinnProfile = { id: 'profile-audit-1', name: 'Audit Profile' };
    }
    return req;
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

async function waitForTerminalJob(requestId, handle = HANDLE, timeoutMs = 1200) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const job = getTaskByRequestId(requestId, handle);
        if (job && ['awaiting_ack', 'completed', 'failed', 'cancelled'].includes(String(job.status))) {
            return job;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return getTaskByRequestId(requestId, handle);
}

function errorPayloads(job) {
    return (job?.events ?? [])
        .filter(entry => entry?.data?.kind === 'error')
        .map(entry => entry.data.data);
}


async function waitForFinalizedAttempt(requestId, handle = HANDLE) {
    for (let i = 0; i < 120; i++) {
        const job = getTaskByRequestId(requestId, handle);
        if (job?.attempts?.[0]?.endedAt != null) {
            return job;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return getTaskByRequestId(requestId, handle);
}

function baseBody(requestId, extra = {}) {
    return {
        chat_completion_source: 'openai',
        model: 'audit-model',
        profile_id: 'profile-audit-1',
        messages: [{ role: 'user', content: 'SENTINEL_PROMPT_0451a75f-159f-4f12-bb33-83079aa544a8' }],
        stream: true,
        luker_generation: {
            job_id: requestId,
            persist_target: { kind: 'none' },
        },
        ...extra,
    };
}

async function runCase({ body, dispatchImpl, profile = true }) {
    sequence += 1;
    const requestId = body?.luker_generation?.job_id || `audit-${process.pid}-${sequence}`;
    const req = fakeRequest({ requestId, body, profile });
    const res = fakeResponse();
    await runLukerDispatch(req, res, {
        endpoint: 'attempt-audit-test',
        select: () => dispatchImpl,
    });
    const job = await waitForTerminalJob(requestId);
    return { req, res, job, requestId };
}

function cleanupSuccessJob(req, job) {
    if (job?.status === 'awaiting_ack') {
        acknowledgeGenerationJobsForRequest(req, [job.id]);
    }
}

test.before(async () => {
    if (!getConfigFilePath()) {
        setConfigFilePath(path.resolve(__dirname, '../default/config.yaml'));
    }
    reloadConfigCache();
    ({ runLukerDispatch } = await import('../src/luker-dispatch/runner.js'));
    ({
        getTaskByRequestId,
        acknowledgeGenerationJobsForRequest,
        failGenerationJob,
    } = await import('../src/endpoints/backends/luker-generation.js'));
    ({ createUpstreamHttpError } = await import('../src/luker-dispatch/upstream-errors.js'));
    ({ apply: applyUtopinnGenerate } = await import('../src/plugins/utopinn-generate.js'));

    const router = express.Router();
    const ws = {
        register: (spec) => {
            router[String(spec.method || 'GET').toLowerCase()](spec.path, spec.handler);
            return () => {};
        },
    };
    applyUtopinnGenerate({ webServer: ws, effect: (fn) => (typeof fn === 'function' ? fn() : undefined) });
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { profile: { handle: HANDLE, name: 'Audit User' }, directories: {} };
        next();
    });
    app.use(router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => { server?.close(); });

test('streaming success records one real attempt with identity, timing, chars, and upstream usage', async () => {
    const requestId = `audit-success-${process.pid}-${Date.now()}`;
    const body = baseBody(requestId);
    const delta = { choices: [{ delta: { content: 'hi' } }] };
    const usagePayload = { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } };
    const { req, job } = await runCase({
        body,
        dispatchImpl: async (ctx) => {
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            ctx.emit.chunk(encoder.encode(`data: ${JSON.stringify(delta)}\n\n`));
            ctx.emit.chunk(encoder.encode(`data: ${JSON.stringify(usagePayload)}\n\ndata: [DONE]\n\n`));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'hi');
    assert.equal(job.attempts.length, 1);
    const attempt = job.attempts[0];
    assert.equal(attempt.attemptIndex, 0);
    assert.equal(attempt.profileId, 'profile-audit-1');
    assert.equal(attempt.profileName, 'Audit Profile');
    assert.equal(attempt.modelId, 'audit-model');
    assert.equal(attempt.protocol, 'openai');
    assert.equal(attempt.timeoutMs, null);
    assert.equal(attempt.upstreamStatus, 200);
    assert.equal(attempt.errorClass, null);
    assert.equal(attempt.retryable, false);
    assert.equal(attempt.chars, 2);
    assert.equal(attempt.usage.prompt_tokens, 3);
    assert.equal(attempt.usage.completion_tokens, 2);
    assert.equal(attempt.usage.total_tokens, 5);
    assert.ok(Number.isFinite(attempt.startedAt));
    assert.ok(Number.isFinite(attempt.firstBytesAt));
    assert.ok(Number.isFinite(attempt.endedAt));
    assert.ok(attempt.startedAt <= attempt.firstBytesAt);
    assert.ok(attempt.firstBytesAt <= attempt.endedAt);

    const serialized = JSON.stringify(job.attempts);
    assert.equal(serialized.includes('SENTINEL_PROMPT_0451a75f-159f-4f12-bb33-83079aa544a8'), false);
    assert.equal(serialized.includes('SENTINEL_AUTHORIZATION_KEY_9f8e7d6c'), false);

    cleanupSuccessJob(req, job);
});

test('non-stream success uses the same audit shape', async () => {
    const requestId = `audit-nonstream-${process.pid}-${Date.now()}`;
    const body = { ...baseBody(requestId), stream: false };
    const payload = {
        choices: [{ message: { content: 'quiet text' } }],
        usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
    };
    const { req, job } = await runCase({
        body,
        dispatchImpl: async (ctx) => {
            ctx.emit.head({ status: 200, headers: { 'content-type': 'application/json' } });
            ctx.emit.chunk(JSON.stringify(payload));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.text, 'quiet text');
    assert.equal(job.attempts.length, 1);
    assert.equal(job.attempts[0].upstreamStatus, 200);
    assert.equal(job.attempts[0].errorClass, null);
    assert.equal(job.attempts[0].chars, 'quiet text'.length);
    assert.equal(job.attempts[0].usage.total_tokens, 7);
    cleanupSuccessJob(req, job);
});

test('GET /api/utopinn/jobs/:id exposes attempts on the job detail surface', async () => {
    const requestId = `audit-detail-${process.pid}-${Date.now()}`;
    const { req, job } = await runCase({
        body: { ...baseBody(requestId), stream: false },
        dispatchImpl: async (ctx) => {
            ctx.emit.head({ status: 200, headers: {} });
            ctx.emit.chunk(JSON.stringify({ choices: [{ message: { content: 'detail' } }] }));
            ctx.emit.end();
        },
    });
    assert.equal(job.attempts.length, 1);

    const response = await fetch(`${baseUrl}/api/utopinn/jobs/${encodeURIComponent(requestId)}`);
    assert.equal(response.status, 200);
    const detail = await response.json();
    assert.ok(Array.isArray(detail.attempts));
    assert.equal(detail.attempts.length, 1);
    assert.equal(detail.attempts[0].attemptIndex, 0);
    assert.equal(detail.attempts[0].modelId, 'audit-model');
    assert.equal(detail.attempts[0].upstreamStatus, 200);
    cleanupSuccessJob(req, job);
});

test('upstream HTTP failure audit keeps PR-1 status/errorClass semantics', async () => {
    for (const [status, errorClass] of [[429, 'rate_limit'], [401, 'auth'], [500, 'server_error']]) {
        const requestId = `audit-upstream-${status}-${process.pid}-${Date.now()}`;
        const { job } = await runCase({
            body: baseBody(requestId),
            dispatchImpl: async (ctx) => {
                ctx.emit.head({ status, headers: { 'retry-after': '3' } });
                ctx.emit.error(createUpstreamHttpError({
                    providerName: 'AuditProvider',
                    status,
                    bodyText: `{"error":{"message":"upstream ${status}"}}`,
                }));
            },
        });

        assert.equal(job.status, 'failed');
        assert.equal(job.upstreamStatus, status);
        assert.equal(job.errorClass, errorClass);
        assert.equal(job.attempts.length, 1);
        const attempt = job.attempts[0];
        assert.equal(attempt.upstreamStatus, status);
        assert.equal(attempt.errorClass, errorClass);
        assert.equal(attempt.retryable, status === 401 ? false : true);
        assert.ok(Number.isFinite(attempt.endedAt));
    }
});

test('explicit timeout aborts the attempt as timeout exactly once', async () => {
    const requestId = `audit-timeout-${process.pid}-${Date.now()}`;
    const body = baseBody(requestId);
    body.luker_generation.timeout_ms = 30;
    const { job } = await runCase({
        body,
        dispatchImpl: async (ctx) => {
            await new Promise((_resolve, reject) => {
                ctx.signal.addEventListener('abort', () => {
                    const err = new Error('The user aborted a request.');
                    err.name = 'AbortError';
                    reject(err);
                }, { once: true });
            });
        },
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'timeout');
    assert.equal(job.upstreamStatus, null);
    assert.equal(job.attempts.length, 1);
    const attempt = job.attempts[0];
    assert.equal(attempt.timeoutMs, 30);
    assert.equal(attempt.errorClass, 'timeout');
    assert.equal(attempt.retryable, true);
    assert.equal(attempt.upstreamStatus, null);
    assert.ok(Number.isFinite(attempt.endedAt));
    const kinds = job.events.map(entry => entry?.data?.kind);
    assert.equal(kinds.filter(kind => kind === 'error').length, 1);
    assert.equal(kinds.includes('end'), false);
    const [wireError] = errorPayloads(job);
    assert.equal(wireError.code, 'timeout');
    assert.equal(wireError.errorClass, 'timeout');
    assert.equal(wireError.upstreamStatus, null);
    assert.equal(wireError.message, 'Generation attempt timed out after 30ms');
});

test('user abort remains aborted even when an attempt timeout is configured', async () => {
    sequence += 1;
    const requestId = `audit-user-abort-${process.pid}-${Date.now()}`;
    const body = baseBody(requestId);
    body.luker_generation.timeout_ms = 150;
    const req = fakeRequest({ requestId, body });
    const res = fakeResponse();
    await runLukerDispatch(req, res, {
        endpoint: 'attempt-audit-test',
        select: () => async (ctx) => {
            await new Promise((_resolve, reject) => {
                const abortError = () => {
                    const err = new Error('The user aborted a request.');
                    err.name = 'AbortError';
                    return err;
                };
                if (ctx.signal.aborted) {
                    reject(abortError());
                    return;
                }
                ctx.signal.addEventListener('abort', () => reject(abortError()), { once: true });
            });
        },
    });

    const runningJob = getTaskByRequestId(requestId, HANDLE);
    assert.ok(runningJob);
    runningJob.abortController.abort('client abort');
    failGenerationJob(runningJob, 'aborted by client', { upstreamStatus: null, errorClass: 'aborted' });
    const job = await waitForFinalizedAttempt(requestId);

    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'aborted');
    assert.notEqual(job.errorClass, 'timeout');
    assert.equal(job.attempts.length, 1);
    assert.equal(job.attempts[0].errorClass, 'aborted');
    assert.equal(job.attempts[0].retryable, false);
    const errors = errorPayloads(job);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'aborted');
    assert.equal(errors[0].errorClass, 'aborted');
});

test('no timeout field means no attempt timeout is introduced', async () => {
    const requestId = `audit-no-timeout-${process.pid}-${Date.now()}`;
    const { req, job } = await runCase({
        body: { ...baseBody(requestId), stream: false },
        dispatchImpl: async (ctx) => {
            ctx.emit.chunk(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
            ctx.emit.end();
        },
    });
    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.attempts[0].timeoutMs, null);
    cleanupSuccessJob(req, job);
});

test('deadline publishes terminal timeout before an unresponsive dispatch settles; late settle stays inert', async () => {
    sequence += 1;
    const requestId = `audit-deadline-unresponsive-${process.pid}-${Date.now()}`;
    const body = baseBody(requestId);
    body.luker_generation.timeout_ms = 500;
    let releaseProvider = () => {};
    const providerGate = new Promise(resolve => { releaseProvider = resolve; });
    let sawAbort = false;
    const req = fakeRequest({ requestId, body });
    const res = fakeResponse();
    const startedAt = Date.now();

    await runLukerDispatch(req, res, {
        endpoint: 'attempt-audit-test',
        select: () => async (ctx) => {
            // Deliberately observe but do not settle on abort: this models a
            // provider stuck in preparation/backoff. The runner must own the
            // deadline terminal state without waiting for this function.
            ctx.signal.addEventListener('abort', () => { sawAbort = true; }, { once: true });
            await providerGate;
            ctx.emit.chunk(encoder.encode('data: {"choices":[{"delta":{"content":"late"}}]}\n\n'));
            ctx.emit.end();
        },
    });

    const job = await waitForTerminalJob(requestId, HANDLE, 900);
    const terminalAfterMs = Date.now() - startedAt;
    try {
        assert.equal(sawAbort, true);
        assert.equal(job.status, 'failed');
        assert.equal(job.errorClass, 'timeout');
        assert.ok(terminalAfterMs < 900, `terminal publish should happen shortly after the 500ms deadline, got ${terminalAfterMs}ms`);
        assert.equal(job.attempts.length, 1);
        assert.equal(job.attempts[0].errorClass, 'timeout');
        assert.equal(job.attempts[0].retryable, true);
        const errorsBeforeLateSettle = errorPayloads(job);
        assert.equal(errorsBeforeLateSettle.length, 1);
        assert.equal(errorsBeforeLateSettle[0].code, 'timeout');
        assert.equal(errorsBeforeLateSettle[0].message, 'Generation attempt timed out after 500ms');
        const endedAt = job.attempts[0].endedAt;
        const eventCount = job.events.length;

        releaseProvider();
        await new Promise(resolve => setTimeout(resolve, 50));
        const afterLateSettle = getTaskByRequestId(requestId, HANDLE);
        assert.equal(afterLateSettle.status, 'failed');
        assert.equal(afterLateSettle.errorClass, 'timeout');
        assert.equal(afterLateSettle.attempts[0].endedAt, endedAt);
        assert.equal(afterLateSettle.events.length, eventCount);
        assert.equal(errorPayloads(afterLateSettle).length, 1);
    } finally {
        releaseProvider();
    }
});

test('provider-emitted AbortError is canonicalized as timeout before the terminal wire frame', async () => {
    const requestId = `audit-timeout-provider-error-${process.pid}-${Date.now()}`;
    const body = baseBody(requestId);
    body.luker_generation.timeout_ms = 40;
    const { job } = await runCase({
        body,
        dispatchImpl: async (ctx) => {
            await new Promise(resolve => {
                ctx.signal.addEventListener('abort', () => {
                    const err = new Error('The user aborted a request.');
                    err.name = 'AbortError';
                    ctx.emit.error(err);
                    resolve();
                }, { once: true });
            });
        },
    });

    assert.equal(job.status, 'failed');
    const errors = errorPayloads(job);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'timeout');
    assert.equal(errors[0].errorClass, 'timeout');
    assert.equal(errors[0].upstreamStatus, null);
    assert.equal(errors[0].message, 'Generation attempt timed out after 40ms');
    assert.equal(job.errorClass, 'timeout');
    assert.equal(job.attempts[0].errorClass, 'timeout');
});

test('late end after timeout becomes the same canonical timeout terminal exactly once', async () => {
    const requestId = `audit-timeout-late-end-${process.pid}-${Date.now()}`;
    const body = baseBody(requestId);
    body.luker_generation.timeout_ms = 35;
    const { job } = await runCase({
        body,
        dispatchImpl: async (ctx) => {
            await new Promise(resolve => {
                ctx.signal.addEventListener('abort', () => {
                    ctx.emit.end();
                    resolve();
                }, { once: true });
            });
        },
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.errorClass, 'timeout');
    const kinds = job.events.map(entry => entry?.data?.kind);
    assert.equal(kinds.filter(kind => kind === 'error').length, 1);
    assert.equal(kinds.filter(kind => kind === 'end').length, 0);
    const [wireError] = errorPayloads(job);
    assert.equal(wireError.code, 'timeout');
    assert.equal(wireError.errorClass, 'timeout');
    assert.equal(wireError.message, 'Generation attempt timed out after 35ms');
});

test('Claude-shaped 429 head+body+end audits as rate_limit while preserving frame contract', async () => {
    const requestId = `audit-claude-429-${process.pid}-${Date.now()}`;
    const errorBody = JSON.stringify({
        type: 'error',
        error: { type: 'rate_limit_error', message: ' Claude upstream rate limited ' },
    });
    const { job } = await runCase({
        body: baseBody(requestId),
        dispatchImpl: async (ctx) => {
            ctx.emit.head({ status: 429, headers: { 'content-type': 'application/json', 'retry-after': '2' } });
            ctx.emit.chunk(encoder.encode(errorBody));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'failed');
    const kinds = job.events.map(entry => entry?.data?.kind);
    assert.equal(kinds.filter(kind => kind === 'error').length, 0, 'provider frame contract stays head+body+end');
    assert.equal(kinds.filter(kind => kind === 'end').length, 1);
    assert.equal(job.attempts.length, 1);
    const attempt = job.attempts[0];
    assert.equal(attempt.upstreamStatus, 429);
    assert.equal(attempt.errorClass, 'rate_limit');
    assert.equal(attempt.retryable, true);
});

test('empty generated output fails the attempt instead of auditing success', async () => {
    const requestId = `audit-empty-output-${process.pid}-${Date.now()}`;
    const { job } = await runCase({
        body: baseBody(requestId),
        dispatchImpl: async (ctx) => {
            ctx.emit.head({ status: 200, headers: { 'content-type': 'text/event-stream' } });
            ctx.emit.chunk(encoder.encode('data: [DONE]\n\n'));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'failed');
    assert.equal(job.error, 'Generation produced no output.');
    assert.equal(job.attempts.length, 1);
    assert.equal(job.attempts[0].upstreamStatus, 200);
    assert.equal(job.attempts[0].errorClass, 'empty_output');
    assert.equal(job.attempts[0].retryable, true);
    assert.equal(job.attempts[0].chars, 0);
});

test('downstream failure after a successful upstream attempt does not rewrite the attempt as upstream failure', async () => {
    const requestId = `audit-downstream-failure-${process.pid}-${Date.now()}`;
    const body = { ...baseBody(requestId), stream: false };
    const { job } = await runCase({
        body,
        dispatchImpl: async (ctx) => {
            ctx.emit.head({ status: 200, headers: { 'content-type': 'application/json' } });
            ctx.emit.chunk(JSON.stringify({ choices: [{ message: { content: 'upstream ok' } }] }));
            ctx.emit.end();
        },
    });

    assert.equal(job.status, 'awaiting_ack');
    assert.equal(job.attempts[0].errorClass, null);
    failGenerationJob(job, 'simulated local persist failure', { upstreamStatus: null, errorClass: 'local_persist' });
    const after = getTaskByRequestId(requestId, HANDLE);
    assert.equal(after.status, 'failed');
    assert.equal(after.errorClass, 'local_persist');
    assert.equal(after.attempts[0].errorClass, null);
    assert.equal(after.attempts[0].retryable, false);
    assert.equal(after.attempts[0].upstreamStatus, 200);
});
