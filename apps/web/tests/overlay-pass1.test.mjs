/**
 * Raw-UI pass 1 (B09/B10/B15 + native-control sweep) promise locks.
 *
 * Source-level locks + executable contract extraction — same pattern as
 * overlay-focus.test.mjs / cmdk-scope.test.mjs. Pins:
 *  - B09: Cmdk Escape closes (one keypress, one layer), focus returns to
 *    the trigger, dialog semantics + Tab trap; group cancel uses a real
 *    localized key instead of the missing `ov.char.cancel`.
 *  - B10 (overlays part): mobile settings tab row exposes a
 *    non-blocking scroll cue driven by resolveScrollEdgeCue.
 *  - B15: the ST migration tab declares "scan is read-only, import needs
 *    files" and links back to the files tab.
 *  - Sweep: icon-only buttons get accessible names, sh-switch toggles get
 *    switch semantics, outline-suppressed fields get a focus ring.
 *
 * Run: node --test apps/web/tests/overlay-pass1.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const SRC = new URL('../src/', import.meta.url).pathname;
const overlays = readFileSync(join(SRC, 'components/shell/Overlays.tsx'), 'utf8');
const shell = readFileSync(join(SRC, 'features/shell.ts'), 'utf8');
const require = createRequire(import.meta.url);
const ts = require('typescript');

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

function extractExportedFunction(src, name) {
    const sourceFile = ts.createSourceFile('Overlays.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let found = null;
    const visit = (node) => {
        if (ts.isFunctionDeclaration(node)
            && node.name?.text === name
            && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
            found = node.getText(sourceFile);
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    assert.ok(found, `${name} must be exported for executable contract tests`);
    return found;
}

async function importExtracted(name) {
    const source = extractExportedFunction(overlays, name);
    const js = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    }).outputText;
    return import(`data:text/javascript,${encodeURIComponent(js)}`);
}

function componentSlice(startMarker, endMarker) {
    const start = overlays.indexOf(startMarker);
    assert.notEqual(start, -1, `missing marker ${startMarker}`);
    const end = endMarker ? overlays.indexOf(endMarker, start) : overlays.length;
    assert.notEqual(end, -1, `missing end marker ${endMarker}`);
    return overlays.slice(start, end);
}

/* ---------- B09: Cmdk Escape + focus restore ---------- */

const cmdk = componentSlice('export function Cmdk()', '/* -----');

test('B09: Escape closes cmdk once and cannot fall through to a lower layer in the same keypress', () => {
    assert.match(cmdk, /e\.key !== 'Escape' \|\| e\.defaultPrevented/, 'cmdk must respect already-consumed Escape');
    assert.match(cmdk, /e\.preventDefault\(\)/, 'cmdk Escape must mark the event consumed');
    assert.match(cmdk, /e\.stopPropagation\(\)/, 'cmdk Escape must not reach window-level listeners of lower layers');
    assert.match(cmdk, /s\.setCmdkOpen\(false\)/, 'cmdk Escape must actually close');
});

test('B09/review: closing cmdk uses the shared modal focus owner with visible-label fallbacks', () => {
    assert.match(cmdk, /useOverlayModalFocus\(\{/, 'cmdk must use the shared modal focus owner');
    assert.match(cmdk, /open: s\.cmdkOpen/, 'cmdk focus ownership tracks the real open state');
    assert.match(cmdk, /initialFocus: 'input'/, 'cmdk initial focus remains the query input');
    assert.match(cmdk, /fallbackLabels: \[t\('chrome\.search'\), t\('chrome\.toggleSidebar'\), t\('mob\.menu'\)\]/, 'hidden search buttons must fall through to a visible sidebar/menu control');
    assert.match(overlays, /function restoreOverlayFocus\(trigger: HTMLElement \| null, fallbackLabels: string\[\]\)/, 'shared restore path must exist');
    assert.match(overlays, /canRestoreFocus\(trigger\)/, 'focus restore must validate the recorded trigger');
    assert.match(overlays, /firstVisibleFocusableControl\(\)/, 'last-ditch restore target must be a visible control');
});

test('review 0002: cmdk has a real localized in-dialog close button', () => {
    assert.match(cmdk, /<button type="button" className="ghost-btn h-7 w-7 shrink-0" title=\{t\('wb\.close'\)\} aria-label=\{t\('wb\.close'\)\} onClick=\{\(\) => s\.setCmdkOpen\(false\)\}>/);
    assert.ok(cmdk.indexOf(`aria-label={t('wb.close')}`) > cmdk.indexOf('>ESC</span>'), 'close button is rendered in the cmdk header next to the ESC hint');
});

test('review 0001: every aria-modal product dialog is owned by the modal focus stack', () => {
    const hooks = (overlays.match(/useOverlayModalFocus\(\{/g) ?? []).length;
    assert.ok(hooks >= 7, `expected settings(desktop+mobile)/import/char/new-chat/group/cmdk focus hooks, found ${hooks}`);
    for (const marker of ['function ImportModal', 'function CharEditorModal', 'function NewChatModal', 'function GroupModal', 'function SettingsSheet', 'function MobileSettingsSheet', 'export function Cmdk']) {
        const start = overlays.indexOf(marker);
        assert.notEqual(start, -1, `${marker} must exist`);
        const slice = overlays.slice(start, start + 12000);
        assert.match(slice, /useOverlayModalFocus\(\{/, `${marker} must register with the focus owner`);
        assert.match(slice, /ref=\{dialogRef\}/, `${marker} must expose its dialog root to the focus owner`);
    }
    assert.match(overlays, /document\.addEventListener\('keydown', onKeyDown, true\)/, 'top modal must trap Tab even when focus starts outside the dialog');
    assert.match(overlays, /overlayModalLayerIsTop\(key\)/, 'only the top layer may own focus');
});

test('review 0003: restore visibility rejects clipped, opacity/pointer-hidden and unhittable controls', () => {
    const start = overlays.indexOf('function canRestoreFocus');
    const end = overlays.indexOf('function fallbackOverlayTrigger', start);
    assert.ok(start >= 0 && end > start, 'canRestoreFocus block must exist');
    const fn = overlays.slice(start, end);
    assert.match(fn, /style\.pointerEvents === 'none'/);
    assert.match(fn, /hasVisibleOpacity\(el\)/);
    assert.match(fn, /rect\.width <= 1 \|\| rect\.height <= 1/);
    assert.match(fn, /document\.elementFromPoint\(x, y\)/);
    assert.match(fn, /hit === el \|\| el\.contains\(hit\)/);
    assert.equal(fn.includes('hit.contains(el)'), false, 'an ancestor hit means the control itself is clipped/covered and must not count as visible');
});

test('B09: cmdk is a real labelled dialog with a Tab focus loop and labelled input', () => {
    assert.match(cmdk, /role="dialog"/);
    assert.match(cmdk, /aria-modal="true"/);
    assert.match(cmdk, /aria-label=\{t\('chrome\.search'\)\}/);
    assert.match(cmdk, /data-cmdk-root/);
    assert.match(cmdk, /onKeyDown=\{trapOverlayTabKey\}/, 'cmdk keeps the shared overlay Tab trap');
    assert.match(cmdk, /tabIndex=\{-1\}/, 'dialog root needs a programmatic focus fallback');
});

test('B09: group create cancel uses the localized stage.edit.cancel key, not the missing ov.char.cancel', () => {
    assert.doesNotMatch(overlays, /ov\.char\.cancel/, 'no view may reference the nonexistent ov.char.cancel key');
    const group = componentSlice('function GroupModal', '/* -----');
    assert.match(group, /t\('stage\.edit\.cancel'\)/, 'group cancel must reuse an existing localized key');
    assert.equal(entry(zh, 'stage.edit.cancel'), '取消');
    assert.equal(entry(en, 'stage.edit.cancel'), 'Cancel');
});

/* ---------- B10: mobile settings tab scroll cue ---------- */

test('B10: resolveScrollEdgeCue executable — edges only while content remains', async () => {
    const { resolveScrollEdgeCue } = await importExtracted('resolveScrollEdgeCue');
    assert.deepEqual(resolveScrollEdgeCue({ scrollLeft: 0, clientWidth: 300, scrollWidth: 600 }), { left: false, right: true });
    assert.deepEqual(resolveScrollEdgeCue({ scrollLeft: 299, clientWidth: 300, scrollWidth: 600 }), { left: true, right: false });
    assert.deepEqual(resolveScrollEdgeCue({ scrollLeft: 0, clientWidth: 300, scrollWidth: 280 }), { left: false, right: false });
    assert.deepEqual(resolveScrollEdgeCue({ scrollLeft: 60, clientWidth: 300, scrollWidth: 600 }), { left: true, right: true });
    assert.deepEqual(resolveScrollEdgeCue({ scrollLeft: 0, clientWidth: 300, scrollWidth: 300 }), { left: false, right: false });
});

test('B10: settings tab row cue is pointer-transparent and aria-hidden; tabs keep button semantics', () => {
    const sheet = componentSlice('function MobileSettingsSheet', '弹层汇合');
    assert.match(sheet, /resolveScrollEdgeCue\(\{/, 'cue state must come from the shared resolver');
    assert.match(sheet, /ResizeObserver/, 'cue must re-measure on layout change');
    assert.match(sheet, /addEventListener\('scroll', update/, 'cue must track horizontal scrolling');
    assert.match(sheet, /pointer-events-none/, 'cue must not block the underlying tab controls');
    assert.match(sheet, /aria-hidden/, 'decorative cue stays out of the accessibility tree');
    assert.match(sheet, /chevronRight/, 'right-edge cue carries a direction affordance');
    assert.match(sheet, /overflow-x-auto/, 'horizontal scrolling stays enabled');
    assert.match(sheet, /aria-pressed=\{act\}/, 'tab buttons expose their selected state');
});

/* ---------- B15: ST migration honesty ---------- */

test('B15: ST scan tab declares read-only results and offers a real route back to file import', () => {
    const st = componentSlice("{tab === 'st'", 'function ImportPreviewCard');
    assert.match(st, /ov\.import\.stReadonly/, 'read-only declaration must render');
    assert.match(st, /ov\.import\.stGoFiles/, 'back-to-files action must render');
    assert.match(st, /setTab\('files'\)/, 'the action must switch back to the files tab');
    assert.match(st, /role="alert"/, 'scan errors must be announced');
    // the notice is rendered before the result list — visible without scanning
    assert.ok(st.indexOf('ov.import.stReadonly') < st.indexOf('stRes &&'), 'notice must precede (not depend on) scan results');
});

test('B15: new migration copy exists in both locales', () => {
    for (const [name, block] of [['zh', zh], ['en', en]]) {
        assert.ok(entry(block, 'ov.import.stReadonly').length > 0, `${name} stReadonly`);
        assert.ok(entry(block, 'ov.import.stGoFiles').length > 0, `${name} stGoFiles`);
        assert.ok(entry(block, 'st.conn.manualRemove').length > 0, `${name} manualRemove`);
    }
    assert.equal(entry(zh, 'ov.import.stReadonly'), '扫描结果只读 —— 逐项导入仍需文件本体');
    assert.equal(entry(en, 'ov.import.stGoFiles'), 'Back to file import');
});

/* ---------- sweep: native control hygiene ---------- */

test('sweep: every icon-only modal close button is named', () => {
    const closes = (overlays.match(/aria-label=\{t\('wb\.close'\)\}/g) ?? []).length;
    assert.ok(closes >= 5, `expected >=5 wb.close-labelled icon buttons, found ${closes}`);
});

test('sweep: sh-switch toggles expose switch role, checked state and a label', () => {
    const switches = (overlays.match(/role="switch"/g) ?? []).length;
    assert.ok(switches >= 3, `expected >=3 role=switch controls, found ${switches}`);
    assert.match(overlays, /aria-checked=/);
});

test('sweep: toggle-pick buttons expose pressed state (conflict policy / members / models)', () => {
    const pressed = (overlays.match(/aria-pressed=/g) ?? []).length;
    assert.ok(pressed >= 5, `expected >=5 aria-pressed pickers, found ${pressed}`);
});

test('sweep: outline-suppressed text fields keep a visible focus ring', () => {
    assert.match(overlays, /const inputCls = 'w-full rounded-lg px-2\.5 text-\[12px\] outline-none focus-visible:ring-2 focus-visible:ring-ring\/50'/);
    const rings = (overlays.match(/focus-visible:ring-2 focus-visible:ring-ring\/50/g) ?? []).length;
    assert.ok(rings >= 10, `expected >=10 focus-ringed fields, found ${rings}`);
});

test('sweep: overlaid dialogs carry dialog semantics (role/modal/label)', () => {
    const dialogs = (overlays.match(/role="dialog"/g) ?? []).length;
    const modals = (overlays.match(/aria-modal="true"/g) ?? []).length;
    assert.ok(dialogs >= 5, `expected >=5 role=dialog surfaces, found ${dialogs}`);
    assert.ok(modals >= 5, `expected >=5 aria-modal surfaces, found ${modals}`);
});

test('sweep: form fields get programmatic names (aria-label on unlabelled inputs)', () => {
    for (const key of [
        'ov.char.name', 'ov.char.desc', 'ov.char.first', 'ov.char.world',
        'ov.group.name', 'ov.group.joinPre', 'ov.group.joinSuf',
        'st.conn.secretLabel', 'st.conn.manualLabel', 'st.customCss',
        'st.renderCount', 'st.fontSize',
    ]) {
        const pattern = new RegExp(`aria-label=\\{t\\('${key.replace(/\./g, '\\.')}'\\)\\}`);
        assert.match(overlays, pattern, `missing aria-label wired to ${key}`);
    }
});
