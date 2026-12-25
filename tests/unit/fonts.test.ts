import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const FONTS_DIR = path.join(ROOT, 'public', 'fonts');

function readFirstFourBytes(filePath: string): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

describe('self-hosted WOFF2 font assets', () => {
  it('stores genuine wOF2 binaries in public/fonts/ with OFL.txt and no raw TTF/OTF/WOFF', () => {
    expect(fs.existsSync(path.join(FONTS_DIR, 'OFL.txt'))).toBe(true);
    expect(fs.existsSync(path.join(FONTS_DIR, 'fonts.css'))).toBe(true);

    const entries = fs.readdirSync(FONTS_DIR);
    expect(entries.filter((f) => /\.(ttf|otf|woff)$/i.test(f))).toEqual([]);

    const woff2Files = entries.filter((f) => f.endsWith('.woff2')).sort();
    const core = woff2Files.filter((name) => name.includes('-core.'));
    expect(core.map((name) => name.split('.')[0])).toEqual(
      ['sans', 'serif'].flatMap((family) => [400, 500, 600].map((weight) => 'noto-' + family + '-sc-' + weight + '-core')),
    );
    expect(woff2Files.some((name) => name.includes('-ext-'))).toBe(true);

    for (const file of woff2Files) {
      const digest = createHash('sha256').update(fs.readFileSync(path.join(FONTS_DIR, file))).digest('hex');
      expect(file.endsWith('.' + digest.slice(0, 8) + '.woff2'), file).toBe(true);
      const magic = readFirstFourBytes(path.join(FONTS_DIR, file));
      expect(magic.toString('ascii'), `${file} must start with wOF2`).toBe('wOF2');
    }
  });

  it('covers common interface text in each core slice and leaves rare Han glyphs in extensions', () => {
    const css = fs.readFileSync(path.join(FONTS_DIR, 'fonts.css'), 'utf8');
    for (const family of ['sans', 'serif']) {
      for (const weight of [400, 500, 600]) {
        const prefix = '/fonts/noto-' + family + '-sc-' + weight + '-';
        const faces = css.split('@font-face').filter((face) => face.includes(prefix));
        const ranges = faces.map((face) => ({
          core: face.includes(prefix + 'core.'),
          points: [...face.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/g)].map(([, a, b]) => [
            parseInt(a, 16), parseInt(b ?? a, 16),
          ]),
        }));
        for (const char of '旅途手记首页导航观星台影像工具密匣游乐场视频还原龘') {
          const cp = char.charCodeAt(0);
          const matches = ranges.filter(({ points }) => points.some(([a, b]) => a <= cp && cp <= b));
          expect(matches.map(({ core }) => core), prefix + char).toEqual([char !== '龘']);
        }
      }
    }
  });

  it('keeps fonts.css, index.html preloads, and tokens.css free of external URLs and Microsoft YaHei', () => {
    const fontsCss = fs.readFileSync(path.join(FONTS_DIR, 'fonts.css'), 'utf-8');
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf-8');
    const tokensCss = fs.readFileSync(
      path.join(ROOT, 'src', 'client', 'styles', 'tokens.css'),
      'utf-8',
    );

    expect(fontsCss).not.toMatch(/https?:\/\/|url\(\s*['"]?\/\//i);
    for (const content of [fontsCss, indexHtml, tokensCss]) {
      expect(content).not.toMatch(/Microsoft YaHei|微软雅黑|SimSun/i);
    }

    const cssUrls = [...fontsCss.matchAll(/url\('\/fonts\/([^']+)'\)\s+format\('woff2'\)/g)].map(
      (m) => m[1],
    );
    const woff2Files = fs
      .readdirSync(FONTS_DIR)
      .filter((f) => f.endsWith('.woff2'))
      .sort();
    expect(cssUrls.sort()).toEqual(woff2Files);

    const preloadHrefs = [
      ...indexHtml.matchAll(
        /<link\s+rel="preload"\s+as="font"\s+type="font\/woff2"[^>]*href="\/fonts\/([^"]+)"/g,
      ),
    ].map((m) => m[1]);
    expect(preloadHrefs.map((name) => name.split('.')[0])).toEqual([
      'inter-400', 'inter-500', 'home/noto-sans-sc-400', 'home/noto-sans-sc-500',
    ]);
    expect(indexHtml).not.toContain('\r');
    const inline = indexHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
    expect(createHash('sha256').update(inline).digest('base64')).toBe('Wu8yh8Y+JyrAH3BeQPQ7nVKhV7x191dMIG8H9wYsE+4=');
    const homeCss = fs.readFileSync(path.join(ROOT, 'src/client/styles/home-fonts.css'), 'utf8');
    for (const href of preloadHrefs) {
      if (!href.startsWith('home/')) expect(woff2Files).toContain(href);
      else expect(homeCss).toContain('/fonts/' + href);
    }
    let bytes = 0;
    for (const file of fs.readdirSync(path.join(FONTS_DIR, 'home'))) {
      const data = fs.readFileSync(path.join(FONTS_DIR, 'home', file));
      expect(data.subarray(0, 4).toString('ascii')).toBe('wOF2');
      expect(file.endsWith('.' + createHash('sha256').update(data).digest('hex').slice(0, 8) + '.woff2')).toBe(true);
      expect(homeCss).toContain('/fonts/home/' + file);
      bytes += data.length;
    }
    expect(bytes).toBeLessThan(280_000);
  });
});
