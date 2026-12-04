import { ConflictError, NotFoundError } from '../errors.js';
import { assertWritable } from '../read-only-mode.js';
import { applyJsonPatch } from './json-patch.js';

export const PRESET_FOLDER_BY_API_ID = Object.freeze({
    kobold: 'koboldAI_Settings',
    koboldhorde: 'koboldAI_Settings',
    novel: 'novelAI_Settings',
    textgenerationwebui: 'textGen_Settings',
    openai: 'openAI_Settings',
    instruct: 'instruct',
    context: 'context',
    sysprompt: 'sysprompt',
    reasoning: 'reasoning',
});

export class PresetRepo {
    constructor({ engine }) {
        this._engine = engine;
        // listWithDocs 缓存:生成路径每轮都要 instruct/context 全量 docs
        // (activation_regex 匹配),FS 引擎上 = 每次 N 次文件读。所有 API 写
        // 都经本实例的 save/patch/delete,写即失效;TTL 兜底手工改盘文件。
        this._docsCache = new Map();
        this._docsCacheTtlMs = 60_000;
    }

    _docsCacheKey(handle, apiId) { return `${handle}::${apiId}`; }

    _invalidateDocsCache(handle, apiId) { this._docsCache.delete(this._docsCacheKey(handle, apiId)); }

    _key(handle, apiId, name) {
        const dirKey = PRESET_FOLDER_BY_API_ID[apiId];
        if (!dirKey) throw new Error(`PresetRepo: invalid apiId ${apiId}`);
        return { kind: 'preset', handle, dirKey, name };
    }

    async get(handle, apiId, name) {
        return this._engine.withTransaction(handle, (tx) => tx.getResource(this._key(handle, apiId, name)));
    }

    async save(handle, apiId, name, doc) {
        assertWritable();
        await this._engine.withTransaction(handle, (tx) =>
            tx.putResource(this._key(handle, apiId, name), { doc }));
        this._invalidateDocsCache(handle, apiId);
    }

    // Document deletion resolves ownership before namespace cleanup, including
    // cleanup for an absent document. SQL engines commit the transaction as a
    // unit; filesystem operations have no rollback.
    async delete(handle, apiId, name) {
        assertWritable();
        return this._engine.withTransaction(handle, async (tx) => {
            const key = this._key(handle, apiId, name);
            const deleted = await tx.deleteResource(key);
            const namespaces = await tx.listPresetStateNamespaces(key);
            for (const ns of namespaces) {
                await tx.deletePresetState(key, ns);
            }
            if (deleted) this._invalidateDocsCache(handle, apiId);
            return deleted;
        });
    }

    async exists(handle, apiId, name) {
        const key = this._key(handle, apiId, name);
        return this._engine.withTransaction(handle, async (tx) => {
            const entries = await tx.listResources({ ...key, apiId });
            if (!entries.some(entry => entry.key.name === name)) return false;
            return (await tx.getResource(key)) != null;
        });
    }

    async patch(handle, apiId, name, ops) {
        assertWritable();
        return this._engine.withTransaction(handle, async (tx) => {
            const key = this._key(handle, apiId, name);
            const existing = await tx.getResource(key);
            if (existing == null) throw new NotFoundError('preset', { handle, apiId, name });
            const next = applyJsonPatch(existing, ops);
            await tx.putResource(key, { doc: next });
            this._invalidateDocsCache(handle, apiId);
            return next;
        });
    }

    async getState(handle, apiId, name, namespace) {
        return this._engine.withTransaction(handle, (tx) =>
            tx.getPresetState(this._key(handle, apiId, name), namespace));
    }

    async setState(handle, apiId, name, namespace, doc) {
        assertWritable();
        await this._engine.withTransaction(handle, (tx) =>
            tx.putPresetState(this._key(handle, apiId, name), namespace, doc));
    }

    async deleteState(handle, apiId, name, namespace) {
        assertWritable();
        return this._engine.withTransaction(handle, (tx) =>
            tx.deletePresetState(this._key(handle, apiId, name), namespace));
    }

    async deleteAllStates(handle, apiId, name) {
        assertWritable();
        return this._engine.withTransaction(handle, async (tx) => {
            const key = this._key(handle, apiId, name);
            const namespaces = await tx.listPresetStateNamespaces(key);
            let deleted = 0;
            for (const ns of namespaces) {
                const removed = await tx.deletePresetState(key, ns);
                if (removed) deleted++;
            }
            return deleted;
        });
    }

    async renameStates(handle, apiId, oldName, newName) {
        assertWritable();
        return this._engine.withTransaction(handle, async (tx) => {
            const oldKey = this._key(handle, apiId, oldName);
            const newKey = this._key(handle, apiId, newName);
            const namespaces = await tx.listPresetStateNamespaces(oldKey);
            if (namespaces.length === 0) return 0;
            for (const ns of namespaces) {
                const conflict = await tx.getPresetState(newKey, ns);
                if (conflict != null) {
                    throw new ConflictError('preset_state_rename_collision', { newName, namespace: ns });
                }
            }
            let renamed = 0;
            for (const ns of namespaces) {
                const doc = await tx.getPresetState(oldKey, ns);
                await tx.putPresetState(newKey, ns, doc);
                await tx.deletePresetState(oldKey, ns);
                renamed++;
            }
            return renamed;
        });
    }

    async list(handle, apiId) {
        const dirKey = PRESET_FOLDER_BY_API_ID[apiId];
        if (!dirKey) throw new Error(`PresetRepo.list: invalid apiId ${apiId}`);
        // FS handler reads `apiId`; SQLite handler reads `dirKey`. Pass both so
        // each engine picks the one it needs.
        return this._engine.withTransaction(handle, (tx) =>
            tx.listResources({ kind: 'preset', handle, apiId, dirKey }));
    }

    // Like list(), but also fetches each preset's full doc in the same
    // transaction. Used by endpoints that need to ship preset *contents* to
    // the client (e.g. /api/settings/get and /api/settings/bootstrap). Doing
    // this in a single withTransaction means SQL engines reuse one connection
    // and FS mode opens each file once instead of round-tripping through the
    // Repo. Sorted by name ASC to match FS readdir's default presentation.
    //
    // tolerant (opt-in, for startup hydration): every enumerable name stays in
    // the result; a per-entry read/parse failure (e.g. PRESET_DOCUMENT_INVALID
    // from one corrupt file) omits that entry's `doc` instead of failing the
    // whole batch. Strict mode (default) keeps throwing — existing callers'
    // error contract is unchanged. Tolerant results cache under a separate key
    // so a degraded entry never leaks into strict callers.
    async listWithDocs(handle, apiId, { fresh = false, tolerant = false } = {}) {
        const dirKey = PRESET_FOLDER_BY_API_ID[apiId];
        if (!dirKey) throw new Error(`PresetRepo.listWithDocs: invalid apiId ${apiId}`);
        const cacheKey = this._docsCacheKey(handle, apiId) + (tolerant ? '::tolerant' : '');
        const hit = this._docsCache.get(cacheKey);
        if (!fresh && hit && hit.expiresAt > Date.now()) return hit.docs;
        return this._engine.withTransaction(handle, async (tx) => {
            const entries = await tx.listResources({ kind: 'preset', handle, apiId, dirKey });
            const out = [];
            for (const entry of entries) {
                const name = entry?.key?.name;
                if (!name) continue;
                let doc = null;
                try {
                    doc = await tx.getResource({ kind: 'preset', handle, dirKey, name });
                } catch (error) {
                    if (!tolerant) throw error;
                }
                if (doc != null) out.push({ name, doc });
                else if (tolerant) out.push({ name });
            }
            out.sort((a, b) => a.name.localeCompare(b.name));
            if (!fresh) this._docsCache.set(cacheKey, { docs: out, expiresAt: Date.now() + this._docsCacheTtlMs });
            return out;
        });
    }

    async listStateNamespaces(handle, apiId, name) {
        return this._engine.withTransaction(handle, (tx) =>
            tx.listPresetStateNamespaces(this._key(handle, apiId, name)));
    }
}
