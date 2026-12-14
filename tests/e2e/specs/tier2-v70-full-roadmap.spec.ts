import { existsSync } from 'node:fs';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { createSyntheticExifJpeg } from '../fixtures/exif-jpeg';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const integrated = existsSync('src/server/routes/trips.ts');

test('[F3.1] 外拍计划离线重载、地形遮挡与默认脱敏导出', async ({ page, context }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.goto('/toolkit?tool=twilight');
  const panel = page.getByRole('region', { name: '外拍计划' });
  await expect(panel).toBeVisible();
  const paths = await page.evaluate(async () => {
    await Promise.all(['/api/account/me', '/__setup', '/api/media/private/preview'].map((p) => fetch(p)));
    const keys = (await caches.keys()).filter((k) => k.startsWith('lvtushouji-shell-'));
    const requests = await Promise.all(keys.map(async (k) => (await caches.open(k)).keys()));
    return requests.flat().map((req) => new URL(req.url).pathname);
  });
  expect(paths).toContain('/');
  expect(paths.filter((p) => !/^\/(?:$|assets\/|fonts\/|cosmos\/planets\/|manifest\.webmanifest$)/.test(p))).toEqual([]);
  await context.setOffline(true);
  await page.reload();
  await expect(panel).toBeVisible();
  await page.getByRole('combobox', { name: '画幅' }).selectOption('apsc');
  await page.getByLabel('焦距 mm', { exact: true }).fill('35');
  await panel.locator('summary').click();
  await expect(panel.locator('details input')).toHaveCount(16);
  await page.locator('details input').first().fill('5');
  await page.locator('details input').first().blur();
  await expect(panel.locator('summary')).toContainText('已标记 1 处');
  await expect(page.getByLabel('分享时隐藏精确坐标')).toBeChecked();
  for (const kind of ['png', 'ics']) {
    const file = page.waitForEvent('download');
    await panel.getByRole('button', { name: kind === 'png' ? /PNG/ : /\.ics/ }).click();
    const bytes = await readFile(await (await file).path());
    if (kind === 'png') expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    else {
      expect(bytes.toString()).toContain('BEGIN:VEVENT');
      expect(bytes.toString()).not.toMatch(/^GEO[:;]/im);
    }
  }
});

test('[F1.1] 天王星天象、观星跳转和默认静音电台', async ({ page }) => {
  await page.goto('/explore/uranus');
  await expect(page.getByRole('region', { name: '天象日历' })).toBeVisible();
  await expect(page.getByRole('button', { name: '播放电台' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('link', { name: '观星台', exact: true }).first()).toHaveAttribute('href', /^\/observatory/);
  await page.getByRole('link', { name: '外拍计划', exact: true }).first().click();
  await expect(page.getByRole('region', { name: '外拍计划' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('tool')).toBe('twilight');
});

test('[F2.1] 禁用 WebGL 后的太阳系与合流后的星球、胶囊、原比例展馆', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, type: string, ...args: unknown[]) {
        return type.includes('webgl') ? null : Reflect.apply(original, this, [type, ...args]);
      },
    });
  });
  await page.goto('/');
  const uranus = page.locator('svg').getByRole('button', { name: /天王星/ });
  await expect(uranus).toBeVisible();
  await uranus.press('Enter');
  await expect(page).toHaveURL(/explore\/uranus/);
  if (!integrated) return;

  await page.route('**/api/universe/public/demo', (route) => route.fulfill({ json: {
    planet: { displayName: '青岚', slug: 'demo', seed: 12, theme: { baseColor: '#759356', oceanColor: '#123456', hasRings: false } },
    exhibits: ['旅途', '隐藏地标'].map((label, i) => ({ id: String(i), label, sourceKind: 'media', available: !i, planetLat: 21, planetLon: 30 })),
    capsules: [{ id: 'c', title: '信封', status: 'sealed', unlockAt: Date.now(), bodyText: '封存正文' }],
    guestbook: [], viewerRole: 'visitor',
  } }));
  await page.goto('/u/demo');
  const planet = page.getByRole('region', { name: '静态星球索引' });
  await expect(planet.locator('svg').first()).toBeVisible();
  await expect(planet).not.toContainText('隐藏地标');
  await planet.getByRole('button', { name: /旅途/ }).press('Enter');
  await expect(page.getByRole('heading', { name: '旅途', exact: true })).toBeVisible();
  await planet.getByRole('button', { name: /信封/ }).press('Enter');
  await expect(page.getByRole('dialog', { name: '信封' })).toBeVisible();
  await expect(page.getByRole('dialog')).not.toContainText('封存正文');
  await page.route('**/api/exhibitions/public/demo', (route) => route.fulfill({ json: {
    exhibition: { id: 'g', title: '四季', items: [{ mediaId: 'm', title: '湖畔', available: true,
      previewUrl: '/demo/lake.webp', showLocation: false, locationLabel: '私密位置' }] },
  } }));
  await page.goto('/exhibition/demo');
  const gallery = page.getByRole('region', { name: '展馆原比例影集网格' });
  await expect(gallery.getByRole('img', { name: '湖畔' })).toBeVisible();
  await expect(gallery).not.toContainText('私密位置');
});

test('[F4.1] 高刷诊断条保持节点、DPR 恢复及触控失焦释放', async ({ page }) => {
  await page.route('**/__v70_fixture', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/__v70_fixture');
  for (const file of ['perf-diag', 'touch-hud']) {
    await page.addScriptTag({ path: 'public/sandstorm/js/' + file + '.js' });
  }
  const state = await page.evaluate(() => {
    const { PerfDiag: diag, TouchHud: hud } = window as Window & typeof globalThis & {
      PerfDiag: {
        init(): void;
        setVisible(value: boolean): void;
        setDynamicDprEnabled(value: boolean): void;
        recordFrame(dt: number, renderer: object): void;
        recordNet(ms: number, loss: number): void;
        getSnapshot(): Record<string, number>;
      };
      TouchHud: {
        init(handlers: { onAction: (key: string, down: boolean) => void }): void;
        setVisible(value: boolean): void;
      };
    };
    let ratio = 2;
    const renderer = { getPixelRatio: () => ratio, setPixelRatio: (value: number) => { ratio = value; } };
    diag.init();
    diag.setVisible(true);
    diag.setDynamicDprEnabled(true);
    diag.recordNet(43, 2);
    const first = document.querySelector('#perf-diag')?.firstElementChild;
    for (let n = 0; n < 450; n++) diag.recordFrame(33, renderer);
    const stats = diag.getSnapshot();
    const same = !!first && first === document.querySelector('#perf-diag')?.firstElementChild;
    diag.setDynamicDprEnabled(false);
    hud.init({ onAction: (key, down) => { document.title = key + String(down); } });
    hud.setVisible(true);
    return { stats, same, ratio };
  });
  expect(state).toMatchObject({ same: true, ratio: 2, stats: { dprScale: 0.65, p95FrameMs: 33, rttMs: 43, lossPct: 2 } });
  const control = page.locator('#touch-hud [data-action="jump"]');
  await control.hover();
  await page.mouse.down();
  await expect(page).toHaveTitle('jumptrue');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page).toHaveTitle('jumpfalse');
  await page.mouse.up();
});

test('[F2.1] 主题切换与合流后的年度网页撤回、短片解码', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('/');
  const theme = page.getByRole('combobox', { name: '星空主题' });
  await theme.selectOption('meteor');
  await expect(theme).toHaveValue('meteor');
  await theme.selectOption('nebula');
  await expect(theme).toHaveValue('nebula');
  if (!integrated) return;
  await page.route('**/api/**', (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/library') return route.fulfill({ json: {
      journeys: [{ id: 'trip', title: '海岸线', subtitle: '流云', startDate: '2026-04-15',
        stops: [{ name: '港湾', lat: 24, lng: 121 }, { name: '灯塔', lat: 25, lng: 122 }] }],
      media: [],
    } });
    if (path === '/api/yearbooks') return route.fulfill({ json: req.method() === 'GET'
      ? { yearbooks: [] } : { yearbook: { ...req.postDataJSON(), id: 'book' }, shareToken: 'share' } });
    if (path === '/api/yearbooks/book/revoke') return route.fulfill({ json: { revokedAt: new Date().toISOString() } });
    return route.fulfill({ json: { csrfToken: 'test' } });
  });
  // Exercise the real MediaRecorder path on mobile, WebCodecs where supported on desktop.
  if (test.info().project.name.startsWith('mobile')) {
    await page.addInitScript(() => Object.defineProperty(window, 'VideoEncoder', { value: undefined, configurable: true }));
  }
  await page.goto('/yearbook');
  await page.getByLabel('回忆标题').fill('环岛');
  await page.getByRole('button', { name: '海岸线' }).click();
  await page.getByLabel('字幕').fill('向北');
  await page.getByLabel('访问范围').selectOption('public');
  await page.getByRole('button', { name: '保存并分享' }).click();
  await expect(page.getByLabel('分享链接')).toHaveValue(/\/yearbook\/share$/);
  await page.getByRole('button', { name: '导出短片' }).click();
  await expect(page.getByRole('dialog')).toContainText('已下载的副本无法远程撤回');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '确认导出' }).click();
  const video = await readFile(await (await download).path());
  const size = await page.evaluate(async (base64) => {
    const file = new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]);
    const el = document.createElement('video');
    el.muted = true;
    el.src = URL.createObjectURL(file);
    try {
      await el.play();
      return [el.videoWidth, el.videoHeight];
    } finally { el.pause(); URL.revokeObjectURL(el.src); }
  }, video.toString('base64'));
  expect(size).toEqual([1280, 720]);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '撤回网页' }).click();
  await expect(page.getByLabel('分享链接')).toHaveCount(0);
  await expect(page.getByLabel('字幕')).toHaveValue('向北');
  await expect(page.getByLabel('回忆标题')).toBeEditable();
  // Losing encoder access after opening the dialog must leave unsaved edits intact.
  await page.getByLabel('字幕').fill('编辑中的字幕');
  await page.getByRole('button', { name: '导出短片' }).click();
  await page.evaluate(() => {
    for (const name of ['VideoEncoder', 'MediaRecorder']) {
      Object.defineProperty(window, name, { value: undefined, configurable: true });
    }
  });
  await page.getByRole('button', { name: '确认导出' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '当前草稿已保留' })).toBeVisible();
  await expect(page.getByLabel('字幕')).toHaveValue('编辑中的字幕');
});

// Track A supplies these routes on integration. Always target an ephemeral local Worker,
// never the configured browser baseURL, a persisted D1/R2 store or a deployed service.
test('[F2.1] V7 三身份隔离及合流后的选片、配额、冲突、撤权与周赛校验', async ({ playwright }) => {
  const { build } = await import('esbuild');
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const worker = await build({
    entryPoints: ['src/server/index.ts'], bundle: true, write: false, format: 'esm',
    target: 'es2022', conditions: ['workerd', 'worker'], external: ['node:*', 'cloudflare:*'],
  });
  const secret = randomBytes(32).toString('hex');
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, modules: true, script: worker.outputFiles[0]!.text,
    compatibilityDate: '2026-11-20', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], r2Buckets: ['MEDIA'], bindings: { SESSION_SECRET: secret, SETUP_TOKEN: secret },
    durableObjects: { ARENA_ROOM: { className: 'ArenaRoomDO', useSQLite: true } },
  }));
  const clients: APIRequestContext[] = [];
  try {
    const baseURL = (await mf.ready).origin;
    const db = await mf.getD1Database('DB');
    async function client(headers: Record<string, string>) {
      const api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL, ...headers } });
      clients.push(api);
      return api;
    }
    async function json(request: Promise<APIResponse>, status = 200) {
      const res = await request;
      expect(res.status(), res.url() + ' ' + await res.text()).toBe(status);
      return res.json();
    }
    async function member(name: string) {
      const token = randomBytes(32).toString('hex');
      const now = Date.now(), uid = 'u_' + name, sid = 'sess_' + name;
      await db.batch([
        db.prepare("INSERT INTO users (id, username, username_lower, display_name, avatar_preset, role, status, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, 'orbit', 'user', 'active', '{}', ?, ?)")
          .bind(uid, name, name, name, now, now),
        db.prepare("INSERT INTO user_sessions (id, user_id, token_hash, visitor_id, auth_method, address, device, created_at, last_seen, expires_at) VALUES (?, ?, ?, 'test-visitor', 'password', '127.0.0.1', '{}', ?, ?, ?)")
          .bind(sid, uid, createHash('sha256').update(token).digest('hex'), now, now, now + 3600000),
      ]);
      return client({ cookie: 'travel_user_session=' + token, 'x-travel-csrf': createHmac('sha256', secret).update('csrf:' + sid).digest('hex') });
    }
    const guest = await client({ 'x-guest-session-id': 'gs_guest_alpha_001' });
    const other = await client({ 'x-guest-session-id': 'gs_guest_beta_0002' });
    expect((await json(guest.get('/api/account/me'))).authenticated).toBe(false);
    const owner = await member('alice'), editor = await member('bob'), friend = await member('charlie');
    for (const [api, name] of [[owner, 'alice'], [editor, 'bob'], [friend, 'charlie']] as const) {
      expect(await json(api.get('/api/account/me'))).toMatchObject({ authenticated: true, isAdmin: false, user: { username: name } });
    }
    // Only the merged Worker has trips, selection, quota, exhibitions and weekly routes.
    if (!integrated) {
      test.info().annotations.push({ type: 'Track B', description: 'Track A 尚未合流，仅验证身份隔离' });
      return;
    }
    const now = new Date().toISOString();
    await db.batch([
      db.prepare("INSERT INTO user_relationships (user_a, user_b, requester_id, status, created_at, updated_at) VALUES ('u_alice', 'u_charlie', 'u_alice', 'accepted', ?, ?)").bind(now, now),
      db.prepare("INSERT INTO user_quota_overrides (user_id, max_net_bytes, max_monthly_upload_bytes, max_monthly_api, updated_at) VALUES ('u_bob', 10, 10, 5000, ?)").bind(now),
    ]);
    const multipart = { files: { name: 'lake.jpg', mimeType: 'image/jpeg', buffer: createSyntheticExifJpeg() } };
    await json(editor.post('/api/media', { multipart }), 507);
    const mediaId = (await json(owner.post('/api/media', { multipart }), 201)).media[0].id;
    const preview = '/api/files/' + mediaId + '?variant=preview';
    const trip = '/api/journeys/j_collab';
    await json(owner.post('/api/journeys', { data: {
      id: 'j_collab', title: '新疆伊犁', startDate: '2026-09-01', endDate: '2026-09-04', visibility: 'private', coverId: mediaId,
      stops: [{ id: 'st_1', name: '湖畔', region: '新疆', lat: 44.6, lng: 81.18, date: '2026-09-01', mediaIds: [mediaId] }],
    } }));
    await test.step('限定选片只授予预览权限，客人间隔离选择', async () => {
      const album = await json(owner.post('/api/selection/albums', { data: {
        title: '湖畔选片', mediaIds: [mediaId], maxPicks: 1, expiresInDays: 7,
      } }), 201);
      const url = '/api/selection/public/' + album.token;
      const visible = await json(guest.get(url));
      expect(visible.media).toHaveLength(1);
      expect(JSON.stringify(visible)).not.toMatch(/"(lat|lng)"/);
      expect((await guest.get(visible.media[0].preview)).status()).toBe(200);
      expect((await guest.get('/api/files/' + mediaId + '?variant=original&album=' + album.token)).status()).toBe(404);
      const picks = [{ mediaId, status: 'pick', note: '湖光' }];
      expect((await json(guest.put(url + '/picks', { data: { guestName: '访客甲', picks } }))).myPicks).toMatchObject(picks);
      expect((await json(other.get(url))).myPicks).toEqual([]);
    });
    await test.step('好友无权访问，协作者发生冲突并撤权后立即失去权限', async () => {
      await json(owner.post(trip + '/members', { data: { username: 'bob', role: 'collaborator' } }), 201);
      expect((await friend.get(trip)).status()).toBe(404);
      expect((await friend.get(preview)).status()).toBe(404);
      expect((await editor.get(preview)).status()).toBe(200);
      await json(owner.patch(trip, { data: { subtitle: '日出', baseVersion: 1 } }));
      const stale = await json(editor.patch(trip, { data: { subtitle: '日落', baseVersion: 1 } }), 409);
      expect(stale.conflict).toMatchObject({ localPayload: { subtitle: '日落' }, remotePayload: { subtitle: '日出' } });
      await json(owner.delete(trip + '/members/u_bob'));
      expect((await editor.get(trip)).status()).toBe(404);
      expect((await editor.get(preview)).status()).toBe(404);
    });
    await test.step('来源旅行转私密后展馆逐件过滤，撤回后链接失效', async () => {
      await json(owner.patch(trip, { data: { visibility: 'public', baseVersion: 2 } }));
      const show = await json(owner.post('/api/exhibitions', { data: {
        title: '湖光', themePreset: 'cosmos', visibility: 'public',
        items: [{ mediaId, dominantHex: '#1e3a5f', wallIndex: 0, story: '银河', showLocation: false }],
      } }), 201);
      const link = '/api/exhibitions/public/' + show.shareToken;
      expect((await json(guest.get(link))).exhibition.items).toMatchObject([{ mediaId }]);
      await json(owner.patch(trip, { data: { visibility: 'private', baseVersion: 3 } }));
      expect((await json(guest.get(link))).exhibition.items).toEqual([]);
      await json(owner.post('/api/exhibitions/' + show.exhibition.id + '/revoke'));
      expect((await guest.get(link)).status()).toBe(410);
    });
    await test.step('周赛拒绝跨账号提交及不符合服务器用时的成绩', async () => {
      const weekly = '/api/sandstorm/weekly/';
      const count = (await json(owner.get(weekly + 'current'))).event.rules.expectedCheckpoints;
      const { runToken } = await json(owner.post(weekly + 'start', { data: {} }), 201);
      const splitsMs = Array.from({ length: count }, (_, i) => Math.floor((i + 1) * 24000 / count));
      const data = { runToken, reportedTimeMs: 24000, splitsMs, checkpointsUsed: count, peakSpeed: 420 };
      await json(editor.post(weekly + 'submit', { data }), 403);
      await json(owner.post(weekly + 'submit', { data }), 400);
    });
  } finally {
    await Promise.all(clients.map(api => api.dispose()));
    await mf.dispose();
  }
});
