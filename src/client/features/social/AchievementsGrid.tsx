// Track B (Codex) owns this file — replace stub with full AchievementsGrid UI.
import { ACHIEVEMENT_CATALOG } from '../../../shared/achievements';
import type { AchievementsGridProps } from '../../../shared/v70-contracts';

export function AchievementsGrid({ unlocked }: AchievementsGridProps) {
  const unlockedSet = new Set(unlocked.map((u) => u.achievementId));
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {ACHIEVEMENT_CATALOG.map((item) => (
        <div key={item.id} className="rounded-xl border border-hairline bg-surface p-3 text-xs">
          <div className="font-medium text-ink">{item.title}</div>
          <div className="mt-1 text-ink-muted">
            {unlockedSet.has(item.id) ? '已点亮' : '未解锁'}
          </div>
        </div>
      ))}
    </div>
  );
}

export default AchievementsGrid;
