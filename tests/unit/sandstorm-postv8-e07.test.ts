import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { validateAndSanitizeFeedbackPayload } from '../../src/shared/sandstorm-feedback';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

interface FakeClassList {
  add: (...names: string[]) => void;
  remove: (...names: string[]) => void;
  toggle: (name: string, force?: boolean) => boolean;
  contains: (name: string) => boolean;
}

interface FakeEl {
  id: string;
  tagName: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  textContent: string;
  className: string;
  src: string;
  href: string;
  download: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  attributes: Record<string, string>;
  children: FakeEl[];
  classList: FakeClassList;
  focused: boolean;
  clicked: boolean;
  removed: boolean;
  width?: number;
  height?: number;
  files?: unknown[];
  listeners: Record<string, Array<(ev: unknown) => void>>;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  dispatchEvent: (type: string, ev?: unknown) => void;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  appendChild: (child: FakeEl) => FakeEl;
  remove: () => void;
  focus: () => void;
  select: () => void;
  click: () => void;
  getContext?: (kind: string) => unknown;
  toDataURL?: (mime?: string, q?: number) => string;
  toBlob?: (cb: (blob: unknown) => void, mime?: string, q?: number) => void;
}

function makeFakeEl(id: string, tag = 'DIV', initialClasses: string[] = []): FakeEl {
  const classes = new Set<string>(initialClasses);
  const el: FakeEl = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    className: initialClasses.join(' '),
    src: '',
    href: '',
    download: '',
    style: {},
    dataset: {},
    attributes: {},
    children: [],
    focused: false,
    clicked: false,
    removed: false,
    listeners: {},
    classList: {
      add(...names: string[]) {
        for (const n of names) classes.add(n);
        el.className = Array.from(classes).join(' ');
      },
      remove(...names: string[]) {
        for (const n of names) classes.delete(n);
        el.className = Array.from(classes).join(' ');
      },
      toggle(name: string, force?: boolean) {
        const on = force !== undefined ? !!force : !classes.has(name);
        if (on) classes.add(name);
        else classes.delete(name);
        el.className = Array.from(classes).join(' ');
        return on;
      },
      contains(name: string) {
        return classes.has(name);
      },
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!el.listeners[type]) el.listeners[type] = [];
      el.listeners[type]!.push(fn);
    },
    dispatchEvent(type: string, ev?: unknown) {
      for (const fn of el.listeners[type] || []) fn(ev || { target: el, preventDefault() {} });
    },
    setAttribute(k: string, v: string) {
      el.attributes[k] = String(v);
    },
    removeAttribute(k: string) {
      delete el.attributes[k];
      if (k === 'src') el.src = '';
    },
    appendChild(child: FakeEl) {
      el.children.push(child);
      return child;
    },
    remove() {
      el.removed = true;
    },
    focus() {
      el.focused = true;
    },
    select() {},
    click() {
      el.clicked = true;
    },
  };
  return el;
}

function createE07Vm(opts?: {
  canvasMode?: 'ok' | 'tainted' | 'missing' | 'ladder' | 'oversized-all';
  toBlobMode?: 'unavailable' | 'async' | 'null-fallback' | 'webp-unsupported';
  nowMs?: () => number;
  decodeImage?: (src: string) => { width: number; height: number } | 'error';
}) {
  let clockMs = 5000;
  const nowFn = opts?.nowMs || (() => clockMs);
  const windowListeners: Record<string, Array<(ev: unknown) => void>> = {};
  const documentListeners: Record<string, Array<(ev: unknown) => void>> = {};
  const storage = new Map<string, string>();
  const createdDownloads: Array<{ filename: string; blobText?: string }> = [];
  const copiedTexts: string[] = [];
  const touchVisibilityCalls: boolean[] = [];
  const clickToPlayCalls: string[] = [];
  const keyboardLockCalls: boolean[] = [];
  const encodeAttempts: Array<{ width: number; height: number; mime: string; quality: number; via: 'toBlob' | 'toDataURL' }> = [];
  let pointerUnlockCalls = 0;
  let fullscreenActive = false;

  const elements = new Map<string, FakeEl>();
  const register = (id: string, tag = 'DIV', cls: string[] = []) => {
    const el = makeFakeEl(id, tag, cls);
    elements.set(id, el);
    return el;
  };

  register('feedbackModal', 'DIV', ['hidden']);
  register('pause', 'DIV', ['hidden']);
  register('clickToPlay', 'DIV', ['hidden']);
  register('fbForm', 'FORM');
  const catEl = register('fbCategory', 'SELECT');
  catEl.value = 'gameplay_bug';
  const sevEl = register('fbSeverity', 'SELECT');
  sevEl.value = 'medium';
  register('fbSummary', 'INPUT');
  register('fbDescription', 'TEXTAREA');
  register('fbRepro', 'TEXTAREA');
  const shotChk = register('fbIncludeShot', 'INPUT');
  shotChk.checked = true;
  register('fbStateChips', 'DIV');
  register('fbStateSize', 'SPAN');
  register('fbShotDropzone', 'DIV');
  const fileEl = register('fbShotFile', 'INPUT');
  fileEl.files = [];
  register('btnFbCaptureCanvas', 'BUTTON');
  register('btnFbUploadShot', 'BUTTON');
  const clearBtn = register('btnFbClearShot', 'BUTTON');
  clearBtn.disabled = true;
  register('fbShotSource', 'SPAN', ['hidden']);
  register('fbShotMeta', 'SPAN');
  register('fbShotPreviewWrap', 'DIV', ['hidden']);
  register('fbShotImg', 'IMG');
  register('fbPreviewBody', 'DIV', ['hidden']);
  register('fbStatePreview', 'PRE');
  register('fbStatus', 'DIV');
  register('fbSuccess', 'DIV', ['hidden']);
  register('fbReportId', 'CODE');
  register('fbSuccessMeta', 'DIV');
  register('fbHistoryWrap', 'DIV', ['hidden']);
  register('fbHistoryList', 'DIV');
  register('btnFbClose', 'BUTTON');
  register('btnFbCancel', 'BUTTON');
  register('btnFbRefresh', 'BUTTON');
  register('btnFbTogglePreview', 'BUTTON');
  register('btnFbCopyJson', 'BUTTON');
  register('btnFbDownloadJson', 'BUTTON');
  register('btnFbCopyId', 'BUTTON');
  register('btnFbSubmit', 'BUTTON');

  let gameCanvas: FakeEl | null = null;
  if (opts?.canvasMode !== 'missing') {
    gameCanvas = register('game', 'CANVAS');
    gameCanvas.width = 1280;
    gameCanvas.height = 720;
  }

  const fakeBody = makeFakeEl('body', 'BODY');
  const fakeDocument = {
    activeElement: null as FakeEl | null,
    body: fakeBody,
    documentElement: fakeBody,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!documentListeners[type]) documentListeners[type] = [];
      documentListeners[type]!.push(fn);
    },
    getElementById(id: string) {
      return elements.get(id) || null;
    },
    createElement(tag: string) {
      const upper = tag.toUpperCase();
      const el = makeFakeEl('', upper);
      if (upper === 'CANVAS') {
        el.getContext = (kind: string) => {
          if (kind !== '2d') return null;
          return {
            clearRect() {},
            drawImage() {
              if (opts?.canvasMode === 'tainted') {
                throw new Error('SecurityError: tainted canvas');
              }
            },
          };
        };
        const buildEncodedDataUrl = (mime: string | undefined, q: number | undefined, via: 'toBlob' | 'toDataURL') => {
          if (opts?.canvasMode === 'tainted') {
            throw new Error('SecurityError: tainted canvas');
          }
          const actualMime =
            opts?.toBlobMode === 'webp-unsupported' && mime === 'image/webp'
              ? 'image/png'
              : (mime || 'image/jpeg');
          const fmt = actualMime === 'image/webp' ? 'webp' : actualMime === 'image/png' ? 'png' : 'jpeg';
          const quality = typeof q === 'number' ? q : 0.8;
          const w = Number(el.width) || 0;
          const h = Number(el.height) || 0;
          encodeAttempts.push({ width: w, height: h, mime: mime || 'image/jpeg', quality, via });
          const prefix = `data:image/${fmt};base64,`;
          if (opts?.canvasMode === 'oversized-all') {
            return { dataUrl: prefix + 'Z'.repeat(390 * 1024), type: actualMime, decodedBytes: Math.floor((390 * 1024 * 3) / 4) };
          }
          if (opts?.canvasMode === 'ladder') {
            // Simulate a detailed 1920x1080 / 2560x1440 UI screenshot (>360 KiB original):
            // At full 1280px width & high quality >= 0.70, Data URL exceeds 340 KiB (380 KiB);
            // Stepping down quality (e.g. 0.60) produces a crisp ~220 KiB Data URL (~165 KiB decoded, <=340 KiB).
            if (w >= 1200 && quality >= 0.70) {
              return { dataUrl: prefix + 'A'.repeat(380 * 1024), type: actualMime, decodedBytes: Math.floor((380 * 1024 * 3) / 4) };
            }
            return { dataUrl: prefix + 'B'.repeat(220 * 1024), type: actualMime, decodedBytes: Math.floor((220 * 1024 * 3) / 4) };
          }
          const tiny = `${prefix}UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=`;
          return { dataUrl: tiny, type: actualMime, decodedBytes: 38 };
        };
        el.toDataURL = (mime?: string, q?: number) => buildEncodedDataUrl(mime, q, 'toDataURL').dataUrl;
        if (opts?.toBlobMode && opts.toBlobMode !== 'unavailable') {
          el.toBlob = (cb: (blob: unknown) => void, mime?: string, q?: number) => {
            if (opts.canvasMode === 'tainted') {
              throw new Error('SecurityError: tainted canvas');
            }
            if (opts.toBlobMode === 'null-fallback') {
              encodeAttempts.push({
                width: Number(el.width) || 0,
                height: Number(el.height) || 0,
                mime: mime || 'image/jpeg',
                quality: typeof q === 'number' ? q : 0.8,
                via: 'toBlob',
              });
              setTimeout(() => cb(null), 0);
              return;
            }
            const res = buildEncodedDataUrl(mime, q, 'toBlob');
            setTimeout(() => {
              cb({
                type: res.type,
                size: res.decodedBytes,
                _dataUrl: res.dataUrl,
              });
            }, 0);
          };
        }
      }
      if (upper === 'A') {
        el.click = () => {
          el.clicked = true;
          createdDownloads.push({ filename: el.download });
        };
      }
      return el;
    },
    execCommand() {
      return true;
    },
  };

  class FakeFileReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(file: { type?: string; _dataUrl?: string; _readError?: boolean }) {
      queueMicrotask(() => {
        if (file && file._readError) {
          if (this.onerror) this.onerror();
          return;
        }
        this.result =
          (file && file._dataUrl) ||
          `data:${(file && file.type) || 'image/png'};base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB`;
        if (this.onload) this.onload();
      });
    }
  }

  class FakeImage {
    naturalWidth = 0;
    naturalHeight = 0;
    width = 0;
    height = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(val: string) {
      queueMicrotask(() => {
        if (val.includes('CORRUPT')) {
          if (this.onerror) this.onerror();
          return;
        }
        const res = opts?.decodeImage ? opts.decodeImage(val) : { width: 2560, height: 1440 };
        if (res === 'error') {
          if (this.onerror) this.onerror();
          return;
        }
        this.naturalWidth = this.width = res.width;
        this.naturalHeight = this.height = res.height;
        if (this.onload) this.onload();
      });
    }
  }

  class FakeVec3 {
    x: number;
    y: number;
    z: number;
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v: { x: number; y: number; z: number }) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
    clone() {
      return new FakeVec3(this.x, this.y, this.z);
    }
  }

  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Date,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Map,
    Set,
    WeakSet,
    Promise,
    Float64Array,
    TextEncoder,
    TextDecoder,
    Blob,
    FileReader: FakeFileReader,
    Image: FakeImage,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1.5,
    VERSION: '5.0.0',
    DEG: Math.PI / 180,
    clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
    lerp: (a: number, b: number, t: number) => a + (b - a) * t,
    performance: { now: () => nowFn() },
    location: { pathname: '/sandstorm/index.html', href: 'https://lvtushouji.xyz/sandstorm/index.html?token=SHOULD_NOT_APPEAR' },
    navigator: {
      clipboard: {
        async writeText(txt: string) {
          copiedTexts.push(txt);
        },
      },
    },
    URL: {
      createObjectURL: () => 'blob:sandstorm-diag',
      revokeObjectURL: () => {},
    },
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => {
        storage.set(k, String(v));
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    },
    document: fakeDocument,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type]!.push(fn);
    },
    THREE: {
      Vector3: FakeVec3,
      Matrix4: class {},
      Quaternion: class {},
    },
    SameLoadout: { version: 1 },
    Settings: {
      data: {
        name: '幽灵特勤',
        quality: 'high',
        renderScale: 1,
        hudScale: 1,
        fov: 90,
        colorblind: 'none',
        glbModels: true,
        specFirstPerson: true,
        autoOpenBuy: false,
      },
    },
    PerfDiag: {
      getSnapshot: () => ({ fps: 0, p95FrameMs: 0, rttMs: 0, lossPct: 0, dprScale: 1 }),
      recordNet: () => {},
    },
    Input: {
      locked: false,
      softActive: false,
      unlock() {
        pointerUnlockCalls++;
        (sandbox.Input as { locked: boolean }).locked = false;
      },
      isFullscreen: () => fullscreenActive,
      syncKeyboardLock(on: boolean) {
        keyboardLockCalls.push(!!on);
      },
      isTyping: () => false,
    },
    TouchHud: {
      isTouchDevice: () => false,
      setVisible(v: boolean) {
        touchVisibilityCalls.push(v);
      },
    },
    HUD: {
      radioOpen: false,
      buyOpen: false,
      isChatOpen: false,
      closeRadio() {},
      syncTouchHud() {
        touchVisibilityCalls.push(true);
      },
      setContextTarget() {},
      setPrompt() {},
    },
    Sound: { play() {}, has: () => false, stopAll() {} },
    Effects: { clearRound() {}, clearAll() {}, smokes: [], getSmokes: () => [] },
    Skins: { indexOf: () => 0, byIndex: () => 'default' },
    SandstormAccount: {
      isAuthenticated: () => false,
      getDisplayName: () => '幽灵特勤',
      getCsrfToken: () => '',
      ensureCsrfToken: async () => '',
      refreshCsrfToken: async () => '',
    },
    __engine: {
      game: null as unknown,
      paused: false,
      forceRun: false,
      fps: 0,
      isGL2: true,
      _contextLost: false,
      gpu: 'ANGLE (NVIDIA GeForce RTX 4070 Direct3D11)',
      map: { id: 'dust', name: '沙暴遗迹', weather: 'dust' },
      opts: { mode: 'comp', map: 'dust', mutators: ['hsonly'], sameLoadout: false, lowGrav: false },
      renderer: {
        domElement: gameCanvas,
        info: {
          render: { calls: 84, triangles: 41250 },
          memory: { geometries: 120, textures: 38 },
        },
      },
      showClickToPlayPill(msg: string) {
        clickToPlayCalls.push(msg);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  const netCode = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'net.js'), 'utf8');
  const gameCode = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'game.js'), 'utf8');
  const fbCode = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'feedback.js'), 'utf8');

  vm.runInContext(netCode, ctx, { filename: 'net.js' });
  vm.runInContext(gameCode, ctx, { filename: 'game.js' });
  vm.runInContext(fbCode, ctx, { filename: 'feedback.js' });

  return {
    ctx,
    sandbox,
    elements,
    storage,
    createdDownloads,
    copiedTexts,
    touchVisibilityCalls,
    clickToPlayCalls,
    keyboardLockCalls,
    encodeAttempts,
    setFullscreen(on: boolean) {
      fullscreenActive = !!on;
    },
    getPointerUnlockCalls: () => pointerUnlockCalls,
    advanceClock(ms: number) {
      clockMs += ms;
    },
    emitWindow(type: string, ev: unknown) {
      for (const fn of windowListeners[type] || []) fn(ev);
    },
    emitDocument(type: string, ev: unknown) {
      for (const fn of documentListeners[type] || []) fn(ev);
    },
    FeedbackReporter: (sandbox as { FeedbackReporter: Record<string, (...args: unknown[]) => unknown> }).FeedbackReporter,
  };
}

describe('E07 Frontend — Issue Feedback UI & Real Live Player State Capture/Upload', () => {
  it('captures authentic lobby (out-of-match) runtime state with real frame ring FPS/P95 and zero fake player stats', () => {
    const env = createE07Vm();
    const FB = env.FeedbackReporter;
    FB.resetState!();

    // Feed 40 real frame durations (37 normal at 16.6ms + 3 spikes >= 27.5ms so p95 hits 27.5ms)
    for (let i = 0; i < 37; i++) FB.recordFrame!(16.6);
    FB.recordFrame!(27.5);
    FB.recordFrame!(28.0);
    FB.recordFrame!(28.4);

    const state = FB.captureState!() as Record<string, any>;
    expect(state.match.inMatch).toBe(false);
    expect(state.match.mode).toBe('comp');
    expect(state.match.map).toBe('dust');
    expect(state.match.phase).toBe('lobby');
    expect(state.match.isOnline).toBe(false);
    expect(state.match.roomCodeMasked).toBeNull();
    expect(state.match.mutators).toEqual(['hsonly']);
    expect(state.player).toBeNull();

    // Real frame ring stats (not hardcoded 60)
    expect(state.client.frameSamples).toBe(40);
    expect(state.client.fps).toBeGreaterThan(55);
    expect(state.client.fps).toBeLessThan(61);
    expect(state.client.p95Ms).toBeGreaterThanOrEqual(27.5);
    expect(state.client.drawCalls).toBe(84);
    expect(state.client.triangles).toBe(41250);
    expect(state.client.geometries).toBe(120);
    expect(state.client.textures).toBe(38);
    expect(state.client.isWebGL2).toBe(true);
    expect(state.client.gpu).toContain('RTX 4070');
    expect(state.pagePath).toBe('/sandstorm/index.html');
    // Query token from location.href must never leak
    expect(JSON.stringify(state)).not.toContain('SHOULD_NOT_APPEAR');
  });

  it('captures authentic in-match solo/host state via Game.getDebugState() & NetHost.getDebugState() with masked roomCode', () => {
    const env = createE07Vm();
    const FB = env.FeedbackReporter;
    FB.resetState!();

    const state = vm.runInContext(
      `(() => {
        const g = Object.create(Game.prototype);
        g.time = 42.5;
        g.opts = { mode: 'comp', map: 'neon_roof', lowGrav: false, sameLoadout: true, kitVersion: 1 };
        g.mut = { hsonly: true, pistol: false, sniper: false, scout: false, nadefest: false, vampire: false, bighead: false, randomgun: false };
        g.map = { id: 'neon_roof' };
        g.mode = {
          id: 'comp',
          round: 4,
          phase: 'live',
          score: { CT: 2, T: 1 },
          timeLeft: () => 68.25,
          sameLoadout: { enabled: true, round: 4, kitId: 'rifle01', kitVersion: 1 },
          bomb: {
            planted: true,
            dropped: false,
            exploded: false,
            defused: false,
            site: 'A',
            timer: 31.42,
            pos: new THREE.Vector3(12.34, 1.05, -7.89),
          },
        };
        g.player = {
          id: 1,
          pid: 101,
          name: '房主阿尔法',
          team: 'CT',
          alive: true,
          hp: 84,
          armor: 92,
          helmet: true,
          money: 3450,
          pos: new THREE.Vector3(4.12, 0.0, -3.56),
          vel: new THREE.Vector3(2.4, 0, -1.1),
          yaw: 1.57,
          pitch: -0.08,
          onGround: true,
          ducked: false,
          sliding: true,
          scoped: 1,
          slot: 'primary',
          weapon: { id: 'ak47', mag: 21, reserve: 90 },
          reloading: false,
          drawEnd: 43.1,
          planting: false,
          defusing: true,
          inv: {
            primary: { id: 'ak47' },
            secondary: { id: 'usp' },
            knife: { id: 'butterfly' },
            zeus: { id: 'zeus' },
            c4: false,
            defuser: true,
            nades: { he: 1, flash: 2, smoke: 1, molotov: 0, decoy: 0 },
          },
        };
        const remotePeer = { id: 2, pid: 202, team: 'T', alive: true, isBot: false, remote: true, ping: 44 };
        const botPeer = { id: 3, pid: 0, team: 'T', alive: true, isBot: true, remote: false };
        const deadBot = { id: 4, pid: 0, team: 'CT', alive: false, isBot: true, remote: false };
        g.actors = [g.player, remotePeer, botPeer, deadBot];
        g.drops = [{ nid: 7, inst: { id: 'awp' } }, { nid: 8, inst: { id: 'deagle' } }];
        g._dropVer = 11;
        g._dropSeq = 8;
        g._dropFullVer = 11;
        g.world = { getBrokenBreakableIds: () => ['glass_a', 'vent_b', 'glass_c'] };
        g.contextTarget = { kind: 'gun', dropId: 7, wid: 'awp', label: '交换 AWP' };

        const hostConn = {
          id: 101,
          ok: true,
          roomCode: 'SAND99',
          p2pCounts: () => ({ total: 1, direct: 1, turn: 0 }),
          sendToFast() {},
          sendTo() {},
        };
        const nh = new NetHost(hostConn);
        nh.attach(g);
        nh.snapSeq = 128;
        nh.jitterMs = 6;
        nh.lossPct = 0.8;
        nh.onMessage(202, { t: 'pi', c: 1234 });
        g.net = nh;

        Lobby.roomCode = 'SAND99';
        Lobby.region = 'apac';
        Lobby.role = 'host';
        Lobby.spectators = [{ pid: 303 }];
        window.__engine.game = g;
        return FeedbackReporter.captureState();
      })()`,
      env.ctx,
    ) as Record<string, any>;

    expect(state.match).toMatchObject({
      inMatch: true,
      mode: 'comp',
      map: 'neon_roof',
      round: 4,
      phase: 'live',
      scoreCT: 2,
      scoreT: 1,
      timeLeft: 68.25,
      isOnline: true,
      role: 'host',
      roomCodeMasked: 'SA**99',
      region: 'apac',
      sameLoadout: true,
      kitId: 'rifle01',
      kitVersion: 1,
      mutators: ['hsonly'],
    });
    // Raw room code must never appear in serialized state
    expect(JSON.stringify(state)).not.toContain('SAND99');

    expect(state.player).toMatchObject({
      id: 1,
      pid: 101,
      name: '房主阿尔法',
      team: 'CT',
      alive: true,
      hp: 84,
      armor: 92,
      helmet: true,
      money: 3450,
      pos: [4.12, 0, -3.56],
      vel: [2.4, 0, -1.1],
      onGround: true,
      sliding: true,
      scoped: 1,
      slot: 'primary',
      weaponId: 'ak47',
      mag: 21,
      reserve: 90,
      reloading: false,
      switching: true,
      defusing: true,
    });
    expect(state.player.inv).toMatchObject({
      primary: 'ak47',
      secondary: 'usp',
      knife: 'butterfly',
      zeus: true,
      defuser: true,
      nades: { he: 1, flash: 2, smoke: 1, molotov: 0, decoy: 0 },
    });

    expect(state.worldSync).toMatchObject({
      dropVer: 11,
      dropSeq: 8,
      dropsCount: 2,
      breakablesBrokenCount: 3,
      botCount: 2,
      actorCount: 4,
      aliveCT: 1,
      aliveT: 2,
      bombState: 'planted',
      bombSite: 'A',
      bombTimer: 31.42,
      bombPos: [12.34, 1.05, -7.89],
      contextTarget: { kind: 'gun', dropId: 7, wid: 'awp', label: '交换 AWP' },
    });
    expect(state.worldSync.net).toMatchObject({
      connected: true,
      isHost: true,
      transport: 'p2p',
      rtt: 44,
      jitter: 6,
      loss: 0.8,
      snapSeq: 128,
      peerCount: 1,
      spectatorCount: 1,
    });
    expect(typeof state.worldSync.net.lastRxAgeMs).toBe('number');
    expect(state.worldSync.net.lastRxAgeMs).toBeGreaterThanOrEqual(0);
  });

  it('captures live NetClient guest & spectator telemetry including real lastRxAgeMs', () => {
    const env = createE07Vm();
    const FB = env.FeedbackReporter;
    FB.resetState!();

    const guestState = vm.runInContext(
      `(() => {
        const g = Object.create(Game.prototype);
        g.opts = { mode: 'wingman', map: 'mirage' };
        g.map = { id: 'mirage' };
        g.mode = { id: 'wingman', round: 2, phase: 'freeze', score: { CT: 1, T: 0 } };
        g.actors = [];
        g.drops = [];
        g.spectatorOnly = true;
        const conn = {
          id: 209,
          ok: true,
          transport: 'turn',
          roomCode: 'WING77',
          peers: new Map([[101, {}]]),
          send() {},
          sendFast() {},
        };
        const nc = new NetClient(conn, { spec: true });
        nc.attach(g);
        nc.rtt = 58;
        nc.jitterMs = 9;
        nc.lossPct = 1.6;
        nc.lastSnapSq = 412;
        nc.onMessage(101, { t: 'ctr', a: ['hello'] });
        g.net = nc;
        window.__engine.game = g;
        Lobby.roomCode = 'WING77';
        Lobby.role = 'spec';
        return FeedbackReporter.captureState();
      })()`,
      env.ctx,
    ) as Record<string, any>;

    expect(guestState.match.role).toBe('spectator');
    expect(guestState.match.roomCodeMasked).toBe('WI**77');
    expect(guestState.worldSync.net).toMatchObject({
      connected: true,
      isHost: false,
      isSpectator: true,
      transport: 'turn',
      rtt: 58,
      jitter: 9,
      loss: 1.6,
      snapSeq: 412,
      peerCount: 1,
    });
    expect(guestState.worldSync.net.lastRxAgeMs).toBe(0);
    env.advanceClock(250);
    const laterState = FB.captureState!() as Record<string, any>;
    expect(laterState.worldSync.net.lastRxAgeMs).toBe(250);
  });

  it('bounds runtime error ring (max 25) and recent event ring (max 40) across window errors and rejections', () => {
    const env = createE07Vm();
    const FB = env.FeedbackReporter;
    FB.resetState!();

    for (let i = 1; i <= 30; i++) {
      env.emitWindow('error', {
        message: `Render fault #${i}`,
        filename: 'https://lvtushouji.xyz/sandstorm/js/main.js?secret=123',
        lineno: i,
        colno: 7,
      });
    }
    env.emitWindow('unhandledrejection', { reason: new Error('Promise boom #31') });

    for (let i = 1; i <= 52; i++) {
      FB.recordEvent!('net_event_' + i, { seq: i });
    }

    const state = FB.captureState!() as Record<string, any>;
    expect(state.runtimeErrors).toHaveLength(25);
    expect(state.runtimeErrors[0].message).toBe('Render fault #7');
    expect(state.runtimeErrors[24].source).toBe('unhandledrejection');
    expect(state.runtimeErrors[24].message).toBe('Promise boom #31');
    // Query string stripped from error filename
    expect(JSON.stringify(state.runtimeErrors)).not.toContain('secret=123');

    expect(state.recentEvents).toHaveLength(40);
    expect(state.recentEvents[0].type).toBe('net_event_13');
    expect(state.recentEvents[39].type).toBe('net_event_52');
  });

  it('recursively redacts sensitive keys/patterns and enforces <= 64KB UTF-8 payload cap', () => {
    const env = createE07Vm();
    const FB = env.FeedbackReporter;
    FB.resetState!();

    const dirty = {
      token: 'tok_live_123456',
      password: 'my-secret-password',
      passwd: 'legacy-password',
      cookie: 'session=abc123',
      authorization: 'Bearer abcdef1234567890',
      secret: 's3cr3t',
      session: 'sess_xyz',
      email: 'pilot@example.com',
      csrf: 'csrf_999',
      turnToken: 'turn_tok_777',
      archiveToken: 'arch_tok_888',
      reconnectToken: 'reconn_tok_555',
      nested: {
        note: 'Auth Bearer superSecretToken999 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signature12345 from user@test.dev',
        safeMetric: 144,
      },
    };
    const cleaned = FB.redactSensitiveDeep!(dirty) as Record<string, any>;
    const serialized = JSON.stringify(cleaned);
    for (const leaked of [
      'tok_live_123456',
      'my-secret-password',
      'legacy-password',
      'session=abc123',
      'abcdef1234567890',
      's3cr3t',
      'sess_xyz',
      'pilot@example.com',
      'csrf_999',
      'turn_tok_777',
      'arch_tok_888',
      'reconn_tok_555',
      'superSecretToken999',
      'eyJhbGciOiJIUzI1NiJ9',
      'user@test.dev',
    ]) {
      expect(serialized).not.toContain(leaked);
    }
    expect(cleaned.nested.safeMetric).toBe(144);
    expect(cleaned.token).toBe('[REDACTED]');
    expect(cleaned.turnToken).toBe('[REDACTED]');

    // Oversized state with huge events must be trimmed strictly below 64KB
    const hugeState = {
      capturedAt: new Date().toISOString(),
      match: { inMatch: true, mode: 'comp', map: 'dust', isOnline: false },
      client: { fps: 120 },
      worldSync: { net: { connected: false, rtt: null } },
      recentEvents: Array.from({ length: 40 }, (_, idx) => ({
        t: '2026-12-20T00:00:00Z',
        type: 'bulk_' + idx,
        detail: { blob: 'X'.repeat(1900) },
      })),
      runtimeErrors: Array.from({ length: 25 }, (_, idx) => ({
        t: '2026-12-20T00:00:00Z',
        source: 'err_' + idx,
        message: 'Y'.repeat(1500),
      })),
    };
    const capped = FB.enforceStateSizeLimit!(hugeState) as { state: Record<string, any>; bytes: number; truncated: boolean };
    expect(capped.truncated).toBe(true);
    expect(capped.bytes).toBeLessThanOrEqual(64 * 1024);
    expect(new TextEncoder().encode(JSON.stringify(capped.state)).byteLength).toBeLessThanOrEqual(64 * 1024);
  });

  it('captures compressed canvas screenshot and gracefully falls back to null when missing or tainted', async () => {
    const okEnv = createE07Vm({ canvasMode: 'ok' });
    const shot = (await okEnv.FeedbackReporter.captureScreenshot!({ immediate: true })) as string | null;
    expect(shot).toMatch(/^data:image\/(webp|jpeg|png);base64,/);
    expect((shot || '').length).toBeLessThanOrEqual(340 * 1024);

    const taintedEnv = createE07Vm({ canvasMode: 'tainted' });
    const taintedShot = await taintedEnv.FeedbackReporter.captureScreenshot!({ immediate: true });
    expect(taintedShot).toBeNull();

    const missingEnv = createE07Vm({ canvasMode: 'missing' });
    const missingShot = await missingEnv.FeedbackReporter.captureScreenshot!({ immediate: true });
    expect(missingShot).toBeNull();
  });

  it('supports local file upload, Ctrl+V paste, drag-drop, iterative compression <=340 KiB, and backend 360 KiB parity', async () => {
    const env = createE07Vm({
      canvasMode: 'ladder',
      decodeImage: () => ({ width: 2560, height: 1440 }),
    });
    const FB = env.FeedbackReporter;
    FB.resetState!();
    FB.init!();
    FB.open!({ immediateShot: true });

    // 1. Local file upload scales 2560x1440 -> 1280x720 and steps down quality until <= 340 KiB (~220 KiB)
    const localPng = { name: 'lobby-error.png', type: 'image/png', size: 1_200_000 };
    const uploadRes = (await FB.attachImageFile!(localPng, 'file')) as {
      ok: boolean;
      dataUrl: string;
      meta: { source: string; sourceLabel: string; width: number; height: number; chars: number };
    };
    expect(uploadRes.ok).toBe(true);
    expect(uploadRes.meta).toMatchObject({
      source: 'file',
      sourceLabel: '本地上传',
      width: 1280,
      height: 720,
    });
    // Must have tried high quality first (>340 KiB) and stepped down cleanly to ~220 KiB (>64 KiB, <=340 KiB)
    expect(env.encodeAttempts.some((a) => a.quality >= 0.8)).toBe(true);
    expect(uploadRes.dataUrl.length).toBeGreaterThan(64 * 1024);
    expect(uploadRes.dataUrl.length).toBeLessThanOrEqual(340 * 1024);
    expect(env.elements.get('fbShotSource')!.textContent).toBe('本地上传');
    expect(env.elements.get('fbShotMeta')!.textContent).toContain('1280×720');
    expect(env.elements.get('fbShotMeta')!.textContent).toContain('图像');
    expect(env.elements.get('fbShotMeta')!.textContent).toContain('编码');
    expect(uploadRes.meta).toHaveProperty('dataUrlChars', uploadRes.dataUrl.length);
    expect((uploadRes.meta as unknown as { decodedBytes: number }).decodedBytes).toBeGreaterThan(0);
    expect((uploadRes.meta as unknown as { decodedBytes: number }).decodedBytes).toBeLessThanOrEqual(255 * 1024);
    expect(env.elements.get('btnFbClearShot')!.disabled).toBe(false);

    // 2. Submitting large (~220 KiB) UI screenshot passes real backend validateAndSanitizeFeedbackPayload (360 KiB cap)
    env.elements.get('fbSummary')!.value = '大厅错误提示窗清晰截图上报测试';
    let sentBody: unknown = null;
    const submitRes = (await FB.submit!({
      fetch: async (_url: string, init: RequestInit) => {
        sentBody = JSON.parse(String(init.body));
        return {
          ok: true,
          status: 201,
          async json() {
            return {
              ok: true,
              reportId: 'FB-20261220-SHOT01',
              reporterToken: '00112233445566778899aabbccddeeff',
              createdAt: '2026-12-20T12:00:00.000Z',
              errorCount: 0,
            };
          },
        };
      },
    })) as { ok: boolean };
    expect(submitRes.ok).toBe(true);
    const parity = validateAndSanitizeFeedbackPayload(sentBody);
    expect(parity.ok).toBe(true);
    if (parity.ok) {
      expect(parity.value.screenshotDataUrl).toBe(uploadRes.dataUrl);
      expect((parity.value.screenshotDataUrl || '').length).toBeGreaterThan(64 * 1024);
      expect((parity.value.screenshotDataUrl || '').length).toBeLessThanOrEqual(360 * 1024);
    }

    // 3. Refreshing state preserves manual uploaded screenshot instead of clobbering with canvas
    await FB.refreshState!({ immediateShot: true });
    expect((FB.getScreenshotMeta!() as { source: string }).source).toBe('file');

    // 4. Ctrl+V paste with plain text only MUST NOT call preventDefault or overwrite existing screenshot
    let textPrevented = false;
    env.emitDocument('paste', {
      preventDefault() {
        textPrevented = true;
      },
      clipboardData: {
        items: [{ kind: 'string', type: 'text/plain' }],
      },
    });
    expect(textPrevented).toBe(false);
    expect((FB.getScreenshotMeta!() as { source: string }).source).toBe('file');

    // 5. Ctrl+V paste with image item intercepts event and tags source as 'paste'
    let imgPrevented = false;
    const pastedWebp = { name: 'clip.webp', type: 'image/webp', size: 420_000 };
    env.emitDocument('paste', {
      preventDefault() {
        imgPrevented = true;
      },
      clipboardData: {
        items: [
          { kind: 'string', type: 'text/plain' },
          { kind: 'file', type: 'image/webp', getAsFile: () => pastedWebp },
        ],
      },
    });
    expect(imgPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(FB.getScreenshotMeta!()).toMatchObject({ source: 'paste', sourceLabel: '剪贴板粘贴' });
    expect(env.elements.get('fbShotSource')!.textContent).toBe('剪贴板粘贴');

    // 6. Drag & drop updates dragover visual state and attaches with source 'drop'
    const dropzone = env.elements.get('fbShotDropzone')!;
    dropzone.dispatchEvent('dragenter', { preventDefault() {} });
    expect(dropzone.classList.contains('is-dragover')).toBe(true);
    dropzone.dispatchEvent('drop', {
      preventDefault() {},
      dataTransfer: {
        files: [{ name: 'hud-glitch.jpg', type: 'image/jpeg', size: 650_000 }],
      },
    });
    expect(dropzone.classList.contains('is-dragover')).toBe(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(FB.getScreenshotMeta!()).toMatchObject({ source: 'drop', sourceLabel: '拖拽上传' });
    expect(env.elements.get('fbShotSource')!.textContent).toBe('拖拽上传');

    // 7. Clearing screenshot resets state and clicking capture switches back to auto canvas
    FB.clearScreenshot!();
    expect(FB.getScreenshotMeta!()).toMatchObject({ hasScreenshot: false, source: null });
    expect(env.elements.get('fbIncludeShot')!.checked).toBe(false);
    expect(env.elements.get('btnFbClearShot')!.disabled).toBe(true);
    expect(env.elements.get('fbShotPreviewWrap')!.classList.contains('hidden')).toBe(true);

    const capRes = (await FB.captureCanvasToPreview!({ immediate: true, announce: true })) as {
      ok: boolean;
      meta: { source: string; sourceLabel: string };
    };
    expect(capRes.ok).toBe(true);
    expect(capRes.meta).toMatchObject({ source: 'canvas', sourceLabel: '自动游戏画布' });
    expect(env.elements.get('fbIncludeShot')!.checked).toBe(true);
    expect(env.elements.get('fbShotSource')!.textContent).toBe('自动游戏画布');
  });

  it('rejects SVG, non-image MIME files, and unreadable images without wiping form draft or existing screenshot', async () => {
    const env = createE07Vm({ canvasMode: 'ok' });
    const FB = env.FeedbackReporter;
    FB.resetState!();
    FB.init!();
    FB.open!({ immediateShot: true });

    env.elements.get('fbSummary')!.value = '保留草稿测试摘要';
    const validRes = (await FB.attachImageFile!({ name: 'ok.png', type: 'image/png', size: 12_000 }, 'file')) as { ok: boolean };
    expect(validRes.ok).toBe(true);

    // Reject SVG by MIME
    const svgRes = (await FB.attachImageFile!({ name: 'evil.svg', type: 'image/svg+xml', size: 2048 }, 'file')) as {
      ok: boolean;
      error: string;
    };
    expect(svgRes.ok).toBe(false);
    expect(svgRes.error).toContain('SVG');

    // Reject SVG by extension even with empty MIME
    const svgExtRes = (await FB.attachImageFile!({ name: 'disguised.svgz', type: '', size: 1024 }, 'drop')) as {
      ok: boolean;
      error: string;
    };
    expect(svgExtRes.ok).toBe(false);
    expect(svgExtRes.error).toContain('SVG');

    // Reject non-image MIME
    const txtRes = (await FB.attachImageFile!({ name: 'notes.txt', type: 'text/plain', size: 128 }, 'drop')) as {
      ok: boolean;
      error: string;
    };
    expect(txtRes.ok).toBe(false);
    expect(txtRes.error).toContain('PNG');

    // Reject corrupted/unreadable image
    const badRes = (await FB.attachImageFile!(
      { name: 'broken.png', type: 'image/png', size: 4096, _dataUrl: 'data:image/png;base64,CORRUPT' },
      'file',
    )) as { ok: boolean; error: string };
    expect(badRes.ok).toBe(false);
    expect(badRes.error).toContain('读取失败');

    // Existing form draft and previously attached valid screenshot remain completely intact
    expect(env.elements.get('fbSummary')!.value).toBe('保留草稿测试摘要');
    expect(FB.getScreenshotMeta!()).toMatchObject({ hasScreenshot: true, source: 'file' });
  });

  it('uploads valid backend-compatible payload with CSRF token, displays reportId, persists history, and handles offline fallback cleanly', async () => {
    const env = createE07Vm({ canvasMode: 'ok' });
    const FB = env.FeedbackReporter;
    FB.resetState!();
    FB.init!();

    // Simulate authenticated user with CSRF token
    (env.sandbox as Record<string, any>).SandstormAccount = {
      isAuthenticated: () => true,
      getDisplayName: () => '银河突击手',
      getCsrfToken: () => 'csrf_token_live_abc',
      ensureCsrfToken: async () => 'csrf_token_live_abc',
      refreshCsrfToken: async () => 'csrf_token_live_abc',
    };
    for (let i = 0; i < 10; i++) FB.recordFrame!(10.0); // 100 fps real sample
    FB.recordError!('webgl', 'Shader warning sample');

    env.elements.get('fbCategory')!.value = 'render_flicker';
    env.elements.get('fbSeverity')!.value = 'high';
    env.elements.get('fbSummary')!.value = '星环地图边缘护条在高刷屏轻微闪烁';
    env.elements.get('fbDescription')!.value = '转身面向中桥时偶现一次，附带实时状态与截图。';
    env.elements.get('fbRepro')!.value = '1. 进入星环\n2. 跑至 3 号点快速转身';

    const calls: Array<{ url: string; init: RequestInit }> = [];
    const res = (await FB.submit!({
      fetch: async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 201,
          async json() {
            return {
              ok: true,
              reportId: 'FB-20261220-A1B2C3',
              reporterToken: 'deadbeef00112233445566778899aabb',
              createdAt: '2026-12-20T11:22:33.000Z',
              errorCount: 1,
            };
          },
        };
      },
    })) as { ok: boolean; data: { reportId: string } };

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/sandstorm/feedback');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.credentials).toBe('same-origin');
    expect((calls[0]!.init.headers as Record<string, string>)['X-Travel-CSRF']).toBe('csrf_token_live_abc');

    // Cross-check sent JSON against real backend shared validator!
    const sentPayload = JSON.parse(String(calls[0]!.init.body));
    const backendCheck = validateAndSanitizeFeedbackPayload(sentPayload);
    expect(backendCheck.ok).toBe(true);
    if (backendCheck.ok) {
      expect(backendCheck.value.category).toBe('render_flicker');
      expect(backendCheck.value.severity).toBe('high');
      expect(backendCheck.value.extracted.map).toBe('dust');
      expect(backendCheck.value.extracted.mode).toBe('comp');
      expect(backendCheck.value.extracted.fps).toBe(100);
      expect(backendCheck.value.extracted.errorCount).toBe(1);
      expect(backendCheck.value.screenshotDataUrl).toMatch(/^data:image\/(webp|jpeg|png);base64,/);
    }

    // UI shows reportId and persists history in localStorage
    expect(env.elements.get('fbReportId')!.textContent).toBe('FB-20261220-A1B2C3');
    expect(env.elements.get('fbSuccess')!.classList.contains('hidden')).toBe(false);
    const hist = FB.getHistory!() as Array<{ reportId: string; summary: string }>;
    expect(hist).toHaveLength(1);
    expect(hist[0]!.reportId).toBe('FB-20261220-A1B2C3');
    expect(hist[0]!.summary).toBe('星环地图边缘护条在高刷屏轻微闪烁');

    // Offline / network failure preserves draft and allows clipboard + file export
    const offlineRes = (await FB.submit!({
      fetch: async () => {
        throw new Error('Failed to fetch');
      },
    })) as { ok: boolean; offline?: boolean };
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.offline).toBe(true);
    expect(env.elements.get('fbSummary')!.value).toBe('星环地图边缘护条在高刷屏轻微闪烁');
    expect(env.elements.get('fbStatus')!.className).toContain('is-err');

    const copyRes = (await FB.copyDiagnostics!()) as { ok: boolean; text: string };
    expect(copyRes.ok).toBe(true);
    expect(env.copiedTexts).toHaveLength(1);
    expect(JSON.parse(copyRes.text).state.client.fps).toBe(100);

    const dlRes = FB.downloadDiagnostics!() as { ok: boolean; filename: string };
    expect(dlRes.ok).toBe(true);
    expect(dlRes.filename).toMatch(/^sandstorm-diagnostic-.*\.json$/);
    expect(env.createdDownloads).toHaveLength(1);
  });

  it('safely unlocks pointer, hides TouchHud on open, and restores non-blocking clickToPlay hint on close', () => {
    const env = createE07Vm();
    const FB = env.FeedbackReporter;
    FB.resetState!();
    FB.init!();

    // Simulate mid-match locked state
    (env.sandbox as Record<string, any>).__engine.game = { over: false, getDebugState: () => ({ match: { inMatch: true }, player: null, worldSync: {} }) };
    (env.sandbox as Record<string, any>).Input.locked = true;

    expect(FB.open!({ immediateShot: true })).toBe(true);
    expect(FB.isOpen!()).toBe(true);
    expect(env.elements.get('feedbackModal')!.classList.contains('hidden')).toBe(false);
    expect(env.getPointerUnlockCalls()).toBe(1);
    expect((env.sandbox as Record<string, any>).Input.locked).toBe(false);
    expect(env.elements.get('pause')!.classList.contains('hidden')).toBe(true);
    expect(env.touchVisibilityCalls[0]).toBe(false);
    expect(env.elements.get('fbSummary')!.focused).toBe(true);

    expect(FB.close!()).toBe(true);
    expect(FB.isOpen!()).toBe(false);
    expect(env.elements.get('feedbackModal')!.classList.contains('hidden')).toBe(true);
    expect(env.clickToPlayCalls).toHaveLength(1);
    expect(env.clickToPlayCalls[0]).toContain('回战');
  });

  it('verifies static wiring across index.html, style.css, main.js, and strict IIFE isolation in feedback.js', () => {
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(SANDSTORM_DIR, 'css', 'style.css'), 'utf8');
    const mainJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'main.js'), 'utf8');
    const fbJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'feedback.js'), 'utf8');

    // index.html has buttons, modal, script tag before main.js, and zero duplicate IDs
    for (const domId of [
      'btnFeedback',
      'btnPauseFeedback',
      'feedbackModal',
      'fbForm',
      'fbCategory',
      'fbSeverity',
      'fbSummary',
      'fbDescription',
      'fbRepro',
      'fbIncludeShot',
      'fbShotDropzone',
      'fbShotFile',
      'btnFbCaptureCanvas',
      'btnFbUploadShot',
      'btnFbClearShot',
      'fbShotSource',
      'fbStatePreview',
      'btnFbRefresh',
      'btnFbCopyJson',
      'btnFbDownloadJson',
      'btnFbSubmit',
      'fbSuccess',
      'fbReportId',
    ]) {
      expect(html, `missing #${domId}`).toContain(`id="${domId}"`);
    }
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html.indexOf('<script src="js/feedback.js"></script>')).toBeGreaterThan(
      html.indexOf('<script src="js/game.js"></script>'),
    );
    expect(html.indexOf('<script src="js/feedback.js"></script>')).toBeLessThan(
      html.indexOf('<script src="js/main.js"></script>'),
    );

    // feedback.js is a strict IIFE exposing only FeedbackReporter (no top-level leaked helper declarations)
    expect(fbJs).toMatch(/^\s*'use strict';[\s\S]*\(function\s*\(global\)\s*\{/);
    expect(fbJs).toContain('global.FeedbackReporter = FeedbackReporter;');
    expect(fbJs).not.toMatch(/^(?:function|const|let|var)\s+/m);

    // main.js wires F8, Escape, Input.onUnlock guard, recordFrame, and post-render screenshot hook
    expect(mainJs).toContain("e.code === 'F8'");
    expect(mainJs).toContain('FeedbackReporter.toggle()');
    expect(mainJs).toContain('FeedbackReporter.isOpen()');
    expect(mainJs).toContain('FeedbackReporter.recordFrame');
    expect(mainJs).toContain('_onPostRenderCapture');

    // style.css defines #feedbackModal with safe-area insets, z-index above pause/settings/touch, solid 02af9438 backdrop (no blur), panel paint containment, dragover state, and 844x390 compact media query
    expect(html).toContain('id="fbShotHint"');
    expect(html).toContain('360 KiB');
    expect(html).toContain('368,640');
    expect(html).toContain('270 KiB');
    expect(mainJs).toContain('if (Input.locked) Input.unlock();');
    expect(css).toContain('#feedbackModal');
    expect(css).toMatch(/#feedbackModal\s*\{[\s\S]*z-index:\s*35;/);
    expect(css).toMatch(/#feedbackModal\s*\{[\s\S]*background:\s*rgba\(4,\s*6,\s*10,\s*0\.84\);/);
    expect(css).not.toMatch(/#feedbackModal\s*\{[^}]*backdrop-filter:/);
    expect(css).toMatch(/#feedbackModal\s+\.fb-panel\s*\{[\s\S]*contain:\s*layout style paint;/);
    expect(css).toContain('.fb-shot-dropzone.is-dragover');
    expect(css).toContain('.visually-hidden');
    expect(css).toContain('env(safe-area-inset-top');
    expect(css).toMatch(/@media\s*\(max-height:\s*440px\)[\s\S]*#feedbackModal/);
  });

  it('Finding #42: proves 3-entrypoint (file/paste/drop) auto-compression of >360 KiB 1920x1080 images, exact 368,640 vs 368,641 char boundary, and decoded byte reporting', async () => {
    const env = createE07Vm({
      canvasMode: 'ladder',
      toBlobMode: 'async',
      decodeImage: () => ({ width: 1920, height: 1080 }),
    });
    const FB = env.FeedbackReporter;
    FB.resetState!();
    FB.init!();
    FB.open!({ immediateShot: true });

    // All three entrypoints receive >360 KiB original 1920x1080 images and compress to <=340 KiB Data URL (<=255 KiB decoded) with width >= 640px
    const entryCases: Array<{
      entry: 'file' | 'paste' | 'drop';
      label: string;
      file: { name: string; type: string; size: number };
    }> = [
      { entry: 'file', label: '本地上传', file: { name: 'orig-1080p.png', type: 'image/png', size: 1_850_000 } },
      { entry: 'paste', label: '剪贴板粘贴', file: { name: 'clip-1080p.jpeg', type: 'image/jpeg', size: 620_000 } },
      { entry: 'drop', label: '拖拽上传', file: { name: 'drop-1080p.webp', type: 'image/webp', size: 540_000 } },
    ];

    const waitForSource = async (expectedSource: string, timeoutMs = 1500) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const cur = FB.getScreenshotMeta!() as { hasScreenshot: boolean; source: string | null };
        if (cur.hasScreenshot && cur.source === expectedSource) return;
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    for (const tc of entryCases) {
      if (tc.entry === 'file') {
        const fileEl = env.elements.get('fbShotFile')!;
        fileEl.files = [tc.file];
        fileEl.dispatchEvent('change');
      } else if (tc.entry === 'paste') {
        env.emitDocument('paste', {
          preventDefault() {},
          clipboardData: {
            items: [{ kind: 'file', type: tc.file.type, getAsFile: () => tc.file }],
          },
        });
      } else {
        const dropzone = env.elements.get('fbShotDropzone')!;
        dropzone.dispatchEvent('drop', {
          preventDefault() {},
          dataTransfer: { files: [tc.file] },
        });
      }
      await waitForSource(tc.entry);

      const meta = FB.getScreenshotMeta!() as {
        hasScreenshot: boolean;
        source: string;
        sourceLabel: string;
        width: number;
        height: number;
        chars: number;
        dataUrlChars: number;
        decodedBytes: number;
      };
      expect(meta.hasScreenshot, `entrypoint=${tc.entry}`).toBe(true);
      expect(meta.source).toBe(tc.entry);
      expect(meta.sourceLabel).toBe(tc.label);
      expect(meta.width).toBeGreaterThanOrEqual(640);
      expect(meta.width).toBeLessThanOrEqual(1280);
      expect(meta.dataUrlChars).toBe(meta.chars);
      expect(meta.dataUrlChars).toBeLessThanOrEqual(340 * 1024);
      expect(meta.decodedBytes).toBeLessThanOrEqual(255 * 1024);
      expect(meta.decodedBytes).toBeGreaterThan(100 * 1024);
      expect(env.elements.get('fbShotMeta')!.textContent).toMatch(/1280×720 · 图像 \d+(\.\d+)? KiB \(编码 \d+(\.\d+)? KiB\)/);
    }

    // Reject >20 MiB original file cleanly across entrypoints with consistent 20 MiB hint
    const over20MiB = (await FB.attachImageFile!(
      { name: 'raw-4k.png', type: 'image/png', size: 20 * 1024 * 1024 + 1 },
      'file',
    )) as { ok: boolean; error: string };
    expect(over20MiB.ok).toBe(false);
    expect(over20MiB.error).toContain('20 MiB');

    // Reject image that remains >340 KiB after full compression ladder with clear contract hint
    const impossibleEnv = createE07Vm({
      canvasMode: 'oversized-all',
      toBlobMode: 'async',
      decodeImage: () => ({ width: 1920, height: 1080 }),
    });
    const impossibleRes = (await impossibleEnv.FeedbackReporter.attachImageFile!(
      { name: 'noise.png', type: 'image/png', size: 2_000_000 },
      'drop',
    )) as { ok: boolean; error: string };
    expect(impossibleRes.ok).toBe(false);
    expect(impossibleRes.error).toContain('340 KiB');
    expect(impossibleRes.error).toContain('360 KiB');

    // Exact 368,640 char Data URL PASS vs 368,641 char REJECT with both Data URL & decoded byte accounting
    const prefix = 'data:image/webp;base64,';
    const exactLimitShot = prefix + 'A'.repeat(368_640 - prefix.length);
    const overByOneShot = prefix + 'A'.repeat(368_641 - prefix.length);
    const baseState = { match: { inMatch: false, mode: 'comp', map: 'dust', isOnline: false }, client: { fps: 60 } };

    const passBoundary = validateAndSanitizeFeedbackPayload({
      category: 'render_flicker',
      severity: 'medium',
      summary: '临界 368,640 字符 Data URL 验收',
      state: baseState,
      screenshot: exactLimitShot,
    });
    expect(passBoundary.ok).toBe(true);
    if (passBoundary.ok) {
      expect(passBoundary.value.screenshotMeta?.dataUrlChars).toBe(368_640);
      expect(passBoundary.value.screenshotMeta?.decodedBytes).toBe(Math.floor((368_640 - prefix.length) * 3 / 4));
    }

    const rejectBoundary = validateAndSanitizeFeedbackPayload({
      category: 'render_flicker',
      severity: 'medium',
      summary: '超出 1 字符 368,641 字符 Data URL 拦截',
      state: baseState,
      screenshot: overByOneShot,
    });
    expect(rejectBoundary.ok).toBe(false);
    if (!rejectBoundary.ok) {
      expect(rejectBoundary.error).toContain('360 KiB');
      expect(rejectBoundary.error).toContain('368640');
      expect(rejectBoundary.error).toContain('270 KiB');
    }
  });

  it('Finding #26 (02af9438 parity): async toBlob encoding, null/unavailable toBlob fallback, WebP early-stop, and pause/fullscreen open-close input recovery', async () => {
    // 1. Async toBlob encoding path
    const asyncEnv = createE07Vm({ canvasMode: 'ok', toBlobMode: 'async' });
    const asyncShot = (await asyncEnv.FeedbackReporter.captureScreenshot!({ immediate: true })) as string | null;
    expect(asyncShot).toMatch(/^data:image\/webp;base64,/);
    expect(asyncEnv.encodeAttempts.some((a) => a.via === 'toBlob')).toBe(true);
    expect(asyncEnv.encodeAttempts.some((a) => a.via === 'toDataURL')).toBe(false);

    // 2. Fallback to toDataURL when toBlob returns null
    const nullFallbackEnv = createE07Vm({ canvasMode: 'ok', toBlobMode: 'null-fallback' });
    const nullFallbackShot = (await nullFallbackEnv.FeedbackReporter.captureScreenshot!({ immediate: true })) as string | null;
    expect(nullFallbackShot).toMatch(/^data:image\/webp;base64,/);
    expect(nullFallbackEnv.encodeAttempts.some((a) => a.via === 'toBlob')).toBe(true);
    expect(nullFallbackEnv.encodeAttempts.some((a) => a.via === 'toDataURL')).toBe(true);

    // 3. Fallback when toBlob is unavailable
    const noBlobEnv = createE07Vm({ canvasMode: 'ok', toBlobMode: 'unavailable' });
    const noBlobShot = (await noBlobEnv.FeedbackReporter.captureScreenshot!({ immediate: true })) as string | null;
    expect(noBlobShot).toMatch(/^data:image\/webp;base64,/);
    expect(noBlobEnv.encodeAttempts.every((a) => a.via === 'toDataURL')).toBe(true);

    // 4. WebP unsupported browser early-stops WebP attempts and falls back cleanly to JPEG
    const noWebpEnv = createE07Vm({ canvasMode: 'ok', toBlobMode: 'webp-unsupported' });
    const jpegShot = (await noWebpEnv.FeedbackReporter.captureScreenshot!({ immediate: true })) as string | null;
    expect(jpegShot).toMatch(/^data:image\/jpeg;base64,/);
    const webpCalls = noWebpEnv.encodeAttempts.filter((a) => a.mime === 'image/webp');
    expect(webpCalls.length).toBe(1);

    // 5. Pause menu open/close: keeps pause underlying state, unlocks pointer & keyboardLock, restores pause focus on close without clickToPlay pill
    const pauseEnv = createE07Vm({ canvasMode: 'ok', toBlobMode: 'async' });
    const FB = pauseEnv.FeedbackReporter;
    FB.resetState!();
    FB.init!();
    pauseEnv.setFullscreen(true);
    (pauseEnv.sandbox as Record<string, any>).__engine.game = {
      over: false,
      getDebugState: () => ({ match: { inMatch: true }, player: null, worldSync: {} }),
    };
    (pauseEnv.sandbox as Record<string, any>).__engine.paused = true;
    (pauseEnv.sandbox as Record<string, any>).Input.locked = true;
    const pauseEl = pauseEnv.elements.get('pause')!;
    pauseEl.classList.remove('hidden');
    const triggerBtn = makeFakeEl('btnPauseFeedback', 'BUTTON');
    (pauseEnv.sandbox.document as { activeElement: unknown }).activeElement = triggerBtn;

    expect(FB.open!()).toBe(true);
    expect(pauseEl.classList.contains('under-modal')).toBe(true);
    expect(pauseEnv.getPointerUnlockCalls()).toBe(1);
    expect(pauseEnv.keyboardLockCalls).toEqual([false]);
    // Lazy JSON preview: stays empty while collapsed, renders when expanded
    expect(pauseEnv.elements.get('fbStatePreview')!.textContent).toBe('');
    pauseEnv.elements.get('btnFbTogglePreview')!.dispatchEvent('click');
    expect(pauseEnv.elements.get('fbStatePreview')!.textContent).toContain('"inMatch": true');

    expect(FB.close!()).toBe(true);
    expect(pauseEl.classList.contains('under-modal')).toBe(false);
    expect(triggerBtn.focused).toBe(true);
    expect(pauseEnv.clickToPlayCalls).toHaveLength(0);
    // Closing back to pause must NOT re-enable fullscreen keyboard lock yet
    expect(pauseEnv.keyboardLockCalls).toEqual([false]);

    // 6. Mid-match fullscreen open/close: defers capture, cancels pending hook on immediate close, and restores keyboardLock + clickToPlay pill
    (pauseEnv.sandbox as Record<string, any>).__engine.paused = false;
    pauseEl.classList.add('hidden');
    (pauseEnv.sandbox as Record<string, any>).Input.locked = true;
    (pauseEnv.sandbox as Record<string, any>).requestAnimationFrame = () => 1;
    expect(FB.open!()).toBe(true);
    expect(pauseEnv.keyboardLockCalls).toEqual([false, false]);
    // Close immediately before deferred capture fires
    expect(FB.close!()).toBe(true);
    expect((pauseEnv.sandbox as Record<string, any>).__engine._onPostRenderCapture ?? null).toBeNull();
    expect(pauseEnv.keyboardLockCalls).toEqual([false, false, true]);
    expect(pauseEnv.clickToPlayCalls).toHaveLength(1);
  });
});
