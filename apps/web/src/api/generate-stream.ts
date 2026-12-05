const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_REVERSE = new Map<string, number>([...B64_ALPHABET].map((ch, i) => [ch, i]));

function decodeBase64Bytes(b64: string): Uint8Array {
    const clean = b64.replace(/[\r\n\t ]/g, '');
    if (clean.length % 4 === 1) throw new Error('invalid base64 chunk');
    const out: number[] = [];
    let acc = 0;
    let bits = 0;
    for (const ch of clean) {
        if (ch === '=') break;
        const v = B64_REVERSE.get(ch);
        if (v === undefined) throw new Error('invalid base64 chunk');
        acc = (acc << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push((acc >> bits) & 0xff);
        }
    }
    return Uint8Array.from(out);
}

function extractVisibleDelta(sseText: string): string {
    let out = '';
    for (const rawLine of sseText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith('data:') || line === 'data: [DONE]') continue;
        try {
            const frame = JSON.parse(line.slice(5));
            const choice = frame.choices?.[0];
            out += choice?.delta?.content ?? choice?.text ?? '';
            if (frame.type === 'content_block_delta' && frame.delta?.type === 'text_delta') out += frame.delta.text ?? '';
            if (frame.type === 'content_block_start' && frame.content_block?.type === 'text') out += frame.content_block.text ?? '';
        } catch { }
    }
    return out;
}

export class GenerateStreamDecoder {
    private readonly utf8 = new TextDecoder();
    private pending = '';

    push(base64Chunk: string): string {
        this.pending += this.utf8.decode(decodeBase64Bytes(base64Chunk), { stream: true });
        let out = '';
        const separator = /\r?\n\r?\n/;
        for (;;) {
            const match = separator.exec(this.pending);
            if (!match) break;
            out += extractVisibleDelta(this.pending.slice(0, match.index));
            this.pending = this.pending.slice(match.index + match[0].length);
        }
        return out;
    }

    finish(): string {
        this.pending += this.utf8.decode();
        const tail = this.pending;
        this.pending = '';
        return extractVisibleDelta(tail);
    }
}
