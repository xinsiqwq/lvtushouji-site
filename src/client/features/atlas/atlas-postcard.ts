import { formatDay } from '../../../shared/dates';
import type { ExifSummary, Journey, Media, Stop } from '../../../shared/types';

export interface AtlasPostcardOptions {
  journey: Journey;
  stop: Stop;
  stopIndex: number;
  media?: Media;
  previewSrc?: string | null;
}

const POSTCARD_WIDTH = 1200;
const POSTCARD_HEIGHT = 1600;

function formatCoordLine(lat: number, lng: number): string {
  return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}  /  ${Math.abs(lng).toFixed(4)}° ${lng >= 0 ? 'E' : 'W'}`;
}

function formatExifLine(exif?: ExifSummary): string {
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

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\r/g, '').trim();
  if (!clean) return [];
  const paragraphs = clean.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    let current = '';
    for (const ch of trimmed) {
      const next = current + ch;
      if (ctx.measureText(next).width > maxWidth && current.length > 0) {
        lines.push(current);
        current = ch;
        if (lines.length >= maxLines) break;
      } else {
        current = next;
      }
    }
    if (lines.length >= maxLines) break;
    if (current) {
      lines.push(current);
      if (lines.length >= maxLines) break;
    }
  }

  if (lines.length === maxLines) {
    const last = lines[maxLines - 1]!;
    if (clean.length > lines.join('').length && last.length > 2) {
      lines[maxLines - 1] = `${last.slice(0, -1)}…`;
    }
  }
  return lines;
}

async function loadSameOriginImage(src: string): Promise<HTMLImageElement | null> {
  try {
    const res = await fetch(src, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Image decode failed'));
        img.src = objUrl;
      });
      return img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  } catch {
    return null;
  }
}

function drawRouteFallbackCanvas(
  ctx: CanvasRenderingContext2D,
  journey: Journey,
  activeStopIndex: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const validStops = journey.stops
    .map((s, idx) => ({ stop: s, idx }))
    .filter(
      ({ stop }) =>
        Number.isFinite(stop.lat) &&
        Number.isFinite(stop.lng) &&
        Math.abs(stop.lat) <= 90 &&
        Math.abs(stop.lng) <= 180,
    );

  // Subtle cartographic field
  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, '#141923');
  grad.addColorStop(1, '#0d1016');
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  ctx.strokeStyle = 'rgba(227, 227, 227, 0.08)';
  ctx.lineWidth = 1;
  for (let gx = x + 64; gx < x + w; gx += 64) {
    ctx.beginPath();
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + h);
    ctx.stroke();
  }
  for (let gy = y + 64; gy < y + h; gy += 64) {
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
    ctx.stroke();
  }

  if (validStops.length === 0) return;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const { stop } of validStops) {
    minLng = Math.min(minLng, stop.lng);
    maxLng = Math.max(maxLng, stop.lng);
    minLat = Math.min(minLat, stop.lat);
    maxLat = Math.max(maxLat, stop.lat);
  }
  const padLng = Math.max(1.2, (maxLng - minLng) * 0.28);
  const padLat = Math.max(0.9, (maxLat - minLat) * 0.28);
  minLng -= padLng;
  maxLng += padLng;
  minLat -= padLat;
  maxLat += padLat;

  const padPx = 96;
  const project = (lat: number, lng: number) => ({
    px: x + padPx + ((lng - minLng) / Math.max(0.0001, maxLng - minLng)) * (w - padPx * 2),
    py: y + padPx + ((maxLat - lat) / Math.max(0.0001, maxLat - minLat)) * (h - padPx * 2),
  });

  if (validStops.length > 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(138, 180, 248, 0.72)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    validStops.forEach(({ stop }, i) => {
      const pt = project(stop.lat, stop.lng);
      if (i === 0) ctx.moveTo(pt.px, pt.py);
      else ctx.lineTo(pt.px, pt.py);
    });
    ctx.stroke();
    ctx.restore();
  }

  for (const { stop, idx } of validStops) {
    const pt = project(stop.lat, stop.lng);
    const active = idx === activeStopIndex;
    if (active) {
      ctx.beginPath();
      ctx.arc(pt.px, pt.py, 20, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(138, 180, 248, 0.22)';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(pt.px, pt.py, active ? 8 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#8AB4F8' : '#D69F87';
    ctx.fill();
    ctx.strokeStyle = '#0d1016';
    ctx.lineWidth = 2;
    ctx.stroke();

    if (active || validStops.length <= 6) {
      ctx.fillStyle = active ? '#FFFFFF' : 'rgba(227, 227, 227, 0.72)';
      ctx.font = `${active ? '500' : '400'} 20px 'Inter', 'Noto Sans SC', sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(stop.name.slice(0, 12), pt.px + 14, pt.py);
    }
  }
}

function drawPostmarkSeal(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  dateStr: string,
  stopIndex: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-8 * Math.PI) / 180);

  ctx.strokeStyle = '#9A5B42';
  ctx.fillStyle = '#9A5B42';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, 74, 0, Math.PI * 2);
  ctx.stroke();

  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.4;
  ctx.globalAlpha = 0.72;
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-58, -16);
  ctx.lineTo(58, -16);
  ctx.moveTo(-58, 16);
  ctx.lineTo(58, 16);
  ctx.stroke();

  ctx.globalAlpha = 0.92;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = "500 13px 'JetBrains Mono', monospace";
  ctx.fillText(`STATION ${String(stopIndex + 1).padStart(2, '0')}`, 0, -34);
  ctx.font = "500 17px 'JetBrains Mono', monospace";
  ctx.fillText(dateStr || 'ATLAS', 0, 1);
  ctx.font = "400 11px 'Inter', sans-serif";
  ctx.globalAlpha = 0.75;
  ctx.fillText('LVTUSHOUJI', 0, 35);

  ctx.restore();
}

export async function renderAtlasPostcardBlob(options: AtlasPostcardOptions): Promise<Blob> {
  if (typeof document === 'undefined') {
    throw new Error('明信片渲染仅支持浏览器环境。');
  }

  const canvas = document.createElement('canvas');
  canvas.width = POSTCARD_WIDTH;
  canvas.height = POSTCARD_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化明信片画布。');
  }

  const sansStack = "'Inter', 'Noto Sans SC', 'PingFang SC', ui-sans-serif, system-ui, sans-serif";
  const serifStack = "'Noto Serif SC', 'Songti SC', Georgia, serif";
  const monoStack = "'JetBrains Mono', ui-monospace, Consolas, monospace";

  // 1. Bone-white archival stationery background
  ctx.fillStyle = '#FAF8F4';
  ctx.fillRect(0, 0, POSTCARD_WIDTH, POSTCARD_HEIGHT);

  ctx.strokeStyle = 'rgba(31, 31, 31, 0.11)';
  ctx.lineWidth = 2;
  ctx.strokeRect(42, 42, POSTCARD_WIDTH - 84, POSTCARD_HEIGHT - 84);
  ctx.strokeStyle = 'rgba(154, 91, 66, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(52, 52, POSTCARD_WIDTH - 104, POSTCARD_HEIGHT - 104);

  // 2. Top masthead
  const dateLabel = formatDay(options.media?.takenAt || options.stop.date) || '—';
  const totalStops = Math.max(1, options.journey.stops.length);

  ctx.fillStyle = '#9A5B42';
  ctx.font = `500 22px ${sansStack}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Secret · 地球旅图', 88, 122);

  ctx.fillStyle = '#5F6368';
  ctx.font = `400 21px ${monoStack}`;
  ctx.textAlign = 'right';
  ctx.fillText(
    `${options.journey.title.slice(0, 18)}  ·  ${String(options.stopIndex + 1).padStart(2, '0')}/${String(totalStops).padStart(2, '0')}`,
    POSTCARD_WIDTH - 88,
    122,
  );

  ctx.beginPath();
  ctx.moveTo(88, 146);
  ctx.lineTo(POSTCARD_WIDTH - 88, 146);
  ctx.strokeStyle = 'rgba(31, 31, 31, 0.1)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 3. Centerpiece photo mat or route map fallback (natural aspect ratio preserved!)
  const stageX = 88;
  const stageY = 188;
  const stageW = POSTCARD_WIDTH - 176;
  const stageH = 790;

  const img = options.previewSrc ? await loadSameOriginImage(options.previewSrc) : null;
  if (img) {
    const scale = Math.min(stageW / img.naturalWidth, stageH / img.naturalHeight);
    const drawW = Math.round(img.naturalWidth * scale);
    const drawH = Math.round(img.naturalHeight * scale);
    const drawX = Math.round(stageX + (stageW - drawW) / 2);
    const drawY = Math.round(stageY + (stageH - drawH) / 2);

    ctx.save();
    ctx.shadowColor = 'rgba(31, 31, 31, 0.12)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 12;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(drawX - 12, drawY - 12, drawW + 24, drawH + 24);
    ctx.restore();

    ctx.drawImage(img, drawX, drawY, drawW, drawH);
    ctx.strokeStyle = 'rgba(31, 31, 31, 0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(drawX - 12, drawY - 12, drawW + 24, drawH + 24);
  } else {
    drawRouteFallbackCanvas(ctx, options.journey, options.stopIndex, stageX, stageY, stageW, stageH);
    ctx.strokeStyle = 'rgba(31, 31, 31, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(stageX, stageY, stageW, stageH);
  }

  // 4. Bottom editorial story & postmark seal
  const footerTop = 1044;
  ctx.beginPath();
  ctx.moveTo(88, footerTop);
  ctx.lineTo(POSTCARD_WIDTH - 88, footerTop);
  ctx.strokeStyle = 'rgba(31, 31, 31, 0.12)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#1F1F1F';
  ctx.font = `500 44px ${sansStack}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(options.stop.name.slice(0, 18), 88, footerTop + 76);

  const validCoords =
    Number.isFinite(options.stop.lat) &&
    Number.isFinite(options.stop.lng) &&
    Math.abs(options.stop.lat) <= 90 &&
    Math.abs(options.stop.lng) <= 180;
  const subMeta = [
    options.stop.region || '',
    validCoords ? formatCoordLine(options.stop.lat, options.stop.lng) : '',
  ]
    .filter(Boolean)
    .join('  ·  ');

  ctx.fillStyle = '#5F6368';
  ctx.font = `400 21px ${monoStack}`;
  ctx.fillText(subMeta || dateLabel, 88, footerTop + 122);

  // Serif travel note lines (leaving room on right for circular postmark)
  const noteSource = options.stop.note || options.media?.caption || options.journey.subtitle || '';
  ctx.fillStyle = '#1F1F1F';
  ctx.font = `400 25px ${serifStack}`;
  const noteLines = wrapTextLines(ctx, noteSource, 800, 4);
  noteLines.forEach((line, idx) => {
    ctx.fillText(line, 88, footerTop + 186 + idx * 42);
  });

  const exifLine = formatExifLine(options.media?.exif);
  if (exifLine) {
    ctx.fillStyle = '#5F6368';
    ctx.font = `400 19px ${monoStack}`;
    ctx.fillText(exifLine, 88, 1442);
  }

  drawPostmarkSeal(ctx, POSTCARD_WIDTH - 178, footerTop + 168, dateLabel, options.stopIndex);

  // 5. Archival bottom colophon
  ctx.beginPath();
  ctx.moveTo(88, 1482);
  ctx.lineTo(POSTCARD_WIDTH - 88, 1482);
  ctx.strokeStyle = 'rgba(31, 31, 31, 0.08)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#5F6368';
  ctx.font = `400 17px ${sansStack}`;
  ctx.textAlign = 'left';
  ctx.fillText('地球旅图 · 山海与邮戳手记', 88, 1522);

  ctx.textAlign = 'right';
  ctx.font = `400 17px ${monoStack}`;
  ctx.fillText('本地高清冲印 · 1200×1600', POSTCARD_WIDTH - 88, 1522);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法生成明信片图像。'));
    }, 'image/png');
  });
}

export async function downloadAtlasPostcard(options: AtlasPostcardOptions): Promise<string> {
  const blob = await renderAtlasPostcardBlob(options);
  const datePart = (formatDay(options.media?.takenAt || options.stop.date, '-') || 'atlas').slice(0, 10);
  const stopPart = (options.stop.name || 'stop')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const filename = `atlas-postcard-${datePart}-${stopPart || 'stop'}.png`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return filename;
}
