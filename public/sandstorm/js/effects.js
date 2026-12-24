'use strict';
// ======================================================================
//  effects.js —— 粒子（实例化公告板）、弹孔/血迹贴花、曳光、弹壳、
//                 枪口焰、动态光、爆炸、烟雾弹体积、抛物线预览、电击弧
// ======================================================================
class ParticleSys {
  constructor(scene, max, additive, tex, softNear) {
    this.max = max; this.n = 0; this.prevN = 0; this.additive = additive;
    const base = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('uv', base.attributes.uv);
    this.aPos = new Float32Array(max * 3); this.aCol = new Float32Array(max * 4); this.aSR = new Float32Array(max * 3);
    this.bPos = new THREE.InstancedBufferAttribute(this.aPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.bCol = new THREE.InstancedBufferAttribute(this.aCol, 4).setUsage(THREE.DynamicDrawUsage);
    this.bSR = new THREE.InstancedBufferAttribute(this.aSR, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this.bPos); g.setAttribute('iCol', this.bCol); g.setAttribute('iSR', this.bSR);
    g.instanceCount = 0;
    this.geo = g;
    const uniforms = {
      map: { value: tex },
      fogColor: { value: new THREE.Color(0xd8c8b0) },
      fogDensity: { value: 0.004 },
      softNear: { value: softNear ? 1 : 0 },
    };
    if (!additive) {
      uniforms.sunDir = { value: new THREE.Vector3(0.45, 0.72, 0.52).normalize() };
      uniforms.sunCol = { value: new THREE.Color(0xffe4c0) };
      uniforms.skyCol = { value: new THREE.Color(0xb9cfff) };
      uniforms.gndCol = { value: new THREE.Color(0x9b7e5c) };
      uniforms.volShade = { value: softNear ? 1.0 : 0.48 };
    }
    this.mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: additive ? `
        attribute vec3 iPos; attribute vec4 iCol; attribute vec3 iSR;
        uniform float fogDensity; uniform float softNear;
        varying vec2 vUv; varying vec4 vCol; varying float vFog;
        void main(){
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          float c = cos(iSR.y), s = sin(iSR.y);
          vec2 p = position.xy * iSR.x;
          mv.xy += vec2(c*p.x - s*p.y, s*p.x + c*p.y);
          gl_Position = projectionMatrix * mv;
          float cx = mod(iSR.z, 2.0), cy = floor(iSR.z / 2.0);
          vUv = uv * 0.5 + vec2(cx * 0.5, (1.0 - cy) * 0.5);
          vCol = iCol;
          float d = -mv.z;
          vFog = 1.0 - exp(-fogDensity * fogDensity * d * d);
          if (softNear > 0.5) vCol.a *= smoothstep(0.32, 2.0, d);
        }` : `
        attribute vec3 iPos; attribute vec4 iCol; attribute vec3 iSR;
        uniform float fogDensity; uniform float softNear;
        uniform vec3 sunDir;
        varying vec2 vUv; varying vec4 vCol; varying float vFog;
        varying vec2 vLocal; varying vec3 vSunView; varying vec3 vUpView; varying float vPuff;
        void main(){
          vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
          float c = cos(iSR.y), s = sin(iSR.y);
          vec2 rotPos = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
          mv.xy += rotPos * iSR.x;
          gl_Position = projectionMatrix * mv;
          float cx = mod(iSR.z, 2.0), cy = floor(iSR.z / 2.0);
          vUv = uv * 0.5 + vec2(cx * 0.5, (1.0 - cy) * 0.5);
          vCol = iCol;
          vLocal = rotPos * 2.0;
          vSunView = normalize((viewMatrix * vec4(sunDir, 0.0)).xyz);
          vUpView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          vPuff = step(0.5, iSR.z) * step(iSR.z, 1.5);
          float d = -mv.z;
          vFog = 1.0 - exp(-fogDensity * fogDensity * d * d);
          if (softNear > 0.5) vCol.a *= smoothstep(0.32, 2.0, d);
        }`,
      fragmentShader: additive ? `
        uniform sampler2D map; uniform vec3 fogColor;
        varying vec2 vUv; varying vec4 vCol; varying float vFog;
        void main(){
          vec4 t = texture2D(map, vUv);
          float a = t.a * vCol.a;
          if (a < 0.004) discard;
          vec3 col = vCol.rgb * t.rgb;
          gl_FragColor = vec4(col * a * (1.0 - vFog), 1.0);
        }` : `
        uniform sampler2D map; uniform vec3 fogColor;
        uniform vec3 sunCol, skyCol, gndCol;
        uniform float volShade;
        varying vec2 vUv; varying vec4 vCol; varying float vFog;
        varying vec2 vLocal; varying vec3 vSunView; varying vec3 vUpView; varying float vPuff;
        void main(){
          vec4 t = texture2D(map, vUv);
          float a = t.a * vCol.a;
          if (a < 0.004) discard;
          vec3 col = vCol.rgb * t.rgb;
          float vs = volShade * vPuff;
          if (vs > 0.001) {
            float r2 = clamp(dot(vLocal, vLocal), 0.0, 1.0);
            vec3 puffN = normalize(vec3(vLocal.x, vLocal.y, sqrt(max(0.12, 1.0 - r2 * 0.82))));
            float hemi = clamp(dot(puffN, vUpView) * 0.5 + 0.5, 0.0, 1.0);
            float sunWrap = clamp(dot(puffN, vSunView) * 0.5 + 0.5, 0.0, 1.0);
            float cloudLift = 0.88 + 0.24 * t.r;
            vec3 ambTint = mix(gndCol * 0.72 + vec3(0.24), skyCol * 0.52 + vec3(0.54), hemi);
            vec3 sunTint = mix(vec3(0.86), sunCol * 0.42 + vec3(0.76), sunWrap);
            float rim = pow(max(0.0001, 1.0 - clamp(puffN.z, 0.0, 1.0)), 1.8) * (0.25 + 0.75 * sunWrap);
            vec3 lit = col * ambTint * sunTint * cloudLift + col * sunCol * (rim * 0.14);
            col = mix(col, lit, vs);
          }
          gl_FragColor = vec4(mix(col, fogColor, vFog), a);
        }`,
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    if (additive) { this.mat.blending = THREE.CustomBlending; this.mat.blendSrc = THREE.OneFactor; this.mat.blendDst = THREE.OneFactor; }
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 11 : 10;
    scene.add(this.mesh);
    // 粒子状态（SoA）
    const F = (k) => new Float32Array(max * k);
    this.p = F(3); this.v = F(3); this.life = F(1); this.maxLife = F(1); this.s0 = F(1); this.s1 = F(1);
    this.rot = F(1); this.rv = F(1); this.a0 = F(1); this.col = F(3); this.drag = F(1); this.grav = F(1); this.atlas = F(1); this.fin = F(1);
    this.ownerId = new Array(max).fill(null);
    this.isCore = new Uint8Array(max);
    this.visMod = new Float32Array(max).fill(1);
    this.disp = F(3);
  }
  spawnRaw(x, y, z, vx, vy, vz, life, s0, s1, rot, rv, a, r, g, b, drag, grav, atlas, fin) {
    let i;
    if (this.n < this.max) i = this.n++;
    else {
      i = (Math.random() * this.max) | 0;
      if (this.isCore[i]) {
        for (let tries = 0; tries < 12; tries++) {
          const cand = (Math.random() * this.max) | 0;
          if (!this.isCore[cand]) { i = cand; break; }
        }
      }
    }
    const k = i * 3;
    this.p[k] = x; this.p[k + 1] = y; this.p[k + 2] = z;
    this.v[k] = vx; this.v[k + 1] = vy; this.v[k + 2] = vz;
    this.life[i] = 0; this.maxLife[i] = life || 1;
    this.s0[i] = s0; this.s1[i] = s1;
    this.rot[i] = rot < 0 ? Math.random() * 6.2831853 : rot; this.rv[i] = rv;
    this.a0[i] = a;
    this.col[k] = r; this.col[k + 1] = g; this.col[k + 2] = b;
    this.drag[i] = drag; this.grav[i] = grav; this.atlas[i] = atlas; this.fin[i] = fin;
    this.ownerId[i] = null;
    this.isCore[i] = 0;
    this.visMod[i] = 1;
    this.disp[k] = 0; this.disp[k + 1] = 0; this.disp[k + 2] = 0;
    return i;
  }
  spawnTagged(ownerId, isCore, initialLife, x, y, z, vx, vy, vz, life, s0, s1, rot, rv, a, r, g, b, drag, grav, atlas, fin) {
    const i = this.spawnRaw(x, y, z, vx, vy, vz, life, s0, s1, rot, rv, a, r, g, b, drag, grav, atlas, fin);
    this.ownerId[i] = ownerId || null;
    this.isCore[i] = isCore ? 1 : 0;
    const ml = this.maxLife[i];
    if (initialLife > 0) this.life[i] = Math.min(initialLife, Math.max(0.01, ml - 0.05));
    return i;
  }
  spawn(x, y, z, vx, vy, vz, o) {
    const s0 = o.s0 == null ? 0.2 : o.s0;
    const s1 = o.s1 == null ? s0 : o.s1;
    const c = o.c;
    this.spawnRaw(
      x, y, z, vx, vy, vz,
      o.life || 1, s0, s1,
      o.rot == null ? -1 : o.rot, o.rv || 0,
      o.a == null ? 1 : o.a,
      c ? c[0] : 1, c ? c[1] : 1, c ? c[2] : 1,
      o.drag || 0, o.grav || 0, o.atlas || 0, o.fin || 0,
    );
  }
  update(dt) {
    let n = this.n;
    const p = this.p, v = this.v, col = this.col;
    const life = this.life, maxLife = this.maxLife, s0 = this.s0, s1 = this.s1;
    const rot = this.rot, rv = this.rv, a0 = this.a0, drag = this.drag, grav = this.grav, atlas = this.atlas, fin = this.fin;
    for (let i = 0; i < n; i++) {
      life[i] += dt;
      if (life[i] >= maxLife[i]) {
        n--;
        if (i !== n) this.copy(n, i);
        i--; continue;
      }
      const k = i * 3;
      const dr = Math.exp(-drag[i] * dt);
      v[k] *= dr; v[k + 1] = v[k + 1] * dr - grav[i] * dt; v[k + 2] *= dr;
      p[k] += v[k] * dt; p[k + 1] += v[k + 1] * dt; p[k + 2] += v[k + 2] * dt;
      rot[i] += rv[i] * dt;
    }
    this.n = n;
    if (n > 0) {
      const aPos = this.aPos, aCol = this.aCol, aSR = this.aSR;
      const visMod = this.visMod, disp = this.disp;
      for (let i = 0; i < n; i++) {
        const t = life[i] / maxLife[i];
        const k = i * 3, k4 = i * 4;
        const vis = visMod[i];
        aPos[k] = p[k] + disp[k]; aPos[k + 1] = p[k + 1] + disp[k + 1]; aPos[k + 2] = p[k + 2] + disp[k + 2];
        const fade = fin[i] > 0 ? Math.min(1, t / fin[i]) * (1 - smoothstep(0.78, 1, t)) : (1 - t) * (1 - t * 0.3);
        aCol[k4] = col[k]; aCol[k4 + 1] = col[k + 1]; aCol[k4 + 2] = col[k + 2]; aCol[k4 + 3] = a0[i] * fade * vis;
        const baseSz = s0[i] + (s1[i] - s0[i]) * Math.sqrt(t);
        aSR[k] = vis <= 0.005 ? 0 : baseSz * (0.2 + 0.8 * vis);
        aSR[k + 1] = rot[i]; aSR[k + 2] = atlas[i];
      }
      this.bPos.needsUpdate = true; this.bCol.needsUpdate = true; this.bSR.needsUpdate = true;
    }
    if (n > 0 || this.prevN > 0) this.geo.instanceCount = n;
    this.prevN = n;
  }
  copy(a, b) {
    const a3 = a * 3, b3 = b * 3;
    this.p[b3] = this.p[a3]; this.p[b3 + 1] = this.p[a3 + 1]; this.p[b3 + 2] = this.p[a3 + 2];
    this.v[b3] = this.v[a3]; this.v[b3 + 1] = this.v[a3 + 1]; this.v[b3 + 2] = this.v[a3 + 2];
    this.col[b3] = this.col[a3]; this.col[b3 + 1] = this.col[a3 + 1]; this.col[b3 + 2] = this.col[a3 + 2];
    this.disp[b3] = this.disp[a3]; this.disp[b3 + 1] = this.disp[a3 + 1]; this.disp[b3 + 2] = this.disp[a3 + 2];
    this.life[b] = this.life[a]; this.maxLife[b] = this.maxLife[a];
    this.s0[b] = this.s0[a]; this.s1[b] = this.s1[a];
    this.rot[b] = this.rot[a]; this.rv[b] = this.rv[a];
    this.a0[b] = this.a0[a]; this.drag[b] = this.drag[a];
    this.grav[b] = this.grav[a]; this.atlas[b] = this.atlas[a]; this.fin[b] = this.fin[a];
    this.ownerId[b] = this.ownerId[a]; this.isCore[b] = this.isCore[a]; this.visMod[b] = this.visMod[a];
  }
  setLighting(sunDir, sunColor, hemiSky, hemiGround) {
    if (this.additive || !this.mat || !this.mat.uniforms) return;
    const u = this.mat.uniforms;
    if (sunDir && u.sunDir) u.sunDir.value.copy(sunDir).normalize();
    if (sunColor != null && u.sunCol) u.sunCol.value.setHex(sunColor);
    if (hemiSky != null && u.skyCol) u.skyCol.value.setHex(hemiSky);
    if (hemiGround != null && u.gndCol) u.gndCol.value.setHex(hemiGround);
  }
  clear() {
    this.n = 0; this.prevN = 0; this.geo.instanceCount = 0;
    this.ownerId.fill(null); this.isCore.fill(0); this.visMod.fill(1); this.disp.fill(0);
  }
}

class DecalSet {
  constructor(scene, tex, max, opts = {}) {
    this.max = max; this.count = 0; this.i = 0;
    const mat = new THREE.MeshStandardMaterial(Object.assign({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, roughness: 0.94, metalness: 0, envMapIntensity: 0.16 }, opts));
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, max);
    this.mesh.count = 0; this.mesh.frustumCulled = false; this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 2;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3).fill(1), 3);
    scene.add(this.mesh);
    this.m4 = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.q2 = new THREE.Quaternion(); this.s = new THREE.Vector3(); this.p = new THREE.Vector3(); this.n = new THREE.Vector3();
    this.col = new THREE.Color();
  }
  add(pos, normal, size, color, rot) {
    this.n.copy(normal).normalize();
    this.q.setFromUnitVectors(_v1.set(0, 0, 1), this.n);
    this.q2.setFromAxisAngle(_v1.set(0, 0, 1), rot == null ? Math.random() * 6.28 : rot);
    this.q.multiply(this.q2);
    this.p.copy(pos).addScaledVector(this.n, 0.0055);
    this.s.set(size, size, size);
    this.m4.compose(this.p, this.q, this.s);
    const i = this.i % this.max;
    this.mesh.setMatrixAt(i, this.m4);
    this.col.setRGB(color[0], color[1], color[2]);
    this.mesh.setColorAt(i, this.col);
    this.i++; this.count = Math.min(this.max, this.count + 1);
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.instanceColor.needsUpdate = true;
  }
  clear() { this.count = 0; this.i = 0; this.mesh.count = 0; }
}

const Effects = (() => {
  let scene, curWorld, P, PA, smokeSys, holes, blood, scorch, slashMarks;
  let weatherKind = 'dust';
  let wAcc1 = 0, wAcc2 = 0;
  const tracers = [], flashes = [], lights = [];
  const SHELL_MAX = 96;
  const shellPool = [];
  let shellCount = 0, prevShellCount = 0;
  let shellMesh = null;
  let fireLight = null;
  let impactMesh = null, impactIdx = 0, impactCount = 0; const IMPACT_MAX = 80;
  // Phase 5C: 靶场 3.0 3D 投掷物抛物线预览
  const TRAJ_MAX = 96;
  let trajLine = null, trajGeo = null, trajPos = null, trajCol = null, trajPosAttr = null, trajColAttr = null;
  let trajRing = null, trajPulseT = 0;
  // T05: 练习投掷实时轨迹、反弹点标记与落点光环（仅练习模式启用，预分配池零 GC）
  const NADE_TRACK_MAX = 192;
  const BOUNCE_MARKER_MAX = 12;
  let nadePracticeEnabled = false;
  let nadeTrackLine = null, nadeTrackGeo = null, nadeTrackPos = null, nadeTrackCol = null, nadeTrackPosAttr = null, nadeTrackColAttr = null;
  const bounceMarkers = [];
  let nadeLandRing = null;
  const _bounceUp = new THREE.Vector3(0, 1, 0);
  const _bounceN = new THREE.Vector3();
  const nadePracticeTrack = {
    active: false,
    throwId: '',
    nadeType: 'smoke',
    points: [],
    bounces: [],
    curPos: null,
    curVel: null,
    landPos: null,
    landT: 0,
  };
  function _copyPt(p) {
    if (!p) return null;
    if (Array.isArray(p)) return { x: Number(p[0]) || 0, y: Number(p[1]) || 0, z: Number(p[2]) || 0 };
    return { x: Number(p.x) || 0, y: Number(p.y) || 0, z: Number(p.z) || 0 };
  }
  function _syncNadeTrackLine() {
    if (!nadeTrackLine || !nadeTrackGeo || !nadeTrackPos || !nadeTrackCol) return;
    const pts = nadePracticeTrack.points;
    const n = Math.min(pts.length, NADE_TRACK_MAX);
    if (n < 2) {
      nadeTrackLine.visible = false;
      nadeTrackGeo.setDrawRange(0, 0);
      return;
    }
    const denom = Math.max(1, n - 1);
    for (let i = 0; i < n; i++) {
      const pt = pts[i];
      const k = i * 3;
      nadeTrackPos[k] = pt.x;
      nadeTrackPos[k + 1] = pt.y;
      nadeTrackPos[k + 2] = pt.z;
      const f = i / denom;
      // 柔和不爆闪色域（严格低于 1.38 Bloom 阈值）
      nadeTrackCol[k] = lerp(0.28, 1.28, f);
      nadeTrackCol[k + 1] = lerp(1.18, 0.92, f);
      nadeTrackCol[k + 2] = lerp(1.26, 0.28, f);
    }
    nadeTrackGeo.setDrawRange(0, n);
    nadeTrackPosAttr.needsUpdate = true;
    nadeTrackColAttr.needsUpdate = true;
    nadeTrackLine.visible = true;
  }
  // Phase 5E: Zeus x27 高压电击弧池
  const ZEUS_POOL = 4, ZEUS_VERTS = 15;
  const zeusArcs = [];
  const SHOCK_POOL = 6;
  const shockRings = [];
  const RIPPLE_POOL = 24;
  const rippleRings = [];
  const smokes = [], fires = [];
  let lastSimTime = 0;

  function getDecorScale() {
    if (typeof window !== 'undefined' && window.AdaptiveGfx && typeof window.AdaptiveGfx.getDecorScale === 'function') {
      const s = Number(window.AdaptiveGfx.getDecorScale());
      if (Number.isFinite(s)) return clamp(s, 0.15, 1.0);
    }
    return 1.0;
  }

  // F06 核心不透明战术烟团生成（绝不受 AdaptiveGfx/decorScale 削弱，重连/迟加入立即预填充）
  function spawnSmokeCorePuff(s, cellIdx, initialAge) {
    if (!smokeSys || !s) return;
    const volCells = s.vol && Array.isArray(s.vol.cells) && s.vol.cells.length ? s.vol.cells : null;
    const age = Math.max(0, Number(initialAge) || 0);
    const totalLife = Math.max(1.2, (s.life || 18) + rand(-0.35, 0.65));
    const initLife = age > 0 ? Math.min(age, Math.max(0.15, totalLife - 0.35)) : 0;
    if (volCells) {
      const cell = volCells[cellIdx % volCells.length];
      const hFrac = clamp((cell.y - s.pos.y) / Math.max(1, s.maxR * 0.9), 0, 1);
      const g = 0.64 + hFrac * 0.22 + Math.random() * 0.08;
      // 重连/已扩散烟团直接定位于单元格内，零漂移；实时投放带轻微膨胀初速
      const vx = age > 0.3 ? rand(-0.08, 0.08) : rand(-0.26, 0.26);
      const vy = age > 0.3 ? rand(0.01, 0.07) : rand(0.04, 0.24);
      const vz = age > 0.3 ? rand(-0.08, 0.08) : rand(-0.26, 0.26);
      smokeSys.spawnTagged(
        s.id, true, initLife,
        cell.x + rand(-0.22, 0.22), cell.y + rand(-0.18, 0.22), cell.z + rand(-0.22, 0.22),
        vx, vy, vz,
        totalLife, 1.45, rand(2.65, 3.55), -1, rand(-0.14, 0.14),
        0.92, g, g * 0.995, g * 0.975, 1.55, 0, 1, 0.06,
      );
    } else {
      const a = (cellIdx * 2.399963) + rand(-0.18, 0.18);
      const rr = Math.sqrt(((cellIdx % 24) + 0.5) / 24) * s.maxR * 0.92;
      const yy = Math.pow(Math.random(), 0.7) * s.maxR * 0.92;
      const hFrac = clamp(yy / Math.max(1, s.maxR * 0.95), 0, 1);
      const g = 0.64 + hFrac * 0.22 + Math.random() * 0.08;
      const ca = Math.cos(a), sa = Math.sin(a);
      const px = age > 0.3 ? s.pos.x + ca * rr : s.pos.x + ca * rr * 0.2;
      const py = age > 0.3 ? s.pos.y + 0.4 + yy : s.pos.y + 0.4;
      const pz = age > 0.3 ? s.pos.z + sa * rr : s.pos.z + sa * rr * 0.2;
      const vx = age > 0.3 ? rand(-0.08, 0.08) : ca * rr * 1.1;
      const vy = age > 0.3 ? rand(0.01, 0.08) : yy * 1.25;
      const vz = age > 0.3 ? rand(-0.08, 0.08) : sa * rr * 1.1;
      smokeSys.spawnTagged(
        s.id, true, initLife,
        px, py, pz,
        vx, vy, vz,
        totalLife, 1.35, rand(2.8, 3.85), -1, rand(-0.15, 0.15),
        0.90, g, g * 0.995, g * 0.975, 1.35, 0, 1, 0.06,
      );
    }
  }

  // F06 统一时钟 HE 爆轰驱散视觉同步：与 VolumetricUtil.isLineBlockedBySmoke 逐帧对应清除与回填
  function applySmokeDisruptionsToParticles(s, clockNow) {
    if (!smokeSys || !s) return;
    const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
    const disruptions = (s.vol && Array.isArray(s.vol.disruptions) && s.vol.disruptions.length) ? s.vol.disruptions : null;
    const n = smokeSys.n;
    const ownerId = smokeSys.ownerId;
    const p = smokeSys.p;
    const visMod = smokeSys.visMod;
    const disp = smokeSys.disp;
    for (let i = 0; i < n; i++) {
      if (ownerId[i] !== s.id) continue;
      const k = i * 3;
      let vis = 1.0;
      let offX = 0, offY = 0, offZ = 0;
      if (VU && disruptions) {
        const px = p[k], py = p[k + 1], pz = p[k + 2];
        for (let di = 0; di < disruptions.length; di++) {
          const d = disruptions[di];
          const fac = VU.getDisruptionFactor(d, clockNow);
          if (fac <= 0.001) continue;
          const dx = px - d.x;
          const dy = (py - d.y) * 0.85;
          const dz = pz - d.z;
          const dist = Math.hypot(dx, dy, dz);
          const effR = (Number(d.radius) || 4.2) * (0.45 + 0.55 * fac);
          if (dist <= effR) {
            // fac >= 0.45 与 VolumetricUtil.isPointDisrupted 完全一致：窗口开启期间核心烟团完全清除，回填期平滑再生
            const clearAmt = fac >= 0.45 ? 1.0 : smoothstep(0.04, 0.45, fac);
            const nextVis = 1.0 - clearAmt;
            if (nextVis < vis) vis = nextVis;
            if (dist > 1e-4 && clearAmt > 0.01) {
              const push = clearAmt * Math.min(1.4, (effR - dist) * 0.52);
              offX += (dx / dist) * push;
              offY += ((py - d.y) / dist) * push * 0.35;
              offZ += (dz / dist) * push;
            }
          }
        }
      }
      visMod[i] = vis;
      disp[k] = offX;
      disp[k + 1] = offY;
      disp[k + 2] = offZ;
    }
  }

  function resolveSurfaceType(pos, matKey) {
    if (pos && curWorld && typeof curWorld.getSurfaceType === 'function') {
      const st = curWorld.getSurfaceType(pos.x, pos.y, pos.z);
      if (typeof st === 'string' && st) return st;
    }
    const k = String(matKey || '').toLowerCase();
    if (k === 'water' || k === 'shallow_water' || k === 'puddle') return 'water';
    if (k === 'sand' || k === 'mars_sand' || k === 'desert') return 'sand';
    if (k === 'snow') return 'snow';
    if (k === 'ice') return 'ice';
    const fx = (typeof MATS !== 'undefined' && MATS[k]) ? MATS[k].fx : '';
    if (fx === 'sand' || fx === 'mars') return 'sand';
    if (fx) return fx;
    return 'stone';
  }

  function spawnRippleRing(x, y, z, maxR = 1.15, dur = 0.85, opacity = 0.62) {
    if (!rippleRings.length) return;
    let rr = null;
    for (let i = 0; i < rippleRings.length; i++) {
      if (!rippleRings[i].active) { rr = rippleRings[i]; break; }
      if (!rr || rippleRings[i].t > rr.t) rr = rippleRings[i];
    }
    if (!rr) return;
    rr.active = true;
    rr.t = 0;
    rr.dur = Math.max(0.25, dur);
    rr.maxR = Math.max(0.3, maxR);
    rr.baseOp = opacity;
    // AGENTS.md：贴地/贴水涟漪环抬离 >= 0.026m + polygonOffset 彻底杜绝 Z-fighting
    rr.mesh.position.set(x, y + 0.028, z);
    rr.mesh.scale.setScalar(0.14);
    rr.mat.opacity = opacity;
    rr.mesh.visible = true;
  }
  const tmpHit = {};
  const _shellHit = {};
  let _lastShellSndMs = 0;
  function shellSurfaceGroup(matName) {
    const k = String(matName || '').toLowerCase();
    if (k === 'metal' || k === 'ship_deck' || k === 'ship_floor' || k === 'cyber_panel' || k === 'orbital_deck' || k === 'darkmetal' || k === 'paint') return 'metal';
    if (k === 'wood' || k === 'crate' || k === 'door' || k === 'beam' || k === 'rubber' || k === 'cloth') return 'wood';
    if (k === 'sand' || k === 'mars_sand' || k === 'snow' || k === 'sack') return 'sand';
    return 'hard';
  }
  const SHELL_COLORS = {
    pistol: [0.88, 0.72, 0.36],
    rifle: [0.85, 0.66, 0.30],
    sniper: [0.92, 0.76, 0.34],
    shotgun: [0.76, 0.16, 0.14],
  };
  const SHELL_SCALES = {
    pistol: [0.78, 0.90, 0.90],
    rifle: [1.05, 1.0, 1.0],
    sniper: [1.38, 1.18, 1.18],
    shotgun: [1.22, 1.38, 1.38],
  };
  const _shellCol = new THREE.Color();
  const _shellUp = new THREE.Vector3(), _shellRight = new THREE.Vector3(), _shellFwd = new THREE.Vector3();
  // G03 丢弃空弹匣池（预分配小池，零碰撞，回合切换清空，绝不累积）
  const MAG_POOL_MAX = 16;
  const magPool = [];
  let magMeshMap = null;
  let magGroup = null;
  const MAG_SPECS = {
    rifle: [0.032, 0.145, 0.068],
    pistol: [0.024, 0.095, 0.040],
    sniper: [0.038, 0.132, 0.096],
    drum: [0.056, 0.138, 0.138],
    box: [0.092, 0.132, 0.118],
  };
  const _magHit = {};
  const _magCol = new THREE.Color();
  const WHITE_RGB = [1, 1, 1];
  const BLOOD_POOL_RGB = [0.76, 0.76, 0.76];
  const SCORCH_FIRE_RGB = [0.78, 0.70, 0.64];
  const SEA_DUST_RGB = [0.68, 0.74, 0.80];
  const DUST = {
    stone: [0.62, 0.55, 0.46],
    sand: [0.6, 0.5, 0.36],
    mars: [0.74, 0.34, 0.20],
    snow: [0.88, 0.94, 1.0],
    ice: [0.72, 0.88, 1.0],
    wood: [0.42, 0.32, 0.22],
    metal: [0.35, 0.34, 0.33],
  };
  const HOLE_TINT = {
    stone: [0.88, 0.86, 0.84],
    sand: [0.84, 0.76, 0.68],
    mars: [0.76, 0.46, 0.34],
    snow: [0.68, 0.78, 0.92],
    ice: [0.60, 0.78, 0.94],
    wood: [0.72, 0.56, 0.42],
    metal: [0.48, 0.52, 0.58],
  };
  const _zDir = new THREE.Vector3(), _zU = new THREE.Vector3(), _zV = new THREE.Vector3();

  function fillZeusBolt(arr, from, to, u, v, amp) {
    const N = ZEUS_VERTS - 1;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const env = (i === 0 || i === N) ? 0 : Math.sin(t * Math.PI);
      const ju = (Math.random() - 0.5) * 2 * amp * env;
      const jv = (Math.random() - 0.5) * 2 * amp * env;
      const k = i * 3;
      arr[k] = from.x + (to.x - from.x) * t + u.x * ju + v.x * jv;
      arr[k + 1] = from.y + (to.y - from.y) * t + u.y * ju + v.y * jv;
      arr[k + 2] = from.z + (to.z - from.z) * t + u.z * ju + v.z * jv;
    }
  }

  function jitterZeusArc(arc) {
    _zDir.subVectors(arc.to, arc.from);
    const L = _zDir.length();
    if (L < 1e-4) return;
    _zDir.multiplyScalar(1 / L);
    if (Math.abs(_zDir.y) < 0.92) _zU.set(0, 1, 0).cross(_zDir).normalize();
    else _zU.set(1, 0, 0).cross(_zDir).normalize();
    _zV.crossVectors(_zDir, _zU).normalize();
    const ampCore = Math.min(0.24, Math.max(0.05, L * 0.065));
    const ampSub = Math.min(0.42, Math.max(0.09, L * 0.12));
    fillZeusBolt(arc.corePos, arc.from, arc.to, _zU, _zV, ampCore);
    fillZeusBolt(arc.sub1Pos, arc.from, arc.to, _zU, _zV, ampSub);
    fillZeusBolt(arc.sub2Pos, arc.from, arc.to, _zU, _zV, ampSub * 0.85);
    arc.coreAttr.needsUpdate = true;
    arc.sub1Attr.needsUpdate = true;
    arc.sub2Attr.needsUpdate = true;
  }

  const api = {
    smokes,
    fires,
    init(sc, w) {
      scene = sc; curWorld = w;
      const S = Tex.sprites;
      P = new ParticleSys(scene, 3000, false, S.atlas, false);
      PA = new ParticleSys(scene, 1500, true, S.atlas, false);
      smokeSys = new ParticleSys(scene, 1200, false, S.atlas, true);
      smokeSys.mesh.renderOrder = 12;
      holes = new DecalSet(scene, S.hole, 320, { roughness: 0.95, envMapIntensity: 0.14 });
      blood = new DecalSet(scene, S.blood, 80, { roughness: 0.28, envMapIntensity: 0.65 });
      scorch = new DecalSet(scene, S.scorch, 24, { roughness: 0.96, envMapIntensity: 0.12 });
      slashMarks = new DecalSet(scene, S.slashMark || S.hole, 96, { roughness: 0.80, envMapIntensity: 0.28 });
      // 曳光（高能 HDR 金白光芯，锐利触发 Bloom 且双面防掠射消失）
      for (let i = 0; i < 40; i++) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: S.tracer, color: new THREE.Color(9.5, 6.8, 3.2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
        m.visible = false; m.frustumCulled = false; m.matrixAutoUpdate = false; m.renderOrder = 13;
        scene.add(m);
        tracers.push({ mesh: m, start: new THREE.Vector3(), dir: new THREE.Vector3(), len: 0, head: 0, active: false, speed: 380 });
      }
      // 弹壳池（预分配对象，零运行时 GC，支持 instanceColor 区分铜壳/红色霰弹壳）
      const sg = new THREE.CylinderGeometry(0.0055, 0.0055, 0.039, 8); sg.rotateZ(Math.PI / 2);
      shellMesh = new THREE.InstancedMesh(sg, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.85 }), SHELL_MAX);
      shellMesh.count = 0; shellMesh.frustumCulled = false; shellMesh.castShadow = false;
      shellMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(SHELL_MAX * 3).fill(1), 3);
      scene.add(shellMesh);
      shellPool.length = 0;
      for (let i = 0; i < SHELL_MAX; i++) {
        shellPool.push({
          p: new THREE.Vector3(), v: new THREE.Vector3(),
          r: new THREE.Euler(), w: new THREE.Vector3(),
          life: 0, bounces: 0, rest: false, big: false, kind: 'rifle',
        });
      }
      shellCount = 0; prevShellCount = 0;
      // G03 丢弃空弹匣池（零碰撞，低画质自动减半）
      if (magGroup) scene.remove(magGroup);
      magGroup = new THREE.Group();
      scene.add(magGroup);
      magPool.length = 0;
      magMeshMap = {
        rifle: new THREE.BoxGeometry(MAG_SPECS.rifle[0], MAG_SPECS.rifle[1], MAG_SPECS.rifle[2]),
        pistol: new THREE.BoxGeometry(MAG_SPECS.pistol[0], MAG_SPECS.pistol[1], MAG_SPECS.pistol[2]),
        sniper: new THREE.BoxGeometry(MAG_SPECS.sniper[0], MAG_SPECS.sniper[1], MAG_SPECS.sniper[2]),
        drum: new THREE.CylinderGeometry(MAG_SPECS.drum[1] * 0.5, MAG_SPECS.drum[1] * 0.5, MAG_SPECS.drum[0], 12),
        box: new THREE.BoxGeometry(MAG_SPECS.box[0], MAG_SPECS.box[1], MAG_SPECS.box[2]),
      };
      magMeshMap.drum.rotateZ(Math.PI / 2);
      for (let i = 0; i < MAG_POOL_MAX; i++) {
        const mm = new THREE.Mesh(
          magMeshMap.rifle,
          new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.58, metalness: 0.55, transparent: true, opacity: 1 }),
        );
        mm.visible = false; mm.castShadow = false; mm.receiveShadow = true;
        magGroup.add(mm);
        magPool.push({
          mesh: mm, active: false, rest: false, style: 'rifle',
          p: new THREE.Vector3(), v: new THREE.Vector3(),
          r: new THREE.Euler(), w: new THREE.Vector3(),
          life: 0, bounces: 0,
        });
      }
      // 第三人称枪口焰
      for (let i = 0; i < 10; i++) {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: S.flash, color: new THREE.Color(8.5, 6.0, 2.8), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
        sp.visible = false; scene.add(sp); flashes.push({ sp, t: 0 });
      }
      // 动态点光源池（常驻，避免着色器重编译）
      for (let i = 0; i < 2; i++) {
        const l = new THREE.PointLight(0xffb45a, 0, 9, 2); l.position.set(0, -100, 0);
        scene.add(l); lights.push({ l, t: 0, dur: 0.05, peak: 0 });
      }
      // 燃烧弹常驻火光
      fireLight = new THREE.PointLight(0xff6b1c, 0, 14, 2);
      fireLight.position.set(0, -100, 0);
      scene.add(fireLight);
      // 靶场 2.0 3D 弹着标记池
      const imat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.82, depthWrite: false });
      impactMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.085, 0.085, 0.085), imat, IMPACT_MAX);
      impactMesh.count = 0; impactMesh.frustumCulled = false; impactMesh.renderOrder = 9;
      impactMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(IMPACT_MAX * 3).fill(1), 3);
      scene.add(impactMesh);
      // Phase 5C：靶场 3.0 3D 抛物线预览线 + 落点光环（预分配固定缓冲，零逐帧几何分配）
      trajPos = new Float32Array(TRAJ_MAX * 3);
      trajCol = new Float32Array(TRAJ_MAX * 3);
      trajGeo = new THREE.BufferGeometry();
      trajPosAttr = new THREE.BufferAttribute(trajPos, 3).setUsage(THREE.DynamicDrawUsage);
      trajColAttr = new THREE.BufferAttribute(trajCol, 3).setUsage(THREE.DynamicDrawUsage);
      trajGeo.setAttribute('position', trajPosAttr);
      trajGeo.setAttribute('color', trajColAttr);
      trajGeo.setDrawRange(0, 0);
      const trajMat = new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: 0.92,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      trajLine = new THREE.Line(trajGeo, trajMat);
      trajLine.visible = false; trajLine.frustumCulled = false; trajLine.renderOrder = 14;
      scene.add(trajLine);

      const outerRG = new THREE.RingGeometry(0.32, 0.44, 32);
      outerRG.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.85, 1.32, 0.42), transparent: true, opacity: 0.85,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false,
      });
      trajRing = new THREE.Mesh(outerRG, ringMat);
      const innerRG = new THREE.RingGeometry(0.06, 0.13, 20);
      innerRG.rotateX(-Math.PI / 2);
      const innerMesh = new THREE.Mesh(innerRG, new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.45, 1.75, 2.2), transparent: true, opacity: 0.85,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false,
      }));
      trajRing.add(innerMesh);
      trajRing.visible = false; trajRing.frustumCulled = false; trajRing.renderOrder = 14;
      scene.add(trajRing);

      // T05：练习投掷实飞轨迹线 + 反弹点标记池 + 最终落点环（预分配 + polygonOffset 防 Z-fighting）
      nadeTrackPos = new Float32Array(NADE_TRACK_MAX * 3);
      nadeTrackCol = new Float32Array(NADE_TRACK_MAX * 3);
      nadeTrackGeo = new THREE.BufferGeometry();
      nadeTrackPosAttr = new THREE.BufferAttribute(nadeTrackPos, 3).setUsage(THREE.DynamicDrawUsage);
      nadeTrackColAttr = new THREE.BufferAttribute(nadeTrackCol, 3).setUsage(THREE.DynamicDrawUsage);
      nadeTrackGeo.setAttribute('position', nadeTrackPosAttr);
      nadeTrackGeo.setAttribute('color', nadeTrackColAttr);
      nadeTrackGeo.setDrawRange(0, 0);
      nadeTrackLine = new THREE.Line(nadeTrackGeo, new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, opacity: 0.9,
        depthWrite: false,
      }));
      nadeTrackLine.visible = false; nadeTrackLine.frustumCulled = false; nadeTrackLine.renderOrder = 14;
      scene.add(nadeTrackLine);

      bounceMarkers.length = 0;
      const bRingGeo = new THREE.RingGeometry(0.11, 0.21, 20);
      bRingGeo.rotateX(-Math.PI / 2);
      for (let i = 0; i < BOUNCE_MARKER_MAX; i++) {
        const bMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(1.26, 0.86, 0.24),
          transparent: true, opacity: 0.88,
          side: THREE.DoubleSide, depthWrite: false,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        });
        const bm = new THREE.Mesh(bRingGeo, bMat);
        bm.visible = false; bm.frustumCulled = false; bm.renderOrder = 14;
        scene.add(bm);
        bounceMarkers.push(bm);
      }

      const landGeo = new THREE.RingGeometry(0.28, 0.42, 28);
      landGeo.rotateX(-Math.PI / 2);
      nadeLandRing = new THREE.Mesh(landGeo, new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.24, 1.26, 0.78),
        transparent: true, opacity: 0.9,
        side: THREE.DoubleSide, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      nadeLandRing.visible = false; nadeLandRing.frustumCulled = false; nadeLandRing.renderOrder = 14;
      scene.add(nadeLandRing);

      // Phase 5E：Zeus x27 高压电弧池（预分配 4 组 × 3 条折线）
      zeusArcs.length = 0;
      for (let i = 0; i < ZEUS_POOL; i++) {
        const makeLine = (col, op) => {
          const arr = new Float32Array(ZEUS_VERTS * 3);
          const geo = new THREE.BufferGeometry();
          const attr = new THREE.BufferAttribute(arr, 3).setUsage(THREE.DynamicDrawUsage);
          geo.setAttribute('position', attr);
          const mat = new THREE.LineBasicMaterial({
            color: col, transparent: true, opacity: op,
            blending: THREE.AdditiveBlending, depthWrite: false,
          });
          const line = new THREE.Line(geo, mat);
          line.visible = false; line.frustumCulled = false; line.renderOrder = 14;
          scene.add(line);
          return { line, arr, attr, mat, baseOp: op };
        };
        const core = makeLine(new THREE.Color(7.5, 13.0, 18.0), 1.0);
        const sub1 = makeLine(new THREE.Color(1.8, 6.2, 12.5), 0.78);
        const sub2 = makeLine(new THREE.Color(3.2, 8.2, 14.0), 0.65);
        zeusArcs.push({
          coreLine: core.line, corePos: core.arr, coreAttr: core.attr, coreMat: core.mat,
          sub1Line: sub1.line, sub1Pos: sub1.arr, sub1Attr: sub1.attr, sub1Mat: sub1.mat,
          sub2Line: sub2.line, sub2Pos: sub2.arr, sub2Attr: sub2.attr, sub2Mat: sub2.mat,
          from: new THREE.Vector3(), to: new THREE.Vector3(),
          t: 0, dur: 0.22, jitterT: 0, active: false,
        });
      }
      // v5.0：HE 爆轰冲击波环池（零运行时分配）
      shockRings.length = 0;
      const shRingGeo = new THREE.RingGeometry(0.76, 1.0, 32);
      shRingGeo.rotateX(-Math.PI / 2);
      for (let i = 0; i < SHOCK_POOL; i++) {
        const sMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(6.5, 4.0, 1.6),
          transparent: true, opacity: 0.9,
          blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false,
        });
        const mesh = new THREE.Mesh(shRingGeo, sMat);
        mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 14;
        scene.add(mesh);
        shockRings.push({ mesh, mat: sMat, t: 0, dur: 0.34, maxR: 7.5, active: false });
      }
      // F04：水面扩散涟漪环池（预分配，polygonOffset 防共面，亮度严格低于 Bloom 阈值 1.38）
      rippleRings.length = 0;
      const ripGeo = new THREE.RingGeometry(0.78, 1.0, 28);
      ripGeo.rotateX(-Math.PI / 2);
      for (let i = 0; i < RIPPLE_POOL; i++) {
        const rMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(0.86, 0.96, 1.06),
          transparent: true, opacity: 0.6,
          side: THREE.DoubleSide, depthWrite: false,
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        });
        const rMesh = new THREE.Mesh(ripGeo, rMat);
        rMesh.visible = false; rMesh.frustumCulled = false; rMesh.renderOrder = 13;
        scene.add(rMesh);
        rippleRings.push({ mesh: rMesh, mat: rMat, t: 0, dur: 0.85, maxR: 1.15, baseOp: 0.6, active: false });
      }
    },

    setWorld(w) { curWorld = w; },
    setWeather(kind) { weatherKind = kind || 'dust'; wAcc1 = 0; wAcc2 = 0; },

    light(pos, intensity, dur, color = 0xffb45a, dist = 9) {
      let best = lights[0];
      for (const L of lights) if (L.t >= L.dur) { best = L; break; } else if (L.t / L.dur > best.t / best.dur) best = L;
      best.l.position.copy(pos); best.l.color.set(color); best.l.distance = dist; best.peak = intensity; best.t = 0; best.dur = dur;
      best.l.intensity = intensity;
    },

    waterImpact(point, normal) {
      if (!point || !P) return;
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const qMul = (S.quality === 'low' ? 0.5 : 1.0) * getDecorScale();
      const px = point.x, py = point.y, pz = point.z;
      const ny = normal ? Math.max(0.4, normal.y || 1) : 1;
      // 水柱上冲水花颗粒（绝不留固态弹孔贴花）
      const colN = Math.max(2, Math.round(10 * qMul));
      for (let i = 0; i < colN; i++) {
        const sp = rand(2.2, 5.8);
        const sz = rand(0.022, 0.052);
        P.spawnRaw(px + rand(-0.04, 0.04), py + 0.04, pz + rand(-0.04, 0.04),
          rand(-0.85, 0.85), ny * sp, rand(-0.85, 0.85),
          rand(0.32, 0.68), sz, sz * 0.7, -1, rand(-8, 8), 0.78,
          0.78, 0.90, 0.98, 0.65, 11.2, 0, 0);
      }
      const mistN = Math.max(1, Math.round(4 * qMul));
      for (let i = 0; i < mistN; i++) {
        P.spawnRaw(px + rand(-0.06, 0.06), py + 0.08, pz + rand(-0.06, 0.06),
          rand(-0.5, 0.5), rand(1.2, 2.4), rand(-0.5, 0.5),
          rand(0.42, 0.78), 0.10, rand(0.42, 0.68), -1, rand(-0.6, 0.6), 0.36,
          0.84, 0.93, 0.99, 2.4, 1.4, 1, 0);
      }
      spawnRippleRing(px, py, pz, rand(0.95, 1.35), rand(0.75, 1.05), 0.68);
      if (qMul >= 0.5) spawnRippleRing(px, py, pz, rand(0.55, 0.78), rand(0.48, 0.66), 0.46);
    },

    waterStep(pos, speed = 4.0) {
      if (!pos || !P) return;
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const qMul = (S.quality === 'low' ? 0.5 : 1.0) * getDecorScale();
      const px = pos.x, py = pos.y, pz = pos.z;
      const k = clamp(speed / 5.5, 0.35, 1.25);
      // 仅脚踝低位触发水花（y + 0.06..0.16），绝不遮挡第一人称准星
      const n = Math.max(1, Math.round(6 * k * qMul));
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.2831853;
        const r = rand(0.08, 0.24);
        P.spawnRaw(px + Math.cos(a) * r, py + 0.06, pz + Math.sin(a) * r,
          Math.cos(a) * rand(0.7, 1.9) * k, rand(0.8, 1.9) * k, Math.sin(a) * rand(0.7, 1.9) * k,
          rand(0.26, 0.48), rand(0.018, 0.036), 0.012, -1, 0, 0.68,
          0.80, 0.92, 0.99, 0.9, 10.5, 0, 0);
      }
      spawnRippleRing(px, py, pz, lerp(0.65, 1.25, k * 0.7), rand(0.62, 0.92), 0.55);
    },

    sandFootDust(pos, vel, intensity = 0.6) {
      if (!pos || !P) return;
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const qMul = (S.quality === 'low' ? 0.45 : 1.0) * getDecorScale();
      const k = clamp(Number(intensity) || 0.5, 0.2, 1.2);
      const n = Math.max(1, Math.round(3 * k * qMul));
      const vx = vel ? (vel.x || 0) : 0;
      const vz = vel ? (vel.z || 0) : 0;
      const col = weatherKind === 'mars' ? DUST.mars : DUST.sand;
      // 偏移到脚后低位，柔和透明度绝不遮挡准星
      for (let i = 0; i < n; i++) {
        P.spawnRaw(
          pos.x - vx * 0.035 + rand(-0.14, 0.14),
          pos.y + 0.05,
          pos.z - vz * 0.035 + rand(-0.14, 0.14),
          vx * 0.14 + rand(-0.28, 0.28),
          rand(0.12, 0.36) * k,
          vz * 0.14 + rand(-0.28, 0.28),
          rand(0.45, 0.85), 0.10, rand(0.32, 0.54) * k,
          -1, rand(-0.5, 0.5), 0.24 * k,
          col[0], col[1], col[2], 2.5, -0.05, 1, 0,
        );
      }
    },

    impact(point, normal, matKey, dir, noDecal) {
      // F04 表面严格分流：水面命中使用独立水柱+涟漪，绝不混入硬地火花/弹孔
      const surfType = resolveSurfaceType(point, matKey);
      if (surfType === 'water') {
        api.waterImpact(point, normal);
        return;
      }
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const lowQ = S.quality === 'low';
      const fx = (MATS[matKey] || MATS.stone).fx;
      const nx = normal.x, ny = normal.y, nz = normal.z;
      const dust = DUST[fx] || DUST.stone;
      const d0 = dust[0], d1 = dust[1], d2 = dust[2];
      const isDusty = fx === 'sand' || fx === 'mars' || surfType === 'sand';
      const isGlass = matKey === 'glass' || fx === 'glass' || fx === 'ice';
      const px = point.x, py = point.y, pz = point.z;
      // 碎屑（低画质与 AdaptiveGfx 自动减量，5 类材质明显区分：金属火花/石屑尘/木片/沙雾/玻璃晶屑）
      const qMul = (lowQ ? 0.5 : 1.0) * getDecorScale();
      const nChips = Math.max(1, Math.round((fx === 'metal' ? 2 : isGlass ? 8 : isDusty ? 7 : 6) * qMul));
      for (let i = 0; i < nChips; i++) {
        const s = 2 + Math.random() * 4;
        const sz = isGlass ? rand(0.018, 0.042) : rand(0.012, 0.03);
        const c0 = isGlass ? 0.72 : d0 * 0.8, c1 = isGlass ? 0.92 : d1 * 0.8, c2 = isGlass ? 1.0 : d2 * 0.8;
        P.spawnRaw(px + nx * 0.02, py + ny * 0.02, pz + nz * 0.02,
          (nx + rand(-0.7, 0.7)) * s, (ny + rand(-0.2, 1.0)) * s, (nz + rand(-0.7, 0.7)) * s,
          rand(0.4, 0.8), sz, sz, -1, rand(-12, 12), isGlass ? 0.88 : 1, c0, c1, c2, 0.5, 9.8, 3, 0);
      }
      // 尘雾
      const puffs = Math.max(1, Math.round((fx === 'metal' ? 1 : isGlass ? 1 : isDusty ? 4 : 3) * qMul));
      const puffA = isDusty ? 0.55 : isGlass ? 0.28 : 0.42;
      for (let i = 0; i < puffs; i++) {
        const s = rand(0.4, 1.3);
        P.spawnRaw(px + nx * 0.05, py + ny * 0.05, pz + nz * 0.05,
          nx * s + rand(-0.2, 0.2), ny * s + rand(0, 0.4), nz * s + rand(-0.2, 0.2),
          rand(0.7, 1.4), 0.08, rand(0.45, 0.8), -1, rand(-0.6, 0.6), puffA, d0, d1, d2, 2.2, -0.15, 1, 0);
      }
      if (fx === 'metal' || (fx === 'stone' && Math.random() < 0.42)) {
        const isMetal = fx === 'metal';
        const n = Math.max(2, Math.round((isMetal ? 12 : 4) * qMul));
        // 融合入射反射方向与表面法线，令金属跳弹火花呈现 CS2 真实飞溅扇面
        let rx = nx, ry = ny, rz = nz;
        if (dir) {
          const dn = dir.x * nx + dir.y * ny + dir.z * nz;
          rx = nx * 0.55 + (dir.x - 2 * dn * nx) * 0.45;
          ry = ny * 0.55 + (dir.y - 2 * dn * ny) * 0.45;
          rz = nz * 0.55 + (dir.z - 2 * dn * nz) * 0.45;
        }
        for (let i = 0; i < n; i++) {
          const hot = i < (n >> 1);
          const s = isMetal ? rand(4.0, 11.0) : rand(3.0, 8.0);
          PA.spawnRaw(px + nx * 0.015, py + ny * 0.015, pz + nz * 0.015,
            (rx + rand(-0.75, 0.75)) * s, (ry + rand(-0.2, 0.95)) * s, (rz + rand(-0.75, 0.75)) * s,
            hot ? rand(0.11, 0.28) : rand(0.16, 0.42),
            hot ? rand(0.020, 0.038) : rand(0.016, 0.032), 0.005, -1, 0, 1,
            hot ? 13.5 : 11.0, hot ? 9.8 : 5.4, hot ? 4.6 : 1.6, 1.0, 9.8, 2, 0);
        }
        PA.spawnRaw(px + nx * 0.03, py + ny * 0.03, pz + nz * 0.03, 0, 0, 0,
          0.065, isMetal ? 0.11 : 0.09, isMetal ? 0.24 : 0.18, -1, 0, 1,
          isMetal ? 9.5 : 7.5, isMetal ? 6.8 : 5.2, isMetal ? 3.2 : 2.4, 0, 0, 2, 0);
      }
      if (fx === 'wood') {
        for (let i = 0; i < 4; i++) {
          const s = rand(2, 5);
          const sz = rand(0.02, 0.045);
          P.spawnRaw(px, py, pz, (nx + rand(-0.6, 0.6)) * s, (ny + rand(0, 1)) * s, (nz + rand(-0.6, 0.6)) * s,
            rand(0.5, 1.0), sz, sz, -1, rand(-20, 20), 1, 0.55, 0.4, 0.24, 0.4, 9.8, 3, 0);
        }
      }
      if (!noDecal) {
        const decalSz = fx === 'metal' ? rand(0.048, 0.062) : isGlass ? rand(0.09, 0.13) : fx === 'wood' ? rand(0.065, 0.095) : isDusty ? rand(0.075, 0.105) : rand(0.06, 0.09);
        const decalTint = isGlass ? [0.76, 0.94, 1.0] : (HOLE_TINT[fx] || HOLE_TINT.stone);
        holes.add(point, normal, decalSz, decalTint);
      }
    },

    knifeImpact(point, normal, matKey, dir, heavy, slashAngle, noDecal) {
      const fx = (MATS[matKey] || MATS.stone).fx;
      const nx = normal.x, ny = normal.y, nz = normal.z;
      const dust = DUST[fx] || DUST.stone;
      const d0 = dust[0], d1 = dust[1], d2 = dust[2];
      const px = point.x, py = point.y, pz = point.z;
      const isMetal = fx === 'metal';
      const isWood = fx === 'wood';
      const isStone = fx === 'stone' || fx === 'ice';
      // 沿刀刃挥砍切线方向飞溅碎屑与火花，增强劈砍物理实感
      const tx = Math.abs(ny) < 0.9 ? -nz : 1;
      const tz = Math.abs(ny) < 0.9 ? nx : 0;
      const tl = Math.hypot(tx, tz) || 1;
      const ux = tx / tl, uz = tz / tl;
      const sa = Number.isFinite(slashAngle) ? slashAngle : 0.45;
      const cA = Math.cos(sa), sA = Math.sin(sa);

      const nChips = isMetal ? (heavy ? 5 : 3) : (heavy ? 9 : 6);
      for (let i = 0; i < nChips; i++) {
        const s = rand(1.6, heavy ? 5.2 : 3.8);
        const sz = rand(0.012, heavy ? 0.032 : 0.024);
        const along = rand(-0.85, 0.85);
        P.spawnRaw(px + nx * 0.02, py + ny * 0.02, pz + nz * 0.02,
          (nx * 0.85 + ux * along * cA + rand(-0.35, 0.35)) * s,
          (ny * 0.75 + along * sA * 0.65 + rand(0.0, 0.85)) * s,
          (nz * 0.85 + uz * along * cA + rand(-0.35, 0.35)) * s,
          rand(0.32, 0.72), sz, sz, -1, rand(-16, 16), 1,
          isWood ? 0.58 : d0 * 0.85, isWood ? 0.42 : d1 * 0.85, isWood ? 0.24 : d2 * 0.85, 0.55, 9.8, 3, 0);
      }
      const puffs = isMetal ? 1 : (heavy ? 3 : 2);
      for (let i = 0; i < puffs; i++) {
        const s = rand(0.35, 1.15);
        P.spawnRaw(px + nx * 0.04, py + ny * 0.04, pz + nz * 0.04,
          nx * s + rand(-0.22, 0.22), ny * s + rand(0, 0.32), nz * s + rand(-0.22, 0.22),
          rand(0.45, 0.95), 0.06, rand(0.32, heavy ? 0.62 : 0.46), -1, rand(-0.6, 0.6), 0.38, d0, d1, d2, 2.4, -0.12, 1, 0);
      }
      if (isMetal || isStone) {
        const nSparks = isMetal ? (heavy ? 18 : 12) : (heavy ? 9 : 5);
        for (let i = 0; i < nSparks; i++) {
          const hot = i < (nSparks >> 1);
          const s = isMetal ? rand(3.8, heavy ? 11.5 : 8.8) : rand(2.5, heavy ? 7.8 : 5.8);
          const sw = rand(-0.95, 0.95);
          PA.spawnRaw(px + nx * 0.018, py + ny * 0.018, pz + nz * 0.018,
            (nx * 0.62 + ux * sw * cA + rand(-0.4, 0.4)) * s,
            (ny * 0.55 + sw * sA * 0.7 + rand(0.05, 0.85)) * s,
            (nz * 0.62 + uz * sw * cA + rand(-0.4, 0.4)) * s,
            hot ? rand(0.10, 0.24) : rand(0.15, 0.36),
            hot ? rand(0.018, 0.036) : rand(0.014, 0.028), 0.004, -1, 0, 1,
            hot ? 12.5 : 9.8, hot ? 9.0 : 5.0, hot ? 4.2 : 1.5, 1.05, 9.8, 2, 0);
        }
        PA.spawnRaw(px + nx * 0.028, py + ny * 0.028, pz + nz * 0.028, 0, 0, 0,
          0.055, isMetal ? 0.10 : 0.075, isMetal ? 0.22 : 0.16, -1, 0, 0.95,
          isMetal ? 8.8 : 6.4, isMetal ? 6.4 : 4.5, isMetal ? 3.0 : 2.0, 0, 0, 2, 0);
        if (isMetal && heavy) api.light(point, 2.2, 0.06, 0xffd28a, 4.5);
      }
      if (!noDecal && slashMarks) {
        const size = heavy ? rand(0.28, 0.36) : rand(0.20, 0.27);
        const tint = isMetal ? [0.85, 0.90, 0.96] : isWood ? [0.68, 0.52, 0.36] : (HOLE_TINT[fx] || HOLE_TINT.stone);
        slashMarks.add(point, normal, size, tint, sa);
      }
      void dir;
    },

    knifeBlood(point, dir, heavy, backstab) {
      const px = point.x, py = point.y, pz = point.z;
      const dx = dir ? dir.x : 0, dy = dir ? dir.y : 0.1, dz = dir ? dir.z : 1;
      const n = backstab ? 22 : heavy ? 16 : 10;
      for (let i = 0; i < n; i++) {
        const s = rand(1.4, backstab ? 6.4 : heavy ? 5.2 : 3.8);
        const sz = rand(0.016, backstab ? 0.044 : heavy ? 0.038 : 0.030);
        P.spawnRaw(px, py, pz,
          (dx * 0.85 + rand(-0.65, 0.65)) * s,
          (dy * 0.65 + rand(-0.15, 0.72)) * s,
          (dz * 0.85 + rand(-0.65, 0.65)) * s,
          rand(0.28, 0.68), sz, sz, -1, 0, 0.96,
          backstab ? 0.52 : 0.40, 0.018, 0.014, 0.55, 9.8, 0, 0);
      }
      const mistN = backstab ? 6 : heavy ? 4 : 3;
      for (let i = 0; i < mistN; i++) {
        P.spawnRaw(px, py, pz,
          dx * 0.65 + rand(-0.35, 0.35), dy * 0.5 + rand(-0.1, 0.35), dz * 0.65 + rand(-0.35, 0.35),
          rand(0.30, 0.58), 0.07, backstab ? 0.62 : heavy ? 0.50 : 0.36, -1, 0, 0.78,
          0.36, 0.025, 0.018, 2.8, 0, 1, 0);
      }
      if (backstab || heavy) {
        PA.spawnRaw(px, py, pz, 0, 0, 0, 0.065, 0.11, backstab ? 0.32 : 0.24, -1, 0, 0.9,
          backstab ? 6.8 : 4.5, backstab ? 1.4 : 1.0, backstab ? 0.9 : 0.7, 0, 0, 0, 0);
      }
      if (curWorld) {
        const bdy = dy - 0.12;
        const blen = Math.hypot(dx, bdy, dz) || 1;
        const rdx = dx / blen, rdy = bdy / blen, rdz = dz / blen;
        const h = curWorld.raycast(px, py, pz, rdx, rdy, rdz, 2.8, tmpHit, true);
        if (h && !h.box.noDecal) {
          const p = _v2.set(px + rdx * h.t, py + rdy * h.t, pz + rdz * h.t);
          blood.add(p, _v3.set(h.nx, h.ny, h.nz), rand(0.42, backstab ? 1.05 : heavy ? 0.88 : 0.64), WHITE_RGB);
        }
      }
    },

    blood(point, dir, big) {
      const px = point.x, py = point.y, pz = point.z;
      const dx = dir.x, dy = dir.y, dz = dir.z;
      const n = big ? 14 : 7;
      for (let i = 0; i < n; i++) {
        const s = rand(1, 4.5);
        const sz = rand(0.015, 0.035);
        P.spawnRaw(px, py, pz, (dx + rand(-0.5, 0.5)) * s, (dy + rand(-0.3, 0.6)) * s, (dz + rand(-0.5, 0.5)) * s,
          rand(0.3, 0.7), sz, sz, -1, 0, 0.95, 0.35, 0.02, 0.015, 0.6, 9.8, 0, 0);
      }
      const mistN = big ? 4 : 2;
      const mistS1 = big ? 0.5 : 0.32;
      for (let i = 0; i < mistN; i++) {
        P.spawnRaw(px, py, pz, dx * 0.8 + rand(-0.3, 0.3), dy * 0.8 + rand(-0.1, 0.3), dz * 0.8 + rand(-0.3, 0.3),
          rand(0.35, 0.6), 0.06, mistS1, -1, 0, 0.75, 0.32, 0.03, 0.02, 3, 0, 1, 0);
      }
      // 墙上溅血（先归一化方向，确保射线距离与落点精确）
      if (curWorld) {
        const bdy = dy - 0.15;
        const blen = Math.hypot(dx, bdy, dz) || 1;
        const rdx = dx / blen, rdy = bdy / blen, rdz = dz / blen;
        const h = curWorld.raycast(px, py, pz, rdx, rdy, rdz, 2.6, tmpHit, true);
        if (h && !h.box.noDecal) {
          const p = _v2.set(px + rdx * h.t, py + rdy * h.t, pz + rdz * h.t);
          blood.add(p, _v3.set(h.nx, h.ny, h.nz), rand(0.35, big ? 0.9 : 0.6), WHITE_RGB);
        }
      }
    },
    bloodPool(pos) {
      blood.add(_v2.set(pos.x, pos.y + 0.01, pos.z), _v3.set(0, 1, 0), rand(0.8, 1.3), BLOOD_POOL_RGB);
    },
    headshotSpark(point, dir, armored) {
      if (!point) return;
      const px = point.x, py = point.y, pz = point.z;
      const dx = dir ? dir.x : 0, dy = dir ? dir.y : 0.2, dz = dir ? dir.z : 1;
      if (armored) {
        // CS2 风格头盔击穿金白炽热火花 + 双层核心闪光，通透触发 HDR Bloom
        for (let i = 0; i < 16; i++) {
          const hot = i < 8;
          const s = rand(4.0, 10.5);
          PA.spawnRaw(px, py, pz,
            (-dx * 0.45 + rand(-0.9, 0.9)) * s, rand(0.25, 1.15) * s, (-dz * 0.45 + rand(-0.9, 0.9)) * s,
            hot ? rand(0.12, 0.26) : rand(0.16, 0.36),
            hot ? rand(0.024, 0.048) : rand(0.018, 0.036), 0.005, -1, 0, 1,
            hot ? 16.0 : 13.5, hot ? 12.5 : 7.6, hot ? 6.2 : 2.2, 1.15, 9.8, 2, 0);
        }
        PA.spawnRaw(px, py, pz, 0, 0, 0, 0.075, 0.14, 0.34, -1, 0, 1, 14.5, 11.2, 5.4, 0, 0, 2, 0);
        PA.spawnRaw(px, py, pz, 0, 0, 0, 0.10, 0.20, 0.42, -1, 0, 0.85, 8.0, 5.2, 1.8, 0, 0, 0, 0);
      } else {
        PA.spawnRaw(px, py, pz, 0, 0, 0, 0.07, 0.13, 0.26, -1, 0, 1, 7.5, 1.6, 1.0, 0, 0, 0, 0);
      }
      const bloodN = armored ? 8 : 10;
      for (let i = 0; i < bloodN; i++) {
        const s = rand(2.2, 6.2);
        const sz = rand(0.022, 0.046);
        P.spawnRaw(px, py, pz,
          (dx + rand(-0.6, 0.6)) * s, (dy + rand(0.0, 0.75)) * s, (dz + rand(-0.6, 0.6)) * s,
          rand(0.28, 0.58), sz, sz, -1, 0, 0.98, 0.55, 0.02, 0.015, 0.5, 9.8, 0, 0);
      }
    },

    tracer(from, to, speed = 380) {
      let t = tracers.find((x) => !x.active) || tracers[(Math.random() * tracers.length) | 0];
      t.start.copy(from); t.dir.subVectors(to, from); t.len = t.dir.length();
      if (t.len < 1) return;
      t.dir.multiplyScalar(1 / t.len); t.head = 0; t.active = true; t.speed = speed;
      t.mesh.visible = true;
    },

    shellSurfaceGroup,

    dropMag(pos, quat, vel, style = 'rifle') {
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      if (S.v8FeelFx === false || !magGroup || !magPool.length) return null;
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return null;
      const cap = S.quality === 'low' ? 8 : MAG_POOL_MAX;
      let slot = null, oldest = null, maxLife = -1;
      for (let i = 0; i < cap; i++) {
        const it = magPool[i];
        if (!it.active) { slot = it; break; }
        if (it.life > maxLife) { maxLife = it.life; oldest = it; }
      }
      if (!slot) slot = oldest || magPool[0];
      const st = MAG_SPECS[style] ? style : 'rifle';
      slot.active = true; slot.rest = false; slot.style = st;
      slot.life = 0; slot.bounces = 0;
      if (magMeshMap && magMeshMap[st]) slot.mesh.geometry = magMeshMap[st];
      slot.p.copy(pos);
      if (vel) slot.v.copy(vel); else slot.v.set(rand(-0.35, 0.35), 0.35, rand(-0.35, 0.35));
      if (quat) slot.r.setFromQuaternion(quat); else slot.r.set(rand(0, 1), rand(0, 3), rand(-0.5, 0.5));
      slot.w.set(rand(-6, 6), rand(-4, 4), rand(-7, 7));
      slot.mesh.material.color.copy(_magCol.setHex(st === 'box' ? 0x4b5340 : st === 'drum' ? 0x1e222a : 0x2a2e36));
      slot.mesh.material.opacity = 1;
      slot.mesh.position.copy(slot.p);
      slot.mesh.rotation.copy(slot.r);
      slot.mesh.visible = true;
      return slot;
    },

    activeDroppedMagCount() {
      let c = 0;
      for (let i = 0; i < magPool.length; i++) if (magPool[i].active) c++;
      return c;
    },

    shell(pos, vel, big, opts) {
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const feelOn = S.v8FeelFx !== false;
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let kind = (opts && opts.kind) || (big ? 'sniper' : 'rifle');
      const vUse = vel ? vel.clone() : new THREE.Vector3(1.2, 0.9, 0);
      if (feelOn && !(opts && opts.fromBolt) && typeof ViewModel !== 'undefined' && ViewModel.getLastEjectMeta && ViewModel.getShellProfile) {
        const meta = ViewModel.getLastEjectMeta();
        if (meta && (nowMs - meta.time) < 48 && pos && meta.pos && pos.distanceToSquared(meta.pos) < 0.25) {
          const prof = ViewModel.getShellProfile(meta.wid);
          if (prof.mode === 'none') return;
          if (prof.mode === 'bolt') {
            ViewModel.queueBoltShell(meta.wid, meta.gen, prof.delay, prof.kind);
            return;
          }
          kind = prof.kind || kind;
          const cam = (typeof ViewModel !== 'undefined' && ViewModel._activeInstance && ViewModel._activeInstance.camera) || null;
          const vCam = (typeof window !== 'undefined' && window.__engine && window.__engine.camera) || cam;
          if (vCam && vCam.quaternion) {
            _shellRight.set(1, 0, 0).applyQuaternion(vCam.quaternion);
            _shellUp.set(0, 1, 0).applyQuaternion(vCam.quaternion);
            _shellFwd.set(0, 0, -1).applyQuaternion(vCam.quaternion);
            const sx = prof.mode === 'dual'
              ? (meta.dualSide === 1 ? -1 : 1)
              : (meta.lh ? -1 : 1);
            if (prof.mode === 'bottom') {
              vUse.set(0, 0, 0)
                .addScaledVector(_shellRight, rand(-0.22, 0.22) + prof.spdR * sx)
                .addScaledVector(_shellUp, prof.spdU * rand(0.9, 1.15))
                .addScaledVector(_shellFwd, prof.spdB * rand(0.8, 1.2));
            } else {
              vUse.set(0, 0, 0)
                .addScaledVector(_shellRight, prof.spdR * sx * rand(0.88, 1.18))
                .addScaledVector(_shellUp, prof.spdU * rand(0.85, 1.2))
                .addScaledVector(_shellFwd, prof.spdB * rand(0.75, 1.25));
            }
          }
        }
      }
      const cap = S.quality === 'low' ? Math.min(48, SHELL_MAX) : SHELL_MAX;
      let s;
      if (shellCount < cap) {
        s = shellPool[shellCount++];
      } else {
        let oldest = 0, maxLife = -1;
        const limit = Math.min(shellCount, cap);
        for (let i = 0; i < limit; i++) {
          if (shellPool[i].life > maxLife) { maxLife = shellPool[i].life; oldest = i; }
        }
        s = shellPool[oldest];
      }
      s.p.copy(pos); s.v.copy(vUse);
      s.r.set(rand(0, 6), rand(0, 6), rand(0, 6));
      s.w.set(rand(-25, 25), rand(-25, 25), rand(-25, 25));
      s.life = 0; s.bounces = 0; s.rest = false; s.big = !!big; s.kind = kind;
    },

    muzzle(pos, scale = 1) {
      const f = flashes.find((x) => !x.sp.visible) || flashes[0];
      f.sp.position.copy(pos); f.sp.scale.setScalar(0.45 * scale * rand(0.85, 1.2)); f.sp.material.rotation = Math.random() * 6.28;
      f.sp.material.opacity = 1;
      f.sp.visible = true; f.t = 0;
    },

    // G02 枪管余热上升细烟（仅写入视觉粒子池 P，绝不污染 Effects.smokes 与战术遮挡 smokeBlocks）
    muzzleWisp(pos, heat = 0.5, opts = {}) {
      if (!P || !pos) return;
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      if (S.v8FeelFx === false) return;
      const h = clamp(Number(heat) || 0, 0, 1);
      if (h < 0.25) return;
      const scoped = !!(opts && opts.scoped);
      const op = clamp((0.05 + h * 0.11) * (scoped ? 0.35 : 1), 0.02, 0.16);
      P.spawnRaw(
        pos.x + rand(-0.012, 0.012), pos.y + 0.02 + (scoped ? 0.04 : 0), pos.z + rand(-0.012, 0.012),
        rand(-0.08, 0.08), rand(0.28, 0.52), rand(-0.08, 0.08),
        rand(0.55, 0.95), 0.022, rand(0.085, 0.14),
        -1, rand(-0.8, 0.8), op,
        0.78, 0.80, 0.84, 1.6, -0.35, 1, 0,
      );
    },

    slideDust(pos, vel) {
      const surf = resolveSurfaceType(pos);
      if (surf === 'water') {
        api.waterStep(pos, vel ? Math.hypot(vel.x || 0, vel.z || 0) : 5.5);
        return;
      }
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const qMul = (S.quality === 'low' ? 0.45 : 1.0) * getDecorScale();
      const isSand = surf === 'sand';
      const col = surf === 'snow' || weatherKind === 'snow'
        ? DUST.snow
        : (weatherKind === 'mars' ? DUST.mars : (isSand ? DUST.sand : (weatherKind === 'sea' ? SEA_DUST_RGB : DUST.stone)));
      const count = Math.max(1, Math.round((isSand ? 3 : 2) * qMul));
      for (let i = 0; i < count; i++) {
        P.spawnRaw(pos.x + rand(-0.2, 0.2), pos.y + 0.05, pos.z + rand(-0.2, 0.2),
          vel.x * 0.22 + rand(-0.32, 0.32), rand(0.16, isSand ? 0.52 : 0.38), vel.z * 0.22 + rand(-0.32, 0.32),
          rand(0.55, 1.05), 0.12, rand(0.45, isSand ? 0.82 : 0.65), -1, 0, isSand ? 0.30 : 0.22, col[0], col[1], col[2], 2.2, -0.08, 1, 0);
      }
    },
    landDust(pos, k) {
      const surf = resolveSurfaceType(pos);
      if (surf === 'water') {
        api.waterStep(pos, 5.2 * clamp(Number(k) || 0.7, 0.4, 1.3));
        return;
      }
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const qMul = (S.quality === 'low' ? 0.5 : 1.0) * getDecorScale();
      const isSand = surf === 'sand';
      const col = surf === 'snow' || weatherKind === 'snow'
        ? DUST.snow
        : (weatherKind === 'mars' ? DUST.mars : (isSand ? DUST.sand : (weatherKind === 'sea' ? SEA_DUST_RGB : DUST.stone)));
      const n = Math.max(2, Math.round((isSand ? 7 : 5) * qMul));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 6.2831853;
        P.spawnRaw(pos.x, pos.y + 0.05, pos.z, Math.cos(a) * 1.2 * k, isSand ? 0.22 : 0.16, Math.sin(a) * 1.2 * k,
          0.68, 0.11, isSand ? 0.54 : 0.42, -1, 0, (isSand ? 0.28 : 0.20) * k, col[0], col[1], col[2], 3, 0, 1, 0);
      }
    },

    explosion(pos) {
      const px = pos.x, py = pos.y, pz = pos.z;
      // 核心致死闪光与高能破片爆轰
      PA.spawnRaw(px, py + 0.35, pz, 0, 0, 0, 0.14, 1.05, 3.6, -1, 0, 1, 20, 13.0, 5.2, 0, 0, 0, 0);
      PA.spawnRaw(px, py + 0.28, pz, 0, 0, 0, 0.22, 0.7, 2.8, -1, 0, 0.9, 14, 6.2, 1.6, 0, 0, 1, 0);
      for (let i = 0; i < 34; i++) {
        const d = _v1.set(rand(-1, 1), rand(0.08, 1.25), rand(-1, 1)).normalize(); const s = rand(2.5, 11.5);
        PA.spawnRaw(px, py + 0.2, pz, d.x * s, d.y * s, d.z * s,
          rand(0.26, 0.65), rand(0.55, 1.05), rand(1.6, 2.8), -1, rand(-2.5, 2.5), 1, 11.5, 5.2, 1.45, 3.8, 0, 1, 0);
      }
      for (let i = 0; i < 28; i++) {
        const d = _v1.set(rand(-1, 1), rand(0.2, 1.45), rand(-1, 1)).normalize(); const s = rand(1.2, 6.0);
        P.spawnRaw(px, py + 0.3, pz, d.x * s, d.y * s, d.z * s,
          rand(1.9, 3.4), rand(0.85, 1.3), rand(2.8, 4.6), -1, rand(-0.6, 0.6), 0.68, 0.16, 0.15, 0.14, 2.1, -0.4, 1, 0);
      }
      for (let i = 0; i < 34; i++) {
        const d = _v1.set(rand(-1, 1), rand(0.25, 1.5), rand(-1, 1)).normalize(); const s = rand(6, 18);
        const sz = rand(0.032, 0.085);
        P.spawnRaw(px, py + 0.2, pz, d.x * s, d.y * s, d.z * s,
          rand(0.85, 1.7), sz, sz, -1, rand(-18, 18), 1, 0.28, 0.24, 0.18, 0.55, 9.8, 3, 0);
      }
      for (let i = 0; i < 32; i++) {
        const d = _v1.set(rand(-1, 1), rand(0, 1.4), rand(-1, 1)).normalize(); const s = rand(10, 26);
        PA.spawnRaw(px, py + 0.22, pz, d.x * s, d.y * s, d.z * s,
          rand(0.28, 0.78), 0.048, 0.012, -1, 0, 1, 16.0, 9.2, 3.0, 1.1, 9.8, 2, 0);
      }
      // 冲击波扩展环
      let sr = shockRings.find((x) => !x.active) || shockRings[0];
      if (sr) {
        sr.active = true; sr.t = 0; sr.dur = 0.34; sr.maxR = 7.8;
        sr.mesh.position.set(px, py + 0.18, pz);
        sr.mesh.scale.setScalar(0.35);
        sr.mat.color.setRGB(7.5, 4.4, 1.8);
        sr.mat.opacity = 0.92;
        sr.mesh.visible = true;
      }
      api.light(_v2.set(px, py + 0.85, pz), 38, 0.38, 0xffa040, 24);
      if (curWorld) {
        const h = curWorld.raycast(px, py + 0.3, pz, 0, -1, 0, 2, tmpHit, true);
        if (h) scorch.add(_v2.set(px, py + 0.3 - h.t, pz), _v3.set(0, 1, 0), rand(2.8, 3.8), WHITE_RGB);
      }
    },
    // v5.0：可破坏钢化玻璃 / 通风口碎裂特效
    shatter(pos, kind = 'glass', normal) {
      if (!pos) return;
      const S = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const qMul = S.quality === 'low' ? 0.5 : 1.0;
      const px = pos.x, py = pos.y, pz = pos.z;
      const nx = normal ? (normal.x || 0) : 0;
      const ny = normal ? (normal.y || 0.2) : 0.2;
      const nz = normal ? (normal.z || 0) : 0;
      let isLamp = kind === 'lamp';
      if (!isLamp && curWorld && Array.isArray(curWorld.breakables)) {
        for (let i = 0; i < curWorld.breakables.length; i++) {
          const br = curWorld.breakables[i];
          if (br && br.visualKind === 'lamp' && br.broken && br.center) {
            const dx = br.center.x - px, dy = br.center.y - py, dz = br.center.z - pz;
            if (dx * dx + dy * dy + dz * dz < 0.64) { isLamp = true; break; }
          }
        }
      }
      if (isLamp && typeof Sound !== 'undefined' && Sound.has && Sound.has('lamp_break')) {
        Sound.play('lamp_break', { pos, vol: 0.72, ref: 3.5, rev: 0.16 });
      }
      const isGlass = kind !== 'vent';
      const count = Math.max(6, Math.round((isLamp ? 18 : isGlass ? 28 : 18) * qMul));
      for (let i = 0; i < count; i++) {
        const s = rand(2.2, isLamp ? 6.2 : 8.2);
        const sz = isLamp ? rand(0.022, 0.065) : isGlass ? rand(0.035, 0.11) : rand(0.04, 0.12);
        const vx = (nx * 0.6 + rand(-0.9, 0.9)) * s;
        const vy = (ny * 0.5 + rand(isLamp ? -0.45 : 0.15, isLamp ? 0.65 : 1.15)) * s;
        const vz = (nz * 0.6 + rand(-0.9, 0.9)) * s;
        if (isGlass) {
          P.spawnRaw(px + rand(-0.35, 0.35), py + rand(-0.35, 0.35), pz + rand(-0.35, 0.35),
            vx, vy, vz, rand(0.7, 1.45), sz, sz * 0.85, -1, rand(-16, 16), 0.9, isLamp ? 1.0 : 0.72, isLamp ? 0.92 : 0.92, isLamp ? 0.76 : 1.0, 0.45, 9.8, 3, 0);
        } else {
          P.spawnRaw(px + rand(-0.3, 0.3), py + rand(-0.3, 0.3), pz + rand(-0.3, 0.3),
            vx, vy, vz, rand(0.65, 1.3), sz, sz * 0.9, -1, rand(-14, 14), 1.0, 0.42, 0.46, 0.50, 0.5, 9.8, 3, 0);
        }
      }
      const spN = Math.max(4, Math.round((isLamp ? 20 : isGlass ? 10 : 16) * qMul));
      for (let i = 0; i < spN; i++) {
        const s = rand(3.0, isLamp ? 7.5 : 9.0);
        PA.spawnRaw(px, py, pz, (nx + rand(-0.85, 0.85)) * s, rand(isLamp ? -0.4 : 0.2, 1.0) * s, (nz + rand(-0.85, 0.85)) * s,
          rand(0.14, 0.36), 0.03, 0.008, -1, 0, 0.95,
          isLamp ? 12.5 : isGlass ? 4.5 : 11.0, isLamp ? 10.2 : isGlass ? 9.5 : 6.2, isLamp ? 4.8 : isGlass ? 13.0 : 2.0, 1.2, 9.8, 2, 0);
      }
    },
    // v5.0：弹跳板高能气流喷射特效
    jumpPadBoost(pos, impulse) {
      if (!pos) return;
      const px = pos.x, py = pos.y, pz = pos.z;
      const ix = impulse ? (impulse[0] || impulse.x || 0) : 0;
      const iy = impulse ? (impulse[1] || impulse.y || 10) : 10;
      const iz = impulse ? (impulse[2] || impulse.z || 0) : 0;
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * 6.2831853;
        const r = rand(0.15, 0.75);
        PA.spawnRaw(px + Math.cos(a) * r, py + 0.15, pz + Math.sin(a) * r,
          ix * 0.35 + Math.cos(a) * 1.4, Math.max(3.5, iy * 0.55) + rand(0, 2.0), iz * 0.35 + Math.sin(a) * 1.4,
          rand(0.25, 0.52), 0.09, 0.02, -1, 0, 0.95, 2.2, 9.5, 13.0, 2.2, 0, 2, 0);
      }
      let sr = shockRings.find((x) => !x.active) || shockRings[0];
      if (sr) {
        sr.active = true; sr.t = 0; sr.dur = 0.28; sr.maxR = 2.6;
        sr.mesh.position.set(px, py + 0.12, pz);
        sr.mesh.scale.setScalar(0.35);
        sr.mat.color.setRGB(1.8, 7.8, 12.0);
        sr.mat.opacity = 0.85;
        sr.mesh.visible = true;
      }
    },
    // v5.0：生化暴走/剑圣顺劈光波特效
    energyPulse(pos, r = 12, g = 2.2, b = 2.0, maxR = 3.2) {
      if (!pos) return;
      let sr = shockRings.find((x) => !x.active) || shockRings[0];
      if (sr) {
        sr.active = true; sr.t = 0; sr.dur = 0.32; sr.maxR = maxR;
        sr.mesh.position.set(pos.x, pos.y + 0.25, pos.z);
        sr.mesh.scale.setScalar(0.3);
        sr.mat.color.setRGB(r, g, b);
        sr.mat.opacity = 0.9;
        sr.mesh.visible = true;
      }
      for (let i = 0; i < 16; i++) {
        const a = Math.random() * 6.2831853, sp = rand(2.5, 6.5);
        PA.spawnRaw(pos.x, pos.y + 0.9, pos.z, Math.cos(a) * sp, rand(0.5, 3.2), Math.sin(a) * sp,
          rand(0.25, 0.55), 0.06, 0.015, -1, 0, 0.95, r, g, b, 2.4, 0, 2, 0);
      }
    },
    // v5.2：3D I Wanna 经典血花/猩红像素爆裂特效
    iwannaDeath(pos) {
      if (!pos) return;
      const px = pos.x, py = pos.y + 0.9, pz = pos.z;
      for (let i = 0; i < 36; i++) {
        const a = Math.random() * 6.2831853;
        const elev = rand(-0.15, 1.25);
        const sp = rand(3.2, 10.5);
        const sz = rand(0.045, 0.095);
        P.spawnRaw(px + rand(-0.15, 0.15), py + rand(-0.25, 0.25), pz + rand(-0.15, 0.15),
          Math.cos(a) * sp, elev * sp, Math.sin(a) * sp,
          rand(0.45, 0.95), sz, sz * 0.7, -1, 0, 0.98, 0.85, 0.04, 0.06, 0.55, 13.5, 0, 0);
      }
      for (let i = 0; i < 18; i++) {
        const a = Math.random() * 6.2831853;
        const sp = rand(2.8, 8.5);
        PA.spawnRaw(px, py, pz, Math.cos(a) * sp, rand(1.0, 6.5), Math.sin(a) * sp,
          rand(0.22, 0.48), 0.075, 0.02, -1, 0, 0.96, 13.0, 1.1, 1.8, 1.4, 9.8, 2, 0);
      }
      let sr = shockRings.find((x) => !x.active) || shockRings[0];
      if (sr) {
        sr.active = true; sr.t = 0; sr.dur = 0.34; sr.maxR = 3.1;
        sr.mesh.position.set(px, pos.y + 0.35, pz);
        sr.mesh.scale.setScalar(0.25);
        sr.mat.color.setRGB(12.0, 1.2, 1.8);
        sr.mat.opacity = 0.95;
        sr.mesh.visible = true;
      }
    },
    flashPop(pos) {
      const px = pos.x, py = pos.y, pz = pos.z;
      PA.spawnRaw(px, py, pz, 0, 0, 0, 0.12, 1.5, 4, -1, 0, 1, 30, 30, 28, 0, 0, 0, 0);
      for (let i = 0; i < 12; i++) {
        const d = _v1.set(rand(-1, 1), rand(-0.5, 1), rand(-1, 1)).normalize();
        PA.spawnRaw(px, py, pz, d.x * 9, d.y * 9, d.z * 9, 0.25, 0.05, 0.05, -1, 0, 1, 12, 12, 10, 2, 0, 2, 0);
      }
      for (let i = 0; i < 6; i++) {
        P.spawnRaw(px, py, pz, rand(-0.5, 0.5), rand(0, 0.6), rand(-0.5, 0.5), 2.5, 0.2, 1.2, -1, 0, 0.35, 0.7, 0.7, 0.7, 2, 0, 1, 0);
      }
      api.light(pos, 60, 0.15, 0xffffff, 26);
    },
    smoke(pos, opts) {
      const o = opts && typeof opts === 'object' ? opts : {};
      const maxR = Number(o.maxR) || 3.6;
      const life = Math.max(1, Number(o.life) || 18);
      const elapsed = Math.max(0, Number(o.elapsed) || 0);
      if (elapsed >= life) return null;
      const createdAt = Number.isFinite(Number(o.createdAt)) ? Number(o.createdAt) : (lastSimTime - elapsed);
      let vol = o.vol || null;
      if (!vol && typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.createSmokeVolume === 'function') {
        const smokeOpts = {
          id: o.id || o.uid,
          uid: o.uid || o.id,
          pos,
          createdAt,
          life,
          maxR,
          world: o.world || curWorld,
          disruptions: o.disruptions,
        };
        if (o.round !== undefined) smokeOpts.round = o.round;
        if (o.rd !== undefined) smokeOpts.rd = o.rd;
        vol = window.VolumetricUtil.createSmokeVolume(smokeOpts);
      }
      const volCells = vol && Array.isArray(vol.cells) && vol.cells.length ? vol.cells : null;
      const coreTarget = volCells ? Math.min(168, Math.max(96, volCells.length * 3)) : 120;
      const s = {
        id: (vol && vol.id) || o.id || o.uid || ('smk_fx_' + smokes.length),
        pos: pos.clone ? pos.clone() : new THREE.Vector3(pos.x || 0, pos.y || 0, pos.z || 0),
        r: maxR * smoothstep(0, 2.2, elapsed) * (elapsed > life - 2 ? smoothstep(life + 1, life - 2, elapsed) : 1),
        maxR,
        t: elapsed,
        life,
        createdAt,
        emitAcc: 0,
        decorAcc: 0,
        coreTarget,
        coreSpawned: 0,
        cellCursor: 0,
        vol,
        parts: [],
      };
      smokes.push(s);
      // F06 重连/迟加入即时补全核心不透明烟团（绝不因 elapsed > 2.4s 跳过生成，且 T0/T2/T3 一致 100% 密度）
      if (smokeSys && elapsed > 0) {
        const fillFrac = clamp(elapsed / 2.4, 0, 1);
        const preCount = Math.min(coreTarget, Math.max(1, Math.round(coreTarget * fillFrac)));
        const initAge = Math.max(0.55, elapsed);
        for (let k = 0; k < preCount; k++) {
          spawnSmokeCorePuff(s, s.cellCursor++, initAge);
        }
        s.coreSpawned = preCount;
        applySmokeDisruptionsToParticles(s, createdAt + elapsed);
        smokeSys.update(0);
      }
      return s;
    },
    // F06 子弹穿烟短促局部涡旋扰动（仅纯视觉微涡，绝不破坏核心遮蔽）
    smokeDisturb(pos, dir) {
      if (!pos || !P) return;
      const qMul = getDecorScale();
      const n = Math.max(1, Math.round(3 * qMul));
      const dx = dir ? (dir.x || 0) : 0;
      const dy = dir ? (dir.y || 0) : 0;
      const dz = dir ? (dir.z || 0) : 0;
      for (let i = 0; i < n; i++) {
        P.spawnRaw(
          pos.x + rand(-0.18, 0.18), pos.y + rand(-0.18, 0.18), pos.z + rand(-0.18, 0.18),
          dx * 1.4 + rand(-0.85, 0.85), dy * 0.9 + rand(-0.4, 0.7), dz * 1.4 + rand(-0.85, 0.85),
          rand(0.24, 0.38), 0.38, rand(0.75, 1.05), -1, rand(-2.2, 2.2),
          0.32, 0.78, 0.80, 0.82, 2.8, 0, 1, 0.08,
        );
      }
    },
    // F06 HE 爆轰驱散烟雾瞬间气浪特效
    smokeDisrupt(desc) {
      if (!desc || !P) return;
      const p = Array.isArray(desc.p) ? { x: desc.p[0], y: desc.p[1], z: desc.p[2] } : (desc.pos || desc);
      if (!p || !Number.isFinite(p.x)) return;
      const rad = Math.max(1.5, Number(desc.r || desc.radius) || 4.4);
      const n = Math.max(6, Math.round(14 * getDecorScale()));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 6.2831853 + rand(-0.15, 0.15);
        const sp = rand(3.2, 6.4);
        P.spawnRaw(
          p.x + Math.cos(a) * 0.6, p.y + rand(0.3, 1.6), p.z + Math.sin(a) * 0.6,
          Math.cos(a) * sp, rand(0.4, 1.8), Math.sin(a) * sp,
          rand(0.55, 1.05), 0.75, rand(1.6, 2.4), -1, rand(-1.4, 1.4),
          0.52, 0.72, 0.74, 0.76, 2.2, 0, 1, 0.06,
        );
      }
      let sr = shockRings.find((x) => !x.active) || shockRings[0];
      if (sr) {
        sr.active = true; sr.t = 0; sr.dur = 0.28; sr.maxR = Math.min(rad, 5.2);
        sr.mesh.position.set(p.x, p.y + 0.55, p.z);
        sr.mesh.scale.setScalar(0.35);
        sr.mat.color.setRGB(1.18, 1.24, 1.30);
        sr.mat.opacity = 0.62;
        sr.mesh.visible = true;
      }
    },
    fire(pos, dur = 7.5, radius = 3.3, opts) {
      if (!pos) return null;
      const o = opts && typeof opts === 'object' ? opts : {};
      const fullLife = Math.max(0.5, Number(dur) || 7.5);
      const elapsed = Math.max(0, Number(o.elapsed) || 0);
      if (elapsed >= fullLife) return null;
      const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
      const hasValidPatch = Boolean(o.patch && typeof o.patch === 'object' && Array.isArray(o.patch.cells));
      let patch = hasValidPatch ? o.patch : null;
      const createdAt = Number.isFinite(Number(o.createdAt)) ? Number(o.createdAt) : (lastSimTime - elapsed);
      // F07 (#09): 无 ID 旧快照恢复若已由 VolumetricUtil.importFireSnapshots 创建共享 patch，则直接复用而非重复建第二份
      if (!patch && VU && typeof VU.findMatchingFirePatch === 'function' && !o.id && !o.uid && elapsed > 0) {
        const ownedPatches = new Set();
        for (let i = 0; i < fires.length; i++) {
          if (fires[i] && fires[i].active && fires[i].patch) ownedPatches.add(fires[i].patch);
        }
        const matched = VU.findMatchingFirePatch({
          pos,
          createdAt,
          life: fullLife,
          maxDist: 0.7,
          excludeSet: ownedPatches,
        });
        if (matched) patch = matched;
      }
      const hasVU = Boolean(VU && typeof VU.createFirePatch === 'function');
      if (!patch && hasVU) {
        const fireOpts = {
          id: o.id || o.uid,
          uid: o.uid || o.id,
          utilId: o.utilId,
          pos,
          createdAt,
          life: fullLife,
          maxR: radius,
          cells: o.cells,
          world: o.world || curWorld,
        };
        if (o.eid !== undefined) fireOpts.eid = o.eid;
        if (o.ht !== undefined) fireOpts.ht = o.ht;
        if (o.round !== undefined) fireOpts.round = o.round;
        if (o.rd !== undefined) fireOpts.rd = o.rd;
        patch = VU.createFirePatch(fireOpts);
        if (!patch || !patch.active) return null;
      } else if (patch && VU && typeof VU.applyExtinguishHistoryToFire === 'function') {
        if (o.eid !== undefined || o.ht !== undefined || o.round !== undefined || o.rd !== undefined) {
          VU.applyExtinguishHistoryToFire(patch, {
            eid: o.eid,
            ht: o.ht,
            round: o.round,
            rd: o.rd,
            world: o.world || curWorld,
          });
        }
        if (!patch.active) return null;
      }
      const activeCells = (patch && Array.isArray(patch.cells)) ? patch.cells.filter((c) => c && c.active) : null;
      if (activeCells && !activeCells.length) return null;
      const f = {
        id: (patch && patch.id) || o.id || o.uid || ('fire_fx_' + fires.length),
        pos: pos.clone ? pos.clone() : new THREE.Vector3(pos.x || 0, pos.y || 0, pos.z || 0),
        r: radius,
        t: elapsed,
        life: fullLife,
        active: true,
        flameAcc: 0,
        sparkAcc: 0,
        smokeAcc: 0,
        patch,
      };
      fires.push(f);
      const h = curWorld ? curWorld.raycast(pos.x, pos.y + 0.4, pos.z, 0, -1, 0, 2.4, tmpHit, true) : null;
      const gy = (patch && patch.pos && Number.isFinite(patch.pos.y)) ? patch.pos.y : (h ? pos.y + 0.4 - h.t : pos.y + 0.01);
      scorch.add(_v2.set(pos.x, gy, pos.z), _v3.set(0, 1, 0), rand(radius * 0.9, radius * 1.15), SCORCH_FIRE_RGB);
      for (let i = 0; i < 18; i++) {
        let fx = pos.x, fy = gy + 0.15, fz = pos.z;
        if (activeCells && activeCells.length) {
          const c = activeCells[i % activeCells.length];
          fx = c.x + rand(-0.28, 0.28); fy = c.y + 0.15; fz = c.z + rand(-0.28, 0.28);
        } else {
          const a = Math.random() * 6.28, rr = Math.sqrt(Math.random()) * radius * 0.65;
          fx = pos.x + Math.cos(a) * rr * 0.3; fz = pos.z + Math.sin(a) * rr * 0.3;
        }
        const a = Math.random() * 6.28;
        PA.spawnRaw(fx, fy, fz,
          Math.cos(a) * rand(1.4, 3.6), rand(1.0, 2.8), Math.sin(a) * rand(1.4, 3.6),
          rand(0.3, 0.65), rand(0.35, 0.65), rand(0.9, 1.6), -1, rand(-2, 2), 1, 8.5, 3.6, 0.7, 3.2, -1.6, 1, 0);
      }
      if (elapsed <= 0.15) {
        for (let i = 0; i < 14; i++) {
          const d = _v1.set(rand(-1, 1), rand(0.3, 1.5), rand(-1, 1)).normalize(); const s = rand(3.5, 9.5);
          PA.spawnRaw(pos.x, gy + 0.25, pos.z, d.x * s, d.y * s, d.z * s,
            rand(0.3, 0.75), 0.035, 0.008, -1, 0, 1, 10, 5.5, 1.8, 1.0, 9.8, 2, 0);
        }
      }
      for (let i = 0; i < 6; i++) {
        let sx = pos.x, sy = gy + 0.3, sz = pos.z;
        if (activeCells && activeCells.length) {
          const c = activeCells[i % activeCells.length];
          sx = c.x + rand(-0.25, 0.25); sy = c.y + 0.3; sz = c.z + rand(-0.25, 0.25);
        } else {
          const a = Math.random() * 6.28, rr = rand(0, radius * 0.45);
          sx = pos.x + Math.cos(a) * rr; sz = pos.z + Math.sin(a) * rr;
        }
        const a = Math.random() * 6.28;
        P.spawnRaw(sx, sy, sz,
          Math.cos(a) * 0.8, rand(1.0, 2.2), Math.sin(a) * 0.8,
          rand(1.2, 2.0), 0.55, rand(1.5, 2.3), -1, rand(-0.6, 0.6), 0.48, 0.15, 0.13, 0.12, 1.6, -0.45, 1, 0);
      }
      api.light(_v2.set(pos.x, gy + 0.7, pos.z), 16, 0.35, 0xff6a18, 16);
      return f;
    },
    steamPuff(pos, radius = 3.0) {
      if (!pos || !P) return;
      const n = Math.max(6, Math.round(18 * getDecorScale()));
      for (let k = 0; k < n; k++) {
        const a = Math.random() * 6.28, rr = Math.sqrt(Math.random()) * radius * 0.9;
        P.spawnRaw(pos.x + Math.cos(a) * rr, pos.y + 0.25, pos.z + Math.sin(a) * rr,
          Math.cos(a) * rand(0.3, 1.2), rand(1.2, 2.8), Math.sin(a) * rand(0.3, 1.2),
          rand(1.2, 2.3), rand(0.55, 0.9), rand(1.9, 3.0), -1, rand(-0.4, 0.4), 0.66, 0.92, 0.95, 0.98, 1.8, -0.55, 1, 0.08);
      }
    },
    extinguishFireCells(cells) {
      if (!Array.isArray(cells) || !cells.length) return 0;
      let count = 0;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        if (!c) continue;
        const cx = Array.isArray(c) ? c[0] : c.x;
        const cy = Array.isArray(c) ? c[1] : c.y;
        const cz = Array.isArray(c) ? c[2] : c.z;
        if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
          api.steamPuff({ x: cx, y: cy, z: cz }, 1.1);
          count++;
        }
      }
      for (let i = fires.length - 1; i >= 0; i--) {
        const f = fires[i];
        if (f && f.patch && (!f.patch.active || !f.patch.cells.some((x) => x.active))) {
          f.active = false;
          fires.splice(i, 1);
        }
      }
      if (!fires.length && fireLight) fireLight.intensity = 0;
      return count;
    },
    extinguishFiresNear(pos, radius = 4.2, opts) {
      if (!pos) return 0;
      const o = opts && typeof opts === 'object' ? opts : null;
      const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
      const hasCausalCheck = Boolean(o && VU && typeof VU.isExtinguishCausallyValidForFire === 'function');
      let count = 0;
      for (let i = fires.length - 1; i >= 0; i--) {
        const f = fires[i];
        if (!f.active) { fires.splice(i, 1); continue; }
        if (f.patch && hasCausalCheck && !VU.isExtinguishCausallyValidForFire(o, f.patch, { isHistoryReplay: false })) {
          continue;
        }
        if (f.patch && Array.isArray(f.patch.cells) && f.patch.cells.length) {
          let cellExt = 0, cellRem = 0;
          for (let c = 0; c < f.patch.cells.length; c++) {
            const cell = f.patch.cells[c];
            if (!cell.active) continue;
            const d = Math.hypot(cell.x - pos.x, cell.z - pos.z);
            if (d <= radius + 0.35 && Math.abs(cell.y - pos.y) <= 2.4 && (!curWorld || !curWorld.clear || curWorld.clear(pos.x, pos.y + 0.4, pos.z, cell.x, cell.y + 0.35, cell.z))) {
              cell.active = false;
              cellExt++;
              if (cellExt <= 6) api.steamPuff({ x: cell.x, y: cell.y, z: cell.z }, 1.15);
            } else {
              cellRem++;
            }
          }
          if (cellExt > 0) {
            count++;
            if (cellRem === 0) {
              f.patch.active = false;
              f.active = false;
              fires.splice(i, 1);
            }
          }
          continue;
        }
        if (f.pos.distanceTo(pos) <= radius) {
          f.active = false;
          fires.splice(i, 1);
          count++;
          api.steamPuff(f.pos, f.r);
        }
      }
      if (!fires.length && fireLight) fireLight.intensity = 0;
      return count;
    },
    impactMarker(pos, isHit) {
      if (!impactMesh || !pos) return;
      const idx = impactIdx % IMPACT_MAX;
      impactIdx++;
      impactCount = Math.min(IMPACT_MAX, impactCount + 1);
      _impM4.makeTranslation(pos.x, pos.y, pos.z);
      impactMesh.setMatrixAt(idx, _impM4);
      if (isHit) _impCol.setRGB(0.12, 0.96, 0.74);
      else _impCol.setRGB(0.96, 0.16, 0.14);
      impactMesh.setColorAt(idx, _impCol);
      impactMesh.count = impactCount;
      impactMesh.instanceMatrix.needsUpdate = true;
      impactMesh.instanceColor.needsUpdate = true;
    },
    clearImpactMarkers() {
      impactIdx = 0;
      impactCount = 0;
      if (impactMesh) impactMesh.count = 0;
    },

    // Phase 5C：靶场 3.0 3D 投掷物抛物线预览
    drawTraj(points, impactPos) {
      if (!trajLine || !points || points.length < 2) { api.clearTraj(); return; }
      const n = Math.min(points.length, TRAJ_MAX);
      const denom = Math.max(1, n - 1);
      for (let i = 0; i < n; i++) {
        const pt = points[i];
        const k = i * 3;
        if (Array.isArray(pt)) {
          trajPos[k] = pt[0]; trajPos[k + 1] = pt[1]; trajPos[k + 2] = pt[2];
        } else {
          trajPos[k] = pt.x; trajPos[k + 1] = pt.y; trajPos[k + 2] = pt.z;
        }
        // 起点电青 -> 落点琥珀金渐变
        const t = i / denom;
        trajCol[k] = lerp(0.32, 2.2, t);
        trajCol[k + 1] = lerp(1.75, 1.32, t);
        trajCol[k + 2] = lerp(2.25, 0.35, t);
      }
      trajGeo.setDrawRange(0, n);
      trajPosAttr.needsUpdate = true;
      trajColAttr.needsUpdate = true;
      trajLine.visible = true;

      if (trajRing) {
        const ip = impactPos || points[n - 1];
        if (Array.isArray(ip)) trajRing.position.set(ip[0], ip[1] + 0.035, ip[2]);
        else trajRing.position.set(ip.x, ip.y + 0.035, ip.z);
        trajRing.visible = true;
      }
    },
    clearTraj() {
      if (trajLine) { trajLine.visible = false; trajGeo.setDrawRange(0, 0); }
      if (trajRing) trajRing.visible = false;
    },

    // T05：练习投掷物实飞轨迹、反弹点、实时位置/速度与落点追踪（仅练习模式启用）
    setNadePracticeTracking(enabled) {
      nadePracticeEnabled = !!enabled;
      if (!nadePracticeEnabled) api.clearNadePracticeMarkers();
      return nadePracticeEnabled;
    },
    isNadePracticeTracking() {
      return !!nadePracticeEnabled;
    },
    beginNadePracticeTrack(meta) {
      if (!nadePracticeEnabled) {
        api.clearNadePracticeMarkers();
        return false;
      }
      api.clearNadePracticeMarkers();
      const m = meta && typeof meta === 'object' ? meta : {};
      const sp = _copyPt(m.startPos || m.pos);
      const sv = _copyPt(m.startVel || m.vel);
      nadePracticeTrack.active = true;
      nadePracticeTrack.throwId = String(m.throwId || '');
      nadePracticeTrack.nadeType = String(m.nadeType || 'smoke');
      nadePracticeTrack.points = sp ? [{ x: sp.x, y: sp.y, z: sp.z, t: 0 }] : [];
      nadePracticeTrack.bounces = [];
      nadePracticeTrack.curPos = sp;
      nadePracticeTrack.curVel = sv;
      nadePracticeTrack.landPos = null;
      nadePracticeTrack.landT = 0;
      _syncNadeTrackLine();
      return true;
    },
    recordNadePracticePoint(pos, vel, t) {
      if (!nadePracticeEnabled || !nadePracticeTrack.active) return false;
      const p = _copyPt(pos);
      if (!p) return false;
      const v = _copyPt(vel);
      const ts = Number.isFinite(Number(t)) ? Number(t) : 0;
      nadePracticeTrack.curPos = p;
      if (v) nadePracticeTrack.curVel = v;
      if (nadePracticeTrack.points.length < NADE_TRACK_MAX) {
        nadePracticeTrack.points.push({ x: p.x, y: p.y, z: p.z, t: ts });
      }
      _syncNadeTrackLine();
      return true;
    },
    recordNadePracticeBounce(pos, normal, t) {
      if (!nadePracticeEnabled || !nadePracticeTrack.active) return false;
      const p = _copyPt(pos);
      if (!p) return false;
      const n = _copyPt(normal) || { x: 0, y: 1, z: 0 };
      const ts = Number.isFinite(Number(t)) ? Number(t) : 0;
      const idx = nadePracticeTrack.bounces.length;
      nadePracticeTrack.bounces.push({ pos: p, normal: n, t: ts });
      if (idx < bounceMarkers.length) {
        const bm = bounceMarkers[idx];
        _bounceN.set(n.x, n.y, n.z);
        if (_bounceN.lengthSq() < 1e-6) _bounceN.set(0, 1, 0);
        else _bounceN.normalize();
        // 沿法线抬离 >= 0.028m 杜绝与地板/墙体共面 Z-fighting
        bm.position.set(p.x + _bounceN.x * 0.028, p.y + _bounceN.y * 0.028, p.z + _bounceN.z * 0.028);
        bm.quaternion.setFromUnitVectors(_bounceUp, _bounceN);
        bm.visible = true;
      }
      return true;
    },
    recordNadePracticeLanding(pos, t) {
      if (!nadePracticeEnabled || !nadePracticeTrack.active) return false;
      const p = _copyPt(pos);
      if (!p) return false;
      const ts = Number.isFinite(Number(t)) ? Number(t) : 0;
      nadePracticeTrack.landPos = p;
      nadePracticeTrack.landT = ts;
      nadePracticeTrack.curPos = p;
      nadePracticeTrack.curVel = { x: 0, y: 0, z: 0 };
      if (nadePracticeTrack.points.length < NADE_TRACK_MAX) {
        nadePracticeTrack.points.push({ x: p.x, y: p.y, z: p.z, t: ts });
      }
      _syncNadeTrackLine();
      if (nadeLandRing) {
        nadeLandRing.position.set(p.x, p.y + 0.032, p.z);
        nadeLandRing.visible = true;
      }
      return true;
    },
    getNadePracticeTrack() {
      return {
        enabled: !!nadePracticeEnabled,
        active: !!nadePracticeTrack.active,
        throwId: nadePracticeTrack.throwId,
        nadeType: nadePracticeTrack.nadeType,
        points: nadePracticeTrack.points.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z, t: pt.t })),
        bounces: nadePracticeTrack.bounces.map((b) => ({
          pos: { x: b.pos.x, y: b.pos.y, z: b.pos.z },
          normal: { x: b.normal.x, y: b.normal.y, z: b.normal.z },
          t: b.t,
        })),
        curPos: nadePracticeTrack.curPos ? Object.assign({}, nadePracticeTrack.curPos) : null,
        curVel: nadePracticeTrack.curVel ? Object.assign({}, nadePracticeTrack.curVel) : null,
        landPos: nadePracticeTrack.landPos ? Object.assign({}, nadePracticeTrack.landPos) : null,
        landT: nadePracticeTrack.landT,
      };
    },
    clearNadePracticeMarkers() {
      nadePracticeTrack.active = false;
      nadePracticeTrack.throwId = '';
      nadePracticeTrack.points = [];
      nadePracticeTrack.bounces = [];
      nadePracticeTrack.curPos = null;
      nadePracticeTrack.curVel = null;
      nadePracticeTrack.landPos = null;
      nadePracticeTrack.landT = 0;
      if (nadeTrackLine && nadeTrackGeo) {
        nadeTrackLine.visible = false;
        nadeTrackGeo.setDrawRange(0, 0);
      }
      for (let i = 0; i < bounceMarkers.length; i++) {
        bounceMarkers[i].visible = false;
      }
      if (nadeLandRing) nadeLandRing.visible = false;
    },

    // Phase 5E：Zeus x27 高压电击弧 VFX
    zeusArc(from, to) {
      if (!from || !to) return;
      let arc = null;
      for (let i = 0; i < zeusArcs.length; i++) {
        if (!zeusArcs[i].active) { arc = zeusArcs[i]; break; }
        if (!arc || zeusArcs[i].t > arc.t) arc = zeusArcs[i];
      }
      if (arc) {
        arc.from.set(from.x, from.y, from.z);
        arc.to.set(to.x, to.y, to.z);
        arc.t = 0; arc.dur = 0.22; arc.jitterT = 0; arc.active = true;
        jitterZeusArc(arc);
        arc.coreMat.opacity = 1.0; arc.sub1Mat.opacity = 0.78; arc.sub2Mat.opacity = 0.65;
        arc.coreLine.visible = true; arc.sub1Line.visible = true; arc.sub2Line.visible = true;
      }
      // 沿电弧与击中点迸发高能电青火花
      if (PA) {
        for (let i = 0; i < 8; i++) {
          const t = (i + 0.5) / 8;
          const mx = lerp(from.x, to.x, t) + rand(-0.12, 0.12);
          const my = lerp(from.y, to.y, t) + rand(-0.12, 0.12);
          const mz = lerp(from.z, to.z, t) + rand(-0.12, 0.12);
          PA.spawnRaw(mx, my, mz, rand(-1.8, 1.8), rand(-1.2, 2.2), rand(-1.8, 1.8),
            rand(0.10, 0.24), rand(0.024, 0.05), 0.006, -1, 0, 1, 2.8, 8.8, 14.0, 2.5, 4.0, 2, 0);
        }
        for (let i = 0; i < 16; i++) {
          const s = rand(2.5, 8.5);
          PA.spawnRaw(to.x, to.y, to.z, rand(-1, 1) * s, rand(-0.3, 1.2) * s, rand(-1, 1) * s,
            rand(0.14, 0.36), rand(0.022, 0.048), 0.005, -1, 0, 1, 3.2, 9.5, 15.0, 1.6, 8.5, 2, 0);
        }
        PA.spawnRaw(to.x, to.y, to.z, 0, 0, 0, 0.09, 0.18, 0.46, -1, 0, 1, 4.0, 10.5, 16.0, 0, 0, 0, 0);
        PA.spawnRaw(from.x, from.y, from.z, 0, 0, 0, 0.07, 0.10, 0.24, -1, 0, 0.9, 3.0, 9.0, 14.0, 0, 0, 2, 0);
      }
      api.light(_v1.set(lerp(from.x, to.x, 0.72), lerp(from.y, to.y, 0.72), lerp(from.z, to.z, 0.72)), 18, 0.16, 0x38d8ff, 12);
    },

    update(dt, cam, simTime) {
      const dtC = Math.min(dt, 0.1);
      if (Number.isFinite(Number(simTime))) lastSimTime = Number(simTime);
      else lastSimTime += dtC;
      const decorScale = getDecorScale();
      // 环境天气粒子：使用确定性 dt 累加器确保 20 FPS ~ 240 FPS 密度一致（绝不影响雾效遮挡）
      if (Settings.data.quality !== 'low' && Settings.data.motionFx !== false && Settings.data.fxWeather !== false) {
        const c = cam.position;
        if (weatherKind === 'snow') {
          wAcc1 += dtC * 36 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 8) n1 = 8;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.014, 0.028);
            P.spawnRaw(c.x + rand(-11, 11), c.y + rand(2.5, 6.5), c.z + rand(-11, 11),
              rand(-0.35, 0.45), rand(-1.3, -0.7), rand(-0.3, 0.35),
              rand(4.5, 7.5), sz, sz, -1, 0, 0.72, 0.95, 0.98, 1.05, 0.18, 0.12, 0, 0.2);
          }
        } else if (weatherKind === 'embers' || weatherKind === 'sunset') {
          wAcc1 += dtC * 14 * decorScale; wAcc2 += dtC * 5 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 6) n1 = 6;
          let n2 = wAcc2 | 0; wAcc2 -= n2; if (n2 > 4) n2 = 4;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.01, 0.02);
            P.spawnRaw(c.x + rand(-8, 8), c.y + rand(-1.0, 2.5), c.z + rand(-8, 8),
              rand(0.15, 0.5), rand(0.02, 0.12), rand(-0.15, 0.2),
              rand(3.5, 6), sz, sz, -1, 0, 0.48, 1.32, 1.02, 0.76, 0.15, 0, 0, 0.2);
          }
          for (let i = 0; i < n2; i++) {
            PA.spawnRaw(c.x + rand(-8, 8), c.y + rand(-0.8, 1.6), c.z + rand(-8, 8),
              rand(0.15, 0.6), rand(0.15, 0.5), rand(-0.2, 0.2),
              rand(2.2, 4.2), rand(0.012, 0.024), 0.005, -1, 0, 0.75, 1.30, 0.88, 0.35, 0.2, 0, 2, 0.15);
          }
        } else if (weatherKind === 'mars') {
          wAcc1 += dtC * 24 * decorScale; wAcc2 += dtC * 7 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 8) n1 = 8;
          let n2 = wAcc2 | 0; wAcc2 -= n2; if (n2 > 4) n2 = 4;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.012, 0.026);
            P.spawnRaw(c.x + rand(-10, 10), c.y + rand(-1.0, 3.2), c.z + rand(-10, 10),
              rand(0.9, 2.2), rand(-0.12, 0.14), rand(-0.35, 0.35),
              rand(3.2, 5.5), sz, sz, -1, 0, 0.62, 1.30, 0.62, 0.36, 0.14, 0, 0, 0.2);
          }
          for (let i = 0; i < n2; i++) {
            P.spawnRaw(c.x + rand(-12, 12), c.y + rand(-1.4, 0.4), c.z + rand(-12, 12),
              rand(2.2, 4.2), rand(-0.04, 0.08), rand(-0.4, 0.4),
              rand(2.4, 4.0), rand(0.5, 0.9), rand(1.6, 2.5), -1, rand(-0.2, 0.2), 0.16, 0.82, 0.40, 0.24, 0.28, 0, 1, 0.25);
          }
        } else if (weatherKind === 'rain' || weatherKind === 'rainstorm') {
          const isStorm = weatherKind === 'rainstorm';
          wAcc1 += dtC * (isStorm ? 96 : 72) * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 16) n1 = 16;
          for (let i = 0; i < n1; i++) {
            PA.spawnRaw(c.x + rand(-13, 13), c.y + rand(4.0, 9.5), c.z + rand(-13, 13),
              isStorm ? rand(-2.4, -1.0) : rand(-0.5, 0.5),
              isStorm ? rand(-17.5, -13.0) : rand(-14.5, -10.5),
              isStorm ? rand(-1.2, 0.4) : rand(-0.5, 0.5),
              rand(0.45, 0.85), isStorm ? 0.025 : 0.022, 0.014, 0, 0, isStorm ? 0.52 : 0.45,
              0.85, 1.12, 1.32, 0, 0, 2, 0.05);
          }
        } else if (weatherKind === 'sandstorm') {
          wAcc1 += dtC * 34 * decorScale; wAcc2 += dtC * 9 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 10) n1 = 10;
          let n2 = wAcc2 | 0; wAcc2 -= n2; if (n2 > 5) n2 = 5;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.014, 0.028);
            P.spawnRaw(c.x + rand(-11, 11), c.y + rand(-1.0, 3.0), c.z + rand(-11, 11),
              rand(2.6, 5.2), rand(-0.18, 0.16), rand(-0.8, 0.8),
              rand(2.0, 3.8), sz, sz, -1, 0, 0.58, 0.86, 0.72, 0.50, 0.12, 0, 0, 0.18);
          }
          for (let i = 0; i < n2; i++) {
            P.spawnRaw(c.x + rand(-12, 12), c.y + rand(-1.3, 0.6), c.z + rand(-12, 12),
              rand(3.0, 5.4), rand(-0.05, 0.12), rand(-0.6, 0.6),
              rand(2.0, 3.6), rand(0.65, 1.1), rand(1.8, 2.8), -1, rand(-0.25, 0.25), 0.16,
              0.82, 0.66, 0.45, 0.24, 0, 1, 0.22);
          }
        } else if (weatherKind === 'morning_fog') {
          wAcc1 += dtC * 8 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 4) n1 = 4;
          for (let i = 0; i < n1; i++) {
            const ox = rand(-14, 14), oz = rand(-14, 14);
            if (ox * ox + oz * oz < 9) continue;
            P.spawnRaw(c.x + ox, c.y + rand(-1.2, 0.8), c.z + oz,
              rand(0.25, 0.65), rand(-0.02, 0.05), rand(-0.2, 0.25),
              rand(3.2, 5.5), rand(0.9, 1.4), rand(2.2, 3.2), -1, rand(-0.1, 0.1), 0.11,
              0.82, 0.86, 0.90, 0.35, 0, 1, 0.28);
          }
        } else if (weatherKind === 'night') {
          wAcc1 += dtC * 8 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 4) n1 = 4;
          for (let i = 0; i < n1; i++) {
            const ox = rand(-12, 12), oz = rand(-12, 12);
            if (ox * ox + oz * oz < 9) continue;
            P.spawnRaw(c.x + ox, c.y + rand(-0.8, 3.2), c.z + oz,
              rand(-0.18, 0.22), rand(-0.06, 0.10), rand(-0.18, 0.22),
              rand(4.0, 6.8), rand(0.010, 0.018), 0.006, -1, 0, 0.34,
              0.52, 0.72, 1.15, 0.12, 0, 0, 0.26);
          }
        } else if (weatherKind === 'noon') {
          wAcc1 += dtC * 8 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 4) n1 = 4;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.008, 0.014);
            P.spawnRaw(c.x + rand(-8, 8), c.y + rand(-1.0, 2.5), c.z + rand(-8, 8),
              rand(0.05, 0.22), rand(-0.02, 0.05), rand(-0.08, 0.08),
              rand(3.5, 6.0), sz, sz, -1, 0, 0.36, 1.18, 1.12, 0.96, 0.1, 0, 0, 0.25);
          }
        } else if (weatherKind === 'bio') {
          wAcc1 += dtC * 16 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 6) n1 = 6;
          for (let i = 0; i < n1; i++) {
            PA.spawnRaw(c.x + rand(-10, 10), c.y + rand(-1.0, 3.0), c.z + rand(-10, 10),
              rand(-0.3, 0.3), rand(0.15, 0.55), rand(-0.3, 0.3),
              rand(3.0, 5.2), rand(0.014, 0.028), 0.006, -1, 0, 0.65, 1.2, 4.8, 3.4, 0.25, 0, 0, 0.2);
          }
        } else if (weatherKind === 'space') {
          wAcc1 += dtC * 7 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 3) n1 = 3;
          for (let i = 0; i < n1; i++) {
            const ox = rand(-14, 14), oz = rand(-14, 14);
            // 避开摄像机 4m 内近景，避免跑步冲过超亮微尘导致整屏爆闪
            if (ox * ox + oz * oz < 16) continue;
            PA.spawnRaw(c.x + ox, c.y + rand(-2.0, 4.5), c.z + oz,
              rand(-0.15, 0.15), rand(-0.08, 0.14), rand(-0.15, 0.15),
              rand(4.5, 7.0), rand(0.012, 0.020), 0.006, -1, 0, 0.28, 0.42, 0.80, 1.22, 0.08, 0, 0, 0.28);
          }
        } else if (weatherKind === 'sea') {
          wAcc1 += dtC * 16 * decorScale; wAcc2 += dtC * 4 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 6) n1 = 6;
          let n2 = wAcc2 | 0; wAcc2 -= n2; if (n2 > 4) n2 = 4;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.010, 0.022);
            P.spawnRaw(c.x + rand(-10, 10), c.y + rand(-0.8, 3.2), c.z + rand(-10, 10),
              rand(0.65, 1.55), rand(-0.04, 0.14), rand(-0.35, 0.35),
              rand(3.2, 5.6), sz, sz, -1, 0, 0.44, 0.90, 0.96, 1.05, 0.12, 0, 0, 0.25);
          }
          for (let i = 0; i < n2; i++) {
            P.spawnRaw(c.x + rand(-14, 14), c.y + rand(-1.2, 0.5), c.z + rand(-14, 14),
              rand(1.4, 2.8), rand(0.02, 0.12), rand(-0.3, 0.3),
              rand(2.2, 3.6), rand(0.45, 0.8), rand(1.5, 2.3), -1, rand(-0.15, 0.15), 0.10, 0.82, 0.91, 0.98, 0.3, 0, 1, 0.3);
          }
        } else {
          wAcc1 += dtC * 14 * decorScale;
          let n1 = wAcc1 | 0; wAcc1 -= n1; if (n1 > 6) n1 = 6;
          for (let i = 0; i < n1; i++) {
            const sz = rand(0.008, 0.016);
            P.spawnRaw(c.x + rand(-7, 7), c.y + rand(-1.2, 2.5), c.z + rand(-7, 7),
              rand(0.05, 0.25), rand(-0.03, 0.06), rand(-0.1, 0.1),
              rand(4, 7), sz, sz, -1, 0, 0.55, 1.32, 1.24, 1.04, 0.1, 0, 0, 0.25);
          }
        }
      }
      // F06 空间贴合体积烟雾：先于 smokeSys.update 执行，确保重连补齐与 HE 驱散/回填同帧 0 延迟生效
      const VU = (typeof window !== 'undefined' && window.VolumetricUtil) ? window.VolumetricUtil : null;
      const hasSimTime = simTime != null && Number.isFinite(Number(simTime));
      for (let i = smokes.length - 1; i >= 0; i--) {
        const s = smokes[i];
        if (hasSimTime && Number.isFinite(s.createdAt)) {
          const unifiedT = Number(simTime) - s.createdAt;
          s.t = unifiedT >= -0.05 ? Math.max(0, unifiedT) : (s.t + dt);
        } else {
          s.t += dt;
        }
        s.r = s.maxR * smoothstep(0, 2.2, s.t) * (s.t > s.life - 2 ? smoothstep(s.life + 1, s.life - 2, s.t) : 1);
        const volCells = s.vol && Array.isArray(s.vol.cells) && s.vol.cells.length ? s.vol.cells : null;
        const coreTarget = s.coreTarget || (volCells ? Math.min(168, Math.max(96, volCells.length * 3)) : 120);
        // 核心不透明烟团：始终 100% 密度（T0 == T2 == T3），永不受 AdaptiveGfx/decorScale 削弱
        if (s.t < s.life - 1.5 && (s.coreSpawned || 0) < coreTarget) {
          const fillFrac = clamp(Math.max(s.t, 0.05) / 2.4, 0, 1);
          const desired = Math.min(coreTarget, Math.ceil(coreTarget * fillFrac));
          let need = desired - (s.coreSpawned || 0);
          if (need > 24) need = 24;
          for (let k = 0; k < need; k++) {
            spawnSmokeCorePuff(s, s.cellCursor++, s.t > 2.4 ? s.t : 0);
            s.coreSpawned = (s.coreSpawned || 0) + 1;
          }
        }
        // 装饰性边缘轻缓翻涌（仅此处受 AdaptiveGfx.getDecorScale 缩放，不影响核心战术遮蔽）
        if (s.t >= 2.4 && s.t < s.life - 1.5 && volCells && decorScale > 0.1) {
          s.decorAcc = (s.decorAcc || 0) + dtC * 8 * decorScale;
          let dn = s.decorAcc | 0; s.decorAcc -= dn; if (dn > 2) dn = 2;
          const clockNow = hasSimTime ? Number(simTime) : (s.createdAt + s.t);
          for (let k = 0; k < dn; k++) {
            const cell = volCells[(Math.random() * volCells.length) | 0];
            if (VU && s.vol && s.vol.disruptions && s.vol.disruptions.length) {
              let openHere = false;
              for (let di = 0; di < s.vol.disruptions.length; di++) {
                const d = s.vol.disruptions[di];
                const fac = VU.getDisruptionFactor(d, clockNow);
                if (fac >= 0.45 && Math.hypot(cell.x - d.x, (cell.y - d.y) * 0.85, cell.z - d.z) <= d.radius * (0.45 + 0.55 * fac)) {
                  openHere = true; break;
                }
              }
              if (openHere) continue;
            }
            smokeSys.spawnTagged(
              s.id, false, 0,
              cell.x + rand(-0.3, 0.3), cell.y + rand(-0.2, 0.25), cell.z + rand(-0.3, 0.3),
              rand(-0.18, 0.18), rand(0.05, 0.18), rand(-0.18, 0.18),
              rand(1.2, 2.1), 1.35, 2.35, -1, rand(-0.15, 0.15),
              0.42, 0.72, 0.72, 0.71, 1.8, 0, 1, 0.18,
            );
          }
        }
        const clockNow = hasSimTime ? Number(simTime) : (s.createdAt + s.t);
        applySmokeDisruptionsToParticles(s, clockNow);
        if (s.t > s.life + 1) smokes.splice(i, 1);
      }
      P.update(dt); PA.update(dt); smokeSys.update(dt);
      // 曳光（归一化前测量真实相机距离，近距锐利纤细、远距清晰可读）
      for (let i = 0; i < tracers.length; i++) {
        const t = tracers[i];
        if (!t.active) continue;
        t.head += t.speed * dt;
        const tail = Math.max(0, t.head - 4.4), head = Math.min(t.head, t.len);
        if (tail >= t.len) { t.active = false; t.mesh.visible = false; continue; }
        const segL = head - tail; if (segL <= 0.01) { t.mesh.visible = false; continue; }
        t.mesh.visible = true;
        const c = _v1.copy(t.start).addScaledVector(t.dir, (tail + head) * 0.5);
        const w = _v2.subVectors(cam.position, c);
        const camDist = w.length();
        w.addScaledVector(t.dir, -w.dot(t.dir));
        if (w.lengthSq() < 1e-8) w.set(0, 1, 0).addScaledVector(t.dir, -t.dir.y);
        w.normalize();
        const y = _v3.crossVectors(w, t.dir).normalize();
        const m = t.mesh.matrix;
        const wid = 0.016 + Math.min(0.030, camDist * 0.00062);
        m.set(t.dir.x * segL, y.x * wid, w.x, c.x, t.dir.y * segL, y.y * wid, w.y, c.y, t.dir.z * segL, y.z * wid, w.z, c.z, 0, 0, 0, 1);
        t.mesh.matrixWorldNeedsUpdate = true;
      }
      // 弹壳（O(1) swap-remove + 预分配对象池 + pointSolid skipRamp=true）
      const m4 = _shellM4, q = _shellQ;
      for (let i = 0; i < shellCount; ) {
        const s = shellPool[i];
        s.life += dt;
        if (s.life > 9) {
          const last = --shellCount;
          if (i !== last) {
            shellPool[i] = shellPool[last];
            shellPool[last] = s;
          }
          continue;
        }
        if (!s.rest) {
          s.v.y -= 9.8 * dt;
          s.p.addScaledVector(s.v, dt);
          s.r.x += s.w.x * dt; s.r.y += s.w.y * dt; s.r.z += s.w.z * dt;
          if (!Number.isFinite(s.p.x) || !Number.isFinite(s.p.y) || !Number.isFinite(s.p.z)) {
            const last = --shellCount;
            if (i !== last) { shellPool[i] = shellPool[last]; shellPool[last] = s; }
            continue;
          }
          if (curWorld && curWorld.grid) {
            const top = curWorld.surfaceTop(s.p.x, s.p.z, s.p.y + 0.3);
            if (s.p.y < top + 0.006) {
              s.p.y = top + 0.006;
              if (Math.abs(s.v.y) < 0.6 || s.bounces > 3) { s.rest = true; s.r.x = 0; s.r.z = 0; }
              else {
                s.v.y = -s.v.y * 0.32; s.v.x *= 0.55; s.v.z *= 0.55; s.w.multiplyScalar(0.5); s.bounces++;
                if (s.bounces <= 2 && cam && cam.position) {
                  const d2 = s.p.distanceToSquared(cam.position);
                  if (d2 < 81) {
                    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    const throttleMs = d2 < 9 ? 45 : 95;
                    if (nowMs - _lastShellSndMs >= throttleMs) {
                      _lastShellSndMs = nowMs;
                      const hit = curWorld.raycast ? curWorld.raycast(s.p.x, s.p.y + 0.14, s.p.z, 0, -1, 0, 0.42, _shellHit, true) : null;
                      const surf = shellSurfaceGroup(hit && hit.box ? hit.box.mat : '');
                      const sndName = (typeof Sound !== 'undefined' && Sound.has && Sound.has('shell_clink_' + surf))
                        ? ('shell_clink_' + surf)
                        : 'shell_clink';
                      const atten = clamp(1 - Math.sqrt(d2) / 9.5, 0.2, 1);
                      Sound.play(sndName, { pos: s.p, vol: 0.16 * atten, rate: s.kind === 'shotgun' ? 0.85 : s.kind === 'sniper' ? 0.92 : s.kind === 'pistol' ? 1.18 : 1.04, ref: 1.4, rev: surf === 'metal' ? 0.08 : 0.04 });
                    }
                  }
                }
              }
            }
            if (curWorld.pointSolid(s.p.x, s.p.y, s.p.z, true)) { s.v.x *= -0.3; s.v.z *= -0.3; s.p.addScaledVector(s.v, dt * 2); }
          }
        }
        q.setFromEuler(s.r);
        const sc = SHELL_SCALES[s.kind] || SHELL_SCALES.rifle;
        m4.compose(s.p, q, _shellS.set(sc[0], sc[1], sc[2]));
        shellMesh.setMatrixAt(i, m4);
        const rgb = SHELL_COLORS[s.kind] || SHELL_COLORS.rifle;
        shellMesh.setColorAt(i, _shellCol.setRGB(rgb[0], rgb[1], rgb[2]));
        i++;
      }
      if (shellCount > 0 || prevShellCount > 0) {
        shellMesh.count = shellCount;
        shellMesh.instanceMatrix.needsUpdate = true;
        if (shellMesh.instanceColor) shellMesh.instanceColor.needsUpdate = true;
      }
      prevShellCount = shellCount;
      // G03 丢弃空弹匣池物理与淡出（零碰撞，绝不影响子弹/玩家）
      for (let i = 0; i < magPool.length; i++) {
        const dm = magPool[i];
        if (!dm.active) continue;
        dm.life += dt;
        if (dm.life >= 8.2) {
          dm.active = false;
          dm.mesh.visible = false;
          continue;
        }
        if (dm.life > 6.6) {
          dm.mesh.material.opacity = clamp((8.2 - dm.life) / 1.6, 0, 1);
        }
        if (!dm.rest) {
          dm.v.y -= 9.8 * dt;
          dm.p.addScaledVector(dm.v, dt);
          dm.r.x += dm.w.x * dt; dm.r.y += dm.w.y * dt; dm.r.z += dm.w.z * dt;
          if (!Number.isFinite(dm.p.x) || !Number.isFinite(dm.p.y) || !Number.isFinite(dm.p.z)) {
            dm.active = false;
            dm.mesh.visible = false;
            continue;
          }
          if (curWorld && curWorld.grid) {
            const halfH = dm.style === 'pistol' ? 0.018 : dm.style === 'drum' ? 0.068 : 0.032;
            const top = curWorld.surfaceTop(dm.p.x, dm.p.z, dm.p.y + 0.35);
            if (dm.p.y < top + halfH) {
              dm.p.y = top + halfH;
              if (Math.abs(dm.v.y) < 0.7 || dm.bounces >= 2) {
                dm.rest = true;
                dm.r.x = Math.PI * 0.5;
                dm.r.z = 0;
              } else {
                dm.v.y = -dm.v.y * 0.28;
                dm.v.x *= 0.45; dm.v.z *= 0.45;
                dm.w.multiplyScalar(0.35);
                dm.bounces++;
                if (dm.bounces === 1 && cam && cam.position && dm.p.distanceToSquared(cam.position) < 81) {
                  const hit = curWorld.raycast ? curWorld.raycast(dm.p.x, dm.p.y + 0.15, dm.p.z, 0, -1, 0, 0.45, _magHit, true) : null;
                  const surf = shellSurfaceGroup(hit && hit.box ? hit.box.mat : '');
                  const snd = (typeof Sound !== 'undefined' && Sound.has && Sound.has('shell_clink_' + surf)) ? ('shell_clink_' + surf) : 'shell_clink';
                  Sound.play(snd, { pos: dm.p, vol: 0.24, rate: surf === 'metal' ? 0.42 : 0.34, ref: 2.0, rev: 0.08 });
                }
              }
            }
          }
          dm.mesh.position.copy(dm.p);
          dm.mesh.rotation.copy(dm.r);
        }
      }
      // 枪口焰（平滑衰减避免硬闪消失）
      for (let i = 0; i < flashes.length; i++) {
        const f = flashes[i];
        if (f.sp.visible) {
          f.t += dt;
          if (f.t > 0.055) f.sp.visible = false;
          else f.sp.material.opacity = 1 - f.t / 0.055;
        }
      }
      // 动态光
      for (let i = 0; i < lights.length; i++) {
        const L = lights[i];
        if (L.t < L.dur) { L.t += dt; L.l.intensity = L.peak * Math.max(0, 1 - L.t / L.dur); } else L.l.intensity = 0;
      }
      // Zeus x27 电弧更新
      for (let i = 0; i < zeusArcs.length; i++) {
        const arc = zeusArcs[i];
        if (!arc.active) continue;
        arc.t += dt;
        if (arc.t >= arc.dur) {
          arc.active = false;
          arc.coreLine.visible = false; arc.sub1Line.visible = false; arc.sub2Line.visible = false;
          continue;
        }
        arc.jitterT += dt;
        if (arc.jitterT >= 0.04) { arc.jitterT = 0; jitterZeusArc(arc); }
        const fade = 1 - arc.t / arc.dur;
        arc.coreMat.opacity = fade;
        arc.sub1Mat.opacity = fade * 0.78;
        arc.sub2Mat.opacity = fade * 0.65;
      }
      // v5.0 冲击波环更新
      for (let i = 0; i < shockRings.length; i++) {
        const sr = shockRings[i];
        if (!sr.active) continue;
        sr.t += dt;
        if (sr.t >= sr.dur) {
          sr.active = false;
          sr.mesh.visible = false;
          continue;
        }
        const f = sr.t / sr.dur;
        sr.mesh.scale.setScalar(lerp(0.35, sr.maxR, easeOut(f)));
        sr.mat.opacity = (1 - f) * (1 - f) * 0.92;
      }
      // F04 水面扩散涟漪环更新
      for (let i = 0; i < rippleRings.length; i++) {
        const rr = rippleRings[i];
        if (!rr.active) continue;
        rr.t += dt;
        if (rr.t >= rr.dur) {
          rr.active = false;
          rr.mesh.visible = false;
          continue;
        }
        const f = rr.t / rr.dur;
        rr.mesh.scale.setScalar(lerp(0.14, rr.maxR, easeOut(f)));
        rr.mat.opacity = (1 - f) * (1 - f) * rr.baseOp;
      }
      // 抛物线落点光环呼吸
      if (trajRing && trajRing.visible) {
        trajPulseT += dt;
        trajRing.scale.setScalar(1 + Math.sin(trajPulseT * 6) * 0.07);
      }
      // F07 地形感知燃烧弹火焰体积（仅在未熄灭单元格按真实地表高度渲染）
      let nearFire = null, nearD2 = Infinity, nearK = 0;
      for (let i = fires.length - 1; i >= 0; i--) {
        const f = fires[i];
        f.t += dt;
        let activeCells = null;
        if (f.patch && Array.isArray(f.patch.cells)) {
          activeCells = f.patch.cells.filter((c) => c && c.active);
          if (!activeCells.length) f.active = false;
        }
        if (!f.active || f.t >= f.life) { f.active = false; fires.splice(i, 1); continue; }
        const k = smoothstep(0, 0.35, f.t) * (f.t > f.life - 1.1 ? smoothstep(f.life, f.life - 1.1, f.t) : 1);
        const rad = f.r * (0.28 + 0.72 * smoothstep(0, 0.55, f.t));
        const cellFrac = activeCells && f.patch && f.patch.cells.length ? clamp(activeCells.length / f.patch.cells.length, 0.15, 1.0) : 1.0;
        const pickFirePt = () => {
          if (activeCells && activeCells.length) {
            const c = activeCells[(Math.random() * activeCells.length) | 0];
            return { x: c.x + rand(-0.42, 0.42), y: c.y, z: c.z + rand(-0.42, 0.42) };
          }
          const a = Math.random() * 6.2831853, rr = Math.sqrt(Math.random()) * rad * 0.92;
          return { x: f.pos.x + Math.cos(a) * rr, y: f.pos.y, z: f.pos.z + Math.sin(a) * rr };
        };
        f.flameAcc = (f.flameAcc || 0) + dtC * 52 * k * cellFrac;
        let flameCount = f.flameAcc | 0; f.flameAcc -= flameCount; if (flameCount > 6) flameCount = 6;
        for (let m = 0; m < flameCount; m++) {
          const pt = pickFirePt();
          const hot = Math.random();
          PA.spawnRaw(pt.x, pt.y + 0.12, pt.z,
            rand(-0.45, 0.45), rand(1.1, 2.3), rand(-0.45, 0.45),
            rand(0.28, 0.58), rand(0.32, 0.62), rand(0.72, 1.3), -1, rand(-1.4, 1.4), 0.78 * k,
            8.0 + hot * 2.8, 2.3 + hot * 3.3, 0.35 + hot * 0.95, 1.6, -1.7, 1, 0.12);
        }
        f.sparkAcc = (f.sparkAcc || 0) + dtC * 16 * k * cellFrac * decorScale;
        let sparkCount = f.sparkAcc | 0; f.sparkAcc -= sparkCount; if (sparkCount > 3) sparkCount = 3;
        for (let m = 0; m < sparkCount; m++) {
          const pt = pickFirePt();
          PA.spawnRaw(pt.x, pt.y + 0.25, pt.z,
            rand(-0.7, 0.7), rand(2.2, 4.4), rand(-0.7, 0.7),
            rand(0.4, 0.85), 0.032, 0.008, -1, 0, 0.95 * k, 12.5, 6.8, 1.8, 0.8, 0.8, 2, 0);
        }
        f.smokeAcc = (f.smokeAcc || 0) + dtC * 15 * k * cellFrac * decorScale;
        let smokeCount = f.smokeAcc | 0; f.smokeAcc -= smokeCount; if (smokeCount > 3) smokeCount = 3;
        for (let m = 0; m < smokeCount; m++) {
          const pt = pickFirePt();
          P.spawnRaw(pt.x, pt.y + 0.45, pt.z,
            rand(-0.35, 0.35), rand(1.1, 2.1), rand(-0.35, 0.35),
            rand(1.0, 1.8), rand(0.45, 0.72), rand(1.4, 2.3), -1, rand(-0.4, 0.4), 0.34 * k,
            0.14, 0.12, 0.11, 1.4, -0.45, 1, 0.14);
        }
        const d2 = f.pos.distanceToSquared(cam.position);
        if (d2 < nearD2) { nearD2 = d2; nearFire = f; nearK = k * cellFrac; }
      }
      if (fireLight) {
        if (nearFire) {
          fireLight.position.set(nearFire.pos.x, nearFire.pos.y + 0.85, nearFire.pos.z);
          fireLight.intensity = (6.5 + Math.sin(nearFire.t * 23) * 1.4 + Math.cos(nearFire.t * 37) * 0.9) * nearK;
        } else {
          fireLight.intensity = 0;
        }
      }
    },

    // 视线是否被烟雾遮挡（优先委托给 VolumetricUtil 统一时钟/空间贴合判定，低画质严禁透视）
    smokeBlocks(a, b, now) {
      if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.isLineBlockedBySmoke === 'function') {
        const vSmokes = window.VolumetricUtil.getSmokes ? window.VolumetricUtil.getSmokes() : null;
        if (vSmokes && vSmokes.length) {
          const clockNow = Number.isFinite(Number(now)) ? Number(now) : lastSimTime;
          return window.VolumetricUtil.isLineBlockedBySmoke(a, b, clockNow);
        }
      }
      for (const s of smokes) {
        if (s.r < 0.8) continue;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const L2 = dx * dx + dy * dy + dz * dz; if (L2 < 1e-6) continue;
        const cy = s.pos.y + s.r * 0.45;
        let t = ((s.pos.x - a.x) * dx + (cy - a.y) * dy + (s.pos.z - a.z) * dz) / L2;
        t = clamp(t, 0, 1);
        const px = a.x + dx * t - s.pos.x, py = a.y + dy * t - cy, pz = a.z + dz * t - s.pos.z;
        if (px * px + py * py * 1.6 + pz * pz < s.r * s.r * 0.8) return true;
      }
      return false;
    },

    setFog(color, density) {
      for (const sys of [P, PA, smokeSys]) { if (!sys) continue; sys.mat.uniforms.fogColor.value.copy(color); sys.mat.uniforms.fogDensity.value = density; }
    },
    setLighting(sunDir, lightCfg) {
      const sc = lightCfg && lightCfg.sunColor != null ? lightCfg.sunColor : 0xffe4c0;
      const sk = lightCfg && lightCfg.hemiSky != null ? lightCfg.hemiSky : 0xb9cfff;
      const gn = lightCfg && lightCfg.hemiGround != null ? lightCfg.hemiGround : 0x9b7e5c;
      if (P) P.setLighting(sunDir, sc, sk, gn);
      if (smokeSys) smokeSys.setLighting(sunDir, sc, sk, gn);
    },
    getSmokes() { return smokes; },
    getFires() { return fires; },
    getSmokeVisualStats(smokeId, probe) {
      const out = {
        totalPuffs: 0,
        corePuffs: 0,
        visibleCorePuffs: 0,
        clearedCorePuffs: 0,
        decorPuffs: 0,
        avgCoreAlpha: 0,
        visibleCoreInside: 0,
        clearedCoreInside: 0,
        visibleCoreOutside: 0,
      };
      if (!smokeSys) return out;
      const n = smokeSys.n;
      let alphaSum = 0;
      const hasProbe = probe && Number.isFinite(Number(probe.x)) && Number.isFinite(Number(probe.radius));
      const prx = hasProbe ? Number(probe.x) : 0;
      const pry = hasProbe ? (Number(probe.y) || 0) : 0;
      const prz = hasProbe ? (Number(probe.z) || 0) : 0;
      const prr = hasProbe ? Number(probe.radius) : 0;
      for (let i = 0; i < n; i++) {
        if (smokeId && smokeSys.ownerId[i] !== smokeId) continue;
        out.totalPuffs++;
        if (smokeSys.isCore[i]) {
          out.corePuffs++;
          const vis = smokeSys.visMod[i];
          const alpha = smokeSys.aCol[i * 4 + 3];
          const cleared = vis <= 0.05 || alpha <= 0.02 || smokeSys.aSR[i * 3] <= 0.01;
          if (cleared) out.clearedCorePuffs++;
          else {
            out.visibleCorePuffs++;
            alphaSum += alpha;
          }
          if (hasProbe) {
            const k = i * 3;
            const d = Math.hypot(smokeSys.p[k] - prx, (smokeSys.p[k + 1] - pry) * 0.85, smokeSys.p[k + 2] - prz);
            if (d <= prr) {
              if (cleared) out.clearedCoreInside++;
              else out.visibleCoreInside++;
            } else if (!cleared) {
              out.visibleCoreOutside++;
            }
          }
        } else {
          out.decorPuffs++;
        }
      }
      if (out.visibleCorePuffs > 0) out.avgCoreAlpha = alphaSum / out.visibleCorePuffs;
      return out;
    },
    clearRound() {
      smokes.length = 0;
      if (typeof window !== 'undefined' && window.VolumetricUtil && typeof window.VolumetricUtil.clearAll === 'function') {
        window.VolumetricUtil.clearAll({ keepEpoch: true });
      }
      if (smokeSys) smokeSys.clear();
      if (P) P.clear();
      if (PA) PA.clear();
      shellCount = 0; prevShellCount = 0;
      if (shellMesh) shellMesh.count = 0;
      for (let i = 0; i < magPool.length; i++) {
        magPool[i].active = false;
        magPool[i].rest = false;
        magPool[i].life = 0;
        if (magPool[i].mesh) {
          magPool[i].mesh.visible = false;
          magPool[i].mesh.material.opacity = 1;
        }
      }
      fires.length = 0;
      if (fireLight) fireLight.intensity = 0;
      for (let i = 0; i < lights.length; i++) { lights[i].t = lights[i].dur; lights[i].l.intensity = 0; }
      for (let i = 0; i < flashes.length; i++) { flashes[i].sp.visible = false; flashes[i].t = 0; }
      for (let i = 0; i < tracers.length; i++) { tracers[i].active = false; tracers[i].mesh.visible = false; }
      for (let i = 0; i < zeusArcs.length; i++) {
        const arc = zeusArcs[i];
        arc.active = false;
        arc.coreLine.visible = false; arc.sub1Line.visible = false; arc.sub2Line.visible = false;
      }
      for (let i = 0; i < shockRings.length; i++) {
        shockRings[i].active = false;
        shockRings[i].mesh.visible = false;
      }
      for (let i = 0; i < rippleRings.length; i++) {
        rippleRings[i].active = false;
        rippleRings[i].mesh.visible = false;
      }
      wAcc1 = 0; wAcc2 = 0;
      api.clearImpactMarkers();
      api.clearTraj();
      api.clearNadePracticeMarkers();
    },
    clearAll() {
      api.clearRound();
      if (holes) holes.clear();
      if (blood) blood.clear();
      if (scorch) scorch.clear();
      if (slashMarks) slashMarks.clear();
    },
  };
  const _shellM4 = new THREE.Matrix4(), _shellQ = new THREE.Quaternion(), _shellS = new THREE.Vector3();
  const _impM4 = new THREE.Matrix4(), _impCol = new THREE.Color();
  return api;
})();
