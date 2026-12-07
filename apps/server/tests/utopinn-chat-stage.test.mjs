/**
 * chat_metadata.stage 持久化与列表投影(node:test 集成)。
 * 真 FsEngine + 真 express + 真 HTTP;覆盖:
 *   - 四个合法 stage 创建写入与列表读取
 *   - 非法/缺失值回落 chat(新建受控落盘;旧文件只投影不改写)
 *   - POST messages「缺失即建」同契约
 *   - 列表摘要缓存:未变会话刷新不重复 repo.getInfo 全量读
 * 跑法:node --test tests/utopinn-chat-stage.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';

import { getChatRepo, initStorage } from '../src/storage/index.js';
import { getConfigFilePath, reloadConfigCache, setConfigFilePath } from '../src/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HANDLE = 'u1';
const USER_DIRS = Object.freeze({
    root: '',
    thumbnails: 'thumbnails',
    thumbnailsBg: 'thumbnails/bg',
    thumbnailsAvatar: 'thumbnails/avatar',
    thumbnailsPersona: 'thumbnails/persona',
    worlds: 'worlds',
    user: 'user',
    avatars: 'User Avatars',
    userImages: 'user/images',
    groups: 'groups',
    groupChats: 'group chats',
    chats: 'chats',
    characters: 'characters',
    backgrounds: 'backgrounds',
    novelAI_Settings: 'NovelAI Settings',
    koboldAI_Settings: 'KoboldAI Settings',
    openAI_Settings: 'OpenAI Settings',
    textGen_Settings: 'TextGen Settings',
    themes: 'themes',
    movingUI: 'movingUI',
    extensions: 'extensions',
    instruct: 'instruct',
    context: 'context',
    quickreplies: 'QuickReplies',
    assets: 'assets',
    comfyWorkflows: 'user/workflows',
    files: 'user/files',
    vectors: 'vectors',
    backups: 'backups',
    sysprompt: 'sysprompt',
    reasoning: 'reasoning',
    cardApps: 'card-apps',
});

let ROOT;
let dirs;
let server;
let BASE;

async function api(pathname, { method = 'GET', body } = {}) {
    const res = await fetch(`${BASE}${pathname}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

const chatUrl = (charDir, chatName) =>
    `/api/utopinn/characters/${encodeURIComponent(charDir)}/chats/${encodeURIComponent(chatName)}`;
const listUrl = (charDir) => `/api/utopinn/characters/${encodeURIComponent(charDir)}/chats`;

function readHeader(charDir, chatName) {
    const file = path.join(dirs.chats, charDir, `${chatName}.jsonl`);
    const first = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)[0];
    return JSON.parse(first);
}

async function listItems(charDir) {
    const res = await api(listUrl(charDir));
    assert.equal(res.status, 200);
    return res.body.items;
}

test.before(async () => {
    if (!getConfigFilePath()) {
        setConfigFilePath(path.resolve(__dirname, '../default/config.yaml'));
    }
    reloadConfigCache();
    process.env.LUKER_PERFORMANCE_USEDISKCACHE = 'false';
    process.env.LUKER_PERFORMANCE_USE_DISK_CACHE = 'false';

    const { apply: applyUtopinnLibrary } = await import('../src/plugins/utopinn-library.js');
    const utopinnLibraryRouter = express.Router();
    const ws = {
        register: (spec) => {
            utopinnLibraryRouter[String(spec.method || 'GET').toLowerCase()](spec.path, spec.handler);
            return () => {};
        },
    };
    applyUtopinnLibrary({ webServer: ws, effect: (fn) => (typeof fn === 'function' ? fn() : undefined) });

    ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'utopinn-stage-'));
    dirs = {};
    for (const [key, rel] of Object.entries(USER_DIRS)) dirs[key] = path.join(ROOT, rel);
    fs.mkdirSync(dirs.characters, { recursive: true });
    fs.mkdirSync(dirs.chats, { recursive: true });
    await initStorage({ mode: 'fs', directoriesByHandle: () => dirs });

    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
        request.user = { profile: { handle: HANDLE, name: 'User' }, directories: dirs };
        next();
    });
    app.use(utopinnLibraryRouter);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    BASE = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
    server?.close();
    if (ROOT) fs.rmSync(ROOT, { recursive: true, force: true });
});

test('PUT create persists all four legal stage values and list projects them', async () => {
    const stages = ['chat', 'novel', 'messenger', 'theater'];
    for (const stage of stages) {
        const name = `legal-${stage}`;
        const res = await api(chatUrl('StageCard', name), {
            method: 'PUT',
            body: { header: { chat_metadata: { stage } } },
        });
        assert.equal(res.status, 201, `${stage} create failed`);
        assert.equal(readHeader('StageCard', name).chat_metadata.stage, stage);
    }

    const items = await listItems('StageCard');
    for (const stage of stages) {
        const item = items.find((x) => x.name === `legal-${stage}`);
        assert.ok(item, `missing list item for ${stage}`);
        assert.equal(item.stage, stage);
        assert.equal(item.chatMetadata.stage, stage);
    }
});

test('PUT create normalizes invalid or missing stage to chat in the new header', async () => {
    const cases = [
        ['bogus', 'bogus'],
        ['empty', ''],
        ['number', 7],
        ['null', null],
    ];
    for (const [name, value] of cases) {
        const res = await api(chatUrl('StageCard', `invalid-${name}`), {
            method: 'PUT',
            body: { header: { chat_metadata: { stage: value } } },
        });
        assert.equal(res.status, 201, `${name} create failed`);
        assert.equal(readHeader('StageCard', `invalid-${name}`).chat_metadata.stage, 'chat');
    }

    const missing = await api(chatUrl('StageCard', 'missing-stage'), {
        method: 'PUT',
        body: { header: { chat_metadata: { note: 'kept' } } },
    });
    assert.equal(missing.status, 201);
    const header = readHeader('StageCard', 'missing-stage');
    assert.equal(header.chat_metadata.stage, 'chat');
    assert.equal(header.chat_metadata.note, 'kept');

    const items = await listItems('StageCard');
    for (const name of [...cases.map(([n]) => `invalid-${n}`), 'missing-stage']) {
        assert.equal(items.find((x) => x.name === name)?.stage, 'chat', `${name} should project chat`);
    }
});

test('legacy headers without stage and legacy invalid stage project chat without rewriting files', async () => {
    const charDir = 'LegacyCard';
    const dir = path.join(dirs.chats, charDir);
    fs.mkdirSync(dir, { recursive: true });
    const legacyHeader = {
        user_name: 'User', character_name: charDir, create_date: 1,
        chat_metadata: { note: 'old' },
    };
    const invalidHeader = {
        user_name: 'User', character_name: charDir, create_date: 1,
        chat_metadata: { stage: 'evil-stage', note: 'old-invalid' },
    };
    for (const [name, header] of [['old-no-stage', legacyHeader], ['old-invalid-stage', invalidHeader]]) {
        const file = path.join(dir, `${name}.jsonl`);
        const raw = `${JSON.stringify(header)}\n${JSON.stringify({ name: charDir, is_user: false, mes: 'old floor', send_date: 1 })}\n`;
        fs.writeFileSync(file, raw);
    }

    const beforeMissing = fs.readFileSync(path.join(dir, 'old-no-stage.jsonl'), 'utf8');
    const beforeInvalid = fs.readFileSync(path.join(dir, 'old-invalid-stage.jsonl'), 'utf8');
    const items = await listItems(charDir);
    for (const name of ['old-no-stage', 'old-invalid-stage']) {
        const item = items.find((x) => x.name === name);
        assert.ok(item, `missing ${name}`);
        assert.equal(item.stage, 'chat');
        assert.equal(item.chatMetadata.stage, 'chat');
    }
    assert.equal(fs.readFileSync(path.join(dir, 'old-no-stage.jsonl'), 'utf8'), beforeMissing, 'missing-stage legacy file must not be rewritten');
    assert.equal(fs.readFileSync(path.join(dir, 'old-invalid-stage.jsonl'), 'utf8'), beforeInvalid, 'invalid-stage legacy file must not be rewritten');
});

test('POST messages missing-create accepts chat_metadata.stage through the same controlled write path', async () => {
    const message = { name: 'User', is_user: true, is_system: false, mes: 'hello', send_date: new Date().toISOString(), extra: {} };
    const res = await api(`${chatUrl('StageCard', 'post-create-theater')}/messages`, {
        method: 'POST',
        body: { chat_metadata: { stage: 'theater' }, message },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.created, true);
    assert.equal(readHeader('StageCard', 'post-create-theater').chat_metadata.stage, 'theater');

    const invalid = await api(`${chatUrl('StageCard', 'post-create-invalid')}/messages`, {
        method: 'POST',
        body: { chat_metadata: { stage: 'messenger-plus' }, message },
    });
    assert.equal(invalid.status, 200);
    assert.equal(readHeader('StageCard', 'post-create-invalid').chat_metadata.stage, 'chat');
});

test('chat list info cache avoids rereading unchanged large chats and invalidates only updated entries', async () => {
    const charDir = 'CacheCard';
    for (const name of ['cache-a', 'cache-b']) {
        const res = await api(chatUrl(charDir, name), { method: 'PUT', body: {} });
        assert.equal(res.status, 201);
    }

    const repo = getChatRepo();
    const originalGetInfo = repo.getInfo;
    let calls = 0;
    repo.getInfo = async function (...args) {
        if (args[1] === charDir) calls += 1;
        return originalGetInfo.apply(this, args);
    };

    try {
        calls = 0;
        await listItems(charDir);
        assert.equal(calls, 2, 'first list must hydrate both summaries');

        calls = 0;
        await listItems(charDir);
        assert.equal(calls, 0, 'second list must reuse cached summaries for unchanged chats');

        const file = path.join(dirs.chats, charDir, 'cache-a.jsonl');
        fs.appendFileSync(file, `${JSON.stringify({ name: 'User', is_user: true, mes: 'x'.repeat(200_000), send_date: Date.now() })}\n`);
        const future = Date.now() + 5_000;
        fs.utimesSync(file, future / 1000, future / 1000);

        calls = 0;
        await listItems(charDir);
        assert.equal(calls, 1, 'only the externally changed chat should be re-read');
    } finally {
        repo.getInfo = originalGetInfo;
    }
});
