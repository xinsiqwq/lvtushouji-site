import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
    _dump: () => Object.fromEntries(map.entries()),
  };
}

function loadScripts(files: string[], extraCtx: Record<string, unknown> = {}) {
  const storage = createMemoryStorage((extraCtx._initialStorage as Record<string, string>) || {});
  const ctxObj: Record<string, unknown> = {
    console,
    performance: { now: () => 1000 },
    localStorage: storage,
    Settings: { data: {}, save() {} },
    ...extraCtx,
  };
  ctxObj.window = ctxObj;
  ctxObj.globalThis = ctxObj;
  const ctx = vm.createContext(ctxObj);
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    vm.runInContext(src, ctx, { filename: file });
  }
  return { ctx: ctx as Record<string, any>, storage };
}

describe('Batch 3 R01 — RoundReplay timeline, visibility gate & round/half/matchGen isolation', () => {
  it('records movement/shots/kills/pickups/nades/C4/outcome and supports play/pause/seek/jumpKeyframe', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/replay-timeline.js']);
    const RR = ctx.RoundReplay;

    RR.beginMatch({ matchId: 'm1', matchGen: 1, mapId: 'dust', modeId: 'comp' });
    RR.beginRound({
      matchGen: 1,
      round: 1,
      half: 1,
      mapId: 'dust',
      startTime: 10,
      actors: [
        { id: 1, name: 'Alpha', team: 'CT' },
        { id: 2, name: 'Bravo', team: 'T' },
      ],
    });

    RR.recordSample(
      {
        time: 10.0,
        actors: [
          { id: 1, name: 'Alpha', team: 'CT', pos: { x: 0, y: 0, z: 0 }, yaw: 0, alive: true, hp: 100 },
          { id: 2, name: 'Bravo', team: 'T', pos: { x: 20, y: 0, z: 10 }, yaw: Math.PI, alive: true, hp: 100, spottedBy: { CT: false, T: true } },
        ],
      },
      { force: true },
    );
    RR.recordSample(
      {
        time: 15.0,
        actors: [
          { id: 1, name: 'Alpha', team: 'CT', pos: { x: 5, y: 0, z: 4 }, yaw: 0.4, alive: true, hp: 100 },
          { id: 2, name: 'Bravo', team: 'T', pos: { x: 12, y: 0, z: 6 }, yaw: 2.8, alive: true, hp: 80, spottedBy: { CT: true, T: true } },
        ],
      },
      { force: true },
    );

    RR.recordEvent({ type: 'pickup', t: 2.0, actorId: 1, actorName: 'Alpha', team: 'CT', pos: { x: 2, y: 0, z: 1 }, weaponId: 'ak47' });
    RR.recordEvent({ type: 'nade_throw', t: 3.5, actorId: 2, actorName: 'Bravo', team: 'T', pos: { x: 16, y: 0, z: 8 }, nadeType: 'smoke' });
    RR.recordEvent({ type: 'nade_detonate', t: 5.0, actorId: 2, actorName: 'Bravo', team: 'T', pos: { x: 10, y: 0, z: 5 }, nadeType: 'smoke', visibleToTeams: ['CT', 'T'] });
    RR.recordEvent({ type: 'c4_plant', t: 8.0, actorId: 2, actorName: 'Bravo', team: 'T', pos: { x: 11, y: 0, z: 5 }, site: 'A', visibleToTeams: ['CT', 'T'] });
    RR.recordEvent({ type: 'kill', t: 11.2, actorId: 1, actorName: 'Alpha', team: 'CT', targetId: 2, targetName: 'Bravo', targetTeam: 'T', pos: { x: 6, y: 0, z: 4 }, toPos: { x: 12, y: 0, z: 6 }, visibleToTeams: ['CT', 'T'] });
    RR.recordEvent({ type: 'c4_defuse', t: 16.5, actorId: 1, actorName: 'Alpha', team: 'CT', pos: { x: 11, y: 0, z: 5 }, site: 'A', visibleToTeams: ['CT', 'T'] });
    RR.endRound({ matchGen: 1, round: 1, half: 1, winner: 'CT', reason: 'defuse', mvpId: 1, mvpName: 'Alpha', score: { CT: 1, T: 0 }, timeSec: 17.0 });

    expect(RR.listRounds()).toHaveLength(1);
    expect(RR.play()).toBe(true);
    expect(RR.step(4.2)).toBeCloseTo(4.2, 2);
    expect(RR.pause()).toBe(true);
    expect(RR.step(2.0)).toBeCloseTo(4.2, 2);

    // 关键帧跳转（前进 / 后退）
    const kf1 = RR.jumpKeyframe(1, { viewerTeam: 'CT', matchOver: true });
    expect(kf1).toBe(5.0);
    const kf2 = RR.jumpKeyframe(1, { viewerTeam: 'CT', matchOver: true });
    expect(kf2).toBe(8.0);
    const kf3 = RR.jumpKeyframe(1, { viewerTeam: 'CT', matchOver: true });
    expect(kf3).toBe(11.2);
    const kfBack = RR.jumpKeyframe(-1, { viewerTeam: 'CT', matchOver: true });
    expect(kfBack).toBe(8.0);
    expect(RR.seek(15)).toBe(15);
  });

  it('strictly hides unspotted enemy trajectories mid-match and opens full trajectories post-match', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/replay-timeline.js']);
    const RR = ctx.RoundReplay;
    RR.beginMatch({ matchId: 'm-fog', matchGen: 2, mapId: 'dust', modeId: 'comp' });
    RR.beginRound({ matchGen: 2, round: 1, half: 1, startTime: 0 });
    RR.recordSample(
      {
        t: 0,
        actors: [
          { id: 1, name: 'CT1', team: 'CT', pos: { x: 0, y: 0, z: 0 }, alive: true, spottedBy: { CT: true, T: false } },
          { id: 2, name: 'T1', team: 'T', pos: { x: 30, y: 0, z: 30 }, alive: true, spottedBy: { CT: false, T: true } },
        ],
      },
      { force: true },
    );
    RR.recordEvent({ type: 'nade_throw', t: 1.0, actorId: 2, actorName: 'T1', team: 'T', pos: { x: 29, y: 0, z: 29 }, nadeType: 'flash', visibleToTeams: ['T'] });

    // 局内：CT 绝对不能看到未点亮的 T1 位置/轨迹/私密投掷事件
    const liveFrame = RR.getFrameAt(1.0, { viewerId: 1, viewerTeam: 'CT', matchOver: false });
    expect(liveFrame.visibilityMode).toBe('viewer_fog');
    expect(liveFrame.visibilityLabel).toBe('本人合法视野（局内）');
    expect(liveFrame.actors.map((a: any) => a.id)).toEqual(['1']);
    expect(liveFrame.trails['2']).toBeUndefined();
    expect(liveFrame.events.some((e: any) => e.type === 'nade_throw')).toBe(false);

    // 赛后：开放双方完整轨迹与全部事件
    RR.setMatchOver(true);
    const postFrame = RR.getFrameAt(1.0, { viewerId: 1, viewerTeam: 'CT' });
    expect(postFrame.visibilityMode).toBe('full_postmatch');
    expect(postFrame.visibilityLabel).toBe('双方完整轨迹（赛后）');
    expect(postFrame.actors.map((a: any) => a.id)).toEqual(['1', '2']);
    expect(postFrame.trails['2']).toHaveLength(1);
    expect(postFrame.events.some((e: any) => e.type === 'nade_throw')).toBe(true);
  });

  it('isolates rounds across half-time side-swaps and matchGen reconnects without mixing', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/replay-timeline.js']);
    const RR = ctx.RoundReplay;
    RR.beginMatch({ matchId: 'm-iso', matchGen: 10, mapId: 'dust', modeId: 'comp' });
    RR.beginRound({ matchGen: 10, round: 1, half: 1, startTime: 0 });
    RR.recordEvent({ type: 'kill', t: 3.0, matchGen: 10, round: 1, half: 1, actorId: 1, team: 'CT', targetId: 2, targetTeam: 'T' });
    // 半场换边，same round number in half 2 or next round
    RR.beginRound({ matchGen: 10, round: 1, half: 2, startTime: 100 });
    // 尝试将 half=1 的延迟事件写入当前 half=2，必须写入对应 key 或被拦截，绝不混入 half=2
    RR.recordEvent({ type: 'kill', t: 4.0, matchGen: 10, round: 1, half: 2, actorId: 1, team: 'T', targetId: 2, targetTeam: 'CT' });
    // 尝试将旧 matchGen=9 事件写入，直接拒绝
    expect(RR.recordEvent({ type: 'kill', t: 5.0, matchGen: 9, round: 1, half: 2, actorId: 9, team: 'T', targetId: 2 })).toBe(false);

    const h1 = RR.getFrameAt(10, { roundKey: '10|1|1', matchOver: true });
    const h2 = RR.getFrameAt(10, { roundKey: '10|2|1', matchOver: true });
    expect(h1.events).toHaveLength(1);
    expect(h1.events[0].team).toBe('CT');
    expect(h2.events).toHaveLength(1);
    expect(h2.events[0].team).toBe('T');

    // 重连新 matchGen=11 清空旧对局记录
    RR.onReconnect({ matchGen: 11, round: 3, half: 1, mapId: 'dust' });
    expect(RR.listRounds().map((r: any) => r.key)).toEqual(['11|1|3']);
  });

  it('safely calls real Actor-style eyePos(out = this._eye) { return out.set(...) } without throwing during LOS visibility & dropped C4 checks', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/replay-timeline.js']);
    const RR = ctx.RoundReplay;
    RR.beginMatch({ matchId: 'm-eye', matchGen: 12, mapId: 'dust', modeId: 'comp' });
    RR.beginRound({ matchGen: 12, round: 1, half: 1, startTime: 0 });

    const mkVec = (x = 0, y = 0, z = 0) => ({
      x, y, z,
      set(nx: number, ny: number, nz: number) { this.x = nx; this.y = ny; this.z = nz; return this; },
    });
    const makeActor = (id: number, team: string, x: number, z: number) => ({
      id,
      name: team + id,
      team,
      alive: true,
      hp: 100,
      pos: mkVec(x, 0, z),
      _eye: mkVec(),
      eyePos(out?: any) {
        const target = out === undefined ? this._eye : out;
        return target.set(this.pos.x, this.pos.y + 1.62, this.pos.z);
      },
    });

    const ct = makeActor(1, 'CT', 0, 0);
    const t = makeActor(2, 'T', 10, 0);
    const losPairs: Array<[any, any]> = [];
    const ok = RR.recordSample(
      {
        time: 1.0,
        actors: [ct, t],
        mode: { bomb: { dropped: true, planted: false, pos: mkVec(5, 0, 0), timer: 40 } },
        visible(a: any, b: any) {
          losPairs.push([a, b]);
          return true;
        },
      },
      { force: true },
    );
    expect(ok).toBe(true);
    expect(losPairs.length).toBeGreaterThanOrEqual(2);
    const liveFrame = RR.getFrameAt(1.0, { viewerId: 1, viewerTeam: 'CT', matchOver: false });
    expect(liveFrame.actors.map((a: any) => a.id)).toEqual(['1', '2']);
    expect(liveFrame.bomb).toBeTruthy();
  });
});

describe('Batch 3 R02 — Utility Contribution Telemetry', () => {
  it('deduplicates flash per victim per utility instance, attributes post-death damage, tracks team vs enemy & fire extinguish, and syncs Host->Guest identically', () => {
    const { ctx: hostCtx } = loadScripts(['public/sandstorm/js/replay-timeline.js']);
    const { ctx: guestCtx } = loadScripts(['public/sandstorm/js/replay-timeline.js']);
    const hostU = hostCtx.RoundReplay.Utility;
    const guestU = guestCtx.RoundReplay.Utility;

    hostU.reset(5);
    const f1 = hostU.nextInstanceId('flash');
    // 同一颗闪光命中敌方2号两次 -> 去重只计 1 人，有效时长取最大值
    expect(hostU.recordFlash({ utilId: f1, throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 2, victimTeam: 'T', blindSec: 2.1, isEnemy: true })).toBe(true);
    expect(hostU.recordFlash({ utilId: f1, throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 2, victimTeam: 'T', blindSec: 2.4, isEnemy: true })).toBe(false);
    // 同一颗闪光误闪队友 3 号
    expect(hostU.recordFlash({ utilId: f1, throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 3, victimTeam: 'CT', blindSec: 1.5, isEnemy: false })).toBe(true);
    // 自闪不计入
    expect(hostU.recordFlash({ utilId: f1, throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 1, victimTeam: 'CT', blindSec: 3.0, isEnemy: false })).toBe(false);

    // 投掷者阵亡后（throwerAlive: false）燃烧弹与手雷伤害依然归属原投掷者
    const m1 = hostU.nextInstanceId('molotov');
    const he1 = hostU.nextInstanceId('he');
    expect(hostU.recordDamage({ utilId: m1, nadeType: 'molotov', throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 2, victimTeam: 'T', damage: 34, isEnemy: true, throwerAlive: false, hitEventId: 101 })).toBe(true);
    // 相同 hitEventId 去重
    expect(hostU.recordDamage({ utilId: m1, nadeType: 'molotov', throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 2, victimTeam: 'T', damage: 34, isEnemy: true, throwerAlive: false, hitEventId: 101 })).toBe(false);
    expect(hostU.recordDamage({ utilId: he1, nadeType: 'he', throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 2, victimTeam: 'T', damage: 68, isEnemy: true, throwerAlive: false, hitEventId: 102 })).toBe(true);
    expect(hostU.recordDamage({ utilId: he1, nadeType: 'he', throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', victimId: 3, victimTeam: 'CT', damage: 22, isEnemy: false, throwerAlive: false, hitEventId: 103 })).toBe(true);

    // 烟雾灭火按 (smokeUtilId, fireId) 去重
    const sm1 = hostU.nextInstanceId('smoke');
    expect(hostU.recordFireExtinguished({ utilId: sm1, throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', fireId: 'fire_9' })).toBe(true);
    expect(hostU.recordFireExtinguished({ utilId: sm1, throwerId: 1, throwerName: 'P1', throwerTeam: 'CT', fireId: 'fire_9' })).toBe(false);

    const expected = {
      actorId: '1',
      name: 'P1',
      team: 'CT',
      enemiesFlashed: 1,
      enemyBlindSec: 2.4,
      teamFlashed: 1,
      teamBlindSec: 1.5,
      heDamageEnemy: 68,
      heDamageTeam: 22,
      mollyDamageEnemy: 34,
      mollyDamageTeam: 0,
      firesExtinguished: 1,
    };
    expect(hostU.getPlayerStats(1)).toEqual(expected);

    // Host -> Guest 同步后数字 100% 一致
    const payload = hostU.exportSyncPayload();
    expect(guestU.applySyncPayload(payload)).toBe(true);
    expect(guestU.getPlayerStats(1)).toEqual(expected);
  });
});

describe('Batch 3 R03, R04, R05 & C04 — AchievementsV9 badges, rules, persistence & catalogs', () => {
  it('R03: strictly distinguishes throughSmoke vs flashedKill, merges multi-badges on single kill, and guards spectator/replay', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/achievements-v9.js']);
    const A = ctx.AchievementsV9;

    const smokeOnly = A.buildKillBadges({ throughSmoke: true, flashedKill: false, jumpShot: true, hs: true });
    expect(smokeOnly.badgeKeys).toContain('throughSmoke');
    expect(smokeOnly.badgeKeys).not.toContain('flashedKill');
    expect(smokeOnly.badgeKeys).toContain('jumpShot');
    expect(smokeOnly.badgeKeys).toContain('headshot');
    expect(smokeOnly.badges.every((b: any) => typeof b.svg === 'string' && b.svg.includes('<svg'))).toBe(true);

    const blindOnly = A.buildKillBadges({ throughSmoke: false, flashedKill: true, knifeKill: true });
    expect(blindOnly.badgeKeys).toContain('flashedKill');
    expect(blindOnly.badgeKeys).not.toContain('throughSmoke');
    expect(blindOnly.badgeKeys).toContain('knifeKill');

    const nadeKill = A.buildKillBadges({ weaponId: 'he', weaponType: 'grenade' });
    expect(nadeKill.badgeKeys).toContain('grenadeKill');

    // 旁观、回放、训练模式严禁发奖
    expect(A.canAwardInContext({ modeId: 'comp', isSpectator: true })).toBe(false);
    expect(A.canAwardInContext({ modeId: 'comp', isReplay: true })).toBe(false);
    expect(A.canAwardInContext({ modeId: 'comp', isKillcam: true })).toBe(false);
    expect(A.canAwardInContext({ modeId: 'range' })).toBe(false);
    expect(A.canAwardInContext({ modeId: 'parkour' })).toBe(false);
    expect(A.canAwardInContext({ modeId: 'retake', isTraining: true })).toBe(false);
    expect(A.canAwardInContext({ modeId: 'comp' })).toBe(true);
  });

  it('R04: enforces exact RULES thresholds for all 6 new achievements and excludes late first blood, suicides, training & duplicates', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/achievements-v9.js']);
    const A = ctx.AchievementsV9;
    expect(A.RULES.lightning_first_blood.maxElapsedAfterFreezeSec).toBe(12);
    expect(A.RULES.deadeye_triple.minAccuracy).toBe(0.75);
    expect(A.RULES.deadeye_triple.minRoundKills).toBe(3);

    // 场景 1：首杀发生在冻结结束后 15s -> 不能获得 lightning_first_blood
    A.beginRound({
      matchId: 'm1',
      round: 1,
      modeId: 'comp',
      actors: [
        { id: 1, team: 'CT', alive: true, isPlayer: true },
        { id: 2, team: 'T', alive: true },
        { id: 3, team: 'T', alive: true },
        { id: 4, team: 'T', alive: true },
      ],
    });
    A.onFreezeEnd(10);
    const lateFb = A.onKill({
      matchId: 'm1', round: 1, eventId: 1, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: true, isLocalPlayer: true,
      victimId: 2, victimTeam: 'T', isEnemy: true, timeSec: 25.0,
    });
    expect(lateFb.achievements.map((x: any) => x.id)).not.toContain('lightning_first_blood');

    // 重复 eventId 直接拦截
    const dupKill = A.onKill({
      matchId: 'm1', round: 1, eventId: 1, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: true, isLocalPlayer: true,
      victimId: 2, victimTeam: 'T', isEnemy: true, timeSec: 12.0,
    });
    expect(dupKill.allowed).toBe(false);

    // 场景 2：1v3 残局 + 闪电首杀(<=12s) + 3 爆头(死亡艺术) + 高命中(弹无虚发) + 绝境翻盘 + 一夫当关合并
    A.beginRound({
      matchId: 'm1',
      round: 2,
      modeId: 'comp',
      actors: [
        { id: 1, team: 'CT', alive: true, isPlayer: true },
        { id: 2, team: 'T', alive: true },
        { id: 3, team: 'T', alive: true },
        { id: 4, team: 'T', alive: true },
      ],
    });
    A.onFreezeEnd(100);
    A.onShot(1, { hit: true, hs: true, eventId: 10 });
    const k1 = A.onKill({
      matchId: 'm1', round: 2, eventId: 11, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: true, isLocalPlayer: true,
      victimId: 2, victimTeam: 'T', isEnemy: true, hs: true, timeSec: 108.5,
    });
    expect(k1.achievements.map((x: any) => x.id)).toContain('lightning_first_blood');

    A.onShot(1, { hit: true, hs: true, eventId: 12 });
    A.onKill({
      matchId: 'm1', round: 2, eventId: 13, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: true, isLocalPlayer: true,
      victimId: 3, victimTeam: 'T', isEnemy: true, hs: true, timeSec: 112.0,
    });

    A.onShot(1, { hit: true, hs: true, eventId: 14 });
    const k3 = A.onKill({
      matchId: 'm1', round: 2, eventId: 15, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: true, isLocalPlayer: true,
      victimId: 4, victimTeam: 'T', isEnemy: true, hs: true, timeSec: 115.0,
    });
    const k3Ids = k3.achievements.map((x: any) => x.id);
    expect(k3Ids).toContain('art_of_death');
    expect(k3Ids).toContain('deadeye_triple');
    // 敌方共 3 人且全由 1 号终结 -> 全员灭队 (敌方全歼)，但不是单局五杀 (5K)
    expect(k3Ids).toContain('team_wipe');
    expect(k3Ids).not.toContain('pentakill_5k');

    const re = A.onRoundEnd({
      matchId: 'm1',
      round: 2,
      modeId: 'comp',
      winner: 'CT',
      reason: 'elim',
      localPlayerId: 1,
      actors: [
        { id: 1, team: 'CT', alive: true, isPlayer: true },
        { id: 2, team: 'T', alive: false },
        { id: 3, team: 'T', alive: false },
        { id: 4, team: 'T', alive: false },
      ],
    });
    const reIds = re.localEarned.map((x: any) => x.id);
    expect(reIds).toContain('one_vs_three');
    expect(reIds).toContain('clutch_win');
    expect(re.combinedDisplay).toContain('一夫当关');
    expect(re.combinedDisplay).toContain('绝境翻盘');

    // 场景 3：同归于尽（阵亡后 HE/燃烧弹击杀敌方），且严格排除自杀
    A.beginRound({ matchId: 'm1', round: 3, modeId: 'comp' });
    const suicideRes = A.onKill({
      matchId: 'm1', round: 3, eventId: 20, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: false, isLocalPlayer: true,
      victimId: 1, victimTeam: 'CT', isEnemy: false, weaponId: 'he',
    });
    expect(suicideRes.allowed).toBe(false);

    const afterRes = A.onKill({
      matchId: 'm1', round: 3, eventId: 21, modeId: 'comp',
      killerId: 1, killerTeam: 'CT', killerAlive: false, isLocalPlayer: true,
      victimId: 2, victimTeam: 'T', isEnemy: true, weaponId: 'molotov',
    });
    expect(afterRes.achievements.map((x: any) => x.id)).toContain('afterlife_util');
  });

  it('R05 & C04: distinguishes 5K vs Team Wipe in names, migrates legacy career data, persists guest localStorage & enforces cosmetic unlocks', () => {
    const legacyCareer = JSON.stringify({
      kills: 120,
      headshots: 44,
      mvps: 2,
      weapons: { knife: 5, karambit: 3, he: 4, molotov: 2 },
    });
    const { ctx, storage } = loadScripts(['public/sandstorm/js/achievements-v9.js'], {
      _initialStorage: { sandstorm_career_v1: legacyCareer },
    });
    const A = ctx.AchievementsV9;

    // 命名口径清晰区分 5K vs 全员灭队
    expect(A.CATALOG_MAP.pentakill_5k.name).toBe('单局五杀 (5K)');
    expect(A.CATALOG_MAP.team_wipe.name).toBe('全员灭队 (敌方全歼)');

    // 历史战绩无损迁移
    const col = A.getCareerCollection();
    expect(col.dogtagCounts.headshot).toBe(44);
    expect(col.dogtagCounts.knifeKill).toBe(8);
    expect(col.dogtagCounts.grenadeKill).toBe(6);

    // 触发极限拆除并持久化到 localStorage
    A.beginRound({ matchId: 'm2', round: 4, modeId: 'comp' });
    const defRes = A.onDefuse({ matchId: 'm2', round: 4, eventId: 50, modeId: 'comp', actorId: 1, isLocalPlayer: true, remainingSec: 0.42 });
    expect(defRes.achievements.map((x: any) => x.id)).toContain('clutch_defuse');
    expect(storage.getItem(A.STORAGE_KEY)).toContain('clutch_defuse');

    // C04 军牌样式与 MVP 音乐盒目录与解锁/装备/静音持久化
    expect(A.DOGTAG_STYLES.map((s: any) => s.id)).toEqual([
      'tactical_steel',
      'obsidian_gold',
      'crimson_carbon',
      'arctic_titanium',
      'neon_pulse',
    ]);
    expect(A.MVP_MUSIC_KITS.map((k: any) => k.id)).toEqual([
      'default_sandstorm',
      'synth_overdrive',
      'desert_brass',
      'cyber_pulse',
      'orchestral_valor',
      'silent_kit',
    ]);

    // 拥有 120 击杀 + 2 MVP + clutch_defuse -> arctic_titanium / obsidian_gold / desert_brass / cyber_pulse 应解锁，neon_pulse 未解锁
    expect(A.setEquippedDogtagStyle('arctic_titanium')).toBe(true);
    expect(A.getEquippedDogtagStyle()).toBe('arctic_titanium');
    expect(A.setEquippedDogtagStyle('neon_pulse')).toBe(false);
    expect(A.setEquippedMvpMusicKit('desert_brass')).toBe(true);
    expect(A.getEquippedMvpMusicKit()).toBe('desert_brass');
    expect(A.setMvpMusicMuted(true)).toBe(true);
    expect(A.isMvpMusicMuted()).toBe(true);

    // 重载后游客本地状态完整保留
    const reloaded = A.reloadFromStorage();
    expect(reloaded.counts.clutch_defuse).toBe(1);
    expect(reloaded.dogtagStyle).toBe('arctic_titanium');
    expect(reloaded.mvpMusicKit).toBe('desert_brass');
    expect(reloaded.mvpMusicMute).toBe(true);
  });

  it('excludes RetakeEditor training from formal career & achievements via hook', () => {
    const { ctx } = loadScripts(['public/sandstorm/js/achievements-v9.js'], {
      RetakeEditor: {
        shouldExcludeFromFormalStats: () => true,
      },
    });
    const A = ctx.AchievementsV9;
    expect(A.canAwardInContext({ modeId: 'retake', game: { mode: { id: 'retake' } } })).toBe(false);
  });

  it('C04: accepts snake_case cosmetic kind aliases (mvp_music, mvp_music_kit, dogtag_style) in AchievementsV9 & SandstormAccount', () => {
    const { ctx } = loadScripts([
      'public/sandstorm/js/achievements-v9.js',
      'public/sandstorm/js/account.js',
    ]);
    const A = ctx.AchievementsV9;
    const Acc = vm.runInContext('SandstormAccount', ctx);

    expect(A.isCosmeticUnlocked('mvp_music', 'default_sandstorm')).toBe(true);
    expect(A.isCosmeticUnlocked('mvp_music_kit', 'synth_overdrive')).toBe(true);
    expect(A.isCosmeticUnlocked('mvp_music', 'silent_kit')).toBe(true);
    expect(A.isCosmeticUnlocked('mvp_music', 'orchestral_valor')).toBe(false);
    expect(A.isCosmeticUnlocked('dogtag_style', 'tactical_steel')).toBe(true);
    expect(A.isCosmeticUnlocked('dogtag_style', 'neon_pulse')).toBe(false);

    expect(Acc.isItemUnlocked('mvp_music', 'default_sandstorm')).toBe(true);
    expect(Acc.isItemUnlocked('mvp_music_kit', 'synth_overdrive')).toBe(true);
    expect(Acc.isItemUnlocked('dogtag_style', 'tactical_steel')).toBe(true);
    expect(Acc.isItemUnlocked('dogtag_style', 'neon_pulse')).toBe(false);
  });

  it('integrates RetakeEditor object nades, lo.defuser, active weapon switch, retry ctx, KeyN fallback & HUD.onAchievement metadata in game.js', () => {
    const gameSrc = fs.readFileSync('public/sandstorm/js/game.js', 'utf8');
    expect(gameSrc).toContain('lo.defuser != null');
    expect(gameSrc).toContain("typeof lo.nades === 'object'");
    expect(gameSrc).toContain("actor.switchTo(actor.inv.primary ? 'primary'");
    expect(gameSrc).toContain('window.RetakeEditor.retrySame({ map: this.map, world: this.world })');
    expect(gameSrc).toContain('window.RetakeEditor.rerandomize({ map: this.map, world: this.world })');
    expect(gameSrc).toContain('if ((!res || res.ok === false) && this.mode.rethrowLastNade)');
    expect(gameSrc).toContain('matchId: this.matchId');
    expect(gameSrc).toContain('desc: aMeta.desc');
    expect(gameSrc).toContain('desc: reRes.localEarned[0].desc');
  });
});
