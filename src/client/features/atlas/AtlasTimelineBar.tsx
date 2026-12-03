import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { formatDay } from '../../../shared/dates';
import type { Stop } from '../../../shared/types';

export type PlaybackSpeed = 1 | 1.5 | 2;

type AtlasTimelineBarProps = {
  stops: Stop[];
  activeStopIndex: number;
  playing: boolean;
  speed: PlaybackSpeed;
  compact?: boolean;
  showStationPills?: boolean;
  onSelectStop: (index: number) => void;
  onStartPlayback: () => void;
  onStopPlayback: () => void;
  onCycleSpeed: () => void;
};

export function AtlasTimelineBar({
  stops,
  activeStopIndex,
  playing,
  speed,
  compact = false,
  showStationPills = !compact,
  onSelectStop,
  onStartPlayback,
  onStopPlayback,
  onCycleSpeed,
}: AtlasTimelineBarProps) {
  if (stops.length === 0) return null;

  const clampedIdx = Math.max(0, Math.min(stops.length - 1, activeStopIndex));
  const activeStop = stops[clampedIdx];
  const progressRatio = stops.length > 1 ? ((clampedIdx + 1) / stops.length) * 100 : 100;

  return (
    <div
      role="region"
      aria-label="沿途路线进度与站点时间轴"
      className={
        compact
          ? 'mb-2.5 flex flex-wrap items-center gap-2 rounded-[16px] border border-hairline bg-surface/90 px-3 py-2'
          : 'mb-4 rounded-[20px] border border-hairline bg-surface/85 px-4 py-3 sm:px-5'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 w-full">
        {/* Playback & Step Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={clampedIdx <= 0}
            onClick={() => {
              onStopPlayback();
              onSelectStop(Math.max(0, clampedIdx - 1));
            }}
            aria-label="前往上一站"
            title="上一站"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink transition-colors hover:bg-surface-hover disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={stops.length <= 1}
            onClick={onStartPlayback}
            aria-pressed={playing}
            className={[
              'inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-opacity disabled:opacity-45',
              playing
                ? 'bg-accent text-white'
                : 'bg-cta-bg text-cta-text hover:opacity-90',
            ].join(' ')}
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>沿途回放</span>
          </button>

          {playing && (
            <button
              type="button"
              onClick={onStopPlayback}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-surface-hover"
            >
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              <span>暂停</span>
            </button>
          )}

          <button
            type="button"
            disabled={clampedIdx >= stops.length - 1}
            onClick={() => {
              onStopPlayback();
              onSelectStop(Math.min(stops.length - 1, clampedIdx + 1));
            }}
            aria-label="前往下一站"
            title="下一站"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline bg-paper text-ink transition-colors hover:bg-surface-hover disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>

          {stops.length > 1 && !compact && (
            <button
              type="button"
              onClick={onCycleSpeed}
              aria-label={`切换回放速率，当前 ${speed} 倍速`}
              title="切换回放速率"
              className="tabular-nums-mono inline-flex min-h-[30px] items-center rounded-full border border-hairline bg-paper/80 px-2.5 text-[11.5px] text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink"
            >
              {speed}×
            </button>
          )}
        </div>

        {/* Station Progress Indicator */}
        <div className="flex min-w-0 items-center gap-2.5">
          {activeStop && !compact && (
            <span className="hidden truncate text-[12.5px] font-medium text-ink sm:inline max-w-[200px]">
              {activeStop.name}
            </span>
          )}
          <span className="tabular-nums-mono shrink-0 text-[12px] text-ink-muted">
            第 {clampedIdx + 1} / {stops.length} 站
          </span>
        </div>
      </div>

      {/* Interactive Station Scrubber Rail */}
      <div className={compact ? 'mt-1.5 w-full' : 'mt-2.5 w-full'}>
        <div
          aria-label="路线进度"
          className="relative h-1.5 w-full overflow-hidden rounded-full bg-paper"
        >
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-300"
            style={{ width: `${progressRatio}%` }}
          />
        </div>

        {showStationPills && stops.length > 1 && stops.length <= 16 && (
          <div
            role="tablist"
            aria-label="站点快速切换"
            className={compact ? 'mt-1.5 flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden' : 'mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'}
          >
            {stops.map((stop, idx) => {
              const active = idx === clampedIdx;
              const visited = idx < clampedIdx;
              const dayStr = formatDay(stop.date);
              return (
                <button
                  key={stop.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    onStopPlayback();
                    onSelectStop(idx);
                  }}
                  title={`${idx + 1}. ${stop.name}${dayStr ? ` (${dayStr})` : ''}`}
                  className={[
                    'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                    active
                      ? 'border-accent/55 bg-paper font-medium text-ink'
                      : visited
                        ? 'border-hairline bg-paper/70 text-ink-muted hover:text-ink'
                        : 'border-transparent bg-transparent text-ink-muted hover:bg-paper/60 hover:text-ink',
                  ].join(' ')}
                >
                  <span
                    aria-hidden="true"
                    className={[
                      'h-1.5 w-1.5 rounded-full',
                      active ? 'bg-accent' : visited ? 'bg-postmark' : 'bg-ink-muted/40',
                    ].join(' ')}
                  />
                  <span className="tabular-nums-mono text-[10.5px] opacity-75">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="max-w-[96px] truncate">{stop.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
