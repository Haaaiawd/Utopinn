import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const SRC = new URL('../src/', import.meta.url).pathname;
const overlays = readFileSync(join(SRC, 'components/shell/Overlays.tsx'), 'utf8');
const require = createRequire(import.meta.url);
const ts = require('typescript');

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

test('Escape resolution is executable: top layer wins, editable/blocked targets are left alone', async () => {
    const { resolveMobileOverlayEscape } = await importExtracted('resolveMobileOverlayEscape');
    assert.equal(resolveMobileOverlayEscape({ drawerOpen: true, sheetOpen: true, blocked: false, editableTarget: false }), 'drawer');
    assert.equal(resolveMobileOverlayEscape({ drawerOpen: false, sheetOpen: true, blocked: false, editableTarget: false }), 'sheet');
    assert.equal(resolveMobileOverlayEscape({ drawerOpen: false, sheetOpen: false, blocked: false, editableTarget: false }), 'none');
    assert.equal(resolveMobileOverlayEscape({ drawerOpen: true, sheetOpen: true, blocked: true, editableTarget: false }), 'none');
    assert.equal(resolveMobileOverlayEscape({ drawerOpen: true, sheetOpen: true, blocked: false, editableTarget: true }), 'none');
});


test('Tab focus-loop decision is executable: edges wrap and middle items keep native order', async () => {
    const { resolveOverlayTabFocusIndex } = await importExtracted('resolveOverlayTabFocusIndex');
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 0, activeIndex: -1, insideRoot: false, shiftKey: false }), null);
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 4, activeIndex: -1, insideRoot: false, shiftKey: false }), 0);
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 4, activeIndex: -1, insideRoot: false, shiftKey: true }), 3);
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 4, activeIndex: 0, insideRoot: true, shiftKey: true }), 3);
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 4, activeIndex: 3, insideRoot: true, shiftKey: false }), 0);
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 4, activeIndex: 1, insideRoot: true, shiftKey: false }), null);
    assert.equal(resolveOverlayTabFocusIndex({ itemCount: 4, activeIndex: 1, insideRoot: true, shiftKey: true }), null);
});

test('closed mobile drawer is genuinely removed from tab and accessibility order', () => {
    const aside = overlays.match(/<aside[\s\S]*?data-open=\{s\.mobileDrawer \|\| undefined\}[\s\S]*?>/);
    assert.ok(aside, 'drawer aside must exist');
    const tag = aside[0];
    assert.match(tag, /role="dialog"/);
    assert.match(tag, /aria-label=\{t\('mob\.menu'\)\}/);
    assert.match(tag, /tabIndex=\{-1\}/);
    assert.match(tag, /inert=\{!s\.mobileDrawer\}/);
    assert.match(tag, /aria-hidden=\{!s\.mobileDrawer \? true : undefined\}/);
    assert.match(tag, /onKeyDown=\{drawerActive \? trapOverlayTabKey : undefined\}/);
    assert.match(overlays, /data-overlay-focus-initial/);
    assert.match(overlays, /aria-label=\{t\('wb\.close'\)\}/);
});

test('closed/covered sheet isolation preserves live floating CardApps while hiding docked controls', () => {
    assert.match(overlays, /useMobileSheetIsolation\(sheetRef, !sheetOpen \|\| s\.mobileDrawer\)/);
    assert.match(overlays, /MOBILE_FLOAT_KEEP_SELECTOR = '\.floating-win, \.mob-float-pill'/);
    assert.match(overlays, /new MutationObserver\(apply\)/);
    assert.match(overlays, /el\.setAttribute\('inert', ''\)/);
    assert.match(overlays, /el\.setAttribute\('aria-hidden', 'true'\)/);
    assert.match(overlays, /child\.matches\(MOBILE_FLOAT_KEEP_SELECTOR\)\) continue/);
    const sheetTag = overlays.match(/<div[\s\S]*?ref=\{sheetRef\}[\s\S]*?data-snap=\{s\.sheetSnap\}[\s\S]*?>/);
    assert.ok(sheetTag, 'sheet root must exist');
    assert.match(sheetTag[0], /role=\{sheetOpen \? 'dialog' : undefined\}/);
    assert.match(sheetTag[0], /aria-label=\{sheetOpen \? t\('mob\.panel'\) : undefined\}/);
    assert.match(sheetTag[0], /onKeyDown=\{sheetActive \? trapOverlayTabKey : undefined\}/);
});

test('focus loop wiring captures touch/keyboard triggers, enters layers, traps Tab, and restores focus', () => {
    assert.equal((overlays.match(/useMobileOverlayFocus\(\{/g) ?? []).length, 2);
    assert.match(overlays, /document\.addEventListener\('pointerdown', recordTrigger, true\)/);
    assert.match(overlays, /document\.addEventListener\('click', recordTrigger, true\)/);
    assert.match(overlays, /document\.addEventListener\('keydown', recordKeyTrigger, true\)/);
    assert.match(overlays, /target\.focus\(\{ preventScroll: true \}\)/);
    assert.match(overlays, /requestAnimationFrame\(\(\) =>/);
    assert.match(overlays, /resolveOverlayTabFocusIndex\(\{/);
    assert.match(overlays, /state\.activeIndex === 0/);
    assert.match(overlays, /state\.activeIndex === lastIndex/);
    assert.match(overlays, /fallbackOverlayTrigger\(fallbackKind, fallbackLabel\)/);
});

test('Escape listener shares one decision path and does not consume input/composer key events', () => {
    const listener = overlays.match(/const onKeyDown = \(event: KeyboardEvent\) => \{[\s\S]*?document\.addEventListener\('keydown', onKeyDown\)/);
    assert.ok(listener, 'mobile overlay Escape listener must exist');
    assert.match(listener[0], /event\.key !== 'Escape' \|\| event\.defaultPrevented/);
    assert.match(listener[0], /editableTarget: isEditableField\(event\.target\)/);
    assert.match(listener[0], /if \(action === 'drawer'\) sRef\.current\.setMobileDrawer\(false\)/);
    assert.match(listener[0], /else if \(action === 'sheet'\) sRef\.current\.setSheetSnap\('closed'\)/);
    assert.equal(listener[0].includes('preventDefault()'), false, 'overlay listener must not swallow Escape');
    assert.equal(listener[0].includes('stopPropagation'), false, 'overlay listener must not block input handlers');
});

test('mobile overlay labels and pressed state stay localized in both control rows', () => {
    assert.match(overlays, /aria-label=\{t\('chrome\.search'\)\}/);
    assert.match(overlays, /aria-label=\{t\('mob\.sheet\.collapse'\)\}/);
    assert.match(overlays, /aria-pressed=\{s\.sheetSnap === snap\}/);
});

test('review fix: wrapped Tab focus uses native scrolling so the target enters the visible clip', () => {
    assert.equal(overlays.includes('items[nextIndex]!.focus({ preventScroll: true })'), false);
    assert.match(overlays, /items\[nextIndex\]!\.focus\(\)/);
});

test('review fix: sheet terminal focus guard catches iframe exits without joining the logical loop', () => {
    assert.match(overlays, /data-overlay-focus-guard="end"/);
    assert.match(overlays, /el\.hasAttribute\('data-overlay-focus-guard'\)/);
    assert.match(overlays, /overlayFocusableItems\(root\)\[0\]/);
});

test('review fix: docked panel navigation recovers focus only when the previous control became invalid', () => {
    assert.match(overlays, /sheetPanelFocusTarget/);
    assert.match(overlays, /openTabsChanged/);
    assert.match(overlays, /root\.contains\(active\)/);
    assert.match(overlays, /canRestoreFocus\(active\)/);
});
