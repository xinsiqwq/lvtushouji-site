import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  Check,
  CheckCircle2,
  Download,
  Globe,
  History,
  Lock,
  LogIn,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Target,
  Timer,
  Trophy,
  UserCheck,
} from 'lucide-react';
import {
  SANDSTORM_CHARMS,
  SANDSTORM_HONORS,
  SANDSTORM_SKINS,
  formatSandstormMapName,
  formatSandstormModeName,
  formatSandstormWeaponName,
} from '../../../shared/sandstorm-catalog';
import {
  AVATAR_PRESET_META,
  SANDSTORM_MEDALS,
  type AvatarPresetId,
} from '../../../shared/sandstorm-ranks';
import type {
  ArenaMatchRecord,
  SandstormCareerStats,
  SandstormLeaderboardEntry,
  SandstormLeaderboardResponse,
  SandstormMatchHistoryResponse,
  SandstormMatchParticipantRecord,
  SandstormParkourScoreEntry,
} from '../../../shared/types';
import { apiJson, fetchSandstormParkourLeaderboard } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { useRouter } from '../../lib/router';

const CAREER_STORAGE_KEY = 'sandstorm_career_v1';
const SETTINGS_STORAGE_KEY = 'sandstorm_fps_settings_v1';

type WallTab = 'profile' | 'leaderboard' | 'history';
type LeaderboardBoard = 'online' | 'total' | 'parkour';
type LeaderboardSort = 'rating' | 'xp' | 'kills' | 'kd' | 'winrate' | 'mvps';
type HistorySource = 'all' | 'online' | 'solo';

function formatParkourTime(ms: number | undefined | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0) {
    return `${String(mins).padStart(2, '0')}:${secs.toFixed(3).padStart(6, '0')}`;
  }
  return `${secs.toFixed(3)}s`;
}

function readLocalCareer(): SandstormCareerStats | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CAREER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SandstormCareerStats>;
    if (!parsed || typeof parsed.matches !== 'number' || parsed.matches <= 0) return null;
    return {
      matches: Math.max(0, Math.round(parsed.matches)),
      wins: Math.max(0, Math.round(parsed.wins ?? 0)),
      kills: Math.max(0, Math.round(parsed.kills ?? 0)),
      deaths: Math.max(0, Math.round(parsed.deaths ?? 0)),
      assists: Math.max(0, Math.round(parsed.assists ?? 0)),
      headshots: Math.max(0, Math.round(parsed.headshots ?? 0)),
      damage: Math.max(0, Math.round(parsed.damage ?? 0)),
      mvps: Math.max(0, Math.round(parsed.mvps ?? 0)),
      weapons: parsed.weapons && typeof parsed.weapons === 'object' ? parsed.weapons : {},
      maps: parsed.maps && typeof parsed.maps === 'object' ? parsed.maps : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return null;
  }
}

function readLocalStatTrak(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { stattrak?: unknown };
    if (!parsed || typeof parsed.stattrak !== 'object' || !parsed.stattrak) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed.stattrak as Record<string, unknown>)) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n > 0) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${m}-${day} ${hh}:${mm}`;
  } catch {
    return iso.slice(0, 16);
  }
}

function InlineAvatar({ preset, size = 32 }: { preset: AvatarPresetId; size?: number }) {
  const meta = AVATAR_PRESET_META[preset] ?? AVATAR_PRESET_META.orbit;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-[10px] border border-hairline"
      style={{
        width: size,
        height: size,
        color: meta.accent,
        backgroundColor: `${meta.accent}1a`,
        borderColor: `${meta.accent}55`,
      }}
    >
      <svg viewBox="0 0 24 24" width={Math.round(size * 0.62)} height={Math.round(size * 0.62)}>
        {preset === 'mars' ? (
          <>
            <circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <circle cx="9.5" cy="9.5" r="2.2" fill="currentColor" opacity="0.85" />
            <path d="M13 15.5a3.5 3.5 0 0 0 3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </>
        ) : preset === 'crosshair' ? (
          <>
            <circle cx="12" cy="12" r="6" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <path d="M12 3v4M12 17v4M3 12h4M17 12h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="12" cy="12" r="1.6" fill="currentColor" />
          </>
        ) : preset === 'nebula' ? (
          <>
            <path d="M12 3.5L14.3 9.7L20.5 12L14.3 14.3L12 20.5L9.7 14.3L3.5 12L9.7 9.7Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
            <circle cx="12" cy="12" r="2.1" fill="currentColor" />
          </>
        ) : preset === 'saturn' ? (
          <>
            <circle cx="12" cy="12" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <ellipse cx="12" cy="12" rx="10" ry="3.2" transform="rotate(20 12 12)" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </>
        ) : preset === 'falcon' ? (
          <>
            <path d="M4 16L12 5L20 16L12 13.2Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            <path d="M8.5 17.5L12 15.6L15.5 17.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </>
        ) : preset === 'prism' ? (
          <>
            <polygon points="12,4 20,18 4,18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            <line x1="12" y1="4" x2="12" y2="18" stroke="currentColor" strokeWidth="1.4" opacity="0.8" />
          </>
        ) : preset === 'nova' ? (
          <polygon points="12,3 14.6,9 21,9.5 16,13.8 17.6,20.2 12,16.8 6.4,20.2 8,13.8 3,9.5 9.4,9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        ) : (
          <>
            <circle cx="12" cy="12" r="4.5" fill="currentColor" opacity="0.9" />
            <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-24 12 12)" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </>
        )}
      </svg>
    </span>
  );
}

const MEDAL_TIER_STYLE: Record<string, string> = {
  bronze: 'border-[#b47746]/45 bg-[#b47746]/10 text-ink',
  silver: 'border-[#94a3b8]/55 bg-[#94a3b8]/12 text-ink',
  gold: 'border-[#f59e0b]/55 bg-[#f59e0b]/12 text-ink',
  mythic: 'border-[#e11d48]/55 bg-[#e11d48]/12 text-ink',
};

export function SandstormHonorWall({ matches }: { matches: ArenaMatchRecord[] }) {
  const { user, sandstormProfile, openAuthDialog } = useAuth();
  const { navigate } = useRouter();

  const [activeTab, setActiveTab] = useState<WallTab>('profile');
  const [guestCareer, setGuestCareer] = useState<SandstormCareerStats | null>(() => readLocalCareer());
  const [confirmReset, setConfirmReset] = useState(false);

  const [boardTrack, setBoardTrack] = useState<LeaderboardBoard>('online');
  const [boardSort, setBoardSort] = useState<LeaderboardSort>('rating');
  const [boardEntries, setBoardEntries] = useState<SandstormLeaderboardEntry[]>([]);
  const [parkourMap, setParkourMap] = useState<'orbital' | 'iwanna'>('orbital');
  const [parkourEntries, setParkourEntries] = useState<SandstormParkourScoreEntry[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);

  const [historySource, setHistorySource] = useState<HistorySource>('all');
  const [historyRows, setHistoryRows] = useState<SandstormMatchParticipantRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [pinningTarget, setPinningTarget] = useState<string | null>(null);
  const [pinnedTarget, setPinnedTarget] = useState<string | null>(null);
  const [pinFeedback, setPinFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    setGuestCareer(readLocalCareer());
  }, [user, sandstormProfile]);

  const effectiveCareer: SandstormCareerStats | null = useMemo(() => {
    if (user && sandstormProfile) {
      return sandstormProfile.careerTotal;
    }
    return guestCareer;
  }, [user, sandstormProfile, guestCareer]);

  const favoriteWeapon = useMemo(() => {
    const merged: Record<string, number> = {
      ...(effectiveCareer?.weapons ?? {}),
    };
    const stattrakSource =
      user && sandstormProfile && sandstormProfile.settings && typeof sandstormProfile.settings.stattrak === 'object'
        ? (sandstormProfile.settings.stattrak as Record<string, unknown>)
        : readLocalStatTrak();
    if (stattrakSource && typeof stattrakSource === 'object') {
      for (const [wid, rawCnt] of Object.entries(stattrakSource)) {
        const cnt = Number(rawCnt) || 0;
        if (cnt > (merged[wid] ?? 0)) merged[wid] = cnt;
      }
    }
    const entries = Object.entries(merged).filter(
      ([, count]) => typeof count === 'number' && Number.isFinite(count) && count > 0,
    );
    if (entries.length === 0) return '—';
    entries.sort((a, b) => b[1] - a[1]);
    return formatSandstormWeaponName(entries[0]![0]);
  }, [effectiveCareer, user, sandstormProfile]);

  const mapSummary = useMemo(() => {
    if (!effectiveCareer) return [];
    return Object.entries(effectiveCareer.maps)
      .filter(([, s]) => s && s.played > 0)
      .map(([id, s]) => ({
        id,
        label: formatSandstormMapName(id),
        played: s.played,
        wins: s.wins,
        winRate: Math.round((s.wins / Math.max(1, s.played)) * 100),
      }))
      .sort((a, b) => b.played - a.played);
  }, [effectiveCareer]);

  const cloudTopMvp = useMemo(() => {
    if (matches.length === 0) return null;
    const counts = new Map<string, { name: string; mvps: number; kills: number }>();
    for (const m of matches) {
      const prev = counts.get(m.mvpName) ?? { name: m.mvpName, mvps: 0, kills: 0 };
      prev.mvps += 1;
      prev.kills += m.mvpKills;
      counts.set(m.mvpName, prev);
    }
    return [...counts.values()].sort((a, b) => b.mvps - a.mvps || b.kills - a.kills)[0] ?? null;
  }, [matches]);

  const fetchLeaderboard = useCallback(async () => {
    setBoardLoading(true);
    setBoardError(null);
    try {
      if (boardTrack === 'parkour') {
        const res = await fetchSandstormParkourLeaderboard({
          map: parkourMap,
          track: 'hardcore',
          limit: 20,
        });
        setParkourEntries(Array.isArray(res.entries) ? res.entries : []);
      } else {
        const params = new URLSearchParams({ board: boardTrack, sort: boardSort });
        const res = await apiJson<SandstormLeaderboardResponse>(
          `/api/sandstorm/leaderboard?${params.toString()}`,
        );
        setBoardEntries(Array.isArray(res.entries) ? res.entries : []);
      }
    } catch (err) {
      setBoardError(err instanceof Error ? err.message : '加载全服排行榜失败');
    } finally {
      setBoardLoading(false);
    }
  }, [boardTrack, boardSort, parkourMap]);

  useEffect(() => {
    if (activeTab === 'leaderboard') {
      void fetchLeaderboard();
    }
  }, [activeTab, fetchLeaderboard]);

  const fetchMyHistory = useCallback(async () => {
    if (!user) {
      setHistoryRows([]);
      return;
    }
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const params = new URLSearchParams({ source: historySource, limit: '20' });
      const res = await apiJson<SandstormMatchHistoryResponse>(
        `/api/sandstorm/matches/mine?${params.toString()}`,
      );
      setHistoryRows(Array.isArray(res.matches) ? res.matches : []);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : '加载个人战报失败');
    } finally {
      setHistoryLoading(false);
    }
  }, [user, historySource]);

  useEffect(() => {
    if (activeTab === 'history') {
      void fetchMyHistory();
    }
  }, [activeTab, fetchMyHistory]);

  const handleExportJson = () => {
    if (!effectiveCareer) return;
    const payload = user && sandstormProfile ? sandstormProfile : effectiveCareer;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sandstorm-career-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleResetGuestCareer = () => {
    if (user) return;
    try {
      window.localStorage.removeItem(CAREER_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setGuestCareer(null);
    setConfirmReset(false);
  };

  const handlePinToUniverse = useCallback(
    async (custom?: { targetId: string; label: string; note: string }) => {
      if (!user || pinningTarget) return;
      const safeUserId = user.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'player';
      const targetId = custom?.targetId ?? `sandstorm_honor_${safeUserId}`;
      const rankLabel = sandstormProfile?.rank?.rank?.name ?? '战术新兵';
      const label = (custom?.label ?? `沙暴行动 · ${rankLabel}`).slice(0, 80);
      const summaryParts = [
        `联机天梯 ${sandstormProfile?.onlineRating ?? 1000}`,
        `勋章 ${sandstormProfile?.medals?.length ?? 0}/${SANDSTORM_MEDALS.length}`,
      ];
      if (sandstormProfile?.parkourBestMs && sandstormProfile.parkourBestMs > 0) {
        summaryParts.push(`跑酷最佳 ${formatParkourTime(sandstormProfile.parkourBestMs)}`);
      }
      const note = (custom?.note ?? summaryParts.join(' · ')).slice(0, 300);

      // Deterministic pleasant coordinate on the planet globe based on targetId
      let hash = 0;
      for (let i = 0; i < targetId.length; i += 1) {
        hash = (hash * 31 + targetId.charCodeAt(i)) | 0;
      }
      const planetLat = ((Math.abs(hash) % 100) - 50) * 1.1;
      const planetLon = ((Math.abs(hash * 7) % 320) - 160);

      setPinningTarget(targetId);
      setPinFeedback(null);
      try {
        await apiJson('/api/universe/me/exhibits', {
          method: 'POST',
          json: {
            sourceKind: 'arcade_honor',
            targetId,
            label,
            note,
            planetLat: Math.max(-75, Math.min(75, Math.round(planetLat * 10) / 10)),
            planetLon: Math.max(-175, Math.min(175, Math.round(planetLon * 10) / 10)),
            visibility: 'private',
          },
        });
        setPinnedTarget(targetId);
        setPinFeedback({
          kind: 'ok',
          text: `已将「${label}」收进你的私人星球（默认私密，可在星球编辑抽屉调整可见范围）。`,
        });
      } catch (err) {
        setPinFeedback({
          kind: 'err',
          text: err instanceof Error ? err.message : '收进我的星球失败，请稍后重试',
        });
      } finally {
        setPinningTarget(null);
      }
    },
    [pinningTarget, sandstormProfile, user],
  );

  const kd = effectiveCareer
    ? (effectiveCareer.kills / Math.max(1, effectiveCareer.deaths)).toFixed(2)
    : '—';
  const hsPct =
    effectiveCareer && effectiveCareer.kills > 0
      ? `${Math.round((effectiveCareer.headshots / effectiveCareer.kills) * 100)}%`
      : '—';
  const winPct =
    effectiveCareer && effectiveCareer.matches > 0
      ? `${Math.round((effectiveCareer.wins / effectiveCareer.matches) * 100)}%`
      : '—';

  const earnedMedals = useMemo(
    () => new Set(sandstormProfile?.medals ?? []),
    [sandstormProfile?.medals],
  );

  const earnedHonors = useMemo(() => {
    const ids = new Set(sandstormProfile?.effectiveUnlocked?.honors ?? []);
    return SANDSTORM_HONORS.filter((h) => ids.has(h.id));
  }, [sandstormProfile?.effectiveUnlocked?.honors]);

  const parkourBestMs = sandstormProfile?.parkourBestMs ?? 0;
  const unlockedSkinCount = sandstormProfile?.effectiveUnlocked?.skins?.length ?? 0;
  const unlockedCharmCount = sandstormProfile?.effectiveUnlocked?.charms?.length ?? 0;

  const tabs: Array<{ id: WallTab; label: string }> = [
    { id: 'profile', label: '我的沙暴档案' },
    { id: 'leaderboard', label: '全服射击榜' },
    { id: 'history', label: '我的战报' },
  ];

  return (
    <div className="mt-5 rounded-[18px] border border-hairline bg-surface p-4 sm:p-5">
      {/* Header + top badge */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Target className="h-4 w-4 text-postmark" aria-hidden="true" />
          <h3 className="m-0 text-[15px] font-medium text-ink">沙暴行动 · 荣誉墙与生涯体系</h3>
          {cloudTopMvp && (
            <span className="tabular-nums-mono inline-flex items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11px] text-accent">
              <Award className="h-3 w-3" aria-hidden="true" />
              近期全服 MVP 榜首：{cloudTopMvp.name} ({cloudTopMvp.mvps} MVP)
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {user && (
            <button
              type="button"
              disabled={pinningTarget !== null}
              onClick={() => void handlePinToUniverse()}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-accent/40 bg-paper px-2.5 text-[11.5px] font-medium text-accent hover:bg-surface-hover disabled:opacity-50"
            >
              {pinnedTarget?.startsWith('sandstorm_honor_') ? (
                <Check className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Globe className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{pinningTarget?.startsWith('sandstorm_honor_') ? '收藏中…' : '收进我的星球'}</span>
            </button>
          )}
          {user && sandstormProfile && (
            <button
              type="button"
              onClick={() => navigate('/account')}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
            >
              <UserCheck className="h-3 w-3 text-accent" aria-hidden="true" />
              <span>账号设置</span>
            </button>
          )}
          {effectiveCareer && (
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              <span>导出 JSON</span>
            </button>
          )}
          {!user && guestCareer && (
            confirmReset ? (
              <button
                type="button"
                onClick={handleResetGuestCareer}
                className="min-h-[28px] rounded-full bg-postmark px-2.5 text-[11.5px] font-medium text-white"
              >
                确认清零本机
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink-muted hover:text-postmark"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>重置本机</span>
              </button>
            )
          )}
        </div>
      </div>

      {/* Universe pin feedback */}
      {pinFeedback && (
        <div
          role={pinFeedback.kind === 'err' ? 'alert' : 'status'}
          className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border px-3 py-2 text-[12px] ${
            pinFeedback.kind === 'err'
              ? 'border-postmark/35 bg-paper text-postmark'
              : 'border-accent/35 bg-paper text-ink'
          }`}
        >
          <span>{pinFeedback.text}</span>
          {pinFeedback.kind === 'ok' && (
            <button
              type="button"
              onClick={() => navigate('/universe')}
              className="shrink-0 font-medium text-accent hover:underline"
            >
              前往我的星球 →
            </button>
          )}
        </div>
      )}

      {/* ARIA Tabs */}
      <div
        role="tablist"
        aria-label="沙暴荣誉墙视图"
        className="mt-3 flex flex-nowrap gap-1 overflow-x-auto border-b border-hairline pb-0"
      >
        {tabs.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`sandstorm-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`sandstorm-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  const next = tabs[(index + 1) % tabs.length]!;
                  setActiveTab(next.id);
                  document.getElementById(`sandstorm-tab-${next.id}`)?.focus();
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const prev = tabs[(index - 1 + tabs.length) % tabs.length]!;
                  setActiveTab(prev.id);
                  document.getElementById(`sandstorm-tab-${prev.id}`)?.focus();
                }
              }}
              className={`relative shrink-0 cursor-pointer whitespace-nowrap px-3.5 py-2 text-[13px] font-medium transition-colors ${
                selected ? 'text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {tab.label}
              {selected && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-[2.5px] rounded-full bg-postmark"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab 1: My Sandstorm Profile */}
      {activeTab === 'profile' && (
        <div
          id="sandstorm-panel-profile"
          role="tabpanel"
          aria-labelledby="sandstorm-tab-profile"
          className="pt-3.5"
        >
          {!user ? (
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-postmark/30 bg-paper px-3.5 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium text-ink">
                  当前显示本机访客生涯 · 登录后自动上云同步
                </div>
                <p className="mt-0.5 mb-0 text-[12px] text-ink-muted">
                  登录账号即可保留军衔等级、解锁 {SANDSTORM_MEDALS.length} 枚荣誉勋章、跨设备同步 18 款涂装/挂件并冲击全服射击榜与星环跑酷榜。
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  openAuthDialog({
                    tab: 'login',
                    reason: '登录账号即可同步沙暴生涯、军衔等级与全服冲榜',
                  })
                }
                className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text hover:opacity-90"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>登录 / 注册同步</span>
              </button>
            </div>
          ) : (
            sandstormProfile && (
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper p-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <InlineAvatar preset={user.avatarPreset} size={42} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[14.5px] font-semibold text-ink">
                        {user.displayName}
                      </span>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-label="已认证账号" />
                      <span
                        className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                        style={{
                          color: sandstormProfile.rank.rank.color,
                          borderColor: `${sandstormProfile.rank.rank.color}66`,
                          backgroundColor: `${sandstormProfile.rank.rank.color}16`,
                        }}
                      >
                        {sandstormProfile.rank.rank.name}
                      </span>
                    </div>
                    <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-muted">
                      <span>@{user.username}</span>
                      <span>
                        XP {sandstormProfile.totalXp}
                        {sandstormProfile.rank.nextRank
                          ? ` / ${sandstormProfile.rank.nextRank.minXp} (${sandstormProfile.rank.nextRank.name})`
                          : ' · 最高军衔'}
                      </span>
                      <span>
                        联机天梯 <strong className="text-ink">{sandstormProfile.onlineRating}</strong>
                      </span>
                      <span>
                        跑酷最佳{' '}
                        <strong className="text-ink">{formatParkourTime(parkourBestMs)}</strong>
                      </span>
                      {unlockedSkinCount > 0 && (
                        <span>
                          涂装 {unlockedSkinCount}/{SANDSTORM_SKINS.length} · 挂件{' '}
                          {unlockedCharmCount}/{SANDSTORM_CHARMS.length}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="w-full sm:w-44">
                  <div className="tabular-nums-mono flex justify-between text-[11px] text-ink-muted">
                    <span>军衔进度</span>
                    <span>{sandstormProfile.rank.progressPct}%</span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${sandstormProfile.rank.progressPct}%`,
                        backgroundColor: sandstormProfile.rank.rank.color,
                      }}
                    />
                  </div>
                </div>
              </div>
            )
          )}

          {!effectiveCareer || effectiveCareer.matches <= 0 ? (
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              完成任意一局「沙暴行动」（单人 AI 练习或云端联机匹配）后，将自动汇总生涯 K/D、爆头率、主力武器与各图胜率。
            </p>
          ) : (
            <>
              <div className="tabular-nums-mono grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
                  <div className="text-[11px] text-ink-muted">总场次 / 胜率</div>
                  <div className="mt-0.5 text-[15px] font-semibold text-ink">
                    {effectiveCareer.matches} 局 · <span className="text-accent">{winPct}</span>
                  </div>
                </div>
                <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
                  <div className="text-[11px] text-ink-muted">K / D 比率</div>
                  <div className="mt-0.5 text-[15px] font-semibold text-ink">{kd}</div>
                </div>
                <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
                  <div className="text-[11px] text-ink-muted">总击杀 / 助攻</div>
                  <div className="mt-0.5 text-[15px] font-semibold text-ink">
                    {effectiveCareer.kills} / {effectiveCareer.assists}
                  </div>
                </div>
                <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
                  <div className="text-[11px] text-ink-muted">精准爆头率</div>
                  <div className="mt-0.5 text-[15px] font-semibold text-postmark">{hsPct}</div>
                </div>
                <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
                  <div className="text-[11px] text-ink-muted">最常用主力枪</div>
                  <div className="mt-0.5 truncate text-[15px] font-semibold text-ink">
                    {favoriteWeapon}
                  </div>
                </div>
                <div className="rounded-[12px] border border-hairline bg-paper px-3 py-2">
                  <div className="text-[11px] text-ink-muted">星环跑酷最佳</div>
                  <div className="mt-0.5 truncate text-[15px] font-semibold text-accent">
                    {formatParkourTime(parkourBestMs)}
                  </div>
                </div>
              </div>

              {user && sandstormProfile && (
                <div className="tabular-nums-mono mt-2.5 flex flex-wrap items-center gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2 text-[11.5px] text-ink-muted">
                  <span className="font-medium text-ink">云端联机战绩：</span>
                  <span>{sandstormProfile.onlineMatches} 局 / {sandstormProfile.onlineWins} 胜</span>
                  <span>·</span>
                  <span>
                    联机 K/D{' '}
                    <strong className="text-ink">
                      {(sandstormProfile.onlineKills / Math.max(1, sandstormProfile.onlineDeaths)).toFixed(2)}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>MVP {sandstormProfile.onlineMvps} 次</span>
                  <span>·</span>
                  <span>总 MVP {sandstormProfile.totalMvps} 次</span>
                </div>
              )}

              {mapSummary.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {mapSummary.map((m) => (
                    <span
                      key={m.id}
                      className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted"
                    >
                      {m.label}：{m.wins}/{m.played} 胜 ({m.winRate}%)
                    </span>
                  ))}
                </div>
              )}
            </>
          )}

          {/* v5 Honor Seals (when unlocked/granted) */}
          {user && earnedHonors.length > 0 && (
            <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-ink-muted">
                <Sparkles className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                <span>荣耀铭印：</span>
              </span>
              {earnedHonors.map((honor) => {
                const honorTargetId = `honor_${honor.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 80);
                return (
                  <button
                    key={honor.id}
                    type="button"
                    disabled={pinningTarget !== null}
                    onClick={() =>
                      void handlePinToUniverse({
                        targetId: honorTargetId,
                        label: `沙暴铭印 · ${honor.name}`,
                        note: honor.description,
                      })
                    }
                    title={`${honor.description}（点击收进我的星球）`}
                    className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-85 disabled:opacity-50"
                    style={{
                      color: honor.color,
                      borderColor: `${honor.color}55`,
                      backgroundColor: `${honor.color}14`,
                    }}
                  >
                    <span>{honor.name}</span>
                    {pinnedTarget === honorTargetId && (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Medals grid */}
          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
                <Shield className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
                <span>战术荣誉勋章（{SANDSTORM_MEDALS.length} 枚）</span>
              </div>
              <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                {user ? `已解锁 ${earnedMedals.size} / ${SANDSTORM_MEDALS.length}` : '登录后累计解锁'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {SANDSTORM_MEDALS.map((medal) => {
                const unlocked = Boolean(user && earnedMedals.has(medal.id));
                return (
                  <div
                    key={medal.id}
                    className={`rounded-[12px] border px-2.5 py-2 transition-opacity ${
                      unlocked
                        ? (MEDAL_TIER_STYLE[medal.tier] ?? 'border-hairline bg-paper text-ink')
                        : 'border-hairline bg-paper/60 text-ink-muted opacity-65'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[12px] font-semibold">{medal.name}</span>
                      {unlocked ? (
                        <Award className="h-3.5 w-3.5 shrink-0 text-postmark" aria-label="已解锁" />
                      ) : (
                        <Lock className="h-3 w-3 shrink-0 opacity-60" aria-label="未解锁" />
                      )}
                    </div>
                    <p className="mt-0.5 mb-0 line-clamp-2 text-[11px] leading-snug text-ink-muted">
                      {medal.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Global Leaderboard */}
      {activeTab === 'leaderboard' && (
        <div
          id="sandstorm-panel-leaderboard"
          role="tabpanel"
          aria-labelledby="sandstorm-tab-leaderboard"
          className="pt-3.5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setBoardTrack('online');
                  if (boardSort === 'xp') setBoardSort('rating');
                }}
                className={`min-h-[30px] rounded-full border px-3 text-[12px] font-medium ${
                  boardTrack === 'online'
                    ? 'border-postmark bg-postmark text-white'
                    : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                }`}
              >
                联机天梯榜
              </button>
              <button
                type="button"
                onClick={() => {
                  setBoardTrack('total');
                  if (boardSort === 'rating') setBoardSort('xp');
                }}
                className={`min-h-[30px] rounded-full border px-3 text-[12px] font-medium ${
                  boardTrack === 'total'
                    ? 'border-postmark bg-postmark text-white'
                    : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                }`}
              >
                全模式总榜
              </button>
              <button
                type="button"
                onClick={() => setBoardTrack('parkour')}
                className={`inline-flex min-h-[30px] items-center gap-1 rounded-full border px-3 text-[12px] font-medium ${
                  boardTrack === 'parkour'
                    ? 'border-postmark bg-postmark text-white'
                    : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                }`}
              >
                <Timer className="h-3 w-3" aria-hidden="true" />
                <span>星环跑酷榜</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {boardTrack === 'parkour'
                ? (
                    [
                      ['orbital', '星环身法圣殿'],
                      ['iwanna', '异星坑爹塔'],
                    ] as const
                  ).map(([mpId, label]) => (
                    <button
                      key={mpId}
                      type="button"
                      onClick={() => setParkourMap(mpId)}
                      className={`min-h-[28px] rounded-full border px-2.5 text-[11.5px] ${
                        parkourMap === mpId
                          ? 'border-ink bg-ink text-paper'
                          : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))
                : (
                    boardTrack === 'online'
                      ? [
                          ['rating', '天梯分'],
                          ['kills', '击杀'],
                          ['kd', 'K/D'],
                          ['winrate', '胜率'],
                          ['mvps', 'MVP'],
                        ]
                      : [
                          ['xp', '军衔 XP'],
                          ['kills', '总击杀'],
                          ['kd', 'K/D'],
                          ['winrate', '胜率'],
                          ['mvps', 'MVP'],
                        ]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setBoardSort(key as LeaderboardSort)}
                      className={`min-h-[28px] rounded-full border px-2.5 text-[11.5px] ${
                        boardSort === key
                          ? 'border-ink bg-ink text-paper'
                          : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
              <button
                type="button"
                onClick={() => void fetchLeaderboard()}
                disabled={boardLoading}
                aria-label="刷新排行榜"
                className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink-muted hover:text-ink disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${boardLoading ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
            </div>
          </div>

          {boardError && (
            <div className="rounded-[12px] border border-postmark/40 bg-paper px-3 py-2 text-[12.5px] text-postmark">
              {boardError}
            </div>
          )}

          {boardTrack === 'parkour' ? (
            boardLoading && parkourEntries.length === 0 ? (
              <div className="py-6 text-center text-[12.5px] text-ink-muted">
                正在拉取星环身法圣殿竞速榜…
              </div>
            ) : parkourEntries.length === 0 ? (
              <div className="rounded-[12px] border border-hairline bg-paper px-4 py-6 text-center text-[12.5px] text-ink-muted">
                暂无该赛道通关记录，前往「身法跑酷 · 星环身法圣殿」冲线即可上榜。
              </div>
            ) : (
              <div className="space-y-1.5">
                {parkourEntries.map((entry, idx) => {
                  const isMe = user?.id === entry.userId;
                  return (
                    <div
                      key={entry.id}
                      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border px-3 py-2 ${
                        isMe ? 'border-postmark/60 bg-postmark/5' : 'border-hairline bg-paper'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`tabular-nums-mono inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-semibold ${
                            idx === 0
                              ? 'bg-postmark text-white'
                              : idx <= 2
                                ? 'bg-ink text-paper'
                                : 'bg-surface text-ink-muted'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-semibold text-ink">
                              {entry.displayName || entry.username}
                            </span>
                            {isMe && (
                              <span className="rounded bg-postmark/15 px-1.5 py-0.5 text-[10px] font-semibold text-postmark">
                                我
                              </span>
                            )}
                            <span className="rounded-full border border-hairline bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-muted">
                              {formatSandstormMapName(entry.mapId)}
                            </span>
                          </div>
                          <div className="tabular-nums-mono text-[11px] text-ink-muted">
                            @{entry.username} · 存点 {entry.checkpointsUsed} 次 · 峰值{' '}
                            {Math.round(entry.peakSpeed)} u/s
                          </div>
                        </div>
                      </div>

                      <div className="tabular-nums-mono flex items-center gap-2 text-[12px]">
                        <span className="text-[11px] text-ink-muted">
                          {formatDateTime(entry.createdAt)}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 py-0.5 font-semibold text-accent">
                          <Timer className="h-3 w-3" aria-hidden="true" />
                          {formatParkourTime(entry.timeMs)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : boardLoading && boardEntries.length === 0 ? (
            <div className="py-6 text-center text-[12.5px] text-ink-muted">正在拉取全服射击榜…</div>
          ) : boardEntries.length === 0 ? (
            <div className="rounded-[12px] border border-hairline bg-paper px-4 py-6 text-center text-[12.5px] text-ink-muted">
              暂无已认证玩家上榜，完成一局对局即可抢占榜首。
            </div>
          ) : (
            <div className="space-y-1.5">
              {boardEntries.map((entry, idx) => {
                const isMe = user?.id === entry.userId;
                const kills = boardTrack === 'online' ? entry.onlineKills : entry.totalKills;
                const deaths = boardTrack === 'online' ? entry.onlineDeaths : entry.totalDeaths;
                const mCount = boardTrack === 'online' ? entry.onlineMatches : entry.totalMatches;
                const wCount = boardTrack === 'online' ? entry.onlineWins : entry.totalWins;
                const mvps = boardTrack === 'online' ? entry.onlineMvps : entry.totalMvps;
                const kdStr = (kills / Math.max(1, deaths)).toFixed(2);
                const wrStr = mCount > 0 ? `${Math.round((wCount / mCount) * 100)}%` : '0%';
                return (
                  <div
                    key={entry.userId}
                    className={`flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border px-3 py-2 ${
                      isMe ? 'border-postmark/60 bg-postmark/5' : 'border-hairline bg-paper'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`tabular-nums-mono inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-semibold ${
                          idx === 0
                            ? 'bg-postmark text-white'
                            : idx <= 2
                              ? 'bg-ink text-paper'
                              : 'bg-surface text-ink-muted'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <InlineAvatar preset={entry.avatarPreset} size={28} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-ink">
                            {entry.displayName}
                          </span>
                          {isMe && (
                            <span className="rounded bg-postmark/15 px-1.5 py-0.5 text-[10px] font-semibold text-postmark">
                              我
                            </span>
                          )}
                          <span
                            className="rounded-full border px-1.5 py-0.5 text-[10.5px] font-medium"
                            style={{
                              color: entry.rank.color,
                              borderColor: `${entry.rank.color}55`,
                            }}
                          >
                            {entry.rank.name}
                          </span>
                        </div>
                        <div className="tabular-nums-mono text-[11px] text-ink-muted">
                          {mCount} 局 · 胜率 {wrStr} · {entry.medalsCount} 勋章
                        </div>
                      </div>
                    </div>

                    <div className="tabular-nums-mono flex flex-wrap items-center gap-3 text-[12px]">
                      <span className="text-ink-muted">
                        击杀 <strong className="text-ink">{kills}</strong>
                      </span>
                      <span className="text-ink-muted">
                        K/D <strong className="text-ink">{kdStr}</strong>
                      </span>
                      <span className="text-ink-muted">
                        MVP <strong className="text-ink">{mvps}</strong>
                      </span>
                      {typeof entry.parkourBestMs === 'number' && entry.parkourBestMs > 0 && (
                        <span className="text-ink-muted">
                          跑酷 <strong className="text-ink">{formatParkourTime(entry.parkourBestMs)}</strong>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 py-0.5 font-semibold text-accent">
                        <Trophy className="h-3 w-3" aria-hidden="true" />
                        {boardTrack === 'online' ? `${entry.onlineRating} 分` : `${entry.totalXp} XP`}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Personal Match History */}
      {activeTab === 'history' && (
        <div
          id="sandstorm-panel-history"
          role="tabpanel"
          aria-labelledby="sandstorm-tab-history"
          className="pt-3.5"
        >
          {!user ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-4">
              <div>
                <div className="text-[13.5px] font-medium text-ink">登录后查看你的云端战报档案</div>
                <p className="mt-0.5 mb-0 text-[12px] text-ink-muted">
                  系统会为你自动归档每一场单人练习与联机对战的 K/D、爆头、胜负与 MVP 纪录。
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  openAuthDialog({
                    tab: 'login',
                    reason: '登录账号即可查看你的个人战报历史记录',
                  })
                }
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text hover:opacity-90"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>立即登录</span>
              </button>
            </div>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      ['all', '全部对局'],
                      ['online', '云端联机'],
                      ['solo', '单人练习'],
                    ] as const
                  ).map(([src, label]) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setHistorySource(src)}
                      className={`min-h-[28px] rounded-full border px-3 text-[12px] ${
                        historySource === src
                          ? 'border-postmark bg-postmark text-white'
                          : 'border-hairline bg-paper text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => void fetchMyHistory()}
                  disabled={historyLoading}
                  className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-ink-muted hover:text-ink disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${historyLoading ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
              </div>

              {historyError && (
                <div className="rounded-[12px] border border-postmark/40 bg-paper px-3 py-2 text-[12.5px] text-postmark">
                  {historyError}
                </div>
              )}

              {historyLoading && historyRows.length === 0 ? (
                <div className="py-6 text-center text-[12.5px] text-ink-muted">正在加载战报档案…</div>
              ) : historyRows.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-[12px] border border-hairline bg-paper px-4 py-6 text-center text-[12.5px] text-ink-muted">
                  <History className="mb-1.5 h-5 w-5 opacity-60" aria-hidden="true" />
                  <span>暂无符合条件的个人战报，前往战场打完一局即可自动归档。</span>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {historyRows.map((row) => {
                    const isDraw = row.winnerTeam === 'draw';
                    const resultLabel = row.won ? '胜利' : isDraw ? '平局' : '惜败';
                    const resultCls = row.won
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/35'
                      : isDraw
                        ? 'bg-surface text-ink-muted border-hairline'
                        : 'bg-postmark/15 text-postmark border-postmark/35';
                    return (
                      <div
                        key={row.matchId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${resultCls}`}
                          >
                            {resultLabel}
                          </span>
                          <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                            {row.source === 'online' ? '联机' : '单人'}
                          </span>
                          <span className="text-[13px] font-medium text-ink">
                            {formatSandstormModeName(row.mode, true)} · {formatSandstormMapName(row.mapId)}
                          </span>
                          <span className="tabular-nums-mono text-[12px] text-ink-muted">
                            红 {row.scoreRed} : {row.scoreBlue} 蓝
                          </span>
                          {row.isMvp && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-600 dark:text-amber-400">
                              MVP
                            </span>
                          )}
                        </div>

                        <div className="tabular-nums-mono flex flex-wrap items-center gap-3 text-[12px] text-ink-muted">
                          <span>
                            战绩 <strong className="text-ink">{row.kills}/{row.deaths}</strong>
                          </span>
                          <span>爆头 {row.headshots}</span>
                          {row.source === 'online' && <span>房号 {row.roomCode}</span>}
                          <span>{formatDateTime(row.createdAt)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
