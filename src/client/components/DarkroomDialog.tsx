import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Bookmark, ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, X } from 'lucide-react';
import type { ExifSummary } from '../../shared/types';
import { formatDay } from '../../shared/dates';

export type DarkroomPhoto = {
  id: string;
  title: string;
  caption?: string;
  previewUrl: string;
  takenAt?: string | null;
  lat?: number | null;
  lng?: number | null;
  exif?: ExifSummary;
  journeyId?: string;
  stopId?: string;
};

type DarkroomDialogProps = {
  photos: DarkroomPhoto[];
  activeIndex: number | null;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
  returnFocusEl?: HTMLElement | null;
  renderActions?: (photo: DarkroomPhoto) => ReactNode;
  isBookmarked?: (photo: DarkroomPhoto) => boolean;
  onToggleBookmark?: (photo: DarkroomPhoto) => void;
  bookmarkBusyId?: string | null;
};

let cachedDisplayTransitionSupport: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedDisplayTransitionSupport !== undefined) return cachedDisplayTransitionSupport;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransitionSupport;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

async function closeTopLayer(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    dialog.removeAttribute('data-closing');
  }
  if (dialog.open) {
    dialog.close();
  }
}

function formatExifLine(exif?: ExifSummary): string {
  if (!exif) return '';
  const parts = [exif.model, exif.focalLength, exif.aperture, exif.shutter, exif.iso ? `ISO ${exif.iso}` : undefined].filter(
    Boolean,
  );
  return parts.join(' · ');
}

export function DarkroomDialog({
  photos,
  activeIndex,
  onChangeIndex,
  onClose,
  returnFocusEl,
  renderActions,
  isBookmarked,
  onToggleBookmark,
  bookmarkBusyId,
}: DarkroomDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const backdropPressOutsideRef = useRef(false);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ active: boolean; startDist: number; startScale: number }>({
    active: false,
    startDist: 0,
    startScale: 1,
  });
  const swipeRef = useRef<{ active: boolean; pointerId: number; startX: number; startY: number }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
  });
  const lastTapRef = useRef<{ time: number; x: number; y: number }>({ time: 0, x: 0, y: 0 });
  const touchTapCandidateRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);
  const lastTouchDoubleTapAtRef = useRef<number>(0);
  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
  });

  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const isOpen = activeIndex !== null && photos[activeIndex] !== undefined;
  const activePhoto = isOpen ? photos[activeIndex] : null;
  const zoomed = scale > 1.01;

  const clampPan = useCallback((nextX: number, nextY: number, targetScale: number) => {
    if (targetScale <= 1.01) return { x: 0, y: 0 };
    const vp = viewportRef.current;
    const img = imgRef.current;
    const baseW = img?.clientWidth || vp?.clientWidth || 640;
    const baseH = img?.clientHeight || vp?.clientHeight || 420;
    const vpW = vp?.clientWidth || baseW;
    const vpH = vp?.clientHeight || baseH;
    const maxX = Math.max(0, (baseW * targetScale - vpW * 0.85) / 2);
    const maxY = Math.max(0, (baseH * targetScale - vpH * 0.85) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, nextX)),
      y: Math.max(-maxY, Math.min(maxY, nextY)),
    };
  }, []);

  const resetTransform = useCallback(() => {
    setScale(1);
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    resetTransform();
    setLoadError(false);
    setRetryCount(0);
    pointersRef.current.clear();
    pinchRef.current.active = false;
    dragRef.current.active = false;
    swipeRef.current.active = false;
    touchTapCandidateRef.current = null;
    setDragging(false);
  }, [activeIndex, activePhoto?.id, resetTransform]);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      onClose();
      return;
    }
    void closeTopLayer(dialog);
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && !dialog.open) {
      previousActiveRef.current =
        returnFocusEl ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      dialog.removeAttribute('data-closing');
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.removeAttribute('data-closing');
      dialog.close();
    }
  }, [isOpen, returnFocusEl]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.removeAttribute('data-closing');
      const restoreTarget = returnFocusEl ?? previousActiveRef.current;
      onClose();
      if (restoreTarget && restoreTarget.isConnected) {
        requestAnimationFrame(() => restoreTarget.focus());
      }
    };

    const handleCancel = (event: Event) => {
      event.preventDefault();
      void closeTopLayer(dialog);
    };

    // Mandatory fallback for browsers without closedBy support (e.g. Safari):
    // Track pointerdown outside dialog so dragging from inside out never closes unexpectedly.
    const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    const isOutsideDialog = (clientX: number, clientY: number) => {
      const rect = dialog.getBoundingClientRect();
      return !(
        rect.top <= clientY &&
        clientY <= rect.top + rect.height &&
        rect.left <= clientX &&
        clientX <= rect.left + rect.width
      );
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (supportsClosedBy) return;
      backdropPressOutsideRef.current =
        event.target === dialog && isOutsideDialog(event.clientX, event.clientY);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (supportsClosedBy) return;
      const startedOutside = backdropPressOutsideRef.current;
      backdropPressOutsideRef.current = false;
      if (startedOutside && event.target === dialog && isOutsideDialog(event.clientX, event.clientY)) {
        void closeTopLayer(dialog);
      }
    };

    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [onClose, returnFocusEl]);

  // Native non-passive wheel listener avoids browser passive wheel console warnings
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || !isOpen) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.25 : -0.25;
      setScale((prev) => {
        const next = Math.min(4, Math.max(1, Number((prev + delta).toFixed(2))));
        setPan((cur) => clampPan(cur.x, cur.y, next));
        return next;
      });
    };
    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [clampPan, isOpen]);

  const canNavigate = photos.length > 1 && !zoomed;
  const goPrev = useCallback(() => {
    if (!canNavigate || activeIndex === null) return;
    onChangeIndex((activeIndex - 1 + photos.length) % photos.length);
  }, [activeIndex, canNavigate, onChangeIndex, photos.length]);

  const goNext = useCallback(() => {
    if (!canNavigate || activeIndex === null) return;
    onChangeIndex((activeIndex + 1) % photos.length);
  }, [activeIndex, canNavigate, onChangeIndex, photos.length]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        if (!zoomed && photos.length > 1) {
          event.preventDefault();
          goPrev();
        }
      } else if (event.key === 'ArrowRight') {
        if (!zoomed && photos.length > 1) {
          event.preventDefault();
          goNext();
        }
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setScale((s) => Math.min(4, Number((s + 0.5).toFixed(2))));
      } else if (event.key === '-') {
        event.preventDefault();
        setScale((s) => {
          const next = Math.max(1, Number((s - 0.5).toFixed(2)));
          if (next <= 1) setPan({ x: 0, y: 0 });
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev, isOpen, photos.length, zoomed]);

  const imageSrc = activePhoto
    ? retryCount > 0
      ? `${activePhoto.previewUrl}${activePhoto.previewUrl.includes('?') ? '&' : '?'}retry=${retryCount}`
      : activePhoto.previewUrl
    : '';

  const exifLine = formatExifLine(activePhoto?.exif);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-label="暗房大图查看"
      className="darkroom-dialog deep-space m-auto w-[min(94vw,1160px)] max-h-[92dvh] overflow-hidden rounded-[24px] border border-hairline bg-page p-0 text-ink shadow-2xl"
    >
      {activePhoto && (
        <div className="flex max-h-[92dvh] flex-col">
          {/* Top toolbar: title + bookmark + close pinned on first row so close is never clipped on 375/390px screens */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-hairline px-3.5 py-2.5 sm:px-6 sm:py-3">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              {photos.length > 1 && activeIndex !== null && (
                <span className="tabular-nums-mono shrink-0 rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  {activeIndex + 1} / {photos.length}
                </span>
              )}
              <span className="truncate text-[14px] font-medium text-ink sm:text-[14.5px]">
                {activePhoto.title}
              </span>
              {activePhoto.takenAt && formatDay(activePhoto.takenAt) && (
                <span className="tabular-nums-mono hidden shrink-0 text-[12px] text-postmark sm:inline">
                  {formatDay(activePhoto.takenAt)}
                </span>
              )}
            </div>

            {/* Always-reachable primary actions (bookmark & close) pinned to top-right */}
            <div className="flex shrink-0 items-center gap-1.5 sm:order-3">
              {onToggleBookmark && (
                <button
                  type="button"
                  disabled={bookmarkBusyId === activePhoto.id}
                  onClick={() => onToggleBookmark(activePhoto)}
                  aria-pressed={isBookmarked?.(activePhoto) ?? false}
                  aria-label={isBookmarked?.(activePhoto) ? '取消收藏摄影作品' : '收藏摄影作品'}
                  className={[
                    'inline-flex h-9 items-center gap-1 rounded-full border px-2.5 text-[12.5px] font-medium transition-colors disabled:opacity-50 sm:px-3',
                    isBookmarked?.(activePhoto)
                      ? 'border-postmark/50 bg-postmark/15 text-postmark hover:bg-postmark/20'
                      : 'border-hairline bg-surface text-ink hover:bg-surface-hover',
                  ].join(' ')}
                >
                  <Bookmark
                    className={`h-3.5 w-3.5 ${isBookmarked?.(activePhoto) ? 'fill-current' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="hidden min-[390px]:inline">
                    {isBookmarked?.(activePhoto) ? '已收藏' : '收藏'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={requestClose}
                aria-label="关闭暗房灯箱"
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[13px] font-medium text-ink transition-colors hover:bg-surface-hover"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                <span>关闭</span>
              </button>
            </div>

            {/* Zoom & navigation controls wrap cleanly onto second row on narrow portrait phones */}
            <div className="flex w-full flex-wrap items-center justify-center gap-1.5 sm:order-2 sm:w-auto sm:justify-end">
              <button
                type="button"
                onClick={() =>
                  setScale((s) => {
                    const next = Math.max(1, Number((s - 0.5).toFixed(2)));
                    setPan((cur) => clampPan(cur.x, cur.y, next));
                    return next;
                  })
                }
                disabled={scale <= 1}
                aria-label="缩小"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-surface text-ink transition-colors hover:bg-surface-hover disabled:opacity-40"
              >
                <Minus className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="tabular-nums-mono min-w-[40px] text-center text-[12px] text-ink-muted">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() =>
                  setScale((s) => {
                    const next = Math.min(4, Number((s + 0.5).toFixed(2)));
                    setPan((cur) => clampPan(cur.x, cur.y, next));
                    return next;
                  })
                }
                aria-label="放大"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-surface text-ink transition-colors hover:bg-surface-hover"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={resetTransform}
                aria-label="重置缩放"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-surface text-ink transition-colors hover:bg-surface-hover"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              </button>

              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={goPrev}
                    disabled={zoomed}
                    aria-label="上一张"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-surface text-ink transition-colors hover:bg-surface-hover disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    disabled={zoomed}
                    aria-label="下一张"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline bg-surface text-ink transition-colors hover:bg-surface-hover disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Image viewport: supports native wheel zoom, pointer-captured pan with bounds, pinch zoom, double-tap zoom & swipe */}
          <div
            ref={viewportRef}
            className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden bg-page p-4 select-none sm:min-h-[300px] sm:p-6"
            style={{ touchAction: 'none' }}
            onDoubleClick={() => {
              // Ignore synthetic mouse dblclick fired immediately after touch double-tap on Android browsers
              if (Date.now() - lastTouchDoubleTapAtRef.current < 450) {
                return;
              }
              if (zoomed) {
                resetTransform();
              } else {
                setScale(2.2);
              }
            }}
            onPointerDown={(event) => {
              const evtTarget = event.target as HTMLElement | null;
              if (evtTarget?.closest('button, a, input, select, textarea')) {
                return;
              }
              const target = event.currentTarget;
              pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
              try {
                target.setPointerCapture(event.pointerId);
              } catch {
                // Ignore synthetic events without active pointer
              }

              if (pointersRef.current.size === 2) {
                const pts = Array.from(pointersRef.current.values());
                const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
                pinchRef.current = { active: true, startDist: Math.max(10, dist), startScale: scale };
                dragRef.current.active = false;
                swipeRef.current.active = false;
                touchTapCandidateRef.current = null;
                setDragging(true);
                return;
              }

              // Track single-finger touch tap independently of zoomed state so double-tap works both to zoom in and zoom out
              if (event.pointerType === 'touch' && pointersRef.current.size === 1) {
                touchTapCandidateRef.current = {
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startY: event.clientY,
                };
              } else {
                touchTapCandidateRef.current = null;
              }

              if (zoomed) {
                dragRef.current = {
                  active: true,
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startY: event.clientY,
                  baseX: pan.x,
                  baseY: pan.y,
                };
                setDragging(true);
              } else {
                swipeRef.current = {
                  active: true,
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startY: event.clientY,
                };
              }
            }}
            onPointerMove={(event) => {
              if (pointersRef.current.has(event.pointerId)) {
                pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
              }
              if (pinchRef.current.active && pointersRef.current.size >= 2) {
                const pts = Array.from(pointersRef.current.values());
                const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
                const ratio = dist / pinchRef.current.startDist;
                const next = Math.min(4, Math.max(1, Number((pinchRef.current.startScale * ratio).toFixed(2))));
                setScale(next);
                setPan((cur) => clampPan(cur.x, cur.y, next));
                return;
              }
              if (dragRef.current.active && dragRef.current.pointerId === event.pointerId) {
                const nextX = dragRef.current.baseX + (event.clientX - dragRef.current.startX);
                const nextY = dragRef.current.baseY + (event.clientY - dragRef.current.startY);
                setPan(clampPan(nextX, nextY, scale));
              }
            }}
            onPointerUp={(event) => {
              pointersRef.current.delete(event.pointerId);
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                try {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                } catch {
                  // Ignore
                }
              }
              if (pinchRef.current.active && pointersRef.current.size < 2) {
                pinchRef.current.active = false;
                setDragging(false);
              }
              if (dragRef.current.active && dragRef.current.pointerId === event.pointerId) {
                dragRef.current.active = false;
                setDragging(false);
              }
              let swiped = false;
              if (swipeRef.current.active && swipeRef.current.pointerId === event.pointerId) {
                const dx = event.clientX - swipeRef.current.startX;
                const dy = event.clientY - swipeRef.current.startY;
                swipeRef.current.active = false;
                if (!zoomed && photos.length > 1 && Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                  swiped = true;
                  touchTapCandidateRef.current = null;
                  if (dx < 0) goNext();
                  else goPrev();
                }
              }
              // Independent touch double-tap zoom toggle (works when zoomed or unzoomed)
              const tapCandidate = touchTapCandidateRef.current;
              if (!swiped && tapCandidate && tapCandidate.pointerId === event.pointerId) {
                touchTapCandidateRef.current = null;
                const moveDist = Math.hypot(
                  event.clientX - tapCandidate.startX,
                  event.clientY - tapCandidate.startY,
                );
                if (event.pointerType === 'touch' && moveDist < 14) {
                  const now = Date.now();
                  const prevTap = lastTapRef.current;
                  if (now - prevTap.time < 320 && Math.hypot(event.clientX - prevTap.x, event.clientY - prevTap.y) < 36) {
                    lastTapRef.current = { time: 0, x: 0, y: 0 };
                    lastTouchDoubleTapAtRef.current = now;
                    if (zoomed) resetTransform();
                    else setScale(2.2);
                  } else {
                    lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
                  }
                }
              }
            }}
            onPointerCancel={(event) => {
              pointersRef.current.delete(event.pointerId);
              pinchRef.current.active = false;
              dragRef.current.active = false;
              swipeRef.current.active = false;
              touchTapCandidateRef.current = null;
              setDragging(false);
            }}
          >
            {loadError ? (
              <div className="flex flex-col items-center gap-3 py-12 text-center">
                <p className="m-0 text-[14px] text-ink-muted">这张照片暂时没有展开成功。</p>
                <button
                  type="button"
                  onClick={() => {
                    setLoadError(false);
                    setRetryCount((n) => n + 1);
                  }}
                  className="rounded-full bg-surface px-4 py-2 text-[13px] font-medium text-ink hover:bg-surface-hover"
                >
                  重试加载
                </button>
              </div>
            ) : (
              <img
                ref={imgRef}
                src={imageSrc}
                alt={activePhoto.caption || activePhoto.title}
                onError={() => setLoadError(true)}
                onLoad={() => setLoadError(false)}
                draggable={false}
                className="max-h-[68dvh] w-auto max-w-full rounded-[6px] object-contain"
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`,
                  transformOrigin: 'center center',
                  cursor: zoomed ? (dragging ? 'grabbing' : 'grab') : 'zoom-in',
                  transition: dragging ? 'none' : 'transform 140ms var(--ease-editorial)',
                }}
              />
            )}
          </div>

          {/* Caption, EXIF & optional cross-module actions footer */}
          {(activePhoto.caption ||
            exifLine ||
            renderActions ||
            (activePhoto.lat !== null && activePhoto.lat !== undefined)) && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-surface px-4 py-3 text-[12.5px] sm:px-6">
              <div className="min-w-0 flex-1">
                <p className="font-editorial-serif m-0 max-w-[680px] text-ink">
                  {activePhoto.caption || activePhoto.title}
                </p>
                <div className="tabular-nums-mono mt-1 flex flex-wrap items-center gap-3 text-[12px] text-ink-muted">
                  {exifLine && <span>{exifLine}</span>}
                  {typeof activePhoto.lat === 'number' && typeof activePhoto.lng === 'number' && (
                    <span>
                      {Math.abs(activePhoto.lat).toFixed(4)}° {activePhoto.lat >= 0 ? 'N' : 'S'},{' '}
                      {Math.abs(activePhoto.lng).toFixed(4)}° {activePhoto.lng >= 0 ? 'E' : 'W'}
                    </span>
                  )}
                </div>
              </div>
              {renderActions && (
                <div className="flex flex-wrap items-center gap-1.5">{renderActions(activePhoto)}</div>
              )}
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
