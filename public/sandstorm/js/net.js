'use strict';
// ======================================================================
//  net.js —— WebRTC P2P DataChannel 优先 + Cloudflare Durable Objects 中继兜底
//    · 房主浏览器跑权威对局（机器人、命中、伤害、经济、C4、比分）
//    · 优先通过 DO WebSocket 交换 SDP/ICE 建立 WebRTC P2P 双通道：
//        - fast 通道（ordered:false, maxRetransmits:0）：UDP 语义，彻底消除 TCP 队头阻塞
//        - rel  通道（ordered:true）：可靠有序，承载击杀/伤害/掉枪/状态变更等关键事件
//      NAT 打洞失败自动无缝回落至 DO WebSocket，全程无感切换
//    · 协议动静分离：高频位姿快照（P2P 43Hz / WS 32Hz，14 字段）+ 变更触发/低频状态包 + 独立可靠事件包
//    · 加入端本地预测移动 + 开火/开镜/切枪/换弹零延迟反馈，房主侧全姿态 RTT 动态钳位延迟补偿权威结算
// ======================================================================
const NET_SNAP_EVERY_P2P = 3;    // P2P UDP：每 3 tick（42.7Hz）发一次位姿快照
const NET_SNAP_EVERY_WS = 4;     // WS 中继：每 4 tick（32Hz）发一次位姿快照，降低跨洋拥塞
const NET_INPUT_EVERY = 2;       // 输入 64Hz 发送（按键按下沿立即触发，0ms 额外等待）
const NET_INTERP_MIN = 0.036;    // 自适应插值下限（秒）
const NET_INTERP_MAX = 0.16;     // 自适应插值上限（秒）
const NET_EXTRAP_MAX = 0.06;     // 短时丢包外推上限（秒）
const NET_REWIND_MAX = 0.25;     // 延迟补偿硬上限 250ms（实际按 RTT/2 + 100ms 动态钳位）
const NET_HIST_TICKS = 96;       // 房主保留 96 tick（750ms）全姿态历史
const NET_HIST_STRIDE = 8;       // [t, x, y, z, yaw, pitch, duckAmt, slideAmt]
const NET_SLOTS = ['primary', 'secondary', 'knife', 'nade', 'c4', 'zeus', 'throwingKnife'];
const NET_BINARY_META_MAX = 65000;
// 自己身上的这些声音由本机模拟产生，房主转发回来的同名声音要跳过
const NET_SELF_LOCAL = /^(step_|jump$|land$|slidemove$|magout$|magin$|armor_break$)/;
const NET_WS_PING_MS = 15_000;   // DO Hibernation 零计费保活心跳间隔
const NET_MAX_RECONNECT = 3;
const NET_FX_MAX_ARGS = 12;
const NET_ALLOWED_FX = new Set([
  'light',
  'impact',
  'knifeImpact',
  'knifeBlood',
  'blood',
  'bloodPool',
  'headshotSpark',
  'tracer',
  'shell',
  'muzzle',
  'slideDust',
  'landDust',
  'explosion',
  'shatter',
  'jumpPadBoost',
  'energyPulse',
  'iwannaDeath',
  'flashPop',
  'smoke',
  'smokeDisturb',
  'smokeDisrupt',
  'fire',
  'steamPuff',
  'waterImpact',
  'waterStep',
  'sandFootDust',
  'zeusArc',
]);

const FALLBACK_ICE_SERVERS = [
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.chat.bilibili.com:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

let _iceCache = null;
let _icePromise = null;

function fetchIceServers(roomCode, turnToken) {
  const code = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
  const tok = typeof turnToken === 'string' ? turnToken.trim() : '';
  const cacheKey = (code || '__anon__') + ':' + (tok ? tok.slice(0, 12) : 'notok');
  const now = Date.now();
  if (_iceCache && _iceCache.key === cacheKey && now < _iceCache.expiresAt) {
    return Promise.resolve(_iceCache.servers);
  }
  if (_icePromise && _icePromise.key === cacheKey) return _icePromise.promise;
  const qp = [];
  if (code) qp.push('room=' + encodeURIComponent(code));
  if (tok) qp.push('token=' + encodeURIComponent(tok));
  const query = qp.length ? '?' + qp.join('&') : '';
  const promise = fetch('/api/arena/ice' + query, { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const list = data && Array.isArray(data.iceServers) && data.iceServers.length
        ? data.iceServers
        : FALLBACK_ICE_SERVERS;
      const ttlMs = Math.max(60_000, Math.min(30 * 60_000, (Number(data && data.ttlSeconds) || 1800) * 500));
      _iceCache = { key: cacheKey, servers: list, expiresAt: Date.now() + ttlMs };
      return list;
    })
    .catch(() => FALLBACK_ICE_SERVERS)
    .finally(() => {
      if (_icePromise && _icePromise.key === cacheKey) _icePromise = null;
    });
  _icePromise = { key: cacheKey, promise };
  return promise;
}

const r3 = (x) => Math.round(x * 1000) / 1000;
const r2 = (x) => Math.round(x * 100) / 100;
const nv = (v) => [r3(v.x), r3(v.y), r3(v.z)];
const vn = (a, out = new THREE.Vector3()) => out.set(a[0], a[1], a[2]);
// Effects 调用参数的序列化：Vector3 → {V:[x,y,z]}
const fxEnc = (x) => (x && x.isVector3 ? { V: nv(x) } : x);
const fxDec = (x) => (x && typeof x === 'object' && Array.isArray(x.V) && x.V.length >= 3 ? vn(x.V) : x);

const _binEnc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const _binDec = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

// Binary pose snapshot codec:
// magic (0x01 unicast/P2P/all, 0x02 host->DO non-P2P+spectators) + 2B targetPid + 0x53 'S' + 2B metaLen + 1B actorCount + metaJson + N * 40B pose
function encodeBinaryPoseFrame(targetPid, packet, magic = 0x01) {
  if (!_binEnc || !packet || packet.t !== 's' || !Array.isArray(packet.A)) return null;
  const metaObj = { sq: packet.sq, ht: packet.ht, m: packet.m, M: packet.M };
  if (packet.mg != null) metaObj.mg = packet.mg;
  const metaJson = JSON.stringify(metaObj);
  const metaBytes = _binEnc.encode(metaJson);
  if (metaBytes.byteLength > NET_BINARY_META_MAX) return null;
  const count = Math.min(255, packet.A.length);
  const totalBytes = 7 + metaBytes.byteLength + count * 40;
  const buf = new ArrayBuffer(totalBytes);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  u8[0] = magic & 0xff;
  u8[1] = (targetPid >> 8) & 0xff;
  u8[2] = targetPid & 0xff;
  u8[3] = 0x53; // 'S' = pose snapshot
  dv.setUint16(4, metaBytes.byteLength, false);
  u8[6] = count;
  u8.set(metaBytes, 7);
  let off = 7 + metaBytes.byteLength;
  for (let i = 0; i < count; i++) {
    const a = packet.A[i];
    dv.setUint16(off, a[0] & 0xffff, true);         // actor id
    dv.setUint16(off + 2, a[1] & 0xffff, true);     // flags
    dv.setFloat32(off + 4, a[2] || 0, true);        // pos.x
    dv.setFloat32(off + 8, a[3] || 0, true);        // pos.y
    dv.setFloat32(off + 12, a[4] || 0, true);       // pos.z
    dv.setFloat32(off + 16, a[5] || 0, true);       // vel.x
    dv.setFloat32(off + 20, a[6] || 0, true);       // vel.y
    dv.setFloat32(off + 24, a[7] || 0, true);       // vel.z
    dv.setFloat32(off + 28, a[8] || 0, true);       // yaw
    dv.setFloat32(off + 32, a[9] || 0, true);       // pitch
    u8[off + 36] = Math.max(0, Math.min(255, Math.round((a[10] || 0) * 255))); // duckAmt
    u8[off + 37] = Math.max(0, Math.min(255, Math.round((a[11] || 0) * 255))); // slideAmt
    u8[off + 38] = Math.max(0, Math.min(255, a[12] | 0));                      // hp
    u8[off + 39] = a[13] & 0xff;                                                // spawnSeq
    off += 40;
  }
  return buf;
}

function decodeBinaryPoseFrame(buf) {
  if (!_binDec || !buf) return null;
  let u8, dv;
  if (buf instanceof ArrayBuffer) {
    if (buf.byteLength < 7) return null;
    u8 = new Uint8Array(buf);
    dv = new DataView(buf);
  } else if (ArrayBuffer.isView(buf)) {
    if (buf.byteLength < 7) return null;
    u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    return null;
  }
  if (u8[0] !== 0x01 || u8[3] !== 0x53) return null;
  const fromPid = (u8[1] << 8) | u8[2];
  const metaLen = dv.getUint16(4, false);
  const count = u8[6];
  if (7 + metaLen + count * 40 > u8.byteLength) return null;
  let meta;
  try {
    meta = JSON.parse(_binDec.decode(u8.subarray(7, 7 + metaLen)));
  } catch (e) {
    return null;
  }
  const A = new Array(count);
  let off = 7 + metaLen;
  for (let i = 0; i < count; i++) {
    A[i] = [
      dv.getUint16(off, true),
      dv.getUint16(off + 2, true),
      r3(dv.getFloat32(off + 4, true)),
      r3(dv.getFloat32(off + 8, true)),
      r3(dv.getFloat32(off + 12, true)),
      r2(dv.getFloat32(off + 16, true)),
      r2(dv.getFloat32(off + 20, true)),
      r2(dv.getFloat32(off + 24, true)),
      r3(dv.getFloat32(off + 28, true)),
      r3(dv.getFloat32(off + 32, true)),
      r2(u8[off + 36] / 255),
      r2(u8[off + 37] / 255),
      u8[off + 38],
      u8[off + 39],
    ];
    off += 40;
  }
  return {
    from: fromPid,
    msg: {
      t: 's',
      ...(meta.mg != null ? { mg: meta.mg } : {}),
      sq: meta.sq,
      ht: meta.ht,
      m: meta.m,
      A,
      M: meta.M,
    },
  };
}

// Binary guest input codec (0x03):
// 68-byte fixed frame when m.sr/m.psr/m.psr2 are absent (falls back to JSON otherwise):
// [0x03, pidHi, pidLo, spawnSeq&0xff, sq(u32), fwd(f32), side(f32), b(u16), e(u16), pe(u16), pe2(u16),
//  yaw(f32), pitch(f32), px(f32), py(f32), pz(f32), vx(f32), vy(f32), vz(f32), rt(f32), rtt(u16), flags(u16),
//  da(u8), sa(u8), li(u16)]
const NET_INPUT_BIN_BYTES = 68;

function encodeBinaryInputFrame(m, pid = 0) {
  if (
    !m || m.t !== 'in' || m.sr || m.psr || m.psr2 ||
    typeof ArrayBuffer === 'undefined' || typeof DataView === 'undefined' ||
    !Array.isArray(m.c) || m.c.length < 2 ||
    !Array.isArray(m.p) || m.p.length < 3 ||
    !Array.isArray(m.v) || m.v.length < 3
  ) {
    return null;
  }
  const buf = new ArrayBuffer(NET_INPUT_BIN_BYTES);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  const pNum = Number(pid) || 0;
  u8[0] = 0x03;
  u8[1] = (pNum >> 8) & 0xff;
  u8[2] = pNum & 0xff;
  u8[3] = (Number(m.ss) || 0) & 0xff;
  dv.setUint32(4, (Number(m.sq) || 0) >>> 0, true);
  dv.setFloat32(8, Number(m.c[0]) || 0, true);
  dv.setFloat32(12, Number(m.c[1]) || 0, true);
  dv.setUint16(16, (Number(m.b) || 0) & 0xffff, true);
  dv.setUint16(18, (Number(m.e) || 0) & 0xffff, true);
  dv.setUint16(20, (Number(m.pe) || 0) & 0xffff, true);
  dv.setUint16(22, (Number(m.pe2) || 0) & 0xffff, true);
  dv.setFloat32(24, Number(m.yw) || 0, true);
  dv.setFloat32(28, Number(m.pt) || 0, true);
  dv.setFloat32(32, Number(m.p[0]) || 0, true);
  dv.setFloat32(36, Number(m.p[1]) || 0, true);
  dv.setFloat32(40, Number(m.p[2]) || 0, true);
  dv.setFloat32(44, Number(m.v[0]) || 0, true);
  dv.setFloat32(48, Number(m.v[1]) || 0, true);
  dv.setFloat32(52, Number(m.v[2]) || 0, true);
  dv.setFloat32(56, Number(m.rt) || 0, true);
  const hasRtt = typeof m.rtt === 'number' && Number.isFinite(m.rtt);
  dv.setUint16(60, hasRtt ? Math.max(0, Math.min(65535, Math.round(m.rtt))) : 0, true);
  const flags = ((Number(m.f) || 0) & 0x7fff) | (hasRtt ? 0x8000 : 0);
  dv.setUint16(62, flags, true);
  u8[64] = Math.max(0, Math.min(255, Math.round((Number(m.da) || 0) * 255)));
  u8[65] = Math.max(0, Math.min(255, Math.round((Number(m.sa) || 0) * 255)));
  dv.setUint16(66, Math.max(0, Math.min(65535, Math.round((Number(m.li) || 0) * 100))), true);
  return buf;
}

function decodeBinaryInputFrame(buf) {
  if (!buf || typeof DataView === 'undefined') return null;
  let u8, dv;
  if (buf instanceof ArrayBuffer) {
    if (buf.byteLength < 64) return null;
    u8 = new Uint8Array(buf);
    dv = new DataView(buf);
  } else if (ArrayBuffer.isView(buf)) {
    if (buf.byteLength < 64) return null;
    u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    return null;
  }
  if (u8[0] !== 0x03) return null;
  const fromPid = (u8[1] << 8) | u8[2];
  const ss = u8[3];
  const sq = dv.getUint32(4, true);
  const fwd = dv.getFloat32(8, true);
  const side = dv.getFloat32(12, true);
  const b = dv.getUint16(16, true);
  const e = dv.getUint16(18, true);
  const pe = dv.getUint16(20, true);
  const pe2 = dv.getUint16(22, true);
  const yw = dv.getFloat32(24, true);
  const pt = dv.getFloat32(28, true);
  const px = dv.getFloat32(32, true);
  const py = dv.getFloat32(36, true);
  const pz = dv.getFloat32(40, true);
  const vx = dv.getFloat32(44, true);
  const vy = dv.getFloat32(48, true);
  const vz = dv.getFloat32(52, true);
  const rt = dv.getFloat32(56, true);
  if (
    !Number.isFinite(fwd) || !Number.isFinite(side) ||
    !Number.isFinite(yw) || !Number.isFinite(pt) ||
    !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) ||
    !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz) ||
    !Number.isFinite(rt)
  ) {
    return null;
  }
  const rawRtt = dv.getUint16(60, true);
  const rawFlags = dv.getUint16(62, true);
  const hasRtt = !!(rawFlags & 0x8000);
  const f = rawFlags & 0x7fff;
  const da = u8.byteLength >= 65 ? r2(u8[64] / 255) : 0;
  const sa = u8.byteLength >= 66 ? r2(u8[65] / 255) : 0;
  const li = u8.byteLength >= 68 ? r2(dv.getUint16(66, true) / 100) : 0;
  const msg = {
    t: 'in',
    sq,
    ss,
    rt: r3(rt),
    p: [r3(px), r3(py), r3(pz)],
    v: [r3(vx), r3(vy), r3(vz)],
    yw: r3(yw),
    pt: r3(pt),
    f,
    da,
    sa,
    li,
    c: [r3(fwd), r3(side)],
    b,
    e,
  };
  if (pe) msg.pe = pe;
  if (pe2) msg.pe2 = pe2;
  if (hasRtt) msg.rtt = rawRtt;
  return { from: fromPid, msg };
}

const NET_FATAL_ERR_CODES = new Set([
  'room_closed', 'user_banned', 'kicked', 'room_full', 'spec_full',
  'not_room_host', 'host_exists', 'duplicate_user', 'invalid_hello',
  'wrong_password', 'room_locked', 'kit_version',
]);
const NET_FATAL_CLOSE_CODES = new Set([4001, 4002, 1008]);

function _arenaLog(level, message, opts) {
  if (typeof SandstormLog !== 'undefined' && typeof SandstormLog.log === 'function') {
    SandstormLog.log(level, 'arena', message, opts);
  }
}

function _friendlyArenaCloseMsg(code, reason, fallback) {
  const r = String(reason || '').trim();
  const c = String(code || '').trim();
  const key = c || r;
  if (key === 'duplicate_user') return '该账号已在当前房间中，请勿重复连接（如刚刷新请 2 秒后重试）';
  if (key === 'user_banned') return '该账号已被停用，无法继续联机';
  if (key === 'kicked') return '你已被房主移出该房间，无法继续加入';
  if (key === 'wrong_password') return '房间密码错误，请重新输入后重试';
  if (key === 'room_locked') return '房主已锁定房间，暂不允许新玩家加入';
  if (key === 'room_full') return '房间玩家席位已满（可切换观战模式进入）';
  if (key === 'spec_full') return '该房间观战席位已满';
  if (key === 'host_exists') return '房间已有房主，请以成员身份加入';
  if (key === 'not_room_host') return '仅原房主可主持该房间，请以成员身份加入';
  if (key === 'room_closed') return '房间已关闭或过期';
  if (key === 'handshake_timeout') return '房间握手超时，请重试';
  if (key === 'invalid_hello') return '握手协议校验失败，请刷新页面后重试';
  if (key === 'kit_version') return '同装对决套装版本不兼容，请更新客户端';
  if (r && !/^[a-z0-9_]+$/i.test(r)) return r;
  return fallback || '与云端房间的连接已断开';
}

function hasRtcSupport() {
  return typeof RTCPeerConnection === 'function';
}

// ======================================================================
//  混合连接层（DO WebSocket 信令/保活/兜底 + WebRTC P2P 双通道 DataChannel）
// ======================================================================
class NetConn {
  constructor(url) {
    this.url = url;
    this.roomCode = '';
    try {
      const parsed = new URL(url, window.location.href);
      this.roomCode = (parsed.searchParams.get('room') || '').trim().toUpperCase();
    } catch (e) { /* ignore */ }
    this.ws = null;
    this.id = 0;
    this.role = null;
    this.name = '';
    this.archiveToken = '';
    this.turnToken = '';
    this.reconnectToken = '';
    this.password = '';
    this.kitVersion = null;
    try {
      if (this.roomCode) this.reconnectToken = sessionStorage.getItem('sandstorm_rc_' + this.roomCode) || '';
    } catch (e) { /* ignore */ }
    this.onmsg = null;
    this.onclose = null;
    this.ontransport = null;
    this.onstatus = null;
    this.isPeerActive = null;

    this.peers = new Map();       // pid -> { pid, pc, fast, rel, fastOpen, relOpen, transport, iceQ, discTimer, retryTimer, iceRestarted, closed }
    this.hostPid = 0;             // 加入者记录房主 pid
    this.transport = 'ws';        // 加入者当前有效链路：'p2p' | 'turn' | 'ws'

    this._pingTimer = null;
    this._rtcStatsTimer = null;
    this._p2pRetryCount = new Map();
    this._reconnTimer = null;
    this._reconnAttempt = 0;
    this._intentionalClose = false;
    this._wsDead = false;
    this._lastP2pSetKey = '';
  }

  setReconnectToken(tok) {
    const clean = typeof tok === 'string' ? tok.trim() : '';
    this.reconnectToken = clean;
    try {
      if (this.roomCode) {
        if (clean) sessionStorage.setItem('sandstorm_rc_' + this.roomCode, clean);
        else sessionStorage.removeItem('sandstorm_rc_' + this.roomCode);
      }
    } catch (e) { /* ignore */ }
  }

  clearReconnectToken() {
    this.reconnectToken = '';
    try {
      if (this.roomCode) sessionStorage.removeItem('sandstorm_rc_' + this.roomCode);
    } catch (e) { /* ignore */ }
  }

  open(role, name, opts) {
    this.role = role;
    this.name = name;
    this.password = (opts && typeof opts.password === 'string') ? opts.password.trim().slice(0, 16) : '';
    this.kitVersion = (opts && Number.isSafeInteger(opts.kitVersion)) ? opts.kitVersion : null;
    this._intentionalClose = false;
    this._wsDead = false;
    this._reconnAttempt = 0;
    this._lastP2pSetKey = '';
    return this._openSocket(role, name, 15000);
  }

  _openSocket(role, name, timeoutMs) {
    return new Promise((resolve, reject) => {
      const startedAt = performance.now();
      let ws;
      const wsUrl = role === 'spec' && !this.url.includes('role=spec')
        ? this.url + (this.url.includes('?') ? '&' : '?') + 'role=spec'
        : this.url;
      _arenaLog('info', 'ws connecting', { path: '/api/arena/ws', meta: { room: this.roomCode, role } });
      try {
        ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
      } catch (e) {
        this._intentionalClose = true;
        _arenaLog('error', 'ws construct failed', { path: '/api/arena/ws', meta: { room: this.roomCode, role, err: e && e.message } });
        reject(new Error('无法连接：' + (e && e.message ? e.message : e)));
        return;
      }
      this.ws = ws;
      let settled = false;
      let welcomed = false;
      let opened = false;
      let errFallbackTimer = null;
      let lastServerErr = null;
      const clearTimers = () => {
        clearTimeout(timer);
        if (errFallbackTimer) { clearTimeout(errFallbackTimer); errFallbackTimer = null; }
      };
      const fail = (msg, code, wsCode) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (!welcomed && this.ws === ws) this.ws = null;
        const err = new Error(msg);
        if (code) err.code = code;
        if (wsCode != null) err.wsCode = wsCode;
        err.opened = opened;
        reject(err);
      };
      const timer = setTimeout(() => {
        _arenaLog('warn', 'ws handshake timeout', {
          path: '/api/arena/ws',
          durationMs: performance.now() - startedAt,
          meta: { room: this.roomCode, role, opened },
        });
        fail('连接云端房间超时，请检查网络后重试', 'handshake_timeout', 0);
        try { ws.close(1000, 'handshake_timeout'); } catch (e) { /* ignore */ }
      }, timeoutMs);

      ws.onopen = () => {
        opened = true;
        const pickupPref = (typeof Settings !== 'undefined' && Settings.data && Settings.data.pickupEquipMode)
          ? Settings.data.pickupEquipMode
          : 'always_equip';
        const baseKitVer = (typeof SameLoadout !== 'undefined' && Number.isSafeInteger(SameLoadout.version)) ? SameLoadout.version : 1;
        const v9KitVer = (typeof window !== 'undefined' && window.ModesV9 && Number.isSafeInteger(window.ModesV9.KIT_VERSION_V9)) ? window.ModesV9.KIT_VERSION_V9 : 2;
        const maxKitVer = (typeof SameLoadout !== 'undefined' && Number.isSafeInteger(SameLoadout.maxVersion))
          ? SameLoadout.maxVersion
          : Math.max(baseKitVer, v9KitVer);
        const supportedKitVersions = (typeof SameLoadout !== 'undefined' && Array.isArray(SameLoadout.supportedVersions))
          ? SameLoadout.supportedVersions.slice()
          : (maxKitVer > baseKitVer ? [baseKitVer, maxKitVer] : [baseKitVer]);
        const advertisedKitVer = Number.isSafeInteger(this.kitVersion) ? this.kitVersion : maxKitVer;
        const hello = {
          t: 'hello',
          role,
          name,
          kitVersion: advertisedKitVer,
          kitVersions: supportedKitVersions,
          pickupEquipMode: pickupPref,
        };
        if (this.reconnectToken && role === 'guest') hello.reconnectToken = this.reconnectToken;
        if (this.password) hello.password = this.password;
        _arenaLog('info', 'ws open -> hello sent', {
          path: '/api/arena/ws',
          durationMs: performance.now() - startedAt,
          meta: { room: this.roomCode, role, hasRc: Boolean(hello.reconnectToken), hasPassword: Boolean(hello.password) },
        });
        try {
          ws.send(JSON.stringify(hello));
        } catch (e) {
          _arenaLog('error', 'ws hello send failed', { path: '/api/arena/ws', meta: { room: this.roomCode, role, err: e && e.message } });
          fail('发送房间握手消息失败，请重试', 'hello_send_failed', 0);
          try { ws.close(1000, 'hello_send_failed'); } catch (_) { /* ignore */ }
        }
      };
      ws.onerror = () => {
        _arenaLog('warn', 'ws error event', {
          path: '/api/arena/ws',
          durationMs: performance.now() - startedAt,
          meta: { room: this.roomCode, role, opened, welcomed },
        });
        // 不在 onerror 抢先 reject：保留同周期随后的 onclose(ev.code, ev.reason) 精准错误码；仅设 150ms 兜底防极端 WebView 不派发 onclose
        if (!welcomed && !settled && !errFallbackTimer) {
          errFallbackTimer = setTimeout(() => {
            errFallbackTimer = null;
            if (!welcomed && !settled) {
              fail('无法连接云端房间，请确认房间号有效或稍后重试', 'ws_error', 1006);
              try { ws.close(); } catch (_) { /* ignore */ }
            }
          }, 150);
        }
      };
      ws.onclose = (ev) => {
        clearTimers();
        this._stopPing();
        const closeCode = ev ? ev.code : 0;
        const closeReason = ev && ev.reason ? String(ev.reason) : '';
        _arenaLog(welcomed ? 'warn' : 'error', 'ws closed', {
          path: '/api/arena/ws',
          durationMs: performance.now() - startedAt,
          meta: { room: this.roomCode, role, code: closeCode, reason: closeReason, welcomed, opened, wasClean: !!(ev && ev.wasClean) },
        });
        if (!welcomed) {
          const inferredCode = (lastServerErr && lastServerErr.code) ||
            (NET_FATAL_ERR_CODES.has(closeReason) ? closeReason : '') ||
            (closeCode === 4002 ? 'kicked' : closeCode === 4001 ? 'room_closed' : (closeCode === 1008 ? (closeReason || 'user_banned') : ''));
          if (NET_FATAL_ERR_CODES.has(inferredCode)) this.clearReconnectToken();
          const msg = (lastServerErr && lastServerErr.msg) ||
            _friendlyArenaCloseMsg(inferredCode, closeReason, opened ? '房间连接在握手阶段断开，请重试' : '无法连接云端房间，请确认房间号有效或稍后重试');
          fail(msg, inferredCode, closeCode);
          return;
        }
        if (this.ws === ws) this.ws = null;
        // 4001 = 服务端/管理员强制关闭房间；4002 = 被房主踢出；1008 = 封禁/权限拦截：立即切断全部 P2P 通道并退出对局，禁止借 P2P 绕过
        if (ev && NET_FATAL_CLOSE_CODES.has(ev.code)) {
          this._intentionalClose = true;
          this.clearReconnectToken();
          const codeKey = closeReason || (ev.code === 4002 ? 'kicked' : ev.code === 1008 ? 'user_banned' : 'room_closed');
          const fallbackMsg = (lastServerErr && lastServerErr.msg) || _friendlyArenaCloseMsg(codeKey, closeReason);
          if (this.onstatus) this.onstatus(fallbackMsg, true);
          this._fireCloseOnce(fallbackMsg);
          return;
        }
        if (!this._intentionalClose) {
          this._handleUnexpectedWsClose();
        }
      };
      ws.onmessage = (e) => {
        const s = e.data;
        if (s instanceof ArrayBuffer || ArrayBuffer.isView(s)) {
          const u8 = s instanceof ArrayBuffer ? new Uint8Array(s) : new Uint8Array(s.buffer, s.byteOffset, s.byteLength);
          if (u8.byteLength > 0) {
            const decoded = u8[0] === 0x03 ? decodeBinaryInputFrame(s) : decodeBinaryPoseFrame(s);
            if (decoded && this.onmsg) this.onmsg(decoded.from, decoded.msg);
          }
          return;
        }
        if (typeof s !== 'string' || s === '__pong__') return;
        const i = s.indexOf('|');
        if (i < 1) return;
        const from = Number(s.slice(0, i));
        let m;
        try { m = JSON.parse(s.slice(i + 1)); } catch (err) { return; }
        if (!welcomed) {
          if (from === 0 && m && m.t === 'welcome' && m.id != null) {
            const baseKitVer = (typeof SameLoadout !== 'undefined' && Number.isSafeInteger(SameLoadout.version)) ? SameLoadout.version : 1;
            const v9KitVer = (typeof window !== 'undefined' && window.ModesV9 && Number.isSafeInteger(window.ModesV9.KIT_VERSION_V9)) ? window.ModesV9.KIT_VERSION_V9 : 2;
            const maxKitVer = (typeof SameLoadout !== 'undefined' && Number.isSafeInteger(SameLoadout.maxVersion))
              ? SameLoadout.maxVersion
              : Math.max(baseKitVer, v9KitVer);
            const supportedKitVersions = (typeof SameLoadout !== 'undefined' && Array.isArray(SameLoadout.supportedVersions))
              ? SameLoadout.supportedVersions
              : (maxKitVer > baseKitVer ? [baseKitVer, maxKitVer] : [baseKitVer]);
            const wantKitVer = (m.extendedKits || m.infiniteNades) ? v9KitVer : baseKitVer;
            if (m.sameLoadout && (m.kitVersion !== wantKitVer || !supportedKitVersions.includes(m.kitVersion))) {
              fail('同装对决套装版本不兼容，请更新客户端', 'kit_version', 1008);
              ws.close(1000, 'kit_version');
              return;
            }
            welcomed = true;
            settled = true;
            clearTimers();
            this.id = m.id;
            this.role = m.role || role;
            this.archiveToken = typeof m.archiveToken === 'string' ? m.archiveToken : '';
            this.turnToken = typeof m.turnToken === 'string' ? m.turnToken : '';
            if (this.role === 'guest' && typeof m.reconnectToken === 'string' && m.reconnectToken) {
              this.setReconnectToken(m.reconnectToken);
            }
            this._reconnAttempt = 0;
            this._wsDead = false;
            this._lastP2pSetKey = '';
            this._startPing();
            _arenaLog('info', 'ws welcome received', {
              path: '/api/arena/ws',
              durationMs: performance.now() - startedAt,
              meta: { room: this.roomCode, role: this.role, pid: this.id, rejoined: !!m.rejoined, hasHost: !!m.host },
            });
            // 拿到房间专属 turnToken 后后台预热 TURN/ICE，避免未授权调用回落 STUN-only
            if (this.role !== 'spec' && this.turnToken) {
              fetchIceServers(this.roomCode, this.turnToken);
            }
            if (this.role === 'host') this._syncP2pSet(true);
            resolve(m);
          } else if (from === 0 && m && (m.t === 'error' || m.t === 'err' || m.t === 'kicked')) {
            const errCode = m.t === 'kicked' ? 'kicked' : (m.code || '');
            const errMsg = m.msg || m.reason || _friendlyArenaCloseMsg(errCode, '');
            lastServerErr = { code: errCode, msg: errMsg };
            _arenaLog('warn', 'ws handshake error frame', {
              path: '/api/arena/ws',
              durationMs: performance.now() - startedAt,
              meta: { room: this.roomCode, role, code: errCode, msg: errMsg },
            });
            if (NET_FATAL_ERR_CODES.has(errCode)) {
              this.clearReconnectToken();
            }
            fail(errMsg, errCode, m.t === 'kicked' ? 4002 : 1008);
            try { ws.close(1000, errCode || 'handshake_error'); } catch (_) { /* ignore */ }
          }
          return;
        }
        if (from === 0 && m && (m.t === 'error' || m.t === 'err' || m.t === 'kicked')) {
          const errCode = m.t === 'kicked' ? 'kicked' : (m.code || '');
          const errMsg = m.msg || m.reason || _friendlyArenaCloseMsg(errCode, '') || '房间发生异常';
          lastServerErr = { code: errCode, msg: errMsg };
          _arenaLog('warn', 'ws runtime error frame', {
            path: '/api/arena/ws',
            meta: { room: this.roomCode, role: this.role, code: errCode, msg: errMsg },
          });
          if (this.onstatus) this.onstatus(errMsg, true);
          if (NET_FATAL_ERR_CODES.has(errCode)) {
            this._intentionalClose = true;
            this.clearReconnectToken();
            try { ws.close(1000, errCode); } catch (err) { /* ignore */ }
            this._fireCloseOnce(errMsg);
          }
          return;
        }
        if (m && m.t === 'rtc') {
          this._onRtcSignal(from, m);
          return;
        }
        if (m && m.t === 'vrtc') {
          if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.onSignal === 'function') {
            VoiceChat.onSignal(from, m);
          }
          return;
        }
        if (this.onmsg) this.onmsg(from, m);
      };
    });
  }

  _startPing() {
    this._stopPing();
    this._pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1) {
        try { this.ws.send('__ping__'); } catch (e) { /* ignore */ }
      }
    }, NET_WS_PING_MS);
  }

  _stopPing() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _fireCloseOnce(reasonMsg) {
    const cb = this.onclose;
    this.onclose = null;
    this.resetPeers();
    if (cb) cb(reasonMsg);
  }

  _checkGhostClose() {
    if (this._wsDead && !this._intentionalClose && !this.ok && !this.hasAnyP2P()) {
      this._fireCloseOnce();
    }
  }

  _handleUnexpectedWsClose() {
    if (this._reconnTimer || this._intentionalClose) return;
    if (this._reconnAttempt >= NET_MAX_RECONNECT) {
      this._wsDead = true;
      // 如果已有活跃 P2P 通道，暂不打断当前对局；若后续全部 P2P 也断开，_checkGhostClose 会立即干净回调 onclose
      if (this.hasAnyP2P()) {
        _arenaLog('warn', 'ws reconnect exhausted; holding P2P link', { path: '/api/arena/ws', meta: { room: this.roomCode, role: this.role } });
        if (this.onstatus) this.onstatus('云端信令暂时断开，P2P 直连保持中…', false);
        return;
      }
      _arenaLog('error', 'ws reconnect exhausted; closing room', { path: '/api/arena/ws', meta: { room: this.roomCode, role: this.role } });
      this._fireCloseOnce();
      return;
    }
    const attempt = ++this._reconnAttempt;
    const delay = Math.min(4000, 1000 * Math.pow(2, attempt - 1));
    _arenaLog('info', 'ws reconnect scheduled', { path: '/api/arena/ws', meta: { room: this.roomCode, role: this.role, attempt, delayMs: delay } });
    if (this.onstatus) {
      this.onstatus(`网络波动，正在自动重连云端通道 (${attempt}/${NET_MAX_RECONNECT})…`, false);
    }
    this._reconnTimer = setTimeout(() => {
      this._reconnTimer = null;
      if (this._intentionalClose) return;
      this._openSocket(this.role || 'guest', this.name || '火星特勤', 10000)
        .then((welcome) => {
          if (this._intentionalClose) {
            if (this.ws) try { this.ws.close(); } catch (e) { /* ignore */ }
            return;
          }
          _arenaLog('info', 'ws reconnected', { path: '/api/arena/ws', meta: { room: this.roomCode, role: this.role, attempt, rejoined: !!(welcome && welcome.rejoined) } });
          if (this.onstatus) this.onstatus('云端通道已恢复连接', false);
          if (this.onmsg) this.onmsg(0, { t: '_reconnected', welcome });
        })
        .catch((err) => {
          if (this._intentionalClose) return;
          if (err && NET_FATAL_ERR_CODES.has(err.code)) {
            this._intentionalClose = true;
            this.clearReconnectToken();
            _arenaLog('error', 'ws reconnect fatal stop', { path: '/api/arena/ws', meta: { room: this.roomCode, role: this.role, attempt, code: err.code, msg: err.message } });
            if (this.onstatus) this.onstatus(err.message || '房间状态已变更，无法继续重连', true);
            this._fireCloseOnce(err.message);
            return;
          }
          _arenaLog('warn', 'ws reconnect attempt failed', { path: '/api/arena/ws', meta: { room: this.roomCode, role: this.role, attempt, err: err && err.message, wsCode: err && err.wsCode } });
          this._handleUnexpectedWsClose();
        });
    }, delay);
  }

  get ok() { return this.ws && this.ws.readyState === 1; }

  wsSend(obj) { if (this.ok) this.ws.send(JSON.stringify(obj)); }
  wsSendTo(to, obj) { if (this.ok) this.ws.send(to + '|' + JSON.stringify(obj)); }
  wsSendRaw(to, json) { if (this.ok) this.ws.send(to + '|' + json); }

  // ---------------- WebRTC P2P 信令与连接管理 ----------------
  hasAnyP2P() {
    for (const p of this.peers.values()) {
      if (!p.closed && (p.fastOpen || p.relOpen)) return true;
    }
    return false;
  }

  isPeerP2P(pid) {
    const p = this.peers.get(pid);
    return !!(
      p && !p.closed &&
      p.fastOpen && p.relOpen &&
      p.fast && p.fast.readyState === 'open' &&
      p.rel && p.rel.readyState === 'open'
    );
  }

  peerTransport(pid) {
    const p = this.peers.get(pid);
    if (!p || !this.isPeerP2P(pid)) return 'ws';
    return p.transport || 'p2p';
  }

  p2pCounts() {
    let total = 0, direct = 0, turn = 0;
    for (const p of this.peers.values()) {
      if (p.closed) continue;
      total++;
      if (this.isPeerP2P(p.pid)) {
        if (p.transport === 'turn') turn++;
        else direct++;
      }
    }
    return { total, direct, turn };
  }

  _syncP2pSet(force) {
    if (this.role !== 'host' || !this.ok) return;
    const pids = [];
    for (const [pid] of this.peers) {
      if (this.isPeerP2P(pid)) pids.push(pid);
    }
    pids.sort((a, b) => a - b);
    const key = pids.join(',');
    if (!force && key === this._lastP2pSetKey) return;
    this._lastP2pSetKey = key;
    if (typeof Lobby !== 'undefined' && Lobby.ctx && Lobby.ctx._lastMByPid) {
      Lobby.ctx._lastMByPid.clear();
    }
    this.wsSendTo(0, { t: 'p2p_set', pids });
  }

  _notifyTransport() {
    if (this.role === 'guest') {
      const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
      this.transport = (p && this.isPeerP2P(p.pid)) ? (p.transport || 'p2p') : 'ws';
    }
    if (this.role === 'host') this._syncP2pSet(false);
    if (this.ontransport) this.ontransport();
  }

  _ensureRtcStatsTimer() {
    if (this._rtcStatsTimer || this._intentionalClose) return;
    this._rtcStatsTimer = setInterval(() => {
      if (this._intentionalClose || !this.peers.size) {
        this._stopRtcStatsTimer();
        return;
      }
      let anyOpen = false;
      for (const p of this.peers.values()) {
        if (!p.closed && p.pc && (p.fastOpen || p.relOpen)) {
          anyOpen = true;
          this._probePeerTransport(p);
        }
      }
      if (!anyOpen) this._stopRtcStatsTimer();
    }, 2000);
  }

  _stopRtcStatsTimer() {
    if (this._rtcStatsTimer) {
      clearInterval(this._rtcStatsTimer);
      this._rtcStatsTimer = null;
    }
  }

  getRtcRttMs(pid) {
    const p = pid != null
      ? this.peers.get(Number(pid))
      : (this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value);
    if (!p || p.closed || !this.isPeerP2P(p.pid)) return null;
    if (typeof p.rtcRttMs !== 'number' || !Number.isFinite(p.rtcRttMs)) return null;
    if (performance.now() - (p.rtcRttAt || 0) > 6000) return null;
    return p.rtcRttMs;
  }

  retryAllWsPeers(activePids) {
    if (this._intentionalClose || !this.ok) return 0;
    if (this.role === 'guest') {
      if (this.transport === 'ws') {
        this.wsSend({ t: 'p2p_retry' });
        return 1;
      }
      return 0;
    }
    if (this.role !== 'host') return 0;
    const list = Array.isArray(activePids) ? activePids : [];
    let retried = 0;
    for (const rawPid of list) {
      const pid = Number(rawPid);
      if (!pid || pid === this.id) continue;
      if (this.isPeerP2P(pid)) continue;
      const existing = this.peers.get(pid);
      if (existing && existing.pc && !existing.closed && existing.pc.connectionState === 'connecting') continue;
      this._p2pRetryCount.delete(pid);
      this.connectPeer(pid);
      retried++;
    }
    return retried;
  }

  async _getIceConfig() {
    try {
      const servers = await Promise.race([
        fetchIceServers(this.roomCode, this.turnToken),
        new Promise((resolve) => setTimeout(() => resolve(FALLBACK_ICE_SERVERS), 3500)),
      ]);
      return { iceServers: servers, iceCandidatePoolSize: 2 };
    } catch (e) {
      return { iceServers: FALLBACK_ICE_SERVERS, iceCandidatePoolSize: 2 };
    }
  }

  async connectPeer(pid) {
    if (!hasRtcSupport() || this.role !== 'host' || !pid || pid === this.id) return;
    if (this.peers.has(pid)) this.dropPeer(pid);
    const peer = {
      pid, pc: null, fast: null, rel: null,
      fastOpen: false, relOpen: false, transport: 'ws',
      iceQ: [], discTimer: null, retryTimer: null, iceRestarted: false, closed: false,
    };
    this.peers.set(pid, peer);
    const cfg = await this._getIceConfig();
    if (peer.closed || this._intentionalClose || this.peers.get(pid) !== peer) return;

    let pc;
    try { pc = new RTCPeerConnection(cfg); } catch (e) { this.peers.delete(pid); return; }
    peer.pc = pc;
    this._bindPeerEvents(peer, true);

    try {
      const fast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });
      const rel = pc.createDataChannel('rel', { ordered: true });
      this._bindChannel(peer, fast, 'fast');
      this._bindChannel(peer, rel, 'rel');
      const offer = await pc.createOffer();
      if (peer.closed || this.peers.get(pid) !== peer) return;
      await pc.setLocalDescription(offer);
      this.wsSendTo(pid, { t: 'rtc', k: 'off', sdp: offer.sdp });
    } catch (e) {
      this.dropPeer(pid);
    }
  }

  async _onRtcSignal(from, m) {
    if (!hasRtcSupport() || !from || this.role === 'spec') return;
    if (m.k === 'off' && this.role === 'guest') {
      this.hostPid = from;
      // 支持房主发起的 ICE Restart 协商（原地更新 SDP，不中断已有 DataChannel）
      const existing = this.peers.get(from);
      if (m.restart && existing && existing.pc && !existing.closed) {
        try {
          await existing.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
          await this._flushIceQueue(existing);
          const ans = await existing.pc.createAnswer();
          if (existing.closed || this.peers.get(from) !== existing) return;
          await existing.pc.setLocalDescription(ans);
          this.wsSend({ t: 'rtc', k: 'ans', sdp: ans.sdp });
          return;
        } catch (_) {
          // Fall through to full peer rebuild on ICE restart renegotiation failure
        }
      }
      this.resetPeers();
      const peer = {
        pid: from, pc: null, fast: null, rel: null,
        fastOpen: false, relOpen: false, transport: 'ws',
        iceQ: [], discTimer: null, retryTimer: null, iceRestarted: false, closed: false,
      };
      this.peers.set(from, peer);
      const cfg = await this._getIceConfig();
      if (peer.closed || this._intentionalClose || this.peers.get(from) !== peer) return;

      let pc;
      try { pc = new RTCPeerConnection(cfg); } catch (e) { this.peers.delete(from); return; }
      peer.pc = pc;
      this._bindPeerEvents(peer, false);
      pc.ondatachannel = (ev) => {
        const ch = ev.channel;
        if (ch.label === 'fast') this._bindChannel(peer, ch, 'fast');
        else if (ch.label === 'rel') this._bindChannel(peer, ch, 'rel');
      };
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
        await this._flushIceQueue(peer);
        const answer = await pc.createAnswer();
        if (peer.closed || this.peers.get(from) !== peer) return;
        await pc.setLocalDescription(answer);
        this.wsSend({ t: 'rtc', k: 'ans', sdp: answer.sdp });
      } catch (e) {
        this.dropPeer(from);
      }
      return;
    }

    const peer = this.peers.get(from);
    if (!peer || !peer.pc || peer.closed) return;

    if (m.k === 'ans' && this.role === 'host') {
      try {
        if (peer.pc.signalingState === 'have-local-offer') {
          await peer.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
          await this._flushIceQueue(peer);
        }
      } catch (e) { /* ignore stale answer */ }
    } else if (m.k === 'ice' && m.c) {
      if (peer.pc.remoteDescription && peer.pc.remoteDescription.type) {
        peer.pc.addIceCandidate(m.c).catch(() => { /* ignore */ });
      } else if (peer.iceQ.length < 48) {
        peer.iceQ.push(m.c);
      }
    }
  }

  async _flushIceQueue(peer) {
    if (!peer.pc || !peer.iceQ.length) return;
    const list = peer.iceQ.splice(0);
    for (const c of list) {
      try { await peer.pc.addIceCandidate(c); } catch (e) { /* ignore */ }
    }
  }

  _closePeerSockets(peer) {
    try { if (peer.fast) peer.fast.close(); } catch (e) { /* ignore */ }
    try { if (peer.rel) peer.rel.close(); } catch (e) { /* ignore */ }
    try { if (peer.pc) peer.pc.close(); } catch (e) { /* ignore */ }
    peer.fast = null;
    peer.rel = null;
    peer.pc = null;
    peer.fastOpen = false;
    peer.relOpen = false;
    peer.transport = 'ws';
  }

  _bindPeerEvents(peer, isHost) {
    const pc = peer.pc;
    const tryIceRestartOnce = () => {
      if (peer.closed || peer.pc !== pc || peer.iceRestarted) return;
      peer.iceRestarted = true;
      if (typeof pc.restartIce === 'function') {
        try { pc.restartIce(); } catch (_) { /* ignore */ }
      }
      if (isHost && pc.signalingState === 'stable' && this.ok && typeof pc.createOffer === 'function') {
        pc.createOffer({ iceRestart: true })
          .then((offer) => {
            if (peer.closed || peer.pc !== pc) return;
            return pc.setLocalDescription(offer).then(() => {
              if (!peer.closed && peer.pc === pc && this.ok) {
                this.wsSendTo(peer.pid, { t: 'rtc', k: 'off', sdp: offer.sdp, restart: 1 });
              }
            });
          })
          .catch(() => { /* fall back to normal disconnect timer */ });
      }
    };
    pc.onicecandidate = (ev) => {
      if (!ev.candidate || peer.closed || peer.pc !== pc) return;
      const msg = { t: 'rtc', k: 'ice', c: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate };
      if (isHost) this.wsSendTo(peer.pid, msg);
      else this.wsSend(msg);
    };
    pc.oniceconnectionstatechange = () => {
      if (peer.closed || peer.pc !== pc) return;
      const iceSt = pc.iceConnectionState;
      if (iceSt === 'connected' || iceSt === 'completed') {
        peer.iceRestarted = false;
        this._p2pRetryCount.delete(peer.pid);
        if (peer.discTimer) { clearTimeout(peer.discTimer); peer.discTimer = null; }
        this._probePeerTransport(peer);
      } else if (iceSt === 'disconnected') {
        tryIceRestartOnce();
      }
    };
    pc.onconnectionstatechange = () => {
      if (peer.closed || peer.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        peer.iceRestarted = false;
        this._p2pRetryCount.delete(peer.pid);
        if (peer.discTimer) { clearTimeout(peer.discTimer); peer.discTimer = null; }
        this._probePeerTransport(peer);
      } else if (st === 'disconnected') {
        tryIceRestartOnce();
        if (!peer.discTimer) {
          peer.discTimer = setTimeout(() => {
            peer.discTimer = null;
            if (!peer.closed && peer.pc === pc && pc.connectionState !== 'connected') {
              this._closePeerSockets(peer);
              this._notifyTransport();
              this._checkGhostClose();
              if (isHost && !this._intentionalClose && this.role === 'host' && this.ok) {
                const pid = peer.pid;
                if (this.isPeerActive && !this.isPeerActive(pid)) {
                  this.dropPeer(pid);
                  return;
                }
                if (peer.retryTimer) clearTimeout(peer.retryTimer);
                peer.retryTimer = setTimeout(() => {
                  peer.retryTimer = null;
                  if (peer.closed || this._intentionalClose || this.role !== 'host' || !this.ok) return;
                  if (this.peers.get(pid) !== peer) return;
                  if (this.isPeerActive && !this.isPeerActive(pid)) {
                    this.dropPeer(pid);
                    return;
                  }
                  this.connectPeer(pid);
                }, 4000);
              }
            }
          }, 3000);
        }
      } else if (st === 'failed' || st === 'closed') {
        const prevTransport = peer.transport;
        const pid = peer.pid;
        this._closePeerSockets(peer);
        if (prevTransport !== 'ws') {
          _arenaLog('warn', 'webrtc p2p degraded to ws', { meta: { room: this.roomCode, peerPid: pid, state: st, prevTransport } });
        }
        this._notifyTransport();
        if (isHost && st === 'failed' && !this._intentionalClose && this.role === 'host' && this.ok) {
          if (this.isPeerActive && !this.isPeerActive(pid)) {
            this.dropPeer(pid);
          } else {
            const attempt = (this._p2pRetryCount.get(pid) || 0) + 1;
            const delays = [5000, 15000, 35000];
            if (attempt <= delays.length) {
              this._p2pRetryCount.set(pid, attempt);
              if (peer.retryTimer) clearTimeout(peer.retryTimer);
              peer.retryTimer = setTimeout(() => {
                peer.retryTimer = null;
                if (peer.closed || this._intentionalClose || this.role !== 'host' || !this.ok) return;
                if (this.peers.get(pid) !== peer) return;
                if (this.isPeerActive && !this.isPeerActive(pid)) {
                  this.dropPeer(pid);
                  return;
                }
                this.connectPeer(pid);
              }, delays[attempt - 1]);
            } else {
              this.dropPeer(pid);
            }
          }
        } else if (isHost) {
          this.dropPeer(pid);
        }
        this._checkGhostClose();
      }
    };
  }

  _bindChannel(peer, ch, kind) {
    peer[kind] = ch;
    try { ch.binaryType = 'arraybuffer'; } catch (e) { /* ignore */ }
    ch.onopen = () => {
      if (peer.closed || peer[kind] !== ch) return;
      if (kind === 'fast') peer.fastOpen = true;
      else peer.relOpen = true;
      if (peer.transport === 'ws') peer.transport = 'p2p';
      if (this.isPeerP2P(peer.pid)) this._p2pRetryCount.delete(peer.pid);
      this._probePeerTransport(peer);
      this._ensureRtcStatsTimer();
      this._notifyTransport();
    };
    ch.onclose = () => {
      if (peer[kind] !== ch) return;
      if (kind === 'fast') peer.fastOpen = false;
      else peer.relOpen = false;
      if (!peer.fastOpen && !peer.relOpen) peer.transport = 'ws';
      this._notifyTransport();
      this._checkGhostClose();
    };
    ch.onerror = () => {
      if (peer[kind] !== ch) return;
      if (kind === 'fast') peer.fastOpen = false;
      else peer.relOpen = false;
      if (!peer.fastOpen && !peer.relOpen) peer.transport = 'ws';
      this._notifyTransport();
      this._checkGhostClose();
    };
    const handleBin = (buf) => {
      if (peer.closed || !buf) return;
      const u8 = buf instanceof ArrayBuffer
        ? new Uint8Array(buf)
        : (ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : null);
      if (!u8 || u8.byteLength === 0) return;
      const decoded = u8[0] === 0x03 ? decodeBinaryInputFrame(buf) : decodeBinaryPoseFrame(buf);
      if (decoded && this.onmsg) this.onmsg(peer.pid, decoded.msg);
    };
    ch.onmessage = (ev) => {
      if (peer.closed) return;
      const data = ev.data;
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        handleBin(data);
        return;
      }
      if (typeof Blob !== 'undefined' && data instanceof Blob && typeof data.arrayBuffer === 'function') {
        data.arrayBuffer().then((buf) => handleBin(buf)).catch(() => { /* ignore */ });
        return;
      }
      if (typeof data !== 'string') return;
      let m;
      try { m = JSON.parse(data); } catch (e) { return; }
      if (this.onmsg) this.onmsg(peer.pid, m);
    };
  }

  _probePeerTransport(peer) {
    if (!peer.pc || typeof peer.pc.getStats !== 'function') return;
    peer.pc.getStats().then((stats) => {
      if (peer.closed || !peer.pc) return;
      let chosenPair = null;
      const cands = new Map();
      stats.forEach((rep) => {
        if (rep.type === 'local-candidate' || rep.type === 'remote-candidate') cands.set(rep.id, rep);
        else if (rep.type === 'candidate-pair' && (rep.nominated || rep.state === 'succeeded')) {
          if (!chosenPair || rep.nominated) chosenPair = rep;
        }
      });
      if (chosenPair) {
        if (typeof chosenPair.currentRoundTripTime === 'number' && chosenPair.currentRoundTripTime > 0 && chosenPair.currentRoundTripTime < 5) {
          peer.rtcRttMs = Math.max(1, Math.round(chosenPair.currentRoundTripTime * 1000));
          peer.rtcRttAt = performance.now();
        }
        const lc = cands.get(chosenPair.localCandidateId);
        const rc = cands.get(chosenPair.remoteCandidateId);
        const isRelay = (lc && lc.candidateType === 'relay') || (rc && rc.candidateType === 'relay');
        const nextTransport = isRelay ? 'turn' : 'p2p';
        if (peer.transport !== nextTransport) {
          _arenaLog('info', 'webrtc p2p connected', { meta: { room: this.roomCode, peerPid: peer.pid, transport: nextTransport } });
          peer.transport = nextTransport;
          this._notifyTransport();
        }
      }
    }).catch(() => { /* ignore */ });
  }

  dropPeer(pid) {
    const peer = this.peers.get(pid);
    if (!peer) return;
    peer.closed = true;
    this.peers.delete(pid);
    if (peer.discTimer) { clearTimeout(peer.discTimer); peer.discTimer = null; }
    if (peer.retryTimer) { clearTimeout(peer.retryTimer); peer.retryTimer = null; }
    this._closePeerSockets(peer);
    this._notifyTransport();
    this._checkGhostClose();
  }

  resetPeers() {
    this._stopRtcStatsTimer();
    this._p2pRetryCount.clear();
    for (const pid of Array.from(this.peers.keys())) {
      const peer = this.peers.get(pid);
      if (!peer) continue;
      peer.closed = true;
      this.peers.delete(pid);
      if (peer.discTimer) { clearTimeout(peer.discTimer); peer.discTimer = null; }
      if (peer.retryTimer) { clearTimeout(peer.retryTimer); peer.retryTimer = null; }
      this._closePeerSockets(peer);
    }
    this.transport = 'ws';
    this._syncP2pSet(false);
    if (this.ontransport) this.ontransport();
  }

  // ---------------- 统一发送接口（自动选路：P2P 优先，WS 兜底） ----------------
  // 加入者 → 房主（可靠）
  sendPref(patch) {
    if (this.isSpectator || !patch || typeof patch !== 'object') return false;
    const msg = Object.assign({ t: 'pref' }, patch);
    this.conn.send(msg);
    return true;
  }

  // C06 (#16): 同步客户端当前半场/阵营临时装配（军牌、MVP音乐盒、手套）给房主，绝不修改持久 Settings.data
  syncLocalLoadout(actor, force) {
    if (this.isSpectator || !this.conn || typeof this.conn.send !== 'function') return false;
    const P = actor || (this.g && this.g.player);
    if (!P) return false;
    const team = P.team === 'T' ? 'T' : 'CT';
    const dogtagStyle = (typeof P.dogtagStyle === 'string' && P.dogtagStyle)
      ? P.dogtagStyle
      : ((typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedDogtagStyle)
        ? window.AchievementsV9.getEquippedDogtagStyle()
        : ((typeof Settings !== 'undefined' && Settings.data && Settings.data.dogtagStyle) || 'tactical_steel'));
    const mvpMusicKit = (typeof P.mvpMusicKit === 'string' && P.mvpMusicKit)
      ? P.mvpMusicKit
      : ((typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedMvpMusicKit)
        ? window.AchievementsV9.getEquippedMvpMusicKit()
        : ((typeof Settings !== 'undefined' && Settings.data && Settings.data.mvpMusicKit) || 'default_sandstorm'));
    const gloveId = (typeof P.gloveId === 'string' && P.gloveId)
      ? P.gloveId
      : ((typeof Settings !== 'undefined' && Settings.data && typeof Settings.data.gloves === 'string') ? Settings.data.gloves : '');
    const key = `${this.matchGen || 0}|${team}|${dogtagStyle}|${mvpMusicKit}|${gloveId}`;
    if (!force && this._lastLoadoutSyncKey === key) return false;
    this._lastLoadoutSyncKey = key;
    this.conn.send({
      t: 'loadout_sync',
      ...(this.matchGen ? { mg: this.matchGen } : {}),
      team,
      dogtagStyle,
      mvpMusicKit,
      ...(gloveId ? { gloveId } : {}),
    });
    return true;
  }

  send(obj) {
    const json = JSON.stringify(obj);
    const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
    if (p && !p.closed && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 65536) {
      try { p.rel.send(json); return; } catch (e) { /* fallback to WS */ }
    }
    if (this.ok) this.ws.send(json);
  }

  // 加入者 → 房主（低延迟不可靠 UDP 优先，用于高频输入 & Ping；64Hz 输入无切枪字段时直发 0x03 二进制帧）
  sendFast(obj) {
    const isInput = !!(obj && obj.t === 'in');
    const bin = (isInput && !obj.sr && !obj.psr && !obj.psr2)
      ? encodeBinaryInputFrame(obj, this.id || 0)
      : null;
    const payload = bin || JSON.stringify(obj);
    const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
    if (p && !p.closed && p.fastOpen && p.fast && p.fast.readyState === 'open') {
      if (p.fast.bufferedAmount < 24576) {
        try { p.fast.send(payload); return; } catch (e) { /* drop or fallback */ }
      }
      // 高频不可靠输入在 fast 通道拥塞时直接丢弃（靠 3 包边缘冗余恢复），绝不塞入 rel 有序通道阻塞开枪/击杀事件
      if (isInput) return;
    }
    if (!isInput && p && !p.closed && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 32768) {
      try { p.rel.send(payload); return; } catch (e) { /* fallback */ }
    }
    if (this.ok) {
      try { this.ws.send(payload); return; } catch (e) {
        if (bin) {
          try { this.ws.send(JSON.stringify(obj)); } catch (_) { /* ignore */ }
        }
      }
    }
  }

  // 房主 → 某人 / '*'（可靠通道；lobby/start/end/score 必须走 WS 以便 DO 同步公开大厅状态）
  sendTo(to, obj, forceWs) {
    const json = JSON.stringify(obj);
    if (forceWs) {
      this.wsSendRaw(to, json);
      return;
    }
    if (to === '*') {
      this._broadcastSmart(json, false, null, null, null);
      return;
    }
    const p = this.peers.get(Number(to));
    if (p && !p.closed && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 65536) {
      try { p.rel.send(json); return; } catch (e) { /* fallback */ }
    }
    this.wsSendRaw(to, json);
  }

  // 房主 → 某人（高频不可靠通道，如 po 回包）
  sendToFast(to, obj) {
    const json = JSON.stringify(obj);
    const p = this.peers.get(Number(to));
    if (p && !p.closed && p.fastOpen && p.fast && p.fast.readyState === 'open' && p.fast.bufferedAmount < 32768) {
      try { p.fast.send(json); return; } catch (e) { /* fallback */ }
    }
    if (p && !p.closed && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 32768) {
      try { p.rel.send(json); return; } catch (e) { /* fallback */ }
    }
    this.wsSendRaw(to, json);
  }

  // 房主 → 指定单人（用于 M05 捉迷藏按观察者权限脱敏后的独立 0x01 二进制位姿快照）
  sendPoseUnicast(pid, packet, preferP2p) {
    const numPid = Number(pid);
    if (!Number.isInteger(numPid) || numPid <= 0 || !packet) return;
    if (preferP2p && this.isPeerP2P(numPid)) {
      const p = this.peers.get(numPid);
      if (p && !p.closed && p.fast && p.fast.readyState === 'open' && p.fast.bufferedAmount < 65536) {
        const bin = encodeBinaryPoseFrame(this.id || 0, packet, 0x01);
        try { p.fast.send(bin || JSON.stringify(packet)); return; } catch (e) { /* fallback to WS */ }
      }
    }
    if (this.ok) {
      const binU = encodeBinaryPoseFrame(numPid, packet, 0x01);
      if (binU) this.ws.send(binU);
      else this.wsSendRaw(numPid, JSON.stringify(packet));
    }
  }

  // 房主向远端玩家+观战列表智能广播：
  //   · P2P-open 玩家走 WebRTC DataChannel（高频 pose 直发 0x01 二进制帧，跳过 JSON.stringify）
  //   · 其余 WS 兜底玩家 + 全部观战者通过 1 帧 `~|<json>` 或 `0x02` 二进制帧交由 DO 精准扇出
  broadcastGame(json, unreliable, targetPids, binaryPoseObj, opts) {
    this._broadcastSmart(json, unreliable, targetPids, binaryPoseObj, opts);
  }

  _broadcastSmart(json, unreliable, targetPids, binaryPoseObj, opts) {
    const hasSpecs = !!(opts && opts.hasSpecs);
    const p2pOnly = !!(opts && opts.p2pOnly);
    const wsOnly = !!(opts && opts.wsOnly);
    const getJson = () => {
      if (json == null && binaryPoseObj) json = JSON.stringify(binaryPoseObj);
      return json;
    };

    // 纯 WS+观战帧（32Hz 独立快照通道）：1 帧 0x02 二进制（超限时自动回落 ~| JSON）
    if (wsOnly) {
      if (!this.ok) return;
      const bin02 = binaryPoseObj ? encodeBinaryPoseFrame(0xffff, binaryPoseObj, 0x02) : null;
      if (bin02) this.ws.send(bin02);
      else this.wsSendRaw('~', getJson());
      return;
    }

    // 纯 P2P 帧（42.7Hz 独立快照通道）：在 WebRTC fast 通道直发 0x01 二进制帧，零 JSON 序列化开销
    if (p2pOnly) {
      const pids = Array.isArray(targetPids) ? targetPids : Array.from(this.peers.keys());
      if (!pids.length) return;
      const p2pBin = (unreliable && binaryPoseObj) ? encodeBinaryPoseFrame(this.id || 0, binaryPoseObj, 0x01) : null;
      for (const pid of pids) {
        if (!this.isPeerP2P(pid)) continue;
        const p = this.peers.get(pid);
        const ch = unreliable ? p.fast : p.rel;
        if (!ch || ch.readyState !== 'open' || ch.bufferedAmount >= 65536) continue;
        try {
          ch.send(p2pBin || getJson());
        } catch (e) { /* unreliable pose frame drop safe */ }
      }
      return;
    }

    // 混合广播（可靠事件/状态/名单，或未拆分频次的快照）：
    // targetPids === null 时必须同时向 DO 发送 1 帧 ~|/0x02，避免曾 dropPeer 移出 peers 的 WS 玩家与观战者漏收
    const pids = Array.isArray(targetPids) ? targetPids : Array.from(this.peers.keys());
    const p2pBin = (unreliable && binaryPoseObj) ? encodeBinaryPoseFrame(this.id || 0, binaryPoseObj, 0x01) : null;
    let needsWsBroadcast = hasSpecs || !Array.isArray(targetPids);
    const p2pBackpressure = [];

    for (const pid of pids) {
      if (this.isPeerP2P(pid)) {
        const p = this.peers.get(pid);
        const ch = unreliable ? p.fast : p.rel;
        let ok = false;
        if (ch && ch.readyState === 'open' && ch.bufferedAmount < 65536) {
          try {
            ch.send(p2pBin || getJson());
            ok = true;
          } catch (e) {
            ok = false;
          }
        }
        if (!ok) p2pBackpressure.push(pid);
      } else {
        needsWsBroadcast = true;
      }
    }

    if (needsWsBroadcast && this.ok) {
      const bin02 = (unreliable && binaryPoseObj) ? encodeBinaryPoseFrame(0xffff, binaryPoseObj, 0x02) : null;
      if (bin02) this.ws.send(bin02);
      else this.wsSendRaw('~', getJson());
    }

    // 极少数 P2P 缓冲满/异常时的单播兜底（~| 会跳过 p2pPids，因此仅对背压节点单播补发）
    if (p2pBackpressure.length && this.ok) {
      for (const pid of p2pBackpressure) {
        const binU = (unreliable && binaryPoseObj) ? encodeBinaryPoseFrame(pid, binaryPoseObj, 0x01) : null;
        if (binU) this.ws.send(binU);
        else this.wsSendRaw(pid, getJson());
      }
    }
  }

  // 兼容旧接口
  sendRaw(to, json) { this.wsSendRaw(to, json); }

  close() {
    this._intentionalClose = true;
    this._wsDead = true;
    this._stopPing();
    if (this._reconnTimer) { clearTimeout(this._reconnTimer); this._reconnTimer = null; }
    this.onclose = null;
    this.onmsg = null;
    this.ontransport = null;
    this.onstatus = null;
    this.isPeerActive = null;
    this.resetPeers();
    if (this.ws) {
      try { this.ws.close(); } catch (e) { /* ignore */ }
      this.ws = null;
    }
  }
}

// ======================================================================
//  房主端：权威模拟 + 动静分离压缩快照 + 独立可靠事件流 + RTT 自适应全姿态延迟补偿
// ======================================================================
const NET_RADIO_IDS = new Set(['follow', 'hold', 'retake', 'goA', 'goB', 'backup', 'drop', 'drop_gun']);

class NetHost {
  constructor(conn, opts) {
    this.conn = conn; this.host = true; this.client = false;
    this.matchGen = (opts && Number.isSafeInteger(opts.matchGen) && opts.matchGen > 0) ? opts.matchGen : 0;
    this.g = null; this.evq = []; this.n = 0;
    this.p2pSnapSeq = (conn && Number.isSafeInteger(conn._p2pSnapSeq) && conn._p2pSnapSeq > 0) ? conn._p2pSnapSeq : 0;
    this.wsSnapSeq = (conn && Number.isSafeInteger(conn._wsSnapSeq) && conn._wsSnapSeq > 0) ? conn._wsSnapSeq : 0;
    this.snapSeq = Math.max(this.p2pSnapSeq, this.wsSnapSeq);
    this._lastPhase = '';
    this._lastScoreCT = -1; this._lastScoreT = -1;
    this._lastStateHash = ''; this._stateForceTick = 0;
    this._lastStateHashByPid = new Map();
    this._envEvSeq = 0;
    this._lastMByPid = new Map();
    this.rtt = 0; this.jitterMs = 0; this.lossPct = 0;
    this._lastRxAt = 0;
  }
  attach(g) {
    this.g = g;
    if (this.conn) {
      if (Number.isSafeInteger(this.conn._p2pSnapSeq) && this.conn._p2pSnapSeq > this.p2pSnapSeq) this.p2pSnapSeq = this.conn._p2pSnapSeq;
      if (Number.isSafeInteger(this.conn._wsSnapSeq) && this.conn._wsSnapSeq > this.wsSnapSeq) this.wsSnapSeq = this.conn._wsSnapSeq;
    }
    this.snapSeq = Math.max(this.p2pSnapSeq, this.wsSnapSeq);
    this._lastPhase = '';
    this._lastScoreCT = -1;
    this._lastScoreT = -1;
    this._lastStateHash = '';
    this._stateForceTick = 0;
    if (this._lastStateHashByPid) this._lastStateHashByPid.clear();
    else this._lastStateHashByPid = new Map();
    this._envEvSeq = 0;
    this._lastMByPid.clear();
    this.lossPct = 0;
    this._lastRxAt = 0;
    if (g && g.player) {
      g.player.pid = this.conn ? (Number(this.conn.id) || 0) : 0;
      g.player.ping = 0;
      g.player.lossPct = 0;
      g.player.transport = this.transport;
    }
  }
  detach() {
    this.g = null;
    if (this._replayChunkReassembler && typeof this._replayChunkReassembler.reset === 'function') {
      this._replayChunkReassembler.reset();
    }
    if (this._seenAchV9Keys) this._seenAchV9Keys.clear();
    this._reactiveResetRound = -1;
    this._reactiveRound = -1;
  }
  remotes() { return this.g ? this.g.actors.filter((a) => a.remote) : []; }
  byPid(pid) { return this.g && this.g.actors.find((a) => a.remote && a.pid === pid); }
  hasSpectators() { return typeof Lobby !== 'undefined' && Array.isArray(Lobby.spectators) && Lobby.spectators.length > 0; }
  specPids() {
    if (typeof Lobby === 'undefined' || !Array.isArray(Lobby.spectators)) return [];
    const out = [];
    for (const s of Lobby.spectators) {
      const pid = Number(s && s.pid);
      if (Number.isInteger(pid) && pid > 0 && !out.includes(pid)) out.push(pid);
    }
    return out;
  }
  _isPropHunt() {
    return !!(this.g && this.g.mode && this.g.mode.id === 'prophunt');
  }
  _propHuntViewerRoleFor(viewerActor, isSpec) {
    if (isSpec || !viewerActor) return 'spec';
    if (viewerActor.isProp || viewerActor.team === 'T') return 'hider';
    return 'hunter';
  }
  _canViewerSeeActorInPropHunt(viewerActor, isSpec, targetActor) {
    if (!this._isPropHunt() || !targetActor) return true;
    const targetIsHider = !!(targetActor.isProp || targetActor.team === 'T');
    if (!targetIsHider) return true;
    const md = this.g && this.g.mode;
    const viewer = isSpec ? { isSpectator: true, role: 'spec' } : viewerActor;
    if (md && typeof md.isHiderVisibleTo === 'function') {
      return !!md.isHiderVisibleTo(viewer, targetActor, this.g && this.g.world);
    }
    if (md && (md.phase === 'post' || md.phase === 'over')) return true;
    if (!targetActor.alive) return true;
    if (isSpec || !viewerActor) return false;
    if (viewerActor === targetActor || viewerActor.isProp || viewerActor.team === 'T') return true;
    if (md && md.phase === 'hide') return false;
    const world = this.g && this.g.world;
    if (!world || typeof world.clear !== 'function' || !viewerActor.pos || !targetActor.pos) return false;
    const eye = typeof viewerActor.eyePos === 'function'
      ? viewerActor.eyePos()
      : { x: viewerActor.pos.x, y: viewerActor.pos.y + 1.55, z: viewerActor.pos.z };
    const propH = (targetActor.propDims && Number.isFinite(targetActor.propDims.h)) ? Math.max(0.35, targetActor.propDims.h) : 0.9;
    return Boolean(
      world.clear(eye.x, eye.y, eye.z, targetActor.pos.x, targetActor.pos.y + propH * 0.5, targetActor.pos.z) ||
      world.clear(eye.x, eye.y, eye.z, targetActor.pos.x, targetActor.pos.y + propH * 0.85, targetActor.pos.z)
    );
  }
  _canViewerHearPropHuntEvent(viewerActor, isSpec, targetActor, posArr, maxDist) {
    if (!this._isPropHunt()) return true;
    const md = this.g && this.g.mode;
    if (md && (md.phase === 'post' || md.phase === 'over')) return true;
    if (targetActor && !targetActor.alive) return true;
    const viewerRole = this._propHuntViewerRoleFor(viewerActor, isSpec);
    if (viewerRole === 'hider') return true;
    // 观战席绝对禁止接收任何伪装躲藏者的提示与空间定位音
    if (viewerRole === 'spec' || isSpec || !viewerActor) return false;
    // 躲藏准备阶段：猎手绝对禁止接收任何伪装躲藏者的提示与定位音
    if (md && md.phase === 'hide') return false;
    const pos = Array.isArray(posArr) && posArr.length >= 3
      ? { x: Number(posArr[0]), y: Number(posArr[1]), z: Number(posArr[2]) }
      : (targetActor && targetActor.pos ? targetActor.pos : null);
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return false;
    if (!viewerActor.pos) return false;
    const limit = (Number.isFinite(Number(maxDist)) && Number(maxDist) > 0) ? Number(maxDist) : 34;
    const dist = Math.hypot(viewerActor.pos.x - pos.x, viewerActor.pos.y - pos.y, viewerActor.pos.z - pos.z);
    if (dist > limit) return false;
    if (targetActor) {
      return this._canViewerSeeActorInPropHunt(viewerActor, false, targetActor);
    }
    const world = this.g && this.g.world;
    if (!world || typeof world.clear !== 'function') return false;
    const eye = typeof viewerActor.eyePos === 'function'
      ? viewerActor.eyePos()
      : { x: viewerActor.pos.x, y: viewerActor.pos.y + 1.55, z: viewerActor.pos.z };
    return Boolean(
      world.clear(eye.x, eye.y, eye.z, pos.x, pos.y + 0.5, pos.z) ||
      world.clear(eye.x, eye.y, eye.z, pos.x, pos.y + 0.85, pos.z)
    );
  }
  _filterEventsForPropHuntViewer(events, viewerActor, isSpec) {
    if (!Array.isArray(events) || !events.length) return [];
    const viewerRole = this._propHuntViewerRoleFor(viewerActor, isSpec);
    if (viewerRole === 'hider') return events;
    const actors = (this.g && this.g.actors) || [];
    const byActorId = (id) => (id != null ? actors.find((x) => x && x.id === id) || null : null);
    const out = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.t === 'prophunt_disguise') {
        const target = byActorId(ev.id);
        if (!target || !this._canViewerSeeActorInPropHunt(viewerActor, isSpec, target)) continue;
        out.push(ev);
        continue;
      }
      if (ev.t === 'prophunt_hint') {
        const srcId = ev.srcId != null ? ev.srcId : ev.id;
        const target = byActorId(srcId);
        const maxDist = ev.maxDist != null ? ev.maxDist : 34;
        if (!this._canViewerHearPropHuntEvent(viewerActor, isSpec, target, ev.p, maxDist)) continue;
        const { id: _redactedId, srcId: _redactedSrcId, ...rest } = ev;
        out.push(rest);
        continue;
      }
      if (ev.t === 'snd') {
        const srcId = ev.srcId != null ? ev.srcId : (ev.s != null ? ev.s : ev.a);
        const src = byActorId(srcId);
        const isPropHint = !!(ev.propHint || (ev.o && ev.o.propHint));
        const isHiderSrc = isPropHint || !!(src && (src.isProp || src.team === 'T'));
        // 防御性兜底：捉迷藏模式下未标来源的 ping 空间音同样按躲藏提示音严格过滤
        const isUntaggedPropPing = !isHiderSrc && srcId == null && ev.n === 'ping';
        if (isHiderSrc || isUntaggedPropPing) {
          const maxDist = (ev.o && ev.o.maxDist != null) ? ev.o.maxDist : (ev.maxDist != null ? ev.maxDist : 34);
          if (!this._canViewerHearPropHuntEvent(viewerActor, isSpec, src, ev.p, maxDist)) continue;
          // 仅允许有效范围内未遮挡的猎手接收，且脱敏来源 actor id 防止泄露实体编号
          const clean = Object.assign({}, ev);
          delete clean.s;
          delete clean.srcId;
          delete clean.propHint;
          if (clean.o && typeof clean.o === 'object' && ('propHint' in clean.o || 'srcId' in clean.o)) {
            clean.o = Object.assign({}, clean.o);
            delete clean.o.propHint;
            delete clean.o.srcId;
          }
          out.push(clean);
          continue;
        }
      }
      out.push(ev);
    }
    return out;
  }
  _sendPoseToPeer(pid, packet, preferP2p) {
    if (!this.conn || !pid || !packet) return;
    if (typeof this.conn.sendPoseUnicast === 'function') {
      this.conn.sendPoseUnicast(pid, packet, preferP2p);
    } else if (typeof this.conn.sendToFast === 'function') {
      this.conn.sendToFast(pid, packet);
    } else if (typeof this.conn.sendTo === 'function') {
      this.conn.sendTo(pid, packet, !preferP2p);
    }
  }
  forceStateSync() {
    this._lastStateHash = '';
    this._stateForceTick = 0;
    if (this._lastStateHashByPid) this._lastStateHashByPid.clear();
  }
  p2pCounts() {
    return (this.conn && typeof this.conn.p2pCounts === 'function')
      ? this.conn.p2pCounts()
      : { total: 0, direct: 0, turn: 0 };
  }
  get transport() {
    const c = this.p2pCounts();
    if (c.direct > 0) return 'p2p';
    if (c.turn > 0) return 'turn';
    return 'ws';
  }
  // 只读实时网络诊断状态（供 E07 问题反馈上报读取真实房主联机指标，零副作用）
  getDebugState() {
    const conn = this.conn || null;
    const rem = this.remotes();
    const specCnt = (typeof Lobby !== 'undefined' && Array.isArray(Lobby.spectators)) ? Lobby.spectators.length : 0;
    const p2p = this.p2pCounts();
    let avgRtt = null;
    let rttSum = 0;
    let rttCnt = 0;
    for (let i = 0; i < rem.length; i++) {
      if (rem[i] && Number.isFinite(rem[i].ping)) {
        rttSum += rem[i].ping;
        rttCnt++;
      }
    }
    if (rttCnt > 0) avgRtt = Math.round(rttSum / rttCnt);
    else if (Number.isFinite(this.rtt)) avgRtt = Math.round(this.rtt);
    const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const lastRxAgeMs = this._lastRxAt > 0 ? Math.max(0, Math.round(nowMs - this._lastRxAt)) : null;
    return {
      connected: !!(conn && conn.ok),
      isHost: true,
      isSpectator: false,
      transport: this.transport,
      rtt: avgRtt,
      jitter: Number.isFinite(this.jitterMs) ? Math.round(this.jitterMs) : 0,
      loss: Number.isFinite(this.lossPct) ? Math.round(this.lossPct * 10) / 10 : 0,
      snapSeq: Number.isSafeInteger(this.snapSeq) ? this.snapSeq : 0,
      peerCount: rem.length,
      spectatorCount: specCnt,
      p2pDirect: p2p.direct || 0,
      p2pTurn: p2p.turn || 0,
      lastRxAgeMs,
    };
  }

  emit(ev) {
    if (!this.g || !ev) return;
    ev.ht = r3(this.g.time);
    const curRound = (this.g.mode && Number.isSafeInteger(this.g.mode.round) && this.g.mode.round >= 0) ? this.g.mode.round : 0;
    if (ev.t === 'brk' || ev.t === 'clr') {
      ev.round = curRound;
      ev.rd = curRound;
    }
    if ((ev.t === 'drop' || ev.t === 'undrop') && ev.round == null) {
      ev.round = curRound;
      ev.rd = curRound;
    }
    if (ev.t === 'door' || ev.t === 'props' || ev.t === 'fire' || ev.t === 'ext' || ev.t === 'smoke_disrupt') {
      const rd = Number.isSafeInteger(ev.round) ? ev.round : (Number.isSafeInteger(ev.rd) ? ev.rd : curRound);
      ev.round = rd;
      ev.rd = rd;
      if (this.matchGen > 0 && ev.mg == null) ev.mg = this.matchGen;
      if (ev.eid == null) {
        this._envEvSeq = (this._envEvSeq || 0) + 1;
        ev.eid = this._envEvSeq;
      }
    }
    if (ev.t === 'clr' && Number.isSafeInteger(this.g._dropVer)) ev.dropVer = this.g._dropVer;
    this.evq.push(ev);
    // 同步关键可破坏物（含裂纹 st=1 与碎裂 st=2） / 回合重置 / 生化状态帧经 WS 上报 DO，保证全员 P2P 或重连时 DO SQLite/welcome 权威一致
    if (!this.conn) return;
    if (ev.t === 'brk' && typeof ev.id === 'string' && ev.id) {
      const rawSt = ev.st !== undefined ? ev.st : ev.stage;
      const stage = Number.isInteger(rawSt) ? rawSt : undefined;
      if (stage != null && stage < 2) {
        this.conn.sendTo('*', { t: 'breakable_hit', id: ev.id, round: ev.round, st: stage, broken: false, p: ev.p, n: ev.n }, true);
      } else {
        this.conn.sendTo('*', { t: 'breakable_break', id: ev.id, round: ev.round, p: ev.p, n: ev.n, ...(stage != null ? { st: stage } : {}) }, true);
      }
    } else if (ev.t === 'clr') {
      this.conn.sendTo('*', { t: 'round_start', round: ev.round, ...(ev.dropVer != null ? { dropVer: ev.dropVer } : {}) }, true);
    } else if (ev.t === 'zombie_infect') {
      const a = this.g.actors.find((x) => x.id === ev.v);
      const pid = a ? (a.remote ? a.pid : (a.isPlayer ? this.conn.id : a.id)) : ev.v;
      this.conn.sendTo('*', { t: 'zombie_infect', pid, actorId: ev.v }, true);
    } else if (ev.t === 'zombie_hero') {
      const a = this.g.actors.find((x) => x.id === ev.a);
      const pid = a ? (a.remote ? a.pid : (a.isPlayer ? this.conn.id : a.id)) : ev.a;
      this.conn.sendTo('*', { t: 'zombie_hero', pid, actorId: ev.a }, true);
    } else if (ev.t === 'zombie_supply') {
      if (ev.active && Array.isArray(ev.p) && ev.p.length >= 3) {
        this.conn.sendTo('*', {
          t: 'zombie_supply',
          active: true,
          id: 'supply_1',
          x: Number(ev.p[0]) || 0,
          y: Number(ev.p[1]) || 0,
          z: Number(ev.p[2]) || 0,
        }, true);
      } else {
        this.conn.sendTo('*', { t: 'zombie_supply', active: false, pickedUp: true }, true);
      }
    }
  }
  tell(a, msg) {
    if (!a || !a.remote || !msg || typeof msg !== 'object') return;
    const out = (this.matchGen > 0 && msg.mg == null)
      ? Object.assign({}, msg, { mg: this.matchGen })
      : msg;
    this.conn.sendTo(a.pid, out);
  }

  sendSyncTo(pid, forceWs) {
    const g = this.g;
    if (!g || !this.conn || !pid) return;
    const mg = this.matchGen ? { mg: this.matchGen } : null;
    const targetActor = this.byPid(pid);
    const isSpec = !targetActor;
    const isPropHunt = this._isPropHunt();
    this.conn.sendTo(pid, Object.assign({ t: 'ro', list: this.roster() }, mg), forceWs);
    const stRows = isPropHunt
      ? g.actors.map((a) => this.encodeState(a, { redactProp: !this._canViewerSeeActorInPropHunt(targetActor, isSpec, a) }))
      : g.actors.map((a) => this.encodeState(a));
    this.conn.sendTo(pid, Object.assign({ t: 'st', ht: g.time, S: stRows }, mg), forceWs);
    if (typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility) {
      this.conn.sendTo(pid, Object.assign({ t: 'util_sync', payload: window.RoundReplay.Utility.exportSyncPayload() }, mg), forceWs);
    }
    this.sendReplaySyncTo(pid, { mode: 'reconnect', forceWs });
    if (g.matchSummary) {
      const pubSummary = this._sanitizePublicMatchSummary(g.matchSummary);
      this.conn.sendTo(pid, Object.assign({ t: 'match_summary', summary: pubSummary }, mg), forceWs);
    }
    if (typeof g.worldSnapshot === 'function') {
      const snap = g.worldSnapshot(targetActor ? targetActor.team : null);
      if (snap) {
        if (isPropHunt && snap.modeSnap && (isSpec || (targetActor && targetActor.team !== 'T'))) {
          const safeSnap = Object.assign({}, snap);
          const safeMode = g.mode && typeof g.mode.getSnapshot === 'function'
            ? g.mode.getSnapshot(isSpec ? 'spec' : 'hunter')
            : Object.assign({}, snap.modeSnap, { hidersRedacted: true });
          delete safeMode.hiders;
          safeSnap.modeSnap = safeMode;
          this.conn.sendTo(pid, Object.assign({ t: 'worldInit', snap: safeSnap }, mg), forceWs);
        } else {
          this.conn.sendTo(pid, Object.assign({ t: 'worldInit', snap }, mg), forceWs);
        }
      }
    }
  }

  broadcastUtilityStats(payload) {
    if (!this.conn || !payload) return;
    const mg = this.matchGen ? { mg: this.matchGen } : null;
    this.conn.sendTo('*', Object.assign({ t: 'util_sync', payload }, mg), true);
  }

  _sanitizePublicMatchSummary(summary) {
    if (!summary || typeof summary !== 'object') return summary;
    if (this.g && typeof this.g.getPublicMatchSummary === 'function') {
      return this.g.getPublicMatchSummary(summary);
    }
    const clean = Object.assign({}, summary);
    delete clean.xpGain;
    delete clean.levelBefore;
    delete clean.levelAfter;
    delete clean.unlocks;
    delete clean.isSpectator;
    delete clean._personalComputed;
    if (clean.teams && typeof clean.teams === 'object') {
      const stripRow = (r) => {
        if (!r || typeof r !== 'object') return r;
        const c = Object.assign({}, r);
        delete c.isPlayer;
        return c;
      };
      clean.teams = {
        CT: Array.isArray(clean.teams.CT) ? clean.teams.CT.map(stripRow) : [],
        T: Array.isArray(clean.teams.T) ? clean.teams.T.map(stripRow) : [],
      };
    }
    if (clean.mvp && typeof clean.mvp === 'object') {
      const m = Object.assign({}, clean.mvp);
      delete m.isPlayer;
      clean.mvp = m;
    }
    return clean;
  }

  _allConnectedViewerPids() {
    const pids = new Set();
    for (const a of this.remotes()) {
      if (a && a.pid) pids.add(a.pid);
    }
    if (typeof Lobby !== 'undefined' && Array.isArray(Lobby.spectators)) {
      for (const sp of Lobby.spectators) {
        if (sp && sp.id) pids.add(sp.id);
      }
    }
    if (this.conn && this.conn.peers && typeof this.conn.peers.keys === 'function') {
      for (const pid of this.conn.peers.keys()) {
        if (pid) pids.add(pid);
      }
    }
    return Array.from(pids);
  }

  sendReplaySyncTo(pid, opts) {
    const g = this.g;
    if (!g || !this.conn || !pid) return false;
    if (typeof window === 'undefined' || !window.RoundReplay || typeof window.RoundReplay.exportHistorySyncForViewer !== 'function') {
      return false;
    }
    const o = opts || {};
    const targetActor = this.byPid(pid);
    const isSpec = !targetActor;
    const matchOver = o.matchOver !== undefined ? Boolean(o.matchOver) : Boolean(g.over || (window.RoundReplay.isMatchOver && window.RoundReplay.isMatchOver()));
    const viewerOpts = {
      viewerId: targetActor ? targetActor.id : '',
      viewerTeam: targetActor ? targetActor.team : '',
      isSpectator: isSpec,
      matchOver,
    };
    const mg = this.matchGen ? { mg: this.matchGen } : null;
    let payload = null;
    if (o.roundKey || o.round != null) {
      const roundRec = typeof window.RoundReplay.exportRoundSyncForViewer === 'function'
        ? window.RoundReplay.exportRoundSyncForViewer(o.roundKey ? o.roundKey : { matchGen: o.matchGen || this.matchGen || 1, half: o.half || 1, round: o.round }, viewerOpts)
        : null;
      if (!roundRec) return false;
      payload = {
        matchId: g.matchId || '',
        matchGen: this.matchGen || g.matchGen || 1,
        mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust',
        modeId: (g.mode && g.mode.id) || (g.opts && g.opts.mode) || 'comp',
        matchOver,
        rounds: [roundRec],
      };
    } else {
      payload = window.RoundReplay.exportHistorySyncForViewer(viewerOpts);
    }
    if (!payload) return false;
    const mode = o.mode || 'sync';
    const singleMsg = Object.assign({ t: 'replay_sync', mode, payload }, mg);
    const reqMaxBytes = Number(o.maxUtf8Bytes);
    const maxUtf8Bytes = Math.max(256, Math.min(65535, Number.isFinite(reqMaxBytes) && reqMaxBytes > 0 ? Math.floor(reqMaxBytes) : 48000));
    const wrapperPrefix = typeof o.wrapperPrefix === 'string' ? o.wrapperPrefix : '999|';
    const wireStr = wrapperPrefix + JSON.stringify(singleMsg);
    const wireBytes = typeof window.RoundReplay.utf8ByteLength === 'function'
      ? window.RoundReplay.utf8ByteLength(wireStr)
      : (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(wireStr).length : wireStr.length * 3);
    if ((o.chunked === true || wireBytes > maxUtf8Bytes) && typeof window.RoundReplay.buildChunkedSyncFrames === 'function') {
      const frames = window.RoundReplay.buildChunkedSyncFrames(payload, {
        maxUtf8Bytes,
        mode,
        mg: this.matchGen || null,
        wrapperPrefix,
        ...(o.syncId ? { syncId: o.syncId } : {}),
      });
      if (!frames || !frames.length) return false;
      const forceWs = o.forceWs !== false;
      for (let i = 0; i < frames.length; i++) {
        this.conn.sendTo(pid, frames[i], forceWs);
      }
      return true;
    }
    this.conn.sendTo(pid, singleMsg, o.forceWs !== false);
    return true;
  }

  broadcastRoundReplayEnd(roundOpts) {
    if (!this.conn) return;
    const pids = this._allConnectedViewerPids();
    for (let i = 0; i < pids.length; i++) {
      this.sendReplaySyncTo(pids[i], Object.assign({ mode: 'round_end', forceWs: true }, roundOpts || {}));
    }
  }

  broadcastMatchSummary(summary) {
    if (!this.conn || !summary) return;
    const mg = this.matchGen ? { mg: this.matchGen } : null;
    // R06 (#14): 严禁在公共广播中包含房主的个人 XP/段位/解锁，仅广播全场公共数据
    const publicSummary = this._sanitizePublicMatchSummary(summary);
    this.conn.sendTo('*', Object.assign({ t: 'match_summary', summary: publicSummary }, mg), true);
    // R01 (#12): 赛后向所有已连接客户端开放双方完整回合历史
    const pids = this._allConnectedViewerPids();
    for (let i = 0; i < pids.length; i++) {
      this.sendReplaySyncTo(pids[i], { mode: 'match_over', matchOver: true, forceWs: true });
    }
  }

  hostNetLabel() {
    const rem = this.remotes();
    const specCnt = (typeof Lobby !== 'undefined' && Array.isArray(Lobby.spectators)) ? Lobby.spectators.length : 0;
    if (!rem.length && !specCnt) return '';
    const specTxt = specCnt > 0 ? ` · 观战 ${specCnt}` : '';
    if (!rem.length) return `房主${specTxt}`;
    let p2p = 0;
    for (const a of rem) if (this.conn.isPeerP2P(a.pid)) p2p++;
    return `房主 · ${p2p === rem.length ? 'P2P ' : '混合 '}${p2p}/${rem.length}${specTxt}`;
  }

  // ---------------- 收到加入者/观战者的消息 ----------------
  onMessage(pid, m) {
    const g = this.g;
    if (!g || !m || typeof m !== 'object') return;
    this._lastRxAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    // pi / sync 必须在角色校验前放行，确保只读观战席也能测 RTT 并触发初始世界快照同步
    if (m.t === 'pi') {
      if (typeof m.c === 'number' && Number.isFinite(m.c)) {
        this.conn.sendToFast(pid, { t: 'po', c: m.c });
      }
      return;
    }
    if (m.t === 'sync') {
      if (this.matchGen > 0 && m.mg != null && m.mg !== this.matchGen) return;
      const syncActor = this.byPid(pid);
      if (syncActor) {
        // 新局或重连主动同步时清空输入序号水位，防止上一局在途高序号包毒化本局 _lastInSq 导致永久丢弃移动输入
        syncActor._lastInSq = null;
        if (Array.isArray(syncActor._inLossWin)) syncActor._inLossWin.length = 0;
        if (Array.isArray(syncActor.inq)) syncActor.inq.length = 0;
      }
      this.sendSyncTo(pid, !this.conn.isPeerP2P(pid));
      this.rosterDirty = true;
      this.forceStateSync();
      return;
    }
    if (m.t === 'p2p_retry') {
      if (this.conn && !this.conn.isPeerP2P(pid) && typeof this.conn.retryAllWsPeers === 'function') {
        this.conn.retryAllWsPeers([pid]);
      }
      return;
    }
    if (m.t === 'coop_cp') {
      if (typeof Parkour !== 'undefined' && typeof Parkour.onCoopCheckpoint === 'function') {
        Parkour.onCoopCheckpoint({
          pid: Number(m.pid) || pid,
          name: m.name || '',
          cpIndex: m.cpIndex,
          total: m.total,
          elapsedMs: m.elapsedMs,
        });
      }
      return;
    }

    const a = this.byPid(pid);
    if (!a || a.disconnected) return;

    if (m.t === 'in') {
      if (this.matchGen > 0 && m.mg != null && m.mg !== this.matchGen) return;
      if (
        !Array.isArray(m.c) || m.c.length < 2 ||
        !Array.isArray(m.p) || m.p.length < 3 ||
        !Array.isArray(m.v) || m.v.length < 3 ||
        !Number.isFinite(Number(m.c[0])) || !Number.isFinite(Number(m.c[1]))
      ) return;
      // 尚未建立本局输入水位前，若 spawnSeq 与当前角色不符（如上一局在途二进制输入帧），直接丢弃，绝不污染 _lastInSq
      if (a._lastInSq == null && m.ss != null && ((m.ss & 0xff) !== (a.spawnSeq & 0xff))) return;
      // UDP 乱序去重 + 3 包滚动边缘冗余恢复（连丢 2 个 UDP 包也不吞开枪/跳跃/切枪/换弹）+ 真实丢包率统计
      if (typeof m.sq === 'number' && Number.isFinite(m.sq)) {
        if (a._lastInSq != null && m.sq <= a._lastInSq) return;
        const gap = a._lastInSq != null ? m.sq - a._lastInSq : 1;
        if (a._lastInSq != null && gap > 0 && gap <= 50) {
          if (!Array.isArray(a._inLossWin)) a._inLossWin = [];
          a._inLossWin.push(gap - 1);
          if (a._inLossWin.length > 64) a._inLossWin.shift();
          let lostSum = 0;
          for (let i = 0; i < a._inLossWin.length; i++) lostSum += a._inLossWin[i];
          const total = a._inLossWin.length + lostSum;
          a.lossPct = total > 0 ? Math.round((lostSum / total) * 1000) / 10 : 0;
        }
        if (gap >= 2) {
          if (m.pe) m.e = (Number(m.e) || 0) | (Number(m.pe) || 0);
          if (!m.sr && typeof m.psr === 'string') m.sr = m.psr;
        }
        if (gap >= 3) {
          if (m.pe2) m.e = (Number(m.e) || 0) | (Number(m.pe2) || 0);
          if (!m.sr && typeof m.psr2 === 'string') m.sr = m.psr2;
        }
        a._lastInSq = m.sq;
      }
      a.transport = (this.conn && typeof this.conn.peerTransport === 'function') ? this.conn.peerTransport(a.pid) : 'ws';
      a.inq.push(m);
      const maxQ = (a.ping != null && a.ping > 110) ? 5 : 3;
      while (a.inq.length > maxQ) {
        const old = a.inq.shift(), nx = a.inq[0];
        nx.e = (Number(nx.e) || 0) | (Number(old.e) || 0);
        if (!nx.sr && old.sr) nx.sr = old.sr;
      }
      if (typeof m.rtt === 'number' && Number.isFinite(m.rtt)) a.ping = clamp(m.rtt, 0, 2000);
    } else if (m.t === 'timeout_req') {
      if (typeof g.requestTimeout === 'function') g.requestTimeout(a.team);
    } else if (m.t === 'buy') {
      const buyId = typeof m.id === 'string' ? m.id : '';
      if (buyId && (Object.prototype.hasOwnProperty.call(WEAPONS, buyId) || Object.prototype.hasOwnProperty.call(EQUIP, buyId))) {
        g.buy(a, buyId, false);
      }
    } else if (m.t === 'qbuy') {
      if (typeof g.quickBuy === 'function') g.quickBuy(a, false);
    } else if (m.t === 'rebuy') {
      if (typeof g.rebuyLast === 'function') g.rebuyLast(a, false);
    } else if (m.t === 'refund') {
      const refId = typeof m.id === 'string' ? m.id : '';
      if (refId && typeof g.refund === 'function') g.refund(refId, a);
    } else if (m.t === 'radio') {
      const cmdId = typeof m.cmd === 'string' ? m.cmd : '';
      if (NET_RADIO_IDS.has(cmdId) && typeof g.sendRadio === 'function') {
        g.sendRadio(cmdId, a);
      }
    } else if (m.t === 'fall') {
      const fallDmg = Number(m.d);
      if (Number.isFinite(fallDmg) && fallDmg > 0) {
        g.applyDamage(a, null, clamp(fallDmg, 0, 100), 'fall', null, null);
      }
    } else if (m.t === 'zact') {
      if (g.mode && g.mode.id === 'zombie') {
        if (m.act === 'rage' && typeof g.mode.triggerRage === 'function') g.mode.triggerRage(a);
        else if (m.act === 'hero' && typeof g.mode.transformHero === 'function') g.mode.transformHero(a);
      }
    } else if (m.t === 'kslot') {
      if (g.mode && g.mode.id === 'knife_arena' && typeof m.id === 'string' && typeof g.mode.selectMelee === 'function') {
        g.mode.selectMelee(a, m.id);
        this.forceStateSync();
      }
    } else if (m.t === 'door') {
      if (this.matchGen > 0 && m.mg != null && m.mg !== this.matchGen) return;
      const doorId = typeof m.id === 'string' ? m.id.trim().slice(0, 48) : '';
      if (!doorId || !a.alive || a.disconnected) return;
      if (typeof g.handleDoorInteractRequest === 'function') {
        g.handleDoorInteractRequest(a, doorId);
      } else if (typeof g.toggleDoor === 'function' && typeof g.findNearbyDoorForActor === 'function') {
        const usingBomb = !!(
          a.planting || a.defusing ||
          (typeof g.canDefuseAt === 'function' && g.canDefuseAt(a)) ||
          (typeof g.plantSiteAt === 'function' && g.plantSiteAt(a))
        );
        const hasPickup = !!(typeof g.hasAnyPickupDropNear === 'function' && g.hasAnyPickupDropNear(a));
        if (!usingBomb && !hasPickup) {
          const near = g.findNearbyDoorForActor(a);
          if (near && near.doorId === doorId) {
            g.toggleDoor(doorId, a);
          }
        }
      }
    } else if (m.t === 'pref') {
      if (typeof m.pickupEquipMode === 'string' && typeof g.updateRemotePickupPref === 'function') {
        g.updateRemotePickupPref(pid, m.pickupEquipMode);
        if (typeof Lobby !== 'undefined' && Array.isArray(Lobby.players)) {
          const lp = Lobby.players.find((x) => x && x.pid === pid);
          if (lp) lp.pickupEquipMode = typeof QolTactics !== 'undefined' ? QolTactics.normPickupMode(m.pickupEquipMode) : m.pickupEquipMode;
        }
      }
    } else if (
      m.t === 'ping' &&
      Array.isArray(m.o) && m.o.length === 3 &&
      Array.isArray(m.d) && m.d.length === 3 &&
      m.o.every((n) => Number.isFinite(Number(n))) &&
      m.d.every((n) => Number.isFinite(Number(n))) &&
      g.placePing
    ) {
      const prefDropId = Number.isSafeInteger(m.did) ? m.did : null;
      g.placePing(a, vn(m.o.map(Number), new THREE.Vector3()), vn(m.d.map(Number), new THREE.Vector3()), prefDropId);
    } else if (m.t === 'ph_act' && g.mode && g.mode.id === 'prophunt') {
      if (m.act === 'disguise' && typeof m.propId === 'string') g.prophuntDisguise(a, m.propId);
      else if (m.act === 'lock') g.prophuntToggleLock(a);
      this.forceStateSync();
    } else if (m.t === 'm_act' && g.mode) {
      if (m.act === 'switch' && typeof g.mode.activateSwitch === 'function') g.mode.activateSwitch(a);
      else if (m.act === 'loot' && typeof g.mode.tryPickupLoot === 'function') g.mode.tryPickupLoot(a, m.lootId);
      else if (m.act === 'extract' && typeof g.mode.tryExtract === 'function') g.mode.tryExtract(a);
      this.forceStateSync();
    } else if (m.t === 'w_act') {
      if (m.act === 'shield_toggle' && a.weapon && a.weapon.def && a.weapon.def.riotShield) {
        a.shieldRaised = !a.shieldRaised;
        this.forceStateSync();
      } else if (m.act === 'flare_mode' && a.weapon && a.weapon.def && a.weapon.def.type === 'flare' && typeof WeaponsV9 !== 'undefined' && WeaponsV9.flares && typeof WeaponsV9.flares.toggleFlareMode === 'function') {
        WeaponsV9.flares.toggleFlareMode(a.weapon);
        this.forceStateSync();
      } else if (m.act === 'recover_knife' && typeof m.knifeId === 'string' && g._v9Knives && typeof g._v9Knives.tryRecoverKnife === 'function') {
        const epBefore = typeof g._v9Knives.getEndpoint === 'function' ? g._v9Knives.getEndpoint(m.knifeId) : null;
        const rec = g._v9Knives.tryRecoverKnife(m.knifeId, a);
        if (rec && rec.ok !== false) {
          const recPt = (rec.recoverPos || (epBefore && (epBefore.recoverPos || epBefore.pos)) || a.pos);
          g.emit({ t: 'v9_knife_rec', id: m.knifeId, knifeId: m.knifeId, by: a.id, ...(recPt ? { recoverPos: nv(recPt) } : {}) });
          if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            const md = g.mode;
            window.RoundReplay.recordEvent({
              eventId: 'v9_knife_rec_' + m.knifeId,
              type: 'v9_knife_rec',
              absTime: g.time || 0,
              matchGen: this.matchGen || g.matchGen || 1,
              round: (md && md.round) || 1,
              half: (md && md._halftimeDone) ? 2 : 1,
              actorId: a.id,
              team: a.team || 'CT',
              knifeId: m.knifeId,
              stuck: false,
              pos: recPt,
              recoverPos: recPt,
              p: recPt,
              weaponId: 'throwing_knife',
              visibleToTeams: ['CT', 'T'],
            });
          }
        }
      }
    } else if (m.t === 'loadout_sync') {
      if (this.matchGen > 0 && m.mg != null && m.mg !== this.matchGen) return;
      let changed = false;
      if (typeof m.dogtagStyle === 'string' && m.dogtagStyle.trim()) {
        const ds = m.dogtagStyle.trim().slice(0, 48);
        if (a.dogtagStyle !== ds) { a.dogtagStyle = ds; changed = true; }
      }
      if (typeof m.mvpMusicKit === 'string' && m.mvpMusicKit.trim()) {
        const mk = m.mvpMusicKit.trim().slice(0, 48);
        if (a.mvpMusicKit !== mk) { a.mvpMusicKit = mk; changed = true; }
      }
      if (typeof m.gloveId === 'string' && m.gloveId.trim()) {
        const gl = m.gloveId.trim().slice(0, 48);
        if (a.gloveId !== gl) { a.gloveId = gl; changed = true; }
      }
      // C06 (#16): 仅更新该远端角色本局临时装扮并向全房广播名册，严禁修改持久 Settings.data
      if (changed) {
        this.rosterDirty = true;
        this.sendRoster();
      }
    }
  }

  // ---------------- 每 tick：先把远端输入写进角色（消除 64Hz 锯齿抖动） ----------------
  preTick() {
    const g = this.g;
    if (!g) return;
    const validSlots = NET_SLOTS.concat(
      'last',
      typeof GRENADE_ORDER !== 'undefined' ? GRENADE_ORDER : ['he', 'flash', 'smoke', 'molotov', 'decoy'],
    );
    for (const a of this.remotes()) {
      const c = a.cmd;
      c.attackPressed = c.attack2Pressed = c.usePressed = c.reload = c.jumpPressed = c.duckPressed = c.scopeZoomPressed = false;
      if (a.disconnected) {
        a.inq.length = 0;
        a.prevPos.copy(a.pos);
        continue;
      }
      // 始终在每个 128Hz tick 推进 prevPos，彻底消除无包奇数 tick 引起的倒退锯齿微卡顿
      a.prevPos.copy(a.pos);
      const m = a.inq.shift();
      if (!m) {
        // 64Hz 输入间隔的奇数 tick：沿当前速度平滑推进 1 tick（带碰撞保护），消除房主视角顿挫与 hist 阶梯重复
        if (a.alive && !g.frozen && !a.planting && !a.defusing && (this.n - (a._lastNetTick || 0)) <= 2) {
          const vx = a.vel.x, vy = a.vel.y, vz = a.vel.z;
          if (vx * vx + vy * vy + vz * vz > 1e-4) {
            const nx = a.pos.x + vx * TICK;
            const ny = a.pos.y + vy * TICK;
            const nz = a.pos.z + vz * TICK;
            if (!g.world || !g.world.overlapHull(nx, ny, nz, PHYS.hullHalf, a.hullH())) {
              a.pos.set(nx, ny, nz);
            }
          }
        }
        continue;
      }
      if ((m.ss & 0xff) !== (a.spawnSeq & 0xff)) continue;   // 出生/传送之前发出的包：位置已经作废
      const b = m.b, e = m.e;
      c.fwd = m.c[0]; c.side = m.c[1];
      c.attack = !!(b & 1); c.attack2 = !!(b & 2); c.use = !!(b & 4); c.walk = !!(b & 8); c.duck = !!(b & 16); c.jump = !!(b & 32); c.sprint = !!(b & 64);
      a.prefHoldScope = !!(b & 128);
      a.prefAutoReload = !(b & 256);
      c.attackPressed = !!(e & 1); c.attack2Pressed = !!(e & 2); c.usePressed = !!(e & 4); c.reload = !!(e & 8);
      c.jumpPressed = !!(e & 16); c.duckPressed = !!(e & 32);
      if (e & 64) c.drop = true;
      if (e & 128) c.inspect = true;
      if (e & 256) c.scopeZoomPressed = true;
      if (m.sr && (validSlots.includes(m.sr) || (typeof m.sr === 'string' && m.sr.startsWith('nade:')))) c.slotReq = m.sr;
      if (!a.alive) continue;
      a.netApply(m);
      a.viewT = (typeof m.rt === 'number' && Number.isFinite(m.rt)) ? m.rt : g.time;
      a._lastNetTick = this.n;
    }
  }

  // ---------------- 每 tick：记录 750ms 全姿态历史，分频发事件/位姿/状态 ----------------
  postTick() {
    const g = this.g;
    for (const a of g.actors) {
      if (!a.hist) a.hist = [];
      a.hist.push(g.time, a.pos.x, a.pos.y, a.pos.z, a.yaw, a.pitch, a.duckAmt || 0, a.slideAmt || 0);
      if (a.hist.length > NET_HIST_STRIDE * NET_HIST_TICKS) a.hist.splice(0, NET_HIST_STRIDE * 12);
    }
    this.n++;
    const md = g.mode;
    const scCT = (md.score && md.score.CT) || 0;
    const scT = (md.score && md.score.T) || 0;
    if (scCT !== this._lastScoreCT || scT !== this._lastScoreT) {
      this._lastScoreCT = scCT;
      this._lastScoreT = scT;
      // 比分变动必须经 WS 发给 DO，以便更新公开房间列表比分
      this.conn.sendTo('*', { t: 'score', sc: [scCT, scT] }, true);
    }

    const rem = this.remotes();
    const hasSpecs = this.hasSpectators();
    if (this.n % 96 === 0 || this.rosterDirty) {
      if (rem.length || hasSpecs) this.sendRoster();
      else this.rosterDirty = false;
    }
    if (!rem.length && !hasSpecs) {
      this.evq.length = 0;
      return;
    }
    const remPids = rem.map((a) => a.pid);
    const specPidList = this.specPids();
    const isPropHunt = this._isPropHunt();
    const curRound = (md && Number.isSafeInteger(md.round) && md.round >= 0) ? md.round : 0;

    // 1. 离散关键事件立刻走可靠通道（零延迟、零丢失，不绑死在不可靠快照里）
    let hasPerPlayerEv = false;
    const pe = {};
    for (const a of rem) {
      if (a.events.length) {
        pe[a.pid] = a.events.splice(0);
        hasPerPlayerEv = true;
      }
    }
    if (this.evq.length || hasPerPlayerEv) {
      if (isPropHunt) {
        const rawEvq = this.evq;
        this.evq = [];
        for (const a of rem) {
          const filteredEv = this._filterEventsForPropHuntViewer(rawEvq, a, false);
          const myPe = pe[a.pid];
          if (!filteredEv.length && !myPe) continue;
          const pkt = {
            t: 'ev',
            ...(this.matchGen ? { mg: this.matchGen } : {}),
            rd: curRound,
            ht: r3(g.time),
            ev: filteredEv,
          };
          if (myPe) pkt.pe = { [a.pid]: myPe };
          this.conn.sendTo(a.pid, pkt, !this.conn.isPeerP2P(a.pid));
        }
        if (hasSpecs) {
          const specEv = this._filterEventsForPropHuntViewer(rawEvq, null, true);
          if (specEv.length) {
            const specPkt = {
              t: 'ev',
              ...(this.matchGen ? { mg: this.matchGen } : {}),
              rd: curRound,
              ht: r3(g.time),
              ev: specEv,
            };
            if (specPidList.length) {
              for (const spid of specPidList) this.conn.sendTo(spid, specPkt, true);
            } else {
              this.conn.broadcastGame(JSON.stringify(specPkt), false, [], null, { hasSpecs: true, wsOnly: true });
            }
          }
        }
      } else {
        const evPacket = { t: 'ev', ...(this.matchGen ? { mg: this.matchGen } : {}), rd: curRound, ht: r3(g.time), ev: this.evq };
        if (hasPerPlayerEv) evPacket.pe = pe;
        this.conn.broadcastGame(JSON.stringify(evPacket), false, remPids, null, { hasSpecs });
        this.evq = [];
      }
    }

    // 2. 低频/变更状态包（武器/弹匣/金钱/KD/皮肤等）：仅变化时或每 0.5s 走可靠通道发一次
    if (this.n >= this._stateForceTick || this.n % 4 === 0) {
      if (isPropHunt) {
        if (!this._lastStateHashByPid) this._lastStateHashByPid = new Map();
        const forceAll = this.n >= this._stateForceTick;
        let anySent = false;
        const sendPeerSt = (pid, viewerActor, isSpec, forceWs) => {
          const stArr = g.actors.map((a) => this.encodeState(a, {
            redactProp: !this._canViewerSeeActorInPropHunt(viewerActor, isSpec, a),
          }));
          const stJson = JSON.stringify(stArr);
          const key = isSpec ? `spec:${pid}` : `p:${pid}`;
          if (forceAll || stJson !== this._lastStateHashByPid.get(key)) {
            this._lastStateHashByPid.set(key, stJson);
            const pkt = { t: 'st', ...(this.matchGen ? { mg: this.matchGen } : {}), ht: g.time, S: stArr };
            if (pid > 0) this.conn.sendTo(pid, pkt, forceWs);
            else this.conn.broadcastGame(JSON.stringify(pkt), false, [], null, { hasSpecs: true, wsOnly: true });
            anySent = true;
          }
        };
        for (const a of rem) {
          sendPeerSt(a.pid, a, false, !this.conn.isPeerP2P(a.pid));
        }
        if (hasSpecs) {
          if (specPidList.length) {
            for (const spid of specPidList) sendPeerSt(spid, null, true, true);
          } else {
            sendPeerSt(0, null, true, true);
          }
        }
        if (forceAll || anySent) {
          this._stateForceTick = this.n + 64;
        }
      } else {
        const stArr = g.actors.map((a) => this.encodeState(a));
        // 时间戳只写入实际发出的包，避免每次检查都破坏状态去重。
        const stJson = JSON.stringify(stArr);
        if (stJson !== this._lastStateHash || this.n >= this._stateForceTick) {
          this._lastStateHash = stJson;
          this._stateForceTick = this.n + 64; // 最慢每 0.5s 保底同步一次
          const mgPart = this.matchGen ? `"mg":${this.matchGen},` : '';
          this.conn.broadcastGame(`{"t":"st",${mgPart}"ht":${g.time},"S":${stJson}}`, false, remPids, null, { hasSpecs });
        }
      }
    }

    // 3. 高频位姿快照：P2P（42.7Hz）与 WS/观战（32Hz，高延迟自适应 21.3Hz + 防缓冲积压）完全拆分独立序号与 M 差分，
    // 彻底杜绝混合房间 33%/50% 假丢包与跨通道互相吞掉 M 差分/位置纠偏的问题
    const p2pPids = [];
    const wsPids = [];
    let anyWsHighRtt = false;
    let maxRemLoss = 0;
    for (const a of rem) {
      if (a.lossPct > maxRemLoss) maxRemLoss = a.lossPct;
      if (this.conn && typeof this.conn.peerTransport === 'function') {
        a.transport = this.conn.peerTransport(a.pid);
      }
      if (this.conn.isPeerP2P(a.pid)) {
        p2pPids.push(a.pid);
      } else {
        wsPids.push(a.pid);
        if (a.ping != null && a.ping > 120) anyWsHighRtt = true;
      }
    }
    this.lossPct = maxRemLoss;
    if (g.player) {
      g.player.pid = this.conn ? (Number(this.conn.id) || 0) : 0;
      g.player.ping = 0;
      g.player.lossPct = 0;
      g.player.transport = this.transport;
    }
    // 新回合冻结期对仍走 WS 中继的玩家后台静默重试 1 次 P2P 直连
    if (md.phase === 'freeze' && this._lastPhase !== 'freeze' && wsPids.length > 0 && this.n > 128) {
      if (this.conn && typeof this.conn.retryAllWsPeers === 'function') {
        this.conn.retryAllWsPeers(wsPids);
      }
    }
    this._lastPhase = md.phase || '';

    const wsEvery = anyWsHighRtt ? 6 : NET_SNAP_EVERY_WS;
    const wsBuffered = (this.conn && this.conn.ws && Number(this.conn.ws.bufferedAmount)) || 0;
    const sendP2P = p2pPids.length > 0 && (this.n % NET_SNAP_EVERY_P2P === 0);
    const sendWS = (wsPids.length > 0 || hasSpecs) && (this.n % wsEvery === 0) && wsBuffered <= 8192;
    if (!sendP2P && !sendWS) return;

    if (this.n % 64 === 0 && this._lastMByPid.size > rem.length) {
      const activeSet = new Set(remPids);
      for (const pid of this._lastMByPid.keys()) {
        if (!activeSet.has(pid)) this._lastMByPid.delete(pid);
      }
    }

    const B = md.bomb;
    const baseModeMeta = {
      ph: md.phase,
      sc: [md.score.CT, md.score.T],
      ls: md.lossStreak ? [md.lossStreak.CT || 0, md.lossStreak.T || 0] : [0, 0],
      htd: md._halftimeDone ? 1 : 0,
      hlf: md.half || 8,
      tl: !C4Clock.active(md) && md.timeLeft ? r2(md.timeLeft()) : null,
      rd: md.round || 0,
      ...(md.sameLoadout ? { sl: md.sameLoadout.kitId, ...((md.sameLoadout.kitVersion === 2 || md.sameLoadout.extendedKits || md.sameLoadout.extended) ? { sle: 1 } : {}), ...(md.sameLoadout.infiniteNades ? { sln: 1 } : {}) } : {}),
      ...(md.lockedSite ? { siteLock: md.lockedSite } : {}),
      ...(!isPropHunt && md && typeof md.getSnapshot === 'function' ? { mv9: md.getSnapshot() } : {}),
      fr: g.frozen ? 1 : 0,
      ov: g.over ? 1 : 0,
      ia: g.infiniteAmmo ? 1 : 0,
      to: g.timeoutLeft ? r2(g.timeoutLeft) : 0,
      tot: g.timeoutTeam || '',
      b: B ? {
        d: B.dropped ? 1 : 0, p: B.planted ? 1 : 0, x: nv(B.pos), y: r3(B.yaw || 0),
        e: B.exploded ? 1 : 0, f: B.defused ? 1 : 0,
        st: B.site || '', tm: B.timer != null ? r2(B.timer) : null,
      } : null,
    };
    const poseRows = isPropHunt ? null : g.actors.map((a) => this.encodePose(a));
    const hostTime = r3(g.time);
    const buildPropHuntPacketFor = (viewerActor, isSpec, seq, channelM) => {
      const viewerRole = this._propHuntViewerRoleFor(viewerActor, isSpec);
      const maskLook = viewerRole !== 'hider';
      const mv9 = md && typeof md.getSnapshot === 'function' ? md.getSnapshot(viewerRole) : null;
      const modeMeta = mv9 ? Object.assign({}, baseModeMeta, { mv9 }) : baseModeMeta;
      const filteredPoses = [];
      for (const a of g.actors) {
        if (!this._canViewerSeeActorInPropHunt(viewerActor, isSpec, a)) continue;
        filteredPoses.push(this.encodePose(a, { maskHiderLook: maskLook }));
      }
      return {
        t: 's',
        ...(this.matchGen ? { mg: this.matchGen } : {}),
        sq: seq,
        ht: hostTime,
        m: modeMeta,
        A: filteredPoses,
        M: channelM,
      };
    };
    const buildChannelM = (targetPids, seq) => {
      const fullRefresh = (seq % 4 === 1);
      const outM = {};
      for (const pid of targetPids) {
        const a = this.byPid(pid);
        if (!a) continue;
        const fullMeta = {
          rp: r2(a.recoilP), ry: r2(a.recoilY), pp: r2(a.punchP), py: r2(a.punchY), ap: r2(a.aimPunchP), ay: r2(a.aimPunchY),
          vm: r2(a.velMod), pt: r2(a.plantT), dt: r2(a.defuseT || 0), ri: r2(a.recoilIdx), fi: r2(a.fireInacc), zt: r2(Math.min(a.zoomT, 9)),
          cb: md.canBuy && md.canBuy(a) ? 1 : 0, bt: md.buyTimeLeft ? Math.ceil(md.buyTimeLeft(a)) : 0,
          cs: (a._netCorrSeq || 0) & 0xff,
        };
        const hadCorr = !!a._netCorrected;
        if (hadCorr) a._netCorrected = false;
        const prev = this._lastMByPid.get(pid);
        if (fullRefresh || !prev || hadCorr) {
          outM[pid] = hadCorr ? Object.assign({}, fullMeta, { nc: 1 }) : fullMeta;
        } else {
          let delta = null;
          for (const k of Object.keys(fullMeta)) {
            if (fullMeta[k] !== prev[k]) {
              if (!delta) delta = {};
              delta[k] = fullMeta[k];
            }
          }
          if (delta) outM[pid] = delta;
        }
        this._lastMByPid.set(pid, fullMeta);
      }
      return outM;
    };

    if (sendP2P) {
      const p2pSeq = ++this.p2pSnapSeq;
      if (this.conn) this.conn._p2pSnapSeq = p2pSeq;
      this.snapSeq = Math.max(this.p2pSnapSeq, this.wsSnapSeq);
      if (isPropHunt) {
        const allM = buildChannelM(p2pPids, p2pSeq);
        for (const pid of p2pPids) {
          const viewerActor = this.byPid(pid);
          const singleM = allM[pid] ? { [pid]: allM[pid] } : {};
          const pkt = buildPropHuntPacketFor(viewerActor, false, p2pSeq, singleM);
          this._sendPoseToPeer(pid, pkt, true);
        }
      } else {
        const p2pPacket = { t: 's', ...(this.matchGen ? { mg: this.matchGen } : {}), sq: p2pSeq, ht: hostTime, m: baseModeMeta, A: poseRows, M: buildChannelM(p2pPids, p2pSeq) };
        this.conn.broadcastGame(null, true, p2pPids, p2pPacket, { p2pOnly: true });
      }
    }
    if (sendWS) {
      const wsSeq = ++this.wsSnapSeq;
      if (this.conn) this.conn._wsSnapSeq = wsSeq;
      this.snapSeq = Math.max(this.p2pSnapSeq, this.wsSnapSeq);
      if (isPropHunt) {
        const allM = buildChannelM(wsPids, wsSeq);
        for (const pid of wsPids) {
          const viewerActor = this.byPid(pid);
          const singleM = allM[pid] ? { [pid]: allM[pid] } : {};
          const pkt = buildPropHuntPacketFor(viewerActor, false, wsSeq, singleM);
          this._sendPoseToPeer(pid, pkt, false);
        }
        if (hasSpecs) {
          const specPkt = buildPropHuntPacketFor(null, true, wsSeq, {});
          if (specPidList.length) {
            for (const spid of specPidList) {
              this._sendPoseToPeer(spid, specPkt, false);
            }
          } else {
            this.conn.broadcastGame(null, true, [], specPkt, { wsOnly: true, hasSpecs: true });
          }
        }
      } else {
        const wsPacket = { t: 's', ...(this.matchGen ? { mg: this.matchGen } : {}), sq: wsSeq, ht: hostTime, m: baseModeMeta, A: poseRows, M: buildChannelM(wsPids, wsSeq) };
        this.conn.broadcastGame(null, true, wsPids, wsPacket, { wsOnly: true, hasSpecs });
      }
    }
  }

  // 紧凑高频位姿编码（14 个数值，spawnSeq 统一 uint8 截断与二进制帧完全一致）
  encodePose(a, opts) {
    const maskHiderLook = !!(opts && opts.maskHiderLook && (a.isProp || a.team === 'T'));
    const lockedFacing = !maskHiderLook && !!(a.propFacingLocked || a.facingLocked);
    const yawOut = (maskHiderLook && (a.propFacingLocked || a.facingLocked) && Number.isFinite(a.propLockedYaw))
      ? a.propLockedYaw
      : a.yaw;
    const fl = (a.team === 'T' ? 1 : 0) |
      (a.alive ? 2 : 0) |
      (a.ducked ? 4 : 0) |
      (a.sliding ? 8 : 0) |
      (a.onGround ? 16 : 0) |
      (a.sprinting ? 32 : 0) |
      (a.reloading ? 64 : 0) |
      (a.planting ? 128 : 0) |
      (a.defusing ? 256 : 0) |
      (a.helmet ? 512 : 0) |
      (this.g.time - (a.spottedT || -9) < 0.6 ? 1024 : 0) |
      ((a.scoped & 3) << 11) |
      (a.shieldRaised ? 8192 : 0) |
      (lockedFacing ? 16384 : 0);
    return [
      a.id, fl,
      r3(a.pos.x), r3(a.pos.y), r3(a.pos.z),
      r2(a.vel.x), r2(a.vel.y), r2(a.vel.z),
      r3(yawOut), r3(a.pitch),
      r2(a.duckAmt), r2(a.slideAmt),
      Math.max(0, Math.ceil(a.hp)), (a.spawnSeq || 0) & 0xff,
    ];
  }

  // 变更触发的低频状态编码（武器/弹匣/护甲/金钱/统计/皮肤/挂件/磨损/生化/大头同步）
  encodeState(a, opts) {
    const redactProp = !!(opts && opts.redactProp);
    const I = a.inv, p = I.primary, s = I.secondary, w = a.weapon;
    const wid = w ? w.id : '';
    const zFlags = (a.isZombie ? 1 : 0) |
      (a.isMotherZombie ? 2 : 0) |
      (a.isHero ? 4 : 0) |
      (a.canBecomeHero ? 8 : 0) |
      ((a.zombieRageT || 0) > 0 ? 16 : 0);
    const charmId = a.remoteCharms && wid && a.remoteCharms[wid]
      ? a.remoteCharms[wid]
      : (a.isPlayer && typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(wid) : 'none');
    const wearVal = a.remoteWear && wid && typeof a.remoteWear[wid] === 'number'
      ? a.remoteWear[wid]
      : (a.isPlayer && typeof Skins !== 'undefined' && Skins.wearForWeapon ? Skins.wearForWeapon(wid) : 0.08);
    return [
      a.id,
      Math.ceil(a.armor), a.money, a.kills, a.deaths, a.assists, a.mvp,
      wid, NET_SLOTS.indexOf(a.slot),
      [
        p ? p.id : '', p ? p.mag : 0, p ? p.reserve : 0,
        s ? s.id : '', s ? s.mag : 0, s ? s.reserve : 0,
        I.knife.id, I.nades.he, I.nades.flash, I.nades.smoke,
        I.c4 ? 1 : 0, I.defuser ? 1 : 0, I.nades.molotov || 0,
        I.nades.decoy || 0, I.zeus ? 1 : 0,
        I.throwingKnife ? 1 : 0,
        I.throwingKnife ? (I.throwingKnife.mag || 0) : 0,
        I.throwingKnife ? (I.throwingKnife.reserve || 0) : 0,
      ],
      typeof Skins !== 'undefined' ? Skins.indexOf(a.skinOf(wid)) : 0,
      a.headshots || 0, Math.round(a.damageDealt || 0),
      w && w.burst ? 1 : 0, a.arLevel || 0, a.arProgress || 0,
      Math.max(0, Math.ceil(a.hp)),
      Math.max(100, Math.ceil(a.maxHp || 100)),
      zFlags,
      r2(a.zombieRageCD || 0),
      r2(a.zombieDmgBuff || 1.0),
      r2(a.bigheadScale || 1.0),
      [charmId || 'none', r2(wearVal)],
      [
        a.isBot ? -1 : (a.ping == null ? (a.isPlayer ? 0 : -1) : Math.round(a.ping)),
        a.isBot ? 0 : (Math.round((Number(a.lossPct) || 0) * 10) / 10),
        a.isBot ? '' : (a.remote ? ((this.conn && typeof this.conn.peerTransport === 'function') ? this.conn.peerTransport(a.pid) : 'ws') : (a.transport || this.transport || 'ws')),
      ],
      // [24] 固定的房主时间戳。冷却结束后不再携带旧枪的截止时间。
      redactProp ? null : (a.drawEnd > (this.g?.time ?? a.game?.time ?? 0) ? [a.drawEnd, Math.max(a.drawEnd, a.nextFire)] : null),
      // [25] Batch 5 W01–W08 & M05 扩展角色状态（盾牌/杠杆循环冷却/信号枪模式与冷却/飞刀余量/捉迷藏伪装）
      {
        ...(typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.serializeActorState === 'function' ? WeaponsV9.serializeActorState(a) : {}),
        sh: a.shieldRaised ? 1 : 0,
        ph: redactProp ? '' : (a.propId || a.propDisguiseId || ''),
        lcl: (w && w.leverCycleLeft > 0) ? r3(w.leverCycleLeft) : 0,
        ...((this.g && this.g._v9Flares && typeof this.g._v9Flares.getCooldownRemaining === 'function')
          ? { fcd: r2(this.g._v9Flares.getCooldownRemaining(a.id, this.g.time || 0)) }
          : {}),
      },
    ];
  }

  roster() {
    return this.g.actors.map((a) => ({
      n: a.id, name: a.name, team: a.team, bot: a.isBot ? 1 : 0,
      pid: a.isPlayer ? this.conn.id : a.remote ? a.pid : 0,
      ping: a.ping == null ? (a.isPlayer ? 0 : null) : a.ping,
      lossPct: a.isBot ? 0 : (Math.round((Number(a.lossPct) || 0) * 10) / 10),
      transport: a.isBot ? '' : (a.remote ? ((this.conn && typeof this.conn.peerTransport === 'function') ? this.conn.peerTransport(a.pid) : 'ws') : (a.transport || this.transport || 'ws')),
      userId: a.userId || '',
      rankId: a.rankId || '',
      verified: a.verified ? 1 : 0,
      dogtagStyle: a.dogtagStyle || 'tactical_steel',
      mvpMusicKit: a.mvpMusicKit || 'default_sandstorm',
      gloveId: a.gloveId || '',
    }));
  }
  sendRoster() {
    this.rosterDirty = false;
    if (!this.g) return;
    const remPids = this.remotes().map((a) => a.pid);
    const hasSpecs = this.hasSpectators();
    if (!remPids.length && !hasSpecs) return;
    this.conn.broadcastGame(JSON.stringify({ t: 'ro', ...(this.matchGen ? { mg: this.matchGen } : {}), list: this.roster() }), false, remPids, null, { hasSpecs });
  }

  // ---------------- 全姿态 RTT 限幅延迟补偿（同步 pos/yaw/pitch/duckAmt/slideAmt + syncHitbox） ----------------
  rewind(shooterOrT, fnOrExclude, maybeFn) {
    const g = this.g;
    let shooter = null, fn = fnOrExclude, rawT;
    if (typeof shooterOrT === 'number' && typeof maybeFn === 'function') {
      rawT = shooterOrT;
      shooter = fnOrExclude;
      fn = maybeFn;
    } else {
      shooter = shooterOrT;
      rawT = shooter && shooter.viewT != null ? shooter.viewT : (g ? g.time : 0);
    }
    if (!g || typeof fn !== 'function') return typeof fn === 'function' ? fn() : undefined;
    const pingMs = (shooter && typeof shooter === 'object' && shooter.ping) ? shooter.ping : 60;
    const maxBack = Math.min(NET_REWIND_MAX, pingMs / 2000 + 0.10);
    const t = clamp(rawT, g.time - maxBack, g.time);
    if (g.time - t < 0.004) return fn();

    const saved = [];
    const S = NET_HIST_STRIDE;
    for (const a of g.actors) {
      if (a === shooter || !a.alive || !a.hist || a.hist.length < S || !a.model || a.model.ragdoll) continue;
      const H = a.hist;
      let i = H.length - S;
      while (i > 0 && H[i] > t) i -= S;
      let x = H[i + 1], y = H[i + 2], z = H[i + 3], yaw = H[i + 4], pitch = H[i + 5], duckAmt = H[i + 6], slideAmt = H[i + 7];
      if (H[i] <= t && i + S < H.length) {
        const k = clamp((t - H[i]) / Math.max(1e-6, H[i + S] - H[i]), 0, 1);
        x = lerp(x, H[i + S + 1], k);
        y = lerp(y, H[i + S + 2], k);
        z = lerp(z, H[i + S + 3], k);
        yaw = H[i + 4] + wrapAngle(H[i + S + 4] - H[i + 4]) * k;
        pitch = lerp(pitch, H[i + S + 5], k);
        duckAmt = lerp(duckAmt, H[i + S + 6], k);
        slideAmt = lerp(slideAmt, H[i + S + 7], k);
      }
      const r = a.model.root;
      saved.push([a, a.pos.clone(), a.yaw, a.pitch, a.duckAmt, a.slideAmt, r.position.clone(), r.rotation.y]);
      a.pos.set(x, y, z);
      a.yaw = yaw;
      a.pitch = pitch;
      a.duckAmt = duckAmt;
      a.slideAmt = slideAmt;
      a._hbSyncTick = -1;
      if (typeof g.syncHitbox === 'function') {
        g.syncHitbox(a);
      } else {
        r.position.set(x, y, z);
        r.rotation.y = yaw;
        r.updateMatrixWorld(true);
      }
    }
    try { return fn(); } finally {
      for (const [a, p, oYaw, oPitch, oDuck, oSlide, rp, ry] of saved) {
        a.pos.copy(p);
        a.yaw = oYaw;
        a.pitch = oPitch;
        a.duckAmt = oDuck;
        a.slideAmt = oSlide;
        a._hbSyncTick = -1;
        if (a.alive && a.model && !a.model.ragdoll) {
          if (typeof g.syncHitbox === 'function') {
            g.syncHitbox(a);
          } else {
            const r = a.model.root;
            r.position.copy(rp);
            r.rotation.y = ry;
            r.updateMatrixWorld(true);
          }
        }
      }
    }
  }
}

// ======================================================================
//  加入端 / 观战端：移动预测 + 0ms 武器本地预测 + 自适应抖动插值 + 1P 观战驱动
// ======================================================================
const NET_RADIO_LABELS = {
  follow: '跟我走',
  hold: '守住此点',
  retake: '集结回防',
  goA: '进攻 A 点',
  goB: '进攻 B 点',
  backup: '需要支援',
  drop: '请求发枪',
  drop_gun: '请求发枪',
};

class NetClient {
  constructor(conn, opts) {
    this.conn = conn; this.host = false; this.client = true;
    this.isSpectator = !!(opts && opts.spec);
    this.matchGen = (opts && Number.isSafeInteger(opts.matchGen) && opts.matchGen > 0) ? opts.matchGen : 0;
    this.g = null; this.snaps = []; this.evq = []; this.pending = []; this.latest = null;
    this.off = null; this.rtt = null; this.jitterMs = 0; this.lossPct = 0; this.pingT = 0;
    this.byId = new Map(); this.me = null; this.drops = new Map();
    this.n = 0;
    this.inSeq = (conn && Number.isSafeInteger(conn._inSeq) && conn._inSeq > 0) ? conn._inSeq : 0;
    this.lastSnapSq = 0; this.lastPh = null;
    this.recoil = null;
    this._snapLossWin = [];
    this._lastMeMeta = null;
    this._lastTransport = conn ? (conn.transport || 'ws') : 'ws';
    this._fastPingLeft = 3;
    this._lastSentRtt = null;
    this._lastRxAt = 0;

    // 自适应插值与抖动估计
    this._lastSnapLocal = 0;
    this._lastSnapHost = 0;
    this._snapInterval = 0.03;
    this._jitter = 0.008;

    // 64Hz 输入合并缓冲 + 3 包滚动边缘冗余（连丢 2 包也不吞按键）
    this._accEdge = 0;
    this._accSlot = null;
    this._edgeHist = [0, 0];
    this._slotHist = [null, null];

    // 客户端武器本地预测状态（消除开火/开镜/切枪/换弹/三连发/R8蓄力/安拆包 1×RTT 延迟感）
    this._pNextFire = 0;
    this._pDrawEnd = 0;
    this._pBurstQ = 0;
    this._pBurstT = 0;
    this._pRevCharging = false;
    this._pRevCharge = 0;
    this._lastNetCorrSeq = 0;
    this._welcomeZombieState = null;
    this._predShotTimes = [];
    this._predFireEvTimes = [];
    this._predDrawUntil = 0;
    this._predReloadUntil = 0;
    this._predScopeUntil = 0;
    this._predSlotUntil = 0;
    this._predMagUntil = 0;
    this._predMagWid = '';
    this._predRecoilUntil = 0;
    this._predBurstUntil = 0;
    this._predPlantUntil = 0;
    this._predDefuseUntil = 0;
    this._envRound = 0;
    this._roundStartHostT = null;
    this._seenEnvEvKeys = new Set();
    this._doorRevByRound = new Map();
    this._replayChunkReassembler = null;
    this._replayChunkMatchGen = this.matchGen;
    this._seenAchV9Keys = new Set();
    this._reactiveResetRound = -1;
    this._reactiveRound = -1;
    this._reactiveMatchGen = this.matchGen;
    this._lastReplayRoundKey = '';
    this._initialLoadoutSynced = false;
    this._lastLoadoutSyncKey = '';
  }

  attach(g) {
    this._lastInventoryTime = -Infinity;
    this.g = g; this._clearedRound = -1; this.byId.clear(); this.drops.clear();
    this._envRound = (g && g.mode && Number.isSafeInteger(g.mode.round) && g.mode.round >= 0) ? g.mode.round : 0;
    this._roundStartHostT = null;
    this._seenEnvEvKeys = new Set();
    this._doorRevByRound = new Map();
    if (this._replayChunkReassembler && typeof this._replayChunkReassembler.reset === 'function') {
      this._replayChunkReassembler.reset();
    }
    this._replayChunkMatchGen = this.matchGen;
    if (this._seenAchV9Keys) this._seenAchV9Keys.clear();
    else this._seenAchV9Keys = new Set();
    this._reactiveResetRound = -1;
    this._reactiveRound = -1;
    this._reactiveMatchGen = this.matchGen;
    this._lastReplayRoundKey = '';
    this._initialLoadoutSynced = false;
    this._lastLoadoutSyncKey = '';
    this._snapLossWin.length = 0;
    this.lossPct = 0;
    this.lastSnapSq = 0;
    this._lastMeMeta = null;
    this._lastTransport = this.transport;
    this._fastPingLeft = 3;
    this._lastSentRtt = null;
    this._lastRxAt = 0;
    this.pingT = 0;
    this.resetPrediction();
    const getSpecFilter = () => {
      if (!g.mode || typeof g.mode.getSpectatorFilter !== 'function') return null;
      const viewer = this.isSpectator ? { isSpectator: true, role: 'spec' } : g.player;
      return g.mode.getSpectatorFilter(viewer);
    };
    const origNextSpec = typeof g.nextSpectate === 'function' ? g.nextSpectate.bind(g) : null;
    const origToggleFreeCam = typeof g.toggleSpecFreeCam === 'function' ? g.toggleSpecFreeCam.bind(g) : null;
    g.toggleSpecFreeCam = () => {
      const filter = getSpecFilter();
      if (filter && filter.allowFreeCam === false) {
        g.specFreeCam = false;
        return false;
      }
      return origToggleFreeCam ? origToggleFreeCam() : false;
    };
    if (this.isSpectator) {
      g.spectatorOnly = true;
      if (g.player) {
        g.player.alive = false;
        g.player.hp = 0;
        if (g.player.model) {
          g.player.model.root.visible = false;
          if (g.scene) g.scene.remove(g.player.model.root);
        }
        if (Array.isArray(g.actors)) {
          const idx = g.actors.indexOf(g.player);
          if (idx >= 0) g.actors.splice(idx, 1);
        }
      }
      if (g.mode) g.mode.spectateAllowed = true;
      g.spectating = true;
      g.deathT = 10;
      g.nextSpectate = (dir) => {
        if (!this.isSpectator) return origNextSpec ? origNextSpec(dir) : undefined;
        const filter = getSpecFilter();
        const list = g.actors.filter((a) => {
          if (!a || !a.alive || a === g.player) return false;
          if (filter && filter.hideHiders && (a.isProp || a.team === 'T')) return false;
          return true;
        });
        if (!list.length) { g.viewTarget = null; return; }
        let i = list.indexOf(g.viewTarget);
        i = i < 0 ? 0 : (i + dir + list.length) % list.length;
        g.viewTarget = list[i];
      };
    } else if (origNextSpec) {
      g.nextSpectate = (dir) => {
        const filter = getSpecFilter();
        if (filter && filter.hideHiders) {
          const list = g.actors.filter((a) => a && a.alive && a !== g.player && !a.isProp && a.team !== 'T');
          if (!list.length) { g.viewTarget = null; return; }
          let i = list.indexOf(g.viewTarget);
          i = i < 0 ? 0 : (i + dir + list.length) % list.length;
          g.viewTarget = list[i];
          return;
        }
        return origNextSpec(dir);
      };
    }
    if (this.pending.length) {
      const q = this.pending.splice(0);
      for (const [f, msg] of q) this.onMessage(f, msg);
    }
    this.conn.send({ t: 'sync', ...(this.matchGen ? { mg: this.matchGen } : {}) });
    this.conn.sendFast({ t: 'pi', c: performance.now() });
    this.pingT = 0.5;
  }
  detach() {
    this.g = null;
    if (this._replayChunkReassembler && typeof this._replayChunkReassembler.reset === 'function') {
      this._replayChunkReassembler.reset();
    }
    if (this._seenAchV9Keys) this._seenAchV9Keys.clear();
    this._reactiveResetRound = -1;
    this._reactiveRound = -1;
  }
  get myId() { return this.me ? this.me.id : -1; }
  get transport() { return this.conn ? (this.conn.transport || 'ws') : 'ws'; }
  now() { return performance.now() / 1000; }
  // 只读实时网络诊断状态（供 E07 问题反馈上报读取真实客户端联机指标，零副作用）
  getDebugState() {
    const conn = this.conn || null;
    const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let lastRxAgeMs = null;
    if (this._lastRxAt > 0) {
      lastRxAgeMs = Math.max(0, Math.round(nowMs - this._lastRxAt));
    } else if (this._lastSnapLocal > 0) {
      lastRxAgeMs = Math.max(0, Math.round((this.now() - this._lastSnapLocal) * 1000));
    }
    const peerCount = (conn && conn.peers && typeof conn.peers.size === 'number')
      ? conn.peers.size
      : (conn && conn.ok ? 1 : 0);
    return {
      connected: !!(conn && conn.ok),
      isHost: false,
      isSpectator: !!this.isSpectator,
      transport: this.transport,
      rtt: Number.isFinite(this.rtt) ? Math.round(this.rtt) : null,
      jitter: Number.isFinite(this.jitterMs) ? Math.round(this.jitterMs) : 0,
      loss: Number.isFinite(this.lossPct) ? Math.round(this.lossPct * 10) / 10 : 0,
      snapSeq: Number.isSafeInteger(this.lastSnapSq) ? this.lastSnapSq : 0,
      peerCount,
      lastRxAgeMs,
    };
  }

  interpDelay() {
    return clamp(this._snapInterval * 1.45 + this._jitter * 2.2, NET_INTERP_MIN, NET_INTERP_MAX);
  }
  renderT() { return this.off == null ? 0 : this.now() + this.off - this.interpDelay(); }

  transportLabel() {
    if (this.isSpectator) return '观战席';
    const t = this.conn ? this.conn.transport : 'ws';
    if (t === 'p2p') return 'P2P 直连';
    if (t === 'turn') return 'TURN 加速';
    return '云端中继';
  }

  resetPrediction() {
    this._pNextFire = 0;
    this._pDrawEnd = 0;
    this._pBurstQ = 0;
    this._pBurstT = 0;
    this._pRevCharging = false;
    this._pRevCharge = 0;
    this._predShotTimes.length = 0;
    this._predFireEvTimes.length = 0;
    this._predDrawUntil = 0;
    this._predReloadUntil = 0;
    this._predScopeUntil = 0;
    this._predSlotUntil = 0;
    this._predMagUntil = 0;
    this._predMagWid = '';
    this._predRecoilUntil = 0;
    this._predBurstUntil = 0;
    this._predPlantUntil = 0;
    this._predDefuseUntil = 0;
  }

  _graceSec() {
    const rttSec = this.rtt != null ? this.rtt / 1000 : 0.12;
    return clamp(rttSec + 0.12, 0.16, 0.52);
  }

  _consumePredQueue(queue) {
    const now = this.now();
    while (queue.length && now - queue[0] > 0.7) queue.shift();
    if (queue.length) {
      queue.shift();
      return true;
    }
    return false;
  }

  _safeVec3(arr) {
    if (!Array.isArray(arr) || arr.length < 3) return null;
    const x = Number(arr[0]), y = Number(arr[1]), z = Number(arr[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return new THREE.Vector3(x, y, z);
  }

  _hasWeapon(id) {
    return typeof id === 'string' && id.length > 0 && typeof WEAPONS !== 'undefined' && Object.prototype.hasOwnProperty.call(WEAPONS, id);
  }

  _getCurrentRound() {
    const modeRd = (this.g && this.g.mode && Number.isSafeInteger(this.g.mode.round) && this.g.mode.round >= 0) ? this.g.mode.round : 0;
    const clearedRd = Number.isSafeInteger(this._clearedRound) && this._clearedRound >= 0 ? this._clearedRound : 0;
    const latestRd = (this.latest && this.latest.m && Number.isSafeInteger(this.latest.m.rd) && this.latest.m.rd >= 0) ? this.latest.m.rd : 0;
    const envRd = Number.isSafeInteger(this._envRound) && this._envRound >= 0 ? this._envRound : 0;
    return Math.max(envRd, modeRd, clearedRd, latestRd);
  }

  _advanceEnvRound(round, hostT) {
    if (!Number.isSafeInteger(round) || round < 0) return false;
    const cur = this._getCurrentRound();
    if (round < cur) return false;
    if (!this._seenEnvEvKeys) this._seenEnvEvKeys = new Set();
    if (!this._doorRevByRound) this._doorRevByRound = new Map();
    if (round > (this._envRound || 0)) {
      this._envRound = round;
      this._seenEnvEvKeys.clear();
      this._doorRevByRound.clear();
      this._roundStartHostT = (hostT != null && Number.isFinite(Number(hostT))) ? Number(hostT) : null;
      this.g?.world?.beginDoorRound?.(round);
      this.g?.world?.beginPropRound?.(round);
      if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.beginRound === 'function') {
        window.VolumetricUtil.beginRound(round);
      }
    }
    return true;
  }

  _ensureReplayChunkReassembler() {
    if (!this._replayChunkReassembler && typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.createChunkReassembler === 'function') {
      this._replayChunkReassembler = window.RoundReplay.createChunkReassembler();
    }
    return this._replayChunkReassembler || null;
  }

  _applyReplaySyncPayload(payload, msgMg) {
    if (!payload || typeof payload !== 'object') return false;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.importHistorySync === 'function') {
      return window.RoundReplay.importHistorySync(Object.assign({}, payload, {
        matchGen: payload.matchGen != null ? payload.matchGen : (msgMg != null ? msgMg : this.matchGen),
      }));
    }
    return false;
  }

  _syncReactiveMatchGen() {
    if (!this._seenAchV9Keys) this._seenAchV9Keys = new Set();
    if (this._reactiveMatchGen !== this.matchGen) {
      this._reactiveMatchGen = this.matchGen;
      this._seenAchV9Keys.clear();
      this._reactiveResetRound = -1;
      this._reactiveRound = -1;
    }
  }

  _isReplayOrSpectatorView() {
    if (this.isSpectator || !this.g || this.g.spectatorOnly || this.g.isTestFire) return true;
    if (this.g.isReplay || this.g.replayMode) return true;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.getPlaybackState === 'function') {
      const pb = window.RoundReplay.getPlaybackState();
      if (pb && (pb.active || pb.playing || pb.open)) return true;
    }
    return false;
  }

  _isRoundAllowedForReactive(rawRound) {
    const hasRd = rawRound != null && Number.isSafeInteger(Number(rawRound)) && Number(rawRound) >= 0;
    const evRd = hasRd ? Number(rawRound) : null;
    const curRound = this._getCurrentRound();
    if (evRd != null) {
      if (curRound > 0 && evRd < curRound) return false;
      if (this._reactiveResetRound > 0 && evRd < this._reactiveResetRound) return false;
    }
    return true;
  }

  _handleReactiveStageMessage(m) {
    if (!m || typeof m !== 'object') return false;
    this._syncReactiveMatchGen();
    if (this.matchGen > 0 && m.mg != null && m.mg !== this.matchGen) return false;
    if (this._isReplayOrSpectatorView()) return false;
    const rawRd = m.round !== undefined ? m.round : m.rd;
    if (!this._isRoundAllowedForReactive(rawRd)) return false;
    const evRd = (rawRd != null && Number.isSafeInteger(Number(rawRd)) && Number(rawRd) >= 0) ? Number(rawRd) : null;
    const curRound = this._getCurrentRound();
    const effRd = evRd != null ? evRd : curRound;
    if (m.eid != null) {
      const rKey = `rs:${m.mg != null ? m.mg : this.matchGen}:${effRd}:${m.reset ? 'reset' : (m.stage != null ? m.stage : '')}:${String(m.eid)}`;
      if (this._seenAchV9Keys.has(rKey)) return false;
      this._seenAchV9Keys.add(rKey);
      if (this._seenAchV9Keys.size > 512) {
        const oldest = this._seenAchV9Keys.values().next().value;
        if (oldest !== undefined) this._seenAchV9Keys.delete(oldest);
      }
    }
    if (m.reset) {
      this._reactiveResetRound = Math.max(this._reactiveResetRound || -1, effRd);
      this._reactiveRound = Math.max(this._reactiveRound || -1, effRd);
      if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.resetRoundReactive === 'function') CosmeticsV9.resetRoundReactive();
      if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') Skins.setReactiveStage(0);
      return true;
    }
    if (m.stage != null && Number.isFinite(Number(m.stage))) {
      if (m.a != null && this.myId != null && String(m.a) === String(this.myId)) {
        this._reactiveRound = Math.max(this._reactiveRound || -1, effRd);
        if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') Skins.setReactiveStage(Number(m.stage));
        return true;
      }
    }
    return false;
  }

  // F03/F05/F07 跨回合与 WS<->P2P 重复事件隔离（同时保留无回合号旧包兼容语义）
  _acceptEnvEvent(ev, dedupKey) {
    if (!ev || typeof ev !== 'object') return false;
    if (this.matchGen > 0 && ev.mg != null && ev.mg !== this.matchGen) return false;
    if (!this._seenEnvEvKeys) this._seenEnvEvKeys = new Set();
    if (!this._doorRevByRound) this._doorRevByRound = new Map();
    const rawRd = ev.round !== undefined ? ev.round : ev.rd;
    const evRound = (rawRd != null && Number.isSafeInteger(Number(rawRd)) && Number(rawRd) >= 0) ? Number(rawRd) : null;
    const curRound = this._getCurrentRound();
    if (evRound != null) {
      if (evRound < curRound) return false;
      if (evRound > (this._envRound || 0)) this._advanceEnvRound(evRound, ev.ht);
    } else if (ev.ht != null && Number.isFinite(Number(ev.ht)) && this._roundStartHostT != null && Number(ev.ht) < this._roundStartHostT) {
      // 无回合号旧包若携带早于当前回合起始时间的 ht，仍视为陈旧跨回合包直接丢弃；否则按旧协议兼容放行并走去重
      return false;
    }
    const rdTag = evRound != null ? String(evRound) : 'legacy';
    const eidKey = ev.eid != null ? `eid:${rdTag}:${ev.t}:${ev.eid}` : null;
    if (eidKey && this._seenEnvEvKeys.has(eidKey)) return false;
    if (dedupKey && this._seenEnvEvKeys.has(dedupKey)) return false;
    if (eidKey) this._seenEnvEvKeys.add(eidKey);
    if (dedupKey) this._seenEnvEvKeys.add(dedupKey);
    if (this._seenEnvEvKeys.size > 512) {
      const oldest = this._seenEnvEvKeys.values().next().value;
      if (oldest !== undefined) this._seenEnvEvKeys.delete(oldest);
    }
    return true;
  }

  onMessage(from, m) {
    if (!m || typeof m !== 'object') return;
    this._lastRxAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (!this.g) { if (this.pending.length < 240) this.pending.push([from, m]); return; }
    try {
      this._dispatchMessage(from, m);
    } catch (err) {
      console.warn('[NetClient] malformed message ignored:', m.t, err);
    }
  }

  _dispatchMessage(from, m) {
    // 按对局代次 (mg) 过滤上一局迟到的快照/状态/事件，避免高序号或 ov=1/旧回合污染新局；旧端未携带 mg 时保持兼容放行
    if (this.matchGen > 0 && m.mg != null && m.mg !== this.matchGen) return;
    if (m.t === 's') {
      if (!m.m || typeof m.m !== 'object' || !Array.isArray(m.A) || !Number.isFinite(Number(m.ht))) return;
      if (m.m.rd < (this.g.mode?.round || 0)) return;
      // UDP 丢弃乱序旧快照 + 真实丢包率统计（64 帧滑动窗口）
      if (typeof m.sq === 'number' && Number.isFinite(m.sq)) {
        if (m.sq <= this.lastSnapSq) return;
        if (this.lastSnapSq > 0) {
          const gap = m.sq - this.lastSnapSq;
          if (gap > 0 && gap <= 50) {
            this._snapLossWin.push(gap - 1);
            if (this._snapLossWin.length > 64) this._snapLossWin.shift();
            let lostSum = 0;
            for (let i = 0; i < this._snapLossWin.length; i++) lostSum += this._snapLossWin[i];
            const total = this._snapLossWin.length + lostSum;
            this.lossPct = total > 0 ? Math.round((lostSum / total) * 1000) / 10 : 0;
          }
        }
        this.lastSnapSq = m.sq;
      }
      const now = this.now();
      if (this._lastSnapLocal > 0 && m.ht > this._lastSnapHost) {
        const dtL = now - this._lastSnapLocal;
        const dtH = m.ht - this._lastSnapHost;
        if (dtH > 0.005 && dtH < 0.25) {
          this._snapInterval += (dtH - this._snapInterval) * 0.12;
          const j = Math.abs(dtL - dtH);
          this._jitter += (Math.min(j, 0.12) - this._jitter) * 0.12;
          this.jitterMs = Math.round(this._jitter * 1000);
        }
      }
      this._lastSnapLocal = now;
      this._lastSnapHost = m.ht;

      // 平滑时钟偏移 EWMA：消除早到瞬间上跳触发的突兀外推穿墙
      const o = m.ht - now;
      if (this.off == null || Math.abs(o - this.off) > 0.5) {
        this.off = o;
      } else {
        const alpha = o > this.off ? 0.08 : 0.025;
        this.off = lerp(this.off, o, alpha);
      }

      // A new round can swap teams. Never pair its inventory with previous-round poses.
      if (Number.isSafeInteger(m.m.rd) && m.m.rd > this.latest?.m?.rd) this.snaps.length = 0;
      this.latest = m;
      this.snaps.push(m);
      while (this.snaps.length > 48) this.snaps.shift();

      // 兼容旧格式内联事件（如有）
      if (Array.isArray(m.ev) && m.ev.length) this._ingestEvents(m.ev);
      this.applySelf(m);
    } else if (m.t === 'st') {
      this.applyStatePacket(m.S, m.ht);
    } else if (m.t === 'ev') {
      if (Array.isArray(m.ev) && m.ev.length) this._ingestEvents(m.ev);
      if (!this.isSpectator) {
        const myPe = m.pe && typeof m.pe === 'object' ? m.pe[this.conn.id] : null;
        if (Array.isArray(myPe) && myPe.length) this._applySelfEvents(myPe);
      }
    } else if (m.t === 'ro') {
      if (Array.isArray(m.list)) this.roster(m.list);
    } else if (m.t === 'worldInit') {
      if (m.snap && typeof this.g.applyWorldSnapshot === 'function') {
        const applied = this.g.applyWorldSnapshot(m.snap);
        const snapRound = m.snap.round !== undefined ? m.snap.round : (m.snap.roundSeq !== undefined ? m.snap.roundSeq : m.snap.roundId);
        if (applied !== false && Number.isSafeInteger(snapRound) && snapRound >= 0) {
          this._clearedRound = Math.max(this._clearedRound ?? -1, snapRound);
          this._advanceEnvRound(snapRound, m.ht);
          if (Array.isArray(m.snap.doors)) {
            if (!this._doorRevByRound) this._doorRevByRound = new Map();
            for (const d of m.snap.doors) {
              if (d && typeof d.id === 'string' && Number.isFinite(Number(d.rev))) {
                const prev = this._doorRevByRound.get(d.id);
                if (prev == null || Number(d.rev) > prev) this._doorRevByRound.set(d.id, Number(d.rev));
              }
            }
          }
        }
        if (typeof FeedbackReporter !== 'undefined' && typeof FeedbackReporter.recordEvent === 'function') {
          FeedbackReporter.recordEvent('world_snapshot', {
            applied: applied !== false,
            round: snapRound != null ? snapRound : null,
            dropVer: m.snap.dropVer != null ? m.snap.dropVer : null,
            drops: Array.isArray(m.snap.drops) ? m.snap.drops.length : 0,
          });
        }
      }
    } else if (m.t === 'breakable_break' || m.t === 'breakable_hit') {
      this._breakEvent(m);
    } else if (m.t === 'breakable_sync') {
      const stageList = Array.isArray(m.stages) ? m.stages : (Array.isArray(m.breakableStages) ? m.breakableStages : null);
      if (stageList && stageList.length) {
        this.g.world?.mergeBreakableStages?.(stageList, m.round, false);
      }
      if (Array.isArray(m.broken) && m.broken.length) {
        this.g.world?.mergeBrokenBreakables?.(m.broken, m.round);
      }
    } else if (m.t === 'breakable_reset' || m.t === 'round_start') {
      if (m.round == null) {
        this.g.world?.resetBreakables?.();
        this.g.world?.resetDoors?.();
        this.g.world?.resetMicroProps?.();
        if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.clearExtinguishHistory === 'function') {
          window.VolumetricUtil.clearExtinguishHistory();
        }
        if (this._seenEnvEvKeys) this._seenEnvEvKeys.clear();
        if (this._doorRevByRound) this._doorRevByRound.clear();
      } else {
        this.g.world?.beginBreakableRound?.(m.round);
        if (m.t === 'round_start') {
          this.g.beginDropRound?.(m.round);
          this._advanceEnvRound(m.round, m.ht);
        }
      }
    } else if (m.t === 'ctr') {
      if (Array.isArray(m.a) && m.a.length > 0 && typeof HUD !== 'undefined' && HUD.center) {
        HUD.center(...m.a);
      }
    } else if (m.t === 's2') {
      if (typeof m.n === 'string' && m.n) {
        Sound.play(m.n, { vol: Number.isFinite(Number(m.v)) ? Number(m.v) : 0.5 });
      }
    } else if (m.t === 'ob') {
      if (!this.isSpectator && this.g.player && this.g.player.alive) HUD.openBuy(this.g);
    } else if (m.t === 'po') {
      if (typeof m.c === 'number' && Number.isFinite(m.c)) {
        const rawSample = Math.max(1, Math.round(performance.now() - m.c));
        const rtcRtt = (this.transport !== 'ws' && this.conn && typeof this.conn.getRtcRttMs === 'function')
          ? this.conn.getRtcRttMs()
          : null;
        // WebRTC 直连/TURN 下优先以 ICE 底层 currentRoundTripTime 校准，消除主线程 rAF 帧间隔带来的 +10~20ms 虚高
        const sample = rtcRtt != null ? Math.min(rawSample, Math.round(rtcRtt * 0.75 + rawSample * 0.25)) : rawSample;
        this.rtt = this.rtt == null ? sample : Math.round(this.rtt * 0.65 + sample * 0.35);
        if (typeof PerfDiag !== 'undefined' && typeof PerfDiag.recordNet === 'function') {
          try { PerfDiag.recordNet(this.rtt, this.lossPct || 0); } catch (_) { /* ignore */ }
        }
      }
    } else if (m.t === 'wping') {
      const pos = this._safeVec3(m.p);
      if (pos && typeof this.g.addWeaponPing === 'function') {
        const team = m.tm ? 'T' : 'CT';
        const ammoKnown = m.ammoKnown !== undefined ? !!m.ammoKnown : !!m.ak;
        const hasSeparatedAmmo =
          m.ammoMag !== undefined || m.am !== undefined || m.mag !== undefined ||
          m.ammoRes !== undefined || m.ar !== undefined;
        const rawMag = m.ammoMag !== undefined
          ? m.ammoMag
          : (m.am !== undefined
            ? m.am
            : (m.mag !== undefined ? m.mag : (!hasSeparatedAmmo ? m.mg : null)));
        const rawRes = m.ammoRes !== undefined
          ? m.ammoRes
          : (m.ar !== undefined ? m.ar : m.rs);
        this.g.addWeaponPing({
          dropId: Number.isSafeInteger(m.did) ? m.did : null,
          wid: typeof m.w === 'string' ? m.w : '',
          weaponName: typeof m.wn === 'string' ? m.wn : '',
          ammoKnown,
          mag: ammoKnown && rawMag != null && Number.isFinite(Number(rawMag)) ? Number(rawMag) : null,
          reserve: ammoKnown && rawRes != null && Number.isFinite(Number(rawRes)) ? Number(rawRes) : null,
          distanceM: Number.isFinite(Number(m.dist)) ? Number(m.dist) : null,
          pos,
          team,
          label: typeof m.l === 'string' ? m.l : '',
          by: typeof m.by === 'string' ? m.by : '队友',
          byPid: Number(m.byPid) || 0,
        });
      }
    } else if (m.t === 'bot_radio_st') {
      const viewTeam = (this.g.viewTarget || this.g.player)?.team;
      const tm = m.tm === 'T' ? 'T' : 'CT';
      if (!this.isSpectator && viewTeam && tm !== viewTeam) return;
      const entry = {
        id: m.id || 0,
        cmd: m.cmd || '',
        cmdLabel: (typeof QolTactics !== 'undefined' && QolTactics.BotRadio && QolTactics.BotRadio.CMD_LABELS[m.cmd]) || m.cmd || '',
        status: m.st || 'ack',
        statusLabel: (typeof QolTactics !== 'undefined' && QolTactics.BotRadio && QolTactics.BotRadio.STATUS_LABELS[m.st]) || m.st || '',
        reason: m.rsn || '',
        reasonLabel: (typeof QolTactics !== 'undefined' && QolTactics.BotRadio && QolTactics.BotRadio.FAIL_REASONS[m.rsn]) || m.rsn || '',
        botId: m.bid || 0,
        botName: m.bn || 'BOT',
        team: tm,
        requesterName: m.req || '',
        detail: m.dtl || '',
        text: m.txt || '',
        t: this.g.time,
      };
      if (typeof HUD !== 'undefined') {
        if (typeof HUD.radioStatus === 'function') HUD.radioStatus(entry);
        else if (typeof HUD.radioToast === 'function') HUD.radioToast(entry.botName, entry.team, entry.text);
      }
    } else if (m.t === 'util_sync') {
      if (m.payload && typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility && typeof window.RoundReplay.Utility.applySyncPayload === 'function') {
        window.RoundReplay.Utility.applySyncPayload(m.payload);
      }
    } else if (m.t === 'replay_sync') {
      this._applyReplaySyncPayload(m.payload || m, m.mg);
    } else if (m.t === 'replay_sync_chunk') {
      const reasm = this._ensureReplayChunkReassembler();
      if (reasm) {
        if (this._replayChunkMatchGen !== this.matchGen) {
          reasm.reset();
          this._replayChunkMatchGen = this.matchGen;
        }
        const res = reasm.push(m);
        if (res && res.complete && res.payload) {
          this._applyReplaySyncPayload(res.payload, m.mg);
        }
      }
    } else if (m.t === 'ach_v9') {
      // R03-R05 & C05 (#13): 客户端仅接收并持久化归属本人的权威成就/军牌/动态阶段，严格拒绝观战、回放、试射、旧轮与重复 eid 包
      if (this._isReplayOrSpectatorView()) return;
      if (m.actorId != null && this.myId != null && String(m.actorId) !== String(this.myId)) return;
      this._syncReactiveMatchGen();
      const rawRd = m.round !== undefined ? m.round : m.rd;
      const hasRd = rawRd != null && Number.isSafeInteger(Number(rawRd)) && Number(rawRd) >= 0;
      const evRd = hasRd ? Number(rawRd) : null;
      if (m.eid != null) {
        const achKey = `ach_v9:${m.mg != null ? m.mg : this.matchGen}:${evRd != null ? evRd : 'na'}:${String(m.eid)}`;
        if (this._seenAchV9Keys.has(achKey)) return;
        this._seenAchV9Keys.add(achKey);
        if (this._seenAchV9Keys.size > 512) {
          const oldest = this._seenAchV9Keys.values().next().value;
          if (oldest !== undefined) this._seenAchV9Keys.delete(oldest);
        }
      }
      if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.applyRemoteAward === 'function') {
        const achMatchId = m.matchId || this.g.matchId || ('m_' + (this.matchGen || 1));
        const achRound = evRd != null ? evRd : ((this.g.mode && this.g.mode.round) || 0);
        const res = window.AchievementsV9.applyRemoteAward({
          eid: m.eid,
          matchId: achMatchId,
          round: achRound,
          modeId: m.modeId || (this.g.mode && this.g.mode.id) || (this.g.opts && this.g.opts.mode) || 'comp',
          awards: Array.isArray(m.awards) ? m.awards : [],
          dogtagBadges: Array.isArray(m.dogtagBadges) ? m.dogtagBadges : [],
          combinedDisplay: m.combinedDisplay || '',
          game: this.g,
          isSpectator: false,
          isTestFire: !!this.g.isTestFire,
        });
        // V8 `ev` 管线（kill -> HUD.onKillConfirm / medal -> KillcamMVP.confirmDefuse）已以权威 eventId 与详情
        // 触发 last_bullet 与 clutch_defuse 的 HUD 横幅；此处保留两者 R05 生涯入库，仅对非 V8 成就弹出 HUD。
        const hudAchs = (res && res.applied && Array.isArray(res.achievements))
          ? res.achievements.filter((a) => a && a.id !== 'last_bullet' && a.id !== 'clutch_defuse')
          : [];
        if (hudAchs.length && typeof HUD !== 'undefined' && typeof HUD.onAchievement === 'function') {
          if (res.combinedDisplay) {
            const first = hudAchs[0];
            HUD.onAchievement({
              matchId: achMatchId,
              round: achRound,
              eventId: m.eid ? (m.eid + ':' + first.id) : undefined,
              type: first.id,
              id: first.id,
              title: res.combinedDisplay,
              desc: first.desc,
              subtitle: first.desc,
              color: first.color,
              tier: Math.max(...hudAchs.map((a) => a.tier || 2)),
            });
          } else {
            for (const aMeta of hudAchs) {
              HUD.onAchievement({
                matchId: achMatchId,
                round: achRound,
                eventId: m.eid ? (m.eid + ':' + aMeta.id) : undefined,
                type: aMeta.id,
                id: aMeta.id,
                title: aMeta.name,
                desc: aMeta.desc,
                subtitle: aMeta.desc,
                color: aMeta.color,
                tier: aMeta.tier,
              });
            }
          }
        }
      }
      if (m.reactiveStage != null && Number.isFinite(Number(m.reactiveStage)) && this._isRoundAllowedForReactive(rawRd)) {
        const effRd = evRd != null ? evRd : this._getCurrentRound();
        this._reactiveRound = Math.max(this._reactiveRound || -1, effRd);
        if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.onRoundKill === 'function' && this.myId != null) {
          CosmeticsV9.onRoundKill(this.myId, Math.max(1, Number(m.reactiveStage)));
        }
        if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') {
          Skins.setReactiveStage(Number(m.reactiveStage));
        }
      }
    } else if (m.t === 'reactive_stage') {
      this._handleReactiveStageMessage(m);
    } else if (m.t === 'match_summary') {
      if (m.summary && typeof m.summary === 'object' && this.g) {
        this._publicMatchSummary = m.summary;
        if (typeof this.g.applyMatchSummary === 'function') {
          this.g.applyMatchSummary(m.summary);
        } else {
          const clean = Object.assign({}, m.summary, { xpGain: 0, levelBefore: null, levelAfter: null, unlocks: [] });
          this.g.matchSummary = clean;
        }
        if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.setMatchOver === 'function') {
          window.RoundReplay.setMatchOver(true);
        }
      }
    } else if (m.t === 'coop_cp') {
      if (typeof Parkour !== 'undefined' && typeof Parkour.onCoopCheckpoint === 'function') {
        Parkour.onCoopCheckpoint({
          pid: Number(m.pid) || from,
          name: m.name || '',
          cpIndex: m.cpIndex,
          total: m.total,
          elapsedMs: m.elapsedMs,
        });
      }
    }
  }

  _breakEvent(ev) {
    const world = this.g.world;
    const br = world?.getBreakable(ev.id);
    if (!br || !world.beginBreakableRound(ev.round)) return;
    const rawStage = ev.st !== undefined ? ev.st : ev.stage;
    const maxStage = br.maxStage || 2;
    const targetStage = Number.isInteger(rawStage)
      ? rawStage
      : (ev.t === 'breakable_hit' && ev.broken !== true ? Math.min(1, maxStage) : maxStage);
    if (targetStage < maxStage && typeof world.mergeBreakableStages === 'function') {
      if ((br.stage || 0) >= targetStage) return;
      const prevStage = br.stage || 0;
      world.mergeBreakableStages([{ id: ev.id, stage: targetStage }], ev.round, false);
      world.onBreakableStage?.(br, prevStage, targetStage, this._safeVec3(ev.p) || br.center, this._safeVec3(ev.n));
      return;
    }
    if (br.broken) return;
    world.mergeBrokenBreakables([ev.id], ev.round);
    world.onBreakableShatter?.(br, this._safeVec3(ev.p) || br.center, this._safeVec3(ev.n));
  }

  _ingestEvents(list) {
    if (!Array.isArray(list)) return;
    const myId = this.myId;
    for (const ev of list) {
      if (!ev || typeof ev !== 'object' || typeof ev.t !== 'string') continue;
      if (
        ev.a === myId || ev.v === myId || ev.k === myId || ev.s === myId ||
        (ev.t === 'zeus' && ev.id === myId) ||
        ev.t === 'clr' || ev.t === 'ping' || ev.t === 'fire' || ev.t === 'ext' || ev.t === 'radio' ||
        ev.t === 'brk' || ev.t === 'drop' || ev.t === 'undrop' ||
        ev.t === 'smoke_disrupt' || ev.t === 'door' || ev.t === 'props' ||
        ev.t === 'zombie_infect' || ev.t === 'zombie_supply' || ev.t === 'zombie_hero' || ev.t === 'zombie_rage' ||
        ev.t === 'v9_bolt' || ev.t === 'v9_bolt_hit' || ev.t === 'v9_flare' || ev.t === 'v9_flare_land' ||
        ev.t === 'v9_supply' || ev.t === 'v9_supply_claim' || ev.t === 'v9_knife' || ev.t === 'v9_knife_hit' || ev.t === 'v9_knife_rec' || ev.t === 'v9_mode_ev'
      ) {
        try { this.event(ev); } catch (err) { console.warn('[NetClient] malformed event ignored:', ev.t, err); }
      } else {
        this.evq.push(ev);
      }
    }
  }

  _applySelfEvents(events) {
    const P = this.g && this.g.player;
    if (!P || this.isSpectator) return;
    const now = this.now();
    for (const ev of events) {
      if (ev.t === 's2') {
        // 已本地预测的开镜滴声/切枪音/三连发切换音去重
        if (ev.n === 'dry' && now < this._predScopeUntil) continue;
        if (ev.n === 'deploy' && now < this._predDrawUntil) continue;
        if (ev.n === 'burst_toggle' && now < this._predBurstUntil) continue;
        Sound.play(ev.n, { vol: ev.v, rate: ev.r || 1 });
        continue;
      }
      if (ev.t === 'pickup_ok') {
        if (this.g && typeof this.g.handleRemotePickupConfirm === 'function') {
          this.g.handleRemotePickupConfirm(ev);
        }
        if (this.g && typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
          const md = this.g.mode;
          window.RoundReplay.recordEvent({
            eventId: ev.eventId != null ? ('pickup_' + ev.eventId) : undefined,
            type: ev.swappedFrom ? 'swap' : 'pickup',
            absTime: this.g.time || 0,
            matchGen: this.matchGen || this.g.matchGen || 1,
            round: (md && md.round) || 1,
            half: (md && md._halftimeDone) ? 2 : 1,
            actorId: P.id,
            actorName: P.name,
            team: P.team,
            pos: P.pos,
            weaponId: ev.wid || '',
            weaponName: ev.name || ev.wid || '',
            visibleToTeams: [P.team],
          });
        }
        continue;
      }
      if (ev.t === 'fire' && this._consumePredQueue(this._predFireEvTimes)) continue;
      if (ev.t === 'draw' && now < this._predDrawUntil && ev.id === P.weapon?.id) continue;
      if (ev.t === 'reload' && now < this._predReloadUntil) continue;
      P.events.push(ev);
    }
  }

  // ---------------- 名单：建 / 删镜像角色 ----------------
  roster(list) {
    if (!Array.isArray(list) || !this.g) return;
    const g = this.g, seen = new Set();
    const zs = this._welcomeZombieState;
    for (const r of list) {
      if (!r || typeof r !== 'object' || r.n == null) continue;
      seen.add(r.n);
      let a = this.byId.get(r.n);
      if (!this.isSpectator && r.pid === this.conn.id) {
        a = g.player;
        if (this.me !== a || a.id !== r.n) {
          if (this.byId.get(a.id) === a) this.byId.delete(a.id);
          a.id = r.n; this.me = a; this.byId.set(r.n, a);
        }
        a.name = typeof r.name === 'string' ? r.name : a.name;
      } else if (!a) {
        a = g.createMirror(r);
        a.id = r.n; this.byId.set(r.n, a);
      }
      a.name = typeof r.name === 'string' ? r.name : (a.name || '玩家');
      a.pid = Number(r.pid) || 0;
      a.isBot = !!r.bot;
      const isLocalPlayer = !this.isSpectator && a === g.player;
      if (!isLocalPlayer) {
        a.ping = r.ping;
        if (r.lossPct != null) a.lossPct = Number(r.lossPct) || 0;
        if (typeof r.transport === 'string') a.transport = r.transport;
      }
      a.userId = typeof r.userId === 'string' ? r.userId : '';
      a.rankId = typeof r.rankId === 'string' ? r.rankId : '';
      a.verified = !!r.verified;
      if (!isLocalPlayer || !this._initialLoadoutSynced) {
        if (typeof r.dogtagStyle === 'string') a.dogtagStyle = r.dogtagStyle;
        if (typeof r.mvpMusicKit === 'string') a.mvpMusicKit = r.mvpMusicKit;
        if (typeof r.gloveId === 'string') a.gloveId = r.gloveId;
      }
      // 首次名单落地时，把 DO welcome.zombieState 立即应用到对应角色（防首帧 st 尚未到达前模型错态）
      if (zs) {
        const keyPid = Number(r.pid) || Number(r.n);
        if (Array.isArray(zs.infectedPids) && (zs.infectedPids.includes(keyPid) || zs.infectedPids.includes(r.n)) && !a.isZombie) {
          a.team = 'T';
          a.isZombie = true;
          a.isHero = false;
          if (typeof FunModes !== 'undefined' && FunModes.applyZombieModelStyle) FunModes.applyZombieModelStyle(a, false);
        } else if (Array.isArray(zs.heroPids) && (zs.heroPids.includes(keyPid) || zs.heroPids.includes(r.n)) && !a.isHero) {
          a.isHero = true;
          a.isZombie = false;
          if (typeof FunModes !== 'undefined' && FunModes.applyHeroModelStyle) FunModes.applyHeroModelStyle(a);
        }
      }
    }
    if (zs && list.length > 0) this._welcomeZombieState = null;
    for (const [id, a] of this.byId) if (!seen.has(id) && a !== g.player) { g.removeActor(a); this.byId.delete(id); }
  }

  // ---------------- 低频/变更状态包（武器/弹药/护甲/金钱/统计/皮肤/Zeus/Decoy） ----------------
  applyStatePacket(rows, hostTime) {
    if (!this.g || !Array.isArray(rows)) return;
    const g = this.g, P = g.player, md = g.mode;
    if (g.opts?.sameLoadout && Number.isFinite(hostTime)) {
      if (hostTime < this._lastInventoryTime) return;
      this._lastInventoryTime = hostTime;
    }
    for (const st of rows) {
      if (!Array.isArray(st) || st.length < 10) continue;
      const a = this.byId.get(st[0]);
      if (!a) continue;
      const isMe = !this.isSpectator && a === P;
      const moneyBefore = a.money;
      a.armor = st[1];
      a.money = st[2];
      a.kills = st[3];
      a.deaths = st[4];
      a.assists = st[5];
      a.mvp = st[6];
      a.headshots = st[11] || 0;
      a.damageDealt = st[12] || 0;
      a.arLevel = st[14] || 0;
      a.arProgress = st[15] || 0;
      // v5 扩展状态同步：完整血量（生化 5500 HP / 剑圣 1500 HP 不受 uint8 255 限制）、生化/大头/挂件/磨损
      if (st.length > 17) {
        const fullHp = Number(st[16]);
        const maxHp = Math.max(100, Number(st[17]) || 100);
        a.maxHp = maxHp;
        if (Number.isFinite(fullHp) && (maxHp > 255 || fullHp > 255)) a.hp = fullHp;
      }
      if (st.length > 18) {
        const zf = Number(st[18]) || 0;
        const wasZombie = !!a.isZombie;
        const wasHero = !!a.isHero;
        a.isZombie = !!(zf & 1);
        a.isMotherZombie = !!(zf & 2);
        a.isHero = !!(zf & 4);
        a.canBecomeHero = !!(zf & 8);
        if (zf & 16) a.zombieRageT = Math.max(a.zombieRageT || 0, 0.25);
        else a.zombieRageT = 0;
        if (st.length > 19) a.zombieRageCD = Number(st[19]) || 0;
        if (st.length > 20) a.zombieDmgBuff = Number(st[20]) || 1.0;
        if (typeof FunModes !== 'undefined') {
          if (a.isZombie && !wasZombie && FunModes.applyZombieModelStyle) FunModes.applyZombieModelStyle(a, a.isMotherZombie);
          else if (a.isHero && !wasHero && FunModes.applyHeroModelStyle) FunModes.applyHeroModelStyle(a);
        }
      }
      if (st.length > 21) {
        const bhs = Number(st[21]) || 1.0;
        if (Math.abs((a.bigheadScale || 1.0) - bhs) > 0.05) {
          a.bigheadScale = bhs;
          if (a.model && a.model.head) a.model.head.scale.setScalar(bhs);
        }
      }
      if (st.length > 22 && Array.isArray(st[22])) {
        const wid = st[7] || '';
        if (wid) {
          if (!a.remoteCharms) a.remoteCharms = {};
          if (!a.remoteWear) a.remoteWear = {};
          a.remoteCharms[wid] = st[22][0] || 'none';
          a.remoteWear[wid] = typeof st[22][1] === 'number' ? st[22][1] : 0.08;
        }
      }
      if (st.length > 23 && Array.isArray(st[23]) && !isMe) {
        const pVal = Number(st[23][0]);
        a.ping = (Number.isFinite(pVal) && pVal >= 0) ? pVal : null;
        const lVal = Number(st[23][1]);
        a.lossPct = Number.isFinite(lVal) ? clamp(lVal, 0, 100) : 0;
        if (typeof st[23][2] === 'string') a.transport = st[23][2];
      }
      if (md && md.id === 'armsrace') {
        const lastTier = ((md.ladder && md.ladder.length) || 12) - 1;
        a.overrideSkin = (a.arLevel || 0) >= lastTier ? 'gold' : null;
      }
      if (isMe && a.money > moneyBefore && !md.infiniteMoney) HUD.moneyFlash();
      this.syncInvFromState(a, st, isMe, hostTime);
      if (st.length > 25 && st[25] && typeof st[25] === 'object') {
        const ext = st[25];
        if (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.applyActorState === 'function') {
          WeaponsV9.applyActorState(a, ext);
        }
        if (ext.hasTk && a.inv && !a.inv.throwingKnife && this._hasWeapon('throwing_knife')) {
          const tk = new WeaponInst('throwing_knife');
          if (Number.isFinite(Number(ext.tkMag))) tk.mag = Math.max(0, Number(ext.tkMag));
          if (Number.isFinite(Number(ext.tkRes))) tk.reserve = Math.max(0, Number(ext.tkRes));
          a.inv.throwingKnife = tk;
        }
        if (ext.tkActive && a.inv && a.inv.throwingKnife && (!isMe || this.now() >= this._predSlotUntil)) {
          a.slot = 'throwingKnife';
          a.weapon = a.inv.throwingKnife;
        }
        if (ext.sh != null) a.shieldRaised = !!ext.sh;
        if (typeof ext.ph === 'string') { a.propId = ext.ph; a.propDisguiseId = ext.ph; }
        if (a.weapon && Number.isFinite(Number(ext.lcl)) && Number(ext.lcl) >= 0) {
          a.weapon.leverCycleLeft = Number(ext.lcl);
        }
        if (ext.fcd != null && g._v9Flares && typeof g._v9Flares.setCooldownReadyAt === 'function') {
          const rem = Math.max(0, Number(ext.fcd) || 0);
          g._v9Flares.setCooldownReadyAt(a.id, (g.time || 0) + rem);
        }
      }
    }
  }

  syncInvFromState(a, st, isMe, hostTime) {
    const g = this.g;
    if (!a || !a.inv || !Array.isArray(st) || !Array.isArray(st[9]) || st[9].length < 12) return;
    const I = a.inv, v = st[9];
    const now = this.now();
    const slotInst = (cur, id, mag, res) => {
      if (!id || !this._hasWeapon(id)) return null;
      const w = cur && cur.id === id ? cur : new WeaponInst(id);
      const safeMag = Number.isFinite(Number(mag)) ? Math.max(0, Number(mag)) : w.mag;
      const safeRes = Number.isFinite(Number(res)) ? Math.max(0, Number(res)) : w.reserve;
      // 本地刚预测开枪时，避免旧快照让弹匣数字短暂回弹
      if (isMe && now < this._predMagUntil && this._predMagWid === id && cur && cur.id === id && safeMag > cur.mag) {
        w.reserve = safeRes;
        return w;
      }
      w.mag = safeMag;
      w.reserve = safeRes;
      return w;
    };
    const oldPrimary = I.primary, oldSecondary = I.secondary;
    I.primary = slotInst(I.primary, v[0], v[1], v[2]);
    I.secondary = slotInst(I.secondary, v[3], v[4], v[5]);
    const knifeId = this._hasWeapon(v[6]) ? v[6] : 'knife';
    if (!I.knife || I.knife.id !== knifeId) I.knife = new WeaponInst(knifeId);
    I.nades.he = Number(v[7]) || 0; I.nades.flash = Number(v[8]) || 0; I.nades.smoke = Number(v[9]) || 0;
    I.nades.molotov = v.length > 12 ? (Number(v[12]) || 0) : 0;
    I.nades.decoy = v.length > 13 ? (Number(v[13]) || 0) : 0;
    const hasZeus = v.length > 14 ? !!v[14] : false;
    I.zeus = hasZeus ? (I.zeus && I.zeus.id === 'zeus' ? I.zeus : new WeaponInst('zeus')) : null;
    if (v.length > 15) {
      if (v[15] && this._hasWeapon('throwing_knife')) {
        const tk = (I.throwingKnife && I.throwingKnife.id === 'throwing_knife') ? I.throwingKnife : new WeaponInst('throwing_knife');
        if (v.length > 16 && Number.isFinite(Number(v[16]))) tk.mag = Math.max(0, Number(v[16]));
        if (v.length > 17 && Number.isFinite(Number(v[17]))) tk.reserve = Math.max(0, Number(v[17]));
        I.throwingKnife = tk;
      } else {
        I.throwingKnife = null;
      }
    }
    I.c4 = !!v[10]; I.defuser = !!v[11];

    const slot = NET_SLOTS[st[8]] || 'knife';
    const wid = this._hasWeapon(st[7]) ? st[7] : '';
    const skinId = (typeof Skins !== 'undefined') ? Skins.byIndex(st[10] || 0) : 'default';

    // 房主确认拾取/购买的新实例优先于旧切枪预测，避免背包已换、手里仍是旧枪。
    const acquired = (slot === 'primary' && I.primary && I.primary !== oldPrimary) ||
      (slot === 'secondary' && I.secondary && I.secondary !== oldSecondary);
    if (isMe && acquired) {
      this._predSlotUntil = this._predScopeUntil = this._predReloadUntil = 0;
      this._predBurstUntil = this._predMagUntil = this._predRecoilUntil = 0;
      this._pBurstQ = this._pBurstT = this._pRevCharge = 0;
      this._pRevCharging = false;
      a.scoped = a.rezoom = a.adsAmount = a.recoilIdx = a.fireInacc = 0;
      a.reloading = false;
      if (a.slot !== slot) a.lastSlot = a.slot;
    }
    // 如果客户端刚刚预测了切枪，在保护期内暂不回滚 slot/weapon
    if (isMe && now < this._predSlotUntil && a.weapon && a.slot !== slot) {
      return;
    }

    const prevWid = a.weapon ? a.weapon.id : '';
    let w = a.weapon;
    if (!w || w.id !== wid || acquired) {
      if (!wid) w = I.knife;
      else if (slot === 'primary' && I.primary && I.primary.id === wid) w = I.primary;
      else if (slot === 'secondary' && I.secondary && I.secondary.id === wid) w = I.secondary;
      else if (slot === 'knife' && I.knife.id === wid) w = I.knife;
      else if (slot === 'zeus' && I.zeus) w = I.zeus;
      else if (slot === 'throwingKnife' || wid === 'throwing_knife') {
        if (!I.throwingKnife && this._hasWeapon('throwing_knife')) I.throwingKnife = new WeaponInst('throwing_knife');
        w = I.throwingKnife || new WeaponInst('throwing_knife');
      }
      else w = new WeaponInst(wid);
      a.weapon = w;
    }
    if (isMe && acquired && w) {
      // 本地对局和房主的时间原点不同。仅首次装备时换算，后续弹药包不重启掏枪。
      const localTime = g?.time ?? a.game?.time ?? 0;
      const deadlines = st[24];
      const oneWay = clamp((this.rtt || 0) / 2000, 0, 0.25);
      let draw = (w.def.draw || 1) * 0.85, fire = draw;
      if (Number.isFinite(hostTime) && deadlines === null) {
        draw = fire = 0;
      } else if (Number.isFinite(hostTime) && Array.isArray(deadlines) && Number.isFinite(deadlines[0])) {
        const hostNow = Math.max(hostTime, this._lastSnapHost || 0) + oneWay;
        draw = clamp(deadlines[0] - hostNow, 0, 5);
        fire = Number.isFinite(deadlines[1]) ? clamp(deadlines[1] - hostNow, draw, 5) : draw;
      }
      a.drawEnd = this._pDrawEnd = localTime + draw;
      this._pNextFire = localTime + fire;
    }
    if (w && !(isMe && now < this._predBurstUntil)) w.burst = !!st[13];
    if (!isMe && w) {
      if (!a.skins) a.skins = {};
      a.skins[w.id] = skinId;
      if (wid && prevWid && prevWid !== wid && g && g.spectating && g.specFirstPerson && g.viewTarget === a) {
        a.events.push({ t: 'draw', id: wid });
      }
    }
    if (a.model && w) a.model.setWeapon(w.id, skinId, a.wearOf ? a.wearOf(w.id) : 0);
    if (slot === 'nade') a.nadeId = wid;
    a.slot = slot;
  }

  // ---------------- 自己/全局：高频位姿快照同步 ----------------
  applySelf(m) {
    if (!this.g || !m || !m.m || typeof m.m !== 'object' || !Array.isArray(m.A)) return;
    const g = this.g, P = g.player, M = m.m;
    if (M.rd < (g.mode?.round || 0)) return;
    if (g.mode && g.opts?.sameLoadout && M.sl && Number.isSafeInteger(M.rd)) {
      const current = g.mode.sameLoadout;
      if (current?.round === M.rd && current.kitId !== M.sl) return;
      if (!current || M.rd > current.round) {
        if ((M.sle || M.sln) && typeof ModesV9 !== 'undefined' && ModesV9.EXTENDED_KITS && ModesV9.EXTENDED_KITS[M.sl]) {
          g.mode.sameLoadout = { enabled: true, round: M.rd, kitId: M.sl, kitVersion: 2, kit: ModesV9.EXTENDED_KITS[M.sl], extended: true, extendedKits: !!M.sle, infiniteNades: !!M.sln, buyLocked: true };
        } else {
          const baseSt = SameLoadout.state(M.rd, M.sl);
          g.mode.sameLoadout = (M.sle || M.sln)
            ? Object.assign({}, baseSt, { kitVersion: 2, extended: !!M.sle, extendedKits: !!M.sle, infiniteNades: !!M.sln })
            : baseSt;
        }
      }
    }
    if (g.mode && M.mv9) {
      if (typeof g.mode.applySnapshot === 'function') g.mode.applySnapshot(M.mv9);
      else g.mode._v9Snap = M.mv9;
    }
    if (g.mode && M.siteLock) g.mode.lockedSite = M.siteLock;
    const rawMe = (!this.isSpectator && (m.me || (m.M && typeof m.M === 'object' && m.M[this.conn.id]))) || null;
    if (rawMe && typeof rawMe === 'object') {
      if (!this._lastMeMeta) this._lastMeMeta = {};
      delete this._lastMeMeta.nc;
      delete this._lastMeMeta.ev;
      Object.assign(this._lastMeMeta, rawMe);
    } else if (this._lastMeMeta) {
      delete this._lastMeMeta.nc;
      delete this._lastMeMeta.ev;
    }
    const me = !this.isSpectator ? this._lastMeMeta : null;
    const wasOver = !!g.over;
    g.frozen = !!M.fr; g.over = !!M.ov; g.infiniteAmmo = !!M.ia;
    g.timeoutLeft = Number(M.to) || 0;
    g.timeoutTeam = typeof M.tot === 'string' ? M.tot : '';
    const md = g.mode;
    if (md) {
      if (typeof M.ph === 'string') md.phase = M.ph;
      if (Array.isArray(M.sc) && M.sc.length >= 2 && md.score) {
        md.score.CT = Number(M.sc[0]) || 0;
        md.score.T = Number(M.sc[1]) || 0;
      }
      if (Array.isArray(M.ls) && M.ls.length >= 2) {
        if (!md.lossStreak) md.lossStreak = { CT: 0, T: 0 };
        md.lossStreak.CT = Math.max(0, Math.min(4, Number(M.ls[0]) || 0));
        md.lossStreak.T = Math.max(0, Math.min(4, Number(M.ls[1]) || 0));
      }
      if (M.htd != null) md._halftimeDone = !!M.htd;
      if (Number.isFinite(Number(M.hlf)) && Number(M.hlf) >= 1) md.half = Math.round(Number(M.hlf));
      md.tl = M.tl;
      const snapActorTeams = {};
      for (let ai = 0; ai < m.A.length; ai++) {
        const ar = m.A[ai];
        if (Array.isArray(ar) && ar.length >= 2 && ar[0] != null) {
          snapActorTeams[String(ar[0])] = (ar[1] & 1) ? 'T' : 'CT';
        }
      }
      if (M.rd != null && Number.isFinite(Number(M.rd))) {
        const nextRd = Number(M.rd);
        g.beginDropRound?.(nextRd);
        this._advanceEnvRound(nextRd, m.ht);
        md.round = nextRd;
        const RR = (typeof window !== 'undefined' && window.RoundReplay) ? window.RoundReplay : null;
        if (RR && typeof RR.beginRound === 'function' && nextRd >= 1) {
          const rrMg = this.matchGen || g.matchGen || 1;
          const rrHalf = (Number.isFinite(Number(M.hlf)) && Number(M.hlf) >= 1)
            ? (Math.round(Number(M.hlf)) === 2 ? 2 : 1)
            : (md._halftimeDone ? 2 : 1);
          const rrKey = `${rrMg}|${rrHalf}|${nextRd}`;
          const rrState = typeof RR.getState === 'function' ? RR.getState() : null;
          const needsInit = !rrState || rrState.activeRecordKey !== rrKey || this._lastReplayRoundKey !== rrKey;
          if (needsInit) {
            this._lastReplayRoundKey = rrKey;
            RR.beginRound({
              matchGen: rrMg,
              round: nextRd,
              half: rrHalf,
              mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust',
              startTime: g.time || 0,
              actors: g.actors,
              actorTeams: snapActorTeams,
            });
          } else if (typeof RR.syncActorTeams === 'function' && Object.keys(snapActorTeams).length > 0) {
            RR.syncActorTeams(snapActorTeams, { matchGen: rrMg, half: rrHalf, round: nextRd });
          }
        }
      }
      g.world?.beginBreakableRound?.(M.rd);
      md.cb = !this.isSpectator && !!(me && me.cb);
      md.bt = !this.isSpectator && me ? (Number(me.bt) || 0) : 0;
      if (typeof md.syncBomb === 'function') md.syncBomb(M.b);
    }

    // 终局翻转为 over 时，非观战加入端立即持久化个人生涯统计到 sandstorm_career_v1 并启动赛后 3D MVP 特写
    // R06 (#14): 无论 match_summary 先于还是晚于终局快照到达，都用本机权威个人公式重新绑定个人 XP/段位/解锁
    if (!wasOver && g.over) {
      if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.setMatchOver === 'function') {
        window.RoundReplay.setMatchOver(true);
      }
      if (this._publicMatchSummary && typeof g.applyMatchSummary === 'function') {
        g.applyMatchSummary(this._publicMatchSummary);
      } else if (!g.matchSummary && typeof g.buildMatchSummary === 'function') {
        g.buildMatchSummary();
      }
      if (!this.isSpectator && typeof g.recordCareerLocal === 'function') g.recordCareerLocal();
      if (typeof KillcamMVP !== 'undefined' && KillcamMVP.startMvpPodium) KillcamMVP.startMvpPodium(g);
    }

    if (M.ph === 'freeze' && this.lastPh !== 'freeze') {
      for (const a of g.actors) a.roundKills = 0;
      if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.resetRoundReactive === 'function') CosmeticsV9.resetRoundReactive();
      if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') Skins.setReactiveStage(0);
      if (!this.isSpectator && P.alive && md && md.cb && Settings.data.autoOpenBuy !== false) HUD.openBuy(g);
    }
    this.lastPh = M.ph;

    if (this.isSpectator) {
      P.alive = false;
      P.hp = 0;
      g.spectating = true;
      g.deathT = Math.max(g.deathT, 10);
      HUD.hideDeath();
      return;
    }

    const row = this.me && m.A.find((x) => Array.isArray(x) && x.length >= 14 && x[0] === P.id);
    if (!row) return;
    const fl = row[1];
    const team = (fl & 1) ? 'T' : 'CT';
    const alive = !!(fl & 2);
    const wasAlive = P.alive;
    if (team !== P.team) {
      P.team = team;
      g.resetModel(P, true);
      g.vm.setTeam(P.team);
      if (typeof g.applyCosmeticLoadoutForActor === 'function') g.applyCosmeticLoadoutForActor(P);
      this._initialLoadoutSynced = true;
      this.syncLocalLoadout(P);
      if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.syncActorTeams === 'function') {
        const rrHalf = (md && Number.isFinite(Number(md.half)) && md.half >= 1)
          ? (md.half === 2 ? 2 : 1)
          : ((md && md._halftimeDone) ? 2 : 1);
        window.RoundReplay.syncActorTeams({ [P.id]: P.team }, {
          matchGen: this.matchGen || g.matchGen || 1,
          half: rrHalf,
          round: (md && md.round) || 1,
        });
      }
    } else if (!this._initialLoadoutSynced) {
      this._initialLoadoutSynced = true;
      if (typeof g.applyCosmeticLoadoutForActor === 'function') g.applyCosmeticLoadoutForActor(P);
      this.syncLocalLoadout(P);
    }

    if (!((P.maxHp || 100) > 255 && row[12] >= 255)) P.hp = row[12];
    P.helmet = !!(fl & 512);
    P.spottedT = (fl & 1024) ? g.time : -9;

    const srvX = Number(row[2]), srvY = Number(row[3]), srvZ = Number(row[4]);
    const validPos = Number.isFinite(srvX) && Number.isFinite(srvY) && Number.isFinite(srvZ);
    const respawned = (row[13] & 0xff) !== (P.spawnSeq & 0xff);
    if (respawned) {
      this.resetPrediction();
      if (alive && validPos) {
        P.spawnAt(new THREE.Vector3(srvX, srvY, srvZ), Number(row[8]) || 0);
        P.spawnTime = g.time;
        HUD.hideDeath(); g.flashAmt = 0; g.deathT = 0;
      }
      P.spawnSeq = row[13] & 0xff;
      if (me && me.cs != null) this._lastNetCorrSeq = me.cs & 0xff;
    } else if (alive && wasAlive && validPos) {
      // 房主位置纠偏回拉（_netCorrected / cs 序号递增 或 偏差超阈值）：杜绝冻结/穿墙/抖动截断后永久脱节
      const hasCorr = !!(me && (me.nc || (me.cs != null && (me.cs & 0xff) !== this._lastNetCorrSeq)));
      if (me && me.cs != null) this._lastNetCorrSeq = me.cs & 0xff;
      const dx = srvX - P.pos.x, dy = srvY - P.pos.y, dz = srvZ - P.pos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      const spd = Math.hypot(P.vel.x, P.vel.z);
      const rttSec = clamp((this.rtt || 0) / 1000, 0, 0.25);
      const allowDist = 0.6 + spd * rttSec * 1.15; // 静止时 allowDist^2 === 0.36
      const overThresh = distSq > allowDist * allowDist;
      if (hasCorr || overThresh) {
        const hardSnap = distSq > 9.0 || g.frozen || P.planting || P.defusing;
        const blend = hardSnap ? 1 : (hasCorr ? 0.5 : 0.35);
        P.pos.set(
          lerp(P.pos.x, srvX, blend),
          lerp(P.pos.y, srvY, blend),
          lerp(P.pos.z, srvZ, blend),
        );
        if (hardSnap) {
          P.prevPos.copy(P.pos);
          P.vel.set(Number(row[5]) || 0, Number(row[6]) || 0, Number(row[7]) || 0);
        }
      }
    }
    P.alive = alive;
    if (wasAlive && !P.alive) {
      P.sliding = false; P.scoped = 0; P.planting = false; P.defusing = false;
      this.resetPrediction();
    }

    const now = this.now();
    const srvReloading = !!(fl & 64);
    if (srvReloading || now >= this._predReloadUntil) P.reloading = srvReloading;
    const srvPlanting = !!(fl & 128);
    if (srvPlanting || now >= this._predPlantUntil) P.planting = srvPlanting;
    const srvDefusing = !!(fl & 256);
    if (srvDefusing || now >= this._predDefuseUntil) P.defusing = srvDefusing;
    const srvScoped = (fl >> 11) & 3;
    if (now >= this._predScopeUntil || srvScoped === P.scoped) {
      P.scoped = srvScoped;
    }
    P.shieldRaised = !!(fl & 8192);
    P.facingLocked = !!(fl & 16384);
    P.propFacingLocked = P.facingLocked;

    if (me) {
      this.recoil = me;
      if (me.vm != null) P.velMod = me.vm;
      if (me.pt != null) P.plantT = me.pt;
      if (me.dt != null) P.defuseT = me.dt;
      if (now >= this._predRecoilUntil) {
        if (me.ri != null) P.recoilIdx = me.ri;
        if (me.fi != null) P.fireInacc = me.fi;
      }
      if (me.zt != null) P.zoomT = me.zt;
      if (me.ev && me.ev.length) this._applySelfEvents(me.ev);
    }
  }

  // ---------------- 客户端本地武器预测（0ms 开火/开镜/切枪/换弹/三连发/安拆包冻结） ----------------
  predictWeapon(dt) {
    if (this.isSpectator) return;
    const g = this.g;
    if (!g) return;
    const P = g.player;
    if (!P || !P.alive) return;
    const c = P.cmd;
    const now = g.time;
    const wallNow = this.now();
    const grace = this._graceSec();

    // 1. 本地切枪预测（修复单颗手雷按 4 触发幻影切枪动画 + 支持 Zeus / 直选投掷物）
    if (c.slotReq) {
      let req = c.slotReq;
      if (typeof req === 'string' && req.startsWith('nade:')) req = req.slice(5);
      let targetSlot = req === 'last' ? P.lastSlot : req;
      let wNext = null;
      const nadeList = typeof GRENADE_ORDER !== 'undefined' ? GRENADE_ORDER : ['he', 'flash', 'smoke', 'molotov', 'decoy'];
      if (nadeList.includes(targetSlot)) {
        if (P.inv && P.inv.nades && P.inv.nades[targetSlot] > 0) {
          P.nadeId = targetSlot;
          targetSlot = 'nade';
          wNext = new WeaponInst(P.nadeId);
        }
      } else if (targetSlot === 'zeus') {
        wNext = (P.inv && P.inv.zeus) || null;
      } else if (targetSlot === 'throwingKnife') {
        wNext = (P.inv && P.inv.throwingKnife) || null;
      } else if (targetSlot === 'knife' && P.slot === 'knife' && P.inv && P.inv.zeus) {
        targetSlot = 'zeus';
        wNext = P.inv.zeus;
      } else {
        wNext = P.slotWeapon(targetSlot);
      }
      const sameNade = targetSlot === 'nade' && P.slot === 'nade' && P.weapon && wNext && wNext.id === P.weapon.id;
      if (wNext && wNext !== P.weapon && !sameNade) {
        if (P.slot !== targetSlot) P.lastSlot = P.slot;
        P.slot = targetSlot;
        P.weapon = wNext;
        P.reloading = false;
        P.scoped = 0; P.adsAmount = 0;
        P.planting = false;
        this._pBurstQ = 0;
        this._pBurstT = 0;
        this._pDrawEnd = now + (wNext.def.draw || 1) * 0.85;
        this._pNextFire = Math.max(this._pNextFire, this._pDrawEnd);
        P.recoilIdx = 0;
        P.events.push({ t: 'draw', id: wNext.id });
        Sound.play('deploy', { vol: 0.35 });
        this._predDrawUntil = wallNow + grace;
        this._predSlotUntil = wallNow + grace;
      }
    }

    const w = P.weapon;
    if (!w || !w.def) return;
    const def = w.def;

    // C4 安放与拆除冻结本地预测（消除 1×RTT 移动滑步与假拆延迟）
    const B = g.mode && g.mode.bomb;
    if (def.type === 'c4') {
      const inSite = !!(g.map && g.map.inSite && g.map.inSite(P.pos));
      const wantPlant = (c.attack || c.use) && P.onGround && inSite && g.mode.phase === 'live' && B && !B.planted && P.team === 'T';
      if (wantPlant) {
        if (!P.planting) { P.planting = true; this._predPlantUntil = wallNow + grace; }
      } else if (P.planting) {
        P.planting = false;
        this._predPlantUntil = wallNow + grace;
      }
    } else if (P.planting) {
      P.planting = false;
      this._predPlantUntil = wallNow + grace;
    }

    if (P.team === 'CT' && C4Clock.active(g.mode)) {
      const inRange = c.use && g.canDefuseAt(P);
      if (inRange) {
        if (!P.defusing) { P.defuseT = 0; P.defusing = true; this._predDefuseUntil = wallNow + grace; }
      } else if (P.defusing) {
        P.defusing = false;
        this._predDefuseUntil = wallNow + grace;
      }
    } else if (P.defusing) {
      P.defusing = false;
      this._predDefuseUntil = wallNow + grace;
    }

    // 预测状态下平滑衰减本地后坐力
    if (wallNow < this._predRecoilUntil) {
      const rec = (P.ducked ? 0.85 : 1) * (def.recovery || 0.35);
      P.fireInacc *= Math.exp(-dt * 3 / rec);
      if (now - (P.lastShot || -9) > (def.cycle || 0.1) * 1.25 + 0.02) {
        P.recoilIdx = Math.max(0, P.recoilIdx - dt * (def.recoilRecover || 50));
      }
      const pat = patternAt(def, P.recoilIdx);
      P.recoilP = damp(P.recoilP, pat[0], 30, dt);
      P.recoilY = damp(P.recoilY, pat[1], 30, dt);
      P.punchP = damp(P.punchP, 0, 12, dt);
      P.punchY = damp(P.punchY, 0, 12, dt);
      P.punchR = damp(P.punchR || 0, 0, 14, dt);
    }

    if (now < this._pDrawEnd || P.planting || P.defusing) return;
    if (def.type === 'grenade' || def.type === 'c4' || def.type === 'knife' || def.type === 'zeus') return;

    // 2. 本地三连发模式切换预测（Glock-18 / FAMAS）
    if (def.burstMode && !P.reloading && c.attack2Pressed) {
      w.burst = !w.burst;
      this._pBurstQ = 0;
      this._pBurstT = 0;
      Sound.play('burst_toggle', { vol: 0.45 });
      this._predBurstUntil = wallNow + grace;
    }

    // 3. 本地开镜预测（支持 AUG / SG 553 一档光学红点镜，W01 可变倍率精确步枪，以及 M02 仅盲狙拦截）
    const scopeAllowed = !(g.mode && typeof g.mode.canScope === 'function' && !g.mode.canScope(P));
    if (!scopeAllowed && P.scoped) P.scoped = 0;
    if (def.scope && scopeAllowed && !P.reloading) {
      const stages = (Array.isArray(def.zoom) && def.zoom.length) ? def.zoom.length : 2;
      const holdScope = Settings.data.scopeMode === 'hold';
      if (holdScope) {
        const want = !!c.attack2;
        const zoomToggle = stages > 1 && (c.scopeZoomPressed || (typeof Input !== 'undefined' && Input.bindPressed && Input.bindPressed('scopeZoom')));
        if (want && !P.scoped) {
          P.scoped = 1; P.zoomT = 0;
          Sound.play('dry', { vol: 0.25, rate: 1.6 });
          this._predScopeUntil = wallNow + grace;
        } else if (want && P.scoped && zoomToggle) {
          P.scoped = P.scoped === 1 ? 2 : 1; P.zoomT = 0;
          Sound.play('dry', { vol: 0.25, rate: 1.6 });
          this._predScopeUntil = wallNow + grace;
        } else if (!want && P.scoped) {
          P.scoped = 0; P.zoomT = 0;
          Sound.play('dry', { vol: 0.2, rate: 1.3 });
          this._predScopeUntil = wallNow + grace;
        }
      } else if (c.attack2Pressed) {
        P.scoped = (P.scoped + 1) % (stages + 1);
        P.zoomT = 0;
        Sound.play('dry', { vol: 0.25, rate: 1.6 });
        this._predScopeUntil = wallNow + grace;
      }
    }

    // 光学瞄具平滑 ADS 过渡（供 3D 红点/全息/ACOG 本地零延迟抬镜反馈）
    const adsTarget = (def.scope && P.scoped > 0 && !P.reloading) ? 1 : 0;
    P.adsAmount = damp(P.adsAmount || 0, adsTarget, 16, dt);

    // 4. 本地换弹预测（含空匣自动换弹与霰弹枪中断装填，支持 W02 右键齐发中断）
    const trigger = w.burst ? c.attackPressed : (def.auto ? c.attack : c.attackPressed);
    const dbAltTrigger = !!(def.doubleBarrel && c.attack2Pressed);
    if ((trigger || dbAltTrigger) && P.reloading && def.shellReload && w.mag > 0 && now >= this._pNextFire && !g.frozen && !g.noFire) {
      P.reloading = false;
    }
    const autoReloadPref = Settings.data.autoReload !== false;
    const autoEmpty = autoReloadPref && w.mag === 0 && this._pBurstQ === 0 && now >= this._pNextFire;
    if ((c.reload || (w.mag === 0 && c.attackPressed) || autoEmpty) && !P.reloading && w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) {
      P.reloading = true;
      P.reloadEnd = now + def.reload;
      P.scoped = 0;
      this._pBurstQ = 0;
      this._pBurstT = 0;
      this._pRevCharging = false;
      this._pRevCharge = 0;
      P.events.push({ t: 'reload', dur: def.reload, empty: w.mag === 0, id: def.id });
      this._predReloadUntil = wallNow + grace;
      return;
    }

    // 5. 三连发队列本地预测
    if (this._pBurstQ > 0) {
      if (P.reloading || g.frozen || g.noFire || w.mag <= 0 || !w.burst) {
        this._pBurstQ = 0;
        this._pBurstT = 0;
      } else {
        this._pBurstT -= dt;
        if (this._pBurstT <= 0) {
          this._pBurstQ--;
          this._predictFireOnce(now, true);
          if (this._pBurstQ > 0 && w.mag > 0) this._pBurstT = 0.055;
          else {
            this._pBurstQ = 0;
            this._pBurstT = 0;
            this._pNextFire = now + (def.id === 'glock' ? 0.34 : 0.28);
          }
        }
      }
    }

    // 6. 本地开火预测（0ms 枪声 + 枪口焰 + 持枪后坐 + 纯视觉曳光/墙面弹痕）
    const leverBlocked = !!(def.leverAction && (w.leverCycleLeft || 0) > 0);
    if (def.riotShield && c.attack2Pressed) {
      P.shieldRaised = !P.shieldRaised;
      const tSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('shield_toggle')) ? 'shield_toggle' : 'deploy';
      Sound.play(tSnd, { vol: 0.45 });
    }
    const canFire = !P.reloading && !leverBlocked && this._pBurstQ === 0 && now >= this._pNextFire &&
      P.sprintRecover <= 0 && !P.sprinting && !g.frozen && !g.noFire && !g.over;
    // W02 (#34) 双管霰弹枪右键双管齐发预测（剩 2 发扣 2 发 18 丸 0.48s；剩 1 发优雅回退单管 9 丸 0.28s）
    if (def.doubleBarrel && canFire && c.attack2Pressed && w.mag > 0) {
      const dbl = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.resolveDoubleBarrelFire === 'function')
        ? WeaponsV9.resolveDoubleBarrelFire(w, true, !!g.infiniteAmmo)
        : {
          barrels: w.mag >= 2 ? 2 : 1,
          shellsConsumed: w.mag >= 2 ? 2 : 1,
          pellets: w.mag >= 2 ? 18 : 9,
          cooldownSec: w.mag >= 2 ? 0.48 : 0.28,
          soundKey: w.mag >= 2 ? 'shot_db_shotgun_double' : 'shot_db_shotgun',
          kickMul: w.mag >= 2 ? 1.55 : 1.0,
        };
      const extraShell = Math.max(0, (dbl.shellsConsumed || 1) - 1);
      if (extraShell > 0 && !g.infiniteAmmo) w.mag = Math.max(0, w.mag - extraShell);
      const isDouble = (dbl.barrels || 1) >= 2;
      this._predictFireOnce(now, false, {
        doubleBarrel: isDouble,
        barrels: dbl.barrels || 1,
        pellets: dbl.pellets || (isDouble ? 18 : 9),
        cooldownSec: dbl.cooldownSec || dbl.cycleSec || (isDouble ? 0.48 : 0.28),
        soundKey: dbl.soundKey || (isDouble ? 'shot_db_shotgun_double' : 'shot_db_shotgun'),
        kickMul: (dbl.kickMul != null && Number.isFinite(dbl.kickMul)) ? dbl.kickMul : (isDouble ? 1.55 : 1.0),
      });
      return;
    }
    // R8 战术左轮专属预测：左键 0.18s 击锤蓄力重击；右键近距扇击（对齐 actor.js tryShoot）
    if (def.chargeFire) {
      if (canFire && w.mag > 0) {
        if (def.fanFire && (c.attack2Pressed || c.attack2)) {
          this._pRevCharge = 0;
          this._pRevCharging = false;
          this._predictFireOnce(now, false, { fan: true });
        } else if (c.attack) {
          if (!this._pRevCharging) {
            this._pRevCharging = true;
            this._pRevCharge = 0;
            Sound.play('dry', { vol: 0.32, rate: 1.35 });
            P.events.push({ t: 'charge', id: def.id, start: true });
          }
          this._pRevCharge += dt;
          if (this._pRevCharge >= def.chargeFire) {
            this._pRevCharge = 0;
            this._pRevCharging = false;
            this._predictFireOnce(now, false, { charged: true });
          }
        } else if (this._pRevCharging) {
          this._pRevCharging = false;
          this._pRevCharge = 0;
          P.events.push({ t: 'chargecancel', id: def.id });
        }
      } else {
        if (w.mag === 0 && (c.attackPressed || c.attack2Pressed) && canFire) {
          Sound.play('dry', { vol: 0.5 });
          this._pNextFire = now + 0.2;
        }
        this._pRevCharging = false;
        this._pRevCharge = 0;
      }
      return;
    }
    if (trigger && canFire) {
      if (w.mag > 0) {
        // W07 (#23): 信号枪客户端预测与房主权威共用冷却及模式/无效落点守卫，拒发时 0 扣弹、0 发声、0 后坐、0 fireBullet
        if (def.id === 'flare_gun' || def.flareGun) {
          const chk = typeof g.canFireFlare === 'function' ? g.canFireFlare(P, now) : { ok: true };
          if (!chk || chk.ok === false) {
            return;
          }
        }
        if (w.burst) {
          this._predictFireOnce(now, true);
          this._pBurstQ = Math.min(2, w.mag);
          if (this._pBurstQ > 0) this._pBurstT = 0.055;
          else this._pNextFire = now + (def.id === 'glock' ? 0.34 : 0.28);
        } else if (def.doubleBarrel) {
          const sgl = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.resolveDoubleBarrelFire === 'function')
            ? WeaponsV9.resolveDoubleBarrelFire(w, false, !!g.infiniteAmmo)
            : { barrels: 1, shellsConsumed: 1, pellets: 9, cooldownSec: 0.28, soundKey: 'shot_db_shotgun' };
          this._predictFireOnce(now, false, {
            doubleBarrel: false,
            barrels: 1,
            pellets: sgl.pellets || 9,
            cooldownSec: sgl.cooldownSec || sgl.cycleSec || 0.28,
            soundKey: sgl.soundKey || 'shot_db_shotgun',
          });
        } else {
          this._predictFireOnce(now, false);
        }
      } else if (c.attackPressed) {
        Sound.play('dry', { vol: 0.5 });
        this._pNextFire = now + 0.2;
      }
    }
  }

  _predictFireOnce(now, isBurst, fireOpts) {
    const g = this.g, P = g.player, w = P.weapon, def = w.def;
    if (def.id === 'flare_gun' || def.flareGun) {
      const chk = typeof g.canFireFlare === 'function' ? g.canFireFlare(P, now) : { ok: true };
      if (!chk || chk.ok === false) return;
    }
    const isFan = !!(fireOpts && fireOpts.fan);
    const wallNow = this.now();
    if (!g.infiniteAmmo) w.mag = Math.max(0, w.mag - 1);
    const cycleSec = (fireOpts && Number.isFinite(fireOpts.cooldownSec) && fireOpts.cooldownSec > 0)
      ? fireOpts.cooldownSec
      : (isFan && def.fanCycle ? def.fanCycle : def.cycle);
    this._pNextFire = now + cycleSec;
    P.lastShot = now;
    this._predMagWid = def.id;
    this._predMagUntil = wallNow + this._graceSec();

    // 预测弹道方向并绘制纯视觉曳光与弹痕（不本地扣血/不本地飙血，等待房主权威命中确认）
    const pat = patternAt(def, P.recoilIdx);
    const scMul = (P.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
    const bp = P.pitch + (pat[0] * scMul + P.aimPunchP) * DEG;
    const by = P.yaw - (pat[1] * scMul - P.aimPunchY) * DEG;
    const eye = P.eyePos(new THREE.Vector3());
    const baseDir = dirFromAngles(by, bp, new THREE.Vector3());
    const pellets = (fireOpts && Number.isFinite(fireOpts.pellets) && fireOpts.pellets > 0)
      ? fireOpts.pellets
      : (def.pellets || 1);
    if (pellets === 1) {
      g.fireBullet(P, eye, baseDir, def, { visualOnly: true });
    } else {
      const cyw = Math.cos(by), syw = Math.sin(by), sp = Math.sin(bp), cp = Math.cos(bp);
      for (let i = 0; i < pellets; i++) {
        const d = baseDir.clone();
        if (i > 0) {
          const ang = (i - 1) / (pellets - 1) * Math.PI * 2;
          const rad = ((def.pelletSpread || 24) / 1000) * 0.72;
          const sx = Math.cos(ang) * rad, sy = Math.sin(ang) * rad;
          d.x += cyw * sx + syw * sp * sy; d.y += cp * sy; d.z += -syw * sx + cyw * sp * sy;
          d.normalize();
        }
        g.fireBullet(P, eye, d, def, { visualOnly: true, pelletIdx: i });
      }
    }

    P.recoilIdx += 1;
    P.fireInacc = Math.min(P.fireInacc + def.inaccFire, def.inaccFire * 12);
    const kickMul = ((fireOpts && Number.isFinite(fireOpts.kickMul) && fireOpts.kickMul > 0) ? fireOpts.kickMul : 1) * (isFan ? 1.25 : 1);
    const vkMul = scMul * kickMul;
    P.punchP += def.viewKick[0] * vkMul * rand(0.9, 1.15);
    const kickYaw = rand(-1, 1) * def.viewKick[1] * vkMul;
    P.punchY += kickYaw;
    P.punchR = (P.punchR || 0) + (kickYaw * 0.65 + rand(-0.35, 0.45) * def.viewKick[0] * vkMul * 0.45);
    this._predRecoilUntil = wallNow + Math.max(0.28, this._graceSec());
    // 仅栓动狙击枪开火后自动退出开镜；连狙(SCAR-20)与 AUG/SG553/P90/Vector 光学镜保持开镜连射
    if (def.scope && def.type === 'sniper' && !def.autoSniper && P.scoped) {
      P.scoped = 0;
      this._predScopeUntil = wallNow + this._graceSec();
    }
    if (def.dualWield) P.dualHand = P.dualHand ? 0 : 1;

    g.weaponFired(P, def, fireOpts);
    P.events.push({ t: 'fire', id: def.id, empty: w.mag === 0, hand: P.dualHand || 0 });
    this._predShotTimes.push(wallNow);
    this._predFireEvTimes.push(wallNow);
    void isBurst;
  }

  // ---------------- 每帧：处理延迟事件，自适应插值 + 短时外推其他角色 ----------------
  update(dt) {
    const g = this.g; if (!g || !this.latest) return;
    const P = g.player, t = this.renderT();
    while (this.evq.length && this.evq[0].ht <= t) {
      const ev = this.evq.shift();
      try { this.event(ev); } catch (err) { console.warn('[NetClient] deferred event failed:', ev && ev.t, err); }
    }
    if (this.evq.length > 400) this.evq.splice(0, this.evq.length - 400);

    // 找包住渲染时刻的两帧快照（修复 t < S[0].ht 时错误配对 [0, last] 的边界 bug）
    const S = this.snaps;
    if (!S.length) return;
    let s0, s1;
    if (S.length <= 1 || t <= S[0].ht) {
      s0 = s1 = S[0];
    } else if (t >= S[S.length - 1].ht) {
      s0 = s1 = S[S.length - 1];
    } else {
      s0 = S[0]; s1 = S[1];
      for (let i = S.length - 1; i > 0; i--) {
        if (S[i - 1].ht <= t) { s0 = S[i - 1]; s1 = S[i]; break; }
      }
    }
    const span = Math.max(1e-6, s1.ht - s0.ht);
    const k = s1 === s0 ? 1 : clamp((t - s0.ht) / span, 0, 1);
    // 若网络抖动导致 t 略微超过最新快照，最多线性外推 60ms 防止敌人僵直
    const extrapDt = t > s1.ht ? Math.min(t - s1.ht, NET_EXTRAP_MAX) : 0;

    if (Array.isArray(s0.A) && Array.isArray(s1.A)) {
      const rows0 = new Map(s0.A.filter((r) => Array.isArray(r) && r.length >= 14).map((r) => [r[0], r]));
      const seenPoseIds = new Set();
      for (const r1 of s1.A) {
        if (!Array.isArray(r1) || r1.length < 14) continue;
        seenPoseIds.add(r1[0]);
        const a = this.byId.get(r1[0]);
        if (!a || (!this.isSpectator && a === P)) continue;
        let r0 = rows0.get(r1[0]);
        if (!r0 || r0[13] !== r1[13]) r0 = r1;      // 中间重生过：不跨越插值
        this.applyMirror(a, r0, r1, k, extrapDt, dt);
      }
      // M05 捉迷藏：当躲藏者脱离猎手视线或对观战席不可见而被主机从快照中剔除时，立即隐藏其镜像表现与伪装标识
      if (g.mode && g.mode.id === 'prophunt') {
        for (const [aid, a] of this.byId) {
          if (!a || (!this.isSpectator && a === P) || seenPoseIds.has(aid)) continue;
          if (a.isProp || a.team === 'T') {
            if (a.model && a.model.root) a.model.root.visible = false;
            a.propId = '';
            a.propDisguiseId = '';
            a.facingLocked = false;
            a.propFacingLocked = false;
          }
        }
      }
    }

    // 最新快照的血量/发现标记同步（供计分板/观战 HUD）
    if (Array.isArray(this.latest.A)) {
      for (const r of this.latest.A) {
        if (!Array.isArray(r) || r.length < 13) continue;
        const a = this.byId.get(r[0]);
        if (a && (this.isSpectator || a !== P)) {
          const fl = r[1];
          if (!((a.maxHp || 100) > 255 && r[12] >= 255)) a.hp = r[12];
          a.helmet = !!(fl & 512);
          a.spottedT = (fl & 1024) ? g.time : -9;
        }
      }
    }

    // C4 闪烁指示灯与平滑计时推进
    if (g.mode && typeof g.mode.updateLed === 'function') g.mode.updateLed(dt);

    // 清理过期的诱饵弹假红点
    if (Array.isArray(g.decoyBlips) && g.decoyBlips.length) {
      for (let i = g.decoyBlips.length - 1; i >= 0; i--) {
        if (g.time - g.decoyBlips[i].t >= (g.decoyBlips[i].ttl || 0.75)) g.decoyBlips.splice(i, 1);
      }
    }

    // 观战视角维护（房间观战席支持 LMB/RMB 自由切换，捉迷藏模式强制执行反泄密目标过滤与禁自由镜头）
    if (g.mode && g.mode.id === 'prophunt' && typeof g.mode.getSpectatorFilter === 'function') {
      const specFilter = g.mode.getSpectatorFilter(this.isSpectator ? { isSpectator: true, role: 'spec' } : P);
      if (specFilter && specFilter.allowFreeCam === false && g.specFreeCam) {
        g.specFreeCam = false;
      }
      if (specFilter && specFilter.hideHiders && g.viewTarget && (g.viewTarget.isProp || g.viewTarget.team === 'T')) {
        if (typeof g.nextSpectate === 'function') g.nextSpectate(1);
        else g.viewTarget = null;
      }
    }
    if (this.isSpectator) {
      P.alive = false;
      g.spectating = true;
      g.deathT = Math.max(g.deathT, 10);
      if (!g.viewTarget || !g.viewTarget.alive) g.nextSpectate(1);
      if (g.viewTarget && g.viewTarget.alive) {
        if (g.viewTarget.team && P.team !== g.viewTarget.team) {
          P.team = g.viewTarget.team;
          if (g.vm) g.vm.setTeam(P.team);
        }
      }
    }
    if (g.spectating && g.viewTarget && g.viewTarget.mirror) {
      const vt = g.viewTarget;
      vt.punchP = damp(vt.punchP || 0, 0, 14, dt);
      vt.punchY = damp(vt.punchY || 0, 0, 14, dt);
      vt.punchR = damp(vt.punchR || 0, 0, 16, dt);
    }

    // 镜头后坐平滑（非预测开火窗口内收敛到房主权威后坐）
    const R = this.recoil;
    if (!this.isSpectator && R && this.now() >= this._predRecoilUntil) {
      const f = 1 - Math.exp(-dt * 42);
      if (R.rp != null) P.recoilP += (R.rp - P.recoilP) * f;
      if (R.ry != null) P.recoilY += (R.ry - P.recoilY) * f;
      if (R.pp != null) P.punchP += (R.pp - P.punchP) * f;
      if (R.py != null) P.punchY += (R.py - P.punchY) * f;
      if (R.ap != null) P.aimPunchP += (R.ap - P.aimPunchP) * f;
      if (R.ay != null) P.aimPunchY += (R.ay - P.aimPunchY) * f;
    } else if (!this.isSpectator && R) {
      // 受击画面抖动（aimPunch）始终即时响应房主数据
      const f = 1 - Math.exp(-dt * 45);
      if (R.ap != null) P.aimPunchP += (R.ap - P.aimPunchP) * f;
      if (R.ay != null) P.aimPunchY += (R.ay - P.aimPunchY) * f;
    }

    const curTr = this.transport;
    if (curTr !== this._lastTransport) {
      // 链路在 WS 与 P2P/TURN 之间切换时，立即重置独立序号基线、丢包滑窗与慢速 RTT 历史，避免产生假丢包与延迟拖尾
      this._lastTransport = curTr;
      this.lastSnapSq = 0;
      this._snapLossWin.length = 0;
      this.lossPct = 0;
      this.rtt = null;
      this._lastSentRtt = null;
      this._fastPingLeft = 3;
      this.pingT = 0;
    }
    this.pingT -= dt;
    if (this.pingT <= 0) {
      this.pingT = this._fastPingLeft > 0 ? 0.5 : 1.5;
      if (this._fastPingLeft > 0) this._fastPingLeft--;
      this.conn.sendFast({ t: 'pi', c: performance.now() });
    }
    if (curTr !== 'ws' && this.conn && typeof this.conn.getRtcRttMs === 'function') {
      const rtcRtt = this.conn.getRtcRttMs();
      if (rtcRtt != null && (this.rtt == null || Math.abs(this.rtt - rtcRtt) > 15)) {
        this.rtt = this.rtt == null ? rtcRtt : Math.round(this.rtt * 0.5 + rtcRtt * 0.5);
      }
    }
    P.ping = this.rtt;
    P.lossPct = this.lossPct;
    P.transport = curTr;
    P.pid = this.conn ? (Number(this.conn.id) || 0) : 0;
  }

  applyMirror(a, r0, r1, k, extrapDt, dt) {
    const g = this.g;
    const fl0 = r0[1], fl1 = r1[1];
    const team = (fl1 & 1) ? 'T' : 'CT';
    if (team !== a.team) { a.team = team; g.resetModel(a, true); a.model.root.visible = !!(fl1 & 2); }
    a.spawnSeq = r0[13];
    const alive = !!(fl0 & 2) && a.killedSq !== r0[13];
    if (alive && !a.alive) { a.alive = true; g.resetModel(a); }
    else if (!alive && a.alive) { a.alive = false; if (a.model && !a.model.ragdoll) a.model.root.visible = false; }

    let px = lerp(r0[2], r1[2], k);
    let py = lerp(r0[3], r1[3], k);
    let pz = lerp(r0[4], r1[4], k);
    if (extrapDt > 0 && alive) {
      px += r1[5] * extrapDt;
      py += r1[6] * extrapDt;
      pz += r1[7] * extrapDt;
    }
    a.pos.set(px, py, pz);
    a.prevPos.copy(a.pos);
    a.vel.set(r1[5], r1[6], r1[7]);
    a.yaw = r0[8] + wrapAngle(r1[8] - r0[8]) * k;
    a.pitch = lerp(r0[9], r1[9], k);

    const wasReloading = !!a.reloading;
    const wasPlanting = !!a.planting;
    const wasDefusing = !!a.defusing;
    const wasScoped = a.scoped || 0;

    a.ducked = !!(fl1 & 4); a.sliding = !!(fl1 & 8); a.onGround = !!(fl1 & 16);
    a.sprinting = !!(fl1 & 32); a.reloading = !!(fl1 & 64); a.planting = !!(fl1 & 128);
    a.defusing = !!(fl1 & 256); a.scoped = (fl1 >> 11) & 3;
    a.shieldRaised = !!(fl1 & 8192);
    a.facingLocked = !!(fl1 & 16384);
    a.propFacingLocked = a.facingLocked;
    a.duckAmt = lerp(r0[10], r1[10], k); a.slideAmt = lerp(r0[11], r1[11], k);

    const isSpec1P = !!(g.spectating && g.specFirstPerson && g.viewTarget === a && alive);
    // 零额外带宽触发 1P 观战换弹 / 开镜 / 安包动画与进度条
    if (!wasReloading && a.reloading) {
      const dur = (a.def && a.def.reload) || 2.2;
      a.reloadEnd = g.time + dur;
      if (isSpec1P) a.events.push({ t: 'reload', dur, empty: !!(a.weapon && a.weapon.mag === 0), id: a.weapon ? a.weapon.id : '' });
    } else if (wasReloading && !a.reloading) {
      if (isSpec1P && a.def && a.def.shellReload) a.events.push({ t: 'pump', id: a.def.id });
    }
    if (isSpec1P && wasScoped !== a.scoped) {
      Sound.play('dry', { vol: 0.2, rate: a.scoped ? 1.6 : 1.3 });
    }
    if (a.planting) {
      if (!wasPlanting) {
        a.plantT = 0;
        if (isSpec1P) a.events.push({ t: 'plant' });
      }
      a.plantT = Math.min(3.2, (a.plantT || 0) + (dt || 0));
    } else {
      if (wasPlanting && isSpec1P) a.events.push({ t: 'plantcancel' });
      a.plantT = 0;
    }
    if (a.defusing) {
      if (!wasDefusing) a.defuseT = 0;
      const defMax = (a.inv && a.inv.defuser) ? 5 : 10;
      a.defuseT = Math.min(defMax, (a.defuseT || 0) + (dt || 0));
    } else {
      a.defuseT = 0;
    }
    if (!isSpec1P && a.events && a.events.length) a.events.length = 0;
  }

  // ---------------- 房主事件 → 本机表现 ----------------
  event(ev) {
    if (!ev || typeof ev !== 'object' || !this.g) return;
    const g = this.g, P = g.player, A = (id) => this.byId.get(id);
    switch (ev.t) {
      case 'shot': {
        const a = A(ev.a), def = this._hasWeapon(ev.w) ? WEAPONS[ev.w] : null;
        if (!a || !def) break;
        const origin = this._safeVec3(ev.o);
        if (!origin) break;
        // R01 (#12): 客户端同步记录合法可见/可听枪火事件到本机时间轴（未点亮敌方绝不暴露精确点位）
        if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
          const md = g.mode;
          const aTeam = a.team === 'T' ? 'T' : 'CT';
          const enemyTeam = aTeam === 'CT' ? 'T' : 'CT';
          const visTeams = [aTeam];
          if (!this.isSpectator && P && P.team === enemyTeam && typeof g.visible === 'function') {
            try {
              const pEye = P.eyePos ? P.eyePos(new THREE.Vector3()) : P.pos;
              if (g.visible(pEye, origin)) visTeams.push(enemyTeam);
            } catch (_) { /* ignore */ }
          }
          const heardTeams = [aTeam];
          let audibleSectorByTeam = null;
          if (!def.suppressed && !this.isSpectator && P && P.team === enemyTeam && P.pos) {
            const dist = Math.hypot(origin.x - P.pos.x, origin.z - P.pos.z);
            if (dist <= 42.0) {
              heardTeams.push(enemyTeam);
              const rawDeg = ((Math.atan2(origin.z - P.pos.z, origin.x - P.pos.x) * 180 / Math.PI) + 360) % 360;
              const sectorDeg = (Math.round(rawDeg / 45) * 45) % 360;
              audibleSectorByTeam = { [enemyTeam]: { sectorDeg, band: dist <= 14 ? 'near' : (dist <= 28 ? 'mid' : 'far') } };
            }
          }
          const shotHt = (ev.ht != null && Number.isFinite(Number(ev.ht))) ? Number(ev.ht) : (g.time || 0);
          const stableShotId = (ev.sid != null && ev.sid !== '')
            ? String(ev.sid)
            : (ev.eid != null && ev.eid !== '' ? ('shot_' + ev.eid) : null);
          window.RoundReplay.recordEvent({
            eventId: stableShotId || ('cshot_' + a.id + '_' + Math.round(shotHt * 1000)),
            shotId: stableShotId,
            ht: (ev.ht != null && Number.isFinite(Number(ev.ht))) ? Number(ev.ht) : undefined,
            pelletIdx: 0,
            source: 'client_mirror',
            type: 'shot',
            absTime: g.time || 0,
            matchGen: this.matchGen || g.matchGen || 1,
            round: (md && md.round) || 1,
            half: (md && md._halftimeDone) ? 2 : 1,
            actorId: a.id,
            actorName: a.name,
            team: aTeam,
            pos: origin,
            weaponId: def.id,
            weaponName: def.name,
            visibleToTeams: visTeams,
            heardByTeams: heardTeams,
            audibleSectorByTeam,
          });
        }
        // 若为自己刚才已本地预测过的开火，跳过重复枪声/曳光
        if (!this.isSpectator && ev.a === this.myId && this._consumePredQueue(this._predShotTimes)) break;
        g.weaponFired(a, def);
        // 所有远端开火必须传 { visualOnly: true }：避免未命中时客户端本地飙假血
        const vis = { visualOnly: true };
        if (Array.isArray(ev.ds)) {
          for (let i = 0; i < ev.ds.length; i++) {
            const dir = this._safeVec3(ev.ds[i]);
            if (dir) g.fireBullet(a, origin.clone(), dir, def, { visualOnly: true, pelletIdx: i });
          }
        } else {
          const dir = this._safeVec3(ev.d);
          if (dir) g.fireBullet(a, origin, dir, def, vis);
        }
        // 1P 观战镜像角色时直接从 shot 事件驱动持枪后坐与闪光动画
        if (a.mirror && g.spectating && g.specFirstPerson && g.viewTarget === a) {
          a.events.push({ t: 'fire', id: def.id, empty: !!(a.weapon && a.weapon.mag <= 1) });
          if (def.viewKick) {
            a.punchP = (a.punchP || 0) + def.viewKick[0] * 0.65;
            a.punchY = (a.punchY || 0) + rand(-1, 1) * def.viewKick[1] * 0.6;
          }
        }
        break;
      }
      case 'zeus': {
        const fromV = Array.isArray(ev.a) ? vn(ev.a, new THREE.Vector3()) : null;
        const toV = Array.isArray(ev.b) ? vn(ev.b, new THREE.Vector3()) : null;
        if (fromV && toV && Effects.zeusArc) Effects.zeusArc(fromV, toV);
        const a = ev.id != null ? A(ev.id) : null;
        if (!this.isSpectator && ev.id === this.myId) {
          Sound.play('shot_zeus', { vol: 0.72, rev: 0.28 });
        } else if (fromV) {
          g.playAt('shot_zeus', fromV, { vol: 1.15, ref: 5, roll: 0.9, rev: 0.3, net: false });
        }
        if (a && a.mirror && g.spectating && g.specFirstPerson && g.viewTarget === a) {
          a.events.push({ t: 'fire', id: 'zeus', empty: true });
        }
        break;
      }
      case 'decoy': {
        const pos = Array.isArray(ev.p) ? vn(ev.p, new THREE.Vector3()) : null;
        if (!pos) break;
        const wDef = (typeof ev.w === 'string' && WEAPONS[ev.w]) || WEAPONS.ak47;
        const sndName = (wDef && wDef.sound) ? ('shot_' + wDef.sound) : 'decoy';
        g.playAt(sndName, pos, { vol: (wDef ? wDef.vol : 0.9) * 1.15, ref: (wDef && wDef.suppressed) ? 2.5 : 6, roll: 0.9, rev: 0.35, net: false });
        if (Effects.muzzle) Effects.muzzle(pos, 0.55);
        const decoyTeam = ev.team || ev.tm || '';
        if (typeof g.addDecoyBlip === 'function') {
          g.addDecoyBlip(pos, decoyTeam);
        } else {
          const viewTeam = (g.viewTarget || P).team;
          if (!decoyTeam || decoyTeam !== viewTeam || (g.mode && g.mode.id === 'ffa')) {
            if (!g.decoyBlips) g.decoyBlips = [];
            g.decoyBlips.push({ pos: pos.clone(), team: decoyTeam, t: g.time, ttl: 0.75 });
            if (g.decoyBlips.length > 12) g.decoyBlips.shift();
          }
        }
        break;
      }
      case 'radio': {
        const viewTeam = (g.viewTarget || P).team;
        const radioTeam = ev.team || ev.tm || '';
        const isFFA = g.mode && g.mode.id === 'ffa';
        if (!isFFA && !this.isSpectator && radioTeam && radioTeam !== viewTeam) break;
        const text = ev.text || NET_RADIO_LABELS[ev.cmd] || String(ev.cmd || '');
        if (HUD.radioToast) HUD.radioToast(ev.name || '队友', radioTeam || viewTeam, text);
        Sound.play('radio', { vol: 0.55, bus: 'ui' });
        break;
      }
      case 'snd': {
        if (typeof ev.n !== 'string' || !ev.n) break;
        if (g.mode && g.mode.id === 'prophunt' && (this.isSpectator || g.spectatorOnly) && (ev.propHint || (ev.o && ev.o.propHint))) {
          break;
        }
        if (ev.n === 'beep' && g.mode && typeof g.mode.pulseBombLight === 'function') {
          g.mode.pulseBombLight();
        }
        const sndOpts = Object.assign({}, (ev.o && typeof ev.o === 'object') ? ev.o : null);
        if (ev.srcId != null && sndOpts.srcId == null) sndOpts.srcId = ev.srcId;
        if (ev.s != null && sndOpts.src == null) sndOpts.src = ev.s;
        if (ev.propHint) sndOpts.propHint = true;
        if (!this.isSpectator && ev.s != null && ev.s === this.myId) {
          if (!NET_SELF_LOCAL.test(ev.n)) Sound.play(ev.n, { vol: sndOpts.pv != null ? sndOpts.pv : 0.5 });
          break;
        }
        const sndPos = this._safeVec3(ev.p);
        if (sndPos) g.playAt(ev.n, sndPos, sndOpts);
        break;
      }
      case 'fx': {
        if (
          typeof ev.f === 'string' &&
          NET_ALLOWED_FX.has(ev.f) &&
          Array.isArray(ev.a) &&
          ev.a.length <= NET_FX_MAX_ARGS &&
          typeof Effects !== 'undefined' &&
          typeof Effects[ev.f] === 'function'
        ) {
          Effects[ev.f](...ev.a.map(fxDec));
        }
        break;
      }
      case 'dmg': {
        const k = A(ev.k), v = A(ev.v);
        if (v && (this.isSpectator || v !== P) && ev.g !== 'fall') {
          v.flinch = Math.min(1, (v.flinch || 0) + (ev.g === 'head' ? 0.95 : 0.62));
          if (ev.g === 'head') v.flinchHead = 1;
          v.flinchSide = Math.random() < 0.5 ? -1 : 1;
          // 房主权威命中事件统一触发真实飙血/爆头火花/中弹肉声（涵盖爆头与身体命中）
          const hitPt = Array.isArray(ev.p) ? vn(ev.p, new THREE.Vector3()) : g.aimPoint(v, ev.g === 'head' ? 'head' : 'body', new THREE.Vector3());
          const hitDir = Array.isArray(ev.dir)
            ? vn(ev.dir, new THREE.Vector3())
            : (k ? v.pos.clone().sub(k.pos).normalize() : new THREE.Vector3(0, 0.2, 1));
          if (Effects.blood) Effects.blood(hitPt, hitDir, ev.g === 'head');
          if (ev.g === 'head' && Effects.headshotSpark) Effects.headshotSpark(hitPt, hitDir, !!ev.ar);
          g.playAt('imp_flesh', hitPt, { vol: 0.72, ref: 2, maxDist: 35, rev: 0, net: false });
        }
        if (!this.isSpectator && ev.v === this.myId) {
          g.dmgFlash = Math.min(1, g.dmgFlash + ev.d / 60 + 0.25);
          Sound.play('hurt', { vol: 0.55 });
          if (ev.ab) Sound.play('armor_break', { vol: 0.65 });
          if (k && k !== P) {
            const wy = yawOf(k.pos.x - P.pos.x, k.pos.z - P.pos.z);
            if (HUD.damageFromWorld) HUD.damageFromWorld(wy);
            else HUD.damageFrom(-wrapAngle(wy - P.yaw));
            if (k.team !== P.team || (g.mode && g.mode.id === 'ffa')) {
              if (!P.dmgFrom) P.dmgFrom = new Map();
              const tf = P.dmgFrom.get(k) || { dmg: 0, hits: 0 };
              tf.dmg += ev.d; tf.hits += 1;
              P.dmgFrom.set(k, tf);
            }
          }
          if (ev.g === 'head') {
            Sound.play(P.helmet && ev.ar ? 'hs_helmet' : 'hs_flesh', { vol: 0.4 });
            if (typeof Sound !== 'undefined' && typeof Sound.playHeadshotHit === 'function') {
              const reducedMotion = !!(typeof Settings !== 'undefined' && Settings.data && (Settings.data.reducedMotion || Settings.data.v8ReducedMotion));
              Sound.playHeadshotHit({ isVictim: true, helmet: !!(P.helmet && ev.ar), reducedMotion, vol: 0.55 });
            }
          }
        }
        if (!this.isSpectator && ev.k === this.myId && ev.v !== this.myId && ev.e) {
          if (v && v !== P && (v.team !== P.team || (g.mode && g.mode.id === 'ffa'))) {
            if (!P.dmgTo) P.dmgTo = new Map();
            const gt = P.dmgTo.get(v) || { dmg: 0, hits: 0 };
            gt.dmg += ev.d; gt.hits += 1;
            P.dmgTo.set(v, gt);
          }
          const isHs = ev.g === 'head';
          const isKill = !!ev.kl;
          const isArmored = !!ev.ar;
          const playClientHsFeel = () => {
            if (typeof Sound !== 'undefined' && typeof Sound.playHeadshotHit === 'function') {
              const reducedMotion = !!(typeof Settings !== 'undefined' && Settings.data && (Settings.data.reducedMotion || Settings.data.v8ReducedMotion));
              Sound.playHeadshotHit({ isVictim: false, helmet: isArmored, reducedMotion, vol: 0.72 });
            }
          };
          if (HUD.batchHitmarker) {
            HUD.batchHitmarker(isHs, isKill, (hs) => {
              if (hs) { Sound.play(isArmored ? 'hs_helmet' : 'hs_flesh', { vol: 0.84 }); Sound.play('hs_dink', { vol: 0.56 }); playClientHsFeel(); }
              else Sound.play('hit_body', { vol: 0.62 });
            });
          } else {
            if (isHs) { Sound.play(isArmored ? 'hs_helmet' : 'hs_flesh', { vol: 0.84 }); Sound.play('hs_dink', { vol: 0.56 }); playClientHsFeel(); }
            else Sound.play('hit_body', { vol: 0.62 });
            HUD.hitmarker(isKill, isHs);
          }
        }
        break;
      }
      case 'medal': {
        if (!this.isSpectator && ev.a === this.myId && ev.type === 'clutch_defuse' &&
            KillcamMVP.acceptCombat(g, ev)) KillcamMVP.confirmDefuse(ev);
        break;
      }
      case 'kill': {
        const v = A(ev.v), k = A(ev.k);
        if (!v) break;
        const assister = ev.as != null
          ? (typeof ev.as === 'number' ? A(ev.as) : ev.as)
          : (ev.assister != null ? (typeof ev.assister === 'number' ? A(ev.assister) : ev.assister) : null);
        if (!KillcamMVP.acceptCombat(g, ev)) break;
        // Ignore a delayed death from a prior life without discarding a newer spawn.
        if (ev.victimSeq != null && v.spawnSeq != null && ((v.spawnSeq - ev.victimSeq) & 255) > 0 &&
            ((v.spawnSeq - ev.victimSeq) & 255) < 128) break;
        const feed = {
          eventId: ev.eventId || ('legacy_' + ev.ht + '_' + ev.v),
          wid: ev.wid, lastRound: !!(ev.eventId && ev.lastRound),
          killer: k && k !== v ? (this.isSpectator ? { name: k.name, team: k.team } : k) : null,
          victim: v,
          weapon: ev.w,
          hs: !!ev.hs,
          wallbang: !!ev.wb,
          noscope: !!ev.ns || !!ev.noscope,
          air: !!ev.air,
          smoke: !!ev.smk || !!ev.smoke,
          blind: !!ev.bld || !!ev.bl || !!ev.blind,
          throwingKnife: !!ev.tk || ev.wid === 'throwing_knife',
          killBadge: (ev.tk || ev.wid === 'throwing_knife') ? 'throwing_knife' : undefined,
          assister,
          flashAssist: !!ev.fa || !!ev.flashAssist,
          mine: !this.isSpectator && (ev.k === this.myId || ev.v === this.myId || (assister && assister.id === this.myId)),
        };
        if (!this.isSpectator) KillcamMVP.confirmKill(g, feed);
        HUD.killfeed(feed);
        // R01 (#12): 客户端同步记录击杀关键帧到回合时间轴
        if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
          const md = g.mode;
          const kVis = k ? [k.team] : [];
          if (k && v && k.team !== v.team && typeof g.visible === 'function') {
            try {
              const kEye = k.eyePos ? k.eyePos(new THREE.Vector3()) : k.pos;
              const vEye = v.eyePos ? v.eyePos(new THREE.Vector3()) : v.pos;
              if (g.visible(vEye, kEye)) kVis.push(v.team);
            } catch (_) { /* ignore */ }
          }
          window.RoundReplay.recordEvent({
            eventId: ev.eventId ? ('kill_' + ev.eventId) : ('ckill_' + Math.round((ev.ht || g.time || 0) * 1000) + '_' + ev.v),
            type: 'kill',
            absTime: g.time || 0,
            matchGen: this.matchGen || g.matchGen || 1,
            round: (md && md.round) || 1,
            half: (md && md._halftimeDone) ? 2 : 1,
            actorId: k && k !== v ? k.id : '',
            actorName: k && k !== v ? k.name : '',
            team: k && k !== v ? k.team : '',
            targetId: v.id,
            targetName: v.name,
            targetTeam: v.team,
            pos: k && k !== v ? k.pos : v.pos,
            toPos: v.pos,
            weaponId: ev.wid || '',
            weaponName: ev.w || '',
            flags: { hs: !!ev.hs, wallbang: !!ev.wb, throughSmoke: !!(ev.smk || ev.smoke), flashedKill: !!(ev.bld || ev.bl || ev.blind), noscope: !!(ev.ns || ev.noscope), jumpShot: !!ev.air, lastRound: !!feed.lastRound },
            visibleToTeams: kVis,
          });
        }
        const isFFA = g.mode && g.mode.id === 'ffa';
        const isEnemyKill = !!(k && k !== v && (isFFA || k.team !== v.team));
        if (isEnemyKill) k.roundKills = (k.roundKills || 0) + 1;
        if (!this.isSpectator && ev.k === this.myId && ev.v !== this.myId && (isFFA || v.team !== P.team)) {
          const streakRate = 1 + Math.min(4, Math.max(0, (P.roundKills || 1) - 1)) * 0.075;
          Sound.play(ev.hs ? 'kill_hs' : 'kill_confirm', { vol: ev.hs ? 0.64 : 0.56, rate: streakRate });
          g.killPulse = Math.max(g.killPulse || 0, ev.hs ? 1.0 : 0.68);
          if (ev.wid) {
            if (!P.weaponKills) P.weaponKills = {};
            P.weaponKills[ev.wid] = (P.weaponKills[ev.wid] || 0) + 1;
            const isTrainClient = !!(g.isTestFire || (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(g)));
            if (!isTrainClient && g.mode.id !== 'range' && g.mode.id !== 'parkour' && typeof StatTrak !== 'undefined' && StatTrak.recordKill) StatTrak.recordKill(ev.wid);
          }
          const streaks = { 2: ['双杀 · DOUBLE KILL', ev.hs ? '爆头终结' : '连续击杀'], 3: ['三杀 · TRIPLE KILL', '手感火热！'], 4: ['四杀 · QUADRA KILL', '势不可挡！'], 5: ['五杀 · ACE！', '全场最佳表现'] };
          const st = streaks[P.roundKills];
          if (st && g.mode.phase === 'live' && !g.over) HUD.center(st[0], 'win-' + P.team.toLowerCase(), 1.8, st[1]);
        }
        v.alive = false; v.hp = 0; v.killedSq = v.spawnSeq;
        g.makeRagdoll(v, ev.dir ? vn(ev.dir) : null, ev.g, ev.hs);
        if (!this.isSpectator && v === P) {
          this.resetPrediction();
          g.playerDied(k && k !== v ? k : null, ev.w, ev.hs, ev.wb);
          if (g.mode.id === 'tdm') g.showDeathHeader('3 秒后复活');
          else if (g.mode.id === 'ffa' || g.mode.id === 'armsrace') g.showDeathHeader('2 秒后复活');
        }
        break;
      }
      case 'drop': {
        if (typeof g.restoreDrop === 'function') g.restoreDrop(ev);
        break;
      }
      case 'undrop': {
        if (typeof g.handleUndrop === 'function') {
          g.handleUndrop(ev);
        } else {
          const d = this.drops.get(ev.n);
          if (d) {
            this.drops.delete(ev.n);
            if (d.mesh && g.scene) g.scene.remove(d.mesh);
            if (d.mesh && typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(d.mesh);
            const i = Array.isArray(g.drops) ? g.drops.indexOf(d) : -1;
            if (i >= 0) g.drops.splice(i, 1);
          }
        }
        break;
      }
      case 'nade': {
        const a = A(ev.a);
        const np = this._safeVec3(ev.p);
        const nv2 = this._safeVec3(ev.v);
        if (a && np && nv2 && typeof ev.id === 'string' && ev.id) {
          const nadeOpts = (typeof ev.uid === 'string' && ev.uid.trim()) ? { uid: ev.uid.trim() } : undefined;
          g.spawnGrenade(ev.id, np, nv2, a, nadeOpts);
        }
        break;
      }
      case 'fire': {
        const pos = this._safeVec3(ev.p);
        if (!pos) break;
        const evRd = Number.isSafeInteger(ev.round) ? ev.round : (Number.isSafeInteger(ev.rd) ? ev.rd : null);
        const fireKey = `fire:${evRd != null ? evRd : 'legacy'}:${ev.id || `${ev.p[0]}_${ev.p[1]}_${ev.p[2]}_${ev.ht != null ? ev.ht : ''}`}`;
        if (!this._acceptEnvEvent(ev, fireKey)) break;
        const fireOpts = {
          id: ev.id,
          cells: Array.isArray(ev.cells) ? ev.cells : null,
          createdAt: g.time,
          world: g.world,
          ...(ev.eid != null ? { eid: ev.eid } : {}),
          ...(ev.ht != null ? { ht: ev.ht } : {}),
          ...(evRd != null ? { round: evRd, rd: evRd } : {}),
        };
        const fx = Effects.fire ? Effects.fire(pos, 7.5, 3.3, fireOpts) : null;
        if (fx || !Effects.fire) {
          g.playAt('moly_break', pos, { vol: 1.25, ref: 7, roll: 0.9, rev: 0.4, net: false });
        }
        break;
      }
      case 'ext': {
        const pos = this._safeVec3(ev.p);
        if (!pos) break;
        const evRd = Number.isSafeInteger(ev.round) ? ev.round : (Number.isSafeInteger(ev.rd) ? ev.rd : null);
        const extKey = `ext:${evRd != null ? evRd : 'legacy'}:${ev.eid != null ? ev.eid : `${ev.ht != null ? ev.ht : ''}_${ev.p[0]}_${ev.p[1]}_${ev.p[2]}_${ev.r != null ? ev.r : ''}_${ev.f ? 1 : 0}`}`;
        if (!this._acceptEnvEvent(ev, extKey)) break;
        let cnt = 0;
        let vuEvaluated = false;
        const extRadius = Number(ev.r) || 4.4;
        const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
        const causalExtOpts = {
          ...(evRd != null ? { round: evRd, rd: evRd } : {}),
          ...(ev.eid != null ? { eid: ev.eid } : {}),
          ...(ev.ht != null ? { ht: ev.ht } : {}),
          ...(Array.isArray(ev.cells) && ev.cells.length ? { cells: ev.cells } : {}),
        };
        if (VU && typeof VU.extinguishFireBySmoke === 'function') {
          vuEvaluated = true;
          const res = VU.extinguishFireBySmoke(pos, extRadius, g.world, causalExtOpts);
          cnt = res ? res.totalExtinguishedCells : 0;
          if (cnt > 0 && Effects.extinguishFireCells) Effects.extinguishFireCells(res.extinguishedCells);
        } else if (VU && typeof VU.recordExtinguishZone === 'function') {
          VU.recordExtinguishZone(Object.assign({ pos, radius: extRadius, matchedExisting: false }, causalExtOpts));
        }
        if (!vuEvaluated && cnt === 0) {
          cnt = Effects.extinguishFiresNear ? Effects.extinguishFiresNear(pos, extRadius, causalExtOpts) : 0;
        }
        if (ev.f === 1) {
          // 燃烧弹直接落入烟雾团内（尚未生火）：始终喷出浓密蒸汽并播放灭火音效
          if (Effects.steamPuff) Effects.steamPuff(pos, 2.6);
          g.playAt('fire_extinguish', pos, { vol: 1.1, ref: 6, roll: 0.9, rev: 0.25, net: false });
        } else if (cnt > 0 || (!vuEvaluated && Array.isArray(ev.cells) && ev.cells.length > 0)) {
          if (cnt === 0 && !vuEvaluated && Array.isArray(ev.cells) && Effects.extinguishFireCells) Effects.extinguishFireCells(ev.cells);
          g.playAt('fire_extinguish', pos, { vol: 1.15, ref: 6, roll: 0.9, rev: 0.25, net: false });
        }
        break;
      }
      case 'smoke_disrupt': {
        const pos = this._safeVec3(ev.p);
        if (!pos) break;
        const evRd = Number.isSafeInteger(ev.round) ? ev.round : (Number.isSafeInteger(ev.rd) ? ev.rd : null);
        const sdKey = `sd:${evRd != null ? evRd : 'legacy'}:${ev.eid != null ? ev.eid : `${ev.smokeId || ''}_${ev.openAt != null ? ev.openAt : (ev.openOffsetSec != null ? `off${ev.openOffsetSec}` : '')}_${ev.ht != null ? ev.ht : ''}_${ev.p[0]}_${ev.p[1]}_${ev.p[2]}`}`;
        if (!this._acceptEnvEvent(ev, sdKey)) break;
        if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.applyExplosionDisruption === 'function') {
          const disruptOpts = {
            smokeId: ev.smokeId,
            pos,
            radius: Number(ev.r) || 4.8,
            now: g.time,
            peakDur: Number(ev.peakDur) || 1.45,
            refillDur: Number(ev.refillDur) || 1.25,
          };
          if (ev.openOffsetSec != null && Number.isFinite(Number(ev.openOffsetSec))) {
            disruptOpts.openOffsetSec = Number(ev.openOffsetSec);
          }
          if (ev.openAt != null && Number.isFinite(Number(ev.openAt))) {
            disruptOpts.openAt = Number(ev.openAt);
          } else if (disruptOpts.openOffsetSec === undefined) {
            disruptOpts.openAt = g.time;
          }
          if (ev.ht != null && Number.isFinite(Number(ev.ht))) {
            disruptOpts.hostNow = Number(ev.ht);
          }
          if (evRd != null) {
            disruptOpts.round = evRd;
            disruptOpts.rd = evRd;
          }
          const res = window.VolumetricUtil.applyExplosionDisruption(disruptOpts);
          if (res && res.length && Effects.smokeDisrupt) {
            for (let i = 0; i < res.length; i++) Effects.smokeDisrupt(res[i]);
          }
        }
        break;
      }
      case 'door': {
        if (!ev.id || !g.world) break;
        const evRd = Number.isSafeInteger(ev.round) ? ev.round : (Number.isSafeInteger(ev.rd) ? ev.rd : null);
        const doorRev = Number.isFinite(Number(ev.r)) ? Number(ev.r) : null;
        const doorKey = `door:${evRd != null ? evRd : 'legacy'}:${ev.id}:${doorRev != null ? doorRev : 'na'}:${ev.o ? 1 : 0}`;
        if (!this._acceptEnvEvent(ev, doorKey)) break;
        if (doorRev != null) {
          if (!this._doorRevByRound) this._doorRevByRound = new Map();
          const prevRev = this._doorRevByRound.get(ev.id);
          if (prevRev != null && doorRev <= prevRev) break;
          this._doorRevByRound.set(ev.id, doorRev);
        }
        const st = [{ id: ev.id, isOpen: !!ev.o, openDir: ev.d === -1 ? -1 : 1, rev: doorRev || 0, ...(evRd != null ? { round: evRd, rd: evRd } : {}) }];
        const doorOpts = { emitAudio: true, ...(evRd != null ? { round: evRd, rd: evRd } : {}) };
        if (typeof g.world.applyDoorStates === 'function') g.world.applyDoorStates(st, doorOpts);
        else if (typeof g.world.syncDoorStates === 'function') g.world.syncDoorStates(st, doorOpts);
        break;
      }
      case 'props': {
        if (!Array.isArray(ev.list) || !g.world) break;
        const evRd = Number.isSafeInteger(ev.round) ? ev.round : (Number.isSafeInteger(ev.rd) ? ev.rd : null);
        const propsSig = ev.eid != null ? String(ev.eid) : JSON.stringify(ev.list);
        const propsKey = `props:${evRd != null ? evRd : 'legacy'}:${propsSig}`;
        if (!this._acceptEnvEvent(ev, propsKey)) break;
        const propOpts = evRd != null ? { round: evRd, rd: evRd } : undefined;
        if (typeof g.world.applyPropStates === 'function') g.world.applyPropStates(ev.list, propOpts);
        else if (typeof g.world.syncCoverPropStates === 'function') g.world.syncCoverPropStates(ev.list, propOpts);
        break;
      }
      case 'ping': {
        const pos = this._safeVec3(ev.p);
        if (!pos) break;
        const team = ev.tm ? 'T' : 'CT';
        const viewTeam = (g.viewTarget || P).team;
        if ((team === viewTeam || this.isSpectator) && g.addPing) g.addPing({ pos, team, label: ev.l || '', danger: !!ev.dg, by: ev.by || '' });
        break;
      }
      case 'clr':
        if (ev.round != null) {
          if (ev.round <= (this._clearedRound ?? -1) || g.world?.beginBreakableRound?.(ev.round) === false) break;
          this._clearedRound = ev.round;
          this._advanceEnvRound(ev.round, ev.ht);
        } else {
          if (this._seenEnvEvKeys) this._seenEnvEvKeys.clear();
          if (this._doorRevByRound) this._doorRevByRound.clear();
          if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.clearExtinguishHistory === 'function') {
            window.VolumetricUtil.clearExtinguishHistory();
          }
          if (ev.ht != null && Number.isFinite(Number(ev.ht))) this._roundStartHostT = Number(ev.ht);
        }
        g.clearRoundFx(ev.round, ev.dropVer);
        for (const [nid, d] of Array.from(this.drops.entries())) {
          if (Number.isSafeInteger(ev.dropVer) && d && Number.isSafeInteger(d.dropVer) && d.dropVer > ev.dropVer) continue;
          this.drops.delete(nid);
        }
        for (const a of g.actors) { a.roundKills = 0; if (a.dmgTo) a.dmgTo.clear(); if (a.dmgFrom) a.dmgFrom.clear(); }
        if (!this._isReplayOrSpectatorView()) {
          const resetRd = ev.round != null ? ev.round : this._getCurrentRound();
          this._reactiveResetRound = Math.max(this._reactiveResetRound || -1, resetRd);
          if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.resetRoundReactive === 'function') CosmeticsV9.resetRoundReactive();
          if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') Skins.setReactiveStage(0);
        }
        break;
      case 'reactive_stage': {
        this._handleReactiveStageMessage(ev);
        break;
      }
      case 'c4x': {
        const pos = this._safeVec3(ev.p);
        if (pos) {
          g.c4Fx(pos);
          if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            const md = g.mode;
            window.RoundReplay.recordEvent({
              eventId: 'c4_explode_' + ((md && md.round) || 1),
              type: 'c4_explode',
              absTime: g.time || 0,
              matchGen: this.matchGen || g.matchGen || 1,
              round: (md && md.round) || 1,
              half: (md && md._halftimeDone) ? 2 : 1,
              pos,
              site: (md && md.bomb && md.bomb.site) || '',
              visibleToTeams: ['CT', 'T'],
            });
          }
        }
        break;
      }
      case 'brk': {
        this._breakEvent(ev);
        break;
      }
      case 'v9_bolt': {
        const o = this._safeVec3(ev.o), d = this._safeVec3(ev.d);
        if (o && d && g._v9Bolts && typeof g._v9Bolts.spawnBolt === 'function') {
          g._v9Bolts.spawnBolt({ boltId: ev.id, origin: o, dir: d.normalize(), ownerId: ev.a, team: ev.tm, visualOnly: true });
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_bolt_hit': {
        const bid = ev.boltId || ev.id;
        const pt = this._safeVec3(ev.p);
        const nrm = this._safeVec3(ev.n) || new THREE.Vector3(0, 1, 0);
        if (bid && pt && g._v9Bolts && typeof g._v9Bolts.applyAuthoritativeHit === 'function') {
          g._v9Bolts.applyAuthoritativeHit({
            boltId: bid,
            point: pt,
            normal: nrm,
            hitActorId: ev.hitActorId != null ? ev.hitActorId : null,
            stuck: !!ev.stuck,
            ownerId: ev.ow != null ? ev.ow : null,
          });
          if (ev.stuck && typeof Effects !== 'undefined' && Effects.impact) {
            try { Effects.impact(pt, nrm, 'stone', null, false); } catch (_) { /* headless */ }
          }
          const bSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('bolt_impact'))
            ? 'bolt_impact'
            : (ev.hitActorId != null ? 'imp_flesh' : 'imp_wood');
          g.playAt(bSnd, pt, { vol: 0.72, ref: 3, maxDist: 30, net: false });
          if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            const md = g.mode;
            window.RoundReplay.recordEvent({
              eventId: 'v9_bolt_hit_' + bid,
              type: 'v9_bolt_hit',
              absTime: g.time || 0,
              matchGen: this.matchGen || g.matchGen || 1,
              round: (md && md.round) || 1,
              half: (md && md._halftimeDone) ? 2 : 1,
              actorId: ev.ow != null ? ev.ow : '',
              targetId: ev.hitActorId != null ? ev.hitActorId : '',
              boltId: bid,
              hitActorId: ev.hitActorId != null ? ev.hitActorId : null,
              stuck: !!ev.stuck,
              pos: pt,
              impactPos: pt,
              p: pt,
              weaponId: 'crossbow',
              visibleToTeams: ['CT', 'T'],
            });
          }
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_flare': {
        const o = this._safeVec3(ev.o), d = this._safeVec3(ev.d);
        if (o && d && g._v9Flares && typeof g._v9Flares.fireFlare === 'function') {
          const cdSec = Number.isFinite(Number(ev.cd)) && Number(ev.cd) > 0 ? Number(ev.cd) : 20;
          g._v9Flares.fireFlare({
            flareId: ev.id,
            origin: o,
            dir: d.normalize(),
            ownerId: ev.a,
            team: ev.tm,
            flareMode: ev.fm || 'mark',
            visualOnly: true,
            now: g.time,
            cooldownSec: cdSec,
          });
          if (typeof g._v9Flares.setCooldownReadyAt === 'function') {
            g._v9Flares.setCooldownReadyAt(ev.a, (g.time || 0) + cdSec);
          }
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_flare_land': {
        const fid = ev.flareId || ev.id;
        const p = this._safeVec3(ev.p);
        const dp = this._safeVec3(ev.dropPos) || p;
        if (fid && p && g._v9Flares && typeof g._v9Flares.applyAuthoritativeLand === 'function') {
          const landRes = g._v9Flares.applyAuthoritativeLand({
            flareId: fid,
            pos: p,
            dropPos: dp,
            crateId: ev.crateId || null,
            kind: ev.kind || 'mark',
            mode: ev.kind || 'mark',
            ownerId: ev.ow != null ? ev.ow : 0,
            team: ev.tm || 'CT',
            invalid: !!ev.invalid,
            reason: ev.reason,
            now: g.time || 0,
            cooldownReadyAt: ev.invalid ? (g.time || 0) : null,
          });
          if (ev.invalid) {
            if (Array.isArray(g._v9SupplyCrates)) {
              for (let i = g._v9SupplyCrates.length - 1; i >= 0; i--) {
                const c = g._v9SupplyCrates[i];
                if (c && (c.flareId === fid || c.crateId === ('crate_' + fid))) g._v9SupplyCrates.splice(i, 1);
              }
            }
            if (!this.isSpectator && ev.ow === this.myId && typeof HUD !== 'undefined' && HUD.center) {
              HUD.center('信号枪落点无效 · 冷却已退还', '', 2.0, '落点超出安全区域');
            }
          } else {
            const fSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('flare_burn')) ? 'flare_burn' : 'smoke';
            g.playAt(fSnd, p, { vol: 0.7, ref: 5, maxDist: 28, net: false });
            if (ev.kind === 'supply' && ev.crateId && Array.isArray(g._v9SupplyCrates)) {
              const cid = String(ev.crateId);
              const existing = g._v9SupplyCrates.find((x) => x && (x.id === cid || x.crateId === cid));
              if (!existing && !(landRes && landRes.crate && landRes.crate.claimedBy != null)) {
                g._v9SupplyCrates.push({ id: cid, crateId: cid, flareId: fid, pos: dp.clone(), team: ev.tm || 'CT', ownerId: ev.ow || 0, claimed: false });
              } else if (existing) {
                existing.pos = dp.clone();
              }
            }
            if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
              const md = g.mode;
              window.RoundReplay.recordEvent({
                eventId: 'v9_flare_land_' + fid,
                type: 'v9_flare_land',
                absTime: g.time || 0,
                matchGen: this.matchGen || g.matchGen || 1,
                round: (md && md.round) || 1,
                half: (md && md._halftimeDone) ? 2 : 1,
                actorId: ev.ow != null ? ev.ow : '',
                team: ev.tm || 'CT',
                flareId: fid,
                crateId: ev.crateId || null,
                kind: ev.kind || 'mark',
                pos: p,
                impactPos: p,
                p,
                dropPos: dp,
                weaponId: 'flare_gun',
                visibleToTeams: ['CT', 'T'],
              });
            }
          }
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_supply': {
        const p = this._safeVec3(ev.p);
        if (p && Array.isArray(g._v9SupplyCrates)) {
          const cid = String(ev.id || '');
          const alreadyClaimed = !!(g._v9Flares && typeof g._v9Flares.getSupplyDrops === 'function' &&
            g._v9Flares.getSupplyDrops().some((x) => x && (x.crateId === cid || x.id === cid) && (x.claimedBy != null || x.recovered)));
          if (!alreadyClaimed) {
            const existing = g._v9SupplyCrates.find((x) => x && (x.id === cid || x.crateId === cid));
            if (!existing) {
              g._v9SupplyCrates.push({ id: cid, crateId: cid, flareId: ev.flareId || null, pos: p, team: ev.tm || 'CT', ownerId: ev.ow || 0, claimed: false });
            } else {
              existing.pos = p;
            }
          }
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_supply_claim': {
        if (Array.isArray(g._v9SupplyCrates)) {
          for (let i = g._v9SupplyCrates.length - 1; i >= 0; i--) {
            const c = g._v9SupplyCrates[i];
            if (c && (c.id === ev.id || c.crateId === ev.id)) {
              c.claimed = true;
              g._v9SupplyCrates.splice(i, 1);
            }
          }
        }
        if (g._v9Flares && typeof g._v9Flares.claimSupplyCrate === 'function') {
          g._v9Flares.claimSupplyCrate(ev.id, A(ev.by) || { id: ev.by });
        }
        if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        break;
      }
      case 'v9_knife': {
        const o = this._safeVec3(ev.o), d = this._safeVec3(ev.d);
        if (o && d && g._v9Knives && typeof g._v9Knives.throwKnife === 'function') {
          g._v9Knives.throwKnife({ knifeId: ev.id, origin: o, dir: d.normalize(), ownerId: ev.a, team: ev.tm, visualOnly: true });
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_knife_hit': {
        const kid = ev.knifeId || ev.id;
        const pt = this._safeVec3(ev.p);
        const recPos = this._safeVec3(ev.recoverPos) || pt;
        const nrm = this._safeVec3(ev.n) || new THREE.Vector3(0, 1, 0);
        if (kid && pt && g._v9Knives && typeof g._v9Knives.applyAuthoritativeHit === 'function') {
          g._v9Knives.applyAuthoritativeHit({
            knifeId: kid,
            point: pt,
            recoverPos: recPos,
            normal: nrm,
            hitActorId: ev.hitActorId != null ? ev.hitActorId : null,
            stuck: ev.stuck !== false,
            ownerId: ev.ow != null ? ev.ow : null,
            team: ev.tm || null,
          });
          const sSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('knife_stick')) ? 'knife_stick' : 'knife_wall';
          g.playAt(sSnd, pt, { vol: 0.72, ref: 3, maxDist: 26, net: false });
          if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            const md = g.mode;
            window.RoundReplay.recordEvent({
              eventId: 'v9_knife_hit_' + kid,
              type: 'v9_knife_hit',
              absTime: g.time || 0,
              matchGen: this.matchGen || g.matchGen || 1,
              round: (md && md.round) || 1,
              half: (md && md._halftimeDone) ? 2 : 1,
              actorId: ev.ow != null ? ev.ow : '',
              targetId: ev.hitActorId != null ? ev.hitActorId : '',
              knifeId: kid,
              hitActorId: ev.hitActorId != null ? ev.hitActorId : null,
              stuck: ev.stuck !== false,
              pos: pt,
              impactPos: pt,
              p: pt,
              recoverPos: recPos,
              weaponId: 'throwing_knife',
              visibleToTeams: ['CT', 'T'],
            });
          }
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'v9_knife_rec': {
        const kid = ev.knifeId || ev.id;
        if (kid && g._v9Knives) {
          const byActor = A(ev.by) || (ev.by != null ? { id: ev.by } : null);
          const recPos = this._safeVec3(ev.recoverPos || ev.p);
          if (typeof g._v9Knives.markKnifeRecovered === 'function') {
            g._v9Knives.markKnifeRecovered(kid, byActor, {
              authoritative: true,
              grantAmmo: false,
              ...(recPos ? { recoverPos: recPos } : {}),
            });
          } else if (typeof g._v9Knives.tryRecoverKnife === 'function') {
            g._v9Knives.tryRecoverKnife(kid, byActor, { authoritative: true, skipDistCheck: true, allowAnyPickup: true });
          }
          if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            const md = g.mode;
            const ep = typeof g._v9Knives.getEndpoint === 'function' ? g._v9Knives.getEndpoint(kid) : null;
            const finalRecPos = recPos || (ep && (ep.recoverPos || ep.pos)) || null;
            window.RoundReplay.recordEvent({
              eventId: 'v9_knife_rec_' + kid,
              type: 'v9_knife_rec',
              absTime: g.time || 0,
              matchGen: this.matchGen || g.matchGen || 1,
              round: (md && md.round) || 1,
              half: (md && md._halftimeDone) ? 2 : 1,
              actorId: ev.by != null ? ev.by : '',
              knifeId: kid,
              stuck: false,
              ...(finalRecPos ? { pos: finalRecPos, recoverPos: finalRecPos, p: finalRecPos } : {}),
              weaponId: 'throwing_knife',
              visibleToTeams: ['CT', 'T'],
            });
          }
          if (typeof g._syncV9Visuals === 'function') g._syncV9Visuals(0);
        }
        break;
      }
      case 'escape_infect': {
        const v = A(ev.id != null ? ev.id : ev.v);
        if (v) {
          if (ev.spawnSeq != null && Number.isFinite(Number(ev.spawnSeq))) {
            const evSeq = Number(ev.spawnSeq) & 255;
            const curSeq = (Number(v.spawnSeq) || 0) & 255;
            const diff = (evSeq - curSeq + 256) & 255;
            const killedSeqMatch = (v.killedSq != null && v.killedSq >= 0 && (Number(v.killedSq) & 255) === evSeq);
            if (diff > 128 || killedSeqMatch) {
              break;
            }
            if (diff > 0) {
              v.spawnSeq = evSeq;
            }
          }
          v.alive = true;
          v.killedSq = -1;
          v.team = 'T';
          v.isInfected = true;
          v.isMotherInfected = !!ev.isMother;
          if (ev.clearRagdoll !== false && typeof g.clearActorRagdoll === 'function') {
            g.clearActorRagdoll(v);
          }
          if (!this.isSpectator && v === P) {
            if (g.vm && typeof g.vm.setTeam === 'function') g.vm.setTeam('T');
            if (typeof HUD !== 'undefined' && HUD.hideDeath) HUD.hideDeath();
          }
        }
        break;
      }
      case 'zombie_infect': {
        const v = A(ev.v);
        if (v) {
          v.team = 'T';
          v.isZombie = true;
          v.isMotherZombie = !!ev.mother;
          v.isHero = false;
          v.canBecomeHero = false;
          v.maxHp = Number(ev.hp) || (ev.mother ? 4200 : 2200);
          v.hp = v.maxHp;
          if (typeof FunModes !== 'undefined' && FunModes.applyZombieModelStyle) {
            FunModes.applyZombieModelStyle(v, v.isMotherZombie);
          }
          if (typeof Effects !== 'undefined') {
            if (Effects.blood) Effects.blood(v.eyePos(new THREE.Vector3()), new THREE.Vector3(0, 1, 0), true);
            if (Effects.energyPulse) Effects.energyPulse(v.pos, 9.5, 0.9, 1.2, 2.8);
          }
          g.playAt('explode', v.pos, { vol: 0.7, ref: 6, rate: 0.55, net: false });
          if (v === P && g.vm) g.vm.setTeam('T');
        }
        break;
      }
      case 'zombie_supply': {
        if (g._clientSupply && g._clientSupply.mesh) {
          g.scene.remove(g._clientSupply.mesh);
          if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(g._clientSupply.mesh);
          g._clientSupply = null;
        }
        if (ev.active && Array.isArray(ev.p)) {
          const pos = vn(ev.p, new THREE.Vector3());
          const mesh = (typeof FunModes !== 'undefined' && FunModes.createSupplyMesh) ? FunModes.createSupplyMesh(pos) : null;
          if (mesh) g.scene.add(mesh);
          g._clientSupply = { active: true, pos, mesh, pulseT: 0 };
          if (typeof Effects !== 'undefined' && Effects.energyPulse) Effects.energyPulse(pos, 1.8, 7.5, 11.5, 3.6);
        }
        break;
      }
      case 'zombie_hero': {
        const a = A(ev.a);
        if (a) {
          a.isHero = true;
          a.canBecomeHero = false;
          a.maxHp = 1500;
          a.hp = 1500;
          if (typeof FunModes !== 'undefined' && FunModes.applyHeroModelStyle) FunModes.applyHeroModelStyle(a);
          if (typeof Effects !== 'undefined' && Effects.energyPulse) Effects.energyPulse(a.pos, 12.0, 8.8, 2.4, 4.2);
          Sound.play('challenge_done', { vol: 0.65 });
        }
        break;
      }
      case 'zombie_rage': {
        const a = A(ev.a);
        if (a) {
          a.zombieRageT = 4.0;
          if (typeof Effects !== 'undefined' && Effects.energyPulse) Effects.energyPulse(a.pos, 11.0, 1.1, 1.5, 3.4);
          g.playAt('explode', a.pos, { vol: 0.55, ref: 6, rate: 0.5, net: false });
        }
        break;
      }
      default: break;
    }
  }

  // ---------------- 64Hz 发送本机输入（按下沿立即发包 + 3 包滚动边缘冗余抗连续丢包） ----------------
  sendInput() {
    if (this.isSpectator || !this.g || this.g.over) return;
    const g = this.g, P = g.player, c = P.cmd;
    const holdScopeBit = (typeof Settings !== 'undefined' && Settings.data && Settings.data.scopeMode === 'hold') ? 128 : 0;
    const noAutoReloadBit = (typeof Settings !== 'undefined' && Settings.data && Settings.data.autoReload === false) ? 256 : 0;
    const b = (c.attack ? 1 : 0) | (c.attack2 ? 2 : 0) | (c.use ? 4 : 0) | (c.walk ? 8 : 0) | (c.duck ? 16 : 0) | (c.jump ? 32 : 0) | (c.sprint ? 64 : 0) | holdScopeBit | noAutoReloadBit;
    const scopeZoomBit = (c.scopeZoomPressed || (typeof Input !== 'undefined' && Input.bindPressed && Input.bindPressed('scopeZoom'))) ? 256 : 0;
    const eNow = (c.attackPressed ? 1 : 0) | (c.attack2Pressed ? 2 : 0) | (c.usePressed ? 4 : 0) | (c.reload ? 8 : 0) | (c.jumpPressed ? 16 : 0) |
      (c.duckPressed ? 32 : 0) | (c.drop ? 64 : 0) | (c.inspect ? 128 : 0) | scopeZoomBit;
    this._accEdge |= eNow;
    if (c.slotReq) this._accSlot = c.slotReq;
    c.slotReq = null; c.drop = false; c.inspect = false; c.scopeZoomPressed = false;

    this.n++;
    const hasEdge = this._accEdge !== 0 || !!this._accSlot;
    const isWs = this.transport === 'ws';
    const wsBuf = (isWs && this.conn && this.conn.ws && Number(this.conn.ws.bufferedAmount)) || 0;
    if (isWs && !hasEdge && wsBuf > 16384) return;
    const inEvery = (isWs && ((this.rtt != null && this.rtt > 120) || wsBuf > 4096)) ? 4 : NET_INPUT_EVERY;
    if (!hasEdge && (this.n % inEvery !== 0)) return;

    const e = this._accEdge;
    const sr = this._accSlot;
    this._accEdge = 0;
    this._accSlot = null;

    const sq = ++this.inSeq;
    if (this.conn) this.conn._inSeq = sq;
    const m = {
      t: 'in',
      ...(this.matchGen ? { mg: this.matchGen } : {}),
      sq,
      ss: (P.spawnSeq || 0) & 0xff,
      rt: r3(this.renderT()),
      p: nv(P.pos),
      v: nv(P.vel),
      yw: r3(P.yaw),
      pt: r3(P.pitch),
      f: (P.ducked ? 1 : 0) | (P.sliding ? 2 : 0) | (P.onGround ? 4 : 0) | (P.sprinting ? 8 : 0) | (P.sprintRecover > 0 ? 16 : 0),
      da: r2(P.duckAmt),
      sa: r2(P.slideAmt),
      li: r2(P.landInacc),
      c: [c.fwd, c.side],
      b,
      e,
    };
    if (sr) m.sr = sr;
    if (this._edgeHist[0]) m.pe = this._edgeHist[0];
    if (this._edgeHist[1]) m.pe2 = this._edgeHist[1];
    if (this._slotHist[0]) m.psr = this._slotHist[0];
    if (this._slotHist[1]) m.psr2 = this._slotHist[1];
    this._edgeHist[1] = this._edgeHist[0];
    this._edgeHist[0] = e;
    this._slotHist[1] = this._slotHist[0];
    this._slotHist[0] = sr;
    if (this.rtt != null && (this.inSeq % 32 === 0 || this._lastSentRtt == null || Math.abs(this.rtt - this._lastSentRtt) >= 4)) {
      m.rtt = this.rtt;
      this._lastSentRtt = this.rtt;
    }
    this.conn.sendFast(m);
  }

  sendPref(patch) {
    if (this.isSpectator || !patch || typeof patch !== 'object') return false;
    const msg = Object.assign({ t: 'pref' }, patch);
    this.conn.send(msg);
    return true;
  }

  // C06 (#16): 同步客户端当前半场/阵营临时装配（军牌、MVP音乐盒、手套）给房主，绝不修改持久 Settings.data
  syncLocalLoadout(actor, force) {
    if (this.isSpectator || !this.conn || typeof this.conn.send !== 'function') return false;
    const P = actor || (this.g && this.g.player);
    if (!P) return false;
    const team = P.team === 'T' ? 'T' : 'CT';
    const dogtagStyle = (typeof P.dogtagStyle === 'string' && P.dogtagStyle)
      ? P.dogtagStyle
      : ((typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedDogtagStyle)
        ? window.AchievementsV9.getEquippedDogtagStyle()
        : ((typeof Settings !== 'undefined' && Settings.data && Settings.data.dogtagStyle) || 'tactical_steel'));
    const mvpMusicKit = (typeof P.mvpMusicKit === 'string' && P.mvpMusicKit)
      ? P.mvpMusicKit
      : ((typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedMvpMusicKit)
        ? window.AchievementsV9.getEquippedMvpMusicKit()
        : ((typeof Settings !== 'undefined' && Settings.data && Settings.data.mvpMusicKit) || 'default_sandstorm'));
    const gloveId = (typeof P.gloveId === 'string' && P.gloveId)
      ? P.gloveId
      : ((typeof Settings !== 'undefined' && Settings.data && typeof Settings.data.gloves === 'string') ? Settings.data.gloves : '');
    const key = `${this.matchGen || 0}|${team}|${dogtagStyle}|${mvpMusicKit}|${gloveId}`;
    if (!force && this._lastLoadoutSyncKey === key) return false;
    this._lastLoadoutSyncKey = key;
    this.conn.send({
      t: 'loadout_sync',
      ...(this.matchGen ? { mg: this.matchGen } : {}),
      team,
      dogtagStyle,
      mvpMusicKit,
      ...(gloveId ? { gloveId } : {}),
    });
    return true;
  }

  send(obj) {
    if (this.isSpectator) {
      if (!obj || (obj.t !== 'pi' && obj.t !== 'sync' && obj.t !== 'chat')) return;
    }
    this.conn.send(obj);
  }
}

// ======================================================================
//  加入端 / 观战端的模式：比分 / 阶段 / 炸弹（含 LED 闪烁）照房主快照同步
// ======================================================================
class ModeMirror {
  constructor(g, id) {
    this.g = g; this.id = id;
    this.title = {
      comp: '爆破竞技',
      wingman: '2v2 搭档',
      tdm: '团队死斗',
      ffa: '自由混战',
      armsrace: '军备竞赛',
      retake: '残局回防',
      zombie: '异变生化',
      parkour: '身法跑酷',
      knife_arena: '刀锋竞技场',
      heist: '战术夺金',
      sniper_duel: '狙击对决',
      domination: '三点占领',
      escape: '感染逃生',
      prophunt: '捉迷藏',
    }[id] || '爆破竞技';
    this.infiniteMoney = id === 'tdm' || id === 'ffa' || id === 'armsrace' || id === 'zombie' || id === 'parkour' || id === 'knife_arena' || id === 'sniper_duel' || id === 'domination' || id === 'escape' || id === 'prophunt';
    this.showMoney = id !== 'retake' && id !== 'armsrace' && id !== 'zombie' && id !== 'parkour' && id !== 'knife_arena' && id !== 'sniper_duel' && id !== 'domination' && id !== 'escape' && id !== 'prophunt';
    const isSpec = !!(g && (g.spectatorOnly || (g.net && g.net.isSpectator)));
    this.spectateAllowed = isSpec || id === 'comp' || id === 'wingman' || id === 'retake' || id === 'zombie' || id === 'heist' || id === 'sniper_duel' || id === 'escape' || id === 'prophunt';
    const teamSize = clamp((g && g.opts && g.opts.size) || 5, 1, 5);
    this.limit = id === 'ffa'
      ? 40
      : id === 'knife_arena'
        ? (teamSize >= 5 ? 60 : teamSize >= 4 ? 50 : 40)
        : clamp(30 + teamSize * 10, 50, 80);
    this.round = 0;
    this.ladder = (typeof ARMS_RACE_LADDER !== 'undefined' && Array.isArray(ARMS_RACE_LADDER))
      ? ARMS_RACE_LADDER
      : ['mp9', 'p90', 'nova', 'galil', 'famas', 'm4a1s', 'm4a4', 'ak47', 'ssg08', 'awp', 'deagle', 'karambit'];
    this.killsPerLevel = 2;
    this.score = { CT: 0, T: 0 }; this.lossStreak = { CT: 0, T: 0 }; this.half = 8; this._halftimeDone = false;
    this.phase = 'live'; this.bomb = null; this.tl = null; this.cb = false; this.bt = 0;
    this.bombMesh = null;
    this.bombLight = null;
    this._bombLedT = 0;
  }
  setup() {}
  tick() {}
  onKill() {}
  canBuy(a) {
    if (this.g.spectatorOnly || (this.g.net && this.g.net.isSpectator)) return false;
    return a === this.g.player && a.alive && this.cb;
  }
  buyTimeLeft() { return this.bt; }
  timeLeft() { return C4Clock.active(this) ? this.bomb.timer : this.tl; }
  leader() {
    let best = null;
    for (const a of this.g.actors) {
      if (!best || (a.arLevel || 0) > (best.arLevel || 0)
        || ((a.arLevel || 0) === (best.arLevel || 0) && ((a.arProgress || 0) > (best.arProgress || 0) || a.kills > best.kills))) {
        best = a;
      }
    }
    return best ? { name: best.name, team: best.team, level: best.arLevel || 0, total: this.ladder.length } : null;
  }
  pulseBombLight() {
    if (!this.bombLight || !this.bombLight.material) return;
    this.bombLight.material.color.setRGB(8, 0.4, 0.3);
    this._bombLedT = 0.095;
  }
  updateLed(dt) {
    if (this._bombLedT > 0) {
      this._bombLedT -= dt;
      if (this._bombLedT <= 0 && this.bombLight && this.bombLight.material) {
        this.bombLight.material.color.setRGB(0.6, 0.02, 0.02);
      }
    }
    if (C4Clock.active(this) && Number.isFinite(this.bomb.timer)) {
      this.bomb.timer = Math.max(0, this.bomb.timer - dt);
    }
  }
  syncBomb(b) {
    if (!b) { this.bomb = null; this.clearMesh(); return; }
    if (this.bombMesh && (!b.p || b.e || this.bomb?.round !== this.round)) this.clearMesh();
    const prevSameRound = this.bomb && this.bomb.round === this.round;
    const prevPlanted = !!(prevSameRound && this.bomb.planted);
    const prevDefused = !!(prevSameRound && this.bomb.defused);
    const prevExploded = !!(prevSameRound && this.bomb.exploded);
    const B = this.bomb || (this.bomb = { pos: new THREE.Vector3() });
    B.round = this.round;
    B.dropped = !!b.d; B.planted = !!b.p; B.exploded = !!b.e; B.defused = !!b.f; vn(b.x, B.pos);
    B.site = b.st || '';
    B.timer = Number.isFinite(b.tm) ? clamp(b.tm, 0, C4Clock.duration) : null;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      const mg = (this.g && this.g.matchGen) || 1;
      const rd = this.round || 1;
      const hf = this._halftimeDone ? 2 : 1;
      const absTime = (this.g && this.g.time) || 0;
      if (!prevPlanted && B.planted) {
        window.RoundReplay.recordEvent({ eventId: 'c4_plant_' + rd, type: 'c4_plant', absTime, matchGen: mg, round: rd, half: hf, pos: B.pos, site: B.site, visibleToTeams: ['CT', 'T'] });
      }
      if (!prevDefused && B.defused) {
        window.RoundReplay.recordEvent({ eventId: 'c4_defuse_' + rd, type: 'c4_defuse', absTime, matchGen: mg, round: rd, half: hf, pos: B.pos, site: B.site, visibleToTeams: ['CT', 'T'] });
      }
      if (!prevExploded && B.exploded) {
        window.RoundReplay.recordEvent({ eventId: 'c4_explode_' + rd, type: 'c4_explode', absTime, matchGen: mg, round: rd, half: hf, pos: B.pos, site: B.site, visibleToTeams: ['CT', 'T'] });
      }
    }
    if (B.planted && !B.exploded && !this.bombMesh) {
      const m = this.g.bombModel(B.pos, b.y);
      this.bombMesh = m.group;
      this.bombLight = m.light || null;
      this._bombLedT = 0;
    }
  }
  clearMesh() {
    if (this.bombMesh) {
      this.g.scene.remove(this.bombMesh);
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(this.bombMesh);
    }
    this.bombMesh = null;
    this.bombLight = null;
    this._bombLedT = 0;
  }
  dispose() { this.clearMesh(); }
  applySnapshot(snap) { this._v9Snap = snap || null; }
  // M01/M05 (#17): 与房主同源的速度倍率，供 Game.getModeSpeedMultiplier / Actor.simulate 使用
  getCarrySpeedMultiplier(actor) {
    if (this.id !== 'heist') return 1.0;
    if (typeof ModesV9 !== 'undefined' && typeof ModesV9.getModeSpeedMultiplier === 'function') {
      return ModesV9.getModeSpeedMultiplier(this._v9Snap, actor);
    }
    return 1.0;
  }
  getSpeedMultiplier(actor) {
    if (this.id !== 'prophunt') return 1.0;
    if (typeof ModesV9 !== 'undefined' && typeof ModesV9.getModeSpeedMultiplier === 'function') {
      return ModesV9.getModeSpeedMultiplier(this._v9Snap, actor);
    }
    return 1.0;
  }
  getPropOrientedBox(actor) {
    if (this.id !== 'prophunt') return null;
    return (typeof ModesV9 !== 'undefined' && typeof ModesV9.getPropOrientedBox === 'function')
      ? ModesV9.getPropOrientedBox(actor)
      : (actor && actor.propBox ? actor.propBox : null);
  }
  raycastPropHit(actor, origin, dir, maxDist) {
    if (this.id !== 'prophunt') return null;
    return (typeof ModesV9 !== 'undefined' && typeof ModesV9.raycastPropHit === 'function')
      ? ModesV9.raycastPropHit(actor, origin, dir, maxDist)
      : null;
  }
  // M01/M04 (#32): 镜像 HUD 经 ModesV9.buildMirrorHudState 补齐携金/保险箱/逃生阶段/人数等全部字段
  getHudState() {
    if (!this._v9Snap) return null;
    if (typeof ModesV9 !== 'undefined' && typeof ModesV9.buildMirrorHudState === 'function') {
      return ModesV9.buildMirrorHudState(this.id, this._v9Snap, this.g && this.g.player, this.g && this.g.actors);
    }
    return Object.assign({ active: true, mode: this.id }, this._v9Snap);
  }
  canScope() {
    if (this.id !== 'sniper_duel') return true;
    const sd = (this._v9Snap && this._v9Snap.rules) || (this.g && this.g.opts && this.g.opts.sniperDuel) || null;
    return !(sd && sd.noscopeOnly);
  }
  shouldHideNametag(viewer, target) {
    if (this.id !== 'prophunt' || !target) return false;
    const targetIsHider = !!(target.isProp || target.team === 'T');
    if (!targetIsHider) return false;
    if (!viewer) return true;
    if (viewer === target) return false;
    if (viewer.isSpectator || viewer.role === 'spec' || viewer.role === 'spectator' || (this.g && this.g.spectatorOnly)) return true;
    return viewer.team !== target.team;
  }
  shouldHideRadarDot(viewer, target) {
    return this.shouldHideNametag(viewer, target);
  }
  getSpectatorFilter(viewer) {
    if (this.id !== 'prophunt') return null;
    const isSpec = !viewer || !!viewer.isSpectator || viewer.role === 'spec' || viewer.role === 'spectator' || !!(this.g && this.g.spectatorOnly);
    const isHider = !isSpec && !!(viewer.isProp || viewer.team === 'T');
    return {
      allowXray: false,
      allowFreeCam: false,
      hideHiders: !isHider,
      allowedTargets: isHider ? 'hiders_only' : 'hunters_only',
      allowedTeams: isHider ? ['T'] : ['CT'],
      hideNametags: !isHider,
      hideRadarDots: !isHider,
      redactHiderPositions: !isHider,
    };
  }
}

// ======================================================================
//  云端联机大厅（WebRTC P2P 直连 · Cloudflare Durable Objects 6 位房号）
// ======================================================================
const CALLSIGN_KEY = 'lvtushouji:arcade-callsign:v1';
const NAME_KEY = 'sandstorm_fps_netname';
const REGION_KEY = 'sandstorm_fps_region_v1';
const PUBLIC_POLL_MS = 10_000;
const PUBLIC_POLL_BACKOFF_MS = [10_000, 20_000, 45_000];
const NET_RECONNECT_GRACE_MS = 8500;
const VALID_LOBBY_MODES = ['comp', 'wingman', 'tdm', 'ffa', 'armsrace', 'retake', 'zombie', 'parkour', 'knife_arena', 'heist', 'sniper_duel', 'domination', 'escape', 'prophunt'];
const WIRE_TO_CLIENT_MODE = {
  elimination: 'comp',
  comp: 'comp',
  wingman: 'wingman',
  deathmatch: 'tdm',
  tdm: 'tdm',
  ffa: 'ffa',
  armsrace: 'armsrace',
  retake: 'retake',
  zombie: 'zombie',
  parkour: 'parkour',
  knife_arena: 'knife_arena',
  heist: 'heist',
  sniper_duel: 'sniper_duel',
  domination: 'domination',
  escape: 'escape',
  prophunt: 'prophunt',
};
function isCompetitiveWeatherMode(mode) {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  return m === 'comp' || m === 'elimination' || m === 'wingman';
}
function isDeepSpaceWeatherMap(mapId) {
  const mp = typeof mapId === 'string' ? mapId.trim().toLowerCase() : '';
  return mp === 'orbital' || mp === 'iwanna' || mp === 'lost_station';
}
function isWeatherLockedForRoom(mode, mapId, isRankedStandard) {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (isDeepSpaceWeatherMap(mapId) || m === 'parkour') return true;
  return Boolean(isRankedStandard && isCompetitiveWeatherMode(m));
}
const VALID_LOBBY_MUTATORS = ['pistol', 'sniper', 'scout', 'hsonly', 'nadefest', 'vampire', 'bighead', 'randomgun'];
const VALID_LOBBY_REGIONS = ['apac', 'apac-ne', 'apac-se', 'wnam', 'enam', 'weur'];
const REGION_LABELS = {
  apac: '亚太 APAC',
  'apac-ne': '东北亚 日韩',
  'apac-se': '东南亚 新加坡',
  wnam: '美西',
  enam: '美东',
  weur: '欧洲',
};

function normalizeRoomCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function normLobbyMutators(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    for (const k of VALID_LOBBY_MUTATORS) {
      if (raw[k]) list.push(k);
    }
  }
  if (typeof normMutators === 'function') return normMutators(list);
  const out = [];
  let hasWeaponMut = false;
  for (const x of list) {
    if (typeof x !== 'string' || !VALID_LOBBY_MUTATORS.includes(x) || out.includes(x)) continue;
    if (x === 'pistol' || x === 'sniper' || x === 'scout') {
      if (hasWeaponMut) continue;
      hasWeaponMut = true;
    }
    out.push(x);
  }
  return out;
}

function normLobbyOpts(raw, fallback) {
  const base = fallback || {
    mode: 'comp', diff: 'normal', size: 5, map: 'dust', ff: false, lowGrav: false,
    mutators: [], coopMode: false, presetId: '',
    allVsAi: false, ctSize: 5, tSize: 5, startMoney: 800, roundsToWin: 5, halftimeSwap: false, tacticalTimeout: true,
  };
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = VALID_LOBBY_MODES.includes(src.mode) ? src.mode : (VALID_LOBBY_MODES.includes(base.mode) ? base.mode : 'comp');
  const mutators = normLobbyMutators(src.mutators !== undefined ? src.mutators : base.mutators);
  const requested = src.sameLoadout ?? base.sameLoadout;
  const sameLoadout = requested === true && SameLoadout.allowed(mode, mutators);
  const extendedKits = sameLoadout && !!(src.extendedKits !== undefined ? src.extendedKits : base.extendedKits);
  const infiniteNades = !!(src.infiniteNades !== undefined ? src.infiniteNades : base.infiniteNades) && mode !== 'parkour' && mode !== 'range';
  const maxActiveCap = (typeof window !== 'undefined' && window.ModesV9 && Number.isFinite(window.ModesV9.MAX_ACTIVE_NADES)) ? window.ModesV9.MAX_ACTIVE_NADES : 12;
  const maxActiveNades = infiniteNades ? clamp(Number(src.maxActiveNades ?? base.maxActiveNades) || maxActiveCap, 1, maxActiveCap) : undefined;
  const v9KitVer = (typeof window !== 'undefined' && window.ModesV9 && Number.isSafeInteger(window.ModesV9.KIT_VERSION_V9)) ? window.ModesV9.KIT_VERSION_V9 : 2;
  const rawSd = (src.sniperDuel && typeof src.sniperDuel === 'object') ? src.sniperDuel : (base.sniperDuel && typeof base.sniperDuel === 'object' ? base.sniperDuel : null);
  const sdSizeRaw = rawSd && Number(rawSd.teamSize);
  const sniperDuel = mode === 'sniper_duel'
    ? {
      teamSize: (sdSizeRaw === 1 || sdSizeRaw === 2 || sdSizeRaw === 5) ? sdSizeRaw : 1,
      noscopeOnly: !!(rawSd && rawSd.noscopeOnly),
      oneShotKill: !!(rawSd && rawSd.oneShotKill),
      sniperWeapon: (rawSd && typeof rawSd.sniperWeapon === 'string' && rawSd.sniperWeapon) ? rawSd.sniperWeapon : 'awp',
    }
    : undefined;
  const rawSize = Number(src.size !== undefined ? src.size : base.size);
  const size = mode === 'wingman' ? 2 : (mode === 'sniper_duel' && sniperDuel ? sniperDuel.teamSize : clamp(Number.isFinite(rawSize) ? Math.round(rawSize) : 5, 1, 5));
  const lowGrav = mutators.includes('scout') ? true : !!(src.lowGrav !== undefined ? src.lowGrav : base.lowGrav);
  const coopMode = !!(src.coopMode !== undefined ? src.coopMode : base.coopMode);
  const rawPreset = src.presetId !== undefined ? src.presetId : base.presetId;
  const presetId = typeof rawPreset === 'string' ? rawPreset.trim().slice(0, 64) : '';
  const allVsAi = !!(src.allVsAi !== undefined ? src.allVsAi : base.allVsAi);
  const fallbackCt = (src.size !== undefined && src.ctSize === undefined) ? size : (base.ctSize != null ? base.ctSize : size);
  const fallbackT = (src.size !== undefined && src.tSize === undefined) ? size : (base.tSize != null ? base.tSize : size);
  const rawCt = Number(src.ctSize !== undefined ? src.ctSize : fallbackCt);
  const rawT = Number(src.tSize !== undefined ? src.tSize : fallbackT);
  const ctSize = (mode === 'wingman' && !allVsAi) ? 2 : clamp(Number.isFinite(rawCt) ? Math.round(rawCt) : size, 1, 5);
  const tSize = (mode === 'wingman' && !allVsAi) ? 2 : clamp(Number.isFinite(rawT) ? Math.round(rawT) : size, 1, 5);
  const rawMoney = Number(src.startMoney !== undefined ? src.startMoney : (base.startMoney != null ? base.startMoney : 800));
  const startMoney = Number.isFinite(rawMoney) ? clamp(Math.round(rawMoney), 0, 16000) : 800;
  const rawRounds = Number(src.roundsToWin !== undefined ? src.roundsToWin : (base.roundsToWin != null ? base.roundsToWin : 5));
  const roundsToWin = Number.isFinite(rawRounds) ? clamp(Math.round(rawRounds), 1, 16) : 5;
  const halftimeSwap = !!(src.halftimeSwap !== undefined ? src.halftimeSwap : base.halftimeSwap);
  const tacticalTimeout = src.tacticalTimeout !== undefined
    ? !!src.tacticalTimeout
    : (base.tacticalTimeout !== undefined ? !!base.tacticalTimeout : true);
  const rawWeather = src.weatherPreset !== undefined ? src.weatherPreset : base.weatherPreset;
  const weatherPreset = (typeof window !== 'undefined' && window.WeatherPresets && typeof window.WeatherPresets.normalize === 'function')
    ? window.WeatherPresets.normalize(rawWeather)
    : (['default', 'noon', 'sunset', 'rainstorm', 'night', 'morning_fog', 'sandstorm'].includes(String(rawWeather || '').toLowerCase())
      ? String(rawWeather).toLowerCase()
      : 'default');
  const rawMapId = typeof src.map === 'string' && src.map ? src.map : (base.map || 'dust');
  const safeMapId = (typeof window !== 'undefined' && window.MapsV9 && typeof window.MapsV9.normalizeMapId === 'function')
    ? window.MapsV9.normalizeMapId(rawMapId, base.map || 'dust')
    : rawMapId;
  return {
    mode,
    diff: ['easy', 'normal', 'hard', 'cosmic'].includes(src.diff) ? src.diff : (base.diff || 'normal'),
    size,
    map: safeMapId,
    ff: !!(src.ff !== undefined ? src.ff : base.ff),
    lowGrav,
    mutators,
    sameLoadout,
    kitVersion: sameLoadout ? ((extendedKits || infiniteNades) ? v9KitVer : SameLoadout.version) : undefined,
    extendedKits,
    infiniteNades,
    ...(maxActiveNades != null ? { maxActiveNades } : {}),
    ...(sniperDuel ? { sniperDuel } : {}),
    coopMode,
    presetId,
    allVsAi,
    ctSize,
    tSize,
    startMoney,
    roundsToWin,
    halftimeSwap,
    tacticalTimeout,
    weatherPreset,
  };
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

const Lobby = {
  conn: null, role: null, roomCode: null, players: [], spectators: [], gracePeers: new Map(),
  publicRooms: [], publicLoading: false, publicTimer: null, publicPollStep: 0, publicPollActive: false, _lastPublicSig: null, lastTeams: {},
  region: 'apac',
  opts: {
    mode: 'comp',
    diff: 'normal',
    size: 5,
    map: (typeof Settings !== 'undefined' && Settings.data && Settings.data.map) || 'dust',
    ff: false,
    lowGrav: !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.lowGrav),
    mutators: normLobbyMutators(typeof Settings !== 'undefined' && Settings.data ? Settings.data.mutators : []),
    coopMode: false,
    presetId: '',
    allVsAi: false,
    ctSize: 5,
    tSize: 5,
    startMoney: 800,
    roundsToWin: 5,
    halftimeSwap: false,
    tacticalTimeout: true,
    weatherPreset: (typeof Settings !== 'undefined' && Settings.data && Settings.data.weatherPreset) || 'default',
  },
  isRankedStandard: true,
  roomLocked: false,
  hasPassword: false,
  chatMessages: [],
  chatScope: 'all',
  readyCountdown: 0,
  _readyTimer: null,
  mapVote: null,
  _mapVoteTimer: null,
  _voteMatchRef: null,
  friendsActive: [],
  regionPingMs: null,
  regionColo: '',
  coopCheckpoints: [],
  pendingBrokenDestructibles: [],
  pendingBreakableStages: [],
  pendingZombieState: null,
  roomPresets: [],
  friendsList: [],
  inGame: false, hostIn: false, hostGame: false,
  ctx: null, busy: false, _matchGen: 0,

  rememberTeams() {
    for (const p of this.players) {
      if (p && p.pid && (p.team === 'CT' || p.team === 'T')) {
        this.lastTeams[p.pid] = p.team;
      }
    }
  },
  cancelGracePeer(pid) {
    const entry = this.gracePeers.get(pid);
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      this.gracePeers.delete(pid);
    }
    return entry || null;
  },
  clearGracePeers() {
    for (const entry of this.gracePeers.values()) {
      if (entry && entry.timer) clearTimeout(entry.timer);
    }
    this.gracePeers.clear();
  },
  abortInFlightGame() {
    if (typeof Engine !== 'undefined' && (this.inGame || Engine._starting || (Engine.game && Engine.game.net))) {
      Engine.quitToMenu(true);
    }
  },
  publicRoomsSignature(rooms) {
    if (!Array.isArray(rooms)) return '[]';
    return JSON.stringify(rooms.map((r) => [
      r && r.code ? String(r.code) : '',
      r && (r.mapId || r.map) ? String(r.mapId || r.map) : '',
      r && r.mode ? String(r.mode) : '',
      Number(r && r.humanCount) || 0,
      Number(r && r.maxHumans) || 0,
      r && r.phase ? String(r.phase) : (r && r.inGame ? 'live' : 'lobby'),
      Number(r && (r.scoreBlue != null ? r.scoreBlue : r.scoreCT)) || 0,
      Number(r && (r.scoreRed != null ? r.scoreRed : r.scoreT)) || 0,
      r && (r.hostName || r.name) ? String(r.hostName || r.name) : '',
      r && r.hasPassword ? 1 : 0,
      r && r.locked ? 1 : 0,
    ]));
  },
  publicPollDelayMs() {
    const idx = Math.max(0, Math.min(PUBLIC_POLL_BACKOFF_MS.length - 1, this.publicPollStep | 0));
    return PUBLIC_POLL_BACKOFF_MS[idx] || PUBLIC_POLL_MS;
  },
  schedulePublicPoll() {
    if (this.publicTimer) {
      clearTimeout(this.publicTimer);
      this.publicTimer = null;
    }
    const lobbyEl = $('lobby');
    if (!this.publicPollActive || this.conn || !lobbyEl || lobbyEl.classList.contains('hidden') || document.hidden) {
      return;
    }
    const delay = this.publicPollDelayMs();
    this.publicTimer = setTimeout(() => {
      this.publicTimer = null;
      const el = $('lobby');
      if (!this.publicPollActive || this.conn || !el || el.classList.contains('hidden') || document.hidden) return;
      this.refreshPublicRooms({ auto: true });
    }, delay);
  },
  startPublicPoll() {
    this.stopPublicPoll();
    const lobbyEl = $('lobby');
    if (this.conn || !lobbyEl || lobbyEl.classList.contains('hidden') || document.hidden) return;
    this.publicPollActive = true;
    this.publicPollStep = 0;
    this.schedulePublicPoll();
  },
  stopPublicPoll() {
    this.publicPollActive = false;
    if (this.publicTimer) {
      clearTimeout(this.publicTimer);
      this.publicTimer = null;
    }
  },

  init() {
    let nm = '';
    try { nm = localStorage.getItem(CALLSIGN_KEY) || localStorage.getItem(NAME_KEY) || ''; } catch (e) { /* ignore */ }
    $('lbName').value = nm.trim().slice(0, 16) || '火星特勤' + Math.floor(Math.random() * 900 + 100);
    try {
      const savedReg = localStorage.getItem(REGION_KEY);
      if (savedReg && VALID_LOBBY_REGIONS.includes(savedReg)) this.region = savedReg;
    } catch (e) { /* ignore */ }
    const regEl = $('lbRegion');
    if (regEl) {
      const syncRegionBtns = () => regEl.querySelectorAll('b[data-r]').forEach((x) => {
        const on = x.dataset.r === this.region;
        x.classList.toggle('on', on);
        x.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      syncRegionBtns();
      const selectRegion = (el) => {
        const b = el && el.closest ? el.closest('b[data-r]') : null; if (!b) return;
        this.region = b.dataset.r;
        syncRegionBtns();
        try { localStorage.setItem(REGION_KEY, this.region); } catch (err) { /* ignore */ }
        Sound.play('ui_click');
      };
      regEl.addEventListener('click', (e) => selectRegion(e.target));
      regEl.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.code !== 'Space') return;
        const b = e.target && e.target.closest ? e.target.closest('b[data-r]') : null; if (!b) return;
        e.preventDefault();
        selectRegion(b);
      });
    }
    $('lbName').addEventListener('change', () => this.myName());
    this.syncAccountUI();
    if (typeof SandstormAccount !== 'undefined') {
      SandstormAccount.onChange(() => this.syncAccountUI());
    }
    if ($('lbCode')) {
      $('lbCode').addEventListener('input', () => {
        const clean = normalizeRoomCode($('lbCode').value);
        if ($('lbCode').value !== clean) $('lbCode').value = clean;
      });
      $('lbCode').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this.joinRoom($('lbCode').value); }
      });
    }
    if ($('lbJoinPass')) {
      $('lbJoinPass').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this.joinRoom($('lbCode') ? $('lbCode').value : ''); }
      });
    }
    if ($('lbRoomPass')) {
      $('lbRoomPass').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this.createRoom(); }
      });
    }
    if ($('btnNet')) $('btnNet').addEventListener('click', () => this.open());
    if ($('lbBack')) $('lbBack').addEventListener('click', () => this.close());
    if ($('lbHost')) $('lbHost').addEventListener('click', () => this.createRoom());
    if ($('lbQuickPlay')) $('lbQuickPlay').addEventListener('click', () => { void this.quickPlay(); });
    if ($('lbJoin')) $('lbJoin').addEventListener('click', () => this.joinRoom($('lbCode') ? $('lbCode').value : ''));
    if ($('lbRefresh')) $('lbRefresh').addEventListener('click', () => {
      this.refreshPublicRooms({ manual: true });
      void this.refreshFriendsActive();
      void this.probeRegionLatency();
    });
    if ($('lbCopyCode')) $('lbCopyCode').addEventListener('click', () => this.copyRoomCode());
    if ($('lbCopyLink')) $('lbCopyLink').addEventListener('click', () => this.copyInviteLink());
    if ($('lbInviteBtn')) $('lbInviteBtn').addEventListener('click', () => this.inviteSelectedFriend());
    if ($('lbPresetSelect')) {
      $('lbPresetSelect').addEventListener('change', (e) => {
        const pid = e.target ? String(e.target.value || '') : '';
        const preset = this.roomPresets.find((p) => p.id === pid);
        if (preset) {
          this.applyPreset(preset);
          this.status(`已套用预设「${preset.name}」（自定义房间不计入标准天梯）`);
        } else {
          this.opts.presetId = '';
        }
      });
    }
    if ($('lbLeave')) $('lbLeave').addEventListener('click', () => this.disconnect());
    if ($('lbStart')) $('lbStart').addEventListener('click', () => this.hostStart());
    if ($('lbReady')) $('lbReady').addEventListener('click', () => this.toggleReady());
    if ($('lbAutoBalance')) $('lbAutoBalance').addEventListener('click', () => this.autoBalanceTeams());
    if ($('lbSwitchRole')) $('lbSwitchRole').addEventListener('click', () => this.switchRole());
    if ($('lbLockRoom')) {
      $('lbLockRoom').addEventListener('change', (e) => {
        if (this.role !== 'host') {
          e.target.checked = !!this.roomLocked;
          return;
        }
        this.setRoomLocked(!!e.target.checked);
      });
    }
    if ($('lbChatScope')) {
      $('lbChatScope').addEventListener('click', () => {
        this.chatScope = this.chatScope === 'team' ? 'all' : 'team';
        this._syncChatScopeBtn();
        Sound.play('ui_click');
      });
    }
    const submitLobbyChat = () => {
      const inp = $('lbChatInput');
      if (!inp) return;
      const val = String(inp.value || '').trim();
      if (!val) return;
      if (this.sendChat(val, this.chatScope)) {
        inp.value = '';
      }
    };
    if ($('lbChatSend')) $('lbChatSend').addEventListener('click', submitLobbyChat);
    if ($('lbChatInput')) {
      $('lbChatInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitLobbyChat();
        }
      });
    }
    if ($('lbVoiceToggle')) {
      $('lbVoiceToggle').addEventListener('click', () => {
        if (typeof VoiceChat !== 'undefined') void VoiceChat.toggle();
      });
    }
    if ($('lbVoiceMode')) {
      $('lbVoiceMode').addEventListener('click', () => {
        if (typeof VoiceChat !== 'undefined') VoiceChat.setMode(VoiceChat.mode === 'ptt' ? 'open' : 'ptt');
      });
    }
    if ($('lbVoiceScope')) {
      $('lbVoiceScope').addEventListener('click', () => {
        if (typeof VoiceChat !== 'undefined') VoiceChat.setScope(VoiceChat.scope === 'team' ? 'all' : 'team');
      });
    }
    if ($('lbFriendsActive')) {
      $('lbFriendsActive').addEventListener('click', (e) => {
        const specBtn = e.target && e.target.closest ? e.target.closest('[data-friend-spec]') : null;
        if (specBtn) {
          const code = normalizeRoomCode(specBtn.dataset.friendSpec);
          if (code.length === 6) {
            if ($('lbCode')) $('lbCode').value = code;
            void this.joinRoom(code, 'spec');
          }
          return;
        }
        const joinBtn = e.target && e.target.closest ? e.target.closest('[data-friend-join]') : null;
        if (joinBtn) {
          const code = normalizeRoomCode(joinBtn.dataset.friendJoin);
          if (code.length === 6) {
            if ($('lbCode')) $('lbCode').value = code;
            void this.joinRoom(code, 'guest');
          }
        }
      });
    }
    if ($('lbJoinGame')) $('lbJoinGame').addEventListener('click', () => this.conn && this.role === 'guest' && this.conn.send({ t: 'join' }));
    if ($('lbPublicList')) $('lbPublicList').addEventListener('click', (e) => {
      const specBtn = e.target.closest('[data-spec-code]');
      if (specBtn) {
        const code = normalizeRoomCode(specBtn.dataset.specCode);
        if (code.length === 6) {
          if ($('lbCode')) $('lbCode').value = code;
          this.joinRoom(code, 'spec');
        }
        return;
      }
      const btn = e.target.closest('[data-join-code]');
      if (!btn || btn.disabled) return;
      const code = normalizeRoomCode(btn.dataset.joinCode);
      if (code.length === 6) {
        if ($('lbCode')) $('lbCode').value = code;
        this.joinRoom(code, 'guest');
      }
    });
    const applyLobbyOptBtn = (b) => {
      if (!b || this.role !== 'host') return;
      const k = b.dataset.k, v = b.dataset.v;
      if (this.opts.sameLoadout && ((k === 'mode' && !SameLoadout.allowed(v, [])) ||
          (k === 'mut' && !SameLoadout.allowed(this.opts.mode, [v])))) {
        this.status('同装对决仅支持回合制，不能启用强制武器词条', true);
        return;
      }
      if (k === 'sameLoadout') {
        if (this.inGame || this.players.length > 1 || this.spectators.length) {
          this.status('仅空房候场时可切换同装对决', true);
          return;
        }
        if (v === '1' && !SameLoadout.allowed(this.opts.mode, this.opts.mutators)) {
          this.status('请先取消强制武器词条', true);
          return;
        }
        this.opts.sameLoadout = v === '1';
        this.opts.kitVersion = (this.opts.extendedKits || this.opts.infiniteNades)
          ? ((typeof window !== 'undefined' && window.ModesV9 && window.ModesV9.KIT_VERSION_V9) || 2)
          : SameLoadout.version;
      } else if (k === 'extendedKits') {
        this.opts.extendedKits = v === '1';
        if (this.opts.sameLoadout) {
          this.opts.kitVersion = (this.opts.extendedKits || this.opts.infiniteNades) ? 2 : SameLoadout.version;
        }
      } else if (k === 'infiniteNades') {
        this.opts.infiniteNades = v === '1';
        this.opts.maxActiveNades = 12;
        if (this.opts.sameLoadout) {
          this.opts.kitVersion = (this.opts.extendedKits || this.opts.infiniteNades) ? 2 : SameLoadout.version;
        }
      } else if (k === 'sdSize' || k === 'sdNoscope' || k === 'sdOneShot') {
        const curSd = Object.assign({ teamSize: 1, noscopeOnly: false, oneShotKill: false, sniperWeapon: 'awp' }, this.opts.sniperDuel || null);
        if (k === 'sdSize') { curSd.teamSize = Number(v) === 2 ? 2 : (Number(v) === 5 ? 5 : 1); this.opts.size = curSd.teamSize; this.opts.ctSize = curSd.teamSize; this.opts.tSize = curSd.teamSize; }
        if (k === 'sdNoscope') curSd.noscopeOnly = v === '1';
        if (k === 'sdOneShot') curSd.oneShotKill = v === '1';
        this.opts.sniperDuel = curSd;
      } else if (k === 'mut') {
        const cur = new Set(normLobbyMutators(this.opts.mutators));
        if (v === 'hsonly' || v === 'nadefest' || v === 'vampire' || v === 'bighead' || v === 'randomgun') {
          if (cur.has(v)) cur.delete(v); else cur.add(v);
        } else {
          cur.delete('pistol'); cur.delete('sniper'); cur.delete('scout');
          if (v) cur.add(v);
        }
        this.opts.mutators = normLobbyMutators(Array.from(cur));
        if (this.opts.mutators.includes('scout')) this.opts.lowGrav = true;
      } else if (k === 'mode') {
        this.opts.mode = VALID_LOBBY_MODES.includes(v) ? v : 'comp';
        if (this.opts.mode === 'wingman' && !this.opts.allVsAi) {
          this.opts.size = 2;
          this.opts.ctSize = 2;
          this.opts.tSize = 2;
        }
      } else if (k === 'size') {
        if (this.opts.mode === 'wingman') return;
        const sz = clamp(Number(v) || 5, 1, 5);
        this.opts.size = sz;
        this.opts.ctSize = sz;
        this.opts.tSize = sz;
      } else if (k === 'ctSize' || k === 'tSize') {
        this.opts[k] = clamp(Number(v) || 5, 1, 5);
      } else if (k === 'startMoney') {
        this.opts.startMoney = clamp(Number(v) || 800, 0, 16000);
      } else if (k === 'roundsToWin') {
        this.opts.roundsToWin = clamp(Number(v) || 5, 1, 16);
      } else if (k === 'ff' || k === 'lowGrav' || k === 'coopMode' || k === 'allVsAi' || k === 'halftimeSwap' || k === 'tacticalTimeout') {
        this.opts[k] = v === '1';
      } else {
        this.opts[k] = v;
      }
      this.opts = normLobbyOpts(this.opts);
      Sound.play('ui_click'); this.broadcast(); this.render();
    };
    if ($('lbOpts')) {
      $('lbOpts').addEventListener('click', (e) => applyLobbyOptBtn(e.target.closest('b[data-k]')));
      $('lbOpts').addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.code !== 'Space') return;
        const b = e.target && e.target.closest ? e.target.closest('b[data-k]') : null; if (!b || this.role !== 'host') return;
        e.preventDefault();
        const k = b.dataset.k, v = b.dataset.v;
        applyLobbyOptBtn(b);
        const next = $('lbOpts').querySelector(`b[data-k="${k}"][data-v="${v}"]`);
        if (next) next.focus();
      });
    }
    if ($('lbPlayers')) $('lbPlayers').addEventListener('click', (e) => {
      const muteBtn = e.target && e.target.closest ? e.target.closest('[data-voice-mute-pid]') : null;
      if (muteBtn) {
        const pid = Number(muteBtn.dataset.voiceMutePid);
        if (pid > 0 && typeof VoiceChat !== 'undefined' && typeof VoiceChat.toggleMutePeer === 'function') {
          VoiceChat.toggleMutePeer(pid);
          this.render();
        }
        Sound.play('ui_click');
        return;
      }
      const kickBtn = e.target && e.target.closest ? e.target.closest('[data-kick-pid]') : null;
      if (kickBtn && this.role === 'host') {
        const pid = Number(kickBtn.dataset.kickPid);
        if (pid > 0) this.kickPlayer(pid);
        Sound.play('ui_click');
        return;
      }
      const xferBtn = e.target && e.target.closest ? e.target.closest('[data-transfer-pid]') : null;
      if (xferBtn && this.role === 'host') {
        const pid = Number(xferBtn.dataset.transferPid);
        if (pid > 0) this.transferHost(pid);
        Sound.play('ui_click');
        return;
      }
      if (this.role === 'spec') return;
      const b = e.target.closest('[data-team]'); if (!b) return;
      const pid = Number(b.dataset.pid), team = b.dataset.team;
      if (this.role === 'host') {
        const p = this.players.find((x) => x.pid === pid);
        if (p) {
          p.team = team;
          this.rememberTeams();
          this.broadcast();
          this.render();
          if (typeof VoiceChat !== 'undefined') VoiceChat.refreshAudioRouting();
        }
      } else if (this.conn && pid === this.conn.id) {
        this.conn.send({ t: 'team', team });
      }
      Sound.play('ui_click');
    });
    if ($('lbRetryP2P')) {
      $('lbRetryP2P').addEventListener('click', () => {
        Sound.play('ui_click');
        this.retryP2P();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.stopPublicPoll();
      } else if (!this.conn && !$('lobby').classList.contains('hidden')) {
        this.refreshPublicRooms();
        this.startPublicPoll();
      }
    });
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || typeof e.data !== 'object') return;
      if (e.data.type === 'sandstorm:sync-room') {
        const code = normalizeRoomCode(e.data.code);
        const wantRole = e.data.role === 'spec' ? 'spec' : 'guest';
        if (code.length === 6) {
          const sameRoom = this.roomCode === code;
          const sameRole = this.role === wantRole || (wantRole === 'guest' && this.role === 'host');
          if (!sameRoom || !sameRole) {
            if (this.conn) this.disconnect(true);
            this.openWithRoom(code, wantRole === 'spec' ? 'spec' : undefined);
          }
        } else if (this.conn) {
          this.disconnect();
        }
      } else if (e.data.type === 'sandstorm:launch-weekly') {
        const ev = e.data.event && typeof e.data.event === 'object' ? e.data.event : null;
        if (typeof Parkour !== 'undefined' && typeof Parkour.setPendingWeeklyEvent === 'function') {
          Parkour.setPendingWeeklyEvent(ev);
        }
        if (typeof Engine !== 'undefined' && typeof Engine.startGame === 'function') {
          const targetMap = (ev && (ev.mapId === 'orbital' || ev.mapId === 'iwanna')) ? ev.mapId : 'orbital';
          void Engine.startGame(null, {
            overrideOpts: { mode: 'parkour', map: targetMap, weeklyMode: true, weeklyEvent: ev },
          });
        }
      } else if (e.data.type === 'sandstorm:launch-preset') {
        const preset = e.data.preset && typeof e.data.preset === 'object' ? e.data.preset : null;
        if (preset) {
          void (async () => {
            if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.ready && typeof SandstormAccount.whenReady === 'function') {
              await SandstormAccount.whenReady(2500);
            }
            const runPreset = () => {
              this._openAfterAuth();
              this.applyPreset(preset);
              this.render();
              if (this.conn) this.disconnect(true);
              void this.createRoom();
            };
            if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
              SandstormAccount.requireAuth('创建好友房预设需先登录账号', runPreset);
              return;
            }
            runPreset();
          })();
        }
      }
    });
  },
  syncAccountUI() {
    const nameEl = $('lbName');
    const badgeEl = $('lbVerifiedBadge');
    const loggedIn = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated();
    if (nameEl) {
      if (loggedIn) {
        nameEl.value = SandstormAccount.getDisplayName('火星特勤');
        nameEl.readOnly = true;
        nameEl.classList.add('locked');
      } else {
        nameEl.readOnly = false;
        nameEl.classList.remove('locked');
      }
    }
    if (badgeEl) {
      if (loggedIn) {
        const rm = SandstormAccount.getMyRankProgress().rank;
        badgeEl.classList.remove('hidden');
        badgeEl.innerHTML =
          '<span class="lp-ver" title="已认证账号">✓</span>' +
          '<span>已认证呼号</span>' +
          '<span class="lp-rank" style="color:' + esc(rm.color) + '">' + esc(rm.name) + '</span>' +
          '<button type="button" class="lb-edit-callsign" id="lbEditCallsign">前往个人中心改名</button>';
        const editBtn = $('lbEditCallsign');
        if (editBtn) {
          editBtn.addEventListener('click', () => SandstormAccount.navigateToAccount('profile'));
        }
      } else {
        badgeEl.classList.add('hidden');
        badgeEl.innerHTML = '';
      }
    }
    if (!this.conn && !$('lobby').classList.contains('hidden') && !loggedIn) {
      this.close();
    }
  },
  _openAfterAuth() {
    if (!this.conn && typeof Engine !== 'undefined' && Engine.opts) {
      if (VALID_LOBBY_MODES.includes(Engine.opts.mode)) this.opts.mode = Engine.opts.mode;
      if (Engine.opts.map) this.opts.map = Engine.opts.map;
      if (Engine.opts.diff) this.opts.diff = Engine.opts.diff;
      if (Engine.opts.size != null) this.opts.size = Number(Engine.opts.size) || 5;
      if (Engine.opts.lowGrav != null) this.opts.lowGrav = !!Engine.opts.lowGrav;
      this.opts.sameLoadout = Engine.opts.sameLoadout === true;
      if (Engine.opts.mutators != null) this.opts.mutators = normLobbyMutators(Engine.opts.mutators);
      this.opts = normLobbyOpts(this.opts);
    }
    this.syncAccountUI();
    $('menu').classList.add('hidden');
    $('lobby').classList.remove('hidden');
    this.render();
    if (!this.conn) {
      this.refreshPublicRooms();
      this.startPublicPoll();
      void this.refreshFriendsActive();
      void this.probeRegionLatency();
    }
    void this.refreshPresetsAndFriends();
  },
  applyPreset(preset) {
    if (!preset || typeof preset !== 'object') return;
    const cfg = preset.config && typeof preset.config === 'object' ? preset.config : preset;
    const onlineToClient = {
      elimination: 'comp',
      wingman: 'wingman',
      deathmatch: 'tdm',
      ffa: 'ffa',
      armsrace: 'armsrace',
      retake: 'retake',
      zombie: 'zombie',
      parkour: 'parkour',
      knife_arena: 'knife_arena',
    };
    const nextMode = onlineToClient[cfg.mode] || (VALID_LOBBY_MODES.includes(cfg.mode) ? cfg.mode : 'comp');
    const nextDiff = cfg.botDifficulty === 'rookie' ? 'easy' : cfg.botDifficulty === 'commander' ? 'hard' : 'normal';
    const nextSize = clamp(Math.ceil((Number(cfg.maxHumans) || 6) / 2), 1, 5);
    this.opts = normLobbyOpts({
      mode: nextMode,
      map: cfg.mapId || 'dust',
      diff: nextDiff,
      size: nextSize,
      mutators: Array.isArray(cfg.mutators) ? cfg.mutators : [],
      coopMode: !!cfg.coopMode,
      presetId: preset.id || '',
    }, this.opts);
  },
  async refreshPresetsAndFriends() {
    if (typeof SandstormAccount === 'undefined' || !SandstormAccount.isAuthenticated()) {
      this.roomPresets = [];
      this.friendsList = [];
      this.renderPresetAndFriendPickers();
      return;
    }
    const [pr, fr] = await Promise.all([
      typeof SandstormAccount.fetchRoomPresets === 'function' ? SandstormAccount.fetchRoomPresets() : Promise.resolve({ presets: [] }),
      typeof SandstormAccount.fetchFriends === 'function' ? SandstormAccount.fetchFriends() : Promise.resolve({ friends: [] }),
    ]);
    this.roomPresets = Array.isArray(pr && pr.presets) ? pr.presets : [];
    this.friendsList = Array.isArray(fr && fr.friends) ? fr.friends : [];
    this.renderPresetAndFriendPickers();
  },
  renderPresetAndFriendPickers() {
    const presetSel = $('lbPresetSelect');
    if (presetSel) {
      const curVal = this.opts && this.opts.presetId ? this.opts.presetId : '';
      presetSel.innerHTML = '<option value="">标准配置（计入天梯）</option>' +
        this.roomPresets.map((p) => `<option value="${esc(p.id)}"${p.id === curVal ? ' selected' : ''}>${esc(p.name)}${p.config && p.config.coopMode ? ' [协作]' : ''}</option>`).join('');
    }
    const friendSel = $('lbInviteFriend');
    const inviteWrap = $('lbInviteWrap');
    if (friendSel) {
      if (!this.friendsList.length) {
        friendSel.innerHTML = '<option value="">暂无已添加好友</option>';
      } else {
        friendSel.innerHTML = '<option value="">选择好友发送邀请…</option>' +
          this.friendsList.map((f) => `<option value="${esc(f.peerUserId)}">${esc(f.displayName || f.username || f.peerUserId)}</option>`).join('');
      }
    }
    if (inviteWrap) {
      inviteWrap.classList.toggle('hidden', !this.conn || !this.roomCode);
    }
  },
  async inviteSelectedFriend() {
    if (!this.roomCode || typeof SandstormAccount === 'undefined' || typeof SandstormAccount.inviteFriendToRoom !== 'function') return;
    const sel = $('lbInviteFriend');
    const targetUserId = sel ? String(sel.value || '').trim() : '';
    if (!targetUserId) {
      this.status('请先在下拉列表中选择一位好友', true);
      return;
    }
    const res = await SandstormAccount.inviteFriendToRoom(this.roomCode, targetUserId);
    if (res && res.invited) {
      this.status(`已向好友发送房间 ${this.roomCode} 的站内游戏邀请`);
    } else {
      this.status((res && res.error) || '发送好友邀请失败', true);
    }
  },
  sendCoopCheckpoint(cpIndex, total, elapsedMs) {
    if (!this.conn || !this.opts || !this.opts.coopMode) return;
    const payload = {
      t: 'coop_cp',
      pid: this.conn.id,
      name: this.name || this.myName(),
      cpIndex: Math.max(0, Math.trunc(Number(cpIndex) || 0)),
      total: Math.max(1, Math.trunc(Number(total) || 15)),
      elapsedMs: Math.max(0, Math.trunc(Number(elapsedMs) || 0)),
    };
    if (this.role === 'host') {
      this.conn.sendTo('*', payload, true);
    } else if (this.role === 'guest') {
      this.conn.wsSend(payload);
    }
  },
  _recordCoopCheckpoint(from, m) {
    if (!m || m.t !== 'coop_cp') return;
    const entry = {
      pid: Number(m.pid) || from,
      name: m.name || `特勤${Number(m.pid) || from}`,
      cpIndex: Number(m.cpIndex) || 0,
      total: Number(m.total) || 15,
      elapsedMs: Number(m.elapsedMs) || 0,
    };
    const idx = this.coopCheckpoints.findIndex((c) => c.pid === entry.pid);
    if (idx >= 0) this.coopCheckpoints[idx] = entry;
    else if (this.coopCheckpoints.length < 16) this.coopCheckpoints.push(entry);
    if (typeof Parkour !== 'undefined' && typeof Parkour.onCoopCheckpoint === 'function') {
      Parkour.onCoopCheckpoint(entry);
    }
  },
  async _ensureAuthReady() {
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.ready && typeof SandstormAccount.whenReady === 'function') {
      await SandstormAccount.whenReady(2500);
    }
  },
  async open() {
    await this._ensureAuthReady();
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('联机对战需先登录账号（不重载当前 3D 战场）', () => this._openAfterAuth());
      return;
    }
    this._openAfterAuth();
  },
  async openWithRoom(code, role) {
    const clean = normalizeRoomCode(code);
    const joinRole = role === 'spec' ? 'spec' : 'guest';
    await this._ensureAuthReady();
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      if (clean.length === 6) SandstormAccount.pendingJoinRoom = clean;
      SandstormAccount.requireAuth('加入云端联机房间需先登录账号（登录后自动连接）', () => {
        SandstormAccount.pendingJoinRoom = '';
        void this.openWithRoom(clean, joinRole);
      });
      return;
    }
    this._openAfterAuth();
    if ($('lbCode') && clean) $('lbCode').value = clean;
    if (clean.length === 6) {
      await this.joinRoom(clean, joinRole);
    } else if (code != null && String(code).trim().length > 0) {
      this.status('请输入完整的 6 位房间码', true);
    }
  },
  close() { this.stopPublicPoll(); $('lobby').classList.add('hidden'); $('menu').classList.remove('hidden'); },
  status(s, err) { const el = $('lbStatus'); if (!el) return; el.textContent = s; el.classList.toggle('err', !!err); },
  notifyParentRoom(code) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'sandstorm:room', code: code || null }, location.origin);
      }
    } catch (e) { /* ignore */ }
  },
  wsUrlForCode(code, role) {
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const roleQ = role === 'spec' ? '&role=spec' : '';
    return `${wsProto}//${location.host}/api/arena/ws?room=${encodeURIComponent(code)}&proto=sandstorm${roleQ}`;
  },
  myName() {
    if (typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated()) {
      return SandstormAccount.getDisplayName('火星特勤');
    }
    const el = $('lbName');
    const raw = el ? el.value : '';
    const n = String(raw || '').replace(/[<>]/g, '').trim().slice(0, 16) || '火星特勤';
    try {
      localStorage.setItem(CALLSIGN_KEY, n);
      localStorage.setItem(NAME_KEY, n);
    } catch (e) { /* ignore */ }
    return n;
  },

  async refreshPublicRooms(opts = {}) {
    const isAutoPoll = !!(opts && opts.auto);
    if (!isAutoPoll) {
      this.publicPollStep = 0;
    }
    if (this.publicLoading) return;
    this.publicLoading = true;
    this.renderPublicRooms();
    try {
      const res = await fetch('/api/arena/rooms', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const nextRooms = Array.isArray(data && data.rooms) ? data.rooms : [];
      const nextSig = this.publicRoomsSignature(nextRooms);
      const changed = this._lastPublicSig !== null && nextSig !== this._lastPublicSig;
      this._lastPublicSig = nextSig;
      this.publicRooms = nextRooms;
      if (!isAutoPoll || changed) {
        this.publicPollStep = 0;
      } else {
        this.publicPollStep = Math.min(PUBLIC_POLL_BACKOFF_MS.length - 1, (this.publicPollStep | 0) + 1);
      }
    } catch (e) {
      _arenaLog('warn', 'refreshPublicRooms failed', { path: '/api/arena/rooms', method: 'GET', meta: { err: e && e.message } });
      this.publicRooms = [];
      this.publicPollStep = Math.min(PUBLIC_POLL_BACKOFF_MS.length - 1, (this.publicPollStep | 0) + 1);
    } finally {
      this.publicLoading = false;
      this.renderPublicRooms();
      if (this.publicPollActive) {
        this.schedulePublicPoll();
      }
    }
  },

  renderPublicRooms() {
    const box = $('lbPublicList');
    if (!box) return;
    if (this.publicLoading && !this.publicRooms.length) {
      box.innerHTML = '<div class="lbpub-empty">正在查询云端公开房间…</div>';
      return;
    }
    if (!this.publicRooms.length) {
      box.innerHTML = '<div class="lbpub-empty">当前暂无公开房间，点击上方「创建云端房间」即可开黑</div>';
      return;
    }
    const modeLabels = {
      elimination: '5v5 爆破竞技',
      wingman: '2v2 搭档',
      deathmatch: '团队死斗',
      ffa: '自由混战',
      armsrace: '军备竞赛',
      retake: '残局回防',
      zombie: '异变生化',
      parkour: '身法跑酷',
      knife_arena: '刀锋竞技场',
    };
    const mapNames = {
      dust: '炽沙小镇',
      frost: '极地科研站',
      harbor: '黄昏货运港',
      mars: '赤岩前哨',
      ship: '运输船',
      skyline: '霓虹天际线',
      biolab: '生化禁区',
      orbital: '星际空间站',
      citadel: '双塔古堡',
      iwanna: '异星坑爹塔',
    };
    box.innerHTML = this.publicRooms.map((r) => {
      const modeLabel = modeLabels[r.mode] || '5v5 爆破竞技';
      const mapLabel = mapNames[r.mapId] || '炽沙小镇';
      const isLive = r.phase === 'live' || r.phase === 'freeze' || r.phase === 'round_over';
      const scoreText = isLive ? ` · T ${Number(r.scoreRed) || 0} : ${Number(r.scoreBlue) || 0} CT` : '';
      const stateText = isLive ? '激战中' : '候场中';
      const full = Number(r.humanCount) >= Number(r.maxHumans);
      const passBadge = r.hasPassword ? '<span class="lbpub-state pass">🔒 密码</span>' : '';
      const lockBadge = r.locked ? '<span class="lbpub-state lock">已锁</span>' : '';
      let actionsHtml = '';
      if (full || r.locked) {
        actionsHtml = `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="mini primary" data-spec-code="${esc(r.code)}">进入观战</button></div>`;
      } else if (isLive) {
        actionsHtml = `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="mini" data-spec-code="${esc(r.code)}">进入观战</button><button type="button" class="mini primary" data-join-code="${esc(r.code)}">加入</button></div>`;
      } else {
        actionsHtml = `<button type="button" class="mini primary" data-join-code="${esc(r.code)}">加入</button>`;
      }
      return `<div class="lbpub-item"><div class="lbpub-meta"><span class="lbpub-code">${esc(r.code)}</span><span class="lbpub-name">${esc(r.hostName || r.name || '沙暴房间')}</span><span class="lbpub-sub">${esc(mapLabel)} · ${modeLabel} · ${Number(r.humanCount) || 0}/${Number(r.maxHumans) || 10}${scoreText}</span><span class="lbpub-state${isLive ? ' live' : ''}">${stateText}</span>${passBadge}${lockBadge}</div>${actionsHtml}</div>`;
    }).join('');
  },

  async createRoom(createOpts) {
    if (this.busy) {
      this.status('正在连接房间，请稍候…');
      return;
    }
    if (this.conn) {
      this.disconnect(true);
    }
    await this._ensureAuthReady();
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('创建云端联机房间需先登录账号', () => { void this.createRoom(createOpts); });
      return;
    }
    const rawPass = (createOpts && typeof createOpts.password === 'string')
      ? createOpts.password
      : (($('lbRoomPass') && $('lbRoomPass').value) || ($('cloudRoomPass') && $('cloudRoomPass').value) || '');
    const password = String(rawPass || '').trim();
    if (password && (password.length < 4 || password.length > 16)) {
      this.status('房间密码长度需为 4–16 位，或留空表示无密码', true);
      if ($('lbRoomPass')) $('lbRoomPass').focus();
      return;
    }
    this.busy = true;
    const reqStartedAt = performance.now();
    try {
      Sound.init(); Sound.play('ui_click');
      const name = this.myName();
      const isPublic = $('lbPublic') ? !!$('lbPublic').checked : true;
      this.opts = normLobbyOpts(this.opts);
      const modeMap = {
        comp: 'elimination',
        wingman: 'wingman',
        tdm: 'deathmatch',
        ffa: 'ffa',
        armsrace: 'armsrace',
        retake: 'retake',
        zombie: 'zombie',
        parkour: 'parkour',
        knife_arena: 'knife_arena',
        heist: 'heist',
        sniper_duel: 'sniper_duel',
        domination: 'domination',
        escape: 'escape',
        prophunt: 'prophunt',
      };
      const mode = modeMap[this.opts.mode] || 'elimination';
      const mapId = this.opts.map || 'dust';
      const effCt = this.opts.mode === 'wingman' && !this.opts.allVsAi ? 2 : clamp(Number(this.opts.ctSize) || Number(this.opts.size) || 5, 1, 5);
      const effT = this.opts.mode === 'wingman' && !this.opts.allVsAi ? 2 : clamp(Number(this.opts.tSize) || Number(this.opts.size) || 5, 1, 5);
      const maxHumans = this.opts.mode === 'wingman' && !this.opts.allVsAi ? 4 : Math.max(2, Math.min(10, effCt + effT));
      const botCount = Math.max(0, Math.min(10, effCt + effT - 1));
      const botDifficulty = this.opts.diff === 'easy'
        ? 'rookie'
        : (this.opts.diff === 'hard' || this.opts.diff === 'cosmic') ? 'commander' : 'veteran';
      const regionLabel = REGION_LABELS[this.region] || this.region || '亚太';
      this.status(`正在分配 ${regionLabel} 云端 6 位房间码…`);
      _arenaLog('info', 'createRoom start', { path: '/api/arena/rooms', method: 'POST', meta: { mode, mapId, region: this.region, isPublic, maxHumans, hasPassword: Boolean(password) } });
      const reqPayload = JSON.stringify({
        name: (name + ' 的沙暴战局').slice(0, 28),
        hostName: name,
        mode,
        mapId,
        mutators: this.opts.mutators || [],
        ...(this.opts.sameLoadout ? { sameLoadout: true, kitVersion: this.opts.kitVersion } : {}),
        ...(this.opts.extendedKits ? { extendedKits: true } : {}),
        ...(this.opts.infiniteNades ? { infiniteNades: true, maxActiveNades: this.opts.maxActiveNades || 12 } : {}),
        ...(this.opts.mode === 'sniper_duel' && this.opts.sniperDuel ? { sniperDuel: this.opts.sniperDuel } : {}),
        coopMode: !!this.opts.coopMode,
        ...(this.opts.presetId ? { presetId: this.opts.presetId } : {}),
        ...(password ? { password } : {}),
        allVsAi: !!this.opts.allVsAi,
        ctSize: effCt,
        tSize: effT,
        startMoney: this.opts.startMoney,
        roundsToWin: this.opts.roundsToWin,
        halftimeSwap: !!this.opts.halftimeSwap,
        tacticalTimeout: this.opts.tacticalTimeout !== false,
        weatherPreset: this.opts.weatherPreset || 'default',
        region: this.region,
        isPublic,
        maxHumans,
        botCount,
        botDifficulty,
      });
      let code = '';
      try {
        const postCreate = async (forceCsrf) => {
          const csrf = typeof SandstormAccount !== 'undefined'
            ? (forceCsrf && typeof SandstormAccount.refreshCsrfToken === 'function'
              ? await SandstormAccount.refreshCsrfToken()
              : await SandstormAccount.ensureCsrfToken())
            : '';
          return fetch('/api/arena/rooms', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
              ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
            },
            body: reqPayload,
          });
        };
        let res = await postCreate(false);
        // CSRF 令牌过期/轮换（403 + X-Travel-Csrf-Error 或 CSRF 特征）自动刷新重试一次
        if (res.status === 403 && typeof SandstormAccount !== 'undefined') {
          const csrfHdr = res.headers && res.headers.get ? res.headers.get('x-travel-csrf-error') : '';
          const peek = await res.clone().json().catch(() => ({}));
          if (csrfHdr === '1' || (peek && (peek.code === 'CSRF_INVALID' || /csrf|安全令牌|跨站/i.test(String(peek.error || ''))))) {
            _arenaLog('warn', 'createRoom 403 CSRF retry', { path: '/api/arena/rooms', method: 'POST', status: 403 });
            res = await postCreate(true);
          }
        }
        if (res.status === 401 && typeof SandstormAccount !== 'undefined') {
          _arenaLog('warn', 'createRoom 401 unauthorized', { path: '/api/arena/rooms', method: 'POST', status: 401 });
          await SandstormAccount.applyAuthState({ user: null });
          SandstormAccount.requireAuth('登录状态已失效，请重新登录后创建房间', () => { void this.createRoom(createOpts); });
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.code) {
          _arenaLog('error', 'createRoom HTTP failed', {
            path: '/api/arena/rooms',
            method: 'POST',
            status: res.status,
            durationMs: performance.now() - reqStartedAt,
            meta: { error: data && data.error },
          });
          throw new Error(data.error || `创建云端房间失败 (HTTP ${res.status})`);
        }
        code = normalizeRoomCode(data.code);
        if (code.length !== 6) throw new Error('服务端返回的房间码格式异常');
        _arenaLog('info', 'createRoom allocated', {
          path: '/api/arena/rooms',
          method: 'POST',
          status: res.status,
          durationMs: performance.now() - reqStartedAt,
          meta: { room: code, mode, mapId },
        });
      } catch (e) {
        this.status(e && e.message ? e.message : '创建云端房间失败', true);
        return;
      }

      this.status('房间 ' + code + ' 已就绪，正在建立低延迟联机通道…');
      let conn = null;
      let hostWelcome = null;
      for (let wsTry = 0; wsTry < 2; wsTry++) {
        conn = new NetConn(this.wsUrlForCode(code, 'host'));
        try {
          hostWelcome = await conn.open('host', name, password ? { password } : undefined);
          break;
        } catch (e) {
          try { conn.close(); } catch (_) { /* ignore */ }
          const isTransient = !e || (!NET_FATAL_ERR_CODES.has(e.code) && (e.wsCode === 1006 || e.code === 'handshake_timeout' || !e.opened));
          if (wsTry === 0 && isTransient) {
            // 先核验是否其实会话已失效（401 被浏览器掩盖为 1006），否则短暂等待后自动重试 1 次
            if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.fetchMe === 'function') {
              const me = await SandstormAccount.fetchMe({ force: true });
              if (!me || !me.user) {
                _arenaLog('warn', 'createRoom ws failed due to expired session', { path: '/api/arena/ws', meta: { room: code } });
                SandstormAccount.requireAuth('登录状态已失效，请重新登录后创建房间', () => { void this.createRoom(createOpts); });
                return;
              }
            }
            this.status(`房间 ${code} 通道建连波动，正在自动重试…`);
            await new Promise((r) => setTimeout(r, 450));
            continue;
          }
          _arenaLog('error', 'createRoom ws failed', {
            path: '/api/arena/ws',
            durationMs: performance.now() - reqStartedAt,
            meta: { room: code, code: e && e.code, wsCode: e && e.wsCode, msg: e && e.message },
          });
          this.status((e && e.message) ? e.message : '连接云端房间失败，请点击重试', true);
          return;
        }
      }
      this.clearGracePeers();
      this.cancelReadyCountdown(false);
      this._clearMapVote(true);
      this.chatMessages = [];
      this.roomLocked = Boolean(hostWelcome && hostWelcome.locked);
      this.hasPassword = Boolean(password || (hostWelcome && hostWelcome.hasPassword));
      if ($('lbRoomPass')) $('lbRoomPass').value = '';
      if ($('cloudRoomPass')) $('cloudRoomPass').value = '';
      const verifiedName = (hostWelcome && hostWelcome.name) || name;
      const myRankId = (hostWelcome && hostWelcome.rankId) ||
        (typeof SandstormAccount !== 'undefined' ? SandstormAccount.getMyRankProgress().rank.id : 'private');
      const myUserId = (hostWelcome && hostWelcome.userId) ||
        (typeof SandstormAccount !== 'undefined' ? SandstormAccount.getUserId() : '');
      this.conn = conn; this.role = 'host'; this.roomCode = code; this.name = verifiedName; this.hostIn = true; this.hostGame = false;
      const isV9Mode = ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt'].includes(this.opts.mode);
      this.isRankedStandard = hostWelcome && hostWelcome.isRankedStandard === false
        ? false
        : (!this.opts.sameLoadout && !this.opts.extendedKits && !this.opts.infiniteNades && !isV9Mode && !this.opts.presetId && !this.opts.coopMode && !this.opts.allVsAi && (!this.opts.mutators || this.opts.mutators.length === 0));
      const hostWeatherLocked = isWeatherLockedForRoom(this.opts.mode, this.opts.map, this.isRankedStandard);
      if (hostWelcome && typeof hostWelcome.weatherPreset === 'string') {
        this.opts = normLobbyOpts({ weatherPreset: hostWeatherLocked ? 'default' : hostWelcome.weatherPreset }, this.opts);
      } else if (hostWeatherLocked && this.opts.weatherPreset !== 'default') {
        this.opts = normLobbyOpts({ weatherPreset: 'default' }, this.opts);
      }
      this.coopCheckpoints = Array.isArray(hostWelcome && hostWelcome.coopCheckpoints) ? hostWelcome.coopCheckpoints.slice() : [];
      this.spectators = [];
      this.stopPublicPoll();
      conn.isPeerActive = (pid) => this.players.some((p) => p.pid === pid && !p.disconnected);
      conn.onmsg = (from, m) => this.onMessage(from, m);
      conn.onclose = (reason) => this.lost(reason || '与云端房间的连接已断开');
      conn.ontransport = () => this.render();
      conn.onstatus = (s, err) => this.status(s, err);
      this.players = [{
        pid: conn.id,
        name: verifiedName,
        team: Engine.opts.team || 'CT',
        host: true,
        ready: false,
        userId: myUserId,
        rankId: myRankId,
        verified: Boolean(myUserId || (hostWelcome && hostWelcome.verified)),
      }];
      this.rememberTeams();
      this.ctx = null;
      this.notifyParentRoom(code);
      conn._syncP2pSet(true);
      this.broadcast();
      this.status(`云端房间 ${code} 已开启${this.hasPassword ? '（已设密码）' : ''}（自动启用 WebRTC P2P 直连），分享房号或邀请直链即可开黑`);
      this.render();
    } finally {
      this.busy = false;
    }
  },

  async joinRoom(rawCode, role = 'guest', joinOpts) {
    const code = normalizeRoomCode(rawCode);
    const joinRole = role === 'spec' ? 'spec' : 'guest';
    if (this.busy) {
      this.status('正在连接房间，请稍候…');
      return;
    }
    if (this.conn) {
      const sameRoom = this.roomCode === code;
      const sameRole = this.role === joinRole || (joinRole === 'guest' && this.role === 'host');
      if (sameRoom && sameRole) {
        if ($('menu')) $('menu').classList.add('hidden');
        if ($('lobby')) $('lobby').classList.remove('hidden');
        this.render();
        return;
      }
      this.disconnect(true);
    }
    await this._ensureAuthReady();
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('加入云端联机房间需先登录账号', () => { void this.joinRoom(rawCode, role, joinOpts); });
      return;
    }
    if (code.length !== 6) {
      this.status('请输入完整的 6 位房间码', true);
      return;
    }
    const rawPass = (joinOpts && typeof joinOpts.password === 'string')
      ? joinOpts.password
      : (($('lbJoinPass') && $('lbJoinPass').value) || ($('cloudJoinPass') && $('cloudJoinPass').value) || '');
    const password = String(rawPass || '').trim();
    this.busy = true;
    const joinStartedAt = performance.now();
    try {
      Sound.init(); Sound.play('ui_click');
      const name = this.myName();
      this.status(joinRole === 'spec' ? `正在以观战模式连接房间 ${code}…` : `正在加入云端房间 ${code}…`);
      _arenaLog('info', 'joinRoom start', { path: '/api/arena/ws', meta: { room: code, role: joinRole, hasPassword: Boolean(password) } });
      let conn = null;
      let welcome = null;
      let lastErr = null;
      for (let wsTry = 0; wsTry < 2; wsTry++) {
        conn = new NetConn(this.wsUrlForCode(code, joinRole));
        try {
          welcome = await conn.open(joinRole, name, password ? { password } : undefined);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          try { conn.close(); } catch (_) { /* ignore */ }
          const errCode = e && e.code ? String(e.code) : '';
          const isFatal = NET_FATAL_ERR_CODES.has(errCode) || NET_FATAL_CLOSE_CODES.has(e && e.wsCode);
          const isTransient = !e || (!isFatal && (e.wsCode === 1006 || errCode === 'handshake_timeout' || !e.opened));
          if (wsTry === 0 && isTransient) {
            // 先核验登录会话真值（避免 401 被掩盖为 1006 死循环重试）
            if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.fetchMe === 'function') {
              const me = await SandstormAccount.fetchMe({ force: true }).catch(() => null);
              if (!me || !me.user) {
                _arenaLog('warn', 'joinRoom ws failed due to expired session', { path: '/api/arena/ws', meta: { room: code, role: joinRole } });
                this.status('登录状态已失效，请重新登录后加入房间', true);
                SandstormAccount.requireAuth('登录状态已失效，请重新登录后加入房间', () => { void this.joinRoom(code, joinRole, joinOpts); });
                return;
              }
            }
            this.status(`房间 ${code} 通道建连波动，正在自动重试…`);
            await new Promise((r) => setTimeout(r, 450));
            continue;
          }
          break;
        }
      }
      if (lastErr) {
        const e = lastErr;
        const errCode = e && e.code ? String(e.code) : '';
        let errMsg = (e && e.message) ? e.message : '加入房间失败，请核对 6 位房间码';
        let canSpectateFull = false;
        let canRetryPassword = false;
        let inviteReason = '';
        let authExpired = false;

        if (errCode === 'wrong_password') {
          errMsg = password
            ? `房间 ${code} 密码错误，请核对密码后重试 `
            : `房间 ${code} 需要密码，请在密码框输入后重试 `;
          canRetryPassword = true;
        } else if (errCode === 'room_locked') {
          errMsg = `房间 ${code} 已被房主锁定，暂不允许新玩家加入 `;
          canSpectateFull = joinRole === 'guest';
        } else if (errCode === 'kicked' || (e && e.wsCode === 4002)) {
          errMsg = (e && e.message) ? e.message : '你已被房主移出该房间，无法再次加入';
        } else {
          // 浏览器隐藏 WS 升级 HTTP 状态码（401/403/404/409/429 统一表现为 1006）：并行核验 invite-status 与登录会话真值
          const needHttpDiag = !e || !e.opened || e.wsCode === 1006 || errCode === 'room_full';
          const diagPromises = [];
          if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.fetchRoomInviteStatus === 'function') {
            diagPromises.push(SandstormAccount.fetchRoomInviteStatus(code).catch(() => null));
          } else {
            diagPromises.push(Promise.resolve(null));
          }
          if (needHttpDiag && typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.fetchMe === 'function') {
            diagPromises.push(SandstormAccount.fetchMe({ force: true }).catch(() => null));
          } else {
            diagPromises.push(Promise.resolve(undefined));
          }
          const [st, meData] = await Promise.all(diagPromises);
          inviteReason = st && st.reason ? String(st.reason) : '';

          if (meData !== undefined && (!meData || !meData.user)) {
            authExpired = true;
            errMsg = '登录状态已失效，请重新登录后加入房间';
          } else if (st && st.valid === false && st.reason === 'expired_or_closed') {
            errMsg = `房间 ${code} 不存在、邀请已过期或房间已关闭`;
          } else if (joinRole === 'guest' && (errCode === 'room_full' || (st && (st.reason === 'room_full_spectate_only' || st.full === true)))) {
            errMsg = `房间 ${code} 玩家席位已满，仅余观战席 `;
            canSpectateFull = true;
          }
        }
        _arenaLog('error', 'joinRoom failed', {
          path: '/api/arena/ws',
          durationMs: performance.now() - joinStartedAt,
          meta: {
            room: code,
            role: joinRole,
            code: errCode,
            wsCode: e && e.wsCode,
            opened: !!(e && e.opened),
            inviteReason,
            authExpired,
            err: errMsg,
          },
        });
        this.status(errMsg, true);
        if (authExpired && typeof SandstormAccount !== 'undefined') {
          SandstormAccount.requireAuth(errMsg, () => { void this.joinRoom(code, joinRole, joinOpts); });
          return;
        }
        if (canRetryPassword) {
          if ($('lbCode')) $('lbCode').value = code;
          const passEl = $('lbJoinPass') || $('cloudJoinPass');
          if (passEl) {
            passEl.focus();
            if (typeof passEl.select === 'function') passEl.select();
          }
          const stEl = $('lbStatus');
          if (stEl) {
            const retryBtn = document.createElement('button');
            retryBtn.type = 'button';
            retryBtn.className = 'btn-inline-spec';
            retryBtn.textContent = '使用密码重试';
            retryBtn.style.cssText = 'margin-left:8px;padding:2px 8px;border-radius:4px;border:1px solid rgba(56,189,248,.65);background:rgba(56,189,248,.16);color:#bae6fd;cursor:pointer;font-size:12px;';
            retryBtn.addEventListener('click', () => {
              void this.joinRoom(code, joinRole);
            });
            stEl.appendChild(retryBtn);
          }
          return;
        }
        if (canSpectateFull) {
          const stEl = $('lbStatus');
          if (stEl) {
            const specBtn = document.createElement('button');
            specBtn.type = 'button';
            specBtn.className = 'btn-inline-spec';
            specBtn.textContent = '一键观战进入';
            specBtn.style.cssText = 'margin-left:8px;padding:2px 8px;border-radius:4px;border:1px solid rgba(255,204,102,.65);background:rgba(255,180,60,.16);color:#ffd27d;cursor:pointer;font-size:12px;';
            specBtn.addEventListener('click', () => {
              void this.joinRoom(code, 'spec', joinOpts);
            });
            stEl.appendChild(specBtn);
          }
        }
        return;
      }
      this.hostIn = !!(welcome && welcome.host);
      this.clearGracePeers();
      this.cancelReadyCountdown(false);
      this._clearMapVote(true);
      this.chatMessages = [];
      this.roomLocked = Boolean(welcome && welcome.locked);
      this.hasPassword = Boolean((welcome && welcome.hasPassword) || password);
      const verifiedName = (welcome && welcome.name) || name;
      this.conn = conn; this.role = joinRole; this.roomCode = code; this.name = verifiedName; this.hostGame = false;
      this.isRankedStandard = welcome && welcome.isRankedStandard === false ? false : true;
      const welcomeRulePatch = {
        sameLoadout: !!welcome?.sameLoadout,
        kitVersion: welcome?.kitVersion,
        ...(typeof welcome?.extendedKits === 'boolean' ? { extendedKits: welcome.extendedKits } : {}),
        ...(typeof welcome?.infiniteNades === 'boolean' ? { infiniteNades: welcome.infiniteNades } : {}),
        ...(welcome?.maxActiveNades != null ? { maxActiveNades: welcome.maxActiveNades } : {}),
        ...(welcome?.sniperDuel && typeof welcome.sniperDuel === 'object' ? { sniperDuel: welcome.sniperDuel } : {}),
      };
      if (welcome && typeof welcome.coopMode === 'boolean') welcomeRulePatch.coopMode = welcome.coopMode;
      if (welcome && typeof welcome.presetId === 'string') welcomeRulePatch.presetId = welcome.presetId;
      if (welcome && typeof welcome.allVsAi === 'boolean') welcomeRulePatch.allVsAi = welcome.allVsAi;
      if (welcome && welcome.ctSize != null) welcomeRulePatch.ctSize = welcome.ctSize;
      if (welcome && welcome.tSize != null) welcomeRulePatch.tSize = welcome.tSize;
      if (welcome && welcome.startMoney != null) welcomeRulePatch.startMoney = welcome.startMoney;
      if (welcome && welcome.roundsToWin != null) welcomeRulePatch.roundsToWin = welcome.roundsToWin;
      if (welcome && typeof welcome.halftimeSwap === 'boolean') welcomeRulePatch.halftimeSwap = welcome.halftimeSwap;
      if (welcome && typeof welcome.tacticalTimeout === 'boolean') welcomeRulePatch.tacticalTimeout = welcome.tacticalTimeout;
      if (welcome && typeof welcome.mode === 'string' && WIRE_TO_CLIENT_MODE[welcome.mode]) {
        welcomeRulePatch.mode = WIRE_TO_CLIENT_MODE[welcome.mode];
      }
      if (welcome && typeof welcome.mapId === 'string' && welcome.mapId) {
        welcomeRulePatch.map = welcome.mapId;
      }
      const joinMode = welcomeRulePatch.mode || this.opts.mode;
      const joinMap = welcomeRulePatch.map || this.opts.map;
      const joinWeatherLocked = isWeatherLockedForRoom(joinMode, joinMap, this.isRankedStandard);
      if (welcome && typeof welcome.weatherPreset === 'string') {
        welcomeRulePatch.weatherPreset = joinWeatherLocked ? 'default' : welcome.weatherPreset;
      } else if (joinWeatherLocked) {
        welcomeRulePatch.weatherPreset = 'default';
      }
      this.opts = normLobbyOpts(welcomeRulePatch, this.opts);
      this.coopCheckpoints = Array.isArray(welcome && welcome.coopCheckpoints) ? welcome.coopCheckpoints.slice() : [];
      this.pendingBrokenDestructibles = Array.isArray(welcome && welcome.brokenDestructibles)
        ? welcome.brokenDestructibles.filter((x) => typeof x === 'string' && x)
        : [];
      this.pendingBreakableStages = Array.isArray(welcome && welcome.breakableStages)
        ? welcome.breakableStages.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && x.id)
        : [];
      this.pendingZombieState = (welcome && welcome.zombieState && typeof welcome.zombieState === 'object')
        ? welcome.zombieState
        : null;
      this.players = [];
      this.spectators = [];
      this.stopPublicPoll();
      conn.onmsg = (from, m) => this.onMessage(from, m);
      conn.onclose = (reason) => this.lost(reason || '与云端房间的连接已断开');
      conn.ontransport = () => this.render();
      conn.onstatus = (s, err) => this.status(s, err);
      this.notifyParentRoom(code);
      if (joinRole === 'guest') {
        conn.send({
          t: 'info',
          knife: Settings.data.knife,
          skins: Settings.data.skins,
          charms: Settings.data.weaponCharms || {},
          wear: Settings.data.weaponWear || {},
          pickupEquipMode: Settings.data.pickupEquipMode || 'always_equip',
          dogtagStyle: (typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedDogtagStyle) ? window.AchievementsV9.getEquippedDogtagStyle() : (Settings.data.dogtagStyle || 'tactical_steel'),
          mvpMusicKit: (typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedMvpMusicKit) ? window.AchievementsV9.getEquippedMvpMusicKit() : (Settings.data.mvpMusicKit || 'default_sandstorm'),
        });
        this.status(
          welcome && welcome.rejoined
            ? `已重连回房间 ${code}，正在恢复对局状态…`
            : this.hostIn
              ? `已加入房间 ${code}，正在同步大厅并尝试 P2P 直连…`
              : `已加入房间 ${code}，等待房主上线…`,
        );
      } else {
        this.status(this.hostIn ? `已以观战模式进入房间 ${code}，正在同步实时战局…` : `已以观战模式进入房间 ${code}，等待房主上线…`);
      }
      this.render();
    } finally {
      this.busy = false;
    }
  },

  async copyRoomCode() {
    if (!this.roomCode) return;
    const ok = await copyText(this.roomCode);
    this.status(ok ? `已复制 6 位房间号：${this.roomCode}` : `房间号：${this.roomCode}`);
  },
  async copyInviteLink() {
    if (!this.roomCode) return;
    const link = `${location.origin}/arcade/arena?room=${this.roomCode}`;
    const ok = await copyText(link);
    this.status(ok ? `已复制邀请直链：${link}` : `邀请直链：${link}`);
  },

  disconnect(silent) {
    // 主动点击离开房间时清除 sessionStorage 8 秒重连令牌，确保下次进入全新开局
    const prevCode = this.roomCode;
    if (this.conn) {
      this.conn.clearReconnectToken();
    } else if (prevCode) {
      try { sessionStorage.removeItem('sandstorm_rc_' + prevCode); } catch (e) { /* ignore */ }
    }
    this.clearGracePeers();
    this.cancelReadyCountdown(false);
    this._clearMapVote(true);
    if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.disconnectAll === 'function') {
      VoiceChat.disconnectAll();
    }
    this.abortInFlightGame();
    if (this.conn) this.conn.close();
    this.conn = null; this.role = null; this.roomCode = null;
    this.players = []; this.spectators = [];
    this.chatMessages = []; this.roomLocked = false; this.hasPassword = false;
    this.pendingBrokenDestructibles = []; this.pendingBreakableStages = []; this.pendingZombieState = null;
    this.inGame = false; this.hostIn = false; this.hostGame = false; this.ctx = null; this.lastTeams = {}; this._matchGen = 0;
    if (!silent) this.notifyParentRoom(null);
    this.status('');
    this.render();
    if (!silent) {
      this.refreshPublicRooms();
      if ($('lobby') && !$('lobby').classList.contains('hidden')) this.startPublicPoll();
    } else {
      this.stopPublicPoll();
    }
  },
  lost(msg) {
    this.clearGracePeers();
    this.cancelReadyCountdown(false);
    this._clearMapVote(true);
    if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.disconnectAll === 'function') {
      VoiceChat.disconnectAll();
    }
    const wasGame = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
    this.conn = null; this.role = null; this.roomCode = null;
    this.players = []; this.spectators = [];
    this.chatMessages = []; this.roomLocked = false; this.hasPassword = false;
    this.pendingBrokenDestructibles = []; this.pendingBreakableStages = []; this.pendingZombieState = null;
    this.inGame = false; this.hostIn = false; this.hostGame = false; this.ctx = null; this.lastTeams = {}; this._matchGen = 0;
    this.notifyParentRoom(null);
    if (wasGame) { Engine.quitToMenu(true); this.open(); }
    this.status(msg, true); this.render();
    this.refreshPublicRooms();
    if ($('lobby') && !$('lobby').classList.contains('hidden')) this.startPublicPoll();
  },

  // ---------------- 房间治理 / 聊天 / 准备 / 自动平衡 / 切角色 / 重赛投票 / 快速匹配 ----------------
  _localTeam() {
    if (this.role === 'spec') return 'SPEC';
    if (this.inGame && typeof Engine !== 'undefined' && Engine.game && Engine.game.player && Engine.game.player.team) {
      return Engine.game.player.team;
    }
    const myPid = this.conn ? this.conn.id : 0;
    const me = this.players.find((p) => p && p.pid === myPid);
    return (me && (me.team === 'CT' || me.team === 'T')) ? me.team : '';
  },
  _syncChatScopeBtn() {
    const btn = $('lbChatScope');
    if (!btn) return;
    const isTeam = this.chatScope === 'team';
    btn.textContent = isTeam ? '[队内]' : '[全员]';
    btn.classList.toggle('team', isTeam);
    btn.classList.toggle('all', !isTeam);
  },
  sendChat(text, scope = 'all') {
    if (!this.conn) return false;
    const clean = String(text == null ? '' : text).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160);
    if (!clean) return false;
    const cleanScope = scope === 'team' ? 'team' : 'all';
    const team = this._localTeam();
    const payload = { t: 'chat', scope: cleanScope, team, text: clean };
    if (this.role === 'host') {
      this.conn.wsSendTo(0, payload);
    } else {
      this.conn.wsSend(payload);
    }
    return true;
  },
  _onChatMessage(m) {
    if (!m || typeof m !== 'object') return;
    const cleanText = String(m.text == null ? '' : m.text).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160);
    if (!cleanText) return;
    const fromPid = Number(m.from) || 0;
    const myPid = this.conn ? this.conn.id : 0;
    const scope = m.scope === 'team' ? 'team' : 'all';
    const role = m.role === 'spec' ? 'spec' : (m.role === 'host' ? 'host' : 'guest');
    const team = (m.team === 'CT' || m.team === 'T' || m.team === 'SPEC') ? m.team : (role === 'spec' ? 'SPEC' : '');
    if (scope === 'team' && fromPid !== myPid) {
      if (this.role === 'spec') {
        if (role !== 'spec' && team !== 'SPEC') return;
      } else {
        const myTeam = this._localTeam();
        if (role === 'spec' || team === 'SPEC') return;
        if (team && myTeam && team !== myTeam) return;
      }
    }
    const entry = {
      from: fromPid,
      name: String(m.name || '玩家').slice(0, 24),
      role,
      scope,
      team,
      text: cleanText,
      ts: Number(m.ts) || Date.now(),
    };
    this.chatMessages.push(entry);
    while (this.chatMessages.length > 80) this.chatMessages.shift();
    this.renderLobbyChat();
    if (this.inGame && typeof HUD !== 'undefined' && typeof HUD.addChat === 'function') {
      HUD.addChat(entry);
    }
  },
  renderLobbyChat() {
    const listEl = $('lbChatList');
    if (!listEl) return;
    listEl.textContent = '';
    if (!this.chatMessages.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-msg';
      empty.style.opacity = '0.6';
      empty.textContent = '房间聊天已就绪，输入消息与队友交流…';
      listEl.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const msg of this.chatMessages) {
      const row = document.createElement('div');
      row.className = 'chat-msg' + (msg.scope === 'team' ? ' is-team' : '') + (msg.role === 'spec' || msg.team === 'SPEC' ? ' is-spec' : '');
      const tag = document.createElement('span');
      tag.className = 'chat-tag';
      tag.textContent = msg.role === 'spec' || msg.team === 'SPEC'
        ? '[观战]'
        : (msg.scope === 'team' ? '[队内]' : '[全员]');
      const nameSpan = document.createElement('span');
      nameSpan.className = 'chat-name' + (msg.team === 'CT' ? ' cCT' : msg.team === 'T' ? ' cT' : '');
      nameSpan.textContent = msg.name + ': ';
      const textSpan = document.createElement('span');
      textSpan.className = 'chat-text';
      textSpan.textContent = msg.text;
      row.appendChild(tag);
      row.appendChild(nameSpan);
      row.appendChild(textSpan);
      frag.appendChild(row);
    }
    listEl.appendChild(frag);
    listEl.scrollTop = listEl.scrollHeight;
  },
  kickPlayer(pid) {
    const targetPid = Number(pid);
    if (this.role !== 'host' || !this.conn || !targetPid || targetPid === this.conn.id) return false;
    this.conn.wsSendTo(0, { t: 'kick', targetPid });
    if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.dropPeer === 'function') {
      VoiceChat.dropPeer(targetPid);
    }
    this.status('已向服务端发出移出该玩家的指令');
    return true;
  },
  transferHost(pid) {
    const targetPid = Number(pid);
    if (this.role !== 'host' || !this.conn || !targetPid || targetPid === this.conn.id) return false;
    const target = this.players.find((p) => p && p.pid === targetPid && !p.disconnected);
    if (!target) {
      this.status('只能将房主移交给当前在线的参战玩家', true);
      return false;
    }
    this.conn.wsSendTo(0, { t: 'transfer_host', targetPid });
    this.status(`正在将房主权限移交给 ${target.name}…`);
    return true;
  },
  _onDemoted(m) {
    this.cancelReadyCountdown(false);
    this._clearMapVote(true);
    this.clearGracePeers();
    const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
    if (wasActive && typeof Engine !== 'undefined') {
      Engine.quitToMenu(true);
    }
    this.inGame = false;
    this.ctx = null;
    this.role = 'guest';
    this.hostIn = true;
    this.hostGame = false;
    if (this.conn) {
      this.conn.resetPeers();
      this.conn.role = 'guest';
      this.conn.archiveToken = '';
      this.conn.hostPid = Number(m && m.hostId) || 0;
      this.conn.isPeerActive = null;
      if (m && typeof m.reconnectToken === 'string' && m.reconnectToken) {
        this.conn.setReconnectToken(m.reconnectToken);
      }
      if (m && typeof m.turnToken === 'string' && m.turnToken) {
        this.conn.turnToken = m.turnToken;
        if (this.roomCode) fetchIceServers(this.roomCode, m.turnToken);
      }
      this.conn.wsSend({
        t: 'info',
        knife: Settings.data.knife,
        skins: Settings.data.skins,
        charms: Settings.data.weaponCharms || {},
        wear: Settings.data.weaponWear || {},
        pickupEquipMode: Settings.data.pickupEquipMode || 'always_equip',
      });
    }
    if (wasActive) {
      if ($('menu')) $('menu').classList.add('hidden');
      if ($('lobby')) $('lobby').classList.remove('hidden');
    }
    this.status(m && m.hostName ? `房主权限已移交给 ${m.hostName}，正在同步大厅…` : '已移交房主权限，正在同步大厅…');
    this.render();
  },
  setRoomLocked(locked) {
    if (this.role !== 'host' || !this.conn) return false;
    this.roomLocked = !!locked;
    this.conn.wsSendTo(0, { t: 'room_lock', locked: this.roomLocked });
    this.broadcast();
    this.render();
    return true;
  },
  toggleReady() {
    if (!this.conn || this.role === 'spec' || this.inGame) return false;
    const myPid = this.conn.id;
    if (this.role === 'host') {
      const me = this.players.find((p) => p && p.pid === myPid) || this.players[0];
      if (!me) return false;
      me.ready = !me.ready;
      this._evaluateReadyCountdown();
      this.broadcast();
      this.render();
      Sound.play('ui_click');
      return true;
    }
    const me = this.players.find((p) => p && p.pid === myPid);
    const nextReady = !(me && me.ready);
    if (me) me.ready = nextReady;
    this.conn.send({ t: 'ready', ready: nextReady });
    this.render();
    Sound.play('ui_click');
    return true;
  },
  _renderCountdown() {
    const el = $('lbCountdown');
    if (!el) return;
    if (this.readyCountdown > 0 && !this.inGame && this.conn) {
      el.textContent = `全员就绪 · ${this.readyCountdown}s 后自动开局`;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
    }
  },
  cancelReadyCountdown(broadcast) {
    if (this._readyTimer) {
      clearInterval(this._readyTimer);
      this._readyTimer = null;
    }
    const wasRunning = this.readyCountdown > 0;
    this.readyCountdown = 0;
    this._renderCountdown();
    if (broadcast && wasRunning && this.role === 'host' && this.conn) {
      this.conn.sendTo('*', { t: 'ready_countdown', sec: 0 }, true);
    }
  },
  _evaluateReadyCountdown() {
    if (this.role !== 'host' || this.inGame || !this.conn) {
      this.cancelReadyCountdown(false);
      return;
    }
    const active = this.players.filter((p) => p && !p.disconnected);
    const allReady = active.length >= 2 && active.every((p) => !!p.ready);
    if (!allReady) {
      this.cancelReadyCountdown(true);
      return;
    }
    if (this._readyTimer) return;
    this.readyCountdown = 3;
    this._renderCountdown();
    this.conn.sendTo('*', { t: 'ready_countdown', sec: 3 }, true);
    this._readyTimer = setInterval(() => {
      if (this.role !== 'host' || this.inGame || !this.conn) {
        this.cancelReadyCountdown(false);
        return;
      }
      const curActive = this.players.filter((p) => p && !p.disconnected);
      if (curActive.length < 2 || !curActive.every((p) => !!p.ready)) {
        this.cancelReadyCountdown(true);
        return;
      }
      this.readyCountdown -= 1;
      if (this.readyCountdown <= 0) {
        this.cancelReadyCountdown(false);
        this.hostStart();
      } else {
        this._renderCountdown();
        this.conn.sendTo('*', { t: 'ready_countdown', sec: this.readyCountdown }, true);
      }
    }, 1000);
  },
  autoBalanceTeams() {
    if (this.role !== 'host' || this.inGame || !this.players.length) return false;
    const rankOrder = ['private', 'corporal', 'sergeant', 'lieutenant', 'captain', 'major', 'colonel', 'general', 'marshal'];
    const rankWeight = (p) => {
      const idx = rankOrder.indexOf(String((p && p.rankId) || 'private'));
      return idx >= 0 ? idx + 1 : 1;
    };
    const sorted = this.players.slice().sort((a, b) => (rankWeight(b) - rankWeight(a)) || ((Number(a.pid) || 0) - (Number(b.pid) || 0)));
    let ctCnt = 0, tCnt = 0, ctW = 0, tW = 0;
    for (const p of sorted) {
      const w = rankWeight(p);
      if (ctCnt < tCnt || (ctCnt === tCnt && ctW <= tW)) {
        p.team = 'CT'; ctCnt++; ctW += w;
      } else {
        p.team = 'T'; tCnt++; tW += w;
      }
    }
    this.rememberTeams();
    this.broadcast();
    this.render();
    if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.refreshAudioRouting === 'function') {
      VoiceChat.refreshAudioRouting();
    }
    this.status('已按人数与军衔自动平衡 CT / T 阵营');
    Sound.play('ui_click');
    return true;
  },
  switchRole(targetRole) {
    if (!this.conn) return false;
    if (this.role === 'host') {
      this.status('房主请先移交房主权限后再切换为观战', true);
      return false;
    }
    const nextRole = (targetRole === 'guest' || targetRole === 'spec')
      ? targetRole
      : (this.role === 'spec' ? 'guest' : 'spec');
    this.conn.wsSend({ t: 'switch_role', role: nextRole });
    Sound.play('ui_click');
    return true;
  },
  _onRoleSwitched(m) {
    const nextRole = (m && m.role === 'spec') ? 'spec' : 'guest';
    this.role = nextRole;
    if (this.conn) {
      this.conn.role = nextRole;
      if (m && m.id != null) this.conn.id = m.id;
      this.conn.resetPeers();
      if (nextRole === 'spec') {
        this.conn.clearReconnectToken();
        if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.disconnectAll === 'function') {
          VoiceChat.disconnectAll();
        }
      } else {
        if (m && typeof m.reconnectToken === 'string' && m.reconnectToken) {
          this.conn.setReconnectToken(m.reconnectToken);
        }
        if (m && typeof m.turnToken === 'string' && m.turnToken) {
          this.conn.turnToken = m.turnToken;
          if (this.roomCode) fetchIceServers(this.roomCode, m.turnToken);
        }
        this.conn.wsSend({
          t: 'info',
          knife: Settings.data.knife,
          skins: Settings.data.skins,
          charms: Settings.data.weaponCharms || {},
          wear: Settings.data.weaponWear || {},
          pickupEquipMode: Settings.data.pickupEquipMode || 'always_equip',
        });
      }
    }
    if (this.inGame && typeof Engine !== 'undefined') {
      Engine.quitToMenu(true);
      this.inGame = false;
      this.ctx = null;
      this.open();
    }
    this.status(nextRole === 'spec' ? '已切换至观战席（不中断房间连接）' : '已切换至参战席位，正在同步大厅…');
    this.render();
  },
  _mapVoteHudPayload() {
    if (!this.mapVote) return null;
    return {
      candidates: this.mapVote.candidates.slice(0, 3),
      counts: Object.assign({}, this.mapVote.counts),
      winner: this.mapVote.winner || '',
      endsAt: this.mapVote.endsAt || 0,
      myVote: this.mapVote.myVote || '',
    };
  },
  _leadingMapVote() {
    if (!this.mapVote || !Array.isArray(this.mapVote.candidates) || !this.mapVote.candidates.length) return '';
    let bestId = this.mapVote.candidates[0];
    let bestCnt = -1;
    for (const cid of this.mapVote.candidates) {
      const cnt = Number(this.mapVote.counts && this.mapVote.counts[cid]) || 0;
      if (cnt > bestCnt) {
        bestCnt = cnt;
        bestId = cid;
      }
    }
    return bestId;
  },
  _clearMapVote(notifyHud) {
    if (this._mapVoteTimer) {
      clearTimeout(this._mapVoteTimer);
      this._mapVoteTimer = null;
    }
    this.mapVote = null;
    this._voteMatchRef = null;
    if (notifyHud && typeof HUD !== 'undefined' && typeof HUD.updateMapVote === 'function') {
      HUD.updateMapVote(null);
    }
  },
  startMapVote() {
    if (this.role !== 'host' || !this.conn) return null;
    const curGameRef = (typeof Engine !== 'undefined' && Engine.game) ? Engine.game : null;
    if (this.mapVote && (!this.mapVote.finalized || (curGameRef && this._voteMatchRef === curGameRef))) {
      return this.mapVote;
    }
    if (this._mapVoteTimer) {
      clearTimeout(this._mapVoteTimer);
      this._mapVoteTimer = null;
    }
    const allMaps = (typeof MapGen !== 'undefined' && Array.isArray(MapGen.MAPS) && MapGen.MAPS.length)
      ? MapGen.MAPS.map((mp) => mp.id).filter(Boolean)
      : ['dust', 'frost', 'harbor', 'mars', 'ship', 'skyline', 'biolab', 'citadel'];
    const isParkour = this.opts && this.opts.mode === 'parkour';
    let pool = isParkour
      ? allMaps.filter((id) => id === 'orbital' || id === 'iwanna')
      : allMaps.filter((id) => id !== 'orbital' && id !== 'iwanna');
    if (pool.length < 3) pool = allMaps.slice();
    const curMap = this.opts && this.opts.map;
    const withoutCur = pool.length > 3 && curMap ? pool.filter((id) => id !== curMap) : pool.slice();
    // Fisher-Yates 洗牌选取 3 张不重复候选图
    for (let i = withoutCur.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = withoutCur[i]; withoutCur[i] = withoutCur[j]; withoutCur[j] = tmp;
    }
    const candidates = withoutCur.slice(0, 3);
    if (candidates.length < 3) {
      for (const id of allMaps) {
        if (candidates.length >= 3) break;
        if (!candidates.includes(id)) candidates.push(id);
      }
    }
    const counts = {};
    for (const cid of candidates) counts[cid] = 0;
    const endsAt = Date.now() + 15000;
    this.mapVote = {
      candidates,
      votes: new Map(),
      counts,
      endsAt,
      winner: '',
      myVote: '',
      active: true,
      finalized: false,
    };
    this._voteMatchRef = curGameRef;
    this.conn.sendTo('*', { t: 'map_vote_start', candidates, endsAt }, true);
    if (typeof HUD !== 'undefined' && typeof HUD.updateMapVote === 'function') {
      HUD.updateMapVote(this._mapVoteHudPayload());
    }
    this._mapVoteTimer = setTimeout(() => {
      this._mapVoteTimer = null;
      this._tallyMapVote(true);
    }, 15000);
    return this.mapVote;
  },
  castMapVote(mapId) {
    if (!this.conn || !this.mapVote || this.mapVote.finalized || this.role === 'spec') return false;
    if (typeof mapId !== 'string' || !this.mapVote.candidates.includes(mapId)) return false;
    this.mapVote.myVote = mapId;
    if (this.role === 'host') {
      this.mapVote.votes.set(this.conn.id, mapId);
      this._tallyMapVote(false);
    } else {
      this.conn.send({ t: 'map_vote', mapId });
      if (typeof HUD !== 'undefined' && typeof HUD.updateMapVote === 'function') {
        HUD.updateMapVote(this._mapVoteHudPayload());
      }
    }
    return true;
  },
  _tallyMapVote(isFinal) {
    if (this.role !== 'host' || !this.mapVote) return;
    const counts = {};
    for (const cid of this.mapVote.candidates) counts[cid] = 0;
    for (const voted of this.mapVote.votes.values()) {
      if (counts[voted] != null) counts[voted] += 1;
    }
    this.mapVote.counts = counts;
    let winner = '';
    if (isFinal) {
      this.mapVote.active = false;
      this.mapVote.finalized = true;
      winner = this._leadingMapVote();
      this.mapVote.winner = winner;
      if (winner) {
        this.opts.map = winner;
        this.opts = normLobbyOpts(this.opts);
      }
    }
    if (this.conn) {
      this.conn.sendTo('*', {
        t: 'map_vote_state',
        counts,
        winner,
        endsAt: this.mapVote.endsAt,
      }, true);
    }
    if (typeof HUD !== 'undefined' && typeof HUD.updateMapVote === 'function') {
      HUD.updateMapVote(this._mapVoteHudPayload());
    }
  },
  hostRematch(overrideMapId) {
    if (this.role !== 'host' || !this.conn) return false;
    const votedMap = this.mapVote ? (this.mapVote.winner || this._leadingMapVote()) : '';
    const nextMap = (typeof overrideMapId === 'string' && overrideMapId) ? overrideMapId : (votedMap || this.opts.map);
    if (nextMap) this.opts.map = nextMap;
    this.opts = normLobbyOpts(this.opts);
    this._clearMapVote(true);
    this.cancelReadyCountdown(false);
    for (const p of this.players) {
      if (p) p.ready = false;
    }
    const nextGen = (this._matchGen || 0) + 1;
    this._matchGen = nextGen;
    this.conn.sendTo('*', { t: 'rematch', mg: nextGen, map: this.opts.map, opts: this.opts }, true);
    if (typeof Engine !== 'undefined' && (this.inGame || Engine._starting || Engine.game)) {
      Engine.quitToMenu(true);
    }
    this.inGame = false;
    this.ctx = null;
    this.hostStart({ rematch: true, matchGen: nextGen });
    return true;
  },
  async quickPlay() {
    if (this.busy) {
      this.status('正在连接房间，请稍候…');
      return null;
    }
    await this._ensureAuthReady();
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('快速匹配需先登录账号', () => { void this.quickPlay(); });
      return null;
    }
    this.status('正在为你匹配最佳公开活跃房间…');
    let picked = null;
    try {
      const res = await fetch('/api/arena/rooms/quick-join', { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.room && data.room.code) picked = data.room;
      }
    } catch (_) { /* fallback to publicRooms */ }
    if (!picked) {
      let pool = Array.isArray(this.publicRooms) ? this.publicRooms.slice() : [];
      if (!pool.length) {
        try {
          const r = await fetch('/api/arena/rooms', { cache: 'no-store' });
          if (r.ok) {
            const d = await r.json().catch(() => null);
            if (d && Array.isArray(d.rooms)) pool = d.rooms;
          }
        } catch (_) { /* ignore */ }
      }
      const open = pool.filter((r) => r && r.code && !r.hasPassword && !r.locked && Number(r.humanCount) < Number(r.maxHumans));
      open.sort((a, b) => {
        const aLobby = a.phase === 'lobby' ? 1 : 0;
        const bLobby = b.phase === 'lobby' ? 1 : 0;
        if (bLobby !== aLobby) return bLobby - aLobby;
        return (Number(b.humanCount) || 0) - (Number(a.humanCount) || 0);
      });
      picked = open[0] || null;
    }
    if (picked && picked.code) {
      await this.openWithRoom(picked.code, 'guest');
      return picked;
    }
    this._openAfterAuth();
    this.status('当前暂无可直接加入的公开房间，可直接点击「创建云端房间」开黑');
    return null;
  },
  async refreshFriendsActive() {
    if (typeof SandstormAccount === 'undefined' || !SandstormAccount.isAuthenticated()) {
      this.friendsActive = [];
      this.renderFriendsActive();
      return [];
    }
    try {
      const res = await fetch('/api/arena/friends-active', { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json().catch(() => ({}));
      this.friendsActive = Array.isArray(data && data.friends) ? data.friends : [];
    } catch (_) {
      this.friendsActive = [];
    }
    this.renderFriendsActive();
    return this.friendsActive;
  },
  renderFriendsActive() {
    const boxes = [$('lbFriendsActive'), $('cloudFriendsActive')].filter(Boolean);
    if (!boxes.length) return;
    const rows = Array.isArray(this.friendsActive) ? this.friendsActive : [];
    const mapNames = {
      dust: '炽沙小镇', frost: '极地科研站', harbor: '黄昏货运港', mars: '赤岩前哨',
      ship: '运输船', skyline: '霓虹天际塔', biolab: '深渊生化所', orbital: '星环身法圣殿',
      citadel: '黑曜角斗场', iwanna: '异星坑爹塔',
    };
    const html = rows.length
      ? '<span class="fa-lbl">好友正在玩</span>' + rows.slice(0, 6).map((f) => {
        const code = esc(f.roomCode || f.code || '');
        const name = esc(f.displayName || f.username || f.name || '好友');
        const mapLbl = esc(mapNames[f.mapId] || f.mapId || '炽沙小镇');
        const full = Number(f.humanCount) >= Number(f.maxHumans) || !!f.locked;
        const lockTag = f.hasPassword ? ' 🔒' : '';
        const btns = full
          ? `<button type="button" class="mini" data-friend-spec="${code}">观战</button>`
          : `<button type="button" class="mini primary" data-friend-join="${code}">加入</button><button type="button" class="mini" data-friend-spec="${code}">观战</button>`;
        return `<div class="fa-chip"><strong class="fa-name">${name}${lockTag}</strong><span class="fa-meta">${mapLbl} · ${Number(f.humanCount) || 0}/${Number(f.maxHumans) || 10}</span>${btns}</div>`;
      }).join('')
      : '';
    for (const box of boxes) {
      if (!rows.length) {
        box.classList.add('hidden');
        box.textContent = '';
      } else {
        box.classList.remove('hidden');
        box.innerHTML = html;
      }
    }
  },
  async probeRegionLatency() {
    const samples = [];
    let colo = '';
    // 先做 1 次冷连接预热（剔除 TLS / CloudFront 首包建连开销），再测 2 次取最小基线 RTT
    try {
      const warm = await fetch('/api/arena/ping', { cache: 'no-store' });
      if (warm.ok) {
        const wData = await warm.json().catch(() => null);
        if (wData && typeof wData.colo === 'string' && wData.colo) colo = wData.colo;
      }
    } catch (_) { /* ignore */ }
    for (let i = 0; i < 2; i++) {
      const t0 = performance.now();
      try {
        const res = await fetch('/api/arena/ping', { cache: 'no-store' });
        if (res.ok) {
          const dt = Math.max(1, Math.round(performance.now() - t0));
          samples.push(dt);
          const data = await res.json().catch(() => null);
          if (data && typeof data.colo === 'string' && data.colo) colo = data.colo;
        }
      } catch (_) { /* ignore */ }
    }
    if (!samples.length) return { rttMs: null, colo: '' };
    const minMs = Math.min(...samples);
    this.regionPingMs = minMs;
    this.regionColo = colo;
    const text = colo ? `接入 ${minMs}ms · ${colo}` : `接入 ${minMs}ms`;
    for (const id of ['lbRegionPing', 'cloudRegionPing']) {
      const el = $(id);
      if (el) el.textContent = text;
    }
    return { rttMs: minMs, colo };
  },
  retryP2P() {
    if (!this.conn || !this.conn.ok || this.role === 'spec') return 0;
    const now = Date.now();
    if (this._lastP2pRetryAt && now - this._lastP2pRetryAt < 4000) {
      this.status('正在尝试 P2P 直连打洞，请稍候…');
      return 0;
    }
    this._lastP2pRetryAt = now;
    if (this.role === 'host') {
      const wsPids = this.players
        .filter((p) => p && !p.host && !p.disconnected && p.pid && !this.conn.isPeerP2P(p.pid))
        .map((p) => p.pid);
      if (!wsPids.length) {
        this.status('当前所有在线成员已处于 P2P/TURN 直连状态');
        return 0;
      }
      const n = this.conn.retryAllWsPeers(wsPids);
      this.status(`正在为 ${n} 名中继玩家重新尝试 P2P 直连…`);
      return n;
    }
    if (this.conn.transport !== 'ws') {
      this.status('当前已处于 P2P/TURN 直连通道');
      return 0;
    }
    const n = this.conn.retryAllWsPeers();
    this.status('已向房主发起 P2P 直连重试…');
    return n;
  },

  onMessage(from, m) {
    if (from === 0 && m && typeof m === 'object') {
      if (m.t === 'chat') {
        this._onChatMessage(m);
        return;
      }
      if (m.t === 'room_lock') {
        this.roomLocked = !!m.locked;
        this.status(this.roomLocked ? '房主已锁定房间（禁止新玩家加入）' : '房主已解锁房间');
        this.render();
        return;
      }
      if (m.t === 'demoted') {
        this._onDemoted(m);
        return;
      }
      if (m.t === 'role_switched') {
        this._onRoleSwitched(m);
        return;
      }
    }
    if (from === 0 && m.t === '_reconnected') {
      const w = m.welcome && typeof m.welcome === 'object' ? m.welcome : null;
      if (w && typeof w.isRankedStandard === 'boolean') {
        this.isRankedStandard = w.isRankedStandard;
      }
      if (w) {
        const recPatch = {};
        if (typeof w.mode === 'string' && WIRE_TO_CLIENT_MODE[w.mode]) recPatch.mode = WIRE_TO_CLIENT_MODE[w.mode];
        if (typeof w.mapId === 'string' && w.mapId) recPatch.map = w.mapId;
        const recMode = recPatch.mode || this.opts.mode;
        const recMap = recPatch.map || this.opts.map;
        const recWeatherLocked = isWeatherLockedForRoom(recMode, recMap, this.isRankedStandard);
        if (typeof w.weatherPreset === 'string') {
          recPatch.weatherPreset = recWeatherLocked ? 'default' : w.weatherPreset;
        } else if (recWeatherLocked) {
          recPatch.weatherPreset = 'default';
        }
        if (Object.keys(recPatch).length) this.opts = normLobbyOpts(recPatch, this.opts);
      }
      if (w && Array.isArray(w.brokenDestructibles)) {
        this.pendingBrokenDestructibles = w.brokenDestructibles.filter((x) => typeof x === 'string' && x);
      }
      if (w && Array.isArray(w.breakableStages)) {
        this.pendingBreakableStages = w.breakableStages.filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && x.id);
      }
      if (w && w.zombieState && typeof w.zombieState === 'object') {
        this.pendingZombieState = w.zombieState;
      }
      if (this.role === 'guest' && this.conn) {
        // 先销毁过期半开 WebRTC 通道，强制经 WS 发送 sync/info 避免黑洞丢包
        this.conn.resetPeers();
        const rejoined = !!(w && w.rejoined);
        const infoMsg = { t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {}, pickupEquipMode: Settings.data.pickupEquipMode || 'always_equip' };
        if (this.inGame) {
          if (rejoined) {
            // 宽限期内无感重连成功：保持对局并经 WS 立即请求权威快照 + 同步外观
            this.conn.wsSend({ t: 'sync' });
            this.conn.wsSend(infoMsg);
            if (typeof Engine !== 'undefined' && Engine.game) {
              this._applyWelcomeWorldState(Engine.game, this.ctx);
            }
          } else {
            // 无法恢复旧会话：先安全销毁 Game 循环，再重置大厅状态，彻底杜绝僵尸对局
            Engine.quitToMenu(true);
            this.inGame = false;
            this.ctx = null;
            this.open();
            this.conn.wsSend(infoMsg);
            this.status('重连窗口已过期，已回到房间候场', true);
          }
        } else {
          this.conn.wsSend(infoMsg);
        }
      } else if (this.role === 'spec' && this.conn) {
        this.conn.resetPeers();
        if (this.inGame) {
          this.conn.wsSend({ t: 'sync' });
          if (typeof Engine !== 'undefined' && Engine.game) {
            this._applyWelcomeWorldState(Engine.game, this.ctx);
          }
        }
      } else if (this.role === 'host' && this.conn) {
        // 房主重连恢复后同步更新自身 pid，防止 teams[myPid]/badgeOf/roster 错位
        if (this.players[0] && this.conn.id) {
          const oldPid = this.players[0].pid;
          this.players[0].pid = this.conn.id;
          if (oldPid && oldPid !== this.conn.id && this.lastTeams[oldPid]) {
            this.lastTeams[this.conn.id] = this.lastTeams[oldPid];
          }
          this.rememberTeams();
        }
        if (this.inGame && this.ctx) {
          this.ctx.rosterDirty = true;
          this.ctx.forceStateSync();
        }
        this.conn._syncP2pSet(true);
        this.broadcast();
        this.render();
      }
      return;
    }
    if (this.role === 'host') return this.hostMsg(from, m);
    return this.guestMsg(from, m);
  },

  _applyWelcomeWorldState(g, ctx) {
    if (!g) return;
    if (Array.isArray(this.pendingBreakableStages) && this.pendingBreakableStages.length) {
      g.world?.mergeBreakableStages?.(this.pendingBreakableStages, undefined, false);
      this.pendingBreakableStages = [];
    }
    if (Array.isArray(this.pendingBrokenDestructibles) && this.pendingBrokenDestructibles.length) {
      g.world?.mergeBrokenBreakables?.(this.pendingBrokenDestructibles);
      this.pendingBrokenDestructibles = [];
    }
    const zs = this.pendingZombieState;
    if (zs && typeof zs === 'object') {
      if (ctx) ctx._welcomeZombieState = zs;
      const sd = zs.supplyDrop;
      if (sd && sd.active && Number.isFinite(Number(sd.x)) && Number.isFinite(Number(sd.y)) && Number.isFinite(Number(sd.z))) {
        if (!g._clientSupply) {
          const pos = new THREE.Vector3(Number(sd.x), Number(sd.y), Number(sd.z));
          const mesh = (typeof FunModes !== 'undefined' && FunModes.createSupplyMesh) ? FunModes.createSupplyMesh(pos) : null;
          if (mesh && g.scene) g.scene.add(mesh);
          g._clientSupply = { active: true, pos, mesh, pulseT: 0 };
        }
      }
      this.pendingZombieState = null;
    }
  },

  // ---------------- 房主 ----------------
  hostMsg(from, m) {
    if (from === 0) {
      if (m.t === 'join') {
        this.cancelGracePeer(m.id);
        let p = this.players.find((x) => x.pid === m.id);
        if (p) {
          p.disconnected = false;
          if (m.name) p.name = m.name;
          if (m.userId) p.userId = m.userId;
          if (m.rankId) p.rankId = m.rankId;
          if (m.verified || m.userId) p.verified = true;
        } else {
          const cnt = (t) => this.players.filter((x) => x.team === t).length;
          const team = this.lastTeams[m.id] || (cnt('T') < cnt('CT') ? 'T' : 'CT');
          p = {
            pid: m.id,
            name: m.name,
            team,
            knife: 'butterfly',
            ready: false,
            disconnected: false,
            userId: m.userId || '',
            rankId: m.rankId || 'private',
            verified: Boolean(m.verified || m.userId),
          };
          this.players.push(p);
        }
        Sound.play('ui_click');
        if (this.conn) this.conn.connectPeer(m.id);
        if (this.inGame && Engine.game && this.ctx) {
          const ra = Engine.game.actors.find((x) => x.remote && x.pid === m.id);
          if (ra) {
            if (typeof Engine.game.setRemoteDisconnected === 'function') Engine.game.setRemoteDisconnected(m.id, false);
            else ra.disconnected = false;
            ra._lastInSq = null;
            this.ctx.sendSyncTo(m.id, true);
          } else {
            this.addToGame(p);
          }
        }
        this._evaluateReadyCountdown();
        this.rememberTeams();
        this.broadcast(); this.render();
        if (typeof VoiceChat !== 'undefined' && VoiceChat.enabled) VoiceChat.syncPeers();
      } else if (m.t === 'leave') {
        if (this.conn) this.conn.dropPeer(m.id);
        if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.dropPeer === 'function') VoiceChat.dropPeer(m.id);
        const player = this.players.find((x) => x.pid === m.id);
        if (!player) {
          this.broadcast(); this.render();
          return;
        }
        if (m.kicked) {
          this.cancelGracePeer(m.id);
          this.players = this.players.filter((x) => x.pid !== m.id);
          if (this.inGame && Engine.game) {
            Engine.game.removeRemote(m.id);
            if (this.ctx) {
              this.ctx.rosterDirty = true;
              this.ctx.forceStateSync();
            }
            if (typeof HUD !== 'undefined' && HUD.center) HUD.center('玩家已被移出房间', '', 2);
          }
          this._evaluateReadyCountdown();
          this.broadcast(); this.render();
          return;
        }
        // 8.5 秒断线宽限窗口：冻结角色并保留 K/D/经济/装备，等待 DO 触发 rejoin
        this.cancelGracePeer(m.id);
        player.disconnected = true;
        player.ready = false;
        this._evaluateReadyCountdown();
        if (this.inGame && Engine.game) {
          if (typeof Engine.game.setRemoteDisconnected === 'function') {
            Engine.game.setRemoteDisconnected(m.id, true);
          } else {
            const ra = Engine.game.actors.find((x) => x.remote && x.pid === m.id);
            if (ra) { ra.disconnected = true; ra.vel.set(0, 0, 0); }
          }
        }
        const timer = setTimeout(() => {
          this.gracePeers.delete(m.id);
          if (this.role !== 'host') return;
          this.players = this.players.filter((x) => x.pid !== m.id);
          if (this.inGame && Engine.game) {
            Engine.game.removeRemote(m.id);
            if (this.ctx) {
              this.ctx.rosterDirty = true;
              this.ctx.forceStateSync();
            }
            HUD.center('有玩家离开了对局', '', 2);
          }
          this._evaluateReadyCountdown();
          this.broadcast(); this.render();
        }, NET_RECONNECT_GRACE_MS);
        this.gracePeers.set(m.id, { player, timer });
        this.broadcast(); this.render();
      } else if (m.t === 'rejoin') {
        const entry = this.cancelGracePeer(m.id);
        let player = this.players.find((x) => x.pid === m.id);
        if (!player) {
          if (entry && entry.player) {
            player = entry.player;
          } else {
            const cnt = (t) => this.players.filter((x) => x.team === t).length;
            const team = this.lastTeams[m.id] || (cnt('T') < cnt('CT') ? 'T' : 'CT');
            player = { pid: m.id, name: m.name || '玩家', team, knife: 'butterfly', ready: false };
          }
          this.players.push(player);
        }
        player.disconnected = false;
        if (m.name) player.name = m.name;
        if (m.userId) player.userId = m.userId;
        if (m.rankId) player.rankId = m.rankId;
        if (m.verified || m.userId) player.verified = true;
        if (this.conn) this.conn.connectPeer(m.id);
        if (this.inGame && Engine.game && this.ctx) {
          const ra = Engine.game.actors.find((x) => x.remote && x.pid === m.id);
          if (ra) {
            if (typeof Engine.game.setRemoteDisconnected === 'function') {
              Engine.game.setRemoteDisconnected(m.id, false);
            } else {
              ra.disconnected = false;
            }
            ra._lastInSq = null;
          } else {
            Engine.game.addRemote({
              pid: player.pid,
              name: player.name,
              team: player.team,
              knife: player.knife,
              skins: player.skins,
              charms: player.charms,
              wear: player.wear,
              pickupEquipMode: player.pickupEquipMode || 'always_equip',
              userId: player.userId || '',
              rankId: player.rankId || '',
              verified: !!player.verified,
            });
          }
          const teams = {};
          for (const pl of this.players) teams[pl.pid] = pl.team;
          if (this.conn) {
            this.conn.sendTo(m.id, { t: 'start', opts: this.opts, team: player.team, teams }, true);
          }
          this.ctx.sendSyncTo(m.id, true);
          this.ctx.rosterDirty = true;
          this.ctx.forceStateSync();
        }
        this.rememberTeams();
        this.broadcast(); this.render();
        if (typeof VoiceChat !== 'undefined' && VoiceChat.enabled) VoiceChat.syncPeers();
      } else if (m.t === 'spec_join') {
        // 若由参战席切为观战，立即清理其参战席与宽限期，不留幽灵条目
        this.cancelGracePeer(m.id);
        if (this.players.some((x) => x.pid === m.id)) {
          this.players = this.players.filter((x) => x.pid !== m.id);
          if (this.inGame && Engine.game) {
            Engine.game.removeRemote(m.id);
            if (this.ctx) {
              this.ctx.rosterDirty = true;
              this.ctx.forceStateSync();
            }
          }
          this._evaluateReadyCountdown();
        }
        if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.dropPeer === 'function') VoiceChat.dropPeer(m.id);
        if (!this.spectators.some((s) => s.pid === m.id)) {
          this.spectators.push({
            pid: m.id,
            name: m.name || '观战者',
            userId: m.userId || '',
            rankId: m.rankId || '',
            verified: Boolean(m.verified || m.userId),
          });
        }
        if (this.inGame && Engine.game && this.ctx && this.conn) {
          const teams = {};
          for (const pl of this.players) teams[pl.pid] = pl.team;
          this.conn.sendTo(m.id, { t: 'start', ...(this._matchGen ? { mg: this._matchGen } : {}), opts: this.opts, teams, spec: true }, true);
          this.ctx.sendSyncTo(m.id, true);
        }
        this.broadcast(); this.render();
      } else if (m.t === 'spec_leave') {
        this.spectators = this.spectators.filter((s) => s.pid !== m.id);
        this.broadcast(); this.render();
      }
      return;
    }
    const p = this.players.find((x) => x.pid === from);
    if (m.t === 'info' && p) {
      p.knife = typeof normKnife === 'function' ? normKnife(m.knife) : 'butterfly';
      p.skins = (m.skins && typeof m.skins === 'object') ? m.skins : {};
      p.charms = (m.charms && typeof m.charms === 'object') ? m.charms : {};
      p.wear = (m.wear && typeof m.wear === 'object') ? m.wear : {};
      if (typeof m.pickupEquipMode === 'string') {
        p.pickupEquipMode = typeof QolTactics !== 'undefined' ? QolTactics.normPickupMode(m.pickupEquipMode) : m.pickupEquipMode;
      }
      if (typeof m.dogtagStyle === 'string') p.dogtagStyle = m.dogtagStyle;
      if (typeof m.mvpMusicKit === 'string') p.mvpMusicKit = m.mvpMusicKit;
      if (this.inGame && Engine.game) {
        if (typeof Engine.game.updateRemoteKnife === 'function') {
          Engine.game.updateRemoteKnife(from, p.knife);
        }
        if (typeof p.pickupEquipMode === 'string' && typeof Engine.game.updateRemotePickupPref === 'function') {
          Engine.game.updateRemotePickupPref(from, p.pickupEquipMode);
        }
        const ra = Engine.game.actors.find((x) => x.remote && x.pid === from);
        if (ra) {
          if (typeof p.dogtagStyle === 'string') ra.dogtagStyle = p.dogtagStyle;
          if (typeof p.mvpMusicKit === 'string') ra.mvpMusicKit = p.mvpMusicKit;
          if (typeof Engine.game.updateRemoteKnife !== 'function' && ra.inv && typeof WeaponInst === 'function') {
            const wasKnife = ra.slot === 'knife';
            ra.inv.knife = new WeaponInst(p.knife);
            if (wasKnife && typeof ra.equip === 'function') ra.equip('knife', true);
          }
          ra.skins = Object.assign({}, p.skins);
          ra.remoteCharms = Object.assign({}, p.charms);
          ra.remoteWear = Object.assign({}, p.wear);
          if (ra.weapon && ra.model) ra.model.setWeapon(ra.weapon.id, ra.skinOf(ra.weapon.id), ra.wearOf ? ra.wearOf(ra.weapon.id) : 0);
          if (this.ctx && this.ctx.forceStateSync) this.ctx.forceStateSync();
        }
      }
      return;
    }
    if (m.t === 'team' && p && !this.inGame && (m.team === 'CT' || m.team === 'T')) {
      p.team = m.team;
      this.rememberTeams();
      this.broadcast();
      this.render();
      if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.refreshAudioRouting === 'function') VoiceChat.refreshAudioRouting();
      return;
    }
    if (m.t === 'ready' && p && !this.inGame) {
      p.ready = !!m.ready;
      this._evaluateReadyCountdown();
      this.broadcast();
      this.render();
      return;
    }
    if (m.t === 'map_vote' && this.mapVote && !this.mapVote.finalized) {
      if (typeof m.mapId === 'string' && this.mapVote.candidates.includes(m.mapId)) {
        this.mapVote.votes.set(from, m.mapId);
        this._tallyMapVote(false);
      }
      return;
    }
    if (m.t === 'join' && p && this.inGame && !(Engine.game && Engine.game.actors.some((a) => a.remote && a.pid === from))) { this.addToGame(p); return; }
    if (m.t === 'bye') { if (this.inGame && Engine.game) Engine.game.removeRemote(from); return; }
    if (m.t === 'p2p_retry') {
      if (this.conn && from && !this.conn.isPeerP2P(from) && typeof this.conn.retryAllWsPeers === 'function') {
        this.conn.retryAllWsPeers([from]);
      }
      return;
    }
    if (m.t === 'coop_cp') { this._recordCoopCheckpoint(from, m); return; }
    if (this.ctx) this.ctx.onMessage(from, m);
  },
  // 大厅元数据必须经 WS 广播给 DO，保持 D1 公开房间列表同步
  broadcast() {
    if (this.role === 'host' && this.conn) {
      this.conn.sendTo('*', {
        t: 'lobby',
        players: this.players,
        spectators: this.spectators,
        opts: this.opts,
        ing: this.inGame,
        locked: this.roomLocked,
        rc: this.readyCountdown || 0,
      }, true);
    }
  },
  hostStart(startOpts) {
    if (this.role !== 'host' || this.inGame) return;
    this.cancelReadyCountdown(false);
    this._clearMapVote(true);
    for (const pl of this.players) {
      if (pl) pl.ready = false;
    }
    this.opts = normLobbyOpts(this.opts);
    const me = this.players[0];
    if (!me) return;
    const isRematch = !!(startOpts && startOpts.rematch);
    const matchGen = (startOpts && Number.isSafeInteger(startOpts.matchGen) && startOpts.matchGen > 0)
      ? startOpts.matchGen
      : ((this._matchGen || 0) + 1);
    this._matchGen = matchGen;
    const runConn = this.conn;
    const ctx = this.ctx = new NetHost(runConn, { matchGen });
    const humans = this.players.slice(1).map((p) => ({
      pid: p.pid,
      name: p.name,
      team: p.team,
      knife: p.knife,
      skins: p.skins,
      charms: p.charms,
      wear: p.wear,
      pickupEquipMode: p.pickupEquipMode || 'always_equip',
      userId: p.userId || '',
      rankId: p.rankId || '',
      verified: Boolean(p.verified || p.userId),
    }));
    this.inGame = true;
    const hostStartWeatherLocked = isWeatherLockedForRoom(this.opts.mode, this.opts.map, this.isRankedStandard);
    const hostStartRankedComp = Boolean(this.isRankedStandard && isCompetitiveWeatherMode(this.opts.mode));
    Engine.startGame({
      opts: Object.assign({}, this.opts, {
        team: me.team,
        name: me.name,
        humans,
        isRankedStandard: hostStartRankedComp,
        weatherPreset: hostStartWeatherLocked ? 'default' : (this.opts.weatherPreset || 'default'),
        coopCheckpoints: this.coopCheckpoints.slice(),
      }),
      ctx,
    }).then(() => {
      // 防止加载地图期间房主退出/断线/新一轮开始导致向已关闭通道发送陈旧 start
      if (!this.inGame || this.role !== 'host' || this.conn !== runConn || this.ctx !== ctx || !Engine.game || Engine.game.net !== ctx) {
        return;
      }
      // 加载期间若有玩家掉线正处于宽限期，同步其断线冻结状态
      for (const p of this.players.slice(1)) {
        if (p.disconnected) {
          if (typeof Engine.game.setRemoteDisconnected === 'function') Engine.game.setRemoteDisconnected(p.pid, true);
        }
      }
      const teams = {};
      for (const p of this.players) teams[p.pid] = p.team;
      const startMsg = { t: 'start', mg: matchGen, opts: this.opts, teams, ...(isRematch ? { rematch: true } : {}) };
      // 经 WS 发给 DO 以更新公开大厅状态并通知 WS 玩家与全部观战者，同时经 P2P 可靠通道极速通知直连玩家
      this.conn.sendTo('*', startMsg, true);
      for (const p of this.players.slice(1)) {
        if (this.conn.peerTransport(p.pid) !== 'ws') {
          this.conn.sendTo(p.pid, Object.assign({}, startMsg, { team: p.team }));
        }
      }
      ctx.sendRoster();
      ctx.forceStateSync();
      if (typeof Engine.game.worldSnapshot === 'function') {
        const snap = Engine.game.worldSnapshot();
        if (snap) {
          if (this.opts.mode === 'prophunt') {
            for (const p of this.players.slice(1)) {
              ctx.sendSyncTo(p.pid, !this.conn.isPeerP2P(p.pid));
            }
            for (const sp of this.spectators) {
              if (sp && sp.pid) ctx.sendSyncTo(sp.pid, true);
            }
          } else {
            this.conn.sendTo('*', { t: 'worldInit', ...(matchGen ? { mg: matchGen } : {}), snap }, true);
          }
          const hasStages = Array.isArray(snap.breakableStages) && snap.breakableStages.length > 0;
          const hasBroken = Array.isArray(snap.broken) && snap.broken.length > 0;
          if (hasStages || hasBroken) {
            this.conn.sendTo('*', { t: 'breakable_sync', broken: snap.broken || [], stages: snap.breakableStages || [], round: snap.round }, true);
          } else {
            this.conn.sendTo('*', { t: 'breakable_reset', round: snap.round }, true);
          }
        }
      }
      this.broadcast();
      if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.refreshAudioRouting === 'function') VoiceChat.refreshAudioRouting();
    }).catch((err) => {
      if (this.conn !== runConn || this.ctx !== ctx) return;
      this.inGame = false;
      this.ctx = null;
      this.broadcast();
      this.open();
      this.status('加载地图失败：' + (err && err.message ? err.message : '请重试'), true);
    });
  },
  addToGame(p) {
    const g = Engine.game; if (!g || !this.ctx || !this.conn) return;
    g.addRemote({
      pid: p.pid,
      name: p.name,
      team: p.team,
      knife: p.knife,
      skins: p.skins,
      charms: p.charms,
      wear: p.wear,
      pickupEquipMode: p.pickupEquipMode || 'always_equip',
      userId: p.userId || '',
      rankId: p.rankId || '',
      verified: Boolean(p.verified || p.userId),
    });
    const teams = {};
    for (const pl of this.players) teams[pl.pid] = pl.team;
    const forceWs = !this.conn.isPeerP2P(p.pid);
    this.conn.sendTo(p.pid, { t: 'start', ...(this._matchGen ? { mg: this._matchGen } : {}), opts: this.opts, team: p.team, teams }, forceWs);
    this.ctx.sendSyncTo(p.pid, forceWs);
    this.ctx.rosterDirty = true;
    this.ctx.forceStateSync();
  },
  syncPickupPref(mode) {
    const clean = typeof QolTactics !== 'undefined' ? QolTactics.normPickupMode(mode) : (mode || 'always_equip');
    if (this.role === 'host') {
      if (this.players && this.players[0]) this.players[0].pickupEquipMode = clean;
      return true;
    }
    if (this.role === 'guest' && this.conn) {
      if (this.inGame && this.ctx && typeof this.ctx.sendPref === 'function') {
        this.ctx.sendPref({ pickupEquipMode: clean });
      }
      this.conn.send({
        t: 'info',
        knife: Settings.data.knife,
        skins: Settings.data.skins,
        charms: Settings.data.weaponCharms || {},
        wear: Settings.data.weaponWear || {},
        pickupEquipMode: clean,
      });
      return true;
    }
    return false;
  },
  // 对局结束 / 房主退出：通知所有人回大厅
  gameEnded() {
    this.cancelReadyCountdown(false);
    this._clearMapVote(true);
    if (this.role === 'host' && this.inGame) {
      this.inGame = false; this.ctx = null;
      for (const pl of this.players) if (pl) pl.ready = false;
      if (this.conn) this.conn.sendTo('*', { t: 'end' }, true);
      this.broadcast(); this.open();
    } else if (this.role === 'guest' && this.inGame) {
      this.inGame = false; this.ctx = null;
      if (this.conn) this.conn.send({ t: 'bye' });
      this.open();
    } else if (this.role === 'spec' && this.inGame) {
      this.inGame = false; this.ctx = null;
      this.open();
    }
    this.render();
  },

  // ---------------- 加入者 / 观战者 ----------------
  guestMsg(from, m) {
    if (from === 0) {
      if (m.t === 'host_reconnecting') {
        const graceSec = Math.max(1, Math.round((Number(m.graceMs) || 20000) / 1000));
        _arenaLog('warn', 'host_reconnecting received', { meta: { room: this.roomCode, graceSec } });
        this.status(`房主网络波动，正在等待原房主重连（${graceSec}s 宽限期）…`, false);
        if (this.inGame && typeof HUD !== 'undefined' && HUD.center) {
          HUD.center('房主短暂掉线', '', 3.5, `等待原房主重连（${graceSec}s 内自动恢复）…`);
        }
      } else if (m.t === 'host_reconnected') {
        _arenaLog('info', 'host_reconnected received', { meta: { room: this.roomCode, role: this.role } });
        this.hostIn = true;
        if (this.conn) this.conn.resetPeers();
        if (this.role === 'guest' && this.conn) {
          if (this.inGame) this.conn.wsSend({ t: 'sync' });
          this.conn.wsSend({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {}, pickupEquipMode: Settings.data.pickupEquipMode || 'always_equip' });
        } else if (this.role === 'spec' && this.conn && this.inGame) {
          this.conn.wsSend({ t: 'sync' });
        }
        this.status('原房主已重连恢复，继续对局！', false);
        if (this.inGame && typeof HUD !== 'undefined' && HUD.center) {
          HUD.center('房主已重连', '', 2.0, '对局同步已恢复');
        }
        this.render();
      } else if (m.t === 'hostleft') {
        _arenaLog('warn', 'hostleft received', { meta: { room: this.roomCode, wasInGame: this.inGame } });
        this.rememberTeams();
        this.clearGracePeers();
        this._clearMapVote(true);
        this.cancelReadyCountdown(false);
        if (this.conn) this.conn.resetPeers();
        this.hostIn = false; this.hostGame = false; this.players = []; this.spectators = [];
        const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
        if (wasActive) { this.inGame = false; this.ctx = null; Engine.quitToMenu(true); this.open(); }
        this.status('原房主已离开，正在移交房间控制权…', true); this.render();
      } else if (m.t === 'promoted') {
        _arenaLog('info', 'promoted to host', { meta: { room: this.roomCode, wasLive: !!m.wasLive, manual: !!m.manual, peers: Array.isArray(m.peers) ? m.peers.length : 0 } });
        this.rememberTeams();
        this.clearGracePeers();
        this.cancelReadyCountdown(false);
        this._clearMapVote(true);
        const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
        if (wasActive) Engine.quitToMenu(true);
        this.role = 'host';
        this.isRankedStandard = m.isRankedStandard === false ? false : true;
        if (typeof m.locked === 'boolean') this.roomLocked = m.locked;
        if (typeof m.hasPassword === 'boolean') this.hasPassword = m.hasPassword;
        const promotedPatch = {};
        if (typeof m.mode === 'string' && WIRE_TO_CLIENT_MODE[m.mode]) promotedPatch.mode = WIRE_TO_CLIENT_MODE[m.mode];
        if (typeof m.mapId === 'string' && m.mapId) promotedPatch.map = m.mapId;
        if (typeof m.presetId === 'string') promotedPatch.presetId = m.presetId;
        if (typeof m.coopMode === 'boolean') promotedPatch.coopMode = m.coopMode;
        if (typeof m.allVsAi === 'boolean') promotedPatch.allVsAi = m.allVsAi;
        if (m.ctSize != null) promotedPatch.ctSize = m.ctSize;
        if (m.tSize != null) promotedPatch.tSize = m.tSize;
        if (m.startMoney != null) promotedPatch.startMoney = m.startMoney;
        if (m.roundsToWin != null) promotedPatch.roundsToWin = m.roundsToWin;
        if (typeof m.halftimeSwap === 'boolean') promotedPatch.halftimeSwap = m.halftimeSwap;
        if (typeof m.tacticalTimeout === 'boolean') promotedPatch.tacticalTimeout = m.tacticalTimeout;
        const promWeatherLocked = isWeatherLockedForRoom(promotedPatch.mode || this.opts.mode, promotedPatch.map || this.opts.map, this.isRankedStandard);
        if (typeof m.weatherPreset === 'string') {
          promotedPatch.weatherPreset = promWeatherLocked ? 'default' : m.weatherPreset;
        } else if (promWeatherLocked) {
          promotedPatch.weatherPreset = 'default';
        }
        if (Array.isArray(m.coopCheckpoints)) this.coopCheckpoints = m.coopCheckpoints.slice();
        this.opts = normLobbyOpts(promotedPatch, this.opts);
        if (this.conn) {
          this.conn.resetPeers();
          this.conn.role = 'host';
          this.conn.archiveToken = typeof m.archiveToken === 'string' ? m.archiveToken : '';
          this.conn.turnToken = typeof m.turnToken === 'string' ? m.turnToken : '';
          this.conn.isPeerActive = (pid) => this.players.some((p) => p.pid === pid && !p.disconnected);
          if (this.conn.turnToken && this.roomCode) {
            fetchIceServers(this.roomCode, this.conn.turnToken);
          }
        }
        this.hostIn = true;
        this.hostGame = false;
        this.inGame = false;
        this.ctx = null;
        this.spectators = [];
        const myPid = this.conn ? this.conn.id : m.id;
        const myTeam = this.lastTeams[myPid] || Engine.opts.team || 'CT';
        const nextPlayers = [{
          pid: myPid,
          name: this.name || this.myName(),
          team: myTeam,
          host: true,
          ready: false,
          userId: typeof SandstormAccount !== 'undefined' ? SandstormAccount.getUserId() : '',
          rankId: typeof SandstormAccount !== 'undefined' ? SandstormAccount.getMyRankProgress().rank.id : 'private',
          verified: typeof SandstormAccount !== 'undefined' ? SandstormAccount.isAuthenticated() : false,
          knife: typeof normKnife === 'function' ? normKnife(Settings.data.knife) : 'butterfly',
          skins: Settings.data.skins || {},
          charms: Settings.data.weaponCharms || {},
          wear: Settings.data.weaponWear || {},
        }];
        const peers = Array.isArray(m.peers) ? m.peers : [];
        for (const peer of peers) {
          if (!peer || peer.id === myPid) continue;
          const cntT = nextPlayers.filter((x) => x.team === 'T').length;
          const cntCT = nextPlayers.filter((x) => x.team === 'CT').length;
          const team = this.lastTeams[peer.id] || (cntT < cntCT ? 'T' : 'CT');
          nextPlayers.push({
            pid: peer.id,
            name: peer.name || '玩家',
            team,
            knife: 'butterfly',
            ready: false,
            disconnected: false,
            userId: peer.userId || '',
            rankId: peer.rankId || 'private',
            verified: Boolean(peer.verified || peer.userId),
          });
          if (this.conn) this.conn.connectPeer(peer.id);
        }
        this.players = nextPlayers;
        this.rememberTeams();
        if ($('menu')) $('menu').classList.add('hidden');
        if ($('lobby')) $('lobby').classList.remove('hidden');
        this.stopPublicPoll();
        Sound.play('ui_click');
        if (this.conn) this.conn._syncP2pSet(true);
        this.broadcast();
        this.render();
        if (typeof VoiceChat !== 'undefined' && VoiceChat.enabled) VoiceChat.syncPeers();
        this.status(
          m.manual
            ? '原房主已将房主权限移交给你，现在可以调整规则或开始对局'
            : m.wasLive
              ? '原房主在对局中断开，你已自动接任新房主，可直接点击「开始对局」重开'
              : '原房主已离开，你已自动接任新房主',
        );
      } else if (m.t === 'hostup') {
        const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
        if (!wasActive || m.wasLive || m.manual) {
          this._clearMapVote(true);
          this.cancelReadyCountdown(false);
        }
        if (this.conn) this.conn.resetPeers();
        this.hostIn = true;
        if (m.wasLive) this.hostGame = false;
        if (m.wasLive && wasActive) {
          this.inGame = false;
          this.ctx = null;
          if (typeof Engine !== 'undefined') Engine.quitToMenu(true);
          this.open();
        }
        // 房主迁移后，加入者自动重发刀型与涂装信息，让新房主恢复所有客端外观
        if (this.role === 'guest' && this.conn) {
          this.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {}, pickupEquipMode: Settings.data.pickupEquipMode || 'always_equip' });
        }
        if (typeof VoiceChat !== 'undefined' && VoiceChat.enabled) VoiceChat.syncPeers();
        this.status(m.name ? `房主已移交给 ${m.name}，正在同步大厅并重建 P2P…` : '房主已上线，等待同步大厅状态…');
        this.render();
      }
      return;
    }
    if (m.t === 'lobby') {
      this.hostIn = true;
      this.players = Array.isArray(m.players) ? m.players : [];
      this.spectators = Array.isArray(m.spectators) ? m.spectators : [];
      this.rememberTeams();
      this.opts = normLobbyOpts(m.opts, this.opts);
      this.hostGame = !!m.ing;
      if (typeof m.locked === 'boolean') this.roomLocked = m.locked;
      if (typeof m.rc === 'number') this.readyCountdown = Math.max(0, Math.round(m.rc));
      if (typeof VoiceChat !== 'undefined' && VoiceChat.enabled) {
        VoiceChat.syncPeers();
        VoiceChat.refreshAudioRouting();
      }
      if (this.role === 'spec' && this.inGame && !this.hostGame) {
        this.inGame = false;
        this.ctx = null;
        Engine.quitToMenu(true);
        this.open();
        this.status('对局已结束，已回到观战候场席');
        this.render();
        return;
      }
      if (!this.inGame) {
        if (this.role === 'spec') {
          this.status(m.ing ? '房主正在激战中，正在同步观战视角…' : '已在观战席候场，房主开局后自动进入实时观战');
        } else {
          const linkText = this.conn && this.conn.transport === 'p2p'
            ? '（已建立 P2P 低延迟直连）'
            : this.conn && this.conn.transport === 'turn'
              ? '（已建立 TURN 加速通道）'
              : '';
          this.status((m.ing ? '房主正在对局中，可点击下方直接中途加入' : '已在候场桌面，等待房主点击「开始对局」') + linkText);
        }
      }
      this.render(); return;
    }
    if (m.t === 'ready_countdown') {
      this.readyCountdown = Math.max(0, Math.round(Number(m.sec) || 0));
      this._renderCountdown();
      return;
    }
    if (m.t === 'map_vote_start') {
      const cands = Array.isArray(m.candidates) ? m.candidates.filter((x) => typeof x === 'string' && x).slice(0, 3) : [];
      if (cands.length) {
        const counts = {};
        for (const cid of cands) counts[cid] = 0;
        this.mapVote = {
          candidates: cands,
          votes: new Map(),
          counts,
          endsAt: Number(m.endsAt) || (Date.now() + 15000),
          winner: '',
          myVote: '',
          active: true,
          finalized: false,
        };
        if (typeof HUD !== 'undefined' && typeof HUD.updateMapVote === 'function') {
          HUD.updateMapVote(this._mapVoteHudPayload());
        }
      }
      return;
    }
    if (m.t === 'map_vote_state') {
      if (this.mapVote) {
        if (m.counts && typeof m.counts === 'object') this.mapVote.counts = Object.assign({}, m.counts);
        if (typeof m.winner === 'string') {
          this.mapVote.winner = m.winner;
          if (m.winner) {
            this.mapVote.active = false;
            this.mapVote.finalized = true;
          }
        }
        if (m.endsAt != null) this.mapVote.endsAt = Number(m.endsAt) || this.mapVote.endsAt;
        if (typeof HUD !== 'undefined' && typeof HUD.updateMapVote === 'function') {
          HUD.updateMapVote(this._mapVoteHudPayload());
        }
      }
      return;
    }
    if (m.t === 'rematch') {
      // P2P 通道的 start 可能先于 WS 通道的 rematch 到达：若本局或更新代次已启动，忽略迟到的 rematch 避免误杀新局
      const reqGen = Number.isSafeInteger(m.mg) && m.mg > 0 ? m.mg : 0;
      if (reqGen > 0 && reqGen <= (this._matchGen || 0)) return;
      this._clearMapVote(true);
      this.cancelReadyCountdown(false);
      if (m.opts && typeof m.opts === 'object') {
        this.opts = normLobbyOpts(m.opts, this.opts);
      } else if (typeof m.map === 'string' && m.map) {
        this.opts = normLobbyOpts({ map: m.map }, this.opts);
      }
      const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
      if (wasActive && typeof Engine !== 'undefined') {
        Engine.quitToMenu(true);
      }
      this.inGame = false;
      this.ctx = null;
      this.status('房主已发起无缝下一局，正在加载新战场…');
      return;
    }
    if (m.t === 'start') {
      const startNeedVer = (m.opts?.extendedKits || m.opts?.infiniteNades)
        ? ((typeof window !== 'undefined' && window.ModesV9 && window.ModesV9.KIT_VERSION_V9) || 2)
        : SameLoadout.version;
      if (m.opts?.sameLoadout && (m.opts.kitVersion !== startNeedVer ||
          !SameLoadout.allowed(m.opts.mode, m.opts.mutators))) {
        this.status('同装对决配置或套装版本不兼容，请更新客户端', true);
        return;
      }
      const startGen = Number.isSafeInteger(m.mg) && m.mg > 0 ? m.mg : 0;
      if (this.inGame && this.ctx) {
        // 同一代次 P2P 与 WS 双路投递的重复 start 必须去重，避免 rematch=true 触发二次拆局重进
        if (startGen > 0 && startGen <= (this._matchGen || 0)) {
          return;
        }
        if ((startGen > 0 && startGen > (this._matchGen || 0)) || m.rematch || (typeof Engine !== 'undefined' && Engine.game && Engine.game.over)) {
          if (typeof Engine !== 'undefined') Engine.quitToMenu(true);
          this.inGame = false;
          this.ctx = null;
        } else {
          return;
        }
      }
      this._matchGen = startGen > 0 ? startGen : ((this._matchGen || 0) + 1);
      this._clearMapVote(true);
      this.cancelReadyCountdown(false);
      const isSpec = this.role === 'spec' || !!m.spec;
      const myPid = this.conn ? this.conn.id : 0;
      let team = m.team || (m.teams && m.teams[myPid]) || '';
      if (!team && this.players.length) {
        const meInLobby = this.players.find((x) => x.pid === myPid);
        if (meInLobby) team = meInLobby.team;
      }
      this.opts = normLobbyOpts(Object.assign({}, this.opts, m.opts || {}), this.opts);
      const runConn = this.conn;
      const ctx = this.ctx = new NetClient(runConn, { spec: isSpec, matchGen: startGen });
      this.inGame = true;
      const guestStartMode = (m.opts && m.opts.mode) || this.opts.mode;
      const guestStartMap = (m.opts && m.opts.map) || this.opts.map;
      const guestStartWeatherLocked = isWeatherLockedForRoom(guestStartMode, guestStartMap, this.isRankedStandard);
      const guestStartRankedComp = Boolean(this.isRankedStandard && isCompetitiveWeatherMode(guestStartMode));
      Engine.startGame({
        opts: Object.assign({}, this.opts, m.opts || {}, {
          team: team || 'CT',
          name: this.name,
          spec: isSpec,
          spectatorOnly: isSpec,
          isRankedStandard: guestStartRankedComp,
          weatherPreset: guestStartWeatherLocked ? 'default' : ((m.opts && m.opts.weatherPreset) || this.opts.weatherPreset || 'default'),
          coopCheckpoints: this.coopCheckpoints.slice(),
        }),
        ctx,
      }).then(() => {
        if (!this.inGame || this.conn !== runConn || this.ctx !== ctx || !Engine.game || Engine.game.net !== ctx) {
          return;
        }
        this._applyWelcomeWorldState(Engine.game, ctx);
        if (typeof VoiceChat !== 'undefined' && typeof VoiceChat.refreshAudioRouting === 'function') VoiceChat.refreshAudioRouting();
      }).catch((err) => {
        if (this.conn !== runConn || this.ctx !== ctx) return;
        this.inGame = false;
        this.ctx = null;
        this.open();
        this.status('加载地图失败：' + (err && err.message ? err.message : '请重试'), true);
      });
      return;
    }
    if (m.t === 'end') {
      this._clearMapVote(true);
      this.cancelReadyCountdown(false);
      const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
      if (wasActive) {
        this.inGame = false; this.ctx = null;
        Engine.quitToMenu(true); this.open();
        this.status('对局结束，已回到房间候场');
      }
      return;
    }
    if (m.t === 'coop_cp') {
      this._recordCoopCheckpoint(from, m);
      return;
    }
    if (this.ctx) this.ctx.onMessage(from, m);
  },

  // ---------------- 界面 ----------------
  render() {
    const on = !!this.conn, host = this.role === 'host', spec = this.role === 'spec';
    if ($('lbConnect')) $('lbConnect').classList.toggle('hidden', on);
    if ($('lbRoom')) $('lbRoom').classList.toggle('hidden', !on);
    if ($('lbStart')) $('lbStart').classList.toggle('hidden', !host);
    if ($('lbJoinGame')) $('lbJoinGame').classList.toggle('hidden', !(on && this.role === 'guest' && this.hostGame && !this.inGame));
    if (!on) {
      this._renderCountdown();
      this.renderPublicRooms();
      this.renderFriendsActive();
      if (typeof Engine !== 'undefined' && typeof Engine.updateLobbySquad === 'function') {
        Engine.updateLobbySquad([]);
      }
      return;
    }
    if ($('lbRoomCode')) $('lbRoomCode').textContent = (this.roomCode || '------') + (this.hasPassword ? ' 🔒' : '');
    if ($('lbLockWrap')) $('lbLockWrap').classList.toggle('hidden', !host);
    if ($('lbLockRoom')) $('lbLockRoom').checked = !!this.roomLocked;
    if ($('lbAutoBalance')) $('lbAutoBalance').classList.toggle('hidden', !(host && !this.inGame));
    if ($('lbRetryP2P')) {
      const hasWsPeer = host
        ? this.players.some((p) => p && !p.host && !p.disconnected && p.pid && !this.conn.isPeerP2P(p.pid))
        : (!spec && this.hostIn && this.conn.transport === 'ws');
      $('lbRetryP2P').classList.toggle('hidden', !hasWsPeer);
    }
    const myPid = this.conn.id;
    const meObj = this.players.find((p) => p && p.pid === myPid);
    if ($('lbReady')) {
      $('lbReady').classList.toggle('hidden', spec || this.inGame);
      const isReady = !!(meObj && meObj.ready);
      $('lbReady').textContent = isReady ? '取消准备 ✓' : '准备';
      $('lbReady').classList.toggle('primary', isReady);
    }
    if ($('lbSwitchRole')) {
      $('lbSwitchRole').classList.toggle('hidden', host);
      $('lbSwitchRole').textContent = spec ? '切参战' : '切观战';
    }
    if ($('lbVoiceBar')) {
      $('lbVoiceBar').classList.toggle('hidden', spec);
    }
    this._renderCountdown();
    this._syncChatScopeBtn();

    const O = this.opts = normLobbyOpts(this.opts);
    const muts = normLobbyMutators(O.mutators);
    const activeWepMut = muts.find((x) => x === 'pistol' || x === 'sniper' || x === 'scout') || '';
    const toggleMuts = new Set(['hsonly', 'nadefest', 'vampire', 'bighead', 'randomgun']);
    const optLabels = {
      mode: '模式',
      map: '战术地图',
      mut: '玩法词条',
      sameLoadout: '同装对决',
      extendedKits: '扩展套装 (M06)',
      infiniteNades: '无限投掷(娱乐)',
      sdSize: '狙击对决规模',
      sdNoscope: '仅盲狙 (M02)',
      sdOneShot: '一击决胜 (M02)',
      diff: '机器人难度',
      size: '每队人数（空位补 AI）',
      allVsAi: '联机协作对抗',
      ctSize: 'CT 队人数',
      tSize: 'T 队人数',
      startMoney: '初始资金',
      roundsToWin: '决胜回合数',
      halftimeSwap: '半场换边',
      tacticalTimeout: '战术暂停 (F5)',
      ff: '友军伤害',
      lowGrav: '重力模式',
      coopMode: '协作房间',
    };
    const seg = (k, list) => `<div class="opt"><label>${optLabels[k] || k}</label><div class="seg${host ? '' : ' ro'}">${list.map(([v, l, extraCls]) => {
      let isOn = false;
      if (k === 'mut') {
        isOn = toggleMuts.has(v) ? muts.includes(v) : activeWepMut === v;
      } else if (k === 'sdSize') {
        isOn = String((O.sniperDuel && O.sniperDuel.teamSize) || 1) === String(v);
      } else if (k === 'sdNoscope') {
        isOn = String(O.sniperDuel && O.sniperDuel.noscopeOnly ? '1' : '0') === String(v);
      } else if (k === 'sdOneShot') {
        isOn = String(O.sniperDuel && O.sniperDuel.oneShotKill ? '1' : '0') === String(v);
      } else {
        isOn = String(O[k] === true ? '1' : O[k] === false ? '0' : O[k]) === String(v);
      }
      const cls = [extraCls || '', isOn ? 'on' : ''].filter(Boolean).join(' ');
      return `<b data-k="${k}" data-v="${v}" class="${cls}" role="button"${host ? ' tabindex="0"' : ''} aria-pressed="${isOn ? 'true' : 'false'}">${l}</b>`;
    }).join('')}</div></div>`;
    const isRoundMode = O.mode === 'comp' || O.mode === 'wingman' || O.mode === 'retake';
    const sizeHtml = (O.mode === 'wingman' && !O.allVsAi)
      ? `<div class="opt"><label>每队人数（空位补 AI）</label><div class="seg ro"><b class="on">2v2 搭档固定</b></div></div>`
      : (O.allVsAi
        ? seg('ctSize', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']]) + seg('tSize', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']])
        : seg('size', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']]));
    const roundRulesHtml = isRoundMode
      ? seg('startMoney', [[800, '$800 标准'], [2400, '$2400 速战'], [16000, '$16000 满经济']]) +
        seg('roundsToWin', [[5, '先胜 5 局'], [8, '先胜 8 局'], [13, '先胜 13 局']]) +
        seg('halftimeSwap', [[0, '关'], [1, '开']]) +
        seg('tacticalTimeout', [[1, '开'], [0, '关']])
      : '';
    if ($('lbOpts')) {
      const isSniperDuel = O.mode === 'sniper_duel';
      const sdRulesHtml = isSniperDuel
        ? seg('sdSize', [[1, '1v1'], [2, '2v2'], [5, '5v5']]) +
          seg('sdNoscope', [[0, '允许开镜'], [1, '仅盲狙']]) +
          seg('sdOneShot', [[0, '标准伤害'], [1, '一击决胜']])
        : '';
      $('lbOpts').innerHTML = seg('mode', [['comp', '5v5 爆破'], ['wingman', '2v2 搭档'], ['heist', '战术夺金'], ['sniper_duel', '狙击对决'], ['domination', '三点占领'], ['escape', '感染逃生'], ['prophunt', '捉迷藏'], ['tdm', '团队死斗'], ['ffa', '自由混战'], ['armsrace', '军备竞赛'], ['retake', '残局回防'], ['zombie', '异变生化'], ['parkour', '身法跑酷'], ['knife_arena', '刀锋竞技']]) +
        sdRulesHtml +
        seg('map', MapGen.MAPS.map((mp) => [mp.id, mp.name])) +
        seg('mut', [['', '标准'], ['pistol', '纯手枪'], ['sniper', '纯狙击'], ['scout', '飞天鸟狙'], ['hsonly', '仅限爆头', 'mut-hs'], ['nadefest', '无限高爆'], ['vampire', '嗜血狂暴'], ['bighead', '大头激战'], ['randomgun', '军火盲盒']]) +
        seg('diff', [['easy', '新兵'], ['normal', '老兵'], ['hard', '精英'], ['cosmic', '宇宙级']]) +
        seg('allVsAi', [[0, '标准对抗'], [1, '全员人机协作']]) +
        sizeHtml +
        roundRulesHtml +
        (isRoundMode ? seg('sameLoadout', [[0, '关'], [1, '统一配装 · 禁购']]) + (O.sameLoadout ? seg('extendedKits', [[0, '标准6套'], [1, 'M06扩展套装']]) : '') : '') +
        (O.mode !== 'parkour' ? seg('infiniteNades', [[0, '关'], [1, '无限投掷(≤12)']]) : '') +
        seg('ff', [[0, '关'], [1, '开']]) +
        seg('lowGrav', [[0, '标准'], [1, '火星 0.48g']]) +
        seg('coopMode', [[0, '竞技'], [1, '好友协作 (非排位)']]);
    }

    const voiceApi = typeof VoiceChat !== 'undefined' ? VoiceChat : null;
    const badgeOf = (p) => {
      if (p.disconnected) return '<span class="lp-net ws">重连中…</span>';
      if (host) {
        if (p.pid === myPid) return '';
        const t = this.conn.peerTransport(p.pid);
        return t === 'p2p'
          ? '<span class="lp-net p2p">P2P 直连</span>'
          : t === 'turn'
            ? '<span class="lp-net turn">TURN</span>'
            : '<span class="lp-net ws">云端中继</span>';
      }
      if (!spec && p.pid === myPid) {
        const t = this.conn.transport;
        return t === 'p2p'
          ? '<span class="lp-net p2p">P2P 直连</span>'
          : t === 'turn'
            ? '<span class="lp-net turn">TURN</span>'
            : '<span class="lp-net ws">云端中继</span>';
      }
      return '';
    };
    const rankOf = (p) => {
      if (!p.rankId || typeof SandstormAccount === 'undefined') return '';
      const rm = SandstormAccount.getRankMeta(p.rankId);
      return `<span class="lp-rank" style="color:${esc(rm.color)}">${esc(rm.name)}</span>`;
    };
    const verOf = (p) => (p.verified || p.userId) ? '<span class="lp-ver" title="已认证账号">✓</span>' : '';
    const readyOf = (p) => (!this.inGame && p.ready) ? '<span class="lp-ready">已准备</span>' : '';
    const speakOf = (p) => (voiceApi && voiceApi.isPeerSpeaking && voiceApi.isPeerSpeaking(p.pid))
      ? '<span class="lp-speaking" title="正在发言"></span>'
      : '';
    const actsOf = (p, team) => {
      const btns = [];
      if (!spec && voiceApi && p.pid && p.pid !== myPid) {
        const muted = !!(voiceApi.isPeerMuted && voiceApi.isPeerMuted(p.pid));
        btns.push(`<button type="button" class="lp-act" data-voice-mute-pid="${Number(p.pid)}" title="${muted ? '取消静音' : '静音语音'}">${muted ? '🔇' : '🔊'}</button>`);
      }
      if (!spec && (host || p.pid === myPid)) {
        btns.push(`<span class="sw" data-pid="${Number(p.pid) || 0}" data-team="${team === 'CT' ? 'T' : 'CT'}">换到 ${team === 'CT' ? 'T' : 'CT'}</span>`);
      }
      if (host && p.pid && p.pid !== myPid) {
        if (!p.disconnected) {
          btns.push(`<button type="button" class="lp-act" data-transfer-pid="${Number(p.pid)}" title="将房主权限移交给该玩家">移交房主</button>`);
        }
        btns.push(`<button type="button" class="lp-act danger" data-kick-pid="${Number(p.pid)}" title="将该玩家移出房间">踢出</button>`);
      }
      return btns.length ? `<span class="lp-acts">${btns.join('')}</span>` : '';
    };
    const col = (team) => this.players.filter((p) => p.team === team).map((p) =>
      `<div class="lp${!spec && p.pid === myPid ? ' me' : ''}">${p.host ? '<i>房主</i>' : ''}${verOf(p)}${speakOf(p)}${esc(p.name)}${rankOf(p)}${readyOf(p)}${badgeOf(p)}${actsOf(p, team)}</div>`).join('') || '<div class="lp empty">（空位由 AI 补齐）</div>';
    const specBadgeHtml = this.spectators.length
      ? `<div style="grid-column:1/-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:6px;background:rgba(255,255,255,.04);font-size:12px;color:#b8c7d9"><span class="lp-net turn">观战席 ${this.spectators.length}</span>${this.spectators.map((s) => `<span>${esc(s.name || '观战者')}${host && s.pid ? ` <button type="button" class="lp-act danger" data-kick-pid="${Number(s.pid)}">踢出</button>` : ''}</span>`).join(' · ')}</div>`
      : '';
    if ($('lbPlayers')) {
      $('lbPlayers').innerHTML = `<div class="lt ct"><h4>反恐精英 CT</h4>${col('CT')}</div><div class="lt t"><h4>恐怖分子 T</h4>${col('T')}</div>${specBadgeHtml}`;
    }

    const specText = this.spectators.length > 0 ? ` · 观战席 ${this.spectators.length} 人` : '';
    const lockTag = this.roomLocked ? ' · 房间已锁定' : '';
    const customTag = O.coopMode
      ? ' · 好友协作（检查点同步 / 不计标准天梯）'
      : (O.sameLoadout || O.allVsAi || O.presetId || (O.mutators && O.mutators.length > 0) || this.isRankedStandard === false)
        ? ' · 自定义规则（不计标准天梯）'
        : '';
    if ($('lbRole')) {
      if (host) {
        const cnt = this.conn.p2pCounts();
        const linkSummary = this.players.length > 1
          ? ` · P2P 直连 ${cnt.direct}/${this.players.length - 1}`
          : ' · 支持 WebRTC P2P 自动直连';
        $('lbRole').textContent = `你是房主（共 ${this.players.length} 名真人在线${linkSummary}${specText}${lockTag}${customTag}）· 分享上方 6 位房号或邀请好友即可实时联机`;
      } else if (spec) {
        $('lbRole').textContent = this.hostIn
          ? `你正在观战房间 ${this.roomCode || ''}（只读观战席 · 左/右键切换双方第一人称视角${specText}${lockTag}${customTag}）`
          : `已进入观战房间 ${this.roomCode || ''}，等待房主上线…`;
      } else if (this.hostIn) {
        const linkDesc = this.conn.transport === 'p2p'
          ? 'P2P 直连已就绪'
          : this.conn.transport === 'turn'
            ? 'TURN 加速通道已就绪'
            : '云端中继已就绪（后台尝试 P2P 直连）';
        $('lbRole').textContent = `已加入云端房间 ${this.roomCode || ''} · ${linkDesc}${specText}${lockTag}${customTag} · 对局设置由房主调整`;
      } else {
        $('lbRole').textContent = '已连接房间，等待房主上线…';
      }
    }
    this.renderLobbyChat();
    this.renderPresetAndFriendPickers();
    if (voiceApi && typeof voiceApi.syncUI === 'function') voiceApi.syncUI();
    // C07: 实时同步组队成员至大厅 3D 同台展示
    if (typeof Engine !== 'undefined' && typeof Engine.updateLobbySquad === 'function') {
      Engine.updateLobbySquad(this.players.map((p) => ({
        id: p.pid,
        name: p.name,
        team: p.team,
        ready: !!p.ready,
        isMe: p.pid === myPid,
      })));
    }
    // C08: 若对局加载页正在显示，实时同步队伍变更至双方阵容列表
    if (typeof HUD !== 'undefined' && typeof HUD.isMatchLoadingVisible === 'function' && HUD.isMatchLoadingVisible() && typeof HUD.updateMatchLoadingRoster === 'function') {
      HUD.updateMatchLoadingRoster({
        CT: this.players.filter((p) => p && p.team === 'CT').map((p) => ({ name: p.name, isMe: p.pid === myPid })),
        T: this.players.filter((p) => p && p.team === 'T').map((p) => ({ name: p.name, isMe: p.pid === myPid })),
      });
    }
  },
};
// ============================================================================
//  Optional WebRTC P2P VoiceChat（默认关闭，绝不在点击开关前请求麦克风权限）
//    · 通过 DO `vrtc` 信令建立纯音频 WebRTC 网格（Opus + 回声消除/降噪/自动增益）
//    · 支持按键说话 (V) / 自由麦、队内语音 / 全员语音、单人静音、10Hz 节流说话检测
// ============================================================================
const VoiceChat = (() => {
  let enabled = false;
  let mode = 'ptt'; // 'ptt' | 'open'
  let scope = 'team'; // 'team' | 'all'
  let pttActive = false;
  let isSpeaking = false;
  let lastError = '';
  let localStream = null;
  let audioCtx = null;
  let localSource = null;
  let localAnalyser = null;
  let localBuf = null;
  let pollTimer = null;

  const peers = new Map(); // pid -> { pid, pc, audioEl, stream, source, analyser, buf, iceQ, remoteScope, closed }
  const remoteStates = new Map(); // pid -> { ready, scope }
  const mutedPeers = new Set();
  const speakingPids = new Set();

  function myPid() {
    return (typeof Lobby !== 'undefined' && Lobby.conn && Number(Lobby.conn.id)) ? Number(Lobby.conn.id) : 0;
  }

  function teamOf(pid) {
    const id = Number(pid) || 0;
    if (!id) return '';
    if (typeof Lobby !== 'undefined' && Lobby.inGame && typeof Engine !== 'undefined' && Engine.game && Array.isArray(Engine.game.actors)) {
      const actor = Engine.game.actors.find((a) => a && Number(a.pid) === id);
      if (actor && (actor.team === 'CT' || actor.team === 'T')) return actor.team;
    }
    if (typeof Lobby !== 'undefined' && Array.isArray(Lobby.players)) {
      const pl = Lobby.players.find((p) => p && Number(p.pid) === id);
      if (pl && (pl.team === 'CT' || pl.team === 'T')) return pl.team;
    }
    return '';
  }

  function ensureAudioCtx() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    }
    const Ctor = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) || null;
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
    } catch (_) {
      audioCtx = null;
    }
    return audioCtx;
  }

  function sendSignal(targetPid, payload) {
    if (typeof Lobby === 'undefined' || !Lobby.conn || !Lobby.conn.ok || Lobby.role === 'spec') return false;
    const to = Number(targetPid);
    if (!Number.isInteger(to) || to <= 0 || to === myPid()) return false;
    const msg = Object.assign({}, payload, { t: 'vrtc', to });
    if (Lobby.role === 'host') {
      Lobby.conn.wsSendTo(0, msg);
    } else if (Lobby.role === 'guest') {
      Lobby.conn.wsSend(msg);
    }
    return true;
  }

  function broadcastVoiceState(readyFlag) {
    if (typeof Lobby === 'undefined' || !Lobby.conn || !Lobby.conn.ok || Lobby.role === 'spec') return;
    const selfId = myPid();
    const list = Array.isArray(Lobby.players) ? Lobby.players : [];
    for (const p of list) {
      if (!p || !p.pid || p.pid === selfId || p.disconnected) continue;
      sendSignal(p.pid, { k: 'state', ready: readyFlag ? 1 : 0, scope });
    }
  }

  function applyLocalMicGate() {
    if (!localStream) return;
    const txOpen = enabled && (mode === 'open' || pttActive);
    for (const track of localStream.getAudioTracks()) {
      track.enabled = txOpen;
    }
    if (!txOpen && isSpeaking) {
      isSpeaking = false;
      const selfId = myPid();
      if (selfId) speakingPids.delete(selfId);
    }
  }

  function canHearPeer(pid) {
    if (!enabled) return false;
    if (mutedPeers.has(pid)) return false;
    const peer = peers.get(pid);
    const rs = (peer && peer.remoteScope) || (remoteStates.get(pid) && remoteStates.get(pid).scope) || 'team';
    if (scope === 'team' || rs === 'team') {
      const myT = teamOf(myPid());
      const peerT = teamOf(pid);
      if (myT && peerT && myT !== peerT) return false;
    }
    return true;
  }

  function refreshAudioRouting() {
    applyLocalMicGate();
    for (const [pid, peer] of peers) {
      if (!peer || peer.closed) continue;
      const audible = canHearPeer(pid);
      if (peer.audioEl) peer.audioEl.muted = !audible;
      if (!audible) speakingPids.delete(pid);
    }
    syncUI();
  }

  function rmsOfAnalyser(analyser, buf) {
    if (!analyser || !buf) return 0;
    try {
      analyser.getByteTimeDomainData(buf);
    } catch (_) {
      return 0;
    }
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / buf.length);
  }

  function startSpeakingPoll() {
    stopSpeakingPoll();
    pollTimer = setInterval(() => {
      if (!enabled) return;
      const prevSig = (isSpeaking ? '1:' : '0:') + Array.from(speakingPids).sort((a, b) => a - b).join(',');
      const selfId = myPid();
      const txOpen = mode === 'open' || pttActive;
      let localActive = false;
      if (txOpen && localAnalyser && localBuf) {
        localActive = rmsOfAnalyser(localAnalyser, localBuf) > 0.025;
      } else if (txOpen && mode === 'ptt' && pttActive) {
        // 无 AudioContext 降级环境（或部分浏览器）在按住 V 时仍点亮本地通话提示
        localActive = true;
      }
      isSpeaking = localActive;
      if (selfId) {
        if (localActive) speakingPids.add(selfId);
        else speakingPids.delete(selfId);
      }
      for (const [pid, peer] of peers) {
        if (!peer || peer.closed || !canHearPeer(pid)) {
          speakingPids.delete(pid);
          continue;
        }
        const level = rmsOfAnalyser(peer.analyser, peer.buf);
        if (level > 0.026) speakingPids.add(pid);
        else speakingPids.delete(pid);
      }
      const nextSig = (isSpeaking ? '1:' : '0:') + Array.from(speakingPids).sort((a, b) => a - b).join(',');
      if (nextSig !== prevSig) {
        syncUI();
        if (typeof Lobby !== 'undefined' && Lobby.conn && !Lobby.inGame) {
          const el = $('lobby');
          if (el && !el.classList.contains('hidden')) Lobby.render();
        }
      }
    }, 100);
  }

  function stopSpeakingPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function getVoiceIceConfig() {
    if (typeof Lobby !== 'undefined' && Lobby.conn && typeof Lobby.conn._getIceConfig === 'function') {
      return Lobby.conn._getIceConfig();
    }
    return { iceServers: FALLBACK_ICE_SERVERS, iceCandidatePoolSize: 2 };
  }

  function preferOpus(pc) {
    try {
      if (typeof RTCRtpSender === 'undefined' || typeof RTCRtpSender.getCapabilities !== 'function') return;
      const caps = RTCRtpSender.getCapabilities('audio');
      if (!caps || !Array.isArray(caps.codecs)) return;
      const opus = caps.codecs.filter((c) => /opus/i.test(String(c.mimeType || '')));
      const rest = caps.codecs.filter((c) => !/opus/i.test(String(c.mimeType || '')));
      if (!opus.length) return;
      for (const tr of pc.getTransceivers()) {
        if (tr && tr.sender && tr.sender.track && tr.sender.track.kind === 'audio' && typeof tr.setCodecPreferences === 'function') {
          tr.setCodecPreferences(opus.concat(rest));
        }
      }
    } catch (_) { /* optional codec preference */ }
  }

  function attachRemoteStream(peer, stream) {
    if (!peer || peer.closed || !stream) return;
    peer.stream = stream;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        const audio = peer.audioEl || document.createElement('audio');
        audio.autoplay = true;
        audio.playsInline = true;
        audio.muted = !canHearPeer(peer.pid);
        audio.srcObject = stream;
        peer.audioEl = audio;
        if (typeof audio.play === 'function') {
          audio.play().catch(() => {});
        }
      } catch (_) { /* ignore headless audio element errors */ }
    }
    const ctx = ensureAudioCtx();
    if (ctx && typeof ctx.createMediaStreamSource === 'function') {
      try {
        if (peer.source) { try { peer.source.disconnect(); } catch (_) { /* ignore */ } }
        peer.source = ctx.createMediaStreamSource(stream);
        peer.analyser = ctx.createAnalyser();
        peer.analyser.fftSize = 256;
        peer.analyser.smoothingTimeConstant = 0.65;
        peer.buf = new Uint8Array(peer.analyser.fftSize);
        peer.source.connect(peer.analyser);
      } catch (_) { /* ignore analyser errors */ }
    }
  }

  function dropPeer(pid) {
    const id = Number(pid) || 0;
    const peer = peers.get(id);
    if (peer) {
      peer.closed = true;
      peers.delete(id);
      try { if (peer.source) peer.source.disconnect(); } catch (_) { /* ignore */ }
      if (peer.audioEl) {
        try { peer.audioEl.pause(); peer.audioEl.srcObject = null; } catch (_) { /* ignore */ }
        peer.audioEl = null;
      }
      if (peer.pc) {
        try { peer.pc.close(); } catch (_) { /* ignore */ }
        peer.pc = null;
      }
    }
    speakingPids.delete(id);
    syncUI();
  }

  async function flushVoiceIce(peer) {
    if (!peer || peer.closed || !peer.pc || !peer.pc.remoteDescription) return;
    while (peer.iceQ.length) {
      const c = peer.iceQ.shift();
      try { await peer.pc.addIceCandidate(c); } catch (_) { /* ignore */ }
    }
  }

  async function createPeerConn(pid, initiator) {
    if (!enabled || !hasRtcSupport() || !localStream) return null;
    const id = Number(pid) || 0;
    if (!id || id === myPid()) return null;
    dropPeer(id);
    const prevState = remoteStates.get(id);
    const peer = {
      pid: id,
      pc: null,
      audioEl: null,
      stream: null,
      source: null,
      analyser: null,
      buf: null,
      iceQ: [],
      remoteScope: (prevState && prevState.scope) || 'team',
      closed: false,
    };
    peers.set(id, peer);
    const cfg = await getVoiceIceConfig();
    if (!enabled || peer.closed || peers.get(id) !== peer) return null;
    let pc;
    try {
      pc = new RTCPeerConnection(cfg);
    } catch (_) {
      peers.delete(id);
      return null;
    }
    peer.pc = pc;
    for (const track of localStream.getAudioTracks()) {
      try { pc.addTrack(track, localStream); } catch (_) { /* ignore */ }
    }
    preferOpus(pc);
    pc.onicecandidate = (e) => {
      if (peer.closed || !e.candidate) return;
      sendSignal(id, {
        k: 'ice',
        c: e.candidate.candidate,
        m: e.candidate.sdpMid,
        i: e.candidate.sdpMLineIndex,
      });
    };
    pc.ontrack = (e) => {
      if (peer.closed) return;
      const stream = (e.streams && e.streams[0]) || (e.track ? new MediaStream([e.track]) : null);
      if (stream) attachRemoteStream(peer, stream);
      syncUI();
    };
    pc.oniceconnectionstatechange = () => {
      if (peer.closed) return;
      const st = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed') {
        dropPeer(id);
      } else if (st === 'connected' || st === 'completed') {
        syncUI();
      }
    };
    if (initiator) {
      try {
        const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: false });
        if (peer.closed || peers.get(id) !== peer) return null;
        await pc.setLocalDescription(offer);
        sendSignal(id, { k: 'off', sdp: offer.sdp, scope });
      } catch (_) {
        dropPeer(id);
        return null;
      }
    }
    return peer;
  }

  function syncPeers() {
    if (!enabled || typeof Lobby === 'undefined' || !Lobby.conn || Lobby.role === 'spec') return;
    const selfId = myPid();
    if (!selfId) return;
    const list = Array.isArray(Lobby.players) ? Lobby.players : [];
    const activeIds = new Set();
    for (const p of list) {
      if (!p || !p.pid || p.pid === selfId || p.disconnected) continue;
      activeIds.add(p.pid);
      if (!peers.has(p.pid)) {
        if (selfId < p.pid) {
          void createPeerConn(p.pid, true);
        } else {
          sendSignal(p.pid, { k: 'state', ready: 1, scope });
        }
      }
    }
    for (const pid of Array.from(peers.keys())) {
      if (!activeIds.has(pid)) dropPeer(pid);
    }
    refreshAudioRouting();
  }

  async function onSignal(from, m) {
    const pid = Number(from) || 0;
    if (!pid || !m || typeof m !== 'object') return;
    if (m.k === 'state') {
      const st = { ready: !!m.ready, scope: m.scope === 'all' ? 'all' : 'team' };
      remoteStates.set(pid, st);
      const existing = peers.get(pid);
      if (existing) existing.remoteScope = st.scope;
      if (!st.ready) {
        dropPeer(pid);
        return;
      }
      if (enabled && !peers.has(pid) && myPid() > 0 && myPid() < pid) {
        void createPeerConn(pid, true);
      }
      refreshAudioRouting();
      return;
    }
    if (!enabled || !hasRtcSupport()) return;
    if (m.k === 'off') {
      remoteStates.set(pid, { ready: true, scope: m.scope === 'all' ? 'all' : 'team' });
      const peer = await createPeerConn(pid, false);
      if (!peer || peer.closed || !peer.pc) return;
      try {
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
        await flushVoiceIce(peer);
        const ans = await peer.pc.createAnswer();
        if (peer.closed || peers.get(pid) !== peer) return;
        await peer.pc.setLocalDescription(ans);
        sendSignal(pid, { k: 'ans', sdp: ans.sdp, scope });
      } catch (_) {
        dropPeer(pid);
      }
      return;
    }
    const peer = peers.get(pid);
    if (!peer || peer.closed || !peer.pc) return;
    if (m.k === 'ans') {
      if (m.scope === 'all' || m.scope === 'team') peer.remoteScope = m.scope;
      try {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
        await flushVoiceIce(peer);
      } catch (_) {
        dropPeer(pid);
      }
      refreshAudioRouting();
    } else if (m.k === 'ice') {
      const cand = { candidate: m.c, sdpMid: m.m, sdpMLineIndex: m.i };
      if (peer.pc.remoteDescription) {
        try { await peer.pc.addIceCandidate(cand); } catch (_) { /* ignore */ }
      } else {
        peer.iceQ.push(cand);
      }
    }
  }

  async function enable() {
    if (enabled) return true;
    if (typeof Lobby !== 'undefined' && Lobby.role === 'spec') {
      lastError = '观战席暂不支持语音通话';
      syncUI();
      return false;
    }
    if (!hasRtcSupport() || typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      lastError = '当前浏览器不支持 WebRTC 麦克风语音';
      syncUI();
      return false;
    }
    lastError = '';
    try {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch (err) {
      lastError = (err && err.name === 'NotAllowedError') ? '麦克风权限被拒绝，请在浏览器地址栏允许访问' : '无法打开麦克风设备';
      syncUI();
      if (typeof Lobby !== 'undefined' && Lobby.status) Lobby.status(lastError, true);
      return false;
    }
    enabled = true;
    pttActive = false;
    applyLocalMicGate();
    const ctx = ensureAudioCtx();
    if (ctx && typeof ctx.createMediaStreamSource === 'function') {
      try {
        localSource = ctx.createMediaStreamSource(localStream);
        localAnalyser = ctx.createAnalyser();
        localAnalyser.fftSize = 256;
        localAnalyser.smoothingTimeConstant = 0.65;
        localBuf = new Uint8Array(localAnalyser.fftSize);
        localSource.connect(localAnalyser);
      } catch (_) {
        localSource = null;
        localAnalyser = null;
        localBuf = null;
      }
    }
    startSpeakingPoll();
    syncPeers();
    syncUI();
    return true;
  }

  function disconnectAll() {
    const wasEnabled = enabled;
    enabled = false;
    pttActive = false;
    isSpeaking = false;
    lastError = '';
    if (wasEnabled) broadcastVoiceState(false);
    stopSpeakingPoll();
    for (const pid of Array.from(peers.keys())) {
      dropPeer(pid);
    }
    peers.clear();
    remoteStates.clear();
    speakingPids.clear();
    if (localSource) {
      try { localSource.disconnect(); } catch (_) { /* ignore */ }
      localSource = null;
    }
    localAnalyser = null;
    localBuf = null;
    if (localStream) {
      for (const track of localStream.getTracks()) {
        try { track.stop(); } catch (_) { /* ignore */ }
      }
      localStream = null;
    }
    syncUI();
  }

  async function toggle() {
    if (enabled) {
      disconnectAll();
      return false;
    }
    return enable();
  }

  function setMode(nextMode) {
    mode = nextMode === 'open' ? 'open' : 'ptt';
    if (mode === 'open') pttActive = false;
    applyLocalMicGate();
    syncUI();
    return mode;
  }

  function setScope(nextScope) {
    scope = nextScope === 'all' ? 'all' : 'team';
    if (enabled) broadcastVoiceState(true);
    refreshAudioRouting();
    return scope;
  }

  function setPttActive(down) {
    const next = !!down;
    if (pttActive === next) return;
    pttActive = next;
    applyLocalMicGate();
    if (enabled && mode === 'ptt') {
      const selfId = myPid();
      if (pttActive) {
        isSpeaking = true;
        if (selfId) speakingPids.add(selfId);
      } else {
        isSpeaking = false;
        if (selfId) speakingPids.delete(selfId);
      }
      syncUI();
    }
  }

  function toggleMutePeer(pid) {
    const id = Number(pid) || 0;
    if (!id) return false;
    if (mutedPeers.has(id)) mutedPeers.delete(id);
    else mutedPeers.add(id);
    refreshAudioRouting();
    return mutedPeers.has(id);
  }

  function isPeerMuted(pid) {
    return mutedPeers.has(Number(pid) || 0);
  }

  function isPeerSpeaking(pid) {
    return speakingPids.has(Number(pid) || 0);
  }

  function syncUI() {
    const toggleBtn = $('lbVoiceToggle');
    const modeBtn = $('lbVoiceMode');
    const scopeBtn = $('lbVoiceScope');
    const statusEl = $('lbVoiceStatus');
    if (toggleBtn) {
      toggleBtn.classList.toggle('on', enabled);
      toggleBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      toggleBtn.textContent = enabled ? '关闭语音' : '开启麦克风';
    }
    if (modeBtn) {
      modeBtn.classList.toggle('on', enabled && mode === 'open');
      modeBtn.textContent = mode === 'open' ? '自由麦' : '按键说话 (V)';
    }
    if (scopeBtn) {
      scopeBtn.classList.toggle('on', scope === 'all');
      scopeBtn.textContent = scope === 'all' ? '全员语音' : '队内语音';
    }
    if (statusEl) {
      if (lastError) {
        statusEl.textContent = lastError;
      } else if (!enabled) {
        statusEl.textContent = '语音已关闭（默认静音）';
      } else if (isSpeaking) {
        statusEl.textContent = `正在通话 (${scope === 'all' ? '全员' : '队内'}) · 已连接 ${peers.size} 人`;
      } else if (mode === 'open') {
        statusEl.textContent = `自由麦已开启 (${scope === 'all' ? '全员' : '队内'}) · 已连接 ${peers.size} 人`;
      } else {
        statusEl.textContent = `按住 V 键通话 (${scope === 'all' ? '全员' : '队内'}) · 已连接 ${peers.size} 人`;
      }
    }
  }

  return {
    get enabled() { return enabled; },
    get mode() { return mode; },
    get scope() { return scope; },
    get pttActive() { return pttActive; },
    get isSpeaking() { return isSpeaking; },
    get speakingPids() { return speakingPids; },
    enable,
    toggle,
    setMode,
    setScope,
    setPttActive,
    toggleMutePeer,
    isPeerMuted,
    isPeerSpeaking,
    syncPeers,
    dropPeer,
    onSignal,
    refreshAudioRouting,
    disconnectAll,
    syncUI,
  };
})();

function esc(s) {
  if (typeof escHtml === 'function') return escHtml(s);
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
