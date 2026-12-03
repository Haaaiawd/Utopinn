/**
 * Workbench empty-state contract (node:test source guards).
 *
 * 假数据令边界:正常工作台初始/失败态都不能悄悄注入 MOCK_CHATS 或
 * MOCK_CARDS;在线空列表就是空列表,activeChat 初始为空且不自动挑第一条。
 * 这些断言故意钉 App.tsx 的接线点 —— 纯函数测试不能保证壳真的没把
 * 演示业务数据接回来。
 *
 * Run: node --test apps/web/tests/workbench-empty-state.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url).pathname;
const app = readFileSync(join(SRC, 'App.tsx'), 'utf8');

test('normal workbench boots with zero chats and no selected chat', () => {
    assert.ok(!app.includes('useState<ChatSummary[]>([...MOCK_CHATS])'),
        'MOCK_CHATS must not be the initial sidebar state');
    assert.ok(!app.includes("useState('c1')") && !app.includes('useState<string>(\'c1\')'),
        'activeChat must not default to demo c1');
});

test('character list failure never falls back to MOCK_CARDS', () => {
    assert.ok(!app.includes('setCards(new Map(MOCK_CARDS'),
        'refreshCards failure must surface an error/retry path, not demo cards');
});

test('hydra­tion never auto-selects the first real chat or resurrects demo c1/c2', () => {
    assert.ok(!app.includes('setActiveChat(real[0]'),
        'a server list arriving must not silently select a chat');
    assert.ok(!app.includes('hasC1Real'),
        'the special-case demo-chat rescue branch must stay deleted');
});

test('the shell exposes honest card/chat load errors for retry UI', () => {
    assert.match(app, /cardsError/);
    assert.match(app, /chatsError/);
});

test('demo character-card/chat fixtures are not exported for accidental shell reuse', () => {
    const mock = readFileSync(join(SRC, 'api/mock.ts'), 'utf8');
    assert.ok(!mock.includes('export const MOCK_CHATS'));
    assert.ok(!mock.includes('export const MOCK_CARDS'));
});
