import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SANDSTORM_CLIENT_MODE_SET,
  SANDSTORM_MAP_SET,
  SANDSTORM_MUTATOR_SET,
  isValidOnlineMode,
  isValidParkourTrack,
  onlineModeToClientMode,
} from '../../../shared/sandstorm-catalog';
import type { SandstormPerfDiagApi } from '../../../shared/v70-contracts';
import type { SandstormProfile } from '../../../shared/types';
import { useAuth } from '../../lib/auth-context';
import { useRouter } from '../../lib/router';
import { WeeklyChallengeCard, takeArenaLaunch, type ArenaLaunch } from '../arcade/WeeklyChallengeCard';
import { FriendRoomPresetsPanel } from '../arcade/FriendRoomPresetsPanel';

type SandstormMessage =
  | { type: 'sandstorm:navigate'; to?: unknown }
  | { type: 'sandstorm:exitToArcade' }
  | { type: 'sandstorm:room'; code?: unknown }
  | { type: 'sandstorm:fullscreen'; active?: unknown; kbLock?: unknown; keys?: unknown }
  | { type: 'sandstorm:kblock'; lock?: unknown; enabled?: unknown; keys?: unknown }
  | { type: 'sandstorm:match-state'; active?: unknown }
  | { type: 'sandstorm:require-auth'; reason?: unknown }
  | { type: 'sandstorm:request-auth-state' }
  | { type: 'sandstorm:profile-updated'; profile?: unknown };

type KeyboardLockNavigator = Navigator & {
  keyboard?: {
    lock?: (keyCodes?: string[]) => Promise<void>;
    unlock?: () => void;
  };
};

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElementTarget = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

const DEFAULT_KBLOCK_KEYS: readonly string[] = [
  'Escape',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyR',
  'KeyT',
  'KeyF',
  'KeyG',
  'KeyC',
  'KeyE',
  'KeyB',
  'Space',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'Tab',
];

const KEY_CODE_RE = /^[A-Za-z0-9]{1,24}$/;

function sanitizeKeyList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!KEY_CODE_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 24) break;
  }
  return out.length > 0 ? out : null;
}

function isHostFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as FullscreenDocument;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function normalizeRoomCode(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function buildSandstormSrc(search: string): string {
  const incoming = new URLSearchParams(search);
  const forwarded = new URLSearchParams();

  const rawMode = (incoming.get('mode') || '').trim().toLowerCase();
  const rawMap = (incoming.get('map') || '').trim().toLowerCase();
  const room = normalizeRoomCode(incoming.get('room'));
  const rawRole = (incoming.get('role') || '').trim().toLowerCase();
  const rawMutator = (incoming.get('mutator') || '').trim().toLowerCase();
  const rawTrack = (incoming.get('track') || '').trim().toLowerCase();
  const rawAutostart = (incoming.get('autostart') || '').trim().toLowerCase();
  const rawLowGrav = (incoming.get('lowgrav') || '').trim().toLowerCase();
  const rawTest = (incoming.get('test') || '').trim().toLowerCase();

  if (SANDSTORM_CLIENT_MODE_SET.has(rawMode)) {
    forwarded.set('mode', rawMode);
  } else if (isValidOnlineMode(rawMode)) {
    forwarded.set('mode', onlineModeToClientMode(rawMode));
  } else if (rawMode === 'solo') {
    forwarded.set('mode', 'comp');
    if (room.length !== 6) {
      forwarded.set('autostart', '1');
    }
  }

  if (SANDSTORM_MAP_SET.has(rawMap)) {
    forwarded.set('map', rawMap);
  }

  if (isValidParkourTrack(rawTrack)) {
    forwarded.set('track', rawTrack);
  }

  if (rawAutostart === '1' || rawAutostart === 'true') {
    forwarded.set('autostart', '1');
  }

  if (rawLowGrav === '1' || rawLowGrav === 'true') {
    forwarded.set('lowgrav', '1');
  }

  if (room.length === 6) {
    forwarded.set('room', room);
  }

  if (rawRole === 'spec') {
    forwarded.set('role', 'spec');
  }

  if (rawMutator) {
    const validMutators = rawMutator
      .split(',')
      .map((part) => part.trim())
      .filter((part) => SANDSTORM_MUTATOR_SET.has(part));
    if (validMutators.length > 0) {
      forwarded.set('mutator', [...new Set(validMutators)].join(','));
    }
  }

  if (rawTest === '1' || rawTest === 'true') {
    forwarded.set('test', '1');
  }

  const query = forwarded.toString();
  return query ? `/sandstorm/index.html?${query}` : '/sandstorm/index.html';
}

function extractRoomCodeFromSearch(search: string): string {
  const code = normalizeRoomCode(new URLSearchParams(search).get('room'));
  return code.length === 6 ? code : '';
}

export default function ArenaPage() {
  const { search, navigate } = useRouter();
  const { user, isAdmin, loading, csrfToken, sandstormProfile, openAuthDialog, setSandstormProfile } =
    useAuth();

  // Freeze initial iframe URL so sandstorm:room history.replaceState updates never reload WebGL
  const [iframeSrc] = useState<string>(() => buildSandstormSrc(search));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastSyncedRoomRef = useRef<string>(extractRoomCodeFromSearch(search));
  const kbLockWantedRef = useRef<boolean>(false);
  const kbLockedRef = useRef<boolean>(false);
  const kbLockKeysRef = useRef<string[]>([...DEFAULT_KBLOCK_KEYS]);
  const matchActiveRef = useRef<boolean>(false);
  const [matchActive, setMatchActive] = useState(false);
  const [menuReady, setMenuReady] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [launchError, setLaunchError] = useState('');
  const optionsRef = useRef<HTMLDialogElement>(null);
  const readyWatch = useRef<MutationObserver | null>(null);

  const [diagnostics, setDiagnostics] = useState(false);
  const [adaptive, setAdaptive] = useState(false);
  const [hasDiagnostics, setHasDiagnostics] = useState(false);
  useEffect(() => {
    const frame = iframeRef.current?.contentWindow as (Window & { PerfDiag?: SandstormPerfDiagApi }) | null;
    const api = menuReady && frame?.PerfDiag;
    setHasDiagnostics(!!api);
    if (!api) return;
    api.setVisible(diagnostics);
    api.setDynamicDprEnabled(adaptive);
  }, [menuReady, diagnostics, adaptive]);

  const launch = useCallback((request: ArenaLaunch) => {
    const frame = iframeRef.current;
    if (!frame?.contentWindow || matchActiveRef.current) return;
    if (request.type === 'sandstorm:launch-preset') {
      // The engine's preset handler uses the lobby checkbox to set isPublic.
      // Never create a public listing on a user's private-room shortcut.
      const checkbox = frame.contentDocument?.querySelector<HTMLInputElement>('#lbPublic');
      if (!checkbox) {
        setLaunchError('大厅尚未准备好，请稍后重试。');
        return;
      }
      checkbox.checked = false;
    }
    setLaunchError('');
    optionsRef.current?.close();
    pushAuthStateToIframeRef.current();
    frame.contentWindow.postMessage(request, window.location.origin);
    frame.focus();
  }, []);

  useEffect(() => {
    if (!menuReady || loading) return;
    const request = takeArenaLaunch(user?.id ?? '', new URLSearchParams(search).get('launch'));
    if (request) launch(request);
  }, [menuReady, loading, user?.id, search, launch]);

  useEffect(() => () => readyWatch.current?.disconnect(), []);

  const broadcastFullscreenState = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: 'sandstorm:fullscreenState',
        active: isHostFullscreenActive(),
        kbLocked: kbLockedRef.current,
      },
      window.location.origin,
    );
  }, []);

  const pushAuthStateToIframe = useCallback(() => {
    if (loading && !user) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: 'sandstorm:auth-state',
        user: user ?? null,
        isAdmin: Boolean(isAdmin || user?.role === 'admin' || sandstormProfile?.isAdmin),
        profile: sandstormProfile ?? null,
        csrfToken: csrfToken ?? '',
      },
      window.location.origin,
    );
  }, [loading, user, isAdmin, sandstormProfile, csrfToken]);

  const pushAuthStateToIframeRef = useRef(pushAuthStateToIframe);

  useEffect(() => {
    pushAuthStateToIframeRef.current = pushAuthStateToIframe;
  }, [pushAuthStateToIframe]);

  const handleIframeLoad = useCallback(() => {
    pushAuthStateToIframeRef.current();
    broadcastFullscreenState();
    // Lobby.init() installs the launch handlers after the asynchronous WebGL warmup.
    readyWatch.current?.disconnect();
    const loader = iframeRef.current?.contentDocument?.getElementById('loading');
    setMenuReady(false);
    if (!loader) return;
    const check = () => {
      if (!loader.classList.contains('hidden')) return;
      readyWatch.current?.disconnect();
      setMenuReady(true);
    };
    readyWatch.current = new MutationObserver(check);
    readyWatch.current.observe(loader, { attributes: true, attributeFilter: ['class'] });
    check();
  }, [broadcastFullscreenState]);

  useEffect(() => {
    pushAuthStateToIframe();
  }, [pushAuthStateToIframe]);

  useEffect(() => {
    const syncTopKeyboardLock = (shouldLock: boolean) => {
      const kb = (navigator as KeyboardLockNavigator).keyboard;
      const fsActive = isHostFullscreenActive();

      if (shouldLock && fsActive && kb?.lock) {
        try {
          const lockPromise = kb.lock(kbLockKeysRef.current);
          if (lockPromise && typeof lockPromise.then === 'function') {
            lockPromise
              .then(() => {
                kbLockedRef.current = true;
                broadcastFullscreenState();
              })
              .catch(() => {
                kbLockedRef.current = false;
                broadcastFullscreenState();
              });
          } else {
            kbLockedRef.current = true;
            broadcastFullscreenState();
          }
        } catch {
          kbLockedRef.current = false;
          broadcastFullscreenState();
        }
        return;
      }

      if (kb?.unlock) {
        try {
          kb.unlock();
        } catch {
          // Ignore browsers that throw on redundant unlock
        }
      }
      kbLockedRef.current = false;
      broadcastFullscreenState();
    };

    const requestHostFullscreen = async (): Promise<boolean> => {
      if (typeof document === 'undefined') return false;
      const doc = document as FullscreenDocument;
      if (doc.fullscreenElement || doc.webkitFullscreenElement) return true;
      const target = (containerRef.current ?? document.documentElement) as FullscreenElementTarget;
      try {
        if (typeof target.requestFullscreen === 'function') {
          try {
            await target.requestFullscreen({ navigationUI: 'hide' });
          } catch {
            await target.requestFullscreen();
          }
          return true;
        }
        if (typeof target.webkitRequestFullscreen === 'function') {
          await Promise.resolve(target.webkitRequestFullscreen());
          return true;
        }
      } catch {
        // Gracefully ignore gesture/unsupported fullscreen errors
      }
      return isHostFullscreenActive();
    };

    const exitHostFullscreen = async (): Promise<void> => {
      if (typeof document === 'undefined') return;
      const doc = document as FullscreenDocument;
      try {
        if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
          await doc.exitFullscreen();
        } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
          await Promise.resolve(doc.webkitExitFullscreen());
        }
      } catch {
        // Ignore exit fullscreen errors
      }
    };

    const releaseAllLocksAndFullscreen = async (): Promise<void> => {
      kbLockWantedRef.current = false;
      syncTopKeyboardLock(false);
      await exitHostFullscreen();
    };

    const handleFullscreenChange = () => {
      const fsActive = isHostFullscreenActive();
      // 立即向 iframe 广播全屏变化，确保 iframe 侧在浏览器派发 pointerlockchange 前激活过渡护盾
      broadcastFullscreenState();
      syncTopKeyboardLock(kbLockWantedRef.current && fsActive);
    };

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!matchActiveRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };

    // 防止 Edge 触控板横滑后退 / 鼠标手势后退 / 侧键 Mouse4 / Alt+Left 在对局进行中直接退回上一页
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    document.documentElement.style.overscrollBehavior = 'none';
    document.body.style.overscrollBehavior = 'none';

    const handlePopState = () => {
      if (!matchActiveRef.current) return;
      try {
        window.history.pushState({ sandstormMatchGuard: true }, '', window.location.href);
      } catch {
        // ignore
      }
      iframeRef.current?.focus();
    };

    const handleTopKeyDown = (event: KeyboardEvent) => {
      if (!matchActiveRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (event.code === 'F12' || ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.code === 'KeyI' || event.code === 'KeyJ'))) {
        return;
      }
      const ctrlDanger = (event.ctrlKey || event.metaKey) && (
        event.code === 'KeyW' || event.code === 'KeyR' || event.code === 'KeyT' ||
        event.code === 'KeyS' || event.code === 'KeyD' || event.code === 'KeyF' ||
        event.code === 'KeyG' || event.code === 'Tab'
      );
      const altNav = event.altKey && (event.code === 'ArrowLeft' || event.code === 'ArrowRight');
      if (ctrlDanger || altNav || event.code === 'Backspace') {
        event.preventDefault();
      }
    };

    const handleTopSideButton = (event: MouseEvent) => {
      if (!matchActiveRef.current) return;
      if (event.button === 3 || event.button === 4) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin) return;
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current?.contentWindow) return;
      if (!event.data || typeof event.data !== 'object') return;

      const payload = event.data as SandstormMessage;

      if (payload.type === 'sandstorm:request-auth-state') {
        pushAuthStateToIframeRef.current();
        broadcastFullscreenState();
        return;
      }

      if (payload.type === 'sandstorm:require-auth') {
        const reason =
          typeof payload.reason === 'string' && payload.reason.trim()
            ? payload.reason.trim()
            : '登录账号即可同步云端档案、皮肤库存并开启 6 位房间码联机';
        // Release container fullscreen so host-level <AuthDialog> top-layer is always visible
        void releaseAllLocksAndFullscreen().finally(() => {
          openAuthDialog({ tab: 'login', reason });
        });
        return;
      }

      if (payload.type === 'sandstorm:profile-updated') {
        if (
          payload.profile &&
          typeof payload.profile === 'object' &&
          !Array.isArray(payload.profile)
        ) {
          setSandstormProfile(payload.profile as SandstormProfile);
        }
        return;
      }

      if (payload.type === 'sandstorm:exitToArcade') {
        matchActiveRef.current = false;
        void releaseAllLocksAndFullscreen().finally(() => {
          navigate('/arcade');
        });
        return;
      }

      if (payload.type === 'sandstorm:navigate') {
        const target = typeof payload.to === 'string' ? payload.to.trim() : '';
        if (target.startsWith('/') && !target.startsWith('//')) {
          if (!target.startsWith('/arcade/arena')) {
            matchActiveRef.current = false;
            void releaseAllLocksAndFullscreen().finally(() => {
              navigate(target);
            });
          } else {
            navigate(target);
          }
        }
        return;
      }

      if (payload.type === 'sandstorm:fullscreen') {
        const wantActive = Boolean(payload.active);
        const wantKbLock =
          typeof payload.kbLock === 'boolean' ? payload.kbLock : wantActive;
        const customKeys = sanitizeKeyList(payload.keys);
        if (customKeys) {
          kbLockKeysRef.current = customKeys;
        }
        kbLockWantedRef.current = wantActive && wantKbLock;

        if (wantActive) {
          void requestHostFullscreen().then(() => {
            syncTopKeyboardLock(kbLockWantedRef.current);
          });
        } else {
          syncTopKeyboardLock(false);
          void exitHostFullscreen().finally(() => {
            broadcastFullscreenState();
          });
        }
        return;
      }

      if (payload.type === 'sandstorm:kblock') {
        const wantLock =
          typeof payload.lock === 'boolean' ? payload.lock : Boolean(payload.enabled);
        const customKeys = sanitizeKeyList(payload.keys);
        if (customKeys) {
          kbLockKeysRef.current = customKeys;
        }
        kbLockWantedRef.current = wantLock;
        syncTopKeyboardLock(wantLock);
        return;
      }

      if (payload.type === 'sandstorm:match-state') {
        const nextActive = Boolean(payload.active);
        const wasActive = matchActiveRef.current;
        matchActiveRef.current = nextActive;
        setMatchActive(nextActive);
        if (nextActive) {
          optionsRef.current?.close();
          if (!wasActive) {
            try {
              window.history.pushState({ sandstormMatchGuard: true }, '', window.location.href);
            } catch {
              // ignore
            }
          }
        }
        return;
      }

      if (payload.type === 'sandstorm:room') {
        const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
        const normalized = code.length === 6 ? code : '';
        lastSyncedRoomRef.current = normalized;
        const nextUrl =
          normalized.length === 6
            ? `/arcade/arena?room=${encodeURIComponent(normalized)}`
            : '/arcade/arena';
        const currentUrl = `${window.location.pathname}${window.location.search}`;
        if (nextUrl !== currentUrl) {
          window.history.replaceState(null, '', nextUrl);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleTopKeyDown, true);
    window.addEventListener('mousedown', handleTopSideButton, true);
    window.addEventListener('auxclick', handleTopSideButton, true);
    return () => {
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
      window.removeEventListener('message', handleMessage);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleTopKeyDown, true);
      window.removeEventListener('mousedown', handleTopSideButton, true);
      window.removeEventListener('auxclick', handleTopSideButton, true);
    };
  }, [broadcastFullscreenState, navigate, openAuthDialog, setSandstormProfile]);

  useEffect(() => {
    return () => {
      kbLockWantedRef.current = false;
      kbLockedRef.current = false;
      const kb = (navigator as KeyboardLockNavigator).keyboard;
      try {
        kb?.unlock?.();
      } catch {
        // ignore
      }
      const doc = document as FullscreenDocument;
      const activeFsEl = doc.fullscreenElement || doc.webkitFullscreenElement;
      if (
        activeFsEl &&
        (activeFsEl === containerRef.current || activeFsEl === iframeRef.current)
      ) {
        try {
          if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
            void doc.exitFullscreen().catch(() => {});
          } else if (
            doc.webkitFullscreenElement &&
            typeof doc.webkitExitFullscreen === 'function'
          ) {
            void Promise.resolve(doc.webkitExitFullscreen()).catch(() => {});
          }
        } catch {
          // ignore
        }
      }
    };
  }, []);

  useEffect(() => {
    const nextCode = extractRoomCodeFromSearch(search);
    if (nextCode === lastSyncedRoomRef.current) return;
    lastSyncedRoomRef.current = nextCode;
    const nextRole =
      (new URLSearchParams(search).get('role') || '').trim().toLowerCase() === 'spec'
        ? 'spec'
        : undefined;
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sandstorm:sync-room',
        code: nextCode || null,
        ...(nextRole ? { role: nextRole } : {}),
      },
      window.location.origin,
    );
  }, [search]);

  return (
    <div
      ref={containerRef}
      data-only-dark="true"
      className="relative h-dvh w-screen overflow-hidden bg-[#0b0c0e]"
    >
      <h1 className="sr-only">沙暴行动 · SANDSTORM v5.0 3D 战术射击</h1>
      {!matchActive && (
        <button type="button" disabled={!menuReady} aria-haspopup="dialog"
          onClick={() => { setShowShortcuts(true); optionsRef.current?.showModal(); }}
          className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-white/20 bg-black/75 px-4 py-2 text-xs text-white disabled:opacity-50">
          周赛与好友房
        </button>
      )}
      <dialog aria-label="周赛与好友房" ref={optionsRef} onClose={() => setShowShortcuts(false)}
        className="m-auto max-h-[85dvh] w-[min(95vw,760px)] overflow-auto rounded-3xl border border-hairline bg-page p-4 text-ink backdrop:bg-black/55">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-medium">周赛与好友房</h2>
          <button type="button" className="pill-cta-secondary" onClick={() => optionsRef.current?.close()}>关闭</button>
        </div>
        {hasDiagnostics && <div className="mb-4 flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={diagnostics}
            onChange={(event) => setDiagnostics(event.target.checked)} />显示性能与网络诊断</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={adaptive}
            onChange={(event) => setAdaptive(event.target.checked)} />动态分辨率（65%–100%）</label>
        </div>}
        {launchError && <p role="alert">{launchError}</p>}
        {showShortcuts && <div className="grid gap-3 md:grid-cols-2">
          <WeeklyChallengeCard onLaunchWeekly={(event) => launch({ type: 'sandstorm:launch-weekly', event })} />
          <FriendRoomPresetsPanel onLaunchRoom={(preset) => launch({ type: 'sandstorm:launch-preset', preset })} />
        </div>}
      </dialog>
      <iframe
        ref={iframeRef}
        src={iframeSrc}
        onLoad={handleIframeLoad}
        title="沙暴行动 · SANDSTORM v5.0 3D 战术射击"
        allow="fullscreen; autoplay; clipboard-write"
        className="block h-full w-full border-0"
      />
    </div>
  );
}
