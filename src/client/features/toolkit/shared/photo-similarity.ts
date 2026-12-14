import type { PhotoSimilarityGroup } from '../../../../shared/v70-contracts';

type SimilarityOptions = { maxHammingDistance?: number; maxTimeGapSec?: number };
type PhotoHash = { hash: bigint; takenAtMs: number };

/** Compare adjacent luminances across each row of a 9×8 RGBA thumbnail. */
export function dHash8x8(rgba: ArrayLike<number>): bigint {
  if (rgba.length !== 9 * 8 * 4) throw new RangeError('dHash 需要 9×8 RGBA 缩略图');
  const luminance = (i: number) => 299 * rgba[i] + 587 * rgba[i + 1] + 114 * rgba[i + 2];
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i = (y * 9 + x) * 4;
      hash = (hash << 1n) | (luminance(i) > luminance(i + 4) ? 1n : 0n);
    }
  }
  return hash;
}

export function hammingDistance(a: bigint, b: bigint): number {
  let diff = BigInt.asUintN(64, a ^ b);
  let count = 0;
  while (diff) {
    diff &= diff - 1n;
    count++;
  }
  return count;
}

/** Keep each pair within both limits. A chain of weak matches must not merge two bursts. */
export function groupPhotoHashes(
  photos: readonly PhotoHash[],
  { maxHammingDistance = 8, maxTimeGapSec = 120 }: SimilarityOptions = {},
): PhotoSimilarityGroup[] {
  const ordered = photos.map((photo, index) => ({ ...photo, index }))
    .filter(({ takenAtMs }) => Number.isFinite(takenAtMs))
    .sort((a, b) => a.takenAtMs - b.takenAtMs);
  const groups: PhotoSimilarityGroup[] = [];
  const consumed = new Set<number>();
  for (let i = 0; i < ordered.length; i++) {
    const first = ordered[i];
    if (consumed.has(first.index)) continue;
    const members = [first.index];
    let maxDistance = 0;
    let span = 0;
    for (let j = i + 1; j < ordered.length; j++) {
      const next = ordered[j];
      const gap = (next.takenAtMs - first.takenAtMs) / 1000;
      if (gap > maxTimeGapSec) break;
      if (consumed.has(next.index)) continue;
      let distance = 0;
      for (const k of members) {
        distance = Math.max(distance, hammingDistance(photos[k].hash, next.hash));
        if (distance > maxHammingDistance) break;
      }
      if (distance > maxHammingDistance) continue;
      members.push(next.index);
      consumed.add(next.index);
      maxDistance = Math.max(maxDistance, distance);
      span = gap;
    }
    if (members.length > 1) {
      groups.push({
        groupId: 'burst-' + first.index,
        representativeIndex: first.index,
        memberIndices: members,
        maxHammingDistance: maxDistance,
        reason: `间隔 ${Math.ceil(span)} 秒以内 · 指纹最多相差 ${maxDistance}/64 位`,
      });
    }
  }
  return groups;
}

export async function groupSimilarPhotos(
  files: readonly File[],
  options?: SimilarityOptions,
): Promise<PhotoSimilarityGroup[]> {
  if (files.length < 2) return [];
  const canvas = document.createElement('canvas');
  canvas.width = 9;
  canvas.height = 8;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('当前浏览器无法计算相似度。');
  const { parse } = await import('exifr');
  const photos: PhotoHash[] = [];
  // Decode one thumbnail at a time to bound peak memory on mobile devices.
  for (const file of files) {
    const tags = await parse(file, ['DateTimeOriginal']).catch(() => null);
    const takenAt = tags?.DateTimeOriginal;
    const takenAtMs = takenAt instanceof Date && Number.isFinite(takenAt.getTime())
      ? takenAt.getTime()
      : file.lastModified;
    const image = await createImageBitmap(file, {
      imageOrientation: 'from-image', resizeWidth: 9, resizeHeight: 8, resizeQuality: 'high',
    });
    try {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 9, 8);
      ctx.drawImage(image, 0, 0, 9, 8);
      photos.push({ hash: dHash8x8(ctx.getImageData(0, 0, 9, 8).data), takenAtMs });
    } finally {
      image.close();
    }
  }
  return groupPhotoHashes(photos, options);
}
