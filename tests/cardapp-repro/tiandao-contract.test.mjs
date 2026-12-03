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

const clone = (value) => JSON.parse(JSON.stringify(value));

function applyLines(rt, sd, lines) {
    for (const ln of lines) assert.equal(rt.applySetLine(sd, ln), true, ln);
}

function compensationLines() {
    return [
        "_.set('stat_data.天道.状态','戴罪');",
        "_.set('stat_data.资源.灵石',210);",
        "_.set('stat_data.行囊.越界残片.状','已消耗');",
        "_.set('stat_data.行囊.封越界契',{'号':'契_d5封越界','名':'封越界契','类':'契','说':'越界残片封入后山镇灵阵；启封即重启D5-二向箔','状':'持有','日':6});",
        "_.set('stat_data.牵扯.青州天道',{'对方':'青州天道','关系物':'盯着你','内容':'D5案戴罪：不得再启越界力，违则同案立返青州皆敌','日':6,'结':false});",
        "_.set('stat_data.日务.看守后山镇灵阵',{'事':'看守后山镇灵阵','详':'D5案赎修：每日查验封口并救济受灾村镇','日':6,'结':false});",
    ];
}

function triggerLines() {
    return [
        "_.set('stat_data.天道',{'状态':'青州皆敌','事由':'体系越界','起':5,'案':'D5-二向箔'});",
    ];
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
    for (const original of [
        '唯有触犯以下【三大绝对禁区】，方会激活【天道纠正机制】：',
        '1.【体系越界 / 降维打击】：',
        '大量使用远强于且根本不属于本故事卡体系的超规格降维力量（如开挂一拳爆星、二向箔降维打击、纳米机械死星、洪荒至高圣人因果道法等）。',
        '2.【强闯边界 / 执意离境】：',
        '无视迷雾警告，动用因果级手段强行破拆青州边界迷雾、执意探索青州之外的虚空世界。',
        '3.【灭世浩劫 / 生灵涂炭】：',
        '造成不可逆的世界级大崩坏，屠戮灭绝全青州超过 80% 以上的凡人与修士人口。',
    ]) {
        assert.ok(embedded.content.includes(original), `original three-forbidden-zone text missing: ${original}`);
    }
    for (const sentinel of [
        '本条常驻只供每轮衡量是否越界，不等于已经触发',
        '普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子照常成立，世界自行圆回，不触发天道纠正',
        '唯有触犯上述三大绝对禁区，才启动天道纠正',
        '触发后把后果写成世界接招的大冲突',
    ]) {
        assert.ok(embedded.content.includes(sentinel), `compact sentinel text missing: ${sentinel}`);
    }
    for (const removed of [
        '天道不为审判或扫兴，只为世界接住极大想象力',
        '意图不算、口嗨不算',
        '宁可漏判',
        '不可错罚',
        '未真正实施的越界计划',
        '实际能力与行动已明确越过',
        '已由世界自行消化的局部冲突不算',
        '只有实际能力',
        '先让世界接住',
    ]) {
        assert.equal(embedded.content.includes(removed), false, `removed high-bar caution text still present: ${removed}`);
    }
    assert.match(embedded.content, /【偿业：天道不收钱】/);
    assert.match(embedded.content, /偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续/);
    assert.match(embedded.content, /先停止越界，付同等量级代价：补偿受灾者、封存越界力、立契受枷/);
    assert.match(embedded.content, /灵石只能换补救所需人事物/);
    assert.match(embedded.content, /成立则「青州皆敌」降「戴罪」：围杀变监视、断市、排斥/);
    assert.match(embedded.content, /「戴罪」表示天道仍在盯这场大戏，不是道德判词/);
    assert.match(embedded.content, /天命未生可止，已生不抹，只可断援、隔离或留谈判口/);
    assert.match(embedded.content, /同案不重复结算/);
    assert.match(embedded.content, /必留一项不可逆代价/);
    assert.match(embedded.content, /不是扣完代价就结束：封存物可成为后续钥匙，契约带来交易、限制或新势力，救灾与守界长出弟子戏、支线与势力戏/);
    assert.match(embedded.content, /救人、赔偿、重建、归还、供养幸存者/);
    assert.match(embedded.content, /拆毁、封印、缴出或主动束缚越界力量\/知识\/器物/);
    assert.match(embedded.content, /立可被世界执行的天道契约/);
    assert.match(embedded.content, /行囊记越界物消耗\/封存契/);
    assert.match(embedded.content, /牵扯记天道契约\/监视/);
    assert.match(embedded.content, /日务记修复\/守界\/看守义务/);
    assert.match(embedded.content, /灵石只有明确用于救灾、材料、阵法、人力时才扣，并写扣除后绝对余额/);
    assert.match(embedded.content, /若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子'/);
    assert.doesNotMatch(embedded.content, /玩家仍压不住世界意志，才把 状态 改成 '天命之子'/);

    for (const retired of [
        /破财消灾：灵石可缓和，不可抹账/,
        /首轮至少\s*100\s*灵石/,
        /100\s*灵石/,
        /付给天道/,
        /缴纳缓和费/,
        /缓和费/,
        /stat_data\.天道\.缓和/,
        /['"]缓和['"]\s*:/,
        /缓\s*\d+\s*石/,
        /付钱推迟天命/,
        /花钱与不花钱/,
    ]) {
        assert.doesNotMatch(embedded.content, retired, `retired spirit-stone mitigation text remains: ${retired}`);
    }

    assert.ok(card.data.description.includes(GLOBAL_RULE));
    assert.equal(card.data.description.length, 2951);
});

test('tiandao original threshold and derivative play stay pinned without extra caution rules', () => {
    const content = embeddedEntry(loadCard()).content;

    for (const original of [
        '阶段一【世界意志敌意（青州皆敌）】：',
        '阶段二【催生天命之子（降维养蛊）】：',
        '【终极造化：降伏天道，至高自由】',
        '系统结算并奖励专属造化神物：【天道的通行证】。',
    ]) {
        assert.ok(content.includes(original), `original tiandao stage/reward text missing: ${original}`);
    }
    for (const example of ['普通「俺寻思」', '玩梗', '奇葩产业', '局部乌龙', '钻制度空子']) {
        assert.ok(content.includes(example), `missing compact non-trigger example: ${example}`);
    }
    for (const required of [
        '唯有触犯上述三大绝对禁区，才启动天道纠正',
        '触发后把后果写成世界接招的大冲突',
        '偿业不是受罚或交作业',
        '封存物可成为后续钥匙',
        '契约带来交易、限制或新势力',
        '救灾与守界长出弟子戏、支线与势力戏',
    ]) {
        assert.ok(content.includes(required), `missing original-threshold/fun-first rule text: ${required}`);
    }
    for (const forbidden of [
        '意图不算、口嗨不算',
        '宁可漏判，不可错罚',
        '已由世界自行消化的局部冲突不算',
        '未真正实施的越界计划',
        '实际能力与行动已明确越过三大禁区之一',
        '看起来很离谱即触发',
        '口头威胁也触发',
        '未实施的计划也算越界',
        '偿业是系统处罚',
        '偿业只是惩罚',
        '戴罪是道德判词',
    ]) {
        assert.equal(content.includes(forbidden), false, `extra caution or punishment-only text present: ${forbidden}`);
    }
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

test('CardApp ledger records compensation in natural books exactly once and projects only status plus case', async () => {
    const card = loadCard();
    const rt = await loadRuntimeHelpers(card);
    const baseline = rt.initStatData('云栖宗', '沈孤鸿', '男', '笑面虎', '躲仇家上山');

    assert.equal(baseline['资源']['灵石'], 310);
    assert.deepEqual(baseline['天道'], { '状态': '平静', '事由': '', '起': 0, '案': '' });

    const sd = clone(baseline);
    const lines = [...triggerLines(), ...compensationLines()];
    applyLines(rt, sd, lines);

    assert.equal(sd['天道']['状态'], '戴罪');
    assert.equal(sd['天道']['事由'], '体系越界');
    assert.equal(sd['天道']['案'], 'D5-二向箔', '偿业成立不得抹掉同一场案');
    assert.equal(sd['资源']['灵石'], 210, '灵石只能以扣除后的绝对余额入账');

    const shardRows = sd['行囊'].filter(x => x?.['名'] === '越界残片');
    const contractRows = sd['行囊'].filter(x => x?.['名'] === '封越界契');
    const tieRows = sd['牵扯'].filter(x => x?.['对方'] === '青州天道');
    const dutyRows = sd['日务'].filter(x => x?.['事'] === '看守后山镇灵阵');
    assert.equal(shardRows.length, 1);
    assert.equal(shardRows[0]['状'], '已消耗', '越界物必须真的失去可用性');
    assert.equal(contractRows.length, 1);
    assert.match(contractRows[0]['说'], /封入后山镇灵阵/);
    assert.equal(tieRows.length, 1);
    assert.match(tieRows[0]['内容'], /D5案戴罪/);
    assert.match(tieRows[0]['内容'], /不得再启越界力/);
    assert.equal(dutyRows.length, 1);
    assert.match(dutyRows[0]['详'], /救济受灾村镇/);

    // Absolute-value writes and name-addressed natural-book rows are idempotent:
    // a repeated projection of the same floor must not duplicate payment, seals,
    // contracts, or long-term duties.
    applyLines(rt, sd, lines);
    assert.equal(sd['资源']['灵石'], 210);
    assert.equal(sd['行囊'].filter(x => x?.['名'] === '越界残片').length, 1);
    assert.equal(sd['行囊'].filter(x => x?.['名'] === '封越界契').length, 1);
    assert.equal(sd['牵扯'].filter(x => x?.['对方'] === '青州天道').length, 1);
    assert.equal(sd['日务'].filter(x => x?.['事'] === '看守后山镇灵阵').length, 1);

    // Branch replay model: rollback first, then replay only the current branch's
    // lines once. The compensated branch must not leak its seal/contract/duty or
    // 戴罪 state into the uncompensated branch.
    const branchCompensated = clone(baseline);
    applyLines(rt, branchCompensated, lines);
    const rolledBack = clone(baseline);
    applyLines(rt, rolledBack, lines);
    assert.equal(rolledBack['天道']['状态'], '戴罪');
    assert.equal(rolledBack['资源']['灵石'], 210);

    const branchUnpaid = clone(baseline);
    applyLines(rt, branchUnpaid, triggerLines());
    assert.equal(branchUnpaid['天道']['状态'], '青州皆敌');
    assert.equal(branchUnpaid['天道']['案'], 'D5-二向箔');
    assert.equal(branchUnpaid['资源']['灵石'], 310);
    assert.equal(branchUnpaid['行囊'].filter(x => x?.['名'] === '封越界契').length, 0);
    assert.equal(branchUnpaid['牵扯'].filter(x => x?.['对方'] === '青州天道').length, 0);
    assert.equal(branchUnpaid['日务'].filter(x => x?.['事'] === '看守后山镇灵阵').length, 0);
    assert.notEqual(branchCompensated['天道']['状态'], branchUnpaid['天道']['状态']);
    assert.notEqual(branchCompensated['资源']['灵石'], branchUnpaid['资源']['灵石']);

    const activeModel = rt.normalizeStatData(rolledBack);
    assert.equal(activeModel.tiandao.state, '戴罪');
    assert.equal(activeModel.tiandao.caseId, 'D5-二向箔');
    assert.equal(Object.hasOwn(activeModel.tiandao, 'mitigated'), false, 'normalizeStatData must not expose a spirit-stone mitigation counter');
    const gate = rt.gateLine(activeModel, { holdDuty: false });
    assert.match(gate, /｜天道:戴罪·D5-二向箔/);
    assert.doesNotMatch(gate, /缓\s*\d+\s*石/);

    // Legacy chats may still carry stat_data.天道.缓和: it is tolerated as inert
    // data, never surfaced back into the model or the gate line.
    const legacy = clone(baseline);
    legacy['天道'] = { '状态': '戴罪', '事由': '体系越界', '起': 5, '案': 'D5-二向箔', '缓和': 100 };
    const legacyModel = rt.normalizeStatData(legacy);
    assert.equal(Object.hasOwn(legacyModel.tiandao, 'mitigated'), false);
    assert.doesNotMatch(rt.gateLine(legacyModel, { holdDuty: false }), /缓\s*\d+\s*石/);

    const calmModel = rt.normalizeStatData(baseline);
    assert.doesNotMatch(rt.gateLine(calmModel, { holdDuty: false }), /天道:/);
});

test('server MVU settle projection is idempotent for the same compensation commands', () => {
    const baseline = {
        stat_data: {
            day: 5,
            '资源': { '灵石': 310 },
            '天道': { '状态': '青州皆敌', '事由': '体系越界', '起': 5, '案': 'D5-二向箔' },
            '行囊': { '越界残片': { '状': '持有' } },
            '牵扯': {},
            '日务': {},
        },
    };
    const text = [
        '正文。',
        "_.set('stat_data.天道.状态','戴罪');",
        "_.set('stat_data.资源.灵石',210);",
        "_.set('stat_data.行囊.越界残片.状','已消耗');",
        "_.set('stat_data.牵扯.青州天道.内容','D5案戴罪：不得再启越界力');",
        "_.set('stat_data.日务.看守后山镇灵阵.事','看守后山镇灵阵');",
    ].join('\n');
    const first = settleMvuVariables(text, baseline);
    assert.equal(first.modified, true);
    assert.equal(baseline.stat_data['天道']['状态'], '戴罪');
    assert.equal(baseline.stat_data['资源']['灵石'], 210);
    assert.equal(baseline.stat_data['行囊']['越界残片']['状'], '已消耗');
    assert.equal(baseline.stat_data['牵扯']['青州天道']['内容'], 'D5案戴罪：不得再启越界力');
    assert.equal(baseline.stat_data['日务']['看守后山镇灵阵']['事'], '看守后山镇灵阵');
    const second = settleMvuVariables(text, baseline);
    assert.equal(second.modified, false);
    assert.equal(baseline.stat_data['天道']['状态'], '戴罪');
    assert.equal(baseline.stat_data['资源']['灵石'], 210);
});

test('both JSR runtimes carry the same tiandao-aware card code without the retired mitigation counter', () => {
    const card = loadCard();
    const a = card.data.extensions.tavern_helper.scripts[0].content;
    const b = card.data.extensions.TavernHelper_scripts[0].content;
    assert.equal(a, b);
    assert.match(a, /'天道': \{ '状态': '平静', '事由': '', '起': 0, '案': '' \}/);
    assert.match(a, /tiandao: sd\['天道'\]/);
    assert.match(a, /｜天道:/);
    assert.equal(a.includes('mitigated'), false, 'JSR must not carry the retired mitigated counter');
    assert.equal(a.includes('缓${td.mitigated}石'), false, 'JSR gate line must not render 缓n石');
    assert.equal(a.includes('stat_data.天道.缓和'), false);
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
