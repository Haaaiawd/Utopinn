#!/usr/bin/env node
/**
 * patch-tiandao-card.mjs — apply the tiandao trigger/mitigation patch to the
 * starter card PNG and its seeded world book, then rebuild the JSR copy from
 * the same CardApp index.js payload.
 *
 * Source layout in this worktree: the card PNG is the source of truth (the
 * historical work/掌门卡 workspace is absent). The script is idempotent and
 * verifies that embedded book + seeded world stay in sync.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCardFromPng, parsePngChunks, encodePngChunks, encodeTextChunk, u8ToBase64 } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');
const WORLD = path.join(ROOT, 'apps/server/default/_seed/worlds/我没想当掌门啊｜世界书 v1.8.json');
const CHECK = process.argv.includes('--check');
const TIANDAO_UID = 948;
const RULE_MARK = '【哨戒落账：常驻尺，不等于已触发】';

const INSERT = `${RULE_MARK}
本条常驻只为让叙事者每轮衡量是否越界，不等于已经触发。普通「俺寻思」、玩梗、奇葩产业、局部乌龙、钻制度空子，照常成立并由世界自我修正，不得借天道惩罚。只有玩家实际行动已经满足三大禁区之一，才宣布触发；触发当轮必须写清是哪条禁区、阶段一如何真实落地（断市、通缉、陌生修士敌视、公署施压，核心亲信除外），并用 _.set 落账，不许只提名词：
_.set('stat_data.天道',{'状态':'青州皆敌','事由':'<具体禁区>','起':<触发日>,'案':'D<触发日>-<短名>','缓和':0});
若 stat_data.天道.案 仍是同一场，禁止重复宣布、重复收费。若世界意志围剿仍压不住玩家，才把 状态 改成 '天命之子' 并写出七日保护期与巅峰对决倒计时；未越红线则保持 '平静'。

【破财消灾：灵石可缓和，不可抹账】
触发后玩家可明确选择花钱：供奉天地、赔偿受灾者、委托大派作法赎罪，任选其一写成故事。首轮至少 100 灵石才有明显缓和，钱必须真实从 stat_data.资源.灵石 扣成扣除后的新余额，并同轮写 _.set('stat_data.天道.缓和',<本场累计已付灵石>); 少于 100 只能买短暂喘息。
效果是把「全域疯狂围杀」压成排斥、断市、通缉、高价黑市与大派施压；尚未催生天命之子时可推迟至多七天或削弱外援。已诞生的天命之子不能买没，只能争取谈判窗口。无论花多少，严重越界至少保留一项真实代价；同一场「案」的已付缓和按 stat_data.天道.缓和 累计辨认，重生成/换分支重放时不得再次扣同一笔。玩家不花钱就按原双重惩戒推进；花钱与不花钱必须能从余额与 缓和 数看出差别。

`;

function patchTiandaoContent(content) {
    const wrongEscalation = '玩家仍压不住世界意志，才把 状态 改成 \'天命之子\'';
    const rightEscalation = '若世界意志围剿仍压不住玩家，才把 状态 改成 \'天命之子\'';
    if (content.includes(RULE_MARK)) {
        if (content.includes(wrongEscalation)) {
            return content.replace(wrongEscalation, rightEscalation);
        }
        if (!content.includes(rightEscalation)) {
            throw new Error('tiandao marker present but the Chosen One escalation condition is missing');
        }
        return content;
    }
    const anchor = '【终极造化：降伏天道，至高自由】';
    const hits = content.split(anchor).length - 1;
    if (hits !== 1) throw new Error(`tiandao anchor expected once, got ${hits}`);
    return content.replace(anchor, INSERT + anchor);
}

function patchIndex(indexSource) {
    let idx = indexSource;
    const rep = (from, to, tag) => {
        if (idx.includes(to)) { console.log(`  · ${tag} already present`); return; }
        const hits = idx.split(from).length - 1;
        if (hits !== 1) throw new Error(`[${tag}] expected exactly 1 occurrence, found ${hits}`);
        idx = idx.replace(from, to);
        console.log(`  ✔ ${tag}`);
    };
    rep(
        `'资源': { '灵石': 310, '声望': 6, '士气': 60 },`,
        `'资源': { '灵石': 310, '声望': 6, '士气': 60 },\n        '天道': { '状态': '平静', '事由': '', '起': 0, '案': '', '缓和': 0 },`,
        'initStatData seeds tiandao state');
    rep(
        `        wheel: sd['轮盘'] && typeof sd['轮盘'] === 'object' ? { open: !!sd['轮盘']['开'], next: num(sd['轮盘']['下次']) } : null,`,
        `        wheel: sd['轮盘'] && typeof sd['轮盘'] === 'object' ? { open: !!sd['轮盘']['开'], next: num(sd['轮盘']['下次']) } : null,\n        // 天道纠正也是模型自记状态：只进门线回显，不开新 UI；平息时省略不占注意力\n        tiandao: sd['天道'] && typeof sd['天道'] === 'object' ? {\n            state: sd['天道']['状态'] ?? '', reason: sd['天道']['事由'] ?? '', start: num(sd['天道']['起']),\n            caseId: sd['天道']['案'] ?? '', mitigated: num(sd['天道']['缓和']),\n        } : null,`,
        'normalizeStatData exposes tiandao state');
    rep(
        `    const packSeg = \`｜行囊(新增下标\${rawItems.length}):\${liveItems.length ? liveItems.slice(0, 8).map(x => \`\${x.idx}\${String(x.it.name || '').slice(0, 10)}\`).join('、') + (liveItems.length > 8 ? \` 等\${liveItems.length}件\` : '') : '空'}\`;`,
        `    const packSeg = \`｜行囊(新增下标\${rawItems.length}):\${liveItems.length ? liveItems.slice(0, 8).map(x => \`\${x.idx}\${String(x.it.name || '').slice(0, 10)}\`).join('、') + (liveItems.length > 8 ? \` 等\${liveItems.length}件\` : '') : '空'}\`;\n    const td = model.tiandao;\n    const tdSeg = td && td.state && td.state !== '平静' ? \`｜天道:\${td.state}\${td.caseId ? \`·\${td.caseId}\` : ''}\${td.mitigated ? \`·缓\${td.mitigated}石\` : ''}\` : '';`,
        'gateLine derives tiandao segment');
    rep(
        `    return \`【主线：\${a ? \`\${a.arc}·\${a.phase}\` : '本年无事'}｜待回话：\${due}\${ev}\${dutySeg}\${wireSeg}\${packSeg}\${sectIds ? \`｜山门事：\${sectIds}\` : ''}\${flags.length ? \`｜\${flags.join('·')}\` : ''}】\`;`,
        `    return \`【主线：\${a ? \`\${a.arc}·\${a.phase}\` : '本年无事'}｜待回话：\${due}\${ev}\${dutySeg}\${wireSeg}\${packSeg}\${tdSeg}\${sectIds ? \`｜山门事：\${sectIds}\` : ''}\${flags.length ? \`｜\${flags.join('·')}\` : ''}】\`;`,
        'gateLine injects active tiandao state');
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

const worldText = fs.readFileSync(WORLD, 'utf8');
const world = JSON.parse(worldText);
const seedEntry = Object.values(world.entries ?? {}).find(e => Number(e.uid) === TIANDAO_UID);
if (!seedEntry) throw new Error('seed tiandao entry 948 missing');
seedEntry.content = patchTiandaoContent(String(seedEntry.content ?? ''));
seedEntry.constant = true;
seedEntry.ignoreBudget = true;
if (seedEntry.content !== embeddedEntry.content) throw new Error('embedded/seed tiandao contents diverged');

if (!CHECK) {
    fs.writeFileSync(PNG, writeCardPng(png, card));
    fs.writeFileSync(WORLD, JSON.stringify(world, null, 4) + '\n');
    console.log('wrote patched PNG + seeded world');
} else {
    console.log('--check: patch inputs verified without writing');
}

console.log('tiandao patch markers:', {
    constant: embeddedEntry.constant === true && seedEntry.constant === true,
    ignoreBudget: embeddedEntry.extensions?.ignore_budget === true && seedEntry.ignoreBudget === true,
    rule: embeddedEntry.content.includes(RULE_MARK),
    chosenOneCondition: embeddedEntry.content.includes('若世界意志围剿仍压不住玩家，才把 状态 改成 \'天命之子\''),
    indexTiandao: idx.includes('tiandao: sd[\'天道\']'),
    gate: idx.includes('｜天道:'),
});
