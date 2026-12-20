import { type SandstormUnlockType } from '../../../shared/sandstorm-catalog';
import type {
  ArcadeGameId,
  ArenaAdminSnapshotResponse,
  ArenaMatchRecord,
  ArenaPhase,
} from '../../../shared/types';
import { formatArcadeScore, getArcadeGameMeta } from '../arcade/arcade-catalog';

export function createEmptyCounts(): Record<ArcadeGameId, number> {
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

export function formatScoreWithUnit(gameId: ArcadeGameId, score: number): string {
  const formatted = formatArcadeScore(gameId, score);
  const meta = getArcadeGameMeta(gameId);
  return meta.sortDirection === 'asc' ? formatted : `${formatted} ${meta.scoreUnit}`;
}

export function formatParkourTime(ms: number | undefined | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0) {
    return `${String(mins).padStart(2, '0')}:${secs.toFixed(3).padStart(6, '0')}`;
  }
  return `${secs.toFixed(3)}s`;
}

export function getUnlockTierMeta(unlockType: SandstormUnlockType): {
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

export function formatArenaPhase(phase: ArenaPhase): string {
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

export function formatArenaWinner(winner: ArenaMatchRecord['winnerTeam']): string {
  if (winner === 'red') return 'T 方（红）胜';
  if (winner === 'blue') return 'CT 方（蓝）胜';
  return '平局';
}

export const EMPTY_ARENA_COUNTS: ArenaAdminSnapshotResponse['counts'] = {
  activeLobbies: 0,
  publicLobbies: 0,
  activeHumans: 0,
  archivedMatches: 0,
};
