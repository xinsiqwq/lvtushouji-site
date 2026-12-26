import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, searchForWorkspaceRoot, transformWithEsbuild, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { cloudflare } from '@cloudflare/vite-plugin';

const cloudflareConfigPath = process.env.CLOUDFLARE_CONFIG_PATH?.trim();
const TURNSTILE_CSP_ORIGIN = 'https://challenges.cloudflare.com';

export function applyTurnstileCspToHeaders(
  headersContent: string,
  turnstileSiteKey: string | undefined = process.env.TURNSTILE_SITE_KEY,
): string {
  if (!turnstileSiteKey?.trim()) {
    return headersContent;
  }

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

function turnstileCspHeadersPlugin(): Plugin {
  return {
    name: 'turnstile-csp-headers',
    apply: 'build',
    closeBundle() {
      const envName = (this as { environment?: { name?: string; config?: { build?: { outDir?: string } } } })
        .environment?.name;
      if (envName && envName !== 'client') return;
      const outDir =
        (this as { environment?: { config?: { build?: { outDir?: string } } } }).environment?.config
          ?.build?.outDir || path.resolve('dist/client');
      const headersPath = path.join(outDir, '_headers');
      if (!fs.existsSync(headersPath)) return;

      const raw = fs.readFileSync(headersPath, 'utf8');
      const next = applyTurnstileCspToHeaders(raw, process.env.TURNSTILE_SITE_KEY);
      if (next !== raw) {
        fs.writeFileSync(headersPath, next, 'utf8');
      }
    },
  };
}

function sandstormBundlePlugin(): Plugin {
  return {
    name: 'sandstorm-script-bundle',
    apply: 'build',
    async closeBundle() {
      const envName = (this as { environment?: { name?: string; config?: { build?: { outDir?: string } } } })
        .environment?.name;
      if (envName && envName !== 'client') return;
      const outDir =
        (this as { environment?: { config?: { build?: { outDir?: string } } } }).environment?.config
          ?.build?.outDir || path.resolve('dist/client');

      // Minify dist/client/fonts/fonts.css and emit a lean Sans-only stylesheet for Sandstorm
      const distFontsCssPath = path.join(outDir, 'fonts', 'fonts.css');
      let hasSandstormFontsCss = false;
      if (fs.existsSync(distFontsCssPath)) {
        const rawFontsCss = fs.readFileSync(distFontsCssPath, 'utf8');
        const sandstormRawFontsCss = rawFontsCss
          .split(/(?=@font-face\s*\{)/)
          .filter((block) => !block.includes("font-family: 'Noto Serif SC'"))
          .join('');
        const [minFontsCss, minSandstormFontsCss] = await Promise.all([
          transformWithEsbuild(rawFontsCss, 'fonts.css', { loader: 'css', minify: true }),
          transformWithEsbuild(sandstormRawFontsCss, 'fonts-sandstorm.css', { loader: 'css', minify: true }),
        ]);
        fs.writeFileSync(distFontsCssPath, minFontsCss.code, 'utf8');
        fs.writeFileSync(path.join(outDir, 'fonts', 'fonts-sandstorm.css'), minSandstormFontsCss.code, 'utf8');
        hasSandstormFontsCss = true;
      }

      const sandstormDir = path.resolve(outDir, 'sandstorm');
      const htmlPath = path.join(sandstormDir, 'index.html');
      if (!fs.existsSync(htmlPath)) return;

      const html = fs.readFileSync(htmlPath, 'utf8');
      const styleTagRe = /<link\b[^>]*\bhref=["'](css\/[^"']+\.css)["'][^>]*>/gi;
      const styleMatches = [...html.matchAll(styleTagRe)];
      const cssSrcs = styleMatches.map((m) => m[1]!);
      if (!cssSrcs.includes('css/style.css')) {
        throw new Error(
          '[sandstorm-script-bundle] Failed to match required Sandstorm stylesheet css/style.css in index.html',
        );
      }

      const scriptTagRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi;
      const scriptMatches = [...html.matchAll(scriptTagRe)];
      const libMatches = scriptMatches.filter((m) => m[1]!.startsWith('lib/'));
      const appMatches = scriptMatches.filter((m) => m[1]!.startsWith('js/'));
      const libSrcs = libMatches.map((m) => m[1]!);
      const appSrcs = appMatches.map((m) => m[1]!);

      const requiredEntries = ['lib/three.min.js', 'js/core.js', 'js/net.js', 'js/game.js', 'js/main.js'];
      const captured = new Set([...libSrcs, ...appSrcs]);
      const missingEntries = requiredEntries.filter((rel) => !captured.has(rel));
      if (!libSrcs.length || !appSrcs.length || missingEntries.length > 0) {
        throw new Error(
          `[sandstorm-script-bundle] Failed to match required Sandstorm scripts in index.html: ${missingEntries.join(', ') || 'empty script list'}`,
        );
      }

      const rawCssCode = cssSrcs
        .map((rel) => fs.readFileSync(path.join(sandstormDir, rel), 'utf8'))
        .join('\n');
      const rawLibCode = libSrcs
        .map((rel) => fs.readFileSync(path.join(sandstormDir, rel), 'utf8'))
        .join('\n;\n');
      const rawAppCode =
        "'use strict';\n" +
        appSrcs
          .map((rel) => {
            const raw = fs.readFileSync(path.join(sandstormDir, rel), 'utf8');
            return `/* --- ${rel} --- */\n` + raw.replace(/^\s*['"]use strict['"];?\s*/m, '');
          })
          .join('\n;\n');

      const [minCss, minLib, minApp] = await Promise.all([
        transformWithEsbuild(rawCssCode, 'sandstorm-style.css', {
          loader: 'css',
          minify: true,
        }),
        transformWithEsbuild(rawLibCode, 'sandstorm-lib.js', {
          loader: 'js',
          minify: true,
          target: 'es2020',
          legalComments: 'none',
        }),
        transformWithEsbuild(rawAppCode, 'sandstorm-app.js', {
          loader: 'js',
          minify: true,
          target: 'es2020',
          legalComments: 'none',
        }),
      ]);
      const cssCode = minCss.code;
      const libCode = minLib.code;
      const appCode = minApp.code;

      const cssHash = crypto.createHash('sha256').update(cssCode).digest('hex').slice(0, 8);
      const libHash = crypto.createHash('sha256').update(libCode).digest('hex').slice(0, 8);
      const appHash = crypto.createHash('sha256').update(appCode).digest('hex').slice(0, 8);
      const cssFile = `bundle-style.${cssHash}.css`;
      const libFile = `bundle-lib.${libHash}.js`;
      const appFile = `bundle-app.${appHash}.js`;

      fs.writeFileSync(path.join(sandstormDir, cssFile), cssCode, 'utf8');
      fs.writeFileSync(path.join(sandstormDir, libFile), libCode, 'utf8');
      fs.writeFileSync(path.join(sandstormDir, appFile), appCode, 'utf8');

      // Replace matched <link href="css/..."> and <script> tags cleanly even if attributes/whitespace vary
      let cssInjected = false;
      const htmlWithHashedCss = html.replace(styleTagRe, (full) => {
        if (!cssInjected) {
          cssInjected = true;
          return `<link rel="stylesheet" href="${cssFile}">`;
        }
        return '';
      });
      if (!cssInjected) {
        throw new Error('[sandstorm-script-bundle] Failed to inject hashed stylesheet tag into index.html');
      }

      let injected = false;
      let nextHtml = htmlWithHashedCss.replace(scriptTagRe, (full, src: string) => {
        if (!src.startsWith('lib/') && !src.startsWith('js/')) return full;
        if (!injected) {
          injected = true;
          return `<script src="${libFile}"></script>\n<script src="${appFile}"></script>`;
        }
        return '';
      });
      if (!injected) {
        throw new Error('[sandstorm-script-bundle] Failed to inject bundled script tags into index.html');
      }
      if (hasSandstormFontsCss) {
        nextHtml = nextHtml.replace(
          /<link\s+rel=["']stylesheet["']\s+href=["']\/fonts\/fonts\.css["']\s*\/?>/i,
          '<link rel="stylesheet" href="/fonts/fonts-sandstorm.css">',
        );
      }
      fs.writeFileSync(htmlPath, nextHtml.replace(/\n{3,}/g, '\n\n'), 'utf8');

      // Prune redundant already-bundled loose scripts & stylesheets from dist/client/sandstorm while keeping
      // every asset referenced by glb-preview.html and the background Worker (js/bg-pump.js).
      const keepRel = new Set<string>(['js/bg-pump.js', 'js/glb-preview.js']);
      const previewHtmlPath = path.join(sandstormDir, 'glb-preview.html');
      if (fs.existsSync(previewHtmlPath)) {
        const previewHtml = fs.readFileSync(previewHtmlPath, 'utf8');
        for (const [, asset] of previewHtml.matchAll(/(?:src|href)=["'](assets\/[^"'?#]+)["']/gi)) {
          if (!asset || !fs.existsSync(path.join(sandstormDir, asset))) {
            throw new Error(`[sandstorm] Missing preview asset ${asset}`);
          }
        }
        for (const m of previewHtml.matchAll(scriptTagRe)) {
          if (m[1]) keepRel.add(m[1]);
        }
        for (const m of previewHtml.matchAll(styleTagRe)) {
          if (m[1]) keepRel.add(m[1]);
        }
      }
      for (const rel of [...cssSrcs, ...libSrcs, ...appSrcs]) {
        if (keepRel.has(rel)) continue;
        const abs = path.join(sandstormDir, rel);
        if (fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      }
    },
  };
}

export function applySwBuildHash(swContent: string, buildHash: string): string {
  const cleanHash = buildHash.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'dev';
  return swContent.replace(/__BUILD_HASH__/g, cleanHash);
}

function computeDeterministicOutDirHash(outDir: string): string {
  const hash = crypto.createHash('sha256');
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(outDir, fullPath).replaceAll('\\', '/');
      if (relPath === 'sw.js') continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        hash.update(relPath);
        hash.update('\0');
        hash.update(fs.readFileSync(fullPath));
        hash.update('\0');
      }
    }
  };
  if (fs.existsSync(outDir)) {
    walk(outDir);
  }
  return hash.digest('hex').slice(0, 12);
}

function swBuildHashPlugin(): Plugin {
  return {
    name: 'sw-build-hash',
    apply: 'build',
    closeBundle() {
      const envName = (this as { environment?: { name?: string; config?: { build?: { outDir?: string } } } })
        .environment?.name;
      if (envName && envName !== 'client') return;
      const outDir =
        (this as { environment?: { config?: { build?: { outDir?: string } } } }).environment?.config
          ?.build?.outDir || path.resolve('dist/client');
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;
      const raw = fs.readFileSync(swPath, 'utf8');
      if (!raw.includes('__BUILD_HASH__')) return;
      const buildHash = computeDeterministicOutDirHash(outDir);
      const next = applySwBuildHash(raw, buildHash);
      fs.writeFileSync(swPath, next, 'utf8');
    },
  };
}

function fontCacheHeadersPlugin(): Plugin {
  return {
    name: 'font-cache-headers',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname.startsWith('/fonts/') && pathname.endsWith('.woff2')) {
          const origWriteHead = res.writeHead.bind(res);
          res.writeHead = ((statusCode: number, ...args: unknown[]) => {
            const maybeHeaders = args[args.length - 1];
            if (maybeHeaders && typeof maybeHeaders === 'object' && !Array.isArray(maybeHeaders)) {
              const headerRecord = maybeHeaders as Record<string, unknown>;
              for (const key of Object.keys(headerRecord)) {
                if (key.toLowerCase() === 'cache-control') {
                  delete headerRecord[key];
                }
              }
            }
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            return origWriteHead(statusCode, ...(args as Parameters<typeof origWriteHead> extends [number, ...infer R] ? R : never[]));
          }) as typeof res.writeHead;
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    cloudflare(cloudflareConfigPath ? { configPath: cloudflareConfigPath } : undefined),
    fontCacheHeadersPlugin(),
    sandstormBundlePlugin(),
    swBuildHashPlugin(),
    turnstileCspHeadersPlugin(),
  ],
  server: {
    fs: {
      allow: (() => {
        const roots = [searchForWorkspaceRoot(process.cwd())];
        try {
          const nmPath = path.resolve('node_modules');
          if (fs.existsSync(nmPath)) {
            const realNm = fs.realpathSync(nmPath);
            if (!roots.includes(realNm)) roots.push(realNm);
          }
        } catch {
          /* Ignore junction resolution errors */
        }
        return roots;
      })(),
    },
    watch: {
      ignored: ['**/tests/**', '**/.wrangler/**', '**/dist/**'],
    },
  },
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: { main: path.resolve('index.html'), christmas: path.resolve('christmas/index.html') },
          output: {
            manualChunks(id) {
              const norm = id.replaceAll('\\', '/');
              if (!norm.includes('/node_modules/')) return undefined;
              if (norm.includes('/react/') || norm.includes('/react-dom/') || norm.includes('/scheduler/')) {
                return 'vendor-react';
              }
              if (norm.includes('/ogl/')) return 'vendor-ogl';
              if (norm.includes('/maplibre-gl/')) return 'vendor-maplibre';
              if (norm.includes('/astronomy-engine/')) return 'vendor-astronomy';
              if (norm.includes('/exifr/')) return 'vendor-exifr';
              if (norm.includes('/lucide-react/')) return 'vendor-icons';
              return undefined;
            },
          },
        },
      },
    },
  },
});
