/**
 * presetSelection.ts — missing active-preset policy pinned down:
 * a dangling settings pointer stays dangling (visible, actionable) instead
 * of being silently rewritten/falling back to the first or a mock preset.
 *
 * Run: node --test apps/web/tests/preset-selection.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPresetName, loadableActivePresetName, resolvePresetSelection } from '../src/lib/presetSelection.ts';

test('configured preset exists → active, no missing state', () => {
    assert.deepEqual(resolvePresetSelection(['Alpha', 'Beta'], 'Beta'), {
        activePresetId: 'Beta', missingPresetName: null,
    });
    assert.deepEqual(resolvePresetSelection(['Alpha', 'Beta'], 'Beta.json'), {
        activePresetId: 'Beta', missingPresetName: null,
    });
});

test('configured preset missing → pointer is preserved and reported missing', () => {
    assert.deepEqual(resolvePresetSelection(['Alpha'], 'Meowssiah-2.1.7'), {
        activePresetId: 'Meowssiah-2.1.7',
        missingPresetName: 'Meowssiah-2.1.7',
    }, 'no silent fallback to Alpha');
});

test('no configured preset → first real preset is only an initial default', () => {
    assert.deepEqual(resolvePresetSelection(['Alpha', 'Beta'], ''), {
        activePresetId: 'Alpha', missingPresetName: null,
    });
    assert.deepEqual(resolvePresetSelection([], null), {
        activePresetId: '', missingPresetName: null,
    });
});

test('offline mock id is never loadable before real list hydration', () => {
    assert.equal(loadableActivePresetName('Meowssiah-2.1.7.json', ['Meowssiah-2.1.7'], false), null);
});

test('missing active preset is never loadable after hydration', () => {
    assert.equal(loadableActivePresetName('Meowssiah-2.1.7', ['Alpha'], true), null);
    assert.equal(loadableActivePresetName('Alpha.json', ['Alpha'], true), 'Alpha');
});

test('cleanPresetName trims and strips only a trailing .json', () => {
    assert.equal(cleanPresetName('  Foo.json  '), 'Foo');
    assert.equal(cleanPresetName('foo.json.backup'), 'foo.json.backup');
});
