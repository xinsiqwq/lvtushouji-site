import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import { extractJpegExif } from '../../shared/exif-jpeg';
import { CLOUD_MEDIA_LIMITS, SUPPORTED_FORMATS } from '../../shared/media-formats';
import {
  DEFAULT_SITE_SETTINGS,
  type ExifSummary,
  type Journey,
  type Library,
  type Media,
  type SiteSettings,
  type Stop,
} from '../../shared/types';
import { coordinates, date, id, object, text } from '../../shared/validators';
import { buildSyncJourneyMediaStatements } from '../db/schema';
import { hmacHex, requireCloudAdmin, timingSafeEqualText } from '../middleware/security';
import type { AppBindings, AppVariables } from '../types';

function getEdgeCache(): Cache | null {
  try {
    const maybe = (caches as unknown as { default?: Cache }).default;
    return maybe && typeof maybe.match === 'function' ? maybe : null;
  } catch {
    return null;
  }
}

function scheduleBg(
  c: { executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void } },
  promise: Promise<unknown>,
): void {
  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(promise.catch(() => {}));
      return;
    }
  } catch {
    /* Direct app.fetch() in tests without ExecutionContext */
  }
  void promise.catch(() => {});
}

export const atlasRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{12,48}$/;

type MediaRow = {
  id: string;
  data: string;
  original: string;
  thumbnail: string;
  preview: string;
  hash: string | null;
};

const TIANDITU_LAYERS = new Set(['vec_w', 'cva_w', 'img_w', 'cia_w', 'ter_w', 'cta_w']);

type GeocodePlaceResult = {
  name: string;
  region: string;
  lat: number;
  lng: number;
  source: 'tianditu' | 'offline';
};

function cleanShortText(value: unknown, maxLen = 120): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

function parseTiandituNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTiandituLonLat(raw: unknown): { lat: number; lng: number } | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(/[,\s]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const lng = parseTiandituNumber(parts[0]);
  const lat = parseTiandituNumber(parts[1]);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function joinUniqueParts(parts: readonly string[], sep = ' · '): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.join(sep);
}

function parseSiteSettings(data?: string): SiteSettings {
  if (!data) return { ...DEFAULT_SITE_SETTINGS };
  try {
    const parsed = JSON.parse(data) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_SITE_SETTINGS };
    }
    return { ...DEFAULT_SITE_SETTINGS, ...(parsed as Partial<SiteSettings>) };
  } catch {
    return { ...DEFAULT_SITE_SETTINGS };
  }
}

async function matchesShareToken(journey: Journey, shareParam: string): Promise<boolean> {
  if (!shareParam || journey.visibility !== 'private') return false;
  if (typeof journey.shareToken !== 'string' || !SHARE_TOKEN_RE.test(journey.shareToken)) {
    return false;
  }
  return timingSafeEqualText(journey.shareToken, shareParam);
}

function isMediaInHomeShowcase(settings: SiteSettings, mediaId: string): boolean {
  if (!Array.isArray(settings.homeShowcase)) return false;
  const prefix = `/api/files/${mediaId}`;
  return settings.homeShowcase.some(
    (frame) =>
      frame &&
      typeof frame === 'object' &&
      (frame.mediaId === mediaId ||
        frame.src === prefix ||
        (typeof frame.src === 'string' && frame.src.startsWith(`${prefix}?`))),
  );
}

function sniffImageKind(bytes: Uint8Array, ext: string): { mime: string; kind: Media['kind']; ext: string } | null {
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
    bytes[3] === 0x47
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

function parseImageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } {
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

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseExifInput(raw: unknown): ExifSummary | undefined {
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

function parseSingleByteRange(
  header: string | null | undefined,
  total: number,
): { start: number; end: number } | 'none' | 'invalid' {
  if (!header) return 'none';
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || total <= 0) return 'invalid';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : total - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total) {
      return 'invalid';
    }
    end = Math.min(end, total - 1);
  }
  return { start, end };
}

function isSafeDerivativeKey(key: string): boolean {
  return /(?:^|\/)(?:thumb|preview|stripped)[^/]*\.(?:webp|jpg|jpeg|png)$/i.test(key);
}

/**
 * Lossless server-side JPEG privacy stripper for fallback derivatives when a JPEG
 * is uploaded without client-rendered WebP derivatives.
 * Removes APP1 (EXIF/GPS/XMP), APP13 (IPTC), COM comments, non-ICC APP2 (MPF),
 * and any trailing payload appended after the primary image EOI (Gain Map / Live Photo).
 */
function stripJpegMetadataServer(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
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

function buildBumpLibraryVersionStatement(db: D1Database): D1PreparedStatement {
  const nextVer = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  return db
    .prepare(
      "INSERT INTO admin_settings (key, data) VALUES ('__library_version__', ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
    )
    .bind(nextVer);
}

function contentTypeForKey(key: string, fallbackMime: string): string {
  if (key.endsWith('.webp')) return 'image/webp';
  if (key.endsWith('.jpg') || key.endsWith('.jpeg')) return 'image/jpeg';
  if (key.endsWith('.png')) return 'image/png';
  return fallbackMime || 'application/octet-stream';
}

atlasRoutes.get('/api/library', async (c) => {
  const costEnv = c.get('costEnv');
  const db = costEnv.DB;
  const ctx = c.get('cloudCtx');

  const rawShare = !ctx.authenticated ? c.req.query('share')?.trim() || '' : '';
  const shareParam = SHARE_TOKEN_RE.test(rawShare) ? rawShare : '';
  const scopeTag = ctx.authenticated
    ? 'owner'
    : shareParam
      ? `share:${await hmacHex(costEnv.SESSION_SECRET, `lib-etag-share:${shareParam}`)}`
      : 'visitor';

  // Lightweight fingerprint check (4 tiny 1-row reads, zero full table scan / JSON parse)
  // so ETag 304 hits skip loading and parsing all journey & media blobs.
  const [verRes, jMetaRes, mMetaRes, settingsRes] = await db.batch([
    db.prepare("SELECT data FROM admin_settings WHERE key='__library_version__'"),
    db.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(data)), 0) AS bytes, COALESCE(MAX(rowid), 0) AS max_id FROM journeys',
    ),
    db.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(data)), 0) AS bytes, COALESCE(MAX(rowid), 0) AS max_id FROM media',
    ),
    db.prepare("SELECT data FROM admin_settings WHERE key='site'"),
  ]);

  const verRow = (verRes?.results?.[0] as { data?: string } | undefined) ?? null;
  const jMeta = (jMetaRes?.results?.[0] as
    | { cnt?: number; bytes?: number; max_id?: number }
    | undefined) ?? { cnt: 0, bytes: 0, max_id: 0 };
  const mMeta = (mMetaRes?.results?.[0] as
    | { cnt?: number; bytes?: number; max_id?: number }
    | undefined) ?? { cnt: 0, bytes: 0, max_id: 0 };
  const settingsRow = (settingsRes?.results?.[0] as { data?: string } | undefined) ?? null;

  const fingerprintInput = JSON.stringify([
    'lib-v2',
    scopeTag,
    verRow?.data ?? '',
    Number(jMeta.cnt ?? 0),
    Number(jMeta.bytes ?? 0),
    Number(jMeta.max_id ?? 0),
    Number(mMeta.cnt ?? 0),
    Number(mMeta.bytes ?? 0),
    Number(mMeta.max_id ?? 0),
    settingsRow?.data ?? '',
  ]);
  const etagDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fingerprintInput));
  const etag = `"${Array.from(new Uint8Array(etagDigest), (b) => b.toString(16).padStart(2, '0')).join('')}"`;

  const ifNoneMatch = c.req.header('if-none-match') || '';
  const unchanged =
    ifNoneMatch.length > 0 &&
    ifNoneMatch
      .split(',')
      .some((value) => value.trim() === '*' || value.trim().replace(/^W\//, '') === etag);

  if (unchanged) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        Vary: 'Cookie',
        'Cache-Control': 'private, no-cache',
      },
    });
  }

  let journeys: Journey[];
  let media: Media[];

  if (ctx.authenticated) {
    const [journeyRows, mediaRows] = await Promise.all([
      db.prepare('SELECT data FROM journeys ORDER BY rowid DESC').all<{ data: string }>(),
      db.prepare('SELECT data FROM media ORDER BY rowid DESC').all<{ data: string }>(),
    ]);
    journeys = journeyRows.results.map((r) => JSON.parse(r.data) as Journey);
    media = mediaRows.results.map((r) => JSON.parse(r.data) as Media);
  } else {
    // Only fetch public journeys unless a share token was provided
    const journeyQuery = shareParam
      ? db.prepare('SELECT data FROM journeys ORDER BY rowid DESC')
      : db.prepare(
          "SELECT data FROM journeys WHERE json_extract(data, '$.visibility') = 'public' ORDER BY rowid DESC",
        );
    const journeyRows = await journeyQuery.all<{ data: string }>();
    const candidateJourneys = journeyRows.results.map((r) => JSON.parse(r.data) as Journey);

    const visibleJourneys: Journey[] = [];
    for (const journey of candidateJourneys) {
      if (journey.visibility === 'public' || (await matchesShareToken(journey, shareParam))) {
        visibleJourneys.push(journey);
      }
    }

    const visibleMediaIds = new Set<string>();
    for (const journey of visibleJourneys) {
      if (journey.coverId) visibleMediaIds.add(journey.coverId);
      for (const stop of journey.stops) {
        for (const mediaId of stop.mediaIds) {
          visibleMediaIds.add(mediaId);
        }
      }
    }
    journeys = visibleJourneys.map(({ shareToken: _hidden, ...safeJourney }) => safeJourney);

    if (visibleMediaIds.size === 0) {
      media = [];
    } else if (visibleMediaIds.size <= 90) {
      const idList = [...visibleMediaIds];
      const placeholders = idList.map(() => '?').join(',');
      const mediaRows = await db
        .prepare(`SELECT data FROM media WHERE id IN (${placeholders}) ORDER BY rowid DESC`)
        .bind(...idList)
        .all<{ data: string }>();
      media = mediaRows.results.map((r) => JSON.parse(r.data) as Media);
    } else {
      const mediaRows = await db
        .prepare('SELECT id, data FROM media ORDER BY rowid DESC')
        .all<{ id: string; data: string }>();
      media = mediaRows.results
        .filter((r) => visibleMediaIds.has(r.id))
        .map((r) => JSON.parse(r.data) as Media);
    }
  }

  journeys.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const settings = parseSiteSettings(settingsRow?.data);

  const library: Library = {
    journeys,
    media,
    settings,
    access: {
      protected: true,
      role: ctx.authenticated ? 'owner' : 'visitor',
    },
  };

  const body = JSON.stringify(library);

  return new Response(body, {
    status: 200,
    headers: {
      ETag: etag,
      Vary: 'Cookie',
      'Cache-Control': 'private, no-cache',
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
});

atlasRoutes.get('/api/atlas/config', (c) => {
  const hasBrowserKey = Boolean(c.env.TIANDITU_BROWSER_KEY?.trim());
  const hasServerKey = Boolean(c.env.TIANDITU_KEY?.trim());
  return c.json({
    tiandituConfigured: hasBrowserKey || hasServerKey,
    tiandituMode: hasBrowserKey ? 'browser' : hasServerKey ? 'proxy' : 'none',
  });
});

atlasRoutes.get('/api/atlas/browser-token', (c) => {
  const browserKey = c.env.TIANDITU_BROWSER_KEY?.trim();
  if (!browserKey) {
    return c.json({ error: '未配置前端天地图密钥' }, 404);
  }
  return c.json(
    { token: browserKey },
    200,
    { 'Cache-Control': 'private, max-age=300' },
  );
});

atlasRoutes.get('/api/atlas/tiles/:layer/:z/:y/:x', async (c) => {
  const layer = c.req.param('layer');
  const zRaw = c.req.param('z');
  const yRaw = c.req.param('y');
  const xRaw = c.req.param('x');

  if (!TIANDITU_LAYERS.has(layer)) {
    throw new ApiError('不支持的地图图层', 400);
  }
  if (!/^\d+$/.test(zRaw) || !/^\d+$/.test(yRaw) || !/^\d+$/.test(xRaw)) {
    throw new ApiError('无效的瓦片坐标', 400);
  }
  const z = Number(zRaw);
  const y = Number(yRaw);
  const x = Number(xRaw);
  const maxCoord = 2 ** z;
  if (z < 0 || z > 18 || x < 0 || y < 0 || x >= maxCoord || y >= maxCoord) {
    throw new ApiError('瓦片坐标超出范围', 400);
  }

  const key = c.env.TIANDITU_KEY?.trim();
  if (!key) {
    return c.json({ error: '未配置天地图密钥' }, 503);
  }

  const edgeCache = getEdgeCache();
  const origin = new URL(c.req.url).origin;
  const cacheKey = new Request(`${origin}/api/atlas/tiles/${layer}/${z}/${y}/${x}`, {
    method: 'GET',
  });
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const tileMatrixSet = 'w';
  const hostIdx = (z + x + y) % 8;
  const upstreamUrl = `https://t${hostIdx}.tianditu.gov.cn/${layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer.slice(0, 3)}&STYLE=default&TILEMATRIXSET=${tileMatrixSet}&FORMAT=tiles&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&tk=${encodeURIComponent(key)}`;

  try {
    const res = await fetch(upstreamUrl, {
      signal: AbortSignal.timeout(6000),
      headers: { Accept: 'image/*' },
    });
    if (!res.ok) {
      return c.json({ error: '地图瓦片服务暂不可用' }, 502);
    }
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) {
      return c.json({ error: '地图瓦片响应格式无效' }, 502);
    }
    const body = await res.arrayBuffer();
    const response = new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
    if (edgeCache) {
      scheduleBg(c, edgeCache.put(cacheKey, response.clone()));
    }
    return response;
  } catch {
    return c.json({ error: '地图瓦片请求超时' }, 504);
  }
});

atlasRoutes.get('/api/atlas/geocode', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const q = (c.req.query('q') || '').trim();
  if (!q) {
    return c.json({ results: [] as GeocodePlaceResult[], provider: 'offline' as const });
  }
  if (q.length > 80) {
    throw new ApiError('搜索关键词不能超过 80 个字符', 400);
  }

  const key = c.env.TIANDITU_KEY?.trim() || c.env.TIANDITU_BROWSER_KEY?.trim() || '';
  if (!key) {
    return c.json({ results: [] as GeocodePlaceResult[], provider: 'offline' as const });
  }

  const results: GeocodePlaceResult[] = [];
  const seenKeys = new Set<string>();
  const pushResult = (candidate: GeocodePlaceResult) => {
    if (results.length >= 8) return;
    const dedupeKey = `${candidate.name.toLowerCase()}|${candidate.lat.toFixed(3)}|${candidate.lng.toFixed(3)}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    results.push(candidate);
  };

  let upstreamSucceeded = false;

  try {
    const postStr = JSON.stringify({
      keyWord: q,
      level: 12,
      mapBound: '-180,-90,180,90',
      queryType: 1,
      start: 0,
      count: 8,
    });
    const searchUrl = `https://api.tianditu.gov.cn/v2/search?postStr=${encodeURIComponent(postStr)}&type=query&tk=${encodeURIComponent(key)}`;
    const res = await fetch(searchUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        upstreamSucceeded = true;

        const area = payload.area as Record<string, unknown> | undefined;
        if (area && typeof area === 'object') {
          const coords = parseTiandituLonLat(area.lonlat);
          const name = cleanShortText(area.name);
          if (coords && name) {
            pushResult({
              name,
              region: cleanShortText(area.adminCode ? '' : area.address),
              lat: coords.lat,
              lng: coords.lng,
              source: 'tianditu',
            });
          }
        }

        const pois = Array.isArray(payload.pois) ? payload.pois : [];
        for (const rawPoi of pois) {
          if (!rawPoi || typeof rawPoi !== 'object') continue;
          const poi = rawPoi as Record<string, unknown>;
          const coords = parseTiandituLonLat(poi.lonlat);
          const name = cleanShortText(poi.name);
          if (!coords || !name) continue;
          const region = joinUniqueParts([
            cleanShortText(poi.province),
            cleanShortText(poi.city),
            cleanShortText(poi.county),
            cleanShortText(poi.address),
          ]);
          pushResult({
            name,
            region,
            lat: coords.lat,
            lng: coords.lng,
            source: 'tianditu',
          });
        }
      }
    }
  } catch {
    /* Fall through to geocoder fallback or offline response. */
  }

  if (results.length === 0) {
    try {
      const ds = JSON.stringify({ keyWord: q });
      const fallbackUrl = `https://api.tianditu.gov.cn/geocoder?ds=${encodeURIComponent(ds)}&tk=${encodeURIComponent(key)}`;
      const res = await fetch(fallbackUrl, {
        signal: AbortSignal.timeout(4000),
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          upstreamSucceeded = true;
          const loc = payload.location as Record<string, unknown> | undefined;
          if (loc && typeof loc === 'object') {
            const lat = parseTiandituNumber(loc.lat);
            const lng = parseTiandituNumber(loc.lon ?? loc.lng);
            if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
              pushResult({
                name: cleanShortText(loc.keyWord) || q,
                region: cleanShortText(loc.level),
                lat: Number(lat.toFixed(6)),
                lng: Number(lng.toFixed(6)),
                source: 'tianditu',
              });
            }
          }
        }
      }
    } catch {
      /* Gracefully degrade to offline fallback below. */
    }
  }

  if (!upstreamSucceeded && results.length === 0) {
    return c.json({ results: [] as GeocodePlaceResult[], provider: 'offline' as const });
  }

  return c.json({ results, provider: 'tianditu' as const });
});

atlasRoutes.get('/api/atlas/regeo', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const rawLat = c.req.query('lat');
  const rawLng = c.req.query('lng');
  if (
    rawLat === undefined ||
    rawLng === undefined ||
    rawLat.trim() === '' ||
    rawLng.trim() === ''
  ) {
    throw new ApiError('请提供有效的经纬度坐标', 400);
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new ApiError('经纬度超出有效范围', 400);
  }

  const key = c.env.TIANDITU_KEY?.trim() || c.env.TIANDITU_BROWSER_KEY?.trim() || '';
  if (!key) {
    return c.json({
      name: null,
      region: null,
      address: null,
      provider: 'offline' as const,
    });
  }

  try {
    const postStr = JSON.stringify({ lon: lng, lat, ver: 1 });
    const regeoUrl = `https://api.tianditu.gov.cn/geocoder?postStr=${encodeURIComponent(postStr)}&type=geocode&tk=${encodeURIComponent(key)}`;
    const res = await fetch(regeoUrl, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return c.json({ name: null, region: null, address: null, provider: 'offline' as const });
    }
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return c.json({ name: null, region: null, address: null, provider: 'offline' as const });
    }

    const resultObj =
      payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result)
        ? (payload.result as Record<string, unknown>)
        : null;
    const comp =
      resultObj?.addressComponent &&
      typeof resultObj.addressComponent === 'object' &&
      !Array.isArray(resultObj.addressComponent)
        ? (resultObj.addressComponent as Record<string, unknown>)
        : null;

    if (!comp) {
      return c.json({ name: null, region: null, address: null, provider: 'tianditu' as const });
    }

    const poi = cleanShortText(comp.poi);
    const compAddress = cleanShortText(comp.address, 200);
    const city = cleanShortText(comp.city);
    const province = cleanShortText(comp.province);
    const county = cleanShortText(comp.county);
    const nation = cleanShortText(comp.nation);
    const town = cleanShortText(comp.town);
    const road = cleanShortText(comp.road);
    const formattedAddress = cleanShortText(resultObj?.formatted_address, 200);

    const name = poi || county || city || town || province || null;
    const regionStr = joinUniqueParts(
      nation && nation !== '中国' ? [nation, province, city, county] : [province, city, county],
    );
    const region = regionStr || null;
    const address = formattedAddress || compAddress || road || null;

    return c.json({
      name,
      region,
      address,
      provider: 'tianditu' as const,
    });
  } catch {
    return c.json({ name: null, region: null, address: null, provider: 'offline' as const });
  }
});

atlasRoutes.on(['GET', 'HEAD'], '/api/files/:mediaId', async (c) => {
  const mediaId = id(c.req.param('mediaId'));
  const variantRaw = c.req.query('variant') || 'preview';
  if (!['thumbnail', 'preview', 'original'].includes(variantRaw)) {
    throw new ApiError('无效的媒体规格参数', 400);
  }
  const variant = variantRaw as 'thumbnail' | 'preview' | 'original';
  const download = c.req.query('download') === '1';

  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  // F2.7 privacy boundary: raw original media (containing unstripped EXIF/GPS/serials) is admin-only
  if (variant === 'original' && !ctx.authenticated) {
    throw new ApiError('影像不存在', 404);
  }

  const row = await costEnv.DB.prepare('SELECT * FROM media WHERE id=?').bind(mediaId).first<MediaRow>();
  if (!row) {
    throw new ApiError('影像不存在', 404);
  }

  let publiclyVisible = false;
  if (!ctx.authenticated) {
    const rawShare = c.req.query('share')?.trim() || '';
    const shareParam = SHARE_TOKEN_RE.test(rawShare) ? rawShare : '';
    const filePrefix = `/api/files/${mediaId}`;

    const [indexedJourneysRes, indexPresentRes, settingsRes, projectCoverRes] = await costEnv.DB.batch([
      costEnv.DB.prepare(
        `SELECT j.data FROM journey_media jm
         JOIN journeys j ON j.id = jm.journey_id
         WHERE jm.media_id = ?`,
      ).bind(mediaId),
      costEnv.DB.prepare('SELECT 1 AS has_idx FROM journey_media LIMIT 1'),
      costEnv.DB.prepare("SELECT data FROM admin_settings WHERE key='site'"),
      costEnv.DB.prepare(
        `SELECT 1 AS matched FROM projects
         WHERE json_extract(data, '$.status') = 'published'
           AND (json_extract(data, '$.coverUrl') = ? OR json_extract(data, '$.coverUrl') LIKE ?)
         LIMIT 1`,
      ).bind(filePrefix, `${filePrefix}?%`),
    ]);

    const settingsRow = (settingsRes?.results?.[0] as { data?: string } | undefined) ?? null;
    const settings = parseSiteSettings(settingsRow?.data);

    let visible = isMediaInHomeShowcase(settings, mediaId);
    if (visible) {
      publiclyVisible = true;
    }

    if (!visible && (projectCoverRes?.results?.length ?? 0) > 0) {
      visible = true;
      publiclyVisible = true;
    }

    if (!visible) {
      let candidateJourneys = ((indexedJourneysRes?.results ?? []) as Array<{ data: string }>).map(
        (r) => JSON.parse(r.data) as Journey,
      );
      const hasIndexRows = (indexPresentRes?.results?.length ?? 0) > 0;
      if (candidateJourneys.length === 0 && !hasIndexRows) {
        // Fallback only when journey_media has not yet been populated (e.g. direct SQL test seeding)
        const allRes = await costEnv.DB.prepare('SELECT data FROM journeys').all<{ data: string }>();
        candidateJourneys = allRes.results
          .map((r) => JSON.parse(r.data) as Journey)
          .filter(
            (j) => j.coverId === mediaId || j.stops.some((s) => s.mediaIds.includes(mediaId)),
          );
      }

      for (const journey of candidateJourneys) {
        if (journey.visibility === 'public') {
          visible = true;
          publiclyVisible = true;
          break;
        }
        if (await matchesShareToken(journey, shareParam)) {
          visible = true;
          break;
        }
      }
    }

    if (!visible) {
      throw new ApiError('影像不存在', 404);
    }
  }

  const mediaRecord = JSON.parse(row.data) as Media;
  const key =
    variant === 'thumbnail' ? row.thumbnail : variant === 'original' ? row.original : row.preview;
  const contentType = contentTypeForKey(key, mediaRecord.mime);

  // S08 / F2.7 privacy boundary: NEVER serve raw unstripped original image bytes to non-admins,
  // even when thumbnail/preview falls back to row.original.
  // For legacy/fallback JPEGs where thumbnail/preview still points to original.jpg, strip EXIF/GPS/XMP/IPTC/MPF/trailing
  // payload on the fly (failing closed with 404 if stripping fails or for non-JPEG raw originals).
  const isImageMedia = mediaRecord.kind === 'image' || contentType.startsWith('image/');
  const needsOnTheFlyJpegStrip =
    !ctx.authenticated && isImageMedia && key === row.original && !isSafeDerivativeKey(key);
  if (needsOnTheFlyJpegStrip && contentType !== 'image/jpeg') {
    throw new ApiError('影像不存在', 404);
  }

  const isPdf = contentType === 'application/pdf';
  const isPubliclyCacheable =
    publiclyVisible && !ctx.authenticated && !download && !isPdf && variant !== 'original';

  const rangeHeader = c.req.header('range');
  const edgeCache = isPubliclyCacheable && !rangeHeader && c.req.method === 'GET' ? getEdgeCache() : null;
  const cacheVariantTag = needsOnTheFlyJpegStrip ? 'stripped-jpeg' : 'raw';
  const cacheKey = edgeCache
    ? new Request(
        `${new URL(c.req.url).origin}/__media_cache/${cacheVariantTag}/${encodeURIComponent(key)}/${encodeURIComponent(row.hash || mediaId)}`,
        { method: 'GET' },
      )
    : null;

  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const headers = new Headers({
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': isPubliclyCacheable ? 'public, max-age=31536000, immutable' : 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  if (isPdf) {
    const safePdfName = `${mediaRecord.name.replace(/["\r\n]/g, '_')}`;
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safePdfName)}`);
    headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
    headers.set('Cache-Control', 'no-store');
  } else if (download) {
    const ext = key.endsWith('.webp') ? '.webp' : '';
    const safeName = `${mediaRecord.name.replace(/["\r\n]/g, '_')}${ext && !mediaRecord.name.endsWith(ext) ? ext : ''}`;
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`);
  }

  if (needsOnTheFlyJpegStrip) {
    const obj = await costEnv.MEDIA.get(key);
    if (!obj) {
      throw new ApiError('媒体文件不存在', 404);
    }
    const rawBytes = new Uint8Array(await obj.arrayBuffer());
    const strippedBytes = stripJpegMetadataServer(rawBytes);
    if (!strippedBytes) {
      throw new ApiError('影像不存在', 404);
    }

    const parsedRange = parseSingleByteRange(rangeHeader, strippedBytes.byteLength);
    if (parsedRange === 'invalid') {
      headers.set('Content-Range', `bytes */${strippedBytes.byteLength}`);
      return new Response(null, { status: 416, headers });
    }

    if (c.req.method === 'HEAD') {
      if (parsedRange === 'none') {
        headers.set('Content-Length', String(strippedBytes.byteLength));
        return new Response(null, { status: 200, headers });
      }
      const len = parsedRange.end - parsedRange.start + 1;
      headers.set('Content-Length', String(len));
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${strippedBytes.byteLength}`);
      return new Response(null, { status: 206, headers });
    }

    if (parsedRange !== 'none') {
      const slice = strippedBytes.slice(parsedRange.start, parsedRange.end + 1);
      headers.set('Content-Length', String(slice.byteLength));
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${strippedBytes.byteLength}`);
      return new Response(slice, { status: 206, headers });
    }

    headers.set('Content-Length', String(strippedBytes.byteLength));
    const response = new Response(strippedBytes, { status: 200, headers });
    if (edgeCache && cacheKey) {
      scheduleBg(c, edgeCache.put(cacheKey, response.clone()));
    }
    return response;
  }

  // Fast path: non-HEAD & non-Range GET executes a single R2 GET (saves 50% R2 Class B operations)
  if (c.req.method === 'GET' && !rangeHeader) {
    const obj = await costEnv.MEDIA.get(key);
    if (!obj) throw new ApiError('媒体文件不存在', 404);
    headers.set('Content-Length', String(obj.size));
    const response = new Response(obj.body, { status: 200, headers });
    if (edgeCache && cacheKey) {
      scheduleBg(c, edgeCache.put(cacheKey, response.clone()));
    }
    return response;
  }

  const head = await costEnv.MEDIA.head(key);
  if (!head) {
    throw new ApiError('媒体文件不存在', 404);
  }

  const parsedRange = parseSingleByteRange(rangeHeader, head.size);
  if (parsedRange === 'invalid') {
    headers.set('Content-Range', `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }

  if (c.req.method === 'HEAD') {
    if (parsedRange === 'none') {
      headers.set('Content-Length', String(head.size));
      return new Response(null, { status: 200, headers });
    }
    const len = parsedRange.end - parsedRange.start + 1;
    headers.set('Content-Length', String(len));
    headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`);
    return new Response(null, { status: 206, headers });
  }

  if (parsedRange !== 'none') {
    const len = parsedRange.end - parsedRange.start + 1;
    const obj = await costEnv.MEDIA.get(key, {
      range: { offset: parsedRange.start, length: len },
    });
    if (!obj) throw new ApiError('媒体文件不存在', 404);
    headers.set('Content-Length', String(len));
    headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`);
    return new Response(obj.body, { status: 206, headers });
  }

  const obj = await costEnv.MEDIA.get(key);
  if (!obj) throw new ApiError('媒体文件不存在', 404);
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
});

atlasRoutes.post('/api/media', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');

  const contentType = c.req.header('content-type') || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new ApiError('媒体上传必须使用 multipart/form-data', 415);
  }

  const form = await c.req.formData();
  const entries = form.getAll('files').filter((item): item is File => item instanceof File);
  if (entries.length === 0) {
    throw new ApiError('请选择至少一个要上传的文件', 400);
  }
  if (entries.length > 20) {
    throw new ApiError('单次最多上传 20 个文件', 400);
  }

  // Support per-file derivatives on both single-file and multi-file uploads:
  // - Single file: `thumbnail`/`preview`, `thumbnails`/`previews`, or `thumbnail_0`/`preview_0`
  // - Multi-file: `thumbnails`/`previews` (same count as `files`), `thumbnail`/`preview` (same count),
  //   or indexed `thumbnail_0..N` / `preview_0..N`
  const resolveDerivativeFiles = (singularKey: 'thumbnail' | 'preview', pluralKey: 'thumbnails' | 'previews'): Array<File | null> => {
    const label = singularKey === 'thumbnail' ? '缩略图' : '预览图';
    const indexed = entries.map((_, idx) => {
      const item = form.get(`${singularKey}_${idx}`);
      return item instanceof File && item.size > 0 ? item : null;
    });
    const hasIndexed = indexed.some(Boolean);
    const pluralList = form.getAll(pluralKey).filter((item): item is File => item instanceof File);
    const singularList = form.getAll(singularKey).filter((item): item is File => item instanceof File);

    if (hasIndexed) {
      return indexed;
    }
    if (pluralList.length > 0) {
      if (pluralList.length !== entries.length) {
        throw new ApiError(`批量上传时 ${pluralKey}（${label}）数量必须与主文件数量一致`, 400);
      }
      return pluralList.map((f) => (f.size > 0 ? f : null));
    }
    if (singularList.length > 0) {
      if (entries.length > 1 && singularList.length !== entries.length) {
        throw new ApiError(`批量上传时 ${singularKey}（${label}）数量必须与主文件数量一致`, 400);
      }
      return entries.map((_, idx) => {
        const f = singularList[idx];
        return f && f.size > 0 ? f : null;
      });
    }
    return entries.map(() => null);
  };

  const thumbFiles = resolveDerivativeFiles('thumbnail', 'thumbnails');
  const previewFiles = resolveDerivativeFiles('preview', 'previews');

  const rawLat = form.get('lat');
  const rawLng = form.get('lng');
  let coords: { lat: number | null; lng: number | null } = { lat: null, lng: null };
  if (
    typeof rawLat === 'string' &&
    rawLat.trim() !== '' &&
    typeof rawLng === 'string' &&
    rawLng.trim() !== ''
  ) {
    coords = coordinates(Number(rawLat), Number(rawLng), false);
  } else if (
    (typeof rawLat === 'string' && rawLat.trim() !== '') ||
    (typeof rawLng === 'string' && rawLng.trim() !== '')
  ) {
    throw new ApiError('经纬度必须成对填写', 400);
  }

  const rawTakenAt = form.get('takenAt');
  const takenAt =
    typeof rawTakenAt === 'string' && rawTakenAt.trim() !== ''
      ? date(rawTakenAt.trim(), '拍摄时间', false)
      : null;

  const rawCaption = form.get('caption');
  const caption =
    typeof rawCaption === 'string' ? text(rawCaption, '影像说明', 2000, false) : '';

  const confirmedParam = form.get('confirmed');
  const explicitConfirmed = confirmedParam === 'true' || confirmedParam === '1';

  const parsedExif = parseExifInput(form.get('exif'));
  const rawWidth = Number(form.get('width'));
  const rawHeight = Number(form.get('height'));

  // S08: Phase 1 — Validate ALL files, filenames, and derivatives BEFORE calling any MEDIA.put()
  // so invalid requests (400/413/415) never leak orphan objects into R2.
  type PreparedMediaUpload = {
    bytes: Uint8Array;
    detected: { mime: string; kind: Media['kind']; ext: string };
    safeName: string;
    hash: string;
    thumbBytes: Uint8Array | null;
    prevBytes: Uint8Array | null;
    strippedJpegBytes: Uint8Array | null;
    width: number;
    height: number;
    effectiveTakenAt: string | null;
    effectiveLat: number | null;
    effectiveLng: number | null;
    effectiveConfirmed: boolean;
    effectiveExif: ExifSummary | undefined;
  };

  const prepared: PreparedMediaUpload[] = [];

  for (let idx = 0; idx < entries.length; idx += 1) {
    const file = entries[idx]!;
    const thumbFile = thumbFiles[idx] ?? null;
    const previewFile = previewFiles[idx] ?? null;

    if (file.size <= 0) {
      throw new ApiError('上传文件不能为空', 400);
    }
    if (file.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
      throw new ApiError('文件大小超过 16 MiB 单文件限制', 413);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength <= 0) {
      throw new ApiError('上传文件不能为空', 400);
    }
    if (bytes.byteLength > CLOUD_MEDIA_LIMITS.maxFileBytes) {
      throw new ApiError('文件大小超过 16 MiB 单文件限制', 413);
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const detected = sniffImageKind(bytes, ext);
    if (!detected) {
      throw new ApiError('文件格式或内容签名不受支持', 415);
    }

    const safeName = text(file.name || `upload.${detected.ext}`, '文件名', 160, true);

    let thumbBytes: Uint8Array | null = null;
    if (thumbFile && thumbFile.size > 0) {
      if (thumbFile.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('缩略图大小超过 16 MiB 限制', 413);
      }
      const candidateBytes = new Uint8Array(await thumbFile.arrayBuffer());
      if (candidateBytes.byteLength > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('缩略图大小超过 16 MiB 限制', 413);
      }
      const thumbKind = sniffImageKind(candidateBytes, 'webp');
      if (!thumbKind || thumbKind.mime !== 'image/webp') {
        throw new ApiError('缩略图必须为有效的 WebP 格式', 415);
      }
      thumbBytes = candidateBytes;
    }

    let prevBytes: Uint8Array | null = null;
    if (previewFile && previewFile.size > 0) {
      if (previewFile.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('预览图大小超过 16 MiB 限制', 413);
      }
      const candidateBytes = new Uint8Array(await previewFile.arrayBuffer());
      if (candidateBytes.byteLength > CLOUD_MEDIA_LIMITS.maxFileBytes) {
        throw new ApiError('预览图大小超过 16 MiB 限制', 413);
      }
      const prevKind = sniffImageKind(candidateBytes, 'webp');
      if (!prevKind || prevKind.mime !== 'image/webp') {
        throw new ApiError('预览图必须为有效的 WebP 格式', 415);
      }
      prevBytes = candidateBytes;
    }

    const embedded = detected.mime === 'image/jpeg' ? extractJpegExif(bytes) : {};
    const effectiveTakenAt = takenAt ?? embedded.takenAt ?? null;
    const effectiveLat = coords.lat ?? embedded.lat ?? null;
    const effectiveLng = coords.lng ?? embedded.lng ?? null;
    const effectiveConfirmed =
      effectiveLat !== null &&
      effectiveLng !== null &&
      (confirmedParam === null ? true : explicitConfirmed);
    const effectiveExif = parsedExif ?? embedded.exif;

    const hash = await sha256Hex(bytes);
    const parsedDims = parseImageDimensions(bytes, detected.mime);
    const width =
      entries.length === 1 && Number.isInteger(rawWidth) && rawWidth > 0 && rawWidth <= 20_000
        ? rawWidth
        : parsedDims.width;
    const height =
      entries.length === 1 && Number.isInteger(rawHeight) && rawHeight > 0 && rawHeight <= 20_000
        ? rawHeight
        : parsedDims.height;

    const strippedJpegBytes =
      detected.mime === 'image/jpeg' && (!thumbBytes || !prevBytes)
        ? stripJpegMetadataServer(bytes)
        : null;

    prepared.push({
      bytes,
      detected,
      safeName,
      hash,
      thumbBytes,
      prevBytes,
      strippedJpegBytes,
      width,
      height,
      effectiveTakenAt,
      effectiveLat,
      effectiveLng,
      effectiveConfirmed,
      effectiveExif,
    });
  }

  // Phase 2 — All inputs validated; now persist to R2 and D1 cleanly
  const created: Media[] = [];
  let mutatedAny = false;

  for (const item of prepared) {
    const existing = await costEnv.DB.prepare('SELECT data FROM media WHERE hash=?')
      .bind(item.hash)
      .first<{ data: string }>();
    if (existing) {
      created.push(JSON.parse(existing.data) as Media);
      continue;
    }

    const mediaId = `m_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const originalKey = `atlas/${mediaId}/original.${item.detected.ext}`;
    let thumbnailKey = originalKey;
    let previewKey = originalKey;
    const uploadedKeys: string[] = [];

    try {
      await costEnv.MEDIA.put(originalKey, item.bytes, {
        httpMetadata: { contentType: item.detected.mime },
      });
      uploadedKeys.push(originalKey);

      let strippedKey: string | null = null;
      if (item.strippedJpegBytes) {
        strippedKey = `atlas/${mediaId}/preview-safe.jpg`;
        await costEnv.MEDIA.put(strippedKey, item.strippedJpegBytes, {
          httpMetadata: { contentType: 'image/jpeg' },
        });
        uploadedKeys.push(strippedKey);
      }

      if (item.thumbBytes) {
        thumbnailKey = `atlas/${mediaId}/thumb-600.webp`;
        await costEnv.MEDIA.put(thumbnailKey, item.thumbBytes, {
          httpMetadata: { contentType: 'image/webp' },
        });
        uploadedKeys.push(thumbnailKey);
      } else if (strippedKey) {
        thumbnailKey = strippedKey;
      }

      if (item.prevBytes) {
        previewKey = `atlas/${mediaId}/preview-1600.webp`;
        await costEnv.MEDIA.put(previewKey, item.prevBytes, {
          httpMetadata: { contentType: 'image/webp' },
        });
        uploadedKeys.push(previewKey);
      } else if (strippedKey) {
        previewKey = strippedKey;
      }

      const record: Media = {
        hash: item.hash,
        id: mediaId,
        name: item.safeName,
        url: `/api/files/${mediaId}?variant=preview`,
        thumbnail: `/api/files/${mediaId}?variant=thumbnail`,
        preview: `/api/files/${mediaId}?variant=preview`,
        width: item.width,
        height: item.height,
        kind: item.detected.kind,
        mime: item.detected.mime,
        size: item.bytes.byteLength,
        takenAt: item.effectiveTakenAt,
        lat: item.effectiveLat,
        lng: item.effectiveLng,
        confirmed: item.effectiveConfirmed,
        caption,
        ...(item.effectiveExif ? { exif: item.effectiveExif } : {}),
      };

      await costEnv.DB.batch([
        costEnv.DB.prepare(
          'INSERT INTO media (id, data, original, thumbnail, preview, hash) VALUES (?, ?, ?, ?, ?, ?)',
        ).bind(mediaId, JSON.stringify(record), originalKey, thumbnailKey, previewKey, item.hash),
        buildBumpLibraryVersionStatement(costEnv.DB),
      ]);

      mutatedAny = true;
      created.push(record);
    } catch (err) {
      if (uploadedKeys.length > 0) {
        await costEnv.MEDIA.delete(uploadedKeys).catch(() => {});
      }
      throw err;
    }
  }

  void mutatedAny;
  return c.json({ media: created }, 201);
});

atlasRoutes.patch('/api/media', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
  const rawBody = await c.req.json().catch(() => null);

  const items = Array.isArray(rawBody)
    ? rawBody
    : rawBody && typeof rawBody === 'object' && Array.isArray((rawBody as { updates?: unknown }).updates)
      ? ((rawBody as { updates: unknown[] }).updates)
      : [rawBody];

  if (items.length === 0 || items.length > 100) {
    throw new ApiError('请提供 1～100 条有效媒体更新', 400);
  }

  const updated: Media[] = [];
  for (const rawItem of items) {
    const patch = object(rawItem);
    const mediaId = id(patch.id);
    const row = await costEnv.DB.prepare('SELECT data FROM media WHERE id=?')
      .bind(mediaId)
      .first<{ data: string }>();
    if (!row) {
      throw new ApiError('影像不存在', 404);
    }

    const current = JSON.parse(row.data) as Media;
    const nextLat = patch.lat !== undefined ? patch.lat : current.lat;
    const nextLng = patch.lng !== undefined ? patch.lng : current.lng;
    const coords = coordinates(nextLat, nextLng, true);

    const nextTakenAt =
      patch.takenAt !== undefined ? date(patch.takenAt, '拍摄时间', true) : current.takenAt;
    const nextCaption =
      patch.caption !== undefined ? text(patch.caption, '影像说明', 2000, false) : current.caption;
    const nextConfirmed =
      patch.confirmed !== undefined
        ? Boolean(patch.confirmed) && coords.lat !== null && coords.lng !== null
        : current.confirmed && coords.lat !== null && coords.lng !== null;
    const nextExif = patch.exif !== undefined ? parseExifInput(patch.exif) : current.exif;

    const merged: Media = {
      ...current,
      lat: coords.lat,
      lng: coords.lng,
      takenAt: nextTakenAt,
      caption: nextCaption,
      confirmed: nextConfirmed,
      ...(nextExif ? { exif: nextExif } : {}),
    };

    await costEnv.DB.batch([
      costEnv.DB.prepare('UPDATE media SET data=? WHERE id=?').bind(
        JSON.stringify(merged),
        mediaId,
      ),
      buildBumpLibraryVersionStatement(costEnv.DB),
    ]);
    updated.push(merged);
  }

  if (Array.isArray(rawBody)) {
    return c.json({ media: updated });
  }
  return c.json({ media: updated[0] });
});

atlasRoutes.post('/api/journeys', async (c) => {
  requireCloudAdmin(c.get('cloudCtx'));
  const costEnv = c.get('costEnv');
  const body = object(await c.req.json().catch(() => null));

  const journeyId = body.id !== undefined ? id(body.id) : `journey_${crypto.randomUUID().slice(0, 8)}`;
  const title = text(body.title, '旅程标题', 120, true);
  const subtitle =
    body.subtitle !== undefined ? text(body.subtitle, '旅程副标题', 500, false) : '';
  const startDate = date(body.startDate, '开始日期', false)!;
  const endDate = date(body.endDate, '结束日期', false)!;
  if (startDate.slice(0, 10) > endDate.slice(0, 10)) {
    throw new ApiError('结束日期不能早于开始日期', 400);
  }

  const visibility = body.visibility === 'public' ? 'public' : body.visibility === 'private' ? 'private' : null;
  if (!visibility) {
    throw new ApiError('旅程可见性必须为 public 或 private', 400);
  }

  let coverId: string | null = null;
  if (body.coverId !== undefined && body.coverId !== null && body.coverId !== '') {
    coverId = id(body.coverId);
  }

  let sortOrder = 0;
  if (body.sortOrder !== undefined) {
    if (typeof body.sortOrder !== 'number' || !Number.isFinite(body.sortOrder)) {
      throw new ApiError('排序权重必须为有效数字', 400);
    }
    sortOrder = Math.round(body.sortOrder);
  }

  let requestedShareToken: string | null | undefined;
  if (body.shareToken !== undefined) {
    if (body.shareToken === null || body.shareToken === '') {
      requestedShareToken = null;
    } else if (typeof body.shareToken === 'string' && SHARE_TOKEN_RE.test(body.shareToken)) {
      requestedShareToken = body.shareToken;
    } else {
      throw new ApiError('同行私密分享令牌需为 12～48 位字母、数字、下划线或连字符', 400);
    }
  }

  if (!Array.isArray(body.stops)) {
    throw new ApiError('站点列表必须为数组', 400);
  }
  if (body.stops.length > 200) {
    throw new ApiError('单段旅程最多包含 200 个站点', 400);
  }

  const seenStopIds = new Set<string>();
  const referencedMediaIds = new Set<string>();
  if (coverId) referencedMediaIds.add(coverId);

  const stops: Stop[] = body.stops.map((rawStop) => {
    const s = object(rawStop);
    const stopId = id(s.id);
    if (seenStopIds.has(stopId)) {
      throw new ApiError(`存在重复站点标识: ${stopId}`, 400);
    }
    seenStopIds.add(stopId);

    const stopName = text(s.name, '站点名称', 120, true);
    const region = s.region !== undefined ? text(s.region, '地区', 120, false) : '';
    const stopDate = date(s.date, '站点日期', false)!;
    const stopCoords = coordinates(s.lat, s.lng, false);
    const note = s.note !== undefined ? text(s.note, '站点手记', 10000, false) : '';

    if (!Array.isArray(s.mediaIds)) {
      throw new ApiError('站点关联影像列表必须为数组', 400);
    }
    const mediaIds = s.mediaIds.map((m) => {
      const mid = id(m);
      referencedMediaIds.add(mid);
      return mid;
    });

    return {
      id: stopId,
      name: stopName,
      region,
      lat: stopCoords.lat!,
      lng: stopCoords.lng!,
      date: stopDate,
      note,
      mediaIds,
    };
  });

  if (referencedMediaIds.size > 0) {
    const existingRows = await costEnv.DB.prepare('SELECT id FROM media').all<{ id: string }>();
    const existingSet = new Set(existingRows.results.map((r) => r.id));
    for (const ref of referencedMediaIds) {
      if (!existingSet.has(ref)) {
        throw new ApiError(`引用的影像不存在: ${ref}`, 404);
      }
    }
  }

  const existingRow = await costEnv.DB.prepare('SELECT data FROM journeys WHERE id=?')
    .bind(journeyId)
    .first<{ data: string }>();
  const existingJourney = existingRow ? (JSON.parse(existingRow.data) as Journey) : null;
  const existingCreatedAt = existingJourney ? existingJourney.createdAt : new Date().toISOString();
  const effectiveShareToken =
    requestedShareToken !== undefined ? requestedShareToken : (existingJourney?.shareToken ?? null);

  const journey: Journey = {
    id: journeyId,
    title,
    subtitle,
    startDate,
    endDate,
    visibility,
    coverId,
    stops,
    createdAt: existingCreatedAt,
    sortOrder,
    ...(effectiveShareToken ? { shareToken: effectiveShareToken } : { shareToken: null }),
  };

  await costEnv.DB.batch([
    costEnv.DB
      .prepare(
        'INSERT INTO journeys (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      )
      .bind(journeyId, JSON.stringify(journey)),
    ...buildSyncJourneyMediaStatements(costEnv.DB, journeyId, [...referencedMediaIds]),
    buildBumpLibraryVersionStatement(costEnv.DB),
  ]);

  return c.json({ journey });
});
