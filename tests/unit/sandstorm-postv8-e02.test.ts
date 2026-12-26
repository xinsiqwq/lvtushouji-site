import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function createE02Vm() {
  const hudEvents: Array<{ kind: string; value: unknown }> = [];
  const disposedMeshes: unknown[] = [];

  const skinList = ['default', 'hyper_beast', 'asiimov', 'dragon_lore'];
  const sandbox: Record<string, unknown> = {
    console,
    performance: { now: () => 1000 },
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    HUD: {
      setPrompt(text: string) {
        hudEvents.push({ kind: 'prompt', value: text });
      },
      setContextTarget(target: unknown) {
        hudEvents.push({ kind: 'contextTarget', value: target });
      },
      hideDeath() {},
      openBuy() {},
      moneyFlash() {},
      center() {},
      killfeed() {},
    },
    Sound: {
      play() {},
      has: () => false,
      stopAll() {},
    },
    Effects: {
      clearRound() {},
      clearAll() {},
      smokes: [],
      getSmokes: () => [],
      smoke: () => ({ life: 18, t: 0 }),
      fire: () => ({}),
    },
    Settings: {
      data: {
        specFirstPerson: true,
        autoOpenBuy: false,
        autoReload: true,
        scopeMode: 'toggle',
      },
    },
    Skins: {
      indexOf(id: string) {
        const idx = skinList.indexOf(id || 'default');
        return idx >= 0 ? idx : 0;
      },
      byIndex(i: number) {
        return skinList[i] || 'default';
      },
    },
    Input: {
      codeFor: () => 'KeyE',
      bindPressed: () => false,
    },
    formatKeyCode: () => 'E',
    __hudEvents: hudEvents,
    __disposedMeshes: disposedMeshes,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const rel of ['lib/three.min.js', 'js/core.js', 'js/weapons.js', 'js/actor.js', 'js/world.js', 'js/game.js', 'js/net.js']) {
    const code = fs.readFileSync(path.join(SANDSTORM_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }

  // Provide lightweight Models stub using real THREE.Object3D + tracking disposeObject calls
  vm.runInContext(
    `
    var Models = {
      thirdPerson(id, skinId) {
        const group = new THREE.Object3D();
        group.userData = { weaponId: id, skinId: skinId || 'default' };
        return { group };
      },
      disposeObject(obj) {
        __disposedMeshes.push(obj);
      },
      Humanoid: class FakeHumanoid {
        constructor() {
          this.root = new THREE.Object3D();
          this.hips = new THREE.Object3D();
          this.gunMount = new THREE.Object3D();
          this.root.add(this.hips);
          this.root.add(this.gunMount);
          this.skeleton = { update() {} };
        }
        setWeapon() {}
        update() {}
      },
    };

    function makeGameHarness(opts = {}) {
      const round = opts.round ?? 1;
      const world = new World();
      world.pointSolid = () => false;
      world.clear = () => true;
      world.surfaceTop = () => 0;
      const events = [];
      const g = Object.assign(Object.create(Game.prototype), {
        time: 10,
        client: !!opts.client,
        matchId: opts.matchId ?? 'match-e02',
        combatSeq: 0,
        scene: new THREE.Scene(),
        world,
        actors: [],
        timers: [],
        grenades: [],
        fires: [],
        decoys: [],
        decoyBlips: [],
        pings: [],
        drops: [],
        ragdolls: [],
        mut: {},
        opts: {},
        mode: { id: 'comp', round, phase: 'live', score: { CT: 0, T: 0 }, clearMesh() {} },
        emit(ev) {
          events.push(JSON.parse(JSON.stringify(ev)));
          if (this.net && this.net.host) this.net.emit(ev);
        },
        clearHudLog() { __hudEvents.length = 0; },
      });
      g._dropSeq = 0;
      g._dropVer = 0;
      g._dropRound = round;
      g._dropFullVer = -1;
      g._dropFullSeq = 0;
      g._dropFullHasSeq = false;
      g._dropEventVer = -1;
      g._removedDrops = new Map();
      return { g, events };
    }

    function makeActor(g, team = 'CT', opts = {}) {
      const a = new Actor(g, { team, isPlayer: !!opts.isPlayer, remote: !!opts.remote, pid: opts.pid });
      a.alive = true;
      a.onGround = true;
      a.pos.set(opts.x || 0, 0, opts.z || 0);
      a.skinOf = (wid) => (opts.skins && opts.skins[wid]) || 'default';
      a.sfx = () => {};
      g.actors.push(a);
      if (opts.isPlayer) g.player = a;
      return a;
    }
    `,
    ctx,
    { filename: 'e02-harness.js' },
  );

  return {
    run: <T = unknown>(code: string): T => vm.runInContext(code, ctx) as T,
    hudEvents,
    disposedMeshes,
  };
}

describe('E02 Reconnect Drop-ID Set Reconciliation & Ghost Drop Cleanup', () => {
  it('emits full authoritative drop metadata (fullDrops, dropIds, dropVer, dropSeq, round) in worldSnapshot', () => {
    const { run } = createE02Vm();
    const res = run<{
      snap1: Record<string, unknown>;
      snap1Dup: Record<string, unknown>;
      snap2: Record<string, unknown>;
      events: Array<Record<string, unknown>>;
    }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 2 });
      const a = makeActor(host, 'CT', { isPlayer: true, skins: { awp: 'dragon_lore' } });
      const ak = new WeaponInst('ak47'); ak.mag = 12; ak.reserve = 60;
      const awp = new WeaponInst('awp'); awp.mag = 3; awp.reserve = 10;
      host.dropWeapon(a, ak);
      host.dropWeapon(a, awp);
      host.dropWeapon(a, null, true);
      const snap1 = JSON.parse(JSON.stringify(host.worldSnapshot()));
      const snap1Dup = JSON.parse(JSON.stringify(host.worldSnapshot()));
      host.removeDrop(0);
      const snap2 = JSON.parse(JSON.stringify(host.worldSnapshot()));
      return { snap1, snap1Dup, snap2, events };
    })()`);

    expect(res.snap1.fullDrops).toBe(true);
    expect(res.snap1.round).toBe(2);
    expect(res.snap1.dropIds).toEqual([1, 2, 3]);
    expect(res.snap1.dropSeq).toBe(3);
    expect(res.snap1.dropVer).toBe(3);
    // Repeated snapshots without mutation are pure and keep identical version
    expect(res.snap1Dup.dropVer).toBe(3);
    expect(res.snap1Dup.dropIds).toEqual([1, 2, 3]);
    // After removeDrop(0), dropVer advances monotonically while dropSeq preserves high-water mark
    expect(res.snap2.fullDrops).toBe(true);
    expect(res.snap2.dropIds).toEqual([2, 3]);
    expect(res.snap2.dropSeq).toBe(3);
    expect(res.snap2.dropVer).toBe(4);
    expect(res.events.map((e) => [e.t, e.n, e.round, e.dropVer])).toEqual([
      ['drop', 1, 2, 1],
      ['drop', 2, 2, 2],
      ['drop', 3, 2, 3],
      ['undrop', 1, 2, 4],
    ]);
  });

  it('cleans ghost drops (scene mesh, disposal, logical state, contextTarget) after missed undrop on reconnect', () => {
    const { run, hudEvents } = createE02Vm();
    const res = run<{
      beforeIds: number[];
      beforeSceneCount: number;
      beforeCtx: Record<string, unknown> | null;
      afterIds: number[];
      afterNetIds: number[];
      afterSceneCount: number;
      afterCtx: Record<string, unknown> | null;
      disposedGhost1: boolean;
      disposedGhost3: boolean;
      keptMesh2Same: boolean;
      drop2Ammo: [number, number, boolean];
      drop4AmmoAndSkin: [number, number, string];
      defusePreserved: boolean;
      validDropCtxPreserved: boolean;
    }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 1 });
      const ha = makeActor(host, 'CT', { isPlayer: true, skins: { awp: 'dragon_lore', famas: 'asiimov' } });

      const ak = new WeaponInst('ak47'); ak.mag = 19; ak.reserve = 60;
      const famas = new WeaponInst('famas'); famas.mag = 0; famas.reserve = 24; famas.burst = true;
      host.dropWeapon(ha, ak);     // nid 1 (will be picked up while client is disconnected)
      host.dropWeapon(ha, famas);  // nid 2 (stays on ground)
      host.dropWeapon(ha, null, true); // nid 3 (C4, picked up while client is disconnected)

      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const ca = makeActor(client, 'CT', { isPlayer: true });
      ca.inv.primary = new WeaponInst('m4a4');
      const net = client.net = new NetClient({ id: 2 });
      net.g = client;

      // Client receives initial 3 drops before disconnect
      for (const ev of events.splice(0)) net._dispatchMessage(1, { t: 'ev', ev: [ev] });
      client.drops.forEach((d) => { d.pos.set(0.3, 0, 0); d.rest = true; });
      const mesh1 = client.drops[0].mesh;
      const mesh2 = client.drops[1].mesh;
      const mesh3 = client.drops[2].mesh;

      // Player is looking at drop #1 (ghost-to-be)
      client.drops[1].pos.set(5, 0, 0);
      client.drops[2].pos.set(6, 0, 0);
      client.updateContextPrompt();
      const beforeCtx = client.contextTarget;
      const beforeIds = client.drops.map((d) => d.nid);
      const beforeSceneCount = client.scene.children.length;

      // --- Client disconnects: host removes #1 and #3 (client misses undrop), drops #4 (AWP) ---
      host.removeDrop(host.drops.findIndex((d) => d.nid === 1));
      host.removeDrop(host.drops.findIndex((d) => d.nid === 3));
      const awp = new WeaponInst('awp'); awp.mag = 3; awp.reserve = 10;
      host.dropWeapon(ha, awp); // nid 4
      events.length = 0; // undrop(1), undrop(3), drop(4) all missed during disconnect

      // --- Client reconnects and receives full worldInit snapshot ---
      __hudEvents.length = 0;
      __disposedMeshes.length = 0;
      const snap = JSON.parse(JSON.stringify(host.worldSnapshot()));
      net._dispatchMessage(1, { t: 'worldInit', snap });

      const afterIds = client.drops.map((d) => d.nid);
      const afterNetIds = Array.from(net.drops.keys());
      const afterSceneCount = client.scene.children.length;
      const afterCtx = client.contextTarget;
      const d2 = client.drops.find((d) => d.nid === 2);
      const d4 = client.drops.find((d) => d.nid === 4);

      // Verify C4 defuse contextTarget is NOT cleared when another ghost drop is pruned
      host.dropWeapon(ha, new WeaponInst('deagle')); // nid 5
      net._dispatchMessage(1, { t: 'ev', ev: [events.pop()] });
      host.removeDrop(host.drops.findIndex((d) => d.nid === 5));
      client.contextTarget = { kind: 'defuse', fuseSec: 12, requiredSec: 5, progressSec: 1, holding: true };
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(host.worldSnapshot())) });
      const defusePreserved = client.contextTarget?.kind === 'defuse';

      // Verify contextTarget pointing at surviving drop #2 is preserved when ghost drop #6 is pruned
      host.dropWeapon(ha, new WeaponInst('usp')); // nid 6
      net._dispatchMessage(1, { t: 'ev', ev: [events.pop()] });
      host.removeDrop(host.drops.findIndex((d) => d.nid === 6));
      client.contextTarget = { kind: 'gun', dropId: 2, wid: 'famas', ammoKnown: true, mag: 0, reserve: 24 };
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(host.worldSnapshot())) });
      const validDropCtxPreserved = client.contextTarget?.kind === 'gun' && client.contextTarget?.dropId === 2;

      return {
        beforeIds,
        beforeSceneCount,
        beforeCtx,
        afterIds,
        afterNetIds,
        afterSceneCount,
        afterCtx,
        disposedGhost1: __disposedMeshes.includes(mesh1),
        disposedGhost3: __disposedMeshes.includes(mesh3),
        keptMesh2Same: d2.mesh === mesh2,
        drop2Ammo: [d2.inst.mag, d2.inst.reserve, d2.inst.burst],
        drop4AmmoAndSkin: [d4.inst.mag, d4.inst.reserve, d4.skinId],
        defusePreserved,
        validDropCtxPreserved,
      };
    })()`);

    expect(res.beforeIds).toEqual([1, 2, 3]);
    expect(res.beforeSceneCount).toBe(3);
    expect(res.beforeCtx).toMatchObject({ kind: 'gun', dropId: 1, wid: 'ak47' });
    expect(res.afterIds).toEqual([2, 4]);
    expect(res.afterNetIds).toEqual([2, 4]);
    expect(res.afterSceneCount).toBe(2);
    expect(res.afterCtx).toBeNull();
    expect(res.disposedGhost1).toBe(true);
    expect(res.disposedGhost3).toBe(true);
    expect(res.keptMesh2Same).toBe(true);
    expect(res.drop2Ammo).toEqual([0, 24, true]);
    expect(res.drop4AmmoAndSkin).toEqual([3, 10, 'dragon_lore']);
    expect(res.defusePreserved).toBe(true);
    expect(res.validDropCtxPreserved).toBe(true);
    expect(hudEvents.some((e) => e.kind === 'contextTarget' && e.value === null)).toBe(true);
  });

  it('cleans all local ghosts when authoritative full snapshot has empty dropIds: []', () => {
    const { run } = createE02Vm();
    const res = run<{ dropsLen: number; netSize: number; sceneLen: number; ctx: unknown; disposed: number }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 1 });
      const ha = makeActor(host, 'T', { isPlayer: true });
      host.dropWeapon(ha, new WeaponInst('ak47'));
      host.dropWeapon(ha, new WeaponInst('deagle'));

      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const net = client.net = new NetClient({ id: 2 });
      net.g = client;
      for (const ev of events.splice(0)) net._dispatchMessage(1, { t: 'ev', ev: [ev] });
      client.contextTarget = { kind: 'gun', dropId: 2, wid: 'deagle', ammoKnown: true };

      // Both picked up while disconnected
      host.removeDrop(1);
      host.removeDrop(0);
      __disposedMeshes.length = 0;
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(host.worldSnapshot())) });

      return {
        dropsLen: client.drops.length,
        netSize: net.drops.size,
        sceneLen: client.scene.children.length,
        ctx: client.contextTarget,
        disposed: __disposedMeshes.length,
      };
    })()`);

    expect(res).toEqual({ dropsLen: 0, netSize: 0, sceneLen: 0, ctx: null, disposed: 2 });
  });

  it('ignores delayed stale drop packets after undrop, out-of-order undrop, or newer full snapshot', () => {
    const { run } = createE02Vm();
    const res = run<{
      afterUndropThenDelayedDrop: number[];
      afterOutOfOrderUndropThenDrop: number[];
      afterReconciledOutSeenDrop: number[];
      afterReconciledOutUnseenDrop: number[];
      afterSyntheticSnapWithoutSeq: number[];
      afterValidNewDrop: number[];
      sceneLen: number;
    }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 1 });
      const ha = makeActor(host, 'CT', { isPlayer: true });

      // 1) Normal drop #1 -> undrop #1 -> delayed duplicate drop #1
      host.dropWeapon(ha, new WeaponInst('ak47')); // nid 1
      const drop1Ev = events.shift();
      host.removeDrop(0);
      const undrop1Ev = events.shift();

      // 2) Drop #2 whose undrop arrives BEFORE delayed drop #2
      host.dropWeapon(ha, new WeaponInst('famas')); // nid 2
      const drop2Ev = events.shift();
      host.removeDrop(0);
      const undrop2Ev = events.shift();

      // 3) Drop #3 seen locally, missed undrop, reconciled out by full snapshot
      host.dropWeapon(ha, new WeaponInst('m4a4')); // nid 3
      const drop3Ev = events.shift();

      // 4) Drop #4 NEVER seen by client before disconnect, dropped + picked up before reconnect snapshot
      host.dropWeapon(ha, new WeaponInst('awp')); // nid 4
      const drop4Ev = events.shift();
      host.removeDrop(host.drops.findIndex((d) => d.nid === 4));
      events.shift();

      // 5) Drop #5 stays alive on host
      host.dropWeapon(ha, new WeaponInst('deagle')); // nid 5
      events.shift();

      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const net = client.net = new NetClient({ id: 2 });
      net.g = client;

      // Scenario A: drop #1 -> undrop #1 -> delayed drop #1 (both tagged and legacy untagged)
      net._dispatchMessage(1, { t: 'ev', ev: [drop1Ev] });
      net._dispatchMessage(1, { t: 'ev', ev: [undrop1Ev] });
      net._dispatchMessage(1, { t: 'ev', ev: [drop1Ev] });
      net._dispatchMessage(1, { t: 'ev', ev: [{ t: 'drop', n: 1, w: 'ak47', p: [0, 0, 0] }] });
      const afterUndropThenDelayedDrop = client.drops.map((d) => d.nid);

      // Scenario B: out-of-order undrop #2 arrives BEFORE drop #2
      net._dispatchMessage(1, { t: 'ev', ev: [undrop2Ev] });
      net._dispatchMessage(1, { t: 'ev', ev: [drop2Ev] });
      const afterOutOfOrderUndropThenDrop = client.drops.map((d) => d.nid);

      // Scenario C: client saw drop #3, missed undrop #3, reconnect full snapshot removes #3 and adds #5
      net._dispatchMessage(1, { t: 'ev', ev: [drop3Ev] });
      host.removeDrop(host.drops.findIndex((d) => d.nid === 3));
      events.length = 0;
      const snap = JSON.parse(JSON.stringify(host.worldSnapshot()));
      net._dispatchMessage(1, { t: 'worldInit', snap });
      // Delayed drop #3 arrives after reconciliation
      net._dispatchMessage(1, { t: 'ev', ev: [drop3Ev] });
      const afterReconciledOutSeenDrop = client.drops.map((d) => d.nid);

      // Scenario D: delayed drop #4 (never seen locally before reconnect) arrives after full snapshot (dropSeq=5)
      net._dispatchMessage(1, { t: 'ev', ev: [drop4Ev] });
      const afterReconciledOutUnseenDrop = client.drops.map((d) => d.nid);

      // Scenario E: synthetic full snapshot without dropSeq (only dropVer) rejects delayed drop with older dropVer
      const { g: c2 } = makeGameHarness({ client: true, round: 1 });
      const net2 = c2.net = new NetClient({ id: 3 });
      net2.g = c2;
      net2._dispatchMessage(1, {
        t: 'worldInit',
        snap: { fullDrops: true, round: 1, dropVer: 10, dropIds: [], drops: [] },
      });
      net2._dispatchMessage(1, {
        t: 'ev',
        ev: [{ t: 'drop', n: 7, w: 'ak47', p: [1, 0, 1], round: 1, dropVer: 6 }],
      });
      const afterSyntheticSnapWithoutSeq = c2.drops.map((d) => d.nid);

      // Scenario F: brand-new legitimate drop #6 created AFTER reconnect snapshot IS accepted
      host.dropWeapon(ha, new WeaponInst('mp9')); // nid 6
      const drop6Ev = events.shift();
      net._dispatchMessage(1, { t: 'ev', ev: [drop6Ev] });
      const afterValidNewDrop = client.drops.map((d) => d.nid);

      return {
        afterUndropThenDelayedDrop,
        afterOutOfOrderUndropThenDrop,
        afterReconciledOutSeenDrop,
        afterReconciledOutUnseenDrop,
        afterSyntheticSnapWithoutSeq,
        afterValidNewDrop,
        sceneLen: client.scene.children.length,
      };
    })()`);

    expect(res.afterUndropThenDelayedDrop).toEqual([]);
    expect(res.afterOutOfOrderUndropThenDrop).toEqual([]);
    expect(res.afterReconciledOutSeenDrop).toEqual([5]);
    expect(res.afterReconciledOutUnseenDrop).toEqual([5]);
    expect(res.afterSyntheticSnapWithoutSeq).toEqual([]);
    expect(res.afterValidNewDrop).toEqual([5, 6]);
    expect(res.sceneLen).toBe(2);
  });

  it('handles duplicate full snapshots idempotently with zero duplicate meshes or contextTarget flicker', () => {
    const { run, hudEvents } = createE02Vm();
    const res = run<{
      idsAfterTriple: number[];
      sceneCount: number;
      netSize: number;
      sameMeshRefs: boolean;
      disposedCount: number;
      ctxPreserved: boolean;
      idsAfterNewDropThenDupSnap: number[];
      idsAfterUndropThenDupSnap: number[];
    }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 1 });
      const ha = makeActor(host, 'CT', { isPlayer: true });
      const ak = new WeaponInst('ak47'); ak.mag = 14; ak.reserve = 90;
      const deagle = new WeaponInst('deagle'); deagle.mag = 5; deagle.reserve = 28;
      host.dropWeapon(ha, ak);     // nid 1
      host.dropWeapon(ha, deagle); // nid 2
      events.length = 0;

      const snap = JSON.parse(JSON.stringify(host.worldSnapshot()));
      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const net = client.net = new NetClient({ id: 2 });
      net.g = client;

      net._dispatchMessage(1, { t: 'worldInit', snap });
      const firstMeshes = client.drops.map((d) => d.mesh);
      client.contextTarget = { kind: 'gun', dropId: 1, wid: 'ak47', ammoKnown: true, mag: 14, reserve: 90 };
      __hudEvents.length = 0;
      __disposedMeshes.length = 0;

      // Apply exact duplicate snapshots twice more
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(snap)) });
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(snap)) });

      const idsAfterTriple = client.drops.map((d) => d.nid);
      const sceneCount = client.scene.children.length;
      const netSize = net.drops.size;
      const sameMeshRefs = client.drops.length === 2 &&
        client.drops[0].mesh === firstMeshes[0] &&
        client.drops[1].mesh === firstMeshes[1];
      const disposedCount = __disposedMeshes.length;
      const ctxPreserved = client.contextTarget?.kind === 'gun' && client.contextTarget?.dropId === 1;

      // If a brand new drop #3 arrives after copy #1, duplicate copy #4 of old snap must NOT delete #3
      host.dropWeapon(ha, new WeaponInst('awp')); // nid 3
      net._dispatchMessage(1, { t: 'ev', ev: [events.shift()] });
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(snap)) });
      const idsAfterNewDropThenDupSnap = client.drops.map((d) => d.nid);

      // If drop #2 is removed via undrop, duplicate copy of old snap must NOT resurrect #2
      host.removeDrop(host.drops.findIndex((d) => d.nid === 2));
      net._dispatchMessage(1, { t: 'ev', ev: [events.shift()] });
      net._dispatchMessage(1, { t: 'worldInit', snap: JSON.parse(JSON.stringify(snap)) });
      const idsAfterUndropThenDupSnap = client.drops.map((d) => d.nid);

      return {
        idsAfterTriple,
        sceneCount,
        netSize,
        sameMeshRefs,
        disposedCount,
        ctxPreserved,
        idsAfterNewDropThenDupSnap,
        idsAfterUndropThenDupSnap,
      };
    })()`);

    expect(res.idsAfterTriple).toEqual([1, 2]);
    expect(res.sceneCount).toBe(2);
    expect(res.netSize).toBe(2);
    expect(res.sameMeshRefs).toBe(true);
    expect(res.disposedCount).toBe(0);
    expect(res.ctxPreserved).toBe(true);
    expect(hudEvents.filter((e) => e.kind === 'contextTarget' && e.value === null)).toHaveLength(0);
    expect(res.idsAfterNewDropThenDupSnap).toEqual([1, 2, 3]);
    expect(res.idsAfterUndropThenDupSnap).toEqual([1, 3]);
  });

  it('never deletes newly dropped weapons on incremental, delta, unversioned, or malformed snapshots', () => {
    const { run } = createE02Vm();
    const res = run<{
      afterNoFullFlag: number[];
      afterFullFalse: number[];
      afterDeltaTrue: number[];
      afterIncrementalTrue: number[];
      afterMissingVersion: number[];
      afterMalformedDropIds: number[];
      sceneLen: number;
    }>(`(() => {
      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const net = client.net = new NetClient({ id: 2 });
      net.g = client;

      // Client has local drops #1 and newly dropped #2
      net._dispatchMessage(1, { t: 'ev', ev: [{ t: 'drop', n: 1, w: 'ak47', p: [0, 0, 0], round: 1, dropVer: 1 }] });
      net._dispatchMessage(1, { t: 'ev', ev: [{ t: 'drop', n: 2, w: 'awp', p: [1, 0, 0], round: 1, dropVer: 2 }] });

      // 1) Snapshot missing fullDrops (incremental/delta)
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: { round: 1, dropIds: [3], dropVer: 10, drops: [{ n: 3, w: 'famas', p: [2, 0, 0] }] },
      });
      const afterNoFullFlag = client.drops.map((d) => d.nid);

      // 2) Explicit fullDrops: false
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: { fullDrops: false, round: 1, dropIds: [4], dropVer: 11, drops: [{ n: 4, w: 'deagle', p: [3, 0, 0] }] },
      });
      const afterFullFalse = client.drops.map((d) => d.nid);

      // 3) delta: true overrides even if fullDrops: true
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: { fullDrops: true, delta: true, round: 1, dropIds: [5], dropVer: 12, drops: [{ n: 5, w: 'usp', p: [4, 0, 0] }] },
      });
      const afterDeltaTrue = client.drops.map((d) => d.nid);

      // 4) incremental: true overrides even if fullDrops: true
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: { fullDrops: true, incremental: true, round: 1, dropIds: [6], dropVer: 13, drops: [{ n: 6, w: 'glock', p: [5, 0, 0] }] },
      });
      const afterIncrementalTrue = client.drops.map((d) => d.nid);

      // 5) fullDrops: true but missing dropVer/worldVer (NOT version-valid -> non-destructive merge only)
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: { fullDrops: true, round: 1, dropIds: [7], drops: [{ n: 7, w: 'mp9', p: [6, 0, 0] }] },
      });
      const afterMissingVersion = client.drops.map((d) => d.nid);

      // 6) fullDrops: true with invalid dropIds -> must not wipe
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: { fullDrops: true, round: 1, dropVer: 20, dropIds: ['corrupt'], drops: [] },
      });
      const afterMalformedDropIds = client.drops.map((d) => d.nid);

      return {
        afterNoFullFlag,
        afterFullFalse,
        afterDeltaTrue,
        afterIncrementalTrue,
        afterMissingVersion,
        afterMalformedDropIds,
        sceneLen: client.scene.children.length,
      };
    })()`);

    expect(res.afterNoFullFlag).toEqual([1, 2, 3]);
    expect(res.afterFullFalse).toEqual([1, 2, 3, 4]);
    expect(res.afterDeltaTrue).toEqual([1, 2, 3, 4, 5]);
    expect(res.afterIncrementalTrue).toEqual([1, 2, 3, 4, 5, 6]);
    expect(res.afterMissingVersion).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(res.afterMalformedDropIds).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(res.sceneLen).toBe(7);
  });

  it('rejects stale-version out-of-order full snapshots and preserves newer live drops', () => {
    const { run } = createE02Vm();
    const res = run<{
      staleReturn: boolean;
      idsAfterStaleFull: number[];
      staleResurrectReturn: boolean;
      idsAfterStaleResurrect: number[];
      idsWhenDelayedSnapArrivesAfterNewerLiveDrop: number[];
      idsWhenOutOfOrderSnapArrivesAfterLiveUndrop: number[];
    }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 1 });
      const ha = makeActor(host, 'CT', { isPlayer: true });

      host.dropWeapon(ha, new WeaponInst('ak47')); // nid 1, ver 1
      const snapV1 = JSON.parse(JSON.stringify(host.worldSnapshot()));
      host.dropWeapon(ha, new WeaponInst('awp'));  // nid 2, ver 2
      const snapV2 = JSON.parse(JSON.stringify(host.worldSnapshot()));
      host.removeDrop(host.drops.findIndex((d) => d.nid === 1)); // ver 3
      const snapV3 = JSON.parse(JSON.stringify(host.worldSnapshot()));

      // Case A: snapV2 applied, then stale snapV1 arrives out-of-order -> ignored, #2 stays intact
      const { g: c1 } = makeGameHarness({ client: true, round: 1 });
      c1.applyWorldSnapshot(snapV2);
      const staleReturn = c1.applyWorldSnapshot(snapV1);
      const idsAfterStaleFull = c1.drops.map((d) => d.nid);

      // Case B: snapV3 applied (#1 removed), then stale snapV1 arrives -> ignored, #1 NOT resurrected
      c1.applyWorldSnapshot(snapV3);
      const staleResurrectReturn = c1.applyWorldSnapshot(snapV1);
      const idsAfterStaleResurrect = c1.drops.map((d) => d.nid);

      // Case C: live drop #10 (ghost), removed at ver 2 -> snap taken at ver 2 (dropSeq 10, dropIds []),
      // then live drop #11 (ver 3) arrives BEFORE delayed snap ver 2 -> ghost #10 pruned, newer #11 kept!
      const { g: h2, events: ev2 } = makeGameHarness({ round: 1 });
      const a2 = makeActor(h2, 'T', { isPlayer: true });
      h2.dropWeapon(a2, new WeaponInst('famas')); // nid 1, ver 1
      const d1Ev = ev2.shift();
      h2.removeDrop(0); // ver 2 (missed undrop)
      ev2.shift();
      const snapMid = JSON.parse(JSON.stringify(h2.worldSnapshot())); // ver 2, dropSeq 1, dropIds []
      h2.dropWeapon(a2, new WeaponInst('m4a4')); // nid 2, ver 3
      const d2Ev = ev2.shift();

      const { g: c2 } = makeGameHarness({ client: true, round: 1 });
      const n2 = c2.net = new NetClient({ id: 2 });
      n2.g = c2;
      n2._dispatchMessage(1, { t: 'ev', ev: [d1Ev] });
      n2._dispatchMessage(1, { t: 'ev', ev: [d2Ev] }); // newer live drop arrives before snapMid
      n2._dispatchMessage(1, { t: 'worldInit', snap: snapMid });
      const idsWhenDelayedSnapArrivesAfterNewerLiveDrop = c2.drops.map((d) => d.nid);

      // Case D: live undrop(#1, ver 2) arrives BEFORE out-of-order full snapshot V1 (ver 1, dropIds [1])
      const { g: c3 } = makeGameHarness({ client: true, round: 1 });
      const n3 = c3.net = new NetClient({ id: 3 });
      n3.g = c3;
      n3._dispatchMessage(1, { t: 'ev', ev: [d1Ev] });
      n3._dispatchMessage(1, { t: 'ev', ev: [{ t: 'undrop', n: 1, round: 1, dropVer: 2 }] });
      n3._dispatchMessage(1, { t: 'worldInit', snap: snapV1 });
      const idsWhenOutOfOrderSnapArrivesAfterLiveUndrop = c3.drops.map((d) => d.nid);

      return {
        staleReturn,
        idsAfterStaleFull,
        staleResurrectReturn,
        idsAfterStaleResurrect,
        idsWhenDelayedSnapArrivesAfterNewerLiveDrop,
        idsWhenOutOfOrderSnapArrivesAfterLiveUndrop,
      };
    })()`);

    expect(res.staleReturn).toBe(false);
    expect(res.idsAfterStaleFull).toEqual([1, 2]);
    expect(res.staleResurrectReturn).toBe(false);
    expect(res.idsAfterStaleResurrect).toEqual([2]);
    expect(res.idsWhenDelayedSnapArrivesAfterNewerLiveDrop).toEqual([2]);
    expect(res.idsWhenOutOfOrderSnapArrivesAfterLiveUndrop).toEqual([]);
  });

  it('purges prior-round drops on cross-round reconnect regardless of packet order and blocks old-round bleed', () => {
    const { run } = createE02Vm();
    const res = run<{
      orderAIds: number[];
      orderASceneLen: number;
      orderACtxCleared: boolean;
      orderAAfterOldDropAndSnapAndDelayedClr: number[];
      orderBIdsAfterRoundStart: number[];
      orderBIdsAfterWorldInit: number[];
      orderCIdsAfterPoseRoundAdvance: number[];
      orderDLegacyCrossRoundIds: number[];
      orderEEmptyNewRoundIds: number[];
    }>(`(() => {
      const { g: host, events } = makeGameHarness({ round: 1 });
      const ha = makeActor(host, 'CT', { isPlayer: true });
      host.dropWeapon(ha, new WeaponInst('ak47'));  // nid 1 (round 1)
      host.dropWeapon(ha, new WeaponInst('famas')); // nid 2 (round 1)
      const r1Drops = events.splice(0);
      const r1Snap = JSON.parse(JSON.stringify(host.worldSnapshot()));

      // Round 2 starts on host while client is disconnected
      host.mode.round = 2;
      host.clearRoundFx();
      const r2ClrEv = events.find((e) => e.t === 'clr');
      events.length = 0;
      const r2EmptySnap = JSON.parse(JSON.stringify(host.worldSnapshot()));
      host.dropWeapon(ha, new WeaponInst('awp')); // nid 3 (round 2)
      events.length = 0;
      const r2Snap = JSON.parse(JSON.stringify(host.worldSnapshot()));

      // Order A: worldInit(round 2) arrives directly after disconnect
      const { g: cA } = makeGameHarness({ client: true, round: 1 });
      const nA = cA.net = new NetClient({ id: 2 });
      nA.g = cA;
      for (const ev of r1Drops) nA._dispatchMessage(1, { t: 'ev', ev: [ev] });
      cA.contextTarget = { kind: 'gun', dropId: 1, wid: 'ak47', ammoKnown: true };

      nA._dispatchMessage(1, { t: 'worldInit', snap: r2Snap });
      const orderAIds = cA.drops.map((d) => d.nid);
      const orderASceneLen = cA.scene.children.length;
      const orderACtxCleared = cA.contextTarget === null;

      // Delayed round 1 drop, legacy round 1 drop, round 1 snapshot, and delayed round 2 initial clr all arrive late!
      nA._dispatchMessage(1, { t: 'ev', ev: [r1Drops[0]] });
      nA._dispatchMessage(1, { t: 'ev', ev: [{ t: 'drop', n: 2, w: 'famas', p: [0, 0, 0] }] });
      nA._dispatchMessage(1, { t: 'worldInit', snap: r1Snap });
      nA._dispatchMessage(1, { t: 'ev', ev: [{ ...(r2ClrEv || { t: 'clr' }), round: 2 }] });
      const orderAAfterOldDropAndSnapAndDelayedClr = cA.drops.map((d) => d.nid);

      // Order B: round_start(round 2) arrives BEFORE worldInit(round 2)
      const { g: cB } = makeGameHarness({ client: true, round: 1 });
      const nB = cB.net = new NetClient({ id: 3 });
      nB.g = cB;
      for (const ev of r1Drops) nB._dispatchMessage(1, { t: 'ev', ev: [ev] });
      nB._dispatchMessage(1, { t: 'round_start', round: 2 });
      const orderBIdsAfterRoundStart = cB.drops.map((d) => d.nid);
      nB._dispatchMessage(1, { t: 'worldInit', snap: r2Snap });
      const orderBIdsAfterWorldInit = cB.drops.map((d) => d.nid);

      // Order C: pose snapshot s(m.rd: 2) arrives BEFORE worldInit(round 2)
      const { g: cC } = makeGameHarness({ client: true, round: 1 });
      makeActor(cC, 'CT', { isPlayer: true });
      const nC = cC.net = new NetClient({ id: 4 });
      nC.g = cC;
      for (const ev of r1Drops) nC._dispatchMessage(1, { t: 'ev', ev: [ev] });
      nC._dispatchMessage(1, { t: 's', sq: 1, ht: 20, A: [], m: { rd: 2, ph: 'freeze', sc: [1, 0] } });
      const orderCIdsAfterPoseRoundAdvance = cC.drops.map((d) => d.nid);

      // Order D: legacy cross-round snapshot (round 2 without fullDrops/dropIds) still purges round 1 drops
      const { g: cD } = makeGameHarness({ client: true, round: 1 });
      const nD = cD.net = new NetClient({ id: 5 });
      nD.g = cD;
      for (const ev of r1Drops) nD._dispatchMessage(1, { t: 'ev', ev: [ev] });
      nD._dispatchMessage(1, {
        t: 'worldInit',
        snap: { round: 2, drops: [{ n: 3, w: 'awp', p: [1, 0, 1] }] },
      });
      const orderDLegacyCrossRoundIds = cD.drops.map((d) => d.nid);

      // Order E: round 2 reconnect with zero drops cleans all round 1 drops
      const { g: cE } = makeGameHarness({ client: true, round: 1 });
      const nE = cE.net = new NetClient({ id: 6 });
      nE.g = cE;
      for (const ev of r1Drops) nE._dispatchMessage(1, { t: 'ev', ev: [ev] });
      nE._dispatchMessage(1, { t: 'worldInit', snap: r2EmptySnap });
      const orderEEmptyNewRoundIds = cE.drops.map((d) => d.nid);

      return {
        orderAIds,
        orderASceneLen,
        orderACtxCleared,
        orderAAfterOldDropAndSnapAndDelayedClr,
        orderBIdsAfterRoundStart,
        orderBIdsAfterWorldInit,
        orderCIdsAfterPoseRoundAdvance,
        orderDLegacyCrossRoundIds,
        orderEEmptyNewRoundIds,
      };
    })()`);

    expect(res.orderAIds).toEqual([3]);
    expect(res.orderASceneLen).toBe(1);
    expect(res.orderACtxCleared).toBe(true);
    expect(res.orderAAfterOldDropAndSnapAndDelayedClr).toEqual([3]);
    expect(res.orderBIdsAfterRoundStart).toEqual([]);
    expect(res.orderBIdsAfterWorldInit).toEqual([3]);
    expect(res.orderCIdsAfterPoseRoundAdvance).toEqual([]);
    expect(res.orderDLegacyCrossRoundIds).toEqual([3]);
    expect(res.orderEEmptyNewRoundIds).toEqual([]);
  });

  it('merges legacy snapshots without fullDrops/dropIds non-destructively while blocking removed resurrection', () => {
    const { run } = createE02Vm();
    const res = run<{
      mergedIds: number[];
      legacyAmmoKnown: boolean;
      existingAmmoPreserved: [number, number];
      afterUndropAndLegacySnap: number[];
    }>(`(() => {
      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const net = client.net = new NetClient({ id: 2 });
      net.g = client;

      net._dispatchMessage(1, {
        t: 'ev',
        ev: [{ t: 'drop', n: 1, w: 'famas', ammo: [0, 24, 1], p: [0, 0, 0], round: 1 }],
      });
      // Legacy snapshot omitting fullDrops, dropIds, dropVer, dropSeq, ammo
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: {
          round: 1,
          drops: [{ n: 2, w: 'm4a4', p: [2, 0, 2] }],
        },
      });
      const mergedIds = client.drops.map((d) => d.nid);
      const d1 = client.drops.find((d) => d.nid === 1);
      const d2 = client.drops.find((d) => d.nid === 2);

      // Remove #1 via legacy undrop, then another legacy snapshot still listing #1 must NOT resurrect #1
      net._dispatchMessage(1, { t: 'ev', ev: [{ t: 'undrop', n: 1 }] });
      net._dispatchMessage(1, {
        t: 'worldInit',
        snap: {
          round: 1,
          drops: [{ n: 1, w: 'famas', p: [0, 0, 0] }, { n: 2, w: 'm4a4', p: [2, 0, 2] }],
        },
      });
      const afterUndropAndLegacySnap = client.drops.map((d) => d.nid);

      return {
        mergedIds,
        legacyAmmoKnown: d2.ammoKnown,
        existingAmmoPreserved: [d1.inst.mag, d1.inst.reserve],
        afterUndropAndLegacySnap,
      };
    })()`);

    expect(res.mergedIds).toEqual([1, 2]);
    expect(res.legacyAmmoKnown).toBe(false);
    expect(res.existingAmmoPreserved).toEqual([0, 24]);
    expect(res.afterUndropAndLegacySnap).toEqual([2]);
  });

  it('reconciles end-to-end across NetHost.sendSyncTo and NetClient during disconnect/reconnect', () => {
    const { run } = createE02Vm();
    const res = run<{
      hostDropIds: number[];
      clientDropIds: number[];
      clientNetDropIds: number[];
      clientDropSceneWeapons: string[];
      ghostDisposed: boolean;
      clientAmmo: Array<[number, number, number]>;
      clientCtx: unknown;
    }>(`(() => {
      const sentToClient = [];
      let clientOnline = true;
      const hostConn = {
        id: 1,
        transport: 'ws',
        isPeerP2P: () => false,
        sendTo(pid, msg) {
          if ((pid === '*' || pid === 2) && clientOnline) {
            sentToClient.push(JSON.parse(JSON.stringify(msg)));
          }
        },
        broadcastGame(raw, _unreliable, _pids, packet) {
          if (clientOnline) {
            sentToClient.push(JSON.parse(JSON.stringify(packet || JSON.parse(raw))));
          }
        },
      };

      const { g: host } = makeGameHarness({ round: 1 });
      const hostNet = new NetHost(hostConn);
      host.net = hostNet;
      hostNet.attach(host);

      const hPlayer = makeActor(host, 'CT', { isPlayer: true, skins: { ak47: 'hyper_beast' } });
      const rGuest = makeActor(host, 'CT', { remote: true, pid: 2 });

      const { g: client } = makeGameHarness({ client: true, round: 1 });
      const clientNet = new NetClient({ id: 2, send() {}, sendFast() {} });
      client.net = clientNet;
      clientNet.g = client;
      const cPlayer = makeActor(client, 'CT', { isPlayer: true });
      cPlayer.inv.primary = new WeaponInst('m4a4');

      const pump = () => {
        hostNet.postTick();
        while (sentToClient.length) {
          const msg = sentToClient.shift();
          clientNet._dispatchMessage(1, msg);
        }
      };

      // Initial drop #1 + drop #2 delivered live
      const w1 = new WeaponInst('ak47'); w1.mag = 11; w1.reserve = 30;
      const w2 = new WeaponInst('deagle'); w2.mag = 4; w2.reserve = 21;
      host.dropWeapon(hPlayer, w1); // nid 1
      host.dropWeapon(hPlayer, w2); // nid 2
      const savedDrop1Packet = JSON.parse(JSON.stringify({ t: 'ev', ev: [hostNet.evq[0]] }));
      pump();
      const ghostMesh1 = client.drops.find((d) => d.nid === 1).mesh;
      client.contextTarget = { kind: 'gun', dropId: 1, wid: 'ak47', ammoKnown: true, mag: 11, reserve: 30 };

      // Guest disconnects: host removes #1 (picked up), drops #3 (AWP 2/10)
      clientOnline = false;
      host.setRemoteDisconnected(2, true);
      host.removeDrop(host.drops.findIndex((d) => d.nid === 1));
      const w3 = new WeaponInst('awp'); w3.mag = 2; w3.reserve = 10;
      host.dropWeapon(hPlayer, w3); // nid 3
      hostNet.postTick(); // events lost while client offline

      // Guest reconnects: host calls sendSyncTo twice (DO rejoin + client sync)
      __disposedMeshes.length = 0;
      clientOnline = true;
      host.setRemoteDisconnected(2, false);
      hostNet.sendSyncTo(2, true);
      hostNet.sendSyncTo(2, true);
      pump();

      // Delayed stale drop #1 packet finally arrives after reconnect
      clientNet._dispatchMessage(1, savedDrop1Packet);

      const clientDropSceneWeapons = client.scene.children
        .filter((obj) => obj && obj.userData && obj.userData.weaponId)
        .map((obj) => obj.userData.weaponId);

      return {
        hostDropIds: host.drops.map((d) => d.nid),
        clientDropIds: client.drops.map((d) => d.nid),
        clientNetDropIds: Array.from(clientNet.drops.keys()),
        clientDropSceneWeapons,
        ghostDisposed: __disposedMeshes.includes(ghostMesh1),
        clientAmmo: client.drops.map((d) => [d.nid, d.inst.mag, d.inst.reserve]),
        clientCtx: client.contextTarget,
      };
    })()`);

    expect(res.hostDropIds).toEqual([2, 3]);
    expect(res.clientDropIds).toEqual([2, 3]);
    expect(res.clientNetDropIds).toEqual([2, 3]);
    expect(res.clientDropSceneWeapons).toEqual(['deagle', 'awp']);
    expect(res.ghostDisposed).toBe(true);
    expect(res.clientAmmo).toEqual([
      [2, 4, 21],
      [3, 2, 10],
    ]);
    expect(res.clientCtx).toBeNull();
  });
});
