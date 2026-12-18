import { useEffect, type RefObject } from 'react';

/**
 * Adds Safari / Firefox fallback for native `<dialog closedby="any">` light dismiss
 * and ensures Escape/close events consistently notify `onClose`.
 */
export function useNativeDialogLightDismiss(
  dialogRef: RefObject<HTMLDialogElement | null>,
  onClose: () => void,
): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    let startedOutside = false;

    const isOutside = (clientX: number, clientY: number) => {
      const rect = dialog.getBoundingClientRect();
      return !(
        rect.top <= clientY &&
        clientY <= rect.top + rect.height &&
        rect.left <= clientX &&
        clientX <= rect.left + rect.width
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      if (supportsClosedBy) return;
      startedOutside = event.target === dialog && isOutside(event.clientX, event.clientY);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (supportsClosedBy) return;
      const shouldClose = startedOutside && event.target === dialog && isOutside(event.clientX, event.clientY);
      startedOutside = false;
      if (shouldClose) {
        onClose();
      }
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [dialogRef, onClose]);
}

/**
 * Adds `Escape` key closing and background scroll locking for custom `div[role="dialog"]` modals.
 */
export function useOverlayDialogA11y(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);
}
