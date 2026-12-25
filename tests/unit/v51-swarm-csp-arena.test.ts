import { describe, expect, it } from 'vitest';
import publicHeadersRaw from '../../public/_headers?raw';
import viteConfigRaw from '../../vite.config.ts?raw';
import arenaPageRaw from '../../src/client/features/arena/ArenaPage.tsx?raw';
import netJsRaw from '../../public/sandstorm/js/net.js?raw';
import hudJsRaw from '../../public/sandstorm/js/hud.js?raw';
import mainJsRaw from '../../public/sandstorm/js/main.js?raw';
import opticsJsRaw from '../../public/sandstorm/js/optics.js?raw';
import killcamMvpJsRaw from '../../public/sandstorm/js/killcam-mvp.js?raw';
import accountJsRaw from '../../public/sandstorm/js/account.js?raw';

const TURNSTILE_CSP_ORIGIN = 'https://challenges.cloudflare.com';
const INDEX_INLINE_SCRIPT_HASH = "'sha256-Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4='";

function parseHeadersBlocks(raw: string): Map<string, Map<string, string>> {
  const blocks = new Map<string, Map<string, string>>();
  let currentPath: string | null = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    if (!/^[ \t]/.test(rawLine)) {
      currentPath = rawLine.trim();
      if (!blocks.has(currentPath)) {
        blocks.set(currentPath, new Map());
      }
      continue;
    }
    if (!currentPath) continue;
    const colon = rawLine.indexOf(':');
    if (colon === -1) continue;
    const key = rawLine.slice(0, colon).trim().toLowerCase();
    const val = rawLine.slice(colon + 1).trim();
    blocks.get(currentPath)!.set(key, val);
  }
  return blocks;
}

function mirrorApplyTurnstileCsp(headersContent: string, turnstileSiteKey?: string): string {
  if (!turnstileSiteKey?.trim()) return headersContent;
  return headersContent.replace(
    /^([ \t]*Content-Security-Policy:[ \t]*)(.+?)([ \t]*\r?)$/gm,
    (_full, prefix: string, rawPolicy: string, suffix: string) => {
      const directives = rawPolicy
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean);
      let hasFrameSrc = false;
      const updated = directives.map((directive) => {
        const tokens = directive.split(/\s+/);
        const name = tokens[0]?.toLowerCase();
        if (name === 'script-src' || name === 'connect-src') {
          return tokens.includes(TURNSTILE_CSP_ORIGIN)
            ? directive
            : `${directive} ${TURNSTILE_CSP_ORIGIN}`;
        }
        if (name === 'frame-src') {
          hasFrameSrc = true;
          return tokens.includes(TURNSTILE_CSP_ORIGIN)
            ? directive
            : `${directive} ${TURNSTILE_CSP_ORIGIN}`;
        }
        return directive;
      });
      if (!hasFrameSrc) {
        updated.push(`frame-src 'self' ${TURNSTILE_CSP_ORIGIN}`);
      }
      return `${prefix}${updated.join('; ')}${suffix}`;
    },
  );
}

describe('V5.1 Unified CSP, Cache-Control & Turnstile Build Hook', () => {
  it('enforces Turnstile-off CSP with media-src blob:, connect-src blob:, and preserved inline script hash', () => {
    const blocks = parseHeadersBlocks(publicHeadersRaw);
    const globalCsp = blocks.get('/*')?.get('content-security-policy') || '';

    expect(globalCsp).toContain(`script-src 'self' 'wasm-unsafe-eval' ${INDEX_INLINE_SCRIPT_HASH}`);
    expect(globalCsp).toContain("media-src 'self' blob:");
    expect(globalCsp).toContain("connect-src 'self' blob: https://*.tianditu.gov.cn");
    expect(globalCsp).not.toContain(TURNSTILE_CSP_ORIGIN);
    expect(globalCsp).not.toContain('frame-src');
  });

  it('wires build-time Turnstile CSP injection in vite.config.ts for Turnstile-off and Turnstile-on builds', () => {
    expect(viteConfigRaw).toContain('export function applyTurnstileCspToHeaders');
    expect(viteConfigRaw).toContain('function turnstileCspHeadersPlugin');
    expect(viteConfigRaw).toContain('process.env.TURNSTILE_SITE_KEY');
    expect(viteConfigRaw).toContain(TURNSTILE_CSP_ORIGIN);
    expect(viteConfigRaw).toContain('turnstileCspHeadersPlugin()');

    // Turnstile disabled: output matches static _headers with zero Turnstile origins
    const offOut = mirrorApplyTurnstileCsp(publicHeadersRaw, '');
    expect(offOut).toBe(publicHeadersRaw);
    expect(offOut).not.toContain(TURNSTILE_CSP_ORIGIN);

    // Turnstile enabled: injects challenges.cloudflare.com into script-src, connect-src, and frame-src
    const onOut = mirrorApplyTurnstileCsp(publicHeadersRaw, '1x00000000000000000000AA');
    const onCsp = parseHeadersBlocks(onOut).get('/*')?.get('content-security-policy') || '';
    expect(onCsp).toContain("media-src 'self' blob:");
    expect(onCsp).toContain(
      `script-src 'self' 'wasm-unsafe-eval' ${INDEX_INLINE_SCRIPT_HASH} ${TURNSTILE_CSP_ORIGIN}`,
    );
    expect(onCsp).toContain(
      `connect-src 'self' blob: https://*.tianditu.gov.cn ${TURNSTILE_CSP_ORIGIN}`,
    );
    expect(onCsp).toContain(`frame-src 'self' ${TURNSTILE_CSP_ORIGIN}`);
  });

  it('enforces frozen Cache-Control contracts for fonts, unhashed vendor assets, and explicit HTML entrypoints', () => {
    const blocks = parseHeadersBlocks(publicHeadersRaw);

    // Fonts (E2E T1-F1.7-06 contract)
    expect(blocks.get('/fonts/*.woff2')?.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(blocks.get('/fonts/fonts.css')?.get('cache-control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800',
    );

    // Unhashed vendor/lib assets must NOT be immutable
    for (const pathKey of ['/cosmos/*', '/sandstorm/lib/*', '/stellarium/vendor/*']) {
      expect(blocks.get(pathKey)?.get('cache-control')).toBe(
        'public, max-age=86400, stale-while-revalidate=604800',
      );
    }

    // Explicit HTML entrypoints must always revalidate
    for (const htmlPath of [
      '/',
      '/index.html',
      '/sandstorm/',
      '/sandstorm/index.html',
      '/sandstorm/glb-preview.html',
      '/stellarium/',
      '/stellarium/index.html',
    ]) {
      expect(blocks.get(htmlPath)?.get('cache-control')).toBe(
        'public, max-age=0, must-revalidate',
      );
    }
  });
});

describe('V5.1 ArenaPage Fullscreen Stability & Sandstorm Client Hardening', () => {
  it('decouples ArenaPage message/fullscreen effect from pushAuthStateToIframe and verifies iframe event.source', () => {
    expect(arenaPageRaw).toContain('const pushAuthStateToIframeRef = useRef(pushAuthStateToIframe);');
    expect(arenaPageRaw).toContain('pushAuthStateToIframeRef.current = pushAuthStateToIframe;');
    expect(arenaPageRaw).toContain('pushAuthStateToIframeRef.current();');
    expect(arenaPageRaw).toContain('event.source !== iframeRef.current?.contentWindow');

    // Main message/fullscreen listener effect must NOT depend on pushAuthStateToIframe and must NOT exit fullscreen
    const mainEffectMatch = arenaPageRaw.match(
      /window\.addEventListener\('message', handleMessage\);[\s\S]*?\[([^\]]+)\]\);/,
    );
    expect(mainEffectMatch).not.toBeNull();
    expect(mainEffectMatch![1]).not.toContain('pushAuthStateToIframe');
    expect(mainEffectMatch![0]).not.toContain('exitFullscreen');
    expect(mainEffectMatch![0]).not.toContain('kb?.unlock');

    // Dedicated unmount-only [] effect owns fullscreen & keyboard unlock teardown
    expect(arenaPageRaw).toMatch(
      /useEffect\(\(\) => \{\s*return \(\) => \{[\s\S]*?kb\?\.unlock\?\.\(\);[\s\S]*?exitFullscreen[\s\S]*?\};\s*\}, \[\]\);/,
    );
  });

  it('hardens Sandstorm net FX allowlist, pid coercion, esc single-quote, room poll backoff, and parkour track', () => {
    expect(netJsRaw).toContain('const NET_ALLOWED_FX = new Set([');
    expect(netJsRaw).toContain('NET_ALLOWED_FX.has(ev.f)');
    expect(netJsRaw).toContain('Array.isArray(ev.a)');
    expect(netJsRaw).toContain('ev.a.length <= NET_FX_MAX_ARGS');
    expect(netJsRaw).not.toContain('if (Effects[ev.f]) Effects[ev.f]');
    expect(netJsRaw).toContain('data-pid="${Number(p.pid) || 0}"');
    expect(netJsRaw).toContain('const PUBLIC_POLL_BACKOFF_MS = [10_000, 20_000, 45_000];');
    expect(netJsRaw).toContain("'&#39;'");

    expect(accountJsRaw).toContain("rawTrack === 'autobhop' ? 'autobhop' : 'hardcore'");
  });

  it('enforces AGENTS.md HUD persistent skeletons, high maxHp scaling, radial blur sanitizeHDR, composer resolvePass cleanup, Optics bounds, and MVP glowRing clearance', () => {
    expect(hudJsRaw).toContain('Math.max(100, Number(a.maxHp) || 100)');
    expect(hudJsRaw).toContain('E.reloadBar._rlRefs');
    expect(hudJsRaw).toContain('E.killcamHud._kcRefs');
    expect(hudJsRaw).not.toContain("setHTML('reloadBar'");
    expect(hudJsRaw).not.toContain("setHTML('killcamHud'");

    expect(mainJsRaw).toContain('acc += sanitizeHDR(texture2D(tDiffuse');
    expect(mainJsRaw).toContain('this.resolvePass = resolvePass;');
    expect(mainJsRaw).toContain('this.resolvePass.material.dispose()');

    expect(opticsJsRaw).toContain('RETICLE_MAT_CACHE');
    expect(opticsJsRaw).toContain('disposeReticleMaterials');

    expect(killcamMvpJsRaw).toContain('glowRing.position.y = 0.14;');
  });
});
