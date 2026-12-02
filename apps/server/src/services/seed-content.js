/**
 * seed-content — instance-level seed pool materialized into accounts.
 *
 * `<dataRoot>/_seed/` is a skeleton user home: each subdirectory is named
 * after a USER_DIRECTORY_TEMPLATE value and holds entries copied into the
 * matching per-account directory when a new account is created — a
 * registration, or the bootstrap default-user record that initUserStorage
 * creates on a fresh data root. `default/_seed/` ships release payloads so
 * a clean install has a pool (provisionSeedPool); an existing
 * `<dataRoot>/_seed/` is operator-owned and always wins. Example:
 * `_seed/card-apps/我没想当掌门啊/` lands at
 * `<dataRoot>/<handle>/card-apps/我没想当掌门啊/`.
 *
 * Semantics:
 *   - Copy-only: nothing under _seed is reachable by any user-facing API.
 *     It is not a merged-read layer like `_library` (shared characters) —
 *     reads of the pool would bypass per-user isolation, so no endpoint
 *     resolves against it.
 *   - Never overwrites: an already-existing destination entry is skipped
 *     wholesale, so the pass is idempotent and user edits always win.
 *   - Upgrade-aware, not silent: an EXISTING pool is reconciled against
 *     the shipped `.seed-manifest.json` fingerprints (reconcileSeedPool).
 *     `card-apps/` entries provably byte-identical to a retired release
 *     payload — or to the card's own embedded files — are quarantined
 *     into `_seed/_retired/` so they stop shadowing embedded assets for
 *     new accounts; anything else stays put and is reported for explicit
 *     operator replacement. Nothing is deleted and nothing ambiguous is
 *     touched.
 *   - Non-fatal: a missing or unreadable pool, and any individual entry
 *     that fails to copy, is reported on the return value instead of
 *     thrown — callers must not let seeding block account creation.
 *   - Atomic publish: entries copy into a staging sibling first and are
 *     linked/moved into place only when complete. A mid-copy failure
 *     never leaves a partial destination behind (which the skip-on-exists
 *     rule would then preserve forever — the poisoned-directory bug).
 *   - `.git` entries are skipped, matching the CardApp walk/pack
 *     conventions (a seed card's repo history belongs to the seed, not
 *     to the receiving account).
 *
 * The pool is NOT inside any user root (`getAllUserHandles` enumerates
 * `user:` storage keys, not dataRoot subdirectories) and can never
 * collide with a handle (`sanitizeRequestedHandle` maps `_` to `-`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readCardFromPng } from '@utopinn/formats';
import { USER_DIRECTORY_TEMPLATE } from '../constants.js';
import { serverDirectory } from '../server-directory.js';
import { setPermissionsSync } from '../util.js';

/** Seed pool root directory name (instance-level, not per-user). */
export const SEED_ROOT_DIRNAME = '_seed';

/**
 * Pool provenance manifest — lives at `default/_seed/.seed-manifest.json`,
 * copies into `<dataRoot>/_seed/` at provision time (a pool carrying the
 * shipped manifest byte-for-byte is provably release-provisioned at that
 * manifest level). `payload` fingerprints the shipped entries; `retired`
 * carries inventories of payloads previous releases shipped but this one
 * does not — a pool entry byte-identical to a retired inventory is
 * provably release debris, not operator content.
 */
export const SEED_MANIFEST_FILENAME = '.seed-manifest.json';

/** Quarantine root inside the pool for retired entries (renamed, never deleted). */
export const SEED_RETIRED_DIRNAME = '_retired';

/**
 * Shipped seed payload — `<server>/default/_seed/`. scaffold can only
 * carry single index-declared files, so release directory payloads
 * (CardApp tree, world book) live here and provisionSeedPool materializes
 * them into `<dataRoot>/_seed/` on a fresh install.
 */
export const DEFAULT_SEED_SOURCE_DIR = path.join(serverDirectory, 'default', SEED_ROOT_DIRNAME);

/** Entry names that are never copied out of the pool. */
const SEED_ENTRY_EXCLUSIONS = new Set(['.git']);

/**
 * fs.cp filter — the top-level exclusion only sees the pool's first level;
 * a seed card may still carry its own `.git` (CardApp Studio versioning)
 * deeper in the tree, which must not follow it into the account.
 */
const seedCopyFilter = (source) => !SEED_ENTRY_EXCLUSIONS.has(path.basename(source));

/**
 * `<dataRoot>/_seed`. When DATA_ROOT is unset (pure unit tests) it is
 * derived from `directories.root` (`<dataRoot>/<handle>`) — same strategy
 * as getSharedCharactersDir. Neither available → null, the pool misses.
 * @param {import('../users.js').UserDirectoryList} [directories]
 * @returns {string|null}
 */
export function getSeedRoot(directories) {
    const dataRoot = globalThis.DATA_ROOT
        || (typeof directories?.root === 'string' && directories.root ? path.dirname(directories.root) : '');
    return dataRoot ? path.join(dataRoot, SEED_ROOT_DIRNAME) : null;
}

/**
 * Estimated byte footprint of copying a pool entry — mirrors the copy
 * plan exactly (SEED_ENTRY_EXCLUSIONS never land) so quota enforcement
 * neither over- nor under-counts. Same accounting primitive as
 * checkUserStorageQuota's usage measurement (getDirectorySizeBytes).
 * @param {string} source Pool entry absolute path
 * @returns {Promise<number>} bytes (0 when unreadable — the copy will fail on its own)
 */
export async function estimateSeedEntryBytes(source) {
    let stat;
    try {
        stat = await fs.promises.stat(source);
    } catch {
        return 0;
    }
    if (!stat.isDirectory()) {
        return stat.size;
    }
    // Same walk-and-tolerate semantics as admin-settings'
    // getDirectorySizeBytes, plus the copy filter's exclusions.
    let total = 0;
    const stack = [source];
    while (stack.length > 0) {
        const current = stack.pop();
        let entries;
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (SEED_ENTRY_EXCLUSIONS.has(entry.name)) {
                continue;
            }
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(fullPath);
                continue;
            }
            if (!entry.isFile()) {
                continue;
            }
            try {
                total += (await fs.promises.stat(fullPath)).size;
            } catch {
                // Unreadable files surface as copy errors, not budget.
            }
        }
    }
    return total;
}

/**
 * Copies `source` into a `.seed-*` staging sibling of `destination` and
 * publishes it atomically: directories claim their name with mkdir
 * (EEXIST = someone else owns it — existing content always wins), files
 * with link(2). fs.cp materializes a directory before copying its
 * children, so copying into staging keeps a nested read failure
 * invisible; the target only ever sees complete payloads. A failure
 * after the claim unwinds only its own partial destination, so the next
 * pass retries clean.
 * @param {string} source Payload absolute path (file or directory)
 * @param {string} destination Target absolute path (must not exist yet)
 * @returns {Promise<'copied'|'skipped'>} 'skipped' when the destination name was taken
 * @throws {Error} copy/publish failures (destination left un-claimed or unwound)
 */
async function publishSeedCopy(source, destination) {
    const parent = path.dirname(destination);
    // Same-filesystem staging sibling — publish is rename/link, never a
    // second copy. `.seed-*` is inert to every reader of the target
    // directory (card libraries address named entries).
    const staging = path.join(parent, `.seed-${path.basename(destination)}-${crypto.randomBytes(6).toString('hex')}`);
    // True once the destination name is ours to unwind on failure.
    let claimed = false;
    try {
        await fs.promises.mkdir(parent, { recursive: true });
        await fs.promises.cp(source, staging, { recursive: true, force: false, errorOnExist: false, filter: seedCopyFilter });
        // Pool files may be read-only; the copies must stay writable
        // (same convention as content-manager).
        setPermissionsSync(staging);
        const stagedStat = await fs.promises.stat(staging);
        if (stagedStat.isDirectory()) {
            // mkdir is the atomic claim: EEXIST means the name was taken
            // after the caller's existence check — existing content wins.
            await fs.promises.mkdir(destination);
            claimed = true;
            for (const child of await fs.promises.readdir(staging)) {
                await fs.promises.rename(path.join(staging, child), path.join(destination, child));
            }
        } else {
            // link(2) is the atomic no-clobber publish for files.
            await fs.promises.link(staging, destination);
            claimed = true;
        }
        return 'copied';
    } catch (error) {
        if (error?.code === 'EEXIST') {
            // Lost the race for the name — whoever owns it wins.
            return 'skipped';
        }
        if (claimed) {
            // A mid-publish failure leaves our own partial claim behind —
            // unwind it so the next pass retries clean.
            await fs.promises.rm(destination, { recursive: true, force: true }).catch(() => {});
        }
        throw error;
    } finally {
        await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
}

/**
 * Copies every pool entry into the matching user directory. Call sites are
 * account-creation points only (registration, the initUserStorage-created
 * bootstrap account) plus the deliberate scripts/seed-accounts.js backfill —
 * existing accounts are never re-seeded at boot, matching /etc/skel: the
 * skeleton applies to a NEW home, never re-pours into lived-in ones.
 * @param {import('../users.js').UserDirectoryList} directories Target user directories
 * @param {object} [options]
 * @param {boolean} [options.dryRun] Report what would be copied without writing
 * @param {(bytes: number) => Promise<{usageBytes:number, quotaBytes:number, message:string}|null>} [options.checkQuota]
 *   Optional pre-copy reservation: called with the estimated entry size and
 *   must resolve to a violation descriptor when the write would overflow the
 *   account quota (checkUserStorageQuota with {fresh:true} is the intended
 *   implementation — the same accounting shared-card installation uses).
 *   A violation skips the entry wholesale and reports it on `quotaSkipped`.
 * @returns {Promise<{copied: string[], skipped: string[], quotaSkipped: {destination:string, bytes:number, message:string}[], errors: {source: string, error: Error}[]}>}
 */
export async function seedUserDirectories(directories, { dryRun = false, checkQuota = null } = {}) {
    const report = { copied: [], skipped: [], quotaSkipped: [], errors: [] };
    const seedRoot = getSeedRoot(directories);
    if (!seedRoot || typeof directories !== 'object' || !directories) {
        return report;
    }

    // Probe the pool root once up front: a missing pool is the normal case
    // (empty report), while an unreadable one fails every per-key readdir
    // below — report it once instead of once per template key.
    try {
        await fs.promises.readdir(seedRoot);
    } catch (error) {
        if (error?.code !== 'ENOENT') {
            report.errors.push({ source: seedRoot, error });
        }
        return report;
    }

    for (const [key, templateDir] of Object.entries(USER_DIRECTORY_TEMPLATE)) {
        // `root` is '' — joining it would address the pool itself, and the
        // whole point of the pool is that it is NOT the user root.
        if (key === 'root' || !templateDir || typeof directories[key] !== 'string' || !directories[key]) {
            continue;
        }

        const seedDir = path.join(seedRoot, templateDir);
        let entries;
        try {
            entries = await fs.promises.readdir(seedDir, { withFileTypes: true });
        } catch (error) {
            // Missing/empty subdir is the normal case — only a real read
            // failure (ENOTDIR, EACCES, …) is worth reporting.
            if (error?.code !== 'ENOENT') {
                report.errors.push({ source: seedDir, error });
            }
            continue;
        }

        for (const entry of entries) {
            if (SEED_ENTRY_EXCLUSIONS.has(entry.name)) {
                continue;
            }
            const source = path.join(seedDir, entry.name);
            const destination = path.join(directories[key], entry.name);
            if (fs.existsSync(destination)) {
                report.skipped.push(destination);
                continue;
            }
            if (dryRun) {
                report.copied.push(destination);
                continue;
            }
            if (checkQuota) {
                const estimate = await estimateSeedEntryBytes(source);
                const violation = await checkQuota(estimate);
                if (violation) {
                    report.quotaSkipped.push({ destination, bytes: estimate, message: violation.message });
                    continue;
                }
            }

            try {
                const outcome = await publishSeedCopy(source, destination);
                if (outcome === 'skipped') {
                    report.skipped.push(destination);
                } else {
                    report.copied.push(destination);
                }
            } catch (error) {
                report.errors.push({ source, error });
            }
        }
    }

    return report;
}

/**
 * sha256 inventory {relpath: {sha256, bytes}} of a pool entry — the
 * provenance unit reconcile compares against the manifest. `.git`
 * subtrees are skipped like the copy filter, so an operator's own repo
 * history under a pool entry does not flip its fingerprint.
 * @param {string} root
 * @returns {Promise<Map<string,{sha256:string,bytes:number}>>}
 */
async function hashTreeSha256(root) {
    const inv = new Map();
    const stack = [root];
    while (stack.length > 0) {
        const current = stack.pop();
        for (const entry of await fs.promises.readdir(current, { withFileTypes: true })) {
            if (SEED_ENTRY_EXCLUSIONS.has(entry.name)) {
                continue;
            }
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(fullPath);
                continue;
            }
            if (!entry.isFile()) {
                continue;
            }
            const rel = path.relative(root, fullPath).split(path.sep).join('/');
            const buf = await fs.promises.readFile(fullPath);
            inv.set(rel, { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length });
        }
    }
    return inv;
}

/**
 * Exact-inventory comparison — every declared file must exist with the
 * same sha256 and size, and the pool side may carry no extras. Only an
 * exact match proves the entry is untouched release material; anything
 * else is presumed operator-modified.
 */
function inventoryMatches(declared, inv) {
    if (!declared || typeof declared !== 'object' || !(inv instanceof Map)) {
        return false;
    }
    const keys = Object.keys(declared);
    if (keys.length !== inv.size) {
        return false;
    }
    for (const rel of keys) {
        const got = inv.get(rel);
        const want = declared[rel];
        if (!got || got.sha256 !== want?.sha256 || got.bytes !== want?.bytes) {
            return false;
        }
    }
    return true;
}

/** Exact byte provenance for a single payload file. */
function fileMatchesFingerprint(buf, fingerprint) {
    return !!fingerprint
        && buf.length === Number(fingerprint.bytes)
        && crypto.createHash('sha256').update(buf).digest('hex') === fingerprint.sha256;
}

/** Atomic same-directory file publish used by payload migration. */
async function replaceFileAtomic(destination, bytes) {
    const staging = path.join(
        path.dirname(destination),
        `.seed-migrate-${path.basename(destination)}-${crypto.randomBytes(6).toString('hex')}`,
    );
    try {
        await fs.promises.writeFile(staging, bytes, { flag: 'wx' });
        setPermissionsSync(staging);
        await fs.promises.rename(staging, destination);
    } finally {
        await fs.promises.rm(staging, { force: true }).catch(() => {});
    }
}

/**
 * Replace a pool payload that is byte-proven to be an unchanged earlier
 * release file. The old bytes are copied into `_retired/` first; the target
 * itself is swapped by rename, so a crash cannot leave a half-written JSON
 * book behind and no account file is ever opened for writing.
 */
async function migrateSeedPayloadFile(seedRoot, rel, targetFile, sourceFile, report) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = path.join(seedRoot, SEED_RETIRED_DIRNAME, stamp, rel);
    try {
        const sourceBytes = await fs.promises.readFile(sourceFile);
        await fs.promises.mkdir(path.dirname(backup), { recursive: true });
        await fs.promises.copyFile(targetFile, backup);
        await replaceFileAtomic(targetFile, sourceBytes);
        report.migrated.push({ entry: rel, backedUpTo: path.relative(seedRoot, backup) });
        return true;
    } catch (error) {
        report.errors.push({ source: targetFile, error });
        return false;
    }
}

/**
 * What the starter card itself would extract for `card-apps/<name>` —
 * the embedded `card_app.files` decoded the same way
 * card-runtime/mounts.js decodes them (data: URLs → binary payload,
 * text → utf8), hashed into the same inventory shape. `name` resolves
 * against the pool's own `characters/` first, then the shipped
 * `default/scaffold/characters/`. null when no card embeds files.
 */
async function embeddedCardAppInventory(seedRoot, name) {
    for (const pngPath of [
        path.join(seedRoot, 'characters', `${name}.png`),
        path.join(serverDirectory, 'default', 'scaffold', 'characters', `${name}.png`),
    ]) {
        let files;
        try {
            const card = JSON.parse(readCardFromPng(await fs.promises.readFile(pngPath)));
            files = card?.data?.extensions?.card_app?.files;
        } catch {
            continue;
        }
        if (!files || typeof files !== 'object') {
            continue;
        }
        const inv = {};
        for (const [filePath, content] of Object.entries(files)) {
            if (typeof content !== 'string') {
                continue;
            }
            const rel = filePath.replace(/\\/g, '/');
            const base64 = content.match(/^data:[^;]+;base64,(.+)$/s);
            const buf = base64 ? Buffer.from(base64[1], 'base64') : Buffer.from(content, 'utf8');
            inv[rel] = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
        }
        return inv;
    }
    return null;
}

/**
 * Move a provably-stale pool entry into `<seedRoot>/_retired/<ts>/…`.
 * Quarantine is a rename — nothing is deleted, so an operator who
 * disagrees can move it back; `seedUserDirectories` never reads
 * `_retired` (it only walks USER_DIRECTORY_TEMPLATE subdirectories).
 */
async function quarantineSeedEntry(seedRoot, rel, entryDir, report) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(seedRoot, SEED_RETIRED_DIRNAME, stamp, rel);
    try {
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.rename(entryDir, dest);
        report.retired.push({ entry: rel, quarantinedTo: path.relative(seedRoot, dest) });
    } catch (error) {
        report.errors.push({ source: entryDir, error });
    }
}

/**
 * Reconcile an EXISTING pool against the shipped manifest — runs every
 * boot inside provisionSeedPool's `exists` branch so an upgrade can act
 * on what the previous release left behind.
 *
 * The concrete harm this prevents: a pool provisioned by the previous
 * release carries `card-apps/<name>` — and mounts.js serves files on
 * disk before embedded ones, so every new account inheriting that copy
 * silently keeps the OLD panel even though the new starter PNG embeds a
 * newer tree. The sweep retires a pool `card-apps/<name>` only when its
 * bytes prove it is release material (byte-identical to a `retired`
 * manifest inventory, or to what the card itself would extract — a
 * redundant duplicate, not operator work). Anything else is left in
 * place and reported on `stale` for EXPLICIT operator replacement —
 * `<dataRoot>/_seed` is operator-owned and nothing here deletes or
 * overwrites ambiguous content.
 *
 * @param {string} seedRoot Existing `<dataRoot>/_seed`
 * @param {object} [options]
 * @param {string} [options.sourceDir] Shipped payload root (for tests)
 * @returns {Promise<{manifestMatch:boolean, retired:{entry:string,quarantinedTo:string}[], migrated:{entry:string,backedUpTo:string}[], stale:{entry:string,reason:string}[], errors:{source:string,error:Error}[]}>}
 */
export async function reconcileSeedPool(seedRoot, { sourceDir = DEFAULT_SEED_SOURCE_DIR } = {}) {
    const report = { manifestMatch: false, retired: [], migrated: [], stale: [], errors: [] };
    const manifestPath = path.join(sourceDir, SEED_MANIFEST_FILENAME);
    let manifest;
    let manifestBytes;
    try {
        manifestBytes = await fs.promises.readFile(manifestPath);
        manifest = JSON.parse(manifestBytes.toString('utf8'));
    } catch {
        // Older payloads carried no manifest — without fingerprints there is
        // nothing to prove staleness against; leave the pool untouched.
        return report;
    }
    const poolManifest = await fs.promises.readFile(path.join(seedRoot, SEED_MANIFEST_FILENAME)).catch(() => null);
    report.manifestMatch = !!(poolManifest && poolManifest.equals(manifestBytes));
    let poolManifestJson = null;
    try {
        poolManifestJson = poolManifest ? JSON.parse(poolManifest.toString('utf8')) : null;
    } catch {
        poolManifestJson = null;
    }

    const poolCardApps = path.join(seedRoot, 'card-apps');
    let entries = [];
    try {
        entries = await fs.promises.readdir(poolCardApps, { withFileTypes: true });
    } catch (error) {
        if (error?.code !== 'ENOENT') {
            report.errors.push({ source: poolCardApps, error });
        }
    }
    for (const entry of entries) {
        const rel = `card-apps/${entry.name}`;
        const entryDir = path.join(poolCardApps, entry.name);
        if (!entry.isDirectory()) {
            report.stale.push({ entry: rel, reason: 'unexpected file under card-apps/' });
            continue;
        }
        let inv;
        try {
            inv = await hashTreeSha256(entryDir);
        } catch (error) {
            report.errors.push({ source: entryDir, error });
            continue;
        }
        if (inventoryMatches(manifest.retired?.[rel], inv)) {
            await quarantineSeedEntry(seedRoot, rel, entryDir, report);
            continue;
        }
        const embedded = await embeddedCardAppInventory(seedRoot, entry.name);
        if (embedded && inventoryMatches(embedded, inv)) {
            // Byte-identical to what the card embeds — the pool copy is
            // redundant, and keeping it invites silent divergence.
            await quarantineSeedEntry(seedRoot, rel, entryDir, report);
            continue;
        }
        report.stale.push({
            entry: rel,
            reason: 'pool card-app copy neither matches a known release payload nor the card\'s embedded files — presumed operator-modified; it keeps shadowing the embedded tree for NEW accounts until replaced or retired (see _seed/README.md)',
        });
    }

    // Declared-payload drift is normally reported, never auto-replaced —
    // operator edits to a pool file are real edits, not shadowing. The one
    // deliberate exception is an upgrade chain: when the pool's own previous
    // provenance manifest fingerprints this exact file and the bytes still
    // match that fingerprint, the file is provably an unchanged release
    // payload rather than operator work. Only then is it swapped for the
    // shipped successor (old bytes preserved under `_retired/`). Anything
    // else stays put and remains a stale report.
    let payloadMigrationFailed = false;
    for (const [rel, want] of Object.entries(manifest.payload ?? {})) {
        const file = path.join(seedRoot, rel);
        if (!fs.existsSync(file)) {
            report.stale.push({ entry: rel, reason: 'declared payload file missing from the pool' });
            continue;
        }
        try {
            const currentBytes = await fs.promises.readFile(file);
            if (fileMatchesFingerprint(currentBytes, want)) {
                continue;
            }
            const sourceFile = path.join(sourceDir, rel);
            const sourceBytes = await fs.promises.readFile(sourceFile).catch(() => null);
            const priorFingerprint = poolManifestJson?.payload?.[rel];
            if (sourceBytes
                && fileMatchesFingerprint(sourceBytes, want)
                && fileMatchesFingerprint(currentBytes, priorFingerprint)) {
                const migrated = await migrateSeedPayloadFile(seedRoot, rel, file, sourceFile, report);
                payloadMigrationFailed ||= !migrated;
                continue;
            }
            report.stale.push({ entry: rel, reason: 'pool copy differs from the shipped payload — presumed operator-modified' });
        } catch (error) {
            report.errors.push({ source: file, error });
        }
    }

    if (report.migrated.length > 0 && !payloadMigrationFailed) {
        // Advance the pool's provenance marker after successful payload
        // migration. This is what makes the NEXT release able to prove the
        // same file again; the payload hashes inside the manifest still
        // protect any operator-modified content from being overwritten. If
        // any proven payload migration itself failed, keep the old manifest
        // so the next boot can still prove and retry that file.
        try {
            await replaceFileAtomic(path.join(seedRoot, SEED_MANIFEST_FILENAME), manifestBytes);
            report.manifestMatch = true;
        } catch (error) {
            report.errors.push({ source: path.join(seedRoot, SEED_MANIFEST_FILENAME), error });
        }
    }
    return report;
}

/**
 * First-boot pool provisioning — materializes `<dataRoot>/_seed/` from
 * the shipped `default/_seed/` payload when the data root has no pool.
 *
 * `default/scaffold/` can only declare single files (CONTENT_TYPES), so
 * release directory payloads (the starter card's CardApp tree, its world
 * book) ship as `default/_seed/` and land here:
 *
 *   - fresh install → the payload becomes the pool, and the starter
 *     card's companions reach the first registered account;
 *   - an already-existing `<dataRoot>/_seed` → skipped wholesale —
 *     an operator-provisioned pool always wins, never merged, never
 *     overwritten — but it IS reconciled against the shipped manifest
 *     (reconcileSeedPool): provably-stale `card-apps/` shadows from
 *     previous releases are quarantined to `_retired/`, everything else
 *     is reported for explicit replacement. Idempotent: the existence
 *     gate means the copy does not re-run on subsequent boots.
 *
 * The whole tree publishes through the same staged `.seed-*` copy +
 * mkdir-claim used per account: a failure either unwinds the claimed
 * `_seed` entirely (so the next boot retries a clean provision instead
 * of pinning a half-written pool behind the existence gate) or lands
 * nothing at all. Failures are collected on `errors` — the caller warns
 * and continues; a broken starter card must not stop the server.
 * @param {object} [options]
 * @param {string} [options.sourceDir] Payload root (default: <server>/default/_seed)
 * @returns {Promise<{provisioned: boolean, reason: 'provisioned'|'exists'|'no-payload'|'no-data-root'|'failed', errors: {source: string, error: Error}[], reconcile?: object}>}
 */
export async function provisionSeedPool({ sourceDir = DEFAULT_SEED_SOURCE_DIR } = {}) {
    const report = { provisioned: false, reason: 'no-data-root', errors: [] };
    const seedRoot = getSeedRoot();
    if (!seedRoot) {
        return report;
    }
    if (!sourceDir || !fs.existsSync(sourceDir)) {
        report.reason = 'no-payload';
        return report;
    }
    if (fs.existsSync(seedRoot)) {
        report.reason = 'exists';
        report.reconcile = await reconcileSeedPool(seedRoot, { sourceDir });
        return report;
    }
    try {
        const outcome = await publishSeedCopy(sourceDir, seedRoot);
        report.provisioned = outcome === 'copied';
        report.reason = outcome === 'copied' ? 'provisioned' : 'exists';
    } catch (error) {
        report.reason = 'failed';
        report.errors.push({ source: sourceDir, error });
    }
    return report;
}
