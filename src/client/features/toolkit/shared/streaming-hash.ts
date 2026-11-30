// Pure-TypeScript incremental (streaming) SHA-256, SHA-1, and MD5 digest engine.
// Zero external dependencies; hashes multi-GB Files via Blob.slice() with constant memory footprint.

export interface IncrementalHasher {
  update(chunk: Uint8Array): void;
  digestHex(): string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function createSha256Hasher(): IncrementalHasher {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const block = new Uint8Array(64);
  const blockView = new DataView(block.buffer);
  const w = new Uint32Array(64);
  let blockLen = 0;
  let totalBytes = 0;

  const processBlock = (view: DataView, offset: number) => {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;

      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  };

  return {
    update(chunk: Uint8Array) {
      let pos = 0;
      const len = chunk.byteLength;
      totalBytes += len;

      if (blockLen > 0) {
        const take = Math.min(64 - blockLen, len);
        block.set(chunk.subarray(0, take), blockLen);
        blockLen += take;
        pos += take;
        if (blockLen === 64) {
          processBlock(blockView, 0);
          blockLen = 0;
        }
      }

      const chunkView = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      while (pos + 64 <= len) {
        processBlock(chunkView, pos);
        pos += 64;
      }

      if (pos < len) {
        block.set(chunk.subarray(pos), 0);
        blockLen = len - pos;
      }
    },
    digestHex() {
      const bitLenHigh = Math.floor(totalBytes / 0x20000000);
      const bitLenLow = (totalBytes << 3) >>> 0;

      block[blockLen++] = 0x80;
      if (blockLen > 56) {
        block.fill(0, blockLen, 64);
        processBlock(blockView, 0);
        blockLen = 0;
      }
      block.fill(0, blockLen, 56);
      blockView.setUint32(56, bitLenHigh, false);
      blockView.setUint32(60, bitLenLow, false);
      processBlock(blockView, 0);

      const out = new Uint8Array(32);
      const outView = new DataView(out.buffer);
      outView.setUint32(0, h0, false);
      outView.setUint32(4, h1, false);
      outView.setUint32(8, h2, false);
      outView.setUint32(12, h3, false);
      outView.setUint32(16, h4, false);
      outView.setUint32(20, h5, false);
      outView.setUint32(24, h6, false);
      outView.setUint32(28, h7, false);
      return bytesToHex(out);
    },
  };
}

export function createSha1Hasher(): IncrementalHasher {
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const block = new Uint8Array(64);
  const blockView = new DataView(block.buffer);
  const w = new Uint32Array(80);
  let blockLen = 0;
  let totalBytes = 0;

  const processBlock = (view: DataView, offset: number) => {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      const x = w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!;
      w[i] = ((x << 1) | (x >>> 31)) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i += 1) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]!) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  };

  return {
    update(chunk: Uint8Array) {
      let pos = 0;
      const len = chunk.byteLength;
      totalBytes += len;
      if (blockLen > 0) {
        const take = Math.min(64 - blockLen, len);
        block.set(chunk.subarray(0, take), blockLen);
        blockLen += take;
        pos += take;
        if (blockLen === 64) {
          processBlock(blockView, 0);
          blockLen = 0;
        }
      }
      const chunkView = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      while (pos + 64 <= len) {
        processBlock(chunkView, pos);
        pos += 64;
      }
      if (pos < len) {
        block.set(chunk.subarray(pos), 0);
        blockLen = len - pos;
      }
    },
    digestHex() {
      const bitLenHigh = Math.floor(totalBytes / 0x20000000);
      const bitLenLow = (totalBytes << 3) >>> 0;
      block[blockLen++] = 0x80;
      if (blockLen > 56) {
        block.fill(0, blockLen, 64);
        processBlock(blockView, 0);
        blockLen = 0;
      }
      block.fill(0, blockLen, 56);
      blockView.setUint32(56, bitLenHigh, false);
      blockView.setUint32(60, bitLenLow, false);
      processBlock(blockView, 0);

      const out = new Uint8Array(20);
      const outView = new DataView(out.buffer);
      outView.setUint32(0, h0, false);
      outView.setUint32(4, h1, false);
      outView.setUint32(8, h2, false);
      outView.setUint32(12, h3, false);
      outView.setUint32(16, h4, false);
      return bytesToHex(out);
    },
  };
}

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
] as const;

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i += 1) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

export function createMd5Hasher(): IncrementalHasher {
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const block = new Uint8Array(64);
  const blockView = new DataView(block.buffer);
  const m = new Uint32Array(16);
  let blockLen = 0;
  let totalBytes = 0;

  const processBlock = (view: DataView, offset: number) => {
    for (let i = 0; i < 16; i += 1) {
      m[i] = view.getUint32(offset + i * 4, true);
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i += 1) {
      let F = 0;
      let g = 0;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) & 15;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) & 15;
      }
      const sum = (A + F + MD5_K[i]! + m[g]!) >>> 0;
      const s = MD5_S[i]!;
      A = D;
      D = C;
      C = B;
      B = (B + (((sum << s) | (sum >>> (32 - s))) >>> 0)) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  };

  return {
    update(chunk: Uint8Array) {
      let pos = 0;
      const len = chunk.byteLength;
      totalBytes += len;
      if (blockLen > 0) {
        const take = Math.min(64 - blockLen, len);
        block.set(chunk.subarray(0, take), blockLen);
        blockLen += take;
        pos += take;
        if (blockLen === 64) {
          processBlock(blockView, 0);
          blockLen = 0;
        }
      }
      const chunkView = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      while (pos + 64 <= len) {
        processBlock(chunkView, pos);
        pos += 64;
      }
      if (pos < len) {
        block.set(chunk.subarray(pos), 0);
        blockLen = len - pos;
      }
    },
    digestHex() {
      const bitLenHigh = Math.floor(totalBytes / 0x20000000);
      const bitLenLow = (totalBytes << 3) >>> 0;
      block[blockLen++] = 0x80;
      if (blockLen > 56) {
        block.fill(0, blockLen, 64);
        processBlock(blockView, 0);
        blockLen = 0;
      }
      block.fill(0, blockLen, 56);
      blockView.setUint32(56, bitLenLow, true);
      blockView.setUint32(60, bitLenHigh, true);
      processBlock(blockView, 0);

      const out = new Uint8Array(16);
      const outView = new DataView(out.buffer);
      outView.setUint32(0, a0, true);
      outView.setUint32(4, b0, true);
      outView.setUint32(8, c0, true);
      outView.setUint32(12, d0, true);
      return bytesToHex(out);
    },
  };
}

export async function hashFileStreaming(
  file: Blob,
  opts?: {
    chunkBytes?: number;
    algorithms?: ReadonlyArray<'sha256' | 'sha1' | 'md5'>;
    signal?: AbortSignal;
    onProgress?: (pct: number) => void;
  },
): Promise<{ sha256?: string; sha1?: string; md5?: string }> {
  const chunkBytes = opts?.chunkBytes ?? 2 * 1024 * 1024;
  const algs = new Set(opts?.algorithms ?? ['sha256']);
  const sha256 = algs.has('sha256') ? createSha256Hasher() : null;
  const sha1 = algs.has('sha1') ? createSha1Hasher() : null;
  const md5 = algs.has('md5') ? createMd5Hasher() : null;

  const total = file.size;
  let offset = 0;
  while (offset < total) {
    if (opts?.signal?.aborted) {
      throw new DOMException('已取消哈希计算', 'AbortError');
    }
    const slice = file.slice(offset, Math.min(total, offset + chunkBytes));
    const buf = await slice.arrayBuffer();
    const bytes = new Uint8Array(buf);
    sha256?.update(bytes);
    sha1?.update(bytes);
    md5?.update(bytes);
    offset += bytes.byteLength;
    opts?.onProgress?.(total > 0 ? Math.min(100, Math.round((offset / total) * 100)) : 100);
  }
  if (total === 0) {
    opts?.onProgress?.(100);
  }
  return {
    ...(sha256 ? { sha256: sha256.digestHex() } : {}),
    ...(sha1 ? { sha1: sha1.digestHex() } : {}),
    ...(md5 ? { md5: md5.digestHex() } : {}),
  };
}
