// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error -- untyped ESM verification script
import { formatDbShotgunReport, runAllDbShotgunWeakNet } from '../../scripts/v3-weaknet-dbshotgun.mjs';

const REPO_ROOT = process.cwd();
const SANDSTORM_DIR = path.resolve(REPO_ROOT, 'public', 'sandstorm');
const EVIDENCE_DIR = path.resolve(
  REPO_ROOT,
  'docs',
  'SANDSTORM-POST-V8-EVIDENCE-V3',
  'w3-net-weps',
);

function roundNum(v: number, digits = 4): number {
  if (!Number.isFinite(v)) return v;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function makeFakeElement(tag = 'div', id = '') {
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
    getAttribute: () => null,
    addEventListener() {},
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
      ellipse() {},
      rect() {},
      clip() {},
      setLineDash() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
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
      createImageData: (cw: number, ch: number) => ({
        width: cw,
        height: ch,
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      putImageData() {},
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus() {},
  };
  return el;
}

function createFullRuntimeVm() {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  const playedSounds: string[] = [];
  let simClockMs = 10_000;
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
    performance: { now: () => simClockMs },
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
      const mkParam = (v = 0) => ({
        value: v,
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        setTargetAtTime() {},
        cancelScheduledValues() {},
      });
      const mkNode = () => ({ connect() {}, disconnect() {} });
      return {
        sampleRate: 22050,
        state: 'running',
        currentTime: 0,
        destination: mkNode(),
        listener: {
          positionX: mkParam(),
          positionY: mkParam(),
          positionZ: mkParam(),
          forwardX: mkParam(),
          forwardY: mkParam(),
          forwardZ: mkParam(-1),
          upX: mkParam(),
          upY: mkParam(1),
          upZ: mkParam(),
        },
        resume: () => Promise.resolve(),
        createBuffer: (_c: number, len: number, sr: number) => ({
          length: len,
          sampleRate: sr,
          getChannelData: () => new Float32Array(len),
        }),
        createBufferSource: () => ({
          ...mkNode(),
          buffer: null,
          loop: false,
          playbackRate: mkParam(1),
          start() {},
          stop() {},
          onended: null,
        }),
        createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
        createBiquadFilter: () => ({
          ...mkNode(),
          type: 'lowpass',
          frequency: mkParam(20000),
          Q: mkParam(1),
        }),
        createDynamicsCompressor: () => ({
          ...mkNode(),
          threshold: mkParam(-12),
          knee: mkParam(10),
          ratio: mkParam(5),
          attack: mkParam(0.002),
          release: mkParam(0.2),
        }),
        createConvolver: () => ({ ...mkNode(), buffer: null }),
        createPanner: () => ({
          ...mkNode(),
          panningModel: 'HRTF',
          distanceModel: 'inverse',
          refDistance: 3,
          rolloffFactor: 1,
          maxDistance: 10000,
          positionX: mkParam(),
          positionY: mkParam(),
          positionZ: mkParam(),
        }),
        createOscillator: () => ({
          ...mkNode(),
          type: 'sine',
          frequency: mkParam(440),
          start() {},
          stop() {},
        }),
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
    navigator: { userAgent: 'VitestV3Evidence' },
    location: {
      search: '',
      href: 'http://127.0.0.1:5173/sandstorm/index.html',
      origin: 'http://127.0.0.1:5173',
    },
    requestAnimationFrame: () => 0,
    __playedSounds: playedSounds,
    __setSimClockMs: (ms: number) => {
      simClockMs = ms;
    },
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
    vm.runInContext(fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8'), ctx, {
      filename: rel,
    });
  }

  vm.runInContext(
    `(() => {
      const c = document.createElement('canvas'); c.width = 8; c.height = 8;
      const t = new THREE.CanvasTexture(c);
      const fastSet = { map: t, normalMap: t, roughnessMap: t, bumpMap: t };
      if (typeof Tex !== 'undefined') {
        if (Tex.sets) for (const k of Object.keys(Tex.sets)) Tex.sets[k] = fastSet;
        Tex.get = () => fastSet;
        if (!Tex.sprites) Tex.sprites = { flash: t, flashSide: t, slashArc: t };
      }
      if (typeof Sound !== 'undefined' && typeof Sound.play === 'function') {
        const orig = Sound.play.bind(Sound);
        Sound.play = (name, opts) => { __playedSounds.push(String(name)); return orig(name, opts); };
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
        Effects.dropMag = () => {};
        Effects.slideDust = () => {};
        Effects.landDust = () => {};
        Effects.muzzleWisp = () => {};
        Effects.smokeBlocks = () => false;
      }

      globalThis.__makeTestEng = () => {
        const scene = new THREE.Scene();
        const world = new World();
        world.add(-60, -1, -60, 60, 0, 60, 'stone');
        world.build();
        const map = {
          id: 'dust', name: '炙热沙城', radarScale: 0.16, origin: -40,
          bounds: { minX: -58, maxX: 58, minY: -2, maxY: 25, minZ: -58, maxZ: 58 },
          spawns: {
            CT: [new THREE.Vector3(-12, 0, -12), new THREE.Vector3(-10, 0, -12), new THREE.Vector3(-8, 0, -12)],
            T: [new THREE.Vector3(12, 0, 12), new THREE.Vector3(10, 0, 12), new THREE.Vector3(8, 0, 12)],
          },
          sites: {
            A: { pos: new THREE.Vector3(-18, 0, 14), center: new THREE.Vector3(-18, 0, 14), min: [-22, 10], max: [-14, 18], r: 5 },
            B: { pos: new THREE.Vector3(18, 0, -14), center: new THREE.Vector3(18, 0, -14), min: [14, -18], max: [22, -10], r: 5 },
          },
          points: { A: new THREE.Vector3(-18, 0, 14), B: new THREE.Vector3(18, 0, -14), mid: new THREE.Vector3(0, 0, 0) },
          routes: { A: [['mid', 'A']], B: [['mid', 'B']] },
          holds: {
            A: [{ pos: new THREE.Vector3(-18, 0, 14), look: new THREE.Vector3(0, 1.5, 0) }],
            B: [{ pos: new THREE.Vector3(18, 0, -14), look: new THREE.Vector3(0, 1.5, 0) }],
            mid: [{ pos: new THREE.Vector3(0, 0, 0), look: new THREE.Vector3(0, 1.5, -10) }],
          },
          callouts: { A: new THREE.Vector3(-18, 0, 14), B: new THREE.Vector3(18, 0, -14), MID: new THREE.Vector3(0, 0, 0) },
          inSite: () => '',
          inBuyZone: () => true,
          radar: { minX: -60, maxX: 60, minZ: -60, maxZ: 60 },
        };
        const nav = { findPath: () => [], randomPoint: () => new THREE.Vector3(0, 0, 0), heightAt: () => 0 };
        const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
        const vmStub = { setTeam() {}, setWeapon() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
        return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
      };
    })();`,
    ctx,
  );

  return {
    ctx,
    playedSounds,
    setClockMs: (ms: number) => {
      simClockMs = ms;
    },
  };
}

describe('Sandstorm Post-V8 V3 Wave 3a Evidence & Formal Tests (#17, #34, #39)', { timeout: 30_000 }, () => {
  let ctx: vm.Context;
  let playedSounds: string[];
  let setClockMs: (ms: number) => void;

  beforeAll(() => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    const env = createFullRuntimeVm();
    ctx = env.ctx;
    playedSounds = env.playedSounds;
    setClockMs = env.setClockMs;
  }, 30_000);

  it('#17 (M01/M05): Continuous 128Hz multi-tick Host<->Client reconciliation over packet-loss/jitter/reconnect transport', () => {
    setClockMs(10_000);

    const report = vm.runInContext(
      `(() => {
        function mulberry32(seed) {
          let a = (seed >>> 0) || 1;
          return () => {
            a = (a + 0x6d2b79f5) >>> 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
          };
        }
        const r4 = (v) => Math.round(v * 10000) / 10000;
        const r2 = (v) => Math.round(v * 100) / 100;

        class SimTransportPipe {
          constructor(prng) {
            this.prng = prng;
            this.upMs = 15;
            this.downMs = 15;
            this.jitterMs = 0;
            this.loss = 0;
            this.reorder = 0;
            this.blackout = false;
            this.queue = [];
            this.nextOrder = 0;
            this.stats = { sent: 0, delivered: 0, dropped: 0, blackoutDropped: 0, reordered: 0, retransmits: 0 };
          }
          setProfile(p) {
            this.upMs = p.upMs;
            this.downMs = p.downMs;
            this.jitterMs = p.jitterMs;
            this.loss = p.loss;
            this.reorder = p.reorder || 0;
          }
          enqueue(dir, nowMs, fromPid, rawPayload, reliable) {
            const payload = JSON.parse(JSON.stringify(rawPayload));
            this.stats.sent++;
            if (this.blackout) {
              this.stats.dropped++;
              this.stats.blackoutDropped++;
              return;
            }
            if (!reliable && this.loss > 0 && this.prng() < this.loss) {
              this.stats.dropped++;
              return;
            }
            const base = dir === 'up' ? this.upMs : this.downMs;
            const jDelta = this.jitterMs > 0 ? (this.prng() * 2 - 1) * this.jitterMs : 0;
            let delay = Math.max(base > 0 ? 1 : 0, base + jDelta);
            if (this.reorder > 0 && this.prng() < this.reorder) {
              this.stats.reordered++;
              delay += 20 + this.prng() * 35;
            }
            if (reliable && this.loss > 0 && this.prng() < this.loss) {
              this.stats.retransmits++;
              delay += Math.max(25, (this.upMs + this.downMs) * 0.9);
            }
            this.queue.push({ dir, deliverAt: nowMs + delay, order: ++this.nextOrder, fromPid, payload });
          }
          drain(dir, nowMs, handler) {
            const due = [];
            const rem = [];
            for (const item of this.queue) {
              if (item.dir === dir && item.deliverAt <= nowMs + 1e-6) due.push(item);
              else rem.push(item);
            }
            this.queue = rem;
            due.sort((a, b) => (a.deliverAt !== b.deliverAt ? a.deliverAt - b.deliverAt : a.order - b.order));
            for (const item of due) {
              if (this.blackout) {
                this.stats.dropped++;
                this.stats.blackoutDropped++;
                continue;
              }
              this.stats.delivered++;
              handler(item);
            }
          }
        }

        function createLinkedHostClient(modeId, teamForRemote, seed) {
          const prng = mulberry32(seed);
          Math.random = prng;
          const pipe = new SimTransportPipe(prng);
          let simNowMs = 10_000;
          __setSimClockMs(simNowMs);

          const hostEng = __makeTestEng();
          const hostConn = {
            id: 1,
            transport: 'p2p',
            isPeerP2P: () => true,
            peerTransport: () => 'p2p',
            p2pCounts: () => ({ total: 1, direct: 1, turn: 0 }),
            sendTo(to, msg) { if (to === '*' || to === 2) pipe.enqueue('down', simNowMs, 1, msg, true); },
            sendToFast(to, msg) { if (to === '*' || to === 2) pipe.enqueue('down', simNowMs, 1, msg, false); },
            broadcastGame(json, unreliable, pids, binObj) {
              const pkt = binObj || (typeof json === 'string' ? JSON.parse(json) : null);
              if (pkt) pipe.enqueue('down', simNowMs, 1, pkt, !unreliable);
            },
          };
          const hostNet = new NetHost(hostConn);
          const hostGame = new Game(hostEng, { mode: modeId, size: 1, team: 'CT', net: hostNet });
          // Remove extra bots so movement & reconciliation are isolated to Host + Remote Player
          hostGame.actors = [hostGame.player];
          hostGame.player.pos.set(-28, 0, -28);
          hostGame.player.alive = true;

          const remoteActor = new Actor(hostGame, { name: 'RemoteGuest', team: teamForRemote, remote: true, pid: 2 });
          remoteActor.sfx = () => {};
          remoteActor.spawnAt(new THREE.Vector3(0, 0, 0), 0);
          remoteActor.giveWeapon('ak47');
          remoteActor.slot = 'primary';
          remoteActor.weapon = remoteActor.inv.primary;
          hostGame.actors.push(remoteActor);
          hostGame.frozen = false;

          const cliEng = __makeTestEng();
          const cliConn = {
            id: 2,
            transport: 'p2p',
            send(msg) { pipe.enqueue('up', simNowMs, 2, msg, true); },
            sendFast(msg) { pipe.enqueue('up', simNowMs, 2, msg, false); },
          };
          const cliNet = new NetClient(cliConn, false);
          const cliGame = new Game(cliEng, { mode: modeId, size: 1, team: teamForRemote, net: cliNet });
          cliGame.player.id = remoteActor.id;
          cliGame.player.pid = 2;
          cliGame.player.team = teamForRemote;
          cliGame.player.spawnAt(new THREE.Vector3(0, 0, 0), 0);
          cliGame.player.spawnSeq = remoteActor.spawnSeq;
          cliGame.player.giveWeapon('ak47');
          cliGame.player.slot = 'primary';
          cliGame.player.weapon = cliGame.player.inv.primary;
          cliGame.actors = [cliGame.player];
          cliNet.myId = remoteActor.id;
          cliNet.byId.set(remoteActor.id, cliGame.player);
          cliGame.frozen = false;

          const stepOneTick = (tickIdx, phaseRec) => {
            simNowMs = 10_000 + tickIdx * (1000 / 128);
            __setSimClockMs(simNowMs);
            pipe.drain('up', simNowMs, (it) => hostNet.onMessage(it.fromPid, it.payload));
            pipe.drain('down', simNowMs, (it) => {
              const before = it.payload && it.payload.t === 's' ? cliGame.player.pos.clone() : null;
              cliNet._dispatchMessage(it.fromPid, it.payload);
              if (before) {
                const corr = before.distanceTo(cliGame.player.pos);
                if (corr > 1e-4 && phaseRec) {
                  phaseRec.corrections.push(corr);
                }
              }
            });
            cliGame.tick(TICK);
            cliNet.update(TICK);
            hostGame.tick(TICK);
            const drift = remoteActor.pos.distanceTo(cliGame.player.pos);
            if (phaseRec) {
              if (drift > phaseRec.maxDrift) phaseRec.maxDrift = drift;
              if (drift > 0.1) phaseRec.lastAbove01Ms = simNowMs;
            }
            return { simNowMs, drift };
          };

          const summarizePhase = (name, startHostPos, startCliPos, rec, settleStartMs, extra) => {
            const hostDisp = Math.hypot(remoteActor.pos.x - startHostPos.x, remoteActor.pos.z - startHostPos.z);
            const cliDisp = Math.hypot(cliGame.player.pos.x - startCliPos.x, cliGame.player.pos.z - startCliPos.z);
            const finalDrift = remoteActor.pos.distanceTo(cliGame.player.pos);
            const recoveryMs = settleStartMs != null
              ? Math.max(0, (rec.lastAbove01Ms != null && rec.lastAbove01Ms >= settleStartMs) ? (rec.lastAbove01Ms - settleStartMs + (1000 / 128)) : 0)
              : 0;
            const maxCorr = rec.corrections.length ? Math.max(...rec.corrections) : 0;
            return Object.assign({
              phase: name,
              hostSpeedMul: r4(hostGame.getModeSpeedMultiplier(remoteActor)),
              clientSpeedMul: r4(cliGame.getModeSpeedMultiplier(cliGame.player)),
              hostDisplacementM: r4(hostDisp),
              clientDisplacementM: r4(cliDisp),
              displacementDiffM: r4(Math.abs(hostDisp - cliDisp)),
              correctionCount: rec.corrections.length,
              maxCorrectionM: r4(maxCorr),
              maxInPhaseDriftM: r4(rec.maxDrift),
              recoveryToUnder01mMs: r2(recoveryMs),
              finalDriftM: r4(finalDrift),
            }, extra || {});
          };

          // Initial handshake sync
          hostNet.sendSyncTo(2, true);
          hostNet.forceStateSync();
          for (let i = 0; i < 32; i++) stepOneTick(i, null);

          return { pipe, hostGame, hostNet, remoteActor, cliGame, cliNet, stepOneTick, summarizePhase };
        }

        // ============================================================
        //  SCENARIO 1: M01 HEIST (6 Continuous Phases at 128Hz)
        // ============================================================
        const heistSim = createLinkedHostClient('heist', 'CT', 19542);
        const { pipe: hPipe, hostGame: hG, hostNet: hNet, remoteActor: hRem, cliGame: hCG, stepOneTick: hStep, summarizePhase: hSum } = heistSim;
        hG.mode.phase = 'live';
        hG.mode.t = 0;
        // Place extract zone conveniently at z = -34 so phase (d) walks smoothly into extraction
        hG.mode.extractZones.CT = { x: 0, y: 0, z: -34 };
        hG.mode.extractRadius = 3.5;
        hG.mode.bags.clear();

        let hTick = 32;
        const heistPhases = [];

        const runHeistMove = (name, moveTicks, settleTicks, cfg, setupFn, extraFn) => {
          if (cfg) hPipe.setProfile(cfg);
          if (setupFn) setupFn();
          const rec = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
          const sH = hRem.pos.clone();
          const sC = hCG.player.pos.clone();
          let lastMs = 10_000 + hTick * (1000 / 128);
          for (let i = 0; i < moveTicks; i++) {
            hCG.player.cmd.fwd = 1;
            hCG.player.cmd.side = 0;
            hCG.player.yaw = 0;
            lastMs = hStep(hTick++, rec).simNowMs;
          }
          // Restore clean link during settle if this was a loss/jitter burst so recovery time to <0.1m is measured cleanly
          const settleStartMs = lastMs;
          if (cfg && cfg.loss > 0) hPipe.setProfile({ upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 });
          for (let i = 0; i < settleTicks; i++) {
            hCG.player.cmd.fwd = 0;
            hCG.player.cmd.side = 0;
            hStep(hTick++, rec);
          }
          heistPhases.push(hSum(name, sH, sC, rec, settleStartMs, extraFn ? extraFn() : null));
        };

        // (a) Normal movement before carrying gold (1.0x speed)
        runHeistMove('a_normal_pre_carry', 128, 48, { upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 }, () => {
          hRem.pos.set(0, 0, 10);
          hRem.vel.set(0, 0, 0);
          hCG.player.pos.set(0, 0, 10);
          hCG.player.vel.set(0, 0, 0);
          hNet.forceStateSync();
        });

        // (b) Carrying gold (0.82x speed penalty active)
        let activeBagId = null;
        runHeistMove('b_carrying_gold', 160, 48, { upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 }, () => {
          const bag = hG.mode.spawnLootBag('crate', 4000, { x: hRem.pos.x, y: 0, z: hRem.pos.z }, 'ground');
          activeBagId = bag.lootId;
          hG.mode.tryPickupLoot(hRem, activeBagId);
          // Allow 16 ticks for snapshot carrying mv9 to reach client naturally over pipe
          for (let i = 0; i < 16; i++) { hCG.player.cmd.fwd = 0; hStep(hTick++, null); }
        }, () => ({ carryingAfter: Boolean(hG.mode.getCarriedBag(hRem)) }));

        // (c) Gold drop (speed restored to 1.0x)
        runHeistMove('c_gold_dropped_restored', 128, 48, { upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 }, () => {
          hG.mode.dropLoot(hRem, 'manual');
          // Move bag aside so auto-pickup doesn't instantly re-grab it during drop-speed measurement
          const b = hG.mode.bags.get(activeBagId);
          if (b) b.pos = { x: 25, y: 0, z: 25 };
          for (let i = 0; i < 16; i++) { hCG.player.cmd.fwd = 0; hStep(hTick++, null); }
        }, () => ({ carryingAfter: Boolean(hG.mode.getCarriedBag(hRem)) }));

        // (d) Gold pickup + extraction/delivery
        const scoreBeforeExtract = hG.mode.score.CT;
        runHeistMove('d_pickup_and_extract', 320, 64, { upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 }, () => {
          // Position near extract zone (z = -24, walking -Z toward z = -34)
          hRem.pos.set(0, 0, -24);
          hRem.vel.set(0, 0, 0);
          hCG.player.pos.set(0, 0, -24);
          hCG.player.vel.set(0, 0, 0);
          const bag2 = hG.mode.spawnLootBag('vault', 6000, { x: 0, y: 0, z: -24 }, 'ground');
          hG.mode.tryPickupLoot(hRem, bag2.lootId);
          for (let i = 0; i < 16; i++) { hCG.player.cmd.fwd = 0; hStep(hTick++, null); }
        }, () => ({
          scoreBefore: scoreBeforeExtract,
          scoreAfter: hG.mode.score.CT,
          extractedCash: hG.mode.score.CT - scoreBeforeExtract,
          carryingAfterExtract: Boolean(hG.mode.getCarriedBag(hRem)),
        }));

        // (e) 15% packet-loss + 80ms jitter burst while moving with gold
        runHeistMove('e_loss15_jitter80_carrying', 256, 128, { upMs: 55, downMs: 45, jitterMs: 80, loss: 0.15, reorder: 0.12 }, () => {
          hRem.pos.set(0, 0, 18);
          hRem.vel.set(0, 0, 0);
          hCG.player.pos.set(0, 0, 18);
          hCG.player.vel.set(0, 0, 0);
          const bag3 = hG.mode.spawnLootBag('crate', 5000, { x: 0, y: 0, z: 18 }, 'ground');
          hG.mode.tryPickupLoot(hRem, bag3.lootId);
          hPipe.setProfile({ upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 });
          for (let i = 0; i < 16; i++) { hCG.player.cmd.fwd = 0; hStep(hTick++, null); }
          hPipe.setProfile({ upMs: 55, downMs: 45, jitterMs: 80, loss: 0.15, reorder: 0.12 });
        }, () => ({ carryingDuringBurst: Boolean(hG.mode.getCarriedBag(hRem)) }));

        // (f) Client disconnect & reconnect mid-carry
        (() => {
          const rec = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
          const sH = hRem.pos.clone();
          const sC = hCG.player.pos.clone();
          // Ensure carrying gold at start of phase (f)
          if (!hG.mode.getCarriedBag(hRem)) {
            const b4 = hG.mode.spawnLootBag('crate', 4500, { x: hRem.pos.x, y: 0, z: hRem.pos.z }, 'ground');
            hG.mode.tryPickupLoot(hRem, b4.lootId);
          }
          const carryingBeforeDisc = Boolean(hG.mode.getCarriedBag(hRem));
          // Trigger disconnect blackout (0.65s = 84 ticks) while client keeps trying to walk forward!
          hPipe.blackout = true;
          hG.setRemoteDisconnected(2, true);
          for (let i = 0; i < 84; i++) {
            hCG.player.cmd.fwd = 1;
            hCG.player.cmd.side = 0;
            hStep(hTick++, rec);
          }
          const driftAtReconnect = hRem.pos.distanceTo(hCG.player.pos);
          const bagDroppedOnDisconnect = !hG.mode.getCarriedBag(hRem);
          // Reconnect!
          hPipe.blackout = false;
          hPipe.setProfile({ upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 });
          hG.setRemoteDisconnected(2, false);
          hNet.sendSyncTo(2, true);
          hNet.forceStateSync();
          const reconnectAtMs = 10_000 + hTick * (1000 / 128);
          for (let i = 0; i < 160; i++) {
            hCG.player.cmd.fwd = 0;
            hCG.player.cmd.side = 0;
            hStep(hTick++, rec);
          }
          heistPhases.push(hSum('f_disconnect_reconnect_mid_carry', sH, sC, rec, reconnectAtMs, {
            carryingBeforeDisconnect: carryingBeforeDisc,
            bagDroppedSafelyOnDisconnect: bagDroppedOnDisconnect,
            driftAtReconnectM: r4(driftAtReconnect),
            bagReacquiredAfterReconnect: Boolean(hG.mode.getCarriedBag(hRem)),
          }));
        })();

        // ============================================================
        //  SCENARIO 2: M05 PROP HUNT (4 Continuous Phases at 128Hz)
        // ============================================================
        const runPropHuntScenario = (roleLabel, team, isHunterFlag, expectedFinalMul, seedOffset) => {
          const phSim = createLinkedHostClient('prophunt', team, 19542 + seedOffset);
          const { pipe: pPipe, hostGame: pG, hostNet: pNet, remoteActor: pRem, cliGame: pCG, stepOneTick: pStep, summarizePhase: pSum } = phSim;
          // Keep at least one alive stationary T hider & CT hunter so round stays in 'live' across all 4 phases including disconnect
          pG.player.isHunter = true;
          pG.player.isProp = false;
          const anchorHider = new Actor(pG, { name: 'AnchorHider', team: 'T', isBot: false });
          anchorHider.sfx = () => {};
          anchorHider.isHunter = false;
          anchorHider.isProp = true;
          anchorHider.spawnAt(new THREE.Vector3(-35, 0, -35), 0);
          pG.mode.disguiseAs(anchorHider, 'crate');
          pG.actors.push(anchorHider);

          pG.mode.phase = 'live';
          pG.mode.finalPhaseSec = 30;
          pG.mode.t = 32.0; // 2s before entering final phase!
          pRem.isHunter = isHunterFlag;
          pRem.isProp = !isHunterFlag;
          pCG.player.isHunter = isHunterFlag;
          pCG.player.isProp = !isHunterFlag;
          if (!isHunterFlag) {
            pG.mode.disguiseAs(pRem, 'crate');
            pCG.player.propId = 'crate';
            pCG.player.propDims = Object.assign({}, ModesV9.PROP_CATALOG.crate.dims);
          }
          pRem.pos.set(0, 0, 22);
          pRem.vel.set(0, 0, 0);
          pCG.player.pos.set(0, 0, 22);
          pCG.player.vel.set(0, 0, 0);
          pNet.forceStateSync();
          let pTick = 32;
          for (let i = 0; i < 20; i++) { pCG.player.cmd.fwd = 0; pStep(pTick++, null); }

          const phases = [];
          const runPhMove = (name, moveTicks, settleTicks, cfg, extraFn) => {
            if (cfg) pPipe.setProfile(cfg);
            const rec = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
            const sH = pRem.pos.clone();
            const sC = pCG.player.pos.clone();
            let lastMs = 10_000 + pTick * (1000 / 128);
            for (let i = 0; i < moveTicks; i++) {
              pCG.player.cmd.fwd = 1;
              pCG.player.cmd.side = 0;
              pCG.player.yaw = 0;
              lastMs = pStep(pTick++, rec).simNowMs;
            }
            const settleStartMs = lastMs;
            if (cfg && cfg.loss > 0) pPipe.setProfile({ upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 });
            for (let i = 0; i < settleTicks; i++) {
              pCG.player.cmd.fwd = 0;
              pCG.player.cmd.side = 0;
              pStep(pTick++, rec);
            }
            phases.push(pSum(name, sH, sC, rec, settleStartMs, extraFn ? extraFn() : null));
          };

          // (a) Normal movement before final phase (t: 32.0 -> ~30.6s, speedMul = 1.0)
          runPhMove('a_normal_pre_final', 128, 40, { upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 }, () => ({
            modeTimeLeftSec: r2(pG.mode.t),
            finalPhaseActive: pG.mode.t <= pG.mode.finalPhaseSec,
          }));

          // (b) Final-phase transition (t naturally ticks across 30.0s -> Host broadcasts mv9 -> Client updates speedMul to 1.20 / 1.15)
          runPhMove('b_final_phase_speedup', 256, 48, { upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 }, () => ({
            modeTimeLeftSec: r2(pG.mode.t),
            finalPhaseActive: pG.mode.t <= pG.mode.finalPhaseSec,
            expectedFinalMul,
          }));

          // (c) 15% packet-loss + 80ms jitter burst during speed boost
          pRem.pos.set(0, 0, 22); pRem.vel.set(0, 0, 0);
          pCG.player.pos.set(0, 0, 22); pCG.player.vel.set(0, 0, 0);
          pNet.forceStateSync();
          for (let i = 0; i < 16; i++) { pCG.player.cmd.fwd = 0; pStep(pTick++, null); }
          runPhMove('c_loss15_jitter80_final', 256, 128, { upMs: 55, downMs: 45, jitterMs: 80, loss: 0.15, reorder: 0.12 }, () => ({
            modeTimeLeftSec: r2(pG.mode.t),
          }));

          // (d) Disconnect & reconnect during final phase
          (() => {
            const rec = { corrections: [], maxDrift: 0, lastAbove01Ms: null };
            const sH = pRem.pos.clone();
            const sC = pCG.player.pos.clone();
            pPipe.blackout = true;
            pG.setRemoteDisconnected(2, true);
            for (let i = 0; i < 84; i++) {
              pCG.player.cmd.fwd = 1;
              pCG.player.cmd.side = 0;
              pStep(pTick++, rec);
            }
            const driftAtReconnect = pRem.pos.distanceTo(pCG.player.pos);
            pPipe.blackout = false;
            pPipe.setProfile({ upMs: 15, downMs: 15, jitterMs: 0, loss: 0, reorder: 0 });
            pG.setRemoteDisconnected(2, false);
            pNet.sendSyncTo(2, true);
            pNet.forceStateSync();
            const reconnectAtMs = 10_000 + pTick * (1000 / 128);
            for (let i = 0; i < 160; i++) {
              pCG.player.cmd.fwd = 0;
              pCG.player.cmd.side = 0;
              pStep(pTick++, rec);
            }
            phases.push(pSum('d_disconnect_reconnect_final', sH, sC, rec, reconnectAtMs, {
              driftAtReconnectM: r4(driftAtReconnect),
              modeTimeLeftSec: r2(pG.mode.t),
            }));
          })();

          return { role: roleLabel, expectedFinalMul, phases, pipeStats: pPipe.stats };
        };

        const propHuntHunter = runPropHuntScenario('hunter', 'CT', true, 1.20, 100);
        const propHuntHider = runPropHuntScenario('hider', 'T', false, 1.15, 200);

        return {
          finding: '#17',
          tickRateHz: 128,
          seed: 19542,
          heist: { phases: heistPhases, pipeStats: hPipe.stats },
          prophunt: { hunter: propHuntHunter, hider: propHuntHider },
        };
      })();`,
      ctx,
    );

    // Format readable log and persist structured JSON + raw log
    const lines: string[] = [
      '=== SANDSTORM Post-V8 V3 — #17 M01/M05 Continuous 128Hz Host<->Client Reconciliation ===',
      `Seed: ${report.seed} | TickRate: ${report.tickRateHz}Hz`,
      '',
      '--- M01 Heist (6 Continuous Phases) ---',
    ];
    for (const p of report.heist.phases) {
      lines.push(
        `  [${p.phase}] speedMul H/C=${p.hostSpeedMul}/${p.clientSpeedMul} | disp H=${p.hostDisplacementM}m C=${p.clientDisplacementM}m diff=${p.displacementDiffM}m | corr count=${p.correctionCount} max=${p.maxCorrectionM}m | recovery<0.1m=${p.recoveryToUnder01mMs}ms | finalDrift=${p.finalDriftM}m`,
      );
    }
    lines.push(
      `  Heist Pipe: sent=${report.heist.pipeStats.sent} delivered=${report.heist.pipeStats.delivered} dropped=${report.heist.pipeStats.dropped} (blackout=${report.heist.pipeStats.blackoutDropped}) reordered=${report.heist.pipeStats.reordered} retransmits=${report.heist.pipeStats.retransmits}`,
    );
    lines.push('');
    for (const roleKey of ['hunter', 'hider'] as const) {
      const sc = report.prophunt[roleKey];
      lines.push(`--- M05 Prop Hunt (${sc.role}, finalMul=${sc.expectedFinalMul}x, 4 Continuous Phases) ---`);
      for (const p of sc.phases) {
        lines.push(
          `  [${p.phase}] speedMul H/C=${p.hostSpeedMul}/${p.clientSpeedMul} | disp H=${p.hostDisplacementM}m C=${p.clientDisplacementM}m diff=${p.displacementDiffM}m | corr count=${p.correctionCount} max=${p.maxCorrectionM}m | recovery<0.1m=${p.recoveryToUnder01mMs}ms | finalDrift=${p.finalDriftM}m`,
        );
      }
      lines.push(
        `  PropHunt(${sc.role}) Pipe: sent=${sc.pipeStats.sent} delivered=${sc.pipeStats.delivered} dropped=${sc.pipeStats.dropped} (blackout=${sc.pipeStats.blackoutDropped}) reordered=${sc.pipeStats.reordered}`,
      );
    }

    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '17-m01-m05-reconcile.json'),
      JSON.stringify(report, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '17-m01-m05-reconcile.log'),
      lines.join('\n') + '\n',
      'utf8',
    );

    // Formal assertions on M01 Heist
    const hByName = Object.fromEntries(report.heist.phases.map((p: any) => [p.phase, p]));
    expect(hByName.a_normal_pre_carry.hostSpeedMul).toBeCloseTo(1.0, 4);
    expect(hByName.a_normal_pre_carry.clientSpeedMul).toBeCloseTo(1.0, 4);
    expect(hByName.a_normal_pre_carry.finalDriftM).toBeLessThan(0.1);

    expect(hByName.b_carrying_gold.hostSpeedMul).toBeLessThan(1.0);
    expect(hByName.b_carrying_gold.clientSpeedMul).toBeCloseTo(hByName.b_carrying_gold.hostSpeedMul, 4);
    expect(hByName.b_carrying_gold.finalDriftM).toBeLessThan(0.1);
    // Equal-time displacement rate while carrying is strictly slower than normal movement
    expect(hByName.b_carrying_gold.hostDisplacementM / 160).toBeLessThan(
      hByName.a_normal_pre_carry.hostDisplacementM / 128,
    );

    expect(hByName.c_gold_dropped_restored.hostSpeedMul).toBeCloseTo(1.0, 4);
    expect(hByName.c_gold_dropped_restored.clientSpeedMul).toBeCloseTo(1.0, 4);
    expect(hByName.c_gold_dropped_restored.finalDriftM).toBeLessThan(0.1);

    expect(hByName.d_pickup_and_extract.extractedCash).toBe(6000);
    expect(hByName.d_pickup_and_extract.carryingAfterExtract).toBe(false);
    expect(hByName.d_pickup_and_extract.hostSpeedMul).toBeCloseTo(1.0, 4);
    expect(hByName.d_pickup_and_extract.clientSpeedMul).toBeCloseTo(1.0, 4);
    expect(hByName.d_pickup_and_extract.finalDriftM).toBeLessThan(0.1);

    expect(hByName.e_loss15_jitter80_carrying.carryingDuringBurst).toBe(true);
    expect(hByName.e_loss15_jitter80_carrying.finalDriftM).toBeLessThan(0.1);
    expect(hByName.e_loss15_jitter80_carrying.recoveryToUnder01mMs).toBeLessThan(1000);

    expect(hByName.f_disconnect_reconnect_mid_carry.carryingBeforeDisconnect).toBe(true);
    expect(hByName.f_disconnect_reconnect_mid_carry.bagDroppedSafelyOnDisconnect).toBe(true);
    expect(hByName.f_disconnect_reconnect_mid_carry.driftAtReconnectM).toBeGreaterThan(1.0);
    expect(hByName.f_disconnect_reconnect_mid_carry.correctionCount).toBeGreaterThanOrEqual(1);
    expect(hByName.f_disconnect_reconnect_mid_carry.finalDriftM).toBeLessThan(0.1);
    expect(hByName.f_disconnect_reconnect_mid_carry.recoveryToUnder01mMs).toBeLessThan(1000);

    // Formal assertions on M05 PropHunt (Hunter 1.20x & Hider 1.15x)
    for (const [roleKey, expMul] of [
      ['hunter', 1.2],
      ['hider', 1.15],
    ] as const) {
      const pMap = Object.fromEntries(
        report.prophunt[roleKey].phases.map((p: any) => [p.phase, p]),
      );
      expect(pMap.a_normal_pre_final.hostSpeedMul).toBeCloseTo(1.0, 4);
      expect(pMap.a_normal_pre_final.clientSpeedMul).toBeCloseTo(1.0, 4);
      expect(pMap.a_normal_pre_final.finalDriftM).toBeLessThan(0.1);

      expect(pMap.b_final_phase_speedup.finalPhaseActive).toBe(true);
      expect(pMap.b_final_phase_speedup.hostSpeedMul).toBeCloseTo(expMul, 4);
      expect(pMap.b_final_phase_speedup.clientSpeedMul).toBeCloseTo(expMul, 4);
      expect(pMap.b_final_phase_speedup.finalDriftM).toBeLessThan(0.1);

      expect(pMap.c_loss15_jitter80_final.finalDriftM).toBeLessThan(0.1);
      expect(pMap.c_loss15_jitter80_final.recoveryToUnder01mMs).toBeLessThan(1000);

      expect(pMap.d_disconnect_reconnect_final.driftAtReconnectM).toBeGreaterThan(1.0);
      expect(pMap.d_disconnect_reconnect_final.correctionCount).toBeGreaterThanOrEqual(1);
      expect(pMap.d_disconnect_reconnect_final.finalDriftM).toBeLessThan(0.1);
      expect(pMap.d_disconnect_reconnect_final.recoveryToUnder01mMs).toBeLessThan(1000);
    }
  });

  it('#34 (W02 db_shotgun): 4-Preset Weak-Net (clean/wifi-jitter/cellular/harsh-loss) + Host/Client 1.55x Recoil Parity Regression', () => {
    const report = runAllDbShotgunWeakNet(19542);
    const formatted = formatDbShotgunReport(report);

    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '34-db-shotgun-weaknet.json'),
      JSON.stringify(report, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '34-db-shotgun-weaknet.log'),
      formatted + '\n',
      'utf8',
    );

    // Explicit regression assertion for authorized net.js fix:
    // Single-barrel 1.0x kick (4.715 at RNG=0.5) & Double-barrel 1.55x kick (7.30825 at RNG=0.5) match 1:1!
    expect(report.recoilParity.singleBarrel.pelletsMatch).toBe(true);
    expect(report.recoilParity.singleBarrel.intervalMatch).toBe(true);
    expect(report.recoilParity.singleBarrel.recoilParityOk).toBe(true);
    expect(report.recoilParity.singleBarrel.host.punchP).toBeCloseTo(4.715, 4);
    expect(report.recoilParity.singleBarrel.client.punchP).toBeCloseTo(4.715, 4);

    expect(report.recoilParity.doubleBarrel.pelletsMatch).toBe(true);
    expect(report.recoilParity.doubleBarrel.intervalMatch).toBe(true);
    expect(report.recoilParity.doubleBarrel.recoilParityOk).toBe(true);
    expect(report.recoilParity.doubleBarrel.host.punchP).toBeCloseTo(7.30825, 4);
    expect(report.recoilParity.doubleBarrel.client.punchP).toBeCloseTo(7.30825, 4);
    expect(report.recoilParity.doubleBarrel.pitchKickRatioHostOverClient).toBeCloseTo(1.0, 4);

    // Honest default buy-menu switch checks across all 8 weapons
    const buyRows = Object.fromEntries(report.buyAvailability.rows.map((r: any) => [r.id, r]));
    expect(buyRows.db_shotgun.isRegularBuyEnabledDefault).toBe(false);
    expect(buyRows.db_shotgun.inBuyMenuExtrasDefault.tdm).toBe(false);
    expect(buyRows.db_shotgun.gameBuyStateDefault.tdm).toBe(false);
    expect(buyRows.db_shotgun.gameBuyStateDefault.range).toBe(true);
    expect(buyRows.riot_shield.entertainmentOnly).toBe(true);
    expect(buyRows.riot_shield.inBuyMenuExtrasDefault.tdm).toBe(true);
    expect(buyRows.riot_shield.inBuyMenuExtrasDefault.compRanked).toBe(false);
    expect(buyRows.flare_gun.entertainmentOnly).toBe(true);
    expect(buyRows.flare_gun.inBuyMenuExtrasDefault.tdm).toBe(true);
    expect(buyRows.flare_gun.inBuyMenuExtrasDefault.compRanked).toBe(false);

    // All 4 weak-net presets pass every single assertion
    expect(report.presets.map((p: any) => p.preset)).toEqual([
      'clean',
      'wifi-jitter',
      'cellular',
      'harsh-loss',
    ]);
    for (const p of report.presets) {
      expect(p.pass, `Preset ${p.preset} assertions: ${JSON.stringify(p.assertions)}`).toBe(true);
      expect(p.assertions.singleBarrel9Pellets028s).toBe(true);
      expect(p.assertions.doubleBarrel18Pellets048s).toBe(true);
      expect(p.assertions.shellByShell0To1To2).toBe(true);
      expect(p.assertions.midReloadFireInterruptOk).toBe(true);
      expect(p.assertions.weaponSwitchInterruptOk).toBe(true);
      expect(p.assertions.soundCuesEmitted).toBe(true);
      expect(p.assertions.finalMagAndReserveMatch).toBe(true);
      expect(p.assertions.positionCorrectionBounded).toBe(true);
      expect(p.assertions.reconnectRecovered).toBe(true);
    }
    expect(report.summary.overallPass).toBe(true);
  });

  it('#39 (W01–W08): Exact same single-instance end-to-end chain (Buy -> 1P/3P -> HUD/Sound -> Bot AI -> Death Drop -> Pickup -> Reconnect -> Spectator -> Replay) + throwing_knife buy/refund regression', () => {
    setClockMs(20_000);
    playedSounds.length = 0;

    const chainReport = vm.runInContext(
      `(() => {
        const ALL_8 = ['mk14_dmr', 'db_shotgun', 'lever_rifle', 'mp5sd', 'riot_shield', 'crossbow', 'flare_gun', 'throwing_knife'];
        const vmInst = new ViewModel();

        // Explicit regression check for authorized game.js fix: buying throwing_knife must NOT drop/duplicate secondary pistol!
        const tkRegression = (() => {
          const hostEng = __makeTestEng();
          const hostNet = new NetHost({ id: 1, sendTo() {}, sendToFast() {}, broadcastGame() {}, peerTransport: () => 'ws', isPeerP2P: () => false });
          const g = new Game(hostEng, { mode: 'tdm', size: 1, team: 'CT', net: hostNet });
          g.mode.canBuy = () => true;
          const P = g.player;
          P.money = 16000;
          P.inv.secondary = new WeaponInst('usp');
          const origPistol = P.inv.secondary;
          WeaponsV9.setRegularBuyEnabled('throwing_knife', true);
          const beforeState = g.buyState(P, 'throwing_knife');
          const dropsBefore = g.drops.length;
          const bought = g.buy(P, 'throwing_knife', false);
          const dropsAfterBuy = g.drops.length;
          const pistolStillSame = P.inv.secondary === origPistol;
          const afterState = g.buyState(P, 'throwing_knife');
          const refunded = g.refund('throwing_knife', P);
          const afterRefundHasTk = Boolean(P.inv.throwingKnife);
          WeaponsV9.setRegularBuyEnabled('throwing_knife', false);
          return {
            beforeOk: beforeState.ok,
            beforeOwn: beforeState.own,
            bought,
            dropsDelta: dropsAfterBuy - dropsBefore,
            pistolStillSame,
            afterOwn: afterState.own,
            afterOk: afterState.ok,
            refunded,
            afterRefundHasTk,
          };
        })();

        const results = [];

        for (let idx = 0; idx < ALL_8.length; idx++) {
          const id = ALL_8[idx];
          const def = WEAPONS[id];
          const expectedUid = 'inst_' + id + '_v3';
          const isEntOnly = Boolean(def.entertainmentOnly);
          const targetSlot = id === 'throwing_knife' ? 'throwingKnife' : (def.slot === 1 ? 'primary' : 'secondary');

          // Reset all candidate switches to true default (false) before testing acquisition honestly
          for (const cid of ALL_8) WeaponsV9.setRegularBuyEnabled(cid, false);

          // Create fresh isolated Host + Client + Spectator games in TDM
          const hostEng = __makeTestEng();
          const hostNet = new NetHost({ id: 1, sendTo() {}, sendToFast() {}, broadcastGame() {}, peerTransport: () => 'ws', isPeerP2P: () => false });
          const host = new Game(hostEng, { mode: 'tdm', size: 1, team: 'CT', net: hostNet });
          host.mode.canBuy = () => true;
          host.frozen = false;
          host.matchGen = 10 + idx;
          host.mode.round = 1;

          // Clear default bots & construct deterministic Carrier (CT), Picker (CT), EnemyBot (T)
          const carrier = host.player;
          carrier.id = 1;
          carrier.team = 'CT';
          carrier.name = 'CarrierCT';
          carrier.money = 16000;
          carrier.spawnAt(new THREE.Vector3(0, 0, 0), 0);
          carrier.spawnProtect = 0;
          carrier.inv.primary = null;
          carrier.inv.secondary = id === 'flare_gun' ? null : new WeaponInst('usp');
          carrier.inv.throwingKnife = null;

          const picker = new Actor(host, { name: 'PickerCT', team: 'CT', isBot: false });
          picker.sfx = () => {};
          picker.id = 2;
          picker.model = new Models.Humanoid('CT');
          host.scene.add(picker.model.root);
          picker.spawnAt(new THREE.Vector3(-12, 0, 12), 0);
          picker.spawnProtect = 0;
          picker.inv.primary = null;
          picker.inv.secondary = null;
          picker.inv.throwingKnife = null;

          const enemyBot = new Actor(host, { name: 'BotTargetT', team: 'T', isBot: true });
          enemyBot.sfx = () => {};
          enemyBot.id = 3;
          enemyBot.brain = new BotBrain(enemyBot, host, 'cosmic');
          enemyBot.model = new Models.Humanoid('T');
          host.scene.add(enemyBot.model.root);
          enemyBot.spawnAt(new THREE.Vector3(0, 0, -8), Math.PI);
          enemyBot.spawnProtect = 0;
          enemyBot.giveWeapon('ak47');
          enemyBot.inv.primary = new WeaponInst('ak47');
          enemyBot.slot = 'primary';
          enemyBot.weapon = enemyBot.inv.primary;
          enemyBot.hp = 100;
          enemyBot.armor = 0;
          enemyBot.helmet = false;
          host.syncHitbox(enemyBot, true);

          host.actors = [carrier, picker, enemyBot];

          // ---------------- STEP 1: Legal Acquisition via Buy Menu ----------------
          const menuDefaultTdm = HUD.getEffectiveBuyMenu(host).flatMap((c) => c.items);
          const inDefaultTdmMenu = menuDefaultTdm.includes(id);
          const buyDefaultTdmOk = host.buyState(carrier, id).ok;

          // Check ranked comp restriction honestly (before starting RoundReplay so compHost constructor doesn't reset RoundReplay.matchGen!)
          const compHost = new Game(__makeTestEng(), { mode: 'comp', size: 1, team: 'CT', ranked: true });
          compHost.mode.canBuy = () => true;
          compHost.player.money = 16000;
          const compDefaultAllowed = compHost.buyState(compHost.player, id).ok;

          // Begin real RoundReplay recording for this weapon's round
          if (typeof RoundReplay !== 'undefined') {
            RoundReplay.beginMatch({ matchId: 'V3_W39_' + id, matchGen: host.matchGen, mapId: 'dust', modeId: 'tdm' });
            RoundReplay.beginRound({ matchGen: host.matchGen, round: 1, half: 1, mapId: 'dust', startTime: host.time, actors: host.actors });
            RoundReplay.recordSample(host, { matchGen: host.matchGen, round: 1, half: 1 });
          }

          let requiredSwitch = 'default_entertainment_room';
          if (!isEntOnly) {
            requiredSwitch = 'WeaponsV9.setRegularBuyEnabled(' + JSON.stringify(id) + ', true)';
            WeaponsV9.setRegularBuyEnabled(id, true);
          }
          const menuAfterSwitch = HUD.getEffectiveBuyMenu(host).flatMap((c) => c.items);
          const inMenuAfterSwitch = menuAfterSwitch.includes(id);
          const boughtOk = host.buy(carrier, id, false);
          const acquiredInst = carrier.inv[targetSlot];
          if (!acquiredInst || acquiredInst.id !== id) {
            throw new Error('Failed legal buy acquisition for ' + id);
          }
          // Tag THAT EXACT WeaponInst instance — NEVER call giveWeapon mid-chain!
          acquiredInst._auditInstUid = expectedUid;
          carrier.slot = targetSlot;
          carrier.weapon = acquiredInst;
          carrier.drawEnd = 0;
          carrier.nextFire = 0;
          const magAfterBuy = acquiredInst.mag;
          const reserveAfterBuy = acquiredInst.reserve;

          // ---------------- STEP 2: 1P ViewModel & 3P World Model Meshes ----------------
          const model1p = Models.weapon(id, 'default', { viewmodel: true, procedural: true });
          let meshCount1p = 0;
          if (model1p && model1p.group) model1p.group.traverse((o) => { if (o.isMesh) meshCount1p++; });
          const model3p = Models.thirdPerson(id, 'default', 0.08);
          let meshCount3p = 0;
          if (model3p && model3p.group) model3p.group.traverse((o) => { if (o.isMesh) meshCount3p++; });
          vmInst.setWeapon(id, 'default', 0.08, 'none');

          // ---------------- STEP 3 & 4: HUD Icon, Sound/Anim Event & Real Bot AI Behavior ----------------
          const iconMeta = WeaponsV9.getWeaponIcon(id);
          __playedSounds.length = 0;
          carrier.events.length = 0;
          // Aim directly at enemyBot chest at (0, 0, -8)
          carrier.pos.set(0, 0, 0);
          carrier.yaw = 0;
          carrier.pitch = 0;
          enemyBot.pos.set(0, 0, -8);
          enemyBot.yaw = Math.PI;
          enemyBot.hp = 100;
          enemyBot.alive = true;
          host.syncHitbox(enemyBot, true);

          const botBehavior = { kind: id, passed: false, detail: {} };
          let botOnDamagedByCarrier = false;
          const origBotOnDamaged = enemyBot.brain.onDamaged.bind(enemyBot.brain);
          enemyBot.brain.onDamaged = (att) => {
            if (att === carrier) botOnDamagedByCarrier = true;
            return origBotOnDamaged(att);
          };

          if (id === 'mk14_dmr') {
            // Test 1.6x <-> 4.2x scope toggle + real combat hit on enemyBot
            carrier.cmd.attack2Pressed = true;
            carrier.updateWeapon(TICK);
            const scope1 = carrier.scoped;
            carrier.cmd.attack2Pressed = true;
            carrier.updateWeapon(TICK);
            const scope2 = carrier.scoped;
            carrier.cmd.attack2Pressed = false;
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            botBehavior.detail = { scope1, scope2, botHpAfter: enemyBot.hp, botAlive: enemyBot.alive, botOnDamagedByCarrier };
            botBehavior.passed = scope1 === 1 && scope2 === 2 && enemyBot.hp < 100 && botOnDamagedByCarrier;
          } else if (id === 'db_shotgun') {
            // Close-range shot against enemyBot (9 pellets)
            enemyBot.pos.set(0, 0, -5);
            host.syncHitbox(enemyBot, true);
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            botBehavior.detail = { botHpAfter: enemyBot.hp, botAlive: enemyBot.alive, botOnDamagedByCarrier };
            botBehavior.passed = enemyBot.hp < 100 && botOnDamagedByCarrier;
          } else if (id === 'lever_rifle') {
            // Fire -> leverCycleLeft > 0 -> switch to secondary & back does NOT skip lever cycle -> bot damaged
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            const leverAfterShot = acquiredInst.leverCycleLeft;
            carrier.switchTo('secondary', true);
            carrier.switchTo('primary', true);
            const leverAfterSwitch = acquiredInst.leverCycleLeft;
            botBehavior.detail = { leverAfterShot, leverAfterSwitch, botHpAfter: enemyBot.hp, botAlive: enemyBot.alive, botOnDamagedByCarrier };
            botBehavior.passed = leverAfterShot > 0.5 && leverAfterSwitch > 0.5 && enemyBot.hp < 100 && botOnDamagedByCarrier;
          } else if (id === 'mp5sd') {
            // Real Bot sound-alert distance comparison: mp5sd (12m) vs unsuppressed mp9 (32m) at 16m & 8m
            const earBotFar = new Actor(host, { name: 'EarBot16m', team: 'T', isBot: true });
            earBotFar.sfx = () => {};
            earBotFar.id = 31;
            earBotFar.brain = new BotBrain(earBotFar, host, 'cosmic');
            earBotFar.brain.d = Object.assign({}, earBotFar.brain.d, { hear: 1.0 });
            earBotFar.model = new Models.Humanoid('T');
            host.scene.add(earBotFar.model.root);
            earBotFar.spawnAt(new THREE.Vector3(16, 0, 0), Math.PI);
            const earBotNear = new Actor(host, { name: 'EarBot8m', team: 'T', isBot: true });
            earBotNear.sfx = () => {};
            earBotNear.id = 32;
            earBotNear.brain = new BotBrain(earBotNear, host, 'cosmic');
            earBotNear.brain.d = Object.assign({}, earBotNear.brain.d, { hear: 1.0 });
            earBotNear.model = new Models.Humanoid('T');
            host.scene.add(earBotNear.model.root);
            earBotNear.spawnAt(new THREE.Vector3(8, 0, 0), Math.PI);
            host.actors.push(earBotFar, earBotNear);

            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            const farHeardMp5sd = earBotFar.brain.hearT >= host.time - 0.05;
            const nearHeardMp5sd = earBotNear.brain.hearT >= host.time - 0.05;

            // Compare unsuppressed MP9 at exact same 16m distance via real host.noise()
            earBotFar.brain.hearT = -99;
            host.noise(carrier, carrier.pos, WeaponsV9.getSoundRadius('mp9'));
            const farHeardMp9 = earBotFar.brain.hearT >= host.time - 0.05;
            // Remove extra ear bots before drop/reconnect
            host.actors = [carrier, picker, enemyBot];
            botBehavior.detail = {
              mp5sdRadiusM: WeaponsV9.getSoundRadius('mp5sd'),
              mp9RadiusM: WeaponsV9.getSoundRadius('mp9'),
              farBotDistM: 16,
              nearBotDistM: 8,
              farHeardMp5sd,
              nearHeardMp5sd,
              farHeardMp9,
              botHpAfter: enemyBot.hp,
            };
            botBehavior.passed = !farHeardMp5sd && nearHeardMp5sd && farHeardMp9 && enemyBot.hp < 100;
          } else if (id === 'riot_shield') {
            // Raise shield -> enemyBot shoots carrier from front (blocked!) -> flank shot from behind deals damage -> lower shield & fire sidearm
            carrier.setShieldRaised(true);
            const hpBeforeFront = carrier.hp;
            // Frontal shot from enemyBot at (0, 0, -8) toward carrier at (0, 0, 0) facing yaw=0 (-Z)
            host.syncHitbox(carrier, true);
            host.fireBullet(enemyBot, enemyBot.eyePos(new THREE.Vector3()), new THREE.Vector3(0, 0, 1), WEAPONS.ak47, {});
            const hpAfterFront = carrier.hp;
            // Flank shot from behind at (0, 0, +8) aimed at chest (non-lethal pistol round) deals real damage
            enemyBot.pos.set(0, 0, 8);
            const flankOrigin = enemyBot.eyePos(new THREE.Vector3());
            const flankTarget = new THREE.Vector3(0, 1.15, 0);
            const flankDir = flankTarget.clone().sub(flankOrigin).normalize();
            host.fireBullet(enemyBot, flankOrigin, flankDir, WEAPONS.glock, {});
            const hpAfterFlank = carrier.hp;
            // Restore enemyBot in front, lower shield and fire 1 pistol round to mutate mag
            enemyBot.pos.set(0, 0, -8);
            host.syncHitbox(enemyBot, true);
            carrier.setShieldRaised(false);
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            // Re-raise shield for spectator pose check after pickup
            botBehavior.detail = { hpBeforeFront, hpAfterFront, hpAfterFlank, frontalBlocked: hpAfterFront === hpBeforeFront, flankDamaged: hpAfterFlank < hpAfterFront };
            botBehavior.passed = hpAfterFront === hpBeforeFront && hpAfterFlank < hpAfterFront;
          } else if (id === 'crossbow') {
            // Fire real physical bolt -> step _stepV9WeaponsAndModes until bolt hits enemyBot!
            enemyBot.pos.set(0, 0, -8);
            enemyBot.hp = 100;
            host.syncHitbox(enemyBot, true);
            carrier.pitch = -0.02;
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            for (let s = 0; s < 30; s++) {
              host.time += 0.02;
              host._stepV9WeaponsAndModes(0.02);
              host._syncV9Visuals(0.02);
            }
            botBehavior.detail = { botHpAfter: enemyBot.hp, botAlive: enemyBot.alive, botAlerted: enemyBot.brain.alertBy === carrier };
            botBehavior.passed = enemyBot.hp < 100;
          } else if (id === 'flare_gun') {
            // Toggle flare mode to 'supply' via real RMB, fire downward-forward so flare lands and spawns real supply crate
            carrier.cmd.attack2Pressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack2Pressed = false;
            const flareModeAfterToggle = acquiredInst.flareMode;
            carrier.pitch = -0.45;
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            // Verify cooldown rejects immediate second fire without deducting ammo
            const cdCheck = host.canFireFlare(carrier, host.time);
            for (let s = 0; s < 60; s++) {
              host.time += 0.05;
              host._stepV9WeaponsAndModes(0.05);
              host._syncV9Visuals(0.05);
            }
            const supplyCratesCount = (host._v9Flares && host._v9Flares.getSupplyDrops) ? host._v9Flares.getSupplyDrops().length : 0;
            botBehavior.detail = {
              flareModeAfterToggle,
              cooldownActiveAfterFire: !cdCheck.ok && cdCheck.reason === 'cooldown',
              supplyCratesCount,
              flareMeshes: host._v9FlareMeshes ? host._v9FlareMeshes.size : 0,
              supplyMeshes: host._v9SupplyMeshes ? host._v9SupplyMeshes.size : 0,
            };
            botBehavior.passed = flareModeAfterToggle === 'supply' && !cdCheck.ok && supplyCratesCount >= 1;
          } else if (id === 'throwing_knife') {
            // Throw real knife at enemyBot (lethal 105+ damage, killBadge='throwing_knife', sticks on ground for recovery)
            enemyBot.pos.set(0, 0, -6);
            enemyBot.hp = 100;
            host.syncHitbox(enemyBot, true);
            carrier.pitch = -0.02;
            carrier.cmd.attack = true;
            carrier.cmd.attackPressed = true;
            carrier.updateWeapon(TICK);
            carrier.cmd.attack = false;
            carrier.cmd.attackPressed = false;
            for (let s = 0; s < 50; s++) {
              host.time += 0.04;
              host._stepV9WeaponsAndModes(0.04);
              host._syncV9Visuals(0.04);
            }
            const stuckKnives = host._v9Knives && host._v9Knives.getStuck ? host._v9Knives.getStuck() : [];
            botBehavior.detail = {
              botHpAfter: enemyBot.hp,
              botAlive: enemyBot.alive,
              stuckKnifeCount: stuckKnives.length,
              knifeMeshes: host._v9KnifeMeshes ? host._v9KnifeMeshes.size : 0,
            };
            botBehavior.passed = enemyBot.hp <= 0 && !enemyBot.alive && stuckKnives.length >= 1;
          }

          const soundsAfterFire = __playedSounds.slice();
          const carrierEventsAfterFire = carrier.events.map((e) => e.t);
          const magPostFire = acquiredInst.mag;
          const reservePostFire = acquiredInst.reserve;
          const ammoMutated = (magPostFire < magAfterBuy) || (reservePostFire < reserveAfterBuy);

          // Record replay sample after combat
          if (typeof RoundReplay !== 'undefined') {
            RoundReplay.recordSample(host, { matchGen: host.matchGen, round: 1, half: 1 });
          }

          // ---------------- STEP 5 & 6: Real Combat Death Drop + Another Living Actor Pickup ----------------
          let carrierDead = false;
          let dropAudit = null;
          let pickupAudit = null;
          let syncActor = picker;

          if (id === 'throwing_knife') {
            // Honest design record: throwing_knife is slot 3 owner-exclusive throwable/recoverable projectile;
            // kill() only drops primary||secondary, while thrown stuck knives recover uniquely to their living owner!
            const stuckBefore = host._v9Knives.getStuck();
            const stuckItem = stuckBefore[0];
            const kid = stuckItem ? (stuckItem.knifeId || stuckItem.id) : null;
            // 1) Non-owner (picker) walking onto stuck knife is strictly rejected ('not_owner')
            const nonOwnerTry = host._v9Knives.tryRecoverKnife(kid, picker);
            // 2) Living owner (carrier) walks onto stuck knife -> real _stepV9WeaponsAndModes recovers THAT EXACT knife into acquiredInst!
            const totalBeforeRecover = acquiredInst.mag + acquiredInst.reserve;
            carrier.pos.set(stuckItem.pos.x, stuckItem.pos.y, stuckItem.pos.z);
            host._stepV9WeaponsAndModes(0.02);
            const totalAfterRecover = acquiredInst.mag + acquiredInst.reserve;
            const dupAttempt = host._v9Knives.tryRecoverKnife(kid, carrier);
            syncActor = carrier;
            // Snapshot live recovered state for reconnect/spectator BEFORE testing combat death non-drop behavior
            const preDeathStateRow = hostNet.encodeState(carrier);
            const preDeathWorldSnap = host.worldSnapshot('CT');
            const preDeathSpecSnap = host.worldSnapshot(null);
            // 3) Revive enemyBot & kill carrier via real combat damage -> verify slot 3 throwing_knife does not enter host.drops
            if (!enemyBot.alive) {
              enemyBot.alive = true;
              enemyBot.hp = 100;
              enemyBot.spawnProtect = 0;
            }
            host.applyDamage(carrier, enemyBot, 250, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, 1), carrier.pos.clone(), false, false, {});
            carrierDead = !carrier.alive;
            const droppedInDropsArray = host.drops.some((d) => d && d.inst && d.inst.id === 'throwing_knife');
            dropAudit = {
              droppableOnDeathDesign: false,
              droppedInGroundDrops: droppedInDropsArray,
              stuckRecoverableCount: stuckBefore.length,
              stuckKnifeId: kid,
              nonOwnerRejectedReason: nonOwnerTry ? nonOwnerTry.reason : null,
            };
            pickupAudit = {
              exactSameObjectRef: carrier.inv.throwingKnife === acquiredInst,
              pickedUid: carrier.inv.throwingKnife ? carrier.inv.throwingKnife._auditInstUid : null,
              recoveredViaWorldWalk: totalAfterRecover === totalBeforeRecover + 1,
              duplicateRecoveryBlocked: !dupAttempt || dupAttempt.ok === false,
              pickerMag: acquiredInst.mag,
              pickerReserve: acquiredInst.reserve,
              _preDeathStateRow: preDeathStateRow,
              _preDeathWorldSnap: preDeathWorldSnap,
              _preDeathSpecSnap: preDeathSpecSnap,
            };
          } else {
            // Revive enemyBot briefly if killed by crossbow so it delivers lethal combat damage to carrier
            if (!enemyBot.alive) {
              enemyBot.alive = true;
              enemyBot.hp = 100;
              enemyBot.spawnProtect = 0;
            }
            host.applyDamage(carrier, enemyBot, 250, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, 1), carrier.pos.clone(), false, false, {});
            carrierDead = !carrier.alive;
            // Find THAT EXACT WeaponInst in host.drops (NEVER synthesized manually!)
            const dropEntry = host.drops.find((d) => d && d.inst === acquiredInst);
            dropAudit = {
              droppableOnDeathDesign: true,
              foundExactInstanceInDrops: Boolean(dropEntry),
              dropUid: dropEntry && dropEntry.inst ? dropEntry.inst._auditInstUid : null,
              dropMag: dropEntry && dropEntry.inst ? dropEntry.inst.mag : -1,
              dropReserve: dropEntry && dropEntry.inst ? dropEntry.inst.reserve : -1,
            };
            // Step drop slightly so it settles, then move living picker onto drop.pos -> real host.updateDrops(TICK) -> host.take()!
            if (dropEntry) {
              for (let k = 0; k < 20; k++) host.updateDrops(0.05);
              picker.pos.set(dropEntry.pos.x, 0, dropEntry.pos.z);
              picker.vel.set(0, 0, 0);
              host.updateDrops(TICK);
            }
            const pickedInst = picker.inv[targetSlot];
            if (pickedInst) {
              picker.slot = targetSlot;
              picker.weapon = pickedInst;
              if (id === 'riot_shield') picker.setShieldRaised(true);
            }
            pickupAudit = {
              exactSameObjectRef: pickedInst === acquiredInst,
              pickedUid: pickedInst ? pickedInst._auditInstUid : null,
              pickerMag: pickedInst ? pickedInst.mag : -1,
              pickerReserve: pickedInst ? pickedInst.reserve : -1,
              matchesPostFireAmmo: Boolean(pickedInst && pickedInst.mag === magPostFire && pickedInst.reserve === reservePostFire),
            };
          }

          // ---------------- STEP 9 (captured before fresh reconGame/specGame reset singleton RoundReplay!) ----------------
          if (typeof RoundReplay !== 'undefined') {
            RoundReplay.recordSample(host, { matchGen: host.matchGen, round: 1, half: 1 });
            RoundReplay.setMatchOver(true);
          }
          const replayExport = typeof RoundReplay !== 'undefined'
            ? RoundReplay.exportHistorySyncForViewer({ matchOver: true })
            : null;
          const r0 = replayExport && replayExport.rounds && replayExport.rounds[0];
          const rEvents = (r0 && Array.isArray(r0.events)) ? r0.events : [];
          const matchingWeaponEvents = rEvents.filter((ev) => ev && (ev.weaponId === id || ev.wid === id));
          const playbackAtEnd = (typeof RoundReplay !== 'undefined' && r0)
            ? RoundReplay.getFrameAt(Math.max(0, r0.duration || 0), { roundKey: r0.key, matchOver: true })
            : null;
          const replayAudit = {
            roundRecorded: Boolean(r0),
            totalEvents: rEvents.length,
            matchingWeaponEventCount: matchingWeaponEvents.length,
            matchingEventTypes: Array.from(new Set(matchingWeaponEvents.map((e) => e.type))),
            playbackEventCount: playbackAtEnd ? playbackAtEnd.events.length : 0,
            playbackHasWeaponEvent: Boolean(
              playbackAtEnd && playbackAtEnd.events.some((ev) => ev && (ev.weaponId === id || ev.wid === id))
            ),
          };

          // ---------------- STEP 7: Fresh NetClient Reconnect (encodeState + worldSnapshot) ----------------
          const stActor = id === 'throwing_knife' ? pickupAudit._preDeathStateRow : hostNet.encodeState(syncActor);
          const wSnap = id === 'throwing_knife' ? pickupAudit._preDeathWorldSnap : host.worldSnapshot('CT');
          const specSnap = id === 'throwing_knife' ? pickupAudit._preDeathSpecSnap : host.worldSnapshot(null);
          delete pickupAudit._preDeathStateRow;
          delete pickupAudit._preDeathWorldSnap;
          delete pickupAudit._preDeathSpecSnap;
          const reconEng = __makeTestEng();
          const reconNet = new NetClient({ id: 20, send() {}, sendFast() {} }, false);
          const reconGame = new Game(reconEng, { mode: 'tdm', size: 1, team: 'CT', net: reconNet });
          reconGame.player.id = syncActor.id;
          reconNet.myId = syncActor.id;
          reconNet.byId.set(syncActor.id, reconGame.player);
          reconNet.applyStatePacket([stActor], host.time + 0.05);
          reconGame.applyWorldSnapshot(wSnap);
          const reconWep = reconGame.player.weapon;
          const reconnectAudit = {
            slot: reconGame.player.slot,
            weaponId: reconWep ? reconWep.id : null,
            mag: reconWep ? reconWep.mag : -1,
            reserve: reconWep ? reconWep.reserve : -1,
            matchesPicker: Boolean(
              reconGame.player.slot === targetSlot &&
              reconWep && reconWep.id === id &&
              reconWep.mag === syncActor.weapon.mag &&
              reconWep.reserve === syncActor.weapon.reserve
            ),
            v9SnapPresent: Boolean(wSnap && wSnap.weaponsV9),
          };

          // ---------------- STEP 8: Spectator View ----------------
          const specEng = __makeTestEng();
          const specNet = new NetClient({ id: 30, send() {}, sendFast() {} }, true);
          const specGame = new Game(specEng, { mode: 'tdm', size: 1, team: 'CT', net: specNet, spec: true });
          const specMirror = new Actor(specGame, { name: syncActor.name, team: 'CT', isBot: false });
          specMirror.id = syncActor.id;
          specMirror.mirror = true;
          specGame.actors.push(specMirror);
          specNet.byId.set(syncActor.id, specMirror);
          specNet.applyStatePacket([stActor], host.time + 0.05);
          specGame.applyWorldSnapshot(specSnap);
          specGame._syncV9Visuals(0.02);
          const specAudit = {
            weaponId: specMirror.weapon ? specMirror.weapon.id : null,
            mag: specMirror.weapon ? specMirror.weapon.mag : -1,
            reserve: specMirror.weapon ? specMirror.weapon.reserve : -1,
            matchesPicker: Boolean(
              specMirror.weapon &&
              specMirror.weapon.id === id &&
              specMirror.weapon.mag === syncActor.weapon.mag &&
              specMirror.weapon.reserve === syncActor.weapon.reserve
            ),
            supplyVisibleForFlare: id === 'flare_gun' ? (specGame._v9SupplyMeshes.size >= 1) : true,
          };

          results.push({
            id,
            code: def.candidateCode,
            expectedUid,
            acquisition: {
              entertainmentOnly: isEntOnly,
              inDefaultTdmMenu,
              buyDefaultTdmOk,
              compDefaultAllowed,
              requiredSwitch,
              inMenuAfterSwitch,
              boughtOk,
              magAfterBuy,
              reserveAfterBuy,
            },
            models: { meshCount1p, meshCount3p },
            hudAndAudio: {
              hasIcon: Boolean(iconMeta && iconMeta.svg && iconMeta.label),
              label: iconMeta ? iconMeta.label : null,
              soundsCount: soundsAfterFire.length,
              events: carrierEventsAfterFire,
              ammoMutated,
              magPostFire,
              reservePostFire,
            },
            botBehavior,
            carrierDead,
            dropAudit,
            pickupAudit,
            reconnectAudit,
            specAudit,
            replayAudit,
          });
        }

        // Restore all switches back to default false
        for (const cid of ALL_8) WeaponsV9.setRegularBuyEnabled(cid, false);

        return { finding: '#39', tkRegression, weapons: results };
      })();`,
      ctx,
    );

    const logLines: string[] = [
      '=== SANDSTORM Post-V8 V3 — #39 W01–W08 Single-Instance Continuous End-to-End Chain ===',
      `throwing_knife Buy/Refund Regression: bought=${chainReport.tkRegression.bought} dropsDelta=${chainReport.tkRegression.dropsDelta} pistolIntact=${chainReport.tkRegression.pistolStillSame} ownAfter=${chainReport.tkRegression.afterOwn} refunded=${chainReport.tkRegression.refunded}`,
      '',
    ];
    for (const w of chainReport.weapons) {
      const dropInfo = w.dropAudit.droppableOnDeathDesign
        ? `dropExact=${w.dropAudit.foundExactInstanceInDrops}(uid=${w.dropAudit.dropUid},mag=${w.dropAudit.dropMag}/${w.dropAudit.dropReserve}) -> pickExact=${w.pickupAudit.exactSameObjectRef}(uid=${w.pickupAudit.pickedUid},mag=${w.pickupAudit.pickerMag}/${w.pickupAudit.pickerReserve})`
        : `nonDroppableSlot3Design(stuck=${w.dropAudit.stuckRecoverableCount}) -> walkRecover=${w.pickupAudit.recoveredViaWorldWalk}(dupBlocked=${w.pickupAudit.duplicateRecoveryBlocked},mag=${w.pickupAudit.pickerMag})`;
      logLines.push(
        `  ${w.code} ${w.id.padEnd(14)} | req=${w.acquisition.requiredSwitch} (defTdmMenu=${w.acquisition.inDefaultTdmMenu}, compDef=${w.acquisition.compDefaultAllowed}) | 1P/3P=${w.models.meshCount1p}/${w.models.meshCount3p} | bot=${w.botBehavior.passed} | ${dropInfo} | recon=${w.reconnectAudit.matchesPicker} | spec=${w.specAudit.matchesPicker} | replay=${w.replayAudit.playbackHasWeaponEvent}[${w.replayAudit.matchingEventTypes.join(',')}]`,
      );
    }

    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '39-w01-w08-chain.json'),
      JSON.stringify(chainReport, null, 2) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, '39-w01-w08-chain.log'),
      logLines.join('\n') + '\n',
      'utf8',
    );

    // Assert throwing_knife buy/refund regression fix
    expect(chainReport.tkRegression.beforeOk).toBe(true);
    expect(chainReport.tkRegression.beforeOwn).toBe(false);
    expect(chainReport.tkRegression.bought).toBe(true);
    expect(chainReport.tkRegression.dropsDelta).toBe(0);
    expect(chainReport.tkRegression.pistolStillSame).toBe(true);
    expect(chainReport.tkRegression.afterOwn).toBe(true);
    expect(chainReport.tkRegression.afterOk).toBe(false);
    expect(chainReport.tkRegression.refunded).toBe(true);
    expect(chainReport.tkRegression.afterRefundHasTk).toBe(false);

    // Assert every single one of the 8 weapons completes the entire continuous chain
    expect(chainReport.weapons).toHaveLength(8);
    for (const w of chainReport.weapons) {
      expect(w.acquisition.boughtOk, `${w.id} legal buy`).toBe(true);
      expect(w.acquisition.inMenuAfterSwitch, `${w.id} buy menu`).toBe(true);
      expect(w.acquisition.compDefaultAllowed, `${w.id} comp default blocked`).toBe(false);
      if (w.acquisition.entertainmentOnly) {
        expect(w.acquisition.inDefaultTdmMenu, `${w.id} default tdm menu`).toBe(true);
        expect(w.acquisition.buyDefaultTdmOk, `${w.id} default tdm buy`).toBe(true);
      } else {
        expect(w.acquisition.inDefaultTdmMenu, `${w.id} default tdm menu false`).toBe(false);
        expect(w.acquisition.buyDefaultTdmOk, `${w.id} default tdm buy false`).toBe(false);
      }

      expect(w.models.meshCount1p, `${w.id} 1P meshes`).toBeGreaterThan(0);
      expect(w.models.meshCount3p, `${w.id} 3P meshes`).toBeGreaterThan(0);
      expect(w.hudAndAudio.hasIcon, `${w.id} HUD icon`).toBe(true);
      expect(w.hudAndAudio.events, `${w.id} fire event`).toContain('fire');
      expect(w.hudAndAudio.ammoMutated, `${w.id} ammo mutated`).toBe(true);
      expect(w.botBehavior.passed, `${w.id} real Bot AI behavior: ${JSON.stringify(w.botBehavior.detail)}`).toBe(true);
      expect(w.carrierDead, `${w.id} carrier killed via combat damage`).toBe(true);

      if (w.id === 'throwing_knife') {
        expect(w.dropAudit.droppableOnDeathDesign).toBe(false);
        expect(w.dropAudit.stuckRecoverableCount).toBeGreaterThanOrEqual(1);
        expect(w.pickupAudit.recoveredViaWorldWalk).toBe(true);
        expect(w.pickupAudit.duplicateRecoveryBlocked).toBe(true);
      } else {
        expect(w.dropAudit.foundExactInstanceInDrops, `${w.id} exact instance dropped`).toBe(true);
        expect(w.dropAudit.dropUid, `${w.id} drop uid`).toBe(w.expectedUid);
        expect(w.pickupAudit.exactSameObjectRef, `${w.id} exact same object ref picked up`).toBe(true);
        expect(w.pickupAudit.pickedUid, `${w.id} picked uid`).toBe(w.expectedUid);
        expect(w.pickupAudit.matchesPostFireAmmo, `${w.id} post-fire ammo preserved`).toBe(true);
      }

      expect(w.reconnectAudit.matchesPicker, `${w.id} reconnect parity`).toBe(true);
      expect(w.specAudit.matchesPicker, `${w.id} spectator parity`).toBe(true);
      expect(w.specAudit.supplyVisibleForFlare, `${w.id} spectator supply visibility`).toBe(true);
      expect(w.replayAudit.roundRecorded, `${w.id} replay round recorded`).toBe(true);
      expect(w.replayAudit.playbackHasWeaponEvent, `${w.id} replay weapon event`).toBe(true);
    }
  });
});
