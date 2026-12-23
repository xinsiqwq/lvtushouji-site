// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { computeMatchXp as serverComputeMatchXp } from '../../src/shared/sandstorm-ranks';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
    _map: map,
  };
}

function makeFakeThree() {
  class Vector3 {
    x: number; y: number; z: number;
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v: any) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    add(v: any) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
    sub(v: any) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
    subVectors(a: any, b: any) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }
    addScaledVector(v: any, s: number) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
    crossVectors(a: any, b: any) {
      this.x = a.y * b.z - a.z * b.y;
      this.y = a.z * b.x - a.x * b.z;
      this.z = a.x * b.y - a.y * b.x;
      return this;
    }
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
    length() { return Math.sqrt(this.lengthSq()); }
    normalize() { const l = this.length() || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
    multiplyScalar(s: number) { this.x *= s; this.y *= s; this.z *= s; return this; }
    dot(v: any) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    distanceTo(v: any) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
    distanceToSquared(v: any) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
    applyMatrix4() { return this; }
  }
  class Quaternion {
    x = 0; y = 0; z = 0; w = 1;
    set(x: number, y: number, z: number, w: number) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
    setFromUnitVectors() { return this; }
    setFromAxisAngle() { return this; }
    setFromEuler() { return this; }
    multiply() { return this; }
  }
  class Euler {
    x = 0; y = 0; z = 0;
    set(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; return this; }
  }
  class Color {
    r = 1; g = 1; b = 1;
    setRGB(r: number, g: number, b: number) { this.r = r; this.g = g; this.b = b; return this; }
    setHex() { return this; }
  }
  class Matrix4 {
    copy() { return this; }
    invert() { return this; }
  }
  class Object3D {
    position = new Vector3();
    rotation = new Euler();
    quaternion = new Quaternion();
    scale = new Vector3(1, 1, 1);
    visible = true;
    children: any[] = [];
    add(...items: any[]) { this.children.push(...items); }
    remove(x: any) { const i = this.children.indexOf(x); if (i >= 0) this.children.splice(i, 1); }
  }
  class Group extends Object3D {}
  class Mesh extends Object3D {
    geometry: any; material: any;
    constructor(g?: any, m?: any) { super(); this.geometry = g; this.material = m; }
  }
  class Material {
    color = new Color();
    constructor(_o?: any) {}
  }
  class PointLight extends Object3D {
    color = new Color();
    intensity = 1;
    constructor(_c?: any, _i?: any, _d?: any) { super(); }
  }
  class SpotLight extends Object3D {
    target = new Object3D();
    constructor(_c?: any, _i?: any, _d?: any) { super(); }
  }
  class BufferGeometry {
    setAttribute() {}
  }
  class BufferAttribute {
    constructor(_a?: any, _s?: any) {}
  }
  class Points extends Object3D {
    geometry: any; material: any;
    constructor(g?: any, m?: any) { super(); this.geometry = g; this.material = m; }
  }
  return {
    Vector3,
    Quaternion,
    Euler,
    Color,
    Matrix4,
    Object3D,
    Group,
    Mesh,
    Points,
    PointLight,
    SpotLight,
    BufferGeometry,
    BufferAttribute,
    CylinderGeometry: class {},
    RingGeometry: class { rotateX() {} },
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    PointsMaterial: Material,
    AdditiveBlending: 2,
    DoubleSide: 2,
  };
}

function loadSandstormSandbox(
  files: string[],
  opts: {
    storage?: ReturnType<typeof createMemoryStorage>;
    extraCtx?: Record<string, unknown>;
  } = {},
) {
  const THREE = makeFakeThree();
  const storage = opts.storage || createMemoryStorage();
  const hudCalls: Record<string, any[]> = {
    killfeed: [],
    onAchievement: [],
    center: [],
    hitmarker: [],
  };
  const statTrakKills: string[] = [];
  const reactiveStages: number[] = [];
  const soundsPlayed: any[] = [];

  const ctxObj: Record<string, any> = {
    console,
    Math,
    Date,
    Set,
    Map,
    JSON,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    performance: { now: () => 1000 },
    THREE,
    localStorage: storage,
    U: 0.0254,
    DEG: Math.PI / 180,
    PHYS: { hullHalf: 0.4064, standH: 1.8288, crouchH: 1.3716, gravity: 20.32 },
    GROUP_MULT: { head: 4, chest: 1, stomach: 1.25, arm: 1, leg: 0.75 },
    MATS: { stone: { fx: 'stone', snd: 'imp_stone', pen: 0.3, dmg: 0.5 } },
    C4Clock: {
      duration: 40,
      active: (m: any) => !!(m && m.bomb && m.bomb.planted && !m.bomb.exploded && !m.bomb.defused),
    },
    clamp: (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v),
    lerp: (a: number, b: number, t: number) => a + (b - a) * t,
    rand: (a = 0, b = 1) => (a + b) * 0.5,
    shuffle: (arr: any[]) => arr,
    pick: (arr: any[]) => arr[0],
    yawOf: (dx: number, dz: number) => Math.atan2(dx, dz),
    wrapAngle: (a: number) => a,
    dirFromAngles: (y: number, p: number, out = new THREE.Vector3()) =>
      out.set(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)),
    emptyNades: () => ({ he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }),
    disposeObj: () => {},
    newCmd: () => ({ f: 0, s: 0, jump: false, duck: false, use: false }),
    Settings: { data: { motionFx: true, fxShake: true, autoOpenBuy: false }, save() {} },
    Sound: {
      has: () => false,
      play: (n: string, o?: any) => soundsPlayed.push({ n, o }),
      playHeadshotHit: () => {},
    },
    Effects: {
      blood() {},
      headshotSpark() {},
      impact() {},
      tracer() {},
      muzzle() {},
      explosion() {},
      smokeBlocks: () => false,
    },
    HUD: {
      killfeed: (f: any) => hudCalls.killfeed.push(f),
      onAchievement: (a: any) => hudCalls.onAchievement.push(a),
      center: (...args: any[]) => hudCalls.center.push(args),
      hitmarker: (...args: any[]) => hudCalls.hitmarker.push(args),
      moneyFlash() {},
      hideDeath() {},
      openBuy() {},
      damageFrom() {},
      damageFromWorld() {},
    },
    Models: {
      thirdPerson: () => ({ group: new THREE.Group() }),
      disposeObject: () => {},
    },
    StatTrak: {
      recordKill: (wid: string) => statTrakKills.push(wid),
    },
    Skins: {
      _reactiveStage: 0,
      setReactiveStage: (s: number) => {
        ctxObj.Skins._reactiveStage = s;
        reactiveStages.push(s);
      },
      forWeapon: () => 'default',
      charmForWeapon: () => 'none',
      wearForWeapon: () => 0.08,
      indexOf: () => 0,
      clearLoadoutOverride() {},
    },
    WEAPONS: {
      ak47: { id: 'ak47', name: 'AK-47', slot: 1, type: 'rifle', damage: 120, rangeMod: 1, armorPen: 0.9, pen: 1, mag: 30, reserve: 90, suppressed: false, killReward: 300 },
      m4a1s: { id: 'm4a1s', name: 'M4A1-S', slot: 1, type: 'rifle', damage: 110, rangeMod: 1, armorPen: 0.9, pen: 1, mag: 20, reserve: 80, suppressed: true, killReward: 300 },
      awp: { id: 'awp', name: 'AWP', slot: 1, type: 'sniper', damage: 180, rangeMod: 1, armorPen: 0.98, pen: 2, mag: 5, reserve: 30, suppressed: false, killReward: 100 },
      usp: { id: 'usp', name: 'USP-S', slot: 2, type: 'pistol', damage: 35, rangeMod: 1, armorPen: 0.5, pen: 0.5, mag: 12, reserve: 24, suppressed: true, killReward: 300 },
      glock: { id: 'glock', name: 'Glock-18', slot: 2, type: 'pistol', damage: 30, rangeMod: 1, armorPen: 0.5, pen: 0.5, mag: 20, reserve: 120, suppressed: false, killReward: 300 },
      he: { id: 'he', name: '高爆手雷', slot: 4, type: 'grenade', damage: 120, armorPen: 0.75, killReward: 300 },
      molotov: { id: 'molotov', name: '燃烧弹', slot: 4, type: 'grenade', damage: 40, armorPen: 0.85, killReward: 300 },
    },
    WeaponInst: class WeaponInst {
      id: string;
      def: any;
      mag: number;
      reserve: number;
      constructor(id: string) {
        this.id = id;
        this.def = ctxObj.WEAPONS[id] || ctxObj.WEAPONS.ak47;
        this.mag = this.def.mag || 30;
        this.reserve = this.def.reserve || 90;
      }
    },
    ...(opts.extraCtx || {}),
  };
  ctxObj.window = ctxObj;
  ctxObj.globalThis = ctxObj;
  const ctx = vm.createContext(ctxObj);

  for (const rel of files) {
    const full = path.join(SANDSTORM_DIR, rel);
    let code = fs.readFileSync(full, 'utf8');
    // Expose top-level lexical declarations onto ctx for direct formal testing
    if (rel === 'js/game.js') {
      code += '\nwindow.Game = Game; window.ModeComp = ModeComp; window.ModeRetake = ModeRetake; window.ModeTDM = ModeTDM;\n';
    }
    if (rel === 'js/net.js') {
      code += '\nwindow.NetHost = NetHost; window.NetClient = NetClient; window.ModeMirror = ModeMirror;\n';
    }
    if (rel === 'js/contracts.js') code += '\nwindow.Contracts = Contracts;\n';
    if (rel === 'js/account.js') code += '\nwindow.SandstormAccount = SandstormAccount;\n';
    if (rel === 'js/killcam-mvp.js') code += '\nwindow.KillcamMVP = KillcamMVP;\n';
    if (rel === 'js/hud.js') code += '\nwindow.HUD = HUD;\n';
    vm.runInContext(code, ctx, { filename: rel });
  }

  return { ctx: ctxObj, THREE, storage, hudCalls, statTrakKills, reactiveStages, soundsPlayed };
}

function makeActor(THREE: any, overrides: Record<string, any> = {}) {
  const pos = new THREE.Vector3(overrides.x || 0, overrides.y || 0, overrides.z || 0);
  const a: any = {
    id: overrides.id ?? 1,
    pid: overrides.pid ?? 0,
    name: overrides.name ?? 'P1',
    team: overrides.team ?? 'CT',
    isPlayer: !!overrides.isPlayer,
    isBot: !!overrides.isBot,
    remote: !!overrides.remote,
    alive: overrides.alive !== undefined ? overrides.alive : true,
    disconnected: false,
    hp: overrides.hp ?? 100,
    armor: overrides.armor ?? 0,
    helmet: !!overrides.helmet,
    money: 800,
    kills: 0,
    deaths: 0,
    assists: 0,
    headshots: 0,
    damageDealt: 0,
    roundKills: 0,
    mvp: 0,
    mvpFlag: false,
    onGround: true,
    scoped: 0,
    adsAmount: 0,
    blind: 0,
    velMod: 1,
    flinch: 0,
    aimPunchP: 0,
    aimPunchY: 0,
    spawnSeq: 1,
    pos,
    renderPos: pos.clone(),
    vel: new THREE.Vector3(),
    yaw: 0,
    pitch: 0,
    cmd: { use: false },
    damageBy: new Map(),
    dmgTo: new Map(),
    dmgFrom: new Map(),
    weaponKills: {},
    events: [],
    inv: {
      primary: null,
      secondary: null,
      knife: { id: 'knife', def: { id: 'knife', name: '战术刀', type: 'knife' } },
      nades: { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 },
      defuser: !!overrides.defuser,
      c4: false,
    },
    eyePos(out?: any) {
      const target = out || new THREE.Vector3();
      return target.set(this.pos.x, this.pos.y + 1.62, this.pos.z);
    },
    forward(out?: any) {
      const target = out || new THREE.Vector3();
      return target.set(Math.sin(this.yaw || 0), 0, Math.cos(this.yaw || 0));
    },
    skinOf() { return 'default'; },
    wearOf() { return 0.08; },
    charmOf() { return 'none'; },
    stripForNewGame() {
      this.inv.primary = null;
      this.inv.secondary = null;
      this.inv.nades = { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 };
      this.inv.defuser = false;
    },
    spawnAt(p: any, y: number) {
      this.pos.copy(p);
      this.yaw = y || 0;
      this.alive = true;
      this.hp = 100;
    },
    switchTo() {},
    sfx() {},
    ...overrides,
  };
  return a;
}

describe('RW2 Finding #02 — R01 Side-Swap History Visibility & Unsuppressed Shot Redaction', () => {
  it('uses record-time team across halftime side-swaps and redacts exact coords of unspotted unsuppressed shots mid-match', () => {
    const { ctx, THREE } = loadSandstormSandbox(['js/replay-timeline.js', 'js/game.js']);
    const RR = ctx.RoundReplay;
    const Game = ctx.Game;

    RR.beginMatch({ matchId: 'm_02', matchGen: 1, mapId: 'dust', modeId: 'comp' });
    const ctPlayer = makeActor(THREE, { id: 1, name: 'LocalP1', team: 'CT', isPlayer: true, x: 0, z: 0 });
    const tEnemy = makeActor(THREE, { id: 2, name: 'EnemyT2', team: 'T', isBot: true, x: 18, z: 18 });

    // Half 1 Round 1: Player 1 is CT, Enemy 2 is T (unspotted by CT!)
    RR.beginRound({ matchGen: 1, round: 1, half: 1, mapId: 'dust', startTime: 0, actors: [ctPlayer, tEnemy] });
    RR.recordSample(
      {
        time: 2.0,
        actors: [
          { ...ctPlayer, spottedBy: { CT: true, T: false } },
          { ...tEnemy, spottedBy: { CT: false, T: true } },
        ],
      },
      { force: true },
    );

    // Formal fireBullet call for Enemy 2 (unspotted!) firing suppressed M4A1-S & unsuppressed AK-47
    let losVisible = false;
    const fakeGame: any = Object.create(Game.prototype);
    fakeGame.client = false;
    fakeGame.time = 3.0;
    fakeGame.matchGen = 1;
    fakeGame.matchId = 'm_02';
    fakeGame.combatSeq = 0;
    fakeGame.mode = { id: 'comp', round: 1, _halftimeDone: false };
    fakeGame.actors = [ctPlayer, tEnemy];
    fakeGame.player = ctPlayer;
    fakeGame.camera = { position: new THREE.Vector3(0, 1.6, 0) };
    fakeGame.opts = {};
    fakeGame.mut = {};
    fakeGame.world = {
      raycast: () => null,
      pointSolid: () => null,
    };
    fakeGame.rayActors = () => null;
    fakeGame.visible = () => losVisible;
    fakeGame.playAt = () => {};
    fakeGame._rh = {};

    const origin = new THREE.Vector3(18, 1.6, 18);
    const dir = new THREE.Vector3(-1, 0, 0);

    // 1) Suppressed shot while unspotted -> MUST be invisible to CT
    fakeGame.fireBullet(tEnemy, origin, dir, ctx.WEAPONS.m4a1s, { pelletIdx: 0 });
    // 2) Unsuppressed shot while unspotted (dist ~25.5m <= 42m audible) -> audible sector ONLY, ZERO exact coords!
    fakeGame.time = 4.0;
    fakeGame.fireBullet(tEnemy, origin, dir, ctx.WEAPONS.ak47, { pelletIdx: 0 });
    // 3) Unsuppressed shot while spotted -> visible with exact coords
    losVisible = true;
    fakeGame.time = 5.0;
    fakeGame.fireBullet(tEnemy, origin, dir, ctx.WEAPONS.ak47, { pelletIdx: 0 });

    // Halftime side-swap! Half 2 Round 9: Player 1 is now T, Enemy 2 is now CT
    ctPlayer.team = 'T';
    tEnemy.team = 'CT';
    RR.beginRound({ matchGen: 1, round: 9, half: 2, mapId: 'dust', startTime: 200, actors: [ctPlayer, tEnemy] });

    // While STILL MID-MATCH (matchOver: false), Player 1 (now T!) selects Half 1 Round 1
    const h1MidMatch = RR.getFrameAt(6.0, {
      viewerId: 1,
      viewerTeam: 'T', // post-halftime current team!
      matchOver: false,
      roundKey: '1|1|1',
    });

    // Must resolve Player 1's RECORDED team in Half 1 ('CT'), NOT post-halftime 'T'!
    expect(h1MidMatch.resolvedViewerTeam).toBe('CT');
    expect(h1MidMatch.visibilityMode).toBe('viewer_fog');
    // Unspotted Enemy 2 (who was T in Half 1) MUST NOT leak in actors or trails!
    expect(h1MidMatch.actors.map((a: any) => a.id)).toEqual(['1']);
    expect(h1MidMatch.trails['2']).toBeUndefined();

    // Events check:
    const shotEvs = h1MidMatch.events.filter((e: any) => e.type === 'shot');
    // Suppressed unspotted shot (t=3.0) MUST be completely hidden
    expect(shotEvs.some((e: any) => e.weaponId === 'm4a1s')).toBe(false);
    // Unsuppressed unspotted shot (t=4.0): present as audibleOnly with redacted exact coords & coarse 45-deg sector
    const audibleShot = shotEvs.find((e: any) => e.t === 4.0);
    expect(audibleShot).toBeTruthy();
    expect(audibleShot.posHidden).toBe(true);
    expect(audibleShot.audibleOnly).toBe(true);
    expect(audibleShot.x).toBeNull();
    expect(audibleShot.y).toBeNull();
    expect(audibleShot.z).toBeNull();
    expect(audibleShot.toX).toBeNull();
    expect(audibleShot.toZ).toBeNull();
    expect(audibleShot.audibleSector).toBe(45); // atan2(18,18)=45deg quantized
    expect(audibleShot.audibleBand).toBe('mid');

    // Spotted shot (t=5.0): exact coords allowed
    const spottedShot = shotEvs.find((e: any) => e.t === 5.0);
    expect(spottedShot).toBeTruthy();
    expect(spottedShot.posHidden).toBe(false);
    expect(spottedShot.x).toBe(18);
    expect(spottedShot.z).toBe(18);

    // Post-match (matchOver: true): full both-team trajectories & exact coords open!
    RR.setMatchOver(true);
    const h1PostMatch = RR.getFrameAt(6.0, { viewerId: 1, viewerTeam: 'T', roundKey: '1|1|1' });
    expect(h1PostMatch.visibilityMode).toBe('full_postmatch');
    expect(h1PostMatch.actors.map((a: any) => a.id).sort()).toEqual(['1', '2']);
    expect(h1PostMatch.trails['2']).toHaveLength(1);
    const postShots = h1PostMatch.events.filter((e: any) => e.type === 'shot');
    expect(postShots).toHaveLength(3);
    expect(postShots.every((e: any) => e.posHidden === false && e.x === 18 && e.z === 18)).toBe(true);
  });
});

describe('RW2 Finding #12 — R01 Non-Host Timeline Events, Round End, Keyframes & Reconnect Sync', () => {
  it('records live client events and syncs viewer-filtered round_end + reconnect history strictly by (matchGen, half, round)', () => {
    const hostEnv = loadSandstormSandbox(['js/replay-timeline.js', 'js/killcam-mvp.js', 'js/game.js', 'js/net.js']);
    const clientEnv = loadSandstormSandbox(['js/replay-timeline.js', 'js/killcam-mvp.js', 'js/game.js', 'js/net.js']);

    const sentPackets: Array<{ to: any; msg: any }> = [];
    const hostPlayer = makeActor(hostEnv.THREE, { id: 1, pid: 10, name: 'HostCT', team: 'CT', isPlayer: true, x: 0, z: 0 });
    const guestActor = makeActor(hostEnv.THREE, { id: 2, pid: 20, name: 'GuestCT', team: 'CT', remote: true, x: 2, z: 1 });
    const enemyT = makeActor(hostEnv.THREE, { id: 3, pid: 30, name: 'HiddenT', team: 'T', isBot: true, x: 35, z: 35 });

    const hostGame: any = {
      matchId: 'm_12',
      matchGen: 7,
      time: 12,
      over: false,
      map: { id: 'dust' },
      opts: { mode: 'comp', map: 'dust' },
      mode: { id: 'comp', round: 1, _halftimeDone: false },
      actors: [hostPlayer, guestActor, enemyT],
      player: hostPlayer,
      matchSummary: null,
      worldSnapshot: () => null,
      getPublicMatchSummary: (s: any) => hostEnv.ctx.Game.prototype.getPublicMatchSummary.call(hostGame, s),
    };

    const hostConn: any = {
      id: 10,
      peers: new Map([[20, {}]]),
      sendTo: (pid: any, msg: any) => { sentPackets.push({ to: pid, msg }); },
    };
    const netHost = new hostEnv.ctx.NetHost(hostConn, 7);
    netHost.g = hostGame;

    // Record Round 1 on Host with unspotted enemy T + kill + c4_plant + round_end
    const hRR = hostEnv.ctx.RoundReplay;
    hRR.beginMatch({ matchId: 'm_12', matchGen: 7, mapId: 'dust', modeId: 'comp' });
    hRR.beginRound({ matchGen: 7, round: 1, half: 1, mapId: 'dust', startTime: 0, actors: hostGame.actors });
    hRR.recordSample(
      {
        t: 1.0,
        actors: [
          { ...hostPlayer, spottedBy: { CT: true, T: false } },
          { ...guestActor, spottedBy: { CT: true, T: false } },
          { ...enemyT, spottedBy: { CT: false, T: true } },
        ],
      },
      { force: true },
    );
    hRR.recordEvent({ eventId: 'nade_1', type: 'nade_throw', t: 2.0, actorId: 3, team: 'T', pos: { x: 35, y: 0, z: 35 }, nadeType: 'flash', visibleToTeams: ['T'] });
    hRR.recordEvent({ eventId: 'c4_plant_1', type: 'c4_plant', t: 4.0, actorId: 3, team: 'T', pos: { x: 34, y: 0, z: 34 }, site: 'A', visibleToTeams: ['CT', 'T'] });
    hRR.recordEvent({ eventId: 'kill_101', type: 'kill', t: 6.0, actorId: 2, actorName: 'GuestCT', team: 'CT', targetId: 3, targetName: 'HiddenT', targetTeam: 'T', pos: { x: 2, y: 0, z: 1 }, toPos: { x: 35, y: 0, z: 35 }, visibleToTeams: ['CT', 'T'] });
    hRR.endRound({ matchGen: 7, round: 1, half: 1, winner: 'CT', reason: 'defuse', mvpId: 2, mvpName: 'GuestCT', score: { CT: 1, T: 0 }, timeSec: 9.0 });

    // Host broadcasts round end replay sync
    netHost.broadcastRoundReplayEnd({ matchGen: 7, round: 1, half: 1 });
    const r1Sync = sentPackets.find((p) => p.to === 20 && p.msg.t === 'replay_sync');
    expect(r1Sync).toBeTruthy();
    // Unspotted enemy T MUST NOT be sent in Round 1 samples or private nade_throw!
    const sentR1 = r1Sync!.msg.payload.rounds[0];
    expect(sentR1.samples[0].actors.map((a: any) => a.id).sort()).toEqual(['1', '2']);
    expect(sentR1.events.some((e: any) => e.type === 'nade_throw' && e.actorId === '3')).toBe(false);
    expect(sentR1.outcome.winner).toBe('CT');

    // Now test live NetClient recording + receiving replay_sync without duplicates
    const cRR = clientEnv.ctx.RoundReplay;
    const cPlayer = makeActor(clientEnv.THREE, { id: 2, pid: 20, name: 'GuestCT', team: 'CT', isPlayer: true, x: 2, z: 1 });
    const cEnemy = makeActor(clientEnv.THREE, { id: 3, pid: 30, name: 'HiddenT', team: 'T', isBot: true, x: 35, z: 35 });
    const clientGame: any = {
      client: true,
      matchGen: 7,
      time: 6.0,
      map: { id: 'dust' },
      opts: { mode: 'comp', map: 'dust' },
      actors: [cPlayer, cEnemy],
      player: cPlayer,
      scene: new clientEnv.THREE.Group(),
      bombModel: () => ({ group: new clientEnv.THREE.Group(), light: null }),
      weaponFired() {},
      fireBullet() {},
      makeRagdoll() {},
      c4Fx() {},
      handleRemotePickupConfirm() {},
      visible: () => false,
    };
    const modeMirror = new clientEnv.ctx.ModeMirror(clientGame, 'comp');
    modeMirror.round = 1;
    clientGame.mode = modeMirror;

    const netClient = new clientEnv.ctx.NetClient({ id: 20, sendTo() {} }, { matchGen: 7 });
    netClient.g = clientGame;
    netClient.me = cPlayer;
    netClient.byId.set(2, cPlayer);
    netClient.byId.set(3, cEnemy);

    cRR.beginMatch({ matchId: 'm_12', matchGen: 7, mapId: 'dust', modeId: 'comp' });
    cRR.beginRound({ matchGen: 7, round: 1, half: 1, mapId: 'dust', startTime: 0, actors: [cPlayer, cEnemy] });

    // Live client events: shot, pickup_ok, c4_plant via syncBomb, kill, c4x
    netClient.event({ t: 'shot', a: 2, w: 'ak47', o: [2, 1.6, 1], d: [1, 0, 0], eid: 55, ht: 3.0 });
    netClient._applySelfEvents([{ t: 'pickup_ok', eventId: 77, wid: 'ak47', name: 'AK-47', swappedFrom: 'usp' }]);
    modeMirror.syncBomb({ p: 1, d: 0, e: 0, f: 0, x: [34, 0, 34], st: 'A', tm: 39, y: 0 });
    netClient.event({ t: 'kill', eventId: 101, v: 3, k: 2, w: 'AK-47', wid: 'ak47', hs: 1, ht: 6.0 });
    netClient.event({ t: 'c4x', p: [34, 0, 34], ht: 8.5 });

    // Apply Host round_end replay_sync on Client
    netClient.onMessage(10, r1Sync!.msg);

    const clientFrame = cRR.getFrameAt(12.0, { viewerId: 2, viewerTeam: 'CT', matchOver: false, roundKey: '7|1|1' });
    const types = clientFrame.events.map((e: any) => e.type);
    expect(types).toContain('shot');
    expect(types).toContain('swap');
    expect(types).toContain('c4_plant');
    expect(types).toContain('kill');
    expect(types).toContain('c4_explode');
    expect(types).toContain('round_end');
    // Dedup check: kill_101 and c4_plant_1 MUST appear exactly once (not duplicated by sync)
    expect(clientFrame.events.filter((e: any) => e.type === 'kill')).toHaveLength(1);
    expect(clientFrame.events.filter((e: any) => e.type === 'c4_plant')).toHaveLength(1);
    expect(clientFrame.outcome.winner).toBe('CT');
    expect(clientFrame.keyframes.length).toBeGreaterThanOrEqual(4);

    // Reconnect client: fresh sandbox receives sendSyncTo -> replay_sync and recovers Round 1 cleanly!
    const reconnEnv = loadSandstormSandbox(['js/replay-timeline.js', 'js/killcam-mvp.js', 'js/game.js', 'js/net.js']);
    const reconnPackets: any[] = [];
    hostConn.sendTo = (pid: any, msg: any) => { if (pid === 20) reconnPackets.push(msg); };
    netHost.sendSyncTo(20, true);
    const reconnReplay = reconnPackets.find((m) => m.t === 'replay_sync');
    expect(reconnReplay).toBeTruthy();

    const reconnClient = new reconnEnv.ctx.NetClient({ id: 20, sendTo() {} }, { matchGen: 7 });
    reconnClient.g = { matchGen: 7, mode: { round: 1 } };
    reconnClient.onMessage(10, reconnReplay);
    expect(reconnEnv.ctx.RoundReplay.listRounds()).toHaveLength(1);
    const rf = reconnEnv.ctx.RoundReplay.getFrameAt(10.0, { viewerId: 2, viewerTeam: 'CT', matchOver: false, roundKey: '7|1|1' });
    expect(rf.outcome.winner).toBe('CT');
    expect(rf.actors.map((a: any) => a.id).sort()).toEqual(['1', '2']);
    expect(rf.keyframes.length).toBeGreaterThanOrEqual(3);
  });
});

describe('RW2 Finding #10 — T01/R05 Bi-Directional Training <-> Formal Growth Isolation', () => {
  it('blocks StatTrak, Contracts, Achievements & GuestDelta during active Retake training', () => {
    const { ctx, THREE, statTrakKills } = loadSandstormSandbox([
      'js/training-retake.js',
      'js/contracts.js',
      'js/achievements-v9.js',
      'js/killcam-mvp.js',
      'js/replay-timeline.js',
      'js/game.js',
    ]);
    ctx.RetakeEditor.resetForTests();
    ctx.RetakeEditor.setActive(true, { site: 'B', playerSide: 'CT', scenario: '1v2', timeLeftSec: 25 });

    const me = makeActor(THREE, { id: 1, name: 'TrainCT', team: 'CT', isPlayer: true });
    const bot = makeActor(THREE, { id: 2, name: 'TrainT', team: 'T', isBot: true, hp: 20 });

    const trainGame: any = Object.create(ctx.Game.prototype);
    trainGame.client = false;
    trainGame.net = null;
    trainGame.time = 5.0;
    trainGame.matchId = 'train_m1';
    trainGame.matchGen = 1;
    trainGame.combatSeq = 0;
    trainGame.isTestFire = false;
    trainGame.spectatorOnly = false;
    trainGame.over = false;
    trainGame.map = { id: 'dust' };
    trainGame.opts = { mode: 'retake', map: 'dust' };
    trainGame.mode = { id: 'retake', round: 1, score: { CT: 1, T: 0 }, infiniteMoney: true, phase: 'live', onKill() {} };
    trainGame.actors = [me, bot];
    trainGame.player = me;
    trainGame.scene = new THREE.Group();
    trainGame.isEnemy = (a: any, b: any) => a && b && a.team !== b.team;
    trainGame.playAt = () => {};
    trainGame.makeRagdoll = () => {};
    trainGame.emit = () => {};
    trainGame._inferSite = () => 'B';
    trainGame._triggerHostMapVote = () => {};

    const contractsBefore = ctx.Contracts.getSummary();
    const achBefore = ctx.AchievementsV9.getCareerCollection();

    // Formal applyDamage (HE) + kill + recordCareerLocal + archiveMatch inside Retake training
    trainGame.applyDamage(bot, me, 80, 'head', ctx.WEAPONS.he, new THREE.Vector3(0, 0, 1), bot.pos, false, false, { lastRound: true });
    trainGame.recordCareerLocal('CT');
    trainGame.archiveMatch('CT');

    expect(statTrakKills).toHaveLength(0);
    const contractsAfter = ctx.Contracts.getSummary();
    expect(contractsAfter.lifetime.kills || 0).toBe(contractsBefore.lifetime.kills || 0);
    expect(contractsAfter.lifetime.heDamageTotal || 0).toBe(contractsBefore.lifetime.heDamageTotal || 0);
    expect(contractsAfter.lifetime.wins || 0).toBe(contractsBefore.lifetime.wins || 0);
    const achAfter = ctx.AchievementsV9.getCareerCollection();
    expect(achAfter.counts.last_bullet || 0).toBe(achBefore.counts.last_bullet || 0);
    expect(achAfter.dogtagCounts.headshot || 0).toBe(achBefore.dogtagCounts.headshot || 0);
    expect(ctx.localStorage.getItem('sandstorm_career_v1')).toBeNull();
  });

  it('saving Retake config + page refresh NEVER blocks formal guest Comp match delta recording', () => {
    const sharedStorage = createMemoryStorage();
    // Session 1: user enables & saves Retake config to localStorage
    const s1 = loadSandstormSandbox(['js/training-retake.js'], { storage: sharedStorage });
    s1.ctx.RetakeEditor.setActive(true, { site: 'B', scenario: '1v3', timeLeftSec: 22 });
    expect(s1.ctx.RetakeEditor.isActive()).toBe(true);

    // Session 2 (page reload): fresh VM reading the same localStorage!
    const s2 = loadSandstormSandbox(['js/training-retake.js', 'js/account.js', 'js/game.js'], { storage: sharedStorage });
    // Cold reload MUST NOT auto-activate training mode!
    expect(s2.ctx.RetakeEditor.isActive()).toBe(false);
    expect(s2.ctx.RetakeEditor.shouldExcludeFromFormalStats()).toBe(false);
    expect(s2.ctx.RetakeEditor.shouldExcludeFromFormalStats({ mode: { id: 'comp' } })).toBe(false);

    // Play & finish a normal guest Comp match -> guestDelta MUST be recorded cleanly!
    const me = makeActor(s2.THREE, { id: 1, name: 'GuestComp', team: 'CT', isPlayer: true, kills: 5, deaths: 2, headshots: 3, damageDealt: 540, weaponKills: { ak47: 5 } });
    const bot = makeActor(s2.THREE, { id: 2, name: 'BotT', team: 'T', isBot: true, kills: 2, deaths: 5, damageDealt: 200 });
    const compGame: any = Object.create(s2.ctx.Game.prototype);
    compGame.client = false;
    compGame.net = null;
    compGame.isTestFire = false;
    compGame.spectatorOnly = false;
    compGame.map = { id: 'dust' };
    compGame.opts = { mode: 'comp', map: 'dust' };
    compGame.mode = { id: 'comp', score: { CT: 9, T: 4 } };
    compGame.actors = [me, bot];
    compGame.player = me;

    compGame.recordCareerLocal('CT');
    const delta = s2.ctx.SandstormAccount.getGuestDelta();
    expect(delta).toBeTruthy();
    expect(delta.matches).toBe(1);
    expect(delta.wins).toBe(1);
    expect(delta.kills).toBe(5);
    expect(delta.headshots).toBe(3);
    expect(delta.weapons.ak47).toBe(5);
  });
});

describe('RW2 Finding #27 — T01 Retake Overtime Delta & Freeze Banner', () => {
  it('captures preDetonateDefuseProgress on real reason="bomb" across kit/no-kit/CT/T and applies chosen site+time before freeze banner', () => {
    const { ctx, THREE, hudCalls } = loadSandstormSandbox([
      'js/training-retake.js',
      'js/replay-timeline.js',
      'js/achievements-v9.js',
      'js/killcam-mvp.js',
      'js/game.js',
    ]);
    ctx.RetakeEditor.resetForTests();
    ctx.RetakeEditor.setActive(true, {
      mapId: 'dust',
      site: 'B',
      playerSide: 'CT',
      scenario: '1v3',
      timeLeftSec: 22,
      hasDefuseKit: true,
      seed: 123456,
    });

    const map = {
      id: 'dust',
      sites: {
        A: { center: new THREE.Vector3(15, 0, -14), min: [8, -20], max: [20, -8] },
        B: { center: new THREE.Vector3(-18, 0, 12), min: [-24, 6], max: [-12, 18] },
      },
      spawns: { CT: [new THREE.Vector3(0, 0, -30)], T: [new THREE.Vector3(0, 0, 30)] },
      holds: { A: [{ pos: new THREE.Vector3(14, 0, -12) }], B: [{ pos: new THREE.Vector3(-16, 0, 10) }] },
      points: { ct_to_a: new THREE.Vector3(5, 0, -15), b_doors: new THREE.Vector3(-10, 0, 2) },
    };
    const ctPlayer = makeActor(THREE, { id: 1, name: 'CT1', team: 'CT', isPlayer: true, defuser: true });
    const bots = [2, 3, 4].map((id) => makeActor(THREE, { id, name: 'Bot' + id, team: 'T', isBot: true, brain: { reset() {} } }));

    const banners: any[] = [];
    const g: any = {
      client: false,
      time: 10,
      matchId: 'retake_27',
      matchGen: 1,
      combatSeq: 0,
      map,
      opts: { mode: 'retake', map: 'dust', roundsToWin: 9 },
      mut: {},
      actors: [ctPlayer, ...bots],
      player: ctPlayer,
      world: { overlapHull: () => false, surfaceTop: () => 0, clear: () => true },
      nav: { heightAt: () => 0 },
      scene: new THREE.Group(),
      bombModel: () => ({ group: new THREE.Group(), light: null }),
      clearRoundFx() {},
      resetBlackboard() {},
      applyMutatorLoadout() {},
      resetModel() {},
      canDefuseAt: (a: any) => a === ctPlayer,
      playAt() {},
      c4Fx() {},
      sound2d() {},
      applyDamage() {},
      center: (fn: any) => {
        const res = typeof fn === 'function' ? fn(ctPlayer) : fn;
        banners.push(res);
      },
    };

    const mode = new ctx.ModeRetake(g);
    g.mode = mode;
    mode.startRound();

    // Freeze banner MUST reflect chosen Retake config (site B, timer 22s) — NOT random site or 40s!
    expect(mode.tSite).toBe('B');
    expect(Math.round(mode.bomb.timer)).toBe(22);
    expect(banners.length).toBeGreaterThan(0);
    const freezeBanner = banners[banners.length - 1];
    expect(String(freezeBanner[0])).toContain('B点');
    expect(String(freezeBanner[3])).toContain('B 包点');
    expect(String(freezeBanner[3])).toContain('22 秒');

    // Case 1: CT with kit (5s required) defuses to 4.0s when bomb explodes (reason === 'bomb') -> overtime ~1.0s
    mode.phase = 'live';
    mode.bomb.timer = 0.05;
    mode.bomb.defuser = ctPlayer;
    mode.bomb.defuseT = 3.95;
    ctPlayer.cmd.use = true;
    ctPlayer.inv.defuser = true;
    mode.tick(0.05);

    expect(mode.bomb.exploded).toBe(true);
    expect(mode.bomb.preDetonateDefuseProgress).toBeCloseTo(4.0, 5);
    expect(g.lastRetakeOutcome).toBeTruthy();
    expect(g.lastRetakeOutcome.reason).toBe('bomb');
    expect(g.lastRetakeOutcome.status).toBe('overtime_explode');
    expect(g.lastRetakeOutcome.overtimeSec).toBeCloseTo(1.0, 4);
    expect(g.lastRetakeOutcome.marginSec).toBeCloseTo(-1.0, 4);
    expect(g.lastRetakeOutcome.site).toBe('B');

    // Case 2: No defuse kit (10s required), defused 7.5s -> overtime ~2.5s
    const noKit = ctx.RetakeEditor.evaluateRoundOutcome({
      won: false,
      reason: 'bomb',
      bombTimeLeftSec: 0,
      defuseProgressSec: 7.5,
      hasDefuseKit: false,
      site: 'B',
    });
    expect(noKit.status).toBe('overtime_explode');
    expect(noKit.overtimeSec).toBeCloseTo(2.5, 4);

    // Case 3: T-side defending bomb (won: true, reason: 'bomb') while CT with kit reached 3.8s -> overtime ~1.2s
    const tWin = ctx.RetakeEditor.evaluateRoundOutcome({
      won: true,
      reason: 'bomb',
      bombTimeLeftSec: 0,
      defuseProgressSec: 3.8,
      hasDefuseKit: true,
      site: 'A',
    });
    expect(tWin.won).toBe(true);
    expect(tWin.status).toBe('overtime_explode');
    expect(tWin.overtimeSec).toBeCloseTo(1.2, 4);
    expect(tWin.detail).toContain('守包引爆');
    void hudCalls;
  });
});

describe('RW2 Finding #13 — Non-Host New Achievements, Dogtags & Reactive Camo Sync', () => {
  it('unicasts all 6 new achievements + dogtags + reactive stage to earning guest only, dedupes eid, resets at round end, and blocks spectators', () => {
    const hostEnv = loadSandstormSandbox([
      'js/achievements-v9.js',
      'js/replay-timeline.js',
      'js/killcam-mvp.js',
      'js/cosmetics-v9.js',
      'js/game.js',
      'js/net.js',
    ]);
    const guestEnv = loadSandstormSandbox([
      'js/achievements-v9.js',
      'js/replay-timeline.js',
      'js/killcam-mvp.js',
      'js/cosmetics-v9.js',
      'js/game.js',
      'js/net.js',
    ]);
    const specEnv = loadSandstormSandbox([
      'js/achievements-v9.js',
      'js/replay-timeline.js',
      'js/killcam-mvp.js',
      'js/cosmetics-v9.js',
      'js/game.js',
      'js/net.js',
    ]);

    const hostP = makeActor(hostEnv.THREE, { id: 1, pid: 10, name: 'HostCT', team: 'CT', isPlayer: true, alive: false });
    const guestP = makeActor(hostEnv.THREE, { id: 2, pid: 20, name: 'GuestCT', team: 'CT', remote: true, alive: true });
    const t1 = makeActor(hostEnv.THREE, { id: 3, name: 'T1', team: 'T', isBot: true, alive: true });
    const t2 = makeActor(hostEnv.THREE, { id: 4, name: 'T2', team: 'T', isBot: true, alive: true });
    const t3 = makeActor(hostEnv.THREE, { id: 5, name: 'T3', team: 'T', isBot: true, alive: true });

    const unicastLog: Array<{ pid: number; msg: any }> = [];
    const broadcastLog: any[] = [];

    const hostGame: any = Object.create(hostEnv.ctx.Game.prototype);
    hostGame.client = false;
    hostGame.time = 15.0;
    hostGame.matchId = 'm_13';
    hostGame.matchGen = 1;
    hostGame.combatSeq = 0;
    hostGame.isTestFire = false;
    hostGame.spectatorOnly = false;
    hostGame.over = false;
    hostGame.map = { id: 'dust' };
    hostGame.opts = { mode: 'comp', map: 'dust' };
    hostGame.actors = [hostP, guestP, t1, t2, t3];
    hostGame.player = hostP;
    hostGame.isEnemy = (a: any, b: any) => a && b && a.team !== b.team;
    hostGame.playAt = () => {};
    hostGame.makeRagdoll = () => {};
    hostGame.sound2d = () => {};
    hostGame.center = () => {};
    hostGame._inferSite = () => 'A';
    hostGame.net = {
      host: true,
      tell: (actor: any, msg: any) => unicastLog.push({ pid: actor.pid, msg }),
      broadcastRoundReplayEnd: () => {},
    };
    hostGame.emit = (ev: any) => broadcastLog.push(ev);

    const mode = new hostEnv.ctx.ModeComp(hostGame);
    mode.round = 1;
    mode.phase = 'live';
    hostGame.mode = mode;

    // Guest client & Spectator client setup
    const guestClient = new guestEnv.ctx.NetClient({ id: 20, sendTo() {} }, { matchGen: 1 });
    guestClient.me = { id: 2, team: 'CT' };
    guestClient.isSpectator = false;
    guestClient.g = { matchId: 'm_13', matchGen: 1, spectatorOnly: false, isTestFire: false, mode: { id: 'comp', round: 1 }, actors: [] };

    const specClient = new specEnv.ctx.NetClient({ id: 99, sendTo() {} }, { matchGen: 1 });
    specClient.me = null;
    specClient.isSpectator = true;
    specClient.g = { matchId: 'm_13', matchGen: 1, spectatorOnly: true, isTestFire: false, mode: { id: 'comp', round: 1 }, actors: [] };

    // Begin Round 1: GuestCT is alone (1v3 clutch start!) & freeze ended at t=10
    hostEnv.ctx.AchievementsV9.beginMatch({ matchId: 'm_13', matchGen: 1, modeId: 'comp' });
    hostEnv.ctx.AchievementsV9.beginRound({ matchId: 'm_13', round: 1, half: 1, modeId: 'comp', actors: hostGame.actors });
    hostEnv.ctx.AchievementsV9.onFreezeEnd(10.0);

    // GuestCT gets 3 shots, 3 headshot kills (t=15 -> lightning_first_blood, 3/3 -> deadeye_triple, 3 HS -> art_of_death!)
    for (let i = 0; i < 3; i++) {
      const victim = [t1, t2, t3][i];
      hostEnv.ctx.AchievementsV9.onShot(guestP.id, { hit: true, hs: true, eventId: 100 + i });
      hostGame.kill(victim, guestP, hostEnv.ctx.WEAPONS.ak47, true, null, true, 'head', false, { wall: true });
    }
    // Round ends -> GuestCT wins 1v3 clutch -> one_vs_three + clutch_win + reactive_stage reset!
    mode.endRound('CT', 'elim');

    // Round 2: GuestCT dies then gets an HE kill -> afterlife_util!
    const t4 = makeActor(hostEnv.THREE, { id: 6, name: 'T4', team: 'T', isBot: true, alive: true });
    hostGame.actors = [hostP, guestP, t4];
    mode.round = 2;
    mode.phase = 'live';
    hostEnv.ctx.AchievementsV9.beginRound({ matchId: 'm_13', round: 2, half: 1, modeId: 'comp', actors: hostGame.actors });
    guestP.alive = false;
    hostGame.kill(t4, guestP, hostEnv.ctx.WEAPONS.he, false, null, false, 'chest', false, {});

    // Host MUST NOT have persisted Guest's achievements into Host's career!
    const hostCol = hostEnv.ctx.AchievementsV9.getCareerCollection();
    expect(hostCol.counts.lightning_first_blood || 0).toBe(0);
    expect(hostCol.counts.deadeye_triple || 0).toBe(0);
    expect(hostCol.counts.art_of_death || 0).toBe(0);
    expect(hostCol.counts.one_vs_three || 0).toBe(0);
    expect(hostCol.counts.clutch_win || 0).toBe(0);
    expect(hostCol.counts.afterlife_util || 0).toBe(0);

    // Every ach_v9 unicast MUST target pid 20 (GuestCT) ONLY!
    const achPackets = unicastLog.filter((u) => u.msg.t === 'ach_v9');
    expect(achPackets.length).toBeGreaterThanOrEqual(5);
    expect(achPackets.every((u) => u.pid === 20)).toBe(true);

    // Deliver unicasts to Guest (twice to verify strict eid dedup!) AND attempt delivery to Spectator
    for (const u of achPackets) {
      guestClient.onMessage(10, u.msg);
      guestClient.onMessage(10, u.msg); // duplicate packet MUST NOT double-count!
      specClient.onMessage(10, u.msg); // spectator MUST ignore!
    }

    const guestCol = guestEnv.ctx.AchievementsV9.getCareerCollection();
    expect(guestCol.counts.lightning_first_blood).toBe(1);
    expect(guestCol.counts.deadeye_triple).toBe(1);
    expect(guestCol.counts.art_of_death).toBe(1);
    expect(guestCol.counts.one_vs_three).toBe(1);
    expect(guestCol.counts.clutch_win).toBe(1);
    expect(guestCol.counts.afterlife_util).toBe(1);
    expect(guestCol.dogtagCounts.headshot).toBe(3);
    expect(guestCol.dogtagCounts.wallbang).toBe(3);

    // Reactive camo progressed to stage 3 during Round 1 kills and reset to 0 on round end
    expect(guestEnv.reactiveStages).toContain(1);
    expect(guestEnv.reactiveStages).toContain(2);
    expect(guestEnv.reactiveStages).toContain(3);
    const resetEv = broadcastLog.find((e) => e.t === 'reactive_stage' && e.reset === 1);
    expect(resetEv).toBeTruthy();
    guestClient.event(resetEv);
    expect(guestEnv.ctx.Skins._reactiveStage).toBe(0);

    // Spectator got ZERO achievements, ZERO dogtags, ZERO reactive stage changes!
    const specCol = specEnv.ctx.AchievementsV9.getCareerCollection();
    expect(specCol.unlockedCount).toBe(0);
    expect(specCol.dogtagCounts.headshot || 0).toBe(0);
    expect(specEnv.reactiveStages).toHaveLength(0);
  });
});

describe('RW2 Finding #29 — R04 Formal Fire-Before-Kill Order & Continuous TDM Rematch Dedup', () => {
  it('evaluates 3/3 and 3/4 deadeye_triple cleanly via formal fireBullet->applyDamage->kill and rejects 3/5', () => {
    const runSequence = (missesBefore: number) => {
      const { ctx, THREE } = loadSandstormSandbox([
        'js/achievements-v9.js',
        'js/replay-timeline.js',
        'js/killcam-mvp.js',
        'js/game.js',
      ]);
      const me = makeActor(THREE, { id: 1, name: 'Shooter', team: 'CT', isPlayer: true, x: 0, z: 0 });
      const enemies = [2, 3, 4].map((id) => makeActor(THREE, { id, name: 'E' + id, team: 'T', isBot: true, hp: 100, x: 10, z: 0 }));

      let currentTarget: any = null;
      const g: any = Object.create(ctx.Game.prototype);
      g.client = false;
      g.net = null;
      g.time = 20;
      g.matchId = 'm_29_' + missesBefore;
      g.matchGen = 1;
      g.combatSeq = 0;
      g.isTestFire = false;
      g.spectatorOnly = false;
      g.over = false;
      g.map = { id: 'dust' };
      g.opts = { mode: 'comp', map: 'dust' };
      g.mut = {};
      g.mode = { id: 'comp', round: 1, infiniteMoney: true, phase: 'live', onKill() {} };
      g.actors = [me, ...enemies];
      g.player = me;
      g.camera = { position: new THREE.Vector3(0, 1.6, 0) };
      g.world = { raycast: () => null, pointSolid: () => null };
      g._rh = {};
      g.isEnemy = (a: any, b: any) => a && b && a.team !== b.team;
      g.playAt = () => {};
      g.makeRagdoll = () => {};
      g.emit = () => {};
      g._inferSite = () => 'A';
      g.visible = () => true;
      g.rayActors = () => (currentTarget ? { actor: currentTarget, t: 10, group: 'head' } : null);

      ctx.AchievementsV9.beginMatch({ matchId: g.matchId, matchGen: 1, modeId: 'comp' });
      ctx.AchievementsV9.beginRound({ matchId: g.matchId, round: 1, half: 1, modeId: 'comp', actors: g.actors });

      const origin = new THREE.Vector3(0, 1.6, 0);
      const dir = new THREE.Vector3(1, 0, 0);

      for (let m = 0; m < missesBefore; m++) {
        currentTarget = null;
        g.fireBullet(me, origin, dir, ctx.WEAPONS.awp, { pelletIdx: 0 });
      }
      for (const e of enemies) {
        currentTarget = e;
        g.fireBullet(me, origin, dir, ctx.WEAPONS.awp, { pelletIdx: 0 });
      }
      return ctx.AchievementsV9.getCareerCollection().counts.deadeye_triple || 0;
    };

    expect(runSequence(0)).toBe(1); // 3/3 = 100% -> PASS (exact count 1)
    expect(runSequence(1)).toBe(1); // 3/4 = 75%  -> PASS (exact count 1)
    expect(runSequence(2)).toBe(0); // 3/5 = 60%  -> FAIL (< 75%)
  });

  it('resets AchievementsV9 match-scoped dedup cleanly across continuous TDM rematches', () => {
    const { ctx, THREE } = loadSandstormSandbox([
      'js/achievements-v9.js',
      'js/replay-timeline.js',
      'js/killcam-mvp.js',
      'js/game.js',
    ]);

    const runTdmMatch = (matchGen: number) => {
      const me = makeActor(THREE, { id: 1, name: 'TDMP', team: 'CT', isPlayer: true });
      const bots = [2, 3, 4].map((id) => makeActor(THREE, { id, name: 'B' + id, team: 'T', isBot: true, hp: 100 }));
      let currentTarget: any = null;
      const g: any = Object.create(ctx.Game.prototype);
      g.client = false;
      g.net = null;
      g.time = 5;
      g.matchGen = matchGen;
      g.matchId = 'tdm_' + matchGen;
      g.combatSeq = 0; // resets to 0 on every rematch just like real new Game()!
      g.isTestFire = false;
      g.spectatorOnly = false;
      g.over = false;
      g.map = { id: 'dust', spawns: { CT: [new THREE.Vector3(0, 0, 0)], T: [new THREE.Vector3(10, 0, 0)] } };
      g.opts = { mode: 'tdm', map: 'dust', size: 2 };
      g.mut = {};
      g.actors = [me, ...bots];
      g.player = me;
      g.scene = new THREE.Group();
      g.drops = [];
      g.camera = { position: new THREE.Vector3(0, 1.6, 0) };
      g.world = { raycast: () => null, pointSolid: () => null };
      g._rh = {};
      g.isEnemy = (a: any, b: any) => a && b && a.team !== b.team;
      g.getTeamSize = () => 1;
      g.humans = () => 1;
      g.applyMutatorLoadout = () => {};
      g.center = () => {};
      g.sound2d = () => {};
      g.playAt = () => {};
      g.makeRagdoll = () => {};
      g.emit = () => {};
      g._inferSite = () => 'A';
      g.visible = () => true;
      g.rayActors = () => (currentTarget ? { actor: currentTarget, t: 10, group: 'head' } : null);

      ctx.AchievementsV9.beginMatch({ matchId: g.matchId, matchGen, modeId: 'tdm' });
      const tdm = new ctx.ModeTDM(g);
      g.mode = tdm;
      tdm.setup();

      for (const b of bots) {
        currentTarget = b;
        g.fireBullet(me, new THREE.Vector3(0, 1.6, 0), new THREE.Vector3(1, 0, 0), ctx.WEAPONS.awp, { pelletIdx: 0 });
      }
    };

    runTdmMatch(1);
    expect(ctx.AchievementsV9.getCareerCollection().counts.deadeye_triple).toBe(1);
    expect(ctx.AchievementsV9.getCareerCollection().counts.art_of_death).toBe(1);

    // Rematch with fresh matchGen=2 and combatSeq resetting back to 0!
    runTdmMatch(2);
    expect(ctx.AchievementsV9.getCareerCollection().counts.deadeye_triple).toBe(2);
    expect(ctx.AchievementsV9.getCareerCollection().counts.art_of_death).toBe(2);
  });
});

describe('RW2 Finding #14 — R06 Per-Player Personal Summary Isolation & Server XP Formula Parity', () => {
  it('matches src/shared/sandstorm-ranks.ts computeMatchXp identically across online/solo/win/loss/MVP/caps', () => {
    const { ctx } = loadSandstormSandbox(['js/killcam-mvp.js', 'js/game.js']);
    const cases: Array<['online' | 'solo', boolean, { kills: number; headshots: number; assists: number }, boolean]> = [
      ['online', false, { kills: 0, headshots: 0, assists: 0 }, false], // 90
      ['solo', false, { kills: 0, headshots: 0, assists: 0 }, false],   // 50
      ['online', true, { kills: 0, headshots: 0, assists: 0 }, false],  // 150
      ['solo', true, { kills: 0, headshots: 0, assists: 0 }, false],    // 70
      ['online', true, { kills: 15, headshots: 7, assists: 4 }, true],
      ['solo', true, { kills: 15, headshots: 7, assists: 4 }, true],
      ['online', false, { kills: 65, headshots: 70, assists: 45 }, true], // cap check
    ];

    expect(ctx.KillcamMVP.computeMatchXp('online', false, { kills: 0, headshots: 0, assists: 0 }, false)).toBe(90);
    expect(ctx.KillcamMVP.computeMatchXp('solo', false, { kills: 0, headshots: 0, assists: 0 }, false)).toBe(50);

    for (const [source, won, stats, isMvp] of cases) {
      const expected = serverComputeMatchXp(source, won, stats, isMvp);
      expect(ctx.KillcamMVP.computeMatchXp(source, won, stats, isMvp)).toBe(expected);
      expect(ctx.Game.prototype.computePersonalMatchXp(source, won, stats, isMvp)).toBe(expected);
    }
  });

  it('never leaks Host personal XP/unlocks in broadcast match_summary across both packet orders, reconnect & spectators', () => {
    const hostEnv = loadSandstormSandbox(['js/replay-timeline.js', 'js/achievements-v9.js', 'js/killcam-mvp.js', 'js/game.js', 'js/net.js']);
    const hostA = makeActor(hostEnv.THREE, { id: 1, pid: 10, name: 'HostMVP', team: 'T', isPlayer: true, kills: 18, headshots: 9, assists: 3, damageDealt: 1900 });
    const guestA = makeActor(hostEnv.THREE, { id: 2, pid: 20, name: 'GuestZero', team: 'CT', remote: true, kills: 0, headshots: 0, assists: 0, deaths: 8, damageDealt: 0 });

    // Host unlocks a new achievement this match!
    hostEnv.ctx.AchievementsV9.beginMatch({ matchId: 'm_14', matchGen: 3, modeId: 'comp' });
    hostEnv.ctx.AchievementsV9.beginRound({ matchId: 'm_14', round: 1, half: 1, modeId: 'comp', actors: [hostA, guestA] });
    hostEnv.ctx.AchievementsV9.onFreezeEnd(0);
    hostEnv.ctx.AchievementsV9.onKill({
      matchId: 'm_14', round: 1, eventId: 1, modeId: 'comp',
      killer: hostA, killerId: 1, killerTeam: 'T', isLocalPlayer: true,
      victim: guestA, victimId: 2, victimTeam: 'CT', isEnemy: true,
      weaponId: 'ak47', timeSec: 5, actors: [hostA, guestA],
    });
    expect(hostEnv.ctx.AchievementsV9.getNewlyUnlockedThisMatch().length).toBeGreaterThan(0);

    const hostSent: Array<{ to: any; msg: any }> = [];
    const hostConn: any = { id: 10, peers: new Map([[20, {}], [99, {}]]), sendTo: (to: any, msg: any) => { hostSent.push({ to, msg }); } };
    const hostGame: any = Object.create(hostEnv.ctx.Game.prototype);
    hostGame.client = false;
    hostGame.matchId = 'm_14';
    hostGame.matchGen = 3;
    hostGame.over = true;
    hostGame.spectatorOnly = false;
    hostGame.isTestFire = false;
    hostGame.map = { id: 'dust' };
    hostGame.opts = { mode: 'comp', map: 'dust' };
    hostGame.mode = { id: 'comp', score: { CT: 2, T: 9 } };
    hostGame.actors = [hostA, guestA];
    hostGame.player = hostA;
    hostGame.drops = [];
    hostGame.fires = [];
    hostGame.smokes = [];
    hostGame.pings = [];
    hostGame._personalXpBase = null;
    hostGame._publicMatchSummary = null;
    hostGame._triggerHostMapVote = () => {};
    hostGame._syncUtilityStats = () => {};
    const netHost = new hostEnv.ctx.NetHost(hostConn, 3);
    netHost.g = hostGame;
    hostGame.net = netHost;

    // Host builds its own summary (includes Host's own XP & unlock) and broadcasts PUBLIC summary!
    const hostSummary = hostGame.buildMatchSummary('T');
    expect(hostSummary.xpGain).toBe(serverComputeMatchXp('online', true, { kills: 18, headshots: 9, assists: 3 }, true));
    expect(hostSummary.unlocks.length).toBeGreaterThan(0);

    netHost.broadcastMatchSummary(hostSummary);
    const wireMsg = hostSent.find((x) => x.to === '*' && x.msg.t === 'match_summary')!.msg;
    expect(wireMsg.summary.xpGain).toBeUndefined();
    expect(wireMsg.summary.levelBefore).toBeUndefined();
    expect(wireMsg.summary.levelAfter).toBeUndefined();
    expect(wireMsg.summary.unlocks).toBeUndefined();
    expect(wireMsg.summary.mvp.isPlayer).toBeUndefined();

    const makeClientEnv = (isSpec: boolean) => {
      const env = loadSandstormSandbox(['js/replay-timeline.js', 'js/achievements-v9.js', 'js/killcam-mvp.js', 'js/game.js', 'js/net.js']);
      const localP = makeActor(env.THREE, { id: isSpec ? 99 : 2, pid: isSpec ? 99 : 20, name: isSpec ? 'Spec' : 'GuestZero', team: 'CT', isPlayer: !isSpec, kills: 0, assists: 0, headshots: 0 });
      const cg: any = Object.create(env.ctx.Game.prototype);
      cg.client = true;
      cg.matchId = 'm_14';
      cg.matchGen = 3;
      cg.over = false;
      cg.spectatorOnly = isSpec;
      cg.isTestFire = false;
      cg.map = { id: 'dust' };
      cg.opts = { mode: 'comp', map: 'dust' };
      cg.mode = { id: 'comp', round: 11, score: { CT: 2, T: 9 } };
      cg.actors = [localP];
      cg.player = localP;
      cg.scene = new env.THREE.Group();
      cg.vm = { setTeam() {} };
      cg.resetModel = () => {};
      cg.recordCareerLocal = () => {};
      cg._personalXpBase = null;
      cg._publicMatchSummary = null;
      const nc = new env.ctx.NetClient({ id: isSpec ? 99 : 20, sendTo() {} }, { matchGen: 3, spectator: isSpec });
      nc.g = cg;
      nc.me = isSpec ? null : localP;
      nc.isSpectator = isSpec;
      cg.net = nc;
      return { env, cg, nc };
    };

    // Order A: match_summary arrives BEFORE final snapshot (g.over flips true later!)
    const guestOrderA = makeClientEnv(false);
    guestOrderA.nc.onMessage(10, wireMsg);
    expect(guestOrderA.cg.matchSummary.xpGain).toBe(90); // online 0-contrib loss!
    expect(guestOrderA.cg.matchSummary.unlocks).toEqual([]); // NEVER Host's unlocks!
    guestOrderA.nc.applySelf({ m: { ov: 1, ph: 'over', sc: [2, 9], rd: 11 }, A: [] });
    expect(guestOrderA.cg.matchSummary.xpGain).toBe(90);
    expect(guestOrderA.cg.matchSummary.unlocks).toEqual([]);

    // Order B: final snapshot arrives BEFORE match_summary!
    const guestOrderB = makeClientEnv(false);
    guestOrderB.nc.applySelf({ m: { ov: 1, ph: 'over', sc: [2, 9], rd: 11 }, A: [] });
    guestOrderB.nc.onMessage(10, wireMsg);
    expect(guestOrderB.cg.matchSummary.xpGain).toBe(90);
    expect(guestOrderB.cg.matchSummary.unlocks).toEqual([]);

    // Reconnect (sendSyncTo) MUST also send sanitized public summary!
    const reconnSent: any[] = [];
    hostConn.sendTo = (pid: any, msg: any) => { if (pid === 20) reconnSent.push(msg); };
    netHost.sendSyncTo(20, true);
    const reconnSummaryMsg = reconnSent.find((m) => m.t === 'match_summary');
    expect(reconnSummaryMsg).toBeTruthy();
    expect(reconnSummaryMsg.summary.xpGain).toBeUndefined();
    expect(reconnSummaryMsg.summary.unlocks).toBeUndefined();

    // Spectator: ALWAYS 0 XP, null levelBefore/levelAfter, [] unlocks (NEVER Host's!)
    const spec = makeClientEnv(true);
    spec.nc.onMessage(10, wireMsg);
    spec.nc.applySelf({ m: { ov: 1, ph: 'over', sc: [2, 9], rd: 11 }, A: [] });
    expect(spec.cg.matchSummary.xpGain).toBe(0);
    expect(spec.cg.matchSummary.levelBefore).toBeNull();
    expect(spec.cg.matchSummary.levelAfter).toBeNull();
    expect(spec.cg.matchSummary.unlocks).toEqual([]);
  });
});

describe('RW5 Regression — Guest ach_v9 vs V8 ev Achievement Dedup', () => {
  it('fires HUD.onAchievement exactly once each for last_bullet, clutch_defuse & art_of_death while persisting all 3 in R05 career', () => {
    const makeEl = (tag = 'div'): any => {
      const el: any = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        innerHTML: '',
        style: {},
        children: [] as any[],
        attributes: {} as Record<string, string>,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute(k: string, v: string) { el.attributes[k] = String(v); },
        appendChild(c: any) { el.children.push(c); return c; },
        remove() {},
      };
      return el;
    };
    const bodyEl = makeEl('body');
    const fakeDocument = {
      body: bodyEl,
      createElement: (tag: string) => makeEl(tag),
      getElementById: () => null,
    };

    const guestEnv = loadSandstormSandbox(
      [
        'js/achievements-v9.js',
        'js/killcam-mvp.js',
        'js/replay-timeline.js',
        'js/hud.js',
        'js/net.js',
      ],
      { extraCtx: { document: fakeDocument } },
    );

    const me = makeActor(guestEnv.THREE, { id: 2, pid: 20, name: 'Astra', team: 'CT', isPlayer: true, alive: true });
    const victim1 = makeActor(guestEnv.THREE, { id: 3, pid: 30, name: 'BotT1', team: 'T', isBot: true, alive: true });
    const victim2 = makeActor(guestEnv.THREE, { id: 4, pid: 40, name: 'BotT2', team: 'T', isBot: true, alive: true });

    const clientGame: any = {
      client: true,
      matchId: 'm_rw5_dedup',
      matchGen: 1,
      time: 12.0,
      over: false,
      spectatorOnly: false,
      isTestFire: false,
      map: { id: 'dust' },
      opts: { mode: 'comp', map: 'dust' },
      mode: { id: 'comp', round: 1, _halftimeDone: false },
      actors: [me, victim1, victim2],
      player: me,
      makeRagdoll() {},
      playAt() {},
    };

    const netClient = new guestEnv.ctx.NetClient({ id: 20, sendTo() {} }, { matchGen: 1 });
    netClient.g = clientGame;
    netClient.me = me;
    netClient.isSpectator = false;
    netClient.byId.set(2, me);
    netClient.byId.set(3, victim1);
    netClient.byId.set(4, victim2);

    // Wrap real HUD.onAchievement identically to tests/fixtures/sandstorm-v8/replay-browser.mjs
    const emitted: string[] = [];
    const origOnAchievement = guestEnv.ctx.HUD.onAchievement;
    guestEnv.ctx.HUD.killfeed = () => {};
    guestEnv.ctx.HUD.onAchievement = (e: any) => {
      const ok = origOnAchievement(e);
      if (ok) emitted.push(e.type);
      return ok;
    };

    // 1) Deliver ach_v9 packets containing V8 achievements (last_bullet, clutch_defuse) AND R04 art_of_death
    const achKillMsg = {
      t: 'ach_v9',
      eid: 'kill_1',
      matchId: 'm_rw5_dedup',
      round: 1,
      modeId: 'comp',
      actorId: 2,
      awards: ['last_bullet', 'art_of_death'],
      dogtagBadges: ['headshot', 'last_bullet'],
    };
    const achDefuseMsg = {
      t: 'ach_v9',
      eid: 'defuse_2',
      matchId: 'm_rw5_dedup',
      round: 1,
      modeId: 'comp',
      actorId: 2,
      awards: ['clutch_defuse'],
      dogtagBadges: [],
    };
    netClient.onMessage(10, achKillMsg);
    netClient.onMessage(10, achKillMsg); // duplicate ach_v9 must be deduped
    netClient.onMessage(10, achDefuseMsg);
    netClient.onMessage(10, achDefuseMsg);

    // 2) Deliver V8 ev packets (kill with lastRound + clutch_defuse medal), duplicated like replay-browser.mjs
    const evPacket = {
      t: 'ev',
      ev: [
        {
          t: 'kill',
          matchId: 'm_rw5_dedup',
          round: 1,
          eventId: 1,
          v: 3,
          k: 2,
          w: 'AUG',
          wid: 'aug',
          hs: 1,
          lastRound: 1,
          ht: 12.0,
        },
        {
          t: 'medal',
          matchId: 'm_rw5_dedup',
          round: 1,
          eventId: 2,
          a: 2,
          type: 'clutch_defuse',
          remaining: 0.192,
        },
      ],
    };
    netClient.onMessage(10, structuredClone(evPacket));
    netClient.onMessage(10, structuredClone(evPacket));

    // Exact once-each HUD emission for art_of_death, last_bullet, clutch_defuse
    expect(emitted).toEqual(['art_of_death', 'last_bullet', 'clutch_defuse']);

    // All 3 persisted cleanly in R05 career with exact count 1
    const col = guestEnv.ctx.AchievementsV9.getCareerCollection();
    expect(col.counts.last_bullet).toBe(1);
    expect(col.counts.clutch_defuse).toBe(1);
    expect(col.counts.art_of_death).toBe(1);

    // Untagged duplicate last_bullet (e.g. Host secondary path) is suppressed,
    // while a 2nd distinct last-bullet kill in the same round with a distinct eventId still fires!
    expect(guestEnv.ctx.HUD.onAchievement({ matchId: 'm_rw5_dedup', round: 1, type: 'last_bullet' })).toBe(false);
    netClient.onMessage(10, {
      t: 'ev',
      ev: [
        {
          t: 'kill',
          matchId: 'm_rw5_dedup',
          round: 1,
          eventId: 3,
          v: 4,
          k: 2,
          w: 'USP-S',
          wid: 'usp',
          hs: 0,
          lastRound: 1,
          ht: 15.0,
        },
      ],
    });
    expect(emitted).toEqual(['art_of_death', 'last_bullet', 'clutch_defuse', 'last_bullet']);
  });
});
