/**
 * Mobile hub card-library entry contract.
 *
 * Regression guard for UI-AUDIT A17: the hub hero must deep-navigate to
 * `home`; a shallow `setView('home')` is intentionally remapped to `chat`
 * by gotoView on mobile, making the card library unreachable.
 *
 * Run: node --test apps/web/tests/mobile-hub-card-library.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url).pathname;
const app = readFileSync(join(SRC, 'App.tsx'), 'utf8');
const studio = readFileSync(join(SRC, 'components/views/studio.tsx'), 'utf8');

test('mobile domain map sends shallow home to chat, while deep navigation preserves home', () => {
    const gate = /if \(isMobile && !deep\) \{(?<body>[\s\S]*?)\n\s*\}\n\s*setView\(v\)/.exec(app);
    assert.ok(gate?.groups?.body, 'App.tsx: mobile gotoView domain-map gate not found');
    assert.match(gate.groups.body, /if \(v === 'plugins'\)/, 'plugins remap guard missing');
    assert.match(gate.groups.body, /if \(v === 'studio'\) v = 'hub';/, 'studio remap missing');

    const homeMap = /else if \(v === 'home'\) v = '(?<target>\w+)';/.exec(gate.groups.body);
    assert.equal(homeMap?.groups?.target, 'chat', 'shallow home must keep the declared mobile remap to chat');

    const targetAfterDomainMap = (view, deep) => {
        if (!deep) {
            if (view === 'plugins') return 'settings';
            if (view === 'studio') return 'hub';
            if (view === 'home') return homeMap.groups.target;
        }
        return view;
    };
    assert.equal(targetAfterDomainMap('home', false), 'chat', 'the old shallow call lands on chat, not the card library');
    assert.equal(targetAfterDomainMap('home', true), 'home', 'deep navigation bypasses the remap and preserves home');
});

test('mobile hub hero opens the card library with deep navigation', () => {
    const hubAt = studio.indexOf('export function MobileHubView()');
    assert.ok(hubAt >= 0, 'studio.tsx: MobileHubView missing');
    const hub = studio.slice(hubAt);
    assert.ok(hub.includes("t('mob.hub.cards')"), 'MobileHubView lost its card-library hero label');
    assert.ok(
        hub.includes("onClick={() => s.setView('home', true)}"),
        "hub hero must call setView('home', true); plain setView('home') is remapped to chat on mobile",
    );
    assert.ok(
        !hub.includes("onClick={() => s.setView('home')}"),
        'shallow hero navigation regressed: mobile users bounce back to chat instead of reaching the card library',
    );
});
