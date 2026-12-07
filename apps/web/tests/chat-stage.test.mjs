/**
 * B05 chat stage client contract. Runtime-checks the whitelist helper and
 * source-checks the list/create/App wiring that makes persisted stage reach
 * CenterStage through ChatSummary.stage (the existing renderer contract).
 *
 * Run: node --test apps/web/tests/chat-stage.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url).pathname;
const chatsSrc = readFileSync(join(SRC, 'api/chats.ts'), 'utf8');
const appSrc = readFileSync(join(SRC, 'App.tsx'), 'utf8');

test('normalizeChatStage source pins exactly the four persisted stage values and chat fallback', () => {
    assert.match(chatsSrc, /export type ChatStage = 'chat' \| 'novel' \| 'messenger' \| 'theater'/);
    assert.match(chatsSrc, /new Set<ChatStage>\(\['chat', 'novel', 'messenger', 'theater'\]\)/);
    const fn = chatsSrc.match(/export function normalizeChatStage\(value: unknown\): ChatStage \{(?<body>[\s\S]*?)\n\}/);
    assert.ok(fn?.groups?.body, 'normalizeChatStage implementation missing');
    assert.match(fn.groups.body, /CHAT_STAGE_VALUES\.has\(value as ChatStage\)/);
    assert.match(fn.groups.body, /: 'chat';/);
});

test('createChat supports an optional stage and writes it into header.chat_metadata', () => {
    assert.match(chatsSrc, /createChat\(charDir: string, chatName: string, opts\?: \{ stage\?: ChatStage \}\)/);
    assert.match(chatsSrc, /const stage = normalizeChatStage\(opts\?\.stage\)/);
    assert.match(chatsSrc, /chat_metadata: \{ stage \}/);
});

test('listAllChats carries normalized stage from the server summary onto ChatSummary', () => {
    assert.match(chatsSrc, /chatMetadata\?: \{ stage\?: unknown \}/);
    assert.match(chatsSrc, /stage: normalizeChatStage\(ch\.stage \?\? ch\.chatMetadata\?\.stage\)/);
});

test('listChatsForChar normalizes per-character rows instead of trusting wire metadata', () => {
    assert.match(chatsSrc, /export async function listChatsForChar[\s\S]*?items: r\.items\.map\(\(item\) => \(\{[\s\S]*?stage: normalizeChatStage/);
});

test('App keeps the selected chat stage normalized for CenterStage without touching mock StageData', () => {
    assert.match(appSrc, /normalizeChatStage/);
    assert.match(appSrc, /stage: normalizeChatStage\(c\.stage\)/);
    assert.match(appSrc, /const chat = useMemo/);
    assert.doesNotMatch(appSrc, /setStageData\(\(prev\) => \(\{ \.\.\.prev, stage/,
        'StageData is preview content, not the stage identity source');
});
