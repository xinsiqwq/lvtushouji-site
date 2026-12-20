import {
  type ExifSummary,
} from '../../shared/types';

export function stripPngMetadataServer(bytes: Uint8Array): Uint8Array | null {
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  // Valid 8-byte PNG signature stub (no ancillary chunks or metadata possible)
  if (bytes.byteLength === 8) {
    return bytes;
  }
  const STRIP_PNG_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const outParts: Uint8Array[] = [bytes.subarray(0, 8)];
  let totalLen = 8;
  let offset = 8;
  let sawIend = false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (offset + 12 <= bytes.byteLength) {
    const chunkLen = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + chunkLen;
    if (chunkEnd > bytes.byteLength) {
      return null;
    }
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    if (!STRIP_PNG_CHUNKS.has(type)) {
      const slice = bytes.subarray(offset, chunkEnd);
      outParts.push(slice);
      totalLen += slice.byteLength;
    }
    offset = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIend) {
    return null;
  }
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of outParts) {
    result.set(part, pos);
    pos += part.byteLength;
  }
  return result;
}

export function stripWebpMetadataServer(bytes: Uint8Array): Uint8Array | null {
  if (
    bytes.byteLength < 12 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let payloadLen = 4; // 'WEBP'
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const fourcc = String.fromCharCode(
      bytes[offset]!,
      bytes[offset + 1]!,
      bytes[offset + 2]!,
      bytes[offset + 3]!,
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const paddedSize = chunkSize + (chunkSize & 1);
    const chunkEnd = offset + 8 + paddedSize;
    if (chunkEnd > bytes.byteLength) {
      return null;
    }
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const copy = bytes.slice(offset, chunkEnd);
      if (fourcc === 'VP8X' && copy.byteLength >= 9) {
        // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) feature flags
        copy[8] = copy[8]! & ~0x0c;
      }
      parts.push(copy);
      payloadLen += copy.byteLength;
    }
    offset = chunkEnd;
  }
  const result = new Uint8Array(8 + payloadLen);
  result.set(bytes.subarray(0, 12), 0);
  new DataView(result.buffer).setUint32(4, payloadLen, true);
  let pos = 12;
  for (const part of parts) {
    result.set(part, pos);
    pos += part.byteLength;
  }
  return result;
}

export function parseExifInput(raw: unknown): ExifSummary | undefined {
  if (!raw) return undefined;
  const obj =
    typeof raw === 'string'
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return null;
          }
        })()
      : raw;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const src = obj as Record<string, unknown>;
  const out: ExifSummary = {};
  if (typeof src.make === 'string' && src.make.trim()) out.make = src.make.trim().slice(0, 80);
  if (typeof src.model === 'string' && src.model.trim()) out.model = src.model.trim().slice(0, 80);
  if (typeof src.lens === 'string' && src.lens.trim()) out.lens = src.lens.trim().slice(0, 120);
  if (typeof src.focalLength === 'string' && src.focalLength.trim()) {
    out.focalLength = src.focalLength.trim().slice(0, 30);
  }
  if (typeof src.aperture === 'string' && src.aperture.trim()) {
    out.aperture = src.aperture.trim().slice(0, 30);
  }
  if (typeof src.shutter === 'string' && src.shutter.trim()) {
    out.shutter = src.shutter.trim().slice(0, 30);
  }
  if (typeof src.iso === 'number' && Number.isFinite(src.iso) && src.iso > 0) {
    out.iso = Math.round(src.iso);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Lossless server-side JPEG privacy stripper for fallback derivatives when a JPEG
 * is uploaded without client-rendered WebP derivatives.
 * Removes APP1 (EXIF/GPS/XMP), APP13 (IPTC), COM comments, non-ICC APP2 (MPF),
 * and any trailing payload appended after the primary image EOI (Gain Map / Live Photo).
 */
export function stripJpegMetadataServer(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  const chunks: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let foundSosAndEoi = false;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      return null;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) return null;
    const marker = bytes[offset]!;
    offset += 1;

    // Premature EOI before SOS
    if (marker === 0xd9) {
      return null;
    }
    // Standalone markers (TEM, RST0..RST7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(new Uint8Array([0xff, marker]));
      continue;
    }
    // Start of Scan: scan entropy stream cleanly until primary EOI and truncate anything after
    if (marker === 0xda) {
      if (offset + 2 > bytes.length) return null;
      const sosLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (sosLen < 2 || offset + sosLen > bytes.length) return null;

      let scan = offset + sosLen;
      let eoiEnd = -1;
      while (scan < bytes.length - 1) {
        if (bytes[scan] !== 0xff) {
          scan += 1;
          continue;
        }
        let mIdx = scan + 1;
        while (mIdx < bytes.length && bytes[mIdx] === 0xff) {
          mIdx += 1;
        }
        if (mIdx >= bytes.length) break;
        const m = bytes[mIdx]!;
        if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) {
          scan = mIdx + 1;
          continue;
        }
        if (m === 0xd9) {
          eoiEnd = mIdx + 1;
          break;
        }
        if (m === 0x01) {
          scan = mIdx + 1;
          continue;
        }
        if (mIdx + 2 >= bytes.length) break;
        const nextLen = (bytes[mIdx + 1]! << 8) | bytes[mIdx + 2]!;
        if (nextLen < 2 || mIdx + 1 + nextLen > bytes.length) break;
        scan = mIdx + 1 + nextLen;
      }
      if (eoiEnd < 0) return null;
      chunks.push(new Uint8Array([0xff, 0xda]));
      chunks.push(bytes.subarray(offset, eoiEnd));
      foundSosAndEoi = true;
      break;
    }

    // Variable-length pre-SOS marker segment
    if (offset + 2 > bytes.length) return null;
    const segLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segLen < 2 || offset + segLen > bytes.length) return null;

    let keep = true;
    if (marker === 0xe1 || marker === 0xfe) {
      // Strip APP1 (EXIF/GPS/XMP) and COM (comments)
      keep = false;
    } else if (marker === 0xe2) {
      // APP2: keep ONLY ICC_PROFILE\0 color profiles; strip MPF and other APP2 segments
      const payloadStart = offset + 2;
      const iccSig = 'ICC_PROFILE\0';
      let isIcc = segLen - 2 >= iccSig.length;
      if (isIcc) {
        for (let i = 0; i < iccSig.length; i += 1) {
          if (bytes[payloadStart + i] !== iccSig.charCodeAt(i)) {
            isIcc = false;
            break;
          }
        }
      }
      keep = isIcc;
    } else if (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) {
      // Strip APP3..APP15 (incl. APP13 IPTC/Photoshop), keeping APP14 (Adobe color transform)
      keep = false;
    }

    if (keep) {
      chunks.push(new Uint8Array([0xff, marker]));
      chunks.push(bytes.subarray(offset, offset + segLen));
    }
    offset += segLen;
  }

  if (!foundSosAndEoi) return null;
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  if (total < 20) return null;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}
