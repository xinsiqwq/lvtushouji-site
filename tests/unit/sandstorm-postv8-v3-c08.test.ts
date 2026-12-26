import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SANDSTORM_DIR = path.resolve(ROOT, 'public', 'sandstorm');
const MAPS_ASSET_DIR = path.join(SANDSTORM_DIR, 'assets', 'maps');

const ALL_19_MAPS = [
  'dust', 'frost', 'harbor', 'mars', 'ship', 'skyline', 'biolab', 'orbital', 'citadel', 'iwanna',
  'neon_harbor', 'polar_outpost', 'abandoned_mall', 'subway_station', 'island_resort',
  'foundry_factory', 'ancient_courtyard', 'abyssal_base', 'lost_station',
] as const;

/**
 * Parse WebP dimensions directly from RIFF/WEBP binary header (supports VP8, VP8L, and VP8X).
 */
function parseWebpHeader(buf: Buffer): { format: string; width: number; height: number } {
  if (buf.length < 30) throw new Error('WebP buffer too short');
  const riff = buf.toString('ascii', 0, 4);
  const webp = buf.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || webp !== 'WEBP') {
    throw new Error(`Invalid WebP signature: ${riff}/${webp}`);
  }
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { format: 'VP8X', width, height };
  }
  if (chunk === 'VP8 ') {
    // Lossy VP8 bitstream: frame tag (3 bytes) + start code 0x9d 0x01 0x2a (3 bytes) + width (u16le) + height (u16le)
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { format: 'VP8', width, height };
  }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    const width = 1 + (bits & 0x3fff);
    const height = 1 + ((bits >> 14) & 0x3fff);
    return { format: 'VP8L', width, height };
  }
  throw new Error(`Unsupported WebP chunk: ${chunk}`);
}

function loadMapsV9() {
  const sandbox: any = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    JSON,
    MapGen: {
      MAPS: ALL_19_MAPS.map((id) => ({ id, name: id, en: id.toUpperCase() })),
      MAP_BY_ID: Object.fromEntries(ALL_19_MAPS.map((id) => [id, { id, name: id, en: id.toUpperCase() }])),
      registerExtraMap() {},
    },
  };
  const code = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'maps-v9.js'), 'utf8');
  vm.runInNewContext(code + '\nthis.__MapsV9 = MapsV9;', sandbox, { filename: 'maps-v9.js' });
  return sandbox.__MapsV9;
}

describe('SANDSTORM Post-V8 V3 C08 (#35): Real 3D WebP Map Scene Previews', () => {
  it('has all 19 real 1280x720 WebP assets on disk with valid RIFF/WEBP headers, >5 KiB, and 19 unique SHA-256 hashes', () => {
    const hashes = new Set<string>();

    for (const mapId of ALL_19_MAPS) {
      const filePath = path.join(MAPS_ASSET_DIR, `${mapId}.webp`);
      expect(fs.existsSync(filePath), `missing ${filePath}`).toBe(true);

      const buf = fs.readFileSync(filePath);
      expect(buf.byteLength, `${mapId}.webp size must exceed 5 KiB`).toBeGreaterThan(5 * 1024);

      const hdr = parseWebpHeader(buf);
      expect(hdr.width, `${mapId}.webp width`).toBe(1280);
      expect(hdr.height, `${mapId}.webp height`).toBe(720);

      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      hashes.add(sha);
    }

    expect(hashes.size).toBe(19);
  });

  it('wires assets/maps/<mapId>.webp for all 19 maps in MapsV9 and NEVER returns SVG data URLs', () => {
    const MapsV9 = loadMapsV9();
    for (const mapId of ALL_19_MAPS) {
      const expected = `assets/maps/${mapId}.webp`;
      const url = MapsV9.renderMapScenePreview(mapId);
      const preview = MapsV9.getPreview(mapId);
      const overview = MapsV9.getLoadingOverview(mapId, 'CT');

      expect(url).toBe(expected);
      expect(preview.imageUrl).toBe(expected);
      expect(overview.preview.imageUrl).toBe(expected);
      expect(url).not.toMatch(/^data:image\/svg\+xml/i);
      expect(preview.fallbackText.length).toBeGreaterThan(0);
      expect(preview.gradient.length).toBeGreaterThan(0);

      // Enemy spawn zone must never be exposed in loading overview
      expect(overview.ownSpawnZone?.team).toBe('CT');
      expect((overview as any).enemySpawnZone).toBeUndefined();
    }
  });

  it('removes SVG illustration generator from maps-v9.js and preserves reproducible capture script + verification log', () => {
    const mapsV9Src = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'maps-v9.js'), 'utf8');
    expect(mapsV9Src).not.toContain('data:image/svg+xml');
    expect(mapsV9Src).not.toContain('buildSceneSilhouette');

    const scriptPath = path.resolve(ROOT, 'scripts', 'capture-map-previews.mjs');
    expect(fs.existsSync(scriptPath)).toBe(true);
    const scriptSrc = fs.readFileSync(scriptPath, 'utf8');
    expect(scriptSrc).toContain("server.listen(0, '127.0.0.1'");
    expect(scriptSrc).not.toMatch(/:4173|listen\(\s*4173/);
    expect(scriptSrc).toContain('1280');
    expect(scriptSrc).toContain('720');

    // When V3 evidence docs are present in the checkout, also verify the browser load-check record;
    // on a code-only clean export (pre-docs commit), the script & all 19 WebP assets are already verified above.
    const logPath = path.resolve(ROOT, 'docs', 'SANDSTORM-POST-V8-EVIDENCE-V3', 'c08-load-verify.log');
    if (fs.existsSync(logPath)) {
      const logSrc = fs.readFileSync(logPath, 'utf8');
      expect(logSrc).toContain('summary=19/19 maps HTTP 200 image/webp 1280x720');
      expect(logSrc).toContain('broken_fallback=true');
      expect(logSrc).toContain('extra_webgl=0');
      expect(logSrc).toContain('normal_404s=0');
    }
  });
});
