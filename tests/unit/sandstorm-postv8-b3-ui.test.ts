import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeAudioCtx() {
  const createdSources: Array<{ started: boolean; stopped: boolean; buffer: unknown }> = [];
  const mkParam = (v = 0) => ({
    value: v,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    setTargetAtTime: () => {},
    cancelScheduledValues: () => {},
    cancelAndHoldAtTime: () => {},
  });
  const mkNode = () => ({ connect() {}, disconnect() {} });
  return {
    createdSources,
    ctx: {
      sampleRate: 8000,
      state: 'running',
      currentTime: 0,
      destination: mkNode(),
      listener: {
        positionX: mkParam(0), positionY: mkParam(0), positionZ: mkParam(0),
        forwardX: mkParam(0), forwardY: mkParam(0), forwardZ: mkParam(-1),
        upX: mkParam(0), upY: mkParam(1), upZ: mkParam(0),
      },
      resume: () => Promise.resolve(),
      createBuffer: (_ch: number, length: number, sr: number) => {
        const data = new Float32Array(length);
        return { length, sampleRate: sr, getChannelData: () => data, copyToChannel: (src: Float32Array) => data.set(src) };
      },
      createBufferSource: () => {
        const src = {
          ...mkNode(),
          buffer: null as unknown,
          loop: false,
          playbackRate: mkParam(1),
          started: false,
          stopped: false,
          onended: null as null | (() => void),
          start() { this.started = true; },
          stop() { this.stopped = true; if (typeof this.onended === 'function') this.onended(); },
        };
        createdSources.push(src);
        return src;
      },
      createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
      createBiquadFilter: () => ({ ...mkNode(), type: 'lowpass', frequency: mkParam(20000), Q: mkParam(0.7) }),
      createDynamicsCompressor: () => ({
        ...mkNode(),
        threshold: mkParam(-12), knee: mkParam(10), ratio: mkParam(5), attack: mkParam(0.002), release: mkParam(0.2),
      }),
      createConvolver: () => ({ ...mkNode(), buffer: null }),
      createPanner: () => ({
        ...mkNode(),
        panningModel: 'HRTF', distanceModel: 'inverse',
        refDistance: 3, rolloffFactor: 1, maxDistance: 10000,
        positionX: mkParam(0), positionY: mkParam(0), positionZ: mkParam(0),
        setPosition() {},
      }),
      createOscillator: () => ({ ...mkNode(), type: 'sine', frequency: mkParam(440), start() {}, stop() {}, onended: null }),
    },
  };
}

function makeFakeElement(id = '') {
  const classes = new Set<string>();
  const children: Array<ReturnType<typeof makeFakeElement>> = [];
  const el: any = {
    id,
    tagName: 'DIV',
    dataset: {},
    style: { setProperty() {} },
    children,
    _html: '',
    _text: '',
    get innerHTML() { return this._html; },
    set innerHTML(v: string) { this._html = String(v); },
    get textContent() { return this._text; },
    set textContent(v: string) { this._text = String(v); },
    get className() { return [...classes].join(' '); },
    set className(v: string) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/)) if (c) classes.add(c);
    },
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === true) { classes.add(c); return true; }
        if (force === false) { classes.delete(c); return false; }
        if (classes.has(c)) { classes.delete(c); return false; }
        classes.add(c); return true;
      },
      contains: (c: string) => classes.has(c),
    },
    setAttribute() {},
    addEventListener() {},
    appendChild(child: any) { children.push(child); return child; },
    prepend(child: any) { children.unshift(child); return child; },
    remove() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    getContext: () => ({
      clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
      arc() {}, fill() {}, stroke() {}, save() {}, restore() {}, setTransform() {},
      fillText() {}, measureText: () => ({ width: 20 }),
    }),
    getBoundingClientRect: () => ({ left: 100, top: 100, right: 348, bottom: 240, width: 248, height: 140 }),
  };
  return el;
}

describe('Sandstorm Post-V8 Batch 3 Stage, Procedural MVP Music & UI Integration (R01-R06, C04, T01, T04-T05)', () => {
  it('C04: synthesizes 5 original procedural MVP music kits, deduplicates by matchId, and respects mute/skip/stopAll', () => {
    const fakeAudio = makeFakeAudioCtx();
    const listeners: Array<(d: any) => void> = [];
    const sandbox: any = {
      console,
      Math,
      Float32Array,
      Set,
      Map,
      Object,
      Array,
      Number,
      String,
      Promise,
      setTimeout,
      clearTimeout,
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      lerp: (a: number, b: number, t: number) => a + (b - a) * t,
      rand: (a = 0, b = 1) => a + (b - a) * 0.5,
      randi: (a: number, b: number) => Math.floor((a + b) / 2),
      Settings: {
        data: { volume: 0.7, volSfx: 1, volAmb: 0.75, volUi: 0.85, muted: false, mvpMusicMute: false },
        onChange: (fn: (d: any) => void) => listeners.push(fn),
      },
      document: { hidden: false, addEventListener() {} },
      AudioContext: function AudioContext() { return fakeAudio.ctx; },
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/audio.js'), 'utf8'), ctx, { filename: 'audio.js' });

    const Sound = vm.runInContext('Sound', ctx);
    expect(Sound.MVP_MUSIC_KITS.map((k: any) => k.id)).toEqual([
      'default_sandstorm',
      'synth_overdrive',
      'desert_brass',
      'cyber_pulse',
      'orchestral_valor',
      'silent_kit',
    ]);

    // 1. Plays once for a given matchId, deduplicates second call
    const r1 = Sound.playMvpMusic('synth_overdrive', { matchId: 'match-42' });
    expect(r1.played).toBe(true);
    expect(Sound.isMvpMusicPlaying()).toBe(true);
    const rDup = Sound.playMvpMusic('synth_overdrive', { matchId: 'match-42' });
    expect(rDup.played).toBe(false);
    expect(rDup.reason).toBe('duplicate_match');

    // 2. Skip cleanly stops playback
    expect(Sound.skipMvpMusic()).toBe(true);
    expect(Sound.isMvpMusicPlaying()).toBe(false);

    // 3. Personal mvpMusicMute blocks match-end playback but still allows preview
    sandbox.Settings.data.mvpMusicMute = true;
    const rMuted = Sound.playMvpMusic('cyber_pulse', { matchId: 'match-43' });
    expect(rMuted.played).toBe(false);
    expect(rMuted.reason).toBe('mvp_muted');
    const rPreview = Sound.playMvpMusic('cyber_pulse', { preview: true });
    expect(rPreview.played).toBe(true);

    // 4. stopAll stops active MVP music cleanly
    Sound.stopAll();
    expect(Sound.isMvpMusicPlaying()).toBe(false);

    // 5. silent_kit never plays audio
    sandbox.Settings.data.mvpMusicMute = false;
    const rSilent = Sound.playMvpMusic('silent_kit', { matchId: 'match-44' });
    expect(rSilent.played).toBe(false);
    expect(rSilent.reason).toBe('silent_kit');
  }, 20_000);

  it('R06: buildPostMatchSummary handles draws, bots, disconnected players, awards, per-round history, and safe cosmetic fallback', () => {
    const fakeThree: any = {
      Vector3: class Vector3 { constructor(public x = 0, public y = 0, public z = 0) {} copy(v: any) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } clone() { return new Vector3(this.x, this.y, this.z); } },
    };
    const sandbox: any = {
      console, Math, Map, Set, Object, Array, Number, String,
      THREE: fakeThree,
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      lerp: (a: number, b: number, t: number) => a + (b - a) * t,
      damp: (a: number, b: number) => b,
      wrapAngle: (a: number) => a,
      hToV: (f: number) => f,
      DEG: Math.PI / 180,
      _v1: new fakeThree.Vector3(),
      Sound: {
        MVP_MUSIC_KIT_MAP: { default_sandstorm: { id: 'default_sandstorm', name: '沙暴凯旋' }, cyber_pulse: { id: 'cyber_pulse', name: '量子脉冲' } },
        getMvpKitMeta: (id: string) => ({ id, name: id }),
        skipMvpMusic: () => {},
      },
      AchievementsV9: {
        isCosmeticUnlocked: (_kind: string, id: string) => id === 'default_sandstorm' || id === 'tactical_steel',
        getEquippedDogtagStyle: () => 'tactical_steel',
        getEquippedMvpMusicKit: () => 'default_sandstorm',
      },
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/killcam-mvp.js'), 'utf8'), ctx, { filename: 'killcam-mvp.js' });
    const KillcamMVP = vm.runInContext('KillcamMVP', ctx);

    const fakeGame = {
      matchId: 'rm-draw-1',
      matchGen: 2,
      net: { roomCode: 'ABC123' },
      mode: { id: 'comp', score: { CT: 8, T: 8 }, roundHistory: [{ winner: 'CT', reason: 'defuse' }, { winner: 'T', reason: 'explode' }] },
      map: { id: 'dust' },
      actors: [
        { id: 1, name: 'PlayerOne', team: 'CT', kills: 18, assists: 4, deaths: 10, damageDealt: 1950, headshots: 9, isPlayer: true, mvpMusicKit: 'cyber_pulse', dogtagStyle: 'neon_pulse' },
        { id: 2, name: 'BotAlpha', team: 'CT', kills: 12, assists: 8, deaths: 12, damageDealt: 1400, isBot: true },
        { id: 3, name: 'LeaverT', team: 'T', kills: 16, assists: 2, deaths: 11, damageDealt: 2100, disconnected: true },
      ],
    };
    const summary = KillcamMVP.buildPostMatchSummary(fakeGame);
    expect(summary.draw).toBe(true);
    expect(summary.winnerTeam).toBe('draw');
    expect(summary.teams.CT).toHaveLength(2);
    expect(summary.teams.T).toHaveLength(1);
    expect(summary.teams.CT[1].isBot).toBe(true);
    expect(summary.teams.T[0].disconnected).toBe(true);
    expect(summary.topKills.name).toBe('PlayerOne');
    expect(summary.topAssists.name).toBe('BotAlpha');
    expect(summary.topDamage.name).toBe('LeaverT');
    expect(summary.perRoundHistory).toHaveLength(2);
    // Un-unlocked player cosmetics safely fall back to defaults
    expect(summary.mvpMusicKit).toBe('default_sandstorm');
    expect(summary.teams.CT[0].dogtagStyle).toBe('tactical_steel');
    expect(summary.partyPreserved).toBe(true);
  }, 20_000);

  it('R03 & index.html / CSS / JS wiring invariants for Batch 3 UIs', () => {
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(SANDSTORM_DIR, 'css/style.css'), 'utf8');
    const hudJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/hud.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/lobby-ui.js'), 'utf8');
    const mainJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/main.js'), 'utf8');

    // 4 new scripts registered before hud.js & game.js
    const idxReplay = html.indexOf('src="js/replay-timeline.js"');
    const idxAch = html.indexOf('src="js/achievements-v9.js"');
    const idxRetake = html.indexOf('src="js/training-retake.js"');
    const idxNades = html.indexOf('src="js/training-nades.js"');
    const idxHud = html.indexOf('src="js/hud.js"');
    expect(idxReplay).toBeGreaterThan(0);
    expect(idxAch).toBeGreaterThan(idxReplay);
    expect(idxRetake).toBeGreaterThan(idxAch);
    expect(idxNades).toBeGreaterThan(idxRetake);
    expect(idxHud).toBeGreaterThan(idxNades);

    // All new Batch 3 DOM IDs exist and are unique
    for (const domId of [
      'replayTimelineModal', 'rtVisBadge', 'rtRoundSelect', 'rtRadarCanvas', 'rtScrub',
      'retakeEditorModal', 'rteSite', 'rteSide', 'rteScenario', 'rteSeed',
      'retakeTrainBar', 'btnRtRetry', 'btnRtRerand',
      'rpNadeBookmarks', 'rpNadeBmList', 'btnNbSave',
      'nadePipWrap', 'nadePipViewport', 'nadePipDelta', 'btnNpReplay',
    ]) {
      expect(html, `missing #${domId}`).toContain(`id="${domId}"`);
    }
    const allIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(allIds).size).toBe(allIds.length);

    // R03 distinct badges for throughSmoke vs flashedKill, plus jumpShot, knifeKill, grenadeKill
    expect(hudJs).toContain('throughSmoke');
    expect(hudJs).toContain('flashedKill');
    expect(hudJs).toContain('jumpShot');
    expect(hudJs).toContain('knifeKill');
    expect(hudJs).toContain('grenadeKill');
    expect(hudJs).toContain('canAwardPlayerInGame');

    // R05 naming distinction in Career Hall
    expect(lobbyJs).toContain('单局五杀 (5K)');
    expect(lobbyJs).toContain('全员灭队 (敌方全歼)');
    expect(lobbyJs).toContain('chkHallMvpMute');
    expect(lobbyJs).toContain('data-preview-kit');

    // T05 PiP strictly gated on NadeTrainer.isPracticeAllowed
    expect(mainJs).toContain('renderNadeFollowPip()');
    expect(mainJs).toContain('NadeTrainer.isPracticeAllowed(g)');
    expect(css).toContain('body.touch-hud-active #nadePipWrap');
    expect(css).toContain('body.touch-hud-active #retakeTrainBar');
  }, 20_000);

  it('R03: HUD.onKillConfirm blocks awards during spectator/replay and merges multi-tag kills cleanly', () => {
    const domById: Record<string, any> = {};
    for (const id of [
      'hud', 'crosshair', 'scope', 'scopeCanvas', 'scopeZoom', 'hitmarker', 'dmgdir',
      'reloadBar', 'nadeThrowPill', 'contextPrompt', 'pickupToast', 'spawnProtBadge',
      'radar', 'radarLabel', 'money', 'buyhint', 'topbar', 'aliveCT', 'aliveT', 'scoreCT', 'scoreT',
      'timer', 'bombIcon', 'bombRingWrap', 'bombRingArc', 'bombRingCrit', 'arBar', 'killfeed', 'radioFeed',
      'rangePanel', 'sprayCanvas', 'rpAcc', 'rpChallenge', 'rpBadges', 'rpCounterStrafe', 'rpCsStats', 'rpCsLog', 'btnCsToggle', 'btnCsReset',
      'rpNadeBookmarks', 'rpNadeBmList', 'btnNbSave',
      'retakeTrainBar', 'rtbMeta', 'rtbOutcome', 'btnRtRetry', 'btnRtRerand', 'btnRtOpenEditor',
      'nadePipWrap', 'nadePipTitle', 'nadePipBounces', 'nadePipViewport', 'nadePipDelta', 'btnNpClose', 'btnNpReplay',
      'replayTimelineModal', 'rtVisBadge', 'rtRoundSelect', 'btnRtClose', 'rtRadarCanvas', 'btnRtPrevKf', 'btnRtPlay', 'btnRtNextKf', 'rtScrub', 'rtTimeLabel', 'rtEventList', 'rtUtilSummary',
      'center', 'subcenter', 'hpbox', 'hp', 'armor', 'hpbar', 'armorbar', 'armorIco',
      'weaponbar', 'fireMode', 'wname', 'mag', 'reserve',
      'progress', 'progressLabel', 'progressBar', 'netgraph',
      'bottomCenterStack', 'dmgSummary', 'deathinfo', 'spectate',
      'scoreboard', 'buymenu', 'vcursor', 'tags', 'radioWheel', 'postMatchBar',
      'parkourHud', 'iwannaDeath', 'iwannaToast', 'zombieHud', 'killcamHud', 'mvpOverlay', 'medalBanner', 'testFireBanner', 'knifeBar',
      'netDiagPill', 'timeoutBanner', 'chatOverlay', 'chatFeed', 'chatBar', 'chatScopeBtn', 'chatInput', 'chatSendBtn',
    ]) {
      domById[id] = makeFakeElement(id);
    }
    const fakeThree: any = { Vector3: class Vector3 { constructor(public x = 0, public y = 0, public z = 0) {} } };
    const sandbox: any = {
      console, Math, Map, WeakMap, Set, Object, Array, Number, String,
      THREE: fakeThree,
      DEG: Math.PI / 180,
      U: 0.0254,
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      lerp: (a: number, b: number, t: number) => a + (b - a) * t,
      $: (id: string) => domById[id] || null,
      document: {
        body: makeFakeElement('body'),
        getElementById: (id: string) => domById[id] || null,
        createElement: (tag: string) => { const e = makeFakeElement(); e.tagName = tag.toUpperCase(); return e; },
      },
      Settings: { data: { v8Dogtags: true, dogtagStyle: 'obsidian_gold' } },
      Input: { locked: false, codeFor: () => 'KeyE' },
      Sound: { play() {}, has: () => false },
      WEAPONS: { ak47: { id: 'ak47', name: 'AK-47', type: 'rifle' } },
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js/hud.js'), 'utf8'), ctx, { filename: 'hud.js' });
    const HUD = vm.runInContext('HUD', ctx);

    HUD.init();
    // Spectator / replay must NOT award
    expect(HUD.onKillConfirm({ matchId: 'm1', round: 1, eventId: 'e1', isReplay: true, flags: ['headshot'] })).toBe(false);
    expect(HUD.onKillConfirm({ matchId: 'm1', round: 1, eventId: 'e2', spectating: true, flags: ['headshot'] })).toBe(false);
    expect(HUD.getV8DogtagCount()).toBe(0);

    // Valid multi-tag kill merges into 1 dogtag with distinct smoke & flashed tags
    expect(HUD.onKillConfirm({
      matchId: 'm1', round: 1, eventId: 'e3', victimName: 'Enemy1', wid: 'ak47',
      flags: ['throughSmoke', 'flashedKill', 'jumpShot'],
    })).toBe(true);
    expect(HUD.getV8DogtagCount()).toBe(1);
    // Duplicate eventId ignored
    expect(HUD.onKillConfirm({
      matchId: 'm1', round: 1, eventId: 'e3', victimName: 'Enemy1', wid: 'ak47',
      flags: ['throughSmoke'],
    })).toBe(false);
    expect(HUD.getV8DogtagCount()).toBe(1);
  }, 20_000);

  it('Verifier regressions (#76): R01 currentTime/activeRoundKey/break/viewerOpts, R03 dogtagStyle.id, R05 array achievements, R06 awards/rank objects, C04 kind names, T04 compatibility', () => {
    const hudJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/hud.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/lobby-ui.js'), 'utf8');
    const kcJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js/killcam-mvp.js'), 'utf8');

    // 1. R01 playback currentTime / activeRoundKey / viewerOpts on jumpKeyframe
    expect(hudJs).toContain('pb.currentTime');
    expect(hudJs).toContain('pb.activeRoundKey');
    expect(hudJs).toContain('RoundReplay.jumpKeyframe(-1, viewerOpts)');
    expect(hudJs).toContain('RoundReplay.jumpKeyframe(1, viewerOpts)');

    // 2. R01 fog-of-war trail break & viewerId match
    expect(hudJs).toContain('pts[i].break');
    expect(hudJs).toContain('String(a.id) === viewerId');

    // 3. R03 canAwardInContext keys & dogtagStyle object unwrap
    expect(hudJs).toContain('isSpectator:');
    expect(hudJs).toContain('isRetakeTraining:');
    expect(hudJs).toContain("typeof built.dogtagStyle === 'string'");

    // 4. R06 pickBest normalizes .value from player row & levelBefore/After object handling
    const fakeThree: any = {
      Vector3: class Vector3 { constructor(public x = 0, public y = 0, public z = 0) {} copy(v: any) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } clone() { return new Vector3(this.x, this.y, this.z); } },
    };
    const sandbox: any = {
      console, Math, Map, Set, Object, Array, Number, String,
      THREE: fakeThree,
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      lerp: (a: number, b: number, t: number) => a + (b - a) * t,
      damp: (_a: number, b: number) => b,
      wrapAngle: (a: number) => a,
      hToV: (f: number) => f,
      DEG: Math.PI / 180,
      _v1: new fakeThree.Vector3(),
      Sound: {
        MVP_MUSIC_KIT_MAP: { default_sandstorm: { id: 'default_sandstorm' }, synth_overdrive: { id: 'synth_overdrive' } },
        getMvpKitMeta: (id: string) => ({ id, name: id }),
        skipMvpMusic: () => {},
      },
      AchievementsV9: {
        isCosmeticUnlocked: (kind: string, id: string) => (kind === 'music' && id === 'synth_overdrive') || (kind === 'dogtag' && id === 'obsidian_gold'),
      },
    };
    const kcCtx = vm.createContext(sandbox);
    vm.runInContext(kcJs, kcCtx, { filename: 'killcam-mvp.js' });
    const KillcamMVP = vm.runInContext('KillcamMVP', kcCtx);
    const sum = KillcamMVP.buildPostMatchSummary({
      matchId: 'm-reg',
      getMatchSummary: () => ({
        score: { CT: 9, T: 6 },
        winnerTeam: 'CT',
        draw: false,
        topKills: { name: 'Ace', team: 'CT', kills: 24 },
        topAssists: { name: 'Helper', team: 'CT', assists: 9 },
        topDamage: { name: 'Tank', team: 'T', damage: 2450 },
        mvp: { name: 'Ace', team: 'CT', isPlayer: true, mvpMusicKit: 'synth_overdrive', dogtagStyle: 'obsidian_gold' },
        levelBefore: { tier: 1, name: '列兵', xp: 100 },
        levelAfter: { tier: 2, name: '下士', xp: 450 },
      }),
      actors: [],
    });
    expect(sum.topKills.value).toBe(24);
    expect(sum.topAssists.value).toBe(9);
    expect(sum.topDamage.value).toBe(2450);
    expect(sum.mvpMusicKit).toBe('synth_overdrive');
    expect(hudJs).toContain('const lvName = (lv)');

    // 5. R05 array achievements + C04 kind names ('dogtag' / 'music')
    expect(lobbyJs).toContain('Array.isArray(v9Col.achievements)');
    expect(lobbyJs).toContain("isCosmeticUnlocked('dogtag', st.id)");
    expect(lobbyJs).toContain("isCosmeticUnlocked('music', k.id)");
    expect(kcJs).toContain("isCosmeticUnlocked('music', valid)");
    expect(kcJs).toContain("isCosmeticUnlocked('dogtag', id)");

    // 6. T04 compatibility.needsRecalibration & getMapVersion
    expect(hudJs).toContain('NadeTrainer.getMapVersion(g.map || mapId)');
    expect(hudJs).toContain('b.compatibility && b.compatibility.needsRecalibration');
  }, 20_000);
});
