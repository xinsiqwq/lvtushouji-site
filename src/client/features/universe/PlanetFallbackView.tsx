// Track B (Codex) owns this file — replace stub with static SVG star-map + full keyboard fallback view.
import type { PlanetFallbackViewProps } from '../../../shared/v70-contracts';

export function PlanetFallbackView({ planet, exhibits, onSelectExhibit }: PlanetFallbackViewProps) {
  return (
    <section aria-label="静态星球索引" className="rounded-2xl border border-hairline bg-surface p-6">
      <h2 className="text-base font-medium text-ink">{planet.displayName} · 静态星图模式</h2>
      <ul className="mt-3 space-y-2">
        {exhibits.map((ex) => (
          <li key={ex.id}>
            <button type="button" onClick={() => onSelectExhibit?.(ex)} className="text-sm text-accent underline">
              {ex.label}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default PlanetFallbackView;
