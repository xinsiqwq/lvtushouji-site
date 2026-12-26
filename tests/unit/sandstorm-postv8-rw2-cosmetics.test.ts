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

function makeSandbox() {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
    clear: () => storage.clear(),
  };
  const fetchCalls: FetchCall[] = [];
  let fetchHandler: (url: string, init?: { method?: string; body?: string }) => { ok: boolean; status: number; json: () => Promise<unknown> } = () => ({
    ok: true,
    status: 200,
    json: async () => ({ profile: { settings: {} } }),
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
    return fetchHandler(url, init);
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
    setFetchHandler: (fn: typeof fetchHandler) => {
      fetchHandler = fn;
    },
  };
}

describe('SANDSTORM RW2 Cosmetics Account Isolation (#15), C06 Loadout Application (#16), Guest Formal Delta (#10) & C03 Multi-Pose Gloves', () => {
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
      Settings.data.cosmeticsV9 = null;
      Settings.data.achievementsV9 = null;
      CosmeticsV9._resetForTest();
      Skins.clearLoadoutOverride();
      Skins.setReactiveStage(0);
      if (window.RetakeEditor && window.RetakeEditor.resetForTests) window.RetakeEditor.resetForTests();
      if (window.AchievementsV9 && window.AchievementsV9.resetForLogout) window.AchievementsV9.resetForLogout();
      SandstormAccount.user = null;
      SandstormAccount.profile = null;
      SandstormAccount.csrfToken = 'csrf-test';
      SandstormAccount.syncStatus = 'idle';
      if (SandstormAccount._saveTimer) { clearTimeout(SandstormAccount._saveTimer); SandstormAccount._saveTimer = null; }
      SandstormAccount._syncInFlight = null;
    `, ctx);
  });

  it('#15(a): direct User A -> User B switch (without passing through logged-out state) discards drafts and NEVER merges User A stickers/nameTags/loadouts into User B', async () => {
    setFetchHandler((url, init) => {
      if (url === '/api/sandstorm/sync') {
        const body = init && init.body ? JSON.parse(init.body) : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({
            profile: {
              userId: 'user_b',
              settings: {
                cosmeticsV9: body.cosmeticsV9 || { schemaVersion: 1, stickers: {}, nameTags: {} },
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-test' }) };
    });

    const result = await vm.runInContext(`(async () => {
      // 1. User A logs in and customizes stickers, nameTags, loadouts, AND has an uncommitted draft + pending save timer
      await SandstormAccount.applyAuthState({
        user: { id: 'user_a', displayName: '玩家A' },
        profile: { userId: 'user_a', settings: {} },
        csrfToken: 'csrf-a',
      }, { fromParent: true });

      CosmeticsV9.setStickersCommitted('ak47', [
        { slot: 0, stickerId: 'dragon_crest', x: -0.3, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 1 },
      ]);
      CosmeticsV9.setWeaponNameTag('ak47', '用户A专武');
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        skins: { m4a4: 'reactive_plasma' },
        gloves: { id: 'cyber_carbon', wear: 0.1 },
      });
      // Uncommitted draft on m4a4
      CosmeticsV9.beginStickerDraft('m4a4');
      CosmeticsV9.updateStickerDraft('m4a4', 0, { stickerId: 'apex_crown', x: -0.2, y: -0.05 });
      const draftBeforeSwitch = CosmeticsV9.hasStickerDraft('m4a4');
      const scopeA = CosmeticsV9.getAccountScope();

      // 2. Directly switch browser session to User B WITHOUT going through user: null!
      await SandstormAccount.applyAuthState({
        user: { id: 'user_b', displayName: '玩家B' },
        profile: {
          userId: 'user_b',
          settings: {
            cosmeticsV9: {
              schemaVersion: 1,
              stickers: { awp: [{ slot: 0, stickerId: 'neon_bolt', x: -0.2, y: -0.05, scale: 1, rotDeg: 0, scrape: 0 }] },
              nameTags: { awp: '用户B狙击' },
            },
          },
        },
        csrfToken: 'csrf-b',
      }, { fromParent: false });

      const scopeB = CosmeticsV9.getAccountScope();
      const draftAfterSwitch = CosmeticsV9.hasStickerDraft('m4a4');
      const bHasASticker = CosmeticsV9.getStickers('ak47');
      const bHasATag = CosmeticsV9.getWeaponNameTag('ak47');
      const bHasALoadout = CosmeticsV9.getLoadoutPreset('CT', 'comp');
      const bOwnSticker = CosmeticsV9.getStickers('awp');
      const bOwnTag = CosmeticsV9.getWeaponNameTag('awp');

      // 3. Logout wipes User B state & resets to guest scope
      await SandstormAccount.applyAuthState({ user: null });
      const scopeAfterLogout = CosmeticsV9.getAccountScope();
      const guestStickersAfterLogout = CosmeticsV9.getStickers('awp');
      const guestTagAfterLogout = CosmeticsV9.getWeaponNameTag('awp');

      return {
        scopeA,
        scopeB,
        draftBeforeSwitch,
        draftAfterSwitch,
        bHasASticker,
        bHasATag,
        bHasALoadoutSkins: bHasALoadout.skins,
        bOwnSticker,
        bOwnTag,
        scopeAfterLogout,
        guestStickersAfterLogout,
        guestTagAfterLogout,
      };
    })()`, ctx);

    expect(result.scopeA).toBe('user_a');
    expect(result.scopeB).toBe('user_b');
    expect(result.draftBeforeSwitch).toBe(true);
    expect(result.draftAfterSwitch).toBe(false);
    expect(result.bHasASticker).toEqual([]);
    expect(result.bHasATag).toBe('');
    expect(result.bHasALoadoutSkins).toEqual({});
    expect(result.bOwnSticker).toHaveLength(1);
    expect(result.bOwnSticker[0].stickerId).toBe('neon_bolt');
    expect(result.bOwnTag).toBe('用户B狙击');
    expect(result.scopeAfterLogout).toBe('guest');
    expect(result.guestStickersAfterLogout).toEqual([]);
    expect(result.guestTagAfterLogout).toBe('');

    // Verify User B's sync payload sent to /api/sandstorm/sync NEVER included User A's stickers/tags/loadouts!
    const syncCall = fetchCalls.find((c) => c.url === '/api/sandstorm/sync');
    expect(syncCall).toBeTruthy();
    const sentCos = (syncCall!.body?.cosmeticsV9 || {}) as Record<string, unknown>;
    expect((sentCos.stickers as Record<string, unknown>)?.ak47).toBeUndefined();
    expect((sentCos.nameTags as Record<string, unknown>)?.ak47).toBeUndefined();
  });

  it('#15(b): legacy un-owned v0/v1 localStorage data migrates ONCE ONLY to the first claiming account and cannot be absorbed by a second account', async () => {
    const res = await vm.runInContext(`(async () => {
      // Seed legacy un-owned key (v0 schema)
      localStorage.setItem('sandstorm_cosmetics_v9_v1', JSON.stringify({
        weaponStickers: { ak47: [{ id: 'phoenix_wing', posX: -0.25, posY: -0.05, rot: 10, wear: 0.25 }] },
        weaponNameTags: { ak47: '旧版传家宝' },
        gloveCT: 'arctic_grip',
      }));

      // First user claims legacy data via setAccountScope('user_first')
      CosmeticsV9.setAccountScope('user_first');
      const firstStickers = CosmeticsV9.getStickers('ak47');
      const firstTag = CosmeticsV9.getWeaponNameTag('ak47');
      const legacyKeyStillExists = localStorage.getItem('sandstorm_cosmetics_v9_v1') !== null;

      // Logout and second user logs in -> must NEVER absorb legacy data
      CosmeticsV9.resetForLogout();
      CosmeticsV9.setAccountScope('user_second');
      const secondStickers = CosmeticsV9.getStickers('ak47');
      const secondTag = CosmeticsV9.getWeaponNameTag('ak47');

      return { firstStickers, firstTag, legacyKeyStillExists, secondStickers, secondTag };
    })()`, ctx);

    expect(res.firstStickers).toHaveLength(1);
    expect(res.firstStickers[0].stickerId).toBe('phoenix_wing');
    expect(res.firstTag).toBe('旧版传家宝');
    expect(res.legacyKeyStillExists).toBe(false);
    expect(res.secondStickers).toEqual([]);
    expect(res.secondTag).toBe('');
  });

  it('#15(c): deleting last sticker/nameTag/loadout preset records tombstones so stale device sync NEVER resurrects deleted items, while newer re-creation succeeds', () => {
    const res = vm.runInContext(`(() => {
      CosmeticsV9.setAccountScope('user_tombstone');
      CosmeticsV9.setStickersCommitted('ak47', [
        { slot: 0, stickerId: 'dragon_crest', x: -0.3, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 0 },
      ]);
      CosmeticsV9.setWeaponNameTag('ak47', '待删除铭牌');
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        skins: { m4a4: 'reactive_plasma' },
        charms: { m4a4: 'charm_karambit' },
        gloves: { id: 'cyber_carbon', wear: 0.1 },
      });

      // Capture Device 2 stale snapshot before deletion
      const device2Stale = CosmeticsV9.exportSyncState();

      // Device 1 deletes last sticker, clears last nameTag, and clears CT:comp loadout
      CosmeticsV9.setStickersCommitted('ak47', []);
      CosmeticsV9.setWeaponNameTag('ak47', '');
      CosmeticsV9.clearLoadoutPreset('CT', 'comp');
      const device1AfterDelete = CosmeticsV9.exportSyncState();

      // Simulate separate Device 2 (fresh localStorage holding stale pre-delete snapshot)
      localStorage.clear();
      CosmeticsV9._resetForTest();
      CosmeticsV9.setAccountScope('user_tombstone');
      CosmeticsV9.mergeCloudState(device2Stale, { ownerUserId: 'user_tombstone', preferCloud: true });
      const d2BeforeMergeHasSticker = CosmeticsV9.getStickers('ak47').length;
      const d2BeforeMergeHasTag = CosmeticsV9.getWeaponNameTag('ak47');

      // Now merge Device 1 cloud deletion tombstones into Device 2
      CosmeticsV9.mergeCloudState(device1AfterDelete, { ownerUserId: 'user_tombstone', preferCloud: true });
      const d2AfterMergeStickers = CosmeticsV9.getStickers('ak47');
      const d2AfterMergeTag = CosmeticsV9.getWeaponNameTag('ak47');
      const d2AfterMergePreset = CosmeticsV9.getLoadoutPreset('CT', 'comp');

      // Even if stale Device 2 payload arrives with preferCloud=false, newer tombstones still win!
      CosmeticsV9.mergeCloudState(device2Stale, { ownerUserId: 'user_tombstone', preferCloud: false });
      const stillDeletedStickers = CosmeticsV9.getStickers('ak47');
      const stillDeletedTag = CosmeticsV9.getWeaponNameTag('ak47');

      // Re-creating sticker AFTER deletion (newer timestamp) succeeds and clears tombstone
      CosmeticsV9.setStickersCommitted('ak47', [
        { slot: 0, stickerId: 'cyber_lotus', x: -0.2, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 2 },
      ]);
      const recreated = CosmeticsV9.exportSyncState();

      return {
        d1DeletedStickers: device1AfterDelete._deleted.stickers,
        d1DeletedTags: device1AfterDelete._deleted.nameTags,
        d1DeletedLoadouts: device1AfterDelete._deleted.loadouts,
        d2BeforeMergeHasSticker,
        d2BeforeMergeHasTag,
        d2AfterMergeStickers,
        d2AfterMergeTag,
        d2AfterMergePresetSkins: d2AfterMergePreset.skins,
        stillDeletedStickers,
        stillDeletedTag,
        recreatedStickerId: recreated.stickers.ak47 && recreated.stickers.ak47[0].stickerId,
        recreatedHasTombstone: Boolean(recreated._deleted.stickers.ak47),
      };
    })()`, ctx);

    expect(res.d1DeletedStickers.ak47).toBeGreaterThan(0);
    expect(res.d1DeletedTags.ak47).toBeGreaterThan(0);
    expect(res.d1DeletedLoadouts['CT:comp']).toBeGreaterThan(0);
    expect(res.d2BeforeMergeHasSticker).toBe(1);
    expect(res.d2BeforeMergeHasTag).toBe('待删除铭牌');
    expect(res.d2AfterMergeStickers).toEqual([]);
    expect(res.d2AfterMergeTag).toBe('');
    expect(res.d2AfterMergePresetSkins).toEqual({});
    expect(res.stillDeletedStickers).toEqual([]);
    expect(res.stillDeletedTag).toBe('');
    expect(res.recreatedStickerId).toBe('cyber_lotus');
    expect(res.recreatedHasTombstone).toBe(false);
  });

  it('#16 (C06): applyLoadoutForMatch actually applies all 7 categories (skins, charms, stickers, nameTags, gloves, dogtagStyle, mvpMusicKit) across preview, spawn & halftime side-swap without corrupting global defaults', () => {
    const res = vm.runInContext(`(() => {
      // 1. Save distinct CT and T comp presets (including locked/removed fallback cases)
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        skins: { m4a4: 'reactive_plasma', ak47: 'asiimov', usp: 'royal_aurora', awp: 'removed_skin_99' },
        charms: { m4a4: 'charm_karambit', ak47: 'charm_he', usp: 'charm_crown' },
        stickers: { m4a4: [{ slot: 0, stickerId: 'sandstorm_star', x: -0.25, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 1 }] },
        nameTags: { m4a4: 'CT防线守护' },
        gloves: { id: 'cyber_carbon', wear: 0.12 },
        dogtagStyle: 'tactical_steel',
        mvpMusicKit: 'synth_overdrive',
      });
      CosmeticsV9.saveLoadoutPreset('T', 'comp', {
        skins: { ak47: 'reactive_ember', m4a4: 'cyber' },
        charms: { ak47: 'charm_dice' },
        stickers: { ak47: [{ slot: 0, stickerId: 'dragon_crest', x: -0.2, y: -0.05, scale: 1.0, rotDeg: 0, scrape: 0 }] },
        nameTags: { ak47: 'T沙暴突击' },
        gloves: { id: 'crimson_weave', wear: 0.35 },
        dogtagStyle: 'tactical_steel',
        mvpMusicKit: 'default_sandstorm',
      });

      // 2. Change global defaults AFTER saving presets (exact Astra #16 repro!)
      Skins.setWeapon('ak47', 'fade');
      Skins.setWeapon('m4a4', 'dragon');
      Skins.setCharm('ak47', 'charm_mars');
      Skins.setCharm('m4a4', 'charm_mars');

      const vmInst = new ViewModel();
      vmInst.setWeapon('m4a4', 'dragon', 0.08, 'charm_mars');

      // 3. Apply CT/comp loadout (Armory preview / match spawn)
      const appliedCT = CosmeticsV9.applyLoadoutForMatch('CT', 'comp', { vm: vmInst });
      const ctCheck = {
        skinM4: Skins.forWeapon('m4a4'),
        skinAk: Skins.getWeapon('ak47'),
        skinUspFallback: Skins.forWeapon('usp'),
        skinAwpFallback: Skins.forWeapon('awp'),
        charmM4: Skins.charmForWeapon('m4a4'),
        charmUspFallback: Skins.getCharm('usp'),
        vmSkin: vmInst.curSkin,
        vmCharm: vmInst.curCharm,
        vmGlove: vmInst.curGloveId,
        vmPlaque: vmInst.cur && vmInst.cur.namePlaque ? vmInst.cur.namePlaque.userData.namePlaque.text : '',
        vmStickerCount: vmInst.cur && vmInst.cur.stickerLayer ? vmInst.cur.stickerLayer.userData.stickers.length : 0,
        activeStickersM4: CosmeticsV9.getActiveStickers('m4a4').map((s) => s.stickerId),
        effectiveTagM4: CosmeticsV9.getEffectiveNameTag({ id: 'm4a4' }),
        musicKit: AchievementsV9.getEquippedMvpMusicKit(),
        globalAkIntact: Settings.data.skins.ak47,
        globalM4Intact: Settings.data.skins.m4a4,
        hasGloveAlias: !!(appliedCT.glove && appliedCT.glove.id === appliedCT.gloves.id),
      };

      // 4. Halftime side-swap to T/comp with AK-47 equipped
      vmInst.setWeapon('ak47');
      CosmeticsV9.applyLoadoutForMatch('T', 'comp', { vm: vmInst });
      const tCheck = {
        skinAk: Skins.forWeapon('ak47'),
        charmAk: Skins.charmForWeapon('ak47'),
        vmSkin: vmInst.curSkin,
        vmCharm: vmInst.curCharm,
        vmGlove: vmInst.curGloveId,
        vmPlaque: vmInst.cur && vmInst.cur.namePlaque ? vmInst.cur.namePlaque.userData.namePlaque.text : '',
        activeStickersAk: CosmeticsV9.getActiveStickers('ak47').map((s) => s.stickerId),
        effectiveTagAk: CosmeticsV9.getEffectiveNameTag({ id: 'ak47' }),
        musicKit: AchievementsV9.getEquippedMvpMusicKit(),
        globalAkIntact: Settings.data.skins.ak47,
      };

      // 5. Exit preview / match -> clearActiveLoadout restores untouched global defaults
      CosmeticsV9.clearActiveLoadout();
      const afterClear = {
        skinAk: Skins.forWeapon('ak47'),
        skinM4: Skins.forWeapon('m4a4'),
        charmAk: Skins.charmForWeapon('ak47'),
        charmM4: Skins.charmForWeapon('m4a4'),
        overrideNull: Skins.getLoadoutOverride() === null,
        activeLoadoutNull: CosmeticsV9.getActiveLoadout() === null,
      };

      return { ctCheck, tCheck, afterClear };
    })()`, ctx);

    expect(res.ctCheck.skinM4).toBe('reactive_plasma');
    expect(res.ctCheck.skinAk).toBe('asiimov');
    expect(res.ctCheck.skinUspFallback).toBe('default'); // locked admin skin fallback
    expect(res.ctCheck.skinAwpFallback).toBe('default'); // removed skin fallback
    expect(res.ctCheck.charmM4).toBe('charm_karambit');
    expect(res.ctCheck.charmUspFallback).toBe('none'); // locked charm fallback
    expect(res.ctCheck.vmSkin).toBe('reactive_plasma');
    expect(res.ctCheck.vmCharm).toBe('charm_karambit');
    expect(res.ctCheck.vmGlove).toBe('cyber_carbon');
    expect(res.ctCheck.vmPlaque).toBe('CT防线守护');
    expect(res.ctCheck.vmStickerCount).toBe(1);
    expect(res.ctCheck.activeStickersM4).toEqual(['sandstorm_star']);
    expect(res.ctCheck.effectiveTagM4).toBe('CT防线守护');
    expect(res.ctCheck.musicKit).toBe('synth_overdrive');
    expect(res.ctCheck.globalAkIntact).toBe('fade');
    expect(res.ctCheck.globalM4Intact).toBe('dragon');
    expect(res.ctCheck.hasGloveAlias).toBe(true);

    expect(res.tCheck.skinAk).toBe('reactive_ember');
    expect(res.tCheck.charmAk).toBe('charm_dice');
    expect(res.tCheck.vmSkin).toBe('reactive_ember');
    expect(res.tCheck.vmCharm).toBe('charm_dice');
    expect(res.tCheck.vmGlove).toBe('crimson_weave');
    expect(res.tCheck.vmPlaque).toBe('T沙暴突击');
    expect(res.tCheck.activeStickersAk).toEqual(['dragon_crest']);
    expect(res.tCheck.effectiveTagAk).toBe('T沙暴突击');
    expect(res.tCheck.musicKit).toBe('default_sandstorm');
    expect(res.tCheck.globalAkIntact).toBe('fade');

    expect(res.afterClear.skinAk).toBe('fade');
    expect(res.afterClear.skinM4).toBe('dragon');
    expect(res.afterClear.charmAk).toBe('charm_mars');
    expect(res.afterClear.charmM4).toBe('charm_mars');
    expect(res.afterClear.overrideNull).toBe(true);
    expect(res.afterClear.activeLoadoutNull).toBe(true);
  }, 20_000);

  it('#10: saving a Retake Editor config does NOT skip guest formal match delta migration, while actual training session stats remain strictly excluded', async () => {
    setFetchHandler((url) => {
      if (url === '/api/sandstorm/sync') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            profile: {
              userId: 'user_formal',
              totalMatches: 1,
              totalKills: 14,
              settings: {},
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-formal' }) };
    });

    const res = await vm.runInContext(`(async () => {
      // Guest saves a Retake Editor config (previously caused zero-arg shouldExcludeFromFormalStats() to return true!)
      RetakeEditor.setActive(true, { site: 'B', side: 'CT', bots: '1v2' });

      // 1. Explicit training session delta MUST be rejected
      const recTrainFlag = SandstormAccount.recordGuestDelta({
        matches: 1, wins: 1, kills: 9, deaths: 1, isTraining: true,
      });
      const recTrainCtx = SandstormAccount.recordGuestDelta(
        { matches: 1, wins: 1, kills: 7, deaths: 2 },
        { mode: { id: 'retake' }, isTraining: true },
      );
      const deltaAfterTraining = SandstormAccount.getGuestDelta();

      // 2. Subsequent formal guest match (both no-ctx and formal comp ctx) MUST be recorded!
      const recFormal1 = SandstormAccount.recordGuestDelta({
        matches: 1, wins: 1, kills: 14, deaths: 6, assists: 3, headshots: 7, damage: 1820, mvps: 2,
        weapons: { ak47: 14 },
        maps: { dust: { played: 1, wins: 1 } },
      });
      const deltaBeforeLogin = SandstormAccount.getGuestDelta();

      // 3. Login migrates formal guest delta ONCE and clears guest delta storage
      await SandstormAccount.applyAuthState({
        user: { id: 'user_formal', displayName: '正式特勤' },
        profile: null,
        csrfToken: 'csrf-formal',
      }, { fromParent: false });
      const deltaAfterLogin = SandstormAccount.getGuestDelta();

      return {
        recTrainFlag,
        recTrainCtx,
        deltaAfterTraining,
        recFormal1,
        deltaBeforeLogin,
        deltaAfterLogin,
      };
    })()`, ctx);

    expect(res.recTrainFlag).toBe(false);
    expect(res.recTrainCtx).toBe(false);
    expect(res.deltaAfterTraining).toBeNull();
    expect(res.recFormal1).toBe(true);
    expect(res.deltaBeforeLogin).not.toBeNull();
    expect(res.deltaBeforeLogin.matches).toBe(1);
    expect(res.deltaBeforeLogin.kills).toBe(14);
    expect(res.deltaAfterLogin).toBeNull();

    const syncCall = fetchCalls.find((c) => c.url === '/api/sandstorm/sync');
    expect(syncCall).toBeTruthy();
    expect((syncCall!.body?.careerDelta as Record<string, unknown>)?.kills).toBe(14);
    expect((syncCall!.body?.careerDelta as Record<string, unknown>)?.matches).toBe(1);
  });

  it('C03: deterministic multi-pose glove geometry, material wear/color & clearance audit across all 4 poses (idle/reload/inspect/knife) x L/R hand x CT/T', () => {
    const res = vm.runInContext(`(() => {
      Settings.data.leftHand = false;
      const poses = ['idle', 'reload', 'inspect', 'knife'];
      const hands = [false, true];
      const teamConfigs = [
        { team: 'CT', gloveId: 'cyber_carbon', wear: 0.15 },
        { team: 'T', gloveId: 'crimson_weave', wear: 0.55 },
      ];
      const reports = [];
      for (const pose of poses) {
        for (const lh of hands) {
          for (const tc of teamConfigs) {
            reports.push(ViewModel.inspectGlovePose(pose, lh, tc.gloveId, tc.wear, tc.team));
          }
        }
      }
      return {
        reports,
        leftHandRestored: Settings.data.leftHand,
      };
    })()`, ctx);

    expect(res.leftHandRestored).toBe(false);
    expect(res.reports).toHaveLength(16);

    for (const r of res.reports) {
      expect(r.reusedHandRig, `${r.pose}/${r.leftHand}/${r.team} reusedHandRig`).toBe(true);
      expect(r.handednessMirrorOk, `${r.pose}/${r.leftHand}/${r.team} handednessMirrorOk`).toBe(true);
      expect(r.appliedMeshes).toBeGreaterThanOrEqual(4);
      expect(r.primaryHand).not.toBeNull();
      expect(r.primaryHand.visible).toBe(true);
      expect(r.primaryHand.volume).toBeGreaterThan(0);
      expect(r.weaponBounds).not.toBeNull();
      expect(r.weaponBounds.volume).toBeGreaterThan(0);
      expect(r.clearance.zeroNearPlaneClip, `${r.pose}/${r.leftHand}/${r.team} nearClip`).toBe(true);
      expect(r.clearance.primaryCameraNearClearance).toBeGreaterThan(0.05);
      expect(r.clearance.primaryHandToGripDist).toBeLessThan(0.005);
      expect(r.clearance.primaryHandToWeaponDist).toBeLessThan(0.5);
      expect(r.clearance.overlapRatio).toBeGreaterThanOrEqual(0);
      expect(r.clearance.overlapRatio).toBeLessThan(1.0);
      expect(r.material.matchesAllHandMeshes).toBe(true);
      expect(r.material.hasTextureMap).toBe(true);
      expect(r.material.roughness).toBeGreaterThan(0.2);
      if (r.team === 'CT') {
        expect(r.material.gloveId).toBe('cyber_carbon');
        expect(r.material.wear).toBeCloseTo(0.15, 2);
      } else {
        expect(r.material.gloveId).toBe('crimson_weave');
        expect(r.material.wear).toBeCloseTo(0.55, 2);
      }
      if (r.pose === 'knife') {
        expect(r.supportHand.visible).toBe(false);
      } else {
        expect(r.supportHand.visible).toBe(true);
        expect(r.supportHand.volume).toBeGreaterThan(0);
      }
      if (r.leftHand) {
        expect(r.primaryHand.center[0]).toBeLessThan(0);
      } else {
        expect(r.primaryHand.center[0]).toBeGreaterThan(0);
      }
    }

    // Verify distinct CT vs T sleeve colors and distinct poses (idle vs reload vs inspect vs knife)
    const idleRightCT = res.reports.find((r: any) => r.pose === 'idle' && !r.leftHand && r.team === 'CT');
    const idleRightT = res.reports.find((r: any) => r.pose === 'idle' && !r.leftHand && r.team === 'T');
    const reloadRightCT = res.reports.find((r: any) => r.pose === 'reload' && !r.leftHand && r.team === 'CT');
    const inspectRightCT = res.reports.find((r: any) => r.pose === 'inspect' && !r.leftHand && r.team === 'CT');
    const knifeRightCT = res.reports.find((r: any) => r.pose === 'knife' && !r.leftHand && r.team === 'CT');
    expect(idleRightCT.material.teamSleeveColor).not.toBe(idleRightT.material.teamSleeveColor);
    expect(reloadRightCT.supportHand.center).not.toEqual(idleRightCT.supportHand.center);
    expect(inspectRightCT.primaryHand.center).not.toEqual(idleRightCT.primaryHand.center);
    expect(knifeRightCT.primaryHand.center).not.toEqual(idleRightCT.primaryHand.center);
  }, 20_000);
});
