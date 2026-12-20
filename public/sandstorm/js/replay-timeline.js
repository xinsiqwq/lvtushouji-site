'use strict';
// ======================================================================
//  replay-timeline.js —— Batch 3 R01 完整回合雷达时间轴 & R02 道具贡献统计
//  严格 IIFE 封装，无全局辅助函数泄漏；严格隔离 (matchGen, half, round)
//  并强制执行「局内本人合法视野 / 赛后双方完整轨迹」双态权限门禁。
// ======================================================================
(function () {
  const SAMPLE_INTERVAL = 0.1; // 10Hz 紧凑采样
  const MAX_SAMPLES_PER_ROUND = 2400; // 最长 4 分钟/回合
  const MAX_EVENTS_PER_ROUND = 1200;
  const MAX_ROUNDS_RETAINED = 64;

  const KEYFRAME_TYPES = new Set([
    'kill',
    'c4_plant',
    'c4_defuse',
    'c4_explode',
    'round_end',
    'nade_detonate',
  ]);

  function r2(n) {
    const v = Number(n);
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
  }

  function r3(n) {
    const v = Number(n);
    return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
  }

  function clampNum(v, lo, hi) {
    const n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return n < lo ? lo : n > hi ? hi : n;
  }

  function normTeam(t) {
    return t === 'CT' || t === 'T' ? t : '';
  }

  function normId(id) {
    return id == null ? '' : String(id);
  }

  function makeRoundKey(matchGen, half, round) {
    const mg = matchGen != null && matchGen !== '' ? String(matchGen) : '0';
    const hf = Number(half) === 2 ? 2 : 1;
    const rd = Math.max(0, Math.floor(Number(round) || 0));
    return mg + '|' + hf + '|' + rd;
  }

  function cloneVec3(v) {
    if (!v) return null;
    if (Array.isArray(v) && v.length >= 3) {
      return { x: r2(v[0]), y: r2(v[1]), z: r2(v[2]) };
    }
    if (typeof v === 'object' && v.x != null && v.z != null) {
      return { x: r2(v.x), y: r2(v.y || 0), z: r2(v.z) };
    }
    return null;
  }

  function normalizeTeamsList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const t = normTeam(list[i]);
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  }

  function lerpAngle(a, b, alpha) {
    let diff = b - a;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    return a + diff * alpha;
  }

  // ====================================================================
  //  R02 —— 道具贡献统计（按道具实例去重、区分友敌、阵亡后归属原投掷者、房主同步）
  // ====================================================================
  const utilState = {
    matchGen: 0,
    seq: 0,
    rev: 0,
    byActor: new Map(), // actorKey -> stats obj
    flashDedup: new Map(), // `${utilId}::${victimKey}` -> recordedBlindSec
    damageDedup: new Set(), // `${utilId}::dmg::${hitEventId}`
    extinguishDedup: new Set(), // `${utilId}::ext::${fireId}`
  };

  function ensureActorUtil(actorId, name, team) {
    const key = normId(actorId);
    if (!key) return null;
    let rec = utilState.byActor.get(key);
    if (!rec) {
      rec = {
        actorId: key,
        name: name ? String(name).slice(0, 24) : ('Player ' + key),
        team: normTeam(team) || 'CT',
        enemiesFlashed: 0,
        enemyBlindSec: 0,
        teamFlashed: 0,
        teamBlindSec: 0,
        heDamageEnemy: 0,
        heDamageTeam: 0,
        mollyDamageEnemy: 0,
        mollyDamageTeam: 0,
        firesExtinguished: 0,
      };
      utilState.byActor.set(key, rec);
    } else {
      if (name) rec.name = String(name).slice(0, 24);
      const nt = normTeam(team);
      if (nt) rec.team = nt;
    }
    return rec;
  }

  function cloneUtilStats(rec) {
    return {
      actorId: rec.actorId,
      name: rec.name,
      team: rec.team,
      enemiesFlashed: Math.max(0, Math.round(rec.enemiesFlashed || 0)),
      enemyBlindSec: r2(Math.max(0, rec.enemyBlindSec || 0)),
      teamFlashed: Math.max(0, Math.round(rec.teamFlashed || 0)),
      teamBlindSec: r2(Math.max(0, rec.teamBlindSec || 0)),
      heDamageEnemy: Math.max(0, Math.round(rec.heDamageEnemy || 0)),
      heDamageTeam: Math.max(0, Math.round(rec.heDamageTeam || 0)),
      mollyDamageEnemy: Math.max(0, Math.round(rec.mollyDamageEnemy || 0)),
      mollyDamageTeam: Math.max(0, Math.round(rec.mollyDamageTeam || 0)),
      firesExtinguished: Math.max(0, Math.round(rec.firesExtinguished || 0)),
    };
  }

  function emptyUtilStats(actorId, name, team) {
    return {
      actorId: normId(actorId),
      name: name ? String(name).slice(0, 24) : '',
      team: normTeam(team) || '',
      enemiesFlashed: 0,
      enemyBlindSec: 0,
      teamFlashed: 0,
      teamBlindSec: 0,
      heDamageEnemy: 0,
      heDamageTeam: 0,
      mollyDamageEnemy: 0,
      mollyDamageTeam: 0,
      firesExtinguished: 0,
    };
  }

  const Utility = {
    reset(matchGen) {
      if (matchGen !== undefined) utilState.matchGen = matchGen;
      utilState.seq = 0;
      utilState.rev = 0;
      utilState.byActor.clear();
      utilState.flashDedup.clear();
      utilState.damageDedup.clear();
      utilState.extinguishDedup.clear();
    },

    nextInstanceId(prefix) {
      utilState.seq += 1;
      const p = prefix ? String(prefix) : 'u';
      return p + '_' + String(utilState.matchGen || 0) + '_' + utilState.seq;
    },

    recordFlash(info) {
      if (!info || typeof info !== 'object') return false;
      const throwerKey = normId(info.throwerId);
      const victimKey = normId(info.victimId);
      if (!throwerKey || !victimKey || throwerKey === victimKey) return false;
      const blindSec = Number(info.blindSec);
      if (!Number.isFinite(blindSec) || blindSec <= 0) return false;

      const utilId = info.utilId ? String(info.utilId) : this.nextInstanceId('flash');
      const dedupKey = utilId + '::' + victimKey;
      const prevBlind = utilState.flashDedup.get(dedupKey);
      const rec = ensureActorUtil(throwerKey, info.throwerName, info.throwerTeam);
      if (!rec) return false;

      const isEnemy = info.isEnemy !== undefined
        ? Boolean(info.isEnemy)
        : (normTeam(info.throwerTeam) !== '' && normTeam(info.victimTeam) !== ''
          ? normTeam(info.throwerTeam) !== normTeam(info.victimTeam)
          : true);

      if (prevBlind !== undefined) {
        // 同一道具实例命中同一受害者严格去重，不重复计数；仅当有效时长更大时补差值
        const extra = blindSec - prevBlind;
        if (extra > 0.001) {
          utilState.flashDedup.set(dedupKey, blindSec);
          if (isEnemy) rec.enemyBlindSec = r2(rec.enemyBlindSec + extra);
          else rec.teamBlindSec = r2(rec.teamBlindSec + extra);
          utilState.rev += 1;
        }
        return false;
      }

      utilState.flashDedup.set(dedupKey, blindSec);
      if (isEnemy) {
        rec.enemiesFlashed += 1;
        rec.enemyBlindSec = r2(rec.enemyBlindSec + blindSec);
      } else {
        rec.teamFlashed += 1;
        rec.teamBlindSec = r2(rec.teamBlindSec + blindSec);
      }
      utilState.rev += 1;
      return true;
    },

    recordDamage(info) {
      if (!info || typeof info !== 'object') return false;
      const throwerKey = normId(info.throwerId);
      const victimKey = normId(info.victimId);
      if (!throwerKey || !victimKey || throwerKey === victimKey) return false;
      const dmg = Number(info.damage);
      if (!Number.isFinite(dmg) || dmg <= 0) return false;

      const utilId = info.utilId ? String(info.utilId) : 'util';
      if (info.hitEventId != null && info.hitEventId !== '') {
        const dKey = utilId + '::dmg::' + String(info.hitEventId);
        if (utilState.damageDedup.has(dKey)) return false;
        utilState.damageDedup.add(dKey);
      }

      // 阵亡后伤害依然严格归属原投掷者（不检查 throwerAlive）
      const rec = ensureActorUtil(throwerKey, info.throwerName, info.throwerTeam);
      if (!rec) return false;

      const isEnemy = info.isEnemy !== undefined
        ? Boolean(info.isEnemy)
        : (normTeam(info.throwerTeam) !== '' && normTeam(info.victimTeam) !== ''
          ? normTeam(info.throwerTeam) !== normTeam(info.victimTeam)
          : true);

      const rawType = String(info.nadeType || '').toLowerCase();
      if (rawType === 'he') {
        if (isEnemy) rec.heDamageEnemy += dmg;
        else rec.heDamageTeam += dmg;
      } else if (rawType === 'molotov' || rawType === 'molly' || rawType === 'incendiary' || rawType === 'fire') {
        if (isEnemy) rec.mollyDamageEnemy += dmg;
        else rec.mollyDamageTeam += dmg;
      } else {
        return false;
      }
      utilState.rev += 1;
      return true;
    },

    recordFireExtinguished(info) {
      if (!info || typeof info !== 'object') return false;
      const throwerKey = normId(info.throwerId);
      if (!throwerKey) return false;
      const utilId = info.utilId ? String(info.utilId) : this.nextInstanceId('smoke');
      const fireId = info.fireId != null && info.fireId !== '' ? String(info.fireId) : this.nextInstanceId('fire');
      const dedupKey = utilId + '::ext::' + fireId;
      if (utilState.extinguishDedup.has(dedupKey)) return false;
      utilState.extinguishDedup.add(dedupKey);

      const rec = ensureActorUtil(throwerKey, info.throwerName, info.throwerTeam);
      if (!rec) return false;
      rec.firesExtinguished += 1;
      utilState.rev += 1;
      return true;
    },

    getPlayerStats(actorId) {
      const key = normId(actorId);
      const rec = utilState.byActor.get(key);
      return rec ? cloneUtilStats(rec) : emptyUtilStats(key);
    },

    getAllStats() {
      const out = {};
      for (const [k, rec] of utilState.byActor.entries()) {
        out[k] = cloneUtilStats(rec);
      }
      return out;
    },

    getRevision() {
      return utilState.rev;
    },

    exportSyncPayload() {
      return {
        matchGen: utilState.matchGen,
        rev: utilState.rev,
        stats: this.getAllStats(),
      };
    },

    applySyncPayload(payload) {
      if (!payload || typeof payload !== 'object' || !payload.stats || typeof payload.stats !== 'object') {
        return false;
      }
      const incomingGen = payload.matchGen !== undefined ? payload.matchGen : utilState.matchGen;
      if (utilState.matchGen && incomingGen && String(incomingGen) !== String(utilState.matchGen)) {
        // 新的对局代际：先清空旧代际数据，避免串局
        this.reset(incomingGen);
      } else if (incomingGen) {
        utilState.matchGen = incomingGen;
      }
      // 仅接收更新或同代际的权威同步，保证房主与加入者数值严格一致
      const incomingRev = Number(payload.rev);
      if (Number.isFinite(incomingRev) && incomingRev < utilState.rev && String(incomingGen) === String(utilState.matchGen)) {
        return false;
      }
      utilState.byActor.clear();
      const entries = Object.entries(payload.stats);
      for (let i = 0; i < entries.length; i++) {
        const [k, raw] = entries[i];
        if (!raw || typeof raw !== 'object') continue;
        const key = normId(raw.actorId != null ? raw.actorId : k);
        if (!key) continue;
        utilState.byActor.set(key, {
          actorId: key,
          name: raw.name ? String(raw.name).slice(0, 24) : ('Player ' + key),
          team: normTeam(raw.team) || 'CT',
          enemiesFlashed: Math.max(0, Math.round(Number(raw.enemiesFlashed) || 0)),
          enemyBlindSec: r2(Math.max(0, Number(raw.enemyBlindSec) || 0)),
          teamFlashed: Math.max(0, Math.round(Number(raw.teamFlashed) || 0)),
          teamBlindSec: r2(Math.max(0, Number(raw.teamBlindSec) || 0)),
          heDamageEnemy: Math.max(0, Math.round(Number(raw.heDamageEnemy) || 0)),
          heDamageTeam: Math.max(0, Math.round(Number(raw.heDamageTeam) || 0)),
          mollyDamageEnemy: Math.max(0, Math.round(Number(raw.mollyDamageEnemy) || 0)),
          mollyDamageTeam: Math.max(0, Math.round(Number(raw.mollyDamageTeam) || 0)),
          firesExtinguished: Math.max(0, Math.round(Number(raw.firesExtinguished) || 0)),
        });
      }
      if (Number.isFinite(incomingRev)) utilState.rev = incomingRev;
      return true;
    },
  };

  // ====================================================================
  //  R01 —— 完整回合雷达时间轴
  // ====================================================================
  const state = {
    matchId: '',
    matchGen: 0,
    mapId: 'dust',
    modeId: 'comp',
    matchOver: false,
    rounds: new Map(), // roundKey -> roundObj
    roundOrder: [], // ordered list of roundKey
    activeRecordKey: '',
    perRoundHistory: [], // R06 per-round summary
    playback: {
      roundKey: '',
      playing: false,
      currentTime: 0,
      speed: 1.0,
    },
  };

  function createRoundRecord(opts) {
    const matchGen = opts.matchGen != null ? opts.matchGen : state.matchGen;
    const half = Number(opts.half) === 2 ? 2 : 1;
    const round = Math.max(1, Math.floor(Number(opts.round) || 1));
    const key = makeRoundKey(matchGen, half, round);
    const actorsMeta = {};
    if (Array.isArray(opts.actors)) {
      for (let i = 0; i < opts.actors.length; i++) {
        const a = opts.actors[i];
        if (!a) continue;
        const id = normId(a.id);
        if (!id) continue;
        actorsMeta[id] = {
          id,
          name: String(a.name || ('P' + id)).slice(0, 24),
          team: normTeam(a.team) || 'CT',
          isBot: !!a.isBot,
        };
      }
    }
    return {
      key,
      matchGen,
      half,
      round,
      mapId: String(opts.mapId || state.mapId || 'dust'),
      startTime: Number.isFinite(Number(opts.startTime)) ? Number(opts.startTime) : 0,
      lastSampleT: -999,
      duration: 0,
      samples: [],
      events: [],
      keyframes: [],
      seenEventIds: new Set(),
      actorsMeta,
      outcome: null,
    };
  }

  function getActiveRecordRound() {
    if (!state.activeRecordKey) return null;
    return state.rounds.get(state.activeRecordKey) || null;
  }

  function getPlaybackRound(overrideKey) {
    const key = overrideKey || state.playback.roundKey || state.activeRecordKey;
    if (key && state.rounds.has(key)) return state.rounds.get(key);
    if (state.roundOrder.length > 0) {
      return state.rounds.get(state.roundOrder[state.roundOrder.length - 1]) || null;
    }
    return null;
  }

  function readActorEye(actor) {
    const fallbackPos = (actor && (actor.pos || actor)) || { x: 0, y: 0, z: 0 };
    if (actor && typeof actor.eyePos === 'function') {
      try {
        const e = actor.eyePos();
        if (e && Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.z)) {
          return { x: e.x, y: e.y, z: e.z };
        }
      } catch (err) { /* fall back to pos + 1.5 */ }
    }
    return {
      x: Number(fallbackPos.x) || 0,
      y: (Number(fallbackPos.y) || 0) + 1.5,
      z: Number(fallbackPos.z) || 0,
    };
  }

  function computeSpottedByForActor(game, target, allActors) {
    const spotted = { CT: false, T: false };
    const tTeam = normTeam(target.team);
    if (tTeam) spotted[tTeam] = true;
    const enemyTeam = tTeam === 'CT' ? 'T' : (tTeam === 'T' ? 'CT' : '');
    if (!enemyTeam) return spotted;

    // 显式传入的视野掩码优先（单测 / 网络快照）
    if (target.spottedBy && typeof target.spottedBy === 'object') {
      spotted.CT = Boolean(target.spottedBy.CT || tTeam === 'CT');
      spotted.T = Boolean(target.spottedBy.T || tTeam === 'T');
      return spotted;
    }

    if (!target.alive) return spotted;

    const now = typeof game.time === 'number' ? game.time : 0;
    if (target._spottedUntil && now <= target._spottedUntil && (!target._spottedByTeam || target._spottedByTeam === enemyTeam)) {
      spotted[enemyTeam] = true;
      return spotted;
    }

    if (typeof game.visible === 'function' && Array.isArray(allActors)) {
      const tEye = readActorEye(target);
      for (let i = 0; i < allActors.length; i++) {
        const obs = allActors[i];
        if (!obs || !obs.alive || obs.disconnected || normTeam(obs.team) !== enemyTeam) continue;
        const oEye = readActorEye(obs);
        try {
          if (game.visible(oEye, tEye)) {
            spotted[enemyTeam] = true;
            break;
          }
        } catch (e) { /* ignore LOS check errors on partial mocks */ }
      }
    }
    return spotted;
  }

  function extractBombSample(game, actors) {
    const B = game && game.mode && game.mode.bomb;
    if (!B) return null;
    const pos = cloneVec3(B.pos);
    if (!pos) return null;
    const carrierId = B.carrier ? normId(B.carrier.id) : '';
    const carrierTeam = B.carrier ? normTeam(B.carrier.team) : (B.planted ? 'T' : '');
    const spottedBy = { CT: false, T: true };
    if (B.planted) {
      spottedBy.CT = true;
      spottedBy.T = true;
    } else if (B.dropped && typeof game.visible === 'function' && Array.isArray(actors)) {
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i];
        if (!a || !a.alive || a.disconnected || normTeam(a.team) !== 'CT') continue;
        const eye = readActorEye(a);
        try {
          if (game.visible(eye, { x: pos.x, y: pos.y + 0.3, z: pos.z })) {
            spottedBy.CT = true;
            break;
          }
        } catch (e) { /* ignore */ }
      }
    }
    return {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      planted: !!B.planted,
      dropped: !!B.dropped,
      exploded: !!B.exploded,
      defused: !!B.defused,
      carrierId,
      carrierTeam,
      timer: r2(B.timer || 0),
      spottedBy,
    };
  }

  function insertKeyframeSorted(keyframes, kf) {
    // 防止同毫秒完全重复关键帧堆叠
    for (let i = 0; i < keyframes.length; i++) {
      if (keyframes[i].eventIndex === kf.eventIndex) return;
    }
    keyframes.push(kf);
    keyframes.sort((a, b) => a.t - b.t || a.eventIndex - b.eventIndex);
  }

  function isEventVisibleToTeam(ev, viewerTeam) {
    if (!viewerTeam) return false;
    // 全局回合级节点始终可见
    if (ev.type === 'round_end' || ev.type === 'c4_explode' || ev.type === 'c4_defuse') {
      return true;
    }
    if (ev.team && ev.team === viewerTeam) return true;
    if (Array.isArray(ev.visibleToTeams) && ev.visibleToTeams.includes(viewerTeam)) return true;
    if (Array.isArray(ev.heardByTeams) && ev.heardByTeams.includes(viewerTeam)) return true;
    // 击杀流和安包广播全员可见，但未点亮的敌方坐标会在投影阶段隐藏
    if (ev.type === 'kill' || ev.type === 'c4_plant') return true;
    return false;
  }

  function projectEventForViewer(ev, viewerTeam, matchOver) {
    if (matchOver) {
      return Object.assign({}, ev, { posHidden: false });
    }
    const actorIsAlly = ev.team === viewerTeam;
    const spotted = actorIsAlly ||
      (Array.isArray(ev.visibleToTeams) && ev.visibleToTeams.includes(viewerTeam)) ||
      (Array.isArray(ev.heardByTeams) && ev.heardByTeams.includes(viewerTeam));

    if (ev.type === 'kill' && !spotted) {
      // 击杀事件对本方公开击杀关系，但严禁泄露未点亮敌方射手的精确坐标
      const targetIsAlly = ev.targetTeam === viewerTeam;
      return Object.assign({}, ev, {
        x: targetIsAlly ? ev.toX : null,
        y: targetIsAlly ? ev.toY : null,
        z: targetIsAlly ? ev.toZ : null,
        toX: targetIsAlly ? ev.toX : null,
        toY: targetIsAlly ? ev.toY : null,
        toZ: targetIsAlly ? ev.toZ : null,
        posHidden: !targetIsAlly,
      });
    }
    if (ev.type === 'c4_plant' && !spotted) {
      // 安包语音提示包点，但不泄露未点亮雷包精确点位直至目击或己方视野
      return Object.assign({}, ev, { posHidden: false });
    }
    return Object.assign({}, ev, { posHidden: false });
  }

  function sampleActorsAtTime(roundRec, tSec, viewerTeam, matchOver) {
    const samples = roundRec.samples;
    if (!samples.length) return { actors: [], bomb: null };

    // 找到 tSec 两侧相邻样本 s0 <= tSec <= s1
    let idx1 = samples.length - 1;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].t >= tSec) {
        idx1 = i;
        break;
      }
    }
    const idx0 = Math.max(0, idx1 - 1);
    const s0 = samples[idx0];
    const s1 = samples[idx1];
    const span = s1.t - s0.t;
    const alpha = span > 1e-5 ? clampNum((tSec - s0.t) / span, 0, 1) : 0;

    const map0 = new Map();
    for (let i = 0; i < s0.actors.length; i++) map0.set(s0.actors[i].id, s0.actors[i]);

    const actors = [];
    for (let i = 0; i < s1.actors.length; i++) {
      const a1 = s1.actors[i];
      const a0 = map0.get(a1.id) || a1;

      const visibleAt0 = matchOver || (viewerTeam && (a0.team === viewerTeam || (a0.spottedBy && a0.spottedBy[viewerTeam])));
      const visibleAt1 = matchOver || (viewerTeam && (a1.team === viewerTeam || (a1.spottedBy && a1.spottedBy[viewerTeam])));

      if (!matchOver && !visibleAt1) {
        // 严格防透视：局内未在合法视野内的敌人绝对不出现在返回列表中
        continue;
      }

      const canInterp = matchOver || (visibleAt0 && visibleAt1);
      const x = canInterp ? r2(a0.x + (a1.x - a0.x) * alpha) : a1.x;
      const y = canInterp ? r2(a0.y + (a1.y - a0.y) * alpha) : a1.y;
      const z = canInterp ? r2(a0.z + (a1.z - a0.z) * alpha) : a1.z;
      const yaw = canInterp ? r3(lerpAngle(a0.yaw, a1.yaw, alpha)) : a1.yaw;

      actors.push({
        id: a1.id,
        name: a1.name,
        team: a1.team,
        x,
        y,
        z,
        yaw,
        alive: a1.alive,
        hp: a1.hp,
        hasC4: a1.hasC4,
        weaponId: a1.weaponId,
        spotted: true,
      });
    }

    let bomb = null;
    const bSrc = s1.bomb || s0.bomb;
    if (bSrc) {
      const bombVisible = matchOver ||
        bSrc.planted ||
        (viewerTeam && bSrc.carrierTeam === viewerTeam) ||
        (viewerTeam && bSrc.spottedBy && bSrc.spottedBy[viewerTeam]);
      if (bombVisible) {
        bomb = {
          x: bSrc.x,
          y: bSrc.y,
          z: bSrc.z,
          planted: bSrc.planted,
          dropped: bSrc.dropped,
          exploded: bSrc.exploded,
          defused: bSrc.defused,
          carrierId: bSrc.carrierId,
          timer: bSrc.timer,
        };
      }
    }

    return { actors, bomb };
  }

  function buildTrailsUpTo(roundRec, tSec, viewerTeam, matchOver) {
    const trails = {}; // actorId -> [{ t, x, y, z, alive, break }]
    const samples = roundRec.samples;
    const lastVisible = new Map();

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.t > tSec + 1e-4) break;
      for (let j = 0; j < s.actors.length; j++) {
        const a = s.actors[j];
        const vis = matchOver || (viewerTeam && (a.team === viewerTeam || (a.spottedBy && a.spottedBy[viewerTeam])));
        if (!vis) {
          lastVisible.set(a.id, false);
          continue;
        }
        let arr = trails[a.id];
        if (!arr) {
          arr = [];
          trails[a.id] = arr;
        }
        const wasVis = lastVisible.get(a.id);
        arr.push({
          t: s.t,
          x: a.x,
          y: a.y,
          z: a.z,
          team: a.team,
          alive: a.alive,
          break: arr.length > 0 && wasVis === false,
        });
        lastVisible.set(a.id, true);
      }
    }
    return trails;
  }

  const RoundReplay = {
    SAMPLE_INTERVAL,
    Utility,

    beginMatch(opts) {
      const o = opts || {};
      state.matchId = String(o.matchId || ('m_' + Date.now()));
      state.matchGen = o.matchGen != null ? o.matchGen : (state.matchGen + 1);
      state.mapId = String(o.mapId || 'dust');
      state.modeId = String(o.modeId || 'comp');
      state.matchOver = false;
      state.rounds.clear();
      state.roundOrder = [];
      state.activeRecordKey = '';
      state.perRoundHistory = [];
      state.playback.roundKey = '';
      state.playback.playing = false;
      state.playback.currentTime = 0;
      Utility.reset(state.matchGen);
      return { matchId: state.matchId, matchGen: state.matchGen };
    },

    setMatchOver(isOver) {
      state.matchOver = Boolean(isOver);
      return state.matchOver;
    },

    markMatchOver() {
      return this.setMatchOver(true);
    },

    isMatchOver() {
      return state.matchOver;
    },

    onReconnect(opts) {
      const o = opts || {};
      const incomingGen = o.matchGen != null ? o.matchGen : state.matchGen;
      if (state.matchGen && incomingGen && String(incomingGen) !== String(state.matchGen)) {
        this.beginMatch(o);
      }
      if (o.round != null && Number(o.round) >= 1) {
        return this.beginRound({
          matchGen: incomingGen,
          round: o.round,
          half: o.half != null ? o.half : 1,
          mapId: o.mapId || state.mapId,
          startTime: o.startTime != null ? o.startTime : 0,
          actors: o.actors,
          forceReset: Boolean(o.forceReset),
        });
      }
      return getActiveRecordRound();
    },

    beginRound(opts) {
      const o = opts || {};
      const incomingGen = o.matchGen != null ? o.matchGen : state.matchGen;
      if (state.rounds.size > 0 && String(incomingGen) !== String(state.matchGen)) {
        // 代际变更自动开启新对局，杜绝跨局/重赛残留串局
        this.beginMatch({
          matchId: o.matchId || state.matchId,
          matchGen: incomingGen,
          mapId: o.mapId || state.mapId,
          modeId: o.modeId || state.modeId,
        });
      } else if (o.matchGen != null) {
        state.matchGen = o.matchGen;
      }

      const half = Number(o.half) === 2 ? 2 : 1;
      const round = Math.max(1, Math.floor(Number(o.round) || (state.roundOrder.length + 1)));
      const key = makeRoundKey(state.matchGen, half, round);

      let rec = state.rounds.get(key);
      if (!rec || o.forceReset) {
        rec = createRoundRecord({
          matchGen: state.matchGen,
          half,
          round,
          mapId: o.mapId || state.mapId,
          startTime: o.startTime != null ? o.startTime : 0,
          actors: o.actors,
        });
        state.rounds.set(key, rec);
        if (!state.roundOrder.includes(key)) {
          state.roundOrder.push(key);
          while (state.roundOrder.length > MAX_ROUNDS_RETAINED) {
            const oldest = state.roundOrder.shift();
            if (oldest) state.rounds.delete(oldest);
          }
        }
      } else if (Array.isArray(o.actors)) {
        for (let i = 0; i < o.actors.length; i++) {
          const a = o.actors[i];
          if (!a) continue;
          const id = normId(a.id);
          if (!id) continue;
          rec.actorsMeta[id] = {
            id,
            name: String(a.name || ('P' + id)).slice(0, 24),
            team: normTeam(a.team) || 'CT',
            isBot: !!a.isBot,
          };
        }
      }

      state.activeRecordKey = key;
      if (!state.playback.roundKey || !state.playback.playing) {
        state.playback.roundKey = key;
      }
      return rec;
    },

    recordSample(gameOrSnap, opts) {
      const rec = getActiveRecordRound();
      if (!rec || !gameOrSnap) return false;
      const o = opts || {};

      // 校验换边 / 回合隔离：绝不把其他回合或半场写入当前回合
      if (o.matchGen != null && String(o.matchGen) !== String(rec.matchGen)) return false;
      if (o.round != null && Number(o.round) !== rec.round) return false;
      if (o.half != null && (Number(o.half) === 2 ? 2 : 1) !== rec.half) return false;

      const absTime = o.t != null
        ? Number(o.t)
        : (typeof gameOrSnap.t === 'number'
          ? gameOrSnap.t
          : Math.max(0, (typeof gameOrSnap.time === 'number' ? gameOrSnap.time : 0) - rec.startTime));
      const relT = r2(Math.max(0, absTime));

      if (!o.force && rec.samples.length > 0 && relT - rec.lastSampleT < SAMPLE_INTERVAL - 1e-4) {
        return false;
      }
      if (rec.samples.length >= MAX_SAMPLES_PER_ROUND) return false;

      const srcActors = Array.isArray(gameOrSnap.actors) ? gameOrSnap.actors : [];
      const compactActors = [];
      for (let i = 0; i < srcActors.length; i++) {
        const a = srcActors[i];
        if (!a || a.disconnected) continue;
        const id = normId(a.id);
        if (!id) continue;
        const pos = cloneVec3(a.pos || a);
        if (!pos) continue;
        const team = normTeam(a.team) || (rec.actorsMeta[id] && rec.actorsMeta[id].team) || 'CT';
        const name = String(a.name || (rec.actorsMeta[id] && rec.actorsMeta[id].name) || ('P' + id)).slice(0, 24);
        rec.actorsMeta[id] = { id, name, team, isBot: !!a.isBot };

        const spottedBy = computeSpottedByForActor(gameOrSnap, a, srcActors);
        compactActors.push({
          id,
          name,
          team,
          x: pos.x,
          y: pos.y,
          z: pos.z,
          yaw: r3(a.yaw || 0),
          alive: a.alive !== false,
          hp: Math.max(0, Math.round(Number(a.hp != null ? a.hp : (a.alive === false ? 0 : 100)))),
          hasC4: !!(a.inv && a.inv.c4) || !!a.hasC4,
          weaponId: (a.weapon && a.weapon.id) || a.weaponId || '',
          spottedBy,
        });
      }

      const bomb = gameOrSnap.bomb !== undefined && !gameOrSnap.mode
        ? gameOrSnap.bomb
        : extractBombSample(gameOrSnap, srcActors);

      rec.samples.push({
        t: relT,
        actors: compactActors,
        bomb,
      });
      rec.lastSampleT = relT;
      if (relT > rec.duration) rec.duration = relT;
      return true;
    },

    recordEvent(ev) {
      if (!ev || typeof ev !== 'object' || !ev.type) return false;

      let rec = null;
      if (ev.roundKey && state.rounds.has(ev.roundKey)) {
        rec = state.rounds.get(ev.roundKey);
      } else if (ev.round != null) {
        const mg = ev.matchGen != null ? ev.matchGen : state.matchGen;
        if (String(mg) !== String(state.matchGen)) return false;
        const hf = ev.half != null ? (Number(ev.half) === 2 ? 2 : 1) : (getActiveRecordRound()?.half || 1);
        const key = makeRoundKey(mg, hf, ev.round);
        rec = state.rounds.get(key) || null;
      } else {
        rec = getActiveRecordRound();
      }
      if (!rec) return false;
      if (ev.matchGen != null && String(ev.matchGen) !== String(rec.matchGen)) return false;
      if (ev.half != null && (Number(ev.half) === 2 ? 2 : 1) !== rec.half) return false;
      if (ev.round != null && Number(ev.round) !== rec.round) return false;

      if (ev.eventId != null && ev.eventId !== '') {
        const eid = String(ev.eventId);
        if (rec.seenEventIds.has(eid)) return false;
        rec.seenEventIds.add(eid);
      }
      if (rec.events.length >= MAX_EVENTS_PER_ROUND) return false;

      const relT = r2(Math.max(
        0,
        ev.t != null
          ? Number(ev.t)
          : (ev.absTime != null ? Number(ev.absTime) - rec.startTime : rec.duration),
      ));

      const p = cloneVec3(ev.pos) || (ev.x != null ? { x: r2(ev.x), y: r2(ev.y || 0), z: r2(ev.z || 0) } : null);
      const to = cloneVec3(ev.toPos) || (ev.toX != null ? { x: r2(ev.toX), y: r2(ev.toY || 0), z: r2(ev.toZ || 0) } : null);
      const actorTeam = normTeam(ev.team);
      const visibleToTeams = normalizeTeamsList(ev.visibleToTeams);
      if (actorTeam && !visibleToTeams.includes(actorTeam)) visibleToTeams.push(actorTeam);
      const heardByTeams = normalizeTeamsList(ev.heardByTeams);

      const item = {
        idx: rec.events.length,
        t: relT,
        type: String(ev.type),
        actorId: normId(ev.actorId),
        actorName: ev.actorName ? String(ev.actorName).slice(0, 24) : '',
        team: actorTeam,
        targetId: normId(ev.targetId),
        targetName: ev.targetName ? String(ev.targetName).slice(0, 24) : '',
        targetTeam: normTeam(ev.targetTeam),
        x: p ? p.x : null,
        y: p ? p.y : null,
        z: p ? p.z : null,
        toX: to ? to.x : null,
        toY: to ? to.y : null,
        toZ: to ? to.z : null,
        weaponId: ev.weaponId ? String(ev.weaponId) : '',
        weaponName: ev.weaponName ? String(ev.weaponName) : '',
        nadeType: ev.nadeType ? String(ev.nadeType) : '',
        site: ev.site ? String(ev.site) : '',
        winner: normTeam(ev.winner),
        reason: ev.reason ? String(ev.reason) : '',
        flags: ev.flags && typeof ev.flags === 'object' ? Object.assign({}, ev.flags) : null,
        visibleToTeams,
        heardByTeams,
      };

      rec.events.push(item);
      if (relT > rec.duration) rec.duration = relT;

      if (KEYFRAME_TYPES.has(item.type)) {
        insertKeyframeSorted(rec.keyframes, {
          t: item.t,
          type: item.type,
          label: item.type === 'kill'
            ? ((item.actorName || '击杀') + ' 击杀 ' + (item.targetName || '目标'))
            : item.type === 'c4_plant'
              ? ('安放 C4' + (item.site ? ' (' + item.site + ')' : ''))
              : item.type === 'c4_defuse'
                ? '拆除 C4'
                : item.type === 'c4_explode'
                  ? 'C4 引爆'
                  : item.type === 'nade_detonate'
                    ? ('投掷物生效 · ' + (item.nadeType || '道具'))
                    : ('回合结束 · ' + (item.winner || '')),
          eventIndex: item.idx,
        });
      }
      return true;
    },

    endRound(opts) {
      const o = opts || {};
      let rec = null;
      if (o.round != null) {
        const mg = o.matchGen != null ? o.matchGen : state.matchGen;
        const hf = o.half != null ? (Number(o.half) === 2 ? 2 : 1) : (getActiveRecordRound()?.half || 1);
        rec = state.rounds.get(makeRoundKey(mg, hf, o.round)) || getActiveRecordRound();
      } else {
        rec = getActiveRecordRound();
      }
      if (!rec) return null;

      const relT = r2(Math.max(
        rec.duration,
        o.timeSec != null ? Number(o.timeSec) : (o.absTime != null ? Number(o.absTime) - rec.startTime : rec.duration),
      ));
      const winner = normTeam(o.winner) || 'CT';
      const reason = String(o.reason || 'elim');
      const scoreCT = Math.max(0, Math.round(Number(o.score && o.score.CT != null ? o.score.CT : (o.scoreCT || 0))));
      const scoreT = Math.max(0, Math.round(Number(o.score && o.score.T != null ? o.score.T : (o.scoreT || 0))));

      rec.outcome = {
        winner,
        reason,
        mvpId: normId(o.mvpId),
        mvpName: o.mvpName ? String(o.mvpName).slice(0, 24) : '',
        scoreCT,
        scoreT,
        duration: relT,
      };
      rec.duration = relT;

      this.recordEvent({
        roundKey: rec.key,
        t: relT,
        type: 'round_end',
        winner,
        reason,
        actorId: rec.outcome.mvpId,
        actorName: rec.outcome.mvpName,
        visibleToTeams: ['CT', 'T'],
      });

      const histEntry = {
        key: rec.key,
        matchGen: rec.matchGen,
        round: rec.round,
        half: rec.half,
        winner,
        reason,
        mvpId: rec.outcome.mvpId,
        mvpName: rec.outcome.mvpName,
        scoreCT,
        scoreT,
        duration: relT,
      };
      const existIdx = state.perRoundHistory.findIndex((h) => h.key === rec.key);
      if (existIdx >= 0) state.perRoundHistory[existIdx] = histEntry;
      else state.perRoundHistory.push(histEntry);

      return Object.assign({}, histEntry);
    },

    getPerRoundHistory() {
      return state.perRoundHistory.map((h) => Object.assign({}, h));
    },

    listRounds() {
      const out = [];
      for (let i = 0; i < state.roundOrder.length; i++) {
        const rec = state.rounds.get(state.roundOrder[i]);
        if (!rec) continue;
        out.push({
          key: rec.key,
          matchGen: rec.matchGen,
          round: rec.round,
          half: rec.half,
          mapId: rec.mapId,
          duration: rec.duration,
          outcome: rec.outcome ? Object.assign({}, rec.outcome) : null,
          sampleCount: rec.samples.length,
          eventCount: rec.events.length,
          keyframeCount: rec.keyframes.length,
        });
      }
      return out;
    },

    selectRound(keyOrIndex) {
      let targetKey = '';
      if (typeof keyOrIndex === 'number' && Number.isInteger(keyOrIndex)) {
        targetKey = state.roundOrder[keyOrIndex] || '';
      } else if (typeof keyOrIndex === 'string' && state.rounds.has(keyOrIndex)) {
        targetKey = keyOrIndex;
      }
      if (!targetKey || !state.rounds.has(targetKey)) return false;
      state.playback.roundKey = targetKey;
      state.playback.currentTime = 0;
      state.playback.playing = false;
      return true;
    },

    play() {
      const rec = getPlaybackRound();
      if (!rec) return false;
      if (state.playback.currentTime >= rec.duration && rec.duration > 0) {
        state.playback.currentTime = 0;
      }
      state.playback.playing = true;
      return true;
    },

    pause() {
      state.playback.playing = false;
      return true;
    },

    togglePlay() {
      return state.playback.playing ? (this.pause(), false) : (this.play(), true);
    },

    seek(tSec) {
      const rec = getPlaybackRound();
      const maxT = rec ? Math.max(0, rec.duration) : 0;
      state.playback.currentTime = r2(clampNum(tSec, 0, maxT));
      return state.playback.currentTime;
    },

    step(dt) {
      if (!state.playback.playing) return state.playback.currentTime;
      const rec = getPlaybackRound();
      if (!rec) {
        state.playback.playing = false;
        return 0;
      }
      const nextT = state.playback.currentTime + Math.max(0, Number(dt) || 0) * (state.playback.speed || 1);
      if (nextT >= rec.duration) {
        state.playback.currentTime = rec.duration;
        state.playback.playing = false;
      } else {
        state.playback.currentTime = r2(nextT);
      }
      return state.playback.currentTime;
    },

    jumpKeyframe(dir, viewerOpts) {
      const rec = getPlaybackRound(viewerOpts && viewerOpts.roundKey);
      if (!rec || !rec.keyframes.length) return state.playback.currentTime;
      const matchOver = viewerOpts && viewerOpts.matchOver !== undefined ? Boolean(viewerOpts.matchOver) : state.matchOver;
      const viewerTeam = normTeam(viewerOpts && viewerOpts.viewerTeam);

      const allowedKfs = rec.keyframes.filter((kf) => {
        if (matchOver) return true;
        const ev = rec.events[kf.eventIndex];
        return ev ? isEventVisibleToTeam(ev, viewerTeam) : false;
      });
      if (!allowedKfs.length) return state.playback.currentTime;

      const cur = state.playback.currentTime;
      if (Number(dir) >= 0) {
        for (let i = 0; i < allowedKfs.length; i++) {
          if (allowedKfs[i].t > cur + 0.02) {
            state.playback.currentTime = allowedKfs[i].t;
            return state.playback.currentTime;
          }
        }
        state.playback.currentTime = allowedKfs[allowedKfs.length - 1].t;
      } else {
        for (let i = allowedKfs.length - 1; i >= 0; i--) {
          if (allowedKfs[i].t < cur - 0.02) {
            state.playback.currentTime = allowedKfs[i].t;
            return state.playback.currentTime;
          }
        }
        state.playback.currentTime = allowedKfs[0].t;
      }
      return state.playback.currentTime;
    },

    getPlaybackState() {
      const rec = getPlaybackRound();
      return {
        playing: state.playback.playing,
        currentTime: state.playback.currentTime,
        duration: rec ? rec.duration : 0,
        speed: state.playback.speed,
        activeRoundKey: rec ? rec.key : '',
        round: rec ? rec.round : 0,
        half: rec ? rec.half : 1,
        matchGen: state.matchGen,
        matchOver: state.matchOver,
        visibilityMode: state.matchOver ? 'full_postmatch' : 'viewer_fog',
        visibilityLabel: state.matchOver ? '双方完整轨迹（赛后）' : '本人合法视野（局内）',
      };
    },

    getFrameAt(tSec, viewerOpts) {
      const vo = viewerOpts || {};
      const rec = getPlaybackRound(vo.roundKey);
      const effectiveMatchOver = vo.matchOver !== undefined ? Boolean(vo.matchOver) : state.matchOver;
      const viewerTeam = normTeam(vo.viewerTeam);
      const visibilityMode = effectiveMatchOver ? 'full_postmatch' : 'viewer_fog';
      const visibilityLabel = effectiveMatchOver ? '双方完整轨迹（赛后）' : '本人合法视野（局内）';

      if (!rec) {
        return {
          roundKey: '',
          round: 0,
          half: 1,
          matchGen: state.matchGen,
          mapId: state.mapId,
          t: 0,
          duration: 0,
          matchOver: effectiveMatchOver,
          visibilityMode,
          visibilityLabel,
          actors: [],
          trails: {},
          events: [],
          activeEvents: [],
          keyframes: [],
          bomb: null,
          outcome: null,
        };
      }

      const clampedT = r2(clampNum(tSec != null ? tSec : state.playback.currentTime, 0, Math.max(0, rec.duration)));
      const { actors, bomb } = sampleActorsAtTime(rec, clampedT, viewerTeam, effectiveMatchOver);
      const trails = buildTrailsUpTo(rec, clampedT, viewerTeam, effectiveMatchOver);

      const events = [];
      const activeEvents = [];
      for (let i = 0; i < rec.events.length; i++) {
        const ev = rec.events[i];
        if (!effectiveMatchOver && !isEventVisibleToTeam(ev, viewerTeam)) continue;
        const proj = projectEventForViewer(ev, viewerTeam, effectiveMatchOver);
        if (ev.t <= clampedT + 1e-4) {
          events.push(proj);
          if (clampedT - ev.t <= 1.25) activeEvents.push(proj);
        }
      }

      const keyframes = [];
      for (let i = 0; i < rec.keyframes.length; i++) {
        const kf = rec.keyframes[i];
        const ev = rec.events[kf.eventIndex];
        if (!effectiveMatchOver && (!ev || !isEventVisibleToTeam(ev, viewerTeam))) continue;
        keyframes.push(Object.assign({}, kf));
      }

      return {
        roundKey: rec.key,
        round: rec.round,
        half: rec.half,
        matchGen: rec.matchGen,
        mapId: rec.mapId,
        t: clampedT,
        duration: rec.duration,
        matchOver: effectiveMatchOver,
        visibilityMode,
        visibilityLabel,
        actors,
        trails,
        events,
        activeEvents,
        keyframes,
        bomb,
        outcome: rec.outcome ? Object.assign({}, rec.outcome) : null,
      };
    },
  };

  if (typeof window !== 'undefined') window.RoundReplay = RoundReplay;
  if (typeof globalThis !== 'undefined') globalThis.RoundReplay = RoundReplay;
})();
