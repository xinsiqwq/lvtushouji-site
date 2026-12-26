'use strict';
// ======================================================================
//  bot.js —— 机器人 AI 2.0：感知(视野/通视/听觉/黑板/无线电) → 战术状态机 →
//             火焰绕行导航(A*) → 道具弧线校验 → 人类化瞄准与枪械智能
// ======================================================================
const DIFFS = {
  // react 反应(s)  turn 转身(°/s)  err 初始瞄准误差(°)  errDecay 误差收敛  head 瞄头概率  spray 压枪程度
  // fov 视野  hear 听觉  strafe 对枪横移  track 跟枪  stopShoot 急停开枪纪律  slide 滑铲倾向  first 首枪额外延迟(s)
  easy:   { label: '新兵',   react: 0.78, turn: 170, err: 10,  errDecay: 0.9, head: 0.06, spray: 0.12, fov: 100, hear: 0.5,  strafe: 0.2,  track: 0.3,  stopShoot: 0.3,  slide: 0.15, first: 0.25 },
  normal: { label: '老兵',   react: 0.52, turn: 280, err: 6.5, errDecay: 1.6, head: 0.15, spray: 0.35, fov: 110, hear: 0.72, strafe: 0.45, track: 0.55, stopShoot: 0.65, slide: 0.4,  first: 0.12 },
  hard:   { label: '精英',   react: 0.34, turn: 440, err: 4.0, errDecay: 2.8, head: 0.3,  spray: 0.62, fov: 120, hear: 0.92, strafe: 0.75, track: 0.78, stopShoot: 0.88, slide: 0.7,  first: 0.05 },
  cosmic: { label: '宇宙级', react: 0.21, turn: 760, err: 2.2, errDecay: 4.8, head: 0.5,  spray: 0.86, fov: 135, hear: 1.1,  strafe: 1.0,  track: 0.93, stopShoot: 1.0,  slide: 1.0,  first: 0.0 },
};

const _FIRE_ESCAPE_ANGLES = [
  Math.PI / 3, -Math.PI / 3,
  Math.PI / 2, -Math.PI / 2,
  (2 * Math.PI) / 3, (-2 * Math.PI) / 3,
];

class BotBrain {
  constructor(actor, game, diff) {
    this.a = actor; this.g = game;
    this.diffName = DIFFS[diff] ? diff : 'normal';
    this.d = DIFFS[this.diffName];
    this.isSmart = this.diffName === 'hard' || this.diffName === 'cosmic';
    this.path = null; this.pathIdx = 0; this.goal = null; this.repathT = 0;
    this.target = null; this.targetVisible = false; this.acquireT = 0; this.lastSeenT = -99; this.lastKnown = new THREE.Vector3();
    this.errP = 0; this.errY = 0; this.aimPart = 'chest';
    this.thinkT = Math.random() * 0.1; this.stuckT = 0; this.stuckRef = new THREE.Vector3(); this.stuckCount = 0;
    this._unstuckT = 0; this._unstuckSide = 1; this._escapeWp = null;
    this.strafeT = 0; this.strafeMove = false; this.strafeDir = 1; this.burstPause = 0; this.burstLen = 5;
    this.look = new THREE.Vector3(); this.hasLook = false;
    this.task = null; this.hearPos = new THREE.Vector3(); this.hearT = -99;
    this.alertBy = null; this.alertT = -99;
    this.passive = false; this.staticDummy = false; this.holdT = 0; this.crouchSpray = Math.random() < 0.35;
    this.sweep = 0; this.wantScope = false; this.dummyT = 0;
    this.nade = null; this.nadeUsedOn = null;
    this._defNadeT = -99; this._defuseSmokeDone = false;
    this._rotPending = null; this._escortSite = null; this._escortLastPos = new THREE.Vector3();
    this.radioCmd = null; this._lastRadioT = -1; this.dropRequest = null;
    this._radioPathFails = 0;
    this._blindSide = 0; this._wasBlind = false;
    this._unscopeCD = 0; this._scopeCD = 0;
    this._breakTarget = null; this._activeLadder = null; this._ladderClimbT = 0; this._jumpPadAirT = 0;
    this._doorPauseT = 0; this._lastDoorTryT = -99; this._lastDoorId = null;
    this._zombieSpot = null; this._rageTryT = -99; this._knifeBaitT = 0; this._knifeBaitIn = true;
    this._hazardsBuf = [];
    this._e = new THREE.Vector3(); this._p = new THREE.Vector3(); this._d = new THREE.Vector3();
    this._vA = new THREE.Vector3(); this._vB = new THREE.Vector3();
  }

  reset() {
    this.path = null; this.goal = null; this.target = null; this.targetVisible = false; this.hearT = -99; this.alertBy = null;
    this.burstPause = 0; this.task = null; this.holdT = 0; this.lastSeenT = -99; this.nade = null; this.nadeUsedOn = null;
    this._defNadeT = -99; this._defuseSmokeDone = false;
    this._rotPending = null; this._escortSite = null;
    this.radioCmd = null; this.dropRequest = null;
    this._radioPathFails = 0;
    this._blindSide = 0; this._wasBlind = false;
    this._unscopeCD = 0; this._scopeCD = 0;
    this._breakTarget = null; this._activeLadder = null; this._ladderClimbT = 0; this._jumpPadAirT = 0;
    this._doorPauseT = 0; this._lastDoorTryT = -99; this._lastDoorId = null;
    this._zombieSpot = null; this._rageTryT = -99; this._knifeBaitT = 0; this._knifeBaitIn = true;
    this.stuckT = 0; this.stuckCount = 0; this._unstuckT = 0; this._escapeWp = null;
  }

  // ---------------- 模式 / 敌我 / 武器工具 ----------------
  isFFA() { return !!(this.g && this.g.mode && this.g.mode.id === 'ffa'); }
  isZombieMode() { return !!(this.g && this.g.mode && this.g.mode.id === 'zombie'); }
  isKnifeArena() { return !!(this.g && this.g.mode && this.g.mode.id === 'knife_arena'); }
  isZombie(actor = this.a) {
    if (!actor) return false;
    if (actor.isZombie || actor.zombie) return true;
    if (actor.weapon && actor.weapon.id === 'zombie_claws') return true;
    if (this.g && this.g.mode && typeof this.g.mode.isZombie === 'function') return !!this.g.mode.isZombie(actor);
    return false;
  }
  isZombieHero(actor = this.a) {
    if (!actor) return false;
    if (actor.isHero || actor.zombieHero) return true;
    if (this.g && this.g.mode && typeof this.g.mode.isHero === 'function') return !!this.g.mode.isHero(actor);
    return false;
  }
  isObjMode() {
    const id = this.g && this.g.mode && this.g.mode.id;
    return id === 'comp' || id === 'retake' || id === 'wingman';
  }
  isEnemy(other) {
    if (!other || other === this.a) return false;
    if (this.isZombieMode()) return this.isZombie(other) !== this.isZombie(this.a);
    return this.isFFA() ? true : other.team !== this.a.team;
  }
  hasAmmo(w) {
    if (!w) return false;
    if (this.g && this.g.infiniteAmmo) return true;
    return (w.mag || 0) > 0 || (w.reserve || 0) > 0;
  }
  bestLoadedSlot(dist = 99) {
    const a = this.a;
    if (this.isKnifeArena() || this.isZombie(a) || this.isZombieHero(a)) return 'knife';
    if (a.inv.zeus && a.inv.zeus.mag > 0 && dist <= 5.4) return 'zeus';
    if (this.hasAmmo(a.inv.primary)) return 'primary';
    if (this.hasAmmo(a.inv.secondary)) return 'secondary';
    if (a.inv.throwingKnife && this.hasAmmo(a.inv.throwingKnife) && dist <= 18) return 'throwingKnife';
    if (a.inv.zeus && a.inv.zeus.mag > 0) return 'zeus';
    return 'knife';
  }
  isOpticRifle(def) {
    if (!def) return false;
    if (def.opticType === 'aug' || def.opticType === 'sg553' || def.opticType === 'holo' || def.opticType === 'dmr') return true;
    return !!(def.type === 'rifle' && (def.scopeOverlay === 'dot' || (def.zoom && def.zoom.length === 1)));
  }
  meleeReach(def = this.a.def) {
    if (def && Number.isFinite(def.meleeRange)) return def.meleeRange;
    if (def && def.id === 'katana') return 2.55;
    if (def && def.id === 'zombie_claws') return 2.35;
    if (def && def.id === 'tomahawk') return 2.25;
    return 1.65;
  }
  unscope(c) {
    if (this.a.scoped > 0 && this._unscopeCD <= 0) {
      c.attack2Pressed = true;
      this._unscopeCD = 0.08;
    }
  }
  isFireLethal(f) {
    if (!f || f.active === false || !f.pos) return false;
    if (f.life != null && f.t != null && f.t >= f.life) return false;
    if (!f.owner || f.owner === this.a) return true;
    if (this.isFFA()) return true;
    if (f.owner.team === this.a.team && !(this.g && this.g.opts && this.g.opts.ff)) return false;
    return true;
  }
  getFireHazards() {
    const fires = this.g && this.g.fires;
    const buf = this._hazardsBuf;
    buf.length = 0;
    if (!fires || !fires.length) return null;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (!this.isFireLethal(f)) continue;
      buf.push({ x: f.pos.x, z: f.pos.z, y: f.pos.y, r: f.r || 3.3 });
    }
    return buf.length ? buf : null;
  }

  // ---------------- 团队经济协同建议（供 game.js botBuy 调用） ----------------
  static chooseBuyPlan(a, g) {
    if (!a || !g || !g.mode || g.mode.infiniteMoney) return { mode: 'full', reserve: 0 };
    const diff = a.brain ? a.brain.diffName : (g.opts && g.opts.diff) || 'normal';
    if (diff !== 'hard' && diff !== 'cosmic') return { mode: 'full', reserve: 0 };
    const bb = g.blackboard && g.blackboard[a.team];
    if (bb && bb.ecoMode) {
      return { mode: bb.ecoMode, reserve: bb.ecoMode === 'eco' ? 2000 : 0 };
    }
    const md = g.mode;
    const r = md.round || 1, half = md.half || 8, toWin = md.toWin || 9;
    const isPistol = r === 1 || r === half + 1;
    const isLast = r === half || (md.score && (md.score.CT >= toWin - 1 || md.score.T >= toWin - 1));
    if (isPistol || isLast) return { mode: 'force', reserve: 0 };
    let sum = 0, cnt = 0;
    for (const o of g.actors) if (o.team === a.team) { sum += o.money || 0; cnt++; }
    const avg = cnt > 0 ? sum / cnt : a.money;
    if (avg >= 3600 || a.money >= 4400) return { mode: 'full', reserve: 0 };
    if (avg < 3100 && a.money < 3700) return { mode: 'eco', reserve: 2000 };
    return { mode: 'force', reserve: 0 };
  }
  shouldEco() {
    return BotBrain.chooseBuyPlan(this.a, this.g).mode === 'eco';
  }

  // ---------------- 投掷物（含 6 点抛物线射线校验 + 防 CT 炸自己拆弹包点） ----------------
  _arcClear(eye, yaw, th, v, grav, D) {
    const W = this.g && this.g.world;
    if (!W) return true;
    const cosT = Math.cos(th), sinT = Math.sin(th);
    if (cosT < 0.08) return false;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const sx = eye.x + fx * cosT * 0.35;
    const sy = eye.y + sinT * 0.35;
    const sz = eye.z + fz * cosT * 0.35;
    if (!W.clear(eye.x, eye.y, eye.z, sx, sy, sz)) return false;
    const T = D / (v * cosT);
    let px = sx, py = sy, pz = sz;
    for (let k = 1; k <= 6; k++) {
      const tk = (k / 6) * T * 0.88;
      const nx = sx + fx * cosT * v * tk;
      const ny = sy + sinT * v * tk - 0.5 * grav * tk * tk;
      const nz = sz + fz * cosT * v * tk;
      if (!W.clear(px, py, pz, nx, ny, nz)) return false;
      px = nx; py = ny; pz = nz;
    }
    return true;
  }

  // 计划把 id 投向 target（自动反解抛物线出手角，并进行 6 采样点弧线碰撞校验）
  planNade(id, target) {
    const a = this.a, g = this.g;
    if (this.nade || !a.inv.nades || !a.inv.nades[id] || !target) return false;
    // 禁止 CT 在回防或爆破中向己方待拆 C4 位置投掷燃烧弹
    if (id === 'molotov' && a.team === 'CT' && g.mode && g.mode.bomb && g.mode.bomb.planted && !g.mode.bomb.defused && !g.mode.bomb.exploded) {
      const bp = g.mode.bomb.pos;
      if (bp && Math.hypot(target.x - bp.x, target.z - bp.z) < 5.2) return false;
    }
    const eye = a.eyePos(this._e);
    const dx = target.x - eye.x, dz = target.z - eye.z, D = Math.hypot(dx, dz), H = target.y + 0.3 - eye.y;
    const minD = id === 'smoke' ? 1.5 : 4.5;
    if (D < minD || D > 38) return false;
    const v = 750 * 0.9 * U, grav = 0.4 * PHYS.gravity;
    const yaw = yawOf(dx, dz);
    const minDeg = id === 'smoke' && D < 5.0 ? -55 : -15;
    let best = null, bestErr = 1e9;
    for (let deg = minDeg; deg <= 65; deg += 1) {
      const th = deg * DEG, c = Math.cos(th);
      if (c < 0.08) continue;
      const y = D * Math.tan(th) - grav * D * D / (2 * v * v * c * c);
      const err = Math.abs(y - H);
      if (err >= 2.8 || err >= bestErr) continue;
      if (!this._arcClear(eye, yaw, th, v, grav, D)) continue;
      bestErr = err; best = deg;
      if (err < 0.35) break;
    }
    if (best == null || bestErr > 2.8) return false;
    const pitchDeg = best > 10 ? (best - 10) / (80 / 90) : (best - 10) / (100 / 90);
    this.nade = { id, yaw, pitch: clamp(pitchDeg * DEG, -1.45, 1.45), t: 0, phase: 'draw' };
    return true;
  }
  runNade(dt) {
    const a = this.a, c = a.cmd, n = this.nade;
    n.t += dt;
    c.fwd = 0; c.side = 0; c.attack = false;
    if (n.t > 4) { this.nade = null; return; }
    if (n.phase === 'draw') {
      if (!(a.slot === 'nade' && a.weapon && a.weapon.id === n.id)) { a.nadeId = n.id; c.slotReq = 'nade'; return; }
      if (this.g.time < a.drawEnd) return;
      const e = Math.abs(wrapAngle(n.yaw - a.yaw)) + Math.abs(n.pitch - a.pitch);
      if (e < 0.035) { n.phase = 'pull'; n.t0 = n.t; }
      return;
    }
    if (n.phase === 'pull') { c.attack = true; if (n.t - n.t0 > 0.4) { n.phase = 'done'; n.t0 = n.t; } return; }
    if (n.phase === 'done' && n.t - n.t0 > 0.7) this.nade = null;
  }

  hear(pos) {
    if (this.target && this.targetVisible) return;
    this.hearPos.copy(pos); this.hearT = this.g.time;
  }
  // W04 统一声学听觉判定：所有玩家与机器人开火严格按 weapon.soundRadiusM / suppressed 生效
  getWeaponSoundRadius(weaponOrRadius) {
    if (typeof weaponOrRadius === 'number' && Number.isFinite(weaponOrRadius)) return Math.max(0, weaponOrRadius);
    if (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.getSoundRadius === 'function') {
      return WeaponsV9.getSoundRadius(weaponOrRadius);
    }
    const def = weaponOrRadius && (weaponOrRadius.def || weaponOrRadius);
    if (!def) return 60;
    if (typeof def.soundRadiusM === 'number') return Math.max(0, def.soundRadiusM);
    return def.suppressed ? 12 : (def.type === 'smg' ? 32 : 75);
  }
  canHearShot(pos, weaponOrRadius) {
    const a = this.a;
    if (!a || !a.alive || !pos) return false;
    const baseRadius = this.getWeaponSoundRadius(weaponOrRadius);
    const hearMul = (this.d && typeof this.d.hear === 'number') ? this.d.hear : 0.72;
    const dist = a.pos.distanceTo(pos);
    return dist < baseRadius * hearMul;
  }
  hearShot(src, pos, weaponOrRadius) {
    const a = this.a;
    if (!a || !a.alive || !pos || src === a) return false;
    if (src && !this.isEnemy(src)) return false;
    if (!this.canHearShot(pos, weaponOrRadius)) return false;
    this.hear(pos);
    return true;
  }
  onPing(pos, isDanger) {
    const a = this.a;
    if (!a.alive || this.passive || !pos || this.isFFA()) return;
    if (this.target && this.targetVisible) return;
    if (this.task && this.task.urgent && (this.task.type === 'plant' || this.task.type === 'defuse' || this.task.type === 'flee')) return;
    if (a.pos.distanceTo(pos) > 42) return;
    this.hearPos.copy(pos);
    this.hearT = this.g.time + (isDanger ? 2 : 0);
  }
  onDamaged(attacker) {
    if (!attacker || !this.isEnemy(attacker)) return;
    this.alertBy = attacker; this.alertT = this.g.time;
    if (!this.targetVisible) { this.lastKnown.copy(attacker.pos); this.lastSeenT = this.g.time - 1; }
  }

  // ---------------- Phase 5B + Q04：战术无线电指令响应与生命周期状态回报 ----------------
  _emitRadioStatus(cmd, status, reason = '', detail = '', requesterName = '') {
    const g = this.g, a = this.a;
    if (!g || !a || !cmd) return null;
    const normCmd = (typeof QolTactics !== 'undefined' && QolTactics.BotRadio && QolTactics.BotRadio.normCmd)
      ? (QolTactics.BotRadio.normCmd(cmd) || cmd)
      : (cmd === 'drop' ? 'drop_gun' : cmd);
    const reqName = requesterName || (this.radioCmd && this.radioCmd.requesterName) || '';
    if (typeof g.reportBotRadioStatus === 'function') {
      return g.reportBotRadioStatus(a, normCmd, status, reason, detail, reqName);
    }
    return null;
  }

  onKilled() {
    if (this.radioCmd && this.radioCmd.active) {
      const prevCmd = this.radioCmd.cmd;
      const reqName = this.radioCmd.requesterName || '';
      this.radioCmd.active = false;
      this.radioCmd.status = 'failed';
      this._emitRadioStatus(prevCmd, 'failed', 'bot_killed', '', reqName);
    }
  }

  _hasPathTo(dest) {
    const g = this.g, a = this.a;
    if (!dest) return false;
    if (!g || !g.nav || typeof g.nav.findPath !== 'function') return true;
    const dist = a.pos.distanceTo(dest);
    if (dist <= 1.8) return true;
    const p = g.nav.findPath(a.pos, dest, this.getFireHazards());
    return Array.isArray(p) && p.length > 0;
  }

  _beginRadioCmd(normCmd, fromPos, site, sender, expires, destPos) {
    const g = this.g;
    if (this.radioCmd && this.radioCmd.active) {
      this._emitRadioStatus(this.radioCmd.cmd, 'failed', 'overwritten', '', this.radioCmd.requesterName || '');
      this.radioCmd.active = false;
    }
    const reqName = (sender && sender.name) || '';
    this._radioPathFails = 0;
    this.radioCmd = {
      cmd: normCmd,
      fromPos,
      site: site || null,
      requesterName: reqName,
      at: g.time,
      expires,
      destPos: destPos ? destPos.clone() : null,
      status: 'ack',
      active: true,
    };
    this._emitRadioStatus(normCmd, 'ack', '', site ? `${site}点` : '', reqName);
  }

  _setRadioExecuting() {
    if (!this.radioCmd || !this.radioCmd.active || this.radioCmd.status !== 'ack') return;
    this.radioCmd.status = 'executing';
    this._emitRadioStatus(this.radioCmd.cmd, 'executing', '', this.radioCmd.site ? `${this.radioCmd.site}点` : '', this.radioCmd.requesterName || '');
  }

  _completeRadioCmd(detail = '') {
    if (!this.radioCmd || !this.radioCmd.active) return;
    const cmd = this.radioCmd.cmd;
    const reqName = this.radioCmd.requesterName || '';
    this.radioCmd.status = 'done';
    this.radioCmd.active = false;
    this._emitRadioStatus(cmd, 'done', '', detail, reqName);
  }

  _failRadioCmd(reason, detail = '') {
    if (!this.radioCmd || !this.radioCmd.active) return;
    const cmd = this.radioCmd.cmd;
    const reqName = this.radioCmd.requesterName || '';
    this.radioCmd.status = 'failed';
    this.radioCmd.active = false;
    this._emitRadioStatus(cmd, 'failed', reason, detail, reqName);
  }

  onRadio(cmd, fromPos, site, sender) {
    const a = this.a, g = this.g;
    if (!a.alive || this.passive || this.isFFA() || !cmd) return false;
    if (sender && sender.team && sender.team !== a.team) return false;
    const normCmd = (typeof QolTactics !== 'undefined' && QolTactics.BotRadio && QolTactics.BotRadio.normCmd)
      ? (QolTactics.BotRadio.normCmd(cmd) || cmd)
      : (cmd === 'drop' ? 'drop_gun' : cmd);
    const reqName = (sender && sender.name) || '';
    if (a.defusing || a.planting) {
      this._emitRadioStatus(normCmd, 'failed', 'busy', a.defusing ? '拆弹中' : '安包中', reqName);
      return false;
    }
    const fp = fromPos
      ? new THREE.Vector3(fromPos.x || 0, fromPos.y || 0, fromPos.z || 0)
      : (sender && sender.pos ? sender.pos.clone() : a.pos.clone());
    this._lastRadioT = g.time;

    if (normCmd === 'drop_gun') {
      const canBuy = !!(g.mode && g.mode.canBuy && g.mode.canBuy(a));
      const infMoney = !!(g.mode && g.mode.infiniteMoney);
      const minBuyPrice = g.mut && g.mut.pistol ? 700 : (g.mut && g.mut.sniper ? 1700 : 1800);
      if (g.mut && g.mut.scout) {
        this._emitRadioStatus('drop_gun', 'failed', 'no_weapon', '', reqName);
        return false;
      }
      if (!canBuy) {
        this._emitRadioStatus('drop_gun', 'failed', 'cannot_buy', '', reqName);
        return false;
      }
      const hasSpareMoney = infMoney || a.money >= 2700 || (g.mut && g.mut.pistol && a.money >= 700) || (g.mut && g.mut.sniper && a.money >= 1700);
      const hasSparePrimary = !!(a.inv.primary && (infMoney || a.money >= minBuyPrice));
      if (hasSpareMoney || hasSparePrimary) {
        this.dropRequest = {
          active: true,
          fromPos: fp,
          sender: sender || (g.player && g.player.team === a.team ? g.player : null),
          requesterName: reqName,
          at: g.time,
          fulfilled: false,
        };
        this._emitRadioStatus('drop_gun', 'ack', '', '', reqName);
        this._emitRadioStatus('drop_gun', 'executing', '', '', reqName);
        return true;
      }
      this._emitRadioStatus('drop_gun', 'failed', 'insufficient_funds', `$${Math.round(a.money || 0)}`, reqName);
      return false;
    }

    const map = g.map;
    if (normCmd === 'follow') {
      const leader = sender || (g.player && g.player.team === a.team ? g.player : null);
      const destPos = (leader && leader.pos) ? leader.pos.clone() : fp;
      if (!this._hasPathTo(destPos)) {
        this._emitRadioStatus('follow', 'failed', 'unreachable_path', '', reqName);
        return false;
      }
      this._beginRadioCmd('follow', fp, null, sender, g.time + 24, destPos);
      this.task = { type: 'follow', target: leader, pos: fp, radio: true, radioCmd: 'follow', expires: g.time + 24 };
      this.repathT = 0;
      this._setRadioExecuting();
      return true;
    }
    if (normCmd === 'hold') {
      const guardPos = a.pos.distanceTo(fp) <= 12 ? fp : a.pos.clone();
      if (!this._hasPathTo(guardPos)) {
        this._emitRadioStatus('hold', 'failed', 'unreachable_path', '', reqName);
        return false;
      }
      const lookPt = (map && map.points && map.points.mid)
        ? map.points.mid.clone().add(this._vA.set(0, 1.4, 0))
        : guardPos.clone().add(this._vA.set(-Math.sin(a.yaw) * 8, 1.4, -Math.cos(a.yaw) * 8));
      this._beginRadioCmd('hold', fp, null, sender, g.time + 30, guardPos);
      this.task = { type: 'hold', pos: guardPos, look: lookPt, radio: true, radioCmd: 'hold', expires: g.time + 30 };
      this.repathT = 0;
      if (a.pos.distanceTo(guardPos) <= 2.2) {
        this._setRadioExecuting();
        this._completeRadioCmd();
      } else {
        this._setRadioExecuting();
      }
      return true;
    }
    if (normCmd === 'retake') {
      const B = g.mode && g.mode.bomb;
      const bombSite = (B && B.planted && B.site) ? B.site : (site && map && map.sites && map.sites[site] ? site : ((map && map.sites && map.sites.A) ? 'A' : (map && map.sites && map.sites.B ? 'B' : null)));
      const st = bombSite && map && map.sites && map.sites[bombSite];
      const destPos = (B && B.planted && B.pos) ? B.pos.clone() : (st && st.center ? st.center.clone() : null);
      if (!destPos) {
        this._emitRadioStatus('retake', 'failed', 'no_target', '', reqName);
        return false;
      }
      if (!this._hasPathTo(destPos)) {
        this._emitRadioStatus('retake', 'failed', 'unreachable_path', bombSite ? `${bombSite}点` : '', reqName);
        return false;
      }
      this._beginRadioCmd('retake', fp, bombSite, sender, g.time + 28, destPos);
      if (a.team === 'CT' && B && B.planted && !B.defused && !B.exploded) {
        this.task = { type: 'defuse', pos: destPos, urgent: true, grp: bombSite, radio: true, radioCmd: 'retake', expires: g.time + 28 };
      } else {
        const holds = map && map.holds && bombSite && map.holds[bombSite];
        const h = holds && holds.length ? holds[a.id % holds.length] : null;
        const holdDest = h && h.pos ? h.pos.clone() : destPos;
        const lookPt = h && h.look ? h.look.clone() : destPos.clone().add(this._vA.set(0, 1.4, 0));
        this.task = { type: 'hold', pos: holdDest, look: lookPt, urgent: true, grp: bombSite, radio: true, radioCmd: 'retake', expires: g.time + 28 };
      }
      this.repathT = 0;
      this._setRadioExecuting();
      return true;
    }
    if (normCmd === 'goA' || normCmd === 'goB') {
      const sKey = normCmd === 'goA' ? 'A' : 'B';
      const targetSite = (map && map.sites && map.sites[sKey]) ? sKey : (site && map && map.sites && map.sites[site] ? site : 'A');
      const st = map && map.sites && map.sites[targetSite];
      if (!st) {
        this._emitRadioStatus(normCmd, 'failed', 'no_target', '', reqName);
        return false;
      }
      const holds = map.holds && map.holds[targetSite];
      const h = holds && holds.length ? holds[a.id % holds.length] : null;
      const destPos = (a.inv.c4 && a.team === 'T')
        ? st.center.clone()
        : (h ? h.pos.clone() : st.center.clone());
      if (!this._hasPathTo(destPos)) {
        this._emitRadioStatus(normCmd, 'failed', 'unreachable_path', `${targetSite}点`, reqName);
        return false;
      }
      this._beginRadioCmd(normCmd, fp, targetSite, sender, g.time + 26, destPos);
      const lookPt = h && h.look ? h.look.clone() : st.center.clone().add(this._vA.set(0, 1.4, 0));
      if (a.team === 'T' && map.routes && map.routes[targetSite] && map.routes[targetSite].length && a.pos.distanceTo(st.center) > 24) {
        const rawRoute = pick(map.routes[targetSite]);
        const pts = [];
        for (const k of rawRoute) if (map.points && map.points[k]) pts.push(map.points[k].clone());
        if (pts.length) {
          const then = a.inv.c4
            ? { type: 'plant', pos: st.center.clone(), urgent: true, radio: true, radioCmd: normCmd }
            : { type: 'hold', pos: destPos, look: lookPt, grp: targetSite, radio: true, radioCmd: normCmd };
          this.task = { type: 'route', pts, i: 0, then, grp: targetSite, radio: true, radioCmd: normCmd };
          this.repathT = 0;
          this._setRadioExecuting();
          return true;
        }
      }
      if (a.inv.c4 && a.team === 'T' && !(g.mode && g.mode.bomb && g.mode.bomb.planted)) {
        this.task = { type: 'plant', pos: st.center.clone(), urgent: true, grp: targetSite, radio: true, radioCmd: normCmd };
      } else {
        this.task = { type: 'hold', pos: destPos, look: lookPt, grp: targetSite, radio: true, radioCmd: normCmd, expires: g.time + 26 };
      }
      this.repathT = 0;
      this._setRadioExecuting();
      return true;
    }
    if (normCmd === 'backup') {
      if (!this._hasPathTo(fp)) {
        this._emitRadioStatus('backup', 'failed', 'unreachable_path', '', reqName);
        return false;
      }
      this._beginRadioCmd('backup', fp, site || null, sender, g.time + 16, fp);
      this.task = { type: 'backup', pos: fp, look: fp.clone().add(this._vA.set(0, 1.4, 0)), urgent: true, radio: true, radioCmd: 'backup', expires: g.time + 16 };
      this.hearPos.copy(fp); this.hearT = g.time + 2;
      this.repathT = 0;
      this._setRadioExecuting();
      return true;
    }
    return false;
  }

  // ---------------- 战术黑板消费 & 动态转点 / 护包 / 保枪撤离 ----------------
  inferSite(pos) {
    const sites = this.g && this.g.map && this.g.map.sites;
    if (!sites || !pos) return null;
    let best = null, bd = 20;
    for (const k of ['A', 'B']) {
      const s = sites[k];
      if (!s || !s.center) continue;
      const d = Math.hypot(pos.x - s.center.x, pos.z - s.center.z);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  pickFleePos(bombPos) {
    const g = this.g, a = this.a, map = g.map;
    let best = null, bd = -1;
    const tryPt = (p) => {
      if (!p) return;
      const d = Math.hypot(p.x - bombPos.x, p.z - bombPos.z);
      if (d > bd) { bd = d; best = p; }
    };
    if (map && map.points) {
      for (const p of Object.values(map.points)) tryPt(p);
    }
    if (map && map.spawns && map.spawns[a.team]) {
      for (const p of map.spawns[a.team]) tryPt(p);
    }
    if (best && bd >= 18) return best.clone();
    // 回退：沿远离炸弹方向推 24m 并吸附导航点
    const dx = a.pos.x - bombPos.x, dz = a.pos.z - bombPos.z;
    const len = Math.hypot(dx, dz) || 1;
    return new THREE.Vector3(a.pos.x + (dx / len) * 24, a.pos.y, a.pos.z + (dz / len) * 24);
  }

  _iterSpots(bb) {
    if (!bb || !bb.spots) return [];
    if (Array.isArray(bb.spots)) return bb.spots;
    if (bb.spots instanceof Map) return Array.from(bb.spots.values());
    if (typeof bb.spots === 'object') return Object.values(bb.spots);
    return [];
  }

  updateTactics() {
    const a = this.a, g = this.g;
    if (this.passive || this.isFFA()) return;
    const bb = (g.blackboard && g.blackboard[a.team]) || null;

    // 1) 消费黑板上的无线电指令队列（兼容 game.js 直接写 blackboard.radioCmds）
    if (bb && Array.isArray(bb.radioCmds) && bb.radioCmds.length) {
      for (let i = 0; i < bb.radioCmds.length; i++) {
        const rc = bb.radioCmds[i];
        if (!rc || rc.t == null || rc.t <= this._lastRadioT || g.time - rc.t > 4) continue;
        if (rc.fromId && rc.fromId === a.id) continue;
        this.onRadio(rc.cmd, rc.fromPos, rc.site, rc.sender || null);
      }
    }

    // 清理过期的无线电任务 + Q04 执行进度/完成状态回报
    if (this.radioCmd && this.radioCmd.active) {
      const rc = this.radioCmd;
      const t = this.task;
      if (rc.cmd === 'follow' && t && t.type === 'follow') {
        const tgt = t.target;
        if (tgt && !tgt.alive) {
          this._failRadioCmd('no_target', '目标已阵亡');
          t.radio = false;
        } else if (tgt && a.pos.distanceTo(tgt.pos) <= 3.5) {
          this._completeRadioCmd();
        }
      } else if (rc.cmd === 'hold' && t && t.type === 'hold' && t.pos) {
        if (a.pos.distanceTo(t.pos) <= 2.4) {
          this._completeRadioCmd();
        }
      } else if (rc.cmd === 'retake' && t && t.pos) {
        const B = g.mode && g.mode.bomb;
        if (B && B.defused) {
          this._completeRadioCmd('已拆弹');
        } else if (a.pos.distanceTo(t.pos) <= 2.8) {
          this._completeRadioCmd(rc.site ? `${rc.site}点` : '');
        }
      } else if ((rc.cmd === 'goA' || rc.cmd === 'goB' || rc.cmd === 'backup') && t && t.pos) {
        if (a.pos.distanceTo(t.pos) <= 3.2) {
          this._completeRadioCmd(rc.site ? `${rc.site}点` : '');
        }
      }
    }
    if (this.task && this.task.radio && this.task.expires && g.time >= this.task.expires) {
      if (this.radioCmd && this.radioCmd.active) this._completeRadioCmd();
      if (this.task.type === 'follow' || this.task.type === 'backup') {
        this.task = { type: 'hold', pos: a.pos.clone(), look: a.pos.clone().add(this._vA.set(-Math.sin(a.yaw) * 8, 1.4, -Math.cos(a.yaw) * 8)) };
      } else {
        this.task.radio = false;
      }
    }

    if (!this.isObjMode()) return;
    const md = g.mode, B = md && md.bomb;

    // 2) C4 倒计时：CT 残局保枪（剩余时间 < 拆弹时间）与全员避爆撤离（timer < 4.5s）
    if (B && B.planted && !B.defused && !B.exploded) {
      const defusingMe = B.defuser === a || a.defusing;
      if (!defusingMe) {
        const defuseNeed = a.inv.defuser ? 5.0 : 10.0;
        const distB = a.pos.distanceTo(B.pos);
        const allyCanMakeIt = !!(B.defuser && B.defuser.alive && (((B.defuser.inv.defuser ? 5.0 : 10.0) - (B.defuseT || 0)) <= B.timer + 0.35));
        const ctImpossibleSave = a.team === 'CT' && !allyCanMakeIt && B.timer < (defuseNeed - 0.3) && (this.isSmart || B.timer < 4.5);
        const bombAboutToBlow = B.timer < (this.isSmart && a.team === 'T' ? 5.2 : 4.5) && distB < 21;
        if (ctImpossibleSave || bombAboutToBlow) {
          if (!this.task || this.task.type !== 'flee') {
            this.task = { type: 'flee', pos: this.pickFleePos(B.pos), urgent: true };
            this.repathT = 0;
          }
          return;
        }
      }
      return;
    }

    const radioLocked = !!(this.task && this.task.radio);

    // 3) CT 动态转点：发现 ≥2 名 T 或队友在某包点阵亡 / 目击 C4 携带者时延迟 1.2~2.5s 转点支援
    if (a.team === 'CT' && !radioLocked && bb) {
      const spots = this._iterSpots(bb);
      const count = { A: 0, B: 0 };
      const seenIds = { A: new Set(), B: new Set() };
      for (let i = 0; i < spots.length; i++) {
        const sp = spots[i];
        if (!sp || !sp.pos || (sp.t != null && g.time - sp.t > 6)) continue;
        const sk = sp.site || this.inferSite(sp.pos);
        if (sk === 'A' || sk === 'B') {
          const key = sp.id != null ? sp.id : (sp.actor ? sp.actor.id : i);
          if (!seenIds[sk].has(key)) { seenIds[sk].add(key); count[sk]++; }
        }
      }
      const deaths = { A: 0, B: 0 };
      if (Array.isArray(bb.deaths)) {
        for (let i = 0; i < bb.deaths.length; i++) {
          const dd = bb.deaths[i];
          if (!dd || !dd.pos || (dd.t != null && g.time - dd.t > 7)) continue;
          const sk = dd.site || this.inferSite(dd.pos);
          if (sk === 'A' || sk === 'B') deaths[sk]++;
        }
      }
      let carrierSite = null;
      if (bb.bombCarrierPos && (!bb.bombCarrierT || g.time - bb.bombCarrierT < 6)) {
        carrierSite = bb.bombCarrierSite || this.inferSite(bb.bombCarrierPos);
      }

      let hotSite = null;
      for (const sk of ['A', 'B']) {
        if (count[sk] >= 2 || carrierSite === sk || (deaths[sk] >= 1 && (count[sk] >= 1 || this.isSmart))) {
          if (!hotSite || count[sk] > count[hotSite]) hotSite = sk;
        }
      }
      const curGrp = this.task && this.task.grp;
      if (hotSite && curGrp !== hotSite && !(this.task && this.task.rotated && curGrp === hotSite)) {
        if (!this._rotPending || this._rotPending.site !== hotSite) {
          this._rotPending = { site: hotSite, at: g.time + rand(1.2, 2.5) };
        } else if (g.time >= this._rotPending.at) {
          const map = g.map;
          const holds = map && map.holds && map.holds[hotSite];
          const st = map && map.sites && map.sites[hotSite];
          const h = holds && holds.length ? holds[a.id % holds.length] : null;
          if (h || st) {
            this.task = {
              type: 'hold',
              pos: h ? h.pos.clone() : st.center.clone(),
              look: h && h.look ? h.look.clone() : st.center.clone().add(this._vA.set(0, 1.4, 0)),
              grp: hotSite,
              rotated: true,
            };
            this.repathT = 0;
            this._rotPending = null;
          }
        }
      }
    }

    // 4) T 方护送人类 C4 携带者前往玩家选定的进攻包点
    if (a.team === 'T' && !radioLocked && !a.inv.c4 && (!B || !B.dropped)) {
      const carrier = (B && B.carrier && B.carrier.alive && !B.carrier.isBot)
        ? B.carrier
        : g.actors.find((x) => x.alive && !x.isBot && x.team === 'T' && x.inv && x.inv.c4);
      const cPos = carrier ? carrier.pos : (bb && bb.bombCarrierIsHuman ? bb.bombCarrierPos : null);
      if (cPos) {
        const sites = g.map && g.map.sites;
        let chosenSite = (bb && bb.bombCarrierSite) || null;
        if (!chosenSite && sites && sites.A && sites.B) {
          const dA = Math.hypot(cPos.x - sites.A.center.x, cPos.z - sites.A.center.z);
          const dB = Math.hypot(cPos.x - sites.B.center.x, cPos.z - sites.B.center.z);
          if (Math.min(dA, dB) < 28 && Math.abs(dA - dB) > 5.5) chosenSite = dA < dB ? 'A' : 'B';
        }
        const distToCarrier = Math.hypot(a.pos.x - cPos.x, a.pos.z - cPos.z);
        if (chosenSite && this._escortSite !== chosenSite) {
          this._escortSite = chosenSite;
          const holds = g.map.holds && g.map.holds[chosenSite];
          const st = sites[chosenSite];
          const h = holds && holds.length ? holds[a.id % holds.length] : null;
          this.task = {
            type: 'hold',
            pos: h ? h.pos.clone() : st.center.clone(),
            look: st.center.clone().add(this._vA.set(0, 1.4, 0)),
            grp: chosenSite,
            escort: true,
          };
          this.repathT = 0;
        } else if (!chosenSite && distToCarrier > 15 && Math.hypot(cPos.x - this._escortLastPos.x, cPos.z - this._escortLastPos.z) > 4) {
          this._escortLastPos.set(cPos.x, cPos.y || 0, cPos.z);
          const ang = (a.id % 5) * 1.25;
          this.task = {
            type: 'hold',
            pos: new THREE.Vector3(cPos.x + Math.cos(ang) * 3.5, cPos.y || 0, cPos.z + Math.sin(ang) * 3.5),
            look: new THREE.Vector3(cPos.x, (cPos.y || 0) + 1.4, cPos.z - 8),
            escort: true,
          };
          this.repathT = 0;
        }
      }
    }
  }

  // F06: 统一体素烟雾与 HE 驱散缺口视线判定（与房主/客户端同源，且尊重关闭中的动态门阻挡）
  _isLineClearForBot(eye, pt) {
    const g = this.g;
    if (!g || !eye || !pt) return false;
    if (typeof g.visible === 'function' && !g.visible(eye, pt)) return false;
    if (typeof g.visible !== 'function' && g.world && typeof g.world.clear === 'function') {
      if (!g.world.clear(eye.x, eye.y, eye.z, pt.x, pt.y, pt.z)) return false;
    }
    const vu = (typeof window !== 'undefined' && window.VolumetricUtil)
      || (typeof VolumetricUtil !== 'undefined' ? VolumetricUtil : null);
    if (vu && typeof vu.isLineBlockedBySmoke === 'function') {
      if (vu.isLineBlockedBySmoke(eye, pt, g.time)) return false;
    }
    return true;
  }

  // ---------------- 感知 ----------------
  think() {
    const a = this.a, g = this.g;
    this.updateTactics();
    const eye = a.eyePos(this._e);
    const fwd = a.forward(this._d);
    const cosF = Math.cos(this.d.fov * 0.5 * DEG);
    let best = null, bestScore = Infinity;
    // 致盲 >= 0.4 时失去正常索敌视野（交由 tick() 致盲恐慌/撤退逻辑接管，消除 0.4~0.6 死区）
    if (a.blind < 0.4) {
      for (const e of g.actors) {
        if (!e.alive || !this.isEnemy(e)) continue;
        const head = g.aimPoint(e, 'head', _v1);
        const dx = head.x - eye.x, dy = head.y - eye.y, dz = head.z - eye.z, dist = Math.hypot(dx, dy, dz);
        if (dist > 95 || dist < 1e-4) continue;
        const known = e === this.target || (e === this.alertBy && g.time - this.alertT < 2.5);
        const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / dist;
        if (!known && dot < cosF) continue;
        // 远处、移动慢、蹲着的目标更难发现
        if (!known && dist > 30 && e.hspeed() < 1 && e.ducked && Math.random() < 0.4) continue;
        let vis = this._isLineClearForBot(eye, head);
        if (!vis) vis = this._isLineClearForBot(eye, g.aimPoint(e, 'chest', _v1));
        if (!vis) continue;
        const score = dist * (dot > 0.95 ? 0.7 : 1) * (e === this.target ? 0.6 : 1) * (this.isZombieMode() && !this.isZombie(a) && dist < 14 ? 0.55 : 1);
        if (score < bestScore) { bestScore = score; best = e; }
      }
    }
    if (best) {
      if (best !== this.target || !this.targetVisible) {
        if (best !== this.target || g.time - this.lastSeenT > 1.2) this.acquire(best);
        this.target = best;
      }
      this.targetVisible = true; this.lastSeenT = g.time; this.lastKnown.copy(best.pos);
    } else {
      this.targetVisible = false;
      if (this.target && (!this.target.alive || g.time - this.lastSeenT > 5)) this.target = null;
    }
    this.decide();
  }
  acquire(t) {
    const g = this.g;
    // AI 互殴适度放缓首枪反应与初误差，避免开局几秒内机器人互杀全灭导致对局过快；对真人玩家保持原难度不变
    const botDuel = !!(t && t.isBot);
    this.acquireT = g.time + (this.a.blind > 0 ? 0.5 : 0) + this.d.react * rand(-0.15, 0.35) + this.d.first + (botDuel ? 0.18 : 0);
    const dist = t.pos.distanceTo(this.a.pos);
    const e = this.d.err * rand(0.55, 1.25) * (t.hspeed() > 3 ? 1.3 : 1) * (dist > 40 ? 0.8 : 1) * (botDuel ? 1.35 : 1);
    const th = Math.random() * Math.PI * 2;
    this.errP = Math.sin(th) * e * 0.7; this.errY = Math.cos(th) * e;
    this.aimPart = Math.random() < this.d.head ? 'head' : 'body';
    this.burstLen = this.pickBurst(dist);
    this.strafeT = 0; this.slideDecided = false;
  }
  pickBurst(dist) {
    const def = this.a.def;
    if (!def.auto) return 1;
    const sp = this.d.spray;
    if (def.type === 'lmg') {
      if (def.negevRamp) return randi(18, 28 + Math.round(14 * sp));
      return dist > 26 ? randi(6, 10 + Math.round(6 * sp)) : randi(12, 20 + Math.round(12 * sp));
    }
    if (def.type === 'shotgun') return dist <= 12 ? 7 : randi(2, 4);
    if (def.type === 'smg') {
      if (dist > 28) return randi(2, 3 + Math.round(2 * sp));
      if (dist > 12) return randi(4, 6 + Math.round(5 * sp));
      return randi(8, 12 + Math.round(14 * sp));
    }
    // 压枪差的机器人中远距打短点射（否则后坐上飘全变成爆头）
    if (dist > 30) return randi(1, 2 + Math.round(sp));
    if (dist > 14) return randi(2, 3 + Math.round(3 * sp));
    return randi(5, 7 + Math.round(14 * sp));
  }

  _smokeNear(pos, rad = 3.5) {
    if (typeof Effects === 'undefined' || !Effects.smokes) return false;
    for (let i = 0; i < Effects.smokes.length; i++) {
      const s = Effects.smokes[i];
      if (s && s.r > 1.2 && Math.hypot(s.pos.x - pos.x, s.pos.z - pos.z) < rad) return true;
    }
    return false;
  }
  _fireNear(pos, rad = 4.0) {
    const fires = this.g && this.g.fires;
    if (!fires) return false;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (f && f.pos && Math.hypot(f.pos.x - pos.x, f.pos.z - pos.z) < rad) return true;
    }
    return false;
  }

  // ---------------- 生化危机专用决策（人类守高台/抢空投/炸尸群；母体多楼层围攻/破窗） ----------------
  decideZombie() {
    const a = this.a, g = this.g, md = g.mode;
    const amZombie = this.isZombie(a);

    if (amZombie) {
      let bestH = null, bestD = Infinity;
      for (const o of g.actors) {
        if (!o.alive || o === a || o.disconnected || this.isZombie(o)) continue;
        const d = a.pos.distanceTo(o.pos);
        if (d < bestD) { bestD = d; bestH = o; }
      }
      if (bestH) {
        this.state = 'hunt';
        this.setGoal(bestH.pos, 1.15);
      } else {
        this.state = 'task';
        const rp = g.nav ? g.nav.randomPoint() : null;
        if (rp) this.setGoal(rp, 2.5);
      }
      return;
    }

    if (this.isZombieHero(a)) {
      let nearZ = null, nearD = Infinity;
      for (const o of g.actors) {
        if (!o.alive || !this.isZombie(o)) continue;
        const d = a.pos.distanceTo(o.pos);
        if (d < nearD) { nearD = d; nearZ = o; }
      }
      if (nearZ) {
        this.state = 'hunt';
        this.setGoal(nearZ.pos, 1.0);
        return;
      }
    }

    const drops = (md && Array.isArray(md.supplyDrops) && md.supplyDrops)
      || (Array.isArray(g.supplyDrops) && g.supplyDrops)
      || null;
    let nearestZombieDist = Infinity;
    let clusterCenter = null;
    const zombies = [];
    for (const o of g.actors) {
      if (!o.alive || !this.isZombie(o)) continue;
      zombies.push(o);
      const dz = a.pos.distanceTo(o.pos);
      if (dz < nearestZombieDist) nearestZombieDist = dz;
    }
    if (drops && drops.length && nearestZombieDist > 7.5) {
      let bestDrop = null, bestDD = 22;
      for (const dr of drops) {
        if (!dr || dr.collected || dr.active === false || !dr.pos) continue;
        const dd = a.pos.distanceTo(dr.pos);
        if (dd < bestDD) { bestDD = dd; bestDrop = dr; }
      }
      if (bestDrop) {
        this.state = 'task';
        this.setGoal(bestDrop.pos, 1.2);
        return;
      }
    }

    if (!this.nade && zombies.length && (a.inv.nades.he > 0 || a.inv.nades.molotov > 0) && g.time - this._defNadeT > 5.5) {
      for (let i = 0; i < zombies.length; i++) {
        const z = zombies[i];
        const distZ = a.pos.distanceTo(z.pos);
        if (distZ < 6.5 || distZ > 26) continue;
        let nearCnt = 1;
        for (let j = 0; j < zombies.length; j++) {
          if (i !== j && z.pos.distanceTo(zombies[j].pos) < 5.5) nearCnt++;
        }
        if (nearCnt >= 2 || distZ < 15) { clusterCenter = z.pos; break; }
      }
      if (clusterCenter) {
        if (a.inv.nades.he > 0 && this.planNade('he', clusterCenter)) this._defNadeT = g.time;
        else if (a.inv.nades.molotov > 0 && this.planNade('molotov', clusterCenter)) this._defNadeT = g.time;
      }
    }

    const spots = g.map && Array.isArray(g.map.zombieHoldSpots) && g.map.zombieHoldSpots.length
      ? g.map.zombieHoldSpots
      : null;
    if (spots) {
      if (!this._zombieSpot) {
        const highSpots = spots.filter((s) => (s.elevation || (s.pos && s.pos.y) || 0) > 0.5);
        const pool = highSpots.length ? highSpots : spots;
        this._zombieSpot = pool[a.id % pool.length];
      }
      const sp = this._zombieSpot;
      if (sp && sp.pos) {
        this.task = {
          type: 'hold',
          pos: sp.pos.clone(),
          look: sp.look ? sp.look.clone() : sp.pos.clone().add(this._vA.set(0, 1.5, -10)),
        };
        this.state = 'task';
        this.setGoal(sp.pos, 3.0);
        return;
      }
    }
    const g0 = this.taskGoal();
    if (g0) { this.state = 'task'; this.setGoal(g0); }
  }

  // ---------------- 决策 ----------------
  decide() {
    const a = this.a, g = this.g;
    if (this.isZombieMode()) {
      if (this.targetVisible) { this.state = 'combat'; return; }
      this.decideZombie();
      return;
    }
    if (this.isKnifeArena()) {
      if (this.targetVisible) { this.state = 'combat'; return; }
      let bestE = null, bestD = Infinity;
      for (const o of g.actors) {
        if (!o.alive || !this.isEnemy(o) || o.disconnected) continue;
        const d = a.pos.distanceTo(o.pos);
        if (d < bestD) { bestD = d; bestE = o; }
      }
      if (bestE) {
        this.state = 'hunt';
        this.setGoal(bestE.pos, 1.3);
        return;
      }
    }
    let goal = null;
    if (this.targetVisible) { this.state = 'combat'; return; }
    if (this.task && this.task.urgent) {
      goal = this.taskGoal(); this.state = 'task';
      // CT 拆弹前封烟（灭火或遮蔽视线，且剩余时间充足）
      if (this.task.type === 'defuse' && a.team === 'CT' && a.inv.nades.smoke && !this.nade && !this._defuseSmokeDone && this.isObjMode()) {
        const B = g.mode && g.mode.bomb;
        if (B && B.planted && !B.defused && !B.exploded) {
          const db = a.pos.distanceTo(B.pos);
          const minT = a.inv.defuser ? 8.0 : 13.0;
          const burning = this._fireNear(B.pos, 4.0);
          if (B.timer > minT && db >= 1.5 && db <= 16 && (burning || !this._smokeNear(B.pos, 3.2))) {
            if (this.planNade('smoke', B.pos)) this._defuseSmokeDone = true;
          }
        }
      }
    } else if (this.target && g.time - this.lastSeenT < 5 && !(this.task && this.task.type === 'hold' && (this.task.radio || Math.random() < 0.6))) {
      goal = this.lastKnown; this.state = 'hunt';
      const d = a.pos.distanceTo(this.lastKnown);
      if (this.nadeUsedOn !== this.target && d > 7 && d < 24) {
        if (a.inv.nades.molotov && Math.random() < 0.32) {
          if (this.planNade('molotov', this.lastKnown)) this.nadeUsedOn = this.target;
        } else if (a.inv.nades.he && Math.random() < 0.25) {
          if (this.planNade('he', this.lastKnown)) this.nadeUsedOn = this.target;
        }
      }
    } else if (g.time - this.hearT < 4 && (!this.task || this.task.type !== 'hold' || this.hearT > g.time) && !(this.task && this.task.radio && this.task.type === 'hold')) {
      goal = this.hearPos; this.state = 'investigate';
      // CT 听到前压脚步：向通道投掷防御烟/火拖延
      if (a.team === 'CT' && this.isObjMode() && !this.nade && g.time - this._defNadeT > 12) {
        const B = g.mode && g.mode.bomb;
        if (!(B && B.planted)) {
          const dh = a.pos.distanceTo(this.hearPos);
          if (dh > 7.5 && dh < 22 && !this._smokeNear(this.hearPos, 3.8) && !this._fireNear(this.hearPos, 4.0)) {
            if (a.inv.nades.molotov && Math.random() < 0.45 && this.planNade('molotov', this.hearPos)) this._defNadeT = g.time;
            else if (a.inv.nades.smoke && Math.random() < 0.4 && this.planNade('smoke', this.hearPos)) this._defNadeT = g.time;
          }
        }
      }
    } else {
      goal = this.taskGoal(); this.state = 'task';
      if (!this.nade && this.isObjMode()) {
        const B = g.mode && g.mode.bomb;
        if (B && B.planted && !B.defused && !B.exploded) {
          const db = a.pos.distanceTo(B.pos);
          if (a.team === 'T' && a.inv.nades.molotov && B.defuser && db > 6 && db < 24 && Math.random() < 0.65) {
            this.planNade('molotov', B.pos);
          } else if (a.team === 'CT' && a.inv.nades.molotov && db > 8 && db < 22 && Math.random() < 0.2 && g.map.holds && g.map.holds[B.site] && g.map.holds[B.site].length) {
            // CT 仅燃烧远离 C4 (>=5.5m) 的 T 藏身点位，绝不烧自己待拆炸弹
            const h = pick(g.map.holds[B.site]);
            if (h && h.pos && h.pos.distanceTo(B.pos) >= 5.5) this.planNade('molotov', h.pos);
          }
        } else if (this.task && this.task.type === 'route' && a.inv.nades.molotov && !this.task.molyDone && this.task.pts && this.task.pts.length >= 2 && this.task.i >= this.task.pts.length - 2) {
          this.task.molyDone = true;
          const dest = this.task.pts[this.task.pts.length - 1];
          if (dest && a.pos.distanceTo(dest) > 7 && a.pos.distanceTo(dest) < 23 && Math.random() < 0.55) this.planNade('molotov', dest);
        } else if (a.team === 'CT' && this.task && this.task.type === 'hold' && this.task.look && g.time - this._defNadeT > 14 && this.holdT > 1.5 && this.holdT < 8) {
          // CT 开局架点防御性封烟/火控通道
          const dl = a.pos.distanceTo(this.task.look);
          if (dl > 8 && dl < 22 && !this._smokeNear(this.task.look, 4.2) && !this._fireNear(this.task.look, 4.2)) {
            const pSmoke = this.isSmart ? 0.14 : 0.06;
            if (a.inv.nades.smoke && Math.random() < pSmoke) {
              if (this.planNade('smoke', this.task.look)) this._defNadeT = g.time;
            }
          }
        }
      }
    }
    if (goal) this.setGoal(goal);
  }

  taskGoal() {
    const t = this.task, a = this.a;
    if (!t || t.delay > 0) return null;
    if (t.type === 'route') {
      while (t.i < t.pts.length - 1 && a.pos.distanceTo(t.pts[t.i]) < 3.5) t.i++;
      return t.pts[t.i];
    }
    if (t.type === 'follow') {
      const tgt = t.target;
      if (!tgt || !tgt.alive) return t.pos;
      const d = a.pos.distanceTo(tgt.pos);
      if (d < 3.2) return null;
      const ang = ((a.id % 4) - 1.5) * 0.7;
      const bx = Math.sin(tgt.yaw + ang) * 2.4, bz = Math.cos(tgt.yaw + ang) * 2.4;
      t.pos.set(tgt.pos.x + bx, tgt.pos.y, tgt.pos.z + bz);
      return t.pos;
    }
    if (t.type === 'backup') {
      if (a.pos.distanceTo(t.pos) < 3.8) {
        t.type = 'hold';
        t.urgent = false;
      }
      return t.pos;
    }
    return t.pos;
  }

  setGoal(goal, repathInterval) {
    const g = this.g, a = this.a;
    this.repathT -= 0.1;
    if (!this.goal || this.goal.distanceTo(goal) > 2.0 || this.repathT <= 0 || !this.path) {
      this.goal = this.goal || new THREE.Vector3();
      this.goal.copy(goal);
      this.path = g.nav.findPath(a.pos, goal, this.getFireHazards());
      this.pathIdx = this.path && this.path.length > 1 ? 1 : 0;
      this.repathT = repathInterval != null ? repathInterval : (4 + Math.random() * 2);
      if (this.radioCmd && this.radioCmd.active && this.task && this.task.radio) {
        if ((!this.path || this.path.length === 0) && a.pos.distanceTo(goal) > 2.2) {
          this._radioPathFails = (this._radioPathFails || 0) + 1;
          if (this._radioPathFails >= 2) {
            this._failRadioCmd('unreachable_path');
            this.task.radio = false;
          }
        } else {
          this._radioPathFails = 0;
        }
      }
    }
  }

  // ---------------- 燃烧弹火焰规避（读权威 g.fires + 忽略非伤友军火 + 沿墙滑移防困死角） ----------------
  avoidFire(c) {
    const fires = this.g && this.g.fires;
    if (!fires || !fires.length) return false;
    const a = this.a, W = this.g.world;
    let fx = 0, fz = 0, inFire = false;
    let nearestF = null, nearestD = Infinity;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (!this.isFireLethal(f)) continue;
      if (Math.abs(a.pos.y - f.pos.y) > 2.0) continue;
      const dx = a.pos.x - f.pos.x, dz = a.pos.z - f.pos.z;
      const d = Math.hypot(dx, dz);
      const lim = (f.r || 3.3) + 0.65;
      if (d < lim) {
        inFire = true;
        if (d < nearestD) { nearestD = d; nearestF = f; }
        const w = 1 + (lim - d) / lim;
        if (d > 1e-3) { fx += (dx / d) * w; fz += (dz / d) * w; }
        else { fx += -Math.sin(a.yaw); fz += -Math.cos(a.yaw); }
      }
    }
    if (!inFire) return false;
    const fl = Math.hypot(fx, fz) || 1;
    let ex = fx / fl, ez = fz / fl;

    // 检测径向逃离是否顶墙：顶墙时沿墙切向或最优可通行角度滑移脱困
    if (W) {
      const tr0 = W.traceHull(a.pos.x, a.pos.y + 0.3, a.pos.z, a.pos.x + ex * 1.2, a.pos.y + 0.3, a.pos.z + ez * 1.2, PHYS.hullHalf, PHYS.standH - 0.35);
      if (tr0.frac < 0.85) {
        let bestX = ex, bestZ = ez, bestScore = -1e9;
        const evalDir = (cx, cz) => {
          const tr = W.traceHull(a.pos.x, a.pos.y + 0.3, a.pos.z, a.pos.x + cx * 2.0, a.pos.y + 0.3, a.pos.z + cz * 2.0, PHYS.hullHalf, PHYS.standH - 0.35);
          let sc = tr.frac * 3.0;
          const nx = a.pos.x + cx * 1.3, nz = a.pos.z + cz * 1.3;
          if (this.g.nav && !isNaN(this.g.nav.heightAt(nx, nz, a.pos.y))) sc += 1.2;
          if (nearestF) {
            const dNow = Math.hypot(a.pos.x - nearestF.pos.x, a.pos.z - nearestF.pos.z);
            const dNext = Math.hypot(nx - nearestF.pos.x, nz - nearestF.pos.z);
            sc += (dNext - dNow) * 1.6;
          }
          if (sc > bestScore) { bestScore = sc; bestX = cx; bestZ = cz; }
        };
        // 先试碰撞法线的沿墙切向投影
        if (Math.hypot(tr0.nx, tr0.nz) > 0.5) {
          const dot = ex * tr0.nx + ez * tr0.nz;
          const tx = ex - tr0.nx * dot, tz = ez - tr0.nz * dot;
          const tl = Math.hypot(tx, tz);
          if (tl > 0.05) { evalDir(tx / tl, tz / tl); evalDir(-tx / tl, -tz / tl); }
        }
        // 再试 ±60°/±90°/±120° 侧翼脱困方向
        for (let i = 0; i < _FIRE_ESCAPE_ANGLES.length; i++) {
          const ang = _FIRE_ESCAPE_ANGLES[i];
          const ca = Math.cos(ang), sa = Math.sin(ang);
          evalDir(ex * ca - ez * sa, ex * sa + ez * ca);
        }
        ex = bestX; ez = bestZ;
      }
    }

    const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
    c.fwd = ex * -sy + ez * -cy;
    c.side = ex * cy + ez * -sy;
    c.duck = false;
    c.walk = false;
    this.repathT = 0;
    return true;
  }

  // ---------------- 致盲反应（a.blind >= 0.4：恐慌撤退/盲射，无死区） ----------------
  handleBlind(dt) {
    const a = this.a, g = this.g, c = a.cmd;
    if (!this._wasBlind) {
      this._wasBlind = true;
      this._blindSide = Math.random() < 0.5 ? -0.75 : 0.75;
    }
    this.nade = null;
    c.attack = false; c.attack2 = false; c.duck = false; c.use = false; c.sprint = false; c.walk = false;
    // 失明时轻微失向晃动并尝试向后/侧方撤入掩体
    a.yaw = wrapAngle(a.yaw + Math.sin(g.time * 6.5 + a.id) * 0.9 * dt);
    a.pitch = clamp(a.pitch + Math.cos(g.time * 4.2 + a.id) * 0.25 * dt, -0.5, 0.5);
    c.fwd = -0.85;
    c.side = this._blindSide;
    this.avoidFire(c);

    // 若刚交火或刚受击，短暂恐慌盲射（且避免误射正前方队友）
    const w = a.weapon, def = a.def;
    if ((g.time - this.lastSeenT < 2.2 || g.time - this.alertT < 2.0) && w && def && def.damage && w.mag > 0 && !a.reloading) {
      const eye = a.eyePos(this._e);
      const ahead = this._p.copy(eye).addScaledVector(a.forward(this._d), 8);
      if (this.isFFA() || !g.teammateInLine(a, eye, ahead)) {
        if (def.auto && !w.burst) {
          if (Math.sin(g.time * 14 + a.id) > 0.15) c.attack = true;
        } else if (Math.random() < dt * 3.5) {
          c.attackPressed = true;
        }
      }
    }
  }

  // ---------------- 每 tick ----------------
  tick(dt) {
    const a = this.a;
    if (!a.alive) return;
    const c = a.cmd;
    c.jumpPressed = false; c.duckPressed = false; c.attackPressed = false; c.attack2Pressed = false; c.usePressed = false; c.reload = false;
    c.walk = false; c.sprint = false;
    if (this.passive) { this.dummy(dt); return; }
    this._unscopeCD = Math.max(0, this._unscopeCD - dt);
    this._scopeCD = Math.max(0, this._scopeCD - dt);
    this.thinkT -= dt;
    if (this.thinkT <= 0) { this.thinkT = 0.09 + Math.random() * 0.04; this.think(); }
    this.burstPause = Math.max(0, this.burstPause - dt);

    // 致盲 >= 0.4 立即接管（恐慌盲射 + 后撤避火，不再冷静走位）
    if (a.blind >= 0.4) { this.handleBlind(dt); return; }
    this._wasBlind = false;

    const combat = !!(this.target && this.targetVisible);

    // 生化模式：最后幸存人类自动按 E 觉醒英雄 / 变异体适时触发嗜血暴走 (G)
    if (this.isZombieMode()) {
      const md = this.g.mode;
      if (!this.isZombie(a) && !this.isZombieHero(a)) {
        const canAwaken = !!(a.canBecomeHero || (md && typeof md.canAwakenHero === 'function' && md.canAwakenHero(a)));
        if (canAwaken) c.usePressed = true;
      } else if (this.isZombie(a)) {
        const underFire = (this.g.time - this.alertT < 1.5);
        const closeHuman = combat && this.target && this.target.pos.distanceTo(a.pos) < 14;
        if ((underFire || closeHuman) && this.g.time - this._rageTryT > 2.5) {
          this._rageTryT = this.g.time;
          c.skillPressed = true;
          c.rage = true;
          c.drop = true;
          if (md && typeof md.triggerZombieRage === 'function') md.triggerZombieRage(a);
        }
      }
    }

    if (this.nade && !combat) {
      const n = this.nade;
      a.yaw = wrapAngle(a.yaw + clamp(wrapAngle(n.yaw - a.yaw), -6 * dt, 6 * dt));
      a.pitch += clamp(n.pitch - a.pitch, -4 * dt, 4 * dt);
      this.runNade(dt);
      this.avoidFire(c);
      return;
    }
    if (this.nade && combat) this.nade = null;
    this.aim(dt, combat);
    if (combat) { this.combatMove(dt); this.shoot(dt); }
    else {
      c.attack = false; c.attack2 = false; c.duck = false; c.use = false;
      // 若路径上有未击碎玻璃/通风口，先快速瞄准并击碎通障
      if (this._breakTarget && !this._breakTarget.broken) {
        const br = this._breakTarget;
        const dBr = Math.hypot(br.center.x - a.pos.x, br.center.y - (a.pos.y + 1.0), br.center.z - a.pos.z);
        if (dBr > 7.5) {
          this._breakTarget = null;
        } else {
          this.navigate(dt);
          if (dBr <= 2.35 || a.def.type === 'knife') {
            c.attack = true;
            c.attackPressed = true;
          } else if (a.weapon && a.def && a.def.damage && (a.weapon.mag > 0 || this.g.infiniteAmmo) && !a.reloading) {
            if (a.def.auto) c.attack = true;
            else if (this.g.time >= a.nextFire + 0.05) c.attackPressed = true;
          } else {
            c.slotReq = this.bestLoadedSlot(dBr);
          }
          this.avoidFire(c);
          return;
        }
      } else if (this._breakTarget && this._breakTarget.broken) {
        this._breakTarget = null;
      }
      if (this.task && this.task.type === 'defuse' && this.task.pos.distanceTo(a.pos) < 1.4) {
        if (!this.avoidFire(c)) { c.fwd = 0; c.side = 0; c.use = true; }
        return;
      }
      if (this.task && this.task.type === 'plant' && this.g.map.inSite(a.pos) && a.inv.c4 && this.task.pos.distanceTo(a.pos) < 2.5) {
        if (!this.avoidFire(c)) {
          c.fwd = 0; c.side = 0;
          if (a.slot !== 'c4') c.slotReq = 'c4'; else c.attack = true;
        }
        return;
      }
      if (a.slot === 'c4' && (!this.task || this.task.type !== 'plant')) c.slotReq = this.bestLoadedSlot();
      // 逃离即将爆炸的 C4 时切刀加速冲刺
      if (this.task && this.task.type === 'flee' && a.slot !== 'knife') c.slotReq = 'knife';

      this.navigate(dt);
      const inFire = this.avoidFire(c);

      // hard/cosmic 认知级静步摸点：接近可疑敌情且未交火/未避火时按静步
      if (this.isSmart && !inFire && !a.sliding && (c.fwd !== 0 || c.side !== 0)) {
        const B = this.g.mode && this.g.mode.bomb;
        const tightClock = !!(B && B.planted && B.timer < 18);
        const fleeOrUrgent = !!(this.task && (this.task.type === 'flee' || this.task.type === 'backup' || this.task.urgent));
        if (!tightClock && !fleeOrUrgent && this.g.time - this.alertT > 2.5) {
          let stalkDist = Infinity;
          if ((this.state === 'hunt' || this.state === 'investigate') && this.goal) {
            stalkDist = a.pos.distanceTo(this.goal);
          } else if (this.g.blackboard && this.g.blackboard[a.team]) {
            const spots = this._iterSpots(this.g.blackboard[a.team]);
            for (let i = 0; i < spots.length; i++) {
              const sp = spots[i];
              if (sp && sp.pos && (sp.t == null || this.g.time - sp.t < 5)) {
                const sd = Math.hypot(a.pos.x - sp.pos.x, a.pos.z - sp.pos.z);
                if (sd < stalkDist) stalkDist = sd;
              }
            }
          }
          if (stalkDist > 3.5 && stalkDist < 16) c.walk = true;
        }
      }

      // 空闲时换弹 / 切回有弹主武器 / 自动退镜（修复 1->2->0 双击）
      const w = a.weapon;
      if (w && w.def.mag && w.mag === 0 && w.reserve === 0 && !this.g.infiniteAmmo) {
        const nextSlot = this.bestLoadedSlot();
        if (nextSlot !== a.slot) c.slotReq = nextSlot;
      } else if (w && w.def.mag && w.mag < w.def.mag * 0.5 && (w.reserve > 0 || this.g.infiniteAmmo) && !a.reloading && this.g.time - this.lastSeenT > 1.5) {
        c.reload = true;
      }
      if (a.slot === 'knife' && !(this.isKnifeArena() || this.isZombie(a) || this.isZombieHero(a) || (this.task && (this.task.knife || this.task.type === 'flee')))) {
        const loaded = this.bestLoadedSlot();
        if (loaded !== 'knife') c.slotReq = loaded;
      }
      if ((this.isKnifeArena() || this.isZombie(a) || this.isZombieHero(a)) && a.slot !== 'knife') {
        c.slotReq = 'knife';
      }
      if (a.scoped > 0 && this.g.time - this.lastSeenT > 2.5) this.unscope(c);
    }
  }

  aim(dt, combat) {
    const a = this.a, g = this.g;
    let ty = a.yaw, tp = a.pitch;
    const eye = a.eyePos(this._e);
    if (combat) {
      const p = g.aimPoint(this.target, this.aimPart, this._p);
      const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z;
      ty = yawOf(dx, dz); tp = Math.atan2(dy, Math.hypot(dx, dz));
      // 目标横移 → 误差增大（跟枪能力不足）
      const tv = this.target.vel, dist = Math.hypot(dx, dz) + 0.1;
      const lateral = Math.abs((tv.x * dz - tv.z * dx) / dist) / dist;
      const decay = this.d.errDecay * (this.target && this.target.isBot ? 0.72 : 1);
      const k = Math.exp(-decay * dt);
      this.errY = this.errY * k + (Math.random() - 0.5) * lateral * (1 - this.d.track) * 60 * dt;
      this.errP *= k;
      ty += this.errY * DEG; tp += this.errP * DEG;
      const pat = patternAt(a.def, a.recoilIdx);
      const recMul = (a.scoped && a.def.scopedRecoilMult) ? a.def.scopedRecoilMult : 1;
      tp -= (pat[0] * recMul + (a.aimPunchP || 0)) * DEG * this.d.spray;
      ty += (pat[1] * recMul - (a.aimPunchY || 0)) * DEG * this.d.spray;
    } else {
      if (this._breakTarget && !this._breakTarget.broken) {
        const bc = this._breakTarget.center;
        const dx = bc.x - eye.x, dy = bc.y - eye.y, dz = bc.z - eye.z;
        ty = yawOf(dx, dz);
        tp = Math.atan2(dy, Math.hypot(dx, dz));
      } else if (this._activeLadder) {
        const lad = this._activeLadder.ladder;
        ty = yawOf(-lad.nx, -lad.nz);
        tp = this._activeLadder.up ? 1.15 : -1.15;
      } else if (this.state === 'task' && this.task && this.task.type === 'hold' && this.task.pos.distanceTo(a.pos) < 2.5 && this.task.look) {
        this.sweep += dt * 0.6;
        const L = this.task.look;
        ty = yawOf(L.x - eye.x, L.z - eye.z) + Math.sin(this.sweep) * 0.25;
        tp = Math.atan2(L.y - eye.y, Math.hypot(L.x - eye.x, L.z - eye.z));
      } else if (this.alertBy && g.time - this.alertT < 1.5) {
        const p = this.alertBy.pos; ty = yawOf(p.x - eye.x, p.z - eye.z); tp = 0;
      } else if (this.state === 'investigate' || (this.state === 'hunt' && this.lastKnown)) {
        const p = this.state === 'hunt' ? this.lastKnown : this.hearPos;
        ty = yawOf(p.x - eye.x, p.z - eye.z); tp = Math.atan2(p.y + 1.4 - eye.y, Math.hypot(p.x - eye.x, p.z - eye.z));
      } else if (this.path && this.pathIdx < this.path.length) {
        const wp = this.path[Math.min(this.path.length - 1, this.pathIdx + 1)];
        const dx = wp.x - a.pos.x, dz = wp.z - a.pos.z;
        if (dx * dx + dz * dz > 0.5) ty = yawOf(dx, dz);
        tp = Math.atan2(wp.y + 1.5 - eye.y, Math.hypot(dx, dz) + 3);
      }
    }
    const dyaw = wrapAngle(ty - a.yaw), dp = tp - a.pitch;
    const kk = 1 - Math.exp(-dt * (combat ? 16 : 7));
    let sy = dyaw * kk, sp = dp * kk;
    const maxStep = this.d.turn * DEG * dt * (combat ? 1 : 0.55);
    const m = Math.hypot(sy, sp);
    if (m > maxStep) { sy *= maxStep / m; sp *= maxStep / m; }
    a.yaw = wrapAngle(a.yaw + sy);
    a.pitch = clamp(a.pitch + sp, -1.45, 1.45);
  }

  combatMove(dt) {
    const a = this.a, c = a.cmd, def = a.def, w = a.weapon;
    c.fwd = 0;
    const dist = this.target.pos.distanceTo(a.pos);

    // 生化变异体近战扑杀走位（高机动斜插 + 借跃扑台）
    if (this.isZombieMode() && this.isZombie(a)) {
      if (a.slot !== 'knife') c.slotReq = 'knife';
      c.fwd = 1;
      c.sprint = true;
      c.side = dist > 3.2 && dist < 16 ? Math.sin(this.g.time * 4.5 + a.id * 1.7) * 0.45 : 0;
      if (a.onGround && (this.target.pos.y > a.pos.y + 0.55 || (dist < 10 && dist > 2.8 && Math.random() < dt * 1.6))) {
        c.jumpPressed = true;
      }
      this.avoidFire(c);
      return;
    }

    // 刀锋竞技场 / 生化剑圣英雄：灵动走位拉扯 + 晃步骗刀身法
    if (this.isKnifeArena() || (this.isZombieMode() && this.isZombieHero(a))) {
      if (a.slot !== 'knife') c.slotReq = 'knife';
      const reach = this.meleeReach(def);
      this._knifeBaitT -= dt;
      if (this._knifeBaitT <= 0) {
        this._knifeBaitT = rand(0.24, 0.58);
        this.strafeDir = Math.random() < 0.5 ? -1 : 1;
        this._knifeBaitIn = dist > reach * 1.45 ? true : Math.random() < (0.58 + this.d.strafe * 0.2);
      }
      const R = _v1.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw));
      const nx = a.pos.x + R.x * this.strafeDir * 1.2, nz = a.pos.z + R.z * this.strafeDir * 1.2;
      const nh = this.g.nav ? this.g.nav.heightAt(nx, nz, a.pos.y) : a.pos.y;
      if (isNaN(nh) || Math.abs(nh - a.pos.y) > 0.7) this.strafeDir = -this.strafeDir;

      if (dist > reach * 2.1) {
        c.fwd = 1;
        c.side = this.strafeDir * 0.42;
        c.sprint = true;
      } else if (dist > reach * 0.85) {
        c.fwd = this._knifeBaitIn ? 1.0 : -0.55;
        c.side = this.strafeDir * (0.72 + this.d.strafe * 0.28);
        if (this.isSmart && a.onGround && Math.random() < dt * 1.2) c.jumpPressed = true;
      } else {
        c.fwd = dist < 0.9 ? -0.4 : 0.35;
        c.side = this.strafeDir * 0.85;
      }
      this.avoidFire(c);
      return;
    }

    // 弹药彻底耗尽：立刻切手枪或刀/电击枪，杜绝永久发呆
    if (w && def.mag && w.mag === 0 && w.reserve === 0 && !this.g.infiniteAmmo) {
      const nextSlot = this.bestLoadedSlot(dist);
      if (nextSlot !== a.slot) { c.slotReq = nextSlot; this.avoidFire(c); return; }
    }
    // 近距离主武器换弹/打空弹匣：立刻拔手枪补枪
    if (a.slot === 'primary' && (a.reloading || (w && w.mag === 0)) && dist < 14 && a.inv.secondary && a.inv.secondary.mag > 0) {
      c.slotReq = 'secondary';
      this.avoidFire(c);
      return;
    }

    if (a.sliding) { c.fwd = 1; c.side = 0; this.avoidFire(c); return; }   // 滑铲中保持方向
    // 刚发现敌人且正在全速奔跑：滑铲抢位（爆发式滑铲）
    if (!this.slideDecided) { this.slideDecided = true; if (this.slideCheck(dist > 6 && dist < 30 ? 0.55 : 0)) { c.fwd = 1; c.side = 0; this.avoidFire(c); return; } }

    // 狙击枪：7m 内被贴脸自动切手枪；中远距开镜急停
    if (def.type === 'sniper') {
      if (dist < 7 && a.inv.secondary && this.hasAmmo(a.inv.secondary)) {
        c.slotReq = 'secondary';
        this.avoidFire(c);
        return;
      }
      c.side = 0;
      if (!a.scoped && dist > 7 && this.g.time > a.nextFire - 0.1 && !a.reloading && this._scopeCD <= 0) {
        c.attack2Pressed = true;
        this._scopeCD = 0.25;
      } else if (a.scoped === 1 && dist > 38 && !a.reloading && this._scopeCD <= 0 && def.zoom && def.zoom.length > 1) {
        c.attack2Pressed = true;
        this._scopeCD = 0.35;
      } else if (a.scoped > 0 && dist <= 7) {
        this.unscope(c);
      }
      this.counterStrafe(c);
      this.avoidFire(c);
      return;
    }

    // 带镜步枪（AUG / SG 553 / Mk14 EBR 变倍精确步枪 / 弓弩）：按距离分级开镜
    if (this.isOpticRifle(def)) {
      if (def.opticType === 'dmr') {
        if (!a.scoped && dist > 10 && !a.reloading && this._scopeCD <= 0) {
          c.attack2Pressed = true;
          this._scopeCD = 0.25;
        } else if (a.scoped === 1 && dist > 28 && !a.reloading && this._scopeCD <= 0) {
          c.attack2Pressed = true;
          this._scopeCD = 0.35;
        } else if (a.scoped > 0 && dist < 8) {
          this.unscope(c);
        }
      } else if (!a.scoped && dist > 18 && !a.reloading && this._scopeCD <= 0) {
        c.attack2Pressed = true;
        this._scopeCD = 0.25;
      } else if (a.scoped > 0 && dist < 12) {
        this.unscope(c);
      }
    }

    // W05 战术防暴盾走位：推进或受压时举盾推进，近距窗口收盾射击
    if (def.riotShield) {
      const underFire = (this.g.time - this.alertT) < 1.2;
      const wantShield = dist > 9.5 || (underFire && dist > 5.0);
      if (wantShield !== !!a.shieldRaised && this._scopeCD <= 0) {
        c.attack2Pressed = true;
        this._scopeCD = 0.45;
      }
      c.fwd = dist > 5.5 ? 0.9 : 0.2;
      c.side = this.strafeMove ? this.strafeDir * 0.55 : 0;
      this.avoidFire(c);
      return;
    }

    // 电击枪 Zeus x27：高速贴近至 5.3m 内一击电杀
    if (def.type === 'zeus') {
      if (w && w.mag <= 0) {
        c.slotReq = this.bestLoadedSlot(dist);
      } else {
        c.fwd = dist > 3.5 ? 1 : 0.3;
        c.side = Math.sin(this.g.time * 4 + a.id) * 0.45;
        if (dist > 6) c.sprint = true;
      }
      this.avoidFire(c);
      return;
    }

    if (def.type === 'knife' || def.type === 'grenade' || def.type === 'c4') {
      const loaded = this.bestLoadedSlot(dist);
      if (loaded !== 'knife') c.slotReq = loaded;
      else {
        c.fwd = 1; c.side = 0;
        if (def.type === 'knife') c.sprint = true;
      }
      this.avoidFire(c);
      return;
    }

    // 霰弹枪（Nova / XM1014 / AA-12）、重机枪（M249 / Negev）与冲锋枪（MP9 / P90 / Vector）走位
    const isShotgun = def.type === 'shotgun';
    const isSmg = def.type === 'smg';
    const isLmg = def.type === 'lmg';
    const zombieHuman = this.isZombieMode() && !this.isZombie(a);
    this.strafeT -= dt;
    if (this.strafeT <= 0) {
      const strafeProb = isSmg || isShotgun ? Math.min(1, this.d.strafe + 0.3) : this.d.strafe;
      this.strafeMove = !this.strafeMove && Math.random() < strafeProb;
      if (this.strafeMove) {
        this.strafeDir = Math.random() < 0.5 ? -1 : 1;
        const R = _v1.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw));
        const nx = a.pos.x + R.x * this.strafeDir * 1.4, nz = a.pos.z + R.z * this.strafeDir * 1.4;
        const h = this.g.nav.heightAt(nx, nz, a.pos.y);
        if (isNaN(h) || Math.abs(h - a.pos.y) > 0.6) this.strafeDir = -this.strafeDir;
        this.strafeT = rand(0.22, 0.5);
      } else this.strafeT = rand(0.3, 0.75) * (1.25 - this.d.strafe * 0.5);
    }

    if (zombieHuman) {
      if (dist < 11) {
        const bx = a.pos.x + Math.sin(a.yaw) * 1.5, bz = a.pos.z + Math.cos(a.yaw) * 1.5;
        const bh = this.g.nav ? this.g.nav.heightAt(bx, bz, a.pos.y) : NaN;
        c.fwd = (!isNaN(bh) && Math.abs(bh - a.pos.y) < 0.65) ? -0.95 : 0;
      } else {
        c.fwd = 0;
      }
      c.side = this.strafeMove ? this.strafeDir * 0.65 : 0;
    } else if (isShotgun) {
      c.fwd = dist > 5.5 ? 1 : (dist < 2.2 ? -0.4 : 0.25);
      c.side = this.strafeMove ? this.strafeDir : 0;
    } else if (isSmg) {
      c.fwd = (dist > 10 && dist < 28) ? 0.85 : 0;
      c.side = this.strafeMove ? this.strafeDir : 0;
      if (!this.strafeMove && dist >= 22) this.counterStrafe(c);
    } else if (isLmg) {
      this.counterStrafe(c);
      c.duck = a.recoilIdx > 4 && dist > 12;
    } else {
      if (this.strafeMove && a.recoilIdx < 2) c.side = this.strafeDir;
      else this.counterStrafe(c);
      if (dist > 45 && def.type === 'pistol') c.fwd = 0.6;
      c.duck = this.crouchSpray && a.recoilIdx > 3 && dist > 10 && !a.scoped;
    }
    this.avoidFire(c);
  }

  // 满足条件则按下蹲触发滑铲（实际是否滑出由 Actor 物理判定：需接近满速且朝前）
  slideCheck(p, wx, wz, room) {
    const a = this.a, def = a.def;
    if (a.sliding || a.slideCD > 0 || !a.onGround || a.scoped || def.type === 'c4') return false;
    if (Math.random() > p * this.d.slide) return false;
    const hs = a.hspeed();
    if (hs < def.speed * 0.8) return false;
    const fx = -Math.sin(a.yaw), fz = -Math.cos(a.yaw);
    if ((a.vel.x * fx + a.vel.z * fz) < hs * 0.7) return false;
    if (wx !== undefined && (wx * fx + wz * fz) < 0.9) return false;      // 朝向与路径一致才滑
    // 前方 4m 内无障碍
    const W = this.g.world, e = a.pos;
    const tr = W.traceHull(e.x, e.y + 0.3, e.z, e.x + fx * 4, e.y + 0.3, e.z + fz * 4, PHYS.hullHalf, PHYS.crouchH - 0.3);
    if (tr.frac < 1) return false;
    a.cmd.duckPressed = true; a.cmd.duck = false;
    return true;
  }
  counterStrafe(c) {
    const a = this.a;
    const R = _v1.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw)), F = _v2.set(-Math.sin(a.yaw), 0, -Math.cos(a.yaw));
    const lat = a.vel.x * R.x + a.vel.z * R.z, lon = a.vel.x * F.x + a.vel.z * F.z;
    c.side = Math.abs(lat) > 0.6 ? -Math.sign(lat) : 0;
    c.fwd = Math.abs(lon) > 0.6 ? -Math.sign(lon) : c.fwd;
  }

  shoot(dt) {
    const a = this.a, g = this.g, c = a.cmd, def = a.def, w = a.weapon;
    c.attack = false; c.attack2 = false;
    // 近战武器 / 异变利爪 / 唐横刀 / 双刃战斧：按武器 meleeRange 精确出刀
    if (def.type === 'knife') {
      if (this.target && this.target.isBot && g.time < this.acquireT + 0.22) return;
      const dist = this.target.pos.distanceTo(a.pos);
      const reach = this.meleeReach(def);
      if (dist <= reach * 0.78) { c.attack2 = true; c.attack2Pressed = true; }
      else if (dist <= reach * 1.05) { c.attack = true; c.attackPressed = true; }
      return;
    }
    if (g.time < this.acquireT + this.d.react) return;
    if (!w || !def.damage) return;
    if (w.mag === 0) {
      if (w.reserve > 0 || g.infiniteAmmo) c.reload = true;
      else c.slotReq = this.bestLoadedSlot(this.target.pos.distanceTo(a.pos));
      return;
    }
    if (a.reloading) return;
    const autoFire = def.auto && !w.burst;
    if (this.burstPause > 0 && autoFire) return;

    const eye = a.eyePos(this._e);
    const p = g.aimPoint(this.target, this.aimPart, this._p);
    const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z, dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-4) return;

    // 电击枪 Zeus x27：仅在有效射程内（<= 5.3m）发射
    if (def.type === 'zeus') {
      const maxR = def.maxRange ? def.maxRange - 0.3 : 5.3;
      if (dist > maxR) return;
    }

    const pat = patternAt(def, a.recoilIdx);
    const recMul = (a.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
    const dir = dirFromAngles(
      a.yaw - (pat[1] * recMul - (a.aimPunchY || 0)) * DEG,
      a.pitch + (pat[0] * recMul + (a.aimPunchP || 0)) * DEG,
      this._d,
    );
    const cosErr = (dir.x * dx + dir.y * dy + dir.z * dz) / dist;
    const err = Math.acos(clamp(cosErr, -1, 1));
    const rad = this.aimPart === 'head' ? 0.12 : 0.2;
    const tol = Math.atan2(rad, dist) * (1.3 + (1 - this.d.stopShoot) * 1.5) + (def.type === 'shotgun' || def.type === 'zeus' ? 0.035 : 0.004);
    const hs = a.hspeed();
    const accurate = hs <= def.speed * 0.36
      || dist < 7
      || (def.type === 'smg' && hs < def.speed * 0.85 && dist < 20)
      || (def.type === 'shotgun' && dist < 16)
      || def.type === 'zeus'
      || Math.random() > this.d.stopShoot;
    // 仅狙击枪在 >7m 时强制开镜；带镜步枪（AUG/SG553/Mk14）允许腰射
    if (def.type === 'sniper' && !a.scoped && dist > 7) return;
    if (def.riotShield && a.shieldRaised) return;
    if (def.leverAction && (w.leverCycleLeft || 0) > 1e-6) return;
    if (err > tol || !accurate) return;
    if (!this.isFFA() && g.teammateInLine(a, eye, p)) return;

    // W02 双管霰弹枪：8.5m 内且满 2 发时右键双管齐发，否则单管点射
    if (def.doubleBarrel) {
      if (g.time >= a.nextFire) {
        if (w.mag >= 2 && dist < 8.5) c.attack2Pressed = true;
        else c.attackPressed = true;
      }
      return;
    }

    // R8 战术左轮：近距右键扇击速射，中远距左键蓄力精准重击
    if (def.chargeFire) {
      if (def.fanFire && dist < 7.5) {
        if (g.time >= a.nextFire) { c.attack2 = true; c.attack2Pressed = true; }
      } else {
        c.attack = true;
      }
      return;
    }

    if (autoFire) {
      c.attack = true;
      // 生化人类对逼近尸潮保持全自动击退火力，或 ≤12m 近距离保持全自动扫射
      const suppressZombie = this.isZombieMode() && !this.isZombie(a) && dist < 24;
      if (!suppressZombie && (dist > 12 || this.d.spray < 0.2)) {
        if (a.recoilIdx >= this.burstLen) {
          c.attack = false;
          const bpMul = (this.target && this.target.isBot) ? 1.35 : 1;
          this.burstPause = (dist > 25 ? rand(0.28, 0.48) : dist > 12 ? rand(0.18, 0.34) : rand(0.16, 0.24)) * bpMul;
          this.burstLen = this.pickBurst(dist);
        }
      }
    } else if (g.time >= a.nextFire + (def.type === 'pistol' ? rand(0.02, 0.18) * (1.2 - this.d.track) : 0.05)) {
      c.attackPressed = true;
    }
  }

  _jitterWalkable(base, radius) {
    const nav = this.g.nav;
    const refY = base && Number.isFinite(base.y) ? base.y : this.a.pos.y;
    for (let k = 0; k < 6; k++) {
      const cx = base.x + rand(-radius, radius);
      const cz = base.z + rand(-radius, radius);
      const h = nav.heightAt(cx, cz, refY);
      if (!isNaN(h)) return new THREE.Vector3(cx, h, cz);
    }
    return null;
  }

  // F03: 机器人检测前方路径上的关闭动态门并主动调用 toggleDoor 开门通行
  _tryOpenPathDoor(moveX, moveZ) {
    const a = this.a, g = this.g, W = g && g.world;
    if (!W || !Array.isArray(W.doors) || !W.doors.length) return false;
    const now = g.time || 0;
    const eye = a.eyePos(this._e);
    let targetDoor = null;

    // 1. 优先沿移动方向向前射线检测（最精确，直接命中阻挡路径的闭门）
    if (typeof W.raycast === 'function' && (Math.abs(moveX) + Math.abs(moveZ)) > 1e-4) {
      const mLen = Math.hypot(moveX, moveZ) || 1;
      const rh = W.raycast(eye.x, a.pos.y + 1.0, eye.z, moveX / mLen, 0, moveZ / mLen, 2.35, this._doorRay || (this._doorRay = {}));
      if (rh && rh.doorId && typeof W.getDoor === 'function') {
        const dHit = W.getDoor(rh.doorId);
        if (dHit && !dHit.isOpen) targetDoor = dHit;
      }
    }

    // 2. 兜底扫描前方 2.4m 内的关闭动态门
    if (!targetDoor) {
      const mLen = Math.hypot(moveX, moveZ);
      const ux = mLen > 1e-4 ? moveX / mLen : -Math.sin(a.yaw);
      const uz = mLen > 1e-4 ? moveZ / mLen : -Math.cos(a.yaw);
      let bestDist = 2.45;
      for (let i = 0; i < W.doors.length; i++) {
        const dr = W.doors[i];
        if (!dr || dr.isOpen) continue;
        if (a.pos.y + 1.7 < dr.minY || a.pos.y > dr.maxY + 0.25) continue;
        const dx = dr.center.x - a.pos.x, dz = dr.center.z - a.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > bestDist || dist < 1e-4) continue;
        const dot = (dx * ux + dz * uz) / dist;
        if (dot < 0.28) continue;
        bestDist = dist;
        targetDoor = dr;
      }
    }

    if (!targetDoor) return false;
    if (this._lastDoorId === targetDoor.id && (now - this._lastDoorTryT) < 0.55) return false;
    this._lastDoorId = targetDoor.id;
    this._lastDoorTryT = now;

    let res = null;
    if (typeof W.toggleDoor === 'function') {
      res = W.toggleDoor(targetDoor.id, a.pos, { actor: a, byBot: true, time: now });
    } else if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.toggleDoor === 'function') {
      res = EnvInteract.toggleDoor(W, targetDoor.id, a.pos, { actor: a, byBot: true, time: now });
    }
    if (res && res.changed) {
      this._doorPauseT = 0.18;
      return true;
    }
    return false;
  }

  navigate(dt) {
    const a = this.a, c = a.cmd, W = this.g && this.g.world;
    c.fwd = 0; c.side = 0;
    this._activeLadder = null;
    if (this._doorPauseT > 0) {
      this._doorPauseT = Math.max(0, this._doorPauseT - dt);
      return;
    }

    // 临时卡角脱困侧移
    if (this._unstuckT > 0) {
      this._unstuckT -= dt;
      c.fwd = 0.45; c.side = this._unstuckSide * 0.85;
      return;
    }
    // 临时逃逸路点（用于目标任务卡死时先拉离障碍再继续原目标）
    if (this._escapeWp) {
      const edx = this._escapeWp.x - a.pos.x, edz = this._escapeWp.z - a.pos.z, ed = Math.hypot(edx, edz);
      if (ed < 0.85) {
        this._escapeWp = null;
        this.repathT = 0;
      } else {
        const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
        const wx = edx / ed, wz = edz / ed;
        c.fwd = wx * -sy + wz * -cy;
        c.side = wx * cy + wz * -sy;
        return;
      }
    }

    if (!this.path || this.pathIdx >= this.path.length) {
      if (this.task && this.task.type === 'hold') { this.holdT += dt; }
      return;
    }
    const wp = this.path[this.pathIdx];
    const last = this.pathIdx === this.path.length - 1;

    // 1) 可破坏玻璃/通风口路段：提前锁定前方未碎面板并开火/刀劈通障
    if (wp.breakableId && W && typeof W.getBreakable === 'function') {
      const br = W.getBreakable(wp.breakableId);
      if (br && !br.broken && a.pos.distanceTo(wp) < 6.0) {
        this._breakTarget = br;
      }
    } else if (!last && this.path[this.pathIdx + 1] && this.path[this.pathIdx + 1].breakableId && W && typeof W.getBreakable === 'function') {
      const br = W.getBreakable(this.path[this.pathIdx + 1].breakableId);
      if (br && !br.broken && a.pos.distanceTo(this.path[this.pathIdx + 1]) < 5.5) {
        this._breakTarget = br;
      }
    }

    // 2) NavGrid 3.0 垂直攀爬梯路段 (type: 'ladder')
    if (wp.linkType === 'ladder' && wp.ladder) {
      const lad = wp.ladder;
      const goingUp = wp.ladderDir !== 'down' && wp.y > a.pos.y + 0.4;
      const arrivedY = goingUp ? (a.pos.y >= lad.topY - 0.35) : (a.pos.y <= lad.bottomY + 0.5);
      const dTop = Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z);
      if (arrivedY && dTop < 1.35) {
        this.pathIdx++;
        this._ladderClimbT = 0;
        return;
      }
      const inLad = !!(a.onLadder || (W && W.checkLadder && W.checkLadder(a.pos, PHYS.hullHalf + 0.15, a.hullH()) === lad));
      if (inLad || Math.hypot(lad.cx - a.pos.x, lad.cz - a.pos.z) < 0.95) {
        this._activeLadder = { ladder: lad, up: goingUp };
        this._ladderClimbT += dt;
        if (arrivedY) {
          const sx = wp.x - a.pos.x, sz = wp.z - a.pos.z, sl = Math.hypot(sx, sz) || 1;
          const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
          c.fwd = (sx / sl) * -sy + (sz / sl) * -cy;
          c.side = (sx / sl) * cy + (sz / sl) * -sy;
        } else {
          c.fwd = 1; c.side = 0;
        }
        if (this._ladderClimbT > 6.5) { this._ladderClimbT = 0; this.repathT = 0; this.path = null; }
        return;
      }
      const tx = lad.cx + lad.nx * 0.25, tz = lad.cz + lad.nz * 0.25;
      const ldx = tx - a.pos.x, ldz = tz - a.pos.z, ld = Math.hypot(ldx, ldz) || 1;
      const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
      c.fwd = (ldx / ld) * -sy + (ldz / ld) * -cy;
      c.side = (ldx / ld) * cy + (ldz / ld) * -sy;
      return;
    }

    // 3) NavGrid 3.0 气流弹跳板路段 (type: 'jumppad')
    if (wp.linkType === 'jumppad' && wp.jumpPad) {
      const pad = wp.jumpPad;
      const dLand = Math.hypot(wp.x - a.pos.x, wp.z - a.pos.z);
      if (dLand < 1.8 && Math.abs(wp.y - a.pos.y) < 1.4 && a.onGround) {
        this.pathIdx++;
        this._jumpPadAirT = 0;
        return;
      }
      if (!a.onGround) {
        this._jumpPadAirT += dt;
        const d = Math.max(0.01, dLand);
        const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
        c.fwd = ((wp.x - a.pos.x) / d) * -sy + ((wp.z - a.pos.z) / d) * -cy;
        c.side = ((wp.x - a.pos.x) / d) * cy + ((wp.z - a.pos.z) / d) * -sy;
        return;
      }
      const pdx = pad.center.x - a.pos.x, pdz = pad.center.z - a.pos.z, pd = Math.hypot(pdx, pdz) || 1;
      const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
      c.fwd = (pdx / pd) * -sy + (pdz / pd) * -cy;
      c.side = (pdx / pd) * cy + (pdz / pd) * -sy;
      c.sprint = true;
      return;
    }

    // 4) 常规平面/斜坡/高台跳落移动
    const dx = wp.x - a.pos.x, dz = wp.z - a.pos.z, d = Math.hypot(dx, dz);
    if (d < 1e-4) {
      if (Math.abs(wp.y - a.pos.y) < 1.8 || !last) { this.pathIdx++; return; }
      c.fwd = 0.5; c.side = (a.id & 1) ? 0.5 : -0.5;
      this.repathT = 0;
      return;
    }
    const yTol = wp.linkType === 'drop' ? 1.5 : 1.2;
    if (d < (last ? 0.55 : 0.95) && Math.abs(wp.y - a.pos.y) < yTol) { this.pathIdx++; return; }
    const wx = dx / d, wz = dz / d;
    if (this._tryOpenPathDoor(wx, wz)) return;
    const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
    c.fwd = wx * -sy + wz * -cy;
    c.side = wx * cy + wz * -sy;
    if (this.isZombie(a) || this.isKnifeArena()) c.sprint = true;
    if (last && d < 2 && !this.isZombie(a)) { c.fwd *= 0.6; c.side *= 0.6; }
    if (a.sliding) { c.fwd = Math.max(c.fwd, 0.7); }
    else if (!last && d > 5 && Math.abs(wp.y - a.pos.y) < 0.3 && !c.walk && !this.isZombie(a)) {
      const hurry = this.state === 'hunt' || (this.task && (this.task.urgent || this.task.type === 'route' || this.task.type === 'flee'));
      if (Math.random() < dt * (hurry ? 0.5 : 0.18)) this.slideCheck(1, wx, wz, d);
    }

    // 卡住检测与脱困（若正前方被可碎玻璃/通风口阻挡，立即锁定破障而非盲目绕行）
    if (!a.onGround && a.vel.y < -1.0 && wp.linkType === 'drop') return;
    this.stuckT += dt;
    if (this.stuckT > 0.8) {
      if (this.stuckRef.distanceTo(a.pos) < 0.35) {
        if (W && W.raycast) {
          const eye = a.eyePos(this._e);
          const fwd = a.forward(this._d);
          const rh = W.raycast(eye.x, eye.y, eye.z, fwd.x, fwd.y, fwd.z, 2.5, this._brkRay || (this._brkRay = {}));
          if (rh && rh.doorId && W.getDoor) {
            const dr = W.getDoor(rh.doorId);
            if (dr && !dr.isOpen && typeof W.toggleDoor === 'function') {
              W.toggleDoor(dr.id, a.pos, { actor: a, byBot: true, time: this.g.time || 0 });
              this._doorPauseT = 0.18;
              this.stuckRef.copy(a.pos); this.stuckT = 0;
              return;
            }
          }
          if (rh && rh.breakableId && W.getBreakable) {
            const br = W.getBreakable(rh.breakableId);
            if (br && !br.broken) {
              this._breakTarget = br;
              this.stuckRef.copy(a.pos); this.stuckT = 0;
              return;
            }
          }
        }
        c.jumpPressed = true;
        this.stuckCount++;
        const hz = this.getFireHazards();
        if (this.stuckCount === 1) {
          this._unstuckT = 0.35;
          this._unstuckSide = Math.random() < 0.5 ? -1 : 1;
        } else if (this.task) {
          const t = this.task;
          if (t.type === 'roam') {
            t.pos = this.g.randomGoal(a);
          } else if (t.type === 'route' && t.pts && t.pts.length) {
            const j = this._jitterWalkable(t.pts[t.i], 2.4);
            if (j) t.pts[t.i] = j;
            else if (t.i < t.pts.length - 1) t.i++;
          } else if (t.type === 'hold' || t.type === 'backup' || t.type === 'flee') {
            if (t.grp && this.g.map && this.g.map.holds && this.g.map.holds[t.grp] && this.g.map.holds[t.grp].length > 1) {
              const h = pick(this.g.map.holds[t.grp]);
              t.pos = h.pos.clone();
              if (h.look) t.look = h.look.clone();
            } else {
              const j = this._jitterWalkable(t.pos, 2.6);
              if (j) t.pos = j;
            }
          } else {
            const esc = this._jitterWalkable(a.pos, 2.8);
            if (esc) this._escapeWp = esc;
          }
          this.stuckCount = 0;
        }
        const tgt = this.taskGoal() || this.goal || wp;
        this.path = this.g.nav.findPath(a.pos, tgt, hz);
        this.pathIdx = this.path && this.path.length > 1 ? 1 : 0;
      } else {
        this.stuckCount = 0;
      }
      this.stuckRef.copy(a.pos); this.stuckT = 0;
    }
  }

  // 靶场假人：原地 AD 晃动（staticDummy=true 时静止站立面向玩家）
  dummy(dt) {
    const a = this.a, c = a.cmd;
    c.attack = false; c.attack2 = false; c.fwd = 0;
    if (this.staticDummy) {
      c.side = 0; c.duck = false; c.jumpPressed = false;
    } else {
      this.dummyT -= dt;
      if (this.dummyT <= 0) {
        this.dummyT = rand(0.3, 1.1);
        this.strafeDir = Math.random() < 0.45 ? 0 : (Math.random() < 0.5 ? -1 : 1);
        const R = _v1.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw));
        if (this.strafeDir && this.task && this.task.pos) {
          const off = _v2.subVectors(a.pos, this.task.pos);
          if (Math.abs(off.x * R.x + off.z * R.z) > 2.5) this.strafeDir = -Math.sign(off.x * R.x + off.z * R.z);
        }
        if (Math.random() < 0.12) c.jumpPressed = true;
        c.duck = Math.random() < 0.15;
      }
      c.side = this.strafeDir;
    }
    const P = this.g.player;
    if (P) { const dx = P.pos.x - a.pos.x, dz = P.pos.z - a.pos.z; a.yaw = yawOf(dx, dz); }
  }
}
