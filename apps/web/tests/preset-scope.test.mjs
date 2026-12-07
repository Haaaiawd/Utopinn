/**
 * Studio preset scope promise lock (UI-AUDIT A12 / B12).
 *
 * Source-level executable guard: the preset workshop must say that it only
 * covers OpenAI-compatible presets, while the existing OpenAI write lane
 * (list/create/save/delete/default pointer) stays intact. This prevents the
 * generic "presets" wording from making other preset families look missing.
 *
 * Run: node --test apps/web/tests/preset-scope.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../src/features/shell.ts', import.meta.url), 'utf8');
const studio = readFileSync(new URL('../src/components/views/studio.tsx', import.meta.url), 'utf8');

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

test('preset workshop title and subtitle name the OpenAI-compatible scope in both locales', () => {
    assert.equal(entry(zh, 'studio.presets.title'), 'OpenAI 家族预设与提示词');
    assert.equal(entry(en, 'studio.presets.title'), 'OpenAI-compatible presets & prompts');
    assert.match(entry(zh, 'studio.presets.sub'), /仅覆盖 OpenAI-compatible chat completion/);
    assert.match(entry(en, 'studio.presets.sub'), /OpenAI-compatible chat completion preset files only/);
});

test('visible scope note says other preset formats are not listed or editable, not missing', () => {
    assert.equal(
        entry(zh, 'studio.presets.scope'),
        '当前列表、新建与保存只写入 OpenAI 家族(apiId: openai)。Text generation、Kobold、NovelAI 等其他预设格式不在此页列出或编辑;未出现不代表数据缺失,多家族编辑待协议评估。',
    );
    assert.equal(
        entry(en, 'studio.presets.scope'),
        'The list, new files and saves on this page write only to the OpenAI family (apiId: openai). Text-generation, Kobold, NovelAI and other preset formats are not listed or editable here; their absence does not mean data is missing. Multi-family editing awaits a protocol review.',
    );
    for (const [name, block] of [['zh', zh], ['en', en]]) {
        assert.equal((block.match(/'studio\.presets\.scope':/g) ?? []).length, 1, `${name} must have exactly one scope entry`);
    }
});

test('empty state is explicitly OpenAI-only and does not imply other formats are missing', () => {
    assert.equal(entry(zh, 'studio.presets.empty'), 'OpenAI 家族还没有预设');
    assert.equal(entry(en, 'studio.presets.empty'), 'No OpenAI-compatible presets yet');
    assert.equal(entry(zh, 'studio.presets.emptyDesc'), '这里只显示 OpenAI 家族;其他格式未列出不代表丢失。');
    assert.equal(entry(en, 'studio.presets.emptyDesc'), 'Only the OpenAI family is shown here; other formats are not missing just because they are absent.');
});

test('studio renders the scope note in page content and keeps the OpenAI write lane intact', () => {
    assert.match(studio, /const PRESET_API_ID = 'openai';/, 'preset write family must remain fixed to openai');
    assert.ok(studio.includes("t('studio.presets.scope')"), 'PresetsPage must render the visible scope note');
    assert.ok(studio.includes('apiId: {PRESET_API_ID}'), 'scope note must expose the actual apiId instead of hiding it');
    assert.ok(studio.includes("desc={t('studio.presets.emptyDesc')}"), 'empty state must carry the non-missing explanation');
    assert.ok(studio.includes('listPresets(PRESET_API_ID)'), 'preset list still reads the OpenAI family');
    assert.ok(studio.includes('savePreset(name, {}, PRESET_API_ID)'), 'new preset still writes the OpenAI family');
    assert.ok(studio.includes('deletePreset(n, PRESET_API_ID)'), 'delete still targets the OpenAI family');
    assert.ok(studio.includes('patchSettings({ preset_settings_openai: clean })'), 'default preset pointer semantics unchanged');
    assert.ok(studio.includes('apiId={PRESET_API_ID}'), 'full document editor still receives the OpenAI apiId');
});

test('no additional preset-family editor is silently introduced by this scope clarification', () => {
    assert.equal((studio.match(/const PRESET_API_ID\s*=/g) ?? []).length, 1, 'studio must keep a single preset-family constant');
    assert.doesNotMatch(studio, /listPresets\('(?:textgeneration|textgen|kobold|novel)/i, 'no fake multi-family list editor');
    assert.doesNotMatch(studio, /savePreset\([^\n]+,'(?:textgeneration|textgen|kobold|novel)/i, 'no fake multi-family write lane');
});
