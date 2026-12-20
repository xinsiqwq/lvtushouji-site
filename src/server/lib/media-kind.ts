import { SUPPORTED_FORMATS } from '../../shared/media-formats';
import type { Media } from '../../shared/types';
import { ApiError } from '../../shared/errors';

export const INLINE_IMAGES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

export function requireInboxImage(bytes: Uint8Array, mime: string) {
  const detected = sniffImageKind(bytes, '');
  if (!detected || detected.mime !== mime || !INLINE_IMAGES.has(mime)) {
    throw new ApiError('请上传文件类型与内容一致的 JPEG、PNG、WebP、GIF 或 AVIF 图片', 415);
  }
  return detected;
}

export function sniffImageKind(bytes: Uint8Array, ext: string): { mime: string; kind: Media['kind']; ext: string } | null {
  if (bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', kind: 'image', ext: 'jpg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10
  ) {
    return { mime: 'image/png', kind: 'image', ext: 'png' };
  }
  // GIF: GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { mime: 'image/gif', kind: 'image', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', kind: 'image', ext: 'webp' };
  }
  // ISO BMFF (AVIF / HEIC / MP4 / MOV)
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', kind: 'image', ext: 'avif' };
    if (['heic', 'heix', 'hevc', 'mif1'].includes(brand)) {
      return { mime: 'image/heic', kind: 'image', ext: 'heic' };
    }
    if (['qt  '].includes(brand) || ext === 'mov') {
      return { mime: 'video/quicktime', kind: 'video', ext: 'mov' };
    }
    return { mime: 'video/mp4', kind: 'video', ext: 'mp4' };
  }
  // WebM: 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { mime: 'video/webm', kind: 'video', ext: 'webm' };
  }
  // Text formats only when extension explicitly matches
  const matched = SUPPORTED_FORMATS.find((f) => (f.ext as readonly string[]).includes(ext));
  if (matched && (matched.kind === 'document' || matched.kind === 'file')) {
    if (ext === 'pdf' && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return { mime: matched.mime, kind: 'file', ext };
    }
    if (ext === 'zip' && bytes[0] === 0x50 && bytes[1] === 0x4b) {
      return { mime: matched.mime, kind: 'file', ext };
    }
  }
  return null;
}

export function parseImageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } {
  if (mime === 'image/png' && bytes.length >= 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (mime === 'image/gif' && bytes.length >= 10) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (mime === 'image/jpeg') {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const len = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (len < 2 || offset + 2 + len > bytes.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
        const h = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const w = (bytes[offset + 7] << 8) | bytes[offset + 8];
        if (w > 0 && h > 0) return { width: w, height: h };
      }
      offset += 2 + len;
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const w = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const h = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      if (w > 0 && h > 0) return { width: w, height: h };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >> 14) & 0x3fff) + 1;
      return { width: w, height: h };
    }
  }
  return { width: 1200, height: 800 };
}
