// CLI parseSSEDelta contract — exercised against the real function body in
// utopinn-cli.mjs so Web/API-client and CLI stream parsing cannot drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../utopinn-cli.mjs', import.meta.url), 'utf8');
const start = src.indexOf('/** Gemini native SSE');
const end = src.indexOf('\nasync function wsTicket', start);
assert.notEqual(start, -1, 'parseGeminiNativeDelta marker missing');
assert.notEqual(end, -1, 'parseSSEDelta tail marker missing');
const sandbox = {};
vm.runInNewContext(`${src.slice(start, end)}\nthis.parseSSEDelta = parseSSEDelta;`, sandbox);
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
