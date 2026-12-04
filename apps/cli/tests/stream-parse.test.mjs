// CLI parseSSEDelta/streamJob contract — exercised against the real function
// bodies in utopinn-cli.mjs so Web/API-client and CLI stream parsing cannot drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../utopinn-cli.mjs', import.meta.url), 'utf8');
const start = src.indexOf('/** Gemini native SSE');
const end = src.indexOf('\nasync function wsTicket', start);
assert.notEqual(start, -1, 'parseGeminiNativeDelta marker missing');
assert.notEqual(end, -1, 'parseSSEDelta tail marker missing');
const streamStart = src.indexOf('async function streamJob(');
const streamEnd = src.indexOf('\nasync function pollStatus', streamStart);
assert.notEqual(streamStart, -1, 'streamJob marker missing');
assert.notEqual(streamEnd, -1, 'streamJob tail marker missing');
const parseSource = src.slice(start, end);
const streamJobSource = src.slice(streamStart, streamEnd);
const sandbox = {};
vm.runInNewContext(`${parseSource}\nthis.parseSSEDelta = parseSSEDelta;`, sandbox);
const parseSSEDelta = sandbox.parseSSEDelta;
assert.equal(typeof parseSSEDelta, 'function');
// vm realm objects fail deepStrictEqual on prototype identity; compare plain JSON copies.
const plain = (v) => JSON.parse(JSON.stringify(v));

test('CLI parseSSEDelta: Gemini native text/thought parts and DONE', () => {
    assert.deepEqual(
        plain(parseSSEDelta('data: {"candidates":[{"content":{"parts":[{"text":"he"}]}}]}')),
        { delta: 'he', reasoning: '' });
    assert.deepEqual(
        plain(parseSSEDelta('data: {"candidates":[{"content":{"parts":[{"text":"he"},{"text":"inner","thought":true},{"text":"llo"}]}}]}')),
        { delta: 'hello', reasoning: 'inner' });
    assert.deepEqual(
        plain(parseSSEDelta('data: {"candidates":[{"content":{"parts":[{"thinking":"summary"}]}}]}')),
        { delta: '', reasoning: 'summary' });
    assert.deepEqual(plain(parseSSEDelta('data: [DONE]')), { done: true });
    assert.equal(plain(parseSSEDelta('data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"totalTokenCount":3}}')), null);
});

test('CLI parseSSEDelta: existing OpenAI/textgen shapes stay intact', () => {
    assert.deepEqual(
        plain(parseSSEDelta('data: {"choices":[{"delta":{"content":"hi","reasoning_content":"think"}}]}')),
        { delta: 'hi', reasoning: 'think' });
    assert.deepEqual(plain(parseSSEDelta('data: {"token":"字"}')), { delta: '字' });
    assert.deepEqual(plain(parseSSEDelta('data: {"results":[{"text":"done"}]}')), { delta: 'done' });
});

function fakeWebSocketClass(frames) {
    const instances = [];
    class FakeWebSocket {
        static CLOSED = 3;
        constructor(url, protocols) {
            this.readyState = 0;
            this.url = url;
            this.protocols = protocols;
            this.sent = [];
            instances.push(this);
            setTimeout(() => {
                this.readyState = 1;
                this.onopen?.({});
                queueMicrotask(() => {
                    for (const frame of frames) {
                        if (this.readyState !== 1) break;
                        this.onmessage?.({ data: JSON.stringify(frame) });
                    }
                });
            }, 0);
        }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
    }
    return { FakeWebSocket, instances };
}

function extractStreamJob(FakeWebSocket) {
    const context = {
        Buffer,
        TextDecoder,
        WebSocket: FakeWebSocket,
        flags: { wait: 5_000 },
        warn: () => {},
        sleep: () => Promise.resolve(),
        wsTicket: async () => 'ticket',
        SERVER: 'http://server',
        setTimeout,
        clearTimeout,
    };
    vm.runInNewContext(`${parseSource}\n${streamJobSource}\nthis.streamJob = streamJob;`, context);
    assert.equal(typeof context.streamJob, 'function');
    return context.streamJob;
}

function splitSseAfterFirstUtf8Byte(sse, char = '你') {
    const bytes = Buffer.from(sse, 'utf8');
    const charBytes = Buffer.from(char, 'utf8');
    const at = bytes.indexOf(charBytes);
    assert.notEqual(at, -1, 'test fixture must contain the target character');
    const split = at + 1;
    return [bytes.subarray(0, split), bytes.subarray(split)];
}

async function runCliStreamJob(jobId, frames, callbacks = {}) {
    const { FakeWebSocket, instances } = fakeWebSocketClass(frames);
    const streamJob = extractStreamJob(FakeWebSocket);
    const result = await streamJob(jobId, { waitMs: 5_000, ...callbacks });
    return { result, instances };
}

test('CLI streamJob: UTF-8 character split across WS byte chunks decodes without replacement', async () => {
    const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '你好' }] } }] })}\n\n`;
    const [first, second] = splitSseAfterFirstUtf8Byte(sse);
    const frames = [
        { type: 'chunk', request_id: 'jutf8', seq: 1, data: first.toString('base64') },
        { type: 'chunk', request_id: 'jutf8', seq: 2, data: second.toString('base64') },
        { type: 'end', request_id: 'jutf8', seq: 3 },
    ];
    const deltas = [];
    const { result } = await runCliStreamJob('jutf8', frames, { onDelta: (d) => deltas.push(d) });
    assert.equal(result.streamed, '你好');
    assert.deepEqual(deltas, ['你好']);
    assert.equal((result.streamed.match(/\uFFFD/g) ?? []).length, 0);
    assert.equal(result.error, null);
});

test('CLI streamJob: UTF-8 split inside Gemini reasoning survives byte chunking', async () => {
    const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '你好', thought: true }] } }] })}\n\n`;
    const [first, second] = splitSseAfterFirstUtf8Byte(sse);
    const frames = [
        { type: 'chunk', request_id: 'jreason', seq: 1, data: first.toString('base64') },
        { type: 'chunk', request_id: 'jreason', seq: 2, data: second.toString('base64') },
        { type: 'end', request_id: 'jreason', seq: 3 },
    ];
    const thoughts = [];
    const { result } = await runCliStreamJob('jreason', frames, { onReasoning: (d) => thoughts.push(d) });
    assert.equal(result.reasoned, '你好');
    assert.deepEqual(thoughts, ['你好']);
    assert.equal((result.reasoned.match(/\uFFFD/g) ?? []).length, 0);
    assert.equal(result.streamed, '');
});

test('CLI streamJob: decoder drain precedes SSE flush-tail without trailing newline', async () => {
    const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'tail-你好' }] } }] })}`;
    const [first, second] = splitSseAfterFirstUtf8Byte(sse);
    const frames = [
        { type: 'chunk', request_id: 'jtail', seq: 1, data: first.toString('base64') },
        { type: 'chunk', request_id: 'jtail', seq: 2, data: second.toString('base64') },
        { type: 'end', request_id: 'jtail', seq: 3 },
    ];
    const { result } = await runCliStreamJob('jtail', frames);
    assert.equal(result.streamed, 'tail-你好');
    assert.equal((result.streamed.match(/\uFFFD/g) ?? []).length, 0);
});
