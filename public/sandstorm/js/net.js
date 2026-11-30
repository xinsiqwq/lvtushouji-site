'use strict';
// ======================================================================
//  net.js —— WebRTC P2P DataChannel 优先 + Cloudflare Durable Objects 中继兜底
//    · 房主浏览器跑权威对局（机器人、命中、伤害、经济、C4、比分）
//    · 优先通过 DO WebSocket 交换 SDP/ICE 建立 WebRTC P2P 双通道：
//        - fast 通道（ordered:false, maxRetransmits:0）：UDP 语义，彻底消除 TCP 队头阻塞
//        - rel  通道（ordered:true）：可靠有序，承载击杀/伤害/掉枪/状态变更等关键事件
//      NAT 打洞失败自动无缝回落至 DO WebSocket，全程无感切换
//    · 协议动静分离：高频位姿快照（P2P 43Hz / WS 32Hz，14 字段）+ 变更触发/低频状态包 + 独立可靠事件包
//    · 加入端本地预测移动 + 开火/开镜/切枪/换弹零延迟反馈，房主侧 400ms 延迟补偿权威结算
// ======================================================================
const NET_SNAP_EVERY_P2P = 3;    // P2P UDP：每 3 tick（42.7Hz）发一次位姿快照
const NET_SNAP_EVERY_WS = 4;     // WS 中继：每 4 tick（32Hz）发一次位姿快照，降低跨洋拥塞
const NET_INPUT_EVERY = 2;       // 输入 64Hz 发送（按键按下沿立即触发，0ms 额外等待）
const NET_INTERP_MIN = 0.036;    // 自适应插值下限（秒）
const NET_INTERP_MAX = 0.16;     // 自适应插值上限（秒）
const NET_EXTRAP_MAX = 0.06;     // 短时丢包外推上限（秒）
const NET_REWIND_MAX = 0.40;     // 延迟补偿最多回溯 400ms
const NET_HIST_TICKS = 96;       // 房主保留 96 tick（750ms）位置历史
const NET_SLOTS = ['primary', 'secondary', 'knife', 'nade', 'c4'];
// 自己身上的这些声音由本机模拟产生，房主转发回来的同名声音要跳过
const NET_SELF_LOCAL = /^(step_|jump$|land$|slidemove$|magout$|magin$)/;
const NET_WS_PING_MS = 15_000;   // DO Hibernation 零计费保活心跳间隔
const NET_MAX_RECONNECT = 3;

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

function fetchIceServers(roomCode) {
  const code = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
  const cacheKey = code || '__anon__';
  const now = Date.now();
  if (_iceCache && _iceCache.key === cacheKey && now < _iceCache.expiresAt) {
    return Promise.resolve(_iceCache.servers);
  }
  if (_icePromise && _icePromise.key === cacheKey) return _icePromise.promise;
  const query = code ? '?room=' + encodeURIComponent(code) : '';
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
const fxDec = (x) => (x && x.V ? vn(x.V) : x);

const _binEnc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const _binDec = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

// Binary 64Hz pose snapshot codec (magic 0x01 + 2B targetPid + 0x53 'S' + 2B metaLen + metaJson + 1B actorCount + N * 40B pose)
function encodeBinaryPoseFrame(targetPid, packet) {
  if (!_binEnc || !packet || packet.t !== 's' || !Array.isArray(packet.A)) return null;
  const metaJson = JSON.stringify({ sq: packet.sq, ht: packet.ht, m: packet.m, M: packet.M });
  const metaBytes = _binEnc.encode(metaJson);
  const count = Math.min(255, packet.A.length);
  const totalBytes = 7 + metaBytes.byteLength + count * 40;
  const buf = new ArrayBuffer(totalBytes);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  u8[0] = 0x01;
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
  if (!_binDec || !(buf instanceof ArrayBuffer) || buf.byteLength < 7) return null;
  const u8 = new Uint8Array(buf);
  if (u8[0] !== 0x01 || u8[3] !== 0x53) return null;
  const fromPid = (u8[1] << 8) | u8[2];
  const dv = new DataView(buf);
  const metaLen = dv.getUint16(4, false);
  const count = u8[6];
  if (7 + metaLen + count * 40 > buf.byteLength) return null;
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
    this.reconnectToken = '';
    try {
      if (this.roomCode) this.reconnectToken = sessionStorage.getItem('sandstorm_rc_' + this.roomCode) || '';
    } catch (e) { /* ignore */ }
    this.onmsg = null;
    this.onclose = null;
    this.ontransport = null;
    this.onstatus = null;

    this.peers = new Map();       // pid -> { pid, pc, fast, rel, fastOpen, relOpen, transport, iceQ, discTimer, retryTimer }
    this.hostPid = 0;             // 加入者记录房主 pid
    this.transport = 'ws';        // 加入者当前有效链路：'p2p' | 'turn' | 'ws'

    this._pingTimer = null;
    this._reconnTimer = null;
    this._reconnAttempt = 0;
    this._intentionalClose = false;
  }

  open(role, name) {
    this.role = role;
    this.name = name;
    this._intentionalClose = false;
    this._reconnAttempt = 0;
    // 后台预热 ICE 配置，不阻塞 WS 建连
    fetchIceServers(this.roomCode);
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
        if (this.reconnectToken && role !== 'host') hello.reconnectToken = this.reconnectToken;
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
          this.resetPeers();
          if (this.onstatus) this.onstatus(ev.reason || '房间已被管理员关闭', true);
          if (this.onclose) this.onclose();
          return;
        }
        if (!this._intentionalClose) {
          this._handleUnexpectedWsClose();
        }
      };
      ws.onmessage = (e) => {
        const s = e.data;
        if (s instanceof ArrayBuffer) {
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
            if (typeof m.reconnectToken === 'string' && m.reconnectToken) {
              this.reconnectToken = m.reconnectToken;
              try {
                if (this.roomCode) sessionStorage.setItem('sandstorm_rc_' + this.roomCode, m.reconnectToken);
              } catch (err) { /* ignore */ }
            }
            this._reconnAttempt = 0;
            this._startPing();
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
            this.resetPeers();
            try { ws.close(1000, 'room_closed'); } catch (err) { /* ignore */ }
            if (this.onclose) this.onclose();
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

  _handleUnexpectedWsClose() {
    if (this._reconnTimer) return;
    if (this._reconnAttempt >= NET_MAX_RECONNECT) {
      // 如果已有活跃 P2P 通道，仅提示信令离线但暂不打断当前对局；否则回调断线
      if (this.hasAnyP2P()) {
        if (this.onstatus) this.onstatus('云端信令暂时断开，P2P 直连保持中…', false);
        return;
      }
      this.resetPeers();
      if (this.onclose) this.onclose();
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
      if (p.fastOpen || p.relOpen) return true;
    }
    return false;
  }

  isPeerP2P(pid) {
    const p = this.peers.get(pid);
    return !!(p && p.fastOpen);
  }

  peerTransport(pid) {
    const p = this.peers.get(pid);
    if (!p || (!p.fastOpen && !p.relOpen)) return 'ws';
    return p.transport || 'p2p';
  }

  p2pCounts() {
    let total = 0, direct = 0, turn = 0;
    for (const p of this.peers.values()) {
      total++;
      if (p.fastOpen || p.relOpen) {
        if (p.transport === 'turn') turn++;
        else direct++;
      }
    }
    return { total, direct, turn };
  }

  _notifyTransport() {
    if (this.role === 'guest') {
      const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
      this.transport = (p && (p.fastOpen || p.relOpen)) ? (p.transport || 'p2p') : 'ws';
    }
    if (this.ontransport) this.ontransport();
  }

  async _getIceConfig() {
    try {
      const servers = await Promise.race([
        fetchIceServers(this.roomCode),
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
    if (!hasRtcSupport() || !from) return;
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

  _bindPeerEvents(peer, isHost) {
    const pc = peer.pc;
    pc.onicecandidate = (ev) => {
      if (!ev.candidate || peer.closed) return;
      const msg = { t: 'rtc', k: 'ice', c: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate };
      if (isHost) this.wsSendTo(peer.pid, msg);
      else this.wsSend(msg);
    };
    pc.onconnectionstatechange = () => {
      if (peer.closed) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        if (peer.discTimer) { clearTimeout(peer.discTimer); peer.discTimer = null; }
        this._probePeerTransport(peer);
      } else if (st === 'disconnected') {
        if (!peer.discTimer) {
          peer.discTimer = setTimeout(() => {
            peer.discTimer = null;
            if (!peer.closed && pc.connectionState !== 'connected') {
              peer.fastOpen = false;
              peer.relOpen = false;
              peer.transport = 'ws';
              this._notifyTransport();
              if (isHost && this.ok) {
                const pid = peer.pid;
                this.dropPeer(pid);
                setTimeout(() => {
                  if (!this._intentionalClose && this.role === 'host' && this.ok) this.connectPeer(pid);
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
      }
    };
  }

  _bindChannel(peer, ch, kind) {
    peer[kind] = ch;
    ch.onopen = () => {
      if (peer.closed) return;
      if (kind === 'fast') peer.fastOpen = true;
      else peer.relOpen = true;
      if (peer.transport === 'ws') peer.transport = 'p2p';
      this._probePeerTransport(peer);
      this._notifyTransport();
    };
    ch.onclose = () => {
      if (kind === 'fast') peer.fastOpen = false;
      else peer.relOpen = false;
      if (!peer.fastOpen && !peer.relOpen) peer.transport = 'ws';
      this._notifyTransport();
    };
    ch.onerror = () => {
      if (kind === 'fast') peer.fastOpen = false;
      else peer.relOpen = false;
      if (!peer.fastOpen && !peer.relOpen) peer.transport = 'ws';
      this._notifyTransport();
    };
    ch.onmessage = (ev) => {
      if (peer.closed || typeof ev.data !== 'string') return;
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (this.onmsg) this.onmsg(peer.pid, m);
    };
  }

  _probePeerTransport(peer) {
    if (!peer.pc || typeof peer.pc.getStats !== 'function') return;
    peer.pc.getStats().then((stats) => {
      if (peer.closed) return;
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
    if (peer.discTimer) clearTimeout(peer.discTimer);
    if (peer.retryTimer) clearTimeout(peer.retryTimer);
    try { if (peer.fast) peer.fast.close(); } catch (e) { /* ignore */ }
    try { if (peer.rel) peer.rel.close(); } catch (e) { /* ignore */ }
    try { if (peer.pc) peer.pc.close(); } catch (e) { /* ignore */ }
    this._notifyTransport();
  }

  resetPeers() {
    for (const pid of Array.from(this.peers.keys())) this.dropPeer(pid);
    this.transport = 'ws';
  }

  // ---------------- 统一发送接口（自动选路：P2P 优先，WS 兜底） ----------------
  // 加入者 → 房主（可靠）
  send(obj) {
    const json = JSON.stringify(obj);
    const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
    if (p && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 65536) {
      try { p.rel.send(json); return; } catch (e) { /* fallback to WS */ }
    }
    if (this.ok) this.ws.send(json);
  }

  // 加入者 → 房主（低延迟不可靠 UDP 优先，用于高频输入 & Ping）
  sendFast(obj) {
    const json = JSON.stringify(obj);
    const p = this.hostPid ? this.peers.get(this.hostPid) : this.peers.values().next().value;
    if (p && p.fastOpen && p.fast && p.fast.readyState === 'open' && p.fast.bufferedAmount < 32768) {
      try { p.fast.send(json); return; } catch (e) { /* fallback */ }
    }
    if (p && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 32768) {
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
      this._broadcastSmart(json, false, null);
      return;
    }
    const p = this.peers.get(Number(to));
    if (p && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 65536) {
      try { p.rel.send(json); return; } catch (e) { /* fallback */ }
    }
    this.wsSendRaw(to, json);
  }

  // 房主 → 某人（高频不可靠通道，如 po 回包）
  sendToFast(to, obj) {
    const json = JSON.stringify(obj);
    const p = this.peers.get(Number(to));
    if (p && p.fastOpen && p.fast && p.fast.readyState === 'open' && p.fast.bufferedAmount < 32768) {
      try { p.fast.send(json); return; } catch (e) { /* fallback */ }
    }
    if (p && p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 32768) {
      try { p.rel.send(json); return; } catch (e) { /* fallback */ }
    }
    this.wsSendRaw(to, json);
  }

  // 房主向远端玩家列表智能广播（P2P 走 DataChannel，WS 兜底对高频 pose 自动使用 0x01 二进制帧）
  broadcastGame(json, unreliable, targetPids, binaryPoseObj) {
    this._broadcastSmart(json, unreliable, targetPids, binaryPoseObj);
  }

  _broadcastSmart(json, unreliable, targetPids, binaryPoseObj) {
    const pids = targetPids || Array.from(this.peers.keys());
    if (!pids.length) {
      const binFrame = binaryPoseObj ? encodeBinaryPoseFrame(0xffff, binaryPoseObj) : null;
      if (binFrame && this.ok) this.ws.send(binFrame);
      else this.wsSendRaw('*', json);
      return;
    }
    let sentP2P = 0;
    const wsFallback = [];
    for (const pid of pids) {
      const p = this.peers.get(pid);
      let ok = false;
      if (p) {
        if (unreliable && p.fastOpen && p.fast && p.fast.readyState === 'open' && p.fast.bufferedAmount < 65536) {
          try { p.fast.send(json); ok = true; } catch (e) { ok = false; }
        } else if (p.relOpen && p.rel && p.rel.readyState === 'open' && p.rel.bufferedAmount < 65536) {
          try { p.rel.send(json); ok = true; } catch (e) { ok = false; }
        }
      }
      if (ok) sentP2P++;
      else wsFallback.push(pid);
    }
    if (!wsFallback.length) return;
    if (sentP2P === 0) {
      const binFrame = binaryPoseObj ? encodeBinaryPoseFrame(0xffff, binaryPoseObj) : null;
      if (binFrame && this.ok) this.ws.send(binFrame);
      else this.wsSendRaw('*', json);
    } else {
      for (const pid of wsFallback) {
        const binFrame = binaryPoseObj ? encodeBinaryPoseFrame(pid, binaryPoseObj) : null;
        if (binFrame && this.ok) this.ws.send(binFrame);
        else this.wsSendRaw(pid, json);
      }
    }
  }

  // 兼容旧接口
  sendRaw(to, json) { this.wsSendRaw(to, json); }

  close() {
    this._intentionalClose = true;
    this._stopPing();
    if (this._reconnTimer) { clearTimeout(this._reconnTimer); this._reconnTimer = null; }
    this.onclose = null;
    this.onmsg = null;
    this.ontransport = null;
    this.onstatus = null;
    this.resetPeers();
    if (this.ws) {
      try { this.ws.close(); } catch (e) { /* ignore */ }
      this.ws = null;
    }
  }
}

// ======================================================================
//  房主端：权威模拟 + 动静分离压缩快照 + 独立可靠事件流 + 400ms 延迟补偿
// ======================================================================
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
  forceStateSync() { this._lastStateHash = ''; this._stateForceTick = 0; }

  emit(ev) { if (!this.g) return; ev.ht = r3(this.g.time); this.evq.push(ev); }
  tell(a, msg) { if (a && a.remote) this.conn.sendTo(a.pid, msg); }

  hostNetLabel() {
    const rem = this.remotes();
    if (!rem.length) return '';
    let p2p = 0;
    for (const a of rem) if (this.conn.isPeerP2P(a.pid)) p2p++;
    return `房主 · ${p2p === rem.length ? 'P2P ' : '混合 '}${p2p}/${rem.length}`;
  }

  // ---------------- 收到加入者的消息 ----------------
  onMessage(pid, m) {
    const g = this.g, a = this.byPid(pid);
    if (!g || !a || !m || typeof m !== 'object') return;
    if (m.t === 'in') {
      if (
        !Array.isArray(m.c) || m.c.length < 2 ||
        !Array.isArray(m.p) || m.p.length < 3 ||
        !Array.isArray(m.v) || m.v.length < 3 ||
        !Number.isFinite(Number(m.c[0])) || !Number.isFinite(Number(m.c[1]))
      ) return;
      // UDP 乱序去重
      if (typeof m.sq === 'number' && Number.isFinite(m.sq)) {
        if (a._lastInSq != null && m.sq <= a._lastInSq) return;
        // 若中间丢了 1 个 UDP 包，利用冗余位 pe / psr 找回按下沿（避免吞开枪/跳跃/切枪）
        if (a._lastInSq != null && m.sq > a._lastInSq + 1) {
          if (m.pe) m.e = (Number(m.e) || 0) | (Number(m.pe) || 0);
          if (!m.sr && typeof m.psr === 'string') m.sr = m.psr;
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
    } else if (m.t === 'fall') {
      const fallDmg = Number(m.d);
      if (Number.isFinite(fallDmg) && fallDmg > 0) {
        g.applyDamage(a, null, clamp(fallDmg, 0, 100), 'fall', null, null);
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
    } else if (m.t === 'pi') {
      if (typeof m.c === 'number' && Number.isFinite(m.c)) {
        this.conn.sendToFast(pid, { t: 'po', c: m.c });
      }
    } else if (m.t === 'sync') {
      this.rosterDirty = true;
      this.forceStateSync();
    }
  }

  // ---------------- 每 tick：先把远端输入写进角色 ----------------
  preTick() {
    for (const a of this.remotes()) {
      const c = a.cmd;
      c.attackPressed = c.attack2Pressed = c.usePressed = c.reload = c.jumpPressed = c.duckPressed = false;
      const m = a.inq.shift();
      if (!m) continue;
      if (m.ss !== a.spawnSeq) continue;   // 出生/传送之前发出的包：位置已经作废
      const b = m.b, e = m.e;
      c.fwd = m.c[0]; c.side = m.c[1];
      c.attack = !!(b & 1); c.attack2 = !!(b & 2); c.use = !!(b & 4); c.walk = !!(b & 8); c.duck = !!(b & 16); c.jump = !!(b & 32); c.sprint = !!(b & 64);
      a.prefHoldScope = !!(b & 128);
      a.prefAutoReload = !(b & 256);
      c.attackPressed = !!(e & 1); c.attack2Pressed = !!(e & 2); c.usePressed = !!(e & 4); c.reload = !!(e & 8);
      c.jumpPressed = !!(e & 16); c.duckPressed = !!(e & 32);
      if (e & 64) c.drop = true;
      if (e & 128) c.inspect = true;
      if (m.sr && NET_SLOTS.concat('last').includes(m.sr)) c.slotReq = m.sr;
      if (!a.alive) continue;
      a.prevPos.copy(a.pos);
      a.netApply(m);
      a.viewT = typeof m.rt === 'number' ? m.rt : this.g.time;
    }
  }

  // ---------------- 每 tick：记录 750ms 位置历史，分通道发事件/位姿/状态 ----------------
  postTick() {
    const g = this.g;
    for (const a of g.actors) {
      if (!a.hist) a.hist = [];
      a.hist.push(g.time, a.pos.x, a.pos.y, a.pos.z, a.yaw);
      if (a.hist.length > 5 * NET_HIST_TICKS) a.hist.splice(0, 5 * 12);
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
    if (this.n % 96 === 0 || this.rosterDirty) this.sendRoster();
    if (!rem.length) {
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
      this.conn.broadcastGame(JSON.stringify(evPacket), false, remPids);
      this.evq = [];
    }

    // 2. 低频/变更状态包（武器/弹匣/金钱/KD/皮肤等）：仅变化时或每 0.5s 走可靠通道发一次
    if (this.n >= this._stateForceTick || this.n % 4 === 0) {
      const stArr = g.actors.map((a) => this.encodeState(a));
      const stJson = JSON.stringify({ t: 'st', S: stArr });
      if (stJson !== this._lastStateHash || this.n >= this._stateForceTick) {
        this._lastStateHash = stJson;
        this._stateForceTick = this.n + 64; // 最慢每 0.5s 保底同步一次
        this.conn.broadcastGame(stJson, false, remPids);
      }
    }

    // 3. 高频位姿快照（仅 14 字段/人，P2P 走 UDP 43Hz，WS 回落 32Hz）
    const allP2P = remPids.every((pid) => this.conn.isPeerP2P(pid));
    const snapEvery = allP2P ? NET_SNAP_EVERY_P2P : NET_SNAP_EVERY_WS;
    if (this.n % snapEvery !== 0) return;

    const B = md.bomb;
    const M = {};
    for (const a of rem) {
      M[a.pid] = {
        rp: r2(a.recoilP), ry: r2(a.recoilY), pp: r2(a.punchP), py: r2(a.punchY), ap: r2(a.aimPunchP), ay: r2(a.aimPunchY),
        vm: r2(a.velMod), pt: r2(a.plantT), dt: r2(a.defuseT || 0), ri: r2(a.recoilIdx), fi: r2(a.fireInacc), zt: r2(Math.min(a.zoomT, 9)),
        cb: md.canBuy && md.canBuy(a) ? 1 : 0, bt: md.buyTimeLeft ? Math.ceil(md.buyTimeLeft()) : 0,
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
        fr: g.frozen ? 1 : 0,
        ov: g.over ? 1 : 0,
        ia: g.infiniteAmmo ? 1 : 0,
        b: B ? { d: B.dropped ? 1 : 0, p: B.planted ? 1 : 0, x: nv(B.pos), y: r3(B.yaw || 0), e: B.exploded ? 1 : 0, f: B.defused ? 1 : 0 } : null,
      },
      A: g.actors.map((a) => this.encodePose(a)),
      M,
    };
    this.conn.broadcastGame(JSON.stringify(posePacket), true, remPids, posePacket);
  }

  // 紧凑高频位姿编码（14 个数值，体积缩减 ~78%）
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
      Math.max(0, Math.ceil(a.hp)), a.spawnSeq,
    ];
  }

  // 变更触发的低频状态编码（武器/弹匣/护甲/金钱/统计/皮肤）
  encodeState(a) {
    const I = a.inv, p = I.primary, s = I.secondary, w = a.weapon;
    return [
      a.id,
      Math.ceil(a.armor), a.money, a.kills, a.deaths, a.assists, a.mvp,
      w ? w.id : '', NET_SLOTS.indexOf(a.slot),
      [
        p ? p.id : '', p ? p.mag : 0, p ? p.reserve : 0,
        s ? s.id : '', s ? s.mag : 0, s ? s.reserve : 0,
        I.knife.id, I.nades.he, I.nades.flash, I.nades.smoke,
        I.c4 ? 1 : 0, I.defuser ? 1 : 0, I.nades.molotov || 0,
      ],
      typeof Skins !== 'undefined' ? Skins.indexOf(a.skinOf(w ? w.id : '')) : 0,
      a.headshots || 0, Math.round(a.damageDealt || 0),
      w && w.burst ? 1 : 0, a.arLevel || 0, a.arProgress || 0,
    ];
  }

  roster() {
    return this.g.actors.map((a) => ({
      n: a.id, name: a.name, team: a.team, bot: a.isBot ? 1 : 0,
      pid: a.isPlayer ? this.conn.id : a.remote ? a.pid : 0,
      ping: a.ping == null ? null : a.ping,
    }));
  }
  sendRoster() {
    this.rosterDirty = false;
    if (!this.g) return;
    const remPids = this.remotes().map((a) => a.pid);
    this.conn.broadcastGame(JSON.stringify({ t: 'ro', list: this.roster() }), false, remPids.length ? remPids : null);
  }

  // ---------------- 延迟补偿：把其他角色临时挪回射手当时看到的位置（最长 400ms） ----------------
  rewind(shooter, fn) {
    const g = this.g, t = clamp(shooter.viewT == null ? g.time : shooter.viewT, g.time - NET_REWIND_MAX, g.time);
    if (g.time - t < 0.004) return fn();
    const saved = [];
    for (const a of g.actors) {
      if (a === shooter || !a.alive || !a.hist || !a.model || a.model.ragdoll) continue;
      const H = a.hist;
      let i = H.length - 5;
      while (i > 0 && H[i] > t) i -= 5;
      let x = H[i + 1], y = H[i + 2], z = H[i + 3], yaw = H[i + 4];
      if (H[i] <= t && i + 5 < H.length) {
        const k = clamp((t - H[i]) / Math.max(1e-6, H[i + 5] - H[i]), 0, 1);
        x = lerp(x, H[i + 6], k); y = lerp(y, H[i + 7], k); z = lerp(z, H[i + 8], k); yaw = H[i + 4] + wrapAngle(H[i + 9] - H[i + 4]) * k;
      }
      const r = a.model.root;
      saved.push([a, a.pos.clone(), r.position.clone(), r.rotation.y]);
      a.pos.set(x, y, z); r.position.set(x, y, z); r.rotation.y = yaw; r.updateMatrixWorld(true);
    }
    try { return fn(); } finally {
      for (const [a, p, rp, ry] of saved) {
        a.pos.copy(p);
        if (a.alive && !a.model.ragdoll) { const r = a.model.root; r.position.copy(rp); r.rotation.y = ry; r.updateMatrixWorld(true); }
      }
    }
  }
}

// ======================================================================
//  加入端：移动预测 + 开火/开镜/切枪/换弹 0ms 本地预测 + 自适应抖动插值
// ======================================================================
class NetClient {
  constructor(conn) {
    this.conn = conn; this.host = false; this.client = true;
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

    // 64Hz 输入合并缓冲 + 冗余按下沿
    this._accEdge = 0;
    this._accSlot = null;
    this._prevEdge = 0;
    this._prevSlot = null;

    // 客户端武器本地预测状态（消除开火/开镜/切枪/换弹 1×RTT 延迟感）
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
  }

  attach(g) {
    this.g = g; this.byId.clear(); this.drops.clear();
    this.resetPrediction();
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

      const o = m.ht - now;
      // 时钟偏移：早到立刻跟上，晚到缓慢收敛（抗抖动）
      if (this.off == null || o > this.off || Math.abs(o - this.off) > 0.5) this.off = o;
      else this.off += (o - this.off) * 0.025;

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
      const myPe = m.pe && m.pe[this.conn.id];
      if (Array.isArray(myPe) && myPe.length) this._applySelfEvents(myPe);
    } else if (m.t === 'ro') {
      this.roster(m.list);
    } else if (m.t === 'ctr') {
      HUD.center(...m.a);
    } else if (m.t === 's2') {
      Sound.play(m.n, { vol: m.v });
    } else if (m.t === 'ob') {
      if (this.g.player.alive) HUD.openBuy(this.g);
    } else if (m.t === 'po') {
      const sample = Math.max(1, Math.round(performance.now() - m.c));
      this.rtt = this.rtt == null ? sample : Math.round(this.rtt * 0.65 + sample * 0.35);
    }
  }

  _ingestEvents(list) {
    const myId = this.myId;
    for (const ev of list) {
      if (
        ev.a === myId || ev.v === myId || ev.k === myId || ev.s === myId ||
        ev.t === 'clr' || ev.t === 'ping' || ev.t === 'fire' || ev.t === 'ext'
      ) {
        this.event(ev);
      } else {
        this.evq.push(ev);
      }
    }
  }

  _applySelfEvents(events) {
    const P = this.g && this.g.player;
    if (!P) return;
    const now = this.now();
    for (const ev of events) {
      if (ev.t === 's2') {
        // 已本地预测的开镜滴声/切枪音去重
        if (ev.n === 'dry' && now < this._predScopeUntil) continue;
        if (ev.n === 'deploy' && now < this._predDrawUntil) continue;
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
      if (r.pid === this.conn.id) {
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
    }
    for (const [id, a] of this.byId) if (!seen.has(id) && a !== g.player) { g.removeActor(a); this.byId.delete(id); }
  }

  // ---------------- 低频/变更状态包（武器/弹药/护甲/金钱/统计/皮肤） ----------------
  applyStatePacket(rows) {
    if (!this.g || !Array.isArray(rows)) return;
    const g = this.g, P = g.player, md = g.mode;
    for (const st of rows) {
      const a = this.byId.get(st[0]);
      if (!a) continue;
      const isMe = a === P;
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
      if (md && md.id === 'armsrace') {
        const lastTier = ((md.ladder && md.ladder.length) || 12) - 1;
        a.overrideSkin = (a.arLevel || 0) >= lastTier ? 'gold' : null;
      }
      if (isMe && a.money > moneyBefore && !md.infiniteMoney) HUD.moneyFlash();
      this.syncInvFromState(a, st, isMe);
    }
  }

  syncInvFromState(a, st, isMe) {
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
    I.c4 = !!v[10]; I.defuser = !!v[11];

    const slot = NET_SLOTS[st[8]] || 'knife', wid = st[7];
    const skinId = (typeof Skins !== 'undefined') ? Skins.byIndex(st[10] || 0) : 'default';

    // 如果客户端刚刚预测了切枪，在保护期内暂不回滚 slot/weapon
    if (isMe && now < this._predSlotUntil && a.weapon && a.slot !== slot) {
      return;
    }

    let w = a.weapon;
    if (!w || w.id !== wid) {
      if (!wid) w = I.knife;
      else if (slot === 'primary' && I.primary && I.primary.id === wid) w = I.primary;
      else if (slot === 'secondary' && I.secondary && I.secondary.id === wid) w = I.secondary;
      else if (slot === 'knife' && I.knife.id === wid) w = I.knife;
      else w = new WeaponInst(wid);
      a.weapon = w;
    }
    if (w) w.burst = !!st[13];
    if (a.model && w) a.model.setWeapon(w.id, skinId);
    if (slot === 'nade') a.nadeId = wid;
    a.slot = slot;
  }

  // ---------------- 自己：高频位姿快照同步（位置/开火手感本机预测，结果房主权威） ----------------
  applySelf(m) {
    const g = this.g, P = g.player, M = m.m;
    const me = m.me || (m.M && m.M[this.conn.id]) || null;
    g.frozen = !!M.fr; g.over = !!M.ov; g.infiniteAmmo = !!M.ia;
    const md = g.mode;
    md.phase = M.ph; md.score.CT = M.sc[0]; md.score.T = M.sc[1]; md.tl = M.tl;
    md.cb = !!(me && me.cb); md.bt = me ? me.bt : 0;
    md.syncBomb(M.b);

    const row = this.me && m.A.find((x) => x[0] === P.id);
    if (!row) return;
    const fl = row[1];
    const team = (fl & 1) ? 'T' : 'CT';
    const alive = !!(fl & 2);
    const wasAlive = P.alive;
    if (team !== P.team) { P.team = team; g.resetModel(P, true); g.vm.setTeam(P.team); }

    P.hp = row[12];
    P.helmet = !!(fl & 512);
    P.spottedT = (fl & 1024) ? g.time : -9;

    if (row[13] !== P.spawnSeq) {
      this.resetPrediction();
      if (alive) {
        P.spawnAt(new THREE.Vector3(row[2], row[3], row[4]), row[8]);
        P.spawnTime = g.time;
        HUD.hideDeath(); g.flashAmt = 0; g.deathT = 0;
      }
      P.spawnSeq = row[13];
    }
    P.alive = alive;
    if (wasAlive && !P.alive) {
      P.sliding = false; P.scoped = 0;
      this.resetPrediction();
    }

    const now = this.now();
    const srvReloading = !!(fl & 64);
    if (srvReloading || now >= this._predReloadUntil) P.reloading = srvReloading;
    P.planting = !!(fl & 128);
    P.defusing = !!(fl & 256);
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

    if (M.ph === 'freeze' && this.lastPh !== 'freeze') {
      for (const a of g.actors) a.roundKills = 0;
      if (P.alive && md.cb) HUD.openBuy(g);
    }
    this.lastPh = M.ph;
  }

  // ---------------- 客户端本地武器预测（0ms 开火/开镜/切枪/换弹反馈） ----------------
  predictWeapon(dt) {
    const g = this.g;
    if (!g) return;
    const P = g.player;
    if (!P || !P.alive) return;
    const c = P.cmd;
    const now = g.time;
    const wallNow = this.now();
    const grace = this._graceSec();

    // 1. 本地切枪预测
    if (c.slotReq) {
      const targetSlot = c.slotReq === 'last' ? P.lastSlot : c.slotReq;
      const wNext = P.slotWeapon(targetSlot);
      if (wNext && wNext !== P.weapon) {
        if (P.slot !== targetSlot) P.lastSlot = P.slot;
        P.slot = targetSlot;
        P.weapon = wNext;
        P.reloading = false;
        P.scoped = 0;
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

    if (now < this._pDrawEnd) return;
    if (def.type === 'grenade' || def.type === 'c4' || def.type === 'knife') return;

    // 2. 本地开镜预测
    if (def.scope && !P.reloading) {
      const holdScope = Settings.data.scopeMode === 'hold';
      if (holdScope) {
        const want = !!c.attack2;
        if (want && !P.scoped) {
          P.scoped = 1; P.zoomT = 0;
          Sound.play('dry', { vol: 0.25, rate: 1.6 });
          this._predScopeUntil = wallNow + grace;
        } else if (!want && P.scoped) {
          P.scoped = 0; P.zoomT = 0;
          Sound.play('dry', { vol: 0.2, rate: 1.3 });
          this._predScopeUntil = wallNow + grace;
        }
      } else if (c.attack2Pressed) {
        P.scoped = (P.scoped + 1) % 3;
        P.zoomT = 0;
        Sound.play('dry', { vol: 0.25, rate: 1.6 });
        this._predScopeUntil = wallNow + grace;
      }
    }

    // 3. 本地换弹预测
    const trigger = w.burst ? c.attackPressed : (def.auto ? c.attack : c.attackPressed);
    if (trigger && P.reloading && def.shellReload && w.mag > 0 && now >= this._pNextFire && !g.frozen && !g.noFire) {
      P.reloading = false;
    }
    if (c.reload && !P.reloading && w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) {
      P.reloading = true;
      P.scoped = 0;
      this._pBurstQ = 0;
      this._pBurstT = 0;
      P.events.push({ t: 'reload', dur: def.reload, empty: w.mag === 0, id: def.id });
      this._predReloadUntil = wallNow + grace;
      return;
    }

    // 4. 三连发队列本地预测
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

    // 5. 本地开火预测（0ms 枪声 + 枪口焰 + 持枪后坐 + 纯视觉曳光/墙面弹痕）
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
    const bp = P.pitch + (pat[0] + P.aimPunchP) * DEG;
    const by = P.yaw - (pat[1] - P.aimPunchY) * DEG;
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
        g.fireBullet(P, eye, d, def, { visualOnly: true });
      }
    }

    P.recoilIdx += 1;
    P.fireInacc = Math.min(P.fireInacc + def.inaccFire, def.inaccFire * 12);
    P.punchP += def.viewKick[0] * rand(0.9, 1.15);
    const kickYaw = rand(-1, 1) * def.viewKick[1];
    P.punchY += kickYaw;
    P.punchR = (P.punchR || 0) + (kickYaw * 0.65 + rand(-0.35, 0.45) * def.viewKick[0] * 0.45);
    this._predRecoilUntil = wallNow + Math.max(0.28, this._graceSec());
    if (def.scope && P.scoped) {
      P.scoped = 0;
      this._predScopeUntil = wallNow + this._graceSec();
    }

    g.weaponFired(P, def);
    P.events.push({ t: 'fire', id: def.id, empty: w.mag === 0 });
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

    // 找包住渲染时刻的两帧快照
    const S = this.snaps;
    let s0 = S[0], s1 = S[S.length - 1];
    for (let i = S.length - 1; i > 0; i--) {
      if (S[i - 1].ht <= t) { s0 = S[i - 1]; s1 = S[i]; break; }
    }
    const span = Math.max(1e-6, s1.ht - s0.ht);
    const k = s1 === s0 ? 1 : clamp((t - s0.ht) / span, 0, 1);
    // 若网络抖动导致 t 略微超过最新快照，最多线性外推 60ms 防止敌人僵直
    const extrapDt = t > s1.ht ? Math.min(t - s1.ht, NET_EXTRAP_MAX) : 0;

    const rows0 = new Map(s0.A.map((r) => [r[0], r]));
    for (const r1 of s1.A) {
      const a = this.byId.get(r1[0]);
      if (!a || a === P) continue;
      let r0 = rows0.get(r1[0]);
      if (!r0 || r0[13] !== r1[13]) r0 = r1;      // 中间重生过：不跨越插值
      this.applyMirror(a, r0, r1, k, extrapDt);
    }

    // 最新快照的血量/发现标记同步（供计分板/观战 HUD）
    for (const r of this.latest.A) {
      const a = this.byId.get(r[0]);
      if (a && a !== P) {
        const fl = r[1];
        a.hp = r[12];
        a.helmet = !!(fl & 512);
        a.spottedT = (fl & 1024) ? g.time : -9;
      }
    }

    // 镜头后坐平滑（非预测开火窗口内收敛到房主权威后坐）
    const R = this.recoil;
    if (R && this.now() >= this._predRecoilUntil) {
      const f = 1 - Math.exp(-dt * 42);
      P.recoilP += (R.rp - P.recoilP) * f; P.recoilY += (R.ry - P.recoilY) * f;
      P.punchP += (R.pp - P.punchP) * f; P.punchY += (R.py - P.punchY) * f;
      P.aimPunchP += (R.ap - P.aimPunchP) * f; P.aimPunchY += (R.ay - P.aimPunchY) * f;
    } else if (R) {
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

  applyMirror(a, r0, r1, k, extrapDt) {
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
    a.ducked = !!(fl1 & 4); a.sliding = !!(fl1 & 8); a.onGround = !!(fl1 & 16);
    a.sprinting = !!(fl1 & 32); a.reloading = !!(fl1 & 64); a.planting = !!(fl1 & 128);
    a.defusing = !!(fl1 & 256); a.scoped = (fl1 >> 11) & 3;
    a.duckAmt = lerp(r0[10], r1[10], k); a.slideAmt = lerp(r0[11], r1[11], k);
  }

  // ---------------- 房主事件 → 本机表现 ----------------
  event(ev) {
    const g = this.g, P = g.player, A = (id) => this.byId.get(id);
    switch (ev.t) {
      case 'shot': {
        const a = A(ev.a), def = WEAPONS[ev.w];
        if (!a || !def) break;
        // 若为自己刚才已本地预测过的开火，跳过重复枪声/曳光
        if (ev.a === this.myId && this._consumePredQueue(this._predShotTimes)) break;
        g.weaponFired(a, def);
        if (Array.isArray(ev.ds)) { for (const dv of ev.ds) g.fireBullet(a, vn(ev.o), vn(dv), def); }
        else g.fireBullet(a, vn(ev.o), vn(ev.d), def);
        break;
      }
      case 'snd': {
        if (ev.s != null && ev.s === this.myId) {
          if (!NET_SELF_LOCAL.test(ev.n)) Sound.play(ev.n, { vol: ev.o.pv != null ? ev.o.pv : 0.5 });
          break;
        }
        g.playAt(ev.n, vn(ev.p), ev.o);
        break;
      }
      case 'fx': if (Effects[ev.f]) Effects[ev.f](...ev.a.map(fxDec)); break;
      case 'dmg': {
        const k = A(ev.k), v = A(ev.v);
        if (v && v !== P && ev.g !== 'fall') {
          v.flinch = Math.min(1, (v.flinch || 0) + (ev.g === 'head' ? 0.95 : 0.62));
          if (ev.g === 'head') v.flinchHead = 1;
          v.flinchSide = Math.random() < 0.5 ? -1 : 1;
        }
        if (ev.v === this.myId) {
          g.dmgFlash = Math.min(1, g.dmgFlash + ev.d / 60 + 0.25);
          Sound.play('hurt', { vol: 0.55 });
          if (k && k !== P) {
            HUD.damageFrom(-wrapAngle(yawOf(k.pos.x - P.pos.x, k.pos.z - P.pos.z) - P.yaw));
            if (k.team !== P.team) {
              if (!P.dmgFrom) P.dmgFrom = new Map();
              const tf = P.dmgFrom.get(k) || { dmg: 0, hits: 0 };
              tf.dmg += ev.d; tf.hits += 1;
              P.dmgFrom.set(k, tf);
            }
          }
          if (ev.g === 'head') Sound.play(P.helmet && ev.ar ? 'hs_helmet' : 'hs_flesh', { vol: 0.4 });
        }
        if (ev.k === this.myId && ev.v !== this.myId && ev.e) {
          if (v && v !== P && v.team !== P.team) {
            if (!P.dmgTo) P.dmgTo = new Map();
            const gt = P.dmgTo.get(v) || { dmg: 0, hits: 0 };
            gt.dmg += ev.d; gt.hits += 1;
            P.dmgTo.set(v, gt);
            if (ev.g === 'head' && Effects.headshotSpark) {
              Effects.headshotSpark(g.aimPoint(v, 'head', new THREE.Vector3()), P.forward(new THREE.Vector3()), !!ev.ar);
            }
          }
          if (ev.g === 'head') { Sound.play(ev.ar ? 'hs_helmet' : 'hs_flesh', { vol: 0.84 }); Sound.play('hs_dink', { vol: 0.56 }); }
          else Sound.play('hit_body', { vol: 0.62 });
          HUD.hitmarker(ev.kl, ev.g === 'head');
        }
        break;
      }
      case 'kill': {
        const v = A(ev.v), k = A(ev.k);
        if (!v) break;
        HUD.killfeed({ killer: k && k !== v ? k : null, victim: v, weapon: ev.w, hs: ev.hs, wallbang: ev.wb, mine: ev.k === this.myId || ev.v === this.myId });
        if (k && k !== v && k.team !== v.team) k.roundKills = (k.roundKills || 0) + 1;
        if (ev.k === this.myId && ev.v !== this.myId && v.team !== P.team) {
          const streakRate = 1 + Math.min(4, Math.max(0, (P.roundKills || 1) - 1)) * 0.075;
          Sound.play(ev.hs ? 'kill_hs' : 'kill_confirm', { vol: ev.hs ? 0.64 : 0.56, rate: streakRate });
          g.killPulse = Math.max(g.killPulse || 0, ev.hs ? 1.0 : 0.68);
          if (ev.wid && g.mode.id !== 'range' && typeof StatTrak !== 'undefined' && StatTrak.recordKill) StatTrak.recordKill(ev.wid);
          const streaks = { 2: ['双杀 · DOUBLE KILL', ev.hs ? '爆头终结' : '连续击杀'], 3: ['三杀 · TRIPLE KILL', '手感火热！'], 4: ['四杀 · QUADRA KILL', '势不可挡！'], 5: ['五杀 · ACE！', '全场最佳表现'] };
          const st = streaks[P.roundKills];
          if (st && g.mode.phase === 'live' && !g.over) HUD.center(st[0], 'win-' + P.team.toLowerCase(), 1.8, st[1]);
        }
        v.alive = false; v.hp = 0; v.killedSq = v.spawnSeq;
        g.makeRagdoll(v, ev.dir ? vn(ev.dir) : null, ev.g, ev.hs);
        if (v === P) {
          this.resetPrediction();
          g.playerDied(k && k !== v ? k : null, ev.w, ev.hs, ev.wb);
          if (g.mode.id === 'tdm') g.showDeathHeader('3 秒后复活');
          else if (g.mode.id === 'armsrace') g.showDeathHeader('2 秒后复活');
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
        const cnt = Effects.extinguishFiresNear ? Effects.extinguishFiresNear(pos, 4.4) : 1;
        if (cnt > 0) g.playAt('fire_extinguish', pos, { vol: 1.15, ref: 6, roll: 0.9, rev: 0.25, net: false });
        break;
      }
      case 'ping': {
        const team = ev.tm ? 'T' : 'CT';
        const viewTeam = (g.viewTarget || P).team;
        if (team === viewTeam && g.addPing) g.addPing({ pos: vn(ev.p, new THREE.Vector3()), team, label: ev.l || '', danger: !!ev.dg, by: ev.by || '' });
        break;
      }
      case 'clr':
        g.clearRoundFx(); this.drops.clear();
        for (const a of g.actors) { a.roundKills = 0; if (a.dmgTo) a.dmgTo.clear(); if (a.dmgFrom) a.dmgFrom.clear(); }
        break;
      case 'c4x': g.c4Fx(vn(ev.p)); break;
      default: break;
    }
  }

  // ---------------- 64Hz 发送本机输入（按下沿立即发包 + 前一包边缘冗余抗 UDP 丢包） ----------------
  sendInput() {
    const g = this.g, P = g.player, c = P.cmd;
    const holdScopeBit = (typeof Settings !== 'undefined' && Settings.data && Settings.data.scopeMode === 'hold') ? 128 : 0;
    const noAutoReloadBit = (typeof Settings !== 'undefined' && Settings.data && Settings.data.autoReload === false) ? 256 : 0;
    const b = (c.attack ? 1 : 0) | (c.attack2 ? 2 : 0) | (c.use ? 4 : 0) | (c.walk ? 8 : 0) | (c.duck ? 16 : 0) | (c.jump ? 32 : 0) | (c.sprint ? 64 : 0) | holdScopeBit | noAutoReloadBit;
    const eNow = (c.attackPressed ? 1 : 0) | (c.attack2Pressed ? 2 : 0) | (c.usePressed ? 4 : 0) | (c.reload ? 8 : 0) | (c.jumpPressed ? 16 : 0) |
      (c.duckPressed ? 32 : 0) | (c.drop ? 64 : 0) | (c.inspect ? 128 : 0);
    this._accEdge |= eNow;
    if (c.slotReq) this._accSlot = c.slotReq;
    c.slotReq = null; c.drop = false; c.inspect = false;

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
      ss: P.spawnSeq,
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
    if (this._prevEdge) m.pe = this._prevEdge;
    if (this._prevSlot) m.psr = this._prevSlot;
    this._prevEdge = e;
    this._prevSlot = sr;
    if (this.inSeq % 64 === 0 && this.rtt != null) m.rtt = this.rtt;
    this.conn.sendFast(m);
  }

  send(obj) { this.conn.send(obj); }
}

// ======================================================================
//  加入端的模式：比分 / 阶段 / 炸弹都照房主的快照
// ======================================================================
class ModeMirror {
  constructor(g, id) {
    this.g = g; this.id = id;
    this.title = { comp: '爆破竞技', tdm: '团队死斗', armsrace: '军备竞赛', retake: '残局回防' }[id] || '爆破竞技';
    this.infiniteMoney = id === 'tdm' || id === 'armsrace';
    this.spectateAllowed = id === 'comp' || id === 'retake';
    this.ladder = (typeof ARMS_RACE_LADDER !== 'undefined' && Array.isArray(ARMS_RACE_LADDER))
      ? ARMS_RACE_LADDER
      : ['mp9', 'p90', 'nova', 'galil', 'famas', 'm4a1s', 'm4a4', 'ak47', 'ssg08', 'awp', 'deagle', 'karambit'];
    this.killsPerLevel = 2;
    this.score = { CT: 0, T: 0 }; this.phase = 'live'; this.bomb = null; this.tl = null; this.cb = false; this.bt = 0;
    this.bombMesh = null;
  }
  setup() {}
  tick() {}
  onKill() {}
  canBuy(a) { return a === this.g.player && a.alive && this.cb; }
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
  syncBomb(b) {
    if (!b) { this.bomb = null; this.clearMesh(); return; }
    const B = this.bomb || (this.bomb = { pos: new THREE.Vector3() });
    B.dropped = !!b.d; B.planted = !!b.p; B.exploded = !!b.e; B.defused = !!b.f; vn(b.x, B.pos);
    if (B.planted && !this.bombMesh) { const m = this.g.bombModel(B.pos, b.y); this.bombMesh = m.group; }
    if (B.exploded && this.bombMesh) this.bombMesh.visible = false;
  }
  clearMesh() {
    if (this.bombMesh) {
      this.g.scene.remove(this.bombMesh);
      if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(this.bombMesh);
    }
    this.bombMesh = null;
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

function normalizeRoomCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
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
  conn: null, role: null, roomCode: null, players: [], publicRooms: [], publicLoading: false, publicTimer: null, lastTeams: {},
  region: 'apac',
  opts: { mode: 'comp', diff: 'normal', size: 5, map: Settings.data.map || 'dust', ff: false, lowGrav: !!Settings.data.lowGrav }, inGame: false, hostIn: false, hostGame: false,
  ctx: null, busy: false,

  rememberTeams() {
    for (const p of this.players) {
      if (p && p.pid && (p.team === 'CT' || p.team === 'T')) {
        this.lastTeams[p.pid] = p.team;
      }
    }
  },
  startPublicPoll() {
    this.stopPublicPoll();
    if (this.conn || $('lobby').classList.contains('hidden') || document.hidden) return;
    this.publicTimer = setInterval(() => {
      if (!this.conn && !$('lobby').classList.contains('hidden') && !document.hidden) {
        this.refreshPublicRooms();
      }
    }, PUBLIC_POLL_MS);
  },
  stopPublicPoll() {
    if (this.publicTimer) {
      clearInterval(this.publicTimer);
      this.publicTimer = null;
    }
  },

  init() {
    let nm = '';
    try { nm = localStorage.getItem(CALLSIGN_KEY) || localStorage.getItem(NAME_KEY) || ''; } catch (e) { /* ignore */ }
    $('lbName').value = nm.trim().slice(0, 16) || '火星特勤' + Math.floor(Math.random() * 900 + 100);
    try {
      const savedReg = localStorage.getItem(REGION_KEY);
      if (savedReg && ['apac', 'apac-ne', 'apac-se', 'wnam'].includes(savedReg)) this.region = savedReg;
    } catch (e) { /* ignore */ }
    const regEl = $('lbRegion');
    if (regEl) {
      regEl.querySelectorAll('b[data-r]').forEach((b) => b.classList.toggle('on', b.dataset.r === this.region));
      regEl.addEventListener('click', (e) => {
        const b = e.target.closest('b[data-r]'); if (!b) return;
        this.region = b.dataset.r;
        regEl.querySelectorAll('b[data-r]').forEach((x) => x.classList.toggle('on', x === b));
        try { localStorage.setItem(REGION_KEY, this.region); } catch (err) { /* ignore */ }
        Sound.play('ui_click');
      });
    }
    $('lbName').addEventListener('change', () => this.myName());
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
    $('lbRefresh').addEventListener('click', () => this.refreshPublicRooms());
    $('lbCopyCode').addEventListener('click', () => this.copyRoomCode());
    $('lbCopyLink').addEventListener('click', () => this.copyInviteLink());
    $('lbLeave').addEventListener('click', () => this.disconnect());
    $('lbStart').addEventListener('click', () => this.hostStart());
    $('lbJoinGame').addEventListener('click', () => this.conn && this.conn.send({ t: 'join' }));
    $('lbPublicList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-join-code]');
      if (!btn) return;
      const code = normalizeRoomCode(btn.dataset.joinCode);
      if (code.length === 6) {
        $('lbCode').value = code;
        this.joinRoom(code);
      }
    });
    $('lbOpts').addEventListener('click', (e) => {
      const b = e.target.closest('b[data-k]'); if (!b || this.role !== 'host') return;
      const k = b.dataset.k, v = b.dataset.v;
      this.opts[k] = k === 'size' ? Number(v) : (k === 'ff' || k === 'lowGrav') ? v === '1' : v;
      Sound.play('ui_click'); this.broadcast(); this.render();
    });
    $('lbPlayers').addEventListener('click', (e) => {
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
      if (e.origin !== location.origin || !e.data || e.data.type !== 'sandstorm:sync-room') return;
      const code = normalizeRoomCode(e.data.code);
      if (code.length === 6) {
        if (this.roomCode !== code) {
          if (this.conn) this.disconnect(true);
          this.openWithRoom(code);
        }
      } else if (this.conn) {
        this.disconnect();
      }
    });
  },
  open() {
    if (!this.conn && ['comp', 'tdm', 'armsrace', 'retake'].includes(Engine.opts.mode)) {
      this.opts.mode = Engine.opts.mode;
    }
    if (!this.conn && Engine.opts.map) this.opts.map = Engine.opts.map;
    if (!this.conn && Engine.opts.lowGrav != null) this.opts.lowGrav = !!Engine.opts.lowGrav;
    $('menu').classList.add('hidden');
    $('lobby').classList.remove('hidden');
    this.render();
    if (!this.conn) {
      this.refreshPublicRooms();
      this.startPublicPoll();
    }
  },
  openWithRoom(code) {
    const clean = normalizeRoomCode(code);
    this.open();
    if (clean.length === 6) {
      $('lbCode').value = clean;
      this.joinRoom(clean);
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
  wsUrlForCode(code) {
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${location.host}/api/arena/ws?room=${encodeURIComponent(code)}&proto=sandstorm`;
  },
  myName() {
    const el = $('lbName');
    const raw = el ? el.value : '';
    const n = String(raw || '').replace(/[<>]/g, '').trim().slice(0, 16) || '火星特勤';
    try {
      localStorage.setItem(CALLSIGN_KEY, n);
      localStorage.setItem(NAME_KEY, n);
    } catch (e) { /* ignore */ }
    return n;
  },

  async refreshPublicRooms() {
    if (this.publicLoading) return;
    this.publicLoading = true;
    this.renderPublicRooms();
    try {
      const res = await fetch('/api/arena/rooms', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      this.publicRooms = Array.isArray(data && data.rooms) ? data.rooms : [];
    } catch (e) {
      this.publicRooms = [];
    } finally {
      this.publicLoading = false;
      this.renderPublicRooms();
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
    const modeLabels = { elimination: '5v5 爆破竞技', deathmatch: '团队死斗', armsrace: '军备竞赛', retake: '残局回防' };
    const mapNames = { dust: '炽沙小镇', frost: '极地科研站', harbor: '黄昏货运港', mars: '赤岩前哨', ship: '运输船' };
    box.innerHTML = this.publicRooms.map((r) => {
      const modeLabel = modeLabels[r.mode] || '5v5 爆破竞技';
      const mapLabel = mapNames[r.mapId] || '炽沙小镇';
      const isLive = r.phase === 'live' || r.phase === 'freeze' || r.phase === 'round_over';
      const scoreText = isLive ? ` · T ${Number(r.scoreRed) || 0} : ${Number(r.scoreBlue) || 0} CT` : '';
      const stateText = isLive ? '激战中' : '候场中';
      const full = Number(r.humanCount) >= Number(r.maxHumans);
      return `<div class="lbpub-item"><div class="lbpub-meta"><span class="lbpub-code">${esc(r.code)}</span><span class="lbpub-name">${esc(r.hostName || r.name || '沙暴房间')}</span><span class="lbpub-sub">${esc(mapLabel)} · ${modeLabel} · ${Number(r.humanCount) || 0}/${Number(r.maxHumans) || 10}${scoreText}</span><span class="lbpub-state${isLive ? ' live' : ''}">${stateText}</span></div><button class="mini${full ? '' : ' primary'}" data-join-code="${esc(r.code)}"${full ? ' disabled' : ''}>${full ? '已满' : '加入'}</button></div>`;
    }).join('');
  },

  async createRoom() {
    if (this.conn || this.busy) return;
    this.busy = true;
    Sound.init(); Sound.play('ui_click');
    const name = this.myName();
    const isPublic = $('lbPublic') ? !!$('lbPublic').checked : true;
    const modeMap = { comp: 'elimination', tdm: 'deathmatch', armsrace: 'armsrace', retake: 'retake' };
    const mode = modeMap[this.opts.mode] || 'elimination';
    const mapId = this.opts.map || 'dust';
    this.status('正在分配亚太云端 6 位房间码…');
    let code = '';
    try {
      const res = await fetch('/api/arena/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: (name + ' 的沙暴战局').slice(0, 28),
          hostName: name,
          mode,
          mapId,
          region: this.region,
          isPublic,
          maxHumans: 10,
          botCount: 4,
        }),
      });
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
    const conn = new NetConn(this.wsUrlForCode(code));
    try {
      await conn.open('host', name);
    } catch (e) {
      this.busy = false;
      this.status(e && e.message ? e.message : '连接房间失败', true);
      return;
    }
    this.busy = false;
    this.conn = conn; this.role = 'host'; this.roomCode = code; this.name = name; this.hostIn = true; this.hostGame = false;
    this.stopPublicPoll();
    conn.onmsg = (from, m) => this.onMessage(from, m);
    conn.onclose = () => this.lost('与云端房间的连接已断开');
    conn.ontransport = () => this.render();
    conn.onstatus = (s, err) => this.status(s, err);
    this.players = [{ pid: conn.id, name, team: Engine.opts.team || 'CT', host: true }];
    this.rememberTeams();
    this.ctx = null;
    this.notifyParentRoom(code);
    this.broadcast();
    this.status(`云端房间 ${code} 已开启（自动启用 WebRTC P2P 直连），分享房号或邀请直链即可开黑`);
    this.render();
  },

  async joinRoom(rawCode) {
    if (this.conn || this.busy) return;
    const code = normalizeRoomCode(rawCode);
    if (code.length !== 6) {
      this.status('请输入完整的 6 位房间码', true);
      return;
    }
    this.busy = true;
    Sound.init(); Sound.play('ui_click');
    const name = this.myName();
    this.status('正在加入云端房间 ' + code + '…');
    const conn = new NetConn(this.wsUrlForCode(code));
    try {
      const welcome = await conn.open('guest', name);
      this.hostIn = !!(welcome && welcome.host);
    } catch (e) {
      this.busy = false;
      this.status(e && e.message ? e.message : '加入房间失败，请核对 6 位房间码', true);
      return;
    }
    this.busy = false;
    this.conn = conn; this.role = 'guest'; this.roomCode = code; this.name = name; this.hostGame = false;
    this.stopPublicPoll();
    conn.onmsg = (from, m) => this.onMessage(from, m);
    conn.onclose = () => this.lost('与云端房间的连接已断开');
    conn.ontransport = () => this.render();
    conn.onstatus = (s, err) => this.status(s, err);
    this.players = [];
    this.notifyParentRoom(code);
    conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins });
    this.status(this.hostIn ? `已加入房间 ${code}，正在同步大厅并尝试 P2P 直连…` : `已加入房间 ${code}，等待房主上线…`);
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
    if (Engine.game && Engine.game.net) Engine.quitToMenu(true);
    if (this.conn) this.conn.close();
    this.conn = null; this.role = null; this.roomCode = null; this.players = []; this.inGame = false; this.hostIn = false; this.hostGame = false; this.ctx = null; this.lastTeams = {};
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
    const wasGame = Engine.game && Engine.game.net;
    this.conn = null; this.role = null; this.roomCode = null; this.players = []; this.inGame = false; this.hostIn = false; this.hostGame = false; this.ctx = null; this.lastTeams = {};
    this.notifyParentRoom(null);
    if (wasGame) { Engine.quitToMenu(true); this.open(); }
    this.status(msg, true); this.render();
    this.refreshPublicRooms();
    if (!$('lobby').classList.contains('hidden')) this.startPublicPoll();
  },

  onMessage(from, m) {
    if (from === 0 && m.t === '_reconnected') {
      if (this.role === 'guest' && this.conn) {
        if (this.inGame) {
          this.inGame = false;
          this.ctx = null;
        }
        this.conn.send({ t: 'info', knife: Settings.data.knife, skins: Settings.data.skins });
      } else if (this.role === 'host') {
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
        if (this.players.some((p) => p.pid === m.id)) return;
        const cnt = (t) => this.players.filter((p) => p.team === t).length;
        const p = { pid: m.id, name: m.name, team: cnt('T') < cnt('CT') ? 'T' : 'CT', knife: 'butterfly' };
        this.players.push(p);
        Sound.play('ui_click');
        if (this.conn) this.conn.connectPeer(m.id);
        if (this.inGame) this.addToGame(p);
        this.broadcast(); this.render();
      } else if (m.t === 'leave') {
        this.players = this.players.filter((p) => p.pid !== m.id);
        if (this.conn) this.conn.dropPeer(m.id);
        if (this.inGame && Engine.game) { Engine.game.removeRemote(m.id); HUD.center('有玩家离开了对局', '', 2); }
        this.broadcast(); this.render();
      }
      return;
    }
    const p = this.players.find((x) => x.pid === from);
    if (m.t === 'info' && p) {
      p.knife = (m.knife === 'knife' || m.knife === 'karambit' || m.knife === 'butterfly') ? m.knife : 'butterfly';
      p.skins = (m.skins && typeof m.skins === 'object') ? m.skins : {};
      if (this.inGame && Engine.game) {
        const ra = Engine.game.actors.find((x) => x.remote && x.pid === from);
        if (ra) {
          ra.skins = Object.assign({}, p.skins);
          if (ra.weapon && ra.model) ra.model.setWeapon(ra.weapon.id, ra.skinOf(ra.weapon.id));
          if (this.ctx && this.ctx.forceStateSync) this.ctx.forceStateSync();
        }
      }
      return;
    }
    if (m.t === 'team' && p && !this.inGame && (m.team === 'CT' || m.team === 'T')) { p.team = m.team; this.broadcast(); this.render(); return; }
    if (m.t === 'join' && p && this.inGame && !(Engine.game && Engine.game.actors.some((a) => a.remote && a.pid === from))) { this.addToGame(p); return; }
    if (m.t === 'bye') { if (this.inGame && Engine.game) Engine.game.removeRemote(from); return; }
    if (this.ctx) this.ctx.onMessage(from, m);
  },
  // 大厅元数据必须经 WS 广播给 DO，保持 D1 公开房间列表同步
  broadcast() {
    if (this.role === 'host' && this.conn) {
      this.conn.sendTo('*', { t: 'lobby', players: this.players, opts: this.opts, ing: this.inGame }, true);
    }
  },
  hostStart() {
    if (this.role !== 'host' || this.inGame) return;
    const me = this.players[0];
    const ctx = this.ctx = new NetHost(this.conn);
    const humans = this.players.slice(1).map((p) => ({ pid: p.pid, name: p.name, team: p.team, knife: p.knife, skins: p.skins }));
    this.inGame = true;
    Engine.startGame({ opts: Object.assign({}, this.opts, { team: me.team, name: me.name, humans }), ctx }).then(() => {
      const teams = {};
      for (const p of this.players) teams[p.pid] = p.team;
      const startMsg = { t: 'start', opts: this.opts, teams };
      // 经 WS 发给 DO 以更新公开大厅状态，同时通过 P2P 可靠通道极速通知直连玩家
      this.conn.sendTo('*', startMsg, true);
      for (const p of this.players.slice(1)) {
        if (this.conn.peerTransport(p.pid) !== 'ws') {
          this.conn.sendTo(p.pid, Object.assign({}, startMsg, { team: p.team }));
        }
      }
      ctx.sendRoster();
      ctx.forceStateSync();
      this.broadcast();
    });
  },
  addToGame(p) {
    const g = Engine.game; if (!g || !this.ctx) return;
    g.addRemote({ pid: p.pid, name: p.name, team: p.team, knife: p.knife, skins: p.skins });
    this.conn.sendTo(p.pid, { t: 'start', opts: this.opts, team: p.team });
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
    }
    this.render();
  },

  // ---------------- 加入者 ----------------
  guestMsg(from, m) {
    if (from === 0) {
      if (m.t === 'hostleft') {
        this.rememberTeams();
        if (this.conn) this.conn.resetPeers();
        this.hostIn = false; this.hostGame = false; this.players = [];
        if (this.inGame) { this.inGame = false; this.ctx = null; Engine.quitToMenu(true); this.open(); }
        this.status('原房主已离开，正在移交房间控制权…', true); this.render();
      } else if (m.t === 'promoted') {
        this.rememberTeams();
        this.role = 'host';
        if (this.conn) {
          this.conn.resetPeers();
          this.conn.role = 'host';
          this.conn.archiveToken = typeof m.archiveToken === 'string' ? m.archiveToken : '';
        }
        this.hostIn = true;
        this.hostGame = false;
        this.inGame = false;
        this.ctx = null;
        const myPid = this.conn ? this.conn.id : m.id;
        const myTeam = this.lastTeams[myPid] || Engine.opts.team || 'CT';
        const nextPlayers = [{
          pid: myPid,
          name: this.name || this.myName(),
          team: myTeam,
          host: true,
          knife: (Settings.data.knife === 'knife' || Settings.data.knife === 'karambit' || Settings.data.knife === 'butterfly') ? Settings.data.knife : 'butterfly',
          skins: Settings.data.skins || {},
        }];
        const peers = Array.isArray(m.peers) ? m.peers : [];
        for (const peer of peers) {
          if (!peer || peer.id === myPid) continue;
          const cntT = nextPlayers.filter((x) => x.team === 'T').length;
          const cntCT = nextPlayers.filter((x) => x.team === 'CT').length;
          const team = this.lastTeams[peer.id] || (cntT < cntCT ? 'T' : 'CT');
          nextPlayers.push({ pid: peer.id, name: peer.name || '玩家', team, knife: 'butterfly' });
          if (this.conn) this.conn.connectPeer(peer.id);
        }
        this.players = nextPlayers;
        this.rememberTeams();
        $('menu').classList.add('hidden');
        $('lobby').classList.remove('hidden');
        this.stopPublicPoll();
        Sound.play('ui_click');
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
        this.status(m.name ? `房主已自动移交给 ${m.name}，正在同步大厅并重建 P2P…` : '房主已上线，等待同步大厅状态…');
        this.render();
      }
      return;
    }
    if (m.t === 'lobby') {
      this.hostIn = true; this.players = m.players; this.rememberTeams(); this.opts = m.opts; this.hostGame = !!m.ing;
      if (!this.inGame) {
        const linkText = this.conn && this.conn.transport === 'p2p'
          ? '（已建立 P2P 低延迟直连）'
          : this.conn && this.conn.transport === 'turn'
            ? '（已建立 TURN 加速通道）'
            : '';
        this.status((m.ing ? '房主正在对局中，可点击下方直接中途加入' : '已在候场桌面，等待房主点击「开始对局」') + linkText);
      }
      this.render(); return;
    }
    if (m.t === 'start') {
      if (this.inGame && this.ctx) return;
      const myPid = this.conn ? this.conn.id : 0;
      let team = m.team || (m.teams && m.teams[myPid]) || '';
      if (!team && this.players.length) {
        const meInLobby = this.players.find((x) => x.pid === myPid);
        if (meInLobby) team = meInLobby.team;
      }
      this.opts = Object.assign({}, this.opts, m.opts || {});
      const ctx = this.ctx = new NetClient(this.conn);
      this.inGame = true;
      Engine.startGame({ opts: Object.assign({}, m.opts, { team: team || 'CT', name: this.name }), ctx });
      return;
    }
    if (m.t === 'end') {
      if (this.inGame) {
        this.inGame = false; this.ctx = null;
        Engine.quitToMenu(true); this.open();
        this.status('对局结束，已回到房间候场');
      }
      return;
    }
    if (this.ctx) this.ctx.onMessage(from, m);
  },

  // ---------------- 界面 ----------------
  render() {
    const on = !!this.conn, host = this.role === 'host';
    $('lbConnect').classList.toggle('hidden', on);
    $('lbRoom').classList.toggle('hidden', !on);
    $('lbStart').classList.toggle('hidden', !host);
    $('lbJoinGame').classList.toggle('hidden', !(on && !host && this.hostGame && !this.inGame));
    if (!on) { this.renderPublicRooms(); return; }
    if ($('lbRoomCode')) $('lbRoomCode').textContent = this.roomCode || '------';
    const O = this.opts;
    if (!O.map) O.map = 'dust';
    if (O.lowGrav == null) O.lowGrav = false;
    const seg = (k, list) => `<div class="opt"><label>${{ mode: '模式', map: '战术地图', diff: '机器人难度', size: '每队人数（空位补 AI）', ff: '友军伤害', lowGrav: '重力模式' }[k]}</label><div class="seg${host ? '' : ' ro'}">${list.map(([v, l]) => `<b data-k="${k}" data-v="${v}" class="${String(O[k] === true ? '1' : O[k] === false ? '0' : O[k]) === String(v) ? 'on' : ''}">${l}</b>`).join('')}</div></div>`;
    $('lbOpts').innerHTML = seg('mode', [['comp', '5v5 爆破'], ['tdm', '团队死斗'], ['armsrace', '军备竞赛'], ['retake', '残局回防']]) +
      seg('map', MapGen.MAPS.map((mp) => [mp.id, mp.name])) +
      seg('diff', [['easy', '新兵'], ['normal', '老兵'], ['hard', '精英'], ['cosmic', '宇宙级']]) +
      seg('size', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']]) +
      seg('ff', [[0, '关'], [1, '开']]) +
      seg('lowGrav', [[0, '标准'], [1, '火星 0.48g']]);

    const myPid = this.conn.id;
    const badgeOf = (p) => {
      if (host) {
        if (p.pid === myPid) return '';
        const t = this.conn.peerTransport(p.pid);
        return t === 'p2p'
          ? '<span class="lp-net p2p">P2P 直连</span>'
          : t === 'turn'
            ? '<span class="lp-net turn">TURN</span>'
            : '<span class="lp-net ws">云端中继</span>';
      }
      if (p.pid === myPid) {
        const t = this.conn.transport;
        return t === 'p2p'
          ? '<span class="lp-net p2p">P2P 直连</span>'
          : t === 'turn'
            ? '<span class="lp-net turn">TURN</span>'
            : '<span class="lp-net ws">云端中继</span>';
      }
      return '';
    };
    const col = (team) => this.players.filter((p) => p.team === team).map((p) =>
      `<div class="lp${p.pid === myPid ? ' me' : ''}">${p.host ? '<i>房主</i>' : ''}${esc(p.name)}${badgeOf(p)}${(host || p.pid === myPid) ? `<span class="sw" data-pid="${p.pid}" data-team="${team === 'CT' ? 'T' : 'CT'}">换到 ${team === 'CT' ? 'T' : 'CT'}</span>` : ''}</div>`).join('') || '<div class="lp empty">（空位由 AI 补齐）</div>';
    $('lbPlayers').innerHTML = `<div class="lt ct"><h4>反恐精英 CT</h4>${col('CT')}</div><div class="lt t"><h4>恐怖分子 T</h4>${col('T')}</div>`;

    if (host) {
      const cnt = this.conn.p2pCounts();
      const linkSummary = this.players.length > 1
        ? ` · P2P 直连 ${cnt.direct}/${this.players.length - 1}`
        : ' · 支持 WebRTC P2P 自动直连';
      $('lbRole').textContent = `你是房主（共 ${this.players.length} 名真人在线${linkSummary}）· 分享上方 6 位房号或邀请直链给好友即可实时联机`;
    } else if (this.hostIn) {
      const linkDesc = this.conn.transport === 'p2p'
        ? 'P2P 直连已就绪'
        : this.conn.transport === 'turn'
          ? 'TURN 加速通道已就绪'
          : '云端中继已就绪（后台尝试 P2P 直连）';
      $('lbRole').textContent = `已加入云端房间 ${this.roomCode || ''} · ${linkDesc} · 对局设置由房主调整`;
    } else {
      $('lbRole').textContent = '已连接房间，等待房主上线…';
    }
  },
};
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
