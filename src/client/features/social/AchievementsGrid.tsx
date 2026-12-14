import { Camera, MapPinned, Orbit, Trophy } from 'lucide-react';
import { ACHIEVEMENT_CATALOG } from '../../../shared/achievements';
import type { AchievementsGridProps } from '../../../shared/v70-contracts';

const icons = { field: Camera, atlas: MapPinned, social: Orbit, arena: Trophy };

export function AchievementsGrid({ unlocked, compact = false }: AchievementsGridProps) {
  const earned = new Map(unlocked.map((entry) => [entry.achievementId, entry.unlockedAt]));
  const count = ACHIEVEMENT_CATALOG.filter(({ id }) => earned.has(id)).length;
  return (
    <section data-testid="achievements-grid" className="space-y-3 text-ink">
      <h3 className="flex items-baseline justify-between gap-2 font-medium">旅途成就
        <span className="tabular-nums-mono text-xs text-ink-muted">已点亮 {count} / {ACHIEVEMENT_CATALOG.length}</span>
      </h3>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {ACHIEVEMENT_CATALOG.map((item) => {
          const Icon = icons[item.category];
          const date = earned.get(item.id);
          return (
            <li key={item.id} title={item.description} className="rounded-2xl border border-hairline bg-surface p-3 text-xs">
              <Icon size={compact ? 18 : 24} aria-hidden="true" className="mb-3 text-ink-muted" style={{ color: date ? item.badgeTone : undefined }} />
              <h4 className="text-sm font-medium">{item.title}</h4>
              <p className={compact ? 'sr-only' : 'mt-1 leading-relaxed text-ink-muted'}>{item.description}</p>
              <p className="mt-2 text-ink-muted">{date
                ? <time dateTime={date}>{new Date(date).toLocaleDateString()} 点亮</time>
                : '未解锁'}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default AchievementsGrid;
