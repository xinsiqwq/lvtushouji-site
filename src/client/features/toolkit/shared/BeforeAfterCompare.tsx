// Track B (Codex) owns this file — replace stub with interactive Before/After split slider.
import type { BeforeAfterCompareProps } from '../../../../shared/v70-contracts';

export function BeforeAfterCompare({
  beforeUrl,
  afterUrl,
  beforeLabel = '处理前',
  afterLabel = '处理后',
  className = '',
}: BeforeAfterCompareProps) {
  return (
    <div className={`grid grid-cols-2 gap-2 ${className}`}>
      <figure className="overflow-hidden rounded-xl border border-hairline">
        <img src={beforeUrl} alt={beforeLabel} className="h-full w-full object-cover" />
        <figcaption className="px-2 py-1 text-xs text-ink-muted">{beforeLabel}</figcaption>
      </figure>
      <figure className="overflow-hidden rounded-xl border border-hairline">
        <img src={afterUrl} alt={afterLabel} className="h-full w-full object-cover" />
        <figcaption className="px-2 py-1 text-xs text-ink-muted">{afterLabel}</figcaption>
      </figure>
    </div>
  );
}

export default BeforeAfterCompare;
