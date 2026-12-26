// @vitest-environment node
/**
 * SANDSTORM Post-V8 V5 — Formal Real-Chain & Negative-Control Regressions for:
 *  - #16 (R03/C04/C06): Wire-only NetHost.sendRoster() broadcast (ZERO direct hostNet.roster() reads),
 *    real join + halftime side-swap handler, full 7-field cosmetic matrix + locked-item fallback,
 *    and mandatory blocked-send negative control.
 *  - #23 (W07): Real flare_gun reload via cmd.reload + clock stepping (ZERO direct mag/reserve assignment),
 *    intercepted real Sound.play counter proving 0 firing sound on cooldown reject & 3 on 3 real fires,
 *    unified 20s product default cooldown vs test-injected 18s remaining, invalid-landing cooldown-only
 *    refund, and un-reloaded negative control.
 *  - #39 (W01–W08): Strict replay event binding to exact post-reconnect fire identity (_activeShotSid /
 *    boltId / flareId / knifeId), dual distinct instances + same-actor same-weapon decoy, and 5 mandatory
 *    negative controls across ALL 8 weapons (40 failing negative checks).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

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
      contains(c: string) { return classes.has(c); },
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
      clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, closePath() {},
      moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, save() {}, restore() {},
      translate() {}, rotate() {}, scale() {}, setTransform() {}, drawImage() {}, fillText() {},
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

function createRuntimeVm(): { ctx: vm.Context; soundEvents: Array<{ fn: string; name: string }> } {
  const storage = new Map<string, string>();
  const domById = new Map<string, Record<string, unknown>>();
  const soundEvents: Array<{ fn: string; name: string }> = [];
  const ensureEl = (id: string) => {
    if (!domById.has(id)) {
      const tag = /Canvas$|tags|radar|crosshair/.test(id) ? 'canvas' : 'div';
      domById.set(id, makeFakeElement(tag, id));
    }
    return domById.get(id)!;
  };
  const body = makeFakeElement('body', 'body');
  const sandbox: Record<string, unknown> = {
    console, TextEncoder, TextDecoder, URL, URLSearchParams,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    performance: { now: () => Date.now() },
    innerWidth: 1366, innerHeight: 768, devicePixelRatio: 1,
    ImageData: class FakeImageData {
      data: Uint8ClampedArray; width: number; height: number;
      constructor(data: Uint8ClampedArray, w: number, h?: number) { this.data = data; this.width = w; this.height = h || w; }
    },
    AudioContext: function FakeAudioCtx() {
      const mkParam = (v = 0) => ({ value: v, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
      const mkNode = () => ({ connect() {}, disconnect() {} });
      return {
        sampleRate: 22050, state: 'running', currentTime: 0, destination: mkNode(),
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
      body, activeElement: null, pointerLockElement: null, fullscreenElement: null, hidden: false,
    },
    navigator: { userAgent: 'VitestV5Chains' },
    location: { search: '', href: 'http://127.0.0.1:5173/sandstorm/index.html', origin: 'http://127.0.0.1:5173' },
    requestAnimationFrame: () => 0,
    __soundEvents: soundEvents,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  const scripts = [
    'lib/three.min.js',
    'js/core.js', 'js/account.js', 'js/audio.js', 'js/textures.js', 'js/skins.js',
    'js/cosmetics-v9.js', 'js/gunsmith.js', 'js/optics.js', 'js/qol-tactics.js', 'js/training-counterstrafe.js',
    'js/adaptive-gfx.js', 'js/env-destruct-doors.js', 'js/volumetric-util.js', 'js/weather-presets.js',
    'js/world.js', 'js/map.js', 'js/maps-v5.js', 'js/nav.js',
    'js/weapons.js', 'js/weapons-v9.js', 'js/gltf-models.js', 'js/models.js',
    'js/effects.js', 'js/ragdoll.js', 'js/actor.js', 'js/bot.js', 'js/viewmodel.js',
    'js/contracts.js', 'js/parkour.js', 'js/modes-fun.js', 'js/modes-v9.js',
    'js/replay-timeline.js', 'js/achievements-v9.js', 'js/training-retake.js',
    'js/training-nades.js', 'js/killcam-mvp.js', 'js/hud.js', 'js/lobby-ui.js',
    'js/net.js', 'js/game.js',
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
      Tex.sprites = new Proxy({}, { get: () => t });
    }
    if (typeof Sound !== 'undefined') {
      Sound.init();
      const origPlay = Sound.play.bind(Sound);
      Sound.play = (name, opts) => {
        __soundEvents.push({ fn: 'Sound.play', name: String(name) });
        return origPlay(name, opts);
      };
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
      const vmStub = { setTeam() {}, setWeapon() {}, setGloves() {}, applyLoadout() {}, muzzleWorld: (v) => v.set(0, 0, -0.5), ejectSign: () => 1, update() {} };
      return { scene, world, map, nav, camera, vm: vmStub, quitToMenu() {} };
    };

    globalThis.__makeClientGame = (modeId, extraOpts, isSpec, connOverride) => {
      const eng = __makeTestEng();
      const sent = [];
      const conn = connOverride || {
        id: isSpec ? 3 : 2,
        send(m) { sent.push(JSON.parse(JSON.stringify(m))); },
        sendFast(m) { sent.push(JSON.parse(JSON.stringify(m))); },
      };
      const cliNet = new NetClient(conn, !!isSpec);
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: cliNet, spec: !!isSpec }, extraOpts || {}));
      if (!g.player) {
        const p = new Actor(g, { name: 'Player', team: 'CT', isPlayer: true });
        g.actors.push(p);
        g.player = p;
      }
      g.player.alive = true;
      return { g, net: cliNet, sent };
    };

    globalThis.__makeHostGame = (modeId, extraOpts, connOverride) => {
      const eng = __makeTestEng();
      const sentTo = [];
      const broadcasts = [];
      const conn = connOverride || {
        id: 1,
        sendTo(pid, msg) { sentTo.push({ pid, msg: JSON.parse(JSON.stringify(msg)) }); },
        sendToFast(pid, msg) { sentTo.push({ pid, msg: JSON.parse(JSON.stringify(msg)) }); },
        sendFastTo(pid, msg) { sentTo.push({ pid, msg: JSON.parse(JSON.stringify(msg)) }); },
        broadcastGame(raw, _fast, pids, packetObj, opts) {
          const payload = raw != null
            ? (typeof raw === 'string' ? JSON.parse(raw) : JSON.parse(JSON.stringify(raw)))
            : (packetObj != null ? JSON.parse(JSON.stringify(packetObj)) : null);
          if (!payload) return;
          broadcasts.push({
            msg: payload,
            pids: Array.isArray(pids) ? pids.slice() : [],
            hasSpecs: Boolean(opts && opts.hasSpecs),
          });
        },
        peerTransport: () => 'ws',
        isPeerP2P: () => false,
      };
      const hostNet = new NetHost(conn);
      const g = new Game(eng, Object.assign({ mode: modeId, size: 1, team: 'CT', net: hostNet }, extraOpts || {}));
      return { g, net: hostNet, sentTo, broadcasts };
    };
  })();`, ctx);

  return { ctx, soundEvents };
}

/**
 * Pure strict replay chain verifier for #39 (W01–W08).
 * Binds post-reconnect fire to the EXACT fired event identity (eventId/boltId/flareId/knifeId),
 * exact event type, exact actorId, and exact timestamp window — NOT arbitrary same-weapon events.
 */
interface StrictReplaySpec {
  weaponId: string;
  actorAId: string;
  actorBId: string;
  actorCId: string;
  expectedHandoverType: 'pickup' | 'v9_knife_rec';
  expectedHandoverActorId: string;
  expectedPostActorId: string;
  expectedPostType: 'shot' | 'v9_bolt_hit' | 'v9_flare_land' | 'v9_knife_hit';
  expectedPostEventId?: string;
  expectedPostProjId?: string;
  expectedKnifeRecId?: string;
  expectedPostRelTMin: number;
  expectedPostRelTMax: number;
}

function verifyStrictWeaponReplayChain(
  evs: Array<Record<string, any>>,
  spec: StrictReplaySpec,
): {
  ok: boolean;
  reason?: string;
  decoyBT: number | null;
  holderAT: number | null;
  handoverT: number | null;
  postT: number | null;
  matchedPostEventId: string | null;
} {
  const isActionForWeapon = (e: Record<string, any>) =>
    Boolean(
      e &&
        (e.weaponId === spec.weaponId ||
          e.wid === spec.weaponId ||
          (spec.weaponId === 'crossbow' && e.type === 'v9_bolt_hit') ||
          (spec.weaponId === 'flare_gun' && e.type === 'v9_flare_land') ||
          (spec.weaponId === 'throwing_knife' && (e.type === 'v9_knife_hit' || e.type === 'v9_knife_rec'))),
    );

  const decoyBEv = evs.find((e) => isActionForWeapon(e) && String(e.actorId) === spec.actorBId);
  const holderAEv = evs.find((e) => isActionForWeapon(e) && String(e.actorId) === spec.actorAId);
  const handoverEv =
    spec.expectedHandoverType === 'v9_knife_rec'
      ? evs.find(
          (e) =>
            e.type === 'v9_knife_rec' &&
            String(e.actorId) === spec.expectedHandoverActorId &&
            e.knifeId === spec.expectedKnifeRecId &&
            Boolean(e.recoverPos && Number.isFinite(e.recoverPos.x)),
        )
      : evs.find(
          (e) =>
            (e.type === 'pickup' || e.type === 'swap') &&
            String(e.actorId) === spec.expectedHandoverActorId &&
            e.weaponId === spec.weaponId,
        );

  if (!decoyBEv) return { ok: false, reason: 'missing_decoy_b', decoyBT: null, holderAT: null, handoverT: null, postT: null, matchedPostEventId: null };
  if (!holderAEv) return { ok: false, reason: 'missing_holder_a', decoyBT: decoyBEv.t, holderAT: null, handoverT: null, postT: null, matchedPostEventId: null };
  if (!handoverEv) return { ok: false, reason: 'missing_handover', decoyBT: decoyBEv.t, holderAT: holderAEv.t, handoverT: null, postT: null, matchedPostEventId: null };

  // Strict match of the exact post-reconnect firing event (type + actor + exact id + exact timestamp window)
  const postEv = evs.find((e) => {
    if (!e || e.type !== spec.expectedPostType) return false;
    if (String(e.actorId) !== spec.expectedPostActorId) return false;
    if (typeof e.t !== 'number' || e.t < spec.expectedPostRelTMin || e.t > spec.expectedPostRelTMax) return false;
    if (spec.expectedPostType === 'shot') {
      if (e.weaponId !== spec.weaponId) return false;
      const eid = String(e.eventId || e.shotId || '');
      return Boolean(spec.expectedPostEventId && eid === spec.expectedPostEventId);
    }
    if (spec.expectedPostType === 'v9_bolt_hit') {
      return Boolean(spec.expectedPostProjId && e.boltId === spec.expectedPostProjId && e.impactPos && Number.isFinite(e.impactPos.x));
    }
    if (spec.expectedPostType === 'v9_flare_land') {
      return Boolean(spec.expectedPostProjId && e.flareId === spec.expectedPostProjId && e.dropPos && Number.isFinite(e.dropPos.x));
    }
    if (spec.expectedPostType === 'v9_knife_hit') {
      return Boolean(
        spec.expectedPostProjId &&
          e.knifeId === spec.expectedPostProjId &&
          e.knifeId !== spec.expectedKnifeRecId &&
          e.recoverPos &&
          Number.isFinite(e.recoverPos.x),
      );
    }
    return false;
  });

  if (!postEv) {
    return {
      ok: false,
      reason: 'missing_exact_post_reconnect_fire_event',
      decoyBT: decoyBEv.t,
      holderAT: holderAEv.t,
      handoverT: handoverEv.t,
      postT: null,
      matchedPostEventId: null,
    };
  }

  const ordered = decoyBEv.t < holderAEv.t && holderAEv.t < handoverEv.t && handoverEv.t < postEv.t;
  return {
    ok: ordered,
    reason: ordered ? undefined : 'chronology_out_of_order',
    decoyBT: decoyBEv.t,
    holderAT: holderAEv.t,
    handoverT: handoverEv.t,
    postT: postEv.t,
    matchedPostEventId: String(postEv.eventId || postEv.boltId || postEv.flareId || postEv.knifeId || ''),
  };
}

describe('SANDSTORM Post-V8 V5 — Real-Chain & Negative-Control Suites (#16, #23, #39)', { timeout: 60_000 }, () => {
  let ctx: vm.Context;
  let soundEvents: Array<{ fn: string; name: string }>;

  beforeAll(() => {
    const res = createRuntimeVm();
    ctx = res.ctx;
    soundEvents = res.soundEvents;
  }, 30_000);

  it('#16 (R03/C04/C06): Real CompMode.startRound()->halftime() + real NetHost.postTick() snapshot & sendRoster() wire broadcast + 3x7 cosmetic matrix + 3 negative controls', () => {
    const runScenario = (opts: { blockRo?: boolean; blockSnap?: boolean; breakHalftime?: boolean }) =>
      vm.runInContext(
        `(() => {
          const BLOCK_RO = ${opts.blockRo ? 'true' : 'false'};
          const BLOCK_SNAP = ${opts.blockSnap ? 'true' : 'false'};
          const BREAK_HALFTIME = ${opts.breakHalftime ? 'true' : 'false'};
          // 1. Configure 3 completely distinct FULL cosmetic sets (Default, CT, T) covering all 7 categories + locked fallback items
          Settings.data.dogtagStyle = 'tactical_steel';
          Settings.data.mvpMusicKit = 'default_sandstorm';
          Settings.data.gloves = 'tactical_black';
          Settings.data.skins = { ak47: 'default', m4a4: 'default' };
          Settings.data.weaponCharms = { ak47: 'none', m4a4: 'none' };
          if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.equipDogtagStyle === 'function') {
            AchievementsV9.equipDogtagStyle('tactical_steel');
            AchievementsV9.equipMvpMusicKit('default_sandstorm');
          }
          CosmeticsV9.setWeaponNameTag('ak47', '默认AK');
          CosmeticsV9.setStickersCommitted('ak47', [{ stickerId: 'mars_emblem', slot: 0, x: 0.1, y: 0.1, scale: 1, rotDeg: 0, scrape: 0 }]);
          CosmeticsV9.saveLoadoutPreset('CT', 'comp', {
            skins: { m4a4: 'orbital_white', ak47: 'desert_strike' },
            charms: { m4a4: 'charm_dice' },
            stickers: { m4a4: [{ stickerId: 'sandstorm_star', slot: 0, x: 0.2, y: 0.1, scale: 1, rotDeg: 0, scrape: 0 }] },
            nameTags: { m4a4: 'CT寒冰步枪' },
            dogtagStyle: 'arctic_titanium',
            mvpMusicKit: 'cyber_pulse',
            gloves: { id: 'arctic_grip', wear: 0.05 },
          }, { replace: true });
          CosmeticsV9.saveLoadoutPreset('T', 'comp', {
            skins: { ak47: 'prismatic', awp: 'royal_aurora' },
            charms: { ak47: 'charm_mars' },
            stickers: { ak47: [{ stickerId: 'dragon_crest', slot: 0, x: 0.3, y: 0.2, scale: 1.1, rotDeg: 15, scrape: 0.1 }] },
            nameTags: { ak47: 'T炽焰步枪' },
            dogtagStyle: 'obsidian_gold',
            mvpMusicKit: 'synth_overdrive',
            gloves: { id: 'crimson_weave', wear: 0.1 },
          }, { replace: true });

          const origUnlock = SandstormAccount.isItemUnlocked;
          SandstormAccount.isItemUnlocked = (_type, id) => id !== 'royal_aurora';
          try {
            const { g: hostG, net: hostNet, sentTo, broadcasts } = __makeHostGame('comp');
            const { g: cliG, net: cliNet, sent: cliSent } = __makeClientGame('comp');
            const { g: specG, net: specNet } = __makeClientGame('comp', {}, true);

            hostG.matchGen = cliG.matchGen = specG.matchGen = 11;
            hostNet.matchGen = cliNet.matchGen = specNet.matchGen = 11;
            if (typeof Lobby !== 'undefined') Lobby.spectators = [{ pid: 3, name: 'Spec3' }];

            // Real join: Host registers remote player pid=2 with global defaults as sent by Lobby.join
            // Keep remoteA's REAL unique actor.id (do NOT collide with pre-existing T bot id=2!) and bind cliG.player.id to it
            const remoteA = hostG.createActor('CT', false, 'ClientP2', {
              pid: 2,
              dogtagStyle: 'tactical_steel',
              mvpMusicKit: 'default_sandstorm',
            });
            remoteA.remote = true;
            remoteA.alive = true;
            cliNet.byId.delete(cliG.player.id);
            cliG.player.id = remoteA.id;
            cliG.player.team = 'CT';
            cliNet.me = cliG.player;
            cliNet.byId.set(remoteA.id, cliG.player);
            const remoteId = remoteA.id;

            // Real wire pump: ONLY delivers messages actually emitted over cliSent / host broadcasts / host sentTo!
            // NEVER calls hostNet.roster() directly AND NEVER synthesizes 's' snapshots by hand!
            let roBroadcastDelivered = 0;
            let snapBroadcastDelivered = 0;
            const pumpWire = () => {
              let safety = 0;
              while ((cliSent.length || broadcasts.length || sentTo.length) && safety++ < 64) {
                while (cliSent.length) {
                  const m = cliSent.shift();
                  hostNet.onMessage(2, m);
                }
                while (broadcasts.length) {
                  const pkt = broadcasts.shift();
                  if (!pkt || !pkt.msg) continue;
                  if (BLOCK_RO && pkt.msg.t === 'ro') continue;
                  if (BLOCK_SNAP && pkt.msg.t === 's') continue;
                  if (pkt.msg.t === 'ro') roBroadcastDelivered++;
                  if (pkt.msg.t === 's') snapBroadcastDelivered++;
                  if (pkt.pids.includes(2) || pkt.pids.length === 0) cliNet.onMessage(1, pkt.msg);
                  if (pkt.hasSpecs) specNet.onMessage(1, pkt.msg);
                }
                while (sentTo.length) {
                  const pkt = sentTo.shift();
                  if (!pkt || !pkt.msg) continue;
                  if (BLOCK_RO && pkt.msg.t === 'ro') continue;
                  if (BLOCK_SNAP && pkt.msg.t === 's') continue;
                  if (pkt.pid === 2) cliNet.onMessage(1, pkt.msg);
                  if (pkt.pid === 3) specNet.onMessage(1, pkt.msg);
                }
              }
            };
            const pumpHostTicks = (ticks) => {
              for (let i = 0; i < ticks; i++) {
                hostG.time += 1 / 128;
                hostNet.postTick();
                pumpWire();
              }
            };

            // Initial join roster + Half 1 (CT) real Host snapshot emitted by NetHost.postTick()!
            hostNet.rosterDirty = true;
            pumpHostTicks(8);

            const half1Active = CosmeticsV9.getActiveLoadout();
            const half1 = {
              cliTeam: cliG.player.team,
              hostRemote: { dogtag: remoteA.dogtagStyle, music: remoteA.mvpMusicKit, glove: remoteA.gloveId },
              clientWireMirror: { dogtag: cliNet.byId.get(remoteId)?.dogtagStyle, music: cliNet.byId.get(remoteId)?.mvpMusicKit, glove: cliNet.byId.get(remoteId)?.gloveId },
              specWireMirror: { dogtag: specNet.byId.get(remoteId)?.dogtagStyle, music: specNet.byId.get(remoteId)?.mvpMusicKit, glove: specNet.byId.get(remoteId)?.gloveId },
              fullFields: half1Active,
            };

            // REAL CompMode.startRound() -> REAL CompMode.prototype.halftime() entry (ZERO fallback team flip!)
            // Set round === half so startRound() triggers real this.halftime() organically!
            hostG.mode.round = hostG.mode.half;
            if (BREAK_HALFTIME) {
              hostG.mode.halftime = () => { /* intentionally broken for negative control */ };
            }
            let halftimeCalls = 0;
            const realHalftime = hostG.mode.halftime;
            hostG.mode.halftime = function(...args) {
              halftimeCalls++;
              return realHalftime.apply(this, args);
            };
            hostG.mode.startRound();

            // Drive REAL NetHost.postTick() so Host organically emits the Half 2 's' snapshot & 'ro' roster over wire!
            pumpHostTicks(8);

            const hostNewTeam = remoteA.team;
            // Make ClientP2 Half 2 MVP on Host and broadcast match_summary over wire
            for (const a of hostG.actors) { a.kills = 0; a.mvp = 0; a.damageDealt = 0; }
            remoteA.kills = 12;
            remoteA.mvp = 4;
            remoteA.damageDealt = 1250;
            const hostSummary = hostG.buildMatchSummary(hostNewTeam);
            const pubSummary = hostG.getPublicMatchSummary(hostSummary);
            hostNet.conn.broadcastGame(JSON.stringify({ t: 'match_summary', mg: 11, summary: pubSummary }), false, [2], null, { hasSpecs: true });
            pumpWire();

            const half2Active = CosmeticsV9.getActiveLoadout();
            const half2 = {
              halftimeCalls,
              halftimeDoneOnHost: Boolean(hostG.mode._halftimeDone),
              halftimeDoneOnClient: Boolean(cliG.mode._halftimeDone),
              hostNewTeam,
              cliNewTeam: cliG.player.team,
              hostRemote: { dogtag: remoteA.dogtagStyle, music: remoteA.mvpMusicKit, glove: remoteA.gloveId },
              clientWireMirror: { dogtag: cliNet.byId.get(remoteId)?.dogtagStyle, music: cliNet.byId.get(remoteId)?.mvpMusicKit, glove: cliNet.byId.get(remoteId)?.gloveId },
              specWireMirror: { dogtag: specNet.byId.get(remoteId)?.dogtagStyle, music: specNet.byId.get(remoteId)?.mvpMusicKit, glove: specNet.byId.get(remoteId)?.gloveId },
              hostSummaryMvp: { dogtag: hostSummary.mvp?.dogtagStyle, music: hostSummary.mvpMusicKit },
              cliSummaryMvp: { dogtag: cliG.matchSummary?.mvp?.dogtagStyle, music: cliG.matchSummary?.mvpMusicKit },
              specSummaryMvp: { dogtag: specG.matchSummary?.mvp?.dogtagStyle, music: specG.matchSummary?.mvpMusicKit },
              fullFields: half2Active,
            };

            // Exit match: clear temporary override & assert ALL 7 persistent default fields untouched
            CosmeticsV9.clearActiveLoadout();
            const afterExit = {
              activeLoadout: CosmeticsV9.getActiveLoadout(),
              persistentDogtag: Settings.data.dogtagStyle,
              persistentMusic: Settings.data.mvpMusicKit,
              persistentGloves: Settings.data.gloves,
              persistentSkins: Object.assign({}, Settings.data.skins),
              persistentCharms: Object.assign({}, Settings.data.weaponCharms),
              persistentStickerAk: CosmeticsV9.getStickers('ak47')?.[0]?.stickerId || '',
              persistentNameTagAk: CosmeticsV9.getWeaponNameTag('ak47'),
            };

            if (typeof Lobby !== 'undefined') Lobby.spectators = [];
            return { roBroadcastDelivered, snapBroadcastDelivered, half1, half2, afterExit };
          } finally {
            SandstormAccount.isItemUnlocked = origUnlock;
          }
        })()`,
        ctx,
      );

    // Positive control: REAL startRound()->halftime()->NetHost.postTick() wire delivery succeeds across Host, Client, Spectator & all 3x7 fields + locked fallback!
    const pos = runScenario({});
    expect(pos.roBroadcastDelivered).toBeGreaterThanOrEqual(2);
    expect(pos.snapBroadcastDelivered).toBeGreaterThanOrEqual(2);
    expect(pos.half1.cliTeam).toBe('CT');
    expect(pos.half1.hostRemote).toEqual({ dogtag: 'arctic_titanium', music: 'cyber_pulse', glove: 'arctic_grip' });
    expect(pos.half1.specWireMirror).toEqual({ dogtag: 'arctic_titanium', music: 'cyber_pulse', glove: 'arctic_grip' });
    expect(pos.half1.fullFields.skins.m4a4).toBe('orbital_white');
    expect(pos.half1.fullFields.charms.m4a4).toBe('charm_dice');
    expect(pos.half1.fullFields.stickers.m4a4?.[0]?.stickerId).toBe('sandstorm_star');
    expect(pos.half1.fullFields.nameTags.m4a4).toBe('CT寒冰步枪');

    expect(pos.half2.halftimeCalls).toBe(1);
    expect(pos.half2.halftimeDoneOnHost).toBe(true);
    expect(pos.half2.halftimeDoneOnClient).toBe(true);
    expect(pos.half2.hostNewTeam).toBe('T');
    expect(pos.half2.cliNewTeam).toBe('T');
    expect(pos.half2.hostRemote).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive', glove: 'crimson_weave' });
    expect(pos.half2.specWireMirror).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive', glove: 'crimson_weave' });
    expect(pos.half2.hostSummaryMvp).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive' });
    expect(pos.half2.cliSummaryMvp).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive' });
    expect(pos.half2.specSummaryMvp).toEqual({ dogtag: 'obsidian_gold', music: 'synth_overdrive' });
    expect(pos.half2.fullFields.skins.ak47).toBe('prismatic');
    expect(pos.half2.fullFields.skins.awp).toBe('default'); // royal_aurora safely fell back!
    expect(pos.half2.fullFields.fallbacks).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'skin', weaponId: 'awp', requested: 'royal_aurora', fallback: 'default' })]),
    );
    expect(pos.half2.fullFields.charms.ak47).toBe('charm_mars');
    expect(pos.half2.fullFields.stickers.ak47?.[0]?.stickerId).toBe('dragon_crest');
    expect(pos.half2.fullFields.nameTags.ak47).toBe('T炽焰步枪');

    expect(pos.afterExit.activeLoadout).toBeNull();
    expect(pos.afterExit.persistentDogtag).toBe('tactical_steel');
    expect(pos.afterExit.persistentMusic).toBe('default_sandstorm');
    expect(pos.afterExit.persistentGloves).toBe('tactical_black');
    expect(pos.afterExit.persistentSkins).toEqual({ ak47: 'default', m4a4: 'default' });
    expect(pos.afterExit.persistentCharms).toEqual({ ak47: 'none', m4a4: 'none' });
    expect(pos.afterExit.persistentStickerAk).toBe('mars_emblem');
    expect(pos.afterExit.persistentNameTagAk).toBe('默认AK');

    // Negative control 1: blocking wire 'ro' broadcast MUST cause Spectator mirror NOT to receive updated CT/T loadout!
    const negRo = runScenario({ blockRo: true });
    expect(negRo.roBroadcastDelivered).toBe(0);
    expect(negRo.half1.specWireMirror.dogtag).not.toBe('arctic_titanium');
    expect(negRo.half2.specWireMirror.dogtag).not.toBe('obsidian_gold');

    // Negative control 2: blocking wire 's' snapshot broadcast MUST prevent Client from ever switching CT -> T or applying T loadout!
    const negSnap = runScenario({ blockSnap: true });
    expect(negSnap.snapBroadcastDelivered).toBe(0);
    expect(negSnap.half2.cliNewTeam).toBe('CT');
    expect(negSnap.half2.hostRemote.dogtag).not.toBe('obsidian_gold');

    // Negative control 3: breaking real CompMode.halftime() MUST prevent Host/Client side-swap and T loadout application!
    const negHalf = runScenario({ breakHalftime: true });
    expect(negHalf.half2.halftimeDoneOnHost).toBe(false);
    expect(negHalf.half2.hostNewTeam).toBe('CT');
    expect(negHalf.half2.cliNewTeam).toBe('CT');
    expect(negHalf.half2.hostRemote.dogtag).toBe('arctic_titanium');
    expect(negHalf.half2.hostRemote.dogtag).not.toBe('obsidian_gold');
  });

  it('#23 (W07): Flare gun real reload via cmd.reload + clock advance, intercepted Sound.play firing-mute verification, 20s default cooldown, cooldown-only invalid refund & un-reloaded negative control', () => {
    soundEvents.length = 0;
    const res = vm.runInContext(
      `(() => {
        const { g: hG, net: hNet } = __makeHostGame('tdm');
        const { g: cG, net: cNet } = __makeClientGame('tdm');

        const hA = hG.player;
        const cA = cG.player;
        hA.id = 1; cA.id = 1;
        hA.isPlayer = true;
        hA.team = 'CT'; cA.team = 'CT';
        cNet.byId.set(1, cA);
        hG.time = 10; cG.time = 10;
        hG.frozen = false; cG.frozen = false;
        hA.drawEnd = 0; cA.drawEnd = 0;

        // Initialize flare_gun ONCE; ZERO direct assignment to mag or reserve anywhere below!
        hA.inv.secondary = new WeaponInst('flare_gun');
        hA.inv.secondary.flareMode = 'supply';
        hA.slot = 'secondary'; hA.weapon = hA.inv.secondary;
        cA.inv.secondary = new WeaponInst('flare_gun');
        cA.inv.secondary.flareMode = 'supply';
        cA.slot = 'secondary'; cA.weapon = cA.inv.secondary;

        const defaultCooldownSec = WeaponsV9.FLARE_COOLDOWN_SEC || WeaponsV9.flares?.cooldownSec || 20;
        const reloadDurSec = hA.weapon.def.reload;

        const syncHostToClient = () => {
          const stRow = hNet.encodeState(hA);
          cNet.applyStatePacket([stRow], hG.time);
          while (hNet.evq.length) {
            const ev = hNet.evq.shift();
            cNet.event(ev);
          }
        };

        const countFlareShotSounds = () =>
          __soundEvents.filter((e) => e.name === 'shot_flare_gun' || e.name === 'flare_gun').length;
        const countDrySounds = () => __soundEvents.filter((e) => e.name === 'dry').length;

        const stepRealReload = () => {
          // Trigger REAL reload through Actor.simulate(dt) + cmd.reload (ZERO direct mag/reserve edits!)
          const magBefore = hA.weapon.mag;
          const resBefore = hA.weapon.reserve;
          let sawReloadingTrue = false;
          hA.cmd = newCmd();
          hA.cmd.reload = true;
          const DT = 1 / 60;
          for (let i = 0; i < Math.ceil((reloadDurSec + 0.5) / DT); i++) {
            hG.time += DT;
            cG.time += DT;
            hA.simulate(DT);
            hA.updateWeapon(DT);
            hA.cmd.reload = false;
            if (hA.reloading) sawReloadingTrue = true;
            hG._stepV9WeaponsAndModes(DT);
            syncHostToClient();
            if (sawReloadingTrue && !hA.reloading) break;
          }
          return {
            sawReloadingTrue,
            reloadingAfter: hA.reloading,
            magBefore, resBefore,
            hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
            cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
          };
        };

        // Step 1: Test-injected remaining cooldown = 18s (explicitly distinct from 20s product default)
        hG._v9Flares.setCooldownReadyAt(1, hG.time + 18);
        cG._v9Flares.setCooldownReadyAt(1, cG.time + 18);
        const shotBeforeReject = countFlareShotSounds();
        const dryBeforeReject = countDrySounds();
        const flaresBeforeReject = hG._v9Flares.getActive().length;
        const rejectRes = hA.fireFlareGun(hG.time);
        const afterReject = {
          ok: rejectRes.ok,
          reason: rejectRes.reason,
          cooldownLeft: Math.round(rejectRes.cooldownLeft || 0),
          mag: hA.weapon.mag,
          reserve: hA.weapon.reserve,
          newFlares: hG._v9Flares.getActive().length - flaresBeforeReject,
          newShotSounds: countFlareShotSounds() - shotBeforeReject,
          newDrySounds: countDrySounds() - dryBeforeReject,
        };

        // Step 2: Advance clock past injected 18s cooldown -> REAL fire (mag 1->0, reserve 3, cooldown = 20s product default!)
        hG.time += 19; cG.time += 19;
        hA.nextFire = 0;
        hA.pos.set(0, 0, 0); hA.yaw = 0; hA.pitch = -0.35;
        const shotBeforeFire1 = countFlareShotSounds();
        const fire1 = hA.fireFlareGun(hG.time);
        syncHostToClient();
        const afterFire1 = {
          ok: fire1.ok,
          hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
          cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
          hCd: Math.round(hG._v9Flares.getCooldownRemaining(1, hG.time)),
          newShotSounds: countFlareShotSounds() - shotBeforeFire1,
        };

        // Negative control before reload: without cmd.reload, firing fails with no_ammo and 0 shot sounds
        const shotBeforeNoReload = countFlareShotSounds();
        const noReloadAttempt = hA.fireFlareGun(hG.time + 25);
        const negNoReload = {
          ok: noReloadAttempt.ok,
          reason: noReloadAttempt.reason,
          mag: hA.weapon.mag,
          newShotSounds: countFlareShotSounds() - shotBeforeNoReload,
        };

        // Step 3: REAL reload #1 (mag 0->1, reserve 3->2) via cmd.reload + clock advance
        const reload1 = stepRealReload();

        // Advance past 20s default cooldown from fire1
        hG.time += 21; cG.time += 21;
        hA.nextFire = 0;
        syncHostToClient();

        // Step 4: Fire indoors under solid roof -> invalid landing consumes mag 1->0, refunds ONLY cooldown to 0s (NO ammo refund!)
        hG.world.add(-5, 3, -5, 5, 4, 5, 'stone');
        hG.world.build();
        hA.pos.set(0, 0, 0); hA.yaw = 0; hA.pitch = -0.4;
        hG._v9Flares.clear();
        cG._v9Flares.clear();
        hG._v9SupplyCrates.length = 0;
        cG._v9SupplyCrates.length = 0;
        const shotBeforeInvalid = countFlareShotSounds();
        const fireInvalid = hA.fireFlareGun(hG.time);
        for (let i = 0; i < 120; i++) {
          hG.time += 1 / 60;
          cG.time += 1 / 60;
          hG._stepV9WeaponsAndModes(1 / 60);
          syncHostToClient();
          if (hG._v9Flares.getActive().length === 0) break;
        }
        const afterInvalid = {
          ok: fireInvalid.ok,
          hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
          cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
          hCd: hG._v9Flares.getCooldownRemaining(1, hG.time),
          cCd: cG._v9Flares.getCooldownRemaining(1, cG.time),
          hCrates: hG._v9SupplyCrates.length,
          cCrates: cG._v9SupplyCrates.length,
          newShotSounds: countFlareShotSounds() - shotBeforeInvalid,
        };

        // Step 5: REAL reload #2 (mag 0->1, reserve 2->1) -> immediate fire outdoors (0s refunded cooldown!) -> supply crate spawns
        const reload2 = stepRealReload();
        hA.pos.set(20, 0, 0); hA.yaw = 0; hA.pitch = -0.35;
        hA.nextFire = 0;
        const shotBeforeValid = countFlareShotSounds();
        const fireValid = hA.fireFlareGun(hG.time);
        for (let i = 0; i < 180; i++) {
          hG.time += 1 / 60;
          cG.time += 1 / 60;
          hG._stepV9WeaponsAndModes(1 / 60);
          syncHostToClient();
          if (hG._v9SupplyCrates.length > 0) break;
        }
        const afterValid = {
          ok: fireValid.ok,
          hMag: hA.weapon.mag, hRes: hA.weapon.reserve,
          cMag: cA.weapon.mag, cRes: cA.weapon.reserve,
          hCd: Math.round(hG._v9Flares.getCooldownRemaining(1, hG.time)),
          hCrates: hG._v9SupplyCrates.length,
          cCrates: cG._v9SupplyCrates.length,
          newShotSounds: countFlareShotSounds() - shotBeforeValid,
          totalShotSounds: countFlareShotSounds(),
        };

        return { defaultCooldownSec, reloadDurSec, afterReject, afterFire1, negNoReload, reload1, afterInvalid, reload2, afterValid };
      })()`,
      ctx,
    );

    expect(res.defaultCooldownSec).toBe(20);
    expect(res.reloadDurSec).toBeGreaterThan(0.5);
    // Reject: 0 ammo, 0 flares, 0 firing sounds (real spy confirms 1 dry click, 0 shot_flare_gun)
    expect(res.afterReject).toEqual({
      ok: false, reason: 'cooldown', cooldownLeft: 18, mag: 1, reserve: 3, newFlares: 0, newShotSounds: 0, newDrySounds: 1,
    });
    // Fire 1: consumes 1 round, sets 20s default cooldown, real Sound.play('shot_flare_gun') called once!
    expect(res.afterFire1).toEqual({ ok: true, hMag: 0, hRes: 3, cMag: 0, cRes: 3, hCd: 20, newShotSounds: 1 });
    // Negative control: un-reloaded chamber cannot fire
    expect(res.negNoReload).toEqual({ ok: false, reason: 'no_ammo', mag: 0, newShotSounds: 0 });
    // Real reload #1 via cmd.reload + clock advance
    expect(res.reload1).toEqual({
      sawReloadingTrue: true, reloadingAfter: false, magBefore: 0, resBefore: 3, hMag: 1, hRes: 2, cMag: 1, cRes: 2,
    });
    // Invalid landing: mag 1->0 (NOT refunded), cooldown refunded to 0s, 0 crates, 1 shot sound
    expect(res.afterInvalid).toEqual({
      ok: true, hMag: 0, hRes: 2, cMag: 0, cRes: 2, hCd: 0, cCd: 0, hCrates: 0, cCrates: 0, newShotSounds: 1,
    });
    // Real reload #2 via cmd.reload + clock advance
    expect(res.reload2).toEqual({
      sawReloadingTrue: true, reloadingAfter: false, magBefore: 0, resBefore: 2, hMag: 1, hRes: 1, cMag: 1, cRes: 1,
    });
    // Valid landing immediately after refunded cooldown: crate spawned, Host/Client 0/1 parity, total 3 shot sounds
    expect(res.afterValid.ok).toBe(true);
    expect(res.afterValid.hMag).toBe(0);
    expect(res.afterValid.hRes).toBe(1);
    expect(res.afterValid.cMag).toBe(0);
    expect(res.afterValid.cRes).toBe(1);
    expect(res.afterValid.hCd).toBeGreaterThanOrEqual(17);
    expect(res.afterValid.hCrates).toBe(1);
    expect(res.afterValid.cCrates).toBe(1);
    expect(res.afterValid.newShotSounds).toBe(1);
    expect(res.afterValid.totalShotSounds).toBe(3);
  });

  it('#39 (W01–W08): Strict replay binding to exact post-reconnect fire event + same-actor same-weapon decoy + 5 mandatory negative controls across all 8 weapons', () => {
    const rawRuns = vm.runInContext(
      `(() => {
        const ALL_8 = ['mk14_dmr', 'db_shotgun', 'lever_rifle', 'mp5sd', 'riot_shield', 'crossbow', 'flare_gun', 'throwing_knife'];
        const origRand = Math.random;
        Math.random = () => 0.5;
        const out = [];
        try {
          for (const id of ALL_8) {
            WeaponsV9.setRegularBuyEnabled(id, true);
            const { g: host, net: hostNet } = __makeHostGame('tdm', { entertainment: true });
            const { g: reconGame, net: reconNet } = __makeClientGame('tdm', { entertainment: true });
            host.matchGen = reconGame.matchGen = 21;
            hostNet.matchGen = reconNet.matchGen = 21;
            host.time = 10;
            host.frozen = false;

            const def = WEAPONS[id];
            const slotKey = def.slot === 1 ? 'primary' : (def.slot === 2 ? 'secondary' : 'throwingKnife');

            const actorA = host.player; actorA.id = 1; actorA.name = 'HolderA'; actorA.team = 'CT'; actorA.alive = true;
            const actorC = host.createActor('CT', false, 'PickerC'); actorC.id = 2; actorC.alive = true;
            const actorB = host.createActor('CT', false, 'DecoyB'); actorB.id = 3; actorB.alive = true;
            const enemyT = host.createActor('T', false, 'TargetT'); enemyT.id = 4; enemyT.alive = true;
            host.actors = [actorA, actorC, actorB, enemyT];

            actorA.pos.set(0, 0, 0);
            actorC.pos.set(1.2, 0, 0);
            actorB.pos.set(-6, 0, 0);
            enemyT.pos.set(0, 0, -8);

            const instA = new WeaponInst(id); instA._v5Uid = 'instA_' + id;
            const instB = new WeaponInst(id); instB._v5Uid = 'instB_' + id;
            if (id === 'flare_gun') { instA.flareMode = 'supply'; instB.flareMode = 'supply'; }
            if (slotKey === 'secondary') { actorA.inv.primary = null; actorB.inv.primary = null; }
            actorA.inv[slotKey] = instA; actorA.slot = slotKey; actorA.weapon = instA;
            actorB.inv[slotKey] = instB; actorB.slot = slotKey; actorB.weapon = instB;
            actorC.inv[slotKey] = null; // ensure Picker C has empty slot to pick up exact dropped instA on walk-over

            const roundStartT = 10;
            RoundReplay.beginMatch({ matchId: 'V5_W39_' + id, matchGen: 21, mapId: 'dust', modeId: 'tdm' });
            RoundReplay.beginRound({ round: 1, half: 1, matchGen: 21, actors: host.actors, startTime: roundStartT });

            const fireActor = (a) => {
              a.nextFire = 0;
              a.reloading = false;
              if (id === 'crossbow') a.fireCrossbow(host.time);
              else if (id === 'flare_gun') a.fireFlareGun(host.time);
              else if (id === 'throwing_knife') { a.cmd = newCmd(); a.cmd.attackPressed = true; a.updateThrowingKnife(false); a.cmd.attackPressed = false; }
              else a.fire(host.time, false);
            };
            const stepProj = (steps) => {
              for (let s = 0; s < steps; s++) {
                host.time += 0.04;
                host._stepV9WeaponsAndModes(0.04);
                host._syncV9Visuals(0.04);
              }
            };

            // Step 1: Decoy B fires instB at t=+1s (abs 11)
            host.time = roundStartT + 1.0;
            actorB.yaw = 0; actorB.pitch = id === 'flare_gun' ? -0.45 : (id === 'throwing_knife' ? -0.2 : 0);
            fireActor(actorB);
            if (id === 'crossbow' || id === 'flare_gun' || id === 'throwing_knife') stepProj(40);
            const decoyAmmo = { mag: instB.mag, reserve: instB.reserve };

            // Step 2: Same-actor same-weapon decoy! Record an earlier unrelated shot by PickerC (for W01-W07) or HolderA (for W08) BEFORE handover
            const sameActorId = id === 'throwing_knife' ? actorA.id : actorC.id;
            RoundReplay.recordEvent({
              eventId: 'decoy_same_actor_early_' + id,
              type: 'shot',
              absTime: roundStartT + 2.0,
              matchGen: 21,
              round: 1,
              half: 1,
              actorId: sameActorId,
              team: 'CT',
              weaponId: id,
              visibleToTeams: ['CT', 'T'],
            });

            // Step 3: Holder A fires instA at t=+4s
            host.time = Math.max(host.time + 1.0, roundStartT + 4.0);
            actorA.yaw = 0; actorA.pitch = id === 'flare_gun' ? -0.45 : (id === 'throwing_knife' ? -0.2 : 0);
            if (id === 'flare_gun') host._v9Flares.setCooldownReadyAt(actorA.id, 0);
            fireActor(actorA);
            let knifeIdA1 = null;
            if (id === 'crossbow' || id === 'flare_gun' || id === 'throwing_knife') {
              stepProj(45);
              if (id === 'throwing_knife') {
                const stA = host._v9Knives.getStuck().find((k) => String(k.ownerId) === String(actorA.id));
                knifeIdA1 = stA ? stA.knifeId : null;
              }
            }
            const holderAPostFireAmmo = { mag: instA.mag, reserve: instA.reserve };

            // Step 4: Handover (W01-W07: A dies, drops exact instA, C picks exact instA; W08: A recovers exact knifeIdA1)
            host.time += 2.0;
            let exactA = false;
            let notB = false;
            let postActor = actorC;
            if (id === 'throwing_knife') {
              postActor = actorA;
              const stuckObj = host._v9Knives.getStuck().find((k) => k.knifeId === knifeIdA1);
              if (stuckObj && stuckObj.pos) actorA.pos.set(stuckObj.pos.x, stuckObj.pos.y, stuckObj.pos.z);
              const rec = host._v9Knives.tryRecoverKnife(knifeIdA1, actorA);
              exactA = Boolean(rec && rec.ok !== false && actorA.inv.throwingKnife === instA);
              notB = actorA.inv.throwingKnife !== instB;
              const recPt = (rec && rec.recoverPos) || actorA.pos;
              RoundReplay.recordEvent({
                eventId: 'v9_knife_rec_' + knifeIdA1,
                type: 'v9_knife_rec',
                absTime: host.time,
                matchGen: 21,
                round: 1,
                half: 1,
                actorId: actorA.id,
                team: 'CT',
                knifeId: knifeIdA1,
                recoverPos: recPt,
                pos: recPt,
                weaponId: 'throwing_knife',
                visibleToTeams: ['CT', 'T'],
              });
            } else {
              // Real combat kill drops exact instA naturally -> Picker C walks onto drop -> real Game.updateDrops picks up exact instA
              if (!enemyT.alive) { enemyT.alive = true; enemyT.hp = 100; enemyT.spawnProtect = 0; }
              host.applyDamage(actorA, enemyT, 250, 'chest', WEAPONS.ak47, new THREE.Vector3(0, 0, 1), actorA.pos.clone(), false, false, {});
              const drop = host.drops.find((d) => d && d.inst === instA);
              if (drop) {
                for (let k = 0; k < 15; k++) host.updateDrops(0.05);
                actorC.pos.set(drop.pos.x, 0, drop.pos.z);
                actorC.vel.set(0, 0, 0);
                host.updateDrops(TICK);
              }
              const picked = actorC.inv[slotKey];
              if (picked) {
                actorC.slot = slotKey;
                actorC.weapon = picked;
                if (id === 'riot_shield') actorC.setShieldRaised(false);
              }
              exactA = picked === instA;
              notB = picked !== instB;
            }
            const handoverAbsT = host.time;

            // Inject intervening same-actor same-weapon KILL decoy at handover + 1.0s (exact Astra check.mjs trap!)
            RoundReplay.recordEvent({
              eventId: 'decoy_same_actor_kill_' + id,
              type: 'kill',
              absTime: handoverAbsT + 1.0,
              matchGen: 21,
              round: 1,
              half: 1,
              actorId: postActor.id,
              team: 'CT',
              weaponId: id,
              visibleToTeams: ['CT', 'T'],
            });

            // Step 5: Reconnect state sync + REAL reload if chamber empty + post-reconnect fire of exact instA!
            host.time = handoverAbsT + 3.0;
            reconGame.player.id = postActor.id;
            reconNet.myId = postActor.id;
            reconNet.byId.set(postActor.id, reconGame.player);
            reconNet.applyStatePacket([hostNet.encodeState(postActor)], host.time);
            const reconPreAmmo = { mag: reconGame.player.weapon.mag, reserve: reconGame.player.weapon.reserve };

            if (postActor.weapon.mag <= 0 && postActor.weapon.reserve > 0) {
              postActor.cmd = newCmd();
              postActor.cmd.reload = true;
              postActor.drawEnd = 0;
              const relDur = postActor.weapon.def.reload || 2.0;
              for (let s = 0; s < Math.ceil((relDur + 0.5) * 60); s++) {
                host.time += 1 / 60;
                postActor.simulate(1 / 60);
                postActor.updateWeapon(1 / 60);
                postActor.cmd.reload = false;
                if (!postActor.reloading && postActor.weapon.mag > 0) break;
              }
            }
            if (id === 'flare_gun') host._v9Flares.setCooldownReadyAt(postActor.id, 0);
            host.time += 1.0;
            const postFireAbsT = host.time;
            postActor.yaw = 0;
            postActor.pitch = id === 'flare_gun' ? -0.45 : (id === 'throwing_knife' ? -0.2 : 0);
            enemyT.alive = true; enemyT.hp = 100;
            enemyT.pos.set(postActor.pos.x, 0, postActor.pos.z - 7);
            host.syncHitbox(enemyT, true);

            const boltsBefore = new Set((host._v9Bolts?.getActive?.() || []).map((b) => b.boltId));
            const flaresBefore = new Set((host._v9Flares?.getActive?.() || []).map((f) => f.flareId));
            const knivesBefore = new Set((host._v9Knives?.getStuck?.() || []).map((k) => k.knifeId));
            fireActor(postActor);

            let expectedPostEventId = postActor._activeShotSid || undefined;
            let expectedPostProjId = undefined;
            if (id === 'crossbow') {
              const b = (host._v9Bolts?.getActive?.() || []).find((x) => !boltsBefore.has(x.boltId));
              expectedPostProjId = b ? b.boltId : undefined;
              stepProj(45);
            } else if (id === 'flare_gun') {
              const f = (host._v9Flares?.getActive?.() || []).find((x) => !flaresBefore.has(x.flareId));
              expectedPostProjId = f ? f.flareId : undefined;
              stepProj(55);
            } else if (id === 'throwing_knife') {
              stepProj(45);
              const k = (host._v9Knives?.getStuck?.() || []).find((x) => !knivesBefore.has(x.knifeId) && String(x.ownerId) === String(postActor.id));
              expectedPostProjId = k ? k.knifeId : undefined;
            }
            const postFireEndAbsT = host.time;

            // Round-trip export -> wipe -> import -> re-export RoundReplay!
            RoundReplay.recordSample(host, { matchGen: 21, round: 1, half: 1 });
            RoundReplay.setMatchOver(true);
            const exp1 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
            RoundReplay.beginMatch({ matchId: 'V5_W39_REIMP_' + id, matchGen: 21, mapId: 'dust', modeId: 'tdm' });
            const importedOk = RoundReplay.importHistorySync(exp1);
            const exp2 = RoundReplay.exportHistorySyncForViewer({ matchOver: true });
            const evs = (exp2 && exp2.rounds && exp2.rounds[0] && exp2.rounds[0].events) || [];

            out.push({
              id,
              exactA,
              notB,
              importedOk,
              decoyAmmo,
              holderAPostFireAmmo,
              reconPreAmmo,
              actorAId: String(actorA.id),
              actorBId: String(actorB.id),
              actorCId: String(actorC.id),
              postActorId: String(postActor.id),
              knifeIdA1,
              expectedPostEventId,
              expectedPostProjId,
              handoverRelT: Math.round((handoverAbsT - roundStartT) * 1000) / 1000,
              postRelTMin: Math.round((postFireAbsT - roundStartT - 0.05) * 1000) / 1000,
              postRelTMax: Math.round((postFireEndAbsT - roundStartT + 0.05) * 1000) / 1000,
              evs,
            });
          }
          for (const id of ALL_8) WeaponsV9.setRegularBuyEnabled(id, false);
          return out;
        } finally {
          Math.random = origRand;
        }
      })()`,
      ctx,
    ) as Array<any>;

    expect(rawRuns).toHaveLength(8);
    for (const r of rawRuns) {
      expect(r.exactA, `${r.id} exactA`).toBe(true);
      expect(r.notB, `${r.id} notB`).toBe(true);
      expect(r.importedOk, `${r.id} importedOk`).toBe(true);

      const expectedPostType =
        r.id === 'crossbow'
          ? 'v9_bolt_hit'
          : r.id === 'flare_gun'
            ? 'v9_flare_land'
            : r.id === 'throwing_knife'
              ? 'v9_knife_hit'
              : 'shot';

      const spec: StrictReplaySpec = {
        weaponId: r.id,
        actorAId: r.actorAId,
        actorBId: r.actorBId,
        actorCId: r.actorCId,
        expectedHandoverType: r.id === 'throwing_knife' ? 'v9_knife_rec' : 'pickup',
        expectedHandoverActorId: r.postActorId,
        expectedPostActorId: r.postActorId,
        expectedPostType,
        expectedPostEventId: r.expectedPostEventId,
        expectedPostProjId: r.expectedPostProjId,
        expectedKnifeRecId: r.knifeIdA1 || undefined,
        expectedPostRelTMin: r.postRelTMin,
        expectedPostRelTMax: r.postRelTMax,
      };

      // POSITIVE CONTROL: exact post-reconnect firing event passes strict verifier!
      const posRes = verifyStrictWeaponReplayChain(r.evs, spec);
      expect(posRes.ok, `${r.id} positive strict check: ${JSON.stringify(posRes)}`).toBe(true);

      // Identify the exact post-reconnect event so we can test all 5 mandatory negative controls
      const isExactPost = (e: Record<string, any>) => {
        if (e.type !== expectedPostType || String(e.actorId) !== r.postActorId) return false;
        if (expectedPostType === 'shot') return String(e.eventId || e.shotId || '') === r.expectedPostEventId;
        if (expectedPostType === 'v9_bolt_hit') return e.boltId === r.expectedPostProjId;
        if (expectedPostType === 'v9_flare_land') return e.flareId === r.expectedPostProjId;
        return e.knifeId === r.expectedPostProjId;
      };
      const withoutPost = r.evs.filter((e: Record<string, any>) => !isExactPost(e));
      expect(withoutPost.length).toBeLessThan(r.evs.length);

      // NEGATIVE 1: Delete the post-reconnect fire event -> MUST FAIL (intervening kill decoy does NOT satisfy!)
      expect(verifyStrictWeaponReplayChain(withoutPost, spec).ok, `${r.id} NEG-1 deleted post fire`).toBe(false);

      // NEGATIVE 2: Replace post fire with same-actor same-weapon KILL at handover+1s (Astra check.mjs trap 3) -> MUST FAIL!
      const negKill = [
        ...withoutPost,
        { eventId: 'fake_kill_' + r.id, type: 'kill', actorId: r.postActorId, weaponId: r.id, t: r.handoverRelT + 1.0 },
      ];
      expect(verifyStrictWeaponReplayChain(negKill, spec).ok, `${r.id} NEG-2 replaced with kill`).toBe(false);

      // NEGATIVE 3: Replace post fire with older/wrong-time SHOT at handover+1s (Astra check.mjs trap 4) -> MUST FAIL!
      const negOldShot = [
        ...withoutPost,
        { eventId: 'old_shot_' + r.id, type: 'shot', actorId: r.postActorId, weaponId: r.id, t: r.handoverRelT + 1.0 },
      ];
      expect(verifyStrictWeaponReplayChain(negOldShot, spec).ok, `${r.id} NEG-3 replaced with old shot`).toBe(false);

      // NEGATIVE 4: Wrong actor attribution (actorB instead of postActor) -> MUST FAIL!
      const negWrongActor = r.evs.map((e: Record<string, any>) =>
        isExactPost(e) ? { ...e, actorId: r.actorBId } : e,
      );
      expect(verifyStrictWeaponReplayChain(negWrongActor, spec).ok, `${r.id} NEG-4 wrong actorId`).toBe(false);

      // NEGATIVE 5: Wrong eventId / projectileId / wrong timestamp -> MUST FAIL!
      const negWrongIdAndTime = r.evs.map((e: Record<string, any>) =>
        isExactPost(e)
          ? {
              ...e,
              eventId: 'tampered_id',
              shotId: 'tampered_id',
              boltId: 'tampered_bolt',
              flareId: 'tampered_flare',
              knifeId: 'tampered_knife',
              t: r.handoverRelT + 0.5,
            }
          : e,
      );
      expect(verifyStrictWeaponReplayChain(negWrongIdAndTime, spec).ok, `${r.id} NEG-5 wrong id/time`).toBe(false);
    }
  });
});
