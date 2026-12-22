import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeElement(tag = 'div', id = '') {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const classes = new Set<string>();
  const el: Record<string, unknown> = {
    tagName: tag.toUpperCase(),
    id,
    className: '',
    textContent: '',
    innerHTML: '',
    value: '',
    checked: false,
    disabled: false,
    title: '',
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    children: [] as unknown[],
    parentNode: null as unknown,
    classList: {
      add(...cs: string[]) {
        for (const c of cs) if (c) classes.add(c);
        el.className = Array.from(classes).join(' ');
      },
      remove(...cs: string[]) {
        for (const c of cs) classes.delete(c);
        el.className = Array.from(classes).join(' ');
      },
      toggle(c: string, force?: boolean) {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c);
        else classes.delete(c);
        el.className = Array.from(classes).join(' ');
        return on;
      },
      contains(c: string) {
        return classes.has(c);
      },
    },
    appendChild(child: Record<string, unknown>) {
      (el.children as unknown[]).push(child);
      if (child && typeof child === 'object') child.parentNode = el;
      return child;
    },
    prepend(child: Record<string, unknown>) {
      (el.children as unknown[]).unshift(child);
      if (child && typeof child === 'object') child.parentNode = el;
      return child;
    },
    insertBefore(child: Record<string, unknown>) {
      (el.children as unknown[]).push(child);
      if (child && typeof child === 'object') child.parentNode = el;
      return child;
    },
    remove() {},
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(fn);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => null,
    getContext: () => ({
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {},
      stroke() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      setTransform() {},
      drawImage() {},
      fillText() {},
      measureText: (t: unknown) => ({ width: String(t).length * 7 }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createImageData: (cw: number, ch: number) => ({ width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) }),
      putImageData() {},
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus() {},
  };
  return el;
}

function createFullB5Vm(): { ctx: vm.Context; domById: Map<string, Record<string, unknown>> } {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  const ensureEl = (id: string) => {
    if (!domById.has(id)) {
      const tag = /Canvas$|tags|radar|crosshair/.test(id) ? 'canvas' : 'div';
      domById.set(id, makeFakeElement(tag, id));
    }
    return domById.get(id)!;
  };
  const body = makeFakeElement('body', 'body');
  const sandbox: Record<string, unknown> = {
    console,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance: { now: () => Date.now() },
    innerWidth: 1366,
    innerHeight: 768,
    devicePixelRatio: 1,
    ImageData: class FakeImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, w: number, h?: number) {
        this.data = data;
        this.width = w;
        this.height = h || w;
      }
    },
    AudioContext: function FakeAudioCtx() {
      const mkParam = (v = 0) => ({ value: v, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
      const mkNode = () => ({ connect() {}, disconnect() {} });
      return {
        sampleRate: 22050,
        state: 'running',
        currentTime: 0,
        destination: mkNode(),
        listener: { positionX: mkParam(), positionY: mkParam(), positionZ: mkParam(), forwardX: mkParam(), forwardY: mkParam(), forwardZ: mkParam(-1), upX: mkParam(), upY: mkParam(1), upZ: mkParam() },
        resume: () => Promise.resolve(),
        createBuffer: (_c: number, len: number, sr: number) => ({ length: len, sampleRate: sr, getChannelData: () => new Float32Array(len) }),
        createBufferSource: () => ({ ...mkNode(), buffer: null, loop: false, playbackRate: mkParam(1), start() {}, stop() {}, onended: null }),
        createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
        createBiquadFilter: () => ({ ...mkNode(), type: 'lowpass', frequency: mkParam(20000), Q: mkParam(1) }),
        createDynamicsCompressor: () => ({ ...mkNode(), threshold: mkParam(-12), knee: mkParam(10), ratio: mkParam(5), attack: mkParam(0.002), release: mkParam(0.2) }),
        createConvolver: () => ({ ...mkNode(), buffer: null }),
        createPanner: () => ({ ...mkNode(), panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 10000, positionX: mkParam(), positionY: mkParam(), positionZ: mkParam() }),
        createOscillator: () => ({ ...mkNode(), type: 'sine', frequency: mkParam(440), start() {}, stop() {} }),
      };
    },
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    sessionStorage: {
      getItem: (k: string) => (storage.has('ss:' + k) ? storage.get('ss:' + k)! : null),
      setItem: (k: string, v: string) => storage.set('ss:' + k, String(v)),
      removeItem: (k: string) => storage.delete('ss:' + k),
    },
    document: {
      createElement: (tag: string) => makeFakeElement(tag),
      getElementById: (id: string) => ensureEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      documentElement: { dataset: {}, style: { setProperty() {} } },
      body,
      activeElement: null,
      pointerLockElement: null,
      fullscreenElement: null,
      hidden: false,
    },
    navigator: { userAgent: 'VitestB5Integration' },
    location: { search: '', href: 'http://127.0.0.1:5173/sandstorm/index.html', origin: 'http://127.0.0.1:5173' },
    requestAnimationFrame: () => 0,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
    'lib/three.min.js',
    'js/core.js',
    'js/account.js',
    'js/audio.js',
    'js/textures.js',
    'js/skins.js',
    'js/gunsmith.js',
    'js/optics.js',
    'js/qol-tactics.js',
    'js/training-counterstrafe.js',
    'js/adaptive-gfx.js',
    'js/env-destruct-doors.js',
    'js/volumetric-util.js',
    'js/weather-presets.js',
    'js/world.js',
    'js/map.js',
    'js/maps-v5.js',
    'js/nav.js',
    'js/weapons.js',
    'js/weapons-v9.js',
    'js/gltf-models.js',
    'js/models.js',
    'js/effects.js',
    'js/ragdoll.js',
    'js/actor.js',
    'js/bot.js',
    'js/viewmodel.js',
    'js/contracts.js',
    'js/parkour.js',
    'js/modes-fun.js',
    'js/modes-v9.js',
    'js/replay-timeline.js',
    'js/achievements-v9.js',
    'js/training-retake.js',
    'js/training-nades.js',
    'js/killcam-mvp.js',
    'js/hud.js',
    'js/lobby-ui.js',
    'js/net.js',
    'js/game.js',
  ];
  for (const rel of scripts) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  // Pre-seed lightweight canvas textures so maps & models construct headlessly
  vm.runInContext(
    `(() => {
      const c = document.createElement('canvas');
      c.width = 8; c.height = 8;
      const t = new THREE.CanvasTexture(c);
      const set = { map: t, normalMap: t, roughnessMap: t };
      if (typeof Tex !== 'undefined') {
        const fastSet = { map: t, normalMap: t, roughnessMap: t, bumpMap: t };
        if (Tex.sets) {
          for (const k of ['sand', 'stone', 'plaster', 'wood', 'metal', 'crate', 'brick', 'concrete', 'ice', 'snow', 'mars', 'steel', 'glass']) {
            Tex.sets[k] = fastSet;
          }
        }
        Tex.get = () => fastSet;
      }
      if (typeof HUD !== 'undefined' && typeof HUD.init === 'function') HUD.init();
    })();`,
    ctx,
  );
  return { ctx, domById };
}

describe('Batch 5 Runtime Integration & UI — M01–M06 & W01–W08 End-to-End', () => {
  let ctx: vm.Context;
  let domById: Map<string, Record<string, unknown>>;

  beforeAll(() => {
    const built = createFullB5Vm();
    ctx = built.ctx;
    domById = built.domById;
  });

  it('registers exact 43 scripts in index.html with zero duplicate IDs and required Batch 5 DOM & responsive CSS', () => {
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(SANDSTORM_DIR, 'css', 'style.css'), 'utf8');

    const loadedScripts = [...html.matchAll(/<script\s+src="(js\/[^"]+)"><\/script>/g)].map((m) => m[1]);
    expect(loadedScripts).toHaveLength(43);
    expect(loadedScripts.indexOf('js/weapons-v9.js')).toBe(loadedScripts.indexOf('js/weapons.js') + 1);
    expect(loadedScripts.indexOf('js/modes-v9.js')).toBe(loadedScripts.indexOf('js/modes-fun.js') + 1);

    const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(idMatches).size).toBe(idMatches.length);

    for (const domId of [
      'modeV9Hud',
      'v9WeaponBadge',
      'rpWeaponsV9',
      'rpWeaponsV9List',
      'btnW01Compare',
      'w01CompareModal',
      'w01CompareBody',
      'btnW01CmpClose',
      'btnW01Equip',
      'btnW01ToggleBuy',
    ]) {
      expect(html, `missing #${domId}`).toContain(`id="${domId}"`);
    }

    // AGENTS.md: persistent layout isolation & 844x390 touch HUD safe rules
    expect(css).toContain('#modeV9Hud');
    expect(css).toContain('contain: layout style paint');
    expect(css).toContain('body.touch-hud-active #modeV9Hud');
    expect(css).toContain('.kf-tag.tk');
  });

  it('wires Game mode factory for M01–M05 with clean disabled-mode fallback and M01–M05 HUD strip rendering', () => {
    const res = vm.runInContext(
      `(() => {
        function makeEng() {
          const scene = new THREE.Scene();
          const world = new World();
          world.add(-40, -1, -40, 40, 0, 40, 'sand');
          world.build();
          const map = {
            id: 'dust', name: '炽沙小镇', radarScale: 0.16, origin: -40,
            spawns: {
              CT: [new THREE.Vector3(-18, 0.1, -18), new THREE.Vector3(-15, 0.1, -18), new THREE.Vector3(-12, 0.1, -18)],
              T: [new THREE.Vector3(18, 0.1, 18), new THREE.Vector3(15, 0.1, 18), new THREE.Vector3(12, 0.1, 18)],
            },
            sites: {
              A: { center: new THREE.Vector3(-10, 0.1, 10), min: [-14, 6], max: [-6, 14] },
              B: { center: new THREE.Vector3(10, 0.1, -10), min: [6, -14], max: [14, -6] },
            },
            holds: { A: [{ pos: new THREE.Vector3(-10, 0.1, 10), look: new THREE.Vector3(0, 1.5, 0) }], B: [{ pos: new THREE.Vector3(10, 0.1, -10), look: new THREE.Vector3(0, 1.5, 0) }] },
            routes: { A: [['mid']], B: [['mid']] },
            points: { mid: new THREE.Vector3(0, 0.1, 0), a: new THREE.Vector3(-10, 0.1, 10), b: new THREE.Vector3(10, 0.1, -10) },
            inBuyZone: () => true,
            inSite: () => null,
          };
          const camera = new THREE.PerspectiveCamera(90, 16 / 9, 0.05, 300);
          const vmObj = { root: new THREE.Group(), setTeam() {}, update() {}, muzzleWorld: (v) => v.set(0, 0, -1) };
          const nav = { heightAt: () => 0.1, walkable: () => true, findPath: () => [] };
          return { scene, world, map, nav, camera, vm: vmObj, quitToMenu() {} };
        }

        const out = {};
        for (const mid of ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt']) {
          const g = new Game(makeEng(), {
            mode: mid, size: 2, team: 'CT',
            sniperDuel: { teamSize: 2, noscopeOnly: true, oneShotKill: true },
          });
          HUD.updateModeV9Hud(g);
          const hudHtml = document.getElementById('modeV9Hud').innerHTML;
          out[mid] = { modeId: g.mode.id, hasHud: hudHtml.length > 0, hudHtml };
          g.dispose();
        }

        // Disable 'heist' and confirm clean fallback to standard mode
        ModesV9.setEnabled('heist', false);
        const fbGame = new Game(makeEng(), { mode: 'heist', size: 2, team: 'CT' });
        const fbId = fbGame.mode.id;
        fbGame.dispose();
        ModesV9.setEnabled('heist', true);

        return { out, fbId };
      })();`,
      ctx,
    );

    expect(res.out.heist.modeId).toBe('heist');
    expect(res.out.heist.hudHtml).toContain('夺金目标');
    expect(res.out.sniper_duel.modeId).toBe('sniper_duel');
    expect(res.out.sniper_duel.hudHtml).toContain('仅盲狙');
    expect(res.out.sniper_duel.hudHtml).toContain('一击决胜');
    expect(res.out.domination.modeId).toBe('domination');
    expect(res.out.domination.hudHtml).toContain('mv9-dom-pts');
    expect(res.out.escape.modeId).toBe('escape');
    expect(res.out.escape.hudHtml).toContain('阶段');
    expect(res.out.prophunt.modeId).toBe('prophunt');
    expect(res.out.prophunt.hasHud).toBe(true);
    expect(res.fbId).not.toBe('heist');
    expect(['comp', 'tdm', 'wingman', 'retake']).toContain(res.fbId);
  }, 20000);

  it('enforces M01 disconnect drop + snapshot sync, M02 pickup/scope/oneShotKill, M05 anti-leak, and M06 infiniteNades cap (<=12)', () => {
    const res = vm.runInContext(
      `(() => {
        function makeEng() {
          const scene = new THREE.Scene();
          const world = new World();
          world.add(-40, -1, -40, 40, 0, 40, 'sand');
          world.build();
          const map = {
            id: 'dust', name: '炽沙小镇', radarScale: 0.16, origin: -40,
            spawns: {
              CT: [new THREE.Vector3(-18, 0.1, -18), new THREE.Vector3(-14, 0.1, -18)],
              T: [new THREE.Vector3(18, 0.1, 18), new THREE.Vector3(14, 0.1, 18)],
            },
            sites: {
              A: { center: new THREE.Vector3(-10, 0.1, 10), min: [-14, 6], max: [-6, 14] },
              B: { center: new THREE.Vector3(10, 0.1, -10), min: [6, -14], max: [14, -6] },
            },
            holds: { A: [{ pos: new THREE.Vector3(-10, 0.1, 10), look: new THREE.Vector3(0, 1.5, 0) }], B: [{ pos: new THREE.Vector3(10, 0.1, -10), look: new THREE.Vector3(0, 1.5, 0) }] },
            routes: { A: [['mid']], B: [['mid']] },
            points: { mid: new THREE.Vector3(0, 0.1, 0) },
            inBuyZone: () => true,
            inSite: () => null,
          };
          const camera = new THREE.PerspectiveCamera(90, 16 / 9, 0.05, 300);
          const vmObj = { root: new THREE.Group(), setTeam() {}, update() {}, muzzleWorld: (v) => v.set(0, 0, -1) };
          const nav = { heightAt: () => 0.1, walkable: () => true, findPath: () => [] };
          return { scene, world, map, nav, camera, vm: vmObj, quitToMenu() {} };
        }

        // 1. M01 Heist disconnect drop & zero-duplication snapshot sync
        const gH = new Game(makeEng(), { mode: 'heist', size: 2, team: 'CT' });
        const carrier = gH.createActor('CT', false, 'RemoteCarrier', { pid: 77, team: 'CT', name: 'RemoteCarrier' });
        carrier.remote = true;
        carrier.pid = 77;
        carrier.alive = true;
        const bagList = gH.mode.bags instanceof Map ? Array.from(gH.mode.bags.values()) : (Array.isArray(gH.mode.bags) ? gH.mode.bags : []);
        const firstBag = bagList.find((b) => b && b.status === 'ground');
        if (firstBag) carrier.pos.set(firstBag.pos.x, firstBag.pos.y, firstBag.pos.z);
        const pickRes = firstBag ? gH.mode.tryPickupLoot(carrier, firstBag.lootId) : { ok: false };
        const slowMul = gH.getModeSpeedMultiplier(carrier);
        gH.setRemoteDisconnected(77, true);
        const afterDiscBag = gH.mode.getCarriedBag(carrier);
        const snapH = gH.worldSnapshot('CT');
        gH.dispose();

        // 2. M02 Sniper Duel: blocks AK pickup, blocks scope under noscopeOnly, applies oneShotKill
        const gS = new Game(makeEng(), {
          mode: 'sniper_duel', size: 1, team: 'CT',
          sniperDuel: { teamSize: 1, noscopeOnly: true, oneShotKill: true },
        });
        const akDrop = { inst: new WeaponInst('ak47') };
        const awpDrop = { inst: new WeaponInst('awp') };
        const akSlot = gS.pickupSlot(gS.player, akDrop);
        const awpSlot = gS.pickupSlot(gS.player, awpDrop);
        const scopeOk = gS.canActorScope(gS.player);
        gS.player.scoped = 1;
        gS.tick(0.016);
        const scopedAfterTick = gS.player.scoped;
        const enemyS = gS.actors.find((a) => a.team !== gS.player.team && a.alive);
        if (enemyS) {
          enemyS.hp = 100; enemyS.armor = 100; enemyS.spawnProtect = 0;
          gS.applyDamage(enemyS, gS.player, 35, 'leg', WEAPONS.ssg08, new THREE.Vector3(0, 0, -1), enemyS.pos, false, false, {});
        }
        const enemyAliveAfterLeg = enemyS ? enemyS.alive : null;
        gS.dispose();

        // 3. M05 Prop Hunt: anti-leak nametag/radar/spectator/X-ray block + disguise + lock
        const gP = new Game(makeEng(), { mode: 'prophunt', size: 2, team: 'T' });
        const hider = gP.actors.find((a) => a.isProp && a.alive) || gP.player;
        const hunter = gP.actors.find((a) => !a.isProp && a.alive) || gP.actors.find((a) => a !== hider);
        const hideTagForHunter = gP.shouldHideActorTag(hunter, hider);
        const hideRadarForHunter = gP.shouldHideActorRadar(hunter, hider);
        gP.player = hunter;
        gP.spectating = true;
        gP.specXray = true;
        const xrayAfterToggle = gP.toggleSpecXray();
        const lockState = gP.prophuntToggleLock(hider);
        gP.dispose();

        // 4. M06 Infinite Nades active cap <= 12 & V8 sameLoadout kitVersion:1 / kitVersion:2 validation
        const gN = new Game(makeEng(), { mode: 'comp', size: 1, team: 'CT', sameLoadout: true, extendedKits: true, infiniteNades: true, kitVersion: 2 });
        let spawned = 0;
        for (let i = 0; i < 20; i++) {
          gN.time += 2.0; // advance past per-player cooldown to test global active screen cap (<= 12)
          const r = gN.spawnGrenade('smoke', new THREE.Vector3(i * 0.2, 1, 0), new THREE.Vector3(0, 0, 0), gN.player);
          if (r !== null) spawned++;
        }
        const activeNades = gN.grenades.length;
        gN.dispose();

        // V8 standard sameLoadout still rejects mismatched kitVersion (2 without extendedKits/infiniteNades)
        let v8VerRejected = false;
        try {
          new Game(makeEng(), { mode: 'comp', size: 1, team: 'CT', sameLoadout: true, kitVersion: 2 });
        } catch (e) {
          v8VerRejected = /版本不兼容/.test(String(e && e.message));
        }

        return {
          pickOk: !!pickRes.ok,
          slowMul,
          droppedOnDisconnect: afterDiscBag === null,
          hasHeistSnap: !!(snapH && snapH.modeSnap && Array.isArray(snapH.modeSnap.bags)),
          akSlot,
          awpSlot,
          scopeOk,
          scopedAfterTick,
          enemyAliveAfterLeg,
          hideTagForHunter,
          hideRadarForHunter,
          xrayAfterToggle,
          lockState,
          activeNades,
          spawned,
          v8VerRejected,
        };
      })();`,
      ctx,
    );

    expect(res.pickOk).toBe(true);
    expect(res.slowMul).toBeLessThan(1.0);
    expect(res.droppedOnDisconnect).toBe(true);
    expect(res.hasHeistSnap).toBe(true);

    expect(res.akSlot).toBeNull();
    expect(res.awpSlot).toBe('primary');
    expect(res.scopeOk).toBe(false);
    expect(res.scopedAfterTick).toBeFalsy();
    expect(res.enemyAliveAfterLeg).toBe(false);

    expect(res.hideTagForHunter).toBe(true);
    expect(res.hideRadarForHunter).toBe(true);
    expect(res.xrayAfterToggle).toBe(false);
    expect(typeof res.lockState).toBe('boolean');

    expect(res.activeNades).toBeLessThanOrEqual(12);
    expect(res.spawned).toBe(12);
    expect(res.v8VerRejected).toBe(true);
  });

  it('wires W01–W08 end-to-end across Game, NetHost/NetClient binary pose & snapshot, HUD killfeed/badge, and RoundReplay', () => {
    const res = vm.runInContext(
      `(() => {
        function makeEng() {
          const scene = new THREE.Scene();
          const world = new World();
          world.add(-40, -1, -40, 40, 0, 40, 'sand');
          world.build();
          const map = {
            id: 'mars', name: '赤岩前哨', radarScale: 0.16, origin: -40,
            spawns: {
              CT: [new THREE.Vector3(0, 0.1, 10)],
              T: [new THREE.Vector3(0, 0.1, -10)],
            },
            sites: {
              A: { center: new THREE.Vector3(0, 0.1, 0), min: [-4, -4], max: [4, 4] },
              B: { center: new THREE.Vector3(8, 0.1, -8), min: [4, -12], max: [12, -4] },
            },
            holds: { A: [{ pos: new THREE.Vector3(-10, 0.1, 10), look: new THREE.Vector3(0, 1.5, 0) }], B: [{ pos: new THREE.Vector3(10, 0.1, -10), look: new THREE.Vector3(0, 1.5, 0) }] },
            routes: { A: [['mid']], B: [['mid']] },
            points: { mid: new THREE.Vector3(0, 0.1, 0) },
            inBuyZone: () => true,
            inSite: () => null,
          };
          const camera = new THREE.PerspectiveCamera(90, 16 / 9, 0.05, 300);
          const vmObj = { root: new THREE.Group(), setTeam() {}, update() {}, muzzleWorld: (v) => v.set(0, 0, -1) };
          const nav = { heightAt: () => 0.1, walkable: () => true, findPath: () => [] };
          return { scene, world, map, nav, camera, vm: vmObj, quitToMenu() {} };
        }

        // 1. W01 Range comparison + quick-equip bench + modal rendering
        const gR = new Game(makeEng(), { mode: 'range', size: 1, team: 'CT' });
        const equippedMk14 = gR.mode.equipCandidateWeapon('mk14_dmr');
        const cmp = gR.mode.compareW01();
        HUD.openW01CompareModal();
        const cmpModalHtml = document.getElementById('w01CompareBody').innerHTML;
        HUD.closeW01CompareModal();
        HUD.updateRangePanel(gR);
        const benchHtml = document.getElementById('rpWeaponsV9List').innerHTML;

        // 2. W03 lever_rifle drop/restore preserves leverCycleLeft (anti-skip!)
        const lever = new WeaponInst('lever_rifle');
        lever.leverCycleLeft = 0.55;
        const dropEntry = gR.dropWeapon(gR.player, lever);
        const encodedDrop = gR.encodeDrop(dropEntry);
        const gR2 = new Game(makeEng(), { mode: 'range', size: 1, team: 'CT' });
        gR2.restoreDrop(encodedDrop, true, { round: 0, dropVer: 1 });
        const restoredLever = gR2.drops[0] && gR2.drops[0].inst ? gR2.drops[0].inst.leverCycleLeft : 0;

        // 3. W05 Riot Shield frontal block vs rear damage + binary pose 'sh' bit 13 sync
        const defender = gR.actors.find((a) => a !== gR.player && a.alive);
        defender.inv.primary = new WeaponInst('riot_shield');
        defender.switchTo('primary', true);
        defender.shieldRaised = true;
        defender.yaw = 0; // facing -Z
        defender.hp = 100; defender.armor = 0; defender.spawnProtect = 0;
        // Frontal bullet travelling +Z hits defender's front -> BLOCKED!
        gR.applyDamage(defender, gR.player, 40, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, 1), defender.pos, false, false, {});
        const hpAfterFront = defender.hp;
        // Rear bullet travelling -Z hits defender's back -> DAMAGES!
        gR.applyDamage(defender, gR.player, 40, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, -1), defender.pos, false, false, {});
        const hpAfterRear = defender.hp;

        // Binary pose encode/decode preserves bit 13 (shieldRaised)
        const fakeHost = new NetHost({ id: 1, sendTo() {}, broadcastGame() {}, isPeerP2P: () => true });
        fakeHost.g = gR;
        const poseRow = fakeHost.encodePose(defender);
        const binBuf = encodeBinaryPoseFrame(2, { t: 's', sq: 1, ht: 1, m: { ph: 'live' }, A: [poseRow], M: {} }, 0x01);
        const decoded = decodeBinaryPoseFrame(binBuf);
        const decodedShieldBit = !!(decoded && decoded.msg && decoded.msg.A[0] && (decoded.msg.A[0][1] & 8192));

        // 4. W06 Crossbow physical bolt flight + hit settlement + RoundReplay event
        const target = gR.actors.find((a) => a !== gR.player && a !== defender && a.alive) || defender;
        target.alive = true; target.hp = 100; target.armor = 0; target.shieldRaised = false; target.spawnProtect = 0;
        target.pos.set(0, 0.1, -6);
        gR.syncModels();
        const bolt = gR.fireCrossbowBolt(gR.player, new THREE.Vector3(0, 1.2, 0), new THREE.Vector3(0, 0, -1), WEAPONS.crossbow);
        for (let s = 0; s < 15; s++) gR._stepV9WeaponsAndModes(0.016);
        const hpAfterBolt = target.hp;

        // 5. W07 Flare Gun entertainment-only rejection in ranked comp vs allowed in range
        const gComp = new Game(makeEng(), { mode: 'comp', size: 1, team: 'CT', isRankedStandard: true });
        const flareRanked = gComp.fireFlare(gComp.player, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, 0.5, -1), WEAPONS.flare_gun, 'supply');
        gComp.dispose();
        const flareRange = gR.fireFlare(gR.player, new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(0, 0.4, -1), WEAPONS.flare_gun, 'supply');

        // 6. W08 Throwing Knife dedicated kill badge + single recovery + reconnect snapshot anti-duplication
        const kfEl = document.getElementById('killfeed');
        kfEl.children.length = 0;
        HUD.killfeed({ killer: gR.player, victim: target, weapon: '战术飞刀', wid: 'throwing_knife', throwingKnife: true, killBadge: 'throwing_knife' });
        const kfHtml = kfEl.children[0] ? kfEl.children[0].innerHTML : '';

        const knThrown = gR.throwKnifeProjectile(gR.player, new THREE.Vector3(5, 1.2, 5), new THREE.Vector3(0, -1, 0), WEAPONS.throwing_knife);
        for (let s = 0; s < 20; s++) gR._stepV9WeaponsAndModes(0.02);
        const kid = knThrown && (knThrown.knifeId || knThrown.id);
        // Force a known stuck knife & recover once, then snapshot -> reconnect client -> second recovery MUST FAIL!
        gR._v9Knives.registerStuck('tk_sync_1', { x: 2, y: 0.05, z: 2 }, { x: 0, y: 1, z: 0 }, gR.player.id);
        const recActor = { id: gR.player.id, alive: true, pos: { x: 2, y: 0.1, z: 2 }, inv: { throwingKnife: new WeaponInst('throwing_knife') } };
        recActor.inv.throwingKnife.mag = 0; recActor.inv.throwingKnife.reserve = 0;
        const rec1 = gR._v9Knives.tryRecoverKnife('tk_sync_1', recActor);
        const snapV9 = gR.worldSnapshot('CT');
        gR2.applyWorldSnapshot(snapV9);
        const rec2AfterReconnect = gR2._v9Knives.tryRecoverKnife('tk_sync_1', recActor);

        gR.dispose();
        gR2.dispose();

        return {
          equippedMk14,
          cmpHasVerdict: !!(cmp && cmp.verdict && cmp.distinctions && cmp.distinctions.beyondT03Slider),
          cmpModalHasMk14: /mk14/i.test(cmpModalHtml) && cmpModalHtml.includes('u/s'),
          benchHasAll8: WeaponsV9.IDS.every((id) => benchHtml.includes(id)),
          restoredLever,
          hpAfterFront,
          hpAfterRear,
          decodedShieldBit,
          boltSpawned: !!bolt,
          hpAfterBolt,
          flareRankedOk: !!flareRanked.ok,
          flareRangeOk: !!flareRange.ok,
          kfHasThrowingKnifeBadge: kfHtml.includes('kf-tag tk') && kfHtml.includes('飞刀绝杀'),
          knThrownOk: !!kid,
          rec1Ok: !!(rec1 && rec1.ok),
          rec2Ok: !!(rec2AfterReconnect && rec2AfterReconnect.ok),
        };
      })();`,
      ctx,
    );

    expect(res.equippedMk14).toBe(true);
    expect(res.cmpHasVerdict).toBe(true);
    expect(res.cmpModalHasMk14).toBe(true);
    expect(res.benchHasAll8).toBe(true);
    expect(res.restoredLever).toBeCloseTo(0.55, 2);
    expect(res.hpAfterFront).toBe(100);
    expect(res.hpAfterRear).toBeLessThan(100);
    expect(res.decodedShieldBit).toBe(true);
    expect(res.boltSpawned).toBe(true);
    expect(res.hpAfterBolt).toBeLessThan(100);
    expect(res.flareRankedOk).toBe(false);
    expect(res.flareRangeOk).toBe(true);
    expect(res.kfHasThrowingKnifeBadge).toBe(true);
    expect(res.knThrownOk).toBe(true);
    expect(res.rec1Ok).toBe(true);
    expect(res.rec2Ok).toBe(false);
  });

  it('exposes M01–M05 modes, M02 Sniper Duel sub-controls, and M06 extended kits in LobbyUI & normLobbyOpts without breaking V8 mutual-exclusion', () => {
    const res = vm.runInContext(
      `(() => {
        const hasAll5Modes = ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt'].every((id) => !!LobbyUI.MODE_BY_ID[id]);
        const sdOpts = normLobbyOpts({
          mode: 'sniper_duel',
          sniperDuel: { teamSize: 2, noscopeOnly: true, oneShotKill: true },
        });
        const m6Opts = normLobbyOpts({
          mode: 'comp',
          sameLoadout: true,
          extendedKits: true,
          infiniteNades: true,
          maxActiveNades: 99,
        });
        // V8 mutual-exclusion preserved: sameLoadout + randomgun MUST stay rejected
        const v8ExclOpts = normLobbyOpts({
          mode: 'comp',
          sameLoadout: true,
          mutators: ['randomgun'],
        });
        const v8StdOpts = normLobbyOpts({
          mode: 'comp',
          sameLoadout: true,
        });
        return {
          hasAll5Modes,
          sdMode: sdOpts.mode,
          sdSize: sdOpts.size,
          sdRules: sdOpts.sniperDuel,
          m6KitVer: m6Opts.kitVersion,
          m6Cap: m6Opts.maxActiveNades,
          v8ExclAllowed: v8ExclOpts.sameLoadout,
          v8StdKitVer: v8StdOpts.kitVersion,
        };
      })();`,
      ctx,
    );

    expect(res.hasAll5Modes).toBe(true);
    expect(res.sdMode).toBe('sniper_duel');
    expect(res.sdSize).toBe(2);
    expect(res.sdRules.noscopeOnly).toBe(true);
    expect(res.sdRules.oneShotKill).toBe(true);
    expect(res.m6KitVer).toBe(2);
    expect(res.m6Cap).toBe(12);
    expect(res.v8ExclAllowed).toBe(false);
    expect(res.v8StdKitVer).toBe(1);
  });
});
