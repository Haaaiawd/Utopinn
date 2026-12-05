// POST /api/utopinn/generate + WS job stream.
// Server contract (apps/server):
//   POST /api/utopinn/generate → 200 + `x-luker-generation-id` header; the job
//   runs in background, events delivered via /api/ws-delivery.
//   POST /api/ws-ticket → {ticket} (one-shot, mounted behind session+CSRF).
//   WS upgrade: Sec-WebSocket-Protocol `luker-ws-ticket.<ticket>` — the ticket
//   travels in the subprotocol because browsers can't set WS headers.
//   Completed jobs replay via {type:'resume', request_id, from_seq} —
//   `subscribe` only streams future events (verified in e2e).
//   Chunk frames carry base64-encoded upstream SSE bytes; the client decodes
//   and parses `data:` lines for delta content.
import { ApiError, apiPost } from './client';
import { GenerateStreamDecoder } from './generate-stream.ts';
import type { PreviewRequestBody } from '../types';

export interface GenerateResult {
    /** Job id == request_id for ws resume; from response header. */
    jobId: string;
}

export async function postGenerate(body: PreviewRequestBody): Promise<GenerateResult> {
    const { apiFetch } = await import('./client');
    const res = await apiFetch('/api/utopinn/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, stream: true }),
    });
    if (!res.ok) {
        const unreachable = res.status === 502 && res.headers.has('x-utopinn-proxy-error');
        const text = await res.text().catch(() => '');
        throw new ApiError(unreachable ? 'upstream_unavailable' : (text || res.statusText), res.status);
    }
    const jobId = res.headers.get('x-luker-generation-id') ?? '';
    if (!jobId) throw new ApiError('missing x-luker-generation-id', res.status);
    return { jobId };
}

export interface JobStreamHandlers {
    /** Accumulated assistant text so far (deltas folded). */
    onDelta: (accumulated: string, delta: string) => void;
    onEnd?: () => void;
    onError?: (message: string) => void;
}

/**
 * Resume a (possibly in-flight) job over WS. The server replays all events
 * from `from_seq`, so subscribing after completion is safe.
 * Returns a close() to abort the stream early.
 */
export async function streamJob(jobId: string, h: JobStreamHandlers): Promise<() => void> {
    const { ticket } = await apiPost<{ ticket: string }>('/api/ws-ticket', {});
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/ws-delivery`, `luker-ws-ticket.${ticket}`);
    let acc = '';
    const decoder = new GenerateStreamDecoder();
    ws.onopen = () => ws.send(JSON.stringify({ type: 'resume', request_id: jobId, from_seq: 1 }));
    ws.onmessage = (ev) => {
        let frame: { type?: string; data?: string; message?: string; ts?: number };
        try { frame = JSON.parse(String(ev.data)); } catch { return; }
        // 应用层心跳:utopinn-delivery 对 WS_SERVER_PONG_TIMEOUT_MS(70s)内
        // 无 pong 的 socket 直接 terminate —— ping 必须回 {type:'pong',
        // ts 回显}(对齐 packages/api-client stream.ts,服务端只看 type)。
        if (frame.type === 'ping') {
            try { ws.send(JSON.stringify({ type: 'pong', ts: frame.ts })); } catch { /* dying socket */ }
            return;
        }
        if (frame.type === 'chunk' && frame.data) {
            const delta = decoder.push(String(frame.data));
            if (delta) { acc += delta; h.onDelta(acc, delta); }
        } else if (frame.type === 'end') {
            const tailDelta = decoder.finish();
            if (tailDelta) { acc += tailDelta; h.onDelta(acc, tailDelta); }
            h.onEnd?.(); ws.close();
        } else if (frame.type === 'error') {
            h.onError?.(frame.message ?? 'job error'); ws.close();
        }
    };
    ws.onerror = () => h.onError?.('ws_error');
    return () => { try { ws.close(); } catch { /* already closed */ } };
}
