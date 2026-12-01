#!/usr/bin/env node
/**
 * generate-seed-manifest.mjs — rebuild `default/_seed/.seed-manifest.json`.
 *
 * The manifest is the pool's provenance contract: it lands inside
 * `<dataRoot>/_seed/` at provision time, and reconcileSeedPool uses it to
 * tell release debris (entries byte-identical to a `retired` inventory or
 * to the card's own embedded files) from operator-modified copies.
 *
 * Usage:
 *   node scripts/generate-seed-manifest.mjs [--retired <gitref>:<subdir>]...
 *
 *   --retired <gitref>:<subdir>  inventory a payload tree as it existed at a
 *       git ref (e.g. b0bf563^:card-apps) and record it under `retired` —
 *       pools created by that release can then be proved stale by content
 *       instead of by guessing.
 *
 * Deterministic: no timestamps — rerunning on an unchanged tree produces an
 * identical file, so diffs stay meaningful.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR = path.resolve(HERE, '..', 'default', '_seed');
const MANIFEST_NAME = '.seed-manifest.json';
const OUT = path.join(SEED_DIR, MANIFEST_NAME);
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Inventory {relpath: {sha256, bytes}} for a real directory tree. */
function inventoryDir(root, base = root) {
    const inv = {};
    const stack = [root];
    while (stack.length) {
        const cur = stack.pop();
        for (const e of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (e.name === '.git' || e.name === MANIFEST_NAME) continue;
            const full = path.join(cur, e.name);
            if (e.isDirectory()) { stack.push(full); continue; }
            if (!e.isFile()) continue;
            const buf = fs.readFileSync(full);
            inv[path.relative(base, full).split(path.sep).join('/')] = { sha256: sha256(buf), bytes: buf.length };
        }
    }
    return inv;
}

/** Inventory a git ref's subtree without checking it out. */
function inventoryGitRef(ref, subdir) {
    const prefix = `apps/server/default/_seed${subdir ? `/${subdir}` : ''}`;
    const names = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-tree', '-rz', '--name-only', ref, '--', prefix], { cwd: REPO_ROOT, encoding: 'utf8' })
        .split('\0').filter(Boolean);
    const out = {};
    for (const name of names) {
        const buf = execFileSync('git', ['show', `${ref}:${name}`], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 });
        const rel = name.slice(`apps/server/default/_seed/`.length);
        out[rel] = { sha256: sha256(buf), bytes: buf.length };
    }
    return out;
}

const retired = {};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
    if (args[i] !== '--retired') continue;
    const [ref, subdir = ''] = (args[++i] || '').split(':');
    if (!ref) throw new Error('--retired needs <gitref>[:<subdir-under-_seed>]');
    const inv = inventoryGitRef(ref, subdir);
    for (const [rel, meta] of Object.entries(inv)) {
        const segs = rel.split('/');
        // group as <templateDir>/<entry>/<inner...>; a file-level entry keeps '.' as its inner key
        const top = segs.length > 2 ? segs.slice(0, 2).join('/') : rel;
        const inner = segs.length > 2 ? segs.slice(2).join('/') : '.';
        (retired[top] = retired[top] || {})[inner] = meta;
    }
}

const manifest = {
    version: 1,
    payload: inventoryDir(SEED_DIR),
    retired,
};
fs.writeFileSync(OUT, JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${OUT}`);
console.log(`  payload entries: ${Object.keys(manifest.payload).length}`);
for (const [k, v] of Object.entries(retired)) {
    console.log(`  retired inventory ${k}: ${Object.keys(v).length} files`);
}
