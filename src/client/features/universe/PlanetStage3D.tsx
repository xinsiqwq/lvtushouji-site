// Track B (Codex) owns this file — replace stub with OGL procedural 3D Planet stage (AGENTS.md safe pow()).
import type { PlanetStage3DProps } from '../../../shared/v70-contracts';

export function PlanetStage3D({ planet, exhibits, onSelectExhibit }: PlanetStage3DProps) {
  return (
    <div className="rounded-2xl border border-hairline bg-surface p-6 text-sm text-ink-muted">
      <p className="font-medium text-ink">{planet.displayName} 的星球（种子 #{planet.seed}）</p>
      <ul className="mt-3 space-y-1">
        {exhibits.map((ex) => (
          <li key={ex.id}>
            <button type="button" onClick={() => onSelectExhibit?.(ex)} className="underline">
              {ex.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default PlanetStage3D;
