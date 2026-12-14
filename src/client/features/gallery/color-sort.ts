import type { ColorSortItem } from '../../../shared/v70-contracts';

export function colorSortItem(id: string, dominantHex: string): ColorSortItem {
  const raw = dominantHex.trim().replace(/^#/, '');
  const hex = /^[a-f\d]{3}$/i.test(raw) ? raw.replace(/./g, '$&$&') : raw;
  const valid = /^[a-f\d]{6}$/i.test(hex) ? hex.toLowerCase() : '808080';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(valid.slice(i, i + 2), 16) / 255);
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const delta = high - low;
  const lightness = (high + low) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  const sector = delta === 0 ? 0 : high === r ? (g - b) / delta
    : high === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { id, dominantHex: '#' + valid, hue: (sector * 60 + 360) % 360, saturation, lightness };
}

// Cluster near-neutral frames together. Within each hue family move from shade to light.
export function sortByColor<T extends { dominantHex: string }>(items: readonly T[]): T[] {
  return items.map((item) => {
    const color = colorSortItem('', item.dominantHex);
    const family = color.saturation < 0.09 ? 12 : Math.floor(((color.hue + 15) % 360) / 30);
    return { item, family, lightness: color.lightness };
  }).sort((a, b) => a.family - b.family || a.lightness - b.lightness).map(({ item }) => item);
}
