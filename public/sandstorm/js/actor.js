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

function normKnife(k) {
  if (k === 'zombie_claws') return 'zombie_claws';
  if (typeof KNIVES !== 'undefined' && Array.isArray(KNIVES) && KNIVES.includes(k)) return k;
  return (k === 'knife' || k === 'karambit' || k === 'butterfly' || k === 'm9' || k === 'katana' || k === 'tomahawk') ? k : 'butterfly';
}

function emptyNades() { return { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 }; }
const _anv = (v) => [Math.round((v.x || 0) * 1000) / 1000, Math.round((v.y || 0) * 1000) / 1000, Math.round((v.z || 0) * 1000) / 1000];

function newCmd() {
  return { fwd: 0, side: 0, jump: false, jumpPressed: false, duck: false, duckPressed: false, walk: false, sprint: false,
    attack: false, attackPressed: false, attack2: false, attack2Pressed: false, scopeZoomPressed: false,
    reload: false, use: false, usePressed: false, skillPressed: false, inspect: false, slotReq: null, drop: false };
}

class Actor {
  constructor(game, o) {
    this.game = game;
    this.id = ++ACTOR_SEQ;
    this.name = o.name; this.team = o.team; this.isBot = !!o.isBot; this.isPlayer = !!o.isPlayer;
    // 联机：remote = 房主侧代表加入者的角色（位置来自对方本机模拟），pid = 对方连接 id
    this.remote = !!o.remote; this.pid = o.pid || 0; this.spawnSeq = 0; this.killedSq = -1; this.inq = []; this.viewT = null; this.ping = null; this._vy = 0;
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
    this.hp = 100; this.maxHp = 100; this.armor = 0; this.helmet = false; this.alive = false;
    this.money = 800; this.kills = 0; this.deaths = 0; this.assists = 0; this.headshots = 0; this.damageDealt = 0; this.mvp = 0; this.roundKills = 0;
    this.heDamageDealt = 0; this.maxRoundKills = 0;
    this.weaponKills = {};
    this.roundPurchases = []; this.lastPurchases = [];
    this.damageBy = new Map();
    this.dmgTo = new Map(); this.dmgFrom = new Map();
    this.arLevel = 0; this.arProgress = 0;
    this.overrideSkin = null; this.overrideWear = null; this.overrideCharm = null; this._overrideSkinWeapon = null;
    this.burstQueue = 0; this.burstTimer = 0;
    this.adsAmount = 0;
    this.dualHand = 0;
    this.revolverCharge = 0; this.revolverCharging = false;
    this.negevShots = 0;
    this.onSurf = false; this.surfNormal = new THREE.Vector3(0, 1, 0); this._slideHitSurf = false;
    this.onLadder = false; this.ladderRef = null; this.ladderDetachT = 0; this._ladderStepDist = 0;
    this.enableDoubleJump = false; this.doubleJumpUsed = false;
    this._movingPlat = null; this._lastCrumbleId = null;
    this.gravityMul = 1.0; this.inLowGravity = false; this.gravityZoneId = null;
    this._acidTickT = 0;
    this.isZombie = false; this.isMotherZombie = false; this.isInfected = false; this.isMotherInfected = false; this.isHero = false; this.canBecomeHero = false; this.permaDead = false;
    this.zombieRageT = 0; this.zombieRageCD = 0; this.zombieDmgBuff = 1.0;
    this._propSafeYaw = null;
    this.bigheadScale = 1.0; this.bigheadStreak = 0;
    const initKnife = this.isPlayer ? normKnife(Settings.data.knife) : this.remote ? normKnife(o.knife) : pick(['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk']);
    this.inv = { primary: null, secondary: null, knife: new WeaponInst(initKnife), zeus: null, throwingKnife: null, nades: emptyNades(), c4: false, defuser: false };
    this.slot = 'knife'; this.lastSlot = 'knife'; this.weapon = this.inv.knife; this.nadeId = 'he';
    this.shieldRaised = false;
    this.drawEnd = 0; this.nextFire = 0; this.reloadEnd = 0; this.reloading = false;
    this.recoilIdx = 0; this.lastShot = -9; this.fireInacc = 0; this.recoilP = 0; this.recoilY = 0;
    this.punchP = 0; this.punchY = 0; this.punchR = 0; this.aimPunchP = 0; this.aimPunchY = 0;
    this.flinch = 0; this.flinchHead = 0; this.flinchSide = 0;
    this._knifeBuf = 0; this._knifeBufUntil = 0; this.meleeAnimT = 0; this.meleeAnimDur = 0;
    this.scoped = 0; this.zoomT = 9; this.rezoom = 0;
    this.nadeHold = 0; this.pinTime = 0; this.throwAt = 0; this.throwStrength = 1;
    this.planting = false; this.plantT = 0; this.defusing = false; this.defuseT = 0;
    this.knifeCombo = 0; this._knifeBuf = 0; this._knifeBufUntil = 0;
    this.meleeAnimT = 0; this.meleeAnimDur = 0; this.meleeAnimType = 'slash'; this.meleeAnimSide = 1;
    this.blind = 0; this.blindMax = 0;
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
  get doubleJumpReady() { return !this.doubleJumpUsed || !!this.onGround || !!this.onLadder || !!this.onSurf; }
  _isDisguisedProp() {
    return !!(
      this.game && this.game.mode && this.game.mode.id === 'prophunt' &&
      (this.propId || this.propDisguiseId || this.propBox || this._propDisguised)
    );
  }
  _getPropDims() {
    if (this.propDims && Number.isFinite(this.propDims.w) && Number.isFinite(this.propDims.d) && Number.isFinite(this.propDims.h)) {
      return this.propDims;
    }
    const pid = this.propId || this.propDisguiseId;
    if (typeof ModesV9 !== 'undefined' && ModesV9.PROP_CATALOG && pid && ModesV9.PROP_CATALOG[pid]) {
      return ModesV9.PROP_CATALOG[pid].dims;
    }
    if (this.propBox) {
      if (this.propBox.dims && Number.isFinite(this.propBox.dims.w)) return this.propBox.dims;
      if (Number.isFinite(this.propBox.hx) && Number.isFinite(this.propBox.hz)) {
        const h = Number.isFinite(this.propBox.hy) ? this.propBox.hy * 2 : (Number.isFinite(this.propBox.h) ? this.propBox.h : 1.6);
        return { w: this.propBox.hx * 2, d: this.propBox.hz * 2, h };
      }
    }
    return null;
  }
  _getPropEffectiveYaw(yawOverride) {
    if (yawOverride !== undefined && Number.isFinite(yawOverride)) return yawOverride;
    if (this.propFacingLocked) return Number(this.propLockedYaw) || 0;
    return Number(this.yaw) || 0;
  }
  getCollisionHull(yawOverride) {
    if (this._isDisguisedProp()) {
      const dims = this._getPropDims();
      if (dims) {
        const yw = this._getPropEffectiveYaw(yawOverride);
        const hw = dims.w * 0.5;
        const hd = dims.d * 0.5;
        const c = Math.abs(Math.cos(yw));
        const s = Math.abs(Math.sin(yw));
        const cClean = c < 1e-12 ? 0 : c;
        const sClean = s < 1e-12 ? 0 : s;
        return {
          isProp: true,
          hx: Math.max(0.18, hw * cClean + hd * sClean),
          hz: Math.max(0.18, hw * sClean + hd * cClean),
          h: Math.max(0.35, dims.h),
          yaw: yw,
        };
      }
    }
    const hw = PHYS.hullHalf;
    return { isProp: false, hx: hw, hz: hw, h: this.ducked ? PHYS.crouchH : PHYS.standH, yaw: this.yaw || 0 };
  }
  _getPropMapBounds() {
    const map = this.game && this.game.map;
    if (map && map.bounds && typeof map.bounds.minX === 'number') return map.bounds;
    if (map && map.radar && typeof map.radar.minX === 'number') return map.radar;
    return { minX: -50, maxX: 50, minY: -10, maxY: 60, minZ: -50, maxZ: 50 };
  }
  _worldTrace(sx, sy, sz, ex, ey, ez, hull) {
    const W = this.game.world;
    if (hull && hull.isProp && typeof W.traceHullXZ === 'function') {
      return W.traceHullXZ(sx, sy, sz, ex, ey, ez, hull.hx, hull.hz, hull.h);
    }
    const hw = hull ? Math.max(hull.hx, hull.hz) : PHYS.hullHalf;
    const h = hull ? hull.h : this.hullH();
    return W.traceHull(sx, sy, sz, ex, ey, ez, hw, h);
  }
  _worldOverlap(x, y, z, hull, eps) {
    const W = this.game.world;
    if (hull && hull.isProp && typeof W.overlapHullXZ === 'function') {
      return eps !== undefined
        ? W.overlapHullXZ(x, y, z, hull.hx, hull.hz, hull.h, eps)
        : W.overlapHullXZ(x, y, z, hull.hx, hull.hz, hull.h);
    }
    const hw = hull ? Math.max(hull.hx, hull.hz) : PHYS.hullHalf;
    const h = hull ? hull.h : this.hullH();
    return eps !== undefined ? W.overlapHull(x, y, z, hw, h, eps) : W.overlapHull(x, y, z, hw, h);
  }
  _worldUnstick(p, hull) {
    const W = this.game.world;
    if (hull && hull.isProp && typeof W.unstickXZ === 'function') {
      return W.unstickXZ(p, hull.hx, hull.hz, hull.h);
    }
    const hw = hull ? Math.max(hull.hx, hull.hz) : PHYS.hullHalf;
    const h = hull ? hull.h : this.hullH();
    return W.unstick(p, hw, h);
  }
  _propFitsAt(x, y, z, hull, bounds) {
    if (bounds) {
      if (x - hull.hx < bounds.minX - 1e-4 || x + hull.hx > bounds.maxX + 1e-4) return false;
      if (z - hull.hz < bounds.minZ - 1e-4 || z + hull.hz > bounds.maxZ + 1e-4) return false;
    }
    return !this._worldOverlap(x, y, z, hull, 0.001);
  }
  resolvePropRotation(targetYaw, prevYaw) {
    if (!this._isDisguisedProp()) return { ok: true, yaw: targetYaw, nudged: false, clamped: false };
    const W = this.game && this.game.world;
    const bounds = this._getPropMapBounds();
    const targetHull = this.getCollisionHull(targetYaw);
    if (this._propFitsAt(this.pos.x, this.pos.y, this.pos.z, targetHull, bounds)) {
      this._propSafeYaw = targetYaw;
      return { ok: true, yaw: targetYaw, nudged: false, clamped: false };
    }
    const dims = this._getPropDims();
    const maxNudge = dims ? (Math.abs(dims.w - dims.d) * 0.5 + 0.12) : 0.45;
    if (W && typeof W.nudgePropClear === 'function') {
      const nudge = W.nudgePropClear(this.pos, targetHull.hx, targetHull.hz, targetHull.h, maxNudge, bounds);
      if (nudge && nudge.ok) {
        this.pos.x = nudge.x;
        this.pos.z = nudge.z;
        this._propSafeYaw = targetYaw;
        return { ok: true, yaw: targetYaw, nudged: !!nudge.nudged, clamped: false };
      }
    }
    const baseYaw = Number.isFinite(prevYaw) ? prevYaw : (Number.isFinite(this._propSafeYaw) ? this._propSafeYaw : 0);
    const diff = wrapAngle(targetYaw - baseYaw);
    let lo = 0, hi = 1, bestYaw = baseYaw;
    if (this._propFitsAt(this.pos.x, this.pos.y, this.pos.z, this.getCollisionHull(baseYaw), bounds)) {
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        const candYaw = wrapAngle(baseYaw + diff * mid);
        if (this._propFitsAt(this.pos.x, this.pos.y, this.pos.z, this.getCollisionHull(candYaw), bounds)) {
          bestYaw = candYaw;
          lo = mid;
        } else {
          hi = mid;
        }
      }
    }
    this._propSafeYaw = bestYaw;
    return { ok: false, yaw: bestYaw, nudged: false, clamped: true };
  }
  hullH() {
    if (this._isDisguisedProp()) {
      const dims = this._getPropDims();
      if (dims) return Math.max(0.35, dims.h);
    }
    return this.ducked ? PHYS.crouchH : PHYS.standH;
  }
  eyeHeight() {
    const e = lerp(PHYS.standEye, PHYS.crouchEye, this.duckAmt);
    return e - this.slideAmt * (PHYS.crouchEye - PHYS.slideEye);
  }
  eyePos(out = this._eye) { return out.set(this.pos.x, this.pos.y + this.eyeHeight(), this.pos.z); }
  forward(out) { return dirFromAngles(this.yaw, this.pitch, out); }
  hspeed() { return Math.hypot(this.vel.x, this.vel.z); }

  // ================= 出生 / 装备 =================
  skinOf(wid) {
    if (this.overrideSkin && (!this._overrideSkinWeapon || this._overrideSkinWeapon === wid)) {
      return typeof Skins !== 'undefined' ? Skins.normalize(this.overrideSkin) : this.overrideSkin;
    }
    if (this.isPlayer && typeof Skins !== 'undefined') return Skins.forWeapon(wid);
    if (this.skins && this.skins[wid] && typeof Skins !== 'undefined') return Skins.normalize(this.skins[wid]);
    if (this.model && this.model.weapon && this.model.weapon.id === wid && this.model.weapon.skinId) return this.model.weapon.skinId;
    return 'default';
  }
  wearOf(wid) {
    if (typeof this.overrideWear === 'number' && (!this._overrideSkinWeapon || this._overrideSkinWeapon === wid)) {
      return clamp(this.overrideWear, 0, 0.75);
    }
    if (this.isPlayer && typeof Skins !== 'undefined' && Skins.wearForWeapon) return Skins.wearForWeapon(wid);
    if (this.remoteWear && typeof this.remoteWear[wid] === 'number') return clamp(this.remoteWear[wid], 0, 0.75);
    return 0.08;
  }
  charmOf(wid) {
    if (typeof this.overrideCharm === 'string' && (!this._overrideSkinWeapon || this._overrideSkinWeapon === wid)) {
      return this.overrideCharm;
    }
    if (this.isPlayer && typeof Skins !== 'undefined' && Skins.charmForWeapon) return Skins.charmForWeapon(wid);
    if (this.remoteCharms && typeof this.remoteCharms[wid] === 'string') return this.remoteCharms[wid];
    return 'none';
  }
  bumpSpawnSeq() {
    // 严格回绕至 1..255，保证 JSON 与二进制 uint8 spawnSeq 永不分叉，同时清除旧死亡序列标记
    this.spawnSeq = ((Number(this.spawnSeq) || 0) + 1) & 0xff || 1;
    this.killedSq = -1;
    return this.spawnSeq;
  }
  spawnAt(p, yaw) {
    this.pos.copy(p); this.prevPos.copy(p); this.renderPos.copy(p); this.vel.set(0, 0, 0);
    this.yaw = yaw; this.pitch = 0;
    this._propSafeYaw = yaw;
    this.bumpSpawnSeq();
    this._netInit = true; this._lastNetT = this.game ? this.game.time : 0; this._netCorrected = false;
    this._hbSyncTick = -1;
    this._throwTok++; this._knifeTok++; this._useHoldT = 0;
    this.hp = this.maxHp || 100; this.alive = true; this.ducked = false; this.duckAmt = 0; this.sliding = false; this.slideAmt = 0; this.jumpBufT = 0;
    this.velMod = 1; this.stamina = 0; this.stepOffset = 0; this.landInacc = 0; this.fireInacc = 0; this.recoilIdx = 0;
    this.recoilP = this.recoilY = this.punchP = this.punchY = this.punchR = this.aimPunchP = this.aimPunchY = 0;
    this.flinch = 0; this.flinchHead = 0; this.flinchSide = 0;
    this._knifeBuf = 0; this._knifeBufUntil = 0; this.meleeAnimT = 0; this.meleeAnimDur = 0;
    this.scoped = 0; this.rezoom = 0; this.adsAmount = 0; this.reloading = false; this.planting = false; this.plantT = 0; this.defusing = false; this.defuseT = 0;
    this.shieldRaised = false;
    this.revolverCharge = 0; this.revolverCharging = false; this.negevShots = 0; this.dualHand = 0;
    this.onSurf = false; this._slideHitSurf = false;
    this.onLadder = false; this.ladderRef = null; this.ladderDetachT = 0; this._acidTickT = 0;
    this.doubleJumpUsed = false;
    this._movingPlat = null; this._lastCrumbleId = null;
    this.gravityMul = 1.0; this.inLowGravity = false; this.gravityZoneId = null;
    this.nadeHold = 0; this.throwAt = 0; this.blind = 0; this.blindMax = 0; this.onGround = true;
    this.lastFlashedBy = null; this.lastFlashTime = -99;
    this.damageBy.clear(); this.dmgTo.clear(); this.dmgFrom.clear(); this.lastAttacker = null; this.roundKills = 0;
    this.burstQueue = 0; this.burstTimer = 0;
    this.cmd = newCmd();
    const mid = this.game && this.game.mode && this.game.mode.id;
    this.spawnProtect = (mid === 'tdm' || mid === 'ffa' || mid === 'knife_arena') ? 1.8 : 0;
    if (this.model) { this.game.resetModel(this); }
    if (this.isPlayer && !this.isZombie && !this.isHero && mid !== 'knife_arena') {
      const kid = normKnife(Settings.data.knife);
      if (this.inv.knife.id !== kid) this.inv.knife = new WeaponInst(kid);
    }
    const best = this.inv.primary ? 'primary' : this.inv.secondary ? 'secondary' : 'knife';
    this.weapon = null; this.switchTo(best, true);
    if (typeof FunModes !== 'undefined' && FunModes.applyBigheadVisual) FunModes.applyBigheadVisual(this.game, this);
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
    if (def.type === 'throwing_knife') {
      this.inv.throwingKnife = new WeaponInst('throwing_knife');
      this.switchTo('throwingKnife');
      return;
    }
    const w = new WeaponInst(id);
    if (def.slot === 1) { this.inv.primary = w; this.switchTo('primary'); }
    else if (def.slot === 2) { this.inv.secondary = w; this.switchTo('secondary'); }
  }
  stripForNewGame() {
    this.inv.primary = null; this.inv.secondary = null; this.inv.zeus = null; this.inv.throwingKnife = null; this.inv.nades = emptyNades();
    this.inv.c4 = false; this.inv.defuser = false; this.armor = 0; this.helmet = false;
    this.shieldRaised = false;
  }

  // W05 战术防暴盾举盾/收盾控制
  setShieldRaised(raised) {
    const isShield = !!(this.weapon && this.weapon.def && this.weapon.def.riotShield);
    const next = isShield ? !!raised : false;
    if (this.shieldRaised === next) return next;
    this.shieldRaised = next;
    if (this.weapon && this.weapon.def && this.weapon.def.riotShield) {
      this.weapon.shieldRaised = next;
    }
    this.events.push({ t: 'shield_toggle', raised: next, id: 'riot_shield' });
    this.sfx('shield_toggle', 0.45, next ? 1.05 : 0.92);
    return next;
  }
  toggleShield() {
    return this.setShieldRaised(!this.shieldRaised);
  }

  // ================= 切枪 =================
  slotWeapon(slot) {
    const I = this.inv;
    if (slot === 'primary') return I.primary;
    if (slot === 'secondary') return I.secondary;
    if (slot === 'knife') return I.knife;
    if (slot === 'zeus') return I.zeus;
    if (slot === 'throwingKnife' || slot === 'throwing_knife') return I.throwingKnife;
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
    } else if (slot === 'throwing_knife') {
      normSlot = 'throwingKnife';
    }
    const w = this.slotWeapon(slot);
    if (!w) return false;
    if (w === this.weapon || (this.weapon && normSlot === 'nade' && this.slot === 'nade' && w.id === this.weapon.id)) return false;
    if (this.slot !== normSlot) this.lastSlot = this.slot;
    this.slot = normSlot; this.weapon = w;
    if (directNadeId) this.nadeId = directNadeId;
    // W05 切离防暴盾自动收盾，切回恢复实例状态
    this.shieldRaised = !!(w.def && w.def.riotShield && w.shieldRaised);
    this.reloading = false; this.scoped = 0; this.rezoom = 0; this.adsAmount = 0; this.nadeHold = 0; this.throwAt = 0;
    this.revolverCharge = 0; this.revolverCharging = false; this.negevShots = 0;
    this.planting = false; this.plantT = 0;
    this.burstQueue = 0; this.burstTimer = 0;
    this.cmd.inspect = false;
    // 取消任何未结算的延迟刀击 / 投掷后自动切枪计时
    this._throwTok++;
    this._knifeTok++;
    this._knifeBuf = 0; this._knifeBufUntil = 0;
    this.meleeAnimT = 0; this.meleeAnimDur = 0;
    const now = this.game.time;
    this.drawEnd = now + (instant ? 0.05 : (w.def.draw || 1) * 0.85);
    // W03 杠杆步枪防跳冷却：切枪绝不清空 leverCycleLeft，切回必须补完剩余杠杆循环时间！
    const leverLeft = (w.def && w.def.leverAction && w.leverCycleLeft > 0) ? w.leverCycleLeft : 0;
    this.nextFire = Math.max(this.nextFire, this.drawEnd + leverLeft);
    this.recoilIdx = 0; this.fireInacc = 0;
    this.events.push({ t: 'draw', id: w.id });
    if (this.model) this.model.setWeapon(w.id, this.skinOf(w.id), this.wearOf(w.id));
    if (!instant && w.def.type !== 'knife') this.sfx('deploy', 0.35);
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
    // M05 (#20): 伪装道具旋转防穿墙校验（贴墙转向微推或阻断夹角，锁向时维持锁定朝向）
    if (this._isDisguisedProp()) {
      if (!this.propFacingLocked) {
        if (!Number.isFinite(this._propSafeYaw)) this._propSafeYaw = this.yaw || 0;
        const rot = this.resolvePropRotation(this.yaw || 0, this._propSafeYaw);
        if (rot.clamped) this.yaw = rot.yaw;
      } else if (!Number.isFinite(this._propSafeYaw)) {
        this._propSafeYaw = Number(this.propLockedYaw) || 0;
      }
    }
    const activeHull = this.getCollisionHull();
    // v5.1 移动平台随行（MovingPlatform）：在 unstick 前先跟随平台位移并贴合 topY，防上升平台把玩家挤向侧面
    this._movingPlat = null;
    if (this.onGround && !(g.frozen || this.planting || this.defusing) && W.getSupportingMovingPlatform) {
      const mp = W.getSupportingMovingPlatform(this.pos, Math.max(activeHull.hx, activeHull.hz));
      if (mp) {
        this._movingPlat = mp;
        const mdx = mp.dx || 0, mdy = mp.dy || 0, mdz = mp.dz || 0;
        const targetY = Math.max(this.pos.y + mdy, (mp.topY != null ? mp.topY : (this.pos.y + mdy)) + 0.001);
        const nx = this.pos.x + mdx, nz = this.pos.z + mdz;
        if (!this._worldOverlap(nx, targetY, nz, activeHull)) {
          this.pos.set(nx, targetY, nz);
        } else if (!this._worldOverlap(this.pos.x, targetY, this.pos.z, activeHull)) {
          this.pos.y = targetY;
        }
      }
    }
    this._worldUnstick(this.pos, activeHull);
    this.slideCD = Math.max(0, this.slideCD - dt);
    this.stamina = Math.max(0, this.stamina - 60 * dt);
    this.velMod = Math.min(1, this.velMod + dt * 0.5);
    this.landInacc *= Math.exp(-dt * 7);
    this.spawnProtect = Math.max(0, this.spawnProtect - dt);
    if (this.blind > 0) this.blind = Math.max(0, this.blind - dt);

    const def = this.def;
    const mid = g.mode && g.mode.id;
    let maxSpeed = def.speed;
    if (this.scoped && def.scopedSpeed) maxSpeed = def.scopedSpeed;
    // W05 举盾移速惩罚（0.72×）
    if (def.riotShield && this.shieldRaised) maxSpeed *= (def.shieldMoveMul || 0.72);
    if (this.isZombie) {
      maxSpeed = (this.isMotherZombie ? 285 : 275) * U;
      if (this.zombieRageT > 0) maxSpeed *= 1.28;
    } else if (this.isHero) {
      maxSpeed *= 1.12;
    } else if (mid === 'knife_arena') {
      maxSpeed *= 1.08;
    }
    let modeMul = (Number.isFinite(this.modeSpeedMul) && this.modeSpeedMul > 0) ? this.modeSpeedMul : 1;
    if (modeMul === 1 && g && g.mode) {
      const gm = g.mode;
      if (typeof gm.getCarrySpeedMultiplier === 'function'
        || typeof gm.getSpeedMultiplier === 'function'
        || gm._v9Snap || gm._modeSnap
        || mid === 'heist' || mid === 'prophunt') {
        if (typeof ModesV9 !== 'undefined' && ModesV9.getModeSpeedMultiplier) {
          modeMul = ModesV9.getModeSpeedMultiplier(gm, this);
        }
      }
    }
    if (Number.isFinite(modeMul) && modeMul > 0 && modeMul !== 1) maxSpeed *= modeMul;
    maxSpeed *= this.velMod;
    const frozen = g.frozen || this.planting || this.defusing;

    this.updateDuck(dt, c.duck || this.sliding);
    this.ladderDetachT = Math.max(0, (this.ladderDetachT || 0) - dt);

    // v5.0 JumpPad 定向高能弹跳板检测
    if (!frozen && W.checkJumpPad) {
      const pad = W.checkJumpPad(this.pos, PHYS.hullHalf, this.hullH(), this.id, g.time);
      if (pad && Array.isArray(pad.impulse)) {
        this.vel.set(pad.impulse[0], pad.impulse[1], pad.impulse[2]);
        this.onGround = false;
        this.onLadder = false;
        this.onSurf = false;
        this.doubleJumpUsed = false;
        if (this.sliding) this.endSlide();
        this.events.push({ t: 'jumppad' });
        const jpSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('jumppad')) ? 'jumppad' : 'jump';
        this.sound(jpSnd, 0.55, 0.75);
        if (typeof Effects !== 'undefined' && Effects.jumpPadBoost) Effects.jumpPadBoost(this.pos, pad.impulse);
      }
    }

    // v5.2+ SpringTrap 突发弹飞板检测
    if (!frozen && W.checkSpringTrap) {
      const sp = W.checkSpringTrap(this.pos, PHYS.hullHalf, this.hullH(), this.id, g.time);
      if (sp && Array.isArray(sp.impulse)) {
        this.vel.set(sp.impulse[0], sp.impulse[1], sp.impulse[2]);
        this.onGround = false;
        this.onLadder = false;
        this.onSurf = false;
        this.doubleJumpUsed = false;
        if (this.sliding) this.endSlide();
        this.events.push({ t: 'jumppad' });
        const jpSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('jumppad')) ? 'jumppad' : 'jump';
        this.sound(jpSnd, 0.58, 0.85);
        if (typeof Effects !== 'undefined' && Effects.energyPulse) Effects.energyPulse(this.pos, 1.5, 11.5, 6.0, 1.6);
      }
    }

    // v5.1 Ladder 垂直攀爬梯物理（顶部自动翻越上台、底部无磁吸脱离、Space 蹬离支持梯子转跳）
    let justJumpedOffLadder = false;
    const lad = (!frozen && this.ladderDetachT <= 0 && W.checkLadder)
      ? W.checkLadder(this.pos, PHYS.hullHalf, this.hullH()) : null;
    if (lad) {
      this.doubleJumpUsed = false;
      const lnx = lad.nx || 0, lnz = lad.nz || 1;
      const tx = -lnz, tz = lnx;
      const climbSpd = 4.8;
      const lookDown = this.pitch < -0.35 ? -1 : 1;
      const vy = c.fwd * climbSpd * lookDown;
      const syL = Math.sin(this.yaw), cyL = Math.cos(this.yaw);
      const wishLX = -syL * c.fwd + cyL * c.side;
      const wishLZ = -cyL * c.fwd - syL * c.side;
      const awayDot = wishLX * lnx + wishLZ * lnz;

      const doTopMantle = () => {
        const deckY = lad.topY + 0.06;
        let placed = false;
        for (const pushD of [0.58, 0.44, 0.30, 0.16]) {
          const mx = this.pos.x - lnx * pushD;
          const mz = this.pos.z - lnz * pushD;
          if (!W.overlapHull(mx, deckY, mz, PHYS.hullHalf, this.hullH())) {
            this.pos.set(mx, deckY, mz);
            placed = true;
            break;
          }
        }
        if (!placed && !W.overlapHull(this.pos.x, deckY, this.pos.z, PHYS.hullHalf, this.hullH())) {
          this.pos.y = deckY;
        }
        this.vel.set(-lnx * 3.8, 1.6, -lnz * 3.8);
        this.ladderDetachT = 0.28;
        this.onLadder = false;
        this.ladderRef = null;
        this.onGround = false;
        this.sound('step_metal', 0.32, 0.55);
      };

      // 1) Space 蹬离：沿梯面法线弹射 + 切向微控，完美支持 KZ 梯子转跳
      if (c.jumpPressed) {
        justJumpedOffLadder = true;
        this.vel.set(lnx * 5.4 + tx * c.side * 2.2, PHYS.jumpImpulse * 0.92, lnz * 5.4 + tz * c.side * 2.2);
        this.ladderDetachT = 0.28;
        this.onLadder = false;
        this.ladderRef = null;
        this.onGround = false;
        this.events.push({ t: 'jump' });
        this.sound('jump', 0.35, 0.55);
      } else if (this.pos.y >= lad.topY - 0.38 && vy > 0.2) {
        // 2) 攀爬至梯顶（topY - 0.38m）：自动翻越迈上顶层平台
        doTopMantle();
      } else if (this.pos.y <= lad.bottomY + 0.25 && (vy < -0.2 || (awayDot > 0.35 && vy <= 0.1))) {
        // 3) 梯底脱离：退后或背离梯面时干净脱离，彻底消除底部磁吸粘连
        const ox = this.pos.x + lnx * 0.14;
        const oz = this.pos.z + lnz * 0.14;
        if (!W.overlapHull(ox, this.pos.y, oz, PHYS.hullHalf, this.hullH())) {
          this.pos.x = ox; this.pos.z = oz;
        }
        this.vel.set(lnx * 2.2, 0, lnz * 2.2);
        this.ladderDetachT = 0.22;
        this.onLadder = false;
        this.ladderRef = null;
      } else {
        this.onLadder = true;
        this.ladderRef = lad;
        this.onGround = false;
        this.onSurf = false;
        if (this.sliding) this.endSlide();
        const sideSpd = c.side * 2.6;
        // 上攀时轻微贴靠梯面防止脱离，松手悬停静止
        const hug = vy > 0.2 ? -0.55 : 0;
        const prevY = this.pos.y;
        this.vel.set(tx * sideSpd + lnx * hug, vy, tz * sideSpd + lnz * hug);
        this.slideMove(dt);
        // 若抵达梯顶附近因屋檐微凸受阻，立即自动翻越上台
        if (vy > 0.2 && (this.pos.y >= lad.topY - 0.38 || (this.pos.y >= lad.topY - 0.65 && (this.pos.y - prevY) < vy * dt * 0.25))) {
          doTopMantle();
        } else {
          this._ladderStepDist = (this._ladderStepDist || 0) + Math.abs(vy) * dt;
          if (this._ladderStepDist > 0.55) {
            this._ladderStepDist = 0;
            this.sound('step_metal', 0.24, 0.45);
          }
          this.slideAmt = damp(this.slideAmt, 0, 12, dt);
          this.stepOffset = damp(this.stepOffset, 0, 16, dt);
          return;
        }
      }
    } else {
      this.onLadder = false;
      this.ladderRef = null;
    }

    const hs = this.hspeed();
    this.sprinting = !!c.sprint && c.fwd > 0 && this.onGround && !this.ducked && !this.sliding && !this.scoped && !this.shieldRaised && !frozen && this.def.type !== 'c4';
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

    // 85ms 跳跃输入缓冲（纯手动精准连跳，无自动连跳辅助）
    if (c.jumpPressed) this.jumpBufT = 0.085;
    else this.jumpBufT = Math.max(0, this.jumpBufT - dt);
    if (this.jumpBufT > 0 && this.onGround && !frozen) {
      this.jumpBufT = 0;
      this.vel.y = PHYS.jumpImpulse;
      if (this._movingPlat) {
        const mp = this._movingPlat;
        const invDt = dt > 1e-4 ? (1 / dt) : 0;
        const pvx = mp.vx != null ? mp.vx : (mp.dx || 0) * invDt;
        const pvy = mp.vy != null ? mp.vy : (mp.dy || 0) * invDt;
        const pvz = mp.vz != null ? mp.vz : (mp.dz || 0) * invDt;
        this.vel.x += clamp(pvx, -6, 6) * 0.85;
        this.vel.z += clamp(pvz, -6, 6) * 0.85;
        if (pvy > 0) this.vel.y += clamp(pvy, 0, 3.5);
        this._movingPlat = null;
      }
      if (this.sliding) { this.vel.x *= 1.04; this.vel.z *= 1.04; this.endSlide(); this.events.push({ t: 'slidejump' }); }
      this.onGround = false;
      this.doubleJumpUsed = false;
      this.events.push({ t: 'jump' });
      this.sound('jump', 0.3, 0.5);
    } else if (
      c.jumpPressed && !justJumpedOffLadder && !this.onGround && !this.onLadder && !this.onSurf && !frozen &&
      !this.doubleJumpUsed && ((g.map && g.map.isIwanna) || this.enableDoubleJump)
    ) {
      // v5.2 I Wanna 空中二段跳：脆爽抬升 + 空中即时转向响应 + 能量光环与复古上扬提示音
      this.doubleJumpUsed = true;
      this.jumpBufT = 0;
      this.vel.y = Math.max(this.vel.y * 0.25, 0) + 6.4;
      if (wl > 1e-4) {
        const snapSpd = Math.max(this.hspeed(), maxSpeed * 0.92);
        this.vel.x = wx * snapSpd;
        this.vel.z = wz * snapSpd;
      }
      this.events.push({ t: 'jump' });
      if (typeof Effects !== 'undefined' && Effects.energyPulse) {
        Effects.energyPulse(this.pos, 2.8, 9.5, 12.5, 1.35);
      }
      const audioMuted = typeof Settings !== 'undefined' && Settings.data && Settings.data.muted;
      const audioDest = (typeof Sound !== 'undefined') ? (Sound.sfxBus || Sound.masterBus) : null;
      if (this.isPlayer && !audioMuted && audioDest && typeof Sound !== 'undefined' && Sound.ctx && Sound.ctx.state === 'running') {
        try {
          const ctxA = Sound.ctx, t0 = ctxA.currentTime;
          const osc = ctxA.createOscillator(), gn = ctxA.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(360, t0);
          osc.frequency.exponentialRampToValueAtTime(760, t0 + 0.095);
          gn.gain.setValueAtTime(0.14, t0);
          gn.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);
          osc.connect(gn); gn.connect(audioDest);
          osc.start(t0); osc.stop(t0 + 0.115);
        } catch (e) { /* ignore */ }
      } else if (!audioMuted) {
        this.sound('jump', 0.32, 0.52);
      }
    }

    const gravZone = W.getGravityZone ? W.getGravityZone(this.pos, this.hullH()) : null;
    const zoneMul = W.getGravityMultiplier
      ? W.getGravityMultiplier(this.pos.x, this.pos.y + this.hullH() * 0.5, this.pos.z)
      : (gravZone ? (gravZone.gravityMul != null ? gravZone.gravityMul : gravZone.gravityScale) : 1);
    const gMul = ((g.opts && g.opts.lowGrav) ? 0.48 : 1) * zoneMul;
    this.gravityMul = gMul;
    this.inLowGravity = gMul < 0.95;
    this.gravityZoneId = gravZone ? gravZone.id : null;
    const wasOnSurf = !!this.onSurf;
    this._slideHitSurf = false;
    if (this.onGround && !wasOnSurf) {
      if (this.sliding) this.slideFriction(dt, wx, wz);
      else { this.friction(dt); this.accelerate(wx, wz, wish, PHYS.accelerate, dt); }
      // v5.2+ ConveyorBelt 传送带持续水平推移
      if (W.getConveyorVelocity && !frozen) {
        const cv = W.getConveyorVelocity(this.pos, PHYS.hullHalf);
        if (cv) {
          this.vel.x += cv.vx * Math.min(1, dt * 8.5);
          this.vel.z += cv.vz * Math.min(1, dt * 8.5);
        }
      }
      this.vel.y = 0;
      this.walkMove(dt);
      this.stayOnGround();
    } else {
      if (this.sliding) this.endSlide();
      // 每 tick 仅调用一次 airAccelerate（消除双倍加速与抖动）
      this.airAccelerate(wx, wz, wasOnSurf ? Math.max(wish, maxSpeed * 1.35) : wish, dt, wasOnSurf ? 90 : undefined);
      this.vel.y -= PHYS.gravity * gMul * dt * 0.5;
      this.slideMove(dt);
      this.vel.y -= PHYS.gravity * gMul * dt * 0.5;
    }

    // v5.1 SurfPrism 真实 Source/CS2 零摩擦斜坡滑翔锁定（合并 slideMove 命中 + resolveSurfs + 贴坡探针）
    this.onSurf = false;
    if (W.resolveSurfs) {
      const sr = W.resolveSurfs(this.pos, PHYS.hullHalf, this.hullH(), this.vel);
      if (sr && sr.hit) {
        if (sr.isSurf) {
          this.onSurf = true;
          this.onGround = false;
          this.surfNormal.set(sr.nx, sr.ny, sr.nz);
        } else if (sr.walkable && this.vel.y <= 0.1) {
          this.onGround = true;
          this.vel.y = 0;
        }
      }
    }
    if (!this.onSurf && this._slideHitSurf) {
      this.onSurf = true;
      this.onGround = false;
    }
    // 贴坡微距保持：防止 slideMove 回退 0.8mm 导致下一帧丢失 surf 状态
    if (!this.onSurf && wasOnSurf && this.vel.y <= 4.0 && W.surfs && W.surfs.length) {
      const sn = this.surfNormal;
      const probe = W.traceHull(
        this.pos.x, this.pos.y, this.pos.z,
        this.pos.x - sn.x * 0.08, this.pos.y - sn.y * 0.08 - 0.03, this.pos.z - sn.z * 0.08,
        PHYS.hullHalf, this.hullH(),
      );
      if (probe.frac < 1 && probe.isSurf) {
        this.onSurf = true;
        this.onGround = false;
        this.surfNormal.set(probe.nx, probe.ny, probe.nz);
      }
    }
    if (this.onSurf) {
      this.doubleJumpUsed = false;
      const snx = this.surfNormal.x, sny = this.surfNormal.y, snz = this.surfNormal.z;
      const vn = this.vel.x * snx + this.vel.y * sny + this.vel.z * snz;
      if (vn < 0) {
        this.vel.x -= snx * vn;
        this.vel.y -= sny * vn;
        this.vel.z -= snz * vn;
      }
      // 柔和上限 950 u/s（约 24.1 m/s），保持丝滑可控的 CS Surf 动量
      const surfH = Math.hypot(this.vel.x, this.vel.z);
      const maxSurfSpd = 950 * U;
      if (surfH > maxSurfSpd) {
        const k = maxSurfSpd / surfH;
        this.vel.x *= k;
        this.vel.z *= k;
      }
    }
    this.categorize();

    // M05 (#20): 伪装道具按真实旋转后半宽夹取地图边界并同步 propBox
    if (this._isDisguisedProp()) {
      const pHull = this.getCollisionHull();
      const b = this._getPropMapBounds();
      if (b && typeof b.minX === 'number') {
        const cx = clamp(this.pos.x, b.minX + pHull.hx, b.maxX - pHull.hx);
        const cz = clamp(this.pos.z, b.minZ + pHull.hz, b.maxZ - pHull.hz);
        if (cx !== this.pos.x) { this.pos.x = cx; this.vel.x = 0; }
        if (cz !== this.pos.z) { this.pos.z = cz; this.vel.z = 0; }
      }
      if (typeof ModesV9 !== 'undefined' && typeof ModesV9.getPropOrientedBox === 'function') {
        this.propBox = ModesV9.getPropOrientedBox(this);
      }
    }

    // v5.1 碎裂玻璃块（CrumbleTile）：踩踏即刻触发倒计时碎裂与脆裂提示音
    if (this.onGround && !frozen && W.triggerCrumbleTile) {
      let cid = (this.groundBox && (this.groundBox.crumbleId || this.groundBox.crumbleTileId)) || null;
      if (!cid && W.checkCrumbleTile) {
        const ct = W.checkCrumbleTile(this.pos, PHYS.hullHalf, false, 0.14);
        if (ct) cid = ct.id;
      }
      if (cid) {
        const res = W.triggerCrumbleTile(cid);
        if (res && res.triggered && this._lastCrumbleId !== cid) {
          this._lastCrumbleId = cid;
          const crackSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('glass_break')) ? 'glass_break' : 'imp_ice';
          this.sound(crackSnd, 0.30, 0.48);
        }
      } else {
        this._lastCrumbleId = null;
      }
    } else if (!this.onGround) {
      this._lastCrumbleId = null;
    }

    // 酸液警示区伤害（biolab 底部酸液池）
    if (this.onGround && this.groundBox && MATS[this.groundBox.mat] && MATS[this.groundBox.mat].hazard && mid !== 'parkour') {
      this._acidTickT = (this._acidTickT || 0) + dt;
      if (this._acidTickT >= 0.5) {
        this._acidTickT = 0;
        if (!g.client) g.applyDamage(this, null, 8, 'fall', null, null);
      }
    } else {
      this._acidTickT = 0;
    }

    // 地图致命坠落边界检测（L03 天际危机 / L10 失落空间站等高空地图）
    if (mid !== 'parkour' && !g.client && this.alive && g.map) {
      const fallY = typeof g.map.fallY === 'number'
        ? g.map.fallY
        : (typeof g.map.voidY === 'number' ? g.map.voidY : null);
      if (fallY !== null && this.pos.y < fallY) {
        g.applyDamage(this, null, Math.max(200, (this.hp || 100) + 100), 'fall', null, null);
        return;
      }
    }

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
  airAccelerate(wx, wz, wish, dt, accelOverride) {
    const isParkour = this.game && this.game.mode && this.game.mode.id === 'parkour';
    const cap = this.onSurf ? 45 * U : (isParkour ? 38 * U : PHYS.airWishCap);
    const ws = Math.min(wish, cap);
    const cur = this.vel.x * wx + this.vel.z * wz;
    const add = ws - cur; if (add <= 0) return;
    const aa = accelOverride != null ? accelOverride : (this.onSurf ? 90 : isParkour ? 42 : PHYS.airAccelerate);
    let as = aa * wish * dt; if (as > add) as = add;
    this.vel.x += as * wx; this.vel.z += as * wz;
  }

  slideMove(dt) {
    const hull = this.getCollisionHull(), p = this.pos, v = this.vel;
    let time = dt;
    let n0x = 0, n0y = 0, n0z = 0, n1x = 0, n1y = 0, n1z = 0, np = 0;
    for (let bump = 0; bump < 4; bump++) {
      const dx = v.x * time, dy = v.y * time, dz = v.z * time;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-7) break;
      const tr = this._worldTrace(p.x, p.y, p.z, p.x + dx, p.y + dy, p.z + dz, hull);
      const f = tr.frac >= 1 ? 1 : Math.max(0, tr.frac - 0.0008 / len);
      p.x += dx * f; p.y += dy * f; p.z += dz * f;
      if (tr.frac >= 1) break;
      if (tr.isSurf) {
        this._slideHitSurf = true;
        this.surfNormal.set(tr.nx, tr.ny, tr.nz);
      }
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
    const hull = this.getCollisionHull();
    const T = this._t;
    const p0 = T.a.copy(p), v0 = T.b.copy(v);
    this.slideMove(dt);
    const pD = T.c.copy(p), vD = T.d.copy(v);
    // 尝试上台阶
    p.copy(p0); v.copy(v0);
    let tr = this._worldTrace(p.x, p.y, p.z, p.x, p.y + PHYS.stepHeight, p.z, hull);
    const up = tr.frac >= 1 ? PHYS.stepHeight : Math.max(0, tr.frac * PHYS.stepHeight - 0.001);
    p.y += up;
    this.slideMove(dt);
    tr = this._worldTrace(p.x, p.y, p.z, p.x, p.y - up - 0.002, p.z, hull);
    if (tr.frac >= 1 || tr.ny < 0.7 || up < 0.01) { p.copy(pD); v.copy(vD); return; }
    p.y -= Math.max(0, tr.frac * (up + 0.002) - 0.0008);
    const dDown = (pD.x - p0.x) ** 2 + (pD.z - p0.z) ** 2;
    const dUp = (p.x - p0.x) ** 2 + (p.z - p0.z) ** 2;
    if (dDown >= dUp - 1e-9 || p.y - p0.y < 0.002) { p.copy(pD); v.copy(vD); return; }
    v.y = vD.y;
    this.stepOffset -= (p.y - p0.y);
  }
  stayOnGround() {
    const hull = this.getCollisionHull(), p = this.pos;
    const tr = this._worldTrace(p.x, p.y, p.z, p.x, p.y - PHYS.stepHeight, p.z, hull);
    if (tr.frac > 0 && tr.frac < 1 && !tr.startSolid && tr.ny > 0.7) {
      const ny = p.y - PHYS.stepHeight * tr.frac + 0.0008;
      if (p.y - ny > 0.004) { this.stepOffset += p.y - ny; p.y = ny; }
    }
  }
  categorize() {
    const hull = this.getCollisionHull(), p = this.pos;
    if (this.onSurf) { this.onGround = false; return; }
    const was = this.onGround;
    if (this.vel.y > 140 * U) { this.onGround = false; return; }
    const tr = this._worldTrace(p.x, p.y, p.z, p.x, p.y - 0.05, p.z, hull);
    if (tr.frac < 1 && tr.ny > 0.7 && !tr.isSurf) {
      p.y = p.y - 0.05 * tr.frac + 0.0008;
      this.groundBox = tr.box;
      if (!was) this.onLand();
      this.onGround = true;
    } else this.onGround = false;
  }
  onLand() {
    this.doubleJumpUsed = false;
    const fs = Math.max(0, -this.vel.y);
    this.vel.y = 0;
    const fsu = fs / U;
    const isParkour = this.game && this.game.mode && this.game.mode.id === 'parkour';
    if (!isParkour) {
      this.stamina = Math.min(80, this.stamina + 0.05 * fsu);
      const k = (100 - this.stamina) / 100;
      this.vel.x *= k; this.vel.z *= k;
    }
    this.landInacc = (this.def.inaccLand || 0) * clamp(fs / 7, 0.25, 1);
    this.events.push({ t: 'land', v: fs });
    if (this.isPlayer && this.game.onPlayerLand) this.game.onPlayerLand(fs);
    if (fs > 2.0) {
      this.sound('land', clamp(fs / 8, 0.2, 0.8), 0.6);
      if (fs > 4.5) Effects.landDust(this.pos, clamp(fs / 9, 0.3, 1));
    }
    if (isParkour) return;
    const W2 = this.game && this.game.world;
    const zoneMul2 = (W2 && W2.getGravityMultiplier)
      ? W2.getGravityMultiplier(this.pos.x, this.pos.y + this.hullH() * 0.5, this.pos.z)
      : 1;
    const gMul = ((this.game.opts && this.game.opts.lowGrav) ? 0.48 : 1) * zoneMul2;
    const fallThresh = gMul < 0.95 ? 760 : 580;
    if (fsu > fallThresh) this.game.applyDamage(this, null, Math.round((fsu - fallThresh) * (100 / (1024 - fallThresh))), 'fall', null, null);
  }
  updateDuck(dt, want) {
    if (this._isDisguisedProp()) {
      this.ducked = !!want;
      const target = this.ducked ? 1 : 0, sp = dt / 0.12;
      this.duckAmt += clamp(target - this.duckAmt, -sp, sp);
      return;
    }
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
  sound(name, vol, refVol, rate) {
    const o = { vol: refVol, ref: 2.5, roll: 1.4, maxDist: 30, src: this.id, pv: vol };
    if (rate) o.rate = rate;
    if (this.isPlayer) { Sound.play(name, rate ? { vol, rate } : { vol }); this.game.emitSnd(name, this.pos, o); }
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

    let netModeMul = (Number.isFinite(this.modeSpeedMul) && this.modeSpeedMul > 0) ? this.modeSpeedMul : 1;
    if (netModeMul === 1 && typeof ModesV9 !== 'undefined' && ModesV9.getModeSpeedMultiplier && g && g.mode) {
      netModeMul = ModesV9.getModeSpeedMultiplier(g.mode, this);
    }
    const baseSpd = Math.max((this.def && this.def.speed) || 250 * U, 250 * U) * netModeMul;
    const hasHighMobility = !!(
      (g && g.mode && (g.mode.id === 'parkour' || g.mode.id === 'zombie' || g.mode.id === 'knife_arena')) ||
      (g && g.world && ((g.world.jumpPads && g.world.jumpPads.length) || (g.world.surfs && g.world.surfs.length))) ||
      this.isZombie
    );
    const maxHorizSpd = hasHighMobility ? 24.0 : Math.max(baseSpd * PHYS.sprintMul, 9.6 * netModeMul);
    let obsSpd = 0;
    let dx = 0, dz = 0;

    const isDisguisedProp = this._isDisguisedProp();
    const nextHull = isDisguisedProp
      ? this.getCollisionHull(this.propFacingLocked ? (Number(this.propLockedYaw) || 0) : wrapAngle(yw))
      : { isProp: false, hx: PHYS.hullHalf, hz: PHYS.hullHalf, h: (f & 1) ? PHYS.crouchH : PHYS.standH };
    const W = g && g.world;
    let correctedNow = false;

    if (locked) {
      // 冻结 / 安包 / 拆弹期间始终禁止水平位移与速度伪造（含出生后首包）
      vx = 0; vz = 0; vyIn = clamp(vyIn, -12, 2);
      const dyLock = clamp(clampedY - this.pos.y, -0.5, 0.05);
      const nextY = this.pos.y + dyLock;
      if (!W || typeof W.overlapHull !== 'function' || !this._worldOverlap(this.pos.x, nextY, this.pos.z, nextHull, 0.03)) {
        this.pos.y = nextY;
      }
      this._netInit = true;
      correctedNow = Math.hypot(clampedX - this.pos.x, clampedZ - this.pos.z) > 0.15;
    } else {
      dx = clampedX - this.pos.x;
      dz = clampedZ - this.pos.z;
      const dh = Math.hypot(dx, dz);
      const maxStepH = Math.max(0.45, maxHorizSpd * 1.8 * dtNet);
      let targetX = clampedX;
      let targetY = clampedY;
      let targetZ = clampedZ;
      if (this._netInit && dh > maxStepH) {
        const scale = maxStepH / dh;
        targetX = this.pos.x + dx * scale;
        targetY = clamp(clampedY, this.pos.y - 6, this.pos.y + 4);
        targetZ = this.pos.z + dz * scale;
        dx *= scale; dz *= scale;
        correctedNow = true;
      }
      // 房主世界碰撞兜底校验：拒绝穿墙/穿地坐标并触发客机纠偏回拉（道具模式采用真实旋转后道具尺寸）
      const colEps = isDisguisedProp ? 0.005 : 0.03;
      if (
        W && typeof W.overlapHull === 'function' &&
        this._worldOverlap(targetX, targetY, targetZ, nextHull, colEps)
      ) {
        const curHull = isDisguisedProp ? this.getCollisionHull() : nextHull;
        const curBlocked = !!this._worldOverlap(this.pos.x, this.pos.y, this.pos.z, curHull, colEps);
        if (!curBlocked) {
          if (!this._worldOverlap(targetX, targetY, this.pos.z, nextHull, colEps)) {
            targetZ = this.pos.z; dz = 0; vz = 0;
          } else if (!this._worldOverlap(this.pos.x, targetY, targetZ, nextHull, colEps)) {
            targetX = this.pos.x; dx = 0; vx = 0;
          } else {
            targetX = this.pos.x; targetY = this.pos.y; targetZ = this.pos.z;
            dx = 0; dz = 0; vx = 0; vz = 0;
          }
          correctedNow = true;
        }
      }
      this.pos.set(targetX, targetY, targetZ);
      this._netInit = true;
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
    if (correctedNow) {
      this._netCorrected = true;
      this._netCorrSeq = ((this._netCorrSeq || 0) + 1) & 0xff;
    }

    this.vel.set(clamp(vx, -28, 28), clamp(vyIn, -32, 32), clamp(vz, -28, 28));
    let nextYaw = wrapAngle(yw);
    if (isDisguisedProp && !this.propFacingLocked) {
      const rot = this.resolvePropRotation(nextYaw, Number.isFinite(this._propSafeYaw) ? this._propSafeYaw : this.yaw);
      if (rot && rot.clamped) {
        nextYaw = rot.yaw;
        correctedNow = true;
      }
      if (rot && rot.nudged) correctedNow = true;
    }
    this.yaw = nextYaw; this.pitch = clamp(pt, -89 * DEG, 89 * DEG);
    if (isDisguisedProp) {
      const pHull = this.getCollisionHull();
      const b = this._getPropMapBounds();
      if (b && typeof b.minX === 'number') {
        const cx = clamp(this.pos.x, b.minX + pHull.hx, b.maxX - pHull.hx);
        const cz = clamp(this.pos.z, b.minZ + pHull.hz, b.maxZ - pHull.hz);
        if (cx !== this.pos.x || cz !== this.pos.z) {
          this.pos.x = cx; this.pos.z = cz;
          correctedNow = true;
        }
      }
      if (typeof ModesV9 !== 'undefined' && typeof ModesV9.getPropOrientedBox === 'function') {
        this.propBox = ModesV9.getPropOrientedBox(this);
      }
      if (correctedNow) {
        this._netCorrected = true;
        this._netCorrSeq = ((this._netCorrSeq || 0) + 1) & 0xff;
      }
    }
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
        // 狙击枪的 inaccCrouch 是开镜蹲姿精度，不能用于盲狙。
        base = def.type !== 'sniper' && this.ducked && this.onGround ? (def.inaccCrouch ?? def.inaccStand) : def.inaccStand;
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
    let total = base + move + air + this.landInacc + this.fireInacc;
    // Negev 暴风重机枪：前 10 发散布较大，第 10 发后收束成 850 RPM 激光束
    if (def.negevRamp) {
      const rampN = def.negevRampShots || 10;
      const shots = this.negevShots || 0;
      if (shots < rampN) {
        total += 20 * (1 - shots / rampN);
      } else {
        total = Math.max(1.2, total * 0.16);
      }
    }
    // 退镜动画仅影响持枪姿态和视野，不能覆盖移动、落地和连续射击惩罚。
    return total;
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
    if (def.negevRamp && now - this.lastShot > 0.34) this.negevShots = Math.max(0, (this.negevShots || 0) - dt * 18);
    // 平滑 ADS 过渡值 (0..1) 供 True 3D ADS ViewModel / Optics / Killcam 使用
    const wantAds = (this.scoped > 0 && def.scope && !this.reloading && !this.sprinting) ? 1 : 0;
    this.adsAmount = damp(this.adsAmount || 0, wantAds, 16, dt);
    const pat = patternAt(def, this.recoilIdx);
    const recMul = (this.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1;
    this.recoilP = damp(this.recoilP, pat[0] * recMul, 30, dt);
    this.recoilY = damp(this.recoilY, pat[1] * recMul, 30, dt);
    this.punchP = damp(this.punchP, 0, 12, dt); this.punchY = damp(this.punchY, 0, 12, dt);
    this.punchR = damp(this.punchR, 0, 16, dt);
    this.aimPunchP = damp(this.aimPunchP, 0, 9, dt); this.aimPunchY = damp(this.aimPunchY, 0, 9, dt);
    if (this.flinch > 0) this.flinch = Math.max(0, this.flinch - dt * 6.5);
    if (this.flinchHead > 0) this.flinchHead = Math.max(0, this.flinchHead - dt * 5.5);
    if (this.meleeAnimDur > 0 && this.meleeAnimT > 0) {
      this.meleeAnimT += dt;
      if (this.meleeAnimT >= this.meleeAnimDur) { this.meleeAnimT = 0; this.meleeAnimDur = 0; }
    }
    this.zoomT += dt;
    if (now < this.drawEnd) return;
    // W03 杠杆步枪射后独立循环状态机（仅在掏枪完成且未换弹时推进，切枪/换弹/检视绝不可跳过）
    if (def.leverAction && (w.leverCycleLeft || 0) > 0) {
      if (typeof WeaponsV9 !== 'undefined' && WeaponsV9.tickLeverCycle) {
        WeaponsV9.tickLeverCycle(this, dt);
      } else if (!this.reloading && !this.planting && !this.defusing) {
        w.leverCycleLeft = Math.max(0, w.leverCycleLeft - dt);
        w.leverCycleActive = w.leverCycleLeft > 1e-6;
        if (!w.leverCycleActive) {
          w.leverCycleLeft = 0;
          this.events.push({ t: 'lever_done', id: w.id });
          this.sfx('lever_cycle', 0.42, 1.0);
        }
      }
    }
    if (this.reloading && now >= this.reloadEnd) {
      if (def.shellReload) {
        const shellRes = (typeof WeaponsV9 !== 'undefined' && WeaponsV9.reloadOneShell)
          ? WeaponsV9.reloadOneShell(w, g.infiniteAmmo)
          : (() => {
            if (w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) {
              w.mag++; if (!g.infiniteAmmo) w.reserve--;
              return { loaded: true, complete: !(w.mag < def.mag && (w.reserve > 0 || g.infiniteAmmo)) };
            }
            return { loaded: false, complete: true };
          })();
        if (!shellRes.complete) {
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
            // XM1014 / 双管霰弹 / 杠杆步枪逐发装填无拉泵延迟（杠杆仍保留未完成的 leverCycleLeft！）
            this.sfx('bolt', 0.36, 1.15);
          }
        }
      } else {
        const need = def.mag - w.mag, take = g.infiniteAmmo ? need : Math.min(need, w.reserve);
        w.mag += take; if (!g.infiniteAmmo) w.reserve -= take;
        this.reloading = false;
      }
    }
    const allowScope = !(g && g.mode && typeof g.mode.canScope === 'function' && g.mode.canScope(this) === false);
    if (!allowScope) {
      this.scoped = 0;
      this.rezoom = 0;
      this.adsAmount = 0;
    }
    if (allowScope && this.rezoom && now >= this.nextFire - 0.05 && !this.reloading && !this.defusing && !this.planting) {
      this.scoped = this.rezoom; this.rezoom = 0; this.zoomT = 0;
    }
    const type = def.type;
    if (type === 'grenade') return this.updateNade(dt);
    if (type === 'c4') return this.updateC4(dt);
    if (type === 'knife') return this.updateKnife(wantInspect);
    if (type === 'zeus') return this.updateZeus(wantInspect);
    if (type === 'throwing_knife') return this.updateThrowingKnife(wantInspect);
    if (wantInspect && !this.reloading && !this.defusing && !this.planting && now >= this.nextFire) {
      this.events.push({ t: 'inspect' });
    }
    // W05 战术防暴盾：右键举盾/收盾
    if (def.riotShield && !this.reloading && !this.defusing && !this.planting && c.attack2Pressed) {
      this.toggleShield();
    }
    // W07 信号枪：右键切换区域标记 (mark) <-> 呼叫补给 (supply)
    if (type === 'flare' && !this.reloading && !this.defusing && !this.planting && c.attack2Pressed) {
      if (typeof WeaponsV9 !== 'undefined' && WeaponsV9.flares && WeaponsV9.flares.toggleFlareMode) {
        WeaponsV9.flares.toggleFlareMode(w);
      } else {
        w.flareMode = w.flareMode === 'supply' ? 'mark' : 'supply';
      }
      this.sfx('burst_toggle', 0.45);
    }
    const wantDoubleBarrel = !!(def.doubleBarrel && c.attack2Pressed);
    const trigger = w.burst ? c.attackPressed : (def.auto ? c.attack : (c.attackPressed || wantDoubleBarrel));
    const leverReady = !def.leverAction || ((w.leverCycleLeft || 0) <= 1e-6);
    // 霰弹枪/杠杆逐发填装过程中开火可立即中断换弹并射击（杠杆枪仍严格受 leverCycleLeft 约束！）
    if (trigger && this.reloading && def.shellReload && w.mag > 0 && leverReady && now >= this.nextFire && !g.noFire && !this.defusing && !this.planting) {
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
    if (def.scope && allowScope && !this.reloading && !this.defusing && !this.planting) {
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
    const canFire = !this.reloading && !this.defusing && !this.planting && this.burstQueue === 0 && leverReady && !(def.riotShield && this.shieldRaised) && now >= this.nextFire && this.sprintRecover <= 0 && !this.sprinting && !g.noFire;
    // R8 战术左轮专属机制：左键 0.18s 击锤蓄力精准重击；右键近距快速扇击
    if (def.chargeFire) {
      if (canFire && w.mag > 0) {
        if (def.fanFire && (c.attack2Pressed || c.attack2)) {
          this.revolverCharge = 0;
          this.revolverCharging = false;
          this.fire(now, false, { fan: true });
        } else if (c.attack) {
          if (!this.revolverCharging) {
            this.revolverCharging = true;
            this.revolverCharge = 0;
            this.sfx('dry', 0.32, 1.35);
            this.events.push({ t: 'charge', id: def.id, start: true });
          }
          this.revolverCharge += dt;
          if (this.revolverCharge >= def.chargeFire) {
            this.revolverCharge = 0;
            this.revolverCharging = false;
            this.fire(now, false, { charged: true });
          }
        } else if (this.revolverCharging) {
          this.revolverCharging = false;
          this.revolverCharge = 0;
          this.events.push({ t: 'chargecancel', id: def.id });
        }
      } else {
        if (w.mag === 0 && (c.attackPressed || c.attack2Pressed) && canFire) {
          this.sfx('dry', 0.5); this.nextFire = now + 0.2;
        }
        this.revolverCharging = false;
        this.revolverCharge = 0;
      }
      return;
    }

    if (trigger && canFire) {
      if (w.mag > 0) {
        if (type === 'crossbow') {
          this.fireCrossbow(now);
        } else if (type === 'flare') {
          this.fireFlareGun(now);
        } else if (w.burst) {
          this.fire(now, true);
          this.burstQueue = Math.min(2, w.mag);
          if (this.burstQueue > 0) this.burstTimer = 0.055;
          else this.nextFire = now + (def.id === 'glock' ? 0.34 : 0.28);
        } else {
          this.fire(now, false, wantDoubleBarrel ? { doubleBarrel: true } : undefined);
        }
      } else if (c.attackPressed || wantDoubleBarrel) { this.sfx('dry', 0.5); this.nextFire = now + 0.2; }
    }
  }

  fireCrossbow(now) {
    const w = this.weapon, def = w.def, g = this.game;
    this.spawnProtect = 0;
    w.mag = Math.max(0, w.mag - 1);
    this.nextFire = now + (def.cycle || 1.35);
    this.lastShot = now;
    const eye = this.eyePos(this._t.b).clone();
    const dir = dirFromAngles(this.yaw, this.pitch, new THREE.Vector3());
    this.punchP += (def.viewKick && def.viewKick[0]) || 1.35;
    this.punchY += rand(-0.24, 0.24);
    if (typeof g.fireCrossbowBolt === 'function') {
      g.fireCrossbowBolt(this, eye, dir, def);
    } else if (typeof WeaponsV9 !== 'undefined' && WeaponsV9.bolts) {
      WeaponsV9.bolts.spawnBolt({
        ownerId: this.id,
        team: this.team,
        origin: eye,
        dir,
        speed: def.boltSpeed || 68,
        gravity: def.boltGravity || 9.8,
        damage: def.damage || 98,
        hsMult: def.hsMult || 2.6,
        armorPen: def.armorPen || 0.92,
        createdAt: now,
      });
    }
    if (typeof g.weaponFired === 'function') g.weaponFired(this, def);
    this.events.push({ t: 'crossbow_fire', id: def.id, empty: w.mag === 0 });
    this.events.push({ t: 'fire', id: def.id, empty: w.mag === 0 });
  }

  fireFlareGun(now) {
    const w = this.weapon, def = w && w.def, g = this.game;
    if (!w || !def || w.mag <= 0) return { ok: false, reason: 'no_ammo' };
    const t = Number.isFinite(now) ? now : ((g && Number.isFinite(g.time)) ? g.time : 0);
    const modeId = (g && g.mode && g.mode.id) || 'range';
    const flareMode = w.flareMode === 'supply' ? 'supply' : 'mark';
    const mgr = (g && (g._v9Flares || g._flareMgr)) || (typeof WeaponsV9 !== 'undefined' ? WeaponsV9.flares : null);
    let gate = null;
    if (g && typeof g.canFireFlare === 'function') {
      gate = g.canFireFlare(this, t);
    } else if (mgr && typeof mgr.canActorFire === 'function') {
      gate = mgr.canActorFire(this, t, modeId, g && g.opts);
    } else if (mgr && typeof mgr.canUseFlare === 'function') {
      gate = mgr.canUseFlare(modeId, g && g.opts);
    }
    if (gate === false || (gate && gate.ok === false)) {
      const reason = (gate && gate.reason) || 'blocked';
      this.sfx(reason === 'cooldown' ? 'dry' : 'ui_deny', 0.45);
      this.nextFire = t + (reason === 'cooldown' ? 0.25 : 0.35);
      return { ok: false, reason, cooldownLeft: (gate && gate.cooldownLeft) || 0 };
    }
    const eye = this.eyePos(this._t.b).clone();
    const dir = dirFromAngles(this.yaw, this.pitch, new THREE.Vector3());
    let fireRes = null;
    if (g && typeof g.fireFlare === 'function') {
      fireRes = g.fireFlare(this, eye, dir, def, flareMode);
    } else if (mgr && typeof mgr.fireFlare === 'function') {
      fireRes = mgr.fireFlare({
        ownerId: this.id,
        team: this.team,
        flareMode,
        origin: eye,
        dir,
        now: t,
        modeId,
        opts: g && g.opts,
      });
    }
    if (fireRes === false || (fireRes && fireRes.ok === false)) {
      const reason = (fireRes && fireRes.reason) || 'blocked';
      this.sfx(reason === 'cooldown' ? 'dry' : 'ui_deny', 0.45);
      this.nextFire = t + (reason === 'cooldown' ? 0.25 : 0.35);
      return typeof fireRes === 'object' && fireRes ? fireRes : { ok: false, reason };
    }
    this.spawnProtect = 0;
    if (!(g && g.infiniteAmmo)) w.mag = Math.max(0, w.mag - 1);
    this.nextFire = t + (def.cycle || 1.2);
    this.lastShot = t;
    this.punchP += (def.viewKick && def.viewKick[0]) || 2.4;
    this.punchY += rand(-0.45, 0.45);
    if (g && typeof g.weaponFired === 'function') g.weaponFired(this, def);
    this.events.push({ t: 'flare_fire', id: def.id, flareMode, empty: w.mag === 0 });
    this.events.push({ t: 'fire', id: def.id, empty: w.mag === 0 });
    return fireRes || { ok: true };
  }

  updateThrowingKnife(wantInspect) {
    const c = this.cmd, g = this.game, now = g.time, w = this.weapon, def = this.def;
    if (wantInspect && !this.defusing && !this.planting && now >= this.nextFire) {
      this.events.push({ t: 'inspect', id: def.id });
    }
    if (this.defusing || this.planting || g.noFire || now < this.nextFire) return;
    if (c.attackPressed) {
      if (!w || w.mag <= 0) {
        if (w && w.reserve > 0) {
          w.mag = 1;
          w.reserve -= 1;
        } else {
          this.sfx('dry', 0.45);
          this.nextFire = now + 0.2;
          return;
        }
      }
      this.spawnProtect = 0;
      w.mag = Math.max(0, w.mag - 1);
      if (w.mag === 0 && w.reserve > 0) {
        w.mag = 1;
        w.reserve -= 1;
      }
      this.nextFire = now + (def.cycle || 0.65);
      this.lastShot = now;
      const eye = this.eyePos(this._t.b).clone();
      const dir = dirFromAngles(this.yaw, this.pitch, new THREE.Vector3());
      this.punchP += 0.9;
      if (typeof g.throwKnifeProjectile === 'function') {
        g.throwKnifeProjectile(this, eye, dir, def);
      } else if (typeof WeaponsV9 !== 'undefined' && WeaponsV9.knives) {
        WeaponsV9.knives.throwKnife({
          ownerId: this.id,
          team: this.team,
          origin: eye,
          dir,
          speed: def.throwSpeed || 34,
          gravity: def.throwGravity || 9.8,
          damage: def.damage || 105,
          hsMult: def.hsMult || 2.0,
          createdAt: now,
        });
      }
      this.sound('shot_throwing_knife', 0.56, 0.50);
      if (g && typeof g.noise === 'function') g.noise(this, this.pos, def.soundRadiusM || 6);
      this.events.push({ t: 'throwing_knife_throw', id: def.id, empty: w.mag === 0 && w.reserve === 0 });
      this.events.push({ t: 'fire', id: def.id, empty: w.mag === 0 && w.reserve === 0 });
    }
  }

  fire(now, isBurst, fireOpts) {
    const w = this.weapon, def = w.def, g = this.game;
    if (def && (def.type === 'flare' || def.id === 'flare_gun')) {
      return this.fireFlareGun(now);
    }
    const scopeAllowed = !(g && g.mode && typeof g.mode.canScope === 'function' && g.mode.canScope(this) === false);
    if (!scopeAllowed) {
      this.scoped = 0;
      this.rezoom = 0;
      this.adsAmount = 0;
    }
    const isFan = !!(fireOpts && fireOpts.fan);
    const isCharged = !!(fireOpts && fireOpts.charged);
    const wantDouble = !!(fireOpts && fireOpts.doubleBarrel && def.doubleBarrel);
    this.spawnProtect = 0;
    let shellsConsumed = 1;
    let pellets = def.pellets || 1;
    let cycleSec = isFan && def.fanCycle ? def.fanCycle : def.cycle;
    let kickScale = 1;
    let firedBarrels = 1;
    let soundOverride = null;
    if (def.doubleBarrel) {
      const dbRes = (typeof WeaponsV9 !== 'undefined' && WeaponsV9.resolveDoubleBarrelFire)
        ? WeaponsV9.resolveDoubleBarrelFire(w, wantDouble, g.infiniteAmmo)
        : {
          barrels: wantDouble && w.mag >= 2 ? 2 : 1,
          shellsConsumed: wantDouble && w.mag >= 2 ? 2 : 1,
          pellets: (def.pellets || 9) * (wantDouble && w.mag >= 2 ? 2 : 1),
          cycleSec: (wantDouble && w.mag >= 2) ? (def.doubleCycle || 0.48) : (def.cycle || 0.28),
          kickMul: (wantDouble && w.mag >= 2) ? 1.55 : 1.0,
          soundKey: (wantDouble && w.mag >= 2) ? (def.doubleSound || 'db_shotgun_double') : def.sound,
        };
      firedBarrels = dbRes.barrels;
      shellsConsumed = dbRes.shellsConsumed;
      pellets = dbRes.pellets;
      cycleSec = dbRes.cycleSec;
      kickScale = dbRes.kickMul || 1;
      soundOverride = dbRes.soundKey || null;
    }
    const lastRound = w.mag <= shellsConsumed;
    if (!g.infiniteAmmo) w.mag = Math.max(0, w.mag - shellsConsumed);
    this.nextFire = now + cycleSec;
    if (def.leverAction) {
      const lcDur = (typeof WeaponsV9 !== 'undefined' && WeaponsV9.beginLeverCycle)
        ? WeaponsV9.beginLeverCycle(w)
        : (w.leverCycleLeft = def.leverCycleDur || 0.72, w.leverCycleDur = def.leverCycleDur || 0.72, w.leverCycleActive = true, w.leverCycleDur);
      this.nextFire = Math.max(this.nextFire, now + lcDur);
      this.events.push({ t: 'lever_cycle', id: def.id, dur: lcDur });
    }
    this.lastShot = now;
    if (def.negevRamp) this.negevShots = Math.min(150, (this.negevShots || 0) + 1);
    if (def.dualWield) this.dualHand = 1 - (this.dualHand || 0);
    const bMul = isBurst ? 0.72 : (isCharged ? 0.55 : 1);
    const negevBeam = !!(def.negevRamp && (this.negevShots || 0) >= (def.negevRampShots || 10));
    const recMul = ((this.scoped && def.scopedRecoilMult) ? def.scopedRecoilMult : 1) * (negevBeam ? 0.38 : 1);
    const inacc = (this.inaccuracy() / 1000) * bMul + (isFan ? ((def.fanSpread || 28) / 1000) : 0);
    const spreadBase = ((def.spread / 1000) * bMul * (negevBeam ? 0.22 : 1)) + (isFan ? ((def.fanSpread || 28) / 1000) * 0.5 : 0);
    const pat = patternAt(def, this.recoilIdx);
    const jit = this.recoilIdx > 1 ? (negevBeam ? 0.02 : 0.1) : 0;
    const bp = this.pitch + (pat[0] * recMul + rand(-jit, jit) * 0.5 + this.aimPunchP) * DEG;
    const by = this.yaw - (pat[1] * recMul + rand(-jit, jit) - this.aimPunchY) * DEG;
    const baseDir = dirFromAngles(by, bp, new THREE.Vector3());
    const cyw = Math.cos(by), syw = Math.sin(by), sp = Math.sin(bp), cp = Math.cos(bp);
    const eye = this.eyePos(this._t.b);
    const dirs = [];
    for (let i = 0; i < pellets; i++) {
      let sx, sy;
      if (i === 0) {
        const a1 = Math.random() * Math.PI * 2, r1 = Math.random() * inacc;
        const a2 = Math.random() * Math.PI * 2, r2 = Math.random() * spreadBase;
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
    this.fireInacc = Math.min(this.fireInacc + def.inaccFire * recMul, def.inaccFire * 12);
    const vkMul = recMul * (isFan ? 1.25 : 1) * kickScale;
    this.punchP += def.viewKick[0] * rand(0.9, 1.15) * vkMul;
    const kickYaw = rand(-1, 1) * def.viewKick[1] * vkMul;
    this.punchY += kickYaw;
    this.punchR += (kickYaw * 0.65 + rand(-0.35, 0.45) * def.viewKick[0] * 0.45 * vkMul);
    const wasScoped = scopeAllowed ? this.scoped : 0;
    // 仅拉栓狙击枪开火后退镜回栓；SCAR-20 连狙及 AUG/SG553/P90/Vector 保持开镜连射
    if (def.scope && def.type === 'sniper' && !def.autoSniper && this.scoped) { this.rezoom = this.scoped; this.scoped = 0; }
    const shotSid = !g.client
      ? (typeof g.nextShotEventId === 'function'
        ? g.nextShotEventId(this.id)
        : ('shot_' + this.id + '_' + (g._shotEventSeq = (g._shotEventSeq || 0) + 1)))
      : null;
    if (g.net && g.net.host) {
      const shotHt = Math.round((g.time || 0) * 1000) / 1000;
      g.net.emit(dirs.length > 1
        ? { t: 'shot', a: this.id, o: _anv(eye), ds: dirs.map(_anv), w: def.id, sid: shotSid, ht: shotHt }
        : { t: 'shot', a: this.id, o: _anv(eye), d: _anv(dirs[0]), w: def.id, sid: shotSid, ht: shotHt });
    }
    const shootAll = () => { for (let i = 0; i < dirs.length; i++) g.fireBullet(this, eye, dirs[i], def, { wasScoped, noscope: !wasScoped, lastRound, pelletIdx: i, fan: isFan, shotId: shotSid }); };
    if (this.remote && g.net) g.net.rewind(this, shootAll);
    else shootAll();
    if (this.isPlayer && typeof HUD !== 'undefined' && HUD.flushHitmarker) HUD.flushHitmarker();
    const fireDef = soundOverride && soundOverride !== def.sound ? Object.assign({}, def, { sound: soundOverride }) : def;
    g.weaponFired(this, fireDef);
    if (firedBarrels === 2) {
      this.events.push({ t: 'double_fire', id: def.id, barrels: 2, shellsConsumed });
    }
    this.events.push({ t: 'fire', id: def.id, empty: w.mag === 0, hand: def.dualWield ? this.dualHand : 0, fan: isFan, doubleBarrel: firedBarrels === 2, barrels: firedBarrels });
  }

  startReload() {
    const w = this.weapon, def = this.def;
    this.reloading = true;
    this.reloadEnd = this.game.time + def.reload;
    if (def.riotShield && this.shieldRaised) this.setShieldRaised(false);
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
    const c = this.cmd, now = this.game.time, def = this.def;
    if (this.defusing || this.planting) { this._knifeBuf = 0; return; }
    if (c.attackPressed) { this._knifeBuf = 1; this._knifeBufUntil = now + 0.095; }
    else if (c.attack2Pressed) { this._knifeBuf = 2; this._knifeBufUntil = now + 0.095; }
    if (this._knifeBuf && now > this._knifeBufUntil) this._knifeBuf = 0;
    if (wantInspect && now >= this.nextFire) { this.events.push({ t: 'inspect', id: def.id }); }
    if (now < this.nextFire || this.game.noFire) return;
    const slashCyc = def.slashCycle || 0.40;
    const stabCyc = def.stabCycle || 0.95;
    if (c.attack || this._knifeBuf === 1) {
      this._knifeBuf = 0;
      const combo = now - this.lastShot < 0.95;
      this.knifeAttack(false, combo);
      this.nextFire = now + (combo ? slashCyc * 1.08 : slashCyc);
    } else if (c.attack2 || this._knifeBuf === 2) {
      this._knifeBuf = 0;
      this.knifeAttack(true, false);
      this.nextFire = now + stabCyc;
    }
  }
  knifeAttack(heavy, combo) {
    const g = this.game, def = this.def, id = def.id;
    this.spawnProtect = 0;
    this.lastShot = g.time;
    this.knifeCombo = combo ? this.knifeCombo + 1 : 0;
    const sd = (this.knifeCombo % 2) ? -1 : 1;
    this.events.push({ t: heavy ? 'stab' : 'slash', n: this.knifeCombo, id });

    // 第三人称同步全身挥砍/突刺计时
    this.meleeAnimT = 0.001;
    this.meleeAnimType = heavy ? 'stab' : 'slash';
    this.meleeAnimSide = sd;
    this.meleeAnimDur = id === 'katana' ? (heavy ? 0.82 : 0.45)
      : id === 'tomahawk' ? (heavy ? 0.88 : 0.48)
        : id === 'zombie_claws' ? (heavy ? 0.58 : 0.38)
          : id === 'm9' ? (heavy ? 0.82 : 0.43)
            : id === 'butterfly' ? (heavy ? 0.80 : 0.42)
              : (heavy ? 0.78 : 0.40);

    // 挥刀瞬间赋予自然随动微晃（轻击利落甩腕、重击沉肩下压）
    if (heavy) {
      this.punchP += id === 'tomahawk' ? -0.95 : -0.45;
      this.punchY += id === 'karambit' ? -0.65 : 0.25;
      this.punchR += id === 'tomahawk' ? -0.55 : 0.65;
    } else {
      const wScale = id === 'katana' || id === 'tomahawk' ? 1.25 : 1.0;
      this.punchP -= 0.22 * wScale;
      this.punchY += sd * 0.48 * wScale;
      this.punchR -= sd * 0.62 * wScale;
    }

    const hasSnd = typeof Sound !== 'undefined' && Sound && Sound.has;
    const swingSnd = (id === 'katana' && hasSnd && Sound.has('katana_slash')) ? 'katana_slash'
      : (id === 'tomahawk' && hasSnd && Sound.has('tomahawk_chop')) ? 'tomahawk_chop'
        : (id === 'zombie_claws' && hasSnd && Sound.has('zombie_claw')) ? 'zombie_claw'
          : (heavy && hasSnd && Sound.has('knife_heavy_swing')) ? 'knife_heavy_swing'
            : 'knife_swing';
    const swingVol = heavy ? 0.66 : 0.54;
    const swingRate = id === 'katana' ? (heavy ? 0.88 : rand(0.96, 1.10))
      : id === 'tomahawk' ? (heavy ? 0.84 : rand(0.98, 1.08))
        : id === 'zombie_claws' ? (heavy ? 0.90 : rand(0.96, 1.08))
          : (heavy ? rand(0.94, 1.02) : rand(0.96, 1.12));
    this.sound(swingSnd, swingVol, heavy ? 0.72 : 0.62, swingRate);

    const tok = ++this._knifeTok;
    // 命中帧与第一人称折斩过准星时刻精确对齐
    const delay = heavy
      ? (id === 'tomahawk' ? 0.26 : id === 'katana' ? 0.20 : id === 'zombie_claws' ? 0.15 : 0.21)
      : (id === 'tomahawk' ? 0.125 : id === 'katana' ? 0.115 : id === 'm9' ? 0.105 : id === 'zombie_claws' ? 0.09 : 0.095);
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
      if (typeof this.game.canSpawnGrenade === 'function' && !this.game.canSpawnGrenade(this)) return;
      if (typeof FunModes !== 'undefined' && typeof FunModes.canThrowNade === 'function' && !FunModes.canThrowNade(this.game, this)) return;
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
    if (!id || !this.inv.nades || (this.inv.nades[id] || 0) <= 0) return false;
    if (typeof g.canSpawnGrenade === 'function' && !g.canSpawnGrenade(this)) return false;
    if (typeof FunModes !== 'undefined' && typeof FunModes.canThrowNade === 'function' && !FunModes.canThrowNade(g, this)) return false;
    const { src, vel } = this.computeThrow(this.throwStrength);
    const spawned = g.spawnGrenade(id, src, vel, this);
    if (spawned === null) return false;
    this.spawnProtect = 0;
    if (this.isPlayer && g.mode && g.mode.id === 'range') {
      g.mode.lastNade = { id, pos: src.clone(), vel: vel.clone(), strength: this.throwStrength };
    } else {
      this.inv.nades[id] = Math.max(0, this.inv.nades[id] - 1);
      if (typeof FunModes !== 'undefined' && FunModes.onNadeThrown) FunModes.onNadeThrown(g, this, id);
    }
    const tok = ++this._throwTok;
    const expectedSlot = this.slot;
    g.later(0.35, () => {
      if (!this.alive || this._throwTok !== tok || this.slot !== expectedSlot) return;
      if ((this.inv.nades[id] || 0) > 0) { this.weapon = null; this.nadeId = id; this.switchTo('nade'); }
      else if (!this.switchTo(this.lastSlot !== 'nade' ? this.lastSlot : this.bestSlot())) this.switchTo(this.bestSlot());
    });
    return true;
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
