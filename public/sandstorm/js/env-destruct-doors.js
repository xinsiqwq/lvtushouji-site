'use strict';
// ======================================================================
//  env-destruct-doors.js —— Batch 4 环境交互、渐进破坏、动态门与轻量物理道具
//   · F02: 玻璃裂纹→碎裂、木门/木板破损+装饰弹孔(绝不暗改穿透)、吊灯阻尼摆动
//   · F03: 按 E 动态开关门（按玩家站位决定开向、防挤墙/防卡死、主机/客户端/重连同步）
//   · F05: 易拉罐/路障/油桶受击与爆炸物理（严格区分无碰撞装饰 decor 与可同步掩体 cover）
//  Strict IIFE: 仅暴露 window.EnvInteract，零全局辅助函数泄漏
// ======================================================================
(() => {
  const DEG_TO_RAD = Math.PI / 180;
  const DEFAULT_DOOR_MAX_ANGLE = 92 * DEG_TO_RAD;
  const DEFAULT_DOOR_SPEED = 4.4; // rad/s (~0.36s full swing)
  const DECOR_MAX_COUNT = 48;
  const DECOR_MAX_LIFE = 18.0;

  function clampNum(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function toVec3(v, fallback) {
    if (!v) return { x: fallback ? fallback[0] : 0, y: fallback ? fallback[1] : 0, z: fallback ? fallback[2] : 0 };
    if (Array.isArray(v)) {
      return { x: Number(v[0]) || 0, y: Number(v[1]) || 0, z: Number(v[2]) || 0 };
    }
    return { x: Number(v.x) || 0, y: Number(v.y) || 0, z: Number(v.z) || 0 };
  }

  function isValidId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,48}$/.test(id);
  }

  function extractRound(opts, item) {
    const o = opts || {};
    let raw;
    if (o.round !== undefined && o.round !== null) raw = o.round;
    else if (o.rd !== undefined && o.rd !== null) raw = o.rd;
    else if (item && item.round !== undefined && item.round !== null) raw = item.round;
    else if (item && item.rd !== undefined && item.rd !== null) raw = item.rd;
    else return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 ? n : -1;
  }

  function rayAABBEntry(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ) {
    let tMin = -Infinity;
    let tMax = Infinity;
    const axes = [
      [ox, dx, minX, maxX],
      [oy, dy, minY, maxY],
      [oz, dz, minZ, maxZ],
    ];
    for (let i = 0; i < 3; i++) {
      const o = axes[i][0], d = axes[i][1], lo = axes[i][2], hi = axes[i][3];
      if (Math.abs(d) < 1e-8) {
        if (o < lo || o > hi) return Infinity;
      } else {
        let t1 = (lo - o) / d;
        let t2 = (hi - o) / d;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return Infinity;
      }
    }
    if (tMax < 0) return Infinity;
    return tMin > 0 ? tMin : 0;
  }

  // ---------------- 共享程序化裂纹/弹孔纹理（惰性创建，Headless Node 安全降级） ----------------
  let _sharedTexCache = null;
  function getSharedTextures() {
    if (_sharedTexCache) return _sharedTexCache;
    _sharedTexCache = { crack: null, woodHole: null, splinter: null };
    if (typeof document === 'undefined' || typeof THREE === 'undefined' || typeof THREE.CanvasTexture !== 'function') {
      return _sharedTexCache;
    }
    try {
      // 1. 玻璃星芒裂纹贴图
      const c1 = document.createElement('canvas');
      c1.width = 256; c1.height = 256;
      const g1 = c1.getContext('2d');
      if (g1) {
        g1.clearRect(0, 0, 256, 256);
        const cx = 128, cy = 128;
        g1.strokeStyle = 'rgba(235, 248, 255, 0.88)';
        g1.lineWidth = 2.2;
        for (let i = 0; i < 14; i++) {
          const ang = (i / 14) * Math.PI * 2 + (i % 3) * 0.17;
          const len = 62 + (i % 4) * 18;
          g1.beginPath();
          g1.moveTo(cx, cy);
          const mx = cx + Math.cos(ang + 0.08) * (len * 0.52);
          const my = cy + Math.sin(ang + 0.08) * (len * 0.52);
          g1.lineTo(mx, my);
          g1.lineTo(cx + Math.cos(ang - 0.05) * len, cy + Math.sin(ang - 0.05) * len);
          g1.stroke();
        }
        for (const r of [24, 52, 82]) {
          g1.strokeStyle = 'rgba(215, 242, 255, 0.62)';
          g1.lineWidth = 1.4;
          g1.beginPath();
          for (let i = 0; i <= 14; i++) {
            const ang = (i / 14) * Math.PI * 2;
            const rr = r + ((i % 2) ? 5 : -4);
            const px = cx + Math.cos(ang) * rr;
            const py = cy + Math.sin(ang) * rr;
            if (i === 0) g1.moveTo(px, py); else g1.lineTo(px, py);
          }
          g1.closePath();
          g1.stroke();
        }
        const t1 = new THREE.CanvasTexture(c1);
        t1.needsUpdate = true;
        _sharedTexCache.crack = t1;
      }

      // 2. 木门破损木刺裂纹贴图
      const c2 = document.createElement('canvas');
      c2.width = 256; c2.height = 256;
      const g2 = c2.getContext('2d');
      if (g2) {
        g2.clearRect(0, 0, 256, 256);
        g2.strokeStyle = 'rgba(42, 24, 12, 0.85)';
        g2.lineWidth = 3.2;
        for (let i = 0; i < 10; i++) {
          const y0 = 24 + i * 22;
          g2.beginPath();
          g2.moveTo(18 + (i % 3) * 14, y0);
          g2.lineTo(120 + (i % 2) * 26, y0 + ((i % 2) ? 9 : -7));
          g2.lineTo(234 - (i % 3) * 16, y0 + 2);
          g2.stroke();
        }
        g2.fillStyle = 'rgba(28, 16, 8, 0.72)';
        g2.fillRect(96, 86, 62, 18);
        g2.fillRect(112, 142, 48, 16);
        const t2 = new THREE.CanvasTexture(c2);
        t2.needsUpdate = true;
        _sharedTexCache.splinter = t2;
      }

      // 3. 装饰弹孔贴图（纯视觉贴片，绝不影响穿透参数）
      const c3 = document.createElement('canvas');
      c3.width = 64; c3.height = 64;
      const g3 = c3.getContext('2d');
      if (g3) {
        g3.clearRect(0, 0, 64, 64);
        g3.fillStyle = 'rgba(20, 12, 6, 0.92)';
        g3.beginPath();
        g3.arc(32, 32, 13, 0, Math.PI * 2);
        g3.fill();
        g3.strokeStyle = 'rgba(130, 86, 46, 0.82)';
        g3.lineWidth = 3;
        g3.beginPath();
        g3.arc(32, 32, 17, 0, Math.PI * 2);
        g3.stroke();
        const t3 = new THREE.CanvasTexture(c3);
        t3.needsUpdate = true;
        _sharedTexCache.woodHole = t3;
      }
    } catch (_e) {
      // Headless fallback safe
    }
    return _sharedTexCache;
  }

  // ====================================================================
  //  F02: 渐进式可破坏物体视觉 & 阶段状态机 + 吊灯阻尼摆动
  // ====================================================================
  function clearBreakableCosmeticHoles(br) {
    if (!br) return;
    if (Array.isArray(br.holes)) br.holes.length = 0;
    if (Array.isArray(br._holeMeshes)) {
      for (let i = 0; i < br._holeMeshes.length; i++) {
        const hm = br._holeMeshes[i];
        if (hm && hm.parent) hm.parent.remove(hm);
        if (hm && hm.geometry && typeof hm.geometry.dispose === 'function') hm.geometry.dispose();
        if (hm && hm.material && typeof hm.material.dispose === 'function') hm.material.dispose();
      }
      br._holeMeshes.length = 0;
    }
  }

  function addCosmeticHole(br, hitPoint, hitNormal) {
    if (!br || br.broken || br.kind !== 'wood') return null;
    if (!Array.isArray(br.holes)) br.holes = [];
    if (br.holes.length >= 12) return null;
    const hp = toVec3(hitPoint, [br.center.x, br.center.y, br.center.z]);
    const hn = toVec3(hitNormal, [0, 0, 1]);
    const rec = {
      x: clampNum(hp.x, br.minX, br.maxX),
      y: clampNum(hp.y, br.minY, br.maxY),
      z: clampNum(hp.z, br.minZ, br.maxZ),
      nx: hn.x, ny: hn.y, nz: hn.z,
      cosmeticOnly: true,
    };
    br.holes.push(rec);

    // 仅纯视觉贴花（严格 polygonOffset + 偏移 0.022m，绝不修改 box.mat / MATS 穿透系数）
    if (br.mesh && typeof THREE !== 'undefined' && typeof THREE.Mesh === 'function') {
      try {
        const tex = getSharedTextures().woodHole;
        const mat = new THREE.MeshBasicMaterial({
          map: tex || null,
          color: tex ? 0xffffff : 0x1b1008,
          transparent: true,
          opacity: 0.92,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        const geo = new THREE.PlaneGeometry(0.16, 0.16);
        const holeMesh = new THREE.Mesh(geo, mat);
        const sx = br.maxX - br.minX, sz = br.maxZ - br.minZ;
        const thinX = sx < sz;
        const lx = rec.x - br.center.x;
        const ly = rec.y - br.center.y;
        const lz = rec.z - br.center.z;
        const sideSign = thinX ? (hn.x >= 0 ? 1 : -1) : (hn.z >= 0 ? 1 : -1);
        if (thinX) {
          holeMesh.position.set(sideSign * (sx * 0.5 + 0.022), ly, lz);
          holeMesh.rotation.y = Math.PI * 0.5;
        } else {
          holeMesh.position.set(lx, ly, sideSign * (sz * 0.5 + 0.022));
        }
        br.mesh.add(holeMesh);
        if (!Array.isArray(br._holeMeshes)) br._holeMeshes = [];
        br._holeMeshes.push(holeMesh);
      } catch (_e) { /* keep headless safe */ }
    }
    return rec;
  }

  function applyBreakableVisualStage(br, stage) {
    if (!br) return;
    const maxS = br.maxStage != null ? br.maxStage : 1;
    const s = clampNum(Math.round(Number(stage) || 0), 0, maxS);
    const isBroken = s >= maxS;
    if (br.mesh) br.mesh.visible = !isBroken;
    if (br.crackedMesh) br.crackedMesh.visible = (!isBroken && s >= 1);
    if (br.brokenMesh) br.brokenMesh.visible = isBroken;
    if (s === 0) clearBreakableCosmeticHoles(br);
  }

  function applyBreakableStage(world, id, stage, opts) {
    if (!world || !world.breakableById) return null;
    const br = world.breakableById.get(id);
    if (!br) return null;
    const o = opts || {};
    const maxS = br.maxStage != null ? br.maxStage : 1;
    const prevStage = br.stage || 0;
    let nextStage = clampNum(Math.round(Number(stage) || 0), 0, maxS);
    if (o.additive && nextStage < prevStage) nextStage = prevStage;
    br.stage = nextStage;
    const isBroken = nextStage >= maxS;
    br.broken = isBroken;
    if (br.box) br.box.disabled = isBroken;
    if (isBroken) {
      br.hp = 0;
    } else if (nextStage === 0) {
      br.hp = br.maxHp;
    } else {
      // 处于受损中间阶段（如 stage=1）时保留合理剩余血量，且绝不改动 box.mat 穿透系数
      br.hp = Math.min(br.hp, Math.max(1, Math.ceil(br.maxHp * 0.5)));
    }
    applyBreakableVisualStage(br, nextStage);

    if (o.hitPoint && nextStage >= 1 && !isBroken && br.kind === 'wood') {
      addCosmeticHole(br, o.hitPoint, o.hitNormal);
    }

    if (o.emitFx && nextStage > prevStage) {
      const hp = o.hitPoint || br.center;
      const hn = o.hitNormal || { x: 0, y: 1, z: 0 };
      if (typeof world.onBreakableStage === 'function') {
        try { world.onBreakableStage(br, prevStage, nextStage, hp, hn); } catch (_e) { /* resilient */ }
      }
      if (isBroken && prevStage < maxS && typeof world.onBreakableShatter === 'function') {
        try { world.onBreakableShatter(br, hp, hn); } catch (_e) { /* resilient */ }
      }
    }
    return {
      breakable: br,
      prevStage,
      stage: nextStage,
      maxStage: maxS,
      stageChanged: nextStage !== prevStage,
      broken: isBroken && prevStage < maxS,
    };
  }

  function damageBreakable(world, id, dmg, hitPoint, hitNormal) {
    if (!world || !world.breakableById) return { broken: false, stageChanged: false, prevStage: 0, stage: 0, maxStage: 1, breakable: null };
    const br = world.breakableById.get(id);
    if (!br) return { broken: false, stageChanged: false, prevStage: 0, stage: 0, maxStage: 1, breakable: null };
    const maxS = br.maxStage != null ? br.maxStage : 1;
    const prevStage = br.stage || 0;
    if (br.broken || prevStage >= maxS) {
      return { broken: false, alreadyBroken: true, stageChanged: false, prevStage, stage: prevStage, maxStage: maxS, breakable: br };
    }

    const amount = Math.max(0, Number(dmg) || 0);
    br.hp = Math.max(0, br.hp - amount);

    // 吊灯 / 悬吊灯具受击触发阻尼摆动冲量
    if (br.chandelierId && world.chandelierById && world.chandelierById.has(br.chandelierId)) {
      const hn = toVec3(hitNormal, [0, 0, 1]);
      impulseChandelier(world, br.chandelierId, { x: -hn.x * 2.4, y: 0, z: -hn.z * 2.4 });
    }

    let nextStage = prevStage;
    if (br.hp <= 0) {
      nextStage = maxS;
    } else if (maxS >= 2 && br.hp <= br.maxHp * 0.58) {
      nextStage = Math.max(prevStage, 1);
    }

    if (br.kind === 'wood' && nextStage < maxS && amount > 0) {
      // 即使是轻伤或进入 stage 1，也记录纯装饰弹孔（绝不改变穿透/碰撞）
      addCosmeticHole(br, hitPoint || br.center, hitNormal || { x: 0, y: 0, z: 1 });
    }

    const stageChanged = nextStage !== prevStage;
    const becameBroken = nextStage >= maxS;
    br.stage = nextStage;
    br.broken = becameBroken;
    if (br.box) br.box.disabled = becameBroken;
    applyBreakableVisualStage(br, nextStage);

    const hp = hitPoint || br.center;
    const hn = hitNormal || { x: 0, y: 1, z: 0 };
    if (stageChanged && typeof world.onBreakableStage === 'function') {
      try { world.onBreakableStage(br, prevStage, nextStage, hp, hn); } catch (_e) { /* resilient */ }
    }
    if (becameBroken && typeof world.onBreakableShatter === 'function') {
      try { world.onBreakableShatter(br, hp, hn); } catch (_e) { /* resilient */ }
    }
    return {
      broken: becameBroken,
      stageChanged,
      prevStage,
      stage: nextStage,
      maxStage: maxS,
      breakable: br,
    };
  }

  // ---------------- 吊灯 / 悬吊灯具阻尼摆动物理 ----------------
  function registerChandelier(world, def) {
    if (!world || !def) return null;
    if (!Array.isArray(world.chandeliers)) world.chandeliers = [];
    if (!(world.chandelierById instanceof Map)) world.chandelierById = new Map();
    const id = def.id || ('ch_' + world.chandeliers.length);
    if (!isValidId(id) || world.chandelierById.has(id)) return null;
    const pv = toVec3(def.pivot || def.pos, [0, 3.0, 0]);
    const ch = {
      id,
      pivot: { x: pv.x, y: pv.y, z: pv.z },
      armLen: def.armLen != null ? Math.max(0.25, Number(def.armLen)) : 0.75,
      swayX: 0,
      swayZ: 0,
      velX: 0,
      velZ: 0,
      maxAngle: def.maxAngle != null ? clampNum(Number(def.maxAngle), 0.1, 1.1) : 0.58,
      stiffness: def.stiffness != null ? Math.max(2, Number(def.stiffness)) : 11.5,
      damping: def.damping != null ? Math.max(0.2, Number(def.damping)) : 2.1,
      mesh: def.mesh || null,
      breakableId: def.breakableId || null,
    };
    world.chandeliers.push(ch);
    world.chandelierById.set(id, ch);
    return ch;
  }

  function impulseChandelier(world, idOrPos, impulseVec, radius) {
    if (!world || !Array.isArray(world.chandeliers) || !world.chandeliers.length) return 0;
    const imp = toVec3(impulseVec, [1.8, 0, 0.9]);
    let affected = 0;
    if (typeof idOrPos === 'string') {
      const ch = world.chandelierById && world.chandelierById.get(idOrPos);
      if (!ch) return 0;
      const scale = 1.0 / Math.max(0.4, ch.armLen);
      ch.velX = clampNum(ch.velX + imp.x * scale, -6.5, 6.5);
      ch.velZ = clampNum(ch.velZ + imp.z * scale, -6.5, 6.5);
      return 1;
    }
    const center = toVec3(idOrPos, [0, 0, 0]);
    const rad = radius != null ? Math.max(0.5, Number(radius)) : 9.0;
    for (let i = 0; i < world.chandeliers.length; i++) {
      const ch = world.chandeliers[i];
      const bx = ch.pivot.x, by = ch.pivot.y - ch.armLen, bz = ch.pivot.z;
      const dx = bx - center.x, dy = by - center.y, dz = bz - center.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > rad) continue;
      const falloff = 1 - d / rad;
      const hLen = Math.hypot(dx, dz) || 1;
      const mag = Math.hypot(imp.x, imp.z) || 3.2;
      const pushX = (dx / hLen) * mag * falloff;
      const pushZ = (dz / hLen) * mag * falloff;
      const scale = 1.0 / Math.max(0.4, ch.armLen);
      ch.velX = clampNum(ch.velX + pushX * scale, -6.5, 6.5);
      ch.velZ = clampNum(ch.velZ + pushZ * scale, -6.5, 6.5);
      affected++;
    }
    return affected;
  }

  function onExplosionChandeliers(world, center, radius, power) {
    const p = power != null ? Math.max(0.5, Number(power)) : 4.5;
    return impulseChandelier(world, center, { x: p, y: 0, z: 0 }, radius || 9.0);
  }

  function updateChandeliers(world, dt) {
    if (!world || !Array.isArray(world.chandeliers) || !world.chandeliers.length) return;
    const step = clampNum(Number(dt) || 0, 0, 0.05);
    if (step <= 0) return;
    for (let i = 0; i < world.chandeliers.length; i++) {
      const ch = world.chandeliers[i];
      if (Math.abs(ch.swayX) < 1e-4 && Math.abs(ch.swayZ) < 1e-4 && Math.abs(ch.velX) < 1e-4 && Math.abs(ch.velZ) < 1e-4) {
        ch.swayX = ch.swayZ = ch.velX = ch.velZ = 0;
        if (ch.mesh && ch.mesh.rotation) { ch.mesh.rotation.z = 0; ch.mesh.rotation.x = 0; }
        continue;
      }
      const accX = -ch.stiffness * ch.swayX - ch.damping * ch.velX;
      const accZ = -ch.stiffness * ch.swayZ - ch.damping * ch.velZ;
      ch.velX += accX * step;
      ch.velZ += accZ * step;
      ch.swayX = clampNum(ch.swayX + ch.velX * step, -ch.maxAngle, ch.maxAngle);
      ch.swayZ = clampNum(ch.swayZ + ch.velZ * step, -ch.maxAngle, ch.maxAngle);
      if (ch.mesh && ch.mesh.rotation) {
        ch.mesh.rotation.z = ch.swayX;
        ch.mesh.rotation.x = -ch.swayZ;
      }
    }
  }

  function resetChandeliers(world) {
    if (!world || !Array.isArray(world.chandeliers)) return;
    for (let i = 0; i < world.chandeliers.length; i++) {
      const ch = world.chandeliers[i];
      ch.swayX = 0; ch.swayZ = 0; ch.velX = 0; ch.velZ = 0;
      if (ch.mesh && ch.mesh.rotation) { ch.mesh.rotation.z = 0; ch.mesh.rotation.x = 0; }
    }
  }

  // ====================================================================
  //  F03: 按 E 动态门（按玩家站位计算开向 + 平滑角度 + 防挤墙防卡死 + 联机同步）
  // ====================================================================
  function doorAxesAt(door, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const cdx = door.closedDir[0], cdz = door.closedDir[1];
    // Three.js rotation.y(angle) on horizontal vector (x, 0, z):
    // x' = x*cos(a) + z*sin(a), z' = -x*sin(a) + z*cos(a)
    const lx = cdx * c + cdz * s;
    const lz = -cdx * s + cdz * c;
    // Normal rotated from closed normal n0 = (-cdz, cdx)
    const nx = -lz;
    const nz = lx;
    return { lx, lz, nx, nz };
  }

  function syncDoorCollisionBox(door) {
    const b = door.box;
    if (!b) return;
    const ax = doorAxesAt(door, door.angle);
    const hx = door.hinge.x, hz = door.hinge.z;
    const tx = hx + ax.lx * door.width;
    const tz = hz + ax.lz * door.width;
    const ht = door.thickness * 0.5;
    const padX = Math.abs(ax.nx) * ht + 0.005;
    const padZ = Math.abs(ax.nz) * ht + 0.005;
    b.minX = Math.min(hx, tx) - padX;
    b.maxX = Math.max(hx, tx) + padX;
    b.minY = door.minY;
    b.maxY = door.maxY;
    b.minZ = Math.min(hz, tz) - padZ;
    b.maxZ = Math.max(hz, tz) + padZ;
    door.tipX = tx;
    door.tipZ = tz;
    door.center.x = (hx + tx) * 0.5;
    door.center.y = (door.minY + door.maxY) * 0.5;
    door.center.z = (hz + tz) * 0.5;
    if (door.mesh && door.mesh.rotation) {
      door.mesh.rotation.y = door.angle;
    }
  }

  function registerDoor(world, def) {
    if (!world || !def) return null;
    if (!Array.isArray(world.doors)) world.doors = [];
    if (!(world.doorById instanceof Map)) world.doorById = new Map();
    const id = def.id || ('door_' + world.doors.length);
    if (!isValidId(id) || world.doorById.has(id)) return null;

    const h = toVec3(def.hinge, [0, 0, 0]);
    const width = def.width != null ? Math.max(0.8, Number(def.width)) : 1.6;
    const height = def.height != null ? Math.max(1.8, Number(def.height)) : 2.36;
    const thickness = def.thickness != null ? clampNum(Number(def.thickness), 0.06, 0.24) : 0.10;
    const floorClearance = def.floorClearance != null ? Math.max(0.02, Number(def.floorClearance)) : 0.02;

    let cdx = 1, cdz = 0;
    if (Array.isArray(def.closedDir)) {
      if (def.closedDir.length === 2) { cdx = Number(def.closedDir[0]) || 0; cdz = Number(def.closedDir[1]) || 0; }
      else { cdx = Number(def.closedDir[0]) || 0; cdz = Number(def.closedDir[2]) || 0; }
    } else if (def.closedDir && typeof def.closedDir === 'object') {
      cdx = Number(def.closedDir.x) || 0; cdz = Number(def.closedDir.z) || 0;
    }
    const cLen = Math.hypot(cdx, cdz) || 1;
    cdx /= cLen; cdz /= cLen;

    // 闭门法线 n0 = (-cdz, cdx)
    const n0x = -cdz, n0z = cdx;
    const maxAngle = def.maxAngle != null ? clampNum(Number(def.maxAngle), 0.7, 2.2) : DEFAULT_DOOR_MAX_ANGLE;
    const speed = def.speed != null ? Math.max(1.0, Number(def.speed)) : DEFAULT_DOOR_SPEED;
    const minY = h.y + floorClearance;
    const maxY = minY + height;
    const mat = def.mat || 'wood';

    // 扫掠包络覆盖整段 92° 双向摆幅，确保空间哈希网格在任意角度均可命中门板
    const sweepR = width + thickness + 0.25;
    const box = world.add(
      h.x - thickness * 0.5, minY, h.z - thickness * 0.5,
      h.x + width + thickness * 0.5, maxY, h.z + thickness * 0.5,
      mat,
      {
        doorId: id,
        isDoor: true,
        noDecal: true,
        sweptMinX: h.x - sweepR,
        sweptMaxX: h.x + sweepR,
        sweptMinZ: h.z - sweepR,
        sweptMaxZ: h.z + sweepR,
      },
    );
    if (typeof world._indexBoxInGrid === 'function') world._indexBoxInGrid(box);

    const door = {
      id,
      hinge: { x: h.x, y: h.y, z: h.z },
      minY,
      maxY,
      width,
      height,
      thickness,
      closedDir: [cdx, cdz],
      normal: [n0x, n0z],
      maxAngle,
      speed,
      mat,
      isOpen: !!def.isOpen,
      openDir: def.openDir === -1 ? -1 : 1,
      angle: 0,
      targetAngle: 0,
      moving: false,
      rev: 0,
      lastToggleTime: -99,
      center: { x: h.x + cdx * width * 0.5, y: (minY + maxY) * 0.5, z: h.z + cdz * width * 0.5 },
      closedCenter: { x: h.x + cdx * width * 0.5, y: (minY + maxY) * 0.5, z: h.z + cdz * width * 0.5 },
      tipX: h.x + cdx * width,
      tipZ: h.z + cdz * width,
      box,
      mesh: def.mesh || null,
    };
    box.doorRef = door;
    if (door.isOpen) {
      door.angle = door.openDir * door.maxAngle;
      door.targetAngle = door.angle;
    }
    syncDoorCollisionBox(door);

    world.doors.push(door);
    world.doorById.set(id, door);
    return door;
  }

  // 计算门板 2D 有向线段到点 (px, pz) 的最近点（用于精确胶囊抗挤压与斜角碰撞）
  function closestPointOnDoorLeaf2D(door, angle, px, pz) {
    const ax = doorAxesAt(door, angle);
    const hx = door.hinge.x, hz = door.hinge.z;
    const rx = px - hx, rz = pz - hz;
    const proj = clampNum(rx * ax.lx + rz * ax.lz, 0, door.width);
    const cx = hx + ax.lx * proj;
    const cz = hz + ax.lz * proj;
    const dx = px - cx, dz = pz - cz;
    const dist = Math.hypot(dx, dz);
    return { cx, cz, dx, dz, dist, proj, lx: ax.lx, lz: ax.lz, nx: ax.nx, nz: ax.nz };
  }

  function computeDoorOpenDir(door, actorPos) {
    if (!door) return 1;
    if (!actorPos) return door.openDir || 1;
    const p = toVec3(actorPos, [door.closedCenter.x, door.closedCenter.y, door.closedCenter.z]);
    const dx = p.x - door.closedCenter.x;
    const dz = p.z - door.closedCenter.z;
    const dot = dx * door.normal[0] + dz * door.normal[1];
    // 当 angle > 0 (openDir = +1) 时，门板向 -normal 摆动；
    // 因此玩家位于 +normal 侧 (dot >= 0) -> openDir = +1（远离玩家）！
    // 玩家位于 -normal 侧 (dot < 0) -> openDir = -1（向 +normal 摆动，远离玩家）！
    return dot >= 0 ? 1 : -1;
  }

  function toggleDoor(world, doorId, actorPos, opts) {
    if (!world || !world.doorById) return { ok: false, changed: false, doorId, door: null };
    const door = world.doorById.get(doorId);
    if (!door) return { ok: false, changed: false, doorId, door: null };
    const o = opts || {};
    const now = typeof o.time === 'number' ? o.time : (world._dynTime || 0);
    if (!o.force && (now - door.lastToggleTime) < 0.18) {
      return { ok: true, changed: false, doorId: door.id, isOpen: door.isOpen, openDir: door.openDir, rev: door.rev, door };
    }
    const nextOpen = o.isOpen != null ? !!o.isOpen : !door.isOpen;
    if (nextOpen) {
      const dir = (o.openDir === 1 || o.openDir === -1) ? o.openDir : computeDoorOpenDir(door, actorPos);
      door.openDir = dir;
      door.isOpen = true;
      door.targetAngle = door.openDir * door.maxAngle;
    } else {
      door.isOpen = false;
      door.targetAngle = 0;
    }
    door.moving = Math.abs(door.targetAngle - door.angle) > 1e-4;
    door.rev = (door.rev || 0) + 1;
    door.lastToggleTime = now;
    if (o.instant) {
      door.angle = door.targetAngle;
      door.moving = false;
      syncDoorCollisionBox(door);
    }
    if (!o.silent && typeof world.onDoorToggle === 'function') {
      try { world.onDoorToggle(door, actorPos || null, o); } catch (_e) { /* resilient */ }
    }
    return { ok: true, changed: true, doorId: door.id, isOpen: door.isOpen, openDir: door.openDir, rev: door.rev, door };
  }

  function _actorHullOverlapsStatic(world, x, y, z, radius, height, ignoreBox) {
    if (!world || typeof world.query !== 'function') return false;
    const eps = 0.002;
    const list = world.query(x - radius, y + 0.05, z - radius, x + radius, y + height - 0.05, z + radius, false);
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || b === ignoreBox || b.disabled) continue;
      if (x - radius < b.maxX - eps && x + radius > b.minX + eps &&
          y + 0.05 < b.maxY - eps && y + height - 0.05 > b.minY + eps &&
          z - radius < b.maxZ - eps && z + radius > b.minZ + eps) {
        return true;
      }
    }
    return false;
  }

  function updateDoors(world, dt, actors) {
    if (!world || !Array.isArray(world.doors) || !world.doors.length) return;
    const step = clampNum(Number(dt) || 0, 0, 0.1);
    if (step <= 0) return;
    const actorList = Array.isArray(actors) ? actors : null;
    const defaultR = (typeof PHYS !== 'undefined' && PHYS.hullHalf) ? PHYS.hullHalf : 0.4064;
    const defaultH = (typeof PHYS !== 'undefined' && PHYS.standH) ? PHYS.standH : 1.8288;

    for (let i = 0; i < world.doors.length; i++) {
      const door = world.doors[i];
      const diff = door.targetAngle - door.angle;
      if (Math.abs(diff) <= 1e-4) {
        door.angle = door.targetAngle;
        door.moving = false;
        syncDoorCollisionBox(door);
        continue;
      }

      const maxStep = door.speed * step;
      const da = Math.abs(diff) <= maxStep ? diff : Math.sign(diff) * maxStep;
      const nextAngle = door.angle + da;
      let blockedByCrush = false;

      if (actorList && actorList.length) {
        const ht = door.thickness * 0.5;
        for (let ai = 0; ai < actorList.length; ai++) {
          const act = actorList[ai];
          if (!act || act.alive === false || !act.pos) continue;
          const r = act.radius > 0 ? act.radius : defaultR;
          const h = typeof act.hullH === 'function' ? act.hullH() : (act.height > 0 ? act.height : defaultH);
          const ay = act.pos.y;
          if (ay + h <= door.minY + 0.02 || ay >= door.maxY - 0.02) continue;

          const cp = closestPointOnDoorLeaf2D(door, nextAngle, act.pos.x, act.pos.z);
          const minClear = r + ht + 0.035;
          if (cp.dist >= minClear) continue;

          // 门扇摆动方向法线：da > 0 时朝 -normal 摆动，da < 0 时朝 +normal 摆动
          const sweepX = da > 0 ? -cp.nx : cp.nx;
          const sweepZ = da > 0 ? -cp.nz : cp.nz;
          let pushX = sweepX, pushZ = sweepZ;
          if (cp.dist > 1e-4) {
            const radX = cp.dx / cp.dist, radZ = cp.dz / cp.dist;
            if (radX * sweepX + radZ * sweepZ < -0.25) {
              // 玩家位于门背侧但离转轴太近：优先沿安全径向推出
              pushX = radX; pushZ = radZ;
            }
          }
          const needPush = (minClear - cp.dist) + 0.025;
          const candX = act.pos.x + pushX * needPush;
          const candZ = act.pos.z + pushZ * needPush;

          // 检查沿主推离方向是否会撞墙/挤入障碍
          if (!_actorHullOverlapsStatic(world, candX, ay, candZ, r, h, door.box)) {
            act.pos.x = candX;
            act.pos.z = candZ;
          } else {
            // 尝试沿门扇切向滑离铰链/门框空位
            const tanX = cp.lx, tanZ = cp.lz;
            const tCandX = act.pos.x + tanX * (needPush + 0.14);
            const tCandZ = act.pos.z + tanZ * (needPush + 0.14);
            if (!_actorHullOverlapsStatic(world, tCandX, ay, tCandZ, r, h, door.box)) {
              act.pos.x = tCandX;
              act.pos.z = tCandZ;
            } else {
              // 玩家背靠实墙：绝不把玩家挤进墙体！立即停止并回弹门扇方向
              blockedByCrush = true;
              break;
            }
          }
        }
      }

      if (blockedByCrush) {
        // 反向弹回至安全目标，避免卡死玩家
        if (!door.isOpen) {
          door.isOpen = true;
          door.targetAngle = door.openDir * door.maxAngle;
          door.moving = true;
        } else {
          door.targetAngle = door.angle;
          door.moving = false;
        }
        syncDoorCollisionBox(door);
      } else {
        door.angle = nextAngle;
        door.moving = Math.abs(door.targetAngle - door.angle) > 1e-4;
        syncDoorCollisionBox(door);
      }
    }
  }

  function findInteractableDoor(world, eyePos, dir, maxDist) {
    if (!world || !Array.isArray(world.doors) || !world.doors.length || !eyePos) return null;
    const eye = toVec3(eyePos, [0, 1.5, 0]);
    const d = dir ? toVec3(dir, [0, 0, -1]) : null;
    const dLen = d ? Math.hypot(d.x, d.y, d.z) : 0;
    const hasDir = dLen > 1e-4;
    const ux = hasDir ? d.x / dLen : 0;
    const uy = hasDir ? d.y / dLen : 0;
    const uz = hasDir ? d.z / dLen : -1;
    const lim = maxDist != null ? Math.max(0.5, Number(maxDist)) : 2.8;

    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < world.doors.length; i++) {
      const door = world.doors[i];
      if (!door) continue;
      // 检查到门板线段中心和当前门体的最近水平/3D距离
      const cp = closestPointOnDoorLeaf2D(door, door.angle, eye.x, eye.z);
      const cy = clampNum(eye.y, door.minY, door.maxY);
      const dx = cp.cx - eye.x, dy = cy - eye.y, dz = cp.cz - eye.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > lim) continue;

      let alignPenalty = 0;
      if (hasDir && dist > 0.2) {
        const cdx = door.center.x - eye.x, cdy = door.center.y - eye.y, cdz = door.center.z - eye.z;
        const cLen = Math.hypot(cdx, cdy, cdz) || 1;
        const dotC = (cdx * ux + cdy * uy + cdz * uz) / cLen;
        const dotP = (dx * ux + dy * uy + dz * uz) / dist;
        const bestDot = Math.max(dotC, dotP);
        if (bestDot < 0.42) continue;
        alignPenalty = (1 - bestDot) * 1.4;
      }

      // 若视线被实心墙遮挡则不可隔墙开门
      if (typeof world.raycast === 'function' && dist > 0.35) {
        const rLen = Math.hypot(door.center.x - eye.x, cy - eye.y, door.center.z - eye.z) || 1;
        const rh = world.raycast(
          eye.x, eye.y, eye.z,
          (door.center.x - eye.x) / rLen,
          (cy - eye.y) / rLen,
          (door.center.z - eye.z) / rLen,
          rLen - 0.05,
          {},
        );
        if (rh && rh.box && rh.box.doorId !== door.id) continue;
      }

      const score = dist + alignPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = {
          door,
          doorId: door.id,
          isOpen: !!door.isOpen,
          dist,
          label: door.isOpen ? '关闭门' : '打开门',
          center: { x: door.center.x, y: door.center.y, z: door.center.z },
        };
      }
    }
    return best;
  }

  function exportDoorStates(world) {
    if (!world || !Array.isArray(world.doors)) return [];
    const rd = Number.isSafeInteger(world.doorRound) && world.doorRound >= 0 ? world.doorRound : 0;
    const out = [];
    for (let i = 0; i < world.doors.length; i++) {
      const d = world.doors[i];
      out.push({
        id: d.id,
        isOpen: !!d.isOpen,
        openDir: d.openDir === -1 ? -1 : 1,
        angle: Number(d.angle.toFixed(4)),
        rev: d.rev || 0,
        round: rd,
      });
    }
    return out;
  }

  function beginDoorRound(world, round) {
    if (!world) return false;
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0) return false;
    const cur = Number.isSafeInteger(world.doorRound) && world.doorRound >= 0 ? world.doorRound : 0;
    if (round < cur) return false;
    if (round > cur) resetDoors(world, round);
    return true;
  }

  function _emitDoorStateAudio(world, door) {
    if (!door || !door.center) return;
    if (world && typeof world.onDoorToggle === 'function') {
      try { world.onDoorToggle(door, null, { fromNet: true, emitAudio: true }); } catch (_e) { /* resilient */ }
      return;
    }
    if (typeof Sound !== 'undefined') {
      const sndName = door.isOpen
        ? ((Sound.has && Sound.has('door_open')) ? 'door_open' : 'imp_wood')
        : ((Sound.has && Sound.has('door_close')) ? 'door_close' : 'imp_wood');
      try {
        if (typeof Sound.playAt === 'function') {
          Sound.playAt(sndName, door.center, { vol: 0.78, ref: 4.5, maxDist: 28, rev: 0.14 });
        } else if (typeof Sound.play === 'function') {
          Sound.play(sndName, { pos: door.center, vol: 0.78, ref: 4.5, maxDist: 28, rev: 0.14 });
        }
      } catch (_e) { /* resilient */ }
    }
  }

  function applyDoorStates(world, list, opts) {
    if (!world || !world.doorById || !Array.isArray(list)) return 0;
    const o = opts || {};
    const topRound = extractRound(o, null);
    if (topRound === -1) return 0;
    if (topRound != null && !o.force) {
      if (!beginDoorRound(world, topRound)) return 0;
    }
    let applied = 0;
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (!st || !st.id) continue;
      if (topRound == null && !o.force) {
        const itemRound = extractRound(null, st);
        if (itemRound === -1) continue;
        if (itemRound != null && !beginDoorRound(world, itemRound)) continue;
      }
      const door = world.doorById.get(st.id);
      if (!door) continue;
      const prevOpen = !!door.isOpen;
      const prevOpenDir = door.openDir === -1 ? -1 : 1;
      const prevRev = door.rev || 0;
      const hasRev = st.rev != null && Number.isFinite(Number(st.rev));
      const nextRev = hasRev ? Number(st.rev) : prevRev;
      if (!o.force && hasRev && nextRev < prevRev) continue;
      const nextOpen = !!st.isOpen;
      const nextOpenDir = st.openDir === -1 ? -1 : 1;
      const isDuplicate = !o.force && hasRev && nextRev === prevRev && nextOpen === prevOpen && nextOpenDir === prevOpenDir && !(o.instant || o.immediate || st.instant);
      if (isDuplicate) continue;
      door.isOpen = nextOpen;
      door.openDir = nextOpenDir;
      door.targetAngle = door.isOpen ? door.openDir * door.maxAngle : 0;
      if (o.instant || o.immediate || st.instant) {
        door.angle = Number.isFinite(st.angle) ? clampNum(st.angle, -door.maxAngle, door.maxAngle) : door.targetAngle;
        door.moving = Math.abs(door.targetAngle - door.angle) > 1e-4;
      } else {
        if (Number.isFinite(st.angle) && Math.abs(st.angle - door.angle) > 0.65) {
          door.angle = clampNum(st.angle, -door.maxAngle, door.maxAngle);
        }
        door.moving = Math.abs(door.targetAngle - door.angle) > 1e-4;
      }
      if (hasRev) door.rev = Math.max(prevRev, nextRev);
      syncDoorCollisionBox(door);
      applied++;
      const stateChanged = (prevOpen !== door.isOpen) || (hasRev && nextRev > prevRev);
      if (o.emitAudio && !o.silent && stateChanged) {
        _emitDoorStateAudio(world, door);
      }
    }
    return applied;
  }

  function resetDoors(world, round) {
    if (!world) return;
    if (round != null && Number.isSafeInteger(round) && round >= 0) {
      world.doorRound = round;
    }
    if (!Array.isArray(world.doors)) return;
    for (let i = 0; i < world.doors.length; i++) {
      const d = world.doors[i];
      d.isOpen = false;
      d.openDir = 1;
      d.angle = 0;
      d.targetAngle = 0;
      d.moving = false;
      d.rev = 0;
      d.lastToggleTime = -99;
      syncDoorCollisionBox(d);
    }
  }

  // ====================================================================
  //  F05: 响应式轻量物理道具（易拉罐/路障/油桶，decor 无碰撞上限 vs cover 同步掩体）
  // ====================================================================
  function _enforceDecorCap(world) {
    if (!world || !Array.isArray(world.microProps)) return;
    let decorIndices = [];
    for (let i = 0; i < world.microProps.length; i++) {
      if (world.microProps[i] && world.microProps[i].kind === 'decor') decorIndices.push(i);
    }
    while (decorIndices.length > DECOR_MAX_COUNT) {
      // 优先淘汰最旧的临时碎片，其次淘汰最旧的 decor 道具
      let victimIdx = decorIndices.find((idx) => world.microProps[idx].transient);
      if (victimIdx === undefined) victimIdx = decorIndices[0];
      const p = world.microProps[victimIdx];
      if (p.mesh && p.mesh.parent) p.mesh.parent.remove(p.mesh);
      if (world.microPropById && p.id) world.microPropById.delete(p.id);
      world.microProps.splice(victimIdx, 1);
      decorIndices = [];
      for (let i = 0; i < world.microProps.length; i++) {
        if (world.microProps[i] && world.microProps[i].kind === 'decor') decorIndices.push(i);
      }
    }
  }

  function _syncCoverPropBox(p) {
    if (!p || p.kind !== 'cover' || !p.box) return;
    const b = p.box;
    const r = p.tipped ? Math.max(p.radius, p.height * 0.48) : p.radius;
    const h = p.tipped ? Math.max(p.radius * 2, 0.42) : p.height;
    b.minX = p.pos.x - r;
    b.maxX = p.pos.x + r;
    b.minY = p.pos.y;
    b.maxY = p.pos.y + h;
    b.minZ = p.pos.z - r;
    b.maxZ = p.pos.z + r;
  }

  function _syncPropMesh(p) {
    if (!p || !p.mesh) return;
    if (p.mesh.position) p.mesh.position.set(p.pos.x, p.pos.y, p.pos.z);
    if (p.mesh.rotation) p.mesh.rotation.set(p.rot.x, p.rot.y, p.rot.z);
  }

  function registerMicroProp(world, def) {
    if (!world || !def) return null;
    if (!Array.isArray(world.microProps)) world.microProps = [];
    if (!(world.microPropById instanceof Map)) world.microPropById = new Map();

    const kind = def.kind === 'cover' ? 'cover' : 'decor';
    const propType = def.propType || (kind === 'cover' ? 'barrel' : 'can');
    const id = def.id || (`prop_${kind}_${world.microProps.length}`);
    if (!isValidId(id) || world.microPropById.has(id)) return null;

    const pos = toVec3(def.pos, [0, 0, 0]);
    const rot = toVec3(def.rot, [0, 0, 0]);
    const radius = def.radius != null ? Math.max(0.06, Number(def.radius)) : (propType === 'barrel' ? 0.30 : propType === 'cone' ? 0.22 : propType === 'barricade' ? 0.45 : 0.09);
    const height = def.height != null ? Math.max(0.10, Number(def.height)) : (propType === 'barrel' ? 0.90 : propType === 'cone' ? 0.62 : propType === 'barricade' ? 0.85 : 0.18);
    const mass = def.mass != null ? Math.max(0.15, Number(def.mass)) : (kind === 'cover' ? 12.0 : 0.65);

    let box = null;
    if (kind === 'cover') {
      const boundR = Math.max(radius, height * 0.5) + 4.5;
      box = world.add(
        pos.x - radius, pos.y, pos.z - radius,
        pos.x + radius, pos.y + height, pos.z + radius,
        def.mat || (propType === 'barrel' ? 'metal' : 'wood'),
        {
          propId: id,
          isCoverProp: true,
          noDecal: true,
          sweptMinX: pos.x - boundR,
          sweptMaxX: pos.x + boundR,
          sweptMinZ: pos.z - boundR,
          sweptMaxZ: pos.z + boundR,
        },
      );
      if (typeof world._indexBoxInGrid === 'function') world._indexBoxInGrid(box);
    }

    const p = {
      id,
      kind, // 'decor' (strictly non-colliding) | 'cover' (blocking & Host<->Client synced)
      propType, // 'can' | 'cone' | 'barricade' | 'barrel' | 'debris'
      pos: { x: pos.x, y: pos.y, z: pos.z },
      initPos: { x: pos.x, y: pos.y, z: pos.z },
      rot: { x: rot.x, y: rot.y, z: rot.z },
      initRot: { x: rot.x, y: rot.y, z: rot.z },
      vel: { x: 0, y: 0, z: 0 },
      angVel: { x: 0, y: 0, z: 0 },
      radius,
      height,
      mass,
      tipped: false,
      awake: false,
      rev: 0,
      transient: !!def.transient,
      age: 0,
      maxLife: kind === 'decor' ? clampNum(def.maxLife != null ? Number(def.maxLife) : DECOR_MAX_LIFE, 0.5, DECOR_MAX_LIFE) : Infinity,
      maxTravel: def.maxTravel != null ? Math.max(1.5, Number(def.maxTravel)) : (kind === 'cover' ? 4.2 : 9.0),
      box,
      mesh: def.mesh || null,
    };

    world.microProps.push(p);
    world.microPropById.set(id, p);
    _syncPropMesh(p);
    if (kind === 'decor') _enforceDecorCap(world);
    return p;
  }

  function _applyImpulseToProp(p, ix, iy, iz, hitYOffset) {
    if (!p) return;
    const invM = 1 / Math.max(0.2, p.mass);
    const maxSpd = p.kind === 'cover' ? 4.8 : 11.5;
    p.vel.x = clampNum(p.vel.x + ix * invM, -maxSpd, maxSpd);
    p.vel.y = clampNum(p.vel.y + iy * invM, -maxSpd, maxSpd);
    p.vel.z = clampNum(p.vel.z + iz * invM, -maxSpd, maxSpd);
    const hSpeed = Math.hypot(p.vel.x, p.vel.z);
    const torqueBias = hitYOffset != null ? clampNum(hitYOffset / Math.max(0.1, p.height), 0.1, 1.0) : 0.65;
    p.angVel.x = clampNum(p.angVel.x + (iz * invM) * 2.2 * torqueBias, -12, 12);
    p.angVel.z = clampNum(p.angVel.z - (ix * invM) * 2.2 * torqueBias, -12, 12);
    p.angVel.y = clampNum(p.angVel.y + ((ix - iz) * invM) * 1.4, -10, 10);
    if (hSpeed > (p.kind === 'cover' ? 2.1 : 1.4)) p.tipped = true;
    if (p.kind === 'cover') p.rev = (p.rev || 0) + 1;
    p.awake = true;
  }

  function onBulletHitProp(world, ray) {
    if (!world || !Array.isArray(world.microProps) || !world.microProps.length || !ray) return null;
    const ox = Number(ray.ox != null ? ray.ox : (ray.origin ? ray.origin.x : 0)) || 0;
    const oy = Number(ray.oy != null ? ray.oy : (ray.origin ? ray.origin.y : 0)) || 0;
    const oz = Number(ray.oz != null ? ray.oz : (ray.origin ? ray.origin.z : 0)) || 0;
    let dx = Number(ray.dx != null ? ray.dx : (ray.dir ? ray.dir.x : 0)) || 0;
    let dy = Number(ray.dy != null ? ray.dy : (ray.dir ? ray.dir.y : 0)) || 0;
    let dz = Number(ray.dz != null ? ray.dz : (ray.dir ? ray.dir.z : -1)) || 0;
    const dl = Math.hypot(dx, dy, dz);
    if (dl < 1e-6) return null;
    dx /= dl; dy /= dl; dz /= dl;
    const maxDist = ray.maxDist != null ? Number(ray.maxDist) : 60;
    const rawPower = ray.impulse != null ? ray.impulse : ray.power;
    const power = (rawPower != null && Number.isFinite(Number(rawPower))) ? Math.max(0.5, Number(rawPower)) : 14.0;
    const decorOnly = !!(ray.decorOnly || ray.allowCover === false);

    let bestT = maxDist + 1e-6;
    let bestProp = null;
    let hitPt = null;
    for (let i = 0; i < world.microProps.length; i++) {
      const p = world.microProps[i];
      if (!p) continue;
      if (decorOnly && p.kind === 'cover') continue;
      let tFront = Infinity;
      if (p.kind === 'cover') {
        const b = p.box;
        const r = p.tipped ? Math.max(p.radius, p.height * 0.48) : p.radius;
        const h = p.tipped ? Math.max(p.radius * 2, 0.42) : p.height;
        const minX = b ? b.minX : (p.pos.x - r);
        const maxX = b ? b.maxX : (p.pos.x + r);
        const minY = b ? b.minY : p.pos.y;
        const maxY = b ? b.maxY : (p.pos.y + h);
        const minZ = b ? b.minZ : (p.pos.z - r);
        const maxZ = b ? b.maxZ : (p.pos.z + r);
        tFront = rayAABBEntry(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ);
      } else {
        const cx = p.pos.x, cy = p.pos.y + p.height * 0.5, cz = p.pos.z;
        const hitR = Math.max(p.radius, p.height * 0.5) + 0.08;
        const lx = cx - ox, ly = cy - oy, lz = cz - oz;
        const proj = lx * dx + ly * dy + lz * dz;
        if (proj < -hitR) continue;
        const d2 = (lx * lx + ly * ly + lz * lz) - proj * proj;
        if (d2 > hitR * hitR) continue;
        const halfChord = Math.sqrt(Math.max(0, hitR * hitR - d2));
        if (proj + halfChord < 0) continue;
        tFront = Math.max(0, proj - halfChord);
      }
      if (tFront <= bestT) {
        bestT = tFront;
        bestProp = p;
        hitPt = { x: ox + dx * tFront, y: oy + dy * tFront, z: oz + dz * tFront };
      }
    }
    if (!bestProp) return null;
    const yOff = Math.max(0, hitPt.y - bestProp.pos.y);
    const upBoost = bestProp.kind === 'decor' ? power * 0.32 : power * 0.12;
    _applyImpulseToProp(bestProp, dx * power, Math.max(0.4, dy * power + upBoost), dz * power, yOff);
    return {
      hit: true,
      t: bestT,
      prop: bestProp,
      propId: bestProp.id,
      kind: bestProp.kind,
      power,
      point: hitPt,
      normal: { x: -dx, y: -dy, z: -dz },
    };
  }

  function impulseProp(world, idOrRay, impulse, hitPt) {
    if (!world) return null;
    if (typeof idOrRay === 'string') {
      const p = world.microPropById && world.microPropById.get(idOrRay);
      if (!p) return null;
      const imp = toVec3(impulse, [6, 2, 0]);
      const yOff = hitPt ? Math.max(0, (toVec3(hitPt).y) - p.pos.y) : p.height * 0.65;
      _applyImpulseToProp(p, imp.x, imp.y, imp.z, yOff);
      return { hit: true, prop: p, propId: p.id, kind: p.kind };
    }
    return onBulletHitProp(world, idOrRay);
  }

  function spawnExplosionDebris(world, center, radius, count) {
    if (!world) return 0;
    const c = toVec3(center, [0, 0, 0]);
    const n = clampNum(Math.round(Number(count) || 8), 0, 14);
    let spawned = 0;
    for (let i = 0; i < n; i++) {
      const ang = (i / Math.max(1, n)) * Math.PI * 2 + (i * 0.37);
      const dist = 0.25 + (i % 3) * 0.22;
      const px = c.x + Math.cos(ang) * dist;
      const pz = c.z + Math.sin(ang) * dist;
      const p = registerMicroProp(world, {
        id: `debris_${Math.floor((world._dynTime || 0) * 1000)}_${i}_${Math.floor(Math.random() * 999)}`,
        kind: 'decor',
        propType: 'debris',
        pos: [px, c.y + 0.12, pz],
        radius: 0.08,
        height: 0.12,
        mass: 0.45,
        transient: true,
        maxLife: 4.5 + (i % 4) * 1.1,
      });
      if (p) {
        const spd = 2.6 + (i % 4) * 0.9;
        _applyImpulseToProp(p, Math.cos(ang) * spd, 2.2 + (i % 3) * 0.8, Math.sin(ang) * spd, 0.08);
        spawned++;
      }
    }
    _enforceDecorCap(world);
    return spawned;
  }

  function onExplosionProps(world, center, radius, power, opts) {
    const affected = [];
    if (!world || !center) return affected;
    const o = opts || {};
    const decorOnly = !!(o.decorOnly || o.allowCover === false);
    const c = toVec3(center, [0, 0, 0]);
    const rad = radius != null ? Math.max(0.5, Number(radius)) : 7.5;
    const pow = power != null ? Math.max(1, Number(power)) : 32.0;

    if (Array.isArray(world.microProps)) {
      for (let i = 0; i < world.microProps.length; i++) {
        const p = world.microProps[i];
        if (!p) continue;
        if (decorOnly && p.kind === 'cover') continue;
        const dx = p.pos.x - c.x;
        const dy = (p.pos.y + p.height * 0.5) - c.y;
        const dz = p.pos.z - c.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > rad) continue;
        const falloff = 1 - d / rad;
        const hLen = Math.hypot(dx, dz) || 1;
        const impMag = pow * falloff;
        _applyImpulseToProp(
          p,
          (dx / hLen) * impMag,
          Math.max(1.2, impMag * (p.kind === 'decor' ? 0.55 : 0.22)),
          (dz / hLen) * impMag,
          p.height * 0.7,
        );
        affected.push(p);
      }
    }
    // 同时触发附近吊灯摆动与有上限的本地无碰撞碎石（decor <= 48, lifetime cap）
    onExplosionChandeliers(world, c, rad * 1.2, pow * 0.16);
    spawnExplosionDebris(world, c, rad, 6);
    return affected;
  }

  function updateMicroProps(world, dt) {
    if (!world || !Array.isArray(world.microProps) || !world.microProps.length) return;
    const step = clampNum(Number(dt) || 0, 0, 0.05);
    if (step <= 0) return;
    const grav = (typeof PHYS !== 'undefined' && PHYS.gravity) ? PHYS.gravity : 20.32;

    for (let i = world.microProps.length - 1; i >= 0; i--) {
      const p = world.microProps[i];
      if (!p) { world.microProps.splice(i, 1); continue; }

      // decor 寿命硬上限
      if (p.kind === 'decor' && p.transient) {
        p.age += step;
        if (p.age >= p.maxLife) {
          if (p.mesh && p.mesh.parent) p.mesh.parent.remove(p.mesh);
          if (world.microPropById) world.microPropById.delete(p.id);
          world.microProps.splice(i, 1);
          continue;
        }
      }

      if (!p.awake) continue;

      // 重力 + 位移
      p.vel.y -= grav * step;
      let nx = p.pos.x + p.vel.x * step;
      let ny = p.pos.y + p.vel.y * step;
      let nz = p.pos.z + p.vel.z * step;

      // 限制 cover / decor 最大位移范围，防止飞出可玩区域
      const offX = nx - p.initPos.x, offZ = nz - p.initPos.z;
      const offD = Math.hypot(offX, offZ);
      if (offD > p.maxTravel) {
        const s = p.maxTravel / offD;
        nx = p.initPos.x + offX * s;
        nz = p.initPos.z + offZ * s;
        p.vel.x *= -0.25;
        p.vel.z *= -0.25;
      }

      // 水平墙体碰撞反弹（排除自身 box）
      if (typeof world.query === 'function') {
        const hits = world.query(nx - p.radius, ny + 0.08, nz - p.radius, nx + p.radius, ny + p.height, nz + p.radius, false);
        for (let hi = 0; hi < hits.length; hi++) {
          const b = hits[hi];
          if (!b || b === p.box || b.disabled) continue;
          if (nx - p.radius < b.maxX && nx + p.radius > b.minX &&
              ny + 0.08 < b.maxY && ny + p.height > b.minY &&
              nz - p.radius < b.maxZ && nz + p.radius > b.minZ) {
            nx = p.pos.x;
            nz = p.pos.z;
            p.vel.x *= -0.35;
            p.vel.z *= -0.35;
            break;
          }
        }
      }

      // 地面高度钳制
      let floorY = p.initPos.y;
      if (typeof world.surfaceTop === 'function') {
        const st = world.surfaceTop(nx, nz, Math.max(ny + 0.4, p.initPos.y + 0.4), true);
        if (Number.isFinite(st) && st > -12) floorY = st;
      }
      if (ny <= floorY) {
        ny = floorY;
        if (p.vel.y < -1.2) p.vel.y = -p.vel.y * (p.kind === 'decor' ? 0.36 : 0.18);
        else p.vel.y = 0;
        // 地面滑行阻尼
        const damp = Math.exp(-(p.kind === 'cover' ? 5.6 : 3.2) * step);
        p.vel.x *= damp;
        p.vel.z *= damp;
        p.angVel.x *= damp;
        p.angVel.y *= damp;
        p.angVel.z *= damp;
      }

      p.pos.x = nx;
      p.pos.y = ny;
      p.pos.z = nz;

      // 翻倒与旋转角度更新（倒地后趋向 π/2 稳定静止）
      if (p.tipped) {
        const targetTilt = Math.PI * 0.5;
        const curTilt = Math.hypot(p.rot.x, p.rot.z);
        if (curTilt < targetTilt) {
          const dirX = Math.abs(p.angVel.x) + Math.abs(p.angVel.z) > 0.05 ? p.angVel.x : (p.vel.z || 1);
          const dirZ = Math.abs(p.angVel.x) + Math.abs(p.angVel.z) > 0.05 ? p.angVel.z : (-p.vel.x || 0);
          const dl = Math.hypot(dirX, dirZ) || 1;
          const nextTilt = Math.min(targetTilt, curTilt + step * 5.2);
          p.rot.x = (dirX / dl) * nextTilt;
          p.rot.z = (dirZ / dl) * nextTilt;
        }
      } else {
        p.rot.x = clampNum(p.rot.x + p.angVel.x * step, -0.45, 0.45);
        p.rot.z = clampNum(p.rot.z + p.angVel.z * step, -0.45, 0.45);
      }
      p.rot.y += p.angVel.y * step;

      // 速度低于阈值后进入休眠，节省算力
      const speedSq = p.vel.x * p.vel.x + p.vel.y * p.vel.y + p.vel.z * p.vel.z;
      const angSq = p.angVel.x * p.angVel.x + p.angVel.y * p.angVel.y + p.angVel.z * p.angVel.z;
      if (ny <= floorY + 0.005 && speedSq < 0.0025 && angSq < 0.01) {
        p.vel.x = p.vel.y = p.vel.z = 0;
        p.angVel.x = p.angVel.y = p.angVel.z = 0;
        p.awake = false;
      }

      if (p.kind === 'cover') _syncCoverPropBox(p);
      _syncPropMesh(p);
    }
  }

  function exportPropStates(world) {
    if (!world || !Array.isArray(world.microProps)) return [];
    const rd = Number.isSafeInteger(world.propRound) && world.propRound >= 0 ? world.propRound : 0;
    const out = [];
    for (let i = 0; i < world.microProps.length; i++) {
      const p = world.microProps[i];
      if (!p || p.kind !== 'cover') continue;
      out.push({
        id: p.id,
        pos: [Number(p.pos.x.toFixed(3)), Number(p.pos.y.toFixed(3)), Number(p.pos.z.toFixed(3))],
        rot: [Number(p.rot.x.toFixed(3)), Number(p.rot.y.toFixed(3)), Number(p.rot.z.toFixed(3))],
        vel: [Number(p.vel.x.toFixed(3)), Number(p.vel.y.toFixed(3)), Number(p.vel.z.toFixed(3))],
        tipped: !!p.tipped,
        rev: p.rev || 0,
        round: rd,
      });
    }
    return out;
  }

  function beginPropRound(world, round) {
    if (!world) return false;
    if (round == null) return true;
    if (!Number.isSafeInteger(round) || round < 0) return false;
    const cur = Number.isSafeInteger(world.propRound) && world.propRound >= 0 ? world.propRound : 0;
    if (round < cur) return false;
    if (round > cur) resetMicroProps(world, round);
    return true;
  }

  function applyPropStates(world, list, opts) {
    if (!world || !world.microPropById || !Array.isArray(list)) return 0;
    const o = opts || {};
    const topRound = extractRound(o, null);
    if (topRound === -1) return 0;
    if (topRound != null && !o.force) {
      if (!beginPropRound(world, topRound)) return 0;
    }
    let applied = 0;
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (!st || !st.id) continue;
      if (topRound == null && !o.force) {
        const itemRound = extractRound(null, st);
        if (itemRound === -1) continue;
        if (itemRound != null && !beginPropRound(world, itemRound)) continue;
      }
      const p = world.microPropById.get(st.id);
      if (!p || p.kind !== 'cover') continue;
      const hasRev = st.rev != null && Number.isFinite(Number(st.rev));
      if (!o.force && hasRev && Number(st.rev) < (p.rev || 0)) continue;
      const np = toVec3(st.pos, [p.pos.x, p.pos.y, p.pos.z]);
      const nr = toVec3(st.rot, [p.rot.x, p.rot.y, p.rot.z]);
      const nv = toVec3(st.vel, [0, 0, 0]);
      p.pos.x = np.x; p.pos.y = np.y; p.pos.z = np.z;
      p.rot.x = nr.x; p.rot.y = nr.y; p.rot.z = nr.z;
      p.vel.x = nv.x; p.vel.y = nv.y; p.vel.z = nv.z;
      p.tipped = !!st.tipped;
      if (hasRev) p.rev = Math.max(p.rev || 0, Number(st.rev));
      p.awake = (nv.x * nv.x + nv.y * nv.y + nv.z * nv.z) > 0.004;
      _syncCoverPropBox(p);
      _syncPropMesh(p);
      applied++;
    }
    return applied;
  }

  function resetMicroProps(world, round) {
    if (!world) return;
    if (round != null && Number.isSafeInteger(round) && round >= 0) {
      world.propRound = round;
    }
    if (!Array.isArray(world.microProps)) return;
    for (let i = world.microProps.length - 1; i >= 0; i--) {
      const p = world.microProps[i];
      if (!p || p.transient) {
        if (p && p.mesh && p.mesh.parent) p.mesh.parent.remove(p.mesh);
        if (p && world.microPropById) world.microPropById.delete(p.id);
        world.microProps.splice(i, 1);
        continue;
      }
      p.pos.x = p.initPos.x; p.pos.y = p.initPos.y; p.pos.z = p.initPos.z;
      p.rot.x = p.initRot.x; p.rot.y = p.initRot.y; p.rot.z = p.initRot.z;
      p.vel.x = p.vel.y = p.vel.z = 0;
      p.angVel.x = p.angVel.y = p.angVel.z = 0;
      p.tipped = false;
      p.awake = false;
      p.rev = 0;
      p.age = 0;
      if (p.kind === 'cover') _syncCoverPropBox(p);
      _syncPropMesh(p);
    }
  }

  // ---------------- 统一渲染帧视觉同步（供 main.js 调用，与 world.updateDynamic 幂等） ----------------
  function updateVisuals(dt, world, actors) {
    if (!world) return;
    const step = clampNum(Number(dt) || 0, 0, 0.05);
    if (step <= 0) return;
    const nowTick = world._dynTime || 0;
    const alreadyStepped = world._envLastVisualTick === nowTick && nowTick > 0;
    if (!alreadyStepped) {
      updateChandeliers(world, step);
      updateDoors(world, step, actors);
      updateMicroProps(world, step);
    } else {
      // 物理已在 updateDynamic 步进时，仅确保网格同步
      if (Array.isArray(world.chandeliers)) {
        for (let i = 0; i < world.chandeliers.length; i++) {
          const ch = world.chandeliers[i];
          if (ch.mesh && ch.mesh.rotation) { ch.mesh.rotation.z = ch.swayX; ch.mesh.rotation.x = -ch.swayZ; }
        }
      }
      if (Array.isArray(world.doors)) {
        for (let i = 0; i < world.doors.length; i++) {
          const d = world.doors[i];
          if (d.mesh && d.mesh.rotation) d.mesh.rotation.y = d.angle;
        }
      }
      if (Array.isArray(world.microProps)) {
        for (let i = 0; i < world.microProps.length; i++) _syncPropMesh(world.microProps[i]);
      }
    }
  }

  const MicroProps = {
    DECOR_MAX_COUNT,
    DECOR_MAX_LIFE,
    register: registerMicroProp,
    onBulletHitProp,
    impulseProp,
    onExplosionProps,
    spawnExplosionDebris,
    update: updateMicroProps,
    exportPropStates,
    applyPropStates,
    beginPropRound,
    reset: resetMicroProps,
  };

  const api = {
    DECOR_MAX_COUNT,
    DECOR_MAX_LIFE,
    DEFAULT_DOOR_MAX_ANGLE,
    getSharedTextures,
    // F02
    damageBreakable,
    applyBreakableStage,
    applyBreakableVisualStage,
    addCosmeticHole,
    clearBreakableCosmeticHoles,
    registerChandelier,
    impulseChandelier,
    onExplosionChandeliers,
    updateChandeliers,
    resetChandeliers,
    // F03
    doorAxesAt,
    closestPointOnDoorLeaf2D,
    computeDoorOpenDir,
    registerDoor,
    toggleDoor,
    updateDoors,
    findInteractableDoor,
    exportDoorStates,
    applyDoorStates,
    beginDoorRound,
    resetDoors,
    // F05
    MicroProps,
    onBulletHitProp,
    onExplosionProps,
    exportPropStates,
    applyPropStates,
    beginPropRound,
    // Frame visuals
    updateVisuals,
  };

  if (typeof window !== 'undefined') window.EnvInteract = api;
  if (typeof globalThis !== 'undefined') globalThis.EnvInteract = api;
})();
