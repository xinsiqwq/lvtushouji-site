import { useLatestRequest } from '../../lib/use-async-guards';
import { useCallback, useEffect, useState } from 'react';
import { type SandstormParkourTrack } from '../../../shared/sandstorm-catalog';
import type { ArenaMapId, SandstormParkourScoreEntry } from '../../../shared/types';
import { deleteAdminSandstormParkourScore, fetchAdminSandstormParkour } from '../../lib/api';
import { formatParkourTime } from './arcade-admin-presentation';

export function useParkourModeration({ onStatus, onError }: {
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  // SANDSTORM v5.0: Cloud Parkour Leaderboard Moderation State
  const [parkourMapFilter, setParkourMapFilter] = useState<ArenaMapId | 'all'>('all');
  const [parkourTrackFilter, setParkourTrackFilter] = useState<SandstormParkourTrack | 'all'>('all');
  const [parkourEntries, setParkourEntries] = useState<SandstormParkourScoreEntry[]>([]);
  const [parkourTotal, setParkourTotal] = useState(0);
  const [parkourLoading, setParkourLoading] = useState(true);
  const [parkourRefreshing, setParkourRefreshing] = useState(false);
  const [parkourDeletingId, setParkourDeletingId] = useState<string | null>(null);
  const [parkourNotice, setParkourNotice] = useState('');

  // Load Parkour Cloud Leaderboard for Moderation
  const loadParkourScoresGuard = useLatestRequest();
  const loadParkourScores = useCallback(
    async (silent = false) => {
      const isCurrent = loadParkourScoresGuard();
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
        if (!isCurrent()) return;
        const list = Array.isArray(res.entries) ? res.entries : [];
        setParkourEntries(list);
        setParkourTotal(typeof res.total === 'number' ? res.total : list.length);
      } catch (err) {
        if (!isCurrent()) return;
        setParkourNotice(err instanceof Error ? err.message : '加载跑酷云端竞速榜失败');
      } finally {
        if (isCurrent()) {
          setParkourLoading(false);
          setParkourRefreshing(false);
        }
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

  return {
    parkourMapFilter,
    setParkourMapFilter,
    parkourTrackFilter,
    setParkourTrackFilter,
    parkourEntries,
    parkourTotal,
    parkourLoading,
    parkourRefreshing,
    parkourDeletingId,
    parkourNotice,
    loadParkourScores,
    handleDeleteParkourEntry,
  };
}
