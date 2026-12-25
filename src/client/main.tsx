import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { sampleHomePerformance } from './lib/home-performance';
import { installChunkLoadRecoveryListener } from './lib/chunk-recovery';
import { installGlobalClientLogger, logClientEvent } from './lib/logger';
import './styles/global.css';

installChunkLoadRecoveryListener();
installGlobalClientLogger();

function registerGlobalServiceWorker(): void {
  if (typeof window === 'undefined' || !import.meta.env.PROD || !('serviceWorker' in navigator)) {
    return;
  }
  const collectWarmPaths = (): string[] => {
    try {
      return performance
        .getEntriesByType('resource')
        .map(({ name }) => new URL(name, window.location.origin))
        .filter(
          (url) =>
            url.origin === window.location.origin &&
            !url.search &&
            /^\/(?:assets|cosmos|fonts)\//.test(url.pathname),
        )
        .map((url) => url.pathname);
    } catch {
      return [];
    }
  };

  const startRegistration = (): void => {
    void navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((registration) => {
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            logClientEvent('info', 'pwa', 'Service Worker 检测到新版本并已就绪', {
              meta: { scope: registration.scope },
            });
          }
        });
      });
      return navigator.serviceWorker.ready;
    })
    .then(({ active }) => {
      const paths = collectWarmPaths();
      if (paths.length > 0) {
        active?.postMessage({ type: 'warm-shell', paths });
      }
      logClientEvent('info', 'pwa', 'Service Worker 注册并激活成功', {
        meta: { warmedAssets: paths.length },
      });
    })
    .catch((err) => {
      logClientEvent('warn', 'pwa', 'Service Worker 注册失败，已降级在线模式', {
        meta: { error: err instanceof Error ? err.message : String(err) },
      });
    });
  };

  // Defer SW registration until after initial page load & idle so first-visit installShell
  // never competes with critical scripts, styles, or fonts for network bandwidth.
  const scheduleRegistration = (): void => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(startRegistration, { timeout: 2500 });
    } else {
      window.setTimeout(startRegistration, 250);
    }
  };

  if (document.readyState === 'complete') {
    scheduleRegistration();
  } else {
    window.addEventListener('load', scheduleRegistration, { once: true });
  }
}

registerGlobalServiceWorker();
try { sampleHomePerformance(); } catch { /* Unsupported performance APIs must never block startup. */ }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
