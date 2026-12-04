import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { read } from '../src/character-card-parser.js';
import { parsePngChunks, writeCardToPng } from '@utopinn/formats';
import { diskCache, readCharacterData, writeCharacterData } from '../src/endpoints/characters.js';

const seedPath = fileURLToPath(new URL('../default/content/default_我没想当掌门啊.png', import.meta.url));

describe('character card cache storage identity', () => {

    test('uncropped PNG input keeps pixel chunks byte-for-byte while replacing card metadata', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luker-character-lossless-'));
        const characters = path.join(root, 'characters');
        fs.mkdirSync(characters, { recursive: true });
        const inputPath = path.join(characters, 'Lossless.png');
        const originalPng = Buffer.from(writeCardToPng(new Uint8Array(fs.readFileSync(seedPath)), JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Lossless', description: 'before', extensions: {} },
        })));
        fs.writeFileSync(inputPath, originalPng);
        const request = {
            user: {
                directories: { characters },
                profile: { handle: 'cache-test' },
            },
        };
        const next = JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'Lossless', description: 'after', extensions: {} },
        });

        try {
            assert.equal(await writeCharacterData(inputPath, next, 'Lossless', request, undefined, { normalize: false }), true);
            const outputPath = path.join(characters, 'Lossless.png');
            const idatBytes = (png) => parsePngChunks(new Uint8Array(png))
                .filter((chunk) => chunk.name === 'IDAT')
                .map((chunk) => Buffer.from(chunk.data).toString('base64'));
            assert.deepEqual(idatBytes(fs.readFileSync(outputPath)), idatBytes(originalPng));
            const written = JSON.parse(read(fs.readFileSync(outputPath)));
            assert.equal(written.data.description, 'after');
        } finally {
            diskCache.dispose();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('caches the preferred PNG payload rather than the pre-write string', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luker-character-cache-'));
        const characters = path.join(root, 'characters');
        fs.mkdirSync(characters, { recursive: true });
        const inputPath = path.join(characters, 'Input.png');
        fs.copyFileSync(seedPath, inputPath);
        const raw = JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name: 'Cache Identity',
                description: 'kept',
                extensions: { example: { enabled: true } },
            },
        });
        const request = {
            user: {
                directories: { characters },
                profile: { handle: 'cache-test' },
            },
        };

        try {
            assert.equal(await writeCharacterData(inputPath, raw, 'CacheIdentity', request), true);
            const outputPath = path.join(characters, 'CacheIdentity.png');
            const preferred = read(fs.readFileSync(outputPath));
            const warm = await readCharacterData(outputPath);
            assert.equal(warm, preferred);
            assert.notEqual(warm, raw);
        } finally {
            diskCache.dispose();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
