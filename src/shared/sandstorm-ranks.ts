export const AVATAR_PRESETS = [
  'orbit',
  'mars',
  'crosshair',
  'nebula',
  'saturn',
  'falcon',
  'prism',
  'nova',
] as const;

export type AvatarPresetId = (typeof AVATAR_PRESETS)[number];

export const AVATAR_PRESET_META: Readonly<
  Record<AvatarPresetId, { label: string; accent: string }>
> = {
  orbit: { label: '星环轨迹', accent: '#38bdf8' },
  mars: { label: '火星赤岩', accent: '#e11d48' },
  crosshair: { label: '战术准星', accent: '#f97316' },
  nebula: { label: '深空星云', accent: '#a855f7' },
  saturn: { label: '土星光环', accent: '#f59e0b' },
  falcon: { label: '猎鹰徽章', accent: '#10b981' },
  prism: { label: '光学棱镜', accent: '#06b6d4' },
  nova: { label: '超新星', accent: '#ec4899' },
};

export function isAvatarPreset(value: unknown): value is AvatarPresetId {
  return typeof value === 'string' && (AVATAR_PRESETS as readonly string[]).includes(value);
}

export type SandstormRankDef = {
  id: string;
  tier: number;
  name: string;
  minXp: number;
  color: string;
  icon: string;
};

export const SANDSTORM_RANKS: readonly SandstormRankDef[] = [
  { id: 'private', tier: 1, name: '列兵', minXp: 0, color: '#94a3b8', icon: 'shield' },
  { id: 'pfc', tier: 2, name: '上等兵', minXp: 200, color: '#64748b', icon: 'chevron-up' },
  { id: 'corporal', tier: 3, name: '下士', minXp: 600, color: '#38bdf8', icon: 'chevrons-up' },
  { id: 'sergeant', tier: 4, name: '中士', minXp: 1400, color: '#22c55e', icon: 'award' },
  { id: 'second-lt', tier: 5, name: '少尉', minXp: 2800, color: '#10b981', icon: 'star' },
  { id: 'first-lt', tier: 6, name: '中尉', minXp: 5000, color: '#f59e0b', icon: 'sparkles' },
  { id: 'colonel', tier: 7, name: '上校', minXp: 8500, color: '#f97316', icon: 'flame' },
  { id: 'major-gen', tier: 8, name: '少将', minXp: 14000, color: '#ef4444', icon: 'medal' },
  { id: 'general', tier: 9, name: '上将', minXp: 22000, color: '#a855f7', icon: 'crown' },
  { id: 'mars-marshal', tier: 10, name: '火星元帅', minXp: 35000, color: '#e11d48', icon: 'orbit' },
] as const;

export type SandstormRankProgress = {
  rank: SandstormRankDef;
  nextRank: SandstormRankDef | null;
  currentXp: number;
  xpIntoRank: number;
  xpForNextRank: number | null;
  progressPct: number;
};

export function computeSandstormRank(totalXp: number): SandstormRankProgress {
  const safeXp = Number.isFinite(totalXp) ? Math.max(0, Math.floor(totalXp)) : 0;
  let idx = 0;
  for (let i = SANDSTORM_RANKS.length - 1; i >= 0; i -= 1) {
    if (safeXp >= SANDSTORM_RANKS[i]!.minXp) {
      idx = i;
      break;
    }
  }
  const rank = SANDSTORM_RANKS[idx]!;
  const nextRank = SANDSTORM_RANKS[idx + 1] ?? null;
  const xpIntoRank = safeXp - rank.minXp;
  const xpForNextRank = nextRank ? nextRank.minXp - rank.minXp : null;
  const progressPct =
    xpForNextRank && xpForNextRank > 0
      ? Math.min(100, Math.max(0, Math.round((xpIntoRank / xpForNextRank) * 100)))
      : 100;

  return {
    rank,
    nextRank,
    currentXp: safeXp,
    xpIntoRank,
    xpForNextRank,
    progressPct,
  };
}

export type SandstormCareerMapEntry = {
  played: number;
  wins: number;
};

export type SandstormCareerStats = {
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  damage: number;
  mvps: number;
  weapons: Record<string, number>;
  maps: Record<string, SandstormCareerMapEntry>;
  updatedAt?: string;
};

export type SandstormRangeBest = {
  kills: number;
  hsRate: number;
  avgMs: number;
};

export const EMPTY_CAREER: SandstormCareerStats = {
  matches: 0,
  wins: 0,
  kills: 0,
  deaths: 0,
  assists: 0,
  headshots: 0,
  damage: 0,
  mvps: 0,
  weapons: {},
  maps: {},
};

const VALID_KEY_RE = /^[a-z0-9_-]{1,24}$/i;

function clampInt(raw: unknown, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeRangeBest(raw: unknown): SandstormRangeBest {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    kills: clampInt(obj.kills ?? 0, 0, 1000),
    hsRate: clampInt(obj.hsRate ?? 0, 0, 100),
    avgMs: clampInt(obj.avgMs ?? 0, 0, 60000),
  };
}

export function normalizeCareerStats(raw: unknown): SandstormCareerStats {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const matches = clampInt(obj.matches ?? 0, 0, 100_000);
  const wins = clampInt(obj.wins ?? 0, 0, matches);
  const kills = clampInt(obj.kills ?? 0, 0, 2_000_000);
  const deaths = clampInt(obj.deaths ?? 0, 0, 2_000_000);
  const assists = clampInt(obj.assists ?? 0, 0, 2_000_000);
  const headshots = clampInt(obj.headshots ?? 0, 0, kills);
  const damage = clampInt(obj.damage ?? 0, 0, 200_000_000);
  const mvps = clampInt(obj.mvps ?? 0, 0, matches);

  const weapons: Record<string, number> = {};
  if (obj.weapons && typeof obj.weapons === 'object' && !Array.isArray(obj.weapons)) {
    let count = 0;
    for (const [key, val] of Object.entries(obj.weapons as Record<string, unknown>)) {
      if (count >= 48) break;
      const cleanKey = key.trim().toLowerCase();
      if (!VALID_KEY_RE.test(cleanKey)) continue;
      const n = clampInt(val ?? 0, 0, 2_000_000);
      if (n > 0) {
        weapons[cleanKey] = n;
        count += 1;
      }
    }
  }

  const maps: Record<string, SandstormCareerMapEntry> = {};
  if (obj.maps && typeof obj.maps === 'object' && !Array.isArray(obj.maps)) {
    let count = 0;
    for (const [key, val] of Object.entries(obj.maps as Record<string, unknown>)) {
      if (count >= 20) break;
      const cleanKey = key.trim().toLowerCase();
      if (!VALID_KEY_RE.test(cleanKey) || !val || typeof val !== 'object' || Array.isArray(val)) continue;
      const entry = val as Record<string, unknown>;
      const played = clampInt(entry.played ?? 0, 0, 100_000);
      if (played > 0) {
        maps[cleanKey] = {
          played,
          wins: clampInt(entry.wins ?? 0, 0, played),
        };
        count += 1;
      }
    }
  }

  const out: SandstormCareerStats = {
    matches,
    wins,
    kills,
    deaths,
    assists,
    headshots,
    damage,
    mvps,
    weapons,
    maps,
  };
  if (typeof obj.updatedAt === 'string' && Number.isFinite(Date.parse(obj.updatedAt))) {
    out.updatedAt = obj.updatedAt;
  }
  return out;
}

export function mergeCareerStats(
  base: SandstormCareerStats,
  delta: SandstormCareerStats,
): SandstormCareerStats {
  const safeBase = normalizeCareerStats(base);
  const safeDelta = normalizeCareerStats(delta);

  const matches = Math.min(100_000, safeBase.matches + safeDelta.matches);
  const wins = Math.min(matches, safeBase.wins + safeDelta.wins);
  const kills = Math.min(2_000_000, safeBase.kills + safeDelta.kills);
  const deaths = Math.min(2_000_000, safeBase.deaths + safeDelta.deaths);
  const assists = Math.min(2_000_000, safeBase.assists + safeDelta.assists);
  const headshots = Math.min(kills, safeBase.headshots + safeDelta.headshots);
  const damage = Math.min(200_000_000, safeBase.damage + safeDelta.damage);
  const mvps = Math.min(matches, safeBase.mvps + safeDelta.mvps);

  const weapons: Record<string, number> = { ...safeBase.weapons };
  for (const [k, v] of Object.entries(safeDelta.weapons)) {
    if (Object.keys(weapons).length >= 48 && weapons[k] === undefined) continue;
    weapons[k] = Math.min(2_000_000, (weapons[k] ?? 0) + v);
  }

  const maps: Record<string, SandstormCareerMapEntry> = {};
  for (const [k, v] of Object.entries(safeBase.maps)) {
    maps[k] = { played: v.played, wins: v.wins };
  }
  for (const [k, v] of Object.entries(safeDelta.maps)) {
    if (Object.keys(maps).length >= 20 && maps[k] === undefined) continue;
    const prev = maps[k] ?? { played: 0, wins: 0 };
    const played = Math.min(100_000, prev.played + v.played);
    maps[k] = {
      played,
      wins: Math.min(played, prev.wins + v.wins),
    };
  }

  let updatedAt = safeBase.updatedAt;
  if (safeDelta.updatedAt) {
    if (!updatedAt || Date.parse(safeDelta.updatedAt) > Date.parse(updatedAt)) {
      updatedAt = safeDelta.updatedAt;
    }
  }

  return {
    matches,
    wins,
    kills,
    deaths,
    assists,
    headshots,
    damage,
    mvps,
    weapons,
    maps,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function clampGuestDelta(raw: unknown): SandstormCareerStats {
  const normalized = normalizeCareerStats(raw);
  const matches = Math.min(200, normalized.matches);
  const wins = Math.min(matches, normalized.wins);
  const kills = Math.min(5_000, normalized.kills);
  const deaths = Math.min(5_000, normalized.deaths);
  const assists = Math.min(5_000, normalized.assists);
  const headshots = Math.min(kills, normalized.headshots);
  const damage = Math.min(1_000_000, normalized.damage);
  const mvps = Math.min(matches, normalized.mvps);

  const weapons: Record<string, number> = {};
  for (const [k, v] of Object.entries(normalized.weapons)) {
    weapons[k] = Math.min(kills, v);
  }

  const maps: Record<string, SandstormCareerMapEntry> = {};
  for (const [k, v] of Object.entries(normalized.maps)) {
    const played = Math.min(matches, v.played);
    maps[k] = {
      played,
      wins: Math.min(played, v.wins),
    };
  }

  return {
    matches,
    wins,
    kills,
    deaths,
    assists,
    headshots,
    damage,
    mvps,
    weapons,
    maps,
    ...(normalized.updatedAt ? { updatedAt: normalized.updatedAt } : {}),
  };
}

export type SandstormMedalDef = {
  id: string;
  name: string;
  description: string;
  tier: 'bronze' | 'silver' | 'gold' | 'mythic';
  icon: string;
};

export const SANDSTORM_MEDALS: readonly SandstormMedalDef[] = [
  {
    id: 'first-blood',
    name: '首战留名',
    description: '完成至少 1 场沙暴行动对局',
    tier: 'bronze',
    icon: 'flag',
  },
  {
    id: 'sharpshooter',
    name: '鹰眼射手',
    description: '累计精准爆头击杀达到 25 次',
    tier: 'bronze',
    icon: 'crosshair',
  },
  {
    id: 'headshot-master',
    name: '百步穿杨',
    description: '累计精准爆头击杀达到 150 次',
    tier: 'gold',
    icon: 'target',
  },
  {
    id: 'veteran-10',
    name: '沙场老兵',
    description: '累计完成 10 场沙暴行动对局',
    tier: 'bronze',
    icon: 'shield',
  },
  {
    id: 'veteran-50',
    name: '百战不殆',
    description: '累计完成 50 场沙暴行动对局',
    tier: 'gold',
    icon: 'award',
  },
  {
    id: 'winner-streak',
    name: '常胜将军',
    description: '累计获得 20 场对局胜利',
    tier: 'silver',
    icon: 'trophy',
  },
  {
    id: 'centurion',
    name: '百人斩',
    description: '生涯累计击杀达到 100 次',
    tier: 'silver',
    icon: 'swords',
  },
  {
    id: 'reaper-500',
    name: '赤沙收割者',
    description: '生涯累计击杀达到 500 次',
    tier: 'mythic',
    icon: 'flame',
  },
  {
    id: 'online-debut',
    name: '联机先锋',
    description: '完成至少 1 场云端联机匹配对局',
    tier: 'bronze',
    icon: 'radio',
  },
  {
    id: 'online-champion',
    name: '联机菁英',
    description: '云端联机对局累计获胜 10 场',
    tier: 'gold',
    icon: 'crown',
  },
  {
    id: 'mvp-star',
    name: '核心 MVP',
    description: '累计获得至少 3 次对局 MVP',
    tier: 'silver',
    icon: 'star',
  },
  {
    id: 'range-ace',
    name: '靶场神枪手',
    description: '30 秒靶场挑战击杀达到 25 个及以上',
    tier: 'silver',
    icon: 'zap',
  },
] as const;

const MEDAL_IDS = new Set(SANDSTORM_MEDALS.map((m) => m.id));

export function getSandstormMedal(id: string): SandstormMedalDef | undefined {
  return SANDSTORM_MEDALS.find((m) => m.id === id);
}

export function evaluateSandstormMedals(
  totalCareer: Pick<SandstormCareerStats, 'matches' | 'wins' | 'kills' | 'headshots' | 'mvps'>,
  onlineCareer: Pick<SandstormCareerStats, 'matches' | 'wins' | 'kills' | 'headshots' | 'mvps'>,
  rangeBest?: Pick<SandstormRangeBest, 'kills'> | null,
  existingMedals: readonly string[] = [],
): string[] {
  const earned = new Set<string>(existingMedals.filter((id) => MEDAL_IDS.has(id)));
  const totalMvps = Math.max(totalCareer.mvps ?? 0, onlineCareer.mvps ?? 0);

  if (totalCareer.matches >= 1) earned.add('first-blood');
  if (totalCareer.headshots >= 25) earned.add('sharpshooter');
  if (totalCareer.headshots >= 150) earned.add('headshot-master');
  if (totalCareer.matches >= 10) earned.add('veteran-10');
  if (totalCareer.matches >= 50) earned.add('veteran-50');
  if (totalCareer.wins >= 20) earned.add('winner-streak');
  if (totalCareer.kills >= 100) earned.add('centurion');
  if (totalCareer.kills >= 500) earned.add('reaper-500');
  if (onlineCareer.matches >= 1) earned.add('online-debut');
  if (onlineCareer.wins >= 10) earned.add('online-champion');
  if (totalMvps >= 3) earned.add('mvp-star');
  if ((rangeBest?.kills ?? 0) >= 25) earned.add('range-ace');

  return SANDSTORM_MEDALS.map((m) => m.id).filter((id) => earned.has(id));
}

export function computeMatchXp(
  source: 'online' | 'solo',
  won: boolean,
  stats: { kills: number; assists?: number; headshots?: number; deaths?: number; damage?: number },
  isMvp: boolean,
): number {
  const kills = Math.max(0, Math.min(60, Math.round(stats.kills || 0)));
  const headshots = Math.max(0, Math.min(kills, Math.round(stats.headshots || 0)));
  const assists = Math.max(0, Math.min(40, Math.round(stats.assists || 0)));

  const base = source === 'online' ? 80 : 40;
  const outcome = won ? (source === 'online' ? 70 : 30) : 10;
  const combat =
    kills * (source === 'online' ? 10 : 5) +
    headshots * (source === 'online' ? 4 : 2) +
    assists * (source === 'online' ? 3 : 1);
  const mvpBonus = isMvp ? (source === 'online' ? 50 : 20) : 0;

  return Math.min(1200, Math.max(10, base + outcome + combat + mvpBonus));
}

export function computeOnlineRatingDelta(
  won: boolean,
  isDraw: boolean,
  stats: { kills: number; deaths: number; headshots?: number; isMvp?: boolean },
): number {
  const kills = Math.max(0, Math.round(stats.kills || 0));
  const deaths = Math.max(0, Math.round(stats.deaths || 0));
  const headshots = Math.max(0, Math.round(stats.headshots || 0));
  const base = isDraw ? 0 : won ? 22 : -16;
  const kdDelta = Math.max(-8, Math.min(10, Math.round((kills - deaths) * 0.8)));
  const mvpBonus = stats.isMvp ? 6 : 0;
  const hsBonus = headshots >= 5 ? 2 : 0;
  return Math.max(-28, Math.min(38, base + kdDelta + mvpBonus + hsBonus));
}
