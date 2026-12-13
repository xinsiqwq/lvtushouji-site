/**
 * Pure Binary Lossless JPEG Metadata Stripper
 *
 * Copies main-image scans without re-encoding. Drops metadata between scans
 * and anything after the main EOI, including secondary photos and motion video.
 */

export interface JpegSegmentInfo {
  markerHex: string;
  markerByte: number;
  label: string;
  offset: number;
  length: number;
  stripped: boolean;
}

export interface LosslessStripResult {
  bytes: Uint8Array;
  originalSize: number;
  strippedSize: number;
  savedBytes: number;
  removedSegments: JpegSegmentInfo[];
  preservedSegments: JpegSegmentInfo[];
  preservedIcc: boolean;
  entropyByteLength: number;
  orientation: number;
  trailingBytes: number;
}

function hasPrefix(payload: Uint8Array, prefix: string): boolean {
  for (let i = 0; i < prefix.length; i++) {
    if (payload[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

// Read only the primary TIFF directory (IFD0), never a thumbnail's Orientation.
function exifOrientation(payload: Uint8Array): number | undefined {
  if (payload.length < 16 || !hasPrefix(payload, 'Exif\0\0')) return;
  const tiff = new DataView(payload.buffer, payload.byteOffset + 6, payload.byteLength - 6);
  const order = tiff.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return;
  const little = order === 0x4949;
  if (tiff.getUint16(2, little) !== 42) return;
  const ifd = tiff.getUint32(4, little);
  if (ifd < 8 || ifd + 2 > tiff.byteLength) return;
  const count = tiff.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.byteLength) return;
    if (tiff.getUint16(entry, little) !== 0x0112) continue;
    if (tiff.getUint16(entry + 2, little) !== 3 || tiff.getUint32(entry + 4, little) !== 1) return;
    const value = tiff.getUint16(entry + 8, little);
    if (value >= 1 && value <= 8) return value;
  }
}

function scanEnd(input: Uint8Array, start: number): number {
  let pos = start;
  while (pos < input.length) {
    const markerStart = input.indexOf(0xff, pos);
    if (markerStart < 0) break;
    pos = markerStart + 1;
    while (input[pos] === 0xff) pos++;
    const marker = input[pos++];
    // Stuffed FF and restart markers belong to the compressed scan.
    if (marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    return markerStart;
  }
  throw new Error('JPEG 缺少主图结束标记 EOI');
}

function markerLabel(markerByte: number, payload: Uint8Array): string {
  if (markerByte === 0xe0) return 'APP0 (JFIF)';
  if (markerByte === 0xe1) {
    const head = new TextDecoder('latin1').decode(payload.subarray(0, 29));
    if (head.startsWith('Exif\0\0')) return 'APP1 (EXIF / GPS)';
    if (head.includes('http://ns.adobe.com/xap/')) return 'APP1 (Adobe XMP)';
    return 'APP1 (Metadata)';
  }
  if (markerByte === 0xe2) {
    if (hasPrefix(payload, 'ICC_PROFILE\0')) return 'APP2 (ICC 色彩配置文件)';
    return 'APP2';
  }
  if (markerByte === 0xec) return 'APP12 (Picture Info)';
  if (markerByte === 0xed) return 'APP13 (IPTC / Photoshop)';
  if (markerByte === 0xfe) return 'COM (JPEG 注释)';
  if (markerByte === 0xdb) return 'DQT (量化表)';
  if (markerByte === 0xc4) return 'DHT (霍夫曼表)';
  if (markerByte === 0xc0 || markerByte === 0xc2) return 'SOF (帧头)';
  if (markerByte === 0xdd) return 'DRI (重启间隔)';
  return `0xFF${markerByte.toString(16).toUpperCase().padStart(2, '0')}`;
}

export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

/**
 * Strip privacy-sensitive JPEG metadata segments losslessly without decoding/re-encoding pixels.
 */
export function stripJpegMetadataLossless(input: Uint8Array): LosslessStripResult {
  if (!isJpegBytes(input)) {
    throw new Error('仅标准 JPEG 文件支持二进制零重编码无损剥离');
  }

  const keptChunks: Uint8Array[] = [input.subarray(0, 2)]; // SOI: FF D8
  const removedSegments: JpegSegmentInfo[] = [];
  const preservedSegments: JpegSegmentInfo[] = [];
  let preservedIcc = false;
  let entropyByteLength = 0;
  let orientation: number | undefined;
  let trailingBytes: number | undefined;

  let pos = 2;
  const len = input.length;

  while (pos < len) {
    if (input[pos] !== 0xff) throw new Error('JPEG 段标记无效');
    const markerStart = pos;
    while (pos < len && input[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= len) break;

    const marker = input[pos];
    pos += 1;

    // EOI (0xFFD9)
    if (marker === 0xd9) {
      keptChunks.push(input.subarray(markerStart, pos));
      entropyByteLength += pos - markerStart;
      trailingBytes = len - pos;
      break;
    }

    // Standalone markers without length field (TEM 0x01, RST0-RST7 0xD0-0xD7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keptChunks.push(input.subarray(markerStart, pos));
      continue;
    }

    if (pos + 2 > len) {
      throw new Error('JPEG 段头截断，文件可能已损坏');
    }

    const segLen = (input[pos] << 8) | input[pos + 1];
    if (segLen < 2 || pos + segLen > len) {
      throw new Error('JPEG 段长度越界，文件可能已损坏');
    }

    const segEnd = pos + segLen;
    if (marker === 0xda) {
      // A progressive JPEG can have more tables and APP segments before the next SOS.
      pos = scanEnd(input, segEnd);
      keptChunks.push(input.subarray(markerStart, pos));
      entropyByteLength += pos - markerStart;
      continue;
    }

    const payload = input.subarray(pos + 2, segEnd);
    const segSlice = input.subarray(markerStart, segEnd);
    const label = markerLabel(marker, payload);
    const markerHex = `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`;

    if (marker === 0xe1) orientation ??= exifOrientation(payload);
    const icc = marker === 0xe2 && hasPrefix(payload, 'ICC_PROFILE\0');
    // Retain only thumbnail-free JFIF and color information from application segments.
    const safeApp = icc ||
      (marker === 0xe0 && payload.length === 14 && hasPrefix(payload, 'JFIF\0')) ||
      (marker === 0xee && payload.length === 12 && hasPrefix(payload, 'Adobe'));
    const shouldStrip = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && !safeApp);
    const info: JpegSegmentInfo = {
      markerHex,
      markerByte: marker,
      label,
      offset: markerStart,
      length: segSlice.byteLength,
      stripped: shouldStrip,
    };

    if (shouldStrip) {
      removedSegments.push(info);
    } else {
      if (icc) preservedIcc = true;
      preservedSegments.push(info);
      keptChunks.push(segSlice);
    }

    pos = segEnd;
  }

  if (trailingBytes === undefined) throw new Error('JPEG 缺少主图结束标记 EOI');
  let totalBytes = 0;
  for (const chunk of keptChunks) totalBytes += chunk.byteLength;
  const output = new Uint8Array(totalBytes);
  let cursor = 0;
  for (const chunk of keptChunks) {
    output.set(chunk, cursor);
    cursor += chunk.byteLength;
  }

  return {
    bytes: output,
    originalSize: input.byteLength,
    strippedSize: output.byteLength,
    savedBytes: Math.max(0, input.byteLength - output.byteLength),
    removedSegments,
    preservedSegments,
    preservedIcc,
    entropyByteLength,
    orientation: orientation ?? 1,
    trailingBytes,
  };
}
