'use strict';
// ======================================================================
//  game.js —— 对局：子弹（穿透/命中盒/距离衰减/护甲）、伤害与击杀、
//              投掷物（含诱饵弹）、电击枪、掉落物、无线电、战术黑板、
//              观战、模式（爆破/搭档/死斗/混战/军备/回防/靶场 3.0）、经济
// ======================================================================
const GROUP_MULT = { head: 4, chest: 1, stomach: 1.25, arm: 1, leg: 0.75 };
const _GAME_DEFAULT_SOFT_DIMS = Object.freeze({ r: 0.4, h: 1.6 });
const RADIO_LABELS = {
  follow: '跟我走',
  hold: '守住此点',
  retake: '集结回防',
  goA: '进攻 A 点',
  goB: '进攻 B 点',
  backup: '需要支援',
  drop: '请求发枪',
  drop_gun: '请求发枪',
};
const _ginv = new THREE.Matrix4(), _glo = new THREE.Vector3(), _gld = new THREE.Vector3();
const _g1 = new THREE.Vector3(), _g2 = new THREE.Vector3(), _g3 = new THREE.Vector3(), _g4 = new THREE.Vector3();
const _gq = new THREE.Quaternion();
// 射线-椭球求交（骨骼局部空间；头部用椭球，贴合模型，不再是偏大的方盒）
function rayEllipsoid(e, o, d) {
  const ox = (o.x - e.c.x) / e.r.x, oy = (o.y - e.c.y) / e.r.y, oz = (o.z - e.c.z) / e.r.z;
  const dx = d.x / e.r.x, dy = d.y / e.r.y, dz = d.z / e.r.z;
  const A = dx * dx + dy * dy + dz * dz, B = ox * dx + oy * dy + oz * dz, C = ox * ox + oy * oy + oz * oz - 1;
  const disc = B * B - A * C;
  if (disc < 0) return Infinity;
  const sq = Math.sqrt(disc);
  let t = (-B - sq) / A;
  if (t < 0) t = (-B + sq) / A;
  return t < 0 ? Infinity : t;
}
const hToV = (h) => 2 * Math.atan(Math.tan(h * 0.5 * DEG) * 0.75) / DEG;
const safeEsc = (s) => (typeof escHtml === 'function'
  ? escHtml(s)
  : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const disposeObj = (obj) => { if (obj && typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(obj); };
const _r3 = (x) => Math.round((x || 0) * 1000) / 1000;
const _r2 = (x) => Math.round((x || 0) * 100) / 100;
const _nv = (v) => [_r3(v.x), _r3(v.y), _r3(v.z)];
const _vn = (a, out = new THREE.Vector3()) => out.set(a[0], a[1], a[2]);
const _fxEnc = (x) => (x && x.isVector3 ? { V: _nv(x) } : x);

class Game {
  constructor(eng, opts) {
    this.eng = eng;
    this.opts = Object.assign({}, opts || {});
    // 统一词条格式（兼容数组 ['scout','hsonly','nadefest',...] 与对象 { scout:true, ... }）
    const rawMuts = this.opts.mutators;
    this.mut = {
      pistol: false, sniper: false, scout: false, hsonly: false,
      nadefest: false, vampire: false, bighead: false, randomgun: false,
    };
    if (Array.isArray(rawMuts)) {
      for (const k of rawMuts) if (Object.prototype.hasOwnProperty.call(this.mut, k)) this.mut[k] = true;
    } else if (rawMuts && typeof rawMuts === 'object') {
      for (const k of Object.keys(this.mut)) if (rawMuts[k]) this.mut[k] = true;
    }
    const wantsExtendedSl = !!(this.opts.extendedKits || this.opts.infiniteNades);
    const expectedKitVer = wantsExtendedSl
      ? ((typeof window !== 'undefined' && window.ModesV9 && Number.isSafeInteger(window.ModesV9.KIT_VERSION_V9)) ? window.ModesV9.KIT_VERSION_V9 : 2)
      : SameLoadout.version;
    if (this.opts.sameLoadout && this.opts.kitVersion != null && this.opts.kitVersion !== expectedKitVer) {
      throw new Error('同装对决套装版本不兼容，请更新客户端');
    }
    this.opts.sameLoadout = this.opts.sameLoadout === true && !this.opts.weeklyMode && !this.opts.testFire &&
      SameLoadout.allowed(this.opts.mode, this.mut);
    if (this.opts.infiniteNades) {
      const cap = (typeof window !== 'undefined' && window.ModesV9 && Number.isFinite(window.ModesV9.MAX_ACTIVE_NADES))
        ? window.ModesV9.MAX_ACTIVE_NADES
        : 12;
      this.opts.maxActiveNades = clamp(Number(this.opts.maxActiveNades) || cap, 1, cap);
    }
    if (this.mut.scout) this.opts.lowGrav = true;

    this.scene = eng.scene; this.world = eng.world; this.map = eng.map; this.nav = eng.nav; this.camera = eng.camera; this.vm = eng.vm;
    this.time = 0; this.tickCount = 0;
    this.actors = []; this.timers = []; this.grenades = []; this.fires = []; this.decoys = []; this.decoyBlips = [];
    this.pings = []; this.drops = []; this.ragdolls = [];
    this._v9Bolts = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.createBoltManager === 'function')
      ? WeaponsV9.createBoltManager()
      : ((typeof WeaponsV9 !== 'undefined' && WeaponsV9.bolts) || null);
    this._v9Flares = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.createFlareManager === 'function')
      ? WeaponsV9.createFlareManager()
      : ((typeof WeaponsV9 !== 'undefined' && WeaponsV9.flares) || null);
    this._flareMgr = this._v9Flares;
    this._v9Knives = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.createThrowingKnifeManager === 'function')
      ? WeaponsV9.createThrowingKnifeManager()
      : ((typeof WeaponsV9 !== 'undefined' && WeaponsV9.knives) || null);
    this._v9BoltMeshes = new Map();
    this._v9FlareMeshes = new Map();
    this._v9SupplyMeshes = new Map();
    this._v9KnifeMeshes = new Map();
    this._v9PropDisguiseMeshes = new Map();
    this._v9SupplyCrates = [];
    this._dropSeq = 0; this._dropVer = 0; this._dropRound = 0;
    this._dropFullVer = -1; this._dropFullSeq = 0; this._dropFullHasSeq = false;
    this._dropEventVer = -1; this._removedDrops = new Map();
    this._pickupConfirmSeq = 0;
    this._pickupDeduper = (typeof QolTactics !== 'undefined' && QolTactics.PickupToast) ? QolTactics.PickupToast.createDeduper(128) : null;
    this.lastPickupConfirm = null;
    this._botRadioTracker = (typeof QolTactics !== 'undefined' && QolTactics.BotRadio) ? QolTactics.BotRadio.createTracker() : null;
    this.frozen = false; this.noFire = false; this.infiniteAmmo = false;
    this.isTestFire = !!this.opts.testFire;
    this._testFireMeta = this.opts.testFire ? Object.assign({}, this.opts.testFire) : null;
    this.shake = 0; this.flashAmt = 0; this.flashHold = 0; this.dmgFlash = 0; this.heartT = 0;
    this.headBob = 0; this.camLand = 0; this.camLandV = 0; this.strafeRoll = 0; this.shotFov = 0; this.killPulse = 0;
    this.fps = 60; this.spectating = false; this.specFirstPerson = Settings.data.specFirstPerson !== false;
    this.spectatorOnly = !!this.opts.spec;
    this.specXray = true;
    this.specFreeCam = false;
    this._freeCamPos = null;
    this._freeCamYaw = 0;
    this._freeCamPitch = -0.25;
    this.timeoutsUsed = { CT: 0, T: 0 };
    this.timeoutLeft = 0;
    this.timeoutTeam = '';
    this._timeoutPending = '';
    this._mapVoteStarted = false;
    this.viewTarget = null; this._hiddenSpec = null; this.deathT = 0; this.deathHeader = null;
    this.over = false; this.overT = 0; this.postMatchRem = 0; this._archived = false; this._careerSaved = false;
    this.spotT = 0; this._bbT = 0; this._decoyRadarT = 0; this._radioOpenT = -9;
    this.crouchToggle = false; this.killer = null;
    this._rh = {};
    this.blackboard = { CT: this._newBlackboard(), T: this._newBlackboard() };
    // 绑定可破坏钢化玻璃/通风口碎裂特效与联机同步
    if (this.world) {
      if (typeof this.world.resetBreakables === 'function') this.world.resetBreakables();
      this.world.onBreakableShatter = (br, hitPt, hitN) => {
        const pt = hitPt ? new THREE.Vector3(hitPt.x || 0, hitPt.y || 0, hitPt.z || 0) : new THREE.Vector3(br.center.x, br.center.y, br.center.z);
        const nn = hitN ? new THREE.Vector3(hitN.x || 0, hitN.y || 0.2, hitN.z || 0) : new THREE.Vector3(0, 1, 0);
        if (typeof Effects !== 'undefined' && Effects.shatter) Effects.shatter(pt, br.kind, nn);
        const sName = br.kind === 'vent' ? 'imp_metal' : (br.kind === 'wood' ? 'imp_wood' : (Sound && Sound.has && Sound.has('glass_break') ? 'glass_break' : 'imp_ice'));
        this.playAt(sName, pt, { vol: 1.0, ref: 5, maxDist: 40, net: false });
        if (this.net && this.net.host) {
          this.emit({ t: 'brk', id: br.id, k: br.kind, st: br.maxStage || br.stage || 2, p: _nv(pt), n: _nv(nn) });
        }
        if (!this.client && typeof Contracts !== 'undefined' && Contracts.onBreakableShatter) {
          Contracts.onBreakableShatter({
            kind: br.kind,
            mapId: this.map && this.map.id,
            modeId: this.mode && this.mode.id,
            isTestFire: !!this.isTestFire,
            game: this,
          });
        }
      };
      // F02 渐进破坏阶段回调（裂纹玻璃 / 破损木门）
      this.world.onBreakableStage = (br, prevStage, nextStage, hitPt, hitN) => {
        if (!br || nextStage <= prevStage) return;
        const pt = hitPt ? new THREE.Vector3(hitPt.x || 0, hitPt.y || 0, hitPt.z || 0) : new THREE.Vector3(br.center.x, br.center.y, br.center.z);
        const nn = hitN ? new THREE.Vector3(hitN.x || 0, hitN.y || 0.2, hitN.z || 0) : new THREE.Vector3(0, 1, 0);
        if (nextStage < (br.maxStage || 2)) {
          const matKey = br.kind === 'wood' ? 'wood' : (br.kind === 'vent' ? 'metal' : 'glass');
          if (typeof Effects !== 'undefined' && Effects.impact) Effects.impact(pt, nn, matKey, null, true);
          const sName = br.kind === 'wood' ? 'imp_wood' : (br.kind === 'vent' ? 'imp_metal' : 'imp_ice');
          this.playAt(sName, pt, { vol: 0.82, ref: 4, maxDist: 32, net: false });
          if (this.net && this.net.host) {
            this.emit({ t: 'brk', id: br.id, k: br.kind, st: nextStage, p: _nv(pt), n: _nv(nn) });
          }
        }
      };
      // F03 动态门开关音效与房主同步
      this.world.onDoorToggle = (door, _actorPos, opts) => {
        if (!door || !door.center) return;
        const pt = new THREE.Vector3(door.center.x || 0, door.center.y || 1.1, door.center.z || 0);
        const sndName = door.isOpen
          ? (Sound && Sound.has && Sound.has('door_open') ? 'door_open' : 'imp_wood')
          : (Sound && Sound.has && Sound.has('door_close') ? 'door_close' : 'imp_wood');
        this.playAt(sndName, pt, { vol: 0.78, ref: 4.5, maxDist: 28, rev: 0.14, net: false });
        if (!(opts && opts.fromNet) && this.net && this.net.host) {
          const rd = this._currentRound();
          this.emit({ t: 'door', id: door.id, o: door.isOpen ? 1 : 0, d: door.openDir || 1, r: door.rev || 0, rd, round: rd });
        }
      };
      this.world.onCrumbleBreak = (tile) => {
        if (!tile || !tile.center) return;
        const pt = new THREE.Vector3(tile.center.x, tile.center.y, tile.center.z);
        if (typeof Effects !== 'undefined' && Effects.shatter) Effects.shatter(pt, 'glass', new THREE.Vector3(0, 1, 0));
        const sName = (typeof Sound !== 'undefined' && Sound.has && Sound.has('glass_shatter')) ? 'glass_shatter' : 'imp_ice';
        this.playAt(sName, pt, { vol: 0.72, ref: 4, maxDist: 32, net: false });
      };
    }
    if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.clearActiveLoadout === 'function') {
      CosmeticsV9.clearActiveLoadout();
    } else if (typeof Skins !== 'undefined' && typeof Skins.clearLoadoutOverride === 'function') {
      Skins.clearLoadoutOverride();
    }
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.reset) KillcamMVP.reset(this);
    // 联机：net = NetHost（房主，权威对局）或 NetClient（加入者，照快照显示）
    this.net = this.opts.net || null; this.client = !!(this.net && this.net.client);
    this.matchGen = (this.net && Number.isSafeInteger(this.net.matchGen) && this.net.matchGen > 0)
      ? this.net.matchGen
      : ((this.opts && Number.isSafeInteger(this.opts.matchGen) && this.opts.matchGen > 0) ? this.opts.matchGen : 1);
    Game._matchSeq = (Game._matchSeq || 0) + 1;
    this.matchId = this.client ? null : (Date.now().toString(36) + '_' + this.matchGen + '_' + Game._matchSeq);
    this.combatSeq = 0;
    this.matchSummary = null;
    this._publicMatchSummary = null;
    this._personalXpBase = null;
    this.lastRetakeOutcome = null;
    this._utilSyncRev = -1;
    const modeId = this.opts.mode || 'comp';
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.beginMatch === 'function') {
      window.RoundReplay.beginMatch({
        matchId: this.matchId || ('m_' + this.matchGen + '_' + Game._matchSeq),
        matchGen: this.matchGen,
        mapId: (this.map && this.map.id) || (this.opts && this.opts.map) || 'dust',
        modeId,
      });
    }
    if (typeof window !== 'undefined' && window.AchievementsV9) {
      const initTraining = !!(modeId === 'range' || modeId === 'parkour' || (this.opts && (this.opts.retakeTraining || this.opts.retakeEditor)));
      if (typeof window.AchievementsV9.beginMatch === 'function') {
        window.AchievementsV9.beginMatch({
          matchId: this.matchId || ('m_' + this.matchGen + '_' + Game._matchSeq),
          matchGen: this.matchGen,
          modeId,
          isTraining: initTraining,
        });
      } else if (typeof window.AchievementsV9.resetMatchUnlocks === 'function') {
        window.AchievementsV9.resetMatchUnlocks(this.matchId);
      }
    }
    if (typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.clearSession === 'function') {
      window.NadeTrainer.clearSession();
    }
    const V9_MODES = ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt'];
    if (this.client) {
      this.mode = new ModeMirror(this, modeId);
    } else if (modeId === 'parkour' && typeof Parkour !== 'undefined' && Parkour.createMode) {
      this.mode = Parkour.createMode(this);
    } else if (modeId === 'zombie' && typeof FunModes !== 'undefined' && FunModes.createZombieMode) {
      this.mode = FunModes.createZombieMode(this);
    } else if (modeId === 'knife_arena' && typeof FunModes !== 'undefined' && FunModes.createKnifeArenaMode) {
      this.mode = FunModes.createKnifeArenaMode(this);
    } else if (V9_MODES.includes(modeId)) {
      const m9 = (typeof ModesV9 !== 'undefined' && typeof ModesV9.createMode === 'function')
        ? ModesV9.createMode(this, modeId, this.opts)
        : null;
      if (m9) {
        this.mode = m9;
      } else {
        const fbId = (typeof ModesV9 !== 'undefined' && typeof ModesV9.getFallbackModeId === 'function' && ModesV9.getFallbackModeId(modeId)) || 'comp';
        const modes = { tdm: ModeTDM, ffa: ModeFFA, comp: ModeComp, wingman: ModeWingman, range: ModeRange, armsrace: ModeArmsRace, retake: ModeRetake };
        const M = modes[fbId] || ModeComp;
        this.mode = new M(this, fbId);
      }
    } else {
      const modes = { tdm: ModeTDM, ffa: ModeFFA, comp: ModeComp, wingman: ModeWingman, range: ModeRange, armsrace: ModeArmsRace, retake: ModeRetake };
      const M = modes[modeId] || ModeComp;
      this.mode = new M(this, modeId);
    }
    const allVsAi = !!this.opts.allVsAi;
    const coopTeam = this.opts.team === 'T' ? 'T' : 'CT';
    const playerTeam = allVsAi ? coopTeam : (this.opts.team || 'CT');
    this.player = this.createActor(playerTeam, false, this.opts.name || '你');
    this.vm.setTeam(this.player.team);
    if (this.net) this.net.attach(this);
    if (!this.client) {
      for (const h of this.opts.humans || []) {
        this.createActor(allVsAi ? coopTeam : h.team, false, h.name, h);
      }
    }
    if (!this.client) this.mode.setup();
    if (this._testFireMeta && !this.client) {
      const tf = this._testFireMeta;
      this.enterTestFire(tf.weaponId, tf.skinId, tf.wear, tf.charmId);
    }
    this.camera.layers.set(0);
  }

  // ---------------- 阵营 / 战术黑板 ----------------
  isEnemy(a, b) {
    if (!a || !b || a === b) return false;
    if (this.mode && this.mode.id === 'ffa') return true;
    return a.team !== b.team;
  }
  _newBlackboard() {
    return {
      spots: [],
      deaths: [],
      bombCarrierPos: null,
      bombCarrierT: -99,
      bombCarrierSite: null,
      bombCarrierIsHuman: false,
      radioCmds: [],
      ecoMode: null,
    };
  }
  resetBlackboard() {
    this.blackboard = { CT: this._newBlackboard(), T: this._newBlackboard() };
  }
  _inferSite(pos) {
    const sites = this.map && this.map.sites;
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
  _recordSpot(observerTeam, enemy) {
    const bb = this.blackboard && this.blackboard[observerTeam];
    if (!bb || !enemy || !enemy.pos) return;
    const site = this._inferSite(enemy.pos);
    const existing = bb.spots.find((s) => s.id === enemy.id);
    if (existing) {
      existing.pos.copy(enemy.pos);
      existing.site = site;
      existing.t = this.time;
      existing.actor = enemy;
    } else {
      bb.spots.push({ id: enemy.id, actor: enemy, pos: enemy.pos.clone(), site, t: this.time });
    }
  }
  updateBlackboard(dt) {
    this._bbT -= dt;
    if (this._bbT > 0) return;
    this._bbT = 0.15;
    const now = this.time;
    for (const tm of ['CT', 'T']) {
      const bb = this.blackboard[tm];
      if (!bb) continue;
      for (let i = bb.spots.length - 1; i >= 0; i--) {
        if (!bb.spots[i].actor || !bb.spots[i].actor.alive || now - bb.spots[i].t > 6.5) bb.spots.splice(i, 1);
      }
      for (let i = bb.deaths.length - 1; i >= 0; i--) {
        if (now - bb.deaths[i].t > 8.0) bb.deaths.splice(i, 1);
      }
      for (let i = bb.radioCmds.length - 1; i >= 0; i--) {
        if (now - bb.radioCmds[i].t > 6.0) bb.radioCmds.splice(i, 1);
      }
    }
    // 汇总机器人视野目击的敌人到各自队伍黑板
    if (!(this.mode && this.mode.id === 'ffa')) {
      for (const a of this.actors) {
        if (!a.alive || !a.brain || !a.brain.target || !a.brain.targetVisible) continue;
        if (this.isEnemy(a, a.brain.target)) this._recordSpot(a.team, a.brain.target);
      }
      // 更新 C4 携带者黑板信息
      const B = this.mode && this.mode.bomb;
      const carrier = (B && B.carrier && B.carrier.alive) ? B.carrier
        : this.actors.find((x) => x.alive && x.team === 'T' && x.inv && x.inv.c4);
      if (carrier) {
        const site = this._inferSite(carrier.pos);
        const bbT = this.blackboard.T;
        bbT.bombCarrierPos = bbT.bombCarrierPos ? bbT.bombCarrierPos.copy(carrier.pos) : carrier.pos.clone();
        bbT.bombCarrierT = now;
        bbT.bombCarrierSite = site;
        bbT.bombCarrierIsHuman = !carrier.isBot;
        if (now - (carrier.spottedT != null ? carrier.spottedT : -99) < 1.2) {
          const bbCT = this.blackboard.CT;
          bbCT.bombCarrierPos = bbCT.bombCarrierPos ? bbCT.bombCarrierPos.copy(carrier.pos) : carrier.pos.clone();
          bbCT.bombCarrierT = now;
          bbCT.bombCarrierSite = site;
        }
      } else {
        this.blackboard.T.bombCarrierPos = null;
        this.blackboard.T.bombCarrierIsHuman = false;
      }
    }
  }

  // ---------------- 角色 ----------------
  createActor(team, isBot, name, remote) {
    const a = new Actor(this, { name, team, isBot, isPlayer: !isBot && !remote, remote: !!remote, pid: remote && remote.pid, knife: remote && remote.knife, skins: remote && remote.skins });
    if (remote) {
      a.userId = typeof remote.userId === 'string' ? remote.userId : '';
      a.rankId = typeof remote.rankId === 'string' ? remote.rankId : '';
      a.verified = Boolean(remote.verified || remote.userId);
      if (remote.charms && typeof remote.charms === 'object') a.remoteCharms = Object.assign({}, remote.charms);
      if (remote.wear && typeof remote.wear === 'object') a.remoteWear = Object.assign({}, remote.wear);
      if (typeof remote.pickupEquipMode === 'string') {
        a.prefPickupMode = typeof QolTactics !== 'undefined' ? QolTactics.normPickupMode(remote.pickupEquipMode) : remote.pickupEquipMode;
      }
      if (typeof remote.dogtagStyle === 'string') a.dogtagStyle = remote.dogtagStyle;
      if (typeof remote.mvpMusicKit === 'string') a.mvpMusicKit = remote.mvpMusicKit;
    } else if (!isBot && !remote && typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated()) {
      a.userId = SandstormAccount.getUserId();
      a.rankId = SandstormAccount.getMyRankProgress().rank.id;
      a.verified = true;
      if (typeof window !== 'undefined' && window.AchievementsV9) {
        a.dogtagStyle = window.AchievementsV9.getEquippedDogtagStyle();
        a.mvpMusicKit = window.AchievementsV9.getEquippedMvpMusicKit();
      }
    } else {
      a.userId = '';
      a.rankId = '';
      a.verified = false;
      if (!isBot && !remote && typeof window !== 'undefined' && window.AchievementsV9) {
        a.dogtagStyle = window.AchievementsV9.getEquippedDogtagStyle();
        a.mvpMusicKit = window.AchievementsV9.getEquippedMvpMusicKit();
      }
    }
    a.model = new Models.Humanoid(team);
    if (!isBot && !remote) { a.model.layer = 1; a.model.root.traverse((o) => o.layers.set(1)); }
    a.model.root.visible = false;
    this.scene.add(a.model.root);
    if (isBot) a.brain = new BotBrain(a, this, this.opts.diff);
    this.actors.push(a);
    return a;
  }
  humans(team) { return this.actors.filter((a) => a.team === team && !a.isBot).length; }
  getStartMoney() {
    const raw = this.opts && this.opts.startMoney;
    const n = raw != null && raw !== '' ? Number(raw) : NaN;
    if (Number.isFinite(n) && n >= 0) return clamp(Math.round(n), 0, 16000);
    return 800;
  }
  getTeamSize(team, fallbackSize) {
    const o = this.opts || {};
    const fb = Number.isFinite(Number(fallbackSize)) ? Number(fallbackSize) : (Number.isFinite(Number(o.size)) ? Number(o.size) : 5);
    if (o.allVsAi) {
      const coopTeam = (this.player && (this.player.team === 'CT' || this.player.team === 'T'))
        ? this.player.team
        : (o.team === 'T' ? 'T' : 'CT');
      if (team === coopTeam) return this.humans(team);
      const rawEnemy = team === 'T' ? (o.tSize != null ? o.tSize : o.size) : (o.ctSize != null ? o.ctSize : o.size);
      const n = rawEnemy != null && rawEnemy !== '' ? Number(rawEnemy) : NaN;
      return Number.isFinite(n) ? clamp(Math.round(n), 1, 8) : clamp(Math.round(fb), 1, 8);
    }
    const raw = team === 'CT' ? o.ctSize : o.tSize;
    const n = raw != null && raw !== '' ? Number(raw) : NaN;
    if (Number.isFinite(n)) return clamp(Math.round(n), 1, 8);
    return clamp(Math.round(fb), 1, 8);
  }
  // 房主：对局中途有人加入 / 离开
  addRemote(h) {
    const team = (this.opts && this.opts.allVsAi)
      ? ((this.player && (this.player.team === 'CT' || this.player.team === 'T')) ? this.player.team : (this.opts.team === 'T' ? 'T' : 'CT'))
      : h.team;
    const a = this.createActor(team, false, h.name, h), md = this.mode;
    if (md.id === 'tdm' || md.id === 'ffa' || md.id === 'armsrace' || md.id === 'knife_arena') {
      if (md.id === 'armsrace') { a.arLevel = 0; a.arProgress = 0; a.overrideSkin = null; }
      md.loadout(a); md.spawn(a);
    } else if (md.id === 'parkour') {
      a.stripForNewGame();
      const sp = (md.checkpoints && md.checkpoints[0] && md.checkpoints[0].pos) ? md.checkpoints[0].pos : new THREE.Vector3(0, 0, 0);
      a.spawnAt(sp.clone(), 0);
    } else if (md.id === 'zombie') {
      a.stripForNewGame();
      if (md.phase === 'setup') {
        a.team = 'CT';
        if (md.giveHumanLoadout) md.giveHumanLoadout(a);
        const sp = (this.map && this.map.spawns && this.map.spawns.CT && this.map.spawns.CT[0]) || new THREE.Vector3();
        a.spawnAt(sp.clone(), Math.PI);
      } else if (md.phase === 'live' && md.infectActor) {
        const sp = (this.map && this.map.spawns && this.map.spawns.T && this.map.spawns.T[0]) || new THREE.Vector3();
        a.spawnAt(sp.clone(), 0);
        md.infectActor(a, null, false);
      } else {
        a.alive = false;
      }
    } else { a.money = this.getStartMoney(); a.stripForNewGame(); a.alive = false; }   // 爆破 / 搭档 / 回防：下一回合出生
    return a;
  }
  applyCosmeticLoadoutForActor(a) {
    if (!a || !a.isPlayer) return null;
    if (typeof CosmeticsV9 === 'undefined' || typeof CosmeticsV9.applyLoadoutForMatch !== 'function') return null;
    const modeId = (this.mode && this.mode.id) || (this.opts && this.opts.mode) || 'comp';
    const applied = CosmeticsV9.applyLoadoutForMatch(a.team || 'CT', modeId, {
      vm: this.vm || null,
      isUnlocked: (kind, id) => (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.isItemUnlocked === 'function')
        ? SandstormAccount.isItemUnlocked(kind, id)
        : true,
    });
    if (applied) {
      const gloveCfg = applied.gloves || applied.glove || null;
      if (gloveCfg && gloveCfg.id) a.gloveId = gloveCfg.id;
      if (gloveCfg && this.vm && typeof this.vm.setGloves === 'function') {
        this.vm.setGloves(gloveCfg.id, gloveCfg.wear, a.team || 'CT');
      }
      if (applied.dogtagStyle) a.dogtagStyle = applied.dogtagStyle;
      if (applied.mvpMusicKit) a.mvpMusicKit = applied.mvpMusicKit;
      // C06 (#16): 房主标脏名册广播；加入端通过 loadout_sync 同步本局临时阵营装配给房主（不改持久默认）
      if (this.net) {
        if (this.net.host) {
          this.net.rosterDirty = true;
        } else if (typeof this.net.syncLocalLoadout === 'function') {
          this.net.syncLocalLoadout(a);
        }
      }
    }
    return applied;
  }
  removeRemote(pid) {
    const a = this.actors.find((x) => x.remote && x.pid === pid);
    if (a) {
      if (this.mode && typeof this.mode.onDisconnect === 'function') this.mode.onDisconnect(a);
      this.removeActor(a);
    }
  }
  // 房主 8s 断线重连宽限期：冻结并保护该远端角色，不删战绩/金钱/武器
  setRemoteDisconnected(pid, disconnected) {
    const a = this.actors.find((x) => x.remote && x.pid === pid);
    if (!a) return false;
    a.disconnected = !!disconnected;
    if (a.disconnected) {
      a.cmd = newCmd();
      a.vel.set(0, 0, 0);
      a.planting = false; a.plantT = 0;
      a.defusing = false; a.defuseT = 0;
      a.spawnProtect = Math.max(a.spawnProtect || 0, 9.0);
      if (this.mode && typeof this.mode.onDisconnect === 'function') this.mode.onDisconnect(a);
      if (a.model && !a.model.ragdoll) a.model.root.visible = false;
    } else {
      a.spawnProtect = Math.min(a.spawnProtect || 0, 1.0);
      a._netInit = false;
      a._lastNetT = this.time;
      if (a.alive && a.model && !a.model.ragdoll) a.model.root.visible = true;
    }
    if (this.net && this.net.host && this.net.forceStateSync) this.net.forceStateSync();
    return true;
  }
  // 房主：加入者局内更换路过拾取偏好（Q01 独立偏好，重连保留）
  updateRemotePickupPref(pid, mode) {
    const a = this.actors.find((x) => x.remote && x.pid === pid);
    if (!a) return false;
    a.prefPickupMode = typeof QolTactics !== 'undefined' ? QolTactics.normPickupMode(mode) : (mode || 'always_equip');
    return true;
  }
  getActorPickupMode(a) {
    if (!a) return 'always_equip';
    if (a.isPlayer) {
      return typeof QolTactics !== 'undefined'
        ? QolTactics.getLocalPickupMode()
        : ((typeof Settings !== 'undefined' && Settings.data && Settings.data.pickupEquipMode) || 'always_equip');
    }
    if (a.remote && typeof a.prefPickupMode === 'string') {
      return typeof QolTactics !== 'undefined' ? QolTactics.normPickupMode(a.prefPickupMode) : a.prefPickupMode;
    }
    return 'always_equip';
  }
  // 房主：加入者局内更换默认近战刀同步
  updateRemoteKnife(pid, knifeId) {
    const a = this.actors.find((x) => x.remote && x.pid === pid);
    if (!a) return false;
    const kid = normKnife(knifeId);
    if (a.inv.knife && a.inv.knife.id === kid) return true;
    a.inv.knife = new WeaponInst(kid);
    if (a.slot === 'knife') {
      a.weapon = a.inv.knife;
      if (a.model) a.model.setWeapon(kid, a.skinOf ? a.skinOf(kid) : 'default', a.wearOf ? a.wearOf(kid) : 0);
    }
    if (this.net && this.net.host && this.net.forceStateSync) this.net.forceStateSync();
    return true;
  }
  removeActor(a) {
    if (a.alive && a.inv.c4 && this.mode.dropBomb) { a.inv.c4 = false; this.mode.dropBomb(a); }
    a.alive = false;
    if (a.model) { if (a.model.ragdoll) { a.model.ragdoll.dispose(); this.ragdolls = this.ragdolls.filter((r) => r !== a.model.ragdoll); } else this.scene.remove(a.model.root); }
    this.actors = this.actors.filter((x) => x !== a);
    for (const o of this.actors) if (o.brain && o.brain.target === a) o.brain.target = null;
    if (this.viewTarget === a) this.viewTarget = null;
    if (this._hiddenSpec === a) this.setSpecHidden(null);
    if (this.net && this.net.host) this.net.rosterDirty = true;
  }
  // 加入者：按房主名单建出的镜像角色（不跑 AI、不跑物理）
  createMirror(r) {
    const a = new Actor(this, { name: r.name, team: r.team, isBot: !!r.bot, isPlayer: false });
    a.userId = typeof r.userId === 'string' ? r.userId : '';
    a.rankId = typeof r.rankId === 'string' ? r.rankId : '';
    a.verified = !!r.verified;
    a.mirror = true;
    a.model = new Models.Humanoid(r.team);
    a.model.root.visible = false;
    this.scene.add(a.model.root);
    this.actors.push(a);
    return a;
  }

  // ---------------- 联机广播与中途加入世界快照 ----------------
  emit(ev) { if (this.net && this.net.host) this.net.emit(ev); }
  // F04 水面涉水涟漪 & 沙地脚下轻扬尘（纯表层视觉/水花反馈，绝不改变脚步探测半径与音量规则）
  _triggerSurfaceStepFx(name, pos, o) {
    if (!pos || typeof name !== 'string' || !name.startsWith('step_')) return;
    if (!this.world || typeof this.world.getSurfaceType !== 'function' || typeof Effects === 'undefined') return;
    const surf = this.world.getSurfaceType(pos.x, pos.y, pos.z);
    if (surf === 'water') {
      const actor = o && o.src != null ? this.actors.find((x) => x && x.id === o.src) : null;
      const spd = actor && actor.hspeed ? actor.hspeed() : 4.2;
      if (Effects.waterStep) Effects.waterStep(pos, spd);
      if (typeof Sound !== 'undefined' && Sound.has && Sound.has('water_wade')) {
        Sound.play('water_wade', { pos, vol: 0.24, ref: 2.5, roll: 1.4, rev: 0.06 });
      }
    } else if (surf === 'sand') {
      const actor = o && o.src != null ? this.actors.find((x) => x && x.id === o.src) : null;
      if (Effects.sandFootDust) Effects.sandFootDust(pos, actor ? actor.vel : null, 0.55);
    }
  }
  emitSnd(name, pos, o) {
    this._triggerSurfaceStepFx(name, pos, o);
    if (!(this.net && this.net.host)) return;
    const oo = Object.assign({}, o);
    const srcId = oo.srcId != null ? oo.srcId : oo.src;
    const isPropHint = !!oo.propHint;
    delete oo.src; delete oo.net; delete oo.srcId; delete oo.propHint;
    const ev = { t: 'snd', n: name, p: _nv(pos), o: oo, s: srcId };
    if (srcId != null) ev.srcId = srcId;
    if (isPropHint) ev.propHint = 1;
    this.net.emit(ev);
  }
  // 本机播放并同步给所有人的特效
  fx(name, ...args) { Effects[name](...args); if (this.net && this.net.host) this.emit({ t: 'fx', f: name, a: args.map(_fxEnc) }); }
  // 按每个玩家的视角各说各的：spec 为参数数组，或 (角色) => 参数数组 / null
  center(spec) {
    const f = typeof spec === 'function' ? spec : () => spec;
    const mine = f(this.player); if (mine) HUD.center(...mine);
    if (this.net && this.net.host) for (const a of this.actors) if (a.remote) { const r = f(a); if (r) this.net.tell(a, { t: 'ctr', a: r }); }
  }
  sound2d(spec) {
    const f = typeof spec === 'function' ? spec : () => spec;
    for (const a of this.actors) if (a.isPlayer || a.remote) { const r = f(a); if (r) a.sfx(r[0], r[1]); }
  }
  openBuyAll() {
    if (this.mode.sameLoadout) return;
    if ((typeof Settings === 'undefined' || !Settings.data || Settings.data.autoOpenBuy !== false) && !this.spectatorOnly) {
      HUD.openBuy(this);
    }
    if (this.net && this.net.host) for (const a of this.actors) if (a.remote) this.net.tell(a, { t: 'ob' });
  }
  // 中途加入 / 断线重连世界状态快照（掉落物、烟雾、火焰、标点、回合与包点）
  worldSnapshot(forTeam) {
    const drops = [];
    const dropIds = [];
    let maxDropId = Number.isSafeInteger(this._dropSeq) && this._dropSeq >= 0 ? this._dropSeq : 0;
    for (const d of this.drops) {
      if (d.c4 || d.inst) {
        const enc = this.encodeDrop(d);
        drops.push(enc);
        if (Number.isSafeInteger(enc.n) && enc.n >= 0) {
          dropIds.push(enc.n);
          if (enc.n > maxDropId) maxDropId = enc.n;
        }
      }
    }
    const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
    const smokes = (VU && typeof VU.exportSmokeSnapshots === 'function' && VU.getSmokes().length > 0)
      ? VU.exportSmokeSnapshots(this.time)
      : (() => {
        const rawSmokes = (typeof Effects !== 'undefined' && ((typeof Effects.getSmokes === 'function' && Effects.getSmokes()) || Effects.smokes)) || [];
        const list = [];
        for (const s of rawSmokes) {
          if (!s || !s.pos || s.t >= (s.life || 18)) continue;
          list.push({ p: _nv(s.pos), t: _r2(s.t || 0), life: _r2(s.life || 18) });
        }
        return list;
      })();
    const fires = (VU && typeof VU.exportFireSnapshots === 'function' && VU.getFires().length > 0)
      ? VU.exportFireSnapshots(this.time)
      : (() => {
        const list = [];
        for (const f of this.fires) {
          if (!f || !f.pos || f.t >= (f.life || 7.5)) continue;
          list.push({ p: _nv(f.pos), t: _r2(f.t || 0), life: _r2(f.life || 7.5), r: _r2(f.r || 3.3) });
        }
        return list;
      })();
    const pings = [];
    for (const p of this.pings) {
      if (!p || !p.pos || p.t >= (p.ttl || 5.5)) continue;
      // Q03: 队内地面枪械标点严格按目标阵营隔离，绝不发给敌方或未指定阵营的广播/敌方观战
      if (p.kind === 'weapon') {
        if (!forTeam || p.team !== forTeam) continue;
        pings.push({
          k: 'w',
          p: _nv(p.pos),
          tm: p.team === 'T' ? 1 : 0,
          l: p.label || '',
          dg: 0,
          by: p.by || '',
          byPid: p.byPid || 0,
          did: p.dropId,
          w: p.wid || '',
          wn: p.weaponName || '',
          ak: p.ammoKnown ? 1 : 0,
          ammoKnown: !!p.ammoKnown,
          am: p.ammoKnown ? p.mag : null,
          ammoMag: p.ammoKnown ? p.mag : null,
          ar: p.ammoKnown ? p.reserve : null,
          ammoRes: p.ammoKnown ? p.reserve : null,
          rs: p.ammoKnown ? p.reserve : null,
          t: _r2(p.t || 0),
          ttl: _r2(p.ttl || 10.0),
        });
      } else {
        pings.push({ p: _nv(p.pos), tm: p.team === 'T' ? 1 : 0, l: p.label || '', dg: p.danger ? 1 : 0, by: p.by || '', t: _r2(p.t || 0), ttl: _r2(p.ttl || 5.5) });
      }
    }
    const md = this.mode;
    const round = (md && Number.isSafeInteger(md.round) && md.round >= 0) ? md.round : 0;
    const dropVer = Number.isSafeInteger(this._dropVer) && this._dropVer >= 0 ? this._dropVer : 0;
    let modeSnap = null;
    if (md && typeof md.getSnapshot === 'function') {
      try {
        // M05 捉迷藏严格按观察者阵营/角色隔离快照，绝不向猎手或未知观战方泄露躲藏者精确坐标
        const viewerRole = md.id === 'prophunt'
          ? (forTeam === 'T' ? 'hider' : (forTeam === 'CT' ? 'hunter' : 'spectator'))
          : forTeam;
        modeSnap = md.getSnapshot(viewerRole);
      } catch (_) { modeSnap = null; }
    }
    const weaponsV9 = {
      bolts: (this._v9Bolts && typeof this._v9Bolts.exportSnapshot === 'function') ? this._v9Bolts.exportSnapshot(this.time) : null,
      flares: (this._v9Flares && typeof this._v9Flares.exportSnapshot === 'function') ? this._v9Flares.exportSnapshot(this.time) : null,
      knives: (this._v9Knives && typeof this._v9Knives.exportSnapshot === 'function') ? this._v9Knives.exportSnapshot(this.time) : null,
    };
    return {
      drops,
      dropIds,
      fullDrops: true,
      dropVer,
      dropSeq: maxDropId,
      smokes,
      fires,
      pings,
      broken: (this.world && typeof this.world.getBrokenBreakableIds === 'function') ? this.world.getBrokenBreakableIds() : [],
      breakableStages: (this.world && typeof this.world.getBreakableStates === 'function') ? this.world.getBreakableStates() : [],
      doors: (this.world && typeof this.world.exportDoorStates === 'function') ? this.world.exportDoorStates() : [],
      props: (this.world && typeof this.world.exportPropStates === 'function') ? this.world.exportPropStates() : [],
      weatherPreset: (this.opts && this.opts.weatherPreset) || 'default',
      modeSnap,
      weaponsV9,
      matchId: this.matchId, combatSeq: this.combatSeq,
      round,
      site: (md && md.bomb && md.bomb.site) || '',
    };
  }
  // 只读实时诊断快照（供 E07 问题反馈上报与排障面板读取真实局内状态，零副作用）
  getDebugState() {
    const md = this.mode || null;
    const p = this.player || null;
    const actors = Array.isArray(this.actors) ? this.actors : [];
    let botCount = 0;
    let aliveCT = 0;
    let aliveT = 0;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (!a) continue;
      if (a.isBot) botCount++;
      if (a.alive) {
        if (a.team === 'CT') aliveCT++;
        else if (a.team === 'T') aliveT++;
      }
    }
    const bomb = md && md.bomb ? md.bomb : null;
    let bombState = 'none';
    if (bomb) {
      if (bomb.exploded) bombState = 'exploded';
      else if (bomb.defused) bombState = 'defused';
      else if (bomb.planted) bombState = 'planted';
      else if (bomb.dropped) bombState = 'dropped';
      else if (bomb.carrier) bombState = 'carried';
    }
    const bombPos = (bomb && bomb.pos && Number.isFinite(bomb.pos.x) && Number.isFinite(bomb.pos.y) && Number.isFinite(bomb.pos.z))
      ? [_r2(bomb.pos.x), _r2(bomb.pos.y), _r2(bomb.pos.z)]
      : null;
    let timeLeft = null;
    if (md && typeof md.timeLeft === 'function') {
      const rawT = md.timeLeft();
      if (Number.isFinite(rawT)) timeLeft = _r2(rawT);
    }
    const isOnline = !!this.net;
    const role = this.spectatorOnly
      ? 'spectator'
      : (this.net ? (this.net.host ? 'host' : (this.net.isSpectator ? 'spectator' : 'guest')) : 'solo');

    const mutators = [];
    if (this.mut && typeof this.mut === 'object') {
      for (const k of Object.keys(this.mut)) {
        if (this.mut[k]) mutators.push(k);
      }
    } else if (this.opts && Array.isArray(this.opts.mutators)) {
      for (const m of this.opts.mutators) if (m) mutators.push(String(m));
    }

    const sl = md && md.sameLoadout && typeof md.sameLoadout === 'object' ? md.sameLoadout : null;
    const sameLoadoutActive = !!sl || !!(this.opts && this.opts.sameLoadout);
    const kitId = (sl && typeof sl.kitId === 'string' && sl.kitId) ? sl.kitId : null;
    const kitVersion = (sl && Number.isFinite(sl.kitVersion))
      ? sl.kitVersion
      : (this.opts && Number.isFinite(this.opts.kitVersion)
        ? this.opts.kitVersion
        : (sameLoadoutActive && typeof SameLoadout !== 'undefined' && Number.isFinite(SameLoadout.version) ? SameLoadout.version : null));

    let brokenCount = 0;
    if (this.world && typeof this.world.getBrokenBreakableIds === 'function') {
      const brokenIds = this.world.getBrokenBreakableIds();
      if (Array.isArray(brokenIds)) brokenCount = brokenIds.length;
    }

    const drops = Array.isArray(this.drops) ? this.drops : [];
    const ct = this.contextTarget || null;
    const contextTarget = ct ? {
      kind: ct.kind || null,
      dropId: ct.dropId != null ? ct.dropId : null,
      wid: ct.wid || null,
      label: ct.label || null,
    } : null;

    let playerState = null;
    if (p) {
      const inv = p.inv || {};
      const nades = inv.nades || {};
      const w = p.weapon || null;
      const nowT = Number.isFinite(this.time) ? this.time : 0;
      playerState = {
        id: p.id != null ? p.id : null,
        pid: p.pid != null ? p.pid : null,
        name: p.name || null,
        team: p.team || null,
        alive: !!p.alive,
        hp: Number.isFinite(p.hp) ? Math.round(p.hp) : null,
        armor: Number.isFinite(p.armor) ? Math.round(p.armor) : null,
        helmet: !!p.helmet,
        money: Number.isFinite(p.money) ? Math.round(p.money) : null,
        pos: (p.pos && Number.isFinite(p.pos.x) && Number.isFinite(p.pos.y) && Number.isFinite(p.pos.z))
          ? [_r2(p.pos.x), _r2(p.pos.y), _r2(p.pos.z)]
          : null,
        vel: (p.vel && Number.isFinite(p.vel.x) && Number.isFinite(p.vel.y) && Number.isFinite(p.vel.z))
          ? [_r2(p.vel.x), _r2(p.vel.y), _r2(p.vel.z)]
          : null,
        yaw: Number.isFinite(p.yaw) ? _r2(p.yaw) : null,
        pitch: Number.isFinite(p.pitch) ? _r2(p.pitch) : null,
        onGround: !!p.onGround,
        ducked: !!p.ducked,
        sliding: !!p.sliding,
        scoped: Number.isFinite(p.scoped) ? p.scoped : (p.scoped ? 1 : 0),
        slot: p.slot || null,
        weaponId: w ? (w.id || null) : null,
        mag: (w && Number.isFinite(w.mag)) ? w.mag : null,
        reserve: (w && Number.isFinite(w.reserve)) ? w.reserve : null,
        reloading: !!p.reloading,
        switching: !!(Number.isFinite(p.drawEnd) && p.drawEnd > nowT),
        planting: !!p.planting,
        defusing: !!p.defusing,
        inv: {
          primary: inv.primary ? inv.primary.id : null,
          secondary: inv.secondary ? inv.secondary.id : null,
          knife: inv.knife ? inv.knife.id : null,
          zeus: !!inv.zeus,
          c4: !!inv.c4,
          defuser: !!inv.defuser,
          nades: {
            he: Number(nades.he) || 0,
            flash: Number(nades.flash) || 0,
            smoke: Number(nades.smoke) || 0,
            molotov: Number(nades.molotov) || 0,
            decoy: Number(nades.decoy) || 0,
          },
        },
      };
    }

    return {
      match: {
        inMatch: true,
        mode: (md && md.id) || (this.opts && this.opts.mode) || null,
        map: (this.map && this.map.id) || (this.opts && this.opts.map) || null,
        round: (md && Number.isSafeInteger(md.round)) ? md.round : 0,
        phase: (md && md.phase) || null,
        scoreCT: (md && md.score && Number.isFinite(md.score.CT)) ? md.score.CT : 0,
        scoreT: (md && md.score && Number.isFinite(md.score.T)) ? md.score.T : 0,
        timeLeft,
        isOnline,
        role,
        over: !!this.over,
        frozen: !!this.frozen,
        sameLoadout: sameLoadoutActive,
        kitId,
        kitVersion,
        mutators,
        lowGrav: !!(this.opts && this.opts.lowGrav),
      },
      player: playerState,
      worldSync: {
        dropVer: Number.isSafeInteger(this._dropVer) ? this._dropVer : 0,
        dropSeq: Number.isSafeInteger(this._dropSeq) ? this._dropSeq : 0,
        dropFullVer: Number.isSafeInteger(this._dropFullVer) ? this._dropFullVer : -1,
        dropsCount: drops.length,
        breakablesBrokenCount: brokenCount,
        botCount,
        actorCount: actors.length,
        aliveCT,
        aliveT,
        bombState,
        bombSite: (bomb && bomb.site) || null,
        bombTimer: (bomb && bomb.planted && Number.isFinite(bomb.timer)) ? _r2(bomb.timer) : null,
        bombPos,
        contextTarget,
      },
    };
  }
  _ensureDropSyncState() {
    if (!Number.isSafeInteger(this._dropRound) || this._dropRound < 0) {
      this._dropRound = (this.mode && Number.isSafeInteger(this.mode.round) && this.mode.round >= 0) ? this.mode.round : 0;
    }
    if (!Number.isSafeInteger(this._dropFullVer)) this._dropFullVer = -1;
    if (!Number.isSafeInteger(this._dropFullSeq) || this._dropFullSeq < 0) this._dropFullSeq = 0;
    if (typeof this._dropFullHasSeq !== 'boolean') this._dropFullHasSeq = false;
    if (!Number.isSafeInteger(this._dropEventVer)) this._dropEventVer = -1;
    if (!(this._removedDrops instanceof Map)) this._removedDrops = new Map();
  }
  _clearDropContextTarget(dropId) {
    if (!this.contextTarget || this.contextTarget.kind !== 'gun') return;
    if (dropId != null && this.contextTarget.dropId !== dropId) return;
    this.contextTarget = null;
    if (typeof HUD !== 'undefined') {
      if (typeof HUD.setContextTarget === 'function') HUD.setContextTarget(null);
      else if (typeof HUD.setPrompt === 'function') HUD.setPrompt('');
    }
  }
  _recordRemovedDrop(nid, round, dropVer) {
    if (!Number.isSafeInteger(nid)) return;
    this._ensureDropSyncState();
    const prev = this._removedDrops.get(nid);
    const r = Number.isSafeInteger(round) && round >= 0 ? round : this._dropRound;
    const v = Number.isSafeInteger(dropVer) && dropVer >= 0 ? dropVer : (dropVer === Infinity ? Infinity : null);
    if (
      !prev ||
      r > prev.round ||
      (r === prev.round && (v === Infinity || (v != null && (prev.dropVer == null || v > prev.dropVer))))
    ) {
      this._removedDrops.set(nid, { round: r, dropVer: v });
    }
    if (this._removedDrops.size > 512) {
      const oldestKey = this._removedDrops.keys().next().value;
      if (oldestKey !== undefined) this._removedDrops.delete(oldestKey);
    }
  }
  _removeLocalDropEntry(d, idx, removedRound, removedVer) {
    if (!d) return false;
    if (d.mesh) {
      if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(d.mesh);
      disposeObj(d.mesh);
    }
    const dropIdx = (idx != null && this.drops[idx] === d) ? idx : this.drops.indexOf(d);
    if (dropIdx >= 0) this.drops.splice(dropIdx, 1);
    if (d.nid != null) {
      if (this.net?.drops?.has?.(d.nid)) this.net.drops.delete(d.nid);
      this._recordRemovedDrop(d.nid, removedRound, removedVer);
      this._clearDropContextTarget(d.nid);
      this._removeWeaponPingsForDrop(d.nid);
    }
    if (d.c4 && this.mode?.bomb && this.mode.bomb.drop === d) {
      this.mode.bomb.drop = null;
    }
    return true;
  }
  _purgeLocalDropsForRound(prevRound, maxDropVer = null) {
    this._ensureDropSyncState();
    const recordRound = Number.isSafeInteger(prevRound) && prevRound >= 0 ? prevRound : this._dropRound;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      if (!d) { this.drops.splice(i, 1); continue; }
      if (maxDropVer != null && Number.isSafeInteger(d.dropVer) && d.dropVer > maxDropVer) continue;
      this._removeLocalDropEntry(d, i, Number.isSafeInteger(d.round) ? d.round : recordRound, Infinity);
    }
    if (this.net?.drops) {
      for (const [nid, d] of Array.from(this.net.drops.entries())) {
        if (maxDropVer != null && d && Number.isSafeInteger(d.dropVer) && d.dropVer > maxDropVer) continue;
        if (d && d.mesh) {
          if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(d.mesh);
          disposeObj(d.mesh);
        }
        this.net.drops.delete(nid);
        this._recordRemovedDrop(nid, (d && Number.isSafeInteger(d.round)) ? d.round : recordRound, Infinity);
      }
    }
    if (maxDropVer == null) this._clearDropContextTarget(null);
  }
  beginDropRound(round) {
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0) return false;
    this._ensureDropSyncState();
    const curDropRound = this._dropRound;
    const modeRound = (this.mode && Number.isSafeInteger(this.mode.round) && this.mode.round >= 0) ? this.mode.round : 0;
    const minValidRound = Math.max(curDropRound, modeRound);
    if (round < minValidRound) return false;
    if (round > curDropRound) {
      this._purgeLocalDropsForRound(curDropRound);
      this._dropRound = round;
      this._dropFullVer = -1;
      this._dropFullHasSeq = false;
      this._dropFullSeq = 0;
      this._dropEventVer = -1;
    }
    if (this.mode && round > modeRound) this.mode.round = round;
    return true;
  }
  handleUndrop(ev) {
    if (!ev || typeof ev !== 'object' || !Number.isSafeInteger(ev.n)) return false;
    this._ensureDropSyncState();
    const evRound = Number.isSafeInteger(ev.round) && ev.round >= 0 ? ev.round : null;
    if (evRound != null) {
      if (!this.beginDropRound(evRound)) return false;
    }
    const evVer = Number.isSafeInteger(ev.dropVer) && ev.dropVer >= 0 ? ev.dropVer : null;
    if (evVer != null && evVer > this._dropEventVer) this._dropEventVer = evVer;
    const effectiveRound = evRound != null ? evRound : this._dropRound;
    this._recordRemovedDrop(ev.n, effectiveRound, evVer);
    const byMap = this.net?.drops?.get?.(ev.n) || null;
    const idx = this.drops.findIndex((x) => x && x.nid === ev.n);
    const d = (idx >= 0 ? this.drops[idx] : null) || byMap;
    if (d) {
      this._removeLocalDropEntry(d, idx >= 0 ? idx : null, effectiveRound, evVer);
      return true;
    }
    if (this.net?.drops?.has?.(ev.n)) this.net.drops.delete(ev.n);
    this._clearDropContextTarget(ev.n);
    this._removeWeaponPingsForDrop(ev.n);
    return false;
  }
  applyWorldSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return false;
    this._ensureDropSyncState();
    const rawRound = snap.round !== undefined ? snap.round : (snap.roundSeq !== undefined ? snap.roundSeq : snap.roundId);
    const hasRound = rawRound != null;
    if (hasRound && (!Number.isSafeInteger(rawRound) || rawRound < 0)) return false;
    if (hasRound && (rawRound < (this.mode?.round || 0) || rawRound < this._dropRound || this.world?.beginBreakableRound?.(rawRound) === false)) return false;
    if (snap.matchId && this.matchId && snap.matchId !== this.matchId) return false;
    if (snap.matchId && Number.isSafeInteger(snap.combatSeq)) {
      this.matchId = snap.matchId;
      this.combatFloor = Math.max(this.combatFloor || 0, snap.combatSeq);
      if (this.combatSeen) for (const id of this.combatSeen) if (id <= this.combatFloor) this.combatSeen.delete(id);
    }

    const rawVer = snap.dropVer !== undefined ? snap.dropVer : snap.worldVer;
    const hasValidVer = Number.isSafeInteger(rawVer) && rawVer >= 0;
    const hasValidDropIds = Array.isArray(snap.dropIds) && snap.dropIds.every((id) => Number.isSafeInteger(id) && id >= 0);
    const hasDropsArray = Array.isArray(snap.drops);
    const isDelta = snap.delta === true || snap.incremental === true || snap.fullDrops === false;
    const isFullDropSnap = snap.fullDrops === true && !isDelta && hasValidVer && (hasValidDropIds || (snap.dropIds === undefined && hasDropsArray));

    // Reject stale out-of-order full snapshots within the same round before mutating state
    const isAdvancingRound = hasRound && rawRound > this._dropRound;
    if (isFullDropSnap && !isAdvancingRound && rawVer < this._dropFullVer) return false;

    if (hasRound) {
      if (!this.beginDropRound(rawRound)) return false;
    }
    const snapRound = hasRound ? rawRound : this._dropRound;

    if (isFullDropSnap) {
      const hasDropSeq = Number.isSafeInteger(snap.dropSeq) && snap.dropSeq >= 0;
      const authIds = new Set();
      let maxAuthId = 0;
      if (hasValidDropIds) {
        for (const id of snap.dropIds) {
          authIds.add(id);
          if (id > maxAuthId) maxAuthId = id;
        }
      } else if (hasDropsArray) {
        for (const d of snap.drops) {
          if (d && Number.isSafeInteger(d.n) && d.n >= 0) {
            authIds.add(d.n);
            if (d.n > maxAuthId) maxAuthId = d.n;
          }
        }
      }
      const effectiveSeq = hasDropSeq ? Math.max(snap.dropSeq, maxAuthId) : null;
      const isDuplicateVer = rawVer === this._dropFullVer;

      if (!isDuplicateVer) {
        for (let i = this.drops.length - 1; i >= 0; i--) {
          const d = this.drops[i];
          if (!d) { this.drops.splice(i, 1); continue; }
          const hasNid = Number.isSafeInteger(d.nid);
          if (hasNid && authIds.has(d.nid)) continue;
          const newerBySeq = effectiveSeq != null && hasNid && d.nid > effectiveSeq;
          const newerByVer = Number.isSafeInteger(d.dropVer) && d.dropVer > rawVer;
          const uncertainNewer = effectiveSeq == null && !Number.isSafeInteger(d.dropVer) && rawVer < this._dropEventVer;
          if (newerBySeq || newerByVer || uncertainNewer) continue;
          this._removeLocalDropEntry(d, i, snapRound, rawVer);
        }
        if (this.net?.drops) {
          for (const [nid, d] of Array.from(this.net.drops.entries())) {
            if (authIds.has(nid)) continue;
            const newerBySeq = effectiveSeq != null && nid > effectiveSeq;
            const newerByVer = d && Number.isSafeInteger(d.dropVer) && d.dropVer > rawVer;
            const uncertainNewer = effectiveSeq == null && !(d && Number.isSafeInteger(d.dropVer)) && rawVer < this._dropEventVer;
            if (newerBySeq || newerByVer || uncertainNewer) continue;
            if (d && d.mesh) {
              if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(d.mesh);
              disposeObj(d.mesh);
            }
            this.net.drops.delete(nid);
            this._recordRemovedDrop(nid, snapRound, rawVer);
            this._clearDropContextTarget(nid);
          }
        }
        this._dropFullVer = rawVer;
        if (effectiveSeq != null) {
          this._dropFullSeq = Math.max(this._dropFullSeq, effectiveSeq);
          this._dropFullHasSeq = true;
        } else if (maxAuthId > this._dropFullSeq) {
          this._dropFullSeq = maxAuthId;
        }
        if (rawVer > this._dropEventVer) this._dropEventVer = rawVer;
      }

      if (hasDropsArray) {
        const meta = { round: snapRound, dropVer: rawVer };
        for (const d of snap.drops) {
          if (hasValidDropIds && d && Number.isSafeInteger(d.n) && !authIds.has(d.n)) continue;
          this.restoreDrop(d, true, meta);
        }
      }
    } else if (hasDropsArray) {
      const meta = { round: snapRound, ...(hasValidVer ? { dropVer: rawVer } : {}) };
      for (const d of snap.drops) this.restoreDrop(d, true, meta);
    }
    const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
    const roundOpt = hasRound ? { round: rawRound, rd: rawRound } : undefined;
    if (Array.isArray(snap.smokes) && typeof Effects !== 'undefined' && Effects.smoke) {
      if (VU && typeof VU.importSmokeSnapshots === 'function') {
        const addedSmokes = VU.importSmokeSnapshots(snap.smokes, this.world, this.time, roundOpt);
        const curSmokes = (typeof Effects.getSmokes === 'function' && Effects.getSmokes()) || Effects.smokes || [];
        for (const vol of addedSmokes) {
          const pos = new THREE.Vector3(vol.pos.x, vol.pos.y, vol.pos.z);
          if (curSmokes.some((x) => x && (vol.id ? x.id === vol.id : (x.pos && x.pos.distanceTo(pos) < 0.7)))) continue;
          const elapsed = Math.max(0, this.time - vol.createdAt);
          if (elapsed >= vol.life) continue;
          const sm = Effects.smoke(pos, { id: vol.id, uid: vol.id, vol, createdAt: vol.createdAt, life: vol.life, maxR: vol.maxR, elapsed });
          if (sm) { sm.life = vol.life; sm.t = elapsed; }
        }
      } else {
        const curSmokes = (typeof Effects.getSmokes === 'function' && Effects.getSmokes()) || Effects.smokes || [];
        for (const s of snap.smokes) {
          if (!s || !Array.isArray(s.p)) continue;
          const pos = _vn(s.p, new THREE.Vector3());
          if (curSmokes.some((x) => x && x.pos && x.pos.distanceTo(pos) < 0.7)) continue;
          const fullLife = Math.max(1, Number(s.life) || 18);
          const elapsed = Math.max(0, Number.isFinite(Number(s.age)) ? Number(s.age) : (Number(s.t) || 0));
          if (elapsed >= fullLife) continue;
          const sm = Effects.smoke(pos, { id: s.id, life: fullLife, maxR: Number(s.maxR) || 3.6, elapsed, createdAt: this.time - elapsed });
          if (sm) { sm.life = fullLife; sm.t = elapsed; }
        }
      }
    }
    if (Array.isArray(snap.fires)) {
      const entries = (VU && typeof VU.importFireSnapshotsWithPatches === 'function')
        ? VU.importFireSnapshotsWithPatches(snap.fires, this.world, this.time, roundOpt)
        : snap.fires.map((f) => ({ snap: f, patch: null, created: false }));
      for (const entry of entries) {
        const f = entry && entry.snap;
        const patch = (entry && entry.patch) || null;
        if (!f || !Array.isArray(f.p)) continue;
        const pos = _vn(f.p, new THREE.Vector3());
        const resolvedId = (patch && patch.id) || f.id || null;
        if (this.fires.some((x) => x && (
          (resolvedId && (x.id === resolvedId || (x.patch && x.patch.id === resolvedId))) ||
          (!resolvedId && x.pos && x.pos.distanceTo(pos) < 0.7)
        ))) continue;
        const life = patch ? Math.max(0.5, Number(patch.life) || Number(f.life) || 7.5) : Math.max(0.5, Number(f.life) || 7.5);
        const elapsed = patch
          ? Math.max(0, this.time - patch.createdAt)
          : Math.max(0, Number.isFinite(Number(f.age)) ? Number(f.age) : (Number(f.t) || 0));
        if (elapsed >= life) continue;
        const rad = Number(f.r) || (patch && Number(patch.maxR)) || 3.3;
        const fireId = resolvedId || ('fire_snap_' + this.fires.length);
        // F07 (#09) 统一约定：life = fullLife, t = elapsed，直接复用同一 patch 杜绝无 ID 快照生成双火
        const fx = (typeof Effects !== 'undefined' && Effects.fire)
          ? Effects.fire(pos, life, rad, {
            id: fireId,
            patch,
            cells: f.cells,
            elapsed,
            createdAt: patch ? patch.createdAt : (this.time - elapsed),
            world: this.world,
            ...(roundOpt || {}),
          })
          : null;
        const finalPatch = patch || (fx && fx.patch) || null;
        const finalId = (finalPatch && finalPatch.id) || fireId;
        this.fires.push({
          id: finalId,
          utilId: f.utilId || finalId,
          pos, owner: null, t: elapsed, life, r: rad, fx, patch: finalPatch, tickT: 0, crackleT: 0.4,
        });
      }
    }
    if (Array.isArray(snap.pings)) {
      const myTeam = this.player ? this.player.team : null;
      const specTeam = this.viewTarget ? this.viewTarget.team : null;
      for (const p of snap.pings) {
        if (!p || !Array.isArray(p.p)) continue;
        const pos = _vn(p.p, new THREE.Vector3());
        const team = p.tm ? 'T' : 'CT';
        if (p.k === 'w') {
          if (typeof QolTactics !== 'undefined' && !QolTactics.canViewerSeeWeaponPing({ kind: 'weapon', team }, myTeam, !!this.spectatorOnly, specTeam)) continue;
          if (this.pings.some((x) => x.kind === 'weapon' && x.dropId != null && x.dropId === p.did && x.team === team)) continue;
          const ammoKnown = p.ammoKnown != null ? !!p.ammoKnown : !!p.ak;
          const rawMag = p.ammoMag !== undefined ? p.ammoMag : (p.am !== undefined ? p.am : p.mg);
          const rawRes = p.ammoRes !== undefined ? p.ammoRes : (p.ar !== undefined ? p.ar : p.rs);
          const wp = typeof QolTactics !== 'undefined'
            ? QolTactics.buildWeaponPingData({
              dropId: p.did, wid: p.w, weaponName: p.wn, ammoKnown,
              mag: ammoKnown ? rawMag : null, reserve: ammoKnown ? rawRes : null,
              pos, team, label: p.l || '', by: p.by || '', byPid: p.byPid || 0,
              t: Number(p.t) || 0, ttl: Number(p.ttl) || 10.0,
            })
            : { kind: 'weapon', dropId: p.did, wid: p.w, pos, team, label: p.l || '', danger: false, by: p.by || '', t: Number(p.t) || 0, ttl: Number(p.ttl) || 10.0 };
          this.pings.push(wp);
          continue;
        }
        if (this.pings.some((x) => x.kind !== 'weapon' && x.team === team && x.pos && x.pos.distanceTo(pos) < 0.5)) continue;
        this.pings.push({ pos, team, label: p.l || '', danger: !!p.dg, by: p.by || '', t: Number(p.t) || 0, ttl: Number(p.ttl) || 5.5 });
      }
    }
    if (this.mode) {
      if (hasRound) this.mode.round = rawRound;
      if (snap.site && this.mode.bomb) this.mode.bomb.site = snap.site;
    }
    if (Array.isArray(snap.breakableStages) && snap.breakableStages.length && this.world?.mergeBreakableStages) {
      this.world.mergeBreakableStages(snap.breakableStages, hasRound ? rawRound : snap.round, false);
      if (Array.isArray(snap.broken) && snap.broken.length) {
        const stagedIds = new Set(snap.breakableStages.map((x) => x && x.id).filter(Boolean));
        const extraBroken = snap.broken.filter((id) => typeof id === 'string' && !stagedIds.has(id));
        if (extraBroken.length) this.world?.mergeBrokenBreakables?.(extraBroken, hasRound ? rawRound : snap.round);
      }
    } else if (Array.isArray(snap.broken)) {
      this.world?.mergeBrokenBreakables?.(snap.broken, hasRound ? rawRound : snap.round);
    }
    if (Array.isArray(snap.doors) && this.world) {
      const dOpts = hasRound ? { immediate: true, instant: true, round: rawRound, rd: rawRound } : { immediate: true, instant: true };
      if (typeof this.world.applyDoorStates === 'function') this.world.applyDoorStates(snap.doors, dOpts);
      else if (typeof this.world.syncDoorStates === 'function') this.world.syncDoorStates(snap.doors, dOpts);
    }
    if (Array.isArray(snap.props) && this.world) {
      const pOpts = hasRound ? { round: rawRound, rd: rawRound } : undefined;
      if (typeof this.world.applyPropStates === 'function') this.world.applyPropStates(snap.props, pOpts);
      else if (typeof this.world.syncCoverPropStates === 'function') this.world.syncCoverPropStates(snap.props, pOpts);
    }
    if (typeof snap.weatherPreset === 'string' && this.opts) {
      this.opts.weatherPreset = snap.weatherPreset;
      if (typeof window !== 'undefined' && window.WeatherPresets && typeof window.WeatherPresets.apply === 'function' && this.eng) {
        window.WeatherPresets.apply(this.eng, snap.weatherPreset, {
          mode: this.opts.mode,
          isRankedStandard: this.opts.isRankedStandard,
          online: !!this.net,
        });
      }
    }
    if (snap.modeSnap && this.mode) {
      if (typeof this.mode.applySnapshot === 'function') this.mode.applySnapshot(snap.modeSnap);
      else this.mode._v9Snap = snap.modeSnap;
    }
    if (snap.weaponsV9 && typeof snap.weaponsV9 === 'object') {
      const snapOpts = { now: this.time };
      if (snap.weaponsV9.bolts && this._v9Bolts && typeof this._v9Bolts.importSnapshot === 'function') {
        this._v9Bolts.importSnapshot(snap.weaponsV9.bolts, snapOpts);
      }
      if (snap.weaponsV9.flares && this._v9Flares && typeof this._v9Flares.importSnapshot === 'function') {
        this._v9Flares.importSnapshot(snap.weaponsV9.flares, snapOpts);
        if (typeof this._v9Flares.getSupplyDrops === 'function' && Array.isArray(this._v9SupplyCrates)) {
          const drops = this._v9Flares.getSupplyDrops() || [];
          this._v9SupplyCrates.length = 0;
          for (const d of drops) {
            if (!d || d.claimed || d.claimedBy != null || d.recovered) continue;
            const p = d.pos ? new THREE.Vector3(d.pos.x || 0, d.pos.y || 0, d.pos.z || 0) : null;
            if (p) this._v9SupplyCrates.push({ id: d.id || d.crateId, crateId: d.crateId || d.id, pos: p, team: d.team || 'CT', ownerId: d.ownerId || 0, claimed: false });
          }
        }
      }
      if (snap.weaponsV9.knives && this._v9Knives && typeof this._v9Knives.importSnapshot === 'function') {
        this._v9Knives.importSnapshot(snap.weaponsV9.knives, snapOpts);
      }
      if (typeof this._syncV9Visuals === 'function') this._syncV9Visuals(0);
    }
    return true;
  }

  resetModel(a, force) {
    const h = a.model;
    if (force || h.ragdoll || h.hips.parent !== h.root) {
      // 尸体（布娃娃）留在场景里，由数量上限回收；角色换新模型
      if (h.ragdoll) { if (force) { h.ragdoll.dispose(); this.ragdolls = this.ragdolls.filter((r) => r !== h.ragdoll); } }
      else this.scene.remove(h.root);
      const nh = new Models.Humanoid(a.team);
      if (h.layer) { nh.layer = h.layer; nh.root.traverse((o) => o.layers.set(h.layer)); }
      a.model = nh; this.scene.add(nh.root);
      if (a.weapon) nh.setWeapon(a.weapon.id, a.skinOf ? a.skinOf(a.weapon.id) : 'default', a.wearOf ? a.wearOf(a.weapon.id) : 0);
    }
    a.model.root.visible = !a.disconnected;
    a.model.gunMount.visible = true;
    a._hbSyncTick = -1;
  }
  // M04 (#19): 感染复活/阶段重置时彻底清理角色布娃娃，恢复正常站立模型与命中盒
  clearActorRagdoll(a) {
    if (!a) return false;
    const h = a.model;
    let hadRagdoll = false;
    if (h && h.ragdoll) {
      hadRagdoll = true;
      const r = h.ragdoll;
      h.ragdoll = null;
      try { if (typeof r.dispose === 'function') r.dispose(); } catch (_) { /* ignore */ }
      if (Array.isArray(this.ragdolls)) this.ragdolls = this.ragdolls.filter((x) => x !== r);
    }
    if (h && (hadRagdoll || (h.hips && h.root && h.hips.parent !== h.root))) {
      this.resetModel(a, true);
    } else if (h && h.root) {
      h.root.visible = !a.disconnected;
      if (h.gunMount) h.gunMount.visible = true;
      a._hbSyncTick = -1;
    }
    if (a.alive && a.model && !a.model.ragdoll) {
      this.syncHitbox(a, true);
    }
    return hadRagdoll;
  }
  botName(team, i) { const l = BOT_NAMES[team]; return 'BOT ' + l[i % l.length]; }

  later(dt, fn) { this.timers.push({ t: this.time + dt, fn }); }

  // 128Hz 精确命中盒惰性同步（供 rayActors / aimPoint / syncModels / NetHost.rewind 共用）
  syncHitbox(a, force) {
    if (!a || !a.alive || !a.model || a.model.ragdoll) return;
    const h = a.model, r = h.root;
    const c = Math.max(a.duckAmt || 0, a.slideAmt || 0);
    const pt = a.pitch || 0;
    if (!force && a._hbSyncTick === this.tickCount &&
      r.position.x === a.pos.x && r.position.y === a.pos.y && r.position.z === a.pos.z &&
      r.rotation.y === a.yaw && Math.abs((h._hbCrouch || 0) - c) < 1e-4 && Math.abs((h._hbPitch || 0) - pt) < 1e-4) {
      return;
    }
    r.position.copy(a.pos);
    r.rotation.y = a.yaw;
    if (h.hips) {
      h.crouch = c;
      h._hbCrouch = c;
      h._hbPitch = pt;
      const slideDrop = (a.slideAmt || 0) * 0.18;
      h.hips.position.y = lerp(0.95, 0.62, c) - slideDrop;
      if (h.spine) h.spine.rotation.x = pt * 0.65 + c * 0.12;
      if (h.neck) h.neck.rotation.x = pt * 0.3 - c * 0.1;
    }
    r.updateMatrixWorld(true);
    a._hbSyncTick = this.tickCount;
  }

  aimPoint(a, part, out = new THREE.Vector3()) {
    const h = a.model;
    if (h && !h.ragdoll && !a.disconnected && h.root.visible) {
      this.syncHitbox(a);
      if (part === 'head') return out.set(0, 0.1, -0.01).applyMatrix4(h.head.matrixWorld);
      return out.set(0, part === 'body' ? 0.2 : 0.3, 0).applyMatrix4(h.spine.matrixWorld);
    }
    return out.set(a.pos.x, a.pos.y + (part === 'head' ? a.eyeHeight() + 0.05 : a.eyeHeight() * 0.72), a.pos.z);
  }
  visible(a, b) { return this.world.clear(a.x, a.y, a.z, b.x, b.y, b.z) && !Effects.smokeBlocks(a, b, this.time); }
  teammateInLine(a, eye, p) {
    if (this.mode && this.mode.id === 'ffa') return false;
    const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z, L = Math.hypot(dx, dy, dz);
    if (L < 1e-4) return false;
    for (const o of this.actors) {
      if (o === a || !o.alive || o.disconnected || o.team !== a.team) continue;
      const t = slab(o.pos.x - 0.35, o.pos.y, o.pos.z - 0.35, o.pos.x + 0.35, o.pos.y + o.hullH(), o.pos.z + 0.35, eye.x, eye.y, eye.z, dx / L, dy / L, dz / L);
      if (t !== Infinity && t < L) return true;
    }
    return false;
  }
  noise(src, pos, radius) {
    const isFFA = this.mode && this.mode.id === 'ffa';
    for (const a of this.actors) {
      if (!a.brain || !a.alive || a === src) continue;
      if (!isFFA && src && a.team === src.team) continue;
      const d = a.pos.distanceTo(pos);
      if (d < radius * a.brain.d.hear) a.brain.hear(pos);
    }
  }
  randomGoal(a) {
    const pts = Object.values(this.map.points);
    if (Math.random() < 0.5) {
      const en = this.actors.filter((o) => o.alive && !o.disconnected && this.isEnemy(a, o));
      if (en.length) { const e = pick(en); return e.pos.clone().add(_g1.set(rand(-6, 6), 0, rand(-6, 6))); }
    }
    return pick(pts).clone();
  }

  // ---------------- 声音 ----------------
  _canLocalHearPropHuntSound(pos, o) {
    if (!(this.mode && this.mode.id === 'prophunt')) return true;
    const md = this.mode;
    if (md.phase === 'post' || md.phase === 'over') return true;
    const srcId = o && (o.srcId != null ? o.srcId : o.src);
    const srcActor = srcId != null && Array.isArray(this.actors)
      ? this.actors.find((x) => x && x.id === srcId) || null
      : null;
    const isPropHint = !!(o && o.propHint);
    const isHiderSrc = isPropHint || !!(srcActor && (srcActor.isProp || srcActor.team === 'T'));
    if (!isHiderSrc) return true;
    if (srcActor && !srcActor.alive) return true;
    if (this.spectatorOnly || (this.net && this.net.isSpectator)) return false;
    const viewer = this.player;
    if (!viewer || viewer.isSpectator || viewer.role === 'spec' || viewer.role === 'spectator') return false;
    if (viewer === srcActor || viewer.isProp || viewer.team === 'T') return true;
    if (md.phase === 'hide') return false;
    const vPos = viewer.pos || (this.camera && this.camera.position);
    if (!vPos || !pos) return false;
    const maxDist = (o && Number.isFinite(Number(o.maxDist)) && Number(o.maxDist) > 0) ? Number(o.maxDist) : 34;
    const dist = Math.hypot(vPos.x - pos.x, vPos.y - pos.y, vPos.z - pos.z);
    if (dist > maxDist) return false;
    if (srcActor && typeof md.isHiderVisibleTo === 'function') {
      return !!md.isHiderVisibleTo(viewer, srcActor, this.world);
    }
    if (!this.world || typeof this.world.clear !== 'function') return false;
    const eye = typeof viewer.eyePos === 'function'
      ? viewer.eyePos()
      : { x: vPos.x, y: vPos.y + 1.55, z: vPos.z };
    return Boolean(
      this.world.clear(eye.x, eye.y, eye.z, pos.x, pos.y + 0.5, pos.z) ||
      this.world.clear(eye.x, eye.y, eye.z, pos.x, pos.y + 0.85, pos.z)
    );
  }
  playAt(name, pos, o = {}) {
    // 房主默认把定位音同步给所有人（捉迷藏由房主分发层按观察者权限裁剪）；加入者自己会模拟出来的（枪声/弹着/手雷）标 net:false
    if (o.net !== false) this.emitSnd(name, pos, o);
    else if (typeof this._triggerSurfaceStepFx === 'function') this._triggerSurfaceStepFx(name, pos, o);
    if (typeof this._canLocalHearPropHuntSound === 'function' && !this._canLocalHearPropHuntSound(pos, o)) return;
    const cam = this.camera.position;
    const d = cam.distanceTo(pos);
    if (o.maxDist && d > o.maxDist) return;
    let vol = o.vol == null ? 1 : o.vol;
    let lp = 20000 * Math.exp(-d / 38);
    if (d > 2.5 && !this.world.clear(cam.x, cam.y, cam.z, pos.x, pos.y + 0.3, pos.z)) { lp = Math.min(lp, 1100); vol *= 0.6; }
    Sound.play(name, {
      pos, vol,
      ref: o.ref || 3, roll: o.roll || 1,
      lp: Math.max(lp, 650),
      delay: (o.delay || 0) + d / 343,
      dist: d, rev: o.rev,
      rate: o.rate, noPitch: o.noPitch, bus: o.bus,
    });
  }

  // ---------------- 射击 / 电击枪 / 刀 ----------------
  rayActors(ox, oy, oz, d, maxT, exclude) {
    let best = null, bt = maxT;
    const isPH = !!(this.mode && this.mode.id === 'prophunt');
    for (const a of this.actors) {
      if (!a.alive || a.disconnected || exclude.has(a)) continue;
      // M05 (#20): 伪装躲藏者按伪装实体的旋转包围盒/圆柱体做射线命中，禁止走人体骨骼胶囊
      if (isPH && (a.propId || a.propDisguiseId || a.propBox)) {
        const propHit = (this.mode && typeof this.mode.raycastPropHit === 'function')
          ? this.mode.raycastPropHit(a, { x: ox, y: oy, z: oz }, d, bt)
          : ((typeof ModesV9 !== 'undefined' && typeof ModesV9.raycastPropHit === 'function')
            ? ModesV9.raycastPropHit(a, { x: ox, y: oy, z: oz }, d, bt)
            : null);
        if (propHit && propHit.hit && propHit.t >= 0 && propHit.t < bt) {
          bt = propHit.t;
          best = { actor: a, t: propHit.t, group: propHit.group || 'chest', propId: propHit.propId || a.propId || a.propDisguiseId };
        }
        continue;
      }
      const p = a.pos;
      const t0 = slab(p.x - 0.7, p.y - 0.2, p.z - 0.7, p.x + 0.7, p.y + 2.1, p.z + 0.7, ox, oy, oz, d.x, d.y, d.z);
      if (t0 === Infinity || t0 > bt) continue;
      this.syncHitbox(a);
      for (const hb of a.model.hitboxes) {
        _ginv.copy(hb.bone.matrixWorld).invert();
        _glo.set(ox, oy, oz).applyMatrix4(_ginv);
        _gld.set(ox + d.x, oy + d.y, oz + d.z).applyMatrix4(_ginv).sub(_glo);
        const t = hb.ell ? rayEllipsoid(hb.ell, _glo, _gld) : slab(hb.min.x, hb.min.y, hb.min.z, hb.max.x, hb.max.y, hb.max.z, _glo.x, _glo.y, _glo.z, _gld.x, _gld.y, _gld.z);
        if (t !== Infinity && t >= 0 && t < bt) { bt = t; best = { actor: a, t, group: hb.group }; }
      }
    }
    return best;
  }
  fireBullet(sh, o, d, def, opts) {
    const visualOnly = !!(opts && opts.visualOnly);
    const pelletIdx = (opts && opts.pelletIdx) || 0;
    const pelletAudioOk = pelletIdx < 2;
    // M02 (#18): 发射时刻强制复核仅盲狙规则，即使同 tick 左右键并发也不得产出开镜状态或非盲狙击杀标签
    const scopeBlocked = !!(sh && this.mode && typeof this.mode.canScope === 'function' && !this.mode.canScope(sh));
    if (scopeBlocked && sh && sh.scoped) sh.scoped = 0;
    const rawWasScoped = opts && opts.wasScoped != null ? opts.wasScoped : (sh ? sh.scoped : 0);
    const wasScoped = scopeBlocked ? 0 : rawWasScoped;
    let dmg = def.damage, traveled = 0, pens = 0, wall = false;
    let ox = o.x, oy = o.y, oz = o.z;
    const maxRange = 220, exclude = new Set([sh]);
    let tracerEnd = null, hitSomeone = false, hitHead = false;
    const shAir = !!(sh && !sh.onGround);
    const shBlind = !!(sh && (sh.isPlayer ? this.flashAmt > 0.45 : (sh.blind || 0) > 0.6));
    const shNoscope = !!(def.type === 'sniper' && (!wasScoped || scopeBlocked || (opts && opts.noscope)));

    // R04 (#29): 在进入伤害/击杀结算之前登记本发开火，保证 3 发 3 中 3 杀在第三杀判奖时即已计入 3/3
    const trackShot = !!(pelletIdx === 0 && sh && !this.client && !visualOnly);
    const shotEventId = trackShot
      ? ++this.combatSeq
      : ((sh && sh._activeShotEventId) || 0);
    const stableShotId = (opts && opts.shotId)
      ? String(opts.shotId)
      : (trackShot
        ? this.nextShotEventId(sh.id)
        : ((sh && sh._activeShotSid) || null));
    if (trackShot) {
      sh._activeShotEventId = shotEventId;
      sh._activeShotSid = stableShotId;
      if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.onShot === 'function') {
        window.AchievementsV9.onShot(sh.id, {
          hit: false,
          hs: false,
          eventId: shotEventId,
          matchId: this.matchId || '',
          round: (this.mode && this.mode.round) || 0,
        });
      }
    }
    let recordedShotHit = false;

    // v5.2 I Wanna Save Blaster：射击激活 SAVE 水晶 / 触发假存档陷阱 / 探测隐形砖
    if (!visualOnly && sh && sh.isPlayer && this.map && this.map.isIwanna &&
      this.mode && this.mode.id === 'parkour' && this.world && typeof this.world.hitSaveOrInvisible === 'function') {
      const iwHit = this.world.hitSaveOrInvisible(o.x, o.y, o.z, d.x, d.y, d.z, 36);
      if (iwHit && typeof this.mode.onSaveBlasterHit === 'function') {
        this.mode.onSaveBlasterHit(iwHit);
      }
    }

    for (let iter = 0; iter < 6; iter++) {
      const remaining = maxRange - traveled;
      if (remaining <= 0) break;
      const wh = this.world.raycast(ox, oy, oz, d.x, d.y, d.z, remaining, this._rh);
      const segEnd = wh ? wh.t : remaining;
      const whT = segEnd, whBox = wh ? wh.box : null, nx = wh ? wh.nx : 0, ny = wh ? wh.ny : 0, nz = wh ? wh.nz : 0;
      const ah = this.rayActors(ox, oy, oz, d, segEnd, exclude);
      if (ah) {
        const dist = traveled + ah.t;
        // 支持武器独立爆头倍率 def.hsMult 与巴雷特腿部倍率 def.legMult
        const grpMult = (ah.group === 'head' && def.hsMult)
          ? def.hsMult
          : (ah.group === 'leg' && def.legMult ? def.legMult : (GROUP_MULT[ah.group] || 1));
        const v = ah.actor;
        let damage = dmg * Math.pow(def.rangeMod || 1, (dist / U) / 500) * grpMult;
        if (sh && sh.zombieDmgBuff && sh.zombieDmgBuff > 1) damage *= sh.zombieDmgBuff;
        if (v.isZombie && def.zombieDmgMult) damage *= def.zombieDmgMult;
        const pt = _g1.set(ox + d.x * ah.t, oy + d.y * ah.t, oz + d.z * ah.t);
        if (!tracerEnd) tracerEnd = pt.clone();
        const enemy = this.isEnemy(sh, v);
        const hsBlocked = !!(this.mut && this.mut.hsonly && ah.group !== 'head');
        if (!visualOnly) {
          if (hsBlocked) {
            if ((enemy || this.opts.ff) && !(v.spawnProtect > 0)) {
              this.playAt('ricochet', pt, { vol: 0.26, ref: 2, maxDist: 22, net: false });
              if (sh && sh.isPlayer) Sound.play('ricochet', { vol: 0.22, rate: 1.35 });
            }
          } else {
            if ((enemy || this.opts.ff) && !(v.isPlayer && v.alive) && !(v.spawnProtect > 0)) {
              Effects.blood(pt, d, ah.group === 'head');
              if (ah.group === 'head' && Effects.headshotSpark) Effects.headshotSpark(pt, d, !!(v.armor > 0 && v.helmet));
              if (pelletAudioOk) this.playAt('imp_flesh', pt, { vol: pelletIdx ? 0.45 : 0.72, ref: 2, maxDist: 35, rev: 0, delay: pelletIdx * 0.018, net: false });
            }
            const thruSmoke = !!(typeof Effects !== 'undefined' && Effects.smokeBlocks && Effects.smokeBlocks(o, pt, this.time));
            if (
              !this.client && sh && enemy && !recordedShotHit && shotEventId &&
              typeof window !== 'undefined' && window.AchievementsV9 &&
              typeof window.AchievementsV9.recordShotHit === 'function'
            ) {
              recordedShotHit = true;
              window.AchievementsV9.recordShotHit(sh.id, {
                eventId: shotEventId,
                hs: ah.group === 'head',
                matchId: this.matchId || '',
                round: (this.mode && this.mode.round) || 0,
              });
            }
            this.applyDamage(v, sh, damage, ah.group, def, d, pt, wall, false, {
              wall, smoke: thruSmoke, noscope: shNoscope, air: shAir, blind: shBlind,
              wasScoped: !!wasScoped, lastRound: !!opts?.lastRound,
            });
          }
        }
        if (!hsBlocked) {
          hitSomeone = true;
          if (ah.group === 'head' && enemy) hitHead = true;
        }
        exclude.add(v);
        dmg *= 0.55;
        traveled += ah.t + 0.05; ox = pt.x + d.x * 0.05; oy = pt.y + d.y * 0.05; oz = pt.z + d.z * 0.05;
        if (dmg < 5 || visualOnly) break;
        continue;
      }
      if (!wh) { if (!tracerEnd) tracerEnd = _g2.set(ox + d.x * remaining, oy + d.y * remaining, oz + d.z * remaining).clone(); break; }
      const hp = _g2.set(ox + d.x * whT, oy + d.y * whT, oz + d.z * whT);
      const n = _g3.set(nx, ny, nz);
      // v5.0 可击碎钢化玻璃 / 通风口百叶栅栏伤害与击穿
      if (wh.breakableId && !visualOnly && !this.client && typeof this.world.damageBreakable === 'function') {
        const bRes = this.world.damageBreakable(wh.breakableId, Math.max(18, dmg), hp, n);
        if (bRes && bRes.broken) {
          if (!tracerEnd) tracerEnd = hp.clone();
          dmg *= 0.88;
          traveled += whT + 0.08;
          ox = hp.x + d.x * 0.08; oy = hp.y + d.y * 0.08; oz = hp.z + d.z * 0.08;
          continue;
        }
      }
      Effects.impact(hp, n, whBox.mat, d, whBox.noDecal);
      if (!tracerEnd) tracerEnd = hp.clone();
      // F05 子弹命中微小物/轻型路障施加物理冲量（客端/纯表现不重复推动房主同步的 cover 掩体）
      if (this.world) {
        const hitIsCoverProp = !!(whBox && whBox.propId);
        const propMaxDist = hitIsCoverProp ? (whT + 0.08) : (whT + 0.02);
        const propImpulse = Math.max(2, dmg * 0.15);
        const propHit = typeof this.world.onBulletHitProp === 'function'
          ? this.world.onBulletHitProp({
            origin: _g1.set(ox, oy, oz),
            dir: d,
            maxDist: propMaxDist,
            hitPoint: hp,
            impulse: propImpulse,
            decorOnly: !!(this.client || visualOnly),
          })
          : null;
        if (!this.client && !visualOnly && propHit && propHit.kind === 'cover' && this.net && this.net.host && typeof this.world.exportPropStates === 'function') {
          const rd = this._currentRound();
          this.emit({ t: 'props', list: this.world.exportPropStates(), rd, round: rd });
        }
      }
      const surfType = (this.world && typeof this.world.getSurfaceType === 'function') ? this.world.getSurfaceType(hp.x, hp.y, hp.z) : null;
      const mat = MATS[whBox.mat] || MATS.stone;
      if (pelletAudioOk && hp.distanceToSquared(this.camera.position) < 900) {
        const impSnd = (surfType === 'water' && Sound && Sound.has && Sound.has('imp_water')) ? 'imp_water' : mat.snd;
        this.playAt(impSnd, hp, { vol: pelletIdx ? 0.34 : 0.5, ref: 1.5, maxDist: 30, rev: 0, delay: pelletIdx * 0.018, net: false });
        if (pelletIdx === 0 && surfType !== 'water' && mat.fx !== 'sand' && Math.random() < 0.12) this.playAt('ricochet', hp, { vol: 0.35, ref: 2, maxDist: 30, net: false });
      }
      // 多盒穿透：按每个碰撞盒各自材质的 mat.pen 与 mat.dmg 扣减剩余穿透预算
      const penPower = def.pen || 0;
      const max1 = penPower * mat.pen;
      if (pens >= 3 || max1 < 0.01) break;
      const t1 = Math.max(0, this.world.exitT(whBox, ox, oy, oz, d.x, d.y, d.z) - whT);
      let usedFrac = t1 / max1;
      let dmgMul = def.wallbangKeep ? Math.max(mat.dmg, def.wallbangKeep) : mat.dmg;
      let lastMatKey = whBox.mat;
      let exitBox = whBox;
      let totalThick = t1;
      let px = hp.x + d.x * t1, py = hp.y + d.y * t1, pz = hp.z + d.z * t1;
      let blocked = usedFrac > 1;
      for (let k = 0; k < 4 && !blocked; k++) {
        const b2 = this.world.pointSolid(px + d.x * 0.003, py + d.y * 0.003, pz + d.z * 0.003);
        if (!b2) break;
        const m2 = MATS[b2.mat] || MATS.stone;
        const max2 = penPower * m2.pen;
        if (max2 < 0.01) { blocked = true; break; }
        const t2 = Math.max(0, this.world.exitT(b2, px, py, pz, d.x, d.y, d.z));
        usedFrac += t2 / max2;
        if (usedFrac > 1) { blocked = true; break; }
        if (b2.mat !== lastMatKey) { dmgMul *= m2.dmg; lastMatKey = b2.mat; }
        exitBox = b2;
        totalThick += t2;
        px += d.x * t2; py += d.y * t2; pz += d.z * t2;
      }
      if (blocked || usedFrac > 1) break;
      dmg *= dmgMul * (1 - 0.45 * usedFrac);
      if (dmg < 3) break;
      Effects.impact(_g4.set(px, py, pz), _g3.set(-nx, -ny, -nz), exitBox.mat, d, exitBox.noDecal);
      wall = true; pens++;
      traveled += whT + totalThick + 0.01;
      ox = px + d.x * 0.01; oy = py + d.y * 0.01; oz = pz + d.z * 0.01;
    }
    if (!tracerEnd) tracerEnd = new THREE.Vector3(o.x + d.x * 100, o.y + d.y * 100, o.z + d.z * 100);
    // M05 捉迷藏：猎手开枪未命中伪装目标扣除误击生命惩罚
    if (!visualOnly && !this.client && pelletIdx === 0 && !hitSomeone && sh && this.mode && this.mode.id === 'prophunt' && typeof this.mode.onHunterMissShot === 'function') {
      this.mode.onHunterMissShot(sh, tracerEnd);
    }
    // F06 子弹穿烟局部微涡视觉扰动（纯装饰微涡，绝不提供透视作弊）
    if (pelletIdx === 0 && typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.registerBulletDisturbance === 'function') {
      const distHits = window.VolumetricUtil.registerBulletDisturbance(o, tracerEnd, this.time);
      if (distHits && distHits.length && typeof Effects !== 'undefined' && Effects.smokeDisturb) {
        for (let hi = 0; hi < distHits.length; hi++) Effects.smokeDisturb(distHits[hi], d);
      }
    }
    // R01 (#02): 记录单发枪火事件（仅首发弹丸记录，严格区分视觉点亮与非消音可听方向扇区，绝不向未点亮敌方泄露精确坐标）
    if (pelletIdx === 0 && sh && !this.client && !visualOnly) {
      if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
        const shTeam = sh.team === 'T' ? 'T' : 'CT';
        const enemyTeam = shTeam === 'CT' ? 'T' : 'CT';
        const visibleToTeams = [shTeam];
        let enemySpotted = Boolean(sh._spottedUntil && this.time <= sh._spottedUntil && (!sh._spottedByTeam || sh._spottedByTeam === enemyTeam));
        if (!enemySpotted && typeof this.visible === 'function' && Array.isArray(this.actors)) {
          const shEye = sh.eyePos ? sh.eyePos(_g1) : o;
          for (let ai = 0; ai < this.actors.length; ai++) {
            const obs = this.actors[ai];
            if (!obs || !obs.alive || obs.disconnected || obs.team !== enemyTeam) continue;
            const oEye = obs.eyePos ? obs.eyePos(_g2) : obs.pos;
            try {
              if (this.visible(oEye, shEye)) { enemySpotted = true; break; }
            } catch (_) { /* ignore */ }
          }
        }
        if (enemySpotted) visibleToTeams.push(enemyTeam);

        const heardByTeams = [shTeam];
        let audibleSectorByTeam = null;
        if (!(def && def.suppressed)) {
          let nearestEnemy = null;
          let nearestDist = 42.0; // 非消音枪声现实可听半径 (m)
          if (Array.isArray(this.actors)) {
            for (let ai = 0; ai < this.actors.length; ai++) {
              const obs = this.actors[ai];
              if (!obs || !obs.alive || obs.disconnected || obs.team !== enemyTeam || !obs.pos) continue;
              const dist = Math.hypot(o.x - obs.pos.x, o.z - obs.pos.z);
              if (dist <= nearestDist) {
                nearestDist = dist;
                nearestEnemy = obs;
              }
            }
          }
          if (nearestEnemy) {
            heardByTeams.push(enemyTeam);
            const rawDeg = ((Math.atan2(o.z - nearestEnemy.pos.z, o.x - nearestEnemy.pos.x) * 180 / Math.PI) + 360) % 360;
            const sectorDeg = (Math.round(rawDeg / 45) * 45) % 360;
            const band = nearestDist <= 14 ? 'near' : (nearestDist <= 28 ? 'mid' : 'far');
            audibleSectorByTeam = { [enemyTeam]: { sectorDeg, band } };
          }
        }

        const finalShotId = stableShotId || this.nextShotEventId(sh && sh.id);
        window.RoundReplay.recordEvent({
          eventId: finalShotId,
          shotId: finalShotId,
          shotSeq: shotEventId || undefined,
          ht: this.time,
          pelletIdx,
          source: 'host',
          type: 'shot',
          absTime: this.time,
          matchGen: this.matchGen || 1,
          round: (this.mode && this.mode.round) || 1,
          half: (this.mode && this.mode._halftimeDone) ? 2 : 1,
          actorId: sh.id,
          actorName: sh.name,
          team: shTeam,
          pos: o,
          toPos: tracerEnd,
          weaponId: def && def.id,
          weaponName: def && def.name,
          visibleToTeams,
          heardByTeams,
          audibleSectorByTeam,
        });
      }
    }
    // 靶场 3.0：记录弹道相对准星偏移 & 3D 弹着标记 + T02 急停十枪训练采样
    if (sh === this.player && this.mode && this.mode.id === 'range') {
      const F = dirFromAngles(sh.yaw, sh.pitch, _g2);
      const R = _g3.set(Math.cos(sh.yaw), 0, -Math.sin(sh.yaw));
      const Up = _g4.crossVectors(R, F).normalize();
      const df = d.dot(F);
      const dxDeg = Math.atan2(d.dot(R), df) / DEG;
      const dyDeg = Math.atan2(d.dot(Up), df) / DEG;
      if (this.mode.recordShot) this.mode.recordShot(dxDeg, dyDeg, hitSomeone, hitHead, sh.lastShot, sh.recoilIdx, def);
      if (this.mode.showImpacts && Effects.impactMarker) Effects.impactMarker(tracerEnd, hitSomeone);
      if (pelletIdx === 0 && typeof window !== 'undefined' && window.CounterStrafeDrill && typeof window.CounterStrafeDrill.onShot === 'function') {
        const spreadDeg = Math.hypot(dxDeg, dyDeg);
        const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : (this.time * 1000);
        window.CounterStrafeDrill.onShot({
          weapon: def,
          speed: typeof sh.hspeed === 'function' ? sh.hspeed() : Math.hypot(sh.vel?.x || 0, sh.vel?.z || 0),
          grounded: !!sh.onGround,
          crouching: !!sh.ducked,
          spread: spreadDeg,
          hit: hitSomeone,
          headshot: hitHead,
          timestampMs: nowMs,
          modeId: this.mode.id,
        });
      }
    }
    // 曳光
    if (def.tracer) {
      let start;
      if (sh.isPlayer) start = this.vm.muzzleWorld(_g4).add(this.camera.position).clone();
      else start = sh.model.weapon ? sh.model.weapon.muzzle.getWorldPosition(new THREE.Vector3()) : o.clone();
      if (start.distanceTo(tracerEnd) > 3) Effects.tracer(start, tracerEnd);
    }
    // 近失呼啸
    const P = this.player;
    if (pelletIdx === 0 && sh !== P && P.alive && !hitSomeone) {
      const eye = P.eyePos(_g4);
      const L = o.distanceTo(tracerEnd);
      const t = clamp((eye.x - o.x) * d.x + (eye.y - o.y) * d.y + (eye.z - o.z) * d.z, 0, L);
      const cx = o.x + d.x * t, cy = o.y + d.y * t, cz = o.z + d.z * t;
      const dd = Math.hypot(cx - eye.x, cy - eye.y, cz - eye.z);
      if (dd < 1.4 && t > 3) Sound.play('whiz', { pos: _g1.set(cx, cy, cz), vol: (1.4 - dd) * 0.8, ref: 1, rev: 0 });
    }
  }

  fireZeus(sh, o, d, def) {
    const maxRange = (def && def.maxRange) || 5.6;
    const wh = this.world.raycast(o.x, o.y, o.z, d.x, d.y, d.z, maxRange, this._rh);
    const lim = wh ? wh.t : maxRange;
    const ah = this.rayActors(o.x, o.y, o.z, d, lim, new Set([sh]));
    const endDist = ah ? ah.t : lim;
    const end = new THREE.Vector3(o.x + d.x * endDist, o.y + d.y * endDist, o.z + d.z * endDist);
    let arcStart;
    if (sh.isPlayer && this.vm && this.vm.muzzleWorld) {
      arcStart = this.vm.muzzleWorld(_g1).add(this.camera.position).clone();
    } else if (sh.model && sh.model.weapon && sh.model.weapon.muzzle) {
      arcStart = sh.model.weapon.muzzle.getWorldPosition(new THREE.Vector3());
    } else {
      arcStart = o.clone();
    }
    if (typeof Effects !== 'undefined' && Effects.zeusArc) Effects.zeusArc(arcStart, end);
    if (sh.isPlayer) {
      Sound.play('shot_zeus', { vol: 0.78, rev: 0.25 });
      this.shotFov = Math.min(2.6, this.shotFov + 1.0);
      this.shake = Math.max(this.shake, 0.22);
    } else {
      this.playAt('shot_zeus', o, { vol: 1.25, ref: 6, roll: 0.9, rev: 0.35, net: false });
    }
    this.emit({ t: 'zeus', a: _nv(o), b: _nv(end), id: sh.id });
    this.noise(sh, sh.pos, 48);

    if (ah && ah.actor) {
      const v = ah.actor;
      const dist = ah.t;
      const dmg = dist <= 4.2 ? 500 : Math.round(500 * Math.pow(clamp(1 - (dist - 4.2) / Math.max(0.1, maxRange - 4.2), 0, 1), 1.6));
      if (dmg >= 1) {
        if ((this.isEnemy(sh, v) || this.opts.ff) && !(v.spawnProtect > 0)) {
          Effects.blood(end, d, true);
        }
        this.applyDamage(v, sh, dmg, 'chest', def || WEAPONS.zeus, d, end, false, false, {
          air: !sh.onGround,
          blind: sh.isPlayer ? this.flashAmt > 0.45 : (sh.blind || 0) > 0.6,
        });
      }
    } else if (wh) {
      Effects.impact(end, _g3.set(wh.nx, wh.ny, wh.nz), wh.box.mat, d, wh.box.noDecal);
    }
    if (sh.isPlayer && typeof HUD !== 'undefined' && HUD.flushHitmarker) HUD.flushHitmarker();
  }

  weaponFired(a, def, fireOpts) {
    const cam = this.camera;
    const isDoubleShot = !!(fireOpts && (fireOpts.doubleBarrel || fireOpts.barrels === 2));
    const rawSnd = fireOpts && fireOpts.soundKey ? String(fireOpts.soundKey) : '';
    const soundKey = rawSnd
      ? (rawSnd.startsWith('shot_') || rawSnd === 'dry' ? rawSnd : ('shot_' + rawSnd))
      : (isDoubleShot && def && def.id === 'db_shotgun' ? 'shot_db_shotgun_double' : ('shot_' + def.sound));
    if (a.isPlayer) {
      Sound.play(soundKey, { vol: def.vol * (isDoubleShot ? 0.78 : 0.62), rev: 0.32 });
      const fovKick = def.type === 'sniper' ? 1.55
        : def.type === 'shotgun' ? 1.4
          : def.id === 'deagle' ? 1.1
            : (def.id === 'ak47' || def.id === 'galil' || def.id === 'sg553') ? 0.62
              : def.type === 'rifle' ? 0.48
                : 0.32;
      this.shotFov = Math.min(2.6, this.shotFov + fovKick);
      const microShake = def.type === 'sniper' ? 0.36
        : def.type === 'shotgun' ? 0.28
          : def.id === 'deagle' ? 0.22
            : (def.id === 'ak47' || def.id === 'galil' || def.id === 'sg553') ? 0.085
              : def.type === 'rifle' ? 0.058
                : 0.036;
      this.shake = Math.max(this.shake, microShake);
      if (this.vm && typeof this.vm.onWeaponFireFeel === 'function') {
        const reducedMotion = !!(typeof Settings !== 'undefined' && Settings.data && (Settings.data.reducedMotion || Settings.data.v8ReducedMotion));
        this.vm.onWeaponFireFeel(def, { scoped: a.scoped || 0, reducedMotion });
      }
      const m = this.vm.muzzleWorld(_g1).add(cam.position);
      if (!def.suppressed && def.type !== 'zeus') Effects.light(m, 2.4, 0.06);
      if (def.type !== 'zeus') {
        // 遵循左/右手持枪抛壳方向（vm.ejectSign() / vm.ejectWorld()）
        const sx = (this.vm && this.vm.ejectSign) ? this.vm.ejectSign() : 1;
        const r = _g2.set(1, 0, 0).applyQuaternion(cam.quaternion), u = _g3.set(0, 1, 0).applyQuaternion(cam.quaternion), f = _g4.set(0, 0, -1).applyQuaternion(cam.quaternion);
        let ej;
        if (this.vm && this.vm.ejectWorld && this.vm.cur && this.vm.cur.eject) {
          ej = this.vm.ejectWorld(new THREE.Vector3()).add(cam.position);
        } else {
          ej = cam.position.clone().addScaledVector(r, 0.1 * sx).addScaledVector(u, -0.09).addScaledVector(f, 0.32);
        }
        const vel = new THREE.Vector3().addScaledVector(r, rand(1.6, 2.6) * sx).addScaledVector(u, rand(1.0, 2.0)).addScaledVector(f, rand(-0.4, 0.2)).add(a.vel);
        Effects.shell(ej, vel, def.type === 'sniper' || def.type === 'shotgun');
      }
    } else {
      const m = a.model.weapon ? a.model.weapon.muzzle.getWorldPosition(_g1) : a.eyePos(_g1);
      this.playAt(soundKey, m, { vol: def.vol * (isDoubleShot ? 1.55 : 1.3), ref: def.suppressed ? 2.5 : 6, roll: 0.9, rev: 0.4, net: false });
      if (!def.suppressed && def.type !== 'zeus') {
        Effects.muzzle(m, def.type === 'sniper' ? 1.6 : def.type === 'pistol' ? 0.7 : 1);
        if (m.distanceTo(cam.position) < 35) Effects.light(m, 1.8, 0.05);
      }
      if (def.type !== 'zeus' && m.distanceTo(cam.position) < 18) {
        const f = a.forward(_g2), r = _g3.set(Math.cos(a.yaw), 0, -Math.sin(a.yaw));
        Effects.shell(m.clone().addScaledVector(f, -0.45), new THREE.Vector3().addScaledVector(r, rand(1.5, 2.5)).add(_g4.set(0, rand(1, 2), 0)).add(a.vel), def.type === 'sniper' || def.type === 'shotgun');
      }
      if (def.type === 'sniper') this.playAt('awpbolt', a.pos, { vol: 0.5, ref: 2, delay: 0.35, maxDist: 25, net: false });
    }
    const acousticRad = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.getSoundRadius === 'function')
      ? WeaponsV9.getSoundRadius(def)
      : (def.suppressed ? 12 : 75);
    this.noise(a, a.pos, acousticRad);
  }

  knifeHit(a, heavy, combo) {
    const def = (a.def && a.def.type === 'knife') ? a.def : WEAPONS.knife;
    const eye = a.eyePos(new THREE.Vector3());
    const sd = (a.knifeCombo % 2) ? -1 : 1;
    const combo3 = a.knifeCombo % 3;
    const hasSnd = typeof Sound !== 'undefined' && Sound && Sound.has;
    const slashAngle = heavy
      ? (def.id === 'tomahawk' ? Math.PI * 0.5 : def.id === 'karambit' ? -0.28 : -0.78)
      : ((def.id === 'knife' || def.id === 'katana')
        ? (combo3 === 0 ? -0.56 : combo3 === 1 ? 0.56 : 0.05)
        : (sd > 0 ? -0.56 : 0.56));
    const applyMeleeCam = (kind) => {
      if (!a.isPlayer) return;
      if (kind === 'backstab' || kind === 'flesh') {
        const iw = kind === 'backstab' ? 1.55 : heavy ? 1.18 : 0.72;
        a.punchP -= 0.85 * iw;
        a.punchY += sd * 0.92 * iw;
        a.punchR -= sd * 1.55 * iw;
        this.shotFov = clamp((this.shotFov || 0) - (kind === 'backstab' ? 3.2 : heavy ? 2.1 : 1.1), -4.5, 4.5);
        this.shake = Math.max(this.shake, kind === 'backstab' ? 0.34 : heavy ? 0.22 : 0.11);
      } else {
        const bw = kind === 'metal' ? (heavy ? 1.15 : 0.78) : (heavy ? 0.88 : 0.55);
        a.punchP += 0.72 * bw;
        a.punchR += sd * 1.05 * bw;
        this.shake = Math.max(this.shake, heavy ? 0.14 : 0.07);
      }
    };

    // v5.2 I Wanna 近战刀击同样支持砍碎/激活 SAVE 水晶与探查隐形砖
    if (a && a.isPlayer && this.map && this.map.isIwanna &&
      this.mode && this.mode.id === 'parkour' && this.world && typeof this.world.hitSaveOrInvisible === 'function') {
      const kd = a.forward(_g1);
      const iwHit = this.world.hitSaveOrInvisible(eye.x, eye.y, eye.z, kd.x, kd.y, kd.z, 2.8);
      if (iwHit && typeof this.mode.onSaveBlasterHit === 'function') {
        this.mode.onSaveBlasterHit(iwHit);
      }
    }
    // 终极特勤剑圣（赤霄唐横刀）：大范围顺劈清剿尸潮
    if (a.isHero && this.mode && this.mode.id === 'zombie' && !this.client) {
      const cleaveRange = heavy ? 2.95 : 2.75;
      const fwd = a.forward(_g1);
      let cleaved = false;
      for (const v of this.actors) {
        if (!v.alive || v === a || !this.isEnemy(a, v)) continue;
        const toV = _g2.set(v.pos.x - eye.x, (v.pos.y + 1.0) - eye.y, v.pos.z - eye.z);
        const dist = toV.length();
        if (dist > cleaveRange) continue;
        toV.multiplyScalar(1 / Math.max(1e-4, dist));
        if (fwd.dot(toV) < 0.35) continue;
        if (!this.world.clear(eye.x, eye.y, eye.z, v.pos.x, v.pos.y + 1.0, v.pos.z)) continue;
        const dmg = heavy ? 950 : 420;
        const pt = v.eyePos(new THREE.Vector3());
        this.applyDamage(v, a, dmg, 'chest', def, toV, pt, false, true);
        this.fx('knifeBlood', pt, toV, true, heavy);
        cleaved = true;
      }
      if (cleaved) {
        this.playAt(hasSnd && Sound.has('knife_stab_flesh') ? 'knife_stab_flesh' : 'knife_flesh', eye, { vol: 1.0, ref: 3 });
        a.events.push({ t: 'knife_hit', kind: heavy ? 'backstab' : 'flesh', heavy: true, dir: sd });
        applyMeleeCam(heavy ? 'backstab' : 'flesh');
        if (typeof Effects !== 'undefined' && Effects.energyPulse) Effects.energyPulse(a.pos, 12, 8.2, 2.2, 3.0);
        return;
      }
    }

    const baseReach = def.meleeRange ? (def.meleeRange * 0.85) : 1.65;
    const range = heavy ? Math.max(1.35, baseReach * 0.92) : Math.max(1.55, baseReach);
    // 7 射线中心优先扇面判定：兼顾准星精确性与近身挥砍弧面覆盖
    const offs = [[0, 0], [0.09, 0], [-0.09, 0], [0.19, 0.03], [-0.19, -0.03], [0, 0.11], [0, -0.12]];
    let best = null;
    for (let i = 0; i < offs.length; i++) {
      const [oy, op] = offs[i];
      const d = dirFromAngles(a.yaw + oy, a.pitch + op, new THREE.Vector3());
      const wh = this.world.raycast(eye.x, eye.y, eye.z, d.x, d.y, d.z, range, {});
      const lim = wh ? wh.t : range;
      const ah = this.rayActors(eye.x, eye.y, eye.z, d, lim, new Set([a]));
      if (ah) {
        if (!best || !best.actor || (!best.center && (i === 0 || ah.t < best.t))) {
          best = { actor: ah.actor, t: ah.t, group: ah.group, d, center: i === 0 };
        }
      } else if (wh && (!best || (!best.actor && (i === 0 || wh.t < best.t)))) {
        best = { wall: wh, t: wh.t, d, box: wh.box, n: new THREE.Vector3(wh.nx, wh.ny, wh.nz), breakableId: wh.breakableId };
      }
    }
    if (!best) return;
    if (best.actor) {
      const v = best.actor;
      const pt = eye.clone().addScaledVector(best.d, best.t);
      // 异变感染：变异体利爪击中普通人类直接触发感染！击中终极剑圣则造成高额伤害
      if (a.isZombie && def.zombieInfect && this.mode && this.mode.id === 'zombie' && !v.isZombie) {
        a.events.push({ t: 'knife_hit', kind: 'flesh', heavy, dir: sd });
        applyMeleeCam('flesh');
        if (!v.isHero && typeof this.mode.infectActor === 'function') {
          if (!this.client) this.mode.infectActor(v, a, false);
          return;
        }
        const zDmg = heavy ? (def.heavyDamage || 240) : (def.damage || 165);
        this.applyDamage(v, a, zDmg, 'chest', def, best.d, pt, false, true);
        this.fx('knifeBlood', pt, best.d, heavy, false);
        this.playAt(heavy && hasSnd && Sound.has('knife_stab_flesh') ? 'knife_stab_flesh' : 'knife_flesh', pt, { vol: 0.88, ref: 2 });
        return;
      }
      const af = _g1.set(-Math.sin(a.yaw), 0, -Math.cos(a.yaw)), vf = _g2.set(-Math.sin(v.yaw), 0, -Math.cos(v.yaw));
      const back = af.dot(vf) > 0.5;
      const lightBase = def.damage || 40;
      const heavyBase = def.heavyDamage || 65;
      let dmg = heavy ? (back ? Math.max(180, heavyBase * 2) : heavyBase) : (back ? Math.max(90, lightBase * 1.6) : combo ? Math.round(lightBase * 0.65) : lightBase);
      if (v.isZombie && def.id === 'katana' && a.isHero) dmg *= (def.heroDmgMult || 4.5);
      // 刀击全部位统一按护甲减伤计算
      this.applyDamage(v, a, dmg, 'chest', def, best.d, pt, false, true);
      if ((this.isEnemy(a, v) || this.opts.ff) && !(v.spawnProtect > 0)) {
        const hitKind = back ? 'backstab' : 'flesh';
        this.fx('knifeBlood', pt, best.d, heavy, back);
        const fleshSnd = ((heavy || back) && hasSnd && Sound.has('knife_stab_flesh')) ? 'knife_stab_flesh' : 'knife_flesh';
        this.playAt(fleshSnd, pt, { vol: back ? 1.0 : heavy ? 0.92 : 0.80, ref: 2.4 });
        a.events.push({ t: 'knife_hit', kind: hitKind, heavy, dir: sd });
        applyMeleeCam(hitKind);
      }
    } else if (best.wall) {
      const pt = eye.clone().addScaledVector(best.d, best.t);
      if (best.breakableId && !this.client && typeof this.world.damageBreakable === 'function') {
        this.world.damageBreakable(best.breakableId, heavy ? 95 : 55, pt, best.n);
      }
      const matFx = (MATS[best.box.mat] || MATS.stone).fx;
      const wallKind = matFx === 'metal' ? 'metal' : matFx === 'wood' ? 'wood' : 'wall';
      this.fx('knifeImpact', pt, best.n, best.box.mat, best.d, heavy, slashAngle, best.box.noDecal);
      const wallSnd = (matFx === 'metal' && hasSnd && Sound.has('knife_wall_metal')) ? 'knife_wall_metal'
        : (matFx === 'wood' && hasSnd && Sound.has('knife_wall_wood')) ? 'knife_wall_wood'
          : 'knife_wall';
      this.playAt(wallSnd, pt, { vol: heavy ? 0.82 : 0.68, ref: 2.2 });
      a.events.push({ t: 'knife_hit', kind: wallKind, heavy, dir: sd });
      applyMeleeCam(wallKind);
    }
  }

  // ---------------- 伤害 / 击杀 ----------------
  applyDamage(v, att, dmg, group, def, dir, point, wall, melee, flags) {
    // 加入者不结算伤害：只把自己的坠落伤害报给房主
    if (this.client) { if (v === this.player && group === 'fall' && v.alive) this.net.send({ t: 'fall', d: dmg }); return; }
    if (!v.alive || v.disconnected || this.over) return;
    const ff = this.opts.ff;
    if (att && att !== v && !this.isEnemy(att, v) && !ff) return;
    if (v.spawnProtect > 0 && group !== 'fall') return;
    // 仅限爆头词条：忽略子弹非头部伤害（刀/电击枪/手雷/燃烧弹/C4/坠落保持正常伤害）
    if (this.mut && this.mut.hsonly && def && !melee &&
      def.type !== 'knife' && def.type !== 'zeus' && def.type !== 'grenade' && def.type !== 'c4' &&
      group !== 'fall' && group !== 'head') {
      return;
    }

    let d = dmg;
    // W05 战术盾牌正面弹道格挡（举盾时拦截前方扇区来袭弹丸；侧翼/背后照常受伤）
    if (
      !melee && group !== 'fall' && def &&
      def.type !== 'grenade' && def.type !== 'c4' &&
      typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.evaluateShieldBlock === 'function'
    ) {
      const sb = WeaponsV9.evaluateShieldBlock(v, dir ? { bulletDir: dir } : { attackerPos: att ? att.pos : null });
      if (sb && sb.blocked) {
        const blkPt = point || (v.eyePos ? v.eyePos(_g1) : v.pos);
        const blkSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('shield_block')) ? 'shield_block' : 'ricochet';
        this.playAt(blkSnd, blkPt, { vol: 0.85, ref: 3, maxDist: 32, net: false });
        try { if (typeof Effects !== 'undefined' && Effects.impact) Effects.impact(blkPt, dir ? dir.clone().negate() : new THREE.Vector3(0, 1, 0), 'metal', dir, true); } catch (_) { /* headless */ }
        if (att && att.isPlayer) Sound.play(blkSnd, { vol: 0.35, rate: 1.15 });
        return;
      }
    }
    // M02 狙击对决等模式伤害修正（如一击决胜 oneShotKill）
    if (this.mode && typeof this.mode.modifyDamage === 'function') {
      const modD = this.mode.modifyDamage(att, v, d, group, def);
      if (Number.isFinite(modD)) d = modD;
    }
    // 生化暴走减伤（35%）与大头连杀微额减伤
    if (v.isZombie && v.zombieRageT > 0) d *= 0.65;
    if (this.mut && this.mut.bighead && typeof FunModes !== 'undefined' && FunModes.getBigheadDR) {
      d *= FunModes.getBigheadDR(this, v);
    }
    const prevArmor = v.armor;
    const armored = !!(def && v.armor > 0 && group !== 'fall' && (melee || (group !== 'leg' && (group !== 'head' || v.helmet))));
    if (armored) {
      let toH = d * (def.armorPen || 0.5), toA = (d - toH) * 0.5;
      if (toA > v.armor) { toA = v.armor; toH = d - toA * 2; }
      v.armor = Math.max(0, v.armor - toA); d = toH;
    }
    d = Math.max(1, Math.floor(d));
    v._lastDmgDef = def || null;
    // 靶场跟枪训练假人保持不死以持续统计锁定率与命中
    const isTrackingDummy = !!(this.mode && this.mode.id === 'range' && this.mode.tracking && this.mode.tracking.active && this.mode.tracking.target === v);
    if (isTrackingDummy) {
      v.hp = 99999;
    } else {
      v.hp -= d;
    }
    // 异变生化模式：武器击退冲量
    if (v.isZombie && dir && typeof FunModes !== 'undefined' && FunModes.applyZombieKnockback) {
      FunModes.applyZombieKnockback(v, att, def, dir, d, group);
    }
    const armorBroken = prevArmor > 0 && v.armor <= 0;
    if (armorBroken) {
      if (v.isPlayer) Sound.play('armor_break', { vol: 0.72 });
      else this.playAt('armor_break', v.pos, { vol: 0.78, ref: 3, maxDist: 26, src: v.id });
    }
    const enemyHit = !!(att && att !== v && this.isEnemy(att, v));
    if (att && att !== v) {
      v.damageBy.set(att, (v.damageBy.get(att) || 0) + d);
      v.lastAttacker = att;
      // R02: 高爆/燃烧弹伤害统计（阵亡后仍归属原投掷者，区分敌我，按道具实例ID去重）
      if (!this.client && def && (def.id === 'he' || def.id === 'molotov') && typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility) {
        window.RoundReplay.Utility.recordDamage({
          utilId: def.utilId || (flags && flags.utilId) || ('util_' + def.id + '_' + att.id),
          nadeType: def.id,
          throwerId: att.id,
          throwerName: att.name,
          throwerTeam: att.team,
          victimId: v.id,
          victimTeam: v.team,
          damage: d,
          isEnemy: enemyHit,
          throwerAlive: !!att.alive,
          hitEventId: ++this.combatSeq,
        });
        this._syncUtilityStats();
      }
      if (enemyHit) {
        att.damageDealt = (att.damageDealt || 0) + d;
        if (def && def.id === 'he') att.heDamageDealt = (att.heDamageDealt || 0) + d;
        if (!att.dmgTo) att.dmgTo = new Map();
        if (!v.dmgFrom) v.dmgFrom = new Map();
        const gt = att.dmgTo.get(v) || { dmg: 0, hits: 0 };
        gt.dmg += d; gt.hits += 1;
        att.dmgTo.set(v, gt);
        const tf = v.dmgFrom.get(att) || { dmg: 0, hits: 0 };
        tf.dmg += d; tf.hits += 1;
        v.dmgFrom.set(att, tf);
        // 嗜血狂暴词条吸血
        if (typeof FunModes !== 'undefined' && FunModes.onDamageDealt) {
          FunModes.onDamageDealt(this, att, v, d, group, v.hp <= 0);
        }
        // 战术悬赏伤害进度（T01 #10: 严禁回防训练/靶场/试射写入正式悬赏）
        const isTrainingDmg = !!(typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(this));
        if (att.isPlayer && !isTrainingDmg && typeof Contracts !== 'undefined' && Contracts.onDamage) {
          Contracts.onDamage({
            weaponId: def && def.id,
            dmg: d,
            group,
            modeId: this.mode && this.mode.id,
            isHE: !!(def && def.id === 'he'),
            isTestFire: !!this.isTestFire,
            isTraining: isTrainingDmg,
            game: this,
          });
        }
      }
    }
    v.lastHitTime = this.time;
    if (group !== 'fall') {
      v.flinch = Math.min(1, (v.flinch || 0) + (group === 'head' ? 0.95 : 0.62));
      if (group === 'head') v.flinchHead = 1;
      v.flinchSide = Math.random() < 0.5 ? -1 : 1;
      // 消除人机不对称：受击准星上跳（aimPunch）同样作用于机器人
      v.aimPunchP += (armored ? 1.0 : 2.6) * rand(0.6, 1.1) * (def && def.type === 'sniper' ? 2 : 1);
      v.aimPunchY += rand(-1, 1) * 1.3;
    }
    if (def && def.type !== 'knife' && group !== 'fall') v.velMod = Math.min(v.velMod, group === 'leg' ? 0.62 : 0.5);
    if (this.net) this.emit({ t: 'dmg', v: v.id, k: att ? att.id : 0, d, g: group, ar: armored ? 1 : 0, ab: armorBroken ? 1 : 0, e: enemyHit ? 1 : 0, kl: v.hp <= 0 ? 1 : 0 });
    if (v.isPlayer) {
      this.dmgFlash = Math.min(1, this.dmgFlash + d / 60 + 0.25);
      Sound.play('hurt', { vol: 0.55 });
      if (att && att !== v) {
        const dx = att.pos.x - v.pos.x, dz = att.pos.z - v.pos.z;
        const wy = yawOf(dx, dz);
        if (HUD.damageFromWorld) HUD.damageFromWorld(wy);
        else HUD.damageFrom(-wrapAngle(wy - v.yaw));
      }
      if (group === 'head') {
        Sound.play(v.helmet && armored ? 'hs_helmet' : 'hs_flesh', { vol: 0.4 });
        if (typeof Sound !== 'undefined' && typeof Sound.playHeadshotHit === 'function') {
          const reducedMotion = !!(typeof Settings !== 'undefined' && Settings.data && (Settings.data.reducedMotion || Settings.data.v8ReducedMotion));
          Sound.playHeadshotHit({ isVictim: true, helmet: !!(v.helmet && armored), reducedMotion, vol: 0.55 });
        }
      }
    }
    if (att && att.isPlayer && enemyHit) {
      const isHs = group === 'head', isKill = v.hp <= 0;
      const playHitSnd = () => {
        if (isHs) {
          Sound.play(armored ? 'hs_helmet' : 'hs_flesh', { vol: 0.84 });
          Sound.play('hs_dink', { vol: 0.56 });
          if (typeof Sound !== 'undefined' && typeof Sound.playHeadshotHit === 'function') {
            const reducedMotion = !!(typeof Settings !== 'undefined' && Settings.data && (Settings.data.reducedMotion || Settings.data.v8ReducedMotion));
            Sound.playHeadshotHit({ isVictim: false, helmet: !!armored, reducedMotion, vol: 0.72 });
          }
        } else Sound.play('hit_body', { vol: 0.62 });
      };
      if (HUD.batchHitmarker) HUD.batchHitmarker(isHs, isKill, playHitSnd);
      else { playHitSnd(); HUD.hitmarker(isKill, isHs); }
    }
    if (v.brain) v.brain.onDamaged(att);
    if (v.hp <= 0) this.kill(v, att, def, group === 'head', dir, wall, group, melee, flags);
  }

  getCombatSummary(a = this.player) {
    if (!a) return { given: [], taken: [] };
    const toList = (mp) => {
      if (!mp || !mp.size) return [];
      const out = [];
      for (const [other, st] of mp) {
        if (!other || !st || st.dmg <= 0) continue;
        out.push({
          name: other.name || '未知',
          team: other.team || 'CT',
          dmg: Math.round(st.dmg),
          hits: st.hits || 1,
          dead: !other.alive,
        });
      }
      out.sort((x, y) => y.dmg - x.dmg || y.hits - x.hits);
      return out;
    };
    return { given: toList(a.dmgTo), taken: toList(a.dmgFrom) };
  }

  kill(v, att, def, hs, dir, wall, group, melee, flags) {
    v.alive = false; v.hp = 0; v.deaths++;
    v.sliding = false; v.planting = false; v.plantT = 0; v.defusing = false; v.defuseT = 0; v.scoped = 0; v.reloading = false;
    const md = this.mode;
    const isMelee = !!melee || !!(def && def.type === 'knife');
    const enemyKill = !!(att && att !== v && this.isEnemy(att, v));
    if (att && att !== v) {
      if (enemyKill) {
        att.kills++; att.roundKills++;
        if (hs) att.headshots = (att.headshots || 0) + 1;
        if (!att.weaponKills) att.weaponKills = {};
        if (def && def.id) att.weaponKills[def.id] = (att.weaponKills[def.id] || 0) + 1;
        if (!md.infiniteMoney) { const rw = (def && def.killReward) || 300; att.money = Math.min(16000, att.money + rw); if (att.isPlayer) HUD.moneyFlash(); }
      } else att.kills--;
    }
    // 伤害助攻（>=41）与闪光助攻（3.5s 内有效致盲）
    let dmgAssister = null, maxAssistDmg = 40;
    for (const [o, dd] of v.damageBy) {
      if (o !== att && o !== v && dd >= 41 && this.isEnemy(o, v)) {
        o.assists++;
        if (dd > maxAssistDmg) { maxAssistDmg = dd; dmgAssister = o; }
      }
    }
    let flashAssister = null;
    if (v.lastFlashedBy && v.lastFlashedBy !== att && v.lastFlashedBy !== v && this.isEnemy(v.lastFlashedBy, v)) {
      const fAge = this.time - (v.lastFlashTime != null ? v.lastFlashTime : -99);
      const wasStillBlind = v.isPlayer ? this.flashAmt > 0.25 : (v.blind || 0) > 0.25;
      if (fAge <= 3.5 && (wasStillBlind || fAge <= 2.2)) {
        flashAssister = v.lastFlashedBy;
      }
    }
    let assister = dmgAssister;
    let flashAssist = false;
    if (flashAssister) {
      if (!assister) {
        assister = flashAssister;
        flashAssist = true;
        flashAssister.assists++;
      } else if (assister === flashAssister) {
        flashAssist = true;
      }
    }

    // 记录队友阵亡到黑板供 CT 动态转点
    if (this.blackboard && this.blackboard[v.team] && md.id !== 'ffa') {
      this.blackboard[v.team].deaths.push({ pos: v.pos.clone(), site: this._inferSite(v.pos), t: this.time });
    }

    const f = flags || {};
    const wb = !!(wall || f.wall);
    const kfSmoke = !!f.smoke;
    const kfNoscope = !!f.noscope;
    const kfAir = !!f.air;
    const kfBlind = !!f.blind;
    const isThrowingKnife = !!(f.throwingKnife || (def && (def.id === 'throwing_knife' || def.type === 'throwing_knife' || def.killBadge === 'throwing_knife')));

    const stamp = { matchId: this.matchId, round: md.round || 0, eventId: ++this.combatSeq };
    const isTrainingRetake = !!(typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(this));
    const lastRound = enemyKill && !!f.lastRound && !isMelee && !isThrowingKnife && md.id !== 'range' && !this.isTestFire && !isTrainingRetake;
    const isGrenadeKill = !!(def && (def.type === 'grenade' || def.id === 'he' || def.id === 'molotov'));
    const badgeDesc = (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.buildKillBadges === 'function')
      ? window.AchievementsV9.buildKillBadges({
        hs: !!hs,
        wallbang: wb,
        throughSmoke: kfSmoke,
        flashedKill: kfBlind,
        noscope: kfNoscope,
        jumpShot: kfAir,
        knifeKill: isMelee && !isThrowingKnife,
        throwingKnife: isThrowingKnife,
        grenadeKill: isGrenadeKill,
        lastRound,
        weaponId: def && def.id,
        weaponType: def && def.type,
        dogtagStyle: att && att.dogtagStyle,
      })
      : null;
    const feed = {
      ...stamp, lastRound, wid: def && def.id,
      killer: att && att !== v ? att : null,
      victim: v,
      weapon: def ? def.name : '坠落',
      hs,
      wall: wb,
      wallbang: wb,
      smoke: kfSmoke,
      throughSmoke: kfSmoke,
      noscope: kfNoscope,
      air: kfAir,
      jumpShot: kfAir,
      blind: kfBlind,
      flashedKill: kfBlind,
      isMelee: isMelee && !isThrowingKnife,
      knifeKill: isMelee && !isThrowingKnife,
      throwingKnife: isThrowingKnife,
      killBadge: isThrowingKnife ? 'throwing_knife' : undefined,
      grenadeKill: isGrenadeKill,
      badges: badgeDesc ? badgeDesc.badgeKeys : undefined,
      dogtagStyle: badgeDesc && badgeDesc.dogtagStyle ? badgeDesc.dogtagStyle.id : undefined,
      assister,
      flashAssist,
      mine: (att && att.isPlayer) || v.isPlayer || (assister && assister.isPlayer),
    };
    KillcamMVP.confirmKill(this, feed);
    HUD.killfeed(feed);
    // R01: 记录击杀事件到回合雷达时间轴
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      const killerVisTeams = att ? [att.team] : [];
      if (att && v && att.team !== v.team && typeof this.visible === 'function') {
        try {
          const aEye = att.eyePos ? att.eyePos(_g1) : att.pos;
          const vEye = v.eyePos ? v.eyePos(_g2) : v.pos;
          if (this.visible(vEye, aEye)) killerVisTeams.push(v.team);
        } catch (e) { /* ignore */ }
      }
      window.RoundReplay.recordEvent({
        eventId: 'kill_' + stamp.eventId,
        type: 'kill',
        absTime: this.time,
        matchGen: this.matchGen,
        round: md.round || 1,
        half: md._halftimeDone ? 2 : 1,
        actorId: att && att !== v ? att.id : '',
        actorName: att && att !== v ? att.name : '',
        team: att && att !== v ? att.team : '',
        targetId: v.id,
        targetName: v.name,
        targetTeam: v.team,
        pos: att && att !== v ? att.pos : v.pos,
        toPos: v.pos,
        weaponId: def && def.id,
        weaponName: def ? def.name : '坠落',
        flags: { hs: !!hs, wallbang: wb, throughSmoke: kfSmoke, flashedKill: kfBlind, noscope: kfNoscope, jumpShot: kfAir, knifeKill: isMelee, grenadeKill: isGrenadeKill, lastRound },
        visibleToTeams: killerVisTeams,
      });
    }
    // R04 & R05 (#13): 权威成就与生涯军牌判定（覆盖房主与所有远端加入者，严格排除观战、训练/回防训练、试射与自杀）
    let achRes = null;
    if (!this.client && typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.onKill === 'function') {
      achRes = window.AchievementsV9.onKill({
        game: this,
        matchId: this.matchId,
        round: md.round || 0,
        eventId: stamp.eventId,
        modeId: md && md.id,
        isTraining: isTrainingRetake || md.id === 'range' || md.id === 'parkour',
        isTestFire: !!this.isTestFire,
        isSpectator: !!this.spectatorOnly,
        killer: att,
        killerId: att && att !== v ? att.id : '',
        killerTeam: att ? att.team : '',
        killerAlive: att ? !!att.alive : false,
        isLocalPlayer: !!(att && att.isPlayer && !this.spectatorOnly),
        victim: v,
        victimId: v.id,
        victimTeam: v.team,
        isEnemy: enemyKill,
        weaponId: def && def.id,
        weaponType: def && def.type,
        hs: !!hs,
        wallbang: wb,
        throughSmoke: kfSmoke,
        flashedKill: kfBlind,
        noscope: kfNoscope,
        jumpShot: kfAir,
        knifeKill: isMelee,
        grenadeKill: isGrenadeKill,
        lastRound,
        timeSec: this.time,
        actors: this.actors,
      });
      if (achRes && Array.isArray(achRes.achievements) && achRes.achievements.length && att && att.isPlayer && typeof HUD !== 'undefined' && typeof HUD.onAchievement === 'function') {
        for (const aMeta of achRes.achievements) {
          HUD.onAchievement({
            matchId: this.matchId || ('m_' + (this.matchGen || 1)),
            round: md.round || 0,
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
    let reactiveStageVal = null;
    const allowReactive = !isTrainingRetake && md.id !== 'range' && md.id !== 'parkour' && !this.isTestFire;
    if (att && enemyKill && allowReactive && typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.onRoundKill === 'function') {
      const rSt = CosmeticsV9.onRoundKill(att.id, att.roundKills || 1);
      if (rSt && rSt.stage != null) {
        reactiveStageVal = rSt.stage;
        if (att.isPlayer && typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') {
          Skins.setReactiveStage(rSt.stage);
        }
        if (!this.client && this.net && this.net.host) {
          this.emit({ t: 'reactive_stage', a: att.id, stage: rSt.stage, rd: md.round || 0 });
        }
      }
    }
    // #13: 房主将远端玩家本击杀获得的 6 项新荣誉、军牌收藏与动态涂装阶段单播给该获奖者本人（严禁广播给旁观/他人）
    if (!this.client && att && att.remote && enemyKill && this.net && this.net.host && typeof this.net.tell === 'function') {
      const remoteAwards = (achRes && achRes.allowed && Array.isArray(achRes.achievements))
        ? achRes.achievements.map((a) => a.id)
        : [];
      const remoteDogtags = (achRes && achRes.allowed && achRes.badges && Array.isArray(achRes.badges.badgeKeys))
        ? achRes.badges.badgeKeys.slice()
        : [];
      if (remoteAwards.length || remoteDogtags.length || reactiveStageVal != null) {
        this.net.tell(att, {
          t: 'ach_v9',
          eid: 'kill_' + stamp.eventId,
          matchId: this.matchId || ('m_' + (this.matchGen || 1)),
          round: md.round || 0,
          modeId: md && md.id,
          actorId: att.id,
          awards: remoteAwards,
          dogtagBadges: remoteDogtags,
          reactiveStage: reactiveStageVal,
        });
      }
    }
    if (att && att.isPlayer && enemyKill) {
      const streakRate = 1 + Math.min(4, Math.max(0, (att.roundKills || 1) - 1)) * 0.075;
      Sound.play(hs ? 'kill_hs' : 'kill_confirm', { vol: hs ? 0.64 : 0.56, rate: streakRate });
      this.killPulse = Math.max(this.killPulse, hs ? 1.0 : 0.68);
      if (def && def.id && md.id !== 'range' && md.id !== 'parkour' && !this.isTestFire && !isTrainingRetake && typeof StatTrak !== 'undefined' && StatTrak.recordKill) StatTrak.recordKill(def.id);
      if (!isTrainingRetake && typeof Contracts !== 'undefined' && Contracts.onKill) {
        Contracts.onKill({
          weaponId: def && def.id,
          hs: !!hs,
          scoped: !!(f.wasScoped || att.scoped),
          ads: !!(att.adsAmount > 0.35),
          modeId: md && md.id,
          isZombieMode: !!(md && md.id === 'zombie'),
          killerIsZombie: !!att.isZombie,
          victimIsZombie: !!v.isZombie,
          isMelee,
          isTestFire: !!this.isTestFire,
          isTraining: isTrainingRetake,
          game: this,
          multiKill: att.roundKills || 1,
          thruSmoke: kfSmoke,
          wall: wb,
          noscope: kfNoscope,
          air: kfAir,
        });
      }
      const streaks = { 2: ['双杀 · DOUBLE KILL', hs ? '爆头终结' : '连续击杀'], 3: ['三杀 · TRIPLE KILL', '手感火热！'], 4: ['四杀 · QUADRA KILL', '势不可挡！'], 5: ['五杀 · ACE！', '全场最佳表现'] };
      const st = streaks[att.roundKills];
      if (st && md.phase === 'live' && !this.over) HUD.center(st[0], 'win-' + att.team.toLowerCase(), 1.8, st[1]);
    }
    if (enemyKill && typeof KillcamMVP !== 'undefined' && KillcamMVP.onKill) {
      KillcamMVP.onKill(this, {
        killer: att,
        victim: v,
        weaponId: def && def.id,
        weaponName: def && def.name,
        hs: !!hs,
        wall: wb,
        smoke: kfSmoke,
        noscope: kfNoscope,
        air: kfAir,
        blind: kfBlind,
        isMelee,
        isHE: !!(def && def.id === 'he'),
        isZombieMode: !!(md && md.id === 'zombie'),
      });
    }
    if (enemyKill && typeof FunModes !== 'undefined' && FunModes.onKillMutators) {
      FunModes.onKillMutators(this, v, att, hs);
    }
    // 先广播：加入者要在武器掉落之前用同一个姿态生成布娃娃
    if (this.net) {
      this.emit({
        ...stamp, lastRound, t: 'kill', victimSeq: v.spawnSeq & 255, v: v.id, k: att ? att.id : 0, w: def ? def.name : '坠落', wid: def && def.id ? def.id : '',
        hs: hs ? 1 : 0, wb: wb ? 1 : 0, smk: kfSmoke ? 1 : 0, ns: kfNoscope ? 1 : 0, air: kfAir ? 1 : 0, bld: kfBlind ? 1 : 0,
        tk: isThrowingKnife ? 1 : 0,
        as: assister ? assister.id : 0, fa: flashAssist ? 1 : 0,
        dir: dir ? _nv(dir) : null, g: group,
      });
    }
    // 掉落
    if (v.inv.primary) v.lastPrimary = v.inv.primary.id;
    const drop = v.inv.primary || v.inv.secondary;
    if (drop && md.id !== 'range' && md.id !== 'armsrace') { this.dropWeapon(v, drop); if (drop === v.inv.primary) v.inv.primary = null; else v.inv.secondary = null; }
    if (v.inv.c4) { v.inv.c4 = false; md.dropBomb && md.dropBomb(v); }
    this.makeRagdoll(v, dir, group, hs);
    if (v.brain) {
      if (typeof v.brain.onKilled === 'function') v.brain.onKilled();
      v.brain.reset();
    }
    if (v.isPlayer) this.playerDied(att && att !== v ? att : null, def ? def.name : '', hs, wb, def ? def.id : '');
    if (md && typeof md.onKill === 'function') md.onKill(v, att, hs, isMelee);
  }
  // 布娃娃（房主和加入者共用，统一低重力参数）
  makeRagdoll(v, dir, group, hs) {
    const h = v.model;
    if (!h || h.ragdoll) return;
    if (this._hiddenSpec === v) this._hiddenSpec = null;
    if (h.layer === 2) { h.layer = 0; h.root.traverse((o) => o.layers.set(0)); }
    const imp = (dir ? dir.clone() : new THREE.Vector3()).multiplyScalar(group === 'head' ? 5.2 : 3.6 + Math.random() * 1.2).add(_g1.set(0, 1.0, 0));
    if (group === 'fall') imp.set(0, 0, 0);
    h.root.visible = true;
    const rGrav = -PHYS.gravity * ((this.opts && this.opts.lowGrav) ? 0.48 : 1);
    h.ragdoll = new Ragdoll(h, this.scene, this.world, v.vel, imp, group, rGrav);
    this.ragdolls.push(h.ragdoll);
    if (this.ragdolls.length > 14) { const r = this.ragdolls.shift(); r.dispose(); }
    if (hs || Math.random() < 0.4) this.later(1.2, () => { if (!v.alive && h.ragdoll) Effects.bloodPool(h.ragdoll.p[1]); });
  }
  formatDeathHeader(h = this.deathHeader) {
    if (!h || !h.killerName) return '你阵亡了';
    const cls = h.killerTeam === 'T' ? 'cT' : 'cCT';
    return `被 <span class="${cls}">${safeEsc(h.killerName)}</span> 使用 ${safeEsc(h.weapon || '')} 击杀${h.hs ? '（爆头）' : ''}${h.wall ? '（穿墙）' : ''}`;
  }
  showDeathHeader(respawnNote) {
    if (!this.deathHeader) this.deathHeader = { killerName: '', killerTeam: '', weapon: '', hs: false, wall: false, remainingHp: 0, respawnNote: '' };
    if (respawnNote !== undefined) this.deathHeader.respawnNote = respawnNote;
    const h = this.deathHeader;
    const parts = [];
    if (h.killerName) parts.push(`对方剩余生命 ${Math.max(0, Math.ceil(h.remainingHp || 0))}`);
    if (h.respawnNote) parts.push(h.respawnNote);
    HUD.showDeath(this.formatDeathHeader(h), parts.join(' · '));
  }
  // 本机玩家阵亡：死亡视角 + Killcam 提示
  playerDied(killer, wname, hs, wall, wid) {
    const v = this.player;
    this.deathT = 0; this.killer = killer;
    this.deathYaw = v.yaw; this.deathPitch = -0.42; this.deathEye = v.eyePos(new THREE.Vector3()); this.deathQuat = this.camera.quaternion.clone();
    this.deathHeader = {
      killerName: killer ? killer.name : '',
      killerTeam: killer ? killer.team : '',
      weapon: wname || '',
      hs: !!hs,
      wall: !!wall,
      remainingHp: killer ? Math.max(0, killer.hp) : 0,
      respawnNote: '',
    };
    this.showDeathHeader();
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.onPlayerDeath) {
      KillcamMVP.onPlayerDeath(this, killer, wname, wid || '', hs, wall);
    }
    Sound.stopAll();
  }

  // ---------------- 掉落物 ----------------
  // 掉落事件与重连快照共用格式。保留空弹匣、额外备弹和连发开关。
  encodeDrop(d) {
    const round = Number.isSafeInteger(d.round) && d.round >= 0 ? d.round : (this.mode?.round || 0);
    const out = {
      n: d.nid, w: d.c4 ? 'c4' : d.inst.id, c4: d.c4 ? 1 : 0,
      sk: d.c4 || typeof Skins === 'undefined' ? 0 : Skins.indexOf(d.skinId || 'default'),
      ammo: d.c4 ? undefined : [d.inst.mag, d.inst.reserve, d.inst.burst ? 1 : 0, d.inst.leverCycleLeft > 0 ? _r3(d.inst.leverCycleLeft) : 0],
      p: _nv(d.pos), v: _nv(d.vel), ry: _r3(d.ry || 0), sp: _r3(d.spin || 0),
      rest: d.rest ? 1 : 0, owner: d.owner?.id, age: _r3(d.t || 0),
      round,
    };
    if (!d.c4 && typeof d.nameTag === 'string' && d.nameTag) out.nt = d.nameTag.slice(0, 20);
    if (Number.isSafeInteger(d.dropVer) && d.dropVer >= 0) out.dropVer = d.dropVer;
    return out;
  }
  restoreDrop(d, snapshot = false, snapMeta = null) {
    if (!d || !Array.isArray(d.p) || d.p.length < 3 || !d.p.slice(0, 3).every(Number.isFinite)) return false;
    const isC4 = !!d.c4 || d.w === 'c4';
    if (!isC4 && (typeof d.w !== 'string' || !Object.prototype.hasOwnProperty.call(WEAPONS, d.w))) return false;
    this._ensureDropSyncState();
    const hasId = Number.isSafeInteger(d.n);
    const rawRound = d.round !== undefined ? d.round : (snapMeta && snapMeta.round !== undefined ? snapMeta.round : null);
    const dRound = Number.isSafeInteger(rawRound) && rawRound >= 0 ? rawRound : null;
    const dVer = Number.isSafeInteger(d.dropVer) && d.dropVer >= 0 ? d.dropVer : null;
    if (dRound != null) {
      if (!this.beginDropRound(dRound)) return false;
    }
    const existing = hasId ? (this.drops.find((x) => x && x.nid === d.n) || null) : null;
    if (existing) {
      if (!snapshot || existing.c4 !== isC4 || (!isC4 && existing.inst.id !== d.w)) return false;
      const inst = existing.inst;
      let ammoKnown = false;
      if (inst && Array.isArray(d.ammo)) {
        const [mag, reserve, burst, leverRem] = d.ammo;
        if (Number.isSafeInteger(mag) && mag >= 0 && mag <= inst.def.mag) inst.mag = mag;
        if (Number.isSafeInteger(reserve) && reserve >= 0 && reserve <= 65535) inst.reserve = reserve;
        ammoKnown = Number.isSafeInteger(mag) && mag === inst.mag && mag >= 0 && mag <= inst.def.mag &&
          Number.isSafeInteger(reserve) && reserve === inst.reserve && reserve >= 0 && reserve <= 65535;
        if (burst === 0 || burst === 1) inst.burst = !!burst && !!inst.def.burstMode;
        if (Number.isFinite(Number(leverRem)) && Number(leverRem) > 0) inst.leverCycleLeft = Number(leverRem);
      }
      existing.ammoKnown = ammoKnown;
      if (!existing.rest && d.rest) {
        _vn(d.p, existing.pos);
        if (existing.vel && typeof existing.vel.set === 'function') existing.vel.set(0, 0, 0);
        existing.rest = true;
        if (existing.mesh && existing.mesh.position && typeof existing.mesh.position.copy === 'function') {
          existing.mesh.position.copy(existing.pos);
        }
      }
      if (dRound != null) existing.round = dRound;
      if (dVer != null && (!Number.isSafeInteger(existing.dropVer) || dVer > existing.dropVer)) existing.dropVer = dVer;
      if (hasId) this.net?.drops?.set?.(d.n, existing);
      return true;
    }

    const effRound = dRound != null ? dRound : this._dropRound;
    if (hasId && this._removedDrops.has(d.n)) {
      const rec = this._removedDrops.get(d.n);
      if (dRound == null || dRound <= rec.round) {
        if (!snapshot) return false;
        const snapVer = snapMeta && Number.isSafeInteger(snapMeta.dropVer) ? snapMeta.dropVer : null;
        if (rec.dropVer === Infinity || rec.dropVer == null || snapVer == null || rec.dropVer >= snapVer) {
          return false;
        }
      }
    }
    if (!snapshot) {
      if (hasId && this._dropFullSeq > 0 && d.n <= this._dropFullSeq) return false;
      if (!this._dropFullHasSeq && this._dropFullVer >= 0 && dVer != null && dVer <= this._dropFullVer) return false;
    }

    if (!snapshot && dVer != null && dVer > this._dropEventVer) this._dropEventVer = dVer;
    const inst = isC4 ? null : new WeaponInst(d.w);
    let ammoKnown = false;
    if (inst && Array.isArray(d.ammo)) {
      const [mag, reserve, burst, leverRem] = d.ammo;
      if (Number.isSafeInteger(mag) && mag >= 0 && mag <= inst.def.mag) inst.mag = mag;
      if (Number.isSafeInteger(reserve) && reserve >= 0 && reserve <= 65535) inst.reserve = reserve;
      ammoKnown = Number.isSafeInteger(mag) && mag === inst.mag && mag >= 0 && mag <= inst.def.mag &&
        Number.isSafeInteger(reserve) && reserve === inst.reserve && reserve >= 0 && reserve <= 65535;
      if (burst === 0 || burst === 1) inst.burst = !!burst && !!inst.def.burstMode;
      if (Number.isFinite(Number(leverRem)) && Number(leverRem) > 0) inst.leverCycleLeft = Number(leverRem);
    }
    const skinId = !isC4 && typeof Skins !== 'undefined' && d.sk != null ? Skins.byIndex(d.sk) : 'default';
    let safeNt = '';
    if (!isC4 && typeof d.nt === 'string' && d.nt) {
      if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.validateNameTag === 'function') {
        const vr = CosmeticsV9.validateNameTag(d.nt);
        if (vr && vr.ok) safeNt = vr.text;
      } else {
        safeNt = d.nt.trim().slice(0, 20);
      }
    }
    if (inst && safeNt) {
      inst.customNameTag = safeNt;
      if (d.owner != null) inst.foreignOwnerId = d.owner;
    }
    const mesh = Models.thirdPerson(isC4 ? 'c4' : d.w, skinId).group;
    const vel = new THREE.Vector3();
    if (Array.isArray(d.v) && d.v.length >= 3 && d.v.slice(0, 3).every(Number.isFinite)) _vn(d.v, vel);
    const drop = {
      inst, ammoKnown, skinId, nameTag: safeNt, c4: isC4, mesh, pos: _vn(d.p), vel,
      ry: Number.isFinite(d.ry) ? d.ry : 0, spin: Number.isFinite(d.sp) ? d.sp : 0,
      rest: !!d.rest, t: Number.isFinite(d.age) ? Math.max(0, d.age) : 0,
      owner: this.net?.byId?.get(d.owner) || null, nid: d.n,
      round: effRound,
      ...(dVer != null ? { dropVer: dVer } : {}),
    };
    mesh.position.copy(drop.pos);
    if (this.scene && typeof this.scene.add === 'function') this.scene.add(mesh);
    this.drops.push(drop);
    if (hasId) this.net?.drops?.set?.(d.n, drop);
    return true;
  }
  dropWeapon(a, inst, isC4, dirOverride) {
    const skId = (!isC4 && a.skinOf) ? a.skinOf(inst.id) : 'default';
    let nameTag = '';
    if (!isC4 && inst) {
      if (typeof inst.customNameTag === 'string' && inst.customNameTag) {
        nameTag = inst.customNameTag;
      } else if (a && a.isPlayer && typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.getWeaponNameTag === 'function') {
        nameTag = CosmeticsV9.getWeaponNameTag(inst.id) || '';
      } else if (a && a.remoteNameTags && typeof a.remoteNameTags[inst.id] === 'string') {
        nameTag = a.remoteNameTags[inst.id];
      }
      if (nameTag && typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.validateNameTag === 'function') {
        const vr = CosmeticsV9.validateNameTag(nameTag);
        nameTag = (vr && vr.ok) ? vr.text : '';
      }
      if (nameTag) inst.customNameTag = nameTag;
      if (a && a.id != null && !inst.foreignOwnerId) inst.foreignOwnerId = a.id;
    }
    const mdl = Models.thirdPerson(isC4 ? 'c4' : inst.id, skId);
    this.scene.add(mdl.group);
    const eye = a.eyePos(new THREE.Vector3());
    const f = dirOverride ? dirOverride.clone().normalize() : a.forward(new THREE.Vector3());
    const d = {
      inst, skinId: skId, nameTag, c4: !!isC4, mesh: mdl.group,
      pos: eye.clone().addScaledVector(f, 0.35).add(_g1.set(0, -0.35, 0)),
      vel: f.multiplyScalar(a.alive ? (dirOverride ? 5.2 : 4.2) : 0.8).add(a.vel),
      ry: Math.random() * 6.28, spin: rand(4, 9), rest: false, t: 0, owner: a,
    };
    if (this.world.pointSolid(d.pos.x, d.pos.y, d.pos.z)) d.pos.copy(a.pos).add(_g1.set(0, 0.5, 0));
    d.nid = this._dropSeq = (this._dropSeq || 0) + 1;
    d.round = (this.mode && Number.isSafeInteger(this.mode.round) && this.mode.round >= 0) ? this.mode.round : 0;
    d.dropVer = this._dropVer = (this._dropVer || 0) + 1;
    this._dropRound = Math.max(Number.isSafeInteger(this._dropRound) ? this._dropRound : 0, d.round);
    this.drops.push(d);
    this.emit({ t: 'drop', ...this.encodeDrop(d) });
    if (this.drops.length > 22) { const i = this.drops.findIndex((x) => !x.c4); if (i >= 0) this.removeDrop(i); }
    return d;
  }
  dropActive(a) {
    if (!a.alive || (this.mode && this.mode.id === 'armsrace')) return;
    if (a.slot === 'primary' && a.inv.primary) { this.dropWeapon(a, a.inv.primary); a.inv.primary = null; }
    else if (a.slot === 'secondary' && a.inv.secondary) { this.dropWeapon(a, a.inv.secondary); a.inv.secondary = null; }
    else if (a.slot === 'c4' && a.inv.c4) { a.inv.c4 = false; this.mode.dropBomb && this.mode.dropBomb(a, true); }
    else return;
    a.weapon = null; a.switchTo(a.bestSlot());
  }
  dropInReach(a, d) {
    if (d.owner === a && d.t < 2.5) return false;
    const dx = d.pos.x - a.pos.x, dz = d.pos.z - a.pos.z;
    if (dx * dx + dz * dz > 1.1 * 1.1 || Math.abs(d.pos.y - a.pos.y - 0.3) > 1.2) return false;
    const eye = a.eyePos(_g1);
    return this.world.clear(eye.x, eye.y, eye.z, d.pos.x, d.pos.y + 0.04, d.pos.z);
  }
  pickupSlot(a, d) {
    if (!d.inst || a.isZombie || a.planting || a.defusing || a.nadeHold || a.throwAt) return null;
    if (this.mode && typeof this.mode.canPickupDrop === 'function' && !this.mode.canPickupDrop(a, d)) return null;
    if (this.mode && typeof this.mode.isWeaponAllowed === 'function' && !this.mode.isWeaponAllowed(d.inst.id)) return null;
    const def = d.inst.def;
    if (def.slot === 2) return 'secondary';
    if (def.slot !== 1 || this.mut.pistol || (this.mut.sniper && def.type !== 'sniper') ||
        (this.mut.scout && def.id !== 'ssg08')) return null;
    return 'primary';
  }
  plantSiteAt(a) {
    const md = this.mode;
    if (!a.onGround || a.team !== 'T' || !a.inv.c4 || !this.map || !md || md.id === 'retake') return null;
    const site = this.map.inSite(a.pos);
    return site && (md.canPlant ? md.canPlant(a, site) :
      md.phase === 'live' && md.bomb && !md.bomb.planted && (!md.lockedSite || site === md.lockedSite)) ? site : null;
  }
  hasSwappableDropNear(a) {
    if (!a || !a.alive || a.canBecomeHero || this.plantSiteAt(a)) return null;
    let best = null, bd = Infinity;
    for (const d of this.drops) {
      const slot = this.pickupSlot(a, d);
      if (!slot || !a.inv[slot] || a.inv[slot].id === d.inst.id) continue;
      const dx = d.pos.x - a.pos.x, dz = d.pos.z - a.pos.z, d2 = dx * dx + dz * dz;
      if (d2 <= bd && this.dropInReach(a, d)) { bd = d2; best = d; }
    }
    return best;
  }
  hasAnyPickupDropNear(a) {
    if (!a || !a.alive || a.canBecomeHero || this.plantSiteAt(a)) return null;
    let best = null, bd = Infinity;
    for (const d of this.drops) {
      const slot = this.pickupSlot(a, d);
      if (!slot) continue;
      if (a.inv[slot] && a.inv[slot].id === d.inst.id) continue;
      const dx = d.pos.x - a.pos.x, dz = d.pos.z - a.pos.z, d2 = dx * dx + dz * dz;
      if (d2 <= bd && this.dropInReach(a, d)) { bd = d2; best = d; }
    }
    return best;
  }
  updateDrops(dt) {
    const gMul = (this.opts && this.opts.lowGrav) ? 0.48 : 1;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.t += dt;
      if (!d.rest) {
        d.vel.y -= 15 * gMul * dt;
        d.pos.addScaledVector(d.vel, dt);
        const top = this.world.surfaceTop(d.pos.x, d.pos.z, d.pos.y + 0.4);
        if (d.pos.y < top + 0.04) { d.pos.y = top + 0.04; d.vel.set(0, 0, 0); d.rest = true; }
        if (this.world.pointSolid(d.pos.x, d.pos.y, d.pos.z)) { d.vel.x *= -0.3; d.vel.z *= -0.3; d.pos.addScaledVector(d.vel, dt * 3); }
        d.ry += d.spin * dt;
      }
      d.mesh.position.copy(d.pos);
      d.mesh.rotation.set(0, d.ry, d.rest ? Math.PI / 2 : d.t * 6, 'YXZ');
      if (d.c4) d.mesh.rotation.set(0, d.ry, 0);
    }
    // 拾取（只在房主 / 单机结算）
    if (this.client) return;
    for (const a of this.actors) {
      if (!a.alive || a.mirror || a.disconnected) continue;
      if (!this.drops.length) break;
      // 安包/拆弹进行中或按住交互 C4 时，绝不触发地面武器自动/手动拾取以免打断安拆包
      const usingBomb = a.planting || a.defusing || ((a.cmd.use || a.cmd.usePressed) && (this.canDefuseAt(a) || this.plantSiteAt(a)));
      // E 先处理目标交互（主动按 E 无论路过偏好为何，一律立即装备！）
      const manualDrop = !usingBomb && (a.isPlayer || a.remote) && a.cmd.usePressed && this.hasAnyPickupDropNear(a);
      if (manualDrop) {
        this.take(a, manualDrop, this.drops.indexOf(manualDrop), { manual: true });
        a.cmd.usePressed = false;
        continue;
      }
      for (let i = this.drops.length - 1; i >= 0; i--) {
        const d = this.drops[i];
        if (d.c4) {
          if (!a.planting && !a.defusing && a.team === 'T' && this.mode.pickupBomb && this.dropInReach(a, d)) { this.mode.pickupBomb(a); this.removeDrop(i); }
          continue;
        }
        const slot = this.pickupSlot(a, d);
        if (!usingBomb && slot && !a.inv[slot] && this.dropInReach(a, d)) this.take(a, d, i, { manual: false });
      }
    }
  }
  _emitPickupConfirm(a, info) {
    if (!a || !info) return null;
    const built = (typeof QolTactics !== 'undefined' && QolTactics.PickupToast)
      ? QolTactics.PickupToast.build(info)
      : info;
    if (a.isPlayer) {
      if (this._pickupDeduper && built.eventId > 0 && !this._pickupDeduper.accept(built.eventId)) return null;
      this.lastPickupConfirm = built;
      if (typeof HUD !== 'undefined' && typeof HUD.showPickupToast === 'function') {
        HUD.showPickupToast(built);
      }
    } else if (a.remote) {
      const skIdx = typeof Skins !== 'undefined' && Skins.indexOf ? Skins.indexOf(built.skinId) : 0;
      a.events.push({
        t: 'pickup_ok',
        eid: built.eventId,
        did: built.dropId,
        wid: built.wid,
        sk: built.skinId,
        ski: skIdx,
        slot: built.slot,
        sw: built.swappedFrom || '',
        mag: built.ammoKnown ? built.mag : null,
        res: built.ammoKnown ? built.reserve : null,
        ak: built.ammoKnown ? 1 : 0,
        eq: built.equipped ? 1 : 0,
      });
    }
    return built;
  }
  handleRemotePickupConfirm(ev) {
    if (!ev || !this.player) return null;
    const eid = Number.isSafeInteger(ev.eid) ? ev.eid : 0;
    if (this._pickupDeduper && eid > 0 && !this._pickupDeduper.accept(eid)) return null;
    const rawSkin = typeof ev.sk === 'string' && ev.sk
      ? ev.sk
      : (typeof Skins !== 'undefined' && ev.ski != null ? Skins.byIndex(ev.ski) : 'default');
    const built = (typeof QolTactics !== 'undefined' && QolTactics.PickupToast)
      ? QolTactics.PickupToast.build({
        eventId: eid,
        dropId: Number.isSafeInteger(ev.did) ? ev.did : null,
        wid: ev.wid || '',
        skinId: rawSkin,
        slot: ev.slot === 'secondary' ? 'secondary' : 'primary',
        swappedFrom: ev.sw || null,
        ammoKnown: ev.ak !== 0 && Number.isSafeInteger(ev.mag) && Number.isSafeInteger(ev.res),
        mag: ev.mag,
        reserve: ev.res,
        equipped: ev.eq !== 0,
        t: this.time,
      })
      : {
        eventId: eid,
        dropId: ev.did,
        wid: ev.wid || '',
        name: (WEAPONS[ev.wid] && WEAPONS[ev.wid].name) || ev.wid || '',
        skinId: rawSkin,
        skinName: '原厂战术',
        slot: ev.slot === 'secondary' ? 'secondary' : 'primary',
        swappedFrom: ev.sw || null,
        ammoKnown: ev.ak !== 0,
        mag: ev.mag,
        reserve: ev.res,
        equipped: ev.eq !== 0,
        t: this.time,
      };
    this.lastPickupConfirm = built;
    if (typeof HUD !== 'undefined' && typeof HUD.showPickupToast === 'function') {
      HUD.showPickupToast(built);
    }
    return built;
  }
  take(a, d, i, opts) {
    const slot = this.pickupSlot(a, d);
    if (!slot || this.drops[i] !== d) return false;
    const manual = !!(opts && opts.manual);
    const old = a.inv[slot];
    const hadPrimary = !!a.inv.primary;
    const dropId = d.nid;
    const dropSkinId = d.skinId || 'default';
    const inst = d.inst;
    // C02: 保留掉落武器附带的纯文本铭牌在实例上；拾取他人武器绝不写入本地玩家的个人收藏！
    if (inst && typeof d.nameTag === 'string' && d.nameTag) {
      inst.customNameTag = d.nameTag;
    }
    if (inst && d.owner && d.owner !== a) {
      inst.foreignOwnerId = d.owner.id;
      inst.isForeignPickup = true;
    }
    const ammoKnown = d.ammoKnown !== false && Number.isSafeInteger(inst.mag) && Number.isSafeInteger(inst.reserve);
    // 先移除目标再丢旧枪，避免达到 22 件上限时回收掉落物导致下标错位。
    this.removeDrop(i);
    if (old) this.dropWeapon(a, old);
    a.inv[slot] = inst;
    a.sfx('magin', 0.4);

    // Q01: 路过拾取按各玩家独立偏好决定是否自动切出；主动按 E (manual) 或同槽替换当前手持枪时必须切换实例
    const prefMode = this.getActorPickupMode(a);
    const replacingActiveSlot = !!(old && a.slot === slot);
    const shouldEquip = manual || replacingActiveSlot || (typeof QolTactics !== 'undefined'
      ? QolTactics.shouldAutoEquip({ mode: prefMode, slot, hadPrimary, manual, def: inst.def })
      : true);
    if (shouldEquip) {
      // 同槽位也必须切换实例，清除旧枪的开镜、连发、换弹和后坐状态。
      a.switchTo(slot);
    }

    // Q05: 仅在拾取确认成功后触发一次拾取确认 Toast（绝不在地面候选悬停或重连快照重复触发）
    const eventId = ++this._pickupConfirmSeq;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        type: old ? 'swap' : 'pickup',
        absTime: this.time,
        actorId: a.id,
        actorName: a.name,
        team: a.team,
        pos: a.pos,
        weaponId: inst.id,
        weaponName: inst.def ? inst.def.name : inst.id,
        visibleToTeams: [a.team],
      });
    }
    this._emitPickupConfirm(a, {
      eventId,
      dropId,
      wid: inst.id,
      name: inst.def ? inst.def.name : inst.id,
      skinId: dropSkinId,
      slot,
      swappedFrom: old ? old.id : null,
      ammoKnown,
      mag: ammoKnown ? inst.mag : null,
      reserve: ammoKnown ? inst.reserve : null,
      equipped: shouldEquip,
      t: this.time,
    });

    if (this.net?.forceStateSync) this.net.forceStateSync();
    return true;
  }
  removeDrop(i) {
    const d = this.drops[i];
    if (!d) return;
    const round = (this.mode && Number.isSafeInteger(this.mode.round) && this.mode.round >= 0) ? this.mode.round : 0;
    this._dropVer = (this._dropVer || 0) + 1;
    this.emit({ t: 'undrop', n: d.nid, round, dropVer: this._dropVer });
    if (d.mesh && this.scene && typeof this.scene.remove === 'function') this.scene.remove(d.mesh);
    disposeObj(d.mesh);
    this.drops.splice(i, 1);
    if (d.nid != null) {
      this.net?.drops?.delete?.(d.nid);
      this._clearDropContextTarget(d.nid);
      this._removeWeaponPingsForDrop(d.nid);
    }
  }

  // ---------------- 投掷物 / 火焰 / 诱饵弹 / 战术标点 / 无线电 ----------------
  canSpawnGrenade(owner) {
    // M06 无限投掷娱乐规则：严格执行同屏活跃投掷物上限（<= 12）与单人冷却，绝不破坏 V8 互斥规则
    const infNadesOn = !!(this.opts && this.opts.infiniteNades) || !!(this.mode && this.mode.sameLoadout && this.mode.sameLoadout.infiniteNades);
    if (!this.client && infNadesOn) {
      const maxLim = (typeof ModesV9 !== 'undefined' && ModesV9.MAX_ACTIVE_NADES) || 12;
      const cap = clamp(Number(this.opts && this.opts.maxActiveNades) || maxLim, 1, maxLim);
      if (this.grenades.length >= cap) return false;
      if (typeof ModesV9 !== 'undefined' && typeof ModesV9.canSpawnInfiniteNade === 'function') {
        const chk = ModesV9.canSpawnInfiniteNade(this.grenades.length, owner, this.time, cap);
        if (chk === false || (chk && (chk.allowed === false || chk.ok === false))) return false;
      }
    }
    return true;
  }
  spawnGrenade(id, pos, vel, owner, opts) {
    // M06 无限投掷娱乐规则：严格执行同屏活跃投掷物上限（<= 12）与单人冷却，绝不破坏 V8 互斥规则
    const infNadesOn = !!(this.opts && this.opts.infiniteNades) || !!(this.mode && this.mode.sameLoadout && this.mode.sameLoadout.infiniteNades);
    if (!this.client && infNadesOn) {
      if (!this.canSpawnGrenade(owner)) return null;
      if (typeof ModesV9 !== 'undefined' && typeof ModesV9.recordInfiniteNadeThrow === 'function') {
        ModesV9.recordInfiniteNadeThrow(owner, this.time);
      }
    }
    const reqUid = opts && typeof opts === 'object' && typeof opts.uid === 'string' && opts.uid.trim()
      ? opts.uid.trim()
      : (opts && typeof opts === 'object' && typeof opts.id === 'string' && opts.id.trim() ? opts.id.trim() : '');
    const utilId = reqUid || ((typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility)
      ? window.RoundReplay.Utility.nextInstanceId(id)
      : (id + '_' + (++this.combatSeq)));
    if (!this.client) {
      this.emit({ t: 'nade', id, p: _nv(pos), v: _nv(vel), a: owner ? owner.id : 0, uid: utilId });
    }
    const mdl = Models.thirdPerson(id);
    this.scene.add(mdl.group);
    let fakeWeapon = 'ak47';
    if (id === 'decoy' && owner) {
      fakeWeapon = (owner.inv && owner.inv.primary && owner.inv.primary.id)
        || (owner.inv && owner.inv.secondary && owner.inv.secondary.id)
        || (owner.team === 'T' ? 'ak47' : 'm4a4');
    }
    const gObj = {
      id, utilId, pos: pos.clone(), vel: vel.clone(), owner, fakeWeapon,
      t: 0, mesh: mdl.group, rest: false, shatter: false, still: 0,
      spin: new THREE.Vector3(rand(-12, 12), rand(-12, 12), rand(-12, 12)), done: false,
    };
    this.grenades.push(gObj);
    // R01: 记录投掷物出手事件
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        type: 'nade_throw',
        absTime: this.time,
        actorId: owner ? owner.id : '',
        actorName: owner ? owner.name : '',
        team: owner ? owner.team : '',
        pos,
        nadeType: id,
        visibleToTeams: owner ? [owner.team] : [],
      });
    }
    // T04 / T05: 练习模式投掷书签与跟随小窗追踪（严格仅限练习模式）
    if (
      owner && owner.isPlayer &&
      typeof window !== 'undefined' && window.NadeTrainer &&
      typeof window.NadeTrainer.isPracticeAllowed === 'function' &&
      window.NadeTrainer.isPracticeAllowed(this)
    ) {
      const mapId = (this.map && this.map.id) || (this.opts && this.opts.map) || 'dust';
      const mapVer = typeof window.NadeTrainer.getMapVersion === 'function' ? window.NadeTrainer.getMapVersion(this.map || mapId) : 'v1';
      if (typeof window.NadeTrainer.onThrow === 'function') {
        const tid = window.NadeTrainer.onThrow({ id, pos: pos.clone(), vel: vel.clone(), player: owner, mapId, mapVersion: mapVer, game: this, grenade: gObj });
        if (tid && !gObj._practiceThrowId) gObj._practiceThrowId = tid;
      } else if (typeof window.NadeTrainer.beginThrow === 'function') {
        const tid = window.NadeTrainer.beginThrow({
          throwId: utilId,
          nadeType: id === 'molotov' ? 'molly' : id,
          mapId,
          startPos: pos.clone(),
          startVel: vel.clone(),
          modeId: this.mode && this.mode.id,
          game: this,
        });
        gObj._practiceThrowId = tid || utilId;
      }
    }
  }
  updateGrenades(dt) {
    const W = this.world;
    const gMul = (this.opts && this.opts.lowGrav) ? 0.48 : 1;
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.t += dt;
      if (!g.rest) {
        g.vel.y -= 0.4 * PHYS.gravity * gMul * dt;
        let remaining = dt;
        for (let k = 0; k < 3 && remaining > 0; k++) {
          const sp = g.vel.length(); if (sp < 1e-4) break;
          const step = sp * remaining;
          const h = W.raycast(g.pos.x, g.pos.y, g.pos.z, g.vel.x / sp, g.vel.y / sp, g.vel.z / sp, step + 0.05, this._rh);
          if (!h || h.t > step) { g.pos.addScaledVector(g.vel, remaining); break; }
          const tt = Math.max(0, h.t - 0.04);
          g.pos.addScaledVector(g.vel, tt / sp);
          remaining -= tt / sp;
          const n = _g1.set(h.nx, h.ny, h.nz);
          if (g.id === 'molotov' && n.y > 0.55) {
            g.rest = true; g.shatter = true; g.vel.set(0, 0, 0); break;
          }
          const vn = g.vel.dot(n);
          g.vel.addScaledVector(n, -1.45 * vn);
          g.vel.multiplyScalar(0.72);
          if (Math.abs(vn) > 1.5) this.playAt(g.id === 'decoy' ? 'decoy' : 'bounce', g.pos, { vol: clamp(Math.abs(vn) / 10, 0.1, 0.6), ref: 2, rate: 1.0, maxDist: 30, net: false });
          if (g._practiceThrowId && typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.recordBounce === 'function') {
            window.NadeTrainer.recordBounce(g._practiceThrowId, g.pos, n, g.t);
          }
          if (n.y > 0.7 && g.vel.length() < 0.6) { g.rest = true; g.vel.set(0, 0, 0); break; }
          g.spin.multiplyScalar(0.6);
        }
        if (g.mesh && g.spin) { g.mesh.rotation.x += g.spin.x * dt; g.mesh.rotation.y += g.spin.y * dt; g.mesh.rotation.z += g.spin.z * dt; }
        if (W.pointSolid(g.pos.x, g.pos.y, g.pos.z)) { const top = W.surfaceTop(g.pos.x, g.pos.z, g.pos.y + 0.5); if (isFinite(top)) g.pos.y = top + 0.04; }
      }
      if (g.mesh) g.mesh.position.copy(g.pos);
      if (g._practiceThrowId && !g.done && typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.recordStep === 'function') {
        window.NadeTrainer.recordStep(g._practiceThrowId, g.pos, g.vel, g.t);
      }
      if (g.rest) g.still += dt;
      let det = false;
      if (g.id === 'molotov') {
        if (g.shatter) {
          det = true;
        } else if (g.t >= 2.2) {
          // 空中超时：仅距离实心地面 <= 0.9m 才点燃，否则空中熄灭雾化（禁止瞬移 10m 落地起火）
          const top = W.surfaceTop(g.pos.x, g.pos.z, g.pos.y + 0.35);
          if (isFinite(top) && g.pos.y - top >= -0.25 && g.pos.y - top <= 0.9) {
            g.pos.y = top + 0.04;
            det = true;
          } else {
            g.done = true;
            if (g._practiceThrowId && typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.recordLanding === 'function') {
              window.NadeTrainer.recordLanding(g._practiceThrowId, g.pos, g.t, 'air_extinguish');
            }
            if (g.mesh) g.mesh.visible = false;
            if (Effects.steamPuff) Effects.steamPuff(g.pos, 1.2);
            this.playAt('fire_extinguish', g.pos, { vol: 0.6, ref: 4, maxDist: 25, net: false });
          }
        }
      } else if (g.id === 'he' || g.id === 'flash') {
        det = g.t >= 1.6;
      } else {
        det = (g.rest && g.still > 0.6) || g.t > 4;
      }
      if (det && !g.done) { g.done = true; this.detonate(g); }
      const keepMesh = (g.id === 'smoke' && g.t <= 4.5) || (g.id === 'decoy' && this.client && g.t <= 16.5);
      if (g.done && !keepMesh) {
        if (g.mesh) { this.scene.remove(g.mesh); disposeObj(g.mesh); }
        this.grenades.splice(i, 1);
      }
    }
  }
  // v5.0 高爆手雷（HE）胶囊体最近点伤害公式（供游戏与单元测试统一调用）
  static computeHeDamage(d) {
    if (!(d >= 0) || d > 8.0) return { baseDamage: 0, armorPen: 0.75, lethalCore: false };
    if (d <= 1.6) {
      return { baseDamage: 122, armorPen: 0.88, lethalCore: true };
    }
    const baseDamage = 110 * (1 - (d - 1.6) / 6.4);
    return { baseDamage: Math.max(0, baseDamage), armorPen: 0.75, lethalCore: false };
  }

  detonate(g) {
    const p = g.pos;
    if (g._practiceThrowId && typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.recordLanding === 'function') {
      window.NadeTrainer.recordLanding(g._practiceThrowId, p, g.t, 'detonate');
    }
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        type: 'nade_detonate',
        absTime: this.time,
        actorId: g.owner ? g.owner.id : '',
        actorName: g.owner ? g.owner.name : '',
        team: g.owner ? g.owner.team : '',
        pos: p,
        nadeType: g.id,
        visibleToTeams: ['CT', 'T'],
      });
    }
    if (g.id === 'he') {
      if (g.mesh) g.mesh.visible = false;
      Effects.explosion(p);
      this.playAt('explode', p, { vol: 1.7, ref: 11, roll: 0.78, rev: 0.65, net: false });
      // 冲击波同步震碎范围内可破坏玻璃与通风口 + F02 吊灯摆动 + F05 爆炸带起微小物
      if (!this.client && this.world && typeof this.world.damageBreakablesInRadius === 'function') {
        this.world.damageBreakablesInRadius(p, 7.5, 160);
      }
      if (this.world && typeof this.world.impulseChandeliersInRadius === 'function') {
        this.world.impulseChandeliersInRadius(p, 8.5, 9.0);
      }
      if (this.world && typeof this.world.onExplosionProps === 'function') {
        const movedProps = this.world.onExplosionProps(p, 8.5, 11.0, { decorOnly: !!this.client });
        if (movedProps && !this.client && this.net && this.net.host && typeof this.world.exportPropStates === 'function') {
          const st = this.world.exportPropStates();
          const rd = this._currentRound();
          if (st && st.length) this.emit({ t: 'props', list: st, rd, round: rd });
        }
      }
      // F06 HE 爆轰按统一时钟确定性驱散烟雾再回填（房主/加入端/Bot 100% 一致）
      if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.applyExplosionDisruption === 'function') {
        const disList = window.VolumetricUtil.applyExplosionDisruption({
          pos: p,
          radius: 4.8,
          now: this.time,
          openAt: this.time,
          peakDur: 1.45,
          refillDur: 1.25,
        });
        const rd = this._currentRound();
        for (let di = 0; di < disList.length; di++) {
          const dd = disList[di];
          if (typeof Effects !== 'undefined' && Effects.smokeDisrupt) Effects.smokeDisrupt(dd);
          if (!this.client && this.net && this.net.host) {
            this.emit({
              t: 'smoke_disrupt',
              smokeId: dd.smokeId,
              p: dd.p,
              r: dd.r,
              openAt: dd.openAt,
              openOffsetSec: dd.openOffsetSec != null ? dd.openOffsetSec : 0,
              peakDur: dd.peakDur,
              refillDur: dd.refillDur,
              rd,
              round: rd,
            });
          }
        }
      }
      for (const a of this.actors) {
        if (!a.alive || a.disconnected) continue;
        // 3D 最近点测距：从爆炸中心 p 到角色垂直胶囊段 [pos.y + 0.1, pos.y + hullH() - 0.1]
        const segY0 = a.pos.y + 0.1;
        const segY1 = a.pos.y + Math.max(0.25, a.hullH() - 0.1);
        const closestY = clamp(p.y, segY0, segY1);
        const d = Math.hypot(p.x - a.pos.x, p.y - closestY, p.z - a.pos.z);
        if (d > 8.0) continue;
        // 3 射线遮挡复核（脚踝 0.25m / 腰部 0.85m / 头部 1.45m 任一通视即全额生效，彻底杜绝小路沿吞雷）
        const oy = p.y + 0.12;
        const clearLow = this.world.clear(p.x, oy, p.z, a.pos.x, a.pos.y + 0.25, a.pos.z);
        const clearMid = clearLow || this.world.clear(p.x, oy, p.z, a.pos.x, a.pos.y + 0.85, a.pos.z);
        const clearHi = clearMid || this.world.clear(p.x, oy, p.z, a.pos.x, a.pos.y + 1.45, a.pos.z);
        if (!clearHi) continue;
        if (g.owner && a !== g.owner && !this.isEnemy(g.owner, a) && !this.opts.ff) continue;
        const { baseDamage, armorPen } = Game.computeHeDamage(d);
        if (baseDamage <= 0) continue;
        const hitY = clearMid ? a.pos.y + 0.85 : (clearLow ? a.pos.y + 0.25 : a.pos.y + 1.45);
        const hitPos = _g2.set(a.pos.x, hitY, a.pos.z);
        const blastDir = _g4.subVectors(hitPos, p);
        if (blastDir.lengthSq() < 1e-6) blastDir.set(0, 1, 0);
        else blastDir.normalize();
        // 短促冲击波减速与位移冲击
        a.velMod = Math.min(a.velMod, clamp(0.42 + (d / 8.0) * 0.36, 0.42, 0.82));
        if (!this.client) {
          const push = clamp((1 - d / 8.0) * 4.2, 0.4, 4.2);
          a.vel.x += blastDir.x * push;
          a.vel.z += blastDir.z * push;
          a.vel.y = Math.max(a.vel.y, push * 0.35);
        }
        const finalDmg = a === g.owner ? baseDamage * 0.65 : baseDamage;
        this.applyDamage(
          a,
          g.owner,
          finalDmg,
          'chest',
          { id: 'he', utilId: g.utilId, armorPen, type: 'grenade', name: '高爆手雷', killReward: 300, zombieKnockback: 4.2 },
          blastDir,
          hitPos,
          false,
        );
      }
      const dc = this.camera.position.distanceTo(p);
      this.shake = Math.max(this.shake, clamp(1.85 - dc / 12, 0, 1.45));
      if (dc < 9) {
        Sound.deafen(clamp(1 - dc / 9, 0.22, 0.78), 1.35);
      }
      if (dc < 16 && typeof Sound !== 'undefined' && typeof Sound.triggerExplosionTinnitus === 'function') {
        Sound.triggerExplosionTinnitus(dc, clamp(1 - dc / 16, 0.2, 1.0));
      }
      this.noise(g.owner, p, 48);
    } else if (g.id === 'flash') {
      if (g.mesh) g.mesh.visible = false;
      Effects.flashPop(p);
      this.playAt('flashbang', p, { vol: 1.4, ref: 8, roll: 0.8, rev: 0.5, net: false });
      for (const a of this.actors) {
        if (!a.alive || a.disconnected) continue;
        const eye = a.eyePos(_g2), d = eye.distanceTo(p);
        if (d > 32 || !this.world.clear(p.x, p.y + 0.1, p.z, eye.x, eye.y, eye.z) || Effects.smokeBlocks(p, eye, this.time)) continue;
        const f = a.forward(_g3), dir = _g4.subVectors(p, eye).normalize();
        const dot = f.dot(dir);
        const ang = dot > 0.6 ? 1 : dot > 0 ? 0.55 + dot * 0.75 : dot > -0.2 ? 0.36 + (dot + 0.2) * 0.95 : clamp(0.12 + (dot + 1.0) * 0.25, 0.12, 0.32);
        const dist = clamp(1.15 - d / 30, 0, 1);
        const dur = 4.6 * ang * dist;
        if (dur < 0.25) continue;
        // 记录闪光助攻来源 + R02 按道具实例去重的致盲人数与有效致盲时长
        if (g.owner && a !== g.owner) {
          const flashIsEnemy = this.isEnemy(g.owner, a);
          if (flashIsEnemy && dur >= 0.85) {
            a.lastFlashedBy = g.owner;
            a.lastFlashTime = this.time;
          }
          if (!this.client && typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility) {
            window.RoundReplay.Utility.recordFlash({
              utilId: g.utilId || ('flash_' + g.owner.id + '_' + Math.round(this.time * 10)),
              throwerId: g.owner.id,
              throwerName: g.owner.name,
              throwerTeam: g.owner.team,
              victimId: a.id,
              victimTeam: a.team,
              blindSec: dur,
              isEnemy: flashIsEnemy,
            });
            this._syncUtilityStats();
          }
        }
        if (a.isPlayer) {
          // 180° 背身防闪按 ang 等比缩放遮罩强度，不再固定 1.0 全白
          const peakAmt = dot < -0.2 ? clamp(ang * dist * 1.45, 0.18, 0.55) : clamp(0.55 + ang * dist * 0.65, 0.55, 1.0);
          this.flashHold = Math.max(this.flashHold, dot < -0.2 ? dur * 0.22 : dur * 0.55);
          this.flashAmt = Math.max(this.flashAmt, peakAmt);
          Sound.deafen(clamp(ang * dist, 0.15, 1), dur);
        } else {
          a.blind = Math.max(a.blind, dur);
          a.blindMax = Math.max(a.blindMax || 0, dur);
        }
      }
    } else if (g.id === 'smoke') {
      const smokeId = g.utilId || ('smk_' + (++this.combatSeq));
      const rd = this._currentRound();
      const sm = Effects.smoke(p, { id: smokeId, uid: smokeId, createdAt: this.time, life: 18, maxR: 3.6, world: this.world, round: rd, rd });
      this.playAt('smokepop', p, { vol: 1.0, ref: 4, net: false });
      if (!this.client) this.extinguishFiresAt(p, 4.4, g.owner, smokeId, sm && sm.vol);
    } else if (g.id === 'molotov') {
      if (g.mesh) g.mesh.visible = false;
      if (!this.client) this.spawnFire(p, g.owner, g.utilId);
    } else if (g.id === 'decoy') {
      this.playAt('decoy', p, { vol: 0.85, ref: 4, maxDist: 28, net: false });
      if (!this.client) {
        const mesh = g.mesh;
        g.mesh = null; // 移交模型给 decoys 生命周期管理
        this.decoys.push({
          pos: p.clone(),
          mesh,
          owner: g.owner,
          team: g.owner ? g.owner.team : 'T',
          weaponId: g.fakeWeapon || 'ak47',
          t: 0,
          life: 15.0,
          nextShotT: rand(0.45, 0.95),
          burstLeft: 0,
          burstTimer: 0,
          lastBlipT: -99,
        });
      }
    }
  }

  addDecoyBlip(pos, team) {
    if (!pos) return;
    this.decoyBlips.push({ pos: pos.clone(), team: team || 'T', t: this.time });
    if (this.decoyBlips.length > 16) this.decoyBlips.shift();
  }
  updateDecoys(dt) {
    for (let i = this.decoyBlips.length - 1; i >= 0; i--) {
      if (this.time - this.decoyBlips[i].t > 0.85) this.decoyBlips.splice(i, 1);
    }
    if (this.client) return;
    for (let i = this.decoys.length - 1; i >= 0; i--) {
      const d = this.decoys[i];
      d.t += dt;
      if (d.t >= d.life) {
        // 15s 结束后微小爆鸣（最高 5 点伤害）
        Effects.impact(d.pos, _g1.set(0, 1, 0), 'metal', _g2.set(0, -1, 0), true);
        this.playAt('decoy', d.pos, { vol: 1.0, ref: 6, maxDist: 32 });
        const decoyDef = { id: 'decoy', armorPen: 0.5, type: 'grenade', name: '诱饵弹', killReward: 300 };
        for (const a of this.actors) {
          if (!a.alive || a.disconnected) continue;
          const dist = a.pos.distanceTo(d.pos);
          if (dist <= 3.2) {
            const dmg = Math.max(1, Math.round(5 * (1 - dist / 3.2)));
            this.applyDamage(a, d.owner, dmg, 'chest', decoyDef, _g3.subVectors(a.pos, d.pos).normalize(), a.pos, false);
          }
        }
        if (d.mesh) { this.scene.remove(d.mesh); disposeObj(d.mesh); }
        this.decoys.splice(i, 1);
        continue;
      }
      const def = WEAPONS[d.weaponId] || WEAPONS.ak47;
      if (d.burstLeft > 0) {
        d.burstTimer -= dt;
        if (d.burstTimer <= 0) {
          d.burstLeft--;
          d.burstTimer = Math.max(0.08, def.cycle || 0.1);
          this._emitDecoyShot(d, def);
        }
      } else {
        d.nextShotT -= dt;
        if (d.nextShotT <= 0) {
          d.nextShotT = rand(1.2, 2.2);
          d.burstLeft = def.auto ? randi(1, 3) : 0;
          d.burstTimer = Math.max(0.08, def.cycle || 0.1);
          this._emitDecoyShot(d, def);
        }
      }
    }
  }
  _emitDecoyShot(d, def) {
    this.playAt('shot_' + def.sound, d.pos, { vol: (def.vol || 0.9) * 1.15, ref: def.suppressed ? 3 : 6, roll: 0.9, rev: 0.35, net: false });
    if (!def.suppressed) Effects.muzzle(_g1.copy(d.pos).add(_g2.set(0, 0.15, 0)), 0.65);
    d.lastBlipT = this.time;
    this.addDecoyBlip(d.pos, d.team);
    this.noise(d.owner || { team: d.team }, d.pos, 55);
    this.emit({ t: 'decoy', p: _nv(d.pos), w: d.weaponId, team: d.team });
  }
  _drawDecoyRadarOverlay(a) {
    if (!this.decoyBlips.length || typeof $ !== 'function') return;
    const radarEl = $('radar');
    if (!radarEl || !radarEl.getContext || !this.map) return;
    const isFFA = this.mode && this.mode.id === 'ffa';
    const active = this.decoyBlips.filter((b) => (this.time - b.t < 0.75) && (isFFA || b.team !== this.player.team));
    if (!active.length) return;
    // 先重绘一帧雷达底图确保零残影，再叠加伪装红点
    if (typeof HUD !== 'undefined' && HUD.drawRadar) HUD.drawRadar(this, a);
    const c = radarEl.getContext('2d');
    const HALF = 200;
    const S = Settings.data || {};
    const zoom = clamp(Number(S.radarZoom) || 1.0, 0.65, 1.6);
    const northLock = !!S.radarNorthLock;
    const ppm = (200 / 34) * zoom;
    const yaw = a.yaw || 0, rot = northLock ? 0 : yaw;
    const px = a.renderPos.x, pz = a.renderPos.z;
    const cs = Math.cos(rot), sn = Math.sin(rot);
    const pal = (typeof CB_PALETTES !== 'undefined' && CB_PALETTES[S.colorblind]) || { enemy: '#ff4a3d' };
    c.save();
    for (const b of active) {
      const rx = b.pos.x - px, rz = b.pos.z - pz;
      let sx = HALF + (rx * cs - rz * sn) * ppm;
      let sy = HALF + (rx * sn + rz * cs) * ppm;
      const dx = sx - HALF, dy = sy - HALF, dd = Math.hypot(dx, dy);
      const clamped = dd > 190;
      if (clamped) { sx = HALF + (dx / dd) * 190; sy = HALF + (dy / dd) * 190; }
      c.beginPath(); c.arc(sx, sy, clamped ? 5.5 : 7.2, 0, Math.PI * 2);
      c.fillStyle = pal.enemy; c.fill();
      c.lineWidth = 2; c.strokeStyle = 'rgba(0,0,0,0.75)'; c.stroke();
    }
    c.restore();
  }

  spawnFire(p, owner, utilId) {
    const pos = p.clone();
    const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
    const fireId = 'fire_' + (++this.combatSeq);
    const rd = this._currentRound();
    if (VU && typeof VU.createFirePatch === 'function') {
      const patch = VU.createFirePatch({
        id: fireId,
        utilId: utilId || fireId,
        pos,
        ownerId: owner ? owner.id : null,
        createdAt: this.time,
        life: 7.5,
        maxR: 3.3,
        world: this.world,
        round: rd,
        rd,
        ht: this.time,
      });
      if (patch && typeof VU.extinguishPatchByActiveSmokes === 'function') {
        const maskRes = VU.extinguishPatchByActiveSmokes(patch, this.time, this.world);
        if (maskRes.remaining === 0) {
          if (Effects.steamPuff) Effects.steamPuff(pos, 2.6);
          this.playAt('fire_extinguish', pos, { vol: 1.1, ref: 6, roll: 0.9, rev: 0.25, net: false });
          this.emit({ t: 'ext', p: _nv(pos), f: 1, rd, round: rd });
          return;
        }
        if (maskRes.extinguished > 0 && Effects.steamPuff) {
          Effects.steamPuff(pos, 1.6);
        }
      }
      const firePos = patch ? new THREE.Vector3(patch.pos.x, patch.pos.y, patch.pos.z) : pos;
      this.playAt('moly_break', firePos, { vol: 1.25, ref: 7, roll: 0.9, rev: 0.4, net: false });
      if (Effects.fire) Effects.fire(firePos, 7.5, 3.3, { id: fireId, utilId: utilId || fireId, patch, createdAt: this.time, world: this.world, round: rd, rd, ht: this.time });
      this.fires.push({ id: fireId, utilId: utilId || fireId, pos: firePos, r: 3.3, t: 0, life: 7.5, tickT: 0, crackleT: 0.4, owner, patch });
      const activeCells = patch ? patch.cells.filter((c) => c.active).map((c) => [_r2(c.x), _r2(c.y), _r2(c.z)]) : null;
      this.emit({ t: 'fire', id: fireId, p: _nv(firePos), ...(activeCells ? { cells: activeCells } : {}), rd, round: rd });
      this.noise(owner || this.player, firePos, 32);
      return;
    }
    // 兼容兜底路径
    if (Effects.smokes && Effects.smokes.some((s) => s.r > 1.5 && Math.hypot(s.pos.x - pos.x, s.pos.z - pos.z) < s.r + 0.6 && Math.abs(s.pos.y - pos.y) < 2.5)) {
      if (Effects.steamPuff) Effects.steamPuff(pos, 2.6);
      this.playAt('fire_extinguish', pos, { vol: 1.1, ref: 6, roll: 0.9, rev: 0.25, net: false });
      this.emit({ t: 'ext', p: _nv(pos), f: 1, rd, round: rd });
      return;
    }
    this.playAt('moly_break', pos, { vol: 1.25, ref: 7, roll: 0.9, rev: 0.4, net: false });
    if (Effects.fire) Effects.fire(pos, 7.5, 3.3, { id: fireId, round: rd, rd, ht: this.time });
    this.fires.push({ id: fireId, utilId: utilId || fireId, pos, r: 3.3, t: 0, life: 7.5, tickT: 0, crackleT: 0.4, owner });
    this.emit({ t: 'fire', id: fireId, p: _nv(pos), rd, round: rd });
    this.noise(owner || this.player, pos, 32);
  }
  extinguishFiresAt(p, radius = 4.4, extOwner = null, smokeUtilId = null, smokeVol = null) {
    const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
    const rd = this._currentRound();
    if (VU && typeof VU.extinguishFireBySmoke === 'function' && VU.getFires().length > 0) {
      const res = VU.extinguishFireBySmoke(smokeVol || p, radius, this.world, { round: rd, rd, ht: this.time });
      const extIds = new Set(res.extinguishedPatches.map((pt) => pt.id));
      let recordedAny = false;
      const recordExt = (fireId) => {
        if (extOwner && typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility) {
          window.RoundReplay.Utility.recordFireExtinguished({
            utilId: smokeUtilId || ('smoke_' + extOwner.id + '_' + (++this.combatSeq)),
            throwerId: extOwner.id,
            throwerName: extOwner.name,
            throwerTeam: extOwner.team,
            fireId: fireId || ('fire_' + (++this.combatSeq)),
          });
          recordedAny = true;
        }
      };
      for (let i = this.fires.length - 1; i >= 0; i--) {
        const f = this.fires[i];
        if (f && extIds.has(f.id)) {
          this.fires.splice(i, 1);
          recordExt(f.id);
        }
      }
      for (let i = 0; i < res.partialPatches.length; i++) {
        const pp = res.partialPatches[i];
        if (pp && pp.patch) recordExt(pp.patch.id);
      }
      if (recordedAny) this._syncUtilityStats();
      if (res.totalExtinguishedCells > 0) {
        if (Effects.extinguishFireCells) Effects.extinguishFireCells(res.extinguishedCells);
        this.playAt('fire_extinguish', p, { vol: 1.15, ref: 6, roll: 0.9, rev: 0.25, net: false });
        const rd = this._currentRound();
        this.emit({
          t: 'ext',
          p: _nv(p),
          r: _r2(radius),
          cells: res.extinguishedCells.slice(0, 36).map((c) => [_r2(c.x), _r2(c.y), _r2(c.z)]),
          rd,
          round: rd,
        });
      }
      return res.totalExtinguishedCells;
    }
    let ext = 0;
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      if (f.pos.distanceTo(p) <= radius) {
        this.fires.splice(i, 1);
        ext++;
        if (extOwner && typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility) {
          window.RoundReplay.Utility.recordFireExtinguished({
            utilId: smokeUtilId || ('smoke_' + extOwner.id + '_' + (++this.combatSeq)),
            throwerId: extOwner.id,
            throwerName: extOwner.name,
            throwerTeam: extOwner.team,
            fireId: f.id || ('fire_' + i),
          });
          this._syncUtilityStats();
        }
      }
    }
    const fxExt = Effects.extinguishFiresNear ? Effects.extinguishFiresNear(p, radius, { round: rd, rd, ht: this.time }) : 0;
    if (ext > 0 || fxExt > 0) {
      this.playAt('fire_extinguish', p, { vol: 1.15, ref: 6, roll: 0.9, rev: 0.25, net: false });
      const rd = this._currentRound();
      this.emit({ t: 'ext', p: _nv(p), rd, round: rd });
    }
    return ext + fxExt;
  }
  updateFires(dt) {
    const mDef = (typeof WEAPONS !== 'undefined' && WEAPONS.molotov) || {};
    const dpsMin = mDef.dpsMin || 45;
    const dpsMax = mDef.dpsMax || 76;
    const fireDef = { id: 'molotov', armorPen: mDef.armorPen || 0.82, type: 'grenade', name: '燃烧弹', killReward: 300 };
    const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i];
      f.t += dt;
      if (f.patch && (!f.patch.active || !f.patch.cells.some((c) => c.active))) {
        this.fires.splice(i, 1);
        continue;
      }
      if (f.t >= f.life) {
        if (VU && f.id && typeof VU.removeFire === 'function') VU.removeFire(f.id);
        this.fires.splice(i, 1);
        continue;
      }
      f.crackleT -= dt;
      if (f.crackleT <= 0) {
        f.crackleT = rand(0.55, 0.95);
        this.playAt('fire_crackle', f.pos, { vol: 0.52, ref: 4, maxDist: 22, rev: 0.2 });
      }
      f.tickT += dt;
      if (f.tickT >= 0.25) {
        f.tickT -= 0.25;
        const dmg = lerp(dpsMin, dpsMax, clamp(f.t / 3, 0, 1)) * 0.25;
        for (const a of this.actors) {
          if (!a.alive || a.disconnected) continue;
          let burning = false;
          if (f.patch && VU && typeof VU.isActorInFire === 'function') {
            burning = VU.isActorInFire(f.patch, a.pos, this.world);
          } else {
            const dx = a.pos.x - f.pos.x, dz = a.pos.z - f.pos.z;
            const dy = a.pos.y - f.pos.y;
            if (dx * dx + dz * dz <= f.r * f.r && dy >= -0.35 && dy <= 1.35) {
              burning = this.world.clear(f.pos.x, f.pos.y + 0.35, f.pos.z, a.pos.x, a.pos.y + 0.5, a.pos.z);
            }
          }
          if (!burning) continue;
          const dir = _g3.set(a.pos.x - f.pos.x, 0.5, a.pos.z - f.pos.z).normalize();
          this.applyDamage(a, f.owner, a === f.owner ? dmg * 0.75 : dmg, 'chest', Object.assign({ utilId: f.utilId || f.id }, fireDef), dir, a.pos, false);
        }
      }
    }
  }
  _removeWeaponPingsForDrop(dropId) {
    if (dropId == null) return 0;
    if (typeof QolTactics !== 'undefined' && QolTactics.removeWeaponPingsByDropId) {
      return QolTactics.removeWeaponPingsByDropId(this.pings, dropId);
    }
    let n = 0;
    for (let i = this.pings.length - 1; i >= 0; i--) {
      if (this.pings[i] && this.pings[i].kind === 'weapon' && this.pings[i].dropId === dropId) {
        this.pings.splice(i, 1);
        n++;
      }
    }
    return n;
  }
  _findVisibleGroundWeaponForPing(a, eye, dir, maxDist = 42, preferredDropId = null) {
    if (!a || !eye || !dir || !Array.isArray(this.drops) || !this.drops.length) return null;
    const world = this.world;
    const canSeeDrop = (d) => {
      if (!d || d.c4 || !d.inst || !d.pos) return false;
      const dist = eye.distanceTo(d.pos);
      if (dist > maxDist) return false;
      if (world && typeof world.clear === 'function') {
        if (!world.clear(eye.x, eye.y, eye.z, d.pos.x, d.pos.y + 0.08, d.pos.z)) return false;
      }
      return true;
    };
    if (preferredDropId != null) {
      const pref = this.drops.find((d) => d && d.nid === preferredDropId);
      if (pref && canSeeDrop(pref)) return pref;
    }
    let best = null, bestScore = Infinity;
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      if (!d || d.c4 || !d.inst || !d.pos) continue;
      const dx = d.pos.x - eye.x, dy = (d.pos.y + 0.08) - eye.y, dz = d.pos.z - eye.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 0.05 || dist > maxDist) continue;
      const dot = (dx * dir.x + dy * dir.y + dz * dir.z) / dist;
      const minCos = dist < 4.5 ? 0.90 : 0.965;
      if (dot < minCos) continue;
      if (!canSeeDrop(d)) continue;
      const angErr = Math.acos(clamp(dot, -1, 1));
      const score = angErr * (1 + dist * 0.05);
      if (score < bestScore) { bestScore = score; best = d; }
    }
    return best;
  }
  pingGroundWeapon(a = this.player, opts = {}) {
    if (!a || !a.alive || a.disconnected) return null;
    if (this.mode && this.mode.id === 'ffa') return null;
    const realEye = a.eyePos(new THREE.Vector3());
    const eyeOpt = opts && opts.eye ? opts.eye : null;
    const dirOpt = opts && opts.dir ? opts.dir : null;
    const eye = (eyeOpt && eyeOpt.distanceTo(realEye) <= 1.2) ? eyeOpt.clone() : realEye;
    const dir = (dirOpt && dirOpt.lengthSq() > 1e-6) ? dirOpt.clone().normalize() : a.forward(new THREE.Vector3());
    const prefDropId = (opts && Number.isSafeInteger(opts.dropId))
      ? opts.dropId
      : ((a === this.player && this.contextTarget && this.contextTarget.kind === 'gun' && Number.isSafeInteger(this.contextTarget.dropId))
        ? this.contextTarget.dropId
        : null);
    if (this.client && a === this.player) {
      const targetDrop = this._findVisibleGroundWeaponForPing(a, eye, dir, 42, prefDropId);
      if (!targetDrop) return null;
      if (this.time - (a._lastPingT != null ? a._lastPingT : -9) < 0.6) return null;
      a._lastPingT = this.time;
      this.net.send({ t: 'ping', o: _nv(eye), d: _nv(dir), did: targetDrop.nid });
      return targetDrop;
    }
    const drop = this._findVisibleGroundWeaponForPing(a, eye, dir, 42, prefDropId);
    if (!drop || !drop.inst) return null;
    const dist = Math.max(0, Math.round(eye.distanceTo(drop.pos)));
    const ammoKnown = drop.ammoKnown !== false && Number.isSafeInteger(drop.inst.mag) && Number.isSafeInteger(drop.inst.reserve);
    const wid = drop.inst.id;
    const weaponName = (drop.inst.def && drop.inst.def.name) || wid;
    const ping = this.addWeaponPing({
      dropId: drop.nid,
      wid,
      weaponName,
      ammoKnown,
      mag: ammoKnown ? drop.inst.mag : null,
      reserve: ammoKnown ? drop.inst.reserve : null,
      distanceM: dist,
      pos: drop.pos.clone(),
      team: a.team,
      by: a.name,
      byPid: a.pid || 0,
    });
    if (this.net && this.net.host && ping) {
      // Q03: 严禁把弹量写入 mg（mg 专用于 matchGen 对局代次校验），弹量独立走 ammoMag/am & ammoRes/ar & ammoKnown/ak
      const payload = {
        t: 'wping',
        did: ping.dropId,
        w: ping.wid,
        wn: ping.weaponName,
        ak: ping.ammoKnown ? 1 : 0,
        ammoKnown: !!ping.ammoKnown,
        am: ping.ammoKnown ? ping.mag : null,
        ammoMag: ping.ammoKnown ? ping.mag : null,
        ar: ping.ammoKnown ? ping.reserve : null,
        ammoRes: ping.ammoKnown ? ping.reserve : null,
        rs: ping.ammoKnown ? ping.reserve : null,
        dist: ping.distanceM,
        p: _nv(ping.pos),
        tm: a.team === 'T' ? 1 : 0,
        l: ping.label,
        by: ping.by,
        byPid: ping.byPid || 0,
      };
      // Q03: 仅向同队远端玩家单播地面枪械标点，绝不广播给敌方或敌方观战者
      for (const o of this.actors) {
        if (o && o.remote && !o.disconnected && o.team === a.team) {
          this.net.tell(o, payload);
        }
      }
    }
    return ping;
  }
  addWeaponPing(opts) {
    if (!opts || !opts.pos) return null;
    const team = opts.team === 'T' ? 'T' : 'CT';
    const myTeam = this.player ? this.player.team : null;
    const specTeam = this.viewTarget ? this.viewTarget.team : null;
    // 客户端二次防线：绝不将敌方枪械标点写入本地 pings
    if (this.client && typeof QolTactics !== 'undefined' && !QolTactics.canViewerSeeWeaponPing({ kind: 'weapon', team }, myTeam, !!this.spectatorOnly, specTeam)) {
      return null;
    }
    // 同队同一把掉落枪只保留最新标点（避免重复叠加）
    if (opts.dropId != null) {
      for (let i = this.pings.length - 1; i >= 0; i--) {
        if (this.pings[i] && this.pings[i].kind === 'weapon' && this.pings[i].dropId === opts.dropId && this.pings[i].team === team) {
          this.pings.splice(i, 1);
        }
      }
    }
    const p = typeof QolTactics !== 'undefined'
      ? QolTactics.buildWeaponPingData(opts)
      : Object.assign({ kind: 'weapon', danger: false, t: 0, ttl: 10.0 }, opts, { pos: opts.pos.clone() });
    this.pings.push(p);
    const viewTeam = (this.viewTarget || this.player)?.team;
    if (team === viewTeam && typeof Sound !== 'undefined' && Sound.play) Sound.play('ping', { vol: 0.52 });
    return p;
  }
  requestPing() {
    const P = this.player;
    if (!P.alive) return;
    const prefDropId = (this.contextTarget && this.contextTarget.kind === 'gun' && Number.isSafeInteger(this.contextTarget.dropId))
      ? this.contextTarget.dropId
      : null;
    if (this.client) {
      if (this.time - (P._lastPingT != null ? P._lastPingT : -9) < 0.6) return;
      P._lastPingT = this.time;
      const eye = P.eyePos(_g1), dir = P.forward(_g2);
      const visDrop = this._findVisibleGroundWeaponForPing(P, eye, dir, 42, prefDropId);
      const msg = { t: 'ping', o: _nv(eye), d: _nv(dir) };
      if (visDrop && Number.isSafeInteger(visDrop.nid)) msg.did = visDrop.nid;
      this.net.send(msg);
      return;
    }
    this.placePing(P, null, null, prefDropId);
  }
  placePing(a, eyeOpt, dirOpt, preferredDropId = null) {
    if (!a || !a.alive || a.disconnected) return null;
    if (this.time - (a._lastPingT != null ? a._lastPingT : -9) < 0.6) return null;
    a._lastPingT = this.time;
    const realEye = a.eyePos(new THREE.Vector3());
    // 校验远端标点起点：偏离真实眼位 > 1.2m 时强制回退真实眼位（防穿墙标点）
    const eye = (eyeOpt && eyeOpt.distanceTo(realEye) <= 1.2) ? eyeOpt.clone() : realEye;
    const dir = (dirOpt && dirOpt.lengthSq() > 1e-6) ? dirOpt.clone().normalize() : a.forward(new THREE.Vector3());
    // Q03: 优先检测视线内可见的地面枪械（复用 A02 world.clear LOS 校验，隔墙绝不创建）
    if (!(this.mode && this.mode.id === 'ffa')) {
      const gunPing = this.pingGroundWeapon(a, { eye, dir, dropId: preferredDropId });
      if (gunPing) return gunPing;
    }
    const maxD = 120;
    const wh = this.world.raycast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, maxD, {});
    const lim = wh ? wh.t : maxD;
    const ah = this.rayActors(eye.x, eye.y, eye.z, dir, lim, new Set([a]));
    let hitPt, danger = false;
    if (ah && ah.actor && this.isEnemy(a, ah.actor) && !Effects.smokeBlocks(eye, _g1.copy(eye).addScaledVector(dir, ah.t), this.time)) {
      danger = true;
      hitPt = eye.clone().addScaledVector(dir, ah.t);
    } else if (wh) {
      hitPt = eye.clone().addScaledVector(dir, wh.t);
    } else {
      hitPt = eye.clone().addScaledVector(dir, 60);
    }
    const area = (typeof HUD !== 'undefined' && HUD.areaName) ? HUD.areaName(this, hitPt) : '中路';
    const label = danger ? ('发现敌人 · ' + area) : area;
    const ping = this.addPing({ pos: hitPt, team: a.team, label, danger, by: a.name });
    for (const o of this.actors) {
      if (o.alive && !this.isEnemy(a, o) && o.brain && o.brain.onPing) o.brain.onPing(hitPt, danger);
    }
    if (this.net && this.net.host) {
      this.emit({ t: 'ping', p: _nv(hitPt), tm: a.team === 'T' ? 1 : 0, l: label, dg: danger ? 1 : 0, by: a.name });
    }
    return ping;
  }
  addPing({ pos, team, label, danger, by }) {
    let ownCount = 0;
    for (let i = 0; i < this.pings.length; i++) if (this.pings[i].by === by) ownCount++;
    if (ownCount >= 2) {
      const idx = this.pings.findIndex((x) => x.by === by);
      if (idx >= 0) this.pings.splice(idx, 1);
    }
    const p = { pos: pos.clone(), team, label, danger: !!danger, by, t: 0, ttl: 5.5 };
    this.pings.push(p);
    const viewTeam = (this.viewTarget || this.player).team;
    if (team === viewTeam) Sound.play(danger ? 'ping_danger' : 'ping', { vol: danger ? 0.65 : 0.52 });
    return p;
  }

  // ---------------- Phase 5B + Q04 战术无线电 & 机器人指令状态回报 ----------------
  reportBotRadioStatus(bot, cmd, status, reason = '', detail = '', requesterName = '') {
    if (!bot || !cmd) return null;
    const entry = this._botRadioTracker
      ? this._botRadioTracker.recordStatus({
        cmd,
        status,
        reason,
        detail,
        botId: bot.id,
        botName: bot.name,
        team: bot.team,
        requesterName,
        t: this.time,
      })
      : {
        cmd,
        status,
        reason,
        detail,
        botId: bot.id,
        botName: bot.name,
        team: bot.team,
        requesterName,
        text: `[${cmd}] ${status}${reason ? ':' + reason : ''}`,
        t: this.time,
      };
    if (!entry) return null;
    const viewTeam = (this.viewTarget || this.player)?.team;
    if ((this.mode && this.mode.id !== 'ffa') && bot.team === viewTeam && typeof HUD !== 'undefined') {
      if (typeof HUD.radioStatus === 'function') HUD.radioStatus(entry);
      else if (typeof HUD.radioToast === 'function') HUD.radioToast(entry.botName, entry.team, entry.text);
    }
    if (this.net && this.net.host) {
      const payload = {
        t: 'bot_radio_st',
        id: entry.id,
        cmd: entry.cmd,
        st: entry.status,
        rsn: entry.reason || '',
        dtl: entry.detail || '',
        bid: entry.botId,
        bn: entry.botName,
        tm: entry.team,
        req: entry.requesterName || '',
        txt: entry.text,
      };
      for (const o of this.actors) {
        if (o && o.remote && !o.disconnected && o.team === bot.team) {
          this.net.tell(o, payload);
        }
      }
    }
    return entry;
  }
  sendRadio(cmdId, a = this.player) {
    if (!a || !a.alive || !Object.prototype.hasOwnProperty.call(RADIO_LABELS, cmdId)) return false;
    if (this.time - (a._lastRadioT != null ? a._lastRadioT : -9) < 1.2) return false;
    a._lastRadioT = this.time;
    if (this.client && a === this.player) {
      this.net.send({ t: 'radio', cmd: cmdId });
      return true;
    }
    // Q04: 多名真人玩家同队同时下达同类指令时去重限流，避免机器人重复刷屏
    const dispatch = this._botRadioTracker
      ? this._botRadioTracker.shouldDispatchTeamCommand(a.team, cmdId, this.time, a.id)
      : { allowed: true, cmd: cmdId, deduplicated: false };
    const normCmd = dispatch.cmd || cmdId;
    const label = RADIO_LABELS[cmdId];
    const siteHint = cmdId === 'goA' ? 'A' : cmdId === 'goB' ? 'B' : this._inferSite(a.pos);
    const viewTeam = (this.viewTarget || this.player).team;
    if ((this.mode && this.mode.id !== 'ffa') && a.team === viewTeam) {
      if (typeof HUD !== 'undefined' && HUD.radioToast) HUD.radioToast(a.name, a.team, label);
      Sound.play('radio', { vol: 0.55, bus: 'ui' });
    }
    this.emit({ t: 'radio', from: a.id, name: a.name, team: a.team, cmd: cmdId, p: _nv(a.pos) });
    if (!dispatch.allowed) return true;

    if (this.blackboard && this.blackboard[a.team]) {
      const cmds = this.blackboard[a.team].radioCmds;
      cmds.push({ cmd: normCmd, fromPos: a.pos.clone(), site: siteHint, fromId: a.id, sender: a, t: this.time });
      if (cmds.length > 10) cmds.shift();
    }
    const isDrop = normCmd === 'drop_gun' || cmdId === 'drop';
    let dropFulfilled = false;
    for (const o of this.actors) {
      if (o === a || !o.alive || !o.brain || o.team !== a.team) continue;
      if (isDrop && dropFulfilled) continue;
      const accepted = o.brain.onRadio && o.brain.onRadio(normCmd, a.pos.clone(), siteHint, a);
      if (isDrop && accepted) {
        dropFulfilled = this._fulfillBotDrop(o, a);
      }
    }
    return true;
  }
  _fulfillBotDrop(bot, req) {
    if (!bot || !req || !bot.alive || !req.alive || this.mut.scout) {
      if (bot) this.reportBotRadioStatus(bot, 'drop_gun', 'failed', this.mut.scout ? 'no_weapon' : 'bot_killed', '', req ? req.name : '');
      return false;
    }
    const md = this.mode;
    const canBuy = !!(md && md.canBuy && md.canBuy(bot));
    const dir = _g1.subVectors(req.pos, bot.pos);
    dir.y = 0.25;
    if (dir.lengthSq() < 1e-4) dir.set(0, 0.2, -1);
    dir.normalize();

    let dropId = null;
    if (this.mut.pistol) dropId = 'deagle';
    else if (this.mut.sniper) dropId = bot.money >= 5200 ? 'awp' : 'ssg08';
    else dropId = bot.team === 'T' ? (bot.money >= 2700 ? 'ak47' : 'galil') : (bot.money >= 3100 ? 'm4a4' : bot.money >= 2900 ? 'm4a1s' : 'famas');
    const def = WEAPONS[dropId];
    if (!def) {
      this.reportBotRadioStatus(bot, 'drop_gun', 'failed', 'no_weapon', '', req.name);
      return false;
    }

    let droppedInst = null;
    if (canBuy && (md.infiniteMoney || bot.money >= def.price)) {
      if (!md.infiniteMoney) bot.money -= def.price;
      droppedInst = new WeaponInst(dropId);
    } else if (canBuy && bot.inv.primary && bot.money >= 1800) {
      droppedInst = bot.inv.primary;
      bot.inv.primary = null;
      const repl = bot.team === 'T' ? 'galil' : 'famas';
      if (WEAPONS[repl] && bot.money >= WEAPONS[repl].price) {
        bot.money -= WEAPONS[repl].price;
        bot.inv.primary = new WeaponInst(repl);
      }
      if (bot.weapon === droppedInst) bot.switchTo(bot.bestSlot());
    }
    if (!droppedInst) {
      this.reportBotRadioStatus(bot, 'drop_gun', 'failed', canBuy ? 'insufficient_funds' : 'cannot_buy', `$${Math.round(bot.money || 0)}`, req.name);
      return false;
    }
    this.dropWeapon(bot, droppedInst, false, dir);
    if (bot.brain && bot.brain.dropRequest) {
      bot.brain.dropRequest.fulfilled = true;
      bot.brain.dropRequest.active = false;
    }
    this.reportBotRadioStatus(bot, 'drop_gun', 'done', '', droppedInst.def ? droppedInst.def.name : droppedInst.id, req.name);
    return true;
  }

  // ---------------- 词条装备 & 经济系统 ----------------
  applyMutatorLoadout(a, opts = {}) {
    if (!a || !this.mut) return;
    if (this.mut.scout) {
      a.inv.primary = new WeaponInst('ssg08');
      a.inv.secondary = null;
      return;
    }
    if (this.mut.pistol) {
      a.inv.primary = null;
      if (opts.freeGear) {
        a.inv.secondary = new WeaponInst(a.isBot ? pick(['deagle', 'p250', a.team === 'T' ? 'glock' : 'usp']) : 'deagle');
      } else if (!a.inv.secondary) {
        a.inv.secondary = new WeaponInst(a.team === 'T' ? 'glock' : 'usp');
      }
      return;
    }
    if (this.mut.sniper && opts.freeGear) {
      const snPool = ['awp', 'ssg08', WEAPONS.scar20 ? 'scar20' : 'awp', WEAPONS.barrett ? 'barrett' : 'awp'];
      a.inv.primary = new WeaponInst(a.isBot ? pick(snPool) : 'awp');
      if (!a.inv.secondary) a.inv.secondary = new WeaponInst(a.team === 'T' ? 'glock' : 'usp');
    }
  }

  buyState(a, id) {
    if (typeof id !== 'string') return { ok: false, own: false, price: 0 };
    const it = (Object.prototype.hasOwnProperty.call(WEAPONS, id) && WEAPONS[id]) ||
      (Object.prototype.hasOwnProperty.call(EQUIP, id) && EQUIP[id]);
    if (!it) return { ok: false, own: false, price: 0 };
    const md = this.mode;
    let price = md.infiniteMoney ? 0 : it.price;
    if (id === 'helmet' && a.armor >= 100 && !a.helmet && !md.infiniteMoney) price = 350;
    let own = false, ok = a.money >= price || md.infiniteMoney;
    if (it.team && it.team !== a.team && !(md.id === 'range' && WEAPONS[id])) ok = false;
    if (WEAPONS[id]) {
      const def = WEAPONS[id];
      // 词条与模式购买限制（靶场模式不受限制）
      if (md.id !== 'range') {
        if (this.mut.pistol && (def.slot === 1 || def.type === 'zeus')) ok = false;
        if (this.mut.sniper && def.slot === 1 && def.type !== 'sniper') ok = false;
        if (this.mut.scout && def.slot === 1) ok = false;
        if (typeof md.isWeaponAllowed === 'function' && !md.isWeaponAllowed(id)) ok = false;
        if (typeof WeaponsV9 !== 'undefined') {
          let wAllow = null;
          if (typeof WeaponsV9.isWeaponAllowedInMode === 'function') {
            wAllow = WeaponsV9.isWeaponAllowedInMode(id, md.id, this.opts);
            if (wAllow === false || (wAllow && wAllow.ok === false)) ok = false;
          }
          // W01/W05/W07 (#21): 仅对需要常规购买开关的候选（如 mk14_dmr）检查 isRegularBuyEnabled；
          // 娱乐专属武器（riot_shield / flare_gun）在 isWeaponAllowedInMode 放行的非排位娱乐/自定义房允许合法购买
          const isEntOnly = !!(def.entertainmentOnly || (wAllow && wAllow.ok && wAllow.entertainmentOnly));
          if (!isEntOnly && typeof WeaponsV9.isCandidate === 'function' && WeaponsV9.isCandidate(id) && typeof WeaponsV9.isRegularBuyEnabled === 'function' && !WeaponsV9.isRegularBuyEnabled(id)) ok = false;
        }
      }
      if (def.type === 'grenade') {
        const curN = (a.inv.nades && a.inv.nades[id]) || 0;
        own = curN > 0;
        if (curN >= (def.max || 1)) ok = false;
        const tot = GRENADE_ORDER.reduce((acc, k) => acc + ((a.inv.nades && a.inv.nades[k]) || 0), 0);
        if (tot >= 4) ok = false;
      } else if (def.type === 'zeus') {
        own = !!a.inv.zeus;
        if (own) ok = false;
      } else if (def.type === 'throwing_knife') {
        own = !!a.inv.throwingKnife;
        if (own) ok = false;
      } else {
        const cur = def.slot === 1 ? a.inv.primary : a.inv.secondary;
        own = !!cur && cur.id === id;
        if (own) ok = false;
      }
    } else if (id === 'kevlar') {
      own = a.armor >= 100;
      if (own) ok = false;
    } else if (id === 'helmet') {
      own = a.armor >= 100 && a.helmet;
      if (own) ok = false;
    } else if (id === 'defuser') {
      own = a.inv.defuser;
      if (own) ok = false;
    }
    return { ok, own, price };
  }
  buy(a, id, ui) {
    const md = this.mode;
    if (!(md.canBuy && md.canBuy(a))) return false;
    const st = this.buyState(a, id);
    if (!st.ok) { if (ui) Sound.play('ui_deny'); return false; }
    if (this.client) { this.net.send({ t: 'buy', id }); if (ui) Sound.play('ui_buy', { vol: 0.6 }); return true; }
    const price = st.price;
    const prevArmor = a.armor, prevHelmet = a.helmet;
    let previous = null, dropId = null, purchased = null;
    if (!md.infiniteMoney) a.money -= price;
    if (WEAPONS[id]) {
      const def = WEAPONS[id];
      if (def.type !== 'grenade' && def.type !== 'zeus' && def.type !== 'throwing_knife') {
        previous = def.slot === 1 ? a.inv.primary : a.inv.secondary;
        if (previous && md.id !== 'range') dropId = this.dropWeapon(a, previous).nid;
      }
      a.giveWeapon(id);
      if (def.type === 'throwing_knife') purchased = a.inv.throwingKnife;
      else if (def.slot === 1 || def.slot === 2) purchased = def.slot === 1 ? a.inv.primary : a.inv.secondary;
    } else if (id === 'kevlar') {
      a.armor = 100;
    } else if (id === 'helmet') {
      a.armor = 100; a.helmet = true;
    } else if (id === 'defuser') {
      a.inv.defuser = true;
    }
    if (ui) { Sound.play('ui_buy', { vol: 0.6 }); HUD.moneyFlash(); }
    // 按角色独立记录本回合购买栈（支持单机与联机客端冻结期退款 + F2 复购）
    if (!a.roundPurchases) a.roundPurchases = [];
    a.roundPurchases.push({ id, price, purchased, previous, dropId, prevArmor, prevHelmet });
    if (!this._rebuying) {
      const seq = a.roundPurchases.map((x) => x.id);
      a.lastPurchases = seq.slice(-8);
      if (a === this.player) this.lastPurchases = a.lastPurchases.slice();
    }
    return true;
  }
  buyItem(a, id, ui) {
    return this.buy(a, id, ui);
  }
  quickBuy(a = this.player, ui) {
    const md = this.mode;
    if (!a || !(md.canBuy && md.canBuy(a))) {
      if (ui) Sound.play('ui_deny');
      return false;
    }
    if (this.client && a === this.player) {
      this.net.send({ t: 'qbuy' });
      return true;
    }
    let bought = false;
    // 智能护甲：已戴头盔但甲不满时只花 $650 补防弹衣，绝不浪费 $1000；满甲缺头盔自动 $350 升级头盔
    if (!a.helmet) {
      if (this.buy(a, 'helmet', false)) bought = true;
      else if (a.armor < 100 && this.buy(a, 'kevlar', false)) bought = true;
    } else if (a.armor < 100) {
      if (this.buy(a, 'kevlar', false)) bought = true;
    }
    if (this.mut.pistol) {
      if (!a.inv.secondary || (a.inv.secondary.id !== 'deagle' && a.inv.secondary.id !== 'revolver' && a.inv.secondary.id !== 'p250')) {
        if (this.buy(a, 'deagle', false) || this.buy(a, 'revolver', false) || this.buy(a, 'p250', false)) bought = true;
      }
    } else if (this.mut.sniper) {
      if (!a.inv.primary || (a.inv.primary.def && a.inv.primary.def.type !== 'sniper')) {
        if (this.buy(a, 'awp', false) || this.buy(a, 'barrett', false) || this.buy(a, 'scar20', false) || this.buy(a, 'ssg08', false)) bought = true;
      }
    } else if (!this.mut.scout) {
      const prims = a.team === 'T'
        ? ['ak47', 'sg553', 'galil', 'p90', 'vector', 'aa12', 'nova', 'mp9']
        : ['m4a4', 'm4a1s', 'aug', 'famas', 'p90', 'vector', 'aa12', 'nova', 'mp9'];
      if (!a.inv.primary || !prims.includes(a.inv.primary.id)) {
        for (const pid of prims) if (WEAPONS[pid] && this.buy(a, pid, false)) { bought = true; break; }
      }
    }
    if (a.team === 'CT' && !a.inv.defuser && this.buy(a, 'defuser', false)) bought = true;
    for (const nd of ['he', 'flash', 'smoke', 'molotov']) {
      if (WEAPONS[nd] && (a.inv.nades[nd] || 0) === 0 && (md.infiniteMoney || a.money >= WEAPONS[nd].price)) {
        if (this.buy(a, nd, false)) bought = true;
      }
    }
    if (ui) {
      Sound.play(bought ? 'ui_buy' : 'ui_deny', { vol: 0.6 });
      if (bought) HUD.moneyFlash();
    } else if (a.remote) {
      a.sfx(bought ? 'ui_buy' : 'ui_deny', 0.6);
    }
    return bought;
  }
  rebuyLast(a = this.player, ui) {
    const md = this.mode;
    if (!a || !(md.canBuy && md.canBuy(a))) {
      if (ui) Sound.play('ui_deny');
      return false;
    }
    if (this.client && a === this.player) {
      this.net.send({ t: 'rebuy' });
      return true;
    }
    const list = (a.lastPurchases && a.lastPurchases.length) ? a.lastPurchases : (a === this.player ? this.lastPurchases : null);
    if (!list || !list.length) {
      if (ui) Sound.play('ui_deny');
      else if (a.remote) a.sfx('ui_deny', 0.6);
      return false;
    }
    let bought = false;
    this._rebuying = true;
    try {
      for (const id of list) if (this.buy(a, id, false)) bought = true;
    } finally { this._rebuying = false; }
    if (ui) { Sound.play(bought ? 'ui_buy' : 'ui_deny', { vol: 0.6 }); if (bought) HUD.moneyFlash(); }
    else if (a.remote) a.sfx(bought ? 'ui_buy' : 'ui_deny', 0.6);
    return bought;
  }
  refund(id, a = this.player) {
    if (!a || !a.alive || typeof id !== 'string') return false;
    const md = this.mode;
    if (!(md && md.canBuy && md.canBuy(a))) return false;
    if (this.client && a === this.player) {
      this.net.send({ t: 'refund', id });
      return true;
    }
    if (!Array.isArray(a.roundPurchases) || !a.roundPurchases.length) return false;
    let idx = -1;
    for (let i = a.roundPurchases.length - 1; i >= 0; i--) {
      if (a.roundPurchases[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return false;
    const entry = a.roundPurchases[idx];
    if (WEAPONS[id]) {
      const def = WEAPONS[id];
      if (def.type === 'grenade') {
        if (!a.inv.nades || (a.inv.nades[id] || 0) <= 0) return false;
        a.inv.nades[id]--;
        if (a.slot === 'nade' && a.weapon && a.weapon.id === id && a.inv.nades[id] <= 0) {
          a.weapon = null;
          if (!a.switchTo('nade', true)) a.switchTo(a.bestSlot(), true);
        }
      } else if (def.type === 'zeus') {
        if (!a.inv.zeus || a.inv.zeus.mag <= 0) return false;
        a.inv.zeus = null;
        if (a.slot === 'zeus') { a.weapon = null; a.switchTo(a.bestSlot(), true); }
      } else if (def.type === 'throwing_knife') {
        if (!a.inv.throwingKnife || a.inv.throwingKnife.mag <= 0) return false;
        if (entry.purchased && a.inv.throwingKnife !== entry.purchased) return false;
        a.inv.throwingKnife = null;
        if (a.slot === 'throwingKnife') { a.weapon = null; a.switchTo(a.bestSlot(), true); }
      } else if (def.slot === 1 || def.slot === 2) {
        const slot = def.slot === 1 ? 'primary' : 'secondary';
        if (!entry.purchased || a.inv[slot] !== entry.purchased) return false;
        // 只能收回原先掉在地上的那一把，保留弹量。已被捡走或回收时不再复制。
        const i = entry.dropId == null ? -1 : this.drops.findIndex(d => d.nid === entry.dropId && d.inst === entry.previous);
        if (i >= 0) this.removeDrop(i);
        a.inv[slot] = i >= 0 || md.id === 'range' ? entry.previous : null;
        if (a.slot === slot) a.switchTo(a.inv[slot] ? slot : a.bestSlot(), true);
      } else return false;
    } else if (id === 'defuser') {
      if (!a.inv.defuser) return false;
      a.inv.defuser = false;
    } else if (id === 'kevlar') {
      if (a.armor <= 0) return false;
      a.armor = entry.prevArmor != null ? entry.prevArmor : 0;
    } else if (id === 'helmet') {
      if (!a.helmet) return false;
      a.armor = entry.prevArmor != null ? entry.prevArmor : 0;
      a.helmet = !!entry.prevHelmet;
    } else {
      return false;
    }
    a.roundPurchases.splice(idx, 1);
    a.lastPurchases = a.roundPurchases.map((x) => x.id).slice(-8);
    if (a === this.player) this.lastPurchases = a.lastPurchases.slice();
    if (!md.infiniteMoney) a.money = Math.min(16000, a.money + (entry.price || 0));
    if (a.remote) a.sfx('ui_buy', 0.45);
    return true;
  }

  botBuy(a) {
    const plan = (typeof BotBrain !== 'undefined' && BotBrain.chooseBuyPlan) ? BotBrain.chooseBuyPlan(a, this) : { mode: 'full', reserve: 0 };
    if (this.blackboard && this.blackboard[a.team]) this.blackboard[a.team].ecoMode = plan.mode;
    const res = plan.reserve || 0;
    const m = () => a.money - res;

    if (this.mut.scout) {
      if (!a.helmet && m() >= 1000) this.buy(a, 'helmet');
      else if (a.armor < 100 && m() >= 650) this.buy(a, 'kevlar');
      if (a.team === 'CT' && m() >= 400 && Math.random() < 0.65) this.buy(a, 'defuser');
      return;
    }
    if (this.mut.pistol) {
      if (m() >= 700 && Math.random() < 0.65 && !(a.inv.secondary && a.inv.secondary.id === 'deagle')) this.buy(a, 'deagle');
      else if (m() >= 300 && Math.random() < 0.6 && !(a.inv.secondary && a.inv.secondary.id === 'p250')) this.buy(a, 'p250');
      if (m() >= 1000 && !a.helmet) this.buy(a, 'helmet');
      else if (m() >= 650 && a.armor < 100) this.buy(a, 'kevlar');
      if (a.team === 'CT' && m() >= 400 && Math.random() < 0.6) this.buy(a, 'defuser');
      for (const n of shuffle(['smoke', 'flash', 'he', 'molotov'])) if (m() >= 400 && Math.random() < 0.55) this.buy(a, n);
      return;
    }
    if (this.mut.sniper) {
      if (!a.inv.primary) {
        const snRoll = Math.random();
        if (WEAPONS.barrett && m() >= WEAPONS.barrett.price + 650 && snRoll < 0.22) this.buy(a, 'barrett');
        else if (WEAPONS.scar20 && m() >= WEAPONS.scar20.price + 650 && snRoll < 0.42) this.buy(a, 'scar20');
        else if (m() >= 4750 + 650) this.buy(a, 'awp');
        else if (m() >= 1700) this.buy(a, 'ssg08');
      }
      if (m() >= 1000 && !a.helmet) this.buy(a, 'helmet');
      else if (m() >= 650 && a.armor < 100) this.buy(a, 'kevlar');
      if (a.team === 'CT' && m() >= 400 && Math.random() < 0.6) this.buy(a, 'defuser');
      for (const n of shuffle(['smoke', 'flash', 'he'])) if (m() >= 400 && Math.random() < 0.5) this.buy(a, n);
      return;
    }

    if (plan.mode === 'eco') {
      // 团队存钱局：最多买一把 P250 / 双枪 / 1 颗烟闪，保底 2000 下局全起
      if (WEAPONS.elite && m() >= WEAPONS.elite.price && Math.random() < 0.22 && !(a.inv.secondary && a.inv.secondary.id === 'elite')) this.buy(a, 'elite');
      else if (m() >= 300 && Math.random() < 0.45 && !(a.inv.secondary && a.inv.secondary.id === 'p250')) this.buy(a, 'p250');
      if (m() >= 300 && Math.random() < 0.4) this.buy(a, 'smoke');
      else if (m() >= 200 && Math.random() < 0.4) this.buy(a, 'flash');
      return;
    }

    const rifle = a.team === 'T'
      ? (Math.random() < 0.58 ? 'ak47' : (Math.random() < 0.55 && WEAPONS.sg553 ? 'sg553' : 'galil'))
      : (Math.random() < 0.34 ? 'm4a4' : Math.random() < 0.64 ? 'm4a1s' : (Math.random() < 0.58 && WEAPONS.aug ? 'aug' : 'famas'));
    const ecoPool = ['nova', WEAPONS.xm1014 ? 'xm1014' : 'nova', WEAPONS.aa12 ? 'aa12' : 'nova', 'mp9', WEAPONS.vector ? 'vector' : 'mp9', 'p90'];
    const eco = pick(ecoPool);
    if (!a.inv.primary) {
      if (m() >= 4750 + 1000 && Math.random() < 0.18) this.buy(a, Math.random() < 0.25 && WEAPONS.barrett && m() >= WEAPONS.barrett.price + 650 ? 'barrett' : 'awp');
      else if (WEAPONS.negev && m() >= WEAPONS.negev.price + 1000 && Math.random() < 0.08) this.buy(a, 'negev');
      else if (m() >= 2700 + 650 && Math.random() < 0.12) this.buy(a, 'ssg08');
      else if (WEAPONS[rifle] && m() >= WEAPONS[rifle].price + 650) this.buy(a, rifle);
      else if (a.team === 'T' && m() >= 1800 + 650) this.buy(a, 'galil');
      else if (a.team === 'CT' && WEAPONS.famas && m() >= WEAPONS.famas.price + 650) this.buy(a, 'famas');
      else if (WEAPONS[eco] && m() >= WEAPONS[eco].price + 650 && Math.random() < 0.65) this.buy(a, eco);
      else if (m() >= 1050 && Math.random() < 0.35) this.buy(a, 'nova');
      else if (WEAPONS.revolver && m() >= WEAPONS.revolver.price && Math.random() < 0.25 && !(a.inv.secondary && a.inv.secondary.id === 'revolver')) this.buy(a, 'revolver');
      else if (m() >= 700 && Math.random() < 0.4 && !(a.inv.secondary && a.inv.secondary.id === 'deagle')) this.buy(a, 'deagle');
      else if (m() >= 300 && Math.random() < 0.45 && !(a.inv.secondary && a.inv.secondary.id === 'p250')) this.buy(a, 'p250');
    }
    if (!a.helmet && m() >= (a.armor >= 100 ? 350 : 1000)) this.buy(a, 'helmet');
    else if (a.armor < 100 && m() >= 650) this.buy(a, 'kevlar');
    if (a.team === 'CT' && m() >= 400 && Math.random() < 0.65) this.buy(a, 'defuser');
    // CT/T 在爆破与搭档优先配齐烟雾弹、燃烧弹、闪光弹与高爆雷供 AI 2.0 战术道具系统使用
    const utilOrder = a.team === 'CT' ? ['smoke', 'molotov', 'flash', 'he'] : ['smoke', 'flash', 'molotov', 'he'];
    let boughtAnyUtil = false;
    for (const n of utilOrder) {
      if (!WEAPONS[n] || m() < WEAPONS[n].price) continue;
      const prob = (!boughtAnyUtil && n === 'smoke') ? 1.0 : (n === 'smoke' ? 0.85 : 0.62);
      if (Math.random() < prob && this.buy(a, n)) boughtAnyUtil = true;
    }
  }

  // ---------------- 主循环与自定义键位 ----------------
  buildPlayerCmd() {
    const P = this.player, c = P.cmd, I = Input, S = Settings.data;
    const ui = HUD.buyOpen;
    const radio = HUD.radioOpen;
    c.jumpPressed = false; c.duckPressed = false; c.attackPressed = false; c.attack2Pressed = false;
    c.scopeZoomPressed = false; c.usePressed = false; c.reload = false;

    // 军械实弹试射模式：按 Esc 瞬间无缝返回军械工坊
    if (this.isTestFire && !ui && !radio && I.wasPressed('Escape')) {
      this.exitTestFire();
      return;
    }

    const bDown = (act, fb) => (I.bindDown ? I.bindDown(act) : (fb ? I.isDown(fb) : false));
    const bPress = (act, fb) => (I.bindPressed ? I.bindPressed(act) : (fb ? I.wasPressed(fb) : false));

    if (bPress('buy', 'KeyB') && !this.over && !this.spectatorOnly) {
      if (ui) HUD.closeBuy();
      else if (this.mode.canBuy && this.mode.canBuy(P)) HUD.openBuy(this);
    }
    if (bPress('quickBuy', 'F1') && this.mode.canBuy && this.mode.canBuy(P)) this.quickBuy(P, true);
    if (bPress('rebuy', 'F2') && this.mode.canBuy && this.mode.canBuy(P)) this.rebuyLast(P, true);

    if (this.mode.id === 'range' && !ui && !radio) {
      const boundCodes = new Set(Object.values((typeof Settings !== 'undefined' && Settings.data && Settings.data.binds) || {}));
      const rangePress = (code) => !boundCodes.has(code) && I.wasPressed(code);
      if (rangePress('KeyT') && this.mode.startChallenge) this.mode.startChallenge();
      if (rangePress('KeyJ') && this.mode.toggleStatic) this.mode.toggleStatic();
      if (rangePress('KeyK') && this.mode.toggleImpacts) this.mode.toggleImpacts();
      if (rangePress('KeyL') && this.mode.clearAllRange) this.mode.clearAllRange();
      if (rangePress('KeyH') && this.mode.toggleTraj) this.mode.toggleTraj();
      if (rangePress('KeyN')) {
        if (typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.rethrowLast === 'function' && window.NadeTrainer.isPracticeAllowed && window.NadeTrainer.isPracticeAllowed(this)) {
          const res = window.NadeTrainer.rethrowLast(this);
          if ((!res || res.ok === false) && this.mode.rethrowLastNade) this.mode.rethrowLastNade();
        } else if (this.mode.rethrowLastNade) {
          this.mode.rethrowLastNade();
        }
      }
      if (rangePress('KeyM') && this.mode.toggleTracking) this.mode.toggleTracking();
    }

    if (!P.alive || this.spectatorOnly) {
      const kcActive = typeof KillcamMVP !== 'undefined' && KillcamMVP.isKillcamActive && KillcamMVP.isKillcamActive();
      if (!kcActive && (this.spectating || this.spectatorOnly)) {
        if (I.mPressed[0]) {
          if (this.specFreeCam) this.specFreeCam = false;
          this.nextSpectate(1);
        }
        if (I.mPressed[2]) {
          if (this.specFreeCam) this.specFreeCam = false;
          this.nextSpectate(-1);
        }
        if (I.wasPressed('KeyX')) this.toggleSpecXray();
        if (I.wasPressed('KeyF')) this.toggleSpecFreeCam();
        const voiceOn = typeof VoiceChat !== 'undefined' && !!VoiceChat.enabled;
        const vForSpec = I.wasPressed('KeyV') && !voiceOn;
        const spaceForSpec = I.wasPressed('Space') && !this.specFreeCam;
        if (vForSpec || spaceForSpec) {
          if (this.specFreeCam) this.specFreeCam = false;
          this.specFirstPerson = !this.specFirstPerson;
          Settings.data.specFirstPerson = this.specFirstPerson;
          Settings.save();
          Sound.play('ui_click', { vol: 0.4 });
        }
      }
      return;
    }

    // 战术无线电轮盘开关（支持按住甩选松开确认 + 短按后 1-6/左键直发）
    if (!ui && !this.over && typeof HUD.openRadio === 'function') {
      if (bPress('radio', 'KeyX')) {
        if (!radio) { HUD.openRadio(this); this._radioOpenT = this.time; }
        else HUD.closeRadio(false, this);
      } else if (HUD.radioOpen && !bDown('radio', 'KeyX') && (this.time - this._radioOpenT) > 0.18) {
        HUD.closeRadio(true, this);
      }
    }

    const kbFwd = (bDown('fwd', 'KeyW') ? 1 : 0) - (bDown('back', 'KeyS') ? 1 : 0);
    const kbSide = (bDown('right', 'KeyD') ? 1 : 0) - (bDown('left', 'KeyA') ? 1 : 0);
    const tm = I.touchMove;
    const hasTouchMove = !!(tm && (Math.abs(tm.x) > 0.05 || Math.abs(tm.y) > 0.05));
    c.fwd = hasTouchMove ? clamp(-tm.y, -1, 1) : kbFwd;
    c.side = hasTouchMove ? clamp(tm.x, -1, 1) : kbSide;
    const walkKey = bDown('walk', 'ShiftLeft');
    const sprintMode = S.moveMode === 'sprint';
    c.walk = sprintMode ? (I.isDown('AltLeft') || I.isDown('AltRight')) : walkKey;
    c.sprint = sprintMode && walkKey;
    const duckDown = bDown('duck', 'ControlLeft');
    const duckEdge = bPress('duck', 'ControlLeft');
    if (S.toggleCrouch) { if (duckEdge) this.crouchToggle = !this.crouchToggle; c.duck = this.crouchToggle; if (P.sliding) this.crouchToggle = false; }
    else c.duck = duckDown;
    c.duckPressed = duckEdge;
    c.jump = bDown('jump', 'Space'); c.jumpPressed = bPress('jump', 'Space');

    if (ui) {
      c.attack = false; c.attack2 = false;
      if (I.mPressed[0]) HUD.buyClick(this);
      if (I.mPressed[2]) {
        if (HUD.buyRightClick) HUD.buyRightClick(this);
        else { HUD.closeBuy(); Sound.play('ui_click', { vol: 0.35 }); }
      }
      for (let n = 1; n <= 9; n++) if (I.wasPressed('Digit' + n)) HUD.buyKey(this, n);
      if (I.wasPressed('Escape')) { Input.lastBuyEscT = performance.now(); HUD.closeBuy(); }
    } else if (HUD.radioOpen) {
      c.attack = false; c.attack2 = false;
      if (I.mPressed[0]) HUD.radioConfirm(this);
      if (I.mPressed[2]) HUD.closeRadio(false, this);
      for (let n = 1; n <= 6; n++) if (I.wasPressed('Digit' + n)) HUD.radioKey(this, n);
    } else {
      c.attack = I.mouse[0]; c.attackPressed = I.mPressed[0];
      c.attack2 = I.mouse[2]; c.attack2Pressed = I.mPressed[2];
      c.scopeZoomPressed = bPress('scopeZoom', 'ShiftLeft');
      if (bPress('ping', 'KeyZ') || I.mPressed[1]) this.requestPing();
      const isKnifeArena = this.mode && this.mode.id === 'knife_arena';
      if (isKnifeArena) {
        if (this.client && this.net && typeof FunModes !== 'undefined' && FunModes.MELEE_CYCLE) {
          const mlist = FunModes.MELEE_CYCLE.filter((id) => WEAPONS[id]);
          for (let k = 0; k < Math.min(6, mlist.length); k++) {
            if (I.wasPressed('Digit' + (k + 1))) {
              this.net.send({ t: 'kslot', id: mlist[k] });
              break;
            }
          }
        }
      } else {
        if (I.wasPressed('Digit1')) c.slotReq = 'primary';
        else if (I.wasPressed('Digit2')) c.slotReq = 'secondary';
        else if (I.wasPressed('Digit3')) c.slotReq = (P.inv.zeus && P.slot === 'knife') ? 'zeus' : 'knife';
        else if (I.wasPressed('Digit4')) c.slotReq = 'nade';
        else if (I.wasPressed('Digit5')) c.slotReq = 'c4';
        else if (bPress('lastWeapon', 'KeyQ')) c.slotReq = 'last';
        else if (bPress('nadeHe')) c.slotReq = 'nade:he';
        else if (bPress('nadeFlash')) c.slotReq = 'nade:flash';
        else if (bPress('nadeSmoke')) c.slotReq = 'nade:smoke';
        else if (bPress('nadeMoly')) c.slotReq = 'nade:molotov';
        else if (bPress('nadeDecoy')) c.slotReq = 'nade:decoy';
      }

      if (I.touchSwitch) {
        I.touchSwitch = false;
        if (isKnifeArena) {
          if (typeof FunModes !== 'undefined' && FunModes.MELEE_CYCLE) {
            const mlist = FunModes.MELEE_CYCLE.filter((id) => WEAPONS[id]);
            if (mlist.length) {
              const curId = P.weapon ? P.weapon.id : (P.inv && P.inv.knife ? P.inv.knife.id : mlist[0]);
              const nextId = mlist[(Math.max(0, mlist.indexOf(curId)) + 1) % mlist.length];
              if (this.client && this.net) this.net.send({ t: 'kslot', id: nextId });
              else if (this.mode && typeof this.mode.selectMelee === 'function') this.mode.selectMelee(P, nextId);
            }
          }
        } else {
          const order = ['primary', 'secondary', 'knife', 'zeus', 'nade', 'c4'].filter((s) => s === 'nade' ? GRENADE_ORDER.some((n) => P.inv.nades[n] > 0) : !!P.slotWeapon(s));
          let i = order.indexOf(P.slot); if (i < 0) i = 0;
          if (order.length) c.slotReq = order[(i + 1) % order.length];
        }
      }
      if (I.wheel) {
        if (S.wheelMode === 'jump') {
          c.jump = true; c.jumpPressed = true;
        } else if (!isKnifeArena) {
          const order = ['primary', 'secondary', 'knife', 'zeus', 'nade', 'c4'].filter((s) => s === 'nade' ? GRENADE_ORDER.some((n) => P.inv.nades[n] > 0) : !!P.slotWeapon(s));
          let i = order.indexOf(P.slot); if (i < 0) i = 0;
          if (order.length) c.slotReq = order[(i + (I.wheel > 0 ? 1 : -1) + order.length) % order.length];
        }
      }
    }
    const isParkour = this.mode && this.mode.id === 'parkour';
    const isZombieMode = this.mode && this.mode.id === 'zombie';
    c.reload = isParkour ? false : bPress('reload', 'KeyR');
    c.use = bDown('use', 'KeyE'); c.usePressed = bPress('use', 'KeyE');
    if (bPress('inspect', 'KeyF')) c.inspect = true;
    if (bPress('drop', 'KeyG')) {
      if (isZombieMode && P.isZombie) {
        if (this.client && this.net) this.net.send({ t: 'zact', act: 'rage' });
      } else if (!isParkour) {
        c.drop = true;
      }
    }
    if (this.client && this.net && isZombieMode && P.canBecomeHero && !P.isHero && !P.isZombie && c.usePressed) {
      this.net.send({ t: 'zact', act: 'hero' });
    }
  }
  applyLook(mx, my) {
    const P = this.player;
    if (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen) return;
    const S = Settings.data;
    if (!P.alive || this.spectatorOnly) {
      const k = S.sens * 0.022 * DEG;
      if (this.spectating && this.specFreeCam) {
        this._freeCamYaw = wrapAngle((this._freeCamYaw || 0) - mx * k);
        this._freeCamPitch = clamp((this._freeCamPitch || 0) - my * k * (S.invertY ? -1 : 1), -88 * DEG, 88 * DEG);
        return;
      }
      this.deathYaw = wrapAngle((this.deathYaw || 0) - mx * k);
      this.deathPitch = clamp((this.deathPitch || 0) - my * k * (S.invertY ? -1 : 1), -1.3, 0.5);
      return;
    }
    let sens = S.sens * 0.022 * DEG;
    if (P.scoped && P.def.zoom && P.def.zoom.length) {
      const zFov = P.def.zoom[Math.min(P.scoped - 1, P.def.zoom.length - 1)] || 45;
      const opticSens = (typeof Optics !== 'undefined' && typeof Optics.getSensitivity === 'function')
        ? Optics.getSensitivity(P.weapon || P.def, P.scoped)
        : S.zoomSens;
      sens *= (Number.isFinite(opticSens) ? opticSens : S.zoomSens) * zFov / 90;
    }
    P.yaw = wrapAngle(P.yaw - mx * sens);
    P.pitch = clamp(P.pitch - my * sens * (S.invertY ? -1 : 1), -89 * DEG, 89 * DEG);
  }

  tick(dt) {
    this.time += dt;
    this.tickCount++;
    // 防重入安全定时器派发（回调内调用 clearRoundFx() / later() 不越界不漏触发）
    if (this.timers.length) {
      const due = [];
      for (let i = this.timers.length - 1; i >= 0; i--) {
        if (this.time >= this.timers[i].t) {
          due.push(this.timers[i].fn);
          this.timers.splice(i, 1);
        }
      }
      const gen = this._timerGen || 0;
      for (let i = due.length - 1; i >= 0; i--) {
        if ((this._timerGen || 0) !== gen) break;
        due[i]();
      }
    }
    if (this.client) return this.tickClient(dt);
    if (this.world && typeof this.world.updateDynamic === 'function') this.world.updateDynamic(dt, this.time, this.actors);
    // M01/M05 (#17): 在 preTick() 远端输入校验之前先同步 modeSpeedMul，保证房主校验与本地 simulate 一致
    if (this.net) {
      for (const a of this.actors) {
        if (!a.disconnected) a.modeSpeedMul = this.getModeSpeedMultiplier(a);
      }
      this.net.preTick();
    }
    this.updateBlackboard(dt);
    for (const a of this.actors) if (a.brain && a.alive && !a.disconnected) a.brain.tick(dt);
    for (const a of this.actors) {
      if (a.disconnected) continue;
      if (this.mode && typeof this.mode.canScope === 'function' && !this.mode.canScope(a) && a.scoped) {
        a.scoped = 0;
      }
      // M01 携带减速 & M05 最终阶段加速：在 simulate() 之前写入 modeSpeedMul，保证同 tick 生效且不做滞后速度截断
      a.modeSpeedMul = this.getModeSpeedMultiplier(a);
      if (a.remote) a.netSim(dt); else a.simulate(dt);
      a.updateWeapon(dt);
      if (this.mode && typeof this.mode.canScope === 'function' && !this.mode.canScope(a) && a.scoped) {
        a.scoped = 0;
      }
      if (!a.isPlayer && !a.remote) {
        if (this.spectating && this.specFirstPerson && this.viewTarget === a) {
          if (a.events.length > 16) a.events.splice(0, a.events.length - 16);
        } else a.events.length = 0;   // 机器人没有第一人称动画，非第一人称观战目标直接丢掉事件
      }
    }
    // 角色之间的软碰撞（M05 伪装躲藏者按 propBox 半宽而非硬编码人体半径；远端玩家以对方本机为准不推它）
    const al = this.actors;
    const isPH = !!(this.mode && this.mode.id === 'prophunt');
    for (let i = 0; i < al.length; i++) {
      const a = al[i]; if (!a.alive || a.disconnected) continue;
      const dA = isPH ? this._actorSoftDims(a) : _GAME_DEFAULT_SOFT_DIMS;
      for (let j = i + 1; j < al.length; j++) {
        const b = al[j]; if (!b.alive || b.disconnected) continue;
        const dB = isPH ? this._actorSoftDims(b) : _GAME_DEFAULT_SOFT_DIMS;
        const minD = dA.r + dB.r;
        const maxH = Math.max(dA.h, dB.h);
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z, d = Math.hypot(dx, dz);
        if (d >= minD || Math.abs(b.pos.y - a.pos.y) > maxH) continue;
        let ux, uz;
        if (d < 1e-4) {
          const ang = (a.id * 2.39996 + b.id * 1.1) % (Math.PI * 2);
          ux = Math.cos(ang); uz = Math.sin(ang);
        } else {
          ux = dx / d; uz = dz / d;
        }
        const push = (minD - d) * 0.5, nx = ux * push, nz = uz * push;
        if (!a.remote) this._trySoftPushActor(a, -nx, -nz, isPH, dA);
        if (!b.remote) this._trySoftPushActor(b, nx, nz, isPH, dB);
      }
    }
    this.updateGrenades(dt);
    this.updateDecoys(dt);
    this.updateFires(dt);
    this._stepV9WeaponsAndModes(dt);
    // 在地上捡枪消耗 usePressed 前，先处理异变生化英雄 E 键觉醒
    if (this.mode && typeof this.mode.tryHeroTransform === 'function') this.mode.tryHeroTransform();
    this.updateDrops(dt);
    // F03 动态门 E 键交互：严格排在英雄觉醒、安拆包、地面拾取之后
    this.updateDoorInteractions();
    this.mode.tick(dt);
    this._tickSpottingAndPings(dt);
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordSample === 'function') {
      window.RoundReplay.recordSample(this, { matchGen: this.matchGen, round: (this.mode && this.mode.round) || 1, half: (this.mode && this.mode._halftimeDone) ? 2 : 1 });
    }
    if (typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.update === 'function') {
      window.NadeTrainer.update(dt, this);
    }
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.recordTick) KillcamMVP.recordTick(this, dt);
    if (this.net) this.net.postTick();
    if (this.over) {
      if (!this._mapVoteStarted) this._triggerHostMapVote();
      const hold = typeof HUD !== 'undefined' && HUD.postMatchHold;
      if (!hold) this.overT += dt;
      const voteActive = !!(this.net && typeof Lobby !== 'undefined' && Lobby.mapVote && (Lobby.mapVote.active || !Lobby.mapVote.finalized));
      const limit = voteActive ? 18 : 15;
      this.postMatchRem = Math.max(0, limit - this.overT);
      if (!hold && this.overT >= limit) this.eng.quitToMenu();
    }
  }
  // 加入者：只模拟自己的移动；手雷 / 掉落物 / V9 弹体照房主初速度本地可视化演算
  tickClient(dt) {
    if (this.world && typeof this.world.updateDynamic === 'function') this.world.updateDynamic(dt, this.time, this.actors);
    const P = this.player;
    if (P) P.modeSpeedMul = this.getModeSpeedMultiplier(P);
    if (!this.spectatorOnly) P.simulate(dt);
    if (P.alive && !this.spectatorOnly) {
      const isPH = !!(this.mode && this.mode.id === 'prophunt');
      const dP = isPH ? this._actorSoftDims(P) : _GAME_DEFAULT_SOFT_DIMS;
      for (const b of this.actors) {
        if (b === P || !b.alive || b.disconnected) continue;
        const dB = isPH ? this._actorSoftDims(b) : _GAME_DEFAULT_SOFT_DIMS;
        const minD = dP.r + dB.r;
        const maxH = Math.max(dP.h, dB.h);
        const dx = b.pos.x - P.pos.x, dz = b.pos.z - P.pos.z, d = Math.hypot(dx, dz);
        if (d >= minD || Math.abs(b.pos.y - P.pos.y) > maxH) continue;
        let ux, uz;
        if (d < 1e-4) {
          const ang = (P.id * 2.39996 + b.id * 1.1) % (Math.PI * 2);
          ux = Math.cos(ang); uz = Math.sin(ang);
        } else {
          ux = dx / d; uz = dz / d;
        }
        const push = (minD - d) * 0.5, nx = ux * push, nz = uz * push;
        this._trySoftPushActor(P, -nx, -nz, isPH, dP);
      }
    }
    this.updateGrenades(dt);
    this.updateDecoys(dt);
    this.updateDrops(dt);
    this.updateDoorInteractions();
    this._stepV9ClientVisuals(dt);
    if (P && this.mode && typeof this.mode.canScope === 'function' && !this.mode.canScope(P) && P.scoped) {
      P.scoped = 0;
    }
    for (let i = this.pings.length - 1; i >= 0; i--) {
      this.pings[i].t += dt;
      if (this.pings[i].t >= this.pings[i].ttl) this.pings.splice(i, 1);
    }
    if (this._clientSupply && this._clientSupply.mesh) {
      this._clientSupply.pulseT = (this._clientSupply.pulseT || 0) + dt;
      const ud = this._clientSupply.mesh.userData;
      if (ud && ud.crate) ud.crate.rotation.y += dt * 1.1;
      if (ud && ud.ring) {
        const sc = 1 + Math.sin(this._clientSupply.pulseT * 5) * 0.14;
        ud.ring.scale.set(sc, sc, 1);
      }
    }
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordSample === 'function') {
      window.RoundReplay.recordSample(this, { matchGen: this.matchGen, round: (this.mode && this.mode.round) || 1, half: (this.mode && this.mode._halftimeDone) ? 2 : 1 });
    }
    if (typeof window !== 'undefined' && window.NadeTrainer && typeof window.NadeTrainer.update === 'function') {
      window.NadeTrainer.update(dt, this);
    }
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.recordTick) KillcamMVP.recordTick(this, dt);
    if (!this.spectatorOnly && !this.over && this.net && this.net.predictWeapon) this.net.predictWeapon(dt);
    if (!this.spectatorOnly && !this.over && this.net && this.net.sendInput) this.net.sendInput();
    if (this.over) {
      const hold = typeof HUD !== 'undefined' && HUD.postMatchHold;
      if (!hold) this.overT += dt;
      this.postMatchRem = Math.max(0, 15 - this.overT);
    }
  }
  // 后台不渲染时也要让命中盒跟着角色走（机器人开枪按模型骨骼判定）
  syncModels() {
    for (const a of this.actors) {
      if (!a.alive || a.disconnected || !a.model || a.model.ragdoll) continue;
      a.renderPos.copy(a.pos);
      this.syncHitbox(a, true);
    }
  }
  // 雷达发现与标点寿命推进：放在固定步长 tick 中，避免房主切后台暂停 render 时雷达标记与标点冻结
  _tickSpottingAndPings(dt) {
    const P = this.player;
    this.spotT -= dt;
    if (this.spotT <= 0 && !this.client) {
      this.spotT = 0.15;
      const isFFA = this.mode && this.mode.id === 'ffa';
      for (const e of this.actors) {
        if (!e.alive || e.disconnected || (!isFFA && e.team === P.team && !this.net)) continue;
        const head = this.aimPoint(e, 'head', _g1);
        for (const t of this.actors) {
          if (!t.alive || t.disconnected || !this.isEnemy(t, e)) continue;
          const eye = t.eyePos(_g2);
          if (eye.distanceTo(head) > 80) continue;
          if (t.isPlayer || t.remote) { const f = t.forward(_g3); if (f.dot(_g4.subVectors(head, eye).normalize()) < 0.5) continue; }
          else if (!(t.brain && t.brain.target === e && t.brain.targetVisible)) continue;
          if (this.shouldHideActorRadar(t, e)) continue;
          if (this.visible(eye, head)) {
            e.spottedT = this.time;
            if (!isFFA) this._recordSpot(t.team, e);
            break;
          }
        }
      }
    }
    for (let i = this.pings.length - 1; i >= 0; i--) {
      this.pings[i].t += dt;
      if (this.pings[i].t >= this.pings[i].ttl) this.pings.splice(i, 1);
    }
  }
  idleCmd() { const c = this.player.cmd; Object.assign(c, newCmd(), { duck: this.crouchToggle && c.duck }); }

  _currentRound() {
    if (this.mode && Number.isSafeInteger(this.mode.round) && this.mode.round >= 0) return this.mode.round;
    if (Number.isSafeInteger(this._dropRound) && this._dropRound >= 0) return this._dropRound;
    return 0;
  }

  // ---------------- 回合清场 / C4（房主与加入者共用） ----------------
  clearRoundFx(remoteRound, clearDropVer) {
    const targetRound = (Number.isSafeInteger(remoteRound) && remoteRound >= 0) ? remoteRound : this._currentRound();
    if (typeof Effects !== 'undefined' && Effects.clearRound) Effects.clearRound();
    if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.beginRound === 'function') {
      window.VolumetricUtil.beginRound(targetRound);
    }
    if (remoteRound != null) this.world?.beginBreakableRound?.(remoteRound);
    else this.world?.resetBreakables?.(targetRound);
    if (this.world && typeof this.world.resetDynamic === 'function') this.world.resetDynamic();
    if (this.world && typeof this.world.resetDoors === 'function') this.world.resetDoors(targetRound);
    if (this.world && typeof this.world.resetMicroProps === 'function') this.world.resetMicroProps(targetRound);
    if (this._clientSupply) {
      if (this._clientSupply.mesh) { this.scene.remove(this._clientSupply.mesh); disposeObj(this._clientSupply.mesh); }
      this._clientSupply = null;
    }
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.onRoundStart) KillcamMVP.onRoundStart();
    this._ensureDropSyncState();
    const hasRemoteRound = Number.isSafeInteger(remoteRound) && remoteRound >= 0;
    const validClearVer = Number.isSafeInteger(clearDropVer) && clearDropVer >= 0 ? clearDropVer : null;
    if (!this.client) {
      this._dropVer = (this._dropVer || 0) + 1;
      const nextRound = hasRemoteRound ? remoteRound : ((this.mode && Number.isSafeInteger(this.mode.round) && this.mode.round >= 0) ? this.mode.round : this._dropRound);
      this._purgeLocalDropsForRound(this._dropRound);
      this._dropRound = Math.max(this._dropRound, nextRound);
    } else {
      const prevRound = this._dropRound;
      if (hasRemoteRound && remoteRound > prevRound) {
        this._purgeLocalDropsForRound(prevRound);
        this._dropRound = remoteRound;
        this._dropFullVer = -1;
        this._dropFullHasSeq = false;
        this._dropFullSeq = 0;
        this._dropEventVer = -1;
        if (this.mode && remoteRound > (this.mode.round || 0)) this.mode.round = remoteRound;
      } else {
        this._purgeLocalDropsForRound(prevRound, validClearVer);
      }
    }
    for (const gr of this.grenades) { if (gr.mesh) { this.scene.remove(gr.mesh); disposeObj(gr.mesh); } } this.grenades.length = 0;
    for (const dc of this.decoys) { if (dc.mesh) { this.scene.remove(dc.mesh); disposeObj(dc.mesh); } } this.decoys.length = 0;
    this.decoyBlips.length = 0;
    this.fires.length = 0;
    this.pings.length = 0;
    this._clearV9Visuals(true);
    if (this._botRadioTracker && typeof this._botRadioTracker.reset === 'function') this._botRadioTracker.reset();
    if (typeof Sound !== 'undefined' && typeof Sound.clearTinnitus === 'function') Sound.clearTinnitus();
    for (const r of this.ragdolls) r.dispose(); this.ragdolls.length = 0;
    if (this.mode) { if (this.mode.clearBomb) this.mode.clearBomb(); else if (this.mode.clearMesh) this.mode.clearMesh(); }
    this.timers.length = 0;
    this._timerGen = (this._timerGen || 0) + 1;
    this.emit({ t: 'clr' });
  }
  bombModel(pos, yaw) {
    const m = Models.thirdPerson('c4');
    m.group.position.set(pos.x, pos.y + 0.03, pos.z); m.group.rotation.y = yaw;
    this.scene.add(m.group);
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.02, 0.02) }));
    light.position.set(0.0, 0.1, -0.03); m.group.add(light);
    return { group: m.group, light };
  }
  c4Fx(pos) {
    Effects.explosion(pos); Effects.explosion(pos.clone().add(_g1.set(0, 1.5, 0)));
    this.playAt('c4boom', pos, { vol: 2.0, ref: 25, roll: 0.5, rev: 0.8, net: false });
    Effects.light(pos.clone().add(_g1.set(0, 2, 0)), 90, 0.8, 0xffa040, 45);
    const dc = this.camera.position.distanceTo(pos);
    this.shake = clamp(2 - dc / 30, 0.3, 2);
    if (dc < 25) {
      this.flashAmt = Math.max(this.flashAmt, clamp(1 - dc / 25, 0, 0.8));
      this.flashHold = 0.1;
      Sound.deafen(clamp(1 - dc / 30, 0.2, 0.9), 2.5);
    }
    if (dc < 30 && typeof Sound !== 'undefined' && typeof Sound.triggerExplosionTinnitus === 'function') {
      Sound.triggerExplosionTinnitus(dc, clamp(1 - dc / 30, 0.25, 1.0));
    }
    this.emit({ t: 'c4x', p: _nv(pos) });
  }

  setSpecHidden(target) {
    const prev = this._hiddenSpec;
    if (prev && prev !== target) {
      if (prev.model && !prev.model.ragdoll && !prev.isPlayer && prev.model.layer === 2) {
        prev.model.layer = 0;
        prev.model.root.traverse((o) => o.layers.set(0));
      }
      this._hiddenSpec = null;
    }
    if (target && !target.isPlayer && target.model && !target.model.ragdoll) {
      if (target.model.layer !== 2) {
        target.model.layer = 2;
        target.model.root.traverse((o) => o.layers.set(2));
      }
      this._hiddenSpec = target;
    }
  }
  nextSpectate(dir) {
    const isFFA = this.mode && this.mode.id === 'ffa';
    let list = this.actors.filter((a) => a.alive && !a.disconnected && a !== this.player && (this.spectatorOnly || isFFA || a.team === this.player.team));
    if (!list.length && this.spectatorOnly) list = this.actors.filter((a) => a.alive && !a.disconnected);
    // M05 捉迷藏严格观战防泄密：按模式过滤器屏蔽不可见的躲藏者
    if (this.mode && typeof this.mode.getSpectatorFilter === 'function') {
      const filt = this.mode.getSpectatorFilter(this.player);
      if (typeof filt === 'function') {
        list = list.filter((a) => filt(a));
      } else if (filt && typeof filt === 'object') {
        if (Array.isArray(filt.allowedTeams) && filt.allowedTeams.length) {
          list = list.filter((a) => filt.allowedTeams.includes(a.team));
        }
        if (filt.hideHiders || filt.blockEnemyHiders) {
          list = list.filter((a) => a.team !== 'T' || (this.player && this.player.team === 'T' && !this.spectatorOnly));
        }
      }
    }
    if (!list.length) { this.viewTarget = null; return; }
    let i = list.indexOf(this.viewTarget);
    i = (i + dir + list.length) % list.length;
    this.viewTarget = list[i];
  }
  _clampFreeCamPos(p) {
    let minX = -60, maxX = 60, minZ = -60, maxZ = 60, minY = 0.5, maxY = 28;
    const wb = this.world && this.world.bounds;
    if (wb) {
      if (typeof wb.minX === 'number') minX = wb.minX;
      if (typeof wb.maxX === 'number') maxX = wb.maxX;
      if (typeof wb.minZ === 'number') minZ = wb.minZ;
      if (typeof wb.maxZ === 'number') maxZ = wb.maxZ;
      if (typeof wb.minY === 'number') minY = wb.minY;
      if (typeof wb.maxY === 'number') maxY = wb.maxY;
    } else if (this.map && this.map.shadowBounds && typeof this.map.shadowBounds === 'object' && !Array.isArray(this.map.shadowBounds)) {
      const sb = this.map.shadowBounds;
      minX = (typeof sb.l === 'number' ? sb.l : -56) - 6;
      maxX = (typeof sb.r === 'number' ? sb.r : 56) + 6;
      minZ = (typeof sb.b === 'number' ? sb.b : -56) - 6;
      maxZ = (typeof sb.t === 'number' ? sb.t : 56) + 6;
    } else if (this.world && typeof this.world.min === 'number' && typeof this.world.n === 'number' && typeof this.world.cell === 'number') {
      minX = this.world.min - 4;
      maxX = this.world.min + this.world.n * this.world.cell + 4;
      minZ = minX;
      maxZ = maxX;
    }
    p.x = clamp(p.x, minX, maxX);
    p.y = clamp(p.y, minY, maxY);
    p.z = clamp(p.z, minZ, maxZ);
    return p;
  }
  toggleSpecXray() {
    if (!this.spectating && !this.spectatorOnly) return false;
    // M05 捉迷藏禁止观战透视泄露躲藏者位置
    if (this.mode && this.mode.id === 'prophunt') {
      const filt = typeof this.mode.getSpectatorFilter === 'function' ? this.mode.getSpectatorFilter(this.player) : null;
      if (!filt || filt.allowXray !== true) {
        this.specXray = false;
        return false;
      }
    }
    this.specXray = !this.specXray;
    if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click', { vol: 0.38 });
    return this.specXray;
  }

  // ---------------- Batch 5 (M01–M06 / W01–W08) 运行时桥接方法 ----------------
  getModeSpeedMultiplier(a) {
    const mode = this.mode;
    if (!a || !mode) return 1.0;
    const hasCarry = typeof mode.getCarrySpeedMultiplier === 'function';
    const hasSpeed = typeof mode.getSpeedMultiplier === 'function';
    const snap = mode._v9Snap || mode._modeSnap;
    const mid = mode.id || mode.mode || '';
    if (!hasCarry && !hasSpeed && !snap && mid !== 'heist' && mid !== 'prophunt') return 1.0;
    let mul = 1.0;
    let usedMethod = false;
    if (hasCarry) {
      const c = Number(mode.getCarrySpeedMultiplier(a));
      if (Number.isFinite(c) && c > 0) { mul *= c; usedMethod = true; }
    }
    if (hasSpeed) {
      const s = Number(mode.getSpeedMultiplier(a));
      if (Number.isFinite(s) && s > 0) { mul *= s; usedMethod = true; }
    }
    if (!usedMethod && typeof ModesV9 !== 'undefined' && typeof ModesV9.getModeSpeedMultiplier === 'function') {
      const m = Number(ModesV9.getModeSpeedMultiplier(snap || mode, a));
      if (Number.isFinite(m) && m > 0) mul *= m;
    }
    return mul;
  }
  nextShotEventId(actorId) {
    this._shotEventSeq = (this._shotEventSeq || 0) + 1;
    return 'shot_' + (actorId != null ? actorId : 0) + '_' + this._shotEventSeq;
  }
  _trySoftPushActor(a, dx, dz, isPH, softDims) {
    if (!a || !this.world || (Math.abs(dx) < 1e-9 && Math.abs(dz) < 1e-9)) return false;
    const W = this.world;
    const isPropCandidate = !!(isPH && (a.isProp || a.propId || a.propDisguiseId || a.propBox || a._propDisguised));
    let hull = null;
    if (typeof a.getCollisionHull === 'function') {
      const ch = a.getCollisionHull();
      if (ch && (ch.isProp || Math.abs(ch.hx - ch.hz) > 1e-4)) hull = ch;
    }
    if (!hull && isPropCandidate) {
      const box = (this.mode && typeof this.mode.getPropOrientedBox === 'function' ? this.mode.getPropOrientedBox(a) : null)
        || (typeof ModesV9 !== 'undefined' && typeof ModesV9.getPropOrientedBox === 'function' ? ModesV9.getPropOrientedBox(a) : null)
        || a.propBox;
      if (box) {
        const hx = Number.isFinite(box.hx) ? box.hx : (Number.isFinite(box.maxX) && Number.isFinite(box.minX) ? (box.maxX - box.minX) * 0.5 : PHYS.hullHalf);
        const hz = Number.isFinite(box.hz) ? box.hz : (Number.isFinite(box.maxZ) && Number.isFinite(box.minZ) ? (box.maxZ - box.minZ) * 0.5 : PHYS.hullHalf);
        const h = Number.isFinite(box.hy) ? box.hy * 2 : (Number.isFinite(box.h) ? box.h : (Number.isFinite(box.maxY) && Number.isFinite(box.minY) ? (box.maxY - box.minY) : (typeof a.hullH === 'function' ? a.hullH() : PHYS.standH)));
        hull = { isProp: true, hx: Math.max(0.18, hx), hz: Math.max(0.18, hz), h: Math.max(0.35, h) };
      }
    }
    if (hull && (hull.isProp || Math.abs(hull.hx - hull.hz) > 1e-4) && typeof W.overlapHullXZ === 'function') {
      const bounds = typeof a._getPropMapBounds === 'function' ? a._getPropMapBounds() : null;
      const fits = (cx, cz) => {
        if (bounds) {
          if (cx - hull.hx < bounds.minX - 1e-4 || cx + hull.hx > bounds.maxX + 1e-4) return false;
          if (cz - hull.hz < bounds.minZ - 1e-4 || cz + hull.hz > bounds.maxZ + 1e-4) return false;
        }
        return !W.overlapHullXZ(cx, a.pos.y, cz, hull.hx, hull.hz, hull.h);
      };
      const tx = a.pos.x + dx;
      const tz = a.pos.z + dz;
      if (fits(tx, tz)) {
        a.pos.x = tx;
        a.pos.z = tz;
        return true;
      }
      let moved = false;
      if (Math.abs(dx) > 1e-9 && fits(a.pos.x + dx, a.pos.z)) {
        a.pos.x += dx;
        moved = true;
      }
      if (Math.abs(dz) > 1e-9 && fits(a.pos.x, a.pos.z + dz)) {
        a.pos.z += dz;
        moved = true;
      }
      return moved;
    }
    const hw = Math.max(0.2, Math.min(PHYS.hullHalf, (softDims && softDims.r) || PHYS.hullHalf));
    const hh = typeof a.hullH === 'function' ? a.hullH() : PHYS.standH;
    if (!W.overlapHull(a.pos.x + dx, a.pos.y, a.pos.z + dz, hw, hh)) {
      a.pos.x += dx;
      a.pos.z += dz;
      return true;
    }
    return false;
  }
  _actorSoftDims(a) {
    if (a && this.mode && this.mode.id === 'prophunt' && (a.propId || a.propDisguiseId || a.propBox || a._propDisguised)) {
      const box = (typeof this.mode.getPropOrientedBox === 'function' ? this.mode.getPropOrientedBox(a) : null)
        || (typeof ModesV9 !== 'undefined' && typeof ModesV9.getPropOrientedBox === 'function' ? ModesV9.getPropOrientedBox(a) : null)
        || a.propBox;
      if (box) {
        const hx = Number.isFinite(box.hx) ? box.hx : (Number.isFinite(box.maxX) && Number.isFinite(box.minX) ? (box.maxX - box.minX) * 0.5 : 0.4);
        const hz = Number.isFinite(box.hz) ? box.hz : (Number.isFinite(box.maxZ) && Number.isFinite(box.minZ) ? (box.maxZ - box.minZ) * 0.5 : 0.4);
        const h = Number.isFinite(box.hy) ? box.hy * 2 : (Number.isFinite(box.maxY) && Number.isFinite(box.minY) ? (box.maxY - box.minY) : 1.6);
        return { r: Math.max(0.18, Math.min(1.1, Math.max(hx, hz))), h: Math.max(0.4, h) };
      }
    }
    return _GAME_DEFAULT_SOFT_DIMS;
  }
  // W07 (#23): 统一本局信号枪冷却与模式门禁校验（与 fireFlare 使用同一 _v9Flares 实例）
  canFireFlare(actor, now) {
    const mgr = this._v9Flares || this._flareMgr;
    if (!mgr) return { ok: false, reason: 'unavailable', cooldownLeft: 0 };
    const t = Number.isFinite(now) ? now : this.time;
    const modeId = (this.mode && this.mode.id) || (this.opts && this.opts.mode) || 'comp';
    if (typeof mgr.canActorFire === 'function') {
      return mgr.canActorFire(actor, t, modeId, this.opts);
    }
    if (typeof mgr.canUseFlare === 'function') {
      const gate = mgr.canUseFlare(modeId, this.opts);
      if (gate === false || (gate && gate.ok === false)) {
        return { ok: false, reason: (gate && gate.reason) || 'entertainment_only', cooldownLeft: 0 };
      }
    }
    return { ok: true, cooldownLeft: 0 };
  }
  canActorScope(a) {
    if (!a) return false;
    if (this.mode && typeof this.mode.canScope === 'function') return !!this.mode.canScope(a);
    return true;
  }
  shouldHideActorTag(viewer, target) {
    if (!target || !this.mode) return false;
    if (typeof this.mode.shouldHideNametag === 'function') return !!this.mode.shouldHideNametag(viewer, target);
    return false;
  }
  shouldHideActorRadar(viewer, target) {
    if (!target || !this.mode) return false;
    if (typeof this.mode.shouldHideRadarDot === 'function') return !!this.mode.shouldHideRadarDot(viewer, target);
    return false;
  }
  prophuntDisguise(actor, propId) {
    const a = actor || this.player;
    if (!a || !a.alive) return { ok: false, reason: 'dead' };
    if (this.client && this.net) {
      this.net.send({ t: 'ph_act', act: 'disguise', propId });
      return { ok: true, pending: true };
    }
    if (this.mode && typeof this.mode.disguiseAs === 'function') {
      const res = this.mode.disguiseAs(a, propId);
      if (res && res.ok) {
        a.propId = propId;
        a.propDisguiseId = propId;
        if (a.isPlayer && typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click', { vol: 0.45 });
        if (this.net && this.net.host && this.net.forceStateSync) this.net.forceStateSync();
      } else if (a.isPlayer && typeof Sound !== 'undefined' && Sound.play) {
        Sound.play('ui_deny', { vol: 0.45 });
      }
      return res;
    }
    return { ok: false, reason: 'unsupported' };
  }
  prophuntToggleLock(actor) {
    const a = actor || this.player;
    if (!a || !a.alive) return false;
    if (this.client && this.net) {
      this.net.send({ t: 'ph_act', act: 'lock' });
      return true;
    }
    if (this.mode && typeof this.mode.toggleLockFacing === 'function') {
      const locked = this.mode.toggleLockFacing(a);
      const isLocked = typeof locked === 'object' ? !!locked.locked : !!locked;
      a.propFacingLocked = isLocked;
      a.facingLocked = isLocked;
      if (a.isPlayer && typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click', { vol: 0.4 });
      return isLocked;
    }
    return false;
  }
  // W06 弓弩物理弩箭发射
  fireCrossbowBolt(sh, eye, dir, def) {
    if (!sh || !eye || !dir) return null;
    const wDef = def || (typeof WEAPONS !== 'undefined' && WEAPONS.crossbow) || { id: 'crossbow', name: '战术弓弩', damage: 92, boltSpeed: 68, boltGravity: 9.8, armorPen: 0.8 };
    const mgr = this._v9Bolts;
    if (!mgr || typeof mgr.spawnBolt !== 'function') return null;
    const bolt = mgr.spawnBolt({
      origin: eye.clone(),
      dir: dir.clone().normalize(),
      owner: sh,
      ownerId: sh.id,
      team: sh.team,
      def: wDef,
      speed: wDef.boltSpeed || 68,
      gravity: (wDef.boltGravity || 9.8) * ((this.opts && this.opts.lowGrav) ? 0.48 : 1),
      spawnedAt: this.time,
    });
    if (!bolt) return null;
    if (!this.client && this.net && this.net.host) {
      this.emit({ t: 'v9_bolt', id: bolt.boltId || bolt.id, o: _nv(eye), d: _nv(dir), a: sh.id, tm: sh.team });
    }
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        type: 'shot',
        absTime: this.time,
        actorId: sh.id,
        actorName: sh.name,
        team: sh.team,
        pos: eye,
        weaponId: wDef.id,
        weaponName: wDef.name,
        boltId: bolt.boltId || bolt.id,
        visibleToTeams: [sh.team],
      });
    }
    return bolt;
  }
  // W07 信号枪发射（仅娱乐/自定义/靶场模式可用，统一经 canFireFlare 校验冷却与模式）
  fireFlare(sh, eye, dir, def, mode) {
    if (!sh || !eye || !dir) return { ok: false, reason: 'invalid' };
    const mgr = this._v9Flares || this._flareMgr;
    if (!mgr) return { ok: false, reason: 'unavailable' };
    const modeId = (this.mode && this.mode.id) || (this.opts && this.opts.mode) || 'comp';
    const gate = this.canFireFlare(sh, this.time);
    if (!gate || gate.ok === false) {
      if (sh.isPlayer && typeof HUD !== 'undefined' && HUD.center) {
        if (gate && gate.reason === 'cooldown') {
          HUD.center(`信号枪冷却中 (${Math.ceil(gate.cooldownLeft || 0)}s)`, '', 1.4);
        } else {
          HUD.center('信号枪仅限娱乐/自定义房间使用', '', 1.8);
        }
      }
      return gate || { ok: false, reason: 'entertainment_only' };
    }
    const flareMode = mode || (sh.weapon && sh.weapon.flareMode) || 'mark';
    const res = mgr.fireFlare({
      origin: eye.clone(),
      dir: dir.clone().normalize(),
      owner: sh,
      ownerId: sh.id,
      team: sh.team,
      mode: flareMode,
      flareMode,
      now: this.time,
      modeId,
      opts: this.opts,
    });
    if (res && res.ok !== false && !this.client && this.net && this.net.host) {
      const fObj = res.flare || res;
      const cdSec = Number.isFinite(Number(res.cooldownSec)) ? Number(res.cooldownSec) : 20;
      this.emit({
        t: 'v9_flare',
        id: fObj.flareId || fObj.id,
        o: _nv(eye),
        d: _nv(dir),
        a: sh.id,
        tm: sh.team,
        fm: flareMode,
        cd: cdSec,
        readyAt: this.time + cdSec,
      });
    }
    return res;
  }
  // W08 可回收飞刀投掷
  throwKnifeProjectile(sh, eye, dir, def) {
    if (!sh || !eye || !dir) return null;
    const wDef = def || (typeof WEAPONS !== 'undefined' && WEAPONS.throwing_knife) || { id: 'throwing_knife', name: '战术飞刀', damage: 115, killBadge: 'throwing_knife', isMapTrap: false };
    const mgr = this._v9Knives;
    if (!mgr || typeof mgr.throwKnife !== 'function') return null;
    const res = mgr.throwKnife({
      origin: eye.clone(),
      dir: dir.clone().normalize(),
      owner: sh,
      ownerId: sh.id,
      team: sh.team,
      def: wDef,
      spawnedAt: this.time,
    });
    const kObj = (res && res.knife) || res;
    if (!kObj) return null;
    const kid = kObj.knifeId || kObj.id;
    if (!this.client && this.net && this.net.host) {
      this.emit({ t: 'v9_knife', id: kid, o: _nv(eye), d: _nv(dir), a: sh.id, tm: sh.team });
    }
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        eventId: 'v9_knife_throw_' + kid,
        type: 'shot',
        absTime: this.time,
        matchGen: this.matchGen || 1,
        round: (this.mode && this.mode.round) || 1,
        actorId: sh.id,
        actorName: sh.name,
        team: sh.team,
        pos: eye,
        weaponId: wDef.id || 'throwing_knife',
        weaponName: wDef.name || '战术飞刀',
        knifeId: kid,
        visibleToTeams: [sh.team],
      });
    }
    return kObj;
  }
  _stepV9WeaponsAndModes(dt) {
    const W = this.world;
    const worldRay = (o, d, maxD) => {
      if (!W || typeof W.raycast !== 'function') return null;
      const h = W.raycast(o.x, o.y, o.z, d.x, d.y, d.z, maxD, this._rh);
      if (!h) return null;
      return {
        t: h.t,
        dist: h.t,
        point: new THREE.Vector3(o.x + d.x * h.t, o.y + d.y * h.t, o.z + d.z * h.t),
        normal: new THREE.Vector3(h.nx || 0, h.ny || 1, h.nz || 0),
        mat: (h.box && h.box.mat) || 'stone',
      };
    };
    const hitActors = (fromPos, toPos, maxD, proj) => {
      const dx = toPos.x - fromPos.x, dy = toPos.y - fromPos.y, dz = toPos.z - fromPos.z;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-6) return null;
      const dirVec = _g4.set(dx / len, dy / len, dz / len);
      const excl = new Set();
      const ownId = proj && proj.ownerId != null ? proj.ownerId : null;
      for (const a of this.actors) if (ownId != null && a.id === ownId) excl.add(a);
      const ah = this.rayActors(fromPos.x, fromPos.y, fromPos.z, dirVec, Math.min(maxD, len), excl);
      if (!ah) return null;
      return {
        actor: ah.actor,
        actorId: ah.actor.id,
        t: ah.t,
        dist: ah.t,
        group: ah.group,
        point: new THREE.Vector3(fromPos.x + dirVec.x * ah.t, fromPos.y + dirVec.y * ah.t, fromPos.z + dirVec.z * ah.t),
      };
    };

    // W06 弓弩物理弩箭步进（真实飞行+重力+遮挡+单发 boltId 去重结算+权威命中终点事件）
    if (this._v9Bolts && typeof this._v9Bolts.step === 'function') {
      this._v9Bolts.step(dt, {
        worldRaycast: worldRay,
        hitActors,
        actors: this.actors,
        ff: !!(this.opts && this.opts.ff),
        onHit: (ev) => {
          if (!ev || !ev.actor || !ev.actor.alive) return;
          const att = this.actors.find((x) => x.id === ev.ownerId) || null;
          const v = ev.actor;
          const wDef = (typeof WEAPONS !== 'undefined' && WEAPONS.crossbow) || { id: 'crossbow', name: '战术弓弩', damage: 92, armorPen: 0.8 };
          const grp = ev.group || 'chest';
          const dmg = Number.isFinite(ev.damage) ? ev.damage : ((wDef.damage || 92) * (grp === 'head' ? 2.6 : (GROUP_MULT[grp] || 1)));
          const bDir = ev.dir ? new THREE.Vector3(ev.dir.x || 0, ev.dir.y || 0, ev.dir.z || -1).normalize() : new THREE.Vector3(0, 0, -1);
          const pt = ev.point ? new THREE.Vector3(ev.point.x || 0, ev.point.y || 0, ev.point.z || 0) : v.pos;
          this.applyDamage(v, att, dmg, grp, wDef, bDir, pt, false, false, { boltId: ev.boltId });
          const bSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('bolt_impact')) ? 'bolt_impact' : 'imp_flesh';
          this.playAt(bSnd, pt, { vol: 0.78, ref: 3, maxDist: 30, net: false });
          if (!this.client && this.net && this.net.host) {
            this.emit({
              t: 'v9_bolt_hit',
              boltId: ev.boltId,
              id: ev.boltId,
              p: _nv(pt),
              hitActorId: v.id,
              stuck: false,
              ow: ev.ownerId != null ? ev.ownerId : null,
            });
          }
          if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            window.RoundReplay.recordEvent({
              eventId: 'v9_bolt_hit_' + ev.boltId,
              type: 'v9_bolt_hit',
              absTime: this.time,
              matchGen: this.matchGen || 1,
              round: (this.mode && this.mode.round) || 1,
              half: (this.mode && this.mode._halftimeDone) ? 2 : 1,
              actorId: ev.ownerId != null ? ev.ownerId : '',
              targetId: v.id,
              boltId: ev.boltId,
              hitActorId: v.id,
              stuck: false,
              pos: pt,
              impactPos: pt,
              p: pt,
              weaponId: 'crossbow',
              visibleToTeams: ['CT', 'T'],
            });
          }
        },
        onWorldHit: (wev) => {
          const pt = wev && wev.point ? new THREE.Vector3(wev.point.x || 0, wev.point.y || 0, wev.point.z || 0) : null;
          const nrm = wev && wev.normal ? new THREE.Vector3(wev.normal.x || 0, wev.normal.y || 1, wev.normal.z || 0) : new THREE.Vector3(0, 1, 0);
          try { if (typeof Effects !== 'undefined' && Effects.impact && pt) Effects.impact(pt, nrm, 'stone', null, false); } catch (_) { /* headless */ }
          const bSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('bolt_impact')) ? 'bolt_impact' : 'imp_wood';
          if (pt) this.playAt(bSnd, pt, { vol: 0.65, ref: 3, maxDist: 28, net: false });
          if (pt && !this.client && this.net && this.net.host) {
            this.emit({
              t: 'v9_bolt_hit',
              boltId: wev.boltId,
              id: wev.boltId,
              p: _nv(pt),
              n: _nv(nrm),
              hitActorId: null,
              stuck: true,
            });
          }
          if (pt && typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            window.RoundReplay.recordEvent({
              eventId: 'v9_bolt_hit_' + wev.boltId,
              type: 'v9_bolt_hit',
              absTime: this.time,
              matchGen: this.matchGen || 1,
              round: (this.mode && this.mode.round) || 1,
              half: (this.mode && this.mode._halftimeDone) ? 2 : 1,
              boltId: wev.boltId,
              hitActorId: null,
              stuck: true,
              pos: pt,
              impactPos: pt,
              p: pt,
              weaponId: 'crossbow',
              visibleToTeams: ['CT', 'T'],
            });
          }
        },
      });
    }

    // W07 信号枪步进（区域标记 / 空投补给 / 无效落点校验 / 权威落点同步）
    if (this._v9Flares && typeof this._v9Flares.step === 'function') {
      this._v9Flares.step(dt, {
        now: this.time,
        worldRaycast: worldRay,
        checkOpenSky: (pt) => {
          if (!W || typeof W.raycast !== 'function' || !pt) return true;
          const upHit = W.raycast(pt.x, pt.y + 0.35, pt.z, 0, 1, 0, 48, this._rh);
          return !upHit;
        },
        checkBounds: (pt) => {
          if (!pt) return false;
          const lim = 95;
          return Math.abs(pt.x) <= lim && Math.abs(pt.z) <= lim && pt.y >= -6 && pt.y <= 45;
        },
        onLand: (zone, crate) => {
          const fSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('flare_burn')) ? 'flare_burn' : 'smoke';
          const zPt = zone && zone.pos ? new THREE.Vector3(zone.pos.x, zone.pos.y, zone.pos.z) : null;
          if (zPt) this.playAt(fSnd, zPt, { vol: 0.7, ref: 5, maxDist: zone.visibleRadiusM || 28, net: false });
          if (zone && zPt) {
            const cPos = (crate && crate.pos) ? crate.pos : (zone.dropPos || zone.pos);
            const crateId = (crate && crate.crateId) || zone.crateId || null;
            if (!this.client && this.net && this.net.host) {
              this.emit({
                t: 'v9_flare_land',
                flareId: zone.flareId,
                id: zone.flareId,
                p: _nv(zone.pos),
                dropPos: _nv(cPos),
                crateId,
                kind: zone.mode || 'mark',
                tm: zone.team || 'CT',
                ow: zone.ownerId || 0,
                invalid: false,
              });
            }
            if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
              window.RoundReplay.recordEvent({
                eventId: 'v9_flare_land_' + zone.flareId,
                type: 'v9_flare_land',
                absTime: this.time,
                matchGen: this.matchGen || 1,
                round: (this.mode && this.mode.round) || 1,
                half: (this.mode && this.mode._halftimeDone) ? 2 : 1,
                actorId: zone.ownerId != null ? zone.ownerId : '',
                team: zone.team || 'CT',
                flareId: zone.flareId,
                crateId,
                kind: zone.mode || 'mark',
                pos: zPt,
                impactPos: zPt,
                p: zPt,
                dropPos: new THREE.Vector3(cPos.x || 0, cPos.y || 0, cPos.z || 0),
                weaponId: 'flare_gun',
                visibleToTeams: ['CT', 'T'],
              });
            }
          }
        },
        onInvalidLanding: (invEv) => {
          const owner = this.actors.find((x) => x.id === (invEv && invEv.ownerId)) || null;
          if (owner && owner.isPlayer && typeof HUD !== 'undefined' && HUD.center) {
            HUD.center('信号枪落点无效 · 冷却已退还', '', 2.0, (invEv && invEv.message) || '落点超出安全区域');
          }
          if (invEv && !this.client && this.net && this.net.host) {
            this.emit({
              t: 'v9_flare_land',
              flareId: invEv.flareId,
              id: invEv.flareId,
              p: _nv(invEv.pos || { x: 0, y: 0, z: 0 }),
              kind: invEv.mode || 'mark',
              tm: invEv.team || 'CT',
              ow: invEv.ownerId || 0,
              invalid: true,
              reason: invEv.reason || 'invalid_surface',
              readyAt: this.time,
            });
          }
        },
        onSupplySpawn: (crate) => {
          if (!crate) return;
          const cid = crate.crateId || crate.id;
          if (!this._v9SupplyCrates.some((x) => x && (x.crateId === cid || x.id === cid))) {
            this._v9SupplyCrates.push(crate);
          }
          if (!this.client && this.net && this.net.host) {
            this.emit({ t: 'v9_supply', id: cid, flareId: crate.flareId || null, p: _nv(crate.pos), tm: crate.team || 'CT', ow: crate.ownerId || 0 });
          }
        },
      });
      // 补给箱拾取（仅归属方/友方或开放归属可领取，领取后一次性移除）
      for (let ci = this._v9SupplyCrates.length - 1; ci >= 0; ci--) {
        const cr = this._v9SupplyCrates[ci];
        if (!cr || cr.claimed || cr.claimedBy != null) { this._v9SupplyCrates.splice(ci, 1); continue; }
        for (const a of this.actors) {
          if (!a.alive || a.disconnected || !cr.pos) continue;
          if (cr.team && a.team !== cr.team) continue;
          const dx = a.pos.x - cr.pos.x, dz = a.pos.z - cr.pos.z;
          if (dx * dx + dz * dz <= 2.1 * 2.1 && Math.abs(a.pos.y - cr.pos.y) <= 1.8) {
            if (typeof this._v9Flares.claimSupplyCrate === 'function') this._v9Flares.claimSupplyCrate(cr.crateId || cr.id, a);
            cr.claimed = true;
            a.hp = Math.min(a.maxHp || 100, a.hp + 45);
            a.armor = 100; a.helmet = true;
            if (a.inv && a.inv.primary && a.inv.primary.def) a.inv.primary.reserve = Math.max(a.inv.primary.reserve, a.inv.primary.def.reserve || 90);
            if (a.inv && a.inv.secondary && a.inv.secondary.def) a.inv.secondary.reserve = Math.max(a.inv.secondary.reserve, a.inv.secondary.def.reserve || 48);
            if (a.isPlayer && typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_buy', { vol: 0.6 });
            if (!this.client && this.net && this.net.host) {
              this.emit({ t: 'v9_supply_claim', id: cr.crateId || cr.id, by: a.id });
            }
            this._v9SupplyCrates.splice(ci, 1);
            break;
          }
        }
      }
    }

    // W08 飞刀步进（飞行命中专属徽章 + 插地/插墙单次回收 + 权威落点同步 + 永不与地图陷阱混淆）
    if (this._v9Knives && typeof this._v9Knives.step === 'function') {
      this._v9Knives.step(dt, {
        now: this.time,
        worldRaycast: worldRay,
        hitActors,
        actors: this.actors,
        ff: !!(this.opts && this.opts.ff),
        onKillOrHit: (ev) => {
          if (!ev || !ev.actor || !ev.actor.alive) return;
          const att = this.actors.find((x) => x.id === ev.ownerId) || null;
          const v = ev.actor;
          const wDef = (typeof WEAPONS !== 'undefined' && WEAPONS.throwing_knife) || { id: 'throwing_knife', name: '战术飞刀', damage: 115, killBadge: 'throwing_knife', isMapTrap: false };
          const grp = ev.group || 'chest';
          const dmg = Number.isFinite(ev.damage) ? ev.damage : ((wDef.damage || 115) * (grp === 'head' ? 2.0 : 1.0));
          const kDir = ev.dir ? new THREE.Vector3(ev.dir.x || 0, ev.dir.y || 0, ev.dir.z || -1).normalize() : new THREE.Vector3(0, 0, -1);
          const pt = ev.point ? new THREE.Vector3(ev.point.x || 0, ev.point.y || 0, ev.point.z || 0) : v.pos;
          this.applyDamage(v, att, dmg, grp, wDef, kDir, pt, false, false, {
            throwingKnife: true,
            knifeId: ev.knifeId,
          });
        },
        onStick: (st) => {
          const sSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('knife_stick')) ? 'knife_stick' : 'knife_wall';
          const recSrc = (st && (st.recoverPos || st.pos)) || null;
          const hitSrc = (st && (st.hitPoint || st.pos)) || recSrc;
          const pt = hitSrc ? new THREE.Vector3(hitSrc.x || 0, hitSrc.y || 0, hitSrc.z || 0) : null;
          const recPt = recSrc ? new THREE.Vector3(recSrc.x || 0, recSrc.y || 0, recSrc.z || 0) : pt;
          if (pt) this.playAt(sSnd, pt, { vol: 0.72, ref: 3, maxDist: 26, net: false });
          if (st && pt && !this.client && this.net && this.net.host) {
            this.emit({
              t: 'v9_knife_hit',
              knifeId: st.knifeId,
              id: st.knifeId,
              p: _nv(pt),
              recoverPos: _nv(recPt || pt),
              n: _nv(st.normal || { x: 0, y: 1, z: 0 }),
              hitActorId: st.hitActorId != null ? st.hitActorId : null,
              stuck: true,
              ow: st.ownerId != null ? st.ownerId : null,
              tm: st.team || null,
            });
          }
          if (st && pt && typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
            window.RoundReplay.recordEvent({
              eventId: 'v9_knife_hit_' + st.knifeId,
              type: 'v9_knife_hit',
              absTime: this.time,
              matchGen: this.matchGen || 1,
              round: (this.mode && this.mode.round) || 1,
              half: (this.mode && this.mode._halftimeDone) ? 2 : 1,
              actorId: st.ownerId != null ? st.ownerId : '',
              targetId: st.hitActorId != null ? st.hitActorId : '',
              knifeId: st.knifeId,
              hitActorId: st.hitActorId != null ? st.hitActorId : null,
              stuck: true,
              pos: pt,
              impactPos: pt,
              p: pt,
              recoverPos: recPt || pt,
              weaponId: 'throwing_knife',
              visibleToTeams: ['CT', 'T'],
            });
          }
        },
      });
      // 检查插在地面/墙上的飞刀回收（每个 knifeId 最多回收一次）
      const stuckList = typeof this._v9Knives.getStuckKnives === 'function'
        ? this._v9Knives.getStuckKnives()
        : (Array.isArray(this._v9Knives.stuck) ? this._v9Knives.stuck : []);
      for (const sk of stuckList) {
        if (!sk || sk.recovered || !sk.pos) continue;
        const kid = sk.knifeId || sk.id;
        if (typeof this._v9Knives.isRecovered === 'function' && this._v9Knives.isRecovered(kid)) continue;
        for (const a of this.actors) {
          if (!a.alive || a.disconnected) continue;
          const dx = a.pos.x - sk.pos.x, dz = a.pos.z - sk.pos.z;
          if (dx * dx + dz * dz <= 1.35 * 1.35 && Math.abs(a.pos.y - sk.pos.y) <= 1.5) {
            const rec = this._v9Knives.tryRecoverKnife(kid, a);
            if (rec && rec.ok !== false) {
              const pSnd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('knife_pickup')) ? 'knife_pickup' : 'deploy';
              if (a.isPlayer && typeof Sound !== 'undefined' && Sound.play) Sound.play(pSnd, { vol: 0.65 });
              const recSrc = sk.recoverPos || sk.pos || a.pos;
              const recPt = recSrc ? new THREE.Vector3(recSrc.x || 0, recSrc.y || 0, recSrc.z || 0) : null;
              if (!this.client && this.net && this.net.host) {
                this.emit({ t: 'v9_knife_rec', id: kid, knifeId: kid, by: a.id, ...(recPt ? { recoverPos: _nv(recPt) } : {}) });
              }
              if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
                window.RoundReplay.recordEvent({
                  eventId: 'v9_knife_rec_' + kid,
                  type: 'v9_knife_rec',
                  absTime: this.time,
                  matchGen: this.matchGen || 1,
                  round: (this.mode && this.mode.round) || 1,
                  half: (this.mode && this.mode._halftimeDone) ? 2 : 1,
                  actorId: a.id,
                  team: a.team || 'CT',
                  knifeId: kid,
                  stuck: false,
                  pos: recPt || a.pos,
                  recoverPos: recPt || a.pos,
                  p: recPt || a.pos,
                  weaponId: 'throwing_knife',
                  visibleToTeams: ['CT', 'T'],
                });
              }
              break;
            }
          }
        }
      }
    }

    // M01 夺金 E 键交互拾取 / 撤离交付，M04 感染逃生 E 键开启机关开关
    const md = this.mode;
    if (md && !this.client) {
      for (const a of this.actors) {
        if (!a.alive || a.disconnected) continue;
        if (md.id === 'heist') {
          if (typeof md.tryExtract === 'function') md.tryExtract(a);
          if (a.cmd && a.cmd.usePressed && typeof md.tryPickupLoot === 'function') {
            const r = md.tryPickupLoot(a);
            if (r && r.ok) a.cmd.usePressed = false;
          }
        } else if (md.id === 'escape') {
          if (a.cmd && a.cmd.usePressed && typeof md.activateSwitch === 'function') {
            const r = md.activateSwitch(a);
            if (r && r.ok) a.cmd.usePressed = false;
          }
        }
      }
    }
  }
  _clearV9Visuals(resetManagers) {
    const rmMap = (mp) => {
      if (!mp) return;
      for (const m of mp.values()) {
        if (m && this.scene && typeof this.scene.remove === 'function') this.scene.remove(m);
        disposeObj(m);
      }
      mp.clear();
    };
    rmMap(this._v9BoltMeshes);
    rmMap(this._v9FlareMeshes);
    rmMap(this._v9SupplyMeshes);
    rmMap(this._v9KnifeMeshes);
    rmMap(this._v9PropDisguiseMeshes);
    if (Array.isArray(this._v9SupplyCrates)) this._v9SupplyCrates.length = 0;
    if (resetManagers) {
      if (this._v9Bolts) { if (typeof this._v9Bolts.clear === 'function') this._v9Bolts.clear(); else if (typeof this._v9Bolts.reset === 'function') this._v9Bolts.reset(); }
      if (this._v9Flares) { if (typeof this._v9Flares.clear === 'function') this._v9Flares.clear(); else if (typeof this._v9Flares.reset === 'function') this._v9Flares.reset(); }
      if (this._v9Knives) { if (typeof this._v9Knives.clear === 'function') this._v9Knives.clear(); else if (typeof this._v9Knives.reset === 'function') this._v9Knives.reset(); }
      if (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.resetRoundState === 'function') WeaponsV9.resetRoundState();
    }
  }
  _stepV9ClientVisuals(dt) {
    const W = this.world;
    const worldRay = (o, d, maxD) => {
      if (!W || typeof W.raycast !== 'function') return null;
      const h = W.raycast(o.x, o.y, o.z, d.x, d.y, d.z, maxD, this._rh);
      if (!h) return null;
      return {
        t: h.t,
        dist: h.t,
        point: new THREE.Vector3(o.x + d.x * h.t, o.y + d.y * h.t, o.z + d.z * h.t),
        normal: new THREE.Vector3(h.nx || 0, h.ny || 1, h.nz || 0),
        mat: (h.box && h.box.mat) || 'stone',
      };
    };
    if (this._v9Bolts && typeof this._v9Bolts.step === 'function') {
      this._v9Bolts.step(dt, { worldRaycast: worldRay, visualOnly: true });
    }
    if (this._v9Flares && typeof this._v9Flares.step === 'function') {
      this._v9Flares.step(dt, { now: this.time, worldRaycast: worldRay, visualOnly: true });
    }
    if (this._v9Knives && typeof this._v9Knives.step === 'function') {
      this._v9Knives.step(dt, { worldRaycast: worldRay, visualOnly: true });
    }
  }
  _buildPropDisguiseMesh(pid, dims) {
    const w = (dims && dims.w) || 0.8;
    const h = (dims && dims.h) || 0.8;
    const d = (dims && dims.d) || 0.8;
    const grp = new THREE.Group();
    grp.userData._propId = pid;
    grp.userData._halfH = 0; // 子网格以脚底 y=0 为原点，方便精确对齐地面
    if (pid === 'barrel') {
      const matBody = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.65, metalness: 0.32 });
      const matHoop = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.65 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.48, w * 0.48, h, 14), matBody);
      body.position.y = h * 0.5;
      grp.add(body);
      for (const frac of [0.22, 0.78]) {
        const hoop = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.5, w * 0.5, Math.max(0.04, h * 0.06), 14), matHoop);
        hoop.position.y = h * frac;
        grp.add(hoop);
      }
    } else if (pid === 'cone') {
      const matOrange = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.6, metalness: 0.1 });
      const matBase = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.8, metalness: 0.1 });
      const base = new THREE.Mesh(new THREE.BoxGeometry(w, Math.max(0.05, h * 0.1), d), matBase);
      base.position.y = Math.max(0.025, h * 0.05);
      grp.add(base);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(w * 0.44, h * 0.9, 12), matOrange);
      cone.position.y = h * 0.55;
      grp.add(cone);
    } else if (pid === 'table' || pid === 'pc_desk') {
      const matTop = new THREE.MeshStandardMaterial({ color: pid === 'pc_desk' ? 0x64748b : 0x92400e, roughness: 0.65, metalness: 0.15 });
      const matLeg = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7, metalness: 0.4 });
      const topH = Math.max(0.06, h * 0.12);
      const legH = Math.max(0.1, h - topH);
      const top = new THREE.Mesh(new THREE.BoxGeometry(w, topH, d), matTop);
      top.position.y = h - topH * 0.5;
      grp.add(top);
      const legW = Math.max(0.05, Math.min(w, d) * 0.1);
      const lx = w * 0.5 - legW * 0.6;
      const lz = d * 0.5 - legW * 0.6;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(legW, legH, legW), matLeg);
          leg.position.set(sx * lx, legH * 0.5, sz * lz);
          grp.add(leg);
        }
      }
      if (pid === 'pc_desk') {
        const matMon = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.5 });
        const mon = new THREE.Mesh(new THREE.BoxGeometry(w * 0.36, Math.max(0.24, h * 0.3), 0.05), matMon);
        mon.position.set(0, h + Math.max(0.14, h * 0.17), -d * 0.25);
        grp.add(mon);
      }
    } else if (pid === 'chair') {
      const matSeat = new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.72, metalness: 0.1 });
      const matLeg = new THREE.MeshStandardMaterial({ color: 0x3f3f46, roughness: 0.7, metalness: 0.35 });
      const seatY = h * 0.48;
      const seatH = Math.max(0.05, h * 0.09);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(w, seatH, d), matSeat);
      seat.position.y = seatY;
      grp.add(seat);
      const backH = Math.max(0.2, h - seatY);
      const back = new THREE.Mesh(new THREE.BoxGeometry(w, backH, Math.max(0.05, d * 0.14)), matSeat);
      back.position.set(0, seatY + backH * 0.5, -d * 0.43);
      grp.add(back);
      const legW = Math.max(0.04, Math.min(w, d) * 0.12);
      const lx = w * 0.5 - legW * 0.6;
      const lz = d * 0.5 - legW * 0.6;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(legW, seatY, legW), matLeg);
          leg.position.set(sx * lx, seatY * 0.5, sz * lz);
          grp.add(leg);
        }
      }
    } else {
      // crate 及其他箱体
      const matCrate = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.78, metalness: 0.12 });
      const matTrim = new THREE.MeshStandardMaterial({ color: 0x57534e, roughness: 0.82, metalness: 0.18 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), matCrate);
      body.position.y = h * 0.5;
      grp.add(body);
      const band = new THREE.Mesh(new THREE.BoxGeometry(w * 1.02, Math.max(0.06, h * 0.12), d * 1.02), matTrim);
      band.position.y = h * 0.5;
      grp.add(band);
    }
    return grp;
  }
  _pruneV9MeshPool(map, activeSet) {
    if (!map || map.size === 0) return;
    for (const [id, mesh] of map) {
      if (!activeSet || !activeSet.has(id)) {
        if (typeof this.scene.remove === 'function') this.scene.remove(mesh);
        disposeObj(mesh);
        map.delete(id);
      }
    }
  }
  _syncV9Visuals(dt) {
    if (!this.scene || typeof THREE === 'undefined') return;
    if (!this._v9BoltMeshes) this._v9BoltMeshes = new Map();
    if (!this._v9FlareMeshes) this._v9FlareMeshes = new Map();
    if (!this._v9SupplyMeshes) this._v9SupplyMeshes = new Map();
    if (!this._v9KnifeMeshes) this._v9KnifeMeshes = new Map();
    if (!this._v9PropDisguiseMeshes) this._v9PropDisguiseMeshes = new Map();

    // 1. M05 捉迷藏伪装网格（#20：不同道具区分结构网格 + 跟随角色/锁定朝向旋转）
    const isPH = !!(this.mode && this.mode.id === 'prophunt');
    if (isPH) {
      const rawCat = typeof ModesV9 !== 'undefined' ? ModesV9.PROP_CATALOG : null;
      const cat = Array.isArray(rawCat)
        ? rawCat
        : (rawCat && typeof rawCat === 'object' ? Object.values(rawCat) : []);
      const activeIds = new Set();
      for (const a of this.actors) {
        const pid = a.propId || a.propDisguiseId || (this.mode.getDisguise ? (this.mode.getDisguise(a)?.id || '') : '');
        if (!a.alive || a.disconnected || !pid) continue;
        activeIds.add(a.id);
        const meta = (rawCat && !Array.isArray(rawCat) && rawCat[pid]) || cat.find((x) => x && x.id === pid) || { id: pid, dims: { w: 0.8, h: 0.8, d: 0.8 } };
        const dims = meta.dims || { w: 0.8, h: 0.8, d: 0.8 };
        let entry = this._v9PropDisguiseMeshes.get(a.id);
        if (!entry || entry.userData._propId !== pid) {
          if (entry) { this.scene.remove(entry); disposeObj(entry); }
          entry = this._buildPropDisguiseMesh(pid, dims);
          this.scene.add(entry);
          this._v9PropDisguiseMeshes.set(a.id, entry);
        }
        if (a.model && a.model.root) a.model.root.visible = false;
        const rp = a.renderPos || a.pos;
        entry.position.set(rp.x, rp.y + (entry.userData._halfH || 0), rp.z);
        const locked = !!(a.propFacingLocked || a.facingLocked);
        if (locked) {
          if (Number.isFinite(a.propLockedYaw)) entry.rotation.y = a.propLockedYaw;
        } else {
          entry.rotation.y = a.yaw || 0;
        }
        entry.visible = !(a === this.firstPersonActor);
      }
      this._pruneV9MeshPool(this._v9PropDisguiseMeshes, activeIds);
    } else if (this._v9PropDisguiseMeshes.size > 0) {
      this._pruneV9MeshPool(this._v9PropDisguiseMeshes, null);
    }

    // 2. W06 弓弩弩箭 3D 可见实体（#22：主客/旁观/回放全链可见飞行与下坠）
    const bolts = (this._v9Bolts && typeof this._v9Bolts.getActive === 'function') ? this._v9Bolts.getActive() : null;
    if (bolts && bolts.length > 0) {
      const activeBolts = new Set();
      for (const b of bolts) {
        if (!b || !b.pos) continue;
        const id = String(b.id || b.boltId || '');
        if (!id) continue;
        activeBolts.add(id);
        let mesh = this._v9BoltMeshes.get(id);
        if (!mesh) {
          mesh = new THREE.Group();
          const shaft = new THREE.Mesh(
            new THREE.CylinderGeometry(0.014, 0.014, 0.56, 6),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.72 }),
          );
          shaft.rotation.x = Math.PI * 0.5;
          mesh.add(shaft);
          const tip = new THREE.Mesh(
            new THREE.ConeGeometry(0.024, 0.09, 6),
            new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.9 }),
          );
          tip.rotation.x = Math.PI * 0.5;
          tip.position.z = 0.32;
          mesh.add(tip);
          mesh.userData._v9Type = 'bolt';
          this.scene.add(mesh);
          this._v9BoltMeshes.set(id, mesh);
        }
        mesh.position.set(b.pos.x || 0, b.pos.y || 0, b.pos.z || 0);
        const dv = (b.vel && (Math.abs(b.vel.x) + Math.abs(b.vel.y) + Math.abs(b.vel.z) > 1e-4)) ? b.vel : b.dir;
        if (dv) {
          const lx = (b.pos.x || 0) + (dv.x || 0);
          const ly = (b.pos.y || 0) + (dv.y || 0);
          const lz = (b.pos.z || 0) + (dv.z || 0);
          if (typeof mesh.lookAt === 'function') mesh.lookAt(lx, ly, lz);
        }
      }
      this._pruneV9MeshPool(this._v9BoltMeshes, activeBolts);
    } else if (this._v9BoltMeshes.size > 0) {
      this._pruneV9MeshPool(this._v9BoltMeshes, null);
    }

    // 3. W07 信号弹飞行体与落点信标 3D 可见实体（#22）
    const flares = (this._v9Flares && typeof this._v9Flares.getActive === 'function') ? this._v9Flares.getActive() : null;
    if (flares && flares.length > 0) {
      const activeFlares = new Set();
      for (const f of flares) {
        if (!f || !f.pos) continue;
        const id = String(f.id || f.flareId || '');
        if (!id) continue;
        activeFlares.add(id);
        const isZone = f.kind === 'zone' || !!f.landed;
        let mesh = this._v9FlareMeshes.get(id);
        if (!mesh || mesh.userData._isZone !== isZone) {
          if (mesh) { this.scene.remove(mesh); disposeObj(mesh); }
          mesh = new THREE.Group();
          const col = f.mode === 'supply' ? 0x38bdf8 : 0xef4444;
          const core = new THREE.Mesh(
            new THREE.SphereGeometry(isZone ? 0.16 : 0.08, 10, 8),
            new THREE.MeshBasicMaterial({ color: col }),
          );
          mesh.add(core);
          if (isZone) {
            const ring = new THREE.Mesh(
              new THREE.RingGeometry(0.45, 0.62, 20),
              new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.72 }),
            );
            ring.rotation.x = -Math.PI * 0.5;
            ring.position.y = 0.04;
            mesh.add(ring);
            mesh.userData._ring = ring;
          }
          mesh.userData._isZone = isZone;
          mesh.userData._v9Type = 'flare';
          this.scene.add(mesh);
          this._v9FlareMeshes.set(id, mesh);
        }
        mesh.position.set(f.pos.x || 0, (f.pos.y || 0) + (isZone ? 0.06 : 0), f.pos.z || 0);
        if (isZone && mesh.userData._ring) {
          mesh.userData._pulseT = (mesh.userData._pulseT || 0) + (dt || 0);
          const sc = 1 + Math.sin(mesh.userData._pulseT * 5) * 0.12;
          mesh.userData._ring.scale.set(sc, sc, 1);
        }
      }
      this._pruneV9MeshPool(this._v9FlareMeshes, activeFlares);
    } else if (this._v9FlareMeshes.size > 0) {
      this._pruneV9MeshPool(this._v9FlareMeshes, null);
    }

    // 4. W07 信号枪空投补给箱 3D 可见实体（#22）
    const flareDrops = (this._v9Flares && typeof this._v9Flares.getSupplyDrops === 'function') ? this._v9Flares.getSupplyDrops() : null;
    const supplyCrates = Array.isArray(this._v9SupplyCrates) ? this._v9SupplyCrates : null;
    if ((flareDrops && flareDrops.length > 0) || (supplyCrates && supplyCrates.length > 0)) {
      const supplyList = [];
      const seenSup = new Set();
      if (flareDrops) {
        for (const s of flareDrops) {
          if (!s || s.claimed || !s.pos) continue;
          const sid = String(s.id || s.crateId || '');
          if (!sid || seenSup.has(sid)) continue;
          seenSup.add(sid);
          supplyList.push({ id: sid, pos: s.pos, team: s.team || 'CT' });
        }
      }
      if (supplyCrates) {
        for (const c of supplyCrates) {
          if (!c || c.claimed || c.claimedBy != null || !c.pos) continue;
          const sid = String(c.id || c.crateId || '');
          if (!sid || seenSup.has(sid)) continue;
          seenSup.add(sid);
          supplyList.push({ id: sid, pos: c.pos, team: c.team || 'CT' });
        }
      }
      if (supplyList.length > 0) {
        const activeSupplies = new Set();
        for (const s of supplyList) {
          activeSupplies.add(s.id);
          let mesh = this._v9SupplyMeshes.get(s.id);
          if (!mesh) {
            mesh = new THREE.Group();
            const col = s.team === 'T' ? 0xf59e0b : 0x0ea5e9;
            const crate = new THREE.Mesh(
              new THREE.BoxGeometry(0.76, 0.56, 0.58),
              new THREE.MeshStandardMaterial({ color: col, roughness: 0.55, metalness: 0.35 }),
            );
            crate.position.y = 0.28;
            mesh.add(crate);
            const band = new THREE.Mesh(
              new THREE.BoxGeometry(0.8, 0.1, 0.62),
              new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.4, metalness: 0.6 }),
            );
            band.position.y = 0.28;
            mesh.add(band);
            mesh.userData._v9Type = 'supply';
            this.scene.add(mesh);
            this._v9SupplyMeshes.set(s.id, mesh);
          }
          mesh.position.set(s.pos.x || 0, s.pos.y || 0, s.pos.z || 0);
          mesh.rotation.y += (dt || 0) * 0.6;
        }
        this._pruneV9MeshPool(this._v9SupplyMeshes, activeSupplies);
      } else if (this._v9SupplyMeshes.size > 0) {
        this._pruneV9MeshPool(this._v9SupplyMeshes, null);
      }
    } else if (this._v9SupplyMeshes.size > 0) {
      this._pruneV9MeshPool(this._v9SupplyMeshes, null);
    }

    // 5. W08 战术飞刀（飞行中 + 插地/插墙可回收）3D 可见实体（#22）
    if (this._v9Knives) {
      const flying = typeof this._v9Knives.getActive === 'function' ? this._v9Knives.getActive() : null;
      const stuck = typeof this._v9Knives.getStuck === 'function'
        ? this._v9Knives.getStuck()
        : (typeof this._v9Knives.getStuckKnives === 'function' ? this._v9Knives.getStuckKnives() : null);
      const hasFlying = !!(flying && flying.length > 0);
      const hasStuck = !!(stuck && stuck.length > 0);
      if (hasFlying || hasStuck) {
        const activeKnives = new Set();
        const processKnife = (k) => {
          if (!k || k.recovered || !k.pos) return;
          const id = String(k.id || k.knifeId || '');
          if (!id) return;
          activeKnives.add(id);
          let mesh = this._v9KnifeMeshes.get(id);
          if (!mesh) {
            mesh = new THREE.Group();
            const blade = new THREE.Mesh(
              new THREE.BoxGeometry(0.03, 0.012, 0.28),
              new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.92 }),
            );
            blade.position.z = 0.08;
            mesh.add(blade);
            const grip = new THREE.Mesh(
              new THREE.BoxGeometry(0.034, 0.022, 0.14),
              new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.75, metalness: 0.2 }),
            );
            grip.position.z = -0.11;
            mesh.add(grip);
            mesh.userData._v9Type = 'knife';
            this.scene.add(mesh);
            this._v9KnifeMeshes.set(id, mesh);
          }
          mesh.position.set(k.pos.x || 0, k.pos.y || 0, k.pos.z || 0);
          if (k.stuck) {
            const dv = k.dir || k.rot;
            if (dv && typeof mesh.lookAt === 'function') {
              mesh.lookAt((k.pos.x || 0) + (dv.x || 0), (k.pos.y || 0) + (dv.y || 0), (k.pos.z || 0) + (dv.z || 1));
            }
          } else {
            mesh.rotation.x += (dt || 0) * 18;
          }
        };
        if (hasFlying) for (let i = 0; i < flying.length; i++) processKnife(flying[i]);
        if (hasStuck) for (let i = 0; i < stuck.length; i++) processKnife(stuck[i]);
        this._pruneV9MeshPool(this._v9KnifeMeshes, activeKnives);
      } else if (this._v9KnifeMeshes.size > 0) {
        this._pruneV9MeshPool(this._v9KnifeMeshes, null);
      }
    } else if (this._v9KnifeMeshes.size > 0) {
      this._pruneV9MeshPool(this._v9KnifeMeshes, null);
    }
  }
  toggleSpecFreeCam() {
    if (!this.spectating && !this.spectatorOnly) return false;
    this.specFreeCam = !this.specFreeCam;
    if (this.specFreeCam) {
      if (!this._freeCamPos) this._freeCamPos = new THREE.Vector3();
      if (this.camera && this.camera.position) this._freeCamPos.copy(this.camera.position);
      this._clampFreeCamPos(this._freeCamPos);
      this._freeCamYaw = (this.camera && this.camera.rotation) ? (this.camera.rotation.y || 0) : 0;
      this._freeCamPitch = clamp((this.camera && this.camera.rotation) ? (this.camera.rotation.x || 0) : -0.2, -1.45, 1.45);
      this.setSpecHidden(null);
    }
    if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click', { vol: 0.4 });
    return this.specFreeCam;
  }

  // ---------------- 战术暂停（回合制模式每队每场 1 次 · 30s） ----------------
  requestTimeout(team) {
    if (this.over) return false;
    if (this.opts && this.opts.tacticalTimeout === false) return false;
    const md = this.mode;
    const isRoundMode = md && (md.id === 'comp' || md.id === 'wingman' || md.id === 'retake');
    if (!isRoundMode) return false;
    const tm = (team === 'CT' || team === 'T') ? team : (this.player ? this.player.team : 'CT');
    if (tm !== 'CT' && tm !== 'T') return false;
    if (this.client) {
      if (this.spectatorOnly) return false;
      if (this.net && typeof this.net.send === 'function') {
        this.net.send({ t: 'timeout_req' });
        return true;
      }
      return false;
    }
    if (!this.timeoutsUsed) this.timeoutsUsed = { CT: 0, T: 0 };
    if ((this.timeoutsUsed[tm] || 0) >= 1) return false;
    if (this.timeoutLeft > 0 || Boolean(this._timeoutPending)) return false;

    const teamLabel = tm === 'CT' ? '反恐精英 (CT)' : '恐怖分子 (T)';
    if (md.phase === 'freeze') {
      this.timeoutsUsed[tm] = (this.timeoutsUsed[tm] || 0) + 1;
      this.timeoutLeft = 30;
      this.timeoutTeam = tm;
      this._timeoutPending = '';
      this.frozen = true;
      this.noFire = true;
      this.center(['战术暂停', tm === 'CT' ? 'win-ct' : 'win-t', 3.5, `${teamLabel} 发起 30 秒战术暂停`]);
      this.sound2d(['ui_click', 0.5]);
      if (this.net && this.net.host && this.net.forceStateSync) this.net.forceStateSync();
      return true;
    }
    this._timeoutPending = tm;
    this.center(['已预约战术暂停', tm === 'CT' ? 'win-ct' : 'win-t', 2.8, `${teamLabel} 将在下一回合冻结期暂停 30 秒`]);
    this.sound2d(['ui_click', 0.45]);
    return true;
  }
  _activatePendingTimeout() {
    if (!this._timeoutPending) return false;
    const tm = this._timeoutPending;
    this._timeoutPending = '';
    if (this.opts && this.opts.tacticalTimeout === false) return false;
    if (!this.timeoutsUsed) this.timeoutsUsed = { CT: 0, T: 0 };
    if ((this.timeoutsUsed[tm] || 0) >= 1) return false;
    this.timeoutsUsed[tm] = (this.timeoutsUsed[tm] || 0) + 1;
    this.timeoutLeft = 30;
    this.timeoutTeam = tm;
    this.frozen = true;
    this.noFire = true;
    const teamLabel = tm === 'CT' ? '反恐精英 (CT)' : '恐怖分子 (T)';
    this.center(['战术暂停', tm === 'CT' ? 'win-ct' : 'win-t', 3.5, `${teamLabel} 战术暂停 30 秒`]);
    if (this.net && this.net.host && this.net.forceStateSync) this.net.forceStateSync();
    return true;
  }
  cancelTimeout() {
    if (this.client) return false;
    if (this.timeoutLeft <= 0 && !this._timeoutPending) return false;
    this.timeoutLeft = 0;
    this.timeoutTeam = '';
    this._timeoutPending = '';
    this.center(['战术暂停已取消', '', 2.0, '房主已提前结束暂停，恢复倒计时']);
    this.sound2d(['ui_click', 0.45]);
    if (this.net && this.net.host && this.net.forceStateSync) this.net.forceStateSync();
    return true;
  }
  _triggerHostMapVote() {
    if (this._mapVoteStarted || !this.net || this.client) return;
    if (typeof Lobby !== 'undefined' && Lobby.role === 'host' && typeof Lobby.startMapVote === 'function') {
      this._mapVoteStarted = true;
      Lobby.startMapVote();
    }
  }

  resolveInteractableDrop(a) {
    return typeof this.hasAnyPickupDropNear === 'function' ? this.hasAnyPickupDropNear(a) : null;
  }

  findNearbyDoorForActor(a) {
    if (!a || !a.alive || a.disconnected || !this.world) return null;
    const finder = this.world.findInteractableDoor || this.world.findNearbyDoor;
    if (typeof finder !== 'function') return null;
    const eye = a.eyePos ? a.eyePos(_g1) : a.pos;
    const fwd = a.forward ? a.forward(_g2) : _g2.set(-Math.sin(a.yaw || 0), 0, -Math.cos(a.yaw || 0));
    return finder.call(this.world, eye, fwd, 2.8);
  }

  // F03 房主权威门交互复核：严格重查 2.8m/视线/同 doorId 及安拆包/捡枪更高优先级
  handleDoorInteractRequest(actor, doorId) {
    const id = typeof doorId === 'string' ? doorId.trim().slice(0, 48) : '';
    if (!actor || !actor.alive || actor.disconnected || !id || !this.world) {
      return { ok: false, changed: false, rejected: true, reason: 'invalid_actor_or_door', doorId: id };
    }
    const usingBomb = !!(actor.planting || actor.defusing || this.canDefuseAt(actor) || this.plantSiteAt(actor));
    if (usingBomb) {
      return { ok: false, changed: false, rejected: true, reason: 'priority_bomb', doorId: id };
    }
    const dropNear = this.resolveInteractableDrop(actor);
    if (dropNear) {
      return { ok: false, changed: false, rejected: true, reason: 'priority_pickup', doorId: id };
    }
    const nearDoor = this.findNearbyDoorForActor(actor);
    if (!nearDoor || !nearDoor.doorId || nearDoor.doorId !== id) {
      return {
        ok: false,
        changed: false,
        rejected: true,
        reason: nearDoor ? 'door_mismatch' : 'no_door_in_range',
        doorId: id,
      };
    }
    return this.toggleDoor(id, actor) || { ok: false, changed: false, rejected: true, reason: 'toggle_failed', doorId: id };
  }

  toggleDoor(doorId, actor) {
    if (!doorId || !this.world || typeof this.world.toggleDoor !== 'function') return null;
    const pos = actor && actor.pos ? actor.pos : null;
    return this.world.toggleDoor(doorId, pos, { actors: this.actors });
  }

  updateDoorInteractions() {
    if (!this.world) return;
    if (this.client) {
      const P = this.player;
      if (!P || !P.alive || this.spectatorOnly || !P.cmd || !P.cmd.usePressed) return;
      const usingBomb = P.planting || P.defusing || this.canDefuseAt(P) || this.plantSiteAt(P);
      if (usingBomb) return;
      if (this.hasAnyPickupDropNear && this.hasAnyPickupDropNear(P)) return;
      const nearDoor = this.findNearbyDoorForActor(P);
      if (nearDoor && nearDoor.doorId && this.net && typeof this.net.send === 'function') {
        this.net.send({ t: 'door', id: nearDoor.doorId });
        P.cmd.usePressed = false;
      }
      return;
    }
    for (const a of this.actors) {
      if (!a || !a.alive || a.mirror || a.disconnected || !a.cmd || !a.cmd.usePressed) continue;
      const usingBomb = a.planting || a.defusing || this.canDefuseAt(a) || this.plantSiteAt(a);
      if (usingBomb) continue;
      if (this.hasAnyPickupDropNear && this.hasAnyPickupDropNear(a)) continue;
      const nearDoor = this.findNearbyDoorForActor(a);
      if (nearDoor && nearDoor.doorId) {
        this.toggleDoor(nearDoor.doorId, a);
        a.cmd.usePressed = false;
      }
    }
  }

  canDefuseAt(a) {
    if (!C4Clock.active(this.mode) || !a || !a.alive || a.disconnected || a.team !== 'CT' || !a.onGround) return false;
    const p = this.mode.bomb.pos;
    const dx = a.pos.x - p.x, dz = a.pos.z - p.z;
    if (dx * dx + dz * dz >= 1.6 * 1.6 || Math.abs(a.pos.y - p.y) >= 1.2) return false;
    const eye = a.eyePos(_g1);
    return this.world.clear(eye.x, eye.y, eye.z, p.x, p.y + 0.12, p.z);
  }

  updateContextPrompt() {
    this.contextTarget = null;
    if (typeof HUD === 'undefined' || !HUD.setPrompt) return;
    const P = this.player, md = this.mode;
    if (!P || !P.alive || this.spectatorOnly || this.over || HUD.buyOpen || HUD.radioOpen) {
      HUD.setPrompt('');
      return;
    }
    const useKey = (typeof formatKeyCode === 'function' && Input.codeFor) ? formatKeyCode(Input.codeFor('use') || 'KeyE') : 'E';
    // 0) 异变生化英雄觉醒 & 变异体暴走技能提示
    if (md && md.id === 'zombie') {
      if (P.canBecomeHero && !P.isHero && !P.isZombie) {
        HUD.setPrompt(`[${useKey}] 觉醒为「终极赤霄剑圣」 (1500 HP · 顺劈刀光)`);
        return;
      }
      if (P.isZombie && (P.zombieRageCD || 0) <= 0 && (P.zombieRageT || 0) <= 0) {
        HUD.setPrompt('[G] 释放「嗜血暴走」 (移速+28% · 减伤35%)');
        return;
      }
    }
    if (this.canDefuseAt(P)) {
      const B = md.bomb, requiredSec = P.inv.defuser ? 5 : 10;
      const holding = !!P.defusing && (this.client || B.defuser === P);
      const progressSec = holding ? Math.min(requiredSec, Math.max(0, P.defuseT || 0)) : 0;
      this.contextTarget = { kind: 'defuse', fuseSec: B.timer, requiredSec, progressSec, holding,
        marginSec: B.timer - (requiredSec - progressSec), estimated: !!this.client };
      if (!HUD.setContextTarget) HUD.setPrompt(`[${useKey}] 按住拆除 C4 (${requiredSec}s)`);
      return;
    }
    // 2) 安放 C4 提示
    if (P.defusing || P.planting) { HUD.setPrompt(''); return; }
    const site = this.plantSiteAt(P);
    if (site) {
      HUD.setPrompt(`[${useKey}] 按住安放 C4 (${site} 点)`);
      return;
    }
    // 3) 地上武器交换提示
    const nearDrop = this.hasSwappableDropNear(P);
    if (nearDrop && nearDrop.inst) {
      const { id: wid, mag, reserve } = nearDrop.inst;
      const ammoKnown = nearDrop.ammoKnown !== false && Number.isSafeInteger(mag) && Number.isSafeInteger(reserve);
      this.contextTarget = { kind: 'gun', dropId: nearDrop.nid, wid, ammoKnown,
        ...(ammoKnown ? { mag, reserve } : {}) };
      if (!HUD.setContextTarget) HUD.setPrompt(`[${useKey}] 交换 ${nearDrop.inst.def.name}`);
      return;
    }
    // 4) F03 动态门交互提示（严格低于 C4 安拆包与地面捡枪优先级）
    const nearDoor = this.findNearbyDoorForActor(P);
    if (nearDoor && nearDoor.doorId) {
      const doorLabel = nearDoor.label || (nearDoor.isOpen ? '关闭门' : '打开门');
      this.contextTarget = {
        kind: 'door',
        doorId: nearDoor.doorId,
        isOpen: !!nearDoor.isOpen,
        label: doorLabel,
        dist: nearDoor.dist,
      };
      if (!HUD.setContextTarget) HUD.setPrompt(`[${useKey}] ${doorLabel}`);
      return;
    }
    HUD.setPrompt('');
  }

  render(dt, alpha, mx, my, simDt = dt) {
    const P = this.player, cam = this.camera;
    if (this.client) this.net.update(simDt);
    for (const a of this.actors) {
      if (a.alive) a.renderPos.lerpVectors(a.prevPos, a.pos, alpha);
      const h = a.model;
      if (!h) continue;
      if (a.alive && !a.disconnected) {
        if (a.mirror && (a.flinch > 0.001 || a.flinchHead > 0.001)) {
          a.flinch = damp(a.flinch || 0, 0, 12, dt);
          a.flinchHead = damp(a.flinchHead || 0, 0, 14, dt);
        }
        h.root.visible = true;
        h.root.position.copy(a.renderPos);
        h.root.rotation.y = a.yaw;
        h.update(dt, {
          speed: a.hspeed(),
          crouch: a.ducked || a.sliding,
          airborne: !a.onGround,
          pitch: a.pitch,
          reloading: a.reloading,
          sh: !!a.shieldRaised,
          shieldRaised: !!a.shieldRaised,
          flinch: a.flinch || 0,
          flinchHead: a.flinchHead || 0,
          flinchSide: a.flinchSide || 1,
          meleeT: (a.meleeAnimDur > 0 && a.meleeAnimT > 0) ? clamp(a.meleeAnimT / a.meleeAnimDur, 0, 1) : 0,
          meleeType: a.meleeAnimType || 'slash',
          meleeSide: a.meleeAnimSide || 1,
          meleeId: a.def ? a.def.id : 'knife',
        });
        h.root.updateMatrixWorld(true);
        if (a.isPlayer || a === this._hiddenSpec) h.skeleton.update();   // 第一人称或第一人称观战时主相机看不到该模型，需手动刷新骨骼供阴影使用
      } else if (a.disconnected && !h.ragdoll) {
        h.root.visible = false;
      }
    }
    const rGrav = -PHYS.gravity * ((this.opts && this.opts.lowGrav) ? 0.48 : 1);
    for (const r of this.ragdolls) r.update(dt, rGrav);
    this._syncV9Visuals(dt);
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.update) KillcamMVP.update(this, dt);
    this.updateCamera(dt);
    // 靶场 3.0 抛物线实时预览
    if (this.mode && this.mode.renderTraj) this.mode.renderTraj();
    Effects.update(dt, cam, this.time);
    const kcOrMvp = typeof KillcamMVP !== 'undefined' && (
      (KillcamMVP.isKillcamActive && KillcamMVP.isKillcamActive()) ||
      (KillcamMVP.isMvpActive && KillcamMVP.isMvpActive())
    );
    const spec1P = (!P.alive || this.spectatorOnly) && this.spectating && !this.specFreeCam && this.specFirstPerson && this.viewTarget && this.viewTarget.alive;
    const view = kcOrMvp ? null : ((P.alive && !this.spectatorOnly) ? P : (spec1P ? this.viewTarget : null));
    this.firstPersonActor = view;
    const sunVis = this.sunVisibility(cam.position, dt);
    if (view) {
      this.vm.update(dt, view, cam.quaternion, view === P ? mx : 0, view === P ? my : 0, sunVis);
      if (view !== P) P.events.length = 0;
    } else {
      this.vm.root.visible = false;
      P.events.length = 0;
    }
    // 后处理参数
    if (this.flashHold > 0) this.flashHold -= dt; else this.flashAmt = Math.max(0, this.flashAmt - dt * 0.55);
    this.dmgFlash = Math.max(0, this.dmgFlash - dt * 1.6);
    this.shake = Math.max(0, this.shake - dt * 1.9);
    this.shotFov = damp(this.shotFov, 0, 22, dt);
    this.killPulse = damp(this.killPulse, 0, 12, dt);
    if (P.alive && !this.spectatorOnly && P.hp <= 25) { this.heartT -= dt; if (this.heartT <= 0) { this.heartT = 0.85; Sound.play('heart', { vol: 0.45 }); } }
    // 听者
    const f = _g1.set(0, 0, -1).applyQuaternion(cam.quaternion), u = _g2.set(0, 1, 0).applyQuaternion(cam.quaternion);
    Sound.setListener(cam.position, f, u);
    this.updateContextPrompt();
    HUD.update(dt, this);
    // 隐藏回防/军备竞赛中无意义的金钱显示
    if (typeof $ === 'function') {
      const mEl = $('money');
      if (mEl) mEl.classList.toggle('hidden', !!(this.mode && this.mode.showMoney === false));
    }
    // 活跃诱饵弹假红点雷达叠加（30Hz 同步防闪烁）
    if (this.decoyBlips.length) {
      this._decoyRadarT -= dt;
      if (this._decoyRadarT <= 0) {
        this._decoyRadarT = 1 / 30;
        this._drawDecoyRadarOverlay(this.viewTarget || P);
      }
    }
    const scoreDown = Input.bindDown ? Input.bindDown('score') : Input.isDown('Tab');
    const mvpShow = typeof KillcamMVP !== 'undefined' && KillcamMVP.isMvpActive && KillcamMVP.isMvpActive();
    HUD.scoreboard(scoreDown || (this.over && !mvpShow), this);
    if (!P.alive || this.spectatorOnly) {
      const t = this.viewTarget && this.viewTarget.alive ? this.viewTarget : null;
      const pov = this.specFreeCam ? '自由视角' : (this.specFirstPerson ? '第一人称' : '第三人称');
      const xrayTxt = this.specXray ? '透视: 开' : '透视: 关';
      const mid = this.mode.id;
      const waitMsg = (mid === 'comp' || mid === 'wingman' || mid === 'retake') ? '等待下一回合…' : '等待复活…';
      const showSpec = this.spectatorOnly || this.deathT > 2.5;
      const label = this.specFreeCam
        ? `自由视角 [${xrayTxt}] · WASD 飞行 · 空格/C 升降 · Shift 加速 · F 返回跟随 · X 透视开关`
        : (t ? `观战：${t.name} [${pov}] · [${xrayTxt}]  ·  左/右键切视角 · F 自由漫游 · X 透视` : waitMsg);
      HUD.spectate(showSpec ? label : '');
    } else HUD.spectate('');
  }

  sunVisibility(p, dt) {
    const stepDt = Math.min(Math.max(Number(dt) || 0.016, 0.001), 0.1);
    this._sunT = (this._sunT || 0) - stepDt;
    if (this._sunT > 0 && this._sunVis != null) return this._sunVis;
    const elapsed = 0.05 - Math.min(0, this._sunT || 0);
    this._sunT = 0.05; // 固定 20Hz（50ms）采样，避免 240Hz 下射线频次放大 4 倍
    const s = this.eng.sunDir;
    const v = this.world.raycast(p.x, p.y, p.z, s.x, s.y, s.z, 60, {}) ? 0 : 1;
    const alpha = 1 - Math.exp(-8.5 * elapsed);
    this._sunVis = this._sunVis == null ? v : lerp(this._sunVis, v, alpha);
    return this._sunVis;
  }

  onPlayerLand(fs) {
    if (fs > 1.2) this.camLandV -= clamp(fs * 0.34, 0.45, 2.8);
  }

  updateCamera(dt) {
    const P = this.player, cam = this.camera;
    const dtC = Math.min(dt, 0.05);
    // 击杀回放 / 赛后 3D MVP 特写接管相机（回放期间隐藏击杀者 3D 头部网格，杜绝穿模遮挡视线）
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.updateCamera && KillcamMVP.updateCamera(this, cam, dtC)) {
      cam.layers.enable(1);
      const kcKiller = (KillcamMVP.isKillcamActive && KillcamMVP.isKillcamActive() && KillcamMVP.getKillcamKiller)
        ? KillcamMVP.getKillcamKiller(this)
        : null;
      this.setSpecHidden(kcKiller);
      return;
    }
    const bobScale = Settings.data.camBob != null ? clamp(Settings.data.camBob, 0, 1.5) : 1.0;
    // 落地镜头弹性沉降弹簧
    this.camLandV += (-150 * this.camLand - 17 * this.camLandV) * dtC;
    this.camLand = clamp(this.camLand + this.camLandV * dtC, -0.55, 0.25);
    let fov = hToV(Settings.data.fov || 92);
    if (P.alive && !this.spectatorOnly) {
      cam.layers.disable(1);
      this.setSpecHidden(null);
      this.spectating = false; this.specFreeCam = false; this.viewTarget = null;
      const hs = P.hspeed();
      const rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw);
      const latV = (P.vel.x * rx + P.vel.z * rz) / 6.35;
      const fx = Settings.data.motionFx !== false;
      const targetStrafe = fx && !P.sliding && !P.scoped ? clamp(-latV * 1.15 * DEG, -1.45 * DEG, 1.45 * DEG) : 0;
      this.strafeRoll = damp(this.strafeRoll, targetStrafe, 11, dtC);
      let bobX = 0, bobY = 0, bobRoll = 0, bobPitch = 0;
      if (P.onGround && !P.sliding && hs > 0.35) {
        this.headBob += dtC * (4.8 + hs * 0.95) * (P.ducked ? 0.78 : P.sprinting ? 1.18 : 1.0);
        const moveK = clamp((hs - 0.25) / 5.6, 0, 1.25);
        const amt = bobScale * moveK * (P.scoped ? 0.14 : 1.0) * (P.ducked ? 0.65 : P.sprinting ? 1.22 : 1.0);
        bobY = (Math.cos(this.headBob * 2) * 0.5 - 0.5) * 0.044 * amt;
        bobX = Math.sin(this.headBob) * 0.022 * amt;
        bobRoll = Math.sin(this.headBob) * 0.55 * DEG * amt;
        bobPitch = Math.cos(this.headBob * 2) * 0.28 * DEG * amt;
      }
      const landK = bobScale > 0 ? clamp(0.45 + 0.55 * bobScale, 0.45, 1.25) : 0.35;
      cam.position.set(
        P.renderPos.x + rx * bobX,
        P.renderPos.y + P.eyeHeight() + P.stepOffset + bobY + this.camLand * 0.085 * landK,
        P.renderPos.z + rz * bobX,
      );
      const vf = 0.58;
      const pitch = P.pitch + (P.recoilP * vf + P.punchP + P.aimPunchP * 0.7) * DEG + bobPitch + this.camLand * 0.06 * landK;
      const yaw = P.yaw - (P.recoilY * vf + P.punchY - P.aimPunchY * 0.7) * DEG;
      const roll = P.slideAmt * 4.5 * DEG * P.slideRollDir + this.strafeRoll + bobRoll + (P.punchR || 0) * DEG * 0.78;
      cam.rotation.set(clamp(pitch, -1.55, 1.55), yaw, roll, 'YXZ');
      if (P.scoped && P.def.zoom && P.def.zoom.length) {
        const zFov = P.def.zoom[Math.min(P.scoped - 1, P.def.zoom.length - 1)] || 45;
        if (P.def.scopeOverlay === 'dot' && P.adsAmount != null) {
          fov = lerp(fov, hToV(P.def.adsFov || zFov), clamp(P.adsAmount, 0, 1)) + this.shotFov * 0.35;
        } else {
          fov = hToV(zFov) + this.shotFov * 0.35;
        }
      } else if (P.adsAmount > 0.01 && P.def?.scopeOverlay === 'dot' && P.def.adsFov) {
        fov = lerp(fov, hToV(P.def.adsFov), clamp(P.adsAmount, 0, 1)) + this.shotFov * 0.45;
      } else {
        fov += P.slideAmt * 5 + (P.sprinting ? 3.2 : 0) + this.shotFov + this.killPulse * 1.15;
      }
    } else {
      this.deathT += dt;
      cam.layers.enable(1);
      if (!this.spectatorOnly && (this.deathT < 2.5 || !this.mode.spectateAllowed)) {
        this.setSpecHidden(null);
        const base = _g3.copy(P.model && P.model.ragdoll ? P.model.ragdoll.p[1] : P.pos); base.y += 0.25;
        const k = easeInOut(clamp(this.deathT / 1.1, 0, 1));
        const dir = dirFromAngles(this.deathYaw || 0, this.deathPitch || -0.4, _g1);
        const want = _g2.copy(base).addScaledVector(dir, -2.8);
        const h = this.world.raycast(base.x, base.y, base.z, -dir.x, -dir.y, -dir.z, 2.8, {});
        if (h) want.copy(base).addScaledVector(dir, -Math.max(0.3, h.t - 0.2));
        if (this.deathEye && k < 1) want.lerpVectors(this.deathEye, want, k);
        cam.position.copy(want);
        cam.lookAt(base);
        cam.rotation.z = 0;
        if (this.deathQuat && k < 1) cam.quaternion.slerpQuaternions(this.deathQuat, _gq.copy(cam.quaternion), k);
      } else {
        this.spectating = true;
        if (this.specFreeCam) {
          this.setSpecHidden(null);
          if (!this._freeCamPos) {
            this._freeCamPos = cam.position.clone();
            this._clampFreeCamPos(this._freeCamPos);
            this._freeCamYaw = cam.rotation.y || 0;
            this._freeCamPitch = clamp(cam.rotation.x || 0, -1.45, 1.45);
          }
          const canMove = typeof Input !== 'undefined' && (Input.locked || Input.softActive) && !(typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen || HUD.isChatOpen)) && !Input.isTyping();
          if (canMove) {
            const fwd = (Input.isDown('KeyW') ? 1 : 0) - (Input.isDown('KeyS') ? 1 : 0);
            const side = (Input.isDown('KeyD') ? 1 : 0) - (Input.isDown('KeyA') ? 1 : 0);
            const up = (Input.isDown('Space') ? 1 : 0) - ((Input.isDown('ControlLeft') || Input.isDown('ControlRight') || Input.isDown('KeyC')) ? 1 : 0);
            const boost = (Input.isDown('ShiftLeft') || Input.isDown('ShiftRight')) ? 2.2 : 1.0;
            const spd = 11.5 * boost;
            const yaw = this._freeCamYaw || 0;
            const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
            const rx = Math.cos(yaw), rz = -Math.sin(yaw);
            let vx = fx * fwd + rx * side;
            let vz = fz * fwd + rz * side;
            const hLen = Math.hypot(vx, vz);
            if (hLen > 1) { vx /= hLen; vz /= hLen; }
            this._freeCamPos.x += vx * spd * dtC;
            this._freeCamPos.z += vz * spd * dtC;
            this._freeCamPos.y += up * spd * 0.85 * dtC;
            this._clampFreeCamPos(this._freeCamPos);
          }
          cam.position.lerp(this._freeCamPos, 1 - Math.exp(-dtC * 18));
          cam.rotation.set(clamp(this._freeCamPitch || 0, -1.52, 1.52), this._freeCamYaw || 0, 0, 'YXZ');
        } else {
        if (!this.viewTarget || !this.viewTarget.alive || this.viewTarget.disconnected) this.nextSpectate(1);
        const T = this.viewTarget;
        if (T && T.alive) {
          if (this.specFirstPerson) {
            const ths = T.hspeed();
            const trx = Math.cos(T.yaw), trz = -Math.sin(T.yaw);
            let sbX = 0, sbY = 0, sbR = 0, sbP = 0;
            if (T.onGround && !T.sliding && ths > 0.35) {
              this.headBob += dtC * (4.8 + ths * 0.95) * (T.ducked ? 0.78 : T.sprinting ? 1.18 : 1.0);
              const amt = bobScale * clamp((ths - 0.25) / 5.6, 0, 1.15) * (T.scoped ? 0.14 : 0.85);
              sbY = (Math.cos(this.headBob * 2) * 0.5 - 0.5) * 0.040 * amt;
              sbX = Math.sin(this.headBob) * 0.018 * amt;
              sbR = Math.sin(this.headBob) * 0.48 * DEG * amt;
              sbP = Math.cos(this.headBob * 2) * 0.24 * DEG * amt;
            }
            cam.position.set(T.renderPos.x + trx * sbX, T.renderPos.y + T.eyeHeight() + (T.stepOffset || 0) + sbY, T.renderPos.z + trz * sbX);
            const vf = 0.58;
            const pitch = T.pitch + ((T.recoilP || 0) * vf + (T.punchP || 0)) * DEG + sbP;
            const yaw = T.yaw - ((T.recoilY || 0) * vf + (T.punchY || 0)) * DEG;
            // 第一人称观战补齐滑铲滚转与 FOV 动态缩放
            const roll = (T.slideAmt || 0) * 4.5 * DEG * (T.slideRollDir || 1) + sbR + (T.punchR || 0) * DEG * 0.72;
            cam.rotation.set(clamp(pitch, -1.55, 1.55), yaw, roll, 'YXZ');
            if (T.scoped && T.def && T.def.zoom && T.def.zoom.length) {
              fov = hToV(T.def.zoom[Math.min(T.scoped - 1, T.def.zoom.length - 1)] || 45);
            } else {
              fov += (T.slideAmt || 0) * 5 + (T.sprinting ? 3.2 : 0);
            }
            this.setSpecHidden(T);
          } else {
            this.setSpecHidden(null);
            const eye = _g1.set(T.renderPos.x, T.renderPos.y + T.eyeHeight(), T.renderPos.z);
            const f = dirFromAngles(T.yaw, T.pitch * 0.6, _g2);
            const r = _g3.set(Math.cos(T.yaw), 0, -Math.sin(T.yaw));
            const want = _g4.copy(eye).addScaledVector(f, -2.4).addScaledVector(r, 0.35).add(_v1.set(0, 0.45, 0));
            const dx = want.x - eye.x, dy = want.y - eye.y, dz = want.z - eye.z, L = Math.hypot(dx, dy, dz);
            const h = this.world.raycast(eye.x, eye.y, eye.z, dx / L, dy / L, dz / L, L, {});
            if (h) want.set(eye.x + dx / L * Math.max(0.3, h.t - 0.2), eye.y + dy / L * Math.max(0.3, h.t - 0.2), eye.z + dz / L * Math.max(0.3, h.t - 0.2));
            cam.position.lerp(want, 1 - Math.exp(-dt * 12));
            cam.lookAt(_v1.copy(eye).addScaledVector(f, 6));
          }
        } else {
          this.setSpecHidden(null);
        }
        }
      }
    }
    if (this.shake > 0 && Settings.data.motionFx !== false && Settings.data.fxShake !== false) {
      cam.rotation.x += (Math.random() - 0.5) * 0.02 * this.shake;
      cam.rotation.y += (Math.random() - 0.5) * 0.02 * this.shake;
      cam.rotation.z += (Math.random() - 0.5) * 0.012 * this.shake;
    }
    if (Math.abs(cam.fov - fov) > 8) cam.fov = fov; else cam.fov = damp(cam.fov, fov, 16, dt);
    cam.updateProjectionMatrix();
  }

  _syncUtilityStats() {
    if (this.client || !this.net || !this.net.host || typeof this.net.broadcastUtilityStats !== 'function') return;
    if (typeof window === 'undefined' || !window.RoundReplay || !window.RoundReplay.Utility) return;
    const rev = window.RoundReplay.Utility.getRevision();
    if (rev === this._utilSyncRev) return;
    this._utilSyncRev = rev;
    this.net.broadcastUtilityStats(window.RoundReplay.Utility.exportSyncPayload());
  }

  applyNadeBookmark(bookmarkId) {
    if (typeof window === 'undefined' || !window.NadeTrainer || typeof window.NadeTrainer.applyBookmark !== 'function') {
      return { ok: false, reason: 'unavailable' };
    }
    if (typeof window.NadeTrainer.isPracticeAllowed === 'function' && !window.NadeTrainer.isPracticeAllowed(this)) {
      return { ok: false, reason: 'not_practice' };
    }
    return window.NadeTrainer.applyBookmark(bookmarkId, this.player, this);
  }

  retryRetakeSame() {
    if (!this.mode || this.mode.id !== 'retake') return false;
    if (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.retrySame === 'function') {
      window.RetakeEditor.retrySame({ map: this.map, world: this.world });
    }
    if (typeof this.mode.startRound === 'function') {
      this.mode.startRound({ retakeAction: 'retry' });
      return true;
    }
    return false;
  }

  rerandomizeRetake() {
    if (!this.mode || this.mode.id !== 'retake') return false;
    if (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.rerandomize === 'function') {
      window.RetakeEditor.rerandomize({ map: this.map, world: this.world });
    }
    if (typeof this.mode.startRound === 'function') {
      this.mode.startRound({ retakeAction: 'rerandomize' });
      return true;
    }
    return false;
  }

  // R06 (#14): 与 src/shared/sandstorm-ranks.ts:432-450 严格同源的个人 XP 计算（联机 0 贡献败局 = 90，单人 = 50）
  computePersonalMatchXp(source, won, stats, isMvp) {
    if (typeof KillcamMVP !== 'undefined' && typeof KillcamMVP.computeMatchXp === 'function') {
      return KillcamMVP.computeMatchXp(source, won, stats, isMvp);
    }
    const s = stats && typeof stats === 'object' ? stats : {};
    const kills = Math.max(0, Math.min(60, Math.round(Number(s.kills) || 0)));
    const headshots = Math.max(0, Math.min(kills, Math.round(Number(s.headshots) || 0)));
    const assists = Math.max(0, Math.min(40, Math.round(Number(s.assists) || 0)));
    const isOnline = source === 'online';
    const base = isOnline ? 80 : 40;
    const outcome = won ? (isOnline ? 70 : 30) : 10;
    const combat =
      kills * (isOnline ? 10 : 5) +
      headshots * (isOnline ? 4 : 2) +
      assists * (isOnline ? 3 : 1);
    const mvpBonus = isMvp ? (isOnline ? 50 : 20) : 0;
    return Math.min(1200, Math.max(10, base + outcome + combat + mvpBonus));
  }

  /**
   * R06 (#14): Canonical MVP comparator & eligibility rule shared identically
   * across UI match summary, local career, archive payload, and server settlement.
   * Descending order: mvps -> kills -> damage -> -deaths -> stable userId/actorId.
   */
  static compareMvpCandidates(a, b) {
    const mvpsA = Math.max(0, Math.round(Number(a && (a.mvps != null ? a.mvps : a.mvp)) || 0));
    const mvpsB = Math.max(0, Math.round(Number(b && (b.mvps != null ? b.mvps : b.mvp)) || 0));
    if (mvpsB !== mvpsA) return mvpsB - mvpsA;

    const killsA = Math.max(0, Math.round(Number(a && a.kills) || 0));
    const killsB = Math.max(0, Math.round(Number(b && b.kills) || 0));
    if (killsB !== killsA) return killsB - killsA;

    const dmgA = Math.max(0, Math.round(Number(a && (a.damage != null ? a.damage : a.damageDealt)) || 0));
    const dmgB = Math.max(0, Math.round(Number(b && (b.damage != null ? b.damage : b.damageDealt)) || 0));
    if (dmgB !== dmgA) return dmgB - dmgA;

    const deathsA = Math.max(0, Math.round(Number(a && a.deaths) || 0));
    const deathsB = Math.max(0, Math.round(Number(b && b.deaths) || 0));
    if (deathsA !== deathsB) return deathsA - deathsB;

    const idA = `${String((a && a.userId) || '').trim()}\0${String((a && (a.actorId != null ? a.actorId : a.id)) || '').trim()}\0${String((a && a.name) || '')}`;
    const idB = `${String((b && b.userId) || '').trim()}\0${String((b && (b.actorId != null ? b.actorId : b.id)) || '').trim()}\0${String((b && b.name) || '')}`;
    return idA < idB ? -1 : (idA > idB ? 1 : 0);
  }

  static resolveCanonicalMvp(rows, opts) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const ranked = rows.slice().sort(Game.compareMvpCandidates);
    const top = ranked[0] || null;
    if (!top) return null;
    const isDraw = !!(opts && (opts.draw || opts.winnerTeam === 'draw'));
    const topKills = Math.max(0, Math.round(Number(top.kills) || 0));
    const topMvps = Math.max(0, Math.round(Number(top.mvps != null ? top.mvps : top.mvp) || 0));
    const topDmg = Math.max(0, Math.round(Number(top.damage != null ? top.damage : top.damageDealt) || 0));
    if (isDraw && topKills <= 0 && topMvps <= 0 && topDmg <= 0) {
      return null;
    }
    return top;
  }

  getPublicMatchSummary(rawSummary) {
    const src = rawSummary || this._publicMatchSummary || this.matchSummary;
    if (!src || typeof src !== 'object') return null;
    const stripRow = (r) => {
      if (!r || typeof r !== 'object') return r;
      const c = Object.assign({}, r);
      delete c.isPlayer;
      return c;
    };
    const teams = src.teams && typeof src.teams === 'object'
      ? {
          CT: Array.isArray(src.teams.CT) ? src.teams.CT.map(stripRow) : [],
          T: Array.isArray(src.teams.T) ? src.teams.T.map(stripRow) : [],
        }
      : { CT: [], T: [] };
    const cleanMvp = src.mvp ? stripRow(src.mvp) : null;
    const mvpActorId = src.mvpActorId !== undefined
      ? (src.mvpActorId != null ? String(src.mvpActorId) : null)
      : (cleanMvp && cleanMvp.id != null ? String(cleanMvp.id) : null);
    const mvpUserId = src.mvpUserId !== undefined
      ? (src.mvpUserId ? String(src.mvpUserId) : null)
      : (cleanMvp && cleanMvp.userId ? String(cleanMvp.userId) : null);
    const mvpName = src.mvpName !== undefined
      ? (src.mvpName || null)
      : (cleanMvp && cleanMvp.name ? String(cleanMvp.name) : null);
    return {
      matchId: src.matchId,
      matchGen: src.matchGen,
      modeId: src.modeId,
      mapId: src.mapId,
      score: src.score ? { CT: Number(src.score.CT) || 0, T: Number(src.score.T) || 0 } : { CT: 0, T: 0 },
      winnerTeam: src.winnerTeam,
      draw: !!src.draw,
      perRoundHistory: Array.isArray(src.perRoundHistory) ? src.perRoundHistory.map((h) => Object.assign({}, h)) : [],
      teams,
      topKills: src.topKills ? stripRow(src.topKills) : null,
      topAssists: src.topAssists ? stripRow(src.topAssists) : null,
      topDamage: src.topDamage ? stripRow(src.topDamage) : null,
      mvp: cleanMvp,
      mvpActorId,
      mvpUserId,
      mvpName,
      mvpMusicKit: src.mvpMusicKit || 'default_sandstorm',
      utilityStats: src.utilityStats ? JSON.parse(JSON.stringify(src.utilityStats)) : {},
      partyPreserved: !!src.partyPreserved,
      isTraining: !!src.isTraining,
    };
  }

  computePersonalSummary(publicSummary) {
    const pub = publicSummary && typeof publicSummary === 'object' ? publicSummary : {};
    const modeId = String(pub.modeId || (this.mode && this.mode.id) || (this.opts && this.opts.mode) || 'comp');
    const isSpectator = Boolean(this.spectatorOnly || (this.net && this.net.isSpectator));
    const isTraining = Boolean(
      pub.isTraining ||
      this.isTestFire ||
      modeId === 'range' ||
      modeId === 'parkour' ||
      (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(this)),
    );
    if (isSpectator || isTraining) {
      return {
        xpGain: 0,
        levelBefore: null,
        levelAfter: null,
        unlocks: [],
        isSpectator,
        isTraining,
      };
    }

    const allRows = [
      ...((pub.teams && Array.isArray(pub.teams.CT)) ? pub.teams.CT : []),
      ...((pub.teams && Array.isArray(pub.teams.T)) ? pub.teams.T : []),
    ];
    const myUserId = (this.player && this.player.userId)
      ? String(this.player.userId)
      : ((typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated && SandstormAccount.isAuthenticated() && SandstormAccount.getUserId)
        ? String(SandstormAccount.getUserId() || '')
        : '');
    const myActorId = (this.net && this.net.myId != null)
      ? this.net.myId
      : (this.player && this.player.id != null ? this.player.id : null);
    const myPid = (this.net && this.net.conn && this.net.conn.id != null)
      ? this.net.conn.id
      : (this.player && this.player.pid != null ? this.player.pid : null);

    let meRow = null;
    if (myUserId) {
      meRow = allRows.find((r) => r && r.userId && String(r.userId) === myUserId) || null;
    }
    if (!meRow && myActorId != null) {
      meRow = allRows.find((r) => r && r.id != null && String(r.id) === String(myActorId)) || null;
    }
    if (!meRow && myPid != null && myPid !== 0) {
      meRow = allRows.find((r) => r && r.pid != null && Number(r.pid) === Number(myPid)) || null;
    }
    if (!meRow && this.player && !this.client) {
      meRow = allRows.find((r) => r && r.id != null && String(r.id) === String(this.player.id)) || null;
    }
    if (!meRow && this.player) {
      meRow = {
        id: this.player.id,
        userId: this.player.userId || (myUserId || null),
        name: this.player.name || '',
        team: this.player.team === 'T' ? 'T' : 'CT',
        kills: Math.max(0, Math.round(this.player.kills || 0)),
        deaths: Math.max(0, Math.round(this.player.deaths || 0)),
        assists: Math.max(0, Math.round(this.player.assists || 0)),
        headshots: Math.max(0, Math.round(this.player.headshots || 0)),
        damage: Math.max(0, Math.round(this.player.damageDealt || 0)),
        mvps: Math.max(0, Math.round(this.player.mvp || 0)),
      };
    }
    if (!meRow) {
      return { xpGain: 0, levelBefore: null, levelAfter: null, unlocks: [], isSpectator: false, isTraining: false };
    }

    const draw = !!pub.draw || pub.winnerTeam === 'draw';
    const mvp = pub.mvp || null;
    const mvpKills = mvp ? Math.max(0, Math.round(Number(mvp.kills) || 0)) : 0;
    const mvpMvps = mvp ? Math.max(0, Math.round(Number(mvp.mvps != null ? mvp.mvps : mvp.mvp) || 0)) : 0;
    const mvpDamage = mvp ? Math.max(0, Math.round(Number(mvp.damage) || 0)) : 0;
    const mvpEligible = Boolean(mvp && !(draw && mvpKills <= 0 && mvpMvps <= 0 && mvpDamage <= 0));

    let isMvp = false;
    if (mvpEligible) {
      const mvpUid = pub.mvpUserId || (mvp && mvp.userId) || null;
      const mvpAid = pub.mvpActorId != null ? pub.mvpActorId : (mvp && mvp.id != null ? mvp.id : null);
      if (mvpUid && (meRow.userId || myUserId)) {
        isMvp = String(mvpUid) === String(meRow.userId || myUserId);
      } else if (mvpAid != null && meRow.id != null) {
        isMvp = String(mvpAid) === String(meRow.id);
      } else if (mvp && mvp.name && meRow.name) {
        isMvp = mvp.name === meRow.name &&
          Number(mvp.kills || 0) === Number(meRow.kills || 0) &&
          Number(mvp.mvps || 0) === Number(meRow.mvps || 0) &&
          Number(mvp.deaths || 0) === Number(meRow.deaths || 0);
      }
    }
    const won = modeId === 'ffa'
      ? isMvp
      : (!draw && meRow.team === pub.winnerTeam);
    const source = this.net ? 'online' : 'solo';
    const xpGain = this.computePersonalMatchXp(source, won, meRow, isMvp);

    if (!this._personalXpBase) {
      const profBefore = (typeof SandstormAccount !== 'undefined' && SandstormAccount.getMyRankProgress)
        ? SandstormAccount.getMyRankProgress()
        : { rank: { id: 'private', tier: 1, name: '列兵' }, currentXp: 0, progressPct: 0 };
      this._personalXpBase = {
        tier: profBefore.rank ? profBefore.rank.tier : 1,
        name: profBefore.rank ? profBefore.rank.name : '列兵',
        xp: Math.max(0, Number(profBefore.currentXp) || 0),
      };
    }
    const levelBefore = Object.assign({}, this._personalXpBase);
    const afterXp = levelBefore.xp + xpGain;
    const rankAfter = (typeof SandstormAccount !== 'undefined' && SandstormAccount.getRankMeta)
      ? SandstormAccount.getRankMeta(afterXp)
      : { tier: levelBefore.tier, name: levelBefore.name };
    const levelAfter = {
      tier: rankAfter ? rankAfter.tier : levelBefore.tier,
      name: rankAfter ? rankAfter.name : levelBefore.name,
      xp: afterXp,
    };
    const unlocks = (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.getNewlyUnlockedThisMatch === 'function')
      ? window.AchievementsV9.getNewlyUnlockedThisMatch()
      : [];

    return {
      xpGain,
      levelBefore,
      levelAfter,
      unlocks,
      isSpectator: false,
      isTraining: false,
    };
  }

  applyMatchSummary(publicSummary) {
    const pub = this.getPublicMatchSummary(publicSummary);
    if (!pub) return null;
    this._publicMatchSummary = pub;
    const personal = this.computePersonalSummary(pub);
    const merged = Object.assign({}, pub, personal, { _personalComputed: true });
    this.matchSummary = merged;
    return merged;
  }

  buildMatchSummary(forcedWinner) {
    const md = this.mode || {};
    const scCT = Math.max(0, Math.round((md.score && md.score.CT) || 0));
    const scT = Math.max(0, Math.round((md.score && md.score.T) || 0));
    const winnerTeam = forcedWinner === 'CT' || forcedWinner === 'T'
      ? forcedWinner
      : (scCT === scT ? 'draw' : (scCT > scT ? 'CT' : 'T'));
    const draw = winnerTeam === 'draw';
    const utilMap = (typeof window !== 'undefined' && window.RoundReplay && window.RoundReplay.Utility)
      ? window.RoundReplay.Utility.getAllStats()
      : {};
    const normRow = (a, idx) => {
      const idStr = String(a.id != null ? a.id : (idx + 1));
      const util = utilMap[idStr] || {
        actorId: idStr, name: a.name || '', team: a.team || 'CT',
        enemiesFlashed: 0, enemyBlindSec: 0, teamFlashed: 0, teamBlindSec: 0,
        heDamageEnemy: 0, heDamageTeam: 0, mollyDamageEnemy: 0, mollyDamageTeam: 0, firesExtinguished: 0,
      };
      const eqKit = a.mvpMusicKit
        || (a.isPlayer && typeof window !== 'undefined' && window.AchievementsV9 ? window.AchievementsV9.getEquippedMvpMusicKit() : 'default_sandstorm');
      const eqStyle = a.dogtagStyle
        || (a.isPlayer && typeof window !== 'undefined' && window.AchievementsV9 ? window.AchievementsV9.getEquippedDogtagStyle() : 'tactical_steel');
      return {
        id: a.id != null ? a.id : (idx + 1),
        pid: a.pid != null ? Number(a.pid) : (a.isPlayer && this.net && this.net.conn ? Number(this.net.conn.id) || 0 : 0),
        userId: (a.userId && !a.isBot) ? String(a.userId) : null,
        name: a.name || ('特勤 ' + (idx + 1)),
        team: a.team === 'T' ? 'T' : 'CT',
        isPlayer: !!a.isPlayer,
        isBot: !!a.isBot,
        disconnected: !!a.disconnected,
        kills: Math.max(0, Math.round(a.kills || 0)),
        deaths: Math.max(0, Math.round(a.deaths || 0)),
        assists: Math.max(0, Math.round(a.assists || 0)),
        headshots: Math.max(0, Math.round(a.headshots || 0)),
        damage: Math.max(0, Math.round(a.damageDealt || 0)),
        mvps: Math.max(0, Math.round(a.mvp || 0)),
        mvpMusicKit: eqKit,
        dogtagStyle: eqStyle,
        utility: util,
      };
    };
    const rows = (this.actors || []).map(normRow);
    const mvpRow = Game.resolveCanonicalMvp(rows, { draw, winnerTeam });
    const topKills = rows.slice().sort((a, b) => (b.kills - a.kills) || (b.damage - a.damage))[0] || null;
    const topAssists = rows.slice().sort((a, b) => (b.assists - a.assists) || (b.damage - a.damage))[0] || null;
    const topDamage = rows.slice().sort((a, b) => (b.damage - a.damage) || (b.kills - a.kills))[0] || null;
    const teams = {
      CT: rows.filter((r) => r.team === 'CT').sort(Game.compareMvpCandidates),
      T: rows.filter((r) => r.team === 'T').sort(Game.compareMvpCandidates),
    };
    const perRoundHistory = (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.getPerRoundHistory === 'function')
      ? window.RoundReplay.getPerRoundHistory()
      : [];
    const isTraining = !!(typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(this));
    const mvpMusicKit = (mvpRow && mvpRow.mvpMusicKit) || 'default_sandstorm';

    const publicSummary = {
      matchId: this.matchId || ('m_' + this.matchGen),
      matchGen: this.matchGen || 1,
      modeId: md.id || 'comp',
      mapId: (this.map && this.map.id) || (this.opts && this.opts.map) || 'dust',
      score: { CT: scCT, T: scT },
      winnerTeam,
      draw,
      perRoundHistory,
      teams,
      topKills,
      topAssists,
      topDamage,
      mvp: mvpRow ? Object.assign({}, mvpRow, { title: (typeof KillcamMVP !== 'undefined' && KillcamMVP.getState && KillcamMVP.getState().mvp?.title) || '全场最佳' }) : null,
      mvpActorId: mvpRow ? String(mvpRow.id) : null,
      mvpUserId: (mvpRow && mvpRow.userId) ? String(mvpRow.userId) : null,
      mvpName: mvpRow ? mvpRow.name : null,
      mvpMusicKit,
      utilityStats: utilMap,
      partyPreserved: Boolean(!this.net || (typeof Lobby !== 'undefined' && Lobby.roomCode)),
      isTraining,
    };
    return this.applyMatchSummary(publicSummary);
  }

  getMatchSummary() {
    return this.matchSummary || this.buildMatchSummary();
  }

  // 本机生涯统计持久化（幂等：已登录用户同步更新带属主的本地缓存；未登录访客额外记录 guestDelta 待登录后迁移）
  recordCareerLocal(forcedWinner) {
    if (this.spectatorOnly || this.isTestFire) return;
    if (typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(this)) {
      return;
    }
    const md = this.mode;
    if (!md || md.id === 'range' || md.id === 'parkour') return;
    const me = this.actors.find((a) => a.isPlayer);
    if (!me) return;

    // V6/V7/V8 #15: 若本局此前因游客增量或本机生涯持久化失败留有待重试状态，
    // 再次调用真实归档入口时严格按单局凭据 _careerMatchToken 协调恢复与重试幂等性：
    //  1) 若该单局凭据已被账户恢复路径（flushDeferredGuestDelta / applyAuthState / 后续新局合并）消费，
    //     绝不因“账户待刷盘队列已空”而重放 recordGuestDelta（杜绝账户恢复与同局显式重试交错重复计账）；
    //  2) 若该单局仍未消费且仍处于待刷盘状态，安全尝试刷盘或落盘（绝不跳过真正尚未落盘的统计）；
    //  3) 本机 career 快照补写严格校验属主与迁移状态，绝不覆盖已登录账号缓存或复活已结算无主缓存。
    if (this._careerSaved || this._pendingGuestDeltaRetry || this._pendingCareerCacheSnapshot) {
      let tokenConsumed = false;
      if (this._pendingGuestDeltaRetry && !this.net && typeof SandstormAccount !== 'undefined') {
        const token = this._careerMatchToken || '';
        const alreadyConsumed = Boolean(
          token &&
          typeof SandstormAccount.isGuestMatchConsumed === 'function' &&
          SandstormAccount.isGuestMatchConsumed(token),
        );
        if (alreadyConsumed) {
          tokenConsumed = true;
          this._pendingGuestDeltaRetry = null;
          this._guestDeltaPersisted = true;
          this._careerSaved = true;
        } else {
          const isDeferred = Boolean(
            token &&
            typeof SandstormAccount._isGuestMatchDeferred === 'function' &&
            SandstormAccount._isGuestMatchDeferred(token),
          );
          const retried = (isDeferred || (SandstormAccount.hasPendingUnpersistedGuestDelta && SandstormAccount.hasPendingUnpersistedGuestDelta()))
            ? SandstormAccount.flushDeferredGuestDelta()
            : SandstormAccount.recordGuestDelta(this._pendingGuestDeltaRetry, {
                isTraining: false,
                mode: md.id,
                modeId: md.id,
                opts: this.opts,
                _deferOnFailure: true,
                matchToken: token,
              });
          if (retried) {
            tokenConsumed = true;
            this._pendingGuestDeltaRetry = null;
            this._guestDeltaPersisted = true;
            this._careerSaved = true;
          }
        }
      }
      if (this._pendingCareerCacheSnapshot) {
        try {
          let snap = null;
          try {
            snap = JSON.parse(JSON.stringify(this._pendingCareerCacheSnapshot));
          } catch (e) {
            snap = Object.assign({}, this._pendingCareerCacheSnapshot);
          }
          const hasAcct = typeof SandstormAccount !== 'undefined';
          const isAuthNow = hasAcct && SandstormAccount.isAuthenticated();
          const curUid = hasAcct ? SandstormAccount.getUserId() : '';
          const metaNow = hasAcct && typeof SandstormAccount.getSyncMeta === 'function' ? SandstormAccount.getSyncMeta() : null;
          const existingCache = hasAcct && typeof SandstormAccount.readCareerCache === 'function' ? SandstormAccount.readCareerCache() : null;
          const memCache = hasAcct && SandstormAccount._unpersistedCareerCache && typeof SandstormAccount._unpersistedCareerCache === 'object'
            ? SandstormAccount._unpersistedCareerCache
            : null;
          const hasStillPending = hasAcct && SandstormAccount.hasPendingUnpersistedGuestDelta();
          const isSnapBatchAbsorbed = (obj) => {
            if (!obj || typeof obj !== 'object') return false;
            if (hasAcct && typeof SandstormAccount._isUnownedCareerMarkerAbsorbed === 'function') {
              return Boolean(SandstormAccount._isUnownedCareerMarkerAbsorbed(obj));
            }
            const unp = obj._unpersistedGuestDelta;
            const bid = unp && typeof unp.batchId === 'string' ? unp.batchId.trim() : '';
            return Boolean(
              hasAcct &&
              bid &&
              typeof SandstormAccount._isPendingBatchAbsorbed === 'function' &&
              SandstormAccount._isPendingBatchAbsorbed(bid),
            );
          };
          let shouldDiscardSnap = false;
          let upgradedFromMem = false;
          let snapCarriesActivePending = false;
          if (snap._ownerUserId) {
            if (!isAuthNow || String(snap._ownerUserId) !== String(curUid || '')) {
              shouldDiscardSnap = true;
            }
          } else {
            if (memCache && !memCache._ownerUserId && Number(memCache.matches || 0) > Number(snap.matches || 0)) {
              // 若同页后续对局已产生更新的无主内存生涯快照，补写最新完整快照而非回退到旧快照
              snap = JSON.parse(JSON.stringify(memCache));
              upgradedFromMem = true;
            }
            const snapMarkerAbsorbed = isSnapBatchAbsorbed(snap);
            const activeDeferredBatchId = (
              hasAcct &&
              typeof SandstormAccount.getDeferredPendingBatchId === 'function'
            ) ? SandstormAccount.getDeferredPendingBatchId() : '';
            const snapBatchId = (snap._unpersistedGuestDelta && typeof snap._unpersistedGuestDelta.batchId === 'string')
              ? snap._unpersistedGuestDelta.batchId.trim()
              : '';
            snapCarriesActivePending = Boolean(
              snap._unpersistedGuestDelta &&
              !snapMarkerAbsorbed &&
              hasStillPending &&
              (upgradedFromMem || !tokenConsumed || (activeDeferredBatchId && snapBatchId === activeDeferredBatchId)),
            );
            const existingHasActiveUnpersisted = Boolean(
              existingCache &&
              !existingCache._ownerUserId &&
              existingCache._unpersistedGuestDelta &&
              !isSnapBatchAbsorbed(existingCache),
            );
            if (
              isAuthNow ||
              (!hasStillPending && metaNow && metaNow.legacyMigrated) ||
              (existingCache && existingCache._ownerUserId) ||
              (existingCache && Number(existingCache.matches || 0) >= Number(snap.matches || 0) && (!snapCarriesActivePending || existingHasActiveUnpersisted)) ||
              (existingHasActiveUnpersisted && !snapCarriesActivePending)
            ) {
              shouldDiscardSnap = true;
            }
          }
          if (shouldDiscardSnap) {
            this._pendingCareerCacheSnapshot = null;
            this._careerSaved = true;
          } else {
            const shouldStripMarker = Boolean(
              isSnapBatchAbsorbed(snap) ||
              (hasAcct && !hasStillPending) ||
              (hasAcct && tokenConsumed && !snapCarriesActivePending),
            );
            if (shouldStripMarker) {
              delete snap._unpersistedGuestDelta;
              delete snap._unpersistedGuestMatches;
            }
            localStorage.setItem('sandstorm_career_v1', JSON.stringify(snap));
            if (hasAcct && typeof SandstormAccount._clearUnpersistedCareerCache === 'function') {
              if (!memCache || Number(memCache.matches || 0) <= Number(snap.matches || 0)) {
                SandstormAccount._clearUnpersistedCareerCache();
              }
            }
            this._pendingCareerCacheSnapshot = null;
            this._careerSaved = true;
          }
        } catch (e) { /* keep pending career snapshot for next retry */ }
      }
      return;
    }

    try {
      const CAREER_KEY = 'sandstorm_career_v1';
      const isAuthStart = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated();
      const curUidStart = isAuthStart ? String(SandstormAccount.getUserId() || '') : '';
      const raw = localStorage.getItem(CAREER_KEY);
      const diskCareer = raw ? JSON.parse(raw) : {};
      // V9 #15: 若同页上一局因配额满导致 sandstorm_career_v1 落盘失败，优先从同属主的内存未落盘生涯快照继续累加，
      // 避免释放空间后的下一局从陈旧磁盘旧档起算而丢失上一局的本地展示统计（同时保护全部 10 类统计字段）。
      const effectiveCareer = (
        typeof SandstormAccount !== 'undefined' &&
        typeof SandstormAccount.getEffectiveCareerCache === 'function'
      ) ? SandstormAccount.getEffectiveCareerCache(isAuthStart ? curUidStart : '') : null;
      const career = (effectiveCareer && typeof effectiveCareer === 'object') ? effectiveCareer : diskCareer;
      // V7/V9 #15: 识别尚未纳入迁移的 pre-guestDelta 遗留无主旧生涯（必须同时排除已被吸收进内存待恢复队列/已持久化/已结算状态），
      // 确保一份无主旧档在一次完整迁移过程中严格只纳入一次，杜绝双键写入失败后后续新局重复合并旧档！
      const legacyAlreadyAbsorbed = Boolean(
        typeof SandstormAccount !== 'undefined' &&
        typeof SandstormAccount.hasAbsorbedLegacyCareer === 'function' &&
        SandstormAccount.hasAbsorbedLegacyCareer(),
      );
      const hadPreExistingUnmigratedLegacy = Boolean(
        typeof SandstormAccount !== 'undefined' &&
        !isAuthStart &&
        !this.net &&
        !legacyAlreadyAbsorbed &&
        career &&
        !career._ownerUserId &&
        !career._unpersistedGuestDelta &&
        Number(career._unpersistedGuestMatches || 0) === 0 &&
        typeof SandstormAccount._hasGuestDeltaStats === 'function' &&
        SandstormAccount._hasGuestDeltaStats(career) &&
        !SandstormAccount.getGuestDelta() &&
        !SandstormAccount.getSyncMeta().legacyMigrated,
      );
      const preExistingLegacySnapshot = hadPreExistingUnmigratedLegacy
        ? SandstormAccount._stripGuestDeltaMeta(career)
        : null;
      const mapId = (this.map && this.map.id) || (this.opts && this.opts.map) || 'dust';
      const scCT = (md.score && md.score.CT) || 0;
      const scT = (md.score && md.score.T) || 0;
      const resolvedWinner = (forcedWinner === 'CT' || forcedWinner === 'T')
        ? forcedWinner
        : (scCT === scT ? 'draw' : (scCT > scT ? 'CT' : 'T'));
      const isDraw = resolvedWinner === 'draw';
      const canonicalMvp = Game.resolveCanonicalMvp(this.actors, { draw: isDraw, winnerTeam: resolvedWinner });
      let won = false;
      if (md.id === 'ffa') {
        won = canonicalMvp === me;
      } else {
        won = !isDraw && me.team === resolvedWinner;
      }
      const kAdd = Math.max(0, Math.round(me.kills || 0));
      const dAdd = Math.max(0, Math.round(me.deaths || 0));
      const aAdd = Math.max(0, Math.round(me.assists || 0));
      const hAdd = Math.max(0, Math.round(me.headshots || 0));
      const dmgAdd = Math.max(0, Math.round(me.damageDealt || 0));
      const mvpAdd = (canonicalMvp === me) ? 1 : 0;

      career.matches = (career.matches || 0) + 1;
      career.wins = (career.wins || 0) + (won ? 1 : 0);
      career.kills = (career.kills || 0) + kAdd;
      career.deaths = (career.deaths || 0) + dAdd;
      career.assists = (career.assists || 0) + aAdd;
      career.headshots = (career.headshots || 0) + hAdd;
      career.damage = (career.damage || 0) + dmgAdd;
      career.mvps = (career.mvps || 0) + mvpAdd;
      career.weapons = career.weapons || {};
      const wk = me.weaponKills || {};
      const matchWeapons = {};
      let recordedAny = false;
      for (const wid of Object.keys(wk)) {
        const cnt = Math.max(0, Math.round(wk[wid] || 0));
        if (cnt > 0 && WEAPONS[wid]) {
          career.weapons[wid] = (career.weapons[wid] || 0) + cnt;
          matchWeapons[wid] = cnt;
          recordedAny = true;
        }
      }
      if (!recordedAny && kAdd > 0) {
        const primaryWep = (me.inv && me.inv.primary && me.inv.primary.id) || (me.weapon && me.weapon.id) || 'ak47';
        career.weapons[primaryWep] = (career.weapons[primaryWep] || 0) + kAdd;
        matchWeapons[primaryWep] = kAdd;
      }
      career.maps = career.maps || {};
      const ms = career.maps[mapId] || { played: 0, wins: 0 };
      ms.played += 1;
      if (won) ms.wins += 1;
      career.maps[mapId] = ms;
      career.updatedAt = new Date().toISOString();

      let guestDeltaPersisted = true;
      let guestDeltaPayload = null;
      const isAuth = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated();
      if (isAuth) {
        career._ownerUserId = SandstormAccount.getUserId();
      } else {
        delete career._ownerUserId;
        if (!this.net && typeof SandstormAccount !== 'undefined') {
          if (!this._careerMatchToken) {
            this._careerMatchToken = typeof SandstormAccount.createGuestMatchToken === 'function'
              ? SandstormAccount.createGuestMatchToken()
              : ('gmt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8));
          }
          const singleMatchDelta = {
            matches: 1,
            wins: won ? 1 : 0,
            kills: kAdd,
            deaths: dAdd,
            assists: aAdd,
            headshots: hAdd,
            damage: dmgAdd,
            mvps: mvpAdd,
            weapons: matchWeapons,
            maps: { [mapId]: { played: 1, wins: won ? 1 : 0 } },
            modeId: md.id,
            isTraining: false,
          };
          guestDeltaPayload = preExistingLegacySnapshot && typeof SandstormAccount._mergeGuestDeltaStats === 'function'
            ? SandstormAccount._mergeGuestDeltaStats(preExistingLegacySnapshot, singleMatchDelta)
            : singleMatchDelta;
          guestDeltaPersisted = Boolean(SandstormAccount.recordGuestDelta(guestDeltaPayload, {
            isTraining: false,
            mode: md.id,
            modeId: md.id,
            opts: this.opts,
            _deferOnFailure: true,
            matchToken: this._careerMatchToken,
            includesLegacyCareer: hadPreExistingUnmigratedLegacy,
          }));
        }
      }

      if (!guestDeltaPersisted && guestDeltaPayload) {
        // V7/V9/V10 #15: 以账户侧单一权威待恢复增量（_deferredGuestDelta）同步持久化 _unpersistedGuestDelta，
        // 并绑定稳定批次身份 batchId（与 includesLegacyCareer），确保跨键写入失败或中途崩溃后刷新绝不重复合并！
        const deferredAuthoritative = (
          typeof SandstormAccount !== 'undefined' &&
          SandstormAccount._deferredGuestDelta &&
          typeof SandstormAccount._hasGuestDeltaStats === 'function' &&
          SandstormAccount._hasGuestDeltaStats(SandstormAccount._deferredGuestDelta) &&
          typeof SandstormAccount._stripGuestDeltaMeta === 'function'
        ) ? SandstormAccount._stripGuestDeltaMeta(SandstormAccount._deferredGuestDelta) : null;
        if (deferredAuthoritative) {
          const pendingBatchId = typeof SandstormAccount.getDeferredPendingBatchId === 'function'
            ? SandstormAccount.getDeferredPendingBatchId()
            : '';
          if (pendingBatchId) deferredAuthoritative.batchId = pendingBatchId;
          if (SandstormAccount._deferredIncludesLegacyCareer || hadPreExistingUnmigratedLegacy) {
            deferredAuthoritative.includesLegacyCareer = true;
          }
          career._unpersistedGuestDelta = deferredAuthoritative;
        } else {
          const rawPrevUnp = (career._unpersistedGuestDelta && typeof career._unpersistedGuestDelta === 'object')
            ? career._unpersistedGuestDelta
            : null;
          const prevBatchId = (rawPrevUnp && typeof rawPrevUnp.batchId === 'string' && rawPrevUnp.batchId.trim())
            ? rawPrevUnp.batchId.trim()
            : (rawPrevUnp ? 'ub_legacy_unbatched' : '');
          const prevUnpAbsorbed = Boolean(
            prevBatchId &&
            typeof SandstormAccount !== 'undefined' &&
            typeof SandstormAccount._isPendingBatchAbsorbed === 'function' &&
            SandstormAccount._isPendingBatchAbsorbed(prevBatchId),
          );
          const prevUnp = (rawPrevUnp && !prevUnpAbsorbed) ? rawPrevUnp : null;
          const mergedFallback = (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount._mergeGuestDeltaStats === 'function')
            ? SandstormAccount._mergeGuestDeltaStats(prevUnp, guestDeltaPayload)
            : Object.assign({}, guestDeltaPayload);
          const fallbackBatchId = (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.createPendingBatchId === 'function')
            ? SandstormAccount.createPendingBatchId()
            : '';
          if (fallbackBatchId) mergedFallback.batchId = fallbackBatchId;
          if (hadPreExistingUnmigratedLegacy || (prevUnp && prevUnp.includesLegacyCareer)) {
            mergedFallback.includesLegacyCareer = true;
          }
          career._unpersistedGuestDelta = mergedFallback;
        }
        career._unpersistedGuestMatches = Number(career._unpersistedGuestDelta.matches || 0) || (Number(career._unpersistedGuestMatches || 0) + 1);
      } else {
        delete career._unpersistedGuestDelta;
        delete career._unpersistedGuestMatches;
      }

      let careerCachePersisted = false;
      try {
        localStorage.setItem(CAREER_KEY, JSON.stringify(career));
        careerCachePersisted = true;
      } catch (e) {
        careerCachePersisted = false;
      }

      if (typeof SandstormAccount !== 'undefined') {
        if (careerCachePersisted) {
          if (typeof SandstormAccount._clearUnpersistedCareerCache === 'function') {
            SandstormAccount._clearUnpersistedCareerCache();
          }
        } else if (typeof SandstormAccount._setUnpersistedCareerCache === 'function') {
          SandstormAccount._setUnpersistedCareerCache(career);
        }
      }

      if (!guestDeltaPersisted && guestDeltaPayload) {
        this._pendingGuestDeltaRetry = (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount._stripGuestDeltaMeta === 'function')
          ? SandstormAccount._stripGuestDeltaMeta(guestDeltaPayload)
          : Object.assign({}, guestDeltaPayload);
        this._guestDeltaPersisted = false;
      } else {
        this._pendingGuestDeltaRetry = null;
        this._guestDeltaPersisted = true;
      }
      if (careerCachePersisted) {
        this._pendingCareerCacheSnapshot = null;
      } else {
        try {
          this._pendingCareerCacheSnapshot = JSON.parse(JSON.stringify(career));
        } catch (e) {
          this._pendingCareerCacheSnapshot = Object.assign({}, career);
        }
      }
      // 仅当至少本地 career 缓存写入成功或游客增量写入成功时置 _careerSaved；全存储写满时依靠 _pendingGuestDeltaRetry/_pendingCareerCacheSnapshot 走幂等重试分支
      if (careerCachePersisted || guestDeltaPersisted) {
        this._careerSaved = true;
      }
    } catch (e) { /* Ignore localStorage errors */ }
  }

  buildArchivePayload(forcedWinner) {
    const md = this.mode;
    const modeMap = { comp: 'elimination', wingman: 'wingman', tdm: 'deathmatch', ffa: 'ffa', armsrace: 'armsrace', retake: 'retake', zombie: 'zombie', knife_arena: 'knife_arena' };
    if (!md || !modeMap[md.id]) return null;
    const scoreRed = Math.min(100, Math.max(0, Math.round((md.score && md.score.T) || 0)));
    const scoreBlue = Math.min(100, Math.max(0, Math.round((md.score && md.score.CT) || 0)));
    const winnerTeam = forcedWinner === 'T'
      ? 'red'
      : forcedWinner === 'CT'
        ? 'blue'
        : scoreRed === scoreBlue ? 'draw' : scoreRed > scoreBlue ? 'red' : 'blue';
    const mode = modeMap[md.id];
    const mapId = (this.map && this.map.id) || (this.opts && this.opts.map) || 'dust';
    const isNet = !!this.net;
    const players = (this.actors || []).slice(0, 18).map((a, idx) => {
      const kills = Math.min(200, Math.max(0, Math.round(a.kills || 0)));
      const deaths = Math.min(200, Math.max(0, Math.round(a.deaths || 0)));
      const assists = Math.min(200, Math.max(0, Math.round(a.assists || 0)));
      const headshots = Math.min(kills, Math.max(0, Math.round(a.headshots || 0)));
      const damage = Math.min(100000, Math.max(0, Math.round(a.damageDealt || 0)));
      const mvps = Math.min(100, Math.max(0, Math.round(a.mvp || 0)));
      const score = Math.min(2000, Math.max(0, Math.round(kills * 100 + assists * 35 + mvps * 120)));
      const nm = String(a.name || ('特勤' + (idx + 1))).replace(/[<>]/g, '').trim().slice(0, 16) || ('特勤' + (idx + 1));
      const netPid = isNet && !a.isBot
        ? (a.isPlayer ? (typeof Lobby !== 'undefined' && Lobby.conn ? Lobby.conn.id : 0) : (a.pid || 0))
        : 0;
      return {
        id: (isNet && !a.isBot && netPid > 0) ? ('pid_' + netPid) : ('p_' + (a.id || idx + 1)),
        ...(a.userId && !a.isBot ? { userId: String(a.userId) } : {}),
        name: nm,
        team: a.team === 'T' ? 'red' : 'blue',
        isBot: !!a.isBot,
        kills,
        deaths,
        assists,
        headshots,
        damage,
        score,
        mvps,
      };
    });
    if (!players.length) return null;

    const mvp = Game.resolveCanonicalMvp(players, { draw: winnerTeam === 'draw', winnerTeam });
    const humanCount = Math.min(10, Math.max(1, (this.actors || []).filter((a) => !a.isBot).length));
    const botCount = Math.min(10, Math.max(0, (this.actors || []).filter((a) => a.isBot).length));
    const durationMs = Math.min(3600000, Math.max(1000, Math.round((this.time || 1) * 1000)));
    const roomCode = (typeof Lobby !== 'undefined' && Lobby.roomCode && Lobby.roomCode.length === 6) ? Lobby.roomCode : 'SOLO01';
    const archiveToken = this.net && typeof Lobby !== 'undefined' && Lobby.conn && Lobby.conn.archiveToken ? Lobby.conn.archiveToken : '';

    return {
      roomCode,
      source: this.net ? 'online' : 'solo',
      ...(this.net && archiveToken ? { archiveToken } : {}),
      mode,
      mapId,
      winnerTeam,
      scoreRed,
      scoreBlue,
      mvpName: mvp ? mvp.name : '',
      mvpActorId: mvp ? mvp.id : null,
      mvpUserId: (mvp && mvp.userId) ? mvp.userId : null,
      mvpKills: mvp ? mvp.kills : 0,
      mvpDeaths: mvp ? mvp.deaths : 0,
      mvpHeadshots: mvp ? mvp.headshots : 0,
      durationMs,
      playerCount: humanCount,
      botCount,
      players,
    };
  }

  archiveMatch(forcedWinner) {
    if (this._archived || this.client || this.isTestFire) return;
    const md = this.mode;
    const modeMap = { comp: 'elimination', wingman: 'wingman', tdm: 'deathmatch', ffa: 'ffa', armsrace: 'armsrace', retake: 'retake', zombie: 'zombie', knife_arena: 'knife_arena' };
    if (!md || !modeMap[md.id]) return;
    this._archived = true;
    // R01: 赛后立即开放双方完整轨迹
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.setMatchOver === 'function') {
      window.RoundReplay.setMatchOver(true);
    }
    const isTrainingRetake = !!(typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(this));
    const summary = this.buildMatchSummary(forcedWinner);
    if (this.net && this.net.host && typeof this.net.broadcastMatchSummary === 'function') {
      this._syncUtilityStats();
      this.net.broadcastMatchSummary(this.getPublicMatchSummary(summary));
    }
    // 启动赛后 3D MVP 荣耀特写舞台
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.startMvpPodium) {
      KillcamMVP.startMvpPodium(this);
    }
    this._triggerHostMapVote();
    // T01: 回防训练编辑器对局严禁写入正式战绩、段位或云端归档
    if (isTrainingRetake) {
      return;
    }
    // 标准竞技模式同步触发悬赏完赛进度（zombie/knife_arena 已在各自 finish 触发）
    if (md.id !== 'zombie' && md.id !== 'knife_arena' && typeof Contracts !== 'undefined' && Contracts.onModeFinish && this.player) {
      const pWon = forcedWinner ? (this.player.team === forcedWinner) : ((md.score && md.score[this.player.team] > md.score[this.player.team === 'CT' ? 'T' : 'CT']) || false);
      Contracts.onModeFinish({ modeId: md.id, won: !!pWon, mapId: (this.map && this.map.id) || 'dust' });
    }

    const archivePayload = this.buildArchivePayload(forcedWinner);
    if (!archivePayload) return;

    this.recordCareerLocal(forcedWinner);

    const isAuth = typeof SandstormAccount !== 'undefined' && SandstormAccount.isAuthenticated();
    if (!isAuth) {
      this.guestArchiveHint = true;
      return;
    }
    this.guestArchiveHint = false;

    const { roomCode, mode, mapId } = archivePayload;
    (async () => {
      try {
        const csrf = await SandstormAccount.ensureCsrfToken();
        const res = await fetch('/api/arena/matches', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
          },
          body: JSON.stringify(archivePayload),
        });
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (json && json.profile && SandstormAccount.isAuthenticated()) {
            SandstormAccount._applyProfileToLocal(json.profile, SandstormAccount.getUserId(), false);
            SandstormAccount._notifyParentProfileUpdated(json.profile);
            SandstormAccount._emit();
          } else {
            void SandstormAccount.refreshProfile();
          }
        } else if (typeof SandstormLog !== 'undefined') {
          SandstormLog.warn('sandstorm', 'arena match archive failed', {
            path: '/api/arena/matches',
            method: 'POST',
            status: res.status,
            meta: { roomCode, mode, mapId, source: this.net ? 'online' : 'solo' },
          });
        }
      } catch (e) {
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.warn('sandstorm', 'arena match archive error', {
            path: '/api/arena/matches',
            method: 'POST',
            meta: { roomCode, mode, mapId, err: e && e.message },
          });
        }
      }
    })();
  }

  rematch(overrideMapId) {
    if (this.net) {
      if (typeof Lobby !== 'undefined' && Lobby.role === 'host') {
        if (typeof Lobby.hostRematch === 'function') {
          Lobby.hostRematch(overrideMapId);
          return true;
        }
        if (typeof Lobby.hostStart === 'function') {
          Lobby.inGame = false;
          Lobby.hostStart();
          return true;
        }
      }
      return false;
    }
    if (this.eng && this.eng.startGame) {
      this.eng.startGame();
      return true;
    }
    return false;
  }

  // ---------------- 军械工坊 1-Click 实弹试射模式 ----------------
  enterTestFire(weaponId, skinId, wear, charmId) {
    const P = this.player;
    if (!P) return false;
    const wid = (weaponId && WEAPONS[weaponId]) ? weaponId : 'ak47';
    const def = WEAPONS[wid];
    this.isTestFire = true;
    this.infiniteAmmo = true;
    const resolvedSkin = skinId || (typeof Skins !== 'undefined' && Skins.forWeapon ? Skins.forWeapon(wid) : 'default');
    const resolvedWear = typeof wear === 'number' ? clamp(wear, 0, 0.75) : (typeof Skins !== 'undefined' && Skins.wearForWeapon ? Skins.wearForWeapon(wid) : 0.08);
    const resolvedCharm = charmId || (typeof Skins !== 'undefined' && Skins.charmForWeapon ? Skins.charmForWeapon(wid) : 'none');
    this._testFireMeta = { weaponId: wid, skinId: resolvedSkin, wear: resolvedWear, charmId: resolvedCharm };

    // 严禁写入 Settings.data（防未解锁挂件/磨损被永久保存）：仅在 Actor 上挂载本次试射临时覆写
    P.stripForNewGame();
    P.overrideSkin = resolvedSkin;
    P.overrideWear = resolvedWear;
    P.overrideCharm = resolvedCharm;
    P._overrideSkinWeapon = wid;
    if (def.type === 'knife') {
      P.inv.knife = new WeaponInst(wid);
      P.weapon = null;
      P.switchTo('knife', true);
    } else if (def.type === 'zeus') {
      P.inv.zeus = new WeaponInst('zeus');
      P.weapon = null;
      P.switchTo('zeus', true);
    } else if (def.type === 'grenade') {
      P.inv.nades[wid] = 4;
      P.weapon = null;
      P.switchTo('nade:' + wid, true);
    } else if (def.slot === 2) {
      P.inv.secondary = new WeaponInst(wid);
      P.weapon = null;
      P.switchTo('secondary', true);
    } else {
      P.inv.primary = new WeaponInst(wid);
      P.inv.secondary = new WeaponInst('deagle');
      P.weapon = null;
      P.switchTo('primary', true);
    }
    P.armor = 100; P.helmet = true;
    const anchor = (this.map && this.map.rangeAnchor) || { pos: [0, 0, 24], yaw: 0 };
    P.spawnAt(new THREE.Vector3(...anchor.pos), anchor.yaw || 0);

    // 若当前非靶场，补齐 3 个靶标假人方便实时检验伤害/穿透/开镜弹道
    if (this.mode && this.mode.id !== 'range') {
      const enemyTeam = P.team === 'CT' ? 'T' : 'CT';
      const rawSpots = (this.map && this.map.rangeSpots) || [[2.2, 0, 12], [0, 0, 6], [-2.2, 0, 16]];
      for (let i = 0; i < Math.min(3, rawSpots.length); i++) {
        const b = this.createActor(enemyTeam, true, '试射靶标 ' + (i + 1));
        if (b.brain) { b.brain.passive = true; b.brain.staticDummy = i !== 2; }
        b.home = new THREE.Vector3(...rawSpots[i]);
        b.armor = i === 1 ? 100 : 0; b.helmet = i === 1;
        b.spawnAt(b.home, Math.PI);
      }
    }
    if (this.vm && P.weapon) {
      this.vm.setWeapon(P.weapon.id, resolvedSkin, resolvedWear, resolvedCharm);
      // 实弹试射首帧直接进入持枪待射姿，避免未获取指针锁前 drawT=0 导致枪身卡在画面底边
      this.vm.drawT = 1;
      this.vm.knifeDrawT = 1;
      this.vm.m9DrawT = 1;
      this.vm.katanaDrawT = 1;
      this.vm.tomahawkDrawT = 1;
      if (P.events && P.events.length) {
        P.events = P.events.filter((ev) => !ev || ev.t !== 'draw');
      }
    }
    if (P.model && P.weapon) {
      P.model.setWeapon(P.weapon.id, resolvedSkin, resolvedWear);
    }
    if (typeof Input !== 'undefined' && Input.lock && this.eng && !this.eng.forceRun) {
      Input.focusCanvas();
      Input.lock();
    }
    return true;
  }

  exitTestFire() {
    const meta = this._testFireMeta || {};
    this.isTestFire = false;
    if (this.player) {
      this.player.overrideSkin = null;
      this.player.overrideWear = null;
      this.player.overrideCharm = null;
      this.player._overrideSkinWeapon = null;
    }
    if (this.vm && this.vm.cur && this.vm.curId && typeof this.vm.cur.attachCharm === 'function') {
      const ownedCharm = typeof Skins !== 'undefined' && Skins.charmForWeapon
        ? Skins.charmForWeapon(this.vm.curId)
        : 'none';
      this.vm.cur.attachCharm(ownedCharm);
      this.vm.curCharm = ownedCharm;
    }
    if (this.eng && typeof this.eng.exitArmoryTestFire === 'function') {
      this.eng.exitArmoryTestFire();
      return true;
    }
    if (typeof Input !== 'undefined' && Input.unlock) Input.unlock();
    if (this.eng && typeof this.eng.quitToMenu === 'function') {
      this.eng.quitToMenu(true);
      if (typeof LobbyUI !== 'undefined' && typeof LobbyUI.openTab === 'function') {
        LobbyUI.openTab('armory', meta.weaponId);
      } else if (typeof this.eng.openArmory === 'function') {
        this.eng.openArmory(false);
      }
    }
    return true;
  }

  testFireState() {
    const m = this._testFireMeta || {};
    return {
      active: !!this.isTestFire,
      weaponId: m.weaponId || '',
      skinId: m.skinId || 'default',
      wear: typeof m.wear === 'number' ? m.wear : 0.08,
      charmId: m.charmId || 'none',
    };
  }

  static startTestFire(eng, weaponId, skinId, wear, charmId) {
    if (!eng) return false;
    if (typeof eng.startGame === 'function') {
      return eng.startGame({
        opts: {
          mode: 'range',
          map: (eng.map && eng.map.id) || (eng.opts && eng.opts.map) || 'dust',
          team: (eng.opts && eng.opts.team) || 'CT',
          name: (typeof Lobby !== 'undefined' && Lobby.myName) ? Lobby.myName() : '试射员',
          testFire: { weaponId, skinId, wear, charmId },
        },
        ctx: null,
      });
    }
    return false;
  }

  dispose() {
    this.setSpecHidden(null);
    if (this.player) {
      this.player.overrideSkin = null;
      this.player.overrideWear = null;
      this.player.overrideCharm = null;
      this.player._overrideSkinWeapon = null;
    }
    if (this.vm && this.vm.cur && this.vm.curId && typeof this.vm.cur.attachCharm === 'function') {
      const ownedCharm = typeof Skins !== 'undefined' && Skins.charmForWeapon
        ? Skins.charmForWeapon(this.vm.curId)
        : 'none';
      this.vm.cur.attachCharm(ownedCharm);
      this.vm.curCharm = ownedCharm;
    }
    if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.clearActiveLoadout === 'function') {
      CosmeticsV9.clearActiveLoadout();
    } else if (typeof Skins !== 'undefined' && typeof Skins.clearLoadoutOverride === 'function') {
      Skins.clearLoadoutOverride();
    }
    if (typeof KillcamMVP !== 'undefined' && KillcamMVP.reset) KillcamMVP.reset(this);
    if (this.world) {
      this.world.onBreakableShatter = null;
      this.world.onCrumbleBreak = null;
    }
    if (this._clientSupply) {
      if (this._clientSupply.mesh) { this.scene.remove(this._clientSupply.mesh); disposeObj(this._clientSupply.mesh); }
      this._clientSupply = null;
    }
    for (const r of this.ragdolls) r.dispose();
    this.ragdolls.length = 0;
    for (const a of this.actors) {
      if (a.model) {
        if (a.model.ragdoll) a.model.ragdoll.dispose();
        this.scene.remove(a.model.root);
        disposeObj(a.model.root);
      }
    }
    for (const d of this.drops) { this.scene.remove(d.mesh); disposeObj(d.mesh); }
    this.drops.length = 0;
    this.contextTarget = null;
    if (this._removedDrops) this._removedDrops.clear();
    for (const g of this.grenades) { if (g.mesh) { this.scene.remove(g.mesh); disposeObj(g.mesh); } }
    this.grenades.length = 0;
    for (const dc of this.decoys) { if (dc.mesh) { this.scene.remove(dc.mesh); disposeObj(dc.mesh); } }
    this.decoys.length = 0;
    this.decoyBlips.length = 0;
    this.fires.length = 0;
    this.pings.length = 0;
    this._clearV9Visuals(true);
    if (this._botRadioTracker && typeof this._botRadioTracker.reset === 'function') this._botRadioTracker.reset();
    if (typeof Sound !== 'undefined' && typeof Sound.clearTinnitus === 'function') Sound.clearTinnitus();
    if (this.mode.dispose) this.mode.dispose();
    if (this.net) this.net.detach();
    Effects.clearAll();
    if (typeof HUD !== 'undefined') {
      HUD.closeBuy();
      if (HUD.setPrompt) HUD.setPrompt('');
    }
    if (typeof $ === 'function') {
      const mEl = $('money');
      if (mEl) mEl.classList.remove('hidden');
    }
  }
}

// ======================================================================
//  模式：团队死斗
// ======================================================================
class ModeTDM {
  constructor(g) {
    this.g = g; this.id = 'tdm'; this.title = '团队死斗';
    this.infiniteMoney = true; this.showMoney = true;
    const teamSize = clamp((g && g.opts && g.opts.size) || 5, 1, 5);
    this.score = { CT: 0, T: 0 }; this.limit = clamp(30 + teamSize * 10, 50, 80); this.total = 600; this.t = 0; this.phase = 'live'; this.spectateAllowed = false;
  }
  setup() {
    const g = this.g;
    for (const team of ['CT', 'T']) {
      const n = g.getTeamSize(team, g.opts.size);
      const cnt = Math.max(0, n - g.humans(team));
      for (let i = 0; i < cnt; i++) g.createActor(team, true, g.botName(team, i));
    }
    for (const a of g.actors) {
      this.loadout(a);
      this.spawn(a);
      if (a.isPlayer && typeof g.applyCosmeticLoadoutForActor === 'function') g.applyCosmeticLoadoutForActor(a);
    }
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.beginRound === 'function') {
      window.RoundReplay.beginRound({ matchGen: g.matchGen || 1, round: 1, half: 1, mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust', startTime: g.time || 0, actors: g.actors });
    }
    if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.beginRound === 'function') {
      window.AchievementsV9.beginRound({ matchId: g.matchId || ('m_' + (g.matchGen || 1)), round: 1, half: 1, modeId: this.id, isTraining: false, liveStartT: g.time || 0, actors: g.actors });
    }
    g.center(['团队死斗', '', 3, `先达到 ${this.limit} 击杀的队伍获胜 · 按 B 免费换枪`]);
    g.sound2d(['round_start', 0.5]);
  }
  loadout(a) {
    const g = this.g;
    a.stripForNewGame();
    a.inv.secondary = new WeaponInst(a.team === 'T' ? 'glock' : 'usp');
    if (a.isBot) {
      const r = Math.random();
      const primPool = a.team === 'T'
        ? ['ak47', 'galil', WEAPONS.sg553 ? 'sg553' : 'ak47', 'p90', WEAPONS.vector ? 'vector' : 'mp9', 'nova', WEAPONS.xm1014 ? 'xm1014' : 'nova', WEAPONS.aa12 ? 'aa12' : 'nova', WEAPONS.negev ? 'negev' : 'ak47', 'ssg08', 'awp', WEAPONS.barrett ? 'barrett' : 'awp', 'mp9']
        : ['m4a4', 'm4a1s', WEAPONS.aug ? 'aug' : 'm4a4', WEAPONS.famas ? 'famas' : 'm4a4', 'p90', WEAPONS.vector ? 'vector' : 'mp9', 'nova', WEAPONS.xm1014 ? 'xm1014' : 'nova', WEAPONS.aa12 ? 'aa12' : 'nova', WEAPONS.m249 ? 'm249' : 'm4a4', 'ssg08', 'awp', WEAPONS.scar20 ? 'scar20' : 'awp', 'mp9'];
      a.inv.primary = new WeaponInst(r < 0.12 ? 'awp' : r < 0.24 ? 'ssg08' : pick(primPool));
      a.inv.nades.he = Math.random() < 0.4 ? 1 : 0;
      if (WEAPONS.molotov) a.inv.nades.molotov = Math.random() < 0.22 ? 1 : 0;
    } else a.inv.primary = new WeaponInst(a.team === 'T' ? 'ak47' : 'm4a4');
    g.applyMutatorLoadout(a, { freeGear: true });
    a.armor = 100; a.helmet = true;
  }
  spawn(a) {
    const g = this.g;
    const pts = g.map.spawns[a.team];
    let best = pts[0], bs = -1;
    for (let k = 0; k < 8; k++) {
      const p = pick(pts);
      let near = 1e9;
      for (const o of g.actors) if (o.alive && o !== a) near = Math.min(near, o.pos.distanceTo(p));
      if (near > bs) { bs = near; best = p; }
    }
    if (g.mut.scout || g.mut.pistol || g.mut.sniper) {
      g.applyMutatorLoadout(a, { freeGear: true });
    } else {
      if (!a.inv.primary && a.lastPrimary) a.inv.primary = new WeaponInst(a.lastPrimary);
      if (!a.inv.secondary) a.inv.secondary = new WeaponInst(a.team === 'T' ? 'glock' : 'usp');
    }
    for (const s of ['primary', 'secondary']) if (a.inv[s]) { const w = a.inv[s]; w.mag = w.def.mag; w.reserve = w.def.reserve; }
    a.armor = 100; a.helmet = true;
    a.spawnAt(best, a.team === 'T' ? 0 : Math.PI);
    a.spawnTime = g.time;
    if (typeof FunModes !== 'undefined' && FunModes.onActorSpawn) FunModes.onActorSpawn(g, a);
    if (a.brain) { a.brain.reset(); a.brain.task = { type: 'roam', pos: g.randomGoal(a) }; }
    if (a.isPlayer) { HUD.hideDeath(); g.flashAmt = 0; }
  }
  canBuy(a) { return a.alive && this.g.time - (a.spawnTime || 0) < 20; }
  buyTimeLeft(a = this.g.player) { return Math.max(0, 20 - (this.g.time - ((a && a.spawnTime) || 0))); }
  timeLeft() { return this.total - this.t; }
  tick(dt) {
    const g = this.g;
    if (this.phase !== 'live') return;
    this.t += dt;
    for (const a of g.actors) {
      if (!a.alive && a.respawnAt && g.time >= a.respawnAt) { a.respawnAt = 0; this.spawn(a); }
      if (a.alive && a.brain && a.brain.task && a.brain.task.type === 'roam') {
        const t = a.brain.task;
        t.timer = (t.timer || 0) + dt;
        if (a.pos.distanceTo(t.pos) < 3 || t.timer > 25) { t.pos = g.randomGoal(a); t.timer = 0; }
      }
    }
    if (this.score.CT >= this.limit || this.score.T >= this.limit || this.t >= this.total) this.finish();
  }
  onKill(v, k) {
    if (k && k !== v && k.team !== v.team) this.score[k.team]++;
    v.respawnAt = this.g.time + (v.isBot ? 4.0 : 3.0);
    if (v.isPlayer) this.g.showDeathHeader('3 秒后复活');
  }
  finish() {
    const g = this.g;
    if (this.phase === 'over') return;
    this.phase = 'over'; g.over = true; g.frozen = true; g.noFire = true;
    const w = this.score.CT === this.score.T ? null : this.score.CT > this.score.T ? 'CT' : 'T';
    g.center([w ? (w === 'CT' ? '反恐精英获胜！' : '恐怖分子获胜！') : '平局', w ? (w === 'CT' ? 'win-ct' : 'win-t') : '', 9, `${this.score.CT} : ${this.score.T}`]);
    g.sound2d((a) => [w === a.team ? 'round_win' : 'round_lose', 0.6]);
    g.archiveMatch();
  }
}

// ======================================================================
//  模式：自由混战热身 FFA（全员皆敌 · 击杀瞬满弹匣 + 回血 · 30 杀制胜）
// ======================================================================
class ModeFFA extends ModeTDM {
  constructor(g) {
    super(g);
    this.id = 'ffa';
    this.title = '自由混战';
    this.limit = 40;
    this.total = 600;
    this.infiniteMoney = true;
    this.showMoney = true;
    this.spectateAllowed = false;
  }
  setup() {
    const g = this.g;
    const wantTotal = clamp((g.opts.size || 5) * 2, 4, 10);
    const curHumans = g.actors.filter((a) => !a.isBot).length;
    const needBots = Math.max(0, wantTotal - curHumans);
    for (let i = 0; i < needBots; i++) {
      const tm = (i % 2 === 0) ? 'T' : 'CT';
      g.createActor(tm, true, g.botName(tm, i));
    }
    for (const a of g.actors) { this.loadout(a); this.spawn(a); }
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.beginRound === 'function') {
      window.RoundReplay.beginRound({ matchGen: g.matchGen || 1, round: 1, half: 1, mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust', startTime: g.time || 0, actors: g.actors });
    }
    if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.beginRound === 'function') {
      window.AchievementsV9.beginRound({ matchId: g.matchId || ('m_' + (g.matchGen || 1)), round: 1, half: 1, modeId: this.id, isTraining: false, liveStartT: g.time || 0, actors: g.actors });
    }
    g.center(['自由混战热身', '', 3.2, `全员皆敌 · 击杀回血补弹 · 先达 ${this.limit} 击杀获胜 · 按 B 免费换枪`]);
    g.sound2d(['round_start', 0.5]);
  }
  _spawnCandidates() {
    if (this._ffaSpots && this._ffaSpots.length) return this._ffaSpots;
    const g = this.g, map = g.map;
    const raw = [];
    if (map.spawns) {
      for (const p of map.spawns.CT || []) raw.push(p.clone());
      for (const p of map.spawns.T || []) raw.push(p.clone());
    }
    if (map.points) {
      for (const p of Object.values(map.points)) {
        if (!p) continue;
        const c = p.clone();
        const h = g.nav && g.nav.heightAt ? g.nav.heightAt(c.x, c.z) : c.y;
        if (Number.isFinite(h)) c.y = h;
        if (!g.world.overlapHull(c.x, c.y + 0.02, c.z, PHYS.hullHalf + 0.08, PHYS.standH)) raw.push(c);
      }
    }
    this._ffaSpots = raw.length ? raw : [new THREE.Vector3(0, 0, 0)];
    return this._ffaSpots;
  }
  spawn(a) {
    const g = this.g;
    const pool = this._spawnCandidates();
    const others = g.actors.filter((o) => o.alive && o !== a && !o.disconnected);
    // 动态安全出生点：最大化与所有存活敌人的最小距离并优先规避敌人直视 LOS
    let best = pool[0], bestScore = -1e9;
    const tries = Math.min(pool.length, 24);
    for (let k = 0; k < tries; k++) {
      const p = tries === pool.length ? pool[k] : pick(pool);
      let minD = 1e9, exposed = false;
      const pEyeY = p.y + PHYS.standEye;
      for (const o of others) {
        const d = o.pos.distanceTo(p);
        if (d < minD) minD = d;
        if (!exposed && d < 42) {
          const oEye = o.eyePos(_g1);
          if (g.world.clear(oEye.x, oEye.y, oEye.z, p.x, pEyeY, p.z)) exposed = true;
        }
      }
      if (!others.length) minD = 30;
      const score = (exposed ? 0 : 1000) + Math.min(minD, 60) + Math.random() * 1.5;
      if (score > bestScore) { bestScore = score; best = p; }
    }
    if (g.mut.scout || g.mut.pistol || g.mut.sniper) {
      g.applyMutatorLoadout(a, { freeGear: true });
    } else {
      if (!a.inv.primary && a.lastPrimary) a.inv.primary = new WeaponInst(a.lastPrimary);
      if (!a.inv.secondary) a.inv.secondary = new WeaponInst(a.team === 'T' ? 'glock' : 'usp');
    }
    for (const s of ['primary', 'secondary']) if (a.inv[s]) { const w = a.inv[s]; w.mag = w.def.mag; w.reserve = w.def.reserve; }
    a.armor = 100; a.helmet = true;
    const yaw = yawOf(-best.x, -best.z);
    a.spawnAt(best, yaw);
    a.spawnTime = g.time;
    if (typeof FunModes !== 'undefined' && FunModes.onActorSpawn) FunModes.onActorSpawn(g, a);
    if (a.brain) { a.brain.reset(); a.brain.task = { type: 'roam', pos: g.randomGoal(a) }; }
    if (a.isPlayer) { HUD.hideDeath(); g.flashAmt = 0; }
  }
  tick(dt) {
    const g = this.g;
    if (this.phase !== 'live') return;
    this.t += dt;
    let leader = null;
    for (const a of g.actors) {
      if (!a.alive && a.respawnAt && g.time >= a.respawnAt) { a.respawnAt = 0; this.spawn(a); }
      if (a.alive && a.brain && a.brain.task && a.brain.task.type === 'roam') {
        const t = a.brain.task;
        t.timer = (t.timer || 0) + dt;
        if (a.pos.distanceTo(t.pos) < 3 || t.timer > 22) { t.pos = g.randomGoal(a); t.timer = 0; }
      }
      if (!leader || a.kills > leader.kills) leader = a;
    }
    if ((leader && leader.kills >= this.limit) || this.t >= this.total) this.finish(leader);
  }
  onKill(v, k, hs) {
    const g = this.g;
    v.respawnAt = g.time + (v.isBot ? 3.2 : 2.0);
    if (v.isPlayer) g.showDeathHeader('2 秒后复活');
    if (k && k !== v && k.alive) {
      // 击杀即时满弹匣 + 回血（普通 +25 / 爆头 +50，上限 100）
      if (k.weapon && k.weapon.def && k.weapon.def.mag) {
        k.weapon.mag = k.weapon.def.mag;
        k.reloading = false;
      }
      k.hp = Math.min(100, k.hp + (hs ? 50 : 25));
      this.score[k.team] = Math.max(this.score[k.team], k.kills);
      if (k.kills >= this.limit) this.finish(k);
    }
  }
  finish(winnerActor) {
    const g = this.g;
    if (this.phase === 'over') return;
    this.phase = 'over'; g.over = true; g.frozen = true; g.noFire = true;
    let win = winnerActor;
    if (!win) {
      for (const a of g.actors) {
        if (!win || a.kills > win.kills || (a.kills === win.kills && (a.damageDealt || 0) > (win.damageDealt || 0))) win = a;
      }
    }
    const title = win ? `${win.name} 称霸自由混战！` : '自由混战结束';
    const sub = win ? `${win.kills} 击杀 · ${win.headshots || 0} 爆头 · ${Math.round(win.damageDealt || 0)} 伤害` : '';
    g.center([title, win && win.isPlayer ? 'win-ct' : 'win-t', 9, sub]);
    g.sound2d((a) => [win && a === win ? 'round_win' : 'round_lose', 0.6]);
    g.archiveMatch(win ? win.team : null);
  }
}

// ======================================================================
//  模式：靶场 3.0（5 雷自动补给 + 3D 抛物线预览 + 复投 + 20s 跟枪训练）
// ======================================================================
class ModeRange {
  constructor(g) {
    this.g = g; this.id = 'range'; this.title = '靶场训练';
    this.infiniteMoney = true; this.showMoney = true;
    this.score = { CT: 0, T: 0 }; this.phase = 'live'; this.spectateAllowed = false; g.infiniteAmmo = true;
    this.sprayHits = []; this.sprayAcc = 100; this.sprayLastShotT = -9; this._sprayWid = '';
    this.staticDummies = false; this.showImpacts = true;
    this.showTraj = false;
    this.lastNade = null;
    this._trajPts = [];
    for (let i = 0; i < 96; i++) this._trajPts.push(new THREE.Vector3());
    this.challenge = {
      active: false, dur: 30, timeLeft: 30, kills: 0, shots: 0, hits: 0, headshots: 0,
      targetSpawnT: 0, reactSum: 0, reactCount: 0, lastResult: null, lastSpotIdx: -1, activeTarget: null, _lastSec: 30,
    };
    this.tracking = {
      active: false, dur: 20, timeLeft: 20, totalT: 0, onTargetT: 0, acc: 0, hits: 0,
      target: null, lastResult: null, _jukeT: 0, _dir: 1, _lastSec: 20, _home: new THREE.Vector3(),
    };
  }
  _replenishNades(P) {
    if (!P || !P.inv || !P.inv.nades) return;
    P.inv.nades.he = 1;
    P.inv.nades.flash = 2;
    P.inv.nades.smoke = 1;
    P.inv.nades.molotov = WEAPONS.molotov ? 1 : 0;
    P.inv.nades.decoy = WEAPONS.decoy ? 1 : 0;
  }
  setup() {
    const g = this.g, P = g.player;
    const enemy = P.team === 'CT' ? 'T' : 'CT';
    const anchor = (g.map && g.map.rangeAnchor) || { pos: [0, 0, 24], yaw: 0 };
    const rawSpots = (g.map && g.map.rangeSpots) || [[2.5, 0, 4], [-2.5, 0, -4], [1.5, 0, -12], [-1.5, 0, -17], [3, 0, -28], [-3.2, 0, 9.5]];
    this.anchorPos = new THREE.Vector3(...anchor.pos);
    this.anchorYaw = anchor.yaw || 0;
    this.spots = rawSpots.map((p) => new THREE.Vector3(...p));
    this.spots.forEach((p, i) => {
      const b = g.createActor(enemy, true, '靶子 ' + (i + 1));
      b.brain.passive = true; b.brain.staticDummy = this.staticDummies;
      b.home = p.clone(); b.baseHome = p.clone();
    });
    P.stripForNewGame();
    P.inv.secondary = new WeaponInst('deagle');
    P.inv.primary = new WeaponInst(P.team === 'T' ? 'ak47' : 'm4a4');
    this._replenishNades(P);
    P.armor = 100; P.helmet = true;
    P.spawnAt(this.anchorPos.clone(), this.anchorYaw); P.spawnTime = 0;
    for (const a of g.actors) if (a !== P) this.spawnDummy(a);
    HUD.center('靶场训练 3.0 · ' + ((g.map && g.map.name) || ''), '', 4.2, '无限弹药与 5 种投掷物 · T 30s挑战 · M 跟枪训练 · H 抛物线 · N 复投 · L 清屏');
  }
  spawnDummy(a) {
    a.inv.primary = null; a.inv.secondary = new WeaponInst('glock');
    a.armor = (this.challenge.active || this.tracking.active) ? 0 : (Math.random() < 0.5 ? 100 : 0);
    a.helmet = a.armor > 0 && Math.random() < 0.5;
    a.spawnAt(a.home, Math.PI);
    a.brain.task = { type: 'dummy', pos: a.home };
    a.brain.staticDummy = this.staticDummies;
  }
  recordShot(dxDeg, dyDeg, hit, hs, shotT, recoilIdx, def) {
    const wid = def ? def.id : '';
    const gap = shotT - (this.sprayLastShotT != null ? this.sprayLastShotT : -9);
    // 修复沙鹰/AWP 单发点射每次都清空弹道图的问题：仅切枪、停顿 >1.8s 或全自动新一轮连射时重置
    const newAutoBurst = !!(def && def.auto && recoilIdx <= 1.15 && gap > 0.35);
    if (this.sprayLastShotT !== shotT && (wid !== this._sprayWid || gap > 1.8 || newAutoBurst)) {
      this.sprayHits.length = 0;
    }
    this._sprayWid = wid;
    this.sprayLastShotT = shotT;
    this.sprayHits.push({ dx: dxDeg, dy: dyDeg, x: dxDeg, y: dyDeg, hit: !!hit, hs: !!hs });
    if (this.sprayHits.length > 30) this.sprayHits.shift();
    let sumD = 0;
    for (const s of this.sprayHits) sumD += Math.hypot(s.dx, s.dy);
    const avgD = this.sprayHits.length ? sumD / this.sprayHits.length : 0;
    this.sprayAcc = Math.round(clamp(100 - avgD * 14, 0, 100));
    if (this.challenge.active) {
      this.challenge.shots++;
      if (hit) this.challenge.hits++;
    }
    if (this.tracking.active && hit) {
      this.tracking.hits++;
    }
  }
  // H：切换 3D 投掷物抛物线预览（复用精确反弹物理，最多 96 步）
  toggleTraj() {
    this.showTraj = !this.showTraj;
    if (!this.showTraj && typeof Effects !== 'undefined' && Effects.clearTraj) Effects.clearTraj();
    Sound.play('ui_click', { vol: 0.45 });
  }
  renderTraj() {
    if (typeof Effects === 'undefined' || !Effects.drawTraj) return;
    const g = this.g, P = g.player;
    if (!this.showTraj || !P || !P.alive || !P.weapon || !P.weapon.def || P.weapon.def.type !== 'grenade') {
      Effects.clearTraj();
      return;
    }
    const id = P.weapon.id;
    const str = P.nadeHold === 1 ? 1 : P.nadeHold === 3 ? 0.62 : P.nadeHold === 2 ? 0.34 : 1.0;
    const { src, vel } = P.computeThrow(str);
    const W = g.world;
    const gMul = (g.opts && g.opts.lowGrav) ? 0.48 : 1;
    const stepDt = 0.035;
    const maxTime = (id === 'he' || id === 'flash') ? 1.6 : id === 'molotov' ? 2.2 : 3.2;
    const pos = src.clone();
    const v = vel.clone();
    const pts = this._trajPts;
    const used = [];
    pts[0].copy(pos);
    used.push(pts[0]);
    let t = 0, impact = null, rest = false;
    for (let s = 1; s < 96 && t < maxTime; s++) {
      t += stepDt;
      if (!rest) {
        v.y -= 0.4 * PHYS.gravity * gMul * stepDt;
        let rem = stepDt;
        for (let k = 0; k < 3 && rem > 0; k++) {
          const sp = v.length(); if (sp < 1e-4) break;
          const dist = sp * rem;
          const h = W.raycast(pos.x, pos.y, pos.z, v.x / sp, v.y / sp, v.z / sp, dist + 0.05, g._rh);
          if (!h || h.t > dist) { pos.addScaledVector(v, rem); break; }
          const tt = Math.max(0, h.t - 0.04);
          pos.addScaledVector(v, tt / sp);
          rem -= tt / sp;
          const nx = h.nx, ny = h.ny, nz = h.nz;
          if (id === 'molotov' && ny > 0.55) {
            rest = true; impact = pos.clone(); break;
          }
          const vn = v.x * nx + v.y * ny + v.z * nz;
          v.x -= 1.45 * vn * nx; v.y -= 1.45 * vn * ny; v.z -= 1.45 * vn * nz;
          v.multiplyScalar(0.72);
          if (ny > 0.7 && v.length() < 0.6) { rest = true; impact = pos.clone(); break; }
        }
      }
      pts[s].copy(pos);
      used.push(pts[s]);
      if (rest) break;
    }
    Effects.drawTraj(used, impact || used[used.length - 1]);
  }
  // N：原位复投上一颗手雷（便于跑去落点侧观察烟/闪/火效果）
  rethrowLastNade() {
    const ln = this.lastNade;
    if (!ln) {
      Sound.play('ui_deny', { vol: 0.45 });
      HUD.center('尚无上次投掷记录', '', 1.6, '请先投掷任意一颗投掷物，再按 N 原位复投');
      return;
    }
    this.g.spawnGrenade(ln.id, ln.pos.clone(), ln.vel.clone(), this.g.player);
    Sound.play('throw', { vol: 0.45 });
    const wname = WEAPONS[ln.id] ? WEAPONS[ln.id].name : ln.id;
    HUD.center(`原位复投 · ${wname}`, 'win-ct', 1.4, '可前往落点观察遮蔽 / 致盲效果');
  }
  // M：20s 移动跟枪训练（Strafe Tracking Drill）
  toggleTracking() {
    if (this.tracking.active) { this.finishTracking(true); return; }
    const g = this.g, tr = this.tracking;
    if (this.challenge.active) { this.challenge.active = false; this.challenge.activeTarget = null; }
    const dummies = g.actors.filter((a) => !a.isPlayer);
    if (!dummies.length) return;
    for (const d of dummies) {
      d.alive = false; d.respawnAt = 0;
      if (d.model && !d.model.ragdoll) d.model.root.visible = false;
    }
    const target = dummies[0];
    const spot = this.spots[0] ? this.spots[0].clone() : this.anchorPos.clone().add(new THREE.Vector3(0, 0, -14));
    tr._home.copy(spot);
    target.home = spot.clone();
    tr.active = true; tr.timeLeft = tr.dur; tr.totalT = 0; tr.onTargetT = 0; tr.acc = 0; tr.hits = 0;
    tr._jukeT = 0.6; tr._dir = 1; tr._lastSec = Math.ceil(tr.dur);
    this.spawnDummy(target);
    target.hp = 99999; target.armor = 0; target.helmet = false;
    target.brain.staticDummy = true;
    tr.target = target;
    Sound.play('challenge_tick', { vol: 0.55 });
    HUD.center('20s 跟枪训练开始！', 'win-ct', 1.8, '紧跟移动靶心保持准星锁定 · 再次按 M 结束');
  }
  finishTracking(cancelled) {
    const g = this.g, tr = this.tracking;
    tr.active = false; tr.timeLeft = 0; tr.target = null;
    tr.acc = tr.totalT > 0 ? Math.round((tr.onTargetT / tr.totalT) * 100) : 0;
    if (!cancelled) {
      tr.lastResult = { acc: tr.acc, hits: tr.hits };
      Sound.play('challenge_done', { vol: 0.65 });
      HUD.center('20s 跟枪训练完成', 'win-ct', 3.6, `准星锁定率 ${tr.acc}% · 命中 ${tr.hits} 次`);
    } else {
      Sound.play('ui_click', { vol: 0.45 });
    }
    for (const a of g.actors) {
      if (!a.isPlayer) {
        if (a.baseHome) a.home = a.baseHome.clone();
        this.spawnDummy(a);
      }
    }
  }
  startChallenge() {
    const ch = this.challenge;
    if (this.tracking.active) this.finishTracking(true);
    ch.active = true; ch.timeLeft = ch.dur; ch.kills = 0; ch.shots = 0; ch.hits = 0; ch.headshots = 0;
    ch.reactSum = 0; ch.reactCount = 0; ch.lastSpotIdx = -1; ch._lastSec = Math.ceil(ch.dur);
    this.sprayHits.length = 0; this.sprayAcc = 100;
    this.spawnChallengeTarget();
    Sound.play('challenge_tick', { vol: 0.55 });
    HUD.center('30s 极速反应挑战开始！', 'win-ct', 1.8, '击杀目标立即刷新下一个 · 再次按 T 重开');
  }
  spawnChallengeTarget() {
    const g = this.g, ch = this.challenge;
    const dummies = g.actors.filter((a) => !a.isPlayer);
    if (!dummies.length || !this.spots.length) return;
    for (const d of dummies) {
      d.alive = false; d.respawnAt = 0;
      if (d.model && !d.model.ragdoll) d.model.root.visible = false;
    }
    let si = Math.floor(Math.random() * this.spots.length);
    if (this.spots.length > 1 && si === ch.lastSpotIdx) si = (si + 1 + Math.floor(Math.random() * (this.spots.length - 1))) % this.spots.length;
    ch.lastSpotIdx = si;
    const base = this.spots[si];
    let p = base.clone();
    for (let k = 0; k < 5; k++) {
      const cand = new THREE.Vector3(base.x + rand(-1.4, 1.4), base.y, base.z + rand(-1.2, 1.2));
      const h = g.nav.heightAt(cand.x, cand.z);
      if (!isNaN(h) && Math.abs(h - base.y) < 0.6 && !g.world.overlapHull(cand.x, h, cand.z, PHYS.hullHalf, PHYS.standH)) {
        cand.y = h; p = cand; break;
      }
    }
    const target = dummies[ch.kills % dummies.length];
    target.home = p;
    this.spawnDummy(target);
    ch.activeTarget = target;
    ch.targetSpawnT = g.time;
  }
  finishChallenge() {
    const g = this.g, ch = this.challenge;
    ch.active = false; ch.timeLeft = 0; ch.activeTarget = null;
    const hsRate = ch.kills > 0 ? Math.round((ch.headshots / ch.kills) * 100) : 0;
    const avgMs = ch.reactCount > 0 ? Math.round((ch.reactSum / ch.reactCount) * 1000) : 0;
    const acc = ch.shots > 0 ? Math.round((ch.hits / ch.shots) * 100) : 0;
    ch.lastResult = { kills: ch.kills, hsRate, avgMs, acc };
    const pb = Settings.data.rangeBest || { kills: 0, hsRate: 0, avgMs: 0 };
    const isNewBest = ch.kills > (pb.kills || 0) || (ch.kills === (pb.kills || 0) && ch.kills > 0 && avgMs > 0 && (!pb.avgMs || avgMs < pb.avgMs));
    if (isNewBest) {
      Settings.data.rangeBest = { kills: ch.kills, hsRate, avgMs };
      Settings.save();
    }
    Sound.play('challenge_done', { vol: 0.65 });
    HUD.center(isNewBest ? '新纪录！30s 反应挑战完成' : '30s 反应挑战完成', 'win-ct', 4, `击杀 ${ch.kills} · 爆头率 ${hsRate}% · 平均反应 ${avgMs || '--'}ms`);
    for (const a of g.actors) {
      if (!a.isPlayer) {
        if (a.baseHome) a.home = a.baseHome.clone();
        this.spawnDummy(a);
      }
    }
  }
  toggleStatic() {
    this.staticDummies = !this.staticDummies;
    for (const a of this.g.actors) if (a.brain && !(this.tracking.active && this.tracking.target === a)) a.brain.staticDummy = this.staticDummies;
    Sound.play('ui_click', { vol: 0.45 });
  }
  toggleImpacts() {
    this.showImpacts = !this.showImpacts;
    if (!this.showImpacts && Effects.clearImpactMarkers) Effects.clearImpactMarkers();
    Sound.play('ui_click', { vol: 0.45 });
  }
  clearAllRange() {
    const g = this.g;
    this.sprayHits.length = 0; this.sprayAcc = 100;
    for (const gr of g.grenades) { if (gr.mesh) { g.scene.remove(gr.mesh); disposeObj(gr.mesh); } }
    g.grenades.length = 0;
    for (const dc of g.decoys) { if (dc.mesh) { g.scene.remove(dc.mesh); disposeObj(dc.mesh); } }
    g.decoys.length = 0;
    g.decoyBlips.length = 0;
    g.fires.length = 0;
    g.pings.length = 0;
    // 同时清理靶场遗留布娃娃尸体
    for (const r of g.ragdolls) r.dispose();
    g.ragdolls.length = 0;
    for (const a of g.actors) {
      if (!a.isPlayer && !a.alive && a.model && a.model.ragdoll) {
        a.model.ragdoll = null;
        g.resetModel(a, true);
        a.model.root.visible = false;
      }
    }
    if (Effects.clearImpactMarkers) Effects.clearImpactMarkers();
    if (Effects.clearTraj) Effects.clearTraj();
    Effects.clearAll();
    Sound.play('ui_click', { vol: 0.45 });
  }
  // W01–W08 靶场候选武器快速试装与 W01 定量对比钩子
  equipCandidateWeapon(wid) {
    const g = this.g, P = g && g.player;
    if (!P || !P.alive || typeof WEAPONS === 'undefined' || !WEAPONS[wid]) return false;
    const def = WEAPONS[wid];
    if (typeof P.giveWeapon === 'function') {
      P.giveWeapon(wid);
    } else {
      const inst = new WeaponInst(wid);
      if (def.slot === 2) { P.inv.secondary = inst; P.switchTo('secondary', true); }
      else if (def.slot === 3) { P.inv.knife = inst; P.switchTo('knife', true); }
      else { P.inv.primary = inst; P.switchTo('primary', true); }
    }
    if (typeof Sound !== 'undefined' && Sound.play) Sound.play('deploy', { vol: 0.55 });
    return true;
  }
  compareW01(opts) {
    if (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.compareW01InRange === 'function') {
      return WeaponsV9.compareW01InRange(opts || { modeId: 'range' });
    }
    return null;
  }
  canBuy(a) { return a.alive; }
  timeLeft() {
    if (this.tracking.active) return this.tracking.timeLeft;
    if (this.challenge.active) return this.challenge.timeLeft;
    return null;
  }
  tick(dt) {
    const g = this.g, ch = this.challenge, tr = this.tracking, P = g.player;
    this._replenishNades(P);
    if (tr.active) {
      tr.timeLeft -= dt;
      tr.totalT += dt;
      const sec = Math.ceil(tr.timeLeft);
      if (sec <= 5 && sec > 0 && sec !== tr._lastSec) { tr._lastSec = sec; Sound.play('challenge_tick', { vol: 0.5 }); }
      const tgt = tr.target;
      if (tgt && tgt.alive) {
        // 连续急停变向横移驱动
        tr._jukeT -= dt;
        const R = _g1.set(Math.cos(tgt.yaw), 0, -Math.sin(tgt.yaw));
        const off = _g2.subVectors(tgt.pos, tr._home);
        const lat = off.x * R.x + off.z * R.z;
        if (Math.abs(lat) > 4.2) { tr._dir = -Math.sign(lat); tr._jukeT = rand(0.45, 1.1); }
        else if (tr._jukeT <= 0) { tr._dir = Math.random() < 0.78 ? -tr._dir : tr._dir; tr._jukeT = rand(0.42, 1.25); }
        tgt.cmd.side = tr._dir;
        tgt.cmd.fwd = 0;
        tgt.cmd.duck = false;
        // 检测玩家准星是否精确停留在跟枪目标命中盒上
        if (P && P.alive) {
          const eye = P.eyePos(_g3), fwd = P.forward(_g4);
          const wh = g.world.raycast(eye.x, eye.y, eye.z, fwd.x, fwd.y, fwd.z, 65, g._rh);
          const ah = g.rayActors(eye.x, eye.y, eye.z, fwd, wh ? wh.t : 65, new Set([P]));
          if (ah && ah.actor === tgt) tr.onTargetT += dt;
        }
        tr.acc = tr.totalT > 0 ? Math.round((tr.onTargetT / tr.totalT) * 100) : 0;
      }
      if (tr.timeLeft <= 0) { this.finishTracking(false); return; }
    } else if (ch.active) {
      ch.timeLeft -= dt;
      const sec = Math.ceil(ch.timeLeft);
      if (sec <= 5 && sec > 0 && sec !== ch._lastSec) { ch._lastSec = sec; Sound.play('challenge_tick', { vol: 0.5 }); }
      if (ch.timeLeft <= 0) { this.finishChallenge(); return; }
    }
    for (const a of g.actors) {
      if (a.isPlayer) { if (!a.alive && a.respawnAt && g.time > a.respawnAt) { a.respawnAt = 0; a.spawnAt(this.anchorPos.clone(), this.anchorYaw); HUD.hideDeath(); } continue; }
      if (!ch.active && !tr.active && !a.alive && a.respawnAt && g.time > a.respawnAt) { a.respawnAt = 0; this.spawnDummy(a); }
    }
  }
  onKill(v, k, hs) {
    const g = this.g, ch = this.challenge;
    if (ch.active && !v.isPlayer && k && k.isPlayer) {
      ch.kills++;
      if (hs) ch.headshots++;
      const rt = Math.max(0.05, g.time - (ch.targetSpawnT != null ? ch.targetSpawnT : g.time));
      ch.reactSum += rt;
      ch.reactCount++;
      this.score[k.team]++;
      v.respawnAt = 0;
      this.spawnChallengeTarget();
      return;
    }
    v.respawnAt = g.time + (v.isPlayer ? 2 : 1.6);
    if (k && k.isPlayer) this.score[k.team]++;
  }
}

// ======================================================================
//  模式：军备竞赛（12 阶武器进阶 · 黄金爪子刀一击制胜）
// ======================================================================
class ModeArmsRace {
  constructor(g) {
    this.g = g; this.id = 'armsrace'; this.title = '军备竞赛';
    this.ladder = (typeof ARMS_RACE_LADDER !== 'undefined' && Array.isArray(ARMS_RACE_LADDER))
      ? ARMS_RACE_LADDER
      : ['mp9', 'p90', 'nova', 'galil', 'famas', 'm4a1s', 'm4a4', 'ak47', 'ssg08', 'awp', 'deagle', 'karambit'];
    this.killsPerLevel = 2;
    this.total = 480;
    this.t = 0;
    this.phase = 'live';
    this.infiniteMoney = true;
    this.showMoney = false;
    this.spectateAllowed = false;
    this.score = { CT: 0, T: 0 };
  }
  syncScores() {
    let ct = 0, t = 0;
    for (const a of this.g.actors) {
      const lv = Math.min(a.arLevel || 0, this.ladder.length);
      if (a.team === 'CT' && lv > ct) ct = lv;
      if (a.team === 'T' && lv > t) t = lv;
    }
    this.score.CT = ct;
    this.score.T = t;
  }
  setup() {
    const g = this.g;
    for (const team of ['CT', 'T']) {
      const n = g.getTeamSize(team, g.opts.size);
      const cnt = Math.max(0, n - g.humans(team));
      for (let i = 0; i < cnt; i++) g.createActor(team, true, g.botName(team, i));
    }
    for (const a of g.actors) {
      a.arLevel = 0; a.arProgress = 0; a.overrideSkin = null;
      this.loadout(a);
      this.spawn(a);
    }
    this.syncScores();
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.beginRound === 'function') {
      window.RoundReplay.beginRound({ matchGen: g.matchGen || 1, round: 1, half: 1, mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust', startTime: g.time || 0, actors: g.actors });
    }
    if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.beginRound === 'function') {
      window.AchievementsV9.beginRound({ matchId: g.matchId || ('m_' + (g.matchGen || 1)), round: 1, half: 1, modeId: this.id, isTraining: false, liveStartT: g.time || 0, actors: g.actors });
    }
    g.center(['军备竞赛', '', 3.5, '每 2 击杀升阶（爆头/刀杀直接升阶）· 终阶黄金爪子刀制胜']);
    g.sound2d(['round_start', 0.5]);
  }
  loadout(a) {
    a.stripForNewGame();
    a.armor = 100; a.helmet = true;
    this.equipTier(a, true);
  }
  equipTier(a, silent) {
    const lvl = clamp(a.arLevel || 0, 0, this.ladder.length - 1);
    a.arLevel = lvl;
    const wid = this.ladder[lvl];
    const def = WEAPONS[wid];
    a.inv.primary = null;
    a.inv.secondary = null;
    a.inv.zeus = null;
    a.inv.nades = emptyNades();
    a.inv.c4 = false;
    a.overrideSkin = null;
    if (lvl === this.ladder.length - 1 || (def && def.type === 'knife')) {
      a.inv.knife = new WeaponInst('karambit');
      a.overrideSkin = 'gold';
      a.weapon = null;
      a.switchTo('knife', !!silent);
    } else if (def && def.slot === 1) {
      a.inv.primary = new WeaponInst(wid);
      a.weapon = null;
      a.switchTo('primary', !!silent);
    } else if (def && def.slot === 2) {
      a.inv.secondary = new WeaponInst(wid);
      a.weapon = null;
      a.switchTo('secondary', !!silent);
    }
    for (const s of ['primary', 'secondary']) {
      if (a.inv[s]) { a.inv[s].mag = a.inv[s].def.mag; a.inv[s].reserve = a.inv[s].def.reserve; }
    }
  }
  spawn(a) {
    const g = this.g;
    const pts = g.map.spawns[a.team];
    let best = pts[0], bs = -1;
    for (let k = 0; k < 8; k++) {
      const p = pick(pts);
      let near = 1e9;
      for (const o of g.actors) if (o.alive && o !== a) near = Math.min(near, o.pos.distanceTo(p));
      if (near > bs) { bs = near; best = p; }
    }
    a.armor = 100; a.helmet = true;
    a.spawnAt(best, a.team === 'T' ? 0 : Math.PI);
    a.spawnProtect = 1.8;
    a.spawnTime = g.time;
    this.equipTier(a, true);
    if (typeof FunModes !== 'undefined' && FunModes.onActorSpawn) FunModes.onActorSpawn(g, a);
    if (a.brain) { a.brain.reset(); a.brain.task = { type: 'roam', pos: g.randomGoal(a) }; }
    if (a.isPlayer) { HUD.hideDeath(); g.flashAmt = 0; }
  }
  canBuy() { return false; }
  timeLeft() { return Math.max(0, this.total - this.t); }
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
  tick(dt) {
    const g = this.g;
    if (this.phase !== 'live') return;
    this.t += dt;
    for (const a of g.actors) {
      if (!a.alive && a.respawnAt && g.time >= a.respawnAt) { a.respawnAt = 0; this.spawn(a); }
      if (a.alive && a.brain && a.brain.task && a.brain.task.type === 'roam') {
        const t = a.brain.task;
        t.timer = (t.timer || 0) + dt;
        if (a.pos.distanceTo(t.pos) < 3 || t.timer > 22) { t.pos = g.randomGoal(a); t.timer = 0; }
      }
    }
    if (this.t >= this.total) this.finish(null);
  }
  onKill(v, k, hs, melee) {
    const g = this.g;
    v.respawnAt = g.time + (v.isBot ? 3.0 : 2.0);
    if (v.isPlayer) g.showDeathHeader('2 秒后复活');
    if (!k || k === v || k.team === v.team || this.phase !== 'live') return;
    if (melee) {
      v.arLevel = Math.max(0, (v.arLevel || 0) - 1);
      v.arProgress = 0;
      v.sfx('level_down', 0.5);
      const demW = WEAPONS[this.ladder[v.arLevel]];
      g.center((P) => P === v ? ['遭到刀杀 · 降阶！', 'win-t', 2.2, `回退至第 ${v.arLevel + 1} 阶：${demW ? demW.name : ''}`] : null);
    }
    const isFinal = (k.arLevel || 0) >= this.ladder.length - 1;
    // 真人玩家爆头/刀杀保留跳阶爽感；机器人互殴爆头按常规 1 杀计进，杜绝 AI 几十秒内光速通关
    const fastTier = !k.isBot || !v.isBot;
    const inc = (isFinal || (fastTier && (hs || melee))) ? this.killsPerLevel : 1;
    k.arProgress = (k.arProgress || 0) + inc;
    if (k.arProgress >= this.killsPerLevel) {
      k.arLevel = (k.arLevel || 0) + 1;
      k.arProgress = 0;
      this.syncScores();
      if (k.arLevel >= this.ladder.length) {
        if (g.net && g.net.host && g.net.forceStateSync) g.net.forceStateSync();
        this.finish(k);
        return;
      }
      this.equipTier(k, false);
      k.sfx('level_up', 0.6);
      const nw = WEAPONS[this.ladder[k.arLevel]];
      const sub = k.arLevel === this.ladder.length - 1 ? '终极黄金爪子刀！一击终结对局！' : `当前武器：${nw ? nw.name : ''}`;
      g.center((P) => P === k ? [`武器升阶 · ${k.arLevel + 1}/${this.ladder.length}`, 'win-' + k.team.toLowerCase(), 2.2, sub] : null);
    } else {
      this.syncScores();
    }
    if (g.net && g.net.host && g.net.forceStateSync) g.net.forceStateSync();
  }
  finish(winnerActor) {
    const g = this.g;
    if (this.phase === 'over') return;
    this.phase = 'over'; g.over = true; g.frozen = true; g.noFire = true;
    let win = winnerActor;
    if (!win) {
      for (const a of g.actors) {
        if (!win || (a.arLevel || 0) > (win.arLevel || 0) || ((a.arLevel || 0) === (win.arLevel || 0) && a.kills > win.kills)) win = a;
      }
    }
    const wt = win ? win.team : (this.score.CT >= this.score.T ? 'CT' : 'T');
    const title = win ? `${win.name} 制霸军备竞赛！` : (wt === 'CT' ? '反恐精英获胜！' : '恐怖分子获胜！');
    const sub = win ? `${wt === 'CT' ? '反恐精英' : '恐怖分子'} 获胜 · ${win.kills} 击杀` : `${this.score.CT} : ${this.score.T}`;
    g.center([title, 'win-' + wt.toLowerCase(), 9, sub]);
    g.sound2d((a) => [wt === a.team ? 'round_win' : 'round_lose', 0.6]);
    g.archiveMatch(wt);
  }
}

// ======================================================================
//  模式：爆破竞技（回合制 + 经济 + C4）
// ======================================================================
class ModeComp {
  constructor(g) {
    this.g = g; this.id = 'comp'; this.title = '爆破竞技';
    this.infiniteMoney = false; this.showMoney = true; this.spectateAllowed = true;
    this.score = { CT: 0, T: 0 }; this.round = 0; this.phase = 'freeze'; this.t = 0; this.roundTime = 115; this.freezeTime = 8; this.buyWindow = 18;
    const rawRtw = g && g.opts && g.opts.roundsToWin != null && g.opts.roundsToWin !== '' ? Number(g.opts.roundsToWin) : NaN;
    this.toWin = Number.isFinite(rawRtw) && rawRtw >= 1 ? clamp(Math.round(rawRtw), 1, 30) : 9;
    this.half = Math.max(1, this.toWin - 1);
    this._halftimeDone = false;
    this.lossStreak = { CT: 0, T: 0 };
    this.bomb = null; this.bombMesh = null; this.bombLight = null;
    this.lockedSite = null;
  }
  setup() {
    const g = this.g;
    for (const team of ['CT', 'T']) {
      const n = g.getTeamSize(team, g.opts.size);
      const cnt = Math.max(0, n - g.humans(team));
      for (let i = 0; i < cnt; i++) g.createActor(team, true, g.botName(team, i));
    }
    const startMoney = g.getStartMoney();
    for (const a of g.actors) { a.money = startMoney; a.stripForNewGame(); }
    this.startRound();
  }
  getSpawns(team) {
    const g = this.g;
    return (g.map && g.map.spawns && g.map.spawns[team]) ? g.map.spawns[team] : [new THREE.Vector3()];
  }
  inBuyZone(team, pos) {
    return this.g.map ? this.g.map.inBuyZone(team, pos) : true;
  }
  defaultPistol(a) {
    if (this.g.mut.scout) { a.inv.primary = new WeaponInst('ssg08'); a.inv.secondary = null; return; }
    if (this.g.mut.pistol) a.inv.primary = null;
    if (!a.inv.secondary) a.inv.secondary = new WeaponInst(a.team === 'T' ? 'glock' : 'usp');
  }
  startRound() {
    const g = this.g;
    const wantHalfSwap = (g.opts && g.opts.halftimeSwap !== undefined) ? !!g.opts.halftimeSwap : true;
    const isHalf = wantHalfSwap && !this._halftimeDone && this.round === this.half;
    this.round++;
    if (isHalf) this.halftime();
    if (g.opts?.sameLoadout && !g.client) {
      if ((g.opts.extendedKits || g.opts.infiniteNades) && typeof ModesV9 !== 'undefined' && typeof ModesV9.drawExtendedSameLoadout === 'function') {
        this.sameLoadout = ModesV9.drawExtendedSameLoadout(this, g.opts);
      } else {
        this.sameLoadout = SameLoadout.draw(this);
      }
    }
    g.clearRoundFx();
    g.resetBlackboard();
    g.roundPurchases = [];
    const pts = { CT: shuffle(this.getSpawns('CT').slice()), T: shuffle(this.getSpawns('T').slice()) };
    for (const a of g.actors) {
      a.roundPurchases = [];
      if (!a.alive) { a.inv.primary = null; a.inv.secondary = null; a.inv.zeus = null; a.inv.nades = emptyNades(); a.armor = 0; a.helmet = false; a.inv.defuser = false; }
      a.inv.c4 = false;
      if (this.sameLoadout) {
        if ((this.sameLoadout.kitVersion === 2 || this.sameLoadout.extendedKits || this.sameLoadout.extended || this.sameLoadout.infiniteNades) && typeof ModesV9 !== 'undefined' && typeof ModesV9.equipExtendedSameLoadout === 'function') {
          ModesV9.equipExtendedSameLoadout(a, this.sameLoadout);
        } else {
          SameLoadout.equip(a, this.sameLoadout);
        }
        a.inv.defuser = a.team === 'CT';
      } else this.defaultPistol(a);
      if (!this.sameLoadout) for (const s of ['primary', 'secondary']) if (a.inv[s]) { const w = a.inv[s]; w.mag = w.def.mag; w.reserve = w.def.reserve; }
      a.reloading = false;
      const sp = pts[a.team].pop() || this.getSpawns(a.team)[0];
      a.spawnAt(sp, a.team === 'T' ? 0 : Math.PI);
      a.roundKills = 0;
      if (a.isPlayer && typeof g.applyCosmeticLoadoutForActor === 'function') g.applyCosmeticLoadoutForActor(a);
      if (typeof FunModes !== 'undefined' && FunModes.onActorSpawn) FunModes.onActorSpawn(g, a);
    }
    // C05: 每回合开局重置动态涂装阶段为默认
    if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.resetRoundReactive === 'function') {
      CosmeticsV9.resetRoundReactive();
    }
    if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') {
      Skins.setReactiveStage(0);
    }
    // 炸弹
    const ts = g.actors.filter((a) => a.team === 'T');
    if (ts.length) {
      const c = pick(ts);
      c.inv.c4 = true;
      this.bomb = { carrier: c, dropped: false, planted: false, pos: new THREE.Vector3(), timer: C4Clock.duration, defuseT: 0, beepT: 0, exploded: false, defused: false, _c410Played: false };
    }
    this.phase = 'freeze'; this.t = this.freezeTime; g.frozen = true; g.noFire = true;
    if (!this.sameLoadout) for (const a of g.actors) if (a.isBot) g.botBuy(a);
    this.assignTasks();
    HUD.hideDeath(); g.flashAmt = 0; g.deathT = 0;
    const last = (wantHalfSwap && !this._halftimeDone && this.round === this.half)
      ? '（上半场最后一局）'
      : (this.score.CT === this.toWin - 1 || this.score.T === this.toWin - 1 ? '（赛点）' : '');
    const siteTip = this.lockedSite ? `${this.lockedSite} 包点` : 'A 或 B 包点';
    if (isHalf) {
      g.center((P) => ['半场换边', P.team === 'T' ? 'win-t' : 'win-ct', 3.0, `攻防互换 · 经济重置（第 ${this.round} 回合）`]);
    } else {
      g.center((P) => [`第 ${this.round} 回合${last}`, '', 3.2, P.team === 'T' ? (P.inv.c4 ? `你携带着 C4 —— 前往 ${siteTip} 安放` : `与队友一起攻占 ${siteTip} 并安放 C4`) : `守住 ${siteTip}，阻止 C4 被安放`]);
    }
    g.openBuyAll();
    if (typeof g._activatePendingTimeout === 'function') g._activatePendingTimeout();
    // R01 & R04: 回合开始登记时间轴与成就追踪器
    const halfNum = this._halftimeDone ? 2 : 1;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.beginRound === 'function') {
      window.RoundReplay.beginRound({
        matchGen: g.matchGen || 1,
        round: this.round,
        half: halfNum,
        mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust',
        startTime: g.time || 0,
        actors: g.actors,
      });
    }
    if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.beginRound === 'function') {
      window.AchievementsV9.beginRound({
        matchId: g.matchId || '',
        round: this.round,
        half: halfNum,
        modeId: this.id,
        isTraining: false,
        actors: g.actors,
      });
    }
  }
  halftime() {
    if (this._halftimeDone) return;
    this._halftimeDone = true;
    const g = this.g;
    const startMoney = g.getStartMoney();
    for (const a of g.actors) {
      a.team = a.team === 'T' ? 'CT' : 'T';
      a.money = startMoney;
      a.roundPurchases = [];
      a.lastPurchases = [];
      a.stripForNewGame();
      a.alive = false;
      g.resetModel(a, true);
    }
    this.score = { CT: this.score.T, T: this.score.CT };
    this.lossStreak = { CT: 0, T: 0 };
    if (g.timeoutsUsed) {
      g.timeoutsUsed = { CT: g.timeoutsUsed.T || 0, T: g.timeoutsUsed.CT || 0 };
    }
    if (g._timeoutPending === 'CT') g._timeoutPending = 'T';
    else if (g._timeoutPending === 'T') g._timeoutPending = 'CT';
    if (g.vm && g.player) {
      g.vm.setTeam(g.player.team);
      if (typeof g.applyCosmeticLoadoutForActor === 'function') g.applyCosmeticLoadoutForActor(g.player);
    }
    g.center(['半场换边', '', 3.0, '攻防互换 · 经济重置']);
    if (g.net && g.net.host) {
      g.net.rosterDirty = true;
      if (typeof g.net.forceStateSync === 'function') g.net.forceStateSync();
    }
  }
  assignTasks() {
    const g = this.g, map = g.map;
    const bots = (t) => g.actors.filter((a) => a.isBot && a.alive && a.team === t);
    // T：选主攻包点与多波次/分路推进（避免全队 0.6s 扎堆冲点导致开局 10 秒瞬间团灭）
    const site = this.lockedSite || (Math.random() < 0.55 ? 'A' : 'B');
    const altSite = site === 'A' ? 'B' : 'A';
    this.tSite = site;
    // 将携包手排在靠后波次，避免第一个探点直接掉包
    const ts = bots('T').sort((x, y) => (x.inv.c4 ? 1 : 0) - (y.inv.c4 ? 1 : 0));
    const lurkCount = (!this.lockedSite && ts.length >= 3) ? (ts.length >= 5 ? 2 : 1) : 0;
    ts.forEach((a, i) => {
      const isLurk = !a.inv.c4 && lurkCount > 0 && i < lurkCount && map.routes && map.routes[altSite] && map.routes[altSite].length;
      const routeSite = isLurk ? altSite : site;
      const routePool = (map.routes && map.routes[routeSite] && map.routes[routeSite].length) ? map.routes[routeSite] : map.routes[site];
      const chosenKeys = routePool[i % routePool.length] || pick(routePool);
      const route = chosenKeys.map((k) => map.points[k].clone().add(_g1.set(rand(-1.2, 1.2), 0, rand(-1.2, 1.2))));
      const s = map.sites[site];
      const plantPos = new THREE.Vector3(lerp(s.min[0], s.max[0], rand(0.35, 0.65)), s.center.y, lerp(s.min[1], s.max[1], rand(0.35, 0.65)));
      const holds = map.holds[site];
      const h = holds[i % holds.length];
      const lookPt = map.points[site === 'A' ? 'ct_to_a' : 'b_doors'] || map.points.mid || s.center;
      const then = a.inv.c4
        ? { type: 'plant', pos: this.snap(plantPos, s.center), urgent: true }
        : { type: 'hold', pos: h.pos.clone(), look: lookPt.clone().add(_g1.set(0, 1.5, 0)) };
      const baseDelay = isLurk ? (1.0 + i * 1.1) : (0.8 + i * 1.15);
      const delay = a.inv.c4 ? Math.max(2.4, baseDelay) : baseDelay;
      a.brain.task = { type: 'route', pts: route, i: 0, then, delay, grp: routeSite };
    });
    // CT：分防
    const cs = shuffle(bots('CT'));
    const groups = this.lockedSite ? [this.lockedSite, this.lockedSite] : ['A', 'B', 'mid', 'A', 'B'];
    cs.forEach((a, i) => {
      const grp = groups[i % groups.length];
      const h = pick(map.holds[grp] || map.holds.A);
      a.brain.task = { type: 'hold', pos: h.pos.clone(), look: h.look.clone(), grp };
    });
  }
  snap(p, fallback) { const h = this.g.nav.heightAt(p.x, p.z); if (isNaN(h)) return fallback.clone(); return new THREE.Vector3(p.x, h, p.z); }
  canBuy(a) { return !this.sameLoadout && a.alive && this.buyTimeLeft() > 0 && this.inBuyZone(a.team, a.pos); }
  buyTimeLeft() {
    if (this.sameLoadout) return 0;
    if (this.phase === 'freeze') return this.t + this.buyWindow - this.freezeTime;
    if (this.phase !== 'live' || this.bomb?.planted) return 0;
    return Math.max(0, this.buyWindow - this.freezeTime - (this.roundTime - this.t));
  }
  timeLeft() { if (this.phase === 'freeze') return this.t; if (C4Clock.active(this)) return this.bomb.timer; return this.phase === 'live' ? this.t : 0; }
  canPlant(a, site) {
    if (this.phase !== 'live' || !this.bomb || this.bomb.planted || a.team !== 'T') return false;
    if (this.lockedSite && site && site !== this.lockedSite) return false;
    return true;
  }

  tick(dt) {
    const g = this.g;
    if (this.phase === 'freeze') {
      if (g.timeoutLeft > 0) {
        g.frozen = true;
        g.noFire = true;
        g.timeoutLeft = Math.max(0, g.timeoutLeft - dt);
        if (g.timeoutLeft <= 0) {
          g.timeoutTeam = '';
          g.center(['战术暂停结束', '', 1.8, '恢复回合倒计时']);
          if (g.net && g.net.host && g.net.forceStateSync) g.net.forceStateSync();
        }
        return;
      }
      this.t -= dt;
      if (this.t <= 0) {
        this.phase = 'live'; this.t = this.roundTime; g.frozen = false; g.noFire = false; g.sound2d(['round_start', 0.5]); g.center(['行动！', '', 1.2]);
        if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.onFreezeEnd === 'function') {
          window.AchievementsV9.onFreezeEnd(g.time || 0);
        }
      }
      return;
    }
    if (this.phase === 'post') {
      this.t -= dt;
      if (this.t <= 0) {
        if (this.score.CT >= this.toWin || this.score.T >= this.toWin) this.finish();
        else this.startRound();
      }
      return;
    }
    if (this.phase === 'over') return;
    // live
    const B = this.bomb;
    if (!(B && B.planted)) this.t -= dt;
    // 持续同步掉落 C4 的精确落地位置（直至拾取，不再在 1.5s 后失效）
    if (B && B.dropped && B.drop) {
      B.pos.copy(B.drop.pos);
    }
    this.updateBots(dt);
    if (B && B.planted && !B.exploded && !B.defused) {
      const prevTimer = B.timer;
      B.timer = Math.max(0, prevTimer - dt);
      // 剩余 10 秒倒计时关键音效（全员 2D 播报一次）
      if (prevTimer > 10 && B.timer <= 10 && !B._c410Played) {
        B._c410Played = true;
        g.sound2d(['c4_10s', 0.65]);
      }
      B.beepT -= dt;
      const frac = clamp(B.timer / C4Clock.duration, 0, 1);
      if (B.beepT <= 0) {
        B.beepT = B.timer < 2 ? 0.12 : lerp(0.15, 1.0, Math.pow(frac, 1.3));
        g.playAt('beep', B.pos, { vol: 0.8, ref: 4, roll: 0.9, rev: 0.1 });
        if (this.bombLight) { this.bombLight.material.color.setRGB(8, 0.4, 0.3); setTimeout(() => this.bombLight && this.bombLight.material.color.setRGB(0.6, 0.02, 0.02), 90); }
      }
      // 拆弹：校验 world.clear 视线通视（防穿墙拆弹），并优先保留当前拆弹者进度（防止第二名 CT 抢 E 重置进度）
      const canDefuseActor = (a) => a.cmd.use && g.canDefuseAt(a);
      if (B.defuser) { B.defuser.defusing = false; B.defuser.defuseT = 0; }
      let defuser = (B.defuser && canDefuseActor(B.defuser)) ? B.defuser : null;
      if (!defuser) {
        for (const a of g.actors) {
          if (canDefuseActor(a)) { defuser = a; break; }
        }
      }
      if (defuser) {
        if (B.defuser !== defuser) { B.defuser = defuser; B.defuseT = 0; g.playAt('keypad', B.pos, { vol: 0.6, ref: 3 }); }
        defuser.defusing = true;
        // 同一模拟帧内，拆除必须在爆炸前完成或恰好同时完成。
        const prev = B.defuseT;
        B.defuseT += Math.min(dt, prevTimer);
        defuser.defuseT = B.defuseT;
        if (Math.floor(prev * 2) !== Math.floor(B.defuseT * 2)) g.playAt('keypad', B.pos, { vol: 0.5, ref: 3 });
        const required = defuser.inv.defuser ? 5 : 10;
        if (B.defuseT >= required) {
          B.defused = true;
          // Resolve at the completion instant, even if the step overshoots it.
          B.remainingAtDefuse = Math.max(0, prevTimer - (required - prev));
          defuser.defusing = false;
          g.playAt('defused', B.pos, { vol: 0.9, ref: 6 });
          defuser.mvpFlag = true;
          this.endRound('CT', 'defuse');
          return;
        }
      } else { B.defuser = null; B.defuseT = 0; }
      if (B.timer <= 0) {
        // T01 (#27): 引爆前先快照当前拆弹进度与拆弹钳状态，避免清零后超时差值归零
        const activeDefuser = defuser || B.defuser || null;
        B.preDetonateDefuseProgress = Math.max(0, Number(B.defuseT) || 0);
        B.preDetonateDefuser = activeDefuser;
        B.preDetonateHasKit = activeDefuser ? !!(activeDefuser.inv && activeDefuser.inv.defuser) : null;
        if (defuser) { defuser.defusing = false; defuser.defuseT = 0; }
        B.defuser = null; B.defuseT = 0;
        this.explodeBomb(); return;
      }
    }
    // 胜负判定
    const alive = (t) => g.actors.some((a) => a.alive && a.team === t);
    if (!alive('T') && !(B && B.planted)) return this.endRound('CT', 'elim');
    if (!alive('CT')) return this.endRound('T', 'elim');
    if (this.t <= 0 && !(B && B.planted)) return this.endRound('CT', 'time');
  }

  updateBots(dt) {
    const g = this.g, map = g.map, B = this.bomb;
    for (const a of g.actors) {
      if (!a.isBot || !a.alive || !a.brain || !a.brain.task) continue;
      const t = a.brain.task;
      if (t.type === 'route') {
        if (t.delay > 0) { t.delay -= dt; continue; }
        // 进点前道具：闪光弹丢进包点，烟雾弹封 CT 回防口
        const site = this.tSite || this.lockedSite || 'A', st = map.sites[site];
        if (!t.smokeDone && t.pts.length >= 3 && t.i >= t.pts.length - 3 && !a.brain.target && !a.brain.nade) {
          t.smokeDone = true;
          const choke = map.points[site === 'A' ? 'ct_to_a' : 'b_doors'];
          if (choke && a.inv.nades.smoke && Math.random() < 0.85) a.brain.planNade('smoke', choke.clone());
        }
        if (!t.utilDone && t.pts.length >= 2 && t.i >= t.pts.length - 2 && !a.brain.target && !a.brain.nade) {
          t.utilDone = true;
          if (a.inv.nades.flash && Math.random() < 0.85) a.brain.planNade('flash', st.center.clone().add(_g1.set(rand(-3, 3), 1.5, rand(-3, 3))));
          else if (a.inv.nades.molotov && Math.random() < 0.65) a.brain.planNade('molotov', st.center.clone().add(_g1.set(rand(-3, 3), 0, rand(-3, 3))));
          else if (a.inv.nades.he && Math.random() < 0.5) a.brain.planNade('he', st.center.clone().add(_g1.set(rand(-4, 4), 0, rand(-4, 4))));
        }
        if (t.i >= t.pts.length - 1 && a.pos.distanceTo(t.pts[t.pts.length - 1]) < 3.5) a.brain.task = t.then || { type: 'hold', pos: a.pos.clone() };
      }
      if (t.type === 'hold') {
        t.timer = (t.timer || 0) + dt;
        if (t.timer > rand(14, 30) && t.grp && a.team === 'CT' && !(B && B.planted) && !t.radio) {
          const pool = map.holds[t.grp];
          if (pool && pool.length) { const h = pick(pool); t.pos = h.pos.clone(); t.look = h.look.clone(); t.timer = 0; }
        }
      }
    }
    // 掉落的炸弹：最近的 T 去捡
    if (B && B.dropped && !B.planted) {
      let best = null, bd = 1e9;
      for (const a of g.actors) if (a.isBot && a.alive && a.brain && a.team === 'T') { const d = a.pos.distanceTo(B.pos); if (d < bd) { bd = d; best = a; } }
      if (best && (!best.brain.task || best.brain.task.type !== 'fetch')) best.brain.task = { type: 'fetch', pos: B.pos.clone(), urgent: true };
      else if (best && best.brain.task && best.brain.task.type === 'fetch') best.brain.task.pos.copy(B.pos);
    }
    // 已安放的炸弹：若原本负责拆弹的 CT 阵亡，立刻指派最近的存活 CT 前往拆弹
    if (B && B.planted && !B.defused && !B.exploded) {
      let hasDefuser = false, bestCT = null, bd = 1e9;
      for (const a of g.actors) {
        if (!a.isBot || !a.alive || !a.brain || a.team !== 'CT') continue;
        if (a.brain.task && a.brain.task.type === 'defuse') { hasDefuser = true; break; }
        if (a.brain.task?.type === 'flee' || B.timer < (a.inv.defuser ? 5 : 10)) continue;
        const d = a.pos.distanceTo(B.pos);
        if (d < bd) { bd = d; bestCT = a; }
      }
      if (!hasDefuser && bestCT) bestCT.brain.task = { type: 'defuse', pos: B.pos.clone(), urgent: true };
    }
  }

  dropBomb(a) {
    const g = this.g, B = this.bomb; if (!B) return;
    const d = g.dropWeapon(a, null, true);
    B.dropped = true; B.carrier = null; B.drop = d; B.pos.copy(d.pos);
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({ type: 'c4_drop', absTime: g.time, actorId: a.id, actorName: a.name, team: a.team, pos: B.pos, visibleToTeams: ['T'] });
    }
    g.center((P) => P.team === 'T' ? ['炸弹已掉落', '', 2] : null);
  }
  pickupBomb(a) {
    const g = this.g, B = this.bomb; if (!B) return;
    a.inv.c4 = true; B.dropped = false; B.carrier = a; B.drop = null;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({ type: 'c4_pickup', absTime: g.time, actorId: a.id, actorName: a.name, team: a.team, pos: a.pos, visibleToTeams: ['T'] });
    }
    g.center((P) => P === a ? ['你捡起了 C4', '', 2] : null); a.sfx('magin', 0.4);
    if (a.isBot) {
      const site = this.lockedSite || this.tSite || 'A', s = this.g.map.sites[site];
      a.brain.task = { type: 'route', pts: [s.center.clone()], i: 0, then: { type: 'plant', pos: s.center.clone(), urgent: true } };
    }
  }
  plantBomb(a, site) {
    const g = this.g, B = this.bomb;
    B.planted = true; B.dropped = false; B.carrier = null; B.drop = null; B.timer = C4Clock.duration; B.beepT = 0; B.site = site; B._c410Played = false;
    B.pos.set(a.pos.x, a.pos.y, a.pos.z); B.yaw = a.yaw;
    const m = g.bombModel(B.pos, a.yaw);
    this.bombMesh = m.group; this.bombLight = m.light;
    g.playAt('armed', B.pos, { vol: 0.8, ref: 5 });
    a.money = Math.min(16000, a.money + 300);
    if (a.isPlayer) HUD.moneyFlash();
    a.mvpFlag = true;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        eventId: 'c4_plant_' + this.round,
        type: 'c4_plant',
        absTime: g.time,
        matchGen: g.matchGen || 1,
        round: this.round || 1,
        half: this._halftimeDone ? 2 : 1,
        actorId: a.id,
        actorName: a.name,
        team: a.team,
        pos: B.pos,
        site,
        visibleToTeams: ['CT', 'T'],
      });
    }
    g.center(['炸弹已安放', 'win-t', 3, `${site} 包点 · ${C4Clock.duration} 秒后爆炸`]);
    // 机器人：CT 回防拆弹，T 守包
    const cts = g.actors.filter((x) => x.isBot && x.alive && x.team === 'CT').sort((p, q) => p.pos.distanceTo(B.pos) - q.pos.distanceTo(B.pos));
    cts.forEach((x, i) => { x.brain.task = i === 0 || Math.random() < 0.5 ? { type: 'defuse', pos: B.pos.clone(), urgent: i === 0 } : { type: 'hold', pos: B.pos.clone().add(_g1.set(rand(-4, 4), 0, rand(-4, 4))), look: B.pos.clone().add(_g1.set(0, 1, 0)) }; });
    const holds = g.map.holds?.[site] || [];
    g.actors.filter((x) => x.isBot && x.alive && x.team === 'T').forEach((x, i) => { const h = holds[i % holds.length]; x.brain.task = { type: 'hold', pos: (h?.pos || x.pos).clone(), look: B.pos.clone().add(_g1.set(rand(-8, 8), 1.5, rand(-8, 8))) }; });
    g.noise(a, B.pos, 30);
  }
  explodeBomb() {
    const g = this.g, B = this.bomb;
    B.exploded = true;
    g.c4Fx(B.pos);
    for (const a of g.actors) {
      if (!a.alive) continue;
      const d = a.pos.distanceTo(B.pos);
      const dmg = 500 * Math.exp(-(d * d) / (2 * 8.5 * 8.5));
      if (dmg > 1) g.applyDamage(a, null, dmg, 'chest', { armorPen: 0.85, type: 'c4', name: 'C4' }, _g2.subVectors(a.pos, B.pos).normalize(), a.pos, false);
    }
    if (this.bombMesh) this.bombMesh.visible = false;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
      window.RoundReplay.recordEvent({
        eventId: 'c4_explode_' + this.round,
        type: 'c4_explode',
        absTime: g.time,
        matchGen: g.matchGen || 1,
        round: this.round || 1,
        half: this._halftimeDone ? 2 : 1,
        pos: B.pos,
        site: B.site || '',
        visibleToTeams: ['CT', 'T'],
      });
    }
    this.endRound('T', 'bomb');
  }
  clearBomb() {
    if (this.bombMesh) { this.g.scene.remove(this.bombMesh); disposeObj(this.bombMesh); }
    this.bombMesh = null; this.bombLight = null; this.bomb = null;
  }
  endRound(winner, reason) {
    const g = this.g;
    if (this.phase !== 'live') return;
    this.phase = 'post'; this.t = 5.5;
    if (reason === 'defuse' && this.bomb?.defused && this.bomb.defuser) {
      if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.recordEvent === 'function') {
        window.RoundReplay.recordEvent({
          eventId: 'c4_defuse_' + this.round,
          type: 'c4_defuse',
          absTime: g.time,
          matchGen: g.matchGen || 1,
          round: this.round || 1,
          half: this._halftimeDone ? 2 : 1,
          actorId: this.bomb.defuser.id,
          actorName: this.bomb.defuser.name,
          team: this.bomb.defuser.team,
          pos: this.bomb.pos,
          site: this.bomb.site || '',
          visibleToTeams: ['CT', 'T'],
        });
      }
      if (KillcamMVP.clutchDefuse(this.bomb.remainingAtDefuse)) {
        const actor = this.bomb.defuser;
        const medal = { t: 'medal', a: actor.id, type: 'clutch_defuse', remaining: this.bomb.remainingAtDefuse,
          matchId: g.matchId, round: this.round, eventId: ++g.combatSeq };
        if (actor === g.player) KillcamMVP.confirmDefuse(medal);
        if (actor.remote) g.emit(medal);
        if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.onDefuse === 'function') {
          const defRes = window.AchievementsV9.onDefuse({
            game: g,
            matchId: g.matchId,
            round: this.round,
            eventId: medal.eventId,
            modeId: this.id,
            actor,
            actorId: actor.id,
            isLocalPlayer: actor === g.player && !g.spectatorOnly,
            remainingSec: this.bomb.remainingAtDefuse,
            isSpectator: !!g.spectatorOnly,
            isTestFire: !!g.isTestFire,
          });
          if (!g.client && actor.remote && defRes && defRes.allowed && defRes.achievements && defRes.achievements.length && g.net && g.net.host && typeof g.net.tell === 'function') {
            g.net.tell(actor, {
              t: 'ach_v9',
              eid: 'defuse_' + medal.eventId,
              matchId: g.matchId || ('m_' + (g.matchGen || 1)),
              round: this.round,
              modeId: this.id,
              actorId: actor.id,
              awards: defRes.achievements.map((a) => a.id),
              dogtagBadges: [],
            });
          }
        }
      }
    }
    this.score[winner]++;
    const bombPlanted = !!(this.bomb && this.bomb.planted);
    if (typeof QolTactics !== 'undefined' && typeof QolTactics.settleRoundEconomy === 'function') {
      const econ = QolTactics.settleRoundEconomy({
        winner,
        reason,
        bombPlanted,
        lossStreak: this.lossStreak,
        moneyCap: 16000,
      });
      this.lossStreak = { CT: econ.nextLossStreak.CT, T: econ.nextLossStreak.T };
      for (const a of g.actors) {
        a.money = econ.nextMoneyFor(a.money, a.team, a.alive);
      }
    } else {
      const loser = winner === 'CT' ? 'T' : 'CT';
      const bonus = reason === 'bomb' || reason === 'defuse' ? 3500 : 3250;
      const lossPay = Math.min(3400, 1400 + 500 * this.lossStreak[loser]);
      this.lossStreak[winner] = Math.max(0, this.lossStreak[winner] - 1); this.lossStreak[loser] = Math.min(4, this.lossStreak[loser] + 1);
      for (const a of g.actors) {
        if (a.team === winner) a.money += bonus;
        else a.money += (reason === 'time' && a.alive) ? 0 : lossPay + (a.team === 'T' && bombPlanted ? 800 : 0);
        a.money = Math.min(16000, a.money);
      }
    }
    // 严格比较器：保证安包/拆弹 mvpFlag 不受遍历顺序覆盖，平手按回合击杀与总伤害决出
    let mvp = null;
    for (const a of g.actors) {
      if (a.team !== winner) continue;
      if (!mvp) { mvp = a; continue; }
      const aObj = !!(a.mvpFlag && (reason === 'bomb' || reason === 'defuse'));
      const mObj = !!(mvp.mvpFlag && (reason === 'bomb' || reason === 'defuse'));
      if (aObj !== mObj) {
        if (aObj) mvp = a;
      } else if (!!a.mvpFlag !== !!mvp.mvpFlag) {
        if (a.mvpFlag) mvp = a;
      } else if ((a.roundKills || 0) !== (mvp.roundKills || 0)) {
        if ((a.roundKills || 0) > (mvp.roundKills || 0)) mvp = a;
      } else if ((a.damageDealt || 0) > (mvp.damageDealt || 0)) {
        mvp = a;
      }
    }
    if (mvp) mvp.mvp++;
    for (const a of g.actors) a.mvpFlag = false;
    // C05: 回合结束立即恢复动态涂装至默认状态（同步广播给所有客户端）
    if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.resetRoundReactive === 'function') {
      CosmeticsV9.resetRoundReactive();
    }
    if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') {
      Skins.setReactiveStage(0);
    }
    if (!g.client && g.net && g.net.host) {
      g.emit({ t: 'reactive_stage', reset: 1, rd: this.round });
    }
    // R01 (#12): 记录本回合胜负节点并向非房主下发权限过滤后的紧凑回合时间轴摘要
    const roundHalfNum = this._halftimeDone ? 2 : 1;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.endRound === 'function') {
      window.RoundReplay.endRound({
        matchGen: g.matchGen || 1,
        round: this.round,
        half: roundHalfNum,
        winner,
        reason,
        mvpId: mvp ? mvp.id : '',
        mvpName: mvp ? mvp.name : '',
        score: { CT: this.score.CT, T: this.score.T },
        absTime: g.time || 0,
      });
    }
    if (!g.client && g.net && g.net.host && typeof g.net.broadcastRoundReplayEnd === 'function') {
      g.net.broadcastRoundReplayEnd({
        matchGen: g.matchGen || 1,
        round: this.round,
        half: roundHalfNum,
      });
    }
    // R04 (#13): 残局 1v3+「一夫当关」与最后生还者「绝境翻盘」回合结束判定（房主与远端加入者各得自己的）
    if (!g.client && typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.onRoundEnd === 'function') {
      const reRes = window.AchievementsV9.onRoundEnd({
        game: g,
        matchId: g.matchId,
        round: this.round,
        modeId: this.id,
        winner,
        reason,
        actors: g.actors,
        localPlayerId: g.player ? g.player.id : '',
        isSpectator: !!g.spectatorOnly,
        isTestFire: !!g.isTestFire,
      });
      if (reRes && reRes.localEarned && reRes.localEarned.length && typeof HUD !== 'undefined' && typeof HUD.onAchievement === 'function') {
        HUD.onAchievement({
          matchId: g.matchId || ('m_' + (g.matchGen || 1)),
          round: this.round || 0,
          type: reRes.localEarned[0].id,
          id: reRes.localEarned[0].id,
          title: reRes.combinedDisplay || reRes.localEarned.map((m) => m.name).join(' · '),
          desc: reRes.localEarned[0].desc,
          subtitle: reRes.localEarned[0].desc,
          color: reRes.localEarned[0].color,
          tier: Math.max(...reRes.localEarned.map((m) => m.tier || 2)),
        });
      }
      if (reRes && reRes.byActor && g.net && g.net.host && typeof g.net.tell === 'function') {
        for (const [aidStr, info] of Object.entries(reRes.byActor)) {
          const targetActor = g.actors.find((x) => x && String(x.id) === String(aidStr));
          if (!targetActor || !targetActor.remote || !info || !Array.isArray(info.achievements) || !info.achievements.length) continue;
          g.net.tell(targetActor, {
            t: 'ach_v9',
            eid: 'roundend_' + this.round + '_' + targetActor.id,
            matchId: g.matchId || ('m_' + (g.matchGen || 1)),
            round: this.round,
            modeId: this.id,
            actorId: targetActor.id,
            awards: info.achievements.map((m) => m.id),
            combinedDisplay: info.combinedLabel || '',
            dogtagBadges: [],
          });
        }
      }
    }
    // T01 (#27): 若启用回防训练编辑器，使用引爆前快照的拆弹进度与真实 reason 精确计算提前/超时秒数
    if (this.id === 'retake' && typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.isTrainingMode === 'function' && window.RetakeEditor.isTrainingMode(g)) {
      const playerSide = (g.player && g.player.team) || 'CT';
      const wonByPlayer = winner === playerSide;
      const isBombExplode = reason === 'bomb' || reason === 'explode' || reason === 'exploded' || reason === 'bomb_exploded' || reason === 'detonated';
      const snapHasKit = (isBombExplode && this.bomb && this.bomb.preDetonateHasKit != null)
        ? Boolean(this.bomb.preDetonateHasKit)
        : (playerSide === 'CT'
          ? !!(g.player && g.player.inv && g.player.inv.defuser)
          : !!(typeof window.RetakeEditor.getConfig === 'function' && window.RetakeEditor.getConfig().hasDefuseKit));
      const defuseRequiredSec = snapHasKit ? 5 : 10;
      const defuseProgressSec = isBombExplode && this.bomb && this.bomb.preDetonateDefuseProgress != null
        ? Number(this.bomb.preDetonateDefuseProgress) || 0
        : ((this.bomb && this.bomb.defuseT) || 0);
      const bombTimeLeftSec = reason === 'defuse' && this.bomb && this.bomb.remainingAtDefuse != null
        ? this.bomb.remainingAtDefuse
        : (this.bomb ? Math.max(0, this.bomb.timer || 0) : 0);
      const outcome = typeof window.RetakeEditor.evaluateRoundOutcome === 'function'
        ? window.RetakeEditor.evaluateRoundOutcome({
          won: wonByPlayer,
          reason,
          bombTimeLeftSec,
          defuseRequiredSec,
          defuseProgressSec,
          hasDefuseKit: snapHasKit,
          playerSide,
          site: this.tSite || (this.bomb && this.bomb.site) || 'A',
        })
        : null;
      g.lastRetakeOutcome = outcome;
    }
    const why = { elim: '全歼敌方', time: '时间耗尽', bomb: '目标已摧毁', defuse: '炸弹已拆除' }[reason];
    g.center([winner === 'CT' ? '反恐精英获胜' : '恐怖分子获胜', winner === 'CT' ? 'win-ct' : 'win-t', 5, `${why}${mvp ? ' · 本局 MVP：' + mvp.name : ''}`]);
    g.sound2d((a) => [winner === a.team ? 'round_win' : 'round_lose', 0.55]);
    g.noFire = false;
  }
  finish() {
    const g = this.g;
    if (this.phase === 'over') return;
    this.phase = 'over'; g.over = true; g.frozen = true; g.noFire = true;
    const w = this.score.CT > this.score.T ? 'CT' : 'T';
    g.center((P) => [P.team === w ? '胜利！' : '失败', w === 'CT' ? 'win-ct' : 'win-t', 9, `${w === 'CT' ? '反恐精英' : '恐怖分子'} ${this.score[w]} : ${this.score[w === 'CT' ? 'T' : 'CT']}`]);
    g.sound2d((a) => [a.team === w ? 'round_win' : 'round_lose', 0.6]);
    g.archiveMatch();
  }
  onKill(v, k) { void v; void k; }
  dispose() { this.clearBomb(); }
}

// ======================================================================
//  模式：2v2 搭档 Wingman（单包点锁定 · 紧凑出生点 · 90s 快节奏）
// ======================================================================
class ModeWingman extends ModeComp {
  constructor(g) {
    super(g);
    this.id = 'wingman';
    this.title = '2v2 搭档';
    const rawRtw = g && g.opts && g.opts.roundsToWin != null && g.opts.roundsToWin !== '' ? Number(g.opts.roundsToWin) : NaN;
    this.toWin = Number.isFinite(rawRtw) && rawRtw >= 1 ? clamp(Math.round(rawRtw), 1, 30) : 9;
    this.half = Math.max(1, this.toWin - 1);
    this.roundTime = 90;
    this.freezeTime = 6;
    this.buyWindow = 16;
    this.lockedSite = (g.map && g.map.wingmanSite) || 'A';
  }
  setup() {
    const g = this.g;
    const o = g.opts || {};
    const customAsym = !!o.allVsAi || (o.ctSize != null && o.tSize != null && Number(o.ctSize) !== Number(o.tSize));
    for (const team of ['CT', 'T']) {
      const n = customAsym ? g.getTeamSize(team, 2) : 2;
      const cnt = Math.max(0, n - g.humans(team));
      for (let i = 0; i < cnt; i++) g.createActor(team, true, g.botName(team, i));
    }
    const startMoney = g.getStartMoney();
    for (const a of g.actors) { a.money = startMoney; a.stripForNewGame(); }
    this.startRound();
  }
  getSpawns(team) {
    const map = this.g.map;
    if (map && map.wingmanSpawns && map.wingmanSpawns[team] && map.wingmanSpawns[team].length) {
      return map.wingmanSpawns[team];
    }
    return super.getSpawns(team);
  }
  inBuyZone(team, pos) {
    const map = this.g.map;
    if (map && map.wingmanBuyZones && map.wingmanBuyZones[team]) {
      const z = map.wingmanBuyZones[team];
      return pos.x >= z.min[0] && pos.x <= z.max[0] && pos.z >= z.min[1] && pos.z <= z.max[1];
    }
    return super.inBuyZone(team, pos);
  }
}

// ======================================================================
//  模式：残局回防（已下包 40s 攻防 · 即时配装 · 先赢 7 局）
// ======================================================================
class ModeRetake extends ModeComp {
  constructor(g) {
    super(g);
    this.id = 'retake';
    this.title = '残局回防';
    this.infiniteMoney = false;
    this.showMoney = false;
    this.spectateAllowed = true;
    this.toWin = 7;
    this.half = 6;
    const rawRtw = g && g.opts && g.opts.roundsToWin != null && g.opts.roundsToWin !== '' ? Number(g.opts.roundsToWin) : NaN;
    if (Number.isFinite(rawRtw) && rawRtw >= 1) {
      this.toWin = clamp(Math.round(rawRtw), 1, 30);
      this.half = Math.max(1, this.toWin - 1);
    }
    this.freezeTime = 3;
    this.buyWindow = 0;
    this.roundTime = 45;
  }
  canBuy() { return false; }
  buyTimeLeft() { return 0; }
  canPlant() { return false; }

  safeSpot(base, fallback, used) {
    const g = this.g;
    const ok = (p) => {
      if (!p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) return false;
      if (g.world.overlapHull(p.x, p.y, p.z, PHYS.hullHalf, PHYS.standH)) return false;
      for (const u of used) if (u.distanceTo(p) < 1.25) return false;
      return true;
    };
    const p0 = this.snap(base, fallback);
    if (ok(p0)) { used.push(p0.clone()); return p0; }
    const rings = [[1.4, 0], [-1.4, 0], [0, 1.4], [0, -1.4], [1.6, 1.6], [-1.6, 1.6], [1.6, -1.6], [-1.6, -1.6], [2.6, 0], [-2.6, 0], [0, 2.6], [0, -2.6]];
    for (const [ox, oz] of rings) {
      const cand = this.snap(new THREE.Vector3(base.x + ox, base.y, base.z + oz), fallback);
      if (ok(cand)) { used.push(cand.clone()); return cand; }
    }
    const fb = this.snap(fallback, fallback);
    used.push(fb.clone());
    return fb;
  }

  // CT 回防出生校验：保证与所有 T 出生点距离 >= 10m 且冻结期内无直视通视（防开局直视秒杀）
  safeSpotCT(ctBases, fallbackPool, usedCT, tPositions) {
    const g = this.g;
    const isValid = (p, requireNoLOS) => {
      if (!p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) return false;
      if (g.world.overlapHull(p.x, p.y, p.z, PHYS.hullHalf, PHYS.standH)) return false;
      for (const u of usedCT) if (u.distanceTo(p) < 1.25) return false;
      for (const tp of tPositions) {
        if (p.distanceTo(tp) < 10.0) return false;
        if (requireNoLOS && g.world.clear(p.x, p.y + PHYS.standEye, p.z, tp.x, tp.y + PHYS.standEye, tp.z)) return false;
      }
      return true;
    };
    const rings = [[0, 0], [1.4, 0], [-1.4, 0], [0, 1.4], [0, -1.4], [2.2, 2.2], [-2.2, -2.2]];
    const allBases = ctBases.concat(fallbackPool || []);
    // 第一遍：严格满足 >= 10m 且无直视 LOS
    for (const base of allBases) {
      for (const [ox, oz] of rings) {
        const cand = this.snap(new THREE.Vector3(base.x + ox, base.y, base.z + oz), base);
        if (isValid(cand, true)) { usedCT.push(cand.clone()); return cand; }
      }
    }
    // 第二遍：极端几何保底（满足 >= 10m）
    for (const base of allBases) {
      for (const [ox, oz] of rings) {
        const cand = this.snap(new THREE.Vector3(base.x + ox, base.y, base.z + oz), base);
        if (isValid(cand, false)) { usedCT.push(cand.clone()); return cand; }
      }
    }
    const fb = this.safeSpot(allBases[allBases.length - 1] || new THREE.Vector3(), allBases[0] || new THREE.Vector3(), usedCT);
    return fb;
  }

  giveRetakeLoadout(a, idx, awpFlag) {
    const g = this.g;
    const hr = ((this.round - 1) % this.half) + 1;
    a.stripForNewGame();
    if (this.sameLoadout) {
      if ((this.sameLoadout.kitVersion === 2 || this.sameLoadout.extendedKits || this.sameLoadout.extended || this.sameLoadout.infiniteNades) && typeof ModesV9 !== 'undefined' && typeof ModesV9.equipExtendedSameLoadout === 'function') {
        ModesV9.equipExtendedSameLoadout(a, this.sameLoadout);
      } else {
        SameLoadout.equip(a, this.sameLoadout);
      }
      a.inv.defuser = a.team === 'CT' && (hr !== 1 || a.isPlayer || idx % 2 === 0);
      return;
    }
    a.inv.nades = emptyNades();
    a.inv.c4 = false;
    const nadePool = WEAPONS.molotov ? ['smoke', 'flash', 'he', 'molotov'] : ['smoke', 'flash', 'he'];
    if (hr === 1) {
      a.inv.secondary = new WeaponInst(Math.random() < 0.35 ? 'p250' : (a.team === 'T' ? 'glock' : 'usp'));
      a.armor = 100; a.helmet = false;
      a.inv.nades[pick(['flash', 'smoke', 'he'])] = 1;
      a.inv.defuser = a.team === 'CT' && (a.isPlayer || idx % 2 === 0);
    } else if (hr === 2) {
      const smgs = a.team === 'T'
        ? ['galil', 'mp9', 'p90', 'nova', WEAPONS.xm1014 ? 'xm1014' : 'nova']
        : [WEAPONS.famas ? 'famas' : 'm4a1s', 'mp9', 'p90', 'nova', WEAPONS.xm1014 ? 'xm1014' : 'nova'];
      a.inv.primary = new WeaponInst(pick(smgs));
      a.inv.secondary = new WeaponInst(Math.random() < 0.25 ? 'p250' : (a.team === 'T' ? 'glock' : 'usp'));
      a.armor = 100; a.helmet = true;
      const picked = shuffle(nadePool.slice()).slice(0, Math.random() < 0.5 ? 2 : 1);
      for (const nd of picked) a.inv.nades[nd] = 1;
      a.inv.defuser = a.team === 'CT';
    } else {
      const wantAwp = !awpFlag.v && (idx === 1 || (idx === 0 && Math.random() < 0.22));
      if (wantAwp) {
        awpFlag.v = true;
        a.inv.primary = new WeaponInst('awp');
        a.inv.secondary = new WeaponInst(Math.random() < 0.55 ? 'deagle' : 'p250');
      } else {
        const rifles = a.team === 'T'
          ? ['ak47', 'ak47', WEAPONS.sg553 ? 'sg553' : 'ak47', 'galil']
          : ['m4a4', 'm4a1s', WEAPONS.aug ? 'aug' : 'm4a4', WEAPONS.famas ? 'famas' : 'm4a4'];
        a.inv.primary = new WeaponInst(pick(rifles));
        a.inv.secondary = new WeaponInst(Math.random() < 0.25 ? 'deagle' : Math.random() < 0.4 ? 'p250' : (a.team === 'T' ? 'glock' : 'usp'));
      }
      a.armor = 100; a.helmet = true;
      const picked = shuffle(nadePool.slice()).slice(0, 2);
      for (const nd of picked) a.inv.nades[nd] = 1;
      a.inv.defuser = a.team === 'CT';
    }
    g.applyMutatorLoadout(a, { freeGear: true });
    for (const s of ['primary', 'secondary']) {
      if (a.inv[s]) { a.inv[s].mag = a.inv[s].def.mag; a.inv[s].reserve = a.inv[s].def.reserve; }
    }
  }

  startRound() {
    const g = this.g, map = g.map;
    const wantHalfSwap = (g.opts && g.opts.halftimeSwap !== undefined) ? !!g.opts.halftimeSwap : true;
    const isHalf = wantHalfSwap && !this._halftimeDone && this.round === this.half;
    this.round++;
    if (isHalf) this.halftime();
    if (g.opts?.sameLoadout && !g.client) {
      if ((g.opts.extendedKits || g.opts.infiniteNades) && typeof ModesV9 !== 'undefined' && typeof ModesV9.drawExtendedSameLoadout === 'function') {
        this.sameLoadout = ModesV9.drawExtendedSameLoadout(this, g.opts);
      } else {
        this.sameLoadout = SameLoadout.draw(this);
      }
    }
    g.clearRoundFx();
    g.resetBlackboard();
    g.roundPurchases = [];

    const site = Math.random() < 0.5 ? 'A' : 'B';
    this.tSite = site;
    const s = map.sites[site];
    const pts = map.points || {};

    // 选择包点内干净的 C4 安放位
    let plantPos = this.snap(s.center, s.center);
    if (g.world.overlapHull(plantPos.x, plantPos.y, plantPos.z, 0.35, 1.0)) {
      for (const [ox, oz] of [[1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6], [2.2, 2.2], [-2.2, -2.2]]) {
        const cand = this.snap(new THREE.Vector3(s.center.x + ox, s.center.y, s.center.z + oz), s.center);
        if (!g.world.overlapHull(cand.x, cand.y, cand.z, 0.35, 1.0)) { plantPos = cand; break; }
      }
    }

    // 准备 T 守包点位 & CT 回防进点位
    const tBases = [];
    for (const h of (map.holds && map.holds[site]) || []) tBases.push(h.pos.clone());
    for (const [ox, oz] of [[2.8, 0], [-2.8, 0], [0, 2.8], [0, -2.8], [3.2, 3.2], [-3.2, -3.2]]) {
      tBases.push(new THREE.Vector3(clamp(s.center.x + ox, s.min[0] + 1, s.max[0] - 1), s.center.y, clamp(s.center.z + oz, s.min[1] + 1, s.max[1] - 1)));
    }
    const ctKeys = site === 'A'
      ? ['ct_to_a', 'a_short', 'short', 'long_corner', 'ct_mid', 'mid_doors', 'ct_spawn']
      : ['b_doors', 'b_window', 'ct_mid', 'b_exit', 'lower_tunnel', 'mid_doors', 'ct_spawn'];
    const ctBases = [];
    for (const k of ctKeys) if (pts[k]) ctBases.push(pts[k].clone());
    const ctFallback = map.spawns.CT.map((p) => p.clone());
    if (!ctBases.length) ctBases.push(...ctFallback);
    shuffle(tBases);
    shuffle(ctBases);

    const usedT = [plantPos.clone()], usedCT = [];
    const tPositions = [];
    const lookForT = pts[site === 'A' ? 'ct_to_a' : 'b_doors'] || pts.mid || map.spawns.CT[0] || plantPos;
    const awpT = { v: false }, awpCT = { v: false };
    let ti = 0, ci = 0;

    // 先部署 T 守包位置
    for (const a of g.actors) {
      if (a.team !== 'T') continue;
      a.roundPurchases = [];
      this.giveRetakeLoadout(a, ti, awpT);
      const base = tBases[ti % tBases.length] || s.center;
      const sp = this.safeSpot(base, s.center, usedT);
      tPositions.push(sp.clone());
      const yaw = yawOf(lookForT.x - sp.x, lookForT.z - sp.z);
      a.spawnAt(sp, yaw);
      a.roundKills = 0;
      if (typeof FunModes !== 'undefined' && FunModes.onActorSpawn) FunModes.onActorSpawn(g, a);
      if (a.brain) { a.brain.reset(); a.brain._retakeNadeDone = false; }
      ti++;
    }
    // 再部署 CT 回防位置（严格满足距所有 T >= 10m 且无直视 LOS）
    for (const a of g.actors) {
      if (a.team !== 'CT') continue;
      a.roundPurchases = [];
      this.giveRetakeLoadout(a, ci, awpCT);
      const rotated = ctBases.slice(ci % ctBases.length).concat(ctBases.slice(0, ci % ctBases.length));
      const sp = this.safeSpotCT(rotated, ctFallback, usedCT, tPositions);
      const yaw = yawOf(plantPos.x - sp.x, plantPos.z - sp.z);
      a.spawnAt(sp, yaw);
      a.roundKills = 0;
      if (typeof FunModes !== 'undefined' && FunModes.onActorSpawn) FunModes.onActorSpawn(g, a);
      if (a.brain) { a.brain.reset(); a.brain._retakeNadeDone = false; }
      ci++;
    }

    // 回合开始即在目标包点安放好 C4（40s 倒计时在冻结结束后开始）
    this.bomb = {
      carrier: null, dropped: false, planted: true, pos: plantPos.clone(), yaw: 0,
      timer: C4Clock.duration, defuseT: 0, beepT: 0.4, exploded: false, defused: false, site, _c410Played: false,
    };
    const m = g.bombModel(this.bomb.pos, 0);
    this.bombMesh = m.group; this.bombLight = m.light;

    this.phase = 'freeze'; this.t = this.freezeTime; g.frozen = true; g.noFire = true;
    this.assignRetakeTasks(site);
    HUD.hideDeath(); g.flashAmt = 0; g.deathT = 0;
    // T01 (#27): 必须在显示冻结横幅之前先覆盖应用回防训练编辑器所选的包点/攻守/剩余时间/装备/出生点
    const retakeTraining = !!(typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.isTrainingMode === 'function' && window.RetakeEditor.isTrainingMode(g));
    if (retakeTraining && typeof window.RetakeEditor.buildScenarioInstance === 'function') {
      const cfg = typeof window.RetakeEditor.getConfig === 'function' ? window.RetakeEditor.getConfig() : null;
      const inst = window.RetakeEditor.buildScenarioInstance(cfg, { map: g.map, world: g.world, actors: g.actors });
      if (inst && inst.bomb) {
        this.tSite = inst.site || this.tSite;
        const targetSiteObj = (map && map.sites && map.sites[this.tSite]) || s;
        if (inst.bomb.pos && this.bomb) {
          const bp = this.snap(new THREE.Vector3(inst.bomb.pos.x || 0, inst.bomb.pos.y || 0, inst.bomb.pos.z || 0), targetSiteObj.center);
          this.bomb.pos.copy(bp);
          this.bomb.site = inst.site || this.tSite;
          this.bomb.timer = clamp(Number(inst.bomb.timerSec != null ? inst.bomb.timerSec : inst.timeLeftSec) || 28, 10, 40);
          if (this.bombMesh) this.bombMesh.position.copy(bp);
        }
        const applyLoadout = (actor, lo) => {
          if (!actor || !lo) return;
          actor.stripForNewGame();
          if (lo.primary && typeof WEAPONS !== 'undefined' && WEAPONS[lo.primary]) actor.inv.primary = new WeaponInst(lo.primary);
          if (lo.secondary && typeof WEAPONS !== 'undefined' && WEAPONS[lo.secondary]) actor.inv.secondary = new WeaponInst(lo.secondary);
          actor.armor = lo.armor != null ? lo.armor : 100;
          actor.helmet = lo.helmet !== false;
          actor.inv.defuser = lo.defuser != null
            ? Boolean(lo.defuser)
            : Boolean(lo.hasDefuseKit != null ? lo.hasDefuseKit : (actor.team === 'CT' && inst.hasDefuseKit));
          actor.inv.nades = emptyNades();
          if (Array.isArray(lo.nades)) {
            for (const nk of lo.nades) {
              const k = nk === 'molly' ? 'molotov' : nk;
              if (actor.inv.nades[k] !== undefined) actor.inv.nades[k] = 1;
            }
          } else if (lo.nades && typeof lo.nades === 'object') {
            for (const [nk, cnt] of Object.entries(lo.nades)) {
              const k = nk === 'molly' ? 'molotov' : nk;
              const nVal = Math.max(0, Math.floor(Number(cnt) || 0));
              if (actor.inv.nades[k] !== undefined && nVal > 0) actor.inv.nades[k] = nVal;
            }
          }
          for (const sl of ['primary', 'secondary']) {
            if (actor.inv[sl]) { actor.inv[sl].mag = actor.inv[sl].def.mag; actor.inv[sl].reserve = actor.inv[sl].def.reserve; }
          }
          if (typeof actor.switchTo === 'function') {
            actor.switchTo(actor.inv.primary ? 'primary' : (actor.inv.secondary ? 'secondary' : 'knife'), true);
          } else {
            actor.weapon = actor.inv.primary || actor.inv.secondary || actor.inv.knife || null;
          }
        };
        if (g.player && inst.player) {
          if (inst.player.team && g.player.team !== inst.player.team) {
            g.player.team = inst.player.team;
            g.resetModel(g.player, true);
            if (g.vm) g.vm.setTeam(g.player.team);
          }
          if (typeof g.applyCosmeticLoadoutForActor === 'function') g.applyCosmeticLoadoutForActor(g.player);
          applyLoadout(g.player, inst.player.loadout);
          if (inst.player.pos) {
            const pp = this.snap(new THREE.Vector3(inst.player.pos.x || 0, inst.player.pos.y || 0, inst.player.pos.z || 0), g.player.pos);
            g.player.spawnAt(pp, Number(inst.player.yaw) || 0);
          }
        }
        const bots = g.actors.filter((a) => a.isBot);
        const specBots = Array.isArray(inst.bots) ? inst.bots : [];
        for (let bi = 0; bi < bots.length; bi++) {
          const b = bots[bi];
          const sb = specBots[bi];
          if (!sb) {
            b.alive = false; b.hp = 0;
            if (b.model && b.model.root) b.model.root.visible = false;
            continue;
          }
          if (sb.team && b.team !== sb.team) { b.team = sb.team; g.resetModel(b, true); }
          applyLoadout(b, sb.loadout);
          if (sb.pos) {
            const bp2 = this.snap(new THREE.Vector3(sb.pos.x || 0, sb.pos.y || 0, sb.pos.z || 0), b.pos);
            b.spawnAt(bp2, Number(sb.yaw) || 0);
          }
          if (b.brain) { b.brain.reset(); b.brain._retakeNadeDone = false; }
        }
        this.assignRetakeTasks(this.tSite);
      }
    }
    const displaySite = this.tSite || (this.bomb && this.bomb.site) || site;
    const displayTimer = Math.round((this.bomb && Number.isFinite(this.bomb.timer)) ? this.bomb.timer : C4Clock.duration);
    const last = (wantHalfSwap && !this._halftimeDone && this.round === this.half)
      ? '（换边前最后一局）'
      : ((this.score.CT === this.toWin - 1 || this.score.T === this.toWin - 1) ? '（赛点）' : '');
    if (isHalf) {
      g.center((P) => ['半场换边', P.team === 'T' ? 'win-t' : 'win-ct', 3.0, `攻防互换 · 残局回防第 ${this.round} 回合 (${displaySite}点)`]);
    } else {
      g.center((P) => [
        `残局回防 · 第 ${this.round} 回合 (${displaySite}点)${last}`,
        P.team === 'T' ? 'win-t' : 'win-ct',
        3.2,
        P.team === 'T' ? `C4 已安放在 ${displaySite} 包点 · 守住 ${displayTimer} 秒直至引爆` : `C4 已在 ${displaySite} 包点启动 · ${displayTimer} 秒内回防拆除！`,
      ]);
    }
    if (typeof g._activatePendingTimeout === 'function') g._activatePendingTimeout();
    const halfNum = this._halftimeDone ? 2 : 1;
    if (typeof window !== 'undefined' && window.RoundReplay && typeof window.RoundReplay.beginRound === 'function') {
      window.RoundReplay.beginRound({
        matchGen: g.matchGen || 1,
        round: this.round,
        half: halfNum,
        mapId: (g.map && g.map.id) || (g.opts && g.opts.map) || 'dust',
        startTime: g.time || 0,
        actors: g.actors,
      });
    }
    if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.beginRound === 'function') {
      window.AchievementsV9.beginRound({
        matchId: g.matchId || '',
        round: this.round,
        half: halfNum,
        modeId: this.id,
        isTraining: retakeTraining,
        actors: g.actors,
      });
    }
  }

  assignRetakeTasks(site) {
    const g = this.g, B = this.bomb, map = g.map;
    if (!B) return;
    const cts = g.actors.filter((x) => x.isBot && x.alive && x.team === 'CT').sort((p, q) => p.pos.distanceTo(B.pos) - q.pos.distanceTo(B.pos));
    cts.forEach((x, i) => {
      x.brain.task = (i <= 1 || Math.random() < 0.5)
        ? { type: 'defuse', pos: B.pos.clone(), urgent: i === 0 }
        : { type: 'hold', pos: B.pos.clone().add(_g1.set(rand(-4, 4), 0, rand(-4, 4))), look: B.pos.clone().add(_g1.set(0, 1.2, 0)) };
    });
    const holds = (map.holds && map.holds[site]) || [];
    const entry = (map.points && map.points[site === 'A' ? 'ct_to_a' : 'b_doors']) || B.pos;
    g.actors.filter((x) => x.isBot && x.alive && x.team === 'T').forEach((x, i) => {
      const h = holds.length ? holds[i % holds.length] : null;
      x.brain.task = {
        type: 'hold',
        pos: h ? h.pos.clone() : x.pos.clone(),
        look: (Math.random() < 0.5 ? entry : B.pos).clone().add(_g1.set(rand(-4, 4), 1.4, rand(-4, 4))),
      };
    });
  }

  tick(dt) {
    const g = this.g;
    if (this.phase === 'freeze') {
      if (g.timeoutLeft > 0) {
        g.frozen = true;
        g.noFire = true;
        g.timeoutLeft = Math.max(0, g.timeoutLeft - dt);
        if (g.timeoutLeft <= 0) {
          g.timeoutTeam = '';
          g.center(['战术暂停结束', '', 1.8, '恢复回合倒计时']);
          if (g.net && g.net.host && g.net.forceStateSync) g.net.forceStateSync();
        }
        return;
      }
      this.t -= dt;
      if (this.t <= 0) {
        this.phase = 'live'; this.t = this.roundTime; g.frozen = false; g.noFire = false;
        if (this.bomb) g.playAt('armed', this.bomb.pos, { vol: 0.75, ref: 6 });
        g.sound2d(['round_start', 0.5]);
        g.center(['回防行动！', '', 1.2, `${this.tSite} 包点 C4 倒计时 ${this.bomb ? Math.round(this.bomb.timer) : C4Clock.duration} 秒`]);
        if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.onFreezeEnd === 'function') {
          window.AchievementsV9.onFreezeEnd(g.time || 0);
        }
      }
      return;
    }
    super.tick(dt);
  }

  updateBots(dt) {
    super.updateBots(dt);
    const g = this.g, B = this.bomb;
    if (!B || !B.planted) return;
    for (const a of g.actors) {
      if (!a.isBot || !a.alive || !a.brain || a.brain.target || a.brain.nade || a.brain._retakeNadeDone) continue;
      const d = a.pos.distanceTo(B.pos);
      if (a.team === 'CT' && d > 8 && d < 22) {
        a.brain._retakeNadeDone = true;
        if (a.inv.nades.flash && Math.random() < 0.7) a.brain.planNade('flash', B.pos.clone().add(_g1.set(rand(-2, 2), 1.5, rand(-2, 2))));
        else if (a.inv.nades.smoke && Math.random() < 0.55) a.brain.planNade('smoke', B.pos.clone());
      } else if (a.team === 'T' && d < 16 && B.timer < 28) {
        const nearCT = g.actors.find((o) => o.alive && o.team === 'CT' && o.pos.distanceTo(B.pos) < 18);
        if (nearCT) {
          a.brain._retakeNadeDone = true;
          if (a.inv.nades.molotov && Math.random() < 0.7) a.brain.planNade('molotov', B.pos.clone());
          else if (a.inv.nades.he && Math.random() < 0.55) a.brain.planNade('he', nearCT.pos.clone());
        }
      }
    }
  }
}
