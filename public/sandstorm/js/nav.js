'use strict';
// ======================================================================
//  nav.js —— NavGrid 3.0 多层立体 3D 导航图（最多 3 层楼板/格）
//            · 楼梯/坡道连通 + 攀爬梯双边 + 单向高台跳落边 + 弹跳板抛物线边
//            · 可破坏玻璃/通风口通行边 + 火焰绕行 A* + 3 射线防卡角拉绳平滑
// ======================================================================
const _NAV3_HELPER = (() => {
  function normPt(p) {
    if (!p) return null;
    if (Array.isArray(p)) return { x: Number(p[0]) || 0, y: Number(p[1]) || 0, z: Number(p[2]) || 0 };
    if (typeof p.x === 'number' && typeof p.z === 'number') {
      return { x: p.x, y: Number.isFinite(p.y) ? p.y : 0, z: p.z };
    }
    return null;
  }

  function simulatePadLanding(world, pad) {
    const grav = typeof PHYS !== 'undefined' ? PHYS.gravity : 20.32;
    const hw = typeof PHYS !== 'undefined' ? PHYS.hullHalf : 0.4064;
    const h = typeof PHYS !== 'undefined' ? PHYS.standH : 1.8288;
    let x = pad.center.x, y = pad.maxY + 0.15, z = pad.center.z;
    let vx = pad.impulse[0], vy = pad.impulse[1], vz = pad.impulse[2];
    const dt = 0.04;
    for (let step = 0; step < 90; step++) {
      vy -= grav * dt;
      const nx = x + vx * dt, ny = y + vy * dt, nz = z + vz * dt;
      const tr = world.traceHull(x, y, z, nx, ny, nz, hw, h);
      if (tr.frac < 1) {
        x += (nx - x) * tr.frac;
        y += (ny - y) * tr.frac;
        z += (nz - z) * tr.frac;
        if (tr.ny > 0.65) return { x, y, z };
        const dot = vx * tr.nx + vy * tr.ny + vz * tr.nz;
        if (dot < 0) { vx -= tr.nx * dot; vy -= tr.ny * dot; vz -= tr.nz * dot; }
      } else {
        x = nx; y = ny; z = nz;
      }
      if (y < -20) break;
    }
    return { x, y, z };
  }

  return { normPt, simulatePadLanding };
})();

class NavGrid {
  constructor(world, min = -48, size = 96, cs = 0.5) {
    this.world = world; this.cs = cs; this.min = min; this.n = Math.round(size / cs);
    this.MAX_LAYERS = 3;
    const N = this.n * this.n;
    const M = N * this.MAX_LAYERS;
    this.N = N;
    this.M = M;
    // 兼容旧版单层数组（自动与第 0 层同步）
    this.h = new Float32Array(N).fill(NaN);
    this.edges = new Uint8Array(N);
    // NavGrid 3.0 多层存储：nodeId = cell * 3 + layer
    this.nodeY = new Float32Array(M).fill(NaN);
    this.layerCount = new Uint8Array(N);
    this.edges8 = new Uint32Array(M);
    this.nodeBreakable = new Array(M).fill(null);
    this.specialLinks = new Map();
    this.walkList = [];
    // STEP 严格低于 PHYS.stepHeight (0.4572m)，杜绝台阶/边沿反复卡跳
    this.STEP = 0.45; this.DROP = 1.3; this.HIGH_DROP = 7.2; this.R = 0.42;
    this.DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    // A* 工作区（覆盖全部 3 层节点）
    this.g = new Float32Array(M);
    this.came = new Int32Array(M);
    this.cameLink = new Array(M).fill(null);
    this.seen = new Uint32Array(M);
    this.closed = new Uint32Array(M);
    this.gen = 1;
    this.heap = new Int32Array(M);
    this.fk = new Float32Array(M);
  }

  wx(c) { return this.min + (c % this.n + 0.5) * this.cs; }
  wz(c) { return this.min + (Math.floor(c / this.n) + 0.5) * this.cs; }
  nodeCell(id) { return (id / this.MAX_LAYERS) | 0; }
  nodeX(id) { return this.wx((id / this.MAX_LAYERS) | 0); }
  nodeZ(id) { return this.wz((id / this.MAX_LAYERS) | 0); }

  cellOf(x, z) {
    const cx = Math.floor((x - this.min) / this.cs), cz = Math.floor((z - this.min) / this.cs);
    if (cx < 0 || cz < 0 || cx >= this.n || cz >= this.n) return -1;
    return cz * this.n + cx;
  }

  // 检测某 (x,y,z) 净空；若仅被可破坏玻璃/通风口阻挡，则返回其 breakableId 以建立破障通行节点
  _probeWalkable(x, y, z) {
    const hit = this.world.overlapHull(x, y + 0.46, z, this.R, PHYS.standH - 0.5, 0.0005, false);
    if (!hit) return { ok: true, breakableId: null };
    if (hit.breakableId) {
      const solidHit = this.world.overlapHull(x, y + 0.46, z, this.R, PHYS.standH - 0.5, 0.0005, true);
      if (!solidHit) return { ok: true, breakableId: hit.breakableId };
    }
    return { ok: false, breakableId: null };
  }

  walkable(x, y, z) {
    return this._probeWalkable(x, y, z).ok;
  }

  _findLayer(c, y, tol = 0.85) {
    const L = this.MAX_LAYERS;
    const cnt = this.layerCount[c];
    const base = c * L;
    let best = -1, bd = tol;
    for (let l = 0; l < cnt; l++) {
      const d = Math.abs(this.nodeY[base + l] - y);
      if (d < bd) { bd = d; best = base + l; }
    }
    return best;
  }

  _addNode(c, y, breakableId) {
    const existing = this._findLayer(c, y, 0.85);
    if (existing >= 0) return -1;
    const cnt = this.layerCount[c];
    if (cnt >= this.MAX_LAYERS) return -1;
    const id = c * this.MAX_LAYERS + cnt;
    this.layerCount[c] = cnt + 1;
    this.nodeY[id] = y;
    this.nodeBreakable[id] = breakableId || null;
    if (cnt === 0) this.h[c] = y;
    return id;
  }

  _addSpecialLink(fromId, link) {
    if (fromId < 0 || link.to < 0 || fromId === link.to) return;
    let list = this.specialLinks.get(fromId);
    if (!list) { list = []; this.specialLinks.set(fromId, list); }
    for (let i = 0; i < list.length; i++) {
      if (list[i].to === link.to && list[i].type === link.type) return;
    }
    list.push(link);
  }

  _collectSeeds(firstArg, mapArg) {
    const seeds = [];
    const pushSeed = (p) => {
      const pt = _NAV3_HELPER.normPt(p);
      if (pt) seeds.push(pt);
    };
    if (Array.isArray(firstArg)) {
      for (const s of firstArg) pushSeed(s);
    } else if (firstArg && typeof firstArg.query === 'function') {
      this.world = firstArg;
    }
    const map = mapArg || (!Array.isArray(firstArg) && firstArg && !firstArg.query ? firstArg : null);
    if (map) {
      if (map.spawns) {
        for (const k of ['CT', 'T', 'DM']) {
          if (Array.isArray(map.spawns[k])) for (const p of map.spawns[k]) pushSeed(p);
        }
      }
      if (map.points) for (const p of Object.values(map.points)) pushSeed(p);
      if (Array.isArray(map.zombieHoldSpots)) for (const s of map.zombieHoldSpots) pushSeed(s && s.pos ? s.pos : s);
      if (Array.isArray(map.supplyDropSpots)) for (const p of map.supplyDropSpots) pushSeed(p);
      if (Array.isArray(map.parkourCheckpoints)) for (const cp of map.parkourCheckpoints) pushSeed(cp && cp.pos ? cp.pos : cp);
      if (map.holds) {
        for (const arr of Object.values(map.holds)) {
          if (Array.isArray(arr)) for (const h of arr) pushSeed(h && h.pos ? h.pos : h);
        }
      }
    }
    // 自动从世界机关（梯子上下口、跳板与落点、可碎玻璃/通风口两侧）补齐多层种子，保证 2F/地下层 100% 连通
    const w = this.world;
    if (w && Array.isArray(w.ladders)) {
      for (const l of w.ladders) {
        pushSeed({ x: l.cx + l.nx * 0.75, y: l.bottomY, z: l.cz + l.nz * 0.75 });
        pushSeed({ x: l.cx + l.nx * 0.75, y: l.topY, z: l.cz + l.nz * 0.75 });
        pushSeed({ x: l.cx - l.nx * 0.85, y: l.topY, z: l.cz - l.nz * 0.85 });
      }
    }
    if (w && Array.isArray(w.jumpPads)) {
      for (const pad of w.jumpPads) {
        pushSeed({ x: pad.center.x, y: pad.minY, z: pad.center.z });
        if (pad.target) pushSeed(pad.target);
        else pushSeed(_NAV3_HELPER.simulatePadLanding(w, pad));
      }
    }
    if (w && Array.isArray(w.breakables)) {
      for (const br of w.breakables) {
        const sx = br.maxX - br.minX, sz = br.maxZ - br.minZ;
        if (sx < sz) {
          pushSeed({ x: br.minX - 0.7, y: br.minY, z: br.center.z });
          pushSeed({ x: br.maxX + 0.7, y: br.minY, z: br.center.z });
        } else {
          pushSeed({ x: br.center.x, y: br.minY, z: br.minZ - 0.7 });
          pushSeed({ x: br.center.x, y: br.minY, z: br.maxZ + 0.7 });
        }
      }
    }
    return seeds;
  }

  build(seedsOrWorld, maybeMap) {
    const n = this.n, L = this.MAX_LAYERS;
    this.h.fill(NaN);
    this.edges.fill(0);
    this.nodeY.fill(NaN);
    this.layerCount.fill(0);
    this.edges8.fill(0);
    this.nodeBreakable.fill(null);
    this.specialLinks.clear();
    this.walkList.length = 0;

    const seeds = this._collectSeeds(seedsOrWorld, maybeMap);
    const w = this.world;
    const nodeY = this.nodeY;
    const q = new Int32Array(this.M);
    let qh = 0, qt = 0;
    const topsBuf = [];

    // 1. 种子入队（同时支持传入精确楼层高度）
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i];
      const c = this.cellOf(s.x, s.z);
      if (c < 0) continue;
      const wx = this.wx(c), wz = this.wz(c);
      const y = w.surfaceTop(wx, wz, s.y + this.STEP, true);
      if (!isFinite(y) || Math.abs(y - s.y) > 2.0) continue;
      const pr = this._probeWalkable(wx, y, wz);
      if (!pr.ok) continue;
      const id = this._addNode(c, y, pr.breakableId);
      if (id >= 0) q[qt++] = id;
    }

    // 2. 多层 3D BFS 泛洪发现全部楼层可行走表面（含通过可破坏玻璃/通风口连通的暗道）
    const useMultiTop = typeof w.allSurfaceTops === 'function';
    while (qh < qt) {
      const u = q[qh++];
      const c = (u / L) | 0;
      const y = nodeY[u];
      const cx = c % n, cz = (c / n) | 0;
      for (let k = 0; k < 4; k++) {
        const nx = cx + this.DIRS[k][0], nz = cz + this.DIRS[k][1];
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const nc = nz * n + nx;
        const x = this.wx(nc), z = this.wz(nc);

        if (useMultiTop) {
          w.allSurfaceTops(x, z, topsBuf, true);
          for (let ti = 0; ti < topsBuf.length; ti++) {
            const ny = topsBuf[ti];
            const dy = ny - y;
            if (dy > this.STEP || dy < -this.DROP) continue;
            if (this._findLayer(nc, ny, 0.85) >= 0) continue;
            const pr = this._probeWalkable(x, ny, z);
            if (!pr.ok) continue;
            if (dy < -this.STEP && w.overlapHull(x, y + 0.05, z, this.R, PHYS.standH - 0.1, 0.0005, true)) continue;
            const nid = this._addNode(nc, ny, pr.breakableId);
            if (nid >= 0) q[qt++] = nid;
          }
        } else {
          const ny = w.surfaceTop(x, z, y + this.STEP, true);
          if (!isFinite(ny)) continue;
          const dy = ny - y;
          if (dy > this.STEP || dy < -this.DROP) continue;
          if (this._findLayer(nc, ny, 0.85) >= 0) continue;
          const pr = this._probeWalkable(x, ny, z);
          if (!pr.ok) continue;
          if (dy < -this.STEP && w.overlapHull(x, y + 0.05, z, this.R, PHYS.standH - 0.1, 0.0005, true)) continue;
          const nid = this._addNode(nc, ny, pr.breakableId);
          if (nid >= 0) q[qt++] = nid;
        }
      }
    }

    // 3. 按高度从小到大整理每格层序，保持 h[c] = 最低可行走层（兼容旧代码）
    for (let c = 0; c < this.N; c++) {
      const cnt = this.layerCount[c];
      if (cnt > 1) {
        const base = c * L;
        for (let i = 0; i < cnt - 1; i++) {
          for (let j = i + 1; j < cnt; j++) {
            if (nodeY[base + j] < nodeY[base + i]) {
              const ty = nodeY[base + i]; nodeY[base + i] = nodeY[base + j]; nodeY[base + j] = ty;
              const tb = this.nodeBreakable[base + i]; this.nodeBreakable[base + i] = this.nodeBreakable[base + j]; this.nodeBreakable[base + j] = tb;
            }
          }
        }
      }
      if (cnt > 0) this.h[c] = nodeY[c * L];
    }

    // 4. 构建 8 方向行走/台阶边 + 单向高台跳落边 (type: 'drop')
    for (let c = 0; c < this.N; c++) {
      const cnt = this.layerCount[c];
      if (!cnt) continue;
      const cx = c % n, cz = (c / n) | 0;
      const base = c * L;
      for (let l = 0; l < cnt; l++) {
        const u = base + l;
        const y = nodeY[u];
        this.walkList.push(u);
        let packed = 0;
        let mask0 = 0;

        for (let k = 0; k < 8; k++) {
          const dx = this.DIRS[k][0], dz = this.DIRS[k][1];
          const nx = cx + dx, nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
          const nc = nz * n + nx;
          const ncnt = this.layerCount[nc];
          if (!ncnt) continue;

          // 在邻格寻找满足 [-DROP, STEP] 的最近层
          let bestL = -1, bestAbs = Infinity;
          const nbase = nc * L;
          for (let nl = 0; nl < ncnt; nl++) {
            const dy = nodeY[nbase + nl] - y;
            if (dy > this.STEP || dy < -this.DROP) continue;
            const ady = Math.abs(dy);
            if (ady < bestAbs) { bestAbs = ady; bestL = nl; }
          }
          if (bestL >= 0) {
            const dy = nodeY[nbase + bestL] - y;
            if (k >= 4) {
              // 对角切角校验：两个正交邻格必须均有与 y 接近的可行走层
              const ca = cz * n + nx, cb = nz * n + cx;
              const la = this._findLayer(ca, y, this.STEP + 0.01);
              const lb = this._findLayer(cb, y, this.STEP + 0.01);
              if (la < 0 || lb < 0 || dy < -this.STEP) continue;
            }
            packed |= ((bestL + 1) & 7) << (k * 3);
            if (l === 0 && bestL === 0) mask0 |= 1 << k;
          } else if (k < 4) {
            // 无常规步进层：检查单向高台跳落边（1.3m < drop <= 7.2m）
            for (let step = 1; step <= 2; step++) {
              const lx = cx + dx * step, lz = cz + dz * step;
              if (lx < 0 || lz < 0 || lx >= n || lz >= n) break;
              const lc = lz * n + lx;
              const lcnt = this.layerCount[lc];
              let dropTarget = -1, dropBestY = -Infinity;
              for (let nl = 0; nl < lcnt; nl++) {
                const ny = nodeY[lc * L + nl];
                const drop = y - ny;
                if (drop > this.DROP && drop <= this.HIGH_DROP && ny > dropBestY) {
                  dropBestY = ny;
                  dropTarget = lc * L + nl;
                }
              }
              if (dropTarget >= 0) {
                const tx = this.wx(lc), tz = this.wz(lc);
                const mx = (this.wx(c) + tx) * 0.5, mz = (this.wz(c) + tz) * 0.5;
                if (!w.overlapHull(mx, y + 0.46, mz, this.R, PHYS.standH - 0.5, 0.0005, false)
                  && !w.overlapHull(tx, y + 0.05, tz, this.R, PHYS.standH - 0.1, 0.0005, false)) {
                  this._addSpecialLink(u, { to: dropTarget, type: 'drop', cost: 2.2 + (y - dropBestY) * 0.35 });
                }
                break;
              }
            }
          }
        }
        this.edges8[u] = packed;
        if (l === 0) this.edges[c] = mask0;
      }
    }

    // 5. 攀爬梯双边连接 (type: 'ladder')
    if (w && Array.isArray(w.ladders)) {
      for (let i = 0; i < w.ladders.length; i++) {
        const lad = w.ladders[i];
        const bx = lad.cx + lad.nx * 0.72, bz = lad.cz + lad.nz * 0.72;
        const botNode = this.nearest(bx, lad.bottomY, bz, 2.5, 1.2);
        // 梯子顶部可能在梯面正前方或梯顶背后翻上平台
        let topNode = this.nearest(lad.cx - lad.nx * 0.85, lad.topY, lad.cz - lad.nz * 0.85, 2.4, 1.2);
        if (topNode < 0) topNode = this.nearest(bx, lad.topY, bz, 2.6, 1.2);
        if (botNode >= 0 && topNode >= 0 && botNode !== topNode) {
          const climbH = Math.max(1, lad.topY - lad.bottomY);
          this._addSpecialLink(botNode, { to: topNode, type: 'ladder', dir: 'up', ladder: lad, cost: climbH * 1.55 + 1.8 });
          this._addSpecialLink(topNode, { to: botNode, type: 'ladder', dir: 'down', ladder: lad, cost: climbH * 1.35 + 1.8 });
        }
      }
    }

    // 6. 气流弹跳板抛物线单向连接 (type: 'jumppad')
    if (w && Array.isArray(w.jumpPads)) {
      for (let i = 0; i < w.jumpPads.length; i++) {
        const pad = w.jumpPads[i];
        const padNode = this.nearest(pad.center.x, pad.minY, pad.center.z, 2.2, 1.2);
        const landPt = pad.target
          ? { x: pad.target[0], y: pad.target[1], z: pad.target[2] }
          : _NAV3_HELPER.simulatePadLanding(w, pad);
        const landNode = this.nearest(landPt.x, landPt.y, landPt.z, 3.2, 2.0);
        if (padNode >= 0 && landNode >= 0 && padNode !== landNode) {
          this._addSpecialLink(padNode, { to: landNode, type: 'jumppad', jumpPad: pad, cost: 2.6 });
        }
      }
    }
  }

  nearest(x, y, z, maxHoriz = 6.0, maxVertOverride = null) {
    if (x != null && typeof x === 'object') {
      const pt = _NAV3_HELPER.normPt(x);
      if (!pt) return -1;
      maxHoriz = typeof y === 'number' ? y : 6.0;
      maxVertOverride = typeof z === 'number' ? z : null;
      x = pt.x; y = pt.y; z = pt.z;
    }
    const L = this.MAX_LAYERS;
    const c0 = this.cellOf(x, z);
    const vTol1 = maxVertOverride != null ? maxVertOverride : 1.4;
    if (c0 >= 0 && this.layerCount[c0] > 0) {
      let best = -1, bd = vTol1;
      const cnt = this.layerCount[c0], base = c0 * L;
      for (let l = 0; l < cnt; l++) {
        const dyy = Math.abs(this.nodeY[base + l] - y);
        if (dyy < bd) { bd = dyy; best = base + l; }
      }
      if (best >= 0) return best;
    }
    const n = this.n, cx = Math.floor((x - this.min) / this.cs), cz = Math.floor((z - this.min) / this.cs);
    const maxR1 = Math.min(8, Math.max(1, Math.ceil(maxHoriz / this.cs)));
    let best = -1, bd = Infinity;
    for (let r = 1; r <= maxR1; r++) {
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const ax = cx + dx, az = cz + dz;
        if (ax < 0 || az < 0 || ax >= n || az >= n) continue;
        const c = az * n + ax, cnt = this.layerCount[c];
        if (!cnt) continue;
        const base = c * L;
        for (let l = 0; l < cnt; l++) {
          const dyy = Math.abs(this.nodeY[base + l] - y);
          if (dyy > vTol1) continue;
          const d = dx * dx + dz * dz + dyy * dyy * 4;
          if (d < bd) { bd = d; best = base + l; }
        }
      }
      if (best >= 0) return best;
    }
    if (maxVertOverride != null) return -1;

    // 第二轮回退：放宽垂直容差至 4.5m（兼容高箱/集装箱顶与火星 0.48g 高跳目标）
    if (c0 >= 0 && this.layerCount[c0] > 0) {
      let b2 = -1, d2 = 4.5;
      const cnt = this.layerCount[c0], base = c0 * L;
      for (let l = 0; l < cnt; l++) {
        const dyy = Math.abs(this.nodeY[base + l] - y);
        if (dyy <= d2) { d2 = dyy; b2 = base + l; }
      }
      if (b2 >= 0) return b2;
    }
    best = -1; bd = Infinity;
    for (let r = 1; r <= 12; r++) {
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const ax = cx + dx, az = cz + dz;
        if (ax < 0 || az < 0 || ax >= n || az >= n) continue;
        const c = az * n + ax, cnt = this.layerCount[c];
        if (!cnt) continue;
        const base = c * L;
        for (let l = 0; l < cnt; l++) {
          const dyy = Math.abs(this.nodeY[base + l] - y);
          if (dyy > 4.5) continue;
          const d = dx * dx + dz * dz + dyy * dyy * 2;
          if (d < bd) { bd = d; best = base + l; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  // 支持可选 refY：未提供 refY 时返回第 0 层（100% 兼容旧代码）；提供 refY 时匹配最近楼层
  heightAt(x, z, refY) {
    const c = this.cellOf(x, z);
    if (c < 0) return NaN;
    const cnt = this.layerCount[c];
    if (!cnt) return NaN;
    const base = c * this.MAX_LAYERS;
    if (refY == null || !Number.isFinite(refY) || cnt === 1) return this.nodeY[base];
    let best = this.nodeY[base], bd = Math.abs(best - refY);
    for (let l = 1; l < cnt; l++) {
      const yy = this.nodeY[base + l];
      const d = Math.abs(yy - refY);
      if (d < bd) { bd = d; best = yy; }
    }
    return best;
  }

  _normalizeHazards(hazards) {
    if (!hazards || !hazards.length) return null;
    const out = [];
    for (let i = 0; i < hazards.length; i++) {
      const f = hazards[i];
      if (!f || f.active === false) continue;
      const hx = f.pos ? f.pos.x : f.x;
      const hz = f.pos ? f.pos.z : f.z;
      const hy = f.pos ? f.pos.y : f.y;
      if (!Number.isFinite(hx) || !Number.isFinite(hz)) continue;
      const lim = (Number.isFinite(f.lim) ? f.lim : ((Number.isFinite(f.r) ? f.r : 3.3) + 0.8));
      out.push({ x: hx, z: hz, y: Number.isFinite(hy) ? hy : NaN, lim, lim2: lim * lim });
    }
    return out.length ? out : null;
  }

  _isBreakableIntact(id) {
    if (!id || !this.world || !this.world.breakableById) return false;
    const br = this.world.breakableById.get(id);
    return !!(br && !br.broken);
  }

  // hazards 可选：[{ x, z, r }] 或 g.fires 项数组；支持 Vector3 或 [x,y,z] 坐标
  findPath(from, to, hazards = null, maxExpand = 40000) {
    if (typeof hazards === 'number') { maxExpand = hazards; hazards = null; }
    const fp = _NAV3_HELPER.normPt(from), tp = _NAV3_HELPER.normPt(to);
    if (!fp || !tp) return null;
    const s = this.nearest(fp.x, fp.y, fp.z), t = this.nearest(tp.x, tp.y, tp.z);
    if (s < 0 || t < 0) return null;
    if (s === t) return [new THREE.Vector3(tp.x, this.nodeY[t], tp.z)];

    const hzList = this._normalizeHazards(hazards);
    const n = this.n, L = this.MAX_LAYERS, nodeY = this.nodeY, gen = ++this.gen, min = this.min, cs = this.cs;
    const g = this.g, came = this.came, cameLink = this.cameLink, seen = this.seen, closed = this.closed;
    const heap = this.heap, fk = this.fk, edges8 = this.edges8, nodeBr = this.nodeBreakable;
    const tCell = (t / L) | 0, tx = tCell % n, tz = (tCell / n) | 0, ty = nodeY[t];

    const H = (id) => {
      const c = (id / L) | 0;
      const dx = Math.abs(c % n - tx), dz = Math.abs(((c / n) | 0) - tz);
      return (dx + dz) + (1.4142 - 2) * Math.min(dx, dz) + Math.abs(nodeY[id] - ty) * 0.6;
    };

    let hs = 0;
    const push = (id, f) => {
      let i = hs++; heap[i] = id; fk[i] = f;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (fk[p] <= fk[i]) break;
        const tc = heap[p], tf = fk[p]; heap[p] = heap[i]; fk[p] = fk[i]; heap[i] = tc; fk[i] = tf; i = p;
      }
    };
    const pop = () => {
      const top = heap[0]; hs--;
      if (hs > 0) {
        heap[0] = heap[hs]; fk[0] = fk[hs]; let i = 0;
        for (;;) {
          const l = i * 2 + 1, r = l + 1; let m = i;
          if (l < hs && fk[l] < fk[m]) m = l;
          if (r < hs && fk[r] < fk[m]) m = r;
          if (m === i) break;
          const tc = heap[m], tf = fk[m]; heap[m] = heap[i]; fk[m] = fk[i]; heap[i] = tc; fk[i] = tf; i = m;
        }
      }
      return top;
    };

    const evalHazardCost = (nx, nz, nwy) => {
      if (!hzList) return 0;
      let extra = 0;
      const nwx = min + (nx + 0.5) * cs;
      const nwz = min + (nz + 0.5) * cs;
      for (let hi = 0; hi < hzList.length; hi++) {
        const hz = hzList[hi];
        if (!isNaN(hz.y) && Math.abs(nwy - hz.y) > 2.2) continue;
        const ddx = nwx - hz.x, ddz = nwz - hz.z;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < hz.lim2) {
          const ratio = 1 - Math.sqrt(d2) / hz.lim;
          extra += 45 + 35 * ratio;
        }
      }
      return extra;
    };

    g[s] = 0; seen[s] = gen; came[s] = -1; cameLink[s] = null; push(s, H(s));
    let found = false, it = 0;
    while (hs > 0 && it++ < maxExpand) {
      const u = pop();
      if (closed[u] === gen) continue;
      closed[u] = gen;
      if (u === t) { found = true; break; }
      const c = (u / L) | 0, cx = c % n, cz = (c / n) | 0, yu = nodeY[u];
      const packed = edges8[u];

      // 8 方向常规楼层/台阶/坡道连接
      for (let k = 0; k < 8; k++) {
        const lv = (packed >>> (k * 3)) & 7;
        if (!lv) continue;
        const nx = cx + this.DIRS[k][0], nz = cz + this.DIRS[k][1];
        const v = (nz * n + nx) * L + (lv - 1);
        if (closed[v] === gen) continue;
        const yv = nodeY[v];
        let ng = g[u] + (k < 4 ? 1 : 1.4142) + Math.abs(yv - yu) * 0.6;
        let brLink = null;
        const brId = nodeBr[v];
        if (brId && this._isBreakableIntact(brId)) {
          ng += 2.8;
          brLink = { type: 'breakable', breakableId: brId, breakable: this.world.getBreakable(brId) };
        }
        if (hzList) ng += evalHazardCost(nx, nz, yv);
        if (seen[v] !== gen || ng < g[v]) {
          seen[v] = gen; g[v] = ng; came[v] = u; cameLink[v] = brLink;
          push(v, ng + H(v));
        }
      }

      // 立体机关边：梯子 / 单向高台跳落 / 弹跳板
      const slist = this.specialLinks.get(u);
      if (slist) {
        for (let si = 0; si < slist.length; si++) {
          const lnk = slist[si];
          const v = lnk.to;
          if (closed[v] === gen) continue;
          const vc = (v / L) | 0;
          let ng = g[u] + (lnk.cost || 2.0);
          if (hzList) ng += evalHazardCost(vc % n, (vc / n) | 0, nodeY[v]);
          if (seen[v] !== gen || ng < g[v]) {
            seen[v] = gen; g[v] = ng; came[v] = u; cameLink[v] = lnk;
            push(v, ng + H(v));
          }
        }
      }
    }

    if (!found) return null;
    const nodes = [];
    const links = [];
    for (let u = t; u !== -1; u = came[u]) {
      nodes.push(u);
      links.push(cameLink[u]);
    }
    nodes.reverse();
    links.reverse();

    const pts = [];
    for (let i = 0; i < nodes.length; i++) {
      const id = nodes[i];
      const pt = new THREE.Vector3(this.nodeX(id), nodeY[id], this.nodeZ(id));
      const lnk = links[i];
      if (lnk) {
        pt.linkType = lnk.type;
        if (lnk.ladder) { pt.ladder = lnk.ladder; pt.ladderDir = lnk.dir || 'up'; }
        if (lnk.jumpPad) pt.jumpPad = lnk.jumpPad;
        if (lnk.breakableId) { pt.breakableId = lnk.breakableId; pt.breakable = lnk.breakable || null; }
      }
      pts.push(pt);
    }
    // 终点对齐真实目标坐标（保留终点的机关标签）
    const lastPt = pts[pts.length - 1];
    lastPt.set(tp.x, nodeY[t], tp.z);
    return this.smooth(pts, hzList);
  }

  _rayOK(ax, ay, az, dx, dz, steps) {
    let prev = ay;
    const L = this.MAX_LAYERS;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, x = ax + dx * t, z = az + dz * t;
      const c = this.cellOf(x, z);
      if (c < 0) return false;
      const cnt = this.layerCount[c];
      if (!cnt) return false;
      const base = c * L;
      let bestL = -1, bd = Infinity;
      for (let l = 0; l < cnt; l++) {
        const d = Math.abs(this.nodeY[base + l] - prev);
        if (d < bd) { bd = d; bestL = l; }
      }
      if (bestL < 0 || bd > this.STEP) return false;
      const nid = base + bestL;
      const brId = this.nodeBreakable[nid];
      if (brId && this._isBreakableIntact(brId)) return false;
      prev = this.nodeY[nid];
    }
    return true;
  }

  _segClearOfHazards(a, b, hzList) {
    const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
    for (let i = 0; i < hzList.length; i++) {
      const hz = hzList[i];
      let t = l2 > 1e-8 ? ((hz.x - a.x) * dx + (hz.z - a.z) * dz) / l2 : 0;
      t = clamp(t, 0, 1);
      if (!isNaN(hz.y)) {
        const cy = a.y + (b.y - a.y) * t;
        if (Math.abs(cy - hz.y) > 2.2) continue;
      }
      const cx = a.x + dx * t - hz.x, cz = a.z + dz * t - hz.z;
      if (cx * cx + cz * cz < hz.lim2) return false;
    }
    return true;
  }

  // 3 射线胶囊包络走廊检测（中心 + 左右 ±0.40m 法向偏移，自动匹配当前楼层高度）
  lineOK(a, b, hazards = null) {
    if (a.linkType || b.linkType) return false;
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
    if (L < 1e-4) return Math.abs((b.y || 0) - (a.y || 0)) <= this.STEP;
    if (hazards && hazards.length) {
      const hzList = hazards[0] && hazards[0].lim2 != null ? hazards : this._normalizeHazards(hazards);
      if (hzList && !this._segClearOfHazards(a, b, hzList)) return false;
    }
    const steps = Math.max(1, Math.ceil(L / 0.2));
    const ay0 = this.heightAt(a.x, a.z, a.y);
    const ay = isNaN(ay0) ? a.y : ay0;
    if (!this._rayOK(a.x, ay, a.z, dx, dz, steps)) return false;
    const off = 0.40;
    const px = (-dz / L) * off, pz = (dx / L) * off;
    if (!this._rayOK(a.x + px, ay, a.z + pz, dx, dz, steps)) return false;
    if (!this._rayOK(a.x - px, ay, a.z - pz, dx, dz, steps)) return false;
    return true;
  }

  smooth(pts, hazards = null) {
    if (pts.length <= 2) return pts;
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      // 若下一点为立体机关点（梯子/跳板/高台跳落/破窗），保留当前起跳/攀爬前点并原样步进
      if (pts[i + 1].linkType) {
        out.push(pts[i + 1]);
        i++;
        continue;
      }
      // 最多拉绳到下一个特殊机关前一个节点（保证绝不跳过梯子口或跳板中心）
      let maxJ = Math.min(pts.length - 1, i + 48);
      for (let k = i + 1; k <= maxJ; k++) {
        if (pts[k].linkType) { maxJ = k - 1; break; }
      }
      let j = maxJ;
      while (j > i + 1 && !this.lineOK(pts[i], pts[j], hazards)) j--;
      out.push(pts[j]);
      i = j;
    }
    return out;
  }

  randomPoint() {
    if (!this.walkList.length) return new THREE.Vector3();
    const id = this.walkList[(Math.random() * this.walkList.length) | 0];
    return new THREE.Vector3(this.nodeX(id), this.nodeY[id], this.nodeZ(id));
  }
}
