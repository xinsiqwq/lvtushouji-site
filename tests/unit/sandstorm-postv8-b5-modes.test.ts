import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  SANDSTORM_KITS,
  SANDSTORM_KITS_V9,
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_MAX_ACTIVE_NADES,
  SANDSTORM_MODES,
  SANDSTORM_MODES_V9,
  SANDSTORM_ONLINE_MODES,
  compareExtendedKitsAgainstV8,
  computeRoomActiveRuleTags,
  formatSniperDuelRuleTags,
  isValidOnlineMode,
  sameLoadoutError,
  validateSniperDuelRoom,
} from '../../src/shared/sandstorm-catalog';

function createModesEnv() {
  const ctx = vm.createContext({
    console,
    performance,
    HUD: { setPrompt() {}, hideDeath() {}, killfeed() {} },
    Sound: { has: () => false, play() {} },
    Effects: { blood() {} },
    Settings: { data: { knife: 'karambit' } },
  });
  ctx.window = ctx;
  for (const file of ['lib/three.min', 'js/core', 'js/weapons', 'js/modes-fun', 'js/modes-v9']) {
    vm.runInContext(fs.readFileSync('public/sandstorm/' + file + '.js', 'utf8'), ctx, {
      filename: file + '.js',
    });
  }
  return {
    ctx,
    run: (code: string) => vm.runInContext(code, ctx),
  };
}

describe('Batch 5 ModesV9 Toggleability & Catalog Compatibility', () => {
  it('supports independent mode toggles and falls back cleanly when disabled', () => {
    const { run } = createModesEnv();
    expect(run('ModesV9.MODES_CATALOG.map(m => m.id)')).toEqual([
      'heist',
      'sniper_duel',
      'domination',
      'escape',
      'prophunt',
    ]);
    expect(run('ModesV9.isEnabled("heist")')).toBe(true);
    expect(run('ModesV9.setEnabled("heist", false); ModesV9.isEnabled("heist")')).toBe(false);
    expect(run('ModesV9.createMode({ opts: {}, actors: [] }, "heist")')).toBeNull();
    expect(run('ModesV9.getFallbackModeId("heist")')).toBe('comp');
    expect(run('ModesV9.getFallbackModeId("escape")')).toBe('zombie');
    expect(
      run(
        'ModesV9.createModeOrFallback({ opts: {}, actors: [] }, "heist", (_g, fb) => ({ id: fb })).id',
      ),
    ).toBe('comp');
    // Re-enabling works and other modes stayed enabled
    expect(run('ModesV9.isEnabled("domination")')).toBe(true);
    expect(run('ModesV9.resetFlags(); ModesV9.isEnabled("heist")')).toBe(true);
  });

  it('keeps V5/V8 canonical counts intact while exposing V9 modes and M06 comparison', () => {
    expect(SANDSTORM_MODES).toHaveLength(10);
    expect(SANDSTORM_ONLINE_MODES).toHaveLength(9);
    expect(SANDSTORM_MODES_V9).toHaveLength(5);
    expect(Object.keys(SANDSTORM_KITS)).toHaveLength(6);
    expect(Object.keys(SANDSTORM_KITS_V9)).toHaveLength(3);
    for (const id of ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt']) {
      expect(isValidOnlineMode(id)).toBe(true);
    }
    const cmp = compareExtendedKitsAgainstV8();
    expect(cmp.duplicates).toEqual([]);
    expect(cmp.distinctAdded).toEqual(['akimbo_smoke01', 'melee_taser01', 'nade_fest01']);
  });
});

describe('M01 — Tactical Heist (ModeHeist)', () => {
  it('enforces carry slowdown, death drop, targetCash win, timer-lead win, and deterministic tiebreaker', () => {
    const { run } = createModesEnv();
    const res = run(`(() => {
      const mkActor = (id, team, x, z) => ({
        id, team, alive: true, disconnected: false, hp: 100, maxHp: 100,
        pos: new THREE.Vector3(x, 0, z), inv: {},
      });
      const ct1 = mkActor(1, 'CT', -12, 4);
      const t1 = mkActor(2, 'T', 12, -4);
      const g = { time: 1, opts: { size: 5 }, actors: [ct1, t1], emit() {}, center() {}, archiveMatch() {} };
      const m = ModesV9.createMode(g, 'heist', {
        targetCash: 10000,
        matchDur: 120,
        carrySpeedMul: 0.80,
        crateValue: 5000,
        extractZones: { CT: { x: -24, y: 0, z: -24 }, T: { x: 24, y: 0, z: 24 } },
        crateSpots: [{ x: -12, y: 0, z: 4 }, { x: 12, y: 0, z: -4 }],
      });
      m.spawnInitialLoot();
      const speedBefore = m.getCarrySpeedMultiplier(ct1);
      const p1 = m.tryPickupLoot(ct1, 'loot_1');
      const speedWhile = m.getCarrySpeedMultiplier(ct1);
      // Death drops loot at ground
      m.onKill(ct1, t1);
      const speedAfterDeath = m.getCarrySpeedMultiplier(ct1);
      const bagAfterDeath = m.bags.get('loot_1');
      const droppedStatus = bagAfterDeath.status;
      // Respawn and deliver two bags to reach targetCash
      ct1.alive = true;
      ct1.pos.set(bagAfterDeath.pos.x, 0, bagAfterDeath.pos.z);
      m.tryPickupLoot(ct1, 'loot_1');
      ct1.pos.set(-24, 0, -24);
      const ex1 = m.tryExtract(ct1);
      // Pick newly spawned crate and deliver to trigger targetCash win
      const nextCrate = Array.from(m.bags.values()).find(b => b.status === 'ground' && b.kind === 'crate');
      ct1.pos.set(nextCrate.pos.x, 0, nextCrate.pos.z);
      m.tryPickupLoot(ct1, nextCrate.lootId);
      ct1.pos.set(-24, 0, -24);
      const ex2 = m.tryExtract(ct1);

      // Also verify timer-lead win when targetCash is not yet reached
      const mTimer = ModesV9.createMode(g, 'heist', {
        targetCash: 25000,
        matchDur: 60,
        crateValue: 5000,
        extractZones: { CT: { x: -24, y: 0, z: -24 }, T: { x: 24, y: 0, z: 24 } },
        crateSpots: [{ x: 0, y: 0, z: 0 }],
      });
      const bLead = mTimer.spawnLootBag('crate', 5000, { x: 24, y: 0, z: 24 }, 'ground');
      t1.alive = true;
      t1.pos.set(24, 0, 24);
      mTimer.tryPickupLoot(t1, bLead.lootId);
      mTimer.tryExtract(t1);
      mTimer.t = 60;
      const timerSettled = mTimer.settleTimeout();

      return {
        speedBefore, speedWhile, speedAfterDeath,
        p1Ok: p1.ok, droppedStatus,
        ex1Ok: ex1.ok, ex2Ok: ex2.ok,
        phase: m.phase, winner: m.winner, winReason: m.winReason,
        scoreCT: m.score.CT, integrity: m.verifyIntegrity(),
        timerSettled,
      };
    })()`);

    expect(res.speedBefore).toBe(1.0);
    expect(res.speedWhile).toBeCloseTo(0.8);
    expect(res.speedAfterDeath).toBe(1.0);
    expect(res.p1Ok).toBe(true);
    expect(res.droppedStatus).toBe('ground');
    expect(res.ex1Ok).toBe(true);
    expect(res.ex2Ok).toBe(true);
    expect(res.phase).toBe('over');
    expect(res.winner).toBe('CT');
    expect(res.winReason).toBe('target_cash');
    expect(res.scoreCT).toBe(10000);
    expect(res.integrity.ok).toBe(true);
    expect(res.timerSettled).toEqual({ winner: 'T', reason: 'timer_lead' });
  });

  it('guarantees atomic zero-duplication on simultaneous pickup, disconnect, delivery-tick death, and draw settlement', () => {
    const { run } = createModesEnv();
    const res = run(`(() => {
      const mkActor = (id, team, x, z) => ({
        id, team, alive: true, disconnected: false, hp: 100, maxHp: 100,
        pos: new THREE.Vector3(x, 0, z), inv: {},
      });
      const a1 = mkActor(1, 'CT', 0, 0);
      const a2 = mkActor(2, 'T', 0, 0);
      const g = { time: 5, opts: {}, actors: [a1, a2], emit() {}, center() {}, archiveMatch() {} };
      const m = ModesV9.createMode(g, 'heist', {
        targetCash: 25000,
        matchDur: 60,
        extractZones: { CT: { x: -20, y: 0, z: 0 }, T: { x: 20, y: 0, z: 0 } },
        crateSpots: [{ x: 0, y: 0, z: 0 }],
      });
      const bag = m.spawnLootBag('crate', 5000, { x: 0, y: 0, z: 0 }, 'ground');

      // 1. Simultaneous pickup race -> ONLY ONE succeeds
      const r1 = m.tryPickupLoot(a1, bag.lootId);
      const r2 = m.tryPickupLoot(a2, bag.lootId);

      // 2. Carrier disconnect -> auto-drops bag at safe ground pos
      a1.disconnected = true;
      m.onDisconnect(a1);
      const afterDisconnect = { status: bag.status, holderId: bag.holderId };

      // 3. Second player picks up and delivers at EXACT death tick (extract-first path)
      const r3 = m.tryPickupLoot(a2, bag.lootId);
      a2.pos.set(20, 0, 0);
      const exA = m.tryExtract(a2);
      m.onKill(a2, a1); // Death immediately after extraction -> must NOT drop extracted bag!
      const afterExtractThenDeath = { status: bag.status, holderId: bag.holderId, scoreT: m.score.T };
      // Re-attempting extraction on same lootId must fail
      const exDup = m.tryExtract(a2);

      // 4. Death-first at delivery tick path
      const bag2 = m.spawnLootBag('crate', 5000, { x: -20, y: 0, z: 0 }, 'ground');
      a1.disconnected = false;
      a1.alive = true;
      a1.pos.set(-20, 0, 0);
      m.tryPickupLoot(a1, bag2.lootId);
      m.onKill(a1, a2); // Dies first -> drops bag to ground
      const exAfterDeath = m.tryExtract(a1); // Must fail -> never both drop AND extract!
      const afterDeathThenExtract = { status: bag2.status, exOk: exAfterDeath.ok, scoreCT: m.score.CT };

      // 5. Equal-score draw settlement on timer expiry -> zero duplication
      a1.alive = true;
      m.tryPickupLoot(a1, bag2.lootId);
      m.tryExtract(a1); // Now CT=5000, T=5000, extractions 1:1, vault 0:0
      m.t = 60;
      const settled = m.settleTimeout();

      return {
        r1Ok: r1.ok, r2Ok: r2.ok, r3Ok: r3.ok,
        afterDisconnect,
        exAOk: exA.ok, exDupOk: exDup.ok,
        afterExtractThenDeath,
        afterDeathThenExtract,
        settled,
        integrity: m.verifyIntegrity(),
      };
    })()`);

    expect(res.r1Ok).toBe(true);
    expect(res.r2Ok).toBe(false);
    expect(res.afterDisconnect).toEqual({ status: 'ground', holderId: null });
    expect(res.r3Ok).toBe(true);
    expect(res.exAOk).toBe(true);
    expect(res.exDupOk).toBe(false);
    expect(res.afterExtractThenDeath).toEqual({ status: 'extracted', holderId: null, scoreT: 5000 });
    expect(res.afterDeathThenExtract).toEqual({ status: 'ground', exOk: false, scoreCT: 0 });
    expect(res.settled).toEqual({ winner: null, reason: 'draw' });
    expect(res.integrity.ok).toBe(true);
    expect(res.integrity.duplicateHolders).toBe(0);
    expect(res.integrity.doubleExtracted).toBe(0);
  });
});

describe('M02 — Dedicated Sniper Duel (ModeSniperDuel)', () => {
  it('enforces 1v1/2v2/5v5, blocks buy/pickup/scope bypass, applies oneShotKill, verifies LOS-free symmetric spawns, and formats active rules', () => {
    const { run } = createModesEnv();
    const res = run(`(() => {
      // Simulate world where (x=-20,z=0) <-> (x=20,z=0) HAS direct LOS, while shifted offsets are occluded
      const world = {
        clear(x0, _y0, z0, x1, _y1, z1) {
          return Math.abs(z0) < 0.5 && Math.abs(z1) < 0.5;
        },
      };
      const map = {
        spawns: {
          CT: [{ x: -20, y: 0, z: 0 }],
          T: [{ x: 20, y: 0, z: 0 }],
        },
      };
      const a = { id: 1, team: 'CT', alive: true, hp: 100, maxHp: 100, armor: 100, scope: 2, inv: {} };
      const b = { id: 2, team: 'T', alive: true, hp: 100, maxHp: 100, armor: 100, inv: {} };
      const g = { opts: {}, actors: [a, b], world, map, clearRoundFx() {}, center() {}, archiveMatch() {} };

      const m = ModesV9.createMode(g, 'sniper_duel', {
        teamSize: 2,
        noscopeOnly: true,
        oneShotKill: true,
        sniperWeapon: 'ssg08',
      });
      m.startRound();

      const allowAwp = m.isWeaponAllowed('awp');
      const allowKnife = m.isWeaponAllowed('karambit');
      const blockAk = m.isWeaponAllowed('ak47');
      const blockDeagle = m.isWeaponAllowed('deagle');
      const blockDropRifle = m.canPickupDrop(a, { inst: { id: 'ak47', def: { id: 'ak47', type: 'rifle' } } });
      const allowDropSniper = m.canPickupDrop(a, { inst: { id: 'awp', def: { id: 'awp', type: 'sniper' } } });
      const canBuy = m.canBuy(a);
      const canScope = m.canScope(a);
      const scopeAfter = a.scope;
      const dmgOneShot = m.modifyDamage(a, b, 70, 'leg', { id: 'ssg08', type: 'sniper' });

      // Toggle noscopeOnly=false -> scoping allowed
      const mScoped = ModesV9.createMode(g, 'sniper_duel', { teamSize: 5, noscopeOnly: false, oneShotKill: false });
      const canScopeNormal = mScoped.canScope(a);
      const dmgNormal = mScoped.modifyDamage(a, b, 70, 'leg', { id: 'ssg08', type: 'sniper' });

      return {
        ruleSystem: m.ruleSystem,
        teamSize: m.teamSize,
        ruleSummary: m.formatRuleSummary(),
        ruleTags: m.getRuleTags(),
        spawnLosVerified: m.spawnLosVerified,
        pairs: m.lastSpawnPairs,
        allowAwp, allowKnife, blockAk, blockDeagle,
        blockDropRifle, allowDropSniper, canBuy, canScope, scopeAfter,
        dmgOneShot, canScopeNormal, dmgNormal,
        normalSummary: mScoped.formatRuleSummary(),
      };
    })()`);

    expect(res.ruleSystem).toBe('sniper_duel_independent');
    expect(res.teamSize).toBe(2);
    expect(res.ruleTags).toEqual(['2v2', '仅狙击+近战', '仅盲狙', '一击决胜']);
    expect(res.ruleSummary).toBe('2v2 · 仅狙击+近战 · 仅盲狙 · 一击决胜');
    expect(res.normalSummary).toBe('5v5 · 仅狙击+近战');
    expect(res.spawnLosVerified).toBe(true);
    expect(res.pairs.every((p: { noLOS: boolean }) => p.noLOS)).toBe(true);
    expect(res.allowAwp).toBe(true);
    expect(res.allowKnife).toBe(true);
    expect(res.blockAk).toBe(false);
    expect(res.blockDeagle).toBe(false);
    expect(res.blockDropRifle).toBe(false);
    expect(res.allowDropSniper).toBe(true);
    expect(res.canBuy).toBe(false);
    expect(res.canScope).toBe(false);
    expect(res.scopeAfter).toBe(0);
    expect(res.dmgOneShot).toBeGreaterThanOrEqual(200);
    expect(res.canScopeNormal).toBe(true);
    expect(res.dmgNormal).toBe(70);
  });

  it('rejects incompatible weapon mutators on sniper_duel room validation', () => {
    expect(validateSniperDuelRoom('sniper_duel', { teamSize: 1, noscopeOnly: true }, [])).toBe('');
    expect(validateSniperDuelRoom('sniper_duel', { teamSize: 3 }, [])).toBeTruthy();
    expect(validateSniperDuelRoom('sniper_duel', { teamSize: 1 }, ['sniper'])).toBeTruthy();
    expect(validateSniperDuelRoom('sniper_duel', { teamSize: 1 }, ['randomgun'])).toBeTruthy();
    expect(formatSniperDuelRuleTags({ teamSize: 1, noscopeOnly: true, oneShotKill: true })).toEqual([
      '1v1',
      '仅狙击+近战',
      '仅盲狙',
      '一击决胜',
    ]);
  });
});

describe('M03 — 3-Point Domination (ModeDomination)', () => {
  it('handles A/B/C capture, contest pause, neutralization/loss, multi-point score rates, exit grace, simultaneous target tie, and safe respawn', () => {
    const { run } = createModesEnv();
    const res = run(`(() => {
      const world = {
        // Spawn at (-20,0,0) has direct LOS to enemy at (0,0,0); spawn at (-30,0,25) is shielded
        clear(x0, _y0, z0, x1, _y1, z1) {
          return Math.abs(z0) < 1 && Math.abs(z1) < 1;
        },
      };
      const map = {
        spawns: {
          CT: [{ x: -20, y: 0, z: 0 }, { x: -30, y: 0, z: 25 }],
          T: [{ x: 20, y: 0, z: 0 }],
        },
      };
      const ct = { id: 1, team: 'CT', alive: true, disconnected: false, kills: 2, pos: new THREE.Vector3(-18, 0, -12), inv: {} };
      const t = { id: 2, team: 'T', alive: true, disconnected: false, kills: 2, pos: new THREE.Vector3(40, 0, 40), inv: {} };
      const g = { time: 0, opts: {}, actors: [ct, t], world, map, emit() {}, center() {}, archiveMatch() {} };
      const m = ModesV9.createMode(g, 'domination', {
        targetScore: 100,
        captureRate: 25,
        exitGraceSec: 0.25,
        points: {
          A: { x: -18, y: 0, z: -12 },
          B: { x: 0, y: 0, z: 0 },
          C: { x: 18, y: 0, z: 12 },
        },
      });

      // Capture A halfway (2s * 25%/s = 50%)
      m.tick(2.0);
      const progBeforeContest = m.getPoint('A').progress;

      // Enemy enters A -> CONTESTED -> progress MUST pause!
      t.pos.set(-18, 0, -12);
      m.tick(1.0);
      const contestedFlag = m.getPoint('A').contested;
      const progDuringContest = m.getPoint('A').progress;

      // Enemy leaves A -> delayed exit grace (0.25s) keeps contest for 0.1s, then clears after >0.25s
      t.pos.set(40, 0, 40);
      m.tick(0.1);
      const stillInGrace = m.getPoint('A').contested;
      m.tick(0.3);
      const clearedAfterGrace = !m.getPoint('A').contested;

      // Finish capturing A
      m.tick(3.0);
      const ownerA = m.getPoint('A').owner;

      // Enemy neutralizes A (loss)
      ct.pos.set(-40, 0, -40);
      t.pos.set(-18, 0, -12);
      m.tick(4.5);
      const ownerAfterNeutralize = m.getPoint('A').owner;

      // Verify multi-point score rates: 1pt=+1/s, 2pt=+2.5/s, 3pt=+5/s
      const rates = [0, 1, 2, 3].map(c => m.getScoreRateForCount(c));

      // Safe respawn check: enemy stands at (0,0,0) with LOS to (-20,0,0), must pick shielded (-30,0,25)
      t.pos.set(0, 0, 0);
      const safePos = m.selectSafeSpawn(ct);
      const safetyInfo = m.lastSpawnSafety;

      // Simultaneous target arrival: both teams hold 1 point at 99.5 -> +1.0 in 1s -> exact tie draw!
      m.getPoint('A').owner = 'CT';
      m.getPoint('B').owner = null;
      m.getPoint('C').owner = 'T';
      ct.pos.set(-40, 0, -40);
      t.pos.set(40, 0, 40);
      m.rawScore.CT = 99.5;
      m.rawScore.T = 99.5;
      m.tick(1.0);

      return {
        progBeforeContest,
        contestedFlag,
        progDuringContest,
        stillInGrace,
        clearedAfterGrace,
        ownerA,
        ownerAfterNeutralize,
        rates,
        safePos,
        safetyInfo,
        phase: m.phase,
        winner: m.winner,
        winReason: m.winReason,
      };
    })()`);

    expect(res.progBeforeContest).toBeCloseTo(50);
    expect(res.contestedFlag).toBe(true);
    expect(res.progDuringContest).toBeCloseTo(50);
    expect(res.stillInGrace).toBe(true);
    expect(res.clearedAfterGrace).toBe(true);
    expect(res.ownerA).toBe('CT');
    expect(res.ownerAfterNeutralize).toBeNull();
    expect(res.rates).toEqual([0, 1.0, 2.5, 5.0]);
    expect(res.safePos).toEqual({ x: -30, y: 0, z: 25 });
    expect(res.safetyInfo.safe).toBe(true);
    expect(res.phase).toBe('over');
    expect(res.winner).toBeNull();
    expect(res.winReason).toBe('draw');
  });
});

describe('M04 — Infection Escape (ModeEscape)', () => {
  it('progresses switch -> elevator -> checkpoint -> extract without softlock on activator disconnect/infection and blocks late-join skipping', () => {
    const { run } = createModesEnv();
    const res = run(`(() => {
      const mkActor = (id, isBot) => ({
        id, team: 'CT', isBot, alive: true, disconnected: false, isZombie: false,
        hp: 100, maxHp: 100, pos: new THREE.Vector3(0, 0, 0), inv: {},
      });
      const h1 = mkActor(1, false);
      const h2 = mkActor(2, false);
      const z1 = mkActor(3, true);
      const g = { time: 0, opts: {}, actors: [h1, h2, z1], emit() {}, center() {}, archiveMatch() {} };
      const m = ModesV9.createMode(g, 'escape', {
        setupDur: 0,
        elevatorWaitSec: 5,
        extractHoldSec: 3,
        stages: [
          { id: 's0', type: 'switch', name: '机关门', pos: { x: 0, y: 0, z: 0 }, radius: 3 },
          { id: 's1', type: 'hold_elevator', name: '等电梯', pos: { x: 10, y: 0, z: 0 }, radius: 4, holdSec: 5 },
          { id: 's2', type: 'checkpoint_advance', name: '中继点', pos: { x: 20, y: 0, z: 0 }, radius: 3 },
          { id: 's3', type: 'extract', name: '撤离区', pos: { x: 30, y: 0, z: 0 }, radius: 4, holdSec: 3 },
        ],
      });
      m.startRound();
      m.tick(0.1); // setupDur=0 -> triggers outbreak (z1 bot becomes mother)

      // Anti-skip: h2 tries to trigger stage 2 or walk into stage 3 while at stage 0
      h2.pos.set(30, 0, 0);
      const skipRes = m.tryTriggerStage(h2, 2);
      const barrierBlocked = m.enforceStageBarrier(h2);
      const h2AfterBarrierX = h2.pos.x;

      // Late-joiner spawns at unlocked checkpoint 0, NOT ahead
      const late = mkActor(4, false);
      g.actors.push(late);
      const lateSpawn = m.onLateJoin(late);

      // h1 activates switch -> advances to stage 1 (elevator hold)
      h1.pos.set(0, 0, 0);
      const swRes = m.activateSwitch(h1);
      const stageAfterSwitch = m.currentStage;

      // ANTI-SOFTLOCK: h1 (the activator!) disconnects immediately after activating
      h1.disconnected = true;
      m.onDisconnect(h1);

      // Elevator countdown MUST continue ticking without softlock!
      m.tick(5.1);
      const stageAfterElevator = m.currentStage;

      // Remaining human h2 advances through checkpoint 2 to extraction stage 3
      h2.pos.set(20, 0, 0);
      m.tick(0.1);
      const stageAfterCp = m.currentStage;

      // h2 holds extraction zone for 3s -> CT (humans) win round!
      h2.pos.set(30, 0, 0);
      m.tick(3.1);

      return {
        skipOk: skipRes.ok,
        skipReason: skipRes.reason,
        barrierBlocked,
        h2AfterBarrierX,
        lateSpawnStage: lateSpawn.stageIndex,
        swOk: swRes.ok,
        stageAfterSwitch,
        stageAfterElevator,
        stageAfterCp,
        scoreCT: m.score.CT,
        phase: m.phase,
      };
    })()`);

    expect(res.skipOk).toBe(false);
    expect(res.skipReason).toBe('stage_locked');
    expect(res.barrierBlocked).toBe(true);
    expect(res.h2AfterBarrierX).toBe(0);
    expect(res.lateSpawnStage).toBe(0);
    expect(res.swOk).toBe(true);
    expect(res.stageAfterSwitch).toBe(1);
    expect(res.stageAfterElevator).toBe(2);
    expect(res.stageAfterCp).toBe(3);
    expect(res.scoreCT).toBe(1);
    expect(res.phase).toBe('post');
  });
});

describe('M05 — Prop Hunt (ModePropHunt)', () => {
  it('enforces exact prop dims==collision, blocks wall-clip & out-of-bounds, facing lock, hint whistle, miss penalty, final speedup, and strict anti-leak', () => {
    const { run } = createModesEnv();
    const res = run(`(() => {
      const world = {
        boxes: [
          // Floor slab at y <= 0 (must NOT block standing props)
          { x0: -40, y0: -1, z0: -40, x1: 40, y1: 0, z1: 40 },
          // Solid wall at x in [5, 7], y in [0, 4], z in [-5, 5]
          { x0: 5, y0: 0, z0: -5, x1: 7, y1: 4, z1: 5 },
        ],
      };
      const map = { bounds: { minX: -40, maxX: 40, minY: -2, maxY: 20, minZ: -40, maxZ: 40 } };
      const hunter = { id: 1, team: 'CT', alive: true, disconnected: false, hp: 100, maxHp: 100, yaw: 0, pos: new THREE.Vector3(-10, 0, 0), inv: {} };
      const hider = { id: 2, team: 'T', alive: true, disconnected: false, hp: 100, maxHp: 100, yaw: 1.2, pos: new THREE.Vector3(0, 0, 0), inv: {} };
      const g = { time: 0, opts: {}, actors: [hunter, hider], world, map, emit() {}, playAt() {}, center() {}, archiveMatch() {} };
      const m = ModesV9.createMode(g, 'prophunt', {
        hideDur: 0,
        roundDur: 40,
        finalPhaseSec: 30,
        hintIntervalSec: 20,
        finalHintIntervalSec: 10,
        missPenaltyHp: 15,
      });
      m.startRound();
      m.tick(0.1); // hideDur=0 -> enters live

      // Valid disguise at open position (0,0,0)
      hider.pos.set(0, 0, 0);
      const validDisguise = m.disguiseAs(hider, 'pc_desk');
      const box = m.getPropCollisionBox(hider);
      const dimsMatch =
        Math.abs((box.maxX - box.minX) - ModesV9.PROP_CATALOG.pc_desk.dims.w) < 1e-6 &&
        Math.abs((box.maxY - box.minY) - ModesV9.PROP_CATALOG.pc_desk.dims.h) < 1e-6 &&
        Math.abs((box.maxZ - box.minZ) - ModesV9.PROP_CATALOG.pc_desk.dims.d) < 1e-6;

      // Wall-clip disguise rejected
      hider.pos.set(4.8, 0, 0);
      const clipRes = m.disguiseAs(hider, 'table');

      // Out-of-bounds disguise rejected
      hider.pos.set(39.8, 0, 0);
      const oobRes = m.disguiseAs(hider, 'table');

      // Facing lock preserves yaw while camera turns
      hider.pos.set(0, 0, 0);
      hider.yaw = 0.75;
      const locked = m.toggleLockFacing(hider);
      hider.yaw = 2.5;
      const effYaw = m.getEffectivePropYaw(hider);

      // Hunter miss shot deducts missPenaltyHp
      const miss = m.onHunterMissShot(hunter, { x: 1, y: 1, z: 1 });

      // Speed before vs during final phase (<= 30s remaining) + hint emitted
      const speedNormal = m.getSpeedMultiplier(hunter);
      m.tick(11.0); // now timeLeft ~ 29s -> final phase!
      const isFinal = m.isFinalPhase();
      const speedFinalHunter = m.getSpeedMultiplier(hunter);
      const speedFinalHider = m.getSpeedMultiplier(hider);
      m.tick(10.5); // triggers hint whistle in final phase
      const hintsCount = m.hintsEmitted.length;

      // Strict anti-leak checks (nametag, radar, spectator filter, snapshot redaction)
      const hideFromHunter = m.shouldHideNametag(hunter, hider);
      const hideRadarFromHunter = m.shouldHideRadarDot(hunter, hider);
      const hideFromSpec = m.shouldHideNametag({ id: 99, isSpectator: true }, hider);
      const showToSelf = !m.shouldHideNametag(hider, hider);
      const specFilter = m.getSpectatorFilter({ id: 99, role: 'spec' });
      const specSnap = m.getSnapshot('spec');
      const hiderSnap = m.getSnapshot('hider');

      return {
        validOk: validDisguise.ok,
        dimsMatch,
        clipRes,
        oobRes,
        locked,
        effYaw,
        miss,
        speedNormal,
        isFinal,
        speedFinalHunter,
        speedFinalHider,
        hintsCount,
        hideFromHunter,
        hideRadarFromHunter,
        hideFromSpec,
        showToSelf,
        specFilter,
        specSnapRedacted: specSnap.hidersRedacted && !('hiders' in specSnap),
        hiderSnapHasHiders: !hiderSnap.hidersRedacted && Array.isArray(hiderSnap.hiders),
      };
    })()`);

    expect(res.validOk).toBe(true);
    expect(res.dimsMatch).toBe(true);
    expect(res.clipRes.ok).toBe(false);
    expect(res.clipRes.reason).toBe('clip_wall');
    expect(res.oobRes.ok).toBe(false);
    expect(res.oobRes.reason).toBe('out_of_bounds');
    expect(res.locked).toBe(true);
    expect(res.effYaw).toBeCloseTo(0.75);
    expect(res.miss).toEqual({ applied: true, penaltyHp: 15, hpAfter: 85, died: false });
    expect(res.speedNormal).toBe(1.0);
    expect(res.isFinal).toBe(true);
    expect(res.speedFinalHunter).toBeGreaterThan(1.0);
    expect(res.speedFinalHider).toBeGreaterThan(1.0);
    expect(res.hintsCount).toBeGreaterThanOrEqual(1);
    expect(res.hideFromHunter).toBe(true);
    expect(res.hideRadarFromHunter).toBe(true);
    expect(res.hideFromSpec).toBe(true);
    expect(res.showToSelf).toBe(true);
    expect(res.specFilter.hideHiders).toBe(true);
    expect(res.specFilter.allowedTargets).toBe('hunters_only');
    expect(res.specSnapRedacted).toBe(true);
    expect(res.hiderSnapHasHiders).toBe(true);
  });
});

describe('M06 — Extended Same-Loadout Kits & Infinite-Nades Entertainment Rule', () => {
  it('adds distinct kits without duplicating V8 6 kits, enforces nade_fest01 + MAX_ACTIVE_NADES=12, and preserves V8 mutual exclusion', () => {
    // Server catalog checks
    expect(SANDSTORM_KIT_VERSION).toBe(1);
    expect(SANDSTORM_KIT_VERSION_V9).toBe(2);
    expect(SANDSTORM_MAX_ACTIVE_NADES).toBe(12);

    // V8 calls remain strictly enforced
    expect(sameLoadoutError(true, 1, 'elimination', [])).toBe('');
    expect(sameLoadoutError(true, 2, 'retake', [])).toBeTruthy();
    expect(sameLoadoutError(true, 1, 'elimination', ['randomgun'])).toBeTruthy();
    expect(sameLoadoutError(true, 1, 'elimination', ['sniper'])).toBeTruthy();

    // V9 extended kits require kitVersion=2 and STILL reject forced-weapon mutators!
    expect(sameLoadoutError(true, 2, 'elimination', [], { extendedKits: true })).toBe('');
    expect(sameLoadoutError(true, 1, 'elimination', [], { extendedKits: true })).toBeTruthy();
    expect(sameLoadoutError(true, 2, 'elimination', ['randomgun'], { extendedKits: true })).toBeTruthy();
    expect(sameLoadoutError(true, 2, 'elimination', ['sniper'], { infiniteNades: true })).toBeTruthy();
    expect(
      sameLoadoutError(true, 2, 'elimination', [], { extendedKits: true, selectedKitId: 'nade_fest01' }),
    ).toBeTruthy();
    expect(
      sameLoadoutError(true, 2, 'elimination', [], {
        extendedKits: true,
        infiniteNades: true,
        selectedKitId: 'nade_fest01',
      }),
    ).toBe('');

    const tags = computeRoomActiveRuleTags({
      mode: 'elimination',
      sameLoadout: true,
      extendedKits: true,
      infiniteNades: true,
      maxActiveNades: 12,
    });
    expect(tags).toContain('同装扩展 v2');
    expect(tags).toContain('无限投掷(上限12)');

    // Client VM verification
    const { run } = createModesEnv();
    const clientRes = run(`(() => {
      const cmp = ModesV9.compareExtendedKitsAgainstV8();
      const kitsExtOnly = Object.keys(ModesV9.getCombinedSameLoadoutKits({ extendedKits: true, infiniteNades: false }));
      const kitsWithInf = Object.keys(ModesV9.getCombinedSameLoadoutKits({ extendedKits: true, infiniteNades: true }));

      const a = { id: 1, alive: true, inv: {} };
      const eqAkimbo = ModesV9.equipExtendedSameLoadout(a, { kitId: 'akimbo_smoke01', kitVersion: 2 });
      const akimboCheck = { sec: a.inv.secondary.id, smokes: a.inv.nades.smoke };

      const eqMelee = ModesV9.equipExtendedSameLoadout(a, { kitId: 'melee_taser01', kitVersion: 2 });
      const meleeCheck = { knife: a.inv.knife.id, zeus: !!a.inv.zeus, smoke: a.inv.nades.smoke, flash: a.inv.nades.flash };

      const eqNadeBlocked = ModesV9.equipExtendedSameLoadout(a, { kitId: 'nade_fest01', kitVersion: 2, infiniteNades: false });
      const eqNadeAllowed = ModesV9.equipExtendedSameLoadout(a, { kitId: 'nade_fest01', kitVersion: 2, infiniteNades: true });

      // Infinite nades cap & cooldown
      const allowUnderCap = ModesV9.canSpawnInfiniteNade(11, a, 10.0);
      const blockAtCap = ModesV9.canSpawnInfiniteNade(12, a, 10.0);
      ModesV9.recordInfiniteNadeThrow(a, 10.0);
      const blockCooldown = ModesV9.canSpawnInfiniteNade(2, a, 10.5);
      const allowAfterCooldown = ModesV9.canSpawnInfiniteNade(2, a, 11.5);

      // FunModes.canThrowNade integration
      const gameAtCap = { time: 20, opts: { infiniteNades: true, maxActiveNades: 12 }, grenades: new Array(12).fill({}) };
      const funBlocked = FunModes.canThrowNade(gameAtCap, a);

      // Mutual-exclusion check on client
      const mutBlocked = ModesV9.canUseExtendedSameLoadout('comp', ['randomgun'], { extendedKits: true });
      const mutAllowed = ModesV9.canUseExtendedSameLoadout('comp', ['vampire'], { extendedKits: true });

      return {
        cmp, kitsExtOnly, kitsWithInf,
        eqAkimbo, akimboCheck,
        eqMelee, meleeCheck,
        eqNadeBlocked, eqNadeAllowed,
        allowUnderCap, blockAtCap, blockCooldown, allowAfterCooldown,
        funBlocked, mutBlocked, mutAllowed,
      };
    })()`);

    expect(clientRes.cmp.v8Ids).toHaveLength(6);
    expect(clientRes.cmp.duplicates).toEqual([]);
    expect(clientRes.kitsExtOnly).toContain('akimbo_smoke01');
    expect(clientRes.kitsExtOnly).toContain('melee_taser01');
    expect(clientRes.kitsExtOnly).not.toContain('nade_fest01');
    expect(clientRes.kitsWithInf).toContain('nade_fest01');
    expect(clientRes.eqAkimbo).toBe(true);
    expect(clientRes.akimboCheck).toEqual({ sec: 'elite', smokes: 2 });
    expect(clientRes.eqMelee).toBe(true);
    expect(clientRes.meleeCheck).toEqual({ knife: 'karambit', zeus: true, smoke: 1, flash: 1 });
    expect(clientRes.eqNadeBlocked).toBe(false);
    expect(clientRes.eqNadeAllowed).toBe(true);
    expect(clientRes.allowUnderCap.allowed).toBe(true);
    expect(clientRes.blockAtCap).toEqual({ allowed: false, reason: 'active_cap_reached', cap: 12 });
    expect(clientRes.blockCooldown.allowed).toBe(false);
    expect(clientRes.blockCooldown.reason).toBe('cooldown');
    expect(clientRes.allowAfterCooldown.allowed).toBe(true);
    expect(clientRes.funBlocked).toBe(false);
    expect(clientRes.mutBlocked).toBe(false);
    expect(clientRes.mutAllowed).toBe(true);
  });
});
