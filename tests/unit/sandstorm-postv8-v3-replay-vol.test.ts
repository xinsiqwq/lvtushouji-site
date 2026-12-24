// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SANDSTORM_DIR = path.resolve(process.cwd(), 'public', 'sandstorm');

function makeFakeCanvas(w = 64, h = 64) {
  const ctx2d: Record<string, unknown> = {
    canvas: null,
    createImageData: (cw: number, ch: number) => ({
      width: cw,
      height: ch,
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    putImageData: () => {},
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
    }),
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    setLineDash: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    drawImage: () => {},
    fillText: () => {},
    measureText: (t: unknown) => ({ width: String(t).length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const canvas = {
    width: w,
    height: h,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getContext: () => ctx2d,
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    focus: () => {},
    tabIndex: 0,
  };
  ctx2d.canvas = canvas;
  return canvas;
}

function createSandbox(relScripts: string[], extraGlobals: Record<string, unknown> = {}) {
  const storage = new Map<string, string>();
  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Date,
    TextEncoder,
    TextDecoder,
    JSON,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    Error,
    Set,
    Map,
    WeakMap,
    Promise,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    performance: { now: () => 1000 },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
      setItem: (k: string, v: string) => { storage.set(k, String(v)); },
      removeItem: (k: string) => { storage.delete(k); },
      clear: () => { storage.clear(); },
    },
    document: {
      createElement: (tag: string) => {
        if (tag === 'canvas') return makeFakeCanvas();
        return {
          style: {},
          dataset: {},
          classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
          appendChild() {},
          remove() {},
          addEventListener() {},
          querySelector: () => null,
          querySelectorAll: () => [],
        };
      },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      body: { appendChild() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
    },
    navigator: { userAgent: 'vitest-node' },
    location: { protocol: 'http:', host: 'localhost', pathname: '/sandstorm/' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    ...extraGlobals,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  for (const rel of relScripts) {
    const full = path.join(SANDSTORM_DIR, rel);
    const code = fs.readFileSync(full, 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }

  return {
    ctx: sandbox as Record<string, any>,
    run: <T = any>(code: string): T => vm.runInContext(code, ctx) as T,
  };
}

describe('V3 Wave 1a — Finding #02 (R01): Replay Strict Pre-First-Sight Hiding', () => {
  it('never leaks an unspotted enemy from nextSample backward into t < t1 on local or imported rounds, while preserving post-match trajectories', () => {
    const { ctx: host } = createSandbox(['js/replay-timeline.js']);
    const { ctx: client } = createSandbox(['js/replay-timeline.js']);
    const hRR = host.RoundReplay;
    const cRR = client.RoundReplay;

    const makeActors = () =>
      Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        name: 'P' + i,
        team: i < 5 ? 'CT' : 'T',
        pos: { x: i + 1, y: 1, z: 3 },
        alive: true,
        hp: 100,
        spottedBy: { CT: false },
      }));

    // Exact Astra probe #02 timeline + follow-up samples for interp & hide transition
    const actors = makeActors();
    hRR.beginMatch({ matchGen: 1, mapId: 'dust', modeId: 'comp' });
    hRR.beginRound({ matchGen: 1, half: 1, round: 1, startTime: 0, actors });

    // t=0.0: actor 6 (T) unspotted by CT at x=6; bomb dropped & unspotted by CT
    hRR.recordSample({
      actors,
      t: 0.0,
      bomb: { x: 20, y: 0, z: 20, planted: false, dropped: true, exploded: false, defused: false, carrierId: '', carrierTeam: '', timer: 0, spottedBy: { CT: false, T: true } },
    });

    // t=0.1: actor 6 first spotted by CT at x=9; bomb spotted by CT
    actors[5].spottedBy.CT = true;
    actors[5].pos.x = 9;
    hRR.recordSample({
      actors,
      t: 0.1,
      bomb: { x: 20, y: 0, z: 20, planted: false, dropped: true, exploded: false, defused: false, carrierId: '', carrierTeam: '', timer: 0, spottedBy: { CT: true, T: true } },
    });

    // t=0.2: actor 6 still spotted by CT at x=11
    actors[5].pos.x = 11;
    hRR.recordSample({ actors, t: 0.2 });

    // t=0.3: actor 6 ducks back behind cover (unspotted) at x=15
    actors[5].spottedBy.CT = false;
    actors[5].pos.x = 15;
    hRR.recordSample({ actors, t: 0.3 });

    // Keyframe event at t=0.15
    hRR.recordEvent({
      eventId: 'kill_mid',
      type: 'kill',
      t: 0.15,
      actorId: 1,
      actorName: 'P0',
      team: 'CT',
      targetId: 7,
      targetName: 'P6',
      targetTeam: 'T',
      pos: { x: 1, y: 1, z: 3 },
      toPos: { x: 7, y: 1, z: 3 },
      visibleToTeams: ['CT', 'T'],
    });

    // Viewer 1 (recorded as CT in half 1, now swapped to T in half 2) queries mid-match
    const opts = { viewerId: 1, viewerTeam: 'T', matchOver: false };

    const assertMidMatchVisibility = (RR: any) => {
      // Strictly hidden BEFORE first sight (t=0, t=0.05, t=0.099)
      for (const t of [0, 0.05, 0.099]) {
        const frame = RR.getFrameAt(t, opts);
        expect(frame.resolvedViewerTeam).toBe('CT');
        expect(frame.actors.filter((a: any) => String(a.id) === '6')).toEqual([]);
        expect(frame.trails['6']).toBeUndefined();
        expect(frame.bomb).toBeNull();
      }

      // Exact first sight sample t=0.1 -> visible at x=9
      const f01 = RR.getFrameAt(0.1, opts);
      const a01 = f01.actors.find((a: any) => String(a.id) === '6');
      expect(a01).toBeTruthy();
      expect(a01.x).toBe(9);
      expect(f01.bomb).toBeTruthy();

      // Between two spotted samples (t=0.1 -> 0.2): clean interpolation x=10 at t=0.15
      const f015 = RR.getFrameAt(0.15, opts);
      const a015 = f015.actors.find((a: any) => String(a.id) === '6');
      expect(a015).toBeTruthy();
      expect(a015.x).toBe(10);

      // Between spotted s0 (t=0.2, x=11) and unspotted s1 (t=0.3, x=15): hold s0 (x=11), NEVER leak x=15!
      const f025 = RR.getFrameAt(0.25, opts);
      const a025 = f025.actors.find((a: any) => String(a.id) === '6');
      expect(a025).toBeTruthy();
      expect(a025.x).toBe(11);

      // At exact unspotted sample t=0.3 -> hidden again
      const f03 = RR.getFrameAt(0.3, opts);
      expect(f03.actors.filter((a: any) => String(a.id) === '6')).toEqual([]);

      // Scrubbing via seek & step respects exact boundary
      RR.seek(0.05);
      expect(RR.getFrameAt(undefined, opts).actors.filter((a: any) => String(a.id) === '6')).toEqual([]);
      RR.play();
      RR.step(0.05);
      expect(RR.getFrameAt(undefined, opts).actors.find((a: any) => String(a.id) === '6')?.x).toBe(9);
      RR.pause();

      // Keyframe jump lands cleanly on t=0.15
      RR.seek(0);
      expect(RR.jumpKeyframe(1, opts)).toBe(0.15);
      expect(RR.getFrameAt(undefined, opts).actors.find((a: any) => String(a.id) === '6')?.x).toBe(10);
    };

    // 1) Local recorded round
    assertMidMatchVisibility(hRR);

    // 2) Imported viewer-filtered round (where actor 6 is completely absent from s0.actors!)
    const exportedHistory = hRR.exportHistorySyncForViewer(opts);
    expect(exportedHistory.rounds[0].samples[0].actors.some((a: any) => String(a.id) === '6')).toBe(false);
    expect(exportedHistory.rounds[0].samples[1].actors.some((a: any) => String(a.id) === '6')).toBe(true);
    expect(cRR.importHistorySync(exportedHistory)).toBe(true);
    assertMidMatchVisibility(cRR);

    // 3) Post-match (matchOver: true) keeps full trajectory intact (interpolates x=6 -> x=9 to x=7.5 at t=0.05)
    const postFrame = hRR.getFrameAt(0.05, { viewerId: 1, viewerTeam: 'T', matchOver: true });
    const postA6 = postFrame.actors.find((a: any) => String(a.id) === '6');
    expect(postA6).toBeTruthy();
    expect(postA6.x).toBe(7.5);
  });
});

describe('V3 Wave 1a — Finding #12 (R01): UTF-8 Bounded Chunked Replay Sync & Reassembler', () => {
  it('chunks 5v5 96-sample reconnect & multi-round match_over payloads strictly below DO 65,536 B limit with zero split surrogates', () => {
    const { ctx: host } = createSandbox(['js/replay-timeline.js']);
    const { ctx: client } = createSandbox(['js/replay-timeline.js']);
    const hRR = host.RoundReplay;
    const cRR = client.RoundReplay;

    const actors = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      name: i % 2 === 0 ? `玩家🔥测试_${i}` : `Snip🎯er中文_${i}`,
      team: i < 5 ? 'CT' : 'T',
      pos: { x: i + 1, y: 1, z: 3 },
      alive: true,
      hp: 100,
      spottedBy: { CT: false, T: false },
    }));

    hRR.beginMatch({ matchId: 'm_chunk_12', matchGen: 5, mapId: 'dust', modeId: 'comp' });
    for (let rd = 1; rd <= 3; rd++) {
      hRR.beginRound({ matchGen: 5, half: 1, round: rd, startTime: 0, actors });
      for (let i = 0; i < 96; i++) {
        actors[5].pos.x = 6 + i * 0.1;
        hRR.recordSample({ actors, t: i / 10 });
      }
      hRR.endRound({ matchGen: 5, half: 1, round: rd, winner: rd % 2 ? 'CT' : 'T', reason: 'elim', score: { CT: 2, T: 1 }, timeSec: 9.5 });
    }

    for (const matchOver of [false, true]) {
      const payload = hRR.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'CT', matchOver });
      const rawSingleBytes = Buffer.byteLength(
        '999|' + JSON.stringify({ t: 'replay_sync', mode: matchOver ? 'match_over' : 'reconnect', payload, mg: 5 }),
        'utf8',
      );
      expect(rawSingleBytes).toBeGreaterThan(65536);

      const mode = matchOver ? 'match_over' : 'reconnect';
      const frames = hRR.buildChunkedSyncFrames(payload, { maxUtf8Bytes: 48000, mode, mg: 5 });
      expect(frames.length).toBeGreaterThanOrEqual(2);

      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        expect(f.t).toBe('replay_sync_chunk');
        expect(f.mode).toBe(mode);
        expect(f.mg).toBe(5);
        expect(f.seq).toBe(i);
        expect(f.total).toBe(frames.length);
        expect(typeof f.checksum).toBe('string');
        expect(f.checksum.length).toBe(8);
        const wireStr = '999|' + JSON.stringify(f);
        const nodeBytes = Buffer.byteLength(wireStr, 'utf8');
        expect(hRR.utf8ByteLength(wireStr)).toBe(nodeBytes);
        expect(nodeBytes).toBeLessThanOrEqual(48000);
        expect(nodeBytes).toBeLessThan(65536);

        // Verify NO chunk starts or ends with a split surrogate code unit!
        const firstCode = f.chunk.charCodeAt(0);
        const lastCode = f.chunk.charCodeAt(f.chunk.length - 1);
        expect(firstCode >= 0xdc00 && firstCode <= 0xdfff).toBe(false);
        expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
      }

      // Deliver out-of-order + duplicate chunks into reassembler
      const reassembler = cRR.createChunkReassembler({ ttlMs: 10000 });
      const shuffled = [...frames].reverse();
      let completedPayload: any = null;
      for (let i = 0; i < shuffled.length; i++) {
        const res = reassembler.push(shuffled[i]);
        if (i < shuffled.length - 1) {
          expect(res.complete).toBe(false);
          expect(res.invalid).toBe(false);
          // Push duplicate immediately
          const dup = reassembler.push(shuffled[i]);
          expect(dup.duplicate).toBe(true);
          expect(dup.ignored).toBe(true);
          expect(dup.complete).toBe(false);
        } else {
          expect(res.complete).toBe(true);
          expect(res.invalid).toBe(false);
          expect(res.mode).toBe(mode);
          expect(res.received).toBe(frames.length);
          expect(res.total).toBe(frames.length);
          completedPayload = res.payload;
        }
      }

      expect(completedPayload).toEqual(payload);
      // Late duplicate after completion is cleanly ignored
      const lateDup = reassembler.push(frames[0]);
      expect(lateDup.duplicate).toBe(true);
      expect(lateDup.ignored).toBe(true);
      expect(lateDup.complete).toBe(false);

      // Reassembled payload imports cleanly into RoundReplay
      expect(cRR.importHistorySync(completedPayload)).toBe(true);
      expect(cRR.listRounds()).toHaveLength(3);
    }
  });

  it('detects checksum mismatches, isolates superseded/stale syncIds and old matchGen, and prunes expired assemblies', () => {
    const { ctx } = createSandbox(['js/replay-timeline.js']);
    const RR = ctx.RoundReplay;

    let clock = 1000;
    const reasm = RR.createChunkReassembler({ ttlMs: 5000, now: () => clock });

    const payloadA = { matchGen: 2, rounds: [{ round: 1, text: 'A'.repeat(600) }] };
    const payloadB = { matchGen: 2, rounds: [{ round: 1, text: 'B'.repeat(600) }] };
    const payloadNewGen = { matchGen: 3, rounds: [{ round: 1, text: 'C'.repeat(600) }] };

    // 1) Checksum mismatch detection
    const badFrames = RR.buildChunkedSyncFrames(payloadA, { maxUtf8Bytes: 360, mode: 'sync', mg: 2, syncId: 'bad_1' });
    expect(badFrames.length).toBeGreaterThanOrEqual(2);
    badFrames[badFrames.length - 1] = {
      ...badFrames[badFrames.length - 1],
      chunk: badFrames[badFrames.length - 1].chunk.replace('A', 'Z'),
    };
    let lastRes: any = null;
    for (const f of badFrames) lastRes = reasm.push(f);
    expect(lastRes.invalid).toBe(true);
    expect(lastRes.complete).toBe(false);
    expect(lastRes.error).toBe('checksum_mismatch');

    // 2) Superseded syncId isolation: old reconnect sync started, newer reconnect sync completes -> old chunks ignored!
    const oldFrames = RR.buildChunkedSyncFrames(payloadA, { maxUtf8Bytes: 360, mode: 'reconnect', mg: 2, syncId: 'rec_old' });
    const newFrames = RR.buildChunkedSyncFrames(payloadB, { maxUtf8Bytes: 360, mode: 'reconnect', mg: 2, syncId: 'rec_new' });
    expect(reasm.push(oldFrames[0]).complete).toBe(false);
    let newDone: any = null;
    for (const f of newFrames) newDone = reasm.push(f);
    expect(newDone.complete).toBe(true);
    expect(newDone.payload).toEqual(payloadB);
    const oldLate = reasm.push(oldFrames[1]);
    expect(oldLate.ignored).toBe(true);
    expect(oldLate.complete).toBe(false);
    expect(oldLate.error).toBe('superseded');

    // 3) Stale matchGen rejected once mg=3 arrives
    const gen3Frames = RR.buildChunkedSyncFrames(payloadNewGen, { maxUtf8Bytes: 360, mode: 'sync', mg: 3, syncId: 'mg3_1' });
    expect(reasm.push(gen3Frames[0]).invalid).toBe(false);
    const staleGen2 = RR.buildChunkedSyncFrames(payloadA, { maxUtf8Bytes: 360, mode: 'sync', mg: 2, syncId: 'mg2_late' });
    const staleRes = reasm.push(staleGen2[0]);
    expect(staleRes.ignored).toBe(true);
    expect(staleRes.error).toBe('stale_match_gen');

    // 4) Prune expires stale incomplete syncs and rejects late chunks from them
    clock += 6000;
    expect(reasm.prune(clock)).toBe(1);
    const zombie = reasm.push(gen3Frames[1]);
    expect(zombie.ignored).toBe(true);
    expect(zombie.error).toBe('superseded');

    // 5) reset() restores clean state
    reasm.reset();
    let finalRes: any = null;
    for (const f of gen3Frames) finalRes = reasm.push(f);
    expect(finalRes.complete).toBe(true);
    expect(finalRes.payload).toEqual(payloadNewGen);
  });
});

describe('V3 Wave 1a — Finding #09 (F07): Independent Restoration of Distinct-ID Overlapping Fires', () => {
  it('restores overlapping distinct-ID fires A & B independently with exact remaining lifetimes and keeps legacy no-id proximity dedup', () => {
    const { ctx } = createSandbox(['js/volumetric-util.js']);
    const VU = ctx.VolumetricUtil;
    VU.clearAll();

    // Exact Astra probe #09
    VU.createFirePatch({ id: 'A', pos: { x: 1, y: 0, z: 1 }, createdAt: 0, life: 7.5 });
    VU.createFirePatch({ id: 'B', pos: { x: 1, y: 0, z: 1 }, createdAt: 3, life: 7.5 });

    const hostSnap = VU.exportFireSnapshots(4);
    expect(hostSnap.map((x: any) => ({ id: x.id, age: x.age, remaining: x.life - x.age }))).toEqual([
      { id: 'A', age: 4, remaining: 3.5 },
      { id: 'B', age: 1, remaining: 6.5 },
    ]);

    // Clear and restore on mirror at t=4 -> BOTH A & B survive independently!
    VU.clearFires();
    const added = VU.importFireSnapshots(hostSnap, null, 4);
    expect(added).toHaveLength(2);
    const mirrorSnap = VU.exportFireSnapshots(4);
    expect(mirrorSnap.map((x: any) => ({ id: x.id, age: x.age, remaining: x.life - x.age }))).toEqual([
      { id: 'A', age: 4, remaining: 3.5 },
      { id: 'B', age: 1, remaining: 6.5 },
    ]);

    // Re-importing the exact same snapshot deduplicates by exact ID
    expect(VU.importFireSnapshots(hostSnap, null, 4)).toHaveLength(0);
    expect(VU.getFires()).toHaveLength(2);

    // Legacy no-id snapshot within 0.7m still deduplicates via proximity fallback
    const legacyAdded = VU.importFireSnapshots(
      [{ p: [1.1, 0, 1.1], age: 1, life: 7.5, r: 3.3 }],
      null,
      4,
    );
    expect(legacyAdded).toHaveLength(0);
    expect(VU.getFires()).toHaveLength(2);

    // Partial extinguish on A does not affect overlapping B after snapshot round-trip
    VU.clearAll();
    const pA = VU.createFirePatch({ id: 'A', pos: { x: 0, y: 0, z: 0 }, createdAt: 0, life: 7.5, maxR: 3.2, round: 1, eid: 9, ht: 1 });
    VU.extinguishFireBySmoke({ x: 3.6, y: 0, z: 0 }, 2.4, null, { round: 1, eid: 10, ht: 2 });
    // Newer overlapping fire B thrown AFTER earlier extinguish (eid: 12 > 10, ht: 3 > 2)
    const pB = VU.createFirePatch({ id: 'B', pos: { x: 0, y: 0, z: 0 }, createdAt: 3, life: 7.5, maxR: 3.2, round: 1, eid: 12, ht: 3 });
    const aActiveBefore = pA.cells.filter((c: any) => c.active).length;
    const bActiveBefore = pB.cells.filter((c: any) => c.active).length;
    expect(aActiveBefore).toBeLessThan(bActiveBefore);

    const mixedSnap = VU.exportFireSnapshots(4);
    VU.clearAll();
    VU.importFireSnapshots(mixedSnap, null, 4);
    const restoredA = VU.getFires().find((f: any) => f.id === 'A');
    const restoredB = VU.getFires().find((f: any) => f.id === 'B');
    expect(restoredA.cells.filter((c: any) => c.active).length).toBe(aActiveBefore);
    expect(restoredB.cells.filter((c: any) => c.active).length).toBe(bActiveBefore);
  });
});

describe('V3 Wave 1a — Finding #07 (F07): Causal Out-of-Order Extinguish Before Fire', () => {
  it('extinguishes late-arriving fire cells covered by an earlier same-round extinguish and creates zero burning visuals in Effects.fire', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
      'js/effects.js',
    ]);

    const res = run<{
      oooPatchActive: boolean;
      oooActiveCells: number;
      oooFiresCount: number;
      oooFxResult: boolean;
      oooFxCount: number;
      missingRoundHtActive: boolean;
      laterFireActive: boolean;
      laterFireFxCount: number;
      partialActiveCells: number;
      partialTotalCells: number;
      preservedAcrossClearFires: number;
      clearedByExplicitOpt: number;
      clearedByNewRound: number;
    }>(`
      const t = new THREE.Texture();
      globalThis.Tex = { sprites: { atlas: t, hole: t, blood: t, scorch: t, slashMark: t, tracer: t, flash: t, ring: t } };
      globalThis.Sound = { has: () => true, play() {} };

      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();
      const sc = new THREE.Scene();
      VolumetricUtil.clearAll();
      Effects.init(sc, w);

      // 1) Exact Astra extra #07: ext(round:1, eid:204, ht:2) arrives BEFORE fire(round:1, eid:203, ht:1)
      VolumetricUtil.extinguishFireBySmoke({ x: 1, y: 0, z: 1 }, 4.4, w, {
        round: 1,
        eid: 204,
        ht: 2,
        cells: [[1, 0, 1]],
      });
      const oooFx = Effects.fire(new THREE.Vector3(1, 0, 1), 7.5, 3.3, {
        id: 'F',
        round: 1,
        eid: 203,
        ht: 1,
        cells: [[1, 0, 1]],
        createdAt: 1,
        world: w,
      });
      const oooFiresCount = VolumetricUtil.getFires().length;
      const oooFxCount = Effects.fires.length;

      // Also verify direct createFirePatch returns inactive patch with 0 active cells
      const directOoo = VolumetricUtil.createFirePatch({
        id: 'F_direct',
        pos: { x: 1, y: 0, z: 1 },
        round: 1,
        eid: 203,
        ht: 1,
        cells: [[1, 0, 1]],
        world: w,
      });

      // 2) Missing round on fire, causal ht order (zone.ht=2 >= fire.ht=1) still extinguishes!
      const missingRoundFire = VolumetricUtil.createFirePatch({
        id: 'F_no_rd',
        pos: { x: 1, y: 0, z: 1 },
        ht: 1,
        cells: [[1, 0, 1]],
        world: w,
      });

      // 3) Later new fire in same round (eid: 210 > 204, ht: 5 > 2) MUST burn normally!
      const laterFx = Effects.fire(new THREE.Vector3(1, 0, 1), 7.5, 3.3, {
        id: 'F_later',
        round: 1,
        eid: 210,
        ht: 5,
        cells: [[1, 0, 1]],
        createdAt: 5,
        world: w,
      });
      const laterFireActive = VolumetricUtil.getFires().some((f) => f.id === 'F_later' && f.active);
      const laterFireFxCount = Effects.fires.length;

      // 4) Partial out-of-order extinguish: only covered cells extinguished, dry cells keep burning
      VolumetricUtil.clearAll();
      Effects.clearRound();
      VolumetricUtil.recordExtinguishZone({ pos: { x: 3.6, y: 0, z: 0 }, radius: 2.4, round: 1, eid: 305, ht: 4 });
      const partialFx = Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.2, {
        id: 'F_partial_ooo',
        round: 1,
        eid: 304,
        ht: 3,
        createdAt: 3,
        world: w,
      });
      const partialPatch = partialFx && partialFx.patch;
      const partialTotalCells = partialPatch ? partialPatch.cells.length : 0;
      const partialActiveCells = partialPatch ? partialPatch.cells.filter((c) => c.active).length : 0;

      // 5) History persistence & clearing rules
      VolumetricUtil.clearFires();
      const preservedAcrossClearFires = VolumetricUtil.getExtinguishHistory().length;
      VolumetricUtil.clearFires({ clearExtinguishHistory: true });
      const clearedByExplicitOpt = VolumetricUtil.getExtinguishHistory().length;
      VolumetricUtil.recordExtinguishZone({ pos: { x: 0, y: 0, z: 0 }, radius: 4, round: 1, eid: 400, ht: 10 });
      VolumetricUtil.beginRound(2);
      const clearedByNewRound = VolumetricUtil.getExtinguishHistory().length;

      ({
        oooPatchActive: Boolean(directOoo && directOoo.active),
        oooActiveCells: directOoo ? directOoo.cells.filter((c) => c.active).length : -1,
        oooFiresCount,
        oooFxResult: Boolean(oooFx),
        oooFxCount,
        missingRoundHtActive: Boolean(missingRoundFire && missingRoundFire.active),
        laterFireActive,
        laterFireFxCount,
        partialActiveCells,
        partialTotalCells,
        preservedAcrossClearFires,
        clearedByExplicitOpt,
        clearedByNewRound,
      });
    `);

    expect(res.oooPatchActive).toBe(false);
    expect(res.oooActiveCells).toBe(0);
    expect(res.oooFiresCount).toBe(0);
    expect(res.oooFxResult).toBe(false);
    expect(res.oooFxCount).toBe(0);
    expect(res.missingRoundHtActive).toBe(false);
    expect(res.laterFireActive).toBe(true);
    expect(res.laterFireFxCount).toBe(1);
    expect(res.partialTotalCells).toBeGreaterThan(8);
    expect(res.partialActiveCells).toBeGreaterThan(0);
    expect(res.partialActiveCells).toBeLessThan(res.partialTotalCells);
    expect(res.preservedAcrossClearFires).toBeGreaterThan(0);
    expect(res.clearedByExplicitOpt).toBe(0);
    expect(res.clearedByNewRound).toBe(0);
  });
});

describe('V3 Wave 1a — Finding #08 (F06): Authoritative Smoke UID Preservation & HE Matching', () => {
  it('preserves authoritative smoke uid verbatim, bumps internal seq past trailing digits, and matches HE disruption across T0/T2/T3 and mismatched clocks', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
      'js/effects.js',
    ]);

    const res = run<{
      preservedId: string;
      preservedViaAlias: string;
      nextAutoId: string;
      tierResults: Record<string, { id: string; appliedCount: number; blockedBefore: boolean; blockedPeak: boolean; blockedRefill: boolean; visiblePeak: number; visibleRefill: number }>;
    }>(`
      const t = new THREE.Texture();
      globalThis.Tex = { sprites: { atlas: t, hole: t, blood: t, scorch: t, slashMark: t, tracer: t, flash: t, ring: t } };
      globalThis.Sound = { has: () => true, play() {} };

      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();
      const cam = new THREE.PerspectiveCamera();
      cam.position.set(0, 1.6, 8);

      VolumetricUtil.clearAll();
      const s1 = VolumetricUtil.createSmokeVolume({ uid: 'smoke_1_10', pos: { x: 0, y: 0, z: 0 }, createdAt: 10, life: 18, maxR: 3.6, world: w });
      const s2 = VolumetricUtil.createSmokeCloud({ id: 'smoke_1_25', pos: { x: 10, y: 0, z: 0 }, createdAt: 10, life: 18, maxR: 3.6, world: w });
      const sAuto = VolumetricUtil.createSmokeVolume({ pos: { x: -10, y: 0, z: 0 }, createdAt: 10, life: 18, maxR: 3.6, world: w });

      const lineA = new THREE.Vector3(-6, 1.2, 0);
      const lineB = new THREE.Vector3(6, 1.2, 0);

      const tierResults = {};
      for (const [tier, scale] of [['T0', 1.0], ['T2', 0.25], ['T3', 0.20]]) {
        const sc = new THREE.Scene();
        VolumetricUtil.clearAll();
        Effects.init(sc, w);
        globalThis.AdaptiveGfx = { getDecorScale: () => scale };

        // Client clock is 20.0 while host clock is 106.0; smoke arrives with authoritative uid 'smoke_1_10'
        const fx = Effects.smoke(new THREE.Vector3(0, 0, 0), {
          uid: 'smoke_1_10',
          elapsed: 4.0,
          createdAt: 16.0,
          life: 18,
          maxR: 3.6,
          world: w,
        });
        Effects.update(0.016, cam, 20.016);
        const blockedBefore = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 20.016);

        // HE disruption targets authoritative smokeId 'smoke_1_10' using host clock openAt=106.0 / hostNow=106.0
        const applied = VolumetricUtil.applyExplosionDisruption({
          smokeId: 'smoke_1_10',
          pos: { x: 0, y: 1.0, z: 0 },
          radius: 5.0,
          now: 20.5,
          openAt: 106.0,
          hostNow: 106.0,
          peakDur: 1.45,
          refillDur: 1.25,
        });
        Effects.update(0.5, cam, 21.0);
        const blockedPeak = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 21.0);
        const peakStats = Effects.getSmokeVisualStats('smoke_1_10', { x: 0, y: 1.0, z: 0, radius: 5.0 });

        Effects.update(3.0, cam, 24.0);
        const blockedRefill = VolumetricUtil.isLineBlockedBySmoke(lineA, lineB, 24.0);
        const refillStats = Effects.getSmokeVisualStats('smoke_1_10', { x: 0, y: 1.0, z: 0, radius: 5.0 });

        tierResults[tier] = {
          id: fx.id,
          appliedCount: applied.length,
          blockedBefore,
          blockedPeak,
          blockedRefill,
          visiblePeak: peakStats.visibleCoreInside,
          visibleRefill: refillStats.visibleCoreInside,
        };
      }

      ({
        preservedId: s1.id,
        preservedViaAlias: s2.id,
        nextAutoId: sAuto.id,
        tierResults,
      });
    `);

    expect(res.preservedId).toBe('smoke_1_10');
    expect(res.preservedViaAlias).toBe('smoke_1_25');
    // Auto seq bumped past 25 -> must be >= 26
    const autoNum = Number(res.nextAutoId.split('_').pop());
    expect(autoNum).toBeGreaterThan(25);

    for (const tier of ['T0', 'T2', 'T3']) {
      const tr = res.tierResults[tier];
      expect(tr.id).toBe('smoke_1_10');
      expect(tr.appliedCount).toBe(1);
      expect(tr.blockedBefore).toBe(true);
      expect(tr.blockedPeak).toBe(false);
      expect(tr.blockedRefill).toBe(true);
      expect(tr.visiblePeak).toBe(0);
      expect(tr.visibleRefill).toBeGreaterThan(40);
    }
  });
});
