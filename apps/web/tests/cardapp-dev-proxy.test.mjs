import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import viteConfig from '../vite.config.ts';
import { buildCardRuntimeCsp } from '../../server/src/card-runtime/csp.js';

const config = typeof viteConfig === 'function'
    ? viteConfig({ command: 'serve', mode: 'development' })
    : viteConfig;
const proxy = config.server?.proxy ?? {};

test('dev CardApp proxy preserves the Vite host so frame-ancestors matches the preview origin', () => {
    const cardRuntime = proxy['/card-runtime'];
    assert.ok(cardRuntime, 'vite dev server must proxy /card-runtime');
    assert.equal(cardRuntime.target, 'http://127.0.0.1:8000');
    assert.equal(
        cardRuntime.changeOrigin,
        false,
        'the CardApp document CSP is derived from the upstream Host header; preserving the Vite host makes frame-ancestors same-origin with the dev preview',
    );
    assert.equal(typeof cardRuntime.configure, 'function');
});

test('session-bearing dev proxies keep their existing origin rewrite contract', () => {
    for (const prefix of ['/api', '/csrf-token', '/login']) {
        assert.ok(proxy[prefix], `vite dev server must proxy ${prefix}`);
        assert.equal(proxy[prefix].target, 'http://127.0.0.1:8000');
        assert.equal(proxy[prefix].changeOrigin, true, `${prefix} must keep the pre-B14 backend-facing host semantics`);
    }
});

test('production CardApp CSP remains origin-scoped and does not whitelist the dev server', () => {
    const cspSource = readFileSync(new URL('../../server/src/card-runtime/csp.js', import.meta.url), 'utf8');
    assert.match(cspSource, /frame-ancestors \$\{selfOrigin\}/, 'frame-ancestors must stay scoped to the serving origin');
    assert.match(cspSource, /const sandbox = \['allow-scripts'\]/, 'default sandbox tokens must remain restrictive');
    assert.match(cspSource, /if \(permissions\.sameOrigin === true\) sandbox\.push\('allow-same-origin'\)/, 'same-origin relaxation must remain manifest-gated');

    const productionCsp = buildCardRuntimeCsp({ selfOrigin: 'http://127.0.0.1:8000' });
    assert.match(productionCsp, /(?:^|; )frame-ancestors http:\/\/127\.0\.0\.1:8000(?:;|$)/);
    assert.doesNotMatch(productionCsp, /localhost|5173/, 'built production CSP must not gain a Vite/dev origin exception');
    assert.match(productionCsp, /(?:^|; )sandbox allow-scripts(?:;|$)/, 'default sandbox must not gain allow-same-origin');
});
