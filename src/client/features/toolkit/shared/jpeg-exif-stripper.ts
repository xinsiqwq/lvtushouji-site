/**
 * Pure Binary Lossless JPEG Metadata Stripper
 *
 * Removes EXIF/XMP (APP1 0xFFE1), IPTC/Photoshop (APP13 0xFFED), Picture Info (APP12 0xFFEC),
 * and Comment (COM 0xFFFE) segments while preserving JFIF (APP0 0xFFE0), ICC Color Profile
 * (APP2 0xFFE2), quantization/Huffman tables, and copying the entire SOS (0xFFDA) compressed
 * image bitstream byte-for-byte with ZERO re-encoding and ZERO generational quality loss.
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
}

const STRIP_MARKERS = new Set<number>([
  0xe1, // APP1: EXIF / XMP / GPS
  0xec, // APP12: Ducky / Picture Info
  0xed, // APP13: Photoshop / IPTC
  0xfe, // COM: Text Comment
]);

function markerLabel(markerByte: number, payload: Uint8Array): string {
  if (markerByte === 0xe0) return 'APP0 (JFIF)';
  if (markerByte === 0xe1) {
    const head = new TextDecoder('latin1').decode(payload.subarray(0, 29));
    if (head.startsWith('Exif\0\0')) return 'APP1 (EXIF / GPS)';
    if (head.includes('http://ns.adobe.com/xap/')) return 'APP1 (Adobe XMP)';
    return 'APP1 (Metadata)';
  }
  if (markerByte === 0xe2) {
    const head = new TextDecoder('latin1').decode(payload.subarray(0, 12));
    if (head.startsWith('ICC_PROFILE')) return 'APP2 (ICC 色彩配置文件)';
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

  let pos = 2;
  const len = input.length;

  while (pos < len) {
    // Skip any 0xFF fill padding bytes
    while (pos < len && input[pos] !== 0xff) {
      pos += 1;
    }
    if (pos >= len - 1) break;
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
      break;
    }

    // Standalone markers without length field (TEM 0x01, RST0-RST7 0xD0-0xD7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keptChunks.push(input.subarray(markerStart, pos));
      continue;
    }

    // SOS (0xFFDA): Start of Scan -> copy entire remaining entropy-coded stream byte-for-byte!
    if (marker === 0xda) {
      const remainder = input.subarray(markerStart);
      keptChunks.push(remainder);
      entropyByteLength = remainder.byteLength;
      break;
    }

    if (pos + 2 > len) {
      throw new Error('JPEG 段头截断，文件可能已损坏');
    }

    const segLen = (input[pos] << 8) | input[pos + 1];
    if (segLen < 2 || pos + segLen > len) {
      throw new Error('JPEG 段长度越界，文件可能已损坏');
    }

    const segEnd = pos + segLen;
    const payload = input.subarray(pos + 2, segEnd);
    const segSlice = input.subarray(markerStart, segEnd);
    const label = markerLabel(marker, payload);
    const markerHex = `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`;

    const shouldStrip = STRIP_MARKERS.has(marker);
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
      if (marker === 0xe2 && label.includes('ICC')) {
        preservedIcc = true;
      }
      preservedSegments.push(info);
      keptChunks.push(segSlice);
    }

    pos = segEnd;
  }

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
  };
}
