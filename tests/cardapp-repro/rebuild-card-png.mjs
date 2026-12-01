#!/usr/bin/env node
/**
 * rebuild-card-png.mjs — surgical re-pack of the starter card PNG.
 *
 * The card ships as a single source of truth inside
 * apps/server/default/scaffold/characters/我没想当掌门啊.png (chara tEXt).
 * The card workspace (work/掌门卡/02_card_工作区/) is not part of this
 * worktree, so edits are applied by patching the embedded payloads in
 * place and re-writing the tEXt chunk — image bytes pass through
 * writeCardToPng untouched (verified byte-identical below).
 *
 * What it patches (Devin Review PR #81, launcher-lifecycle finding):
 *   1. card_app.files['index.js'] — zb-ovlcss launcher/fold rules scoped to
 *      the container's actual open state; overlay watchdog keeps the
 *      launcher/fold as later siblings of the container so the sibling
 *      selectors work.
 *   2. card_app.files['style.css'] — drop the body.zb-app-open launcher
 *      rule; visibility derives from #zb-wrap.open only.
 *   3. The JSR bundle (extensions.tavern_helper.scripts[0].content AND
 *      extensions.TavernHelper_scripts[0].content — must stay identical):
 *      - window.__ZB_CSS rebuilt from patched style.css,
 *      - shim: zombie sweep + pagehide teardown now clear the body marker;
 *        init re-syncs the marker to the wrap's open class; the launcher is
 *        always re-appended after the wrap (sibling-selector order) and the
 *        watchdog self-heals the marker to wrap.open,
 *      - the embedded card code is re-based onto the patched index.js
 *        (previously it was an older copy that also missed the wire fixes).
 *
 * Run:  node tests/cardapp-repro/rebuild-card-png.mjs [--check]
 *   --check  dry run: on an unpatched card, apply patches + run every
 *            assertion without writing; on an already-patched card,
 *            verify the on-disk PNG carries the fixes (idempotent check).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCardFromPng, parsePngChunks, encodePngChunks, encodeTextChunk, u8ToBase64 } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');
const CHECK = process.argv.includes('--check');

const rep = (src, from, to, tag) => {
    const hits = src.split(from).length - 1;
    if (hits !== 1) throw new Error(`[${tag}] expected exactly 1 occurrence, found ${hits}: ${from.slice(0, 90)}`);
    console.log(`  ✔ ${tag}`);
    return src.replace(from, to);
};

const png = fs.readFileSync(PNG);
const card = JSON.parse(readCardFromPng(png));
const ext = card?.data?.extensions;
if (!ext?.card_app?.files) throw new Error('card_app.files missing');
const scriptsA = ext.tavern_helper?.scripts;
const scriptsB = ext.TavernHelper_scripts;
if (!Array.isArray(scriptsA) || !Array.isArray(scriptsB)) throw new Error('script copies missing');
if (scriptsA[0].content !== scriptsB[0].content) throw new Error('tavern_helper.scripts[0] !== TavernHelper_scripts[0] — already diverged');
const bundle = scriptsA[0].content;

const PATCHED_MARK = '#card-app-container.zb-ovl.open~#zb-launch';
const alreadyPatched = String(ext.card_app.files['index.js'] ?? '').includes(PATCHED_MARK);
if (alreadyPatched && !CHECK) {
    console.log('card already carries the patch — nothing to do (use --check to verify)');
    process.exit(0);
}
if (alreadyPatched && CHECK) {
    // Verify the on-disk PNG directly: byte-identical script copies, patch
    // markers present, stale rules gone, manifest intact.
    console.log('card already patched — verifying on-disk PNG');
    const b0 = scriptsA[0].content;
    const idxNow = ext.card_app.files['index.js'];
    const cssNow = ext.card_app.files['style.css'];
    const fails = [];
    const ck = (ok, msg) => { console.log(`  ${ok ? '✔' : '✘'} ${msg}`); if (!ok) fails.push(msg); };
    ck(b0 === scriptsB[0].content, 'both embedded script copies byte-identical');
    ck(idxNow.includes(PATCHED_MARK), 'index.js: launcher rule scoped to container overlay open');
    ck(!idxNow.includes('body.zb-app-open #zb-launch'), 'index.js: no body-marker launcher rule');
    ck(!cssNow.includes('body.zb-app-open #zb-launch'), 'style.css: no body-marker launcher rule');
    ck(cssNow.includes('#zb-wrap.open~#zb-launch{display:none!important}'), 'style.css: launcher keyed to wrap.open only');
    ck(b0.includes("doc.body?.classList.remove('zb-app-open')"), 'bundle shim teardowns clear the body marker');
    ck(b0.includes("doc.body?.classList.toggle('zb-app-open', wrap.classList.contains('open'))"), 'bundle watchdog self-heals the marker');
    ck(b0.includes('setWrapOpen(wrap.classList.contains(\'open\'))'), 'bundle init re-syncs marker to wrap.open');
    ck(b0.includes('judgedUserFloors'), 'bundle card code carries the wire fixes');
    ck(!b0.includes('body.zb-app-open #zb-launch'), 'bundle CSS no longer hides launcher via body marker');
    try { new Function(b0); ck(true, 'bundle parses as a classic script'); }
    catch (e) { ck(false, `bundle syntax: ${e.message}`); }
    ck(Object.keys(ext.card_app.files).length === 71, `card_app.files count still 71 (got ${Object.keys(ext.card_app.files).length})`);
    ck(ext.card_app.manifest?.stateNamespaces?.includes?.('zongmen_ui') || JSON.stringify(ext.card_app).includes('zongmen_ui'), 'zongmen_ui namespace declared');
    ck(png.length > 9_000_000 && png.length < 10_000_000, `PNG size stays near original (${png.length} B)`);
    if (fails.length) { console.error(`\n${fails.length} verification failure(s)`); process.exit(1); }
    console.log('\nalready-patched card verified — all checks passed');
    process.exit(0);
}

// ---------- 1. index.js ----------
console.log('patching card_app.files/index.js');
let idx = ext.card_app.files['index.js'];
idx = rep(idx,
    'body.zb-app-open #zb-launch{display:none!important}',
    '#card-app-container.zb-ovl.open~#zb-launch{display:none!important}',
    'launcher hides only while the container overlay is open');
idx = rep(idx,
    'body.zb-app-open #zb-fold{display:block!important}',
    '#card-app-container.zb-ovl.open~#zb-fold{display:block!important}',
    'fold shows only while the container overlay is open');
idx = rep(idx,
    `            if (!launch.isConnected) (doc.body || doc.documentElement).appendChild(launch);
            if (!fold.isConnected) (doc.body || doc.documentElement).appendChild(fold);
            if (c.parentNode !== (doc.body || doc.documentElement)) (doc.body || doc.documentElement).appendChild(c);`,
    `            if (c.parentNode !== (doc.body || doc.documentElement)) (doc.body || doc.documentElement).appendChild(c);
            // 兄弟选择器 .zb-ovl.open~#zb-launch/#zb-fold 按 DOM 序生效——容器若被重挂到末尾，
            // 必须把浮钮/收起再送回它后面，否则案头开着浮钮也不藏。
            (doc.body || doc.documentElement).append(launch, fold);`,
    'overlay watchdog keeps launcher/fold after the container');

// ---------- 2. style.css ----------
console.log('patching card_app.files/style.css');
let css = ext.card_app.files['style.css'];
css = rep(css,
    'body.zb-app-open #zb-launch,#zb-wrap.open~#zb-launch{display:none!important}',
    '#zb-wrap.open~#zb-launch{display:none!important}',
    'launcher visibility derives from wrap.open alone (body marker can no longer hide it)');

// ---------- 3. JSR bundle ----------
console.log('patching JSR bundle');
const cssStart = bundle.indexOf('window.__ZB_CSS = ');
const cssLineEnd = bundle.indexOf('\n', cssStart);
const shimStart = bundle.indexOf('function buildJsrCtx()');
const cardStart = bundle.indexOf('/**\n * 《{{宗门名}}总簿》CardApp — 案头 v2');
const bootStart = bundle.indexOf('// ============ bootstrap ============');
if (cssStart < 0 || cssLineEnd < 0 || shimStart < 0 || cardStart < 0 || bootStart < 0 || !(cssStart < cssLineEnd && cssLineEnd < shimStart && shimStart < cardStart && cardStart < bootStart)) {
    throw new Error('bundle section boundaries not found / out of order');
}
let shim = bundle.slice(shimStart, cardStart);
shim = rep(shim,
    `if (P.__ZB_PID !== window.__ZB_PID && !prevAlive) { try { ['zb-wrap', 'zb-launch', 'zb-style'].forEach(id => doc.getElementById(id)?.remove()); } catch { } }`,
    `if (P.__ZB_PID !== window.__ZB_PID && !prevAlive) { try { ['zb-wrap', 'zb-launch', 'zb-style'].forEach(id => doc.getElementById(id)?.remove()); doc.body?.classList.remove('zb-app-open'); } catch { } }`,
    'zombie sweep also clears the body marker');
shim = rep(shim,
    `    let btn = doc.getElementById('zb-launch');
    if (!btn) {
        btn = doc.createElement('div');
        btn.id = 'zb-launch';
        btn.innerHTML = '<span>总<br>簿</span>';
        btn.title = '本宗总簿';
        doc.body.appendChild(btn);
    }`,
    `    // 体级标记与案头态归零同步——上任 iframe 死得急（没发 pagehide）残存的 zb-app-open 在此清零
    setWrapOpen(wrap.classList.contains('open'));
    let btn = doc.getElementById('zb-launch');
    if (!btn) {
        btn = doc.createElement('div');
        btn.id = 'zb-launch';
        btn.innerHTML = '<span>总<br>簿</span>';
        btn.title = '本宗总簿';
    }
    doc.body?.appendChild(btn);   // 恒置末尾：#zb-wrap.open~#zb-launch 兄弟选择器要求浮钮排在案头之后`,
    'init re-syncs marker to wrap.open; launcher always lands after the wrap');
shim = rep(shim,
    `            if (!e.persisted) {
                P.__ZB_WIN = null;
                ['zb-wrap', 'zb-launch', 'zb-style'].forEach(id => doc.getElementById(id)?.remove());
            }`,
    `            if (!e.persisted) {
                P.__ZB_WIN = null;
                ['zb-wrap', 'zb-launch', 'zb-style'].forEach(id => doc.getElementById(id)?.remove());
                doc.body?.classList.remove('zb-app-open');   // 体级标记连带清——残存会让下一任 iframe 的浮钮永隐
            }`,
    'pagehide teardown clears the body marker it owns');
shim = rep(shim,
    `                if (!wrap.isConnected) (doc.body || doc.documentElement).appendChild(wrap);
                if (!btn.isConnected) (doc.body || doc.documentElement).appendChild(btn);`,
    `                if (!wrap.isConnected) (doc.body || doc.documentElement).appendChild(wrap);
                (doc.body || doc.documentElement).appendChild(btn);   // 恒置末尾：兄弟选择器按 DOM 序生效
                doc.body?.classList.toggle('zb-app-open', wrap.classList.contains('open'));   // 标记自愈：恒等于 wrap.open 现场值`,
    'watchdog keeps launcher after wrap and self-heals the marker');

// Re-base the embedded card code onto the patched index.js (the bundle's
// copy predates the wire fixes; the only transform is stripping `export`).
const cardCode = idx.replace('export async function init(', 'async function init(');
if (cardCode === idx) throw new Error('export strip failed — bundle expects `export async function init(`');
if (!cardCode.startsWith('/**\n * 《{{宗门名}}总簿》CardApp')) throw new Error('index.js header moved — cardStart marker stale');

const newBundle = bundle.slice(0, cssStart)
    + 'window.__ZB_CSS = ' + JSON.stringify(css) + ';'
    + bundle.slice(cssLineEnd, shimStart)
    + shim
    + cardCode.trimEnd() + '\n\n\n'
    + bundle.slice(bootStart);

// ---------- 4. write back ----------
ext.card_app.files['index.js'] = idx;
ext.card_app.files['style.css'] = css;
scriptsA[0].content = newBundle;
scriptsB[0].content = newBundle;
for (const s of [scriptsA[0], scriptsB[0]]) {
    for (const k of ['id', 'name']) s[k] = s[k]; // no-op, documents the untouched fields
}

// Splice a single `chara` tEXt chunk, matching the shipped layout exactly.
// (writeCardToPng would additionally emit a `ccv3` relabel — same payload
// twice, ~8MB of dead weight on a scaffold asset.)
const te = new TextEncoder();
const td = new TextDecoder('latin1');
const kwOf = (data) => td.decode(data.subarray(0, data.indexOf(0)));
const chunks = parsePngChunks(png).filter(c => {
    if (c.name !== 'tEXt') return true;
    const kw = kwOf(c.data).toLowerCase();
    return kw !== 'chara' && kw !== 'ccv3';
});
const iend = chunks.pop();
if (iend?.name !== 'IEND') throw new Error('PNG missing IEND');
chunks.push(encodeTextChunk('chara', u8ToBase64(te.encode(JSON.stringify(card)))), iend);
const out = encodePngChunks(chunks);
if (!CHECK) {
    fs.writeFileSync(PNG, out);
    console.log(`\nwrote ${PNG} (${out.length} bytes, was ${png.length})`);
} else {
    console.log('\n--check: not writing');
}

// ---------- 5. verify the round-trip ----------
const verify = JSON.parse(readCardFromPng(out));
const ve = verify.data.extensions;
const fails = [];
const ck = (ok, msg) => { console.log(`  ${ok ? '✔' : '✘'} ${msg}`); if (!ok) fails.push(msg); };
ck(ve.tavern_helper.scripts[0].content === ve.TavernHelper_scripts[0].content, 'both embedded script copies byte-identical');
ck(ve.tavern_helper.scripts[0].content === newBundle, 'script copy == regenerated bundle');
ck(ve.card_app.files['index.js'] === idx, 'index.js round-trips');
ck(ve.card_app.files['style.css'] === css, 'style.css round-trips');
ck(Object.keys(ve.card_app.files).length === 71, `file count still 71 (got ${Object.keys(ve.card_app.files).length})`);
ck(!css.includes('body.zb-app-open #zb-launch'), 'style.css no longer hides launcher via body marker');
ck(newBundle.includes("#zb-wrap.open~#zb-launch{display:none!important}"), 'bundle CSS has overlay-scoped launcher rule');
ck(!newBundle.includes('body.zb-app-open #zb-launch'), 'bundle CSS no longer hides launcher via body marker');
ck(shim.includes("doc.body?.classList.remove('zb-app-open')"), 'shim teardowns clear marker');
ck(shim.includes("doc.body?.classList.toggle('zb-app-open', wrap.classList.contains('open'))"), 'watchdog self-heals marker');
ck(newBundle.includes('judgedUserFloors'), 'bundle card code now carries the wire fixes');
try { new Function(newBundle); ck(true, 'regenerated bundle parses as a classic script'); }
catch (e) { ck(false, `bundle syntax: ${e.message}`); }
ck(ve.card_app.manifest?.stateNamespaces?.includes?.('zongmen_ui') || JSON.stringify(ve.card_app).includes('zongmen_ui'), 'zongmen_ui namespace still declared');
// image chunks byte-identical (only the tEXt payload may differ)
const stripText = (b0) => {
    const b = Buffer.from(b0.buffer ?? b0, b0.byteOffset ?? 0, b0.byteLength ?? b0.length);
    const chunks = []; let p = 8;
    while (p < b.length) {
        const len = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8);
        if (type !== 'tEXt') chunks.push(b.slice(p, p + 12 + len));
        p += 12 + len;
    }
    return Buffer.concat(chunks);
};
ck(stripText(png).equals(stripText(out)), 'non-tEXt PNG chunks byte-identical (image untouched)');
ck(Math.abs(out.length - png.length) < png.length, `size stays sane (${out.length} vs ${png.length})`);
if (fails.length) { console.error(`\n${fails.length} verification failure(s)`); process.exit(1); }
console.log('\nall checks passed');
