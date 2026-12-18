import type { ArenaIceServer } from '../../shared/types';
import type { AppBindings } from '../types';

export const DEFAULT_STUN_SERVERS: ArenaIceServer[] = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
      'stun:stun.miwifi.com:3478',
      'stun:stun.chat.bilibili.com:3478',
      'stun:stun.qq.com:3478',
    ],
  },
];

const ICE_TURN_TTL_SEC = 900;
const ICE_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_TURN_ICE_CACHE_ENTRIES = 64;

const turnIceCache = new Map<string, { expiresAt: number; servers: ArenaIceServer[] }>();

export function clearTurnIceCacheForTests(): void {
  turnIceCache.clear();
}

/**
 * Generates short-lived Cloudflare Calls TURN credentials (when configured via
 * `CF_TURN_KEY_ID` / `CF_TURN_TOKEN_ID` + `CF_TURN_API_TOKEN`) combined with
 * multi-region fallback STUN servers.
 */
export async function resolveWebRtcIceServers(
  env: Pick<AppBindings, 'CF_TURN_KEY_ID' | 'CF_TURN_TOKEN_ID' | 'CF_TURN_API_TOKEN'>,
  cacheKey = 'default',
): Promise<{ iceServers: ArenaIceServer[]; turnEnabled: boolean; ttlSeconds: number }> {
  const turnKeyId = (env.CF_TURN_KEY_ID || env.CF_TURN_TOKEN_ID || '').trim();
  const turnToken = (env.CF_TURN_API_TOKEN || '').trim();

  if (!turnKeyId || !turnToken) {
    return {
      iceServers: DEFAULT_STUN_SERVERS,
      turnEnabled: false,
      ttlSeconds: ICE_TURN_TTL_SEC,
    };
  }

  const now = Date.now();
  const cached = turnIceCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      iceServers: cached.servers,
      turnEnabled: true,
      ttlSeconds: ICE_TURN_TTL_SEC,
    };
  }

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(turnKeyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${turnToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: ICE_TURN_TTL_SEC }),
        signal: AbortSignal.timeout(4_000),
      },
    );
    if (res.ok) {
      const json = (await res.json().catch(() => null)) as {
        iceServers?: ArenaIceServer | ArenaIceServer[];
      } | null;
      const rawList = Array.isArray(json?.iceServers)
        ? json.iceServers
        : json?.iceServers
          ? [json.iceServers]
          : [];
      const validTurn = rawList.filter((s) => s && (typeof s.urls === 'string' || Array.isArray(s.urls)));
      if (validTurn.length > 0) {
        const merged = [...validTurn, ...DEFAULT_STUN_SERVERS];
        if (turnIceCache.size >= MAX_TURN_ICE_CACHE_ENTRIES) {
          for (const [k, v] of turnIceCache) {
            if (v.expiresAt <= now) turnIceCache.delete(k);
          }
          if (turnIceCache.size >= MAX_TURN_ICE_CACHE_ENTRIES) {
            const oldestKey = turnIceCache.keys().next().value;
            if (oldestKey !== undefined) turnIceCache.delete(oldestKey);
          }
        }
        turnIceCache.set(cacheKey, {
          expiresAt: now + ICE_CACHE_TTL_MS,
          servers: merged,
        });
        return {
          iceServers: merged,
          turnEnabled: true,
          ttlSeconds: ICE_TURN_TTL_SEC,
        };
      }
    }
  } catch {
    /* Fall back gracefully to public STUN list if TURN upstream times out */
  }

  return {
    iceServers: DEFAULT_STUN_SERVERS,
    turnEnabled: false,
    ttlSeconds: ICE_TURN_TTL_SEC,
  };
}
