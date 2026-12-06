/**
 * Command palette scope promise lock.
 *
 * This is a source-level promise lock, not a rendering test: it pins the
 * locale entries and the Cmdk grouping reference so the UI cannot again
 * promise cards/lorebooks/plugins while indexing only chats and panels.
 *
 * Run: node --test apps/web/tests/cmdk-scope.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../src/features/shell.ts', import.meta.url), 'utf8');
const overlays = readFileSync(new URL('../src/components/shell/Overlays.tsx', import.meta.url), 'utf8');

function localeBlock(name) {
    const start = shell.indexOf(`const ${name}: Record<string, string> = {`);
    assert.notEqual(start, -1, `shell.ts: missing ${name} locale block`);
    const end = shell.indexOf('\n};', start);
    assert.notEqual(end, -1, `shell.ts: unterminated ${name} locale block`);
    return shell.slice(start, end);
}

function entry(block, key) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = block.match(new RegExp(`'${escaped}':\\s*'((?:\\\\'|[^'])*)'`));
    assert.ok(match, `missing locale entry ${key}`);
    return match[1];
}

const zh = localeBlock('zh');
const en = localeBlock('en');

test('cmdk placeholder promises only the indexed chats and panels scope', () => {
    assert.equal(entry(zh, 'cmdk.placeholder'), '搜索会话和面板…');
    assert.equal(entry(en, 'cmdk.placeholder'), 'Search chats and panels…');
    for (const [name, block] of [['zh', zh], ['en', en]]) {
        const value = entry(block, 'cmdk.placeholder');
        assert.doesNotMatch(value, /卡|世界书|插件|lorebook|plugin|card/i, `${name} placeholder overpromises unindexed material types`);
    }
});

test('cmdk empty hint exists exactly once in each locale with the honest scope explanation', () => {
    assert.equal((zh.match(/'cmdk\.emptyHint':/g) ?? []).length, 1, 'zh must have exactly one cmdk.emptyHint');
    assert.equal((en.match(/'cmdk\.emptyHint':/g) ?? []).length, 1, 'en must have exactly one cmdk.emptyHint');
    assert.equal(entry(zh, 'cmdk.emptyHint'), '只索引会话与右栏面板；卡、世界书、插件请到工坊查找');
    assert.equal(entry(en, 'cmdk.emptyHint'), 'Only chats and right-panel boards are indexed; cards, lorebooks and plugins live in Studio.');
});

test('Cmdk session group uses cmdk.sessions rather than the sidebar cards-and-chats label', () => {
    assert.equal(entry(zh, 'cmdk.sessions'), '会话');
    assert.equal(entry(en, 'cmdk.sessions'), 'Chats');
    const start = overlays.indexOf('export function Cmdk()');
    assert.notEqual(start, -1, 'Overlays.tsx: Cmdk component missing');
    const cmdk = overlays.slice(start, start + 6000);
    assert.match(cmdk, /t\('cmdk\.sessions'\)/, 'Cmdk session group must use the scoped cmdk.sessions label');
    assert.doesNotMatch(cmdk, /t\('tree\.cardSessions'\)/, 'Cmdk must not reuse the sidebar label that promises cards as a searchable group');
});
