import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopNav } from './components/TopNav';
import { AuthProvider, useAuth } from './lib/auth-context';
import { logClientEvent } from './lib/logger';
import { RouterContext, type RouteState } from './lib/router';
import HomePage from './features/home/HomePage';
import {
  AMBIENCE_ACTIVATED_EVENT,
  hasAmbienceActivated,
} from './features/toolkit/ambience-events';

export { RouterContext, useRouter } from './lib/router';

const AtlasPage = lazy(() => import('./features/atlas/AtlasPage'));
const ObservatoryPage = lazy(() => import('./features/observatory/ObservatoryPage'));
const VaultPage = lazy(() => import('./features/vault/VaultPage'));
const AdminPage = lazy(() => import('./features/admin/AdminPage'));
const AccountPage = lazy(() => import('./features/account/AccountPage'));
const ProjectsPage = lazy(() => import('./features/projects/ProjectsPage'));
const GalleryPage = lazy(() => import('./features/gallery/GalleryPage'));
const ToolkitPage = lazy(() => import('./features/toolkit/ToolkitPage'));
const ArcadePage = lazy(() => import('./features/arcade/ArcadePage'));
const ArenaPage = lazy(() => import('./features/arena/ArenaPage'));
const AmbienceDock = lazy(() => import('./features/toolkit/AmbienceDock'));
const AuthDialog = lazy(() => import('./components/AuthDialog'));
const CommandPalette = lazy(() => import('./components/CommandPalette'));
const PlanetComingSoonPage = lazy(() => import('./features/explore/PlanetComingSoonPage'));
const GallerySelectionPage = lazy(() => import('./features/gallery/GallerySelectionPage'));
const InboxSubmitPage = lazy(() => import('./features/vault/InboxSubmitPage'));
const UniversePage = lazy(() => import('./features/universe/UniversePage'));
const UniversePublicPage = lazy(() => import('./features/universe/UniversePublicPage'));
const TravelPassportView = lazy(() => import('./features/atlas/TravelPassportView'));
const YearbookEditorPage = lazy(() => import('./features/yearbook/YearbookEditorPage'));
const ExhibitionPublicPage = lazy(() => import('./features/gallery/ExhibitionPublicPage'));

function readLocation(): RouteState {
  if (typeof window === 'undefined') {
    return { pathname: '/', search: '', hash: '' };
  }
  const rawPath = window.location.pathname;
  const trimmed =
    rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
  const isLabs = trimmed === '/labs';
  const pathname =
    (isLabs
      ? '/'
      : trimmed === '/tools'
        ? '/toolkit'
        : trimmed === '/arena'
          ? '/arcade'
          : trimmed) || '/';
  const hash = isLabs ? '#labs' : window.location.hash;
  const search = window.location.search;
  const canonicalUrl = `${pathname}${search}${hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (canonicalUrl !== currentUrl) {
    window.history.replaceState(null, '', canonicalUrl);
  }
  return {
    pathname,
    search,
    hash,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function focusRouteTarget(hash: string): void {
  if (typeof document === 'undefined') return;
  if (hash) {
    const id = hash.slice(1);
    const anchor = id ? document.getElementById(id) : null;
    if (anchor) {
      anchor.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
      if (anchor instanceof HTMLElement) {
        if (!anchor.hasAttribute('tabindex')) anchor.setAttribute('tabindex', '-1');
        anchor.focus({ preventScroll: true });
      }
      return;
    }
  }

  const heading = document.querySelector<HTMLElement>('#main-content h1');
  if (heading) {
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
    return;
  }

  const main = document.getElementById('main-content');
  main?.focus({ preventScroll: true });
}

function RouteSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="页面载入中"
      className="mx-auto flex min-h-[60vh] max-w-[1280px] items-center justify-center px-6 py-16 text-[14px] text-ink-muted"
    >
      正在展开这一页……
    </div>
  );
}

function AuthDialogSlot() {
  const { authDialogState } = useAuth();
  const [everOpened, setEverOpened] = useState(authDialogState.open);
  useEffect(() => {
    if (authDialogState.open) setEverOpened(true);
  }, [authDialogState.open]);
  if (!everOpened && !authDialogState.open) return null;
  return (
    <Suspense fallback={null}>
      <AuthDialog />
    </Suspense>
  );
}

function NotFoundView({ onHome }: { onHome: () => void }) {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-[1280px] items-center justify-center px-6 py-16">
      <section className="max-w-[460px] rounded-[20px] bg-surface p-8">
        <h1 tabIndex={-1} className="text-[28px] font-medium tracking-[-0.03em] text-ink">
          页面走丢了
        </h1>
        <p className="mt-3 text-[15px] text-ink-muted">
          这里还没有记下足迹，可以先回到首页继续翻看。
        </p>
        <div className="mt-6">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onHome();
            }}
            className="pill-cta-primary"
          >
            回到首页
          </a>
        </div>
      </section>
    </div>
  );
}

type NavigationIntent = {
  id: number;
  hash: string;
  scrollToTop: boolean;
  transitionSettled: Promise<void>;
};

function isArenaPathname(pathname: string): boolean {
  return pathname === '/arcade/arena' || pathname.startsWith('/arcade/arena/');
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function matchSingleSegment(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  if (!rest || rest.includes('/')) return null;
  return safeDecodeSegment(rest);
}

function RouteFocusBoundary({
  intent,
  initialHash,
  disabled = false,
  children,
}: {
  intent: NavigationIntent | null;
  initialHash: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const handledInitialHashRef = useRef(false);

  useEffect(() => {
    if (disabled) {
      handledInitialHashRef.current = true;
      return;
    }
    if (!intent) {
      if (!initialHash || handledInitialHashRef.current) return;
      let cancelled = false;
      const rafId = window.requestAnimationFrame(() => {
        if (cancelled || handledInitialHashRef.current) return;
        handledInitialHashRef.current = true;
        const id = initialHash.slice(1);
        const anchor = id ? document.getElementById(id) : null;
        if (anchor) {
          anchor.scrollIntoView({ behavior: 'auto', block: 'start' });
          if (anchor instanceof HTMLElement) {
            if (!anchor.hasAttribute('tabindex')) anchor.setAttribute('tabindex', '-1');
            anchor.focus({ preventScroll: true });
          }
        }
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
      };
    }

    handledInitialHashRef.current = true;
    let cancelled = false;
    let rafId = 0;

    if (intent.scrollToTop) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    focusRouteTarget(intent.hash);

    void intent.transitionSettled.then(() => {
      if (cancelled) return;
      rafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        if (intent.scrollToTop) {
          window.scrollTo({ top: 0, behavior: 'auto' });
        }
        if (!document.activeElement || !document.activeElement.closest('#main-content')) {
          focusRouteTarget(intent.hash);
        }
      });
    });

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [disabled, intent, initialHash]);

  return <>{children}</>;
}

function routeOrder(pathname: string, hash: string): number {
  if (pathname === '/' && hash === '#labs') return 8;
  if (pathname.startsWith('/explore/')) return 8;
  if (isArenaPathname(pathname)) return 6;
  if (matchSingleSegment(pathname, '/selection/') !== null) return 2;
  if (matchSingleSegment(pathname, '/exhibition/') !== null) return 2;
  if (matchSingleSegment(pathname, '/inbox/') !== null) return 7;
  if (
    matchSingleSegment(pathname, '/u/') !== null ||
    matchSingleSegment(pathname, '/yearbook/') !== null
  ) {
    return 8;
  }
  switch (pathname) {
    case '/':
      return 0;
    case '/atlas':
    case '/passport':
      return 1;
    case '/gallery':
      return 2;
    case '/observatory':
      return 3;
    case '/projects':
      return 4;
    case '/toolkit':
    case '/tools':
      return 5;
    case '/arcade':
    case '/arcade/arena':
    case '/arena':
      return 6;
    case '/vault':
      return 7;
    case '/labs':
      return 8;
    case '/account':
    case '/universe':
    case '/yearbook':
      return 8;
    case '/admin':
      return 9;
    default:
      return 10;
  }
}

function resolveDocumentTitle(pathname: string): string {
  if (isArenaPathname(pathname)) {
    return '沙暴行动 SANDSTORM v5.0 · Secret';
  }
  switch (pathname) {
    case '/':
    case '/labs':
      return 'Secret · 把走过的山海与夜空收进一册';
    case '/atlas':
      return '旅图 · Secret';
    case '/passport':
      return '旅行护照 · Secret';
    case '/gallery':
      return '暗房影集 · Secret';
    case '/observatory':
      return '观星台 · Secret';
    case '/projects':
      return '作品展柜 · Secret';
    case '/toolkit':
    case '/tools':
      return '实用工具台 · Secret';
    case '/arcade':
    case '/arena':
      return '火星游乐竞技场 · Secret';
    case '/arcade/arena':
      return '沙暴行动 SANDSTORM · Secret';
    case '/vault':
      return '文件密匣 · Secret';
    case '/account':
      return '个人中心 · Secret';
    case '/universe':
      return '我的星球 · Secret';
    case '/yearbook':
      return '年度回忆 · Secret';
    case '/admin':
      return '整理台 · Secret';
    default:
      if (pathname.startsWith('/explore/')) {
        return '实时星历 · Secret';
      }
      if (matchSingleSegment(pathname, '/selection/') !== null) {
        return '限定选片 · Secret';
      }
      if (matchSingleSegment(pathname, '/inbox/') !== null) {
        return '单向收件箱 · Secret';
      }
      if (matchSingleSegment(pathname, '/u/') !== null) {
        return '星际拜访 · Secret';
      }
      if (matchSingleSegment(pathname, '/yearbook/') !== null) {
        return '年度回忆 · Secret';
      }
      if (matchSingleSegment(pathname, '/exhibition/') !== null) {
        return '3D 摄影展馆 · Secret';
      }
      return '页面未找到 · Secret';
  }
}

export default function App() {
  const [route, setRoute] = useState<RouteState>(() => readLocation());
  const [initialHash] = useState(() => route.hash);
  const [navIntent, setNavIntent] = useState<NavigationIntent | null>(null);
  const [ambienceMounted, setAmbienceMounted] = useState(() => hasAmbienceActivated());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteEverOpened, setPaletteEverOpened] = useState(false);
  const navSeqRef = useRef(0);
  const routeOrderRef = useRef(routeOrder(route.pathname, route.hash));

  const openCommandPalette = useCallback(() => {
    setPaletteEverOpened(true);
    setPaletteOpen(true);
  }, []);

  const isArenaRoute = isArenaPathname(route.pathname);

  useEffect(() => {
    if (typeof document === 'undefined' || !isArenaRoute) return;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [isArenaRoute]);

  useEffect(() => {
    const onGlobalKey = (event: KeyboardEvent) => {
      if (isArenaPathname(route.pathname)) return;
      const isCmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      if (isCmdK) {
        event.preventDefault();
        setPaletteEverOpened(true);
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (
        event.key === '/' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !paletteOpen &&
        !document.querySelector('dialog[open]')
      ) {
        const active = document.activeElement;
        const isEditable =
          active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          (active instanceof HTMLElement && active.isContentEditable);
        if (!isEditable) {
          event.preventDefault();
          openCommandPalette();
        }
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [openCommandPalette, paletteOpen, route.pathname]);

  useEffect(() => {
    if (ambienceMounted) return;
    const onActivate = () => setAmbienceMounted(true);
    window.addEventListener(AMBIENCE_ACTIVATED_EVENT, onActivate);
    if (hasAmbienceActivated()) setAmbienceMounted(true);
    return () => window.removeEventListener(AMBIENCE_ACTIVATED_EVENT, onActivate);
  }, [ambienceMounted]);

  const lastVisitPathRef = useRef<string | null>(null);
  const firstVisitRef = useRef(true);

  useEffect(() => {
    routeOrderRef.current = routeOrder(route.pathname, route.hash);
    if (typeof document !== 'undefined') {
      document.title = resolveDocumentTitle(route.pathname);
    }
  }, [route.hash, route.pathname]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (route.pathname === '/admin') return;
    if (navigator.doNotTrack === '1') return;
    const rawParams = new URLSearchParams(route.search || '');
    const safeParams = new URLSearchParams();
    for (const key of ['tab', 'tool', 'scope', 'view', 'mode', 'map']) {
      const val = rawParams.get(key)?.trim();
      if (val) safeParams.set(key, val.slice(0, 40));
    }
    const qs = safeParams.toString();
    const safePath = `${route.pathname || '/'}${qs ? `?${qs}` : ''}`;
    if (lastVisitPathRef.current === safePath) return;
    lastVisitPathRef.current = safePath;

    let ttfbMs: number | undefined;
    if (firstVisitRef.current && typeof performance !== 'undefined') {
      firstVisitRef.current = false;
      const navEntry = performance.getEntriesByType?.('navigation')?.[0] as
        | PerformanceNavigationTiming
        | undefined;
      if (navEntry && Number.isFinite(navEntry.responseStart - navEntry.requestStart)) {
        const val = Math.round(navEntry.responseStart - navEntry.requestStart);
        if (val >= 0 && val <= 60_000) ttfbMs = val;
      }
    }

    const payload = {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      language: navigator.language || '',
      viewport: { width: window.innerWidth || 0, height: window.innerHeight || 0 },
      screen: { width: window.screen?.width || 0, height: window.screen?.height || 0 },
      chapter: safePath,
      ...(ttfbMs !== undefined ? { ttfbMs } : {}),
    };

    const sendVisit = () => {
      void fetch('/api/security/visit', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    };

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(sendVisit, { timeout: 2000 });
      return () => win.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(sendVisit, 600);
    return () => window.clearTimeout(timer);
  }, [route.pathname, route.search]);

  useEffect(() => {
    const handlePopState = () => {
      const next = readLocation();
      setRoute(next);
      setNavIntent({
        id: ++navSeqRef.current,
        hash: next.hash,
        scrollToTop: !next.hash,
        transitionSettled: Promise.resolve(),
      });
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback(
    (to: string, opts?: { replace?: boolean }) => {
      const targetUrl = new URL(to, window.location.origin);
      if (targetUrl.origin !== window.location.origin) {
        window.location.assign(targetUrl.href);
        return;
      }

      const rawPath = targetUrl.pathname;
      const trimmedPath =
        (rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath) || '/';
      const isLabs = trimmedPath === '/labs';
      const nextPath = isLabs
        ? '/'
        : trimmedPath === '/tools'
          ? '/toolkit'
          : trimmedPath === '/arena'
            ? '/arcade'
            : trimmedPath;
      const nextState: RouteState = {
        pathname: nextPath,
        search: targetUrl.search,
        hash: isLabs ? '#labs' : targetUrl.hash,
      };
      const finalUrl = `${nextState.pathname}${nextState.search}${nextState.hash}`;

      const sameDocumentPath =
        nextState.pathname === route.pathname && nextState.search === route.search;

      if (sameDocumentPath) {
        if (nextState.hash !== route.hash) {
          window.history.replaceState(null, '', finalUrl);
          setRoute(nextState);
        }
        setNavIntent({
          id: ++navSeqRef.current,
          hash: nextState.hash,
          scrollToTop: !nextState.hash,
          transitionSettled: Promise.resolve(),
        });
        return;
      }

      if (
        nextState.pathname === route.pathname &&
        (nextState.pathname === '/toolkit' ||
          nextState.pathname === '/arcade' ||
          isArenaPathname(nextState.pathname) ||
          nextState.pathname === '/atlas' ||
          nextState.pathname === '/observatory' ||
          nextState.pathname === '/gallery' ||
          nextState.pathname === '/account' ||
          nextState.pathname === '/admin') &&
        opts?.replace
      ) {
        window.history.replaceState(null, '', finalUrl);
        setRoute(nextState);
        return;
      }

      const nextOrder = routeOrder(nextState.pathname, nextState.hash);
      const direction = nextOrder < routeOrderRef.current ? 'backward' : 'forward';

      let settleTransition!: () => void;
      const transitionSettled = new Promise<void>((resolve) => {
        settleTransition = resolve;
      });
      const nextIntent: NavigationIntent = {
        id: ++navSeqRef.current,
        hash: nextState.hash,
        scrollToTop: !nextState.hash,
        transitionSettled,
      };

      let committed = false;
      const commitNavigation = () => {
        if (committed) return;
        committed = true;
        if (opts?.replace) {
          window.history.replaceState(null, '', finalUrl);
        } else {
          window.history.pushState(null, '', finalUrl);
        }
        setRoute(nextState);
        setNavIntent(nextIntent);
        logClientEvent('info', 'route', `路由切换 ${route.pathname} → ${nextState.pathname}`, {
          path: `${nextState.pathname}${nextState.search}`,
          meta: { from: route.pathname, to: nextState.pathname, replace: Boolean(opts?.replace) },
        });
      };

      type ViewTransitionArg =
        | (() => void)
        | { update: () => void; types?: string[] };
      const doc = document as Document & {
        startViewTransition?: (arg: ViewTransitionArg) => { finished: Promise<void> };
      };
      const supportsTransitionTypes =
        typeof CSS !== 'undefined' &&
        typeof CSS.supports === 'function' &&
        CSS.supports('selector(:active-view-transition-type(forward))');

      if (
        typeof doc.startViewTransition === 'function' &&
        !document.hidden &&
        !prefersReducedMotion()
      ) {
        try {
          const transition = supportsTransitionTypes
            ? doc.startViewTransition({
                update: () => flushSync(commitNavigation),
                types: [direction],
              })
            : doc.startViewTransition(() => {
                flushSync(commitNavigation);
              });
          void transition.finished
            .catch((err) => {
              const isAbort =
                (err instanceof DOMException && err.name === 'AbortError') ||
                (err instanceof Error && err.name === 'AbortError');
              if (!isAbort) {
                logClientEvent('warn', 'route', 'ViewTransition 过渡异常', {
                  meta: {
                    to: nextState.pathname,
                    reason: err instanceof Error ? err.message.slice(0, 120) : String(err),
                  },
                });
              }
            })
            .finally(settleTransition);
        } catch (err) {
          logClientEvent('warn', 'route', 'startViewTransition 调用异常，已回退直接切换', {
            meta: {
              to: nextState.pathname,
              reason: err instanceof Error ? err.message.slice(0, 120) : String(err),
            },
          });
          commitNavigation();
          settleTransition();
        }
      } else {
        commitNavigation();
        settleTransition();
      }
    },
    [route.hash, route.pathname, route.search],
  );

  const routerValue = useMemo(
    () => ({ ...route, navigate }),
    [route, navigate],
  );

  const renderPage = () => {
    if (isArenaPathname(route.pathname)) {
      return <ArenaPage />;
    }
    switch (route.pathname) {
      case '/':
      case '/labs':
        return <HomePage />;
      case '/atlas':
        return <AtlasPage />;
      case '/passport':
        return <TravelPassportView />;
      case '/gallery':
        return <GalleryPage />;
      case '/observatory':
        return <ObservatoryPage />;
      case '/projects':
        return <ProjectsPage />;
      case '/toolkit':
      case '/tools':
        return <ToolkitPage />;
      case '/arcade':
      case '/arena':
        return <ArcadePage />;
      case '/arcade/arena':
        return <ArenaPage />;
      case '/vault':
        return <VaultPage />;
      case '/account':
        return <AccountPage />;
      case '/universe':
        return <UniversePage />;
      case '/yearbook':
        return <YearbookEditorPage />;
      case '/admin':
        return <AdminPage />;
      default: {
        if (route.pathname.startsWith('/explore/')) {
          return <PlanetComingSoonPage slug={route.pathname.slice('/explore/'.length)} />;
        }
        const selectionToken = matchSingleSegment(route.pathname, '/selection/');
        if (selectionToken !== null) {
          return <GallerySelectionPage token={selectionToken} />;
        }
        const inboxToken = matchSingleSegment(route.pathname, '/inbox/');
        if (inboxToken !== null) {
          return <InboxSubmitPage token={inboxToken} />;
        }
        const universeSlug = matchSingleSegment(route.pathname, '/u/');
        if (universeSlug !== null) {
          return <UniversePublicPage slug={universeSlug} />;
        }
        const yearbookToken = matchSingleSegment(route.pathname, '/yearbook/');
        if (yearbookToken !== null) {
          return <YearbookEditorPage shareToken={yearbookToken} />;
        }
        const exhibitionToken = matchSingleSegment(route.pathname, '/exhibition/');
        if (exhibitionToken !== null) {
          return <ExhibitionPublicPage token={exhibitionToken} />;
        }
        return <NotFoundView onHome={() => navigate('/')} />;
      }
    }
  };

  const routeKey =
    route.pathname === '/toolkit' ||
    route.pathname === '/arcade' ||
    isArenaRoute ||
    route.pathname === '/atlas' ||
    route.pathname === '/observatory' ||
    route.pathname === '/gallery' ||
    route.pathname === '/account' ||
    route.pathname === '/admin'
      ? isArenaRoute
        ? '/arcade/arena'
        : route.pathname
      : `${route.pathname}${route.search}`;

  return (
    <ErrorBoundary resetKey={route.pathname}>
      <AuthProvider>
        <RouterContext.Provider value={routerValue}>
          {!isArenaRoute && (
            <a href="#main-content" className="skip-link">
              跳到正文
            </a>
          )}
          <div
            className={
              isArenaRoute
                ? 'fixed inset-0 h-dvh w-screen overflow-hidden bg-[#0b0c0e]'
                : 'min-h-dvh flex flex-col'
            }
          >
            {!isArenaRoute && <TopNav onOpenSearch={openCommandPalette} />}
            <main
              id="main-content"
              tabIndex={isArenaRoute ? undefined : -1}
              className={
                isArenaRoute ? 'h-full w-full overflow-hidden' : 'page-transition-shell flex-1'
              }
            >
              <ErrorBoundary resetKey={routeKey}>
                <Suspense fallback={<RouteSkeleton />}>
                  <RouteFocusBoundary
                    key={routeKey}
                    intent={navIntent}
                    initialHash={initialHash}
                    disabled={isArenaRoute}
                  >
                    {renderPage()}
                  </RouteFocusBoundary>
                </Suspense>
              </ErrorBoundary>
            </main>
            {!isArenaRoute && paletteEverOpened && (
              <Suspense fallback={null}>
                <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
              </Suspense>
            )}
            {ambienceMounted && !isArenaRoute && (
              <Suspense fallback={null}>
                <AmbienceDock />
              </Suspense>
            )}
            <AuthDialogSlot />
          </div>
        </RouterContext.Provider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
