export type HandoffTarget = 'image' | 'grade' | 'watermark' | 'color';
export type TextHandoffTarget = 'clipboard' | 'qr' | 'dev';

export interface ToolkitMediaHandoff {
  target: HandoffTarget;
  blob: Blob;
  fileName: string;
  sourceLabel: string;
  place?: string;
  caption?: string;
  takenAt?: string | null;
  exifSummary?: string;
  createdAt: number;
}

export interface ToolkitTextHandoff {
  target: TextHandoffTarget;
  text: string;
  sourceLabel: string;
  createdAt: number;
}

const handoffStore: Record<HandoffTarget, ToolkitMediaHandoff | null> = {
  image: null,
  grade: null,
  watermark: null,
  color: null,
};

const textHandoffStore: Record<TextHandoffTarget, ToolkitTextHandoff | null> = {
  clipboard: null,
  qr: null,
  dev: null,
};

/**
 * Store a local in-memory media handoff between Mercury Toolkit instruments
 * (e.g. Log Video frame grab -> Photo Grade -> Image Darkroom / Watermark / Color Contrast).
 * Prefer lossless `image/png` Blobs to avoid double JPEG generation loss.
 */
export function setToolkitHandoff(item: ToolkitMediaHandoff): void {
  handoffStore[item.target] = item;
}

export function consumeToolkitHandoff(target: HandoffTarget): ToolkitMediaHandoff | null {
  const item = handoffStore[target];
  handoffStore[target] = null;
  return item;
}

export function peekToolkitHandoff(target: HandoffTarget): ToolkitMediaHandoff | null {
  return handoffStore[target];
}

export function clearToolkitHandoff(target?: HandoffTarget): void {
  if (target) {
    handoffStore[target] = null;
    return;
  }
  handoffStore.image = null;
  handoffStore.grade = null;
  handoffStore.watermark = null;
  handoffStore.color = null;
}

/**
 * Store a lightweight in-memory text handoff (e.g. DevWorkbench <-> Clipboard <-> QR Studio).
 */
export function setToolkitTextHandoff(item: ToolkitTextHandoff): void {
  textHandoffStore[item.target] = item;
}

export function consumeToolkitTextHandoff(target: TextHandoffTarget): ToolkitTextHandoff | null {
  const item = textHandoffStore[target];
  textHandoffStore[target] = null;
  return item;
}
