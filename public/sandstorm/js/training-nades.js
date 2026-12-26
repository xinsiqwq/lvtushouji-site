'use strict';
// ======================================================================
//  training-nades.js —— T04 多条投掷书签 + T05 跟随小窗/落点回放/落点偏差对比
//  - T04：多地图多书签持久化 CRUD、地图几何版本指纹校验与重校提醒、一键复位、保留 N 键复投
//  - T05：投掷轨迹/反弹点/落点实时追踪、跟随小窗相机状态、落点回放、历次落点偏差统计
//  - 严格模式门禁：仅在单人靶场/练习模式生效，竞技/搭档/团队/回防联机中彻底关闭零额外视野
// ======================================================================
const NadeTrainer = (() => {
  const STORAGE_KEY = 'sandstorm_nade_bookmarks_v1';
  const HISTORY_STORAGE_KEY = 'sandstorm_nade_landings_v1';
  const ALLOWED_PRACTICE_MODES = new Set(['range', 'practice', 'training', 'nade_practice']);
  const STANCES = Object.freeze(['stand', 'crouch', 'jump']);
  const THROW_TYPES = Object.freeze(['left', 'right', 'middle', 'jumpthrow']);
  const NADE_TYPES = Object.freeze(['smoke', 'flash', 'he', 'molly']);
  const MAX_TRACK_POINTS = 240;
  const MAX_HISTORY_PER_KEY = 24;
  const POST_LAND_HOLD_SEC = 3.0;
  const REPLAY_END_HOLD_SEC = 1.6;

  function toNum(v, fb = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  }

  function round3(v) {
    return Math.round(toNum(v, 0) * 1000) / 1000;
  }

  function cloneVec3(p) {
    if (!p) return { x: 0, y: 0, z: 0 };
    if (Array.isArray(p)) return { x: round3(p[0]), y: round3(p[1]), z: round3(p[2]) };
    return { x: round3(p.x), y: round3(p.y), z: round3(p.z) };
  }

  function fnv1a32(str) {
    let h = 0x811c9dc5;
    const s = String(str == null ? '' : str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function normalizeNadeType(raw) {
    const k = String(raw || 'smoke').toLowerCase();
    if (k === 'molotov' || k === 'incgrenade' || k === 'incendiary' || k === 'molly') return 'molly';
    if (k === 'flash' || k === 'flashbang') return 'flash';
    if (k === 'he' || k === 'hegrenade' || k === 'frag') return 'he';
    return 'smoke';
  }

  function nadeTypeToWeaponId(nadeType) {
    const k = normalizeNadeType(nadeType);
    return k === 'molly' ? 'molotov' : k;
  }

  function normalizeStance(raw) {
    const k = String(raw || 'stand').toLowerCase();
    return STANCES.includes(k) ? k : 'stand';
  }

  function normalizeThrowType(raw) {
    const k = String(raw || 'left').toLowerCase();
    return THROW_TYPES.includes(k) ? k : 'left';
  }

  function distHoriz(a, b) {
    return Math.hypot((a.x || 0) - (b.x || 0), (a.z || 0) - (b.z || 0));
  }

  function dist3D(a, b) {
    return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
  }

  // 严格练习模式门禁：仅单人靶场/练习模式允许，所有竞技/匹配/多人联机/回防模式强制禁止
  function isPracticeAllowed(modeOrGame) {
    if (!modeOrGame) return false;
    if (typeof modeOrGame === 'string') {
      return ALLOWED_PRACTICE_MODES.has(modeOrGame.toLowerCase());
    }
    if (typeof modeOrGame === 'object') {
      // 任何联机/客户端/多人标记一律禁止
      if (modeOrGame.client === true) return false;
      if (modeOrGame.multiplayer === true || modeOrGame.isMultiplayer === true) return false;
      if (modeOrGame.opts && (modeOrGame.opts.multiplayer === true || modeOrGame.opts.online === true)) return false;
      if (modeOrGame.net && (modeOrGame.net.connected || modeOrGame.net.inRoom || modeOrGame.net.host)) return false;

      const modeObj = modeOrGame.mode && typeof modeOrGame.mode === 'object' ? modeOrGame.mode : modeOrGame;
      const modeId = String(modeObj.id || modeObj.modeId || modeObj.mode || '').toLowerCase();
      return ALLOWED_PRACTICE_MODES.has(modeId);
    }
    return false;
  }

  const versionOverrides = new Map();
  const loadedMapVersions = new Map();

  function setMapVersionOverride(mapId, versionStr) {
    const id = String(mapId || '').trim();
    if (!id) return;
    if (versionStr == null || versionStr === '') versionOverrides.delete(id);
    else versionOverrides.set(id, String(versionStr));
  }

  // 确定性计算地图几何/版本指纹，地图改版后能精准触发重校警告
  function getMapVersion(mapOrId) {
    if (!mapOrId) return 'v1:unknown:00000000';
    if (typeof mapOrId === 'string') {
      const id = mapOrId.trim() || 'dust';
      if (versionOverrides.has(id)) return versionOverrides.get(id);
      if (loadedMapVersions.has(id)) return loadedMapVersions.get(id);
      if (typeof MapGen !== 'undefined' && MapGen && MapGen.MAP_BY_ID && MapGen.MAP_BY_ID[id]) {
        const m = MapGen.MAP_BY_ID[id];
        if (m.mapVersion || m.version) return String(m.mapVersion || m.version);
        const sig = JSON.stringify({
          id: m.id,
          weather: m.weather || '',
          shadowBounds: m.shadowBounds || null,
          el: m.lighting ? m.lighting.el : null,
          az: m.lighting ? m.lighting.az : null,
        });
        return `v1:${id}:${fnv1a32(sig)}`;
      }
      return `v1:${id}:${fnv1a32(id)}`;
    }
    if (typeof mapOrId === 'object') {
      const id = String(mapOrId.id || mapOrId.mapId || 'dust').trim() || 'dust';
      if (versionOverrides.has(id)) return versionOverrides.get(id);
      let ver;
      if (mapOrId.mapVersion) {
        ver = String(mapOrId.mapVersion);
      } else if (mapOrId.version) {
        ver = String(mapOrId.version);
      } else {
        const sitesSig = mapOrId.sites
          ? Object.keys(mapOrId.sites).sort().map((k) => {
              const s = mapOrId.sites[k];
              return [k, s && s.center ? cloneVec3(s.center) : null, s && s.min ? s.min : null, s && s.max ? s.max : null];
            })
          : null;
        const spawnsSig = mapOrId.spawns
          ? {
              CT: Array.isArray(mapOrId.spawns.CT) ? mapOrId.spawns.CT.map(cloneVec3) : [],
              T: Array.isArray(mapOrId.spawns.T) ? mapOrId.spawns.T.map(cloneVec3) : [],
            }
          : null;
        const pointsSig = mapOrId.points
          ? Object.keys(mapOrId.points).sort().map((k) => [k, cloneVec3(mapOrId.points[k])])
          : null;
        const payload = JSON.stringify({
          id,
          geometryHash: mapOrId.geometryHash || null,
          boxCount: Array.isArray(mapOrId.boxes) ? mapOrId.boxes.length : null,
          sites: sitesSig,
          spawns: spawnsSig,
          points: pointsSig,
        });
        ver = `v1:${id}:${fnv1a32(payload)}`;
      }
      loadedMapVersions.set(id, ver);
      return ver;
    }
    return 'v1:unknown:00000000';
  }

  function checkBookmarkCompatibility(bookmark, currentMapVersion) {
    const savedVersion = String((bookmark && bookmark.mapVersion) || '');
    const mapId = (bookmark && bookmark.mapId) || 'dust';
    const currentVersion = String(currentMapVersion || getMapVersion(mapId));
    const compatible = !!(savedVersion && savedVersion === currentVersion);
    return {
      compatible,
      needsRecalibration: !compatible,
      savedVersion,
      currentVersion,
      warning: compatible ? '' : '地图版本已变更，建议重新校准此投掷书签点位',
    };
  }

  function readJsonStorage(key, fallback) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return fallback;
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function writeJsonStorage(key, val) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return false;
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (_) {
      return false;
    }
  }

  function cloneBookmark(b) {
    if (!b) return null;
    return {
      id: b.id,
      name: b.name,
      mapId: b.mapId,
      mapVersion: b.mapVersion,
      pos: cloneVec3(b.pos),
      yaw: toNum(b.yaw, 0),
      pitch: toNum(b.pitch, 0),
      stance: normalizeStance(b.stance),
      throwType: normalizeThrowType(b.throwType),
      nadeType: normalizeNadeType(b.nadeType),
      createdAt: toNum(b.createdAt, 0),
      updatedAt: toNum(b.updatedAt, 0),
    };
  }

  let _idSeq = 0;
  function makeBookmarkId() {
    _idSeq++;
    return `bk_${Date.now().toString(36)}_${_idSeq.toString(36)}`;
  }

  function makeThrowId() {
    _idSeq++;
    return `nt_${Date.now().toString(36)}_${_idSeq.toString(36)}`;
  }

  function loadBookmarksFromStorage() {
    const raw = readJsonStorage(STORAGE_KEY, []);
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (!item || typeof item !== 'object' || !item.id) continue;
      out.push(cloneBookmark(item));
    }
    return out;
  }

  function loadHistoryFromStorage() {
    const raw = readJsonStorage(HISTORY_STORAGE_KEY, {});
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  const state = {
    bookmarks: loadBookmarksFromStorage(),
    landingHistory: loadHistoryFromStorage(),
    selectedBookmarkId: null,
    practiceAllowed: false,
    generation: 0,
    activeThrow: null,
    lastCompletedThrow: null,
    lastThrow: null,
    holdRemaining: 0,
    replay: null,
  };

  function persistBookmarks() {
    writeJsonStorage(STORAGE_KEY, state.bookmarks);
  }

  function persistHistory() {
    writeJsonStorage(HISTORY_STORAGE_KEY, state.landingHistory);
  }

  function syncEffects(method, ...args) {
    if (typeof Effects !== 'undefined' && Effects && typeof Effects[method] === 'function') {
      Effects[method](...args);
    }
  }

  function historyKeyFor(bookmarkId, mapId, nadeType) {
    if (bookmarkId) return `bk:${bookmarkId}`;
    return `free:${String(mapId || 'dust')}:${normalizeNadeType(nadeType)}`;
  }

  function cloneThrowData(t) {
    if (!t) return null;
    return {
      throwId: t.throwId,
      generation: t.generation,
      nadeType: t.nadeType,
      weaponId: t.weaponId,
      mapId: t.mapId,
      bookmarkId: t.bookmarkId,
      historyKey: t.historyKey,
      throwType: t.throwType,
      stance: t.stance,
      startPos: cloneVec3(t.startPos),
      startVel: cloneVec3(t.startVel),
      points: t.points.map((p) => ({ x: p.x, y: p.y, z: p.z, t: p.t })),
      bounces: t.bounces.map((b) => ({
        index: b.index,
        pos: cloneVec3(b.pos),
        normal: cloneVec3(b.normal),
        t: b.t,
      })),
      curPos: cloneVec3(t.curPos),
      curVel: cloneVec3(t.curVel),
      landed: !!t.landed,
      landPos: t.landPos ? cloneVec3(t.landPos) : null,
      landT: toNum(t.landT, 0),
      landReason: t.landReason || '',
      elapsed: toNum(t.elapsed, 0),
    };
  }

  function computeFollowCamera(targetPos, vel, landed) {
    const tp = cloneVec3(targetPos);
    if (landed) {
      return {
        camPos: { x: round3(tp.x - 2.6), y: round3(tp.y + 3.4), z: round3(tp.z + 2.6) },
        lookAt: { x: tp.x, y: round3(tp.y + 0.35), z: tp.z },
      };
    }
    const vx = vel ? toNum(vel.x, 0) : 0;
    const vz = vel ? toNum(vel.z, -1) : -1;
    const hLen = Math.hypot(vx, vz);
    const dx = hLen > 0.15 ? vx / hLen : 0;
    const dz = hLen > 0.15 ? vz / hLen : -1;
    return {
      camPos: {
        x: round3(tp.x - dx * 2.6),
        y: round3(tp.y + 1.45),
        z: round3(tp.z - dz * 2.6),
      },
      lookAt: {
        x: round3(tp.x + dx * 0.8),
        y: round3(tp.y + 0.1),
        z: round3(tp.z + dz * 0.8),
      },
    };
  }

  function sampleReplayAt(throwData, tSec) {
    const pts = throwData.points || [];
    if (!pts.length) {
      const p = throwData.landPos || throwData.startPos || { x: 0, y: 0, z: 0 };
      return { pos: cloneVec3(p), vel: { x: 0, y: 0, z: 0 } };
    }
    if (pts.length === 1 || tSec <= pts[0].t) {
      return { pos: cloneVec3(pts[0]), vel: cloneVec3(throwData.startVel) };
    }
    const last = pts[pts.length - 1];
    if (tSec >= last.t) {
      return { pos: cloneVec3(throwData.landPos || last), vel: { x: 0, y: 0, z: 0 } };
    }
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (tSec <= b.t) {
        const span = Math.max(1e-5, b.t - a.t);
        const f = Math.max(0, Math.min(1, (tSec - a.t) / span));
        return {
          pos: {
            x: round3(a.x + (b.x - a.x) * f),
            y: round3(a.y + (b.y - a.y) * f),
            z: round3(a.z + (b.z - a.z) * f),
          },
          vel: {
            x: round3((b.x - a.x) / span),
            y: round3((b.y - a.y) / span),
            z: round3((b.z - a.z) / span),
          },
        };
      }
    }
    return { pos: cloneVec3(last), vel: { x: 0, y: 0, z: 0 } };
  }

  function computeLandingStats(entries, key) {
    const list = Array.isArray(entries) ? entries : [];
    const count = list.length;
    if (count === 0) {
      return {
        key: key || '',
        count: 0,
        lastLanding: null,
        baseline: null,
        centroid: null,
        lastDeltaHorizM: 0,
        lastDelta3DM: 0,
        vsBaselineHorizM: 0,
        vsBaseline3DM: 0,
        avgDriftHorizM: 0,
        avgDrift3DM: 0,
        minDeltaHorizM: 0,
        maxDeltaHorizM: 0,
        minDelta3DM: 0,
        maxDelta3DM: 0,
        maxRadiusHorizM: 0,
        history: [],
      };
    }
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < count; i++) {
      sx += list[i].x;
      sy += list[i].y;
      sz += list[i].z;
    }
    const centroid = { x: round3(sx / count), y: round3(sy / count), z: round3(sz / count) };
    const baseline = list[0];
    const lastLanding = list[count - 1];
    const prevLanding = count >= 2 ? list[count - 2] : null;

    let sumDriftH = 0, sumDrift3 = 0, maxRadH = 0;
    for (let i = 0; i < count; i++) {
      const dh = distHoriz(list[i], centroid);
      const d3 = dist3D(list[i], centroid);
      sumDriftH += dh;
      sumDrift3 += d3;
      if (dh > maxRadH) maxRadH = dh;
    }

    let minDeltaH = Infinity, maxDeltaH = 0;
    let minDelta3 = Infinity, maxDelta3 = 0;
    if (count >= 2) {
      for (let i = 1; i < count; i++) {
        const dh = distHoriz(list[i], list[i - 1]);
        const d3 = dist3D(list[i], list[i - 1]);
        if (dh < minDeltaH) minDeltaH = dh;
        if (dh > maxDeltaH) maxDeltaH = dh;
        if (d3 < minDelta3) minDelta3 = d3;
        if (d3 > maxDelta3) maxDelta3 = d3;
      }
    } else {
      minDeltaH = 0;
      minDelta3 = 0;
    }

    const lastDeltaHorizM = prevLanding ? distHoriz(lastLanding, prevLanding) : 0;
    const lastDelta3DM = prevLanding ? dist3D(lastLanding, prevLanding) : 0;
    const vsBaselineHorizM = distHoriz(lastLanding, baseline);
    const vsBaseline3DM = dist3D(lastLanding, baseline);

    return {
      key: key || '',
      count,
      lastLanding: cloneVec3(lastLanding),
      baseline: cloneVec3(baseline),
      centroid,
      lastDeltaHorizM: round3(lastDeltaHorizM),
      lastDelta3DM: round3(lastDelta3DM),
      vsBaselineHorizM: round3(vsBaselineHorizM),
      vsBaseline3DM: round3(vsBaseline3DM),
      avgDriftHorizM: round3(sumDriftH / count),
      avgDrift3DM: round3(sumDrift3 / count),
      minDeltaHorizM: round3(minDeltaH),
      maxDeltaHorizM: round3(maxDeltaH),
      minDelta3DM: round3(minDelta3),
      maxDelta3DM: round3(maxDelta3),
      maxRadiusHorizM: round3(maxRadH),
      history: list.slice(-10).map((it) => ({
        x: it.x, y: it.y, z: it.z, t: it.t, at: it.at,
      })),
    };
  }

  function clearSession() {
    state.practiceAllowed = false;
    state.activeThrow = null;
    state.replay = null;
    state.holdRemaining = 0;
    syncEffects('setNadePracticeTracking', false);
    syncEffects('clearNadePracticeMarkers');
  }

  function dismissFollowCam() {
    state.generation++;
    state.activeThrow = null;
    state.replay = null;
    state.holdRemaining = 0;
    syncEffects('clearNadePracticeMarkers');
  }

  // -------------------- T04 多书签 CRUD --------------------
  function saveBookmark(data) {
    const src = data && typeof data === 'object' ? data : {};
    const mapId = String(src.mapId || (src.map && src.map.id) || 'dust').trim() || 'dust';
    const mapVersion = src.mapVersion
      ? String(src.mapVersion)
      : getMapVersion(src.map || mapId);
    const now = Date.now();
    const rawName = String(src.name || '').trim();
    const defaultName = `${mapId.toUpperCase()} · ${normalizeNadeType(src.nadeType).toUpperCase()} #${state.bookmarks.length + 1}`;
    const id = src.id && String(src.id).trim() ? String(src.id).trim() : makeBookmarkId();

    const record = {
      id,
      name: rawName || defaultName,
      mapId,
      mapVersion,
      pos: cloneVec3(src.pos),
      yaw: toNum(src.yaw, 0),
      pitch: toNum(src.pitch, 0),
      stance: normalizeStance(src.stance),
      throwType: normalizeThrowType(src.throwType),
      nadeType: normalizeNadeType(src.nadeType),
      createdAt: toNum(src.createdAt, now),
      updatedAt: now,
    };

    const existingIdx = state.bookmarks.findIndex((b) => b.id === id);
    if (existingIdx >= 0) {
      record.createdAt = state.bookmarks[existingIdx].createdAt || record.createdAt;
      state.bookmarks[existingIdx] = record;
    } else {
      state.bookmarks.push(record);
    }
    persistBookmarks();
    return cloneBookmark(record);
  }

  function captureFromPlayer(gameOrPlayer, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const isGame = !!(gameOrPlayer && gameOrPlayer.player);
    const game = isGame ? gameOrPlayer : null;
    const player = isGame ? gameOrPlayer.player : gameOrPlayer;
    if (!player) return null;

    const mapObj = o.map || (game && game.map) || null;
    const mapId = o.mapId || (mapObj && mapObj.id) || 'dust';
    const mapVersion = o.mapVersion || getMapVersion(mapObj || mapId);
    const weaponId = (player.weapon && player.weapon.id) || player.nadeId || o.nadeType || 'smoke';
    const stance = o.stance || (player.onGround === false ? 'jump' : (player.ducked ? 'crouch' : 'stand'));
    let throwType = o.throwType;
    if (!throwType) {
      if (player.nadeHold === 2) throwType = 'right';
      else if (player.nadeHold === 3) throwType = 'middle';
      else if (stance === 'jump') throwType = 'jumpthrow';
      else throwType = 'left';
    }

    return saveBookmark({
      name: o.name,
      mapId,
      mapVersion,
      pos: player.pos,
      yaw: player.yaw,
      pitch: player.pitch,
      stance,
      throwType,
      nadeType: normalizeNadeType(o.nadeType || weaponId),
    });
  }

  function renameBookmark(id, newName) {
    const trimmed = String(newName || '').trim();
    if (!trimmed) return null;
    const item = state.bookmarks.find((b) => b.id === id);
    if (!item) return null;
    item.name = trimmed;
    item.updatedAt = Date.now();
    persistBookmarks();
    return cloneBookmark(item);
  }

  function deleteBookmark(id) {
    const idx = state.bookmarks.findIndex((b) => b.id === id);
    if (idx < 0) return false;
    state.bookmarks.splice(idx, 1);
    if (state.selectedBookmarkId === id) state.selectedBookmarkId = null;
    const hKey = historyKeyFor(id);
    if (Object.prototype.hasOwnProperty.call(state.landingHistory, hKey)) {
      delete state.landingHistory[hKey];
      persistHistory();
    }
    persistBookmarks();
    return true;
  }

  function getBookmark(id) {
    const item = state.bookmarks.find((b) => b.id === id);
    return item ? cloneBookmark(item) : null;
  }

  function listBookmarks(mapOrId, currentMapVersion) {
    let filterMap = '';
    let resolvedCurVer = currentMapVersion;
    if (mapOrId && typeof mapOrId === 'object') {
      filterMap = String(mapOrId.id || mapOrId.mapId || '').trim();
      if (!resolvedCurVer) resolvedCurVer = getMapVersion(mapOrId);
    } else if (mapOrId) {
      filterMap = String(mapOrId).trim();
    }
    const out = [];
    for (let i = 0; i < state.bookmarks.length; i++) {
      const b = state.bookmarks[i];
      if (filterMap && b.mapId !== filterMap) continue;
      const copy = cloneBookmark(b);
      const currVer = (resolvedCurVer && (!filterMap || b.mapId === filterMap))
        ? resolvedCurVer
        : getMapVersion(b.mapId);
      const compat = checkBookmarkCompatibility(copy, currVer);
      copy.compatibility = compat;
      copy.needsRecalibration = compat.needsRecalibration;
      out.push(copy);
    }
    return out;
  }

  function selectBookmark(id) {
    if (!id) {
      state.selectedBookmarkId = null;
      return null;
    }
    const item = state.bookmarks.find((b) => b.id === id);
    if (!item) return null;
    state.selectedBookmarkId = item.id;
    return cloneBookmark(item);
  }

  function applyBookmark(id, player, game) {
    if (game !== undefined && !isPracticeAllowed(game)) {
      clearSession();
      return { ok: false, reason: 'practice_only' };
    }
    const b = state.bookmarks.find((x) => x.id === id);
    if (!b) return { ok: false, reason: 'not_found' };
    if (!player) return { ok: false, reason: 'no_player' };

    // 1) 一键传送位置并清零速度
    if (player.pos && typeof player.pos.set === 'function') {
      player.pos.set(b.pos.x, b.pos.y, b.pos.z);
    } else {
      player.pos = cloneVec3(b.pos);
    }
    if (player.vel && typeof player.vel.set === 'function') {
      player.vel.set(0, 0, 0);
    } else if (player.vel) {
      player.vel.x = 0; player.vel.y = 0; player.vel.z = 0;
    }

    // 2) 精确设置视角
    player.yaw = b.yaw;
    player.pitch = b.pitch;

    // 3) 恢复姿态（站 / 蹲 / 跳投准备）
    if (b.stance === 'crouch') {
      player.ducked = true;
      player.duckAmt = 1;
      player.onGround = true;
      player.pendingJumpThrow = false;
    } else if (b.stance === 'jump') {
      player.ducked = false;
      player.duckAmt = 0;
      player.onGround = true;
      player.pendingJumpThrow = true;
    } else {
      player.ducked = false;
      player.duckAmt = 0;
      player.onGround = true;
      player.pendingJumpThrow = false;
    }

    // 4) 补给并切换对应投掷物
    const weaponId = nadeTypeToWeaponId(b.nadeType);
    if (player.inv && player.inv.nades) {
      player.inv.nades[weaponId] = Math.max(1, Number(player.inv.nades[weaponId]) || 0);
    }
    player.nadeId = weaponId;
    if (typeof player.switchTo === 'function') {
      if (!player.switchTo(`nade:${weaponId}`, true)) {
        player.switchTo('nade', true);
      }
    } else if (player.weapon) {
      player.weapon = Object.assign({}, player.weapon, { id: weaponId });
    }

    state.selectedBookmarkId = b.id;
    const curVer = (game && game.map) ? getMapVersion(game.map) : getMapVersion(b.mapId);
    const compatibility = checkBookmarkCompatibility(b, curVer);

    return {
      ok: true,
      bookmark: cloneBookmark(b),
      weaponId,
      compatibility,
      needsRecalibration: compatibility.needsRecalibration,
      warning: compatibility.warning,
    };
  }

  // -------------------- T05 实时追踪 / 连续投掷替换 / N 键复投 --------------------
  function beginThrow(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const gateTarget = o.game !== undefined ? o.game : (o.modeId !== undefined ? o.modeId : null);
    if (!isPracticeAllowed(gateTarget)) {
      clearSession();
      return null;
    }

    // 连续投掷彻底清理并替换上一次的跟随小窗、回放状态与 3D 标记，绝不残留
    state.practiceAllowed = true;
    state.generation++;
    state.replay = null;
    state.holdRemaining = 0;

    const rawNade = o.nadeType || o.id || 'smoke';
    const nadeType = normalizeNadeType(rawNade);
    const weaponId = nadeTypeToWeaponId(nadeType);
    const mapId = String(o.mapId || (o.game && o.game.map && o.game.map.id) || 'dust');
    const bookmarkId = o.bookmarkId !== undefined ? o.bookmarkId : state.selectedBookmarkId;
    const startPos = cloneVec3(o.startPos || o.pos);
    const startVel = cloneVec3(o.startVel || o.vel);
    const throwId = o.throwId || makeThrowId();
    const hKey = historyKeyFor(bookmarkId, mapId, nadeType);

    const track = {
      throwId,
      generation: state.generation,
      nadeType,
      weaponId,
      mapId,
      bookmarkId: bookmarkId || null,
      historyKey: hKey,
      throwType: normalizeThrowType(o.throwType),
      stance: normalizeStance(o.stance),
      startPos,
      startVel,
      points: [{ x: startPos.x, y: startPos.y, z: startPos.z, t: 0 }],
      bounces: [],
      curPos: cloneVec3(startPos),
      curVel: cloneVec3(startVel),
      landed: false,
      landPos: null,
      landT: 0,
      landReason: '',
      elapsed: 0,
    };
    state.activeThrow = track;

    // 同步保存最近一次投掷参数，保障 N 键原位复投始终可用
    state.lastThrow = {
      nadeType,
      weaponId,
      pos: cloneVec3(startPos),
      vel: cloneVec3(startVel),
      strength: toNum(o.strength, 1),
      throwType: track.throwType,
      stance: track.stance,
      yaw: toNum(o.yaw, o.player ? toNum(o.player.yaw, 0) : 0),
      pitch: toNum(o.pitch, o.player ? toNum(o.player.pitch, 0) : 0),
      mapId,
      bookmarkId: track.bookmarkId,
    };

    if (o.grenade && typeof o.grenade === 'object') {
      o.grenade._practiceThrowId = throwId;
    }

    syncEffects('setNadePracticeTracking', true);
    syncEffects('beginNadePracticeTrack', {
      throwId,
      nadeType,
      startPos,
      startVel,
    });

    return throwId;
  }

  function recordStep(throwId, pos, vel, t) {
    if (!state.practiceAllowed) return false;
    const cur = state.activeThrow;
    if (!cur || cur.throwId !== throwId || cur.landed) return false;
    const p = cloneVec3(pos);
    const v = vel ? cloneVec3(vel) : cur.curVel;
    const ts = Math.max(cur.elapsed, toNum(t, cur.elapsed));
    cur.curPos = p;
    cur.curVel = v;
    cur.elapsed = ts;

    const lastPt = cur.points[cur.points.length - 1];
    const moved = !lastPt || dist3D(p, lastPt) >= 0.08 || (ts - lastPt.t) >= 0.03;
    if (moved && cur.points.length < MAX_TRACK_POINTS) {
      cur.points.push({ x: p.x, y: p.y, z: p.z, t: round3(ts) });
    }
    syncEffects('recordNadePracticePoint', p, v, ts);
    return true;
  }

  function recordBounce(throwId, pos, normal, t) {
    if (!state.practiceAllowed) return null;
    const cur = state.activeThrow;
    if (!cur || cur.throwId !== throwId || cur.landed) return null;
    const p = cloneVec3(pos);
    const n = cloneVec3(normal || { x: 0, y: 1, z: 0 });
    const ts = Math.max(cur.elapsed, toNum(t, cur.elapsed));
    const entry = {
      index: cur.bounces.length + 1,
      pos: p,
      normal: n,
      t: round3(ts),
    };
    cur.bounces.push(entry);
    if (cur.points.length < MAX_TRACK_POINTS) {
      cur.points.push({ x: p.x, y: p.y, z: p.z, t: round3(ts) });
    }
    syncEffects('recordNadePracticeBounce', p, n, ts);
    return {
      index: entry.index,
      pos: cloneVec3(entry.pos),
      normal: cloneVec3(entry.normal),
      t: entry.t,
    };
  }

  function recordLanding(throwId, pos, t, reason) {
    if (!state.practiceAllowed) return null;
    const cur = state.activeThrow;
    if (!cur || cur.throwId !== throwId || cur.landed) return null;
    const p = cloneVec3(pos);
    const ts = Math.max(cur.elapsed, toNum(t, cur.elapsed));
    cur.landed = true;
    cur.landPos = p;
    cur.curPos = p;
    cur.curVel = { x: 0, y: 0, z: 0 };
    cur.landT = round3(ts);
    cur.elapsed = cur.landT;
    cur.landReason = String(reason || 'detonate');
    if (cur.points.length < MAX_TRACK_POINTS) {
      cur.points.push({ x: p.x, y: p.y, z: p.z, t: cur.landT });
    }

    state.lastCompletedThrow = cloneThrowData(cur);
    state.holdRemaining = POST_LAND_HOLD_SEC;

    const hKey = cur.historyKey;
    if (!Array.isArray(state.landingHistory[hKey])) state.landingHistory[hKey] = [];
    state.landingHistory[hKey].push({
      x: p.x,
      y: p.y,
      z: p.z,
      t: cur.landT,
      bounces: cur.bounces.length,
      at: Date.now(),
    });
    if (state.landingHistory[hKey].length > MAX_HISTORY_PER_KEY) {
      state.landingHistory[hKey].splice(0, state.landingHistory[hKey].length - MAX_HISTORY_PER_KEY);
    }
    persistHistory();
    syncEffects('recordNadePracticeLanding', p, cur.landT);

    return computeLandingStats(state.landingHistory[hKey], hKey);
  }

  function rethrowLast(game) {
    if (!isPracticeAllowed(game)) {
      clearSession();
      return { ok: false, reason: 'practice_only' };
    }
    let src = state.lastThrow;
    if (!src && game && game.mode && game.mode.lastNade) {
      const ln = game.mode.lastNade;
      src = {
        nadeType: normalizeNadeType(ln.id),
        weaponId: nadeTypeToWeaponId(ln.id),
        pos: cloneVec3(ln.pos),
        vel: cloneVec3(ln.vel),
        strength: toNum(ln.strength, 1),
        throwType: 'left',
        stance: 'stand',
        mapId: (game.map && game.map.id) || 'dust',
        bookmarkId: state.selectedBookmarkId,
      };
    }
    if (!src) {
      return { ok: false, reason: 'no_last_throw' };
    }
    const genBefore = state.generation;
    const posArg = (typeof THREE !== 'undefined' && THREE.Vector3)
      ? new THREE.Vector3(src.pos.x, src.pos.y, src.pos.z)
      : cloneVec3(src.pos);
    const velArg = (typeof THREE !== 'undefined' && THREE.Vector3)
      ? new THREE.Vector3(src.vel.x, src.vel.y, src.vel.z)
      : cloneVec3(src.vel);

    if (game && typeof game.spawnGrenade === 'function') {
      game.spawnGrenade(src.weaponId, posArg, velArg, game.player);
    }
    // 若 game.spawnGrenade 未主动回调 onThrow，则在此补齐新追踪会话，确保旧小窗被干净替换
    if (state.generation === genBefore) {
      beginThrow({
        nadeType: src.nadeType,
        mapId: src.mapId || (game && game.map && game.map.id) || 'dust',
        bookmarkId: src.bookmarkId,
        startPos: src.pos,
        startVel: src.vel,
        throwType: src.throwType,
        stance: src.stance,
        strength: src.strength,
        game,
        player: game && game.player,
      });
    }
    return {
      ok: true,
      generation: state.generation,
      throwData: Object.assign({}, src),
    };
  }

  function replayLastLanding(modeOrGame) {
    if (modeOrGame !== undefined) {
      if (!isPracticeAllowed(modeOrGame)) {
        clearSession();
        return { ok: false, reason: 'practice_only' };
      }
      state.practiceAllowed = true;
    } else if (!state.practiceAllowed) {
      return { ok: false, reason: 'practice_only' };
    }
    if (!state.lastCompletedThrow) {
      return { ok: false, reason: 'no_landing_to_replay' };
    }

    // 干净替换现有小窗/追踪，避免双窗口残留
    state.generation++;
    state.activeThrow = null;
    state.holdRemaining = 0;

    const snap = cloneThrowData(state.lastCompletedThrow);
    const dur = Math.max(0.25, toNum(snap.landT, 1.0));
    state.replay = {
      active: true,
      generation: state.generation,
      throwData: snap,
      t: 0,
      duration: dur,
      holdAfter: REPLAY_END_HOLD_SEC,
      speed: 1.0,
      finished: false,
    };

    // 将历史轨迹、反弹点、落点重新绘制到 3D 场景供小窗回放观察
    syncEffects('setNadePracticeTracking', true);
    syncEffects('beginNadePracticeTrack', {
      throwId: snap.throwId,
      nadeType: snap.nadeType,
      startPos: snap.startPos,
      startVel: snap.startVel,
    });
    for (let i = 1; i < snap.points.length; i++) {
      syncEffects('recordNadePracticePoint', snap.points[i], null, snap.points[i].t);
    }
    for (let i = 0; i < snap.bounces.length; i++) {
      const b = snap.bounces[i];
      syncEffects('recordNadePracticeBounce', b.pos, b.normal, b.t);
    }
    if (snap.landPos) {
      syncEffects('recordNadePracticeLanding', snap.landPos, snap.landT);
    }

    return {
      ok: true,
      generation: state.generation,
      duration: dur,
      bouncesCount: snap.bounces.length,
      landPos: snap.landPos ? cloneVec3(snap.landPos) : null,
    };
  }

  function stepReplay(dt) {
    const step = Math.max(0, toNum(dt, 0));
    if (!state.practiceAllowed) return getFollowCamState();
    if (state.replay && state.replay.active) {
      state.replay.t += step * state.replay.speed;
      if (state.replay.t >= state.replay.duration + state.replay.holdAfter) {
        state.replay.active = false;
        state.replay.finished = true;
      }
    } else if (state.activeThrow && state.activeThrow.landed && state.holdRemaining > 0) {
      state.holdRemaining = Math.max(0, state.holdRemaining - step);
    }
    return getFollowCamState();
  }

  function update(dt, modeOrGame) {
    if (modeOrGame !== undefined) {
      if (!isPracticeAllowed(modeOrGame)) {
        if (state.practiceAllowed || state.activeThrow || state.replay) {
          clearSession();
        }
        return getFollowCamState();
      }
      state.practiceAllowed = true;
    }
    return stepReplay(dt);
  }

  function getLandingDeltaStats(bookmarkIdOrKey) {
    let key = '';
    if (bookmarkIdOrKey) {
      const raw = String(bookmarkIdOrKey);
      if (raw.startsWith('bk:') || raw.startsWith('free:')) key = raw;
      else if (Object.prototype.hasOwnProperty.call(state.landingHistory, `bk:${raw}`)) key = `bk:${raw}`;
      else if (Object.prototype.hasOwnProperty.call(state.landingHistory, raw)) key = raw;
      else key = `bk:${raw}`;
    } else if (state.activeThrow && state.activeThrow.historyKey) {
      key = state.activeThrow.historyKey;
    } else if (state.replay && state.replay.throwData && state.replay.throwData.historyKey) {
      key = state.replay.throwData.historyKey;
    } else if (state.lastCompletedThrow && state.lastCompletedThrow.historyKey) {
      key = state.lastCompletedThrow.historyKey;
    } else if (state.selectedBookmarkId) {
      key = historyKeyFor(state.selectedBookmarkId);
    }
    return computeLandingStats(state.landingHistory[key] || [], key);
  }

  function clearLandingHistory(bookmarkIdOrKey) {
    if (!bookmarkIdOrKey) {
      state.landingHistory = {};
    } else {
      const raw = String(bookmarkIdOrKey);
      delete state.landingHistory[raw];
      delete state.landingHistory[`bk:${raw}`];
    }
    persistHistory();
  }

  function getFollowCamState() {
    if (!state.practiceAllowed) {
      return {
        active: false,
        allowed: false,
        mode: 'off',
        generation: state.generation,
        throwId: null,
        nadeType: null,
        targetPos: null,
        camPos: null,
        lookAt: null,
        bouncesCount: 0,
        bounces: [],
        landed: false,
        landPos: null,
        elapsed: 0,
        totalDuration: 0,
        progress: 0,
        deltaStats: null,
      };
    }

    if (state.replay && state.replay.active) {
      const td = state.replay.throwData;
      const tClamped = Math.min(state.replay.t, state.replay.duration);
      const reachedLand = state.replay.t >= state.replay.duration;
      const sampled = sampleReplayAt(td, tClamped);
      const cam = computeFollowCamera(sampled.pos, sampled.vel, reachedLand);
      const visibleBounces = td.bounces.filter((b) => b.t <= tClamped + 1e-4);
      return {
        active: true,
        allowed: true,
        mode: 'replay',
        generation: state.replay.generation,
        throwId: td.throwId,
        nadeType: td.nadeType,
        targetPos: sampled.pos,
        camPos: cam.camPos,
        lookAt: cam.lookAt,
        bouncesCount: visibleBounces.length,
        bounces: visibleBounces.map((b) => ({ index: b.index, pos: cloneVec3(b.pos), normal: cloneVec3(b.normal), t: b.t })),
        landed: reachedLand,
        landPos: td.landPos ? cloneVec3(td.landPos) : null,
        elapsed: round3(tClamped),
        totalDuration: round3(state.replay.duration),
        progress: round3(Math.max(0, Math.min(1, tClamped / Math.max(1e-4, state.replay.duration)))),
        deltaStats: computeLandingStats(state.landingHistory[td.historyKey] || [], td.historyKey),
      };
    }

    const cur = state.activeThrow;
    if (cur && (!cur.landed || state.holdRemaining > 0)) {
      const mode = cur.landed ? 'hold' : 'live';
      const targetPos = cur.landed && cur.landPos ? cur.landPos : cur.curPos;
      const cam = computeFollowCamera(targetPos, cur.curVel, cur.landed);
      return {
        active: true,
        allowed: true,
        mode,
        generation: cur.generation,
        throwId: cur.throwId,
        nadeType: cur.nadeType,
        targetPos: cloneVec3(targetPos),
        camPos: cam.camPos,
        lookAt: cam.lookAt,
        bouncesCount: cur.bounces.length,
        bounces: cur.bounces.map((b) => ({ index: b.index, pos: cloneVec3(b.pos), normal: cloneVec3(b.normal), t: b.t })),
        landed: cur.landed,
        landPos: cur.landPos ? cloneVec3(cur.landPos) : null,
        elapsed: round3(cur.elapsed),
        totalDuration: cur.landed ? round3(cur.landT) : round3(cur.elapsed),
        progress: cur.landed ? 1 : 0,
        deltaStats: computeLandingStats(state.landingHistory[cur.historyKey] || [], cur.historyKey),
      };
    }

    return {
      active: false,
      allowed: true,
      mode: 'off',
      generation: state.generation,
      throwId: state.lastCompletedThrow ? state.lastCompletedThrow.throwId : null,
      nadeType: state.lastCompletedThrow ? state.lastCompletedThrow.nadeType : null,
      targetPos: null,
      camPos: null,
      lookAt: null,
      bouncesCount: state.lastCompletedThrow ? state.lastCompletedThrow.bounces.length : 0,
      bounces: state.lastCompletedThrow
        ? state.lastCompletedThrow.bounces.map((b) => ({ index: b.index, pos: cloneVec3(b.pos), normal: cloneVec3(b.normal), t: b.t }))
        : [],
      landed: !!(state.lastCompletedThrow && state.lastCompletedThrow.landed),
      landPos: state.lastCompletedThrow && state.lastCompletedThrow.landPos ? cloneVec3(state.lastCompletedThrow.landPos) : null,
      elapsed: 0,
      totalDuration: state.lastCompletedThrow ? round3(state.lastCompletedThrow.landT) : 0,
      progress: 0,
      deltaStats: state.lastCompletedThrow
        ? computeLandingStats(state.landingHistory[state.lastCompletedThrow.historyKey] || [], state.lastCompletedThrow.historyKey)
        : null,
    };
  }

  const api = {
    STORAGE_KEY,
    HISTORY_STORAGE_KEY,
    STANCES,
    THROW_TYPES,
    NADE_TYPES,
    normalizeNadeType,
    nadeTypeToWeaponId,
    isPracticeAllowed,
    getMapVersion,
    setMapVersionOverride,
    checkBookmarkCompatibility,

    // T04 Bookmarks CRUD + Teleport + Rethrow
    saveBookmark,
    captureFromPlayer,
    renameBookmark,
    deleteBookmark,
    getBookmark,
    listBookmarks,
    selectBookmark,
    getSelectedBookmarkId() { return state.selectedBookmarkId; },
    applyBookmark,
    rethrowLast,

    // T05 Live Tracking, Follow-Cam PiP, Replay & Spread Comparison
    beginThrow,
    onThrow: beginThrow,
    recordStep,
    recordBounce,
    recordLanding,
    replayLastLanding,
    stepReplay,
    update,
    getFollowCamState,
    getLastCompletedThrow() { return cloneThrowData(state.lastCompletedThrow); },
    getLandingDeltaStats,
    clearLandingHistory,
    dismissFollowCam,
    clearSession,

    resetForTests() {
      state.bookmarks = [];
      state.landingHistory = {};
      state.selectedBookmarkId = null;
      state.practiceAllowed = false;
      state.generation = 0;
      state.activeThrow = null;
      state.lastCompletedThrow = null;
      state.lastThrow = null;
      state.holdRemaining = 0;
      state.replay = null;
      versionOverrides.clear();
      loadedMapVersions.clear();
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          localStorage.removeItem(STORAGE_KEY);
          localStorage.removeItem(HISTORY_STORAGE_KEY);
        }
      } catch (_) { /* noop */ }
      syncEffects('setNadePracticeTracking', false);
      syncEffects('clearNadePracticeMarkers');
    },
  };

  return api;
})();

if (typeof window !== 'undefined') window.NadeTrainer = NadeTrainer;
