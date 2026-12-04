import test from 'node:test';
import assert from 'node:assert/strict';

import { read } from '../src/character-card-parser.js';
import { writeCardToPng } from '@utopinn/formats';

const PNG_1PX = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

test('reads a legacy PNG whose IEND chunk is missing only its CRC bytes', () => {
    const cardJson = JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name: 'TruncatedIend', description: 'legacy readable', extensions: {} },
    });
    const png = Buffer.from(writeCardToPng(new Uint8Array(PNG_1PX), cardJson));
    const missingIendCrc = png.subarray(0, png.length - 4);
    const parsed = JSON.parse(read(missingIendCrc));
    assert.equal(parsed.data.description, 'legacy readable');
});

test('keeps strict bounds and CRC validation for non-IEND chunks', () => {
    const cardJson = JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name: 'Strict', description: 'strict', extensions: {} },
    });
    const png = Buffer.from(writeCardToPng(new Uint8Array(PNG_1PX), cardJson));
    const corrupt = Buffer.from(png);
    corrupt[20] ^= 0xff;
    assert.throws(() => read(corrupt), /CRC values|ended prematurely/);
});
