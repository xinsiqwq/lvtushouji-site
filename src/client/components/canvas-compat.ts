/**
 * Cross-browser Canvas 2D, image decode, and download compatibility helpers.
 */

export type CornerRadii = number | [number, number, number, number];

/**
 * Safari < 15.4, Firefox < 112, and legacy Android/WeChat WebViews lack `CanvasRenderingContext2D.roundRect`.
 * Draws a rounded rectangle sub-path onto the current path without calling `beginPath()`.
 */
export function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radii: CornerRadii,
): void {
  if (w <= 0 || h <= 0) return;

  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radii);
    return;
  }

  let tl = 0;
  let tr = 0;
  let br = 0;
  let bl = 0;

  if (typeof radii === 'number') {
    tl = tr = br = bl = Math.max(0, radii);
  } else {
    tl = Math.max(0, radii[0] ?? 0);
    tr = Math.max(0, radii[1] ?? 0);
    br = Math.max(0, radii[2] ?? 0);
    bl = Math.max(0, radii[3] ?? 0);
  }

  // Clamp radii so opposing corners never overlap
  const scale = Math.min(
    1,
    tl + tr > 0 ? w / (tl + tr) : 1,
    bl + br > 0 ? w / (bl + br) : 1,
    tl + bl > 0 ? h / (tl + bl) : 1,
    tr + br > 0 ? h / (tr + br) : 1,
  );
  tl *= scale;
  tr *= scale;
  br *= scale;
  bl *= scale;

  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  if (br > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  if (bl > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  if (tl > 0) ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

/**
 * Returns true on coarse-pointer / touch-first mobile devices where WebKit enforces
 * a strict ~16.7MP (4096×4096) 2D Canvas backing-store limit.
 */
export function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
      return true;
    }
  } catch {
    /* ignore */
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return /iPhone|iPad|iPod|Android|Mobile/i.test(ua);
}

/**
 * Computes safe 2D Canvas export dimensions respecting iOS/mobile pixel area limits
 * (defaults to 14MP on mobile/coarse-pointer devices and 36MP on desktop).
 */
export function clampCanvasDimensions(
  width: number,
  height: number,
  options?: { maxPixels?: number; maxEdge?: number },
): { width: number; height: number; downscaled: boolean } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  let targetW = safeW;
  let targetH = safeH;
  let downscaled = false;

  const maxEdge = options?.maxEdge ?? 0;
  if (maxEdge > 0 && Math.max(targetW, targetH) > maxEdge) {
    const ratio = maxEdge / Math.max(targetW, targetH);
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
    downscaled = true;
  }

  const defaultMaxPixels = isCoarsePointerDevice() ? 14_000_000 : 36_000_000;
  const maxPixels = options?.maxPixels ?? defaultMaxPixels;
  const area = targetW * targetH;
  if (maxPixels > 0 && area > maxPixels) {
    const scale = Math.sqrt(maxPixels / area);
    targetW = Math.max(1, Math.floor(targetW * scale));
    targetH = Math.max(1, Math.floor(targetH * scale));
    downscaled = true;
  }

  return { width: targetW, height: targetH, downscaled };
}

export type DecodedImageHandle = {
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  close: () => void;
};

/**
 * Decodes a File/Blob for Canvas drawing with graceful fallback when `createImageBitmap`
 * or `{ imageOrientation: 'from-image' }` is unsupported (legacy Safari / Firefox / WebView).
 */
export async function decodeImageWithFallback(blob: Blob): Promise<DecodedImageHandle> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => {
          try {
            bitmap.close();
          } catch {
            /* ignore */
          }
        },
      };
    } catch {
      try {
        const bitmap = await createImageBitmap(blob);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: () => {
            try {
              bitmap.close();
            } catch {
              /* ignore */
            }
          },
        };
      } catch {
        // Fall through to HTMLImageElement decoding
      }
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解码该图像文件，请确认格式有效'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width || 1,
      height: img.naturalHeight || img.height || 1,
      close: () => {
        URL.revokeObjectURL(url);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/**
 * Mounts `<a download>` into `document.body` before clicking (required on iOS Safari & older Firefox),
 * then revokes the Object URL after a safe delay.
 */
export function triggerSafeBlobDownload(blob: Blob, filename: string, revokeDelayMs = 15_000): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    window.setTimeout(() => {
      link.remove();
      URL.revokeObjectURL(url);
    }, revokeDelayMs);
  }
}
