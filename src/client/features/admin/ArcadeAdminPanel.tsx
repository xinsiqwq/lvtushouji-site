import { Fragment, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Award,
  Check,
  Crosshair,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Timer,
  Trash2,
  Trophy,
  XCircle,
} from 'lucide-react';
import {
  SANDSTORM_CHARMS,
  SANDSTORM_HONORS,
  SANDSTORM_MAPS,
  SANDSTORM_SKINS,
  formatSandstormMapName,
  formatSandstormModeName,
  type SandstormParkourTrack,
  type SandstormUnlockType,
} from '../../../shared/sandstorm-catalog';
import type {
  AdminSandstormGrantRequest,
  AdminSandstormUserItem,
  ArcadeGameId,
  ArcadeScoreEntry,
  ArenaAdminSnapshotResponse,
  ArenaLobbySummary,
  ArenaMapId,
  ArenaMatchRecord,
  ArenaPhase,
  SandstormParkourScoreEntry,
} from '../../../shared/types';
import {
  apiJson,
  closeAdminSandstormRoom,
  deleteAdminSandstormParkourScore,
  fetchAdminSandstormParkour,
  fetchAdminSandstormUsers,
  grantAdminSandstormItems,
} from '../../lib/api';
import {
  ARCADE_GAMES,
  formatArcadeDuration,
  formatArcadeScore,
  getArcadeGameMeta,
} from '../arcade/arcade-catalog';
import {
  deleteAdminArcadeScore,
  fetchAdminArcadeScores,
  formatArcadeMetaTags,
  formatArcadeTimestamp,
  resetAdminArcadeScores,
} from '../arcade/arcade-store';

type ArcadeAdminPanelProps = {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

type GameFilter = 'all' | ArcadeGameId;
type ResetConfirmScope = null | 'current' | 'all';

function createEmptyCounts(): Record<ArcadeGameId, number> {
  return {
    dino: 0,
    snake: 0,
    tetris: 0,
    '2048': 0,
    minesweeper: 0,
    'minesweeper-beginner': 0,
    'minesweeper-intermediate': 0,
    'minesweeper-expert': 0,
    breakout: 0,
  };
}

function formatScoreWithUnit(gameId: ArcadeGameId, score: number): string {
  const formatted = formatArcadeScore(gameId, score);
  const meta = getArcadeGameMeta(gameId);
  return meta.sortDirection === 'asc' ? formatted : `${formatted} ${meta.scoreUnit}`;
}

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

function getUnlockTierMeta(unlockType: SandstormUnlockType): {
  label: string;
  badgeClass: string;
  selectedBorder: string;
} {
  if (unlockType === 'admin') {
    return {
      label: '管理限定',
      badgeClass: 'border-rose-500/45 bg-rose-500/12 text-rose-600 dark:text-rose-300',
      selectedBorder: 'border-rose-500 bg-rose-500/12',
    };
  }
  if (unlockType === 'honor') {
    return {
      label: '荣耀解锁',
      badgeClass: 'border-amber-500/45 bg-amber-500/12 text-amber-700 dark:text-amber-300',
      selectedBorder: 'border-amber-500 bg-amber-500/12',
    };
  }
  return {
    label: '免费开放',
    badgeClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    selectedBorder: 'border-emerald-500 bg-emerald-500/12',
  };
}

function formatArenaPhase(phase: ArenaPhase): string {
  switch (phase) {
    case 'lobby':
      return '大厅集结';
    case 'freeze':
      return '开局准备';
    case 'live':
      return '交战中';
    case 'round_over':
      return '回合结算';
    case 'match_over':
      return '已完局';
  }
}

function formatArenaWinner(winner: ArenaMatchRecord['winnerTeam']): string {
  if (winner === 'red') return 'T 方（红）胜';
  if (winner === 'blue') return 'CT 方（蓝）胜';
  return '平局';
}

const EMPTY_ARENA_COUNTS: ArenaAdminSnapshotResponse['counts'] = {
  activeLobbies: 0,
  publicLobbies: 0,
  activeHumans: 0,
  archivedMatches: 0,
};

export function ArcadeAdminPanel({ onStatus, onError }: ArcadeAdminPanelProps) {
  const [entries, setEntries] = useState<ArcadeScoreEntry[]>([]);
  const [counts, setCounts] = useState<Record<ArcadeGameId, number>>(createEmptyCounts);
  const [filter, setFilter] = useState<GameFilter>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmScope, setConfirmScope] = useState<ResetConfirmScope>(null);
  const [resetting, setResetting] = useState(false);

  // Phase 4: SANDSTORM 3D Tactical Shooter moderation state
  const [arenaLobbies, setArenaLobbies] = useState<ArenaLobbySummary[]>([]);
  const [arenaMatches, setArenaMatches] = useState<ArenaMatchRecord[]>([]);
  const [arenaCounts, setArenaCounts] =
    useState<ArenaAdminSnapshotResponse['counts']>(EMPTY_ARENA_COUNTS);
  const [arenaLoading, setArenaLoading] = useState(true);
  const [arenaRefreshing, setArenaRefreshing] = useState(false);
  const [arenaDeletingId, setArenaDeletingId] = useState<string | null>(null);
  const [arenaClosingCode, setArenaClosingCode] = useState<string | null>(null);
  const [confirmCloseCode, setConfirmCloseCode] = useState<string | null>(null);
  const [expandedMatchId, setExpandedMatchId] = useState<string | null>(null);
  const [arenaConfirmReset, setArenaConfirmReset] = useState(false);
  const [arenaResetting, setArenaResetting] = useState(false);
  const [arenaNotice, setArenaNotice] = useState('');

  // SANDSTORM v5.0: Armory Skin / Charm / Honor Grant Governance State
  const [userSearchInput, setUserSearchInput] = useState('');
  const [userSearchActive, setUserSearchActive] = useState('');
  const [sandstormUsers, setSandstormUsers] = useState<AdminSandstormUserItem[]>([]);
  const [sandstormUsersTotal, setSandstormUsersTotal] = useState(0);
  const [sandstormUsersLoading, setSandstormUsersLoading] = useState(true);
  const [sandstormUsersRefreshing, setSandstormUsersRefreshing] = useState(false);
  const [sandstormUsersNotice, setSandstormUsersNotice] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedSkins, setSelectedSkins] = useState<string[]>([]);
  const [selectedCharms, setSelectedCharms] = useState<string[]>([]);
  const [selectedHonors, setSelectedHonors] = useState<string[]>([]);
  const [grantBusyAction, setGrantBusyAction] = useState<AdminSandstormGrantRequest['action'] | null>(
    null,
  );
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [grantFeedback, setGrantFeedback] = useState('');

  // SANDSTORM v5.0: Cloud Parkour Leaderboard Moderation State
  const [parkourMapFilter, setParkourMapFilter] = useState<ArenaMapId | 'all'>('all');
  const [parkourTrackFilter, setParkourTrackFilter] = useState<SandstormParkourTrack | 'all'>('all');
  const [parkourEntries, setParkourEntries] = useState<SandstormParkourScoreEntry[]>([]);
  const [parkourTotal, setParkourTotal] = useState(0);
  const [parkourLoading, setParkourLoading] = useState(true);
  const [parkourRefreshing, setParkourRefreshing] = useState(false);
  const [parkourDeletingId, setParkourDeletingId] = useState<string | null>(null);
  const [parkourNotice, setParkourNotice] = useState('');

  const loadScores = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      onError('');
      try {
        const res = await fetchAdminArcadeScores();
        setEntries(Array.isArray(res.entries) ? res.entries : []);
        setCounts({
          ...createEmptyCounts(),
          ...(res.counts ?? {}),
        });
      } catch (err) {
        onError(err instanceof Error ? err.message : '加载竞技榜单数据失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onError],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    onError('');

    fetchAdminArcadeScores()
      .then((res) => {
        if (!cancelled) {
          setEntries(Array.isArray(res.entries) ? res.entries : []);
          setCounts({
            ...createEmptyCounts(),
            ...(res.counts ?? {}),
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onError(err instanceof Error ? err.message : '加载竞技榜单数据失败');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [onError]);

  const loadArenaSnapshot = useCallback(async (silent = false) => {
    if (silent) {
      setArenaRefreshing(true);
    } else {
      setArenaLoading(true);
    }
    setArenaNotice('');
    try {
      const res = await apiJson<ArenaAdminSnapshotResponse>('/api/admin/arena/snapshot', {
        cache: 'no-store',
      });
      setArenaLobbies(Array.isArray(res.lobbies) ? res.lobbies : []);
      setArenaMatches(Array.isArray(res.matches) ? res.matches : []);
      setArenaCounts({
        ...EMPTY_ARENA_COUNTS,
        ...(res.counts ?? {}),
      });
    } catch (err) {
      setArenaNotice(err instanceof Error ? err.message : '加载沙暴行动 · SANDSTORM 数据失败');
    } finally {
      setArenaLoading(false);
      setArenaRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setArenaLoading(true);
    setArenaNotice('');
    apiJson<ArenaAdminSnapshotResponse>('/api/admin/arena/snapshot', {
      cache: 'no-store',
    })
      .then((res) => {
        if (cancelled) return;
        setArenaLobbies(Array.isArray(res.lobbies) ? res.lobbies : []);
        setArenaMatches(Array.isArray(res.matches) ? res.matches : []);
        setArenaCounts({
          ...EMPTY_ARENA_COUNTS,
          ...(res.counts ?? {}),
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setArenaNotice(err instanceof Error ? err.message : '加载沙暴行动 · SANDSTORM 数据失败');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setArenaLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleDeleteArenaMatch = async (match: ArenaMatchRecord) => {
    if (arenaDeletingId) return;
    setArenaDeletingId(match.id);
    onError('');
    try {
      await apiJson<{ ok: true; id: string }>(
        `/api/admin/arena/matches/${encodeURIComponent(match.id)}`,
        { method: 'DELETE' },
      );
      setArenaMatches((prev) => prev.filter((item) => item.id !== match.id));
      setArenaCounts((prev) => ({
        ...prev,
        archivedMatches: Math.max(0, prev.archivedMatches - 1),
      }));
      onStatus(`已删除沙暴行动战报（房号 ${match.roomCode} · MVP ${match.mvpName}）。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除沙暴行动战报失败');
    } finally {
      setArenaDeletingId(null);
    }
  };

  const handleConfirmResetArenaMatches = async () => {
    if (arenaResetting) return;
    setArenaResetting(true);
    onError('');
    try {
      const res = await apiJson<{ ok: true; deleted: number }>('/api/admin/arena/matches/reset', {
        method: 'POST',
        json: { all: true },
      });
      setArenaConfirmReset(false);
      await loadArenaSnapshot(true);
      onStatus(`已清空沙暴行动全部战报归档，共移除 ${res.deleted} 条记录。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '清空沙暴行动战报归档失败');
    } finally {
      setArenaResetting(false);
    }
  };

  const handleCloseArenaRoom = async (lobby: ArenaLobbySummary) => {
    if (arenaClosingCode) return;
    setArenaClosingCode(lobby.code);
    onError('');
    try {
      await closeAdminSandstormRoom(lobby.code, '管理员后台强制关闭');
      await loadArenaSnapshot(true);
      onStatus(`已强制关闭沙暴行动房间 ${lobby.code}。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '强制关闭沙暴行动房间失败');
    } finally {
      setArenaClosingCode(null);
    }
  };

  // Load Sandstorm users for Armory Skins/Charms/Honors governance
  const loadSandstormUsers = useCallback(async (query: string, silent = false) => {
    if (silent) {
      setSandstormUsersRefreshing(true);
    } else {
      setSandstormUsersLoading(true);
    }
    setSandstormUsersNotice('');
    try {
      const res = await fetchAdminSandstormUsers({ q: query, limit: 30 });
      const list = Array.isArray(res.users) ? res.users : [];
      setSandstormUsers(list);
      setSandstormUsersTotal(typeof res.total === 'number' ? res.total : list.length);
      setSelectedUserId((prev) => {
        if (prev && list.some((u) => u.userId === prev)) return prev;
        return list[0]?.userId ?? null;
      });
    } catch (err) {
      setSandstormUsersNotice(
        err instanceof Error ? err.message : '加载沙暴行动玩家授权列表失败',
      );
    } finally {
      setSandstormUsersLoading(false);
      setSandstormUsersRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadSandstormUsers(userSearchActive, false);
  }, [loadSandstormUsers, userSearchActive]);

  const handleSearchUsersSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setConfirmRevokeAll(false);
    setGrantFeedback('');
    setUserSearchActive(userSearchInput.trim());
  };

  const selectedSandstormUser = useMemo(
    () => sandstormUsers.find((u) => u.userId === selectedUserId) ?? null,
    [sandstormUsers, selectedUserId],
  );

  const toggleSelection = (
    list: string[],
    setter: (next: string[]) => void,
    id: string,
  ) => {
    setter(list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  };

  const handleSelectExclusiveItems = () => {
    setSelectedSkins(SANDSTORM_SKINS.filter((s) => s.unlockType !== 'free').map((s) => s.id));
    setSelectedCharms(SANDSTORM_CHARMS.filter((c) => c.unlockType !== 'free').map((c) => c.id));
    setSelectedHonors(SANDSTORM_HONORS.map((h) => h.id));
  };

  const handleClearSelections = () => {
    setSelectedSkins([]);
    setSelectedCharms([]);
    setSelectedHonors([]);
  };

  const selectedTotalCount =
    selectedSkins.length + selectedCharms.length + selectedHonors.length;

  const handleGrantAction = async (action: AdminSandstormGrantRequest['action']) => {
    if (!selectedSandstormUser || grantBusyAction) return;
    if ((action === 'grant' || action === 'revoke') && selectedTotalCount === 0) {
      onError('请先勾选至少一项涂装、挂件或荣耀铭印。');
      return;
    }

    setGrantBusyAction(action);
    setGrantFeedback('');
    onError('');
    try {
      const payload: AdminSandstormGrantRequest = {
        userId: selectedSandstormUser.userId,
        action,
        ...(action === 'grant' || action === 'revoke'
          ? {
              skins: selectedSkins,
              charms: selectedCharms,
              honors: selectedHonors,
            }
          : {}),
      };
      const res = await grantAdminSandstormItems(payload);
      setSandstormUsers((prev) =>
        prev.map((u) =>
          u.userId === res.userId
            ? {
                ...u,
                unlockedItems: res.unlockedItems,
                effectiveUnlocked: res.effectiveUnlocked,
              }
            : u,
        ),
      );
      setConfirmRevokeAll(false);

      const actionLabel =
        action === 'grant'
          ? `已为「${selectedSandstormUser.displayName}」授予 ${selectedTotalCount} 项选中涂装/挂件/荣耀。`
          : action === 'grant_all'
            ? `已为「${selectedSandstormUser.displayName}」一键全解锁全部 18 款涂装、6 款挂件与荣耀铭印。`
            : action === 'revoke'
              ? `已从「${selectedSandstormUser.displayName}」撤回 ${selectedTotalCount} 项选中授权。`
              : `已清空「${selectedSandstormUser.displayName}」的全部管理员授予项。`;
      setGrantFeedback(actionLabel);
      onStatus(actionLabel);
      void loadSandstormUsers(userSearchActive, true);
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新玩家沙暴皮肤/荣耀授权失败');
    } finally {
      setGrantBusyAction(null);
    }
  };

  // Load Parkour Cloud Leaderboard for Moderation
  const loadParkourScores = useCallback(
    async (silent = false) => {
      if (silent) {
        setParkourRefreshing(true);
      } else {
        setParkourLoading(true);
      }
      setParkourNotice('');
      try {
        const res = await fetchAdminSandstormParkour({
          map: parkourMapFilter,
          track: parkourTrackFilter,
          limit: 60,
        });
        const list = Array.isArray(res.entries) ? res.entries : [];
        setParkourEntries(list);
        setParkourTotal(typeof res.total === 'number' ? res.total : list.length);
      } catch (err) {
        setParkourNotice(err instanceof Error ? err.message : '加载跑酷云端竞速榜失败');
      } finally {
        setParkourLoading(false);
        setParkourRefreshing(false);
      }
    },
    [parkourMapFilter, parkourTrackFilter],
  );

  useEffect(() => {
    void loadParkourScores(false);
  }, [loadParkourScores]);

  const handleDeleteParkourEntry = async (entry: SandstormParkourScoreEntry) => {
    if (parkourDeletingId) return;
    setParkourDeletingId(entry.id);
    onError('');
    try {
      await deleteAdminSandstormParkourScore(entry.id);
      setParkourEntries((prev) => prev.filter((item) => item.id !== entry.id));
      setParkourTotal((prev) => Math.max(0, prev - 1));
      onStatus(
        `已删除玩家「${entry.displayName || entry.username}」的跑酷竞速成绩（${formatParkourTime(entry.timeMs)}）。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除跑酷竞速成绩失败');
    } finally {
      setParkourDeletingId(null);
    }
  };

  const totalCount = useMemo(
    () => ARCADE_GAMES.reduce((sum, game) => sum + (counts[game.id] ?? 0), 0),
    [counts],
  );

  const filteredEntries = useMemo(() => {
    if (filter === 'all') return entries;
    return entries.filter((entry) => entry.gameId === filter);
  }, [entries, filter]);

  const rankByEntryId = useMemo(() => {
    const perGameRank: Record<ArcadeGameId, number> = createEmptyCounts();
    const map = new Map<string, number>();
    for (const entry of entries) {
      const nextRank = (perGameRank[entry.gameId] ?? 0) + 1;
      perGameRank[entry.gameId] = nextRank;
      map.set(entry.id, nextRank);
    }
    return map;
  }, [entries]);

  const currentGameMeta = filter === 'all' ? null : getArcadeGameMeta(filter);
  const currentFilterCount = filter === 'all' ? totalCount : (counts[filter] ?? 0);

  const handleSelectFilter = (next: GameFilter) => {
    setFilter(next);
    setConfirmScope(null);
  };

  const handleDeleteEntry = async (entry: ArcadeScoreEntry) => {
    if (deletingId) return;
    setDeletingId(entry.id);
    onError('');
    try {
      await deleteAdminArcadeScore(entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      setCounts((prev) => ({
        ...prev,
        [entry.gameId]: Math.max(0, (prev[entry.gameId] ?? 0) - 1),
      }));
      const meta = getArcadeGameMeta(entry.gameId);
      onStatus(`已删除「${meta.shortName}」榜单中玩家「${entry.playerName}」的成绩纪录。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除榜单纪录失败');
    } finally {
      setDeletingId(null);
    }
  };

  const handleConfirmReset = async () => {
    if (!confirmScope || resetting) return;
    if (confirmScope === 'current' && filter === 'all') return;

    setResetting(true);
    onError('');
    try {
      const payload =
        confirmScope === 'all' ? { all: true } : { gameId: filter as ArcadeGameId };
      const res = await resetAdminArcadeScores(payload);
      setConfirmScope(null);
      await loadScores(true);
      if (confirmScope === 'all') {
        onStatus(`已清空全部竞技榜单，共移除 ${res.deleted} 条纪录。`);
      } else if (currentGameMeta) {
        onStatus(`已清空「${currentGameMeta.name}」榜单，共移除 ${res.deleted} 条纪录。`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '清空榜单失败');
    } finally {
      setResetting(false);
    }
  };

  return (
    <section aria-label="竞技榜单管理" className="space-y-5">
      {/* Header & Overview Card */}
      <div className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="m-0 flex items-center gap-2 text-[18px] font-semibold text-ink">
              <Trophy className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
              <span>火星游乐竞技场 · 全站榜单管理</span>
            </h2>
            <p className="mt-1.5 mb-0 text-[13.5px] text-ink-muted">
              当前共保存{' '}
              <span className="tabular-nums-mono font-medium text-ink">{totalCount}</span>{' '}
              条有效成绩纪录（每个游戏保留前 50 名）；支持按游戏筛选、逐条清理异常成绩或清空榜单。
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loadScores(true)}
            disabled={loading || refreshing}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[13px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw
              className={['h-3.5 w-3.5', loading || refreshing ? 'animate-spin' : ''].join(' ')}
              aria-hidden="true"
            />
            <span>刷新榜单</span>
          </button>
        </div>

        {/* Game Filter Pills */}
        <div
          role="group"
          aria-label="按游戏筛选榜单"
          className="mt-5 flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            onClick={() => handleSelectFilter('all')}
            aria-pressed={filter === 'all'}
            className={[
              'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13px] transition-colors',
              filter === 'all'
                ? 'bg-cta-bg font-medium text-cta-text'
                : 'border border-hairline bg-paper text-ink-muted hover:bg-surface-hover hover:text-ink',
            ].join(' ')}
          >
            <span>全部</span>
            <span className="tabular-nums-mono text-[11.5px] opacity-80">{totalCount}</span>
          </button>

          {ARCADE_GAMES.map((game) => {
            const active = filter === game.id;
            const count = counts[game.id] ?? 0;
            return (
              <button
                key={game.id}
                type="button"
                onClick={() => handleSelectFilter(game.id)}
                aria-pressed={active}
                className={[
                  'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13px] transition-colors',
                  active
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'border border-hairline bg-paper text-ink-muted hover:bg-surface-hover hover:text-ink',
                ].join(' ')}
              >
                <span>{game.shortName}</span>
                <span className="tabular-nums-mono text-[11.5px] opacity-80">{count}</span>
              </button>
            );
          })}
        </div>

        {/* Bulk Reset Bar with 2-Step Inline Confirmation */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
          <div className="text-[12.5px] text-ink-muted">
            当前视图：
            <span className="font-medium text-ink">
              {currentGameMeta ? currentGameMeta.name : '全部 6 款游戏'}
            </span>
            {' · '}
            <span className="tabular-nums-mono font-medium text-ink">{filteredEntries.length}</span>{' '}
            条纪录
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {confirmScope ? (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2 text-[12.5px]"
              >
                <span className="text-postmark">
                  {confirmScope === 'all'
                    ? `确认清空全部 6 款游戏的 ${totalCount} 条纪录？此操作不可撤销。`
                    : `确认清空「${currentGameMeta?.name ?? ''}」的 ${currentFilterCount} 条纪录？`}
                </span>
                <button
                  type="button"
                  onClick={() => void handleConfirmReset()}
                  disabled={resetting}
                  className="rounded-full bg-postmark px-3 py-1 text-[12px] font-medium text-cta-text transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {resetting ? '清空中…' : '确认清空'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmScope(null)}
                  disabled={resetting}
                  className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
                >
                  取消
                </button>
              </div>
            ) : (
              <>
                {filter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setConfirmScope('current')}
                    disabled={currentFilterCount === 0 || loading}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-postmark transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>清空当前游戏榜单</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setConfirmScope('all')}
                  disabled={totalCount === 0 || loading}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-postmark transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>清空全部榜单</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Entries Table / Mobile Cards */}
      <div className="rounded-[20px] border border-hairline bg-surface p-4 sm:p-5">
        {loading ? (
          <div className="py-10 text-center text-[13.5px] text-ink-muted">正在加载榜单纪录……</div>
        ) : filteredEntries.length === 0 ? (
          <div className="rounded-[14px] border border-hairline bg-paper px-4 py-10 text-center text-[13.5px] text-ink-muted">
            当前筛选条件下暂无上榜纪录。
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-[13.5px]">
                <thead>
                  <tr className="border-b border-hairline text-[12px] font-medium text-ink-muted">
                    <th className="py-2.5 pr-3 pl-2">名次</th>
                    <th className="px-3 py-2.5">游戏</th>
                    <th className="px-3 py-2.5">玩家代号</th>
                    <th className="px-3 py-2.5 text-right">成绩</th>
                    <th className="px-3 py-2.5">对局详情</th>
                    <th className="px-3 py-2.5">提交时间</th>
                    <th className="px-3 py-2.5">访客前缀</th>
                    <th className="py-2.5 pr-2 pl-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {filteredEntries.map((entry) => {
                    const meta = getArcadeGameMeta(entry.gameId);
                    const rank = rankByEntryId.get(entry.id) ?? 0;
                    const tags = formatArcadeMetaTags(entry.gameId, entry.meta);
                    const isDeleting = deletingId === entry.id;

                    return (
                      <tr
                        key={entry.id}
                        className="transition-colors hover:bg-paper/70"
                      >
                        <td className="tabular-nums-mono py-3 pr-3 pl-2 text-[12.5px] text-ink-muted">
                          #{rank}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <span className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[12px] text-ink">
                            {meta.shortName}
                          </span>
                        </td>
                        <td className="max-w-[180px] truncate px-3 py-3 font-medium text-ink">
                          {entry.playerName}
                        </td>
                        <td className="tabular-nums-mono px-3 py-3 text-right font-semibold whitespace-nowrap text-ink">
                          {formatScoreWithUnit(entry.gameId, entry.score)}
                        </td>
                        <td className="px-3 py-3 text-[12px] text-ink-muted">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {entry.durationMs > 0 && meta.sortDirection !== 'asc' && (
                              <span className="tabular-nums-mono rounded-full bg-paper px-2 py-0.5">
                                {formatArcadeDuration(entry.durationMs)}
                              </span>
                            )}
                            {tags.length > 0 ? (
                              tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded-full bg-paper px-2 py-0.5"
                                >
                                  {tag}
                                </span>
                              ))
                            ) : entry.durationMs <= 0 || meta.sortDirection === 'asc' ? (
                              <span>—</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="tabular-nums-mono px-3 py-3 text-[12px] whitespace-nowrap text-ink-muted">
                          {formatArcadeTimestamp(entry.createdAt)}
                        </td>
                        <td className="tabular-nums-mono px-3 py-3 text-[12px] whitespace-nowrap text-ink-muted">
                          {entry.visitorPrefix || '—'}
                        </td>
                        <td className="py-3 pr-2 pl-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void handleDeleteEntry(entry)}
                            disabled={isDeleting}
                            aria-label={`删除 ${entry.playerName} 的成绩`}
                            className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-postmark transition-colors hover:bg-surface-hover disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{isDeleting ? '删除中…' : '删除'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="space-y-3 md:hidden">
              {filteredEntries.map((entry) => {
                const meta = getArcadeGameMeta(entry.gameId);
                const rank = rankByEntryId.get(entry.id) ?? 0;
                const tags = formatArcadeMetaTags(entry.gameId, entry.meta);
                const isDeleting = deletingId === entry.id;

                return (
                  <article
                    key={entry.id}
                    className="rounded-[14px] border border-hairline bg-paper p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="tabular-nums-mono text-[12px] font-medium text-ink-muted">
                            #{rank}
                          </span>
                          <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11.5px] text-ink">
                            {meta.shortName}
                          </span>
                          <span className="truncate text-[14px] font-medium text-ink">
                            {entry.playerName}
                          </span>
                        </div>
                        <div className="tabular-nums-mono mt-1 text-[15px] font-semibold text-accent">
                          {formatScoreWithUnit(entry.gameId, entry.score)}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleDeleteEntry(entry)}
                        disabled={isDeleting}
                        aria-label={`删除 ${entry.playerName} 的成绩`}
                        className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark transition-colors hover:bg-surface-hover disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isDeleting ? '删除中…' : '删除'}</span>
                      </button>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                      <span className="tabular-nums-mono">
                        {formatArcadeTimestamp(entry.createdAt)}
                      </span>
                      <span className="tabular-nums-mono">
                        访客 {entry.visitorPrefix || '—'}
                      </span>
                      {tags.map((tag) => (
                        <span key={tag} className="rounded-full bg-surface px-2 py-0.5">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* SANDSTORM v5.0: Armory Skins, Charms & Honors Governance */}
      <div className="space-y-4 pt-2">
        <div className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="m-0 flex items-center gap-2 text-[18px] font-semibold text-ink">
                <Sparkles className="h-5 w-5 shrink-0 text-postmark" aria-hidden="true" />
                <span>沙暴行动 · 军械皮肤与荣耀授权管理</span>
              </h2>
              <p className="mt-1.5 mb-0 text-[13.5px] text-ink-muted">
                按用户名检索已注册特勤玩家，可视化定向发放、一键全解锁或回收全库 18 款武器涂装、6 款 3D 挂件与 6 枚荣耀铭印；变更实时写入 D1 并同步至游戏终端。
              </p>
            </div>

            <button
              type="button"
              onClick={() => void loadSandstormUsers(userSearchActive, true)}
              disabled={sandstormUsersLoading || sandstormUsersRefreshing}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[13px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={[
                  'h-3.5 w-3.5',
                  sandstormUsersLoading || sandstormUsersRefreshing ? 'animate-spin' : '',
                ].join(' ')}
                aria-hidden="true"
              />
              <span>刷新玩家</span>
            </button>
          </div>

          {/* Search Bar */}
          <form
            onSubmit={handleSearchUsersSubmit}
            className="mt-4 flex flex-wrap items-center gap-2"
          >
            <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-full border border-hairline-strong bg-paper px-3.5 py-1.5 focus-within:border-accent">
              <Search className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <input
                type="text"
                value={userSearchInput}
                onChange={(e) => setUserSearchInput(e.target.value)}
                placeholder="输入用户名或昵称检索玩家（留空显示最近活跃玩家）"
                aria-label="按用户名检索沙暴玩家"
                className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-muted"
              />
            </div>
            <button
              type="submit"
              className="inline-flex min-h-[38px] cursor-pointer items-center rounded-full bg-cta-bg px-4 text-[13px] font-medium text-cta-text transition-opacity hover:opacity-90"
            >
              检索玩家
            </button>
            {userSearchActive && (
              <button
                type="button"
                onClick={() => {
                  setUserSearchInput('');
                  setUserSearchActive('');
                }}
                className="inline-flex min-h-[38px] cursor-pointer items-center rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-ink-muted hover:text-ink"
              >
                清除筛选
              </button>
            )}
            <span className="tabular-nums-mono text-[12px] text-ink-muted">
              匹配 {sandstormUsersTotal} 名玩家
            </span>
          </form>

          {sandstormUsersNotice && (
            <p
              role="alert"
              className="mt-3 mb-0 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px] text-postmark"
            >
              {sandstormUsersNotice}
            </p>
          )}

          {/* Two-Column Governance Grid: User Directory + Visual Grant Selector */}
          <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-12">
            {/* Left: User List */}
            <div className="space-y-2 xl:col-span-5">
              <div className="text-[12.5px] font-medium text-ink-muted">
                玩家档案列表（点击选择授权对象）
              </div>
              {sandstormUsersLoading ? (
                <div className="rounded-[14px] border border-hairline bg-paper px-4 py-8 text-center text-[13px] text-ink-muted">
                  正在检索注册玩家……
                </div>
              ) : sandstormUsers.length === 0 ? (
                <div className="rounded-[14px] border border-hairline bg-paper px-4 py-8 text-center text-[13px] text-ink-muted">
                  未找到匹配的注册玩家。
                </div>
              ) : (
                <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
                  {sandstormUsers.map((u) => {
                    const isSelected = u.userId === selectedUserId;
                    const adminSkinCnt = u.unlockedItems?.adminGranted?.skins?.length ?? 0;
                    const adminCharmCnt = u.unlockedItems?.adminGranted?.charms?.length ?? 0;
                    const adminHonorCnt = u.unlockedItems?.adminGranted?.honors?.length ?? 0;
                    const effSkins = u.effectiveUnlocked?.skins?.length ?? 0;
                    const effCharms = u.effectiveUnlocked?.charms?.length ?? 0;
                    const effHonors = u.effectiveUnlocked?.honors?.length ?? 0;

                    return (
                      <button
                        key={u.userId}
                        type="button"
                        onClick={() => {
                          setSelectedUserId(u.userId);
                          setConfirmRevokeAll(false);
                          setGrantFeedback('');
                        }}
                        aria-pressed={isSelected}
                        className={[
                          'w-full cursor-pointer rounded-[14px] border p-3 text-left transition-colors',
                          isSelected
                            ? 'border-accent bg-paper shadow-xs'
                            : 'border-hairline bg-paper/70 hover:border-hairline-strong hover:bg-paper',
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-ink">
                              {u.displayName}
                            </span>
                            <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                              @{u.username}
                            </span>
                            {u.role === 'admin' && (
                              <span className="inline-flex items-center gap-0.5 rounded-full border border-rose-500/40 bg-rose-500/12 px-1.5 py-0 text-[10px] font-medium text-rose-600 dark:text-rose-300">
                                <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
                                管理员
                              </span>
                            )}
                            {u.status === 'banned' && (
                              <span className="rounded-full bg-postmark/15 px-1.5 py-0 text-[10px] font-medium text-postmark">
                                已封禁
                              </span>
                            )}
                          </div>
                          <span
                            className="shrink-0 rounded-full border px-2 py-0 text-[10.5px] font-semibold"
                            style={{
                              color: u.rank.color,
                              borderColor: `${u.rank.color}55`,
                              backgroundColor: `${u.rank.color}16`,
                            }}
                          >
                            {u.rank.name}
                          </span>
                        </div>

                        <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                          <span>击杀 {u.totalKills}</span>
                          <span>天梯 {u.onlineRating}</span>
                          <span>跑酷 {formatParkourTime(u.parkourBestMs)}</span>
                        </div>

                        <div className="tabular-nums-mono mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                          <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-ink">
                            涂装 {effSkins}/{SANDSTORM_SKINS.length}
                          </span>
                          <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-ink">
                            挂件 {effCharms}/{SANDSTORM_CHARMS.length}
                          </span>
                          <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-ink">
                            荣耀 {effHonors}
                          </span>
                          {adminSkinCnt + adminCharmCnt + adminHonorCnt > 0 && (
                            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                              管理特授 {adminSkinCnt + adminCharmCnt + adminHonorCnt}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right: Visual Grant & Revoke Workbench */}
            <div className="rounded-[16px] border border-hairline bg-paper p-4 xl:col-span-7">
              {!selectedSandstormUser ? (
                <div className="py-16 text-center text-[13px] text-ink-muted">
                  请先在左侧选择一名注册玩家以配置其涂装、挂件与荣耀授权。
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Selected User Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-semibold text-ink">
                          {selectedSandstormUser.displayName}
                        </span>
                        <span className="tabular-nums-mono text-[12px] text-ink-muted">
                          @{selectedSandstormUser.username}
                        </span>
                        {selectedSandstormUser.role === 'admin' && (
                          <span className="rounded-full border border-rose-500/40 bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-300">
                            管理员账号（默认自动解锁全图鉴）
                          </span>
                        )}
                      </div>
                      <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                        军衔 {selectedSandstormUser.rank.name}（{selectedSandstormUser.totalXp} XP）·
                        总击杀 {selectedSandstormUser.totalKills} · 跑酷最佳{' '}
                        {formatParkourTime(selectedSandstormUser.parkourBestMs)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleSelectExclusiveItems}
                        className="min-h-[28px] cursor-pointer rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                      >
                        勾选全部荣耀/限定
                      </button>
                      <button
                        type="button"
                        onClick={handleClearSelections}
                        disabled={selectedTotalCount === 0}
                        className="min-h-[28px] cursor-pointer rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted hover:text-ink disabled:opacity-45"
                      >
                        清空勾选
                      </button>
                    </div>
                  </div>

                  {/* Legend */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-ink-muted">分级图例：</span>
                    {(['free', 'honor', 'admin'] as const).map((tier) => {
                      const meta = getUnlockTierMeta(tier);
                      return (
                        <span
                          key={tier}
                          className={`rounded-full border px-2 py-0.5 font-medium ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                      );
                    })}
                    <span className="ml-auto tabular-nums-mono text-ink-muted">
                      已勾选 {selectedTotalCount} 项
                    </span>
                  </div>

                  {/* All 18 Skins Selector */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-[12.5px] font-medium text-ink">
                      <span>武器涂装（{SANDSTORM_SKINS.length} 款）</span>
                      <span className="tabular-nums-mono text-[11px] text-ink-muted">
                        已选中 {selectedSkins.length} 款
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {SANDSTORM_SKINS.map((skin) => {
                        const checked = selectedSkins.includes(skin.id);
                        const tierMeta = getUnlockTierMeta(skin.unlockType);
                        const isOwned =
                          selectedSandstormUser.effectiveUnlocked?.skins?.includes(skin.id) ??
                          false;
                        const isAdminGranted =
                          selectedSandstormUser.unlockedItems?.adminGranted?.skins?.includes(
                            skin.id,
                          ) ?? false;

                        return (
                          <label
                            key={skin.id}
                            title={`${skin.name} (${skin.en}) — ${skin.unlockHint}`}
                            className={[
                              'flex cursor-pointer items-center gap-2 rounded-[11px] border px-2.5 py-1.5 text-[11.5px] transition-colors select-none',
                              checked
                                ? tierMeta.selectedBorder
                                : 'border-hairline bg-surface/75 hover:border-hairline-strong hover:bg-surface',
                            ].join(' ')}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelection(selectedSkins, setSelectedSkins, skin.id)
                              }
                              className="sr-only"
                            />
                            <span
                              aria-hidden="true"
                              className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border border-white/25"
                              style={{ background: skin.swatch }}
                            >
                              {checked && (
                                <Check className="h-3 w-3 text-white drop-shadow" strokeWidth={3} />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                <span className="truncate font-medium text-ink">{skin.name}</span>
                                {skin.style === 'shader' && (
                                  <span className="shrink-0 text-[9.5px] text-amber-500">动态</span>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[9.5px]">
                                <span
                                  className={`rounded border px-1 py-0 ${tierMeta.badgeClass}`}
                                >
                                  {tierMeta.label}
                                </span>
                                {isAdminGranted ? (
                                  <span className="rounded bg-amber-500/20 px-1 text-amber-700 dark:text-amber-300">
                                    已特授
                                  </span>
                                ) : isOwned ? (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    已解锁
                                  </span>
                                ) : (
                                  <span className="text-ink-muted">未解锁</span>
                                )}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* All 6 Charms Selector */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-[12.5px] font-medium text-ink">
                      <span>3D 战术挂件（{SANDSTORM_CHARMS.length} 款）</span>
                      <span className="tabular-nums-mono text-[11px] text-ink-muted">
                        已选中 {selectedCharms.length} 款
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {SANDSTORM_CHARMS.map((charm) => {
                        const checked = selectedCharms.includes(charm.id);
                        const tierMeta = getUnlockTierMeta(charm.unlockType);
                        const isOwned =
                          selectedSandstormUser.effectiveUnlocked?.charms?.includes(charm.id) ??
                          false;
                        const isAdminGranted =
                          selectedSandstormUser.unlockedItems?.adminGranted?.charms?.includes(
                            charm.id,
                          ) ?? false;

                        return (
                          <label
                            key={charm.id}
                            title={`${charm.name} (${charm.en}) — ${charm.unlockHint}`}
                            className={[
                              'flex cursor-pointer items-center gap-2 rounded-[11px] border px-2.5 py-1.5 text-[11.5px] transition-colors select-none',
                              checked
                                ? tierMeta.selectedBorder
                                : 'border-hairline bg-surface/75 hover:border-hairline-strong hover:bg-surface',
                            ].join(' ')}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelection(selectedCharms, setSelectedCharms, charm.id)
                              }
                              className="sr-only"
                            />
                            <span
                              aria-hidden="true"
                              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                              style={{
                                borderColor: `${charm.color}88`,
                                backgroundColor: checked ? charm.color : `${charm.color}22`,
                              }}
                            >
                              {checked && <Check className="h-2.5 w-2.5 text-white" strokeWidth={3} />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-ink">{charm.name}</div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[9.5px]">
                                <span
                                  className={`rounded border px-1 py-0 ${tierMeta.badgeClass}`}
                                >
                                  {tierMeta.label}
                                </span>
                                {isAdminGranted ? (
                                  <span className="rounded bg-amber-500/20 px-1 text-amber-700 dark:text-amber-300">
                                    已特授
                                  </span>
                                ) : isOwned ? (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    已解锁
                                  </span>
                                ) : (
                                  <span className="text-ink-muted">未解锁</span>
                                )}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* All 6 Honors Selector */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-[12.5px] font-medium text-ink">
                      <span>荣耀铭印（{SANDSTORM_HONORS.length} 枚）</span>
                      <span className="tabular-nums-mono text-[11px] text-ink-muted">
                        已选中 {selectedHonors.length} 枚
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {SANDSTORM_HONORS.map((honor) => {
                        const checked = selectedHonors.includes(honor.id);
                        const tierMeta = getUnlockTierMeta(honor.unlockType);
                        const isOwned =
                          selectedSandstormUser.effectiveUnlocked?.honors?.includes(honor.id) ??
                          false;
                        const isAdminGranted =
                          selectedSandstormUser.unlockedItems?.adminGranted?.honors?.includes(
                            honor.id,
                          ) ?? false;

                        return (
                          <label
                            key={honor.id}
                            title={`${honor.name} — ${honor.description}`}
                            className={[
                              'flex cursor-pointer items-center gap-2 rounded-[11px] border px-2.5 py-1.5 text-[11.5px] transition-colors select-none',
                              checked
                                ? tierMeta.selectedBorder
                                : 'border-hairline bg-surface/75 hover:border-hairline-strong hover:bg-surface',
                            ].join(' ')}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelection(selectedHonors, setSelectedHonors, honor.id)
                              }
                              className="sr-only"
                            />
                            <Award
                              className="h-4 w-4 shrink-0"
                              style={{ color: checked ? honor.color : undefined }}
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-ink">{honor.name}</div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[9.5px]">
                                <span
                                  className={`rounded border px-1 py-0 ${tierMeta.badgeClass}`}
                                >
                                  {tierMeta.label}
                                </span>
                                {isAdminGranted ? (
                                  <span className="rounded bg-amber-500/20 px-1 text-amber-700 dark:text-amber-300">
                                    已特授
                                  </span>
                                ) : isOwned ? (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    已拥有
                                  </span>
                                ) : (
                                  <span className="text-ink-muted">未拥有</span>
                                )}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Governance Action Bar */}
                  <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-3.5">
                    <button
                      type="button"
                      onClick={() => void handleGrantAction('grant')}
                      disabled={Boolean(grantBusyAction) || selectedTotalCount === 0}
                      className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span>
                        {grantBusyAction === 'grant' ? '授予中…' : `授予选中项 (${selectedTotalCount})`}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleGrantAction('grant_all')}
                      disabled={Boolean(grantBusyAction)}
                      className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/12 px-4 text-[12.5px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 disabled:opacity-45 dark:text-amber-300"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{grantBusyAction === 'grant_all' ? '全解锁中…' : '一键全解锁'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleGrantAction('revoke')}
                      disabled={Boolean(grantBusyAction) || selectedTotalCount === 0}
                      className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-[12.5px] text-postmark transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <span>{grantBusyAction === 'revoke' ? '撤回中…' : '撤回选中项'}</span>
                    </button>

                    {confirmRevokeAll ? (
                      <div
                        role="alert"
                        className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-postmark/45 bg-surface px-3 py-1 text-[12px]"
                      >
                        <span className="text-postmark">确认清空该玩家全部管理员授予？</span>
                        <button
                          type="button"
                          onClick={() => void handleGrantAction('revoke_all')}
                          disabled={Boolean(grantBusyAction)}
                          className="cursor-pointer rounded-full bg-postmark px-2.5 py-0.5 text-[11.5px] font-medium text-cta-text disabled:opacity-50"
                        >
                          {grantBusyAction === 'revoke_all' ? '清空中…' : '确认'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeAll(false)}
                          className="cursor-pointer rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRevokeAll(true)}
                        disabled={Boolean(grantBusyAction)}
                        className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-surface px-4 text-[12.5px] text-ink-muted transition-colors hover:border-postmark/40 hover:text-postmark disabled:opacity-45"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>清空管理员授予</span>
                      </button>
                    )}
                  </div>

                  {grantFeedback && (
                    <div
                      role="status"
                      className="rounded-[12px] border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-[12.5px] text-emerald-700 dark:text-emerald-300"
                    >
                      {grantFeedback}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* SANDSTORM v5.0: Parkour Cloud Leaderboard Moderation */}
      <div className="space-y-4 pt-2">
        <div className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="m-0 flex items-center gap-2 text-[18px] font-semibold text-ink">
                <Timer className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
                <span>身法跑酷云端竞速榜审核</span>
              </h2>
              <p className="mt-1.5 mb-0 text-[13.5px] text-ink-muted">
                检视星环身法圣殿等赛道云端通关成绩（共{' '}
                <span className="tabular-nums-mono font-medium text-ink">{parkourTotal}</span>{' '}
                条），支持按地图/赛道筛选并一键清理异常速通记录。
              </p>
            </div>

            <button
              type="button"
              onClick={() => void loadParkourScores(true)}
              disabled={parkourLoading || parkourRefreshing}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[13px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={[
                  'h-3.5 w-3.5',
                  parkourLoading || parkourRefreshing ? 'animate-spin' : '',
                ].join(' ')}
                aria-hidden="true"
              />
              <span>刷新跑酷榜</span>
            </button>
          </div>

          {/* Parkour Filter Strip */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', '全部赛道'],
                  ['hardcore', '硬核手跳'],
                  ['autobhop', 'Auto-Bhop'],
                ] as const
              ).map(([trk, label]) => (
                <button
                  key={trk}
                  type="button"
                  onClick={() => setParkourTrackFilter(trk)}
                  aria-pressed={parkourTrackFilter === trk}
                  className={[
                    'min-h-[32px] cursor-pointer rounded-full px-3 text-[12.5px] transition-colors',
                    parkourTrackFilter === trk
                      ? 'bg-cta-bg font-medium text-cta-text'
                      : 'border border-hairline bg-paper text-ink-muted hover:text-ink',
                  ].join(' ')}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              aria-label="按地图筛选跑酷成绩"
              value={parkourMapFilter}
              onChange={(e) => setParkourMapFilter(e.target.value as ArenaMapId | 'all')}
              className="min-h-[32px] rounded-full border border-hairline bg-paper px-3 text-[12.5px] text-ink outline-none"
            >
              <option value="all">全部地图</option>
              {SANDSTORM_MAPS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>

          {parkourNotice && (
            <p
              role="alert"
              className="mt-3 mb-0 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px] text-postmark"
            >
              {parkourNotice}
            </p>
          )}

          <div className="mt-4">
            {parkourLoading ? (
              <div className="py-8 text-center text-[13px] text-ink-muted">
                正在读取跑酷云端竞速成绩……
              </div>
            ) : parkourEntries.length === 0 ? (
              <div className="rounded-[14px] border border-hairline bg-paper px-4 py-8 text-center text-[13px] text-ink-muted">
                当前筛选条件下暂无云端跑酷通关记录。
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-hairline text-[12px] font-medium text-ink-muted">
                        <th className="py-2 pr-3 pl-2">名次</th>
                        <th className="px-3 py-2">玩家</th>
                        <th className="px-3 py-2">地图 / 赛道</th>
                        <th className="px-3 py-2 text-right">通关用时</th>
                        <th className="px-3 py-2 text-right">存点 / 峰值速度</th>
                        <th className="px-3 py-2">提交时间</th>
                        <th className="py-2 pr-2 pl-3 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {parkourEntries.map((entry, idx) => {
                        const isDeleting = parkourDeletingId === entry.id;
                        return (
                          <tr key={entry.id} className="transition-colors hover:bg-paper/70">
                            <td className="tabular-nums-mono py-2.5 pr-3 pl-2 text-[12px] text-ink-muted">
                              #{idx + 1}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-medium text-ink">
                                {entry.displayName || entry.username}
                              </div>
                              <div className="tabular-nums-mono text-[11px] text-ink-muted">
                                @{entry.username}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span className="rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink">
                                  {formatSandstormMapName(entry.mapId)}
                                </span>
                                <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
                                  {entry.track === 'autobhop' ? 'Auto-Bhop' : '硬核手跳'}
                                </span>
                              </div>
                            </td>
                            <td className="tabular-nums-mono px-3 py-2.5 text-right font-semibold whitespace-nowrap text-accent">
                              {formatParkourTime(entry.timeMs)}
                            </td>
                            <td className="tabular-nums-mono px-3 py-2.5 text-right text-[12px] whitespace-nowrap text-ink-muted">
                              {entry.checkpointsUsed} 次 · {Math.round(entry.peakSpeed)} u/s
                            </td>
                            <td className="tabular-nums-mono px-3 py-2.5 text-[12px] whitespace-nowrap text-ink-muted">
                              {formatArcadeTimestamp(entry.createdAt)}
                            </td>
                            <td className="py-2.5 pr-2 pl-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => void handleDeleteParkourEntry(entry)}
                                disabled={isDeleting}
                                aria-label={`删除 ${entry.username} 的跑酷成绩`}
                                className="inline-flex min-h-[28px] cursor-pointer items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-postmark transition-colors hover:bg-surface-hover disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{isDeleting ? '删除中…' : '删除成绩'}</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-2.5 md:hidden">
                  {parkourEntries.map((entry, idx) => {
                    const isDeleting = parkourDeletingId === entry.id;
                    return (
                      <article
                        key={entry.id}
                        className="rounded-[14px] border border-hairline bg-paper p-3.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="tabular-nums-mono text-[12px] text-ink-muted">
                                #{idx + 1}
                              </span>
                              <span className="truncate text-[13.5px] font-semibold text-ink">
                                {entry.displayName || entry.username}
                              </span>
                              <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                                {entry.track === 'autobhop' ? 'Auto-Bhop' : '硬核手跳'}
                              </span>
                            </div>
                            <div className="tabular-nums-mono mt-1 text-[15px] font-semibold text-accent">
                              {formatParkourTime(entry.timeMs)}
                            </div>
                            <div className="tabular-nums-mono mt-1 text-[11.5px] text-ink-muted">
                              {formatSandstormMapName(entry.mapId)} · 存点 {entry.checkpointsUsed} 次
                              · 峰值 {Math.round(entry.peakSpeed)} u/s
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteParkourEntry(entry)}
                            disabled={isDeleting}
                            className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-postmark disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{isDeleting ? '删除中…' : '删除'}</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* SANDSTORM v5.0: Active Rooms & Match Archive Moderation Section */}
      <div className="space-y-4 pt-2">
        <div className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="m-0 flex items-center gap-2 text-[18px] font-semibold text-ink">
                <Crosshair className="h-5 w-5 shrink-0 text-postmark" aria-hidden="true" />
                <span>沙暴行动 · SANDSTORM v5.0（活跃房间与战报治理）</span>
              </h2>
              <p className="mt-1.5 mb-0 text-[13.5px] text-ink-muted">
                实时检视 Cloudflare Durable Objects 64Hz 云端联机房间（支持强制关闭异常房间），并管理 9 张地图全模式 D1 战报归档。
              </p>
            </div>

            <button
              type="button"
              onClick={() => void loadArenaSnapshot(true)}
              disabled={arenaLoading || arenaRefreshing}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[13px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw
                className={[
                  'h-3.5 w-3.5',
                  arenaLoading || arenaRefreshing ? 'animate-spin' : '',
                ].join(' ')}
                aria-hidden="true"
              />
              <span>刷新沙暴状态</span>
            </button>
          </div>

          {/* 4 Summary Telemetry Counters */}
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <div className="text-[11.5px] text-ink-muted">活跃联机大厅</div>
              <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
                {arenaCounts.activeLobbies}
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <div className="text-[11.5px] text-ink-muted">公开可见房间</div>
              <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
                {arenaCounts.publicLobbies}
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <div className="text-[11.5px] text-ink-muted">在线真人玩家</div>
              <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-accent">
                {arenaCounts.activeHumans}
              </div>
            </div>
            <div className="rounded-[14px] border border-hairline bg-paper px-4 py-3">
              <div className="text-[11.5px] text-ink-muted">已归档战报</div>
              <div className="tabular-nums-mono mt-1 text-[20px] font-semibold text-ink">
                {arenaCounts.archivedMatches}
              </div>
            </div>
          </div>

          {arenaNotice && (
            <p
              role="alert"
              className="mt-4 mb-0 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px] text-postmark"
            >
              {arenaNotice}
            </p>
          )}

          {/* Active Lobbies Inspector */}
          <div className="mt-5 border-t border-hairline pt-4">
            <div className="mb-3 flex items-center gap-2 text-[13px] font-medium text-ink">
              <Radio className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>当前活跃大厅（{arenaLobbies.length}）</span>
            </div>

            {arenaLoading ? (
              <div className="py-4 text-[13px] text-ink-muted">正在读取活跃房间索引……</div>
            ) : arenaLobbies.length === 0 ? (
              <div className="rounded-[14px] border border-hairline bg-paper px-4 py-4 text-[13px] text-ink-muted">
                当前暂无活跃的沙暴行动联机房间。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {arenaLobbies.map((lobby) => (
                  <article
                    key={lobby.code}
                    className="rounded-[14px] border border-hairline bg-paper p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[12px] font-medium text-accent">
                        {lobby.code}
                      </span>
                      <div className="flex items-center gap-1.5 text-[11.5px]">
                        <span className="rounded-full bg-surface px-2 py-0.5 text-ink-muted">
                          {lobby.isPublic ? '公开' : '私密'}
                        </span>
                        <span className="rounded-full bg-surface px-2 py-0.5 text-postmark">
                          {formatArenaPhase(lobby.phase)}
                        </span>
                      </div>
                    </div>

                    <div className="mt-2 truncate text-[14px] font-medium text-ink">
                      {lobby.name}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-ink-muted">
                      <span className="rounded-full border border-hairline bg-surface px-2 py-0 text-[11px] text-ink">
                        {formatSandstormMapName(lobby.mapId)}
                      </span>
                      <span>{formatSandstormModeName(lobby.mode, true)}</span>
                      <span className="tabular-nums-mono">
                        真人 {lobby.humanCount}/{lobby.maxHumans}
                      </span>
                      <span className="tabular-nums-mono">Bot {lobby.botCount}</span>
                    </div>
                    <div className="tabular-nums-mono mt-2 flex items-center justify-between gap-2 border-t border-hairline pt-2 text-[11.5px] text-ink-muted">
                      <span className="truncate">
                        T {lobby.scoreRed} : {lobby.scoreBlue} CT · 房主 {lobby.hostName}
                      </span>
                      {confirmCloseCode === lobby.code ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmCloseCode(null);
                              void handleCloseArenaRoom(lobby);
                            }}
                            disabled={arenaClosingCode === lobby.code}
                            className="inline-flex min-h-[26px] items-center rounded-full bg-postmark px-2.5 text-[11px] font-medium text-cta-text disabled:opacity-50"
                          >
                            确认关闭
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCloseCode(null)}
                            className="inline-flex min-h-[26px] items-center rounded-full border border-hairline bg-surface px-2 text-[11px] text-ink-muted"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCloseCode(lobby.code)}
                          disabled={arenaClosingCode === lobby.code}
                          aria-label={`强制关闭房间 ${lobby.code}`}
                          className="inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-postmark transition-colors hover:bg-surface-hover disabled:opacity-50"
                        >
                          <XCircle className="h-3 w-3" aria-hidden="true" />
                          <span>{arenaClosingCode === lobby.code ? '关闭中…' : '强制关闭房间'}</span>
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>

          {/* Arena Bulk Match Archive Reset */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
            <div className="text-[12.5px] text-ink-muted">
              沙暴行动对局归档：
              <span className="tabular-nums-mono font-medium text-ink">{arenaMatches.length}</span>{' '}
              条记录
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {arenaConfirmReset ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 rounded-[14px] border border-hairline bg-paper px-3.5 py-2 text-[12.5px]"
                >
                  <span className="text-postmark">
                    确认清空全部 {arenaCounts.archivedMatches} 条沙暴行动战报？此操作不可撤销。
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleConfirmResetArenaMatches()}
                    disabled={arenaResetting}
                    className="rounded-full bg-postmark px-3 py-1 text-[12px] font-medium text-cta-text transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {arenaResetting ? '清空中…' : '确认清空'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setArenaConfirmReset(false)}
                    disabled={arenaResetting}
                    className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setArenaConfirmReset(true)}
                  disabled={arenaMatches.length === 0 || arenaLoading}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12.5px] text-postmark transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>清空沙暴战报归档</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Archived Arena Matches Table / Mobile Cards */}
        <div className="rounded-[20px] border border-hairline bg-surface p-4 sm:p-5">
          {arenaLoading ? (
            <div className="py-10 text-center text-[13.5px] text-ink-muted">
              正在加载沙暴行动对局战报……
            </div>
          ) : arenaMatches.length === 0 ? (
            <div className="rounded-[14px] border border-hairline bg-paper px-4 py-10 text-center text-[13.5px] text-ink-muted">
              暂无沙暴行动 · SANDSTORM 完局战报记录。
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-[13.5px]">
                  <thead>
                    <tr className="border-b border-hairline text-[12px] font-medium text-ink-muted">
                      <th className="py-2.5 pr-3 pl-2">来源 / 房号</th>
                      <th className="px-3 py-2.5">地图 / 模式</th>
                      <th className="px-3 py-2.5">比分与胜方</th>
                      <th className="px-3 py-2.5">本场 MVP</th>
                      <th className="px-3 py-2.5">参战 / 耗时</th>
                      <th className="px-3 py-2.5">归档时间</th>
                      <th className="px-3 py-2.5">访客前缀</th>
                      <th className="py-2.5 pr-2 pl-3 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {arenaMatches.map((match) => {
                      const isDeleting = arenaDeletingId === match.id;
                      const isExpanded = expandedMatchId === match.id;
                      const hasPlayers = Array.isArray(match.players) && match.players.length > 0;
                      return (
                        <Fragment key={match.id}>
                          <tr className="transition-colors hover:bg-paper/70">
                            <td className="py-3 pr-3 pl-2 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span className="rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11.5px] text-ink">
                                  {match.source === 'online' ? '联机' : '单人 AI'}
                                </span>
                                <span className="tabular-nums-mono text-[12.5px] font-medium text-ink">
                                  {match.roomCode}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-[12.5px] text-ink-muted">
                              <div className="flex items-center gap-1.5">
                                <span className="rounded-full border border-hairline bg-paper px-2 py-0.5 text-[11px] text-ink">
                                  {formatSandstormMapName(match.mapId)}
                                </span>
                                <span>{formatSandstormModeName(match.mode, true)}</span>
                              </div>
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap">
                              <span className="tabular-nums-mono font-semibold text-ink">
                                T {match.scoreRed} : {match.scoreBlue} CT
                              </span>
                              <span className="ml-2 text-[12px] text-postmark">
                                {formatArenaWinner(match.winnerTeam)}
                              </span>
                            </td>
                            <td className="px-3 py-3">
                              <div className="font-medium text-ink">{match.mvpName}</div>
                              <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                                {match.mvpKills} 杀 / {match.mvpDeaths} 死 · 爆头 {match.mvpHeadshots}
                              </div>
                            </td>
                            <td className="tabular-nums-mono px-3 py-3 text-[12px] whitespace-nowrap text-ink-muted">
                              <div>
                                {match.playerCount} 真人 · {match.botCount} Bot
                              </div>
                              <div>{formatArcadeDuration(match.durationMs)}</div>
                            </td>
                            <td className="tabular-nums-mono px-3 py-3 text-[12px] whitespace-nowrap text-ink-muted">
                              {formatArcadeTimestamp(match.createdAt)}
                            </td>
                            <td className="tabular-nums-mono px-3 py-3 text-[12px] whitespace-nowrap text-ink-muted">
                              {match.visitorPrefix || '—'}
                            </td>
                            <td className="py-3 pr-2 pl-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {hasPlayers && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedMatchId((prev) => (prev === match.id ? null : match.id))
                                    }
                                    aria-expanded={isExpanded}
                                    className="inline-flex min-h-[30px] items-center rounded-full border border-hairline bg-paper px-2.5 text-[12px] text-ink transition-colors hover:bg-surface-hover"
                                  >
                                    {isExpanded ? '收起' : '战绩'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteArenaMatch(match)}
                                  disabled={isDeleting}
                                  aria-label={`删除房号 ${match.roomCode} 的沙暴行动战报`}
                                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-paper px-3 text-[12px] text-postmark transition-colors hover:bg-surface-hover disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>{isDeleting ? '删除中…' : '删除'}</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                          {isExpanded && hasPlayers && (
                            <tr className="bg-paper/60">
                              <td colSpan={8} className="px-4 py-3">
                                <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                                  {match.players.map((pl, pIdx) => (
                                    <div
                                      key={`${match.id}-p-${pIdx}`}
                                      className="flex items-center justify-between gap-2 rounded-[10px] border border-hairline bg-surface px-3 py-1.5 text-[12px]"
                                    >
                                      <span className="min-w-0 truncate text-ink">
                                        <span className="tabular-nums-mono mr-1.5 text-[10.5px] text-ink-muted">
                                          [{pl.team}]
                                        </span>
                                        {pl.name}
                                        {pl.isBot && (
                                          <span className="ml-1 text-[10.5px] text-ink-muted">BOT</span>
                                        )}
                                      </span>
                                      <span className="tabular-nums-mono shrink-0 text-[11.5px] text-ink-muted">
                                        {pl.kills}/{pl.deaths} · HS {pl.headshots} · {pl.damage} dmg
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Stacked Cards */}
              <div className="space-y-3 md:hidden">
                {arenaMatches.map((match) => {
                  const isDeleting = arenaDeletingId === match.id;
                  return (
                    <article
                      key={match.id}
                      className="rounded-[14px] border border-hairline bg-paper p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11.5px] text-ink">
                              {match.source === 'online' ? '联机' : '单人 AI'}
                            </span>
                            <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink">
                              {formatSandstormMapName(match.mapId)}
                            </span>
                            <span className="tabular-nums-mono text-[12.5px] font-medium text-accent">
                              {match.roomCode}
                            </span>
                            <span className="text-[12px] text-ink-muted">
                              {formatSandstormModeName(match.mode, true)}
                            </span>
                          </div>
                          <div className="tabular-nums-mono mt-1.5 text-[15px] font-semibold text-ink">
                            T {match.scoreRed} : {match.scoreBlue} CT ·{' '}
                            <span className="text-[12.5px] font-medium text-postmark">
                              {formatArenaWinner(match.winnerTeam)}
                            </span>
                          </div>
                          <div className="tabular-nums-mono mt-1 text-[12px] text-ink-muted">
                            MVP {match.mvpName}（{match.mvpKills}/{match.mvpDeaths} · 爆头{' '}
                            {match.mvpHeadshots}）
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleDeleteArenaMatch(match)}
                          disabled={isDeleting}
                          aria-label={`删除房号 ${match.roomCode} 的沙暴行动战报`}
                          className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-postmark transition-colors hover:bg-surface-hover disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{isDeleting ? '删除中…' : '删除'}</span>
                        </button>
                      </div>

                      <div className="tabular-nums-mono mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                        <span>{formatArcadeTimestamp(match.createdAt)}</span>
                        <span>
                          {match.playerCount} 真人 · {match.botCount} Bot
                        </span>
                        <span>{formatArcadeDuration(match.durationMs)}</span>
                        <span>访客 {match.visitorPrefix || '—'}</span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
