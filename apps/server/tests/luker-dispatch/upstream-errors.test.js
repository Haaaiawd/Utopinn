import {
    UPSTREAM_ERROR_SNIPPET_LIMIT,
    classifyUpstreamError,
    createBoundedUpstreamSnippet,
    createUpstreamHttpError,
} from '../../src/luker-dispatch/upstream-errors.js';

describe('upstream error semantics helpers', () => {
    test.each([
        [429, 'rate_limit'],
        [401, 'auth'],
        [403, 'auth'],
        [400, 'invalid_request'],
        [422, 'invalid_request'],
        [404, 'not_found'],
        [500, 'server_error'],
        [502, 'server_error'],
        [503, 'server_error'],
        [418, 'unknown'],
    ])('classifies HTTP %s as %s', (status, expected) => {
        expect(classifyUpstreamError({ status })).toBe(expected);
    });

    test.each([
        ['AbortError', 'aborted'],
        ['TypeError', 'network'],
        ['FetchError', 'network'],
        ['NetworkError', 'network'],
        ['Error', 'unknown'],
    ])('classifies error name %s as %s when no status exists', (name, expected) => {
        const err = new Error('boom');
        err.name = name;
        expect(classifyUpstreamError({ error: err })).toBe(expected);
    });

    test('bounds upstream body snippets and marks truncation', () => {
        const longBody = 'x'.repeat(UPSTREAM_ERROR_SNIPPET_LIMIT + 500);
        const snippet = createBoundedUpstreamSnippet(longBody);
        expect(snippet.length).toBeLessThanOrEqual(UPSTREAM_ERROR_SNIPPET_LIMIT);
        expect(snippet).toContain('[truncated]');
    });

    test('redacts authorization bearer tokens, key material, and exact provider secrets', () => {
        const apiKey = 'gemini-secret-key-123';
        const snippet = createBoundedUpstreamSnippet(
            `Authorization: Bearer abcdef1234567890 key=${apiKey} {"api_key":"another-secret-value"}`,
            { secrets: [apiKey] },
        );
        expect(snippet).not.toContain('abcdef1234567890');
        expect(snippet).not.toContain(apiKey);
        expect(snippet).not.toContain('another-secret-value');
        expect(snippet).toContain('[redacted]');
    });

    test('creates structured upstream errors without putting the unbounded body in message', () => {
        const bodyText = `{"error":{"message":"quota exhausted","pad":"${'y'.repeat(3000)}"}}`;
        const err = createUpstreamHttpError({
            providerName: 'OpenAI-compatible',
            status: 429,
            statusText: 'Too Many Requests',
            bodyText,
            secrets: ['sk-live-secret'],
        });

        expect(err.code).toBe('upstream_error');
        expect(err.upstreamStatus).toBe(429);
        expect(err.errorClass).toBe('rate_limit');
        expect(err.message).toContain('OpenAI-compatible upstream 429');
        expect(err.message).toContain('quota exhausted');
        expect(err.message.length).toBeLessThan(600);
        expect(err.bodySnippet.length).toBeLessThanOrEqual(UPSTREAM_ERROR_SNIPPET_LIMIT);
        expect(err.bodySnippet).toContain('quota exhausted');
    });
});
