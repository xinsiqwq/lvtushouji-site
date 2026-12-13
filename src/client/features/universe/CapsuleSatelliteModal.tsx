// Track B (Codex) owns this file — replace stub with Time Capsule satellite open/view dialog.
import type { CapsuleSatelliteModalProps } from '../../../shared/v70-contracts';

export function CapsuleSatelliteModal({ capsule, open, onClose }: CapsuleSatelliteModalProps) {
  if (!open || !capsule) return null;
  return (
    <dialog open className="rounded-2xl border border-hairline bg-surface p-6 text-ink">
      <h3 className="text-base font-medium">{capsule.title}</h3>
      <button type="button" onClick={onClose} className="mt-4 text-xs text-ink-muted">
        关闭
      </button>
    </dialog>
  );
}

export default CapsuleSatelliteModal;
