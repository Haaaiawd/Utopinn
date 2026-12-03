import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCardFromPng } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');
const RULE = '「俺寻思」在这个世界会成真；哪怕逻辑一时不顺，世界也会自我修正、把事圆回来。闹得太过、偏得太远，自有天道收拾。';

function loadCard() {
    return JSON.parse(readCardFromPng(fs.readFileSync(PNG)));
}

test('starter card carries 俺寻思 once in the global description', () => {
    const card = loadCard();
    const description = card.data.description;

    assert.equal(description.split('俺寻思').length - 1, 1);
    assert.ok(description.includes(RULE));
    assert.ok(description.indexOf('整体节奏：') < description.indexOf(RULE));
    assert.ok(description.indexOf(RULE) < description.indexOf('经济文化：'));
});

test('starter card runtime and state contracts stay intact', () => {
    const card = loadCard();
    const cardApp = card.data.extensions.card_app;
    const tavernScripts = card.data.extensions.tavern_helper.scripts;
    const tavernScriptsCopy = card.data.extensions.TavernHelper_scripts;

    assert.equal(card.spec, 'chara_card_v2');
    assert.equal(card.spec_version, '2.0');
    assert.equal(card.data.name, '我没想当掌门啊');
    assert.equal(cardApp.entry, 'index.js');
    assert.equal(Object.keys(cardApp.files).length, 71);
    assert.ok(cardApp.files['index.js'].includes('export async function init'));
    assert.equal(typeof cardApp.files['style.css'], 'string');
    assert.deepEqual(cardApp.permissions?.stateNamespaces, ['zongmen_ui']);
    assert.equal(tavernScripts[0].content, tavernScriptsCopy[0].content);
    assert.ok(card.data.post_history_instructions.includes('实时用 _.set 落进 stat_data'));
    assert.ok(card.data.post_history_instructions.includes('结构字段一律以 stat_data 为准'));
    assert.ok(JSON.stringify(card.data.character_book).includes('高自由度总则'));
});

test('starter card has no retired spirit-stone mitigation mechanism or extra UI surface', () => {
    const card = loadCard();
    const entry = card.data.character_book.entries.find(e => Number(e.id) === 948);
    const index = card.data.extensions.card_app.files['index.js'];
    const jsr = card.data.extensions.tavern_helper.scripts[0].content;

    for (const retired of [
        '破财消灾：灵石可缓和，不可抹账',
        '首轮至少 100 灵石',
        'stat_data.天道.缓和',
        '付给天道',
        '缴纳缓和费',
        '缓和费',
    ]) {
        assert.equal(entry.content.includes(retired), false, `uid 948 still carries retired text: ${retired}`);
    }
    assert.equal(index.includes("'缓和': 0"), false, 'initStatData must not seed 天道.缓和');
    assert.equal(index.includes('mitigated'), false, 'normalize/gate must not expose a mitigation counter');
    assert.equal(index.includes('缓${td.mitigated}石'), false, 'gateLine must not render 缓n石');
    assert.equal(jsr.includes('mitigated'), false, 'JSR copy must not expose a mitigation counter');
    assert.deepEqual(card.data.extensions.card_app.permissions?.stateNamespaces, ['zongmen_ui']);
    assert.equal(Object.keys(card.data.extensions.card_app.files).length, 71);
});
