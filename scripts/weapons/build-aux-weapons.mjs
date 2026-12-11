#!/usr/bin/env node
/**
 * scripts/weapons/build-aux-weapons.mjs
 *
 * Generates all 14 secondary, melee, special, grenade, and objective .glb weapon
 * models for Sandstorm v4.0 in CS2 hardcore realistic tactical style:
 *   - 4 Pistols  : deagle, usp, p250, glock
 *   - 3 Knives   : butterfly, karambit, knife
 *   - 1 Special  : zeus
 *   - 5 Grenades : he, flash, smoke, molotov, decoy
 *   - 1 Objective: c4
 *
 * Coordinate convention:
 *   - Right-handed, 1 unit = 1 meter, origin near grip top, muzzle toward -Z, +Y up.
 *   - Lean geometry-only .glb using canonical 5-zone material slots (`Primary_*`,
 *     `Accent_*`, `Blade_*`, `Grip_*`, `Keep_*`) bound at runtime by `FlowTextureLib`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MeshBuilder,
  createSlotPool,
  writeGLB,
  validateGLB,
  clamp,
  lerp,
} from '../lib/glb-builder.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'public', 'sandstorm', 'assets', 'models', 'weapons');

// ============================================================================
//  Shared Parametric Sculpting Helpers
// ============================================================================

function sampleQuadBezier(p0, p1, p2, steps = 8, includeStart = false) {
  const pts = [];
  const start = includeStart ? 0 : 1;
  for (let i = start; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push([
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
  return pts;
}

function sampleCubicBezier3D(p0, p1, p2, p3, steps = 14) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push([
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
      mt * mt * mt * p0[2] + 3 * mt * mt * t * p1[2] + 3 * mt * t * t * p2[2] + t * t * t * p3[2],
    ]);
  }
  return pts;
}

/**
 * Exact analytic-normal seamless closed torus in XY, YZ, or XZ plane.
 */
function addTorus(builder, majorR, minorR, majorSegs = 24, minorSegs = 12, opts = {}) {
  const { plane = 'yz', cx = 0, cy = 0, cz = 0, uvScale = 2.0 } = opts;
  const grid = [];
  for (let i = 0; i <= majorSegs; i++) {
    const u = (i / majorSegs) * Math.PI * 2;
    const cu = Math.cos(u), su = Math.sin(u);
    const row = [];
    for (let j = 0; j <= minorSegs; j++) {
      const v = (j / minorSegs) * Math.PI * 2;
      const cv = Math.cos(v), sv = Math.sin(v);
      const r = majorR + minorR * cv;
      let px, py, pz, nx, ny, nz;
      if (plane === 'yz') {
        // Circle in YZ plane, axis along X (matches Three.js TorusGeometry rotated Y=PI/2)
        px = minorR * sv;
        py = r * su;
        pz = r * cu;
        nx = sv;
        ny = cv * su;
        nz = cv * cu;
      } else if (plane === 'xz') {
        px = r * cu;
        py = minorR * sv;
        pz = r * su;
        nx = cv * cu;
        ny = sv;
        nz = cv * su;
      } else {
        // XY plane, axis along Z
        px = r * cu;
        py = r * su;
        pz = minorR * sv;
        nx = cv * cu;
        ny = cv * su;
        nz = sv;
      }
      row.push(builder.addVertex(
        cx + px, cy + py, cz + pz,
        nx, ny, nz,
        (i / majorSegs) * uvScale,
        (j / minorSegs) * uvScale * 0.5,
      ));
    }
    grid.push(row);
  }
  // Check geometric winding on first quad against analytic normal to guarantee outward orientation
  const i0 = grid[0][0], i1 = grid[1][0], i2 = grid[1][1], i3 = grid[0][1];
  const ax = builder.pos[i1 * 3] - builder.pos[i0 * 3];
  const ay = builder.pos[i1 * 3 + 1] - builder.pos[i0 * 3 + 1];
  const az = builder.pos[i1 * 3 + 2] - builder.pos[i0 * 3 + 2];
  const bx = builder.pos[i2 * 3] - builder.pos[i0 * 3];
  const by = builder.pos[i2 * 3 + 1] - builder.pos[i0 * 3 + 1];
  const bz = builder.pos[i2 * 3 + 2] - builder.pos[i0 * 3 + 2];
  const gx = ay * bz - az * by, gy = az * bx - ax * bz, gz = ax * by - ay * bx;
  const dot = gx * builder.nrm[i0 * 3] + gy * builder.nrm[i0 * 3 + 1] + gz * builder.nrm[i0 * 3 + 2];
  const flip = dot < 0;

  for (let i = 0; i < majorSegs; i++) {
    for (let j = 0; j < minorSegs; j++) {
      const a = grid[i][j];
      const b = grid[i + 1][j];
      const c = grid[i + 1][j + 1];
      const d = grid[i][j + 1];
      if (flip) builder.addQuad(a, d, c, b);
      else builder.addQuad(a, b, c, d);
    }
  }
}

/**
 * Crisp 12-triangle oriented box (ideal for tiny 2-12mm serrations, tritium dots, keypad buttons, lugs).
 */
function addCrispBox(builder, w, h, d, cx, cy, cz, rx = 0, ry = 0, rz = 0) {
  const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
  const r0 = [
    [hw, hh, -hd], [-hw, hh, -hd], [-hw, -hh, -hd], [hw, -hh, -hd],
  ];
  const r1 = [
    [hw, hh, hd], [-hw, hh, hd], [-hw, -hh, hd], [hw, -hh, hd],
  ];
  const xform = { tx: cx, ty: cy, tz: cz, rx, ry, rz };
  builder.addLoft(
    [MeshBuilder.transformRing(r0, xform), MeshBuilder.transformRing(r1, xform)],
    { capStart: true, capEnd: true, uvScale: 8.0, sharpRings: true },
  );
}

/**
 * Pill-shaped 2D contour (for butterfly knife skeletonized handle cutouts).
 */
function makePillHole2D(z0, z1, r, segArc = 5) {
  const pts = [];
  // Right semicircle at z1 (from -PI/2 to +PI/2)
  for (let i = 0; i <= segArc; i++) {
    const a = -Math.PI / 2 + (i / segArc) * Math.PI;
    pts.push([z1 - r + Math.cos(a) * r, Math.sin(a) * r]);
  }
  // Left semicircle at z0 (from +PI/2 to 3*PI/2)
  for (let i = 0; i <= segArc; i++) {
    const a = Math.PI / 2 + (i / segArc) * Math.PI;
    pts.push([z0 + r + Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

/**
 * Sculpted contoured pistol grip with palm swell, front finger ridges, and checkered side panels.
 */
function addContouredPistolGrip(pool, cfg) {
  const {
    topY = 0.012,
    botY = -0.098,
    topZ = 0.008,
    tilt = 0.22,
    wBase = 0.030,
    dBase = 0.050,
    fingerGrooves = 0,
    frameSlot = 'Grip_polymer_mil',
    panelSlot = 'Grip_grip_checkered',
    beaverTail = true,
  } = cfg;

  const frame = pool.get(frameSlot);
  const panel = pool.get(panelSlot);
  const steps = 12;
  const rings = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = lerp(topY, botY, t);
    const dy = topY - y;
    const zCenter = topZ + dy * Math.tan(tilt);
    // Ergonomic palm swell at back + subtle thumb recess near top + flared magwell bottom
    const palmSwell = Math.sin(t * Math.PI) * 0.0042;
    const thumbPinch = Math.exp(-Math.pow((t - 0.14) / 0.12, 2)) * 0.003;
    const magFlare = t > 0.84 ? ((t - 0.84) / 0.16) * 0.0032 : 0;
    const w = wBase + palmSwell * 0.7 - thumbPinch + magFlare;
    let dFront = dBase * 0.5 + magFlare * 0.7;
    if (fingerGrooves > 0 && t > 0.16 && t < 0.86) {
      const ft = (t - 0.16) / 0.70;
      dFront += Math.sin(ft * Math.PI * 2 * fingerGrooves) * 0.0018;
    }
    const dBack = dBase * 0.5 + palmSwell + magFlare * 0.6;

    const segs = 16;
    const ring = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      // Superellipse squircle for crisp pistol grip cross-section
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.76);
      const sz = Math.sign(sa) * Math.pow(Math.abs(sa), 0.78);
      const lx = sx * (w * 0.5);
      const lz = sz < 0 ? sz * dFront : sz * dBack;
      ring.push([lx, y, zCenter + lz]);
    }
    rings.push(ring);
  }
  frame.addLoft(rings, { capStart: true, capEnd: true, uvScale: 6.0 });

  // Wrap-around checkered side grip panels (slightly proud on ±X flanks)
  const panelSteps = 8;
  for (const side of [-1, 1]) {
    const pRings = [];
    for (let i = 0; i <= panelSteps; i++) {
      const t = lerp(0.16, 0.88, i / panelSteps);
      const y = lerp(topY, botY, t);
      const dy = topY - y;
      const zCenter = topZ + dy * Math.tan(tilt);
      const swell = Math.sin(t * Math.PI) * 0.003;
      const wSide = (wBase + swell * 0.7) * 0.5 + 0.0014;
      const panelD = dBase * 0.62 * (0.88 + 0.16 * Math.sin((i / panelSteps) * Math.PI));
      const xIn = side * (wSide - 0.0032);
      const xOut = side * wSide;
      const zA = zCenter - panelD * 0.48;
      const zB = zCenter + panelD * 0.48;
      pRings.push([
        [xIn, y, zA],
        [xOut, y, zA + 0.003],
        [xOut, y, zB - 0.003],
        [xIn, y, zB],
      ]);
    }
    panel.addLoft(pRings, { capStart: true, capEnd: true, uvScale: 9.0, sharpRings: true });
  }

  // Ergonomic beaver-tail tang above rear grip web
  if (beaverTail) {
    const zTop = topZ + dBase * 0.44;
    frame.addBevelBox(wBase * 0.72, 0.012, 0.024, 0.004, 0, topY + 0.009, zTop + 0.006, 0.18, 0, 0, 0.002);
  }
}

/**
 * Sculpted trigger guard loop + curved trigger blade.
 */
function addTriggerAssembly(pool, cfg) {
  const {
    guardSlot = 'Grip_polymer_mil',
    triggerSlot = 'Accent_steel_machined',
    topY = 0.014,
    botY = -0.030,
    frontZ = -0.082,
    rearZ = -0.022,
    width = 0.011,
    hookedFront = false,
  } = cfg;
  const gB = pool.get(guardSlot);
  const tB = pool.get(triggerSlot);

  const pts = hookedFront
    ? [
        [0, topY, frontZ],
        [0, (topY + botY) * 0.52, frontZ - 0.004],
        [0, botY + 0.002, frontZ + 0.001],
        [0, botY, frontZ + 0.012],
        [0, botY, (frontZ + rearZ) * 0.5],
        [0, botY + 0.002, rearZ - 0.006],
        [0, topY - 0.004, rearZ],
      ]
    : [
        [0, topY, frontZ],
        [0, botY + 0.008, frontZ + 0.002],
        [0, botY, frontZ + 0.011],
        [0, botY, (frontZ + rearZ) * 0.5],
        [0, botY + 0.004, rearZ - 0.005],
        [0, topY - 0.004, rearZ],
      ];
  gB.addTube(pts, [width * 0.52, 0.0036], 10, { capStart: true, capEnd: true, uvScale: 8.0 });

  // Curved trigger blade
  const tz = lerp(frontZ, rearZ, 0.54);
  const trigPts = sampleCubicBezier3D(
    [0, topY - 0.001, tz + 0.002],
    [0, lerp(topY, botY, 0.35), tz + 0.006],
    [0, lerp(topY, botY, 0.68), tz + 0.002],
    [0, botY + 0.007, tz - 0.005],
    8,
  );
  tB.addTube(trigPts, [0.0028, 0.0042], 8, { capStart: true, capEnd: true, uvScale: 10.0 });
}

/**
 * Full slanted pistol magazine extending up from local y=0 (basepad) into grip.
 */
function addPistolMagGeometry(pool, cfg) {
  const {
    w = 0.022,
    d = 0.036,
    height = 0.095,
    tilt = 0.22,
    padW = 0.028,
    padH = 0.013,
    padD = 0.048,
    bodySlot = 'Accent_steel_stamped',
    padSlot = 'Accent_polymer_mil',
    extendedPad = false,
  } = cfg;

  const body = pool.get(bodySlot);
  const pad = pool.get(padSlot);

  // Slanted magazine column rising into grip (local y=0.004 to height)
  const colRings = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const y = lerp(0.004, height, t);
    const z = -y * Math.tan(tilt);
    const topTaper = t > 0.85 ? lerp(1.0, 0.84, (t - 0.85) / 0.15) : 1.0;
    colRings.push(MeshBuilder.rectRingY(w * topTaper, d * topTaper, 0.003, 2, 0, y, z));
  }
  body.addLoft(colRings, { capStart: true, capEnd: true, uvScale: 6.0 });

  // Contoured baseplate / floorplate seated at local y = 0
  const ph = extendedPad ? padH * 1.45 : padH;
  pad.addBevelBox(padW, ph, padD, 0.004, 0, -ph * 0.22, 0.002, tilt, 0, 0, 0.0022);
  // Baseplate lip accent
  body.addBevelBox(padW * 0.86, 0.003, padD * 0.88, 0.002, 0, ph * 0.28, -0.001, tilt, 0, 0, 0.001);
}

/**
 * Dovetail iron sights with glowing 3-dot green tritium inserts.
 */
function addTritiumIronSights(pool, cfg) {
  const {
    housingSlot = 'Accent_steel_machined',
    frontY,
    frontZ,
    frontH = 0.0085,
    rearY,
    rearZ,
    rearH = 0.0085,
    rearSpread = 0.0055,
    dotSize = 0.0028,
  } = cfg;
  const hB = pool.get(housingSlot);
  const glow = pool.get('Keep_tritium_green');

  // Front dovetail blade + green tritium dot
  addCrispBox(hB, 0.0042, frontH, 0.0085, 0, frontY, frontZ);
  addCrispBox(glow, dotSize, dotSize, dotSize * 1.2, 0, frontY + frontH * 0.26, frontZ + 0.0015);

  // Rear notched U-sight (base + left/right ears) + twin green tritium dots
  addCrispBox(hB, rearSpread * 2 + 0.007, 0.0032, 0.009, 0, rearY - rearH * 0.34, rearZ);
  for (const sx of [-1, 1]) {
    addCrispBox(hB, 0.0052, rearH, 0.009, sx * rearSpread, rearY, rearZ);
    addCrispBox(glow, dotSize * 0.86, dotSize * 0.86, dotSize * 0.9, sx * rearSpread, rearY + rearH * 0.14, rearZ + 0.0034);
  }
}

/**
 * Chamfered hexagonal/octagonal pistol slide cross-section ring (in XY at z).
 */
function pistolSlideRing(w, h, topInset, botInset, cy, z) {
  const hw = w * 0.5, hh = h * 0.5;
  const tw = Math.max(0.002, hw - topInset);
  const bw = Math.max(0.002, hw - botInset);
  return [
    [tw, cy + hh, z],
    [-tw, cy + hh, z],
    [-hw, cy + hh - topInset, z],
    [-hw, cy - hh + botInset, z],
    [-bw, cy - hh, z],
    [bw, cy - hh, z],
    [hw, cy - hh + botInset, z],
    [hw, cy + hh - topInset, z],
  ];
}

// ============================================================================
//  1-4. PISTOLS: deagle, usp, p250, glock
// ============================================================================

function buildDeagle() {
  const body = createSlotPool();
  const slide = createSlotPool();
  const mag = createSlotPool();

  const steelMain = body.get('Primary_steel_machined');
  const steelDark = body.get('Accent_steel_machined');
  const chrome = body.get('Keep_bolt_chrome');
  const gripPoly = body.get('Grip_polymer_mil');

  // --- Iconic Fixed Triangular / Trapezoidal Fluted Desert Eagle Barrel ---
  const barrelProfileRing = (z, scale = 1.0) => {
    const cy = 0.055;
    const tw = 0.0085 * scale;
    const mw = 0.0156 * scale;
    const bw = 0.0138 * scale;
    return [
      [tw, cy + 0.020 * scale, z],
      [-tw, cy + 0.020 * scale, z],
      [-mw, cy + 0.004 * scale, z],
      [-mw, cy - 0.014 * scale, z],
      [-bw, cy - 0.019 * scale, z],
      [bw, cy - 0.019 * scale, z],
      [mw, cy - 0.014 * scale, z],
      [mw, cy + 0.004 * scale, z],
    ];
  };
  steelMain.addLoft([
    barrelProfileRing(-0.233, 0.90),
    barrelProfileRing(-0.228, 1.00),
    barrelProfileRing(-0.120, 1.00),
    barrelProfileRing(-0.100, 0.98),
  ], { capStart: true, capEnd: true, uvScale: 4.5, sharpRings: true });

  // Dorsal Weaver/Picatinny rail cuts along top of triangular barrel
  for (let i = 0; i < 4; i++) {
    addCrispBox(steelDark, 0.015, 0.0032, 0.010, 0, 0.0755, -0.205 + i * 0.022);
  }
  // Muzzle bore crown & dark .50 AE recess
  chrome.addLatheZ([[-0.230, 0.0078], [-0.2345, 0.0074]], 18, 0, 0.056, 0);
  body.get('Accent_polymer_mil').addLatheZ([[-0.234, 0.0056], [-0.2355, 0.0056]], 14, 0, 0.056, 0);

  // Heavy lower dust-cover & frame chassis
  steelMain.addLoft([
    MeshBuilder.rectRing(0.024, 0.020, 0.004, 2, 0, 0.023, -0.229),
    MeshBuilder.rectRing(0.029, 0.026, 0.004, 2, 0, 0.023, -0.220),
    MeshBuilder.rectRing(0.030, 0.027, 0.004, 2, 0, 0.023, -0.020),
    MeshBuilder.rectRing(0.029, 0.024, 0.004, 2, 0, 0.024, 0.026),
  ], { capStart: true, capEnd: true, uvScale: 4.8 });
  // Lower frame web above trigger
  steelMain.addBevelBox(0.027, 0.022, 0.088, 0.004, 0, 0.004, -0.032);
  // Slide lock & takedown lever on left side
  steelDark.addBevelBox(0.005, 0.008, 0.028, 0.0015, -0.016, 0.031, -0.056);
  steelDark.addRivetX(-0.017, 0.017, 0.028, -0.088, 0.0036, 10);
  // Exposed serrated spur hammer at rear
  steelDark.addBevelBox(0.009, 0.022, 0.017, 0.003, 0, 0.068, 0.036, 0.36, 0, 0, 0.0016);
  chrome.addRivetX(-0.007, 0.007, 0.056, 0.030, 0.0035, 10);

  // Front ramp sight on fixed barrel + green tritium dot
  addCrispBox(steelDark, 0.0046, 0.011, 0.012, 0, 0.080, -0.220, -0.15);
  addCrispBox(body.get('Keep_tritium_green'), 0.0034, 0.0034, 0.004, 0, 0.085, -0.219);

  // Heavy squared trigger guard + curved match trigger
  addTriggerAssembly(body, {
    guardSlot: 'Primary_steel_machined',
    triggerSlot: 'Accent_steel_machined',
    topY: 0.014,
    botY: -0.031,
    frontZ: -0.095,
    rearZ: -0.026,
    width: 0.012,
    hookedFront: true,
  });

  // Contoured wrap-around rubberized .50 AE grip
  addContouredPistolGrip(body, {
    topY: 0.010,
    botY: -0.102,
    topZ: 0.012,
    tilt: 0.22,
    wBase: 0.034,
    dBase: 0.056,
    fingerGrooves: 3,
    frameSlot: 'Grip_polymer_mil',
    panelSlot: 'Grip_grip_checkered',
    beaverTail: true,
  });
  // Magazine release button on left grip frame
  gripPoly.addCylAxis([-0.018, -0.006, -0.015], [-0.013, -0.006, -0.015], 0.0042, 0.0042, 10);

  // --- Reciprocating Sculpted Rear Slide ---
  const slMain = slide.get('Primary_steel_machined');
  const slDark = slide.get('Accent_steel_machined');
  const slChrome = slide.get('Keep_bolt_chrome');

  // Slide wraps around rear section (-0.118 to +0.032) matching barrel chamfers
  slMain.addLoft([
    pistolSlideRing(0.0315, 0.041, 0.0075, 0.003, 0.055, -0.118),
    pistolSlideRing(0.0318, 0.0415, 0.0075, 0.003, 0.055, -0.020),
    pistolSlideRing(0.0315, 0.041, 0.0075, 0.003, 0.055, 0.028),
    pistolSlideRing(0.0290, 0.038, 0.0068, 0.003, 0.055, 0.033),
  ], { capStart: true, capEnd: true, uvScale: 5.0, sharpRings: true });

  // Ejection port recess + polished rotary breech block visible inside
  slDark.addBevelBox(0.0322, 0.016, 0.044, 0.002, 0, 0.065, -0.072, 0, 0, 0, 0.001);
  slChrome.addBevelBox(0.025, 0.012, 0.036, 0.002, 0.003, 0.064, -0.072, 0, 0, 0, 0.001);

  // 7 bold angled Desert Eagle rear cocking serrations on both sides
  for (let i = 0; i < 7; i++) {
    addCrispBox(slDark, 0.0332, 0.026, 0.0032, 0, 0.053, -0.014 + i * 0.0062, -0.18);
  }
  // Ambidextrous wing thumb safety levers on slide rear
  for (const sx of [-1, 1]) {
    addCrispBox(slDark, 0.0055, 0.010, 0.020, sx * 0.0178, 0.064, 0.016, 0.14);
  }
  // Combat rear sight + twin green tritium dots
  addCrispBox(slDark, 0.020, 0.009, 0.010, 0, 0.077, 0.022);
  for (const sx of [-1, 1]) {
    addCrispBox(slide.get('Keep_tritium_green'), 0.0028, 0.0028, 0.0028, sx * 0.0065, 0.078, 0.0265);
  }

  // --- Full .50 AE Magazine ---
  addPistolMagGeometry(mag, {
    w: 0.024,
    d: 0.042,
    height: 0.098,
    tilt: 0.22,
    padW: 0.030,
    padH: 0.014,
    padD: 0.052,
    bodySlot: 'Accent_steel_stamped',
    padSlot: 'Accent_polymer_mil',
  });

  return exportWeaponGLB({
    id: 'deagle',
    label: 'Desert Eagle .50 AE',
    nodes: [
      { name: 'DEAGLE_Root', children: [1, 2, 3, 4, 5, 6, 7] },
      { name: 'Body', mesh: 0 },
      { name: 'Slide', mesh: 1, translation: [0, 0, 0] },
      { name: 'Mag', mesh: 2, translation: [0, -0.102, 0.035] },
      { name: 'Muzzle', translation: [0, 0.055, -0.235] },
      { name: 'Eject', translation: [0.020, 0.065, -0.050] },
      { name: 'Grip', translation: [0, -0.050, 0.030] },
      { name: 'Guard', translation: [-0.012, -0.065, 0.030] },
    ],
    meshes: [
      { name: 'DEAGLE_Body', primitives: body.toPrimitives() },
      { name: 'DEAGLE_Slide', primitives: slide.toPrimitives() },
      { name: 'DEAGLE_Mag', primitives: mag.toPrimitives() },
    ],
  });
}

function buildUSP() {
  const body = createSlotPool();
  const slide = createSlotPool();
  const mag = createSlotPool();

  const framePoly = body.get('Primary_polymer_mil');
  const suppMetal = body.get('Accent_steel_machined');
  const darkMetal = body.get('Accent_steel_stamped');
  const darkPoly = body.get('Accent_polymer_mil');

  // --- HK Polymer Lower Frame with Proprietary Rail ---
  framePoly.addLoft([
    MeshBuilder.rectRing(0.023, 0.017, 0.003, 2, 0, 0.025, -0.160),
    MeshBuilder.rectRing(0.0265, 0.021, 0.0035, 2, 0, 0.025, -0.152),
    MeshBuilder.rectRing(0.0268, 0.022, 0.0035, 2, 0, 0.025, -0.015),
    MeshBuilder.rectRing(0.0255, 0.019, 0.0035, 2, 0, 0.025, 0.020),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  // HK under-rail horizontal channel grooves
  for (const sx of [-1, 1]) {
    darkPoly.addBevelBox(0.003, 0.004, 0.062, 0.0008, sx * 0.0132, 0.021, -0.122, 0, 0, 0, 0.0005);
  }
  // Controls: slide stop, decocker/safety lever, paddle mag release, bobbed tactical hammer
  darkMetal.addBevelBox(0.004, 0.007, 0.034, 0.0012, -0.0145, 0.033, -0.044);
  darkMetal.addBevelBox(0.005, 0.009, 0.018, 0.0015, -0.015, 0.029, 0.008, -0.18);
  darkMetal.addBevelBox(0.016, 0.009, 0.014, 0.002, 0, -0.020, -0.018, 0.25);
  darkMetal.addBevelBox(0.008, 0.017, 0.014, 0.0025, 0, 0.056, 0.028, 0.32, 0, 0, 0.0012);

  // HK squared tactical trigger guard + match trigger
  addTriggerAssembly(body, {
    guardSlot: 'Primary_polymer_mil',
    triggerSlot: 'Accent_steel_machined',
    topY: 0.016,
    botY: -0.028,
    frontZ: -0.082,
    rearZ: -0.022,
    width: 0.011,
    hookedFront: true,
  });

  // Contoured HK stippled grip
  addContouredPistolGrip(body, {
    topY: 0.010,
    botY: -0.096,
    topZ: 0.005,
    tilt: 0.22,
    wBase: 0.0295,
    dBase: 0.049,
    fingerGrooves: 0,
    frameSlot: 'Grip_polymer_mil',
    panelSlot: 'Grip_grip_checkered',
    beaverTail: true,
  });

  // --- Threaded Barrel & Long Knurled Tactical Suppressor ---
  darkMetal.addLatheZ([
    [-0.156, 0.0085],
    [-0.168, 0.0088],
    [-0.172, 0.0135],
    [-0.184, 0.0135],
  ], 20, 0, 0.050, 0);
  // Suppressor cylindrical body with expansion seams & beveled front endcap
  suppMetal.addLatheZ([
    [-0.182, 0.0145],
    [-0.186, 0.0162],
    [-0.198, 0.0162],
    [-0.200, 0.0155],
    [-0.202, 0.0160],
    [-0.318, 0.0160],
    [-0.321, 0.0154],
    [-0.324, 0.0158],
    [-0.335, 0.0156],
    [-0.339, 0.0132],
  ], 24, 0, 0.050, 0, { uvScale: 5.5 });
  // Knurled booster collar lugs around rear of suppressor
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    addCrispBox(
      darkMetal, 0.0032, 0.0032, 0.014,
      Math.cos(a) * 0.0162, 0.050 + Math.sin(a) * 0.0162, -0.192,
      0, 0, a,
    );
  }
  // Suppressor dark recessed baffle bore
  darkPoly.addLatheZ([[-0.338, 0.0062], [-0.3405, 0.0062]], 16, 0, 0.050, 0);

  // --- Sculpted HK Chamfered Slide ---
  const slMain = slide.get('Primary_steel_machined');
  const slDark = slide.get('Accent_steel_stamped');
  const slChrome = slide.get('Keep_bolt_chrome');

  slMain.addLoft([
    pistolSlideRing(0.0245, 0.030, 0.0042, 0.0022, 0.050, -0.165),
    pistolSlideRing(0.0274, 0.0334, 0.0046, 0.0022, 0.050, -0.159),
    pistolSlideRing(0.0274, 0.0334, 0.0046, 0.0022, 0.050, 0.021),
    pistolSlideRing(0.0252, 0.0308, 0.0042, 0.0022, 0.050, 0.026),
  ], { capStart: true, capEnd: true, uvScale: 5.5, sharpRings: true });

  // Ejection port & stainless chamber hood
  slDark.addBevelBox(0.0282, 0.013, 0.036, 0.0015, 0.001, 0.059, -0.068, 0, 0, 0, 0.0008);
  slChrome.addBevelBox(0.021, 0.010, 0.028, 0.0015, 0.002, 0.058, -0.068, 0, 0, 0, 0.0008);
  // 8 crisp vertical rear HK slide serrations
  for (let i = 0; i < 8; i++) {
    addCrispBox(slDark, 0.0288, 0.021, 0.0024, 0, 0.049, -0.018 + i * 0.0046);
  }
  // Suppressor-height elevated glowing tritium iron sights
  addTritiumIronSights(slide, {
    housingSlot: 'Accent_steel_stamped',
    frontY: 0.0715,
    frontZ: -0.156,
    frontH: 0.0105,
    rearY: 0.0705,
    rearZ: 0.017,
    rearH: 0.0095,
    rearSpread: 0.0055,
    dotSize: 0.0028,
  });

  // --- Full .45 ACP Magazine ---
  addPistolMagGeometry(mag, {
    w: 0.021,
    d: 0.036,
    height: 0.092,
    tilt: 0.22,
    padW: 0.027,
    padH: 0.013,
    padD: 0.047,
    bodySlot: 'Accent_steel_stamped',
    padSlot: 'Accent_polymer_mil',
  });

  return exportWeaponGLB({
    id: 'usp',
    label: 'USP-S Tactical',
    nodes: [
      { name: 'USP_Root', children: [1, 2, 3, 4, 5, 6, 7] },
      { name: 'Body', mesh: 0 },
      { name: 'Slide', mesh: 1, translation: [0, 0, 0] },
      { name: 'Mag', mesh: 2, translation: [0, -0.096, 0.032] },
      { name: 'Muzzle', translation: [0, 0.050, -0.340] },
      { name: 'Eject', translation: [0.020, 0.065, -0.050] },
      { name: 'Grip', translation: [0, -0.050, 0.030] },
      { name: 'Guard', translation: [-0.012, -0.065, 0.030] },
    ],
    meshes: [
      { name: 'USP_Body', primitives: body.toPrimitives() },
      { name: 'USP_Slide', primitives: slide.toPrimitives() },
      { name: 'USP_Mag', primitives: mag.toPrimitives() },
    ],
  });
}

function buildP250() {
  const body = createSlotPool();
  const slide = createSlotPool();
  const mag = createSlotPool();

  const framePoly = body.get('Grip_polymer_mil');
  const darkMetal = body.get('Accent_steel_machined');
  const chrome = body.get('Keep_bolt_chrome');

  // --- SIG Polymer Chassis with 3-Slot Picatinny Rail ---
  framePoly.addLoft([
    MeshBuilder.rectRing(0.0225, 0.018, 0.004, 2, 0, 0.024, -0.165),
    MeshBuilder.rectRing(0.0265, 0.0225, 0.0045, 2, 0, 0.024, -0.156),
    MeshBuilder.rectRing(0.0272, 0.023, 0.0045, 2, 0, 0.024, -0.015),
    MeshBuilder.rectRing(0.0258, 0.020, 0.0045, 2, 0, 0.025, 0.020),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });

  // 3-slot Picatinny lower dust-cover rail ribs
  for (let i = 0; i < 3; i++) {
    addCrispBox(body.get('Accent_polymer_mil'), 0.020, 0.0045, 0.009, 0, 0.0115, -0.148 + i * 0.015);
  }
  // SIG rotary takedown lever + slide catch + bobbed DAO hammer
  darkMetal.addBevelBox(0.0055, 0.007, 0.022, 0.0015, -0.015, 0.028, -0.095, 0.12);
  darkMetal.addBevelBox(0.0045, 0.006, 0.028, 0.0012, -0.0148, 0.033, -0.042);
  darkMetal.addBevelBox(0.0075, 0.012, 0.010, 0.002, 0, 0.052, 0.026, 0.2);

  // Crowned stainless barrel muzzle protruding cleanly at front
  chrome.addLatheZ([
    [-0.160, 0.0078],
    [-0.184, 0.0076],
    [-0.188, 0.0068],
  ], 20, 0, 0.052, 0);
  body.get('Accent_polymer_mil').addLatheZ([[-0.187, 0.0048], [-0.1895, 0.0048]], 14, 0, 0.052, 0);

  // Rounded ergonomic trigger guard + smooth curved DAO trigger
  addTriggerAssembly(body, {
    guardSlot: 'Grip_polymer_mil',
    triggerSlot: 'Accent_steel_machined',
    topY: 0.015,
    botY: -0.028,
    frontZ: -0.084,
    rearZ: -0.020,
    width: 0.011,
    hookedFront: false,
  });

  // Sculpted ergonomic SIG palm-swell grip
  addContouredPistolGrip(body, {
    topY: 0.010,
    botY: -0.098,
    topZ: 0.007,
    tilt: 0.23,
    wBase: 0.0308,
    dBase: 0.051,
    fingerGrooves: 0,
    frameSlot: 'Grip_polymer_mil',
    panelSlot: 'Grip_grip_checkered',
    beaverTail: true,
  });

  // --- SIG P250 High-Profile Chamfered Slide ---
  const slMain = slide.get('Primary_steel_machined');
  const slDark = slide.get('Accent_steel_machined');
  const slChrome = slide.get('Keep_bolt_chrome');

  slMain.addLoft([
    pistolSlideRing(0.024, 0.031, 0.0062, 0.0025, 0.052, -0.174),
    pistolSlideRing(0.0282, 0.0355, 0.0068, 0.0025, 0.052, -0.166),
    pistolSlideRing(0.0284, 0.0358, 0.0068, 0.0025, 0.052, 0.020),
    pistolSlideRing(0.0260, 0.0325, 0.0062, 0.0025, 0.052, 0.026),
  ], { capStart: true, capEnd: true, uvScale: 5.5, sharpRings: true });

  // Ejection port bevel + stainless barrel hood
  slDark.addBevelBox(0.0292, 0.013, 0.036, 0.0015, 0.001, 0.061, -0.072, 0, 0, 0, 0.0008);
  slChrome.addBevelBox(0.0215, 0.0105, 0.028, 0.0015, 0.002, 0.060, -0.072, 0, 0, 0, 0.0008);

  // 6 signature SIG curved scalloped rear serrations
  for (let i = 0; i < 6; i++) {
    addCrispBox(slDark, 0.0298, 0.021, 0.0030, 0, 0.050, -0.014 + i * 0.0056, -0.14);
  }
  // SIG 3-dot tritium sights
  addTritiumIronSights(slide, {
    housingSlot: 'Accent_steel_machined',
    frontY: 0.074,
    frontZ: -0.160,
    frontH: 0.0082,
    rearY: 0.0715,
    rearZ: 0.018,
    rearH: 0.0080,
    rearSpread: 0.0055,
    dotSize: 0.0028,
  });

  // --- Double-Stack Steel Magazine ---
  addPistolMagGeometry(mag, {
    w: 0.022,
    d: 0.037,
    height: 0.094,
    tilt: 0.23,
    padW: 0.028,
    padH: 0.013,
    padD: 0.048,
    bodySlot: 'Accent_steel_stamped',
    padSlot: 'Accent_polymer_mil',
  });

  return exportWeaponGLB({
    id: 'p250',
    label: 'SIG Sauer P250',
    nodes: [
      { name: 'P250_Root', children: [1, 2, 3, 4, 5, 6, 7] },
      { name: 'Body', mesh: 0 },
      { name: 'Slide', mesh: 1, translation: [0, 0, 0] },
      { name: 'Mag', mesh: 2, translation: [0, -0.098, 0.034] },
      { name: 'Muzzle', translation: [0, 0.052, -0.190] },
      { name: 'Eject', translation: [0.020, 0.065, -0.050] },
      { name: 'Grip', translation: [0, -0.050, 0.030] },
      { name: 'Guard', translation: [-0.012, -0.065, 0.030] },
    ],
    meshes: [
      { name: 'P250_Body', primitives: body.toPrimitives() },
      { name: 'P250_Slide', primitives: slide.toPrimitives() },
      { name: 'P250_Mag', primitives: mag.toPrimitives() },
    ],
  });
}

function buildGlock() {
  const body = createSlotPool();
  const slide = createSlotPool();
  const mag = createSlotPool();

  const framePoly = body.get('Grip_polymer_mil');
  const darkMetal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');

  // --- Iconic Boxy Austrian Polymer Frame ---
  framePoly.addLoft([
    MeshBuilder.rectRing(0.0225, 0.0165, 0.0025, 2, 0, 0.025, -0.160),
    MeshBuilder.rectRing(0.0255, 0.020, 0.0028, 2, 0, 0.025, -0.152),
    MeshBuilder.rectRing(0.0256, 0.0205, 0.0028, 2, 0, 0.025, -0.014),
    MeshBuilder.rectRing(0.0246, 0.018, 0.0028, 2, 0, 0.026, 0.020),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  // Single Glock accessory rail slot + twin takedown tabs
  darkPoly.addBevelBox(0.021, 0.0038, 0.012, 0.0008, 0, 0.0135, -0.132, 0, 0, 0, 0.0005);
  darkMetal.addRivetX(-0.0145, 0.0145, 0.027, -0.088, 0.0028, 8);
  darkMetal.addBevelBox(0.004, 0.006, 0.022, 0.001, -0.014, 0.032, -0.042);

  // Exposed barrel crown + dark 9mm bore
  darkMetal.addLatheZ([[-0.155, 0.0074], [-0.168, 0.0072]], 18, 0, 0.050, 0);
  darkPoly.addLatheZ([[-0.167, 0.0046], [-0.1698, 0.0046]], 14, 0, 0.050, 0);

  // Iconic hooked square Glock trigger guard + Safe-Action split trigger
  addTriggerAssembly(body, {
    guardSlot: 'Grip_polymer_mil',
    triggerSlot: 'Accent_polymer_mil',
    topY: 0.015,
    botY: -0.028,
    frontZ: -0.080,
    rearZ: -0.022,
    width: 0.0105,
    hookedFront: true,
  });

  // Steep-angle (0.25 rad) finger-grooved Austrian polymer grip
  addContouredPistolGrip(body, {
    topY: 0.011,
    botY: -0.097,
    topZ: 0.004,
    tilt: 0.25,
    wBase: 0.0296,
    dBase: 0.049,
    fingerGrooves: 3,
    frameSlot: 'Grip_polymer_mil',
    panelSlot: 'Grip_grip_checkered',
    beaverTail: false,
  });

  // --- Iconic Flat-Sided Crisp-Beveled Glock-18 Slide ---
  const slMain = slide.get('Primary_steel_stamped');
  const slDark = slide.get('Accent_steel_machined');

  slMain.addLoft([
    pistolSlideRing(0.0242, 0.030, 0.0028, 0.0018, 0.050, -0.164),
    pistolSlideRing(0.0264, 0.0326, 0.0032, 0.0018, 0.050, -0.158),
    pistolSlideRing(0.0264, 0.0326, 0.0032, 0.0018, 0.050, 0.019),
    pistolSlideRing(0.0248, 0.0306, 0.0028, 0.0018, 0.050, 0.023),
  ], { capStart: true, capEnd: true, uvScale: 5.5, sharpRings: true });

  // Ejection port + rectangular barrel hood + top compensator vent slots
  addCrispBox(slDark, 0.0272, 0.012, 0.034, 0.001, 0.058, -0.072);
  for (let i = 0; i < 2; i++) {
    addCrispBox(slide.get('Accent_polymer_mil'), 0.012, 0.0028, 0.0055, 0, 0.0668, -0.138 + i * 0.011);
  }
  // 7 crisp vertical Glock rear serrations
  for (let i = 0; i < 7; i++) {
    addCrispBox(slDark, 0.0276, 0.022, 0.0022, 0, 0.049, -0.014 + i * 0.0044);
  }
  // Signature Glock-18 left-side circular full-auto selector switch
  slDark.addCylAxis([-0.013, 0.052, 0.006], [-0.0175, 0.052, 0.006], 0.0052, 0.0046, 12);
  slDark.addBevelBox(0.003, 0.004, 0.011, 0.0008, -0.017, 0.052, 0.002, 0, 0, 0, 0.0005);

  // Low-profile Glock 3-dot tritium sights
  addTritiumIronSights(slide, {
    housingSlot: 'Accent_polymer_mil',
    frontY: 0.0695,
    frontZ: -0.154,
    frontH: 0.0070,
    rearY: 0.0695,
    rearZ: 0.016,
    rearH: 0.0068,
    rearSpread: 0.0052,
    dotSize: 0.0025,
  });

  // --- 20-Round Polymer-Jacketed Magazine with +2 Extended Floorplate ---
  addPistolMagGeometry(mag, {
    w: 0.021,
    d: 0.036,
    height: 0.095,
    tilt: 0.25,
    padW: 0.027,
    padH: 0.013,
    padD: 0.047,
    bodySlot: 'Accent_polymer_mil',
    padSlot: 'Accent_polymer_mil',
    extendedPad: true,
  });

  return exportWeaponGLB({
    id: 'glock',
    label: 'Glock-18',
    nodes: [
      { name: 'GLOCK_Root', children: [1, 2, 3, 4, 5, 6, 7] },
      { name: 'Body', mesh: 0 },
      { name: 'Slide', mesh: 1, translation: [0, 0, 0] },
      { name: 'Mag', mesh: 2, translation: [0, -0.098, 0.035] },
      { name: 'Muzzle', translation: [0, 0.050, -0.170] },
      { name: 'Eject', translation: [0.020, 0.065, -0.050] },
      { name: 'Grip', translation: [0, -0.050, 0.030] },
      { name: 'Guard', translation: [-0.012, -0.065, 0.030] },
    ],
    meshes: [
      { name: 'GLOCK_Body', primitives: body.toPrimitives() },
      { name: 'GLOCK_Slide', primitives: slide.toPrimitives() },
      { name: 'GLOCK_Mag', primitives: mag.toPrimitives() },
    ],
  });
}

// ============================================================================
//  5-7. MELEE KNIVES: butterfly, karambit, knife
// ============================================================================

function buildButterfly() {
  // Exact hinge contract matching models.js (lines 608-650) & viewmodel.js:
  //   PIN = 0.0025
  //   Root -> Body (Safe handle at x=+0.0052, y=0, z=-0.062..+0.069)
  //   Root -> BflyPiv (0, +0.0025, -0.062)
  //             -> BflyBlade (0, 0, 0)         [rotates by alpha around X]
  //                  -> BflyBite (0, -0.005, 0) [rotates by beta around X]
  const PIN = 0.0025;
  const HL = 0.128;
  const HH = 0.0118;

  const body = createSlotPool();      // Safe handle on root
  const bladePool = createSlotPool(); // BflyBlade
  const bitePool = createSlotPool();  // BflyBite

  // --- Skeletonized 3-Hole Balisong Handle Contour (in [z, y] plane, extruded along X) ---
  // In local handle space, pivot end is z = 0 extending to +HL (+Z).
  const handleOuter2D = [
    [-0.008, -HH],
    [HL - 0.004, -HH],
    ...sampleQuadBezier([HL - 0.004, -HH], [HL + 0.0035, -HH], [HL + 0.0035, -HH + 0.007], 5),
    [HL + 0.0035, HH - 0.007],
    ...sampleQuadBezier([HL + 0.0035, HH - 0.007], [HL + 0.0035, HH], [HL - 0.004, HH], 5),
    [-0.008, HH],
    ...sampleQuadBezier([-0.008, HH], [-0.0145, HH], [-0.0145, HH - 0.006], 5),
    [-0.0145, -HH + 0.006],
    ...sampleQuadBezier([-0.0145, -HH + 0.006], [-0.0145, -HH], [-0.008, -HH], 5),
  ];
  const handleHoles2D = [
    makePillHole2D(0.012, 0.042, 0.0045, 5),
    makePillHole2D(0.050, 0.080, 0.0045, 5),
    makePillHole2D(0.088, 0.112, 0.0045, 5),
  ];

  // Safe handle (static on root, +X side, centered at [0.0052, 0, -0.062])
  body.get('Accent_steel_machined').addExtrude2D(handleOuter2D, 0.0046, 0.0009, handleHoles2D, {
    axis: 'x',
    center: [0.0052, 0, -0.062],
    uvScale: 6.5,
  });
  // Sculpted side grip bolster accents on safe handle
  body.get('Grip_polymer_mil').addBevelBox(0.0052, 0.0034, 0.024, 0.0008, 0.0052, 0.0092, -0.062 + 0.065, 0, 0, 0, 0.0005);
  body.get('Grip_polymer_mil').addBevelBox(0.0052, 0.0034, 0.024, 0.0008, 0.0052, -0.0092, -0.062 + 0.065, 0, 0, 0, 0.0005);
  // Safe handle tail spacer pin
  body.get('Keep_bolt_chrome').addRivetX(0.0002, 0.0102, 0, -0.062 + HL - 0.004, 0.0024, 12);

  // --- Sculpted Balisong Clip-Point Blade on BflyBlade ---
  // Note: in BflyBlade local space, blade extends toward -Z (from z=+0.007 to z=-0.124) centered at yc=-PIN.
  const yc = -PIN;
  const bladeContour2D = [
    [0.007, yc - 0.0105],
    [0.007, yc + 0.0105],
    [-0.014, yc + 0.0105],
    [-0.016, yc + 0.0092],
    [-0.082, yc + 0.0092], // flat tactical spine
    ...sampleQuadBezier([-0.082, yc + 0.0092], [-0.102, yc + 0.0082], [-0.123, yc + 0.0005], 8), // clipped swedge to point
    ...sampleQuadBezier([-0.123, yc + 0.0005], [-0.104, yc - 0.0102], [-0.070, yc - 0.0104], 8), // curved belly edge
    [-0.024, yc - 0.0104],
    ...sampleQuadBezier([-0.024, yc - 0.0104], [-0.019, yc - 0.0104], [-0.018, yc - 0.0068], 4), // finger choil
    ...sampleQuadBezier([-0.018, yc - 0.0068], [-0.017, yc - 0.0045], [-0.014, yc - 0.0045], 4),
    [-0.012, yc - 0.0105],
  ];
  bladePool.get('Blade_steel_chrome').addExtrude2D(bladeContour2D, 0.0032, 0.0010, [], {
    axis: 'x',
    center: [0, 0, 0],
    uvScale: 6.5,
  });
  // Recessed fuller blood groove strips on both cheeks of blade
  for (const sx of [-1, 1]) {
    bladePool.get('Accent_steel_machined').addBevelBox(
      0.0007, 0.0024, 0.056, 0.0004,
      sx * 0.00155, yc + 0.0044, -0.054,
      0, 0, 0, 0.0003,
    );
  }
  // Dual machined pivot hinge pins + zen tang stop pin
  const bChrome = bladePool.get('Keep_bolt_chrome');
  bChrome.addRivetX(-0.0085, 0.0085, 0, 0, 0.0029, 14);
  bChrome.addRivetX(-0.0085, 0.0085, -2 * PIN, 0, 0.0029, 14);
  bChrome.addRivetX(-0.0032, 0.0032, yc, -0.011, 0.0016, 10);

  // --- Skeletonized 3-Hole Bite Handle + T-Latch on BflyBite ---
  // Located in BflyBite space at x = -0.0052, y = +PIN, z = 0..HL
  bitePool.get('Accent_steel_machined').addExtrude2D(handleOuter2D, 0.0046, 0.0009, handleHoles2D, {
    axis: 'x',
    center: [-0.0052, PIN, 0],
    uvScale: 6.5,
  });
  bitePool.get('Grip_polymer_mil').addBevelBox(0.0052, 0.0034, 0.024, 0.0008, -0.0052, PIN + 0.0092, 0.065, 0, 0, 0, 0.0005);
  bitePool.get('Grip_polymer_mil').addBevelBox(0.0052, 0.0034, 0.024, 0.0008, -0.0052, PIN - 0.0092, 0.065, 0, 0, 0, 0.0005);
  // Bite handle tail screw & sculpted spring T-latch
  const biteChrome = bitePool.get('Keep_bolt_chrome');
  biteChrome.addRivetX(-0.0102, -0.0002, PIN, HL - 0.004, 0.0024, 12);
  biteChrome.addBevelBox(0.0046, 0.0044, 0.032, 0.0012, -0.0052, PIN + HH - 0.0018, HL - 0.010, 0.12, 0, 0, 0.0008);
  biteChrome.addBevelBox(0.0076, 0.0056, 0.006, 0.0014, -0.0052, PIN + HH + 0.0002, HL + 0.005, 0.12, 0, 0, 0.0008);

  return exportWeaponGLB({
    id: 'butterfly',
    label: 'Butterfly Knife (Balisong)',
    nodes: [
      { name: 'BUTTERFLY_Root', children: [1, 2, 5, 6] },
      { name: 'Body', mesh: 0 },
      { name: 'BflyPiv', translation: [0, PIN, -0.062], children: [3] },
      { name: 'BflyBlade', mesh: 1, translation: [0, 0, 0], children: [4] },
      { name: 'BflyBite', mesh: 2, translation: [0, -2 * PIN, 0] },
      { name: 'Grip', translation: [0, -0.002, 0.012] },
      { name: 'Muzzle', translation: [0, 0, -0.190] },
    ],
    meshes: [
      { name: 'BUTTERFLY_SafeHandle', primitives: body.toPrimitives() },
      { name: 'BUTTERFLY_Blade', primitives: bladePool.toPrimitives() },
      { name: 'BUTTERFLY_BiteHandle', primitives: bitePool.toPrimitives() },
    ],
  });
}

function buildKarambit() {
  // Pivot Karambit at (0, -0.002, 0.042) matching models.js & viewmodel.js!
  // All geometry resides inside Karambit node so spinning Karambit.rotation.x
  // revolves cleanly around the finger retention ring.
  const kb = createSlotPool();

  const metalAccent = kb.get('Accent_steel_machined');
  const handleMain = kb.get('Primary_polymer_mil');
  const gripCheck = kb.get('Grip_grip_checkered');
  const bladeMat = kb.get('Blade_steel_chrome');
  const chrome = kb.get('Keep_bolt_chrome');

  // --- Sculpted Steel Finger Retention Ring centered at local (0, 0, 0) ---
  addTorus(metalAccent, 0.016, 0.0044, 28, 12, { plane: 'yz', cx: 0, cy: 0, cz: 0, uvScale: 3.0 });
  // Decorative chamfered pommel spur at +Z side of ring
  metalAccent.addBevelBox(0.007, 0.009, 0.008, 0.0018, 0, -0.002, 0.021, 0.25, 0, 0, 0.0012);

  // --- Contoured Curved Finger-Groove Handle (from ring neck z=-0.016 to bolster z=-0.105) ---
  const hRings = [];
  const hSteps = 14;
  for (let i = 0; i <= hSteps; i++) {
    const t = i / hSteps;
    const z = lerp(-0.015, -0.105, t);
    // Gentle ergonomic upward arch
    const cy = lerp(0.001, 0.014, t) + Math.sin(t * Math.PI) * 0.0045;
    // 3 scalloped finger grooves along lower edge
    const groove = (t > 0.14 && t < 0.88)
      ? Math.sin(((t - 0.14) / 0.74) * Math.PI * 3) * 0.0028
      : 0;
    const w = 0.018 + Math.sin(t * Math.PI) * 0.0055;
    const h = 0.024 + Math.sin(t * Math.PI) * 0.005 - groove;
    hRings.push(MeshBuilder.rectRing(w, h, 0.0065, 3, 0, cy + groove * 0.45, z, 0, 0.002));
  }
  handleMain.addLoft(hRings, { capStart: true, capEnd: true, uvScale: 6.5 });

  // Textured grip side inlays + 3 flush Torx handle pins
  for (const sx of [-1, 1]) {
    gripCheck.addBevelBox(0.003, 0.017, 0.068, 0.003, sx * 0.0105, 0.010, -0.060, -0.14, 0, 0, 0.001);
  }
  for (const [py, pz] of [[0.006, -0.032], [0.012, -0.060], [0.015, -0.088]]) {
    chrome.addRivetX(-0.0125, 0.0125, py, pz, 0.0024, 10);
  }
  // Stepped steel bolster / index finger guard at blade junction
  metalAccent.addBevelBox(0.024, 0.034, 0.013, 0.004, 0, 0.013, -0.106, 0.24, 0, 0, 0.0018);

  // --- Sculpted CS2 Eagle-Claw Double-Bevel Curved Blade ---
  // In local Karambit space, blade root is at (0, 0.016, -0.105) sweeping toward -Z and down (-Y).
  const bz0 = -0.105, by0 = 0.016;
  const clawContour2D = [
    [bz0, by0 + 0.018],
    ...sampleQuadBezier([bz0, by0 + 0.018], [bz0 - 0.062, by0 + 0.025], [bz0 - 0.108, by0 - 0.004], 10),
    ...sampleQuadBezier([bz0 - 0.108, by0 - 0.004], [bz0 - 0.135, by0 - 0.027], [bz0 - 0.148, by0 - 0.064], 10), // razor talon point
    ...sampleQuadBezier([bz0 - 0.148, by0 - 0.064], [bz0 - 0.106, by0 - 0.033], [bz0 - 0.065, by0 - 0.014], 10), // sweeping concave edge
    ...sampleQuadBezier([bz0 - 0.065, by0 - 0.014], [bz0 - 0.030, by0 - 0.003], [bz0, by0 - 0.008], 8),
  ];
  bladeMat.addExtrude2D(clawContour2D, 0.0044, 0.0017, [], {
    axis: 'x',
    center: [0, 0, 0],
    uvScale: 6.0,
  });

  // Curved fuller groove & spine jimping on blade cheek
  const fullerPath = sampleCubicBezier3D(
    [0, by0 + 0.010, bz0 - 0.014],
    [0, by0 + 0.012, bz0 - 0.048],
    [0, by0 + 0.002, bz0 - 0.082],
    [0, by0 - 0.016, bz0 - 0.108],
    10,
  );
  for (const sx of [-1, 1]) {
    metalAccent.addTube(
      fullerPath.map(([x, y, z]) => [x + sx * 0.0018, y, z]),
      [0.0007, 0.0018],
      8,
      { capStart: true, capEnd: true, uvScale: 8.0 },
    );
  }
  // Thumb jimping ribs on spine base
  for (let i = 0; i < 4; i++) {
    metalAccent.addBevelBox(0.0050, 0.0022, 0.0028, 0.0005, 0, by0 + 0.0205 + i * 0.0004, bz0 - 0.009 - i * 0.0055, 0, 0, 0, 0.0004);
  }

  return exportWeaponGLB({
    id: 'karambit',
    label: 'Karambit Claw Knife',
    nodes: [
      { name: 'KARAMBIT_Root', children: [1, 2, 3] },
      { name: 'Karambit', mesh: 0, translation: [0, -0.002, 0.042] },
      { name: 'Grip', translation: [0, -0.002, -0.005] },
      { name: 'Muzzle', translation: [0, -0.030, -0.250] },
    ],
    meshes: [
      { name: 'KARAMBIT_Body', primitives: kb.toPrimitives() },
    ],
  });
}

function buildCombatKnife() {
  const body = createSlotPool();

  const bladeMat = body.get('Blade_steel_chrome');
  const guardMetal = body.get('Primary_steel_machined');
  const accentMetal = body.get('Accent_steel_machined');
  const gripCheck = body.get('Grip_grip_checkered');
  const gripPoly = body.get('Grip_polymer_mil');

  // --- Tactical Clip-Point Combat Blade (z = -0.058 to -0.275) ---
  // With serrated sawback spine along rear section (z = -0.072 to -0.132)
  const bladeContour2D = [
    [-0.058, 0.013],
    [-0.070, 0.013],
  ];
  // 6 machined spine serration teeth
  for (let i = 0; i < 6; i++) {
    const zStart = -0.072 - i * 0.010;
    bladeContour2D.push([zStart - 0.003, 0.0165]);
    bladeContour2D.push([zStart - 0.006, 0.0125]);
    bladeContour2D.push([zStart - 0.010, 0.0125]);
  }
  bladeContour2D.push(
    [-0.195, 0.0155],
    ...sampleQuadBezier([-0.195, 0.0155], [-0.238, 0.011], [-0.275, -0.001], 8), // aggressive clip swedge to point
    ...sampleQuadBezier([-0.275, -0.001], [-0.232, -0.020], [-0.140, -0.020], 8), // sweeping belly edge
    [-0.076, -0.019],
    [-0.071, -0.014], // sharpening choil
    [-0.058, -0.014],
  );
  bladeMat.addExtrude2D(bladeContour2D, 0.0048, 0.0018, [], {
    axis: 'x',
    center: [0, 0, 0],
    uvScale: 6.0,
  });

  // Recessed twin-sided blood fuller groove
  for (const sx of [-1, 1]) {
    accentMetal.addBevelBox(0.0010, 0.0042, 0.098, 0.0008, sx * 0.0022, 0.0045, -0.142, 0, 0, 0, 0.0006);
  }

  // Heavy chamfered steel crossguard / quillon at z = -0.058
  guardMetal.addLoft([
    MeshBuilder.rectRing(0.020, 0.052, 0.0045, 2, 0, 0.001, -0.063),
    MeshBuilder.rectRing(0.028, 0.058, 0.0055, 2, 0, 0.001, -0.058),
    MeshBuilder.rectRing(0.022, 0.050, 0.0045, 2, 0, 0.001, -0.053),
  ], { capStart: true, capEnd: true, uvScale: 7.0 });

  // Ergonomic contoured oval-section rubberized tactical handle (z = -0.053 to +0.056)
  const gRings = [];
  const gSteps = 14;
  for (let i = 0; i <= gSteps; i++) {
    const t = i / gSteps;
    const z = lerp(-0.053, 0.056, t);
    const swell = Math.sin(t * Math.PI);
    const rib = Math.sin(t * Math.PI * 10) * 0.0010 * swell;
    const rx = 0.0102 + swell * 0.0028 + rib;
    const ry = 0.0142 + swell * 0.0036 + rib;
    gRings.push(MeshBuilder.circleRing(rx, ry, 20, 0, -0.002, z));
  }
  gripCheck.addLoft(gRings, { capStart: true, capEnd: true, uvScale: 7.0 });
  // 4 recessed matte polymer grip bands
  for (let i = 0; i < 4; i++) {
    gripPoly.addLatheZ([[-0.003, 0.0145], [0.003, 0.0145]], 18, 0, -0.002, -0.032 + i * 0.021, { scaleY: 1.32 });
  }

  // Heavy beveled steel skull-crusher pommel with lanyard hole
  accentMetal.addLoft([
    MeshBuilder.rectRing(0.022, 0.030, 0.006, 2, 0, -0.002, 0.055),
    MeshBuilder.rectRing(0.024, 0.032, 0.006, 2, 0, -0.002, 0.064),
    MeshBuilder.rectRing(0.015, 0.020, 0.004, 2, 0, -0.002, 0.072),
  ], { capStart: true, capEnd: true, uvScale: 7.0 });
  body.get('Keep_bolt_chrome').addRivetX(-0.0125, 0.0125, -0.002, 0.064, 0.0032, 10);

  return exportWeaponGLB({
    id: 'knife',
    label: 'Tactical Combat Knife',
    nodes: [
      { name: 'KNIFE_Root', children: [1, 2, 3] },
      { name: 'Body', mesh: 0 },
      { name: 'Grip', translation: [0, -0.002, 0.0] },
      { name: 'Muzzle', translation: [0, 0.0, -0.270] },
    ],
    meshes: [
      { name: 'KNIFE_Body', primitives: body.toPrimitives() },
    ],
  });
}

// ============================================================================
//  8. SPECIAL: zeus (Zeus x27 Tactical Stun Gun)
// ============================================================================

function buildZeus() {
  const body = createSlotPool();
  const charge = createSlotPool();
  const spark = createSlotPool();

  const yellow = body.get('Primary_zeus_yellow');
  const darkPoly = body.get('Grip_polymer_mil');
  const accentPoly = body.get('Accent_polymer_mil');
  const accentSteel = body.get('Accent_steel_machined');
  const brass = body.get('Accent_brass');
  const chrome = body.get('Keep_bolt_chrome');

  // --- Ergonomic Sculpted Yellow Tactical Taser Housing ---
  yellow.addLoft([
    MeshBuilder.rectRing(0.034, 0.044, 0.008, 3, 0, 0.046, -0.158, 0, 0.003),
    MeshBuilder.rectRing(0.041, 0.054, 0.010, 3, 0, 0.048, -0.140, 0, 0.005),
    MeshBuilder.rectRing(0.042, 0.056, 0.010, 3, 0, 0.049, -0.035, 0, 0.005),
    MeshBuilder.rectRing(0.038, 0.050, 0.009, 3, 0, 0.047, 0.024, 0, 0.003),
    MeshBuilder.rectRing(0.032, 0.042, 0.007, 3, 0, 0.046, 0.030, 0, 0.001),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });

  // Matte black lower tactical frame + side rubberized armor stripes
  darkPoly.addLoft([
    MeshBuilder.rectRing(0.032, 0.020, 0.005, 2, 0, 0.018, -0.148),
    MeshBuilder.rectRing(0.037, 0.025, 0.006, 2, 0, 0.018, -0.132),
    MeshBuilder.rectRing(0.037, 0.025, 0.006, 2, 0, 0.018, 0.018),
    MeshBuilder.rectRing(0.033, 0.021, 0.005, 2, 0, 0.018, 0.026),
  ], { capStart: true, capEnd: true, uvScale: 6.0 });

  accentPoly.addBevelBox(0.0435, 0.013, 0.118, 0.003, 0, 0.040, -0.072);
  // Side cooling vent louvers
  for (let i = 0; i < 4; i++) {
    addCrispBox(accentPoly, 0.0445, 0.0035, 0.009, 0, 0.052, -0.128 + i * 0.014);
  }
  // Rear battery/safety module cap + safety switch
  accentSteel.addBevelBox(0.034, 0.042, 0.018, 0.004, 0, 0.046, 0.034);
  accentPoly.addBevelBox(0.006, 0.010, 0.014, 0.0015, -0.020, 0.044, 0.018);

  // Fixed high-visibility iron sights on top of taser housing
  accentPoly.addBevelBox(0.005, 0.008, 0.010, 0.001, 0, 0.079, -0.142);
  accentPoly.addBevelBox(0.018, 0.007, 0.008, 0.001, 0, 0.078, 0.016);

  // Ergonomic pistol grip + trigger guard + yellow safety trigger
  addContouredPistolGrip(body, {
    topY: 0.008,
    botY: -0.098,
    topZ: 0.002,
    tilt: 0.24,
    wBase: 0.032,
    dBase: 0.052,
    fingerGrooves: 2,
    frameSlot: 'Grip_polymer_mil',
    panelSlot: 'Grip_grip_checkered',
    beaverTail: true,
  });
  addTriggerAssembly(body, {
    guardSlot: 'Grip_polymer_mil',
    triggerSlot: 'Primary_zeus_yellow',
    topY: 0.012,
    botY: -0.029,
    frontZ: -0.078,
    rearZ: -0.020,
    width: 0.011,
    hookedFront: true,
  });

  // Front high-voltage cartridge bay + twin brass collars + tapered stainless probe electrodes
  accentPoly.addLoft([
    MeshBuilder.rectRing(0.036, 0.044, 0.005, 2, 0, 0.046, -0.156),
    MeshBuilder.rectRing(0.038, 0.047, 0.005, 2, 0, 0.046, -0.194),
    MeshBuilder.rectRing(0.034, 0.042, 0.004, 2, 0, 0.046, -0.200),
  ], { capStart: true, capEnd: true, uvScale: 6.0 });

  for (const sx of [-1, 1]) {
    // Turned brass high-voltage insulator collar
    brass.addLatheZ([
      [-0.196, 0.0062],
      [-0.201, 0.0066],
      [-0.205, 0.0056],
      [-0.210, 0.0052],
    ], 16, sx * 0.0115, 0.048, 0);
    // Tapered stainless steel electrode prong
    chrome.addLatheZ([
      [-0.209, 0.0032],
      [-0.228, 0.0024],
      [-0.236, 0.0012],
    ], 14, sx * 0.0115, 0.048, 0);
  }

  // --- Charge Node: Glowing Cyan Segmented LED Bars (Keep_zeus_glow) ---
  const chGlow = charge.get('Keep_zeus_glow');
  for (let i = 0; i < 3; i++) {
    chGlow.addBevelBox(0.014, 0.0055, 0.014, 0.0014, 0, 0.0785, -0.062 + i * 0.018, 0, 0, 0, 0.0008);
  }
  for (const sx of [-1, 1]) {
    chGlow.addBevelBox(0.0038, 0.0085, 0.040, 0.0014, sx * 0.0218, 0.056, -0.045, 0, 0, 0, 0.0008);
  }

  // --- Spark Node (child of Charge, centered at [0, 0.048, -0.228]) ---
  // Jagged electric arc bridging the two electrodes along local X in [-0.0115, +0.0115]
  const spGlow = spark.get('Keep_zeus_glow');
  const mainArc = [
    [-0.0115, 0.0, 0.0],
    [-0.0068, 0.0028, 0.0012],
    [-0.0020, -0.0022, -0.0010],
    [0.0028, 0.0030, 0.0008],
    [0.0072, -0.0018, -0.0010],
    [0.0115, 0.0, 0.0],
  ];
  const subArc = [
    [-0.0110, 0.0005, 0.0],
    [-0.0050, -0.0025, 0.0014],
    [0.0010, 0.0015, -0.0014],
    [0.0065, 0.0026, 0.0010],
    [0.0110, -0.0004, 0.0],
  ];
  spGlow.addTube(mainArc, (t) => 0.0013 + Math.sin(t * Math.PI) * 0.0008, 8, { capStart: true, capEnd: true });
  spGlow.addTube(subArc, 0.0009, 6, { capStart: true, capEnd: true });

  return exportWeaponGLB({
    id: 'zeus',
    label: 'Zeus x27 Stun Gun',
    nodes: [
      { name: 'ZEUS_Root', children: [1, 2, 4, 5, 6, 7] },
      { name: 'Body', mesh: 0 },
      { name: 'Charge', mesh: 1, translation: [0, 0, 0], children: [3] },
      { name: 'Spark', mesh: 2, translation: [0, 0.048, -0.228] },
      { name: 'Muzzle', translation: [0, 0.048, -0.235] },
      { name: 'Eject', translation: [0, 0.048, -0.180] },
      { name: 'Grip', translation: [0, -0.048, 0.020] },
      { name: 'Guard', translation: [-0.012, -0.062, 0.020] },
    ],
    meshes: [
      { name: 'ZEUS_Body', primitives: body.toPrimitives() },
      { name: 'ZEUS_Charge', primitives: charge.toPrimitives() },
      { name: 'ZEUS_Spark', primitives: spark.toPrimitives() },
    ],
  });
}

// ============================================================================
//  9-13. GRENADES: he, flash, smoke, decoy, molotov
// ============================================================================

/**
 * Detailed M213-style fuze head, striker hinge, and curved safety spoon lever.
 */
function addGrenadeFuzeAndSpoon(pool, cfg = {}) {
  const {
    neckY = 0.042,
    spoonOuterX = 0.032,
    spoonBotY = -0.022,
    spoonSlot = 'Accent_steel_machined',
    fuzeSlot = 'Accent_steel_stamped',
  } = cfg;
  const fuze = pool.get(fuzeSlot);
  const spoon = pool.get(spoonSlot);

  // Hex threaded fuze bushing + striker head
  fuze.addLatheY([
    [neckY - 0.004, 0.0135],
    [neckY + 0.004, 0.0135],
    [neckY + 0.006, 0.0110],
    [neckY + 0.018, 0.0112],
    [neckY + 0.022, 0.0096],
  ], 12, 0, 0, 0, { sharpRings: true });
  // Striker hinge lug + safety pin tunnel boss
  fuze.addBevelBox(0.024, 0.012, 0.015, 0.002, 0.002, 0.059, 0, 0, 0, 0, 0.0012);
  fuze.addRivetX(-0.011, 0.014, 0.058, 0, 0.0032, 10);

  // Contoured curved safety spoon lever hugging right side
  const spoonPath = [
    [-0.004, 0.065, 0],
    [0.010, 0.064, 0],
    [0.021, 0.056, 0],
    [spoonOuterX, 0.036, 0],
    [spoonOuterX + 0.003, 0.008, 0],
    [spoonOuterX - 0.002, spoonBotY, 0],
  ];
  // Build flat curved spoon strap via lofted rectangular rings along spoonPath
  const rings = [];
  for (let i = 0; i < spoonPath.length; i++) {
    const p = spoonPath[i];
    const pPrev = spoonPath[Math.max(0, i - 1)];
    const pNext = spoonPath[Math.min(spoonPath.length - 1, i + 1)];
    const tx = pNext[0] - pPrev[0], ty = pNext[1] - pPrev[1];
    const tL = Math.hypot(tx, ty) || 1;
    // Normal in XY plane pointing outward right
    const nx = ty / tL, ny = -tx / tL;
    const halfTh = 0.0018;
    const halfW = i === 0 ? 0.0068 : i === spoonPath.length - 1 ? 0.0052 : 0.0065;
    rings.push([
      [p[0] + nx * halfTh, p[1] + ny * halfTh, -halfW],
      [p[0] + nx * halfTh, p[1] + ny * halfTh, halfW],
      [p[0] - nx * halfTh, p[1] - ny * halfTh, halfW],
      [p[0] - nx * halfTh, p[1] - ny * halfTh, -halfW],
    ]);
  }
  spoon.addLoft(rings, { capStart: true, capEnd: true, uvScale: 8.0, sharpRings: true });
}

/**
 * Exact Pin node geometry (centered at local [0, 0, 0]; node placed at [-0.018, 0.058, 0]).
 */
function buildGrenadePinPool() {
  const pin = createSlotPool();
  const chrome = pin.get('Keep_bolt_chrome');
  // Pull-ring torus centered at local (0, 0, 0) in YZ plane (matches models.js line 667)
  addTorus(chrome, 0.012, 0.0022, 22, 10, { plane: 'yz', cx: 0, cy: 0, cz: 0, uvScale: 2.0 });
  // Ring retainer eyelet + split cotter pin shaft extending toward +X into fuze head
  chrome.addCylAxis([0.004, 0, 0.011], [0.008, 0, 0.003], 0.0022, 0.0022, 8);
  chrome.addCylAxis([0.006, 0, 0], [0.030, 0, 0], 0.0019, 0.0017, 10);
  chrome.addCylAxis([0.028, 0, 0], [0.032, 0.003, 0.002], 0.0014, 0.0012, 8);
  return pin;
}

function buildHEGrenade() {
  const body = createSlotPool();
  const pin = buildGrenadePinPool();

  const heBody = body.get('Primary_he_green');
  const brass = body.get('Accent_brass');
  const darkMetal = body.get('Accent_steel_stamped');

  // --- Sculpted Cast-Iron Fragmentation Body with True 3D Waffle Grooves ---
  const segsU = 28;
  const segsV = 18;
  const rings = [];
  for (let v = 0; v <= segsV; v++) {
    const phi = lerp(0.08, Math.PI - 0.08, v / segsV);
    const sp = Math.sin(phi), cp = Math.cos(phi);
    const y = cp * 0.039;
    // Horizontal fragmentation channels (5 crisp bands across mid body)
    const bandMask = Math.pow(sp, 1.3);
    const hGroove = Math.pow(Math.abs(Math.sin(phi * 5.0)), 0.35);
    const ring = [];
    for (let u = 0; u < segsU; u++) {
      const theta = (u / segsU) * Math.PI * 2;
      // 10 vertical fragmentation flutes
      const vGroove = Math.pow(Math.abs(Math.sin(theta * 5.0)), 0.35);
      const waffle = 1.0 - bandMask * (1.0 - hGroove * vGroove) * 0.075;
      const rad = 0.0332 * sp * waffle;
      ring.push([Math.cos(theta) * rad, y, Math.sin(theta) * rad]);
    }
    rings.push(ring);
  }
  heBody.addLoft(rings, { capStart: true, capEnd: true, uvScale: 5.5 });

  // Yellow/brass high-explosive ordnance band on upper shoulder
  brass.addLatheY([
    [0.0255, 0.0246],
    [0.0285, 0.0226],
    [0.0310, 0.0204],
  ], 24, 0, 0, 0);
  // Bottom steel base plug
  darkMetal.addLatheY([[-0.0385, 0.008], [-0.0410, 0.0065]], 12, 0, 0, 0);

  // Fuze assembly + contoured safety spoon
  addGrenadeFuzeAndSpoon(body, { neckY: 0.039, spoonOuterX: 0.035, spoonBotY: -0.020 });

  return exportWeaponGLB({
    id: 'he',
    label: 'M67 HE Fragmentation Grenade',
    nodes: [
      { name: 'HE_Root', children: [1, 2, 3] },
      { name: 'Body', mesh: 0 },
      { name: 'Pin', mesh: 1, translation: [-0.018, 0.058, 0] },
      { name: 'Grip', translation: [0, 0, 0] },
    ],
    meshes: [
      { name: 'HE_Body', primitives: body.toPrimitives() },
      { name: 'HE_Pin', primitives: pin.toPrimitives() },
    ],
  });
}

function buildFlashbang() {
  const body = createSlotPool();
  const pin = buildGrenadePinPool();

  const shell = body.get('Primary_flash_grey');
  const endcap = body.get('Accent_steel_machined');
  const band = body.get('Accent_polymer_mil');
  const bezel = body.get('Accent_steel_stamped');

  // --- M84 Ported Metallic Stun Canister ---
  shell.addLatheY([
    [-0.046, 0.0252],
    [-0.042, 0.0262],
    [0.042, 0.0262],
    [0.046, 0.0252],
  ], 24, 0, 0, 0, { uvScale: 5.0 });

  // Hexagonal machined top & bottom heavy steel stun caps
  endcap.addLatheY([
    [-0.052, 0.021],
    [-0.050, 0.0272],
    [-0.043, 0.0272],
    [-0.041, 0.0256],
  ], 12, 0, 0, 0, { sharpRings: true });
  endcap.addLatheY([
    [0.041, 0.0256],
    [0.043, 0.0272],
    [0.050, 0.0272],
    [0.052, 0.021],
  ], 12, 0, 0, 0, { sharpRings: true });

  // Matte black upper identification band
  band.addLatheY([[0.019, 0.0268], [0.031, 0.0268]], 24, 0, 0, 0);

  // Two circumferential rings of 8 circular recessed flash emission ports
  for (const py of [0.0355, -0.0335]) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      bezel.addCylAxis(
        [ca * 0.024, py, sa * 0.024],
        [ca * 0.0274, py, sa * 0.0274],
        0.0046, 0.0044, 10,
      );
      band.addCylAxis(
        [ca * 0.0268, py, sa * 0.0268],
        [ca * 0.0278, py, sa * 0.0278],
        0.0031, 0.0031, 10,
      );
    }
  }

  // Fuze assembly + contoured safety spoon
  addGrenadeFuzeAndSpoon(body, { neckY: 0.049, spoonOuterX: 0.031, spoonBotY: -0.024 });

  return exportWeaponGLB({
    id: 'flash',
    label: 'M84 Flashbang Stun Grenade',
    nodes: [
      { name: 'FLASH_Root', children: [1, 2, 3] },
      { name: 'Body', mesh: 0 },
      { name: 'Pin', mesh: 1, translation: [-0.018, 0.058, 0] },
      { name: 'Grip', translation: [0, 0, 0] },
    ],
    meshes: [
      { name: 'FLASH_Body', primitives: body.toPrimitives() },
      { name: 'FLASH_Pin', primitives: pin.toPrimitives() },
    ],
  });
}

function buildSmokeGrenade() {
  const body = createSlotPool();
  const pin = buildGrenadePinPool();

  const canister = body.get('Primary_smoke_grey');
  const darkBand = body.get('Accent_polymer_mil');
  const steelAcc = body.get('Accent_steel_machined');

  // --- M18 Crimped Cylindrical Tactical Smoke Canister ---
  canister.addLatheY([
    [-0.051, 0.0225],
    [-0.050, 0.0272], // rolled bottom crimp bead
    [-0.046, 0.0260],
    [-0.012, 0.0262],
    [-0.010, 0.0269], // mid reinforcement swage rib
    [-0.008, 0.0262],
    [0.018, 0.0262],
    [0.020, 0.0269],  // upper reinforcement swage rib
    [0.022, 0.0262],
    [0.046, 0.0260],
    [0.050, 0.0272],  // rolled top crimp bead
    [0.051, 0.0225],
  ], 26, 0, 0, 0, { uvScale: 5.0 });

  // Lower dark identification band + upper metallic stencil band
  darkBand.addLatheY([[-0.026, 0.0268], [-0.014, 0.0268]], 26, 0, 0, 0);
  steelAcc.addLatheY([[0.025, 0.0267], [0.032, 0.0267]], 26, 0, 0, 0);

  // 4 top smoke-emission vent holes around fuze base
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    darkBand.addCylAxis(
      [Math.cos(a) * 0.0165, 0.049, Math.sin(a) * 0.0165],
      [Math.cos(a) * 0.0165, 0.0522, Math.sin(a) * 0.0165],
      0.0036, 0.0036, 10,
    );
  }

  // Fuze assembly + contoured safety spoon
  addGrenadeFuzeAndSpoon(body, { neckY: 0.049, spoonOuterX: 0.032, spoonBotY: -0.025 });

  return exportWeaponGLB({
    id: 'smoke',
    label: 'M18 Tactical Smoke Grenade',
    nodes: [
      { name: 'SMOKE_Root', children: [1, 2, 3] },
      { name: 'Body', mesh: 0 },
      { name: 'Pin', mesh: 1, translation: [-0.018, 0.058, 0] },
      { name: 'Grip', translation: [0, 0, 0] },
    ],
    meshes: [
      { name: 'SMOKE_Body', primitives: body.toPrimitives() },
      { name: 'SMOKE_Pin', primitives: pin.toPrimitives() },
    ],
  });
}

function buildDecoyGrenade() {
  const body = createSlotPool();
  const pin = buildGrenadePinPool();

  const shell = body.get('Primary_polymer_mil');
  const redBand = body.get('Accent_red_shell');
  const steelCap = body.get('Accent_steel_machined');

  // --- Compact Matte-Black Ribbed Acoustic Decoy Canister ---
  shell.addLatheY([
    [-0.044, 0.0240],
    [-0.032, 0.0244],
    [-0.030, 0.0235],
    [-0.028, 0.0244],
    [0.002, 0.0244],
    [0.004, 0.0235],
    [0.006, 0.0244],
    [0.044, 0.0240],
  ], 24, 0, 0, 0, { uvScale: 5.5 });

  // Dual iconic crimson-red decoy identification bands
  redBand.addLatheY([[0.006, 0.0252], [0.022, 0.0252]], 24, 0, 0, 0);
  redBand.addLatheY([[-0.024, 0.0250], [-0.016, 0.0250]], 24, 0, 0, 0);

  // Chamfered alloy acoustic emitter endcaps (top & bottom)
  steelCap.addLatheY([
    [0.043, 0.0244],
    [0.047, 0.0244],
    [0.053, 0.0205],
  ], 20, 0, 0, 0);
  steelCap.addLatheY([
    [-0.053, 0.0205],
    [-0.047, 0.0244],
    [-0.043, 0.0244],
  ], 20, 0, 0, 0);
  // Radial acoustic emitter ribs around lower housing
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addCrispBox(
      steelCap, 0.0032, 0.014, 0.0032,
      Math.cos(a) * 0.0244, -0.004, Math.sin(a) * 0.0244,
      0, -a, 0,
    );
  }

  // Fuze assembly + contoured safety spoon
  addGrenadeFuzeAndSpoon(body, { neckY: 0.049, spoonOuterX: 0.030, spoonBotY: -0.022 });

  return exportWeaponGLB({
    id: 'decoy',
    label: 'Acoustic Decoy Grenade',
    nodes: [
      { name: 'DECOY_Root', children: [1, 2, 3] },
      { name: 'Body', mesh: 0 },
      { name: 'Pin', mesh: 1, translation: [-0.018, 0.058, 0] },
      { name: 'Grip', translation: [0, 0, 0] },
    ],
    meshes: [
      { name: 'DECOY_Body', primitives: body.toPrimitives() },
      { name: 'DECOY_Pin', primitives: pin.toPrimitives() },
    ],
  });
}

function buildMolotov() {
  const body = createSlotPool();
  const flamePool = createSlotPool();

  const glass = body.get('Keep_moly_glass');
  const liquid = body.get('Keep_moly_liquid');
  const cloth = body.get('Keep_moly_cloth');

  // --- Sculpted Amber/Olive Glass Bottle (exact proportions matching models.js lines 671-676) ---
  glass.addLatheY([
    [-0.060, 0.024], // punt edge
    [-0.058, 0.0315],
    [-0.052, 0.0328],
    [-0.048, 0.0322],
    [0.042, 0.0322],
    [0.048, 0.0326], // embossed shoulder ridge
    [0.055, 0.0305],
    [0.066, 0.0245],
    [0.078, 0.0172],
    [0.088, 0.0136],
    [0.124, 0.0124],
    [0.128, 0.0146], // beaded bottle lip
    [0.132, 0.0142],
    [0.133, 0.0110],
  ], 24, 0, 0, 0, { uvScale: 4.5 });

  // --- Internal Amber Fuel Liquid Volume ---
  liquid.addLatheY([
    [-0.054, 0.0260],
    [-0.048, 0.0282],
    [0.030, 0.0282],
    [0.034, 0.0265],
    [0.036, 0.0180], // meniscus dome
  ], 20, 0, 0, 0, { uvScale: 4.0 });

  // --- Oiled Knotted Cloth Rag & Ignition Wick Tail ---
  // Stuffed collar wrap hugging neck (y = 0.092..0.134)
  cloth.addLatheY([
    [0.092, 0.0145],
    [0.098, 0.0178],
    [0.107, 0.0162],
    [0.116, 0.0185],
    [0.126, 0.0168],
    [0.134, 0.0140],
  ], 18, 0, 0, 0, { uvScale: 8.0 });

  // Draped side rag fold hanging down neck shoulder
  const drapePath = sampleCubicBezier3D(
    [0.011, 0.126, 0.003],
    [0.021, 0.114, 0.008],
    [0.025, 0.092, 0.010],
    [0.022, 0.072, 0.008],
    10,
  );
  cloth.addTube(drapePath, (t) => [lerp(0.0085, 0.005, t), lerp(0.0042, 0.0022, t)], 10, { capStart: true, capEnd: true });

  // Main charred wick rising organically from bottle mouth to Flame node [0.012, 0.164, -0.007]
  const wickPath = sampleCubicBezier3D(
    [0.0, 0.126, 0.0],
    [0.004, 0.140, -0.002],
    [0.009, 0.153, -0.005],
    [0.012, 0.166, -0.007],
    10,
  );
  cloth.addTube(wickPath, (t) => [lerp(0.010, 0.0052, t), lerp(0.0085, 0.0042, t)], 10, { capStart: true, capEnd: true });

  // --- Flame Node (at exact [0.012, 0.164, -0.007]): Sculpted Multi-Tongue Flame ---
  const fl = flamePool.get('Keep_moly_flame');
  const buildTongue = (pts, maxR, segs = 12) => {
    fl.addTube(pts, (t) => {
      // Teardrop bulb at base tapering smoothly to whip tip
      const bulb = Math.sin(Math.pow(t, 0.62) * Math.PI);
      return Math.max(0.0007, maxR * bulb);
    }, segs, { capStart: true, capEnd: true, uvScale: 6.0 });
  };
  // Tall central flame tongue
  buildTongue(sampleCubicBezier3D(
    [0.0, -0.003, 0.0],
    [-0.003, 0.014, -0.002],
    [0.004, 0.032, 0.001],
    [-0.002, 0.050, -0.002],
    10,
  ), 0.0145, 12);
  // Secondary side lick
  buildTongue(sampleCubicBezier3D(
    [0.003, 0.001, 0.001],
    [0.010, 0.013, 0.003],
    [0.007, 0.025, 0.001],
    [0.012, 0.037, -0.001],
    8,
  ), 0.0092, 10);
  // Opposite wisp tongue
  buildTongue(sampleCubicBezier3D(
    [-0.003, 0.002, -0.002],
    [-0.009, 0.011, -0.004],
    [-0.006, 0.022, -0.002],
    [-0.008, 0.031, 0.001],
    8,
  ), 0.0075, 10);

  return exportWeaponGLB({
    id: 'molotov',
    label: 'Molotov Cocktail',
    nodes: [
      { name: 'MOLOTOV_Root', children: [1, 2, 3, 4] },
      { name: 'Body', mesh: 0 },
      { name: 'Flame', mesh: 1, translation: [0.012, 0.164, -0.007] },
      { name: 'Grip', translation: [0, -0.010, 0] },
      { name: 'Muzzle', translation: [0, 0.190, 0] },
    ],
    meshes: [
      { name: 'MOLOTOV_Body', primitives: body.toPrimitives() },
      { name: 'MOLOTOV_Flame', primitives: flamePool.toPrimitives() },
    ],
  });
}

// ============================================================================
//  14. OBJECTIVE: c4 (C4 Explosive Charge)
// ============================================================================

function buildC4() {
  const body = createSlotPool();

  const olive = body.get('Primary_olive');
  const clay = body.get('Primary_clay');
  const strap = body.get('Grip_polymer_mil');
  const housing = body.get('Accent_polymer_mil');
  const keyMat = body.get('Primary_flash_grey');
  const steel = body.get('Accent_steel_machined');
  const brass = body.get('Accent_brass');
  const screen = body.get('Keep_c4_screen');
  const ledRed = body.get('Keep_tritium_red');
  const wireRed = body.get('Keep_wire_red');
  const wireBlue = body.get('Keep_wire_blue');
  const chrome = body.get('Keep_bolt_chrome');

  // --- Olive Tactical Canvas Carrier Base Pouch ---
  olive.addLoft([
    MeshBuilder.rectRing(0.174, 0.040, 0.008, 3, 0, 0, -0.062),
    MeshBuilder.rectRing(0.184, 0.050, 0.009, 3, 0, 0, -0.052),
    MeshBuilder.rectRing(0.184, 0.050, 0.009, 3, 0, 0, 0.052),
    MeshBuilder.rectRing(0.174, 0.040, 0.008, 3, 0, 0, 0.062),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });

  // --- 3 Molded Composition-4 Explosive Clay Blocks ---
  for (let i = 0; i < 3; i++) {
    const bx = -0.060 + i * 0.060;
    clay.addLoft([
      MeshBuilder.rectRing(0.050, 0.030, 0.007, 3, bx, 0.040, -0.055),
      MeshBuilder.rectRing(0.055, 0.036, 0.008, 3, bx, 0.040, -0.046),
      MeshBuilder.rectRing(0.055, 0.036, 0.008, 3, bx, 0.040, 0.046),
      MeshBuilder.rectRing(0.050, 0.030, 0.007, 3, bx, 0.040, 0.055),
    ], { capStart: true, capEnd: true, uvScale: 6.0 });
  }

  // --- Heavy Tactical Nylon Strapping & Steel Tension Buckles ---
  for (const sx of [-0.058, 0.058]) {
    // Full loop strap around base + clay brick
    strap.addBevelBox(0.018, 0.0045, 0.128, 0.001, sx, 0.0595, 0, 0, 0, 0, 0.0008);
    strap.addBevelBox(0.018, 0.0045, 0.128, 0.001, sx, -0.0265, 0, 0, 0, 0, 0.0008);
    for (const sz of [-0.0625, 0.0625]) {
      strap.addBevelBox(0.018, 0.088, 0.0045, 0.001, sx, 0.0165, sz, 0, 0, 0, 0.0008);
    }
    // Steel tension buckle on top front of strap
    steel.addBevelBox(0.022, 0.0075, 0.014, 0.0015, sx, 0.062, 0.036, 0, 0, 0, 0.0008);
  }
  // Transverse retention belt tying all 3 blocks together
  strap.addBevelBox(0.188, 0.016, 0.016, 0.002, 0, 0.038, 0, 0, 0, 0, 0.001);

  // --- Armored Digital Keypad / Timer Module ---
  housing.addLoft([
    MeshBuilder.rectRingY(0.076, 0.082, 0.006, 2, 0, 0.058, 0),
    MeshBuilder.rectRingY(0.074, 0.080, 0.006, 2, 0, 0.078, 0),
    MeshBuilder.rectRingY(0.068, 0.074, 0.005, 2, 0, 0.082, 0),
  ], { capStart: true, capEnd: true, uvScale: 6.5 });

  // Protective raised screen bezel & corner screws
  steel.addBevelBox(0.050, 0.004, 0.024, 0.0015, 0, 0.0825, -0.026, 0, 0, 0, 0.0006);
  for (const [cx, cz] of [[-0.030, -0.033], [0.030, -0.033], [-0.030, 0.033], [0.030, 0.033]]) {
    chrome.addCylAxis([cx, 0.081, cz], [cx, 0.084, cz], 0.0022, 0.0022, 8);
  }

  // Glowing green backlit LCD screen (Keep_c4_screen) + armed red status LED
  screen.addBevelBox(0.044, 0.0038, 0.018, 0.001, 0, 0.0836, -0.026, 0, 0, 0, 0.0005);
  ledRed.addSphere(0.0285, 0.0835, -0.020, 0.0022, 0.0022, 0.0022, 10, 6);

  // 12 sculpted tactile rubber keypad buttons (3 cols x 4 rows)
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 4; row++) {
      addCrispBox(
        keyMat, 0.0125, 0.0055, 0.0095,
        -0.019 + col * 0.019, 0.0835, -0.008 + row * 0.0135,
      );
    }
  }

  // --- Curved 3D Red & Blue Detonator Wires + Turned Brass Blasting Caps ---
  const redWirePath = sampleCubicBezier3D(
    [0.036, 0.072, -0.016],
    [0.058, 0.078, -0.024],
    [0.074, 0.068, -0.018],
    [0.066, 0.056, -0.012],
    14,
  );
  const redLoopPath = sampleCubicBezier3D(
    [0.066, 0.056, -0.012],
    [0.092, 0.048, -0.035],
    [0.092, 0.026, 0.032],
    [0.072, 0.038, 0.050],
    16,
  );
  wireRed.addTube(redWirePath, 0.0028, 10, { capStart: true, capEnd: true });
  wireRed.addTube(redLoopPath, 0.0026, 10, { capStart: true, capEnd: true });

  const blueWirePath = sampleCubicBezier3D(
    [0.036, 0.070, 0.014],
    [0.058, 0.074, 0.024],
    [0.078, 0.064, 0.020],
    [0.066, 0.056, 0.016],
    14,
  );
  const blueLoopPath = sampleCubicBezier3D(
    [0.066, 0.056, 0.016],
    [0.088, 0.036, 0.046],
    [0.086, 0.020, -0.036],
    [0.074, 0.032, -0.048],
    16,
  );
  wireBlue.addTube(blueWirePath, 0.0028, 10, { capStart: true, capEnd: true });
  wireBlue.addTube(blueLoopPath, 0.0026, 10, { capStart: true, capEnd: true });

  // Twin brass blasting cap crimps embedded in right C4 block
  for (const cz of [-0.012, 0.016]) {
    brass.addLatheY([
      [0.050, 0.0044],
      [0.062, 0.0044],
      [0.064, 0.0036],
    ], 12, 0.066, 0, cz);
  }

  return exportWeaponGLB({
    id: 'c4',
    label: 'C4 Explosive Charge',
    nodes: [
      { name: 'C4_Root', children: [1, 2] },
      { name: 'Body', mesh: 0 },
      { name: 'Grip', translation: [0, -0.030, 0.040] },
    ],
    meshes: [
      { name: 'C4_Body', primitives: body.toPrimitives() },
    ],
  });
}

// ============================================================================
//  Export & Self-Check Runner
// ============================================================================

function exportWeaponGLB({ id, label, nodes, meshes }) {
  const outPath = path.join(OUT_DIR, `${id}.glb`);
  const res = writeGLB({
    outPath,
    nodes,
    meshes,
    sceneNodes: [0],
    sceneName: `Sandstorm_${id.toUpperCase()}`,
    generator: 'Sandstorm v4.0 Aux Weapons Builder',
    extras: {
      sandstormWeaponId: id,
      weaponLabel: label,
      rigContract: 'sandstorm-weapon-v4',
      muzzleAxis: '-Z',
      units: 'meters',
    },
  });
  const check = validateGLB(outPath);
  if (!check.ok) {
    throw new Error(`GLB validation failed for ${id}: ${check.errors.join('; ')}`);
  }
  return { id, label, ...res, bounds: check.bounds };
}

export const AUX_WEAPON_BUILDERS = [
  ['deagle', buildDeagle],
  ['usp', buildUSP],
  ['p250', buildP250],
  ['glock', buildGlock],
  ['butterfly', buildButterfly],
  ['karambit', buildKarambit],
  ['knife', buildCombatKnife],
  ['zeus', buildZeus],
  ['he', buildHEGrenade],
  ['flash', buildFlashbang],
  ['smoke', buildSmokeGrenade],
  ['molotov', buildMolotov],
  ['decoy', buildDecoyGrenade],
  ['c4', buildC4],
];

export function buildAllAuxWeapons() {
  const results = [];
  let totalBytes = 0;
  let totalTris = 0;
  for (const [id, fn] of AUX_WEAPON_BUILDERS) {
    const r = fn();
    results.push(r);
    totalBytes += r.byteLength;
    totalTris += r.triangles;
    console.log(
      `  [AUX] ${id.padEnd(10)} ${String(r.triangles).padStart(5)} tris  ${String(r.vertices).padStart(5)} verts  ${(r.byteLength / 1024).toFixed(1).padStart(6)} KB  mats:${r.materials}  nodes:[${r.nodes.join(',')}]`,
    );
  }
  console.log(
    `Built ${results.length} aux weapon GLBs: ${totalTris.toLocaleString()} tris total, ${(totalBytes / 1024).toFixed(1)} KB (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)`,
  );
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  buildAllAuxWeapons();
}
