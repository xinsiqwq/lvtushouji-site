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
const NET_SLOTS = ['primary', 'secondary', 'knife', 'nade', 'c4', 'zeus'];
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
  'fire',
  'steamPuff',
  'zeusArc',
]);

const FALLBACK_ICE_SERVERS = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.miwifi.com:3478',
      'stun:stun.chat.bilibili.com:3478',
      'stun:stun.qq.com:3478',
    ],
  },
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
  const metaJson = JSON.stringify({ sq: packet.sq, ht: packet.ht, m: packet.m, M: packet.M });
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
  return { from: fromPid, msg: { t: 's', sq: meta.sq, ht: meta.ht, m: meta.m, A, M: meta.M } };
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
    try {
      if (this.roomCode) this.reconnectToken = sessionStorage.getItem('sandstorm_rc_' + this.roomCode) || '';
    } catch (e) { /* ignore */ }
    this.onmsg = null;
    this.onclose = null;
    this.ontransport = null;
    this.onstatus = null;
    this.isPeerActive = null;

    this.peers = new Map();       // pid -> { pid, pc, fast, rel, fastOpen, relOpen, transport, iceQ, discTimer, retryTimer, closed }
    this.hostPid = 0;             // 加入者记录房主 pid
    this.transport = 'ws';        // 加入者当前有效链路：'p2p' | 'turn' | 'ws'

    this._pingTimer = null;
    this._reconnTimer = null;
    this._reconnAttempt = 0;
    this._intentionalClose = false;
    this._wsDead = false;
    this._lastP2pSetKey = '';
  }

  clearReconnectToken() {
    this.reconnectToken = '';
    try {
      if (this.roomCode) sessionStorage.removeItem('sandstorm_rc_' + this.roomCode);
    } catch (e) { /* ignore */ }
  }

  open(role, name) {
    this.role = role;
    this.name = name;
    this._intentionalClose = false;
    this._wsDead = false;
    this._reconnAttempt = 0;
    this._lastP2pSetKey = '';
    return this._openSocket(role, name, 8000);
  }

  _openSocket(role, name, timeoutMs) {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        const wsUrl = role === 'spec' && !this.url.includes('role=spec')
          ? this.url + (this.url.includes('?') ? '&' : '?') + 'role=spec'
          : this.url;
        ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
      } catch (e) { reject(new Error('无法连接：' + e.message)); return; }
      this.ws = ws;
      let done = false;
      const fail = (msg) => { if (!done) { done = true; reject(new Error(msg)); } };
      const timer = setTimeout(() => {
        fail('连接云端房间超时，请检查网络后重试');
        try { ws.close(); } catch (e) { /* ignore */ }
      }, timeoutMs);

      ws.onopen = () => {
        const hello = { t: 'hello', role, name };
        if (this.reconnectToken && role === 'guest') hello.reconnectToken = this.reconnectToken;
        ws.send(JSON.stringify(hello));
      };
      ws.onerror = () => fail('无法连接云端房间，请确认房间号有效或稍后重试');
      ws.onclose = (ev) => {
        clearTimeout(timer);
        this._stopPing();
        if (!done) {
          fail((ev && ev.reason) || '与云端房间的连接已断开');
          return;
        }
        if (this.ws === ws) this.ws = null;
        // 4001 = 服务端/管理员强制关闭房间：立即切断全部 P2P 通道并退出对局，禁止借 P2P 绕过
        if (ev && ev.code === 4001) {
          this._intentionalClose = true;
          this.clearReconnectToken();
          if (this.onstatus) this.onstatus(ev.reason || '房间已被管理员关闭', true);
          this._fireCloseOnce();
          return;
        }
        if (!this._intentionalClose) {
          this._handleUnexpectedWsClose();
        }
      };
      ws.onmessage = (e) => {
        const s = e.data;
        if (s instanceof ArrayBuffer || ArrayBuffer.isView(s)) {
          const decoded = decodeBinaryPoseFrame(s);
          if (decoded && this.onmsg) this.onmsg(decoded.from, decoded.msg);
          return;
        }
        if (typeof s !== 'string' || s === '__pong__') return;
        const i = s.indexOf('|');
        if (i < 1) return;
        const from = Number(s.slice(0, i));
        let m;
        try { m = JSON.parse(s.slice(i + 1)); } catch (err) { return; }
        if (!done) {
          if (from === 0 && m.t === 'welcome') {
            done = true;
            clearTimeout(timer);
            this.id = m.id;
            this.role = m.role;
            this.archiveToken = typeof m.archiveToken === 'string' ? m.archiveToken : '';
            this.turnToken = typeof m.turnToken === 'string' ? m.turnToken : '';
            if (this.role === 'guest' && typeof m.reconnectToken === 'string' && m.reconnectToken) {
              this.reconnectToken = m.reconnectToken;
              try {
                if (this.roomCode) sessionStorage.setItem('sandstorm_rc_' + this.roomCode, m.reconnectToken);
              } catch (err) { /* ignore */ }
            }
            this._reconnAttempt = 0;
            this._wsDead = false;
            this._lastP2pSetKey = '';
            this._startPing();
            // 拿到房间专属 turnToken 后后台预热 TURN/ICE，避免未授权调用回落 STUN-only
            if (this.role !== 'spec' && this.turnToken) {
              fetchIceServers(this.roomCode, this.turnToken);
            }
            if (this.role === 'host') this._syncP2pSet(true);
            resolve(m);
          } else if (from === 0 && m.t === 'error') {
            fail(m.msg);
            ws.close();
          }
          return;
        }
        if (from === 0 && m && m.t === 'error') {
          if (this.onstatus) this.onstatus(m.msg || '房间发生异常', true);
          if (m.code === 'room_closed') {
            this._intentionalClose = true;
            this.clearReconnectToken();
            try { ws.close(1000, 'room_closed'); } catch (err) { /* ignore */ }
            this._fireCloseOnce();
          }
          return;
        }
        if (m && m.t === 'rtc') {
          this._onRtcSignal(from, m);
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

  _fireCloseOnce() {
    const cb = this.onclose;
    this.onclose = null;
    this.resetPeers();
    if (cb) cb();
  }

  _checkGhostClose() {
    if (this._wsDead && !this._intentionalClose && !this.ok && !this.hasAnyP2P()) {
      this._fireCloseOnce();
    }
  }

  _handleUnexpectedWsClose() {
    if (this._reconnTimer) return;
    if (this._reconnAttempt >= NET_MAX_RECONNECT) {
      this._wsDead = true;
      // 如果已有活跃 P2P 通道，暂不打断当前对局；若后续全部 P2P 也断开，_checkGhostClose 会立即干净回调 onclose
      if (this.hasAnyP2P()) {
        if (this.onstatus) this.onstatus('云端信令暂时断开，P2P 直连保持中…', false);
        return;
      }
      this._fireCloseOnce();
      return;
    }
    const attempt = ++this._reconnAttempt;
    const delay = Math.min(4000, 1000 * Math.pow(2, attempt - 1));
    if (this.onstatus) {
      this.onstatus(`网络波动，正在自动重连云端通道 (${attempt}/${NET_MAX_RECONNECT})…`, false);
    }
    this._reconnTimer = setTimeout(() => {
      this._reconnTimer = null;
      if (this._intentionalClose) return;
      this._openSocket(this.role || 'guest', this.name || '火星特勤', 6000)
        .then((welcome) => {
          if (this._intentionalClose) {
            if (this.ws) try { this.ws.close(); } catch (e) { /* ignore */ }
            return;
          }
          if (this.onstatus) this.onstatus('云端通道已恢复连接', false);
          if (this.onmsg) this.onmsg(0, { t: '_reconnected', welcome });
        })
        .catch(() => {
          if (!this._intentionalClose) this._handleUnexpectedWsClose();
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
    if (!p || p.closed || (!p.fastOpen && !p.relOpen)) return 'ws';
    return p.transport || 'p2p';
  }

  p2pCounts() {
    let total = 0, direct = 0, turn = 0;
    for (const p of this.peers.values()) {
      if (p.closed) continue;
      total++;
      if (p.fastOpen || p.relOpen) {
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
    this.wsSendTo(0, { t: 'p2p_set', pids });
  }

  _notifyTransport() {
    if (this.role === 'guest') {
      const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
      this.transport = (p && !p.closed && (p.fastOpen || p.relOpen)) ? (p.transport || 'p2p') : 'ws';
    }
    if (this.role === 'host') this._syncP2pSet(false);
    if (this.ontransport) this.ontransport();
  }

  async _getIceConfig() {
    try {
      const servers = await Promise.race([
        fetchIceServers(this.roomCode, this.turnToken),
        new Promise((resolve) => setTimeout(() => resolve(FALLBACK_ICE_SERVERS), 1500)),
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
      iceQ: [], discTimer: null, retryTimer: null, closed: false,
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
      this.resetPeers();
      const peer = {
        pid: from, pc: null, fast: null, rel: null,
        fastOpen: false, relOpen: false, transport: 'ws',
        iceQ: [], discTimer: null, retryTimer: null, closed: false,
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
    pc.onicecandidate = (ev) => {
      if (!ev.candidate || peer.closed || peer.pc !== pc) return;
      const msg = { t: 'rtc', k: 'ice', c: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate };
      if (isHost) this.wsSendTo(peer.pid, msg);
      else this.wsSend(msg);
    };
    pc.onconnectionstatechange = () => {
      if (peer.closed || peer.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        if (peer.discTimer) { clearTimeout(peer.discTimer); peer.discTimer = null; }
        this._probePeerTransport(peer);
      } else if (st === 'disconnected') {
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
        peer.fastOpen = false;
        peer.relOpen = false;
        peer.transport = 'ws';
        this._notifyTransport();
        if (isHost) this.dropPeer(peer.pid);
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
      this._probePeerTransport(peer);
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
    ch.onmessage = (ev) => {
      if (peer.closed) return;
      const data = ev.data;
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const decoded = decodeBinaryPoseFrame(data);
        if (decoded && this.onmsg) this.onmsg(peer.pid, decoded.msg);
        return;
      }
      if (typeof Blob !== 'undefined' && data instanceof Blob && typeof data.arrayBuffer === 'function') {
        data.arrayBuffer().then((buf) => {
          if (peer.closed) return;
          const decoded = decodeBinaryPoseFrame(buf);
          if (decoded && this.onmsg) this.onmsg(peer.pid, decoded.msg);
        }).catch(() => { /* ignore */ });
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
        const lc = cands.get(chosenPair.localCandidateId);
        const rc = cands.get(chosenPair.remoteCandidateId);
        const isRelay = (lc && lc.candidateType === 'relay') || (rc && rc.candidateType === 'relay');
        peer.transport = isRelay ? 'turn' : 'p2p';
        this._notifyTransport();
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
  send(obj) {
    const json = JSON.stringify(obj);
    const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
    if (p && !p.closed && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 65536) {
      try { p.rel.send(json); return; } catch (e) { /* fallback to WS */ }
    }
    if (this.ok) this.ws.send(json);
  }

  // 加入者 → 房主（低延迟不可靠 UDP 优先，用于高频输入 & Ping）
  sendFast(obj) {
    const json = JSON.stringify(obj);
    const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
    if (p && !p.closed && p.fastOpen && p.fast && p.fast.readyState === 'open' && p.fast.bufferedAmount < 32768) {
      try { p.fast.send(json); return; } catch (e) { /* fallback */ }
    }
    if (p && !p.closed && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 32768) {
      try { p.rel.send(json); return; } catch (e) { /* fallback */ }
    }
    if (this.ok) this.ws.send(json);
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
const NET_RADIO_IDS = new Set(['follow', 'hold', 'goA', 'goB', 'backup', 'drop']);

class NetHost {
  constructor(conn) {
    this.conn = conn; this.host = true; this.client = false;
    this.g = null; this.evq = []; this.n = 0; this.snapSeq = 0;
    this._lastScoreCT = -1; this._lastScoreT = -1;
    this._lastStateHash = ''; this._stateForceTick = 0;
  }
  attach(g) {
    this.g = g;
    this._lastScoreCT = -1;
    this._lastScoreT = -1;
    this._lastStateHash = '';
    this._stateForceTick = 0;
  }
  detach() { this.g = null; }
  remotes() { return this.g ? this.g.actors.filter((a) => a.remote) : []; }
  byPid(pid) { return this.g && this.g.actors.find((a) => a.remote && a.pid === pid); }
  hasSpectators() { return typeof Lobby !== 'undefined' && Array.isArray(Lobby.spectators) && Lobby.spectators.length > 0; }
  forceStateSync() { this._lastStateHash = ''; this._stateForceTick = 0; }

  emit(ev) { if (!this.g) return; ev.ht = r3(this.g.time); this.evq.push(ev); }
  tell(a, msg) { if (a && a.remote) this.conn.sendTo(a.pid, msg); }

  sendSyncTo(pid, forceWs) {
    const g = this.g;
    if (!g || !this.conn || !pid) return;
    this.conn.sendTo(pid, { t: 'ro', list: this.roster() }, forceWs);
    this.conn.sendTo(pid, { t: 'st', S: g.actors.map((a) => this.encodeState(a)) }, forceWs);
    if (typeof g.worldSnapshot === 'function') {
      const snap = g.worldSnapshot();
      if (snap) this.conn.sendTo(pid, { t: 'worldInit', snap }, forceWs);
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
    // pi / sync 必须在角色校验前放行，确保只读观战席也能测 RTT 并触发初始世界快照同步
    if (m.t === 'pi') {
      if (typeof m.c === 'number' && Number.isFinite(m.c)) {
        this.conn.sendToFast(pid, { t: 'po', c: m.c });
      }
      return;
    }
    if (m.t === 'sync') {
      this.sendSyncTo(pid, !this.conn.isPeerP2P(pid));
      this.rosterDirty = true;
      this.forceStateSync();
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
      if (
        !Array.isArray(m.c) || m.c.length < 2 ||
        !Array.isArray(m.p) || m.p.length < 3 ||
        !Array.isArray(m.v) || m.v.length < 3 ||
        !Number.isFinite(Number(m.c[0])) || !Number.isFinite(Number(m.c[1]))
      ) return;
      // UDP 乱序去重 + 3 包滚动边缘冗余恢复（连丢 2 个 UDP 包也不吞开枪/跳跃/切枪/换弹）
      if (typeof m.sq === 'number' && Number.isFinite(m.sq)) {
        if (a._lastInSq != null && m.sq <= a._lastInSq) return;
        const gap = a._lastInSq != null ? m.sq - a._lastInSq : 1;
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
      a.inq.push(m);
      const maxQ = (a.ping != null && a.ping > 110) ? 5 : 3;
      while (a.inq.length > maxQ) {
        const old = a.inq.shift(), nx = a.inq[0];
        nx.e = (Number(nx.e) || 0) | (Number(old.e) || 0);
        if (!nx.sr && old.sr) nx.sr = old.sr;
      }
      if (typeof m.rtt === 'number' && Number.isFinite(m.rtt)) a.ping = clamp(m.rtt, 0, 2000);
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
      if (g.mode && g.mode.id === 'knife_arena' && typeof m.id === 'string' && typeof g.mode.equipMelee === 'function') {
        g.mode.equipMelee(a, m.id);
        this.forceStateSync();
      }
    } else if (
      m.t === 'ping' &&
      Array.isArray(m.o) && m.o.length === 3 &&
      Array.isArray(m.d) && m.d.length === 3 &&
      m.o.every((n) => Number.isFinite(Number(n))) &&
      m.d.every((n) => Number.isFinite(Number(n))) &&
      g.placePing
    ) {
      g.placePing(a, vn(m.o.map(Number), new THREE.Vector3()), vn(m.d.map(Number), new THREE.Vector3()));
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
      const evPacket = { t: 'ev', ht: r3(g.time), ev: this.evq };
      if (hasPerPlayerEv) evPacket.pe = pe;
      this.conn.broadcastGame(JSON.stringify(evPacket), false, remPids, null, { hasSpecs });
      this.evq = [];
    }

    // 2. 低频/变更状态包（武器/弹匣/金钱/KD/皮肤等）：仅变化时或每 0.5s 走可靠通道发一次
    if (this.n >= this._stateForceTick || this.n % 4 === 0) {
      const stArr = g.actors.map((a) => this.encodeState(a));
      const stJson = JSON.stringify({ t: 'st', S: stArr });
      if (stJson !== this._lastStateHash || this.n >= this._stateForceTick) {
        this._lastStateHash = stJson;
        this._stateForceTick = this.n + 64; // 最慢每 0.5s 保底同步一次
        this.conn.broadcastGame(stJson, false, remPids, null, { hasSpecs });
      }
    }

    // 3. 高频位姿快照：按链路独立发包频次（P2P 玩家 42.7Hz 二进制 0x01；WS 玩家 + 观战 32Hz 单帧 0x02）
    const p2pPids = [];
    const wsPids = [];
    for (const pid of remPids) {
      if (this.conn.isPeerP2P(pid)) p2pPids.push(pid);
      else wsPids.push(pid);
    }
    const sendP2P = p2pPids.length > 0 && (this.n % NET_SNAP_EVERY_P2P === 0);
    const sendWS = (wsPids.length > 0 || hasSpecs) && (this.n % NET_SNAP_EVERY_WS === 0);
    if (!sendP2P && !sendWS) return;

    const B = md.bomb;
    const M = {};
    for (const a of rem) {
      M[a.pid] = {
        rp: r2(a.recoilP), ry: r2(a.recoilY), pp: r2(a.punchP), py: r2(a.punchY), ap: r2(a.aimPunchP), ay: r2(a.aimPunchY),
        vm: r2(a.velMod), pt: r2(a.plantT), dt: r2(a.defuseT || 0), ri: r2(a.recoilIdx), fi: r2(a.fireInacc), zt: r2(Math.min(a.zoomT, 9)),
        cb: md.canBuy && md.canBuy(a) ? 1 : 0, bt: md.buyTimeLeft ? Math.ceil(md.buyTimeLeft(a)) : 0,
      };
    }
    const posePacket = {
      t: 's',
      sq: ++this.snapSeq,
      ht: r3(g.time),
      m: {
        ph: md.phase,
        sc: [md.score.CT, md.score.T],
        tl: md.timeLeft ? r2(md.timeLeft()) : null,
        rd: md.round || 0,
        fr: g.frozen ? 1 : 0,
        ov: g.over ? 1 : 0,
        ia: g.infiniteAmmo ? 1 : 0,
        b: B ? {
          d: B.dropped ? 1 : 0, p: B.planted ? 1 : 0, x: nv(B.pos), y: r3(B.yaw || 0),
          e: B.exploded ? 1 : 0, f: B.defused ? 1 : 0,
          st: B.site || '', tm: B.timer != null ? r2(B.timer) : null,
        } : null,
      },
      A: g.actors.map((a) => this.encodePose(a)),
      M,
    };
    if (sendP2P) this.conn.broadcastGame(null, true, p2pPids, posePacket, { p2pOnly: true });
    if (sendWS) this.conn.broadcastGame(null, true, wsPids, posePacket, { wsOnly: true, hasSpecs });
  }

  // 紧凑高频位姿编码（14 个数值，spawnSeq 统一 uint8 截断与二进制帧完全一致）
  encodePose(a) {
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
      ((a.scoped & 3) << 11);
    return [
      a.id, fl,
      r3(a.pos.x), r3(a.pos.y), r3(a.pos.z),
      r2(a.vel.x), r2(a.vel.y), r2(a.vel.z),
      r3(a.yaw), r3(a.pitch),
      r2(a.duckAmt), r2(a.slideAmt),
      Math.max(0, Math.ceil(a.hp)), (a.spawnSeq || 0) & 0xff,
    ];
  }

  // 变更触发的低频状态编码（武器/弹匣/护甲/金钱/统计/皮肤/挂件/磨损/生化/大头同步）
  encodeState(a) {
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
    ];
  }

  roster() {
    return this.g.actors.map((a) => ({
      n: a.id, name: a.name, team: a.team, bot: a.isBot ? 1 : 0,
      pid: a.isPlayer ? this.conn.id : a.remote ? a.pid : 0,
      ping: a.ping == null ? null : a.ping,
      userId: a.userId || '',
      rankId: a.rankId || '',
      verified: a.verified ? 1 : 0,
    }));
  }
  sendRoster() {
    this.rosterDirty = false;
    if (!this.g) return;
    const remPids = this.remotes().map((a) => a.pid);
    const hasSpecs = this.hasSpectators();
    if (!remPids.length && !hasSpecs) return;
    this.conn.broadcastGame(JSON.stringify({ t: 'ro', list: this.roster() }), false, remPids, null, { hasSpecs });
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
  goA: '进攻 A 点',
  goB: '进攻 B 点',
  backup: '需要支援',
  drop: '请求发枪',
};

class NetClient {
  constructor(conn, opts) {
    this.conn = conn; this.host = false; this.client = true;
    this.isSpectator = !!(opts && opts.spec);
    this.g = null; this.snaps = []; this.evq = []; this.pending = []; this.latest = null;
    this.off = null; this.rtt = null; this.jitterMs = 0; this.pingT = 0;
    this.byId = new Map(); this.me = null; this.drops = new Map();
    this.n = 0; this.inSeq = 0; this.lastSnapSq = 0; this.lastPh = null;
    this.recoil = null;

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

    // 客户端武器本地预测状态（消除开火/开镜/切枪/换弹/三连发/安拆包 1×RTT 延迟感）
    this._pNextFire = 0;
    this._pDrawEnd = 0;
    this._pBurstQ = 0;
    this._pBurstT = 0;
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
  }

  attach(g) {
    this.g = g; this.byId.clear(); this.drops.clear();
    this.resetPrediction();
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
      const origNextSpec = typeof g.nextSpectate === 'function' ? g.nextSpectate.bind(g) : null;
      g.nextSpectate = (dir) => {
        if (!this.isSpectator) return origNextSpec ? origNextSpec(dir) : undefined;
        const list = g.actors.filter((a) => a.alive && a !== g.player);
        if (!list.length) { g.viewTarget = null; return; }
        let i = list.indexOf(g.viewTarget);
        i = i < 0 ? 0 : (i + dir + list.length) % list.length;
        g.viewTarget = list[i];
      };
    }
    if (this.pending.length) {
      const q = this.pending.splice(0);
      for (const [f, msg] of q) this.onMessage(f, msg);
    }
    this.conn.send({ t: 'sync' });
  }
  detach() { this.g = null; }
  get myId() { return this.me ? this.me.id : -1; }
  now() { return performance.now() / 1000; }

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

  onMessage(from, m) {
    if (!this.g) { if (this.pending.length < 240) this.pending.push([from, m]); return; }
    if (m.t === 's') {
      // UDP 丢弃乱序旧快照
      if (typeof m.sq === 'number') {
        if (m.sq <= this.lastSnapSq) return;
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

      this.latest = m;
      this.snaps.push(m);
      while (this.snaps.length > 48) this.snaps.shift();

      // 兼容旧格式内联事件（如有）
      if (Array.isArray(m.ev) && m.ev.length) this._ingestEvents(m.ev);
      this.applySelf(m);
    } else if (m.t === 'st') {
      this.applyStatePacket(m.S);
    } else if (m.t === 'ev') {
      if (Array.isArray(m.ev) && m.ev.length) this._ingestEvents(m.ev);
      if (!this.isSpectator) {
        const myPe = m.pe && m.pe[this.conn.id];
        if (Array.isArray(myPe) && myPe.length) this._applySelfEvents(myPe);
      }
    } else if (m.t === 'ro') {
      this.roster(m.list);
    } else if (m.t === 'worldInit') {
      if (m.snap && typeof this.g.applyWorldSnapshot === 'function') {
        this.g.applyWorldSnapshot(m.snap);
      }
    } else if (m.t === 'ctr') {
      HUD.center(...m.a);
    } else if (m.t === 's2') {
      Sound.play(m.n, { vol: m.v });
    } else if (m.t === 'ob') {
      if (!this.isSpectator && this.g.player.alive) HUD.openBuy(this.g);
    } else if (m.t === 'po') {
      const sample = Math.max(1, Math.round(performance.now() - m.c));
      this.rtt = this.rtt == null ? sample : Math.round(this.rtt * 0.65 + sample * 0.35);
      if (typeof PerfDiag !== 'undefined' && typeof PerfDiag.recordNet === 'function') {
        try { PerfDiag.recordNet(this.rtt, 0); } catch (_) { /* ignore */ }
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

  _ingestEvents(list) {
    const myId = this.myId;
    for (const ev of list) {
      if (
        ev.a === myId || ev.v === myId || ev.k === myId || ev.s === myId ||
        (ev.t === 'zeus' && ev.id === myId) ||
        ev.t === 'clr' || ev.t === 'ping' || ev.t === 'fire' || ev.t === 'ext' || ev.t === 'radio' ||
        ev.t === 'brk' || ev.t === 'zombie_infect' || ev.t === 'zombie_supply' || ev.t === 'zombie_hero' || ev.t === 'zombie_rage'
      ) {
        this.event(ev);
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
      if (ev.t === 'fire' && this._consumePredQueue(this._predFireEvTimes)) continue;
      if (ev.t === 'draw' && now < this._predDrawUntil) continue;
      if (ev.t === 'reload' && now < this._predReloadUntil) continue;
      P.events.push(ev);
    }
  }

  // ---------------- 名单：建 / 删镜像角色 ----------------
  roster(list) {
    const g = this.g, seen = new Set();
    for (const r of list) {
      seen.add(r.n);
      let a = this.byId.get(r.n);
      if (!this.isSpectator && r.pid === this.conn.id) {
        a = g.player;
        if (this.me !== a || a.id !== r.n) {
          if (this.byId.get(a.id) === a) this.byId.delete(a.id);
          a.id = r.n; this.me = a; this.byId.set(r.n, a);
        }
        a.name = r.name;
      } else if (!a) {
        a = g.createMirror(r);
        a.id = r.n; this.byId.set(r.n, a);
      }
      a.name = r.name; a.isBot = !!r.bot; a.ping = r.ping;
      a.userId = typeof r.userId === 'string' ? r.userId : '';
      a.rankId = typeof r.rankId === 'string' ? r.rankId : '';
      a.verified = !!r.verified;
    }
    for (const [id, a] of this.byId) if (!seen.has(id) && a !== g.player) { g.removeActor(a); this.byId.delete(id); }
  }

  // ---------------- 低频/变更状态包（武器/弹药/护甲/金钱/统计/皮肤/Zeus/Decoy） ----------------
  applyStatePacket(rows) {
    if (!this.g || !Array.isArray(rows)) return;
    const g = this.g, P = g.player, md = g.mode;
    for (const st of rows) {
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
      if (md && md.id === 'armsrace') {
        const lastTier = ((md.ladder && md.ladder.length) || 12) - 1;
        a.overrideSkin = (a.arLevel || 0) >= lastTier ? 'gold' : null;
      }
      if (isMe && a.money > moneyBefore && !md.infiniteMoney) HUD.moneyFlash();
      this.syncInvFromState(a, st, isMe);
    }
  }

  syncInvFromState(a, st, isMe) {
    const g = this.g;
    const I = a.inv, v = st[9];
    const now = this.now();
    const slotInst = (cur, id, mag, res) => {
      if (!id) return null;
      const w = cur && cur.id === id ? cur : new WeaponInst(id);
      // 本地刚预测开枪时，避免旧快照让弹匣数字短暂回弹
      if (isMe && now < this._predMagUntil && this._predMagWid === id && cur && cur.id === id && mag > cur.mag) {
        w.reserve = res;
        return w;
      }
      w.mag = mag;
      w.reserve = res;
      return w;
    };
    I.primary = slotInst(I.primary, v[0], v[1], v[2]);
    I.secondary = slotInst(I.secondary, v[3], v[4], v[5]);
    if (I.knife.id !== v[6]) I.knife = new WeaponInst(v[6]);
    I.nades.he = v[7]; I.nades.flash = v[8]; I.nades.smoke = v[9];
    I.nades.molotov = v.length > 12 ? (v[12] || 0) : 0;
    I.nades.decoy = v.length > 13 ? (v[13] || 0) : 0;
    const hasZeus = v.length > 14 ? !!v[14] : false;
    I.zeus = hasZeus ? (I.zeus && I.zeus.id === 'zeus' ? I.zeus : new WeaponInst('zeus')) : null;
    I.c4 = !!v[10]; I.defuser = !!v[11];

    const slot = NET_SLOTS[st[8]] || 'knife', wid = st[7];
    const skinId = (typeof Skins !== 'undefined') ? Skins.byIndex(st[10] || 0) : 'default';

    // 如果客户端刚刚预测了切枪，在保护期内暂不回滚 slot/weapon
    if (isMe && now < this._predSlotUntil && a.weapon && a.slot !== slot) {
      return;
    }

    const prevWid = a.weapon ? a.weapon.id : '';
    let w = a.weapon;
    if (!w || w.id !== wid) {
      if (!wid) w = I.knife;
      else if (slot === 'primary' && I.primary && I.primary.id === wid) w = I.primary;
      else if (slot === 'secondary' && I.secondary && I.secondary.id === wid) w = I.secondary;
      else if (slot === 'knife' && I.knife.id === wid) w = I.knife;
      else if (slot === 'zeus' && I.zeus) w = I.zeus;
      else w = new WeaponInst(wid);
      a.weapon = w;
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
    const g = this.g, P = g.player, M = m.m;
    const me = (!this.isSpectator && (m.me || (m.M && m.M[this.conn.id]))) || null;
    const wasOver = !!g.over;
    g.frozen = !!M.fr; g.over = !!M.ov; g.infiniteAmmo = !!M.ia;
    const md = g.mode;
    md.phase = M.ph; md.score.CT = M.sc[0]; md.score.T = M.sc[1]; md.tl = M.tl;
    if (M.rd != null) md.round = M.rd;
    md.cb = !this.isSpectator && !!(me && me.cb);
    md.bt = !this.isSpectator && me ? me.bt : 0;
    md.syncBomb(M.b);

    // 终局翻转为 over 时，非观战加入端立即持久化个人生涯统计到 sandstorm_career_v1 并启动赛后 3D MVP 特写
    if (!wasOver && g.over) {
      if (!this.isSpectator && typeof g.recordCareerLocal === 'function') g.recordCareerLocal();
      if (typeof KillcamMVP !== 'undefined' && KillcamMVP.startMvpPodium) KillcamMVP.startMvpPodium(g);
    }

    if (M.ph === 'freeze' && this.lastPh !== 'freeze') {
      for (const a of g.actors) a.roundKills = 0;
      if (!this.isSpectator && P.alive && md.cb && Settings.data.autoOpenBuy !== false) HUD.openBuy(g);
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

    const row = this.me && m.A.find((x) => x[0] === P.id);
    if (!row) return;
    const fl = row[1];
    const team = (fl & 1) ? 'T' : 'CT';
    const alive = !!(fl & 2);
    const wasAlive = P.alive;
    if (team !== P.team) { P.team = team; g.resetModel(P, true); g.vm.setTeam(P.team); }

    if (!((P.maxHp || 100) > 255 && row[12] >= 255)) P.hp = row[12];
    P.helmet = !!(fl & 512);
    P.spottedT = (fl & 1024) ? g.time : -9;

    if ((row[13] & 0xff) !== (P.spawnSeq & 0xff)) {
      this.resetPrediction();
      if (alive) {
        P.spawnAt(new THREE.Vector3(row[2], row[3], row[4]), row[8]);
        P.spawnTime = g.time;
        HUD.hideDeath(); g.flashAmt = 0; g.deathT = 0;
      }
      P.spawnSeq = row[13] & 0xff;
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

    if (me) {
      this.recoil = me;
      P.velMod = me.vm; P.plantT = me.pt; P.defuseT = me.dt;
      if (now >= this._predRecoilUntil) {
        P.recoilIdx = me.ri; P.fireInacc = me.fi;
      }
      P.zoomT = me.zt;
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
        P.scoped = 0;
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

    if (P.team === 'CT' && B && B.planted && !B.defused && !B.exploded && g.mode.phase === 'live') {
      const dx = P.pos.x - B.pos.x, dz = P.pos.z - B.pos.z;
      const inRange = c.use && P.onGround && (dx * dx + dz * dz < 1.6 * 1.6) && Math.abs(P.pos.y - B.pos.y) < 1.2;
      if (inRange) {
        if (!P.defusing) { P.defusing = true; this._predDefuseUntil = wallNow + grace; }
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

    // 3. 本地开镜预测（支持 AUG / SG 553 一档光学红点镜，以及狙击枪按住开镜倍率切换）
    if (def.scope && !P.reloading) {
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

    // 4. 本地换弹预测（含空匣自动换弹与霰弹枪中断装填）
    const trigger = w.burst ? c.attackPressed : (def.auto ? c.attack : c.attackPressed);
    if (trigger && P.reloading && def.shellReload && w.mag > 0 && now >= this._pNextFire && !g.frozen && !g.noFire) {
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
    const canFire = !P.reloading && this._pBurstQ === 0 && now >= this._pNextFire &&
      P.sprintRecover <= 0 && !P.sprinting && !g.frozen && !g.noFire && !g.over;
    if (trigger && canFire) {
      if (w.mag > 0) {
        if (w.burst) {
          this._predictFireOnce(now, true);
          this._pBurstQ = Math.min(2, w.mag);
          if (this._pBurstQ > 0) this._pBurstT = 0.055;
          else this._pNextFire = now + (def.id === 'glock' ? 0.34 : 0.28);
        } else {
          this._predictFireOnce(now, false);
        }
      } else if (c.attackPressed) {
        Sound.play('dry', { vol: 0.5 });
        this._pNextFire = now + 0.2;
      }
    }
  }

  _predictFireOnce(now, isBurst) {
    const g = this.g, P = g.player, w = P.weapon, def = w.def;
    const wallNow = this.now();
    w.mag = Math.max(0, w.mag - 1);
    this._pNextFire = now + def.cycle;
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
    const pellets = def.pellets || 1;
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
    P.punchP += def.viewKick[0] * scMul * rand(0.9, 1.15);
    const kickYaw = rand(-1, 1) * def.viewKick[1] * scMul;
    P.punchY += kickYaw;
    P.punchR = (P.punchR || 0) + (kickYaw * 0.65 + rand(-0.35, 0.45) * def.viewKick[0] * scMul * 0.45);
    this._predRecoilUntil = wallNow + Math.max(0.28, this._graceSec());
    // 仅栓动狙击枪开火后自动退出开镜；连狙(SCAR-20)与 AUG/SG553/P90/Vector 光学镜保持开镜连射
    if (def.scope && def.type === 'sniper' && !def.autoSniper && P.scoped) {
      P.scoped = 0;
      this._predScopeUntil = wallNow + this._graceSec();
    }
    if (def.dualWield) P.dualHand = P.dualHand ? 0 : 1;

    g.weaponFired(P, def);
    P.events.push({ t: 'fire', id: def.id, empty: w.mag === 0, hand: P.dualHand || 0 });
    this._predShotTimes.push(wallNow);
    this._predFireEvTimes.push(wallNow);
    void isBurst;
  }

  // ---------------- 每帧：处理延迟事件，自适应插值 + 短时外推其他角色 ----------------
  update(dt) {
    const g = this.g; if (!g || !this.latest) return;
    const P = g.player, t = this.renderT();
    while (this.evq.length && this.evq[0].ht <= t) this.event(this.evq.shift());
    if (this.evq.length > 400) this.evq.splice(0, this.evq.length - 400);

    // 找包住渲染时刻的两帧快照（修复 t < S[0].ht 时错误配对 [0, last] 的边界 bug）
    const S = this.snaps;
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

    const rows0 = new Map(s0.A.map((r) => [r[0], r]));
    for (const r1 of s1.A) {
      const a = this.byId.get(r1[0]);
      if (!a || (!this.isSpectator && a === P)) continue;
      let r0 = rows0.get(r1[0]);
      if (!r0 || r0[13] !== r1[13]) r0 = r1;      // 中间重生过：不跨越插值
      this.applyMirror(a, r0, r1, k, extrapDt, dt);
    }

    // 最新快照的血量/发现标记同步（供计分板/观战 HUD）
    for (const r of this.latest.A) {
      const a = this.byId.get(r[0]);
      if (a && (this.isSpectator || a !== P)) {
        const fl = r[1];
        if (!((a.maxHp || 100) > 255 && r[12] >= 255)) a.hp = r[12];
        a.helmet = !!(fl & 512);
        a.spottedT = (fl & 1024) ? g.time : -9;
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

    // 观战视角维护（房间观战席支持 LMB/RMB 自由切换 CT/T 全员并自动同步雷达阵营与 1P 后坐衰减）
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
      P.recoilP += (R.rp - P.recoilP) * f; P.recoilY += (R.ry - P.recoilY) * f;
      P.punchP += (R.pp - P.punchP) * f; P.punchY += (R.py - P.punchY) * f;
      P.aimPunchP += (R.ap - P.aimPunchP) * f; P.aimPunchY += (R.ay - P.aimPunchY) * f;
    } else if (!this.isSpectator && R) {
      // 受击画面抖动（aimPunch）始终即时响应房主数据
      const f = 1 - Math.exp(-dt * 45);
      P.aimPunchP += (R.ap - P.aimPunchP) * f;
      P.aimPunchY += (R.ay - P.aimPunchY) * f;
    }

    this.pingT -= dt;
    if (this.pingT <= 0) {
      this.pingT = 1.5;
      this.conn.sendFast({ t: 'pi', c: performance.now() });
    }
    P.ping = this.rtt;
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
    const g = this.g, P = g.player, A = (id) => this.byId.get(id);
    switch (ev.t) {
      case 'shot': {
        const a = A(ev.a), def = WEAPONS[ev.w];
        if (!a || !def) break;
        // 若为自己刚才已本地预测过的开火，跳过重复枪声/曳光
        if (!this.isSpectator && ev.a === this.myId && this._consumePredQueue(this._predShotTimes)) break;
        g.weaponFired(a, def);
        // 所有远端开火必须传 { visualOnly: true }：避免未命中时客户端本地飙假血
        const vis = { visualOnly: true };
        if (Array.isArray(ev.ds)) { for (let i = 0; i < ev.ds.length; i++) g.fireBullet(a, vn(ev.o), vn(ev.ds[i]), def, { visualOnly: true, pelletIdx: i }); }
        else g.fireBullet(a, vn(ev.o), vn(ev.d), def, vis);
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
        if (ev.n === 'beep' && g.mode && typeof g.mode.pulseBombLight === 'function') {
          g.mode.pulseBombLight();
        }
        if (!this.isSpectator && ev.s != null && ev.s === this.myId) {
          if (!NET_SELF_LOCAL.test(ev.n)) Sound.play(ev.n, { vol: ev.o.pv != null ? ev.o.pv : 0.5 });
          break;
        }
        g.playAt(ev.n, vn(ev.p), ev.o);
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
          if (ev.g === 'head') Sound.play(P.helmet && ev.ar ? 'hs_helmet' : 'hs_flesh', { vol: 0.4 });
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
          if (HUD.batchHitmarker) {
            HUD.batchHitmarker(isHs, isKill, (hs) => {
              if (hs) { Sound.play(isArmored ? 'hs_helmet' : 'hs_flesh', { vol: 0.84 }); Sound.play('hs_dink', { vol: 0.56 }); }
              else Sound.play('hit_body', { vol: 0.62 });
            });
          } else {
            if (isHs) { Sound.play(isArmored ? 'hs_helmet' : 'hs_flesh', { vol: 0.84 }); Sound.play('hs_dink', { vol: 0.56 }); }
            else Sound.play('hit_body', { vol: 0.62 });
            HUD.hitmarker(isKill, isHs);
          }
        }
        break;
      }
      case 'kill': {
        const v = A(ev.v), k = A(ev.k);
        if (!v) break;
        const assister = ev.as != null
          ? (typeof ev.as === 'number' ? A(ev.as) : ev.as)
          : (ev.assister != null ? (typeof ev.assister === 'number' ? A(ev.assister) : ev.assister) : null);
        HUD.killfeed({
          killer: k && k !== v ? k : null,
          victim: v,
          weapon: ev.w,
          hs: !!ev.hs,
          wallbang: !!ev.wb,
          noscope: !!ev.ns || !!ev.noscope,
          air: !!ev.air,
          smoke: !!ev.smk || !!ev.smoke,
          blind: !!ev.bld || !!ev.bl || !!ev.blind,
          assister,
          flashAssist: !!ev.fa || !!ev.flashAssist,
          mine: !this.isSpectator && (ev.k === this.myId || ev.v === this.myId || (assister && assister.id === this.myId)),
        });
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
            if (g.mode.id !== 'range' && typeof StatTrak !== 'undefined' && StatTrak.recordKill) StatTrak.recordKill(ev.wid);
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
        const mdl = Models.thirdPerson(ev.c4 ? 'c4' : ev.w, (!ev.c4 && typeof Skins !== 'undefined' && ev.sk != null) ? Skins.byIndex(ev.sk) : 'default');
        g.scene.add(mdl.group);
        const d = { inst: ev.c4 ? null : new WeaponInst(ev.w), c4: !!ev.c4, mesh: mdl.group, pos: vn(ev.p), vel: vn(ev.v), ry: ev.ry, spin: ev.sp, rest: false, t: 0, owner: null, nid: ev.n };
        g.drops.push(d); this.drops.set(ev.n, d);
        break;
      }
      case 'undrop': {
        const d = this.drops.get(ev.n);
        if (d) {
          this.drops.delete(ev.n); g.scene.remove(d.mesh);
          if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(d.mesh);
          const i = g.drops.indexOf(d); if (i >= 0) g.drops.splice(i, 1);
        }
        break;
      }
      case 'nade': { const a = A(ev.a); if (a) g.spawnGrenade(ev.id, vn(ev.p), vn(ev.v), a); break; }
      case 'fire': {
        const pos = vn(ev.p, new THREE.Vector3());
        g.playAt('moly_break', pos, { vol: 1.25, ref: 7, roll: 0.9, rev: 0.4, net: false });
        if (Effects.fire) Effects.fire(pos, 7.5, 3.3);
        break;
      }
      case 'ext': {
        const pos = vn(ev.p, new THREE.Vector3());
        const cnt = Effects.extinguishFiresNear ? Effects.extinguishFiresNear(pos, 4.4) : 0;
        if (ev.f === 1) {
          // 燃烧弹直接落入烟雾团内（尚未生火）：始终喷出浓密蒸汽并播放灭火音效
          if (Effects.steamPuff) Effects.steamPuff(pos, 2.6);
          g.playAt('fire_extinguish', pos, { vol: 1.1, ref: 6, roll: 0.9, rev: 0.25, net: false });
        } else if (cnt > 0) {
          g.playAt('fire_extinguish', pos, { vol: 1.15, ref: 6, roll: 0.9, rev: 0.25, net: false });
        }
        break;
      }
      case 'ping': {
        const team = ev.tm ? 'T' : 'CT';
        const viewTeam = (g.viewTarget || P).team;
        if ((team === viewTeam || this.isSpectator) && g.addPing) g.addPing({ pos: vn(ev.p, new THREE.Vector3()), team, label: ev.l || '', danger: !!ev.dg, by: ev.by || '' });
        break;
      }
      case 'clr':
        g.clearRoundFx(); this.drops.clear();
        for (const a of g.actors) { a.roundKills = 0; if (a.dmgTo) a.dmgTo.clear(); if (a.dmgFrom) a.dmgFrom.clear(); }
        break;
      case 'c4x': g.c4Fx(vn(ev.p)); break;
      case 'brk': {
        if (ev.id && g.world && typeof g.world.syncBrokenBreakables === 'function') {
          g.world.syncBrokenBreakables([ev.id], false);
        }
        const pt = Array.isArray(ev.p) ? vn(ev.p, new THREE.Vector3()) : null;
        const nn = Array.isArray(ev.n) ? vn(ev.n, new THREE.Vector3()) : new THREE.Vector3(0, 1, 0);
        if (pt && typeof Effects !== 'undefined' && Effects.shatter) Effects.shatter(pt, ev.k || 'glass', nn);
        if (pt) {
          const sName = ev.k === 'vent' ? 'imp_metal' : (Sound && Sound.has && Sound.has('glass_break') ? 'glass_break' : 'imp_ice');
          g.playAt(sName, pt, { vol: 1.0, ref: 5, maxDist: 40, net: false });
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
    if (this.isSpectator) return;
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
    if (!hasEdge && (this.n % NET_INPUT_EVERY !== 0)) return;

    const e = this._accEdge;
    const sr = this._accSlot;
    this._accEdge = 0;
    this._accSlot = null;

    const m = {
      t: 'in',
      sq: ++this.inSeq,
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
    if (this.inSeq % 64 === 0 && this.rtt != null) m.rtt = this.rtt;
    this.conn.sendFast(m);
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
    }[id] || '爆破竞技';
    this.infiniteMoney = id === 'tdm' || id === 'ffa' || id === 'armsrace' || id === 'zombie' || id === 'parkour' || id === 'knife_arena';
    this.showMoney = id !== 'retake' && id !== 'armsrace' && id !== 'zombie' && id !== 'parkour' && id !== 'knife_arena';
    const isSpec = !!(g && (g.spectatorOnly || (g.net && g.net.isSpectator)));
    this.spectateAllowed = isSpec || id === 'comp' || id === 'wingman' || id === 'retake' || id === 'zombie';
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
    this.score = { CT: 0, T: 0 }; this.phase = 'live'; this.bomb = null; this.tl = null; this.cb = false; this.bt = 0;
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
  timeLeft() { return this.tl; }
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
    if (this.bomb && this.bomb.planted && !this.bomb.exploded && !this.bomb.defused && this.bomb.timer != null) {
      this.bomb.timer = Math.max(0, this.bomb.timer - dt);
    }
  }
  syncBomb(b) {
    if (!b) { this.bomb = null; this.clearMesh(); return; }
    const B = this.bomb || (this.bomb = { pos: new THREE.Vector3(), timer: 40, site: '' });
    B.dropped = !!b.d; B.planted = !!b.p; B.exploded = !!b.e; B.defused = !!b.f; vn(b.x, B.pos);
    if (b.st) B.site = b.st;
    if (b.tm != null) B.timer = b.tm;
    if (B.planted && !this.bombMesh) {
      const m = this.g.bombModel(B.pos, b.y);
      this.bombMesh = m.group;
      this.bombLight = m.light || null;
      this._bombLedT = 0;
    }
    if (B.exploded && this.bombMesh) this.bombMesh.visible = false;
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
const VALID_LOBBY_MODES = ['comp', 'wingman', 'tdm', 'ffa', 'armsrace', 'retake', 'zombie', 'parkour', 'knife_arena'];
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
  const base = fallback || { mode: 'comp', diff: 'normal', size: 5, map: 'dust', ff: false, lowGrav: false, mutators: [], coopMode: false, presetId: '' };
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = VALID_LOBBY_MODES.includes(src.mode) ? src.mode : (VALID_LOBBY_MODES.includes(base.mode) ? base.mode : 'comp');
  const mutators = normLobbyMutators(src.mutators !== undefined ? src.mutators : base.mutators);
  const rawSize = Number(src.size !== undefined ? src.size : base.size);
  const size = mode === 'wingman' ? 2 : clamp(Number.isFinite(rawSize) ? Math.round(rawSize) : 5, 1, 5);
  const lowGrav = mutators.includes('scout') ? true : !!(src.lowGrav !== undefined ? src.lowGrav : base.lowGrav);
  const coopMode = !!(src.coopMode !== undefined ? src.coopMode : base.coopMode);
  const rawPreset = src.presetId !== undefined ? src.presetId : base.presetId;
  const presetId = typeof rawPreset === 'string' ? rawPreset.trim().slice(0, 64) : '';
  return {
    mode,
    diff: ['easy', 'normal', 'hard', 'cosmic'].includes(src.diff) ? src.diff : (base.diff || 'normal'),
    size,
    map: typeof src.map === 'string' && src.map ? src.map : (base.map || 'dust'),
    ff: !!(src.ff !== undefined ? src.ff : base.ff),
    lowGrav,
    mutators,
    coopMode,
    presetId,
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
  },
  isRankedStandard: true,
  coopCheckpoints: [],
  roomPresets: [],
  friendsList: [],
  inGame: false, hostIn: false, hostGame: false,
  ctx: null, busy: false,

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
      r && r.map ? String(r.map) : '',
      r && r.mode ? String(r.mode) : '',
      Number(r && r.humanCount) || 0,
      Number(r && r.maxHumans) || 0,
      !!(r && r.inGame),
      Number(r && r.scoreCT) || 0,
      Number(r && r.scoreT) || 0,
      r && (r.hostName || r.name) ? String(r.hostName || r.name) : '',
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
    $('lbCode').addEventListener('input', () => {
      const clean = normalizeRoomCode($('lbCode').value);
      if ($('lbCode').value !== clean) $('lbCode').value = clean;
    });
    $('lbCode').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.joinRoom($('lbCode').value); }
    });
    $('btnNet').addEventListener('click', () => this.open());
    $('lbBack').addEventListener('click', () => this.close());
    $('lbHost').addEventListener('click', () => this.createRoom());
    $('lbJoin').addEventListener('click', () => this.joinRoom($('lbCode').value));
    $('lbRefresh').addEventListener('click', () => this.refreshPublicRooms({ manual: true }));
    $('lbCopyCode').addEventListener('click', () => this.copyRoomCode());
    $('lbCopyLink').addEventListener('click', () => this.copyInviteLink());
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
    $('lbLeave').addEventListener('click', () => this.disconnect());
    $('lbStart').addEventListener('click', () => this.hostStart());
    $('lbJoinGame').addEventListener('click', () => this.conn && this.role === 'guest' && this.conn.send({ t: 'join' }));
    $('lbPublicList').addEventListener('click', (e) => {
      const specBtn = e.target.closest('[data-spec-code]');
      if (specBtn) {
        const code = normalizeRoomCode(specBtn.dataset.specCode);
        if (code.length === 6) {
          $('lbCode').value = code;
          this.joinRoom(code, 'spec');
        }
        return;
      }
      const btn = e.target.closest('[data-join-code]');
      if (!btn || btn.disabled) return;
      const code = normalizeRoomCode(btn.dataset.joinCode);
      if (code.length === 6) {
        $('lbCode').value = code;
        this.joinRoom(code, 'guest');
      }
    });
    const applyLobbyOptBtn = (b) => {
      if (!b || this.role !== 'host') return;
      const k = b.dataset.k, v = b.dataset.v;
      if (k === 'mut') {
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
        if (this.opts.mode === 'wingman') this.opts.size = 2;
      } else if (k === 'size') {
        if (this.opts.mode === 'wingman') return;
        this.opts.size = clamp(Number(v) || 5, 1, 5);
      } else if (k === 'ff' || k === 'lowGrav' || k === 'coopMode') {
        this.opts[k] = v === '1';
      } else {
        this.opts[k] = v;
      }
      this.opts = normLobbyOpts(this.opts);
      Sound.play('ui_click'); this.broadcast(); this.render();
    };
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
    $('lbPlayers').addEventListener('click', (e) => {
      if (this.role === 'spec') return;
      const b = e.target.closest('[data-team]'); if (!b) return;
      const pid = Number(b.dataset.pid), team = b.dataset.team;
      if (this.role === 'host') { const p = this.players.find((x) => x.pid === pid); if (p) { p.team = team; this.rememberTeams(); this.broadcast(); this.render(); } }
      else if (this.conn && pid === this.conn.id) this.conn.send({ t: 'team', team });
      Sound.play('ui_click');
    });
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
          Engine.opts = Object.assign({}, Engine.opts, { mode: 'parkour', map: targetMap, weeklyMode: true, weeklyEvent: ev });
          void Engine.startGame({ opts: Engine.opts });
        }
      } else if (e.data.type === 'sandstorm:launch-preset') {
        const preset = e.data.preset && typeof e.data.preset === 'object' ? e.data.preset : null;
        if (preset) {
          this.applyPreset(preset);
          this.open();
          if (!this.conn) void this.createRoom();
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
  open() {
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('联机对战需先登录账号（不重载当前 3D 战场）', () => this._openAfterAuth());
      return;
    }
    this._openAfterAuth();
  },
  openWithRoom(code, role) {
    const clean = normalizeRoomCode(code);
    const joinRole = role === 'spec' ? 'spec' : 'guest';
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      if (clean.length === 6) SandstormAccount.pendingJoinRoom = clean;
      SandstormAccount.requireAuth('加入云端联机房间需先登录账号（登录后自动连接）', () => {
        SandstormAccount.pendingJoinRoom = '';
        this.openWithRoom(clean, joinRole);
      });
      return;
    }
    this._openAfterAuth();
    if (clean.length === 6) {
      $('lbCode').value = clean;
      this.joinRoom(clean, joinRole);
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
      let actionsHtml = '';
      if (full) {
        actionsHtml = `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="mini primary" data-spec-code="${esc(r.code)}">进入观战</button></div>`;
      } else if (isLive) {
        actionsHtml = `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="mini" data-spec-code="${esc(r.code)}">进入观战</button><button type="button" class="mini primary" data-join-code="${esc(r.code)}">加入</button></div>`;
      } else {
        actionsHtml = `<button type="button" class="mini primary" data-join-code="${esc(r.code)}">加入</button>`;
      }
      return `<div class="lbpub-item"><div class="lbpub-meta"><span class="lbpub-code">${esc(r.code)}</span><span class="lbpub-name">${esc(r.hostName || r.name || '沙暴房间')}</span><span class="lbpub-sub">${esc(mapLabel)} · ${modeLabel} · ${Number(r.humanCount) || 0}/${Number(r.maxHumans) || 10}${scoreText}</span><span class="lbpub-state${isLive ? ' live' : ''}">${stateText}</span></div>${actionsHtml}</div>`;
    }).join('');
  },

  async createRoom() {
    if (this.conn || this.busy) return;
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('创建云端联机房间需先登录账号', () => this.createRoom());
      return;
    }
    this.busy = true;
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
    };
    const mode = modeMap[this.opts.mode] || 'elimination';
    const mapId = this.opts.map || 'dust';
    const effSize = this.opts.mode === 'wingman' ? 2 : clamp(Number(this.opts.size) || 5, 1, 5);
    const maxHumans = this.opts.mode === 'wingman' ? 4 : Math.max(2, Math.min(10, effSize * 2));
    const botCount = Math.max(0, Math.min(10, effSize * 2 - 1));
    const botDifficulty = this.opts.diff === 'easy'
      ? 'rookie'
      : (this.opts.diff === 'hard' || this.opts.diff === 'cosmic') ? 'commander' : 'veteran';
    const regionLabel = REGION_LABELS[this.region] || this.region || '亚太';
    this.status(`正在分配 ${regionLabel} 云端 6 位房间码…`);
    let code = '';
    try {
      const csrf = typeof SandstormAccount !== 'undefined' ? await SandstormAccount.ensureCsrfToken() : '';
      const res = await fetch('/api/arena/rooms', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify({
          name: (name + ' 的沙暴战局').slice(0, 28),
          hostName: name,
          mode,
          mapId,
          mutators: this.opts.mutators || [],
          coopMode: !!this.opts.coopMode,
          ...(this.opts.presetId ? { presetId: this.opts.presetId } : {}),
          region: this.region,
          isPublic,
          maxHumans,
          botCount,
          botDifficulty,
        }),
      });
      if (res.status === 401 && typeof SandstormAccount !== 'undefined') {
        this.busy = false;
        SandstormAccount.requireAuth('登录状态已失效，请重新登录后创建房间', () => this.createRoom());
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.code) {
        throw new Error(data.error || '创建云端房间失败');
      }
      code = normalizeRoomCode(data.code);
      if (code.length !== 6) throw new Error('服务端返回的房间码格式异常');
    } catch (e) {
      this.busy = false;
      this.status(e && e.message ? e.message : '创建云端房间失败', true);
      return;
    }

    this.status('房间 ' + code + ' 已就绪，正在建立低延迟联机通道…');
    const conn = new NetConn(this.wsUrlForCode(code, 'host'));
    let hostWelcome = null;
    try {
      hostWelcome = await conn.open('host', name);
    } catch (e) {
      this.busy = false;
      this.status(e && e.message ? e.message : '连接房间失败', true);
      return;
    }
    this.busy = false;
    this.clearGracePeers();
    const verifiedName = (hostWelcome && hostWelcome.name) || name;
    const myRankId = (hostWelcome && hostWelcome.rankId) ||
      (typeof SandstormAccount !== 'undefined' ? SandstormAccount.getMyRankProgress().rank.id : 'private');
    const myUserId = (hostWelcome && hostWelcome.userId) ||
      (typeof SandstormAccount !== 'undefined' ? SandstormAccount.getUserId() : '');
    this.conn = conn; this.role = 'host'; this.roomCode = code; this.name = verifiedName; this.hostIn = true; this.hostGame = false;
    this.isRankedStandard = hostWelcome && hostWelcome.isRankedStandard === false ? false : (!this.opts.presetId && !this.opts.coopMode && (!this.opts.mutators || this.opts.mutators.length === 0));
    this.coopCheckpoints = Array.isArray(hostWelcome && hostWelcome.coopCheckpoints) ? hostWelcome.coopCheckpoints.slice() : [];
    this.spectators = [];
    this.stopPublicPoll();
    conn.isPeerActive = (pid) => this.players.some((p) => p.pid === pid && !p.disconnected);
    conn.onmsg = (from, m) => this.onMessage(from, m);
    conn.onclose = () => this.lost('与云端房间的连接已断开');
    conn.ontransport = () => this.render();
    conn.onstatus = (s, err) => this.status(s, err);
    this.players = [{
      pid: conn.id,
      name: verifiedName,
      team: Engine.opts.team || 'CT',
      host: true,
      userId: myUserId,
      rankId: myRankId,
      verified: Boolean(myUserId || (hostWelcome && hostWelcome.verified)),
    }];
    this.rememberTeams();
    this.ctx = null;
    this.notifyParentRoom(code);
    conn._syncP2pSet(true);
    this.broadcast();
    this.status(`云端房间 ${code} 已开启（自动启用 WebRTC P2P 直连），分享房号或邀请直链即可开黑`);
    this.render();
  },

  async joinRoom(rawCode, role = 'guest') {
    if (this.conn || this.busy) return;
    if (typeof SandstormAccount !== 'undefined' && !SandstormAccount.isAuthenticated()) {
      SandstormAccount.requireAuth('加入云端联机房间需先登录账号', () => this.joinRoom(rawCode, role));
      return;
    }
    const code = normalizeRoomCode(rawCode);
    if (code.length !== 6) {
      this.status('请输入完整的 6 位房间码', true);
      return;
    }
    const joinRole = role === 'spec' ? 'spec' : 'guest';
    this.busy = true;
    Sound.init(); Sound.play('ui_click');
    const name = this.myName();
    this.status(joinRole === 'spec' ? `正在以观战模式连接房间 ${code}…` : `正在加入云端房间 ${code}…`);
    const conn = new NetConn(this.wsUrlForCode(code, joinRole));
    let welcome = null;
    try {
      welcome = await conn.open(joinRole, name);
      this.hostIn = !!(welcome && welcome.host);
    } catch (e) {
      this.busy = false;
      let errMsg = (e && e.message) ? e.message : '加入房间失败，请核对 6 位房间码';
      if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.fetchRoomInviteStatus === 'function') {
        const st = await SandstormAccount.fetchRoomInviteStatus(code);
        if (st && st.valid === false && st.reason === 'expired_or_closed') {
          errMsg = `房间 ${code} 邀请已过期或房间已关闭`;
        }
      }
      this.status(errMsg, true);
      return;
    }
    this.busy = false;
    this.clearGracePeers();
    const verifiedName = (welcome && welcome.name) || name;
    this.conn = conn; this.role = joinRole; this.roomCode = code; this.name = verifiedName; this.hostGame = false;
    this.isRankedStandard = welcome && welcome.isRankedStandard === false ? false : true;
    if (welcome && typeof welcome.coopMode === 'boolean') this.opts.coopMode = welcome.coopMode;
    if (welcome && typeof welcome.presetId === 'string') this.opts.presetId = welcome.presetId;
    this.coopCheckpoints = Array.isArray(welcome && welcome.coopCheckpoints) ? welcome.coopCheckpoints.slice() : [];
    this.players = [];
    this.spectators = [];
    this.stopPublicPoll();
    conn.onmsg = (from, m) => this.onMessage(from, m);
    conn.onclose = () => this.lost('与云端房间的连接已断开');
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
    this.abortInFlightGame();
    if (this.conn) this.conn.close();
    this.conn = null; this.role = null; this.roomCode = null;
    this.players = []; this.spectators = [];
    this.inGame = false; this.hostIn = false; this.hostGame = false; this.ctx = null; this.lastTeams = {};
    if (!silent) this.notifyParentRoom(null);
    this.status('');
    this.render();
    if (!silent) {
      this.refreshPublicRooms();
      if (!$('lobby').classList.contains('hidden')) this.startPublicPoll();
    } else {
      this.stopPublicPoll();
    }
  },
  lost(msg) {
    this.clearGracePeers();
    const wasGame = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
    this.conn = null; this.role = null; this.roomCode = null;
    this.players = []; this.spectators = [];
    this.inGame = false; this.hostIn = false; this.hostGame = false; this.ctx = null; this.lastTeams = {};
    this.notifyParentRoom(null);
    if (wasGame) { Engine.quitToMenu(true); this.open(); }
    this.status(msg, true); this.render();
    this.refreshPublicRooms();
    if (!$('lobby').classList.contains('hidden')) this.startPublicPoll();
  },

  onMessage(from, m) {
    if (from === 0 && m.t === '_reconnected') {
      if (this.role === 'guest' && this.conn) {
        const rejoined = !!(m.welcome && m.welcome.rejoined);
        if (this.inGame) {
          if (rejoined) {
            // 8 秒宽限期内无感重连成功：保持对局并立即请求权威快照 + 同步外观
            this.conn.send({ t: 'sync' });
            this.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
          } else {
            // 无法恢复旧会话：先安全销毁 Game 循环，再重置大厅状态，彻底杜绝僵尸对局
            Engine.quitToMenu(true);
            this.inGame = false;
            this.ctx = null;
            this.open();
            this.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
            this.status('重连窗口已过期，已回到房间候场', true);
          }
        } else {
          this.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
        }
      } else if (this.role === 'spec' && this.conn) {
        if (this.inGame) this.conn.send({ t: 'sync' });
      } else if (this.role === 'host' && this.conn) {
        this.conn._syncP2pSet(true);
        this.broadcast();
      }
      return;
    }
    if (this.role === 'host') return this.hostMsg(from, m);
    return this.guestMsg(from, m);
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
        this.rememberTeams();
        this.broadcast(); this.render();
      } else if (m.t === 'leave') {
        if (this.conn) this.conn.dropPeer(m.id);
        const player = this.players.find((x) => x.pid === m.id);
        if (!player) {
          this.broadcast(); this.render();
          return;
        }
        // 8.5 秒断线宽限窗口：冻结角色并保留 K/D/经济/装备，等待 DO 触发 rejoin
        this.cancelGracePeer(m.id);
        player.disconnected = true;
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
            HUD.center('有玩家离开了对局', '', 2);
          }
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
            player = { pid: m.id, name: m.name || '玩家', team, knife: 'butterfly' };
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
      } else if (m.t === 'spec_join') {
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
          this.conn.sendTo(m.id, { t: 'start', opts: this.opts, teams, spec: true }, true);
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
      if (this.inGame && Engine.game) {
        if (typeof Engine.game.updateRemoteKnife === 'function') {
          Engine.game.updateRemoteKnife(from, p.knife);
        }
        const ra = Engine.game.actors.find((x) => x.remote && x.pid === from);
        if (ra) {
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
    if (m.t === 'team' && p && !this.inGame && (m.team === 'CT' || m.team === 'T')) { p.team = m.team; this.rememberTeams(); this.broadcast(); this.render(); return; }
    if (m.t === 'join' && p && this.inGame && !(Engine.game && Engine.game.actors.some((a) => a.remote && a.pid === from))) { this.addToGame(p); return; }
    if (m.t === 'bye') { if (this.inGame && Engine.game) Engine.game.removeRemote(from); return; }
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
      }, true);
    }
  },
  hostStart() {
    if (this.role !== 'host' || this.inGame) return;
    this.opts = normLobbyOpts(this.opts);
    const me = this.players[0];
    if (!me) return;
    const runConn = this.conn;
    const ctx = this.ctx = new NetHost(runConn);
    const humans = this.players.slice(1).map((p) => ({
      pid: p.pid,
      name: p.name,
      team: p.team,
      knife: p.knife,
      skins: p.skins,
      charms: p.charms,
      wear: p.wear,
      userId: p.userId || '',
      rankId: p.rankId || '',
      verified: Boolean(p.verified || p.userId),
    }));
    this.inGame = true;
    Engine.startGame({
      opts: Object.assign({}, this.opts, { team: me.team, name: me.name, humans, coopCheckpoints: this.coopCheckpoints.slice() }),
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
      const startMsg = { t: 'start', opts: this.opts, teams };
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
        if (snap) this.conn.sendTo('*', { t: 'worldInit', snap }, true);
      }
      this.broadcast();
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
      userId: p.userId || '',
      rankId: p.rankId || '',
      verified: Boolean(p.verified || p.userId),
    });
    const teams = {};
    for (const pl of this.players) teams[pl.pid] = pl.team;
    const forceWs = !this.conn.isPeerP2P(p.pid);
    this.conn.sendTo(p.pid, { t: 'start', opts: this.opts, team: p.team, teams }, forceWs);
    this.ctx.sendSyncTo(p.pid, forceWs);
    this.ctx.rosterDirty = true;
    this.ctx.forceStateSync();
  },
  // 对局结束 / 房主退出：通知所有人回大厅
  gameEnded() {
    if (this.role === 'host' && this.inGame) {
      this.inGame = false; this.ctx = null;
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
      if (m.t === 'hostleft') {
        this.rememberTeams();
        this.clearGracePeers();
        if (this.conn) this.conn.resetPeers();
        this.hostIn = false; this.hostGame = false; this.players = []; this.spectators = [];
        const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
        if (wasActive) { this.inGame = false; this.ctx = null; Engine.quitToMenu(true); this.open(); }
        this.status('原房主已离开，正在移交房间控制权…', true); this.render();
      } else if (m.t === 'promoted') {
        this.rememberTeams();
        this.clearGracePeers();
        const wasActive = this.inGame || (typeof Engine !== 'undefined' && (Engine._starting || !!(Engine.game && Engine.game.net)));
        if (wasActive) Engine.quitToMenu(true);
        this.role = 'host';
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
            disconnected: false,
            userId: peer.userId || '',
            rankId: peer.rankId || 'private',
            verified: Boolean(peer.verified || peer.userId),
          });
          if (this.conn) this.conn.connectPeer(peer.id);
        }
        this.players = nextPlayers;
        this.rememberTeams();
        $('menu').classList.add('hidden');
        $('lobby').classList.remove('hidden');
        this.stopPublicPoll();
        Sound.play('ui_click');
        if (this.conn) this.conn._syncP2pSet(true);
        this.broadcast();
        this.render();
        this.status(
          m.wasLive
            ? '原房主在对局中断开，你已自动接任新房主，可直接点击「开始对局」重开'
            : '原房主已离开，你已自动接任新房主',
        );
      } else if (m.t === 'hostup') {
        if (this.conn) this.conn.resetPeers();
        this.hostIn = true;
        // 房主迁移后，加入者自动重发刀型与涂装信息，让新房主恢复所有客端外观
        if (this.role === 'guest' && this.conn) {
          this.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins, charms: Settings.data.weaponCharms || {}, wear: Settings.data.weaponWear || {} });
        }
        this.status(m.name ? `房主已自动移交给 ${m.name}，正在同步大厅并重建 P2P…` : '房主已上线，等待同步大厅状态…');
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
    if (m.t === 'start') {
      if (this.inGame && this.ctx) return;
      const isSpec = this.role === 'spec' || !!m.spec;
      const myPid = this.conn ? this.conn.id : 0;
      let team = m.team || (m.teams && m.teams[myPid]) || '';
      if (!team && this.players.length) {
        const meInLobby = this.players.find((x) => x.pid === myPid);
        if (meInLobby) team = meInLobby.team;
      }
      this.opts = normLobbyOpts(Object.assign({}, this.opts, m.opts || {}), this.opts);
      const runConn = this.conn;
      const ctx = this.ctx = new NetClient(runConn, { spec: isSpec });
      this.inGame = true;
      Engine.startGame({
        opts: Object.assign({}, this.opts, m.opts || {}, {
          team: team || 'CT',
          name: this.name,
          spec: isSpec,
          spectatorOnly: isSpec,
          coopCheckpoints: this.coopCheckpoints.slice(),
        }),
        ctx,
      }).then(() => {
        if (!this.inGame || this.conn !== runConn || this.ctx !== ctx || !Engine.game || Engine.game.net !== ctx) {
          return;
        }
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
    $('lbConnect').classList.toggle('hidden', on);
    $('lbRoom').classList.toggle('hidden', !on);
    $('lbStart').classList.toggle('hidden', !host);
    $('lbJoinGame').classList.toggle('hidden', !(on && this.role === 'guest' && this.hostGame && !this.inGame));
    if (!on) { this.renderPublicRooms(); return; }
    if ($('lbRoomCode')) $('lbRoomCode').textContent = this.roomCode || '------';
    const O = this.opts = normLobbyOpts(this.opts);
    const muts = normLobbyMutators(O.mutators);
    const activeWepMut = muts.find((x) => x === 'pistol' || x === 'sniper' || x === 'scout') || '';
    const toggleMuts = new Set(['hsonly', 'nadefest', 'vampire', 'bighead', 'randomgun']);
    const seg = (k, list) => `<div class="opt"><label>${{ mode: '模式', map: '战术地图', mut: '玩法词条', diff: '机器人难度', size: '每队人数（空位补 AI）', ff: '友军伤害', lowGrav: '重力模式', coopMode: '协作房间' }[k]}</label><div class="seg${host ? '' : ' ro'}">${list.map(([v, l, extraCls]) => {
      let isOn = false;
      if (k === 'mut') {
        isOn = toggleMuts.has(v) ? muts.includes(v) : activeWepMut === v;
      } else {
        isOn = String(O[k] === true ? '1' : O[k] === false ? '0' : O[k]) === String(v);
      }
      const cls = [extraCls || '', isOn ? 'on' : ''].filter(Boolean).join(' ');
      return `<b data-k="${k}" data-v="${v}" class="${cls}" role="button"${host ? ' tabindex="0"' : ''} aria-pressed="${isOn ? 'true' : 'false'}">${l}</b>`;
    }).join('')}</div></div>`;
    const sizeHtml = O.mode === 'wingman'
      ? `<div class="opt"><label>每队人数（空位补 AI）</label><div class="seg ro"><b class="on">2v2 搭档固定</b></div></div>`
      : seg('size', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']]);
    $('lbOpts').innerHTML = seg('mode', [['comp', '5v5 爆破'], ['wingman', '2v2 搭档'], ['tdm', '团队死斗'], ['ffa', '自由混战'], ['armsrace', '军备竞赛'], ['retake', '残局回防'], ['zombie', '异变生化'], ['parkour', '身法跑酷'], ['knife_arena', '刀锋竞技']]) +
      seg('map', MapGen.MAPS.map((mp) => [mp.id, mp.name])) +
      seg('mut', [['', '标准'], ['pistol', '纯手枪'], ['sniper', '纯狙击'], ['scout', '飞天鸟狙'], ['hsonly', '仅限爆头', 'mut-hs'], ['nadefest', '无限高爆'], ['vampire', '嗜血狂暴'], ['bighead', '大头激战'], ['randomgun', '军火盲盒']]) +
      seg('diff', [['easy', '新兵'], ['normal', '老兵'], ['hard', '精英'], ['cosmic', '宇宙级']]) +
      sizeHtml +
      seg('ff', [[0, '关'], [1, '开']]) +
      seg('lowGrav', [[0, '标准'], [1, '火星 0.48g']]) +
      seg('coopMode', [[0, '竞技'], [1, '好友协作 (非排位)']]);

    const myPid = this.conn.id;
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
    const col = (team) => this.players.filter((p) => p.team === team).map((p) =>
      `<div class="lp${!spec && p.pid === myPid ? ' me' : ''}">${p.host ? '<i>房主</i>' : ''}${verOf(p)}${esc(p.name)}${rankOf(p)}${badgeOf(p)}${(!spec && (host || p.pid === myPid)) ? `<span class="sw" data-pid="${Number(p.pid) || 0}" data-team="${team === 'CT' ? 'T' : 'CT'}">换到 ${team === 'CT' ? 'T' : 'CT'}</span>` : ''}</div>`).join('') || '<div class="lp empty">（空位由 AI 补齐）</div>';
    const specBadgeHtml = this.spectators.length
      ? `<div style="grid-column:1/-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:6px;background:rgba(255,255,255,.04);font-size:12px;color:#b8c7d9"><span class="lp-net turn">观战席 ${this.spectators.length}</span><span>${this.spectators.map((s) => esc(s.name || '观战者')).join(' · ')}</span></div>`
      : '';
    $('lbPlayers').innerHTML = `<div class="lt ct"><h4>反恐精英 CT</h4>${col('CT')}</div><div class="lt t"><h4>恐怖分子 T</h4>${col('T')}</div>${specBadgeHtml}`;

    const specText = this.spectators.length > 0 ? ` · 观战席 ${this.spectators.length} 人` : '';
    const customTag = O.coopMode
      ? ' · 好友协作（检查点同步 / 不计标准天梯）'
      : (O.presetId || (O.mutators && O.mutators.length > 0) || this.isRankedStandard === false)
        ? ' · 自定义规则（不计标准天梯）'
        : '';
    if (host) {
      const cnt = this.conn.p2pCounts();
      const linkSummary = this.players.length > 1
        ? ` · P2P 直连 ${cnt.direct}/${this.players.length - 1}`
        : ' · 支持 WebRTC P2P 自动直连';
      $('lbRole').textContent = `你是房主（共 ${this.players.length} 名真人在线${linkSummary}${specText}${customTag}）· 分享上方 6 位房号或邀请好友即可实时联机`;
    } else if (spec) {
      $('lbRole').textContent = this.hostIn
        ? `你正在观战房间 ${this.roomCode || ''}（只读观战席 · 左/右键切换双方第一人称视角${specText}${customTag}）`
        : `已进入观战房间 ${this.roomCode || ''}，等待房主上线…`;
    } else if (this.hostIn) {
      const linkDesc = this.conn.transport === 'p2p'
        ? 'P2P 直连已就绪'
        : this.conn.transport === 'turn'
          ? 'TURN 加速通道已就绪'
          : '云端中继已就绪（后台尝试 P2P 直连）';
      $('lbRole').textContent = `已加入云端房间 ${this.roomCode || ''} · ${linkDesc}${specText}${customTag} · 对局设置由房主调整`;
    } else {
      $('lbRole').textContent = '已连接房间，等待房主上线…';
    }
    this.renderPresetAndFriendPickers();
  },
};
function esc(s) {
  if (typeof escHtml === 'function') return escHtml(s);
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
