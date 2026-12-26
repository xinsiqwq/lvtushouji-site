// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeCanvas(w = 256, h = 256) {
  const ops: Array<{ op: string; args: unknown[] }> = [];
  const ctx2d: Record<string, unknown> = {
    canvas: null,
    _ops: ops,
    createImageData: (cw: number, ch: number) => ({
      width: cw,
      height: ch,
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    putImageData: () => {},
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    fillRect: (...a: unknown[]) => ops.push({ op: 'fillRect', args: a }),
    strokeRect: (...a: unknown[]) => ops.push({ op: 'strokeRect', args: a }),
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
    fill: () => ops.push({ op: 'fill', args: [] }),
    stroke: () => ops.push({ op: 'stroke', args: [] }),
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    drawImage: () => {},
    fillText: (...a: unknown[]) => ops.push({ op: 'fillText', args: a }),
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

function makeSandbox() {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
    clear: () => storage.clear(),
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
    location: { origin: 'http://127.0.0.1:4173', pathname: '/sandstorm/', search: '', href: 'http://127.0.0.1:4173/sandstorm/' },
    addEventListener: () => {},
  };
  const sandbox: Record<string, unknown> = {
    window: win,
    document: doc,
    localStorage,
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
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Sound: {
      has: () => false,
      play: () => {},
      init: () => {},
    },
    Effects: {
      shell: () => {},
      dropMag: () => {},
      muzzleWisp: () => {},
    },
    StatTrak: (() => {
      const counts: Record<string, number> = { ak47: 128, awp: 64 };
      return {
        _counts: counts,
        get(id: string) {
          return counts[id] || 0;
        },
      };
    })(),
  };
  sandbox.globalThis = sandbox;
  return { sandbox, ctx: vm.createContext(sandbox), storage };
}

describe('SANDSTORM Batch 6 Cosmetics Core (C01, C02, C03, C05, C06)', () => {
  let ctx: vm.Context;
  let storage: Map<string, string>;

  beforeAll(() => {
    const made = makeSandbox();
    ctx = made.ctx;
    storage = made.storage;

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
    vm.runInContext(`
      Settings.data.leftHand = false;
      Settings.data.skins = {};
      Settings.data.weaponCharms = {};
      Settings.data.cosmeticsV9 = null;
      CosmeticsV9._resetForTest();
      Skins.setReactiveStage(0);
    `, ctx);
  });

  it('C01: supports 8 procedural stickers, draft/cancel/commit isolation, 0..4 scrape stages, optic safe zone clamp, v0->v1 migration, and stability across skins & leftHand flip', () => {
    const res = vm.runInContext(`(() => {
      const catLen = CosmeticsV9.STICKER_CATALOG.length;
      const requiredIds = ['dragon_crest', 'sandstorm_star', 'neon_bolt', 'tactical_skull', 'phoenix_wing', 'apex_crown'];
      const hasRequired = requiredIds.every((id) => !!CosmeticsV9.STICKER_BY_ID[id]);

      // Start empty -> begin draft -> edit -> cancel must NOT mutate committed state
      const beforeCancel = CosmeticsV9.getStickers('ak47');
      CosmeticsV9.beginStickerDraft('ak47');
      const opticAttempt = CosmeticsV9.updateStickerDraft('ak47', 0, {
        stickerId: 'dragon_crest',
        x: 0.0,
        y: 0.56, // directly on optic center!
        scale: 1.4,
        rotDeg: 35,
        scrape: 2,
      });
      const insideOpticAfterClamp = CosmeticsV9.isInsideOpticSafeZone(
        opticAttempt.entry.x,
        opticAttempt.entry.y,
        opticAttempt.entry.scale,
        'ak47',
      );
      CosmeticsV9.cancelStickerDraft('ak47');
      const afterCancel = CosmeticsV9.getStickers('ak47');

      // Commit 4 stickers with scrape 0..4
      CosmeticsV9.beginStickerDraft('aug');
      CosmeticsV9.updateStickerDraft('aug', 0, { stickerId: 'dragon_crest', x: -0.5, y: -0.1, scale: 1.0, rotDeg: 15, scrape: 0 });
      CosmeticsV9.updateStickerDraft('aug', 1, { stickerId: 'sandstorm_star', x: -0.1, y: -0.08, scale: 0.9, rotDeg: -20, scrape: 1 });
      CosmeticsV9.updateStickerDraft('aug', 2, { stickerId: 'neon_bolt', x: 0.25, y: 0.55, scale: 1.2, rotDeg: 45, scrape: 3 });
      CosmeticsV9.updateStickerDraft('aug', 3, { stickerId: 'apex_crown', x: 0.6, y: -0.05, scale: 0.85, rotDeg: 0, scrape: 4 });
      const committed = CosmeticsV9.commitStickerDraft('aug');

      // Render scrape textures 0..4 cleanly
      const scrapeTexOk = [0, 1, 2, 3, 4].every((sc) => {
        const tex = CosmeticsV9.renderStickerTexture('dragon_crest', sc, 128);
        return !!(tex && tex.userData && tex.userData.scrape === sc);
      });

      // Verify stability across skin change (default -> asiimov -> reactive_ember) & leftHand flip
      const vmInst = new ViewModel();
      vmInst.setWeapon('aug', 'default', 0.08, 'none');
      const mDefault = vmInst.cur;
      const posDefault = mDefault.stickerLayer.userData.stickers.map((s) => ({ x: s.x, y: s.y, z: s.localZ, ly: s.localY }));
      const opticAnchorY = mDefault.adsAnchor ? mDefault.adsAnchor.position.y : 0.14;
      const allBelowOptic = mDefault.stickerLayer.userData.stickers.every((s) => s.localY < opticAnchorY - 0.02);

      vmInst.setWeapon('aug', 'asiimov', 0.08, 'none');
      const posAsiimov = vmInst.cur.stickerLayer.userData.stickers.map((s) => ({ x: s.x, y: s.y, z: s.localZ, ly: s.localY }));

      Settings.data.leftHand = true;
      vmInst.applyCosmetics(vmInst.cur, { weaponId: 'aug', leftHand: true });
      const posLeftHand = vmInst.cur.stickerLayer.userData.stickers.map((s) => ({ x: s.x, y: s.y, z: s.localZ, ly: s.localY }));
      const leftMeshSide = vmInst.cur.stickerLayer.children[0].position.x;

      // Version migration v0 -> schemaVersion: 1
      const migrated = CosmeticsV9.migrateState({
        weaponStickers: {
          ak47: [
            { id: 'phoenix_wing', posX: 0.0, posY: 0.55, rot: 90, wear: 0.75 },
          ],
        },
        weaponNameTags: { ak47: '烈焰龙魂' },
        gloveCT: 'cyber_carbon',
        gloveT: 'crimson_weave',
      });

      return {
        catLen,
        hasRequired,
        beforeCancelLen: beforeCancel.length,
        opticClamped: opticAttempt.opticClamped,
        insideOpticAfterClamp,
        afterCancelLen: afterCancel.length,
        committedLen: committed.length,
        committedScrapes: committed.map((s) => s.scrape),
        scrapeTexOk,
        posDefault,
        posAsiimov,
        posLeftHand,
        allBelowOptic,
        leftMeshSide,
        migrated,
      };
    })()`, ctx);

    expect(res.catLen).toBeGreaterThanOrEqual(6);
    expect(res.hasRequired).toBe(true);
    expect(res.beforeCancelLen).toBe(0);
    expect(res.opticClamped).toBe(true);
    expect(res.insideOpticAfterClamp).toBe(false);
    expect(res.afterCancelLen).toBe(0);
    expect(res.committedLen).toBe(4);
    expect(res.committedScrapes).toEqual([0, 1, 3, 4]);
    expect(res.scrapeTexOk).toBe(true);
    expect(res.allBelowOptic).toBe(true);
    expect(res.posAsiimov).toEqual(res.posDefault);
    expect(res.posLeftHand).toEqual(res.posDefault);
    expect(res.leftMeshSide).toBeGreaterThan(0);

    expect(res.migrated.schemaVersion).toBe(1);
    expect(res.migrated.stickers.ak47).toHaveLength(1);
    expect(res.migrated.stickers.ak47[0].stickerId).toBe('phoenix_wing');
    expect(res.migrated.stickers.ak47[0].scrape).toBe(3);
    expect(res.migrated.stickers.ak47[0].y).toBeLessThan(0.34);
    expect(res.migrated.nameTags.ak47).toBe('烈焰龙魂');
    expect(res.migrated.gloves.CT.id).toBe('cyber_carbon');
    expect(res.migrated.gloves.T.id).toBe('crimson_weave');
  }, 20_000);

  it('C02: validates 1..20 char Chinese/ASCII name tags as strictly plain text, renders 3D plaque, and isolates foreign weapon pickups from local collection', () => {
    const res = vm.runInContext(`(() => {
      const emptyRes = CosmeticsV9.validateNameTag('   ');
      const ctrlOnly = CosmeticsV9.validateNameTag('\\u0000\\u0007\\n\\t');
      const tooLong = CosmeticsV9.validateNameTag('一二三四五六七八九十一二三四五六七八九十一'); // 21 chars
      const cnValid = CosmeticsV9.validateNameTag('  赤霄·沙暴之刃 01  ');
      const htmlLike = CosmeticsV9.validateNameTag('<img src=x onerror=1>');

      // Save own tag for ak47
      const setOwn = CosmeticsV9.setWeaponNameTag('ak47', '本机赤焰');
      const ownBefore = CosmeticsV9.getWeaponNameTag('ak47');

      // Pick up enemy's AK-47 with their custom tag
      const foreignWeapon = { id: 'ak47', ownerId: 'enemy_42', customNameTag: '敌方神狙<script>' };
      const shownForeign = CosmeticsV9.getEffectiveNameTag(foreignWeapon, undefined, 'local');
      const ownAfterForeign = CosmeticsV9.getWeaponNameTag('ak47');

      // Pick up enemy's untagged AK-47 -> must NOT display local player's own tag
      const foreignUntagged = { id: 'ak47', ownerId: 'enemy_99' };
      const shownForeignUntagged = CosmeticsV9.getEffectiveNameTag(foreignUntagged, undefined, 'local');

      // Own weapon displays own tag
      const ownWeapon = { id: 'ak47', ownerId: 'local' };
      const shownOwn = CosmeticsV9.getEffectiveNameTag(ownWeapon, undefined, 'local');

      // 3D Plaque rendering via Gunsmith + ViewModel
      const vmInst = new ViewModel();
      vmInst.setWeapon('ak47', 'default', 0.08, 'none');
      vmInst.applyCosmetics(vmInst.cur, { weaponId: 'ak47', weaponInst: foreignWeapon, ownOwnerId: 'local' });
      const plaqueText = vmInst.cur.namePlaque.userData.namePlaque.text;
      const plaqueVisible = vmInst.cur.namePlaque.visible;

      // Clear local tag
      const cleared = CosmeticsV9.setWeaponNameTag('ak47', '');
      return {
        emptyRes,
        ctrlOnly,
        tooLong,
        cnValid,
        htmlLike,
        setOwn,
        ownBefore,
        shownForeign,
        ownAfterForeign,
        shownForeignUntagged,
        shownOwn,
        plaqueText,
        plaqueVisible,
        cleared,
        ownAfterClear: CosmeticsV9.getWeaponNameTag('ak47'),
      };
    })()`, ctx);

    expect(res.emptyRes.ok).toBe(false);
    expect(res.ctrlOnly.ok).toBe(false);
    expect(res.tooLong.ok).toBe(false);
    expect(res.tooLong.code).toBe('TOO_LONG');
    expect(res.cnValid.ok).toBe(true);
    expect(res.cnValid.text).toBe('赤霄·沙暴之刃 01');
    expect(res.htmlLike.ok).toBe(false); // 21 chars
    expect(res.setOwn.ok).toBe(true);
    expect(res.ownBefore).toBe('本机赤焰');
    expect(res.shownForeign).toBe('敌方神狙<script>');
    expect(res.ownAfterForeign).toBe('本机赤焰'); // untouched!
    expect(res.shownForeignUntagged).toBe('');
    expect(res.shownOwn).toBe('本机赤焰');
    expect(res.plaqueText).toBe('敌方神狙<script>');
    expect(res.plaqueVisible).toBe(true);
    expect(res.cleared.ok).toBe(true);
    expect(res.ownAfterClear).toBe('');
  });

  it('C03: provides 6 standalone PBR gloves with wear (0..0.75), 3D Armory preview, independent CT/T pairing, and zero-clipping hand rig reuse across reload/inspect/knife/L-R hand', () => {
    const res = vm.runInContext(`(() => {
      const ids = CosmeticsV9.GLOVE_CATALOG.map((g) => g.id);
      CosmeticsV9.setEquippedGlove('CT', 'cyber_carbon', 0.12);
      CosmeticsV9.setEquippedGlove('T', 'crimson_weave', 0.48);

      const ctEq = CosmeticsV9.getEquippedGlove('CT');
      const tEq = CosmeticsV9.getEquippedGlove('T');

      const previewCT = Gunsmith.previewGloves('cyber_carbon', 0.12, 'CT');
      const previewT = Gunsmith.previewGloves('crimson_weave', 0.48, 'T');

      const vmInst = new ViewModel();
      const origFistRGeo = vmInst.fistR.geometry;
      const origSupportRGeo = vmInst.supportR.geometry;

      vmInst.setTeam('CT');
      const ctMat = vmInst.fistR.material;
      vmInst.setTeam('T');
      const tMat = vmInst.fistR.material;

      // Verify same geometry reused (no duplicate overlays -> zero clipping) across reload, inspect, knife & leftHand
      const actor = {
        alive: true, team: 'T', isPlayer: true, onGround: true, duckAmt: 0, slideAmt: 0,
        sprinting: false, sliding: false, scoped: 0, zoom: 0, yaw: 0,
        vel: { x: 0, y: 0, z: 0 }, pos: { x: 0, y: 0, z: 0 },
        weapon: { id: 'ak47', mag: 10 }, def: WEAPONS.ak47, events: [],
        hspeed: () => 0,
      };
      const q = new THREE.Quaternion();
      vmInst.setWeapon('ak47', 'default', 0.08, 'none');
      vmInst.handle({ t: 'reload', id: 'ak47', dur: 2.0, empty: true }, actor);
      vmInst.update(0.35, actor, q, 0, 0, 1);
      const reloadReused = vmInst.fistR.geometry === origFistRGeo && vmInst.supportR.geometry === origSupportRGeo;

      vmInst.handle({ t: 'inspect', id: 'ak47' }, actor);
      vmInst.update(0.3, actor, q, 0, 0, 1);
      const inspectReused = vmInst.fistR.geometry === origFistRGeo;

      actor.weapon = { id: 'karambit', mag: 0 };
      actor.def = WEAPONS.karambit;
      vmInst.setWeapon('karambit', 'default', 0.08, 'none');
      vmInst.update(0.05, actor, q, 0, 0, 1);
      const knifeReused = vmInst.fistR.geometry === origFistRGeo;

      Settings.data.leftHand = true;
      vmInst.update(0.05, actor, q, 0, 0, 1);
      const leftHandVisibleOk = !vmInst.fistR.visible && vmInst.fistL.visible && vmInst.fistL.material === tMat;

      return {
        ids,
        ctEq,
        tEq,
        previewCTOk: !!(previewCT && previewCT.userData.isGlovePreview && previewCT.children.length === 2),
        previewTOk: !!(previewT && previewT.userData.isGlovePreview && previewT.children.length === 2),
        ctGloveId: ctMat && ctMat.userData ? ctMat.userData.gloveId : '',
        tGloveId: tMat && tMat.userData ? tMat.userData.gloveId : '',
        tWear: tMat && tMat.userData ? tMat.userData.wear : -1,
        differentMats: ctMat !== tMat,
        reloadReused,
        inspectReused,
        knifeReused,
        leftHandVisibleOk,
      };
    })()`, ctx);

    expect(res.ids).toEqual([
      'tactical_black', 'desert_nomad', 'arctic_grip', 'crimson_weave', 'cyber_carbon', 'obsidian_leather',
    ]);
    expect(res.ctEq).toEqual({ id: 'cyber_carbon', wear: 0.12 });
    expect(res.tEq).toEqual({ id: 'crimson_weave', wear: 0.48 });
    expect(res.previewCTOk).toBe(true);
    expect(res.previewTOk).toBe(true);
    expect(res.ctGloveId).toBe('cyber_carbon');
    expect(res.tGloveId).toBe('crimson_weave');
    expect(res.tWear).toBeCloseTo(0.5, 2); // quantized to 0.05 step
    expect(res.differentMats).toBe(true);
    expect(res.reloadReused).toBe(true);
    expect(res.inspectReused).toBe(true);
    expect(res.knifeReused).toBe(true);
    expect(res.leftHandVisibleOk).toBe(true);
  });

  it('C05: drives 3 reactive camos across stages 0..3 with round-end reset, preserves StatTrak & V5 21-skin LIST, and applies real charm reload inertia impulses', () => {
    const res = vm.runInContext(`(() => {
      const v5ListLen = Skins.LIST.length;
      const reactiveIds = Skins.REACTIVE_LIST.map((s) => s.id);
      const matsOk = reactiveIds.every((id) => {
        const ms = Skins.mats(id, 0.1);
        return !!(ms && ms.primary && ms.primary.userData.isReactiveSkin && ms.primary.uniforms.uReactiveStage);
      });

      // Progression by kills & round state + clean reset at round end
      CosmeticsV9.resetRoundReactive();
      const s0 = Skins.getReactiveStage();
      CosmeticsV9.onRoundKill('local'); // 1 kill -> stage 1
      const s1 = Skins.getReactiveStage();
      CosmeticsV9.onRoundKill('local'); // 2 kills -> stage 2
      const s2 = Skins.getReactiveStage();
      CosmeticsV9.onRoundKill('local', 4); // 4 kills -> stage 3
      const s3 = Skins.getReactiveStage();
      CosmeticsV9.onRoundState('round_end', 'local');
      const sAfterEnd = Skins.getReactiveStage();
      const stateAfterEnd = CosmeticsV9.getReactiveState('local');

      // StatTrak preserved intact on reactive weapon + real charm reload inertia impulses
      Settings.data.stattrak = { ak47: 128, awp: 64 };
      const vmInst = new ViewModel();
      vmInst.setWeapon('ak47', 'reactive_ember', 0.05, 'charm_karambit');
      const hasStatTrak = !!(vmInst.cur && vmInst.cur.statTrak && vmInst.cur.statTrak.userData.statTrak.lastKills === 128);

      const actor = {
        alive: true, team: 'T', isPlayer: true, onGround: true, duckAmt: 0, slideAmt: 0,
        sprinting: false, sliding: false, scoped: 0, zoom: 0, yaw: 0,
        vel: { x: 0, y: 0, z: 0 }, pos: { x: 0, y: 0, z: 0 },
        weapon: { id: 'ak47', mag: 0 }, def: WEAPONS.ak47, events: [],
        hspeed: () => 0,
        skinOf: () => 'reactive_ember',
        wearOf: () => 0.05,
        charmOf: () => 'charm_karambit',
      };
      const q = new THREE.Quaternion();
      // Prime actor binding via one update frame, then queue real reload event on actor.events
      vmInst.update(0.016, actor, q, 0, 0, 1);
      const inertiaBefore = vmInst.getCharmReloadInertiaState();
      actor.events.push({ t: 'reload', id: 'ak47', dur: 1.0, empty: true });
      // Advance through magout (0.17), magin (0.58), bolt (0.78)
      for (let i = 0; i < 45; i++) {
        vmInst.update(0.02, actor, q, 0, 0, 1);
      }
      const inertiaAfter = vmInst.getCharmReloadInertiaState();

      return {
        v5ListLen,
        reactiveIds,
        matsOk,
        s0, s1, s2, s3, sAfterEnd, stateAfterEnd,
        hasStatTrak,
        inertiaBefore,
        inertiaAfter,
      };
    })()`, ctx);

    expect(res.v5ListLen).toBe(21);
    expect(res.reactiveIds).toEqual(['reactive_ember', 'reactive_plasma', 'reactive_prism']);
    expect(res.matsOk).toBe(true);
    expect(res.s0).toBe(0);
    expect(res.s1).toBe(1);
    expect(res.s2).toBe(2);
    expect(res.s3).toBe(3);
    expect(res.sAfterEnd).toBe(0);
    expect(res.stateAfterEnd.kills).toBe(0);
    expect(res.hasStatTrak).toBe(true);
    expect(res.inertiaBefore.impulseCount).toBe(0);
    expect(res.inertiaAfter.active).toBe(true);
    expect(res.inertiaAfter.impulseCount).toBeGreaterThanOrEqual(3); // magout + magin + bolt
    expect(res.inertiaAfter.peakSpeed).toBeGreaterThan(5);
    expect(res.inertiaAfter.lastPhase).toBe('bolt');
  });

  it('C06: isolates per-CT / per-T / per-mode cosmetic loadouts and safely falls back locked or removed items', () => {
    const res = vm.runInContext(`(() => {
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
        skins: { m4a4: 'reactive_plasma', usp: 'royal_aurora', awp: 'deleted_legacy_skin' },
        charms: { m4a4: 'charm_crown' },
        gloves: { id: 'cyber_carbon', wear: 0.10 },
        dogtagStyle: 'neon_pulse',
        mvpMusicKit: 'orchestral_valor',
      });
      CosmeticsV9.saveLoadoutPreset('T', 'tdm', {
        skins: { ak47: 'reactive_ember' },
        charms: { ak47: 'charm_karambit' },
        gloves: { id: 'crimson_weave', wear: 0.25 },
        dogtagStyle: 'tactical_steel',
        mvpMusicKit: 'synth_overdrive',
      });

      // Normal non-admin player: locked honor/admin items & removed items safely fall back!
      const ctComp = CosmeticsV9.resolveLoadout('CT', 'comp');
      const tTdm = CosmeticsV9.resolveLoadout('T', 'tdm');
      // Custom unlock resolver (admin) keeps everything valid while still falling back removed skin
      const ctCompAdmin = CosmeticsV9.resolveLoadout('CT', 'comp', {
        isUnlocked: (kind, id) => {
          if (kind === 'skin') return !!Skins.BY_ID[id];
          return true;
        },
      });
      // Mode-to-group mapping
      const groups = {
        comp: CosmeticsV9.modeToGroup('comp'),
        wingman: CosmeticsV9.modeToGroup('wingman'),
        tdm: CosmeticsV9.modeToGroup('tdm'),
        ffa: CosmeticsV9.modeToGroup('ffa'),
        zombie: CosmeticsV9.modeToGroup('zombie'),
        parkour: CosmeticsV9.modeToGroup('parkour'),
      };
      return { ctComp, tTdm, ctCompAdmin, groups };
    })()`, ctx);

    expect(res.ctComp.team).toBe('CT');
    expect(res.ctComp.modeGroup).toBe('comp');
    expect(res.ctComp.skins.m4a4).toBe('reactive_plasma');
    expect(res.ctComp.skins.usp).toBe('default'); // locked admin skin -> safe fallback
    expect(res.ctComp.skins.awp).toBe('default'); // removed skin -> safe fallback
    expect(res.ctComp.charms.m4a4).toBe('none'); // locked admin charm -> safe fallback
    expect(res.ctComp.gloves.id).toBe('cyber_carbon');
    expect(res.ctComp.dogtagStyle).toBe('tactical_steel'); // locked -> fallback
    expect(res.ctComp.mvpMusicKit).toBe('default_sandstorm'); // locked -> fallback
    expect(res.ctComp.fallbacks.length).toBeGreaterThanOrEqual(5);

    expect(res.tTdm.team).toBe('T');
    expect(res.tTdm.modeGroup).toBe('tdm');
    expect(res.tTdm.skins.ak47).toBe('reactive_ember');
    expect(res.tTdm.charms.ak47).toBe('charm_karambit');
    expect(res.tTdm.gloves.id).toBe('crimson_weave');
    expect(res.tTdm.mvpMusicKit).toBe('synth_overdrive');

    expect(res.ctCompAdmin.skins.usp).toBe('royal_aurora');
    expect(res.ctCompAdmin.skins.awp).toBe('default'); // removed skin ALWAYS falls back!
    expect(res.groups).toEqual({
      comp: 'comp',
      wingman: 'comp',
      tdm: 'tdm',
      ffa: 'tdm',
      zombie: 'fun',
      parkour: 'fun',
    });
  });

  it('AGENTS.md GLSL NaN & IIFE hygiene: zero unsafe pow() calls in skins.js/viewmodel.js and zero global helper leaks in cosmetics-v9.js', () => {
    const skinsSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/skins.js'), 'utf8');
    const vmSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/viewmodel.js'), 'utf8');
    const cosSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/cosmetics-v9.js'), 'utf8');

    // Every GLSL pow(x, y) in skins.js & viewmodel.js must guard base with max(..., 0.0001)
    for (const [name, src] of [['skins.js', skinsSrc], ['viewmodel.js', vmSrc]] as const) {
      const glslPowMatches = [...src.matchAll(/(?<!Math\.)\bpow\s*\(([^;]{1,80})\)/g)];
      for (const m of glslPowMatches) {
        const inner = m[1] || '';
        expect(inner, `Unsafe GLSL pow() in ${name}: pow(${inner})`).toMatch(/max\s*\([^)]*0\.0001/);
      }
    }

    // cosmetics-v9.js must be wrapped in strict IIFE with zero top-level function/const declarations
    expect(cosSrc.trimStart().startsWith("'use strict';")).toBe(true);
    const topLevelDecls = cosSrc.match(/^(?:function|const|let|var|class)\s+[A-Za-z0-9_$]+/gm) || [];
    expect(topLevelDecls).toEqual([]);
  });
});
