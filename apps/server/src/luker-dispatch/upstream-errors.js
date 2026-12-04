// SPDX-License-Identifier: AGPL-3.0-or-later

export const UPSTREAM_ERROR_SNIPPET_LIMIT = 2048;

const TRUNCATION_MARKER = '…[truncated]';
const NETWORK_ERROR_NAMES = new Set(['TypeError', 'FetchError', 'NetworkError']);

/**
 * Classify an upstream failure using only transport facts: HTTP status when
 * one exists, otherwise the Error's `name`. Error bodies are deliberately not
 * inspected here; providers often embed user content or provider-specific
 * prose in them, and fallback logic must not depend on guessing that text.
 *
 * @param {{status?: number|null, error?: unknown}} input
 * @returns {'rate_limit'|'auth'|'invalid_request'|'not_found'|'server_error'|'network'|'aborted'|'unknown'}
 */
export function classifyUpstreamError({ status = null, error = null } = {}) {
    const numericStatus = Number(status);
    if (Number.isFinite(numericStatus) && numericStatus > 0) {
        if (numericStatus === 429) return 'rate_limit';
        if (numericStatus === 401 || numericStatus === 403) return 'auth';
        if (numericStatus === 400 || numericStatus === 422) return 'invalid_request';
        if (numericStatus === 404) return 'not_found';
        if (numericStatus >= 500 && numericStatus <= 599) return 'server_error';
        return 'unknown';
    }

    const errorName = String(error?.name || '');
    if (errorName === 'AbortError') return 'aborted';
    if (NETWORK_ERROR_NAMES.has(errorName)) return 'network';
    return 'unknown';
}

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Conservatively redact credential-shaped material from an upstream error
 * body before it is stored or emitted. Exact provider secrets are redacted
 * first; generic bearer/key/token/secret forms are redacted as defense in
 * depth. This is not a prompt renderer and never inspects message content.
 *
 * @param {string} text
 * @param {{secrets?: Array<string|null|undefined>}} options
 * @returns {string}
 */
export function redactSensitiveText(text, { secrets = [] } = {}) {
    let out = String(text ?? '');
    for (const secret of secrets) {
        const value = String(secret || '');
        if (value.length >= 4) {
            out = out.replace(new RegExp(escapeRegExp(value), 'g'), '[redacted]');
        }
    }

    out = out.replace(
        /(authorization\s*:\s*bearer\s+)[^\s,;"'\]}]+/gi,
        '$1[redacted]',
    );
    out = out.replace(
        /(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
        '$1[redacted]',
    );
    out = out.replace(
        /(\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|key)\s*=\s*)[^\s&"'}]+/gi,
        '$1[redacted]',
    );
    out = out.replace(
        /("(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization)"\s*:\s*")(?:\\.|[^"\\])*(")/gi,
        '$1[redacted]$2',
    );
    return out;
}

/**
 * Bound and redact an upstream error body for diagnostics. The returned value
 * is always at most `limit` JS characters (default 2 KiB-ish for ASCII). The
 * full upstream body is never stored on the error object or job.
 *
 * @param {string} text
 * @param {{limit?: number, secrets?: Array<string|null|undefined>}} options
 * @returns {string}
 */
export function createBoundedUpstreamSnippet(text, { limit = UPSTREAM_ERROR_SNIPPET_LIMIT, secrets = [] } = {}) {
    const boundedLimit = Math.max(0, Number(limit) || UPSTREAM_ERROR_SNIPPET_LIMIT);
    const redacted = redactSensitiveText(text, { secrets });
    if (redacted.length <= boundedLimit) {
        return redacted;
    }
    if (boundedLimit <= TRUNCATION_MARKER.length) {
        return redacted.slice(0, boundedLimit);
    }
    return redacted.slice(0, boundedLimit - TRUNCATION_MARKER.length) + TRUNCATION_MARKER;
}

/**
 * Create the canonical structured error for an upstream HTTP failure. The
 * message contains only a small single-line excerpt; the bounded/redacted
 * body is carried separately as `bodySnippet` for diagnostics.
 *
 * @param {{providerName?: string, status: number, statusText?: string, bodyText?: string, secrets?: Array<string|null|undefined>}} input
 * @returns {Error & {code: string, upstreamStatus: number, errorClass: string, bodySnippet: string}}
 */
export function createUpstreamHttpError({ providerName = 'Upstream', status, statusText = '', bodyText = '', secrets = [] } = {}) {
    const numericStatus = Number(status);
    const errorClass = classifyUpstreamError({ status: numericStatus });
    const bodySnippet = createBoundedUpstreamSnippet(bodyText, { secrets });
    const singleLine = bodySnippet.replace(/\s+/g, ' ').trim();
    const excerpt = singleLine ? `: ${singleLine.slice(0, 240)}` : '';
    const statusLabel = statusText ? `${numericStatus} ${statusText}` : String(numericStatus);
    const err = new Error(`${providerName} upstream ${statusLabel}${excerpt}`);
    err.code = 'upstream_error';
    err.upstreamStatus = numericStatus;
    err.errorClass = errorClass;
    err.bodySnippet = bodySnippet;
    return err;
}

/**
 * Project an arbitrary thrown/emitted error into the additive wire fields
 * used by job error frames. Existing errors keep their explicit code/status
 * fields; otherwise classification falls back to status/error-name rules.
 *
 * @param {unknown} err
 * @returns {{code: string, message: string, upstreamStatus: number|null, errorClass: string, bodySnippet?: string}}
 */
export function normalizeDispatchError(err) {
    const upstreamStatus = Number.isFinite(Number(err?.upstreamStatus)) && Number(err.upstreamStatus) > 0
        ? Number(err.upstreamStatus)
        : null;
    const errorClass = typeof err?.errorClass === 'string' && err.errorClass
        ? err.errorClass
        : classifyUpstreamError({ status: upstreamStatus, error: err });
    const code = typeof err?.code === 'string' && err.code
        ? err.code
        : upstreamStatus !== null
            ? 'upstream_error'
            : errorClass === 'network'
                ? 'network_error'
                : errorClass === 'aborted'
                    ? 'aborted'
                    : 'internal';
    const out = {
        code,
        message: String(err?.message || err || 'Unknown error occurred'),
        upstreamStatus,
        errorClass,
    };
    if (typeof err?.bodySnippet === 'string' && err.bodySnippet) {
        out.bodySnippet = createBoundedUpstreamSnippet(err.bodySnippet);
    }
    return out;
}
