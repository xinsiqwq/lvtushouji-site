type SubtleWithTimingSafe = SubtleCrypto & {
  timingSafeEqual(a: BufferSource, b: BufferSource): boolean;
};
const encoder = new TextEncoder();
export async function timingSafeEqualText(left: string, right: string): Promise<boolean> {
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ]);
  const subtle = crypto.subtle as SubtleWithTimingSafe;
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(leftDigest, rightDigest);
  }
  const a = new Uint8Array(leftDigest);
  const b = new Uint8Array(rightDigest);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
