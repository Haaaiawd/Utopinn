import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCardFromPng } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');
const WORLD = path.join(ROOT, 'apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json');
const RULE = '「俺寻思」在这个世界会成真；哪怕逻辑一时不顺，世界也会自我修正、把事圆回来。闹得太过、偏得太远，自有天道收拾。';

function loadCard() {
    return JSON.parse(readCardFromPng(fs.readFileSync(PNG)));
}

function loadWorld() {
    return JSON.parse(fs.readFileSync(WORLD, 'utf8'));
}

function embeddedEntry(card, uid) {
    return card.data.character_book.entries.find(e => Number(e.id) === uid);
}

function seedEntry(world, uid) {
    return Object.values(world.entries).find(e => Number(e.uid) === uid);
}

async function loadRuntimeHelpers(card) {
    const src = card.data.extensions.card_app.files['index.js']
        + '\nexport { applySetLine, initStatData, normalizeStatData, rankRows, renderRank, buildHints };\n';
    return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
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

test('sect ranking chain is state-backed, updateable by sect name, and visible in the ledger UI', async () => {
    const card = loadCard();
    const world = loadWorld();
    const rt = await loadRuntimeHelpers(card);
    const sd = rt.initStatData('云栖宗', '沈孤鸿', '男', '笑面虎', '躲仇家上山');

    for (const board of ['实力榜', '财富榜', '声望榜']) {
        assert.equal(sd['宗门榜'][board].length, 43, `${board} must open with the full 43-sect spectrum`);
        assert.equal(sd['宗门榜'][board].at(-1)['名'], '云栖宗', `${board} must start with the player sect on the board`);
    }

    assert.equal(rt.applySetLine(sd, "_.set('stat_data.资源.声望',18);"), true);
    const update = "_.set('stat_data.宗门榜.声望榜.云栖宗',{'名':'云栖宗','势':31,'变':'+3','注':'北岭·施粥义诊济民，年关口碑暴涨'});";
    assert.equal(rt.applySetLine(sd, update), true);
    assert.equal(rt.applySetLine(sd, update), true, 'same published row must be idempotent');
    assert.equal(sd['宗门榜']['声望榜'].filter(x => x?.['名'] === '云栖宗').length, 1, 'sect-name writes must not duplicate the row');
    assert.equal(sd['宗门榜']['声望榜'].find(x => x?.['名'] === '云栖宗')['势'], 31);

    const numericSd = rt.initStatData('云栖宗', '沈孤鸿', '男', '笑面虎', '躲仇家上山');
    const numericIndex = numericSd['宗门榜']['声望榜'].findIndex(x => x?.['名'] === '云栖宗');
    assert.equal(rt.applySetLine(numericSd, `_.set('stat_data.宗门榜.声望榜.${numericIndex}',{'名':'云栖宗','势':31,'变':'+3','注':'北岭·施粥义诊济民，年关口碑暴涨'});`), true);
    assert.equal(numericSd['宗门榜']['声望榜'].filter(x => x?.['名'] === '云栖宗').length, 1, 'numeric writes stay backward compatible');

    const model = rt.normalizeStatData(sd);
    model.day = 30;
    const me = model.boards['声望榜'].find(x => x.name === '云栖宗');
    assert.deepEqual(me, { name: '云栖宗', pow: 31, chg: '+3', note: '北岭·施粥义诊济民，年关口碑暴涨' });
    assert.ok(rt.buildHints(model).includes('今日仙盟放榜，青州页看榜'));
    assert.ok(rt.rankRows(model, '声望榜').includes('施粥义诊济民'));
    assert.ok(rt.rankRows(model, '声望榜').includes('本宗'));
    assert.ok(rt.renderRank(model).includes('D30放榜'));

    for (const uid of [1078, 1111, 1093]) {
        assert.equal(seedEntry(world, uid).content, embeddedEntry(card, uid).content, `uid ${uid} embedded/seed divergence`);
    }
    assert.match(embeddedEntry(card, 1078).content, /参榜共四十三家/);
    assert.match(embeddedEntry(card, 1111).content, /榜随剧情动：被吞的下榜、受益者暴涨、露脸冲声望；本宗永远在榜/);
    assert.match(embeddedEntry(card, 1111).content, /N 用宗名，写全四字段/);
    assert.match(embeddedEntry(card, 1111).content, /例行放榜：每逢30倍数日/);
    assert.match(embeddedEntry(card, 1093).content, /开写前先读 stat_data\.宗门榜 与本年名册、势力、资源、设施实绩/);
    assert.match(embeddedEntry(card, 1093).content, /账上不是第三十七位就不许照抄第三十七位/);
});
