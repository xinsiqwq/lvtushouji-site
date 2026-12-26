'use strict';
// ======================================================================
//  modes-fun.js —— SANDSTORM v5.0 趣味玩法与狂野词条引擎
//    · 异变感染 · 生化危机 (mode: 'zombie')
//    · 刀锋竞技场 (mode: 'knife_arena')
//    · 4 项可混搭狂野词条：nadefest / vampire / bighead / randomgun
// ======================================================================
const FunModes = (() => {
  const MELEE_CYCLE = ['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk'];
  const DEFAULT_PRIMARIES = [
    'ak47', 'm4a4', 'm4a1s', 'aug', 'sg553', 'galil', 'famas',
    'p90', 'mp9', 'vector', 'nova', 'xm1014', 'aa12', 'm249', 'negev',
    'ssg08', 'awp', 'scar20', 'barrett',
  ];
  const DEFAULT_SECONDARIES = ['glock', 'usp', 'p250', 'deagle', 'elite', 'revolver'];
  const ZOMBIE_HEAVY_POOL = ['m249', 'negev', 'aa12', 'xm1014', 'p90', 'barrett', 'scar20', 'vector', 'ak47', 'm4a4'];

  let activeZombie = null;
  let activeKnifeArena = null;

  function availWeapons(list) {
    if (typeof WEAPONS === 'undefined') return [];
    return list.filter((id) => !!WEAPONS[id]);
  }

  function applyZombieModelStyle(actor, isMother) {
    if (!actor || !actor.model || !actor.model.root) return;
    if (typeof Models !== 'undefined' && typeof Models.applyZombieMaterial === 'function') {
      try {
        Models.applyZombieMaterial(actor.model, !!isMother);
        return;
      } catch (e) { /* fallback below */ }
    }
    const baseCol = isMother ? 0xb91c1c : 0x7f1d1d;
    const emiCol = isMother ? 0xff2233 : 0x991b1b;
    const emiInt = isMother ? 0.95 : 0.45;
    actor.model.root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      if (o.userData && o.userData._isWeapon) return;
      if (!o.userData._zombieMatCloned) {
        o.material = Array.isArray(o.material)
          ? o.material.map((m) => m.clone())
          : o.material.clone();
        o.userData._zombieMatCloned = true;
      }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m.color) m.color.setHex(baseCol);
        if (m.emissive) {
          m.emissive.setHex(emiCol);
          m.emissiveIntensity = emiInt;
        }
      }
    });
  }

  function applyHeroModelStyle(actor) {
    if (!actor || !actor.model || !actor.model.root) return;
    if (typeof Models !== 'undefined' && typeof Models.applyHeroMaterial === 'function') {
      try {
        Models.applyHeroMaterial(actor.model);
        return;
      } catch (e) { /* fallback below */ }
    }
    const weaponRoot = actor.model.gunMount || null;
    const isInsideWeapon = (node) => {
      if (!weaponRoot) return false;
      for (let cur = node; cur; cur = cur.parent) {
        if (cur === weaponRoot) return true;
      }
      return false;
    };
    actor.model.root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      if ((o.userData && o.userData._isWeapon) || isInsideWeapon(o)) return;
      if (!o.userData._heroMatCloned) {
        o.material = Array.isArray(o.material)
          ? o.material.map((m) => m.clone())
          : o.material.clone();
        o.userData._heroMatCloned = true;
      }
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m.emissive) {
          m.emissive.setHex(0xf59e0b);
          m.emissiveIntensity = 0.55;
        }
      }
    });
  }

  function buildSupplyCrateMesh() {
    const g = new THREE.Group();
    const crate = new THREE.Mesh(
      new THREE.BoxGeometry(0.92, 0.72, 0.92),
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        metalness: 0.45,
        roughness: 0.35,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.55,
      }),
    );
    crate.position.y = 0.36;
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(0.96, 0.14, 0.96),
      new THREE.MeshBasicMaterial({ color: 0x38e8ff }),
    );
    band.position.y = 0.42;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.42, 24, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    beam.position.y = 12.2;
    const ringGeo = new THREE.RingGeometry(0.85, 1.15, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.75,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    ring.position.y = 0.04;
    g.add(crate, band, beam, ring);
    g.traverse((o) => {
      if (o.material) o.material.userData = Object.assign(o.material.userData || {}, { owned: true });
    });
    g.userData = { crate, beam, ring };
    return g;
  }

  function toVec3(v) {
    if (!v) return new THREE.Vector3();
    if (Array.isArray(v)) return new THREE.Vector3(Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0);
    return new THREE.Vector3(v.x || 0, v.y || 0, v.z || 0);
  }

  // ------------------------------------------------------------------
  //  大头模式 (bighead) 视觉与命中椭球同步
  // ------------------------------------------------------------------
  function applyBigheadVisual(game, actor) {
    if (!actor || !actor.model) return;
    const on = !!(game && game.mut && game.mut.bighead);
    const streak = Math.max(0, actor.bigheadStreak || 0);
    const scale = on ? (2.0 + Math.min(0.6, streak * 0.12)) : 1.0;
    actor.bigheadScale = scale;
    if (actor.model.head) {
      actor.model.head.scale.setScalar(scale);
    }
    if (Array.isArray(actor.model.hitboxes)) {
      for (const hb of actor.model.hitboxes) {
        if (hb.group !== 'head' || !hb.ell || !hb.ell.r) continue;
        if (!hb.ell._baseR) hb.ell._baseR = hb.ell.r.clone();
        hb.ell.r.copy(hb.ell._baseR).multiplyScalar(scale);
      }
    }
  }

  function getBigheadDR(game, victim) {
    if (!game || !game.mut || !game.mut.bighead || !victim) return 1.0;
    const streak = Math.max(0, victim.bigheadStreak || 0);
    return 1 - Math.min(0.24, streak * 0.04);
  }

  // ------------------------------------------------------------------
  //  武器生化击退冲量（霰弹/机枪/巴雷特击退最强）
  // ------------------------------------------------------------------
  function getWeaponKnockback(def) {
    if (!def) return 0.5;
    if (typeof def.zombieKnockback === 'number') return def.zombieKnockback;
    if (def.id === 'barrett') return 3.2;
    if (def.id === 'aa12' || def.id === 'xm1014' || def.id === 'nova') return 1.85;
    if (def.id === 'm249' || def.id === 'negev') return 1.35;
    if (def.id === 'awp' || def.id === 'scar20' || def.id === 'ssg08') return 1.65;
    if (def.id === 'he') return 2.8;
    if (def.type === 'shotgun') return 1.75;
    if (def.type === 'sniper') return 1.5;
    if (def.type === 'rifle') return 0.85;
    if (def.type === 'smg') return 0.62;
    if (def.type === 'pistol') return 0.52;
    if (def.type === 'knife') return 1.9;
    return 0.6;
  }

  function applyZombieKnockback(victim, attacker, def, dir, damage, group) {
    if (!victim || !victim.isZombie || !victim.alive || !dir) return;
    const kb = getWeaponKnockback(def);
    if (kb <= 0) return;
    const rageDamp = victim.zombieRageT > 0 ? 0.52 : 1.0;
    const airMul = victim.onGround ? 1.0 : 1.35;
    const hsMul = group === 'head' ? 1.25 : 1.0;
    const dmgScale = clamp(Math.sqrt(Math.max(8, damage || 20) / 30), 0.55, 2.2);
    const impulse = kb * 2.15 * dmgScale * airMul * hsMul * rageDamp;
    const hx = dir.x || 0, hz = dir.z || 0;
    const hl = Math.hypot(hx, hz) || 1;
    victim.vel.x += (hx / hl) * impulse;
    victim.vel.z += (hz / hl) * impulse;
    victim.vel.y = Math.min(5.2, victim.vel.y + Math.min(2.4, impulse * 0.24));
    if (impulse > 2.2) victim.onGround = false;
    void attacker;
  }

  function randomizeLoadout(game, actor, instant) {
    if (!actor || !actor.alive) return;
    if (game && game.mode && (game.mode.id === 'knife_arena' || game.mode.id === 'parkour')) return;
    if (actor.isZombie || actor.isHero) return;
    const prims = availWeapons(DEFAULT_PRIMARIES);
    const secs = availWeapons(DEFAULT_SECONDARIES);
    if (prims.length) actor.inv.primary = new WeaponInst(pick(prims));
    if (secs.length) actor.inv.secondary = new WeaponInst(pick(secs));
    actor.weapon = null;
    actor.switchTo(actor.inv.primary ? 'primary' : 'secondary', !!instant);
  }

  // ==================================================================
  //  模式 1：异变感染 · 生化危机 (ModeZombie)
  // ==================================================================
  class ModeZombie {
    constructor(g) {
      this.g = g;
      this.id = 'zombie';
      this.title = '异变生化';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = true;
      this.score = { CT: 0, T: 0 }; // CT=人类阵营胜场, T=变异体阵营胜场
      this.round = 0;
      this.toWin = 4;
      this.phase = 'setup'; // 'setup' | 'live' | 'post' | 'over'
      this.setupDur = 12;
      this.roundDur = 150;
      this.t = this.setupDur;
      this._lastCountSec = 12;
      this._infectStartT = 0;

      this._supply = null; // { pos, mesh, active, pulseT }
      this.nextSupplyT = 30;
      this.heroAlerted = false;
    }

    get supply() { return this._supply; }
    set supply(v) { this._supply = v; }
    get supplyDrops() { return (this._supply && this._supply.active) ? [this._supply] : []; }
    triggerZombieRage(a) { return this.triggerRage(a); }

    // 优先于 updateDrops 检查英雄 E 键觉醒，防止靠近掉落枪械时被吞键
    tryHeroTransform() {
      if (this.phase !== 'live') return;
      for (const a of this.g.actors) {
        if (!a || !a.alive || a.disconnected || a.isZombie || a.isHero || !a.canBecomeHero) continue;
        if ((a.isPlayer || a.remote) && a.cmd && a.cmd.usePressed) {
          a.cmd.usePressed = false;
          this.transformHero(a);
        }
      }
    }

    setup() {
      const g = this.g;
      const wantTotal = clamp((g.opts.size || 5) * 2, 6, 12);
      const curHumans = g.actors.filter((a) => !a.isBot).length;
      const needBots = Math.max(0, wantTotal - curHumans);
      for (let i = 0; i < needBots; i++) {
        g.createActor('CT', true, g.botName(i % 2 === 0 ? 'CT' : 'T', i));
      }
      activeZombie = this;
      this.startRound();
    }

    _spawnPoints() {
      const m = this.g.map;
      const pts = [];
      if (m && m.spawns) {
        for (const p of (m.spawns.CT || [])) pts.push(toVec3(p));
        for (const p of (m.spawns.T || [])) pts.push(toVec3(p));
      }
      if (m && Array.isArray(m.zombieHoldSpots)) {
        for (const s of m.zombieHoldSpots) pts.push(toVec3(s.pos || s));
      }
      return pts.length ? pts : [new THREE.Vector3(0, 0, 0)];
    }

    _supplySpots() {
      const m = this.g.map;
      const pts = [];
      if (m && Array.isArray(m.supplyDropSpots) && m.supplyDropSpots.length) {
        for (const s of m.supplyDropSpots) pts.push(toVec3(s.pos || s));
      } else if (m && m.points) {
        for (const p of Object.values(m.points)) if (p) pts.push(toVec3(p));
      }
      return pts.length ? pts : [new THREE.Vector3(0, 0.1, 0)];
    }

    _clearSupply() {
      if (this.supply && this.supply.mesh && this.g && this.g.scene) {
        this.g.scene.remove(this.supply.mesh);
        if (typeof Models !== 'undefined' && Models.disposeObject) Models.disposeObject(this.supply.mesh);
      }
      this.supply = null;
    }

    _equipHuman(a) {
      const g = this.g;
      a.team = 'CT';
      a.isZombie = false;
      a.isMotherZombie = false;
      a.isHero = false;
      a.canBecomeHero = false;
      a.permaDead = false;
      a.zombieRageT = 0;
      a.zombieRageCD = 0;
      a.zombieDmgBuff = 1.0;
      a.maxHp = 100;
      a.stripForNewGame();
      const heavyList = availWeapons(ZOMBIE_HEAVY_POOL);
      const primId = a.isBot
        ? (heavyList.length ? pick(heavyList) : 'p90')
        : (WEAPONS.m249 ? 'm249' : WEAPONS.negev ? 'negev' : WEAPONS.p90 ? 'p90' : 'm4a4');
      a.inv.primary = new WeaponInst(primId);
      const secId = WEAPONS.deagle ? 'deagle' : 'usp';
      a.inv.secondary = new WeaponInst(secId);
      a.inv.nades.he = 1;
      if (WEAPONS.molotov) a.inv.nades.molotov = 1;
      a.armor = 100;
      a.helmet = true;
      g.applyMutatorLoadout(a, { freeGear: true });
      // 生化模式人类弹药充沛
      if (a.inv.primary) a.inv.primary.reserve = Math.max(a.inv.primary.reserve, a.inv.primary.def.mag * 4);
      if (a.inv.secondary) a.inv.secondary.reserve = Math.max(a.inv.secondary.reserve, a.inv.secondary.def.mag * 4);
    }

    startRound() {
      const g = this.g;
      this.round++;
      g.clearRoundFx();
      g.resetBlackboard();
      this._clearSupply();
      if (g.world && typeof g.world.resetBreakables === 'function') g.world.resetBreakables();

      const spots = shuffle(this._spawnPoints().slice());
      for (let i = 0; i < g.actors.length; i++) {
        const a = g.actors[i];
        this._equipHuman(a);
        const sp = spots[i % spots.length] || new THREE.Vector3();
        g.resetModel(a, true);
        a.spawnAt(sp, yawOf(-sp.x, -sp.z));
        a.maxHp = 100;
        a.hp = 100;
        a.spawnTime = g.time;
        a.roundKills = 0;
        if (a.brain) a.brain.reset();
        onActorSpawn(g, a);
      }
      if (g.vm) g.vm.setTeam('CT');
      if (typeof HUD !== 'undefined' && HUD.hideDeath) HUD.hideDeath();
      g.flashAmt = 0;
      g.deathT = 0;
      g.frozen = false;
      g.noFire = false;

      this.phase = 'setup';
      this.t = this.setupDur;
      this._lastCountSec = this.setupDur;
      this.nextSupplyT = 28;
      this.heroAlerted = false;

      g.center([
        `异变感染 · 第 ${this.round} 回合`,
        'win-ct',
        3.5,
        `${this.setupDur} 秒安全布防！按 B 免费换重火力，抢占高台与断桥`,
      ]);
      g.sound2d(['round_start', 0.55]);
    }

    infectActor(v, att, isMother) {
      const g = this.g;
      if (!v || v.isZombie) return;
      const aliveHumans = g.actors.filter((a) => a.alive && !a.isZombie && !a.disconnected).length;
      const motherHp = clamp(3500 + aliveHumans * 220, 3500, 5500);
      const hp = isMother ? motherHp : 2200;

      v.team = 'T';
      v.isZombie = true;
      v.isMotherZombie = !!isMother;
      v.isHero = false;
      v.canBecomeHero = false;
      v.permaDead = false;
      v.maxHp = hp;
      v.hp = hp;
      v.armor = 0;
      v.helmet = false;
      v.zombieRageT = 0;
      v.zombieRageCD = 0;
      v.zombieDmgBuff = 1.0;
      v.inv.primary = null;
      v.inv.secondary = null;
      v.inv.zeus = null;
      v.inv.nades = emptyNades();
      v.inv.c4 = false;
      const clawId = (typeof WEAPONS !== 'undefined' && WEAPONS.zombie_claws) ? 'zombie_claws' : 'knife';
      v.inv.knife = new WeaponInst(clawId);
      v.weapon = null;
      v.switchTo('knife', true);

      g.resetModel(v, true);
      applyZombieModelStyle(v, isMother);
      if (v.isPlayer && g.vm) g.vm.setTeam('T');
      applyBigheadVisual(g, v);

      // 感染音效与视觉反馈
      g.playAt(Sound && Sound.has && Sound.has('zombie_roar') ? 'zombie_roar' : 'explode', v.pos, { vol: 0.9, ref: 6, maxDist: 45, net: false });
      if (typeof Effects !== 'undefined' && Effects.blood) {
        Effects.blood(v.eyePos(new THREE.Vector3()), new THREE.Vector3(0, 1, 0), true);
      }

      if (att && att !== v) {
        att.kills = (att.kills || 0) + 1;
        att.roundKills = (att.roundKills || 0) + 1;
        if (typeof HUD !== 'undefined' && HUD.killfeed) {
          HUD.killfeed({
            killer: att,
            victim: v,
            weapon: '生化感染',
            hs: false,
            mine: att.isPlayer || v.isPlayer,
          });
        }
        if (att.isPlayer && typeof Contracts !== 'undefined' && Contracts.onKill) {
          Contracts.onKill({
            weaponId: 'zombie_claws',
            hs: false,
            modeId: 'zombie',
            isZombieMode: true,
            killerIsZombie: true,
            victimIsZombie: false,
            isMelee: true,
          });
        }
      }

      if (v.isPlayer) {
        g.center([
          isMother ? '你变异成了【赤岩母体】！' : '你已被感染为异变体！',
          'win-t',
          3.2,
          `生命 ${hp} HP · 高速移动 · 按 G 触发 4 秒【嗜血暴走】`,
        ]);
      }

      g.emit({
        t: 'zombie_infect',
        v: v.id,
        k: att ? att.id : 0,
        mother: isMother ? 1 : 0,
        hp,
      });
    }

    triggerRage(a) {
      if (!a || !a.alive || !a.isZombie) return false;
      if ((a.zombieRageCD || 0) > 0 || (a.zombieRageT || 0) > 0) return false;
      a.zombieRageT = 4.0;
      a.zombieRageCD = 14.0;
      const g = this.g;
      g.playAt(Sound && Sound.has && Sound.has('zombie_roar') ? 'zombie_roar' : 'round_start', a.pos, { vol: 1.0, ref: 6, maxDist: 42 });
      if (a.isPlayer) {
        g.shake = Math.max(g.shake, 0.35);
        g.center(['嗜血暴走激活！', 'win-t', 1.6, '移速大幅提升 + 35% 减伤（持续 4 秒）']);
      }
      g.emit({ t: 'zombie_rage', a: a.id });
      return true;
    }

    transformHero(a) {
      const g = this.g;
      if (!a || !a.alive || a.isZombie || a.isHero || !a.canBecomeHero) return false;
      a.isHero = true;
      a.canBecomeHero = false;
      a.maxHp = 1500;
      a.hp = 1500;
      a.armor = 200;
      a.helmet = true;
      a.zombieDmgBuff = 1.5;
      const katanaId = (typeof WEAPONS !== 'undefined' && WEAPONS.katana) ? 'katana' : 'karambit';
      a.inv.knife = new WeaponInst(katanaId);
      a.overrideSkin = 'gold';
      a.weapon = null;
      a.switchTo('knife', true);
      applyHeroModelStyle(a);

      g.playAt('level_up', a.pos, { vol: 0.9, ref: 8 });
      g.center([
        `${a.name} 觉醒为【终极特勤剑圣】！`,
        'win-ct',
        3.5,
        '1500 HP · 赤霄唐横刀巨额顺劈斩杀 · 正面决战尸潮！',
      ]);
      if (typeof KillcamMVP !== 'undefined' && KillcamMVP.emitMedal && a.isPlayer) {
        KillcamMVP.emitMedal('zombie_hero', '终极特勤剑圣', '拔刀决战异变尸潮', '#f59e0b');
      }
      g.emit({ t: 'zombie_hero', a: a.id });
      return true;
    }

    spawnSupplyDrop() {
      const g = this.g;
      this._clearSupply();
      const spots = this._supplySpots();
      const pos = pick(spots).clone();
      const mesh = buildSupplyCrateMesh();
      mesh.position.copy(pos);
      g.scene.add(mesh);
      this.supply = { pos, mesh, active: true, pulseT: 0 };
      g.center(['空投重火补给箱已降落！', 'win-ct', 3.0, '人类拾取可补满弹药/高爆雷并获得 1.35× 增伤士气']);
      g.sound2d(['ping', 0.65]);
      g.emit({ t: 'zombie_supply', active: 1, p: [Math.round(pos.x * 100) / 100, Math.round(pos.y * 100) / 100, Math.round(pos.z * 100) / 100] });
    }

    pickupSupply(a) {
      const g = this.g;
      if (!this.supply || !this.supply.active || !a || !a.alive || a.isZombie) return;
      this._clearSupply();
      for (const s of ['primary', 'secondary']) {
        if (a.inv[s]) {
          a.inv[s].mag = a.inv[s].def.mag;
          a.inv[s].reserve = Math.max(a.inv[s].reserve, a.inv[s].def.mag * 5);
        }
      }
      a.inv.nades.he = Math.max(a.inv.nades.he || 0, 1);
      if (WEAPONS.molotov) a.inv.nades.molotov = Math.max(a.inv.nades.molotov || 0, 1);
      a.hp = Math.min(a.maxHp || 100, a.hp + 40);
      a.armor = Math.max(a.armor, 100);
      a.helmet = true;
      a.zombieDmgBuff = Math.max(a.zombieDmgBuff || 1.0, 1.35);

      a.sfx('level_up', 0.65);
      g.center((P) => P === a
        ? ['拾取空投军火箱！', 'win-ct', 2.4, '弹药与高爆雷已补满 · 火力增伤 1.35×']
        : [`${a.name} 夺得了空投补给箱`, 'win-ct', 2.0]);
      g.emit({ t: 'zombie_supply', active: 0, by: a.id });
    }

    _beginInfection() {
      const g = this.g;
      this.phase = 'live';
      this.t = this.roundDur;
      this._infectStartT = g.time;
      const alive = g.actors.filter((a) => a.alive && !a.disconnected);
      if (!alive.length) return;
      const motherCount = alive.length >= 7 ? 2 : 1;
      const pool = shuffle(alive.slice());
      const chosen = pool.slice(0, Math.min(motherCount, Math.max(1, alive.length - 1)));
      const humans = alive.filter((a) => !chosen.includes(a));
      let hx = 0, hz = 0;
      if (humans.length) {
        for (const h of humans) { hx += h.pos.x; hz += h.pos.z; }
        hx /= humans.length; hz /= humans.length;
      }
      const spawns = this._spawnPoints();
      for (const z of chosen) {
        this.infectActor(z, null, true);
        // 1.5 秒母体苏醒咆哮前摇，防止扎堆布防的人类在 0.1 秒内被原地瞬杀
        z.nextFire = Math.max(z.nextFire || 0, g.time + 1.5);
        // 若 AI 母体恰好刷在多名人类身边，转移至远离人类重心的安全点发动追击
        if (z.isBot && humans.length >= 2 && spawns.length) {
          let nearHumans = 0;
          for (const h of humans) if (h.pos.distanceTo(z.pos) < 7.0) nearHumans++;
          if (nearHumans >= 2) {
            let far = spawns[0], bestD = -1;
            for (const sp of spawns) {
              const d = Math.hypot(sp.x - hx, sp.z - hz);
              if (d > bestD) { bestD = d; far = sp; }
            }
            z.pos.copy(far); z.prevPos.copy(far); z.renderPos.copy(far);
            z.yaw = yawOf(hx - far.x, hz - far.z);
          }
        }
      }
      const names = chosen.map((z) => z.name).join('、');
      g.center([
        '异变爆发！母体已苏醒',
        'win-t',
        3.5,
        `${names} 化为赤岩异变母体 · 人类坚守至倒计时结束！`,
      ]);
      g.sound2d(['c4_10s', 0.65]);
    }

    canBuy(a) {
      return !!(a && a.alive && !a.isZombie && !a.isHero && (this.phase === 'setup' || this.phase === 'live'));
    }

    timeLeft() {
      return Math.max(0, this.t);
    }

    tick(dt) {
      const g = this.g;
      if (this.phase === 'over') return;
      if (this.phase === 'post') {
        this.t -= dt;
        if (this.t <= 0) {
          if (this.score.CT >= this.toWin || this.score.T >= this.toWin) this.finish();
          else this.startRound();
        }
        return;
      }

      if (this.phase === 'setup') {
        this.t -= dt;
        const sec = Math.ceil(this.t);
        if (sec <= 5 && sec > 0 && sec !== this._lastCountSec) {
          this._lastCountSec = sec;
          g.sound2d(['challenge_tick', 0.5]);
        }
        if (this.t <= 0) this._beginInfection();
        return;
      }

      // live 阶段
      this.t -= dt;
      this.nextSupplyT -= dt;
      if (this.nextSupplyT <= 0 && !this.supply) {
        this.nextSupplyT = 46;
        this.spawnSupplyDrop();
      }

      // 空投箱旋转与拾取
      if (this.supply && this.supply.active) {
        this.supply.pulseT += dt;
        if (this.supply.mesh) {
          const ud = this.supply.mesh.userData;
          if (ud && ud.crate) ud.crate.rotation.y += dt * 1.1;
          if (ud && ud.ring) {
            const sc = 1 + Math.sin(this.supply.pulseT * 5) * 0.14;
            ud.ring.scale.set(sc, sc, 1);
          }
        }
        for (const a of g.actors) {
          if (!a.alive || a.isZombie || a.disconnected) continue;
          if (a.pos.distanceTo(this.supply.pos) <= 2.1) {
            this.pickupSupply(a);
            break;
          }
        }
      }

      // 变异体暴走冷却、脱离战斗回血、死亡复活 & 人类英雄觉醒检测
      const aliveHumans = [];
      let aliveZombies = 0;
      let respawningZombies = 0;

      for (const a of g.actors) {
        if (a.disconnected) continue;
        if (a.isZombie) {
          if (a.alive) {
            aliveZombies++;
            if (a.zombieRageT > 0) a.zombieRageT = Math.max(0, a.zombieRageT - dt);
            if (a.zombieRageCD > 0) a.zombieRageCD = Math.max(0, a.zombieRageCD - dt);
            // 脱战 4.5s 自动缓慢回血
            if (g.time - (a.lastHitTime || -9) > 4.5 && a.hp < (a.maxHp || 2200)) {
              a.hp = Math.min(a.maxHp || 2200, a.hp + 120 * dt);
            }
            // G 键或机器人 skillPressed 触发暴走
            if (a.isPlayer && typeof Input !== 'undefined' && Input.wasPressed && Input.wasPressed('KeyG')) {
              this.triggerRage(a);
            } else if (a.cmd && (a.cmd.skillPressed || a.cmd.drop)) {
              a.cmd.skillPressed = false;
              a.cmd.drop = false;
              this.triggerRage(a);
            }
          } else if (!a.permaDead && a.respawnAt) {
            respawningZombies++;
            if (g.time >= a.respawnAt) {
              a.respawnAt = 0;
              const sp = pick(this._spawnPoints());
              a.spawnAt(sp, yawOf(-sp.x, -sp.z));
              a.maxHp = a.isMotherZombie ? 3000 : 2000;
              a.hp = a.maxHp;
              a.armor = 0;
              a.helmet = false;
              applyZombieModelStyle(a, a.isMotherZombie);
              applyBigheadVisual(g, a);
              if (a.isPlayer && typeof HUD !== 'undefined' && HUD.hideDeath) HUD.hideDeath();
            }
          }
        } else if (a.alive) {
          aliveHumans.push(a);
        }
      }

      // 最后 1~2 名人类觉醒剑圣提示
      const heroThreshold = g.actors.length >= 7 ? 2 : 1;
      if (aliveHumans.length > 0 && aliveHumans.length <= heroThreshold) {
        for (const h of aliveHumans) {
          if (!h.isHero) {
            h.canBecomeHero = true;
            if (h.isPlayer && h.cmd && h.cmd.usePressed) {
              this.transformHero(h);
            } else if (h.isBot && !h._heroTimer) {
              h._heroTimer = g.time + 1.2;
            } else if (h.isBot && h._heroTimer && g.time >= h._heroTimer) {
              this.transformHero(h);
            }
          }
        }
        if (!this.heroAlerted) {
          this.heroAlerted = true;
          g.center(['最终人类觉醒时刻！', 'win-ct', 2.8, '幸存人类按 E 键即可化身【终极特勤剑圣】！']);
        }
      } else {
        for (const h of aliveHumans) h.canBecomeHero = false;
      }

      // 胜负判定
      if (aliveHumans.length === 0) {
        this.endRound('T', '全员感染，变异体统治战场！');
        return;
      }
      if (aliveZombies === 0 && respawningZombies === 0) {
        this.endRound('CT', '全部异变体已被彻底净化！');
        return;
      }
      if (this.t <= 0) {
        this.endRound('CT', '人类成功坚守至救援抵达！');
      }
    }

    onKill(v, k, hs, isMelee) {
      const g = this.g;
      if (!v) return;
      if (v.isZombie) {
        // 爆发后前 25 秒内若场上仅剩最后一只母体，免疫普通枪械流弹爆头瞬杀净化，避免回合 5 秒猝死
        const otherZombies = g.actors.filter((a) => a !== v && a.isZombie && !a.disconnected && (a.alive || (!a.permaDead && a.respawnAt))).length;
        const earlySoleMother = otherZombies === 0 && (g.time - (this._infectStartT || 0)) < 25;
        const rawPerm = !!(hs || isMelee || (k && k.isHero) || (v._lastDmgDef && v._lastDmgDef.id === 'he'));
        const permKill = rawPerm && (!earlySoleMother || isMelee || !!(k && k.isHero));
        if (permKill) {
          v.permaDead = true;
          v.respawnAt = 0;
          if (v.isPlayer) g.showDeathHeader('遭到致命净化，等待下回合');
          if (k && k.isPlayer && typeof KillcamMVP !== 'undefined' && KillcamMVP.emitMedal) {
            KillcamMVP.emitMedal('zombie_slayer', '异变净化者', hs ? '爆头彻底击杀变异体' : '近战/高爆彻底净化变异体', '#10b981');
          }
        } else {
          v.permaDead = false;
          v.respawnAt = g.time + 4.5;
          if (v.isPlayer) g.showDeathHeader('4.5 秒后作为异变体复活');
        }
      }
    }

    endRound(winner, reason) {
      const g = this.g;
      if (this.phase !== 'live') return;
      this.phase = 'post';
      this.t = 5.0;
      this.score[winner]++;
      g.center([
        winner === 'CT' ? '人类阵营获胜！' : '异变军团获胜！',
        winner === 'CT' ? 'win-ct' : 'win-t',
        4.5,
        `${reason} · 比分 人类 ${this.score.CT} : ${this.score.T} 异变`,
      ]);
      g.sound2d((a) => [(winner === 'CT' ? !a.isZombie : a.isZombie) ? 'round_win' : 'round_lose', 0.6]);
    }

    finish() {
      const g = this.g;
      if (this.phase === 'over') return;
      this.phase = 'over';
      g.over = true;
      g.frozen = true;
      g.noFire = true;
      const w = this.score.CT >= this.score.T ? 'CT' : 'T';
      g.center([
        w === 'CT' ? '生化危机终结 · 人类大胜！' : '绝望降临 · 异变体胜利！',
        w === 'CT' ? 'win-ct' : 'win-t',
        9,
        `人类 ${this.score.CT} : ${this.score.T} 异变体`,
      ]);
      g.sound2d((a) => [(w === 'CT' ? !a.isZombie : a.isZombie) ? 'round_win' : 'round_lose', 0.65]);
      if (typeof Contracts !== 'undefined' && Contracts.onModeFinish && g.player) {
        const pWon = w === 'CT' ? !g.player.isZombie : !!g.player.isZombie;
        Contracts.onModeFinish({ modeId: 'zombie', won: pWon, mapId: g.map && g.map.id });
      }
      g.archiveMatch(w);
    }

    dispose() {
      if (activeZombie === this) activeZombie = null;
      this._clearSupply();
    }

    getHudState() {
      const g = this.g, P = g && g.player;
      let humansAlive = 0, zombiesAlive = 0;
      for (const a of (g ? g.actors : [])) {
        if (!a.alive || a.disconnected) continue;
        if (a.isZombie) zombiesAlive++;
        else humansAlive++;
      }
      const role = !P ? 'human'
        : P.isMotherZombie ? 'mother'
          : P.isZombie ? 'zombie'
            : P.isHero ? 'hero' : 'human';
      return {
        active: true,
        phase: this.phase,
        setupTimeLeft: this.phase === 'setup' ? Math.max(0, Math.ceil(this.t)) : 0,
        roundTimeLeft: Math.max(0, Math.ceil(this.t)),
        round: this.round,
        scoreHumans: this.score.CT,
        scoreZombies: this.score.T,
        humansAlive,
        zombiesAlive,
        playerRole: role,
        rageActive: !!(P && P.zombieRageT > 0),
        rageTimeLeft: P ? Math.max(0, Math.round((P.zombieRageT || 0) * 10) / 10) : 0,
        rageCooldown: P ? Math.max(0, Math.ceil(P.zombieRageCD || 0)) : 0,
        rageReady: !!(P && P.isZombie && P.alive && (P.zombieRageCD || 0) <= 0 && (P.zombieRageT || 0) <= 0),
        canBecomeHero: !!(P && P.canBecomeHero && !P.isHero && !P.isZombie && P.alive),
        supplyActive: !!(this.supply && this.supply.active),
        supplyPos: (this.supply && this.supply.active) ? [this.supply.pos.x, this.supply.pos.y, this.supply.pos.z] : null,
        dmgBuff: P ? (P.zombieDmgBuff || 1.0) : 1.0,
      };
    }
  }

  // ==================================================================
  //  模式 2：冷兵器刀锋竞技场 (ModeKnifeArena)
  // ==================================================================
  class ModeKnifeArena {
    constructor(g) {
      this.g = g;
      this.id = 'knife_arena';
      this.title = '刀锋竞技场';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = false;
      this.score = { CT: 0, T: 0 };
      const teamSize = clamp((g && g.opts && g.opts.size) || 4, 1, 5);
      this.limit = teamSize >= 5 ? 60 : teamSize >= 4 ? 50 : 40;
      this.total = 480;
      this.t = 0;
      this.phase = 'live';
      this.meleeList = availWeapons(MELEE_CYCLE);
      if (!this.meleeList.length) this.meleeList = ['knife', 'butterfly', 'karambit'];
    }

    setup() {
      const g = this.g, n = clamp(g.opts.size || 4, 1, 5);
      for (const team of ['CT', 'T']) {
        const cnt = Math.max(0, n - g.humans(team));
        for (let i = 0; i < cnt; i++) g.createActor(team, true, g.botName(team, i));
      }
      activeKnifeArena = this;
      for (const a of g.actors) {
        this.loadout(a);
        this.spawn(a);
      }
      g.center([
        '刀锋竞技场 · KNIFE ARENA',
        'win-ct',
        3.5,
        `纯冷兵器决斗 · 移速 +8% · 击杀回满血 · 按 1-6 或滚轮瞬切刀械 · 先达 ${this.limit} 杀获胜`,
      ]);
      g.sound2d(['round_start', 0.55]);
    }

    loadout(a) {
      a.stripForNewGame();
      const kid = a.isPlayer
        ? ((typeof normKnife === 'function') ? normKnife(Settings.data && Settings.data.knife) : 'katana')
        : pick(this.meleeList);
      const validId = this.meleeList.includes(kid) ? kid : this.meleeList[0];
      a.inv.knife = new WeaponInst(validId);
      a.armor = 100;
      a.helmet = true;
    }

    selectMelee(a, idxOrId) {
      if (!a || !a.alive) return false;
      let targetId = '';
      if (typeof idxOrId === 'number') {
        targetId = this.meleeList[(idxOrId % this.meleeList.length + this.meleeList.length) % this.meleeList.length];
      } else if (typeof idxOrId === 'string' && this.meleeList.includes(idxOrId)) {
        targetId = idxOrId;
      }
      if (!targetId || (a.inv.knife && a.inv.knife.id === targetId && a.slot === 'knife')) return false;
      a.inv.knife = new WeaponInst(targetId);
      a.weapon = null;
      a.switchTo('knife', false);
      return true;
    }

    spawn(a) {
      const g = this.g;
      const pts = (g.map && g.map.spawns && g.map.spawns[a.team]) || [new THREE.Vector3()];
      let best = pts[0], bs = -1;
      for (let k = 0; k < 8; k++) {
        const p = pick(pts);
        let near = 1e9;
        for (const o of g.actors) if (o.alive && o !== a) near = Math.min(near, o.pos.distanceTo(p));
        if (near > bs) { bs = near; best = p; }
      }
      a.inv.primary = null;
      a.inv.secondary = null;
      a.inv.zeus = null;
      a.inv.nades = emptyNades();
      a.armor = 100;
      a.helmet = true;
      a.spawnAt(best, a.team === 'T' ? 0 : Math.PI);
      a.spawnProtect = 1.2;
      a.spawnTime = g.time;
      a.switchTo('knife', true);
      onActorSpawn(g, a);
      if (a.brain) { a.brain.reset(); a.brain.task = { type: 'roam', pos: g.randomGoal(a) }; }
      if (a.isPlayer && typeof HUD !== 'undefined' && HUD.hideDeath) { HUD.hideDeath(); g.flashAmt = 0; }
    }

    handlePlayerSwitch() {
      const g = this.g, P = g.player;
      if (!P || !P.alive || typeof Input === 'undefined') return;
      if (typeof HUD !== 'undefined' && (HUD.buyOpen || HUD.radioOpen)) return;
      for (let i = 0; i < this.meleeList.length && i < 6; i++) {
        if (Input.wasPressed('Digit' + (i + 1))) {
          this.selectMelee(P, i);
          return;
        }
      }
      if (Input.wheel && (!Settings.data || Settings.data.wheelMode !== 'jump')) {
        const curIdx = Math.max(0, this.meleeList.indexOf(P.inv.knife ? P.inv.knife.id : 'knife'));
        this.selectMelee(P, curIdx + (Input.wheel > 0 ? 1 : -1));
      }
    }

    canBuy() { return false; }
    timeLeft() { return Math.max(0, this.total - this.t); }

    tick(dt) {
      const g = this.g;
      if (this.phase !== 'live') return;
      this.t += dt;
      this.handlePlayerSwitch();
      for (const a of g.actors) {
        if (!a.alive && a.respawnAt && g.time >= a.respawnAt) {
          a.respawnAt = 0;
          this.spawn(a);
        }
        if (a.alive && a.brain && a.brain.task && a.brain.task.type === 'roam') {
          const t = a.brain.task;
          t.timer = (t.timer || 0) + dt;
          if (a.pos.distanceTo(t.pos) < 3 || t.timer > 18) { t.pos = g.randomGoal(a); t.timer = 0; }
        }
      }
      if (this.score.CT >= this.limit || this.score.T >= this.limit || this.t >= this.total) this.finish();
    }

    onKill(v, k) {
      const g = this.g;
      v.respawnAt = g.time + (v.isBot ? 2.8 : 1.5);
      if (v.isPlayer) g.showDeathHeader('1.5 秒后极速复活');
      if (k && k !== v && k.team !== v.team) {
        this.score[k.team]++;
        // 刀锋竞技场：击杀瞬间回满 100 HP + 100 AP
        if (k.alive) {
          k.hp = 100;
          k.armor = 100;
          k.helmet = true;
        }
        if (this.score[k.team] >= this.limit) this.finish();
      }
    }

    finish() {
      const g = this.g;
      if (this.phase === 'over') return;
      this.phase = 'over';
      g.over = true;
      g.frozen = true;
      g.noFire = true;
      const w = this.score.CT === this.score.T ? null : this.score.CT > this.score.T ? 'CT' : 'T';
      g.center([
        w ? (w === 'CT' ? '反恐精英称霸刀锋擂台！' : '恐怖分子称霸刀锋擂台！') : '刀锋竞技场平局',
        w ? (w === 'CT' ? 'win-ct' : 'win-t') : '',
        9,
        `${this.score.CT} : ${this.score.T}`,
      ]);
      g.sound2d((a) => [w === a.team ? 'round_win' : 'round_lose', 0.6]);
      if (typeof Contracts !== 'undefined' && Contracts.onModeFinish && g.player) {
        Contracts.onModeFinish({ modeId: 'knife_arena', won: w === g.player.team, mapId: g.map && g.map.id });
      }
      g.archiveMatch(w);
    }

    dispose() {
      if (activeKnifeArena === this) activeKnifeArena = null;
    }

    getHudState() {
      const P = this.g && this.g.player;
      const curId = (P && P.inv && P.inv.knife) ? P.inv.knife.id : this.meleeList[0];
      return {
        active: true,
        currentMelee: curId,
        meleeList: this.meleeList.map((id, i) => ({
          key: i + 1,
          id,
          name: (typeof WEAPONS !== 'undefined' && WEAPONS[id]) ? WEAPONS[id].name : id,
          active: id === curId,
        })),
      };
    }
  }

  // ==================================================================
  //  通用词条挂钩（可跨模式混搭）
  // ==================================================================
  function onActorSpawn(game, actor) {
    if (!game || !actor) return;
    if (actor._infNadeRefillPending && typeof actor._infNadeRefillPending.clear === 'function') {
      actor._infNadeRefillPending.clear();
    }
    const mut = game.mut || {};
    if (mut.nadefest && game.mode && game.mode.id !== 'parkour' && !actor.isZombie) {
      if (!actor.inv.nades) actor.inv.nades = emptyNades();
      actor.inv.nades.he = Math.max(actor.inv.nades.he || 0, 1);
    }
    if (mut.bighead) {
      actor.bigheadStreak = 0;
      applyBigheadVisual(game, actor);
    } else if (actor.bigheadScale && actor.bigheadScale !== 1) {
      actor.bigheadStreak = 0;
      applyBigheadVisual(game, actor);
    }
    if (mut.randomgun && !game.opts?.sameLoadout && !actor.isZombie && !actor.isHero && game.mode && game.mode.id !== 'knife_arena' && game.mode.id !== 'parkour' && game.mode.id !== 'armsrace') {
      randomizeLoadout(game, actor, true);
    }
  }

  function onNadeThrown(game, actor, nadeId) {
    if (!game || !actor || actor.isZombie) return;
    const infiniteNades = !!(game.opts && game.opts.infiniteNades) || !!(game.mode && game.mode.sameLoadout && game.mode.sameLoadout.infiniteNades);
    if (infiniteNades) {
      const maxLim = (typeof ModesV9 !== 'undefined' && ModesV9.MAX_ACTIVE_NADES) ? ModesV9.MAX_ACTIVE_NADES : 12;
      const cap = Math.max(1, Math.min(Number(game.opts && game.opts.maxActiveNades) || maxLim, maxLim));
      const delay = (typeof ModesV9 !== 'undefined' && ModesV9.NADE_REFILL_DELAY_SEC) ? ModesV9.NADE_REFILL_DELAY_SEC : 1.6;
      if (typeof ModesV9 !== 'undefined' && ModesV9.recordInfiniteNadeThrow) {
        ModesV9.recordInfiniteNadeThrow(actor, game.time || 0);
      }
      const key = nadeId || 'he';
      if (!actor._infNadeRefillPending) actor._infNadeRefillPending = new Set();
      if (actor._infNadeRefillPending.has(key)) return;
      if (typeof game.later === 'function') {
        actor._infNadeRefillPending.add(key);
        const attemptRefill = () => {
          if (!actor.alive || actor.disconnected || actor.isZombie) {
            actor._infNadeRefillPending.delete(key);
            return;
          }
          if (!actor.inv.nades) actor.inv.nades = emptyNades();
          if ((actor.inv.nades[key] || 0) >= 1) {
            actor._infNadeRefillPending.delete(key);
            return;
          }
          const activeNades = Array.isArray(game.grenades) ? game.grenades.length : 0;
          if (activeNades >= cap) {
            game.later(0.5, attemptRefill);
            return;
          }
          actor._infNadeRefillPending.delete(key);
          actor.inv.nades[key] = 1;
          if (actor.isPlayer && typeof Sound !== 'undefined' && Sound.play) {
            Sound.play('magin', { vol: 0.35, rate: 1.35 });
          }
        };
        game.later(delay, attemptRefill);
      }
      return;
    }
    if (nadeId !== 'he') return;
    if (!(game.mut && game.mut.nadefest)) return;
    game.later(1.8, () => {
      if (!actor.alive || actor.disconnected || actor.isZombie) return;
      if (!actor.inv.nades) actor.inv.nades = emptyNades();
      actor.inv.nades.he = Math.max(actor.inv.nades.he || 0, 1);
      if (actor.isPlayer && typeof Sound !== 'undefined' && Sound.play) {
        Sound.play('magin', { vol: 0.35, rate: 1.35 });
      }
    });
  }

  function canThrowNade(game, actor) {
    if (!game || !actor) return true;
    const infiniteNades = !!(game.opts && game.opts.infiniteNades) || !!(game.mode && game.mode.sameLoadout && game.mode.sameLoadout.infiniteNades);
    if (!infiniteNades) return true;
    const activeCount = Array.isArray(game.grenades) ? game.grenades.length : 0;
    const maxLim = (typeof ModesV9 !== 'undefined' && ModesV9.MAX_ACTIVE_NADES) ? ModesV9.MAX_ACTIVE_NADES : 12;
    const maxCap = Math.max(1, Math.min(Number(game.opts && game.opts.maxActiveNades) || maxLim, maxLim));
    if (typeof ModesV9 !== 'undefined' && typeof ModesV9.canSpawnInfiniteNade === 'function') {
      return ModesV9.canSpawnInfiniteNade(activeCount, actor, game.time || 0, maxCap).allowed;
    }
    return activeCount < maxCap;
  }

  function onDamageDealt(game, attacker, victim, dmg, group, killed) {
    if (!game || !attacker || !victim || attacker === victim || !attacker.alive) return;
    if (!game.isEnemy(attacker, victim)) return;
    const mut = game.mut || {};
    if (mut.vampire && dmg > 0) {
      const maxHp = attacker.maxHp || 100;
      if (killed && group === 'head') {
        attacker.hp = maxHp;
      } else {
        const heal = Math.max(1, Math.round(dmg * 0.35));
        attacker.hp = Math.min(maxHp, attacker.hp + heal);
      }
    }
  }

  function onKillMutators(game, victim, killer, hs) {
    if (!game || !killer || killer === victim || !killer.alive) return;
    const mut = game.mut || {};
    if (mut.bighead) {
      killer.bigheadStreak = Math.min(10, (killer.bigheadStreak || 0) + 1);
      applyBigheadVisual(game, killer);
    }
    if (mut.randomgun && !game.opts?.sameLoadout && !killer.isZombie && !killer.isHero && game.mode && game.mode.id !== 'knife_arena' && game.mode.id !== 'parkour' && game.mode.id !== 'armsrace') {
      randomizeLoadout(game, killer, false);
      if (killer.isPlayer && killer.weapon && typeof HUD !== 'undefined' && HUD.setPrompt) {
        HUD.setPrompt(`军火盲盒刷新：${killer.weapon.def.name}`);
      }
    }
    void hs;
  }

  function synthesizeClientZombieHud(game) {
    if (!game || !game.mode || game.mode.id !== 'zombie') return { active: false };
    const P = game.player;
    const md = game.mode;
    let humansAlive = 0, zombiesAlive = 0;
    for (const a of game.actors || []) {
      if (!a.alive || a.disconnected) continue;
      if (a.isZombie) zombiesAlive++;
      else humansAlive++;
    }
    const role = !P ? 'human'
      : P.isMotherZombie ? 'mother'
        : P.isZombie ? 'zombie'
          : P.isHero ? 'hero' : 'human';
    const rem = md.timeLeft ? Math.max(0, Math.ceil(md.timeLeft() || 0)) : 0;
    const supply = game._clientSupply;
    return {
      active: true,
      phase: md.phase || 'live',
      setupTimeLeft: md.phase === 'setup' ? rem : 0,
      roundTimeLeft: rem,
      round: md.round || 1,
      scoreHumans: (md.score && md.score.CT) || 0,
      scoreZombies: (md.score && md.score.T) || 0,
      humansAlive,
      zombiesAlive,
      playerRole: role,
      rageActive: !!(P && P.zombieRageT > 0),
      rageTimeLeft: P ? Math.max(0, Math.round((P.zombieRageT || 0) * 10) / 10) : 0,
      rageCooldown: P ? Math.max(0, Math.ceil(P.zombieRageCD || 0)) : 0,
      rageReady: !!(P && P.isZombie && P.alive && (P.zombieRageCD || 0) <= 0 && (P.zombieRageT || 0) <= 0),
      canBecomeHero: !!(P && P.canBecomeHero && !P.isHero && !P.isZombie && P.alive),
      supplyActive: !!(supply && supply.active),
      supplyPos: (supply && supply.active && supply.pos) ? [supply.pos.x, supply.pos.y, supply.pos.z] : null,
      dmgBuff: P ? (P.zombieDmgBuff || 1.0) : 1.0,
    };
  }

  function synthesizeClientKnifeHud(game) {
    if (!game || !game.mode || game.mode.id !== 'knife_arena') return { active: false };
    const P = game.player;
    const list = MELEE_CYCLE.filter((id) => typeof WEAPONS !== 'undefined' && WEAPONS[id]);
    const meleeList = list.length ? list : ['knife', 'butterfly', 'karambit'];
    const curId = (P && P.inv && P.inv.knife) ? P.inv.knife.id : meleeList[0];
    return {
      active: true,
      currentMelee: curId,
      meleeList: meleeList.map((id, i) => ({
        key: i + 1,
        id,
        name: (typeof WEAPONS !== 'undefined' && WEAPONS[id]) ? WEAPONS[id].name : id,
        active: id === curId,
      })),
    };
  }

  return {
    MELEE_CYCLE,
    createZombieMode(g) { return new ModeZombie(g); },
    createKnifeArenaMode(g) { return new ModeKnifeArena(g); },
    createSupplyMesh(pos) {
      if (typeof THREE === 'undefined' || !pos) return null;
      const gMesh = new THREE.Group();
      const crate = new THREE.Mesh(
        new THREE.BoxGeometry(0.92, 0.72, 0.92),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, emissive: 0x0ea5e9, emissiveIntensity: 0.75, metalness: 0.55, roughness: 0.32 }),
      );
      crate.position.y = 0.36;
      gMesh.add(crate);
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.46, 26, 12, 1, true),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      beam.position.y = 13;
      gMesh.add(beam);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.95, 1.32, 24),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.05;
      gMesh.add(ring);
      gMesh.position.set(pos.x, pos.y, pos.z);
      gMesh.userData = { crate, beam, ring };
      return gMesh;
    },
    applyZombieModelStyle,
    applyHeroModelStyle,
    applyZombieKnockback,
    getWeaponKnockback,
    applyBigheadVisual,
    getBigheadDR,
    onActorSpawn,
    onNadeThrown,
    canThrowNade,
    onDamageDealt,
    onKillMutators,
    triggerZombieRage(actor) { return activeZombie ? activeZombie.triggerRage(actor) : false; },
    transformZombieHero(actor) { return activeZombie ? activeZombie.transformHero(actor) : false; },
    getHudState(game) {
      const mut = (game && game.mut) || {};
      const opts = (game && game.opts) || {};
      const zb = activeZombie ? activeZombie.getHudState() : synthesizeClientZombieHud(game);
      const ka = activeKnifeArena ? activeKnifeArena.getHudState() : synthesizeClientKnifeHud(game);
      const hasMutators = Array.isArray(opts.mutators)
        ? opts.mutators.length > 0
        : Boolean(mut.nadefest || mut.vampire || mut.bighead || mut.randomgun || mut.pistol || mut.sniper || mut.scout || mut.hsonly);
      const isV9Mode = !!(game && game.mode && ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt'].includes(game.mode.id));
      const modeV9 = isV9Mode && game.mode && typeof game.mode.getHudState === 'function'
        ? game.mode.getHudState()
        : null;
      return {
        mode: (game && game.mode && game.mode.id) || '',
        coopMode: !!opts.coopMode,
        isRankedStandard: !(opts.coopMode || opts.presetId || hasMutators || opts.extendedKits || opts.infiniteNades || isV9Mode),
        infiniteNades: !!opts.infiniteNades,
        maxActiveNades: opts.infiniteNades ? Math.min(12, Number(opts.maxActiveNades) || 12) : undefined,
        zombie: zb,
        knifeArena: ka,
        modeV9,
        mutators: {
          nadefest: !!mut.nadefest,
          vampire: !!mut.vampire,
          bighead: !!mut.bighead,
          randomgun: !!mut.randomgun,
        },
      };
    },
  };
})();
