#!/usr/bin/env node
/**
 * SANDSTORM Configurable Weak-Network Regression Bench (Post-V8 E01)
 *
 * Loads and drives real Sandstorm gameplay & network code from `public/sandstorm/js/`
 * (`three.min.js`, `core.js`, `weapons.js`, `world.js`, `actor.js`, `killcam-mvp.js`,
 * `game.js`, `net.js`) inside an isolated, deterministic `node:vm` sandbox.
 *
 * Simulates an authentic asymmetric packet pipe between NetHost and NetClient with
 * seeded PRNG, configurable uplink/downlink latency, jitter, packet drop, out-of-order
 * delivery, packet duplication, and mid-match disconnect + reconnect recovery.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SANDSTORM_ROOT = path.join(REPO_ROOT, 'public', 'sandstorm');

const VM_FILES = [
  'lib/three.min.js',
  'js/core.js',
  'js/weapons.js',
  'js/world.js',
  'js/actor.js',
  'js/killcam-mvp.js',
  'js/game.js',
  'js/net.js',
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

export const PRESETS = Object.freeze({
  clean: Object.freeze({
    upMs: 15,
    downMs: 15,
    jitterMs: 0,
    loss: 0,
    reorder: 0,
    dup: 0,
    disconnectMs: 0,
    disconnectDurMs: 0,
  }),
  'wifi-jitter': Object.freeze({
    upMs: 32,
    downMs: 24,
    jitterMs: 18,
    loss: 0.02,
    reorder: 0.03,
    dup: 0.02,
    disconnectMs: 0,
    disconnectDurMs: 0,
  }),
  cellular: Object.freeze({
    upMs: 75,
    downMs: 45,
    jitterMs: 35,
    loss: 0.06,
    reorder: 0.08,
    dup: 0.05,
    disconnectMs: 2300,
    disconnectDurMs: 650,
  }),
  'harsh-loss': Object.freeze({
    upMs: 110,
    downMs: 65,
    jitterMs: 55,
    loss: 0.15,
    reorder: 0.18,
    dup: 0.15,
    disconnectMs: 2200,
    disconnectDurMs: 900,
  }),
});

export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundNum(value, decimals = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function parseNumberArg(flag, raw, { min = 0, max = Infinity, integer = false } = {}) {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric value for ${flag}: ${raw}`);
  }
  if (integer && !Number.isInteger(num)) {
    throw new Error(`${flag} must be an integer, got: ${raw}`);
  }
  if (num < min || num > max) {
    throw new Error(`${flag} must be in [${min}, ${max}], got: ${num}`);
  }
  return num;
}

export function normalizeConfig(overrides = {}) {
  const presetName = overrides.preset ?? 'clean';
  if (!Object.prototype.hasOwnProperty.call(PRESETS, presetName)) {
    throw new Error(
      `Unknown preset "${presetName}". Expected one of: ${Object.keys(PRESETS).join(', ')}`,
    );
  }
  const base = PRESETS[presetName];
  const seed = overrides.seed !== undefined ? (Number(overrides.seed) >>> 0) : 19542;
  const upMs = overrides.upMs !== undefined ? Number(overrides.upMs) : base.upMs;
  const downMs = overrides.downMs !== undefined ? Number(overrides.downMs) : base.downMs;
  const jitterMs = overrides.jitterMs !== undefined ? Number(overrides.jitterMs) : base.jitterMs;
  const loss = overrides.loss !== undefined ? Number(overrides.loss) : base.loss;
  const reorder = overrides.reorder !== undefined ? Number(overrides.reorder) : base.reorder;
  const dup = overrides.dup !== undefined ? Number(overrides.dup) : base.dup;
  const disconnectMs =
    overrides.disconnectMs !== undefined ? Number(overrides.disconnectMs) : base.disconnectMs;
  const disconnectDurMs =
    overrides.disconnectDurMs !== undefined ? Number(overrides.disconnectDurMs) : base.disconnectDurMs;
  const json = Boolean(overrides.json);

  for (const [name, val, min, max] of [
    ['upMs', upMs, 0, 2000],
    ['downMs', downMs, 0, 2000],
    ['jitterMs', jitterMs, 0, 1000],
    ['loss', loss, 0, 1],
    ['reorder', reorder, 0, 1],
    ['dup', dup, 0, 1],
    ['disconnectMs', disconnectMs, 0, 10000],
    ['disconnectDurMs', disconnectDurMs, 0, 5000],
  ]) {
    if (!Number.isFinite(val) || val < min || val > max) {
      throw new Error(`Config ${name} out of range [${min}, ${max}]: ${val}`);
    }
  }

  return {
    preset: presetName,
    seed,
    upMs,
    downMs,
    jitterMs,
    loss,
    reorder,
    dup,
    disconnectMs,
    disconnectDurMs,
    json,
  };
}

export function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    const nextVal = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value after ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--preset':
        opts.preset = nextVal();
        break;
      case '--seed':
        opts.seed = parseNumberArg(arg, nextVal(), { min: 0, max: 0xffffffff, integer: true });
        break;
      case '--up-ms':
        opts.upMs = parseNumberArg(arg, nextVal(), { min: 0, max: 2000 });
        break;
      case '--down-ms':
        opts.downMs = parseNumberArg(arg, nextVal(), { min: 0, max: 2000 });
        break;
      case '--jitter-ms':
        opts.jitterMs = parseNumberArg(arg, nextVal(), { min: 0, max: 1000 });
        break;
      case '--loss':
        opts.loss = parseNumberArg(arg, nextVal(), { min: 0, max: 1 });
        break;
      case '--reorder':
        opts.reorder = parseNumberArg(arg, nextVal(), { min: 0, max: 1 });
        break;
      case '--dup':
        opts.dup = parseNumberArg(arg, nextVal(), { min: 0, max: 1 });
        break;
      case '--disconnect-ms':
        opts.disconnectMs = parseNumberArg(arg, nextVal(), { min: 0, max: 10000 });
        break;
      case '--disconnect-dur-ms':
        opts.disconnectDurMs = parseNumberArg(arg, nextVal(), { min: 0, max: 5000 });
        break;
      default:
        throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  if (opts.help) return { help: true };
  return normalizeConfig(opts);
}

/**
 * Deterministic asymmetric packet transport pipe with jitter, drop, reorder,
 * duplication, and mid-match disconnect blackout.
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
      byDir: {
        up: { sent: 0, delivered: 0, dropped: 0, reordered: 0, duplicated: 0 },
        down: { sent: 0, delivered: 0, dropped: 0, reordered: 0, duplicated: 0 },
      },
    };
  }

  _sampleDelayMs(dir, reliable, isReorderExtra = false) {
    const base = dir === 'up' ? this.cfg.upMs : this.cfg.downMs;
    const jitterSpan = this.cfg.jitterMs;
    // Symmetric uniform jitter around base, clamped to >= 1ms when base > 0
    const jitterDelta = jitterSpan > 0 ? (this.prng() * 2 - 1) * jitterSpan : 0;
    let delay = Math.max(base > 0 ? 1 : 0, base + jitterDelta);
    if (isReorderExtra) {
      // Extra delay pushing this packet behind subsequent packets
      delay += Math.max(18, jitterSpan * 0.85 + 24) + this.prng() * 28;
    }
    if (reliable && this.cfg.loss > 0 && this.prng() < this.cfg.loss) {
      // Reliable channel recovers a lost segment via retransmission after ~1 RTT
      this.stats.reliableRetransmits++;
      delay += Math.max(25, (this.cfg.upMs + this.cfg.downMs) * 0.9);
    }
    return delay;
  }

  enqueue(dir, nowMs, fromPid, rawPayload, { reliable = false } = {}) {
    const payload = structuredClone(rawPayload);
    this.stats.sent++;
    this.stats.byDir[dir].sent++;

    if (this.blackout) {
      this.stats.dropped++;
      this.stats.blackoutDropped++;
      this.stats.byDir[dir].dropped++;
      return;
    }

    // Unreliable packets (pose snapshots `s`, 64Hz input `in`, `pi`/`po`) drop directly under loss
    if (!reliable && this.cfg.loss > 0 && this.prng() < this.cfg.loss) {
      this.stats.dropped++;
      this.stats.byDir[dir].dropped++;
      return;
    }

    const forceReorder = this.cfg.reorder > 0 && this.prng() < this.cfg.reorder;
    const delayMs = this._sampleDelayMs(dir, reliable, forceReorder);
    let deliverAt = nowMs + delayMs;

    const prevDeliver = this.lastDeliverAt[dir];
    let isReordered = false;
    if (forceReorder) {
      isReordered = true;
    } else if (deliverAt < prevDeliver) {
      // Jitter itself caused natural out-of-order delivery
      isReordered = true;
    }
    if (isReordered) {
      this.stats.reordered++;
      this.stats.byDir[dir].reordered++;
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
      isDuplicate: false,
    });

    if (this.cfg.dup > 0 && this.prng() < this.cfg.dup) {
      this.stats.duplicated++;
      this.stats.byDir[dir].duplicated++;
      const dupOffset = 4 + this.prng() * Math.max(12, this.cfg.jitterMs * 0.6 + 14);
      this.queue.push({
        dir,
        deliverAt: deliverAt + dupOffset,
        seqOrder: ++this.nextOrder,
        fromPid,
        payload: structuredClone(payload),
        reliable,
        isDuplicate: true,
      });
    }
  }

  drain(dir, nowMs, handler) {
    if (!this.queue.length) return;
    // Collect packets due for `dir` in deterministic (deliverAt, seqOrder) order
    const due = [];
    const remaining = [];
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      if (item.dir === dir && item.deliverAt <= nowMs + 1e-6) {
        due.push(item);
      } else {
        remaining.push(item);
      }
    }
    this.queue = remaining;
    if (!due.length) return;
    due.sort((a, b) => (a.deliverAt !== b.deliverAt ? a.deliverAt - b.deliverAt : a.seqOrder - b.seqOrder));
    for (const item of due) {
      if (this.blackout) {
        this.stats.dropped++;
        this.stats.blackoutDropped++;
        this.stats.byDir[dir].dropped++;
        continue;
      }
      this.stats.delivered++;
      this.stats.byDir[dir].delivered++;
      handler(item);
    }
  }
}

export function runWeakNetBench(rawConfig = {}) {
  const cfg = normalizeConfig(rawConfig);
  const prng = mulberry32(cfg.seed);
  const pipe = new WeakNetPipe(cfg, prng);

  let simNowMs = 10_000;

  // Counters observed via real Sandstorm HUD / KillcamMVP / World callbacks
  const observed = {
    killConfirmations: [],
    achievementConfirmations: [],
    killfeedEntries: [],
    breakableShatters: [],
    rawCombatDeliveries: { kill: 0, medal: 0, brk: 0 },
    positionCorrections: [],
    hostFirstShotMs: null,
    clientFirstShotMs: null,
    hostFirstShotHostTime: null,
    clientFirstShotLocalTime: null,
    disconnectTriggered: false,
    reconnectTriggered: false,
    postReconnectSyncReceived: false,
  };

  const sandbox = {
    console,
    performance: { now: () => simNowMs },
    __prng: prng,
    __observed: observed,
    Sound: { play() {} },
    Effects: {
      muzzle() {},
      blood() {},
      headshotSpark() {},
      zeusArc() {},
      fire() {},
      steamPuff() {},
      energyPulse() {},
      extinguishFiresNear: () => 0,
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
      onKillConfirm(ev) {
        observed.killConfirmations.push({
          eventId: ev.eventId,
          flags: Array.isArray(ev.flags) ? [...ev.flags] : [],
          atMs: simNowMs,
        });
      },
      onAchievement(ev) {
        observed.achievementConfirmations.push({
          type: ev.type,
          atMs: simNowMs,
        });
        return true;
      },
      killfeed(feed) {
        observed.killfeedEntries.push({
          eventId: feed.eventId,
          atMs: simNowMs,
        });
      },
    },
  };
  sandbox.window = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext('Math.random = __prng;', ctx);

  for (const { rel, code } of loadSandstormSources()) {
    vm.runInContext(code, ctx, { filename: `public/sandstorm/${rel}` });
  }

  // Wire up real NetHost + NetClient + World + Actor + Game instances inside the VM
  const bridge = {
    sendHostToClient(msg, reliable) {
      pipe.enqueue('down', simNowMs, 1, msg, { reliable });
    },
    sendClientToHost(msg, reliable) {
      pipe.enqueue('up', simNowMs, 2, msg, { reliable });
    },
    recordPositionCorrection(distMeters) {
      if (Number.isFinite(distMeters) && distMeters > 1e-4) {
        observed.positionCorrections.push(distMeters);
      }
    },
    recordRawCombatPacket(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'breakable_break') {
        observed.rawCombatDeliveries.brk++;
      } else if (msg.t === 'ev' && Array.isArray(msg.ev)) {
        for (const ev of msg.ev) {
          if (!ev || typeof ev !== 'object') continue;
          if (ev.t === 'kill') observed.rawCombatDeliveries.kill++;
          else if (ev.t === 'medal') observed.rawCombatDeliveries.medal++;
          else if (ev.t === 'brk') observed.rawCombatDeliveries.brk++;
        }
      }
    },
    recordPostReconnectSync() {
      if (observed.reconnectTriggered) {
        observed.postReconnectSyncReceived = true;
      }
    },
  };
  ctx.__bridge = bridge;

  const sim = vm.runInContext(
    `(() => {
      const makeWorld = () => {
        const w = new World();
        // Flat floor + tactical side obstacle box to exercise real hull collisions & netApply clamping
        w.add(-40, -1, -40, 40, 0, 40, 'sand');
        w.add(6, 0, -2, 8, 3, 2, 'concrete');
        w.addBreakable({ id: 'dust_glass_b_window', min: [0.32, 0, -1], max: [0.42, 2, 1], hp: 35 });
        w.build();
        return w;
      };

      const hostWorld = makeWorld();
      const clientWorld = makeWorld();
      clientWorld.onBreakableShatter = (br) => {
        __observed.breakableShatters.push({ id: br.id, atMs: performance.now() });
      };

      const hostGame = Object.assign(Object.create(Game.prototype), {
        time: 100.0,
        world: hostWorld,
        opts: { sameLoadout: true, kitVersion: 1 },
        matchId: 'WEAKNET_' + ${cfg.seed},
        combatSeq: 0,
        mode: {
          id: 'comp',
          phase: 'live',
          round: 3,
          score: { CT: 2, T: 1 },
          sameLoadout: SameLoadout.state(3, 'rifle01'),
          bomb: null,
          canBuy: () => false,
          buyTimeLeft: () => 0,
          timeLeft: () => 95,
        },
        drops: [],
        fires: [],
        pings: [],
        actors: [],
        frozen: false,
        over: false,
        noFire: false,
        infiniteAmmo: false,
        mut: {},
        fireBullet() {},
        weaponFired() {},
        playAt() {},
        sound2d() {},
        center() {},
        resetModel() {},
        makeRagdoll() {},
        clearRoundFx() {},
      });

      const hostPlayer = new Actor(hostGame, { name: 'HostCT', team: 'CT', isPlayer: true });
      hostPlayer.sfx = () => {};
      hostPlayer.spawnAt(new THREE.Vector3(-12, 0, 0), 0);
      hostPlayer.giveWeapon('m4a1');

      const remoteActor = new Actor(hostGame, { name: 'GuestT', team: 'T', remote: true, pid: 2 });
      remoteActor.sfx = () => {};
      remoteActor.spawnAt(new THREE.Vector3(0, 0, 0), 0);

      const enemyBot = new Actor(hostGame, { name: 'BotCT', team: 'CT', isBot: true });
      enemyBot.sfx = () => {};
      enemyBot.spawnAt(new THREE.Vector3(14, 0, 0), Math.PI);
      enemyBot.giveWeapon('m4a1');

      hostGame.player = hostPlayer;
      hostGame.actors = [hostPlayer, remoteActor, enemyBot];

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
        opts: { sameLoadout: true, kitVersion: 1 },
        matchId: 'WEAKNET_' + ${cfg.seed},
        mode: {
          id: 'comp',
          phase: 'live',
          round: 3,
          score: { CT: 2, T: 1 },
          bomb: null,
          syncBomb() {},
          updateLed() {},
        },
        drops: [],
        fires: [],
        pings: [],
        actors: [],
        frozen: false,
        over: false,
        noFire: false,
        infiniteAmmo: false,
        mut: {},
        vm: { setTeam() {} },
        scene: { add() {}, remove() {} },
        fireBullet() {},
        weaponFired() {},
        playAt() {},
        sound2d() {},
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

      const clientPlayer = new Actor(clientGame, { name: 'GuestT', team: 'T', isPlayer: true });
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
        hostWorld,
        remoteActor,
        enemyBot,
        clientGame,
        clientNet,
        clientWorld,
        clientPlayer,
        equipRifle() {
          remoteActor.giveWeapon('ak47');
          remoteActor.nextFire = remoteActor.drawEnd + 0.1;
          hostNet.forceStateSync();
        },
        deliverToHost(fromPid, msg) {
          hostNet.onMessage(fromPid, msg);
        },
        deliverToClient(fromPid, msg) {
          __bridge.recordRawCombatPacket(msg);
          const before = msg && msg.t === 's' ? clientPlayer.pos.clone() : null;
          clientNet._dispatchMessage(fromPid, msg);
          if (before) {
            const dist = before.distanceTo(clientPlayer.pos);
            if (dist > 1e-4) __bridge.recordPositionCorrection(dist);
          }
        },
        emitCombatScenario() {
          // 1. Authoritative kill event (with monotonic eventId)
          const killEv = {
            t: 'kill',
            matchId: hostGame.matchId,
            round: hostGame.mode.round,
            eventId: ++hostGame.combatSeq,
            k: remoteActor.id,
            v: enemyBot.id,
            w: 'AK-47',
            wid: 'ak47',
            hs: true,
            wb: false,
            lastRound: false,
            victimSeq: enemyBot.spawnSeq,
          };
          hostNet.emit(killEv);
          // 2. Authoritative clutch_defuse medal event (remaining < 1s)
          const medalEv = {
            t: 'medal',
            type: 'clutch_defuse',
            matchId: hostGame.matchId,
            round: hostGame.mode.round,
            eventId: ++hostGame.combatSeq,
            a: remoteActor.id,
            remaining: 0.42,
          };
          hostNet.emit(medalEv);
          // 3. Authoritative world breakable shatter (emits both WS breakable_break & reliable brk)
          hostWorld.damageBreakable('dust_glass_b_window', 100);
          hostNet.emit({
            t: 'brk',
            id: 'dust_glass_b_window',
            p: [0.37, 1.0, 0],
            n: [-1, 0, 0],
          });
        },
      };
    })()`,
    ctx,
  );

  // Run a deterministic 128Hz simulation with sufficient post-reconnect settling time
  const hasDisconnect = cfg.disconnectDurMs > 0 && cfg.disconnectMs > 0;
  const disconnectStartMs = hasDisconnect ? cfg.disconnectMs : Infinity;
  const disconnectEndMs = hasDisconnect ? cfg.disconnectMs + cfg.disconnectDurMs : Infinity;
  const totalDurationMs = Math.max(5000, hasDisconnect ? disconnectEndMs + 1600 : 5000);
  const tickMs = 1000 / 128;
  const totalTicks = Math.round((totalDurationMs / 1000) * 128);

  // Schedule combat/breakable events outside the disconnect blackout window so delivery & dedup are always tested
  let combatEmitMs = 1650;
  if (hasDisconnect && disconnectStartMs < 2100 && disconnectEndMs > 1550) {
    combatEmitMs = disconnectEndMs + 180;
  }

  let rifleEquipped = false;
  let combatScenarioEmitted = false;
  let initialMagRecorded = false;
  let hostStartMag = 30;
  let clientStartMag = 30;
  let attackStarted = false;

  for (let tick = 0; tick < totalTicks; tick++) {
    const elapsedMs = tick * tickMs;
    simNowMs = 10_000 + elapsedMs;

    // Equip AK-47 once initial RTT handshake settles (or at 320ms fallback)
    if (!rifleEquipped && (elapsedMs >= 320 || (sim.clientNet.rtt !== null && elapsedMs >= 160))) {
      rifleEquipped = true;
      sim.equipRifle();
    }

    // Mid-match disconnect & reconnect transitions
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

    // Deliver all packets due at simNowMs
    pipe.drain('up', simNowMs, (item) => {
      sim.deliverToHost(item.fromPid, item.payload);
    });
    pipe.drain('down', simNowMs, (item) => {
      sim.deliverToClient(item.fromPid, item.payload);
    });

    // Advance clocks by 1 fixed 128Hz tick
    sim.hostGame.time += sim.TICK;
    sim.clientGame.time += sim.TICK;

    // Scripted client movement + firing profile (authentic player behavior)
    const cmd = sim.clientPlayer.cmd;
    cmd.attackPressed = false;
    cmd.attack2Pressed = false;
    cmd.jumpPressed = false;
    cmd.duckPressed = false;
    cmd.usePressed = false;
    cmd.reload = false;

    const clientReadyForFire =
      sim.clientPlayer.weapon &&
      sim.clientPlayer.weapon.id === 'ak47' &&
      sim.clientNet._pNextFire > 0;

    if (clientReadyForFire && !initialMagRecorded) {
      initialMagRecorded = true;
      hostStartMag = sim.remoteActor.weapon ? sim.remoteActor.weapon.mag : 30;
      clientStartMag = sim.clientPlayer.weapon ? sim.clientPlayer.weapon.mag : 30;
    }

    // Movement: strafe forward & right toward/past obstacle during [350ms, 3400ms], then settle
    if (elapsedMs >= 350 && elapsedMs < 1900) {
      cmd.fwd = 1;
      cmd.side = 0.55;
      sim.clientPlayer.yaw = -0.35;
    } else if (elapsedMs >= 1900 && elapsedMs < 3400) {
      // Strafe along & slightly into obstacle region (and continue moving during disconnect!)
      cmd.fwd = 0.6;
      cmd.side = -0.8;
      sim.clientPlayer.yaw = -0.85;
    } else {
      cmd.fwd = 0;
      cmd.side = 0;
    }

    // Burst fire window: hold attack once weapon is synced, release at 1850ms (~5-6 rounds)
    if (clientReadyForFire && elapsedMs >= 500 && elapsedMs < 1850) {
      if (!attackStarted) {
        attackStarted = true;
        cmd.attackPressed = true;
      }
      cmd.attack = true;
    } else {
      cmd.attack = false;
    }

    // Emit authoritative combat + breakable events once at combatEmitMs (exercising dup & reorder dedup)
    if (!combatScenarioEmitted && elapsedMs >= combatEmitMs) {
      combatScenarioEmitted = true;
      sim.emitCombatScenario();
    }

    // --- Client tick (real physics + real weapon prediction + real 64Hz input + real update) ---
    const clientMagBefore = sim.clientPlayer.weapon ? sim.clientPlayer.weapon.mag : null;
    sim.clientPlayer.simulate(sim.TICK);
    sim.clientNet.predictWeapon(sim.TICK);
    const clientMagAfter = sim.clientPlayer.weapon ? sim.clientPlayer.weapon.mag : null;
    if (
      observed.clientFirstShotMs === null &&
      clientMagBefore === clientStartMag &&
      clientMagAfter !== null &&
      clientMagAfter < clientStartMag
    ) {
      observed.clientFirstShotMs = elapsedMs;
      observed.clientFirstShotLocalTime = sim.clientGame.time;
    }
    sim.clientNet.sendInput();
    sim.clientNet.update(sim.TICK);

    // --- Host tick (real preTick + real authoritative weapon update + real postTick) ---
    sim.hostNet.preTick();
    const hostMagBefore = sim.remoteActor.weapon ? sim.remoteActor.weapon.mag : null;
    sim.remoteActor.updateWeapon(sim.TICK);
    const hostMagAfter = sim.remoteActor.weapon ? sim.remoteActor.weapon.mag : null;
    if (
      observed.hostFirstShotMs === null &&
      hostMagBefore === hostStartMag &&
      hostMagAfter !== null &&
      hostMagAfter < hostStartMag
    ) {
      observed.hostFirstShotMs = elapsedMs;
      observed.hostFirstShotHostTime = sim.hostGame.time;
    }
    sim.hostNet.postTick();
  }

  // Compute genuine metrics from simulation outcomes
  const finalAmmoHost = sim.remoteActor.weapon ? sim.remoteActor.weapon.mag : -1;
  const finalAmmoClient = sim.clientPlayer.weapon ? sim.clientPlayer.weapon.mag : -1;
  const finalAmmoDiff = Math.abs(finalAmmoHost - finalAmmoClient);

  const firstShotDeltaMs =
    observed.hostFirstShotMs !== null && observed.clientFirstShotMs !== null
      ? roundNum(observed.hostFirstShotMs - observed.clientFirstShotMs, 2)
      : null;

  const corrections = observed.positionCorrections;
  const correctionCount = corrections.length;
  const avgCorrectionMeters =
    correctionCount > 0
      ? roundNum(corrections.reduce((acc, v) => acc + v, 0) / correctionCount, 4)
      : 0;
  const maxCorrectionMeters =
    correctionCount > 0 ? roundNum(Math.max(...corrections), 4) : 0;

  const finalPosDriftMeters = roundNum(
    sim.remoteActor.pos.distanceTo(sim.clientPlayer.pos),
    4,
  );

  const acceptedKills = observed.killConfirmations.length;
  const acceptedMedals = observed.achievementConfirmations.length;
  const acceptedBreakables = observed.breakableShatters.length;

  const duplicateEventCount =
    Math.max(0, acceptedKills - 1) +
    Math.max(0, acceptedMedals - 1) +
    Math.max(0, acceptedBreakables - 1);

  const rawCombatTotal =
    observed.rawCombatDeliveries.kill +
    observed.rawCombatDeliveries.medal +
    observed.rawCombatDeliveries.brk;
  const uniqueAcceptedTotal = acceptedKills + acceptedMedals + acceptedBreakables;
  const duplicateEventsSuppressed = Math.max(0, rawCombatTotal - uniqueAcceptedTotal);

  const hostBroken = sim.hostWorld.getBrokenBreakableIds();
  const clientBroken = sim.clientWorld.getBrokenBreakableIds();
  const breakablesSynced =
    hostBroken.length === clientBroken.length &&
    hostBroken.every((id, idx) => clientBroken[idx] === id);

  const assertions = {
    firstShotRecorded:
      observed.hostFirstShotMs !== null &&
      observed.clientFirstShotMs !== null &&
      Number.isFinite(firstShotDeltaMs),
    shotsFired: finalAmmoHost < hostStartMag && finalAmmoClient < clientStartMag,
    finalAmmoConverged: finalAmmoDiff === 0,
    zeroDuplicateEvents:
      duplicateEventCount === 0 &&
      acceptedKills === 1 &&
      acceptedMedals === 1 &&
      acceptedBreakables === 1,
    breakablesSynced,
    positionCorrectionBounded:
      Number.isFinite(maxCorrectionMeters) &&
      maxCorrectionMeters < 20 &&
      finalPosDriftMeters <= 1.25,
    reconnectRecovered:
      !hasDisconnect ||
      (observed.disconnectTriggered &&
        observed.reconnectTriggered &&
        observed.postReconnectSyncReceived &&
        finalAmmoDiff === 0 &&
        breakablesSynced),
  };

  const pass = Object.values(assertions).every(Boolean);

  return {
    tool: 'sandstorm-weaknet-bench',
    version: 1,
    seed: cfg.seed,
    preset: cfg.preset,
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
    metrics: {
      firstShotHostMs: observed.hostFirstShotMs !== null ? roundNum(observed.hostFirstShotMs, 2) : null,
      firstShotClientMs: observed.clientFirstShotMs !== null ? roundNum(observed.clientFirstShotMs, 2) : null,
      firstShotDeltaMs,
      finalAmmoHost,
      finalAmmoClient,
      finalAmmoDiff,
      positionCorrection: {
        count: correctionCount,
        avgMeters: avgCorrectionMeters,
        maxMeters: maxCorrectionMeters,
        finalDriftMeters: finalPosDriftMeters,
      },
      events: {
        duplicateEventCount,
        duplicateEventsSuppressed,
        rawDelivered: { ...observed.rawCombatDeliveries },
        accepted: {
          kills: acceptedKills,
          medals: acceptedMedals,
          breakables: acceptedBreakables,
        },
      },
      packets: {
        sent: pipe.stats.sent,
        delivered: pipe.stats.delivered,
        dropped: pipe.stats.dropped,
        blackoutDropped: pipe.stats.blackoutDropped,
        reordered: pipe.stats.reordered,
        duplicated: pipe.stats.duplicated,
        reliableRetransmits: pipe.stats.reliableRetransmits,
        byDir: pipe.stats.byDir,
      },
    },
    assertions,
    pass,
  };
}

export function formatReport(report) {
  const t = report.transport;
  const m = report.metrics;
  const p = m.packets;
  const pos = m.positionCorrection;
  const ev = m.events;

  const lines = [
    `=== SANDSTORM Weak-Net Regression Bench (${report.pass ? 'PASS' : 'FAIL'}) ===`,
    `Seed:      ${report.seed}  |  Preset: ${report.preset}`,
    `Transport: up=${t.upMs}ms down=${t.downMs}ms jitter=±${t.jitterMs}ms loss=${(t.loss * 100).toFixed(1)}% reorder=${(t.reorder * 100).toFixed(1)}% dup=${(t.dup * 100).toFixed(1)}%` +
      (t.disconnectDurMs > 0 ? ` disconnect=${t.disconnectMs}ms+${t.disconnectDurMs}ms` : ' disconnect=off') +
      ` (measuredRTT=${t.measuredRttMs ?? 'n/a'}ms)`,
    `FirstShot: host=${m.firstShotHostMs}ms client=${m.firstShotClientMs}ms delta=${m.firstShotDeltaMs}ms`,
    `FinalAmmo: host=${m.finalAmmoHost} client=${m.finalAmmoClient} diff=${m.finalAmmoDiff}`,
    `PosCorr:   count=${pos.count} avg=${pos.avgMeters}m max=${pos.maxMeters}m finalDrift=${pos.finalDriftMeters}m`,
    `Events:    duplicatesApplied=${ev.duplicateEventCount} suppressed=${ev.duplicateEventsSuppressed} (kills=${ev.accepted.kills}, medals=${ev.accepted.medals}, breakables=${ev.accepted.breakables})`,
    `Packets:   sent=${p.sent} delivered=${p.delivered} dropped=${p.dropped} (blackout=${p.blackoutDropped}) reordered=${p.reordered} duplicated=${p.duplicated} retransmits=${p.reliableRetransmits}`,
    `Checks:    ${Object.entries(report.assertions)
      .map(([k, v]) => `${k}=${v ? 'OK' : 'FAIL'}`)
      .join(' ')}`,
  ];
  return lines.join('\n');
}

function printUsage() {
  console.log(
    [
      'Usage: node scripts/sandstorm-weaknet-bench.mjs [options]',
      '',
      'Options:',
      '  --preset <clean|wifi-jitter|cellular|harsh-loss>  Base network profile (default: clean)',
      '  --seed <int>                  Deterministic PRNG seed (default: 19542)',
      '  --up-ms <n>                   Uplink one-way latency in ms',
      '  --down-ms <n>                 Downlink one-way latency in ms',
      '  --jitter-ms <n>               Jitter half-range in ms',
      '  --loss <0..1>                 Packet drop probability',
      '  --reorder <0..1>              Out-of-order probability',
      '  --dup <0..1>                  Packet duplication probability',
      '  --disconnect-ms <n>           Mid-match disconnect start time (ms)',
      '  --disconnect-dur-ms <n>       Mid-match disconnect duration (ms)',
      '  --json                        Emit machine-readable JSON report',
    ].join('\n'),
  );
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    if (parsed.help) {
      printUsage();
      process.exit(0);
    }
    const report = runWeakNetBench(parsed);
    if (parsed.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatReport(report));
    }
    process.exit(report.pass ? 0 : 1);
  } catch (err) {
    console.error(`[sandstorm-weaknet-bench] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}
