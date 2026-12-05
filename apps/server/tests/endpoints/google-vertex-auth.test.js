// SPDX-License-Identifier: AGPL-3.0-or-later
import { jest } from '@jest/globals';

const fetchMock = jest.fn();

jest.unstable_mockModule('node-fetch', () => ({
    default: fetchMock,
}));

let getAccessToken;

beforeAll(async () => {
    ({ getAccessToken } = await import('../../src/endpoints/google.js'));
});

beforeEach(() => {
    fetchMock.mockReset();
});

describe('Vertex AI access-token exchange abort behavior', () => {
    test('passes the attempt signal into the token fetch and aborts response-body reading', async () => {
        const ac = new AbortController();
        const jsonRead = jest.fn(() => new Promise(() => {}));
        fetchMock.mockImplementation(async (_url, init) => {
            expect(init.signal).toBe(ac.signal);
            return { ok: true, json: jsonRead };
        });

        const startedAt = Date.now();
        const pending = getAccessToken('jwt-token', { signal: ac.signal });
        for (let i = 0; i < 20 && !jsonRead.mock.calls.length; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(jsonRead).toHaveBeenCalledTimes(1);
        ac.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(Date.now() - startedAt).toBeLessThan(1000);
    });
});
