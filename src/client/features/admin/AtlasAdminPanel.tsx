import { useEffect, useMemo, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Copy,
  Crosshair,
  ExternalLink,
  GitMerge,
  Image as ImageIcon,
  Layers,
  Link2,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Route,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { localDay } from '../../../shared/dates';
import type { AdminSnapshot, ExifSummary, Journey, Media, Stop } from '../../../shared/types';
import { DarkroomDialog, type DarkroomPhoto } from '../../components/DarkroomDialog';
import { apiJson } from '../../lib/api';
import { processAtlasImage } from '../../lib/exif-webp';
import { computeJourneyDistanceKm, isValidCoord } from '../atlas/atlas-geo';
import { AdminMapPicker } from './AdminMapPicker';
import { clusterMediaIntoStops, mergeAdjacentStops } from './exif-cluster';
import { JourneyImportWizard } from './JourneyImportWizard';
import { MediaPickerDialog } from './MediaPickerDialog';
import { inferMissingCoordsFromNeighbors, parseRouteFile } from './route-import';

type AtlasAdminPanelProps = {
  snapshot: AdminSnapshot;
  onRefresh: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

type AtlasSubView = 'journeys' | 'media';
type MediaLibraryFilter = 'all' | 'unlinked' | 'linked';

type MapPickerTarget =
  | {
      kind: 'pending-batch';
      mediaIds: string[];
      title: string;
      subtitle: string;
      lat: number | null;
      lng: number | null;
    }
  | {
      kind: 'stop';
      stopIndex: number;
      title: string;
      subtitle: string;
      lat: number;
      lng: number;
    };

type MediaPatchItem = {
  id: string;
  lat?: number | null;
  lng?: number | null;
  confirmed?: boolean;
  caption?: string;
};

type UploadedPhotoOutcome = {
  media: Media;
  inheritedStopCoords: boolean;
};

const UPLOAD_CONCURRENCY = 3;
const PATCH_BATCH_LIMIT = 100;

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|avif|heic|heif)$/i.test(file.name);
}

function isRouteFile(file: File): boolean {
  return /\.(gpx|geojson|kml|json)$/i.test(file.name);
}

function isPlaceholderStopName(name: string): boolean {
  const trimmed = name.trim();
  return (
    !trimmed ||
    trimmed === '新站点' ||
    trimmed === '未命名站点' ||
    /^归集站点\s*\d+$/.test(trimmed) ||
    /^轨迹站点\s*\d+$/.test(trimmed)
  );
}

function formatExifSummary(exif?: ExifSummary): string {
  if (!exif) return '';
  return [
    exif.model,
    exif.focalLength,
    exif.aperture,
    exif.shutter,
    exif.iso ? `ISO ${exif.iso}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

function formatTakenAtShort(takenAt: string | null): string {
  if (!takenAt) return '';
  const trimmed = takenAt.trim();
  if (trimmed.length >= 16 && trimmed.includes('T')) {
    return `${trimmed.slice(0, 10)} ${trimmed.slice(11, 16)}`;
  }
  return trimmed.slice(0, 10);
}

function generateShareToken(length = 20): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet.charAt(bytes[i]! % alphabet.length);
  }
  return out;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall through to textarea fallback */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function createBlankJourney(sortOrder: number): Journey {
  const today = new Date().toISOString().slice(0, 10);
  return {
    id: `journey_${Date.now().toString(36)}`,
    title: '',
    subtitle: '',
    startDate: today,
    endDate: today,
    visibility: 'private',
    coverId: null,
    stops: [],
    createdAt: new Date().toISOString(),
    sortOrder,
    shareToken: null,
  };
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const current = cursor;
        cursor += 1;
        if (current >= items.length) break;
        try {
          const value = await worker(items[current]!, current);
          results[current] = { status: 'fulfilled', value };
        } catch (reason) {
          results[current] = { status: 'rejected', reason };
        }
      }
    }),
  );

  return results;
}

async function uploadSingleProcessedImage(
  file: File,
  fallbackCoords?: { lat: number; lng: number },
): Promise<UploadedPhotoOutcome> {
  const processed = await processAtlasImage(file);
  const form = new FormData();
  form.append('files', processed.file, processed.file.name);
  form.append('thumbnail', processed.thumbnail, 'thumb-600.webp');
  form.append('preview', processed.preview, 'preview-1600.webp');
  form.append('width', String(processed.width));
  form.append('height', String(processed.height));
  if (processed.takenAt) form.append('takenAt', processed.takenAt);

  let inheritedStopCoords = false;
  if (processed.lat !== null && processed.lng !== null) {
    form.append('lat', String(processed.lat));
    form.append('lng', String(processed.lng));
    form.append('confirmed', String(processed.confirmed));
  } else if (fallbackCoords && isValidCoord(fallbackCoords.lat, fallbackCoords.lng)) {
    form.append('lat', String(fallbackCoords.lat));
    form.append('lng', String(fallbackCoords.lng));
    form.append('confirmed', 'true');
    inheritedStopCoords = true;
  }

  if (processed.exif) form.append('exif', JSON.stringify(processed.exif));

  const res = await apiJson<{ media: Media[] }>('/api/media', {
    method: 'POST',
    body: form,
  });
  const created = res.media[0];
  if (!created) {
    throw new Error(`上传「${file.name}」未返回有效影像记录`);
  }
  return { media: created, inheritedStopCoords };
}

async function patchMediaBatch(updates: readonly MediaPatchItem[]): Promise<void> {
  for (let i = 0; i < updates.length; i += PATCH_BATCH_LIMIT) {
    const chunk = updates.slice(i, i + PATCH_BATCH_LIMIT);
    await apiJson<{ media: Media[] }>('/api/media', {
      method: 'PATCH',
      json: chunk,
    });
  }
}

function syncJourneyDateRange(prev: Journey, nextStops: Stop[]): { startDate: string; endDate: string } {
  const allDates = nextStops
    .map((s) => localDay(s.date))
    .filter((d) => d.length === 10)
    .sort();
  if (allDates.length === 0) {
    return { startDate: prev.startDate, endDate: prev.endDate };
  }
  const firstDate = allDates[0]!;
  const lastDate = allDates[allDates.length - 1]!;
  const nextStart =
    prev.stops.length === 0 || firstDate < prev.startDate.slice(0, 10) ? firstDate : prev.startDate;
  const nextEnd =
    prev.stops.length === 0 || lastDate > prev.endDate.slice(0, 10) ? lastDate : prev.endDate;
  return {
    startDate: nextStart,
    endDate: nextEnd < nextStart ? nextStart : nextEnd,
  };
}

export function AtlasAdminPanel({
  snapshot,
  onRefresh,
  onStatus,
  onError,
  onDirtyChange,
}: AtlasAdminPanelProps) {
  const [activeView, setActiveView] = useState<AtlasSubView>('journeys');

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardInitialFiles, setWizardInitialFiles] = useState<File[]>([]);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [heroDragOver, setHeroDragOver] = useState(false);

  const [stopUploadingId, setStopUploadingId] = useState<string | null>(null);
  const [stopUploadProgress, setStopUploadProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [stopDragOverId, setStopDragOverId] = useState<string | null>(null);
  const [importingRoute, setImportingRoute] = useState(false);

  const [collapsedStopIds, setCollapsedStopIds] = useState<Record<string, boolean>>({});
  const [coordsDraft, setCoordsDraft] = useState<
    Record<string, { lat: string; lng: string; caption: string }>
  >({});
  const [captionDrafts, setCaptionDrafts] = useState<Record<string, string>>({});
  const [savingCaptionId, setSavingCaptionId] = useState<string | null>(null);
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([]);
  const [batchLocating, setBatchLocating] = useState(false);

  const [mediaFilter, setMediaFilter] = useState<MediaLibraryFilter>('all');
  const [mediaSearch, setMediaSearch] = useState('');

  const [editingJourney, setEditingJourney] = useState<Journey>(() =>
    snapshot.library.journeys[0]
      ? { ...snapshot.library.journeys[0] }
      : createBlankJourney(0),
  );
  const [savingJourney, setSavingJourney] = useState(false);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const [showAllCoverCandidates, setShowAllCoverCandidates] = useState(false);

  const [mediaPickerStopIndex, setMediaPickerStopIndex] = useState<number | null>(null);
  const [mapPickerTarget, setMapPickerTarget] = useState<MapPickerTarget | null>(null);
  const [darkroomList, setDarkroomList] = useState<DarkroomPhoto[]>([]);
  const [darkroomIndex, setDarkroomIndex] = useState<number | null>(null);

  const isJourneyDirty = useMemo(() => {
    const saved = snapshot.library.journeys.find((j) => j.id === editingJourney.id);
    if (!saved) {
      return Boolean(editingJourney.title.trim() || editingJourney.stops.length > 0);
    }
    return JSON.stringify(saved) !== JSON.stringify(editingJourney);
  }, [editingJourney, snapshot.library.journeys]);

  useEffect(() => {
    onDirtyChange?.(isJourneyDirty);
    if (!isJourneyDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      onDirtyChange?.(false);
    };
  }, [isJourneyDirty, onDirtyChange]);

  const pendingMedia = useMemo(
    () => snapshot.library.media.filter((m) => m.lat === null || m.lng === null || !m.confirmed),
    [snapshot.library.media],
  );
  const confirmedMedia = useMemo(
    () => snapshot.library.media.filter((m) => m.lat !== null && m.lng !== null && m.confirmed),
    [snapshot.library.media],
  );

  const mediaById = useMemo(() => {
    const map = new Map<string, Media>();
    for (const m of snapshot.library.media) {
      map.set(m.id, m);
    }
    return map;
  }, [snapshot.library.media]);

  const validSelectedPendingIds = useMemo(() => {
    const pendingSet = new Set(pendingMedia.map((m) => m.id));
    return selectedPendingIds.filter((id) => pendingSet.has(id));
  }, [pendingMedia, selectedPendingIds]);

  const validSelectedPendingSet = useMemo(
    () => new Set(validSelectedPendingIds),
    [validSelectedPendingIds],
  );

  const allPendingSelected =
    pendingMedia.length > 0 && validSelectedPendingIds.length === pendingMedia.length;

  // Media linked in any saved journey
  const persistedLinkedMediaIds = useMemo(() => {
    const set = new Set<string>();
    for (const j of snapshot.library.journeys) {
      if (j.coverId) set.add(j.coverId);
      for (const s of j.stops) {
        for (const mid of s.mediaIds) set.add(mid);
      }
    }
    return set;
  }, [snapshot.library.journeys]);

  // Media linked in the currently edited journey stops
  const currentJourneyMediaIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of editingJourney.stops) {
      for (const mid of s.mediaIds) set.add(mid);
    }
    return set;
  }, [editingJourney.stops]);

  const journeyCoverCandidates = useMemo(() => {
    const primary = confirmedMedia.filter((m) => currentJourneyMediaIds.has(m.id));
    if (
      editingJourney.coverId &&
      !currentJourneyMediaIds.has(editingJourney.coverId)
    ) {
      const currentCover = confirmedMedia.find((m) => m.id === editingJourney.coverId);
      if (currentCover) return [currentCover, ...primary];
    }
    return primary;
  }, [confirmedMedia, currentJourneyMediaIds, editingJourney.coverId]);

  const allCoverCandidates = useMemo(() => {
    const primary = confirmedMedia.filter((m) => currentJourneyMediaIds.has(m.id));
    const secondary = confirmedMedia.filter((m) => !currentJourneyMediaIds.has(m.id));
    return [...primary, ...secondary];
  }, [confirmedMedia, currentJourneyMediaIds]);

  const visibleCoverCandidates = showAllCoverCandidates
    ? allCoverCandidates
    : journeyCoverCandidates;

  const linkedConfirmedCount = useMemo(
    () => confirmedMedia.filter((m) => persistedLinkedMediaIds.has(m.id)).length,
    [confirmedMedia, persistedLinkedMediaIds],
  );
  const unlinkedConfirmedCount = confirmedMedia.length - linkedConfirmedCount;

  const filteredConfirmedMedia = useMemo(() => {
    const q = mediaSearch.trim().toLowerCase();
    return confirmedMedia.filter((m) => {
      const linked = persistedLinkedMediaIds.has(m.id);
      if (mediaFilter === 'linked' && !linked) return false;
      if (mediaFilter === 'unlinked' && linked) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.caption.toLowerCase().includes(q)
      );
    });
  }, [confirmedMedia, mediaFilter, mediaSearch, persistedLinkedMediaIds]);

  const savedEditingJourney = useMemo(
    () => snapshot.library.journeys.find((j) => j.id === editingJourney.id) ?? null,
    [snapshot.library.journeys, editingJourney.id],
  );

  const openMediaDarkroom = (pool: Media[], clickedIndex: number) => {
    const photos: DarkroomPhoto[] = pool.map((m) => ({
      id: m.id,
      title: m.name,
      caption: m.caption || undefined,
      previewUrl: `/api/files/${m.id}?variant=preview`,
      takenAt: m.takenAt,
      lat: m.lat,
      lng: m.lng,
      exif: m.exif,
    }));
    setDarkroomList(photos);
    setDarkroomIndex(clickedIndex);
  };

  const confirmDiscardIfDirty = (): boolean => {
    if (!isJourneyDirty) return true;
    if (typeof window === 'undefined') return true;
    return window.confirm('当前旅程有未保存的更改，确认切换吗？');
  };

  const discardJourneyChanges = () => {
    if (savedEditingJourney) {
      setEditingJourney({ ...savedEditingJourney });
      setCopiedShareLink(false);
      onStatus('已放弃未保存的更改。');
      return;
    }
    setEditingJourney(
      snapshot.library.journeys[0]
        ? { ...snapshot.library.journeys[0] }
        : createBlankJourney(0),
    );
    setCopiedShareLink(false);
    setShowAllCoverCandidates(false);
    onStatus('已放弃新建旅程草稿。');
  };

  const uploadImageFiles = async (rawFiles: File[]) => {
    const files = rawFiles.filter(isImageFile);
    if (files.length === 0) return;

    setUploading(true);
    setUploadProgress({ done: 0, total: files.length, currentName: files[0]!.name });
    onError('');

    try {
      let completed = 0;
      const results = await runWithConcurrency(files, UPLOAD_CONCURRENCY, async (file) => {
        setUploadProgress({ done: completed, total: files.length, currentName: file.name });
        onStatus(`正在上传 ${completed + 1} / ${files.length}：${file.name}……`);
        const outcome = await uploadSingleProcessedImage(file);
        completed += 1;
        setUploadProgress({ done: completed, total: files.length, currentName: file.name });
        return outcome;
      });

      const uploaded: Media[] = [];
      const errors: string[] = [];
      for (const res of results) {
        if (res.status === 'fulfilled') {
          uploaded.push(res.value.media);
        } else {
          errors.push(res.reason instanceof Error ? res.reason.message : '影像上传失败');
        }
      }

      if (uploaded.length > 0) {
        await onRefresh();
        setActiveView('media');
        const confirmedCount = uploaded.filter(
          (m) => m.lat !== null && m.lng !== null && m.confirmed,
        ).length;
        const pendingCount = uploaded.length - confirmedCount;
        if (uploaded.length === 1) {
          const item = uploaded[0]!;
          if (item.lat !== null && item.lng !== null && item.confirmed) {
            onStatus(
              `已完成「${item.name}」入库（${item.lat.toFixed(4)}, ${item.lng.toFixed(4)}）。`,
            );
          } else {
            onStatus(`已完成「${item.name}」入库，因缺少 GPS 已进入待定位队列。`);
          }
        } else {
          onStatus(
            `已完成 ${uploaded.length} 张影像入库（${confirmedCount} 张已定位${
              pendingCount > 0 ? `，${pendingCount} 张待定位` : ''
            }）。`,
          );
        }
      }

      if (errors.length > 0) {
        onError(
          uploaded.length > 0
            ? `另有 ${errors.length} 张影像上传失败：${errors[0]}`
            : errors[0] || '影像上传失败',
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '影像上传失败');
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handlePhotoUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    await uploadImageFiles(files);
  };

  const handleHeroDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setHeroDragOver(false);
    const dropped = Array.from(event.dataTransfer.files ?? []);
    const supported = dropped.filter((f) => isImageFile(f) || isRouteFile(f));
    if (supported.length === 0) {
      if (dropped.length > 0) {
        onError('仅支持拖入摄影图片（JPG / PNG / WebP / HEIC）或轨迹文件（GPX / GeoJSON / KML）。');
      }
      return;
    }
    onError('');
    setWizardInitialFiles(supported);
    setWizardOpen(true);
  };

  const uploadPhotosToStop = async (
    stopId: string,
    stopLat: number,
    stopLng: number,
    rawFiles: File[],
  ) => {
    const files = rawFiles.filter(isImageFile);
    if (files.length === 0) return;

    setStopUploadingId(stopId);
    setStopUploadProgress({ done: 0, total: files.length });
    onError('');

    const fallbackCoords = isValidCoord(stopLat, stopLng)
      ? { lat: stopLat, lng: stopLng }
      : undefined;

    try {
      let completed = 0;
      const results = await runWithConcurrency(files, UPLOAD_CONCURRENCY, async (file) => {
        const outcome = await uploadSingleProcessedImage(file, fallbackCoords);
        completed += 1;
        setStopUploadProgress({ done: completed, total: files.length });
        return outcome;
      });

      const uploadedOutcomes: UploadedPhotoOutcome[] = [];
      const errors: string[] = [];
      for (const res of results) {
        if (res.status === 'fulfilled') {
          uploadedOutcomes.push(res.value);
        } else {
          errors.push(res.reason instanceof Error ? res.reason.message : '影像上传失败');
        }
      }

      if (uploadedOutcomes.length > 0) {
        const newIds = uploadedOutcomes.map((o) => o.media.id);
        const inheritedCount = uploadedOutcomes.filter((o) => o.inheritedStopCoords).length;

        setEditingJourney((prev) => ({
          ...prev,
          coverId: prev.coverId ?? newIds[0] ?? null,
          stops: prev.stops.map((s) => {
            if (s.id !== stopId) return s;
            const mergedIds = [...s.mediaIds];
            for (const mid of newIds) {
              if (!mergedIds.includes(mid)) mergedIds.push(mid);
            }
            return { ...s, mediaIds: mergedIds };
          }),
        }));

        await onRefresh();
        onStatus(
          `已上传并关联 ${newIds.length} 张照片至该站点${
            inheritedCount > 0 ? `（其中 ${inheritedCount} 张无 GPS 照片已自动套用本站坐标）` : ''
          }，请记得保存旅程。`,
        );
      }

      if (errors.length > 0) {
        onError(
          uploadedOutcomes.length > 0
            ? `另有 ${errors.length} 张照片上传失败：${errors[0]}`
            : errors[0] || '站点照片上传失败',
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '站点照片上传失败');
    } finally {
      setStopUploadingId(null);
      setStopUploadProgress(null);
    }
  };

  const handleStopPhotoInput = async (
    stop: Stop,
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    await uploadPhotosToStop(stop.id, stop.lat, stop.lng, files);
  };

  const handleStopPhotoDrop = (stop: Stop, event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setStopDragOverId(null);
    if (stopUploadingId !== null) return;
    const files = Array.from(event.dataTransfer.files ?? []).filter(isImageFile);
    if (files.length === 0) return;
    void uploadPhotosToStop(stop.id, stop.lat, stop.lng, files);
  };

  const handleImportRouteStops = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setImportingRoute(true);
    onError('');
    try {
      const draft = await parseRouteFile(file);
      if (draft.stops.length === 0) {
        onError(`轨迹文件「${file.name}」中未解析到有效航点或坐标。`);
        return;
      }

      const stamp = Date.now().toString(36);
      const fallbackDate =
        localDay(editingJourney.startDate) || new Date().toISOString().slice(0, 10);

      setEditingJourney((prev) => {
        const importedStops: Stop[] = draft.stops.map((s, i) => ({
          id: `stop_route_${stamp}_${i}`,
          name: s.name.trim() || `轨迹站点 ${prev.stops.length + i + 1}`,
          region: s.region.trim(),
          lat: Number(s.lat.toFixed(5)),
          lng: Number(s.lng.toFixed(5)),
          date: localDay(s.date) || fallbackDate,
          note: s.note.trim(),
          mediaIds: [],
        }));
        const nextStops = [...prev.stops, ...importedStops];
        const { startDate, endDate } = syncJourneyDateRange(prev, nextStops);
        const shouldFillTitle =
          (!prev.title.trim() || prev.title.trim() === '新旅程') && draft.title.trim().length > 0;
        const shouldFillSubtitle = !prev.subtitle.trim() && draft.subtitle.trim().length > 0;
        return {
          ...prev,
          title: shouldFillTitle ? draft.title.trim() : prev.title,
          subtitle: shouldFillSubtitle ? draft.subtitle.trim() : prev.subtitle,
          startDate,
          endDate,
          stops: nextStops,
        };
      });

      onStatus(
        `已从「${file.name}」导入 ${draft.stops.length} 个轨迹站点（${draft.format.toUpperCase()}）。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '轨迹文件解析失败');
    } finally {
      setImportingRoute(false);
    }
  };

  const saveMediaCaption = async (item: Media) => {
    const nextCaption = captionDrafts[item.id] ?? item.caption;
    setSavingCaptionId(item.id);
    onError('');
    try {
      await apiJson('/api/media', {
        method: 'PATCH',
        json: {
          id: item.id,
          caption: nextCaption.trim(),
        },
      });
      await onRefresh();
      onStatus(`已更新「${item.name}」的影像说明。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存影像说明失败');
    } finally {
      setSavingCaptionId(null);
    }
  };

  const confirmCoordinates = async (item: Media) => {
    const draft = coordsDraft[item.id] ?? {
      lat: item.lat !== null ? String(item.lat) : '',
      lng: item.lng !== null ? String(item.lng) : '',
      caption: item.caption,
    };
    const lat = Number(draft.lat);
    const lng = Number(draft.lng);
    if (!draft.lat.trim() || !draft.lng.trim() || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      onError('请填写有效的纬度与经度数值。');
      return;
    }
    onError('');
    try {
      await apiJson('/api/media', {
        method: 'PATCH',
        json: {
          id: item.id,
          lat,
          lng,
          confirmed: true,
          caption: draft.caption,
        },
      });
      setSelectedPendingIds((prev) => prev.filter((id) => id !== item.id));
      setCoordsDraft((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      await onRefresh();
      onStatus(`已确认「${item.name}」的拍摄坐标。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存坐标失败');
    }
  };

  const handleMatchPendingByNeighborTime = async () => {
    if (pendingMedia.length === 0 || confirmedMedia.length === 0) return;
    setBatchLocating(true);
    onError('');
    try {
      const matchedMap = inferMissingCoordsFromNeighbors(
        [...confirmedMedia, ...pendingMedia].map((m) => ({
          id: m.id,
          takenAt: m.takenAt,
          lat: m.confirmed ? m.lat : null,
          lng: m.confirmed ? m.lng : null,
        })),
        60,
      );

      const updates: MediaPatchItem[] = [];
      for (const item of pendingMedia) {
        const match = matchedMap.get(item.id);
        if (!match) continue;
        const draft = coordsDraft[item.id];
        const update: MediaPatchItem = {
          id: item.id,
          lat: Number(match.lat.toFixed(5)),
          lng: Number(match.lng.toFixed(5)),
          confirmed: true,
        };
        if (draft && draft.caption !== item.caption) {
          update.caption = draft.caption;
        }
        updates.push(update);
      }

      if (updates.length === 0) {
        onStatus('未找到拍摄时间在 60 分钟内的附近已定位照片，可使用批量地图选点。');
        return;
      }

      await patchMediaBatch(updates);
      const matchedIdSet = new Set(updates.map((u) => u.id));
      setSelectedPendingIds((prev) => prev.filter((id) => !matchedIdSet.has(id)));
      setCoordsDraft((prev) => {
        const next = { ...prev };
        for (const id of matchedIdSet) delete next[id];
        return next;
      });
      await onRefresh();
      onStatus(`已按拍摄时间自动匹配并定位 ${updates.length} 张待定位影像。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '批量时间匹配定位失败');
    } finally {
      setBatchLocating(false);
    }
  };

  const handleMapPickerConfirm = async (coords: {
    lat: number;
    lng: number;
    placeName?: string;
    region?: string;
  }) => {
    const target = mapPickerTarget;
    if (!target) return;

    if (target.kind === 'pending-batch') {
      const targetIds = target.mediaIds;
      if (targetIds.length === 0) return;
      setBatchLocating(true);
      onError('');
      try {
        const updates: MediaPatchItem[] = targetIds.map((mediaId) => {
          const media = mediaById.get(mediaId);
          const draft = coordsDraft[mediaId];
          const item: MediaPatchItem = {
            id: mediaId,
            lat: coords.lat,
            lng: coords.lng,
            confirmed: true,
          };
          if (draft && draft.caption !== (media?.caption ?? '')) {
            item.caption = draft.caption;
          }
          return item;
        });

        await patchMediaBatch(updates);
        const updatedSet = new Set(targetIds);
        setSelectedPendingIds((prev) => prev.filter((id) => !updatedSet.has(id)));
        setCoordsDraft((prev) => {
          const next = { ...prev };
          for (const id of targetIds) delete next[id];
          return next;
        });
        await onRefresh();
        const placeLabel = coords.placeName ? `（${coords.placeName}）` : '';
        onStatus(
          targetIds.length === 1
            ? `已定位并保存坐标 ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}${placeLabel}。`
            : `已批量定位 ${targetIds.length} 张影像至 ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}${placeLabel}。`,
        );
      } catch (err) {
        onError(err instanceof Error ? err.message : '批量保存坐标失败');
      } finally {
        setBatchLocating(false);
      }
      return;
    }

    const targetIdx = target.stopIndex;
    setEditingJourney((prev) => ({
      ...prev,
      stops: prev.stops.map((s, i) => {
        if (i !== targetIdx) return s;
        return {
          ...s,
          lat: coords.lat,
          lng: coords.lng,
          name:
            coords.placeName && isPlaceholderStopName(s.name) ? coords.placeName : s.name,
          region: coords.region && !s.region.trim() ? coords.region : s.region,
        };
      }),
    }));
    const placeSuffix = coords.placeName ? `（${coords.placeName}）` : '';
    onStatus(
      `已更新第 ${targetIdx + 1} 站坐标为 ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}${placeSuffix}。`,
    );
  };

  const trashRecord = async (kind: 'media' | 'journey', id: string) => {
    onError('');
    try {
      await apiJson('/api/admin/trash', { method: 'POST', json: { kind, id } });
      await onRefresh();
      if (kind === 'journey' && editingJourney.id === id) {
        const remaining = snapshot.library.journeys.filter((j) => j.id !== id);
        setEditingJourney(
          remaining[0] ? { ...remaining[0] } : createBlankJourney(remaining.length),
        );
        setShowAllCoverCandidates(false);
      }
      onStatus('已移入回收站。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '移入回收站失败');
    }
  };

  const addStop = () => {
    const prevStop = editingJourney.stops[editingJourney.stops.length - 1];
    const hasPrevCoords = prevStop && isValidCoord(prevStop.lat, prevStop.lng);
    const nextStop: Stop = {
      id: `stop_${Date.now().toString(36)}_${editingJourney.stops.length}`,
      name: '新站点',
      region: '',
      lat: hasPrevCoords ? prevStop.lat : 30.2741,
      lng: hasPrevCoords ? prevStop.lng : 120.1551,
      date:
        (prevStop?.date && localDay(prevStop.date)) ||
        localDay(editingJourney.startDate) ||
        new Date().toISOString().slice(0, 10),
      note: '',
      mediaIds: [],
    };
    setEditingJourney((prev) => ({ ...prev, stops: [...prev.stops, nextStop] }));
  };

  const handleAutoClusterStops = () => {
    onError('');
    const alreadyInCurrent = new Set(editingJourney.stops.flatMap((s) => s.mediaIds));
    const globallyUnlinked = confirmedMedia.filter(
      (m) => !persistedLinkedMediaIds.has(m.id) && !alreadyInCurrent.has(m.id),
    );
    const pool =
      globallyUnlinked.length > 0
        ? globallyUnlinked
        : confirmedMedia.filter((m) => !alreadyInCurrent.has(m.id));

    if (pool.length === 0) {
      onStatus('暂无未编入当前旅程的已定位影像可供自动归集。');
      return;
    }

    const clustered = clusterMediaIntoStops(pool, {
      maxDistanceKm: 18,
      maxTimeGapHours: 12,
      defaultDate: editingJourney.startDate,
      existingStopCount: editingJourney.stops.length,
    });

    if (clustered.length === 0) {
      onStatus('未找到可用于时空归集的已定位影像。');
      return;
    }

    setEditingJourney((prev) => {
      const nextStops = [...prev.stops, ...clustered];
      const { startDate, endDate } = syncJourneyDateRange(prev, nextStops);
      const firstMediaId = clustered[0]?.mediaIds[0] ?? null;
      return {
        ...prev,
        startDate,
        endDate,
        coverId: prev.coverId ?? firstMediaId,
        stops: nextStops,
      };
    });

    onStatus(
      `已按时空距离与时间间隔归集 ${pool.length} 张影像为 ${clustered.length} 个草稿站点，可调整名称后保存旅程。`,
    );
  };

  const moveStop = (index: number, delta: -1 | 1) => {
    setEditingJourney((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.stops.length) return prev;
      const next = [...prev.stops];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item!);
      return { ...prev, stops: next };
    });
  };

  const handleMergeWithNextStop = (index: number) => {
    if (index < 0 || index >= editingJourney.stops.length - 1) return;
    setEditingJourney((prev) => ({
      ...prev,
      stops: mergeAdjacentStops(prev.stops, index, index + 1),
    }));
    onStatus(`已将第 ${index + 1} 站与第 ${index + 2} 站合并。`);
  };

  const removeStopMedia = (stopIndex: number, mediaId: string) => {
    setEditingJourney((prev) => ({
      ...prev,
      stops: prev.stops.map((s, i) =>
        i === stopIndex ? { ...s, mediaIds: s.mediaIds.filter((id) => id !== mediaId) } : s,
      ),
    }));
  };

  const moveStopMedia = (stopIndex: number, mediaIndex: number, delta: -1 | 1) => {
    setEditingJourney((prev) => ({
      ...prev,
      stops: prev.stops.map((s, i) => {
        if (i !== stopIndex) return s;
        const target = mediaIndex + delta;
        if (target < 0 || target >= s.mediaIds.length) return s;
        const nextIds = [...s.mediaIds];
        const [moved] = nextIds.splice(mediaIndex, 1);
        nextIds.splice(target, 0, moved!);
        return { ...s, mediaIds: nextIds };
      }),
    }));
  };

  const absorbFirstPhotoMeta = (stopIndex: number) => {
    const stop = editingJourney.stops[stopIndex];
    if (!stop || stop.mediaIds.length === 0) {
      onError('请先为该站点关联至少一张已定位影像。');
      return;
    }
    const firstMedia = mediaById.get(stop.mediaIds[0]!);
    if (!firstMedia) {
      onError('未找到该站点的首图记录。');
      return;
    }
    const hasCoords =
      typeof firstMedia.lat === 'number' &&
      typeof firstMedia.lng === 'number' &&
      Number.isFinite(firstMedia.lat) &&
      Number.isFinite(firstMedia.lng);
    const photoDay = localDay(firstMedia.takenAt);
    if (!hasCoords && !photoDay) {
      onError('首图缺少有效坐标与拍摄日期。');
      return;
    }
    onError('');
    setEditingJourney((prev) => ({
      ...prev,
      stops: prev.stops.map((s, i) => {
        if (i !== stopIndex) return s;
        return {
          ...s,
          lat: hasCoords ? Number(firstMedia.lat!.toFixed(5)) : s.lat,
          lng: hasCoords ? Number(firstMedia.lng!.toFixed(5)) : s.lng,
          date: photoDay || s.date,
        };
      }),
    }));
    onStatus(`已从「${firstMedia.name}」吸取坐标与日期至第 ${stopIndex + 1} 站。`);
  };

  const handleCopyCompanionLink = async () => {
    if (!editingJourney.shareToken) return;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const url = `${origin}/atlas?share=${encodeURIComponent(editingJourney.shareToken)}`;
    const ok = await copyText(url);
    if (ok) {
      setCopiedShareLink(true);
      onStatus('已复制同行私密分享链接。');
      window.setTimeout(() => setCopiedShareLink(false), 2500);
    } else {
      onError('剪贴板复制失败，请手动选中链接复制。');
    }
  };

  const saveJourney = async () => {
    if (!editingJourney.title.trim()) {
      onError('请填写旅程标题。');
      return;
    }
    setSavingJourney(true);
    onError('');
    try {
      const normalizedEnd =
        editingJourney.endDate.slice(0, 10) < editingJourney.startDate.slice(0, 10)
          ? editingJourney.startDate.slice(0, 10)
          : editingJourney.endDate.slice(0, 10);
      const res = await apiJson<{ journey: Journey }>('/api/journeys', {
        method: 'POST',
        json: {
          ...editingJourney,
          endDate: normalizedEnd,
          shareToken: editingJourney.shareToken ?? null,
        },
      });
      setEditingJourney(res.journey);
      await onRefresh();
      onStatus(`旅程「${res.journey.title}」已保存。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存旅程失败');
    } finally {
      setSavingJourney(false);
    }
  };

  const handleWizardImported = async (
    journey: Journey,
    stats: { uploadedCount: number; pendingSkippedCount: number },
  ) => {
    setWizardOpen(false);
    setWizardInitialFiles([]);
    setEditingJourney({ ...journey });
    setCopiedShareLink(false);
    setShowAllCoverCandidates(false);
    setActiveView('journeys');
    await onRefresh();

    const summary = [
      `已创建旅程「${journey.title}」（${journey.stops.length} 站`,
      stats.uploadedCount > 0 ? ` · ${stats.uploadedCount} 张影像` : '',
      '）。',
      stats.pendingSkippedCount > 0
        ? ` 另有 ${stats.pendingSkippedCount} 张未定位影像已存入待定位队列。`
        : '',
    ].join('');
    onStatus(summary);
  };

  const companionShareUrl = editingJourney.shareToken
    ? `${typeof window !== 'undefined' ? window.location.origin : ''}/atlas?share=${encodeURIComponent(editingJourney.shareToken)}`
    : '';
  const shareTokenUnsaved =
    (editingJourney.shareToken ?? null) !== (savedEditingJourney?.shareToken ?? null);
  const editingRouteDistanceKm = computeJourneyDistanceKm(editingJourney.stops);
  const editingPreviewUrl = editingJourney.shareToken
    ? `/atlas?journey=${encodeURIComponent(editingJourney.id)}&share=${encodeURIComponent(editingJourney.shareToken)}`
    : `/atlas?journey=${encodeURIComponent(editingJourney.id)}`;

  return (
    <div className="space-y-6">
      {/* Top Hero Action Bar + Quick-Import Dropzone (always mounted) */}
      <section
        onDragOver={(e) => {
          e.preventDefault();
          if (!heroDragOver) setHeroDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setHeroDragOver(false);
        }}
        onDrop={handleHeroDrop}
        className={[
          'rounded-[20px] border border-dashed p-5 transition-colors',
          heroDragOver
            ? 'border-accent bg-paper'
            : 'border-hairline bg-surface',
        ].join(' ')}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="m-0 text-[18px] font-medium text-ink">旅图导入与快速入库</h2>
              {heroDragOver && (
                <span className="rounded-full bg-accent/15 px-2.5 py-0.5 text-[11.5px] font-medium text-accent">
                  松手即刻打开一键导入向导
                </span>
              )}
            </div>
            <p className="mt-1 mb-0 text-[12.5px] text-ink-muted">
              直接拖入整批旅行照片或 GPX / GeoJSON / KML 轨迹到此，自动解析 EXIF 并一步生成旅程；也可将单批照片直接快速入库。
            </p>
            {uploading && uploadProgress && (
              <div className="tabular-nums-mono mt-2 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-paper px-3 py-1 text-[12px] text-accent">
                <span>
                  正在上传 {uploadProgress.done} / {uploadProgress.total}
                </span>
                <span className="max-w-[220px] truncate text-ink-muted">
                  · {uploadProgress.currentName}
                </span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                onError('');
                setWizardInitialFiles([]);
                setWizardOpen(true);
              }}
              className="pill-cta-primary gap-1.5"
            >
              <Compass className="h-4 w-4" aria-hidden="true" />
              <span>一键导入旅程</span>
            </button>

            {/* CRITICAL DOM ORDER: First input[type="file"][accept*="image"] in the document */}
            <label
              className={[
                'inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-full border border-hairline bg-paper px-4 text-[13px] font-medium text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover',
                uploading ? 'pointer-events-none opacity-60' : '',
              ].join(' ')}
            >
              <Upload className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>
                {uploading && uploadProgress
                  ? `正在上传 ${uploadProgress.done} / ${uploadProgress.total}…`
                  : '快速传图入库'}
              </span>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={uploading}
                onChange={handlePhotoUpload}
                className="hidden"
              />
            </label>
          </div>
        </div>
      </section>

      {/* Segmented Sub-View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="旅图工作区视图"
          className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-hairline bg-surface p-1"
        >
          <button
            type="button"
            aria-pressed={activeView === 'journeys'}
            onClick={() => setActiveView('journeys')}
            className={[
              'inline-flex min-h-[34px] items-center gap-2 rounded-full px-4 text-[13px] transition-colors',
              activeView === 'journeys'
                ? 'bg-cta-bg font-medium text-cta-text'
                : 'text-ink-muted hover:text-ink',
            ].join(' ')}
          >
            <span>旅程编排与公开控制</span>
            <span
              className={[
                'tabular-nums-mono rounded-full px-2 py-0.5 text-[11px]',
                activeView === 'journeys'
                  ? 'bg-cta-text/15 text-cta-text'
                  : 'bg-paper text-ink-muted',
              ].join(' ')}
            >
              {snapshot.library.journeys.length}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={activeView === 'media'}
            onClick={() => setActiveView('media')}
            className={[
              'inline-flex min-h-[34px] items-center gap-2 rounded-full px-4 text-[13px] transition-colors',
              activeView === 'media'
                ? 'bg-cta-bg font-medium text-cta-text'
                : 'text-ink-muted hover:text-ink',
            ].join(' ')}
          >
            <span>影像库与待定位</span>
            <span
              className={[
                'tabular-nums-mono rounded-full px-2 py-0.5 text-[11px]',
                activeView === 'media'
                  ? 'bg-cta-text/15 text-cta-text'
                  : 'bg-paper text-ink-muted',
              ].join(' ')}
            >
              {confirmedMedia.length}
            </span>
            {pendingMedia.length > 0 && (
              <span
                className={[
                  'tabular-nums-mono rounded-full px-2 py-0.5 text-[11px] font-medium',
                  activeView === 'media'
                    ? 'bg-page text-postmark'
                    : 'bg-postmark/15 text-postmark',
                ].join(' ')}
              >
                待定位 {pendingMedia.length}
              </span>
            )}
          </button>
        </div>

        <div className="tabular-nums-mono text-[12px] text-ink-muted">
          已定位 {confirmedMedia.length} 张 · 未编入 {unlinkedConfirmedCount} 张
        </div>
      </div>

      {/* Inline Pending-GPS Alert Banner when on Journeys view */}
      {activeView === 'journeys' && pendingMedia.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] border border-postmark/30 bg-surface px-4 py-3">
          <div className="flex items-center gap-2 text-[13px] text-ink">
            <MapPin className="h-4 w-4 shrink-0 text-postmark" aria-hidden="true" />
            <span>
              有{' '}
              <strong className="tabular-nums-mono font-medium text-postmark">
                {pendingMedia.length}
              </strong>{' '}
              张待定位影像，可批量定位后编入旅程
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveView('media')}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-postmark/35 bg-paper px-3.5 text-[12px] font-medium text-postmark transition-colors hover:bg-surface-hover"
          >
            <span>前往批量定位</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* VIEW 1: Journeys Editor */}
      {activeView === 'journeys' && (
        <>
          <section className="rounded-[20px] bg-surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="m-0 text-[18px] font-medium text-ink">旅程编排与公开控制</h2>
                <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  {editingJourney.stops.length} 站 · {editingRouteDistanceKm.toLocaleString('en-US')}{' '}
                  km
                </span>
                {isJourneyDirty && (
                  <span className="rounded-full bg-postmark/15 px-2.5 py-0.5 text-[11.5px] font-medium text-postmark">
                    未保存
                  </span>
                )}
                {savedEditingJourney && (
                  <a
                    href={editingPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-paper px-2.5 text-[11.5px] text-accent no-underline hover:border-accent/50"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    <span>前台预览</span>
                  </a>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {snapshot.library.journeys.map((j) => (
                  <button
                    key={j.id}
                    type="button"
                    onClick={() => {
                      if (j.id === editingJourney.id) return;
                      if (!confirmDiscardIfDirty()) return;
                      setEditingJourney({ ...j });
                      setCopiedShareLink(false);
                      setShowAllCoverCandidates(false);
                    }}
                    className={[
                      'min-h-[32px] rounded-full px-3 text-[12.5px] transition-colors',
                      editingJourney.id === j.id
                        ? 'bg-cta-bg font-medium text-cta-text'
                        : 'bg-page text-ink-muted hover:text-ink',
                    ].join(' ')}
                  >
                    {j.title} ({j.visibility === 'public' ? '公开' : '私密'})
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    if (!confirmDiscardIfDirty()) return;
                    setEditingJourney({
                      ...createBlankJourney(snapshot.library.journeys.length),
                      title: '新旅程',
                    });
                    setCopiedShareLink(false);
                    setShowAllCoverCandidates(false);
                  }}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-page px-3 text-[12.5px] text-ink hover:bg-surface-hover"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>新建旅程</span>
                </button>
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <label className="text-[12.5px] text-ink-muted">
                标题
                <input
                  type="text"
                  value={editingJourney.title}
                  onChange={(e) => setEditingJourney((p) => ({ ...p, title: e.target.value }))}
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                />
              </label>
              <label className="text-[12.5px] text-ink-muted">
                副标题
                <input
                  type="text"
                  value={editingJourney.subtitle}
                  onChange={(e) => setEditingJourney((p) => ({ ...p, subtitle: e.target.value }))}
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                />
              </label>
              <label className="text-[12.5px] text-ink-muted">
                开始日期
                <input
                  type="date"
                  value={editingJourney.startDate.slice(0, 10)}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setEditingJourney((p) => ({
                      ...p,
                      startDate: nextStart,
                      endDate: p.endDate.slice(0, 10) < nextStart ? nextStart : p.endDate,
                    }));
                  }}
                  className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                />
              </label>
              <label className="text-[12.5px] text-ink-muted">
                结束日期
                <input
                  type="date"
                  value={editingJourney.endDate.slice(0, 10)}
                  onChange={(e) => setEditingJourney((p) => ({ ...p, endDate: e.target.value }))}
                  className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                />
              </label>
              <label className="text-[12.5px] text-ink-muted">
                可见状态
                <select
                  value={editingJourney.visibility}
                  onChange={(e) =>
                    setEditingJourney((p) => ({
                      ...p,
                      visibility: e.target.value === 'public' ? 'public' : 'private',
                    }))
                  }
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13.5px] text-ink"
                >
                  <option value="private">私密（仅管理员）</option>
                  <option value="public">公开展示</option>
                </select>
              </label>
            </div>

            {/* Cover selector (prioritizes current journey media by default) */}
            <div className="mt-5 rounded-[16px] border border-hairline bg-paper p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-ink">旅程封面影像</span>
                  <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    {showAllCoverCandidates
                      ? `全库已定位 ${allCoverCandidates.length} 张`
                      : `当前旅程 ${journeyCoverCandidates.length} 张`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {confirmedMedia.length > journeyCoverCandidates.length && (
                    <button
                      type="button"
                      onClick={() => setShowAllCoverCandidates((prev) => !prev)}
                      className="rounded-full border border-hairline bg-page px-2.5 py-1 text-[11.5px] text-ink-muted transition-colors hover:text-ink"
                    >
                      {showAllCoverCandidates
                        ? '仅看当前旅程影像'
                        : `显示全库影像（${confirmedMedia.length}）`}
                    </button>
                  )}
                  {editingJourney.coverId && (
                    <button
                      type="button"
                      onClick={() => setEditingJourney((p) => ({ ...p, coverId: null }))}
                      className="text-[12px] text-ink-muted hover:text-ink"
                    >
                      清除封面
                    </button>
                  )}
                </div>
              </div>

              {visibleCoverCandidates.length === 0 ? (
                <p className="mt-2 mb-0 text-[12.5px] text-ink-muted">
                  {confirmedMedia.length === 0
                    ? '上传并确认坐标后，可在此点选旅程封面缩略图。'
                    : '当前旅程站点尚未关联影像；为站点添加照片后将自动出现在此，或点击「显示全库影像」挑选。'}
                </p>
              ) : (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {visibleCoverCandidates.map((m) => {
                    const selected = editingJourney.coverId === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setEditingJourney((p) => ({
                            ...p,
                            coverId: p.coverId === m.id ? null : m.id,
                          }))
                        }
                        className={[
                          'relative flex items-center gap-2 rounded-[10px] border p-1 pr-2.5 text-left transition-colors',
                          selected
                            ? 'border-accent bg-surface'
                            : 'border-hairline bg-page hover:border-hairline-strong',
                        ].join(' ')}
                      >
                        <img
                          src={`/api/files/${m.id}?variant=thumbnail`}
                          alt={m.caption || m.name}
                          loading="lazy"
                          className="h-9 w-12 rounded-[6px] object-cover"
                        />
                        <span className="max-w-[110px] truncate text-[12px] text-ink">{m.name}</span>
                        {selected && <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Private Companion Share Link */}
            <div className="mt-4 rounded-[16px] border border-hairline bg-paper p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Link2 className="h-4 w-4 text-postmark" aria-hidden="true" />
                  <span className="text-[13px] font-medium text-ink">同行私密分享链接</span>
                  {shareTokenUnsaved && (
                    <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] text-postmark">
                      未保存
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!editingJourney.shareToken ? (
                    <button
                      type="button"
                      onClick={() =>
                        setEditingJourney((p) => ({ ...p, shareToken: generateShareToken(20) }))
                      }
                      className="min-h-[30px] rounded-full bg-surface px-3 text-[12px] font-medium text-ink hover:bg-surface-hover"
                    >
                      生成同行链接
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCopyCompanionLink()}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-cta-bg px-3 text-[12px] font-medium text-cta-text"
                      >
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        <span>{copiedShareLink ? '已复制链接' : '复制同行链接'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditingJourney((p) => ({ ...p, shareToken: generateShareToken(20) }))
                        }
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>重置口令</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingJourney((p) => ({ ...p, shareToken: null }))}
                        className="min-h-[30px] rounded-full bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover"
                      >
                        撤销链接
                      </button>
                    </>
                  )}
                </div>
              </div>

              {editingJourney.shareToken ? (
                <div className="mt-2.5 space-y-1">
                  <div className="tabular-nums-mono overflow-x-auto rounded-[10px] border border-hairline bg-page px-3 py-2 text-[12px] text-ink">
                    {companionShareUrl}
                  </div>
                  <p className="m-0 text-[12px] text-ink-muted">
                    凭此链接可直接免登录阅览私密旅程及其关联照片；变更后请点击「保存旅程」生效。
                  </p>
                </div>
              ) : (
                <p className="mt-1.5 mb-0 text-[12px] text-ink-muted">
                  为私密旅程生成随机 20 位同行令牌后，仅持有该链接的同伴可在旅图页查看，无需登录整理台。
                </p>
              )}
            </div>

            {/* Stops list */}
            <div className="mt-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-ink">站点列表与排序</span>
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className={[
                      'inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-page px-3.5 text-[12.5px] text-ink transition-colors hover:bg-surface-hover',
                      importingRoute ? 'pointer-events-none opacity-55' : '',
                    ].join(' ')}
                  >
                    <Route className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>{importingRoute ? '解析轨迹中…' : '导入轨迹站点'}</span>
                    <input
                      type="file"
                      accept=".gpx,.geojson,.json,.kml"
                      disabled={importingRoute}
                      onChange={handleImportRouteStops}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handleAutoClusterStops}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3.5 text-[12.5px] text-ink hover:bg-surface-hover"
                  >
                    <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span>按时空自动归集站点</span>
                  </button>
                  <button
                    type="button"
                    onClick={addStop}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-page px-3 text-[12.5px] text-ink hover:bg-surface-hover"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>添加站点</span>
                  </button>
                </div>
              </div>

              {editingJourney.stops.length === 0 && (
                <div className="rounded-[16px] border border-dashed border-hairline bg-paper/60 px-4 py-6 text-center text-[13px] text-ink-muted">
                  当前旅程还没有站点。可点击上方「一键导入旅程」、导入 GPX / GeoJSON / KML 轨迹，或手动「添加站点」。
                </div>
              )}

              {editingJourney.stops.map((stop, idx) => {
                const isCollapsed = Boolean(collapsedStopIds[stop.id]);
                const isThisStopUploading = stopUploadingId === stop.id;
                const isThisStopDragOver = stopDragOverId === stop.id;
                const stopResolvedMedia = stop.mediaIds
                  .map((mid) => mediaById.get(mid))
                  .filter((m): m is Media => Boolean(m));

                return (
                  <div key={stop.id} className="rounded-[16px] border border-hairline bg-paper p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="tabular-nums-mono text-[12px] text-ink-muted">
                          第 {idx + 1} 站
                        </span>
                        {stop.name && (
                          <span className="truncate text-[13px] font-medium text-ink">
                            · {stop.name}
                          </span>
                        )}
                        <span className="tabular-nums-mono rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                          {stop.mediaIds.length} 图
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setMapPickerTarget({
                              kind: 'stop',
                              stopIndex: idx,
                              title: `第 ${idx + 1} 站选点 · ${stop.name || '未命名站点'}`,
                              subtitle: '可搜索地名或在地图点击/拖动蓝针，确认后更新本站坐标',
                              lat: stop.lat,
                              lng: stop.lng,
                            })
                          }
                          className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page px-2.5 text-[12px] text-ink hover:bg-surface-hover"
                        >
                          <MapPin className="h-3 w-3 text-accent" aria-hidden="true" />
                          <span>地图选点</span>
                        </button>
                        <button
                          type="button"
                          disabled={stop.mediaIds.length === 0}
                          onClick={() => absorbFirstPhotoMeta(idx)}
                          className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page px-2.5 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-40"
                        >
                          <Crosshair className="h-3 w-3 text-postmark" aria-hidden="true" />
                          <span>吸取首图坐标与日期</span>
                        </button>
                        {idx < editingJourney.stops.length - 1 && (
                          <button
                            type="button"
                            onClick={() => handleMergeWithNextStop(idx)}
                            className="inline-flex min-h-[28px] items-center gap-1 rounded-full border border-hairline bg-page px-2.5 text-[12px] text-ink hover:bg-surface-hover"
                          >
                            <GitMerge className="h-3 w-3 text-accent" aria-hidden="true" />
                            <span>与下一站合并</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => moveStop(idx, -1)}
                          disabled={idx === 0}
                          aria-label="上移站点"
                          className="rounded-full p-1.5 text-ink-muted hover:text-ink disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStop(idx, 1)}
                          disabled={idx === editingJourney.stops.length - 1}
                          aria-label="下移站点"
                          className="rounded-full p-1.5 text-ink-muted hover:text-ink disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedStopIds((prev) => ({ ...prev, [stop.id]: !isCollapsed }))
                          }
                          aria-label={isCollapsed ? '展开站点详情' : '收起站点详情'}
                          title={isCollapsed ? '展开站点详情' : '收起站点详情'}
                          className="rounded-full p-1.5 text-ink-muted hover:text-ink"
                        >
                          {isCollapsed ? (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingJourney((p) => ({
                              ...p,
                              stops: p.stops.filter((_, i) => i !== idx),
                            }))
                          }
                          aria-label="删除站点"
                          className="rounded-full p-1.5 text-ink-muted hover:text-postmark"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {!isCollapsed && (
                      <>
                        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-5">
                          <input
                            type="text"
                            value={stop.name}
                            placeholder="站点名称"
                            onChange={(e) =>
                              setEditingJourney((p) => ({
                                ...p,
                                stops: p.stops.map((s, i) =>
                                  i === idx ? { ...s, name: e.target.value } : s,
                                ),
                              }))
                            }
                            className="rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
                          />
                          <input
                            type="text"
                            value={stop.region}
                            placeholder="地区（可选）"
                            onChange={(e) =>
                              setEditingJourney((p) => ({
                                ...p,
                                stops: p.stops.map((s, i) =>
                                  i === idx ? { ...s, region: e.target.value } : s,
                                ),
                              }))
                            }
                            className="rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
                          />
                          <input
                            type="number"
                            step="0.0001"
                            value={stop.lat}
                            placeholder="纬度"
                            onChange={(e) =>
                              setEditingJourney((p) => ({
                                ...p,
                                stops: p.stops.map((s, i) =>
                                  i === idx ? { ...s, lat: Number(e.target.value) } : s,
                                ),
                              }))
                            }
                            className="tabular-nums-mono rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
                          />
                          <input
                            type="number"
                            step="0.0001"
                            value={stop.lng}
                            placeholder="经度"
                            onChange={(e) =>
                              setEditingJourney((p) => ({
                                ...p,
                                stops: p.stops.map((s, i) =>
                                  i === idx ? { ...s, lng: Number(e.target.value) } : s,
                                ),
                              }))
                            }
                            className="tabular-nums-mono rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
                          />
                          <input
                            type="date"
                            value={stop.date.slice(0, 10)}
                            onChange={(e) =>
                              setEditingJourney((p) => ({
                                ...p,
                                stops: p.stops.map((s, i) =>
                                  i === idx ? { ...s, date: e.target.value } : s,
                                ),
                              }))
                            }
                            className="tabular-nums-mono rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
                          />
                        </div>

                        <textarea
                          rows={2}
                          value={stop.note}
                          placeholder="两行站点手记"
                          onChange={(e) =>
                            setEditingJourney((p) => ({
                              ...p,
                              stops: p.stops.map((s, i) =>
                                i === idx ? { ...s, note: e.target.value } : s,
                              ),
                            }))
                          }
                          className="font-editorial-serif mt-2 w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1.5 text-[13px] text-ink"
                        />

                        {/* Stop Photo Box: drag-and-drop direct upload + MediaPickerDialog */}
                        <div
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (stopDragOverId !== stop.id) setStopDragOverId(stop.id);
                          }}
                          onDragLeave={(e) => {
                            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                            setStopDragOverId(null);
                          }}
                          onDrop={(e) => handleStopPhotoDrop(stop, e)}
                          className={[
                            'mt-3 rounded-[12px] border border-dashed p-3 transition-colors',
                            isThisStopDragOver
                              ? 'border-accent bg-page'
                              : 'border-hairline bg-surface/60',
                          ].join(' ')}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="tabular-nums-mono text-[12px] font-medium text-ink">
                                站点关联影像（已选 {stop.mediaIds.length} 张）
                              </span>
                              {stop.mediaIds.length > 0 && (
                                <span className="text-[11.5px] text-ink-muted">
                                  第一张将作为站点首图与坐标吸取来源
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {/* Uses <label> (not <button>) to preserve E2E button selectors */}
                              <label
                                className={[
                                  'inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover',
                                  stopUploadingId !== null ? 'pointer-events-none opacity-55' : '',
                                ].join(' ')}
                              >
                                <Upload className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                <span>
                                  {isThisStopUploading && stopUploadProgress
                                    ? `上传中 ${stopUploadProgress.done}/${stopUploadProgress.total}…`
                                    : '上传照片到此站'}
                                </span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  multiple
                                  disabled={stopUploadingId !== null}
                                  onChange={(e) => void handleStopPhotoInput(stop, e)}
                                  className="hidden"
                                />
                              </label>

                              <button
                                type="button"
                                disabled={confirmedMedia.length === 0}
                                onClick={() => setMediaPickerStopIndex(idx)}
                                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-hairline bg-page px-3 text-[12px] text-ink transition-colors hover:border-hairline-strong hover:bg-surface-hover disabled:opacity-45"
                              >
                                <ImageIcon className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                <span>从影像库添加</span>
                              </button>
                            </div>
                          </div>

                          {stop.mediaIds.length > 0 ? (
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {stop.mediaIds.map((mid, mIdx) => {
                                const media = mediaById.get(mid);
                                const darkroomIdx = media
                                  ? stopResolvedMedia.findIndex((item) => item.id === media.id)
                                  : -1;
                                return (
                                  <div
                                    key={mid}
                                    className="flex items-center gap-1.5 rounded-[10px] border border-accent/40 bg-paper p-1 pr-2"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (darkroomIdx >= 0) {
                                          openMediaDarkroom(stopResolvedMedia, darkroomIdx);
                                        }
                                      }}
                                      aria-label={`预览 ${media?.name ?? mid}`}
                                      className="h-8 w-10 shrink-0 overflow-hidden rounded-[6px] bg-surface"
                                    >
                                      <img
                                        src={`/api/files/${mid}?variant=thumbnail`}
                                        alt={media?.name ?? mid}
                                        loading="lazy"
                                        className="h-full w-full object-cover"
                                      />
                                    </button>
                                    <div className="min-w-0 max-w-[104px]">
                                      <div className="truncate text-[11.5px] font-medium text-ink">
                                        {media?.name ?? mid}
                                      </div>
                                      {mIdx === 0 && (
                                        <div className="text-[10.5px] text-accent">首图</div>
                                      )}
                                    </div>
                                    <div className="flex items-center">
                                      <button
                                        type="button"
                                        disabled={mIdx === 0}
                                        onClick={() => moveStopMedia(idx, mIdx, -1)}
                                        aria-label="左移照片"
                                        className="rounded p-0.5 text-ink-muted hover:text-ink disabled:opacity-30"
                                      >
                                        <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={mIdx === stop.mediaIds.length - 1}
                                        onClick={() => moveStopMedia(idx, mIdx, 1)}
                                        aria-label="右移照片"
                                        className="rounded p-0.5 text-ink-muted hover:text-ink disabled:opacity-30"
                                      >
                                        <ArrowRight className="h-3 w-3" aria-hidden="true" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => removeStopMedia(idx, mid)}
                                        aria-label={`取消关联 ${media?.name ?? mid}`}
                                        className="rounded p-0.5 text-ink-muted hover:text-postmark"
                                      >
                                        <X className="h-3 w-3" aria-hidden="true" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="mt-2 mb-0 text-[12px] text-ink-muted">
                              拖拽照片到此直接上传（无 GPS 照片将自动继承本站坐标），或点击「从影像库添加」。
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={savingJourney}
                onClick={() => void saveJourney()}
                className="pill-cta-primary"
              >
                {savingJourney ? '正在保存…' : '保存旅程'}
              </button>
              {isJourneyDirty && (
                <button
                  type="button"
                  disabled={savingJourney}
                  onClick={discardJourneyChanges}
                  className="pill-cta-secondary gap-1.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>放弃更改</span>
                </button>
              )}
              {savedEditingJourney && (
                <button
                  type="button"
                  onClick={() => void trashRecord('journey', editingJourney.id)}
                  className="pill-cta-secondary"
                >
                  移入回收站
                </button>
              )}
            </div>
          </section>

          {/* Sticky Bottom Save Bar when dirty */}
          {isJourneyDirty && (
            <div className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-accent/35 bg-surface/95 px-4 py-3 shadow-lg backdrop-blur-md">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-[13px]">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-postmark"
                />
                <span className="font-medium text-ink">有未保存更改</span>
                <span className="truncate text-ink-muted">
                  {editingJourney.title.trim() || '未命名旅程'}
                </span>
                <span className="tabular-nums-mono rounded-full border border-hairline bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  {editingJourney.stops.length} 站 ·{' '}
                  {editingRouteDistanceKm.toLocaleString('en-US')} km
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={savingJourney}
                  onClick={discardJourneyChanges}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[13px] text-ink transition-colors hover:bg-surface-hover disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>放弃更改</span>
                </button>
                <button
                  type="button"
                  disabled={savingJourney}
                  onClick={() => void saveJourney()}
                  className="pill-cta-primary min-h-[36px] px-5 text-[13px]"
                >
                  {savingJourney ? '正在保存…' : '保存旅程'}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* VIEW 2: Pending GPS Queue + Confirmed Media Library */}
      {activeView === 'media' && (
        <div className="space-y-6">
          {/* Pending GPS queue */}
          <section className="rounded-[20px] bg-surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="m-0 text-[18px] font-medium text-ink">待定位影像</h2>
                <span
                  className={[
                    'tabular-nums-mono rounded-full px-2.5 py-0.5 text-[11.5px] font-medium',
                    pendingMedia.length > 0
                      ? 'bg-postmark/15 text-postmark'
                      : 'bg-paper text-ink-muted',
                  ].join(' ')}
                >
                  {pendingMedia.length} 张
                </span>
                {validSelectedPendingIds.length > 0 && (
                  <span className="tabular-nums-mono text-[12px] text-accent">
                    已选 {validSelectedPendingIds.length} 张
                  </span>
                )}
              </div>

              {pendingMedia.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedPendingIds(
                        allPendingSelected ? [] : pendingMedia.map((m) => m.id),
                      )
                    }
                    className="min-h-[32px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    {allPendingSelected ? '取消全选' : '全选'}
                  </button>

                  <button
                    type="button"
                    disabled={validSelectedPendingIds.length === 0 || batchLocating}
                    onClick={() => {
                      if (validSelectedPendingIds.length === 0) return;
                      const firstItem = mediaById.get(validSelectedPendingIds[0]!);
                      setMapPickerTarget({
                        kind: 'pending-batch',
                        mediaIds: validSelectedPendingIds,
                        title:
                          validSelectedPendingIds.length > 1
                            ? `批量地图选点 · ${validSelectedPendingIds.length} 张影像`
                            : `地图选点 · ${firstItem?.name ?? ''}`,
                        subtitle: '选定位置并确认后将直接批量保存坐标并移入已定位影像库',
                        lat: firstItem?.lat ?? null,
                        lng: firstItem?.lng ?? null,
                      });
                    }}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full bg-cta-bg px-3.5 text-[12px] font-medium text-cta-text disabled:opacity-45"
                  >
                    <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      批量地图选点
                      {validSelectedPendingIds.length > 0
                        ? `（${validSelectedPendingIds.length}）`
                        : ''}
                    </span>
                  </button>

                  {confirmedMedia.length > 0 && (
                    <button
                      type="button"
                      disabled={batchLocating}
                      onClick={() => void handleMatchPendingByNeighborTime()}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3.5 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-45"
                    >
                      <Clock className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>
                        {batchLocating ? '正在匹配定位…' : '按拍摄时间匹配附近已定位照片'}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {pendingMedia.length === 0 ? (
              <p className="mt-3 mb-0 text-[13px] text-ink-muted">当前没有待定位影像。</p>
            ) : (
              <div className="mt-4 space-y-3">
                {pendingMedia.map((item, idx) => {
                  const isSelected = validSelectedPendingSet.has(item.id);
                  const draft = coordsDraft[item.id] ?? {
                    lat: item.lat !== null ? String(item.lat) : '',
                    lng: item.lng !== null ? String(item.lng) : '',
                    caption: item.caption,
                  };
                  const takenAtLabel = formatTakenAtShort(item.takenAt);
                  return (
                    <div
                      key={item.id}
                      className={[
                        'flex flex-col gap-3 rounded-[16px] border p-4 transition-colors sm:flex-row sm:items-end',
                        isSelected
                          ? 'border-accent/60 bg-page'
                          : 'border-hairline bg-paper',
                      ].join(' ')}
                    >
                      <div className="flex items-center gap-3 self-start sm:self-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          aria-label={`选择待定位影像 ${item.name}`}
                          onChange={() =>
                            setSelectedPendingIds((prev) =>
                              prev.includes(item.id)
                                ? prev.filter((id) => id !== item.id)
                                : [...prev, item.id],
                            )
                          }
                          className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-accent)]"
                        />
                        <button
                          type="button"
                          onClick={() => openMediaDarkroom(pendingMedia, idx)}
                          aria-label={`预览待定位影像 ${item.name}`}
                          className="h-20 w-28 shrink-0 overflow-hidden rounded-[10px] bg-surface"
                        >
                          <img
                            src={`/api/files/${item.id}?variant=thumbnail`}
                            alt={item.caption || item.name}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        </button>
                      </div>

                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-ink">
                              {item.name}
                            </span>
                            <span className="shrink-0 text-[12px] text-postmark">待定位</span>
                            {takenAtLabel && (
                              <span className="tabular-nums-mono shrink-0 text-[11.5px] text-ink-muted">
                                · {takenAtLabel}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => void trashRecord('media', item.id)}
                            aria-label={`回收 ${item.name}`}
                            className="rounded-full p-1 text-ink-muted hover:text-postmark"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>

                        <div className="flex flex-wrap items-end gap-2.5">
                          <label className="min-w-[160px] flex-1 text-[12px] text-ink-muted">
                            拍摄说明
                            <input
                              type="text"
                              value={draft.caption}
                              placeholder="一句地名或场景说明"
                              onChange={(e) =>
                                setCoordsDraft((prev) => ({
                                  ...prev,
                                  [item.id]: { ...draft, caption: e.target.value },
                                }))
                              }
                              className="font-editorial-serif mt-1 block w-full rounded-[8px] border border-hairline bg-page px-2.5 py-1 text-[12.5px] text-ink"
                            />
                          </label>
                          <label className="text-[12px] text-ink-muted">
                            纬度
                            <input
                              type="text"
                              value={draft.lat}
                              onChange={(e) =>
                                setCoordsDraft((prev) => ({
                                  ...prev,
                                  [item.id]: { ...draft, lat: e.target.value },
                                }))
                              }
                              className="tabular-nums-mono mt-1 block w-28 rounded-[8px] border border-hairline bg-page px-2.5 py-1 text-[12.5px] text-ink"
                            />
                          </label>
                          <label className="text-[12px] text-ink-muted">
                            经度
                            <input
                              type="text"
                              value={draft.lng}
                              onChange={(e) =>
                                setCoordsDraft((prev) => ({
                                  ...prev,
                                  [item.id]: { ...draft, lng: e.target.value },
                                }))
                              }
                              className="tabular-nums-mono mt-1 block w-28 rounded-[8px] border border-hairline bg-page px-2.5 py-1 text-[12.5px] text-ink"
                            />
                          </label>
                          <button
                            type="button"
                            disabled={batchLocating}
                            onClick={() => {
                              const parsedLat = Number(draft.lat);
                              const parsedLng = Number(draft.lng);
                              setMapPickerTarget({
                                kind: 'pending-batch',
                                mediaIds: [item.id],
                                title: `地图选点 · ${item.name}`,
                                subtitle: '选定位置并确认后将直接保存坐标并移入已定位影像库',
                                lat:
                                  draft.lat.trim() && Number.isFinite(parsedLat)
                                    ? parsedLat
                                    : item.lat,
                                lng:
                                  draft.lng.trim() && Number.isFinite(parsedLng)
                                    ? parsedLng
                                    : item.lng,
                              });
                            }}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-45"
                          >
                            <MapPin className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                            <span>地图选点</span>
                          </button>
                          <button
                            type="button"
                            disabled={batchLocating}
                            onClick={() => void confirmCoordinates(item)}
                            className="min-h-[34px] rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text disabled:opacity-45"
                          >
                            确认定位
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Confirmed Media Library with filter pills & search */}
          <section className="rounded-[20px] bg-surface p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="m-0 text-[18px] font-medium text-ink">已定位影像库</h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: `全部 (${confirmedMedia.length})` },
                      { id: 'unlinked', label: `未编入 (${unlinkedConfirmedCount})` },
                      { id: 'linked', label: `已入编 (${linkedConfirmedCount})` },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={mediaFilter === pill.id}
                      onClick={() => setMediaFilter(pill.id)}
                      className={[
                        'tabular-nums-mono min-h-[30px] rounded-full px-3 text-[12px] transition-colors',
                        mediaFilter === pill.id
                          ? 'bg-cta-bg font-medium text-cta-text'
                          : 'border border-hairline bg-paper text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="relative w-full sm:w-64">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={mediaSearch}
                  onChange={(e) => setMediaSearch(e.target.value)}
                  placeholder="按文件名或说明搜索…"
                  aria-label="搜索已定位影像"
                  className="w-full rounded-full border border-hairline bg-page py-1.5 pr-8 pl-8.5 text-[12.5px] text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                />
                {mediaSearch && (
                  <button
                    type="button"
                    onClick={() => setMediaSearch('')}
                    aria-label="清除搜索"
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full p-0.5 text-ink-muted hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {confirmedMedia.length === 0 ? (
              <p className="mt-4 mb-0 text-[13px] text-ink-muted">
                暂无已定位影像。可通过顶部「一键导入旅程」或「快速传图入库」上传摄影作品。
              </p>
            ) : filteredConfirmedMedia.length === 0 ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline bg-paper px-4 py-3 text-[13px] text-ink-muted">
                <span>没有符合当前筛选或搜索条件的已定位影像。</span>
                <button
                  type="button"
                  onClick={() => {
                    setMediaFilter('all');
                    setMediaSearch('');
                  }}
                  className="rounded-full border border-hairline bg-surface px-3 py-1 text-[12px] text-ink hover:bg-surface-hover"
                >
                  重置筛选
                </button>
              </div>
            ) : (
              <div className="mt-5 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                {filteredConfirmedMedia.map((m, idx) => {
                  const linked = persistedLinkedMediaIds.has(m.id);
                  const exifLine = formatExifSummary(m.exif);
                  const draftCaption = captionDrafts[m.id] ?? m.caption;
                  const captionChanged = draftCaption !== m.caption;

                  return (
                    <article
                      key={m.id}
                      className="flex flex-col overflow-hidden rounded-[16px] border border-hairline bg-paper"
                    >
                      <button
                        type="button"
                        onClick={() => openMediaDarkroom(filteredConfirmedMedia, idx)}
                        aria-label={`暗房预览 ${m.name}`}
                        className="group relative block h-40 w-full overflow-hidden bg-surface text-left"
                      >
                        <img
                          src={`/api/files/${m.id}?variant=thumbnail`}
                          alt={m.caption || m.name}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                        <span
                          className={[
                            'absolute top-2.5 left-2.5 rounded-full px-2.5 py-0.5 text-[11px] backdrop-blur-xs',
                            linked
                              ? 'bg-page/85 font-medium text-accent'
                              : 'bg-page/80 text-ink-muted',
                          ].join(' ')}
                        >
                          {linked ? '已入编' : '未编入'}
                        </span>
                      </button>

                      <div className="flex flex-1 flex-col gap-2 p-3.5">
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className="truncate text-[13.5px] font-medium text-ink"
                            title={m.name}
                          >
                            {m.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => void trashRecord('media', m.id)}
                            aria-label={`回收 ${m.name}`}
                            className="shrink-0 rounded-full p-1 text-ink-muted hover:text-postmark"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>

                        <div className="tabular-nums-mono text-[11.5px] text-ink-muted">
                          {m.lat !== null &&
                            m.lng !== null &&
                            `${m.lat.toFixed(4)}, ${m.lng.toFixed(4)}`}
                          {m.takenAt ? ` · ${m.takenAt.slice(0, 10)}` : ''}
                        </div>

                        {exifLine && (
                          <div
                            className="tabular-nums-mono truncate text-[11.5px] text-ink-muted"
                            title={exifLine}
                          >
                            {exifLine}
                          </div>
                        )}

                        <div className="mt-auto flex items-center gap-1.5 pt-1">
                          <input
                            type="text"
                            value={draftCaption}
                            onChange={(e) =>
                              setCaptionDrafts((prev) => ({ ...prev, [m.id]: e.target.value }))
                            }
                            placeholder="添加一行拍摄说明"
                            aria-label={`${m.name} 的拍摄说明`}
                            className="font-editorial-serif min-w-0 flex-1 rounded-[8px] border border-hairline bg-page px-2.5 py-1 text-[12.5px] text-ink"
                          />
                          <button
                            type="button"
                            disabled={savingCaptionId === m.id}
                            onClick={() => void saveMediaCaption(m)}
                            className={[
                              'min-h-[30px] shrink-0 rounded-full px-3 text-[11.5px] transition-colors disabled:opacity-50',
                              captionChanged
                                ? 'bg-cta-bg font-medium text-cta-text'
                                : 'bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink',
                            ].join(' ')}
                          >
                            {savingCaptionId === m.id ? '保存中' : '保存说明'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* One-Step Journey Import Wizard (mounted only when open, AFTER Hero Action Bar) */}
      <JourneyImportWizard
        open={wizardOpen}
        initialFiles={wizardInitialFiles}
        nextSortOrder={snapshot.library.journeys.length}
        onClose={() => {
          setWizardOpen(false);
          setWizardInitialFiles([]);
        }}
        onImported={handleWizardImported}
      />

      {/* Media Picker Dialog for stop photo selection */}
      <MediaPickerDialog
        open={mediaPickerStopIndex !== null}
        title={
          mediaPickerStopIndex !== null
            ? `为第 ${mediaPickerStopIndex + 1} 站选择影像 · ${
                editingJourney.stops[mediaPickerStopIndex]?.name || '未命名站点'
              }`
            : '从影像库选择照片'
        }
        mediaList={confirmedMedia}
        selectedIds={
          mediaPickerStopIndex !== null
            ? (editingJourney.stops[mediaPickerStopIndex]?.mediaIds ?? [])
            : []
        }
        persistedLinkedIds={persistedLinkedMediaIds}
        currentJourneyMediaIds={currentJourneyMediaIds}
        onClose={() => setMediaPickerStopIndex(null)}
        onConfirm={(nextMediaIds) => {
          if (mediaPickerStopIndex === null) return;
          const targetIdx = mediaPickerStopIndex;
          setEditingJourney((prev) => ({
            ...prev,
            coverId: prev.coverId ?? nextMediaIds[0] ?? null,
            stops: prev.stops.map((s, i) =>
              i === targetIdx ? { ...s, mediaIds: nextMediaIds } : s,
            ),
          }));
          setMediaPickerStopIndex(null);
          onStatus(`已更新第 ${targetIdx + 1} 站关联影像（共 ${nextMediaIds.length} 张）。`);
        }}
      />

      {/* Upgraded Admin Map Picker (place search + batch pending direct save) */}
      <AdminMapPicker
        open={mapPickerTarget !== null}
        title={mapPickerTarget?.title ?? '地图选点'}
        subtitle={mapPickerTarget?.subtitle}
        confirmLabel={
          mapPickerTarget?.kind === 'pending-batch'
            ? mapPickerTarget.mediaIds.length > 1
              ? `确认并批量定位（${mapPickerTarget.mediaIds.length} 张）`
              : '确认并保存坐标'
            : undefined
        }
        initialLat={mapPickerTarget?.lat ?? null}
        initialLng={mapPickerTarget?.lng ?? null}
        referenceStops={editingJourney.stops
          .filter(
            (s, i) =>
              isValidCoord(s.lat, s.lng) &&
              !(mapPickerTarget?.kind === 'stop' && mapPickerTarget.stopIndex === i),
          )
          .map((s) => ({ id: s.id, name: s.name || '未命名站点', lat: s.lat, lng: s.lng }))}
        onClose={() => setMapPickerTarget(null)}
        onConfirm={(coords) => {
          void handleMapPickerConfirm(coords);
        }}
      />

      <DarkroomDialog
        photos={darkroomList}
        activeIndex={darkroomIndex}
        onChangeIndex={setDarkroomIndex}
        onClose={() => setDarkroomIndex(null)}
      />
    </div>
  );
}
