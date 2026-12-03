// crc32.ts — 标准 CRC-32(PNG chunk 校验用),slice-by-8 表驱动。
let tables: Uint32Array[] | null = null;

function getTables(): Uint32Array[] {
    if (tables) return tables;
    const first = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        first[n] = c >>> 0;
    }
    tables = [first];
    for (let t = 1; t < 8; t++) {
        const prev = tables[t - 1]!;
        const next = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            const p = prev[n]!;
            next[n] = ((p >>> 8) ^ first[p & 0xff]!) >>> 0;
        }
        tables.push(next);
    }
    return tables;
}

export function crc32(data: Uint8Array, crc = 0): number {
    const [t0, t1, t2, t3, t4, t5, t6, t7] = getTables();
    let c = crc ^ 0xffffffff;
    let i = 0;
    // 每次混合 8 字节;BigInt/Buffer 都不可用于是浏览器/RN 共享包,
    // slice-by-8 是大卡 tEXt chunk 在纯 TS 环境下的线性快速路径。
    for (; i + 7 < data.length; i += 8) {
        c = (
            t7![(c ^ data[i]!) & 0xff]! ^
            t6![((c >>> 8) ^ data[i + 1]!) & 0xff]! ^
            t5![((c >>> 16) ^ data[i + 2]!) & 0xff]! ^
            t4![((c >>> 24) ^ data[i + 3]!) & 0xff]! ^
            t3![data[i + 4]!]! ^
            t2![data[i + 5]!]! ^
            t1![data[i + 6]!]! ^
            t0![data[i + 7]!]!
        );
    }
    for (; i < data.length; i++) {
        c = t0![(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
