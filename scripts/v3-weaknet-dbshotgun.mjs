#!/usr/bin/env node
/**
 * SANDSTORM Post-V8 V3 — W02 `db_shotgun` 4-Preset Weak-Net Verification (#34)
 *
 * Reuses the exact 4 presets (`clean`, `wifi-jitter`, `cellular`, `harsh-loss`),
 * deterministic seed (`19542`), and asymmetric transport pipe model from
 * `scripts/sandstorm-weaknet-bench.mjs` to exercise `db_shotgun` end-to-end:
 *   - Single-barrel shot: 9 pellets, 0.28s fire interval, sound cue
 *   - Double-barrel shot: 18 pellets, 0.48s fire interval, double sound cue
 *   - Shell-by-shell reload (0 -> 1 -> 2)
 *   - Mid-reload fire interrupt (0 -> 1 -> fire interrupts reload)
 *   - Weapon switch interrupt (mid-reload switch to secondary & back to primary)
 *   - Host vs Client recoil multiplier parity audit (explicitly measured)
 *   - Position corrections & final Host vs Client mag/reserve parity across all 4 presets
 *   - Default buy-menu switch & mode availability audit for all 8 W01–W08 weapons
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { PRESETS, mulberry32 } from './sandstorm-weaknet-bench.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SANDSTORM_ROOT = path.join(REPO_ROOT, 'public', 'sandstorm');

const VM_FILES = [
  'lib/three.min.js',
  'js/core.js',
  'js/weapons.js',
  'js/weapons-v9.js',
  'js/world.js',
  'js/actor.js',
  'js/killcam-mvp.js',
  'js/game.js',
  'js/net.js',
];

const W01_W08_IDS = [
  'mk14_dmr',
  'db_shotgun',
  'lever_rifle',
  'mp5sd',
  'riot_shield',
  'crossbow',
  'flare_gun',
  'throwing_knife',
];

let cachedSources = null;
function loadSandstormSources() {
  if (!cachedSources) {
    cachedSources = VM_FILES.map((rel) => ({
      rel,
      code: fs.readFileSync(path.join(SANDSTORM_ROOT, rel), 'utf8'),
    }));
  }
  return cachedSources;
}

function roundNum(value, decimals = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Exact asymmetric packet transport pipe model from sandstorm-weaknet-bench.mjs.
 */
class WeakNetPipe {
  constructor(cfg, prng) {
    this.cfg = cfg;
    this.prng = prng;
    this.queue = [];
    this.nextOrder = 0;
    this.lastDeliverAt = { up: 0, down: 0 };
    this.blackout = false;
    this.stats = {
      sent: 0,
      delivered: 0,
      dropped: 0,
      reordered: 0,
      duplicated: 0,
      blackoutDropped: 0,
      reliableRetransmits: 0,
    };
  }

  _sampleDelayMs(dir, reliable, isReorderExtra = false) {
    const base = dir === 'up' ? this.cfg.upMs : this.cfg.downMs;
    const jitterSpan = this.cfg.jitterMs;
    const jitterDelta = jitterSpan > 0 ? (this.prng() * 2 - 1) * jitterSpan : 0;
    let delay = Math.max(base > 0 ? 1 : 0, base + jitterDelta);
    if (isReorderExtra) {
      delay += Math.max(18, jitterSpan * 0.85 + 24) + this.prng() * 28;
    }
    if (reliable && this.cfg.loss > 0 && this.prng() < this.cfg.loss) {
      this.stats.reliableRetransmits++;
      delay += Math.max(25, (this.cfg.upMs + this.cfg.downMs) * 0.9);
    }
    return delay;
  }

  enqueue(dir, nowMs, fromPid, rawPayload, { reliable = false } = {}) {
    const payload = structuredClone(rawPayload);
    this.stats.sent++;
    if (this.blackout) {
      this.stats.dropped++;
      this.stats.blackoutDropped++;
      return;
    }
    if (!reliable && this.cfg.loss > 0 && this.prng() < this.cfg.loss) {
      this.stats.dropped++;
      return;
    }
    const forceReorder = this.cfg.reorder > 0 && this.prng() < this.cfg.reorder;
    const delayMs = this._sampleDelayMs(dir, reliable, forceReorder);
    const deliverAt = nowMs + delayMs;
    const prevDeliver = this.lastDeliverAt[dir];
    if (forceReorder || deliverAt < prevDeliver) {
      this.stats.reordered++;
    }
    if (deliverAt > this.lastDeliverAt[dir]) {
      this.lastDeliverAt[dir] = deliverAt;
    }
    this.queue.push({
      dir,
      deliverAt,
      seqOrder: ++this.nextOrder,
      fromPid,
      payload,
      reliable,
    });
    if (this.cfg.dup > 0 && this.prng() < this.cfg.dup) {
      this.stats.duplicated++;
      const dupOffset = 4 + this.prng() * Math.max(12, this.cfg.jitterMs * 0.6 + 14);
      this.queue.push({
        dir,
        deliverAt: deliverAt + dupOffset,
        seqOrder: ++this.nextOrder,
        fromPid,
        payload: structuredClone(payload),
        reliable,
      });
    }
  }

  drain(dir, nowMs, handler) {
    if (!this.queue.length) return;
    const due = [];
    const remaining = [];
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      if (item.dir === dir && item.deliverAt <= nowMs + 1e-6) due.push(item);
      else remaining.push(item);
    }
    this.queue = remaining;
    if (!due.length) return;
    due.sort((a, b) => (a.deliverAt !== b.deliverAt ? a.deliverAt - b.deliverAt : a.seqOrder - b.seqOrder));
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

function createSandbox(prng, simClockRef, soundLog) {
  const sandbox = {
    console,
    performance: { now: () => simClockRef.nowMs },
    __prng: prng,
    Settings: {
      data: {
        autoReload: false,
        scopeMode: 'toggle',
        slide: true,
        knife: 'butterfly',
      },
      save() {},
    },
    Sound: {
      has: () => true,
      play(name, opts) {
        soundLog.push({ name: String(name), vol: opts?.vol ?? null, atMs: simClockRef.nowMs });
      },
    },
    Effects: {
      light() {},
      muzzle() {},
      blood() {},
      headshotSpark() {},
      zeusArc() {},
      fire() {},
      steamPuff() {},
      energyPulse() {},
      impact() {},
      tracer() {},
      shell() {},
      dropMag() {},
      slideDust() {},
      landDust() {},
      muzzleWisp() {},
      extinguishFiresNear: () => 0,
      smokeBlocks: () => false,
    },
    HUD: {
      setPrompt() {},
      setContextTarget() {},
      hideDeath() {},
      moneyFlash() {},
      openBuy() {},
      center() {},
      radioToast() {},
      damageFrom() {},
      damageFromWorld() {},
      hitmarker() {},
      onKillConfirm() {},
      onAchievement: () => true,
      killfeed() {},
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext('Math.random = __prng;', ctx);
  for (const { rel, code } of loadSandstormSources()) {
    vm.runInContext(code, ctx, { filename: `public/sandstorm/${rel}` });
  }
  vm.runInContext('if (typeof Settings !== "undefined" && Settings.data) { Settings.data.autoReload = false; }', ctx);
  return ctx;
}

/**
 * Audit default buy availability & switches for all 8 W01–W08 weapons.
 */
export function auditDefaultBuyAvailability() {
  const clock = { nowMs: 10_000 };
  const sounds = [];
  const ctx = createSandbox(mulberry32(19542), clock, sounds);
  return vm.runInContext(`(() => {
    const IDS = ${JSON.stringify(W01_W08_IDS)};
    const mkBuyGame = (modeId, extraOpts) => {
      const g = Object.assign(Object.create(Game.prototype), {
        time: 10,
        opts: Object.assign({ mode: modeId }, extraOpts || {}),
        mut: {},
        mode: {
          id: modeId,
          phase: 'freeze',
          round: 1,
          infiniteMoney: modeId === 'range' || modeId === 'tdm',
          canBuy: () => true,
        },
        drops: [],
      });
      const a = {
        id: 1,
        team: 'CT',
        money: 16000,
        armor: 0,
        helmet: false,
        inv: { primary: null, secondary: new WeaponInst('usp'), nades: {}, zeus: null, defuser: false, throwingKnife: null },
      };
      return { g, a };
    };

    const extrasCompDefault = WeaponsV9.getBuyMenuExtras('comp', { ranked: true }).all;
    const extrasTdmDefault = WeaponsV9.getBuyMenuExtras('tdm', {}).all;
    const extrasRangeDefault = WeaponsV9.getBuyMenuExtras('range', {}).all;

    const rows = IDS.map((id) => {
      const def = WEAPONS[id];
      const compCtx = mkBuyGame('comp', { ranked: true });
      const tdmCtx = mkBuyGame('tdm', {});
      const tdmEntCtx = mkBuyGame('tdm', { entertainment: true });
      const rangeCtx = mkBuyGame('range', {});
      return {
        id,
        code: def?.candidateCode || '',
        slot: def?.slot ?? null,
        type: def?.type || '',
        price: def?.price ?? null,
        regularBuyDefault: Boolean(def?.regularBuyDefault),
        entertainmentOnly: Boolean(def?.entertainmentOnly),
        isRegularBuyEnabledDefault: WeaponsV9.isRegularBuyEnabled(id),
        canBuyApi: {
          compRanked: WeaponsV9.canBuyWeaponInMode(id, 'comp', { ranked: true }),
          tdmDefault: WeaponsV9.canBuyWeaponInMode(id, 'tdm', {}),
          tdmEntertainmentOpt: WeaponsV9.canBuyWeaponInMode(id, 'tdm', { entertainment: true }),
          range: WeaponsV9.canBuyWeaponInMode(id, 'range', {}),
        },
        inBuyMenuExtrasDefault: {
          compRanked: extrasCompDefault.includes(id),
          tdm: extrasTdmDefault.includes(id),
          range: extrasRangeDefault.includes(id),
        },
        gameBuyStateDefault: {
          compRanked: compCtx.g.buyState(compCtx.a, id).ok,
          tdm: tdmCtx.g.buyState(tdmCtx.a, id).ok,
          tdmEntertainmentOpt: tdmEntCtx.g.buyState(tdmEntCtx.a, id).ok,
          range: rangeCtx.g.buyState(rangeCtx.a, id).ok,
        },
      };
    });

    // Also verify enabling regularBuyEnabled for non-entertainmentOnly weapons
    const enabledCheck = {};
    for (const id of IDS) {
      if (!WeaponsV9.isEntertainmentOnly(id)) {
        WeaponsV9.setRegularBuyEnabled(id, true);
        const tdmCtx = mkBuyGame('tdm', {});
        const extrasTdmOn = WeaponsV9.getBuyMenuExtras('tdm', {}).all;
        enabledCheck[id] = {
          inTdmMenuWhenEnabled: extrasTdmOn.includes(id),
          tdmBuyStateWhenEnabled: tdmCtx.g.buyState(tdmCtx.a, id).ok,
        };
        WeaponsV9.setRegularBuyEnabled(id, false);
      }
    }

    return { rows, enabledCheck };
  })()`, ctx);
}

/**
 * Direct deterministic Host vs Client recoil parity audit for db_shotgun
 * (single-barrel vs double-barrel) with identical seeded Math.random streams.
 */
export function auditDbShotgunRecoilParity() {
  const runSide = (side, wantDouble) => {
    const clock = { nowMs: 10_000 };
    const sounds = [];
    const ctx = createSandbox(mulberry32(77777), clock, sounds);
    return vm.runInContext(`(() => {
      const w = new World();
      w.add(-40, -1, -40, 40, 0, 40, 'sand');
      w.build();
      let bulletCalls = 0;
      const firedEvents = [];
      const g = Object.assign(Object.create(Game.prototype), {
        time: 20.0,
        world: w,
        opts: {},
        mode: { id: 'tdm', phase: 'live', round: 1, score: { CT: 0, T: 0 } },
        actors: [],
        drops: [],
        fires: [],
        pings: [],
        frozen: false,
        over: false,
        noFire: false,
        infiniteAmmo: false,
        mut: {},
        camera: { position: new THREE.Vector3(0, 1.6, 0), quaternion: new THREE.Quaternion() },
        vm: { muzzleWorld: (v) => v.set(0, 0, -0.5) },
        fireBullet() { bulletCalls++; },
        weaponFired(a, def, fireOpts) {
          firedEvents.push({ id: def.id, fireOpts: fireOpts || null });
          Game.prototype.weaponFired.call(this, a, def, fireOpts);
        },
        playAt() {},
        emit() {},
        emitSnd() {},
        noise() {},
        later() {},
        resetModel() {},
      });
      const a = new Actor(g, { name: 'Tester', team: 'CT', isPlayer: true });
      a.spawnAt(new THREE.Vector3(0, 0, 0), 0);
      a.giveWeapon('db_shotgun');
      a.slot = 'primary';
      a.weapon = a.inv.primary;
      a.weapon.mag = 2;
      a.drawEnd = 0;
      a.nextFire = 0;
      a.punchP = 0;
      a.punchY = 0;
      a.punchR = 0;
      a.recoilIdx = 0;
      a.fireInacc = 0;
      g.player = a;
      g.actors = [a];

      const wantDouble = ${Boolean(wantDouble)};
      // Reset Math.random right before firing so Host & Client consume identical random rolls for viewKick
      let seedA = 987654321;
      Math.random = () => {
        seedA = (seedA + 0x6d2b79f5) >>> 0;
        let t = Math.imul(seedA ^ (seedA >>> 15), 1 | seedA);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      if (${JSON.stringify(side)} === 'host') {
        // Use a fixed constant random = 0.5 to eliminate pellet-loop RNG count differences between Actor.fire & NetClient._predictFireOnce
        Math.random = () => 0.5;
        a.fire(g.time, false, wantDouble ? { doubleBarrel: true } : undefined);
        return {
          side: 'host',
          wantDouble,
          pellets: bulletCalls,
          magAfter: a.weapon.mag,
          intervalSec: Number((a.nextFire - g.time).toFixed(4)),
          punchP: Number(a.punchP.toFixed(6)),
          punchY: Number(a.punchY.toFixed(6)),
          punchR: Number(a.punchR.toFixed(6)),
          fireInacc: Number(a.fireInacc.toFixed(6)),
          recoilIdx: a.recoilIdx,
          soundPlayed: firedEvents.length ? firedEvents[0].fireOpts : null,
        };
      } else {
        const net = new NetClient({ id: 2, send() {}, sendFast() {} });
        net.attach(g);
        net._pDrawEnd = 0;
        net._pNextFire = 0;
        a.cmd.attack = !wantDouble;
        a.cmd.attackPressed = !wantDouble;
        a.cmd.attack2 = wantDouble;
        a.cmd.attack2Pressed = wantDouble;
        Math.random = () => 0.5;
        net.predictWeapon(1 / 128);
        return {
          side: 'client',
          wantDouble,
          pellets: bulletCalls,
          magAfter: a.weapon.mag,
          intervalSec: Number((net._pNextFire - g.time).toFixed(4)),
          punchP: Number(a.punchP.toFixed(6)),
          punchY: Number(a.punchY.toFixed(6)),
          punchR: Number(a.punchR.toFixed(6)),
          fireInacc: Number(a.fireInacc.toFixed(6)),
          recoilIdx: a.recoilIdx,
          soundPlayed: firedEvents.length ? firedEvents[0].fireOpts : null,
        };
      }
    })()`, ctx);
  };

  const singleHost = runSide('host', false);
  const singleClient = runSide('client', false);
  const doubleHost = runSide('host', true);
  const doubleClient = runSide('client', true);

  const singlePitchRatio = singleClient.punchP > 0 ? roundNum(singleHost.punchP / singleClient.punchP, 4) : null;
  const doublePitchRatio = doubleClient.punchP > 0 ? roundNum(doubleHost.punchP / doubleClient.punchP, 4) : null;

  return {
    deterministicRngValue: 0.5,
    singleBarrel: {
      host: singleHost,
      client: singleClient,
      pelletsMatch: singleHost.pellets === 9 && singleClient.pellets === 9,
      intervalMatch: singleHost.intervalSec === 0.28 && singleClient.intervalSec === 0.28,
      pitchKickRatioHostOverClient: singlePitchRatio,
      recoilParityOk: Math.abs(singleHost.punchP - singleClient.punchP) < 1e-4,
    },
    doubleBarrel: {
      host: doubleHost,
      client: doubleClient,
      pelletsMatch: doubleHost.pellets === 18 && doubleClient.pellets === 18,
      intervalMatch: doubleHost.intervalSec === 0.48 && doubleClient.intervalSec === 0.48,
      pitchKickRatioHostOverClient: doublePitchRatio,
      recoilParityOk: Math.abs(doubleHost.punchP - doubleClient.punchP) < 1e-4,
      expectedKickMul: 1.55,
      discrepancyNote: Math.abs(doubleHost.punchP - doubleClient.punchP) >= 1e-4
        ? `REAL BUG DETECTED: Host actor.js applies kickMul=1.55 (punchP=${doubleHost.punchP}) while Client net.js:_predictFireOnce applies 1.0 (punchP=${doubleClient.punchP}), ratio=${doublePitchRatio}x`
        : 'Host and Client double-barrel recoil multipliers match 1:1 (1.55x)',
    },
  };
}

/**
 * Run full 128Hz continuous Weak-Net simulation for `db_shotgun` on a given preset.
 */
export function runDbShotgunWeakNetPreset(presetName, seed = 19542) {
  if (!Object.prototype.hasOwnProperty.call(PRESETS, presetName)) {
    throw new Error(`Unknown preset: ${presetName}`);
  }
  const base = PRESETS[presetName];
  const cfg = {
    preset: presetName,
    seed: seed >>> 0,
    ...base,
  };
  const prng = mulberry32(cfg.seed);
  const pipe = new WeakNetPipe(cfg, prng);
  const clock = { nowMs: 10_000 };
  const clientSounds = [];

  const observed = {
    hostShots: [],
    clientShots: [],
    hostReloadSteps: [],
    clientReloadSteps: [],
    positionCorrections: [],
    midReloadInterrupt: {
      triggered: false,
      clientTriggeredAtMs: null,
      hostTriggeredAtMs: null,
      reloadingBefore: null,
      reloadingAfter: null,
      pellets: 0,
      intervalSec: null,
    },
    weaponSwitchInterrupt: {
      triggered: false,
      switchedToSecondary: false,
      reloadingCancelledOnSwitch: false,
      switchedBackToPrimary: false,
      hostSwitchedSecondary: false,
      hostSwitchedBackPrimary: false,
    },
    disconnectTriggered: false,
    reconnectTriggered: false,
    postReconnectSyncReceived: false,
  };

  const ctx = createSandbox(prng, clock, clientSounds);

  const bridge = {
    sendHostToClient(msg, reliable) {
      pipe.enqueue('down', clock.nowMs, 1, msg, { reliable });
    },
    sendClientToHost(msg, reliable) {
      pipe.enqueue('up', clock.nowMs, 2, msg, { reliable });
    },
    recordPositionCorrection(dist) {
      if (Number.isFinite(dist) && dist > 1e-4) observed.positionCorrections.push(dist);
    },
    recordPostReconnectSync() {
      if (observed.reconnectTriggered) observed.postReconnectSyncReceived = true;
    },
  };
  ctx.__bridge = bridge;
  ctx.__observed = observed;

  const sim = vm.runInContext(`(() => {
    const makeWorld = () => {
      const w = new World();
      w.add(-40, -1, -40, 40, 0, 40, 'sand');
      w.add(8, 0, -2, 10, 3, 2, 'concrete');
      w.build();
      return w;
    };
    const hostWorld = makeWorld();
    const clientWorld = makeWorld();

    let hostPendingPellets = 0;
    let clientPendingPellets = 0;

    const hostGame = Object.assign(Object.create(Game.prototype), {
      time: 100.0,
      world: hostWorld,
      opts: { mode: 'tdm' },
      matchId: 'W02_WEAKNET_' + ${cfg.seed},
      combatSeq: 0,
      mode: {
        id: 'tdm',
        phase: 'live',
        round: 1,
        score: { CT: 0, T: 0 },
        bomb: null,
        canBuy: () => false,
        buyTimeLeft: () => 0,
        timeLeft: () => 240,
      },
      drops: [],
      fires: [],
      pings: [],
      timers: [],
      actors: [],
      frozen: false,
      over: false,
      noFire: false,
      infiniteAmmo: false,
      mut: {},
      camera: { position: new THREE.Vector3(0, 1.6, 0), quaternion: new THREE.Quaternion() },
      vm: { setTeam() {}, muzzleWorld: (v) => v.set(0, 0, -0.5) },
      fireBullet(sh) {
        if (sh === remoteActor) hostPendingPellets++;
      },
      weaponFired(a, def, fireOpts) {
        if (a === remoteActor && def && def.id === 'db_shotgun') {
          const isDbl = Boolean(
            (fireOpts && (fireOpts.doubleBarrel || fireOpts.barrels === 2)) ||
            def.sound === 'db_shotgun_double' ||
            hostPendingPellets === 18,
          );
          __observed.hostShots.push({
            atMs: performance.now(),
            hostTime: Number(hostGame.time.toFixed(4)),
            pellets: hostPendingPellets,
            doubleBarrel: isDbl,
            barrels: isDbl ? 2 : 1,
            soundKey: (fireOpts && fireOpts.soundKey) || def.sound,
            magAfter: a.weapon ? a.weapon.mag : -1,
            reserveAfter: a.weapon ? a.weapon.reserve : -1,
            intervalSec: Number((a.nextFire - hostGame.time).toFixed(4)),
          });
          hostPendingPellets = 0;
        }
      },
      playAt() {},
      sound2d() {},
      emitSnd() {},
      noise() {},
      center() {},
      resetModel() {},
      makeRagdoll() {},
      clearRoundFx() {},
    });

    const hostPlayer = new Actor(hostGame, { name: 'HostCT', team: 'CT', isPlayer: true });
    hostPlayer.sfx = () => {};
    hostPlayer.spawnAt(new THREE.Vector3(-12, 0, 0), 0);
    hostPlayer.giveWeapon('m4a1');

    const remoteActor = new Actor(hostGame, { name: 'GuestDB', team: 'T', remote: true, pid: 2 });
    remoteActor.sfx = () => {};
    remoteActor.prefAutoReload = false;
    remoteActor.spawnAt(new THREE.Vector3(0, 0, 0), 0);

    hostGame.player = hostPlayer;
    hostGame.actors = [hostPlayer, remoteActor];

    const hostConn = {
      id: 1,
      transport: 'p2p',
      isPeerP2P: () => true,
      peerTransport: () => 'p2p',
      p2pCounts: () => ({ total: 1, direct: 1, turn: 0 }),
      sendTo(to, msg) {
        if (to === '*' || to === 2) __bridge.sendHostToClient(msg, true);
      },
      sendToFast(to, msg) {
        if (to === '*' || to === 2) __bridge.sendHostToClient(msg, false);
      },
      broadcastGame(json, unreliable, pids, binObj) {
        const pkt = binObj || (typeof json === 'string' ? JSON.parse(json) : null);
        if (pkt) __bridge.sendHostToClient(pkt, !unreliable);
      },
    };
    const hostNet = new NetHost(hostConn);
    hostNet.attach(hostGame);

    const clientGame = Object.assign(Object.create(Game.prototype), {
      time: 2.0,
      world: clientWorld,
      opts: { mode: 'tdm' },
      matchId: 'W02_WEAKNET_' + ${cfg.seed},
      mode: {
        id: 'tdm',
        phase: 'live',
        round: 1,
        score: { CT: 0, T: 0 },
        bomb: null,
        syncBomb() {},
        updateLed() {},
      },
      drops: [],
      fires: [],
      pings: [],
      timers: [],
      actors: [],
      frozen: false,
      over: false,
      noFire: false,
      infiniteAmmo: false,
      mut: {},
      camera: { position: new THREE.Vector3(0, 1.6, 0), quaternion: new THREE.Quaternion() },
      vm: { setTeam() {}, muzzleWorld: (v) => v.set(0, 0, -0.5) },
      scene: { add() {}, remove() {} },
      fireBullet(sh) {
        if (sh === clientPlayer) clientPendingPellets++;
      },
      weaponFired(a, def, fireOpts) {
        Game.prototype.weaponFired.call(this, a, def, fireOpts);
        if (a === clientPlayer && def && def.id === 'db_shotgun') {
          __observed.clientShots.push({
            atMs: performance.now(),
            clientTime: Number(clientGame.time.toFixed(4)),
            pellets: clientPendingPellets,
            doubleBarrel: !!(fireOpts && (fireOpts.doubleBarrel || fireOpts.barrels === 2)),
            barrels: (fireOpts && fireOpts.barrels) || 1,
            soundKey: (fireOpts && fireOpts.soundKey) || def.sound,
            magAfter: a.weapon ? a.weapon.mag : -1,
            reserveAfter: a.weapon ? a.weapon.reserve : -1,
            intervalSec: Number((clientNet._pNextFire - clientGame.time).toFixed(4)),
          });
          clientPendingPellets = 0;
        }
      },
      playAt() {},
      sound2d() {},
      emitSnd() {},
      noise() {},
      center() {},
      resetModel() {},
      makeRagdoll() {},
      clearRoundFx() {},
      createMirror(r) {
        const m = new Actor(clientGame, { name: r.name || 'Mirror', team: r.team || 'CT', isBot: !!r.bot });
        m.sfx = () => {};
        m.mirror = true;
        m.alive = true;
        clientGame.actors.push(m);
        return m;
      },
      removeActor(a) {
        const i = clientGame.actors.indexOf(a);
        if (i >= 0) clientGame.actors.splice(i, 1);
      },
      applyWorldSnapshot(snap) {
        Game.prototype.applyWorldSnapshot.call(this, snap);
        __bridge.recordPostReconnectSync();
      },
    });

    const clientPlayer = new Actor(clientGame, { name: 'GuestDB', team: 'T', isPlayer: true });
    clientPlayer.sfx = () => {};
    clientPlayer.id = remoteActor.id;
    clientPlayer.pid = 2;
    clientPlayer.spawnAt(new THREE.Vector3(0, 0, 0), 0);
    clientPlayer.spawnSeq = remoteActor.spawnSeq;
    clientGame.player = clientPlayer;
    clientGame.actors = [clientPlayer];

    const clientConn = {
      id: 2,
      transport: 'p2p',
      send(msg) {
        __bridge.sendClientToHost(msg, true);
      },
      sendFast(msg) {
        __bridge.sendClientToHost(msg, false);
      },
    };
    const clientNet = new NetClient(clientConn);
    clientNet.attach(clientGame);

    return {
      TICK,
      hostGame,
      hostNet,
      remoteActor,
      clientGame,
      clientNet,
      clientPlayer,
      equipDbShotgun() {
        remoteActor.inv.secondary = new WeaponInst('usp');
        remoteActor.giveWeapon('db_shotgun');
        remoteActor.slot = 'primary';
        remoteActor.weapon = remoteActor.inv.primary;
        remoteActor.drawEnd = hostGame.time;
        remoteActor.nextFire = hostGame.time;
        hostNet.forceStateSync();
      },
      deliverToHost(fromPid, msg) {
        hostNet.onMessage(fromPid, msg);
      },
      deliverToClient(fromPid, msg) {
        const before = msg && msg.t === 's' ? clientPlayer.pos.clone() : null;
        clientNet._dispatchMessage(fromPid, msg);
        if (before) {
          const dist = before.distanceTo(clientPlayer.pos);
          if (dist > 1e-4) __bridge.recordPositionCorrection(dist);
        }
      },
    };
  })()`, ctx);

  // Use a 10.5s 128Hz timeline so every phase + disconnect + post-reconnect reload/settle completes cleanly
  const hasDisconnect = cfg.disconnectDurMs > 0 && cfg.disconnectMs > 0;
  // Schedule disconnect during the switch/movement phase (around 7.0s) so phases A..E execute deterministically,
  // OR preserve the exact preset disconnect window and run phases around it!
  // Let's preserve the EXACT preset disconnectMs / disconnectDurMs from PRESETS so transport config matches 100%!
  const disconnectStartMs = hasDisconnect ? cfg.disconnectMs : Infinity;
  const disconnectEndMs = hasDisconnect ? cfg.disconnectMs + cfg.disconnectDurMs : Infinity;
  const totalDurationMs = 15_000;
  const tickMs = 1000 / 128;
  const totalTicks = Math.round((totalDurationMs / 1000) * 128);

  let equipped = false;
  let phase = 'wait_equip';
  let phaseEnterMs = 0;
  let prevHostMag = null;
  let prevClientMag = null;
  let shellReloadObserved0to1 = false;
  let shellReloadObserved1to2 = false;
  let switchBackSent = false;
  let finalReloadSent = false;

  const setPhase = (next, elapsedMs) => {
    phase = next;
    phaseEnterMs = elapsedMs;
  };

  for (let tick = 0; tick < totalTicks; tick++) {
    const elapsedMs = tick * tickMs;
    clock.nowMs = 10_000 + elapsedMs;

    if (!equipped && (elapsedMs >= 260 || (sim.clientNet.rtt !== null && elapsedMs >= 140))) {
      equipped = true;
      sim.equipDbShotgun();
    }

    // Exact preset disconnect / reconnect blackout
    if (hasDisconnect && !observed.disconnectTriggered && elapsedMs >= disconnectStartMs) {
      observed.disconnectTriggered = true;
      pipe.blackout = true;
      sim.hostGame.setRemoteDisconnected(2, true);
    }
    if (hasDisconnect && observed.disconnectTriggered && !observed.reconnectTriggered && elapsedMs >= disconnectEndMs) {
      observed.reconnectTriggered = true;
      pipe.blackout = false;
      sim.hostGame.setRemoteDisconnected(2, false);
      sim.hostNet.sendSyncTo(2, true);
      sim.hostNet.forceStateSync();
    }

    // Drain transport queues
    pipe.drain('up', clock.nowMs, (item) => sim.deliverToHost(item.fromPid, item.payload));
    pipe.drain('down', clock.nowMs, (item) => sim.deliverToClient(item.fromPid, item.payload));

    sim.hostGame.time += sim.TICK;
    sim.clientGame.time += sim.TICK;

    const cmd = sim.clientPlayer.cmd;
    cmd.attack = false;
    cmd.attackPressed = false;
    cmd.attack2 = false;
    cmd.attack2Pressed = false;
    cmd.jumpPressed = false;
    cmd.duckPressed = false;
    cmd.usePressed = false;
    cmd.reload = false;
    cmd.slotReq = null;

    // Continuous movement profile across the whole match (including through blackout)
    if (elapsedMs >= 300 && elapsedMs < 3800) {
      cmd.fwd = 1;
      cmd.side = 0.4;
      sim.clientPlayer.yaw = -0.25;
    } else if (elapsedMs >= 3800 && elapsedMs < 7800) {
      cmd.fwd = 0.5;
      cmd.side = -0.7;
      sim.clientPlayer.yaw = -0.65;
    } else {
      cmd.fwd = 0;
      cmd.side = 0;
    }

    const inBlackout = pipe.blackout;
    const cWep = sim.clientPlayer.weapon;
    const hWep = sim.remoteActor.weapon;
    const clientHasDb = Boolean(cWep && cWep.id === 'db_shotgun');
    const clientDrawDone = sim.clientGame.time >= sim.clientNet._pDrawEnd && sim.clientGame.time >= sim.clientNet._pNextFire;
    const hostDrawDone = sim.hostGame.time >= sim.remoteActor.drawEnd && sim.hostGame.time >= sim.remoteActor.nextFire;
    const afterDisconnectSettle = !hasDisconnect || (observed.reconnectTriggered && elapsedMs >= disconnectEndMs + 420);

    // State machine driving authentic db_shotgun actions (waits cleanly outside blackout windows)
    if (!inBlackout) {
      if (phase === 'wait_equip' && clientHasDb && clientDrawDone && hostDrawDone && elapsedMs >= 500) {
        // Phase A: Single-barrel fire (LMB, mag 2 -> 1, 9 pellets, 0.28s)
        cmd.attack = true;
        cmd.attackPressed = true;
        setPhase('after_single', elapsedMs);
      } else if (phase === 'after_single') {
        if (hWep && hWep.mag === 2 && cWep && cWep.mag === 2 && elapsedMs - phaseEnterMs >= 320 && clientDrawDone && hostDrawDone) {
          // Rare packet loss dropped single-fire input; retry LMB
          cmd.attack = true;
          cmd.attackPressed = true;
          phaseEnterMs = elapsedMs;
        } else if (elapsedMs - phaseEnterMs >= 420 && hWep && hWep.mag === 1 && cWep && cWep.mag === 1) {
          // Reload 1 -> 2 before double-barrel shot
          cmd.reload = true;
          setPhase('reload_before_double', elapsedMs);
        }
      } else if (phase === 'reload_before_double') {
        if (
          elapsedMs - phaseEnterMs >= 420 &&
          hWep && hWep.mag === 1 && !sim.remoteActor.reloading && !sim.clientPlayer.reloading
        ) {
          cmd.reload = true;
          phaseEnterMs = elapsedMs;
        } else if (
          elapsedMs - phaseEnterMs >= 750 &&
          hWep && hWep.mag === 2 && !sim.remoteActor.reloading &&
          cWep && cWep.mag === 2 && !sim.clientPlayer.reloading &&
          clientDrawDone && hostDrawDone
        ) {
          // Phase B: Double-barrel fire (RMB, mag 2 -> 0, 18 pellets, 0.48s)
          cmd.attack2 = true;
          cmd.attack2Pressed = true;
          setPhase('after_double', elapsedMs);
        }
      } else if (phase === 'after_double') {
        if (
          afterDisconnectSettle &&
          elapsedMs - phaseEnterMs >= 360 &&
          hWep && hWep.mag === 2 && cWep && cWep.mag === 2 &&
          clientDrawDone && hostDrawDone
        ) {
          // Retry double-barrel if UDP input dropped during harsh-loss
          cmd.attack2 = true;
          cmd.attack2Pressed = true;
          phaseEnterMs = elapsedMs;
        } else if (
          afterDisconnectSettle &&
          elapsedMs - phaseEnterMs >= 650 &&
          hWep && hWep.mag === 0 && cWep && cWep.mag === 0 &&
          !sim.remoteActor.reloading && !sim.clientPlayer.reloading
        ) {
          // Phase C: Full shell-by-shell reload (0 -> 1 -> 2)
          cmd.reload = true;
          setPhase('shell_reload_0_to_2', elapsedMs);
        }
      } else if (phase === 'shell_reload_0_to_2') {
        if (
          elapsedMs - phaseEnterMs >= 420 &&
          hWep && hWep.mag < 2 && !sim.remoteActor.reloading && !sim.clientPlayer.reloading
        ) {
          cmd.reload = true;
          phaseEnterMs = elapsedMs;
        } else if (
          elapsedMs - phaseEnterMs >= 1350 &&
          hWep && hWep.mag === 2 && !sim.remoteActor.reloading &&
          cWep && cWep.mag === 2 && !sim.clientPlayer.reloading &&
          clientDrawDone && hostDrawDone
        ) {
          // Fire double-barrel again (2 -> 0) to set up Phase D (mid-reload fire interrupt)
          cmd.attack2 = true;
          cmd.attack2Pressed = true;
          setPhase('prep_interrupt', elapsedMs);
        }
      } else if (phase === 'prep_interrupt') {
        if (
          elapsedMs - phaseEnterMs >= 380 &&
          hWep && hWep.mag === 2 && cWep && cWep.mag === 2 &&
          clientDrawDone && hostDrawDone
        ) {
          cmd.attack2 = true;
          cmd.attack2Pressed = true;
          phaseEnterMs = elapsedMs;
        } else if (
          elapsedMs - phaseEnterMs >= 650 &&
          hWep && hWep.mag === 0 && cWep && cWep.mag === 0 &&
          !sim.remoteActor.reloading
        ) {
          // Start reload from 0 -> wait until shell 1 loads (mag === 1 & still reloading!) -> fire to interrupt!
          cmd.reload = true;
          setPhase('wait_shell1_for_interrupt', elapsedMs);
        }
      } else if (phase === 'wait_shell1_for_interrupt') {
        if (
          elapsedMs - phaseEnterMs >= 420 &&
          hWep && hWep.mag === 0 && !sim.remoteActor.reloading && !sim.clientPlayer.reloading
        ) {
          cmd.reload = true;
          phaseEnterMs = elapsedMs;
        } else if (
          hWep && hWep.mag === 1 && sim.remoteActor.reloading &&
          cWep && cWep.mag === 1 && sim.clientPlayer.reloading &&
          clientDrawDone
        ) {
          // Phase D: Mid-reload fire interrupt! (RMB on 1 shell gracefully falls back to single barrel 9 pellets / 0.28s)
          observed.midReloadInterrupt.triggered = true;
          observed.midReloadInterrupt.clientTriggeredAtMs = roundNum(elapsedMs, 2);
          observed.midReloadInterrupt.reloadingBefore = sim.clientPlayer.reloading;
          cmd.attack2 = true;
          cmd.attack2Pressed = true;
          setPhase('after_mid_reload_interrupt', elapsedMs);
        }
      } else if (phase === 'after_mid_reload_interrupt') {
        if (
          elapsedMs - phaseEnterMs >= 500 &&
          hWep && hWep.mag === 0 && cWep && cWep.mag === 0 &&
          !sim.remoteActor.reloading &&
          observed.midReloadInterrupt.hostTriggeredAtMs !== null
        ) {
          // Phase E: Start reload then interrupt via weapon switch (secondary -> back to primary)
          cmd.reload = true;
          setPhase('wait_switch_interrupt', elapsedMs);
        } else if (
          elapsedMs - phaseEnterMs >= 500 &&
          observed.midReloadInterrupt.hostTriggeredAtMs === null &&
          !sim.remoteActor.reloading && !sim.clientPlayer.reloading &&
          hWep && hWep.mag > 0 && cWep && cWep.mag === hWep.mag &&
          clientDrawDone && hostDrawDone
        ) {
          // Under harsh-loss, if Host finished loading shell 2 before the mid-reload fire packet arrived,
          // empty the gun and retry the mid-reload interrupt cleanly so both Host and Client observe it!
          if (hWep.mag === 2) {
            cmd.attack2 = true;
            cmd.attack2Pressed = true;
          } else {
            cmd.attack = true;
            cmd.attackPressed = true;
          }
          observed.midReloadInterrupt.reloadingAfter = null;
          setPhase('prep_interrupt', elapsedMs);
        } else if (
          elapsedMs - phaseEnterMs >= 420 &&
          hWep && hWep.mag === 1 && !sim.remoteActor.reloading && cWep && cWep.mag === 1 && clientDrawDone
        ) {
          cmd.attack = true;
          cmd.attackPressed = true;
          phaseEnterMs = elapsedMs;
        }
      } else if (phase === 'wait_switch_interrupt') {
        if (
          elapsedMs - phaseEnterMs >= 380 &&
          !sim.remoteActor.reloading && !sim.clientPlayer.reloading && hWep && hWep.mag < 2
        ) {
          cmd.reload = true;
          phaseEnterMs = elapsedMs;
        } else if (
          elapsedMs - phaseEnterMs >= 260 &&
          sim.clientPlayer.reloading && sim.remoteActor.reloading
        ) {
          observed.weaponSwitchInterrupt.triggered = true;
          cmd.slotReq = 'secondary';
          setPhase('on_secondary', elapsedMs);
        }
      } else if (phase === 'on_secondary') {
        if (sim.clientPlayer.slot === 'secondary') {
          observed.weaponSwitchInterrupt.switchedToSecondary = true;
          if (!sim.clientPlayer.reloading) observed.weaponSwitchInterrupt.reloadingCancelledOnSwitch = true;
        }
        if (sim.remoteActor.slot === 'secondary') {
          observed.weaponSwitchInterrupt.hostSwitchedSecondary = true;
        } else if (elapsedMs - phaseEnterMs >= 320) {
          cmd.slotReq = 'secondary';
          phaseEnterMs = elapsedMs;
        }
        if (!switchBackSent && elapsedMs - phaseEnterMs >= 380 && observed.weaponSwitchInterrupt.hostSwitchedSecondary) {
          switchBackSent = true;
          cmd.slotReq = 'primary';
          setPhase('back_to_primary', elapsedMs);
        }
      } else if (phase === 'back_to_primary') {
        if (sim.clientPlayer.slot === 'primary' && sim.clientPlayer.weapon?.id === 'db_shotgun') {
          observed.weaponSwitchInterrupt.switchedBackToPrimary = true;
        }
        if (sim.remoteActor.slot === 'primary' && sim.remoteActor.weapon?.id === 'db_shotgun') {
          observed.weaponSwitchInterrupt.hostSwitchedBackPrimary = true;
        } else if (elapsedMs - phaseEnterMs >= 380) {
          cmd.slotReq = 'primary';
          phaseEnterMs = elapsedMs;
        }
        if (
          !finalReloadSent &&
          elapsedMs - phaseEnterMs >= 950 &&
          observed.weaponSwitchInterrupt.switchedBackToPrimary &&
          observed.weaponSwitchInterrupt.hostSwitchedBackPrimary &&
          clientDrawDone && hostDrawDone &&
          hWep && hWep.mag < 2
        ) {
          finalReloadSent = true;
          cmd.reload = true;
          setPhase('final_settle', elapsedMs);
        }
      }
    }

    // Track client tick
    const clientReloadBefore = sim.clientPlayer.reloading;
    const clientShotsBefore = observed.clientShots.length;
    sim.clientPlayer.simulate(sim.TICK);
    sim.clientNet.predictWeapon(sim.TICK);
    if (
      phase === 'after_mid_reload_interrupt' &&
      observed.midReloadInterrupt.reloadingAfter === null &&
      observed.clientShots.length > clientShotsBefore
    ) {
      observed.midReloadInterrupt.reloadingAfter = sim.clientPlayer.reloading;
      const lastShot = observed.clientShots[observed.clientShots.length - 1];
      observed.midReloadInterrupt.pellets = lastShot.pellets;
      observed.midReloadInterrupt.intervalSec = lastShot.intervalSec;
    }
    void clientReloadBefore;
    sim.clientNet.sendInput();
    sim.clientNet.update(sim.TICK);

    // Track host tick
    const hostReloadBefore = sim.remoteActor.reloading;
    const hostShotsBefore = observed.hostShots.length;
    sim.hostNet.preTick();
    sim.remoteActor.updateWeapon(sim.TICK);
    if (
      hostReloadBefore &&
      !sim.remoteActor.reloading &&
      observed.hostShots.length > hostShotsBefore &&
      observed.midReloadInterrupt.hostTriggeredAtMs === null
    ) {
      observed.midReloadInterrupt.hostTriggeredAtMs = roundNum(elapsedMs, 2);
    }
    sim.hostNet.postTick();

    // Observe shell-by-shell reload progression (0 -> 1 -> 2)
    const curHostMag = sim.remoteActor.weapon?.id === 'db_shotgun' ? sim.remoteActor.weapon.mag : null;
    const curClientMag = sim.clientPlayer.weapon?.id === 'db_shotgun' ? sim.clientPlayer.weapon.mag : null;
    if (prevHostMag !== null && curHostMag !== null && curHostMag > prevHostMag) {
      observed.hostReloadSteps.push({ from: prevHostMag, to: curHostMag, atMs: roundNum(elapsedMs, 2), phase });
      if (phase === 'shell_reload_0_to_2' && prevHostMag === 0 && curHostMag === 1) shellReloadObserved0to1 = true;
      if (phase === 'shell_reload_0_to_2' && prevHostMag === 1 && curHostMag === 2) shellReloadObserved1to2 = true;
    }
    if (prevClientMag !== null && curClientMag !== null && curClientMag > prevClientMag) {
      observed.clientReloadSteps.push({ from: prevClientMag, to: curClientMag, atMs: roundNum(elapsedMs, 2), phase });
    }
    prevHostMag = curHostMag;
    prevClientMag = curClientMag;
  }

  // Extract metrics
  const hostDb = sim.remoteActor.inv.primary;
  const clientDb = sim.clientPlayer.inv.primary;
  const finalHostMag = hostDb ? hostDb.mag : -1;
  const finalClientMag = clientDb ? clientDb.mag : -1;
  const finalHostReserve = hostDb ? hostDb.reserve : -1;
  const finalClientReserve = clientDb ? clientDb.reserve : -1;
  const finalMagDiff = Math.abs(finalHostMag - finalClientMag);
  const finalReserveDiff = Math.abs(finalHostReserve - finalClientReserve);

  const singleHostShots = observed.hostShots.filter((s) => !s.doubleBarrel);
  const doubleHostShots = observed.hostShots.filter((s) => s.doubleBarrel);
  const singleClientShots = observed.clientShots.filter((s) => !s.doubleBarrel);
  const doubleClientShots = observed.clientShots.filter((s) => s.doubleBarrel);

  const corrections = observed.positionCorrections;
  const posCorrCount = corrections.length;
  const posCorrMax = posCorrCount > 0 ? roundNum(Math.max(...corrections), 4) : 0;
  const posCorrAvg = posCorrCount > 0 ? roundNum(corrections.reduce((a, b) => a + b, 0) / posCorrCount, 4) : 0;
  const finalPosDriftMeters = roundNum(sim.remoteActor.pos.distanceTo(sim.clientPlayer.pos), 4);

  const uniqueSoundNames = Array.from(new Set(clientSounds.map((s) => s.name)));
  const hasSingleSound = uniqueSoundNames.includes('shot_db_shotgun');
  const hasDoubleSound = uniqueSoundNames.includes('shot_db_shotgun_double');
  const hasDeploySound = uniqueSoundNames.includes('deploy');

  const assertions = {
    singleBarrel9Pellets028s:
      singleHostShots.length >= 1 &&
      singleClientShots.length >= 1 &&
      singleHostShots.every((s) => s.pellets === 9 && Math.abs(s.intervalSec - 0.28) < 0.01) &&
      singleClientShots.every((s) => s.pellets === 9 && Math.abs(s.intervalSec - 0.28) < 0.01),
    doubleBarrel18Pellets048s:
      doubleHostShots.length >= 1 &&
      doubleClientShots.length >= 1 &&
      doubleHostShots.every((s) => s.pellets === 18 && Math.abs(s.intervalSec - 0.48) < 0.01) &&
      doubleClientShots.every((s) => s.pellets === 18 && Math.abs(s.intervalSec - 0.48) < 0.01),
    shellByShell0To1To2: shellReloadObserved0to1 && shellReloadObserved1to2,
    midReloadFireInterruptOk:
      observed.midReloadInterrupt.triggered &&
      observed.midReloadInterrupt.reloadingBefore === true &&
      observed.midReloadInterrupt.reloadingAfter === false &&
      observed.midReloadInterrupt.pellets === 9 &&
      Math.abs((observed.midReloadInterrupt.intervalSec || 0) - 0.28) < 0.01 &&
      observed.midReloadInterrupt.hostTriggeredAtMs !== null,
    weaponSwitchInterruptOk:
      observed.weaponSwitchInterrupt.triggered &&
      observed.weaponSwitchInterrupt.switchedToSecondary &&
      observed.weaponSwitchInterrupt.reloadingCancelledOnSwitch &&
      observed.weaponSwitchInterrupt.switchedBackToPrimary &&
      observed.weaponSwitchInterrupt.hostSwitchedSecondary &&
      observed.weaponSwitchInterrupt.hostSwitchedBackPrimary,
    soundCuesEmitted: hasSingleSound && hasDoubleSound && hasDeploySound,
    finalMagAndReserveMatch:
      finalHostMag >= 0 &&
      finalMagDiff === 0 &&
      finalReserveDiff === 0 &&
      finalHostReserve < 24,
    positionCorrectionBounded: posCorrMax < 20 && finalPosDriftMeters <= 1.25,
    reconnectRecovered:
      !hasDisconnect ||
      (observed.disconnectTriggered &&
        observed.reconnectTriggered &&
        observed.postReconnectSyncReceived &&
        finalMagDiff === 0 &&
        finalReserveDiff === 0),
  };

  return {
    preset: presetName,
    seed: cfg.seed,
    transport: {
      upMs: cfg.upMs,
      downMs: cfg.downMs,
      jitterMs: cfg.jitterMs,
      loss: cfg.loss,
      reorder: cfg.reorder,
      dup: cfg.dup,
      disconnectMs: cfg.disconnectMs,
      disconnectDurMs: cfg.disconnectDurMs,
      measuredRttMs: sim.clientNet.rtt,
    },
    phaseEnded: phase,
    shots: {
      hostCount: observed.hostShots.length,
      clientCount: observed.clientShots.length,
      hostSingleCount: singleHostShots.length,
      hostDoubleCount: doubleHostShots.length,
      clientSingleCount: singleClientShots.length,
      clientDoubleCount: doubleClientShots.length,
      hostLog: observed.hostShots,
      clientLog: observed.clientShots,
    },
    reload: {
      shellReload0to1: shellReloadObserved0to1,
      shellReload1to2: shellReloadObserved1to2,
      hostSteps: observed.hostReloadSteps,
      clientSteps: observed.clientReloadSteps,
    },
    midReloadInterrupt: observed.midReloadInterrupt,
    weaponSwitchInterrupt: observed.weaponSwitchInterrupt,
    sounds: {
      totalCount: clientSounds.length,
      uniqueNames: uniqueSoundNames,
      hasSingleSound,
      hasDoubleSound,
      hasDeploySound,
    },
    finalAmmo: {
      hostMag: finalHostMag,
      clientMag: finalClientMag,
      magDiff: finalMagDiff,
      hostReserve: finalHostReserve,
      clientReserve: finalClientReserve,
      reserveDiff: finalReserveDiff,
    },
    positionCorrection: {
      count: posCorrCount,
      avgMeters: posCorrAvg,
      maxMeters: posCorrMax,
      finalDriftMeters: finalPosDriftMeters,
    },
    packets: { ...pipe.stats },
    assertions,
    pass: Object.values(assertions).every(Boolean),
  };
}

export function runAllDbShotgunWeakNet(seed = 19542) {
  const presetNames = ['clean', 'wifi-jitter', 'cellular', 'harsh-loss'];
  const buyAvailability = auditDefaultBuyAvailability();
  const recoilParity = auditDbShotgunRecoilParity();
  const presets = presetNames.map((name) => runDbShotgunWeakNetPreset(name, seed));
  const allPresetsPass = presets.every((p) => p.pass);
  return {
    tool: 'v3-weaknet-dbshotgun',
    version: 1,
    seed,
    generatedAt: new Date().toISOString(),
    recoilParity,
    buyAvailability,
    presets,
    summary: {
      allPresetsPass,
      recoilParityOk: recoilParity.singleBarrel.recoilParityOk && recoilParity.doubleBarrel.recoilParityOk,
      overallPass: allPresetsPass && recoilParity.singleBarrel.recoilParityOk && recoilParity.doubleBarrel.recoilParityOk,
    },
  };
}

export function formatDbShotgunReport(report) {
  const lines = [];
  lines.push(`=== SANDSTORM Post-V8 V3 — W02 db_shotgun 4-Preset Weak-Net Audit (seed=${report.seed}) ===`);
  lines.push(`Overall: ${report.summary.overallPass ? 'PASS' : 'FAIL (see recoilParity / preset details)'}`);
  lines.push('');
  lines.push('--- 1. Host vs Client Recoil Multiplier Parity (deterministic RNG=0.5) ---');
  const sb = report.recoilParity.singleBarrel;
  const db = report.recoilParity.doubleBarrel;
  lines.push(
    `  Single-Barrel: host(pellets=${sb.host.pellets}, cd=${sb.host.intervalSec}s, punchP=${sb.host.punchP}) vs client(pellets=${sb.client.pellets}, cd=${sb.client.intervalSec}s, punchP=${sb.client.punchP}) ratio=${sb.pitchKickRatioHostOverClient}x parity=${sb.recoilParityOk ? 'OK' : 'MISMATCH'}`,
  );
  lines.push(
    `  Double-Barrel: host(pellets=${db.host.pellets}, cd=${db.host.intervalSec}s, punchP=${db.host.punchP}) vs client(pellets=${db.client.pellets}, cd=${db.client.intervalSec}s, punchP=${db.client.punchP}) ratio=${db.pitchKickRatioHostOverClient}x parity=${db.recoilParityOk ? 'OK' : 'MISMATCH'}`,
  );
  lines.push(`  Note: ${db.discrepancyNote}`);
  lines.push('');
  lines.push('--- 2. W01–W08 Default Buy Menu & Switch Audit ---');
  for (const r of report.buyAvailability.rows) {
    lines.push(
      `  ${r.code} ${r.id.padEnd(15)} slot=${r.slot} price=${String(r.price).padEnd(4)} entOnly=${String(r.entertainmentOnly).padEnd(5)} regDefault=${String(r.isRegularBuyEnabledDefault).padEnd(5)} menu(comp/tdm/range)=${Number(r.inBuyMenuExtrasDefault.compRanked)}/${Number(r.inBuyMenuExtrasDefault.tdm)}/${Number(r.inBuyMenuExtrasDefault.range)} buyState(comp/tdm/range)=${Number(r.gameBuyStateDefault.compRanked)}/${Number(r.gameBuyStateDefault.tdm)}/${Number(r.gameBuyStateDefault.range)}`,
    );
  }
  lines.push('');
  lines.push('--- 3. 4-Preset Weak-Net Simulation Results (128Hz) ---');
  for (const p of report.presets) {
    lines.push(
      `  [${p.preset.padEnd(11)}] ${p.pass ? 'PASS' : 'FAIL'} | shots H/C=${p.shots.hostCount}/${p.shots.clientCount} (single=${p.shots.hostSingleCount}, double=${p.shots.hostDoubleCount}) | shell0->1->2=${p.reload.shellReload0to1 && p.reload.shellReload1to2} | midReloadInt=${p.assertions.midReloadFireInterruptOk} | switchInt=${p.assertions.weaponSwitchInterruptOk} | finalAmmo H=${p.finalAmmo.hostMag}/${p.finalAmmo.hostReserve} C=${p.finalAmmo.clientMag}/${p.finalAmmo.clientReserve} | posCorr count=${p.positionCorrection.count} max=${p.positionCorrection.maxMeters}m drift=${p.positionCorrection.finalDriftMeters}m | sounds=[${p.sounds.uniqueNames.join(',')}]`,
    );
    if (!p.pass) {
      lines.push(
        `    FAILED checks: ${Object.entries(p.assertions).filter(([, v]) => !v).map(([k]) => k).join(', ')}`,
      );
    }
  }
  return lines.join('\n');
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const seedIdx = args.indexOf('--seed');
  const seed = seedIdx >= 0 && args[seedIdx + 1] ? Number(args[seedIdx + 1]) : 19542;
  const outIdx = args.indexOf('--out-dir');
  const outDir = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : null;

  const report = runAllDbShotgunWeakNet(seed);
  const formatted = formatDbShotgunReport(report);

  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, '34-db-shotgun-weaknet.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(outDir, '34-db-shotgun-weaknet.log'), formatted + '\n', 'utf8');
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatted);
  }
  process.exit(report.summary.overallPass ? 0 : 1);
}
