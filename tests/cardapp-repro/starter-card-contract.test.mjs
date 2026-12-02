import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCardFromPng } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');
const RULE = '「俺寻思」算数：玩家觉得能成的点子，先在世界内掂量条件熟没熟；情势、物件、人脉、规矩凑得拢，就让它真成，不要求面板里预先摆着对应道具、能力或许可。成了要把由头、代价和后果讲圆，日务、行囊、设施、账务仍按既有格式落账；条件不够就说差哪一味，别弄成无条件许愿，更不替宗主改命。';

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
