'use strict';
// ======================================================================
//  modes-v9.js —— SANDSTORM Batch 5 独立玩法与娱乐规则引擎 (M01–M06)
//    · M01: 战术夺金 (ModeHeist, modeId: 'heist')
//    · M02: 狙击对决独立规则 (ModeSniperDuel, modeId: 'sniper_duel')
//    · M03: A/B/C 三点占领 (ModeDomination, modeId: 'domination')
//    · M04: 感染逃生 (ModeEscape, modeId: 'escape')
//    · M05: 捉迷藏 (ModePropHunt, modeId: 'prophunt')
//    · M06: 同装对决扩展娱乐组合 & 无限投掷娱乐规则 (kitVersion: 2)
// ======================================================================
const ModesV9 = (() => {
  // 独立内部工具，严禁污染全局命名空间 (AGENTS.md)
  const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const _pick = (arr) => (arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : null);
  const _yawOf = (dx, dz) => Math.atan2(-dx, -dz);
  const _emptyNades = () => (typeof emptyNades === 'function'
    ? emptyNades()
    : { he: 0, flash: 0, smoke: 0, molotov: 0, decoy: 0 });

  function _vec3(v, fb) {
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) return { x: Number(v[0]) || 0, y: Number(v[1]) || 0, z: Number(v[2]) || 0 };
      if (typeof v.x === 'number') return { x: v.x || 0, y: v.y || 0, z: v.z || 0 };
    }
    if (fb) return { x: fb.x || 0, y: fb.y || 0, z: fb.z || 0 };
    return { x: 0, y: 0, z: 0 };
  }

  function _toThreeVec3(v) {
    const p = _vec3(v);
    if (typeof THREE !== 'undefined' && THREE.Vector3) {
      return new THREE.Vector3(p.x, p.y, p.z);
    }
    return {
      x: p.x,
      y: p.y,
      z: p.z,
      clone() { return _toThreeVec3(this); },
      copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; },
      distanceTo(o) { return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z); },
    };
  }

  function _dist3(a, b) {
    if (!a || !b) return Infinity;
    return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
  }

  function _distXZ(a, b) {
    if (!a || !b) return Infinity;
    return Math.hypot((a.x || 0) - (b.x || 0), (a.z || 0) - (b.z || 0));
  }

  function _makeWeaponInst(id, fallbackId) {
    const hasWeapons = typeof WEAPONS !== 'undefined' && WEAPONS;
    const resolved = (hasWeapons && WEAPONS[id]) ? id : ((hasWeapons && fallbackId && WEAPONS[fallbackId]) ? fallbackId : id);
    if (typeof WeaponInst === 'function') {
      try {
        return new WeaponInst(resolved);
      } catch (_) { /* fallback below */ }
    }
    const def = (hasWeapons && WEAPONS[resolved]) || { id: resolved, name: resolved, type: 'rifle', mag: 30, reserve: 90 };
    return { id: resolved, def, mag: def.mag || 10, reserve: def.reserve || 30 };
  }

  function _hasDirectLOS(world, pA, pB, eyeY = 1.62) {
    if (!world || typeof world.clear !== 'function' || !pA || !pB) return false;
    return !!world.clear(
      pA.x || 0, (pA.y || 0) + eyeY, pA.z || 0,
      pB.x || 0, (pB.y || 0) + eyeY, pB.z || 0,
    );
  }

  function _getMapBounds(map) {
    if (map && map.bounds && typeof map.bounds.minX === 'number') {
      return {
        minX: map.bounds.minX,
        maxX: map.bounds.maxX,
        minY: typeof map.bounds.minY === 'number' ? map.bounds.minY : -2,
        maxY: typeof map.bounds.maxY === 'number' ? map.bounds.maxY : 28,
        minZ: map.bounds.minZ,
        maxZ: map.bounds.maxZ,
      };
    }
    return { minX: -46, maxX: 46, minY: -2, maxY: 28, minZ: -46, maxZ: 46 };
  }

  function _clampToMapBounds(pos, map, pad = 1.0) {
    const b = _getMapBounds(map);
    const p = _vec3(pos);
    return {
      x: _clamp(p.x, b.minX + pad, b.maxX - pad),
      y: _clamp(p.y, Math.max(0, b.minY), b.maxY - 1),
      z: _clamp(p.z, b.minZ + pad, b.maxZ - pad),
    };
  }

  function _buildGroundRing(innerR, outerR, colorHex, opacity = 0.62) {
    if (typeof THREE === 'undefined' || !THREE.RingGeometry || !THREE.Mesh) return null;
    const geo = new THREE.RingGeometry(innerR, outerR, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    if (mat.userData) mat.userData.owned = true;
    const mesh = new THREE.Mesh(geo, mat);
    // AGENTS.md: 贴地平面必须抬离地板 >= 0.024m
    mesh.position.y = 0.04;
    return mesh;
  }

  // ------------------------------------------------------------------
  //  模式开关与标准模式回退表
  // ------------------------------------------------------------------
  const MODE_FLAGS = {
    heist: true,
    sniper_duel: true,
    domination: true,
    escape: true,
    prophunt: true,
  };

  const FALLBACK_MODES = Object.freeze({
    heist: 'comp',
    sniper_duel: 'wingman',
    domination: 'tdm',
    escape: 'zombie',
    prophunt: 'tdm',
  });

  const MODES_CATALOG = Object.freeze([
    Object.freeze({
      id: 'heist',
      name: '战术夺金 · 5v5 劫案',
      shortName: '战术夺金',
      group: 'tactical',
      description: '5v5 争夺物资点与高价值保险箱，携带减速、阵亡掉落并护送至撤离区',
      accent: '#eab308',
      defaultMap: 'harbor',
      fallbackMode: 'comp',
    }),
    Object.freeze({
      id: 'sniper_duel',
      name: '狙击对决 · 独立规则',
      shortName: '狙击对决',
      group: 'tactical',
      description: '1v1 / 2v2 / 5v5 狙击与近战限定，对称无直视出生池，可选仅盲狙与一击决胜',
      accent: '#0ea5e9',
      defaultMap: 'ship',
      fallbackMode: 'wingman',
    }),
    Object.freeze({
      id: 'domination',
      name: '三点占领 · A/B/C',
      shortName: '三点占领',
      group: 'arcade',
      description: 'A/B/C 据点争夺，双方同在暂停进度、多点加速得分与安全复活检查',
      accent: '#10b981',
      defaultMap: 'dust',
      fallbackMode: 'tdm',
    }),
    Object.freeze({
      id: 'escape',
      name: '感染逃生 · 突围撤离',
      shortName: '感染逃生',
      group: 'arcade',
      description: '人类沿多段路线开机关、等电梯、守防线并限时撤离，感染者绕后追击',
      accent: '#84cc16',
      defaultMap: 'biolab',
      fallbackMode: 'zombie',
    }),
    Object.freeze({
      id: 'prophunt',
      name: '捉迷藏 · 道具伪装',
      shortName: '捉迷藏',
      group: 'arcade',
      description: '伪装为场景箱桶桌椅、锁定朝向、定时提示音、猎人误击扣血与终局加速',
      accent: '#f472b6',
      defaultMap: 'frost',
      fallbackMode: 'tdm',
    }),
  ]);

  function isEnabled(modeId) {
    return Object.prototype.hasOwnProperty.call(MODE_FLAGS, modeId) ? !!MODE_FLAGS[modeId] : false;
  }

  function setEnabled(modeId, enabled) {
    if (!Object.prototype.hasOwnProperty.call(MODE_FLAGS, modeId)) return false;
    MODE_FLAGS[modeId] = !!enabled;
    return true;
  }

  function resetFlags() {
    for (const k of Object.keys(MODE_FLAGS)) MODE_FLAGS[k] = true;
  }

  function getFallbackModeId(modeId) {
    return FALLBACK_MODES[modeId] || 'comp';
  }

  // ==================================================================
  //  M01：战术夺金 (ModeHeist, modeId: 'heist')
  // ==================================================================
  class ModeHeist {
    constructor(g, opts) {
      this.g = g;
      this.id = 'heist';
      this.title = '战术夺金';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = true;

      const cfg = Object.assign({}, (g && g.opts && g.opts.heist) || {}, opts || {});
      this.teamSize = _clamp(Number(cfg.teamSize || (g && g.opts && g.opts.size) || 5), 1, 5);
      this.targetCash = Math.max(5000, Number(cfg.targetCash) || 25000);
      this.matchDur = Math.max(60, Number(cfg.matchDur) || 300);
      this.carrySpeedMul = _clamp(Number(cfg.carrySpeedMul) || 0.82, 0.55, 0.95);
      this.crateValue = Math.max(500, Number(cfg.crateValue) || 2500);
      this.vaultValue = Math.max(2000, Number(cfg.vaultValue) || 8000);
      this.vaultCrackSec = Math.max(0.5, Number(cfg.vaultCrackSec) || 3.0);
      this.vaultRespawnSec = (cfg.vaultRespawnSec !== undefined && Number(cfg.vaultRespawnSec) <= 0)
        ? 0
        : Math.max(5, Number(cfg.vaultRespawnSec) || 35);
      this.pickupRadius = Number(cfg.pickupRadius) || 2.2;
      this.extractRadius = Number(cfg.extractRadius) || 3.4;
      this.respawnDelay = Number(cfg.respawnDelay) || 4.0;

      this.score = { CT: 0, T: 0 };
      this.extractions = { CT: 0, T: 0 };
      this.vaultExtractions = { CT: 0, T: 0 };
      this.phase = 'live'; // 'live' | 'over'
      this.t = 0;
      this.winner = null;
      this.winReason = '';

      this._lootSeq = 0;
      this.bags = new Map();       // lootId -> LootBag
      this.extractedIds = new Set(); // 原子去重：已撤离物资永不回流或重复计分
      this._meshes = [];

      const map = g && g.map;
      const ctSp = (map && map.spawns && map.spawns.CT && map.spawns.CT[0]) || { x: -24, y: 0, z: -24 };
      const tSp = (map && map.spawns && map.spawns.T && map.spawns.T[0]) || { x: 24, y: 0, z: 24 };
      this.extractZones = {
        CT: _vec3(cfg.extractZones && cfg.extractZones.CT, ctSp),
        T: _vec3(cfg.extractZones && cfg.extractZones.T, tSp),
      };

      const midPos = (map && map.points && (map.points.mid || Object.values(map.points)[0])) || { x: 0, y: 0, z: 0 };
      this.vault = {
        pos: _vec3(cfg.vaultPos, midPos),
        radius: 2.8,
        state: 'ready', // 'ready' | 'cracking' | 'cooldown' | 'empty'
        progress: 0,
        crackSec: this.vaultCrackSec,
        crackerId: null,
        respawnT: 0,
        lootId: null,
      };

      const siteA = (map && map.sites && map.sites.A && map.sites.A.center) || { x: -12, y: 0, z: 4 };
      const siteB = (map && map.sites && map.sites.B && map.sites.B.center) || { x: 12, y: 0, z: -4 };
      this.crateSpots = Array.isArray(cfg.crateSpots) && cfg.crateSpots.length
        ? cfg.crateSpots.map((p) => _vec3(p))
        : [_vec3(siteA), _vec3(siteB)];
    }

    setup() {
      const g = this.g;
      if (g && typeof g.createActor === 'function') {
        for (const team of ['CT', 'T']) {
          const cur = typeof g.humans === 'function' ? g.humans(team) : g.actors.filter((a) => a.team === team && !a.isBot).length;
          const need = Math.max(0, this.teamSize - cur);
          for (let i = 0; i < need; i++) {
            g.createActor(team, true, typeof g.botName === 'function' ? g.botName(team, i) : `${team}_Bot_${i + 1}`);
          }
        }
        for (const a of g.actors || []) {
          this._spawnActor(a);
        }
      }
      this.spawnInitialLoot();
      this._buildVisuals();
      if (g && typeof g.center === 'function') {
        g.center([
          '战术夺金 · TACTICAL HEIST',
          'win-ct',
          3.6,
          `争夺物资箱与保险箱并护送撤离 · 先达 $${this.targetCash.toLocaleString()} 或倒计时领先获胜`,
        ]);
      }
    }

    _spawnActor(a) {
      const g = this.g;
      if (!a) return;
      const pts = (g && g.map && g.map.spawns && g.map.spawns[a.team]) || [this.extractZones[a.team] || { x: 0, y: 0, z: 0 }];
      const sp = _toThreeVec3(_pick(pts));
      if (typeof a.stripForNewGame === 'function') a.stripForNewGame();
      if (a.inv) {
        a.inv.primary = _makeWeaponInst(a.team === 'CT' ? 'm4a4' : 'ak47', 'ak47');
        a.inv.secondary = _makeWeaponInst(a.team === 'CT' ? 'usp' : 'glock', 'p250');
      }
      a.armor = 100;
      a.helmet = true;
      if (typeof a.spawnAt === 'function') a.spawnAt(sp, a.team === 'T' ? 0 : Math.PI);
      else { a.pos = sp; a.alive = true; a.hp = a.maxHp || 100; }
      if (typeof a.switchTo === 'function') a.switchTo('primary', true);
    }

    _buildVisuals() {
      if (typeof THREE === 'undefined' || !this.g || !this.g.scene) return;
      for (const team of ['CT', 'T']) {
        const ring = _buildGroundRing(this.extractRadius - 0.25, this.extractRadius, team === 'CT' ? 0x38bdf8 : 0xf59e0b, 0.58);
        if (ring) {
          const z = this.extractZones[team];
          ring.position.set(z.x, (z.y || 0) + 0.04, z.z);
          this.g.scene.add(ring);
          this._meshes.push(ring);
        }
      }
      const vRing = _buildGroundRing(1.9, 2.2, 0xeab308, 0.72);
      if (vRing) {
        vRing.position.set(this.vault.pos.x, (this.vault.pos.y || 0) + 0.04, this.vault.pos.z);
        this.g.scene.add(vRing);
        this._meshes.push(vRing);
      }
    }

    spawnLootBag(kind, value, pos, initialStatus = 'ground') {
      const lootId = `loot_${++this._lootSeq}`;
      const safePos = _clampToMapBounds(pos, this.g && this.g.map, 0.8);
      const bag = {
        lootId,
        kind: kind === 'vault' ? 'vault' : 'crate',
        value: Math.max(100, Math.round(Number(value) || this.crateValue)),
        status: initialStatus, // 'vault' | 'ground' | 'carried' | 'extracted'
        holderId: null,
        pos: safePos,
        version: 1,
        droppedAt: (this.g && this.g.time) || 0,
      };
      this.bags.set(lootId, bag);
      return bag;
    }

    spawnInitialLoot() {
      for (const sp of this.crateSpots) {
        this.spawnLootBag('crate', this.crateValue, sp, 'ground');
      }
      const vaultBag = this.spawnLootBag('vault', this.vaultValue, this.vault.pos, 'vault');
      this.vault.lootId = vaultBag.lootId;
      this.vault.state = 'ready';
      this.vault.progress = 0;
      this.vault.crackerId = null;
    }

    getCarriedBag(actor) {
      if (!actor) return null;
      for (const bag of this.bags.values()) {
        if (bag.status === 'carried' && bag.holderId === actor.id) return bag;
      }
      return null;
    }

    getCarrySpeedMultiplier(actor) {
      return this.getCarriedBag(actor) ? this.carrySpeedMul : 1.0;
    }

    // 原子拾取：严格校验 ground + holderId===null + 未撤离，同帧并发拾取绝不复制
    tryPickupLoot(actor, lootId) {
      if (this.phase !== 'live') return { ok: false, reason: 'match_over' };
      if (!actor || !actor.alive || actor.disconnected) return { ok: false, reason: 'invalid_actor' };
      if (this.getCarriedBag(actor)) return { ok: false, reason: 'already_carrying' };

      let target = null;
      if (lootId) {
        target = this.bags.get(lootId) || null;
      } else {
        let bestD = this.pickupRadius;
        for (const b of this.bags.values()) {
          if (b.status !== 'ground' || b.holderId !== null) continue;
          const d = _dist3(actor.pos, b.pos);
          if (d <= bestD) { bestD = d; target = b; }
        }
      }
      if (!target) return { ok: false, reason: 'not_found' };
      if (this.extractedIds.has(target.lootId)) return { ok: false, reason: 'already_extracted' };
      if (target.status !== 'ground' || target.holderId !== null) return { ok: false, reason: 'not_available' };
      if (lootId && _dist3(actor.pos, target.pos) > this.pickupRadius + 0.35) {
        return { ok: false, reason: 'too_far' };
      }

      // 原子归属转移
      target.status = 'carried';
      target.holderId = actor.id;
      target.pos = _vec3(actor.pos);
      target.version += 1;
      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({ t: 'heist_pickup', lootId: target.lootId, holderId: actor.id, ver: target.version });
      }
      return { ok: true, lootId: target.lootId, value: target.value };
    }

    // 原子掉落：阵亡/主动丢弃/断线均把物资安全落在地图边界内地面
    dropLoot(actor, reason = 'drop') {
      if (!actor) return null;
      const bag = this.getCarriedBag(actor);
      if (!bag || bag.status !== 'carried' || bag.holderId !== actor.id) return null;
      if (this.extractedIds.has(bag.lootId)) return null;

      bag.status = 'ground';
      bag.holderId = null;
      bag.pos = _clampToMapBounds(actor.pos, this.g && this.g.map, 0.8);
      bag.droppedAt = (this.g && this.g.time) || 0;
      bag.version += 1;
      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({ t: 'heist_drop', lootId: bag.lootId, reason, p: [bag.pos.x, bag.pos.y, bag.pos.z], ver: bag.version });
      }
      return bag;
    }

    // 原子交付：严格 CAS，交付瞬间死亡只可能触发【先交付不掉落】或【先死亡掉落不交付】，绝不同时生效
    tryExtract(actor) {
      if (this.phase !== 'live') return { ok: false, reason: 'match_over' };
      if (!actor || !actor.alive || actor.disconnected) return { ok: false, reason: 'invalid_actor' };
      const bag = this.getCarriedBag(actor);
      if (!bag || bag.status !== 'carried' || bag.holderId !== actor.id) return { ok: false, reason: 'no_loot' };
      if (this.extractedIds.has(bag.lootId)) return { ok: false, reason: 'duplicate_blocked' };

      const zone = this.extractZones[actor.team];
      if (!zone || _distXZ(actor.pos, zone) > this.extractRadius) {
        return { ok: false, reason: 'outside_extract_zone' };
      }

      // 先锁定已撤离，再入账，彻底阻断重入/并发双算
      bag.status = 'extracted';
      bag.holderId = null;
      bag.pos = _vec3(zone);
      bag.version += 1;
      this.extractedIds.add(bag.lootId);

      this.score[actor.team] = (this.score[actor.team] || 0) + bag.value;
      this.extractions[actor.team] = (this.extractions[actor.team] || 0) + 1;
      if (bag.kind === 'vault') {
        this.vaultExtractions[actor.team] = (this.vaultExtractions[actor.team] || 0) + 1;
      }

      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({ t: 'heist_extract', lootId: bag.lootId, by: actor.id, team: actor.team, value: bag.value, score: Object.assign({}, this.score) });
      }

      // 物资点撤离后刷新新物资箱，保持对局活跃
      if (bag.kind === 'crate' && this.crateSpots.length) {
        this.spawnLootBag('crate', this.crateValue, _pick(this.crateSpots), 'ground');
      }

      if (this.score[actor.team] >= this.targetCash) {
        this.finish(actor.team, 'target_cash');
      }
      return { ok: true, lootId: bag.lootId, value: bag.value, teamCash: this.score[actor.team] };
    }

    // 保险箱破解进度
    _tickVault(dt) {
      const g = this.g;
      if (!g) return;
      if (this.vault.state === 'cooldown') {
        this.vault.respawnT = Math.max(0, this.vault.respawnT - dt);
        if (this.vault.respawnT <= 0) {
          const bag = this.spawnLootBag('vault', this.vaultValue, this.vault.pos, 'vault');
          this.vault.lootId = bag.lootId;
          this.vault.state = 'ready';
          this.vault.progress = 0;
          this.vault.crackerId = null;
        }
        return;
      }
      if (this.vault.state === 'empty' || this.vault.state === 'looted') {
        this.vault.state = 'empty';
        return;
      }

      // 找在保险箱范围内且未携带物资的存活玩家
      let cracker = null;
      for (const a of g.actors || []) {
        if (!a || !a.alive || a.disconnected || this.getCarriedBag(a)) continue;
        if (_distXZ(a.pos, this.vault.pos) <= this.vault.radius) {
          cracker = a;
          break;
        }
      }
      if (!cracker) {
        this.vault.crackerId = null;
        this.vault.state = 'ready';
        this.vault.progress = Math.max(0, this.vault.progress - dt * 0.6);
        return;
      }

      this.vault.state = 'cracking';
      this.vault.crackerId = cracker.id;
      this.vault.progress = Math.min(this.vault.crackSec, this.vault.progress + dt);
      if (this.vault.progress >= this.vault.crackSec) {
        const bag = this.bags.get(this.vault.lootId);
        if (bag && bag.status === 'vault' && !this.extractedIds.has(bag.lootId)) {
          bag.status = 'ground';
          bag.pos = _vec3(this.vault.pos);
          bag.version += 1;
          this.tryPickupLoot(cracker, bag.lootId);
        }
        if (this.vaultRespawnSec > 0) {
          this.vault.state = 'cooldown';
          this.vault.respawnT = this.vaultRespawnSec;
        } else {
          this.vault.state = 'empty';
          this.vault.respawnT = 0;
        }
        this.vault.progress = 0;
        this.vault.crackerId = null;
      }
    }

    onKill(victim, killer) {
      if (!victim) return;
      this.dropLoot(victim, 'death');
      if (this.vault.crackerId === victim.id) this.vault.crackerId = null;
      victim.respawnAt = ((this.g && this.g.time) || 0) + this.respawnDelay;
      void killer;
    }

    onDisconnect(actor) {
      if (!actor) return;
      this.dropLoot(actor, 'disconnect');
      if (this.vault.crackerId === actor.id) this.vault.crackerId = null;
    }

    canBuy() { return false; }
    timeLeft() { return Math.max(0, this.matchDur - this.t); }

    tick(dt) {
      if (this.phase !== 'live') return;
      const g = this.g;
      this.t += dt;

      // 复活处理
      for (const a of (g && g.actors) || []) {
        if (!a) continue;
        if (a.disconnected) {
          if (this.getCarriedBag(a)) this.dropLoot(a, 'disconnect');
          continue;
        }
        if (!a.alive && a.respawnAt && g.time >= a.respawnAt) {
          a.respawnAt = 0;
          this._spawnActor(a);
        }
      }

      this._tickVault(dt);

      // 跟随携带者坐标 + 自动拾取/撤离检测
      for (const a of (g && g.actors) || []) {
        if (!a || !a.alive || a.disconnected) continue;
        const carried = this.getCarriedBag(a);
        if (carried) {
          carried.pos = _vec3(a.pos);
          if (_distXZ(a.pos, this.extractZones[a.team]) <= this.extractRadius) {
            this.tryExtract(a);
            if (this.phase !== 'live') return;
          }
        } else {
          this.tryPickupLoot(a);
        }
      }

      if (this.t >= this.matchDur) {
        this.settleTimeout();
      }
    }

    // 确定性超时结算与平局决胜：现金 -> 总撤离次数 -> 保险箱撤离次数 -> 平局 (绝不复制物资)
    settleTimeout() {
      if (this.phase !== 'live') return null;
      let winner = null;
      let reason = 'timer_lead';
      if (this.score.CT > this.score.T) winner = 'CT';
      else if (this.score.T > this.score.CT) winner = 'T';
      else if (this.extractions.CT > this.extractions.T) { winner = 'CT'; reason = 'tiebreak_extractions'; }
      else if (this.extractions.T > this.extractions.CT) { winner = 'T'; reason = 'tiebreak_extractions'; }
      else if (this.vaultExtractions.CT > this.vaultExtractions.T) { winner = 'CT'; reason = 'tiebreak_vault'; }
      else if (this.vaultExtractions.T > this.vaultExtractions.CT) { winner = 'T'; reason = 'tiebreak_vault'; }
      else { winner = null; reason = 'draw'; }
      this.finish(winner, reason);
      return { winner, reason };
    }

    finish(winner, reason = 'target_cash') {
      if (this.phase === 'over') return;
      this.phase = 'over';
      this.winner = winner || null;
      this.winReason = reason;
      const g = this.g;
      if (g) {
        g.over = true;
        g.frozen = true;
        g.noFire = true;
        if (typeof g.center === 'function') {
          const title = winner === 'CT' ? '反恐精英夺金获胜！' : winner === 'T' ? '恐怖分子夺金获胜！' : '战术夺金平局！';
          g.center([title, winner ? (winner === 'CT' ? 'win-ct' : 'win-t') : '', 8, `CT $${this.score.CT} : $${this.score.T} T`]);
        }
        if (typeof g.archiveMatch === 'function') g.archiveMatch(winner || null);
      }
    }

    verifyIntegrity() {
      const holders = new Set();
      let duplicateHolders = 0;
      let doubleExtracted = 0;
      let carriedCount = 0;
      let groundCount = 0;
      let extractedCount = 0;
      for (const bag of this.bags.values()) {
        if (bag.status === 'carried') {
          carriedCount++;
          if (bag.holderId === null || holders.has(bag.holderId)) duplicateHolders++;
          else holders.add(bag.holderId);
          if (this.extractedIds.has(bag.lootId)) doubleExtracted++;
        } else if (bag.status === 'ground') {
          groundCount++;
          if (bag.holderId !== null) duplicateHolders++;
          if (this.extractedIds.has(bag.lootId)) doubleExtracted++;
        } else if (bag.status === 'extracted') {
          extractedCount++;
          if (bag.holderId !== null) duplicateHolders++;
        }
      }
      return {
        ok: duplicateHolders === 0 && doubleExtracted === 0 && extractedCount === this.extractedIds.size,
        totalBags: this.bags.size,
        carriedCount,
        groundCount,
        extractedCount,
        duplicateHolders,
        doubleExtracted,
      };
    }

    getSnapshot() {
      const vaultState = normalizeHeistVaultState(this.vault.state);
      const vaultProgress = this.vault.crackSec > 0
        ? Math.min(1, Math.round((this.vault.progress / this.vault.crackSec) * 1000) / 1000)
        : 0;
      const actors = (this.g && this.g.actors) || [];
      const aliveCounts = { CT: 0, T: 0 };
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.team === 'CT' || a.team === 'T') aliveCounts[a.team]++;
      }
      return {
        mode: 'heist',
        phase: this.phase,
        score: { CT: this.score.CT, T: this.score.T },
        extractions: { CT: this.extractions.CT, T: this.extractions.T },
        vaultExtractions: { CT: this.vaultExtractions.CT, T: this.vaultExtractions.T },
        targetCash: this.targetCash,
        carrySpeedMul: this.carrySpeedMul,
        timeLeft: Math.max(0, Math.round(this.timeLeft() * 10) / 10),
        aliveCounts,
        winner: this.winner,
        winReason: this.winReason,
        vaultState,
        vaultProgress,
        vaultRespawnLeft: Math.ceil(Math.max(0, this.vault.respawnT)),
        vault: {
          state: vaultState,
          progress: Math.round(this.vault.progress * 100) / 100,
          crackSec: this.vault.crackSec,
          respawnT: Math.round(this.vault.respawnT * 10) / 10,
          pos: [this.vault.pos.x, this.vault.pos.y, this.vault.pos.z],
        },
        extractZones: {
          CT: [this.extractZones.CT.x, this.extractZones.CT.y, this.extractZones.CT.z],
          T: [this.extractZones.T.x, this.extractZones.T.y, this.extractZones.T.z],
        },
        bags: Array.from(this.bags.values()).map((b) => ({
          lootId: b.lootId,
          kind: b.kind,
          value: b.value,
          status: b.status,
          holderId: b.holderId,
          pos: [b.pos.x, b.pos.y, b.pos.z],
          ver: b.version,
        })),
      };
    }

    applySnapshot(snap) {
      if (!snap || snap.mode !== 'heist') return;
      this.phase = snap.phase || this.phase;
      if (snap.score) this.score = { CT: Number(snap.score.CT) || 0, T: Number(snap.score.T) || 0 };
      if (snap.extractions) this.extractions = { CT: Number(snap.extractions.CT) || 0, T: Number(snap.extractions.T) || 0 };
      if (snap.vaultExtractions) this.vaultExtractions = { CT: Number(snap.vaultExtractions.CT) || 0, T: Number(snap.vaultExtractions.T) || 0 };
      if (typeof snap.timeLeft === 'number') this.t = Math.max(0, this.matchDur - snap.timeLeft);
      if (typeof snap.targetCash === 'number' && snap.targetCash > 0) this.targetCash = snap.targetCash;
      this.winner = snap.winner || null;
      this.winReason = snap.winReason || '';
      const rawVaultState = (snap.vault && snap.vault.state) || snap.vaultState;
      if (rawVaultState !== undefined) {
        this.vault.state = normalizeHeistVaultState(rawVaultState);
      }
      if (snap.vault) {
        if (typeof snap.vault.crackSec === 'number' && snap.vault.crackSec > 0) this.vault.crackSec = snap.vault.crackSec;
        this.vault.progress = Number(snap.vault.progress) || 0;
        this.vault.respawnT = Number(snap.vault.respawnT) || 0;
      } else {
        if (typeof snap.vaultProgress === 'number') {
          this.vault.progress = _clamp(snap.vaultProgress, 0, 1) * (this.vault.crackSec || 3.0);
        }
        if (typeof snap.vaultRespawnLeft === 'number') {
          this.vault.respawnT = Math.max(0, snap.vaultRespawnLeft);
        }
      }
      if (Array.isArray(snap.bags)) {
        const nextBags = new Map();
        const nextExtracted = new Set(this.extractedIds);
        for (const raw of snap.bags) {
          if (!raw || typeof raw.lootId !== 'string') continue;
          const status = nextExtracted.has(raw.lootId) ? 'extracted' : raw.status;
          if (status === 'extracted') nextExtracted.add(raw.lootId);
          nextBags.set(raw.lootId, {
            lootId: raw.lootId,
            kind: raw.kind === 'vault' ? 'vault' : 'crate',
            value: Number(raw.value) || this.crateValue,
            status,
            holderId: status === 'carried' ? raw.holderId : null,
            pos: _vec3(raw.pos),
            version: Number(raw.ver) || 1,
            droppedAt: 0,
          });
        }
        this.bags = nextBags;
        this.extractedIds = nextExtracted;
      }
    }

    getHudState() {
      const P = this.g && this.g.player;
      const myBag = P ? this.getCarriedBag(P) : null;
      let carrierCount = 0;
      for (const b of this.bags.values()) if (b.status === 'carried') carrierCount++;
      const actors = (this.g && this.g.actors) || [];
      const aliveCounts = { CT: 0, T: 0 };
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.team === 'CT' || a.team === 'T') aliveCounts[a.team]++;
      }
      return {
        active: true,
        mode: 'heist',
        phase: this.phase,
        score: { CT: this.score.CT, T: this.score.T },
        targetCash: this.targetCash,
        timeLeft: Math.ceil(this.timeLeft()),
        aliveCounts,
        carrierCount,
        localCarrying: !!myBag,
        localBagValue: myBag ? myBag.value : 0,
        carrySpeedMul: myBag ? this.carrySpeedMul : 1.0,
        vaultState: normalizeHeistVaultState(this.vault.state),
        vaultProgress: this.vault.crackSec > 0 ? _clamp(Math.round((this.vault.progress / this.vault.crackSec) * 1000) / 1000, 0, 1) : 0,
        vaultRespawnLeft: Math.ceil(Math.max(0, this.vault.respawnT)),
        extractZones: this.extractZones,
        bags: Array.from(this.bags.values()).filter((b) => b.status !== 'extracted'),
        winner: this.winner,
      };
    }

    dispose() {
      if (this.g && this.g.scene) {
        for (const m of this._meshes) this.g.scene.remove(m);
      }
      this._meshes = [];
    }
  }

  // ==================================================================
  //  M02：狙击对决独立规则 (ModeSniperDuel, modeId: 'sniper_duel')
  //    · 独立于 sniper01 同装套装 与 sniper 武器词条
  // ==================================================================
  const SNIPER_DUEL_WEAPONS = new Set(['awp', 'ssg08', 'scar20', 'barrett']);
  const MELEE_WEAPONS = new Set(['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk']);

  function sanitizeSniperDuelRules(raw) {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const rawSize = Number(obj.teamSize);
    const teamSize = rawSize === 2 ? 2 : rawSize === 5 ? 5 : 1;
    const sniperWeapon = typeof obj.sniperWeapon === 'string' && SNIPER_DUEL_WEAPONS.has(obj.sniperWeapon.trim().toLowerCase())
      ? obj.sniperWeapon.trim().toLowerCase()
      : 'awp';
    return {
      teamSize,
      noscopeOnly: obj.noscopeOnly === true,
      oneShotKill: obj.oneShotKill === true,
      sniperWeapon,
    };
  }

  function formatSniperDuelRuleTags(raw) {
    const r = sanitizeSniperDuelRules(raw);
    const tags = [`${r.teamSize}v${r.teamSize}`, '仅狙击+近战'];
    if (r.noscopeOnly) tags.push('仅盲狙');
    if (r.oneShotKill) tags.push('一击决胜');
    return tags;
  }

  class ModeSniperDuel {
    constructor(g, opts) {
      this.g = g;
      this.id = 'sniper_duel';
      this.title = '狙击对决';
      this.ruleSystem = 'sniper_duel_independent'; // 明确区别于 sniper01 套装与 sniper 词条
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = true;

      const raw = Object.assign(
        {},
        (g && g.opts && g.opts.sniperDuel) || {},
        (g && g.opts && g.opts.teamSize ? { teamSize: g.opts.teamSize } : {}),
        opts || {},
      );
      this.rules = sanitizeSniperDuelRules(raw);
      this.teamSize = this.rules.teamSize;
      this.roundsToWin = Number(raw.roundsToWin || (g && g.opts && g.opts.roundsToWin)) || (this.teamSize === 5 ? 9 : 7);
      this.roundDur = Number(raw.roundDur) || 75;
      this.freezeDur = Number(raw.freezeDur) || 3;

      this.score = { CT: 0, T: 0 };
      this.round = 0;
      this.phase = 'freeze'; // 'freeze' | 'live' | 'post' | 'over'
      this.t = this.freezeDur;
      this.winner = null;
      this.spawnLosVerified = false;
      this.lastSpawnPairs = [];
    }

    getRuleTags() {
      return formatSniperDuelRuleTags(this.rules);
    }

    formatRuleSummary() {
      return this.getRuleTags().join(' · ');
    }

    isWeaponAllowed(weaponOrId) {
      const id = typeof weaponOrId === 'string'
        ? weaponOrId
        : (weaponOrId && (weaponOrId.id || (weaponOrId.def && weaponOrId.def.id))) || '';
      const clean = String(id).trim().toLowerCase();
      if (!clean) return false;
      if (SNIPER_DUEL_WEAPONS.has(clean) || MELEE_WEAPONS.has(clean)) return true;
      const def = typeof weaponOrId === 'object' && weaponOrId
        ? (weaponOrId.def || weaponOrId)
        : (typeof WEAPONS !== 'undefined' && WEAPONS ? WEAPONS[clean] : null);
      return !!(def && (def.type === 'sniper' || def.type === 'knife'));
    }

    canBuy() { return false; }

    canPickupDrop(actor, drop) {
      if (!actor || !actor.alive || !drop) return false;
      const inst = drop.inst || drop;
      return this.isWeaponAllowed(inst);
    }

    canScope() {
      return !this.rules.noscopeOnly;
    }

    enforceNoScope(actor) {
      if (this.rules.noscopeOnly && actor) {
        actor.scope = 0;
        actor.scoped = 0;
        actor.rezoom = 0;
        actor.adsAmount = 0;
      }
    }

    modifyDamage(attacker, victim, baseDamage, hitGroup, weaponDef) {
      void attacker;
      void hitGroup;
      if (!this.rules.oneShotKill) return baseDamage;
      const wid = weaponDef && weaponDef.id ? String(weaponDef.id).toLowerCase() : '';
      const isSniper = !!(weaponDef && (weaponDef.type === 'sniper' || SNIPER_DUEL_WEAPONS.has(wid)));
      if (!isSniper) return baseDamage;
      const maxHp = (victim && victim.maxHp) || 100;
      const armor = (victim && victim.armor) || 0;
      return Math.max(baseDamage || 0, maxHp + armor + 100);
    }

    enforceLoadout(actor) {
      if (!actor) return;
      if (typeof actor.stripForNewGame === 'function') actor.stripForNewGame();
      if (!actor.inv) actor.inv = {};
      actor.inv.primary = _makeWeaponInst(this.rules.sniperWeapon, 'awp');
      actor.inv.secondary = null;
      actor.inv.zeus = null;
      actor.inv.c4 = false;
      actor.inv.nades = _emptyNades();
      const curKnifeId = actor.inv.knife && actor.inv.knife.id && MELEE_WEAPONS.has(actor.inv.knife.id)
        ? actor.inv.knife.id
        : 'knife';
      actor.inv.knife = _makeWeaponInst(curKnifeId, 'knife');
      actor.armor = 100;
      actor.helmet = true;
      this.enforceNoScope(actor);
      if (typeof actor.switchTo === 'function') actor.switchTo('primary', true);
      else actor.weapon = actor.inv.primary;
    }

    // 对称无直视出生池：使用 world.clear 逐对验证出生点之间不存在直线视线
    selectSymmetricSpawns(count = this.teamSize) {
      const g = this.g;
      const world = g && g.world;
      const map = g && g.map;
      const rawCT = (map && map.spawns && Array.isArray(map.spawns.CT) && map.spawns.CT.length)
        ? map.spawns.CT.map((p) => _vec3(p))
        : [{ x: -22, y: 0, z: -22 }, { x: -18, y: 0, z: -24 }, { x: -26, y: 0, z: -20 }, { x: -20, y: 0, z: -28 }, { x: -14, y: 0, z: -22 }];
      const rawT = (map && map.spawns && Array.isArray(map.spawns.T) && map.spawns.T.length)
        ? map.spawns.T.map((p) => _vec3(p))
        : rawCT.map((p) => ({ x: -p.x, y: p.y, z: -p.z }));

      const pairs = [];
      let allVerifiedNoLOS = true;

      for (let i = 0; i < count; i++) {
        let chosen = null;
        // 优先选择与所有敌方出生点均无直接视线的对称组合
        for (let ci = 0; ci < rawCT.length && !chosen; ci++) {
          const ct = rawCT[(i + ci) % rawCT.length];
          for (let ti = 0; ti < rawT.length; ti++) {
            const t = rawT[(i + ti) % rawT.length];
            if (!_hasDirectLOS(world, ct, t)) {
              chosen = { ct: Object.assign({}, ct), t: Object.assign({}, t), noLOS: true };
              break;
            }
          }
        }
        // 若原始出生点存在直视，尝试横向偏移掩体位以消除出生直视
        if (!chosen) {
          const baseCT = rawCT[i % rawCT.length];
          const baseT = rawT[i % rawT.length];
          const offsets = [[4, 0], [-4, 0], [0, 4], [0, -4], [6, 4], [-6, -4]];
          for (const [ox, oz] of offsets) {
            const cCand = _clampToMapBounds({ x: baseCT.x + ox, y: baseCT.y, z: baseCT.z + oz }, map);
            const tCand = _clampToMapBounds({ x: baseT.x - ox, y: baseT.y, z: baseT.z - oz }, map);
            if (!_hasDirectLOS(world, cCand, tCand)) {
              chosen = { ct: cCand, t: tCand, noLOS: true };
              break;
            }
          }
          if (!chosen) {
            chosen = { ct: Object.assign({}, baseCT), t: Object.assign({}, baseT), noLOS: false };
            allVerifiedNoLOS = false;
          }
        }
        pairs.push(chosen);
      }

      this.spawnLosVerified = allVerifiedNoLOS;
      this.lastSpawnPairs = pairs;
      return pairs;
    }

    setup() {
      const g = this.g;
      if (g && typeof g.createActor === 'function') {
        for (const team of ['CT', 'T']) {
          const cur = typeof g.humans === 'function' ? g.humans(team) : g.actors.filter((a) => a.team === team && !a.isBot).length;
          const need = Math.max(0, this.teamSize - cur);
          for (let i = 0; i < need; i++) {
            g.createActor(team, true, typeof g.botName === 'function' ? g.botName(team, i) : `${team}_Sniper_${i + 1}`);
          }
        }
      }
      this.startRound();
    }

    startRound() {
      const g = this.g;
      this.round += 1;
      if (g && typeof g.clearRoundFx === 'function') g.clearRoundFx();
      const pairs = this.selectSymmetricSpawns(this.teamSize);
      const ctActors = ((g && g.actors) || []).filter((a) => a.team === 'CT' && !a.disconnected);
      const tActors = ((g && g.actors) || []).filter((a) => a.team === 'T' && !a.disconnected);

      for (let i = 0; i < ctActors.length; i++) {
        const a = ctActors[i];
        const pair = pairs[i % pairs.length];
        this.enforceLoadout(a);
        const sp = _toThreeVec3(pair.ct);
        const yaw = _yawOf(pair.t.x - pair.ct.x, pair.t.z - pair.ct.z);
        if (typeof a.spawnAt === 'function') a.spawnAt(sp, yaw);
        else { a.pos = sp; a.yaw = yaw; a.alive = true; a.hp = 100; }
      }
      for (let i = 0; i < tActors.length; i++) {
        const a = tActors[i];
        const pair = pairs[i % pairs.length];
        this.enforceLoadout(a);
        const sp = _toThreeVec3(pair.t);
        const yaw = _yawOf(pair.ct.x - pair.t.x, pair.ct.z - pair.t.z);
        if (typeof a.spawnAt === 'function') a.spawnAt(sp, yaw);
        else { a.pos = sp; a.yaw = yaw; a.alive = true; a.hp = 100; }
      }

      this.phase = 'freeze';
      this.t = this.freezeDur;
      if (g) {
        g.frozen = true;
        g.noFire = true;
        if (typeof g.center === 'function') {
          g.center([`狙击对决 · 第 ${this.round} 回合`, 'win-ct', 2.8, this.formatRuleSummary()]);
        }
      }
    }

    timeLeft() { return Math.max(0, this.t); }

    tick(dt) {
      const g = this.g;
      if (this.phase === 'over') return;
      this.t -= dt;

      // 持续强制盲狙与武器限制（防止任何边界态绕过）
      for (const a of (g && g.actors) || []) {
        if (!a || !a.alive) continue;
        if (this.rules.noscopeOnly) this.enforceNoScope(a);
        if (a.weapon && !this.isWeaponAllowed(a.weapon)) {
          this.enforceLoadout(a);
        }
      }

      if (this.phase === 'freeze') {
        if (this.t <= 0) {
          this.phase = 'live';
          this.t = this.roundDur;
          if (g) { g.frozen = false; g.noFire = false; }
        }
        return;
      }

      if (this.phase === 'post') {
        if (this.t <= 0) {
          if (this.score.CT >= this.roundsToWin || this.score.T >= this.roundsToWin) this.finish();
          else this.startRound();
        }
        return;
      }

      const aliveCT = ((g && g.actors) || []).filter((a) => a.alive && !a.disconnected && a.team === 'CT').length;
      const aliveT = ((g && g.actors) || []).filter((a) => a.alive && !a.disconnected && a.team === 'T').length;
      if (aliveCT === 0 && aliveT === 0) {
        this.endRound(null, '同归于尽');
      } else if (aliveT === 0) {
        this.endRound('CT', 'CT 全歼对手');
      } else if (aliveCT === 0) {
        this.endRound('T', 'T 全歼对手');
      } else if (this.t <= 0) {
        const w = aliveCT > aliveT ? 'CT' : aliveT > aliveCT ? 'T' : null;
        this.endRound(w, '回合超时');
      }
    }

    endRound(winner, reason) {
      if (this.phase !== 'live') return;
      this.phase = 'post';
      this.t = 3.0;
      if (winner === 'CT' || winner === 'T') this.score[winner] += 1;
      if (this.g && typeof this.g.center === 'function') {
        const title = winner ? (winner === 'CT' ? 'CT 赢得本回合' : 'T 赢得本回合') : '本回合平局';
        this.g.center([title, winner === 'CT' ? 'win-ct' : winner === 'T' ? 'win-t' : '', 2.8, `${reason} · ${this.formatRuleSummary()}`]);
      }
    }

    finish() {
      if (this.phase === 'over') return;
      this.phase = 'over';
      this.winner = this.score.CT > this.score.T ? 'CT' : this.score.T > this.score.CT ? 'T' : null;
      if (this.g) {
        this.g.over = true;
        this.g.frozen = true;
        this.g.noFire = true;
        if (typeof this.g.archiveMatch === 'function') this.g.archiveMatch(this.winner);
      }
    }

    getSnapshot() {
      return {
        mode: 'sniper_duel',
        phase: this.phase,
        round: this.round,
        score: { CT: this.score.CT, T: this.score.T },
        roundsToWin: this.roundsToWin,
        timeLeft: Math.max(0, Math.round(this.timeLeft() * 10) / 10),
        rules: Object.assign({}, this.rules),
        ruleTags: this.getRuleTags(),
        spawnLosVerified: this.spawnLosVerified,
        winner: this.winner,
      };
    }

    applySnapshot(snap) {
      if (!snap || snap.mode !== 'sniper_duel') return;
      this.phase = snap.phase || this.phase;
      this.round = Number(snap.round) || this.round;
      if (snap.score) this.score = { CT: Number(snap.score.CT) || 0, T: Number(snap.score.T) || 0 };
      if (snap.rules) this.rules = sanitizeSniperDuelRules(snap.rules);
      if (typeof snap.timeLeft === 'number') this.t = snap.timeLeft;
      this.winner = snap.winner || null;
    }

    getHudState() {
      return {
        active: true,
        mode: 'sniper_duel',
        phase: this.phase,
        round: this.round,
        score: { CT: this.score.CT, T: this.score.T },
        roundsToWin: this.roundsToWin,
        timeLeft: Math.ceil(this.timeLeft()),
        rules: Object.assign({}, this.rules),
        ruleTags: this.getRuleTags(),
        ruleSummary: this.formatRuleSummary(),
        canScope: this.canScope(),
        spawnLosVerified: this.spawnLosVerified,
      };
    }

    dispose() {}
  }

  // ==================================================================
  //  M03：A/B/C 三点占领 (ModeDomination, modeId: 'domination')
  // ==================================================================
  const DOM_SCORE_RATES = Object.freeze([0, 1.0, 2.5, 5.0]); // 0点=0, 1点=+1/s, 2点=+2.5/s, 3点=+5/s

  class ModeDomination {
    constructor(g, opts) {
      this.g = g;
      this.id = 'domination';
      this.title = '三点占领';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = false;

      const cfg = Object.assign({}, (g && g.opts && g.opts.domination) || {}, opts || {});
      this.teamSize = _clamp(Number(cfg.teamSize || (g && g.opts && g.opts.size) || 5), 1, 5);
      this.targetScore = Math.max(50, Number(cfg.targetScore) || 200);
      this.matchDur = Math.max(60, Number(cfg.matchDur) || 420);
      this.captureRadius = Number(cfg.captureRadius) || 4.6;
      this.captureRate = Number(cfg.captureRate) || 14; // %/s
      this.exitGraceSec = Number(cfg.exitGraceSec) >= 0 ? Number(cfg.exitGraceSec) : 0.25;
      this.respawnDelay = Number(cfg.respawnDelay) || 3.0;
      this.safeSpawnEnemyDist = Number(cfg.safeSpawnEnemyDist) || 12.0;

      this.rawScore = { CT: 0, T: 0 };
      this.score = { CT: 0, T: 0 };
      this.phase = 'live';
      this.t = 0;
      this.winner = null;
      this.winReason = '';
      this.eventsLog = [];
      this.lastSpawnSafety = null;
      this._meshes = [];

      const map = g && g.map;
      const posA = _vec3(cfg.points && cfg.points.A, (map && map.sites && map.sites.A && map.sites.A.center) || { x: -18, y: 0, z: -12 });
      const posC = _vec3(cfg.points && cfg.points.C, (map && map.sites && map.sites.B && map.sites.B.center) || { x: 18, y: 0, z: 12 });
      const posB = _vec3(
        cfg.points && cfg.points.B,
        (map && map.points && map.points.mid) || { x: (posA.x + posC.x) * 0.5, y: (posA.y + posC.y) * 0.5, z: (posA.z + posC.z) * 0.5 },
      );

      this.points = [
        { id: 'A', pos: posA, radius: this.captureRadius, owner: null, progress: 0, capturingTeam: null, contested: false, ctCount: 0, tCount: 0, presenceGrace: new Map() },
        { id: 'B', pos: posB, radius: this.captureRadius, owner: null, progress: 0, capturingTeam: null, contested: false, ctCount: 0, tCount: 0, presenceGrace: new Map() },
        { id: 'C', pos: posC, radius: this.captureRadius, owner: null, progress: 0, capturingTeam: null, contested: false, ctCount: 0, tCount: 0, presenceGrace: new Map() },
      ];
    }

    setup() {
      const g = this.g;
      if (g && typeof g.createActor === 'function') {
        for (const team of ['CT', 'T']) {
          const cur = typeof g.humans === 'function' ? g.humans(team) : g.actors.filter((a) => a.team === team && !a.isBot).length;
          const need = Math.max(0, this.teamSize - cur);
          for (let i = 0; i < need; i++) {
            g.createActor(team, true, typeof g.botName === 'function' ? g.botName(team, i) : `${team}_Dom_${i + 1}`);
          }
        }
        for (const a of g.actors || []) {
          this.spawnActor(a);
        }
      }
      this._buildVisuals();
      if (g && typeof g.center === 'function') {
        g.center(['三点占领 · DOMINATION', 'win-ct', 3.4, `占领 A/B/C 据点，多点加速得分 · 先达 ${this.targetScore} 分获胜`]);
      }
    }

    _buildVisuals() {
      if (typeof THREE === 'undefined' || !this.g || !this.g.scene) return;
      for (const pt of this.points) {
        const ring = _buildGroundRing(pt.radius - 0.28, pt.radius, 0x94a3b8, 0.55);
        if (ring) {
          ring.position.set(pt.pos.x, (pt.pos.y || 0) + 0.04, pt.pos.z);
          this.g.scene.add(ring);
          pt._ring = ring;
          this._meshes.push(ring);
        }
      }
    }

    // 复活点安全检查：综合敌人距离与 world.clear 视线检查，避免复活直面敌方准星
    selectSafeSpawn(actor) {
      const g = this.g;
      const map = g && g.map;
      const world = g && g.world;
      const candidates = [];
      if (map && map.spawns && Array.isArray(map.spawns[actor.team])) {
        for (const p of map.spawns[actor.team]) candidates.push(_vec3(p));
      }
      // 也可优先在己方已占领据点附近复活
      for (const pt of this.points) {
        if (pt.owner === actor.team) {
          candidates.push(_clampToMapBounds({ x: pt.pos.x + (actor.team === 'CT' ? -3 : 3), y: pt.pos.y, z: pt.pos.z }, map));
        }
      }
      if (!candidates.length) {
        candidates.push(actor.team === 'CT' ? { x: -24, y: 0, z: -24 } : { x: 24, y: 0, z: 24 });
      }

      const enemies = ((g && g.actors) || []).filter(
        (o) => o && o !== actor && o.alive && !o.disconnected && o.team !== actor.team,
      );

      let best = null;
      for (const cand of candidates) {
        let minEnemyDist = Infinity;
        let hasEnemyLOS = false;
        for (const e of enemies) {
          const d = _dist3(cand, e.pos);
          if (d < minEnemyDist) minEnemyDist = d;
          if (_hasDirectLOS(world, cand, e.pos)) hasEnemyLOS = true;
        }
        const safe = !hasEnemyLOS && minEnemyDist >= this.safeSpawnEnemyDist;
        // 评分：安全 > 无视线 > 距离最远
        const score = (safe ? 10000 : 0) + (!hasEnemyLOS ? 1000 : 0) + Math.min(500, minEnemyDist);
        if (!best || score > best.score) {
          best = { pos: cand, minEnemyDist, hasEnemyLOS, safe, score };
        }
      }

      this.lastSpawnSafety = best;
      return best ? best.pos : candidates[0];
    }

    spawnActor(actor) {
      if (!actor) return;
      const sp = _toThreeVec3(this.selectSafeSpawn(actor));
      if (typeof actor.stripForNewGame === 'function') actor.stripForNewGame();
      if (actor.inv) {
        actor.inv.primary = _makeWeaponInst(actor.team === 'CT' ? 'm4a4' : 'ak47', 'ak47');
        actor.inv.secondary = _makeWeaponInst(actor.team === 'CT' ? 'usp' : 'glock', 'p250');
      }
      actor.armor = 100;
      actor.helmet = true;
      if (typeof actor.spawnAt === 'function') actor.spawnAt(sp, actor.team === 'T' ? 0 : Math.PI);
      else { actor.pos = sp; actor.alive = true; actor.hp = actor.maxHp || 100; }
      actor.spawnProtect = 1.5;
      if (typeof actor.switchTo === 'function') actor.switchTo('primary', true);
    }

    getPoint(id) {
      return this.points.find((p) => p.id === id) || null;
    }

    getHeldCounts() {
      let CT = 0;
      let T = 0;
      for (const p of this.points) {
        if (p.owner === 'CT') CT++;
        else if (p.owner === 'T') T++;
      }
      return { CT, T };
    }

    getScoreRateForCount(count) {
      return DOM_SCORE_RATES[_clamp(Math.floor(count || 0), 0, 3)];
    }

    onKill(victim, killer) {
      if (!victim) return;
      victim.respawnAt = ((this.g && this.g.time) || 0) + this.respawnDelay;
      // 阵亡立即清除据点延迟离开宽限，防止尸体占点
      for (const pt of this.points) pt.presenceGrace.delete(victim.id);
      void killer;
    }

    canBuy() { return false; }
    timeLeft() { return Math.max(0, this.matchDur - this.t); }

    tick(dt) {
      if (this.phase !== 'live') return;
      const g = this.g;
      const actors = (g && g.actors) || [];
      this.t += dt;

      // 复活检查
      for (const a of actors) {
        if (a && !a.alive && !a.disconnected && a.respawnAt && g.time >= a.respawnAt) {
          a.respawnAt = 0;
          this.spawnActor(a);
        }
      }

      // 统一权威据点状态机（延迟离开宽限 + 争夺暂停 + 中立化/占领）
      const actorById = new Map();
      for (const a of actors) if (a) actorById.set(a.id, a);

      for (const pt of this.points) {
        // 更新每个角色在据点内的宽限时间
        for (const a of actors) {
          if (!a || !a.alive || a.disconnected) {
            pt.presenceGrace.delete(a && a.id);
            continue;
          }
          const inside = _distXZ(a.pos, pt.pos) <= pt.radius && Math.abs((a.pos.y || 0) - (pt.pos.y || 0)) <= 3.6;
          if (inside) {
            pt.presenceGrace.set(a.id, this.exitGraceSec);
          } else if (pt.presenceGrace.has(a.id)) {
            const rem = pt.presenceGrace.get(a.id) - dt;
            if (rem <= 0) pt.presenceGrace.delete(a.id);
            else pt.presenceGrace.set(a.id, rem);
          }
        }
        // 清理已离场角色
        for (const aid of Array.from(pt.presenceGrace.keys())) {
          const a = actorById.get(aid);
          if (!a || !a.alive || a.disconnected) pt.presenceGrace.delete(aid);
        }

        let ctCount = 0;
        let tCount = 0;
        for (const aid of pt.presenceGrace.keys()) {
          const a = actorById.get(aid);
          if (!a) continue;
          if (a.team === 'CT') ctCount++;
          else if (a.team === 'T') tCount++;
        }
        pt.ctCount = ctCount;
        pt.tCount = tCount;

        if (ctCount > 0 && tCount > 0) {
          // 双方同在据点内 -> 争夺状态，暂停进度
          pt.contested = true;
        } else {
          pt.contested = false;
          const activeTeam = ctCount > 0 ? 'CT' : tCount > 0 ? 'T' : null;
          const count = activeTeam === 'CT' ? ctCount : tCount;

          if (activeTeam) {
            const opp = activeTeam === 'CT' ? 'T' : 'CT';
            const speedMul = 1 + Math.min(2, Math.max(0, count - 1)) * 0.3;
            const delta = this.captureRate * speedMul * dt;

            if (pt.owner === opp) {
              // 敌方据点先中立化（失守）
              pt.capturingTeam = activeTeam;
              pt.progress = Math.max(0, pt.progress - delta);
              if (pt.progress <= 0) {
                pt.owner = null;
                this.eventsLog.push({ t: this.t, kind: 'neutralized', point: pt.id, by: activeTeam, lostBy: opp });
                if (g && typeof g.emit === 'function') {
                  g.emit({ t: 'dom_point', id: pt.id, ev: 'neutralized', owner: null, by: activeTeam });
                }
              }
            } else if (pt.owner === null) {
              // 若此前另一方留有未完成进度，先清零再推进己方进度
              if (pt.capturingTeam && pt.capturingTeam !== activeTeam && pt.progress > 0) {
                pt.progress = Math.max(0, pt.progress - delta);
                if (pt.progress <= 0) pt.capturingTeam = activeTeam;
              } else {
                pt.capturingTeam = activeTeam;
                pt.progress = Math.min(100, pt.progress + delta);
                if (pt.progress >= 100) {
                  pt.owner = activeTeam;
                  pt.capturingTeam = null;
                  this.eventsLog.push({ t: this.t, kind: 'captured', point: pt.id, by: activeTeam });
                  if (g && typeof g.emit === 'function') {
                    g.emit({ t: 'dom_point', id: pt.id, ev: 'captured', owner: activeTeam, by: activeTeam });
                  }
                }
              }
            } else if (pt.owner === activeTeam) {
              // 己方守点缓慢恢复满进度
              pt.progress = Math.min(100, pt.progress + this.captureRate * 0.6 * dt);
              pt.capturingTeam = null;
            }
          }
        }

        if (pt._ring && pt._ring.material && pt._ring.material.color) {
          const hex = pt.contested ? 0xfbbf24 : pt.owner === 'CT' ? 0x38bdf8 : pt.owner === 'T' ? 0xf97316 : 0x94a3b8;
          pt._ring.material.color.setHex(hex);
        }
      }

      // 多点加速得分
      const held = this.getHeldCounts();
      this.rawScore.CT += this.getScoreRateForCount(held.CT) * dt;
      this.rawScore.T += this.getScoreRateForCount(held.T) * dt;
      this.score.CT = Math.min(this.targetScore, Math.floor(this.rawScore.CT + 1e-9));
      this.score.T = Math.min(this.targetScore, Math.floor(this.rawScore.T + 1e-9));

      // 同时达标统一裁决
      const ctReached = this.rawScore.CT >= this.targetScore - 1e-9;
      const tReached = this.rawScore.T >= this.targetScore - 1e-9;
      if (ctReached || tReached) {
        this._resolveWinner(ctReached && tReached ? 'simultaneous_target' : 'target_score', held);
        return;
      }

      if (this.t >= this.matchDur) {
        this._resolveWinner('timer', held);
      }
    }

    _resolveWinner(reason, held) {
      const h = held || this.getHeldCounts();
      let winner = null;
      const diff = this.rawScore.CT - this.rawScore.T;
      if (Math.abs(diff) > 1e-6) {
        winner = diff > 0 ? 'CT' : 'T';
      } else if (h.CT !== h.T) {
        winner = h.CT > h.T ? 'CT' : 'T';
      } else {
        const actors = (this.g && this.g.actors) || [];
        const ctKills = actors.filter((a) => a.team === 'CT').reduce((s, a) => s + (a.kills || 0), 0);
        const tKills = actors.filter((a) => a.team === 'T').reduce((s, a) => s + (a.kills || 0), 0);
        if (ctKills !== tKills) winner = ctKills > tKills ? 'CT' : 'T';
        else winner = null; // 确定性平局
      }
      this.finish(winner, winner ? reason : 'draw');
    }

    finish(winner, reason = 'target_score') {
      if (this.phase === 'over') return;
      this.phase = 'over';
      this.winner = winner || null;
      this.winReason = reason;
      if (this.g) {
        this.g.over = true;
        this.g.frozen = true;
        this.g.noFire = true;
        if (typeof this.g.archiveMatch === 'function') this.g.archiveMatch(this.winner);
      }
    }

    getSnapshot() {
      return {
        mode: 'domination',
        phase: this.phase,
        score: { CT: this.score.CT, T: this.score.T },
        rawScore: { CT: Math.round(this.rawScore.CT * 100) / 100, T: Math.round(this.rawScore.T * 100) / 100 },
        targetScore: this.targetScore,
        timeLeft: Math.max(0, Math.round(this.timeLeft() * 10) / 10),
        winner: this.winner,
        winReason: this.winReason,
        points: this.points.map((p) => {
          const pVal = _clamp(Number(p.progress) || 0, 0, 100);
          return {
            id: p.id,
            owner: p.owner,
            progress: Math.round(pVal * 10) / 10,
            progressPct: Math.round(pVal),
            progress01: Math.round((pVal / 100) * 1000) / 1000,
            capturingTeam: p.capturingTeam,
            contested: p.contested,
            ctCount: p.ctCount,
            tCount: p.tCount,
            pos: [p.pos.x, p.pos.y, p.pos.z],
          };
        }),
      };
    }

    applySnapshot(snap) {
      if (!snap || snap.mode !== 'domination') return;
      this.phase = snap.phase || this.phase;
      if (snap.score) this.score = { CT: Number(snap.score.CT) || 0, T: Number(snap.score.T) || 0 };
      if (snap.rawScore) this.rawScore = { CT: Number(snap.rawScore.CT) || 0, T: Number(snap.rawScore.T) || 0 };
      if (typeof snap.timeLeft === 'number') this.t = Math.max(0, this.matchDur - snap.timeLeft);
      this.winner = snap.winner || null;
      this.winReason = snap.winReason || '';
      if (Array.isArray(snap.points)) {
        for (const sp of snap.points) {
          const pt = this.getPoint(sp.id);
          if (!pt) continue;
          pt.owner = sp.owner || null;
          pt.progress = _clamp(Number(sp.progress) || 0, 0, 100);
          pt.capturingTeam = sp.capturingTeam || null;
          pt.contested = !!sp.contested;
          pt.ctCount = Number(sp.ctCount) || 0;
          pt.tCount = Number(sp.tCount) || 0;
        }
      }
    }

    getHudState() {
      return {
        active: true,
        mode: 'domination',
        phase: this.phase,
        score: { CT: this.score.CT, T: this.score.T },
        targetScore: this.targetScore,
        timeLeft: Math.ceil(this.timeLeft()),
        heldCounts: this.getHeldCounts(),
        points: this.points.map((p) => {
          const pVal = _clamp(Number(p.progress) || 0, 0, 100);
          return {
            id: p.id,
            owner: p.owner,
            progress: Math.round(pVal),
            progressPct: Math.round(pVal),
            progress01: Math.round((pVal / 100) * 1000) / 1000,
            capturingTeam: p.capturingTeam,
            contested: p.contested,
          };
        }),
        winner: this.winner,
      };
    }

    dispose() {
      if (this.g && this.g.scene) {
        for (const m of this._meshes) this.g.scene.remove(m);
      }
      this._meshes = [];
    }
  }

  // ==================================================================
  //  M04：感染逃生 (ModeEscape, modeId: 'escape')
  //    · 集成现有生化感染、跑酷检查点与机关/电梯计时
  //    · 防掉线锁死 + 防迟到者越过未解锁检查点
  // ==================================================================
  class ModeEscape {
    constructor(g, opts) {
      this.g = g;
      this.id = 'escape';
      this.title = '感染逃生';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = true;

      const cfg = Object.assign({}, (g && g.opts && g.opts.escape) || {}, opts || {});
      this.setupDur = Number(cfg.setupDur) >= 0 ? Number(cfg.setupDur) : 8;
      this.roundDur = Number(cfg.roundDur) || 210;
      this.roundsToWin = Number(cfg.roundsToWin) || 3;
      this.elevatorWaitSec = Number(cfg.elevatorWaitSec) || 12;
      this.extractHoldSec = Number(cfg.extractHoldSec) || 10;
      this.zombieRespawnSec = Number(cfg.zombieRespawnSec) || 4.0;

      this.score = { CT: 0, T: 0 }; // CT=人类逃生, T=感染拦截
      this.round = 0;
      this.phase = 'setup'; // 'setup' | 'live' | 'post' | 'over'
      this.t = this.setupDur;
      this.winner = null;

      this.stages = this._buildStages(g && g.map, cfg.stages);
      this.currentStage = 0;
      this.unlockedCheckpointIdx = 0;
      this.stageActivated = false;
      this.stageTimer = 0;
      this.activeActivatorId = null; // 仅用于记录当前触发者，断线/感染立即释放，绝不锁死
      this.gateOpen = false;
      this.extractProgress = 0;
      this.antiSkipBlocks = 0;
      this._meshes = [];
    }

    _buildStages(map, customStages) {
      if (Array.isArray(customStages) && customStages.length >= 2) {
        return customStages.map((s, idx) => ({
          index: idx,
          id: s.id || `esc_stage_${idx}`,
          type: s.type || (idx === 0 ? 'switch' : idx === customStages.length - 1 ? 'extract' : 'checkpoint_advance'),
          name: s.name || `阶段 ${idx + 1}`,
          pos: _vec3(s.pos),
          radius: Number(s.radius) || 3.4,
          holdSec: Number(s.holdSec) || 0,
        }));
      }
      if (map && Array.isArray(map.parkourCheckpoints) && map.parkourCheckpoints.length >= 4) {
        const cps = map.parkourCheckpoints;
        const p0 = _vec3(cps[0].pos || cps[0].spawn);
        const p1 = _vec3(cps[Math.floor(cps.length / 3)].pos || cps[1].pos);
        const p2 = _vec3(cps[Math.floor((cps.length * 2) / 3)].pos || cps[2].pos);
        const p3 = _vec3(cps[cps.length - 1].pos || cps[cps.length - 1].spawn);
        return [
          { index: 0, id: 'esc_switch', type: 'switch', name: '开启防爆闸门机关', pos: p0, radius: 3.0, holdSec: 0 },
          { index: 1, id: 'esc_elevator', type: 'hold_elevator', name: '坚守防线等待电梯', pos: p1, radius: 4.0, holdSec: this.elevatorWaitSec },
          { index: 2, id: 'esc_checkpoint', type: 'checkpoint_advance', name: '突破封锁抵达中继点', pos: p2, radius: 3.6, holdSec: 0 },
          { index: 3, id: 'esc_extract', type: 'extract', name: '安全区限时撤离', pos: p3, radius: 4.5, holdSec: this.extractHoldSec },
        ];
      }
      const tSp = (map && map.spawns && map.spawns.T && map.spawns.T[0]) || { x: -24, y: 0, z: 24 };
      const ctSp = (map && map.spawns && map.spawns.CT && map.spawns.CT[0]) || { x: 24, y: 0, z: -24 };
      const mid = (map && map.points && map.points.mid) || { x: 0, y: 0, z: 0 };
      const siteA = (map && map.sites && map.sites.A && map.sites.A.center) || { x: -10, y: 0, z: 8 };
      return [
        { index: 0, id: 'esc_switch', type: 'switch', name: '开启防爆闸门机关', pos: _vec3(siteA), radius: 3.0, holdSec: 0 },
        { index: 1, id: 'esc_elevator', type: 'hold_elevator', name: '坚守防线等待电梯', pos: _vec3(mid), radius: 4.0, holdSec: this.elevatorWaitSec },
        { index: 2, id: 'esc_checkpoint', type: 'checkpoint_advance', name: '突破封锁抵达中继点', pos: { x: (mid.x + ctSp.x) * 0.5, y: ctSp.y || 0, z: (mid.z + ctSp.z) * 0.5 }, radius: 3.6, holdSec: 0 },
        { index: 3, id: 'esc_extract', type: 'extract', name: '安全区限时撤离', pos: _vec3(ctSp), radius: 4.5, holdSec: this.extractHoldSec },
      ];
    }

    setup() {
      const g = this.g;
      if (g && typeof g.createActor === 'function') {
        const wantTotal = _clamp(((g.opts && g.opts.size) || 4) * 2, 6, 12);
        const curHumans = (g.actors || []).filter((a) => !a.isBot).length;
        const need = Math.max(0, wantTotal - curHumans);
        for (let i = 0; i < need; i++) {
          g.createActor('CT', true, typeof g.botName === 'function' ? g.botName('CT', i) : `Esc_Bot_${i + 1}`);
        }
      }
      this.startRound();
    }

    startRound() {
      const g = this.g;
      this.round += 1;
      this.currentStage = 0;
      this.unlockedCheckpointIdx = 0;
      this.stageActivated = false;
      this.stageTimer = 0;
      this.activeActivatorId = null;
      this.gateOpen = false;
      this.extractProgress = 0;

      const startPos = _toThreeVec3((g && g.map && g.map.spawns && g.map.spawns.T && g.map.spawns.T[0]) || this.stages[0].pos);
      for (const a of (g && g.actors) || []) {
        if (!a) continue;
        if (g && typeof g.clearActorRagdoll === 'function') g.clearActorRagdoll(a);
        a.team = 'CT';
        a.isZombie = false;
        a.isMotherZombie = false;
        a.isInfected = false;
        a.isMotherInfected = false;
        a.respawnAt = 0;
        a.killedSq = -1;
        a.maxHp = 100;
        a.hp = 100;
        a.armor = 100;
        a.helmet = true;
        if (typeof a.stripForNewGame === 'function') a.stripForNewGame();
        if (a.inv) {
          a.inv.primary = _makeWeaponInst('p90', 'ak47');
          a.inv.secondary = _makeWeaponInst('deagle', 'usp');
        }
        if (typeof a.spawnAt === 'function') a.spawnAt(startPos, 0);
        else {
          a.pos = startPos.clone();
          a.alive = true;
          a.spawnSeq = ((Number(a.spawnSeq) || 0) + 1) & 0xff || 1;
          a.killedSq = -1;
        }
        if (a.model && a.model.root) a.model.root.visible = true;
        if (typeof a.switchTo === 'function') a.switchTo('primary', true);
        if (g && typeof g.syncHitbox === 'function') g.syncHitbox(a, true);
      }
      this.phase = 'setup';
      this.t = this.setupDur;
      if (g && typeof g.center === 'function') {
        g.center([`感染逃生 · 第 ${this.round} 回合`, 'win-ct', 3.4, `${this.setupDur} 秒后爆发感染 · 沿途开机关、等电梯并撤离！`]);
      }
    }

    isGateLocked(stageIdx) {
      if (stageIdx <= this.unlockedCheckpointIdx) return false;
      if (stageIdx === this.currentStage && this.gateOpen) return false;
      return true;
    }

    canEnterStage(actor, stageIdx) {
      if (!actor || !actor.alive || actor.isZombie) return false;
      return stageIdx <= this.currentStage;
    }

    // 触发当前机关（防锁死：任何存活人类均可触发，触发后不绑定原触发者）
    activateSwitch(actor) {
      if (this.phase !== 'live' && this.phase !== 'setup') return { ok: false, reason: 'invalid_phase' };
      if (!actor || !actor.alive || actor.disconnected || actor.isZombie) return { ok: false, reason: 'not_human' };
      const st = this.stages[this.currentStage];
      if (!st) return { ok: false, reason: 'no_stage' };
      if (st.type !== 'switch' && st.type !== 'hold_elevator') return { ok: false, reason: 'not_switch_stage' };
      if (_distXZ(actor.pos, st.pos) > st.radius + 0.5) return { ok: false, reason: 'too_far' };
      if (this.stageActivated) return { ok: true, alreadyActive: true, stageIndex: this.currentStage };

      this.stageActivated = true;
      this.activeActivatorId = actor.id;
      if (st.type === 'switch') {
        // 机关开启 -> 推进到下一阶段（电梯防守倒计时）
        this.gateOpen = true;
        this.unlockedCheckpointIdx = Math.max(this.unlockedCheckpointIdx, this.currentStage);
        this._advanceToStage(this.currentStage + 1);
      } else {
        this.stageTimer = st.holdSec > 0 ? st.holdSec : this.elevatorWaitSec;
      }
      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({ t: 'escape_stage', stage: this.currentStage, activated: 1, timer: this.stageTimer });
      }
      return { ok: true, stageIndex: this.currentStage, timer: this.stageTimer };
    }

    // 防跳关：拒绝迟到者或越级者触发未来阶段的机关或检查点
    tryTriggerStage(actor, stageIdx) {
      if (!actor || !actor.alive || actor.disconnected || actor.isZombie) return { ok: false, reason: 'not_human' };
      if (stageIdx > this.currentStage) {
        this.antiSkipBlocks += 1;
        return { ok: false, reason: 'stage_locked' };
      }
      if (stageIdx < this.currentStage) return { ok: true, alreadyPassed: true };
      const st = this.stages[stageIdx];
      if (!st) return { ok: false, reason: 'invalid_stage' };
      if (st.type === 'switch' || st.type === 'hold_elevator') {
        return this.activateSwitch(actor);
      }
      if (st.type === 'checkpoint_advance') {
        if (_distXZ(actor.pos, st.pos) > st.radius + 0.5) return { ok: false, reason: 'too_far' };
        this.unlockedCheckpointIdx = Math.max(this.unlockedCheckpointIdx, stageIdx);
        this._advanceToStage(stageIdx + 1);
        return { ok: true, stageIndex: this.currentStage };
      }
      return { ok: true, stageIndex: this.currentStage };
    }

    // 防跳关：迟到加入玩家只能出生在当前已解锁检查点，绝不可跳过未解锁关卡
    onLateJoin(actor) {
      if (!actor) return null;
      const safeIdx = Math.min(this.unlockedCheckpointIdx, this.currentStage);
      const cp = this.stages[safeIdx] || this.stages[0];
      const sp = _toThreeVec3(cp.pos);
      if (typeof actor.spawnAt === 'function') actor.spawnAt(sp, 0);
      else { actor.pos = sp; actor.alive = true; }
      return { stageIndex: safeIdx, pos: cp.pos };
    }

    // 防跳关物理阻拦：若人类越界抵达未解锁阶段坐标，退回当前检查点
    enforceStageBarrier(actor) {
      if (!actor || !actor.alive || actor.isZombie || actor.disconnected) return false;
      for (let i = this.currentStage + 1; i < this.stages.length; i++) {
        const lockedStage = this.stages[i];
        if (_distXZ(actor.pos, lockedStage.pos) <= lockedStage.radius) {
          const safeStage = this.stages[Math.min(this.unlockedCheckpointIdx, this.currentStage)] || this.stages[0];
          const safePos = _toThreeVec3(safeStage.pos);
          if (actor.pos && typeof actor.pos.copy === 'function') actor.pos.copy(safePos);
          else actor.pos = safePos;
          this.antiSkipBlocks += 1;
          return true;
        }
      }
      return false;
    }

    _advanceToStage(nextIdx) {
      if (nextIdx >= this.stages.length) {
        this.endRound('CT', '人类成功搭乘撤离载具逃出生天！');
        return;
      }
      this.currentStage = nextIdx;
      this.unlockedCheckpointIdx = Math.max(this.unlockedCheckpointIdx, nextIdx - 1);
      this.stageActivated = false;
      this.activeActivatorId = null;
      const st = this.stages[nextIdx];
      this.gateOpen = st.type === 'checkpoint_advance' || st.type === 'extract';
      this.stageTimer = st.type === 'hold_elevator' ? (st.holdSec || this.elevatorWaitSec) : 0;
      if (st.type === 'hold_elevator') {
        // 机关已启动后自动开始电梯倒计时，任何成员断线/感染均不锁死
        this.stageActivated = true;
      }
      this.extractProgress = 0;
    }

    infectActor(victim, attacker, isMother) {
      if (!victim || victim.isZombie) return;
      // 若原触发者被感染，立即释放激活锁，不锁死关卡
      if (this.activeActivatorId === victim.id) this.activeActivatorId = null;

      victim.alive = true;
      victim.team = 'T';
      victim.isZombie = true;
      victim.isMotherZombie = !!isMother;
      victim.isInfected = true;
      victim.isMotherInfected = !!isMother;
      victim.respawnAt = 0;
      // #19: 感染转阵营时推进 spawnSeq 并清空 killedSq，防止同序列存活镜像因旧死亡记录再次判死
      if (typeof victim.bumpSpawnSeq === 'function') {
        victim.bumpSpawnSeq();
      } else {
        victim.spawnSeq = ((Number(victim.spawnSeq) || 0) + 1) & 0xff || 1;
        victim.killedSq = -1;
      }
      victim.maxHp = isMother ? 3600 : 2200;
      victim.hp = victim.maxHp;
      victim.armor = 0;
      victim.helmet = false;
      victim.ducked = false;
      victim.duckAmt = 0;
      victim.sliding = false;
      victim.slideAmt = 0;
      if (victim.inv) {
        victim.inv.primary = null;
        victim.inv.secondary = null;
        victim.inv.zeus = null;
        victim.inv.throwingKnife = null;
        victim.inv.nades = _emptyNades();
        victim.inv.knife = _makeWeaponInst('zombie_claws', 'knife');
      }
      if (typeof victim.switchTo === 'function') victim.switchTo('knife', true);
      if (this.g && typeof this.g.clearActorRagdoll === 'function') {
        this.g.clearActorRagdoll(victim);
      }
      if (victim.model && victim.model.root) {
        victim.model.root.visible = true;
      }
      if (typeof FunModes !== 'undefined' && typeof FunModes.applyZombieModelStyle === 'function') {
        FunModes.applyZombieModelStyle(victim, !!isMother);
      }
      if (this.g && typeof this.g.syncHitbox === 'function') {
        this.g.syncHitbox(victim, true);
      }
      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({
          t: 'escape_infect',
          id: victim.id,
          spawnSeq: victim.spawnSeq,
          clearRagdoll: true,
          isMother: !!isMother,
        });
      }
      void attacker;
    }

    // 防软锁核心：关键触发者/领跑者断线后，已启动倒计时照常走完，未启动机关立即释放给其余人类
    onDisconnect(actor) {
      if (!actor) return;
      if (this.activeActivatorId === actor.id) {
        this.activeActivatorId = null;
      }
      // 若唯一感染者断线且仍在 live 阶段，从落后人类/机器人中补位避免感染阵营真空锁死
      if (this.phase === 'live' && actor.isZombie && this.g && Array.isArray(this.g.actors)) {
        const remainZombies = this.g.actors.filter((a) => a !== actor && !a.disconnected && a.isZombie).length;
        if (remainZombies === 0) {
          const candidates = this.g.actors.filter((a) => a !== actor && !a.disconnected && a.alive && !a.isZombie);
          if (candidates.length > 1) {
            const botFirst = candidates.find((a) => a.isBot) || candidates[candidates.length - 1];
            this.infectActor(botFirst, null, true);
          }
        }
      }
    }

    onKill(victim, killer) {
      if (!victim) return;
      if (victim.isZombie) {
        victim.respawnAt = ((this.g && this.g.time) || 0) + this.zombieRespawnSec;
      } else {
        victim.alive = true;
        this.infectActor(victim, killer, false);
      }
    }

    _beginOutbreak() {
      const g = this.g;
      this.phase = 'live';
      this.t = this.roundDur;
      const alive = ((g && g.actors) || []).filter((a) => a && a.alive && !a.disconnected);
      if (alive.length < 2) return;
      const mother = alive.find((a) => a.isBot) || alive[alive.length - 1];
      this.infectActor(mother, null, true);
      // 母体出生在路线后方形成追击压力
      const backSp = _toThreeVec3((g && g.map && g.map.spawns && g.map.spawns.T && g.map.spawns.T[0]) || this.stages[0].pos);
      if (typeof mother.spawnAt === 'function') mother.spawnAt(backSp, 0);
      else mother.pos = backSp;
      if (typeof FunModes !== 'undefined' && typeof FunModes.applyZombieModelStyle === 'function') {
        FunModes.applyZombieModelStyle(mother, true);
      }
    }

    canBuy() { return false; }
    timeLeft() { return Math.max(0, this.t); }

    tick(dt) {
      const g = this.g;
      if (this.phase === 'over') return;
      if (this.phase === 'post') {
        this.t -= dt;
        if (this.t <= 0) {
          if (this.score.CT >= this.roundsToWin || this.score.T >= this.roundsToWin) this.finish();
          else this.startRound();
        }
        return;
      }

      this.t -= dt;
      if (this.phase === 'setup') {
        if (this.t <= 0) this._beginOutbreak();
        return;
      }

      const actors = (g && g.actors) || [];
      const aliveHumans = [];
      for (const a of actors) {
        if (!a || a.disconnected) continue;
        if (a.isZombie) {
          if (!a.alive && a.respawnAt && g.time >= a.respawnAt) {
            a.respawnAt = 0;
            const zSp = _toThreeVec3(this.stages[Math.max(0, this.unlockedCheckpointIdx)].pos);
            if (typeof a.spawnAt === 'function') a.spawnAt(zSp, 0);
            else { a.pos = zSp; a.alive = true; }
            a.hp = a.maxHp || 2200;
          }
        } else if (a.alive) {
          aliveHumans.push(a);
          this.enforceStageBarrier(a);
        }
      }

      if (aliveHumans.length === 0) {
        this.endRound('T', '所有逃生者均已被感染！');
        return;
      }

      const st = this.stages[this.currentStage];
      if (st) {
        if (st.type === 'switch') {
          for (const h of aliveHumans) {
            if (_distXZ(h.pos, st.pos) <= st.radius) {
              this.activateSwitch(h);
              break;
            }
          }
        } else if (st.type === 'hold_elevator') {
          if (!this.stageActivated) {
            for (const h of aliveHumans) {
              if (_distXZ(h.pos, st.pos) <= st.radius) {
                this.activateSwitch(h);
                break;
              }
            }
          }
          if (this.stageActivated) {
            // 电梯倒计时独立推进，不因最初触发者掉线或感染而锁死
            this.stageTimer = Math.max(0, this.stageTimer - dt);
            if (this.stageTimer <= 0) {
              this.gateOpen = true;
              this._advanceToStage(this.currentStage + 1);
            }
          }
        } else if (st.type === 'checkpoint_advance') {
          for (const h of aliveHumans) {
            if (_distXZ(h.pos, st.pos) <= st.radius) {
              this.tryTriggerStage(h, this.currentStage);
              break;
            }
          }
        } else if (st.type === 'extract') {
          const inSafe = aliveHumans.some((h) => _distXZ(h.pos, st.pos) <= st.radius);
          if (inSafe) {
            this.extractProgress += dt;
            if (this.extractProgress >= (st.holdSec || this.extractHoldSec)) {
              this.endRound('CT', '人类坚守安全区完成限时撤离！');
              return;
            }
          }
        }
      }

      if (this.t <= 0) {
        this.endRound('T', '撤离超时，人类未能逃离感染区！');
      }
    }

    endRound(winner, reason) {
      if (this.phase !== 'live') return;
      this.phase = 'post';
      this.t = 4.0;
      if (winner === 'CT' || winner === 'T') this.score[winner] += 1;
      if (this.g && typeof this.g.center === 'function') {
        this.g.center([
          winner === 'CT' ? '突围成功！' : '感染拦截胜利！',
          winner === 'CT' ? 'win-ct' : 'win-t',
          3.8,
          reason,
        ]);
      }
    }

    finish() {
      if (this.phase === 'over') return;
      this.phase = 'over';
      this.winner = this.score.CT >= this.score.T ? 'CT' : 'T';
      if (this.g) {
        this.g.over = true;
        this.g.frozen = true;
        this.g.noFire = true;
        if (typeof this.g.archiveMatch === 'function') this.g.archiveMatch(this.winner);
      }
    }

    getSnapshot() {
      const st = this.stages[this.currentStage] || this.stages[0];
      const actors = (this.g && this.g.actors) || [];
      let humansAlive = 0;
      let infectedAlive = 0;
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.isZombie) infectedAlive++;
        else humansAlive++;
      }
      const holdSec = Math.max(0.001, Number(this.extractHoldSec) || 10);
      const extractSec = Math.max(0, Math.round((Number(this.extractProgress) || 0) * 1000) / 1000);
      const extractRatio = Math.round(_clamp(extractSec / holdSec, 0, 1) * 10000) / 10000;
      const extractPct = Math.round(extractRatio * 1000) / 10;
      return {
        mode: 'escape',
        phase: this.phase,
        round: this.round,
        score: { CT: this.score.CT, T: this.score.T },
        timeLeft: Math.max(0, Math.round(this.timeLeft() * 10) / 10),
        stageIndex: this.currentStage,
        stageCount: this.stages.length,
        stageName: st ? st.name : '',
        stageType: st ? st.type : '',
        unlockedCheckpointIdx: this.unlockedCheckpointIdx,
        stageActivated: this.stageActivated,
        timerLeft: Math.round(this.stageTimer * 10) / 10,
        gateOpen: this.gateOpen,
        humansAlive,
        infectedAlive,
        extractSec,
        extractHoldSec: this.extractHoldSec,
        extractProgress: extractRatio,
        extractPct,
        winner: this.winner,
      };
    }

    applySnapshot(snap) {
      if (!snap || snap.mode !== 'escape') return;
      this.phase = snap.phase || this.phase;
      this.round = Number(snap.round) || this.round;
      if (snap.score) this.score = { CT: Number(snap.score.CT) || 0, T: Number(snap.score.T) || 0 };
      if (typeof snap.timeLeft === 'number') this.t = snap.timeLeft;
      if (typeof snap.stageIndex === 'number') this.currentStage = snap.stageIndex;
      if (typeof snap.unlockedCheckpointIdx === 'number') this.unlockedCheckpointIdx = snap.unlockedCheckpointIdx;
      this.stageActivated = !!snap.stageActivated;
      this.stageTimer = Number(snap.timerLeft) || 0;
      this.gateOpen = !!snap.gateOpen;
      if (typeof snap.extractHoldSec === 'number' && snap.extractHoldSec > 0) {
        this.extractHoldSec = snap.extractHoldSec;
      }
      const holdSec = Math.max(0.001, Number(this.extractHoldSec) || 10);
      if (typeof snap.extractSec === 'number' && Number.isFinite(snap.extractSec)) {
        this.extractProgress = Math.max(0, snap.extractSec);
      } else if (typeof snap.extractProgress === 'number' && Number.isFinite(snap.extractProgress)) {
        this.extractProgress = _clamp(snap.extractProgress, 0, 1) * holdSec;
      } else {
        this.extractProgress = 0;
      }
      this.winner = snap.winner || null;
    }

    getHudState() {
      const actors = (this.g && this.g.actors) || [];
      let humansAlive = 0;
      let infectedAlive = 0;
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.isZombie) infectedAlive++;
        else humansAlive++;
      }
      const st = this.stages[this.currentStage] || this.stages[0];
      const holdSec = Math.max(0.001, Number(this.extractHoldSec) || 10);
      const extractSec = Math.max(0, Math.round((Number(this.extractProgress) || 0) * 1000) / 1000);
      const extractRatio = Math.round(_clamp(extractSec / holdSec, 0, 1) * 10000) / 10000;
      const extractPct = Math.round(extractRatio * 1000) / 10;
      return {
        active: true,
        mode: 'escape',
        phase: this.phase,
        round: this.round,
        score: { CT: this.score.CT, T: this.score.T },
        timeLeft: Math.ceil(this.timeLeft()),
        stageIndex: this.currentStage,
        stageCount: this.stages.length,
        stageName: st ? st.name : '',
        stageType: st ? st.type : '',
        timerLeft: Math.ceil(this.stageTimer),
        gateOpen: this.gateOpen,
        humansAlive,
        infectedAlive,
        extractSec,
        extractHoldSec: this.extractHoldSec,
        extractProgress: extractRatio,
        extractPct,
        winner: this.winner,
      };
    }

    dispose() {
      if (this.g && this.g.scene) {
        for (const m of this._meshes) this.g.scene.remove(m);
      }
      this._meshes = [];
    }
  }

  // ==================================================================
  //  M05：捉迷藏 (ModePropHunt, modeId: 'prophunt')
  //    · 伪装尺寸 === 碰撞盒尺寸、禁嵌墙/禁出界、锁定朝向、
  //      定时提示音、猎人误击扣血、最后阶段加速、严格反泄密
  // ==================================================================
  const PROP_CATALOG = Object.freeze({
    crate: Object.freeze({ id: 'crate', name: '军用木箱', shape: 'box', dims: Object.freeze({ w: 1.0, h: 1.0, d: 1.0 }), color: 0x9a6b3e }),
    barrel: Object.freeze({ id: 'barrel', name: '工业铁桶', shape: 'cylinder', dims: Object.freeze({ w: 0.72, h: 1.12, d: 0.72 }), color: 0x3b82f6 }),
    table: Object.freeze({ id: 'table', name: '工作台', shape: 'table', dims: Object.freeze({ w: 1.5, h: 0.82, d: 0.9 }), color: 0x78553a }),
    chair: Object.freeze({ id: 'chair', name: '办公椅', shape: 'chair', dims: Object.freeze({ w: 0.62, h: 0.96, d: 0.62 }), color: 0x475569 }),
    cone: Object.freeze({ id: 'cone', name: '警示锥桶', shape: 'cone', dims: Object.freeze({ w: 0.46, h: 0.74, d: 0.46 }), color: 0xf97316 }),
    pc_desk: Object.freeze({ id: 'pc_desk', name: '战术电脑桌', shape: 'desk', dims: Object.freeze({ w: 1.4, h: 1.15, d: 0.78 }), color: 0x334155 }),
  });
  const PROP_IDS = Object.freeze(Object.keys(PROP_CATALOG));

  function computePropBox(pos, dims, yaw = 0, propId = null, shape = 'box') {
    const p = _vec3(pos);
    const yw = Number.isFinite(Number(yaw)) ? Number(yaw) : 0;
    const hw = dims.w * 0.5;
    const hd = dims.d * 0.5;
    const c = Math.abs(Math.cos(yw));
    const s = Math.abs(Math.sin(yw));
    const cClean = c < 1e-12 ? 0 : c;
    const sClean = s < 1e-12 ? 0 : s;
    const rx = hw * cClean + hd * sClean;
    const rz = hw * sClean + hd * cClean;
    return {
      minX: p.x - rx,
      maxX: p.x + rx,
      minY: p.y,
      maxY: p.y + dims.h,
      minZ: p.z - rz,
      maxZ: p.z + rz,
      cx: p.x,
      cy: p.y + dims.h * 0.5,
      cz: p.z,
      hx: hw,
      hy: dims.h * 0.5,
      hz: hd,
      yaw: yw,
      shape: shape || 'box',
      propId: propId || null,
      dims: { w: dims.w, h: dims.h, d: dims.d },
    };
  }

  function getPropOrientedBox(actor) {
    if (!actor || !actor.isProp) return null;
    const prop = PROP_CATALOG[actor.propId] || PROP_CATALOG.crate;
    const dims = (actor.propDims && typeof actor.propDims.w === 'number') ? actor.propDims : prop.dims;
    const yaw = actor.propFacingLocked
      ? (Number(actor.propLockedYaw) || 0)
      : (Number(actor.yaw) || 0);
    return computePropBox(actor.pos, dims, yaw, prop.id, prop.shape || 'box');
  }

  function _rayBoxLocal(ox, oy, oz, dx, dy, dz, x0, x1, y0, y1, z0, z1, maxDist) {
    let tmin = 0;
    let tmax = maxDist;
    let nx = 0, ny = 0, nz = 0;
    const axes = [
      [ox, dx, x0, x1, 1, 0, 0],
      [oy, dy, y0, y1, 0, 1, 0],
      [oz, dz, z0, z1, 0, 0, 1],
    ];
    for (let i = 0; i < 3; i++) {
      const o = axes[i][0], d = axes[i][1], lo = axes[i][2], hi = axes[i][3];
      if (Math.abs(d) < 1e-8) {
        if (o < lo || o > hi) return null;
      } else {
        let t1 = (lo - o) / d;
        let t2 = (hi - o) / d;
        let sign = -1;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sign = 1; }
        if (t1 > tmin) {
          tmin = t1;
          nx = axes[i][4] * sign;
          ny = axes[i][5] * sign;
          nz = axes[i][6] * sign;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    if (tmin < 0 || tmin > maxDist) return null;
    return { t: tmin, nx, ny, nz };
  }

  function _rayCylinderLocal(ox, oy, oz, dx, dy, dz, r, h, maxDist) {
    let best = null;
    const a = dx * dx + dz * dz;
    if (a > 1e-10) {
      const b = 2 * (ox * dx + oz * dz);
      const c = ox * ox + oz * oz - r * r;
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        const roots = [(-b - sq) / (2 * a), (-b + sq) / (2 * a)];
        for (let i = 0; i < roots.length; i++) {
          const t = roots[i];
          if (t < 0 || t > maxDist) continue;
          const hy = oy + dy * t;
          if (hy >= 0 && hy <= h) {
            const hx = ox + dx * t;
            const hz = oz + dz * t;
            const invR = r > 1e-6 ? 1 / r : 1;
            if (!best || t < best.t) {
              best = { t, nx: hx * invR, ny: 0, nz: hz * invR };
            }
          }
        }
      }
    }
    if (Math.abs(dy) > 1e-8) {
      for (const capY of [0, h]) {
        const t = (capY - oy) / dy;
        if (t < 0 || t > maxDist) continue;
        const hx = ox + dx * t;
        const hz = oz + dz * t;
        if (hx * hx + hz * hz <= r * r + 1e-6) {
          if (!best || t < best.t) {
            best = { t, nx: 0, ny: capY > 0 ? 1 : -1, nz: 0 };
          }
        }
      }
    }
    return best;
  }

  function _rayConeLocal(ox, oy, oz, dx, dy, dz, r, h, maxDist) {
    let best = null;
    const k = h > 1e-6 ? (r / h) : 0.5;
    const k2 = k * k;
    const oyH = oy - h;
    const a = dx * dx + dz * dz - k2 * dy * dy;
    const b = 2 * (ox * dx + oz * dz - k2 * oyH * dy);
    const c = ox * ox + oz * oz - k2 * oyH * oyH;
    const checkT = (t) => {
      if (t < 0 || t > maxDist) return;
      const hy = oy + dy * t;
      if (hy < 0 || hy > h) return;
      const hx = ox + dx * t;
      const hz = oz + dz * t;
      const rl = Math.hypot(hx, hz) || 1;
      const ny = k;
      const nl = Math.hypot(1, ny);
      if (!best || t < best.t) {
        best = { t, nx: (hx / rl) / nl, ny: ny / nl, nz: (hz / rl) / nl };
      }
    };
    if (Math.abs(a) < 1e-10) {
      if (Math.abs(b) > 1e-10) checkT(-c / b);
    } else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        checkT((-b - sq) / (2 * a));
        checkT((-b + sq) / (2 * a));
      }
    }
    if (Math.abs(dy) > 1e-8) {
      const t = (0 - oy) / dy;
      if (t >= 0 && t <= maxDist) {
        const hx = ox + dx * t;
        const hz = oz + dz * t;
        if (hx * hx + hz * hz <= r * r + 1e-6 && (!best || t < best.t)) {
          best = { t, nx: 0, ny: -1, nz: 0 };
        }
      }
    }
    return best;
  }

  function _rayCompositeBoxesLocal(ox, oy, oz, dx, dy, dz, parts, maxDist) {
    let best = null;
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i];
      const hit = _rayBoxLocal(ox, oy, oz, dx, dy, dz, b[0], b[1], b[2], b[3], b[4], b[5], best ? best.t : maxDist);
      if (hit && (!best || hit.t < best.t)) best = hit;
    }
    return best;
  }

  function raycastPropHit(actor, origin, dir, maxDist = 200) {
    if (!actor || !actor.isProp || !actor.alive || !origin || !dir) return null;
    const obox = getPropOrientedBox(actor);
    if (!obox) return null;
    const dLen = Math.hypot(dir.x || 0, dir.y || 0, dir.z || 0);
    if (dLen < 1e-8) return null;
    const wx = (dir.x || 0) / dLen;
    const wy = (dir.y || 0) / dLen;
    const wz = (dir.z || 0) / dLen;

    // 转换到道具局部坐标系（平移至脚底中心，绕 Y 轴逆旋转 -yaw）
    const relX = (origin.x || 0) - obox.cx;
    const relY = (origin.y || 0) - obox.minY;
    const relZ = (origin.z || 0) - obox.cz;
    const cosN = Math.cos(-obox.yaw);
    const sinN = Math.sin(-obox.yaw);
    const ox = relX * cosN - relZ * sinN;
    const oy = relY;
    const oz = relX * sinN + relZ * cosN;
    const dx = wx * cosN - wz * sinN;
    const dy = wy;
    const dz = wx * sinN + wz * cosN;

    const hx = obox.hx;
    const hz = obox.hz;
    const h = obox.dims.h;
    const shape = obox.shape || 'box';
    let hit = null;

    if (shape === 'cylinder') {
      hit = _rayCylinderLocal(ox, oy, oz, dx, dy, dz, Math.min(hx, hz), h, maxDist);
    } else if (shape === 'cone') {
      hit = _rayConeLocal(ox, oy, oz, dx, dy, dz, Math.min(hx, hz), h, maxDist);
    } else if (shape === 'table') {
      const legW = Math.max(0.06, Math.min(hx, hz) * 0.22);
      const topY0 = h * 0.84;
      const parts = [
        [-hx, hx, topY0, h, -hz, hz], // 桌面
        [-hx, -hx + legW, 0, topY0, -hz, -hz + legW],
        [hx - legW, hx, 0, topY0, -hz, -hz + legW],
        [-hx, -hx + legW, 0, topY0, hz - legW, hz],
        [hx - legW, hx, 0, topY0, hz - legW, hz],
      ];
      hit = _rayCompositeBoxesLocal(ox, oy, oz, dx, dy, dz, parts, maxDist);
    } else if (shape === 'chair') {
      const seatY0 = h * 0.42;
      const seatY1 = h * 0.52;
      const backDepth = Math.max(0.08, obox.dims.d * 0.22);
      const legW = Math.max(0.05, Math.min(hx, hz) * 0.24);
      const parts = [
        [-hx, hx, seatY0, seatY1, -hz, hz], // 座垫
        [-hx, hx, seatY1, h, -hz, -hz + backDepth], // 椅背
        [-hx, -hx + legW, 0, seatY0, -hz, -hz + legW],
        [hx - legW, hx, 0, seatY0, -hz, -hz + legW],
        [-hx, -hx + legW, 0, seatY0, hz - legW, hz],
        [hx - legW, hx, 0, seatY0, hz - legW, hz],
      ];
      hit = _rayCompositeBoxesLocal(ox, oy, oz, dx, dy, dz, parts, maxDist);
    } else if (shape === 'desk') {
      const topY0 = h * 0.60;
      const topY1 = h * 0.68;
      const sideW = Math.max(0.08, obox.dims.w * 0.10);
      const parts = [
        [-hx, hx, topY0, topY1, -hz, hz], // 桌面
        [-hx, -hx + sideW, 0, topY0, -hz, hz], // 左侧板
        [hx - sideW, hx, 0, topY0, -hz, hz], // 右侧板
        [-hx * 0.55, hx * 0.55, topY1, h, -hz, -hz * 0.2], // 显示器区域
      ];
      hit = _rayCompositeBoxesLocal(ox, oy, oz, dx, dy, dz, parts, maxDist);
    } else {
      hit = _rayBoxLocal(ox, oy, oz, dx, dy, dz, -hx, hx, 0, h, -hz, hz, maxDist);
    }

    if (!hit) return null;
    const cosP = Math.cos(obox.yaw);
    const sinP = Math.sin(obox.yaw);
    const wnx = hit.nx * cosP - hit.nz * sinP;
    const wnz = hit.nx * sinP + hit.nz * cosP;
    return {
      hit: true,
      t: hit.t,
      dist: hit.t,
      point: {
        x: (origin.x || 0) + wx * hit.t,
        y: (origin.y || 0) + wy * hit.t,
        z: (origin.z || 0) + wz * hit.t,
      },
      normal: { x: wnx, y: hit.ny, z: wnz },
      group: 'chest',
      propId: obox.propId,
      shape,
    };
  }

  function boxesOverlap(a, b) {
    return a.minX < b.maxX && a.maxX > b.minX &&
      a.minY < b.maxY && a.maxY > b.minY &&
      a.minZ < b.maxZ && a.maxZ > b.minZ;
  }

  function validatePropPlacement(pos, propId, world, map, yaw = 0) {
    const prop = PROP_CATALOG[propId];
    if (!prop) return { ok: false, reason: 'invalid_prop' };
    const p = _vec3(pos);
    const box = computePropBox(p, prop.dims, yaw, prop.id, prop.shape || 'box');
    const bounds = _getMapBounds(map);

    if (
      box.minX < bounds.minX || box.maxX > bounds.maxX ||
      box.minY < bounds.minY || box.maxY > bounds.maxY ||
      box.minZ < bounds.minZ || box.maxZ > bounds.maxZ
    ) {
      return { ok: false, reason: 'out_of_bounds', box };
    }

    // 与世界固体 AABB 碰撞检测（忽略脚下地板顶面 y1 <= p.y + 0.05）
    const worldBoxes = (world && Array.isArray(world.boxes)) ? world.boxes : [];
    const probe = {
      minX: box.minX + 0.01,
      maxX: box.maxX - 0.01,
      minY: box.minY + 0.06,
      maxY: box.maxY - 0.02,
      minZ: box.minZ + 0.01,
      maxZ: box.maxZ - 0.01,
    };
    for (const wb of worldBoxes) {
      if (!wb || wb.disabled || wb.broken) continue;
      const b = {
        minX: wb.x0 !== undefined ? wb.x0 : (wb.min ? wb.min[0] : wb.minX),
        minY: wb.y0 !== undefined ? wb.y0 : (wb.min ? wb.min[1] : wb.minY),
        minZ: wb.z0 !== undefined ? wb.z0 : (wb.min ? wb.min[2] : wb.minZ),
        maxX: wb.x1 !== undefined ? wb.x1 : (wb.max ? wb.max[0] : wb.maxX),
        maxY: wb.y1 !== undefined ? wb.y1 : (wb.max ? wb.max[1] : wb.maxY),
        maxZ: wb.z1 !== undefined ? wb.z1 : (wb.max ? wb.max[2] : wb.maxZ),
      };
      if (typeof b.minX !== 'number' || typeof b.maxX !== 'number') continue;
      if (b.maxY <= p.y + 0.05) continue; // 地面支撑面
      if (boxesOverlap(probe, b)) {
        return { ok: false, reason: 'clip_wall', box };
      }
    }
    return { ok: true, box, dims: { w: prop.dims.w, h: prop.dims.h, d: prop.dims.d }, prop };
  }

  class ModePropHunt {
    constructor(g, opts) {
      this.g = g;
      this.id = 'prophunt';
      this.title = '捉迷藏';
      this.infiniteMoney = true;
      this.showMoney = false;
      this.spectateAllowed = true;

      const cfg = Object.assign({}, (g && g.opts && g.opts.prophunt) || {}, opts || {});
      this.hideDur = Number(cfg.hideDur) >= 0 ? Number(cfg.hideDur) : 25;
      this.roundDur = Number(cfg.roundDur) || 180;
      this.roundsToWin = Number(cfg.roundsToWin) || 4;
      this.hintIntervalSec = Number(cfg.hintIntervalSec) || 25;
      this.finalPhaseSec = Number(cfg.finalPhaseSec) || 30;
      this.finalHintIntervalSec = Number(cfg.finalHintIntervalSec) || 10;
      this.missPenaltyHp = Math.max(1, Number(cfg.missPenaltyHp) || 10);
      this.finalHunterSpeedMul = Number(cfg.finalHunterSpeedMul) || 1.20;
      this.finalHiderSpeedMul = Number(cfg.finalHiderSpeedMul) || 1.15;

      this.score = { CT: 0, T: 0 }; // CT=猎人, T=躲藏者(道具)
      this.round = 0;
      this.phase = 'hide'; // 'hide' | 'live' | 'post' | 'over'
      this.t = this.hideDur;
      this.hintTimer = this.hintIntervalSec;
      this.hintsEmitted = [];
      this.winner = null;
    }

    setup() {
      const g = this.g;
      if (g && typeof g.createActor === 'function') {
        const size = _clamp((g.opts && g.opts.size) || 4, 1, 5);
        for (const team of ['CT', 'T']) {
          const cur = typeof g.humans === 'function' ? g.humans(team) : g.actors.filter((a) => a.team === team && !a.isBot).length;
          const need = Math.max(0, size - cur);
          for (let i = 0; i < need; i++) {
            g.createActor(team, true, typeof g.botName === 'function' ? g.botName(team, i) : `${team}_PH_${i + 1}`);
          }
        }
      }
      this.startRound();
    }

    startRound() {
      const g = this.g;
      this.round += 1;
      this.hintsEmitted = [];
      const ctSpawns = (g && g.map && g.map.spawns && g.map.spawns.CT) || [{ x: -20, y: 0, z: -20 }];
      const tSpawns = (g && g.map && g.map.spawns && g.map.spawns.T) || [{ x: 20, y: 0, z: 20 }];

      let ci = 0;
      let ti = 0;
      for (const a of (g && g.actors) || []) {
        if (!a) continue;
        const isHunter = a.team === 'CT';
        a.isHunter = isHunter;
        a.isProp = !isHunter;
        a.propFacingLocked = false;
        a.propLockedYaw = 0;
        a.maxHp = 100;
        a.hp = 100;
        a.armor = isHunter ? 100 : 0;
        a.helmet = isHunter;
        if (typeof a.stripForNewGame === 'function') a.stripForNewGame();
        if (isHunter) {
          if (a.inv) {
            a.inv.primary = _makeWeaponInst('mp9', 'p90');
            a.inv.secondary = _makeWeaponInst('usp', 'p250');
          }
          a.propId = null;
          a.propDims = null;
          a.propBox = null;
          const sp = _toThreeVec3(ctSpawns[ci++ % ctSpawns.length]);
          if (typeof a.spawnAt === 'function') a.spawnAt(sp, 0);
          else { a.pos = sp; a.alive = true; }
          if (typeof a.switchTo === 'function') a.switchTo('primary', true);
        } else {
          if (a.inv) {
            a.inv.primary = null;
            a.inv.secondary = null;
            a.inv.zeus = null;
            a.inv.nades = _emptyNades();
          }
          const sp = _toThreeVec3(tSpawns[ti++ % tSpawns.length]);
          if (typeof a.spawnAt === 'function') a.spawnAt(sp, Math.PI);
          else { a.pos = sp; a.alive = true; }
          const initialProp = _pick(PROP_IDS) || 'crate';
          const res = this.disguiseAs(a, initialProp);
          if (!res.ok) {
            a.propId = 'cone';
            a.propDims = Object.assign({}, PROP_CATALOG.cone.dims);
            a.propBox = computePropBox(a.pos, PROP_CATALOG.cone.dims);
          }
        }
      }

      this.phase = 'hide';
      this.t = this.hideDur;
      this.hintTimer = this.hintIntervalSec;
      if (g && typeof g.center === 'function') {
        g.center([`捉迷藏 · 第 ${this.round} 回合`, 'win-ct', 3.4, `躲藏方有 ${this.hideDur} 秒伪装藏身 · 猎人误击扣 ${this.missPenaltyHp} HP`]);
      }
    }

    disguiseAs(actor, propId) {
      if (!actor || !actor.alive || !actor.isProp) return { ok: false, reason: 'not_hider' };
      const effYaw = this.getEffectivePropYaw(actor);
      const check = validatePropPlacement(actor.pos, propId, this.g && this.g.world, this.g && this.g.map, effYaw);
      if (!check.ok) return check;
      actor.propId = propId;
      actor.propDisguiseId = propId;
      actor.propDims = Object.assign({}, check.dims);
      actor.propBox = check.box;
      actor._propSafeYaw = effYaw;
      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({ t: 'prophunt_disguise', id: actor.id, propId, dims: check.dims, yaw: effYaw });
      }
      return { ok: true, prop: check.prop, dims: check.dims, box: check.box };
    }

    getPropOrientedBox(actor) {
      return getPropOrientedBox(actor);
    }

    getPropCollisionBox(actor) {
      if (!actor || !actor.isProp) return null;
      const prop = PROP_CATALOG[actor.propId] || PROP_CATALOG.crate;
      const dims = (actor.propDims && typeof actor.propDims.w === 'number') ? actor.propDims : prop.dims;
      const effYaw = actor.propFacingLocked ? (Number(actor.propLockedYaw) || 0) : 0;
      return computePropBox(actor.pos, dims, effYaw, prop.id, prop.shape || 'box');
    }

    raycastPropHit(actor, origin, dir, maxDist = 200) {
      return raycastPropHit(actor, origin, dir, maxDist);
    }

    validatePlacement(pos, propId, yaw = 0) {
      return validatePropPlacement(pos, propId, this.g && this.g.world, this.g && this.g.map, yaw);
    }

    toggleLockFacing(actor) {
      if (!actor || !actor.alive || !actor.isProp) return false;
      const nextLocked = !actor.propFacingLocked;
      if (nextLocked) {
        const curYaw = typeof actor.yaw === 'number' ? actor.yaw : 0;
        let lockYaw = curYaw;
        if (typeof actor.resolvePropRotation === 'function') {
          const rot = actor.resolvePropRotation(curYaw, Number.isFinite(actor._propSafeYaw) ? actor._propSafeYaw : curYaw);
          if (rot && Number.isFinite(rot.yaw)) lockYaw = rot.yaw;
        } else if (actor.propId) {
          const check = validatePropPlacement(actor.pos, actor.propId, this.g && this.g.world, this.g && this.g.map, curYaw);
          if (!check.ok && Number.isFinite(actor._propSafeYaw)) lockYaw = actor._propSafeYaw;
        }
        actor.propLockedYaw = lockYaw;
        actor._propSafeYaw = lockYaw;
        actor.propFacingLocked = true;
      } else {
        const prevLocked = Number(actor.propLockedYaw) || 0;
        actor.propFacingLocked = false;
        if (typeof actor.resolvePropRotation === 'function') {
          const rot = actor.resolvePropRotation(typeof actor.yaw === 'number' ? actor.yaw : prevLocked, prevLocked);
          if (rot && rot.clamped) actor.yaw = rot.yaw;
        } else if (actor.propId) {
          const check = validatePropPlacement(actor.pos, actor.propId, this.g && this.g.world, this.g && this.g.map, typeof actor.yaw === 'number' ? actor.yaw : prevLocked);
          if (!check.ok) actor.yaw = prevLocked;
        }
      }
      actor.propBox = this.getPropOrientedBox(actor);
      return actor.propFacingLocked;
    }

    getEffectivePropYaw(actor) {
      if (!actor) return 0;
      return actor.propFacingLocked ? (actor.propLockedYaw || 0) : (actor.yaw || 0);
    }

    isFinalPhase() {
      return this.phase === 'live' && this.timeLeft() <= this.finalPhaseSec;
    }

    getSpeedMultiplier(actor) {
      if (!actor || !this.isFinalPhase()) return 1.0;
      return actor.isHunter ? this.finalHunterSpeedMul : this.finalHiderSpeedMul;
    }

    // 猎人误击空地/假物体扣除 HP
    onHunterMissShot(hunter, hitPos) {
      if (this.phase !== 'live') return { applied: false, penaltyHp: 0 };
      if (!hunter || !hunter.alive || !hunter.isHunter) return { applied: false, penaltyHp: 0 };
      const penalty = this.missPenaltyHp;
      hunter.hp = Math.max(0, (hunter.hp || 0) - penalty);
      let died = false;
      if (hunter.hp <= 0) {
        hunter.alive = false;
        died = true;
      }
      if (this.g && typeof this.g.emit === 'function') {
        this.g.emit({ t: 'prophunt_miss', hunterId: hunter.id, penaltyHp: penalty, hp: hunter.hp, p: hitPos ? [hitPos.x, hitPos.y, hitPos.z] : null });
      }
      return { applied: true, penaltyHp: penalty, hpAfter: hunter.hp, died };
    }

    // 严格反泄密：敌方猎人及观战席绝对不可看到躲藏者头顶名字或雷达红点
    shouldHideNametag(viewer, target) {
      if (!target || !target.isProp) return false;
      if (!viewer) return true;
      if (viewer === target) return false;
      if (viewer.isSpectator || viewer.role === 'spec') return true;
      if (viewer.isHunter || viewer.team !== target.team) return true;
      return false;
    }

    shouldHideRadarDot(viewer, target) {
      return this.shouldHideNametag(viewer, target);
    }

    getSpectatorFilter(viewer) {
      const isSpec = !viewer || !!viewer.isSpectator || viewer.role === 'spec' || viewer.role === 'spectator';
      const isHiderTeammate = !isSpec && !!(viewer.isProp || viewer.team === 'T');
      if (isHiderTeammate) {
        return {
          hideHiders: false,
          allowFreeCam: false,
          allowedTargets: 'hiders_only',
          hideNametags: false,
          hideRadarDots: false,
          redactHiderPositions: false,
        };
      }
      return {
        hideHiders: true,
        allowFreeCam: false,
        allowedTargets: 'hunters_only',
        hideNametags: true,
        hideRadarDots: true,
        redactHiderPositions: true,
      };
    }

    // 严格判定某位观察者（猎手 / 躲藏队友 / 观战席）在当前时刻是否合法可见目标躲藏者
    isHiderVisibleTo(viewer, target, worldOverride) {
      if (!target) return false;
      const targetIsHider = !!(target.isProp || target.team === 'T');
      if (!targetIsHider) return true;
      if (this.phase === 'post' || this.phase === 'over') return true;
      if (!target.alive) return true;
      if (!viewer) return false;
      if (viewer === target) return true;
      if (viewer.isSpectator || viewer.role === 'spec' || viewer.role === 'spectator') return false;
      if (viewer.isProp || viewer.team === 'T') return true;
      // 躲藏准备阶段：猎手绝对不可收到任何存活躲藏者的位置或伪装状态
      if (this.phase === 'hide') return false;
      if (target._propRevealedUntil && this.g && this.g.time <= target._propRevealedUntil) return true;
      const world = worldOverride || (this.g && this.g.world) || null;
      if (!world || typeof world.clear !== 'function' || !viewer.pos || !target.pos) return false;
      const eye = (typeof viewer.eyePos === 'function')
        ? viewer.eyePos()
        : { x: viewer.pos.x, y: viewer.pos.y + 1.55, z: viewer.pos.z };
      const propH = (target.propDims && Number.isFinite(target.propDims.h))
        ? Math.max(0.35, target.propDims.h)
        : 0.9;
      const tx = target.pos.x;
      const ty = target.pos.y;
      const tz = target.pos.z;
      return Boolean(
        world.clear(eye.x, eye.y, eye.z, tx, ty + propH * 0.5, tz) ||
        world.clear(eye.x, eye.y, eye.z, tx, ty + propH * 0.85, tz)
      );
    }

    canBuy() { return false; }
    timeLeft() { return Math.max(0, this.t); }

    _emitHints() {
      const actors = (this.g && this.g.actors) || [];
      const emitted = [];
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected || !a.isProp) continue;
        const ev = { actorId: a.id, pos: _vec3(a.pos), t: (this.g && this.g.time) || 0 };
        emitted.push(ev);
        if (this.g && typeof this.g.playAt === 'function') {
          this.g.playAt('ping', _toThreeVec3(a.pos), { vol: 0.72, ref: 6, maxDist: 34, src: a.id, srcId: a.id, propHint: true });
        }
        if (this.g && typeof this.g.emit === 'function') {
          this.g.emit({ t: 'prophunt_hint', id: a.id, srcId: a.id, maxDist: 34, p: [ev.pos.x, ev.pos.y, ev.pos.z] });
        }
      }
      if (emitted.length) this.hintsEmitted.push({ t: (this.g && this.g.time) || 0, count: emitted.length, finalPhase: this.isFinalPhase() });
      return emitted;
    }

    tick(dt) {
      const g = this.g;
      if (this.phase === 'over') return;
      if (this.phase === 'post') {
        this.t -= dt;
        if (this.t <= 0) {
          if (this.score.CT >= this.roundsToWin || this.score.T >= this.roundsToWin) this.finish();
          else this.startRound();
        }
        return;
      }

      this.t -= dt;
      if (this.phase === 'hide') {
        if (this.t <= 0) {
          this.phase = 'live';
          this.t = this.roundDur;
          this.hintTimer = this.hintIntervalSec;
        }
        return;
      }

      // 躲藏者实时边界防越界/防嵌墙校正 + 更新碰撞盒
      let hidersAlive = 0;
      let huntersAlive = 0;
      for (const a of (g && g.actors) || []) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.isProp) {
          hidersAlive++;
          const obox = this.getPropOrientedBox(a);
          a.propBox = obox;
          const b = _getMapBounds(g && g.map);
          const padX = obox ? (obox.maxX - obox.minX) * 0.5 : 0.5;
          const padZ = obox ? (obox.maxZ - obox.minZ) * 0.5 : 0.5;
          if (a.pos) {
            a.pos.x = _clamp(a.pos.x, b.minX + padX, b.maxX - padX);
            a.pos.z = _clamp(a.pos.z, b.minZ + padZ, b.maxZ - padZ);
            a.propBox = this.getPropOrientedBox(a);
          }
        } else if (a.isHunter) {
          huntersAlive++;
        }
      }

      // 定时提示音（终局阶段缩短间隔）
      const activeInterval = this.isFinalPhase() ? this.finalHintIntervalSec : this.hintIntervalSec;
      if (this.hintTimer > activeInterval) this.hintTimer = activeInterval;
      this.hintTimer -= dt;
      if (this.hintTimer <= 0) {
        this._emitHints();
        this.hintTimer = activeInterval;
      }

      if (hidersAlive === 0) {
        this.endRound('CT', '猎人找出并清除了所有伪装道具！');
      } else if (huntersAlive === 0) {
        this.endRound('T', '所有猎人倒下，躲藏方获胜！');
      } else if (this.t <= 0) {
        this.endRound('T', '倒计时结束，躲藏方成功潜伏！');
      }
    }

    endRound(winner, reason) {
      if (this.phase !== 'live') return;
      this.phase = 'post';
      this.t = 4.0;
      if (winner === 'CT' || winner === 'T') this.score[winner] += 1;
      if (this.g && typeof this.g.center === 'function') {
        this.g.center([winner === 'CT' ? '猎人阵营获胜！' : '伪装阵营获胜！', winner === 'CT' ? 'win-ct' : 'win-t', 3.6, reason]);
      }
    }

    finish() {
      if (this.phase === 'over') return;
      this.phase = 'over';
      this.winner = this.score.CT >= this.score.T ? 'CT' : 'T';
      if (this.g) {
        this.g.over = true;
        this.g.frozen = true;
        this.g.noFire = true;
        if (typeof this.g.archiveMatch === 'function') this.g.archiveMatch(this.winner);
      }
    }

    getSnapshot(viewerRole = 'spec') {
      // 严格白名单脱敏：仅 host 与 hider 允许看到存活躲藏者列表；
      // 'public' / 'hunter' / 'spec' / 'spectator' / 任意未知角色一律完整脱敏。
      const normRole = typeof viewerRole === 'string' ? viewerRole.trim().toLowerCase() : 'spec';
      const canSeeHiders = normRole === 'host' || normRole === 'hider';
      const redact = !canSeeHiders;
      const actors = (this.g && this.g.actors) || [];
      let hidersAlive = 0;
      let huntersAlive = 0;
      const hiders = [];
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.isProp) {
          hidersAlive++;
          if (!redact) {
            hiders.push({
              id: a.id,
              propId: a.propId || 'crate',
              facingLocked: !!a.propFacingLocked,
              lockedYaw: a.propLockedYaw || 0,
              pos: [a.pos.x, a.pos.y, a.pos.z],
            });
          }
        } else if (a.isHunter) {
          huntersAlive++;
        }
      }
      return {
        mode: 'prophunt',
        phase: this.phase,
        round: this.round,
        score: { CT: this.score.CT, T: this.score.T },
        timeLeft: Math.max(0, Math.round(this.timeLeft() * 10) / 10),
        finalPhase: this.isFinalPhase(),
        finalHunterSpeedMul: this.finalHunterSpeedMul,
        finalHiderSpeedMul: this.finalHiderSpeedMul,
        hintCooldown: Math.max(0, Math.round(this.hintTimer * 10) / 10),
        hidersAlive,
        huntersAlive,
        hidersRedacted: redact,
        ...(redact ? {} : { hiders }),
        winner: this.winner,
      };
    }

    applySnapshot(snap) {
      if (!snap || snap.mode !== 'prophunt') return;
      this.phase = snap.phase || this.phase;
      this.round = Number(snap.round) || this.round;
      if (snap.score) this.score = { CT: Number(snap.score.CT) || 0, T: Number(snap.score.T) || 0 };
      if (typeof snap.timeLeft === 'number') this.t = snap.timeLeft;
      if (typeof snap.hintCooldown === 'number') this.hintTimer = snap.hintCooldown;
      this.winner = snap.winner || null;
    }

    getHudState() {
      const P = this.g && this.g.player;
      const actors = (this.g && this.g.actors) || [];
      let hidersAlive = 0;
      let huntersAlive = 0;
      for (const a of actors) {
        if (!a || !a.alive || a.disconnected) continue;
        if (a.isProp) hidersAlive++;
        else if (a.isHunter) huntersAlive++;
      }
      return {
        active: true,
        mode: 'prophunt',
        phase: this.phase,
        round: this.round,
        score: { CT: this.score.CT, T: this.score.T },
        timeLeft: Math.ceil(this.timeLeft()),
        finalPhase: this.isFinalPhase(),
        localRole: P && P.isProp ? 'hider' : 'hunter',
        disguiseId: P && P.isProp ? (P.propId || 'crate') : null,
        facingLocked: !!(P && P.propFacingLocked),
        hintCooldown: Math.ceil(Math.max(0, this.hintTimer)),
        missPenaltyHp: this.missPenaltyHp,
        hidersAlive,
        huntersAlive,
        props: PROP_IDS.map((id) => PROP_CATALOG[id]),
        winner: this.winner,
      };
    }

    dispose() {}
  }

  // ==================================================================
  //  M06：同装对决扩展娱乐组合 & 无限投掷娱乐规则 (kitVersion: 2)
  // ==================================================================
  const KIT_VERSION_V8 = 1;
  const KIT_VERSION_V9 = 2;
  const KIT_VERSION_MAX = KIT_VERSION_V9;
  const SUPPORTED_KIT_VERSIONS = Object.freeze([KIT_VERSION_V8, KIT_VERSION_V9]);
  const MAX_ACTIVE_NADES = 12;
  const NADE_THROW_COOLDOWN_SEC = 1.2;
  const NADE_REFILL_DELAY_SEC = 1.6;

  const V8_KITS_MIRROR = Object.freeze({
    pistol01: Object.freeze({ primary: null, secondary: 'deagle', secondaryReserve: 35, helmet: false, nades: Object.freeze(['flash']) }),
    rifle01: Object.freeze({ primary: 'ak47', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: Object.freeze(['smoke', 'flash']) }),
    smg01: Object.freeze({ primary: 'p90', secondary: 'usp', secondaryReserve: 24, helmet: true, nades: Object.freeze(['flash', 'flash']) }),
    shotgun01: Object.freeze({ primary: 'xm1014', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: Object.freeze(['smoke', 'he']) }),
    sniper01: Object.freeze({ primary: 'awp', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: Object.freeze(['flash']) }),
    light01: Object.freeze({ primary: 'famas', secondary: 'glock', secondaryReserve: 40, helmet: false, nades: Object.freeze(['flash', 'smoke']) }),
  });

  const EXTENDED_KITS = Object.freeze({
    akimbo_smoke01: Object.freeze({
      primary: null,
      secondary: 'elite',
      fallbackSecondary: 'glock',
      secondaryReserve: 120,
      helmet: true,
      nades: Object.freeze(['smoke', 'smoke']),
      label: '双持加烟',
    }),
    melee_taser01: Object.freeze({
      primary: null,
      secondary: null,
      secondaryReserve: 0,
      melee: 'karambit',
      fallbackMelee: 'knife',
      zeus: true,
      helmet: true,
      nades: Object.freeze(['smoke', 'flash']),
      label: '近战加电击',
    }),
    nade_fest01: Object.freeze({
      primary: null,
      secondary: 'p250',
      fallbackSecondary: 'glock',
      secondaryReserve: 26,
      helmet: true,
      nades: Object.freeze(['he', 'flash', 'smoke']),
      requiresRule: 'infinite_nades',
      label: '无限投掷狂欢',
    }),
  });

  const INFINITE_NADES_RULE = Object.freeze({
    id: 'infinite_nades',
    name: '无限投掷（娱乐）',
    nonRankedOnly: true,
    maxActiveNades: MAX_ACTIVE_NADES,
    refillDelaySec: NADE_REFILL_DELAY_SEC,
    throwCooldownSec: NADE_THROW_COOLDOWN_SEC,
  });

  function _kitSig(k) {
    const nades = Array.isArray(k.nades) ? k.nades.slice().sort().join(',') : '';
    return `${k.primary || ''}|${k.secondary || ''}|${k.zeus ? 'zeus' : ''}|${nades}|${k.requiresRule || ''}`;
  }

  function compareExtendedKitsAgainstV8() {
    const baseKits = (typeof SameLoadout !== 'undefined' && SameLoadout && SameLoadout.kits) ? SameLoadout.kits : V8_KITS_MIRROR;
    const v8Ids = Object.keys(baseKits);
    const v8Sigs = new Set(Object.values(baseKits).map(_kitSig));
    const v9Ids = Object.keys(EXTENDED_KITS);
    const duplicates = [];
    const distinctAdded = [];
    for (const kitId of v9Ids) {
      const k = EXTENDED_KITS[kitId];
      if (v8Ids.includes(kitId) || v8Sigs.has(_kitSig(k))) duplicates.push(kitId);
      else distinctAdded.push(kitId);
    }
    return { v8Ids, v9Ids, duplicates, distinctAdded };
  }

  function canUseExtendedSameLoadout(modeId, mutators, opts) {
    const o = opts || {};
    // 严格保持 V8 同装互斥：非回合制模式或含武器类词条一律禁止
    const allowedModes = ['comp', 'elimination', 'wingman', 'retake'];
    if (!allowedModes.includes(modeId)) return false;
    const blocked = ['randomgun', 'pistol', 'sniper', 'scout'];
    if (Array.isArray(mutators)) {
      if (mutators.some((m) => blocked.includes(String(m).trim().toLowerCase()))) return false;
    } else if (mutators && typeof mutators === 'object') {
      if (blocked.some((k) => !!mutators[k])) return false;
    }
    if (o.selectedKitId === 'nade_fest01' && !o.infiniteNades) return false;
    return true;
  }

  function getCombinedSameLoadoutKits(opts) {
    const o = opts || {};
    const base = (typeof SameLoadout !== 'undefined' && SameLoadout && SameLoadout.kits) ? SameLoadout.kits : V8_KITS_MIRROR;
    const out = Object.assign({}, base);
    if (o.extendedKits || o.infiniteNades) {
      out.akimbo_smoke01 = EXTENDED_KITS.akimbo_smoke01;
      out.melee_taser01 = EXTENDED_KITS.melee_taser01;
    }
    if (o.infiniteNades) {
      out.nade_fest01 = EXTENDED_KITS.nade_fest01;
    }
    return out;
  }

  function drawExtendedSameLoadout(md, opts) {
    const o = opts || {};
    const useV9 = !!(o.extendedKits || o.infiniteNades);
    if (!useV9 && typeof SameLoadout !== 'undefined' && SameLoadout && typeof SameLoadout.draw === 'function') {
      return SameLoadout.draw(md);
    }
    const old = md && md.sameLoadout;
    if (old && old.round === md.round) return old;
    const kits = getCombinedSameLoadoutKits(o);
    const ids = Object.keys(kits);
    const pool = ids.filter((id) => !old || id !== old.kitId);
    const kitId = _pick(pool.length ? pool : ids);
    return {
      enabled: true,
      rule: 'sameLoadout',
      round: md ? md.round : 1,
      kitId,
      kitVersion: useV9 ? KIT_VERSION_V9 : KIT_VERSION_V8,
      extendedKits: !!o.extendedKits,
      infiniteNades: !!o.infiniteNades,
      buyLocked: true,
    };
  }

  function equipExtendedSameLoadout(actor, state, opts) {
    if (!actor || !state || !state.kitId) return false;
    const o = Object.assign({ extendedKits: state.kitVersion === KIT_VERSION_V9, infiniteNades: !!state.infiniteNades }, opts || {});
    if (state.kitId === 'nade_fest01' && !o.infiniteNades) return false;
    const kits = getCombinedSameLoadoutKits(o);
    const k = kits[state.kitId];
    if (!k) return false;

    if (!actor.inv) actor.inv = {};
    actor.inv.primary = k.primary ? _makeWeaponInst(k.primary, 'ak47') : null;
    actor.inv.secondary = k.secondary ? _makeWeaponInst(k.secondary, k.fallbackSecondary || 'p250') : null;
    if (actor.inv.secondary && typeof k.secondaryReserve === 'number') {
      actor.inv.secondary.reserve = k.secondaryReserve;
    }
    if (k.melee) {
      actor.inv.knife = _makeWeaponInst(k.melee, k.fallbackMelee || 'knife');
    }
    actor.inv.zeus = k.zeus ? _makeWeaponInst('zeus', 'knife') : null;
    actor.inv.nades = _emptyNades();
    for (const n of k.nades || []) {
      actor.inv.nades[n] = (actor.inv.nades[n] || 0) + 1;
    }
    actor.armor = 100;
    actor.helmet = !!k.helmet;
    actor.lastPurchases = [];
    if (typeof actor.switchTo === 'function') {
      const slot = actor.inv.primary ? 'primary' : actor.inv.secondary ? 'secondary' : (actor.inv.zeus ? 'zeus' : 'knife');
      actor.switchTo(slot, true);
    }
    return true;
  }

  function canSpawnInfiniteNade(activeCount, actor, nowSec, maxCap = MAX_ACTIVE_NADES) {
    const cap = _clamp(Number(maxCap) || MAX_ACTIVE_NADES, 1, MAX_ACTIVE_NADES);
    if ((Number(activeCount) || 0) >= cap) {
      return { allowed: false, reason: 'active_cap_reached', cap };
    }
    const now = typeof nowSec === 'number' ? nowSec : 0;
    const last = actor && typeof actor._lastInfNadeT === 'number' ? actor._lastInfNadeT : -999;
    if (now - last < NADE_THROW_COOLDOWN_SEC) {
      return { allowed: false, reason: 'cooldown', waitSec: Math.max(0, NADE_THROW_COOLDOWN_SEC - (now - last)) };
    }
    return { allowed: true, cap };
  }

  function recordInfiniteNadeThrow(actor, nowSec) {
    if (actor) actor._lastInfNadeT = typeof nowSec === 'number' ? nowSec : 0;
  }

  // ------------------------------------------------------------------
  //  #17 & #32 跨端纯函数：统一移动倍率 & 镜像 HUD 构建器
  // ------------------------------------------------------------------
  function getModeSpeedMultiplier(modeOrSnap, actor, state) {
    if (!modeOrSnap || !actor) return 1.0;
    const modeId = modeOrSnap.id || modeOrSnap.mode || (state && (state.mode || state.id)) || '';
    if (modeId === 'heist') {
      if (typeof modeOrSnap.getCarrySpeedMultiplier === 'function') {
        return Number(modeOrSnap.getCarrySpeedMultiplier(actor)) || 1.0;
      }
      const bags = Array.isArray(modeOrSnap.bags)
        ? modeOrSnap.bags
        : (state && Array.isArray(state.bags) ? state.bags : null);
      if (bags) {
        const carrying = bags.some((b) => b && b.status === 'carried' && b.holderId === actor.id);
        if (carrying) return _clamp(Number(modeOrSnap.carrySpeedMul) || 0.82, 0.55, 0.95);
      }
      return 1.0;
    }
    if (modeId === 'prophunt') {
      if (typeof modeOrSnap.getSpeedMultiplier === 'function') {
        return Number(modeOrSnap.getSpeedMultiplier(actor)) || 1.0;
      }
      const isFinal = !!(modeOrSnap.finalPhase || (state && state.finalPhase));
      if (!isFinal) return 1.0;
      const isHunter = actor.isHunter != null
        ? !!actor.isHunter
        : (actor.isProp != null ? !actor.isProp : actor.team === 'CT');
      const hunterMul = Number(modeOrSnap.finalHunterSpeedMul) || 1.20;
      const hiderMul = Number(modeOrSnap.finalHiderSpeedMul) || 1.15;
      return isHunter ? hunterMul : hiderMul;
    }
    if (typeof modeOrSnap.getSpeedMultiplier === 'function') {
      return Number(modeOrSnap.getSpeedMultiplier(actor)) || 1.0;
    }
    return 1.0;
  }

  const HEIST_VAULT_STATES = Object.freeze(['ready', 'cracking', 'cooldown', 'empty']);
  function normalizeHeistVaultState(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'ready' || s === 'cracking' || s === 'cooldown' || s === 'empty') return s;
    if (s === 'opened' || s === 'looted') return 'empty';
    return 'ready';
  }

  function buildMirrorHudState(modeId, snap, localActor, actors) {
    const id = String(modeId || (snap && snap.mode) || '').toLowerCase();
    const s = snap && typeof snap === 'object' ? snap : {};
    const score = s.score ? { CT: Number(s.score.CT) || 0, T: Number(s.score.T) || 0 } : { CT: 0, T: 0 };
    const timeLeft = typeof s.timeLeft === 'number' ? Math.ceil(Math.max(0, s.timeLeft)) : 0;

    if (id === 'heist') {
      const rawBags = Array.isArray(s.bags) ? s.bags : [];
      let carrierCount = 0;
      let myBag = null;
      const activeBags = [];
      for (let i = 0; i < rawBags.length; i++) {
        const b = rawBags[i];
        if (!b) continue;
        if (b.status === 'carried') {
          carrierCount++;
          if (localActor && b.holderId === localActor.id) myBag = b;
        }
        if (b.status !== 'extracted') activeBags.push(b);
      }
      const aliveCounts = s.aliveCounts && typeof s.aliveCounts === 'object'
        ? { CT: Number(s.aliveCounts.CT) || 0, T: Number(s.aliveCounts.T) || 0 }
        : { CT: 0, T: 0 };
      if ((!s.aliveCounts || typeof s.aliveCounts !== 'object') && Array.isArray(actors)) {
        for (let i = 0; i < actors.length; i++) {
          const a = actors[i];
          if (!a || !a.alive || a.disconnected) continue;
          if (a.team === 'CT' || a.team === 'T') aliveCounts[a.team]++;
        }
      }
      const baseCarryMul = _clamp(Number(s.carrySpeedMul) || 0.82, 0.55, 0.95);
      const vaultObj = s.vault && typeof s.vault === 'object' ? s.vault : {};
      const vaultState = normalizeHeistVaultState(s.vaultState || vaultObj.state || 'ready');
      const crackSec = Number(vaultObj.crackSec) || 3.0;
      const vaultProgress = typeof s.vaultProgress === 'number'
        ? _clamp(Math.round(s.vaultProgress * 1000) / 1000, 0, 1)
        : (crackSec > 0 ? _clamp(Math.round(((Number(vaultObj.progress) || 0) / crackSec) * 1000) / 1000, 0, 1) : 0);
      const vaultRespawnLeft = typeof s.vaultRespawnLeft === 'number'
        ? Math.ceil(Math.max(0, s.vaultRespawnLeft))
        : Math.ceil(Math.max(0, Number(vaultObj.respawnT) || 0));
      return {
        active: true,
        mode: 'heist',
        phase: s.phase || 'live',
        score,
        targetCash: Number(s.targetCash) || 25000,
        timeLeft,
        aliveCounts,
        carrierCount,
        localCarrying: !!myBag,
        localBagValue: myBag ? (Number(myBag.value) || 0) : 0,
        carrySpeedMul: myBag ? baseCarryMul : 1.0,
        vaultState,
        vaultProgress,
        vaultRespawnLeft,
        extractZones: s.extractZones || null,
        bags: activeBags,
        winner: s.winner || null,
      };
    }

    if (id === 'escape') {
      let humansAlive = typeof s.humansAlive === 'number' ? s.humansAlive : 0;
      let infectedAlive = typeof s.infectedAlive === 'number' ? s.infectedAlive : 0;
      if ((typeof s.humansAlive !== 'number' || typeof s.infectedAlive !== 'number') && Array.isArray(actors)) {
        humansAlive = 0;
        infectedAlive = 0;
        for (let i = 0; i < actors.length; i++) {
          const a = actors[i];
          if (!a || !a.alive || a.disconnected) continue;
          if (a.isZombie) infectedAlive++;
          else humansAlive++;
        }
      }
      const holdSec = Math.max(0.001, Number(s.extractHoldSec) || 10);
      let extractSec = 0;
      let extractRatio = 0;
      if (typeof s.extractSec === 'number' && Number.isFinite(s.extractSec)) {
        extractSec = Math.max(0, Math.round(s.extractSec * 1000) / 1000);
        extractRatio = _clamp(extractSec / holdSec, 0, 1);
      } else if (typeof s.extractProgress === 'number' && Number.isFinite(s.extractProgress)) {
        extractRatio = _clamp(s.extractProgress, 0, 1);
        extractSec = Math.round(extractRatio * holdSec * 1000) / 1000;
      }
      const extractProgress = Math.round(extractRatio * 10000) / 10000;
      const extractPct = Math.round(extractProgress * 1000) / 10;
      return {
        active: true,
        mode: 'escape',
        phase: s.phase || 'live',
        round: Number(s.round) || 1,
        score,
        timeLeft,
        stageIndex: Number(s.stageIndex) || 0,
        stageCount: Number(s.stageCount) || 4,
        stageName: s.stageName || '',
        stageType: s.stageType || '',
        timerLeft: Math.ceil(Math.max(0, Number(s.timerLeft) || 0)),
        gateOpen: !!s.gateOpen,
        humansAlive,
        infectedAlive,
        extractSec,
        extractHoldSec: holdSec,
        extractProgress,
        extractPct,
        winner: s.winner || null,
      };
    }

    if (id === 'domination') {
      const rawPts = Array.isArray(s.points) ? s.points : [];
      const heldCounts = { CT: 0, T: 0 };
      const points = rawPts.map((p) => {
        if (p && (p.owner === 'CT' || p.owner === 'T')) heldCounts[p.owner]++;
        const pVal = _clamp(Number(p && p.progress) || 0, 0, 100);
        return {
          id: p && p.id ? p.id : 'A',
          owner: (p && p.owner) || null,
          progress: Math.round(pVal),
          progressPct: Math.round(pVal),
          progress01: Math.round((pVal / 100) * 1000) / 1000,
          capturingTeam: (p && p.capturingTeam) || null,
          contested: !!(p && p.contested),
        };
      });
      return {
        active: true,
        mode: 'domination',
        phase: s.phase || 'live',
        score,
        targetScore: Number(s.targetScore) || 200,
        timeLeft,
        heldCounts,
        points,
        winner: s.winner || null,
      };
    }

    if (id === 'prophunt') {
      return {
        active: true,
        mode: 'prophunt',
        phase: s.phase || 'live',
        round: Number(s.round) || 1,
        score,
        timeLeft,
        finalPhase: !!s.finalPhase,
        localRole: localActor && (localActor.isProp || localActor.team === 'T') ? 'hider' : 'hunter',
        disguiseId: localActor && localActor.isProp ? (localActor.propId || 'crate') : null,
        facingLocked: !!(localActor && localActor.propFacingLocked),
        hintCooldown: Math.ceil(Math.max(0, Number(s.hintCooldown) || 0)),
        hidersAlive: Number(s.hidersAlive) || 0,
        huntersAlive: Number(s.huntersAlive) || 0,
        props: PROP_IDS.map((pid) => PROP_CATALOG[pid]),
        winner: s.winner || null,
      };
    }

    if (id === 'sniper_duel') {
      const rules = sanitizeSniperDuelRules(s.rules);
      return {
        active: true,
        mode: 'sniper_duel',
        phase: s.phase || 'live',
        round: Number(s.round) || 1,
        score,
        timeLeft,
        rules,
        ruleTags: formatSniperDuelRuleTags(rules),
        winner: s.winner || null,
      };
    }

    return Object.assign({ active: true, mode: id, score, timeLeft }, s);
  }

  // ------------------------------------------------------------------
  //  工厂函数
  // ------------------------------------------------------------------
  function createMode(g, modeId, opts) {
    if (!isEnabled(modeId)) return null;
    switch (modeId) {
      case 'heist': return new ModeHeist(g, opts);
      case 'sniper_duel': return new ModeSniperDuel(g, opts);
      case 'domination': return new ModeDomination(g, opts);
      case 'escape': return new ModeEscape(g, opts);
      case 'prophunt': return new ModePropHunt(g, opts);
      default: return null;
    }
  }

  function createModeOrFallback(g, modeId, fallbackFactory, opts) {
    const created = createMode(g, modeId, opts);
    if (created) return created;
    const fbId = getFallbackModeId(modeId);
    if (typeof fallbackFactory === 'function') return fallbackFactory(g, fbId);
    return null;
  }

  return Object.freeze({
    MODE_FLAGS,
    FALLBACK_MODES,
    MODES_CATALOG,
    PROP_CATALOG,
    PROP_IDS,
    EXTENDED_KITS,
    INFINITE_NADES_RULE,
    KIT_VERSION_V8,
    KIT_VERSION_V9,
    KIT_VERSION_MAX,
    SUPPORTED_KIT_VERSIONS,
    MAX_ACTIVE_NADES,
    NADE_THROW_COOLDOWN_SEC,
    NADE_REFILL_DELAY_SEC,
    DOM_SCORE_RATES,

    ModeHeist,
    ModeSniperDuel,
    ModeDomination,
    ModeEscape,
    ModePropHunt,

    isEnabled,
    setEnabled,
    resetFlags,
    getFallbackModeId,
    createMode,
    createModeOrFallback,

    sanitizeSniperDuelRules,
    formatSniperDuelRuleTags,
    validatePropPlacement,
    computePropBox,
    getPropOrientedBox,
    raycastPropHit,
    getModeSpeedMultiplier,
    buildMirrorHudState,
    HEIST_VAULT_STATES,
    normalizeHeistVaultState,

    compareExtendedKitsAgainstV8,
    canUseExtendedSameLoadout,
    getCombinedSameLoadoutKits,
    drawExtendedSameLoadout,
    equipExtendedSameLoadout,
    canSpawnInfiniteNade,
    recordInfiniteNadeThrow,
  });
})();

if (typeof window !== 'undefined') {
  window.ModesV9 = ModesV9;
}
