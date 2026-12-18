import type { RequestGeoInfo } from '../../shared/types';
import { classifyIspGroup } from './request-geo';

export interface PreciseIpGeoRecord {
  country: string | null;
  region: string | null;
  city: string | null;
  district: string | null;
  ispDetail: string | null;
  asn: number | null;
  asOrganization: string | null;
  latitude: number | null;
  longitude: number | null;
  source: 'vore' | 'ipwhois';
}

const CACHE_TTL_MS = 7 * 86_400_000;
const NEGATIVE_CACHE_TTL_MS = 20 * 60_000;
const LOOKUP_TIMEOUT_MS = 2_400;
const MAX_DEFAULT_LIVE_LOOKUPS = 3;
const MAX_HARD_LIVE_LOOKUPS = 6;

let fetchOverride: typeof fetch | null = null;

export function setIpGeoFetchForTests(fn: typeof fetch | null): void {
  fetchOverride = fn;
}

function getFetch(): typeof fetch {
  return fetchOverride ?? globalThis.fetch;
}

export function detectIpVersion(ip: string): 'ipv4' | 'ipv6' {
  return ip.includes(':') ? 'ipv6' : 'ipv4';
}

export function isPublicLookupIp(raw: string): boolean {
  const ip = (raw || '').trim().toLowerCase();
  if (!ip) return false;
  if (ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0' || ip === '::') return false;
  if (ip.includes('.')) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return false;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return false;
    return true;
  }
  if (ip.includes(':')) {
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:') || ip.startsWith('::ffff:127.')) {
      return false;
    }
    return /^[0-9a-f:]+$/.test(ip);
  }
  return false;
}

function cleanText(value: unknown, max = 96): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
  return cleaned.length > 0 ? cleaned : null;
}

function parseOptionalNumber(value: unknown): number | null {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(num) ? num : null;
}

function parseAsnString(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string') {
    const m = /AS?(\d+)/i.exec(value.trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) return Math.round(n);
    }
  }
  return null;
}

async function fetchJsonWithTimeout(url: string): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const res = await getFetch()(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function lookupViaVore(ip: string): Promise<PreciseIpGeoRecord | null> {
  const data = await fetchJsonWithTimeout(
    `https://api.vore.top/api/IPdata?ip=${encodeURIComponent(ip)}`,
  );
  if (!data || Number(data.code) !== 200) return null;

  const ipinfo = (data.ipinfo ?? {}) as Record<string, unknown>;
  const ipdata = (data.ipdata ?? {}) as Record<string, unknown>;
  const detail = (data.detail && typeof data.detail === 'object' ? data.detail : null) as
    | Record<string, unknown>
    | null;

  const isCn = ipinfo.cnip === true || cleanText(detail?.country_code, 8)?.toUpperCase() === 'CN';
  const info1 = cleanText(ipdata.info1, 64);
  const info2 = cleanText(ipdata.info2, 64);
  const info3 = cleanText(ipdata.info3, 64);
  const rawIsp = cleanText(ipdata.isp, 64);
  const detailIsp = cleanText(detail?.isp, 96);
  const detailOrg = cleanText(detail?.org, 96);
  const detailCountryCode = cleanText(detail?.country_code, 8)?.toUpperCase() || null;

  const country = isCn ? 'CN' : detailCountryCode || null;
  const region = isCn
    ? info1 || cleanText(detail?.state, 64)
    : cleanText(detail?.state, 64) || info2 || info1;
  const city = isCn
    ? info2 || cleanText(detail?.city, 64)
    : cleanText(detail?.city, 64) || info3 || info2;
  const district = isCn
    ? info3 && info3 !== info2
      ? info3
      : cleanText(detail?.district, 64)
    : cleanText(detail?.district, 64);

  if (!region && !city && !country) return null;

  const ispDetail = detailIsp || rawIsp || detailOrg || null;
  const asn = parseAsnString(detail?.asn);

  return {
    country,
    region,
    city,
    district,
    ispDetail,
    asn,
    asOrganization: detailOrg || detailIsp || rawIsp || null,
    latitude: parseOptionalNumber(detail?.latitude),
    longitude: parseOptionalNumber(detail?.longitude),
    source: 'vore',
  };
}

async function lookupViaIpWhoIs(ip: string): Promise<PreciseIpGeoRecord | null> {
  const data = await fetchJsonWithTimeout(`https://ipwho.is/${encodeURIComponent(ip)}`);
  if (!data || data.success !== true) return null;

  const conn = (data.connection ?? {}) as Record<string, unknown>;
  const country = cleanText(data.country_code, 8)?.toUpperCase() || null;
  const region = cleanText(data.region, 64);
  const city = cleanText(data.city, 64);
  if (!country && !region && !city) return null;

  return {
    country,
    region,
    city,
    district: null,
    ispDetail: cleanText(conn.isp, 96) || cleanText(conn.org, 96),
    asn: parseAsnString(conn.asn),
    asOrganization: cleanText(conn.org, 96) || cleanText(conn.isp, 96),
    latitude: parseOptionalNumber(data.latitude),
    longitude: parseOptionalNumber(data.longitude),
    source: 'ipwhois',
  };
}

async function lookupLiveIpGeo(ip: string): Promise<PreciseIpGeoRecord | null> {
  const vore = await lookupViaVore(ip);
  if (vore) return vore;
  return lookupViaIpWhoIs(ip);
}

/**
 * Batch-enriches public IPs using D1 `ip_geo_cache` (7d TTL) + live dual-source
 * high-precision IP geolocation (`api.vore.top` -> `ipwho.is` fallback).
 * Only called on admin access-log inspection; never blocks visitor requests.
 */
export async function enrichIpGeoBatch(
  db: D1Database,
  ips: readonly string[],
  opts?: {
    maxLiveLookups?: number;
    forceRefresh?: boolean;
    skipLiveLookup?: boolean;
    thirdPartyEnabled?: boolean;
  },
): Promise<Map<string, PreciseIpGeoRecord>> {
  const uniquePublicIps = [...new Set(ips.map((ip) => ip.trim().toLowerCase()).filter(isPublicLookupIp))];
  const result = new Map<string, PreciseIpGeoRecord>();
  const negativeCached = new Set<string>();
  if (uniquePublicIps.length === 0) return result;

  const nowMs = Date.now();
  const minUpdatedAt = nowMs - CACHE_TTL_MS;
  const minNegativeAt = nowMs - NEGATIVE_CACHE_TTL_MS;

  if (!opts?.forceRefresh) {
    try {
      const chunkSize = 40;
      for (let i = 0; i < uniquePublicIps.length; i += chunkSize) {
        const chunk = uniquePublicIps.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => '?').join(',');
        const rows = await db
          .prepare(
            `SELECT ip, payload, updated_at FROM ip_geo_cache WHERE ip IN (${placeholders}) AND updated_at > ?`,
          )
          .bind(...chunk, minUpdatedAt)
          .all<{ ip: string; payload: string; updated_at: number }>();

        for (const row of rows.results) {
          try {
            const parsed = JSON.parse(row.payload) as
              | (PreciseIpGeoRecord & { _miss?: boolean })
              | { _miss: true };
            if (parsed && '_miss' in parsed && parsed._miss === true) {
              if (Number(row.updated_at) > minNegativeAt) {
                negativeCached.add(row.ip);
              }
              continue;
            }
            const rec = parsed as PreciseIpGeoRecord;
            if (rec && (rec.region || rec.city || rec.country)) {
              result.set(row.ip, rec);
            }
          } catch {
            /* ignore malformed cache row */
          }
        }
      }
    } catch {
      /* table may not exist in minimal test DB; proceed cleanly */
    }
  }

  if (opts?.skipLiveLookup || opts?.thirdPartyEnabled === false) {
    return result;
  }

  const requestedLive = opts?.maxLiveLookups ?? MAX_DEFAULT_LIVE_LOOKUPS;
  const maxLive = Math.max(0, Math.min(MAX_HARD_LIVE_LOOKUPS, Math.trunc(requestedLive)));
  const missing = uniquePublicIps
    .filter((ip) => !result.has(ip) && !negativeCached.has(ip))
    .slice(0, maxLive);
  if (missing.length === 0) return result;

  const fetched = await Promise.all(
    missing.map(async (ip) => ({ ip, record: await lookupLiveIpGeo(ip) })),
  );

  const upserts: D1PreparedStatement[] = [];
  for (const entry of fetched) {
    if (!entry.record) {
      // Write 20-minute negative cache entry so failed IPs do not repeatedly hammer third-party APIs
      upserts.push(
        db
          .prepare(
            'INSERT INTO ip_geo_cache(ip, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at',
          )
          .bind(entry.ip, JSON.stringify({ _miss: true }), nowMs),
      );
      continue;
    }
    result.set(entry.ip, entry.record);
    upserts.push(
      db
        .prepare(
          'INSERT INTO ip_geo_cache(ip, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at',
        )
        .bind(entry.ip, JSON.stringify(entry.record), nowMs),
    );
  }

  if (upserts.length > 0) {
    try {
      await db.batch(upserts);
    } catch {
      /* non-fatal cache write failure */
    }
  }

  return result;
}

export function mergePreciseGeo(
  ip: string,
  base: RequestGeoInfo | null,
  precise: PreciseIpGeoRecord | undefined,
): RequestGeoInfo | null {
  const ipVersion = detectIpVersion(ip);
  if (!base && !precise) return null;

  if (!precise) {
    return base
      ? {
          ...base,
          geoSource: base.geoSource ?? 'cloudflare',
          ipVersion,
        }
      : null;
  }

  const country = precise.country || base?.country || null;
  const isMainlandChina = country === 'CN';
  const asn = base?.asn ?? precise.asn ?? null;
  const asOrganization = base?.asOrganization || precise.asOrganization || precise.ispDetail || null;
  const ispGroup = classifyIspGroup(country, asn, precise.ispDetail || asOrganization);

  // Preserve Cloudflare's original edge-side region/city so the UI can show when a CN egress
  // misattribution (e.g. "Shanghai" / "Wuhan") was corrected to exact province/city/district.
  const edgeRegion = base?.region ?? null;
  const edgeCity = base?.city ?? null;

  return {
    country,
    region: precise.region || base?.region || null,
    city: precise.city || base?.city || null,
    district: precise.district || null,
    colo: base?.colo ?? null,
    asn,
    asOrganization,
    ispDetail: precise.ispDetail || asOrganization,
    httpProtocol: base?.httpProtocol ?? null,
    tlsVersion: base?.tlsVersion ?? null,
    clientTcpRttMs: base?.clientTcpRttMs ?? null,
    isMainlandChina,
    ispGroup,
    geoSource: precise.source,
    edgeRegion,
    edgeCity,
    ipVersion,
    latitude: precise.latitude ?? null,
    longitude: precise.longitude ?? null,
  };
}
