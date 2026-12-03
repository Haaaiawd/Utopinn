#!/usr/bin/env node
/**
 * patch-tiandao-card.mjs — apply the tiandao trigger/compensation patch to the
 * starter card PNG and its seeded world book, then rebuild the JSR copy from
 * the same CardApp index.js payload.
 *
 * Source layout in this worktree: the card PNG is the source of truth (the
 * historical work/掌门卡 workspace is absent). The script is idempotent and
 * verifies that embedded book + seeded world + seed manifest stay in sync.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readCardFromPng, parsePngChunks, encodePngChunks, encodeTextChunk, u8ToBase64 } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');
const WORLD = path.join(ROOT, 'apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json');
const MANIFEST = path.join(ROOT, 'apps/server/default/_seed/.seed-manifest.json');
const WORLD_REL = 'worlds/我没想当掌门啊｜世界书 v1.8.json';
const CHECK = process.argv.includes('--check');
const TIANDAO_UID = 948;
const RULE_MARK = '【哨戒落账：常驻尺，不等于已触发】';
const FINAL_ANCHOR = '【终极造化：降伏天道，至高自由】';
const PRINCIPLE_ANCHOR = '唯有触犯以下【三大绝对禁区】，方会激活【天道纠正机制】：';
const HIGH_BAR_PRINCIPLE = '天道不为审判或扫兴，只为世界接住极大想象力：意图不算、口嗨不算、已由世界自行消化的局部冲突不算；宁可漏判，不可错罚。';

const INSERT = `${RULE_MARK}
本条常驻只为让叙事者每轮衡量是否越界，不等于已经触发。普通「俺寻思」、荒诞产业、钻空子、玩梗、口头威胁、未真正实施的越界计划，均不触发；能由世界自我修正、圆成喜剧、新事件或新规矩的局部冲突，先让世界接住。只有实际能力与行动已明确越过三大禁区之一，才宣布触发；即便触发，也先让具体角色、势力或异象接招，写成新的冲突与戏，不写“你违规了，系统处罚你”。触发当轮必须写清是哪条禁区、阶段一如何真实落地（断市、通缉、陌生修士敌视、公署施压，核心亲信除外），并用 _.set 落账，不许只提名词：
_.set('stat_data.天道',{'状态':'青州皆敌','事由':'<具体禁区>','起':<触发日>,'案':'D<触发日>-<短名>'});
若 stat_data.天道.案 仍是同一场，禁止重复宣布、重复结算。若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子' 并写出七日保护期与巅峰对决倒计时；未越红线则保持 '平静'。

【偿业：天道不收钱】
偿业不是受罚或交作业，而是越界冲突后重新谈世界怎么继续。先停止越界，付同等量级代价：补偿受灾者、封存越界力、立契受枷。灵石只能换补救所需人事物。成立则「青州皆敌」降「戴罪」：围杀变监视、断市、排斥；「戴罪」表示天道仍在盯这场大戏，不是道德判词。天命未生可止，已生不抹，只可断援、隔离或留谈判口。同案不重复结算；_.set 写 stat_data.天道 与损耗，必留一项不可逆代价。
补是救人、赔偿、重建、归还、供养幸存者；封是拆毁、封印、缴出或主动束缚越界力量/知识/器物；枷是立可被世界执行的天道契约，限制未来行为、开放监视、承担修复期限、押上设施或弟子。三者只是同一条规则的证据，不做三套系统，不是扣完代价就结束：封存物可成为后续钥匙，契约带来交易、限制或新势力，救灾与守界长出弟子戏、支线与势力戏。代价归位：行囊记越界物消耗/封存契，牵扯记天道契约/监视，日务记修复/守界/看守义务，资源/设施/名册/势力/渠道队/主线记实际代价；灵石只有明确用于救灾、材料、阵法、人力时才扣，并写扣除后绝对余额。只交钱、假封存、暗地继续用均不成立；破约或再启封唤醒同一案。

`;

function patchTiandaoContent(content) {
    let next = String(content);
    if (!next.includes(HIGH_BAR_PRINCIPLE)) {
        const hits = next.split(PRINCIPLE_ANCHOR).length - 1;
        if (hits !== 1) throw new Error(`tiandao principle anchor expected exactly once, found ${hits}`);
        next = next.replace(PRINCIPLE_ANCHOR, `${HIGH_BAR_PRINCIPLE}\n${PRINCIPLE_ANCHOR}`);
    }

    const start = next.indexOf(RULE_MARK);
    const end = next.indexOf(FINAL_ANCHOR);
    if (end < 0) throw new Error('tiandao final anchor missing');
    if (start >= 0) {
        if (end <= start) throw new Error('tiandao markers out of order');
        return next.slice(0, start) + INSERT + next.slice(end);
    }
    return next.slice(0, end) + INSERT + next.slice(end);
}

function patchIndex(indexSource) {
    let idx = indexSource;
    const replaceOnce = (from, to, tag) => {
        const hits = idx.split(from).length - 1;
        if (hits !== 1) throw new Error(`[${tag}] expected exactly 1 occurrence, found ${hits}`);
        idx = idx.replace(from, to);
        console.log(`  ✔ ${tag}`);
    };

    const resourceLine = `'资源': { '灵石': 310, '声望': 6, '士气': 60 },`;
    const oldInit = `'天道': { '状态': '平静', '事由': '', '起': 0, '案': '', '缓和': 0 },`;
    const newInit = `'天道': { '状态': '平静', '事由': '', '起': 0, '案': '' },`;
    if (idx.includes(oldInit)) {
        idx = idx.replace(oldInit, newInit);
        console.log('  ✔ initStatData retires 天道.缓和');
    } else if (!idx.includes(newInit)) {
        replaceOnce(resourceLine, `${resourceLine}\n        ${newInit}`, 'initStatData seeds tiandao state');
    }

    const oldNormalizeTail = `caseId: sd['天道']['案'] ?? '', mitigated: num(sd['天道']['缓和']),`;
    const newNormalizeTail = `caseId: sd['天道']['案'] ?? '',`;
    if (idx.includes(oldNormalizeTail)) {
        idx = idx.replace(oldNormalizeTail, newNormalizeTail);
        console.log('  ✔ normalizeStatData stops exposing mitigation count');
    }
    if (!idx.includes('tiandao: sd[\'天道\']')) {
        const wheelLine = `        wheel: sd['轮盘'] && typeof sd['轮盘'] === 'object' ? { open: !!sd['轮盘']['开'], next: num(sd['轮盘']['下次']) } : null,`;
        const insert = wheelLine + "\n        // 天道纠正也是模型自记状态：只进门线回显，不开新 UI；平息时省略不占注意力\n        tiandao: sd['天道'] && typeof sd['天道'] === 'object' ? {\n            state: sd['天道']['状态'] ?? '', reason: sd['天道']['事由'] ?? '', start: num(sd['天道']['起']),\n            caseId: sd['天道']['案'] ?? '',\n        } : null,";
        replaceOnce(wheelLine, insert, 'normalizeStatData exposes tiandao state');
    }

    const beforeGate = idx;
    idx = idx.replace(/\$\{td\.mitigated \? `·缓\$\{td\.mitigated\}石` : ''\}/, '');
    if (idx !== beforeGate) console.log('  ✔ gateLine drops 缓n石');
    if (!idx.includes('const td = model.tiandao;')) {
        const packLine = "    const packSeg = `｜行囊(新增下标${rawItems.length}):${liveItems.length ? liveItems.slice(0, 8).map(x => `${x.idx}${String(x.it.name || '').slice(0, 10)}`).join('、') + (liveItems.length > 8 ? ` 等${liveItems.length}件` : '') : '空'}`;";
        const bt = String.fromCharCode(96);
        const tdLine = "    const td = model.tiandao;\n    const tdSeg = td && td.state && td.state !== '平静' ? "
            + bt + "｜天道:${td.state}${td.caseId ? " + bt + "·${td.caseId}" + bt + " : ''}" + bt + " : '';";
        replaceOnce(packLine, `${packLine}\n${tdLine}`, 'gateLine derives tiandao segment');
    }
    if (!idx.includes('${packSeg}${tdSeg}')) {
        const oldReturn = "    return `【主线：${a ? `${a.arc}·${a.phase}` : '本年无事'}｜待回话：${due}${ev}${dutySeg}${wireSeg}${packSeg}${sectIds ? `｜山门事：${sectIds}` : ''}${flags.length ? `｜${flags.join('·')}` : ''}】`;";
        const newReturn = "    return `【主线：${a ? `${a.arc}·${a.phase}` : '本年无事'}｜待回话：${due}${ev}${dutySeg}${wireSeg}${packSeg}${tdSeg}${sectIds ? `｜山门事：${sectIds}` : ''}${flags.length ? `｜${flags.join('·')}` : ''}】`;";
        replaceOnce(oldReturn, newReturn, 'gateLine injects active tiandao state');
    }

    for (const retired of [oldInit, oldNormalizeTail, 'mitigated', 'stat_data.天道.缓和']) {
        if (idx.includes(retired)) throw new Error(`retired mitigation mechanism remains in index.js: ${retired}`);
    }
    if (!idx.includes(newInit) || !idx.includes('tiandao: sd[\'天道\']') || !idx.includes('｜天道:')) {
        throw new Error('tiandao CardApp patch incomplete');
    }
    return idx;
}

function rebuildJsr(bundle, idx) {
    const cardStart = bundle.indexOf('/**\n * 《{{宗门名}}总簿》CardApp — 案头 v2');
    const bootStart = bundle.indexOf('// ============ bootstrap ============');
    if (cardStart < 0 || bootStart < 0 || cardStart >= bootStart) throw new Error('JSR card-code section boundaries not found');
    const cardCode = idx.replace('export async function init(', 'async function init(');
    if (cardCode === idx) throw new Error('export strip failed');
    return bundle.slice(0, cardStart) + cardCode.trimEnd() + '\n\n\n' + bundle.slice(bootStart);
}

function writeCardPng(originalPng, card) {
    const te = new TextEncoder();
    const td = new TextDecoder('latin1');
    const kwOf = (data) => td.decode(data.subarray(0, data.indexOf(0)));
    const chunks = parsePngChunks(originalPng).filter(c => {
        if (c.name !== 'tEXt') return true;
        const kw = kwOf(c.data).toLowerCase();
        return kw !== 'chara' && kw !== 'ccv3';
    });
    const iend = chunks.pop();
    if (iend?.name !== 'IEND') throw new Error('PNG missing IEND');
    chunks.push(encodeTextChunk('chara', u8ToBase64(te.encode(JSON.stringify(card)))), iend);
    return encodePngChunks(chunks);
}

function syncManifest(worldText) {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    const bytes = Buffer.byteLength(worldText, 'utf8');
    const sha256 = crypto.createHash('sha256').update(worldText, 'utf8').digest('hex');
    manifest.payload ??= {};
    manifest.payload[WORLD_REL] = { sha256, bytes };
    return JSON.stringify(manifest, null, 2) + '\n';
}

const png = fs.readFileSync(PNG);
const card = JSON.parse(readCardFromPng(png));
const embeddedEntry = card?.data?.character_book?.entries?.find(e => Number(e.id) === TIANDAO_UID);
if (!embeddedEntry) throw new Error('embedded tiandao entry 948 missing');
embeddedEntry.content = patchTiandaoContent(String(embeddedEntry.content ?? ''));
embeddedEntry.constant = true;
embeddedEntry.extensions ??= {};
embeddedEntry.extensions.ignore_budget = true;

card.data.extensions.card_app.files['index.js'] = patchIndex(String(card.data.extensions.card_app.files['index.js'] ?? ''));
const idx = card.data.extensions.card_app.files['index.js'];
const scriptA = card.data.extensions.tavern_helper?.scripts?.[0];
const scriptB = card.data.extensions.TavernHelper_scripts?.[0];
if (!scriptA || !scriptB) throw new Error('JSR script copies missing');
const rebuilt = rebuildJsr(String(scriptA.content), idx);
scriptA.content = rebuilt;
scriptB.content = rebuilt;
if (scriptA.content !== scriptB.content) throw new Error('JSR copies diverged after rebuild');

const world = JSON.parse(fs.readFileSync(WORLD, 'utf8'));
const seedEntry = Object.values(world.entries ?? {}).find(e => Number(e.uid) === TIANDAO_UID);
if (!seedEntry) throw new Error('seed tiandao entry 948 missing');
seedEntry.content = patchTiandaoContent(String(seedEntry.content ?? ''));
seedEntry.constant = true;
seedEntry.ignoreBudget = true;
if (seedEntry.content !== embeddedEntry.content) throw new Error('embedded/seed tiandao contents diverged');
const worldText = JSON.stringify(world, null, 4) + '\n';
const manifestText = syncManifest(worldText);

if (!CHECK) {
    fs.writeFileSync(PNG, writeCardPng(png, card));
    fs.writeFileSync(WORLD, worldText);
    fs.writeFileSync(MANIFEST, manifestText);
    console.log('wrote patched PNG + seeded world + seed manifest');
} else {
    console.log('--check: patch inputs verified without writing');
}

console.log('tiandao patch markers:', {
    constant: embeddedEntry.constant === true && seedEntry.constant === true,
    ignoreBudget: embeddedEntry.extensions?.ignore_budget === true && seedEntry.ignoreBudget === true,
    compensation: embeddedEntry.content.includes('【偿业：天道不收钱】'),
    highBar: embeddedEntry.content.includes(HIGH_BAR_PRINCIPLE),
    funFirstCompensation: embeddedEntry.content.includes('封存物可成为后续钥匙'),
    noSpiritStoneCounter: !embeddedEntry.content.includes('stat_data.天道.缓和') && !idx.includes('mitigated'),
    chosenOneCondition: embeddedEntry.content.includes('若世界意志围剿仍压不住玩家，才把 状态 改成 \'天命之子\''),
    indexTiandao: idx.includes('tiandao: sd[\'天道\']'),
    gate: idx.includes('｜天道:'),
    manifestSynced: JSON.parse(manifestText).payload[WORLD_REL].sha256 === crypto.createHash('sha256').update(worldText, 'utf8').digest('hex'),
});
