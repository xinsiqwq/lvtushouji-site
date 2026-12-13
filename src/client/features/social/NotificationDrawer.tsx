// Track B (Codex) owns this file — replace stub with full NotificationDrawer UI.
import type { NotificationDrawerProps } from '../../../shared/v70-contracts';

export function NotificationDrawer({ open, onClose }: NotificationDrawerProps) {
  if (!open) return null;
  return (
    <aside
      aria-label="站内消息"
      className="fixed right-4 top-16 z-50 w-80 rounded-2xl border border-hairline bg-surface p-4 shadow-lg"
    >
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-ink">站内消息</span>
        <button type="button" onClick={onClose} className="text-xs text-ink-muted">
          关闭
        </button>
      </div>
    </aside>
  );
}

export default NotificationDrawer;
