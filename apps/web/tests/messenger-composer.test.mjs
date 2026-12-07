/**
 * Real messenger composer guard regression (PR #101 review).
 *
 * A real messenger-stage chat renders the honest "feature unavailable" empty
 * state. Composer submissions must therefore never enter generation, script,
 * or user-message write paths — and the rejected draft must stay intact.
 * Preview seed sessions (st-*) are not covered here; this pins the real-chat
 * guard only.
 *
 * Run: node --test apps/web/tests/messenger-composer.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideComposerSend, dispatchComposerSend } from '../src/lib/composerSend.ts';

const SRC = new URL('../src/', import.meta.url).pathname;
const stageFrame = readFileSync(process.env.STAGE_FRAME_SOURCE ?? join(SRC, 'components/stage/StageFrame.tsx'), 'utf8');

function runComposer(text, opts = {}) {
    let draft = text;
    const calls = {
        unavailable: 0,
        clearDraft: 0,
        resetComposer: 0,
        generate: [],
        script: [],
        chatWrites: [],
    };
    const decision = decideComposerSend({
        text,
        slashEnabled: true,
        messengerUnavailable: true,
        ...opts,
    });
    dispatchComposerSend(decision, {
        onUnavailable: () => { calls.unavailable += 1; },
        onClearDraft: () => { calls.clearDraft += 1; draft = ''; },
        onResetComposer: () => { calls.resetComposer += 1; },
        onGenerate: (type) => { calls.generate.push(type); },
        onScript: (script) => { calls.script.push(script); },
        onUserMessage: (message) => { calls.chatWrites.push(message); },
    });
    return { decision, calls, draft };
}

for (const [label, text] of [
    ['/continue fast path', '/continue'],
    ['another slash command', '/echo hidden-write'],
    ['plain text', '普通文本也不能隐藏写回'],
]) {
    test(`real messenger ${label}: zero generation and zero chat writes`, () => {
        const r = runComposer(text);
        assert.equal(r.decision.kind, 'unavailable');
        assert.equal(r.calls.unavailable, 1, 'composer must keep the explicit unavailable feedback');
        assert.equal(r.calls.generate.length, 0, 'no generation request may be started');
        assert.equal(r.calls.script.length, 0, 'no slash command may be dispatched');
        assert.equal(r.calls.chatWrites.length, 0, 'no user-message/chat write path may be entered');
        assert.equal(r.calls.clearDraft, 0, 'rejected input must not clear the draft');
        assert.equal(r.calls.resetComposer, 0, 'rejected input must not reset composer state');
        assert.equal(r.draft, text, 'draft text survives the rejection');
    });
}


test('StageFrame wires the messenger refusal before connection gate and side-effect dispatch', () => {
    const start = stageFrame.indexOf('const send = useCallback');
    const end = stageFrame.indexOf('const onStop', start);
    assert.ok(start >= 0 && end > start, 'send() implementation not found');
    const body = stageFrame.slice(start, end);
    assert.match(body, /messengerUnavailable:\s*stageKind === 'messenger'/);

    const decideAt = body.indexOf('decideComposerSend({');
    const unavailableAt = body.indexOf("decision.kind === 'unavailable'");
    const gateAt = body.indexOf('if (!connectionGate()) return;');
    const commitAt = body.indexOf('dispatchComposerSend(decision, composerHandlers);', gateAt);
    assert.ok(decideAt >= 0, 'composer decision missing');
    assert.ok(unavailableAt > decideAt, 'messenger refusal must be decided before any commit');
    assert.ok(gateAt > unavailableAt, 'connection gate must not precede the messenger refusal');
    assert.ok(commitAt > gateAt, 'side-effect dispatch must stay after both refusal and connection gate');
});

test('non-messenger /continue still uses the generation fast path', () => {
    const r = runComposer('/continue', { messengerUnavailable: false });
    assert.equal(r.decision.kind, 'continue');
    assert.deepEqual(r.calls.generate, ['continue']);
    assert.equal(r.calls.clearDraft, 1);
    assert.equal(r.draft, '');
});

test('slash-disabled /continue remains plain text outside real messenger', () => {
    const r = runComposer('/continue', { messengerUnavailable: false, slashEnabled: false });
    assert.equal(r.decision.kind, 'message');
    assert.deepEqual(r.calls.chatWrites, ['/continue']);
    assert.equal(r.calls.generate.length, 0);
});
