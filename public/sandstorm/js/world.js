'use strict';
// ======================================================================
//  world.js —— 静态与交互碰撞世界：AABB 网格 + SurfPrism 斜面 + JumpPad +
//              Ladder 攀爬梯 + Breakable 可破坏玻璃/通风口
//  · traceHull: 玩家碰撞盒扫掠（经典 FPS 引擎风格 trace + SurfPrism）
//  · raycast:   子弹/视线射线（网格 DDA + SurfPrism + Breakable）
// ======================================================================
const MATS = {
  sand:       { pen: 1.0,  dmg: 0.62, fx: 'sand',  step: 'sand',  snd: 'imp_sand' },
  snow:       { pen: 1.2,  dmg: 0.7,  fx: 'snow',  step: 'snow',  snd: 'imp_snow' },
  ice:        { pen: 0.65, dmg: 0.55, fx: 'ice',   step: 'ice',   snd: 'imp_ice', friction: 3.4 },
  asphalt:    { pen: 0.45, dmg: 0.45, fx: 'stone', step: 'stone', snd: 'imp_stone' },
  stone:      { pen: 0.5,  dmg: 0.45, fx: 'stone', step: 'stone', snd: 'imp_stone' },
  plaster:    { pen: 0.75, dmg: 0.5,  fx: 'stone', step: 'stone', snd: 'imp_stone' },
  concrete:   { pen: 0.45, dmg: 0.45, fx: 'stone', step: 'stone', snd: 'imp_stone' },
  tile:       { pen: 0.4,  dmg: 0.45, fx: 'stone', step: 'stone', snd: 'imp_stone' },
  wood:       { pen: 4.2,  dmg: 0.82, fx: 'wood',  step: 'wood',  snd: 'imp_wood' },
  metal:      { pen: 0.65, dmg: 0.6,  fx: 'metal', step: 'metal', snd: 'imp_metal' },
  mars_sand:  { pen: 1.0,  dmg: 0.62, fx: 'mars',  step: 'sand',  snd: 'imp_sand' },
  mars_rock:  { pen: 0.48, dmg: 0.45, fx: 'mars',  step: 'stone', snd: 'imp_stone' },
  mars_panel: { pen: 0.55, dmg: 0.58, fx: 'metal', step: 'metal', snd: 'imp_metal' },
  ship_deck:  { pen: 0.48, dmg: 0.52, fx: 'metal', step: 'metal', snd: 'imp_metal' },
  glass:      { pen: 2.2,  dmg: 0.9,  fx: 'ice',   step: 'metal', snd: 'imp_ice' },
  vent:       { pen: 1.5,  dmg: 0.78, fx: 'metal', step: 'metal', snd: 'imp_metal' },
  neon:       { pen: 0.65, dmg: 0.6,  fx: 'metal', step: 'metal', snd: 'imp_metal' },
  obsidian:   { pen: 0.42, dmg: 0.45, fx: 'stone', step: 'stone', snd: 'imp_stone' },
  acid:       { pen: 0.5,  dmg: 0.5,  fx: 'stone', step: 'stone', snd: 'imp_stone', hazard: true },
};

// slab 求交的副输出
let S_axis = -1, S_sign = 0, S_exit = 0;
function slab(x0, y0, z0, x1, y1, z1, ox, oy, oz, dx, dy, dz) {
  let tE = -Infinity, tX = Infinity, ax = -1, sg = 0, a, b, s;
  if (dx === 0) { if (ox <= x0 || ox >= x1) return Infinity; }
  else { a = (x0 - ox) / dx; b = (x1 - ox) / dx; s = -1; if (a > b) { const t = a; a = b; b = t; s = 1; } if (a > tE) { tE = a; ax = 0; sg = s; } if (b < tX) tX = b; }
  if (dy === 0) { if (oy <= y0 || oy >= y1) return Infinity; }
  else { a = (y0 - oy) / dy; b = (y1 - oy) / dy; s = -1; if (a > b) { const t = a; a = b; b = t; s = 1; } if (a > tE) { tE = a; ax = 1; sg = s; } if (b < tX) tX = b; }
  if (dz === 0) { if (oz <= z0 || oz >= z1) return Infinity; }
  else { a = (z0 - oz) / dz; b = (z1 - oz) / dz; s = -1; if (a > b) { const t = a; a = b; b = t; s = 1; } if (a > tE) { tE = a; ax = 2; sg = s; } if (b < tX) tX = b; }
  if (tE >= tX || tX <= 0) return Infinity;
  S_axis = ax; S_sign = sg; S_exit = tX;
  return tE;
}

const _W5_MATH = (() => {
  function toArr3(v, fallback = [0, 0, 0]) {
    if (!v) return [fallback[0], fallback[1], fallback[2]];
    if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
    return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
  }

  function makeTri(p0, p1, p2, forceUp = false) {
    const a = toArr3(p0), b = toArr3(p1), c = toArr3(p2);
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-7) return null;
    nx /= len; ny /= len; nz /= len;
    if (forceUp && ny < 0) {
      nx = -nx; ny = -ny; nz = -nz;
      const tmp = b.slice();
      b[0] = c[0]; b[1] = c[1]; b[2] = c[2];
      c[0] = tmp[0]; c[1] = tmp[1]; c[2] = tmp[2];
    }
    const d = nx * a[0] + ny * a[1] + nz * a[2];
    return {
      v0: a, v1: b, v2: c,
      nx, ny, nz, d,
      minX: Math.min(a[0], b[0], c[0]),
      minY: Math.min(a[1], b[1], c[1]),
      minZ: Math.min(a[2], b[2], c[2]),
      maxX: Math.max(a[0], b[0], c[0]),
      maxY: Math.max(a[1], b[1], c[1]),
      maxZ: Math.max(a[2], b[2], c[2]),
      isSlope: ny > 0.04 && ny < 0.76,
      walkable: ny >= 0.76,
    };
  }

  // Ericson Real-Time Collision Detection: closest point on triangle (a,b,c) to point p
  function closestPtOnTri(px, py, pz, a, b, c, out) {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    const apx = px - a[0], apy = py - a[1], apz = pz - a[2];
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) {
      out.x = a[0]; out.y = a[1]; out.z = a[2]; out.interior = false; return out;
    }

    const bpx = px - b[0], bpy = py - b[1], bpz = pz - b[2];
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
      out.x = b[0]; out.y = b[1]; out.z = b[2]; out.interior = false; return out;
    }

    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      out.x = a[0] + abx * v; out.y = a[1] + aby * v; out.z = a[2] + abz * v;
      out.interior = false; return out;
    }

    const cpx = px - c[0], cpy = py - c[1], cpz = pz - c[2];
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) {
      out.x = c[0]; out.y = c[1]; out.z = c[2]; out.interior = false; return out;
    }

    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      out.x = a[0] + acx * w; out.y = a[1] + acy * w; out.z = a[2] + acz * w;
      out.interior = false; return out;
    }

    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      out.x = b[0] + (c[0] - b[0]) * w;
      out.y = b[1] + (c[1] - b[1]) * w;
      out.z = b[2] + (c[2] - b[2]) * w;
      out.interior = false; return out;
    }

    const denom = 1 / (va + vb + vc);
    const v = vb * denom;
    const w = vc * denom;
    out.x = a[0] + abx * v + acx * w;
    out.y = a[1] + aby * v + acy * w;
    out.z = a[2] + abz * v + acz * w;
    out.interior = true;
    return out;
  }

  // Closest distance between vertical segment (px, y0..y1, pz) and triangle tri
  const _cpTmp = { x: 0, y: 0, z: 0, interior: false };
  function closestVertSegTri(px, y0, y1, pz, tri, out) {
    let bestD2 = Infinity;
    let bestSy = y0, bestTx = 0, bestTy = 0, bestTz = 0, bestInt = false;
    const tryY = (sy) => {
      const yy = sy < y0 ? y0 : sy > y1 ? y1 : sy;
      closestPtOnTri(px, yy, pz, tri.v0, tri.v1, tri.v2, _cpTmp);
      const dx = px - _cpTmp.x, dy = yy - _cpTmp.y, dz = pz - _cpTmp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2; bestSy = yy;
        bestTx = _cpTmp.x; bestTy = _cpTmp.y; bestTz = _cpTmp.z;
        bestInt = _cpTmp.interior;
      }
    };
    tryY(y0);
    tryY(y1);
    if (Math.abs(tri.ny) > 1e-5) {
      const yPlane = (tri.d - tri.nx * px - tri.nz * pz) / tri.ny;
      if (yPlane > y0 && yPlane < y1) tryY(yPlane);
    }
    // Check projections of triangle vertices/edges onto vertical spine
    const vs = [tri.v0, tri.v1, tri.v2];
    for (let i = 0; i < 3; i++) {
      const a = vs[i], b = vs[(i + 1) % 3];
      const ex = b[0] - a[0], ez = b[2] - a[2];
      const lenXZ2 = ex * ex + ez * ez;
      if (lenXZ2 > 1e-7) {
        let u = ((px - a[0]) * ex + (pz - a[2]) * ez) / lenXZ2;
        if (u > 0 && u < 1) {
          const ey = a[1] + (b[1] - a[1]) * u;
          if (ey > y0 && ey < y1) tryY(ey);
        }
      }
      if (a[1] > y0 && a[1] < y1) tryY(a[1]);
    }
    out.d2 = bestD2;
    out.sy = bestSy;
    out.tx = bestTx; out.ty = bestTy; out.tz = bestTz;
    out.interior = bestInt;
    return out;
  }

  // Möller–Trumbore ray-triangle intersection (returns t >= 0 or Infinity)
  function rayTri(ox, oy, oz, dx, dy, dz, tri, doubleSided) {
    const v0 = tri.v0, v1 = tri.v1, v2 = tri.v2;
    const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
    const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;
    const a = e1x * hx + e1y * hy + e1z * hz;
    if (doubleSided ? Math.abs(a) < 1e-7 : a < 1e-7) return Infinity;
    const f = 1 / a;
    const sx = ox - v0[0], sy = oy - v0[1], sz = oz - v0[2];
    const u = f * (sx * hx + sy * hy + sz * hz);
    if (u < -1e-5 || u > 1 + 1e-5) return Infinity;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = f * (dx * qx + dy * qy + dz * qz);
    if (v < -1e-5 || u + v > 1 + 1e-5) return Infinity;
    const t = f * (e2x * qx + e2y * qy + e2z * qz);
    return t >= 0 ? t : Infinity;
  }

  // Closest points between two 3D line segments (p1->q1) and (p2->q2)
  function closestSegSeg(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z, out) {
    const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
    const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
    const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
    const a = d1x * d1x + d1y * d1y + d1z * d1z;
    const e = d2x * d2x + d2y * d2y + d2z * d2z;
    const f = d2x * rx + d2y * ry + d2z * rz;
    let s = 0, t = 0;
    if (a <= 1e-8 && e <= 1e-8) {
      s = 0; t = 0;
    } else if (a <= 1e-8) {
      s = 0; t = clamp(f / e, 0, 1);
    } else {
      const c = d1x * rx + d1y * ry + d1z * rz;
      if (e <= 1e-8) {
        t = 0; s = clamp(-c / a, 0, 1);
      } else {
        const b = d1x * d2x + d1y * d2y + d1z * d2z;
        const denom = a * e - b * b;
        s = denom > 1e-8 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
        t = (b * s + f) / e;
        if (t < 0) {
          t = 0;
          s = clamp(-c / a, 0, 1);
        } else if (t > 1) {
          t = 1;
          s = clamp((b - c) / a, 0, 1);
        }
      }
    }
    const ax = p1x + d1x * s, ay = p1y + d1y * s, az = p1z + d1z * s;
    const bx = p2x + d2x * t, by = p2y + d2y * t, bz = p2z + d2z * t;
    const dx = ax - bx, dy = ay - by, dz = az - bz;
    out.ax = ax; out.ay = ay; out.az = az;
    out.bx = bx; out.by = by; out.bz = bz;
    out.d2 = dx * dx + dy * dy + dz * dz;
    return out;
  }

  return { toArr3, makeTri, closestPtOnTri, closestVertSegTri, rayTri, closestSegSeg };
})();

class World {
  constructor(minXZ = -52, maxXZ = 52, cell = 4) {
    this.boxes = [];
    this.surfs = [];
    this.jumpPads = [];
    this.ladders = [];
    this.breakables = [];
    this.breakableById = new Map();
    this.onBreakableShatter = null;
    this.onBreakableStage = null;
    this.chandeliers = [];
    this.chandelierById = new Map();
    this.doors = [];
    this.doorById = new Map();
    this.doorRound = 0;
    this.onDoorToggle = null;
    this.surfaceZones = [];
    this.microProps = [];
    this.microPropById = new Map();
    this.propRound = 0;
    this._envLastVisualTick = -1;
    this.movingPlatforms = [];
    this.movingPlatformById = new Map();
    this.crumbleTiles = [];
    this.crumbleTileById = new Map();
    this.onCrumbleBreak = null;
    this.hazardLasers = [];
    this.hazardLaserById = new Map();
    this.spikeTraps = [];
    this.trollProjectiles = [];
    this.fakeBlocks = [];
    this.fakeBlockById = new Map();
    this.saveCrystals = [];
    this.crushers = [];
    this.pendulumSaws = [];
    this.conveyors = [];
    this.springTraps = [];
    this.vanishBlocks = [];
    this.gravityZones = [];
    this._trollRes = { killed: false, cause: null, reason: '', toast: '' };
    this._trollRay = {};
    this._dynTime = 0;
    this._padCooldowns = new Map();
    this.cell = cell; this.min = minXZ; this.n = Math.ceil((maxXZ - minXZ) / cell);
    this.grid = null; this.stamp = 1; this.marks = null;
    this.tr = { frac: 1, nx: 0, ny: 0, nz: 0, startSolid: false, box: null, isSurf: false };
    this.rh = { t: 0, nx: 0, ny: 0, nz: 0, box: null, breakableId: null, doorId: null, propId: null, isSurf: false };
    this.tmp = [];
    this._surfRes = { hit: false, normal: { x: 0, y: 1, z: 0 }, nx: 0, ny: 1, nz: 0, isSurf: false, walkable: false, surf: null, penetration: 0 };
    this._segOut = { d2: 0, sy: 0, tx: 0, ty: 0, tz: 0, interior: false };
    this._cpOut = { x: 0, y: 0, z: 0, interior: false };
    this._segSegOut = { ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, d2: 0 };
  }

  add(minX, minY, minZ, maxX, maxY, maxZ, mat = 'stone', extra) {
    const b = {
      minX: Math.min(minX, maxX), minY: Math.min(minY, maxY), minZ: Math.min(minZ, maxZ),
      maxX: Math.max(minX, maxX), maxY: Math.max(minY, maxY), maxZ: Math.max(minZ, maxZ),
      mat, id: this.boxes.length, ramp: false, noDecal: false, disabled: false, breakableId: null,
    };
    if (extra) Object.assign(b, extra);
    this.boxes.push(b);
    return b;
  }

  // ---------------- SurfPrism: 任意法线三角/斜坡体（支持 CS Surf 零摩擦贴坡滑翔） ----------------
  addSurfPrism(def) {
    if (!def) return null;
    const id = def.id || ('surf_' + this.surfs.length);
    const mat = def.mat || 'neon';
    const tris = [];
    const pushQuad = (a, b, c, d, forceUp) => {
      const t1 = _W5_MATH.makeTri(a, b, c, forceUp);
      const t2 = _W5_MATH.makeTri(a, c, d, forceUp);
      if (t1) tris.push(t1);
      if (t2) tris.push(t2);
    };

    if (Array.isArray(def.triangles) && def.triangles.length) {
      for (const t of def.triangles) {
        const tri = _W5_MATH.makeTri(t[0], t[1], t[2], !def.keepNormal);
        if (tri) tris.push(tri);
      }
    } else if (def.p0 && def.p1 && def.p2) {
      const forceUp = !def.keepNormal;
      if (def.p3) pushQuad(def.p0, def.p1, def.p2, def.p3, forceUp);
      else {
        const tri = _W5_MATH.makeTri(def.p0, def.p1, def.p2, forceUp);
        if (tri) tris.push(tri);
      }
    } else if (def.min && def.max) {
      const mn = _W5_MATH.toArr3(def.min);
      const mx = _W5_MATH.toArr3(def.max);
      const x0 = Math.min(mn[0], mx[0]), x1 = Math.max(mn[0], mx[0]);
      const y0 = Math.min(mn[1], mx[1]), y1 = Math.max(mn[1], mx[1]);
      const z0 = Math.min(mn[2], mx[2]), z1 = Math.max(mn[2], mx[2]);
      const axis = def.slopeAxis === 'z' ? 'z' : 'x';
      const wedge = def.wedge || 'double';
      const dir = def.slopeDir < 0 ? -1 : 1;

      if (wedge === 'double') {
        if (axis === 'x') {
          // 沿 Z 延伸的经典倒 V 双翼 Surf 斜坡（法线朝 -X/+Y 与 +X/+Y）
          const xm = (x0 + x1) * 0.5;
          pushQuad([x0, y0, z0], [x0, y0, z1], [xm, y1, z1], [xm, y1, z0], false);
          pushQuad([xm, y1, z0], [xm, y1, z1], [x1, y0, z1], [x1, y0, z0], false);
          // 封底与两端三角面，防穿模
          pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], false);
          const capN = _W5_MATH.makeTri([x0, y0, z0], [xm, y1, z0], [x1, y0, z0], false);
          const capS = _W5_MATH.makeTri([x1, y0, z1], [xm, y1, z1], [x0, y0, z1], false);
          if (capN) tris.push(capN);
          if (capS) tris.push(capS);
        } else {
          // 沿 X 延伸的双翼 Surf 斜坡（法线朝 -Z/+Y 与 +Z/+Y）
          const zm = (z0 + z1) * 0.5;
          pushQuad([x0, y0, z0], [x0, y1, zm], [x1, y1, zm], [x1, y0, z0], false);
          pushQuad([x0, y1, zm], [x0, y0, z1], [x1, y0, z1], [x1, y1, zm], false);
          pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], false);
          const capW = _W5_MATH.makeTri([x0, y0, z1], [x0, y1, zm], [x0, y0, z0], false);
          const capE = _W5_MATH.makeTri([x1, y0, z0], [x1, y1, zm], [x1, y0, z1], false);
          if (capW) tris.push(capW);
          if (capE) tris.push(capE);
        }
      } else {
        // 单面斜坡楔体
        if (axis === 'x') {
          if (dir > 0) {
            pushQuad([x0, y0, z0], [x0, y0, z1], [x1, y1, z1], [x1, y1, z0], false);
            pushQuad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], false);
            const cN = _W5_MATH.makeTri([x0, y0, z0], [x1, y1, z0], [x1, y0, z0], false);
            const cS = _W5_MATH.makeTri([x1, y0, z1], [x1, y1, z1], [x0, y0, z1], false);
            if (cN) tris.push(cN);
            if (cS) tris.push(cS);
          } else {
            pushQuad([x0, y1, z0], [x0, y1, z1], [x1, y0, z1], [x1, y0, z0], false);
            pushQuad([x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], false);
            const cN = _W5_MATH.makeTri([x0, y0, z0], [x0, y1, z0], [x1, y0, z0], false);
            const cS = _W5_MATH.makeTri([x1, y0, z1], [x0, y1, z1], [x0, y0, z1], false);
            if (cN) tris.push(cN);
            if (cS) tris.push(cS);
          }
          pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], false);
        } else {
          if (dir > 0) {
            pushQuad([x0, y0, z0], [x0, y1, z1], [x1, y1, z1], [x1, y0, z0], false);
            pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], false);
            const cW = _W5_MATH.makeTri([x0, y0, z1], [x0, y1, z1], [x0, y0, z0], false);
            const cE = _W5_MATH.makeTri([x1, y0, z0], [x1, y1, z1], [x1, y0, z1], false);
            if (cW) tris.push(cW);
            if (cE) tris.push(cE);
          } else {
            pushQuad([x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z0], false);
            pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], false);
            const cW = _W5_MATH.makeTri([x0, y0, z1], [x0, y1, z0], [x0, y0, z0], false);
            const cE = _W5_MATH.makeTri([x1, y0, z0], [x1, y1, z0], [x1, y0, z1], false);
            if (cW) tris.push(cW);
            if (cE) tris.push(cE);
          }
          pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], false);
        }
      }
    }

    if (!tris.length) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let primaryTri = tris[0];
    for (const t of tris) {
      if (t.minX < minX) minX = t.minX;
      if (t.minY < minY) minY = t.minY;
      if (t.minZ < minZ) minZ = t.minZ;
      if (t.maxX > maxX) maxX = t.maxX;
      if (t.maxY > maxY) maxY = t.maxY;
      if (t.maxZ > maxZ) maxZ = t.maxZ;
      if (t.isSlope && !primaryTri.isSlope) primaryTri = t;
    }
    const surf = {
      id,
      mat,
      tris,
      minX, minY, minZ, maxX, maxY, maxZ,
      normal: [primaryTri.nx, primaryTri.ny, primaryTri.nz],
      doubleSided: !!def.doubleSided,
      color: def.color || null,
      emissive: def.emissive || null,
      proxyBox: { minX, minY, minZ, maxX, maxY, maxZ, mat, id: -1, ramp: true, noDecal: true, isSurf: true, surfId: id },
    };
    this.surfs.push(surf);
    return surf;
  }

  // 解析胶囊/碰撞盒与所有 SurfPrism 的接触：推离穿透、零摩擦裁剪法向速度并返回法线与 isSurf 标记
  resolveSurfs(pos, radius, height, vel) {
    const res = this._surfRes;
    res.hit = false; res.isSurf = false; res.walkable = false; res.surf = null; res.penetration = 0;
    res.nx = 0; res.ny = 1; res.nz = 0;
    res.normal.x = 0; res.normal.y = 1; res.normal.z = 0;
    if (!this.surfs.length || !pos) return res;

    const r = radius > 0 ? radius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    const h = height > 0 ? height : (typeof PHYS !== 'undefined' ? PHYS.standH : 1.8288);
    const skin = 0.085;
    const segOut = this._segOut;

    let bestPriority = -1;
    let bestPen = -1;

    for (let pass = 0; pass < 2; pass++) {
      const px = pos.x, py = pos.y, pz = pos.z;
      const y0 = py + Math.min(r, h * 0.45);
      const y1 = py + Math.max(r, h - r);
      const minX = px - r - skin, maxX = px + r + skin;
      const minY = py - skin, maxY = py + h + skin;
      const minZ = pz - r - skin, maxZ = pz + r + skin;
      let pushed = false;

      for (let si = 0; si < this.surfs.length; si++) {
        const sf = this.surfs[si];
        if (sf.maxX < minX || sf.minX > maxX || sf.maxY < minY || sf.minY > maxY || sf.maxZ < minZ || sf.minZ > maxZ) continue;
        const tris = sf.tris;
        for (let ti = 0; ti < tris.length; ti++) {
          const tri = tris[ti];
          if (tri.maxX < minX || tri.minX > maxX || tri.maxY < minY || tri.minY > maxY || tri.maxZ < minZ || tri.minZ > maxZ) continue;
          _W5_MATH.closestVertSegTri(px, y0, y1, pz, tri, segOut);
          const dist = Math.sqrt(segOut.d2);
          // 非斜坡封端仅在真实穿透时推离，避免滑出坡尾时被端盖拖拽减速
          const maxRange = tri.isSlope ? (r + skin) : r;
          if (dist > maxRange) continue;

          // 检查正面朝向，避免从实心斜面背面把玩家吸进去
          const sd = (px * tri.nx + segOut.sy * tri.ny + pz * tri.nz) - tri.d;
          if (!sf.doubleSided && sd < -0.42) continue;

          let pnx, pny, pnz, pen;
          if (segOut.interior) {
            pnx = tri.nx; pny = tri.ny; pnz = tri.nz;
            if (sf.doubleSided && sd < 0) { pnx = -pnx; pny = -pny; pnz = -pnz; pen = r + sd; }
            else pen = r - sd;
          } else if (dist > 1e-5) {
            const dx = px - segOut.tx, dy = segOut.sy - segOut.ty, dz = pz - segOut.tz;
            pnx = dx / dist; pny = dy / dist; pnz = dz / dist;
            if (!sf.doubleSided && (pnx * tri.nx + pny * tri.ny + pnz * tri.nz) < -0.25) continue;
            pen = r - dist;
          } else {
            pnx = tri.nx; pny = tri.ny; pnz = tri.nz;
            pen = r;
          }

          if (pen > 0.0004) {
            pos.x += pnx * pen;
            pos.y += pny * pen;
            pos.z += pnz * pen;
            pushed = true;
          }

          // 零摩擦裁剪朝向斜面内部的速度分量，保留完整切向滑行速度
          if (vel && (tri.isSlope ? pen > -0.05 : pen > 0)) {
            const cnx = tri.isSlope ? tri.nx : (segOut.interior ? pnx : tri.nx);
            const cny = tri.isSlope ? tri.ny : (segOut.interior ? pny : tri.ny);
            const cnz = tri.isSlope ? tri.nz : (segOut.interior ? pnz : tri.nz);
            const vn = vel.x * cnx + vel.y * cny + vel.z * cnz;
            if (vn < 0) {
              vel.x -= cnx * vn;
              vel.y -= cny * vn;
              vel.z -= cnz * vn;
            }
          }

          const isSurf = tri.isSlope || (pny > 0.04 && pny < 0.76);
          const walkable = pny >= 0.76 && !isSurf;
          const prio = isSurf ? 3 : walkable ? 2 : 1;
          if (prio > bestPriority || (prio === bestPriority && pen > bestPen)) {
            bestPriority = prio;
            bestPen = Math.max(0, pen);
            res.hit = true;
            res.isSurf = isSurf;
            res.walkable = walkable;
            res.surf = sf;
            res.penetration = bestPen;
            res.nx = tri.isSlope ? tri.nx : pnx;
            res.ny = tri.isSlope ? tri.ny : pny;
            res.nz = tri.isSlope ? tri.nz : pnz;
            res.normal.x = res.nx; res.normal.y = res.ny; res.normal.z = res.nz;
          }
        }
      }
      if (!pushed) break;
    }
    return res;
  }

  // ---------------- JumpPad: 定向高能气流弹跳板 ----------------
  addJumpPad(def) {
    if (!def) return null;
    const id = def.id || ('jumppad_' + this.jumpPads.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const imp = _W5_MATH.toArr3(def.impulse, [0, 12, 0]);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const pad = {
      id,
      minX, minY, minZ, maxX, maxY, maxZ,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      center: { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5, z: (minZ + maxZ) * 0.5 },
      impulse: [imp[0], imp[1], imp[2]],
      cooldown: def.cooldown != null ? Number(def.cooldown) : 0.45,
      target: def.target ? _W5_MATH.toArr3(def.target) : null,
      color: def.color || null,
    };
    this.jumpPads.push(pad);
    return pad;
  }

  checkJumpPad(pos, radius, height, actorKey, now) {
    if (!this.jumpPads.length || !pos) return null;
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    const r = radius > 0 ? radius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    const h = height > 0 ? height : (typeof PHYS !== 'undefined' ? PHYS.standH : 1.8288);
    for (let i = 0; i < this.jumpPads.length; i++) {
      const p = this.jumpPads[i];
      if (px + r < p.minX || px - r > p.maxX) continue;
      if (pz + r < p.minZ || pz - r > p.maxZ) continue;
      if (py + h < p.minY || py > p.maxY) continue;
      if (actorKey != null && now != null) {
        const key = `${actorKey}:${p.id}`;
        const nextAllowed = this._padCooldowns.get(key) || 0;
        if (now < nextAllowed) continue;
        this._padCooldowns.set(key, now + p.cooldown);
      }
      return p;
    }
    return null;
  }

  // ---------------- Ladder: 垂直攀爬梯体积 ----------------
  addLadder(def) {
    if (!def) return null;
    const id = def.id || ('ladder_' + this.ladders.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    let nx = 0, nz = 1;
    if (Array.isArray(def.normal)) {
      if (def.normal.length === 2) { nx = Number(def.normal[0]) || 0; nz = Number(def.normal[1]) || 0; }
      else { nx = Number(def.normal[0]) || 0; nz = Number(def.normal[2]) || 0; }
    } else if (def.normal && typeof def.normal === 'object') {
      nx = Number(def.normal.x) || 0; nz = Number(def.normal.z) || 0;
    }
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl; nz /= nl;
    const lad = {
      id,
      minX, minY, minZ, maxX, maxY, maxZ,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      normal: [nx, nz],
      nx, nz,
      cx: (minX + maxX) * 0.5,
      cz: (minZ + maxZ) * 0.5,
      bottomY: minY,
      topY: maxY,
    };
    this.ladders.push(lad);
    return lad;
  }

  checkLadder(pos, radius, height) {
    if (!this.ladders.length || !pos) return null;
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    const r = radius > 0 ? radius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    const h = height > 0 ? height : (typeof PHYS !== 'undefined' ? PHYS.standH : 1.8288);
    for (let i = 0; i < this.ladders.length; i++) {
      const l = this.ladders[i];
      if (px + r < l.minX || px - r > l.maxX) continue;
      if (pz + r < l.minZ || pz - r > l.maxZ) continue;
      if (py + h < l.minY || py > l.maxY) continue;
      return l;
    }
    return null;
  }

  // ---------------- Breakable: 可击碎钢化玻璃 / 木门木板 / 通风口百叶栅栏（F02 分阶段破坏） ----------------
  addBreakable(def) {
    if (!def) return null;
    const id = def.id === undefined ? 'brk_' + this.breakables.length : def.id;
    // 与 ArenaRoomDO.BREAKABLE_ID_RE 保持一致，拒绝重复注册以免留下无主碰撞盒。
    if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,48}$/.test(id) || this.breakableById.has(id)) return null;
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const kind = def.kind === 'vent' ? 'vent' : def.kind === 'wood' ? 'wood' : 'glass';
    const visualKind = def.visualKind || null;
    const maxHp = def.hp != null ? Math.max(1, Number(def.hp)) : (kind === 'wood' ? 75 : kind === 'vent' ? 50 : 30);
    const defaultMaxStage = (visualKind === 'lamp') ? 1 : (kind === 'glass' || kind === 'wood') ? 2 : 1;
    const maxStage = def.maxStage != null ? Math.max(1, Math.min(2, Math.round(Number(def.maxStage)))) : defaultMaxStage;
    const box = this.add(minX, minY, minZ, maxX, maxY, maxZ, kind, {
      breakableId: id,
      noDecal: kind === 'glass',
    });
    if (this.grid) {
      const n = this.n;
      const x0 = this.ci(box.minX), x1 = this.ci(box.maxX), z0 = this.ci(box.minZ), z1 = this.ci(box.maxZ);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.grid[z * n + x].push(box);
      if (!this.marks || this.marks.length <= box.id) {
        this.marks = new Uint32Array(this.boxes.length + 1);
      }
    }
    const br = {
      id,
      minX, minY, minZ, maxX, maxY, maxZ,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      center: { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5, z: (minZ + maxZ) * 0.5 },
      hp: maxHp,
      maxHp,
      kind,
      visualKind,
      stage: 0,
      maxStage,
      broken: false,
      holes: [],
      _holeMeshes: [],
      chandelierId: def.chandelierId || null,
      box,
      mesh: def.mesh || null,
      crackedMesh: def.crackedMesh || null,
      brokenMesh: def.brokenMesh || null,
    };
    this.breakables.push(br);
    this.breakableById.set(id, br);
    return br;
  }

  getBreakable(id) {
    return id ? (this.breakableById.get(id) || null) : null;
  }

  damageBreakable(id, dmg, hitPoint, hitNormal) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.damageBreakable === 'function') {
      return EnvInteract.damageBreakable(this, id, dmg, hitPoint, hitNormal);
    }
    const br = this.breakableById.get(id);
    if (!br) return { broken: false, stageChanged: false, prevStage: 0, stage: 0, maxStage: 1, breakable: null };
    const maxS = br.maxStage != null ? br.maxStage : 1;
    const prevStage = br.stage || 0;
    if (br.broken || prevStage >= maxS) {
      return { broken: false, alreadyBroken: true, stageChanged: false, prevStage, stage: prevStage, maxStage: maxS, breakable: br };
    }
    const amount = Math.max(0, Number(dmg) || 0);
    br.hp = Math.max(0, br.hp - amount);
    let nextStage = prevStage;
    if (br.hp <= 0) nextStage = maxS;
    else if (maxS >= 2 && br.hp <= br.maxHp * 0.58) nextStage = Math.max(prevStage, 1);
    if (br.kind === 'wood' && nextStage < maxS && amount > 0 && br.holes.length < 12) {
      const hp = hitPoint || br.center;
      const hn = hitNormal || { x: 0, y: 0, z: 1 };
      br.holes.push({ x: hp.x || 0, y: hp.y || 0, z: hp.z || 0, nx: hn.x || 0, ny: hn.y || 0, nz: hn.z || 1, cosmeticOnly: true });
    }
    const stageChanged = nextStage !== prevStage;
    const becameBroken = nextStage >= maxS;
    br.stage = nextStage;
    br.broken = becameBroken;
    br.box.disabled = becameBroken;
    if (br.mesh) br.mesh.visible = !becameBroken;
    if (br.crackedMesh) br.crackedMesh.visible = (!becameBroken && nextStage >= 1);
    if (br.brokenMesh) br.brokenMesh.visible = becameBroken;
    if (stageChanged && typeof this.onBreakableStage === 'function') {
      try { this.onBreakableStage(br, prevStage, nextStage, hitPoint || br.center, hitNormal || { x: 0, y: 1, z: 0 }); } catch (e) { /* resilient */ }
    }
    if (becameBroken && typeof this.onBreakableShatter === 'function') {
      try {
        this.onBreakableShatter(br, hitPoint || br.center, hitNormal || { x: 0, y: 1, z: 0 });
      } catch (e) { /* keep physics resilient */ }
    }
    return { broken: becameBroken, stageChanged, prevStage, stage: nextStage, maxStage: maxS, breakable: br };
  }

  damageBreakablesInRadius(pos, radius, maxDmg = 140) {
    const shattered = [];
    if (!pos || !(radius > 0)) return shattered;
    this.impulseChandeliersInRadius(pos, radius * 1.25, Math.max(2.5, maxDmg * 0.032));
    if (!this.breakables.length) return shattered;
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    for (let i = 0; i < this.breakables.length; i++) {
      const br = this.breakables[i];
      if (br.broken) continue;
      const cx = clamp(px, br.minX, br.maxX);
      const cy = clamp(py, br.minY, br.maxY);
      const cz = clamp(pz, br.minZ, br.maxZ);
      const d = Math.hypot(cx - px, cy - py, cz - pz);
      if (d > radius) continue;
      const dmg = maxDmg * (1 - d / radius);
      if (dmg <= 0) continue;
      const len = d > 1e-4 ? d : 1;
      const res = this.damageBreakable(br.id, dmg, { x: cx, y: cy, z: cz }, { x: (cx - px) / len, y: (cy - py) / len, z: (cz - pz) / len });
      if (res.broken) shattered.push(br);
    }
    return shattered;
  }

  resetBreakables(round = 0) {
    this.breakableRound = round;
    this._padCooldowns.clear();
    for (let i = 0; i < this.breakables.length; i++) {
      const br = this.breakables[i];
      br.hp = br.maxHp;
      br.stage = 0;
      br.broken = false;
      br.box.disabled = false;
      if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.applyBreakableVisualStage === 'function') {
        EnvInteract.applyBreakableVisualStage(br, 0);
      } else {
        if (Array.isArray(br.holes)) br.holes.length = 0;
        if (br.mesh) br.mesh.visible = true;
        if (br.crackedMesh) br.crackedMesh.visible = false;
        if (br.brokenMesh) br.brokenMesh.visible = false;
      }
    }
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.resetChandeliers === 'function') {
      EnvInteract.resetChandeliers(this);
    } else if (Array.isArray(this.chandeliers)) {
      for (let i = 0; i < this.chandeliers.length; i++) {
        const ch = this.chandeliers[i];
        ch.swayX = ch.swayZ = ch.velX = ch.velZ = 0;
        if (ch.mesh && ch.mesh.rotation) { ch.mesh.rotation.z = 0; ch.mesh.rotation.x = 0; }
      }
    }
  }

  getBrokenBreakableIds() {
    const out = [];
    for (let i = 0; i < this.breakables.length; i++) {
      if (this.breakables[i].broken) out.push(this.breakables[i].id);
    }
    return out;
  }

  getBreakableStates() {
    const out = [];
    for (let i = 0; i < this.breakables.length; i++) {
      const br = this.breakables[i];
      if ((br.stage || 0) > 0) out.push({ id: br.id, stage: br.stage, st: br.stage });
    }
    return out;
  }

  exportBreakableStates() {
    return this.getBreakableStates();
  }

  // 同回合破损单调累加。WS、P2P 和晚到快照都不能修复已破损物体。
  beginBreakableRound(round) {
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0 || round < (this.breakableRound || 0)) return false;
    if (round > (this.breakableRound || 0)) this.resetBreakables(round);
    return true;
  }

  mergeBreakableStages(entries, round, emitFx = false) {
    if ((!Array.isArray(entries) && !(entries instanceof Set)) || !this.beginBreakableRound(round)) return;
    this.syncBreakableStages(entries, emitFx, true);
  }

  syncBreakableStages(entries, emitFx = false, additive = false) {
    const stageMap = new Map();
    const iter = entries instanceof Set ? Array.from(entries) : (Array.isArray(entries) ? entries : []);
    for (let i = 0; i < iter.length; i++) {
      const item = iter[i];
      if (typeof item === 'string') {
        const br = this.breakableById.get(item);
        const maxS = br && br.maxStage != null ? br.maxStage : 2;
        stageMap.set(item, Math.max(stageMap.get(item) || 0, maxS));
      } else if (item && typeof item === 'object' && typeof item.id === 'string') {
        const br = this.breakableById.get(item.id);
        const maxS = br && br.maxStage != null ? br.maxStage : 2;
        const rawSt = item.stage != null ? item.stage : item.st;
        const st = (rawSt != null && Number.isFinite(Number(rawSt)))
          ? clamp(Math.round(Number(rawSt)), 0, maxS)
          : maxS;
        stageMap.set(item.id, Math.max(stageMap.get(item.id) || 0, st));
      }
    }
    for (let i = 0; i < this.breakables.length; i++) {
      const br = this.breakables[i];
      const maxS = br.maxStage != null ? br.maxStage : 1;
      const hasEntry = stageMap.has(br.id);
      const targetStage = hasEntry ? Math.min(maxS, stageMap.get(br.id)) : 0;
      if (additive && !hasEntry) continue;
      if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.applyBreakableStage === 'function') {
        EnvInteract.applyBreakableStage(this, br.id, targetStage, { emitFx, additive });
      } else {
        const prevStage = br.stage || 0;
        const nextStage = additive ? Math.max(prevStage, targetStage) : targetStage;
        const isBroken = nextStage >= maxS;
        br.stage = nextStage;
        br.broken = isBroken;
        br.box.disabled = isBroken;
        br.hp = isBroken ? 0 : (nextStage === 0 ? br.maxHp : Math.min(br.hp, Math.max(1, Math.ceil(br.maxHp * 0.5))));
        if (br.mesh) br.mesh.visible = !isBroken;
        if (br.crackedMesh) br.crackedMesh.visible = (!isBroken && nextStage >= 1);
        if (br.brokenMesh) br.brokenMesh.visible = isBroken;
        if (nextStage === 0 && Array.isArray(br.holes)) br.holes.length = 0;
        if (emitFx && nextStage > prevStage) {
          if (typeof this.onBreakableStage === 'function') {
            try { this.onBreakableStage(br, prevStage, nextStage, br.center, { x: 0, y: 1, z: 0 }); } catch (e) { /* ignore */ }
          }
          if (isBroken && prevStage < maxS && typeof this.onBreakableShatter === 'function') {
            try { this.onBreakableShatter(br, br.center, { x: 0, y: 1, z: 0 }); } catch (e) { /* ignore */ }
          }
        }
      }
    }
  }

  mergeBrokenBreakables(ids, round, emitFx = false) {
    this.mergeBreakableStages(ids, round, emitFx);
  }

  syncBrokenBreakables(brokenIds, emitFx = false, additive = false) {
    this.syncBreakableStages(brokenIds, emitFx, additive);
  }

  // ---------------- F02 Chandeliers / F03 Doors / F04 SurfaceZones / F05 MicroProps ----------------
  addChandelier(def) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.registerChandelier === 'function') {
      return EnvInteract.registerChandelier(this, def);
    }
    if (!def) return null;
    const id = def.id || ('ch_' + this.chandeliers.length);
    if (this.chandelierById.has(id)) return null;
    const pv = _W5_MATH.toArr3(def.pivot || def.pos, [0, 3.0, 0]);
    const ch = {
      id,
      pivot: { x: pv[0], y: pv[1], z: pv[2] },
      armLen: def.armLen != null ? Math.max(0.25, Number(def.armLen)) : 0.75,
      swayX: 0, swayZ: 0, velX: 0, velZ: 0,
      maxAngle: def.maxAngle != null ? Number(def.maxAngle) : 0.58,
      stiffness: def.stiffness != null ? Number(def.stiffness) : 11.5,
      damping: def.damping != null ? Number(def.damping) : 2.1,
      mesh: def.mesh || null,
      breakableId: def.breakableId || null,
    };
    this.chandeliers.push(ch);
    this.chandelierById.set(id, ch);
    return ch;
  }

  impulseChandelier(idOrPos, impulseVec, radius) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.impulseChandelier === 'function') {
      return EnvInteract.impulseChandelier(this, idOrPos, impulseVec, radius);
    }
    return 0;
  }

  impulseChandeliersInRadius(pos, radius, power) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.onExplosionChandeliers === 'function') {
      return EnvInteract.onExplosionChandeliers(this, pos, radius, power);
    }
    return 0;
  }

  addDoor(def) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.registerDoor === 'function') {
      return EnvInteract.registerDoor(this, def);
    }
    return null;
  }

  getDoor(id) {
    return id ? (this.doorById.get(id) || null) : null;
  }

  toggleDoor(doorId, actorPos, opts) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.toggleDoor === 'function') {
      return EnvInteract.toggleDoor(this, doorId, actorPos, opts);
    }
    return { ok: false, changed: false, doorId, door: null };
  }

  findInteractableDoor(eyePos, dir, maxDist = 2.8) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.findInteractableDoor === 'function') {
      return EnvInteract.findInteractableDoor(this, eyePos, dir, maxDist);
    }
    return null;
  }

  findNearbyDoor(eyePos, dir, maxDist = 2.8) {
    return this.findInteractableDoor(eyePos, dir, maxDist);
  }

  exportDoorStates() {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.exportDoorStates === 'function') {
      return EnvInteract.exportDoorStates(this);
    }
    return [];
  }

  getDoorStates() {
    return this.exportDoorStates();
  }

  applyDoorStates(list, opts) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.applyDoorStates === 'function') {
      return EnvInteract.applyDoorStates(this, list, opts);
    }
    return 0;
  }

  syncDoorStates(list, opts) {
    return this.applyDoorStates(list, opts);
  }

  beginDoorRound(round) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.beginDoorRound === 'function') {
      return EnvInteract.beginDoorRound(this, round);
    }
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0 || round < (this.doorRound || 0)) return false;
    if (round > (this.doorRound || 0)) this.resetDoors(round);
    return true;
  }

  resetDoors(round) {
    if (typeof EnvInteract !== 'undefined' && typeof EnvInteract.resetDoors === 'function') {
      EnvInteract.resetDoors(this, round);
    } else if (round != null && Number.isSafeInteger(round) && round >= 0) {
      this.doorRound = round;
    }
  }

  addSurfaceZone(def) {
    if (!def) return null;
    const mn = _W5_MATH.toArr3(def.min, [0, -0.5, 0]);
    const mx = _W5_MATH.toArr3(def.max, [1, 0.2, 1]);
    const zone = {
      id: def.id || ('sz_' + this.surfaceZones.length),
      surface: def.surface || 'water',
      minX: Math.min(mn[0], mx[0]), maxX: Math.max(mn[0], mx[0]),
      minY: Math.min(mn[1], mx[1]), maxY: Math.max(mn[1], mx[1]),
      minZ: Math.min(mn[2], mx[2]), maxZ: Math.max(mn[2], mx[2]),
      waterLevel: def.waterLevel != null ? Number(def.waterLevel) : Math.max(mn[1], mx[1]),
    };
    this.surfaceZones.push(zone);
    return zone;
  }

  getSurfaceType(x, y, z) {
    let px = x, py = y, pz = z;
    if (x != null && typeof x === 'object') {
      if (Array.isArray(x)) { px = Number(x[0]) || 0; py = Number(x[1]) || 0; pz = Number(x[2]) || 0; }
      else { px = Number(x.x) || 0; py = Number(x.y) || 0; pz = Number(x.z) || 0; }
    } else {
      px = Number(px) || 0; py = Number(py) || 0; pz = Number(pz) || 0;
    }
    // 1. 显式地表区（浅水/沙滩等）优先判定，确保水面与硬地严格隔离绝不混用
    for (let i = 0; i < this.surfaceZones.length; i++) {
      const sz = this.surfaceZones[i];
      if (px >= sz.minX && px <= sz.maxX && pz >= sz.minZ && pz <= sz.maxZ && py >= sz.minY - 0.35 && py <= sz.maxY + 0.55) {
        return sz.surface;
      }
    }
    // 2. 从脚下最近承托碰撞盒材质映射标准地表类型
    if (this.grid) {
      const list = this.grid[this.ci(pz) * this.n + this.ci(px)];
      let bestTop = -Infinity;
      let bestMat = null;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (b.disabled || b.doorId || b.isCoverProp) continue;
        if (px < b.minX || px > b.maxX || pz < b.minZ || pz > b.maxZ) continue;
        if (b.maxY <= py + 0.35 && b.maxY > bestTop && (py - b.maxY) <= 1.35) {
          bestTop = b.maxY;
          bestMat = b.mat;
        }
      }
      if (bestMat) {
        if (bestMat === 'water') return 'water';
        if (bestMat === 'sand' || bestMat === 'mars_sand' || bestMat === 'sack') return 'sand';
        if (bestMat === 'snow') return 'snow';
        if (bestMat === 'ice') return 'ice';
        if (bestMat === 'wood' || bestMat === 'crate' || bestMat === 'door' || bestMat === 'beam' || bestMat === 'rubber' || bestMat === 'cloth') return 'wood';
        if (bestMat === 'glass') return 'glass';
        if (bestMat === 'metal' || bestMat === 'mars_panel' || bestMat === 'ship_deck' || bestMat === 'vent' || bestMat === 'neon' || bestMat === 'paint' || bestMat === 'darkmetal' || bestMat === 'cyber_panel' || bestMat === 'orbital_deck') return 'metal';
        return 'stone';
      }
    }
    return 'stone';
  }

  addMicroProp(def) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.register === 'function') {
      return EnvInteract.MicroProps.register(this, def);
    }
    return null;
  }

  onBulletHitProp(ray) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.onBulletHitProp === 'function') {
      return EnvInteract.MicroProps.onBulletHitProp(this, ray);
    }
    return null;
  }

  impulseProp(idOrRay, impulse, hitPt) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.impulseProp === 'function') {
      return EnvInteract.MicroProps.impulseProp(this, idOrRay, impulse, hitPt);
    }
    return null;
  }

  onExplosionProps(center, radius, power, opts) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.onExplosionProps === 'function') {
      return EnvInteract.MicroProps.onExplosionProps(this, center, radius, power, opts);
    }
    return [];
  }

  impulsePropsInRadius(center, radius, power, opts) {
    return this.onExplosionProps(center, radius, power, opts);
  }

  exportPropStates() {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.exportPropStates === 'function') {
      return EnvInteract.MicroProps.exportPropStates(this);
    }
    return [];
  }

  getCoverPropStates() {
    return this.exportPropStates();
  }

  applyPropStates(list, opts) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.applyPropStates === 'function') {
      return EnvInteract.MicroProps.applyPropStates(this, list, opts);
    }
    return 0;
  }

  syncCoverPropStates(list, opts) {
    return this.applyPropStates(list, opts);
  }

  beginPropRound(round) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.beginPropRound === 'function') {
      return EnvInteract.MicroProps.beginPropRound(this, round);
    }
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0 || round < (this.propRound || 0)) return false;
    if (round > (this.propRound || 0)) this.resetMicroProps(round);
    return true;
  }

  resetMicroProps(round) {
    if (typeof EnvInteract !== 'undefined' && EnvInteract.MicroProps && typeof EnvInteract.MicroProps.reset === 'function') {
      EnvInteract.MicroProps.reset(this, round);
    } else if (round != null && Number.isSafeInteger(round) && round >= 0) {
      this.propRound = round;
    }
  }

  // ---------------- v5.1 动态跑酷机关: MovingPlatform / CrumbleTile / HazardLaser ----------------
  _indexBoxInGrid(b) {
    if (!this.grid) return;
    const n = this.n;
    const x0 = this.ci(b.sweptMinX != null ? b.sweptMinX : b.minX);
    const x1 = this.ci(b.sweptMaxX != null ? b.sweptMaxX : b.maxX);
    const z0 = this.ci(b.sweptMinZ != null ? b.sweptMinZ : b.minZ);
    const z1 = this.ci(b.sweptMaxZ != null ? b.sweptMaxZ : b.maxZ);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.grid[z * n + x].push(b);
    if (!this.marks || this.marks.length <= b.id) {
      this.marks = new Uint32Array(this.boxes.length + 1);
    }
  }

  addMovingPlatform(def) {
    if (!def) return null;
    const id = def.id || ('mp_' + this.movingPlatforms.length);
    const sz = _W5_MATH.toArr3(def.size, [3.2, 0.5, 3.2]);
    const st = _W5_MATH.toArr3(def.startPos, [0, 0, 0]);
    const en = _W5_MATH.toArr3(def.endPos, st);
    const hw = Math.max(0.2, Math.abs(sz[0]) * 0.5);
    const hh = Math.max(0.1, Math.abs(sz[1]) * 0.5);
    const hd = Math.max(0.2, Math.abs(sz[2]) * 0.5);
    const speed = def.speed != null ? Number(def.speed) : 1.1;
    const phase = def.phase != null ? Number(def.phase) : 0;
    const u0 = 0.5 - 0.5 * Math.cos(phase);
    const cx = st[0] + (en[0] - st[0]) * u0;
    const cy = st[1] + (en[1] - st[1]) * u0;
    const cz = st[2] + (en[2] - st[2]) * u0;

    const sweptMinX = Math.min(st[0], en[0]) - hw - 0.25;
    const sweptMaxX = Math.max(st[0], en[0]) + hw + 0.25;
    const sweptMinZ = Math.min(st[2], en[2]) - hd - 0.25;
    const sweptMaxZ = Math.max(st[2], en[2]) + hd + 0.25;

    const box = this.add(cx - hw, cy - hh, cz - hd, cx + hw, cy + hh, cz + hd, def.mat || 'metal', {
      isMovingPlatform: true,
      movingPlatformId: id,
      noDecal: true,
      sweptMinX, sweptMaxX, sweptMinZ, sweptMaxZ,
    });
    this._indexBoxInGrid(box);

    const mp = {
      id,
      size: [hw * 2, hh * 2, hd * 2],
      hw, hh, hd,
      startPos: [st[0], st[1], st[2]],
      endPos: [en[0], en[1], en[2]],
      speed,
      phase,
      pos: [cx, cy, cz],
      prevPos: [cx, cy, cz],
      dx: 0, dy: 0, dz: 0,
      vx: 0, vy: 0, vz: 0,
      topY: cy + hh,
      box,
      mesh: def.mesh || null,
    };
    if (mp.mesh && mp.mesh.position) mp.mesh.position.set(cx, cy, cz);
    this.movingPlatforms.push(mp);
    this.movingPlatformById.set(id, mp);
    return mp;
  }

  getSupportingMovingPlatform(pos, radius, eps = 0.16) {
    if (!this.movingPlatforms.length || !pos) return null;
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    const r = radius > 0 ? radius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    for (let i = 0; i < this.movingPlatforms.length; i++) {
      const mp = this.movingPlatforms[i];
      const b = mp.box;
      if (b.disabled) continue;
      // 检查当前帧或上一帧 XZ 包络，避免水平移动平台把玩家甩空
      const minX = Math.min(b.minX, b.minX - mp.dx) - 0.04;
      const maxX = Math.max(b.maxX, b.maxX - mp.dx) + 0.04;
      const minZ = Math.min(b.minZ, b.minZ - mp.dz) - 0.04;
      const maxZ = Math.max(b.maxZ, b.maxZ - mp.dz) + 0.04;
      if (px + r < minX || px - r > maxX || pz + r < minZ || pz - r > maxZ) continue;
      const topCurr = b.maxY;
      const topPrev = b.maxY - mp.dy;
      const lowY = Math.min(topCurr, topPrev) - 0.18;
      const highY = Math.max(topCurr, topPrev) + eps;
      if (py >= lowY && py <= highY) return mp;
    }
    return null;
  }

  addCrumbleTile(def) {
    if (!def) return null;
    const id = def.id || ('crumble_' + this.crumbleTiles.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const delay = def.delay != null ? Math.max(0.15, Number(def.delay)) : 0.85;
    const respawn = def.respawn != null ? Math.max(0.4, Number(def.respawn)) : 2.8;
    const box = this.add(minX, minY, minZ, maxX, maxY, maxZ, 'glass', {
      crumbleId: id,
      isCrumble: true,
      noDecal: true,
    });
    this._indexBoxInGrid(box);

    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    const tile = {
      id,
      minX, minY, minZ, maxX, maxY, maxZ,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      center: { x: cx, y: cy, z: cz },
      delay,
      respawn,
      state: 'intact', // 'intact' | 'shaking' | 'broken'
      broken: false,
      timer: 0,
      respawnTimer: 0,
      box,
      mesh: def.mesh || null,
      brokenMesh: def.brokenMesh || null,
      paneMat: def.paneMat || null,
      edgeMat: def.edgeMat || null,
      baseColor: def.baseColor != null ? def.baseColor : 0x38d8ff,
      warnColor: def.warnColor != null ? def.warnColor : 0xff9820,
    };
    this.crumbleTiles.push(tile);
    this.crumbleTileById.set(id, tile);
    return tile;
  }

  triggerCrumbleTile(id) {
    const tile = id ? this.crumbleTileById.get(id) : null;
    if (!tile) return { triggered: false, tile: null };
    if (tile.state !== 'intact') return { triggered: false, tile };
    tile.state = 'shaking';
    tile.timer = tile.delay;
    return { triggered: true, tile };
  }

  checkCrumbleTile(pos, radius, autoTrigger = false, eps = 0.14) {
    if (!this.crumbleTiles.length || !pos) return null;
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    const r = radius > 0 ? radius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    for (let i = 0; i < this.crumbleTiles.length; i++) {
      const tile = this.crumbleTiles[i];
      if (tile.broken || tile.box.disabled) continue;
      if (px + r < tile.minX || px - r > tile.maxX || pz + r < tile.minZ || pz - r > tile.maxZ) continue;
      if (Math.abs(py - tile.maxY) <= eps) {
        if (autoTrigger && tile.state === 'intact') this.triggerCrumbleTile(tile.id);
        return tile;
      }
    }
    return null;
  }

  addHazardLaser(def) {
    if (!def) return null;
    const id = def.id || ('laser_' + this.hazardLasers.length);
    const p0 = _W5_MATH.toArr3(def.p0, [0, 1, 0]);
    const p1 = _W5_MATH.toArr3(def.p1, [4, 1, 0]);
    const ax = _W5_MATH.toArr3(def.moveAxis, [0, 0, 0]);
    const axLen = Math.hypot(ax[0], ax[1], ax[2]);
    if (axLen > 1e-5) { ax[0] /= axLen; ax[1] /= axLen; ax[2] /= axLen; }
    const moveRange = def.moveRange != null ? Number(def.moveRange) : 0;
    const speed = def.speed != null ? Number(def.speed) : 1.6;
    const phase = def.phase != null ? Number(def.phase) : 0;
    const radius = def.radius != null ? Math.max(0.05, Number(def.radius)) : 0.16;
    const off0 = Math.sin(phase) * moveRange;
    const cp0 = [p0[0] + ax[0] * off0, p0[1] + ax[1] * off0, p0[2] + ax[2] * off0];
    const cp1 = [p1[0] + ax[0] * off0, p1[1] + ax[1] * off0, p1[2] + ax[2] * off0];
    const baseCenter = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
    const laser = {
      id,
      p0, p1,
      currP0: cp0,
      currP1: cp1,
      baseCenter,
      moveAxis: ax,
      moveRange,
      speed,
      phase,
      radius,
      active: def.active !== false,
      mesh: def.mesh || null,
    };
    if (laser.mesh && laser.mesh.position) {
      laser.mesh.position.set(baseCenter[0] + ax[0] * off0, baseCenter[1] + ax[1] * off0, baseCenter[2] + ax[2] * off0);
    }
    this.hazardLasers.push(laser);
    this.hazardLaserById.set(id, laser);
    return laser;
  }

  checkHazardLaser(pos, radius, height) {
    if (!this.hazardLasers.length || !pos) return null;
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    const r = radius > 0 ? radius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    const h = height > 0 ? height : (typeof PHYS !== 'undefined' ? PHYS.standH : 1.8288);
    const y0 = py + 0.12;
    const y1 = Math.max(y0 + 0.05, py + h - 0.12);
    const out = this._segSegOut;
    for (let i = 0; i < this.hazardLasers.length; i++) {
      const l = this.hazardLasers[i];
      if (!l.active) continue;
      const a = l.currP0, b = l.currP1;
      const pad = r + l.radius + 0.2;
      if (px + pad < Math.min(a[0], b[0]) || px - pad > Math.max(a[0], b[0])) continue;
      if (pz + pad < Math.min(a[2], b[2]) || pz - pad > Math.max(a[2], b[2])) continue;
      if (py + h + l.radius < Math.min(a[1], b[1]) || py - l.radius > Math.max(a[1], b[1])) continue;
      _W5_MATH.closestSegSeg(px, y0, pz, px, y1, pz, a[0], a[1], a[2], b[0], b[1], b[2], out);
      const dx = out.ax - out.bx, dy = out.ay - out.by, dz = out.az - out.bz;
      const hDist = Math.hypot(dx, dz);
      if (hDist <= r * 0.8 + l.radius && Math.abs(dy) <= 0.12 + l.radius * 0.78) {
        return l;
      }
    }
    return null;
  }

  updateDynamic(dt, time, actors) {
    const step = Math.max(0, Math.min(0.1, Number(dt) || 0));
    const t = (typeof time === 'number' && Number.isFinite(time)) ? time : (this._dynTime + step);
    this._dynTime = t;

    // 1. 移动平台：平滑余弦往返，记录逐帧位移与速度供 Actor 随动
    for (let i = 0; i < this.movingPlatforms.length; i++) {
      const mp = this.movingPlatforms[i];
      const u = 0.5 - 0.5 * Math.cos(t * mp.speed + mp.phase);
      const nx = mp.startPos[0] + (mp.endPos[0] - mp.startPos[0]) * u;
      const ny = mp.startPos[1] + (mp.endPos[1] - mp.startPos[1]) * u;
      const nz = mp.startPos[2] + (mp.endPos[2] - mp.startPos[2]) * u;
      mp.prevPos[0] = mp.pos[0]; mp.prevPos[1] = mp.pos[1]; mp.prevPos[2] = mp.pos[2];
      mp.dx = nx - mp.pos[0]; mp.dy = ny - mp.pos[1]; mp.dz = nz - mp.pos[2];
      if (step > 1e-6) {
        mp.vx = mp.dx / step; mp.vy = mp.dy / step; mp.vz = mp.dz / step;
      } else {
        mp.vx = mp.vy = mp.vz = 0;
      }
      mp.pos[0] = nx; mp.pos[1] = ny; mp.pos[2] = nz;
      const b = mp.box;
      b.minX = nx - mp.hw; b.maxX = nx + mp.hw;
      b.minY = ny - mp.hh; b.maxY = ny + mp.hh;
      b.minZ = nz - mp.hd; b.maxZ = nz + mp.hd;
      mp.topY = b.maxY;
      if (mp.mesh && mp.mesh.position) mp.mesh.position.set(nx, ny, nz);
    }

    // 2. 限时碎裂玻璃砖：琥珀警报闪烁 -> 碎裂失活 -> 自动重生
    for (let i = 0; i < this.crumbleTiles.length; i++) {
      const tile = this.crumbleTiles[i];
      if (tile.state === 'shaking') {
        tile.timer -= step;
        const frac = clamp(1 - tile.timer / Math.max(0.05, tile.delay), 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(t * (18 + frac * 22));
        if (tile.mesh && tile.mesh.position) {
          const jitter = 0.025 * (0.4 + frac);
          tile.mesh.position.set(
            tile.center.x + Math.sin(t * 73 + i) * jitter,
            tile.center.y - frac * 0.03,
            tile.center.z + Math.cos(t * 67 + i) * jitter,
          );
        }
        if (tile.paneMat && tile.paneMat.color) {
          tile.paneMat.color.setHex(pulse > 0.45 ? tile.warnColor : 0xff5a20);
          if (tile.paneMat.emissive) tile.paneMat.emissive.setHex(0xaa3800);
          tile.paneMat.emissiveIntensity = 0.8 + pulse * 1.4;
          tile.paneMat.opacity = 0.52 + pulse * 0.25;
        }
        if (tile.edgeMat && tile.edgeMat.color) {
          tile.edgeMat.color.setRGB(3.8, 1.4 + pulse * 1.1, 0.2);
        }
        if (tile.timer <= 0) {
          tile.state = 'broken';
          tile.broken = true;
          tile.box.disabled = true;
          tile.respawnTimer = tile.respawn;
          if (tile.mesh) {
            tile.mesh.visible = false;
            if (tile.mesh.position) tile.mesh.position.set(tile.center.x, tile.center.y, tile.center.z);
          }
          if (tile.brokenMesh) tile.brokenMesh.visible = true;
          if (typeof this.onCrumbleBreak === 'function') {
            try { this.onCrumbleBreak(tile); } catch (e) { /* resilient */ }
          }
        }
      } else if (tile.state === 'broken') {
        tile.respawnTimer -= step;
        if (tile.respawnTimer <= 0) {
          this._restoreCrumbleTile(tile);
        }
      }
    }

    // 3. 巡回红色危险激光
    for (let i = 0; i < this.hazardLasers.length; i++) {
      const l = this.hazardLasers[i];
      const off = Math.sin(t * l.speed + l.phase) * l.moveRange;
      const ox = l.moveAxis[0] * off, oy = l.moveAxis[1] * off, oz = l.moveAxis[2] * off;
      l.currP0[0] = l.p0[0] + ox; l.currP0[1] = l.p0[1] + oy; l.currP0[2] = l.p0[2] + oz;
      l.currP1[0] = l.p1[0] + ox; l.currP1[1] = l.p1[1] + oy; l.currP1[2] = l.p1[2] + oz;
      if (l.mesh && l.mesh.position) {
        l.mesh.position.set(l.baseCenter[0] + ox, l.baseCenter[1] + oy, l.baseCenter[2] + oz);
      }
    }

    // 4. Batch 4 环境交互：动态门平滑开关（含防挤墙安全）、吊灯阻尼摆动与轻量物理道具
    if (typeof EnvInteract !== 'undefined') {
      if (typeof EnvInteract.updateDoors === 'function') EnvInteract.updateDoors(this, step, actors);
      if (typeof EnvInteract.updateChandeliers === 'function') EnvInteract.updateChandeliers(this, step);
      if (EnvInteract.MicroProps && typeof EnvInteract.MicroProps.update === 'function') EnvInteract.MicroProps.update(this, step);
      this._envLastVisualTick = t;
    }
  }

  _restoreCrumbleTile(tile) {
    tile.state = 'intact';
    tile.broken = false;
    tile.timer = 0;
    tile.respawnTimer = 0;
    tile.box.disabled = false;
    if (tile.mesh) {
      tile.mesh.visible = true;
      if (tile.mesh.position) tile.mesh.position.set(tile.center.x, tile.center.y, tile.center.z);
    }
    if (tile.brokenMesh) tile.brokenMesh.visible = false;
    if (tile.paneMat && tile.paneMat.color) {
      tile.paneMat.color.setHex(tile.baseColor);
      if (tile.paneMat.emissive) tile.paneMat.emissive.setHex(0x0c4460);
      tile.paneMat.emissiveIntensity = 0.55;
      tile.paneMat.opacity = 0.44;
    }
    if (tile.edgeMat && tile.edgeMat.color) {
      tile.edgeMat.color.setRGB(0.35, 2.5, 3.4);
    }
  }

  restoreCrumbleTiles() {
    this._padCooldowns.clear();
    for (let i = 0; i < this.crumbleTiles.length; i++) {
      this._restoreCrumbleTile(this.crumbleTiles[i]);
    }
  }

  markSaveCrystalActivated(cpIndex) {
    for (let i = 0; i < this.saveCrystals.length; i++) {
      const sc = this.saveCrystals[i];
      if (!sc.fake && sc.cpIndex === cpIndex) {
        sc.activated = true;
        if (sc.coreMat) {
          if (sc.coreMat.color) sc.coreMat.color.setHex(0x38f8ff);
          if (sc.coreMat.emissive) sc.coreMat.emissive.setHex(0x0ea5e9);
        }
      }
    }
  }

  resetDynamic(includeBreakables = false) {
    this._dynTime = 0;
    this._padCooldowns.clear();
    for (let i = 0; i < this.movingPlatforms.length; i++) {
      const mp = this.movingPlatforms[i];
      const u = 0.5 - 0.5 * Math.cos(mp.phase);
      const nx = mp.startPos[0] + (mp.endPos[0] - mp.startPos[0]) * u;
      const ny = mp.startPos[1] + (mp.endPos[1] - mp.startPos[1]) * u;
      const nz = mp.startPos[2] + (mp.endPos[2] - mp.startPos[2]) * u;
      mp.pos[0] = mp.prevPos[0] = nx;
      mp.pos[1] = mp.prevPos[1] = ny;
      mp.pos[2] = mp.prevPos[2] = nz;
      mp.dx = mp.dy = mp.dz = 0;
      mp.vx = mp.vy = mp.vz = 0;
      const b = mp.box;
      b.minX = nx - mp.hw; b.maxX = nx + mp.hw;
      b.minY = ny - mp.hh; b.maxY = ny + mp.hh;
      b.minZ = nz - mp.hd; b.maxZ = nz + mp.hd;
      mp.topY = b.maxY;
      if (mp.mesh && mp.mesh.position) mp.mesh.position.set(nx, ny, nz);
    }
    for (let i = 0; i < this.crumbleTiles.length; i++) {
      this._restoreCrumbleTile(this.crumbleTiles[i]);
    }
    for (let i = 0; i < this.hazardLasers.length; i++) {
      const l = this.hazardLasers[i];
      const off = Math.sin(l.phase) * l.moveRange;
      const ox = l.moveAxis[0] * off, oy = l.moveAxis[1] * off, oz = l.moveAxis[2] * off;
      l.currP0[0] = l.p0[0] + ox; l.currP0[1] = l.p0[1] + oy; l.currP0[2] = l.p0[2] + oz;
      l.currP1[0] = l.p1[0] + ox; l.currP1[1] = l.p1[1] + oy; l.currP1[2] = l.p1[2] + oz;
      if (l.mesh && l.mesh.position) {
        l.mesh.position.set(l.baseCenter[0] + ox, l.baseCenter[1] + oy, l.baseCenter[2] + oz);
      }
    }
    if (includeBreakables) {
      this.resetBreakables();
      this.resetDoors();
      this.resetMicroProps();
    }
  }

  // ---------------- v5.2 3D I Wanna 整蛊机关原语 ----------------
  addSpikeTrap(def) {
    if (!def) return null;
    const id = def.id || ('spike_' + this.spikeTraps.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const tmn = _W5_MATH.toArr3(def.triggerMin || mn);
    const tmx = _W5_MATH.toArr3(def.triggerMax || mx);
    const dir = _W5_MATH.toArr3(def.dir, [0, 1, 0]);
    const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    dir[0] /= dl; dir[1] /= dl; dir[2] /= dl;
    const rise = def.rise != null ? Math.max(0.2, Number(def.rise)) : 0.9;
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const st = {
      id,
      minX, minY, minZ, maxX, maxY, maxZ,
      trigMinX: Math.min(tmn[0], tmx[0]), trigMaxX: Math.max(tmn[0], tmx[0]),
      trigMinY: Math.min(tmn[1], tmx[1]), trigMaxY: Math.max(tmn[1], tmx[1]),
      trigMinZ: Math.min(tmn[2], tmx[2]), trigMaxZ: Math.max(tmn[2], tmx[2]),
      dir,
      rise,
      snapTime: def.snapTime != null ? Math.max(0.02, Number(def.snapTime)) : 0.07,
      delay: def.delay != null ? Math.max(0, Number(def.delay)) : 0,
      delayLeft: 0,
      triggered: false,
      progress: 0,
      msg: def.msg || '小心脚下暗刺！',
      mesh: def.mesh || null,
      baseMeshPos: def.mesh && def.mesh.position ? [def.mesh.position.x, def.mesh.position.y, def.mesh.position.z] : [0, 0, 0],
    };
    if (st.mesh) st.mesh.visible = false;
    this.spikeTraps.push(st);
    return st;
  }

  addTrollProjectile(def) {
    if (!def) return null;
    const id = def.id || ('tproj_' + this.trollProjectiles.length);
    const sp = _W5_MATH.toArr3(def.startPos);
    const vel = _W5_MATH.toArr3(def.vel, [0, 14, 0]);
    const tmn = def.triggerMin ? _W5_MATH.toArr3(def.triggerMin) : null;
    const tmx = def.triggerMax ? _W5_MATH.toArr3(def.triggerMax) : null;
    const pAx = def.patrolAxis ? _W5_MATH.toArr3(def.patrolAxis) : null;
    if (pAx) {
      const pl = Math.hypot(pAx[0], pAx[1], pAx[2]);
      if (pl > 1e-5) { pAx[0] /= pl; pAx[1] /= pl; pAx[2] /= pl; }
    }
    const tp = {
      id,
      kind: def.kind || 'apple', // 'apple' | 'saw' | 'missile'
      startPos: [sp[0], sp[1], sp[2]],
      pos: [sp[0], sp[1], sp[2]],
      vel: [vel[0], vel[1], vel[2]],
      speed: Math.hypot(vel[0], vel[1], vel[2]),
      radius: def.radius != null ? Math.max(0.18, Number(def.radius)) : 0.55,
      maxDist: def.maxDist != null ? Math.max(2, Number(def.maxDist)) : 28,
      hasTrigger: !!(tmn && tmx),
      trigMinX: tmn ? Math.min(tmn[0], tmx[0]) : 0, trigMaxX: tmn ? Math.max(tmn[0], tmx[0]) : 0,
      trigMinY: tmn ? Math.min(tmn[1], tmx[1]) : 0, trigMaxY: tmn ? Math.max(tmn[1], tmx[1]) : 0,
      trigMinZ: tmn ? Math.min(tmn[2], tmx[2]) : 0, trigMaxZ: tmn ? Math.max(tmn[2], tmx[2]) : 0,
      patrolAxis: pAx,
      patrolRange: def.patrolRange != null ? Number(def.patrolRange) : 0,
      patrolSpeed: def.patrolSpeed != null ? Number(def.patrolSpeed) : 2.0,
      patrolPhase: def.patrolPhase != null ? Number(def.patrolPhase) : 0,
      triggered: false,
      done: false,
      dist: 0,
      msg: def.msg || (def.kind === 'saw' ? '被飞锯切成了像素！' : def.kind === 'missile' ? '遭到定向整蛊导弹拦截！' : '被美味火星苹果偷袭了！'),
      mesh: def.mesh || null,
    };
    if (tp.mesh && tp.mesh.position) tp.mesh.position.set(sp[0], sp[1], sp[2]);
    this.trollProjectiles.push(tp);
    return tp;
  }

  addFakeBlock(def) {
    if (!def) return null;
    const id = def.id || ('fblk_' + this.fakeBlocks.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const kind = def.kind === 'invisible' ? 'invisible' : 'phantom';
    let box = null;
    if (kind === 'invisible') {
      box = this.add(minX, minY, minZ, maxX, maxY, maxZ, 'glass', {
        fakeBlockId: id,
        isInvisibleBlock: true,
        noDecal: true,
      });
      this._indexBoxInGrid(box);
    }
    const fb = {
      id,
      kind,
      minX, minY, minZ, maxX, maxY, maxZ,
      center: { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5, z: (minZ + maxZ) * 0.5 },
      msg: def.msg || (kind === 'invisible' ? '🧱 发现隐形砖！' : '👻 假平台！信任危机 +1'),
      box,
      mesh: def.mesh || null,
      wireMesh: def.wireMesh || null,
      paneMat: def.paneMat || null,
      wireMat: def.wireMat || null,
      trimMat: def.trimMat || null,
      revealed: false,
      flickered: false,
    };
    if (kind === 'invisible') {
      if (fb.mesh) fb.mesh.visible = false;
      if (fb.wireMesh) fb.wireMesh.visible = false;
    }
    this.fakeBlocks.push(fb);
    this.fakeBlockById.set(id, fb);
    return fb;
  }

  addSaveCrystal(def) {
    if (!def) return null;
    const id = def.id || ('save_' + this.saveCrystals.length);
    const p = _W5_MATH.toArr3(def.pos);
    const sc = {
      id,
      pos: { x: p[0], y: p[1], z: p[2] },
      basePos: { x: p[0], y: p[1], z: p[2] },
      dodgeOffset: def.dodgeOffset ? _W5_MATH.toArr3(def.dodgeOffset) : null,
      dodged: false,
      radius: def.radius != null ? Math.max(0.3, Number(def.radius)) : 0.65,
      cpIndex: def.cpIndex != null ? Number(def.cpIndex) : 0,
      fake: !!def.fake,
      fakeMsg: def.fakeMsg || '',
      msg: def.msg || '',
      tripped: false,
      activated: false,
      savedPulse: 0,
      mesh: def.mesh || null,
      coreMat: def.coreMat || null,
    };
    this.saveCrystals.push(sc);
    return sc;
  }

  addCrusher(def) {
    if (!def) return null;
    const id = def.id || ('crusher_' + this.crushers.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const tmn = def.triggerMin ? _W5_MATH.toArr3(def.triggerMin) : null;
    const tmx = def.triggerMax ? _W5_MATH.toArr3(def.triggerMax) : null;
    const dropDist = def.dropDist != null ? Math.max(0.5, Number(def.dropDist)) : 3.4;
    const cr = {
      id,
      minX, maxX, baseMinY: minY, baseMaxY: maxY, minZ, maxZ,
      dropDist,
      offsetY: 0,
      state: 'idle', // 'idle' | 'slam' | 'hold' | 'retract'
      holdTimer: 0,
      holdTime: def.holdTime != null ? Number(def.holdTime) : 0.45,
      slamSpeed: def.slamSpeed != null ? Number(def.slamSpeed) : 22.0,
      retractSpeed: def.retractSpeed != null ? Number(def.retractSpeed) : 4.2,
      cycle: def.cycle != null ? Number(def.cycle) : 0,
      phase: def.phase != null ? Number(def.phase) : 0,
      hasTrigger: !!(tmn && tmx),
      trigMinX: tmn ? Math.min(tmn[0], tmx[0]) : 0, trigMaxX: tmn ? Math.max(tmn[0], tmx[0]) : 0,
      trigMinY: tmn ? Math.min(tmn[1], tmx[1]) : 0, trigMaxY: tmn ? Math.max(tmn[1], tmx[1]) : 0,
      trigMinZ: tmn ? Math.min(tmn[2], tmx[2]) : 0, trigMaxZ: tmn ? Math.max(tmn[2], tmx[2]) : 0,
      mesh: def.mesh || null,
      baseMeshY: def.mesh && def.mesh.position ? def.mesh.position.y : (minY + maxY) * 0.5,
    };
    this.crushers.push(cr);
    return cr;
  }

  addPendulumSaw(def) {
    if (!def) return null;
    const id = def.id || ('psaw_' + this.pendulumSaws.length);
    const pv = _W5_MATH.toArr3(def.pivot);
    const ps = {
      id,
      pivot: [pv[0], pv[1], pv[2]],
      armLen: def.armLen != null ? Math.max(1.2, Number(def.armLen)) : 4.2,
      plane: def.plane === 'z' ? 'z' : 'x',
      maxAngle: def.maxAngle != null ? Number(def.maxAngle) : 0.92,
      speed: def.speed != null ? Number(def.speed) : 2.1,
      phase: def.phase != null ? Number(def.phase) : 0,
      radius: def.radius != null ? Number(def.radius) : 0.85,
      bobPos: [pv[0], pv[1] - (def.armLen || 4.2), pv[2]],
      mesh: def.mesh || null,
      bladeMesh: def.bladeMesh || null,
    };
    this.pendulumSaws.push(ps);
    return ps;
  }

  addConveyor(def) {
    if (!def) return null;
    const id = def.id || ('conv_' + this.conveyors.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const vel = _W5_MATH.toArr3(def.vel, [0, 0, -4.5]);
    const cv = {
      id,
      minX: Math.min(mn[0], mx[0]), maxX: Math.max(mn[0], mx[0]),
      minY: Math.min(mn[1], mx[1]), maxY: Math.max(mn[1], mx[1]),
      minZ: Math.min(mn[2], mx[2]), maxZ: Math.max(mn[2], mx[2]),
      vx: vel[0], vz: vel[2],
      mesh: def.mesh || null,
    };
    this.conveyors.push(cv);
    return cv;
  }

  getConveyorVelocity(pos, radius) {
    if (!this.conveyors.length || !pos) return null;
    const r = radius > 0 ? radius : 0.4;
    const px = pos.x, py = pos.y, pz = pos.z;
    for (let i = 0; i < this.conveyors.length; i++) {
      const c = this.conveyors[i];
      if (px + r < c.minX || px - r > c.maxX || pz + r < c.minZ || pz - r > c.maxZ) continue;
      if (py >= c.maxY - 0.16 && py <= c.maxY + 0.22) return c;
    }
    return null;
  }

  addSpringTrap(def) {
    if (!def) return null;
    const id = def.id || ('spring_' + this.springTraps.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const imp = _W5_MATH.toArr3(def.impulse, [0, 12, 0]);
    const sp = {
      id,
      minX: Math.min(mn[0], mx[0]), maxX: Math.max(mn[0], mx[0]),
      minY: Math.min(mn[1], mx[1]), maxY: Math.max(mn[1], mx[1]),
      minZ: Math.min(mn[2], mx[2]), maxZ: Math.max(mn[2], mx[2]),
      impulse: [imp[0], imp[1], imp[2]],
      cooldown: def.cooldown != null ? Number(def.cooldown) : 0.35,
      mesh: def.mesh || null,
      pulseT: 0,
    };
    this.springTraps.push(sp);
    return sp;
  }

  checkSpringTrap(pos, radius, height, actorKey = 'local', now) {
    if (!this.springTraps.length || !pos) return null;
    const r = radius > 0 ? radius : 0.4;
    const h = height > 0 ? height : 1.8;
    const t = typeof now === 'number' ? now : this._dynTime;
    const px = pos.x, py = pos.y, pz = pos.z;
    for (let i = 0; i < this.springTraps.length; i++) {
      const sp = this.springTraps[i];
      if (px + r < sp.minX || px - r > sp.maxX || pz + r < sp.minZ || pz - r > sp.maxZ) continue;
      if (py + h < sp.minY || py > sp.maxY + 0.18) continue;
      const ck = `sp:${actorKey}:${sp.id}`;
      const last = this._padCooldowns.get(ck);
      if (last != null && (t - last) < sp.cooldown) continue;
      this._padCooldowns.set(ck, t);
      sp.pulseT = 0.25;
      return sp;
    }
    return null;
  }

  addVanishBlock(def) {
    if (!def) return null;
    const id = def.id || ('vblk_' + this.vanishBlocks.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const box = this.add(minX, minY, minZ, maxX, maxY, maxZ, 'glass', { noDecal: true, vanishId: id });
    this._indexBoxInGrid(box);
    const vb = {
      id,
      minX, minY, minZ, maxX, maxY, maxZ,
      period: def.period != null ? Math.max(1.2, Number(def.period)) : 3.2,
      duty: def.duty != null ? clamp(Number(def.duty), 0.2, 0.85) : 0.54,
      phase: def.phase != null ? Number(def.phase) : 0,
      solid: true,
      box,
      mesh: def.mesh || null,
      paneMat: def.paneMat || null,
      wireMat: def.wireMat || null,
    };
    this.vanishBlocks.push(vb);
    return vb;
  }

  addGravityZone(def) {
    if (!def) return null;
    const id = def.id || ('grav_' + this.gravityZones.length);
    const mn = _W5_MATH.toArr3(def.min);
    const mx = _W5_MATH.toArr3(def.max);
    const minX = Math.min(mn[0], mx[0]), maxX = Math.max(mn[0], mx[0]);
    const minY = Math.min(mn[1], mx[1]), maxY = Math.max(mn[1], mx[1]);
    const minZ = Math.min(mn[2], mx[2]), maxZ = Math.max(mn[2], mx[2]);
    const rawMul = def.gravityMul != null
      ? Number(def.gravityMul)
      : (def.gravityScale != null ? Number(def.gravityScale) : 0.42);
    const mul = Number.isFinite(rawMul) ? clamp(rawMul, 0.15, 2.0) : 0.42;
    const label = typeof def.label === 'string' && def.label.trim()
      ? def.label.trim()
      : (mul < 0.95 ? `低重力区 ${mul.toFixed(2)}g` : `重力区 ${mul.toFixed(2)}g`);
    const gz = {
      id,
      minX, maxX, minY, maxY, minZ, maxZ,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      gravityMul: mul,
      gravityScale: mul,
      label,
      mesh: def.mesh || null,
    };
    const existingIdx = this.gravityZones.findIndex((z) => z.id === id);
    if (existingIdx >= 0) this.gravityZones[existingIdx] = gz;
    else this.gravityZones.push(gz);
    return gz;
  }

  getGravityZone(pos, height) {
    if (!this.gravityZones.length || pos == null) return null;
    let px = 0, py = 0, pz = 0;
    let h = height;
    if (typeof pos === 'number') {
      px = pos;
      py = Number(height) || 0;
      pz = Number(arguments[2]) || 0;
      h = arguments.length >= 4 ? Number(arguments[3]) || 0 : 0;
    } else if (Array.isArray(pos)) {
      px = Number(pos[0]) || 0;
      py = Number(pos[1]) || 0;
      pz = Number(pos[2]) || 0;
      if (h === undefined) h = 1.8;
    } else {
      px = Number(pos.x) || 0;
      py = Number(pos.y) || 0;
      pz = Number(pos.z) || 0;
      if (h === undefined) h = 1.8;
    }
    const cy = py + (h > 0 ? h * 0.5 : 0);
    for (let i = 0; i < this.gravityZones.length; i++) {
      const gz = this.gravityZones[i];
      if (px >= gz.minX && px <= gz.maxX && cy >= gz.minY && cy <= gz.maxY && pz >= gz.minZ && pz <= gz.maxZ) {
        return gz;
      }
    }
    return null;
  }

  getGravityMultiplier(x, y, z, height = 0) {
    if (!this.gravityZones.length) return 1.0;
    const gz = (x != null && typeof x === 'object')
      ? this.getGravityZone(x, y)
      : this.getGravityZone(Number(x) || 0, Number(y) || 0, Number(z) || 0, Number(height) || 0);
    if (!gz) return 1.0;
    const mul = gz.gravityMul != null ? gz.gravityMul : gz.gravityScale;
    return Number.isFinite(mul) ? mul : 1.0;
  }

  _revealInvisibleBlock(fb, fullOpacity = 0.92) {
    if (!fb || fb.kind !== 'invisible') return false;
    const first = !fb.revealed;
    fb.revealed = true;
    if (fb.mesh) fb.mesh.visible = true;
    if (fb.wireMesh) fb.wireMesh.visible = true;
    if (fb.paneMat) fb.paneMat.opacity = fullOpacity > 0.6 ? 0.24 : 0.10;
    if (fb.wireMat) fb.wireMat.opacity = fullOpacity;
    return first;
  }

  updateTroll(dt, time, playerPos, playerRadius, playerHeight) {
    const res = this._trollRes;
    res.killed = false; res.cause = null; res.reason = ''; res.toast = '';
    if (!playerPos) return res;
    const step = Math.max(0, Math.min(0.1, Number(dt) || 0));
    const t = (typeof time === 'number' && Number.isFinite(time)) ? time : this._dynTime;
    const px = Array.isArray(playerPos) ? playerPos[0] : playerPos.x;
    const py = Array.isArray(playerPos) ? playerPos[1] : playerPos.y;
    const pz = Array.isArray(playerPos) ? playerPos[2] : playerPos.z;
    const r = playerRadius > 0 ? playerRadius : (typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064);
    const h = playerHeight > 0 ? playerHeight : (typeof PHYS !== 'undefined' ? PHYS.standH : 1.8288);
    const pMinX = px - r, pMaxX = px + r, pMinY = py, pMaxY = py + h, pMinZ = pz - r, pMaxZ = pz + r;

    // 1. SpikeTraps 隐藏弹出暗刺
    for (let i = 0; i < this.spikeTraps.length; i++) {
      const st = this.spikeTraps[i];
      if (!st.triggered) {
        if (pMaxX >= st.trigMinX && pMinX <= st.trigMaxX && pMaxY >= st.trigMinY && pMinY <= st.trigMaxY && pMaxZ >= st.trigMinZ && pMinZ <= st.trigMaxZ) {
          st.triggered = true;
          st.delayLeft = st.delay;
        }
      }
      if (st.triggered) {
        if (st.delayLeft > 0) {
          st.delayLeft = Math.max(0, st.delayLeft - step);
        } else if (st.progress < 1) {
          st.progress = Math.min(1, st.progress + step / st.snapTime);
        }
        if (st.mesh) {
          st.mesh.visible = st.progress > 0.02;
          const off = (st.progress - 1) * st.rise;
          st.mesh.position.set(
            st.baseMeshPos[0] + st.dir[0] * off,
            st.baseMeshPos[1] + st.dir[1] * off,
            st.baseMeshPos[2] + st.dir[2] * off,
          );
        }
        if (st.progress > 0.25) {
          const ext = st.rise * st.progress;
          const padX = Math.abs(st.dir[0]) > 0.5 ? 0 : 0.08;
          const padZ = Math.abs(st.dir[2]) > 0.5 ? 0 : 0.08;
          const sMinX = st.minX + Math.min(0, st.dir[0] * ext) + padX;
          const sMaxX = st.maxX + Math.max(0, st.dir[0] * ext) - padX;
          const sMinY = st.minY + Math.min(0, st.dir[1] * ext);
          const sMaxY = st.maxY + Math.max(0, st.dir[1] * ext);
          const sMinZ = st.minZ + Math.min(0, st.dir[2] * ext) + padZ;
          const sMaxZ = st.maxZ + Math.max(0, st.dir[2] * ext) - padZ;
          if (pMaxX > sMinX && pMinX < sMaxX && pMaxY > sMinY && pMinY < sMaxY && pMaxZ > sMinZ && pMinZ < sMaxZ) {
            res.killed = true; res.cause = 'spike'; res.reason = st.msg;
            return res;
          }
        }
      }
    }

    // 2. TrollProjectiles 美味火星苹果 / 旋转锯刃 / 导弹
    for (let i = 0; i < this.trollProjectiles.length; i++) {
      const tp = this.trollProjectiles[i];
      if (tp.patrolAxis && tp.patrolRange > 0 && !tp.hasTrigger) {
        const off = Math.sin(t * tp.patrolSpeed + tp.patrolPhase) * tp.patrolRange;
        tp.pos[0] = tp.startPos[0] + tp.patrolAxis[0] * off;
        tp.pos[1] = tp.startPos[1] + tp.patrolAxis[1] * off;
        tp.pos[2] = tp.startPos[2] + tp.patrolAxis[2] * off;
      } else {
        if (!tp.triggered && tp.hasTrigger) {
          if (pMaxX >= tp.trigMinX && pMinX <= tp.trigMaxX && pMaxY >= tp.trigMinY && pMinY <= tp.trigMaxY && pMaxZ >= tp.trigMinZ && pMinZ <= tp.trigMaxZ) {
            tp.triggered = true;
          }
        }
        if (tp.triggered && !tp.done) {
          tp.pos[0] += tp.vel[0] * step;
          tp.pos[1] += tp.vel[1] * step;
          tp.pos[2] += tp.vel[2] * step;
          tp.dist += tp.speed * step;
          if (tp.dist >= tp.maxDist) {
            tp.done = true;
            if (tp.mesh) tp.mesh.visible = false;
          }
        }
      }
      if (tp.mesh && !tp.done) {
        tp.mesh.position.set(tp.pos[0], tp.pos[1], tp.pos[2]);
        if (tp.kind === 'saw') tp.mesh.rotation.y += step * 11.0;
        else if (tp.kind === 'apple') tp.mesh.rotation.y += step * (tp.triggered ? 6.5 : 1.4);
      }
      if (!tp.done) {
        const cy = clamp(tp.pos[1], py + r * 0.5, py + h - r * 0.4);
        const dx = tp.pos[0] - px, dy = tp.pos[1] - cy, dz = tp.pos[2] - pz;
        const hitR = tp.radius + r * 0.72;
        if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
          res.killed = true; res.cause = tp.kind; res.reason = tp.msg;
          return res;
        }
      }
    }

    // 3. FakeBlocks（幽灵假平台 + 碰撞显形隐形砖）
    for (let i = 0; i < this.fakeBlocks.length; i++) {
      const fb = this.fakeBlocks[i];
      if (fb.kind === 'phantom') {
        if (!fb.flickered && pMaxX > fb.minX && pMinX < fb.maxX && pMaxY > fb.minY && pMinY < fb.maxY && pMaxZ > fb.minZ && pMinZ < fb.maxZ) {
          fb.flickered = true;
          if (fb.paneMat) { fb.paneMat.transparent = true; fb.paneMat.opacity = 0.22; fb.paneMat.needsUpdate = true; }
          if (fb.trimMat) { fb.trimMat.transparent = true; fb.trimMat.opacity = 0.25; fb.trimMat.needsUpdate = true; }
          if (!res.toast) res.toast = fb.msg;
        }
      } else {
        const pad = 0.14;
        if (pMaxX + pad >= fb.minX && pMinX - pad <= fb.maxX && pMaxY + pad >= fb.minY && pMinY - pad <= fb.maxY && pMaxZ + pad >= fb.minZ && pMinZ - pad <= fb.maxZ) {
          const first = this._revealInvisibleBlock(fb, 0.92);
          if (first && !res.toast) res.toast = fb.msg;
        }
      }
    }

    // 4. SaveCrystals（旋转动画 + 触碰假存档点陷阱）
    for (let i = 0; i < this.saveCrystals.length; i++) {
      const sc = this.saveCrystals[i];
      if (sc.mesh) {
        sc.mesh.rotation.y += step * 2.2;
        sc.mesh.position.set(sc.pos.x, sc.pos.y + Math.sin(t * 3.0 + i) * 0.12, sc.pos.z);
      }
      if (sc.savedPulse > 0) {
        sc.savedPulse = Math.max(0, sc.savedPulse - step);
        if (sc.mesh) {
          const s = 1 + sc.savedPulse * 0.55;
          sc.mesh.scale.set(s, s, s);
        }
      }
      if (sc.fake && !sc.tripped) {
        const cy = clamp(sc.pos.y, py + r * 0.4, py + h - r * 0.3);
        const dx = sc.pos.x - px, dy = sc.pos.y - cy, dz = sc.pos.z - pz;
        const hr = sc.radius + r * 0.78;
        if (dx * dx + dy * dy + dz * dz <= hr * hr) {
          sc.tripped = true;
          if (sc.coreMat) {
            if (sc.coreMat.color) sc.coreMat.color.setHex(0xff1e3c);
            if (sc.coreMat.emissive) sc.coreMat.emissive.setHex(0xff1028);
          }
          res.killed = true; res.cause = 'fake_save'; res.reason = sc.fakeMsg;
          return res;
        }
      }
    }

    // 5. CrusherBlocks 天降巨锤 / 突发砸地压块
    for (let i = 0; i < this.crushers.length; i++) {
      const cr = this.crushers[i];
      if (cr.state === 'idle') {
        let go = false;
        if (cr.hasTrigger) {
          if (pMaxX >= cr.trigMinX && pMinX <= cr.trigMaxX && pMaxY >= cr.trigMinY && pMinY <= cr.trigMaxY && pMaxZ >= cr.trigMinZ && pMinZ <= cr.trigMaxZ) {
            go = true;
          }
        } else if (cr.cycle > 0) {
          const ph = ((t + cr.phase) % cr.cycle) / cr.cycle;
          if (ph < 0.08) go = true;
        }
        if (go) cr.state = 'slam';
      } else if (cr.state === 'slam') {
        cr.offsetY = Math.min(cr.dropDist, cr.offsetY + cr.slamSpeed * step);
        if (cr.offsetY >= cr.dropDist) { cr.state = 'hold'; cr.holdTimer = cr.holdTime; }
      } else if (cr.state === 'hold') {
        cr.holdTimer -= step;
        if (cr.holdTimer <= 0) cr.state = 'retract';
      } else if (cr.state === 'retract') {
        cr.offsetY = Math.max(0, cr.offsetY - cr.retractSpeed * step);
        if (cr.offsetY <= 0) cr.state = 'idle';
      }
      if (cr.mesh) cr.mesh.position.y = cr.baseMeshY - cr.offsetY;
      // 底部警示倒刺下探 0.28m，纳入致命判定盒与视觉倒刺严格对齐
      const cMinY = cr.baseMinY - cr.offsetY - 0.28;
      const cMaxY = cr.baseMaxY - cr.offsetY;
      if (pMaxX > cr.minX + 0.06 && pMinX < cr.maxX - 0.06 && pMaxY > cMinY && pMinY < cMaxY && pMaxZ > cr.minZ + 0.06 && pMinZ < cr.maxZ - 0.06) {
        res.killed = true; res.cause = 'crusher'; res.reason = '';
        return res;
      }
    }

    // 6. PendulumSaws 巨型摆锤锯齿
    for (let i = 0; i < this.pendulumSaws.length; i++) {
      const ps = this.pendulumSaws[i];
      const ang = Math.sin(t * ps.speed + ps.phase) * ps.maxAngle;
      const sx = Math.sin(ang) * ps.armLen;
      const cy = -Math.cos(ang) * ps.armLen;
      const bx = ps.pivot[0] + (ps.plane === 'x' ? sx : 0);
      const by = ps.pivot[1] + cy;
      const bz = ps.pivot[2] + (ps.plane === 'z' ? sx : 0);
      ps.bobPos[0] = bx; ps.bobPos[1] = by; ps.bobPos[2] = bz;
      if (ps.mesh) {
        if (ps.plane === 'x') ps.mesh.rotation.z = ang;
        else ps.mesh.rotation.x = -ang;
      }
      if (ps.bladeMesh) ps.bladeMesh.rotation.z += step * 12.0;
      const pyClamped = clamp(by, py + r * 0.45, py + h - r * 0.35);
      const dx = bx - px, dy = by - pyClamped, dz = bz - pz;
      const hr = ps.radius + r * 0.68;
      if (dx * dx + dy * dy + dz * dz <= hr * hr) {
        res.killed = true; res.cause = 'saw'; res.reason = '';
        return res;
      }
    }

    // 7. VanishBlocks 节奏闪烁交替平台
    for (let i = 0; i < this.vanishBlocks.length; i++) {
      const vb = this.vanishBlocks[i];
      const u = ((t / vb.period) + vb.phase) % 1;
      const isSolid = u < vb.duty;
      vb.solid = isSolid;
      vb.box.disabled = !isSolid;
      const warn = isSolid && (vb.duty - u) * vb.period < 0.45;
      if (vb.paneMat) {
        if (!isSolid) {
          vb.paneMat.opacity = 0.05;
        } else if (warn) {
          vb.paneMat.opacity = 0.34 + 0.18 * Math.sin(t * 10.0);
        } else {
          vb.paneMat.opacity = 0.52;
        }
      }
      if (vb.wireMat) {
        vb.wireMat.opacity = isSolid ? (warn ? 1.0 : 0.85) : 0.18;
      }
    }

    // 8. SpringTraps 弹起视觉脉冲衰减
    for (let i = 0; i < this.springTraps.length; i++) {
      const sp = this.springTraps[i];
      if (sp.pulseT > 0) {
        sp.pulseT = Math.max(0, sp.pulseT - step);
        if (sp.mesh) sp.mesh.scale.y = 1 + sp.pulseT * 3.2;
      } else if (sp.mesh && sp.mesh.scale.y !== 1) {
        sp.mesh.scale.y = 1;
      }
    }

    return res;
  }

  hitSaveOrInvisible(ox, oy, oz, dx, dy, dz, maxDist = 36) {
    const dl = Math.hypot(dx, dy, dz);
    if (dl < 1e-6) return null;
    dx /= dl; dy /= dl; dz /= dl;
    const rh = this.raycast(ox, oy, oz, dx, dy, dz, maxDist, this._trollRay);
    const wallT = rh ? rh.t : maxDist;

    // 优先检测未被实心墙遮挡的 SaveCrystal
    let bestCrystal = null;
    let bestCT = wallT + 0.25;
    for (let i = 0; i < this.saveCrystals.length; i++) {
      const sc = this.saveCrystals[i];
      const lx = sc.pos.x - ox, ly = sc.pos.y - oy, lz = sc.pos.z - oz;
      const proj = lx * dx + ly * dy + lz * dz;
      if (proj < 0 || proj > bestCT) continue;
      const d2 = (lx * lx + ly * ly + lz * lz) - proj * proj;
      const rad = sc.radius + 0.26;
      if (d2 <= rad * rad) {
        const tHit = Math.max(0, proj - Math.sqrt(Math.max(0, rad * rad - d2)));
        if (tHit < bestCT) {
          bestCT = tHit;
          bestCrystal = sc;
        }
      }
    }
    if (bestCrystal) {
      if (bestCrystal.fake) {
        if (bestCT <= 9.5) {
          bestCrystal.tripped = true;
          if (bestCrystal.coreMat) {
            if (bestCrystal.coreMat.color) bestCrystal.coreMat.color.setHex(0xff1e3c);
            if (bestCrystal.coreMat.emissive) bestCrystal.coreMat.emissive.setHex(0xff1028);
          }
        }
        return { type: 'fake_save', cpIndex: bestCrystal.cpIndex, dist: bestCT, msg: bestCrystal.fakeMsg, pos: bestCrystal.pos };
      }
      // 整蛊会闪避的真 SAVE 水晶：第一次近距离射击瞬间横向瞬移躲开，第二枪才激活！
      if (bestCrystal.dodgeOffset && !bestCrystal.dodged && bestCT <= 6.8) {
        bestCrystal.dodged = true;
        bestCrystal.pos.x = bestCrystal.basePos.x + bestCrystal.dodgeOffset[0];
        bestCrystal.pos.y = bestCrystal.basePos.y + bestCrystal.dodgeOffset[1];
        bestCrystal.pos.z = bestCrystal.basePos.z + bestCrystal.dodgeOffset[2];
        if (bestCrystal.mesh) bestCrystal.mesh.position.set(bestCrystal.pos.x, bestCrystal.pos.y, bestCrystal.pos.z);
        return { type: 'dodge_save', cpIndex: bestCrystal.cpIndex, dist: bestCT, pos: bestCrystal.pos };
      }
      bestCrystal.savedPulse = 0.45;
      return { type: 'save', cpIndex: bestCrystal.cpIndex, dist: bestCT, msg: bestCrystal.msg, pos: bestCrystal.pos };
    }

    // 其次检测射线命中的隐形砖
    if (rh && rh.box && rh.box.fakeBlockId) {
      const fb = this.fakeBlockById.get(rh.box.fakeBlockId);
      if (fb && fb.kind === 'invisible') {
        this._revealInvisibleBlock(fb, 0.94);
        return { type: 'invisible', cpIndex: -1, id: fb.id, dist: rh.t, msg: fb.msg, pos: fb.center };
      }
    }
    return null;
  }

  resetTroll(keepRevealed = true, savedCpIndex = -1) {
    // 死亡瞬移重生时同步恢复碎裂玻璃与弹跳板冷却，杜绝 0ms 秒回后脚下缺砖或弹簧板失效
    this.restoreCrumbleTiles();
    for (let i = 0; i < this.spikeTraps.length; i++) {
      const st = this.spikeTraps[i];
      st.triggered = false;
      st.delayLeft = 0;
      st.progress = 0;
      if (st.mesh) {
        st.mesh.visible = false;
        st.mesh.position.set(st.baseMeshPos[0], st.baseMeshPos[1], st.baseMeshPos[2]);
      }
    }
    for (let i = 0; i < this.trollProjectiles.length; i++) {
      const tp = this.trollProjectiles[i];
      tp.triggered = false;
      tp.done = false;
      tp.dist = 0;
      tp.pos[0] = tp.startPos[0]; tp.pos[1] = tp.startPos[1]; tp.pos[2] = tp.startPos[2];
      if (tp.mesh) {
        tp.mesh.visible = true;
        tp.mesh.position.set(tp.startPos[0], tp.startPos[1], tp.startPos[2]);
      }
    }
    for (let i = 0; i < this.fakeBlocks.length; i++) {
      const fb = this.fakeBlocks[i];
      if (fb.kind === 'phantom') {
        fb.flickered = false;
        if (fb.paneMat) { fb.paneMat.transparent = false; fb.paneMat.opacity = 1.0; fb.paneMat.needsUpdate = true; }
        if (fb.trimMat) { fb.trimMat.transparent = false; fb.trimMat.opacity = 1.0; fb.trimMat.needsUpdate = true; }
      } else {
        if (keepRevealed && fb.revealed) {
          this._revealInvisibleBlock(fb, 0.42);
        } else {
          fb.revealed = false;
          if (fb.mesh) fb.mesh.visible = false;
          if (fb.wireMesh) fb.wireMesh.visible = false;
        }
      }
    }
    for (let i = 0; i < this.saveCrystals.length; i++) {
      const sc = this.saveCrystals[i];
      sc.tripped = false;
      sc.savedPulse = 0;
      const keepActive = keepRevealed && !sc.fake && (sc.activated || (savedCpIndex >= 0 && sc.cpIndex <= savedCpIndex && sc.cpIndex > 0));
      sc.activated = keepActive;
      if (!keepActive) {
        sc.dodged = false;
        if (sc.basePos) {
          sc.pos.x = sc.basePos.x; sc.pos.y = sc.basePos.y; sc.pos.z = sc.basePos.z;
          if (sc.mesh) sc.mesh.position.set(sc.pos.x, sc.pos.y, sc.pos.z);
        }
      }
      if (sc.mesh) sc.mesh.scale.set(1, 1, 1);
      if (sc.coreMat) {
        if (sc.coreMat.color) sc.coreMat.color.setHex(keepActive ? 0x38f8ff : 0x22ff88);
        if (sc.coreMat.emissive) sc.coreMat.emissive.setHex(keepActive ? 0x0ea5e9 : 0x0b9944);
      }
    }
    for (let i = 0; i < this.crushers.length; i++) {
      const cr = this.crushers[i];
      cr.state = 'idle';
      cr.offsetY = 0;
      cr.holdTimer = 0;
      if (cr.mesh) cr.mesh.position.y = cr.baseMeshY;
    }
  }

  build() {
    const n = this.n;
    this.grid = new Array(n * n);
    for (let i = 0; i < n * n; i++) this.grid[i] = [];
    for (const b of this.boxes) {
      const x0 = this.ci(b.sweptMinX != null ? b.sweptMinX : b.minX);
      const x1 = this.ci(b.sweptMaxX != null ? b.sweptMaxX : b.maxX);
      const z0 = this.ci(b.sweptMinZ != null ? b.sweptMinZ : b.minZ);
      const z1 = this.ci(b.sweptMaxZ != null ? b.sweptMaxZ : b.maxZ);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.grid[z * n + x].push(b);
    }
    this.marks = new Uint32Array(this.boxes.length + 1);
  }
  ci(v) { return clamp(Math.floor((v - this.min) / this.cell), 0, this.n - 1); }

  query(minX, minY, minZ, maxX, maxY, maxZ, ignoreBreakables = false) {
    const out = this.tmp; out.length = 0;
    const st = ++this.stamp, mk = this.marks, n = this.n;
    const x0 = this.ci(minX), x1 = this.ci(maxX), z0 = this.ci(minZ), z1 = this.ci(maxZ);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const list = this.grid[z * n + x];
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (b.disabled) continue;
        if (ignoreBreakables && b.breakableId) continue;
        if (mk[b.id] === st) continue; mk[b.id] = st;
        if (b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY || b.maxZ < minZ || b.minZ > maxZ) continue;
        out.push(b);
      }
    }
    return out;
  }

  // 碰撞盒(脚底中心 x,y,z；半宽 hw；高 h)是否与世界重叠
  overlapHull(x, y, z, hw, h, eps = 0.0005, ignoreBreakables = false) {
    const list = this.query(x - hw, y, z - hw, x + hw, y + h, z + hw, ignoreBreakables);
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (x - hw < b.maxX - eps && x + hw > b.minX + eps && y < b.maxY - eps && y + h > b.minY + eps && z - hw < b.maxZ - eps && z + hw > b.minZ + eps) {
        // 摆动中间角的动态门使用精确 2D 门扇线段距离判定，杜绝斜角 AABB 虚空卡人
        if (b.doorRef && typeof EnvInteract !== 'undefined' && typeof EnvInteract.closestPointOnDoorLeaf2D === 'function') {
          const d = b.doorRef;
          const s = Math.abs(Math.sin(d.angle)), c = Math.abs(Math.cos(d.angle));
          if (s > 0.16 && c > 0.16) {
            const cp = EnvInteract.closestPointOnDoorLeaf2D(d, d.angle, x, z);
            if (cp.dist >= hw + d.thickness * 0.5 - eps) continue;
          }
        }
        return b;
      }
    }
    return null;
  }

  // 非对称水平半宽碰撞盒(脚底中心 x,y,z；X半宽 hx，Z半宽 hz，高 h)，用于 M05 捉迷藏真实伪装道具碰撞
  overlapHullXZ(x, y, z, hx, hz, h, eps = 0.0005, ignoreBreakables = false) {
    const list = this.query(x - hx, y, z - hz, x + hx, y + h, z + hz, ignoreBreakables);
    const maxH = Math.max(hx, hz);
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (x - hx < b.maxX - eps && x + hx > b.minX + eps && y < b.maxY - eps && y + h > b.minY + eps && z - hz < b.maxZ - eps && z + hz > b.minZ + eps) {
        if (b.doorRef && typeof EnvInteract !== 'undefined' && typeof EnvInteract.closestPointOnDoorLeaf2D === 'function') {
          const d = b.doorRef;
          const s = Math.abs(Math.sin(d.angle)), c = Math.abs(Math.cos(d.angle));
          if (s > 0.16 && c > 0.16) {
            const cp = EnvInteract.closestPointOnDoorLeaf2D(d, d.angle, x, z);
            if (cp.dist >= maxH + d.thickness * 0.5 - eps) continue;
          }
        }
        return b;
      }
    }
    return null;
  }

  traceHullXZ(sx, sy, sz, ex, ey, ez, hx, hz, h) {
    const r = this.tr;
    r.frac = 1; r.nx = r.ny = r.nz = 0; r.startSolid = false; r.box = null; r.isSurf = false;
    const dx = ex - sx, dy = ey - sy, dz = ez - sz;
    const minX = Math.min(sx, ex) - hx, maxX = Math.max(sx, ex) + hx;
    const minY = Math.min(sy, ey), maxY = Math.max(sy, ey) + h;
    const minZ = Math.min(sz, ez) - hz, maxZ = Math.max(sz, ez) + hz;
    const list = this.query(minX, minY, minZ, maxX, maxY, maxZ);
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const t = slab(b.minX - hx, b.minY - h, b.minZ - hz, b.maxX + hx, b.maxY, b.maxZ + hz, sx, sy, sz, dx, dy, dz);
      if (t === Infinity) continue;
      let tt = t;
      if (t < 0) {
        if (S_axis < 0) { r.startSolid = true; continue; }
        const dAx = S_axis === 0 ? dx : S_axis === 1 ? dy : dz;
        const depth = -t * Math.abs(dAx);
        if (depth < 0.002) tt = 0; else { r.startSolid = true; continue; }
      }
      if (tt < r.frac) {
        r.frac = tt; r.box = b; r.isSurf = false;
        r.nx = S_axis === 0 ? S_sign : 0; r.ny = S_axis === 1 ? S_sign : 0; r.nz = S_axis === 2 ? S_sign : 0;
      }
    }
    if (this.surfs.length) {
      const hw = Math.max(hx, hz);
      const cp = this._cpOut;
      for (let si = 0; si < this.surfs.length; si++) {
        const sf = this.surfs[si];
        if (sf.maxX < minX || sf.minX > maxX || sf.maxY < minY || sf.minY > maxY || sf.maxZ < minZ || sf.minZ > maxZ) continue;
        const tris = sf.tris;
        for (let ti = 0; ti < tris.length; ti++) {
          const tri = tris[ti];
          if (tri.maxX < minX || tri.minX > maxX || tri.maxY < minY || tri.minY > maxY || tri.maxZ < minZ || tri.minZ > maxZ) continue;
          let nx = tri.nx, ny = tri.ny, nz = tri.nz, td = tri.d;
          let denom = dx * nx + dy * ny + dz * nz;
          if (sf.doubleSided && denom > 1e-7) { nx = -nx; ny = -ny; nz = -nz; td = -td; denom = -denom; }
          if (denom >= -1e-7) continue;
          const cy = ny >= 0 ? (sy + hw) : (sy + h - hw);
          const ox = sx - nx * hw;
          const oy = cy - ny * hw;
          const oz = sz - nz * hw;
          const startDist = ox * nx + oy * ny + oz * nz - td;
          if (startDist < -0.18) continue;
          const t = startDist <= 0 ? 0 : -startDist / denom;
          if (t < 0 || t >= r.frac) continue;
          const hxPt = ox + dx * t, hyPt = oy + dy * t, hzPt = oz + dz * t;
          _W5_MATH.closestPtOnTri(hxPt, hyPt, hzPt, tri.v0, tri.v1, tri.v2, cp);
          const ex2 = (hxPt - cp.x) * (hxPt - cp.x) + (hyPt - cp.y) * (hyPt - cp.y) + (hzPt - cp.z) * (hzPt - cp.z);
          if (ex2 > (hw * 0.72) * (hw * 0.72)) continue;
          r.frac = t;
          r.nx = nx; r.ny = ny; r.nz = nz;
          r.box = sf.proxyBox;
          r.isSurf = tri.isSlope;
        }
      }
    }
    return r;
  }

  unstickXZ(p, hx, hz, h, horizontalOnly = false) {
    for (let it = 0; it < 4; it++) {
      const b = this.overlapHullXZ(p.x, p.y, p.z, hx, hz, h, 0.0002);
      if (!b) {
        if (this.surfs.length) this.resolveSurfs(p, Math.max(hx, hz), h, null);
        return true;
      }
      const c = horizontalOnly
        ? [
            [(p.x + hx) - b.minX, -1, 0, 0], [b.maxX - (p.x - hx), 1, 0, 0],
            [(p.z + hz) - b.minZ, 0, 0, -1], [b.maxZ - (p.z - hz), 0, 0, 1],
          ]
        : [
            [b.maxY - p.y, 0, 1, 0],
            [(p.x + hx) - b.minX, -1, 0, 0], [b.maxX - (p.x - hx), 1, 0, 0],
            [(p.z + hz) - b.minZ, 0, 0, -1], [b.maxZ - (p.z - hz), 0, 0, 1],
            [(p.y + h) - b.minY, 0, -1, 0],
          ];
      if (!horizontalOnly) c[0][0] *= 0.7;
      let best = c[0];
      for (const k of c) if (k[0] < best[0]) best = k;
      const d = (!horizontalOnly && best === c[0] ? best[0] / 0.7 : best[0]) + 0.001;
      p.x += best[1] * d; p.y += best[2] * d; p.z += best[3] * d;
    }
    return false;
  }

  // 贴墙旋转时的水平安全微推：仅在纯水平面内推离单侧墙体且不穿墙、不出界
  nudgePropClear(p, hx, hz, h, maxNudge = 0.45, bounds = null) {
    const insideBounds = (cx, cz) => {
      if (!bounds) return true;
      return cx - hx >= bounds.minX - 1e-4 && cx + hx <= bounds.maxX + 1e-4 &&
        cz - hz >= bounds.minZ - 1e-4 && cz + hz <= bounds.maxZ + 1e-4;
    };
    if (!this.overlapHullXZ(p.x, p.y, p.z, hx, hz, h, 0.001) && insideBounds(p.x, p.z)) {
      return { ok: true, nudged: false, x: p.x, y: p.y, z: p.z };
    }
    const cand = { x: p.x, y: p.y, z: p.z };
    if (bounds) {
      if (cand.x - hx < bounds.minX) cand.x = bounds.minX + hx;
      if (cand.x + hx > bounds.maxX) cand.x = bounds.maxX - hx;
      if (cand.z - hz < bounds.minZ) cand.z = bounds.minZ + hz;
      if (cand.z + hz > bounds.maxZ) cand.z = bounds.maxZ - hz;
    }
    for (let it = 0; it < 4; it++) {
      const b = this.overlapHullXZ(cand.x, cand.y, cand.z, hx, hz, h, 0.0005);
      if (!b) break;
      const pushes = [
        [(cand.x + hx) - b.minX, -1, 0],
        [b.maxX - (cand.x - hx), 1, 0],
        [(cand.z + hz) - b.minZ, 0, -1],
        [b.maxZ - (cand.z - hz), 0, 1],
      ];
      let best = pushes[0];
      for (let i = 1; i < pushes.length; i++) if (pushes[i][0] < best[0]) best = pushes[i];
      const dist = Math.max(0, best[0]) + 0.002;
      cand.x += best[1] * dist;
      cand.z += best[2] * dist;
      if (bounds) {
        if (cand.x - hx < bounds.minX) cand.x = bounds.minX + hx;
        if (cand.x + hx > bounds.maxX) cand.x = bounds.maxX - hx;
        if (cand.z - hz < bounds.minZ) cand.z = bounds.minZ + hz;
        if (cand.z + hz > bounds.maxZ) cand.z = bounds.maxZ - hz;
      }
    }
    const disp = Math.hypot(cand.x - p.x, cand.z - p.z);
    if (disp > maxNudge + 1e-4) return { ok: false, reason: 'nudge_too_far' };
    if (!insideBounds(cand.x, cand.z)) return { ok: false, reason: 'out_of_bounds' };
    if (this.overlapHullXZ(cand.x, cand.y, cand.z, hx, hz, h, 0.0005)) return { ok: false, reason: 'still_blocked' };
    const probeY = p.y + Math.min(0.35, h * 0.5);
    if (disp > 0.01 && typeof this.clear === 'function' && !this.clear(p.x, probeY, p.z, cand.x, probeY, cand.z)) {
      return { ok: false, reason: 'wall_between' };
    }
    return { ok: true, nudged: disp > 1e-5, x: cand.x, y: cand.y, z: cand.z };
  }

  traceHull(sx, sy, sz, ex, ey, ez, hw, h) {
    const r = this.tr;
    r.frac = 1; r.nx = r.ny = r.nz = 0; r.startSolid = false; r.box = null; r.isSurf = false;
    const dx = ex - sx, dy = ey - sy, dz = ez - sz;
    const minX = Math.min(sx, ex) - hw, maxX = Math.max(sx, ex) + hw;
    const minY = Math.min(sy, ey), maxY = Math.max(sy, ey) + h;
    const minZ = Math.min(sz, ez) - hw, maxZ = Math.max(sz, ez) + hw;
    const list = this.query(minX, minY, minZ, maxX, maxY, maxZ);
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const t = slab(b.minX - hw, b.minY - h, b.minZ - hw, b.maxX + hw, b.maxY, b.maxZ + hw, sx, sy, sz, dx, dy, dz);
      if (t === Infinity) continue;
      let tt = t;
      if (t < 0) {
        if (S_axis < 0) { r.startSolid = true; continue; }
        const dAx = S_axis === 0 ? dx : S_axis === 1 ? dy : dz;
        const depth = -t * Math.abs(dAx);
        if (depth < 0.002) tt = 0; else { r.startSolid = true; continue; }
      }
      if (tt < r.frac) {
        r.frac = tt; r.box = b; r.isSurf = false;
        r.nx = S_axis === 0 ? S_sign : 0; r.ny = S_axis === 1 ? S_sign : 0; r.nz = S_axis === 2 ? S_sign : 0;
      }
    }

    // SurfPrism 三角斜面扫掠（防高速滑翔穿模并支持原生 slideMove 沿任意法线贴坡滑行）
    if (this.surfs.length) {
      const cp = this._cpOut;
      const moveLen = Math.hypot(dx, dy, dz);
      for (let si = 0; si < this.surfs.length; si++) {
        const sf = this.surfs[si];
        if (sf.maxX < minX || sf.minX > maxX || sf.maxY < minY || sf.minY > maxY || sf.maxZ < minZ || sf.minZ > maxZ) continue;
        const tris = sf.tris;
        for (let ti = 0; ti < tris.length; ti++) {
          const tri = tris[ti];
          if (tri.maxX < minX || tri.minX > maxX || tri.maxY < minY || tri.minY > maxY || tri.maxZ < minZ || tri.minZ > maxZ) continue;
          let nx = tri.nx, ny = tri.ny, nz = tri.nz, td = tri.d;
          let denom = dx * nx + dy * ny + dz * nz;
          if (sf.doubleSided && denom > 1e-7) { nx = -nx; ny = -ny; nz = -nz; td = -td; denom = -denom; }
          if (denom >= -1e-7) continue;
          const cy = ny >= 0 ? (sy + hw) : (sy + h - hw);
          const ox = sx - nx * hw;
          const oy = cy - ny * hw;
          const oz = sz - nz * hw;
          const startDist = ox * nx + oy * ny + oz * nz - td;
          if (startDist < -0.18) continue;
          const t = startDist <= 0 ? 0 : -startDist / denom;
          if (t < 0 || t >= r.frac) continue;
          const hx = ox + dx * t, hy = oy + dy * t, hz = oz + dz * t;
          _W5_MATH.closestPtOnTri(hx, hy, hz, tri.v0, tri.v1, tri.v2, cp);
          const ex2 = (hx - cp.x) * (hx - cp.x) + (hy - cp.y) * (hy - cp.y) + (hz - cp.z) * (hz - cp.z);
          if (ex2 > (hw * 0.72) * (hw * 0.72)) continue;
          r.frac = t;
          r.nx = nx; r.ny = ny; r.nz = nz;
          r.box = sf.proxyBox;
          r.isSurf = tri.isSlope;
        }
      }
    }
    return r;
  }

  // 把卡进几何体的碰撞盒推出来
  unstick(p, hw, h) {
    for (let it = 0; it < 4; it++) {
      const b = this.overlapHull(p.x, p.y, p.z, hw, h, 0.0002);
      if (!b) {
        if (this.surfs.length) this.resolveSurfs(p, hw, h, null);
        return true;
      }
      const c = [
        [b.maxY - p.y, 0, 1, 0],
        [(p.x + hw) - b.minX, -1, 0, 0], [b.maxX - (p.x - hw), 1, 0, 0],
        [(p.z + hw) - b.minZ, 0, 0, -1], [b.maxZ - (p.z - hw), 0, 0, 1],
        [(p.y + h) - b.minY, 0, -1, 0],
      ];
      c[0][0] *= 0.7; // 优先向上（站到台阶/箱子上）
      let best = c[0];
      for (const k of c) if (k[0] < best[0]) best = k;
      const d = (best === c[0] ? best[0] / 0.7 : best[0]) + 0.001;
      p.x += best[1] * d; p.y += best[2] * d; p.z += best[3] * d;
    }
    return false;
  }

  // 射线：返回最近命中 {t,nx,ny,nz,box,breakableId,isSurf}；skipRamp 用于烘焙/贴花
  raycast(ox, oy, oz, dx, dy, dz, maxDist, out, skipRamp) {
    const r = out || this.rh;
    r.box = null; r.hitMaterial = null; r.breakableId = null; r.doorId = null; r.propId = null; r.isSurf = false;
    const cell = this.cell, n = this.n, min = this.min;
    const st = ++this.stamp, mk = this.marks;
    let cx = this.ci(ox), cz = this.ci(oz);
    const stepX = dx > 0 ? 1 : -1, stepZ = dz > 0 ? 1 : -1;
    let tMaxX = dx !== 0 ? ((cx + (dx > 0 ? 1 : 0)) * cell + min - ox) / dx : Infinity;
    let tMaxZ = dz !== 0 ? ((cz + (dz > 0 ? 1 : 0)) * cell + min - oz) / dz : Infinity;
    const tDX = dx !== 0 ? cell / Math.abs(dx) : Infinity, tDZ = dz !== 0 ? cell / Math.abs(dz) : Infinity;
    let best = maxDist, ba = 0, bs = 0, bb = null;
    let hitNx = 0, hitNy = 0, hitNz = 0, hitCustomNormal = false;

    for (let it = 0; it < 256; it++) {
      const list = this.grid[cz * n + cx];
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (b.disabled) continue;
        if (mk[b.id] === st) continue; mk[b.id] = st;
        if (skipRamp && b.ramp) continue;
        const t = slab(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, ox, oy, oz, dx, dy, dz);
        if (t >= 0 && t < best) { best = t; ba = S_axis; bs = S_sign; bb = b; }
      }
      const tNext = Math.min(tMaxX, tMaxZ);
      if (best <= tNext || tNext >= maxDist) break;
      if (tMaxX < tMaxZ) { cx += stepX; tMaxX += tDX; if (cx < 0 || cx >= n) break; }
      else { cz += stepZ; tMaxZ += tDZ; if (cz < 0 || cz >= n) break; }
    }

    // 同时检测 SurfPrism 斜面三角形（skipRamp 时跳过，避免烘焙 AO 重复遮蔽）
    if (!skipRamp && this.surfs.length) {
      for (let si = 0; si < this.surfs.length; si++) {
        const sf = this.surfs[si];
        const bt = slab(sf.minX - 0.01, sf.minY - 0.01, sf.minZ - 0.01, sf.maxX + 0.01, sf.maxY + 0.01, sf.maxZ + 0.01, ox, oy, oz, dx, dy, dz);
        if (bt === Infinity || bt >= best) continue;
        const tris = sf.tris;
        for (let ti = 0; ti < tris.length; ti++) {
          const tri = tris[ti];
          const t = _W5_MATH.rayTri(ox, oy, oz, dx, dy, dz, tri, sf.doubleSided);
          if (t >= 0 && t < best) {
            best = t;
            bb = sf.proxyBox;
            hitCustomNormal = true;
            const flip = sf.doubleSided && (dx * tri.nx + dy * tri.ny + dz * tri.nz > 0) ? -1 : 1;
            hitNx = tri.nx * flip; hitNy = tri.ny * flip; hitNz = tri.nz * flip;
          }
        }
      }
    }

    if (!bb) return null;
    r.t = best; r.box = bb;
    if (hitCustomNormal) {
      r.nx = hitNx; r.ny = hitNy; r.nz = hitNz;
    } else {
      r.nx = ba === 0 ? bs : 0; r.ny = ba === 1 ? bs : 0; r.nz = ba === 2 ? bs : 0;
    }
    r.hitMaterial = bb.mat === 'glass' ? 'glass' : (MATS[bb.mat]?.fx || 'stone');
    r.breakableId = bb.breakableId || null;
    r.doorId = bb.doorId || null;
    r.propId = bb.propId || null;
    r.isSurf = !!bb.isSurf;
    return r;
  }

  // 两点之间是否通视
  clear(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const L = Math.hypot(dx, dy, dz);
    if (L < 1e-4) return true;
    return !this.raycast(ax, ay, az, dx / L, dy / L, dz / L, L - 0.01, this._clr || (this._clr = {}));
  }

  // 射线穿出盒子的距离
  exitT(b, ox, oy, oz, dx, dy, dz) {
    if (!b || b.isSurf) return 0.25;
    const t = slab(b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ, ox, oy, oz, dx, dy, dz);
    if (t === Infinity) return 0;
    return S_exit;
  }

  pointSolid(x, y, z, skipRamp, eps = 0.0005) {
    const list = this.grid[this.ci(z) * this.n + this.ci(x)];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.disabled) continue;
      if (skipRamp && b.ramp) continue;
      if (x > b.minX + eps && x < b.maxX - eps && y > b.minY + eps && y < b.maxY - eps && z > b.minZ + eps && z < b.maxZ - eps) return b;
    }
    return null;
  }

  // (x,z) 处、高度不超过 maxY 的最高表面
  surfaceTop(x, z, maxY, ignoreBreakables = false) {
    const list = this.grid[this.ci(z) * this.n + this.ci(x)];
    let best = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.disabled) continue;
      if (ignoreBreakables && (b.breakableId || b.doorId || b.isCoverProp)) continue;
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && b.maxY <= maxY + 1e-4 && b.maxY > best) best = b.maxY;
    }
    return best;
  }

  // (x,z) 处全部独立可行走楼层高度（供 NavGrid 3.0 多层导航图发现上下楼板）
  allSurfaceTops(x, z, out = [], ignoreBreakables = true) {
    out.length = 0;
    const list = this.grid[this.ci(z) * this.n + this.ci(x)];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.disabled) continue;
      if (ignoreBreakables && (b.breakableId || b.doorId || b.isCoverProp)) continue;
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      const top = b.maxY;
      // 去重：距离小于 0.15m 的高度合并取最高
      let merged = false;
      for (let j = 0; j < out.length; j++) {
        if (Math.abs(out[j] - top) < 0.15) {
          if (top > out[j]) out[j] = top;
          merged = true;
          break;
        }
      }
      if (!merged) out.push(top);
    }
    if (out.length > 1) out.sort((a, b) => a - b);
    return out;
  }
}
