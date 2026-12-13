import { afterEach, describe, expect, it, vi } from 'vitest';
import { stripJpegMetadataLossless } from '../../src/client/features/toolkit/shared/jpeg-exif-stripper';
import { readLocalBests, recordLocalBest } from '../../src/client/features/arcade/arcade-store';

const encode = (value: string) => Array.from(new TextEncoder().encode(value));
function segment(marker: number, payload: number[]) {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 255, ...payload];
}

const soi = [0xff, 0xd8];
const eoi = [0xff, 0xd9];
const sos = segment(0xda, [1, 1, 0, 0, 63, 0]);
const scan = [...sos, 0x11, 0xff, 0, 0xd9, 0xff, 0xd0, 0x22, 0xff, 0xd7, 0x33];

describe('JPEG main image privacy', () => {
  it('removes EXIF/GPS, MPF, fake ICC and all appended photos and video', () => {
    const exif = segment(0xe1, [
      ...encode('Exif\0\0II'), 42, 0, 8, 0, 0, 0,
      2, 0, // IFD0 with Orientation and GPSInfo
      0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
      0x25, 0x88, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0,
      0, 0, 0, 0,
      1, 0, 1, 0, 2, 0, 2, 0, 0, 0, 78, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const icc = segment(0xe2, encode('ICC_PROFILE\0\x01\x01DISPLAY_P3'));
    const mpf = segment(0xe2, encode('MPF\0private'));
    const fakeIcc = segment(0xe2, encode('ICC_PROFILEX'));
    const tail = [...soi, ...encode('GainMap'), ...eoi, ...encode('\0\0\0\x18ftypmp42LivePhoto')];
    const result = stripJpegMetadataLossless(Uint8Array.from([
      ...soi, ...exif, ...icc, ...mpf, ...fakeIcc, ...scan, ...eoi, ...tail,
    ]));
    expect(result.orientation).toBe(6);
    expect(result.preservedIcc).toBe(true);
    expect(result.removedSegments.map((seg) => seg.markerByte)).toEqual([0xe1, 0xe2, 0xe2]);
    expect(result.trailingBytes).toBe(tail.length);
    expect(result.bytes).toEqual(Uint8Array.from([...soi, ...icc, ...scan, ...eoi]));
  });

  it('reads big-endian orientation and strips metadata between progressive scans', () => {
    const exif = segment(0xe1, [
      ...encode('Exif\0\0MM'), 0, 42, 0, 0, 0, 8,
      0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0,
    ]);
    const comment = segment(0xfe, [...eoi, ...encode('private')]);
    const result = stripJpegMetadataLossless(Uint8Array.from([
      ...soi, ...exif, ...scan, ...comment, ...scan, ...eoi,
    ]));
    expect(result.orientation).toBe(8);
    expect(result.bytes).toEqual(Uint8Array.from([...soi, ...scan, ...scan, ...eoi]));
  });

  it('ignores out-of-range TIFF offsets and rejects incomplete scans', () => {
    const corrupt = segment(0xe1, [...encode('Exif\0\0II'), 42, 0, 255, 255, 255, 255, 0, 0]);
    const input = [...soi, ...corrupt, ...scan];
    expect(stripJpegMetadataLossless(Uint8Array.from([...input, ...eoi])).orientation).toBe(1);
    expect(() => stripJpegMetadataLossless(Uint8Array.from(input))).toThrow(/EOI/);
  });
});

describe('arcade local bests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('persists all three minesweeper times across other writes and retains the fastest', () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    recordLocalBest('minesweeper-beginner', 5_000);
    recordLocalBest('minesweeper-intermediate', 30_000);
    recordLocalBest('minesweeper-expert', 90_000);
    recordLocalBest('snake', 75);
    expect(recordLocalBest('minesweeper-intermediate', 40_000).isNewBest).toBe(false);
    expect(recordLocalBest('minesweeper-expert', 80_000).isNewBest).toBe(true);
    expect(readLocalBests()).toEqual({
      'minesweeper-beginner': 5_000,
      'minesweeper-intermediate': 30_000,
      'minesweeper-expert': 80_000,
      snake: 75,
    });
  });
});
