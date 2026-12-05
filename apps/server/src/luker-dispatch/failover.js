// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Minimal user-configured failover orchestrator (PR-4).
 *
 * This path is strictly opt-in: runLukerDispatch enters it only when a
 * resolved chain still has at least two usable candidates after capability
 * filtering. Everything public remains one generation job; provider attempts
 * are isolated inside that job. Streaming publishes nothing until the first
 * visible delta, and non-stream publishes nothing until a successful terminal
 * attempt, so failed attempts cannot contaminate the client-visible body or
 * the persist/ack/writeBack funnel.
 */
import { randomUUID } from 'node:crypto';
import yaml from 'yaml';
import {
    createGenerationJob,
    appendGenerationEvent,
    accumulateChunkTextIntoJob,
    completeGenerationJobFromText,
    completeGenerationJobWithoutPersistableText,
    failGenerationJob,
    attachJobToRequest,
    notifyJobTextProgress,
    extractTextFromStreamingFrameData,
} from '../endpoints/backends/luker-generation.js';
import {
    completeInspection,
    completeInspectionFromStream,
    findEntry,
} from '../request-inspector.js';
import { createDispatchContext } from './context.js';
import { normalizeDispatchError } from './upstream-errors.js';
import {
    createGenerationAttempt,
    createAttemptTimeoutError,
    createEmptyGenerationOutputError,
    createObservedUpstreamStatusError,
    extractUsageFromInspectionPayloads,
    finalizeGenerationAttempt,
    noteGenerationAttemptChunk,
    noteGenerationAttemptHead,
    resolveAttemptTimeoutMs,
} from './attempt-audit.js';

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const DETERMINISTIC_STATUSES = new Set([400, 401, 403, 404, 422]);
const RETRYABLE_CLASSES = new Set([
    'network', 'timeout', 'rate_limit', 'quota', 'server_error',
    'empty_output', 'malformed_response',
]);
const NON_RETRYABLE_CLASSES = new Set([
    'aborted', 'auth', 'invalid_request', 'not_found', 'safety',
]);

function clonePlain(value) {
    try {
        return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
    } catch {
        return JSON.parse(JSON.stringify(value));
    }
}

function bytesToText(bytes) {
    if (typeof bytes === 'string') return bytes;
    if (bytes instanceof Uint8Array || Buffer.isBuffer(bytes)) {
        try { return Buffer.from(bytes).toString('utf8'); } catch { return ''; }
    }
    return '';
}

function nonEmptyString(value) {
    const text = typeof value === 'string' ? value : String(value ?? '');
    return text.trim() ? text : '';
}

function hasVisibleAnthropicDelta(payload) {
    const delta = payload?.delta;
    if (delta && typeof delta === 'object') {
        if ((delta.type === 'thinking_delta' || delta.type === 'reasoning_delta') && nonEmptyString(delta.thinking ?? delta.text)) return true;
        if (delta.type === 'input_json_delta' && nonEmptyString(delta.partial_json)) return true;
    }
    const block = payload?.content_block;
    if (block && typeof block === 'object') {
        if (block.type === 'tool_use') return true;
        if ((block.type === 'thinking' || block.type === 'redacted_thinking') && nonEmptyString(block.thinking)) return true;
    }
    return false;
}

function payloadHasVisibleContent(payload, source) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    let serialized = '';
    try { serialized = JSON.stringify(payload); } catch { serialized = ''; }
    if (serialized && extractTextFromStreamingFrameData(serialized, source)) return true;

    for (const choice of Array.isArray(payload.choices) ? payload.choices : []) {
        const parts = [choice?.delta, choice?.message];
        for (const part of parts) {
            if (!part || typeof part !== 'object') continue;
            if (nonEmptyString(part.reasoning_content) || nonEmptyString(part.reasoning) || nonEmptyString(part.refusal)) return true;
            if (Array.isArray(part.reasoning_details) && part.reasoning_details.length > 0) return true;
            if (Array.isArray(part.tool_calls) && part.tool_calls.length > 0) return true;
        }
    }

    for (const candidate of Array.isArray(payload.candidates) ? payload.candidates : []) {
        for (const part of candidate?.content?.parts ?? []) {
            if (!part || typeof part !== 'object') continue;
            if ((part.thought === true || part.thinking === true || part.type === 'thought' || part.type === 'thinking') && nonEmptyString(part.text)) return true;
            if (part.functionCall || part.function_call) return true;
        }
    }

    if (hasVisibleAnthropicDelta(payload)) return true;

    const type = String(payload.type || '');
    if (/^response\.(?:output_text|reasoning(?:_summary)?(?:_text)?|function_call|.*tool_call)/.test(type)) {
        if (nonEmptyString(payload.delta) || nonEmptyString(payload.text) || nonEmptyString(payload.arguments)) return true;
        if (/function_call|tool_call/.test(type)) return true;
    }
    return false;
}


/**
 * Tool/function-call protocol output is usable upstream output even when it
 * contains no chat-persistable text. Keep this distinct from visibility:
 * visible reasoning proves bytes reached the client, while this bit proves
 * the provider returned a meaningful non-text protocol result.
 */
function payloadHasUsableProtocolOutput(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    for (const choice of Array.isArray(payload.choices) ? payload.choices : []) {
        for (const part of [choice?.message, choice?.delta]) {
            if (!part || typeof part !== 'object') continue;
            if (Array.isArray(part.tool_calls) && part.tool_calls.length > 0) return true;
            if (part.function_call && typeof part.function_call === 'object') return true;
        }
    }
    for (const block of Array.isArray(payload.content) ? payload.content : []) {
        if (block && typeof block === 'object' && (block.type === 'tool_use' || block.type === 'server_tool_use')) return true;
    }
    if (payload.content_block && typeof payload.content_block === 'object'
        && (payload.content_block.type === 'tool_use' || payload.content_block.type === 'server_tool_use')) return true;
    for (const candidate of Array.isArray(payload.candidates) ? payload.candidates : []) {
        for (const part of candidate?.content?.parts ?? []) {
            if (part && typeof part === 'object' && (part.functionCall || part.function_call)) return true;
        }
    }
    for (const item of Array.isArray(payload.output) ? payload.output : []) {
        const type = String(item?.type || '');
        if (/function_call|tool_call|tool_use/.test(type)) return true;
    }
    const type = String(payload.type || '');
    if (/function_call|tool_call/.test(type) && (payload.item || payload.arguments || payload.name)) return true;
    return false;
}

function providerErrorType(payload) {
    const error = payload?.error;
    const raw = typeof error === 'string'
        ? error
        : (error && typeof error === 'object' ? (error.type ?? error.code ?? error.error_type) : null);
    return String(raw ?? payload?.error_type ?? payload?.errorType ?? '').trim().slice(0, 120);
}

function extractProviderStreamError(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    if (!payload.error && payload.type !== 'error') return null;
    if (!payload.error && payload.type === 'error') return { type: providerErrorType(payload) || 'error' };
    if (payload.type && payload.type !== 'error' && !payload.error) return null;
    return { type: providerErrorType(payload) || 'error' };
}

function classifyProviderStreamErrorType(type) {
    const normalized = String(type || '').toLowerCase();
    if (/rate_limit|quota|too_many/.test(normalized)) return 'rate_limit';
    if (/authentication|permission|forbidden|unauthorized|auth/.test(normalized)) return 'auth';
    if (/not_found/.test(normalized)) return 'not_found';
    if (/invalid|bad_request|request_too_large/.test(normalized)) return 'invalid_request';
    return 'server_error';
}

function createProviderStreamError(errorInfo) {
    const type = String(errorInfo?.type || 'error').replace(/\s+/g, '_').slice(0, 120);
    const err = new Error(`Upstream provider stream error: ${type}`);
    err.code = 'upstream_stream_error';
    err.errorClass = classifyProviderStreamErrorType(type);
    err.upstreamStatus = null;
    return err;
}

const SAFETY_FINISH_RE = /(?:^|[_\s-])(safety|content_filter|blocklist|prohibited_content|spii|self_harm|sexual|hate|harassment|dangerous|civic_integrity|violence)(?:$|[_\s-])/i;

function walkForSafety(value, depth = 0) {
    if (!value || depth > 6) return false;
    if (Array.isArray(value)) return value.some(item => walkForSafety(item, depth + 1));
    if (typeof value !== 'object') return false;
    for (const [key, child] of Object.entries(value)) {
        const lowerKey = key.toLowerCase();
        if ((lowerKey === 'finish_reason' || lowerKey === 'finishreason' || lowerKey === 'blockreason') && typeof child === 'string') {
            if (SAFETY_FINISH_RE.test(child) || child.toUpperCase() === 'SAFETY') return true;
        }
        if ((lowerKey === 'stop_reason' || lowerKey === 'stopreason') && typeof child === 'string') {
            if (child.toLowerCase() === 'refusal') return true;
        }
        if (lowerKey === 'refusal' && nonEmptyString(child)) return true;
        if (lowerKey === 'type' && typeof child === 'string' && /moderation|content_filter|safety/i.test(child)) return true;
        if (walkForSafety(child, depth + 1)) return true;
    }
    return false;
}

function payloadHasSafetyRefusal(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    if (nonEmptyString(payload?.promptFeedback?.blockReason)) return true;
    return walkForSafety(payload);
}

function createSafetyRefusalError() {
    const err = new Error('Generation stopped by upstream safety filtering or refusal.');
    err.code = 'safety_refusal';
    err.errorClass = 'safety';
    err.upstreamStatus = null;
    return err;
}

function createMalformedResponseError() {
    const err = new Error('Upstream returned a malformed non-stream response.');
    err.code = 'malformed_response';
    err.errorClass = 'malformed_response';
    err.upstreamStatus = null;
    return err;
}

function createPayloadClassifier({ isStream, source, isErrorUpstream }) {
    let buffer = '';
    const state = { visible: false, safety: false, malformed: false, sawPayload: false, providerError: null, usableProtocolOutput: false };

    const inspectPayloadText = (payloadText) => {
        if (!payloadText || payloadText === '[DONE]') return;
        state.sawPayload = true;
        let payload = null;
        try { payload = JSON.parse(payloadText); } catch { payload = null; }
        if (!payload || typeof payload !== 'object') return;
        if (payloadHasSafetyRefusal(payload)) state.safety = true;
        const providerError = extractProviderStreamError(payload);
        if (providerError) state.providerError = providerError;
        if (payloadHasUsableProtocolOutput(payload)) state.usableProtocolOutput = true;
        if (!isErrorUpstream() && payloadHasVisibleContent(payload, source)) state.visible = true;
    };

    const consumeSse = (flushTail = false) => {
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        let at = buffer.indexOf('\n\n');
        while (at !== -1) {
            const frame = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            const payload = frame.split('\n')
                .map(line => line.replace(/\s+$/, ''))
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).replace(/^\s+/, ''))
                .join('\n');
            inspectPayloadText(payload);
            at = buffer.indexOf('\n\n');
        }
        if (flushTail && buffer.trim()) {
            const payload = buffer.split('\n')
                .map(line => line.replace(/\s+$/, ''))
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).replace(/^\s+/, ''))
                .join('\n');
            inspectPayloadText(payload);
            buffer = '';
        }
    };

    return {
        push(bytes) {
            const text = bytesToText(bytes);
            if (!text) return state;
            if (isStream) {
                buffer += text;
                consumeSse(false);
            } else {
                buffer += text;
                const trimmed = buffer.trim();
                if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                    try {
                        const payload = JSON.parse(trimmed);
                        state.sawPayload = true;
                        if (payloadHasSafetyRefusal(payload)) state.safety = true;
                        const providerError = extractProviderStreamError(payload);
                        if (providerError) state.providerError = providerError;
                        if (payloadHasUsableProtocolOutput(payload)) state.usableProtocolOutput = true;
                        if (!isErrorUpstream() && payloadHasVisibleContent(payload, source)) state.visible = true;
                    } catch { /* partial JSON; finish() decides malformedness */ }
                }
            }
            return state;
        },
        finish() {
            if (isStream) {
                consumeSse(true);
            } else {
                const trimmed = buffer.trim();
                if (trimmed) {
                    try {
                        const payload = JSON.parse(trimmed);
                        state.sawPayload = true;
                        if (payloadHasSafetyRefusal(payload)) state.safety = true;
                        const providerError = extractProviderStreamError(payload);
                        if (providerError) state.providerError = providerError;
                        if (payloadHasUsableProtocolOutput(payload)) state.usableProtocolOutput = true;
                        if (!isErrorUpstream() && payloadHasVisibleContent(payload, source)) state.visible = true;
                    } catch {
                        if (!state.sawPayload) state.malformed = true;
                    }
                }
            }
            return state;
        },
        state,
    };
}

function createInspectionCollector(isStream) {
    const events = [];
    let sseBuffer = '';
    const pushPayload = (payload) => {
        if (payload) events.push(payload);
    };
    const consumeFrames = (flushTail = false) => {
        sseBuffer = sseBuffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        let at = sseBuffer.indexOf('\n\n');
        while (at !== -1) {
            const frame = sseBuffer.slice(0, at);
            sseBuffer = sseBuffer.slice(at + 2);
            const payload = frame.split('\n')
                .map(line => line.replace(/\s+$/, ''))
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).replace(/^\s+/, ''))
                .join('\n');
            pushPayload(payload);
            at = sseBuffer.indexOf('\n\n');
        }
        if (flushTail && sseBuffer.trim()) {
            const payload = sseBuffer.split('\n')
                .map(line => line.replace(/\s+$/, ''))
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).replace(/^\s+/, ''))
                .join('\n');
            pushPayload(payload);
            sseBuffer = '';
        }
    };
    return {
        events,
        push(bytes) {
            const text = bytesToText(bytes);
            if (!text) return;
            if (isStream) {
                sseBuffer += text;
                consumeFrames(false);
            } else {
                events.push(text);
            }
        },
        finish() {
            if (isStream) consumeFrames(true);
        },
    };
}

const AUTH_HEADER_KEY_PART_RE = /(authorization|api[-_]?key|apikey|token|secret|password|cookie)/i;

function filterAuthenticationHeaders(headers) {
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return { value: headers, removed: false };
    const kept = {};
    let removed = false;
    for (const [key, value] of Object.entries(headers)) {
        if (AUTH_HEADER_KEY_PART_RE.test(String(key))) {
            removed = true;
            continue;
        }
        kept[key] = value;
    }
    return { value: kept, removed };
}

/**
 * custom_include_headers is a per-connection escape hatch, not chain-global
 * credential state. When a chain crosses to another profile, authentication-
 * shaped headers from the primary connection must not be forwarded to that
 * provider; the fallback profile's own secret_id remains its credential.
 * Non-authentication headers (tracing, beta flags, organization metadata)
 * are preserved. The wire format stays the original YAML string shape.
 */
function stripCrossProfileAuthenticationHeaders(value) {
    if (!value) return value;
    let parsed = null;
    if (typeof value === 'string') {
        try { parsed = yaml.parse(value); } catch { return value; }
    } else if (typeof value === 'object') {
        parsed = value;
    }
    if (!parsed || typeof parsed !== 'object') return value;

    let changed = false;
    let filtered = parsed;
    if (Array.isArray(parsed)) {
        filtered = [];
        for (const item of parsed) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
                filtered.push(item);
                continue;
            }
            const result = filterAuthenticationHeaders(item);
            changed = changed || result.removed;
            if (Object.keys(result.value).length > 0) filtered.push(result.value);
        }
    } else {
        const result = filterAuthenticationHeaders(parsed);
        changed = result.removed;
        filtered = result.value;
    }
    if (!changed) return value;
    if (typeof value !== 'string') return filtered;
    if ((Array.isArray(filtered) && filtered.length === 0)
        || (!Array.isArray(filtered) && Object.keys(filtered).length === 0)) return '';
    return yaml.stringify(filtered);
}

function buildCandidateBody(templateBody, candidate) {
    const body = clonePlain(templateBody);
    Object.assign(body, candidate.bodyOverrides || {});
    body.model = candidate.modelId || body.model || null;
    body.profile_id = candidate.profileId;
    const primaryProfileId = String(templateBody?.profile_id || '');
    if (primaryProfileId && candidate?.profileId && candidate.profileId !== primaryProfileId) {
        body.custom_include_headers = stripCrossProfileAuthenticationHeaders(body.custom_include_headers);
    }
    return body;
}

function requiredCapabilities(body) {
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    let vision = false;
    const scan = (value, depth = 0) => {
        if (vision || value == null || depth > 6) return;
        if (Array.isArray(value)) {
            for (const item of value) scan(item, depth + 1);
            return;
        }
        if (typeof value !== 'object') return;
        const type = String(value.type || '').toLowerCase();
        if (type.includes('image') || value.image_url || value.inline_data || value.inlineData) vision = true;
        for (const child of Object.values(value)) scan(child, depth + 1);
    };
    scan(messages);
    const reasoningToken = String(body?.reasoning_effort ?? '').toLowerCase();
    return {
        streaming: Boolean(body?.stream || body?.streaming),
        tools: (Array.isArray(body?.tools) && body.tools.length > 0)
            || (Array.isArray(body?.functions) && body.functions.length > 0)
            || body?.tool_choice !== undefined && body?.tool_choice !== null && body?.tool_choice !== 'none',
        structuredOutput: Boolean(body?.json_schema?.value)
            || ['json_schema', 'json_object'].includes(String(body?.response_format?.type || body?.response_format || '').toLowerCase()),
        vision,
        reasoning: body?.include_reasoning === true || (reasoningToken && !['off', 'none', 'false'].includes(reasoningToken)),
    };
}

function capabilitiesAllow(candidate, body) {
    const caps = candidate?.capabilities;
    if (!caps || typeof caps !== 'object' || Array.isArray(caps)) return true;
    const required = requiredCapabilities(body);
    for (const key of ['streaming', 'tools', 'structuredOutput', 'vision', 'reasoning']) {
        const aliases = key === 'structuredOutput' ? ['structuredOutput', 'structured_output'] : [key];
        if (required[key] && aliases.some(alias => caps[alias] === false)) return false;
    }
    return true;
}

function activeFallbackEntries(fallback, body) {
    const entries = Array.isArray(fallback?.entries) ? fallback.entries : [];
    return entries.filter(entry => entry && entry.enabled !== false && entry.profileId && entry.modelId && capabilitiesAllow(entry, body));
}

function isFailoverRetryable(failure, { streaming, visiblePublished }) {
    const normalized = normalizeDispatchError(failure);
    const status = Number(normalized.upstreamStatus);
    const cls = String(normalized.errorClass || 'unknown');
    if (NON_RETRYABLE_CLASSES.has(cls)) return false;
    if (streaming && visiblePublished) return false;
    if (Number.isFinite(status) && status > 0) {
        if (RETRYABLE_STATUSES.has(status)) return true;
        if (DETERMINISTIC_STATUSES.has(status)) return false;
    }
    if (RETRYABLE_CLASSES.has(cls)) return true;
    if (cls === 'unknown') return streaming ? !visiblePublished : true;
    return false;
}

async function executeFailoverAttempt({
    request,
    job,
    select,
    candidate,
    attemptIndex,
    templateBody,
    publishState,
    publishEvent,
    attemptAudit,
    onCloseHandlers,
}) {
    const attemptBody = buildCandidateBody(templateBody, candidate);
    const attemptRequest = {
        ...request,
        body: attemptBody,
        utopinnProfile: { id: candidate.profileId, name: candidate.profileName || candidate.profileId },
    };
    // Keep the externally visible request body aligned with the active attempt.
    // Diagnostics/readers see the same model/profile the provider dispatch sees.
    request.body = attemptBody;
    request.utopinnProfile = attemptRequest.utopinnProfile;

    const timeoutMs = Number.isFinite(Number(candidate.timeoutMs)) && Number(candidate.timeoutMs) > 0
        ? Math.max(1, Math.floor(Number(candidate.timeoutMs)))
        : resolveAttemptTimeoutMs(attemptBody);
    const attempt = createGenerationAttempt(attemptRequest, {
        timeoutMs,
        protocol: attemptAudit?.protocol ?? null,
    });
    attempt.attemptIndex = attemptIndex;
    job.attempts.push(attempt);

    let dispatchFn;
    try {
        dispatchFn = select(attemptBody, attemptRequest);
    } catch (err) {
        const normalized = normalizeDispatchError(Object.assign(err, {
            upstreamStatus: err?.upstreamStatus ?? null,
            errorClass: err?.errorClass || 'invalid_request',
        }));
        finalizeGenerationAttempt(attempt, { failure: normalized, chars: 0, usage: null });
        return { ok: false, failure: normalized, retryable: false, selectFailure: true };
    }
    if (typeof dispatchFn !== 'function') {
        const err = new Error('dispatch function not provided');
        err.errorClass = 'invalid_request';
        const normalized = normalizeDispatchError(err);
        finalizeGenerationAttempt(attempt, { failure: normalized, chars: 0, usage: null });
        return { ok: false, failure: normalized, retryable: false, selectFailure: true };
    }

    const userAbortController = new AbortController();
    const timeoutAbortController = new AbortController();
    job.abortController = userAbortController;
    let firstAbortSource = null;
    let terminalSeen = false;
    let timeoutTimer = null;
    const noteAbort = (source) => {
        if (!terminalSeen && !firstAbortSource) firstAbortSource = source;
    };
    userAbortController.signal.addEventListener('abort', () => noteAbort('user'), { once: true });
    timeoutAbortController.signal.addEventListener('abort', () => noteAbort('timeout'), { once: true });
    let dispatchSignal = userAbortController.signal;
    if (timeoutMs !== null && typeof AbortSignal.any === 'function') {
        dispatchSignal = AbortSignal.any([userAbortController.signal, timeoutAbortController.signal]);
    }
    const abortController = {
        signal: dispatchSignal,
        abort(reason) { userAbortController.abort(reason); },
    };

    const isStream = Boolean(attemptBody.stream || attemptBody.streaming);
    const source = String(attemptBody.chat_completion_source || attemptBody.api_type || attemptBody.api || job?.requestMeta?.api || '');
    // Chains may cross protocols. Each live attempt re-points job bookkeeping
    // at the candidate actually on the wire so public text extraction and any
    // persisted reply metadata describe the winning candidate, not the primary.
    job.requestMeta = {
        ...(job.requestMeta || {}),
        api: source,
        model: String(attemptBody.model || ''),
        profileId: String(candidate.profileId || ''),
        profileName: String(candidate.profileName || ''),
    };
    const textJob = { text: '', _sseBuffer: '', requestMeta: job.requestMeta };
    const collector = createInspectionCollector(isStream);
    const bufferedEvents = [];
    let upstreamStatus = null;
    let emittedFailure = null;
    let endSeen = false;
    let settled = false;
    let settleResult = null;
    let resolveSettled;
    const settledPromise = new Promise(resolve => { resolveSettled = resolve; });

    const classifier = createPayloadClassifier({
        isStream,
        source,
        isErrorUpstream: () => Number(upstreamStatus) >= 400,
    });

    const normalizeTerminalFailure = (failure) => {
        const normalized = normalizeDispatchError(failure);
        if (firstAbortSource === 'timeout') return normalizeDispatchError(createAttemptTimeoutError(timeoutMs ?? 0));
        if (firstAbortSource === 'user') return { ...normalized, code: 'aborted', errorClass: 'aborted', upstreamStatus: null };
        return normalized;
    };

    const publishBufferedThroughFirstVisible = (event, visibleNow) => {
        if (event?.kind === 'end') {
            // Provider end is only a transport hint. It becomes public only
            // after classification finalizes the attempt as successful.
            bufferedEvents.push(event);
            return;
        }
        if (!isStream) {
            bufferedEvents.push(event);
            return;
        }
        if (publishState.visible) {
            publishEvent(event);
            return;
        }
        bufferedEvents.push(event);
        if (visibleNow) {
            publishState.visible = true;
            while (bufferedEvents.length) publishEvent(bufferedEvents.shift());
        }
    };

    const finish = (result) => {
        if (settled) return;
        settled = true;
        settleResult = result;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        resolveSettled(result);
    };

    const ctx = createDispatchContext({
        request: attemptRequest,
        task: job,
        abortController,
        onCloseHandlers,
        onEmit: (event) => {
            if (event?.kind === 'end' && firstAbortSource && !terminalSeen) {
                event = {
                    kind: 'error',
                    data: normalizeTerminalFailure(firstAbortSource === 'timeout'
                        ? createAttemptTimeoutError(timeoutMs ?? 0)
                        : Object.assign(new Error('Generation attempt aborted'), { code: 'aborted', errorClass: 'aborted' })),
                };
            }
            if (event?.kind === 'error') {
                terminalSeen = true;
                const normalized = normalizeTerminalFailure(event.data);
                emittedFailure = normalized;
                finish({ terminal: 'error', failure: normalized });
                return;
            }
            if (event?.kind === 'head') {
                upstreamStatus = Number(event.data?.status) || null;
                noteGenerationAttemptHead(attempt, event.data?.status);
                publishBufferedThroughFirstVisible(event, false);
                return;
            }
            if (event?.kind === 'chunk') {
                noteGenerationAttemptChunk(attempt);
                accumulateChunkTextIntoJob(textJob, event.data);
                collector.push(event.data);
                const beforeVisible = classifier.state.visible;
                const scan = classifier.push(event.data);
                publishBufferedThroughFirstVisible(event, !beforeVisible && scan.visible);
                return;
            }
            if (event?.kind === 'end') {
                terminalSeen = true;
                endSeen = true;
                collector.finish();
                classifier.finish();
                publishBufferedThroughFirstVisible(event, false);
                finish({ terminal: 'end' });
            }
        },
    });

    if (timeoutMs !== null) {
        timeoutTimer = setTimeout(() => {
            timeoutTimer = null;
            firstAbortSource ??= 'timeout';
            const timeoutError = createAttemptTimeoutError(timeoutMs);
            timeoutAbortController.abort(timeoutError);
            if (!terminalSeen) {
                terminalSeen = true;
                emittedFailure = normalizeDispatchError(timeoutError);
                finish({ terminal: 'error', failure: emittedFailure });
            }
        }, timeoutMs);
        timeoutTimer.unref?.();
    }
    if (userAbortController.signal.aborted) {
        firstAbortSource ??= 'user';
        const failure = normalizeTerminalFailure(new Error('Generation attempt aborted'));
        terminalSeen = true;
        emittedFailure = failure;
        finish({ terminal: 'error', failure });
    }

    void (async () => {
        try {
            await dispatchFn(ctx);
            if (!settled) {
                collector.finish();
                classifier.finish();
                if (firstAbortSource) {
                    const failure = normalizeTerminalFailure(firstAbortSource === 'timeout'
                        ? createAttemptTimeoutError(timeoutMs ?? 0)
                        : Object.assign(new Error('Generation attempt aborted'), { code: 'aborted', errorClass: 'aborted' }));
                    emittedFailure = failure;
                    finish({ terminal: 'error', failure });
                } else if (!endSeen) {
                    terminalSeen = true;
                    endSeen = true;
                    finish({ terminal: 'end' });
                }
            }
        } catch (err) {
            if (!settled) {
                collector.finish();
                classifier.finish();
                const failure = normalizeTerminalFailure(err);
                emittedFailure = failure;
                finish({ terminal: 'error', failure });
            }
        }
    })();

    await settledPromise;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    job.abortController = null;

    const usage = extractUsageFromInspectionPayloads(collector.events);
    const chars = String(textJob.text || '').length;
    let failure = null;
    if (settleResult?.terminal === 'error') {
        failure = normalizeTerminalFailure(settleResult.failure || emittedFailure || new Error('Generation attempt failed'));
    } else {
        if (classifier.state.safety) {
            failure = normalizeDispatchError(createSafetyRefusalError());
        } else if (Number(upstreamStatus) >= 400) {
            failure = normalizeDispatchError(createObservedUpstreamStatusError(upstreamStatus));
        } else if (classifier.state.providerError) {
            failure = normalizeDispatchError(createProviderStreamError(classifier.state.providerError));
        } else if (!textJob.text && !classifier.state.usableProtocolOutput) {
            failure = !isStream && classifier.state.malformed
                ? normalizeDispatchError(createMalformedResponseError())
                : normalizeDispatchError(createEmptyGenerationOutputError());
        }
    }

    finalizeGenerationAttempt(attempt, {
        failure,
        chars,
        usage,
    });

    const visiblePublished = publishState.visible;
    const retryable = failure
        ? isFailoverRetryable(failure, { streaming: isStream, visiblePublished })
        : false;
    if (failure) attempt.retryable = retryable;

    try {
        const entry = findEntry(attemptRequest);
        if (entry && entry.type === 'chat' && entry.status === 'running') {
            if (failure) {
                ctx.inspection.fail(new Error(failure.message || 'Generation attempt failed'), failure.upstreamStatus ?? 500);
            } else if (isStream) {
                completeInspectionFromStream(attemptRequest, collector.events, textJob.text || '');
            } else {
                let payload = null;
                try { payload = JSON.parse(collector.events.join('')); } catch { /* fall through */ }
                if (payload && typeof payload === 'object') completeInspection(attemptRequest, payload, payload);
                else completeInspectionFromStream(attemptRequest, collector.events, textJob.text || '');
            }
        }
    } catch { /* diagnostics must never affect generation */ }

    return {
        ok: !failure,
        failure,
        retryable,
        text: textJob.text || '',
        bufferedEvents,
        classifierState: classifier.state,
        attemptRequest,
        ctx,
        upstreamStatus,
        usableProtocolOutput: classifier.state.usableProtocolOutput === true,
    };
}

export function resolveActiveFallbackEntries(fallback, body) {
    const active = activeFallbackEntries(fallback, body);
    return active.length >= 2 ? active : [];
}

export async function runLukerFailoverDispatch(request, response, { endpoint, select, attemptAudit = null, fallback }) {
    const bodyJobId = String(request.body?.luker_generation?.job_id || '').trim();
    const headerId = String(request.headers?.['x-luker-request-id'] || '').trim();
    const requestId = bodyJobId || headerId || randomUUID();
    const templateBody = clonePlain(request.body || {});
    const entries = resolveActiveFallbackEntries(fallback, templateBody);
    if (entries.length < 2) {
        throw new Error('runLukerFailoverDispatch requires at least two active fallback entries');
    }

    // Validate the first candidate before accepting the request, preserving the
    // old sync-400 contract for a completely undispatchable generation body.
    const firstBody = buildCandidateBody(templateBody, entries[0]);
    let firstDispatchFn;
    try {
        firstDispatchFn = select(firstBody, { ...request, body: firstBody });
    } catch (err) {
        response.status(400).json({ error: err.message || 'select failed' });
        return;
    }
    if (typeof firstDispatchFn !== 'function') {
        response.status(400).json({ error: 'dispatch function not provided' });
        return;
    }

    request.body = firstBody;
    const persistTarget = request.body?.luker_generation?.persist_target || null;
    const job = createGenerationJob(request, {
        job_id: requestId,
        persist_target: persistTarget,
    });
    if (!job) {
        response.status(500).json({ error: 'failed to create task' });
        return;
    }
    attachJobToRequest(request, job);
    job.trace = request.utopinnTrace ?? null;
    job.sources = request.utopinnSources ?? null;
    job.promptMessages = templateBody?.messages ?? request.utopinnPromptMessages ?? null;
    job.timedWorldInfo = request.utopinnTimedWorldInfo ?? null;
    job.diagId = request.utopinnDiagId ?? null;
    job.perf = request.utopinnPerf ?? null;
    job.failover = {
        chainId: String(fallback?.id || ''),
        chainName: String(fallback?.name || fallback?.id || ''),
        source: fallback?.source === 'request' ? 'request' : 'profile',
        status: 'running',
        plannedAttempts: entries.length,
        selectedAttemptIndex: null,
    };

    const onCloseHandlers = new Set();
    if (request && typeof request.once === 'function') {
        request.once('close', () => {
            for (const handler of onCloseHandlers) {
                try { handler(); } catch (err) { console.warn('[Dispatch] onRequestClose handler threw:', err); }
            }
        });
    }

    response.status(200);
    response.setHeader('x-luker-generation-id', requestId);
    response.setHeader('x-luker-server-persisted', '0');
    response.json({});

    const publishState = { visible: false };
    const publishEvent = (event) => {
        appendGenerationEvent(job, event);
        if (event?.kind === 'chunk') {
            accumulateChunkTextIntoJob(job, event.data);
            notifyJobTextProgress(job);
        }
    };
    const publishTerminalFailure = (failure) => {
        const normalized = normalizeDispatchError(failure);
        const alreadyPublished = job.events.some(entry => entry?.data?.kind === 'error');
        if (!alreadyPublished) {
            appendGenerationEvent(job, { kind: 'error', data: normalized });
        }
        failGenerationJob(job, normalized.message || 'Generation attempt failed', normalized);
    };

    setImmediate(async () => {
        let lastFailure = null;
        const preselected = new Map([[0, firstDispatchFn]]);
        for (let index = 0; index < entries.length; index++) {
            if (['cancelled', 'failed', 'completed', 'awaiting_ack'].includes(String(job.status || ''))) break;
            const candidate = entries[index];
            const selectForAttempt = (body, req) => {
                if (index === 0 && preselected.has(0)) {
                    const fn = preselected.get(0);
                    preselected.delete(0);
                    return fn;
                }
                return select(body, req);
            };
            const result = await executeFailoverAttempt({
                request,
                job,
                select: selectForAttempt,
                candidate,
                attemptIndex: index,
                templateBody,
                publishState,
                publishEvent,
                attemptAudit,
                onCloseHandlers,
            });
            if (result.ok) {
                // Replay only non-terminal buffered events. Provider end stays
                // private until after success classification, completion
                // bookkeeping, and the success trailer; then exactly one public
                // terminal end is published.
                while (result.bufferedEvents.length) {
                    const event = result.bufferedEvents.shift();
                    if (event?.kind !== 'end') publishEvent(event);
                }
                job.text = job.text || result.text;
                const protocolOnly = !job.text && result.usableProtocolOutput === true;
                try {
                    if (protocolOnly) {
                        job.protocolOutputOnly = true;
                        completeGenerationJobWithoutPersistableText(job);
                    } else {
                        await completeGenerationJobFromText(request, job, job.text || result.text, candidate.modelId || request.body?.model || '');
                    }
                } catch { /* generation-job best-effort; never crash background */ }
                if (request.body?.stream || request.body?.streaming) {
                    try {
                        const trailer = JSON.stringify({
                            luker: {
                                generation_id: job.id,
                                persisted: job.persisted,
                                status: job.status,
                            },
                        });
                        publishEvent({ kind: 'chunk', data: new TextEncoder().encode(`data: ${trailer}\n\n`) });
                    } catch { /* best-effort */ }
                }
                publishEvent({ kind: 'end', data: null });
                job.failover.status = 'succeeded';
                job.failover.selectedAttemptIndex = index;
                job.failover.selectedProfileId = candidate.profileId;
                job.failover.selectedModelId = candidate.modelId;
                job.updatedAt = Date.now();
                request.__inspectorId = result.attemptRequest.__inspectorId;
                return;
            }

            lastFailure = result.failure || lastFailure;
            const hasNext = index < entries.length - 1;
            if (!hasNext || !result.retryable) break;
        }

        job.failover.status = lastFailure ? 'exhausted' : job.failover.status;
        job.updatedAt = Date.now();
        if (lastFailure) {
            publishTerminalFailure(lastFailure);
        } else if (!['cancelled', 'failed', 'completed', 'awaiting_ack'].includes(String(job.status || ''))) {
            const failure = normalizeDispatchError(createEmptyGenerationOutputError());
            publishTerminalFailure(failure);
        }
    });
}
