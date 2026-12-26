import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function createQolVm() {
  const pickupToasts: any[] = [];
  const radioStatuses: any[] = [];
  const radioToasts: any[] = [];
  const soundCalls: Array<{ name: string; opts?: any }> = [];
  const feelCalls: any[] = [];
  const drillShots: any[] = [];
  const hsCalls: any[] = [];
  const tinnitusCalls: any[] = [];

  const skinList = [
    { id: 'default', name: '原厂战术' },
    { id: 'asiimov', name: '二西莫夫' },
    { id: 'dragon', name: '炽焰龙纹' },
    { id: 'fade', name: '渐变之色' },
  ];
  const skinById: Record<string, { id: string; name: string }> = {};
  for (const s of skinList) skinById[s.id] = s;

  const sandbox: Record<string, any> = {
    console,
    performance: { now: () => 12345 },
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    HUD: {
      setPrompt() {},
      setContextTarget() {},
      hideDeath() {},
      openBuy() {},
      moneyFlash() {},
      center() {},
      killfeed() {},
      hitmarker() {},
      areaName: () => '中路',
      showPickupToast(info: any) {
        pickupToasts.push(info);
      },
      radioStatus(ev: any) {
        radioStatuses.push(ev);
      },
      radioToast(sender: string, team: string, text: string) {
        radioToasts.push({ sender, team, text });
      },
    },
    Sound: {
      play(name: string, opts?: any) {
        soundCalls.push({ name, opts });
      },
      has: () => false,
      stopAll() {},
      deafen() {},
      playHeadshotHit(opts: any) {
        hsCalls.push(opts);
      },
      triggerExplosionTinnitus(dist: number, intensity: number) {
        tinnitusCalls.push({ dist, intensity });
      },
      clearTinnitus() {
        tinnitusCalls.push({ cleared: true });
      },
    },
    Effects: {
      clearRound() {},
      clearAll() {},
      smokes: [],
      getSmokes: () => [],
      smokeBlocks: () => false,
      smoke: () => ({ life: 18, t: 0 }),
      fire: () => ({}),
      explosion() {},
      light() {},
      blood() {},
      headshotSpark() {},
      impact() {},
      impactMarker() {},
      tracer() {},
      shell() {},
      muzzle() {},
    },
    Skins: {
      BY_ID: skinById,
      normalize(id: string) {
        return skinById[id] ? id : 'default';
      },
      indexOf(id: string) {
        const idx = skinList.findIndex((s) => s.id === id);
        return idx >= 0 ? idx : 0;
      },
      byIndex(i: number) {
        return (skinList[i] && skinList[i].id) || 'default';
      },
      forWeapon: () => 'default',
    },
    Optics: {
      getSensitivity(_weapon: any, zoomLevel: number) {
        return zoomLevel === 2 ? 0.5 : 0.75;
      },
    },
    CounterStrafeDrill: {
      onShot(payload: any) {
        drillShots.push(payload);
      },
    },
    Input: {
      codeFor: () => 'KeyE',
      bindPressed: () => false,
    },
    formatKeyCode: () => 'E',
    __logs: { pickupToasts, radioStatuses, radioToasts, soundCalls, feelCalls, drillShots, hsCalls, tinnitusCalls },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const rel of [
    'lib/three.min.js',
    'js/core.js',
    'js/qol-tactics.js',
    'js/weapons.js',
    'js/actor.js',
    'js/world.js',
    'js/bot.js',
    'js/game.js',
    'js/net.js',
  ]) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }

  vm.runInContext(
    `
    var Models = {
      thirdPerson(id, skinId) {
        const group = new THREE.Object3D();
        group.userData = { weaponId: id, skinId: skinId || 'default' };
        return { group };
      },
      disposeObject() {},
      Humanoid: class FakeHumanoid {
        constructor() {
          this.root = new THREE.Object3D();
          this.hips = new THREE.Object3D();
          this.gunMount = new THREE.Object3D();
          this.head = new THREE.Object3D();
          this.spine = new THREE.Object3D();
          this.hitboxes = [];
          this.root.add(this.hips);
          this.root.add(this.gunMount);
          this.skeleton = { update() {} };
        }
        setWeapon() {}
        update() {}
      },
    };

    function makeGame(opts = {}) {
      const world = new World();
      world.pointSolid = () => false;
      world.clear = opts.worldClear || (() => true);
      world.surfaceTop = () => 0;
      world.raycast = opts.raycast || (() => null);
      const emitted = [];
      const told = [];
      const g = Object.assign(Object.create(Game.prototype), {
        time: opts.time ?? 10,
        client: !!opts.client,
        matchId: 'match-b2',
        combatSeq: 0,
        scene: new THREE.Scene(),
        camera: { position: new THREE.Vector3(0, 1.6, 0), quaternion: new THREE.Quaternion() },
        vm: {
          muzzleWorld: () => new THREE.Vector3(0, 0, -0.5),
          ejectSign: () => 1,
          setTeam() {},
          onWeaponFireFeel(def, feelOpts) { __logs.feelCalls.push({ wid: def.id, feelOpts }); },
        },
        world,
        nav: {
          findPath: opts.findPath || ((from, to) => [from.clone(), to.clone()]),
          heightAt: () => 0,
        },
        map: {
          sites: {
            A: { center: new THREE.Vector3(10, 0, 0), min: [6, -4], max: [14, 4] },
            B: { center: new THREE.Vector3(-10, 0, 0), min: [-14, -4], max: [-6, 4] },
          },
          holds: {
            A: [{ pos: new THREE.Vector3(9, 0, 1), look: new THREE.Vector3(5, 1.4, 0) }],
            B: [{ pos: new THREE.Vector3(-9, 0, 1), look: new THREE.Vector3(-5, 1.4, 0) }],
          },
          points: { mid: new THREE.Vector3(0, 0, 0) },
          inSite: (p) => (Math.abs(p.x - 10) <= 4 ? 'A' : (Math.abs(p.x + 10) <= 4 ? 'B' : null)),
          inBuyZone: () => true,
        },
        actors: [],
        timers: [],
        grenades: [],
        fires: [],
        decoys: [],
        decoyBlips: [],
        pings: [],
        drops: [],
        ragdolls: [],
        mut: opts.mut || {},
        opts: opts.gameOpts || {},
        blackboard: { CT: { spots: [], deaths: [], radioCmds: [] }, T: { spots: [], deaths: [], radioCmds: [] } },
        mode: opts.mode || {
          id: 'comp',
          round: 1,
          phase: 'live',
          score: { CT: 0, T: 0 },
          lossStreak: { CT: 0, T: 0 },
          half: 8,
          toWin: 9,
          canBuy: () => true,
          buyTimeLeft: () => 12,
          clearMesh() {},
          clearBomb() {},
          onKill() {},
        },
        emit(ev) { emitted.push(JSON.parse(JSON.stringify(ev))); },
        net: opts.hostNet ? {
          host: true,
          client: false,
          emit(ev) { emitted.push(JSON.parse(JSON.stringify(ev))); },
          tell(actor, msg) { told.push({ pid: actor.pid, team: actor.team, msg: JSON.parse(JSON.stringify(msg)) }); },
          forceStateSync() {},
        } : null,
      });
      g._dropSeq = 0;
      g._dropVer = 0;
      g._dropRound = g.mode.round || 1;
      g._dropFullVer = -1;
      g._dropFullSeq = 0;
      g._dropFullHasSeq = false;
      g._dropEventVer = -1;
      g._removedDrops = new Map();
      g._pickupConfirmSeq = 0;
      g._pickupDeduper = QolTactics.PickupToast.createDeduper(128);
      g.lastPickupConfirm = null;
      g._botRadioTracker = QolTactics.BotRadio.createTracker();
      return { g, emitted, told };
    }

    function makeActor(g, team = 'CT', opts = {}) {
      const a = new Actor(g, {
        name: opts.name || (opts.isBot ? 'BOT 猎隼' : '玩家'),
        team,
        isBot: !!opts.isBot,
        isPlayer: !!opts.isPlayer,
        remote: !!opts.remote,
        pid: opts.pid || 0,
      });
      a.alive = true;
      a.onGround = true;
      a.money = opts.money ?? 4000;
      a.pos.set(opts.x || 0, opts.y || 0, opts.z || 0);
      a.model = new Models.Humanoid(team);
      a.sfx = () => {};
      if (opts.pickupEquipMode) a.prefPickupMode = opts.pickupEquipMode;
      if (opts.isBot) a.brain = new BotBrain(a, g, 'normal');
      g.actors.push(a);
      if (opts.isPlayer) g.player = a;
      return a;
    }

    function makeDrop(g, wid, opts = {}) {
      const inst = new WeaponInst(wid);
      if (opts.mag != null) inst.mag = opts.mag;
      if (opts.reserve != null) inst.reserve = opts.reserve;
      const d = {
        nid: opts.nid ?? (++g._dropSeq),
        c4: false,
        inst,
        ammoKnown: opts.ammoKnown !== undefined ? opts.ammoKnown : true,
        skinId: opts.skinId || 'default',
        mesh: new THREE.Object3D(),
        pos: new THREE.Vector3(opts.x || 0.2, opts.y || 0.04, opts.z || 0),
        vel: new THREE.Vector3(),
        ry: 0,
        spin: 0,
        rest: true,
        t: 5,
        owner: opts.owner || null,
        round: g.mode.round || 1,
        dropVer: ++g._dropVer,
      };
      g.drops.push(d);
      return d;
    }
    `,
    ctx,
  );

  return {
    run: (code: string) => vm.runInContext(code, ctx),
    logs: sandbox.__logs,
  };
}

describe('Q01: Walk-over Pickup Preference & Combat/Bomb Safety', () => {
  it('supports always_equip, primary_only, keep_current and manual E override across knife/scoped/reloading/firing', () => {
    const { run } = createQolVm();
    const res = run(`
      // 1) always_equip (default): holding knife walks over AK -> switches to primary
      Settings.data.pickupEquipMode = 'always_equip';
      const { g } = makeGame();
      const p = makeActor(g, 'T', { isPlayer: true });
      p.switchTo('knife', true);
      makeDrop(g, 'ak47', { x: 0.2, z: 0 });
      g.updateDrops(0.016);
      const r1Slot = p.slot;
      const r1HasPri = p.inv.primary && p.inv.primary.id;

      // 2) primary_only: holding knife walks over pistol -> keeps knife; walks over rifle into empty primary -> switches to primary
      Settings.data.pickupEquipMode = 'primary_only';
      const { g: g2 } = makeGame();
      const p2 = makeActor(g2, 'T', { isPlayer: true });
      p2.switchTo('knife', true);
      makeDrop(g2, 'deagle', { x: 0.2, z: 0 });
      g2.updateDrops(0.016);
      const r2AfterPistolSlot = p2.slot;
      const r2HasSec = p2.inv.secondary && p2.inv.secondary.id;
      makeDrop(g2, 'm4a4', { x: 0.25, z: 0 });
      g2.updateDrops(0.016);
      const r2AfterRifleSlot = p2.slot;

      // 3) keep_current while scoped / reloading / holding fire: never switches active weapon or breaks scope/reload/fire
      Settings.data.pickupEquipMode = 'keep_current';
      const { g: g3 } = makeGame();
      const p3 = makeActor(g3, 'CT', { isPlayer: true });
      p3.inv.secondary = new WeaponInst('usp');
      p3.switchTo('secondary', true);
      p3.scoped = 1;
      p3.reloading = true;
      p3.cmd.attack = true;
      makeDrop(g3, 'ak47', { x: 0.2, z: 0 });
      g3.updateDrops(0.016);
      const r3Slot = p3.slot;
      const r3HasPri = p3.inv.primary && p3.inv.primary.id;
      const r3Scoped = p3.scoped;
      const r3Reloading = p3.reloading;
      const r3Attack = p3.cmd.attack;

      // 4) Manual E key pickup ALWAYS equips immediately even under keep_current
      p3.reloading = false;
      p3.scoped = 0;
      p3.cmd.usePressed = true;
      makeDrop(g3, 'awp', { x: 0.2, z: 0 });
      g3.updateDrops(0.016);
      const r4Slot = p3.slot;
      const r4Weapon = p3.weapon && p3.weapon.id;

      ({ r1Slot, r1HasPri, r2AfterPistolSlot, r2HasSec, r2AfterRifleSlot, r3Slot, r3HasPri, r3Scoped, r3Reloading, r3Attack, r4Slot, r4Weapon });
    `);

    expect(res.r1Slot).toBe('primary');
    expect(res.r1HasPri).toBe('ak47');
    expect(res.r2AfterPistolSlot).toBe('knife');
    expect(res.r2HasSec).toBe('deagle');
    expect(res.r2AfterRifleSlot).toBe('primary');
    expect(res.r3Slot).toBe('secondary');
    expect(res.r3HasPri).toBe('ak47');
    expect(res.r3Scoped).toBe(1);
    expect(res.r3Reloading).toBe(true);
    expect(res.r3Attack).toBe(true);
    expect(res.r4Slot).toBe('primary');
    expect(res.r4Weapon).toBe('awp');
  });

  it('never interrupts C4 planting or defusing and preserves per-player preference independently across reconnect', () => {
    const { run } = createQolVm();
    const res = run(`
      Settings.data.pickupEquipMode = 'always_equip';
      const { g } = makeGame();
      // Player A (T) planting C4 on site A
      const planter = makeActor(g, 'T', { isPlayer: true, x: 10, z: 0 });
      planter.inv.c4 = true;
      planter.switchTo('c4', true);
      planter.planting = true;
      makeDrop(g, 'ak47', { x: 10.1, z: 0 });
      g.updateDrops(0.016);
      const planterStillPlanting = planter.planting;
      const planterStillNoPri = !planter.inv.primary;

      // Player B (CT) defusing C4
      const defuser = makeActor(g, 'CT', { remote: true, pid: 20, x: 10.2, z: 0, pickupEquipMode: 'always_equip' });
      defuser.defusing = true;
      g.updateDrops(0.016);
      const defuserStillDefusing = defuser.defusing;
      const defuserStillNoPri = !defuser.inv.primary;

      // Per-player independent preferences in multiplayer + preserved across disconnect/reconnect
      const { g: gMp } = makeGame();
      const hostP = makeActor(gMp, 'CT', { isPlayer: true, x: 0, z: 0 });
      const remKeep = makeActor(gMp, 'CT', { remote: true, pid: 101, x: 5, z: 0, pickupEquipMode: 'keep_current' });
      const remAlways = makeActor(gMp, 'CT', { remote: true, pid: 102, x: 10, z: 0, pickupEquipMode: 'always_equip' });
      remKeep.switchTo('knife', true);
      remAlways.switchTo('knife', true);

      // Update pref dynamically & simulate disconnect/reconnect grace period
      gMp.updateRemotePickupPref(101, 'keep_current');
      gMp.setRemoteDisconnected(101, true);
      gMp.setRemoteDisconnected(101, false);
      const prefAfterReconnect = remKeep.prefPickupMode;

      makeDrop(gMp, 'ak47', { x: 5.1, z: 0 });
      makeDrop(gMp, 'm4a4', { x: 10.1, z: 0 });
      gMp.updateDrops(0.016);

      ({
        planterStillPlanting,
        planterStillNoPri,
        defuserStillDefusing,
        defuserStillNoPri,
        prefAfterReconnect,
        remKeepSlot: remKeep.slot,
        remKeepPri: remKeep.inv.primary && remKeep.inv.primary.id,
        remAlwaysSlot: remAlways.slot,
        remAlwaysPri: remAlways.inv.primary && remAlways.inv.primary.id,
      });
    `);

    expect(res.planterStillPlanting).toBe(true);
    expect(res.planterStillNoPri).toBe(true);
    expect(res.defuserStillDefusing).toBe(true);
    expect(res.defuserStillNoPri).toBe(true);
    expect(res.prefAfterReconnect).toBe('keep_current');
    expect(res.remKeepSlot).toBe('knife');
    expect(res.remKeepPri).toBe('ak47');
    expect(res.remAlwaysSlot).toBe('primary');
    expect(res.remAlwaysPri).toBe('m4a4');
  });
});

describe('Q02: Next-Round Economy Predictor (Exact Parity with ModeComp Settlement)', () => {
  it('matches live ModeComp.endRound settlement exactly across loss streaks, plant bonus, timeout survival, cap, halftime, refund, and sameLoadout', () => {
    const { run } = createQolVm();
    const res = run(`
      // 1) Normal T buy forecast with lossStreak=2: loss pay = 1400 + 500*2 = 2400, plant bonus = +800
      const f1 = QolTactics.predictBuyEconomy({
        money: 4000, team: 'T', lossStreak: 2, round: 3, half: 8, halftimeSwap: true,
        roundPurchases: [{ id: 'ak47', price: 2700 }],
      }, 2700);

      // Verify exact parity against actual ModeComp.endRound
      const { g } = makeGame();
      const md = new ModeComp(g);
      g.mode = md;
      md.phase = 'live';
      md.round = 3;
      md.lossStreak = { CT: 0, T: 2 };
      const tAlive = makeActor(g, 'T', { money: 1300 });
      const tDead = makeActor(g, 'T', { money: 1300 });
      tDead.alive = false;
      const ctWin = makeActor(g, 'CT', { money: 2000 });
      // Case A: CT wins by time -> alive T gets $0, dead T gets lossPay ($2400)
      md.endRound('CT', 'time');
      const liveTimeoutAliveT = tAlive.money;
      const liveTimeoutDeadT = tDead.money;
      const liveCtWinElim = ctWin.money;

      // Case B: T plants bomb then CT defuses -> T gets lossPay + 800
      md.phase = 'live';
      md.lossStreak = { CT: 0, T: 2 };
      md.bomb = { planted: true, defused: true };
      tDead.money = 1300; tDead.alive = false;
      ctWin.money = 2000;
      md.endRound('CT', 'defuse');
      const livePlantLossT = tDead.money;
      const liveCtDefuseWin = ctWin.money;

      // 2) Money cap ($16000)
      const fCap = QolTactics.predictBuyEconomy({ money: 15500, team: 'CT', lossStreak: 4, round: 5, half: 8 }, 0);

      // 3) Halftime side-swap reset (round === half && !halftimeDone -> $800 / startMoney)
      const fHalf = QolTactics.predictBuyEconomy({ money: 9200, team: 'CT', lossStreak: 3, round: 8, half: 8, halftimeSwap: true, halftimeDone: false, startMoney: 800 }, 2900);

      // 4) Same-loadout buy disabled indicator
      const fSame = QolTactics.predictBuyEconomy({ money: 5000, team: 'CT', sameLoadout: true, round: 2, half: 8 }, 2900);

      ({
        f1,
        liveTimeoutAliveT,
        liveTimeoutDeadT,
        liveCtWinElim,
        livePlantLossT,
        liveCtDefuseWin,
        fCap,
        fHalf,
        fSame,
      });
    `);

    expect(res.f1.postBuyMoney).toBe(1300);
    expect(res.f1.winElimBudget).toBe(1300 + 3250);
    expect(res.f1.winObjBudget).toBe(1300 + 3500);
    expect(res.f1.lossBasePay).toBe(2400);
    expect(res.f1.lossBudget).toBe(1300 + 2400);
    expect(res.f1.plantBonus).toBe(800);
    expect(res.f1.lossWithPlantBudget).toBe(1300 + 2400 + 800);
    expect(res.f1.timeoutSurvivalBudget).toBe(1300); // $0 loss bonus when T survives timeout!
    expect(res.f1.refundPreview).toEqual({
      canRefund: true,
      refundAmount: 2700,
      afterRefundMoney: 6700,
      lastItemId: 'ak47',
    });

    // Exact match against live ModeComp.endRound
    expect(res.liveTimeoutAliveT).toBe(res.f1.timeoutSurvivalBudget);
    expect(res.liveTimeoutDeadT).toBe(res.f1.lossBudget);
    expect(res.livePlantLossT).toBe(res.f1.lossWithPlantBudget);
    expect(res.liveCtWinElim).toBe(2000 + 3250);
    expect(res.liveCtDefuseWin).toBe(2000 + 3500);

    // Money cap
    expect(res.fCap.winElimBudget).toBe(16000);
    expect(res.fCap.lossBudget).toBe(16000);
    expect(res.fCap.cappedOnWin).toBe(true);

    // Halftime reset
    expect(res.fHalf.isHalftimeNext).toBe(true);
    expect(res.fHalf.winElimBudget).toBe(800);
    expect(res.fHalf.lossBudget).toBe(800);

    // Same-loadout disabled
    expect(res.fSame.sameLoadoutDisabled).toBe(true);
    expect(res.fSame.affordable).toBe(false);
    expect(res.fSame.refundPreview.canRefund).toBe(false);
  });
});

describe('Q03: Teammate Ground-Weapon Ping (LOS, Unknown Ammo, Enemy Isolation, Cleanup)', () => {
  it('blocks pinging through walls, formats known/unknown ammo, isolates enemies/enemy spectators, and auto-cleans on pickup/round end', () => {
    const { run } = createQolVm();
    const res = run(`
      let wallBlocks = true;
      const { g, told } = makeGame({
        hostNet: true,
        worldClear: () => !wallBlocks,
      });
      const ctPlayer = makeActor(g, 'CT', { isPlayer: true, name: '阿尔法', x: 0, z: 0 });
      const ctAlly = makeActor(g, 'CT', { remote: true, pid: 11, name: '贝塔', x: 1, z: 0 });
      const tEnemy = makeActor(g, 'T', { remote: true, pid: 22, name: '敌方', x: 8, z: 0 });
      // Aim along -Z (yaw=0 -> forward=(0,0,-1))
      ctPlayer.yaw = 0; ctPlayer.pitch = -0.15;
      const dKnown = makeDrop(g, 'awp', { nid: 41, x: 0, y: 0.04, z: -6, mag: 4, reserve: 20, ammoKnown: true });

      // 1) Behind wall -> CANNOT create ground-weapon ping
      const blockedPing = g.pingGroundWeapon(ctPlayer);

      // 2) Clear LOS -> creates weapon ping and unicasts ONLY to CT ally (NOT to T enemy)
      wallBlocks = false;
      const okPing = g.pingGroundWeapon(ctPlayer);
      const toldPidsAfterOk = told.map((x) => x.pid);

      // 3) Unknown ammo drop -> explicit null mag/reserve and '未知' text
      const dUnknown = makeDrop(g, 'ak47', { nid: 42, x: 0.1, y: 0.04, z: -5, ammoKnown: false });
      const unkPing = g.pingGroundWeapon(ctPlayer, { dropId: 42 });
      const fmtKnown = QolTactics.formatWeaponPing(okPing, ctAlly.pos);
      const fmtUnk = QolTactics.formatWeaponPing(unkPing, ctAlly.pos);

      // 4) Visibility & snapshot isolation for enemy & enemy spectator
      const ctSnap = g.worldSnapshot('CT');
      const tSnap = g.worldSnapshot('T');
      const enemySpecCanSee = QolTactics.canViewerSeeWeaponPing(okPing, 'T', true, 'T');
      const allySpecCanSee = QolTactics.canViewerSeeWeaponPing(okPing, 'T', true, 'CT');
      const enemyPlayerCanSee = QolTactics.canViewerSeeWeaponPing(okPing, 'T', false, null);

      // 5) Pickup removes drop 41's ping automatically
      const pingsBeforePickup = g.pings.filter((p) => p.kind === 'weapon').length;
      g.take(ctPlayer, dKnown, g.drops.indexOf(dKnown), { manual: true });
      const hasDrop41AfterPickup = g.pings.some((p) => p.kind === 'weapon' && p.dropId === 41);
      const hasDrop42AfterPickup = g.pings.some((p) => p.kind === 'weapon' && p.dropId === 42);

      // 6) Round end clearRoundFx removes remaining weapon pings
      g.clearRoundFx();
      const pingsAfterClear = g.pings.length;

      ({
        blockedPing,
        okPing,
        toldPidsAfterOk,
        unkPing,
        fmtKnown,
        fmtUnk,
        ctSnapWeaponPings: ctSnap.pings.filter((p) => p.k === 'w').length,
        tSnapWeaponPings: tSnap.pings.filter((p) => p.k === 'w').length,
        enemySpecCanSee,
        allySpecCanSee,
        enemyPlayerCanSee,
        pingsBeforePickup,
        hasDrop41AfterPickup,
        hasDrop42AfterPickup,
        pingsAfterClear,
      });
    `);

    expect(res.blockedPing).toBeNull();
    expect(res.okPing).toBeTruthy();
    expect(res.okPing.kind).toBe('weapon');
    expect(res.okPing.dropId).toBe(41);
    expect(res.okPing.wid).toBe('awp');
    expect(res.okPing.ammoText).toBe('4/20');
    expect(res.okPing.by).toBe('阿尔法');
    expect(res.toldPidsAfterOk).toEqual([11]); // Strictly CT teammate only, NOT pid 22 (T enemy)

    expect(res.unkPing.ammoKnown).toBe(false);
    expect(res.unkPing.mag).toBeNull();
    expect(res.unkPing.reserve).toBeNull();
    expect(res.unkPing.ammoText).toBe('未知');
    expect(res.fmtKnown.ammoText).toBe('4/20');
    expect(res.fmtUnk.ammoText).toBe('未知');

    expect(res.ctSnapWeaponPings).toBe(2);
    expect(res.tSnapWeaponPings).toBe(0);
    expect(res.enemySpecCanSee).toBe(false);
    expect(res.allySpecCanSee).toBe(true);
    expect(res.enemyPlayerCanSee).toBe(false);

    expect(res.pingsBeforePickup).toBe(2);
    expect(res.hasDrop41AfterPickup).toBe(false);
    expect(res.hasDrop42AfterPickup).toBe(true);
    expect(res.pingsAfterClear).toBe(0);
  });
});

describe('Q04: Bot Radio Command Lifecycle Feedback & Multi-Player Dedup', () => {
  it('reports ack/executing/done/failed across hold, retake, follow, drop_gun and all failure reasons', () => {
    const { run, logs } = createQolVm();
    const res = run(`
      let allowPath = true;
      const { g } = makeGame({
        findPath: (from, to) => (allowPath ? [from.clone(), to.clone()] : []),
      });
      const player = makeActor(g, 'CT', { isPlayer: true, name: '队长', x: 0, z: 0 });
      const bot = makeActor(g, 'CT', { isBot: true, name: 'BOT 铁壁', x: 5, z: 0, money: 500 });

      // 1) drop_gun insufficient_funds
      g.sendRadio('drop_gun', player);
      const stAfterPoorDrop = __logs.radioStatuses.slice();

      // 2) drop_gun success (ack -> executing -> done)
      g.time += 2.0;
      bot.money = 4500;
      g.sendRadio('drop_gun', player);
      const stAfterRichDrop = __logs.radioStatuses.slice(stAfterPoorDrop.length);

      // 3) hold -> ack -> executing, then overwritten by follow -> failed(overwritten) + follow(ack/executing)
      g.time += 2.0;
      g.sendRadio('hold', player);
      g.time += 2.0;
      g.sendRadio('follow', player);
      const stAfterOverwrite = __logs.radioStatuses.slice(stAfterPoorDrop.length + stAfterRichDrop.length);

      // 4) follow reaches leader -> done
      g.time += 1.0;
      bot.pos.set(1, 0, 0);
      bot.brain.updateTactics();
      const stAfterFollowDone = __logs.radioStatuses.slice(stAfterPoorDrop.length + stAfterRichDrop.length + stAfterOverwrite.length);

      // 5) retake with unreachable path -> failed(unreachable_path)
      g.time += 2.0;
      allowPath = false;
      g.sendRadio('retake', player);
      const stAfterUnreachable = __logs.radioStatuses.slice(
        stAfterPoorDrop.length + stAfterRichDrop.length + stAfterOverwrite.length + stAfterFollowDone.length
      );

      // 6) retake accepted then bot killed -> failed(bot_killed)
      g.time += 2.0;
      allowPath = true;
      g.sendRadio('retake', player);
      bot.brain.onKilled();
      const stAfterKilled = __logs.radioStatuses.slice(
        stAfterPoorDrop.length + stAfterRichDrop.length + stAfterOverwrite.length + stAfterFollowDone.length + stAfterUnreachable.length
      );

      ({
        stAfterPoorDrop,
        stAfterRichDrop,
        stAfterOverwrite,
        stAfterFollowDone,
        stAfterUnreachable,
        stAfterKilled,
      });
    `);

    expect(res.stAfterPoorDrop.some((e: any) => e.cmd === 'drop_gun' && e.status === 'failed' && e.reason === 'insufficient_funds' && e.reasonLabel === '资金不足')).toBe(true);
    expect(res.stAfterRichDrop.map((e: any) => e.status)).toEqual(['ack', 'executing', 'done']);
    expect(res.stAfterOverwrite.some((e: any) => e.cmd === 'hold' && e.status === 'failed' && e.reason === 'overwritten' && e.reasonLabel === '指令已被覆盖')).toBe(true);
    expect(res.stAfterOverwrite.some((e: any) => e.cmd === 'follow' && e.status === 'ack')).toBe(true);
    expect(res.stAfterFollowDone.some((e: any) => e.cmd === 'follow' && e.status === 'done')).toBe(true);
    expect(res.stAfterUnreachable.some((e: any) => e.cmd === 'retake' && e.status === 'failed' && e.reason === 'unreachable_path' && e.reasonLabel === '路径不通')).toBe(true);
    expect(res.stAfterKilled.some((e: any) => e.cmd === 'retake' && e.status === 'failed' && e.reason === 'bot_killed' && e.reasonLabel === '已阵亡')).toBe(true);
    expect(logs.radioStatuses.length).toBeGreaterThan(0);
  });

  it('deduplicates simultaneous commands from multiple human teammates without radio spam', () => {
    const { run } = createQolVm();
    const res = run(`
      const { g } = makeGame();
      const p1 = makeActor(g, 'CT', { isPlayer: true, name: '玩家1', x: 0, z: 0 });
      const p2 = makeActor(g, 'CT', { remote: true, pid: 2, name: '玩家2', x: 1, z: 0 });
      makeActor(g, 'CT', { isBot: true, name: 'BOT 北极星', x: 6, z: 0 });

      // Both human teammates issue 'hold' at nearly the same instant
      g.sendRadio('hold', p1);
      const countAfterP1 = __logs.radioStatuses.length;
      g.time += 0.1;
      g.sendRadio('hold', p2);
      const countAfterP2 = __logs.radioStatuses.length;

      ({ countAfterP1, countAfterP2 });
    `);

    expect(res.countAfterP1).toBeGreaterThan(0);
    expect(res.countAfterP2).toBe(res.countAfterP1); // Deduped! No spam
  });
});

describe('Q05: Pickup Confirmation Toast Data/Trigger & Hooks', () => {
  it('emits confirmation ONCE after pickup (never on contextPrompt hover), handles same-slot swap, unknown skin fallback, and reconnect dedup', () => {
    const { run } = createQolVm();
    const res = run(`
      const { g } = makeGame();
      const p = makeActor(g, 'CT', { isPlayer: true, x: 0, z: 0 });
      p.inv.primary = new WeaponInst('m4a4');
      p.switchTo('primary', true);

      // 1) Hovering / contextPrompt candidate NEVER triggers pickup toast
      const dSwap = makeDrop(g, 'ak47', { nid: 71, x: 0.2, z: 0, skinId: 'asiimov', mag: 18, reserve: 60 });
      g.updateContextPrompt();
      const countOnHover = __logs.pickupToasts.length;

      // 2) Same-slot manual E swap emits confirmation ONCE with swappedFrom + skin info
      p.cmd.usePressed = true;
      g.updateDrops(0.016);
      const countAfterSwap = __logs.pickupToasts.length;
      const swapToast = __logs.pickupToasts[0];

      // 3) Unknown skin falls back gracefully to default ('原厂战术')
      const dUnk = makeDrop(g, 'awp', { nid: 72, x: 0.2, z: 0, skinId: 'unknown_mythic_999', mag: 5, reserve: 15 });
      p.cmd.usePressed = true;
      g.updateDrops(0.016);
      const unkToast = __logs.pickupToasts[1];

      // 4) Remote client pickup_ok dedup across reconnect / duplicate delivery
      const { g: gCli } = makeGame({ client: true });
      makeActor(gCli, 'CT', { isPlayer: true });
      const ev = { t: 'pickup_ok', eid: 55, did: 99, wid: 'ak47', sk: 'dragon', slot: 'primary', sw: 'm4a4', mag: 22, res: 90, ak: 1, eq: 1 };
      const firstAccepted = gCli.handleRemotePickupConfirm(ev);
      const dupAccepted = gCli.handleRemotePickupConfirm(ev);
      // Applying a full worldSnapshot on reconnect does NOT emit any pickup toast
      const beforeSnap = __logs.pickupToasts.length;
      gCli.applyWorldSnapshot({ round: 1, fullDrops: true, dropVer: 1, dropIds: [], drops: [] });
      const afterSnap = __logs.pickupToasts.length;

      ({
        countOnHover,
        countAfterSwap,
        swapToast,
        unkToast,
        firstAccepted,
        dupAccepted,
        beforeSnap,
        afterSnap,
      });
    `);

    expect(res.countOnHover).toBe(0);
    expect(res.countAfterSwap).toBe(1);
    expect(res.swapToast).toMatchObject({
      wid: 'ak47',
      skinId: 'asiimov',
      skinName: '二西莫夫',
      slot: 'primary',
      swappedFrom: 'm4a4',
      mag: 18,
      reserve: 60,
    });
    expect(res.unkToast).toMatchObject({
      wid: 'awp',
      skinId: 'default',
      skinName: '原厂战术',
      swappedFrom: 'ak47',
    });
    expect(res.firstAccepted).toBeTruthy();
    expect(res.dupAccepted).toBeNull();
    expect(res.afterSnap).toBe(res.beforeSnap);
  });

  it('wires optional T02/T03/F01 hooks cleanly in game.js', () => {
    const { run, logs } = createQolVm();
    const res = run(`
      const { g } = makeGame();
      g.mode.id = 'range';
      const p = makeActor(g, 'CT', { isPlayer: true });
      p.inv.primary = new WeaponInst('awp');
      p.switchTo('primary', true);
      p.scoped = 2;
      p.yaw = 0;

      // T03 Optics.getSensitivity hook
      g.applyLook(100, 0);
      const yawAfterLook = p.yaw;

      // F01 ViewModel.onWeaponFireFeel hook
      g.weaponFired(p, p.def);

      // T02 CounterStrafeDrill.onShot hook in range mode
      g.fireBullet(p, new THREE.Vector3(0, 1.6, 0), new THREE.Vector3(0, 0, -1), p.def, { pelletIdx: 0 });

      // F01 Sound.playHeadshotHit & Sound.triggerExplosionTinnitus hooks
      const enemy = makeActor(g, 'T', { x: 0, z: -4 });
      g.applyDamage(enemy, p, 30, 'head', p.def, new THREE.Vector3(0, 0, -1), enemy.pos, false, false);
      enemy.hp = 500;
      g.detonate({ id: 'he', pos: new THREE.Vector3(0, 0, -3), owner: p, mesh: null });

      ({ yawAfterLook });
    `);

    expect(res.yawAfterLook).not.toBe(0);
    expect(logs.feelCalls.length).toBe(1);
    expect(logs.feelCalls[0].wid).toBe('awp');
    expect(logs.drillShots.length).toBe(1);
    expect(logs.drillShots[0].modeId).toBe('range');
    expect(logs.hsCalls.length).toBeGreaterThanOrEqual(1);
    expect(logs.tinnitusCalls.length).toBeGreaterThanOrEqual(1);
  });
});
