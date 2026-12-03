import { Camera, Globe2, MapPin, Route } from 'lucide-react';
import { formatRange } from '../../../shared/dates';
import type { Journey, Media } from '../../../shared/types';

type FootprintsStats = {
  journeyCount: number;
  stopCount: number;
  photoCount: number;
  distanceKm: number;
  latSpan: string;
  regions: Array<{ name: string; count: number }>;
  cameras: Array<{ name: string; count: number }>;
};

type AtlasFootprintsOverviewProps = {
  journeys: Journey[];
  mediaById: Map<string, Media>;
  activeJourneyId: string;
  overviewMapMode: boolean;
  stats: FootprintsStats;
  onSelectJourney: (journeyId: string) => void;
  onToggleOverviewMapMode: () => void;
};

export function AtlasFootprintsOverview({
  journeys,
  mediaById,
  activeJourneyId,
  overviewMapMode,
  stats,
  onSelectJourney,
  onToggleOverviewMapMode,
}: AtlasFootprintsOverviewProps) {
  return (
    <section
      id="atlas-footprints-overview"
      aria-label="足迹总览"
      className="panel-fade-in mb-5 rounded-[24px] border border-hairline bg-surface/90 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-3.5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-ink-muted">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <Route className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
            <span>足迹总览</span>
          </span>
          <span className="inline-flex items-baseline gap-1.5">
            <span>旅程</span>
            <strong className="tabular-nums-mono font-medium text-ink">{stats.journeyCount}</strong>
          </span>
          <span className="inline-flex items-baseline gap-1.5">
            <span>停驻</span>
            <strong className="tabular-nums-mono font-medium text-ink">{stats.stopCount}</strong>
          </span>
          <span className="inline-flex items-baseline gap-1.5">
            <span>影像</span>
            <strong className="tabular-nums-mono font-medium text-ink">{stats.photoCount}</strong>
          </span>
          <span className="inline-flex items-baseline gap-1.5">
            <span>累计航迹</span>
            <strong className="tabular-nums-mono font-medium text-ink">
              {stats.distanceKm.toLocaleString('en-US')} km
            </strong>
          </span>
          <span className="inline-flex items-baseline gap-1.5">
            <span>纬度跨度</span>
            <strong className="tabular-nums-mono font-medium text-ink">{stats.latSpan}</strong>
          </span>
        </div>

        {journeys.length > 1 && (
          <button
            type="button"
            onClick={onToggleOverviewMapMode}
            aria-pressed={overviewMapMode}
            className={[
              'inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors',
              overviewMapMode
                ? 'border-accent/55 bg-accent/12 text-accent'
                : 'border-hairline bg-paper text-ink-muted hover:border-hairline-strong hover:text-ink',
            ].join(' ')}
          >
            <Globe2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{overviewMapMode ? '退出全局航迹图' : '在地图铺开全部足迹'}</span>
          </button>
        )}
      </div>

      {/* Regions & Camera gear telemetry */}
      {(stats.regions.length > 0 || stats.cameras.length > 0) && (
        <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-ink-muted">
          {stats.regions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
              <span>途经地区：</span>
              {stats.regions.slice(0, 6).map((r) => (
                <span
                  key={r.name}
                  className="rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink"
                >
                  {r.name}
                  <span className="tabular-nums-mono ml-1 text-ink-muted">{r.count}</span>
                </span>
              ))}
            </div>
          )}

          {stats.cameras.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Camera className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>常用机身：</span>
              {stats.cameras.slice(0, 4).map((cam) => (
                <span
                  key={cam.name}
                  className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink"
                >
                  {cam.name}
                  <span className="ml-1 text-ink-muted">×{cam.count}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Journey quick directory cards when multiple journeys exist */}
      {journeys.length > 1 && (
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {journeys.map((j) => {
            const selected = j.id === activeJourneyId;
            const cover = j.coverId ? mediaById.get(j.coverId) : undefined;
            const firstPhotoId = j.stops.flatMap((s) => s.mediaIds)[0];
            const firstPhoto = firstPhotoId ? mediaById.get(firstPhotoId) : undefined;
            const thumbMedia = cover ?? firstPhoto;
            const dateSpan = formatRange(j.startDate, j.endDate);
            return (
              <button
                key={j.id}
                type="button"
                onClick={() => onSelectJourney(j.id)}
                className={[
                  'flex items-center gap-3 rounded-[16px] border p-2.5 text-left transition-colors',
                  selected
                    ? 'border-accent/55 bg-paper'
                    : 'border-hairline bg-paper/70 hover:border-hairline-strong hover:bg-paper',
                ].join(' ')}
              >
                {thumbMedia && (
                  <span className="inline-flex h-12 shrink-0 items-center justify-center rounded-[10px] bg-paper p-1">
                    <img
                      src={thumbMedia.thumbnail || thumbMedia.preview || thumbMedia.url || `/api/files/${thumbMedia.id}?variant=thumbnail`}
                      alt=""
                      width={thumbMedia.width}
                      height={thumbMedia.height}
                      loading="lazy"
                      className="block h-10 w-auto rounded-[6px]"
                    />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium text-ink">{j.title}</div>
                  <div className="tabular-nums-mono mt-0.5 flex items-center gap-2 text-[11.5px] text-ink-muted">
                    <span>{j.stops.length} 站</span>
                    {dateSpan && <span className="truncate">{dateSpan}</span>}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
