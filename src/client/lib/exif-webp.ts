import { exifTakenAt } from '../../shared/dates';
import type { ExifSummary } from '../../shared/types';

export type InspectedImageMeta = {
  file: File;
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
  orientation: number;
  exifWidth?: number | null;
  exifHeight?: number | null;
  exif?: ExifSummary;
};

export type ProcessedAtlasImage = {
  file: File;
  thumbnail: Blob;
  preview: Blob;
  width: number;
  height: number;
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
  confirmed: boolean;
  exif?: ExifSummary;
};

function formatShutter(exposureTime: unknown): string | undefined {
  if (typeof exposureTime !== 'number' || !Number.isFinite(exposureTime) || exposureTime <= 0) {
    return undefined;
  }
  if (exposureTime >= 1) return `${Number(exposureTime.toFixed(1))}s`;
  const denom = Math.round(1 / exposureTime);
  return denom > 0 ? `1/${denom}s` : undefined;
}

function parseIsoWithOptionalOffset(raw: unknown, offsetRaw: unknown): string | null {
  if (typeof raw === 'string') {
    const exifFormatted = exifTakenAt(raw, offsetRaw);
    if (exifFormatted) return exifFormatted;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(raw) && Number.isFinite(Date.parse(raw))) {
      return raw;
    }
    return null;
  }
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return raw.toISOString();
  }
  return null;
}

function applyExifOrientationTransform(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  orientation: number,
  drawW: number,
  drawH: number,
): void {
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, drawW, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, drawW, drawH);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, drawH);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, drawH, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, drawH, drawW);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, drawW);
      break;
    default:
      break;
  }
}

async function encodeScaledWebp(
  bitmap: ImageBitmap,
  orientation: number,
  autoOrientedByBitmap: boolean,
  maxEdge: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const needsSwap = orientation === 5 || orientation === 6 || orientation === 7 || orientation === 8;
  // Modern browsers honor `{ imageOrientation: 'from-image' }` on createImageBitmap;
  // only apply manual EXIF transform when the browser did not apply orientation automatically.
  const shouldManualTransform = !autoOrientedByBitmap && orientation >= 2 && orientation <= 8;
  const srcW = bitmap.width;
  const srcH = bitmap.height;

  const naturalLongest = Math.max(srcW, srcH);
  const scale = naturalLongest > 0 ? Math.min(1, maxEdge / naturalLongest) : 1;

  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const outW = shouldManualTransform && needsSwap ? targetH : targetW;
  const outH = shouldManualTransform && needsSwap ? targetW : targetH;

  const drawToCanvas = async (
    _canvas: HTMLCanvasElement | OffscreenCanvas,
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  ) => {
    ctx.save();
    if (shouldManualTransform) {
      applyExifOrientationTransform(ctx, orientation, targetW, targetH);
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    } else {
      ctx.drawImage(bitmap, 0, 0, outW, outH);
    }
    ctx.restore();
  };

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      await drawToCanvas(canvas, ctx);
      try {
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
        if (blob.type === 'image/webp') {
          return { blob, width: outW, height: outH };
        }
        // Browser does not support WebP encoding (e.g. older Safari -> PNG fallback): use JPEG instead of bloated PNG
        const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
        if (jpegBlob.type === 'image/jpeg') {
          return { blob: jpegBlob, width: outW, height: outH };
        }
      } catch {
        /* Fallback to HTMLCanvasElement path below */
      }
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D 编码');
  await drawToCanvas(canvas, ctx);

  const encodeCanvas = (mime: string): Promise<Blob> =>
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error(`${mime} 编码失败`))),
        mime,
        quality,
      );
    });

  try {
    let blob = await encodeCanvas('image/webp');
    if (blob.type !== 'image/webp') {
      // Older Safari silently encodes `image/png` when `image/webp` is unsupported; downgrade to compact JPEG.
      blob = await encodeCanvas('image/jpeg');
    }
    return { blob, width: outW, height: outH };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Fast local EXIF/GPS pre-inspection that lazy-loads `exifr` without decoding ImageBitmap
 * or encoding WebP, enabling near-instant batch pre-scans of 30+ photos. Never fabricates GPS.
 */
export async function inspectAtlasImageMeta(file: File): Promise<InspectedImageMeta> {
  const exifrMod = await import('exifr');
  const parseExif = exifrMod.parse ?? exifrMod.default?.parse;
  const exifInput: File | ArrayBuffer =
    typeof FileReader !== 'undefined' ? file : await file.arrayBuffer();

  let tags: Record<string, unknown> | null = null;
  try {
    tags =
      (await parseExif(exifInput, {
        reviveValues: false,
        translateKeys: true,
        translateValues: false,
        gps: true,
        tiff: true,
        exif: true,
      })) ?? null;
  } catch {
    tags = null;
  }

  let lat: number | null = null;
  let lng: number | null = null;
  let parsedLat = tags && typeof tags.latitude === 'number' ? tags.latitude : NaN;
  let parsedLng = tags && typeof tags.longitude === 'number' ? tags.longitude : NaN;

  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
    try {
      const gpsFn = exifrMod.gps ?? exifrMod.default?.gps;
      if (typeof gpsFn === 'function') {
        const gps = await gpsFn(exifInput);
        if (gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude)) {
          parsedLat = gps.latitude;
          parsedLng = gps.longitude;
        }
      }
    } catch {
      /* Ignore GPS fallback failure. */
    }
  }

  if (
    Number.isFinite(parsedLat) &&
    Number.isFinite(parsedLng) &&
    Math.abs(parsedLat) <= 90 &&
    Math.abs(parsedLng) <= 180
  ) {
    lat = Number(parsedLat.toFixed(6));
    lng = Number(parsedLng.toFixed(6));
  }

  const rawDate = tags?.DateTimeOriginal ?? tags?.CreateDate ?? tags?.ModifyDate;
  const rawOffset =
    tags?.OffsetTimeOriginal ?? tags?.OffsetTimeDigitized ?? tags?.OffsetTime ?? undefined;
  const takenAt = parseIsoWithOptionalOffset(rawDate, rawOffset);

  const orientation =
    typeof tags?.Orientation === 'number' && Number.isInteger(tags.Orientation)
      ? tags.Orientation
      : 1;
  const rawExifW = tags?.ExifImageWidth ?? tags?.ImageWidth;
  const rawExifH = tags?.ExifImageHeight ?? tags?.ImageHeight;
  const exifWidth = typeof rawExifW === 'number' && rawExifW > 0 ? Math.round(rawExifW) : null;
  const exifHeight = typeof rawExifH === 'number' && rawExifH > 0 ? Math.round(rawExifH) : null;

  const exif: ExifSummary = {};
  if (tags) {
    if (typeof tags.Make === 'string' && tags.Make.trim()) exif.make = tags.Make.trim();
    if (typeof tags.Model === 'string' && tags.Model.trim()) exif.model = tags.Model.trim();
    if (typeof tags.LensModel === 'string' && tags.LensModel.trim()) exif.lens = tags.LensModel.trim();
    if (typeof tags.FocalLength === 'number' && Number.isFinite(tags.FocalLength) && tags.FocalLength > 0) {
      exif.focalLength = `${Math.round(tags.FocalLength)}mm`;
    }
    if (typeof tags.FNumber === 'number' && Number.isFinite(tags.FNumber) && tags.FNumber > 0) {
      exif.aperture = `f/${Number(tags.FNumber.toFixed(1))}`;
    }
    const shutter = formatShutter(tags.ExposureTime);
    if (shutter) exif.shutter = shutter;
    const isoVal = tags.ISO ?? tags.ISOSpeedRatings;
    if (typeof isoVal === 'number' && Number.isFinite(isoVal) && isoVal > 0) {
      exif.iso = Math.round(isoVal);
    }
  }

  return {
    file,
    takenAt,
    lat,
    lng,
    orientation,
    exifWidth,
    exifHeight,
    ...(Object.keys(exif).length > 0 ? { exif } : {}),
  };
}

function didBitmapAutoOrient(
  bitmap: ImageBitmap,
  orientation: number,
  exifWidth?: number | null,
  exifHeight?: number | null,
): boolean {
  const needsSwap = orientation === 5 || orientation === 6 || orientation === 7 || orientation === 8;
  if (!needsSwap || !exifWidth || !exifHeight || exifWidth === exifHeight) {
    return true;
  }
  // EXIF ImageWidth/Height store raw sensor dimensions before rotation.
  // If the bitmap still matches the raw un-swapped aspect orientation, the browser ignored `imageOrientation: 'from-image'`.
  const rawIsLandscape = exifWidth > exifHeight;
  const bitmapIsLandscape = bitmap.width > bitmap.height;
  return rawIsLandscape !== bitmapIsLandscape;
}

/** Lazy-loads exifr, extracts authentic EXIF/GPS (without fabricating missing coords), handles orientation 6/8, and encodes 600px/1600px WebP variants without upscaling. */
export async function processAtlasImage(file: File): Promise<ProcessedAtlasImage> {
  const meta = await inspectAtlasImageMeta(file);

  let bitmap: ImageBitmap;
  let autoOrientedByBitmap = true;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    autoOrientedByBitmap = didBitmapAutoOrient(
      bitmap,
      meta.orientation,
      meta.exifWidth,
      meta.exifHeight,
    );
  } catch {
    autoOrientedByBitmap = false;
    bitmap = await createImageBitmap(file);
  }

  try {
    const thumb = await encodeScaledWebp(bitmap, meta.orientation, autoOrientedByBitmap, 600, 0.82);
    const preview = await encodeScaledWebp(bitmap, meta.orientation, autoOrientedByBitmap, 1600, 0.86);

    return {
      file,
      thumbnail: thumb.blob,
      preview: preview.blob,
      width: preview.width,
      height: preview.height,
      takenAt: meta.takenAt,
      lat: meta.lat,
      lng: meta.lng,
      confirmed: meta.lat !== null && meta.lng !== null,
      ...(meta.exif ? { exif: meta.exif } : {}),
    };
  } finally {
    bitmap.close();
  }
}
