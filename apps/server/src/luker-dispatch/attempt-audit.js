// SPDX-License-Identifier: AGPL-3.0-or-later

import { classifyUpstreamError, normalizeDispatchError } from './upstream-errors.js';

const RETRYABLE_UPSTREAM_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const DETERMINISTIC_UPSTREAM_STATUSES = new Set([400, 401, 403, 404, 422]);
const RETRYABLE_ERROR_CLASSES = new Set(['network', 'timeout', 'rate_limit', 'quota', 'server_error', 'empty_output', 'malformed_response']);
const NON_RETRYABLE_ERROR_CLASSES = new Set(['aborted', 'auth', 'invalid_request', 'not_found', 'safety']);
const USAGE_FORBIDDEN_KEY_RE = /(api[-_]?key|access[-_]?token|refresh[-_]?token|authorization|secret|password)/i;

function nonEmptyString(...values) {
    for (const value of values) {
        const text = String(value ?? '').trim();
        if (text) return text;
    }
    return null;
}

/**
 * Read the opt-in per-attempt timeout from the generation control bag.
 * Missing/invalid values mean "no timeout", which preserves the pre-PR-3
 * behavior exactly. The quiet/trigger `timeoutMs` inputs are waiter timeouts
 * and deliberately do not use this wire field.
 *
 * Canonical wire key: luker_generation.timeout_ms. The camelCase and
 * attempt_* aliases are accepted for API clients while the feature is young.
 *
 * @param {object} body
 * @returns {number|null}
 */
export function resolveAttemptTimeoutMs(body) {
    const bag = body?.luker_generation;
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
        return null;
    }
    const raw = bag.timeout_ms ?? bag.timeoutMs ?? bag.attempt_timeout_ms ?? bag.attemptTimeoutMs;
    if (raw === undefined || raw === null || raw === '') {
        return null;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
        return null;
    }
    return Math.max(1, Math.floor(value));
}

/** Create the canonical local timeout failure. Never carries upstream text. */
export function createAttemptTimeoutError(timeoutMs) {
    const err = new Error(`Generation attempt timed out after ${timeoutMs}ms`);
    err.code = 'timeout';
    err.errorClass = 'timeout';
    err.upstreamStatus = null;
    return err;
}

/** Failure projection for an observed upstream HTTP status without an error frame. */
export function createObservedUpstreamStatusError(status) {
    const numericStatus = Number(status);
    const err = new Error(`Upstream HTTP ${numericStatus}`);
    err.code = 'upstream_error';
    err.errorClass = classifyUpstreamError({ status: numericStatus });
    err.upstreamStatus = numericStatus;
    return err;
}

/** Local generation-result failure: upstream finished, but produced no text. */
export function createEmptyGenerationOutputError(message = 'Generation produced no output.') {
    const err = new Error(String(message || 'Generation produced no output.'));
    err.code = 'empty_output';
    err.errorClass = 'empty_output';
    err.upstreamStatus = null;
    return err;
}

/**
 * Initial audit record for the single dispatch attempt. Identity fields are
 * copied from the already-resolved dispatch body/request metadata only; no
 * secret, authorization header, prompt, or message content is represented.
 */
export function createGenerationAttempt(request, { timeoutMs = null, protocol = null } = {}) {
    const body = request?.body ?? {};
    return {
        attemptIndex: 0,
        profileId: nonEmptyString(body.profile_id, request?.utopinnProfile?.id),
        profileName: nonEmptyString(request?.utopinnProfile?.name),
        modelId: nonEmptyString(body.model),
        protocol: nonEmptyString(
            protocol,
            body.chat_completion_source,
            body.api_type,
            body.api && body.api !== 'chat' ? body.api : null,
        ),
        startedAt: Date.now(),
        endedAt: null,
        timeoutMs: Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : null,
        upstreamStatus: null,
        errorClass: null,
        retryable: null,
        firstBytesAt: null,
        chars: 0,
    };
}

export function noteGenerationAttemptHead(attempt, status) {
    const numericStatus = Number(status);
    if (attempt && Number.isFinite(numericStatus) && numericStatus > 0) {
        attempt.upstreamStatus = numericStatus;
    }
}

export function noteGenerationAttemptChunk(attempt, at = Date.now()) {
    if (attempt && attempt.firstBytesAt == null) {
        attempt.firstBytesAt = at;
    }
}

/**
 * Conservative retryability projection. This is diagnostic metadata only —
 * PR-3 never retries automatically. Transport/quota failures are retryable;
 * user aborts and deterministic HTTP failures are not. Unknown failures are
 * only marked retryable when no upstream bytes were observed.
 */
export function isRetryableAttemptFailure({ upstreamStatus = null, errorClass = 'unknown', firstBytesAt = null } = {}) {
    const status = Number(upstreamStatus);
    const cls = String(errorClass || 'unknown');
    if (NON_RETRYABLE_ERROR_CLASSES.has(cls)) return false;
    if (Number.isFinite(status) && status > 0) {
        if (RETRYABLE_UPSTREAM_STATUSES.has(status)) return true;
        if (DETERMINISTIC_UPSTREAM_STATUSES.has(status)) return false;
    }
    if (RETRYABLE_ERROR_CLASSES.has(cls)) return true;
    if (cls === 'unknown') return firstBytesAt == null;
    return false;
}

function copyUsageValue(value, depth = 0) {
    if (value === null) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'boolean') return value;
    if (depth >= 4) return undefined;
    if (Array.isArray(value)) {
        const out = value
            .map(item => copyUsageValue(item, depth + 1))
            .filter(item => item !== undefined);
        return out.length ? out : undefined;
    }
    if (typeof value === 'object') {
        const out = {};
        for (const [key, child] of Object.entries(value)) {
            if (USAGE_FORBIDDEN_KEY_RE.test(key)) continue;
            const copied = copyUsageValue(child, depth + 1);
            if (copied !== undefined) out[key] = copied;
        }
        return Object.keys(out).length ? out : undefined;
    }
    // Strings are deliberately omitted: usage is numeric metadata in all
    // currently supported provider shapes, and arbitrary strings are the
    // channel through which prompt/error text could leak into audit records.
    return undefined;
}

function mergeUsageInto(target, usage) {
    for (const [key, value] of Object.entries(usage)) {
        if (
            value && typeof value === 'object' && !Array.isArray(value)
            && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])
        ) {
            mergeUsageInto(target[key], value);
        } else {
            target[key] = value;
        }
    }
}

function usageFromPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return null;
    }
    const candidates = [
        payload.usage,
        payload.usageMetadata,
        payload.message?.usage,
        payload.response?.usage,
    ];
    let merged = null;
    for (const candidate of candidates) {
        const copied = copyUsageValue(candidate);
        if (!copied || typeof copied !== 'object' || Array.isArray(copied)) continue;
        merged ??= {};
        mergeUsageInto(merged, copied);
    }
    return merged && Object.keys(merged).length ? merged : null;
}

/**
 * Extract only upstream-reported usage metadata from decoded inspection
 * payloads (SSE data frames or a non-stream JSON body). Values are numeric /
 * boolean structures only; absent usage stays absent rather than estimated.
 *
 * @param {Array<string|object>} payloads
 * @returns {object|null}
 */
export function extractUsageFromInspectionPayloads(payloads) {
    let merged = null;
    for (const raw of Array.isArray(payloads) ? payloads : []) {
        let payload = raw;
        if (typeof raw === 'string') {
            if (!raw || raw === '[DONE]') continue;
            try { payload = JSON.parse(raw); } catch { continue; }
        }
        const usage = usageFromPayload(payload);
        if (!usage) continue;
        merged ??= {};
        mergeUsageInto(merged, usage);
    }
    return merged && Object.keys(merged).length ? merged : null;
}

/**
 * Terminally stamp an attempt exactly once. `failure` may be a raw Error or
 * an already-normalized error object; the audit stores classification and
 * transport facts, never the error message/body. `errorClassOverride` is the
 * runner's first-abort-source decision (`timeout` vs user `aborted`).
 */
export function finalizeGenerationAttempt(attempt, {
    failure = null,
    errorClassOverride = null,
    chars = null,
    usage = null,
    endedAt = Date.now(),
} = {}) {
    if (!attempt || attempt.endedAt != null) {
        return attempt;
    }

    attempt.endedAt = endedAt;
    attempt.chars = Math.max(0, Number(chars) || 0);
    if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
        attempt.usage = usage;
    }

    // Wire-frame shape is not the generation result. Several legacy provider
    // contracts forward HTTP failures as head + error-body + end without an
    // error frame; the observed head status is still authoritative audit
    // evidence. Likewise, an empty local generation result is a failure of
    // this attempt even though the transport ended cleanly.
    if (!failure && Number(attempt.upstreamStatus) >= 400) {
        failure = createObservedUpstreamStatusError(attempt.upstreamStatus);
    }
    if (failure && String(failure.errorClass || '') === 'empty_output' && Number(attempt.upstreamStatus) >= 400) {
        failure = createObservedUpstreamStatusError(attempt.upstreamStatus);
    }

    if (failure) {
        const normalized = normalizeDispatchError(failure);
        if (Number.isFinite(Number(normalized.upstreamStatus)) && Number(normalized.upstreamStatus) > 0) {
            attempt.upstreamStatus = Number(normalized.upstreamStatus);
        }
        attempt.errorClass = errorClassOverride || normalized.errorClass || 'unknown';
        attempt.retryable = isRetryableAttemptFailure({
            // For HTTP failures the error object is authoritative; for
            // post-head local failures the already-recorded head status is
            // still useful diagnostics but must not turn timeout into an
            // HTTP class.
            upstreamStatus: normalized.upstreamStatus,
            errorClass: attempt.errorClass,
            firstBytesAt: attempt.firstBytesAt,
        });
    } else {
        attempt.errorClass = null;
        attempt.retryable = false;
    }
    return attempt;
}
