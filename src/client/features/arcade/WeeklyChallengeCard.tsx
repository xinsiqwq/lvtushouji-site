import { useEffect, useState } from 'react';
import { Timer, Trophy } from 'lucide-react';
import type {
  ArenaRoomPresetRecord, WeeklyChallengeCardProps, WeeklyEventRecord, WeeklyScoreRow,
} from '../../../shared/v70-contracts';
import { apiJson } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';

export type ArenaLaunch =
  | { type: 'sandstorm:launch-weekly'; event: WeeklyEventRecord }
  | { type: 'sandstorm:launch-preset'; preset: ArenaRoomPresetRecord };

// Transfer the user's explicit choice across the SPA route change only once.
// A copied link, refresh or history traversal must never create a room.
let handoff: { launch: ArenaLaunch; userId: string; nonce: string; created: number } | undefined;
export function queueArenaLaunch(launch: ArenaLaunch, userId: string) {
  const nonce = crypto.randomUUID();
  handoff = { launch, userId, nonce, created: Date.now() };
  return '/arcade/arena?launch=' + nonce;
}
export function takeArenaLaunch(userId: string, nonce: string | null) {
  const request = handoff;
  handoff = undefined;
  return request && request.userId === userId && nonce === request.nonce && Date.now() - request.created < 120_000
    ? request.launch : undefined;
}

interface WeeklyState {
  event: WeeklyEventRecord;
  leaderboard: WeeklyScoreRow[];
  myBest: WeeklyScoreRow | null;
  rewardUnlocked: boolean;
}

function time(ms: number) {
  return `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
}

export function WeeklyChallengeCard({ onLaunchWeekly }: WeeklyChallengeCardProps) {
  const { user, openAuthDialog } = useAuth();
  const [weekly, setWeekly] = useState<WeeklyState>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setWeekly(undefined);
    apiJson<WeeklyState>('/api/sandstorm/weekly/current', {
      cache: 'no-store', signal: controller.signal,
    }).then((data) => {
      if (!data.event || !Array.isArray(data.leaderboard)) throw new Error('周赛暂未开放');
      if (!controller.signal.aborted) setWeekly(data);
    }).catch(() => { if (!controller.signal.aborted) setError('暂时无法读取本周赛道'); });
    return () => controller.abort();
  }, [user?.id, revision]);

  return (
    <section data-testid="weekly-challenge" className="min-w-0 space-y-3 rounded-2xl border border-hairline bg-surface p-5 text-sm text-ink">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-medium"><Timer size={18} />跑酷周赛</h3>
        <button type="button" className="text-xs text-accent-ink" onClick={() => setRevision((n) => n + 1)}>刷新周榜</button>
      </div>
      {weekly ? <>
        <p className="text-xl font-medium">{weekly.event.title}</p>
        <p className="text-xs leading-relaxed text-ink-muted">
          {weekly.event.track === 'hardcore' ? '硬核赛道' : '自动连跳'} · {weekly.event.rules.expectedCheckpoints} 个检查点
          <br />截止 {new Date(weekly.event.endsAt).toLocaleString()}
        </p>
        <div className="flex items-center gap-2 text-xs"><Trophy size={15} />
          {weekly.event.rules.rewardLabel} · {weekly.rewardUnlocked ? '已领取' : '完赛解锁'}
        </div>
        <ol aria-label="本周前三名" className="space-y-1 rounded-xl bg-page p-3">
          {weekly.leaderboard.slice(0, 3).map((row) => (
            <li key={row.userId} className="flex items-center justify-between gap-3 text-xs">
              <span className="truncate">{row.rank}　{row.username}</span>
              <span className="tabular-nums-mono">{time(row.timeMs)}</span>
            </li>
          ))}
          {!weekly.leaderboard.length && <li className="text-xs text-ink-muted">本周还没有完赛记录。</li>}
        </ol>
        {user && <p className="text-xs">个人最佳 · {weekly.myBest ? `${time(weekly.myBest.timeMs)} · 第 ${weekly.myBest.rank} 名` : '待完赛'}</p>}
        <button type="button" className="pill-cta-primary" onClick={() => user
          ? onLaunchWeekly?.(weekly.event)
          : openAuthDialog({ tab: 'login', reason: '登录后参加每周跑酷挑战' })}>
          {user ? '挑战本周赛道' : '登录参赛'}
        </button>
      </> : <p role="status" className="text-ink-muted">{error || '正在读取本周赛道…'}</p>}
    </section>
  );
}

export default WeeklyChallengeCard;
