import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  SANDSTORM_KITS,
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_MAX,
  SANDSTORM_KIT_VERSION_V9,
  SANDSTORM_SUPPORTED_KIT_VERSIONS,
  isSandstormWeatherLocked,
} from '../../src/shared/sandstorm-catalog';

function createProtoVm(opts: { feedbackOpen?: boolean; extraFiles?: string[]; excludeFiles?: string[] } = {}) {
  const soundCalls: Array<{ name: string; pos?: unknown; opts?: unknown }> = [];
  const docListeners: Record<string, Array<(e: any) => void>> = {};
  const winListeners: Record<string, Array<(e: any) => void>> = {};
  const ctx: Record<string, any> = {
    console,
    performance,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    TextEncoder,
    TextDecoder,
    URL,
    innerWidth: 1280,
    innerHeight: 720,
    location: { href: 'http://127.0.0.1:4179/sandstorm/', origin: 'http://127.0.0.1:4179', protocol: 'http:', host: '127.0.0.1:4179' },
    sessionStorage: {
      _m: new Map<string, string>(),
      getItem(k: string) { return this._m.get(k) ?? null; },
      setItem(k: string, v: string) { this._m.set(k, String(v)); },
      removeItem(k: string) { this._m.delete(k); },
    },
    localStorage: {
      _m: new Map<string, string>(),
      getItem(k: string) { return this._m.get(k) ?? null; },
      setItem(k: string, v: string) { this._m.set(k, String(v)); },
      removeItem(k: string) { this._m.delete(k); },
    },
    document: {
      activeElement: null,
      hidden: false,
      pointerLockElement: null,
      getElementById: () => null,
      addEventListener(type: string, fn: (e: any) => void) {
        (docListeners[type] ||= []).push(fn);
      },
      removeEventListener() {},
      exitPointerLock() {},
    },
    HUD: {
      isChatOpen: false,
      buyOpen: false,
      radioOpen: false,
      setPrompt() {},
      setContextTarget() {},
      hideDeath() {},
      center() {},
      killfeed() {},
      moneyFlash() {},
      radioToast() {},
      radioStatus() {},
      openBuy() {},
    },
    Sound: {
      init() {},
      has: () => true,
      play(name: string, o?: unknown) { soundCalls.push({ name, opts: o }); },
      playAt(name: string, pos: unknown, o?: unknown) { soundCalls.push({ name, pos, opts: o }); },
    },
    Effects: {
      fires: [] as any[],
      disrupts: [] as any[],
      extinguished: [] as any[],
      fire(pos: any, life: number, rad: number, o?: any) {
        const entry = { pos: pos.clone ? pos.clone() : pos, life, rad, opts: o };
        this.fires.push(entry);
        return entry;
      },
      extinguishFireCells(cells: any) { this.extinguished.push(cells); },
      extinguishFiresNear(pos: any, r: number) { this.extinguished.push({ pos, r }); return 1; },
      steamPuff() {},
      smokeDisrupt(d: any) { this.disrupts.push(d); },
      shatter() {},
      impact() {},
    },
    FeedbackReporter: {
      _open: Boolean(opts.feedbackOpen),
      isOpen() { return this._open; },
      recordEvent() {},
    },
    addEventListener(type: string, fn: (e: any) => void) {
      (winListeners[type] ||= []).push(fn);
    },
    removeEventListener() {},
  };
  ctx.window = ctx;
  ctx.self = ctx;
  const vmCtx = vm.createContext(ctx);
  const excludeSet = new Set(opts.excludeFiles || []);
  const files = [
    'public/sandstorm/lib/three.min.js',
    'public/sandstorm/js/core.js',
    'public/sandstorm/js/weapons.js',
    'public/sandstorm/js/qol-tactics.js',
    'public/sandstorm/js/weather-presets.js',
    'public/sandstorm/js/env-destruct-doors.js',
    'public/sandstorm/js/world.js',
    'public/sandstorm/js/modes-v9.js',
    'public/sandstorm/js/game.js',
    'public/sandstorm/js/net.js',
    ...(opts.extraFiles || []),
  ].filter((f) => !excludeSet.has(f));
  for (const f of files) {
    vm.runInContext(fs.readFileSync(f, 'utf8'), vmCtx, { filename: f });
  }
  return {
    ctx: vmCtx,
    soundCalls,
    docListeners,
    winListeners,
    run: <T = any>(code: string): T => vm.runInContext(code, vmCtx) as T,
  };
}

describe('Rework Wave 1 Node — Protocol, Authority, Security & Sync (#01, #03, #04, #05, #06, #07, #26, #31)', () => {
  it('Finding #01: redacts Prop Hunt hiders across public/hunter/spec snapshots, WS/P2P binary 0x01 poses, st[25].ph, worldInit, reconnect, and blocks spectator lock/freecam', () => {
    const { run } = createProtoVm();
    const res = run(`(() => {
      let hunterP2pCanSeeHider = false;
      const world = {
        boxes: [],
        clear(x0, y0, z0, x1, y1, z1) {
          // Hunter P2P stands at x=2, Hunter WS stands at x=-20
          if (Math.abs(x0 - 2) < 0.5) return hunterP2pCanSeeHider;
          return false;
        },
      };
      const mkActor = (id, pid, team, opts = {}) => ({
        id,
        pid,
        team,
        remote: !!opts.remote,
        isPlayer: !!opts.isPlayer,
        isBot: false,
        alive: true,
        disconnected: false,
        hp: 100,
        maxHp: 100,
        armor: 0,
        money: 0,
        kills: 0,
        deaths: 0,
        assists: 0,
        mvp: 0,
        pos: new THREE.Vector3(opts.x || 0, opts.y || 0, opts.z || 0),
        prevPos: new THREE.Vector3(opts.x || 0, opts.y || 0, opts.z || 0),
        vel: new THREE.Vector3(opts.vx || 0, 0, opts.vz || 0),
        yaw: opts.yaw || 0,
        pitch: 0,
        duckAmt: 0,
        slideAmt: 0,
        spawnSeq: 1,
        slot: 'primary',
        inv: { primary: null, secondary: null, knife: { id: 'knife' }, nades: { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }, c4: false, defuser: false, zeus: null },
        weapon: null,
        events: [],
        skinOf: () => 'default',
        eyePos() { return new THREE.Vector3(this.pos.x, this.pos.y + 1.55, this.pos.z); },
        ...opts,
      });

      const hostHunter = mkActor(1, 1, 'CT', { isPlayer: true, isHunter: true, x: -30, z: 0 });
      const guestHunterWs = mkActor(2, 2, 'CT', { remote: true, isHunter: true, x: -20, z: 0 });
      const guestHunterP2p = mkActor(3, 3, 'CT', { remote: true, isHunter: true, x: 2, z: 0 });
      const guestHider = mkActor(4, 4, 'T', {
        remote: true,
        isProp: true,
        propId: 'pc_desk',
        propDims: { w: 1.2, h: 0.9, d: 0.7 },
        propFacingLocked: true,
        propLockedYaw: 1.15,
        yaw: 2.7,
        x: 12.345,
        y: 0,
        z: -8.765,
        vx: 1.5,
        vz: -0.5,
      });

      const g = Object.assign(Object.create(Game.prototype), {
        time: 10,
        opts: { mode: 'prophunt', map: 'dust' },
        actors: [hostHunter, guestHunterWs, guestHunterP2p, guestHider],
        drops: [],
        fires: [],
        pings: [],
        world,
        map: { id: 'dust', bounds: { minX: -50, maxX: 50, minY: -2, maxY: 20, minZ: -50, maxZ: 50 } },
        frozen: false,
        over: false,
        infiniteAmmo: false,
        emit() {},
        playAt() {},
        center() {},
        archiveMatch() {},
      });
      const md = new ModesV9.ModePropHunt(g);
      md.phase = 'live';
      md.round = 1;
      md.t = 90;
      g.mode = md;

      // 1) ModePropHunt.getSnapshot allowlist check
      const snapRoles = {};
      for (const role of ['public', 'hunter', 'spec', 'spectator', '', undefined, 'unknown']) {
        const s = md.getSnapshot(role);
        snapRoles[String(role)] = { redacted: !!s.hidersRedacted, hasHiders: 'hiders' in s, aliveCount: s.hidersAlive };
      }
      const hostSnap = md.getSnapshot('host');
      const hiderSnap = md.getSnapshot('hider');

      // 2) Wire capture on REAL NetConn + NetHost for WS, P2P, Spectator, Reconnect
      const wsSent = [];
      const p2pFastSent = [];
      const p2pRelSent = [];
      const conn = new NetConn('ws://127.0.0.1:4179/api/arena/ws?room=ABC123&proto=sandstorm');
      conn.id = 1;
      conn.role = 'host';
      conn.ws = {
        readyState: 1,
        bufferedAmount: 0,
        send(data) { wsSent.push(data); },
      };
      conn.peers.set(3, {
        pid: 3, closed: false, fastOpen: true, relOpen: true, transport: 'p2p',
        fast: { readyState: 'open', bufferedAmount: 0, send(d) { p2pFastSent.push({ pid: 3, data: d }); } },
        rel: { readyState: 'open', bufferedAmount: 0, send(d) { p2pRelSent.push({ pid: 3, data: d }); } },
      });
      conn.peers.set(4, {
        pid: 4, closed: false, fastOpen: true, relOpen: true, transport: 'p2p',
        fast: { readyState: 'open', bufferedAmount: 0, send(d) { p2pFastSent.push({ pid: 4, data: d }); } },
        rel: { readyState: 'open', bufferedAmount: 0, send(d) { p2pRelSent.push({ pid: 4, data: d }); } },
      });
      Lobby.spectators = [{ pid: 5, name: 'SpecViewer' }];

      const host = new NetHost(conn, { matchGen: 1 });
      host.attach(g);

      // Emit a disguise event while hider is concealed behind wall
      host.emit({ t: 'prophunt_disguise', id: 4, propId: 'pc_desk', dims: { w: 1.2, h: 0.9, d: 0.7 } });
      // Tick to trigger BOTH P2P (n%3===0) and WS (n%4===0) snapshots
      host.n = 11;
      host.postTick(); // n becomes 12 -> triggers P2P + WS + st + ev!

      // Also simulate reconnect sync for WS hunter (2), P2P hunter (3), hider (4), and spectator (5)
      host.sendSyncTo(2, true);
      host.sendSyncTo(3, true);
      host.sendSyncTo(4, true);
      host.sendSyncTo(5, true);

      const decodeWsItem = (raw) => {
        if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
          const u8 = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          const targetPid = (u8[1] << 8) | u8[2];
          const dec = decodeBinaryPoseFrame(raw);
          return { kind: 'bin', targetPid, msg: dec ? dec.msg : null };
        }
        const sep = raw.indexOf('|');
        const target = raw.slice(0, sep);
        return { kind: 'json', targetPid: target === '*' || target === '~' ? target : Number(target), msg: JSON.parse(raw.slice(sep + 1)) };
      };
      const decodeP2pItem = (entry) => {
        if (entry.data instanceof ArrayBuffer || ArrayBuffer.isView(entry.data)) {
          const dec = decodeBinaryPoseFrame(entry.data);
          return { kind: 'bin', targetPid: entry.pid, msg: dec ? dec.msg : null };
        }
        return { kind: 'json', targetPid: entry.pid, msg: JSON.parse(entry.data) };
      };

      const occludedWs = wsSent.map(decodeWsItem);
      const occludedP2p = p2pFastSent.concat(p2pRelSent).map(decodeP2pItem);
      const allToHunterOrSpec = occludedWs.concat(occludedP2p).filter((x) => x.targetPid === 2 || x.targetPid === 3 || x.targetPid === 5 || x.targetPid === '~' || x.targetPid === '*');
      const allToHider = occludedWs.concat(occludedP2p).filter((x) => x.targetPid === 4);

      const inspectLeak = (packets) => {
        let leakedHiderPose = false;
        let leakedPropId = false;
        let leakedCoord = false;
        let leakedMv9Hiders = false;
        let leakedFacingLockBit = false;
        for (const p of packets) {
          const m = p.msg;
          if (!m) continue;
          const str = JSON.stringify(m);
          if (str.includes('12.345') || str.includes('-8.765')) leakedCoord = true;
          if (str.includes('pc_desk')) leakedPropId = true;
          if (m.t === 's') {
            if (Array.isArray(m.A)) {
              for (const row of m.A) {
                if (row[0] === 4) leakedHiderPose = true;
                if (row[0] === 4 && (row[1] & 16384)) leakedFacingLockBit = true;
              }
            }
            if (m.m && m.m.mv9 && ('hiders' in m.m.mv9 || !m.m.mv9.hidersRedacted)) leakedMv9Hiders = true;
          }
          if (m.t === 'worldInit' && m.snap && m.snap.modeSnap && ('hiders' in m.snap.modeSnap || !m.snap.modeSnap.hidersRedacted)) {
            leakedMv9Hiders = true;
          }
          if (m.t === 'st' && Array.isArray(m.S)) {
            for (const row of m.S) {
              if (row[0] === 4 && row[25] && row[25].ph) leakedPropId = true;
            }
          }
        }
        return { leakedHiderPose, leakedPropId, leakedCoord, leakedMv9Hiders, leakedFacingLockBit, count: packets.length };
      };

      const occludedAudit = inspectLeak(allToHunterOrSpec);
      const hiderReceivedHiders = allToHider.some((p) => p.msg && p.msg.t === 's' && p.msg.m?.mv9?.hiders?.length === 1 && p.msg.A.some((r) => r[0] === 4));

      // 3) Now hunter P2P (pid 3) gains direct LOS to hider; hunter WS (pid 2) and spectator (pid 5) remain blocked!
      wsSent.length = 0;
      p2pFastSent.length = 0;
      p2pRelSent.length = 0;
      hunterP2pCanSeeHider = true;
      host.n = 23;
      host.postTick(); // n=24

      const losWs = wsSent.map(decodeWsItem);
      const losP2p = p2pFastSent.concat(p2pRelSent).map(decodeP2pItem);
      const p2pHunterPose = losP2p.find((x) => x.targetPid === 3 && x.msg?.t === 's')?.msg;
      const p2pHunterSt = losP2p.find((x) => x.targetPid === 3 && x.msg?.t === 'st')?.msg;
      const p2pHiderRow = p2pHunterPose?.A?.find((r) => r[0] === 4) || null;
      const p2pHiderStRow = p2pHunterSt?.S?.find((r) => r[0] === 4) || null;
      const wsHunterStillHidden = inspectLeak(losWs.filter((x) => x.targetPid === 2 || x.targetPid === 5));

      // 4) NetClient hides mirror when hider disappears from pose snapshot + enforces spectator/freecam lock
      const specClient = new NetClient({ id: 5, send(){}, sendFast(){}, transport: 'ws' }, { spec: true, matchGen: 1 });
      const hunterMirror = { id: 1, team: 'CT', alive: true, mirror: true, pos: new THREE.Vector3(), prevPos: new THREE.Vector3(), vel: new THREE.Vector3(), model: { root: { visible: true } } };
      const hiderMirror = { id: 4, team: 'T', isProp: true, propId: 'pc_desk', propDisguiseId: 'pc_desk', facingLocked: true, alive: true, mirror: true, pos: new THREE.Vector3(12, 0, -8), prevPos: new THREE.Vector3(), vel: new THREE.Vector3(), model: { root: { visible: true } } };
      const specGame = {
        time: 10,
        opts: { mode: 'prophunt' },
        player: { id: 99, team: 'CT', alive: false, hp: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3() },
        actors: [hunterMirror, hiderMirror],
        viewTarget: null,
        spectating: true,
        specFreeCam: false,
        deathT: 10,
        mode: new ModeMirror(null, 'prophunt'),
        toggleSpecFreeCam() { this.specFreeCam = !this.specFreeCam; return this.specFreeCam; },
        nextSpectate() {},
      };
      specGame.mode.g = specGame;
      specClient.attach(specGame);
      specClient.byId.set(1, hunterMirror);
      specClient.byId.set(4, hiderMirror);
      const freeCamToggleRes = specGame.toggleSpecFreeCam();
      specGame.nextSpectate(1);
      const specTarget1 = specGame.viewTarget?.id;
      specGame.nextSpectate(1);
      const specTarget2 = specGame.viewTarget?.id;

      // Feed a redacted snapshot (without actor 4) into specClient & verify hiderMirror is hidden & stripped
      specGame.specFreeCam = true;
      specGame.viewTarget = hiderMirror;
      specClient._dispatchMessage(1, { t: 's', mg: 1, sq: 1, ht: 10, m: { rd: 1, ph: 'live', sc: [0, 0] }, A: [[1, 2, -20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 1]], M: {} });
      specClient.update(0.016);

      Lobby.spectators = [];
      return {
        snapRoles,
        hostSnapHasHiders: !hostSnap.hidersRedacted && hostSnap.hiders?.length === 1,
        hiderSnapHasHiders: !hiderSnap.hidersRedacted && hiderSnap.hiders?.length === 1,
        occludedAudit,
        hiderReceivedHiders,
        p2pHunterSeesVisibleHider: !!p2pHiderRow,
        p2pHunterGetsLockedYawNotCameraYaw: p2pHiderRow ? Math.abs(p2pHiderRow[8] - 1.15) < 0.01 : false,
        p2pHunterFacingLockBitMasked: p2pHiderRow ? (p2pHiderRow[1] & 16384) === 0 : false,
        p2pHunterSeesVisiblePropId: p2pHiderStRow?.[25]?.ph || '',
        wsHunterStillHidden,
        freeCamToggleRes,
        specFreeCamAfterUpdate: specGame.specFreeCam,
        specTarget1,
        specTarget2,
        specViewTargetAfterEject: specGame.viewTarget?.id,
        hiderMirrorVisibleAfterRedact: hiderMirror.model.root.visible,
        hiderMirrorPropAfterRedact: hiderMirror.propId,
      };
    })()`);

    for (const key of ['public', 'hunter', 'spec', 'spectator', '', 'undefined', 'unknown']) {
      expect(res.snapRoles[key]).toEqual({ redacted: true, hasHiders: false, aliveCount: 1 });
    }
    expect(res.hostSnapHasHiders).toBe(true);
    expect(res.hiderSnapHasHiders).toBe(true);
    expect(res.occludedAudit.count).toBeGreaterThan(0);
    expect(res.occludedAudit.leakedHiderPose).toBe(false);
    expect(res.occludedAudit.leakedPropId).toBe(false);
    expect(res.occludedAudit.leakedCoord).toBe(false);
    expect(res.occludedAudit.leakedMv9Hiders).toBe(false);
    expect(res.occludedAudit.leakedFacingLockBit).toBe(false);
    expect(res.hiderReceivedHiders).toBe(true);

    // Legal LOS -> only the hunter with LOS gets the prop pose & disguise; blocked hunter & spec stay redacted
    expect(res.p2pHunterSeesVisibleHider).toBe(true);
    expect(res.p2pHunterGetsLockedYawNotCameraYaw).toBe(true);
    expect(res.p2pHunterFacingLockBitMasked).toBe(true);
    expect(res.p2pHunterSeesVisiblePropId).toBe('pc_desk');
    expect(res.wsHunterStillHidden.leakedHiderPose).toBe(false);
    expect(res.wsHunterStillHidden.leakedPropId).toBe(false);
    expect(res.wsHunterStillHidden.leakedCoord).toBe(false);

    // Spectator lock & free-cam enforcement
    expect(res.freeCamToggleRes).toBe(false);
    expect(res.specFreeCamAfterUpdate).toBe(false);
    expect(res.specTarget1).toBe(1);
    expect(res.specTarget2).toBe(1);
    expect(res.specViewTargetAfterEject).toBe(1);
    expect(res.hiderMirrorVisibleAfterRedact).toBe(false);
    expect(res.hiderMirrorPropAfterRedact).toBe('');
  });

  it('Finding #03: real NetConn advertises kitVersion=2 + kitVersions=[1,2], completes v1 and v2 handshakes & reconnects, and rejects mismatched server kitVersion', async () => {
    const { run } = createProtoVm();
    const res = await run(`(async () => {
      const sentHellos = [];
      let nextWelcome = null;
      class MockWebSocket {
        constructor(url) {
          this.url = url;
          this.readyState = 0;
          this.binaryType = 'blob';
          setTimeout(() => {
            this.readyState = 1;
            if (this.onopen) this.onopen();
          }, 0);
        }
        send(raw) {
          if (typeof raw !== 'string' || !raw.startsWith('{')) return;
          const parsed = JSON.parse(raw);
          sentHellos.push(parsed);
          if (parsed.t === 'hello' && nextWelcome) {
            const payload = nextWelcome;
            setTimeout(() => {
              if (this.onmessage) this.onmessage({ data: '0|' + JSON.stringify(payload) });
            }, 0);
          }
        }
        close(code, reason) {
          this.readyState = 3;
          if (this.onclose) this.onclose({ code: code || 1000, reason: reason || '', wasClean: true });
        }
      }
      window.WebSocket = MockWebSocket;
      globalThis.WebSocket = MockWebSocket;

      // 1) Connect to v2 extended room (host, guest, spec)
      nextWelcome = { t: 'welcome', id: 1, role: 'host', sameLoadout: true, extendedKits: true, infiniteNades: true, kitVersion: 2 };
      const cHost = new NetConn('ws://127.0.0.1:4179/api/arena/ws?room=EXT201&proto=sandstorm');
      const wHost = await cHost.open('host', 'HostV9');
      cHost.close();

      nextWelcome = { t: 'welcome', id: 2, role: 'guest', sameLoadout: true, extendedKits: true, kitVersion: 2, reconnectToken: 'rc_token_1234567890' };
      const cGuest = new NetConn('ws://127.0.0.1:4179/api/arena/ws?room=EXT201&proto=sandstorm');
      const wGuest = await cGuest.open('guest', 'GuestV9');

      // Reconnect via internal _openSocket carries reconnectToken + kitVersion=2 + kitVersions=[1,2]
      nextWelcome = { t: 'welcome', id: 2, role: 'guest', rejoined: true, sameLoadout: true, extendedKits: true, kitVersion: 2, reconnectToken: 'rc_token_1234567890' };
      const wReconn = await cGuest._openSocket('guest', 'GuestV9', 5000);
      cGuest.close();

      // 2) Same real NetConn connects cleanly to legacy V8 6-kit v1 room
      nextWelcome = { t: 'welcome', id: 3, role: 'spec', sameLoadout: true, kitVersion: 1 };
      const cV1Spec = new NetConn('ws://127.0.0.1:4179/api/arena/ws?room=V80001&proto=sandstorm');
      const wV1Spec = await cV1Spec.open('spec', 'SpecV9');
      cV1Spec.close();

      // 3) Server sending mismatched kitVersion=99 is rejected by NetConn with kit_version
      nextWelcome = { t: 'welcome', id: 4, role: 'guest', sameLoadout: true, extendedKits: true, kitVersion: 99 };
      const cBad = new NetConn('ws://127.0.0.1:4179/api/arena/ws?room=BAD999&proto=sandstorm');
      let badErrCode = '';
      try {
        await cBad.open('guest', 'BadGuest');
      } catch (e) {
        badErrCode = e && e.code ? e.code : 'unknown';
      }

      // 4) normLobbyOpts resets kitVersion from 2 back to 1 when extendedKits is toggled off
      const extOpts = normLobbyOpts({ mode: 'comp', sameLoadout: true, extendedKits: true });
      const backToV1Opts = normLobbyOpts({ extendedKits: false, infiniteNades: false }, extOpts);

      return {
        sameLoadoutVersion: SameLoadout.version,
        sameLoadoutMaxVersion: SameLoadout.maxVersion,
        sameLoadoutSupported: SameLoadout.supportedVersions,
        sameLoadoutKitsMatchCatalog: JSON.stringify(SameLoadout.kits),
        sentHellos,
        wHostVer: wHost.kitVersion,
        wGuestVer: wGuest.kitVersion,
        wReconnRejoined: !!wReconn.rejoined,
        wV1SpecVer: wV1Spec.kitVersion,
        badErrCode,
        extKitVer: extOpts.kitVersion,
        backToV1KitVer: backToV1Opts.kitVersion,
        maxActiveNades: ModesV9.MAX_ACTIVE_NADES,
        mutatorExclusions: ['randomgun', 'pistol', 'sniper', 'scout'].map((m) => ({
          mut: m,
          v8Allowed: SameLoadout.allowed('comp', [m]),
          v9Allowed: ModesV9.canUseExtendedSameLoadout('comp', [m], { extendedKits: true }),
        })),
      };
    })()`);

    expect(res.sameLoadoutVersion).toBe(SANDSTORM_KIT_VERSION);
    expect(res.sameLoadoutMaxVersion).toBe(SANDSTORM_KIT_VERSION_MAX);
    expect(res.sameLoadoutSupported).toEqual([...SANDSTORM_SUPPORTED_KIT_VERSIONS]);
    expect(JSON.parse(res.sameLoadoutKitsMatchCatalog)).toEqual(SANDSTORM_KITS);
    expect(res.sentHellos.length).toBeGreaterThanOrEqual(4);
    for (const h of res.sentHellos) {
      expect(h.kitVersion).toBe(SANDSTORM_KIT_VERSION_V9);
      expect(h.kitVersions).toEqual([1, 2]);
    }
    expect(res.sentHellos[2].reconnectToken).toBe('rc_token_1234567890');
    expect(res.wHostVer).toBe(2);
    expect(res.wGuestVer).toBe(2);
    expect(res.wReconnRejoined).toBe(true);
    expect(res.wV1SpecVer).toBe(1);
    expect(res.badErrCode).toBe('kit_version');
    expect(res.extKitVer).toBe(2);
    expect(res.backToV1KitVer).toBe(1);
    expect(res.maxActiveNades).toBeLessThanOrEqual(12);
    for (const ex of res.mutatorExclusions) {
      expect(ex.v8Allowed).toBe(false);
      expect(ex.v9Allowed).toBe(false);
    }
  });

  it('Finding #04: separates wping mg (matchGen) from ammoMag/am across match 1 & rematch for 0, 1, 30, and unknown ammo, teammate-only unicast, enemy hidden, stale-gen dropped, legacy fallback preserved', () => {
    const { run } = createProtoVm();
    const res = run(`(() => {
      const sentPackets = [];
      const hostConn = {
        id: 1,
        sendTo(pid, msg) { sentPackets.push({ to: pid, msg: JSON.parse(JSON.stringify(msg)) }); },
      };

      const runMatchScenario = (matchGen) => {
        sentPackets.length = 0;
        const host = new NetHost(hostConn, { matchGen });
        const mkA = (id, pid, team, opts = {}) => ({
          id, pid, team, name: opts.name || ('P' + id), alive: true, disconnected: false,
          remote: !!opts.remote, isPlayer: !!opts.isPlayer,
          pos: new THREE.Vector3(opts.x || 0, 0, opts.z || 0), yaw: 0, pitch: -0.1,
          eyePos(out) { return (out || new THREE.Vector3()).set(this.pos.x, 1.55, this.pos.z); },
          forward(out) { return (out || new THREE.Vector3()).set(0, -0.15, -1).normalize(); },
        });
        const ctHost = mkA(1, 1, 'CT', { isPlayer: true, name: 'HostCT' });
        const ctAlly = mkA(2, 11, 'CT', { remote: true, name: 'AllyCT', x: 1 });
        const tEnemy = mkA(3, 22, 'T', { remote: true, name: 'EnemyT', x: 10 });
        const hostGame = Object.assign(Object.create(Game.prototype), {
          time: 10,
          net: host,
          client: false,
          mode: { id: 'comp', round: 1 },
          player: ctHost,
          actors: [ctHost, ctAlly, tEnemy],
          drops: [
            { nid: 101, c4: false, pos: new THREE.Vector3(0, 0.04, -5), ammoKnown: true, inst: { id: 'ak47', mag: 0, reserve: 0, def: { name: 'AK-47' } } },
            { nid: 102, c4: false, pos: new THREE.Vector3(0, 0.04, -5.2), ammoKnown: true, inst: { id: 'awp', mag: 1, reserve: 10, def: { name: 'AWP' } } },
            { nid: 103, c4: false, pos: new THREE.Vector3(0, 0.04, -5.4), ammoKnown: true, inst: { id: 'm4a4', mag: 30, reserve: 90, def: { name: 'M4A4' } } },
            { nid: 104, c4: false, pos: new THREE.Vector3(0, 0.04, -5.6), ammoKnown: false, inst: { id: 'deagle', mag: 7, reserve: 35, def: { name: 'Desert Eagle' } } },
          ],
          pings: [],
          world: { clear: () => true },
        });
        host.attach(hostGame);

        for (const did of [101, 102, 103, 104]) {
          hostGame.pingGroundWeapon(ctHost, { dropId: did });
        }

        // Feed packets to CT ally NetClient and T enemy NetClient
        const allyClient = new NetClient({ id: 11 }, { matchGen });
        const allyGame = Object.assign(Object.create(Game.prototype), {
          time: 10, client: true, spectatorOnly: false,
          player: { team: 'CT', pos: new THREE.Vector3(1, 0, 0) }, pings: [],
        });
        allyClient.g = allyGame;

        const enemyClient = new NetClient({ id: 22 }, { matchGen });
        const enemyGame = Object.assign(Object.create(Game.prototype), {
          time: 10, client: true, spectatorOnly: false,
          player: { team: 'T', pos: new THREE.Vector3(10, 0, 0) }, pings: [],
        });
        enemyClient.g = enemyGame;

        for (const p of sentPackets) {
          if (p.to === 11) allyClient._dispatchMessage(1, p.msg);
          if (p.to === 22) enemyClient._dispatchMessage(1, p.msg);
        }
        // Also test if an enemy somehow received a leaked CT packet: client-side guard must still hide it!
        if (sentPackets[0]) enemyClient._dispatchMessage(1, sentPackets[0].msg);

        return {
          recipients: [...new Set(sentPackets.map((x) => x.to))],
          wireMgs: sentPackets.map((x) => x.msg.mg),
          allyPings: allyGame.pings.map((p) => {
            const fp = QolTactics.formatWeaponPing(p, allyGame.player.pos);
            return {
              dropId: p.dropId,
              ammoKnown: p.ammoKnown,
              mag: p.mag,
              reserve: p.reserve,
              fmt: fp ? fp.label : '',
            };
          }),
          enemyPingCount: enemyGame.pings.length,
          capturedPackets: sentPackets.slice(),
        };
      };

      const m1 = runMatchScenario(1);
      const m2 = runMatchScenario(2);

      // Stale match-1 wping arriving during match 2 MUST be dropped!
      const m2Client = new NetClient({ id: 11 }, { matchGen: 2 });
      const m2Game = Object.assign(Object.create(Game.prototype), {
        time: 20, client: true, spectatorOnly: false,
        player: { team: 'CT', pos: new THREE.Vector3() }, pings: [],
      });
      m2Client.g = m2Game;
      for (const oldPkt of m1.capturedPackets) {
        m2Client._dispatchMessage(1, oldPkt.msg);
      }

      // Legacy fallback: matchGen=0 client receiving old-format { ak: 1, mg: 30, rs: 90 } without am/ammoMag
      const legacyClient = new NetClient({ id: 11 }, { matchGen: 0 });
      const legacyGame = Object.assign(Object.create(Game.prototype), {
        time: 5, client: true, spectatorOnly: false,
        player: { team: 'CT', pos: new THREE.Vector3() }, pings: [],
      });
      legacyClient.g = legacyGame;
      legacyClient._dispatchMessage(1, {
        t: 'wping', did: 555, w: 'ak47', wn: 'AK-47', ak: 1, mg: 30, rs: 90, p: [0, 0, -5], tm: 0, by: 'OldHost',
      });

      return {
        m1,
        m2,
        staleDroppedCount: m2Game.pings.length,
        legacyMag: legacyGame.pings[0]?.mag,
        legacyReserve: legacyGame.pings[0]?.reserve,
      };
    })()`);

    for (const [m, gen] of [[res.m1, 1], [res.m2, 2]] as const) {
      expect(m.recipients).toEqual([11]); // Teammate-only unicast
      expect(m.wireMgs).toEqual([gen, gen, gen, gen]); // mg is ALWAYS matchGen, NEVER 30!
      expect(m.enemyPingCount).toBe(0);
      expect(m.allyPings).toHaveLength(4);
      expect(m.allyPings[0]).toMatchObject({ dropId: 101, ammoKnown: true, mag: 0, reserve: 0 });
      expect(m.allyPings[1]).toMatchObject({ dropId: 102, ammoKnown: true, mag: 1, reserve: 10 });
      expect(m.allyPings[2]).toMatchObject({ dropId: 103, ammoKnown: true, mag: 30, reserve: 90 });
      expect(m.allyPings[3]).toMatchObject({ dropId: 104, ammoKnown: false, mag: null, reserve: null });
      expect(m.allyPings[3].fmt).toContain('未知');
    }
    expect(res.staleDroppedCount).toBe(0);
    expect(res.legacyMag).toBe(30);
    expect(res.legacyReserve).toBe(90);
  });

  it('Finding #05: preserves cracked st=1 glass across WS breakable_hit + batched ev brk + reconnect welcome, stays solid for raycast, then shatters ONCE at st=2 and resets cleanly on next round', () => {
    const { run } = createProtoVm();
    const res = run(`(() => {
      const wsSent = [];
      const hostConn = {
        id: 1,
        isPeerP2P: () => false,
        sendTo(to, msg, forceWs) { wsSent.push({ to, msg: JSON.parse(JSON.stringify(msg)), forceWs }); },
        broadcastGame(json) { wsSent.push({ to: '*', msg: JSON.parse(json), forceWs: false }); },
      };

      const makeGlassWorld = () => {
        const w = new World();
        w.addBreakable({ id: 'dust_glass_b_window', kind: 'glass', min: [0.32, 0, -1], max: [0.42, 2, 1], hp: 40, maxStage: 2 });
        w.build();
        return w;
      };

      const hostWorld = makeGlassWorld();
      const host = new NetHost(hostConn, { matchGen: 1 });
      host.g = {
        time: 5,
        mode: { id: 'comp', round: 1 },
        world: hostWorld,
        actors: [{ id: 1, isPlayer: true }, { id: 2, pid: 2, remote: true, events: [] }],
      };

      // Stage 1 crack on host -> NetHost.emit sends BOTH evq brk(st=1) AND WS breakable_hit(st=1, broken=false)
      host.emit({ t: 'brk', id: 'dust_glass_b_window', k: 'glass', st: 1, p: [0.35, 1, 0], n: [1, 0, 0] });
      const wsHitMsg = wsSent.find((x) => x.msg.t === 'breakable_hit')?.msg || null;
      const wsBreakMsgOnCrack = wsSent.find((x) => x.msg.t === 'breakable_break')?.msg || null;

      // Client receives BOTH WS breakable_hit(st=1) and batched ev.brk(st=1) -> crack fires ONCE, stays solid!
      const clientWorld = makeGlassWorld();
      let crackCount = 0;
      let shatterCount = 0;
      clientWorld.onBreakableStage = () => { crackCount++; };
      clientWorld.onBreakableShatter = () => { shatterCount++; };
      const client = new NetClient({ id: 2 }, { matchGen: 1 });
      client.g = { world: clientWorld, mode: { round: 1 } };
      client._dispatchMessage(1, wsHitMsg);
      client._dispatchMessage(1, { t: 'ev', mg: 1, ev: [{ t: 'brk', id: 'dust_glass_b_window', st: 1, round: 1 }] });

      const brAfterCrack = clientWorld.getBreakable('dust_glass_b_window');
      const stageAfterCrack = brAfterCrack.stage;
      const brokenAfterCrack = brAfterCrack.broken;
      const disabledAfterCrack = brAfterCrack.box.disabled;
      const rayWhileCracked = clientWorld.raycast(0, 1, 0, 1, 0, 0, 5);

      // Reconnecting fresh client applies DO welcome with breakableStages=[{id, stage:1, st:1}] and brokenDestructibles=[]
      const reconnWorld = makeGlassWorld();
      let reconnShatters = 0;
      reconnWorld.onBreakableShatter = () => { reconnShatters++; };
      Lobby.pendingBreakableStages = [{ id: 'dust_glass_b_window', stage: 1, st: 1 }];
      Lobby.pendingBrokenDestructibles = [];
      Lobby._applyWelcomeWorldState({ world: reconnWorld }, null);
      const brReconn = reconnWorld.getBreakable('dust_glass_b_window');
      const reconnStage = brReconn.stage;
      const reconnBroken = brReconn.broken;
      const reconnDisabled = brReconn.box.disabled;
      const rayReconnCracked = reconnWorld.raycast(0, 1, 0, 1, 0, 0, 5);

      // Second hit reaches st=2 -> shatters ONCE and opens LOS/collision
      const reconnClient = new NetClient({ id: 2 }, { matchGen: 1 });
      reconnClient.g = { world: reconnWorld, mode: { round: 1 } };
      reconnClient._dispatchMessage(1, { t: 'breakable_break', id: 'dust_glass_b_window', st: 2, round: 1 });
      reconnClient._dispatchMessage(1, { t: 'ev', mg: 1, ev: [{ t: 'brk', id: 'dust_glass_b_window', st: 2, round: 1 }] });
      const rayAfterShatter = reconnWorld.raycast(0, 1, 0, 1, 0, 0, 5);

      // Round 2 resets cleanly
      reconnClient._dispatchMessage(1, { t: 'round_start', round: 2 });
      const brRound2 = reconnWorld.getBreakable('dust_glass_b_window');
      const rayRound2 = reconnWorld.raycast(0, 1, 0, 1, 0, 0, 5);

      return {
        wsHitMsg,
        wsBreakMsgOnCrack,
        crackCount,
        shatterCount,
        stageAfterCrack,
        brokenAfterCrack,
        disabledAfterCrack,
        rayHitWhileCracked: rayWhileCracked?.breakableId || null,
        reconnStage,
        reconnBroken,
        reconnDisabled,
        rayHitReconnCracked: rayReconnCracked?.breakableId || null,
        reconnShattersAfterSt2: reconnShatters,
        rayHitAfterShatter: rayAfterShatter?.breakableId || null,
        round2Stage: brRound2.stage,
        round2Broken: brRound2.broken,
        rayHitRound2: rayRound2?.breakableId || null,
      };
    })()`);

    expect(res.wsHitMsg).toMatchObject({ t: 'breakable_hit', id: 'dust_glass_b_window', st: 1, broken: false });
    expect(res.wsBreakMsgOnCrack).toBeNull();
    expect(res.crackCount).toBe(1);
    expect(res.shatterCount).toBe(0);
    expect(res.stageAfterCrack).toBe(1);
    expect(res.brokenAfterCrack).toBe(false);
    expect(res.disabledAfterCrack).toBe(false);
    expect(res.rayHitWhileCracked).toBe('dust_glass_b_window');
    expect(res.reconnStage).toBe(1);
    expect(res.reconnBroken).toBe(false);
    expect(res.reconnDisabled).toBe(false);
    expect(res.rayHitReconnCracked).toBe('dust_glass_b_window');
    expect(res.reconnShattersAfterSt2).toBe(1);
    expect(res.rayHitAfterShatter).toBeNull();
    expect(res.round2Stage).toBe(0);
    expect(res.round2Broken).toBe(false);
    expect(res.rayHitRound2).toBe('dust_glass_b_window');
  });

  it('Finding #06: Host re-validates door distance/LOS/exact doorId/bomb-pickup priority via handleDoorInteractRequest and emits single distance-attenuated audio on host & client', () => {
    const { run, soundCalls } = createProtoVm();
    const res = run(`(() => {
      const makeDoorWorld = () => {
        const w = new World();
        w.addDoor({ id: 'door_a', hinge: [0, 0, -2], width: 1.2, height: 2.2, thick: 0.14, axis: 'x' });
        w.addDoor({ id: 'door_b', hinge: [8, 0, -2], width: 1.2, height: 2.2, thick: 0.14, axis: 'x' });
        w.build();
        return w;
      };

      const hostWorld = makeDoorWorld();
      const emitted = [];
      const hostSounds = [];
      const guestA = {
        id: 2, pid: 2, remote: true, alive: true, disconnected: false, team: 'CT', onGround: true,
        planting: false, defusing: false,
        pos: new THREE.Vector3(0.6, 0, 4.0), // 6m away (> 2.8m)
        yaw: 0, pitch: 0,
        inv: { primary: null, secondary: null, c4: false, defuser: false },
        eyePos(out) { return (out || new THREE.Vector3()).set(this.pos.x, 1.55, this.pos.z); },
        forward(out) { return (out || new THREE.Vector3()).set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); },
      };

      const hostConn = { id: 1, isPeerP2P: () => false, sendTo() {}, broadcastGame() {} };
      const host = new NetHost(hostConn, { matchGen: 1 });
      const hostGame = Object.assign(Object.create(Game.prototype), {
        time: 5,
        net: host,
        client: false,
        mode: { id: 'comp', round: 1, bomb: null },
        world: hostWorld,
        actors: [guestA],
        drops: [],
        playAt(name, pos, o) { hostSounds.push({ name, pos: [pos.x, pos.y, pos.z], o }); },
        emit(ev) { host.emit(ev); emitted.push(Object.assign({}, ev)); },
        canDefuseAt: () => false,
        plantSiteAt: () => null,
        hasAnyPickupDropNear: () => null,
      });
      hostWorld.onDoorToggle = (door) => {
        const pt = new THREE.Vector3(door.center.x, door.center.y, door.center.z);
        hostGame.playAt(door.isOpen ? 'door_open' : 'door_close', pt, { vol: 0.78, ref: 4.5, maxDist: 28, net: false });
        hostGame.emit({ t: 'door', id: door.id, o: door.isOpen ? 1 : 0, d: door.openDir || 1, r: door.rev || 0 });
      };
      host.attach(hostGame);

      // 1) Far away (> 2.8m) -> REJECTED!
      host.onMessage(2, { t: 'door', id: 'door_a' });
      const openAfterFar = hostWorld.doorById.get('door_a').isOpen;

      // 2) Move within 1.5m but face AWAY (yaw = Math.PI -> looking +Z instead of -Z) -> REJECTED!
      guestA.pos.set(0.6, 0, -0.5);
      guestA.yaw = Math.PI;
      host.onMessage(2, { t: 'door', id: 'door_a' });
      const openAfterTurnAway = hostWorld.doorById.get('door_a').isOpen;

      // 3) Face door_a within 1.5m, but request wrong doorId ('door_b') -> REJECTED!
      guestA.yaw = 0;
      host.onMessage(2, { t: 'door', id: 'door_b' });
      const openAfterWrongId = hostWorld.doorById.get('door_b').isOpen;

      // 4) Higher-priority action (defusing C4 OR nearby pickup drop) -> REJECTED!
      guestA.defusing = true;
      host.onMessage(2, { t: 'door', id: 'door_a' });
      const openWhileDefusing = hostWorld.doorById.get('door_a').isOpen;
      guestA.defusing = false;
      hostGame.hasAnyPickupDropNear = () => ({ nid: 99 });
      host.onMessage(2, { t: 'door', id: 'door_a' });
      const openWhilePickupNear = hostWorld.doorById.get('door_a').isOpen;
      hostGame.hasAnyPickupDropNear = () => null;

      // 5) Valid close-range LOS request with no higher-priority action -> ACCEPTED!
      host.onMessage(2, { t: 'door', id: 'door_a' });
      const openAfterValid = hostWorld.doorById.get('door_a').isOpen;
      const doorEv = emitted.find((e) => e.t === 'door') || null;

      // 6) Client receives door event -> opens door & plays single distance-attenuated door sound
      const clientWorld = makeDoorWorld();
      const clientSounds = [];
      clientWorld.onDoorAudio = (door) => {
        clientSounds.push({ id: door.id, isOpen: door.isOpen });
      };
      const client = new NetClient({ id: 2 }, { matchGen: 1 });
      client.g = {
        time: 5,
        mode: { id: 'comp', round: 1 },
        world: clientWorld,
        player: { team: 'CT', pos: new THREE.Vector3(0.6, 0, -0.5) },
        playAt(name, pos, o) { clientSounds.push({ name, pos }); },
      };
      client._dispatchMessage(1, { t: 'ev', mg: 1, rd: 1, ev: [doorEv] });
      // Duplicate delivery of same door event -> MUST NOT double-play audio!
      client._dispatchMessage(1, { t: 'ev', mg: 1, rd: 1, ev: [doorEv] });

      return {
        openAfterFar,
        openAfterTurnAway,
        openAfterWrongId,
        openWhileDefusing,
        openWhilePickupNear,
        openAfterValid,
        hostSoundCount: hostSounds.length,
        doorEv,
        clientDoorOpen: clientWorld.doorById.get('door_a').isOpen,
        clientDoorRev: clientWorld.doorById.get('door_a').rev,
        clientSoundCount: clientSounds.length,
      };
    })()`);

    expect(res.openAfterFar).toBe(false);
    expect(res.openAfterTurnAway).toBe(false);
    expect(res.openAfterWrongId).toBe(false);
    expect(res.openWhileDefusing).toBe(false);
    expect(res.openWhilePickupNear).toBe(false);
    expect(res.openAfterValid).toBe(true);
    expect(res.hostSoundCount).toBe(1);
    expect(res.doorEv).toMatchObject({ t: 'door', id: 'door_a', o: 1, r: 1, round: 1, rd: 1, mg: 1 });
    expect(res.clientDoorOpen).toBe(true);
    expect(res.clientDoorRev).toBe(1);
    expect(res.clientSoundCount + soundCalls.filter((s) => s.name === 'door_open').length).toBeGreaterThanOrEqual(1);
    // Sound must not double-play on duplicate event
    expect(res.clientSoundCount).toBeLessThanOrEqual(1);
    expect(soundCalls.filter((s) => s.name === 'door_open').length).toBeLessThanOrEqual(1);
  });

  it('Finding #07: stamps round/rd/mg/eid on door/props/fire/ext/smoke_disrupt and blocks stale prior-round, wrong-mg, and duplicate WS/P2P replays while documenting legacy round==null behavior', () => {
    const { run } = createProtoVm();
    const res = run(`(() => {
      const host = new NetHost({ id: 1, isPeerP2P: () => false, sendTo() {}, broadcastGame() {} }, { matchGen: 2 });
      host.g = { time: 42.5, mode: { round: 1 } };

      const emitted = [];
      for (const ev of [
        { t: 'door', id: 'door_a', o: 1, d: 1, r: 1 },
        { t: 'props', list: [{ id: 'barrel_1', p: [2, 0.5, -3], q: [0, 0, 0, 1], r: 1 }] },
        { t: 'fire', id: 'fire_1', p: [4, 0, -4] },
        { t: 'ext', p: [4, 0, -4], r: 4.4, f: 1 },
        { t: 'smoke_disrupt', smokeId: 'smk_1', p: [1, 1, -2], r: 4.8, openAt: 42.5 },
      ]) {
        host.emit(ev);
        emitted.push(Object.assign({}, ev));
      }

      // Setup client in Round 2 (after clr round=2 at ht=50)
      let doorApplies = 0;
      let propApplies = 0;
      let disruptCalls = 0;
      const playAtCalls = [];
      window.VolumetricUtil = {
        extinguishFireBySmoke: () => ({ totalExtinguishedCells: 1, extinguishedCells: ['c1'] }),
        applyExplosionDisruption: (arg) => { disruptCalls++; return [arg]; },
      };
      const world = new World();
      world.addDoor({ id: 'door_a', hinge: [0, 0, -2], width: 1.2, height: 2.2, thick: 0.14, axis: 'x' });
      world.build();
      const origApplyDoor = world.applyDoorStates.bind(world);
      world.applyDoorStates = (list, o) => { doorApplies++; return origApplyDoor(list, o); };
      world.applyPropStates = () => { propApplies++; return 1; };

      const client = new NetClient({ id: 2 }, { matchGen: 2 });
      client.g = {
        time: 55,
        mode: { id: 'comp', round: 1 },
        world,
        player: { team: 'CT' },
        actors: [],
        clearRoundFx(rd) {
          world.resetDoors(rd);
          world.resetMicroProps(rd);
        },
        playAt(n) { playAtCalls.push(n); },
      };
      // Advance to Round 2 at hostTime = 50.0
      client._dispatchMessage(1, { t: 'ev', mg: 2, ev: [{ t: 'clr', round: 2, ht: 50.0 }] });

      // 1) Replay ALL 5 Round-1 events -> ALL 5 MUST BE REJECTED!
      client._dispatchMessage(1, { t: 'ev', mg: 2, ev: emitted });
      const afterStaleRound1 = {
        doorApplies,
        propApplies,
        fires: Effects.fires.length,
        disruptCalls,
        playAtCount: playAtCalls.length,
        doorOpen: world.doorById.get('door_a').isOpen,
      };

      // 2) Wrong matchGen (mg=1 in matchGen=2) with round=2 -> REJECTED!
      client._dispatchMessage(1, { t: 'ev', mg: 1, ev: [{ t: 'door', id: 'door_a', o: 1, d: 1, r: 1, round: 2, mg: 1, eid: 99 }] });
      const doorAppliesAfterWrongMg = doorApplies;

      // 3) Valid Round-2 events delivered TWICE (simulating WS + P2P switch duplicate) -> each applied ONCE!
      const r2Door = { t: 'door', id: 'door_a', o: 1, d: 1, r: 1, round: 2, rd: 2, mg: 2, eid: 201, ht: 55.0 };
      const r2Props = { t: 'props', list: [{ id: 'barrel_1', p: [3, 0.5, -3], r: 1 }], round: 2, rd: 2, mg: 2, eid: 202, ht: 55.1 };
      const r2Fire = { t: 'fire', id: 'fire_r2', p: [5, 0, -5], round: 2, rd: 2, mg: 2, eid: 203, ht: 55.2 };
      const r2Ext = { t: 'ext', p: [5, 0, -5], r: 4.4, f: 1, round: 2, rd: 2, mg: 2, eid: 204, ht: 55.3 };
      const r2Disrupt = { t: 'smoke_disrupt', smokeId: 'smk_r2', p: [1, 1, -2], r: 4.8, openAt: 55.4, round: 2, rd: 2, mg: 2, eid: 205, ht: 55.4 };
      client._dispatchMessage(1, { t: 'ev', mg: 2, ev: [r2Door, r2Props, r2Fire, r2Ext, r2Disrupt] });
      client._dispatchMessage(1, { t: 'ev', mg: 2, ev: [r2Door, r2Props, r2Fire, r2Ext, r2Disrupt] });
      const afterR2Dup = {
        doorApplies,
        propApplies,
        fires: Effects.fires.length,
        disruptCalls,
        molySounds: playAtCalls.filter((x) => x === 'moly_break').length,
        extSounds: playAtCalls.filter((x) => x === 'fire_extinguish').length,
      };

      // 4) Legacy round==null behavior:
      //    a) Legacy packet with ht < roundStartHostT (49 < 50) -> REJECTED as pre-round stale!
      client.event({ t: 'fire', id: 'legacy_old_fire', p: [6, 0, -6], ht: 49.0 });
      const firesAfterLegacyPreRound = Effects.fires.length;
      //    b) Legacy packet without round and ht >= roundStartHostT (or no ht) -> ACCEPTED once, duplicate dropped!
      client.event({ t: 'fire', id: 'legacy_live_fire', p: [7, 0, -7], ht: 56.0 });
      client.event({ t: 'fire', id: 'legacy_live_fire', p: [7, 0, -7], ht: 56.0 });
      const firesAfterLegacyLiveDup = Effects.fires.length;

      return {
        stampedMetadata: emitted.map((e) => ({ t: e.t, round: e.round, rd: e.rd, mg: e.mg, hasEid: typeof e.eid === 'number' })),
        afterStaleRound1,
        doorAppliesAfterWrongMg,
        afterR2Dup,
        firesAfterLegacyPreRound,
        firesAfterLegacyLiveDup,
      };
    })()`);

    for (const s of res.stampedMetadata) {
      expect(s.round).toBe(1);
      expect(s.rd).toBe(1);
      expect(s.mg).toBe(2);
      expect(s.hasEid).toBe(true);
    }
    expect(res.afterStaleRound1).toEqual({
      doorApplies: 0,
      propApplies: 0,
      fires: 0,
      disruptCalls: 0,
      playAtCount: 0,
      doorOpen: false,
    });
    expect(res.doorAppliesAfterWrongMg).toBe(0);
    expect(res.afterR2Dup).toEqual({
      doorApplies: 1,
      propApplies: 1,
      fires: 1,
      disruptCalls: 1,
      molySounds: 1,
      extSounds: 1,
    });
    expect(res.firesAfterLegacyPreRound).toBe(1);
    expect(res.firesAfterLegacyLiveDup).toBe(2);
  });

  it('Finding #31: aligns client & server weather-lock predicates so standard non-comp rooms (TDM/FFA/Domination/Heist) keep all 6 presets across create/join/reconnect/start while ranked comp & deep-space stay locked', () => {
    // Shared TS catalog predicate
    expect(isSandstormWeatherLocked('deathmatch', 'dust', true)).toBe(false);
    expect(isSandstormWeatherLocked('ffa', 'dust', true)).toBe(false);
    expect(isSandstormWeatherLocked('domination', 'dust', false)).toBe(false);
    expect(isSandstormWeatherLocked('heist', 'dust', false)).toBe(false);
    expect(isSandstormWeatherLocked('elimination', 'dust', true)).toBe(true);
    expect(isSandstormWeatherLocked('wingman', 'dust', true)).toBe(true);
    expect(isSandstormWeatherLocked('elimination', 'dust', false)).toBe(false);
    expect(isSandstormWeatherLocked('deathmatch', 'lost_station', false)).toBe(true);
    expect(isSandstormWeatherLocked('deathmatch', 'orbital', false)).toBe(true);
    expect(isSandstormWeatherLocked('deathmatch', 'iwanna', false)).toBe(true);
    expect(isSandstormWeatherLocked('parkour', 'dust', false)).toBe(true);

    const { run } = createProtoVm();
    const res = run(`(() => {
      const dustMeta = { id: 'dust', weather: 'dust', lighting: { fogDensity: 0.004, fogColor: [0.8, 0.7, 0.6] } };
      const startedOpts = [];
      window.Engine = {
        opts: { team: 'CT' },
        startGame({ opts }) {
          startedOpts.push(opts);
          return Promise.resolve();
        },
        quitToMenu() {},
      };
      // Simulate Host starting standard TDM (isRankedStandard=true, no mutators, weatherPreset='rainstorm')
      Lobby.role = 'host';
      Lobby.inGame = false;
      Lobby.isRankedStandard = true;
      Lobby.conn = { id: 1, ok: true, sendTo(){}, peerTransport: () => 'ws', isPeerP2P: () => false, _syncP2pSet(){}, p2pCounts: () => ({ total: 0, direct: 0, turn: 0 }) };
      Lobby.players = [{ pid: 1, name: 'Host', team: 'CT', host: true }];
      Lobby.opts = normLobbyOpts({ mode: 'tdm', map: 'dust', weatherPreset: 'rainstorm' });
      Lobby.hostStart();
      const tdmHostStart = startedOpts.pop();
      const tdmResolved = WeatherPresets.resolveForMap(dustMeta, tdmHostStart.weatherPreset, {
        mode: tdmHostStart.mode,
        isRankedStandard: tdmHostStart.isRankedStandard,
        online: true,
      });

      // Simulate Host starting ranked standard Comp (isRankedStandard=true, mode='comp') -> MUST lock to 'default'
      Lobby.inGame = false;
      Lobby.isRankedStandard = true;
      Lobby.opts = normLobbyOpts({ mode: 'comp', map: 'dust', weatherPreset: 'rainstorm' });
      Lobby.hostStart();
      const compHostStart = startedOpts.pop();
      const compResolved = WeatherPresets.resolveForMap(dustMeta, compHostStart.weatherPreset, {
        mode: compHostStart.mode,
        isRankedStandard: compHostStart.isRankedStandard,
        online: true,
      });

      // Simulate Guest receiving _reconnected welcome for standard TDM rainstorm
      Lobby.role = 'guest';
      Lobby.inGame = false;
      Lobby.conn = { id: 2, ok: true, resetPeers(){}, wsSend(){}, transport: 'ws' };
      Lobby.opts = normLobbyOpts({ mode: 'comp', map: 'dust', weatherPreset: 'default' });
      Lobby.onMessage(0, {
        t: '_reconnected',
        welcome: { mode: 'deathmatch', mapId: 'dust', isRankedStandard: true, weatherPreset: 'rainstorm', rejoined: true },
      });
      const reconnTdmOpts = Object.assign({}, Lobby.opts);

      return {
        tdmWeatherLocked: isWeatherLockedForRoom('tdm', 'dust', true),
        ffaWeatherLocked: isWeatherLockedForRoom('ffa', 'dust', true),
        compWeatherLocked: isWeatherLockedForRoom('comp', 'dust', true),
        lostStationLocked: isWeatherLockedForRoom('tdm', 'lost_station', false),
        parkourLocked: isWeatherLockedForRoom('parkour', 'dust', false),
        tdmHostStartWeather: tdmHostStart.weatherPreset,
        tdmResolvedEffective: tdmResolved.effectivePreset,
        tdmResolvedLocked: tdmResolved.locked,
        compHostStartWeather: compHostStart.weatherPreset,
        compResolvedEffective: compResolved.effectivePreset,
        compResolvedLocked: compResolved.locked,
        reconnTdmMode: reconnTdmOpts.mode,
        reconnTdmWeather: reconnTdmOpts.weatherPreset,
      };
    })()`);

    expect(res.tdmWeatherLocked).toBe(false);
    expect(res.ffaWeatherLocked).toBe(false);
    expect(res.compWeatherLocked).toBe(true);
    expect(res.lostStationLocked).toBe(true);
    expect(res.parkourLocked).toBe(true);
    expect(res.tdmHostStartWeather).toBe('rainstorm');
    expect(res.tdmResolvedEffective).toBe('rainstorm');
    expect(res.tdmResolvedLocked).toBe(false);
    expect(res.compHostStartWeather).toBe('default');
    expect(res.compResolvedEffective).toBe('default');
    expect(res.compResolvedLocked).toBe(true);
    expect(res.reconnTdmMode).toBe('tdm');
    expect(res.reconnTdmWeather).toBe('rainstorm');
  });

  it('Finding #08: NetClient forwards openOffsetSec, hostNow(ht), and round/rd on smoke_disrupt & ext so 1.8s clock skew opens peak gap immediately and round-gates fire extinguish', () => {
    const { run } = createProtoVm({ extraFiles: ['public/sandstorm/js/volumetric-util.js'] });
    const res = run(`(() => {
      const VU = window.VolumetricUtil;
      VU.clearAll();
      VU.beginRound(1);

      const world = new World();
      world.add(-20, -1, -20, 20, 0, 20, 'concrete');
      world.build();

      // Smoke 1 (modern host packet with openOffsetSec: 0) & Smoke 2 (fallback packet with only openAt + ht)
      const smk1 = VU.createSmokeVolume({ id: 'smk_skew', pos: new THREE.Vector3(0, 0, 0), createdAt: 5.0, world, round: 1 });
      const smk2 = VU.createSmokeVolume({ id: 'smk_skew_ht', pos: new THREE.Vector3(12, 0, 0), createdAt: 5.0, world, round: 1 });

      const eyeA1 = new THREE.Vector3(-6, 1.0, 0);
      const eyeB1 = new THREE.Vector3(6, 1.0, 0);
      const eyeA2 = new THREE.Vector3(12, 1.0, -6);
      const eyeB2 = new THREE.Vector3(12, 1.0, 6);

      const blockedBefore1 = VU.isLineBlockedBySmoke(eyeA1, eyeB1, 10.0);
      const blockedBefore2 = VU.isLineBlockedBySmoke(eyeA2, eyeB2, 10.0);

      // Host clock is +1.8s ahead of client (host=11.8s, client=10.0s — below 2.5s fallback threshold!)
      const host = new NetHost({ id: 1, isPeerP2P: () => false, sendTo() {}, broadcastGame() {} }, { matchGen: 1 });
      host.g = { time: 11.8, mode: { round: 1 } };

      const evWithOffset = {
        t: 'smoke_disrupt',
        smokeId: 'smk_skew',
        p: [0, 0.8, 0],
        r: 4.8,
        openAt: 11.8,
        openOffsetSec: 0,
        peakDur: 1.45,
        refillDur: 1.25,
        round: 1,
        rd: 1,
      };
      host.emit(evWithOffset);

      const evWithHostTimeOnly = {
        t: 'smoke_disrupt',
        smokeId: 'smk_skew_ht',
        p: [12, 0.8, 0],
        r: 4.8,
        openAt: 11.8,
        peakDur: 1.45,
        refillDur: 1.25,
        round: 1,
        rd: 1,
      };
      host.emit(evWithHostTimeOnly);

      const client = new NetClient({ id: 2 }, { matchGen: 1 });
      client.g = {
        time: 10.0,
        mode: { id: 'comp', round: 1 },
        world,
        player: { team: 'CT' },
        actors: [],
        clearRoundFx() {},
        playAt() {},
      };
      client._dispatchMessage(1, { t: 'ev', mg: 1, ev: [evWithOffset, evWithHostTimeOnly] });

      const openAt1 = smk1.disruptions.length ? smk1.disruptions[0].openAt : null;
      const openAt2 = smk2.disruptions.length ? smk2.disruptions[0].openAt : null;
      const blockedDuringPeak1 = VU.isLineBlockedBySmoke(eyeA1, eyeB1, 10.4);
      const blockedDuringPeak2 = VU.isLineBlockedBySmoke(eyeA2, eyeB2, 10.4);
      const blockedAfterRefill1 = VU.isLineBlockedBySmoke(eyeA1, eyeB1, 13.0);

      // Verify ext forwards round/rd to VolumetricUtil.extinguishFireBySmoke
      const extCalls = [];
      const origExt = VU.extinguishFireBySmoke.bind(VU);
      VU.extinguishFireBySmoke = (pos, rad, w, opts) => {
        extCalls.push({ rad, opts });
        return origExt(pos, rad, w, opts);
      };
      VU.beginRound(2);
      const fireR2 = VU.createFirePatch({ id: 'fire_r2', pos: new THREE.Vector3(2, 0, 2), createdAt: 20.0, world, round: 2 });
      const fireCellsBefore = fireR2.cells.filter((c) => c.active).length;

      // Advance client to round 2 and deliver round-2 ext event
      client.g.time = 21.0;
      client._dispatchMessage(1, { t: 'ev', mg: 1, ev: [{ t: 'clr', round: 2, ht: 22.8 }] });
      const extR2 = { t: 'ext', p: [2, 0.2, 2], r: 4.5, round: 2, rd: 2, mg: 1, eid: 501, ht: 23.0 };
      client._dispatchMessage(1, { t: 'ev', mg: 1, ev: [extR2] });
      const fireCellsAfterR2Ext = fireR2.cells.filter((c) => c.active).length;

      // Also verify direct round-1 ext cannot pass VolumetricUtil round gate even if invoked with round 1
      const directStaleExt = origExt(new THREE.Vector3(2, 0, 2), 4.5, world, { round: 1, rd: 1 });

      return {
        blockedBefore1,
        blockedBefore2,
        openAt1,
        openAt2,
        blockedDuringPeak1,
        blockedDuringPeak2,
        blockedAfterRefill1,
        extCallOpts: extCalls[0]?.opts || null,
        fireCellsBefore,
        fireCellsAfterR2Ext,
        directStaleExtCount: directStaleExt.totalExtinguishedCells,
      };
    })()`);

    expect(res.blockedBefore1).toBe(true);
    expect(res.blockedBefore2).toBe(true);
    expect(res.openAt1).toBeCloseTo(10.0, 2);
    expect(res.openAt2).toBeCloseTo(10.0, 2);
    expect(res.blockedDuringPeak1).toBe(false);
    expect(res.blockedDuringPeak2).toBe(false);
    expect(res.blockedAfterRefill1).toBe(true);
    expect(res.extCallOpts).toEqual({ round: 2, rd: 2, eid: 501, ht: 23 });
    expect(res.fireCellsBefore).toBeGreaterThan(0);
    expect(res.fireCellsAfterR2Ext).toBe(0);
    expect(res.directStaleExtCount).toBe(0);
  });

  it('Finding #31 (UI & WeatherPresets): WeatherPresets.isRankedLocked and LobbyUI.isWeatherLockedFor keep non-comp ranked unlocked while locking comp ranked, parkour, and deep-space maps', () => {
    const checkMatrix = (vmOpts: { extraFiles?: string[]; excludeFiles?: string[] }) => {
      const { run } = createProtoVm(vmOpts);
      return run(`(() => {
        const cases = {
          tdmRanked: { mode: 'tdm', map: 'dust', isRankedStandard: true, online: true },
          deathmatchRanked: { mode: 'deathmatch', map: 'dust', isRankedStandard: true, online: true },
          ffaRanked: { mode: 'ffa', map: 'dust', isRankedStandard: true, online: true },
          dominationRanked: { mode: 'domination', map: 'dust', isRankedStandard: true, online: true },
          heistRanked: { mode: 'heist', map: 'dust', isRankedStandard: true, online: true },
          compRanked: { mode: 'comp', map: 'dust', isRankedStandard: true, online: true },
          wingmanRanked: { mode: 'wingman', map: 'dust', isRankedStandard: true, online: true },
          elimRanked: { mode: 'elimination', map: 'dust', isRankedStandard: true, online: true },
          noModeRanked: { isRankedStandard: true },
          compCustomExtended: { mode: 'comp', map: 'dust', sameLoadout: true, extendedKits: true, online: true, isRoom: true },
          compCustomInfNades: { mode: 'comp', map: 'dust', infiniteNades: true, online: true, isRoom: true },
          lostStationTdm: { mode: 'tdm', map: 'lost_station', isRankedStandard: false, online: true },
          orbitalTdm: { mode: 'tdm', mapId: 'orbital', isRankedStandard: false, online: true },
          iwannaTdm: { mode: 'tdm', map: 'iwanna', isRankedStandard: false, online: true },
          parkourDust: { mode: 'parkour', map: 'dust', isRankedStandard: false, online: true },
        };
        const out = {};
        for (const [k, v] of Object.entries(cases)) {
          out[k] = {
            wp: typeof WeatherPresets !== 'undefined' ? WeatherPresets.isRankedLocked(v) : null,
            ui: LobbyUI.isWeatherLockedFor(v),
          };
        }
        const dustMeta = { id: 'dust', weather: 'dust', lighting: { fogDensity: 0.004, fogColor: [0.8, 0.75, 0.68] } };
        const spaceMeta = { id: 'lost_station', weather: 'space', lighting: { sun: 1.5, fogDensity: 0.002, fogColor: [0.02, 0.03, 0.06] } };
        const resolvedTdmRanked = typeof WeatherPresets !== 'undefined'
          ? WeatherPresets.resolveForMap(dustMeta, 'rainstorm', { mode: 'tdm', isRankedStandard: true, online: true })
          : null;
        const resolvedLostStation = typeof WeatherPresets !== 'undefined'
          ? WeatherPresets.resolveForMap(spaceMeta, 'rainstorm', { mode: 'tdm', isRankedStandard: false, online: true })
          : null;
        return { out, resolvedTdmRanked, resolvedLostStation };
      })()`);
    };

    const withWp = checkMatrix({ extraFiles: ['public/sandstorm/js/lobby-ui.js'] });
    const fallbackOnly = checkMatrix({ extraFiles: ['public/sandstorm/js/lobby-ui.js'], excludeFiles: ['public/sandstorm/js/weather-presets.js'] });

    const expected: Record<string, boolean> = {
      tdmRanked: false,
      deathmatchRanked: false,
      ffaRanked: false,
      dominationRanked: false,
      heistRanked: false,
      compRanked: true,
      wingmanRanked: true,
      elimRanked: true,
      noModeRanked: true,
      compCustomExtended: false,
      compCustomInfNades: false,
      lostStationTdm: true,
      orbitalTdm: true,
      iwannaTdm: true,
      parkourDust: true,
    };

    for (const [k, exp] of Object.entries(expected)) {
      expect(withWp.out[k].wp, `WeatherPresets.isRankedLocked(${k})`).toBe(exp);
      expect(withWp.out[k].ui, `LobbyUI.isWeatherLockedFor(${k})`).toBe(exp);
      expect(fallbackOnly.out[k].ui, `LobbyUI fallback isWeatherLockedFor(${k})`).toBe(exp);
    }
    expect(withWp.resolvedTdmRanked.locked).toBe(false);
    expect(withWp.resolvedTdmRanked.effectivePreset).toBe('rainstorm');
    expect(withWp.resolvedLostStation.locked).toBe(true);
    expect(withWp.resolvedLostStation.effectivePreset).toBe('default');
    expect(withWp.resolvedLostStation.skyVisible).toBe(false);
    expect(withWp.resolvedLostStation.weather).toBe('space');
  });

  it('Finding #26: applies exact 02af9438 FeedbackReporter.isOpen() input lock guard & #feedbackModal editable exemption in core.js', () => {
    const { run, docListeners } = createProtoVm({ feedbackOpen: true });
    const res = run(`(() => {
      Input.init({ tabIndex: -1, focus() {} });
      Input.locked = true;
      const interactiveWhenOpen = Input.isInteractive();
      FeedbackReporter._open = false;
      const interactiveWhenClosed = Input.isInteractive();

      // Verify right-click inside #feedbackModal is NOT preventDefault'd when unlocked
      Input.locked = false;
      Input.softActive = false;
      window.Engine = { game: { over: false } };
      return { interactiveWhenOpen, interactiveWhenClosed };
    })()`);

    expect(res.interactiveWhenOpen).toBe(false);
    expect(res.interactiveWhenClosed).toBe(true);

    // Trigger pointerdown with right button inside #feedbackModal -> must NOT be prevented
    let modalPrevented = false;
    let gamePrevented = false;
    const pointerDownHandlers = docListeners.pointerdown || [];
    expect(pointerDownHandlers.length).toBeGreaterThan(0);
    for (const h of pointerDownHandlers) {
      h({
        button: 2,
        buttons: 2,
        target: { tagName: 'DIV', closest: (sel: string) => (sel === '#feedbackModal' ? {} : null) },
        preventDefault() { modalPrevented = true; },
      });
      h({
        button: 2,
        buttons: 2,
        target: { tagName: 'CANVAS', closest: () => null },
        preventDefault() { gamePrevented = true; },
      });
    }
    expect(modalPrevented).toBe(false);
    expect(gamePrevented).toBe(true);
  });
});
