/**
 * B11 世界书条目本地筛选 —— 纯逻辑契约:
 * 标题(comment)与主/次关键词大小写不敏感匹配;启用态只看展示层;
 * 过滤不改 entries 顺序/引用/UID;空结果与一键清除都有可测边界。
 * studio.tsx 含 JSX,Node 直载不了;测试用 apps/web 既有 vite→esbuild
 * 依赖把真实产品模块打成内存 ESM 后执行,不测镜像逻辑。
 *
 * 跑法:node --test apps/web/tests/worldbook-filter.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const WEB_ROOT = new URL('../', import.meta.url).pathname;
const SRC = join(WEB_ROOT, 'src');

async function loadStudioModule() {
    const require = createRequire(import.meta.url);
    const vitePkg = dirname(require.resolve('vite/package.json', { paths: [WEB_ROOT] }));
    const esbuildPath = require.resolve('esbuild', { paths: [vitePkg] });
    const esbuild = await import(pathToFileURL(esbuildPath).href);
    const built = await esbuild.build({
        absWorkingDir: WEB_ROOT,
        entryPoints: ['src/components/views/studio.tsx'],
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        write: false,
        jsx: 'automatic',
        logLevel: 'silent',
    });
    const dir = mkdtempSync(join(tmpdir(), 'utopinn-b11-studio-'));
    const file = join(dir, 'studio.mjs');
    writeFileSync(file, built.outputFiles[0].text);
    try {
        return await import(pathToFileURL(file).href);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const studio = await loadStudioModule();
const {
    filterWorldEntries,
    clearWorldEntryFilter,
    worldEntryFilterActive,
    worldEntryVisibleInFilter,
} = studio;

const entries = [
    ['0', { uid: 0, comment: '山门规约', key: ['入门', '规约'], keysecondary: ['stone'], disable: false, order: 100 }],
    ['1', { uid: 1, comment: '', key: ['sword'], keysecondary: ['blade'], disable: true, order: 90 }],
    ['2', { uid: 2, comment: '丹房火候', key: ['alchemy'], keysecondary: [], order: 80 }],
];

test('标题 comment 匹配:大小写不敏感、只回命中条目且保原顺序', () => {
    assert.equal(typeof filterWorldEntries, 'function', 'studio.tsx must export filterWorldEntries');
    const hits = filterWorldEntries(entries, { query: '山门', status: 'all' });
    assert.deepEqual(hits.map(([uid]) => uid), ['0']);
    assert.strictEqual(hits[0][1], entries[0][1], '返回原条目标组,不复制/改数据');
});

test('主/次关键词匹配:大小写不敏感,空 query 不过滤', () => {
    assert.deepEqual(
        filterWorldEntries(entries, { query: 'SWORD', status: 'all' }).map(([uid]) => uid),
        ['1'],
        'primary key must match case-insensitively',
    );
    assert.deepEqual(
        filterWorldEntries(entries, { query: 'STONE', status: 'all' }).map(([uid]) => uid),
        ['0'],
        'secondary keyword is still a keyword locator',
    );
    assert.equal(filterWorldEntries(entries, { query: '  ', status: 'all' }).length, entries.length);
});

test('启用态筛选:enabled/disabled 只按条目 disable 展示,缺省 disable 视为启用', () => {
    assert.deepEqual(
        filterWorldEntries(entries, { query: '', status: 'enabled' }).map(([uid]) => uid),
        ['0', '2'],
    );
    assert.deepEqual(
        filterWorldEntries(entries, { query: '', status: 'disabled' }).map(([uid]) => uid),
        ['1'],
    );
    assert.deepEqual(entries.map(([uid]) => uid), ['0', '1', '2'], '持久顺序不被筛选重排');
});

test('空结果:有筛选条件但命中 0 条,filter active 保持 true', () => {
    assert.equal(typeof worldEntryFilterActive, 'function', 'studio.tsx must export worldEntryFilterActive');
    const filter = { query: '不存在的线索', status: 'all' };
    assert.deepEqual(filterWorldEntries(entries, filter), []);
    assert.equal(worldEntryFilterActive(filter), true);
});

test('fallback 标题可搜索:无 comment/key 的 #7 与选中可见性同规则', () => {
    const fallbackEntries = [
        ['7', { uid: 7, comment: '', key: [], keysecondary: [], disable: false, order: 70 }],
    ];
    const filter = { query: '#7', status: 'all' };
    assert.deepEqual(filterWorldEntries(fallbackEntries, filter).map(([uid]) => uid), ['7']);
    assert.equal(worldEntryVisibleInFilter(fallbackEntries, '7', filter), true);
});

test('选中项被过滤:visible 判定为 false,但不改选中 UID 本身', () => {
    assert.equal(typeof worldEntryVisibleInFilter, 'function', 'studio.tsx must export worldEntryVisibleInFilter');
    const filter = { query: '山门', status: 'all' };
    assert.equal(worldEntryVisibleInFilter(entries, '1', filter), false);
    assert.equal(worldEntryVisibleInFilter(entries, '0', filter), true);
    assert.equal(worldEntryVisibleInFilter(entries, 'missing', filter), false);
    assert.equal(entries[1][1].uid, 1, 'UID 数据不因筛选被改写');
});

test('清除筛选:回默认态后全量按原顺序恢复,输入数组与条目对象未变异', () => {
    assert.equal(typeof clearWorldEntryFilter, 'function', 'studio.tsx must export clearWorldEntryFilter');
    const beforeKeys = entries.map(([uid]) => uid);
    const beforeJson = JSON.stringify(entries);
    const filter = { query: 'sword', status: 'disabled' };
    assert.deepEqual(filterWorldEntries(entries, filter).map(([uid]) => uid), ['1']);
    const cleared = clearWorldEntryFilter();
    assert.deepEqual(cleared, { query: '', status: 'all' });
    assert.equal(worldEntryFilterActive(cleared), false);
    assert.deepEqual(filterWorldEntries(entries, cleared).map(([uid]) => uid), beforeKeys);
    assert.equal(JSON.stringify(entries), beforeJson);
});

test('UI 接线钉住:列表只渲过滤结果;选中隐藏提示与一键清除真实挂在页面上', () => {
    const src = readFileSync(join(SRC, 'components/views/studio.tsx'), 'utf8');
    assert.ok(src.includes('data-wb-filter-query'), 'filter input hook missing');
    assert.ok(src.includes('data-wb-filter-status'), 'enabled-state select hook missing');
    assert.ok(src.includes('data-wb-filter-clear'), 'clear-filter action missing');
    assert.ok(src.includes('data-wb-selected-filtered'), 'selected-entry-filtered notice missing');
    assert.match(src, /filterWorldEntries\(entries,\s*entryFilter\)/, 'entries list must render through filterWorldEntries(entries, entryFilter)');
    assert.match(src, /clearWorldEntryFilter\(\)/, 'clear action must reset through clearWorldEntryFilter()');
});
