/**
 * Cross-browser safe clipboard copy utility.
 * Works across HTTPS Clipboard API, HTTP LAN, WeChat/QQ WebView, and restricted Safari/Firefox contexts.
 * Never fakes success: returns `true` only when the browser confirms copy succeeded.
 */
export async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;

  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  let area: HTMLTextAreaElement | null = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
    return Boolean(ok);
  } catch {
    return false;
  } finally {
    if (area && area.parentNode) {
      area.parentNode.removeChild(area);
    }
  }
}
