import type { PerfMetric } from '../../shared/vps-types';

// One short observation window per sampled home navigation, with no user or URL fields.
export function sampleHomePerformance() {
  if (
    !import.meta.env.PROD ||
    location.pathname !== '/' ||
    location.search ||
    location.hash ||
    navigator.doNotTrack === '1' ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl ||
    document.hidden ||
    Math.random() >= 0.1 ||
    !window.PerformanceObserver
  )
    return;
  const values: Partial<Record<PerfMetric, number>> = {};
  const observers: PerformanceObserver[] = [];
  let start = 0,
    last = 0,
    sum = 0,
    sent = false;
  for (const type of ['largest-contentful-paint', 'layout-shift', 'event']) {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) continue;
    if (type === 'layout-shift') values.clsMilli = 0;
    const observer = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.entryType === 'largest-contentful-paint') values.lcp = Math.round(e.startTime);
        if (e.entryType === 'event' && (e as PerformanceEventTiming & { interactionId?: number }).interactionId)
          values.interaction = Math.max(values.interaction ?? 0, Math.round(e.duration));
        if (e.entryType === 'layout-shift') {
          const shift = e as PerformanceEntry & { hadRecentInput: boolean; value: number };
          if (shift.hadRecentInput) continue;
          if (!start || e.startTime - last >= 1000 || e.startTime - start >= 5000) {
            start = e.startTime;
            sum = 0;
          }
          last = e.startTime;
          sum += shift.value;
          values.clsMilli = Math.max(values.clsMilli ?? 0, Math.round(sum * 1000));
        }
      }
    });
    observer.observe({ type, buffered: true, ...(type === 'event' ? { durationThreshold: 16 } : {}) });
    observers.push(observer);
  }
  function send() {
    if (sent) return;
    sent = true;
    observers.forEach((o) => o.disconnect());
    document.removeEventListener('visibilitychange', onVisibility);
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (!nav?.responseStart || location.pathname !== '/') return;
    values.ttfb = Math.round(nav.responseStart);
    values.dns = Math.round(nav.domainLookupEnd - nav.domainLookupStart);
    values.tcp = Math.round((nav.secureConnectionStart || nav.connectEnd) - nav.connectStart);
    values.tls = nav.secureConnectionStart ? Math.round(nav.connectEnd - nav.secureConnectionStart) : 0;
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    if (fcp) values.fcp = Math.round(fcp.startTime);
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const home = resources.find((r) => r.name === location.origin + '/api/home');
    if (home) values.api = Math.round(home.duration);
    values.transferKb = Math.round(resources.reduce((sum, r) => sum + r.transferSize, nav.transferSize) / 1024);
    void fetch('/api/performance/sample', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ group: window.innerWidth < 768 ? 'mobile' : 'desktop', ...values }),
    }).catch(() => {});
  }
  function onVisibility() {
    if (document.hidden) send();
  }
  document.addEventListener('visibilitychange', onVisibility);
  window.setTimeout(send, 15000);
}
