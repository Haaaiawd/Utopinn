/**
 * Auth-unreachable source contract — NOT a render test. These guards pin the
 * AuthGate/LoginLanding wiring that keeps a failed /api/users/me probe honest:
 * unreachable is neither guest nor authed, retry is manual-only, and the shell
 * stays out of the DOM until a 200 proves a session.
 *
 * Run: node --test apps/web/tests/auth-unreachable.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url).pathname;
const app = readFileSync(join(SRC, 'App.tsx'), 'utf8');
const landing = readFileSync(join(SRC, 'components/shell/LoginLanding.tsx'), 'utf8');
const shell = readFileSync(join(SRC, 'features/shell.ts'), 'utf8');

const zhBlock = shell.slice(shell.indexOf('const zh:'), shell.indexOf('const en:'));
const enBlock = shell.slice(shell.indexOf('const en:'), shell.indexOf('export const shellFeature'));

test('AuthGate keeps unreachable as a first-class phase and does not compress the probe result', () => {
    assert.match(app, /useState<'checking' \| 'authed' \| 'guest' \| 'expired' \| 'unreachable'>\('checking'\)/);
    assert.match(app, /setPhase\(p\)/, 'probe result must land unchanged');
    assert.doesNotMatch(app, /setPhase\(p === 'authed' \? 'authed' : 'guest'\)/,
        'the old unreachable→guest compression must stay deleted');
});

test('the probe has a bounded 10s wait and late results cannot supersede it', () => {
    assert.match(app, /AUTH_PROBE_TIMEOUT_MS = 10_000/);
    assert.match(app, /window\.setTimeout\(\(\) => \{[\s\S]*?setPhase\('unreachable'\)[\s\S]*?AUTH_PROBE_TIMEOUT_MS\)/);
    assert.match(app, /probeGeneration\.current \+= 1/, 'settling/invalidating a probe must invalidate late resolutions');
    assert.match(app, /clearTimeout\(probeTimer\.current\)/, 'retry/unmount must clear the pending timer');
});

test('unreachable gets LoginLanding retry props and never mounts Shell', () => {
    assert.match(app, /if \(phase === 'authed'\) return <Shell \/>/);
    assert.match(app, /if \(phase === 'guest'\) return <LoginLanding \/>/);
    assert.match(app, /if \(phase === 'unreachable'\) return <LoginLanding unreachable onRetry=\{startProbe\} \/>/);
    const unreachableLine = app.match(/if \(phase === 'unreachable'\) return ([^;]+);/);
    assert.ok(unreachableLine, 'unreachable branch exists');
    assert.ok(!unreachableLine[1].includes('<Shell'), 'unreachable must not mount the shell');
});

test('LoginLanding replaces the credential form in unreachable mode', () => {
    assert.match(landing, /unreachable\?: boolean/);
    assert.match(landing, /onRetry\?: \(\) => void/);
    assert.match(landing, /data-auth-state=\{authState\}/);
    assert.match(landing, /unreachable \? 'unreachable' : expired \? 'expired' : 'guest'/);
    const branch = landing.match(/\{unreachable \? \(([\s\S]*?)\n\s*\) : \(/);
    assert.ok(branch, 'unreachable conditional branch exists');
    assert.ok(!branch[1].includes('LoginGate'), 'unreachable branch must not render LoginGate');
    assert.match(branch[1], /type="button"/);
    assert.match(branch[1], /onClick=\{onRetry\}/);
    assert.match(landing, /\) : \(\s*<LoginGate postLoginUrl=/, 'guest mode keeps the original login form');
});

test('zh/en unreachable copy is complete and every login.* key used by LoginLanding is translated', () => {
    const expected = {
        'login.unreachable.title': ['无法连接服务器', "Can't reach the server"],
        'login.unreachable.desc': [
            '暂时无法确认登录状态，请检查网络或服务状态后重试。',
            "We can't confirm your sign-in status right now. Check your connection or the server, then try again.",
        ],
        'login.unreachable.retry': ['重试连接', 'Try again'],
    };
    for (const [key, [zh, en]] of Object.entries(expected)) {
        assert.ok(zhBlock.includes(`'${key}': '${zh}'`), `missing zh copy for ${key}`);
        assert.ok(enBlock.includes(`'${key}': '${en}'`) || enBlock.includes(`'${key}': "${en.replaceAll('"', '\\"')}"`),
            `missing en copy for ${key}`);
    }
    const usedKeys = [...landing.matchAll(/\bt\('((?:login)\.[^']+)'\)/g)].map((m) => m[1]);
    assert.ok(usedKeys.length >= 5, 'LoginLanding should use login copy keys');
    for (const key of new Set(usedKeys)) {
        assert.ok(zhBlock.includes(`'${key}':`), `zh missing ${key}`);
        assert.ok(enBlock.includes(`'${key}':`), `en missing ${key}`);
    }
});

test('retry is manual-only — no interval, online-event recovery, or recursive probe loop', () => {
    assert.doesNotMatch(app, /setInterval\s*\(/);
    assert.doesNotMatch(app, /addEventListener\(['"]online['"]/);
    assert.equal([...app.matchAll(/(?<![\w.])startProbe\(\);/g)].length, 1,
        'only the initial effect may start a probe; retries arrive through onRetry');
});
