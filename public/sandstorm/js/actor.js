'use strict';
// ======================================================================
//  actor.js —— 玩家与机器人共用：经典 FPS 移动物理、蹲/跳/滑铲、冰面摩擦、
//                武器状态机（开火/后坐/散布/换弹/切枪/刀/电击枪/投掷/C4）
// ======================================================================
let ACTOR_SEQ = 0;
const BOT_NAMES = {
  CT: ['老鹰', '猎隼', '铁壁', '北极星', '雷霆', '灰狼', '冰川', '堡垒', '利刃'],
  T: ['沙蝎', '毒蛇', '野狼', '黑曼巴', '赤狐', '鬣狗', '响尾蛇', '秃鹫', '狂沙'],
};

function normKnife(k) { return (k === 'knife' || k === 'karambit' || k === 'butterfly') ? k : 'butterfly'; }

function emptyNades() { return { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }; }
const _anv = (v) => [Math.round((v.x || 0) * 1000) / 1000, Math.round((v.y || 0) * 1000) / 1000, Math.round((v.z || 0) * 1000) / 1000];

function newCmd() {
  return { fwd: 0, side: 0, jump: false, jumpPressed: false, duck: false, duckPressed: false, walk: false, sprint: false,
    attack: false, attackPressed: false, attack2: false, attack2Pressed: false, scopeZoomPressed: false,
    reload: false, use: false, usePressed: false, inspect: false, slotReq: null, drop: false };
}

class Actor {
  constructor(game, o) {
    this.game = game;
    this.id = ++ACTOR_SEQ;
    this.name = o.name; this.team = o.team; this.isBot = !!o.isBot; this.isPlayer = !!o.isPlayer;
    // 联机：remote = 房主侧代表加入者的角色（位置来自对方本机模拟），pid = 对方连接 id
    this.remote = !!o.remote; this.pid = o.pid || 0; this.spawnSeq = 0; this.inq = []; this.viewT = null; this.ping = null; this._vy = 0;
    this.disconnected = false; this._lastNetT = 0; this._netCorrected = false;
    this.skins = (o.skins && typeof o.skins === 'object') ? Object.assign({}, o.skins) : null;
    this.pos = new THREE.Vector3(); this.prevPos = new THREE.Vector3(); this.vel = new THREE.Vector3();
    this.renderPos = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.onGround = true; this.groundBox = null; this.jumpBufT = 0;
    this.ducked = false; this.duckAmt = 0;
    this.sliding = false; this.slideT = 0; this.slideCD = 0; this.slideAmt = 0; this.slideRollDir = 1;
    this.sprinting = false; this.sprintRecover = 0;
    this.stamina = 0; this.velMod = 1; this.landInacc = 0; this.stepOffset = 0; this.stepDist = 0;
    this.hp = 100; this.armor = 0; this.helmet = false; this.alive = false;
    this.money = 800; this.kills = 0; this.deaths = 0; this.assists = 0; this.headshots = 0; this.damageDealt = 0; this.mvp = 0; this.roundKills = 0;
    this.weaponKills = {};
    this.roundPurchases = []; this.lastPurchases = [];
    this.damageBy = new Map();
    this.dmgTo = new Map(); this.dmgFrom = new Map();
    this.arLevel = 0; this.arProgress = 0; this.overrideSkin = null;
    this.burstQueue = 0; this.burstTimer = 0;
    const initKnife = this.isPlayer ? normKnife(Settings.data.knife) : this.remote ? normKnife(o.knife) : pick(['knife', 'butterfly', 'karambit']);
    this.inv = { primary: null, secondary: null, knife: new WeaponInst(initKnife), zeus: null, nades: emptyNades(), c4: false, defuser: false };
    this.slot = 'knife'; this.lastSlot = 'knife'; this.weapon = this.inv.knife; this.nadeId = 'he';
    this.drawEnd = 0; this.nextFire = 0; this.reloadEnd = 0; this.reloading = false;
    this.recoilIdx = 0; this.lastShot = -9; this.fireInacc = 0; this.recoilP = 0; this.recoilY = 0;
    this.punchP = 0; this.punchY = 0; this.punchR = 0; this.aimPunchP = 0; this.aimPunchY = 0;
    this.flinch = 0; this.flinchHead = 0; this.flinchSide = 0;
    this.scoped = 0; this.zoomT = 9; this.rezoom = 0;
    this.nadeHold = 0; this.pinTime = 0; this.throwAt = 0; this.throwStrength = 1;
    this.planting = false; this.plantT = 0; this.defusing = false; this.defuseT = 0;
    this.knifeCombo = 0; this.blind = 0; this.blindMax = 0;
    this.lastFlashedBy = null; this.lastFlashTime = -99;
    this._throwTok = 0; this._knifeTok = 0; this._useHoldT = 0; this._hbSyncTick = -1;
    this.cmd = newCmd();
    this.events = [];          // 第一人称动画事件
    this.model = null;
    this.brain = null;
    this.lastAttacker = null; this.lastHitTime = -9;
    this.spawnProtect = 0;
    this._t = { a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), d: new THREE.Vector3() };
    this._eye = new THREE.Vector3();
  }

  get def() { return (this.weapon && this.weapon.def) ? this.weapon.def : WEAPONS.knife; }
  hullH() { return this.ducked ? PHYS.crouchH : PHYS.standH; }
  eyeHeight() {
    const e = lerp(PHYS.standEye, PHYS.crouchEye, this.duckAmt);
    return e - this.slideAmt * (PHYS.crouchEye - PHYS.slideEye);
  }
  eyePos(out = this._eye) { return out.set(this.pos.x, this.pos.y + this.eyeHeight(), this.pos.z); }
  forward(out) { return dirFromAngles(this.yaw, this.pitch, out); }
  hspeed() { return Math.hypot(this.vel.x, this.vel.z); }

  // ================= 出生 / 装备 =================
  skinOf(wid) {
    if (this.overrideSkin && WEAPONS[wid] && WEAPONS[wid].type === 'knife') {
      return typeof Skins !== 'undefined' ? Skins.normalize(this.overrideSkin) : this.overrideSkin;
    }
    if (this.isPlayer && typeof Skins !== 'undefined') return Skins.forWeapon(wid);
    if (this.skins && this.skins[wid] && typeof Skins !== 'undefined') return Skins.normalize(this.skins[wid]);
    if (this.model && this.model.weapon && this.model.weapon.id === wid && this.model.weapon.skinId) return this.model.weapon.skinId;
    return 'default';
  }
  spawnAt(p, yaw) {
    this.pos.copy(p); this.prevPos.copy(p); this.renderPos.copy(p); this.vel.set(0, 0, 0);
    this.yaw = yaw; this.pitch = 0;
    // 严格回绕至 1..255，保证 JSON 与二进制 uint8 spawnSeq 永不分叉
    this.spawnSeq = ((this.spawnSeq || 0) + 1) & 0xff || 1;
    this._netInit = true; this._lastNetT = this.game ? this.game.time : 0; this._netCorrected = false;
    this._hbSyncTick = -1;
    this._throwTok++; this._knifeTok++; this._useHoldT = 0;
    this.hp = 100; this.alive = true; this.ducked = false; this.duckAmt = 0; this.sliding = false; this.slideAmt = 0; this.jumpBufT = 0;
    this.velMod = 1; this.stamina = 0; this.stepOffset = 0; this.landInacc = 0; this.fireInacc = 0; this.recoilIdx = 0;
    this.recoilP = this.recoilY = this.punchP = this.punchY = this.punchR = this.aimPunchP = this.aimPunchY = 0;
    this.flinch = 0; this.flinchHead = 0; this.flinchSide = 0;
    this.scoped = 0; this.rezoom = 0; this.reloading = false; this.planting = false; this.plantT = 0; this.defusing = false; this.defuseT = 0;
    this.nadeHold = 0; this.throwAt = 0; this.blind = 0; this.blindMax = 0; this.onGround = true;
    this.lastFlashedBy = null; this.lastFlashTime = -99;
    this.damageBy.clear(); this.dmgTo.clear(); this.dmgFrom.clear(); this.lastAttacker = null; this.roundKills = 0;
    this.burstQueue = 0; this.burstTimer = 0;
    this.cmd = newCmd();
    const mid = this.game && this.game.mode && this.game.mode.id;
    this.spawnProtect = (mid === 'tdm' || mid === 'ffa') ? 2.0 : 0;
    if (this.model) { this.game.resetModel(this); }
    if (this.isPlayer) { const kid = normKnife(Settings.data.knife); if (this.inv.knife.id !== kid) this.inv.knife = new WeaponInst(kid); }
    const best = this.inv.primary ? 'primary' : this.inv.secondary ? 'secondary' : 'knife';
    this.weapon = null; this.switchTo(best, true);
  }
  giveWeapon(id) {
    const def = WEAPONS[id];
    if (!def) return;
    if (def.type === 'grenade') {
      const cur = this.inv.nades[id] || 0;
      if (cur < (def.max || 1)) this.inv.nades[id] = cur + 1;
      return;
    }
    if (def.type === 'zeus') {
      this.inv.zeus = new WeaponInst('zeus');
      this.switchTo('zeus');
      return;
    }
    const w = new WeaponInst(id);
    if (def.slot === 1) { this.inv.primary = w; this.switchTo('primary'); }
    else if (def.slot === 2) { this.inv.secondary = w; this.switchTo('secondary'); }
  }
  stripForNewGame() {
    this.inv.primary = null; this.inv.secondary = null; this.inv.zeus = null; this.inv.nades = emptyNades();
    this.inv.c4 = false; this.inv.defuser = false; this.armor = 0; this.helmet = false;
  }

  // ================= 切枪 =================
  slotWeapon(slot) {
    const I = this.inv;
    if (slot === 'primary') return I.primary;
    if (slot === 'secondary') return I.secondary;
    if (slot === 'knife') return I.knife;
    if (slot === 'zeus') return I.zeus;
    if (slot === 'c4') return I.c4 ? (this._c4inst || (this._c4inst = new WeaponInst('c4'))) : null;
    if (typeof slot === 'string' && slot.startsWith('nade:')) {
      const nid = slot.slice(5);
      if (I.nades && I.nades[nid] > 0 && WEAPONS[nid]) {
        this.nadeId = nid;
        return new WeaponInst(nid);
      }
      return null;
    }
    if (slot === 'nade') {
      const avail = GRENADE_ORDER.filter((k) => I.nades && I.nades[k] > 0);
      if (!avail.length) return null;
      let id = avail[0];
      if (this.slot === 'nade' && this.weapon) { const i = avail.indexOf(this.weapon.id); id = avail[(i + 1) % avail.length]; }
      else if (avail.includes(this.nadeId)) id = this.nadeId;
      this.nadeId = id;
      return new WeaponInst(id);
    }
    return null;
  }
  switchTo(slot, instant) {
    let normSlot = slot;
    let directNadeId = null;
    if (typeof slot === 'string' && slot.startsWith('nade:')) {
      directNadeId = slot.slice(5);
      normSlot = 'nade';
    }
    const w = this.slotWeapon(slot);
    if (!w) return false;
    if (w === this.weapon || (this.weapon && normSlot === 'nade' && this.slot === 'nade' && w.id === this.weapon.id)) return false;
    if (this.slot !== normSlot) this.lastSlot = this.slot;
    this.slot = normSlot; this.weapon = w;
    if (directNadeId) this.nadeId = directNadeId;
    this.reloading = false; this.scoped = 0; this.rezoom = 0; this.nadeHold = 0; this.throwAt = 0;
    this.planting = false; this.plantT = 0;
    this.burstQueue = 0; this.burstTimer = 0;
    this.cmd.inspect = false;
    // 取消任何未结算的延迟刀击 / 投掷后自动切枪计时
    this._throwTok++;
    this._knifeTok++;
    const now = this.game.time;
    this.drawEnd = now + (instant ? 0.05 : (w.def.draw || 1) * 0.85);
    this.nextFire = Math.max(this.nextFire, this.drawEnd);
    this.recoilIdx = 0;
    this.events.push({ t: 'draw', id: w.id });
    if (this.model) this.model.setWeapon(w.id, this.skinOf(w.id));
    if (!instant) this.sfx('deploy', 0.35);
    return true;
  }
  quickSwitch() { if (!this.switchTo(this.lastSlot)) { this.switchTo(this.inv.primary ? 'primary' : this.inv.secondary ? 'secondary' : 'knife'); } }
  bestSlot() { return this.inv.primary ? 'primary' : this.inv.secondary ? 'secondary' : 'knife'; }

  // ================= 每 tick 模拟 =================
  simulate(dt) {
    if (!this.alive) return;
    const c = this.cmd, g = this.game, W = g.world;
    this.prevPos.copy(this.pos);
    // 松开 E 立即解除拆弹锁定（假拆心理博弈零延迟响应）
    if (this.defusing && !c.use) { this.defusing = false; this.defuseT = 0; }
    W.unstick(this.pos, PHYS.hullHalf, this.hullH());
    this.slideCD = Math.max(0, this.slideCD - dt);
    this.stamina = Math.max(0, this.stamina - 60 * dt);
    this.velMod = Math.min(1, this.velMod + dt * 0.5);
    this.landInacc *= Math.exp(-dt * 7);
    this.spawnProtect = Math.max(0, this.spawnProtect - dt);
    if (this.blind > 0) this.blind = Math.max(0, this.blind - dt);

    const def = this.def;
    let maxSpeed = def.speed;
    if (this.scoped && def.scopedSpeed) maxSpeed = def.scopedSpeed;
    maxSpeed *= this.velMod;
    const frozen = g.frozen || this.planting || this.defusing;

    this.updateDuck(dt, c.duck || this.sliding);

    const hs = this.hspeed();
    this.sprinting = !!c.sprint && c.fwd > 0 && this.onGround && !this.ducked && !this.sliding && !this.scoped && !frozen && this.def.type !== 'c4';
    if (this.sprinting) this.sprintRecover = 0.16; else this.sprintRecover = Math.max(0, this.sprintRecover - dt);

    // 滑铲触发：接近满速奔跑时按蹲
    const slideOn = this.isPlayer ? Settings.data.slide : true;
    if (c.duckPressed && slideOn && this.onGround && !this.sliding && this.slideCD <= 0 && !c.walk && !frozen) {
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
      const along = this.vel.x * fx + this.vel.z * fz;
      if (hs >= def.speed * 0.78 && along > hs * 0.5) this.startSlide(hs, def);
    }

    // 期望方向
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    let fwd = frozen ? 0 : c.fwd, side = frozen ? 0 : c.side;
    let wx = -sy * fwd + cy * side, wz = -cy * fwd - sy * side;
    const wl = Math.hypot(wx, wz);
    if (wl > 1e-4) { wx /= wl; wz /= wl; }
    let wish = wl > 1e-4 ? maxSpeed : 0;
    if (this.ducked && !this.sliding) wish *= PHYS.duckMul;
    else if (c.walk) wish *= PHYS.walkMul;
    else if (this.sprinting) wish *= PHYS.sprintMul;

    // 85ms 跳跃输入缓冲（提升连跳与跳看手感）
    if (c.jumpPressed) this.jumpBufT = 0.085;
    else this.jumpBufT = Math.max(0, this.jumpBufT - dt);
    if (this.jumpBufT > 0 && this.onGround && !frozen) {
      this.jumpBufT = 0;
      this.vel.y = PHYS.jumpImpulse;
      if (this.sliding) { this.vel.x *= 1.04; this.vel.z *= 1.04; this.endSlide(); this.events.push({ t: 'slidejump' }); }
      this.onGround = false;
      this.events.push({ t: 'jump' });
      this.sound('jump', 0.3, 0.5);
    }

    const gMul = (g.opts && g.opts.lowGrav) ? 0.48 : 1;
    if (this.onGround) {
      if (this.sliding) this.slideFriction(dt, wx, wz);
      else { this.friction(dt); this.accelerate(wx, wz, wish, PHYS.accelerate, dt); }
      this.vel.y = 0;
      this.walkMove(dt);
      this.stayOnGround();
    } else {
      if (this.sliding) this.endSlide();
      this.airAccelerate(wx, wz, wish, dt);
      this.vel.y -= PHYS.gravity * gMul * dt * 0.5;
      this.slideMove(dt);
      this.vel.y -= PHYS.gravity * gMul * dt * 0.5;
    }
    this.categorize();

    // 滑铲视觉
    this.slideAmt = clamp(this.slideAmt + (this.sliding ? dt / 0.1 : -dt / 0.22), 0, 1);
    if (this.sliding && Math.random() < dt * 30) Effects.slideDust(this.pos, this.vel);

    // 脚步
    if (this.onGround && !this.sliding) {
      const s = this.hspeed();
      this.stepDist += s * dt;
      const stride = this.sprinting ? 2.4 : 2.0;
      if (this.stepDist > stride) {
        this.stepDist = 0;
        if (s > def.speed * 0.6 && !this.ducked && !c.walk) this.footstep(s);
      }
    }
    this.stepOffset = damp(this.stepOffset, 0, 16, dt);
  }

  friction(dt) {
    const v = this.vel, sp = Math.hypot(v.x, v.z);
    if (sp < 0.002) { v.x = 0; v.z = 0; return; }
    const control = sp < PHYS.stopSpeed ? PHYS.stopSpeed : sp;
    // 读取冰面等特殊材质摩擦系数（如 MATS.ice.friction = 3.4）
    const mat = this.groundBox ? MATS[this.groundBox.mat] : null;
    const fr = (mat && typeof mat.friction === 'number') ? mat.friction : PHYS.friction;
    const drop = control * fr * dt;
    const ns = Math.max(0, sp - drop) / sp;
    v.x *= ns; v.z *= ns;
  }
  // 加速基准 = max(250u, wishspeed)，因此静步/蹲走/急停都同样“跟手”
  accelerate(wx, wz, wish, accel, dt) {
    const cur = this.vel.x * wx + this.vel.z * wz;
    const add = wish - cur; if (add <= 0) return;
    let as = accel * dt * Math.max(250 * U, wish); if (as > add) as = add;
    this.vel.x += as * wx; this.vel.z += as * wz;
  }
  airAccelerate(wx, wz, wish, dt) {
    const ws = Math.min(wish, PHYS.airWishCap);
    const cur = this.vel.x * wx + this.vel.z * wz;
    const add = ws - cur; if (add <= 0) return;
    let as = PHYS.airAccelerate * wish * dt; if (as > add) as = add;
    this.vel.x += as * wx; this.vel.z += as * wz;
  }

  slideMove(dt) {
    const W = this.game.world, hw = PHYS.hullHalf, h = this.hullH(), p = this.pos, v = this.vel;
    let time = dt;
    let n0x = 0, n0y = 0, n0z = 0, n1x = 0, n1y = 0, n1z = 0, np = 0;
    for (let bump = 0; bump < 4; bump++) {
      const dx = v.x * time, dy = v.y * time, dz = v.z * time;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-7) break;
      const tr = W.traceHull(p.x, p.y, p.z, p.x + dx, p.y + dy, p.z + dz, hw, h);
      const f = tr.frac >= 1 ? 1 : Math.max(0, tr.frac - 0.0008 / len);
      p.x += dx * f; p.y += dy * f; p.z += dz * f;
      if (tr.frac >= 1) break;
      time -= time * tr.frac;
      if (np === 0) { n0x = tr.nx; n0y = tr.ny; n0z = tr.nz; } else { n1x = tr.nx; n1y = tr.ny; n1z = tr.nz; }
      np = Math.min(2, np + 1);
      let d = v.x * tr.nx + v.y * tr.ny + v.z * tr.nz;
      if (d < 0) { v.x -= tr.nx * d; v.y -= tr.ny * d; v.z -= tr.nz * d; }
      d = v.x * n0x + v.y * n0y + v.z * n0z;
      if (d < 0) { v.x -= n0x * d; v.y -= n0y * d; v.z -= n0z * d; }
      if (np > 1) { d = v.x * n1x + v.y * n1y + v.z * n1z; if (d < 0) { v.x -= n1x * d; v.y -= n1y * d; v.z -= n1z * d; } }
    }
  }
  walkMove(dt) {
    const v = this.vel, p = this.pos;
    if (Math.abs(v.x) + Math.abs(v.z) < 1e-5) return;
    const W = this.game.world, hw = PHYS.hullHalf, h = this.hullH();
    const T = this._t;
    const p0 = T.a.copy(p), v0 = T.b.copy(v);
    this.slideMove(dt);
    const pD = T.c.copy(p), vD = T.d.copy(v);
    // 尝试上台阶
    p.copy(p0); v.copy(v0);
    let tr = W.traceHull(p.x, p.y, p.z, p.x, p.y + PHYS.stepHeight, p.z, hw, h);
    const up = tr.frac >= 1 ? PHYS.stepHeight : Math.max(0, tr.frac * PHYS.stepHeight - 0.001);
    p.y += up;
    this.slideMove(dt);
    tr = W.traceHull(p.x, p.y, p.z, p.x, p.y - up - 0.002, p.z, hw, h);
    if (tr.frac >= 1 || tr.ny < 0.7 || up < 0.01) { p.copy(pD); v.copy(vD); return; }
    p.y -= Math.max(0, tr.frac * (up + 0.002) - 0.0008);
    const dDown = (pD.x - p0.x) ** 2 + (pD.z - p0.z) ** 2;
    const dUp = (p.x - p0.x) ** 2 + (p.z - p0.z) ** 2;
    if (dDown >= dUp - 1e-9 || p.y - p0.y < 0.002) { p.copy(pD); v.copy(vD); return; }
    v.y = vD.y;
    this.stepOffset -= (p.y - p0.y);
  }
  stayOnGround() {
    const W = this.game.world, p = this.pos;
    const tr = W.traceHull(p.x, p.y, p.z, p.x, p.y - PHYS.stepHeight, p.z, PHYS.hullHalf, this.hullH());
    if (tr.frac > 0 && tr.frac < 1 && !tr.startSolid && tr.ny > 0.7) {
      const ny = p.y - PHYS.stepHeight * tr.frac + 0.0008;
      if (p.y - ny > 0.004) { this.stepOffset += p.y - ny; p.y = ny; }
    }
  }
  categorize() {
    const W = this.game.world, p = this.pos;
    const was = this.onGround;
    if (this.vel.y > 140 * U) { this.onGround = false; return; }
    const tr = W.traceHull(p.x, p.y, p.z, p.x, p.y - 0.05, p.z, PHYS.hullHalf, this.hullH());
    if (tr.frac < 1 && tr.ny > 0.7) {
      p.y = p.y - 0.05 * tr.frac + 0.0008;
      this.groundBox = tr.box;
      if (!was) this.onLand();
      this.onGround = true;
    } else this.onGround = false;
  }
  onLand() {
    const fs = Math.max(0, -this.vel.y);
    this.vel.y = 0;
    const fsu = fs / U;
    this.stamina = Math.min(80, this.stamina + 0.05 * fsu);
    const k = (100 - this.stamina) / 100;
    this.vel.x *= k; this.vel.z *= k;
    this.landInacc = (this.def.inaccLand || 0) * clamp(fs / 7, 0.25, 1);
    this.events.push({ t: 'land', v: fs });
    if (this.isPlayer && this.game.onPlayerLand) this.game.onPlayerLand(fs);
    if (fs > 2.0) {
      this.sound('land', clamp(fs / 8, 0.2, 0.8), 0.6);
      if (fs > 4.5) Effects.landDust(this.pos, clamp(fs / 9, 0.3, 1));
    }
    const gMul = (this.game.opts && this.game.opts.lowGrav) ? 0.48 : 1;
    const fallThresh = gMul < 1 ? 760 : 580;
    if (fsu > fallThresh) this.game.applyDamage(this, null, Math.round((fsu - fallThresh) * (100 / (1024 - fallThresh))), 'fall', null, null);
  }
  updateDuck(dt, want) {
    const W = this.game.world, p = this.pos, hw = PHYS.hullHalf, dH = PHYS.standH - PHYS.crouchH;
    if (want) {
      if (!this.ducked) {
        if (!this.onGround) { p.y += dH; this.duckAmt = 1; }
        this.ducked = true;
      }
    } else if (this.ducked) {
      if (this.onGround) {
        if (!W.overlapHull(p.x, p.y, p.z, hw, PHYS.standH)) this.ducked = false;
      } else {
        const ny = p.y - dH;
        if (!W.overlapHull(p.x, ny, p.z, hw, PHYS.standH)) { p.y = ny; this.ducked = false; this.duckAmt = 0; }
        else if (!W.overlapHull(p.x, p.y, p.z, hw, PHYS.standH)) this.ducked = false;
      }
    }
    const target = this.ducked ? 1 : 0, sp = dt / 0.12;
    this.duckAmt += clamp(target - this.duckAmt, -sp, sp);
  }
  startSlide(hs, def) {
    this.sliding = true; this.slideT = 0;
    const dx = this.vel.x / hs, dz = this.vel.z / hs;
    const base = Math.max(hs, def.speed * (this.sprinting ? PHYS.sprintMul : 1));
    const ns = Math.min(base * 1.36, 9.4);
    this.vel.x = dx * ns; this.vel.z = dz * ns;
    this.ducked = true;
    this.slideRollDir = this.cmd.side !== 0 ? -Math.sign(this.cmd.side) : (Math.random() < 0.5 ? -1 : 1);
    this.events.push({ t: 'slide' });
    this.sound('slidemove', 0.55, 0.8);
    this.game.noise(this, this.pos, 16);
  }
  slideFriction(dt, wx, wz) {
    const v = this.vel, s = Math.hypot(v.x, v.z);
    this.slideT += dt;
    const mat = this.groundBox ? MATS[this.groundBox.mat] : null;
    const frMul = (mat && typeof mat.friction === 'number') ? clamp(mat.friction / PHYS.friction, 0.55, 1.2) : 1;
    const ns = Math.max(0, s - (1.0 + 0.9 * s) * frMul * dt);
    if (s > 0.01) {
      let dx = v.x / s, dz = v.z / s;
      if (wx || wz) { dx += wx * 1.5 * dt; dz += wz * 1.5 * dt; const l = Math.hypot(dx, dz); dx /= l; dz /= l; }
      v.x = dx * ns; v.z = dz * ns;
    }
    if (ns < 2.6 || this.slideT > 1.15) this.endSlide();
  }
  endSlide() { if (this.sliding) { this.sliding = false; this.slideCD = 0.35; } }

  footstep(s) {
    const mat = this.groundBox ? (MATS[this.groundBox.mat] || MATS.sand).step : 'sand';
    const o = { vol: 1.1, ref: 2.5, roll: 1.4, maxDist: 32, rev: 0.05, src: this.id };
    if (this.isPlayer) { Sound.play('step_' + mat, { vol: 0.28 * (this.sprinting ? 1.2 : 1), rev: 0.05 }); this.game.emitSnd('step_' + mat, this.pos, o); }
    else this.game.playAt('step_' + mat, this.pos, o);
    this.game.noise(this, this.pos, this.sprinting ? 26 : 20);
  }
  sound(name, vol, refVol) {
    const o = { vol: refVol, ref: 2.5, roll: 1.4, maxDist: 30, src: this.id, pv: vol };
    if (this.isPlayer) { Sound.play(name, { vol }); this.game.emitSnd(name, this.pos, o); }
    else this.game.playAt(name, this.pos, o);
  }
  // 只给操作者自己听的 2D 提示音；远端玩家转发给对方
  sfx(name, vol, rate) {
    if (this.isPlayer) Sound.play(name, rate ? { vol, rate } : { vol });
    else if (this.remote) this.events.push({ t: 's2', n: name, v: vol, r: rate });
  }

  // ================= 联机（房主侧的远端玩家） =================
  // 位置 / 姿态照搬加入者本机模拟的结果，同时执行房主侧移动锁、限速与速度/落地散布一致性反作弊校验
  netApply(m) {
    if (!m || !Array.isArray(m.p) || m.p.length < 3 || !Array.isArray(m.v) || m.v.length < 3) return;
    if (this.disconnected) return;
    const g = this.game;
    const px = Number(m.p[0]), py = Number(m.p[1]), pz = Number(m.p[2]);
    let vx = Number(m.v[0]), vyIn = Number(m.v[1]), vz = Number(m.v[2]);
    const yw = Number(m.yw), pt = Number(m.pt);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    if (!Number.isFinite(vx) || !Number.isFinite(vyIn) || !Number.isFinite(vz)) return;
    if (!Number.isFinite(yw) || !Number.isFinite(pt)) return;

    const clampedX = clamp(px, -256, 256);
    const clampedY = clamp(py, -64, 128);
    const clampedZ = clamp(pz, -256, 256);
    const f = Number(m.f) | 0;
    if (this.defusing && !this.cmd.use) { this.defusing = false; this.defuseT = 0; }
    const wasGround = this.onGround, wasSlide = this.sliding, prevVy = this._vy;
    const locked = !!(g.frozen || this.planting || this.defusing);

    const nowT = g ? g.time : 0;
    const prevNetT = this._lastNetT != null ? this._lastNetT : nowT;
    const dtNet = clamp(nowT - prevNetT, TICK, 0.25);
    this._lastNetT = nowT;

    const baseSpd = Math.max((this.def && this.def.speed) || 250 * U, 250 * U);
    const maxHorizSpd = Math.max(baseSpd * PHYS.sprintMul, 9.6);
    let obsSpd = 0;
    let dx = 0, dz = 0;

    if (locked) {
      // 冻结 / 安包 / 拆弹期间始终禁止水平位移与速度伪造（含出生后首包）
      vx = 0; vz = 0; vyIn = clamp(vyIn, -12, 2);
      const dyLock = clamp(clampedY - this.pos.y, -0.5, 0.05);
      this.pos.y += dyLock;
      this._netInit = true;
      this._netCorrected = Math.hypot(clampedX - this.pos.x, clampedZ - this.pos.z) > 0.15;
    } else {
      dx = clampedX - this.pos.x;
      dz = clampedZ - this.pos.z;
      const dh = Math.hypot(dx, dz);
      const maxStepH = Math.max(0.45, maxHorizSpd * 1.8 * dtNet);
      if (this._netInit && dh > maxStepH) {
        const scale = maxStepH / dh;
        this.pos.set(
          this.pos.x + dx * scale,
          clamp(clampedY, this.pos.y - 6, this.pos.y + 4),
          this.pos.z + dz * scale,
        );
        dx *= scale; dz *= scale;
        this._netCorrected = true;
      } else {
        this.pos.set(clampedX, clampedY, clampedZ);
        this._netInit = true;
        this._netCorrected = false;
      }
      obsSpd = Math.hypot(dx, dz) / Math.max(dtNet, TICK);
      // 防止客户端冲刺/跑动时上报零速度以骗取静止精准度
      const repH = Math.hypot(vx, vz);
      if (this._netInit && obsSpd > 0.8 && repH < obsSpd * 0.65) {
        const cap = maxHorizSpd * 1.25;
        const mag = Math.min(obsSpd, cap);
        const inv = 1 / Math.max(1e-5, Math.hypot(dx, dz));
        vx = dx * inv * mag;
        vz = dz * inv * mag;
      } else if ((f & 8) && obsSpd > 0.5 && repH < baseSpd * 0.78) {
        const mag = Math.min(Math.max(obsSpd, baseSpd), maxHorizSpd);
        const inv = 1 / Math.max(1e-5, Math.hypot(dx, dz));
        vx = dx * inv * mag;
        vz = dz * inv * mag;
      }
    }

    this.vel.set(clamp(vx, -16, 16), clamp(vyIn, -24, 24), clamp(vz, -16, 16));
    this.yaw = wrapAngle(yw); this.pitch = clamp(pt, -89 * DEG, 89 * DEG);
    this.ducked = !!(f & 1); this.sliding = !locked && !!(f & 2); this.onGround = !!(f & 4);
    this.sprinting = !locked && !!(f & 8); this.sprintRecover = (f & 16) ? 0.05 : 0;
    this.duckAmt = clamp(Number(m.da) || 0, 0, 1);
    this.slideAmt = locked ? 0 : clamp(Number(m.sa) || 0, 0, 1);

    // 落地散布一致性：从空中落地时强制保留与落地速度匹配的最低 landInacc
    let li = clamp(Number(m.li) || 0, 0, 120);
    if (!wasGround && this.onGround && -prevVy > 1.5) {
      const expLi = (this.def.inaccLand || 0) * clamp(-prevVy / 7, 0.25, 1);
      if (li < expLi * 0.85) li = expLi * 0.85;
    }
    this.landInacc = li;

    if (wasGround && !this.onGround && this.vel.y > 1) this.sound('jump', 0.3, 0.5);
    if (!wasGround && this.onGround && -prevVy > 2) this.sound('land', clamp(-prevVy / 8, 0.2, 0.8), 0.6);
    if (this.sliding && !wasSlide) { this.sound('slidemove', 0.55, 0.8); this.game.noise(this, this.pos, 16); }
    this._vy = this.vel.y;
  }
  // 代替 simulate：只推进计时器和脚步声（机器人靠脚步声“听见”人）
  netSim(dt) {
    if (!this.alive || this.disconnected) return;
    if (this.defusing && !this.cmd.use) { this.defusing = false; this.defuseT = 0; }
    this.spawnProtect = Math.max(0, this.spawnProtect - dt);
    this.velMod = Math.min(1, this.velMod + dt * 0.5);
    this.landInacc *= Math.exp(-dt * 7);
    if (this.blind > 0) this.blind = Math.max(0, this.blind - dt);
    if (this.onGround && !this.sliding) {
      const s = this.hspeed();
      this.stepDist += s * dt;
      if (this.stepDist > (this.sprinting ? 2.4 : 2.0)) {
        this.stepDist = 0;
        if (s > this.def.speed * 0.6 && !this.ducked && !this.cmd.walk) {
          const h = this.game.world.raycast(this.pos.x, this.pos.y + 0.1, this.pos.z, 0, -1, 0, 0.5, this._rg || (this._rg = {}));
          this.groundBox = h ? h.box : null;
          this.footstep(s);
        }
      }
    }
  }

  // ================= 武器 =================
  inaccuracy() {
    const def = this.def;
    if (!def.inaccStand) return 0;
    let base;
    if (def.scope) {
      const scBase = def.inaccScoped != null ? def.inaccScoped : (def.scopedInacc != null ? def.scopedInacc : def.inaccStand);
      if (this.scoped) {
        const settle = def.type === 'sniper' ? Math.max(0, 0.28 - this.zoomT) * 140 : Math.max(0, 0.14 - this.zoomT) * 20;
        base = (this.ducked && this.onGround ? Math.min(def.inaccCrouch != null ? def.inaccCrouch : scBase, scBase * 0.88) : scBase) + settle;
      } else {
        base = this.ducked && this.onGround ? (def.inaccCrouch != null ? def.inaccCrouch : def.inaccStand) : def.inaccStand;
      }
    } else {
      base = this.ducked && this.onGround ? def.inaccCrouch : def.inaccStand;
    }
    const hs = this.hspeed(), ms = def.speed, acc = ms * PHYS.accurateFrac;
    let move = 0;
    if (hs > acc) move = def.inaccMove * clamp((hs - acc) / (ms * 0.95 - acc), 0, 1);
    if (this.sliding) move = Math.max(move, def.inaccMove * 0.85);
    let air = 0;
    if (!this.onGround) air = def.inaccJump * (0.3 + 0.7 * clamp(Math.abs(this.vel.y) / 4, 0, 1));
    return base + move + air + this.landInacc + this.fireInacc;
  }

  updateWeapon(dt) {
    if (!this.alive || this.disconnected) return;
    const g = this.game, now = g.time, c = this.cmd;
    // 每 tick 消费检视请求，避免在换弹/投掷/C4 期间积压导致切枪后误触发
    const wantInspect = !!c.inspect;
    c.inspect = false;
    if (c.slotReq) { const s = c.slotReq; c.slotReq = null; if (s === 'last') this.quickSwitch(); else this.switchTo(s); }
    if (c.drop) { c.drop = false; g.dropActive(this); }

    // 包点内携带 C4 时按住 E 自动切出 C4 并开始安放（避开脚边短按 E 换枪）
    if (c.use) this._useHoldT += dt; else this._useHoldT = 0;
    if (c.use && this.inv.c4 && this.slot !== 'c4' && !this.defusing && this.onGround && !g.frozen && g.map && g.mode && g.mode.canPlant) {
      const site = g.map.inSite(this.pos);
      if (site && g.mode.canPlant(this, site)) {
        const nearSwapDrop = g.hasSwappableDropNear && g.hasSwappableDropNear(this);
        if (!nearSwapDrop || this._useHoldT >= 0.14) {
          this.switchTo('c4', false);
        }
      }
    }

    const w = this.weapon; if (!w) return;
    const def = w.def;
    const rec = (this.ducked ? 0.85 : 1) * (def.recovery || 0.35);
    this.fireInacc *= Math.exp(-dt * 3 / rec);
    if (now - this.lastShot > (def.cycle || 0.1) * 1.25 + 0.02) this.recoilIdx = Math.max(0, this.recoilIdx - dt * (def.recoilRecover || 50));
    const pat = patternAt(def, this.recoilIdx);
    const recMul = (this.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
    this.recoilP = damp(this.recoilP, pat[0] * recMul, 30, dt);
    this.recoilY = damp(this.recoilY, pat[1] * recMul, 30, dt);
    this.punchP = damp(this.punchP, 0, 12, dt); this.punchY = damp(this.punchY, 0, 12, dt);
    this.punchR = damp(this.punchR, 0, 16, dt);
    this.aimPunchP = damp(this.aimPunchP, 0, 9, dt); this.aimPunchY = damp(this.aimPunchY, 0, 9, dt);
    if (this.flinch > 0) this.flinch = Math.max(0, this.flinch - dt * 6.5);
    if (this.flinchHead > 0) this.flinchHead = Math.max(0, this.flinchHead - dt * 5.5);
    this.zoomT += dt;
    if (now < this.drawEnd) return;
    if (this.reloading && now >= this.reloadEnd) {
      if (def.shellReload) {
        if (w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) {
          w.mag++; if (!g.infiniteAmmo) w.reserve--;
        }
        if (w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) {
          this.reloadEnd = now + def.reload;
          this.events.push({ t: 'shellLoad', id: def.id });
          this.sfx('magin', 0.48, 1.15);
          const mi = { vol: 0.55, ref: 2, roll: 1.5, maxDist: 20, src: this.id };
          if (this.isPlayer) g.emitSnd('magin', this.pos, mi);
          else g.playAt('magin', this.pos, mi);
          g.noise(this, this.pos, 10);
        } else {
          this.reloading = false;
          this.events.push({ t: 'pump', id: def.id });
          if (def.id === 'nova') {
            // Nova 换弹收尾拉泵硬直，由 actor.js 统一播报 nova_pump 避免与 viewmodel 双响
            this.nextFire = Math.max(this.nextFire, now + 0.34);
            this.sound('nova_pump', 0.45, 0.65);
          } else {
            // XM1014 半自动/全自动逐发装填无拉泵延迟
            this.sfx('bolt', 0.36, 1.15);
          }
        }
      } else {
        const need = def.mag - w.mag, take = g.infiniteAmmo ? need : Math.min(need, w.reserve);
        w.mag += take; if (!g.infiniteAmmo) w.reserve -= take;
        this.reloading = false;
      }
    }
    if (this.rezoom && now >= this.nextFire - 0.05 && !this.reloading && !this.defusing && !this.planting) {
      this.scoped = this.rezoom; this.rezoom = 0; this.zoomT = 0;
    }
    const type = def.type;
    if (type === 'grenade') return this.updateNade(dt);
    if (type === 'c4') return this.updateC4(dt);
    if (type === 'knife') return this.updateKnife(wantInspect);
    if (type === 'zeus') return this.updateZeus(wantInspect);
    if (wantInspect && !this.reloading && !this.defusing && !this.planting && now >= this.nextFire) {
      this.events.push({ t: 'inspect' });
    }
    const trigger = w.burst ? c.attackPressed : (def.auto ? c.attack : c.attackPressed);
    // 霰弹枪逐发填装过程中开火可立即中断换弹并射击
    if (trigger && this.reloading && def.shellReload && w.mag > 0 && now >= this.nextFire && !g.noFire && !this.defusing && !this.planting) {
      this.reloading = false;
    }
    const autoReloadPref = this.isPlayer
      ? Settings.data.autoReload !== false
      : this.remote
        ? this.prefAutoReload !== false
        : true;
    // 按住自动武器左键打空弹匣时同样立即触发自动换弹
    const autoEmpty = autoReloadPref && w.mag === 0 && (w.reserve > 0 || g.infiniteAmmo) && this.burstQueue === 0 && now >= this.nextFire;
    if ((c.reload || (w.mag === 0 && c.attackPressed) || autoEmpty) && !this.reloading && !this.defusing && !this.planting && w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) {
      this.startReload();
    }
    if (def.burstMode && !this.reloading && !this.defusing && !this.planting && c.attack2Pressed) {
      w.burst = !w.burst;
      this.burstQueue = 0;
      this.burstTimer = 0;
      this.sfx('burst_toggle', 0.45);
    }
    const holdScope = this.isPlayer
      ? Settings.data.scopeMode === 'hold'
      : Boolean(this.remote && this.prefHoldScope);
    if (def.scope && !this.reloading && !this.defusing && !this.planting) {
      const maxStages = (def.zoom && def.zoom.length) ? def.zoom.length : 1;
      if (holdScope) {
        const want = !!c.attack2;
        if (!want) {
          this.rezoom = 0;
          if (this.scoped) { this.scoped = 0; this.zoomT = 0; this.sfx('dry', 0.2, 1.3); }
        } else if (!this.scoped && !this.rezoom && now >= this.nextFire - 0.05) {
          this.scoped = 1; this.zoomT = 0; this.sfx('dry', 0.25, 1.6);
        } else if (this.scoped && maxStages > 1 && c.scopeZoomPressed) {
          // 按住开镜模式：按 scopeZoom（默认 Shift）切换 1× ↔ 2×
          this.scoped = this.scoped >= maxStages ? 1 : this.scoped + 1;
          this.zoomT = 0;
          this.sfx('dry', 0.25, this.scoped > 1 ? 1.85 : 1.45);
        }
      } else if (c.attack2Pressed) {
        this.scoped = (this.scoped + 1) % (maxStages + 1); this.rezoom = 0; this.zoomT = 0;
        this.sfx('dry', 0.25, this.scoped > 0 ? (this.scoped > 1 ? 1.85 : 1.6) : 1.3);
      }
    }
    // 三连发队列推进（0.055s 间隔）
    if (this.burstQueue > 0) {
      if (this.reloading || this.defusing || this.planting || g.noFire || w.mag <= 0 || !w.burst) {
        this.burstQueue = 0;
        this.burstTimer = 0;
      } else {
        this.burstTimer -= dt;
        if (this.burstTimer <= 0) {
          this.burstQueue--;
          this.fire(now, true);
          if (this.burstQueue > 0 && w.mag > 0) {
            this.burstTimer = 0.055;
          } else {
            this.burstQueue = 0;
            this.burstTimer = 0;
            this.nextFire = now + (def.id === 'glock' ? 0.34 : 0.28);
          }
        }
      }
    }
    const canFire = !this.reloading && !this.defusing && !this.planting && this.burstQueue === 0 && now >= this.nextFire && this.sprintRecover <= 0 && !this.sprinting && !g.noFire;
    if (trigger && canFire) {
      if (w.mag > 0) {
        if (w.burst) {
          this.fire(now, true);
          this.burstQueue = Math.min(2, w.mag);
          if (this.burstQueue > 0) this.burstTimer = 0.055;
          else this.nextFire = now + (def.id === 'glock' ? 0.34 : 0.28);
        } else {
          this.fire(now, false);
        }
      } else if (c.attackPressed) { this.sfx('dry', 0.5); this.nextFire = now + 0.2; }
    }
  }

  fire(now, isBurst) {
    const w = this.weapon, def = w.def, g = this.game;
    this.spawnProtect = 0;
    w.mag--;
    this.nextFire = now + def.cycle;
    this.lastShot = now;
    const bMul = isBurst ? 0.72 : 1;
    const recMul = (this.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
    const inacc = (this.inaccuracy() / 1000) * bMul;
    const pat = patternAt(def, this.recoilIdx);
    const jit = this.recoilIdx > 1 ? 0.1 : 0;
    const bp = this.pitch + (pat[0] * recMul + rand(-jit, jit) * 0.5 + this.aimPunchP) * DEG;
    const by = this.yaw - (pat[1] * recMul + rand(-jit, jit) - this.aimPunchY) * DEG;
    const baseDir = dirFromAngles(by, bp, new THREE.Vector3());
    const cyw = Math.cos(by), syw = Math.sin(by), sp = Math.sin(bp), cp = Math.cos(bp);
    const eye = this.eyePos(this._t.b);
    const pellets = def.pellets || 1;
    const dirs = [];
    for (let i = 0; i < pellets; i++) {
      let sx, sy;
      if (i === 0) {
        const a1 = Math.random() * Math.PI * 2, r1 = Math.random() * inacc;
        const a2 = Math.random() * Math.PI * 2, r2 = Math.random() * ((def.spread / 1000) * bMul);
        sx = Math.cos(a1) * r1 + Math.cos(a2) * r2; sy = Math.sin(a1) * r1 + Math.sin(a2) * r2;
      } else {
        const ang = (i - 1) / (pellets - 1) * Math.PI * 2 + rand(-0.25, 0.25);
        const rad = ((def.pelletSpread || 24) / 1000) * rand(0.45, 1.05) + inacc * 0.4;
        sx = Math.cos(ang) * rad; sy = Math.sin(ang) * rad;
      }
      const d = this._t.a.copy(baseDir);
      d.x += cyw * sx + syw * sp * sy; d.y += cp * sy; d.z += -syw * sx + cyw * sp * sy;
      d.normalize();
      dirs.push(d.clone());
    }
    this.recoilIdx += 1;
    this.fireInacc = Math.min(this.fireInacc + def.inaccFire * (this.scoped && def.scopedRecoilMult ? def.scopedRecoilMult : 1), def.inaccFire * 12);
    this.punchP += def.viewKick[0] * rand(0.9, 1.15) * recMul;
    const kickYaw = rand(-1, 1) * def.viewKick[1] * recMul;
    this.punchY += kickYaw;
    this.punchR += (kickYaw * 0.65 + rand(-0.35, 0.45) * def.viewKick[0] * 0.45 * recMul);
    const wasScoped = this.scoped;
    // 仅拉栓狙击枪开火后退镜回栓；AUG / SG 553 光学镜步枪保持开镜连射
    if (def.scope && def.type === 'sniper' && this.scoped) { this.rezoom = this.scoped; this.scoped = 0; }
    if (g.net && g.net.host) {
      g.net.emit(dirs.length > 1
        ? { t: 'shot', a: this.id, o: _anv(eye), ds: dirs.map(_anv), w: def.id }
        : { t: 'shot', a: this.id, o: _anv(eye), d: _anv(dirs[0]), w: def.id });
    }
    const shootAll = () => { for (let i = 0; i < dirs.length; i++) g.fireBullet(this, eye, dirs[i], def, { wasScoped, pelletIdx: i }); };
    if (this.remote && g.net) g.net.rewind(this, shootAll);
    else shootAll();
    if (this.isPlayer && typeof HUD !== 'undefined' && HUD.flushHitmarker) HUD.flushHitmarker();
    g.weaponFired(this, def);
    this.events.push({ t: 'fire', id: def.id, empty: w.mag === 0 });
  }

  startReload() {
    const w = this.weapon, def = this.def;
    this.reloading = true;
    this.reloadEnd = this.game.time + def.reload;
    this.scoped = 0; this.rezoom = 0;
    this.burstQueue = 0; this.burstTimer = 0;
    this.events.push({ t: 'reload', dur: def.reload, empty: w.mag === 0, id: def.id });
    const stillReloading = () => this.alive && this.reloading && this.weapon === w;
    if (def.shellReload) {
      const mi = { vol: 0.55, ref: 2, roll: 1.5, maxDist: 20, src: this.id };
      this.game.later(def.reload * 0.5, () => {
        if (!stillReloading()) return;
        if (this.isPlayer) {
          Sound.play('magin', { vol: 0.48, rate: 1.15 });
          this.game.emitSnd('magin', this.pos, mi);
        } else {
          this.game.playAt('magin', this.pos, mi);
          if (this.remote) this.sfx('magin', 0.48, 1.15);
        }
      });
    } else {
      const mo = { vol: 0.6, ref: 2, roll: 1.5, maxDist: 20, src: this.id };
      this.game.later(def.reload * 0.2, () => {
        if (!stillReloading()) return;
        if (!this.isPlayer) this.game.playAt('magout', this.pos, mo);
        else this.game.emitSnd('magout', this.pos, mo);
      });
      this.game.later(def.reload * 0.62, () => {
        if (!stillReloading()) return;
        if (!this.isPlayer) this.game.playAt('magin', this.pos, mo);
        else this.game.emitSnd('magin', this.pos, mo);
      });
    }
    this.game.noise(this, this.pos, 10);
  }

  updateZeus(wantInspect) {
    const c = this.cmd, g = this.game, now = g.time;
    if (wantInspect && !this.defusing && !this.planting && now >= this.nextFire) {
      this.events.push({ t: 'inspect' });
    }
    if (this.defusing || this.planting || g.noFire || now < this.nextFire || this.sprintRecover > 0 || this.sprinting) return;
    if (c.attackPressed) {
      const w = this.weapon;
      if (!w || w.mag <= 0) { this.sfx('dry', 0.5); this.nextFire = now + 0.2; return; }
      this.fireZeus(now);
    }
  }
  fireZeus(now) {
    const w = this.weapon, def = w.def, g = this.game;
    this.spawnProtect = 0;
    w.mag = 0;
    this.nextFire = now + (def.cycle || 1.0);
    this.lastShot = now;
    const eye = this.eyePos(this._t.b).clone();
    const dir = dirFromAngles(this.yaw, this.pitch, new THREE.Vector3());
    this.punchP += 2.2;
    this.punchY += rand(-0.6, 0.6);
    const doZap = () => g.fireZeus(this, eye, dir, def);
    if (this.remote && g.net && g.net.host && g.net.rewind) g.net.rewind(this, doZap);
    else doZap();
    this.events.push({ t: 'fire', id: 'zeus', empty: true });
    if (g.infiniteAmmo && g.mode && g.mode.id === 'range') {
      g.later(1.0, () => { if (this.alive && this.inv.zeus) this.inv.zeus.mag = 1; });
    } else {
      this.inv.zeus = null;
      const tok = ++this._throwTok;
      const expectedSlot = this.slot;
      g.later(0.28, () => {
        if (!this.alive || this._throwTok !== tok || this.slot !== expectedSlot) return;
        this.weapon = null;
        const next = this.inv.secondary ? 'secondary' : this.inv.primary ? 'primary' : 'knife';
        this.switchTo(next);
      });
    }
  }

  updateKnife(wantInspect) {
    const c = this.cmd, now = this.game.time;
    if (this.defusing || this.planting) return;
    if (wantInspect && now >= this.nextFire) { this.events.push({ t: 'inspect' }); }
    if (now < this.nextFire || this.game.noFire) return;
    if (c.attack) {
      const combo = now - this.lastShot < 0.8;
      this.knifeAttack(false, combo);
      this.nextFire = now + (combo ? 0.5 : 0.4);
    } else if (c.attack2) { this.knifeAttack(true, false); this.nextFire = now + 1.0; }
  }
  knifeAttack(heavy, combo) {
    const g = this.game;
    this.spawnProtect = 0;
    this.lastShot = g.time;
    this.knifeCombo = combo ? this.knifeCombo + 1 : 0;
    this.events.push({ t: heavy ? 'stab' : 'slash', n: this.knifeCombo });
    this.sound('knife_swing', 0.5, 0.6);
    const tok = ++this._knifeTok;
    const delay = heavy ? 0.18 : 0.08;
    g.later(delay, () => {
      if (!this.alive || this._knifeTok !== tok || this.slot !== 'knife' || this.defusing || this.planting) return;
      const doHit = () => g.knifeHit(this, heavy, combo);
      if (this.remote && g.net && g.net.host && g.net.rewind) g.net.rewind(this, doHit);
      else doHit();
    });
  }

  computeThrow(strength = 1) {
    const g = this.game;
    let pdeg = -this.pitch / DEG;
    pdeg = pdeg < 0 ? -10 + pdeg * (80 / 90) : -10 + pdeg * (100 / 90);
    const ang = -pdeg * DEG;
    const dir = dirFromAngles(this.yaw, ang, new THREE.Vector3());
    const spd = clamp(750 * 0.9 * strength, 15, 750) * U;
    const eye = this.eyePos(new THREE.Vector3());
    const src = eye.clone().addScaledVector(dir, 0.35);
    if (g && g.world && g.world.pointSolid(src.x, src.y, src.z)) src.copy(eye);
    const vel = dir.multiplyScalar(spd).addScaledVector(this.vel, 1.25);
    return { src, vel };
  }

  updateNade(dt) {
    const c = this.cmd, now = this.game.time;
    if (this.defusing || this.planting) { this.nadeHold = 0; this.throwAt = 0; return; }
    const wid = this.weapon ? this.weapon.id : '';
    const count = (this.inv.nades && this.inv.nades[wid]) || 0;
    if (this.throwAt) {
      if (now >= this.throwAt) { this.throwAt = 0; this.throwNade(); }
      return;
    }
    if (count <= 0) { this.nadeHold = 0; return; }
    if (this.game.noFire) return;
    if ((c.attack || c.attack2) && !this.nadeHold) {
      this.nadeHold = c.attack ? 1 : 2; this.pinTime = now;
      this.events.push({ t: 'pin', id: wid });
      this.sfx(wid === 'molotov' ? 'lighter' : 'pin', 0.5);
    }
    if (this.nadeHold) {
      if (c.attack && c.attack2) this.nadeHold = 3;
      if (!c.attack && !c.attack2 && now - this.pinTime > 0.3) {
        this.throwStrength = this.nadeHold === 1 ? 1 : this.nadeHold === 3 ? 0.62 : 0.34;
        this.throwAt = now + 0.12; this.nadeHold = 0;
        this.events.push({ t: 'throw', id: wid });
        this.sound('throw', 0.4, 0.5);
      }
    }
  }
  throwNade() {
    const g = this.game, id = this.weapon && this.weapon.id;
    if (!id || !this.inv.nades || (this.inv.nades[id] || 0) <= 0) return;
    this.spawnProtect = 0;
    const { src, vel } = this.computeThrow(this.throwStrength);
    g.spawnGrenade(id, src, vel, this);
    if (this.isPlayer && g.mode && g.mode.id === 'range') {
      g.mode.lastNade = { id, pos: src.clone(), vel: vel.clone(), strength: this.throwStrength };
    } else {
      this.inv.nades[id] = Math.max(0, this.inv.nades[id] - 1);
    }
    const tok = ++this._throwTok;
    const expectedSlot = this.slot;
    g.later(0.35, () => {
      if (!this.alive || this._throwTok !== tok || this.slot !== expectedSlot) return;
      if ((this.inv.nades[id] || 0) > 0) { this.weapon = null; this.nadeId = id; this.switchTo('nade'); }
      else if (!this.switchTo(this.lastSlot !== 'nade' ? this.lastSlot : this.bestSlot())) this.switchTo(this.bestSlot());
    });
  }

  updateC4(dt) {
    const c = this.cmd, g = this.game;
    const site = g.map.inSite(this.pos);
    const want = (c.attack || c.use) && this.onGround && site && g.mode.canPlant && g.mode.canPlant(this, site);
    if (want) {
      if (!this.planting) { this.planting = true; this.plantT = 0; this.events.push({ t: 'plant' }); }
      const before = this.plantT;
      this.plantT += dt;
      if (Math.floor(before * 2.5) !== Math.floor(this.plantT * 2.5)) this.sound('keypad', 0.4, 0.5);
      if (this.plantT >= 3.2) {
        this.planting = false;
        g.mode.plantBomb(this, site);
        this.inv.c4 = false; this.weapon = null;
        this.switchTo(this.bestSlot(), true);
      }
    } else if (this.planting) { this.planting = false; this.plantT = 0; this.events.push({ t: 'plantcancel' }); }
  }
}
