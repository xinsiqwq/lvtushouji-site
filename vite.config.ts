import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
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
    closeBundle() {
      const envName = (this as { environment?: { name?: string; config?: { build?: { outDir?: string } } } })
        .environment?.name;
      if (envName && envName !== 'client') return;
      const outDir =
        (this as { environment?: { config?: { build?: { outDir?: string } } } }).environment?.config
          ?.build?.outDir || path.resolve('dist/client');
      const sandstormDir = path.resolve(outDir, 'sandstorm');
      const htmlPath = path.join(sandstormDir, 'index.html');
      if (!fs.existsSync(htmlPath)) return;

      const html = fs.readFileSync(htmlPath, 'utf8');
      const scriptMatches = [...html.matchAll(/<script\s+src="([^"]+)"><\/script>/g)];
      const libSrcs = scriptMatches.map((m) => m[1]!).filter((s) => s.startsWith('lib/'));
      const appSrcs = scriptMatches.map((m) => m[1]!).filter((s) => s.startsWith('js/'));
      if (!libSrcs.length || !appSrcs.length) return;

      const libCode = libSrcs
        .map((rel) => fs.readFileSync(path.join(sandstormDir, rel), 'utf8'))
        .join('\n;\n');
      const appCode =
        "'use strict';\n" +
        appSrcs
          .map((rel) => {
            const raw = fs.readFileSync(path.join(sandstormDir, rel), 'utf8');
            return `/* --- ${rel} --- */\n` + raw.replace(/^\s*['"]use strict['"];?\s*/m, '');
          })
          .join('\n;\n');

      const libHash = crypto.createHash('sha256').update(libCode).digest('hex').slice(0, 8);
      const appHash = crypto.createHash('sha256').update(appCode).digest('hex').slice(0, 8);
      const libFile = `bundle-lib.${libHash}.js`;
      const appFile = `bundle-app.${appHash}.js`;

      fs.writeFileSync(path.join(sandstormDir, libFile), libCode, 'utf8');
      fs.writeFileSync(path.join(sandstormDir, appFile), appCode, 'utf8');

      // Replace the 27 sequential <script> tags with 2 content-hashed immutable bundles
      const firstScriptIdx = html.indexOf(`<script src="${libSrcs[0]}"></script>`);
      const lastScriptTag = `<script src="${appSrcs[appSrcs.length - 1]}"></script>`;
      const lastScriptIdx = html.lastIndexOf(lastScriptTag);
      if (firstScriptIdx === -1 || lastScriptIdx === -1) return;

      const nextHtml =
        html.slice(0, firstScriptIdx) +
        `<script src="${libFile}"></script>\n<script src="${appFile}"></script>` +
        html.slice(lastScriptIdx + lastScriptTag.length);
      fs.writeFileSync(htmlPath, nextHtml, 'utf8');
    },
  };
}

function fontCacheHeadersPlugin(): Plugin {
  return {
    name: 'font-cache-headers',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname.startsWith('/fonts/')) {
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
