'use strict';
// ======================================================================
//  volumetric-util.js —— F06 空间贴合体积烟雾 + F07 地形/坡度感知燃烧弹
//    · 严格 IIFE 封装，仅暴露 window.VolumetricUtil（零全局泄漏）
//    · 烟雾 3D BFS 贴合走廊/房间，绝不穿墙；子弹扰动不破坏遮蔽；
//      HE 爆轰按统一时钟 gameTime 确定性驱散+回填，主机/客户端/Bot 100% 一致；
//      低画质/AdaptiveGfx 严禁削弱战术遮蔽体积！
//    · 燃烧弹按地表高度/坡度/墙体 BFS 蔓延，上下楼层严格隔离（|dy| > 1.35m 不灼烧），
//      烟雾仅熄灭相交区域单元格，未相交区域继续燃烧！
// ======================================================================
(function (globalScope) {
  const SMOKE_CELL_SIZE = 0.9;
  const SMOKE_MAX_CELLS = 48;
  const SMOKE_RADIUS = 3.6;
  const SMOKE_MAX_HEIGHT = 3.1;
  const SMOKE_EXPAND_SEC = 1.8;
  const SMOKE_FADE_SEC = 2.0;
  const BULLET_DISTURB_DUR = 0.35;
  const BULLET_DISTURB_RADIUS = 0.42;
  const HE_OPEN_RAMP_SEC = 0.14;
  const HE_PEAK_DUR = 1.45;
  const HE_REFILL_DUR = 1.25;

  const FIRE_CELL_SIZE = 0.95;
  const FIRE_MAX_CELLS = 36;
  const FIRE_CELL_RADIUS = 0.72;
  const FIRE_VERTICAL_ISOLATION = 1.35;
  const FIRE_VERTICAL_BELOW = 0.35;
  const FIRE_MAX_SLOPE_STEP = 0.52;
  const FIRE_MAX_TOTAL_DROP = 1.25;

  const smokes = [];
  const fires = [];
  const extinguishHistory = [];
  const MAX_EXTINGUISH_HISTORY = 64;
  let seqId = 0;
  let currentRound = 0;

  function bumpSeqFromId(idStr) {
    if (typeof idStr !== 'string' || !idStr) return;
    const m = idStr.match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n > seqId) seqId = n;
    }
  }

  function readFiniteOpt(val) {
    if (val == null || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeCellList(rawCells) {
    if (!Array.isArray(rawCells) || !rawCells.length) return [];
    const out = [];
    for (let i = 0; i < rawCells.length; i++) {
      const v = readVec(rawCells[i]);
      if (v) out.push({ x: r3(v.x), y: r3(v.y), z: r3(v.z) });
    }
    return out;
  }

  function extractRoundOpt(opts) {
    if (!opts || typeof opts !== 'object') return null;
    const raw = opts.round !== undefined ? opts.round : opts.rd;
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 ? n : -1;
  }

  function beginRound(round) {
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0 || round < currentRound) return false;
    if (round > currentRound) {
      smokes.length = 0;
      fires.length = 0;
      extinguishHistory.length = 0;
      currentRound = round;
    }
    return true;
  }

  function clamp01(v) {
    return v <= 0 ? 0 : (v >= 1 ? 1 : v);
  }

  function sstep(edge0, edge1, x) {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  function readVec(v) {
    if (!v) return null;
    if (Array.isArray(v) && v.length >= 3) {
      const x = Number(v[0]), y = Number(v[1]), z = Number(v[2]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return { x, y, z };
      return null;
    }
    const x = Number(v.x), y = Number(v.y), z = Number(v.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return { x, y, z };
    return null;
  }

  function r3(x) {
    return Math.round(x * 1000) / 1000;
  }

  function r2(x) {
    return Math.round(x * 100) / 100;
  }

  function cellKey3(ix, iy, iz) {
    return ix + ',' + iy + ',' + iz;
  }

  function cellKey2(ix, iz) {
    return ix + ',' + iz;
  }

  function hasWorldClear(world) {
    return !!(world && typeof world.clear === 'function');
  }

  function hasWorldPointSolid(world) {
    return !!(world && typeof world.pointSolid === 'function');
  }

  function hasWorldSurfaceTop(world) {
    return !!(world && typeof world.surfaceTop === 'function');
  }

  function isPassableSegment(world, ax, ay, az, bx, by, bz) {
    if (!hasWorldClear(world)) return true;
    return !!world.clear(ax, ay, az, bx, by, bz);
  }

  function isSolidAt(world, x, y, z) {
    if (!hasWorldPointSolid(world)) return false;
    return !!world.pointSolid(x, y, z, true);
  }

  function safeFloorY(world, x, z, refY, searchPad) {
    if (!hasWorldSurfaceTop(world)) return refY;
    const top = world.surfaceTop(x, z, refY + (searchPad || 0.6));
    if (!Number.isFinite(top) || top < -900) return NaN;
    return top;
  }

  // ---------------- F06: 空间贴合体积烟雾 ----------------
  const SMOKE_DIRS = [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [0, 1, 0], [0, -1, 0],
    [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1],
  ];

  function expandSmokeCells(origin, maxR, world) {
    const step = SMOKE_CELL_SIZE;
    const radius = Math.max(1.2, Number(maxR) || SMOKE_RADIUS);
    const maxHeight = Math.min(SMOKE_MAX_HEIGHT, radius * 0.92);
    const baseFloor = safeFloorY(world, origin.x, origin.z, origin.y, 0.5);
    const floorY = (Number.isFinite(baseFloor) && Math.abs(baseFloor - origin.y) <= 1.2) ? baseFloor : origin.y;

    let sx = origin.x;
    let sy = Math.max(origin.y, floorY) + 0.55;
    let sz = origin.z;
    if (isSolidAt(world, sx, sy, sz)) {
      const lifts = [0.35, 0.7, 1.05];
      for (let i = 0; i < lifts.length; i++) {
        if (!isSolidAt(world, sx, floorY + 0.55 + lifts[i], sz)) {
          sy = floorY + 0.55 + lifts[i];
          break;
        }
      }
    }

    const cells = [];
    const visited = new Set();
    const queue = [{ ix: 0, iy: 0, iz: 0, x: sx, y: sy, z: sz, dist: 0, ring: 0 }];
    visited.add(cellKey3(0, 0, 0));

    let head = 0;
    while (head < queue.length && cells.length < SMOKE_MAX_CELLS) {
      const cur = queue[head++];
      const radialFrac = clamp01(cur.dist / radius);
      const cellR = step * (1.28 - 0.16 * radialFrac); // ~1.15m core -> ~1.01m rim, zero pinhole gaps
      cells.push({
        x: r3(cur.x),
        y: r3(cur.y),
        z: r3(cur.z),
        r: r3(cellR),
        dist: r3(cur.dist),
        ring: cur.ring,
      });

      for (let d = 0; d < SMOKE_DIRS.length; d++) {
        const dx = SMOKE_DIRS[d][0];
        const dy = SMOKE_DIRS[d][1];
        const dz = SMOKE_DIRS[d][2];
        const nix = cur.ix + dx;
        const niy = cur.iy + dy;
        const niz = cur.iz + dz;
        const key = cellKey3(nix, niy, niz);
        if (visited.has(key)) continue;

        const nx = sx + nix * step;
        const ny = sy + niy * step;
        const nz = sz + niz * step;

        const hDist = Math.hypot(nx - sx, nz - sz);
        const relY = ny - floorY;
        if (relY < 0.2 || relY > maxHeight) continue;
        // 半球形包络：随高度略微收窄水平扩散半径，但允许走廊内完整填满
        const hLimit = radius * (relY > maxHeight * 0.65 ? 0.84 : 1.0);
        if (hDist > hLimit) continue;
        const dist3 = Math.hypot(nx - sx, (ny - sy) * 0.9, nz - sz);
        if (dist3 > radius * 1.06) continue;

        if (isSolidAt(world, nx, ny, nz)) continue;
        // 严格墙体射线阻断：相邻格之间以及（对角格）正交中间点不得穿墙
        if (!isPassableSegment(world, cur.x, cur.y, cur.z, nx, ny, nz)) continue;
        if (dx !== 0 && dz !== 0) {
          // 对角防拐角穿缝：至少有一条正交折线通畅
          const viaX = !isSolidAt(world, cur.x + dx * step, cur.y, cur.z) &&
            isPassableSegment(world, cur.x, cur.y, cur.z, cur.x + dx * step, cur.y, cur.z) &&
            isPassableSegment(world, cur.x + dx * step, cur.y, cur.z, nx, ny, nz);
          const viaZ = !isSolidAt(world, cur.x, cur.y, cur.z + dz * step) &&
            isPassableSegment(world, cur.x, cur.y, cur.z, cur.x, cur.y, cur.z + dz * step) &&
            isPassableSegment(world, cur.x, cur.y, cur.z + dz * step, nx, ny, nz);
          if (!viaX && !viaZ) continue;
        }

        // 不穿过下方实心地板漏入楼下
        const nFloor = safeFloorY(world, nx, nz, cur.y + 0.4, 0.3);
        if (Number.isFinite(nFloor) && ny < nFloor + 0.15) continue;

        visited.add(key);
        queue.push({
          ix: nix,
          iy: niy,
          iz: niz,
          x: nx,
          y: ny,
          z: nz,
          dist: dist3,
          ring: cur.ring + 1,
        });
      }
    }

    return cells;
  }

  function computeBounds(cells, fallbackPos, fallbackR) {
    if (!cells || !cells.length) {
      const r = fallbackR || SMOKE_RADIUS;
      return {
        minX: fallbackPos.x - r, maxX: fallbackPos.x + r,
        minY: fallbackPos.y - 0.5, maxY: fallbackPos.y + r,
        minZ: fallbackPos.z - r, maxZ: fallbackPos.z + r,
      };
    }
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      const r = c.r || 1.0;
      if (c.x - r < minX) minX = c.x - r;
      if (c.x + r > maxX) maxX = c.x + r;
      if (c.y - r < minY) minY = c.y - r;
      if (c.y + r > maxY) maxY = c.y + r;
      if (c.z - r < minZ) minZ = c.z - r;
      if (c.z + r > maxZ) maxZ = c.z + r;
    }
    return { minX, maxX, minY, maxY, minZ, maxZ };
  }

  function getSmokeExpansion(smoke, now) {
    if (!smoke) return 0;
    const t = Number.isFinite(now) ? (now - smoke.createdAt) : (smoke.elapsed || 0);
    if (t < 0 || t >= smoke.life) return 0;
    const grow = sstep(0, SMOKE_EXPAND_SEC, t);
    const fade = t > smoke.life - SMOKE_FADE_SEC ? sstep(smoke.life, smoke.life - SMOKE_FADE_SEC, t) : 1;
    return clamp01(grow * fade);
  }

  function getDisruptionFactor(d, now) {
    if (!d) return 0;
    const t = Number(now);
    if (!Number.isFinite(t)) return 0;
    const openAt = Number(d.openAt) || 0;
    const peakDur = Math.max(0.1, Number(d.peakDur) || HE_PEAK_DUR);
    const refillDur = Math.max(0.1, Number(d.refillDur) || HE_REFILL_DUR);
    const dt = t - openAt;
    if (dt <= 0) return 0;
    if (dt < HE_OPEN_RAMP_SEC) return sstep(0, HE_OPEN_RAMP_SEC, dt);
    const peakEnd = HE_OPEN_RAMP_SEC + peakDur;
    if (dt <= peakEnd) return 1;
    const refillEnd = peakEnd + refillDur;
    if (dt >= refillEnd) return 0;
    return 1 - sstep(peakEnd, refillEnd, dt);
  }

  function isPointDisrupted(smoke, x, y, z, now) {
    const list = smoke && smoke.disruptions;
    if (!list || !list.length) return false;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const f = getDisruptionFactor(d, now);
      if (f < 0.45) continue;
      const effR = (Number(d.radius) || 4.2) * (0.45 + 0.55 * f);
      const dx = x - d.x;
      const dy = (y - d.y) * 0.85;
      const dz = z - d.z;
      if (dx * dx + dy * dy + dz * dz <= effR * effR) return true;
    }
    return false;
  }

  function pointToSegmentDistSq(ax, ay, az, bx, by, bz, px, py, pz, outClosest) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const l2 = dx * dx + dy * dy + dz * dz;
    let t = 0;
    if (l2 > 1e-8) {
      t = clamp01(((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2);
    }
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    const cz = az + dz * t;
    if (outClosest) {
      outClosest.x = cx;
      outClosest.y = cy;
      outClosest.z = cz;
      outClosest.t = t;
    }
    const ex = cx - px, ey = cy - py, ez = cz - pz;
    return ex * ex + ey * ey + ez * ez;
  }

  function segmentIntersectsAABB(ax, ay, az, bx, by, bz, b) {
    let tmin = 0, tmax = 1;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const axes = [
      [ax, dx, b.minX, b.maxX],
      [ay, dy, b.minY, b.maxY],
      [az, dz, b.minZ, b.maxZ],
    ];
    for (let i = 0; i < 3; i++) {
      const o = axes[i][0], d = axes[i][1], mn = axes[i][2], mx = axes[i][3];
      if (Math.abs(d) < 1e-8) {
        if (o < mn || o > mx) return false;
      } else {
        let t1 = (mn - o) / d;
        let t2 = (mx - o) / d;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return false;
      }
    }
    return true;
  }

  function pruneExpired(now) {
    if (!Number.isFinite(now)) return;
    for (let i = smokes.length - 1; i >= 0; i--) {
      const s = smokes[i];
      if (now - s.createdAt >= s.life + 0.5) {
        smokes.splice(i, 1);
        continue;
      }
      if (s.bulletHoles && s.bulletHoles.length) {
        for (let j = s.bulletHoles.length - 1; j >= 0; j--) {
          if (now - s.bulletHoles[j].createdAt >= s.bulletHoles[j].dur) {
            s.bulletHoles.splice(j, 1);
          }
        }
      }
    }
    for (let i = fires.length - 1; i >= 0; i--) {
      const f = fires[i];
      if (!f.active || now - f.createdAt >= f.life) {
        fires.splice(i, 1);
      }
    }
  }

  function createSmokeVolume(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const evRound = extractRoundOpt(o);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) return null;
    const pos = readVec(o.pos || o.p);
    if (!pos) return null;
    const rawId = (typeof o.id === 'string' && o.id.trim())
      ? o.id.trim()
      : ((typeof o.uid === 'string' && o.uid.trim()) ? o.uid.trim() : '');
    let id;
    if (rawId) {
      id = rawId;
      bumpSeqFromId(id);
    } else {
      id = 'smk_' + (++seqId);
    }
    const existingIdx = smokes.findIndex((x) => x.id === id);
    if (existingIdx >= 0) smokes.splice(existingIdx, 1);

    const createdAt = Number.isFinite(Number(o.createdAt)) ? Number(o.createdAt) : 0;
    const life = Math.max(1, Number(o.life) || 18);
    const maxR = Math.max(1.2, Number(o.maxR) || SMOKE_RADIUS);
    const cells = Array.isArray(o.cells) && o.cells.length
      ? o.cells.map((c) => ({
        x: Number(c.x) || 0,
        y: Number(c.y) || 0,
        z: Number(c.z) || 0,
        r: Math.max(0.5, Number(c.r) || 1.05),
        dist: Number(c.dist) || 0,
        ring: Number(c.ring) || 0,
      }))
      : expandSmokeCells(pos, maxR, o.world || null);

    const disruptions = Array.isArray(o.disruptions)
      ? o.disruptions.map((d) => ({
        x: Number(d.x != null ? d.x : (d.p ? d.p[0] : pos.x)) || 0,
        y: Number(d.y != null ? d.y : (d.p ? d.p[1] : pos.y)) || 0,
        z: Number(d.z != null ? d.z : (d.p ? d.p[2] : pos.z)) || 0,
        radius: Math.max(1.0, Number(d.radius != null ? d.radius : d.r) || 4.6),
        openAt: Number(d.openAt) || 0,
        peakDur: Math.max(0.1, Number(d.peakDur) || HE_PEAK_DUR),
        refillDur: Math.max(0.1, Number(d.refillDur) || HE_REFILL_DUR),
      }))
      : [];

    const vol = {
      id,
      pos: { x: r3(pos.x), y: r3(pos.y), z: r3(pos.z) },
      createdAt,
      life,
      maxR,
      cells,
      bounds: computeBounds(cells, pos, maxR),
      disruptions,
      bulletHoles: [],
    };
    smokes.push(vol);
    return vol;
  }

  function registerBulletDisturbance(a, b, now) {
    const pa = readVec(a);
    const pb = readVec(b);
    if (!pa || !pb) return [];
    const ts = Number.isFinite(Number(now)) ? Number(now) : 0;
    const hits = [];
    const closest = { x: 0, y: 0, z: 0, t: 0 };

    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      const exp = getSmokeExpansion(s, ts);
      if (exp < 0.25) continue;
      if (!segmentIntersectsAABB(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z, s.bounds)) continue;
      let bestHit = null;
      let bestT = Infinity;
      for (let c = 0; c < s.cells.length; c++) {
        const cell = s.cells[c];
        if (cell.dist > s.maxR * Math.min(1, exp * 1.15)) continue;
        if (isPointDisrupted(s, cell.x, cell.y, cell.z, ts)) continue;
        const rad = cell.r * (0.65 + 0.35 * exp);
        const d2 = pointToSegmentDistSq(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z, cell.x, cell.y, cell.z, closest);
        if (d2 <= rad * rad && closest.t < bestT) {
          bestT = closest.t;
          bestHit = { x: r3(closest.x), y: r3(closest.y), z: r3(closest.z) };
        }
      }
      if (bestHit) {
        const hole = {
          smokeId: s.id,
          x: bestHit.x,
          y: bestHit.y,
          z: bestHit.z,
          r: BULLET_DISTURB_RADIUS,
          createdAt: ts,
          dur: BULLET_DISTURB_DUR,
        };
        s.bulletHoles.push(hole);
        if (s.bulletHoles.length > 16) s.bulletHoles.shift();
        hits.push(hole);
      }
    }
    return hits;
  }

  function applyExplosionDisruption(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const evRound = extractRoundOpt(o);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) return [];
    const pos = readVec(o.pos || o.p);
    if (!pos) return [];
    const radius = Math.max(1.2, Number(o.radius != null ? o.radius : o.r) || 4.6);
    const now = Number.isFinite(Number(o.now)) ? Number(o.now) : 0;
    let openAt = now;
    if (o.openOffsetSec != null && Number.isFinite(Number(o.openOffsetSec))) {
      openAt = now + Number(o.openOffsetSec);
    } else if (o.openAt != null && Number.isFinite(Number(o.openAt))) {
      const rawOpen = Number(o.openAt);
      if (o.hostNow != null && Number.isFinite(Number(o.hostNow))) {
        openAt = now + (rawOpen - Number(o.hostNow));
      } else if (o.now != null && Math.abs(rawOpen - now) > 2.5) {
        // 不同时钟原点下直接送达的实时驱散事件，以本地当前时钟作为开窗起点
        openAt = now;
      } else {
        openAt = rawOpen;
      }
    }
    const peakDur = Math.max(0.1, Number(o.peakDur) || HE_PEAK_DUR);
    const refillDur = Math.max(0.1, Number(o.refillDur) || HE_REFILL_DUR);
    const targetId = typeof o.smokeId === 'string' && o.smokeId
      ? o.smokeId
      : (typeof o.uid === 'string' && o.uid ? o.uid : null);
    const applied = [];

    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      if (targetId && s.id !== targetId) continue;
      if (!targetId) {
        const exp = getSmokeExpansion(s, now);
        if (exp <= 0.05) continue;
        let touches = false;
        const reach = radius + 1.1;
        const reach2 = reach * reach;
        for (let c = 0; c < s.cells.length; c++) {
          const cell = s.cells[c];
          const dx = cell.x - pos.x, dy = cell.y - pos.y, dz = cell.z - pos.z;
          if (dx * dx + dy * dy + dz * dz <= reach2) { touches = true; break; }
        }
        if (!touches) continue;
      }
      // 防止重复应用同一时刻同位置驱散包
      const dup = s.disruptions.some((d) =>
        Math.abs(d.openAt - openAt) < 0.05 &&
        Math.hypot(d.x - pos.x, d.y - pos.y, d.z - pos.z) < 0.35
      );
      if (!dup) {
        s.disruptions.push({
          x: r3(pos.x),
          y: r3(pos.y),
          z: r3(pos.z),
          radius: r2(radius),
          openAt: r3(openAt),
          peakDur: r2(peakDur),
          refillDur: r2(refillDur),
        });
        if (s.disruptions.length > 8) s.disruptions.shift();
      }
      applied.push({
        smokeId: s.id,
        p: [r3(pos.x), r3(pos.y), r3(pos.z)],
        r: r2(radius),
        openAt: r3(openAt),
        openOffsetSec: r3(openAt - now),
        peakDur: r2(peakDur),
        refillDur: r2(refillDur),
      });
    }
    return applied;
  }

  // 统一视线烟雾遮挡判定：严禁受画质或子弹微扰动削弱，仅受统一时钟 HE 驱散窗口影响
  function isLineBlockedBySmoke(a, b, now) {
    const pa = readVec(a);
    const pb = readVec(b);
    if (!pa || !pb || !smokes.length) return false;
    const ts = Number.isFinite(Number(now)) ? Number(now) : null;
    const closest = { x: 0, y: 0, z: 0, t: 0 };

    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      const exp = ts != null ? getSmokeExpansion(s, ts) : 1;
      if (exp < 0.22) continue;
      if (!segmentIntersectsAABB(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z, s.bounds)) continue;
      const distLimit = s.maxR * Math.min(1.05, exp * 1.15);
      for (let c = 0; c < s.cells.length; c++) {
        const cell = s.cells[c];
        if (cell.dist > distLimit) continue;
        if (ts != null && isPointDisrupted(s, cell.x, cell.y, cell.z, ts)) continue;
        const effR = cell.r * (0.62 + 0.38 * exp);
        const d2 = pointToSegmentDistSq(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z, cell.x, cell.y, cell.z, closest);
        if (d2 <= effR * effR) {
          if (ts != null && isPointDisrupted(s, closest.x, closest.y, closest.z, ts)) continue;
          return true;
        }
      }
    }
    return false;
  }

  function isPointInSmoke(pt, now) {
    const p = readVec(pt);
    if (!p || !smokes.length) return false;
    const ts = Number.isFinite(Number(now)) ? Number(now) : null;
    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      const exp = ts != null ? getSmokeExpansion(s, ts) : 1;
      if (exp < 0.22) continue;
      const b = s.bounds;
      if (p.x < b.minX || p.x > b.maxX || p.y < b.minY || p.y > b.maxY || p.z < b.minZ || p.z > b.maxZ) continue;
      if (ts != null && isPointDisrupted(s, p.x, p.y, p.z, ts)) continue;
      const distLimit = s.maxR * Math.min(1.05, exp * 1.15);
      for (let c = 0; c < s.cells.length; c++) {
        const cell = s.cells[c];
        if (cell.dist > distLimit) continue;
        const effR = cell.r * (0.62 + 0.38 * exp);
        const dx = p.x - cell.x, dy = p.y - cell.y, dz = p.z - cell.z;
        if (dx * dx + dy * dy + dz * dz <= effR * effR) return true;
      }
    }
    return false;
  }

  function exportSmokeSnapshots(now) {
    const ts = Number.isFinite(Number(now)) ? Number(now) : 0;
    const out = [];
    for (let i = 0; i < smokes.length; i++) {
      const s = smokes[i];
      const elapsed = ts - s.createdAt;
      if (elapsed >= s.life) continue;
      const age = Math.max(0, elapsed);
      out.push({
        id: s.id,
        p: [r3(s.pos.x), r3(s.pos.y), r3(s.pos.z)],
        createdAt: r3(s.createdAt),
        snapshotNow: r3(ts),
        age: r3(age),
        t: r2(age),
        life: r2(s.life),
        maxR: r2(s.maxR),
        disruptions: s.disruptions.map((d) => ({
          p: [r3(d.x), r3(d.y), r3(d.z)],
          r: r2(d.radius),
          openAt: r3(d.openAt),
          openOffsetSec: r3(d.openAt - ts),
          peakDur: r2(d.peakDur),
          refillDur: r2(d.refillDur),
        })),
      });
    }
    return out;
  }

  function importSmokeSnapshots(list, world, now, opts) {
    if (!Array.isArray(list)) return [];
    const evRound = extractRoundOpt(opts);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) return [];
    const ts = Number.isFinite(Number(now)) ? Number(now) : 0;
    const added = [];
    const remapDisruptions = (rawList, srcSnap, localCreatedAt) => {
      if (!Array.isArray(rawList)) return [];
      const out = [];
      const srcSnapNow = (srcSnap && srcSnap.snapshotNow != null && Number.isFinite(Number(srcSnap.snapshotNow)))
        ? Number(srcSnap.snapshotNow)
        : null;
      const srcCreatedAt = (srcSnap && srcSnap.createdAt != null && Number.isFinite(Number(srcSnap.createdAt)))
        ? Number(srcSnap.createdAt)
        : null;
      for (let j = 0; j < rawList.length; j++) {
        const d = rawList[j];
        const dp = readVec(d && (d.p || d));
        if (!dp) continue;
        let localOpenAt = ts;
        if (d.openOffsetSec != null && Number.isFinite(Number(d.openOffsetSec))) {
          localOpenAt = ts + Number(d.openOffsetSec);
        } else if (srcSnapNow != null && d.openAt != null && Number.isFinite(Number(d.openAt))) {
          localOpenAt = ts + (Number(d.openAt) - srcSnapNow);
        } else if (srcCreatedAt != null && d.openAt != null && Number.isFinite(Number(d.openAt))) {
          localOpenAt = localCreatedAt + (Number(d.openAt) - srcCreatedAt);
        } else if (d.openAt != null && Number.isFinite(Number(d.openAt))) {
          localOpenAt = Number(d.openAt);
        }
        out.push({
          x: dp.x,
          y: dp.y,
          z: dp.z,
          radius: d.r || d.radius || 4.6,
          openAt: r3(localOpenAt),
          peakDur: d.peakDur,
          refillDur: d.refillDur,
        });
      }
      return out;
    };
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const pos = readVec(s && (s.p || s.pos));
      if (!pos) continue;
      const life = Math.max(1, Number(s.life) || 18);
      let age;
      if (s.age != null && Number.isFinite(Number(s.age))) age = Math.max(0, Number(s.age));
      else if (s.t != null && Number.isFinite(Number(s.t))) age = Math.max(0, Number(s.t));
      else if (s.createdAt != null && Number.isFinite(Number(s.createdAt))) age = Math.max(0, ts - Number(s.createdAt));
      else age = 0;
      if (age >= life) continue;
      const createdAt = r3(ts - age);
      const mappedDisruptions = remapDisruptions(s.disruptions, s, createdAt);
      const incomingId = (typeof s.id === 'string' && s.id.trim())
        ? s.id.trim()
        : ((typeof s.uid === 'string' && s.uid.trim()) ? s.uid.trim() : '');
      const existing = incomingId
        ? smokes.find((x) => x.id === incomingId)
        : smokes.find((x) => Math.hypot(x.pos.x - pos.x, x.pos.y - pos.y, x.pos.z - pos.z) < 0.7);
      if (existing) {
        for (let j = 0; j < mappedDisruptions.length; j++) {
          const d = mappedDisruptions[j];
          applyExplosionDisruption({
            smokeId: existing.id,
            pos: { x: d.x, y: d.y, z: d.z },
            radius: d.radius,
            now: ts,
            openAt: d.openAt,
            peakDur: d.peakDur,
            refillDur: d.refillDur,
          });
        }
        continue;
      }
      const created = createSmokeVolume({
        id: incomingId || undefined,
        pos,
        createdAt,
        life,
        maxR: s.maxR || SMOKE_RADIUS,
        world,
        disruptions: mappedDisruptions,
      });
      if (created) added.push(created);
    }
    return added;
  }

  // ---------------- F07: 地形/坡度/墙体感知燃烧弹 + 局部灭火 ----------------
  const FIRE_DIRS = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];

  function expandFireCells(origin, maxR, world) {
    const step = FIRE_CELL_SIZE;
    const radius = Math.max(1.0, Number(maxR) || 3.3);
    const floorProbe = safeFloorY(world, origin.x, origin.z, origin.y, 0.65);
    const startY = (Number.isFinite(floorProbe) && Math.abs(floorProbe - origin.y) <= 1.25) ? floorProbe : origin.y;

    const cells = [];
    const visited = new Set();
    const queue = [{ ix: 0, iz: 0, x: origin.x, y: startY, z: origin.z, dist: 0 }];
    visited.add(cellKey2(0, 0));

    let head = 0;
    while (head < queue.length && cells.length < FIRE_MAX_CELLS) {
      const cur = queue[head++];
      cells.push({
        x: r3(cur.x),
        y: r3(cur.y),
        z: r3(cur.z),
        r: FIRE_CELL_RADIUS,
        dist: r3(cur.dist),
        active: true,
      });

      for (let d = 0; d < FIRE_DIRS.length; d++) {
        const dx = FIRE_DIRS[d][0];
        const dz = FIRE_DIRS[d][1];
        const nix = cur.ix + dx;
        const niz = cur.iz + dz;
        const key = cellKey2(nix, niz);
        if (visited.has(key)) continue;

        const nx = origin.x + nix * step;
        const nz = origin.z + niz * step;
        const dist = Math.hypot(nx - origin.x, nz - origin.z);
        if (dist > radius) continue;

        // 坡度与楼层/悬崖校验：仅在可通行高度差内蔓延
        const nyRaw = safeFloorY(world, nx, nz, cur.y, FIRE_MAX_SLOPE_STEP + 0.15);
        const ny = Number.isFinite(nyRaw) ? nyRaw : cur.y;
        if (Math.abs(ny - cur.y) > FIRE_MAX_SLOPE_STEP) continue;
        if (Math.abs(ny - startY) > FIRE_MAX_TOTAL_DROP) continue;

        // 目标位置上方必须可行走（非实心墙内）
        if (isSolidAt(world, nx, ny + 0.35, nz)) continue;

        // 墙体射线阻断：绝不隔墙蔓延
        const rayAy = cur.y + 0.35;
        const rayBy = ny + 0.35;
        if (!isPassableSegment(world, cur.x, rayAy, cur.z, nx, rayBy, nz)) continue;
        if (dx !== 0 && dz !== 0) {
          const mx1 = cur.x + dx * step, mz1 = cur.z;
          const mx2 = cur.x, mz2 = cur.z + dz * step;
          const via1 = !isSolidAt(world, mx1, cur.y + 0.35, mz1) &&
            isPassableSegment(world, cur.x, rayAy, cur.z, mx1, cur.y + 0.35, mz1) &&
            isPassableSegment(world, mx1, cur.y + 0.35, mz1, nx, rayBy, nz);
          const via2 = !isSolidAt(world, mx2, cur.y + 0.35, mz2) &&
            isPassableSegment(world, cur.x, rayAy, cur.z, mx2, cur.y + 0.35, mz2) &&
            isPassableSegment(world, mx2, cur.y + 0.35, mz2, nx, rayBy, nz);
          if (!via1 && !via2) continue;
        }

        visited.add(key);
        queue.push({ ix: nix, iz: niz, x: nx, y: ny, z: nz, dist });
      }
    }

    return { startY: r3(startY), cells };
  }

  function recordExtinguishZone(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const evRound = extractRoundOpt(o);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) return null;
    const pos = readVec(o.pos || o.p);
    const cells = normalizeCellList(o.cells);
    if (!pos && !cells.length) return null;
    const radius = Math.max(0.5, Number(o.radius != null ? o.radius : o.r) || 4.2);
    const eid = readFiniteOpt(o.eid);
    const ht = readFiniteOpt(o.ht);
    const round = evRound != null ? evRound : currentRound;
    const hasExplicitRound = evRound != null;
    const matchedExisting = Boolean(o.matchedExisting);

    // 去重同回合相同 eid 或相同点位时间戳的灭火区
    for (let i = extinguishHistory.length - 1; i >= 0; i--) {
      const z = extinguishHistory[i];
      if (z.round !== round) continue;
      const sameByEid = eid != null && z.eid != null && z.eid === eid;
      const sameByPosHt = eid == null && z.eid == null &&
        ht != null && z.ht != null && Math.abs(z.ht - ht) < 1e-4 &&
        pos && z.pos && Math.hypot(z.pos.x - pos.x, z.pos.y - pos.y, z.pos.z - pos.z) < 0.2 &&
        Math.abs(z.radius - radius) < 0.1;
      if (sameByEid || sameByPosHt) {
        if (cells.length) {
          for (let j = 0; j < cells.length; j++) z.cells.push(cells[j]);
        }
        return z;
      }
    }

    const zone = {
      pos: pos ? { x: r3(pos.x), y: r3(pos.y), z: r3(pos.z) } : null,
      radius: r2(radius),
      round,
      hasExplicitRound,
      eid,
      ht,
      cells,
      matchedExisting,
    };
    extinguishHistory.push(zone);
    if (extinguishHistory.length > MAX_EXTINGUISH_HISTORY) extinguishHistory.shift();
    return zone;
  }

  function clearExtinguishHistory() {
    extinguishHistory.length = 0;
  }

  function isExtinguishCausallyValidForFire(extMeta, fireMeta, opts) {
    const ext = extMeta && typeof extMeta === 'object' ? extMeta : {};
    const fire = fireMeta && typeof fireMeta === 'object' ? fireMeta : {};
    const o = opts && typeof opts === 'object' ? opts : {};

    const extRound = extractRoundOpt(ext);
    const fireRound = extractRoundOpt(fire);
    if (extRound === -1 || fireRound === -1) return false;
    if (extRound != null && fireRound != null && extRound !== fireRound) return false;

    const extEid = readFiniteOpt(ext.eid);
    const fireEid = readFiniteOpt(fire.eid);
    if (extEid != null && fireEid != null) {
      return extEid >= fireEid;
    }

    const extHt = readFiniteOpt(ext.ht);
    const fireHt = readFiniteOpt(fire.ht);
    if (extHt != null && fireHt != null) {
      return extHt >= fireHt - 1e-6;
    }

    // 历史回放（延迟到达的新火）严禁被无时序记录吞掉带明确 eid/ht 的更新火源
    if (o.isHistoryReplay) {
      if (extEid == null && extHt == null && (fireEid != null || fireHt != null) && !ext.allowUntimestampedFuture) {
        return false;
      }
      if (fireRound == null && extRound != null && extRound !== currentRound) return false;
      return !ext.matchedExisting;
    }

    // 实时灭火对已存在同回合活跃火源放行（兼容未携带 eid/ht 的单机/旧版灭火调用）
    if (extRound != null && fireRound == null && extRound !== currentRound) return false;
    return true;
  }

  function doesExtinguishZoneApplyToFire(zone, fireOpts) {
    if (!zone) return false;
    return isExtinguishCausallyValidForFire(zone, fireOpts, { isHistoryReplay: true });
  }

  function cellCoveredByExtinguishZone(cell, zone, world) {
    if (!cell || !zone) return false;
    if (zone.cells && zone.cells.length) {
      for (let i = 0; i < zone.cells.length; i++) {
        const zc = zone.cells[i];
        const dx = cell.x - zc.x;
        const dz = cell.z - zc.z;
        if (Math.abs(cell.y - zc.y) <= 1.2 && dx * dx + dz * dz <= 0.55 * 0.55) {
          return true;
        }
      }
    }
    if (zone.pos) {
      return cellIntersectsSmoke(cell, zone.pos, zone.radius, world);
    }
    return false;
  }

  function applyExtinguishHistoryToFire(patch, opts) {
    if (!patch || !Array.isArray(patch.cells)) {
      return { extinguished: 0, remaining: 0, active: false };
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    const world = o.world || null;
    const fireMeta = {
      round: o.round !== undefined ? o.round : (o.rd !== undefined ? o.rd : (patch.hasExplicitRound ? patch.round : undefined)),
      eid: o.eid !== undefined ? o.eid : patch.eid,
      ht: o.ht !== undefined ? o.ht : patch.ht,
    };
    let extinguished = 0;
    if (extinguishHistory.length) {
      for (let z = 0; z < extinguishHistory.length; z++) {
        const zone = extinguishHistory[z];
        if (!doesExtinguishZoneApplyToFire(zone, fireMeta)) continue;
        for (let c = 0; c < patch.cells.length; c++) {
          const cell = patch.cells[c];
          if (!cell || !cell.active) continue;
          if (cellCoveredByExtinguishZone(cell, zone, world)) {
            cell.active = false;
            extinguished++;
          }
        }
      }
    }
    let remaining = 0;
    for (let c = 0; c < patch.cells.length; c++) {
      if (patch.cells[c] && patch.cells[c].active) remaining++;
    }
    patch.active = remaining > 0;
    if (!patch.active) {
      const idx = fires.indexOf(patch);
      if (idx >= 0) fires.splice(idx, 1);
    }
    return { extinguished, remaining, active: patch.active };
  }

  function createFirePatch(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const evRound = extractRoundOpt(o);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) return null;
    const pos = readVec(o.pos || o.p);
    if (!pos) return null;
    const rawId = (typeof o.id === 'string' && o.id.trim())
      ? o.id.trim()
      : ((typeof o.uid === 'string' && o.uid.trim()) ? o.uid.trim() : '');
    let id;
    if (rawId) {
      id = rawId;
      bumpSeqFromId(id);
    } else {
      id = 'fire_' + (++seqId);
    }
    const existingIdx = fires.findIndex((x) => x.id === id);
    if (existingIdx >= 0) fires.splice(existingIdx, 1);

    const createdAt = Number.isFinite(Number(o.createdAt)) ? Number(o.createdAt) : 0;
    const life = Math.max(0.5, Number(o.life) || 7.5);
    const maxR = Math.max(1.0, Number(o.maxR != null ? o.maxR : o.r) || 3.3);
    const fireEid = readFiniteOpt(o.eid);
    const fireHt = readFiniteOpt(o.ht);

    let startY = pos.y;
    let cells;
    if (Array.isArray(o.cells) && o.cells.length) {
      cells = o.cells.map((c) => ({
        x: Number(c.x != null ? c.x : c[0]) || 0,
        y: Number(c.y != null ? c.y : c[1]) || 0,
        z: Number(c.z != null ? c.z : c[2]) || 0,
        r: Math.max(0.4, Number(c.r) || FIRE_CELL_RADIUS),
        dist: Number(c.dist) || 0,
        active: c.active !== false && c.a !== 0,
      }));
    } else {
      const res = expandFireCells(pos, maxR, o.world || null);
      startY = res.startY;
      cells = res.cells;
    }

    const patch = {
      id,
      utilId: o.utilId || id,
      ownerId: o.ownerId != null ? o.ownerId : null,
      pos: { x: r3(pos.x), y: r3(startY), z: r3(pos.z) },
      createdAt,
      life,
      maxR,
      round: evRound != null ? evRound : currentRound,
      hasExplicitRound: evRound != null,
      eid: fireEid,
      ht: fireHt,
      cells,
      active: cells.some((c) => c.active),
    };
    if (patch.active && o.ignoreExtinguishHistory !== true) {
      applyExtinguishHistoryToFire(patch, o);
    }
    if (patch.active) fires.push(patch);
    return patch;
  }

  function isActorInFire(patch, actorPos, world) {
    if (!patch || !patch.active || !Array.isArray(patch.cells)) return false;
    const ap = readVec(actorPos);
    if (!ap) return false;

    for (let i = 0; i < patch.cells.length; i++) {
      const cell = patch.cells[i];
      if (!cell.active) continue;
      // 严格垂直楼层隔离：楼上火焰绝不灼伤楼下玩家（|dy| > 1.35m 或低于火焰底面 0.35m 以上均隔离）
      const dy = ap.y - cell.y;
      if (dy < -FIRE_VERTICAL_BELOW || dy > FIRE_VERTICAL_ISOLATION) continue;
      const dx = ap.x - cell.x;
      const dz = ap.z - cell.z;
      const hitR = (cell.r || FIRE_CELL_RADIUS) + 0.38;
      if (dx * dx + dz * dz > hitR * hitR) continue;
      if (world && !isPassableSegment(world, cell.x, cell.y + 0.35, cell.z, ap.x, ap.y + 0.5, ap.z)) {
        continue;
      }
      return true;
    }
    return false;
  }

  function cellIntersectsSmoke(cell, smokeOrPos, radius, world) {
    if (smokeOrPos && Array.isArray(smokeOrPos.cells) && smokeOrPos.cells.length) {
      const scs = smokeOrPos.cells;
      for (let i = 0; i < scs.length; i++) {
        const sc = scs[i];
        if (Math.abs(sc.y - cell.y) > 2.2) continue;
        const reach = (sc.r || 1.05) + (cell.r || FIRE_CELL_RADIUS) + 0.25;
        const dx = sc.x - cell.x, dz = sc.z - cell.z;
        if (dx * dx + dz * dz <= reach * reach) return true;
      }
      return false;
    }
    const sp = readVec(smokeOrPos && (smokeOrPos.pos || smokeOrPos));
    if (!sp) return false;
    if (Math.abs(sp.y - cell.y) > 2.4) return false;
    const reach = (Number(radius) || 4.2) + (cell.r || FIRE_CELL_RADIUS) * 0.4;
    const dx = sp.x - cell.x, dz = sp.z - cell.z;
    if (dx * dx + dz * dz > reach * reach) return false;
    if (world && !isPassableSegment(world, sp.x, sp.y + 0.4, sp.z, cell.x, cell.y + 0.35, cell.z)) {
      return false;
    }
    return true;
  }

  // 局部灭火：仅熄灭与烟雾体积相交且满足因果时序的燃烧单元格，未相交或更新的火焰继续燃烧
  function extinguishFireBySmoke(smokeOrPos, radius, world, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const evRound = extractRoundOpt(o);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) {
      return { extinguishedPatches: [], partialPatches: [], extinguishedCells: [], totalExtinguishedCells: 0 };
    }
    const rad = Math.max(0.5, Number(radius) || 4.2);
    const extMeta = {
      round: evRound != null ? evRound : undefined,
      eid: o.eid,
      ht: o.ht,
    };
    const extinguishedPatches = [];
    const partialPatches = [];
    const extinguishedCells = [];

    for (let i = fires.length - 1; i >= 0; i--) {
      const patch = fires[i];
      if (!patch || !patch.active) {
        fires.splice(i, 1);
        continue;
      }
      // F07 (#07): 统一因果时序门控，旧灭火绝不熄灭更新的火源
      if (!isExtinguishCausallyValidForFire(extMeta, patch, { isHistoryReplay: false })) {
        continue;
      }
      let extHere = 0;
      let remHere = 0;
      for (let c = 0; c < patch.cells.length; c++) {
        const cell = patch.cells[c];
        if (!cell.active) continue;
        if (cellIntersectsSmoke(cell, smokeOrPos, rad, world)) {
          cell.active = false;
          extHere++;
          extinguishedCells.push({ x: cell.x, y: cell.y, z: cell.z, fireId: patch.id });
        } else {
          remHere++;
        }
      }
      if (extHere > 0) {
        if (remHere === 0) {
          patch.active = false;
          fires.splice(i, 1);
          extinguishedPatches.push(patch);
        } else {
          partialPatches.push({ patch, extinguishedCount: extHere, remainingCount: remHere });
        }
      }
    }

    if (o.recordHistory !== false && o.skipHistoryRecord !== true) {
      const recPos = readVec(smokeOrPos && (smokeOrPos.pos || smokeOrPos));
      const recCells = Array.isArray(o.cells) && o.cells.length ? o.cells : null;
      if (recPos || recCells) {
        recordExtinguishZone({
          pos: recPos,
          radius: rad,
          round: evRound != null ? evRound : undefined,
          eid: o.eid,
          ht: o.ht,
          cells: recCells,
          matchedExisting: extinguishedCells.length > 0,
        });
      }
    }

    return {
      extinguishedPatches,
      partialPatches,
      extinguishedCells,
      totalExtinguishedCells: extinguishedCells.length,
    };
  }

  function extinguishPatchByActiveSmokes(patch, now, world) {
    if (!patch || !patch.active || !smokes.length) return { extinguished: 0, remaining: patch ? patch.cells.length : 0 };
    const ts = Number.isFinite(Number(now)) ? Number(now) : null;
    let ext = 0;
    let rem = 0;
    for (let c = 0; c < patch.cells.length; c++) {
      const cell = patch.cells[c];
      if (!cell.active) continue;
      let hitSmoke = false;
      for (let s = 0; s < smokes.length; s++) {
        const sm = smokes[s];
        const exp = ts != null ? getSmokeExpansion(sm, ts) : 1;
        if (exp < 0.35) continue;
        if (cellIntersectsSmoke(cell, sm, sm.maxR, world)) {
          hitSmoke = true;
          break;
        }
      }
      if (hitSmoke) {
        cell.active = false;
        ext++;
      } else {
        rem++;
      }
    }
    if (rem === 0) {
      patch.active = false;
      const idx = fires.indexOf(patch);
      if (idx >= 0) fires.splice(idx, 1);
    }
    return { extinguished: ext, remaining: rem };
  }

  function exportFireSnapshots(now) {
    const ts = Number.isFinite(Number(now)) ? Number(now) : 0;
    const out = [];
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (!f || !f.active) continue;
      const elapsed = ts - f.createdAt;
      if (elapsed >= f.life) continue;
      const activeCells = [];
      for (let c = 0; c < f.cells.length; c++) {
        const cell = f.cells[c];
        if (cell.active) activeCells.push([r3(cell.x), r3(cell.y), r3(cell.z)]);
      }
      if (!activeCells.length) continue;
      const age = Math.max(0, elapsed);
      out.push({
        id: f.id,
        utilId: f.utilId,
        p: [r3(f.pos.x), r3(f.pos.y), r3(f.pos.z)],
        createdAt: r3(f.createdAt),
        snapshotNow: r3(ts),
        age: r3(age),
        t: r2(age),
        life: r2(f.life),
        r: r2(f.maxR),
        cells: activeCells,
      });
    }
    return out;
  }

  function findMatchingFirePatch(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const rawId = (typeof o.id === 'string' && o.id.trim())
      ? o.id.trim()
      : ((typeof o.uid === 'string' && o.uid.trim()) ? o.uid.trim() : '');
    if (rawId) {
      return fires.find((x) => x && x.active && x.id === rawId) || null;
    }
    const pos = readVec(o.pos || o.p);
    if (!pos) return null;
    const maxDist = Number.isFinite(Number(o.maxDist)) ? Number(o.maxDist) : 0.7;
    const hasCreatedAt = Number.isFinite(Number(o.createdAt));
    const targetCreatedAt = hasCreatedAt ? Number(o.createdAt) : 0;
    const hasLife = Number.isFinite(Number(o.life));
    const targetLife = hasLife ? Number(o.life) : 0;
    const excludeSet = o.excludeSet instanceof Set ? o.excludeSet : null;

    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < fires.length; i++) {
      const x = fires[i];
      if (!x || !x.active) continue;
      if (excludeSet && excludeSet.has(x)) continue;
      const d = Math.hypot(x.pos.x - pos.x, x.pos.y - pos.y, x.pos.z - pos.z);
      if (d >= maxDist) continue;
      if (hasCreatedAt && Math.abs(x.createdAt - targetCreatedAt) > 0.25) continue;
      if (hasLife && Math.abs(x.life - targetLife) > 0.15) continue;
      if (d < bestDist) {
        bestDist = d;
        best = x;
      }
    }
    return best;
  }

  function importFireSnapshotsWithPatches(list, world, now, opts) {
    if (!Array.isArray(list)) return [];
    const evRound = extractRoundOpt(opts);
    if (evRound === -1 || (evRound != null && !beginRound(evRound))) return [];
    const ts = Number.isFinite(Number(now)) ? Number(now) : 0;
    const results = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const pos = readVec(f && (f.p || f.pos));
      if (!pos) continue;
      const life = Math.max(0.5, Number(f.life) || 7.5);
      let age;
      if (f.age != null && Number.isFinite(Number(f.age))) age = Math.max(0, Number(f.age));
      else if (f.t != null && Number.isFinite(Number(f.t))) age = Math.max(0, Number(f.t));
      else if (f.createdAt != null && Number.isFinite(Number(f.createdAt))) age = Math.max(0, ts - Number(f.createdAt));
      else age = 0;
      if (age >= life) continue;
      const createdAt = r3(ts - age);
      const incomingId = (typeof f.id === 'string' && f.id.trim())
        ? f.id.trim()
        : ((typeof f.uid === 'string' && f.uid.trim()) ? f.uid.trim() : '');
      const existing = incomingId
        ? fires.find((x) => x.id === incomingId)
        : fires.find((x) => Math.hypot(x.pos.x - pos.x, x.pos.y - pos.y, x.pos.z - pos.z) < 0.7);
      if (existing) {
        results.push({ snap: f, patch: existing, created: false });
        continue;
      }
      const patch = createFirePatch({
        id: incomingId || undefined,
        utilId: f.utilId,
        pos,
        createdAt,
        life,
        maxR: f.r || f.maxR || 3.3,
        cells: Array.isArray(f.cells) ? f.cells : null,
        round: evRound != null ? evRound : undefined,
        eid: f.eid,
        ht: f.ht,
        world,
      });
      if (patch) results.push({ snap: f, patch, created: true });
    }
    return results;
  }

  function importFireSnapshots(list, world, now, opts) {
    const entries = importFireSnapshotsWithPatches(list, world, now, opts);
    const added = [];
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].created && entries[i].patch) added.push(entries[i].patch);
    }
    return added;
  }

  function removeSmoke(id) {
    const idx = smokes.findIndex((x) => x.id === id);
    if (idx >= 0) { smokes.splice(idx, 1); return true; }
    return false;
  }

  function removeFire(id) {
    const idx = fires.findIndex((x) => x.id === id);
    if (idx >= 0) { fires.splice(idx, 1); return true; }
    return false;
  }

  function clearSmokes() {
    smokes.length = 0;
  }

  function clearFires(opts) {
    fires.length = 0;
    if (opts && typeof opts === 'object' && opts.clearExtinguishHistory) {
      extinguishHistory.length = 0;
    }
  }

  function clearAll(opts) {
    smokes.length = 0;
    fires.length = 0;
    extinguishHistory.length = 0;
    if (Number.isSafeInteger(opts) && opts >= 0) {
      currentRound = opts;
    } else if (!(opts && opts.keepEpoch)) {
      currentRound = 0;
    }
  }

  const api = {
    SMOKE_CELL_SIZE,
    SMOKE_MAX_CELLS,
    SMOKE_RADIUS,
    FIRE_CELL_SIZE,
    FIRE_MAX_CELLS,
    FIRE_VERTICAL_ISOLATION,
    FIRE_MAX_SLOPE_STEP,
    BULLET_DISTURB_DUR,
    HE_PEAK_DUR,
    HE_REFILL_DUR,
    beginRound,
    getCurrentRound() { return currentRound; },
    createSmokeVolume,
    createSmokeCloud: createSmokeVolume,
    removeSmoke,
    clearSmokes,
    getSmokes() { return smokes; },
    getSmokeExpansion,
    getDisruptionFactor,
    registerBulletDisturbance,
    applyExplosionDisruption,
    isLineBlockedBySmoke,
    isPointInSmoke,
    exportSmokeSnapshots,
    importSmokeSnapshots,
    createFirePatch,
    removeFire,
    clearFires,
    getFires() { return fires; },
    isActorInFire,
    isExtinguishCausallyValidForFire,
    recordExtinguishZone,
    clearExtinguishHistory,
    getExtinguishHistory() { return extinguishHistory; },
    applyExtinguishHistoryToFire,
    extinguishFireBySmoke,
    extinguishPatchByActiveSmokes,
    findMatchingFirePatch,
    exportFireSnapshots,
    importFireSnapshots,
    importFireSnapshotsWithPatches,
    pruneExpired,
    clearAll,
  };

  if (globalScope) globalScope.VolumetricUtil = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
