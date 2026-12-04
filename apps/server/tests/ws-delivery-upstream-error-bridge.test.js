// SPDX-License-Identifier: AGPL-3.0-or-later

import { jest } from '@jest/globals';
import { runLukerDispatch } from '../src/luker-dispatch/runner.js';
import { dispatchOpenAICompatible } from '../src/luker-dispatch/providers/chat-completions/openai-compatible.js';
import { getTaskByRequestId } from '../src/endpoints/backends/luker-generation.js';
import { eventToFrame } from '../src/plugins/utopinn-delivery.js';
import { CHAT_COMPLETION_SOURCES } from '../src/constants.js';

class MockWebSocket {
    static instances = [];

    constructor(url, protocols) {
        this.url = url;
        this.protocols = protocols;
        this.readyState = 0;
        this.sent = [];
        MockWebSocket.instances.push(this);
        setTimeout(() => this._open(), 0);
    }

    _open() {
        this.readyState = 1;
        if (this.onopen) this.onopen();
    }

    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; if (this.onclose) this.onclose({ code: 1000 }); }
    _receive(msg) { if (this.onmessage) this.onmessage({ data: JSON.stringify(msg) }); }
}
MockWebSocket.OPEN = 1;
MockWebSocket.CLOSED = 3;

let sequence = 0;

beforeEach(() => {
    MockWebSocket.instances = [];
    global.WebSocket = MockWebSocket;
    global.location = { protocol: 'http:', host: 'localhost:8000' };
    global.window = { Response, Headers, DOMException };
});

function fakeRequest({ requestId, body, handle }) {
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
        setHeader(key, value) { state.headers[key.toLowerCase()] = value; },
        json(value) { state.body = value; state.ended = true; },
        send(value) { state.body = value; state.ended = true; },
    };
}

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

async function setupBridge() {
    const { createLukerDelivery, installFetchProxy } = await import('../public/scripts/ws-delivery.js');
    const delivery = createLukerDelivery();
    await delivery.connect(async () => 'test-ticket');
    const ws = MockWebSocket.instances[0];
    let capturedRequestId = '';
    const originalFetch = jest.fn(async (url, init) => {
        capturedRequestId = init?.headers?.['x-luker-request-id'] || '';
        return new Response('{}', {
            status: 200,
            headers: {
                'content-type': 'application/json',
                'x-luker-generation-id': capturedRequestId,
                'x-luker-server-persisted': '0',
            },
        });
    });
    const dispose = installFetchProxy(delivery, { originalFetch });
    return {
        delivery,
        ws,
        originalFetch,
        dispose,
        getRequestId: () => capturedRequestId,
    };
}

async function runModerationFailure(requestId, handle) {
    const upstreamBody = JSON.stringify({
        error: {
            message: 'The input requires moderation before it can be processed.',
            type: 'moderation_blocked',
            metadata: {
                reasons: ['self-harm'],
                flagged_input: 'provider-flagged excerpt',
            },
            api_key: 'provider-secret-key',
            prompt: 'BRIDGE_SECRET_PROMPT_MUST_NOT_SURFACE',
        },
    });
    const req = fakeRequest({
        requestId,
        handle,
        body: {
            chat_completion_source: CHAT_COMPLETION_SOURCES.OPENAI,
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'browser bridge moderation fixture' }],
            stream: false,
            max_tokens: 32,
        },
    });
    const res = fakeResponse();
    const upstreamFetch = jest.fn(async () => new Response(upstreamBody, {
        status: 403,
        statusText: 'Forbidden',
        headers: { 'content-type': 'application/json' },
    }));
    const select = () => async (ctx) => dispatchOpenAICompatible({
        ...ctx,
        fetch: upstreamFetch,
        secrets: { read: jest.fn(() => 'provider-secret-key') },
    });

    await runLukerDispatch(req, res, { endpoint: 'chat-completions', select });
    const job = await waitForTerminalJob(requestId, handle);
    return { job, upstreamFetch };
}

function replayJobFrames(ws, requestId, job) {
    for (const entry of job.events) {
        const frame = eventToFrame(requestId, entry);
        if (frame) ws._receive(frame);
    }
}

describe('browser fetch bridge upstream HTTP errors', () => {
    test.each([
        '/api/utopinn/generate',
        '/api/backends/chat-completions/generate',
    ])('%s: 403 moderation error keeps status and exposes readable JSON while job stays failed', async (url) => {
        sequence += 1;
        const handle = `bridge-alice-${sequence}`;
        const bridge = await setupBridge();
        try {
            const responsePromise = window.fetch(url, {
                method: 'POST',
                headers: {},
                body: JSON.stringify({ stream: false, messages: [{ role: 'user', content: 'browser bridge moderation fixture' }] }),
            });
            await new Promise(resolve => setImmediate(resolve));
            const requestId = bridge.getRequestId();
            expect(requestId).toBeTruthy();

            const { job } = await runModerationFailure(requestId, handle);
            expect(job.status).toBe('failed');
            replayJobFrames(bridge.ws, requestId, job);

            const response = await responsePromise;
            expect(response.status).toBe(403);
            expect(response.headers.get('content-type')).toContain('application/json');
            const clone = response.clone();
            const text = await response.text();
            const parsed = await clone.json();
            expect(text).toContain('requires moderation');
            expect(parsed.error.message).toContain('requires moderation');
            expect(parsed.error.metadata.reasons).toEqual(['self-harm']);
            expect(text).not.toContain('provider-secret-key');
            expect(text).not.toContain('BRIDGE_SECRET_PROMPT_MUST_NOT_SURFACE');

            const kinds = job.events.map(entry => entry?.data?.kind);
            expect(kinds).toEqual(['head', 'error']);
            expect(kinds).not.toContain('end');
        } finally {
            bridge.dispose();
            bridge.delivery.close();
        }
    });

    test('non-JSON upstream error text is wrapped as a bounded redacted JSON error envelope', async () => {
        const bridge = await setupBridge();
        try {
            const responsePromise = window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST',
                headers: {},
                body: '{}',
            });
            await new Promise(resolve => setImmediate(resolve));
            const requestId = bridge.getRequestId();
            bridge.ws._receive({ type: 'head', request_id: requestId, seq: 1, status: 403, headers: { 'content-type': 'text/plain' } });
            bridge.ws._receive({
                type: 'error',
                request_id: requestId,
                seq: 2,
                code: 'upstream_error',
                message: 'upstream rejected the request',
                upstreamStatus: 403,
                errorClass: 'auth',
                bodySnippet: 'upstream rejected key=provider-secret-key Authorization: Bearer abcdef1234567890',
            });
            const response = await responsePromise;
            expect(response.status).toBe(403);
            expect(response.headers.get('content-type')).toContain('application/json');
            const parsed = await response.json();
            expect(parsed.error.message).toContain('upstream rejected');
            expect(JSON.stringify(parsed)).not.toContain('provider-secret-key');
            expect(JSON.stringify(parsed)).not.toContain('abcdef1234567890');
        } finally {
            bridge.dispose();
            bridge.delivery.close();
        }
    });

    test('2xx head followed by a terminal error still rejects body reads', async () => {
        const bridge = await setupBridge();
        try {
            const responsePromise = window.fetch('/api/utopinn/generate', {
                method: 'POST',
                headers: {},
                body: '{}',
            });
            await new Promise(resolve => setImmediate(resolve));
            const requestId = bridge.getRequestId();
            bridge.ws._receive({ type: 'head', request_id: requestId, seq: 1, status: 200, headers: { 'content-type': 'text/event-stream' } });
            const response = await responsePromise;
            expect(response.status).toBe(200);
            bridge.ws._receive({ type: 'chunk', request_id: requestId, seq: 2, data: 'aGVsbG8=' });
            bridge.ws._receive({ type: 'error', request_id: requestId, seq: 3, code: 'network_error', message: 'midstream lost' });
            await expect(response.text()).rejects.toThrow(/midstream lost/);
        } finally {
            bridge.dispose();
            bridge.delivery.close();
        }
    });
});
