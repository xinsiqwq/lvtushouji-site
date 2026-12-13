// Track B (Codex) owns this file — replace stub with OGL color-curated 3D photography exhibition + non-WebGL fallback.
import type { Exhibition3DViewProps } from '../../../shared/v70-contracts';

export function Exhibition3DView({ exhibition, onExitToGallery }: Exhibition3DViewProps) {
  return (
    <section className="rounded-2xl border border-hairline bg-surface p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium text-ink">{exhibition.title}</h2>
        {onExitToGallery && (
          <button type="button" onClick={onExitToGallery} className="text-xs text-ink-muted underline">
            返回原比例影集
          </button>
        )}
      </div>
      <p className="mt-2 text-sm text-ink-muted">展品数量：{exhibition.items.length}</p>
    </section>
  );
}

export default Exhibition3DView;
