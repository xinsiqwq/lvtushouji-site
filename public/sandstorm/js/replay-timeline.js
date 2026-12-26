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

  function cloneAudibleSectorByTeam(src) {
    if (!src || typeof src !== 'object') return null;
    const out = {};
    for (const k in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
      const v = src[k];
      if (v === undefined) continue;
      if (v && typeof v === 'object') {
        out[k] = Object.assign({}, v);
      } else {
        out[k] = v;
      }
    }
    return out;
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
    const actorTeams = {};
    if (Array.isArray(opts.actors)) {
      for (let i = 0; i < opts.actors.length; i++) {
        const a = opts.actors[i];
        if (!a) continue;
        const id = normId(a.id);
        if (!id) continue;
        const tm = normTeam(a.team) || 'CT';
        actorsMeta[id] = {
          id,
          name: String(a.name || ('P' + id)).slice(0, 24),
          team: tm,
          isBot: !!a.isBot,
        };
        actorTeams[id] = tm;
      }
    }
    if (opts.actorTeams && typeof opts.actorTeams === 'object') {
      for (const [idKey, tmVal] of Object.entries(opts.actorTeams)) {
        const id = normId(idKey);
        const tm = normTeam(tmVal);
        if (id && tm) actorTeams[id] = tm;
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
      actorTeams,
      outcome: null,
    };
  }

  function recordActorTeam(rec, actorId, team, overwrite) {
    if (!rec) return;
    const id = normId(actorId);
    const tm = normTeam(team);
    if (!id || !tm) return;
    if (!rec.actorTeams) rec.actorTeams = {};
    // 保留历史回合记录时的阵营；仅在同一回合显式同步/换边刷新时允许覆写当前回合归属
    if (overwrite || !rec.actorTeams[id]) rec.actorTeams[id] = tm;
  }

  function applyActorsToRound(rec, actorsOrMap, overwrite) {
    if (!rec || !actorsOrMap) return;
    if (Array.isArray(actorsOrMap)) {
      for (let i = 0; i < actorsOrMap.length; i++) {
        const a = actorsOrMap[i];
        if (!a) continue;
        const id = normId(a.id);
        if (!id) continue;
        const tm = normTeam(a.team) || (rec.actorTeams && rec.actorTeams[id]) || (rec.actorsMeta && rec.actorsMeta[id] && rec.actorsMeta[id].team) || 'CT';
        rec.actorsMeta[id] = {
          id,
          name: String(a.name || (rec.actorsMeta[id] && rec.actorsMeta[id].name) || ('P' + id)).slice(0, 24),
          team: tm,
          isBot: a.isBot !== undefined ? !!a.isBot : Boolean(rec.actorsMeta[id] && rec.actorsMeta[id].isBot),
        };
        recordActorTeam(rec, id, tm, overwrite);
      }
    } else if (typeof actorsOrMap === 'object') {
      for (const [idKey, tmVal] of Object.entries(actorsOrMap)) {
        const id = normId(idKey);
        const tm = normTeam(tmVal);
        if (!id || !tm) continue;
        recordActorTeam(rec, id, tm, overwrite);
        if (rec.actorsMeta && rec.actorsMeta[id]) {
          rec.actorsMeta[id].team = tm;
        }
      }
    }
  }

  function cloneEndpointVec(v) {
    if (!v) return null;
    if (Array.isArray(v) && v.length >= 3) {
      const x = Number(v[0]), y = Number(v[1]), z = Number(v[2]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        return { x: r2(x), y: r2(y), z: r2(z) };
      }
      return null;
    }
    return cloneVec3(v);
  }

  function attachEventExtraFields(dst, src) {
    if (!dst || !src) return dst;
    // R01 (#12): 射击稳定身份与客户端镜像元数据
    const rawShotId = src.shotId != null && src.shotId !== ''
      ? src.shotId
      : (src.type === 'shot' && src.eid != null && src.eid !== '' ? src.eid : null);
    if (rawShotId != null && rawShotId !== '') dst.shotId = String(rawShotId);
    if (src.shotSeq != null && Number.isFinite(Number(src.shotSeq))) dst.shotSeq = Number(src.shotSeq);
    if (src.ht != null && Number.isFinite(Number(src.ht))) dst.ht = r3(Number(src.ht));
    if (src.pelletIdx != null && Number.isFinite(Number(src.pelletIdx))) dst.pelletIdx = Math.floor(Number(src.pelletIdx));
    if (src.source != null && src.source !== '') dst.source = String(src.source);

    // W06/W07/W08 (#22): 投射物与补给箱/飞刀终点持久化字段（严禁在导出/导入链路剥离）
    const recPos = cloneEndpointVec(src.recoverPos);
    if (recPos) dst.recoverPos = recPos;
    const dropPos = cloneEndpointVec(src.dropPos);
    if (dropPos) dst.dropPos = dropPos;
    const impPos = cloneEndpointVec(src.impactPos);
    if (impPos) dst.impactPos = impPos;
    if (src.p !== undefined) {
      const pVec = cloneEndpointVec(src.p);
      if (pVec) dst.p = pVec;
    }
    if (src.knifeId != null && src.knifeId !== '') dst.knifeId = String(src.knifeId);
    if (src.boltId != null && src.boltId !== '') dst.boltId = String(src.boltId);
    if (src.flareId != null && src.flareId !== '') dst.flareId = String(src.flareId);
    if (src.crateId != null && src.crateId !== '') dst.crateId = String(src.crateId);
    if (src.hitActorId !== undefined && src.hitActorId !== null && src.hitActorId !== '') {
      dst.hitActorId = normId(src.hitActorId);
    } else if (src.hitActorId === null) {
      dst.hitActorId = null;
    }
    if (typeof src.stuck === 'boolean') dst.stuck = src.stuck;
    if (src.kind != null && src.kind !== '') dst.kind = String(src.kind);
    return dst;
  }

  function isClientMirrorShot(ev) {
    if (!ev || ev.type !== 'shot') return false;
    if (ev.source === 'client_mirror') return true;
    const eid = ev.eventId ? String(ev.eventId) : '';
    return /^cshot_/.test(eid);
  }

  function extractClientMirrorHostTime(ev) {
    if (!ev) return null;
    if (ev.ht != null && Number.isFinite(Number(ev.ht))) return Number(ev.ht);
    const eid = ev.eventId ? String(ev.eventId) : '';
    const m = eid.match(/^cshot_[^_]+_(\d+)$/);
    if (m) {
      const ms = Number(m[1]);
      if (Number.isFinite(ms)) return ms / 1000;
    }
    return null;
  }

  function getStableShotKey(ev) {
    if (!ev || ev.type !== 'shot') return '';
    if (ev.shotId != null && ev.shotId !== '') return 'sid:' + String(ev.shotId);
    if (ev.shotSeq != null && Number.isFinite(Number(ev.shotSeq))) return 'seq:' + Number(ev.shotSeq);
    return '';
  }

  function canMatchShotMirrorPair(hostEv, mirrorEv) {
    if (!hostEv || !mirrorEv || hostEv.type !== 'shot' || mirrorEv.type !== 'shot') {
      return { match: false, score: Infinity };
    }
    if (isClientMirrorShot(hostEv) || !isClientMirrorShot(mirrorEv)) {
      return { match: false, score: Infinity };
    }
    if (normId(hostEv.actorId) !== normId(mirrorEv.actorId)) {
      return { match: false, score: Infinity };
    }
    const hw = hostEv.weaponId ? String(hostEv.weaponId) : '';
    const mw = mirrorEv.weaponId ? String(mirrorEv.weaponId) : '';
    if (hw && mw && hw !== mw) {
      return { match: false, score: Infinity };
    }
    const hp = hostEv.pelletIdx != null && Number.isFinite(Number(hostEv.pelletIdx)) ? Math.floor(Number(hostEv.pelletIdx)) : null;
    const mp = mirrorEv.pelletIdx != null && Number.isFinite(Number(mirrorEv.pelletIdx)) ? Math.floor(Number(mirrorEv.pelletIdx)) : null;
    if (hp != null && mp != null && hp !== mp) {
      return { match: false, score: Infinity };
    }
    const hKey = getStableShotKey(hostEv);
    const mKey = getStableShotKey(mirrorEv);
    if (hKey && mKey) {
      return hKey === mKey ? { match: true, score: 0 } : { match: false, score: Infinity };
    }
    const hasHPos = hostEv.x != null && hostEv.y != null && hostEv.z != null;
    const hasMPos = mirrorEv.x != null && mirrorEv.y != null && mirrorEv.z != null;
    let dist = 0;
    if (hasHPos && hasMPos) {
      dist = Math.hypot(
        Number(hostEv.x) - Number(mirrorEv.x),
        Number(hostEv.y) - Number(mirrorEv.y),
        Number(hostEv.z) - Number(mirrorEv.z),
      );
      if (dist > 0.35 + 1e-6) {
        return { match: false, score: Infinity };
      }
    }
    const mirrorHt = extractClientMirrorHostTime(mirrorEv);
    const hostHt = (hostEv.ht != null && Number.isFinite(Number(hostEv.ht))) ? Number(hostEv.ht) : Number(hostEv.t);
    if (mirrorHt != null && Number.isFinite(hostHt)) {
      const dtHt = Math.abs(mirrorHt - hostHt);
      if (dtHt <= 0.025) {
        return { match: true, score: dtHt + dist * 0.1 };
      }
    }
    const dtRel = Math.abs(Number(hostEv.t) - Number(mirrorEv.t));
    if (dtRel <= 0.15 + 1e-6 && ((hasHPos && hasMPos) || (!hasHPos && !hasMPos))) {
      return { match: true, score: 0.05 + dtRel + dist * 0.1 };
    }
    return { match: false, score: Infinity };
  }

  function makeEventCompKey(e) {
    const pIdx = e.pelletIdx != null && Number.isFinite(Number(e.pelletIdx)) ? ('|p' + Math.floor(Number(e.pelletIdx))) : '';
    const sKey = getStableShotKey(e);
    const objId = e.knifeId || e.boltId || e.flareId || e.crateId || '';
    return String(e.type) + '|' + r2(e.t) + '|' + normId(e.actorId) + '|' + normId(e.targetId) + '|' + String(e.site || '') + pIdx + (sKey ? ('|' + sKey) : '') + (objId ? ('|' + objId) : '');
  }

  function resolveViewerTeamForRound(roundRec, viewerOpts) {
    const vo = viewerOpts || {};
    if (vo.isSpectator || vo.viewerRole === 'spec' || vo.viewerRole === 'spectator') {
      return '';
    }
    const viewerId = normId(vo.viewerId);
    if (viewerId && roundRec) {
      if (roundRec.actorTeams && roundRec.actorTeams[viewerId]) {
        return normTeam(roundRec.actorTeams[viewerId]);
      }
      if (roundRec.actorsMeta && roundRec.actorsMeta[viewerId] && roundRec.actorsMeta[viewerId].team) {
        return normTeam(roundRec.actorsMeta[viewerId].team);
      }
      if (roundRec.actorTeams && Object.keys(roundRec.actorTeams).length > 0) {
        // 该回合已登记参与角色阵营，但查看者未参与该回合时，绝不沿用换边后的当前阵营放行旧视角
        return '';
      }
    }
    return normTeam(vo.viewerTeam);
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

  function cloneProjectedEvent(ev, extra) {
    const out = Object.assign({}, ev, extra || null);
    if (ev.recoverPos) out.recoverPos = cloneEndpointVec(ev.recoverPos);
    if (ev.dropPos) out.dropPos = cloneEndpointVec(ev.dropPos);
    if (ev.impactPos) out.impactPos = cloneEndpointVec(ev.impactPos);
    if (ev.p) out.p = cloneEndpointVec(ev.p);
    return out;
  }

  function projectEventForViewer(ev, viewerTeam, matchOver) {
    if (matchOver) {
      return cloneProjectedEvent(ev, { posHidden: false, audibleOnly: false });
    }
    const actorIsAlly = !!(viewerTeam && ev.team === viewerTeam);
    const visuallySpotted = actorIsAlly ||
      (!!viewerTeam && Array.isArray(ev.visibleToTeams) && ev.visibleToTeams.includes(viewerTeam));
    const heardByViewer = !visuallySpotted &&
      (!!viewerTeam && Array.isArray(ev.heardByTeams) && ev.heardByTeams.includes(viewerTeam));

    if (ev.type === 'shot' && !visuallySpotted) {
      // 未目击的敌方枪声（含非消音枪声）：严禁泄露精确射击点与落点坐标，仅允许粗粒度可听方向扇区
      const sectorMap = ev.audibleSectorByTeam && typeof ev.audibleSectorByTeam === 'object' ? ev.audibleSectorByTeam : null;
      const sectorInfo = sectorMap && viewerTeam ? sectorMap[viewerTeam] : null;
      const sectorDeg = sectorInfo && Number.isFinite(Number(sectorInfo.sectorDeg))
        ? Number(sectorInfo.sectorDeg)
        : (ev.audibleSector != null && Number.isFinite(Number(ev.audibleSector)) ? Number(ev.audibleSector) : null);
      const band = sectorInfo && sectorInfo.band ? String(sectorInfo.band) : (ev.audibleBand || null);
      return cloneProjectedEvent(ev, {
        x: null,
        y: null,
        z: null,
        toX: null,
        toY: null,
        toZ: null,
        posHidden: true,
        audibleOnly: heardByViewer,
        audibleSector: sectorDeg,
        audibleBand: band,
      });
    }

    if (ev.type === 'kill' && !visuallySpotted) {
      // 击杀事件对本方公开击杀关系，但严禁泄露未点亮敌方射手的精确坐标
      const targetIsAlly = !!(viewerTeam && ev.targetTeam === viewerTeam);
      return cloneProjectedEvent(ev, {
        x: targetIsAlly ? ev.toX : null,
        y: targetIsAlly ? ev.toY : null,
        z: targetIsAlly ? ev.toZ : null,
        toX: targetIsAlly ? ev.toX : null,
        toY: targetIsAlly ? ev.toY : null,
        toZ: targetIsAlly ? ev.toZ : null,
        posHidden: !targetIsAlly,
        audibleOnly: false,
      });
    }
    if (ev.type === 'c4_plant' && !visuallySpotted) {
      // 安包语音提示包点，但不泄露未点亮安包者的精确点位直至目击或己方视野
      return cloneProjectedEvent(ev, {
        x: null,
        y: null,
        z: null,
        posHidden: true,
        audibleOnly: false,
      });
    }
    return cloneProjectedEvent(ev, { posHidden: false, audibleOnly: false });
  }

  function isActorVisibleInSample(actor, viewerTeam, matchOver) {
    if (!actor) return false;
    if (matchOver) return true;
    return Boolean(viewerTeam && (actor.team === viewerTeam || (actor.spottedBy && actor.spottedBy[viewerTeam])));
  }

  function sampleActorsAtTime(roundRec, tSec, viewerTeam, matchOver) {
    const samples = roundRec.samples;
    if (!samples.length) return { actors: [], bomb: null };

    // 找到满足 samples[idx0].t <= tSec <= samples[idx1].t 的相邻样本
    let idx1 = samples.length - 1;
    let foundGe = false;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].t >= tSec - 1e-5) {
        idx1 = i;
        foundGe = true;
        break;
      }
    }
    const idx0 = foundGe ? Math.max(0, idx1 - 1) : (samples.length - 1);
    const s0 = samples[idx0];
    const s1 = samples[idx1];
    const span = s1.t - s0.t;
    const isBeforeFirst = tSec < samples[0].t - 1e-5;
    const isExactS1 = !isBeforeFirst && (idx0 === idx1 || Math.abs(tSec - s1.t) <= 1e-5 || tSec > s1.t);
    const alpha = (!isBeforeFirst && span > 1e-5) ? clampNum((tSec - s0.t) / span, 0, 1) : 0;

    const map0 = new Map();
    for (let i = 0; i < s0.actors.length; i++) map0.set(s0.actors[i].id, s0.actors[i]);
    const map1 = new Map();
    for (let i = 0; i < s1.actors.length; i++) map1.set(s1.actors[i].id, s1.actors[i]);

    const actors = [];
    if (matchOver) {
      // 赛后完整轨迹：保留所有角色（合并 s0/s1 避免个别样本缺项），正常插值
      const orderedIds = [];
      for (let i = 0; i < s1.actors.length; i++) orderedIds.push(s1.actors[i].id);
      for (let i = 0; i < s0.actors.length; i++) {
        if (!map1.has(s0.actors[i].id)) orderedIds.push(s0.actors[i].id);
      }
      for (let i = 0; i < orderedIds.length; i++) {
        const id = orderedIds[i];
        const a0 = map0.get(id);
        const a1 = map1.get(id);
        const base = isExactS1 ? (a1 || a0) : (a0 || a1);
        const canInterp = Boolean(a0 && a1 && span > 1e-5 && !isBeforeFirst);
        const x = canInterp ? r2(a0.x + (a1.x - a0.x) * alpha) : base.x;
        const y = canInterp ? r2(a0.y + (a1.y - a0.y) * alpha) : base.y;
        const z = canInterp ? r2(a0.z + (a1.z - a0.z) * alpha) : base.z;
        const yaw = canInterp ? r3(lerpAngle(a0.yaw, a1.yaw, alpha)) : base.yaw;
        actors.push({
          id: base.id,
          name: base.name,
          team: base.team,
          x,
          y,
          z,
          yaw,
          alive: base.alive,
          hp: base.hp,
          hasC4: base.hasC4,
          weaponId: base.weaponId,
          spotted: true,
        });
      }
    } else if (!isBeforeFirst) {
      // 局内严格防透视（#02）：
      // · 若 t === s1.t（或已到末尾样本）：按 s1 合法可见性展示
      // · 若 s0.t <= t < s1.t：角色必须在 s0 合法可见才可出现在 t，严禁把仅在未来 s1 首次点亮的敌人倒推显示！
      //   s0 与 s1 均合法可见时平滑插值；仅 s0 可见时严格停留在 s0（绝不泄露未目击的未来坐标）。
      if (isExactS1) {
        for (let i = 0; i < s1.actors.length; i++) {
          const a1 = s1.actors[i];
          if (!isActorVisibleInSample(a1, viewerTeam, false)) continue;
          actors.push({
            id: a1.id,
            name: a1.name,
            team: a1.team,
            x: a1.x,
            y: a1.y,
            z: a1.z,
            yaw: a1.yaw,
            alive: a1.alive,
            hp: a1.hp,
            hasC4: a1.hasC4,
            weaponId: a1.weaponId,
            spotted: true,
          });
        }
      } else {
        for (let i = 0; i < s0.actors.length; i++) {
          const a0 = s0.actors[i];
          if (!isActorVisibleInSample(a0, viewerTeam, false)) continue;
          const a1 = map1.get(a0.id) || null;
          const vis1 = Boolean(a1 && isActorVisibleInSample(a1, viewerTeam, false));
          const x = vis1 ? r2(a0.x + (a1.x - a0.x) * alpha) : a0.x;
          const y = vis1 ? r2(a0.y + (a1.y - a0.y) * alpha) : a0.y;
          const z = vis1 ? r2(a0.z + (a1.z - a0.z) * alpha) : a0.z;
          const yaw = vis1 ? r3(lerpAngle(a0.yaw, a1.yaw, alpha)) : a0.yaw;
          actors.push({
            id: a0.id,
            name: a0.name,
            team: a0.team,
            x,
            y,
            z,
            yaw,
            alive: a0.alive,
            hp: a0.hp,
            hasC4: a0.hasC4,
            weaponId: a0.weaponId,
            spotted: true,
          });
        }
      }
    }

    let bomb = null;
    const bSrc = matchOver
      ? (isExactS1 ? (s1.bomb || s0.bomb) : (s0.bomb || s1.bomb))
      : (isBeforeFirst ? null : (isExactS1 ? s1.bomb : s0.bomb));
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
      if (s.t > tSec + 1e-5) break;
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
          actorTeams: o.actorTeams,
        });
        state.rounds.set(key, rec);
        if (!state.roundOrder.includes(key)) {
          state.roundOrder.push(key);
          while (state.roundOrder.length > MAX_ROUNDS_RETAINED) {
            const oldest = state.roundOrder.shift();
            if (oldest) state.rounds.delete(oldest);
          }
        }
      } else {
        // R01 (#02): 同 (matchGen, half, round) 幂等复用已有样本，同时刷新换边后的最新阵营映射
        if (o.startTime != null && Number.isFinite(Number(o.startTime)) && rec.samples.length === 0) {
          rec.startTime = Number(o.startTime);
        }
        if (Array.isArray(o.actors)) applyActorsToRound(rec, o.actors, true);
        if (o.actorTeams && typeof o.actorTeams === 'object') applyActorsToRound(rec, o.actorTeams, true);
      }

      state.activeRecordKey = key;
      if (!state.playback.roundKey || !state.playback.playing) {
        state.playback.roundKey = key;
      }
      return rec;
    },

    syncActorTeams(actorsOrMap, opts) {
      if (!actorsOrMap) return false;
      const o = opts && typeof opts === 'object' ? opts : {};
      let rec = null;
      if (o.roundKey && state.rounds.has(o.roundKey)) {
        rec = state.rounds.get(o.roundKey);
      } else if (o.round != null) {
        const mg = o.matchGen != null ? o.matchGen : state.matchGen;
        if (state.matchGen && mg && String(mg) !== String(state.matchGen)) return false;
        const hf = o.half != null ? (Number(o.half) === 2 ? 2 : 1) : (getActiveRecordRound()?.half || 1);
        const key = makeRoundKey(mg, hf, o.round);
        rec = state.rounds.get(key) || null;
        if (!rec && o.createIfMissing) {
          rec = this.beginRound({
            matchGen: mg,
            half: hf,
            round: o.round,
            mapId: o.mapId || state.mapId,
            startTime: o.startTime != null ? o.startTime : 0,
            actors: Array.isArray(actorsOrMap) ? actorsOrMap : undefined,
            actorTeams: !Array.isArray(actorsOrMap) ? actorsOrMap : undefined,
          });
          return Boolean(rec);
        }
      } else {
        rec = getActiveRecordRound();
      }
      if (!rec) return false;
      applyActorsToRound(rec, actorsOrMap, true);
      return true;
    },

    recordSample(gameOrSnap, opts) {
      if (!gameOrSnap) return false;
      const o = opts || {};
      if (o.matchGen != null && state.matchGen && String(o.matchGen) !== String(state.matchGen)) return false;

      let rec = getActiveRecordRound();
      if (o.round != null || o.half != null) {
        const targetHalf = o.half != null ? (Number(o.half) === 2 ? 2 : 1) : (rec ? rec.half : 1);
        const targetRound = o.round != null ? Math.max(1, Math.floor(Number(o.round))) : (rec ? rec.round : 1);
        if (!rec) {
          rec = this.beginRound({
            matchGen: o.matchGen != null ? o.matchGen : state.matchGen,
            half: targetHalf,
            round: targetRound,
            mapId: o.mapId || state.mapId,
            startTime: o.startTime != null ? o.startTime : 0,
            actors: Array.isArray(gameOrSnap.actors) ? gameOrSnap.actors : undefined,
          });
        } else if (rec.round !== targetRound || rec.half !== targetHalf) {
          const isForwardAdvance = targetHalf > rec.half || (targetHalf === rec.half && targetRound > rec.round);
          if (!isForwardAdvance) return false;
          rec = this.beginRound({
            matchGen: o.matchGen != null ? o.matchGen : rec.matchGen,
            half: targetHalf,
            round: targetRound,
            mapId: o.mapId || state.mapId,
            startTime: o.startTime != null ? o.startTime : 0,
            actors: Array.isArray(gameOrSnap.actors) ? gameOrSnap.actors : undefined,
          });
        }
      }
      if (!rec) return false;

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
        const explicitTeam = normTeam(a.team);
        const team = explicitTeam || (rec.actorTeams && rec.actorTeams[id]) || (rec.actorsMeta[id] && rec.actorsMeta[id].team) || 'CT';
        const name = String(a.name || (rec.actorsMeta[id] && rec.actorsMeta[id].name) || ('P' + id)).slice(0, 24);
        rec.actorsMeta[id] = { id, name, team, isBot: !!a.isBot };
        // 当前活跃回合样本带显式阵营时即时刷新，杜绝换边首轮残留旧阵营
        recordActorTeam(rec, id, team, Boolean(explicitTeam));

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

      const p = cloneVec3(ev.pos) || cloneEndpointVec(ev.p) || (ev.x != null ? { x: r2(ev.x), y: r2(ev.y || 0), z: r2(ev.z || 0) } : null);
      const to = cloneVec3(ev.toPos) || (ev.toX != null ? { x: r2(ev.toX), y: r2(ev.toY || 0), z: r2(ev.toZ || 0) } : null);
      const actorTeam = normTeam(ev.team);
      const visibleToTeams = normalizeTeamsList(ev.visibleToTeams);
      if (actorTeam && !visibleToTeams.includes(actorTeam)) visibleToTeams.push(actorTeam);
      const heardByTeams = normalizeTeamsList(ev.heardByTeams);

      const item = attachEventExtraFields({
        idx: rec.events.length,
        eventId: ev.eventId != null && ev.eventId !== '' ? String(ev.eventId) : '',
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
        audibleSector: ev.audibleSector != null && Number.isFinite(Number(ev.audibleSector)) ? Number(ev.audibleSector) : null,
        audibleBand: ev.audibleBand ? String(ev.audibleBand) : null,
        audibleSectorByTeam: cloneAudibleSectorByTeam(ev.audibleSectorByTeam),
      }, ev);
      if (item.actorId && item.team) recordActorTeam(rec, item.actorId, item.team);
      if (item.targetId && item.targetTeam) recordActorTeam(rec, item.targetId, item.targetTeam);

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
        eventId: 'round_end_' + rec.key,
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
      const viewerTeam = matchOver ? normTeam(viewerOpts && viewerOpts.viewerTeam) : resolveViewerTeamForRound(rec, viewerOpts);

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
      const viewerTeam = effectiveMatchOver
        ? normTeam(vo.viewerTeam)
        : resolveViewerTeamForRound(rec, vo);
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
          resolvedViewerTeam: viewerTeam,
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

      const rawClampedT = clampNum(tSec != null ? tSec : state.playback.currentTime, 0, Math.max(0, rec.duration));
      const clampedT = r3(rawClampedT);
      const { actors, bomb } = sampleActorsAtTime(rec, rawClampedT, viewerTeam, effectiveMatchOver);
      const trails = buildTrailsUpTo(rec, rawClampedT, viewerTeam, effectiveMatchOver);

      const events = [];
      const activeEvents = [];
      for (let i = 0; i < rec.events.length; i++) {
        const ev = rec.events[i];
        if (!effectiveMatchOver && !isEventVisibleToTeam(ev, viewerTeam)) continue;
        const proj = projectEventForViewer(ev, viewerTeam, effectiveMatchOver);
        if (ev.t <= rawClampedT + 1e-5) {
          events.push(proj);
          if (rawClampedT - ev.t <= 1.25) activeEvents.push(proj);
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
        resolvedViewerTeam: viewerTeam,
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

    // R01 (#12): 房主按查看者在该回合的合法权限导出紧凑单回合/历史同步包（严禁越权下发未点亮敌方轨迹与枪点）
    exportRoundSyncForViewer(roundKeyOrOpts, viewerOpts) {
      let rec = null;
      if (typeof roundKeyOrOpts === 'string') {
        rec = state.rounds.get(roundKeyOrOpts) || null;
      } else if (roundKeyOrOpts && typeof roundKeyOrOpts === 'object') {
        if (roundKeyOrOpts.roundKey && state.rounds.has(roundKeyOrOpts.roundKey)) {
          rec = state.rounds.get(roundKeyOrOpts.roundKey);
        } else if (roundKeyOrOpts.round != null) {
          const mg = roundKeyOrOpts.matchGen != null ? roundKeyOrOpts.matchGen : state.matchGen;
          const hf = Number(roundKeyOrOpts.half) === 2 ? 2 : 1;
          rec = state.rounds.get(makeRoundKey(mg, hf, roundKeyOrOpts.round)) || null;
        }
      } else {
        rec = getActiveRecordRound();
      }
      if (!rec) return null;

      const vo = viewerOpts || {};
      const effectiveMatchOver = vo.matchOver !== undefined ? Boolean(vo.matchOver) : state.matchOver;
      const viewerTeam = effectiveMatchOver ? '' : resolveViewerTeamForRound(rec, vo);
      const maxSamples = Math.max(12, Math.min(240, Number(vo.maxSamples) || 96));

      // 下采样保留首尾与均匀样本，仅携带合法可见角色与雷包
      const srcSamples = rec.samples || [];
      const stride = srcSamples.length > maxSamples ? Math.ceil(srcSamples.length / maxSamples) : 1;
      const filteredSamples = [];
      for (let i = 0; i < srcSamples.length; i++) {
        if (stride > 1 && i !== 0 && i !== srcSamples.length - 1 && (i % stride) !== 0) continue;
        const s = srcSamples[i];
        const actorsOut = [];
        for (let j = 0; j < s.actors.length; j++) {
          const a = s.actors[j];
          const vis = effectiveMatchOver || (viewerTeam && (a.team === viewerTeam || (a.spottedBy && a.spottedBy[viewerTeam])));
          if (!vis) continue;
          actorsOut.push({
            id: a.id,
            name: a.name,
            team: a.team,
            x: a.x,
            y: a.y,
            z: a.z,
            yaw: a.yaw,
            alive: a.alive,
            hp: a.hp,
            hasC4: a.hasC4,
            weaponId: a.weaponId,
            spottedBy: effectiveMatchOver
              ? Object.assign({}, a.spottedBy)
              : { CT: a.team === 'CT' || viewerTeam === 'CT', T: a.team === 'T' || viewerTeam === 'T' },
          });
        }
        let bombOut = null;
        if (s.bomb) {
          const bVis = effectiveMatchOver ||
            s.bomb.planted ||
            (viewerTeam && s.bomb.carrierTeam === viewerTeam) ||
            (viewerTeam && s.bomb.spottedBy && s.bomb.spottedBy[viewerTeam]);
          if (bVis) {
            bombOut = Object.assign({}, s.bomb, {
              spottedBy: s.bomb.spottedBy ? Object.assign({}, s.bomb.spottedBy) : { CT: !!s.bomb.planted, T: true },
            });
          }
        }
        filteredSamples.push({ t: s.t, actors: actorsOut, bomb: bombOut });
      }

      const filteredEvents = [];
      for (let i = 0; i < rec.events.length; i++) {
        const ev = rec.events[i];
        if (!effectiveMatchOver && !isEventVisibleToTeam(ev, viewerTeam)) continue;
        const proj = projectEventForViewer(ev, viewerTeam, effectiveMatchOver);
        // 清理未公开的队伍方向映射，仅保留查看者自己的扇区
        if (!effectiveMatchOver && proj.audibleSectorByTeam) {
          proj.audibleSectorByTeam = viewerTeam && proj.audibleSectorByTeam[viewerTeam]
            ? { [viewerTeam]: Object.assign({}, proj.audibleSectorByTeam[viewerTeam]) }
            : null;
        }
        filteredEvents.push(proj);
      }

      return {
        key: rec.key,
        matchGen: rec.matchGen,
        half: rec.half,
        round: rec.round,
        mapId: rec.mapId,
        startTime: rec.startTime,
        duration: rec.duration,
        actorTeams: Object.assign({}, rec.actorTeams || {}),
        actorsMeta: JSON.parse(JSON.stringify(rec.actorsMeta || {})),
        samples: filteredSamples,
        events: filteredEvents,
        outcome: rec.outcome ? Object.assign({}, rec.outcome) : null,
      };
    },

    exportHistorySyncForViewer(viewerOpts) {
      const vo = viewerOpts || {};
      const rounds = [];
      for (let i = 0; i < state.roundOrder.length; i++) {
        const r = this.exportRoundSyncForViewer(state.roundOrder[i], vo);
        if (r) rounds.push(r);
      }
      return {
        matchId: state.matchId,
        matchGen: state.matchGen,
        mapId: state.mapId,
        modeId: state.modeId,
        matchOver: vo.matchOver !== undefined ? Boolean(vo.matchOver) : state.matchOver,
        rounds,
      };
    },

    importRoundSync(roundPayload) {
      if (!roundPayload || typeof roundPayload !== 'object') return false;
      const incomingGen = roundPayload.matchGen != null ? roundPayload.matchGen : state.matchGen;
      if (state.rounds.size > 0 && state.matchGen && incomingGen && String(incomingGen) !== String(state.matchGen)) {
        this.beginMatch({
          matchId: roundPayload.matchId || state.matchId,
          matchGen: incomingGen,
          mapId: roundPayload.mapId || state.mapId,
          modeId: roundPayload.modeId || state.modeId,
        });
      } else if (incomingGen) {
        state.matchGen = incomingGen;
      }

      const half = Number(roundPayload.half) === 2 ? 2 : 1;
      const round = Math.max(1, Math.floor(Number(roundPayload.round) || 1));
      const key = makeRoundKey(state.matchGen, half, round);
      let rec = state.rounds.get(key);
      if (!rec) {
        rec = createRoundRecord({
          matchGen: state.matchGen,
          half,
          round,
          mapId: roundPayload.mapId || state.mapId,
          startTime: roundPayload.startTime != null ? roundPayload.startTime : 0,
          actorTeams: roundPayload.actorTeams,
        });
        state.rounds.set(key, rec);
        if (!state.roundOrder.includes(key)) {
          state.roundOrder.push(key);
          while (state.roundOrder.length > MAX_ROUNDS_RETAINED) {
            const oldest = state.roundOrder.shift();
            if (oldest) state.rounds.delete(oldest);
          }
        }
      }

      if (roundPayload.actorTeams && typeof roundPayload.actorTeams === 'object') {
        for (const [idKey, tmVal] of Object.entries(roundPayload.actorTeams)) {
          recordActorTeam(rec, idKey, tmVal, true);
        }
      }
      if (roundPayload.actorsMeta && typeof roundPayload.actorsMeta === 'object') {
        for (const [idKey, meta] of Object.entries(roundPayload.actorsMeta)) {
          if (!meta || typeof meta !== 'object') continue;
          const id = normId(meta.id != null ? meta.id : idKey);
          const tm = normTeam(meta.team) || 'CT';
          if (!id) continue;
          rec.actorsMeta[id] = {
            id,
            name: String(meta.name || ('P' + id)).slice(0, 24),
            team: tm,
            isBot: !!meta.isBot,
          };
          recordActorTeam(rec, id, tm, true);
        }
      }

      // 合并样本（按 t 去重并保序）
      if (Array.isArray(roundPayload.samples) && roundPayload.samples.length) {
        for (let i = 0; i < roundPayload.samples.length; i++) {
          const s = roundPayload.samples[i];
          if (!s || !Array.isArray(s.actors)) continue;
          const st = r2(Math.max(0, Number(s.t) || 0));
          const dupIdx = rec.samples.findIndex((x) => Math.abs(x.t - st) < 0.02);
          if (dupIdx >= 0) {
            // 房主同步样本（尤其是赛后全量）覆盖更少角色的旧样本
            if (s.actors.length >= rec.samples[dupIdx].actors.length) {
              rec.samples[dupIdx] = {
                t: st,
                actors: s.actors.map((a) => Object.assign({}, a)),
                bomb: s.bomb ? Object.assign({}, s.bomb) : rec.samples[dupIdx].bomb,
              };
            }
          } else if (rec.samples.length < MAX_SAMPLES_PER_ROUND) {
            rec.samples.push({
              t: st,
              actors: s.actors.map((a) => Object.assign({}, a)),
              bomb: s.bomb ? Object.assign({}, s.bomb) : null,
            });
          }
          if (st > rec.duration) rec.duration = st;
        }
        rec.samples.sort((a, b) => a.t - b.t);
        if (rec.samples.length) rec.lastSampleT = rec.samples[rec.samples.length - 1].t;
      }

      // 合并事件（按 eventId、稳定 shotId/shotSeq、客端镜像 1-to-1 配对或复合签名去重，重建有序关键帧）
      if (Array.isArray(roundPayload.events) && roundPayload.events.length) {
        const existingCompKeys = new Set();
        const existingByEventId = new Map();
        const existingByShotKey = new Map();
        const pairedMirrorIndices = new Set();
        const pairedHostIndices = new Set();
        for (let i = 0; i < rec.events.length; i++) {
          const e = rec.events[i];
          existingCompKeys.add(makeEventCompKey(e));
          if (e.eventId) existingByEventId.set(e.eventId, i);
          const sk = getStableShotKey(e);
          if (sk && !existingByShotKey.has(sk)) existingByShotKey.set(sk, i);
        }

        for (let i = 0; i < roundPayload.events.length; i++) {
          const ev = roundPayload.events[i];
          if (!ev || !ev.type) continue;
          const eid = ev.eventId ? String(ev.eventId) : '';
          const relT = r2(Math.max(0, Number(ev.t) || 0));
          const p = cloneVec3(ev.pos) || cloneEndpointVec(ev.p);
          const item = attachEventExtraFields({
            idx: rec.events.length,
            eventId: eid,
            t: relT,
            type: String(ev.type),
            actorId: normId(ev.actorId),
            actorName: ev.actorName ? String(ev.actorName).slice(0, 24) : '',
            team: normTeam(ev.team),
            targetId: normId(ev.targetId),
            targetName: ev.targetName ? String(ev.targetName).slice(0, 24) : '',
            targetTeam: normTeam(ev.targetTeam),
            x: ev.x != null ? r2(ev.x) : (p ? p.x : null),
            y: ev.y != null ? r2(ev.y) : (p ? p.y : null),
            z: ev.z != null ? r2(ev.z) : (p ? p.z : null),
            toX: ev.toX != null ? r2(ev.toX) : null,
            toY: ev.toY != null ? r2(ev.toY) : null,
            toZ: ev.toZ != null ? r2(ev.toZ) : null,
            weaponId: ev.weaponId ? String(ev.weaponId) : '',
            weaponName: ev.weaponName ? String(ev.weaponName) : '',
            nadeType: ev.nadeType ? String(ev.nadeType) : '',
            site: ev.site ? String(ev.site) : '',
            winner: normTeam(ev.winner),
            reason: ev.reason ? String(ev.reason) : '',
            flags: ev.flags && typeof ev.flags === 'object' ? Object.assign({}, ev.flags) : null,
            visibleToTeams: normalizeTeamsList(ev.visibleToTeams),
            heardByTeams: normalizeTeamsList(ev.heardByTeams),
            audibleSector: ev.audibleSector != null && Number.isFinite(Number(ev.audibleSector)) ? Number(ev.audibleSector) : null,
            audibleBand: ev.audibleBand ? String(ev.audibleBand) : null,
            audibleSectorByTeam: cloneAudibleSectorByTeam(ev.audibleSectorByTeam),
          }, ev);

          const incomingIsMirror = isClientMirrorShot(item);
          const incomingShotKey = getStableShotKey(item);
          const compKey = makeEventCompKey(item);

          // 1) 精确 eventId 匹配：若本地为镜像而导入为权威房主版本则原地替换，否则跳过
          if (eid && rec.seenEventIds.has(eid)) {
            const existIdx = existingByEventId.get(eid);
            if (existIdx != null && isClientMirrorShot(rec.events[existIdx]) && !incomingIsMirror) {
              item.idx = existIdx;
              rec.events[existIdx] = item;
              pairedMirrorIndices.add(existIdx);
              existingCompKeys.add(compKey);
              if (incomingShotKey) existingByShotKey.set(incomingShotKey, existIdx);
              if (relT > rec.duration) rec.duration = relT;
            }
            continue;
          }

          // 2) 稳定 shotId / shotSeq 匹配：合并为权威房主版本（单条保留）
          if (incomingShotKey && existingByShotKey.has(incomingShotKey)) {
            const existIdx = existingByShotKey.get(incomingShotKey);
            if (!incomingIsMirror && isClientMirrorShot(rec.events[existIdx])) {
              const oldEid = rec.events[existIdx].eventId;
              if (oldEid) rec.seenEventIds.add(oldEid);
              item.idx = existIdx;
              rec.events[existIdx] = item;
              if (eid) {
                rec.seenEventIds.add(eid);
                existingByEventId.set(eid, existIdx);
              }
              pairedMirrorIndices.add(existIdx);
              existingCompKeys.add(compKey);
              if (relT > rec.duration) rec.duration = relT;
            } else if (eid) {
              rec.seenEventIds.add(eid);
            }
            continue;
          }

          // 3) 房主权威枪声 <-> 客端 cshot_* 镜像 1-to-1 配对去重（绝不合并两条权威枪声！）
          if (item.type === 'shot') {
            if (!incomingIsMirror) {
              let bestIdx = -1;
              let bestScore = Infinity;
              for (let j = 0; j < rec.events.length; j++) {
                if (pairedMirrorIndices.has(j)) continue;
                const cand = rec.events[j];
                if (!isClientMirrorShot(cand)) continue;
                const m = canMatchShotMirrorPair(item, cand);
                if (m.match && m.score < bestScore) {
                  bestScore = m.score;
                  bestIdx = j;
                }
              }
              if (bestIdx >= 0) {
                const oldEid = rec.events[bestIdx].eventId;
                if (oldEid) rec.seenEventIds.add(oldEid);
                item.idx = bestIdx;
                rec.events[bestIdx] = item;
                pairedMirrorIndices.add(bestIdx);
                if (eid) {
                  rec.seenEventIds.add(eid);
                  existingByEventId.set(eid, bestIdx);
                }
                if (incomingShotKey) existingByShotKey.set(incomingShotKey, bestIdx);
                existingCompKeys.add(compKey);
                if (relT > rec.duration) rec.duration = relT;
                continue;
              }
            } else {
              let matchedHostIdx = -1;
              let bestScore = Infinity;
              for (let j = 0; j < rec.events.length; j++) {
                if (pairedHostIndices.has(j)) continue;
                const cand = rec.events[j];
                if (cand.type !== 'shot' || isClientMirrorShot(cand)) continue;
                const m = canMatchShotMirrorPair(cand, item);
                if (m.match && m.score < bestScore) {
                  bestScore = m.score;
                  matchedHostIdx = j;
                }
              }
              if (matchedHostIdx >= 0) {
                pairedHostIndices.add(matchedHostIdx);
                if (eid) rec.seenEventIds.add(eid);
                continue;
              }
            }
          }

          // 4) 复合签名去重（保留不同权威 eventId 的独立枪声，不误伤同毫秒双发/多弹丸）
          const hasDistinctAuthShotId = item.type === 'shot' && !incomingIsMirror && Boolean(eid);
          if (!hasDistinctAuthShotId && existingCompKeys.has(compKey)) {
            if (eid) rec.seenEventIds.add(eid);
            continue;
          }
          if (rec.events.length >= MAX_EVENTS_PER_ROUND) break;
          if (eid) {
            rec.seenEventIds.add(eid);
            existingByEventId.set(eid, rec.events.length);
          }
          if (incomingShotKey && !existingByShotKey.has(incomingShotKey)) {
            existingByShotKey.set(incomingShotKey, rec.events.length);
          }
          existingCompKeys.add(compKey);
          rec.events.push(item);
          if (relT > rec.duration) rec.duration = relT;
        }
        rec.events.sort((a, b) => a.t - b.t || a.idx - b.idx);
        rec.keyframes = [];
        for (let i = 0; i < rec.events.length; i++) {
          const item = rec.events[i];
          item.idx = i;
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
        }
      }

      if (Number.isFinite(Number(roundPayload.duration)) && Number(roundPayload.duration) > rec.duration) {
        rec.duration = r2(Number(roundPayload.duration));
      }

      if (roundPayload.outcome && typeof roundPayload.outcome === 'object') {
        const oc = roundPayload.outcome;
        rec.outcome = {
          winner: normTeam(oc.winner) || 'CT',
          reason: String(oc.reason || 'elim'),
          mvpId: normId(oc.mvpId),
          mvpName: oc.mvpName ? String(oc.mvpName).slice(0, 24) : '',
          scoreCT: Math.max(0, Math.round(Number(oc.scoreCT) || 0)),
          scoreT: Math.max(0, Math.round(Number(oc.scoreT) || 0)),
          duration: r2(Math.max(rec.duration, Number(oc.duration) || 0)),
        };
        const histEntry = {
          key: rec.key,
          matchGen: rec.matchGen,
          round: rec.round,
          half: rec.half,
          winner: rec.outcome.winner,
          reason: rec.outcome.reason,
          mvpId: rec.outcome.mvpId,
          mvpName: rec.outcome.mvpName,
          scoreCT: rec.outcome.scoreCT,
          scoreT: rec.outcome.scoreT,
          duration: rec.outcome.duration,
        };
        const existIdx = state.perRoundHistory.findIndex((h) => h.key === rec.key);
        if (existIdx >= 0) state.perRoundHistory[existIdx] = histEntry;
        else state.perRoundHistory.push(histEntry);
      }

      if (!state.activeRecordKey) state.activeRecordKey = key;
      if (!state.playback.roundKey) state.playback.roundKey = key;
      return true;
    },

    importHistorySync(payload) {
      if (!payload || typeof payload !== 'object') return false;
      const incomingGen = payload.matchGen != null ? payload.matchGen : (payload.mg != null ? payload.mg : state.matchGen);
      if (state.rounds.size > 0 && state.matchGen && incomingGen && String(incomingGen) !== String(state.matchGen)) {
        this.beginMatch({
          matchId: payload.matchId || state.matchId,
          matchGen: incomingGen,
          mapId: payload.mapId || state.mapId,
          modeId: payload.modeId || state.modeId,
        });
      } else if (incomingGen) {
        state.matchGen = incomingGen;
      }
      if (payload.matchOver) state.matchOver = true;
      const list = Array.isArray(payload.rounds) ? payload.rounds : (payload.round ? [payload.round] : []);
      let imported = 0;
      for (let i = 0; i < list.length; i++) {
        if (this.importRoundSync(list[i])) imported++;
      }
      return imported > 0 || Boolean(payload.matchOver);
    },

    // R01 (#12): UTF-8 字节预算精确计算、安全分片序列化与乱序重组器（严守 DO 65,536 B 文本上限）
    utf8ByteLength(str) {
      return utf8ByteLength(str);
    },

    buildChunkedSyncFrames(syncPayload, opts) {
      if (!syncPayload || typeof syncPayload !== 'object') return [];
      const o = opts && typeof opts === 'object' ? opts : {};
      const rawJson = JSON.stringify(syncPayload);
      if (typeof rawJson !== 'string' || !rawJson.length) return [];

      const mode = typeof o.mode === 'string' && o.mode ? o.mode : 'sync';
      const hasMg = o.mg != null && o.mg !== '' && o.mg !== 0;
      const mg = hasMg ? o.mg : null;
      const syncId = (o.syncId != null && String(o.syncId))
        ? String(o.syncId)
        : ('rs_' + String(hasMg ? mg : (state.matchGen || 0)) + '_' + (++chunkSyncSeq));
      const wrapperPrefix = typeof o.wrapperPrefix === 'string' ? o.wrapperPrefix : '999|';
      const hardCap = 65535;
      const reqCap = Number(o.maxUtf8Bytes);
      const maxUtf8Bytes = Math.max(
        256,
        Math.min(hardCap, Number.isFinite(reqCap) && reqCap > 0 ? Math.floor(reqCap) : 48000),
      );

      const checksum = fnv1a32Hex(rawJson);
      const totalBytes = utf8ByteLength(rawJson);
      const probeFrame = Object.assign(
        {
          t: 'replay_sync_chunk',
          syncId,
          mode,
          seq: 999999,
          total: 999999,
          chunk: '',
          checksum,
          totalBytes,
        },
        hasMg ? { mg } : null,
      );
      const envelopeBytes = utf8ByteLength(wrapperPrefix + JSON.stringify(probeFrame));
      const chunkBudget = Math.max(16, maxUtf8Bytes - envelopeBytes);

      const chunks = [];
      let start = 0;
      let used = 0;
      let i = 0;
      const len = rawJson.length;
      while (i < len) {
        const code = rawJson.charCodeAt(i);
        let step = 1;
        let charJsonBytes = 1;
        if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
          charJsonBytes = 2;
        } else if (code < 0x20) {
          charJsonBytes = 6;
        } else if (code <= 0x7f) {
          charJsonBytes = 1;
        } else if (code <= 0x7ff) {
          charJsonBytes = 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
          if (i + 1 < len) {
            const next = rawJson.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
              step = 2;
              charJsonBytes = 4;
            } else {
              charJsonBytes = 6;
            }
          } else {
            charJsonBytes = 6;
          }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          charJsonBytes = 6;
        } else {
          charJsonBytes = 3;
        }

        if (used > 0 && used + charJsonBytes > chunkBudget) {
          chunks.push(rawJson.slice(start, i));
          start = i;
          used = 0;
        }
        used += charJsonBytes;
        i += step;
      }
      if (start < len || !chunks.length) {
        chunks.push(rawJson.slice(start));
      }

      const total = chunks.length;
      const frames = new Array(total);
      for (let seq = 0; seq < total; seq++) {
        const frame = {
          t: 'replay_sync_chunk',
          syncId,
          mode,
          seq,
          total,
          chunk: chunks[seq],
          checksum,
          totalBytes,
        };
        if (hasMg) frame.mg = mg;
        frames[seq] = frame;
      }
      return frames;
    },

    createChunkReassembler(opts) {
      const o = opts && typeof opts === 'object' ? opts : {};
      const ttlMs = Math.max(1000, Number(o.ttlMs) || 30000);
      const maxPending = Math.max(1, Number(o.maxPending) || 16);
      const maxTotalChunks = Math.max(1, Number(o.maxTotalChunks) || 512);
      const maxHistory = Math.max(8, Number(o.maxCompletedHistory) || 64);
      const getNow = typeof o.now === 'function' ? o.now : () => Date.now();

      const pending = new Map();
      const completedIds = new Set();
      const supersededIds = new Set();
      let highestMg = null;
      let orderSeq = 0;

      function rememberBounded(setRef, id) {
        setRef.add(id);
        if (setRef.size > maxHistory) {
          const oldest = setRef.values().next().value;
          if (oldest !== undefined) setRef.delete(oldest);
        }
      }

      function makeRes(fields) {
        return Object.assign(
          {
            complete: false,
            duplicate: false,
            ignored: false,
            invalid: false,
            syncId: '',
            received: 0,
            total: 0,
            payload: null,
            mode: 'sync',
            error: null,
          },
          fields || null,
        );
      }

      function prune(nowMs) {
        const now = nowMs != null && Number.isFinite(Number(nowMs)) ? Number(nowMs) : getNow();
        let pruned = 0;
        for (const [sid, entry] of pending.entries()) {
          if (now - entry.updatedAt > ttlMs) {
            pending.delete(sid);
            rememberBounded(supersededIds, sid);
            pruned++;
          }
        }
        return pruned;
      }

      function reset() {
        pending.clear();
        completedIds.clear();
        supersededIds.clear();
        highestMg = null;
        orderSeq = 0;
      }

      function push(frame, nowMs) {
        const now = nowMs != null && Number.isFinite(Number(nowMs)) ? Number(nowMs) : getNow();
        if (!frame || typeof frame !== 'object' || frame.t !== 'replay_sync_chunk') {
          return makeRes({ invalid: true, error: 'invalid_frame' });
        }
        const syncId = frame.syncId != null ? String(frame.syncId) : '';
        const mode = typeof frame.mode === 'string' && frame.mode ? frame.mode : 'sync';
        const seq = frame.seq;
        const total = frame.total;
        if (
          !syncId ||
          !Number.isInteger(seq) ||
          !Number.isInteger(total) ||
          total <= 0 ||
          total > maxTotalChunks ||
          seq < 0 ||
          seq >= total ||
          typeof frame.chunk !== 'string'
        ) {
          return makeRes({ invalid: true, syncId, total: Number.isInteger(total) ? total : 0, mode, error: 'invalid_chunk_bounds' });
        }

        const frameMg = frame.mg != null && Number.isFinite(Number(frame.mg)) ? Number(frame.mg) : null;
        if (frameMg != null && highestMg != null && frameMg < highestMg) {
          return makeRes({ ignored: true, syncId, total, mode, error: 'stale_match_gen' });
        }
        if (frameMg != null && (highestMg == null || frameMg > highestMg)) {
          // 代际推进：丢弃旧代际未完成分片，防止跨局残留
          for (const [sid, entry] of pending.entries()) {
            if (entry.mg != null && entry.mg < frameMg) {
              pending.delete(sid);
              rememberBounded(supersededIds, sid);
            }
          }
          highestMg = frameMg;
        }

        prune(now);

        if (completedIds.has(syncId)) {
          return makeRes({ duplicate: true, ignored: true, syncId, received: total, total, mode });
        }
        if (supersededIds.has(syncId)) {
          return makeRes({ ignored: true, syncId, total, mode, error: 'superseded' });
        }

        const checksum = typeof frame.checksum === 'string' ? frame.checksum : '';
        const totalBytes = frame.totalBytes != null && Number.isFinite(Number(frame.totalBytes))
          ? Number(frame.totalBytes)
          : null;

        let entry = pending.get(syncId);
        if (!entry) {
          if (pending.size >= maxPending) {
            // 淘汰最久未更新的未完成同步
            let oldestId = null;
            let oldestAt = Infinity;
            for (const [sid, ent] of pending.entries()) {
              if (ent.updatedAt < oldestAt) {
                oldestAt = ent.updatedAt;
                oldestId = sid;
              }
            }
            if (oldestId != null) {
              pending.delete(oldestId);
              rememberBounded(supersededIds, oldestId);
            }
          }
          entry = {
            syncId,
            mode,
            mg: frameMg,
            total,
            checksum,
            totalBytes,
            chunks: new Array(total),
            received: 0,
            createdAt: now,
            updatedAt: now,
            order: ++orderSeq,
          };
          pending.set(syncId, entry);
        } else {
          if (
            entry.total !== total ||
            (entry.checksum && checksum && entry.checksum !== checksum) ||
            (entry.totalBytes != null && totalBytes != null && entry.totalBytes !== totalBytes)
          ) {
            pending.delete(syncId);
            return makeRes({ invalid: true, syncId, received: entry.received, total, mode, error: 'metadata_mismatch' });
          }
          if (!entry.checksum && checksum) entry.checksum = checksum;
          if (entry.totalBytes == null && totalBytes != null) entry.totalBytes = totalBytes;
          entry.updatedAt = now;
        }

        if (entry.chunks[seq] !== undefined) {
          if (entry.chunks[seq] !== frame.chunk) {
            pending.delete(syncId);
            return makeRes({ invalid: true, syncId, received: entry.received, total, mode, error: 'chunk_conflict' });
          }
          return makeRes({ duplicate: true, ignored: true, syncId, received: entry.received, total, mode });
        }

        entry.chunks[seq] = frame.chunk;
        entry.received += 1;

        if (entry.received < entry.total) {
          return makeRes({ syncId, received: entry.received, total: entry.total, mode: entry.mode });
        }

        const fullJson = entry.chunks.join('');
        pending.delete(syncId);

        if (entry.totalBytes != null && utf8ByteLength(fullJson) !== entry.totalBytes) {
          return makeRes({ invalid: true, syncId, received: entry.received, total: entry.total, mode: entry.mode, error: 'length_mismatch' });
        }
        if (entry.checksum && fnv1a32Hex(fullJson) !== entry.checksum) {
          return makeRes({ invalid: true, syncId, received: entry.received, total: entry.total, mode: entry.mode, error: 'checksum_mismatch' });
        }

        let payload = null;
        try {
          payload = JSON.parse(fullJson);
        } catch (err) {
          return makeRes({ invalid: true, syncId, received: entry.received, total: entry.total, mode: entry.mode, error: 'json_parse_error' });
        }

        rememberBounded(completedIds, syncId);
        // 完整状态同步完成后，将同模式或被赛后全量覆盖的更早未完成 syncId 标记为已过期，杜绝旧分片乱入
        const supersedesAll = entry.mode === 'match_over';
        const supersedesSameFullMode = entry.mode === 'reconnect' || entry.mode === 'sync';
        if (supersedesAll || supersedesSameFullMode) {
          for (const [otherId, otherEntry] of pending.entries()) {
            if (otherEntry.order < entry.order && (supersedesAll || otherEntry.mode === entry.mode)) {
              pending.delete(otherId);
              rememberBounded(supersededIds, otherId);
            }
          }
        }

        return makeRes({
          complete: true,
          syncId,
          received: entry.total,
          total: entry.total,
          payload,
          mode: entry.mode,
        });
      }

      return { push, reset, prune };
    },
  };

  let chunkSyncSeq = 0;

  function utf8ByteLength(str) {
    const s = String(str == null ? '' : str);
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code <= 0x7f) {
        bytes += 1;
      } else if (code <= 0x7ff) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff) {
        if (i + 1 < s.length) {
          const next = s.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            bytes += 4;
            i++;
            continue;
          }
        }
        bytes += 3;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function fnv1a32Hex(str) {
    const s = String(str == null ? '' : str);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h ^= c & 0xff;
      h = Math.imul(h, 0x01000193);
      if (c > 0xff) {
        h ^= (c >>> 8) & 0xff;
        h = Math.imul(h, 0x01000193);
      }
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  if (typeof window !== 'undefined') window.RoundReplay = RoundReplay;
  if (typeof globalThis !== 'undefined') globalThis.RoundReplay = RoundReplay;
})();
