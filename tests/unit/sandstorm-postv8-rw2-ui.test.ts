import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

const ALL_19_MAPS = [
  'dust', 'frost', 'harbor', 'mars', 'ship', 'skyline', 'biolab', 'orbital', 'citadel', 'iwanna',
  'neon_harbor', 'polar_outpost', 'abandoned_mall', 'subway_station', 'island_resort',
  'foundry_factory', 'ancient_courtyard', 'abyssal_base', 'lost_station',
];

type DrawOp = {
  op: string;
  args: unknown[];
  strokeStyle?: string;
  fillStyle?: string;
  lineWidth?: number;
};

function makeDomHarness(ids: string[]) {
  const elements = new Map<string, any>();
  const opsByCanvas = new Map<string, DrawOp[]>();

  const makeCtx = (canvasId: string) => {
    const ops: DrawOp[] = [];
    opsByCanvas.set(canvasId, ops);
    const ctx: any = {
      strokeStyle: '#000',
      fillStyle: '#000',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      shadowColor: '',
      shadowBlur: 0,
      lineCap: 'butt',
      clearRect: (...args: unknown[]) => ops.push({ op: 'clearRect', args }),
      fillRect: (...args: unknown[]) => ops.push({ op: 'fillRect', args, fillStyle: ctx.fillStyle }),
      strokeRect: (...args: unknown[]) => ops.push({ op: 'strokeRect', args, strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth }),
      beginPath: () => ops.push({ op: 'beginPath', args: [] }),
      closePath: () => ops.push({ op: 'closePath', args: [] }),
      moveTo: (...args: unknown[]) => ops.push({ op: 'moveTo', args }),
      lineTo: (...args: unknown[]) => ops.push({ op: 'lineTo', args }),
      arc: (...args: unknown[]) => ops.push({ op: 'arc', args }),
      fill: (...args: unknown[]) => ops.push({ op: 'fill', args, fillStyle: ctx.fillStyle }),
      stroke: () => ops.push({ op: 'stroke', args: [], strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth }),
      save: () => ops.push({ op: 'save', args: [] }),
      restore: () => ops.push({ op: 'restore', args: [] }),
      translate: (...args: unknown[]) => ops.push({ op: 'translate', args }),
      rotate: () => {},
      scale: () => {},
      setTransform: (...args: unknown[]) => ops.push({ op: 'setTransform', args }),
      drawImage: () => {},
      fillText: (...args: unknown[]) => ops.push({ op: 'fillText', args, fillStyle: ctx.fillStyle }),
      measureText: (t: unknown) => ({ width: String(t).length * 7 }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
    };
    return ctx;
  };

  const makeEl = (id = '', tag = 'DIV') => {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const ctx = makeCtx(id || '__anon');
    const el: any = {
      id,
      tagName: tag.toUpperCase(),
      textContent: '',
      innerHTML: '',
      value: '',
      max: '',
      title: '',
      src: '',
      width: 420,
      height: 420,
      style: { cssText: '', display: '', width: '', height: '', background: '', setProperty() {} },
      dataset: {},
      children: [],
      parentNode: null,
      get className() { return [...classes].join(' '); },
      set className(v: string) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/)) if (c) classes.add(c);
      },
      onerror: null,
      onload: null,
      classList: {
        add: (...cs: string[]) => cs.forEach((c) => classes.add(c)),
        remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
        toggle: (c: string, force?: boolean) => {
          const on = force === undefined ? !classes.has(c) : !!force;
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c: string) => classes.has(c),
      },
      appendChild(child: any) { child.parentNode = el; el.children.push(child); return child; },
      removeAttribute(k: string) { attrs.delete(k); if (k === 'src') el.src = ''; },
      setAttribute(k: string, v: string) { attrs.set(k, String(v)); },
      getAttribute(k: string) { return attrs.has(k) ? attrs.get(k)! : null; },
      addEventListener(ev: string, fn: (...args: unknown[]) => void) {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 420, height: 420 }),
    };
    if (id) elements.set(id, el);
    return el;
  };

  for (const id of ids) makeEl(id);
  const body = makeEl('__body', 'BODY');
  return { elements, opsByCanvas, makeEl, body };
}

function loadHudAndOptics(opts: {
  innerWidth?: number;
  innerHeight?: number;
  dpr?: number;
  settings?: Record<string, any>;
  extraGlobals?: Record<string, any>;
} = {}) {
  const dom = makeDomHarness([
    'scope', 'scopeCanvas', 'scopeZoom',
    'mvpOverlay', 'killcamOverlay', 'medalToast',
    'retakeTrainBar', 'rtbMeta', 'rtbOutcome',
    'replayTimelineModal', 'rtRoundSelect', 'rtVisBadge', 'btnRtPlay', 'rtScrub',
    'rtTimeLabel', 'rtEventList', 'rtUtilSummary', 'rtRadarCanvas',
    'matchLoadingOverlay', 'mlMapVisual', 'mlMapImg', 'mlMapFallback',
    'mlMapTitle', 'mlMapEn', 'mlMapDesc', 'mlModeBadge', 'mlRosterCT',
    'mlRosterT', 'mlPersonalCard', 'mlMinimapCanvas', 'mlMinimapLegend', 'mlTipText',
    'hud',
  ]);

  const settingsListeners: Array<() => void> = [];
  const settingsData: any = Object.assign({
    hudScale: 1,
    leftHand: false,
    zoomSens: 1.0,
    mvpMusicMute: false,
    dogtagStyle: 'tactical_steel',
    opticProfiles: {
      reddot: { color: '#4cff8a', centerDot: true, lineWidth: 1.0, sens: 1.0 },
      holo: { color: '#ff3428', centerDot: true, lineWidth: 1.0, sens: 1.0 },
      sniper1: { color: '#d8f4ff', centerDot: true, lineWidth: 1.0, sens: 1.0 },
      sniper2: { color: '#ff4838', centerDot: true, lineWidth: 1.0, sens: 1.0 },
    },
  }, opts.settings || {});

  const sandbox: any = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Date,
    JSON,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    innerWidth: opts.innerWidth ?? 1920,
    innerHeight: opts.innerHeight ?? 1080,
    devicePixelRatio: opts.dpr ?? 1,
    $: (id: string) => dom.elements.get(id) || dom.makeEl(id),
    clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
    lerp: (a: number, b: number, t: number) => a + (b - a) * t,
    DEG: Math.PI / 180,
    fmtTime: (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`,
    document: {
      body: dom.body,
      createElement: (tag: string) => dom.makeEl('', tag),
      getElementById: (id: string) => dom.elements.get(id) || null,
      querySelectorAll: () => [],
    },
    Settings: {
      data: settingsData,
      getOpticProfile: (slot: string) => settingsData.opticProfiles[slot] || null,
      onChange: (fn: () => void) => settingsListeners.push(fn),
      _notify: () => settingsListeners.forEach((fn) => fn()),
    },
    THREE: {
      Vector3: class {
        constructor(public x = 0, public y = 0, public z = 0) {}
        set(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; return this; }
        applyQuaternion() { return this; }
        normalize() { return this; }
        dot() { return 0; }
        lengthSq() { return 0; }
      },
      Color: class {
        hex = 0xffffff;
        constructor(v?: any) { this.set(v); }
        set(v: any) { this.hex = v; return this; }
        setHex(v: number) { this.hex = v; return this; }
      },
    },
    ...(opts.extraGlobals || {}),
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'optics.js'), 'utf8'), ctx, { filename: 'optics.js' });
  vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'maps-v9.js'), 'utf8'), ctx, { filename: 'maps-v9.js' });
  vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8'), ctx, { filename: 'hud.js' });
  const HUD = vm.runInContext('HUD', ctx);
  const Optics = vm.runInContext('Optics', ctx);
  const MapsV9 = vm.runInContext('MapsV9', ctx);
  HUD.init();
  return { HUD, Optics, MapsV9, dom, sandbox, settingsData };
}

describe('SANDSTORM Post-V8 RW2 · Optics (#11), R02 (#28), C08 (#35), UI Wiring (#02/#14/#16/#27) & C07', () => {
  it('#11 (T03): applies per-optic color, centerDot & lineWidth to live sniper scope canvas across 1x/2x, L/R hand, defaults restore, and 3 viewports with ZERO center shift', () => {
    const { HUD, dom, sandbox, settingsData } = loadHudAndOptics({ innerWidth: 1920, innerHeight: 1080, dpr: 1 });
    const scopeOps = dom.opsByCanvas.get('scopeCanvas')!;
    const scopeCanvas = dom.elements.get('scopeCanvas')!;
    const awpDef = { id: 'awp', type: 'sniper' };
    const fakeGame = { camera: null, world: null, actors: [] };

    // 1. Custom 1x & 2x profiles
    settingsData.opticProfiles.sniper1 = { color: '#00ff88', centerDot: true, lineWidth: 1.8, sens: 0.9 };
    settingsData.opticProfiles.sniper2 = { color: '#ff3366', centerDot: false, lineWidth: 2.6, sens: 0.65 };

    // Draw 1x
    scopeOps.length = 0;
    HUD.drawSniperScope(fakeGame, { scoped: 1 }, awpDef, 0.016);
    expect(scopeCanvas.dataset.opticSlot).toBe('sniper1');
    expect(scopeCanvas.dataset.opticColor).toBe('#00ff88');
    expect(scopeCanvas.dataset.opticDot).toBe('1');
    expect(scopeCanvas.dataset.opticLineWidth).toBe('1.80');
    expect(scopeCanvas.dataset.opticCenterX).toBe('960');
    expect(scopeCanvas.dataset.opticCenterY).toBe('540');

    const strokes1x = scopeOps.filter((o) => o.op === 'stroke' && o.strokeStyle === '#00ff88');
    const arcs1x = scopeOps.filter((o) => o.op === 'arc');
    expect(strokes1x.length).toBeGreaterThanOrEqual(2);
    expect(arcs1x.length).toBe(1); // centerDot: true draws exact center dot at (0, 0)
    expect(arcs1x[0].args[0]).toBe(0);
    expect(arcs1x[0].args[1]).toBe(0);
    const width1x = strokes1x[0].lineWidth!;

    // Calling again with identical settings hits cache (zero redraws)
    scopeOps.length = 0;
    HUD.drawSniperScope(fakeGame, { scoped: 1 }, awpDef, 0.016);
    expect(scopeOps.length).toBe(0);

    // 2. Switch to 2x: immediately invalidates cache, applies #ff3366, thicker lineWidth, and OMITS center dot
    scopeOps.length = 0;
    HUD.drawSniperScope(fakeGame, { scoped: 2 }, awpDef, 0.016);
    expect(scopeCanvas.dataset.opticSlot).toBe('sniper2');
    expect(scopeCanvas.dataset.opticColor).toBe('#ff3366');
    expect(scopeCanvas.dataset.opticDot).toBe('0');
    expect(scopeCanvas.dataset.opticLineWidth).toBe('2.60');
    const strokes2x = scopeOps.filter((o) => o.op === 'stroke' && o.strokeStyle === '#ff3366');
    const arcs2x = scopeOps.filter((o) => o.op === 'arc');
    expect(strokes2x.length).toBeGreaterThanOrEqual(2);
    expect(strokes2x[0].lineWidth!).toBeGreaterThan(width1x);
    expect(arcs2x.length).toBe(0); // centerDot: false draws NO center dot!

    // 3. Left-hand toggle redraws with ZERO POI offset
    settingsData.leftHand = true;
    scopeOps.length = 0;
    HUD.drawSniperScope(fakeGame, { scoped: 2 }, awpDef, 0.016);
    expect(scopeCanvas.dataset.leftHand).toBe('1');
    const translateOp = scopeOps.find((o) => o.op === 'translate')!;
    expect(translateOp.args).toEqual([960, 540]);

    // 4. Restore defaults & Settings.onChange invalidates immediately
    settingsData.opticProfiles.sniper1 = { color: '#d8f4ff', centerDot: true, lineWidth: 1.0, sens: 1.0 };
    sandbox.Settings._notify();
    scopeOps.length = 0;
    HUD.drawSniperScope(fakeGame, { scoped: 1 }, awpDef, 0.016);
    expect(scopeCanvas.dataset.opticColor).toBe('#d8f4ff');
    expect(scopeCanvas.dataset.opticLineWidth).toBe('1.00');

    // 5. Verify exact center (W/2, H/2) across all 3 required viewports
    for (const [vw, vh] of [[1366, 768], [1920, 1080], [844, 390]]) {
      sandbox.innerWidth = vw;
      sandbox.innerHeight = vh;
      scopeOps.length = 0;
      HUD.drawSniperScope(fakeGame, { scoped: 1 }, awpDef, 0.016);
      const tr = scopeOps.find((o) => o.op === 'translate')!;
      expect(tr.args).toEqual([vw / 2, vh / 2]);
      expect(scopeCanvas.dataset.opticCenterX).toBe(String(vw / 2));
      expect(scopeCanvas.dataset.opticCenterY).toBe(String(vh / 2));
    }
  });

  it('#28 (R02): renders all 7 distinct utility contribution columns and NEVER hides pure team-damage or pure team-flash rows', () => {
    const { HUD } = loadHudAndOptics();
    const fakeGame = { player: { id: 'p1', name: 'Alpha' } };

    // Mixed stats: all 7 explicit columns present
    const fullHtml = HUD.buildUtilitySummaryHtml(fakeGame, {
      p1: {
        actorId: 'p1',
        name: 'Alpha',
        enemiesFlashed: 3,
        enemyBlindSec: 4.5,
        teamFlashed: 1,
        teamBlindSec: 1.2,
        heDamageEnemy: 64,
        heDamageTeam: 18,
        mollyDamageEnemy: 52,
        mollyDamageTeam: 11,
        firesExtinguished: 2,
      },
    });
    expect(fullHtml).toContain('data-util-col="enemy-flash"');
    expect(fullHtml).toContain('敌闪 <b>3</b>人 / 4.5s');
    expect(fullHtml).toContain('data-util-col="team-flash"');
    expect(fullHtml).toContain('友闪 <b>1</b>人 / 1.2s');
    expect(fullHtml).toContain('data-util-col="enemy-he"');
    expect(fullHtml).toContain('敌HE <b>64</b>');
    expect(fullHtml).toContain('data-util-col="team-he"');
    expect(fullHtml).toContain('友HE <b>18</b>');
    expect(fullHtml).toContain('data-util-col="enemy-molly"');
    expect(fullHtml).toContain('敌火 <b>52</b>');
    expect(fullHtml).toContain('data-util-col="team-molly"');
    expect(fullHtml).toContain('友火 <b>11</b>');
    expect(fullHtml).toContain('data-util-col="extinguish"');
    expect(fullHtml).toContain('灭火 <b>2</b>');

    // Pure team HE damage ONLY -> MUST still display row!
    const pureTeamHe = HUD.buildUtilitySummaryHtml(fakeGame, {
      p1: { actorId: 'p1', heDamageTeam: 37 },
    });
    expect(pureTeamHe).not.toBe('');
    expect(pureTeamHe).toContain('us-chip warn" data-util-col="team-he">友HE <b>37</b>');

    // Pure team molly damage ONLY -> MUST still display row!
    const pureTeamMolly = HUD.buildUtilitySummaryHtml(fakeGame, {
      p1: { actorId: 'p1', mollyDamageTeam: 22 },
    });
    expect(pureTeamMolly).not.toBe('');
    expect(pureTeamMolly).toContain('us-chip warn" data-util-col="team-molly">友火 <b>22</b>');

    // Pure team flash ONLY -> MUST still display row!
    const pureTeamFlash = HUD.buildUtilitySummaryHtml(fakeGame, {
      p1: { actorId: 'p1', teamFlashed: 1, teamBlindSec: 1.9 },
    });
    expect(pureTeamFlash).not.toBe('');
    expect(pureTeamFlash).toContain('友闪 <b>1</b>人 / 1.9s');

    // All zeros -> hidden cleanly
    const allZero = HUD.buildUtilitySummaryHtml(fakeGame, {
      p1: { actorId: 'p1', enemiesFlashed: 0, heDamageEnemy: 0, heDamageTeam: 0 },
    });
    expect(allZero).toBe('');
  });

  it('#35 (C08): wires distinct real 3D WebP scene previews for all 19 maps on normal load, hides enemy spawns, and falls back ONLY on image failure', () => {
    const { HUD, MapsV9, dom } = loadHudAndOptics();

    // 1. All 19 maps resolve to real `assets/maps/<mapId>.webp` files on disk (never SVG data URLs)
    const seenUrls = new Set<string>();
    for (const id of ALL_19_MAPS) {
      const url = MapsV9.renderMapScenePreview(id);
      expect(url).toBe(`assets/maps/${id}.webp`);
      expect(url.startsWith('data:image/svg+xml')).toBe(false);
      expect(url).not.toContain('/sandstorm/preview/');
      const preview = MapsV9.getPreview(id);
      expect(preview.imageUrl).toBe(url);
      expect(fs.existsSync(path.join(SANDSTORM_DIR, url))).toBe(true);
      seenUrls.add(url);
    }
    expect(seenUrls.size).toBe(19);

    // 2. Normal load displays #mlMapImg visibly (!hidden) and keeps fallback inactive
    const imgEl = dom.elements.get('mlMapImg')!;
    const fbEl = dom.elements.get('mlMapFallback')!;
    HUD.showMatchLoading({
      mapId: 'dust',
      modeLabel: '5v5 爆破竞技',
      viewerTeam: 'CT',
      rosters: { CT: [{ name: 'Alpha', isMe: true }], T: [{ name: 'Enemy1' }] },
    });
    expect(imgEl.src).toBe('assets/maps/dust.webp');
    expect(imgEl.src.startsWith('data:image/svg+xml')).toBe(false);
    expect(imgEl.classList.contains('hidden')).toBe(false);
    expect(imgEl.dataset.fallbackActive).toBe('0');
    expect(fbEl.classList.contains('text-fallback-active')).toBe(false);

    // Enemy spawn zone is strictly hidden on minimap
    const minimapTexts = dom.opsByCanvas.get('mlMinimapCanvas')!.filter((o) => o.op === 'fillText').map((o) => String(o.args[0]));
    expect(minimapTexts.some((t) => t.includes('CT'))).toBe(true);
    expect(minimapTexts.some((t) => t.includes('(T)') || t.includes('敌方'))).toBe(false);

    // 3. Forced broken URL + onerror activates clean text fallback
    HUD.showMatchLoading({
      mapId: 'dust',
      modeLabel: '5v5 爆破竞技',
      viewerTeam: 'CT',
      imageUrl: '/sandstorm/preview/forced-404.webp',
    });
    expect(imgEl.classList.contains('hidden')).toBe(false);
    imgEl.onerror();
    expect(imgEl.classList.contains('hidden')).toBe(true);
    expect(imgEl.dataset.fallbackActive).toBe('1');
    expect(fbEl.classList.contains('text-fallback-active')).toBe(true);

    // 4. Subsequent normal load clears fallback state and shows real preview again
    HUD.showMatchLoading({ mapId: 'foundry_factory', viewerTeam: 'T' });
    expect(imgEl.classList.contains('hidden')).toBe(false);
    expect(imgEl.dataset.fallbackActive).toBe('0');
    expect(fbEl.classList.contains('text-fallback-active')).toBe(false);
  });

  it('#02, #14, #27 UI Wiring: passes viewerId/record-time team to RoundReplay, isolates guest/spectator XP & unlocks, and displays chosen Retake freeze config + overtime delta', () => {
    const getFrameCalls: any[] = [];
    const { HUD, dom, sandbox } = loadHudAndOptics({
      extraGlobals: {
        RoundReplay: {
          setMatchOver() {},
          pause() {},
          listRounds: () => [{ key: '1|1|1', round: 1, half: 1 }],
          getPlaybackState: () => ({ currentTime: 12.4, duration: 40, playing: false, activeRoundKey: '1|1|1' }),
          getViewerTeamForRound: (rk: string, vid: string) => (rk === '1|1|1' && vid === 'p1' ? 'CT' : 'T'),
          getFrameAt: (t: number, opts: any) => {
            getFrameCalls.push({ t, opts });
            return {
              roundKey: '1|1|1',
              t,
              duration: 40,
              visibilityMode: 'viewer_fog',
              visibilityLabel: '本人合法视野（局内）',
              trails: {},
              actors: [{ id: 'p1', team: 'CT', x: 0, z: 0, alive: true, isViewer: true }],
              events: [],
              activeEvents: [
                { type: 'shot', x: 10, z: 10, posHidden: true }, // must NOT be drawn
                { type: 'kill', x: 2, z: 2, posHidden: false },
              ],
            };
          },
        },
        RetakeEditor: {
          isTrainingMode: () => true,
          getConfig: () => ({ site: 'A', playerSide: 'CT', scenario: '1v2', timeLeftSec: 28, seed: 100 }),
          getCurrentInstance: () => ({
            site: 'B',
            playerSide: 'T',
            scenario: '1v3',
            timeLeftSec: 19,
            seed: 7777,
            config: { site: 'B', playerSide: 'T', scenario: '1v3', timeLeftSec: 19, seed: 7777 },
          }),
          getLastOutcome: () => ({
            won: false,
            status: 'overtime_explode',
            overtimeSec: 1.0,
            label: '超时 1.00s 未拆完',
            detail: '拆弹超时 · 差 1.00s（需 5.0s）',
          }),
        },
      },
    });

    // #02: Player switched to T in 2nd half, opens 1st-half replay -> MUST pass viewerId & record-time CT (not current T!)
    HUD.openReplayTimeline({
      player: { id: 'p1', team: 'T' },
      over: false,
      spectating: false,
      map: { radarScale: 0.16 },
    });
    expect(getFrameCalls.length).toBeGreaterThanOrEqual(1);
    expect(getFrameCalls[0].opts.viewerId).toBe('p1');
    expect(getFrameCalls[0].opts.viewerTeam).toBe('CT');
    // Radar canvas skipped posHidden shot event (no arc with radius 3 for hidden shot)
    const radarArcs = dom.opsByCanvas.get('rtRadarCanvas')!.filter((o) => o.op === 'arc');
    expect(radarArcs.some((o) => o.args[2] === 3)).toBe(false);

    // #27: Retake train bar displays chosen B/T/1v3/19s config during freeze + exact 1.00s overtime delta
    HUD.updateRetakeTrainBar({ mode: { id: 'retake' }, phase: 'freeze', over: false });
    expect(dom.elements.get('rtbMeta')!.textContent).toContain('B点');
    expect(dom.elements.get('rtbMeta')!.textContent).toContain('T 1v3');
    expect(dom.elements.get('rtbMeta')!.textContent).toContain('19s');
    expect(dom.elements.get('rtbMeta')!.textContent).toContain('冻结准备');
    expect(dom.elements.get('rtbOutcome')!.textContent).toBe('超时 1.00s 未拆完');

    // #14: Guest & Spectator MUST NEVER see Host's XP/unlocks
    const hostSummary = {
      score: { CT: 13, T: 7 },
      winnerTeam: 'CT',
      draw: false,
      ownerId: 'host_pid',
      xpGain: 450,
      levelBefore: { name: '中士', tier: 2 },
      levelAfter: { name: '上士', tier: 3 },
      unlocks: ['龙炎涂装'],
    };
    const mvpObj = { active: true, name: 'HostPlayer', team: 'CT', kills: 20, deaths: 5, summary: hostSummary };
    sandbox.KillcamMVP = { getState: () => ({ mvp: mvpObj }) };

    // Guest viewing Host's broadcast summary (no personal summary yet)
    HUD.updateV5Modules({
      net: true,
      isClient: true,
      spectating: false,
      mode: { id: 'comp' },
      player: { pid: 'guest_pid', id: 'guest_pid', team: 'T' },
    });
    const guestHtml = dom.elements.get('mvpOverlay')!.innerHTML;
    expect(guestHtml).not.toContain('+450 XP');
    expect(guestHtml).not.toContain('龙炎涂装');

    // Guest with own personalPostMatchSummary sees ONLY own XP
    HUD.updateV5Modules({
      net: true,
      isClient: true,
      spectating: false,
      mode: { id: 'comp' },
      player: { pid: 'guest_pid', id: 'guest_pid', team: 'T' },
      personalPostMatchSummary: { xpGain: 90, unlocks: [] },
    });
    const guestPersonalHtml = dom.elements.get('mvpOverlay')!.innerHTML;
    expect(guestPersonalHtml).toContain('+90 XP');
    expect(guestPersonalHtml).not.toContain('+450 XP');
    expect(guestPersonalHtml).not.toContain('龙炎涂装');

    // Spectator NEVER sees any XP/unlocks
    HUD.updateV5Modules({
      net: true,
      isClient: true,
      spectating: true,
      mode: { id: 'comp' },
      player: { pid: 'spec_pid', id: 'spec_pid', isSpectator: true },
      personalPostMatchSummary: { xpGain: 90, unlocks: ['不应显示'] },
    });
    const specHtml = dom.elements.get('mvpOverlay')!.innerHTML;
    expect(specHtml).not.toContain('XP');
    expect(specHtml).not.toContain('不应显示');
  });

  it('C07 & #16: verifies 1->5->2->1 squad join/leave cleanup and 20 rapid map switches under high & low spec with ZERO GPU mesh/material leak', () => {
    const mainSrc = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'main.js'), 'utf8');
    // Verify #16 non-destructive wiring in main.js
    expect(mainSrc).toContain('CosmeticsV9.applyLoadoutForMatch(');
    expect(mainSrc).toContain('CosmeticsV9.clearActiveLoadout()');
    expect(mainSrc).toContain('res.gloves || res.glove');

    // Extract Engine.getLobbyStageStats, Engine.setLobbyMapBackdrop, Engine.updateLobbySquad cleanly
    const fnStart = mainSrc.indexOf('getLobbyStageStats()');
    const fnEnd = mainSrc.indexOf('inspectLobbyShowcase(idx)');
    expect(fnStart).toBeGreaterThan(0);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const methodsSnippet = mainSrc.slice(fnStart, fnEnd);

    const dom = makeDomHarness(['lobbyStaticBackdrop', 'showcaseSquadStrip']);
    let liveMeshes = 0;
    let disposedRoots = 0;

    class FakeObj {
      children: FakeObj[] = [];
      isMesh = false;
      geometry: any = null;
      material: any = null;
      position = { set() {} };
      rotation = { y: 0 };
      add(c: FakeObj) { this.children.push(c); }
      remove(c: FakeObj) {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
      }
      traverse(fn: (o: FakeObj) => void) {
        fn(this);
        for (const c of this.children) c.traverse(fn);
      }
    }

    const makeColor = () => ({
      val: null as any,
      setHex(n: number) {
        if (typeof n !== 'number' || Number.isNaN(n)) throw new Error('Invalid setHex value: ' + String(n));
        this.val = n;
      },
      set(v: any) { this.val = v; },
    });

    const sandbox: any = {
      console, Math, Number, String, Boolean, Array, Object, Set, Map,
      setTimeout, clearTimeout,
      $: (id: string) => dom.elements.get(id) || dom.makeEl(id),
      escHtml: (s: unknown) => String(s ?? ''),
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      Settings: { data: { quality: 'high' } },
      WEAPONS: { m4a4: { id: 'm4a4' }, ak47: { id: 'ak47' } },
      Models: {
        Humanoid: class {
          root: FakeObj;
          gunMount: FakeObj;
          constructor() {
            this.root = new FakeObj();
            const body = new FakeObj();
            body.isMesh = true;
            body.geometry = { id: 'geo_body_' + liveMeshes };
            body.material = { id: 'mat_body_' + liveMeshes };
            liveMeshes++;
            this.root.add(body);
            this.gunMount = new FakeObj();
            this.root.add(this.gunMount);
          }
          update() {}
        },
        weapon: () => {
          const g = new FakeObj();
          const m = new FakeObj();
          m.isMesh = true;
          m.geometry = { id: 'geo_wep_' + liveMeshes };
          m.material = { id: 'mat_wep_' + liveMeshes };
          liveMeshes++;
          g.add(m);
          return { group: g };
        },
        disposeObject: (root: FakeObj) => {
          disposedRoots++;
          root.traverse((o) => { if (o.isMesh) liveMeshes--; });
        },
      },
    };
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'maps-v9.js'), 'utf8'), ctx, { filename: 'maps-v9.js' });
    const stageEngine = vm.runInContext(`({ ${methodsSnippet} })`, ctx) as any;

    stageEngine.game = null;
    stageEngine._contextLost = false;
    stageEngine.lobbyStage = {
      pivot: new FakeObj(),
      hemi: { color: makeColor(), groundColor: makeColor() },
      key: { color: makeColor(), intensity: 2 },
      rim: { color: makeColor() },
      ringMat: { color: makeColor(), emissive: makeColor() },
      backdropMapId: '',
      backdropReqId: 0,
      backdropTimer: null,
      staticFallback: false,
      squadMembers: [],
      squadSlots: [],
      stats: { backdropSwitches: 0, disposedSquadMeshes: 0 },
      inspectIdx: 0,
    };

    const mkMember = (i: number, team: 'CT' | 'T' = 'CT') => ({ id: `u${i}`, name: `Op${i}`, team, ready: true });

    // 1. Squad 1 -> 5 -> 2 -> 1 join/leave
    stageEngine.updateLobbySquad([mkMember(1)]);
    expect(stageEngine.getLobbyStageStats().activeSquadSlots).toBe(0);
    expect(liveMeshes).toBe(0);

    stageEngine.updateLobbySquad([mkMember(1), mkMember(2), mkMember(3), mkMember(4), mkMember(5)]);
    expect(stageEngine.getLobbyStageStats().activeSquadSlots).toBe(4);
    expect(stageEngine.getLobbyStageStats().activeMeshes).toBe(8); // 4 members * (1 body + 1 weapon)
    expect(liveMeshes).toBe(8);

    stageEngine.updateLobbySquad([mkMember(1), mkMember(2)]);
    expect(stageEngine.getLobbyStageStats().activeSquadSlots).toBe(1);
    expect(stageEngine.getLobbyStageStats().activeMeshes).toBe(2);
    expect(liveMeshes).toBe(2);
    expect(disposedRoots).toBe(4);

    // 2. 20 rapid map switches under HIGH spec -> zero mesh/material leak, CSS hex accentColor handled safely
    for (let i = 0; i < 20; i++) {
      const mid = ALL_19_MAPS[i % ALL_19_MAPS.length];
      stageEngine.setLobbyMapBackdrop(mid, { immediate: true });
    }
    let stats = stageEngine.getLobbyStageStats();
    expect(stats.backdropSwitches).toBe(20);
    expect(stats.staticFallback).toBe(false);
    expect(stats.activeMeshes).toBe(2);
    expect(liveMeshes).toBe(2);
    expect(stageEngine.lobbyStage.rim.color.val).toBe('#e09f3e'); // 20th switch wraps to 'dust'

    // 3. 20 rapid map switches under LOW spec -> static fallback activates & disposes extra 3D squad meshes cleanly
    sandbox.Settings.data.quality = 'low';
    for (let i = 0; i < 20; i++) {
      const mid = ALL_19_MAPS[(i + 5) % ALL_19_MAPS.length];
      stageEngine.setLobbyMapBackdrop(mid, { immediate: true });
    }
    stats = stageEngine.getLobbyStageStats();
    expect(stats.staticFallback).toBe(true);
    expect(stats.activeSquadSlots).toBe(0);
    expect(stats.activeMeshes).toBe(0);
    expect(liveMeshes).toBe(0);
    expect(dom.elements.get('lobbyStaticBackdrop')!.classList.contains('hidden')).toBe(false);

    // 4. Switch back to HIGH spec -> cleanly restores squad slots without leak
    sandbox.Settings.data.quality = 'high';
    stageEngine.setLobbyMapBackdrop('lost_station', { immediate: true });
    stats = stageEngine.getLobbyStageStats();
    expect(stats.staticFallback).toBe(false);
    expect(stats.activeSquadSlots).toBe(1);
    expect(stats.activeMeshes).toBe(2);
    expect(liveMeshes).toBe(2);
  });
});
