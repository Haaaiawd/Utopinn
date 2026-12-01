// compat 面:harness/legacy UI 专用,产品调用走 /api/utopinn/*(收敛方案 .skeinn/design/legacy-convergence.md,TASK-035)。
import path from 'node:path';
import fs from 'node:fs';

import mime from 'mime-types';
import express from 'express';
import sanitize from 'sanitize-filename';
import { createGitClient } from '../git/client.js';

import { resolvePathWithinParent } from '../util.js';
import { loadCardData, ensureCardAppAssets, CardRuntimeError } from '../card-runtime/mounts.js';

export const router = express.Router();

// CardApp files are user-editable hot content. Keep the existing URLs stable,
// but make every GET revalidate so an edit is visible without clearing the
// whole origin cache. The entry module still carries its activation URL.
router.use((request, response, next) => {
    if (request.method === 'GET') {
        response.setHeader('Cache-Control', 'private, no-cache, max-age=1');
        response.setHeader('Vary', 'Cookie');
        // Opaque-origin consumers (sandboxed card-runtime iframes) embed card
        // binaries via <img>/<link> — helmet's global CORP same-origin would
        // block them. Cross-origin is safe: card assets are public media.
        response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    }
    next();
});

// ==================== Git Version Control ====================

const gitClient = createGitClient();
console.info(`[card-app] Git backend: ${gitClient.backend}`);

/**
 * Ensure a CardApp directory has a git repo initialized.
 * @param {string} charDir - The character's card-app directory
 */
async function ensureGitRepo(charDir) {
    if (!fs.existsSync(charDir)) {
        fs.mkdirSync(charDir, { recursive: true });
    }
    const gitDir = path.join(charDir, '.git');
    if (!fs.existsSync(gitDir)) {
        await gitClient.init(charDir);
        await gitClient.setConfig(charDir, 'user.name', 'CardApp Studio');
        await gitClient.setConfig(charDir, 'user.email', 'studio@luker.local');
        // Initial commit if files exist
        const files = fs.readdirSync(charDir).filter(f => f !== '.git');
        if (files.length > 0) {
            await gitClient.commitIfChanged(charDir, 'Initial commit');
        }
    }
}

/**
 * Auto-commit changes in a CardApp directory.
 * @param {string} charDir - The character's card-app directory
 * @param {string} message - Commit message
 */
async function autoCommit(charDir, message) {
    try {
        const gitDir = path.join(charDir, '.git');
        if (!fs.existsSync(gitDir)) return;
        await gitClient.commitIfChanged(charDir, message);
    } catch (err) {
        console.warn('[card-app] Auto-commit failed:', err.message);
    }
}

/**
 * List all files in a CardApp directory (recursive).
 * GET /api/card-app/:charId/files
 */
router.get('/:charId/files', (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        if (!charId) {
            return response.sendStatus(400);
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        if (!fs.existsSync(charDir)) {
            return response.json({ files: [] });
        }

        const files = [];
        function walk(dir, prefix = '') {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.name === '.git') continue;
                const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
                const fullPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    files.push({ path: relativePath, type: 'directory' });
                    walk(fullPath, relativePath);
                } else if (entry.isFile()) {
                    const stat = fs.statSync(fullPath);
                    files.push({ path: relativePath, type: 'file', size: stat.size });
                }
            }
        }
        walk(charDir);
        return response.json({ files });
    } catch (err) {
        console.error('[card-app] Error listing files:', err);
        return response.sendStatus(500);
    }
});

/**
 * Write (create or overwrite) a CardApp file.
 * PUT /api/card-app/:charId/*
 */
router.put('/:charId/*', express.json({ limit: '5mb' }), (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const filePath = decodeURIComponent(request.params[0]);

        if (!charId || !filePath) {
            return response.sendStatus(400);
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        const fullPath = resolvePathWithinParent(charDir, filePath);

        if (!fullPath) {
            return response.status(400).json({ error: 'Invalid file path' });
        }

        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const content = request.body?.content;
        if (typeof content !== 'string') {
            return response.status(400).json({ error: 'Missing content field' });
        }

        fs.writeFileSync(fullPath, content, 'utf8');
        // Auto-commit after write
        autoCommit(charDir, `[Studio] write ${filePath}`).catch(() => {});
        return response.json({ ok: true });
    } catch (err) {
        console.error('[card-app] Error writing file:', err);
        return response.sendStatus(500);
    }
});

/**
 * Delete a CardApp file.
 * DELETE /api/card-app/:charId/*
 */
router.delete('/:charId/*', (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const filePath = decodeURIComponent(request.params[0]);

        if (!charId || !filePath) {
            return response.sendStatus(400);
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        const fullPath = resolvePathWithinParent(charDir, filePath);

        if (!fullPath || !fs.existsSync(fullPath)) {
            return response.sendStatus(404);
        }

        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
        } else {
            fs.unlinkSync(fullPath);
        }
        // Auto-commit after delete
        autoCommit(charDir, `[Studio] delete ${filePath}`).catch(() => {});
        return response.json({ ok: true });
    } catch (err) {
        console.error('[card-app] Error deleting file:', err);
        return response.sendStatus(500);
    }
});

/**
 * Rename/move a CardApp file.
 * POST /api/card-app/:charId/rename
 */
router.post('/:charId/rename', express.json(), (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const fromPath = String(request.body?.from || '').trim();
        const toPath = String(request.body?.to || '').trim();

        if (!charId || !fromPath || !toPath) {
            return response.status(400).json({ error: 'Missing charId, from, or to' });
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        const fullFrom = resolvePathWithinParent(charDir, fromPath);
        const fullTo = resolvePathWithinParent(charDir, toPath);

        if (!fullFrom || !fullTo) {
            return response.status(400).json({ error: 'Invalid file path' });
        }

        if (!fs.existsSync(fullFrom)) {
            return response.sendStatus(404);
        }

        const toDir = path.dirname(fullTo);
        if (!fs.existsSync(toDir)) {
            fs.mkdirSync(toDir, { recursive: true });
        }

        fs.renameSync(fullFrom, fullTo);
        // Auto-commit after rename
        autoCommit(charDir, `[Studio] rename ${fromPath} → ${toPath}`).catch(() => {});
        return response.json({ ok: true });
    } catch (err) {
        console.error('[card-app] Error renaming file:', err);
        return response.sendStatus(500);
    }
});

/**
 * Create a directory in a CardApp.
 * POST /api/card-app/:charId/mkdir
 */
router.post('/:charId/mkdir', express.json(), (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const dirPath = String(request.body?.path || '').trim();

        if (!charId || !dirPath) {
            return response.status(400).json({ error: 'Missing charId or path' });
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        const fullPath = resolvePathWithinParent(charDir, dirPath);

        if (!fullPath) {
            return response.status(400).json({ error: 'Invalid directory path' });
        }

        if (!fs.existsSync(fullPath)) {
            fs.mkdirSync(fullPath, { recursive: true });
        }
        return response.json({ ok: true });
    } catch (err) {
        console.error('[card-app] Error creating directory:', err);
        return response.sendStatus(500);
    }
});

/**
 * Get git commit history for a CardApp.
 * GET /api/card-app/:charId/history
 */
router.get('/:charId/history', async (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        if (!charId) {
            return response.sendStatus(400);
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        await ensureGitRepo(charDir);

        const commits = await gitClient.log(charDir, 50);
        return response.json({ commits });
    } catch (err) {
        console.error('[card-app] Error getting history:', err);
        return response.sendStatus(500);
    }
});

/**
 * Rollback a CardApp to a specific commit.
 * POST /api/card-app/:charId/rollback
 */
router.post('/:charId/rollback', express.json(), async (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const hash = String(request.body?.hash || '').trim();

        if (!charId || !hash) {
            return response.status(400).json({ error: 'Missing charId or hash' });
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        const gitDir = path.join(charDir, '.git');
        if (!fs.existsSync(gitDir)) {
            return response.status(400).json({ error: 'No git repository found' });
        }

        await gitClient.resetHard(charDir, hash);
        return response.json({ ok: true });
    } catch (err) {
        console.error('[card-app] Error rolling back:', err);
        return response.sendStatus(500);
    }
});

/**
 * Get diff for a specific commit.
 * GET /api/card-app/:charId/diff/:hash
 */
router.get('/:charId/diff/:hash', async (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const hash = String(request.params.hash || '').trim();

        if (!charId || !hash) {
            return response.sendStatus(400);
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        const gitDir = path.join(charDir, '.git');
        if (!fs.existsSync(gitDir)) {
            return response.status(400).json({ error: 'No git repository found' });
        }

        const diff = await gitClient.diff(charDir, hash);
        return response.json({ diff });
    } catch (err) {
        console.error('[card-app] Error getting diff:', err);
        return response.sendStatus(500);
    }
});

/**
 * Serve CardApp files for a character.
 * GET /api/card-app/:charId/*
 */
router.get('/:charId/*', async (request, response) => {
    try {
        const charId = sanitize(String(request.params.charId));
        const filePath = decodeURIComponent(request.params[0]);

        if (!charId || !filePath) {
            return response.sendStatus(400);
        }

        const charDir = path.join(request.user.directories.cardApps, charId);
        let fullPath = resolvePathWithinParent(charDir, filePath);

        // Seeded characters keep card_app.files inside the PNG until the first
        // mount or import extracts them; without this the legacy UI's
        // activateCardApp hits 404 on the entry module. Mirror the card-runtime
        // lazy extraction — ensureCardAppAssets leaves files already on disk
        // authoritative, so nothing user-edited is overwritten. The decoded
        // tree is reserved against the account quota before any file lands —
        // a denial answers 413 instead of silently stranding the account
        // over quota.
        if (!fullPath || !fs.existsSync(fullPath)) {
            try {
                const card = await loadCardData(request.user.directories, charId);
                // users.js is imported lazily: its module graph reads config
                // at load time, which bare test imports of this router lack.
                const { checkUserStorageQuota } = await import('../users.js');
                if (card && await ensureCardAppAssets(card, request.user.directories, charId, charId, {
                    checkQuota: (bytes) => checkUserStorageQuota(request.user, bytes, { fresh: true }),
                })) {
                    fullPath = resolvePathWithinParent(charDir, filePath);
                }
            } catch (err) {
                if (err instanceof CardRuntimeError && err.status === 413) {
                    return response.status(413).json({ error: err.message, usedBytes: err.extra?.usageBytes, quotaBytes: err.extra?.quotaBytes });
                }
                /* other extraction failures fall through to the normal 404 */
            }
        }

        if (!fullPath || !fs.existsSync(fullPath)) {
            return response.sendStatus(404);
        }

        const contentType = mime.lookup(fullPath) || 'application/octet-stream';
        response.setHeader('Content-Type', contentType);
        return response.sendFile(fullPath);
    } catch (err) {
        console.error('[card-app] Error serving file:', err);
        return response.sendStatus(500);
    }
});

/**
 * Extract card_app.files from character data to the card-apps directory.
 * Removes the files content from the character data object (mutates it).
 *
 * Quota posture (mirrors card-runtime/mounts.js ensureCardAppAssets): the
 * total DECODED size is reserved through `checkQuota` before any file is
 * written — the embedded payload already consumed request-length quota,
 * the extraction is the second copy and must not slip a ~1.4MB write past
 * accounting. A violation throws CardRuntimeError(413) BEFORE the first
 * write, so a denied extraction can never leave a partial tree; `files`
 * stays on the character data (nothing is lost — a later lazy extraction
 * re-reserves).
 * @param {object} charData - The character data object (parsed JSON)
 * @param {string} charId - The character ID (avatar name without .png)
 * @param {string} cardAppsDir - The card-apps base directory path
 * @param {object} [options]
 * @param {(bytes:number)=>Promise<object|null>} [options.checkQuota] pre-write reservation
 * @returns {Promise<boolean>} Whether any files were extracted
 * @throws {CardRuntimeError} 413 quota_exceeded when the reservation fails
 */
export async function extractCardAppFiles(charData, charId, cardAppsDir, { checkQuota = null } = {}) {
    const cardApp = charData?.data?.extensions?.card_app;
    if (!cardApp?.files || typeof cardApp.files !== 'object') {
        return false;
    }

    const files = cardApp.files;
    const entries = Object.entries(files);
    if (entries.length === 0) {
        return false;
    }

    const charAppDir = path.join(cardAppsDir, sanitize(charId));

    // Plan first: resolve targets and decode up front so the reservation
    // covers exactly what will land.
    const plan = [];
    let decodedBytes = 0;
    for (const [filePath, content] of entries) {
        const normalizedPath = String(filePath || '').replace(/\\/g, '/');
        const sanitizedPath = normalizedPath.split('/').map(segment => sanitize(segment)).join('/');
        // Security: ensure path is within the character's card-app directory
        const resolved = resolvePathWithinParent(charAppDir, normalizedPath);
        if (!resolved) {
            console.warn(`[card-app] Skipping file with invalid path: ${filePath}`);
            continue;
        }
        const fullPath = path.join(charAppDir, sanitizedPath);
        if (typeof content !== 'string') {
            continue;
        }
        const base64Match = content.startsWith('data:') ? content.match(/^data:[^;]+;base64,(.+)$/s) : null;
        const data = base64Match ? Buffer.from(base64Match[1], 'base64') : content;
        decodedBytes += base64Match ? data.length : Buffer.byteLength(data, 'utf8');
        plan.push({ fullPath, data });
    }

    if (checkQuota) {
        const violation = await checkQuota(decodedBytes);
        if (violation) {
            throw new CardRuntimeError(413, 'quota_exceeded', violation.message, {
                usageBytes: violation.usageBytes,
                quotaBytes: violation.quotaBytes,
                decodedBytes,
            });
        }
    }

    for (const { fullPath, data } of plan) {

        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(fullPath, data, typeof data === 'string' ? 'utf8' : undefined);
    }

    // Remove files content from character data to keep PNG small
    delete cardApp.files;
    console.info(`[card-app] Extracted ${entries.length} files for character: ${charId}`);
    return true;
}

/**
 * Pack card-app files back into character data for export.
 * @param {object} charData - The character data object (parsed JSON, will be mutated)
 * @param {string} charId - The character ID (avatar name without .png)
 * @param {string} cardAppsDir - The card-apps base directory path
 * @returns {boolean} Whether any files were packed
 */
export function packCardAppFiles(charData, charId, cardAppsDir) {
    const cardApp = charData?.data?.extensions?.card_app;
    if (!cardApp?.enabled) {
        return false;
    }

    const charAppDir = path.join(cardAppsDir, sanitize(charId));
    if (!fs.existsSync(charAppDir)) {
        return false;
    }

    const files = {};
    const textExtensions = new Set(['.js', '.css', '.html', '.htm', '.json', '.txt', '.md', '.svg', '.xml']);

    function walkDir(dir, prefix = '') {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.name === '.git') continue;
            const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walkDir(fullPath, relativePath);
            } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase();
                if (textExtensions.has(ext)) {
                    files[relativePath] = fs.readFileSync(fullPath, 'utf8');
                } else {
                    // Binary files as data URLs
                    const mimeType = mime.lookup(fullPath) || 'application/octet-stream';
                    const base64 = fs.readFileSync(fullPath).toString('base64');
                    files[relativePath] = `data:${mimeType};base64,${base64}`;
                }
            }
        }
    }

    walkDir(charAppDir);

    if (Object.keys(files).length === 0) {
        return false;
    }

    cardApp.files = files;
    console.info(`[card-app] Packed ${Object.keys(files).length} files for character: ${charId}`);
    return true;
}

/**
 * Delete card-app files for a character.
 * @param {string} charId - The character ID (avatar name without .png)
 * @param {string} cardAppsDir - The card-apps base directory path
 */
export function deleteCardAppFiles(charId, cardAppsDir) {
    const charAppDir = path.join(cardAppsDir, sanitize(charId));
    if (fs.existsSync(charAppDir)) {
        fs.rmSync(charAppDir, { recursive: true, force: true });
        console.info(`[card-app] Deleted files for character: ${charId}`);
    }
}
