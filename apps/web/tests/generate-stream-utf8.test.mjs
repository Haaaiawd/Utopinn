import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GenerateStreamDecoder } from '../src/api/generate-stream.ts';

const encoder = new TextEncoder();

function b64(bytes) {
    return Buffer.from(bytes).toString('base64');
}

function openAiFrame(content) {
    return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
}

function collect(chunks) {
    const decoder = new GenerateStreamDecoder();
    const deltas = chunks.map((chunk) => decoder.push(b64(chunk)));
    deltas.push(decoder.finish());
    return { deltas, text: deltas.join('') };
}

test('Chinese and emoji survive splits at every byte boundary of the SSE wire bytes', () => {
    const expected = '中文🙂';
    const wire = encoder.encode(openAiFrame(expected) + 'data: [DONE]\n\n');

    for (let cut = 1; cut < wire.length; cut++) {
        const { text } = collect([wire.slice(0, cut), wire.slice(cut)]);
        assert.equal(text, expected, `byte split at ${cut}`);
        assert.equal(text.includes('\uFFFD'), false, `U+FFFD at byte split ${cut}`);
    }
});

test('multi-byte characters survive multi-chunk splits at each internal byte boundary', () => {
    for (const char of ['中', '🙂']) {
        const charBytes = encoder.encode(char);
        for (let offset = 1; offset < charBytes.length; offset++) {
            const prefix = `data: {"choices":[{"delta":{"content":"`;
            const suffix = `"}}]}\n\n`;
            const wire = encoder.encode(prefix + char + suffix);
            const cut = encoder.encode(prefix).length + offset;
            const chunks = [wire.slice(0, cut), wire.slice(cut)];
            const { text } = collect(chunks);
            assert.equal(text, char, `${char} split ${offset}/${charBytes.length}`);
            assert.equal(text.includes('\uFFFD'), false);
        }
    }
});

test('one chunk can contain several complete SSE frames without duplication or loss', () => {
    const pieces = ['第一段', 'second 🙂', '末段'];
    const wire = encoder.encode(pieces.map(openAiFrame).join('') + 'data: [DONE]\n\n');
    const { deltas, text } = collect([wire]);

    assert.equal(text, pieces.join(''));
    assert.deepEqual(deltas, [pieces.join(''), '']);
    assert.equal(text.includes('\uFFFD'), false);
});

test('finish parses a trailing data line that has no terminating newline', () => {
    const first = encoder.encode(openAiFrame('前置'));
    const tail = encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '尾部🙂' } }] })}`);
    const decoder = new GenerateStreamDecoder();
    const deltas = [
        decoder.push(b64(first)),
        decoder.push(b64(tail)),
        decoder.finish(),
    ];

    assert.deepEqual(deltas, ['前置', '', '尾部🙂']);
    assert.equal(deltas.join(''), '前置尾部🙂');
    assert.equal(deltas.join('').includes('\uFFFD'), false);
});
