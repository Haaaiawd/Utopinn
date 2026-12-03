/**
 * Login landing layout contract — the guest form is a full-height bright
 * panel, not a floating dark card. These tests pin the token path and the
 * split-screen structure without needing a browser or a live server.
 *
 * Run: node --test apps/web/tests/login-layout.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const spec = readFileSync(new URL('../src/styles/spec.css', import.meta.url), 'utf8');
const landing = readFileSync(new URL('../src/components/shell/LoginLanding.tsx', import.meta.url), 'utf8');
const gate = readFileSync(new URL('../src/components/shell/LoginGate.tsx', import.meta.url), 'utf8');

function cssBlock(selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = spec.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`));
    assert.ok(match, `missing CSS block for ${selector}`);
    return match[1];
}

test('form panel uses the existing light theme token surface, not a hard-coded white', () => {
    assert.match(landing, /<main className="login-panel" data-theme="light">/);
    const panel = cssBlock('.login-panel');
    assert.match(panel, /background:\s*var\(--bg-elevated\)/);
    assert.match(panel, /color-scheme:\s*light/);
    assert.doesNotMatch(panel, /#[0-9a-fA-F]{3,8}/);
});

test('desktop split keeps the brand art at 55% and gives the panel the remaining 45%', () => {
    assert.match(spec, /@media \(min-width: 900px\)[\s\S]*?\.login-brand \{ flex: 0 0 55%/);
    assert.match(spec, /@media \(min-width: 900px\)[\s\S]*?\.login-panel \{[\s\S]*?flex: 1 1 45%/);
    assert.match(spec, /@media \(max-width: 899px\) \{\s*\.login-form \{ margin: 0 auto; \}/);
});

test('the form itself carries no floating-card chrome', () => {
    const form = cssBlock('.login-form');
    assert.match(form, /width:\s*min\(420px, 100%\)/);
    assert.doesNotMatch(form, /box-shadow|border-radius|background:\s*var\(--bg-elevated\)/);
    assert.ok(!spec.includes('.login-card'), 'old floating login-card hooks should be gone');
});

test('form controls and alternate-view links keep one shared vertical rhythm', () => {
    assert.match(cssBlock('.login-field input'), /background:\s*var\(--bg-input\)/);
    assert.match(spec, /\.login-form button\[type="submit"\]/);
    assert.match(cssBlock('.login-links'), /justify-content:\s*center/);
    assert.match(gate, /<div className="login-links">/);
});
