// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeNode(tag: string) {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const node: any = {
    tag,
    id: '',
    textContent: '',
    innerHTML: '',
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    children: [] as any[],
    parentNode: null,
    _className: '',
    get className() {
      return this._className || Array.from(classes).join(' ');
    },
    set className(v: string) {
      this._className = String(v || '');
      classes.clear();
      for (const c of this._className.split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add: (...cs: string[]) => { for (const c of cs) if (c) classes.add(c); node._className = Array.from(classes).join(' '); },
      remove: (...cs: string[]) => { for (const c of cs) classes.delete(c); node._className = Array.from(classes).join(' '); },
      toggle: (c: string, force?: boolean) => {
        const on = force !== undefined ? !!force : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        node._className = Array.from(classes).join(' ');
        return on;
      },
      contains: (c: string) => classes.has(c),
    },
    setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    appendChild(child: any) {
      child.parentNode = node;
      node.children.push(child);
      const g = globalThis as any;
      if (child.id && typeof g.__regEl === 'function') g.__regEl(child);
      return child;
    },
    prepend(child: any) {
      child.parentNode = node;
      node.children.unshift(child);
      return child;
    },
    replaceChildren(...items: any[]) {
      node.children = [];
      for (const it of items) node.appendChild(it);
    },
    remove() {
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
    },
    querySelectorAll() { return []; },
    get childElementCount() { return node.children.length; },
    get lastElementChild() { return node.children[node.children.length - 1] || null; },
  };
  return node;
}

function makeFakeAudioCtx() {
  const createdSources: any[] = [];
  const mkParam = (v = 0) => ({
    value: v,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    setTargetAtTime: () => {},
    cancelScheduledValues: () => {},
    cancelAndHoldAtTime: () => {},
  });
  const mkNode = () => ({ connect: () => {}, disconnect: () => {}, gain: mkParam(1), frequency: mkParam(440), Q: mkParam(1) });
  return {
    createdSources,
    ctx: {
      state: 'running',
      sampleRate: 44100,
      currentTime: 10,
      destination: {},
      listener: { setPosition: () => {}, setOrientation: () => {} },
      createBuffer: (ch: number, len: number, sr: number) => {
        const arr = new Float32Array(len);
        return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: () => arr, copyToChannel: (d: Float32Array) => arr.set(d) };
      },
      createBufferSource: () => {
        const s = {
          buffer: null,
          playbackRate: mkParam(1),
          loop: false,
          onended: null as any,
          stopped: false,
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: () => { s.stopped = true; },
        };
        createdSources.push(s);
        return s;
      },
      createGain: mkNode,
      createBiquadFilter: mkNode,
      createDynamicsCompressor: () => ({ ...mkNode(), threshold: mkParam(), knee: mkParam(), ratio: mkParam(), attack: mkParam(), release: mkParam() }),
      createConvolver: () => ({ connect: () => {}, disconnect: () => {}, buffer: null }),
      createPanner: () => ({ ...mkNode(), panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, rolloffFactor: 1, maxDistance: 10000, setPosition: () => {} }),
      createOscillator: () => ({ ...mkNode(), type: 'sine', start: () => {}, stop: () => {}, onended: null }),
      resume: async () => {},
    },
  };
}

function makeSandbox() {
  const byId = new Map<string, any>();
  const doc: any = {
    hidden: false,
    body: makeNode('body'),
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
    createElement: (t: string) => makeNode(t),
    getElementById: (id: string) => {
      if (!byId.has(id)) {
        const n = makeNode('div');
        n.id = id;
        byId.set(id, n);
      }
      return byId.get(id);
    },
    addEventListener: () => {},
    querySelectorAll: () => [],
  };
  const audioFake = makeFakeAudioCtx();
  const win: any = {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    document: doc,
    AudioContext: function () { return audioFake.ctx; },
    addEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  };
  const sandbox: any = {
    __regEl: (el: any) => { if (el && el.id) byId.set(el.id, el); },
    window: win,
    document: doc,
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
    Uint16Array,
    Uint32Array,
    Int32Array,
    JSON,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Settings: {
      data: {
        quality: 'high',
        leftHand: false,
        v8FeelFx: true,
        v8HeatShimmer: true,
        v8WallPullback: true,
        v8Dogtags: true,
        v8TopbarGear: true,
        v8Heartbeat: 'normal',
        v8LowStimAudio: false,
        v8ReducedMotion: false,
        muted: false,
        volume: 0.7,
        volSfx: 1,
        volAmb: 0.5,
        volUi: 0.8,
        hitmarker: true,
      },
      onChange: () => {},
      save: () => {},
    },
    Input: {
      codeFor: (k: string) => (k === 'use' ? 'KeyE' : k === 'buy' ? 'KeyB' : ''),
      locked: false,
      softActive: false,
      mouse: {},
      mPressed: {},
      mReleased: {},
      down: new Set(),
      pressed: new Set(),
    },
    KillcamMVP: { isPlaying: () => false },
    Sound: null as any,
    Effects: null as any,
    ViewModel: null as any,
    HUD: null as any,
    TouchHud: { setUseContext: () => {}, isTouchDevice: () => false },
    _audioFake: audioFake,
  };
  sandbox.globalThis = sandbox;
  return { sandbox, ctx: vm.createContext(sandbox), byId, audioFake };
}

describe('SANDSTORM V8.0 Feel & Presentation Suite (G01–G12)', () => {
  let ctx: vm.Context;
  let sandbox: any;

  beforeAll(() => {
    const made = makeSandbox();
    ctx = made.ctx;
    sandbox = made.sandbox;
    const threeSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'lib/three.min.js'), 'utf8');
    vm.runInContext(threeSrc, ctx, { filename: 'three.min.js' });
    for (const file of ['js/core.js', 'js/weapons.js', 'js/audio.js', 'js/effects.js', 'js/viewmodel.js', 'js/hud.js']) {
      const code = fs.readFileSync(path.join(SANDSTORM_DIR, file), 'utf8');
      vm.runInContext(code, ctx, { filename: file });
    }
    vm.runInContext(`
      globalThis.__Sound = Sound;
      globalThis.__Effects = Effects;
      globalThis.__ViewModel = ViewModel;
      globalThis.__HUD = HUD;
      globalThis.__WEAPONS = WEAPONS;
    `, ctx);
    sandbox.Sound = sandbox.__Sound;
    sandbox.Effects = sandbox.__Effects;
    sandbox.ViewModel = sandbox.__ViewModel;
    sandbox.HUD = sandbox.__HUD;
    sandbox.WEAPONS = sandbox.__WEAPONS;
  });

  it('G01: calibrates shell profiles (P90 bottom, revolver none, bolt delays, elite dual) and surface clink mapping', () => {
    const res = vm.runInContext(`({
      p90: ViewModel.getShellProfile('p90'),
      rev: ViewModel.getShellProfile('revolver'),
      awp: ViewModel.getShellProfile('awp'),
      ssg: ViewModel.getShellProfile('ssg08'),
      nova: ViewModel.getShellProfile('nova'),
      elite: ViewModel.getShellProfile('elite'),
      ak: ViewModel.getShellProfile('ak47'),
      sMetal: Effects.shellSurfaceGroup('metal'),
      sShip: Effects.shellSurfaceGroup('ship_deck'),
      sWood: Effects.shellSurfaceGroup('wood'),
      sSand: Effects.shellSurfaceGroup('sand'),
      sStone: Effects.shellSurfaceGroup('concrete'),
    })`, ctx);
    expect(res.p90.mode).toBe('bottom');
    expect(res.p90.spdU).toBeLessThan(0);
    expect(res.rev.mode).toBe('none');
    expect(res.awp.mode).toBe('bolt');
    expect(res.awp.delay).toBeGreaterThan(0.15);
    expect(res.ssg.mode).toBe('bolt');
    expect(res.nova.mode).toBe('bolt');
    expect(res.elite.mode).toBe('dual');
    expect(res.ak.mode).toBe('instant');
    expect(res.sMetal).toBe('metal');
    expect(res.sShip).toBe('metal');
    expect(res.sWood).toBe('wood');
    expect(res.sSand).toBe('sand');
    expect(res.sStone).toBe('hard');
  });

  it('G01/G06/G10: registers material shell clinks, lamp_break, refined whiz, armor_break and enforces heartbeat lifecycle gating', () => {
    const res = vm.runInContext(`(() => {
      Sound.init();
      const hasAll = [
        'shell_clink_metal', 'shell_clink_hard', 'shell_clink_wood', 'shell_clink_sand',
        'lamp_break', 'whiz', 'armor_break', 'heart',
      ].every((n) => Sound.has(n));
      Sound.setCombatContext({ alive: true, defusing: false, killcam: false, matchEnded: false, paused: false });
      Settings.data.v8Heartbeat = 'normal';
      const s1 = Sound.play('heart', { vol: 0.5 });
      Settings.data.v8Heartbeat = 'off';
      const sOff = Sound.play('heart', { vol: 0.5 });
      Settings.data.v8Heartbeat = 'normal';
      Sound.setCombatContext({ alive: false, defusing: false, killcam: false, matchEnded: false, paused: false });
      const sDead = Sound.play('heart', { vol: 0.5 });
      Sound.setCombatContext({ alive: true, defusing: false, killcam: true, matchEnded: false, paused: false });
      const sKc = Sound.play('heart', { vol: 0.5 });
      Sound.setCombatContext({ alive: true, defusing: true, killcam: false, matchEnded: false, paused: false });
      const sDef = Sound.play('heart', { vol: 0.5 });
      Sound.stopAll();
      return { hasAll, s1: !!s1, s1Stopped: s1 ? s1.stopped : false, sOff, sDead, sKc, sDef: !!sDef };
    })()`, ctx);
    expect(res.hasAll).toBe(true);
    expect(res.s1).toBe(true);
    expect(res.s1Stopped).toBe(true);
    expect(res.sOff).toBeNull();
    expect(res.sDead).toBeNull();
    expect(res.sKc).toBeNull();
    expect(res.sDef).toBe(true);
  }, 60000);

  it('G02/G03/G04/G05: validates heat gain, GLSL pow() safety, reload classification, inspect angle clamps and wall pullback thresholds', () => {
    const res = vm.runInContext(`(() => {
      const heatKnife = ViewModel.heatGainFor(WEAPONS.knife);
      const heatAk = ViewModel.heatGainFor(WEAPONS.ak47);
      const heatZeus = ViewModel.heatGainFor(WEAPONS.zeus);
      const rel = {
        ak: ViewModel.classifyReload('ak47'),
        awp: ViewModel.classifyReload('awp'),
        p90: ViewModel.classifyReload('p90'),
        elite: ViewModel.classifyReload('elite'),
        rev: ViewModel.classifyReload('revolver'),
        aa12: ViewModel.classifyReload('aa12'),
        m249: ViewModel.classifyReload('m249'),
        nova: ViewModel.classifyReload('nova'),
      };
      let maxRx = 0, maxRy = 0, maxRz = 0;
      for (const [id, typ] of [['ak47', 'rifle'], ['p90', 'smg'], ['deagle', 'pistol'], ['awp', 'sniper'], ['m249', 'lmg'], ['elite', 'pistol']]) {
        for (let i = 0; i <= 20; i++) {
          const p = ViewModel.computeFirearmInspect(id, typ, i / 20, false);
          maxRx = Math.max(maxRx, Math.abs(p.rx));
          maxRy = Math.max(maxRy, Math.abs(p.ry));
          maxRz = Math.max(maxRz, Math.abs(p.rz));
        }
      }
      const wTh = {
        knife: ViewModel.wallThresholdFor('knife', 'knife'),
        pistol: ViewModel.wallThresholdFor('deagle', 'pistol'),
        smg: ViewModel.wallThresholdFor('mp9', 'smg'),
        rifle: ViewModel.wallThresholdFor('ak47', 'rifle'),
        barrett: ViewModel.wallThresholdFor('barrett', 'sniper'),
      };
      return { heatKnife, heatAk, heatZeus, rel, maxRx, maxRy, maxRz, wTh };
    })()`, ctx);
    expect(res.heatKnife).toBe(0);
    expect(res.heatZeus).toBe(0);
    expect(res.heatAk).toBeGreaterThan(0);
    expect(res.rel).toEqual({
      ak: 'rifle',
      awp: 'bolt_sniper',
      p90: 'smg_top',
      elite: 'dual',
      rev: 'revolver',
      aa12: 'drum_shotgun',
      m249: 'lmg',
      nova: 'shell_shotgun',
    });
    expect(res.maxRx).toBeLessThanOrEqual(0.52);
    expect(res.maxRy).toBeLessThanOrEqual(0.88);
    expect(res.maxRz).toBeLessThanOrEqual(0.75);
    expect(res.wTh.knife).toBe(0);
    expect(res.wTh.barrett).toBeGreaterThan(res.wTh.rifle);
    expect(res.wTh.rifle).toBeGreaterThan(res.wTh.pistol);

    // Ensure no unsafe GLSL pow() inside the heat shimmer shader code (strip comments first)
    const vmSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/viewmodel.js'), 'utf8');
    const shimmerSlice = vmSrc
      .slice(vmSrc.indexOf('fragmentShader: `', vmSrc.indexOf('buildHeatShimmer()')), vmSrc.indexOf('static heatGainFor'))
      .replace(/\/\/.*$/gm, '');
    expect(shimmerSlice).not.toMatch(/\bpow\s*\(/);
  });

  it('G07: caps kill dogtags at 5, deduplicates by eventId, differentiates shapes, handles achievements and blocks killcam replays', () => {
    const res = vm.runInContext(`(() => {
      HUD.clearV8Dogtags();
      const base = { matchId: 'm1', round: 3, killerId: 'p1', victimName: 'Bot', wid: 'ak47' };
      const a1 = HUD.onKillConfirm({ ...base, eventId: 'e1', flags: ['headshot'] });
      const dup = HUD.onKillConfirm({ ...base, eventId: 'e1', flags: ['headshot'] });
      const rep = HUD.onKillConfirm({ ...base, eventId: 'e_rep', isReplay: true, flags: ['wallbang'] });
      for (let i = 2; i <= 7; i++) {
        HUD.onKillConfirm({ ...base, eventId: 'e' + i, flags: i === 7 ? ['lastRound'] : ['wallbang'] });
      }
      const count = HUD.getV8DogtagCount();
      const tray = document.getElementById('hud').children.find((c) => c.id === 'v8DogtagTray') || document.body.children.find((c) => c.id === 'v8DogtagTray');
      const visibleCards = tray.children.filter((c) => !c.classList.contains('hidden'));
      const firstIco = visibleCards[0].children[0].innerHTML;
      const achDup = HUD.onAchievement({ matchId: 'm1', round: 3, type: 'last_bullet', eventId: 'ach_last_m1:3:e7' });
      const achDefuse = HUD.onAchievement({ matchId: 'm1', round: 3, type: 'clutch_defuse', title: '极限拆除' });
      const achDefuseDup = HUD.onAchievement({ matchId: 'm1', round: 3, type: 'clutch_defuse' });
      Settings.data.v8Dogtags = false;
      const offBlocked = HUD.onKillConfirm({ ...base, eventId: 'e_off', flags: [] });
      Settings.data.v8Dogtags = true;
      return { a1, dup, rep, count, visCount: visibleCards.length, hasSvg: firstIco.includes('<svg'), achDup, achDefuse, achDefuseDup, offBlocked };
    })()`, ctx);
    expect(res.a1).toBe(true);
    expect(res.dup).toBe(false);
    expect(res.rep).toBe(false);
    expect(res.count).toBe(5);
    expect(res.visCount).toBe(5);
    expect(res.hasSvg).toBe(true);
    expect(res.achDup).toBe(false);
    expect(res.achDefuse).toBe(true);
    expect(res.achDefuseDup).toBe(false);
    expect(res.offBlocked).toBe(false);
  });

  it('G08: formats A02 dropped gun ammo, empty-mag warning, unknown ammo fallback, touch labels and unrounded defuse ETA', () => {
    const res = vm.runInContext(`({
      full: HUD.formatContextPrompt({ kind: 'gun', wid: 'ak47', mag: 18, reserve: 90, ammoKnown: true }, { useKeyLabel: 'F' }),
      empty: HUD.formatContextPrompt({ kind: 'gun', wid: 'famas', mag: 0, reserve: 24, ammoKnown: true }, { useKeyLabel: 'E' }),
      unknown: HUD.formatContextPrompt({ kind: 'gun', wid: 'm4a4', ammoKnown: false }, { isTouch: true }),
      safe: HUD.formatContextPrompt({ kind: 'defuse', fuseSec: 7.4, requiredSec: 5.0, progressSec: 0 }, { useKeyLabel: 'E' }),
      critPos: HUD.formatContextPrompt({ kind: 'defuse', fuseSec: 5.04, requiredSec: 5.0, progressSec: 0 }, { useKeyLabel: 'E' }),
      critNeg: HUD.formatContextPrompt({ kind: 'defuse', fuseSec: 4.96, requiredSec: 5.0, progressSec: 0 }, { useKeyLabel: 'E' }),
      fail: HUD.formatContextPrompt({ kind: 'defuse', fuseSec: 4.1, requiredSec: 5.0, progressSec: 0 }, { useKeyLabel: 'E' }),
      holding: HUD.formatContextPrompt({ kind: 'defuse', fuseSec: 4.1, requiredSec: 5.0, progressSec: 2.0, holding: true }, { useKeyLabel: 'E' }),
    })`, ctx);
    expect(res.full.text).toContain('[F]');
    expect(res.full.text).toContain('18 / 90');
    expect(res.empty.emptyMag).toBe(true);
    expect(res.empty.text).toContain('空匣');
    expect(res.unknown.text).toContain('点击 [交互]');
    expect(res.unknown.text).not.toContain('30');
    expect(res.unknown.text).not.toContain('空匣');
    expect(res.safe.state).toBe('safe');
    expect(res.safe.text).toContain('2.4s');
    expect(res.critPos.state).toBe('critical');
    expect(res.critPos.text).toContain('临界');
    expect(res.critNeg.state).toBe('critical');
    expect(res.fail.state).toBe('fail');
    expect(res.holding.state).toBe('safe');
  });

  it('G09: enforces teammate-only gear visibility with zero leaks for enemies/FFA/freecam/killcam and 0 DOM writes over 144 stable frames', () => {
    const hudSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/hud.js'), 'utf8');
    const res = vm.runInContext(`(() => {
      let muts = 0;
      const trackNode = (tag) => {
        const classes = new Set();
        const n = {
          tag, children: [], _txt: '', _cls: '',
          get textContent() { return this._txt; },
          set textContent(v) { if (this._txt !== v) { muts++; this._txt = v; } },
          classList: { toggle(k, f) { const on = f !== undefined ? !!f : !classes.has(k); if (classes.has(k) !== on) { muts++; if (on) classes.add(k); else classes.delete(k); } } },
          appendChild(c) { muts++; this.children.push(c); return c; },
          replaceChildren() { muts++; this.children = []; },
          get childElementCount() { return this.children.length; },
          get lastElementChild() { return { remove: () => { muts++; this.children.pop(); } }; },
        };
        return n;
      };
      const localDoc = { createElement: trackNode };
      const mod = ((document) => {
        ${hudSrc.replace('return api;', 'return { E, updateRoster };').replace('const HUD = (() => {', 'const localHud = (() => {')}
        return localHud;
      })(localDoc);
      const ct = mod.E.aliveCT = trackNode('div');
      const t = mod.E.aliveT = trackNode('div');
      const actors = [
        { team: 'CT', name: 'Alpha', alive: true, inv: { primary: { id: 'ak47' }, defuser: true }, armor: 100, pos: { x: 0, z: 0 } },
        { team: 'T', name: 'Bravo', alive: true, inv: { primary: { id: 'awp' }, c4: true }, armor: 100, pos: { x: 1, z: 1 } },
      ];
      const opts = { enhanced: true, viewerTeam: 'CT', spectating: false, isFreeCam: false, isKillcam: false, compact: false };
      mod.updateRoster(actors, false, opts);
      const ctMeta = ct.children[0]._v8Refs.mtEl.textContent;
      const tMeta = t.children[0]._v8Refs.mtEl.textContent;
      muts = 0;
      for (let i = 0; i < 144; i++) mod.updateRoster(actors, false, opts);
      const stableWrites = muts;
      mod.updateRoster(actors, false, { ...opts, isFreeCam: true });
      const freeCamCtMeta = ct.children[0]._v8Refs.mtEl.textContent;
      mod.updateRoster(actors, false, { ...opts, isKillcam: true });
      const killcamCtMeta = ct.children[0]._v8Refs.mtEl.textContent;
      mod.updateRoster(actors, false, { ...opts, compact: true });
      const compactCtMeta = ct.children[0]._v8Refs.mtEl.textContent;
      return { ctMeta, tMeta, stableWrites, freeCamCtMeta, killcamCtMeta, compactCtMeta };
    })()`, ctx);
    expect(res.ctMeta).toContain('AK');
    expect(res.ctMeta).toContain('拆');
    expect(res.tMeta).toBe('');
    expect(res.stableWrites).toBe(0);
    expect(res.freeCamCtMeta).toBe('');
    expect(res.killcamCtMeta).toBe('');
    expect(res.compactCtMeta).toBe('');
  });

  it('G10: verifies dust pilot breakables manifest (4 glass + 6 lamps) has unique IDs and >= 0.04m wall clearance', () => {
    const mapCode = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/map.js'), 'utf8');
    const localCtx = vm.createContext({
      ...sandbox,
      THREE: sandbox.THREE,
      Tex: { hash2: () => 0.5, fbm: () => 0.5 },
      DEG: Math.PI / 180,
      UP: new sandbox.THREE.Vector3(0, 1, 0),
    });
    // Note: map.js top-level uses `const MapGen = (() => ...)` which is lexical in vm context, not on globalThis
    const localRes = vm.runInContext(mapCode + '\nMapGen.PILOT_BREAKABLES.dust;', localCtx);
    const dust = localRes;
    expect(dust.glass.length).toBe(4);
    expect(dust.lamps.length).toBe(6);
    const ids = new Set([...dust.glass.map((x: any) => x.id), ...dust.lamps.map((x: any) => x.id)]);
    expect(ids.size).toBe(10);
    // Low-wall clearance >= 0.04m (B-win 1.00, A-short 1.00, A-long 1.10, B-plat 0.90)
    expect(dust.glass[0].min[1]).toBeGreaterThanOrEqual(1.04);
    expect(dust.glass[1].min[1]).toBeGreaterThanOrEqual(1.04);
    expect(dust.glass[2].min[1]).toBeGreaterThanOrEqual(1.14);
    expect(dust.glass[3].min[1]).toBeGreaterThanOrEqual(0.94);
    // Overhead lamps strictly clear player standing head height (1.75m)
    for (const l of dust.lamps) expect(l.y).toBeGreaterThanOrEqual(2.5);
  });

  it('G11: validates 6 same-loadout kits at kitVersion 1 against real WEAPONS and warns on unknown kitVersion', () => {
    const res = vm.runInContext(`(() => {
      const kits = Object.values(HUD.V8_KITS);
      const validWeps = kits.every((k) => (!k.primary || !!WEAPONS[k.primary]) && (!k.secondary || !!WEAPONS[k.secondary]));
      HUD.bind({ mode: { id: 'comp', phase: 'freeze', round: 2 }, player: { alive: true, team: 'CT' }, actors: [] });
      HUD.setSameLoadoutState({ enabled: true, kitId: 'rifle01', kitVersion: 1, round: 2, buyLocked: true });
      const card = document.getElementById('hud').children.find((c) => c.id === 'v8KitReveal') || document.body.children.find((c) => c.id === 'v8KitReveal');
      const okText = card._refs.title.textContent + '|' + card._refs.lock.textContent;
      const okWarn = card.classList.contains('warn');
      HUD.setSameLoadoutState({ enabled: true, kitId: 'future99', kitVersion: 99, round: 3, buyLocked: true });
      const badWarn = card.classList.contains('warn');
      const badText = card._refs.title.textContent;
      return { count: kits.length, ver: HUD.V8_KIT_VERSION, validWeps, okText, okWarn, badWarn, badText };
    })()`, ctx);
    expect(res.count).toBe(6);
    expect(res.ver).toBe(1);
    expect(res.validWeps).toBe(true);
    expect(res.okWarn).toBe(false);
    expect(res.okText).toContain('步枪标配');
    expect(res.okText).toContain('禁止购买');
    expect(res.badWarn).toBe(true);
    expect(res.badText).toContain('不兼容');
  });

  it('G01/G03 regression: keeps world-space spawn coords, ticks bolt shells without ReferenceError, and guards NaN/unbuilt grid', () => {
    const res = vm.runInContext(`(() => {
      const dummySprite = {};
      globalThis.Tex = { sprites: { atlas: dummySprite, hole: dummySprite, blood: dummySprite, scorch: dummySprite, slashMark: dummySprite, tracer: dummySprite, flash: dummySprite } };
      globalThis.Engine = { camera: { position: new THREE.Vector3(18, 2.5, -14), quaternion: new THREE.Quaternion() } };
      const sc = new THREE.Scene();
      Effects.init(sc, { grid: null, surfaceTop: () => { throw new Error('grid should be checked first'); } });
      const nanMag = Effects.dropMag(new THREE.Vector3(NaN, 0, 0), new THREE.Quaternion(), new THREE.Vector3(0, 0, 0), 'rifle');
      Effects.shell(new THREE.Vector3(Infinity, 0, 0), new THREE.Vector3(0, 0, 0), false);
      const savedOrigShell = Effects.shell;
      const shellOrigins = [];
      Effects.shell = (pos, vel, big, opts) => { shellOrigins.push(pos.clone()); return savedOrigShell(pos, vel, big, opts); };

      const fakeVm = Object.create(ViewModel.prototype);
      fakeVm.camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.01, 20);
      fakeVm.camera.quaternion.set(0, 0, 0, 1);
      fakeVm.camera.updateMatrixWorld(true);
      fakeVm.curId = 'awp';
      fakeVm.shellGen = 7;
      fakeVm.pendingShells = [];
      fakeVm.hidden = true;
      fakeVm._lastActor = { alive: true, pos: new THREE.Vector3(18, 0.9, -14) };
      ViewModel._activeInstance = fakeVm;
      ViewModel.queueBoltShell('awp', 7, 0.12, 'sniper');
      fakeVm._tickPendingShells(0.25, fakeVm._lastActor, fakeVm.camera.quaternion);
      const magGroup = new THREE.Group();
      const magWell = new THREE.Vector3(0, -0.08, -0.25);
      const fakeModel = { group: magGroup, magWell, isGLB: true, dualWield: false };
      fakeVm._spawnDroppedMag(fakeModel, 'rifle', false, 0);
      const droppedPos = (() => {
        for (const ch of sc.children) {
          if (ch.isGroup && ch.children.length === 16) {
            const act = ch.children.find((m) => m.visible);
            if (act) return act.position.clone();
          }
        }
        return null;
      })();
      Effects.update(0.016, { position: new THREE.Vector3(18, 2.5, -14) });
      Effects.shell = savedOrigShell;
      Effects.clearRound();
      return {
        nanMag,
        boltCount: shellOrigins.length,
        boltNearWorld: shellOrigins[0] ? shellOrigins[0].distanceTo(new THREE.Vector3(18, 2.5, -14)) < 1.5 : false,
        magNearWorld: droppedPos ? droppedPos.distanceTo(new THREE.Vector3(18, 2.5, -14)) < 1.5 : false,
        afterClear: Effects.activeDroppedMagCount(),
      };
    })()`, ctx);
    expect(res.nanMag).toBeNull();
    expect(res.boltCount).toBe(1);
    expect(res.boltNearWorld).toBe(true);
    expect(res.magNearWorld).toBe(true);
    expect(res.afterClear).toBe(0);
  });

  it('G11/G12 regression: TouchHud toggles body.touch-hud-active across visibility/dispose and CSS defines touch safe zones', () => {
    const touchSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/touch-hud.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'css/style.css'), 'utf8');
    const body = makeNode('body');
    const hud = makeNode('hud');
    hud.id = 'hud';
    const doc = {
      body,
      pointerLockElement: null,
      getElementById: (id: string) => (id === 'hud' ? hud : null),
      createElement: (tag: string) => {
        const el = makeNode(tag);
        el.addEventListener = () => {};
        return el;
      },
      addEventListener: () => {},
    };
    const win: any = {
      document: doc,
      AbortController,
      innerWidth: 844,
      innerHeight: 390,
      navigator: { maxTouchPoints: 5 },
      matchMedia: (q: string) => ({ matches: q.includes('coarse') }),
      addEventListener: () => {},
    };
    win.window = win;
    vm.runInNewContext(touchSrc, win, { filename: 'touch-hud.js' });
    win.TouchHud.init({});
    expect(body.classList.contains('touch-hud-active')).toBe(true);
    win.TouchHud.setVisible(false);
    expect(body.classList.contains('touch-hud-active')).toBe(false);
    win.TouchHud.setVisible(true);
    expect(body.classList.contains('touch-hud-active')).toBe(true);
    win.TouchHud.dispose();
    expect(body.classList.contains('touch-hud-active')).toBe(false);

    expect(cssSrc).toContain('body.touch-hud-active #topleft');
    expect(cssSrc).toContain('body.touch-hud-active #buyhint');
    expect(cssSrc).toContain('body.touch-hud-active #weaponbar');
    expect(cssSrc).toContain('flex-direction: row;');
  });
});
