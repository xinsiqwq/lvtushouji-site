import { useCallback, useEffect, useRef, useState } from 'react';
import type { SandstormProfile } from '../../../shared/types';
import { useAuth } from '../../lib/auth-context';
import { useRouter } from '../../lib/router';

type SandstormMessage =
  | { type: 'sandstorm:navigate'; to?: unknown }
  | { type: 'sandstorm:room'; code?: unknown }
  | { type: 'sandstorm:kblock'; enabled?: unknown }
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

const ALLOWED_MODES = new Set(['comp', 'tdm', 'range', 'armsrace', 'retake', 'wingman', 'ffa']);
const ALLOWED_MAPS = new Set(['dust', 'frost', 'harbor', 'mars', 'ship']);
const ALLOWED_MUTATORS = new Set(['pistol', 'sniper', 'scout', 'hsonly']);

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
  const rawAutostart = (incoming.get('autostart') || '').trim().toLowerCase();
  const rawLowGrav = (incoming.get('lowgrav') || '').trim().toLowerCase();
  const rawTest = (incoming.get('test') || '').trim().toLowerCase();

  if (ALLOWED_MODES.has(rawMode)) {
    forwarded.set('mode', rawMode);
  } else if (rawMode === 'solo') {
    forwarded.set('mode', 'comp');
    if (room.length !== 6) {
      forwarded.set('autostart', '1');
    }
  }

  if (ALLOWED_MAPS.has(rawMap)) {
    forwarded.set('map', rawMap);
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
      .filter((part) => ALLOWED_MUTATORS.has(part));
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
  const { user, loading, csrfToken, sandstormProfile, openAuthDialog, setSandstormProfile } =
    useAuth();

  // Freeze initial iframe URL so sandstorm:room history.replaceState updates never reload WebGL
  const [iframeSrc] = useState<string>(() => buildSandstormSrc(search));
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastSyncedRoomRef = useRef<string>(extractRoomCodeFromSearch(search));
  const kbLockWantedRef = useRef<boolean>(false);
  const matchActiveRef = useRef<boolean>(false);

  const pushAuthStateToIframe = useCallback(() => {
    if (loading && !user) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: 'sandstorm:auth-state',
        user: user ?? null,
        profile: sandstormProfile ?? null,
        csrfToken: csrfToken ?? '',
      },
      window.location.origin,
    );
  }, [loading, user, sandstormProfile, csrfToken]);

  useEffect(() => {
    pushAuthStateToIframe();
  }, [pushAuthStateToIframe]);

  useEffect(() => {
    const syncTopKeyboardLock = (shouldLock: boolean) => {
      const kb = (navigator as KeyboardLockNavigator).keyboard;
      if (!kb) return;
      if (shouldLock && document.fullscreenElement) {
        kb.lock?.().catch(() => {});
      } else if (!shouldLock) {
        try {
          kb.unlock?.();
        } catch {
          // ignore
        }
      }
    };

    const handleFullscreenChange = () => {
      syncTopKeyboardLock(kbLockWantedRef.current && Boolean(document.fullscreenElement));
    };

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!matchActiveRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin) return;
      if (!event.data || typeof event.data !== 'object') return;

      const payload = event.data as SandstormMessage;

      if (payload.type === 'sandstorm:request-auth-state') {
        pushAuthStateToIframe();
        return;
      }

      if (payload.type === 'sandstorm:require-auth') {
        const reason =
          typeof payload.reason === 'string' && payload.reason.trim()
            ? payload.reason.trim()
            : '登录账号即可同步云端档案、皮肤库存并开启 6 位房间码联机';
        openAuthDialog({ tab: 'login', reason });
        return;
      }

      if (payload.type === 'sandstorm:profile-updated') {
        if (payload.profile && typeof payload.profile === 'object' && !Array.isArray(payload.profile)) {
          setSandstormProfile(payload.profile as SandstormProfile);
        }
        return;
      }

      if (payload.type === 'sandstorm:navigate') {
        const target = typeof payload.to === 'string' ? payload.to.trim() : '';
        if (target.startsWith('/') && !target.startsWith('//')) {
          navigate(target);
        }
        return;
      }

      if (payload.type === 'sandstorm:kblock') {
        kbLockWantedRef.current = Boolean(payload.enabled);
        syncTopKeyboardLock(kbLockWantedRef.current);
        return;
      }

      if (payload.type === 'sandstorm:match-state') {
        matchActiveRef.current = Boolean(payload.active);
        return;
      }

      if (payload.type === 'sandstorm:room') {
        const code = normalizeRoomCode(typeof payload.code === 'string' ? payload.code : '');
        const normalized = code.length === 6 ? code : '';
        lastSyncedRoomRef.current = normalized;
        const nextUrl =
          normalized.length === 6 ? `/arcade/arena?room=${encodeURIComponent(normalized)}` : '/arcade/arena';
        const currentUrl = `${window.location.pathname}${window.location.search}`;
        if (nextUrl !== currentUrl) {
          window.history.replaceState(null, '', nextUrl);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('message', handleMessage);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      syncTopKeyboardLock(false);
      if (document.fullscreenElement && document.fullscreenElement === iframeRef.current) {
        try {
          void document.exitFullscreen?.().catch(() => {});
        } catch {
          // ignore
        }
      }
    };
  }, [navigate, openAuthDialog, pushAuthStateToIframe, setSandstormProfile]);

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
      data-only-dark="true"
      className="relative h-[calc(100dvh_-_var(--nav-height))] w-full overflow-hidden bg-[#0b0c0e]"
    >
      <h1 tabIndex={-1} className="sr-only">
        沙暴行动 · SANDSTORM 3D 战术射击
      </h1>
      <iframe
        ref={iframeRef}
        src={iframeSrc}
        onLoad={pushAuthStateToIframe}
        title="沙暴行动 · SANDSTORM 3D 战术射击"
        allow="fullscreen; autoplay; clipboard-write"
        className="block h-full w-full border-0"
      />
    </div>
  );
}
