import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function createLightweightVm(relScripts: string[], extraGlobals: Record<string, unknown> = {}): vm.Context {
  const storage = new Map<string, string>();
  const elements = new Map<string, Record<string, unknown>>();
  const makeEl = (id = '', tag = 'DIV') => {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const el: Record<string, unknown> = {
      id,
      tagName: tag.toUpperCase(),
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      title: '',
      style: { cssText: '', display: '', width: '', setProperty() {} },
      dataset: {},
      children: [] as unknown[],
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
      appendChild(child: unknown) {
        (this.children as unknown[]).push(child);
        return child;
      },
      append(...nodes: unknown[]) {
        (this.children as unknown[]).push(...nodes);
      },
      remove() {},
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.has(k) ? attrs.get(k)! : null;
      },
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
    };
    if (id) elements.set(id, el);
    return el;
  };

  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Float64Array,
    JSON,
    Date,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    performance: { now: () => Date.now() },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 2,
    THREE: {
      Vector3: class {
        x = 0;
        y = 0;
        z = 0;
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
      },
      Vector2: class {
        x = 0;
        y = 0;
        constructor(x = 0, y = 0) {
          this.x = x;
          this.y = y;
        }
        set(x: number, y: number) {
          this.x = x;
          this.y = y;
          return this;
        }
      },
      Quaternion: class {},
    },
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    document: {
      createElement: (tag: string) => makeEl('', tag),
      getElementById: (id: string) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      documentElement: { dataset: {}, style: { setProperty() {} } },
      body: makeEl('body', 'BODY'),
    },
    navigator: { userAgent: 'VitestB4AdaptiveUI' },
    location: { search: '', href: 'http://127.0.0.1:4173/sandstorm/index.html', origin: 'http://127.0.0.1:4173' },
    __elements: elements,
    __makeEl: makeEl,
    ...extraGlobals,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const rel of relScripts) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  return ctx;
}

describe('Batch 4 E04 Adaptive Quality Scaler & F02-F08 UI/HUD/Settings Integration', () => {
  it('progressively steps through all 4 E04 tiers on sustained slow frames, respects deadband hysteresis, and recovers only after recoveryWaitSec', () => {
    const ctx = createLightweightVm(['js/core.js', 'js/adaptive-gfx.js']);

    const res = vm.runInContext(
      `(() => {
        AdaptiveGfx.reset({ resetConfig: true });
        const init = AdaptiveGfx.getState();

        // Feed 2.1s of 25ms slow frames -> Tier 0 -> Tier 1
        for (let i = 0; i < 85; i++) AdaptiveGfx.tick(25, 0);
        const t1 = AdaptiveGfx.getState();

        // Deadband check: feed 4.0s of 17ms frames (between 13.5ms up and 22ms down) -> must stay at Tier 1 without flapping
        for (let i = 0; i < 240; i++) AdaptiveGfx.tick(17, 0);
        const deadband = AdaptiveGfx.getState();

        // Feed 2.1s of 26ms slow frames -> Tier 1 -> Tier 2
        for (let i = 0; i < 82; i++) AdaptiveGfx.tick(26, 0);
        const t2 = AdaptiveGfx.getState();

        // Feed 2.1s of 28ms slow frames -> Tier 2 -> Tier 3
        for (let i = 0; i < 76; i++) AdaptiveGfx.tick(28, 0);
        const t3 = AdaptiveGfx.getState();

        // Recovery wait check: 4.5s of 10ms frames (< 6.0s recoveryWaitSec) -> must STILL be Tier 3
        for (let i = 0; i < 450; i++) AdaptiveGfx.tick(10, 0);
        const beforeRecovery = AdaptiveGfx.getState();

        // Feed another 2.0s of 10ms frames (total >= 6.0s) -> Tier 3 -> Tier 2
        for (let i = 0; i < 200; i++) AdaptiveGfx.tick(10, 0);
        const recT2 = AdaptiveGfx.getState();

        // Feed 6.2s -> Tier 1, then 6.2s -> Tier 0
        for (let i = 0; i < 620; i++) AdaptiveGfx.tick(10, 0);
        const recT1 = AdaptiveGfx.getState();
        for (let i = 0; i < 620; i++) AdaptiveGfx.tick(10, 0);
        const recT0 = AdaptiveGfx.getState();

        return { init, t1, deadband, t2, t3, beforeRecovery, recT2, recT1, recT0 };
      })()`,
      ctx,
    ) as Record<string, {
      tier: number;
      decorScale: number;
      shadowsEnabled: boolean;
      worldRenderScale: number;
      badge: string;
      tacticalSmokeLocked: boolean;
      collisionLocked: boolean;
      transitions: Array<{ from: number; to: number; reason: string }>;
    }>;

    expect(res.init.tier).toBe(0);
    expect(res.init.decorScale).toBe(1.0);
    expect(res.init.shadowsEnabled).toBe(true);
    expect(res.init.worldRenderScale).toBe(1.0);
    expect(res.init.badge).toBe('');

    expect(res.t1.tier).toBe(1);
    expect(res.t1.decorScale).toBe(0.45);
    expect(res.t1.shadowsEnabled).toBe(true);
    expect(res.t1.worldRenderScale).toBe(1.0);
    expect(res.t1.badge).toBe('AQ T1');

    expect(res.deadband.tier).toBe(1);

    expect(res.t2.tier).toBe(2);
    expect(res.t2.decorScale).toBe(0.25);
    expect(res.t2.shadowsEnabled).toBe(false);
    expect(res.t2.worldRenderScale).toBe(1.0);
    expect(res.t2.badge).toBe('AQ T2');

    expect(res.t3.tier).toBe(3);
    expect(res.t3.decorScale).toBe(0.2);
    expect(res.t3.shadowsEnabled).toBe(false);
    expect(res.t3.worldRenderScale).toBe(0.72);
    expect(res.t3.badge).toBe('AQ T3');
    expect(res.t3.tacticalSmokeLocked).toBe(true);
    expect(res.t3.collisionLocked).toBe(true);

    expect(res.beforeRecovery.tier).toBe(3);
    expect(res.recT2.tier).toBe(2);
    expect(res.recT1.tier).toBe(1);
    expect(res.recT0.tier).toBe(0);
    expect(res.recT0.worldRenderScale).toBe(1.0);
    expect(res.recT0.shadowsEnabled).toBe(true);
    expect(res.recT0.transitions.length).toBeGreaterThanOrEqual(6);
  });

  it('immediately resets cleanly to Tier 0 when disabled and preserves HUD/reticle/text DPR while scaling only 3D world renderer', () => {
    const ctx = createLightweightVm(['js/core.js', 'js/adaptive-gfx.js']);

    const res = vm.runInContext(
      `(() => {
        AdaptiveGfx.reset({ resetConfig: true });
        for (let i = 0; i < 300; i++) AdaptiveGfx.tick(30, 0);
        const atT3 = AdaptiveGfx.getState();

        // Simulate 3D world renderer + 2D HUD/reticle/scope canvases
        const hudCrosshair = { width: 256, height: 256, dpr: 2 };
        const scopeCanvas = { width: 1280, height: 720, dpr: 2 };
        let appliedPr = 2;
        let composerSize = [2560, 1440];
        const fakeEngine = {
          renderer: {
            shadowMap: { enabled: true },
            setPixelRatio(pr) { appliedPr = pr; },
            setSize() {},
            getDrawingBufferSize(out) {
              out.x = Math.round(1280 * appliedPr);
              out.y = Math.round(720 * appliedPr);
              return out;
            },
          },
          sun: { castShadow: true },
          composer: { setSize(w, h) { composerSize = [w, h]; } },
          final: { uniforms: { res: { value: { set() {} } } } },
          fxaa: { material: { uniforms: { resolution: { value: { set() {} } }, res: { value: { set() {} } } } } },
        };

        AdaptiveGfx.applyToWorldRenderer(fakeEngine, {
          basePixelRatio: 2,
          userRenderScale: 1,
          width: 1280,
          height: 720,
          baseShadowsEnabled: true,
        });
        const scaledPr = appliedPr;
        const scaledShadows = fakeEngine.renderer.shadowMap.enabled;
        const scaledSunCast = fakeEngine.sun.castShadow;
        const scaledComposer = composerSize.slice();

        // Disable adaptive quality -> immediate Tier 0 reset + restore shadows & pixelRatio
        AdaptiveGfx.setEnabled(false);
        const disabledState = AdaptiveGfx.getState();
        AdaptiveGfx.applyToWorldRenderer(fakeEngine, {
          basePixelRatio: 2,
          userRenderScale: 1,
          width: 1280,
          height: 720,
          baseShadowsEnabled: true,
        });

        // Feed slow frames while disabled -> must stay Tier 0
        for (let i = 0; i < 120; i++) AdaptiveGfx.tick(40, 5);
        const stillDisabled = AdaptiveGfx.getState();

        return {
          atT3Tier: atT3.tier,
          scaledPr,
          scaledShadows,
          scaledSunCast,
          scaledComposer,
          hudCrosshair,
          scopeCanvas,
          disabledState,
          restoredPr: appliedPr,
          restoredShadows: fakeEngine.renderer.shadowMap.enabled,
          restoredSunCast: fakeEngine.sun.castShadow,
          stillDisabledTier: stillDisabled.tier,
        };
      })()`,
      ctx,
    ) as {
      atT3Tier: number;
      scaledPr: number;
      scaledShadows: boolean;
      scaledSunCast: boolean;
      scaledComposer: number[];
      hudCrosshair: { width: number; height: number; dpr: number };
      scopeCanvas: { width: number; height: number; dpr: number };
      disabledState: { tier: number; worldRenderScale: number; decorScale: number; shadowsEnabled: boolean };
      restoredPr: number;
      restoredShadows: boolean;
      restoredSunCast: boolean;
      stillDisabledTier: number;
    };

    expect(res.atT3Tier).toBe(3);
    expect(res.scaledPr).toBeCloseTo(1.44, 2);
    expect(res.scaledShadows).toBe(false);
    expect(res.scaledSunCast).toBe(false);
    expect(res.scaledComposer[0]).toBe(Math.round(1280 * 1.44));
    expect(res.hudCrosshair).toEqual({ width: 256, height: 256, dpr: 2 });
    expect(res.scopeCanvas).toEqual({ width: 1280, height: 720, dpr: 2 });
    expect(res.disabledState.tier).toBe(0);
    expect(res.disabledState.worldRenderScale).toBe(1.0);
    expect(res.disabledState.decorScale).toBe(1.0);
    expect(res.disabledState.shadowsEnabled).toBe(true);
    expect(res.restoredPr).toBe(2);
    expect(res.restoredShadows).toBe(true);
    expect(res.restoredSunCast).toBe(true);
    expect(res.stillDisabledTier).toBe(0);
  });

  it('computes exact rolling P50/P95/P99 & simulation catch-up step metrics and exposes them through PerfDiag.getSnapshot()', () => {
    const ctx = createLightweightVm(['js/core.js', 'js/adaptive-gfx.js', 'js/perf-diag.js']);

    const res = vm.runInContext(
      `(() => {
        AdaptiveGfx.reset({ resetConfig: true });
        // 100 samples: 1..100ms
        for (let i = 1; i <= 100; i++) {
          const catchup = i === 100 ? 6 : (i > 90 ? 2 : 1);
          AdaptiveGfx.tick(i, catchup);
          PerfDiag.recordFrame(i, null, catchup);
        }
        return {
          aq: AdaptiveGfx.getTelemetry(),
          perf: PerfDiag.getSnapshot(),
        };
      })()`,
      ctx,
    ) as {
      aq: {
        p50Ms: number;
        p95Ms: number;
        p99Ms: number;
        catchupStepsTotal: number;
        catchupStepsMax: number;
        tacticalSmokeLocked: boolean;
        collisionLocked: boolean;
      };
      perf: {
        p50Ms: number;
        p95Ms: number;
        p99Ms: number;
        catchupStepsTotal: number;
        catchupStepsMax: number;
        adaptive: {
          tier: number;
          worldRenderScale: number;
          tacticalSmokeLocked: boolean;
          collisionLocked: boolean;
        } | null;
      };
    };

    expect(res.aq.p50Ms).toBeCloseTo(50.5, 1);
    expect(res.aq.p95Ms).toBe(95);
    expect(res.aq.p99Ms).toBe(99);
    expect(res.aq.catchupStepsMax).toBe(6);
    expect(res.aq.catchupStepsTotal).toBe(90 + 9 * 2 + 6);
    expect(res.aq.tacticalSmokeLocked).toBe(true);
    expect(res.aq.collisionLocked).toBe(true);

    expect(res.perf.p50Ms).toBeCloseTo(50.5, 1);
    expect(res.perf.p95Ms).toBe(95);
    expect(res.perf.p99Ms).toBe(99);
    expect(res.perf.catchupStepsMax).toBe(6);
    expect(res.perf.catchupStepsTotal).toBe(114);
    expect(res.perf.adaptive?.tacticalSmokeLocked).toBe(true);
    expect(res.perf.adaptive?.collisionLocked).toBe(true);
  });

  it('normalizes E04 & F08 settings in core.js with safe clamping and weatherPreset validation', () => {
    const ctx = createLightweightVm(['js/core.js']);

    const res = vm.runInContext(
      `(() => {
        const defs = {
          adaptiveQuality: Settings.data.adaptiveQuality,
          adaptiveDownMs: Settings.data.adaptiveDownMs,
          adaptiveUpMs: Settings.data.adaptiveUpMs,
          adaptiveRecoverySec: Settings.data.adaptiveRecoverySec,
          weatherPreset: Settings.data.weatherPreset,
        };
        Settings.data.adaptiveDownMs = 18;
        Settings.data.adaptiveUpMs = 25; // invalid: >= downMs
        Settings.data.adaptiveRecoverySec = 999;
        Settings.data.weatherPreset = 'invalid_weather';
        Settings.save();
        const clamped = {
          adaptiveDownMs: Settings.data.adaptiveDownMs,
          adaptiveUpMs: Settings.data.adaptiveUpMs,
          adaptiveRecoverySec: Settings.data.adaptiveRecoverySec,
          weatherPreset: Settings.data.weatherPreset,
        };
        Settings.data.weatherPreset = 'rainstorm';
        Settings.save();
        const validWeather = Settings.data.weatherPreset;
        return { defs, clamped, validWeather };
      })()`,
      ctx,
    ) as {
      defs: {
        adaptiveQuality: boolean;
        adaptiveDownMs: number;
        adaptiveUpMs: number;
        adaptiveRecoverySec: number;
        weatherPreset: string;
      };
      clamped: {
        adaptiveDownMs: number;
        adaptiveUpMs: number;
        adaptiveRecoverySec: number;
        weatherPreset: string;
      };
      validWeather: string;
    };

    expect(res.defs).toEqual({
      adaptiveQuality: true,
      adaptiveDownMs: 22,
      adaptiveUpMs: 13.5,
      adaptiveRecoverySec: 6,
      weatherPreset: 'default',
    });
    expect(res.clamped.adaptiveDownMs).toBe(18);
    expect(res.clamped.adaptiveUpMs).toBeLessThan(res.clamped.adaptiveDownMs - 1);
    expect(res.clamped.adaptiveRecoverySec).toBe(30);
    expect(res.clamped.weatherPreset).toBe('default');
    expect(res.validWeather).toBe('rainstorm');
  });

  it('formats F03 interactive door context prompt in hud.js and keeps door prompt strictly below C4/pickup priority', () => {
    const ctx = createLightweightVm(['js/core.js', 'js/hud.js']);
    const hudSource = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'hud.js'), 'utf8');

    const res = vm.runInContext(
      `(() => {
        const closedDoor = HUD.formatContextPrompt({ kind: 'door', doorId: 'd1', isOpen: false }, { useKeyLabel: 'E' });
        const openDoor = HUD.formatContextPrompt({ kind: 'door', doorId: 'd1', isOpen: true }, { useKeyLabel: 'E' });
        const touchDoor = HUD.formatContextPrompt({ kind: 'door', doorId: 'd1', isOpen: false }, { isTouch: true });
        return { closedDoor, openDoor, touchDoor };
      })()`,
      ctx,
    ) as {
      closedDoor: { kind: string; state: string; text: string };
      openDoor: { kind: string; state: string; text: string };
      touchDoor: { kind: string; state: string; text: string };
    };

    expect(res.closedDoor.kind).toBe('door');
    expect(res.closedDoor.state).toBe('closed');
    expect(res.closedDoor.text).toBe('[E] 打开门');
    expect(res.openDoor.state).toBe('open');
    expect(res.openDoor.text).toBe('[E] 关闭门');
    expect(res.touchDoor.text).toBe('点击 [交互] 打开门');

    // Verify strict priority ordering in hud.js: defuse -> hasSwappableDropNear -> findInteractableDoor
    const idxDefuse = hudSource.indexOf('nearDefuse');
    const idxDrop = hudSource.indexOf('hasSwappableDropNear');
    const idxDoor = hudSource.indexOf('findInteractableDoor');
    expect(idxDefuse).toBeGreaterThan(0);
    expect(idxDrop).toBeGreaterThan(idxDefuse);
    expect(idxDoor).toBeGreaterThan(idxDrop);
    expect(hudSource).toContain('AdaptiveGfx.getBadgeText');
  });

  it('locks F08 weather presets in standard ranked competitive cloud rooms (aligned with WeatherPresets.isRankedLocked) and exposes all 6 presets in lobby-ui.js & index.html with 43 registered scripts', () => {
    const ctx = createLightweightVm(['js/core.js', 'js/weather-presets.js', 'js/lobby-ui.js']);
    const html = fs.readFileSync(path.join(SANDSTORM_DIR, 'index.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'main.js'), 'utf8');
    const lobbyJs = fs.readFileSync(path.join(SANDSTORM_DIR, 'js', 'lobby-ui.js'), 'utf8');

    const res = vm.runInContext(
      `(() => {
        return {
          presets: LobbyUI.getWeatherPresetList().map((p) => p.id),
          compRankedRoomLocked: LobbyUI.isWeatherLockedFor({ mode: 'comp', mutators: [], sameLoadout: false, lowGrav: false, online: true, isRoom: true }),
          wingmanRankedRoomLocked: LobbyUI.isWeatherLockedFor({ mode: 'wingman', mutators: [], sameLoadout: false, lowGrav: false, online: true, isRoom: true }),
          offlineSoloCompUnlocked: LobbyUI.isWeatherLockedFor({ mode: 'comp', mutators: [], sameLoadout: false, lowGrav: false, online: false, isRoom: false }),
          compCustomMutRoomUnlocked: LobbyUI.isWeatherLockedFor({ mode: 'comp', mutators: ['vampire'], sameLoadout: false, lowGrav: false, online: true, isRoom: true }),
          compSameLoadoutRoomUnlocked: LobbyUI.isWeatherLockedFor({ mode: 'comp', mutators: [], sameLoadout: true, online: true, isRoom: true }),
          compCoopRoomUnlocked: LobbyUI.isWeatherLockedFor({ mode: 'comp', mutators: [], coopMode: true, online: true, isRoom: true }),
          tdmRoomUnlocked: LobbyUI.isWeatherLockedFor({ mode: 'tdm', mutators: [], online: true, isRoom: true }),
        };
      })()`,
      ctx,
    ) as {
      presets: string[];
      compRankedRoomLocked: boolean;
      wingmanRankedRoomLocked: boolean;
      offlineSoloCompUnlocked: boolean;
      compCustomMutRoomUnlocked: boolean;
      compSameLoadoutRoomUnlocked: boolean;
      compCoopRoomUnlocked: boolean;
      tdmRoomUnlocked: boolean;
    };

    expect(res.presets).toEqual(['default', 'noon', 'sunset', 'rainstorm', 'night', 'morning_fog', 'sandstorm']);
    expect(res.compRankedRoomLocked).toBe(true);
    expect(res.wingmanRankedRoomLocked).toBe(true);
    expect(res.offlineSoloCompUnlocked).toBe(false);
    expect(res.compCustomMutRoomUnlocked).toBe(false);
    expect(res.compSameLoadoutRoomUnlocked).toBe(false);
    expect(res.compCoopRoomUnlocked).toBe(false);
    expect(res.tdmRoomUnlocked).toBe(false);

    // Cloud Room creation must pass online: true & isRoom: true to isWeatherLockedFor (regression check for #96)
    const cloudRoomLockCalls = lobbyJs.match(/isWeatherLockedFor\(\{[\s\S]*?online:\s*true,\s*isRoom:\s*true/g) || [];
    expect(cloudRoomLockCalls.length).toBeGreaterThanOrEqual(3);

    // E04 applyAdaptiveState must sync _baseShadowsEnabled from QUALITY[S.quality] (regression check for #96)
    expect(mainJs).toContain('const baseShadows = !!(Q && Q.shadows !== false && Q.shadow > 0);');
    expect(mainJs).toContain('this._baseShadowsEnabled = baseShadows;');

    // Verify 45 scripts in index.html & ordering before world.js / effects.js / game.js / main.js
    const loadedScripts = [...html.matchAll(/<script\s+src="(js\/[^"]+)"><\/script>/g)].map((m) => m[1]);
    expect(loadedScripts).toHaveLength(45);
    const idxWorld = loadedScripts.indexOf('js/world.js');
    for (const s of ['js/adaptive-gfx.js', 'js/env-destruct-doors.js', 'js/volumetric-util.js', 'js/weather-presets.js']) {
      const idx = loadedScripts.indexOf(s);
      expect(idx, `${s} registered in index.html`).toBeGreaterThan(0);
      expect(idx, `${s} loaded before world.js`).toBeLessThan(idxWorld);
    }

    // Verify zero duplicate DOM IDs & F08 weather containers exist
    const idMatches = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    expect(new Set(idMatches).size).toBe(idMatches.length);
    expect(html).toContain('id="optWeatherRow"');
    expect(html).toContain('id="optWeatherPresets"');
    expect(html).toContain('id="cloudWeatherRow"');
    expect(html).toContain('id="cloudCreateWeather"');

    // Verify main.js wires AdaptiveGfx, WeatherPresets, EnvInteract, and E04 gfx settings controls
    expect(mainJs).toContain('AdaptiveGfx.tick');
    expect(mainJs).toContain('WeatherPresets.apply');
    expect(mainJs).toContain('WeatherPresets.stopAudio');
    expect(mainJs).toContain('EnvInteract.updateVisuals');
    expect(mainJs).toContain("k: 'adaptiveQuality'");
    expect(mainJs).toContain("k: 'adaptiveDownMs'");
    expect(mainJs).toContain("k: 'adaptiveUpMs'");
    expect(mainJs).toContain("k: 'adaptiveRecoverySec'");
  });
});
