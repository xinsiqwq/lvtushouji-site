'use strict';
// ======================================================================
//  parkour.js —— SANDSTORM v5.0 全能身法竞速 (KZ / Surf / Bhop)
//    · 毫秒级分段计时、水平速度 u/s 与峰值记录、WASD/Space/C 按键回显
//    · 分段 Checkpoint 存档 / E(F1) 手动存点 / R 键秒回 / 纯手动硬核竞速
//    · D1 云端竞速榜与 I Wanna 专属顺序晶体存档体系
// ======================================================================
const Parkour = (() => {
  const PB_PREFIX = 'sandstorm_parkour_pb_v5:';
  const LEGACY_GHOST_PREFIX = 'sandstorm_parkour_ghost_v5:';

  const TROLL_REASONS = {
    apple: '被天外巨型苹果精准砸成像素渣！',
    spike: '一脚踩进偷袭尖刺！',
    saw: '被高速旋转电锯切成两半！',
    missile: '被异星追踪导弹迎面爆破！',
    fake_save: '哈哈！这是假 SAVE 陷阱水晶！',
    laser: '触碰高能量子激光瞬间蒸发！',
    void: '一脚踏空，坠入异星深渊！',
    trap: '中了异星坑爹机关！',
  };

  function playIwannaSfx(kind) {
    if (typeof Sound === 'undefined' || !Sound.ctx || Sound.ctx.state !== 'running') return;
    const S = (typeof Settings !== 'undefined' && Settings.data) ? Settings.data : null;
    if (S && S.muted) return;
    const rawVol = S ? (S.volume != null ? Number(S.volume) : (S.volMaster != null ? Number(S.volMaster) : 0.7)) : 0.7;
    const masterVol = Number.isFinite(rawVol) ? clamp(rawVol, 0, 1.5) : 0.7;
    if (masterVol <= 0.001) return;
    try {
      const ctx = Sound.ctx;
      const t0 = ctx.currentTime;
      const bus = Sound.uiBus || Sound.masterBus || null;
      const outNode = bus || ctx.destination;
      // 接入 Sound.uiBus 时由总线统一管理主音量与 UI 音量；无总线回退时手动乘以 masterVol
      const gainScale = bus ? 1.0 : masterVol;
      const seq = kind === 'gameover'
        ? [[392, 0.0, 0.09, 'sawtooth', 0.16], [293.66, 0.09, 0.09, 'sawtooth', 0.15], [196, 0.18, 0.11, 'square', 0.14], [130.81, 0.28, 0.16, 'sawtooth', 0.14]]
        : kind === 'save'
          ? [[587.33, 0.0, 0.07, 'triangle', 0.15], [880, 0.065, 0.08, 'triangle', 0.15], [1174.66, 0.135, 0.12, 'sine', 0.14]]
          : [[880, 0.0, 0.06, 'sine', 0.12], [1318.5, 0.055, 0.09, 'triangle', 0.11]];
      for (let i = 0; i < seq.length; i++) {
        const [freq, off, dur, type, amp] = seq[i];
        const osc = ctx.createOscillator();
        const gn = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0 + off);
        gn.gain.setValueAtTime(0.0001, t0 + off);
        gn.gain.linearRampToValueAtTime(Math.max(0.0002, amp * gainScale), t0 + off + 0.008);
        gn.gain.exponentialRampToValueAtTime(0.0001, t0 + off + dur);
        osc.connect(gn);
        gn.connect(outNode);
        osc.onended = () => {
          try { osc.disconnect(); } catch (_) {}
          try { gn.disconnect(); } catch (_) {}
        };
        osc.start(t0 + off);
        osc.stop(t0 + off + dur + 0.015);
      }
    } catch (_) {}
  }

  let activeMode = null;
  let pendingWeeklyEvent = null;

  function fmtMs(ms) {
    if (!(ms > 0) || !Number.isFinite(ms)) return '00:00.000';
    const total = Math.max(0, Math.round(ms));
    const mins = Math.floor(total / 60000);
    const secs = Math.floor((total % 60000) / 1000);
    const rem = total % 1000;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(rem).padStart(3, '0')}`;
  }

  function toVec3(v, fb) {
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) return new THREE.Vector3(Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0);
      if (typeof v.x === 'number') return new THREE.Vector3(v.x, v.y || 0, v.z || 0);
    }
    return fb ? fb.clone() : new THREE.Vector3();
  }

  function normalizeCheckpoints(map) {
    const raw = (map && Array.isArray(map.parkourCheckpoints) && map.parkourCheckpoints.length >= 2)
      ? map.parkourCheckpoints
      : null;
    if (raw) {
      return raw.map((cp, idx) => {
        const pos = toVec3(cp.pos || cp.position || cp.spawn, new THREE.Vector3(0, 0, -idx * 12));
        const yaw = typeof cp.yaw === 'number' ? cp.yaw : 0;
        let minX, minY, minZ, maxX, maxY, maxZ;
        const b = cp.box || cp.trigger;
        if (b && Array.isArray(b.min) && Array.isArray(b.max)) {
          minX = Number(b.min[0]); minY = Number(b.min[1]); minZ = Number(b.min[2]);
          maxX = Number(b.max[0]); maxY = Number(b.max[1]); maxZ = Number(b.max[2]);
        } else if (b && typeof b.minX === 'number') {
          minX = b.minX; minY = b.minY; minZ = b.minZ;
          maxX = b.maxX; maxY = b.maxY; maxZ = b.maxZ;
        } else {
          const rad = typeof cp.radius === 'number' ? cp.radius : 2.6;
          minX = pos.x - rad; maxX = pos.x + rad;
          minY = pos.y - 0.8; maxY = pos.y + 3.4;
          minZ = pos.z - rad; maxZ = pos.z + rad;
        }
        let progressBox = null;
        const pb = cp.progressBox;
        if (pb && Array.isArray(pb.min) && Array.isArray(pb.max)) {
          progressBox = {
            minX: Number(pb.min[0]), minY: Number(pb.min[1]), minZ: Number(pb.min[2]),
            maxX: Number(pb.max[0]), maxY: Number(pb.max[1]), maxZ: Number(pb.max[2]),
          };
        }
        return {
          id: cp.id || `cp_${idx}`,
          index: idx,
          stage: typeof cp.stage === 'number' && cp.stage >= 1 ? Math.round(cp.stage) : 1,
          stageName: cp.stageName || '',
          name: cp.name || (idx === 0 ? '起点区' : idx === raw.length - 1 ? '终点台' : `检查点 ${idx}`),
          isFinish: !!(cp.isFinish || idx === raw.length - 1),
          pos,
          yaw,
          box: { minX, minY, minZ, maxX, maxY, maxZ },
          progressBox,
        };
      });
    }
    // 兜底：非跑酷地图也能进入身法训练路线
    const tSp = (map && map.spawns && map.spawns.T && map.spawns.T[0]) || new THREE.Vector3(0, 0, 20);
    const ctSp = (map && map.spawns && map.spawns.CT && map.spawns.CT[0]) || new THREE.Vector3(0, 0, -20);
    const mid = (map && map.points && (map.points.mid || Object.values(map.points)[0])) || new THREE.Vector3(0, 0, 0);
    const pts = [
      { id: 'cp_0', stage: 1, stageName: '起跑区', name: '起点热身', pos: toVec3(tSp), yaw: 0 },
      { id: 'cp_1', stage: 1, stageName: '中段', name: '中路折返', pos: toVec3(mid), yaw: 0 },
      { id: 'cp_2', stage: 1, stageName: '冲刺段', name: '终点冲线', isFinish: true, pos: toVec3(ctSp), yaw: Math.PI },
    ];
    return pts.map((cp, idx) => ({
      id: cp.id,
      index: idx,
      stage: cp.stage || 1,
      stageName: cp.stageName || '',
      name: cp.name,
      isFinish: !!cp.isFinish,
      pos: cp.pos,
      yaw: cp.yaw,
      box: {
        minX: cp.pos.x - 2.8, maxX: cp.pos.x + 2.8,
        minY: cp.pos.y - 0.8, maxY: cp.pos.y + 3.4,
        minZ: cp.pos.z - 2.8, maxZ: cp.pos.z + 2.8,
      },
    }));
  }

  function pointInBox(p, b, padXZ = 0, padY = 0) {
    if (!p || !b) return false;
    return p.x >= b.minX - padXZ && p.x <= b.maxX + padXZ &&
      p.y >= b.minY - padY && p.y <= b.maxY + padY &&
      p.z >= b.minZ - padXZ && p.z <= b.maxZ + padXZ;
  }

  function loadPB(mapId, track) {
    try {
      const raw = localStorage.getItem(PB_PREFIX + mapId + ':' + track);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (obj && typeof obj.timeMs === 'number' && obj.timeMs > 0) return obj;
    } catch (e) { /* ignore */ }
    return null;
  }

  function savePB(mapId, track, record) {
    try {
      localStorage.setItem(PB_PREFIX + mapId + ':' + track, JSON.stringify(record));
    } catch (e) { /* ignore */ }
  }

  function clearLegacyGhost(mapId) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage.removeItem) return;
      localStorage.removeItem(LEGACY_GHOST_PREFIX + mapId + ':hardcore');
      localStorage.removeItem(LEGACY_GHOST_PREFIX + mapId + ':autobhop');
    } catch (e) { /* ignore */ }
  }

  function buildCheckpointBeacons(checkpoints, isIwanna) {
    const group = new THREE.Group();
    for (let i = 0; i < checkpoints.length; i++) {
      const cp = checkpoints[i];
      const isStart = i === 0;
      const isFinish = i === checkpoints.length - 1;
      // I Wanna 模式中只有 SAVE 水晶本身代表存档点，严禁在假存档大厅/普通台面绘制蓝色踩点光环误导玩家
      if (isIwanna && !isFinish) continue;
      const col = isStart ? 0x22c55e : isFinish ? 0xf59e0b : 0x38bdf8;
      const rg = new THREE.RingGeometry(1.15, 1.42, 28);
      rg.rotateX(-Math.PI / 2);
      const rMat = new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: isFinish ? 0.82 : 0.56,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      rMat.userData = Object.assign(rMat.userData || {}, { owned: true });
      const ring = new THREE.Mesh(rg, rMat);
      ring.position.set(cp.pos.x, cp.pos.y + 0.05, cp.pos.z);
      ring.userData = { cpIndex: i, baseOpacity: rMat.opacity };
      group.add(ring);

      if (isFinish) {
        // 仅终点台保留低矮地面光环边（避免起点 2m 高透明柱墙穿摄像机近裁剪面导致全屏绿闪）
        const cylMat = new THREE.MeshBasicMaterial({
          color: col,
          transparent: true,
          opacity: 0.22,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        cylMat.userData = Object.assign(cylMat.userData || {}, { owned: true });
        const cyl = new THREE.Mesh(
          new THREE.CylinderGeometry(1.38, 1.38, 0.36, 24, 1, true),
          cylMat,
        );
        cyl.position.set(cp.pos.x, cp.pos.y + 0.20, cp.pos.z);
        group.add(cyl);
      }
    }
    return group;
  }

  async function submitCloudParkour(payload) {
    try {
      if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.submitParkourScore === 'function') {
        return await SandstormAccount.submitParkourScore(payload);
      }
      if (typeof SandstormAccount === 'undefined' || !SandstormAccount.isAuthenticated || !SandstormAccount.isAuthenticated()) {
        return null;
      }
      const csrf = typeof SandstormAccount.ensureCsrfToken === 'function'
        ? await SandstormAccount.ensureCsrfToken()
        : (SandstormAccount.csrfToken || '');
      const res = await fetch('/api/sandstorm/parkour', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data && data.profile && typeof SandstormAccount._applyProfileToLocal === 'function') {
        SandstormAccount._applyProfileToLocal(data.profile, SandstormAccount.getUserId(), false);
        if (typeof SandstormAccount._emit === 'function') SandstormAccount._emit();
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  class ModeParkour {
    constructor(g) {
      this.g = g;
      this.id = 'parkour';
      this.title = '身法跑酷';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = false;
      this.score = { CT: 0, T: 0 };
      this.phase = 'live';

      this.mapId = (g.map && g.map.id) || (g.opts && g.opts.map) || 'orbital';
      this.isIwanna = !!(g.map && (g.map.isIwanna || g.map.id === 'iwanna'));
      this.track = 'hardcore';

      this.checkpoints = normalizeCheckpoints(g.map);
      this.total = this.checkpoints.length;
      let maxStage = 1;
      let minY = 0;
      for (const cp of this.checkpoints) {
        minY = Math.min(minY, cp.pos.y);
        if (cp.stage > maxStage) maxStage = cp.stage;
      }
      this.stageTotal = maxStage;
      this.fallY = (g.map && typeof g.map.voidY === 'number')
        ? g.map.voidY
        : ((g.map && typeof g.map.parkourFallY === 'number') ? g.map.parkourFallY : Math.min(minY - 12, -16));

      this.state = 'ready'; // 'ready' | 'running' | 'finished'
      this.cpIndex = 0;
      this._maxReachedCp = 0;
      this.elapsedMs = 0;
      this.splits = [];
      this.splitDeltaMs = null;
      this.splitDeltaTimer = 0;
      this.speedU = 0;
      this.peakSpeedU = 0;
      this.checkpointsUsed = 0;
      this.manualSave = null;
      this.ghostEnabled = false;

      // LongJump (LJ) 远跳测距与预加速遥测
      this._wasOnGround = true;
      this._ljTakeoff = null;
      this.lastLj = null;
      this._ljTimer = 0;
      this._laserCooldown = 0;

      // v5.2 3D I Wanna 整蛊跑酷状态
      this.deaths = 0;
      this.trollDeath = null;
      this.trollToast = null;
      this.trollToastColor = '#f59e0b';
      this._trollToastT = 0;

      this.pb = loadPB(this.mapId, this.track);
      this.pbGhost = null;
      this.ghostMesh = null;
      clearLegacyGhost(this.mapId);

      // V6.5 周赛竞速 & 好友协作检查点同步状态
      const optWeeklyEv = (g.opts && g.opts.weeklyEvent) || pendingWeeklyEvent || null;
      pendingWeeklyEvent = null;
      this.weeklyMode = !!(g.opts && (g.opts.weeklyMode || g.opts.weeklyEvent)) || !!(optWeeklyEv && optWeeklyEv.mapId === this.mapId);
      this.weeklyEvent = this.weeklyMode ? optWeeklyEv : null;
      this.weeklyRun = null;
      this.weeklyPbMs = 0;
      this.weeklyPbSplits = [];
      this.weeklyStatus = this.weeklyMode ? '周赛准备中…' : '';
      this.weeklyLastResult = null;
      this._weeklyReqSeq = 0;

      this.coopMode = !!(g.opts && g.opts.coopMode);
      this.coopPeers = {};
      if (this.coopMode && g.opts && Array.isArray(g.opts.coopCheckpoints)) {
        for (const item of g.opts.coopCheckpoints) {
          this.onCoopCheckpoint(item);
        }
      }

      this.beaconGroup = buildCheckpointBeacons(this.checkpoints, this.isIwanna);
      this.keys = { w: false, a: false, s: false, d: false, space: false, c: false };
      this._pulseT = 0;
    }

    setup() {
      const g = this.g;
      g.infiniteAmmo = true;
      g.noFire = false;
      g.scene.add(this.beaconGroup);

      // 跑酷模式只保留真人玩家（联机可多人同图竞速）
      for (const a of g.actors) {
        this._equipRunner(a);
      }
      this.restartRun(true);
      activeMode = this;
      if (this.weeklyMode) {
        void this._initWeeklyContext();
      }
      if (this.isIwanna) {
        g.center([
          `异星坑爹塔 · 3D I Wanna`,
          'win-t',
          2.2,
          '',
        ]);
      } else {
        g.center([
          `身法竞速 · ${(g.map && g.map.name) || '星环身法圣殿'}`,
          'win-ct',
          3.2,
          `E 存点 · R 秒回 · T 重开`,
        ]);
      }
      g.sound2d(['round_start', 0.45]);
    }

    _equipRunner(a) {
      a.stripForNewGame();
      const kid = (typeof normKnife === 'function') ? normKnife(Settings.data && Settings.data.knife) : 'butterfly';
      a.inv.knife = new WeaponInst(WEAPONS[kid] ? kid : 'butterfly');
      a.enableDoubleJump = this.isIwanna;
      a.doubleJumpUsed = false;
      // I Wanna 地图配发无限弹药 Save Blaster (USP-S) 用于射击 SAVE 晶体与探测隐形砖；普通身法图保持纯近战
      if (this.isIwanna && WEAPONS.usp) {
        a.inv.secondary = new WeaponInst('usp');
        a.inv.secondary.reserve = 999;
      } else {
        a.inv.secondary = null;
      }
      a.armor = 100;
      a.helmet = true;
      const cp0 = this.checkpoints[0];
      a.spawnAt(cp0.pos.clone(), cp0.yaw || 0);
      a.switchTo((this.isIwanna && a.inv.secondary) ? 'secondary' : 'knife', true);
    }

    setTrack() {
      this.track = 'hardcore';
      if (typeof Settings !== 'undefined' && Settings.data) {
        Settings.data.parkourTrack = 'hardcore';
      }
    }

    toggleTrack() {
      this.track = 'hardcore';
    }

    toggleGhost() {
      this.ghostEnabled = false;
      if (this.ghostMesh) this.ghostMesh.visible = false;
      return false;
    }

    _beginTimedRun() {
      this.state = 'running';
      this.elapsedMs = 0;
      this.splits = [0];
      this.regularRun = !this.weeklyMode && typeof SandstormAccount !== 'undefined'
        && typeof SandstormAccount.startParkourRun === 'function'
        ? SandstormAccount.startParkourRun(this.mapId, this.track)
        : null;
    }

    restartRun(silent) {
      const g = this.g, P = g.player;
      const cp0 = this.checkpoints[0];
      this.state = 'ready';
      this.cpIndex = 0;
      this._maxReachedCp = 0;
      this.elapsedMs = 0;
      this.splits = [0];
      this.splitDeltaMs = null;
      this.splitDeltaTimer = 0;
      this.peakSpeedU = 0;
      this.checkpointsUsed = 0;
      this.manualSave = null;
      this._ljTakeoff = null;
      this.lastLj = null;
      this._ljTimer = 0;
      this._laserCooldown = 0;
      this.deaths = 0;
      this.trollDeath = null;
      this.trollToast = null;
      this._trollToastT = 0;
      if (g.world) {
        if (typeof g.world.resetDynamic === 'function') g.world.resetDynamic();
        if (typeof g.world.resetBreakables === 'function') g.world.resetBreakables();
        if (typeof g.world.resetTroll === 'function') g.world.resetTroll(false, 0);
      }
      if (P) {
        P.alive = true;
        P.hp = 100;
        P.pos.copy(cp0.pos);
        P.prevPos.copy(cp0.pos);
        P.renderPos.copy(cp0.pos);
        P.vel.set(0, 0, 0);
        P.yaw = cp0.yaw || 0;
        P.pitch = 0;
        P.onGround = true;
        P.onLadder = false;
        P.onSurf = false;
        P.ladderDetachT = 0;
        P.stamina = 0;
        P.enableDoubleJump = this.isIwanna;
        P.doubleJumpUsed = false;
        P.switchTo((this.isIwanna && P.inv.secondary) ? 'secondary' : 'knife', true);
      }
      if (!silent && typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click', { vol: 0.45 });
      if (this.weeklyMode) {
        void this._startWeeklyRunSession();
      }
    }

    async _initWeeklyContext() {
      if (!this.weeklyMode || typeof SandstormAccount === 'undefined' || typeof SandstormAccount.fetchWeeklyCurrent !== 'function') {
        return;
      }
      const data = await SandstormAccount.fetchWeeklyCurrent();
      if (!data || !data.event || activeMode !== this) return;
      this.weeklyEvent = data.event;
      if (data.myBest && data.myBest.timeMs > 0) {
        this.weeklyPbMs = data.myBest.timeMs;
        if (Array.isArray(data.myBest.splitsMs) && data.myBest.splitsMs.length > 0) {
          this.weeklyPbSplits = [0].concat(data.myBest.splitsMs);
        }
      }
    }

    async _startWeeklyRunSession() {
      if (!this.weeklyMode) return;
      this.weeklyRun = null;
      this.weeklyLastResult = null;
      if (typeof SandstormAccount === 'undefined' || !SandstormAccount.isAuthenticated || !SandstormAccount.isAuthenticated()) {
        this.weeklyStatus = '未登录 · 仅本地练习';
        return;
      }
      const seq = ++this._weeklyReqSeq;
      this.weeklyStatus = '申请周赛防作弊令牌…';
      const run = await SandstormAccount.startWeeklyRun();
      if (seq !== this._weeklyReqSeq || activeMode !== this) return;
      if (run && run.runToken) {
        this.weeklyRun = run;
        this.weeklyStatus = `周赛 ${run.weekId} · 已授权`;
      } else {
        this.weeklyStatus = '周赛令牌获取失败 · 本地计时';
      }
    }

    _getReferenceSplits() {
      if (this.weeklyMode && Array.isArray(this.weeklyPbSplits) && this.weeklyPbSplits.length > 1) {
        return this.weeklyPbSplits;
      }
      return (this.pb && Array.isArray(this.pb.splits)) ? this.pb.splits : null;
    }

    _getReferencePbMs() {
      if (this.weeklyMode && this.weeklyPbMs > 0) return this.weeklyPbMs;
      return this.pb && this.pb.timeMs > 0 ? this.pb.timeMs : 0;
    }

    _buildWeeklySplits(timeMs) {
      const expected = (this.weeklyEvent && this.weeklyEvent.rules && Number(this.weeklyEvent.rules.expectedCheckpoints))
        || Math.max(1, this.total - 1);
      const count = Math.max(1, Math.min(64, Math.trunc(expected)));
      const out = new Array(count).fill(0);
      for (let i = 1; i <= count; i++) {
        const raw = Number(this.splits[i]);
        if (Number.isFinite(raw) && raw > 0) {
          out[i - 1] = Math.round(raw);
        }
      }
      out[count - 1] = Math.max(count, Math.round(timeMs));
      // 线性插值补齐跳过的检查点，并强制严格递增正整数
      let prevVal = 0;
      for (let i = 0; i < count; i++) {
        if (out[i] <= prevVal) {
          let nextIdx = i + 1;
          while (nextIdx < count && out[nextIdx] <= prevVal) nextIdx++;
          const nextVal = nextIdx < count ? out[nextIdx] : out[count - 1];
          const steps = Math.max(1, nextIdx - i + 1);
          const stepInc = Math.max(1, Math.floor((nextVal - prevVal) / steps));
          out[i] = prevVal + stepInc;
        }
        prevVal = out[i];
      }
      out[count - 1] = Math.max(count, Math.round(timeMs));
      for (let i = count - 2; i >= 0; i--) {
        if (out[i] >= out[i + 1]) {
          out[i] = Math.max(1, out[i + 1] - 1);
        }
      }
      for (let i = 1; i < count; i++) {
        if (out[i] <= out[i - 1]) out[i] = out[i - 1] + 1;
      }
      return out;
    }

    _emitCoopCheckpoint() {
      if (!this.coopMode) return;
      if (typeof Lobby !== 'undefined' && typeof Lobby.sendCoopCheckpoint === 'function') {
        Lobby.sendCoopCheckpoint(this.cpIndex, Math.max(1, this.total - 1), Math.round(this.elapsedMs));
      }
    }

    onCoopCheckpoint(entry) {
      if (!entry || typeof entry !== 'object') return;
      const pid = Number(entry.pid);
      const cpIndex = Number(entry.cpIndex);
      if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(cpIndex) || cpIndex < 0) return;
      const keys = Object.keys(this.coopPeers);
      if (!this.coopPeers[pid] && keys.length >= 16) {
        delete this.coopPeers[keys[0]];
      }
      this.coopPeers[pid] = {
        pid,
        name: String(entry.name || `队友${pid}`).slice(0, 16),
        cpIndex,
        total: Math.max(1, Math.trunc(Number(entry.total) || Math.max(1, this.total - 1))),
        elapsedMs: Math.max(0, Math.trunc(Number(entry.elapsedMs) || 0)),
        updatedAt: Date.now(),
      };
    }

    savePoint() {
      // I Wanna 模式仅允许通过近距射击真 SAVE 水晶存档，禁止 E/F1 任意位置手动存点
      if (this.isIwanna) return false;
      const P = this.g.player;
      if (!P || !P.alive) return false;
      if (!P.onGround && !P.onLadder) {
        if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_deny', { vol: 0.4 });
        if (typeof HUD !== 'undefined' && HUD.setPrompt) HUD.setPrompt('需在着地状态才能手动存点');
        return false;
      }
      this.manualSave = {
        pos: P.pos.clone(),
        yaw: P.yaw,
        pitch: P.pitch,
        cpIndex: this.cpIndex,
      };
      this.checkpointsUsed++;
      if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ping', { vol: 0.55 });
      if (typeof HUD !== 'undefined' && HUD.center) {
        HUD.center('已保存身法存点', 'win-ct', 1.1, '按 R 键随时秒回此位置');
      }
      return true;
    }

    teleportBack(fromVoid) {
      const P = this.g.player;
      if (!P || !P.alive) return false;
      // 完赛后按 R 键直接重回起点并就绪新一轮挑战
      if (this.state === 'finished' && !fromVoid) {
        this.restartRun(false);
        return true;
      }
      const target = (this.manualSave && this.manualSave.cpIndex >= this.cpIndex)
        ? this.manualSave
        : this.checkpoints[this.cpIndex] || this.checkpoints[0];
      P.pos.copy(target.pos);
      P.prevPos.copy(target.pos);
      P.renderPos.copy(target.pos);
      P.vel.set(0, 0, 0);
      P.yaw = target.yaw || 0;
      P.pitch = target.pitch || 0;
      P.onGround = true;
      P.onLadder = false;
      P.onSurf = false;
      P.ladderDetachT = 0;
      P.stamina = 0;
      P.sliding = false;
      P.hp = 100;
      P.enableDoubleJump = this.isIwanna;
      P.doubleJumpUsed = false;
      P.nextFire = Math.min(P.nextFire || 0, this.g.time);
      this.trollDeath = null;
      this._ljTakeoff = null;
      if (this.isIwanna && this.g.world && typeof this.g.world.resetTroll === 'function') {
        this.g.world.resetTroll(true, this.cpIndex);
      } else if (this.g.world && typeof this.g.world.restoreCrumbleTiles === 'function') {
        this.g.world.restoreCrumbleTiles();
      }
      if (!fromVoid) this.checkpointsUsed++;
      if (typeof Sound !== 'undefined' && Sound.play) Sound.play('deploy', { vol: 0.4, rate: 1.25 });
      return true;
    }

    showTrollToast(text, color, dur) {
      if (!text) return;
      this.trollToast = String(text);
      this.trollToastColor = color || '#f59e0b';
      this._trollToastT = typeof dur === 'number' ? dur : 2.1;
    }

    triggerTrollDeath(cause, customReason) {
      if (this.trollDeath && this.trollDeath.active) return;
      const g = this.g, P = g && g.player;
      this.deaths++;
      const reason = this.isIwanna ? '' : (customReason || TROLL_REASONS[cause] || TROLL_REASONS.trap);
      if (P) {
        P.vel.set(0, 0, 0);
        P.nextFire = Math.max(P.nextFire || 0, g.time + 0.15);
        if (typeof Effects !== 'undefined' && Effects.iwannaDeath) {
          Effects.iwannaDeath(P.pos);
        }
      }
      playIwannaSfx('gameover');
      if (g) g.shake = Math.max(g.shake || 0, 0.75);
      this.trollDeath = {
        active: true,
        title: 'GAME OVER',
        cause: cause || 'trap',
        reason,
        deaths: this.deaths,
        timer: 0.75,
      };
    }

    onSaveBlasterHit(hit) {
      if (!hit || !this.isIwanna) return;
      if (this.trollDeath && this.trollDeath.active) return;
      const P = this.g && this.g.player;
      const dist = (P && hit.pos)
        ? Math.hypot((hit.pos.x || 0) - P.pos.x, (hit.pos.y || 0) - (P.pos.y + 1.2), (hit.pos.z || 0) - P.pos.z)
        : (typeof hit.dist === 'number' ? hit.dist : 999);
      const SAVE_MAX_DIST = 6.8;

      if (hit.type === 'dodge_save') {
        const idxD = (typeof hit.cpIndex === 'number' && hit.cpIndex >= 0 && hit.cpIndex < this.total)
          ? hit.cpIndex : -1;
        const cpD = idxD >= 0 ? this.checkpoints[idxD] : null;
        if (dist > SAVE_MAX_DIST || (cpD && P && !pointInBox(P.pos, cpD.box, 0.55, 0.6))) return;
        if (hit.pos && typeof Effects !== 'undefined' && Effects.energyPulse) {
          Effects.energyPulse(hit.pos, 2.0, 10.0, 12.0, 1.5);
        }
        playIwannaSfx('reveal');
        return;
      }

      if (hit.type === 'save') {
        const idx = (typeof hit.cpIndex === 'number' && hit.cpIndex >= 0 && hit.cpIndex < this.total)
          ? hit.cpIndex : this.cpIndex;
        const targetCp = this.checkpoints[idx];
        const onTargetPlat = !!(P && targetCp && pointInBox(P.pos, targetCp.box, 0.55, 0.6));
        const maxAllowedIdx = Math.max(this.cpIndex, this._maxReachedCp) + 1;
        // 严防远程射击或跨平台射击跳关：必须站在该水晶所在检查点平台内、近距 <= 6.8m 且顺序推进
        if (dist > SAVE_MAX_DIST || !onTargetPlat || idx > maxAllowedIdx) {
          if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_deny', { vol: 0.3 });
          return;
        }
        const advanced = idx > this.cpIndex;
        if (advanced) {
          this.cpIndex = idx;
          if (idx > this._maxReachedCp) this._maxReachedCp = idx;
          if (this.manualSave && this.manualSave.cpIndex < this.cpIndex) {
            this.manualSave = null;
          }
          if (this.state === 'ready') {
            this._beginTimedRun();
          }
          if (this.state === 'running') {
            if (!this.splits[idx]) this.splits[idx] = Math.max(1, Math.round(this.elapsedMs));
            const refSplits = this._getReferenceSplits();
            if (refSplits && refSplits[idx] > 0) {
              this.splitDeltaMs = this.splits[idx] - refSplits[idx];
              this.splitDeltaTimer = 3.2;
            } else {
              this.splitDeltaMs = null;
            }
            this._emitCoopCheckpoint();
          }
        } else if (idx > this._maxReachedCp) {
          this._maxReachedCp = idx;
        }
        if (this.g && this.g.world && typeof this.g.world.markSaveCrystalActivated === 'function') {
          this.g.world.markSaveCrystalActivated(idx);
        }
        if (hit.pos && typeof Effects !== 'undefined' && Effects.energyPulse) {
          Effects.energyPulse(hit.pos, 1.8, 12.0, 4.5, 2.2);
        }
        playIwannaSfx('save');
        const cpObj = this.checkpoints[this.cpIndex];
        if (cpObj && cpObj.isFinish && this.state === 'running') {
          this._onFinishRun();
        }
      } else if (hit.type === 'fake_save') {
        if (dist > SAVE_MAX_DIST + 2.5) return;
        if (hit.pos && typeof Effects !== 'undefined' && Effects.energyPulse) {
          Effects.energyPulse(hit.pos, 12.5, 1.2, 1.2, 2.4);
        }
        this.triggerTrollDeath('fake_save', '');
      } else if (hit.type === 'invisible') {
        if (hit.pos && typeof Effects !== 'undefined' && Effects.energyPulse) {
          Effects.energyPulse(hit.pos, 11.5, 8.0, 1.8, 1.35);
        }
        playIwannaSfx('reveal');
      }
    }

    _onFinishRun() {
      this.state = 'finished';
      const timeMs = Math.max(100, Math.round(this.elapsedMs));
      const isNewPB = !this.pb || timeMs < this.pb.timeMs;
      const prevPbMs = this.pb ? this.pb.timeMs : 0;
      if (isNewPB) {
        this.pb = {
          timeMs,
          splits: this.splits.slice(),
          peakSpeedU: this.peakSpeedU,
          checkpointsUsed: this.checkpointsUsed,
          updatedAt: new Date().toISOString(),
        };
        savePB(this.mapId, this.track, this.pb);
      }

      const diffStr = prevPbMs > 0
        ? (timeMs < prevPbMs ? `快了 ${((prevPbMs - timeMs) / 1000).toFixed(3)}s！` : `距个人最佳 +${((timeMs - prevPbMs) / 1000).toFixed(3)}s`)
        : '首次通关纪录！';

      if (typeof Sound !== 'undefined' && Sound.play) {
        Sound.play(Sound.has && Sound.has('parkour_finish') ? 'parkour_finish' : 'challenge_done', { vol: 0.72 });
      }
      if (this.isIwanna) {
        this.g.center([
          `真·通关！累计死亡 ${this.deaths} 次`,
          'win-ct',
          5.2,
          `用时 ${fmtMs(timeMs)} · ${diffStr} · 按 T 重新挑战`,
        ]);
      } else {
        this.g.center([
          isNewPB ? `新个人纪录！ ${fmtMs(timeMs)}` : `赛道通关 · ${fmtMs(timeMs)}`,
          'win-ct',
          4.5,
          `${diffStr} · 峰值速度 ${this.peakSpeedU} u/s · 按 T 再次挑战`,
        ]);
      }
      if (typeof KillcamMVP !== 'undefined' && KillcamMVP.emitMedal) {
        KillcamMVP.emitMedal(
          'parkour_clear',
          this.isIwanna ? `异星坑爹塔 · 真通关 (${this.deaths}死)` : (isNewPB ? '星环极速新纪录' : '星环身法通关'),
          `${fmtMs(timeMs)} · ${this.isIwanna ? '3D I Wanna' : '星环身法圣殿'}`,
          this.isIwanna ? '#ff3b5c' : '#38bdf8',
        );
      }
      if (typeof Contracts !== 'undefined' && typeof Contracts.onParkourClear === 'function') {
        Contracts.onParkourClear({
          mapId: this.mapId,
          track: this.track,
          timeMs,
          peakSpeed: this.peakSpeedU,
          checkpointsUsed: this.checkpointsUsed,
        });
      }
      // 异步提交 D1 云端竞速榜（周赛严格隔离至 /api/sandstorm/weekly/submit，绝不混入永久榜）
      this._emitCoopCheckpoint();
      if (this.weeklyMode) {
        if (this.weeklyRun && this.weeklyRun.runToken && typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.submitWeeklyRun === 'function') {
          const splitsMs = this._buildWeeklySplits(timeMs);
          const expectedCp = splitsMs.length;
          const runToken = this.weeklyRun.runToken;
          this.weeklyRun = null;
          this.weeklyStatus = '周赛成绩防作弊核验中…';
          void SandstormAccount.submitWeeklyRun({
            runToken,
            reportedTimeMs: timeMs,
            splitsMs,
            checkpointsUsed: expectedCp,
            peakSpeed: this.peakSpeedU,
          }).then((res) => {
            if (activeMode !== this) return;
            this.weeklyLastResult = res;
            if (res && res.accepted) {
              this.weeklyPbMs = res.bestTimeMs || timeMs;
              if (res.improved) this.weeklyPbSplits = [0].concat(splitsMs);
              this.weeklyStatus = res.rewardGranted
                ? `周赛 #${res.rank} · 已解锁限定徽章！`
                : (res.improved ? `周赛新纪录 #${res.rank}` : `周赛已校验 · 排名 #${res.rank}`);
            } else {
              this.weeklyStatus = (res && res.error) ? `核验未通过：${res.error}` : '周赛核验失败';
            }
          });
        } else {
          this.weeklyStatus = '未登录或无有效周赛令牌 · 仅本地成绩';
        }
      } else {
        const splitsMs = this.splits.slice(1, this.isIwanna ? this.total - 2 : this.total - 1);
        splitsMs.push(timeMs);
        const payload = {
          splitsMs,
          mapId: this.mapId,
          track: this.track,
          timeMs,
          checkpointsUsed: this.checkpointsUsed,
          peakSpeed: this.peakSpeedU,
        };
        void Promise.resolve(this.regularRun).then((run) =>
          submitCloudParkour({ ...payload, runToken: run && run.runToken }));
        this.regularRun = null;
      }
    }

    handleInputs() {
      if (typeof Input === 'undefined') return;
      const g = this.g;
      if (g.over || (typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen))) return;
      if (Input.wasPressed('KeyR')) {
        this.teleportBack(false);
      } else if (!this.isIwanna && (Input.wasPressed('KeyE') || Input.wasPressed('F1'))) {
        this.savePoint();
      } else if (Input.wasPressed('KeyT') || Input.wasPressed('F2')) {
        this.restartRun(false);
      }
    }

    tick(dt) {
      const g = this.g, P = g.player;
      if (!P) return;
      // 跑酷免疫常规伤害，保持 100 HP；I Wanna 地图同步二段跳许可与 Save Blaster 无限弹药
      P.enableDoubleJump = this.isIwanna;
      if (this.isIwanna && P.inv && P.inv.secondary) {
        const sb = P.inv.secondary;
        if (sb.mag < sb.def.mag) sb.mag = sb.def.mag;
        if (sb.reserve < 99) sb.reserve = 999;
      }
      if (!P.alive) {
        P.alive = true;
        P.hp = 100;
        this.teleportBack(true);
      } else if (P.hp < 100) {
        P.hp = 100;
      }

      if (this._trollToastT > 0) {
        this._trollToastT = Math.max(0, this._trollToastT - dt);
        if (this._trollToastT <= 0) this.trollToast = null;
      }

      // 更新按键可视化状态
      const c = P.cmd || {};
      this.keys.w = c.fwd > 0 || (typeof Input !== 'undefined' && Input.isDown && Input.isDown('KeyW'));
      this.keys.s = c.fwd < 0 || (typeof Input !== 'undefined' && Input.isDown && Input.isDown('KeyS'));
      this.keys.a = c.side < 0 || (typeof Input !== 'undefined' && Input.isDown && Input.isDown('KeyA'));
      this.keys.d = c.side > 0 || (typeof Input !== 'undefined' && Input.isDown && Input.isDown('KeyD'));
      this.keys.space = !!c.jump || (typeof Input !== 'undefined' && Input.isDown && Input.isDown('Space'));
      this.keys.c = !!c.duck || (typeof Input !== 'undefined' && Input.isDown && (Input.isDown('KeyC') || Input.isDown('ControlLeft')));

      // 先处理输入：确保 I Wanna GAME OVER 期间按 R 键 0ms 零延迟瞬间重生！
      this.handleInputs();

      if (this.trollDeath && this.trollDeath.active) {
        P.vel.set(0, 0, 0);
        P.nextFire = Math.max(P.nextFire || 0, g.time + 0.12);
        this.trollDeath.timer = Math.max(0, this.trollDeath.timer - dt);
        if (this.trollDeath.timer <= 0) {
          this.teleportBack(true);
        }
        return;
      }

      // 实时速度统计 & LongJump (LJ) 远跳测距遥测
      this.speedU = Math.round(P.hspeed() / U);
      if (this.state === 'running' && this.speedU > this.peakSpeedU) {
        this.peakSpeedU = this.speedU;
      }
      if (this._ljTimer > 0) {
        this._ljTimer = Math.max(0, this._ljTimer - dt);
        if (this._ljTimer <= 0) this.lastLj = null;
      }
      if (this._wasOnGround && !P.onGround && P.vel.y > 0.5 && !P.onLadder && !P.onSurf) {
        this._ljTakeoff = {
          x: P.pos.x, y: P.pos.y, z: P.pos.z,
          preSpeed: this.speedU,
          maxSpeed: this.speedU,
          invalid: false,
        };
      } else if (!P.onGround && this._ljTakeoff) {
        if (this.speedU > this._ljTakeoff.maxSpeed) this._ljTakeoff.maxSpeed = this.speedU;
        if (P.onLadder || P.onSurf || P.vel.y > PHYS.jumpImpulse * 1.18) {
          this._ljTakeoff.invalid = true;
        }
      } else if (!this._wasOnGround && P.onGround && this._ljTakeoff) {
        const tk = this._ljTakeoff;
        this._ljTakeoff = null;
        if (!tk.invalid && Math.abs(P.pos.y - tk.y) <= 0.65) {
          const distM = Math.hypot(P.pos.x - tk.x, P.pos.z - tk.z);
          if (distM >= 2.6) {
            const distUnits = Math.round(distM / U);
            const tier = distUnits >= 255 ? 'GODLIKE'
              : distUnits >= 242 ? 'OWNAGE'
                : distUnits >= 228 ? 'PRO'
                  : distUnits >= 180 ? 'GREAT' : 'CLEAN';
            this.lastLj = {
              distUnits,
              distM: Math.round(distM * 100) / 100,
              preSpeed: tk.preSpeed,
              maxSpeed: tk.maxSpeed,
              tier,
            };
            this._ljTimer = 3.5;
          }
        }
      }
      this._wasOnGround = !!P.onGround;

      // 掉落深空虚空：I Wanna 触发经典整蛊死亡，普通身法图自动瞬移回上一存点
      if (P.pos.y < this.fallY) {
        if (this.isIwanna) {
          this.triggerTrollDeath('void', TROLL_REASONS.void);
          return;
        }
        this.teleportBack(true);
      }

      // 动态高能激光障碍检测（HazardLaser）
      if (this._laserCooldown > 0) this._laserCooldown = Math.max(0, this._laserCooldown - dt);
      if (this._laserCooldown <= 0 && g.world && typeof g.world.checkHazardLaser === 'function') {
        const hitLaser = g.world.checkHazardLaser(P.pos, PHYS.hullHalf, P.hullH());
        if (hitLaser) {
          this._laserCooldown = 0.42;
          if (typeof Effects !== 'undefined' && Effects.energyPulse) Effects.energyPulse(P.pos, 12.0, 1.4, 1.2, 2.6);
          if (this.isIwanna) {
            this.triggerTrollDeath('laser', TROLL_REASONS.laser);
            return;
          }
          if (typeof Sound !== 'undefined' && Sound.play) {
            Sound.play(Sound.has && Sound.has('shot_zeus') ? 'shot_zeus' : 'ui_deny', { vol: 0.45 });
          }
          if (typeof HUD !== 'undefined' && HUD.center) {
            HUD.center('触碰量子激光', 'win-t', 1.1, '已自动回溯至当前检查点');
          }
          this.teleportBack(true);
        }
      }

      // v5.2 3D I Wanna 整蛊陷阱主驱动（零文字提示，纯靠观察与肌肉记忆攻关）
      if (this.isIwanna && g.world && typeof g.world.updateTroll === 'function') {
        const tr = g.world.updateTroll(dt, g.time, P.pos, PHYS.hullHalf, P.hullH());
        if (tr && tr.killed) {
          this.triggerTrollDeath(tr.cause || 'trap', '');
          return;
        }
      }

      // 起点触发：完赛后返回 cp0 自动重置为 ready；离开起点即刻启动毫秒计时
      const cp0 = this.checkpoints[0];
      if (this.state === 'finished' && pointInBox(P.pos, cp0.box)) {
        this.state = 'ready';
        this.cpIndex = 0;
        this._maxReachedCp = 0;
        this.elapsedMs = 0;
        this.splits = [0];
        this.splitDeltaMs = null;
        this.splitDeltaTimer = 0;
        this.peakSpeedU = 0;
        this.checkpointsUsed = 0;
        this.manualSave = null;
      }
      if (this.state === 'ready') {
        const leftStart = !pointInBox(P.pos, cp0.box);
        const startedMoving = this.speedU > 80 && P.pos.distanceTo(cp0.pos) > 1.4;
        if (leftStart || startedMoving) {
          this._beginTimedRun();
          this.peakSpeedU = this.speedU;
        }
      }

      if (this.state === 'running') {
        this.elapsedMs += dt * 1000;

        if (this.isIwanna) {
          // I Wanna 规则：踩上普通平台绝不自动存档（彻底根除假存档大厅自动真存档！）
          // 仅静默记录物理抵达顺序 _maxReachedCp（允许跳过前一个水晶而不锁死后续真水晶，同时杜绝远程跳关）
          const nextReach = this._maxReachedCp + 1;
          if (nextReach < this.total) {
            const rcp = this.checkpoints[nextReach];
            if (pointInBox(P.pos, rcp.box) || (rcp.progressBox && pointInBox(P.pos, rcp.progressBox))) {
              this._maxReachedCp = nextReach;
              this.splits[nextReach] = Math.round(this.elapsedMs);
            }
          }
          // 抵达最终黄金王座直接通关（不因未射击前置可选水晶而卡关）
          const finishCp = this.checkpoints[this.total - 1];
          if (finishCp && pointInBox(P.pos, finishCp.box) && this._maxReachedCp >= Math.max(0, this.total - 3)) {
            this.cpIndex = this.total - 1;
            this.splits[this.cpIndex] = Math.round(this.elapsedMs);
            this._onFinishRun();
          }
        } else {
          // 常规身法竞速（如星环身法圣殿）：严格顺序踩点推进
          const nextIdx = this.cpIndex + 1;
          if (nextIdx < this.total) {
            const cp = this.checkpoints[nextIdx];
            if (pointInBox(P.pos, cp.box)) {
              const idx = nextIdx;
              this.cpIndex = idx;
              this._maxReachedCp = Math.max(this._maxReachedCp, idx);
              this.splits[idx] = Math.round(this.elapsedMs);
              const refSplits = this._getReferenceSplits();
              if (refSplits && refSplits[idx] > 0) {
                this.splitDeltaMs = this.splits[idx] - refSplits[idx];
                this.splitDeltaTimer = 3.2;
              } else {
                this.splitDeltaMs = null;
              }
              this._emitCoopCheckpoint();
              if (idx === this.total - 1 || cp.isFinish) {
                this._onFinishRun();
              } else {
                if (typeof Sound !== 'undefined' && Sound.play) {
                  Sound.play(Sound.has && Sound.has('checkpoint') ? 'checkpoint' : 'challenge_tick', { vol: 0.55, rate: 1.1 });
                }
                if (typeof HUD !== 'undefined' && HUD.center) {
                  const dTxt = this.splitDeltaMs != null
                    ? (this.splitDeltaMs <= 0 ? ` (${(this.splitDeltaMs / 1000).toFixed(2)}s)` : ` (+${(this.splitDeltaMs / 1000).toFixed(2)}s)`)
                    : '';
                  const stTag = this.stageTotal > 1 ? `Stage ${cp.stage}/${this.stageTotal} · ` : '';
                  HUD.center(`${stTag}检查点 ${idx}/${this.total - 1} · ${cp.name}`, 'win-ct', 1.4, fmtMs(this.elapsedMs) + dTxt);
                }
              }
            }
          }
        }
      }

      if (this.splitDeltaTimer > 0) {
        this.splitDeltaTimer = Math.max(0, this.splitDeltaTimer - dt);
      }

      // 检查点光环动画脉冲
      this._pulseT += dt;
      if (this.beaconGroup) {
        const children = this.beaconGroup.children;
        for (let i = 0; i < children.length; i++) {
          const ch = children[i];
          if (ch.userData && ch.userData.cpIndex != null) {
            const isNext = ch.userData.cpIndex === this.cpIndex + 1;
            const sc = isNext ? (1 + Math.sin(this._pulseT * 5.5) * 0.12) : 1;
            ch.scale.set(sc, sc, 1);
            if (ch.material) {
              ch.material.opacity = isNext ? 0.92 : (ch.userData.cpIndex <= this.cpIndex ? 0.28 : ch.userData.baseOpacity);
            }
          }
        }
      }
    }

    canBuy() { return false; }
    timeLeft() { return null; }
    onKill() {}

    dispose() {
      if (activeMode === this) activeMode = null;
      if (this.beaconGroup && this.g && this.g.scene) {
        this.g.scene.remove(this.beaconGroup);
        if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(this.beaconGroup);
      }
    }

    getHudState() {
      const P = this.g && this.g.player;
      const cp = this.checkpoints[this.cpIndex] || this.checkpoints[0];
      const refPbMs = this._getReferencePbMs();
      const liveDeltaMs = (this.splitDeltaTimer > 0 && this.splitDeltaMs != null)
        ? this.splitDeltaMs
        : (refPbMs > 0 && this.state === 'running' ? Math.round(this.elapsedMs - refPbMs) : null);
      return {
        active: true,
        mapId: this.mapId,
        track: this.track,
        state: this.state,
        elapsedMs: Math.round(this.elapsedMs),
        formattedTime: fmtMs(this.elapsedMs),
        pbMs: refPbMs,
        pbFormatted: refPbMs > 0 ? fmtMs(refPbMs) : '--:--.---',
        splitDeltaMs: this.splitDeltaTimer > 0 ? this.splitDeltaMs : null,
        liveDeltaMs,
        splits: this.splits.slice(),
        weeklyMode: this.weeklyMode,
        weeklyEvent: this.weeklyEvent ? {
          weekId: this.weeklyEvent.weekId || '',
          title: this.weeklyEvent.title || '每周跑酷挑战',
          mapId: this.weeklyEvent.mapId || this.mapId,
          rewardLabel: (this.weeklyEvent.rules && this.weeklyEvent.rules.rewardLabel) || '',
        } : null,
        weeklyPbMs: this.weeklyPbMs,
        weeklyPbFormatted: this.weeklyPbMs > 0 ? fmtMs(this.weeklyPbMs) : '--:--.---',
        weeklyStatus: this.weeklyStatus || '',
        coopMode: this.coopMode,
        coopPeers: Object.values(this.coopPeers),
        speedU: this.speedU,
        peakSpeedU: this.peakSpeedU,
        cpIndex: this.cpIndex,
        totalCheckpoints: Math.max(1, this.total - 1),
        total: this.total,
        cpName: cp ? cp.name : '',
        stage: cp ? (cp.stage || 1) : 1,
        stageTotal: this.stageTotal || 1,
        stageName: cp ? (cp.stageName || '') : '',
        lastLj: (this._ljTimer > 0 && this.lastLj) ? Object.assign({}, this.lastLj) : null,
        checkpointsUsed: this.checkpointsUsed,
        hasManualSave: !!this.manualSave,
        hasGhost: false,
        ghostEnabled: false,
        keys: Object.assign({}, this.keys),
        onSurf: !!(P && P.onSurf),
        onLadder: !!(P && P.onLadder),
        isIwanna: this.isIwanna,
        deaths: this.deaths,
        doubleJumpReady: !!(P && P.doubleJumpReady),
        trollDeath: this.trollDeath ? Object.assign({}, this.trollDeath) : null,
        trollToast: this._trollToastT > 0 ? this.trollToast : null,
        trollToastColor: this._trollToastT > 0 ? this.trollToastColor : null,
      };
    }
  }

  return {
    createMode(g) { return new ModeParkour(g); },
    formatTime: fmtMs,
    isActive() { return !!activeMode; },
    isAutoBhopEnabled() { return false; },
    setTrack(track) { if (activeMode) activeMode.setTrack(track); },
    toggleTrack() { if (activeMode) activeMode.toggleTrack(); },
    toggleGhost() { if (activeMode) activeMode.toggleGhost(); },
    savePoint() { return activeMode ? activeMode.savePoint() : false; },
    teleportBack() { return activeMode ? activeMode.teleportBack(false) : false; },
    restartRun() { if (activeMode) activeMode.restartRun(false); },
    setPendingWeeklyEvent(ev) { pendingWeeklyEvent = ev && typeof ev === 'object' ? ev : null; },
    onCoopCheckpoint(entry) { if (activeMode) activeMode.onCoopCheckpoint(entry); },
    getBestMs(mapId, track) {
      const pb = loadPB(mapId || 'orbital', track || 'hardcore');
      return pb ? pb.timeMs : 0;
    },
    getHudState() {
      if (!activeMode) return { active: false };
      return activeMode.getHudState();
    },
  };
})();
