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
    navigator: { userAgent: 'vitest-v4-modules' },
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

describe('V4 Wave 1a — #02 (R01): Idempotent Round Init, Halftime Team Refresh & Auto-Advance', () => {
  it('idempotently preserves samples and refreshes actorTeams on side-swap in beginRound, syncActorTeams, and recordSample without leaking unspotted enemies', () => {
    const { ctx } = createSandbox(['js/replay-timeline.js']);
    const RR = ctx.RoundReplay;

    RR.beginMatch({ matchId: 'm_v4_02', matchGen: 1, mapId: 'dust', modeId: 'comp' });

    // Half 1 Round 2: actor 1 is CT, actor 2 is T (unspotted by CT)
    RR.beginRound({
      matchGen: 1,
      half: 1,
      round: 2,
      startTime: 0,
      actors: [
        { id: 1, name: 'P1', team: 'CT' },
        { id: 2, name: 'P2', team: 'T' },
      ],
    });
    expect(
      RR.recordSample(
        {
          t: 0,
          actors: [
            { id: 1, team: 'CT', pos: { x: 0, y: 1, z: 0 }, alive: true },
            { id: 2, team: 'T', pos: { x: 10, y: 1, z: 10 }, alive: true, spottedBy: { CT: false, T: true } },
          ],
        },
        { round: 2, half: 1 },
      ),
    ).toBe(true);

    // Case A (#02 snapshot order): Half 2 Round 3 begins with stale pre-swap teams (1=CT, 2=T),
    // then side-swap completes (1=T, 2=CT) via idempotent beginRound / syncActorTeams / recordSample.
    RR.beginRound({
      matchGen: 1,
      half: 2,
      round: 3,
      startTime: 0,
      actors: [
        { id: 1, name: 'P1', team: 'CT' }, // stale pre-swap team!
        { id: 2, name: 'P2', team: 'T' },
      ],
    });

    const swappedActors = [
      { id: 1, name: 'P1', team: 'T', pos: { x: 1, y: 1, z: 1 }, alive: true },
      { id: 2, name: 'P2', team: 'CT', pos: { x: 6, y: 1, z: 3 }, alive: true, spottedBy: { T: false } },
    ];

    // Recording sample immediately refreshes actorTeams for round 3 half 2
    expect(RR.recordSample({ actors: swappedActors, t: 0 }, { round: 3, half: 2 })).toBe(true);

    const frameBefore = RR.getFrameAt(0, { viewerId: 1, viewerTeam: 'T', matchOver: false });
    expect(frameBefore.resolvedViewerTeam).toBe('T');
    expect(frameBefore.actors.map((a: any) => a.id)).toEqual(['1']);
    expect(frameBefore.actors.some((a: any) => a.id === '2')).toBe(false);

    // Idempotent beginRound with updated actors MUST NOT destroy existing samples!
    RR.beginRound({
      matchGen: 1,
      half: 2,
      round: 3,
      actors: swappedActors,
    });
    expect(RR.listRounds().find((r: any) => r.round === 3 && r.half === 2).sampleCount).toBe(1);

    // syncActorTeams updates round 3 half 2 cleanly and leaves Half 1 Round 2 historical teams untouched!
    expect(RR.syncActorTeams({ 1: 'T', 2: 'CT' }, { matchGen: 1, half: 2, round: 3 })).toBe(true);

    // Querying historical Half 1 Round 2 mid-match with post-swap viewerTeam:'T' MUST still resolve 'CT' (no leak!)
    const h1r2 = RR.getFrameAt(0, { roundKey: '1|1|2', viewerId: 1, viewerTeam: 'T', matchOver: false });
    expect(h1r2.resolvedViewerTeam).toBe('CT');
    expect(h1r2.actors.map((a: any) => a.id)).toEqual(['1']);

    // Export -> import into fresh client preserves exact fog-of-war on round 3 half 2
    const exported = RR.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'T', matchOver: false });
    const { ctx: clientCtx } = createSandbox(['js/replay-timeline.js']);
    expect(clientCtx.RoundReplay.importHistorySync(exported)).toBe(true);
    const cliFrame = clientCtx.RoundReplay.getFrameAt(0, { roundKey: '1|2|3', viewerId: 1, viewerTeam: 'T', matchOver: false });
    expect(cliFrame.resolvedViewerTeam).toBe('T');
    expect(cliFrame.actors.map((a: any) => a.id)).toEqual(['1']);

    // Post-match opens full trajectories for both actors
    const postFrame = RR.getFrameAt(0, { roundKey: '1|2|3', viewerId: 1, viewerTeam: 'T', matchOver: true });
    expect(postFrame.actors.map((a: any) => a.id)).toEqual(['1', '2']);
  });

  it('auto-initializes a new round when recordSample advances (half, round) forward (#02 start/dispatch order) while still rejecting stale rounds and wrong matchGen', () => {
    const { ctx } = createSandbox(['js/replay-timeline.js']);
    const RR = ctx.RoundReplay;

    RR.beginMatch({ matchId: 'm_v4_02b', matchGen: 1, mapId: 'dust', modeId: 'comp' });
    RR.beginRound({
      matchGen: 1,
      half: 1,
      round: 2,
      actors: [{ id: 1, team: 'CT' }],
    });

    // Simulate #02 start / dispatch: beginRound(3, half 2) was skipped before recordSample arrives!
    const a = [
      { id: 1, team: 'T', pos: { x: 1, y: 1, z: 1 }, alive: true },
      { id: 2, team: 'CT', pos: { x: 6, y: 1, z: 3 }, alive: true, spottedBy: { T: false } },
    ];
    expect(RR.recordSample({ actors: a, t: 0 }, { round: 3, half: 2 })).toBe(true);

    const rounds = RR.exportHistorySyncForViewer({ viewerId: 1, viewerTeam: 'T' }).rounds.map((r: any) => [r.round, r.half, r.samples.length]);
    expect(rounds).toEqual([[2, 1, 0], [3, 2, 1]]);

    const frame = RR.getFrameAt(0, { viewerId: 1, viewerTeam: 'T', matchOver: false });
    expect(frame.resolvedViewerTeam).toBe('T');
    expect(frame.actors.map((x: any) => x.id)).toEqual(['1']);

    // Stale past round/half MUST still be rejected!
    expect(RR.recordSample({ actors: a, t: 0.2 }, { round: 2, half: 1 })).toBe(false);
    // Mismatched matchGen MUST still be rejected!
    expect(RR.recordSample({ actors: a, t: 0.2 }, { matchGen: 99, round: 4, half: 2 })).toBe(false);
  });
});

describe('V4 Wave 1a — #12 (R01): Shot Dedup Across Host/Client Clock Skew & Rapid-Fire/Pellet Preservation', () => {
  it('merges exact Astra #12 shot & #12 live client mirrors into a single authoritative Host shot while preserving rapid-fire shots and shotgun pellets', () => {
    const { ctx } = createSandbox(['js/replay-timeline.js']);
    const RR = ctx.RoundReplay;
    const actors = [{ id: 1, team: 'CT' }, { id: 2, team: 'CT' }];
    const vo = { viewerId: 1, viewerTeam: 'CT', matchOver: false };

    function buildSingleShot(ev: Record<string, unknown>) {
      RR.beginMatch({ matchGen: 1 });
      RR.beginRound({ round: 1, half: 1, matchGen: 1, actors, startTime: 0 });
      RR.recordEvent(ev);
      return RR.exportHistorySyncForViewer(vo);
    }

    // 1) Exact Astra #12 shot case: shot_2_1000 @ 1.00 vs cshot_2_1000 @ 1.08
    const hostA = buildSingleShot({
      eventId: 'shot_2_1000',
      t: 1,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      pos: { x: 1, y: 1, z: 1 },
    });
    buildSingleShot({
      eventId: 'cshot_2_1000',
      t: 1.08,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      pos: { x: 1, y: 1, z: 1 },
    });
    RR.importHistorySync(hostA);
    const mergedA = RR.exportHistorySyncForViewer(vo).rounds[0].events.map((e: any) => [e.type, e.eventId, e.t]);
    expect(mergedA).toEqual([['shot', 'shot_2_1000', 1]]);

    // 2) Exact Astra #12 live case: Host shot_1 @ 1.00 (ak47) vs Client cshot_2_1000 @ 1.08 (ak47)
    const hostLive = buildSingleShot({
      eventId: 'shot_1',
      t: 1,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      weaponId: 'ak47',
      pos: { x: 2, y: 1, z: 1 },
    });
    buildSingleShot({
      eventId: 'cshot_2_1000',
      t: 1.08,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      weaponId: 'ak47',
      pos: { x: 2, y: 1, z: 1 },
    });
    RR.importHistorySync(hostLive);
    const mergedLive = RR.exportHistorySyncForViewer(vo).rounds[0].events.map((e: any) => [e.type, e.eventId, e.t]);
    expect(mergedLive).toEqual([['shot', 'shot_1', 1]]);

    // 3) Explicit shotId / shotSeq matches even across > 0.15s skew
    const hostExplicit = buildSingleShot({
      eventId: 'shot_42',
      shotId: 's_42',
      shotSeq: 42,
      t: 1.0,
      ht: 1.0,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      weaponId: 'ak47',
      pos: { x: 2, y: 1, z: 1 },
    });
    buildSingleShot({
      eventId: 'cshot_2_1000',
      shotId: 's_42',
      shotSeq: 42,
      source: 'client_mirror',
      t: 1.45,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      weaponId: 'ak47',
      pos: { x: 2, y: 1, z: 1 },
    });
    RR.importHistorySync(hostExplicit);
    const mergedExplicit = RR.exportHistorySyncForViewer(vo).rounds[0].events.map((e: any) => [e.eventId, e.shotId, e.t]);
    expect(mergedExplicit).toEqual([['shot_42', 's_42', 1]]);

    // 4) Reverse direction: Host shot already present, incoming client mirror is dropped
    const clientMirrorPayload = buildSingleShot({
      eventId: 'cshot_2_1000',
      t: 1.08,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      weaponId: 'ak47',
      pos: { x: 2, y: 1, z: 1 },
    });
    buildSingleShot({
      eventId: 'shot_1',
      t: 1.0,
      type: 'shot',
      actorId: 2,
      team: 'CT',
      weaponId: 'ak47',
      pos: { x: 2, y: 1, z: 1 },
    });
    RR.importHistorySync(clientMirrorPayload);
    expect(RR.exportHistorySyncForViewer(vo).rounds[0].events.map((e: any) => e.eventId)).toEqual(['shot_1']);

    // 5) Two genuine adjacent authoritative Host shots MUST BOTH survive!
    RR.beginMatch({ matchGen: 2 });
    RR.beginRound({ round: 1, half: 1, matchGen: 2, actors, startTime: 0 });
    RR.recordEvent({ eventId: 'shot_2_1000', t: 1.0, type: 'shot', actorId: 2, team: 'CT', weaponId: 'ak47', pos: { x: 1, y: 1, z: 1 } });
    RR.recordEvent({ eventId: 'shot_2_1090', t: 1.09, type: 'shot', actorId: 2, team: 'CT', weaponId: 'ak47', pos: { x: 1, y: 1, z: 1 } });
    const hostRapid = RR.exportHistorySyncForViewer(vo);

    // Client had 1 mirror for the first shot and missed the second -> after import MUST have BOTH Host shots!
    RR.beginMatch({ matchGen: 2 });
    RR.beginRound({ round: 1, half: 1, matchGen: 2, actors, startTime: 0 });
    RR.recordEvent({ eventId: 'cshot_2_1000', t: 1.08, type: 'shot', actorId: 2, team: 'CT', weaponId: 'ak47', pos: { x: 1, y: 1, z: 1 } });
    RR.importHistorySync(hostRapid);
    expect(RR.exportHistorySyncForViewer(vo).rounds[0].events.map((e: any) => [e.eventId, e.t])).toEqual([
      ['shot_2_1000', 1],
      ['shot_2_1090', 1.09],
    ]);

    // 6) Shotgun multi-pellet at identical timestamp (distinct pelletIdx) MUST preserve every pellet!
    RR.beginMatch({ matchGen: 3 });
    RR.beginRound({ round: 1, half: 1, matchGen: 3, actors, startTime: 0 });
    for (let p = 0; p < 3; p++) {
      RR.recordEvent({
        eventId: `shot_sg_${p}`,
        pelletIdx: p,
        t: 2.0,
        type: 'shot',
        actorId: 2,
        team: 'CT',
        weaponId: 'db_shotgun',
        pos: { x: 3, y: 1, z: 3 },
      });
    }
    const sgExport = RR.exportHistorySyncForViewer(vo);
    const { ctx: sgClient } = createSandbox(['js/replay-timeline.js']);
    sgClient.RoundReplay.importHistorySync(sgExport);
    const sgEvents = sgClient.RoundReplay.exportHistorySyncForViewer(vo).rounds[0].events;
    expect(sgEvents.map((e: any) => [e.eventId, e.pelletIdx])).toEqual([
      ['shot_sg_0', 0],
      ['shot_sg_1', 1],
      ['shot_sg_2', 2],
    ]);
  });
});

describe('V4 Wave 1a — #22 (W06/W07/W08): Replay Endpoint Persistence & Knife Recovery Tombstone Idempotency', () => {
  it('preserves recoverPos, dropPos, impactPos, p, knifeId, boltId, flareId, crateId, hitActorId, stuck across export -> import -> re-export', () => {
    const { ctx: hostCtx } = createSandbox(['js/replay-timeline.js']);
    const { ctx: cliCtx } = createSandbox(['js/replay-timeline.js']);
    const hRR = hostCtx.RoundReplay;
    const cRR = cliCtx.RoundReplay;

    const actors = [{ id: 1, team: 'CT' }, { id: 2, team: 'T' }];
    hRR.beginMatch({ matchGen: 7 });
    hRR.beginRound({ round: 1, half: 1, matchGen: 7, actors, startTime: 0 });

    hRR.recordEvent({
      eventId: 'v9_bolt_hit_b1',
      type: 'v9_bolt_hit',
      t: 1.2,
      actorId: 1,
      team: 'CT',
      boltId: 'b1',
      hitActorId: 2,
      stuck: true,
      pos: { x: 4.5, y: 1.4, z: -2.1 },
      impactPos: { x: 4.5, y: 1.4, z: -2.1 },
      p: [4.5, 1.4, -2.1],
      weaponId: 'crossbow',
      visibleToTeams: ['CT', 'T'],
    });
    hRR.recordEvent({
      eventId: 'v9_knife_hit_k1',
      type: 'v9_knife_hit',
      t: 2.0,
      actorId: 1,
      team: 'CT',
      knifeId: 'k1',
      hitActorId: 2,
      stuck: true,
      pos: { x: 0, y: 1, z: -1 },
      recoverPos: { x: 0, y: 0.04, z: -1 },
      weaponId: 'throwing_knife',
      visibleToTeams: ['CT', 'T'],
    });
    hRR.recordEvent({
      eventId: 'v9_knife_rec_k1',
      type: 'v9_knife_rec',
      t: 2.5,
      actorId: 1,
      team: 'CT',
      knifeId: 'k1',
      stuck: false,
      recoverPos: { x: 0, y: 0.04, z: -1 },
      weaponId: 'throwing_knife',
      visibleToTeams: ['CT', 'T'],
    });
    hRR.recordEvent({
      eventId: 'v9_flare_land_f1',
      type: 'v9_flare_land',
      t: 3.1,
      actorId: 1,
      team: 'CT',
      flareId: 'f1',
      crateId: 'crate_f1',
      kind: 'supply',
      pos: { x: 8, y: 0, z: -5 },
      dropPos: { x: 8, y: 0.2, z: -5 },
      weaponId: 'flare_gun',
      visibleToTeams: ['CT', 'T'],
    });

    const vo = { viewerId: 1, viewerTeam: 'CT', matchOver: false };
    const hist1 = hRR.exportHistorySyncForViewer(vo);
    expect(cRR.importHistorySync(hist1)).toBe(true);
    const hist2 = cRR.exportHistorySyncForViewer(vo);
    const frame = cRR.getFrameAt(4.0, vo);

    for (const evList of [hist1.rounds[0].events, hist2.rounds[0].events, frame.events]) {
      const bolt = evList.find((e: any) => e.type === 'v9_bolt_hit');
      expect(bolt.boltId).toBe('b1');
      expect(bolt.hitActorId).toBe('2');
      expect(bolt.stuck).toBe(true);
      expect(bolt.impactPos).toEqual({ x: 4.5, y: 1.4, z: -2.1 });
      expect(bolt.p).toEqual({ x: 4.5, y: 1.4, z: -2.1 });

      const khit = evList.find((e: any) => e.type === 'v9_knife_hit');
      expect(khit.knifeId).toBe('k1');
      expect(khit.hitActorId).toBe('2');
      expect(khit.stuck).toBe(true);
      expect(khit.recoverPos).toEqual({ x: 0, y: 0.04, z: -1 });

      const krec = evList.find((e: any) => e.type === 'v9_knife_rec');
      expect(krec.knifeId).toBe('k1');
      expect(krec.stuck).toBe(false);
      expect(krec.recoverPos).toEqual({ x: 0, y: 0.04, z: -1 });

      const flare = evList.find((e: any) => e.type === 'v9_flare_land');
      expect(flare.flareId).toBe('f1');
      expect(flare.crateId).toBe('crate_f1');
      expect(flare.kind).toBe('supply');
      expect(flare.dropPos).toEqual({ x: 8, y: 0.2, z: -5 });
    }
  });

  it('enforces terminal idempotent recovery tombstones in createThrowingKnifeManager even when v9_knife_rec arrives BEFORE v9_knife_hit', () => {
    const { ctx } = createSandbox(['js/weapons-v9.js']);
    const km = ctx.WeaponsV9.createThrowingKnifeManager();

    const actor = {
      id: 1,
      alive: true,
      pos: { x: 0, y: 0, z: -1 },
      inv: { throwingKnife: { id: 'throwing_knife', mag: 0, reserve: 0 } },
    };

    // 1) Out-of-order: v9_knife_rec arrives BEFORE v9_knife_hit via markKnifeRecovered
    const m1 = km.markKnifeRecovered('k1', actor, { grantAmmo: true, recoverPos: { x: 0, y: 0.04, z: -1 } });
    expect(m1.ok).toBe(true);
    expect(m1.transitioned).toBe(true);
    expect(m1.ammoGranted).toBe(true);
    expect(actor.inv.throwingKnife.mag).toBe(1);
    expect(km.isRecovered('k1')).toBe(true);

    // Duplicate markKnifeRecovered MUST NOT grant ammo twice!
    const m2 = km.markKnifeRecovered('k1', actor, { grantAmmo: true });
    expect(m2.ok).toBe(true);
    expect(m2.transitioned).toBe(false);
    expect(m2.alreadyRecovered).toBe(true);
    expect(m2.ammoGranted).toBe(false);
    expect(actor.inv.throwingKnife.mag + actor.inv.throwingKnife.reserve).toBe(1);

    // Late v9_knife_hit MUST NOT spawn any stuck/in-flight knife!
    const ep = km.applyAuthoritativeHit({
      knifeId: 'k1',
      point: { x: 0, y: 1, z: -1 },
      recoverPos: { x: 0, y: 0.04, z: -1 },
      ownerId: 1,
      team: 'CT',
      stuck: true,
    });
    expect(ep.stuck).toBe(false);
    expect(ep.recovered).toBe(true);
    expect(km.getStuck()).toHaveLength(0);
    expect(km.getInFlight()).toHaveLength(0);
    expect(km.isRecovered('k1')).toBe(true);

    // spawnStuckKnife / registerStuck / throwKnife / importSnapshot also honor terminal tombstone
    expect(km.spawnStuckKnife('k1', { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 1, 'CT')).toBeNull();
    expect(km.throwKnife({ knifeId: 'k1', origin: { x: 0, y: 1, z: 0 }, dir: { x: 0, y: 0, z: -1 } }).ok).toBe(false);
    km.importSnapshot({
      seq: 5,
      inFlight: [{ knifeId: 'k1', pos: { x: 0, y: 1, z: 0 }, vel: { x: 0, y: 0, z: -20 }, age: 0.1, maxLife: 5 }],
      stuck: [{ knifeId: 'k1', pos: { x: 0, y: 0, z: -1 }, recovered: false }],
      recoveredKnives: [],
    });
    expect(km.getStuck()).toHaveLength(0);
    expect(km.getInFlight()).toHaveLength(0);

    // 2) Exact Astra #22 queue flow via tryRecoverKnife({ skipDistCheck: true, allowAnyPickup: true }) before hit
    const recEarly = km.tryRecoverKnife('k2', { id: 1 }, { skipDistCheck: true, allowAnyPickup: true });
    expect(recEarly.ok).toBe(true);
    expect(km.isRecovered('k2')).toBe(true);
    km.applyAuthoritativeHit({
      knifeId: 'k2',
      point: { x: 0, y: 1, z: -1 },
      recoverPos: { x: 0, y: 0.04, z: -1 },
      ownerId: 1,
      team: 'CT',
      stuck: true,
    });
    expect(km.getStuck()).toHaveLength(0);
    expect(km.isRecovered('k2')).toBe(true);
  });
});

describe('V4 Wave 1a — #07 & #09 (F07): Unified Fire/Extinguish Causal Ordering & Single Shared Legacy Patch', () => {
  it('#07: enforces unified causal ordering for BOTH live extinguishFireBySmoke and delayed applyExtinguishHistoryToFire across all arrival orders', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
      'js/effects.js',
    ]);

    const res = run<{
      helperChecks: Record<string, boolean>;
      reverseCellsAfterVu: number;
      reverseCellsAfterEffects: number;
      nearResult: Array<[string, number]>;
      nearWithUntimestampedGhost: Array<[string, number]>;
      permResults: Array<{ name: string; ids: string[] }>;
      skipHistoryCount: number;
    }>(`
      const t = new THREE.Texture();
      globalThis.Tex = { sprites: { atlas: t, hole: t, blood: t, scorch: t, slashMark: t, tracer: t, flash: t, ring: t } };
      globalThis.Sound = { has: () => true, play() {} };

      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();
      const sc = new THREE.Scene();

      // 0) Direct canonical helper checks
      const helperChecks = {
        eidExtinguishesOlder: VolumetricUtil.isExtinguishCausallyValidForFire({ round: 4, eid: 204, ht: 1 }, { round: 4, eid: 203, ht: 0.5 }),
        eidBlocksNewer: VolumetricUtil.isExtinguishCausallyValidForFire({ round: 4, eid: 204, ht: 1 }, { round: 4, eid: 205, ht: 2 }),
        htBlocksNewer: VolumetricUtil.isExtinguishCausallyValidForFire({ round: 4, ht: 1 }, { round: 4, ht: 2 }),
        htExtinguishesOlder: VolumetricUtil.isExtinguishCausallyValidForFire({ round: 4, ht: 2 }, { round: 4, ht: 1 }),
        crossRoundBlocked: VolumetricUtil.isExtinguishCausallyValidForFire({ round: 3, eid: 999, ht: 99 }, { round: 4, eid: 1, ht: 1 }),
        untimestampedHistoryBlockedForTimestampedFire: VolumetricUtil.isExtinguishCausallyValidForFire({ round: 4 }, { round: 4, eid: 205, ht: 2.05 }, { isHistoryReplay: true }),
      };

      // 1) Exact Astra #07 reverse: F(eid:205, ht:2) exists, older ext(eid:204, ht:1) arrives
      VolumetricUtil.clearAll();
      Effects.init(sc, w);
      Effects.fire(new THREE.Vector3(1, 0, 1), 7.5, 3.3, {
        id: 'F', round: 4, eid: 205, ht: 2, cells: [[1, 0, 1]], world: w,
      });
      VolumetricUtil.extinguishFireBySmoke({ x: 1, y: 0, z: 1 }, 4.4, w, {
        round: 4, eid: 204, ht: 1, cells: [[1, 0, 1]],
      });
      const reverseCellsAfterVu = VolumetricUtil.getFires().find((f) => f.id === 'F')?.cells.filter((c) => c.active).length ?? 0;
      Effects.extinguishFiresNear(new THREE.Vector3(1, 0, 1), 4.4, { round: 4, eid: 204, ht: 1 });
      const reverseCellsAfterEffects = VolumetricUtil.getFires().find((f) => f.id === 'F')?.cells.filter((c) => c.active).length ?? 0;

      // 2) Exact Astra #07 near: old(x=8, eid:203), ext(x=0, r=4.4, eid:204), new(x=0, eid:205)
      VolumetricUtil.clearAll();
      Effects.init(sc, w);
      Effects.fire(new THREE.Vector3(8, 0, 0), 7.5, 3.3, { id: 'old', round: 4, eid: 203, ht: 2.03, cells: [[8, 0, 0]], world: w });
      VolumetricUtil.extinguishFireBySmoke({ x: 0, y: 0, z: 0 }, 4.4, w, { round: 4, eid: 204, ht: 2.04 });
      Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.3, { id: 'new', round: 4, eid: 205, ht: 2.05, cells: [[0, 0, 0]], world: w });
      const nearResult = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);

      // 2b) Even if an untimestamped extinguishFireBySmoke ran alongside a timestamped recordExtinguishZone, new(205) MUST NOT be swallowed!
      VolumetricUtil.clearAll();
      Effects.init(sc, w);
      Effects.fire(new THREE.Vector3(8, 0, 0), 7.5, 3.3, { id: 'old', round: 4, eid: 203, ht: 2.03, cells: [[8, 0, 0]], world: w });
      VolumetricUtil.extinguishFireBySmoke({ x: 0, y: 0, z: 0 }, 4.4, w, { round: 4 }); // legacy untimestamped call
      VolumetricUtil.recordExtinguishZone({ pos: { x: 0, y: 0, z: 0 }, radius: 4.4, round: 4, eid: 204, ht: 2.04, matchedExisting: false });
      Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.3, { id: 'new', round: 4, eid: 205, ht: 2.05, cells: [[0, 0, 0]], world: w });
      const nearWithUntimestampedGhost = VolumetricUtil.getFires().map((f) => [f.id, f.cells.filter((c) => c.active).length]);

      // 3) Same-point causal sandwich: 203 extinguished by 204, 205 survives under EVERY arrival permutation!
      const perms = [
        ['203-204-205', ['203', '204', '205']],
        ['204-203-205', ['204', '203', '205']],
        ['205-204-203', ['205', '204', '203']],
        ['204-205-203', ['204', '205', '203']],
      ];
      const permResults = [];
      for (const [name, seq] of perms) {
        VolumetricUtil.clearAll();
        Effects.init(sc, w);
        for (const step of seq) {
          if (step === '203') {
            Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.3, { id: 'f203', round: 4, eid: 203, ht: 1, cells: [[0, 0, 0]], world: w });
          } else if (step === '204') {
            VolumetricUtil.extinguishFireBySmoke({ x: 0, y: 0, z: 0 }, 4.4, w, { round: 4, eid: 204, ht: 2, cells: [[0, 0, 0]] });
          } else {
            Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.3, { id: 'f205', round: 4, eid: 205, ht: 3, cells: [[0, 0, 0]], world: w });
          }
        }
        permResults.push({ name, ids: VolumetricUtil.getFires().map((f) => f.id) });
      }

      // 4) skipHistoryRecord: true suppresses duplicate history recording
      VolumetricUtil.clearAll();
      VolumetricUtil.extinguishFireBySmoke({ x: 0, y: 0, z: 0 }, 4.4, w, { round: 4, eid: 300, ht: 5, skipHistoryRecord: true });
      const skipHistoryCount = VolumetricUtil.getExtinguishHistory().length;

      ({
        helperChecks,
        reverseCellsAfterVu,
        reverseCellsAfterEffects,
        nearResult,
        nearWithUntimestampedGhost,
        permResults,
        skipHistoryCount,
      });
    `);

    expect(res.helperChecks.eidExtinguishesOlder).toBe(true);
    expect(res.helperChecks.eidBlocksNewer).toBe(false);
    expect(res.helperChecks.htBlocksNewer).toBe(false);
    expect(res.helperChecks.htExtinguishesOlder).toBe(true);
    expect(res.helperChecks.crossRoundBlocked).toBe(false);
    expect(res.helperChecks.untimestampedHistoryBlockedForTimestampedFire).toBe(false);

    expect(res.reverseCellsAfterVu).toBe(1);
    expect(res.reverseCellsAfterEffects).toBe(1);
    expect(res.nearResult).toEqual([['old', 1], ['new', 1]]);
    expect(res.nearWithUntimestampedGhost).toEqual([['old', 1], ['new', 1]]);
    for (const p of res.permResults) {
      expect(p.ids, `permutation ${p.name}`).toEqual(['f205']);
    }
    expect(res.skipHistoryCount).toBe(0);
  });

  it('#09: shares a single patch for legacy ID-less fire snapshots with zero duplicates while keeping distinct-ID overlapping fires A & B independent', () => {
    const { run } = createSandbox([
      'lib/three.min.js',
      'js/core.js',
      'js/env-destruct-doors.js',
      'js/world.js',
      'js/volumetric-util.js',
      'js/effects.js',
    ]);

    const res = run<{
      explicitPatchIds: string[];
      explicitFxPatchId: string | null;
      explicitSameRef: boolean;
      repeatCreatedFlags: boolean[];
      legacyFallbackIds: string[];
      legacyFallbackFxPatchId: string | null;
      abRem: Array<{ id: string; remaining: number }>;
    }>(`
      const t = new THREE.Texture();
      globalThis.Tex = { sprites: { atlas: t, hole: t, blood: t, scorch: t, slashMark: t, tracer: t, flash: t, ring: t } };
      globalThis.Sound = { has: () => true, play() {} };

      const w = new World(-24, 24, 4);
      w.add(-20, -1, -20, 20, 0, 20, 'concrete');
      w.build();
      const sc = new THREE.Scene();

      // 1) Explicit shared-patch API: importFireSnapshotsWithPatches -> Effects.fire(..., { patch })
      VolumetricUtil.clearAll();
      Effects.init(sc, w);
      const snap = [{ p: [0, 0, 0], life: 7.5, age: 4 }];
      const imported1 = VolumetricUtil.importFireSnapshotsWithPatches(snap, w, 10, { round: 4 });
      const firstEntry = imported1[0];
      const fx1 = Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.3, {
        patch: firstEntry.patch,
        elapsed: 4,
        createdAt: 6,
        world: w,
      });
      const explicitPatchIds = VolumetricUtil.getFires().map((f) => f.id);
      const explicitFxPatchId = fx1 && fx1.patch ? fx1.patch.id : null;
      const explicitSameRef = Boolean(fx1 && fx1.patch === firstEntry.patch);

      // Re-importing the same ID-less snapshot creates 0 duplicates
      const imported2 = VolumetricUtil.importFireSnapshotsWithPatches(snap, w, 10, { round: 4 });
      const repeatCreatedFlags = [firstEntry.created, imported2[0].created];

      // 2) Legacy caller path (no f.id, passes patch: null after importFireSnapshots): STILL shares single fire_1!
      VolumetricUtil.clearAll();
      Effects.init(sc, w);
      VolumetricUtil.importFireSnapshots(snap, w, 10, { round: 4 });
      const fxLegacy = Effects.fire(new THREE.Vector3(0, 0, 0), 7.5, 3.3, {
        id: undefined,
        patch: null,
        elapsed: 4,
        createdAt: 6,
        world: w,
      });
      const legacyFallbackIds = VolumetricUtil.getFires().map((f) => f.id);
      const legacyFallbackFxPatchId = fxLegacy && fxLegacy.patch ? fxLegacy.patch.id : null;

      // 3) Distinct-ID overlapping fires A (3.5s rem) & B (6.5s rem) stay 100% independent!
      VolumetricUtil.clearAll();
      Effects.init(sc, w);
      const abEntries = VolumetricUtil.importFireSnapshotsWithPatches([
        { id: 'A', p: [1, 0, 1], life: 7.5, age: 4 },
        { id: 'B', p: [1, 0, 1], life: 7.5, age: 1 },
      ], w, 10, { round: 4 });
      for (const e of abEntries) {
        Effects.fire(new THREE.Vector3(1, 0, 1), e.patch.life, e.patch.maxR, {
          id: e.patch.id,
          patch: e.patch,
          elapsed: 10 - e.patch.createdAt,
          createdAt: e.patch.createdAt,
          world: w,
        });
      }
      const abRem = VolumetricUtil.exportFireSnapshots(10).map((x) => ({ id: x.id, remaining: x.life - x.age }));

      ({
        explicitPatchIds,
        explicitFxPatchId,
        explicitSameRef,
        repeatCreatedFlags,
        legacyFallbackIds,
        legacyFallbackFxPatchId,
        abRem,
      });
    `);

    expect(res.explicitPatchIds).toHaveLength(1);
    expect(res.explicitFxPatchId).toBe(res.explicitPatchIds[0]);
    expect(res.explicitSameRef).toBe(true);
    expect(res.repeatCreatedFlags).toEqual([true, false]);

    expect(res.legacyFallbackIds).toHaveLength(1);
    expect(res.legacyFallbackFxPatchId).toBe(res.legacyFallbackIds[0]);

    expect(res.abRem).toEqual([
      { id: 'A', remaining: 3.5 },
      { id: 'B', remaining: 6.5 },
    ]);
  });
});
