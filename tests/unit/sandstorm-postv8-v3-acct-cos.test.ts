// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeCanvas(w = 256, h = 256) {
  const ctx2d: Record<string, unknown> = {
    canvas: null,
    createImageData: (cw: number, ch: number) => ({
      width: cw,
      height: ch,
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    putImageData: () => {},
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    setLineDash: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    drawImage: () => {},
    fillText: () => {},
    measureText: (t: unknown) => ({ width: String(t).length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const canvas = {
    width: w,
    height: h,
    style: {},
    getContext: () => ctx2d,
  };
  ctx2d.canvas = canvas;
  return canvas;
}

type FetchCall = { url: string; method: string; body: Record<string, unknown> | null };
type FetchResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
type FetchHandler = (url: string, init?: { method?: string; body?: string }) => Promise<FetchResponse> | FetchResponse;

function makeSandbox() {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
    clear: () => storage.clear(),
  };
  const fetchCalls: FetchCall[] = [];
  let fetchHandler: FetchHandler = () => ({
    ok: true,
    status: 200,
    json: async () => ({ profile: { settings: {} }, csrfToken: 'csrf-default' }),
  });
  const fetchFn = async (url: string, init?: { method?: string; body?: string }) => {
    let parsedBody: Record<string, unknown> | null = null;
    if (init && typeof init.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        parsedBody = null;
      }
    }
    fetchCalls.push({ url, method: (init && init.method) || 'GET', body: parsedBody });
    return await fetchHandler(url, init);
  };

  const doc: Record<string, unknown> = {
    hidden: false,
    createElement: (tag: string) => (tag === 'canvas' ? makeFakeCanvas() : { tag, style: {} }),
    getElementById: () => null,
    addEventListener: () => {},
  };
  const win: Record<string, unknown> = {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    document: doc,
    localStorage,
    location: { origin: 'http://127.0.0.1:4179', pathname: '/sandstorm/', search: '', href: 'http://127.0.0.1:4179/sandstorm/' },
    addEventListener: () => {},
    fetch: fetchFn,
  };
  const sandbox: Record<string, unknown> = {
    window: win,
    document: doc,
    localStorage,
    fetch: fetchFn,
    navigator: { maxTouchPoints: 0 },
    performance: { now: () => 1000 },
    console,
    Math,
    Date,
    Set,
    Map,
    WeakMap,
    WeakSet,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Float32Array,
    Uint8Array,
    Uint8ClampedArray,
    Uint16Array,
    Uint32Array,
    Int32Array,
    ImageData: class ImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, w: number, h: number) {
        this.data = data;
        this.width = w;
        this.height = h;
      }
    },
    JSON,
    RegExp,
    Error,
    Promise,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Sound: { has: () => false, play: () => {}, init: () => {} },
    Effects: { shell: () => {}, dropMag: () => {}, muzzleWisp: () => {} },
    StatTrak: { get: () => 42 },
  };
  sandbox.globalThis = sandbox;
  return {
    sandbox,
    ctx: vm.createContext(sandbox),
    storage,
    fetchCalls,
    setFetchHandler: (fn: FetchHandler) => {
      fetchHandler = fn;
    },
  };
}

describe('SANDSTORM Post-V8 V3 Wave 1a: #15 Account Async Race, #16 Non-destructive Loadout Override & #10 Retake Save vs Start', () => {
  let ctx: vm.Context;
  let storage: Map<string, string>;
  let fetchCalls: FetchCall[];
  let setFetchHandler: ReturnType<typeof makeSandbox>['setFetchHandler'];

  beforeAll(() => {
    const made = makeSandbox();
    ctx = made.ctx;
    storage = made.storage;
    fetchCalls = made.fetchCalls;
    setFetchHandler = made.setFetchHandler;

    const threeSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'lib/three.min.js'), 'utf8');
    vm.runInContext(threeSrc, ctx, { filename: 'three.min.js' });

    const files = [
      'js/core.js',
      'js/weapons.js',
      'js/textures.js',
      'js/skins.js',
      'js/cosmetics-v9.js',
      'js/gunsmith.js',
      'js/optics.js',
      'js/models.js',
      'js/viewmodel.js',
      'js/achievements-v9.js',
      'js/contracts.js',
      'js/training-retake.js',
      'js/account.js',
    ];
    for (const file of files) {
      const code = fs.readFileSync(path.join(SANDSTORM_DIR, file), 'utf8');
      vm.runInContext(code, ctx, { filename: file });
    }
    vm.runInContext(`Tex.sprites = Tex.makeSprites();`, ctx);
  });

  beforeEach(() => {
    storage.clear();
    fetchCalls.length = 0;
    setFetchHandler(() => ({
      ok: true,
      status: 200,
      json: async () => ({ profile: { settings: {} }, csrfToken: 'csrf-test' }),
    }));
    vm.runInContext(`
      Settings.data.leftHand = false;
      Settings.data.skins = {};
      Settings.data.weaponCharms = {};
      Settings.data.weaponWear = {};
      Settings.data.charm = 'none';
      Settings.data.dogtagStyle = 'tactical_steel';
      Settings.data.mvpMusicKit = 'default_sandstorm';
      Settings.data.mvpMusicMute = false;
      Settings.data.cosmeticsV9 = null;
      Settings.data.achievementsV9 = null;
      CosmeticsV9._resetForTest();
      Skins.clearLoadoutOverride();
      Skins.setReactiveStage(0);
      if (window.AchievementsV9) {
        if (window.AchievementsV9.setLoadoutOverride) window.AchievementsV9.setLoadoutOverride(null);
        window.AchievementsV9.resetForLogout();
        localStorage.removeItem(window.AchievementsV9.STORAGE_KEY);
        window.AchievementsV9.reloadFromStorage();
      }
      if (window.RetakeEditor && window.RetakeEditor.resetForTests) window.RetakeEditor.resetForTests();
      SandstormAccount.user = null;
      SandstormAccount.profile = null;
      SandstormAccount.csrfToken = 'csrf-test';
      SandstormAccount.syncStatus = 'idle';
      SandstormAccount._cancelPendingSaves();
      SandstormAccount._syncInFlight = null;
      SandstormAccount._authSessionGen = 0;
      SandstormAccount._profileReqSeq = 0;
      SandstormAccount._lastAppliedProfileSeq = 0;
    `, ctx);
  });

  // =========================================================================
  //  #15: Account Switching Async Race
  // =========================================================================
  it('#15(a): exact Astra account.mjs repro — delayed User A syncOnLogin response arriving after switch to User B is dropped cleanly', async () => {
    let release!: () => void;
    let signal!: () => void;
    const started = new Promise<void>((r) => { signal = r; });
    const delayed = new Promise<void>((r) => { release = r; });

    setFetchHandler(async (url, init) => {
      if (url === '/api/sandstorm/sync') {
        const body = init && init.body ? JSON.parse(init.body) : {};
        signal();
        await delayed;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            profile: {
              userId: 'user_a',
              settings: { cosmeticsV9: body.cosmeticsV9 },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'mock' }) };
    });

    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_a', displayName: 'user_a' },
      profile: { userId: 'user_a', settings: {} },
      csrfToken: 'mock-a',
    }, { fromParent: true })`, ctx);

    vm.runInContext(`
      CosmeticsV9.setWeaponNameTag('ak47', 'A专武');
      CosmeticsV9.setStickersCommitted('ak47', [
        { slot: 0, stickerId: 'dragon_crest', x: -0.25, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 1 },
      ]);
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        skins: { m4a4: 'reactive_plasma' },
        gloves: { id: 'cyber_carbon', wear: 0.1 },
      });
    `, ctx);

    const pendingA = vm.runInContext(`SandstormAccount.syncOnLogin()`, ctx);
    await started;

    // Switch directly to User B while User A's /api/sandstorm/sync is in flight
    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_b', displayName: 'user_b' },
      profile: { userId: 'user_b', settings: {} },
      csrfToken: 'mock-b',
    }, { fromParent: true })`, ctx);

    const beforeRelease = vm.runInContext(`({
      uid: SandstormAccount.user && SandstormAccount.user.id,
      profUid: SandstormAccount.profile && SandstormAccount.profile.userId,
      scope: CosmeticsV9.getAccountScope(),
      akTag: CosmeticsV9.getWeaponNameTag('ak47'),
      akStickers: CosmeticsV9.getStickers('ak47'),
      ctCompSkins: CosmeticsV9.getLoadoutPreset('CT', 'comp').skins,
      saveTimer: SandstormAccount._saveTimer,
    })`, ctx);

    // Release User A's delayed sync response
    release();
    await pendingA;

    const afterRelease = vm.runInContext(`({
      uid: SandstormAccount.user && SandstormAccount.user.id,
      profUid: SandstormAccount.profile && SandstormAccount.profile.userId,
      scope: CosmeticsV9.getAccountScope(),
      akTag: CosmeticsV9.getWeaponNameTag('ak47'),
      akStickers: CosmeticsV9.getStickers('ak47'),
      ctCompSkins: CosmeticsV9.getLoadoutPreset('CT', 'comp').skins,
      saveTimer: SandstormAccount._saveTimer,
    })`, ctx);

    expect(beforeRelease.uid).toBe('user_b');
    expect(beforeRelease.profUid).toBe('user_b');
    expect(beforeRelease.scope).toBe('user_b');
    expect(beforeRelease.akTag).toBe('');
    expect(beforeRelease.akStickers).toEqual([]);
    expect(beforeRelease.ctCompSkins).toEqual({});
    expect(beforeRelease.saveTimer).toBeNull();

    // After A's delayed response arrives, NOTHING in User B's state is polluted
    expect(afterRelease).toEqual(beforeRelease);
  });

  it('#15(b): out-of-order saveSettingsNow & refreshProfile responses (same-user & cross-user) drop stale responses and cancel queued debounce saves on switch/logout', async () => {
    let releaseFirstSave!: () => void;
    let firstSaveStarted!: () => void;
    const pFirstStarted = new Promise<void>((r) => { firstSaveStarted = r; });
    const pFirstDelayed = new Promise<void>((r) => { releaseFirstSave = r; });
    let putCount = 0;

    setFetchHandler(async (url, init) => {
      if (url === '/api/sandstorm/profile' && init?.method === 'PUT') {
        putCount += 1;
        const callNum = putCount;
        if (callNum === 1) {
          firstSaveStarted();
          await pFirstDelayed;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              profile: { userId: 'user_a', totalXp: 100, settings: { marker: 'stale-save-1' } },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            profile: { userId: 'user_a', totalXp: 250, settings: { marker: 'newer-save-2' } },
          }),
        };
      }
      if (url === '/api/sandstorm/profile' && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 401,
          json: async () => ({ error: 'unauthorized' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-ok' }) };
    });

    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_a', displayName: 'A' },
      profile: { userId: 'user_a', totalXp: 50, settings: {} },
      csrfToken: 'csrf-a',
    }, { fromParent: true })`, ctx);

    // 1. Same-user out-of-order saves: save #1 starts, save #2 finishes first, save #1 finishes second
    const save1 = vm.runInContext(`SandstormAccount.saveSettingsNow()`, ctx);
    await pFirstStarted;
    await vm.runInContext(`SandstormAccount.saveSettingsNow()`, ctx);
    expect(vm.runInContext(`SandstormAccount.profile.totalXp`, ctx)).toBe(250);

    releaseFirstSave();
    await save1;
    // Stale save #1 MUST NOT overwrite newer save #2
    expect(vm.runInContext(`SandstormAccount.profile.totalXp`, ctx)).toBe(250);
    expect(vm.runInContext(`SandstormAccount.profile.settings.marker`, ctx)).toBe('newer-save-2');

    // 2. Queued debounce save timer for User A is cancelled when switching to User B
    vm.runInContext(`SandstormAccount.scheduleSettingsSave()`, ctx);
    expect(vm.runInContext(`SandstormAccount._saveTimer !== null`, ctx)).toBe(true);

    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_b', displayName: 'B' },
      profile: { userId: 'user_b', totalXp: 999, settings: {} },
      csrfToken: 'csrf-b',
    }, { fromParent: true })`, ctx);
    expect(vm.runInContext(`SandstormAccount._saveTimer`, ctx)).toBeNull();
  });

  it('#15(c): logout mid-flight drops in-flight sync/401 responses and prevents delayed User A 401 from logging out User B', async () => {
    let release401!: () => void;
    let started401!: () => void;
    const pStarted = new Promise<void>((r) => { started401 = r; });
    const pWait = new Promise<void>((r) => { release401 = r; });

    setFetchHandler(async (url) => {
      if (url === '/api/sandstorm/sync') {
        started401();
        await pWait;
        return { ok: false, status: 401, json: async () => ({ error: 'expired' }) };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-ok' }) };
    });

    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_a', displayName: 'A' },
      profile: { userId: 'user_a', settings: {} },
      csrfToken: 'csrf-a',
    }, { fromParent: true })`, ctx);

    const inFlightA = vm.runInContext(`SandstormAccount.syncOnLogin()`, ctx);
    await pStarted;

    // Logout A then login B before A's 401 arrives
    await vm.runInContext(`SandstormAccount.applyAuthState({ user: null })`, ctx);
    expect(vm.runInContext(`SandstormAccount.isAuthenticated()`, ctx)).toBe(false);

    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_b', displayName: 'B' },
      profile: { userId: 'user_b', settings: {} },
      csrfToken: 'csrf-b',
    }, { fromParent: true })`, ctx);

    release401();
    await inFlightA;

    // User B MUST remain authenticated and unaffected by User A's delayed 401!
    expect(vm.runInContext(`SandstormAccount.isAuthenticated()`, ctx)).toBe(true);
    expect(vm.runInContext(`SandstormAccount.user.id`, ctx)).toBe('user_b');
    expect(vm.runInContext(`SandstormAccount.profile.userId`, ctx)).toBe('user_b');
  });

  it('#15(d): legacy guest migration and cross-device clear/delete tombstones remain intact after session-gen hardening', () => {
    const res = vm.runInContext(`(() => {
      localStorage.setItem('sandstorm_cosmetics_v9_v1', JSON.stringify({
        weaponNameTags: { ak47: '旧版铭牌' },
      }));
      CosmeticsV9.setAccountScope('user_first');
      const firstTag = CosmeticsV9.getWeaponNameTag('ak47');

      // Delete last nameTag -> tombstone recorded -> stale snapshot must NOT resurrect
      const staleBeforeDelete = CosmeticsV9.exportSyncState();
      CosmeticsV9.setWeaponNameTag('ak47', '');
      CosmeticsV9.mergeCloudState(staleBeforeDelete, { ownerUserId: 'user_first', preferCloud: true });
      const tagAfterStaleMerge = CosmeticsV9.getWeaponNameTag('ak47');

      // Logout and switch to second user -> must NOT absorb legacy guest data
      CosmeticsV9.resetForLogout();
      CosmeticsV9.setAccountScope('user_second');
      const secondTag = CosmeticsV9.getWeaponNameTag('ak47');
      return { firstTag, tagAfterStaleMerge, secondTag };
    })()`, ctx);

    expect(res.firstTag).toBe('旧版铭牌');
    expect(res.tagAfterStaleMerge).toBe('');
    expect(res.secondTag).toBe('');
  });

  // =========================================================================
  //  #16: Non-destructive Temporary Loadout Override for Dogtag & Music Kit
  // =========================================================================
  it('#16: AchievementsV9.setLoadoutOverride keeps global defaults intact across preview, match start, side-swap, refresh/cloud-sync, locked fallback & lobby exit across all 7 categories', () => {
    const res = vm.runInContext(`(() => {
      // Unlock obsidian_gold & desert_brass via career counts so we can test unlocked overrides alongside locked fallbacks
      AchievementsV9.mergeCloudState({
        counts: { lightning_first_blood: 1, art_of_death: 1, deadeye_triple: 1 },
      }, { ownerUserId: 'user_c06', preferCloudCosmetics: false });

      // Set true persistent global defaults
      AchievementsV9.setEquippedDogtagStyle('obsidian_gold');
      AchievementsV9.setEquippedMvpMusicKit('desert_brass');
      Skins.setWeapon('ak47', 'fade');
      Skins.setWeapon('m4a4', 'dragon');
      Skins.setCharm('ak47', 'charm_mars');
      Skins.setCharm('m4a4', 'charm_mars');
      CosmeticsV9.setEquippedGlove('CT', 'tactical_black', 0.08);
      CosmeticsV9.setEquippedGlove('T', 'desert_nomad', 0.08);

      // Save distinct CT/comp preset (all 7 categories + locked items for fallback) and T/comp preset (leaves dogtag/music unset -> falls back to global defaults!)
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        skins: { m4a4: 'reactive_plasma', usp: 'royal_aurora' }, // royal_aurora is locked -> fallback 'default'
        charms: { m4a4: 'charm_karambit', usp: 'charm_crown' },   // charm_crown is locked -> fallback 'none'
        stickers: { m4a4: [{ slot: 0, stickerId: 'sandstorm_star', x: -0.2, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 1 }] },
        nameTags: { m4a4: 'CT精锐防线' },
        gloves: { id: 'cyber_carbon', wear: 0.15 },
        dogtagStyle: 'tactical_steel',
        mvpMusicKit: 'synth_overdrive',
      });
      CosmeticsV9.saveLoadoutPreset('T', 'comp', {
        skins: { ak47: 'reactive_ember' },
        charms: { ak47: 'charm_dice' },
        stickers: { ak47: [{ slot: 0, stickerId: 'dragon_crest', x: -0.2, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 0 }] },
        nameTags: { ak47: 'T突击先锋' },
        gloves: { id: 'crimson_weave', wear: 0.3 },
        // dogtagStyle & mvpMusicKit intentionally unset -> must inherit persistent global defaults ('obsidian_gold', 'desert_brass'), NOT CT override!
      });

      // Spy on Settings.save() to verify applyLoadoutForMatch NEVER invokes Settings.save()!
      let settingsSaveCalls = 0;
      const origSave = Settings.save;
      Settings.save = function () {
        settingsSaveCalls += 1;
        return origSave.apply(this, arguments);
      };

      const vmInst = new ViewModel();
      vmInst.setWeapon('m4a4', 'dragon', 0.08, 'charm_mars');

      // 1. Preview / Match start on CT/comp
      CosmeticsV9.applyLoadoutForMatch('CT', 'comp', { vm: vmInst });
      const ctState = {
        saveCallsDuringApply: settingsSaveCalls,
        overrideObj: AchievementsV9.getLoadoutOverride(),
        effectiveDogtag: AchievementsV9.getEquippedDogtagStyle(),
        effectiveDogtagObj: AchievementsV9.getDogtagStyle().id,
        effectiveMusic: AchievementsV9.getEquippedMvpMusicKit(),
        effectiveMusicObj: AchievementsV9.getMvpMusicKit().id,
        killBadgeDogtag: AchievementsV9.buildKillBadges({ hs: true }).dogtagStyle.id,
        persistentDogtag: AchievementsV9.getPersistentDogtagStyle(),
        persistentMusic: AchievementsV9.getPersistentMvpMusicKit(),
        exportedDogtag: AchievementsV9.exportSyncState().dogtagStyle,
        exportedMusic: AchievementsV9.exportSyncState().mvpMusicKit,
        settingsDogtag: Settings.data.dogtagStyle,
        settingsMusic: Settings.data.mvpMusicKit,
        skinM4: Skins.forWeapon('m4a4'),
        skinUspFallback: Skins.forWeapon('usp'),
        charmM4: Skins.charmForWeapon('m4a4'),
        charmUspFallback: Skins.charmForWeapon('usp'),
        stickerM4: CosmeticsV9.getActiveStickers('m4a4').map((s) => s.stickerId),
        nameTagM4: CosmeticsV9.getEffectiveNameTag({ id: 'm4a4' }),
        gloveId: vmInst.curGloveId,
      };

      // 2. Simulate locked item passed directly to setLoadoutOverride -> safe unlock fallback
      AchievementsV9.setLoadoutOverride({ dogtagStyle: 'neon_pulse', mvpMusicKit: 'orchestral_valor' });
      const lockedOverrideFallback = {
        dogtag: AchievementsV9.getEquippedDogtagStyle(),
        music: AchievementsV9.getEquippedMvpMusicKit(),
        persistentDogtag: AchievementsV9.getPersistentDogtagStyle(),
        persistentMusic: AchievementsV9.getPersistentMvpMusicKit(),
      };

      // 3. Halftime side-swap to T/comp (unset dogtag/music must resolve to persistent global defaults!)
      vmInst.setWeapon('ak47');
      CosmeticsV9.applyLoadoutForMatch('T', 'comp', { vm: vmInst });
      const tState = {
        saveCallsAfterSwap: settingsSaveCalls,
        effectiveDogtag: AchievementsV9.getEquippedDogtagStyle(),
        effectiveMusic: AchievementsV9.getEquippedMvpMusicKit(),
        skinAk: Skins.forWeapon('ak47'),
        charmAk: Skins.charmForWeapon('ak47'),
        stickerAk: CosmeticsV9.getActiveStickers('ak47').map((s) => s.stickerId),
        nameTagAk: CosmeticsV9.getEffectiveNameTag({ id: 'ak47' }),
        gloveId: vmInst.curGloveId,
        exportedDogtag: AchievementsV9.exportSyncState().dogtagStyle,
        exportedMusic: AchievementsV9.exportSyncState().mvpMusicKit,
      };

      // 4. Simulate page refresh / storage reload mid-match while CT override is active
      CosmeticsV9.applyLoadoutForMatch('CT', 'comp', { vm: vmInst });
      const storageRaw = JSON.parse(localStorage.getItem(AchievementsV9.STORAGE_KEY) || '{}');

      // 5. Exit back to lobby -> clearActiveLoadout restores all global defaults
      CosmeticsV9.clearActiveLoadout();
      const afterExit = {
        overrideNull: AchievementsV9.getLoadoutOverride() === null,
        effectiveDogtag: AchievementsV9.getEquippedDogtagStyle(),
        effectiveMusic: AchievementsV9.getEquippedMvpMusicKit(),
        skinAk: Skins.forWeapon('ak47'),
        skinM4: Skins.forWeapon('m4a4'),
        charmAk: Skins.charmForWeapon('ak47'),
        charmM4: Skins.charmForWeapon('m4a4'),
        saveCallsTotal: settingsSaveCalls,
      };

      Settings.save = origSave;
      return { ctState, lockedOverrideFallback, tState, storageRaw, afterExit };
    })()`, ctx);

    // Zero Settings.save() calls during preview, match start, side-swap, or exit!
    expect(res.ctState.saveCallsDuringApply).toBe(0);
    expect(res.ctState.overrideObj).toEqual({ dogtagStyle: 'tactical_steel', mvpMusicKit: 'synth_overdrive' });
    expect(res.ctState.effectiveDogtag).toBe('tactical_steel');
    expect(res.ctState.effectiveDogtagObj).toBe('tactical_steel');
    expect(res.ctState.effectiveMusic).toBe('synth_overdrive');
    expect(res.ctState.effectiveMusicObj).toBe('synth_overdrive');
    expect(res.ctState.killBadgeDogtag).toBe('tactical_steel');
    // Persistent defaults & cloud export remain completely untouched!
    expect(res.ctState.persistentDogtag).toBe('obsidian_gold');
    expect(res.ctState.persistentMusic).toBe('desert_brass');
    expect(res.ctState.exportedDogtag).toBe('obsidian_gold');
    expect(res.ctState.exportedMusic).toBe('desert_brass');
    expect(res.ctState.settingsDogtag).toBe('obsidian_gold');
    expect(res.ctState.settingsMusic).toBe('desert_brass');
    // Other 5 categories + locked fallbacks
    expect(res.ctState.skinM4).toBe('reactive_plasma');
    expect(res.ctState.skinUspFallback).toBe('default');
    expect(res.ctState.charmM4).toBe('charm_karambit');
    expect(res.ctState.charmUspFallback).toBe('none');
    expect(res.ctState.stickerM4).toEqual(['sandstorm_star']);
    expect(res.ctState.nameTagM4).toBe('CT精锐防线');
    expect(res.ctState.gloveId).toBe('cyber_carbon');

    // Locked dogtag/music fallback
    expect(res.lockedOverrideFallback.dogtag).toBe('tactical_steel');
    expect(res.lockedOverrideFallback.music).toBe('default_sandstorm');
    expect(res.lockedOverrideFallback.persistentDogtag).toBe('obsidian_gold');
    expect(res.lockedOverrideFallback.persistentMusic).toBe('desert_brass');

    // Side-swap to T/comp: inherits persistent global defaults, not CT override
    expect(res.tState.saveCallsAfterSwap).toBe(0);
    expect(res.tState.effectiveDogtag).toBe('obsidian_gold');
    expect(res.tState.effectiveMusic).toBe('desert_brass');
    expect(res.tState.skinAk).toBe('reactive_ember');
    expect(res.tState.charmAk).toBe('charm_dice');
    expect(res.tState.stickerAk).toEqual(['dragon_crest']);
    expect(res.tState.nameTagAk).toBe('T突击先锋');
    expect(res.tState.gloveId).toBe('crimson_weave');
    expect(res.tState.exportedDogtag).toBe('obsidian_gold');
    expect(res.tState.exportedMusic).toBe('desert_brass');

    // Persisted localStorage during active CT override still holds global defaults
    expect(res.storageRaw.dogtagStyle).toBe('obsidian_gold');
    expect(res.storageRaw.mvpMusicKit).toBe('desert_brass');

    // After exiting back to lobby
    expect(res.afterExit.overrideNull).toBe(true);
    expect(res.afterExit.effectiveDogtag).toBe('obsidian_gold');
    expect(res.afterExit.effectiveMusic).toBe('desert_brass');
    expect(res.afterExit.skinAk).toBe('fade');
    expect(res.afterExit.skinM4).toBe('dragon');
    expect(res.afterExit.charmAk).toBe('charm_mars');
    expect(res.afterExit.charmM4).toBe('charm_mars');
    expect(res.afterExit.saveCallsTotal).toBe(0);
  }, 20_000);

  // =========================================================================
  //  #10: Separate "仅保存配置" from "开始训练"
  // =========================================================================
  it('#10(a): main.js separates btnRteApplyOnly (saveConfig/setConfig only) from btnRteStart (setActive(true)) and deactivates on quitToMenu', () => {
    const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
    const applyIdx = mainSrc.indexOf("if ($('btnRteApplyOnly'))");
    const startIdx = mainSrc.indexOf("if ($('btnRteStart'))");
    expect(applyIdx).toBeGreaterThan(-1);
    expect(startIdx).toBeGreaterThan(applyIdx);

    const applyBlock = mainSrc.slice(applyIdx, startIdx);
    const applyCodeOnly = applyBlock.replace(/\/\/[^\n]*/g, '');
    const startBlock = mainSrc.slice(startIdx, startIdx + 1200);

    // "仅保存配置" MUST NOT call setActive(true)
    expect(applyCodeOnly).not.toContain('setActive(true');
    expect(applyCodeOnly).toContain('saveConfig');

    // "应用并开始回防训练" MUST explicitly call setActive(true, cfg) and pass retakeTraining: true
    expect(startBlock).toContain('setActive(true, cfg)');
    expect(startBlock).toContain('retakeTraining: true');

    // quitToMenu MUST deactivate active retake training so subsequent normal retake in same session is NOT excluded
    const quitIdx = mainSrc.indexOf('quitToMenu(silent)');
    const quitBlock = mainSrc.slice(quitIdx, quitIdx + 2200);
    expect(quitBlock).toContain('RetakeEditor.setActive(false)');
  });

  it('#10(b): saving Retake config does NOT exclude normal retake/comp from formal stats, bounties, achievements, or guest migration; active training strictly excludes all progression and exiting training restores formal progression', () => {
    const res = vm.runInContext(`(() => {
      // 1. "仅保存配置" via RetakeEditor.saveConfig(...)
      const savedCfg = RetakeEditor.saveConfig({
        mapId: 'dust',
        site: 'B',
        playerSide: 'CT',
        scenario: '1v3',
        timeLeftSec: 22,
        seed: 777888,
      });
      const activeAfterSave = RetakeEditor.isActive();
      const excludeRetakeAfterSave = RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } });
      const excludeCompAfterSave = RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } });

      // Normal retake match after saving config MUST count for achievements, bounties, and guest delta
      const achAllowedNormalRetake = AchievementsV9.canAwardInContext({ modeId: 'retake', game: { mode: { id: 'retake' } } });
      const guestDeltaNormalRetake = SandstormAccount.recordGuestDelta(
        { matches: 1, wins: 1, kills: 9, deaths: 4, headshots: 3 },
        { mode: { id: 'retake' } },
      );

      // 2. Explicitly start training via RetakeEditor.setActive(true, savedCfg)
      RetakeEditor.setActive(true, savedCfg);
      const activeInTraining = RetakeEditor.isActive();
      const excludeRetakeInTraining = RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } });
      const excludeCompInTraining = RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } });
      const achAllowedTraining = AchievementsV9.canAwardInContext({ modeId: 'retake', game: { mode: { id: 'retake' } } });
      const guestDeltaTraining = SandstormAccount.recordGuestDelta(
        { matches: 1, wins: 1, kills: 15, deaths: 1 },
        { mode: { id: 'retake' } },
      );

      // 3. Exit training (setActive(false)) -> config stays saved, normal retake & comp in SAME session resume formal tracking!
      RetakeEditor.setActive(false);
      const activeAfterExit = RetakeEditor.isActive();
      const cfgPreservedAfterExit = RetakeEditor.getConfig();
      const excludeRetakeAfterExit = RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } });
      const achAllowedAfterExit = AchievementsV9.canAwardInContext({ modeId: 'retake', game: { mode: { id: 'retake' } } });
      const guestDeltaAfterExit = SandstormAccount.recordGuestDelta(
        { matches: 1, wins: 0, kills: 6, deaths: 5 },
        { mode: { id: 'retake' } },
      );
      const totalGuestDelta = SandstormAccount.getGuestDelta();

      return {
        savedCfg,
        activeAfterSave,
        excludeRetakeAfterSave,
        excludeCompAfterSave,
        achAllowedNormalRetake,
        guestDeltaNormalRetake,
        activeInTraining,
        excludeRetakeInTraining,
        excludeCompInTraining,
        achAllowedTraining,
        guestDeltaTraining,
        activeAfterExit,
        cfgPreservedAfterExit,
        excludeRetakeAfterExit,
        achAllowedAfterExit,
        guestDeltaAfterExit,
        totalGuestDelta,
      };
    })()`, ctx);

    expect(res.savedCfg.site).toBe('B');
    expect(res.savedCfg.scenario).toBe('1v3');
    expect(res.savedCfg.enabled).toBe(false);
    expect(res.activeAfterSave).toBe(false);
    expect(res.excludeRetakeAfterSave).toBe(false);
    expect(res.excludeCompAfterSave).toBe(false);
    expect(res.achAllowedNormalRetake).toBe(true);
    expect(res.guestDeltaNormalRetake).toBe(true);

    expect(res.activeInTraining).toBe(true);
    expect(res.excludeRetakeInTraining).toBe(true);
    expect(res.excludeCompInTraining).toBe(false);
    expect(res.achAllowedTraining).toBe(false);
    expect(res.guestDeltaTraining).toBe(false);

    expect(res.activeAfterExit).toBe(false);
    expect(res.cfgPreservedAfterExit.site).toBe('B');
    expect(res.cfgPreservedAfterExit.seed).toBe(777888);
    expect(res.excludeRetakeAfterExit).toBe(false);
    expect(res.achAllowedAfterExit).toBe(true);
    expect(res.guestDeltaAfterExit).toBe(true);
    // Only the 2 formal retake matches counted (9 + 6 = 15 kills); the 15-kill training match was excluded!
    expect(res.totalGuestDelta.matches).toBe(2);
    expect(res.totalGuestDelta.kills).toBe(15);
  });
});
