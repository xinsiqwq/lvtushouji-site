// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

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

class FakeClassList {
  private set = new Set<string>();
  constructor(initial: string[] = []) {
    for (const c of initial) this.set.add(c);
  }
  add(...cls: string[]) {
    for (const c of cls) this.set.add(c);
  }
  remove(...cls: string[]) {
    for (const c of cls) this.set.delete(c);
  }
  toggle(cls: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(cls)) {
        this.set.delete(cls);
        return false;
      }
      this.set.add(cls);
      return true;
    }
    if (force) {
      this.set.add(cls);
      return true;
    }
    this.set.delete(cls);
    return false;
  }
  contains(cls: string) {
    return this.set.has(cls);
  }
}

class FakeElement {
  id: string;
  tagName: string;
  classList: FakeClassList;
  dataset: Record<string, string>;
  value = '';
  checked = false;
  textContent = '';
  innerHTML = '';
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(
    id = '',
    tagName = 'div',
    opts?: { classes?: string[]; dataset?: Record<string, string>; value?: string; checked?: boolean },
  ) {
    this.id = id;
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(opts?.classes || []);
    this.dataset = Object.assign({}, opts?.dataset || {});
    if (opts?.value !== undefined) this.value = opts.value;
    if (opts?.checked !== undefined) this.checked = opts.checked;
  }

  appendChild(child: FakeElement) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) || [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  dispatchEvent(ev: { type: string; target?: FakeElement }) {
    const target = ev.target || this;
    let cur: FakeElement | null = this;
    while (cur) {
      const fns = cur.listeners.get(ev.type);
      if (fns) {
        for (const fn of fns) fn(Object.assign({}, ev, { target, currentTarget: cur }));
      }
      cur = cur.parentNode;
    }
  }

  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    if (selector === '.on') return this.classList.contains('on');
    if (selector === '[data-v]') return this.dataset.v !== undefined;
    if (selector === '[data-rte]') return this.dataset.rte !== undefined;
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return false;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] || null;
  }
}

type FetchCall = { url: string; method: string; body: Record<string, unknown> | null };
type FetchResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
type FetchHandler = (url: string, init?: { method?: string; body?: string }) => Promise<FetchResponse> | FetchResponse;

function makeAccountSandbox(sharedStorage?: Map<string, string>) {
  const storage = sharedStorage || new Map<string, string>();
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

  const domById = new Map<string, FakeElement>();
  const registerEl = (el: FakeElement) => {
    if (el.id) domById.set(el.id, el);
    return el;
  };

  // Build real Retake Editor modal DOM matching public/sandstorm/index.html IDs
  const modal = registerEl(new FakeElement('retakeEditorModal', 'div', { classes: ['hidden'] }));
  const rteSite = registerEl(new FakeElement('rteSite', 'div'));
  const siteA = new FakeElement('rteSiteA', 'button', { classes: ['on'], dataset: { rte: 'site', v: 'A' } });
  const siteB = new FakeElement('rteSiteB', 'button', { dataset: { rte: 'site', v: 'B' } });
  rteSite.appendChild(siteA);
  rteSite.appendChild(siteB);

  const rteSide = registerEl(new FakeElement('rteSide', 'div'));
  const sideCT = new FakeElement('rteSideCT', 'button', { classes: ['on'], dataset: { rte: 'side', v: 'CT' } });
  const sideT = new FakeElement('rteSideT', 'button', { dataset: { rte: 'side', v: 'T' } });
  rteSide.appendChild(sideCT);
  rteSide.appendChild(sideT);

  const rteScenario = registerEl(new FakeElement('rteScenario', 'div'));
  const scen1v2 = new FakeElement('rteScen1v2', 'button', { classes: ['on'], dataset: { rte: 'scenario', v: '1v2' } });
  const scen1v3 = new FakeElement('rteScen1v3', 'button', { dataset: { rte: 'scenario', v: '1v3' } });
  rteScenario.appendChild(scen1v2);
  rteScenario.appendChild(scen1v3);

  const rteTimeLeft = registerEl(new FakeElement('rteTimeLeft', 'input', { value: '28' }));
  const rteTimeVal = registerEl(new FakeElement('rteTimeVal', 'span'));
  const rteDefuseKit = registerEl(new FakeElement('rteDefuseKit', 'input', { checked: true }));
  const rteLoadout = registerEl(new FakeElement('rteLoadout', 'select', { value: 'rifle' }));
  const rteSpawnPreset = registerEl(new FakeElement('rteSpawnPreset', 'select', { value: 'auto' }));
  const rteSeed = registerEl(new FakeElement('rteSeed', 'input', { value: '202601' }));
  const btnRteRandSeed = registerEl(new FakeElement('btnRteRandSeed', 'button'));
  const btnRteClose = registerEl(new FakeElement('btnRteClose', 'button'));
  const btnRteApplyOnly = registerEl(new FakeElement('btnRteApplyOnly', 'button'));
  const btnRteStart = registerEl(new FakeElement('btnRteStart', 'button'));

  for (const child of [
    rteSite,
    rteSide,
    rteScenario,
    rteTimeLeft,
    rteTimeVal,
    rteDefuseKit,
    rteLoadout,
    rteSpawnPreset,
    rteSeed,
    btnRteRandSeed,
    btnRteClose,
    btnRteApplyOnly,
    btnRteStart,
  ]) {
    modal.appendChild(child);
  }
  for (const auxId of ['loading', 'hud', 'pause', 'clickToPlay', 'menu']) {
    registerEl(new FakeElement(auxId, 'div'));
  }

  const doc: Record<string, unknown> = {
    hidden: false,
    body: new FakeElement('body', 'body'),
    createElement: (tag: string) => (tag === 'canvas' ? makeFakeCanvas() : new FakeElement('', tag)),
    getElementById: (id: string) => domById.get(id) || null,
    querySelectorAll: () => [],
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
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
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
    $: (id: string) => domById.get(id) || null,
    Sound: { has: () => false, play: () => {}, init: () => {}, stopAll: () => {} },
    Effects: { shell: () => {}, dropMag: () => {}, muzzleWisp: () => {} },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const files = [
    'lib/three.min.js',
    'js/core.js',
    'js/weapons.js',
    'js/textures.js',
    'js/skins.js',
    'js/cosmetics-v9.js',
    'js/achievements-v9.js',
    'js/contracts.js',
    'js/training-retake.js',
    'js/account.js',
  ];
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, file), 'utf8'), ctx, { filename: file });
  }

  return {
    ctx,
    storage,
    fetchCalls,
    dom: {
      modal,
      siteA,
      siteB,
      sideCT,
      sideT,
      scen1v2,
      scen1v3,
      rteTimeLeft,
      rteTimeVal,
      rteDefuseKit,
      rteLoadout,
      rteSpawnPreset,
      rteSeed,
      btnRteApplyOnly,
      btnRteStart,
      btnRteClose,
    },
    setFetchHandler: (fn: FetchHandler) => {
      fetchHandler = fn;
    },
  };
}

function makeFullGameSandbox(sharedStorage?: Map<string, string>) {
  const storage = sharedStorage || new Map<string, string>();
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
    json: async () => ({ profile: { settings: {} }, csrfToken: 'csrf-game' }),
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

  const mvpMusicCalls: Array<{ kit: string; opts: unknown }> = [];
  const hudElCache = new Map<string, Record<string, unknown>>();
  const getOrMakeHudEl = (id: string) => {
    let el = hudElCache.get(id);
    if (!el) {
      el = {
        id,
        className: '',
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        style: new Proxy({}, { set: () => true, get: () => '' }),
        dataset: {},
        classList: new FakeClassList(),
        appendChild: () => {},
        removeChild: () => {},
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getContext: () => makeFakeCanvas().getContext(),
        width: 256,
        height: 256,
      };
      hudElCache.set(id, el);
    }
    return el;
  };
  const doc: Record<string, unknown> = {
    hidden: false,
    body: new FakeElement('body', 'body'),
    createElement: (tag: string) => (tag === 'canvas' ? makeFakeCanvas() : getOrMakeHudEl(`created_${tag}`)),
    getElementById: (id: string) => getOrMakeHudEl(id),
    querySelector: () => null,
    querySelectorAll: () => [],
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
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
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
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    $: (id: string) => getOrMakeHudEl(id),
    __mvpMusicCalls: mvpMusicCalls,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const scripts = [
    'lib/three.min.js',
    'js/core.js',
    'js/audio.js',
    'js/textures.js',
    'js/skins.js',
    'js/cosmetics-v9.js',
    'js/gunsmith.js',
    'js/optics.js',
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
    'js/account.js',
    'js/killcam-mvp.js',
    'js/hud.js',
    'js/lobby-ui.js',
    'js/net.js',
    'js/game.js',
  ];
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8'), ctx, { filename: rel });
  }

  vm.runInContext(`(() => {
    const c = document.createElement('canvas'); c.width = 8; c.height = 8;
    const t = new THREE.CanvasTexture(c);
    const fastSet = { map: t, normalMap: t, roughnessMap: t, bumpMap: t };
    if (typeof Tex !== 'undefined') {
      if (Tex.sets) for (const k of Object.keys(Tex.sets)) Tex.sets[k] = fastSet;
      Tex.get = () => fastSet;
    }
    if (typeof Sound !== 'undefined') {
      Sound.play = () => {};
      Sound.playMvpMusic = (kit, opts) => { __mvpMusicCalls.push({ kit, opts }); };
      Sound.skipMvpMusic = () => {};
    }
    if (typeof HUD !== 'undefined' && typeof HUD.init === 'function') HUD.init();
    if (typeof Effects !== 'undefined') {
      Effects.blood = () => {};
      Effects.light = () => {};
      Effects.muzzle = () => {};
      Effects.shell = () => {};
      Effects.tracer = () => {};
      Effects.impact = () => {};
      Effects.headshotSpark = () => {};
      Effects.bloodPool = () => {};
      Effects.smokeBlocks = () => false;
    }
    globalThis.__makeTestEng = () => {
      const scene = new THREE.Scene();
      const world = new World();
      world.add(-50, -1, -50, 50, 0, 50, 'stone');
      world.build();
      const map = {
        id: 'dust', name: '炙热沙城', radarScale: 0.16, origin: -40,
        spawns: {
          CT: [new THREE.Vector3(-12, 0, -12), new THREE.Vector3(-10, 0, -12)],
          T: [new THREE.Vector3(12, 0, 12), new THREE.Vector3(10, 0, 12)],
        },
        sites: {
          A: { pos: new THREE.Vector3(-14, 0, 10), center: new THREE.Vector3(-14, 0, 10), min: [-18, 6], max: [-10, 14], r: 5 },
          B: { pos: new THREE.Vector3(14, 0, -10), center: new THREE.Vector3(14, 0, -10), min: [10, -14], max: [18, -6], r: 5 },
        },
        points: { A: new THREE.Vector3(-14, 0, 10), B: new THREE.Vector3(14, 0, -10), mid: new THREE.Vector3(0, 0, 0) },
        routes: { A: [['mid', 'A']], B: [['mid', 'B']] },
        holds: {
          A: [{ pos: new THREE.Vector3(-14, 0, 10), look: new THREE.Vector3(0, 1.5, 0) }],
          B: [{ pos: new THREE.Vector3(14, 0, -10), look: new THREE.Vector3(0, 1.5, 0) }],
          mid: [{ pos: new THREE.Vector3(0, 0, 0), look: new THREE.Vector3(0, 1.5, -10) }],
        },
        callouts: { A: new THREE.Vector3(-14, 0, 10), B: new THREE.Vector3(14, 0, -10), MID: new THREE.Vector3(0, 0, 0) },
        inSite: () => '',
        inBuyZone: () => true,
        radar: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 },
      };
      const nav = { findPath: () => [], randomPoint: () => new THREE.Vector3(0, 0, 0), heightAt: () => 0 };
      const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
      const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
      return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
    };
    globalThis.__makeSoloGame = (modeId, extraOpts) => {
      const eng = __makeTestEng();
      return new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT' }, extraOpts || {}));
    };
    globalThis.__makeHostGame = (modeId, extraOpts) => {
      const eng = __makeTestEng();
      const hostNet = new NetHost({ id: 1, sendTo() {}, sendFastTo() {}, peerTransport: () => 'ws' });
      return new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
    };
  })();`, ctx);

  return {
    ctx,
    storage,
    fetchCalls,
    mvpMusicCalls,
    setFetchHandler: (fn: FetchHandler) => {
      fetchHandler = fn;
    },
  };
}

/**
 * Extracts real initRetakeEditorUI / openRetakeEditor / closeRetakeEditor / quitToMenu
 * method bodies from public/sandstorm/js/main.js so #10 tests execute genuine production wiring.
 */
function wireRealMainRetakeMethods(ctx: vm.Context, startCalls: Array<Record<string, unknown>>) {
  const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');
  const initStart = mainSrc.indexOf('  initRetakeEditorUI() {');
  const initEnd = mainSrc.indexOf('  openSettings() {', initStart);
  expect(initStart).toBeGreaterThan(-1);
  expect(initEnd).toBeGreaterThan(initStart);
  const retakeMethodsBlock = mainSrc.slice(initStart, initEnd);

  const quitStart = mainSrc.indexOf('  quitToMenu(silent) {');
  const quitEnd = mainSrc.indexOf('  navigateToArcade() {', quitStart);
  expect(quitStart).toBeGreaterThan(-1);
  expect(quitEnd).toBeGreaterThan(quitStart);
  const quitMethodBlock = mainSrc.slice(quitStart, quitEnd);

  (ctx as Record<string, unknown>).__startCalls = startCalls;
  vm.runInContext(`
    globalThis.Input = { softActive: false, locked: false, unlock() { this.locked = false; } };
    globalThis.HUD = {
      scoreboard() {}, closeBuy() {}, closeRadio() {}, closeChat() {},
      closeReplayTimeline() {}, hidePostMatch() {}, syncTouchHud() {}, hideMatchLoading() {},
    };
    globalThis.Lobby = { gameEnded() {} };
    globalThis.LobbyUI = { renderDeployTab() {}, onMenuShown() {} };
    globalThis.__engineHarness = {
      opts: { mode: 'comp', team: 'CT', map: 'dust' },
      game: null,
      _startToken: 0,
      _starting: false,
      _matchOverUnlocked: false,
      _testFireReturn: null,
      _retakeEdWired: false,
      camera: { layers: { set() {} }, fov: 73.74, updateProjectionMatrix() {} },
      syncBgPump() {},
      syncParentMatchState() {},
      renderAccountBar() {},
      renderCareerStrip() {},
      rebuildLobbyShowcase() {},
      startGameFromUserGesture(ev, extra) {
        __startCalls.push(extra || {});
      },
      ${retakeMethodsBlock}
      ${quitMethodBlock}
    };
    __engineHarness.initRetakeEditorUI();
  `, ctx);
}

describe('SANDSTORM V4 Wave 1a — #15 Single-Claim Guest Migration, #14 MVP Podium Alignment, #10 E2E Retake->Formal Flow', () => {
  // =========================================================================
  //  #15: Single-Claim Guest Career Delta Migration
  // =========================================================================
  it('#15(a): exact Astra guest.mjs repro — single claimant owns guest delta, User B sends careerDelta=undefined, settled 200 clears claim without touching User B or cosmetics', async () => {
    const { ctx, setFetchHandler } = makeAccountSandbox();
    const run = (code: string) => vm.runInContext(code, ctx);
    const state = (id: string) =>
      run(
        `SandstormAccount.applyAuthState({user:{id:'${id}',displayName:'${id}'},profile:{userId:'${id}',settings:{}},csrfToken:'mock'},{fromParent:true})`,
      );

    let release!: () => void;
    let signal!: () => void;
    const started = new Promise<void>((r) => { signal = r; });
    const delayed = new Promise<void>((r) => { release = r; });
    const requests: Array<{ user: string; matches?: number; kills?: number; migrationId?: string }> = [];

    setFetchHandler(async (url, init) => {
      if (url === '/api/sandstorm/sync') {
        const user = run('SandstormAccount.user.id') as string;
        const parsed = JSON.parse(init!.body!);
        const delta = parsed.careerDelta;
        requests.push({
          user,
          matches: delta?.matches,
          kills: delta?.kills,
          migrationId: parsed.guestMigrationId,
        });
        if (user === 'user_a') {
          signal();
          await delayed;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              profile: {
                userId: 'user_a',
                settings: {
                  cosmeticsV9: {
                    schemaVersion: 1,
                    nameTags: { ak47: 'A_TAG_SHOULD_NOT_LEAK' },
                    stickers: { ak47: [{ slot: 0, stickerId: 'dragon_crest', x: -0.2, y: 0, scale: 1, rotDeg: 0, scrape: 0 }] },
                  },
                },
              },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ profile: { userId: user, settings: {} } }) };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'mock' }) };
    });

    const recorded = run(`RetakeEditor.setActive(false); SandstormAccount.recordGuestDelta({matches:1,kills:4,mode:'comp'})`);
    expect(recorded).toBe(true);

    const pending = state('user_a');
    await started;

    // While User A's sync is in flight, verify localStorage already stamped claimId + claimedBy='user_a'
    const inFlightClaim = run('SandstormAccount.getGuestDelta()');
    expect(inFlightClaim.claimedBy).toBe('user_a');
    expect(typeof inFlightClaim.claimId).toBe('string');
    expect(inFlightClaim.claimId.length).toBeGreaterThanOrEqual(8);

    // Switch directly to User B (verifying User A's pending save timer is cancelled on switch)
    run(`SandstormAccount.scheduleSettingsSave()`);
    expect(run(`SandstormAccount._saveTimer !== null`)).toBe(true);
    await state('user_b');
    expect(run(`SandstormAccount._saveTimer`)).toBeNull();
    run(`
      CosmeticsV9.setWeaponNameTag('ak47', 'B_PRIVATE_TAG');
      CosmeticsV9.setStickersCommitted('ak47', [
        { slot: 0, stickerId: 'sandstorm_star', x: 0.1, y: -0.05, scale: 1, rotDeg: 0, scrape: 0 },
      ]);
      CosmeticsV9.saveLoadoutPreset('CT', 'comp', { skins: { m4a4: 'reactive_plasma' } });
    `);

    // Release User A's delayed HTTP 200 response
    release();
    await pending;

    // EXACT Astra guest.mjs invariant: ONLY user_a carries matches=1, kills=4; user_b has undefined!
    expect(requests.map((r) => ({ user: r.user, matches: r.matches, kills: r.kills }))).toEqual([
      { user: 'user_a', matches: 1, kills: 4 },
      { user: 'user_b', matches: undefined, kills: undefined },
    ]);
    expect(requests[0].migrationId).toBe(inFlightClaim.claimId);
    expect(requests[1].migrationId).toBeUndefined();

    // Final state: ['user_b', 'user_b', null] AND User B's cosmetics/presets/save ownership 100% isolated!
    const finalState = run(`[
      SandstormAccount.user.id,
      SandstormAccount.profile.userId,
      SandstormAccount.getGuestDelta(),
      CosmeticsV9.getWeaponNameTag('ak47'),
      CosmeticsV9.getStickers('ak47').map(s => s.stickerId),
      CosmeticsV9.getLoadoutPreset('CT', 'comp').skins,
      SandstormAccount._pendingSaveOwnerId
    ]`);
    run(`SandstormAccount._cancelPendingSaves()`);
    expect(finalState[0]).toBe('user_b');
    expect(finalState[1]).toBe('user_b');
    expect(finalState[2]).toBeNull();
    expect(finalState[3]).toBe('B_PRIVATE_TAG');
    expect(finalState[4]).toEqual(['sandstorm_star']);
    expect(finalState[5]).toEqual({ m4a4: 'reactive_plasma' });
    expect(finalState[6]).toBe('user_b');
  });

  it('#15(b): failed User A sync preserves claim ownership (never leaks to User B, never discards data) and retries with identical guestMigrationId; logout + new guest match stay cleanly isolated', async () => {
    const { ctx, setFetchHandler } = makeAccountSandbox();
    const run = (code: string) => vm.runInContext(code, ctx);
    let failUserAOnce = true;
    const syncLog: Array<{ user: string; matches?: number; kills?: number; migrationId?: string; status: number }> = [];

    setFetchHandler(async (url, init) => {
      if (url === '/api/sandstorm/sync') {
        const user = run('SandstormAccount.user.id') as string;
        const body = JSON.parse(init!.body!);
        if (user === 'user_a' && failUserAOnce) {
          failUserAOnce = false;
          syncLog.push({
            user,
            matches: body.careerDelta?.matches,
            kills: body.careerDelta?.kills,
            migrationId: body.guestMigrationId,
            status: 503,
          });
          return { ok: false, status: 503, json: async () => ({ error: 'upstream_timeout' }) };
        }
        syncLog.push({
          user,
          matches: body.careerDelta?.matches,
          kills: body.careerDelta?.kills,
          migrationId: body.guestMigrationId,
          status: 200,
        });
        return { ok: true, status: 200, json: async () => ({ profile: { userId: user, settings: {} } }) };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-retry' }) };
    });

    // 1. Guest records match #1 -> User A logs in -> sync fails 503
    run(`SandstormAccount.recordGuestDelta({ matches: 1, kills: 4, mode: 'comp' })`);
    await run(`SandstormAccount.applyAuthState({ user: { id: 'user_a', displayName: 'A' }, profile: { userId: 'user_a', settings: {} }, csrfToken: 'csrf-a' }, { fromParent: true })`);
    const failedClaim = run('SandstormAccount.getGuestDelta()');
    expect(failedClaim).not.toBeNull();
    expect(failedClaim.claimedBy).toBe('user_a');
    expect(failedClaim.matches).toBe(1);
    expect(failedClaim.kills).toBe(4);
    const firstClaimId = failedClaim.claimId;

    // 2. User A logs out -> new guest plays match #2 ({ matches: 1, kills: 2 })
    await run(`SandstormAccount.applyAuthState({ user: null })`);
    run(`SandstormAccount.recordGuestDelta({ matches: 1, kills: 2, mode: 'comp' })`);

    // Primary guest delta slot now holds ONLY the new unclaimed match #2; User A's failed claim is parked separately!
    const primaryAfterNewGuest = run('SandstormAccount.getGuestDelta()');
    expect(primaryAfterNewGuest.matches).toBe(1);
    expect(primaryAfterNewGuest.kills).toBe(2);
    expect(primaryAfterNewGuest.claimedBy).toBeUndefined();
    expect(primaryAfterNewGuest.claimId).toBeUndefined();

    // 3. User B logs in -> claims and migrates ONLY the new unclaimed match #2 (kills=2), NEVER User A's kills=4!
    await run(`SandstormAccount.applyAuthState({ user: { id: 'user_b', displayName: 'B' }, profile: { userId: 'user_b', settings: {} }, csrfToken: 'csrf-b' }, { fromParent: true })`);
    expect(run('SandstormAccount.getGuestDelta()')).toBeNull();

    // 4. User A logs back in -> retries its parked claim with the EXACT SAME guestMigrationId!
    await run(`SandstormAccount.applyAuthState({ user: { id: 'user_a', displayName: 'A' }, profile: { userId: 'user_a', settings: {} }, csrfToken: 'csrf-a2' }, { fromParent: true })`);
    expect(run('SandstormAccount.getGuestDelta()')).toBeNull();
    expect(run(`SandstormAccount._getParkedGuestClaim('user_a')`)).toBeNull();

    expect(syncLog).toEqual([
      { user: 'user_a', matches: 1, kills: 4, migrationId: firstClaimId, status: 503 },
      { user: 'user_b', matches: 1, kills: 2, migrationId: expect.any(String), status: 200 },
      { user: 'user_a', matches: 1, kills: 4, migrationId: firstClaimId, status: 200 },
    ]);
    expect(syncLog[1].migrationId).not.toBe(firstClaimId);
  });

  // =========================================================================
  //  #14: MVP Podium & Post-Match Summary Alignment + Explicit mvp: null + FFA 0-kill
  // =========================================================================
  it('#14(a): exact Astra v3-probes.mjs #14 zero & #14 stage — preserves mvp: null on 0-contrib draw, aligns podium with canonical mvps-first comparator, and disambiguates duplicate names by userId', () => {
    const { ctx, mvpMusicCalls } = makeFullGameSandbox();

    // 1. Exact #14 zero probe: 0-kill/0-damage/0-mvp draw
    mvpMusicCalls.length = 0;
    const zeroRes = vm.runInContext(`(() => {
      const g = __makeHostGame('comp');
      g.actors.forEach(a => { a.mvp = a.kills = a.damageDealt = a.deaths = 0; });
      g.matchSummary = g.buildMatchSummary('draw');
      const post = KillcamMVP.buildPostMatchSummary(g);
      const podium = KillcamMVP.startMvpPodium(g);
      const st = KillcamMVP.getState();
      return {
        summaryMvp: g.matchSummary.mvp,
        postMvp: post.mvp,
        postMvpName: post.mvp ? post.mvp.name : null,
        postMvpActorId: post.mvpActorId,
        postMvpUserId: post.mvpUserId,
        postMvpMusicKit: post.mvpMusicKit,
        podium,
        isMvpActive: KillcamMVP.isMvpActive(),
        stateMvpActive: st.mvp.active,
        stateMvpName: st.mvp.name ?? null,
      };
    })()`, ctx);

    expect(zeroRes.summaryMvp).toBeNull();
    expect(zeroRes.postMvp).toBeNull();
    expect(zeroRes.postMvpName).toBeNull();
    expect(zeroRes.postMvpActorId).toBeNull();
    expect(zeroRes.postMvpUserId).toBeNull();
    expect(zeroRes.postMvpMusicKit).toBeNull();
    expect(zeroRes.podium).toBeNull();
    expect(zeroRes.isMvpActive).toBe(false);
    expect(zeroRes.stateMvpActive).toBe(false);
    expect(zeroRes.stateMvpName).toBeNull();
    // Zero MVP music played for 0-contrib draw!
    expect(mvpMusicCalls).toHaveLength(0);

    // 2. Exact #14 stage probe: A (mvps=2, kills=5) beats B (mvps=0, kills=6) in BOTH summary and podium!
    mvpMusicCalls.length = 0;
    const stageRes = vm.runInContext(`(() => {
      const g = __makeHostGame('comp');
      const [a, b] = g.actors;
      a.name = 'A'; a.kills = 5; a.mvp = 2; a.damageDealt = 500; a.mvpMusicKit = 'cyber_pulse'; a.dogtagStyle = 'obsidian_gold';
      b.name = 'B'; b.kills = 6; b.mvp = 0; b.damageDealt = 700; b.mvpMusicKit = 'desert_brass'; b.dogtagStyle = 'neon_pulse';
      g.matchSummary = g.buildMatchSummary('CT');
      const post = KillcamMVP.buildPostMatchSummary(g);
      const podium = KillcamMVP.startMvpPodium(g);
      const st = KillcamMVP.getState();
      return {
        summaryMvpName: g.matchSummary.mvp?.name ?? null,
        postMvpName: post.mvp?.name ?? null,
        podiumName: podium?.name ?? null,
        stateMvpName: st.mvp?.name ?? null,
        podiumKit: podium?.mvpMusicKit ?? null,
        podiumDogtag: podium?.dogtagStyle ?? null,
      };
    })()`, ctx);

    expect(stageRes.summaryMvpName).toBe('A');
    expect(stageRes.postMvpName).toBe('A');
    expect(stageRes.podiumName).toBe('A');
    expect(stageRes.stateMvpName).toBe('A');
    expect(stageRes.podiumKit).toBe('cyber_pulse');
    expect(stageRes.podiumDogtag).toBe('obsidian_gold');
    expect(mvpMusicCalls).toHaveLength(1);
    expect(mvpMusicCalls[0].kit).toBe('cyber_pulse');

    // 3. Fallback when game.matchSummary is absent: still uses canonical comparator + draw null rule
    mvpMusicCalls.length = 0;
    const fallbackRes = vm.runInContext(`(() => {
      const g1 = __makeHostGame('comp');
      const [a, b] = g1.actors;
      a.name = 'CanonA'; a.kills = 4; a.mvp = 3; a.damageDealt = 400;
      b.name = 'KillB'; b.kills = 9; b.mvp = 0; b.damageDealt = 950;
      g1.matchSummary = null;
      g1.getMatchSummary = null;
      const post1 = KillcamMVP.buildPostMatchSummary(g1);
      const podium1 = KillcamMVP.startMvpPodium(g1);

      const g2 = __makeHostGame('comp');
      g2.mode.score = { CT: 0, T: 0 };
      g2.actors.forEach(x => { x.mvp = x.kills = x.damageDealt = x.deaths = 0; });
      g2.matchSummary = null;
      g2.getMatchSummary = null;
      const post2 = KillcamMVP.buildPostMatchSummary(g2);
      const podium2 = KillcamMVP.startMvpPodium(g2);
      return {
        post1Mvp: post1.mvp?.name ?? null,
        podium1Mvp: podium1?.name ?? null,
        post2Mvp: post2.mvp,
        podium2Mvp: podium2,
      };
    })()`, ctx);

    expect(fallbackRes.post1Mvp).toBe('CanonA');
    expect(fallbackRes.podium1Mvp).toBe('CanonA');
    expect(fallbackRes.post2Mvp).toBeNull();
    expect(fallbackRes.podium2Mvp).toBeNull();

    // 4. Duplicate display names disambiguated by userId across buildMatchSummary & startMvpPodium
    mvpMusicCalls.length = 0;
    const dupNameRes = vm.runInContext(`(() => {
      const g = __makeHostGame('comp');
      const [a, b] = g.actors;
      a.isBot = false; a.userId = 'uid_twin_1'; a.name = '同名干员'; a.kills = 8; a.mvp = 1; a.damageDealt = 800; a.mvpMusicKit = 'desert_brass'; a.dogtagStyle = 'tactical_steel';
      b.isBot = false; b.userId = 'uid_twin_2'; b.name = '同名干员'; b.kills = 8; b.mvp = 3; b.damageDealt = 800; b.mvpMusicKit = 'synth_overdrive'; b.dogtagStyle = 'crimson_carbon';
      g.matchSummary = g.buildMatchSummary('CT');
      const podium = KillcamMVP.startMvpPodium(g);
      return {
        summaryUid: g.matchSummary.mvpUserId,
        podiumUid: podium?.userId ?? null,
        podiumKit: podium?.mvpMusicKit ?? null,
        podiumDogtag: podium?.dogtagStyle ?? null,
      };
    })()`, ctx);

    expect(dupNameRes.summaryUid).toBe('uid_twin_2');
    expect(dupNameRes.podiumUid).toBe('uid_twin_2');
    expect(dupNameRes.podiumKit).toBe('synth_overdrive');
    expect(dupNameRes.podiumDogtag).toBe('crimson_carbon');
  }, 25_000);

  it('#14(b): client FFA 0-kill with damage > 0 gives identical canonical MVP and personal XP (solo=90, online=200) matching server sandstorm.ts', () => {
    const { ctx } = makeFullGameSandbox();
    const res = vm.runInContext(`(() => {
      // Solo FFA 0-kill with damage > 0
      const gSolo = __makeSoloGame('ffa');
      const [p1, p2] = gSolo.actors;
      p1.name = 'DmgLeader'; p1.kills = 0; p1.mvp = 0; p1.damageDealt = 120; p1.deaths = 0;
      p2.name = 'DmgSecond'; p2.kills = 0; p2.mvp = 0; p2.damageDealt = 40; p2.deaths = 0;
      const sumSolo = gSolo.buildMatchSummary('draw');

      // Online FFA 0-kill with damage > 0
      const gNet = __makeHostGame('ffa');
      const [n1, n2] = gNet.actors;
      n1.isBot = false; n1.userId = 'u_ffa_1'; n1.name = 'OnlineDmg1'; n1.kills = 0; n1.mvp = 0; n1.damageDealt = 120; n1.deaths = 0;
      n2.isBot = false; n2.userId = 'u_ffa_2'; n2.name = 'OnlineDmg2'; n2.kills = 0; n2.mvp = 0; n2.damageDealt = 40; n2.deaths = 0;
      const sumNet = gNet.buildMatchSummary('draw');

      // Online FFA 0-kill, 0-damage, 0-mvp draw -> NO MVP, non-win XP = 90
      const gZero = __makeHostGame('ffa');
      gZero.actors.forEach(a => { a.kills = 0; a.mvp = 0; a.damageDealt = 0; a.deaths = 0; });
      const sumZero = gZero.buildMatchSummary('draw');

      return {
        soloMvp: sumSolo.mvp?.name ?? null,
        soloXp: sumSolo.xpGain,
        netMvp: sumNet.mvp?.name ?? null,
        netXp: sumNet.xpGain,
        zeroMvp: sumZero.mvp,
        zeroXp: sumZero.xpGain,
      };
    })()`, ctx);

    expect(res.soloMvp).toBe('DmgLeader');
    expect(res.soloXp).toBe(90); // 40 base + 30 win + 20 mvp
    expect(res.netMvp).toBe('OnlineDmg1');
    expect(res.netXp).toBe(200); // 80 base + 70 win + 50 mvp
    expect(res.zeroMvp).toBeNull();
    expect(res.zeroXp).toBe(90); // 80 base + 10 non-win + 0 mvp
  }, 25_000);

  // =========================================================================
  //  #10: E2E Retake Editor Button -> Refresh -> Training -> Exit -> Formal Match -> Single Cloud Migration
  // =========================================================================
  it('#10: E2E DOM button flow (#btnRteApplyOnly -> reload/refresh -> #btnRteStart -> training finish ZERO progression -> quitToMenu -> normal retake & comp finish -> single #15 claim cloud migration)', async () => {
    const sharedStorage = new Map<string, string>();

    // --- PHASE 1: Click #btnRteApplyOnly in initial page session ---
    const page1 = makeAccountSandbox(sharedStorage);
    const startCalls1: Array<Record<string, unknown>> = [];
    wireRealMainRetakeMethods(page1.ctx, startCalls1);

    // Open modal, change settings to site=B, side=T, scenario=1v3, time=22s, seed=884422, click #btnRteApplyOnly
    vm.runInContext(`__engineHarness.openRetakeEditor()`, page1.ctx);
    expect(page1.dom.modal.classList.contains('hidden')).toBe(false);
    page1.dom.siteB.click();
    page1.dom.sideT.click();
    page1.dom.scen1v3.click();
    page1.dom.rteTimeLeft.value = '22';
    page1.dom.rteSeed.value = '884422';
    page1.dom.btnRteApplyOnly.click();

    const afterApplyOnly = vm.runInContext(`({
      cfg: RetakeEditor.getConfig(),
      active: RetakeEditor.isActive(),
      excludeRetake: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
      excludeComp: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } }),
    })`, page1.ctx);
    expect(afterApplyOnly.cfg.site).toBe('B');
    expect(afterApplyOnly.cfg.playerSide).toBe('T');
    expect(afterApplyOnly.cfg.scenario).toBe('1v3');
    expect(afterApplyOnly.cfg.timeLeftSec).toBe(22);
    expect(afterApplyOnly.cfg.seed).toBe(884422);
    expect(afterApplyOnly.active).toBe(false);
    expect(afterApplyOnly.excludeRetake).toBe(false);
    expect(afterApplyOnly.excludeComp).toBe(false);
    expect(page1.dom.modal.classList.contains('hidden')).toBe(true);
    expect(startCalls1).toHaveLength(0);

    // --- PHASE 2: Simulated page reload / refresh (fresh VM context with SAME localStorage!) ---
    const page2 = makeAccountSandbox(sharedStorage);
    const startCalls2: Array<Record<string, unknown>> = [];
    wireRealMainRetakeMethods(page2.ctx, startCalls2);

    const afterReload = vm.runInContext(`({
      cfg: RetakeEditor.getConfig(),
      active: RetakeEditor.isActive(),
      excludeRetake: RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'retake' } }),
    })`, page2.ctx);
    expect(afterReload.cfg.site).toBe('B');
    expect(afterReload.cfg.playerSide).toBe('T');
    expect(afterReload.cfg.scenario).toBe('1v3');
    expect(afterReload.cfg.seed).toBe(884422);
    expect(afterReload.active).toBe(false);
    expect(afterReload.excludeRetake).toBe(false);

    // --- PHASE 3: Click #btnRteStart -> starts active training match ---
    vm.runInContext(`__engineHarness.openRetakeEditor()`, page2.ctx);
    page2.dom.btnRteStart.click();

    expect(vm.runInContext(`RetakeEditor.isActive()`, page2.ctx)).toBe(true);
    expect(startCalls2).toHaveLength(1);
    expect(startCalls2[0]).toMatchObject({
      overrideOpts: { mode: 'retake', team: 'T', map: 'dust', retakeTraining: true },
    });

    // Run & finish the real training match in full Game sandbox sharing the same localStorage
    const gameEnv = makeFullGameSandbox(sharedStorage);
    const trainingRes = vm.runInContext(`(() => {
      // Activate training matching #btnRteStart
      RetakeEditor.setActive(true, RetakeEditor.getConfig());
      Settings.data.stattrak = { ak47: 10 };
      const bountiesBefore = Contracts.list ? JSON.stringify(Contracts.list()) : JSON.stringify(Contracts.getState ? Contracts.getState() : {});
      const achBefore = JSON.stringify(AchievementsV9.exportSyncState().counts);

      const gTrain = __makeSoloGame('retake', { team: 'T', retakeTraining: true });
      gTrain.player.kills = 12;
      gTrain.player.headshots = 6;
      gTrain.player.damageDealt = 1400;
      gTrain.player.mvp = 3;
      gTrain.mode.score = { CT: 2, T: 6 };

      // Attempt StatTrak, Achievements, Contracts, and match archive/career during training
      const achAllowed = AchievementsV9.canAwardInContext({ modeId: 'retake', game: gTrain });
      if (!RetakeEditor.shouldExcludeFromFormalStats(gTrain)) {
        Settings.data.stattrak.ak47 += 12;
      }
      gTrain.archiveMatch('T');

      const bountiesAfter = Contracts.list ? JSON.stringify(Contracts.list()) : JSON.stringify(Contracts.getState ? Contracts.getState() : {});
      const achAfter = JSON.stringify(AchievementsV9.exportSyncState().counts);
      return {
        isTrainingExcluded: RetakeEditor.shouldExcludeFromFormalStats(gTrain),
        achAllowed,
        statTrakAk: Settings.data.stattrak.ak47,
        bountiesUnchanged: bountiesBefore === bountiesAfter,
        achUnchanged: achBefore === achAfter,
        guestDelta: SandstormAccount.getGuestDelta(),
        summaryIsTraining: gTrain.matchSummary?.isTraining ?? false,
        summaryXp: gTrain.matchSummary?.xpGain ?? -1,
      };
    })()`, gameEnv.ctx);

    expect(trainingRes.isTrainingExcluded).toBe(true);
    expect(trainingRes.achAllowed).toBe(false);
    expect(trainingRes.statTrakAk).toBe(10); // ZERO StatTrak progression
    expect(trainingRes.bountiesUnchanged).toBe(true); // ZERO bounty progression
    expect(trainingRes.achUnchanged).toBe(true); // ZERO achievement progression
    expect(trainingRes.guestDelta).toBeNull(); // ZERO guest delta recorded
    expect(trainingRes.summaryIsTraining).toBe(true);
    expect(trainingRes.summaryXp).toBe(0);
    // ZERO cloud archive calls during training!
    expect(gameEnv.fetchCalls.filter((c) => c.url === '/api/arena/matches')).toHaveLength(0);

    // --- PHASE 4: Exit training via real quitToMenu() ---
    vm.runInContext(`
      __engineHarness.game = { mode: { id: 'retake' }, net: null, dispose() {} };
      __engineHarness.quitToMenu(false);
    `, page2.ctx);
    expect(vm.runInContext(`RetakeEditor.isActive()`, page2.ctx)).toBe(false);
    expect(vm.runInContext(`RetakeEditor.getConfig().site`, page2.ctx)).toBe('B');
    expect(vm.runInContext(`RetakeEditor.getConfig().seed`, page2.ctx)).toBe(884422);

    // --- PHASE 5: Run & finish normal formal retake match + normal formal comp match as guest ---
    const formalRes = vm.runInContext(`(() => {
      RetakeEditor.setActive(false);

      // 5a. Normal formal retake match
      const gRetake = __makeSoloGame('retake', { team: 'CT' });
      gRetake.player.kills = 7;
      gRetake.player.headshots = 3;
      gRetake.player.damageDealt = 820;
      gRetake.player.mvp = 1;
      gRetake.mode.score = { CT: 5, T: 3 };
      const achAllowedRetake = AchievementsV9.canAwardInContext({ modeId: 'retake', game: gRetake });
      gRetake.archiveMatch('CT');

      // 5b. Normal formal comp match
      const gComp = __makeSoloGame('comp', { team: 'CT' });
      gComp.player.kills = 9;
      gComp.player.headshots = 4;
      gComp.player.damageDealt = 1100;
      gComp.player.mvp = 2;
      gComp.mode.score = { CT: 8, T: 5 };
      const achAllowedComp = AchievementsV9.canAwardInContext({ modeId: 'comp', game: gComp });
      gComp.archiveMatch('CT');

      return {
        achAllowedRetake,
        achAllowedComp,
        guestDelta: SandstormAccount.getGuestDelta(),
      };
    })()`, gameEnv.ctx);

    expect(formalRes.achAllowedRetake).toBe(true);
    expect(formalRes.achAllowedComp).toBe(true);
    expect(formalRes.guestDelta).not.toBeNull();
    // Exact sum of the 2 formal matches (7 + 9 = 16 kills, 2 wins, 2 matches); 12 training kills strictly excluded!
    expect(formalRes.guestDelta.matches).toBe(2);
    expect(formalRes.guestDelta.wins).toBe(2);
    expect(formalRes.guestDelta.kills).toBe(16);
    expect(formalRes.guestDelta.headshots).toBe(7);

    // --- PHASE 6: Login sync migrates formal guest delta ONCE under #15 single-claim protection ---
    let releaseA!: () => void;
    let startedA!: () => void;
    const pStartedA = new Promise<void>((r) => { startedA = r; });
    const pDelayA = new Promise<void>((r) => { releaseA = r; });
    const syncPayloads: Array<{ user: string; matches?: number; kills?: number; migrationId?: string }> = [];

    gameEnv.setFetchHandler(async (url, init) => {
      if (url === '/api/sandstorm/sync') {
        const user = vm.runInContext('SandstormAccount.user.id', gameEnv.ctx) as string;
        const body = JSON.parse(init!.body!);
        syncPayloads.push({
          user,
          matches: body.careerDelta?.matches,
          kills: body.careerDelta?.kills,
          migrationId: body.guestMigrationId,
        });
        if (user === 'user_formal_a') {
          startedA();
          await pDelayA;
        }
        return { ok: true, status: 200, json: async () => ({ profile: { userId: user, settings: {} } }) };
      }
      return { ok: true, status: 200, json: async () => ({ csrfToken: 'csrf-e2e' }) };
    });

    const loginA = vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_formal_a', displayName: 'A' },
      profile: { userId: 'user_formal_a', settings: {} },
      csrfToken: 'csrf-a',
    }, { fromParent: true })`, gameEnv.ctx);
    await pStartedA;

    // Switch to User B mid-flight -> User B MUST NOT double-claim the formal guest delta!
    await vm.runInContext(`SandstormAccount.applyAuthState({
      user: { id: 'user_formal_b', displayName: 'B' },
      profile: { userId: 'user_formal_b', settings: {} },
      csrfToken: 'csrf-b',
    }, { fromParent: true })`, gameEnv.ctx);

    releaseA();
    await loginA;

    expect(syncPayloads).toEqual([
      { user: 'user_formal_a', matches: 2, kills: 16, migrationId: expect.any(String) },
      { user: 'user_formal_b', matches: undefined, kills: undefined, migrationId: undefined },
    ]);
    expect(vm.runInContext('SandstormAccount.getGuestDelta()', gameEnv.ctx)).toBeNull();
    expect(vm.runInContext('SandstormAccount.user.id', gameEnv.ctx)).toBe('user_formal_b');
  }, 30_000);
});
