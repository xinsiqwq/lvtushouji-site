// Track B (Codex) owns this file — replace stub with planet guestbook footprints/stardust bar.
import type { GuestbookStardustBarProps } from '../../../shared/v70-contracts';

export function GuestbookStardustBar({ entries }: GuestbookStardustBarProps) {
  return (
    <section className="rounded-2xl border border-hairline bg-surface p-4 text-sm text-ink-muted">
      星球留言与足迹（{entries.length} 条）
    </section>
  );
}

export default GuestbookStardustBar;
