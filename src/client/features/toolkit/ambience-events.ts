export const AMBIENCE_ACTIVATED_EVENT = 'travel:ambience-activated';

let activated = false;

export function hasAmbienceActivated(): boolean {
  return activated;
}

export function notifyAmbienceActivated(): void {
  if (activated) return;
  activated = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AMBIENCE_ACTIVATED_EVENT));
  }
}
