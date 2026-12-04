import { eventToFrame } from '../../src/plugins/utopinn-delivery.js';

describe('ws-delivery upstream error frames', () => {
    test('eventToFrame preserves additive upstream classification fields', () => {
        const frame = eventToFrame('req-1', {
            seq: 7,
            data: {
                kind: 'error',
                data: {
                    code: 'upstream_error',
                    message: 'upstream 429',
                    upstreamStatus: 429,
                    errorClass: 'rate_limit',
                    bodySnippet: '{"error":"quota"}',
                },
            },
        });

        expect(frame).toEqual({
            type: 'error',
            request_id: 'req-1',
            seq: 7,
            code: 'upstream_error',
            message: 'upstream 429',
            upstreamStatus: 429,
            errorClass: 'rate_limit',
            bodySnippet: '{"error":"quota"}',
        });
    });
});
