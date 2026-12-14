import { useId } from 'react';
import { BookOpen, Orbit } from 'lucide-react';
import type { PlanetFallbackViewProps } from '../../../shared/v70-contracts';
import { DEG, planetPalette } from './planet-shaders';

const kinds = { journey: '旅程', media: '影像', sky_log: '观测', arcade_honor: '荣誉', achievement: '成就' };

export function PlanetIndex({ exhibits, capsules, activeExhibitId, onSelectExhibit, onSelectCapsule }: PlanetFallbackViewProps) {
  const pins = exhibits.filter((e) => e.available);
  const satellites = capsules.filter((c) => c.status !== 'revoked');
  return (
    <div className="p-4 sm:p-5">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-medium">
        <Orbit size={16} aria-hidden /> 地标 {pins.length} · 时光胶囊 {satellites.length}
      </h3>
      {!pins.length && !satellites.length && <p className="text-sm text-ink-muted">这里还没有可见的地标或胶囊。</p>}
      <ul className="grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {pins.map((e) => (
          <li key={e.id}>
            <button type="button" aria-pressed={activeExhibitId === e.id}
              onClick={() => onSelectExhibit?.(e)}
              className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-hairline px-3 text-left text-sm hover:bg-surface-hover aria-pressed:border-accent">
              <span className="shrink-0 text-xs text-accent-ink">{kinds[e.sourceKind]}</span>
              <span className="break-all">{e.label}</span>
            </button>
          </li>
        ))}
        {satellites.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onSelectCapsule?.(c)}
              className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-hairline px-3 text-left text-sm hover:bg-surface-hover">
              <BookOpen size={15} aria-hidden className="shrink-0 text-postmark" />
              <span className="shrink-0 text-xs text-ink-muted">{c.status === 'opened' ? '已开启' : c.canOpenNow ? '可开启' : '封存中'}</span>
              <span className="break-all">{c.title}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PlanetFallbackView(props: PlanetFallbackViewProps) {
  const { planet, exhibits, guestbook, capsules, reason } = props;
  const id = useId();
  const palette = planetPalette(planet.theme);
  const satellites = capsules.filter((c) => c.status !== 'revoked');
  const marks = [...exhibits.filter((e) => e.available), ...guestbook.filter((e) => e.status === 'visible')];
  const reasonText = reason === 'reduced-motion' ? '已开启减弱动态效果' : reason === 'no-webgl' ? '3D 渲染不可用' : '静态星图模式';
  return (
    <section data-testid="planet-fallback" aria-label="静态星球索引" className="overflow-hidden rounded-2xl border border-hairline bg-surface text-ink">
      <div className="relative bg-[#080c19] text-white">
        <div className="absolute top-3 left-4">
          <h2 className="text-base font-medium">{planet.displayName} · 静态星图</h2>
          <p className="text-xs text-white/70">{reasonText}</p>
        </div>
        <svg viewBox="0 0 640 300" aria-hidden className="mx-auto w-full max-w-3xl pt-10 sm:pt-0">
          <defs>
            <radialGradient id={id} cx=".24" cy=".24" r=".84">
              <stop stopColor={palette.air} />
              <stop offset=".52" stopColor={palette.ocean} />
              <stop offset="1" stopColor="#071024" />
            </radialGradient>
            <clipPath id={id + '-disc'}><circle r="94" /></clipPath>
          </defs>
          {Array.from({ length: 90 }, (_, n) =>
            <circle key={n} cx={(n * 137) % 640} cy={(n * 71) % 293} r={n % 4 ? .7 : 1.2} fill="#cbe6ff" opacity=".7" />)}
          <g transform={`translate(320 155) rotate(`.concat(String(-planet.theme.axialTiltDeg), ')')}>
            {planet.theme.hasRings && <ellipse rx={94 * palette.outer} ry="46" fill="none" stroke={palette.ring} strokeWidth="10" opacity=".65" />}
            <circle r="94" fill={`url(#` + id + ')'} stroke={palette.air} />
            <g clipPath={`url(#` + id + '-disc)'}>
              <path d="M-95-25 Q-35-104 1-68 L-4-31 -19-12 -4 13 -32 70 -47 17 -82 0 Z M48-33 L94-10 84 56 52 53 30 8Z"
                fill={palette.land} opacity={1 - planet.theme.oceanRatio * .8} />
              {[-60, -30, 0, 30, 60].map((y) => <path key={y} d={'M-94 ' + y + 'q94 24 188 0'} fill="none" stroke="white" opacity=".16" />)}
              {marks.map((m) => <circle key={m.id} cx={90 * Math.cos(m.planetLat * DEG) * Math.sin(m.planetLon * DEG)}
                cy={-90 * Math.sin(m.planetLat * DEG)} r={'sourceKind' in m ? 4 : 2} fill={'sourceKind' in m ? '#fff' : '#ffcc7e'} />)}
            </g>
            {planet.theme.hasRings && <path d={'M-' + 94 * palette.outer + ' 0a' + 94 * palette.outer + ' 46 0 0 0 ' + 188 * palette.outer + ' 0'}
              fill="none" stroke={palette.ring} strokeWidth="10" opacity=".8" />}
          </g>
          {!!satellites.length && <ellipse cx="320" cy="155" rx="238" ry="114" fill="none" stroke="#a8bbdc" strokeDasharray="3 7" opacity=".55" />}
          {satellites.map((s, i) => {
            const a = 2 * Math.PI * i / satellites.length;
            return <circle key={s.id} cx={320 + 238 * Math.cos(a)} cy={155 + 114 * Math.sin(a)} r="6" fill="#ffd68e" />;
          })}
        </svg>
      </div>
      <PlanetIndex {...props} />
    </section>
  );
}

export default PlanetFallbackView;
