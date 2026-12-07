/**
 * B06 new-chat stage picker contract. The state machine is runtime-tested;
 * the thin App/Overlays wiring is source-checked because the modal itself is React.
 *
 * Run: node --test apps/web/tests/new-chat-stage-picker.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    NEW_CHAT_STAGE_OPTIONS,
    initialNewChatPickerState,
    transitionNewChatPicker,
} from '../src/features/shell.ts';

const SRC = new URL('../src/', import.meta.url).pathname;
const overlaysSrc = readFileSync(join(SRC, 'components/shell/Overlays.tsx'), 'utf8');
const appSrc = readFileSync(join(SRC, 'App.tsx'), 'utf8');
const contextSrc = readFileSync(join(SRC, 'kernel/context.tsx'), 'utf8');
const shellSrc = readFileSync(join(SRC, 'features/shell.ts'), 'utf8');

function selectedCard(stage) {
    let state = transitionNewChatPicker(initialNewChatPickerState(), { type: 'select-card', charDir: 'card-a' }).state;
    if (stage) state = transitionNewChatPicker(state, { type: 'select-stage', stage }).state;
    return state;
}

test('default picker submission creates a chat-stage request', () => {
    const r = transitionNewChatPicker(selectedCard(), { type: 'submit' });
    assert.deepEqual(r.create, { charDir: 'card-a', stage: 'chat' });
    assert.equal(r.state.busy, true);
    assert.deepEqual(r.state.createRequest, r.create);
});

test('chat, novel, and theater selections are passed through as creation parameters', () => {
    for (const stage of ['chat', 'novel', 'theater']) {
        const r = transitionNewChatPicker(selectedCard(stage), { type: 'submit' });
        assert.equal(r.create?.stage, stage, `${stage} must reach the create request`);
        assert.equal(r.create?.charDir, 'card-a');
    }
});

test('messenger is visible but cannot become the sendable creation choice', () => {
    const messenger = NEW_CHAT_STAGE_OPTIONS.find((o) => o.value === 'messenger');
    assert.ok(messenger, 'messenger option must remain visible');
    assert.equal(messenger.selectable, false);
    const before = selectedCard();
    const r = transitionNewChatPicker(before, { type: 'select-stage', stage: 'messenger' });
    assert.equal(r.state, before, 'disabled messenger selection must be ignored');
    assert.equal(r.create, null);
    const submit = transitionNewChatPicker(before, { type: 'submit' });
    assert.equal(submit.create?.stage, 'chat', 'ignored messenger selection must not replace the chat default');
});

test('back and cancel produce no creation request', () => {
    for (const type of ['back', 'cancel']) {
        const before = selectedCard('novel');
        const r = transitionNewChatPicker(before, { type });
        assert.equal(r.create, null, `${type} must never create`);
        assert.equal(r.state.charDir, null);
        const submit = transitionNewChatPicker(r.state, { type: 'submit' });
        assert.equal(submit.create, null, `${type} leaves no card behind for a later accidental submit`);
    }
});

test('creation failure preserves selection and error, then retry reissues the same stage', () => {
    const first = transitionNewChatPicker(selectedCard('theater'), { type: 'submit' });
    assert.equal(first.create?.stage, 'theater');
    const failed = transitionNewChatPicker(first.state, { type: 'create-failure', error: 'server said no' });
    assert.equal(failed.state.busy, false);
    assert.equal(failed.state.created, false, 'failure must not fake a created chat');
    assert.equal(failed.state.error, 'server said no');
    assert.equal(failed.state.charDir, 'card-a');
    assert.equal(failed.state.stage, 'theater');
    const retry = transitionNewChatPicker(failed.state, { type: 'submit' });
    assert.deepEqual(retry.create, { charDir: 'card-a', stage: 'theater' });
});

test('busy and created states block duplicate submits', () => {
    const first = transitionNewChatPicker(selectedCard('novel'), { type: 'submit' });
    const duplicate = transitionNewChatPicker(first.state, { type: 'submit' });
    assert.equal(duplicate.create, null);
    assert.equal(duplicate.state, first.state);
    const done = transitionNewChatPicker(first.state, { type: 'create-success' });
    assert.equal(done.state.created, true);
    assert.equal(transitionNewChatPicker(done.state, { type: 'submit' }).create, null);
});

test('Overlays uses the state machine, closes only after a true successful creation, and renders disabled messenger copy', () => {
    assert.match(overlaysSrc, /transitionNewChatPicker\(pickerRef\.current, event\)/);
    assert.match(overlaysSrc, /s\.newChat\(create\.charDir, \{\s*stage: create\.stage,/);
    assert.match(overlaysSrc, /if \(!ok\) return;\s*apply\(\{ type: 'create-success' \}\);\s*closeNewChatModal\(\);/);
    assert.match(overlaysSrc, /NEW_CHAT_STAGE_OPTIONS\.map/);
    assert.match(overlaysSrc, /ov\.newChat\.messengerState/);
    assert.match(overlaysSrc, /const disabled = picker\.busy \|\| !opt\.selectable/);
});

test('App passes the per-call stage into createChat while keeping no-option direct creation as the default', () => {
    assert.match(contextSrc, /newChat: \(charDir\?: string, opts\?: NewChatOptions\) => Promise<boolean>/);
    assert.match(appSrc, /createChatFor = useCallback\(async \(targetDir: string, opts\?: NewChatOptions\)/);
    assert.match(appSrc, /createChat\(targetDir, name, \{ stage: opts\?\.stage \}\)/);
    assert.match(appSrc, /return createChatFor\(charDir, opts\)/);
});

test('new-chat stage copy exists in both Chinese and English locale tables', () => {
    for (const key of [
        'ov.newChat.stageTitle', 'ov.newChat.back', 'ov.newChat.stageHint', 'ov.newChat.create',
        'ov.newChat.creating', 'ov.newChat.createFailed', 'ov.newChat.stageDesc.chat',
        'ov.newChat.stageDesc.novel', 'ov.newChat.stageDesc.theater', 'ov.newChat.messengerState',
    ]) {
        const occurrences = shellSrc.split(`'${key}':`).length - 1;
        assert.equal(occurrences, 2, `${key} must have zh/en entries`);
    }
});
