#!/usr/bin/env node
/**
 * scripts/build-character-glbs.mjs
 *
 * Generates CS2-grade realistic military 3D .glb assets for Sandstorm v4.0:
 *   1. public/sandstorm/assets/models/characters/ct.glb  (3P 12-bone smooth-skinned CT operator)
 *   2. public/sandstorm/assets/models/characters/t.glb   (3P 12-bone smooth-skinned T operator)
 *   3. public/sandstorm/assets/models/arms/arms_ct.glb   (1P CT sculpted tactical sleeve & gloves)
 *   4. public/sandstorm/assets/models/arms/arms_t.glb    (1P T rolled sleeve, forearm & fingerless gloves)
 *
 * Rig & runtime guarantees:
 *   - 3P characters embed exact 12-bone glTF 2.0 `skins` matching Models.Humanoid & Ragdoll:
 *       hips (0,0.95,0) -> spine (0,0.04,0) -> neck (0,0.48,0) -> head (0,0.08,0)
 *       spine -> shL (-0.2,0.42,0) -> elL (0,-0.28,0), shR (0.2,0.42,0) -> elR (0,-0.28,0)
 *       hips  -> hipL (-0.095,-0.06,0) -> knL (0,-0.42,0), hipR (0.095,-0.06,0) -> knR (0,-0.42,0)
 *   - True smooth dual-bone weights across hips/spine, spine/neck, spine/sh, sh/el, hips/hip, hip/kn.
 *   - Rigid bone 3 (`head`) geometry matching CT & T headshot ellipsoids verbatim.
 *   - 1P arms export named nodes: Sleeve (strictly 0.332m Y-length centered at 0),
 *     FistR, FistL, SupportR, SupportL (all positive scale, verified outward normals).
 *   - Lean geometry-only .glb using canonical character material slot names for FlowTextureLib.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  MeshBuilder,
  SkinnedMeshBuilder,
  createSlotPool,
  writeGLB,
  validateGLB,
  clamp,
  lerp,
  smoothstep,
} from './lib/glb-builder.mjs';

const ROOT = process.cwd();
const OUT_CHAR_CT = path.resolve(ROOT, 'public/sandstorm/assets/models/characters/ct.glb');
const OUT_CHAR_T  = path.resolve(ROOT, 'public/sandstorm/assets/models/characters/t.glb');
const OUT_ARMS_CT = path.resolve(ROOT, 'public/sandstorm/assets/models/arms/arms_ct.glb');
const OUT_ARMS_T  = path.resolve(ROOT, 'public/sandstorm/assets/models/arms/arms_t.glb');

// ============================================================================
//  1. Exact 12-Bone Hierarchy Spec (Millimeter Match to Models.Humanoid)
// ============================================================================
const BONE = Object.freeze({
  hips: 0,
  spine: 1,
  neck: 2,
  head: 3,
  shL: 4,
  elL: 5,
  shR: 6,
  elR: 7,
  hipL: 8,
  knL: 9,
  hipR: 10,
  knR: 11,
});

const BONE_SPEC = [
  { name: 'hips',  parent: -1,         t: [0, 0.95, 0],       world: [0, 0.95, 0] },
  { name: 'spine', parent: BONE.hips,  t: [0, 0.04, 0],       world: [0, 0.99, 0] },
  { name: 'neck',  parent: BONE.spine, t: [0, 0.48, 0],       world: [0, 1.47, 0] },
  { name: 'head',  parent: BONE.neck,  t: [0, 0.08, 0],       world: [0, 1.55, 0] },
  { name: 'shL',   parent: BONE.spine, t: [-0.2, 0.42, 0],    world: [-0.2, 1.41, 0] },
  { name: 'elL',   parent: BONE.shL,   t: [0, -0.28, 0],      world: [-0.2, 1.13, 0] },
  { name: 'shR',   parent: BONE.spine, t: [0.2, 0.42, 0],     world: [0.2, 1.41, 0] },
  { name: 'elR',   parent: BONE.shR,   t: [0, -0.28, 0],      world: [0.2, 1.13, 0] },
  { name: 'hipL',  parent: BONE.hips,  t: [-0.095, -0.06, 0], world: [-0.095, 0.89, 0] },
  { name: 'knL',   parent: BONE.hipL,  t: [0, -0.42, 0],      world: [-0.095, 0.47, 0] },
  { name: 'hipR',  parent: BONE.hips,  t: [0.095, -0.06, 0],  world: [0.095, 0.89, 0] },
  { name: 'knR',   parent: BONE.hipR,  t: [0, -0.42, 0],      world: [0.095, 0.47, 0] },
];

function buildCharacterNodes(rootName) {
  const nodes = [
    { name: rootName, children: [1, 2] },
    { name: 'Character', mesh: 0, skin: 0 },
  ];
  const childrenMap = Array.from({ length: BONE_SPEC.length }, () => []);
  for (let i = 0; i < BONE_SPEC.length; i++) {
    const p = BONE_SPEC[i].parent;
    if (p >= 0) childrenMap[p].push(i + 2);
  }
  for (let i = 0; i < BONE_SPEC.length; i++) {
    const nd = { name: BONE_SPEC[i].name, translation: BONE_SPEC[i].t.slice() };
    if (childrenMap[i].length > 0) nd.children = childrenMap[i];
    nodes.push(nd);
  }
  const joints = BONE_SPEC.map((_, i) => i + 2);
  return {
    nodes,
    skins: [{
      name: 'Sandstorm_Humanoid_12Bone',
      skeleton: 2,
      joints,
    }],
  };
}

// ============================================================================
//  2. Lean, High-Fidelity Organic & Tactical Geometry Helpers
// ============================================================================

function rotXYZ(x, y, z, rx = 0, ry = 0, rz = 0) {
  let x1 = x, y1 = y, z1 = z;
  if (rx) {
    const c = Math.cos(rx), s = Math.sin(rx);
    const ny = y1 * c - z1 * s, nz = y1 * s + z1 * c;
    y1 = ny; z1 = nz;
  }
  if (ry) {
    const c = Math.cos(ry), s = Math.sin(ry);
    const nx = x1 * c + z1 * s, nz = -x1 * s + z1 * c;
    x1 = nx; z1 = nz;
  }
  if (rz) {
    const c = Math.cos(rz), s = Math.sin(rz);
    const nx = x1 * c - y1 * s, ny = x1 * s + y1 * c;
    x1 = nx; y1 = ny;
  }
  return [x1, y1, z1];
}

/**
 * Ultra-compact 8-vertex molded block (8 verts, 12 tris, outward unit corner normals)
 * for small rubber/fabric hardware (boot lugs, lace bars, MOLLE slats, pouch toggles,
 * velcro tabs, strap buckles). Gives subtle molded-edge shading at 1/3 the vertex cost.
 */
function addMoldedBlock(builder, w, h, d, cx, cy, cz, rx = 0, ry = 0, rz = 0, uvScale = 5.0) {
  const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
  const invS3 = 1 / Math.sqrt(3);
  const corners = [
    [-1, -1, -1], [ 1, -1, -1], [ 1,  1, -1], [-1,  1, -1],
    [-1, -1,  1], [ 1, -1,  1], [ 1,  1,  1], [-1,  1,  1],
  ];
  const v = corners.map(([sx, sy, sz]) => {
    const [px, py, pz] = rotXYZ(sx * hw, sy * hh, sz * hd, rx, ry, rz);
    const [nx, ny, nz] = rotXYZ(sx * invS3, sy * invS3, sz * invS3, rx, ry, rz);
    return builder.addVertex(
      px + cx, py + cy, pz + cz,
      nx, ny, nz,
      (sx * 0.5 + 0.5) * w * uvScale,
      (sy * 0.5 + 0.5) * h * uvScale,
    );
  });
  // Outward CCW quads for all 6 faces
  builder.addQuad(v[4], v[5], v[6], v[7]); // +Z
  builder.addQuad(v[1], v[0], v[3], v[2]); // -Z
  builder.addQuad(v[5], v[1], v[2], v[6]); // +X
  builder.addQuad(v[0], v[4], v[7], v[3]); // -X
  builder.addQuad(v[7], v[6], v[2], v[3]); // +Y
  builder.addQuad(v[0], v[1], v[5], v[4]); // -Y
}

/**
 * Crisp 24-vertex hard-edged box (24 verts, 12 tris) for sharp metallic/flat plaques.
 */
function addSolidBox(builder, w, h, d, cx, cy, cz, rx = 0, ry = 0, rz = 0, uvScale = 5.0) {
  const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
  const faces = [
    // +Z
    { n: [0, 0, 1],  pts: [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]], uv: [w, h] },
    // -Z
    { n: [0, 0, -1], pts: [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd]], uv: [w, h] },
    // +X
    { n: [1, 0, 0],  pts: [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd]], uv: [d, h] },
    // -X
    { n: [-1, 0, 0], pts: [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd]], uv: [d, h] },
    // +Y
    { n: [0, 1, 0],  pts: [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd]], uv: [w, d] },
    // -Y
    { n: [0, -1, 0], pts: [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd]], uv: [w, d] },
  ];
  const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const f of faces) {
    const [nx, ny, nz] = rotXYZ(f.n[0], f.n[1], f.n[2], rx, ry, rz);
    const idx = [];
    for (let i = 0; i < 4; i++) {
      const p = f.pts[i];
      const [px, py, pz] = rotXYZ(p[0], p[1], p[2], rx, ry, rz);
      idx.push(builder.addVertex(
        px + cx, py + cy, pz + cz,
        nx, ny, nz,
        uvs[i][0] * f.uv[0] * uvScale,
        uvs[i][1] * f.uv[1] * uvScale,
      ));
    }
    builder.addQuad(idx[0], idx[1], idx[2], idx[3]);
  }
}

/**
 * Lean smooth-chamfered tactical block (8-pt octagonal profile, 2-ring or 4-ring bevel):
 * uses 2.2x fewer vertices than 12-pt addBevelBox while preserving realistic rounded edges!
 */
function addChamferBox(builder, w, h, d, r, cx, cy, cz, rx = 0, ry = 0, rz = 0, bevelZ = 0.004, ringsMode = 4) {
  const bz = Math.min(bevelZ, d * 0.28, w * 0.22, h * 0.22);
  const hz = d * 0.5;
  const iw = Math.max(w * 0.3, w - bz * 1.4);
  const ih = Math.max(h * 0.3, h - bz * 1.4);
  const ir = Math.max(0.0004, r - bz * 0.45);
  const rawRings = ringsMode === 2
    ? [
        MeshBuilder.rectRing(w, h, r, 1, 0, 0, -hz),
        MeshBuilder.rectRing(w, h, r, 1, 0, 0,  hz),
      ]
    : [
        MeshBuilder.rectRing(iw, ih, ir, 1, 0, 0, -hz),
        MeshBuilder.rectRing(w,  h,  r,  1, 0, 0, -hz + bz),
        MeshBuilder.rectRing(w,  h,  r,  1, 0, 0,  hz - bz),
        MeshBuilder.rectRing(iw, ih, ir, 1, 0, 0,  hz),
      ];
  const rotRings = rawRings.map((ring) =>
    ring.map(([x, y, z]) => {
      const [x1, y1, z1] = rotXYZ(x, y, z, rx, ry, rz);
      return [x1 + cx, y1 + cy, z1 + cz];
    }),
  );
  builder.addLoft(rotRings, { capStart: true, capEnd: true, uvScale: 5.0, uScale: 1.2 });
}

/**
 * Generate a horizontal cross-section ring at height y with superellipse power `p`
 * and optional organic/tactical radial modifier `mod(angle) -> [scaleX, scaleZ, dy]`.
 */
function organicRingY(y, rx, rz, segs = 12, cx = 0, cz = 0, p = 2.0, mod = null) {
  const ring = [];
  const exp = 2 / p;
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    let sx = Math.sign(ca) * Math.pow(Math.abs(ca), exp) * rx;
    let sz = Math.sign(sa) * Math.pow(Math.abs(sa), exp) * rz;
    let dy = 0;
    if (mod) {
      const m = mod(a, sx, sz);
      if (m) {
        sx *= m[0] ?? 1;
        sz *= m[1] ?? 1;
        dy = m[2] ?? 0;
      }
    }
    ring.push([cx + sx, y + dy, cz + sz]);
  }
  return ring;
}

function addAnatomicalLoft(builder, specs, segs, weightFn, opts = {}) {
  const rings = specs.map((sp) =>
    organicRingY(
      sp.y,
      sp.rx,
      sp.rz,
      segs,
      sp.cx ?? 0,
      sp.cz ?? 0,
      sp.p ?? 2.0,
      sp.mod ?? null,
    ),
  );
  if (weightFn && builder instanceof SkinnedMeshBuilder) {
    builder.addSmoothSkinnedLoft(rings, weightFn, {
      capStart: opts.capStart ?? true,
      capEnd: opts.capEnd ?? true,
      uvScale: opts.uvScale ?? 2.6,
      uScale: opts.uScale ?? 1.25,
      sharpRings: opts.sharpRings ?? false,
    });
  } else {
    builder.addLoft(rings, {
      capStart: opts.capStart ?? true,
      capEnd: opts.capEnd ?? true,
      uvScale: opts.uvScale ?? 2.6,
      uScale: opts.uScale ?? 1.25,
      sharpRings: opts.sharpRings ?? false,
    });
  }
}

/**
 * Thick-walled solid ballistic shell (outer dome + beveled rim + inner wall),
 * guaranteeing zero missing backfaces when viewed from below.
 */
function addThickBallisticShell(builder, {
  cx = 0, baseY = 1.66, cz = 0.004,
  rx = 0.104, ry = 0.112, rz = 0.111,
  thickness = 0.0085,
  segsU = 14, segsV = 5,
  rimYFn = () => 0,
  uvScale = 4.0,
}) {
  const rings = [];
  const makeShellRing = (vFrac, isInner) => {
    const phi = lerp(Math.PI * 0.5, 0.10, vFrac);
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    const dr = isInner ? -thickness : 0;
    const ring = [];
    for (let u = 0; u < segsU; u++) {
      const a = (u / segsU) * Math.PI * 2;
      const rimOff = rimYFn(a) * Math.pow(1 - vFrac, 1.35);
      ring.push([
        cx + Math.cos(a) * sp * (rx + dr),
        baseY + cp * (ry + dr * 0.85) + rimOff,
        cz + Math.sin(a) * sp * (rz + dr),
      ]);
    }
    return ring;
  };

  // Inner dome (2 steps from apex to inner rim)
  rings.push(makeShellRing(1.0, true));
  rings.push(makeShellRing(0.45, true));
  rings.push(makeShellRing(0.0, true));
  // Rim bottom lip
  {
    const ring = [];
    for (let u = 0; u < segsU; u++) {
      const a = (u / segsU) * Math.PI * 2;
      const rimOff = rimYFn(a);
      ring.push([
        cx + Math.cos(a) * (rx - thickness * 0.45),
        baseY + rimOff - 0.0025,
        cz + Math.sin(a) * (rz - thickness * 0.45),
      ]);
    }
    rings.push(ring);
  }
  // Outer dome (segsV smooth steps to crown)
  for (let i = 0; i <= segsV; i++) {
    rings.push(makeShellRing(i / segsV, false));
  }

  builder.addLoft(rings, { capStart: true, capEnd: true, uvScale });
}

/**
 * Curved wrap-around panoramic visor/goggle lens or frame band (closed 3D volume).
 */
function addCurvedWrapBand(builder, {
  cx = 0, cy = 1.662, cz = 0.0,
  rx = 0.098, rz = 0.106,
  halfH = 0.017,
  thickness = 0.007,
  angStart = -Math.PI * 0.84,
  angEnd = -Math.PI * 0.16,
  steps = 6,
  tiltX = 0,
  archTop = 0.004,
  noseNotch = 0.007,
  uvScale = 6.0,
}) {
  const rings = [];
  const cosT = Math.cos(tiltX), sinT = Math.sin(tiltX);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = lerp(angStart, angEnd, t);
    const centerFactor = Math.sin(t * Math.PI);
    const noseBump = Math.pow(centerFactor, 4) * noseNotch;
    const hTop = halfH + centerFactor * archTop;
    const hBot = -halfH + noseBump;
    const ca = Math.cos(a), sa = Math.sin(a);
    const bx = cx + ca * rx;
    const bz = cz + sa * rz;
    const localPts = [
      [0, hBot],
      [thickness, hBot],
      [thickness, hTop],
      [0, hTop],
    ];
    rings.push(localPts.map(([dr, ly]) => [
      bx + ca * dr,
      cy + ly * cosT,
      bz + sa * dr + ly * sinT,
    ]));
  }
  builder.addLoft(rings, { capStart: true, capEnd: true, uvScale });
}

/**
 * Sculpted treaded combat boot (rigid on knL or knR), sole bottom strictly at world y = 0.000.
 */
function addCombatBoot(pool, boneIdx, cx, isCT) {
  const upper = pool.get(isCT ? 'Char_Gear_CT' : 'Char_Gear_T');
  const sole  = pool.get(isCT ? 'Char_Plain_CT' : 'Char_Plain_T');

  upper.withBone(boneIdx, (b) => {
    // Ankle shaft & padded collar (y = 0.166 down to 0.064)
    addAnatomicalLoft(b, [
      { y: 0.166, rx: 0.049, rz: 0.054, cx, cz: 0.002, p: 2.1 },
      { y: 0.144, rx: 0.053, rz: 0.058, cx, cz: 0.002, p: 2.2 },
      { y: 0.104, rx: 0.048, rz: 0.056, cx, cz: 0.000, p: 2.2 },
      { y: 0.064, rx: 0.049, rz: 0.064, cx, cz: -0.012, p: 2.3 },
    ], 10, null, { capStart: false, capEnd: true, uvScale: 4.0 });

    // Sculpted foot vamp & rounded reinforced toe cap (8-pt chamfer profile)
    const vampRings = [
      MeshBuilder.rectRing(0.084, 0.066, 0.022, 1, cx, 0.056,  0.066, 0, 0.004),
      MeshBuilder.rectRing(0.094, 0.070, 0.024, 1, cx, 0.058,  0.018, 0, 0.006),
      MeshBuilder.rectRing(0.092, 0.064, 0.024, 1, cx, 0.055, -0.040, 0, 0.007),
      MeshBuilder.rectRing(0.096, 0.052, 0.022, 1, cx, 0.048, -0.108, 0, 0.005),
      MeshBuilder.rectRing(0.084, 0.042, 0.020, 1, cx, 0.043, -0.152, 0, 0.003),
      MeshBuilder.rectRing(0.060, 0.030, 0.014, 1, cx, 0.038, -0.174, 0, 0.002),
    ];
    b.addLoft(vampRings, { capStart: true, capEnd: true, uvScale: 4.5 });
  });

  sole.withBone(boneIdx, (b) => {
    // Lace tongue & eyelet ladder bars
    addMoldedBlock(b, 0.034, 0.092, 0.015, cx, 0.112, -0.052, 0.14, 0, 0);
    for (let i = 0; i < 3; i++) {
      addMoldedBlock(b, 0.044, 0.007, 0.009, cx, 0.082 + i * 0.024, -0.058 + i * 0.003, 0.12, 0, 0);
    }

    // Midsole welt (y = 0.024..0.010)
    const midsoleRings = [
      MeshBuilder.rectRing(0.090, 0.015, 0.018, 1, cx, 0.017,  0.072),
      MeshBuilder.rectRing(0.098, 0.015, 0.020, 1, cx, 0.017,  0.014),
      MeshBuilder.rectRing(0.088, 0.014, 0.018, 1, cx, 0.018, -0.040),
      MeshBuilder.rectRing(0.102, 0.015, 0.020, 1, cx, 0.017, -0.110),
      MeshBuilder.rectRing(0.090, 0.014, 0.020, 1, cx, 0.018, -0.162),
      MeshBuilder.rectRing(0.066, 0.012, 0.014, 1, cx, 0.020, -0.178),
    ];
    b.addLoft(midsoleRings, { capStart: true, capEnd: true, uvScale: 5.0 });

    // Lugged rubber heel & 4 forefoot tread cleats (bottom strictly at y = 0.000!)
    addMoldedBlock(b, 0.090, 0.012, 0.076, cx, 0.006, 0.032);
    for (const lz of [-0.068, -0.102, -0.136]) {
      addMoldedBlock(b, 0.094, 0.012, 0.022, cx, 0.006, lz);
    }
    addMoldedBlock(b, 0.074, 0.011, 0.020, cx, 0.0065, -0.164);
  });
}

/**
 * Sculpted 3P tactical gloved hand rigidly attached to elL (sx=-1) or elR (sx=+1).
 * Palm center sits at el local y = -0.27 (world y = 0.86) matching Humanoid.solveArm IK.
 */
function add3PGlovedHand(pool, boneIdx, sx, isCT) {
  const glove = pool.get('Char_Glove');
  const skin  = pool.get('Char_Skin');
  const wx = sx * 0.20;

  glove.withBone(boneIdx, (b) => {
    // Tactical wrist cuff (world y = 0.922..0.878)
    addAnatomicalLoft(b, [
      { y: 0.922, rx: 0.038, rz: 0.033, cx: wx, cz: 0, p: 2.2 },
      { y: 0.900, rx: 0.040, rz: 0.035, cx: wx, cz: 0, p: 2.25 },
      { y: 0.878, rx: 0.036, rz: 0.033, cx: wx, cz: 0, p: 2.2 },
    ], 8, null, { uvScale: 6.0 });

    // Sculpted palm, knuckle armor ridge, curled gripping fingers, opposed thumb
    addChamferBox(b, 0.032, 0.072, 0.078, 0.011, wx + sx * 0.002, 0.846, -0.002, 0, 0, 0, 0.004, 2);
    addMoldedBlock(b, 0.014, 0.020, 0.074, wx + sx * 0.016, 0.828, -0.004);
    addChamferBox(b, 0.032, 0.044, 0.072, 0.011, wx - sx * 0.018, 0.806, -0.004, 0, 0, -sx * 0.34, 0.004, 2);
    b.addCylAxis(
      [wx - sx * 0.004, 0.866, -0.026],
      [wx - sx * 0.016, 0.836, -0.056],
      0.013, 0.011, 7,
    );
  });

  if (!isCT) {
    skin.withBone(boneIdx, (b) => {
      addChamferBox(b, 0.022, 0.022, 0.064, 0.007, wx - sx * 0.028, 0.814, -0.004, 0, 0, 0, 0.003, 2);
      b.addSphere(wx - sx * 0.018, 0.832, -0.059, 0.010, 0.011, 0.011, 7, 5);
    });
  }
}

// ============================================================================
//  3. Smooth Dual-Bone Weight Functions (Zero Tearing Across All 12 Bones)
// ============================================================================

function torsoWeightFn(_ringT, _ringIdx, pos) {
  const y = pos[1];
  if (y <= 0.93) return BONE.hips;
  if (y < 1.07) {
    const t = smoothstep(0.93, 1.07, y);
    return [[BONE.hips, 1 - t], [BONE.spine, t]];
  }
  if (y <= 1.43) return BONE.spine;
  const t = smoothstep(1.43, 1.50, y);
  return [[BONE.spine, 1 - t], [BONE.neck, t]];
}

function neckWeightFn(_ringT, _ringIdx, pos) {
  const y = pos[1];
  if (y <= 1.43) return BONE.spine;
  if (y < 1.495) {
    const t = smoothstep(1.43, 1.495, y);
    return [[BONE.spine, 1 - t], [BONE.neck, t]];
  }
  return BONE.neck;
}

function makeArmWeightFn(shBone, elBone, sx) {
  return (_ringT, _ringIdx, pos) => {
    const x = pos[0], y = pos[1];
    if (y > 1.365) {
      const yFac = smoothstep(1.365, 1.455, y);
      const inward = clamp((0.23 - sx * x) / 0.11, 0, 1);
      const wSpine = clamp(yFac * (0.18 + 0.50 * inward), 0, 0.68);
      if (wSpine > 0.005) return [[BONE.spine, wSpine], [shBone, 1 - wSpine]];
      return shBone;
    }
    if (y >= 1.19) return shBone;
    if (y > 1.07) {
      const t = smoothstep(1.19, 1.07, y);
      return [[shBone, 1 - t], [elBone, t]];
    }
    return elBone;
  };
}

function makeLegWeightFn(hipBone, knBone, sx) {
  return (_ringT, _ringIdx, pos) => {
    const x = pos[0], y = pos[1];
    if (y > 0.845) {
      const yFac = smoothstep(0.845, 0.935, y);
      const inward = clamp((0.16 - sx * x) / 0.14, 0, 1);
      const wHips = clamp(yFac * (0.28 + 0.48 * inward), 0, 0.78);
      if (wHips > 0.005) return [[BONE.hips, wHips], [hipBone, 1 - wHips]];
      return hipBone;
    }
    if (y >= 0.53) return hipBone;
    if (y > 0.41) {
      const t = smoothstep(0.53, 0.41, y);
      return [[hipBone, 1 - t], [knBone, t]];
    }
    return knBone;
  };
}

// ============================================================================
//  4. Shared Anatomical Base (Continuous Torso, Legs, Head)
// ============================================================================

function buildContinuousTorso(pool, isCT) {
  const cloth = pool.get(isCT ? 'Char_Cloth_CT' : 'Char_Cloth_T');
  const tw = isCT ? 1.0 : 1.03;
  const pw = isCT ? 1.0 : 1.04;

  const chestMod = (strength) => (a) => {
    const front = Math.max(0, -Math.sin(a));
    const back  = Math.max(0,  Math.sin(a));
    const pec = front * Math.pow(Math.abs(Math.cos(a)), 0.7) * 0.06 * strength;
    const spineGroove = back * Math.pow(back, 3) * -0.045 * strength;
    return [1.0, 1.0 + pec + spineGroove, 0];
  };

  addAnatomicalLoft(cloth, [
    { y: 0.800, rx: 0.098,      rz: 0.080,      p: 2.0 },
    { y: 0.858, rx: 0.152 * pw, rz: 0.102,      p: 2.1 },
    { y: 0.918, rx: 0.170 * pw, rz: 0.109,      p: 2.2 },
    { y: 0.962, rx: 0.166 * pw, rz: 0.107,      p: 2.2 },
    { y: 1.015, rx: 0.161 * tw, rz: 0.105,      p: 2.15 },
    { y: 1.075, rx: 0.156 * tw, rz: 0.103,      p: 2.1 },
    { y: 1.158, rx: 0.168 * tw, rz: 0.109, cz: -0.004, p: 2.15, mod: chestMod(0.4) },
    { y: 1.258, rx: 0.186 * tw, rz: 0.118, cz: -0.008, p: 2.2,  mod: chestMod(1.0) },
    { y: 1.348, rx: 0.196 * tw, rz: 0.119, cz: -0.006, p: 2.15, mod: chestMod(0.9) },
    { y: 1.408, rx: 0.186,      rz: 0.108, cz: -0.002, p: 2.0 },
    { y: 1.450, rx: 0.146,      rz: 0.092,      p: 2.0 },
    { y: 1.482, rx: 0.086,      rz: 0.072,      p: 2.0 },
    { y: 1.502, rx: 0.064,      rz: 0.060,      p: 2.0 },
  ], 14, torsoWeightFn, { capStart: true, capEnd: false, uvScale: 2.4, uScale: 1.4 });
}

function buildContinuousLegs(pool, isCT) {
  const cloth = pool.get(isCT ? 'Char_Cloth_CT' : 'Char_Cloth_T');
  const gear  = pool.get(isCT ? 'Char_Gear_CT' : 'Char_Gear_T');
  const plain = pool.get(isCT ? 'Char_Plain_CT' : 'Char_Plain_T');
  const lw = isCT ? 1.06 : 1.12;

  for (const [hipB, knB, sx] of [[BONE.hipL, BONE.knL, -1], [BONE.hipR, BONE.knR, 1]]) {
    const cx = sx * 0.095;
    const legWFn = makeLegWeightFn(hipB, knB, sx);

    addAnatomicalLoft(cloth, [
      { y: 0.935, rx: 0.084,      rz: 0.088,      cx: cx * 0.92, p: 2.0 },
      { y: 0.875, rx: 0.091 * lw, rz: 0.095 * lw, cx,            p: 2.05 },
      { y: 0.770, rx: 0.085 * lw, rz: 0.089 * lw, cx, cz: -0.003, p: 2.05 },
      { y: 0.640, rx: 0.074 * lw, rz: 0.078 * lw, cx, cz: -0.002, p: 2.05 },
      { y: 0.530, rx: 0.064 * lw, rz: 0.067 * lw, cx,            p: 2.1 },
      { y: 0.500, rx: 0.062 * lw, rz: 0.065 * lw, cx, cz: -0.003, p: 2.1 },
      { y: 0.470, rx: 0.060 * lw, rz: 0.064 * lw, cx, cz: -0.004, p: 2.1 },
      { y: 0.440, rx: 0.061 * lw, rz: 0.065 * lw, cx, cz: -0.002, p: 2.1 },
      { y: 0.410, rx: 0.062 * lw, rz: 0.067 * lw, cx, cz:  0.003, p: 2.05 },
      { y: 0.340, rx: 0.060 * lw, rz: 0.069 * lw, cx, cz:  0.008, p: 2.05 },
      { y: 0.230, rx: 0.052 * lw, rz: 0.056 * lw, cx, cz:  0.003, p: 2.05 },
      { y: 0.165, rx: 0.055 * lw, rz: 0.058 * lw, cx, cz:  0.002, p: 2.15 },
      { y: 0.135, rx: 0.044,      rz: 0.048,      cx, cz:  0.002, p: 2.0 },
    ], 12, legWFn, { capStart: true, capEnd: false, uvScale: 2.5, uScale: 1.25 });

    // Pleated bellows cargo pocket + flap on outer thigh (rigid hipBone)
    cloth.withBone(hipB, (b) => {
      addChamferBox(b, 0.032, 0.125, 0.104, 0.010, cx + sx * 0.082 * lw, 0.685, 0.004, 0, 0, -sx * 0.04, 0.004, 2);
    });
    (isCT ? plain : gear).withBone(hipB, (b) => {
      addMoldedBlock(b, 0.036, 0.026, 0.106, cx + sx * 0.084 * lw, 0.742, 0.004, 0, 0, -sx * 0.04);
    });

    addCombatBoot(pool, knB, cx, isCT);
  }
}

function buildSculptedBaseHead(pool, isCT) {
  const skin  = pool.get('Char_Skin');
  const plain = pool.get(isCT ? 'Char_Plain_CT' : 'Char_Plain_T');

  skin.withBone(BONE.head, (b) => {
    addAnatomicalLoft(b, [
      { y: 1.548, rx: 0.034, rz: 0.034, cz: -0.040, p: 1.9 },
      { y: 1.574, rx: 0.056, rz: 0.058, cz: -0.028, p: 2.0 },
      { y: 1.610, rx: 0.070, rz: 0.078, cz: -0.014, p: 2.05 },
      { y: 1.652, rx: 0.076, rz: 0.088, cz: -0.005, p: 2.05 },
      { y: 1.692, rx: 0.078, rz: 0.092, cz:  0.000, p: 2.0 },
      { y: 1.732, rx: 0.070, rz: 0.082, cz:  0.004, p: 2.0 },
      { y: 1.754, rx: 0.046, rz: 0.054, cz:  0.004, p: 2.0 },
    ], 12, null, { uvScale: 4.5 });

    // Sculpted nose bridge & brow ridge
    addMoldedBlock(b, 0.022, 0.036, 0.026, 0, 1.635, -0.092, -0.26, 0, 0);
    addMoldedBlock(b, 0.110, 0.016, 0.022, 0, 1.676, -0.086);
  });

  plain.withBone(BONE.head, (b) => {
    for (const sx of [-1, 1]) {
      b.addSphere(sx * 0.030, 1.658, -0.084, 0.011, 0.009, 0.008, 6, 4);
    }
  });
}

// ============================================================================
//  5. CT Operator Builder (`ct.glb`)
// ============================================================================

function buildCTCharacter() {
  const pool  = createSlotPool(true);
  const cloth = pool.get('Char_Cloth_CT');
  const gear  = pool.get('Char_Gear_CT');
  const plain = pool.get('Char_Plain_CT');
  const skin  = pool.get('Char_Skin');
  const lens  = pool.get('Char_Lens_CT');
  const band  = pool.get('Char_Accent_Band_CT');

  buildContinuousTorso(pool, true);
  buildContinuousLegs(pool, true);

  // Duty belt, Cobra buckle & hip pouches (hips, bone 0)
  plain.withBone(BONE.hips, (b) => {
    addAnatomicalLoft(b, [
      { y: 0.964, rx: 0.173, rz: 0.113, p: 2.4 },
      { y: 1.012, rx: 0.171, rz: 0.112, p: 2.4 },
    ], 14, null, { capStart: false, capEnd: false, uvScale: 4.5 });
    addChamferBox(b, 0.048, 0.082, 0.078, 0.010, -0.172, 0.942, 0.028, 0, 0, 0, 0.004, 2);
    addChamferBox(b, 0.046, 0.072, 0.074, 0.010,  0.172, 0.946, 0.032, 0, 0, 0, 0.004, 2);
  });
  gear.withBone(BONE.hips, (b) => {
    addSolidBox(b, 0.056, 0.042, 0.014, 0, 0.990, -0.114);
  });

  // Beveled MOLLE Ceramic Plate Carrier, Triple Mag Pouches, Radio & Whip Antenna (spine, bone 1)
  gear.withBone(BONE.spine, (b) => {
    const frontPlate2D = [
      [-0.145, 1.125], [0.145, 1.125],
      [0.152, 1.285],  [0.105, 1.402],
      [0.056, 1.408],  [-0.056, 1.408],
      [-0.105, 1.402], [-0.152, 1.285],
    ];
    b.addExtrude2D(frontPlate2D, 0.036, 0.008, [], { axis: 'z', center: [0, 0, -0.124], uvScale: 3.5 });

    const backPlate2D = [
      [-0.148, 1.125], [0.148, 1.125],
      [0.152, 1.315],  [0.112, 1.415],
      [-0.112, 1.415], [-0.152, 1.315],
    ];
    b.addExtrude2D(backPlate2D, 0.034, 0.008, [], { axis: 'z', center: [0, 0, 0.120], uvScale: 3.5 });

    for (const sx of [-1, 1]) {
      addMoldedBlock(b, 0.044, 0.028, 0.016, sx * 0.104, 1.400, -0.112, -0.25, 0, 0);
    }
    // 3 STANAG 5.56 mag tops peeking out of triple pouches
    for (let i = 0; i < 3; i++) {
      addMoldedBlock(b, 0.056, 0.042, 0.028, -0.082 + i * 0.082, 1.258, -0.158, 0.08, 0, 0);
    }
    // PRC-152 Comms Radio + rotary dials
    addChamferBox(b, 0.048, 0.136, 0.038, 0.007, 0.165, 1.245, 0.055, 0, 0.15, 0, 0.004, 2);
    b.addCylAxis([0.160, 1.312, 0.046], [0.160, 1.330, 0.046], 0.007, 0.006, 6);
    b.addCylAxis([0.172, 1.312, 0.062], [0.172, 1.326, 0.062], 0.006, 0.005, 6);
  });

  plain.withBone(BONE.spine, (b) => {
    // Wrap-around MOLLE cummerbund
    addAnatomicalLoft(b, [
      { y: 1.085, rx: 0.180, rz: 0.123, p: 2.5 },
      { y: 1.225, rx: 0.194, rz: 0.128, p: 2.5 },
    ], 14, null, { capStart: false, capEnd: false, uvScale: 4.0 });

    // Padded shoulder straps arching over trapezius
    for (const sx of [-1, 1]) {
      b.addTube([
        [sx * 0.104, 1.404, -0.108],
        [sx * 0.108, 1.450, -0.044],
        [sx * 0.108, 1.456,  0.020],
        [sx * 0.102, 1.408,  0.114],
      ], [0.036, 0.013], 6, { capStart: false, capEnd: false, uvScale: 5.0 });
    }

    // Horizontal MOLLE webbing slats
    for (let r = 0; r < 2; r++) {
      addMoldedBlock(b, 0.186, 0.015, 0.009, 0, 1.298 + r * 0.032, -0.144);
    }

    // Triple rifle magazine pouches + retention tops
    for (let i = 0; i < 3; i++) {
      const mx = -0.082 + i * 0.082;
      addChamferBox(b, 0.072, 0.112, 0.044, 0.008, mx, 1.186, -0.158, 0, 0, 0, 0.004, 2);
      addMoldedBlock(b, 0.075, 0.016, 0.047, mx, 1.240, -0.160);
    }

    // Chest admin pouch
    addChamferBox(b, 0.185, 0.068, 0.026, 0.007, 0, 1.348, -0.152, 0, 0, 0, 0.004, 2);

    // Flexible whip antenna curving up & back from radio
    b.addTube([
      [0.172, 1.312, 0.064],
      [0.178, 1.405, 0.076],
      [0.180, 1.490, 0.095],
      [0.178, 1.568, 0.118],
    ], (t) => lerp(0.0045, 0.0022, t), 5, { capStart: false, capEnd: true, uvScale: 8.0 });

    // Back hydration pack + compression straps
    addChamferBox(b, 0.220, 0.200, 0.064, 0.016, 0, 1.268, 0.162, 0, 0, 0, 0.008, 4);
    addMoldedBlock(b, 0.228, 0.018, 0.068, 0, 1.220, 0.163);
    addMoldedBlock(b, 0.228, 0.018, 0.068, 0, 1.315, 0.163);
  });

  // CT blue IFF chest patch
  band.withBone(BONE.spine, (b) => {
    addSolidBox(b, 0.064, 0.042, 0.008, -0.052, 1.352, -0.167);
  });

  // Neck & ballistic collar gaiter (smooth spine->neck)
  addAnatomicalLoft(plain, [
    { y: 1.430, rx: 0.088, rz: 0.084, p: 2.0 },
    { y: 1.470, rx: 0.072, rz: 0.073, p: 2.0 },
    { y: 1.515, rx: 0.063, rz: 0.066, p: 2.0 },
  ], 10, neckWeightFn, { capStart: false, capEnd: true, uvScale: 4.0 });

  addAnatomicalLoft(skin, [
    { y: 1.495, rx: 0.055, rz: 0.058, p: 2.0 },
    { y: 1.560, rx: 0.051, rz: 0.054, p: 2.0 },
  ], 8, neckWeightFn, { capStart: false, capEnd: false, uvScale: 4.5 });

  // Head, High-Cut FAST Helmet, ARC Rails, NVG Shroud, Peltor Headset & Ballistic Eyewear (head RIGID)
  buildSculptedBaseHead(pool, true);

  plain.withBone(BONE.head, (b) => {
    // Tactical balaclava lower face/nape hood
    addAnatomicalLoft(b, [
      { y: 1.546, rx: 0.054, rz: 0.056, cz: -0.022, p: 2.0 },
      { y: 1.584, rx: 0.070, rz: 0.076, cz: -0.016, p: 2.05 },
      { y: 1.624, rx: 0.076, rz: 0.086, cz: -0.008, p: 2.05 },
      { y: 1.644, rx: 0.075, rz: 0.088, cz: -0.003, p: 2.0 },
    ], 10, null, { capStart: true, capEnd: false, uvScale: 5.0 });
  });

  gear.withBone(BONE.head, (b) => {
    // High-cut Ops-Core FAST ballistic helmet shell (solid thick-walled dome inside CT ellipsoid)
    addThickBallisticShell(b, {
      cx: 0, baseY: 1.664, cz: 0.003,
      rx: 0.103, ry: 0.111, rz: 0.110,
      thickness: 0.008,
      segsU: 14, segsV: 5,
      rimYFn: (a) => {
        const side = Math.pow(Math.abs(Math.cos(a)), 2.2);
        const back = Math.max(0, Math.sin(a));
        return side * 0.028 - back * 0.022;
      },
      uvScale: 4.0,
    });

    // Wilcox NVG shroud plate
    addChamferBox(b, 0.044, 0.036, 0.018, 0.004, 0, 1.720, -0.102, -0.22, 0, 0, 0.003, 2);

    // Peltor ComTac comms earcups
    for (const sx of [-1, 1]) {
      b.addCylAxis([sx * 0.080, 1.652, 0.002], [sx * 0.105, 1.652, 0.002], 0.033, 0.028, 10);
      addMoldedBlock(b, 0.010, 0.044, 0.020, sx * 0.103, 1.652, -0.008);
    }
  });

  plain.withBone(BONE.head, (b) => {
    for (const sx of [-1, 1]) {
      // ARC side rails + Peltor swivel mounts
      addMoldedBlock(b, 0.013, 0.024, 0.112, sx * 0.104, 1.696, -0.006, 0, sx * 0.08, 0);
      b.addCylAxis([sx * 0.104, 1.692, 0.012], [sx * 0.102, 1.656, 0.004], 0.005, 0.004, 5);
    }
    // NVG inner recess, top velcro morale strip, rear battery counterweight
    addMoldedBlock(b, 0.026, 0.022, 0.008, 0, 1.719, -0.111, -0.22, 0, 0);
    addMoldedBlock(b, 0.056, 0.007, 0.092, 0, 1.772, 0.006);
    addChamferBox(b, 0.068, 0.034, 0.022, 0.006, 0, 1.662, 0.108, 0.18, 0, 0, 0.003, 2);

    // Peltor boom mic curving from left earcup (-X) to front of mouth
    b.addTube([
      [-0.098, 1.644, -0.012],
      [-0.088, 1.622, -0.052],
      [-0.056, 1.606, -0.084],
      [-0.024, 1.604, -0.096],
    ], (t) => lerp(0.0032, 0.0048, t), 5, { capStart: false, capEnd: true, uvScale: 8.0 });

    // Ballistic eyewear upper frame rim
    addCurvedWrapBand(b, {
      cx: 0, cy: 1.678, cz: -0.004,
      rx: 0.082, rz: 0.096,
      halfH: 0.0045, thickness: 0.009,
      angStart: -Math.PI * 0.85, angEnd: -Math.PI * 0.15,
      steps: 6, archTop: 0.003, noseNotch: 0.0,
    });
  });

  // Curved smoked dark-blue panoramic ballistic eyewear lens
  lens.withBone(BONE.head, (b) => {
    addCurvedWrapBand(b, {
      cx: 0, cy: 1.660, cz: -0.004,
      rx: 0.081, rz: 0.095,
      halfH: 0.0155, thickness: 0.0075,
      angStart: -Math.PI * 0.82, angEnd: -Math.PI * 0.18,
      steps: 6, archTop: 0.003, noseNotch: 0.007,
    });
  });

  // Continuous smooth-skinned CT sleeves, armbands, elbow pads & gloves
  for (const [shB, elB, sx] of [[BONE.shL, BONE.elL, -1], [BONE.shR, BONE.elR, 1]]) {
    const cx = sx * 0.20;
    const armWFn = makeArmWeightFn(shB, elB, sx);

    addAnatomicalLoft(cloth, [
      { y: 1.456, rx: 0.044, rz: 0.044, cx: cx - sx * 0.018, p: 2.0 },
      { y: 1.425, rx: 0.064, rz: 0.062, cx,                  p: 2.05 },
      { y: 1.355, rx: 0.060, rz: 0.058, cx,                  p: 2.05 },
      { y: 1.260, rx: 0.052, rz: 0.051, cx,                  p: 2.05 },
      { y: 1.190, rx: 0.048, rz: 0.048, cx,                  p: 2.05 },
      { y: 1.160, rx: 0.048, rz: 0.048, cx,                  p: 2.05 },
      { y: 1.130, rx: 0.047, rz: 0.047, cx, cz: 0.003,       p: 2.05 },
      { y: 1.100, rx: 0.048, rz: 0.047, cx,                  p: 2.05 },
      { y: 1.070, rx: 0.048, rz: 0.046, cx,                  p: 2.05 },
      { y: 0.990, rx: 0.042, rz: 0.039, cx,                  p: 2.05 },
      { y: 0.922, rx: 0.036, rz: 0.032, cx,                  p: 2.1 },
      { y: 0.896, rx: 0.031, rz: 0.028, cx,                  p: 2.0 },
    ], 10, armWFn, { capStart: true, capEnd: false, uvScale: 2.8, uScale: 1.2 });

    band.withBone(shB, (b) => {
      addAnatomicalLoft(b, [
        { y: 1.335, rx: 0.0625, rz: 0.0605, cx, p: 2.05 },
        { y: 1.295, rx: 0.0590, rz: 0.0575, cx, p: 2.05 },
      ], 10, null, { capStart: false, capEnd: false, uvScale: 4.0 });
    });

    gear.withBone(shB, (b) => {
      addMoldedBlock(b, 0.010, 0.056, 0.064, cx + sx * 0.059, 1.378, 0);
    });
    gear.withBone(elB, (b) => {
      addChamferBox(b, 0.058, 0.072, 0.022, 0.009, cx, 1.116, 0.044, 0, 0, 0, 0.004, 2);
    });

    add3PGlovedHand(pool, elB, sx, true);
  }

  // Tactical molded knee pads (knL/knR rigid) & drop-leg holster (hipR rigid)
  for (const [knB, sx] of [[BONE.knL, -1], [BONE.knR, 1]]) {
    const cx = sx * 0.095;
    gear.withBone(knB, (b) => {
      addChamferBox(b, 0.080, 0.096, 0.028, 0.011, cx, 0.464, -0.066, 0, 0, 0, 0.005, 4);
      addMoldedBlock(b, 0.054, 0.060, 0.010, cx, 0.464, -0.079);
    });
    plain.withBone(knB, (b) => {
      addMoldedBlock(b, 0.092, 0.110, 0.014, cx, 0.464, -0.054);
      for (const dy of [-0.032, 0.028]) {
        addAnatomicalLoft(b, [
          { y: 0.464 + dy - 0.009, rx: 0.069, rz: 0.071, cx, p: 2.1 },
          { y: 0.464 + dy + 0.009, rx: 0.069, rz: 0.071, cx, p: 2.1 },
        ], 10, null, { capStart: false, capEnd: false, uvScale: 5.0 });
      }
    });
  }

  // Drop-leg tactical holster on right thigh (hipR)
  gear.withBone(BONE.hipR, (b) => {
    addChamferBox(b, 0.044, 0.148, 0.074, 0.010, 0.194, 0.728, -0.002, 0.06, 0, 0, 0.004, 2);
    addMoldedBlock(b, 0.028, 0.054, 0.038, 0.198, 0.812, 0.022, -0.32, 0, 0);
  });
  plain.withBone(BONE.hipR, (b) => {
    for (const yStrap of [0.768, 0.688]) {
      addAnatomicalLoft(b, [
        { y: yStrap - 0.013, rx: 0.096, rz: 0.098, cx: 0.095, p: 2.05 },
        { y: yStrap + 0.013, rx: 0.096, rz: 0.098, cx: 0.095, p: 2.05 },
      ], 12, null, { capStart: false, capEnd: false, uvScale: 5.0 });
    }
    addMoldedBlock(b, 0.012, 0.135, 0.034, 0.186, 0.840, 0.002, 0, 0, 0.08);
  });

  const { nodes, skins } = buildCharacterNodes('CT_Root');
  return writeGLB({
    outPath: OUT_CHAR_CT,
    nodes,
    meshes: [{ name: 'CT_Operator', primitives: pool.toPrimitives() }],
    skins,
    sceneName: 'Sandstorm_CT_Operator',
    extras: {
      sandstormCharacter: 'CT',
      rigContract: 'sandstorm-humanoid-12bone-v1',
      units: 'meters',
    },
  });
}

// ============================================================================
//  6. T Operator Builder (`t.glb`)
// ============================================================================

function buildTCharacter() {
  const pool  = createSlotPool(true);
  const cloth = pool.get('Char_Cloth_T');
  const gear  = pool.get('Char_Gear_T');
  const plain = pool.get('Char_Plain_T');
  const skin  = pool.get('Char_Skin');
  const lens  = pool.get('Char_Lens_T');
  const band  = pool.get('Char_Accent_Band_T');
  const wrap  = pool.get('Char_Wrap_T');

  buildContinuousTorso(pool, false);
  buildContinuousLegs(pool, false);

  // Desert leather belt, brass buckle & hip pouches (hips, bone 0)
  plain.withBone(BONE.hips, (b) => {
    addAnatomicalLoft(b, [
      { y: 0.962, rx: 0.179, rz: 0.114, p: 2.35 },
      { y: 1.012, rx: 0.177, rz: 0.113, p: 2.35 },
    ], 14, null, { capStart: false, capEnd: false, uvScale: 4.5 });
    addChamferBox(b, 0.048, 0.078, 0.076, 0.010, -0.178, 0.942, 0.025, 0, 0, 0, 0.004, 2);
    addChamferBox(b, 0.050, 0.086, 0.072, 0.012,  0.178, 0.940, 0.032, 0, 0, 0, 0.004, 2);
  });
  gear.withBone(BONE.hips, (b) => {
    addSolidBox(b, 0.054, 0.044, 0.014, 0, 0.988, -0.116);
  });

  // 4-Pouch AK Chest Rig, Crossed Webbing Straps & Assault Backpack + Bedroll (spine, bone 1)
  plain.withBone(BONE.spine, (b) => {
    addChamferBox(b, 0.320, 0.158, 0.044, 0.014, 0, 1.182, -0.126, 0, 0, 0, 0.005, 2);

    // 4 Tall AK 7.62 canvas mag pouches
    for (let i = 0; i < 4; i++) {
      addChamferBox(b, 0.058, 0.136, 0.048, 0.009, -0.105 + i * 0.070, 1.182, -0.160, 0.06, 0, 0, 0.004, 2);
    }
    // 2 side utility/grenade pockets
    for (const sx of [-1, 1]) {
      addChamferBox(b, 0.044, 0.082, 0.044, 0.009, sx * 0.168, 1.175, -0.118, 0, sx * 0.35, 0, 0.004, 2);
    }

    // Assault backpack contoured main compartment (8-pt chamfer loft)
    const packRings = [
      MeshBuilder.rectRing(0.228, 0.248, 0.032, 1, 0, 1.270, 0.118),
      MeshBuilder.rectRing(0.246, 0.272, 0.034, 1, 0, 1.272, 0.166),
      MeshBuilder.rectRing(0.226, 0.248, 0.032, 1, 0, 1.270, 0.214),
      MeshBuilder.rectRing(0.184, 0.196, 0.026, 1, 0, 1.268, 0.232),
    ];
    b.addLoft(packRings, { capStart: false, capEnd: true, uvScale: 3.2 });
    // Lower zip pocket on backpack
    addChamferBox(b, 0.196, 0.098, 0.036, 0.012, 0, 1.202, 0.236, 0, 0, 0, 0.005, 2);
  });

  gear.withBone(BONE.spine, (b) => {
    // Flaps & toggle clasps on all 4 AK mag pouches
    for (let i = 0; i < 4; i++) {
      const mx = -0.105 + i * 0.070;
      addMoldedBlock(b, 0.062, 0.032, 0.052, mx, 1.246, -0.162, 0.06, 0, 0);
      addMoldedBlock(b, 0.014, 0.016, 0.010, mx, 1.224, -0.188);
    }

    // Over-shoulder webbing straps + crossed X back webbing + backpack cinch straps & bedroll ties
    for (const sx of [-1, 1]) {
      b.addTube([
        [sx * 0.102, 1.255, -0.132],
        [sx * 0.104, 1.380, -0.110],
        [sx * 0.102, 1.454, -0.020],
        [sx * 0.098, 1.425,  0.095],
      ], [0.026, 0.009], 6, { capStart: false, capEnd: false, uvScale: 5.5 });

      addMoldedBlock(b, 0.038, 0.340, 0.014, sx * 0.065, 1.285, 0.122, 0, 0, sx * 0.44);
      addMoldedBlock(b, 0.022, 0.258, 0.014, sx * 0.068, 1.272, 0.234);
      b.addCylAxis([sx * 0.068 - 0.009, 1.112, 0.172], [sx * 0.068 + 0.009, 1.112, 0.172], 0.041, 0.041, 10, { capStart: false, capEnd: false });
    }
  });

  // Rolled desert bedroll lashed beneath assault backpack
  wrap.withBone(BONE.spine, (b) => {
    b.addCylAxis([-0.122, 1.112, 0.172], [0.122, 1.112, 0.172], 0.038, 0.038, 10, { uvScale: 4.5 });
  });

  // Layered shemagh neck scarf (smooth spine->neck)
  addAnatomicalLoft(wrap, [
    { y: 1.430, rx: 0.096, rz: 0.090, p: 2.05 },
    { y: 1.466, rx: 0.086, rz: 0.083, cz: -0.004, p: 2.05 },
    { y: 1.500, rx: 0.076, rz: 0.076, cz: -0.003, p: 2.0 },
    { y: 1.536, rx: 0.068, rz: 0.070, p: 2.0 },
    { y: 1.558, rx: 0.062, rz: 0.065, p: 2.0 },
  ], 12, neckWeightFn, { capStart: false, capEnd: false, uvScale: 4.0 });

  // Head, Layered Desert Shemagh Face Wrap, Trailing Tail & Forehead Goggles (head RIGID)
  buildSculptedBaseHead(pool, false);

  wrap.withBone(BONE.head, (b) => {
    // Upper shemagh turban crown (strictly inside T headshot ellipsoid r=(0.088,0.112,0.104))
    addThickBallisticShell(b, {
      cx: 0, baseY: 1.662, cz: 0.002,
      rx: 0.087, ry: 0.102, rz: 0.101,
      thickness: 0.007,
      segsU: 14, segsV: 5,
      rimYFn: (a) => {
        const front = Math.max(0, -Math.sin(a));
        const back  = Math.max(0,  Math.sin(a));
        return front * 0.012 - back * 0.026;
      },
      uvScale: 4.5,
    });

    // Folded brow cloth wrap band
    addAnatomicalLoft(b, [
      { y: 1.674, rx: 0.086, rz: 0.098, cz: 0.001, p: 2.05 },
      { y: 1.692, rx: 0.088, rz: 0.101, cz: 0.001, p: 2.05 },
      { y: 1.710, rx: 0.085, rz: 0.098, cz: 0.002, p: 2.0 },
    ], 12, null, { capStart: false, capEnd: false, uvScale: 5.0 });

    // Lower face veil/mask covering nose tip, cheeks & chin (exposing eye slit)
    addAnatomicalLoft(b, [
      { y: 1.546, rx: 0.044, rz: 0.046, cz: -0.040, p: 2.0 },
      { y: 1.580, rx: 0.068, rz: 0.072, cz: -0.028, p: 2.05 },
      { y: 1.618, rx: 0.082, rz: 0.090, cz: -0.012, p: 2.05 },
      { y: 1.644, rx: 0.084, rz: 0.094, cz: -0.004, p: 2.05 },
    ], 12, null, { capStart: true, capEnd: false, uvScale: 4.8 });

    // Trailing shemagh cloth tail draping down back of head (+Z)
    const tailRings = [
      MeshBuilder.rectRing(0.066, 0.016, 0.006, 1, 0.010, 1.642, 0.094, 0.35),
      MeshBuilder.rectRing(0.062, 0.015, 0.006, 1, 0.016, 1.602, 0.106, 0.25),
      MeshBuilder.rectRing(0.054, 0.014, 0.005, 1, 0.020, 1.564, 0.114, 0.15),
      MeshBuilder.rectRing(0.036, 0.010, 0.004, 1, 0.022, 1.530, 0.118, 0.08),
    ];
    b.addLoft(tailRings, { capStart: true, capEnd: true, uvScale: 5.0 });
  });

  // Forehead tactical desert goggles + elastic strap (head bone 3)
  plain.withBone(BONE.head, (b) => {
    addAnatomicalLoft(b, [
      { y: 1.694, rx: 0.089, rz: 0.102, cz: 0.002, p: 2.05 },
      { y: 1.716, rx: 0.089, rz: 0.102, cz: 0.002, p: 2.05 },
    ], 14, null, { capStart: false, capEnd: false, uvScale: 5.0 });
  });
  gear.withBone(BONE.head, (b) => {
    addCurvedWrapBand(b, {
      cx: 0, cy: 1.714, cz: -0.004,
      rx: 0.082, rz: 0.098,
      halfH: 0.018, thickness: 0.018,
      angStart: -Math.PI * 0.78, angEnd: -Math.PI * 0.22,
      steps: 6, tiltX: -0.24, archTop: 0.003, noseNotch: 0.008,
    });
  });
  lens.withBone(BONE.head, (b) => {
    for (const sx of [-1, 1]) {
      addChamferBox(b, 0.042, 0.025, 0.010, 0.006, sx * 0.028, 1.715, -0.106, -0.24, -sx * 0.22, 0, 0.003, 2);
    }
  });

  // Rolled-up sleeves + muscular bare forearms + T armbands + fingerless gloves
  for (const [shB, elB, sx] of [[BONE.shL, BONE.elL, -1], [BONE.shR, BONE.elR, 1]]) {
    const cx = sx * 0.20;
    const armWFn = makeArmWeightFn(shB, elB, sx);

    addAnatomicalLoft(cloth, [
      { y: 1.456, rx: 0.044, rz: 0.044, cx: cx - sx * 0.018, p: 2.0 },
      { y: 1.425, rx: 0.065, rz: 0.063, cx,                  p: 2.05 },
      { y: 1.350, rx: 0.061, rz: 0.059, cx,                  p: 2.05 },
      { y: 1.255, rx: 0.053, rz: 0.052, cx,                  p: 2.05 },
      { y: 1.190, rx: 0.050, rz: 0.050, cx,                  p: 2.05 },
      { y: 1.160, rx: 0.054, rz: 0.054, cx,                  p: 2.1 },
      { y: 1.125, rx: 0.055, rz: 0.054, cx,                  p: 2.1 },
      { y: 1.102, rx: 0.046, rz: 0.045, cx,                  p: 2.05 },
    ], 10, armWFn, { capStart: true, capEnd: true, uvScale: 2.8, uScale: 1.2 });

    addAnatomicalLoft(skin, [
      { y: 1.145, rx: 0.043, rz: 0.043, cx,             p: 2.0 },
      { y: 1.115, rx: 0.045, rz: 0.044, cx,             p: 2.05 },
      { y: 1.070, rx: 0.048, rz: 0.045, cx, cz: -0.002, p: 2.05 },
      { y: 1.005, rx: 0.042, rz: 0.038, cx,             p: 2.05 },
      { y: 0.945, rx: 0.035, rz: 0.030, cx,             p: 2.1 },
      { y: 0.896, rx: 0.031, rz: 0.027, cx,             p: 2.0 },
    ], 10, armWFn, { capStart: false, capEnd: false, uvScale: 3.5, uScale: 1.2 });

    band.withBone(shB, (b) => {
      addAnatomicalLoft(b, [
        { y: 1.335, rx: 0.0635, rz: 0.0615, cx, p: 2.05 },
        { y: 1.295, rx: 0.0600, rz: 0.0585, cx, p: 2.05 },
      ], 10, null, { capStart: false, capEnd: false, uvScale: 4.0 });
    });

    add3PGlovedHand(pool, elB, sx, false);
  }

  const { nodes, skins } = buildCharacterNodes('T_Root');
  return writeGLB({
    outPath: OUT_CHAR_T,
    nodes,
    meshes: [{ name: 'T_Operator', primitives: pool.toPrimitives() }],
    skins,
    sceneName: 'Sandstorm_T_Operator',
    extras: {
      sandstormCharacter: 'T',
      rigContract: 'sandstorm-humanoid-12bone-v1',
      units: 'meters',
    },
  });
}

// ============================================================================
//  7. 1P ViewModel Sculpted Tactical Arms & Gloves (`arms_ct.glb`, `arms_t.glb`)
// ============================================================================

/**
 * Sculpted 1P Sleeve node: strictly 0.332m along Y (minY = -0.166, maxY = +0.166)
 * centered at Y = 0 to match ViewModel.placeArm() scaling verbatim.
 */
function build1PSleeve(isCT) {
  const pool  = createSlotPool(false);
  const cloth = pool.get(isCT ? 'Char_Cloth_CT' : 'Char_Cloth_T');
  const glove = pool.get('Char_Glove');
  const skin  = pool.get('Char_Skin');

  if (isCT) {
    const crease = (amp, phase) => (a) => {
      const w = 1 + amp * Math.sin(a * 3 + phase) + amp * 0.45 * Math.cos(a * 5 - phase);
      return [w, w, 0];
    };
    addAnatomicalLoft(cloth, [
      { y: -0.166, rx: 0.018, rz: 0.018, p: 2.0 },
      { y: -0.158, rx: 0.036, rz: 0.035, p: 2.05 },
      { y: -0.135, rx: 0.045, rz: 0.044, p: 2.05, mod: crease(0.035, 0.3) },
      { y: -0.090, rx: 0.047, rz: 0.045, p: 2.05, mod: crease(0.042, 1.4) },
      { y: -0.035, rx: 0.044, rz: 0.042, p: 2.05, mod: crease(0.036, 2.6) },
      { y:  0.025, rx: 0.040, rz: 0.038, p: 2.05, mod: crease(0.030, 3.8) },
      { y:  0.080, rx: 0.036, rz: 0.034, p: 2.05, mod: crease(0.025, 4.9) },
      { y:  0.110, rx: 0.034, rz: 0.032, p: 2.1 },
      { y:  0.120, rx: 0.038, rz: 0.036, p: 2.15 },
      { y:  0.146, rx: 0.037, rz: 0.035, p: 2.15 },
      { y:  0.152, rx: 0.032, rz: 0.030, p: 2.1 },
    ], 14, null, { capStart: true, capEnd: false, uvScale: 4.0, uScale: 1.3 });

    // Velcro tactical cuff strap & storm-cuff liner reaching strictly y = +0.166
    addAnatomicalLoft(glove, [
      { y: 0.118, rx: 0.0392, rz: 0.0372, p: 2.15 },
      { y: 0.138, rx: 0.0392, rz: 0.0372, p: 2.15 },
    ], 14, null, { capStart: false, capEnd: false, uvScale: 5.5 });
    // Symmetric top-wrist velcro tab (looks clean on both left & right arms)
    addSolidBox(glove, 0.022, 0.017, 0.012, 0, 0.128, 0.037);
    addAnatomicalLoft(glove, [
      { y: 0.145, rx: 0.032, rz: 0.030, p: 2.05 },
      { y: 0.159, rx: 0.026, rz: 0.024, p: 2.0 },
      { y: 0.166, rx: 0.014, rz: 0.013, p: 2.0 },
    ], 12, null, { capStart: false, capEnd: true, uvScale: 5.0 });
  } else {
    const fold = (amp, phase) => (a) => {
      const w = 1 + amp * Math.sin(a * 4 + phase);
      return [w, w, 0];
    };
    addAnatomicalLoft(cloth, [
      { y: -0.166, rx: 0.018, rz: 0.018, p: 2.0 },
      { y: -0.156, rx: 0.038, rz: 0.037, p: 2.05 },
      { y: -0.125, rx: 0.046, rz: 0.045, p: 2.05, mod: fold(0.035, 0.4) },
      { y: -0.072, rx: 0.047, rz: 0.046, p: 2.05, mod: fold(0.040, 1.5) },
      { y: -0.042, rx: 0.050, rz: 0.049, p: 2.1,  mod: fold(0.032, 2.4) },
      { y: -0.016, rx: 0.049, rz: 0.048, p: 2.1,  mod: fold(0.028, 3.1) },
      { y: -0.008, rx: 0.041, rz: 0.040, p: 2.05 },
    ], 14, null, { capStart: true, capEnd: true, uvScale: 4.0, uScale: 1.3 });

    // Sculpted muscular forearm emerging from rolled cuff up to strictly y = +0.166
    addAnatomicalLoft(skin, [
      { y: -0.028, rx: 0.040, rz: 0.039, p: 2.0 },
      { y:  0.008, rx: 0.042, rz: 0.040, p: 2.05 },
      { y:  0.055, rx: 0.038, rz: 0.036, p: 2.05 },
      { y:  0.105, rx: 0.033, rz: 0.030, p: 2.1 },
      { y:  0.145, rx: 0.031, rz: 0.027, p: 2.1 },
      { y:  0.160, rx: 0.025, rz: 0.022, p: 2.0 },
      { y:  0.166, rx: 0.014, rz: 0.013, p: 2.0 },
    ], 14, null, { capStart: false, capEnd: true, uvScale: 4.5, uScale: 1.2 });

    // Tactical paracord / leather wrist wrap band
    addAnatomicalLoft(glove, [
      { y: 0.110, rx: 0.0352, rz: 0.0322, p: 2.1 },
      { y: 0.123, rx: 0.0358, rz: 0.0328, p: 2.15 },
      { y: 0.136, rx: 0.0348, rz: 0.0318, p: 2.1 },
    ], 14, null, { capStart: false, capEnd: false, uvScale: 6.0 });
  }

  return pool.toPrimitives();
}

/**
 * Sculpted anatomical gripping Fist (side = +1 for FistR, side = -1 for FistL).
 * Positive scale / verified outward normals, origin at weapon Grip.
 */
function build1PFist(side, isCT) {
  const pool  = createSlotPool(false);
  const glove = pool.get('Char_Glove');
  const skin  = pool.get('Char_Skin');

  // Metacarpal back of hand, thenar palm heel & molded carbon knuckle guard
  addChamferBox(glove, 0.026, 0.084, 0.072, 0.010, 0.025 * side, -0.004,  0.012, 0, -0.12 * side, 0, 0.004, 4);
  addChamferBox(glove, 0.030, 0.072, 0.034, 0.011, 0.005 * side, -0.012,  0.030, 0,  0,           0, 0.004, 2);
  addChamferBox(glove, 0.014, 0.078, 0.024, 0.005, 0.036 * side, -0.002, -0.008, 0, -0.10 * side, 0, 0.003, 2);

  const fingerYs = [0.028, 0.008, -0.012, -0.031];
  const fingerSc = [1.0, 1.04, 0.98, 0.84];
  for (let i = 0; i < 4; i++) {
    const y = fingerYs[i];
    const k = fingerSc[i];
    const rBase = i === 3 ? 0.0082 : 0.0094;
    glove.addSphere(0.038 * side, y, -0.009 * k, 0.0072, rBase * 0.95, 0.0085, 6, 4);

    const p0 = [ 0.031 * side, y, -0.009 * k];
    const p1 = [ 0.016 * side, y, -0.025 * k];
    const p2 = [ 0.002 * side, y, -0.032 * k];
    const p3 = [-0.013 * side * k, y, -0.024 * k];
    const p4 = [-0.022 * side * k, y, -0.014 * k];
    const p5 = [-0.022 * side * k, y,  0.005];

    if (isCT) {
      glove.addTube(
        [p0, p1, p2, p3, p4, p5],
        (t) => {
          const bulge = 1 + 0.08 * Math.exp(-Math.pow((t - 0.4) / 0.12, 2));
          return [lerp(rBase, rBase * 0.78, t) * bulge, lerp(rBase * 0.95, rBase * 0.76, t) * bulge];
        },
        8,
        { capStart: false, capEnd: true, uvScale: 8.0 },
      );
    } else {
      glove.addTube(
        [p0, p1, p2, p3],
        (t) => [lerp(rBase * 1.04, rBase * 0.94, t), lerp(rBase * 0.98, rBase * 0.90, t)],
        8,
        { capStart: false, capEnd: true, uvScale: 8.0 },
      );
      skin.addTube(
        [p3, p4, p5],
        (t) => [lerp(rBase * 0.86, rBase * 0.74, t), lerp(rBase * 0.84, rBase * 0.72, t)],
        8,
        { capStart: false, capEnd: true, uvScale: 8.0 },
      );
    }
  }

  // Sculpted thumb wrapping over top-inner grip
  const thumbPts = [
    [ 0.010 * side, 0.024,  0.032],
    [-0.004 * side, 0.038,  0.024],
    [-0.019 * side, 0.043,  0.010],
    [-0.028 * side, 0.045, -0.012],
  ];
  if (isCT) {
    glove.addTube(thumbPts, (t) => [lerp(0.0115, 0.0086, t), lerp(0.0105, 0.0082, t)], 8, { capStart: false, capEnd: true, uvScale: 8.0 });
  } else {
    glove.addTube(thumbPts.slice(0, 3), (t) => [lerp(0.0118, 0.0102, t), lerp(0.0108, 0.0094, t)], 8, { capStart: false, capEnd: true, uvScale: 8.0 });
    skin.addTube(thumbPts.slice(2), (t) => [lerp(0.0095, 0.0082, t), lerp(0.0090, 0.0078, t)], 8, { capStart: false, capEnd: true, uvScale: 8.0 });
  }

  // Tactical wrist cuff + velcro strap
  addChamferBox(glove, 0.056, 0.038, 0.062, 0.014, 0.019 * side, -0.036, 0.048, 0.38, 0, 0, 0.004, 2);
  addSolidBox(glove, 0.060, 0.016, 0.024, 0.021 * side, -0.032, 0.046, 0.38, 0, 0);

  return pool.toPrimitives();
}

/**
 * Sculpted anatomical cradling Support Hand (side = +1 for SupportR, side = -1 for SupportL).
 * Positive scale / verified outward normals, origin at weapon Guard.
 */
function build1PSupportHand(side, isCT) {
  const pool  = createSlotPool(false);
  const glove = pool.get('Char_Glove');
  const skin  = pool.get('Char_Skin');

  // Sculpted concave palm cradle + padded leather palm patch + wrist cuff & strap + outer knuckle bar
  addChamferBox(glove, 0.072, 0.026, 0.100, 0.011, 0, -0.024, 0.004, 0, 0, 0, 0.004, 4);
  addSolidBox(glove, 0.058, 0.010, 0.076, 0, -0.013, 0.002);
  addChamferBox(glove, 0.058, 0.034, 0.050, 0.013, -0.006 * side, -0.026, 0.056, 0.22, 0, 0, 0.004, 2);
  addSolidBox(glove, 0.062, 0.014, 0.022, -0.006 * side, -0.020, 0.054, 0.22, 0, 0);
  addSolidBox(glove, 0.014, 0.018, 0.082, 0.036 * side, -0.020, -0.002, 0, 0, 0.12 * side);

  // 4 individual cradling fingers wrapping up around outer handguard wall
  const zs = [-0.034, -0.013, 0.008, 0.029];
  const heights = [0.027, 0.030, 0.028, 0.022];
  for (let i = 0; i < 4; i++) {
    const z = zs[i];
    const topY = heights[i];
    const rBase = i === 3 ? 0.0082 : 0.0092;
    glove.addSphere(0.036 * side, -0.020, z, 0.0072, 0.0078, rBase * 0.92, 6, 4);

    const p0 = [0.030 * side, -0.022, z];
    const p1 = [0.038 * side, -0.008, z];
    const p2 = [0.037 * side,  topY * 0.45, z];
    const p3 = [0.031 * side,  topY * 0.85, z];
    const p4 = [0.022 * side,  topY, z];

    if (isCT) {
      glove.addTube(
        [p0, p1, p2, p3, p4],
        (t) => [lerp(rBase, rBase * 0.78, t), lerp(rBase * 0.95, rBase * 0.75, t)],
        8,
        { capStart: false, capEnd: true, uvScale: 8.0 },
      );
    } else {
      glove.addTube(
        [p0, p1, p2],
        (t) => [lerp(rBase * 1.04, rBase * 0.92, t), lerp(rBase * 0.98, rBase * 0.88, t)],
        8,
        { capStart: false, capEnd: true, uvScale: 8.0 },
      );
      skin.addTube(
        [p2, p3, p4],
        (t) => [lerp(rBase * 0.86, rBase * 0.74, t), lerp(rBase * 0.82, rBase * 0.72, t)],
        8,
        { capStart: false, capEnd: true, uvScale: 8.0 },
      );
    }
  }

  // Sculpted thumb gripping along inner upper edge of handguard
  const thumbPts = [
    [-0.024 * side, -0.016,  0.042],
    [-0.036 * side, -0.004,  0.022],
    [-0.038 * side,  0.009,  0.000],
    [-0.034 * side,  0.018, -0.022],
    [-0.026 * side,  0.022, -0.036],
  ];
  if (isCT) {
    glove.addTube(thumbPts, (t) => [lerp(0.0115, 0.0084, t), lerp(0.0105, 0.0080, t)], 8, { capStart: false, capEnd: true, uvScale: 8.0 });
  } else {
    glove.addTube(thumbPts.slice(0, 3), (t) => [lerp(0.0118, 0.0100, t), lerp(0.0108, 0.0094, t)], 8, { capStart: false, capEnd: true, uvScale: 8.0 });
    skin.addTube(thumbPts.slice(2), (t) => [lerp(0.0094, 0.0080, t), lerp(0.0090, 0.0076, t)], 8, { capStart: false, capEnd: true, uvScale: 8.0 });
  }

  return pool.toPrimitives();
}

function build1PArms(team) {
  const isCT = team === 'CT';
  const outPath = isCT ? OUT_ARMS_CT : OUT_ARMS_T;

  const meshes = [
    { name: 'Sleeve_Mesh',   primitives: build1PSleeve(isCT) },
    { name: 'FistR_Mesh',    primitives: build1PFist(1, isCT) },
    { name: 'FistL_Mesh',    primitives: build1PFist(-1, isCT) },
    { name: 'SupportR_Mesh', primitives: build1PSupportHand(1, isCT) },
    { name: 'SupportL_Mesh', primitives: build1PSupportHand(-1, isCT) },
  ];

  const nodes = [
    { name: `Arms_${team}_Root`, children: [1, 2, 3, 4, 5] },
    { name: 'Sleeve',   mesh: 0 },
    { name: 'FistR',    mesh: 1 },
    { name: 'FistL',    mesh: 2 },
    { name: 'SupportR', mesh: 3 },
    { name: 'SupportL', mesh: 4 },
  ];

  return writeGLB({
    outPath,
    nodes,
    meshes,
    sceneName: `Sandstorm_1P_Arms_${team}`,
    extras: {
      sandstormArms: team,
      sleeveLength: 0.332,
      rigContract: 'sandstorm-arms-v1',
      units: 'meters',
    },
  });
}

// ============================================================================
//  8. Deep Binary Verification Suite (0 Inverted Faces, 12 Bones, Weights, Sleeve)
// ============================================================================

function inspectGLBDeep(filePath, opts = {}) {
  const buf = fs.readFileSync(filePath);
  const base = validateGLB(buf, opts);
  const errors = [...base.errors];

  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binStart);
  const bin = buf.subarray(binStart + 8, binStart + 8 + binLen);

  function readAccessor(accIdx) {
    const acc = gltf.accessors[accIdx];
    const bv = gltf.bufferViews[acc.bufferView];
    const off = bin.byteOffset + bv.byteOffset + (acc.byteOffset || 0);
    const compCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[acc.type];
    const len = acc.count * compCount;
    if (acc.componentType === 5126) return new Float32Array(bin.buffer, off, len);
    if (acc.componentType === 5123) return new Uint16Array(bin.buffer, off, len);
    if (acc.componentType === 5125) return new Uint32Array(bin.buffer, off, len);
    throw new Error(`Unsupported componentType ${acc.componentType}`);
  }

  let invertedFaces = 0;
  let nonUnitNormals = 0;
  let totalFaces = 0;
  let dualWeightVerts = 0;
  let headBlendedVerts = 0;
  const meshBounds = {};

  for (const mesh of gltf.meshes || []) {
    let mMinX = Infinity, mMinY = Infinity, mMinZ = Infinity;
    let mMaxX = -Infinity, mMaxY = -Infinity, mMaxZ = -Infinity;
    for (const prim of mesh.primitives || []) {
      const pos = readAccessor(prim.attributes.POSITION);
      const nrm = readAccessor(prim.attributes.NORMAL);
      const uv  = readAccessor(prim.attributes.TEXCOORD_0);
      const idx = readAccessor(prim.indices);
      const accPos = gltf.accessors[prim.attributes.POSITION];
      if (accPos.min[0] < mMinX) mMinX = accPos.min[0];
      if (accPos.min[1] < mMinY) mMinY = accPos.min[1];
      if (accPos.min[2] < mMinZ) mMinZ = accPos.min[2];
      if (accPos.max[0] > mMaxX) mMaxX = accPos.max[0];
      if (accPos.max[1] > mMaxY) mMaxY = accPos.max[1];
      if (accPos.max[2] > mMaxZ) mMaxZ = accPos.max[2];

      for (let i = 0; i < nrm.length; i += 3) {
        const L = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]);
        if (!Number.isFinite(L) || Math.abs(L - 1.0) > 1e-3) nonUnitNormals++;
      }
      for (let i = 0; i < uv.length; i++) {
        if (!Number.isFinite(uv[i])) { errors.push(`Non-finite UV in ${mesh.name}`); break; }
      }

      for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
        const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
        const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2];
        const fx = e1y * e2z - e1z * e2y;
        const fy = e1z * e2x - e1x * e2z;
        const fz = e1x * e2y - e1y * e2x;
        const area2 = Math.hypot(fx, fy, fz);
        if (area2 < 1e-11) continue;
        totalFaces++;
        const nx = nrm[a] + nrm[b] + nrm[c];
        const ny = nrm[a + 1] + nrm[b + 1] + nrm[c + 1];
        const nz = nrm[a + 2] + nrm[b + 2] + nrm[c + 2];
        if (fx * nx + fy * ny + fz * nz < -1e-7 * area2) {
          invertedFaces++;
        }
      }

      if (prim.attributes.JOINTS_0 != null && prim.attributes.WEIGHTS_0 != null) {
        const joints = readAccessor(prim.attributes.JOINTS_0);
        const weights = readAccessor(prim.attributes.WEIGHTS_0);
        const vc = pos.length / 3;
        for (let v = 0; v < vc; v++) {
          const o = v * 4;
          let active = 0;
          let touchesHead = false;
          for (let k = 0; k < 4; k++) {
            if (joints[o + k] >= 12) {
              errors.push(`Out-of-range joint index ${joints[o + k]} in ${mesh.name}`);
            }
            if (weights[o + k] > 1e-4) {
              active++;
              if (joints[o + k] === BONE.head) touchesHead = true;
            }
          }
          if (active >= 2) {
            dualWeightVerts++;
            if (touchesHead) headBlendedVerts++;
          }
        }
      }
    }
    meshBounds[mesh.name] = {
      minX: mMinX, maxX: mMaxX,
      minY: mMinY, maxY: mMaxY, heightY: mMaxY - mMinY,
      minZ: mMinZ, maxZ: mMaxZ,
    };
  }

  if (invertedFaces > 0) errors.push(`${invertedFaces} inverted faces detected out of ${totalFaces}`);
  if (nonUnitNormals > 0) errors.push(`${nonUnitNormals} non-unit vertex normals detected`);

  if (opts.expect12Bones) {
    if (!gltf.skins || gltf.skins.length !== 1) {
      errors.push(`Expected 1 skin, found ${(gltf.skins || []).length}`);
    } else {
      const skin = gltf.skins[0];
      if (skin.joints.length !== 12) {
        errors.push(`Expected 12 joints, found ${skin.joints.length}`);
      } else {
        const ibm = readAccessor(skin.inverseBindMatrices);
        for (let i = 0; i < 12; i++) {
          const nd = gltf.nodes[skin.joints[i]];
          const sp = BONE_SPEC[i];
          if (nd.name !== sp.name) errors.push(`Joint ${i} name "${nd.name}" != "${sp.name}"`);
          const t = nd.translation || [0, 0, 0];
          for (let k = 0; k < 3; k++) {
            if (Math.abs(t[k] - sp.t[k]) > 1e-6) {
              errors.push(`Bone ${sp.name} local t[${k}]=${t[k]} != ${sp.t[k]}`);
            }
            const ibmT = ibm[i * 16 + 12 + k];
            if (Math.abs(ibmT - (-sp.world[k])) > 1e-5) {
              errors.push(`Bone ${sp.name} IBM t[${k}]=${ibmT} != ${-sp.world[k]}`);
            }
          }
        }
      }
    }
    if (dualWeightVerts === 0) errors.push('No smooth multi-bone blended vertices found');
    if (headBlendedVerts > 0) errors.push(`Head bone must be strictly rigid, found ${headBlendedVerts} blended head vertices`);
  }

  if (opts.expectArms) {
    for (const nd of gltf.nodes || []) {
      if (nd.scale && (nd.scale[0] <= 0 || nd.scale[1] <= 0 || nd.scale[2] <= 0)) {
        errors.push(`Node "${nd.name}" has non-positive scale [${nd.scale.join(',')}]`);
      }
    }
    const sb = meshBounds.Sleeve_Mesh;
    if (!sb) {
      errors.push('Missing Sleeve_Mesh');
    } else {
      if (Math.abs(sb.heightY - 0.332) > 5e-4) {
        errors.push(`Sleeve length ${sb.heightY.toFixed(6)}m != 0.332m`);
      }
      if (Math.abs((sb.minY + sb.maxY) * 0.5) > 5e-4) {
        errors.push(`Sleeve not centered at Y=0: [${sb.minY.toFixed(4)}, ${sb.maxY.toFixed(4)}]`);
      }
    }
    if (meshBounds.FistR_Mesh && meshBounds.FistL_Mesh) {
      const r = meshBounds.FistR_Mesh, l = meshBounds.FistL_Mesh;
      if (Math.abs(r.minX + l.maxX) > 1e-4 || Math.abs(r.maxX + l.minX) > 1e-4) {
        errors.push(`FistR/FistL X-mirror mismatch`);
      }
    }
    if (meshBounds.SupportR_Mesh && meshBounds.SupportL_Mesh) {
      const r = meshBounds.SupportR_Mesh, l = meshBounds.SupportL_Mesh;
      if (Math.abs(r.minX + l.maxX) > 1e-4 || Math.abs(r.maxX + l.minX) > 1e-4) {
        errors.push(`SupportR/SupportL X-mirror mismatch`);
      }
    }
  }

  return {
    ...base,
    ok: errors.length === 0,
    errors,
    invertedFaces,
    nonUnitNormals,
    totalFaces,
    dualWeightVerts,
    headBlendedVerts,
    meshBounds,
  };
}

// ============================================================================
//  9. Main Execution
// ============================================================================
function main() {
  const jobs = [
    {
      label: 'ct.glb',
      build: () => buildCTCharacter(),
      validateOpts: {
        expect12Bones: true,
        requiredNodes: ['Character', ...BONE_SPEC.map((b) => b.name)],
        minTriangles: 4500,
        maxTriangles: 8000,
      },
    },
    {
      label: 't.glb',
      build: () => buildTCharacter(),
      validateOpts: {
        expect12Bones: true,
        requiredNodes: ['Character', ...BONE_SPEC.map((b) => b.name)],
        minTriangles: 4500,
        maxTriangles: 8000,
      },
    },
    {
      label: 'arms_ct.glb',
      build: () => build1PArms('CT'),
      validateOpts: {
        expectArms: true,
        requiredNodes: ['Sleeve', 'FistR', 'FistL', 'SupportR', 'SupportL'],
        minTriangles: 1500,
        maxTriangles: 8000,
      },
    },
    {
      label: 'arms_t.glb',
      build: () => build1PArms('T'),
      validateOpts: {
        expectArms: true,
        requiredNodes: ['Sleeve', 'FistR', 'FistL', 'SupportR', 'SupportL'],
        minTriangles: 1500,
        maxTriangles: 8000,
      },
    },
  ];

  let allOk = true;
  let totalBytes = 0;

  for (const job of jobs) {
    const info = job.build();
    const report = inspectGLBDeep(info.outPath, job.validateOpts);
    totalBytes += report.byteLength;
    const kb = (report.byteLength / 1024).toFixed(1);
    const status = report.ok ? 'PASS' : 'FAIL';
    console.log(`[${status}] ${job.label}`);
    console.log(`  Size      : ${kb} KB (${report.byteLength} bytes)`);
    console.log(`  Geometry  : ${report.vertices} verts, ${report.triangles} tris, invertedFaces=${report.invertedFaces}`);
    console.log(`  Materials : [${report.materials.join(', ')}]`);
    console.log(`  Bounds    : min=[${report.bounds.min.map((v) => v.toFixed(3)).join(', ')}] max=[${report.bounds.max.map((v) => v.toFixed(3)).join(', ')}]`);
    if (job.validateOpts.expect12Bones) {
      console.log(`  Skinning  : skins=${report.skins}, dualBoneVerts=${report.dualWeightVerts}, headBlended=${report.headBlendedVerts}, maxWeightErr=${report.maxWeightErr.toExponential(2)}`);
    }
    if (job.validateOpts.expectArms && report.meshBounds.Sleeve_Mesh) {
      const sb = report.meshBounds.Sleeve_Mesh;
      console.log(`  Sleeve Y  : [${sb.minY.toFixed(4)}, ${sb.maxY.toFixed(4)}] len=${sb.heightY.toFixed(4)}m`);
    }
    if (!report.ok) {
      allOk = false;
      for (const err of report.errors) console.error(`  ERROR: ${err}`);
    }
  }

  console.log(`\nTotal 4-asset size: ${(totalBytes / 1024).toFixed(1)} KB`);
  if (!allOk) {
    process.exitCode = 1;
  }
}

main();
