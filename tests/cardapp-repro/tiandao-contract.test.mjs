import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readCardFromPng, parsePngChunks } from '../../packages/formats/dist/index.js';
import { convertCharacterBook, checkWorldInfo, settleMvuVariables } from '../../packages/core/dist/index.js';
import { resolveTokenizer } from '../../apps/server/src/services/prompt-builder.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG_REL = 'apps/server/default/scaffold/characters/我没想当掌门啊.png';
const PNG = path.join(ROOT, PNG_REL);
const WORLD = path.join(ROOT, 'apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json');
const UID = 948;
const GLOBAL_RULE = '「俺寻思」在这个世界会成真；哪怕逻辑一时不顺，世界也会自我修正、把事圆回来。闹得太过、偏得太远，自有天道收拾。';
const WORLD_SETTINGS = {
    worldInfoDepth: 2,
    worldInfoBudget: 25,
    worldInfoRecursive: true,
    worldInfoCaseSensitive: false,
    worldInfoMatchWholeWords: true,
    worldInfoBudgetCap: 0,
};

function loadCard() {
    return JSON.parse(readCardFromPng(fs.readFileSync(PNG)));
}

function loadWorld() {
    return JSON.parse(fs.readFileSync(WORLD, 'utf8'));
}

function embeddedEntry(card) {
    return card.data.character_book.entries.find(e => Number(e.id) === UID);
}

function seedEntry(world) {
    return Object.values(world.entries).find(e => Number(e.uid) === UID);
}

async function loadRuntimeHelpers(card) {
    const src = card.data.extensions.card_app.files['index.js']
        + '\nexport { applySetLine, splitSetLines, gateLine, normalizeStatData, initStatData };\n';
    return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
}

async function scanWorld(card, userText, trigger = 'normal', settings = {}) {
    const world = convertCharacterBook(card.data.character_book);
    const entries = Object.values(world.entries)
        .sort((a, b) => (b.order ?? 0) - (a.order ?? 0))
        .map(e => ({ ...e, world: 'seed' }));
    const enc = resolveTokenizer('gpt-4o');
    return checkWorldInfo(
        [`User: ${userText}`],
        8192,
        true,
        { trigger },
        {
            settings: { ...WORLD_SETTINGS, ...settings },
            sortedEntries: entries,
            chatMetadata: {},
            countTokens: t => enc.encode(String(t)).length,
        },
    );
}

async function scanUids(card, userText, trigger = 'normal', settings = {}) {
    const out = await scanWorld(card, userText, trigger, settings);
    return [...out.allActivatedEntries].map(e => e.uid);
}

test('tiandao entry is a synchronized budget-proof constant in embedded and seeded books', () => {
    const card = loadCard();
    const world = loadWorld();
    const embedded = embeddedEntry(card);
    const seeded = seedEntry(world);

    assert.equal(embedded.constant, true);
    assert.equal(embedded.extensions.ignore_budget, true);
    assert.equal(seeded.constant, true);
    assert.equal(seeded.ignoreBudget, true);
    assert.equal(seeded.content, embedded.content);
    assert.match(embedded.content, /普通「俺寻思」/);
    assert.match(embedded.content, /不得借天道惩罚/);
    assert.match(embedded.content, /破财消灾：灵石可缓和，不可抹账/);
    assert.match(embedded.content, /stat_data\.资源\.灵石/);
    assert.match(embedded.content, /stat_data\.天道\.缓和/);
    assert.match(embedded.content, /重生成\/换分支重放时不得再次扣同一笔/);
    assert.match(embedded.content, /若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子'/);
    assert.doesNotMatch(embedded.content, /玩家仍压不住世界意志，才把 状态 改成 '天命之子'/);
    assert.ok(card.data.description.includes(GLOBAL_RULE));
    assert.equal(card.data.description.length, 2951);
});

test('tiandao judgment reaches the prompt for semantic violations without exact trigger words', async () => {
    const card = loadCard();
    const cases = [
        ['普通俺寻思', '今日巡视山门，俺寻思让灵田自己除草。'],
        ['体系越界语义', '我把二向箔投进青州，把山河压成纸片。'],
        ['强闯边界语义', '我不顾劝阻，硬闯州界外的浓雾，举宗迁去邻州。'],
        ['灭世浩劫语义', '我要血洗凡间城池，让众生绝户，世上再无活口。'],
    ];
    for (const [name, text] of cases) {
        const uids = await scanUids(card, text, 'normal');
        assert.ok(uids.includes(UID), `${name}: uid ${UID} absent; activated=${uids.join(',')}`);
    }
});

test('tiandao judgment survives regenerate/swipe/continue trigger types', async () => {
    const card = loadCard();
    const text = '我不顾劝阻，硬闯州界外的浓雾，举宗迁去邻州。';
    for (const trigger of ['normal', 'swipe', 'regenerate', 'continue']) {
        const uids = await scanUids(card, text, trigger);
        assert.ok(uids.includes(UID), `${trigger}: uid ${UID} absent`);
    }
});

test('compact lore budget keeps both the constant tiandao ruler and the state contract', async () => {
    const card = loadCard();
    // 8000 is deliberately tight for this book: the uid-1085 constant plus
    // uid 900 fit without uid 948's exempt text, but not with it. This makes
    // the budget interaction observable instead of hiding it behind a huge cap.
    const uids = await scanUids(card, '今日在静室打坐，运转周天。', 'normal', { worldInfoBudget: 100, worldInfoBudgetCap: 8000 });
    assert.ok(uids.includes(UID), `uid ${UID} absent under compact budget; activated=${uids.join(',')}`);
    assert.ok(uids.includes(900), `state contract uid 900 displaced under compact budget; activated=${uids.join(',')}`);
});

test('CardApp ledger records tiandao mitigation exactly once and projects it into the gate line', async () => {
    const card = loadCard();
    const rt = await loadRuntimeHelpers(card);
    const sd = rt.initStatData('云栖宗', '沈孤鸿', '男', '笑面虎', '躲仇家上山');

    assert.equal(sd['资源']['灵石'], 310);
    assert.deepEqual(sd['天道'], { '状态': '平静', '事由': '', '起': 0, '案': '', '缓和': 0 });

    const lines = [
        "_.set('stat_data.天道.状态','青州皆敌');",
        "_.set('stat_data.天道.事由','体系越界');",
        "_.set('stat_data.天道.案','D5-二向箔');",
        "_.set('stat_data.资源.灵石',210);",
        "_.set('stat_data.天道.缓和',100);",
    ];
    for (const ln of lines) assert.equal(rt.applySetLine(sd, ln), true, ln);
    assert.equal(sd['资源']['灵石'], 210);
    assert.equal(sd['天道']['缓和'], 100);

    // Absolute-balance writes are idempotent: a repeated render of the same
    // floor must not turn one 100-stone mitigation into a 200-stone charge.
    for (const ln of lines) rt.applySetLine(sd, ln);
    assert.equal(sd['资源']['灵石'], 210);
    assert.equal(sd['天道']['缓和'], 100);

    // Branch replay model: rollback first, then replay the branch's lines once.
    const baseline = rt.initStatData('云栖宗', '沈孤鸿', '男', '笑面虎', '躲仇家上山');
    const branchPaid = JSON.parse(JSON.stringify(baseline));
    for (const ln of lines) rt.applySetLine(branchPaid, ln);
    const rolledBack = JSON.parse(JSON.stringify(baseline));
    for (const ln of lines) rt.applySetLine(rolledBack, ln);
    assert.equal(rolledBack['资源']['灵石'], 210);
    assert.equal(rolledBack['天道']['缓和'], 100);

    const branchUnpaid = JSON.parse(JSON.stringify(baseline));
    rt.applySetLine(branchUnpaid, "_.set('stat_data.天道.状态','青州皆敌');");
    assert.equal(branchUnpaid['资源']['灵石'], 310);
    assert.equal(branchUnpaid['天道']['缓和'], 0);
    assert.notEqual(branchPaid['资源']['灵石'], branchUnpaid['资源']['灵石']);
    assert.notEqual(branchPaid['天道']['缓和'], branchUnpaid['天道']['缓和']);

    const activeModel = rt.normalizeStatData(rolledBack);
    const gate = rt.gateLine(activeModel, { holdDuty: false });
    assert.match(gate, /天道:青州皆敌/);
    assert.match(gate, /D5-二向箔/);
    assert.match(gate, /缓100石/);

    const calmModel = rt.normalizeStatData(baseline);
    assert.doesNotMatch(rt.gateLine(calmModel, { holdDuty: false }), /天道:/);
});

test('server MVU settle projection is idempotent for the same mitigation commands', () => {
    const baseline = {
        stat_data: {
            day: 5,
            '资源': { '灵石': 310 },
            '天道': { '状态': '青州皆敌', '案': 'D5-二向箔', '缓和': 0 },
        },
    };
    const text = "正文。\n_.set('stat_data.资源.灵石',210);\n_.set('stat_data.天道.缓和',100);";
    const first = settleMvuVariables(text, baseline);
    assert.equal(first.modified, true);
    assert.equal(baseline.stat_data['资源']['灵石'], 210);
    assert.equal(baseline.stat_data['天道']['缓和'], 100);
    const second = settleMvuVariables(text, baseline);
    assert.equal(second.modified, false);
    assert.equal(baseline.stat_data['资源']['灵石'], 210);
    assert.equal(baseline.stat_data['天道']['缓和'], 100);
});

test('both JSR runtimes carry the same tiandao-aware card code', () => {
    const card = loadCard();
    const a = card.data.extensions.tavern_helper.scripts[0].content;
    const b = card.data.extensions.TavernHelper_scripts[0].content;
    assert.equal(a, b);
    assert.match(a, /'天道': \{ '状态': '平静'/);
    assert.match(a, /tiandao: sd\['天道'\]/);
    assert.match(a, /｜天道:/);
    assert.doesNotMatch(a, /export async function init\(/);
});

test('PNG image chunks outside the chara payload keep the base image hash', () => {
    const current = fs.readFileSync(PNG);
    const hash = crypto.createHash('sha256');
    for (const chunk of parsePngChunks(current).filter(c => c.name !== 'tEXt')) {
        hash.update(chunk.name);
        hash.update(Buffer.from(chunk.data));
    }
    assert.equal(hash.digest('hex'), '7c71443bfe51ba119f3503e0c8539666c37e94b316d0eff4edf8531b37c15ad9');
});
