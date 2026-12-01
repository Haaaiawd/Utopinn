/**
 * jsr-launcher.browser.test.mjs — two-chat regression for the JSR launcher.
 *
 * Devin Review (PR #81): the shim's pagehide teardown removed #zb-wrap /
 * #zb-launch / #zb-style but left `zb-app-open` on the parent body; a CSS
 * rule `body.zb-app-open #zb-launch{display:none!important}` then hid the
 * next iframe's launcher forever. The fix scopes launcher visibility to the
 * wrap's actual open class and keeps the marker lifecycle owned (init
 * re-sync + pagehide/zombie clear + watchdog self-heal).
 *
 * This harness emulates JSR faithfully: the bundle runs in an srcdoc
 * iframe, so the shim's own `location.reload()` on `chat_id_changed`
 * re-executes it — same pagehide/zombie/marker mechanics as production.
 * Globals JSR would inject are stubbed identically per document.
 *
 * Run: PLAYWRIGHT_MODULE=<path-to-playwright> node --test tests/cardapp-repro/jsr-launcher.browser.test.mjs
 *   (PLAYWRIGHT_MODULE defaults to apps/server/tests/node_modules/playwright)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readCardFromPng } from '../../packages/formats/dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PNG = path.join(ROOT, 'apps/server/default/scaffold/characters/我没想当掌门啊.png');

const req = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT_MODULE
    || [path.join(ROOT, 'apps/server/tests/node_modules/playwright'),
        path.join(ROOT, 'node_modules/playwright')].find(p => fs.existsSync(p));
let chromium = null;
if (pwPath) ({ chromium } = req(pwPath));

const BUNDLE = JSON.parse(readCardFromPng(fs.readFileSync(PNG)))
    .data.extensions.tavern_helper.scripts[0].content;

// Globals JSR injects into every script iframe. stat_data present →
// dataset.gate = 'on' → overlay stays closed → launcher must be visible.
const STUBS = `
    window.__bus = {};
    window.eventOn = (n, f) => { (__bus[n] = __bus[n] || []).push(f); };
    window.eventRemoveListener = (n, f) => { const a = __bus[n] || [], i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
    window.eventEmit = (n, d) => { (__bus[n] || []).slice().forEach(f => { try { f(d); } catch (e) { console.error(e); } }); };
    window.__fire = (n, d) => window.eventEmit(n, d);
    window.tavern_events = {
        CHAT_CHANGED: 'chat_id_changed', GENERATION_STARTED: 'generation_started',
        CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
        USER_MESSAGE_RENDERED: 'user_message_rendered', MESSAGE_SWIPED: 'message_swiped',
        MESSAGE_DELETED: 'message_deleted', MESSAGE_SENT: 'message_sent', MESSAGE_EDITED: 'message_edited',
    };
    window.getChatMessages = () => [];
    window.getLastMessageId = () => 0;
    window.getVariables = () => window.__vars;
    window.insertOrAssignVariables = async v => { window.__vars = Object.assign(window.__vars || {}, v); };
    window.getLorebookEntries = async () => [];
    window.setChatMessages = async () => {};
    window.triggerSlash = async () => '';
    window.__vars = { stat_data: { day: 3, sect: '云栖宗' } };
`;

const SRCDOC = '<!doctype html><html><head><script>' + STUBS + '<\/script><script>'
    + BUNDLE.replace(/<\/script>/g, '<\\/script>') + '<\/script></head><body></body></html>';

const bootFrame = (page) => page.evaluate((srcdoc) => {
    const f = document.createElement('iframe');
    f.srcdoc = srcdoc;
    f.style.cssText = 'width:800px;height:600px;border:0';
    document.body.appendChild(f);
    return true;
}, SRCDOC);

const pid = (page) => page.evaluate(() => window.__ZB_PID || null);
const launcherState = (page) => page.evaluate(() => {
    const btn = document.getElementById('zb-launch');
    const wrap = document.getElementById('zb-wrap');
    if (!btn || !wrap) return { exists: false };
    const cs = getComputedStyle(btn), r = btn.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
        exists: true,
        display: cs.display,
        visible: cs.display !== 'none' && r.width > 0 && r.height > 0,
        clickable: !!(el && (el === btn || btn.contains(el))),
        wrapOpen: wrap.classList.contains('open'),
        marker: document.body.classList.contains('zb-app-open'),
    };
});
const toggle = (page) => page.evaluate(() => window.__ZB_TOGGLE?.());
const fireChatChanged = (page, name) => page.evaluate(async (n) => {
    const frames = [...document.querySelectorAll('iframe')];
    const w = frames[frames.length - 1]?.contentWindow;
    w?.__fire?.('chat_id_changed', n);
    return !!w;
}, name);
const waitNewPid = (page, oldPid) => page.waitForFunction(
    (old) => window.__ZB_PID && window.__ZB_PID !== old, oldPid, { timeout: 8000 });

async function expectUsableLauncher(page, tag) {
    const st = await launcherState(page);
    assert.ok(st.exists, `${tag}: #zb-launch exists`);
    assert.equal(st.marker, st.wrapOpen, `${tag}: zb-app-open marker == wrap.open`);
    if (!st.wrapOpen) {
        assert.ok(st.visible, `${tag}: closed overlay → launcher visible (display=${st.display})`);
        assert.ok(st.clickable, `${tag}: launcher clickable`);
        await page.click('#zb-launch');
        const after = await launcherState(page);
        assert.ok(after.wrapOpen, `${tag}: clicking launcher opens the wrap`);
        assert.equal(after.display, 'none', `${tag}: open overlay hides launcher via wrap.open (not the marker)`);
        await toggle(page); // close again for the next step
    }
}

test('JSR launcher stays visible/clickable across chat switches', { skip: !chromium && 'playwright not resolvable (set PLAYWRIGHT_MODULE)', timeout: 120000 }, async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        page.on('pageerror', e => console.log('  [pageerror]', String(e).slice(0, 200)));
        await page.setContent('<!doctype html><html><body style="margin:0"></body></html>');

        // ── chat A: boot ─────────────────────────────────────────────
        await bootFrame(page);
        await page.waitForSelector('#zb-launch', { timeout: 15000 });
        const pidA = await pid(page);
        await expectUsableLauncher(page, 'chat A initial');

        // ── chat A→B: real iframe reload via the shim's own handler ──
        await fireChatChanged(page, 'chatB.jsonl');
        await waitNewPid(page, pidA);
        await page.waitForSelector('#zb-launch', { timeout: 15000 });
        await expectUsableLauncher(page, 'chat B after reload');

        // ── chat B→A: reload back ────────────────────────────────────
        const pidB = await pid(page);
        await fireChatChanged(page, 'chatA.jsonl');
        await waitNewPid(page, pidB);
        await page.waitForSelector('#zb-launch', { timeout: 15000 });
        await expectUsableLauncher(page, 'chat A after return');

        // ── zombie path: previous iframe died without pagehide ───────
        // Leave stale shell DOM + stale marker + stale pid/win, exactly
        // what a killed webview would strand in the parent document.
        await page.evaluate(() => {
            document.querySelectorAll('iframe').forEach(f => f.remove());
            document.querySelectorAll('#zb-wrap,#zb-launch,#zb-style').forEach(n => n.remove());
            const wrap = document.createElement('div'); wrap.id = 'zb-wrap'; wrap.className = 'open';
            const btn = document.createElement('div'); btn.id = 'zb-launch';
            const st = document.createElement('style'); st.id = 'zb-style';
            document.body.append(wrap, btn); document.head.appendChild(st);
            document.body.classList.add('zb-app-open');
            window.__ZB_PID = 'zb_dead';
            window.__ZB_WIN = { closed: true };
            window.__ZB_MOUNTED = true;
        });
        const pidDead = await pid(page);
        await bootFrame(page);
        await waitNewPid(page, pidDead);
        await page.waitForSelector('#zb-launch', { timeout: 15000 });
        const st = await launcherState(page);
        assert.equal(st.marker, false, 'zombie path: stale zb-app-open cleared');
        await expectUsableLauncher(page, 'zombie-recovered chat');

        console.log('  ✔ launcher visible+clickable across A→B→A and zombie recovery');
    } finally {
        await browser.close();
    }
});
