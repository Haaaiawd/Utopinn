/**
 * Connection profile editor confirmation contract.
 *
 * Regression for the user-visible failure "选完模型后无法确认": with a long
 * upstream model list the editor's only save action used to live after the
 * scrollable content, outside both the desktop modal viewport and the mobile
 * settings sheet. The fix must keep the confirmation action visibly docked
 * inside the editor, label it as a confirm/save action, and surface save
 * failures in the editor instead of relying only on a transient shell hint.
 *
 * Run: node --test apps/web/tests/connection-profile-editor.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url).pathname;
const overlays = readFileSync(process.env.OVERLAYS_SOURCE || join(SRC, 'components/shell/Overlays.tsx'), 'utf8');
const shellI18n = readFileSync(join(SRC, 'features/shell.ts'), 'utf8');

function functionBody(name) {
    const at = overlays.indexOf(`function ${name}`);
    assert.ok(at >= 0, `${name} missing from Overlays.tsx`);
    const next = overlays.indexOf('\nfunction ', at + 1);
    return overlays.slice(at, next === -1 ? overlays.length : next);
}

test('profile editor exposes a non-overlapping docked confirm-save action for long model lists', () => {
    const body = functionBody('ProfileEditor');
    assert.match(body, /data-profile-save/, 'save action must be addressable for geometry regressions');
    assert.match(body, /flex min-h-0 flex-1 flex-col/, 'editor must fill the settings scrollport as a flex column');
    assert.match(body, /min-h-0 flex-1 overflow-y-auto/, 'form fields must scroll in their own region above the footer');
    assert.match(body, /shrink-0 space-y-2 border-t/, 'confirm footer must reserve layout space instead of overlaying model rows');
    assert.doesNotMatch(body, /sticky bottom-0/, 'a sticky overlay covers model rows and makes them unclickable');
    assert.match(body, /st\.conn\.confirmSave/, 'action copy must say confirm/save explicitly');
});

test('profile save failure is rendered inside the editor', () => {
    const body = functionBody('ProfileEditor');
    assert.match(body, /saveError/, 'save failure state missing');
    assert.match(body, /data-profile-save-error/, 'inline save error must be addressable');
    assert.match(body, /role="alert"/, 'inline save error must be exposed as an alert');
});

test('confirm-save copy exists in both shipped locales', () => {
    assert.match(shellI18n, /'st\.conn\.confirmSave': '确认并保存'/);
    assert.match(shellI18n, /'st\.conn\.confirmSave': 'Confirm & save'/);
});

test('settings scrollport only uses flex-column layout for the connection tab', () => {
    const matches = overlays.match(/settingsTab === 'api' \? ' flex flex-col' : ''/g) || [];
    assert.ok(matches.length >= 2, 'desktop and mobile settings sheets must both scope flex-column layout to the API tab');
    assert.match(functionBody('ConnectionSection'), /shrink-0 space-y-4/, 'connection list must not shrink inside the API tab scrollport');
    assert.match(overlays, /min-h-0 flex-1 select-text overflow-y-auto p-4\$\{s\.settingsTab === 'api'/, 'mobile sheet must keep ordinary tabs in normal scroll flow');
    assert.match(overlays, /min-h-0 flex-1 select-text overflow-y-auto p-5\$\{s\.settingsTab === 'api'/, 'desktop sheet must keep ordinary tabs in normal scroll flow');
});

test('empty model state is explicit instead of silently absent', () => {
    const body = functionBody('ProfileEditor');
    assert.match(body, /data-model-list-panel/, 'model panel must be addressable');
    assert.match(body, /data-model-empty/, 'empty model state must be rendered and addressable');
    assert.match(shellI18n, /'st\.conn\.modelsEmpty': '暂无可勾选模型/);
    assert.match(shellI18n, /'st\.conn\.modelsEmpty': 'No selectable models yet/);
});
