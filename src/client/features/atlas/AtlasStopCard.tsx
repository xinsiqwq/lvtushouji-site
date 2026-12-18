import { useState } from 'react';
import { Check, Compass, Expand, ImageDown, Link2, Sunrise } from 'lucide-react';
import { formatDay } from '../../../shared/dates';
import type { Media, Stop } from '../../../shared/types';
import { AtlasPostmarkStamp } from './AtlasPostmarkStamp';

function formatCompactCoords(lat: number, lng: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  const latLabel = `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}`;
  const lngLabel = `${Math.abs(lng).toFixed(4)}° ${lng >= 0 ? 'E' : 'W'}`;
  return `${latLabel} · ${lngLabel}`;
}

function formatExifSummary(media?: Media): string {
  if (!media?.exif) return '';
  const { model, focalLength, aperture, shutter, iso } = media.exif;
  return [model, focalLength, aperture, shutter, iso ? `ISO ${iso}` : undefined]
    .filter(Boolean)
    .join(' · ');
}

function buildObservatoryHref(stop: Stop, media?: Media): string | null {
  const { lat, lng } = stop;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  const timeSource = media?.takenAt || `${stop.date}T21:30:00`;
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    time: timeSource,
    place: stop.name,
  });
  return `/observatory?${params.toString()}`;
}

function buildTwilightHref(stop: Stop, media?: Media): string | null {
  if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return null;
  const rawDate = (media?.takenAt || stop.date || '').slice(0, 10);
  const params = new URLSearchParams({
    tool: 'twilight',
    lat: stop.lat.toFixed(4),
    lng: stop.lng.toFixed(4),
    place: stop.name,
  });
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    params.set('date', rawDate);
  }
  return `/toolkit?${params.toString()}`;
}

function withShareParam(url: string, shareToken: string): string {
  if (!shareToken || !url.startsWith('/api/files/')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}share=${encodeURIComponent(shareToken)}`;
}

type AtlasStopCardProps = {
  stop: Stop;
  index: number;
  isActive: boolean;
  hideOnCollapsedMobile: boolean;
  compactMobile: boolean;
  segmentKm: number;
  shareToken: string;
  journeyId: string;
  mediaById: Map<string, Media>;
  photoIndexByMediaId: Map<string, number>;
  copiedStopId: string | null;
  exportingPostcardStopId: string | null;
  cardRef: (el: HTMLElement | null) => void;
  onSelectStop: () => void;
  onOpenDarkroom: (photoIndex: number, triggerEl: HTMLElement) => void;
  onNavigate: (href: string) => void;
  onCopyLink: (stopId: string) => void;
  onExportPostcard: (stop: Stop, index: number, media?: Media) => void;
};

export function AtlasStopCard({
  stop,
  index,
  isActive,
  hideOnCollapsedMobile,
  compactMobile,
  segmentKm,
  shareToken,
  mediaById,
  photoIndexByMediaId,
  copiedStopId,
  exportingPostcardStopId,
  cardRef,
  onSelectStop,
  onOpenDarkroom,
  onNavigate,
  onCopyLink,
  onExportPostcard,
}: AtlasStopCardProps) {
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [selectedMediaOffset, setSelectedMediaOffset] = useState(0);

  if (hideOnCollapsedMobile) {
    return null;
  }

  const stopMedia = stop.mediaIds
    .map((mid) => mediaById.get(mid))
    .filter((m): m is Media => Boolean(m));

  const safeMediaOffset = selectedMediaOffset < stopMedia.length ? selectedMediaOffset : 0;
  const primaryMedia = stopMedia[safeMediaOffset] ?? stopMedia[0];
  const displayDate = formatDay(primaryMedia?.takenAt || stop.date);
  const exifText = formatExifSummary(primaryMedia);
  const skyHref = buildObservatoryHref(stop, primaryMedia);
  const twilightHref = buildTwilightHref(stop, primaryMedia);
  const isLongNote = Boolean(stop.note && stop.note.length > 68);
  const hasValidCoords =
    typeof stop.lat === 'number' &&
    typeof stop.lng === 'number' &&
    Number.isFinite(stop.lat) &&
    Number.isFinite(stop.lng) &&
    Math.abs(stop.lat) <= 90 &&
    Math.abs(stop.lng) <= 180;

  if (compactMobile) {
    return (
      <article
        ref={cardRef}
        hidden={hideOnCollapsedMobile}
        aria-hidden={hideOnCollapsedMobile || undefined}
        aria-current={isActive ? 'step' : undefined}
        onClick={onSelectStop}
        className={[
          'cursor-pointer rounded-[18px] bg-paper p-2.5 transition-shadow',
          isActive ? 'ring-1 ring-accent/50' : 'border border-hairline',
        ].join(' ')}
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 truncate text-[15px] font-medium text-ink">
                <span className="tabular-nums-mono mr-1.5 text-[11px] text-ink-muted">
                  No.{String(index + 1).padStart(2, '0')}
                </span>
                {stop.name}
              </h2>
              {displayDate && <AtlasPostmarkStamp date={displayDate} stopIndex={index} compact />}
            </div>
            {stop.note && (
              <p className="font-editorial-serif mt-1 mb-0 line-clamp-1 text-[12.5px] text-ink-muted">
                {stop.note}
              </p>
            )}
            {(() => {
              const compactCoords = formatCompactCoords(stop.lat, stop.lng);
              const telemetryLine = [compactCoords, exifText].filter(Boolean).join(' · ');
              return telemetryLine ? (
                <div className="tabular-nums-mono mt-1 truncate text-[10.5px] text-ink-muted">
                  {telemetryLine}
                </div>
              ) : null;
            })()}
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-[11px] text-ink-muted">{stop.region || '沿途记录'}</span>
              {skyHref && (
                <a
                  href={skyHref}
                  onClick={(event) => {
                    event.stopPropagation();
                    event.preventDefault();
                    onNavigate(skyHref);
                  }}
                  className="inline-flex min-h-[26px] shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-surface px-2.5 text-[11px] font-medium text-accent no-underline"
                >
                  <Compass className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>回望此地当夜星空</span>
                </a>
              )}
            </div>
          </div>

          {stopMedia.length > 0 && (
            <div className="flex shrink-0 items-center gap-1.5">
              {stopMedia.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenDarkroom(photoIndexByMediaId.get(m.id) ?? 0, event.currentTarget);
                  }}
                  aria-label="在暗房查看摄影原件"
                  className="flex shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-paper p-0.5"
                >
                  <img
                    src={withShareParam(
                      m.thumbnail || m.preview || m.url || `/api/files/${m.id}?variant=thumbnail`,
                      shareToken,
                    )}
                    alt={m.caption || stop.name}
                    width={m.width || undefined}
                    height={m.height || undefined}
                    loading="lazy"
                    className="block h-[48px] w-auto rounded-[8px]"
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      </article>
    );
  }

  const primaryIsTallPortrait = Boolean(
    primaryMedia && primaryMedia.width > 0 && primaryMedia.height > primaryMedia.width * 1.15,
  );
  const primaryPhotoSrc = primaryMedia
    ? withShareParam(
        primaryMedia.thumbnail ||
          primaryMedia.preview ||
          primaryMedia.url ||
          `/api/files/${primaryMedia.id}?variant=thumbnail`,
        shareToken,
      )
    : '';
  const primaryThumbIdx = primaryMedia ? (photoIndexByMediaId.get(primaryMedia.id) ?? 0) : 0;

  return (
    <article
      ref={cardRef}
      hidden={hideOnCollapsedMobile}
      aria-hidden={hideOnCollapsedMobile || undefined}
      aria-current={isActive ? 'step' : undefined}
      onClick={onSelectStop}
      className={[
        'atlas-stop-card cursor-pointer rounded-[24px] bg-paper p-5 transition-[box-shadow,border-color] duration-200 sm:p-6',
        isActive
          ? 'ring-1 ring-accent/45 shadow-sm'
          : 'border border-hairline hover:border-hairline-strong',
      ].join(' ')}
    >
      {/* Header Row: Station Number, Title, Region & Distance, Archival SVG Postmark */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-muted">
              No. {String(index + 1).padStart(2, '0')}
            </span>
            {stop.region && (
              <span className="text-[12.5px] text-ink-muted">{stop.region}</span>
            )}
            {segmentKm > 0 && (
              <span className="tabular-nums-mono rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-postmark">
                距上一站 +{segmentKm.toLocaleString('en-US')} km
              </span>
            )}
          </div>

          <h2 className="mt-2 mb-0 text-[19px] font-medium tracking-[-0.02em] text-ink">
            {stop.name}
          </h2>
        </div>

        {displayDate && <AtlasPostmarkStamp date={displayDate} stopIndex={index} />}
      </div>

      {/* Full-Width Bone-White Mounted Photography (Strictly preserves natural aspect ratio!) */}
      {primaryMedia && (
        <div className="mt-4">
          <div className="rounded-[16px] border border-hairline bg-paper p-1.5 shadow-2xs sm:p-2">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelectStop();
                onOpenDarkroom(primaryThumbIdx, event.currentTarget);
              }}
              aria-label="在暗房查看摄影原件"
              className="group relative flex w-full cursor-zoom-in justify-center overflow-hidden rounded-[10px] border-0 bg-paper p-0 text-left"
            >
              <img
                src={primaryPhotoSrc}
                alt={primaryMedia.caption || stop.name}
                width={primaryMedia.width || undefined}
                height={primaryMedia.height || undefined}
                loading="lazy"
                decoding="async"
                className={
                  primaryIsTallPortrait
                    ? 'mx-auto block h-auto max-h-[380px] w-auto max-w-full rounded-[8px]'
                    : 'block h-auto w-full rounded-[8px]'
                }
              />
              <span className="touch-reveal-badge pointer-events-none absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-full bg-[#0b0c0e]/70 px-2.5 py-1 text-[11px] text-white/90 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                <Expand className="h-3 w-3" aria-hidden="true" />
                <span>暗房细看</span>
              </span>
            </button>
          </div>

          {primaryMedia.caption && (
            <p className="font-editorial-serif mt-2 mb-0 text-[12.5px] leading-relaxed text-ink-muted">
              {primaryMedia.caption}
            </p>
          )}

          {/* Multi-photo contact-sheet strip showing alternate frames (no duplicate of spotlight image!) */}
          {stopMedia.length > 1 && (
            <div
              className="mt-2.5 flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]"
              role="group"
              aria-label="切换本站影像"
            >
              {stopMedia.map((m, mIdx) => {
                if (mIdx === safeMediaOffset) return null;
                const thumbSrc = withShareParam(
                  m.thumbnail || `/api/files/${m.id}?variant=thumbnail`,
                  shareToken,
                );
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setSelectedMediaOffset(mIdx);
                    }}
                    aria-label={`为主图切换至第 ${mIdx + 1} 张照片`}
                    className="shrink-0 overflow-hidden rounded-[10px] border border-hairline bg-paper p-0.5 opacity-85 transition-opacity hover:border-accent/50 hover:opacity-100"
                  >
                    <img
                      src={thumbSrc}
                      alt={m.caption || `${stop.name}-${mIdx + 1}`}
                      width={m.width || undefined}
                      height={m.height || undefined}
                      loading="lazy"
                      className="block h-[54px] w-auto max-w-none rounded-[7px]"
                    />
                  </button>
                );
              })}
              <span className="tabular-nums-mono shrink-0 pl-1 text-[11px] text-ink-muted">
                共 {stopMedia.length} 帧 · 点击切换主图
              </span>
            </div>
          )}
        </div>
      )}

      {/* Editorial Serif Note */}
      {stop.note && (
        <div className="mt-3.5">
          <p
            className={[
              'font-editorial-serif mb-0 break-words text-[14.5px] leading-[1.8] text-ink',
              noteExpanded ? '' : 'line-clamp-3',
            ].join(' ')}
          >
            {stop.note}
          </p>
          {isLongNote && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setNoteExpanded((prev) => !prev);
              }}
              className="mt-1 inline-flex items-center text-[12px] font-medium text-accent hover:underline"
            >
              {noteExpanded ? '收起全文' : '展开全文'}
            </button>
          )}
        </div>
      )}

      {/* Technical EXIF, Coordinates & Cross-Module Action Footer */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 border-t border-hairline pt-3">
        <div className="tabular-nums-mono flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-ink-muted">
          {exifText && <span>{exifText}</span>}
          {hasValidCoords && (
            <span>
              {Math.abs(stop.lat).toFixed(4)}° {stop.lat >= 0 ? 'N' : 'S'} /{' '}
              {Math.abs(stop.lng).toFixed(4)}° {stop.lng >= 0 ? 'E' : 'W'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {skyHref && (
            <a
              href={skyHref}
              onClick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                onNavigate(skyHref);
              }}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-surface px-3 text-[12px] font-medium text-accent no-underline transition-colors hover:bg-surface-hover"
            >
              <Compass className="h-3.5 w-3.5" aria-hidden="true" />
              <span>回望此地当夜星空</span>
            </a>
          )}
          {twilightHref && (
            <a
              href={twilightHref}
              onClick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                onNavigate(twilightHref);
              }}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-ink-muted no-underline transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <Sunrise className="h-3.5 w-3.5 text-postmark" aria-hidden="true" />
              <span>晨昏罗盘</span>
            </a>
          )}
          <button
            type="button"
            disabled={exportingPostcardStopId === stop.id}
            onClick={(event) => {
              event.stopPropagation();
              onExportPostcard(stop, index, primaryMedia);
            }}
            title="导出本站 1200×1600 旅图明信片"
            className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50"
          >
            <ImageDown className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{exportingPostcardStopId === stop.id ? '冲印中…' : '明信片'}</span>
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onCopyLink(stop.id);
            }}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[12px] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
          >
            {copiedStopId === stop.id ? (
              <Check className="h-3 w-3 text-accent" aria-hidden="true" />
            ) : (
              <Link2 className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{copiedStopId === stop.id ? '已复制' : '复制链接'}</span>
          </button>
        </div>
      </div>
    </article>
  );
}
