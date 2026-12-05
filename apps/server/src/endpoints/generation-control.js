// compat 面:harness/legacy UI 专用,产品调用走 /api/utopinn/*(收敛方案 .skeinn/design/legacy-convergence.md,TASK-035)。
import express from 'express';
import {
    getTaskByRequestId,
    failGenerationJob,
    getActiveGenerationJobsForRequest,
    abortGenerationJobForInspector,
} from './backends/luker-generation.js';
import { abortInspectionByJobId } from '../request-inspector.js';

/**
 * Router for out-of-band control over in-flight generation jobs. Mounted
 * at `/api/generation` behind the full auth stack.
 *
 *   - `POST /:request_id/abort`  cancel an in-flight generation. Called by
 *                                the ws-delivery fetch proxy when the caller
 *                                aborts an `AbortSignal`.
 *   - `GET  /active`             list jobs still generating for the current
 *                                chat (`avatar_url` + `file_name` in query
 *                                params). Called on page load to reattach
 *                                to any job that survived a reload.
 */
export const generationControlRouter = express.Router();

generationControlRouter.post('/:request_id/abort', (req, res) => {
    const requestId = String(req.params.request_id || '');
    if (!requestId) {
        return res.status(400).json({ error: 'missing_request_id' });
    }
    const ownerHandle = req.user?.profile?.handle || '';
    let job;
    try {
        job = getTaskByRequestId(requestId, ownerHandle);
    } catch (err) {
        return res.status(403).json({ error: 'forbidden' });
    }
    if (!job) {
        return res.status(404).json({ error: 'not_found' });
    }

    const source = String(req.body?.source || req.query?.source || '');
    if (source === 'inspector') {
        if (!['running', 'queued'].includes(String(job.status || ''))) {
            return res.status(409).json({ aborted: false, error: 'not_running' });
        }
        // Mark the inspector entry first so the dispatch's own
        // `inspection.fail(AbortError)` cannot overwrite the aborted state.
        abortInspectionByJobId(ownerHandle, requestId, 'Aborted from request inspector');
        const aborted = abortGenerationJobForInspector(job, 'Aborted from request inspector');
        if (!aborted) {
            return res.status(409).json({ aborted: false, error: 'not_running' });
        }
        return res.json({ aborted: true });
    }

    // 默认路径与 inspector 路径同守卫:只有真在跑的 job 可 abort——
    // 已 completed/failed/awaiting_ack 的 job 被翻 failed 是状态机污染
    // (`utopinn abort` 无参默认打 lastJob,一次成功生成后随手 abort
    // 会把刚完成的 job 改写 failed)。
    if (!['running', 'queued'].includes(String(job.status || ''))) {
        return res.status(409).json({ aborted: false, error: 'not_running' });
    }
    if (job.abortController) {
        try { job.abortController.abort('client abort'); } catch { /* already aborted */ }
    }
    failGenerationJob(job, 'aborted by client', { upstreamStatus: null, errorClass: 'aborted' });
    return res.json({ aborted: true });
});

generationControlRouter.get('/active', (req, res) => {
    // persist_target shape: `{ avatar_url, file_name }`. Any other query
    // params are ignored by getPersistChatKey. When neither is present the
    // helper returns [] (no chat key = no jobs).
    const persistTarget = (req.query && typeof req.query === 'object') ? req.query : null;
    const jobs = getActiveGenerationJobsForRequest(req, persistTarget);
    return res.json({ jobs });
});
