import { jest } from '@jest/globals';
import { runLukerDispatch } from '../../src/luker-dispatch/runner.js';
import { dispatchOpenAICompatible } from '../../src/luker-dispatch/providers/chat-completions/openai-compatible.js';
import { dispatchMakerSuite } from '../../src/luker-dispatch/providers/chat-completions/makersuite.js';
import { getTaskByRequestId } from '../../src/endpoints/backends/luker-generation.js';
import { CHAT_COMPLETION_SOURCES } from '../../src/constants.js';

let sequence = 0;

function fakeRequest({ requestId, body = {}, handle }) {
    return {
        headers: { 'x-luker-request-id': requestId },
        body,
        user: { profile: { handle }, directories: {} },
    };
}

function fakeResponse() {
    const state = { statusCode: 200, headers: {}, body: null, ended: false };
    return {
        state,
        status(code) { state.statusCode = code; return this; },
        setHeader(k, v) { state.headers[k.toLowerCase()] = v; },
        json(obj) { state.body = obj; state.ended = true; },
        send(obj) { state.body = obj; state.ended = true; },
    };
}

const PROVIDERS = [
    {
        label: 'OpenAI-compatible',
        dispatch: dispatchOpenAICompatible,
        body: { chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI },
    },
    {
        label: 'Gemini native',
        dispatch: dispatchMakerSuite,
        body: { chat_completion_source: 'makersuite' },
    },
];

async function waitForTerminalJob(requestId, handle) {
    for (let i = 0; i < 80; i++) {
        const job = getTaskByRequestId(requestId, handle);
        if (job && ['failed', 'awaiting_ack', 'completed', 'cancelled'].includes(job.status)) {
            return job;
        }
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    return getTaskByRequestId(requestId, handle);
}

async function runProviderCase(provider, { stream, fetchImpl, extraBody = {} }) {
    sequence += 1;
    const requestId = `upstream-error-${sequence}`;
    const handle = `upstream-error-alice-${sequence}`;
    const req = fakeRequest({
        requestId,
        handle,
        body: {
            ...provider.body,
            model: provider.label === 'Gemini native' ? 'gemini-2.5-flash' : 'gpt-4o',
            messages: [{ role: 'user', content: 'mock upstream failure' }],
            stream,
            max_tokens: 32,
            ...extraBody,
        },
    });
    const res = fakeResponse();
    const mockFetch = jest.fn(fetchImpl);
    const select = () => async (ctx) => provider.dispatch({
        ...ctx,
        fetch: mockFetch,
        secrets: { read: jest.fn(() => 'provider-secret-key') },
    });

    await runLukerDispatch(req, res, { endpoint: 'test', select });
    const job = await waitForTerminalJob(requestId, handle);
    return { req, res, job, mockFetch, requestId, handle };
}

function eventPayloads(job, kind) {
    return job.events.filter(entry => entry?.data?.kind === kind).map(entry => entry.data.data);
}

describe('upstream error semantics end-to-end through runner/job events', () => {
    const statusCases = [
        [429, 'rate_limit'],
        [500, 'server_error'],
        [401, 'auth'],
        [403, 'auth'],
        [404, 'not_found'],
        [400, 'invalid_request'],
    ];

    for (const provider of PROVIDERS) {
        for (const stream of [false, true]) {
            for (const [status, errorClass] of statusCases) {
                test(`${provider.label} ${stream ? 'stream' : 'non-stream'} ${status}: head first, structured error, no body chunks/end, job failed`, async () => {
                    const bodyText = `{"error":{"message":"upstream case ${status}"}}`;
                    const { job } = await runProviderCase(provider, {
                        stream,
                        fetchImpl: async () => new Response(bodyText, {
                            status,
                            headers: {
                                'content-type': 'application/json',
                                'retry-after': '17',
                                'x-ratelimit-remaining': '0',
                            },
                        }),
                    });

                    expect(job).not.toBeNull();
                    expect(job.status).toBe('failed');
                    expect(job.upstreamStatus).toBe(status);
                    expect(job.errorClass).toBe(errorClass);
                    expect(job.error).not.toBe('Generation produced no output.');

                    const kinds = job.events.map(entry => entry?.data?.kind);
                    expect(kinds[0]).toBe('head');
                    expect(kinds).not.toContain('chunk');
                    expect(kinds).not.toContain('end');
                    expect(kinds.filter(kind => kind === 'error')).toHaveLength(1);

                    const [head] = eventPayloads(job, 'head');
                    expect(head.status).toBe(status);
                    expect(head.headers['retry-after']).toBe('17');
                    expect(head.headers['x-ratelimit-remaining']).toBe('0');

                    const [error] = eventPayloads(job, 'error');
                    expect(error).toMatchObject({
                        code: 'upstream_error',
                        upstreamStatus: status,
                        errorClass,
                    });
                    expect(error.message).toContain(`upstream case ${status}`);
                    expect(error.bodySnippet).toContain(`upstream case ${status}`);
                });
            }
        }
    }

    const transportCases = [
        ['network failure', () => new TypeError('fetch failed'), 'network', 'network_error'],
        ['abort', () => {
            const err = new Error('The user aborted a request.');
            err.name = 'AbortError';
            return err;
        }, 'aborted', 'aborted'],
    ];

    for (const provider of PROVIDERS) {
        for (const stream of [false, true]) {
            for (const [label, makeError, errorClass, code] of transportCases) {
                test(`${provider.label} ${stream ? 'stream' : 'non-stream'} ${label}: classified error and job failed without overwriting it as empty output`, async () => {
                    const { job } = await runProviderCase(provider, {
                        stream,
                        fetchImpl: async () => { throw makeError(); },
                    });

                    expect(job).not.toBeNull();
                    expect(job.status).toBe('failed');
                    expect(job.upstreamStatus).toBeNull();
                    expect(job.errorClass).toBe(errorClass);
                    expect(job.error).not.toBe('Generation produced no output.');

                    const kinds = job.events.map(entry => entry?.data?.kind);
                    expect(kinds).not.toContain('head');
                    expect(kinds).not.toContain('chunk');
                    expect(kinds).not.toContain('end');
                    expect(kinds.filter(kind => kind === 'error')).toHaveLength(1);

                    const [error] = eventPayloads(job, 'error');
                    expect(error.code).toBe(code);
                    expect(error.upstreamStatus).toBeNull();
                    expect(error.errorClass).toBe(errorClass);
                });
            }
        }
    }

    test('runner preserves structured upstream status/errorClass when dispatch throws instead of emitting', async () => {
        sequence += 1;
        const requestId = `upstream-throw-${sequence}`;
        const handle = `upstream-throw-alice-${sequence}`;
        const req = fakeRequest({ requestId, handle, body: { stream: true } });
        const res = fakeResponse();
        const thrown = new Error('upstream exploded');
        thrown.upstreamStatus = 429;
        thrown.errorClass = 'rate_limit';
        const select = () => async (ctx) => {
            ctx.inspection.start();
            throw thrown;
        };

        await runLukerDispatch(req, res, { endpoint: 'test', select });
        const job = await waitForTerminalJob(requestId, handle);
        expect(job.status).toBe('failed');
        expect(job.upstreamStatus).toBe(429);
        expect(job.errorClass).toBe('rate_limit');
        expect(job.error).toContain('upstream exploded');

        const [error] = eventPayloads(job, 'error');
        expect(error).toMatchObject({ upstreamStatus: 429, errorClass: 'rate_limit' });

        const { getBufferForHandle } = await import('../../src/request-inspector.js');
        const entry = getBufferForHandle(handle).find(item => item.id === req.__inspectorId);
        expect(entry).toBeDefined();
        expect(entry.httpStatus).toBe(429);
    });

    test('OpenAI-compatible fetch AbortError after attempt timeout is canonical timeout before the wire terminal', async () => {
        const timeoutMs = 30;
        const { job } = await runProviderCase(PROVIDERS[0], {
            stream: true,
            extraBody: {
                luker_generation: {
                    timeout_ms: timeoutMs,
                    persist_target: { kind: 'none' },
                },
            },
            fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
                init.signal?.addEventListener?.('abort', () => {
                    const err = new Error('The user aborted a request.');
                    err.name = 'AbortError';
                    reject(err);
                }, { once: true });
            }),
        });

        expect(job.status).toBe('failed');
        expect(job.errorClass).toBe('timeout');
        const errors = eventPayloads(job, 'error');
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({
            code: 'timeout',
            errorClass: 'timeout',
            upstreamStatus: null,
            message: `Generation attempt timed out after ${timeoutMs}ms`,
        });
        expect(job.attempts).toHaveLength(1);
        expect(job.attempts[0]).toMatchObject({
            errorClass: 'timeout',
            retryable: true,
            upstreamStatus: null,
        });
    });
});
