/**
 * Zero-dependency FIPS 180-4 SHA-256 optimized for client-side PoW solving.
 * Eliminates per-hash WebCrypto IPC and TypedArray allocations so 17-bit PoW
 * (~131k hashes) completes in ~100–250 ms instead of 20–60+ seconds.
 */

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const H0 = 0x6a09e667 | 0;
const H1 = 0xbb67ae85 | 0;
const H2 = 0x3c6ef372 | 0;
const H3 = 0xa54ff53a | 0;
const H4 = 0x510e527f | 0;
const H5 = 0x9b05688c | 0;
const H6 = 0x1f83d9ab | 0;
const H7 = 0x5be0cd19 | 0;

function compressBlock(
  state: Int32Array,
  w: Int32Array,
  block: Uint8Array,
  offset: number,
): void {
  for (let i = 0; i < 16; i += 1) {
    const j = offset + (i << 2);
    w[i] = (block[j]! << 24) | (block[j + 1]! << 16) | (block[j + 2]! << 8) | block[j + 3]!;
  }
  for (let i = 16; i < 64; i += 1) {
    const w15 = w[i - 15]!;
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const w2 = w[i - 2]!;
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
  }

  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  let e = state[4]!;
  let f = state[5]!;
  let g = state[6]!;
  let h = state[7]!;

  for (let i = 0; i < 64; i += 1) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + K[i]! + w[i]!) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) | 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) | 0;
  }

  state[0] = (state[0]! + a) | 0;
  state[1] = (state[1]! + b) | 0;
  state[2] = (state[2]! + c) | 0;
  state[3] = (state[3]! + d) | 0;
  state[4] = (state[4]! + e) | 0;
  state[5] = (state[5]! + f) | 0;
  state[6] = (state[6]! + g) | 0;
  state[7] = (state[7]! + h) | 0;
}

function hashIntoState(state: Int32Array, w: Int32Array, padded: Uint8Array, totalBytes: number): void {
  state[0] = H0;
  state[1] = H1;
  state[2] = H2;
  state[3] = H3;
  state[4] = H4;
  state[5] = H5;
  state[6] = H6;
  state[7] = H7;

  for (let offset = 0; offset < totalBytes; offset += 64) {
    compressBlock(state, w, padded, offset);
  }
}

export function sha256Bytes(input: Uint8Array): Uint8Array {
  const len = input.length;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[len] = 0x80;

  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  padded[paddedLen - 8] = (bitLenHi >>> 24) & 0xff;
  padded[paddedLen - 7] = (bitLenHi >>> 16) & 0xff;
  padded[paddedLen - 6] = (bitLenHi >>> 8) & 0xff;
  padded[paddedLen - 5] = bitLenHi & 0xff;
  padded[paddedLen - 4] = (bitLenLo >>> 24) & 0xff;
  padded[paddedLen - 3] = (bitLenLo >>> 16) & 0xff;
  padded[paddedLen - 2] = (bitLenLo >>> 8) & 0xff;
  padded[paddedLen - 1] = bitLenLo & 0xff;

  const state = new Int32Array(8);
  const w = new Int32Array(64);
  hashIntoState(state, w, padded, paddedLen);

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i += 1) {
    const word = state[i]!;
    out[i * 4] = (word >>> 24) & 0xff;
    out[i * 4 + 1] = (word >>> 16) & 0xff;
    out[i * 4 + 2] = (word >>> 8) & 0xff;
    out[i * 4 + 3] = word & 0xff;
  }
  return out;
}

export function countLeadingZeroBitsWords(state: Int32Array): number {
  let zeros = 0;
  for (let i = 0; i < 8; i += 1) {
    const word = state[i]! >>> 0;
    if (word === 0) {
      zeros += 32;
    } else {
      zeros += Math.clz32(word);
      break;
    }
  }
  return zeros;
}

/**
 * Reusable zero-allocation matcher for `${nonce}:${candidate}` where `candidate` is ASCII.
 */
export function createPowSha256Matcher(nonce: string, targetBits: number): {
  matchesAsciiCandidate: (candidate: string) => boolean;
} {
  const prefix = new TextEncoder().encode(`${nonce}:`);
  const prefixLen = prefix.length;
  // Support any realistic nonce length + up to 64-byte ASCII candidate + 72-byte padding
  const bufCapacity = (((prefixLen + 64 + 9 + 63) >> 6) << 6);
  const buf = new Uint8Array(bufCapacity);
  buf.set(prefix, 0);

  const state = new Int32Array(8);
  const w = new Int32Array(64);
  let lastPaddedLen = 0;

  return {
    matchesAsciiCandidate(candidate: string): boolean {
      const candLen = candidate.length;
      const msgLen = prefixLen + candLen;
      const paddedLen = ((msgLen + 9 + 63) >> 6) << 6;

      for (let i = 0; i < candLen; i += 1) {
        buf[prefixLen + i] = candidate.charCodeAt(i) & 0xff;
      }
      buf[msgLen] = 0x80;
      const clearEnd = Math.max(paddedLen, lastPaddedLen);
      buf.fill(0, msgLen + 1, clearEnd);

      const bitLenHi = Math.floor(msgLen / 0x20000000);
      const bitLenLo = (msgLen << 3) >>> 0;
      buf[paddedLen - 8] = (bitLenHi >>> 24) & 0xff;
      buf[paddedLen - 7] = (bitLenHi >>> 16) & 0xff;
      buf[paddedLen - 6] = (bitLenHi >>> 8) & 0xff;
      buf[paddedLen - 5] = bitLenHi & 0xff;
      buf[paddedLen - 4] = (bitLenLo >>> 24) & 0xff;
      buf[paddedLen - 3] = (bitLenLo >>> 16) & 0xff;
      buf[paddedLen - 2] = (bitLenLo >>> 8) & 0xff;
      buf[paddedLen - 1] = bitLenLo & 0xff;
      lastPaddedLen = paddedLen;

      hashIntoState(state, w, buf, paddedLen);
      return countLeadingZeroBitsWords(state) >= targetBits;
    },
  };
}
