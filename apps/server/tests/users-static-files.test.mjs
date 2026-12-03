import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { readCardFromPng, writeCardToPng } from '@utopinn/formats';
import { setConfigFilePath, reloadConfigCache } from '../src/util.js';

const PNG_1PX = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);
const WEBP_1X1 = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');

let server;
let base;
let root;
let previousDataRoot;

test.before(async () => {
    setConfigFilePath(path.resolve(import.meta.dirname, '../default/config.yaml'));
    reloadConfigCache();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'utopinn-static-files-'));
    const dataRoot = path.join(root, 'data');
    const userRoot = path.join(dataRoot, 'default-user');
    const characters = path.join(userRoot, 'characters');
    const avatars = path.join(userRoot, 'User Avatars');
    const shared = path.join(dataRoot, '_library', 'characters');
    fs.mkdirSync(characters, { recursive: true });
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(shared, { recursive: true });

    const cardJson = JSON.stringify({
        spec: 'chara_card_v2', spec_version: '2.0',
        data: { name: 'Static', description: 'static route', extensions: {} },
    });
    const cardPng = Buffer.from(writeCardToPng(new Uint8Array(PNG_1PX), cardJson));
    fs.writeFileSync(path.join(characters, 'card.png'), cardPng);
    fs.writeFileSync(path.join(shared, 'shared.png'), cardPng);
    fs.writeFileSync(path.join(characters, 'plain.webp'), WEBP_1X1);
    fs.writeFileSync(path.join(avatars, 'mobile.png'), PNG_1PX);

    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = dataRoot;
    const { router } = await import('../src/users.js');
    const directories = { root: userRoot, characters, avatars };
    const app = express();
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'u1', name: 'User' }, directories };
        next();
    });
    app.use(router);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
    server?.close();
    if (previousDataRoot === undefined) delete globalThis.DATA_ROOT;
    else globalThis.DATA_ROOT = previousDataRoot;
    fs.rmSync(root, { recursive: true, force: true });
});

async function fetchBytes(pathname) {
    const response = await fetch(`${base}${pathname}`);
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') };
}

test('canonical private PNG and WebP character files serve exact bytes', async () => {
    const png = await fetchBytes('/characters/card.png');
    assert.equal(png.status, 200);
    assert.equal(png.contentType, 'image/png');
    assert.deepEqual(png.bytes, fs.readFileSync(path.join(root, 'data', 'default-user', 'characters', 'card.png')));

    const webp = await fetchBytes('/characters/plain.webp');
    assert.equal(webp.status, 200);
    assert.equal(webp.contentType, 'image/webp');
    assert.deepEqual(webp.bytes, WEBP_1X1);
});

test('mobile avatar static route still serves exact bytes', async () => {
    const avatar = await fetchBytes('/User%20Avatars/mobile.png');
    assert.equal(avatar.status, 200);
    assert.equal(avatar.contentType, 'image/png');
    assert.deepEqual(avatar.bytes, PNG_1PX);
});

test('shared character fallback serves exact bytes', async () => {
    const shared = await fetchBytes('/characters/shared.png');
    assert.equal(shared.status, 200);
    assert.equal(shared.contentType, 'image/png');
    assert.deepEqual(shared.bytes, fs.readFileSync(path.join(root, 'data', '_library', 'characters', 'shared.png')));
});

test('display=1 strips card metadata without changing the canonical route', async () => {
    const display = await fetchBytes('/characters/card.png?display=1');
    assert.equal(display.status, 200);
    assert.equal(display.contentType, 'image/png');
    assert.ok(!display.bytes.includes(Buffer.from('chara')));
    assert.ok(!display.bytes.includes(Buffer.from('ccv3')));
    assert.throws(() => readCardFromPng(new Uint8Array(display.bytes)), /No PNG metadata/);

    const canonical = await fetchBytes('/characters/card.png');
    assert.equal(canonical.status, 200);
    assert.ok(canonical.bytes.includes(Buffer.from('chara')));
});
