#!/usr/bin/env node
/**
 * scripts/weapons/build-main-weapons.mjs
 *
 * Generates all 13 primary long-gun .glb assets for Sandstorm v4.0 in CS2 hardcore
 * realistic military style using the shared lean 5-zone material slot contract:
 *   Rifles   (7): ak47, m4a4, m4a1s, aug, sg553, galil, famas
 *   Snipers  (2): awp, ssg08
 *   SMGs     (2): p90, mp9
 *   Shotguns (2): nova, xm1014
 *
 * Coordinate contract:
 *   Right-handed, 1 unit = 1m, grip origin matching public/sandstorm/js/models.js,
 *   muzzle pointing -Z, +Y up.
 * Named rig nodes:
 *   Body, Mag (magazine-fed guns), Bolt, Pump (nova only), Muzzle, Eject, Grip, Guard.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MeshBuilder,
  createSlotPool,
  writeGLB,
  validateGLB,
  lerp,
  clamp,
} from '../lib/glb-builder.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(REPO_ROOT, 'public', 'sandstorm', 'assets', 'models', 'weapons');

export const MAIN_WEAPON_IDS = [
  'ak47', 'm4a4', 'm4a1s', 'aug', 'sg553', 'galil', 'famas',
  'awp', 'ssg08', 'p90', 'mp9', 'nova', 'xm1014',
];

// ============================================================================
//  Shared High-Precision Mechanical Sub-Assembly Helpers
// ============================================================================

/**
 * Crisp 8-corner machined chamfered box (ideal for Picatinny rail lugs, vent slots,
 * sight posts, tritium dots & small mechanical tabs without rounded-pill vertex bloat).
 */
function addCrispBox(builder, w, h, d, r, cx, cy, cz, rx = 0, ry = 0, rz = 0) {
  const hz = d * 0.5;
  const rawRings = [
    MeshBuilder.rectRing(w, h, Math.min(r, w * 0.3, h * 0.3), 1, 0, 0, -hz),
    MeshBuilder.rectRing(w, h, Math.min(r, w * 0.3, h * 0.3), 1, 0, 0, hz),
  ];
  const rotRings = rawRings.map((ring) =>
    MeshBuilder.transformRing(ring, { tx: cx, ty: cy, tz: cz, rx, ry, rz }),
  );
  builder.addLoft(rotRings, { capStart: true, capEnd: true, uvScale: 6.5 });
}

/**
 * Machined Picatinny (MIL-STD-1913) rail with dovetail base and crisp cross-slots.
 */
function addPicatinnyRail(builder, zStart, zEnd, yBase, width = 0.022, toothCount = 10, height = 0.0085) {
  const zMin = Math.min(zStart, zEnd);
  const zMax = Math.max(zStart, zEnd);
  const len = zMax - zMin;
  // Tapered dovetail spine
  const railRings = [
    MeshBuilder.rectRing(width * 0.78, height * 0.55, 0.0012, 1, 0, yBase + height * 0.25, zMax),
    MeshBuilder.rectRing(width * 0.78, height * 0.55, 0.0012, 1, 0, yBase + height * 0.25, zMin),
  ];
  builder.addLoft(railRings, { capStart: true, capEnd: true, uvScale: 8.0 });
  // Individual cross-slot recoil lugs (crisp CNC-machined profile)
  const step = len / Math.max(1, toothCount);
  const toothD = step * 0.58;
  for (let i = 0; i < toothCount; i++) {
    const zc = zMin + (i + 0.5) * step;
    addCrispBox(builder, width, height * 0.52, toothD, 0.0008, 0, yBase + height * 0.72, zc);
  }
}

/**
 * Contoured ergonomic pistol grip with slight swell, beaver-tail neck & baseplate.
 */
function addContouredGrip(gripBuilder, ferruleBuilder, opts = {}) {
  const {
    yTop = 0.002,
    yBot = -0.098,
    zTop = -0.014,
    zBot = 0.014,
    w = 0.030,
    d = 0.045,
    fingerGrooves = true,
    steps = 8,
    segs = 14,
  } = opts;
  const rings = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = lerp(yTop, yBot, t);
    const palmSwell = Math.sin(t * Math.PI) * 0.0045;
    const groove = fingerGrooves && t > 0.18 && t < 0.85
      ? Math.sin((t - 0.18) * Math.PI * 6) * 0.0018
      : 0;
    const z = lerp(zTop, zBot, t) + palmSwell;
    const wi = w + palmSwell * 0.9;
    const di = d + (t > 0.76 ? (t - 0.76) * 0.022 : 0);
    const ring = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const frontPush = sa < 0 ? groove * (-sa) : 0;
      ring.push([ca * (wi * 0.5), y, z + sa * (di * 0.5) + frontPush]);
    }
    rings.push(ring);
  }
  gripBuilder.addLoft(rings, { capStart: true, capEnd: true, uvScale: 7.2 });
  if (ferruleBuilder) {
    ferruleBuilder.addBevelBox(w + 0.003, 0.008, d + 0.004, 0.004, 0, yTop - 0.001, zTop);
    ferruleBuilder.addBevelBox(w + 0.002, 0.006, d + 0.008, 0.003, 0, yBot - 0.002, zBot + 0.002, 0.24);
  }
}

/**
 * Trigger guard loop + sculpted curved trigger.
 */
function addTriggerGroup(guardBuilder, triggerBuilder, zFront, zRear, yTop, yBot, w = 0.011) {
  guardBuilder.addBevelBox(w, Math.abs(yTop - yBot), 0.005, 0.0012, 0, (yTop + yBot) * 0.5, zFront, -0.14);
  guardBuilder.addBevelBox(w, 0.005, Math.abs(zRear - zFront), 0.0015, 0, yBot, (zFront + zRear) * 0.5);
  guardBuilder.addBevelBox(w + 0.002, Math.abs(yTop - yBot) * 0.7, 0.007, 0.0015, 0, yBot + Math.abs(yTop - yBot) * 0.32, zRear, 0.25);
  // Sculpted curved match trigger via 2D extrusion
  const tz = (zFront + zRear) * 0.5 - 0.002;
  const triggerPts = [
    [tz + 0.004, yTop - 0.002],
    [tz - 0.003, yTop - 0.002],
    [tz - 0.006, lerp(yTop, yBot, 0.48)],
    [tz - 0.001, lerp(yTop, yBot, 0.80)],
    [tz + 0.005, lerp(yTop, yBot, 0.78)],
    [tz + 0.001, lerp(yTop, yBot, 0.45)],
  ];
  triggerBuilder.addExtrude2D(triggerPts, 0.0048, 0.0008, [], { axis: 'x' });
}

/**
 * Curved ribbed rifle magazine (origin at top magwell insertion point).
 */
function addCurvedRibbedMag(magBuilder, opts = {}) {
  const {
    steps = 12,
    radCurve = 0.34,
    maxAng = 0.62,
    wTop = 0.027,
    wBot = 0.026,
    dTop = 0.072,
    dBot = 0.068,
    ribs = true,
    waffle = false,
  } = opts;
  const rings = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * maxAng;
    const cy = -Math.sin(ang) * radCurve;
    const cz = -(1 - Math.cos(ang)) * radCurve;
    const w = lerp(wTop, wBot, t);
    const d = lerp(dTop, dBot, t);
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const ribX = ribs ? 0.56 : 0.50;
    const profileXZ = [
      [w * 0.44, d * 0.50], [w * 0.50, d * 0.32], [w * ribX, d * 0.16],
      [w * 0.50, 0.0],      [w * ribX, -d * 0.16],[w * 0.50, -d * 0.34],
      [w * 0.38, -d * 0.50],[-w * 0.38, -d * 0.50],[-w * 0.50, -d * 0.34],
      [-w * ribX, -d * 0.16],[-w * 0.50, 0.0],    [-w * ribX, d * 0.16],
      [-w * 0.50, d * 0.32],[-w * 0.44, d * 0.50],
    ];
    let bump = 1.0;
    if (waffle) {
      bump = 1.0 + (Math.sin(t * Math.PI * 10) > 0 ? 0.08 : 0);
    } else if (ribs) {
      bump = ((t > 0.70 && t < 0.79) || (t > 0.83 && t < 0.90)) ? 1.11 : 1.0;
    }
    const ring = [];
    for (const [lx, lz] of profileXZ) {
      ring.push([lx * bump, cy + lz * sinA, cz - lz * cosA]);
    }
    rings.push(ring);
  }
  magBuilder.addLoft(rings, { capStart: true, capEnd: true, uvScale: 4.5 });
  // Flared steel/polymer floorplate
  const ey = -Math.sin(maxAng) * radCurve - 0.004;
  const ez = -(1 - Math.cos(maxAng)) * radCurve - 0.002;
  magBuilder.addBevelBox(wBot + 0.006, 0.010, dBot + 0.008, 0.0028, 0, ey, ez, maxAng);
}

/**
 * Stepped birdcage / pronged flash hider + bore cavity.
 */
function addBirdcageFlashHider(metalBuilder, boreBuilder, y, zStart, len = 0.052, rad = 0.0125) {
  const zEnd = zStart - len;
  metalBuilder.addLatheZ([
    [zStart, rad * 0.86],
    [zStart - 0.006, rad * 1.04],
    [zStart - 0.012, rad * 0.96],
    [zEnd + 0.010, rad * 0.98],
    [zEnd + 0.004, rad * 1.05],
    [zEnd, rad * 0.94],
  ], 18, 0, y, 0);
  // 4 circumferential flash-hider ribs simulating ported cages
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
    const rx = Math.cos(a) * rad * 0.94;
    const ry = Math.sin(a) * rad * 0.94;
    addCrispBox(metalBuilder, 0.0032, 0.0032, len * 0.56, 0.0008, rx, y + ry, zStart - len * 0.52, 0, 0, a);
  }
  boreBuilder.addLatheZ([[zEnd + 0.004, rad * 0.44], [zEnd - 0.003, rad * 0.44]], 12, 0, y, 0);
}

/**
 * Folded twin-leg tactical bipod tucked along forend flanks or underside.
 */
function addFoldedBipod(builder, xSpan, yLeg, zPivot, zTip, rLeg = 0.0055) {
  // Pivot bracket under forend
  builder.addBevelBox(xSpan * 1.7, 0.014, 0.026, 0.003, 0, yLeg + 0.006, zPivot);
  for (const sx of [-1, 1]) {
    builder.addCylAxis([sx * xSpan, yLeg, zPivot], [sx * (xSpan + 0.003), yLeg - 0.004, zTip], rLeg, rLeg * 0.88, 10);
    // Rubberized spiked bipod foot
    builder.addLatheZ([[zTip + 0.006, rLeg * 1.2], [zTip - 0.012, rLeg * 1.45]], 10, sx * (xSpan + 0.003), yLeg - 0.004, 0);
    // Tension spring coil collar
    builder.addLatheZ([[zPivot - 0.012, rLeg * 1.35], [zPivot - 0.036, rLeg * 1.35]], 10, sx * xSpan, yLeg, 0);
  }
}

/**
 * Multi-stage telescopic optical scope with rings, turrets, knurled dials & curved lenses.
 */
function addTelescopicScope(bodyBuilder, metalBuilder, lensBuilder, opts) {
  const {
    y, zCenter,
    tubeR = 0.016,
    objR = 0.029,
    eyeR = 0.024,
    zObj,
    zEye,
    ringZs = [],
    ringBaseY,
    turretR = 0.010,
    turretH = 0.022,
    segs = 20,
  } = opts;

  // Main continuous lathe tube from ocular bell to flared objective sunshade
  const profile = [
    [zEye, eyeR * 0.96],
    [zEye - 0.008, eyeR * 1.03],
    [zEye - 0.032, eyeR * 0.98],
    [zEye - 0.056, tubeR * 1.18], // magnification ring
    [zEye - 0.072, tubeR * 1.00],
    [zCenter + 0.022, tubeR * 1.00],
    [zCenter + 0.018, tubeR * 1.16], // turret saddle
    [zCenter - 0.018, tubeR * 1.16],
    [zCenter - 0.022, tubeR * 1.00],
    [zObj + 0.072, tubeR * 1.00],
    [zObj + 0.044, lerp(tubeR, objR, 0.55)],
    [zObj + 0.016, objR * 0.98],
    [zObj + 0.006, objR * 1.04],
    [zObj, objR * 0.98],
  ];
  bodyBuilder.addLatheZ(profile, segs, 0, y, 0);

  // Elevation (top), windage (right), and parallax (left) target turrets
  metalBuilder.addLatheY([
    [0, turretR * 1.05],
    [turretH * 0.35, turretR * 0.92],
    [turretH * 0.42, turretR * 1.12],
    [turretH, turretR * 1.06],
  ], 14, 0, y + tubeR * 0.92, zCenter);
  metalBuilder.addCylAxis(
    [tubeR * 0.9, y, zCenter],
    [tubeR * 0.9 + turretH * 0.92, y, zCenter],
    turretR * 0.95, turretR * 1.04, 14,
  );
  metalBuilder.addCylAxis(
    [-tubeR * 0.9, y, zCenter],
    [-tubeR * 0.9 - turretH * 0.72, y, zCenter],
    turretR * 0.85, turretR * 0.94, 12,
  );

  // Scope mount rings & clamping saddles
  for (const rz of ringZs) {
    metalBuilder.addLatheZ([[rz + 0.010, tubeR * 1.24], [rz - 0.010, tubeR * 1.24]], 16, 0, y, 0);
    const stemH = Math.max(0.012, (y - tubeR) - ringBaseY);
    metalBuilder.addBevelBox(tubeR * 1.35, stemH + 0.008, 0.022, 0.0025, 0, ringBaseY + stemH * 0.5, rz);
    metalBuilder.addRivetX(-tubeR * 1.32, tubeR * 1.32, y, rz, 0.0025, 8);
  }

  // Curved reflective objective (-Z) and ocular (+Z) lenses
  lensBuilder.addDiscZ(0, y, zObj + 0.002, objR * 0.90, 18, false, 0.0035);
  lensBuilder.addDiscZ(0, y, zEye - 0.002, eyeR * 0.88, 18, true, 0.0030);
}

/**
 * Helper to wrap weapon parts into standard Sandstorm glTF node structure and write .glb.
 */
function exportWeaponGLB({
  id,
  rootName,
  bodyPool,
  magPool = null,
  boltPool = null,
  pumpPool = null,
  magPos = null,
  boltPos = null,
  pumpPos = null,
  muzzlePos,
  ejectPos,
  gripPos = [0, -0.045, 0],
  guardPos,
}) {
  const meshes = [];
  const nodes = [{ name: rootName, children: [] }];
  const addChild = (nd) => {
    const idx = nodes.length;
    nodes.push(nd);
    nodes[0].children.push(idx);
    return idx;
  };

  meshes.push({ name: `${id}_Body`, primitives: bodyPool.toPrimitives() });
  addChild({ name: 'Body', mesh: 0 });

  if (magPool && magPool.hasGeometry()) {
    const mIdx = meshes.length;
    meshes.push({ name: `${id}_Mag`, primitives: magPool.toPrimitives() });
    addChild({ name: 'Mag', mesh: mIdx, translation: magPos });
  }
  if (boltPool && boltPool.hasGeometry()) {
    const mIdx = meshes.length;
    meshes.push({ name: `${id}_Bolt`, primitives: boltPool.toPrimitives() });
    addChild({ name: 'Bolt', mesh: mIdx, translation: boltPos });
  }
  if (pumpPool && pumpPool.hasGeometry()) {
    const mIdx = meshes.length;
    meshes.push({ name: `${id}_Pump`, primitives: pumpPool.toPrimitives() });
    addChild({ name: 'Pump', mesh: mIdx, translation: pumpPos });
  }

  addChild({ name: 'Muzzle', translation: muzzlePos });
  addChild({ name: 'Eject', translation: ejectPos });
  addChild({ name: 'Grip', translation: gripPos });
  addChild({ name: 'Guard', translation: guardPos });

  const outPath = path.join(OUT_DIR, `${id}.glb`);
  return writeGLB({
    outPath,
    nodes,
    meshes,
    sceneName: `Sandstorm_${id.toUpperCase()}`,
    extras: {
      sandstormWeaponId: id,
      rigContract: 'sandstorm-weapon-v2',
      muzzleAxis: '-Z',
      units: 'meters',
      materialZones: 5,
    },
  });
}

// ============================================================================
//  1. AK-47 / AKM (Russian Stamped-Receiver Assault Rifle)
// ============================================================================
function buildAK47() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const steel = body.get('Primary_steel_stamped');
  const steelDark = body.get('Accent_steel_machined');
  const wood = body.get('Primary_wood_birch');
  const grip = body.get('Grip_grip_checkered');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Stamped receiver with front/rear trunnion tapers (crisp low-frequency UV so CS2 skins read cleanly)
  steel.addLoft([
    MeshBuilder.rectRing(0.036, 0.056, 0.0032, 2, 0, 0.029, 0.025),
    MeshBuilder.rectRing(0.042, 0.062, 0.0034, 2, 0, 0.030, 0.015),
    MeshBuilder.rectRing(0.043, 0.063, 0.0034, 2, 0, 0.030, -0.140),
    MeshBuilder.rectRing(0.044, 0.064, 0.0034, 2, 0, 0.031, -0.245),
    MeshBuilder.rectRing(0.040, 0.058, 0.0032, 2, 0, 0.032, -0.275),
  ], { capStart: true, capEnd: true, uvScale: 1.9 });

  // Magwell skirt, dimples & paddle release
  steelDark.addBevelBox(0.038, 0.015, 0.092, 0.0024, 0, -0.005, -0.172);
  steelDark.addBevelBox(0.012, 0.026, 0.016, 0.002, 0, -0.017, -0.118, 0.25);
  addTriggerGroup(steelDark, steelDark, -0.106, -0.036, -0.001, -0.036, 0.012);

  // Classic AKM cross rivets
  for (const [ry, rz] of [[0.044, -0.252], [0.026, -0.245], [0.016, -0.228], [0.018, -0.105], [0.018, -0.068], [0.044, 0.004], [0.020, 0.002]]) {
    steelDark.addRivetX(-0.0238, 0.0238, ry, rz, 0.0030, 8);
  }
  // Right-side AK stamped selector lever & left Soviet dovetail optics mount
  steelDark.addBevelBox(0.005, 0.014, 0.135, 0.002, 0.024, 0.037, -0.088, -0.04);
  steelDark.addBevelBox(0.009, 0.016, 0.018, 0.003, 0.0255, 0.034, -0.148);
  steelDark.addRivetX(0.021, 0.028, 0.039, -0.025, 0.0058, 10);
  steelDark.addBevelBox(0.007, 0.018, 0.115, 0.002, -0.0245, 0.038, -0.075);
  steelDark.addBevelBox(0.009, 0.009, 0.095, 0.0015, -0.026, 0.044, -0.075);

  // Sleek low-profile ribbed stamped AKM dust cover (Primary_steel_stamped so full-wrap skins flow seamlessly across receiver + cover)
  const coverRings = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const z = lerp(0.022, -0.244, t);
    const endTaper = t < 0.07 ? t / 0.07 : t > 0.93 ? (1 - t) / 0.07 : 1;
    let rib = 0;
    for (const rz of [-0.045, -0.105, -0.165]) {
      const dz = Math.abs(z - rz);
      if (dz < 0.010) rib += Math.cos((dz / 0.010) * Math.PI * 0.5) * 0.0024;
    }
    coverRings.push(MeshBuilder.rectRing(
      lerp(0.035, 0.041, endTaper) + rib * 0.45,
      lerp(0.014, 0.019, endTaper) + rib * 0.85,
      0.0042,
      2,
      0,
      0.066 + rib * 0.35,
      z,
      0,
      0.0035,
    ));
  }
  steel.addLoft(coverRings, { capStart: true, capEnd: true, uvScale: 2.0 });
  // Rear dust-cover latch button in crisp dark machined steel (prevents chaotic skin stripes on tiny button)
  steelDark.addBevelBox(0.011, 0.010, 0.012, 0.0018, 0, 0.064, 0.027);

  // Rear tangent sight block + dual tritium dots
  steelDark.addLoft([
    MeshBuilder.rectRing(0.036, 0.030, 0.0035, 2, 0, 0.074, -0.242),
    MeshBuilder.rectRing(0.034, 0.034, 0.0035, 2, 0, 0.078, -0.270),
    MeshBuilder.rectRing(0.028, 0.026, 0.003, 2, 0, 0.075, -0.312),
  ], { capStart: true, capEnd: true, uvScale: 2.8 });
  steelDark.addBevelBox(0.016, 0.006, 0.062, 0.0015, 0, 0.095, -0.268, 0.05);
  steelDark.addBevelBox(0.020, 0.010, 0.010, 0.002, 0, 0.098, -0.246);
  for (const sx of [-1, 1]) addCrispBox(glow, 0.0026, 0.0026, 0.0026, 0.0005, sx * 0.0052, 0.101, -0.242);

  // Laminated birch palm-swell lower & arched upper handguards (clean low-frequency UV)
  const lowerRings = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const swell = Math.sin(t * Math.PI);
    lowerRings.push(MeshBuilder.rectRing(0.044 + swell * 0.011, 0.044 + Math.sin(Math.pow(t, 0.85) * Math.PI) * 0.006, 0.009, 2, 0, 0.022 - swell * 0.002, lerp(-0.278, -0.478, t)));
  }
  wood.addLoft(lowerRings, { capStart: true, capEnd: true, uvScale: 2.1 });
  steelDark.addBevelBox(0.046, 0.046, 0.012, 0.006, 0, 0.024, -0.276);
  steelDark.addBevelBox(0.042, 0.042, 0.014, 0.006, 0, 0.025, -0.483);

  const upperRings = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const bulge = Math.sin(t * Math.PI);
    upperRings.push(MeshBuilder.rectRing(0.034 + bulge * 0.006, 0.022 + bulge * 0.004, 0.007, 2, 0, 0.070, lerp(-0.312, -0.468, t), 0, 0.003));
  }
  wood.addLoft(upperRings, { capStart: true, capEnd: true, uvScale: 2.2 });
  for (let i = 0; i < 3; i++) addCrispBox(steelDark, 0.046, 0.006, 0.032, 0.001, 0, 0.050, -0.342 - i * 0.044);

  // Gas tube, 45° gas block, stepped barrel, iconic slant brake, cleaning rod, front sight hood (all dark machined steel)
  steelDark.addLatheZ([[-0.466, 0.0105], [-0.474, 0.0115], [-0.542, 0.0102], [-0.556, 0.012]], 16, 0, 0.072, 0);
  steelDark.addCylAxis([0, 0.036, -0.578], [0, 0.074, -0.548], 0.013, 0.012, 14);
  steelDark.addBevelBox(0.024, 0.042, 0.032, 0.005, 0, 0.055, -0.562, 0.35);
  steelDark.addLatheZ([
    [-0.475, 0.0118], [-0.560, 0.0112], [-0.568, 0.0104], [-0.695, 0.0098],
    [-0.728, 0.0095], [-0.734, 0.0126], [-0.742, 0.0118], [-0.788, 0.0122],
  ], 20, 0, 0.036, 0, { slantEnd: 0.72 });
  steelDark.addLatheZ([[-0.784, 0.0056], [-0.792, 0.0056]], 12, 0, 0.036, 0);
  steelDark.addLatheZ([[-0.482, 0.0032], [-0.715, 0.0032], [-0.722, 0.0055]], 10, 0, 0.0165, 0);
  steelDark.addBevelBox(0.014, 0.016, 0.024, 0.002, 0, 0.019, -0.575);

  // Front sight tower + hooded ears + green tritium post
  steelDark.addBevelBox(0.022, 0.044, 0.030, 0.004, 0, 0.056, -0.706, -0.14);
  steelDark.addBevelBox(0.018, 0.034, 0.018, 0.003, 0, 0.086, -0.708);
  steelDark.addCylAxis([-0.0085, 0.095, -0.708], [-0.0085, 0.118, -0.708], 0.0025, 0.0023, 8);
  steelDark.addCylAxis([0.0085, 0.095, -0.708], [0.0085, 0.118, -0.708], 0.0025, 0.0023, 8);
  steelDark.addCylAxis([-0.008, 0.118, -0.708], [0.008, 0.118, -0.708], 0.0021, 0.0021, 8);
  steelDark.addCylAxis([0, 0.094, -0.708], [0, 0.109, -0.708], 0.0018, 0.0015, 8);
  addCrispBox(glow, 0.0032, 0.0034, 0.0038, 0.0007, 0, 0.111, -0.708);

  // Contoured Russian laminated birch stock + steel buttplate + sling swivel
  wood.addLoft([
    MeshBuilder.rectRing(0.034, 0.054, 0.008, 2, 0, 0.027, 0.024, 0.04),
    MeshBuilder.rectRing(0.031, 0.046, 0.010, 2, 0, 0.020, 0.068, 0.06),
    MeshBuilder.rectRing(0.035, 0.058, 0.011, 2, 0, 0.012, 0.125, 0.08),
    MeshBuilder.rectRing(0.039, 0.078, 0.011, 2, 0, 0.001, 0.195, 0.08),
    MeshBuilder.rectRing(0.042, 0.098, 0.011, 2, 0, -0.014, 0.268, 0.08),
    MeshBuilder.rectRing(0.042, 0.108, 0.009, 2, 0, -0.020, 0.292, 0.08),
  ], { capStart: true, capEnd: true, uvScale: 2.0 });
  steelDark.addBevelBox(0.044, 0.112, 0.014, 0.006, 0, -0.021, 0.298, 0.08);
  steelDark.addCylAxis([0, -0.066, 0.245], [0, -0.080, 0.248], 0.004, 0.004, 8);
  steelDark.addBevelBox(0.018, 0.006, 0.018, 0.002, 0, -0.082, 0.248);

  // Checkered bakelite grip
  addContouredGrip(grip, steelDark, { yTop: 0.002, yBot: -0.096, zTop: -0.018, zBot: 0.012, w: 0.029, d: 0.044 });

  // Curved ribbed 30-rd magazine (local origin at magwell)
  addCurvedRibbedMag(magMat, { steps: 12, radCurve: 0.34, maxAng: 0.64, wTop: 0.027, wBot: 0.026, dTop: 0.072, dBot: 0.068 });

  // Chrome bolt carrier + upturned AK hook handle
  chrome.addBevelBox(0.012, 0.015, 0.088, 0.003, 0, 0, 0.015);
  chrome.addCylAxis([0.004, 0.001, -0.022], [0.022, 0.005, -0.022], 0.0042, 0.0036, 10);
  chrome.addBevelBox(0.012, 0.011, 0.016, 0.0035, 0.023, 0.006, -0.022, 0, 0, 0.22);

  return exportWeaponGLB({
    id: 'ak47',
    rootName: 'AK47_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.004, -0.170],
    boltPos: [0.018, 0.058, -0.165],
    muzzlePos: [0, 0.036, -0.795],
    ejectPos: [0.030, 0.064, -0.125],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, 0.0, -0.375],
  });
}

// ============================================================================
//  2. M4A4 (MK18 / SOPMOD Quad-Rail Carbine)
// ============================================================================
function buildM4A4() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const upper = body.get('Primary_steel_machined');
  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Sculpted AR-15 upper receiver + brass deflector + forward assist + T-charging handle
  upper.addLoft([
    MeshBuilder.rectRing(0.040, 0.050, 0.005, 2, 0, 0.045, 0.022, 0, 0.005),
    MeshBuilder.rectRing(0.046, 0.054, 0.005, 2, 0, 0.045, -0.005, 0, 0.005),
    MeshBuilder.rectRing(0.046, 0.054, 0.005, 2, 0, 0.045, -0.205, 0, 0.005),
    MeshBuilder.rectRing(0.042, 0.048, 0.006, 2, 0, 0.044, -0.222, 0, 0.003),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  // Brass deflector & forward assist housing on right side
  upper.addBevelBox(0.014, 0.018, 0.022, 0.003, 0.025, 0.048, -0.042, 0, 0.35);
  metal.addCylAxis([0.018, 0.036, -0.020], [0.034, 0.030, 0.008], 0.0075, 0.0068, 10);
  metal.addCylAxis([0.033, 0.030, 0.007], [0.038, 0.028, 0.014], 0.0082, 0.0082, 10);
  // T-charging handle latch at rear of upper
  metal.addBevelBox(0.038, 0.010, 0.015, 0.0025, 0, 0.072, 0.030);
  metal.addBevelBox(0.018, 0.008, 0.022, 0.002, 0, 0.072, 0.018);

  // Sculpted AR-15 lower receiver + beveled magwell + controls
  upper.addLoft([
    MeshBuilder.rectRing(0.038, 0.036, 0.005, 2, 0, 0.006, 0.012),
    MeshBuilder.rectRing(0.042, 0.038, 0.005, 2, 0, 0.006, -0.110),
    MeshBuilder.rectRing(0.040, 0.042, 0.005, 2, 0, 0.004, -0.195),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  // Flared beveled magwell funnel
  metal.addLoft([
    MeshBuilder.rectRing(0.036, 0.046, 0.004, 2, 0, -0.016, -0.120),
    MeshBuilder.rectRing(0.038, 0.048, 0.004, 2, 0, -0.018, -0.196),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  // Fire selector, bolt catch, takedown pins
  metal.addRivetX(-0.023, 0.023, 0.015, -0.004, 0.0036, 8);
  metal.addRivetX(-0.023, 0.023, 0.015, -0.185, 0.0036, 8);
  metal.addBevelBox(0.006, 0.008, 0.020, 0.0015, -0.023, 0.008, -0.035, 0.4);
  metal.addBevelBox(0.005, 0.018, 0.010, 0.0015, -0.023, 0.018, -0.122);
  addTriggerGroup(metal, darkPoly, -0.112, -0.032, -0.004, -0.033, 0.011);

  // Full-length top Picatinny rail + rear flip-up aperture sight with green tritium dots
  addPicatinnyRail(metal, 0.016, -0.435, 0.074, 0.023, 14, 0.009);
  metal.addBevelBox(0.026, 0.026, 0.032, 0.003, 0, 0.095, -0.006);
  metal.addBevelBox(0.005, 0.020, 0.024, 0.001, -0.011, 0.107, -0.006);
  metal.addBevelBox(0.005, 0.020, 0.024, 0.001, 0.011, 0.107, -0.006);
  for (const sx of [-1, 1]) addCrispBox(glow, 0.0026, 0.0026, 0.0028, 0.0005, sx * 0.0062, 0.109, 0.008);

  // Delta slip ring + KAC RIS Quad-Rail Handguard with rail panels & cooling slots
  metal.addLatheZ([[-0.214, 0.031], [-0.224, 0.034], [-0.236, 0.033], [-0.242, 0.029]], 16, 0, 0.041, 0);
  upper.addLatheZ([[-0.240, 0.027], [-0.438, 0.0265]], 16, 0, 0.041, 0);
  // Side & bottom Picatinny rail covers (KAC ribbed panels)
  for (const sx of [-1, 1]) {
    poly.addBevelBox(0.009, 0.022, 0.175, 0.003, sx * 0.029, 0.041, -0.338);
    for (let i = 0; i < 6; i++) {
      addCrispBox(darkPoly, 0.004, 0.008, 0.016, 0.001, sx * 0.026, 0.056, -0.268 - i * 0.028);
    }
  }
  poly.addBevelBox(0.022, 0.010, 0.175, 0.003, 0, 0.013, -0.338);
  metal.addLatheZ([[-0.436, 0.027], [-0.446, 0.027]], 16, 0, 0.041, 0);

  // Iconic A2 Triangular Front Sight Post Gas Block + Tritium post
  const a2Pts = [
    [-0.446, 0.030], [-0.486, 0.030], [-0.476, 0.098],
    [-0.456, 0.098], [-0.446, 0.052],
  ];
  const a2Hole = [[-0.455, 0.048], [-0.476, 0.048], [-0.468, 0.080], [-0.458, 0.080]];
  metal.addExtrude2D(a2Pts, 0.016, 0.0014, [a2Hole], { axis: 'x' });
  addCrispBox(metal, 0.018, 0.016, 0.018, 0.002, 0, 0.104, -0.466);
  for (const sx of [-1, 1]) addCrispBox(metal, 0.0032, 0.018, 0.014, 0.0008, sx * 0.0075, 0.111, -0.466);
  addCrispBox(glow, 0.0030, 0.0036, 0.0036, 0.0006, 0, 0.113, -0.466);

  // M4 stepped barrel with M203 cut + A2 birdcage flash hider
  metal.addLatheZ([
    [-0.445, 0.0115], [-0.525, 0.0105], [-0.545, 0.0085],
    [-0.578, 0.0085], [-0.590, 0.0102], [-0.625, 0.0098],
  ], 18, 0, 0.041, 0);
  addBirdcageFlashHider(metal, darkPoly, 0.041, -0.624, 0.054, 0.0122);

  // Buffer tube + SOPMOD / Crane collapsible buttstock
  metal.addLatheZ([[0.018, 0.0175], [0.028, 0.019], [0.220, 0.0165]], 16, 0, 0.036, 0);
  const sopmodRings = [
    MeshBuilder.rectRing(0.036, 0.056, 0.009, 2, 0, 0.032, 0.125),
    MeshBuilder.rectRing(0.052, 0.072, 0.012, 2, 0, 0.022, 0.175),
    MeshBuilder.rectRing(0.054, 0.094, 0.012, 2, 0, 0.008, 0.245),
    MeshBuilder.rectRing(0.048, 0.104, 0.010, 2, 0, 0.002, 0.268),
  ];
  upper.addLoft(sopmodRings, { capStart: true, capEnd: true, uvScale: 4.5 });
  // Stock adjustment lever & rubber buttpad
  darkPoly.addBevelBox(0.016, 0.024, 0.068, 0.004, 0, -0.024, 0.195, 0.22);
  pad.addBevelBox(0.048, 0.106, 0.015, 0.006, 0, 0.002, 0.275);

  // Ergonomic A2 pistol grip
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.094, zTop: -0.012, zBot: 0.018, w: 0.029, d: 0.042 });

  // Slightly curved 30-rd STANAG magazine
  addCurvedRibbedMag(magMat, { steps: 10, radCurve: 0.62, maxAng: 0.28, wTop: 0.027, wBot: 0.026, dTop: 0.066, dBot: 0.065 });

  // Chrome bolt carrier plate visible in ejection port
  chrome.addBevelBox(0.008, 0.014, 0.056, 0.002, 0, 0, 0);
  chrome.addBevelBox(0.004, 0.008, 0.014, 0.001, 0.004, 0, -0.010);

  return exportWeaponGLB({
    id: 'm4a4',
    rootName: 'M4A4_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.045, -0.155],
    boltPos: [0.022, 0.050, -0.088],
    muzzlePos: [0, 0.041, -0.682],
    ejectPos: [0.030, 0.050, -0.080],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, 0.005, -0.330],
  });
}

// ============================================================================
//  3. M4A1-S (Silenced Spec-Ops Carbine)
// ============================================================================
function buildM4A1S() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const upper = body.get('Primary_steel_machined');
  const handguard = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Sleek M4A1 upper & lower receiver
  upper.addLoft([
    MeshBuilder.rectRing(0.038, 0.048, 0.005, 2, 0, 0.045, 0.020, 0, 0.004),
    MeshBuilder.rectRing(0.044, 0.052, 0.005, 2, 0, 0.045, -0.008, 0, 0.004),
    MeshBuilder.rectRing(0.044, 0.052, 0.005, 2, 0, 0.045, -0.205, 0, 0.004),
    MeshBuilder.rectRing(0.040, 0.046, 0.006, 2, 0, 0.044, -0.222, 0, 0.002),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  upper.addBevelBox(0.012, 0.016, 0.020, 0.003, 0.024, 0.048, -0.042, 0, 0.35);
  metal.addCylAxis([0.018, 0.035, -0.020], [0.034, 0.029, 0.008], 0.007, 0.0065, 10);
  metal.addBevelBox(0.036, 0.009, 0.014, 0.002, 0, 0.071, 0.028);

  upper.addLoft([
    MeshBuilder.rectRing(0.036, 0.035, 0.005, 2, 0, 0.006, 0.010),
    MeshBuilder.rectRing(0.040, 0.037, 0.005, 2, 0, 0.006, -0.110),
    MeshBuilder.rectRing(0.038, 0.040, 0.005, 2, 0, 0.004, -0.192),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  darkPoly.addLoft([
    MeshBuilder.rectRing(0.034, 0.044, 0.004, 2, 0, -0.016, -0.122),
    MeshBuilder.rectRing(0.036, 0.046, 0.004, 2, 0, -0.018, -0.192),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  metal.addRivetX(-0.022, 0.022, 0.015, -0.004, 0.0034, 8);
  metal.addRivetX(-0.022, 0.022, 0.015, -0.184, 0.0034, 8);
  addTriggerGroup(darkPoly, metal, -0.110, -0.032, -0.004, -0.032, 0.010);

  // Top rail + sleek low-profile rear aperture sight
  addPicatinnyRail(metal, 0.014, -0.435, 0.073, 0.022, 13, 0.0085);
  darkPoly.addBevelBox(0.024, 0.024, 0.034, 0.003, 0, 0.093, -0.006);
  for (const sx of [-1, 1]) addCrispBox(glow, 0.0025, 0.0025, 0.0026, 0.0005, sx * 0.0058, 0.106, 0.010);

  // Classic slim ribbed M4A1 cylindrical handguard with heat-vent rings
  metal.addLatheZ([[-0.214, 0.028], [-0.226, 0.031], [-0.236, 0.028]], 16, 0, 0.040, 0);
  const hgProfile = [[-0.236, 0.0245]];
  for (let i = 0; i < 8; i++) {
    const z0 = -0.246 - i * 0.0235;
    hgProfile.push([z0, 0.0268], [z0 - 0.010, 0.0268], [z0 - 0.013, 0.0238], [z0 - 0.020, 0.0238]);
  }
  hgProfile.push([-0.440, 0.0245]);
  handguard.addLatheZ(hgProfile, 16, 0, 0.040, 0, { scaleY: 1.05 });
  metal.addLatheZ([[-0.438, 0.025], [-0.448, 0.025]], 16, 0, 0.040, 0);

  // Low-profile A-frame front sight gas block + green tritium post
  const a1Pts = [[-0.448, 0.030], [-0.478, 0.030], [-0.470, 0.094], [-0.454, 0.094]];
  metal.addExtrude2D(a1Pts, 0.014, 0.0012, [], { axis: 'x' });
  for (const sx of [-1, 1]) addCrispBox(metal, 0.003, 0.015, 0.012, 0.0007, sx * 0.0068, 0.100, -0.462);
  addCrispBox(glow, 0.0028, 0.0034, 0.0034, 0.0006, 0, 0.103, -0.462);

  // Barrel + Signature KAC QDSS-NT4 Long Suppressor
  metal.addLatheZ([[-0.446, 0.0105], [-0.578, 0.0098]], 16, 0, 0.040, 0);
  // Suppressor quick-detach collar + dimpled cylindrical body + recessed endcap
  upper.addLatheZ([
    [-0.575, 0.0135], [-0.580, 0.0210], [-0.602, 0.0210], [-0.606, 0.0190],
  ], 20, 0, 0.040, 0);
  metal.addLatheZ([
    [-0.604, 0.0190], [-0.614, 0.0196], [-0.832, 0.0196],
    [-0.844, 0.0185], [-0.854, 0.0165],
  ], 22, 0, 0.040, 0);
  // Suppressor heat-dissipation band rings
  for (const bz of [-0.635, -0.710, -0.785, -0.825]) {
    darkPoly.addLatheZ([[bz + 0.004, 0.0202], [bz - 0.004, 0.0202]], 18, 0, 0.040, 0);
  }
  darkPoly.addLatheZ([[-0.850, 0.0065], [-0.857, 0.0065]], 12, 0, 0.040, 0);

  // Streamlined waffle collapsible buttstock
  metal.addLatheZ([[0.016, 0.0165], [0.222, 0.0160]], 14, 0, 0.034, 0);
  const m4sStockPts = [
    [0.120, 0.050], [0.268, 0.050], [0.270, -0.052], [0.238, -0.054],
    [0.165, -0.022], [0.120, 0.012],
  ];
  const m4sHole = [[0.185, -0.010], [0.246, -0.032], [0.246, 0.004], [0.185, 0.004]];
  upper.addExtrude2D(m4sStockPts, 0.040, 0.004, [m4sHole], { axis: 'x' });
  pad.addBevelBox(0.042, 0.104, 0.014, 0.005, 0, -0.001, 0.275);

  // Pistol grip
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.092, zTop: -0.012, zBot: 0.017, w: 0.028, d: 0.040 });

  // Compact straight 20-rd STANAG magazine
  magMat.addLoft([
    MeshBuilder.rectRingY(0.026, 0.060, 0.0035, 2, 0, 0.004, 0),
    MeshBuilder.rectRingY(0.027, 0.061, 0.0035, 2, 0, -0.068, 0),
    MeshBuilder.rectRingY(0.025, 0.059, 0.0035, 2, 0, -0.132, 0),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  magMat.addBevelBox(0.030, 0.008, 0.065, 0.0025, 0, -0.135, 0);
  for (const sx of [-1, 1]) magMat.addBevelBox(0.003, 0.118, 0.010, 0.001, sx * 0.013, -0.065, -0.012);

  // Chrome bolt carrier
  chrome.addBevelBox(0.008, 0.014, 0.054, 0.002, 0, 0, 0);

  return exportWeaponGLB({
    id: 'm4a1s',
    rootName: 'M4A1S_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.045, -0.155],
    boltPos: [0.021, 0.050, -0.088],
    muzzlePos: [0, 0.040, -0.860],
    ejectPos: [0.030, 0.050, -0.080],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, 0.005, -0.340],
  });
}

// ============================================================================
//  4. AUG (Steyr AUG A3 Bullpup Rifle w/ Integrated Scope)
// ============================================================================
function buildAUG() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const olive = body.get('Primary_olive');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_polymer_mil');
  const lens = body.get('Keep_optic_lens');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_polymer_mil');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Monolithic sculpted Steyr AUG bullpup polymer chassis
  const augBodyRings = [
    MeshBuilder.rectRing(0.040, 0.054, 0.011, 2, 0, 0.030, -0.300),
    MeshBuilder.rectRing(0.046, 0.066, 0.012, 2, 0, 0.026, -0.190),
    MeshBuilder.rectRing(0.048, 0.082, 0.013, 2, 0, 0.022, -0.050),
    MeshBuilder.rectRing(0.050, 0.094, 0.014, 2, 0, 0.018, 0.110),
    MeshBuilder.rectRing(0.050, 0.104, 0.014, 2, 0, 0.014, 0.220),
    MeshBuilder.rectRing(0.048, 0.108, 0.011, 2, 0, 0.012, 0.268),
  ];
  olive.addLoft(augBodyRings, { capStart: true, capEnd: true, uvScale: 4.0 });
  // Ribbed rubber buttpad + rear sling pin
  grip.addBevelBox(0.050, 0.110, 0.020, 0.006, 0, 0.012, 0.278);
  metal.addRivetX(-0.027, 0.027, -0.018, 0.232, 0.0045, 10);
  // Ejection port trim & cross-bolt safety
  darkPoly.addBevelBox(0.006, 0.026, 0.068, 0.003, 0.025, 0.048, 0.112);
  darkPoly.addBevelBox(0.052, 0.010, 0.012, 0.002, 0, 0.005, -0.036);

  // Iconic AUG full-hand winter grip loop via Extrude2D with central cutout
  const augGripOuter = [
    [0.022, 0.002], [0.034, -0.095], [-0.012, -0.096], [-0.116, -0.092],
    [-0.122, -0.006], [-0.096, 0.004],
  ];
  const augGripHole = [
    [-0.016, -0.012], [-0.008, -0.078], [-0.098, -0.076], [-0.100, -0.012],
  ];
  olive.addExtrude2D(augGripOuter, 0.030, 0.004, [augGripHole], { axis: 'x' });
  // Progressive trigger
  darkPoly.addBevelBox(0.008, 0.024, 0.014, 0.002, 0, -0.024, -0.065, -0.2);

  // Folding vertical tactical foregrip at z = -0.29
  metal.addBevelBox(0.022, 0.020, 0.024, 0.004, 0, -0.002, -0.292);
  addContouredGrip(grip, metal, { yTop: -0.008, yBot: -0.092, zTop: -0.292, zBot: -0.280, w: 0.026, d: 0.030, steps: 6, segs: 12 });

  // Machined aluminum upper receiver + Swarovski integrated 1.5x optic bridge
  metal.addLoft([
    MeshBuilder.rectRing(0.042, 0.044, 0.007, 2, 0, 0.065, -0.015),
    MeshBuilder.rectRing(0.042, 0.046, 0.007, 2, 0, 0.066, -0.275),
    MeshBuilder.rectRing(0.034, 0.034, 0.006, 2, 0, 0.062, -0.312),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  // Front & rear angled scope-bridge pillars
  metal.addBevelBox(0.022, 0.048, 0.034, 0.004, 0, 0.096, -0.046, -0.26);
  metal.addBevelBox(0.022, 0.048, 0.034, 0.004, 0, 0.096, -0.222, 0.26);
  // Integrated scope body + turrets + curved lenses + backup iron notches
  addTelescopicScope(metal, darkPoly, lens, {
    y: 0.123, zCenter: -0.135,
    tubeR: 0.0155, objR: 0.0205, eyeR: 0.0195,
    zObj: -0.266, zEye: -0.006,
    ringZs: [], ringBaseY: 0.088,
    turretR: 0.0065, turretH: 0.012, segs: 18,
  });
  // Emergency top iron notches with tritium dots
  metal.addBevelBox(0.008, 0.007, 0.010, 0.001, 0, 0.145, -0.245);
  glow.addBevelBox(0.0028, 0.0028, 0.0032, 0.0005, 0, 0.149, -0.245, 0, 0, 0, 0.0004);

  // Quick-change heavy barrel + side gas regulator + AUG tulip flash hider
  metal.addLatheZ([
    [-0.305, 0.0130], [-0.360, 0.0112], [-0.548, 0.0102], [-0.556, 0.0120],
  ], 18, 0, 0.054, 0);
  // Right-side gas regulator block
  metal.addCylAxis([0.016, 0.042, -0.315], [0.016, 0.042, -0.390], 0.0078, 0.0086, 12);
  metal.addBevelBox(0.018, 0.018, 0.022, 0.003, 0.008, 0.048, -0.352);
  addBirdcageFlashHider(metal, darkPoly, 0.054, -0.555, 0.054, 0.0128);

  // Left-side forward AUG charging handle
  chrome.addBevelBox(0.012, 0.012, 0.026, 0.003, 0, 0, 0);
  chrome.addCylAxis([-0.004, 0, 0], [-0.022, 0.005, 0.008], 0.0045, 0.0042, 10);

  // Rear bullpup semi-curved waffle polymer magazine
  addCurvedRibbedMag(magMat, { steps: 10, radCurve: 0.65, maxAng: 0.26, wTop: 0.027, wBot: 0.026, dTop: 0.064, dBot: 0.062, ribs: false, waffle: true });

  return exportWeaponGLB({
    id: 'aug',
    rootName: 'AUG_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.026, 0.125],
    boltPos: [-0.025, 0.068, -0.230],
    muzzlePos: [0, 0.054, -0.612],
    ejectPos: [0.028, 0.052, 0.110],
    gripPos: [0, -0.048, 0.0],
    guardPos: [0, -0.055, -0.290],
  });
}

// ============================================================================
//  5. SG 553 (Swiss Tactical Carbine w/ Trijicon ACOG Optic)
// ============================================================================
function buildSG553() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const upper = body.get('Primary_steel_machined');
  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const lens = body.get('Keep_optic_lens');
  const redOptic = body.get('Keep_tritium_red');
  const magMat = mag.get('Accent_polymer_mil');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Swiss faceted upper & lower receiver
  upper.addLoft([
    MeshBuilder.rectRing(0.040, 0.050, 0.005, 2, 0, 0.042, 0.032),
    MeshBuilder.rectRing(0.046, 0.054, 0.005, 2, 0, 0.042, 0.005),
    MeshBuilder.rectRing(0.046, 0.054, 0.005, 2, 0, 0.042, -0.230),
    MeshBuilder.rectRing(0.042, 0.048, 0.005, 2, 0, 0.041, -0.254),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  metal.addLoft([
    MeshBuilder.rectRing(0.038, 0.036, 0.005, 2, 0, 0.005, 0.014),
    MeshBuilder.rectRing(0.042, 0.038, 0.005, 2, 0, 0.005, -0.198),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  metal.addBevelBox(0.035, 0.042, 0.072, 0.004, 0, -0.020, -0.165);
  metal.addRivetX(-0.023, 0.023, 0.015, 0.002, 0.004, 8);
  metal.addRivetX(-0.023, 0.023, 0.015, -0.195, 0.004, 8);
  addTriggerGroup(metal, darkPoly, -0.112, -0.032, -0.005, -0.034, 0.011);

  // Full-length top Picatinny rail
  addPicatinnyRail(metal, 0.015, -0.285, 0.070, 0.023, 10, 0.0085);

  // Trijicon ACOG 4x32 Tactical Optic with signature red fiber-optic collector tube
  metal.addBevelBox(0.026, 0.024, 0.074, 0.003, 0, 0.091, -0.092);
  for (const tz of [-0.068, -0.114]) metal.addCylAxis([-0.014, 0.088, tz], [-0.022, 0.088, tz], 0.0055, 0.0062, 10);
  addTelescopicScope(darkPoly, metal, lens, {
    y: 0.117, zCenter: -0.092,
    tubeR: 0.0165, objR: 0.0225, eyeR: 0.0205,
    zObj: -0.200, zEye: 0.005,
    ringZs: [], ringBaseY: 0.095,
    turretR: 0.006, turretH: 0.010, segs: 18,
  });
  // Top glowing red tritium/fiber-optic tube + protective cage
  metal.addBevelBox(0.012, 0.007, 0.076, 0.002, 0, 0.136, -0.112);
  redOptic.addLatheZ([[-0.076, 0.0038], [-0.148, 0.0038]], 10, 0, 0.139, 0);

  // Swiss ventilated triangular handguard with 5 recessed side vents
  poly.addLoft([
    MeshBuilder.rectRing(0.048, 0.056, 0.009, 2, 0, 0.036, -0.252, 0, 0.004),
    MeshBuilder.rectRing(0.052, 0.058, 0.010, 2, 0, 0.036, -0.360, 0, 0.004),
    MeshBuilder.rectRing(0.046, 0.052, 0.009, 2, 0, 0.037, -0.468, 0, 0.003),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });
  for (let i = 0; i < 5; i++) {
    addCrispBox(darkPoly, 0.055, 0.010, 0.015, 0.002, 0, 0.042, -0.282 - i * 0.036);
  }
  // Gas block + hooded front sight + gas plug
  metal.addBevelBox(0.024, 0.046, 0.032, 0.004, 0, 0.054, -0.492);
  metal.addCylAxis([0, 0.068, -0.488], [0, 0.068, -0.522], 0.0075, 0.0065, 10);
  metal.addLatheZ([[-0.470, 0.0112], [-0.654, 0.0100]], 16, 0, 0.042, 0);
  addBirdcageFlashHider(metal, darkPoly, 0.042, -0.654, 0.054, 0.0132);

  // Swiss skeletonized side-folding buttstock (Extrude2D with realistic triangular cutout)
  metal.addBevelBox(0.042, 0.052, 0.026, 0.004, 0, 0.028, 0.042);
  const sgStockOuter = [
    [0.050, 0.050], [0.270, 0.046], [0.272, -0.054], [0.246, -0.054], [0.050, 0.004],
  ];
  const sgStockHole = [
    [0.088, 0.032], [0.242, 0.028], [0.242, -0.032], [0.088, 0.014],
  ];
  poly.addExtrude2D(sgStockOuter, 0.026, 0.003, [sgStockHole], { axis: 'x' });
  pad.addBevelBox(0.040, 0.102, 0.020, 0.006, 0, -0.004, 0.278);

  // Pistol grip
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.094, zTop: -0.012, zBot: 0.016, w: 0.029, d: 0.043 });

  // 30-rd curved Swiss polymer mag with external side coupler studs
  addCurvedRibbedMag(magMat, { steps: 11, radCurve: 0.42, maxAng: 0.46, wTop: 0.028, wBot: 0.027, dTop: 0.068, dBot: 0.066, ribs: true });
  for (const sx of [-1, 1]) {
    magMat.addBevelBox(0.005, 0.016, 0.014, 0.002, sx * 0.016, -0.075, -0.012);
    magMat.addBevelBox(0.005, 0.016, 0.014, 0.002, sx * 0.016, -0.145, -0.032);
  }

  // Right-side Swiss charging handle
  chrome.addBevelBox(0.010, 0.012, 0.042, 0.002, 0, 0, 0);
  chrome.addCylAxis([0.004, 0, -0.012], [0.024, 0.002, -0.012], 0.0042, 0.0046, 10);

  return exportWeaponGLB({
    id: 'sg553',
    rootName: 'SG553_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.032, -0.165],
    boltPos: [0.025, 0.052, -0.120],
    muzzlePos: [0, 0.042, -0.712],
    ejectPos: [0.030, 0.052, -0.100],
    gripPos: [0, -0.046, 0.0],
    guardPos: [0, 0.004, -0.350],
  });
}

// ============================================================================
//  6. GALIL AR (Israeli Rugged Milled-Receiver Assault Rifle)
// ============================================================================
function buildGalil() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const receiver = body.get('Primary_steel_stamped');
  const handguard = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Heavy milled AK-derived receiver with lightning cuts
  receiver.addLoft([
    MeshBuilder.rectRing(0.040, 0.058, 0.004, 2, 0, 0.030, 0.028),
    MeshBuilder.rectRing(0.044, 0.064, 0.004, 2, 0, 0.030, 0.012),
    MeshBuilder.rectRing(0.044, 0.064, 0.004, 2, 0, 0.030, -0.252),
    MeshBuilder.rectRing(0.040, 0.058, 0.004, 2, 0, 0.031, -0.276),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });
  // Milled side lightening recesses & controls
  for (const sx of [-1, 1]) metal.addBevelBox(0.004, 0.018, 0.145, 0.002, sx * 0.0225, 0.028, -0.118);
  receiver.addBevelBox(0.038, 0.016, 0.088, 0.003, 0, -0.004, -0.172);
  metal.addBevelBox(0.005, 0.012, 0.120, 0.002, 0.024, 0.036, -0.082);
  addTriggerGroup(receiver, metal, -0.106, -0.034, -0.002, -0.035, 0.012);

  // Heavy arched dust cover + rear flip-peep sight at back of cover
  metal.addLoft([
    MeshBuilder.rectRing(0.036, 0.022, 0.007, 2, 0, 0.069, 0.024, 0, 0.006),
    MeshBuilder.rectRing(0.040, 0.026, 0.007, 2, 0, 0.070, -0.012, 0, 0.006),
    MeshBuilder.rectRing(0.040, 0.026, 0.007, 2, 0, 0.070, -0.238, 0, 0.006),
    MeshBuilder.rectRing(0.034, 0.020, 0.006, 2, 0, 0.068, -0.256, 0, 0.004),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  metal.addBevelBox(0.022, 0.018, 0.022, 0.003, 0, 0.087, 0.006);
  for (const sx of [-1, 1]) glow.addBevelBox(0.0026, 0.0026, 0.0026, 0.0005, sx * 0.0054, 0.094, 0.016, 0, 0, 0, 0.0004);

  // Tactical ribbed Galil handguard + upper gas tube cover
  const galilHgRings = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const swell = Math.sin(t * Math.PI) * 0.006;
    galilHgRings.push(MeshBuilder.rectRing(0.048 + swell, 0.052 + swell * 0.5, 0.009, 2, 0, 0.025, lerp(-0.275, -0.488, t)));
  }
  handguard.addLoft(galilHgRings, { capStart: true, capEnd: true, uvScale: 4.5 });
  for (let i = 0; i < 6; i++) addCrispBox(darkPoly, 0.053, 0.009, 0.014, 0.002, 0, 0.028, -0.305 - i * 0.030);
  metal.addBevelBox(0.046, 0.050, 0.014, 0.006, 0, 0.026, -0.274);
  metal.addBevelBox(0.044, 0.048, 0.014, 0.006, 0, 0.026, -0.492);
  metal.addLatheZ([[-0.260, 0.0115], [-0.545, 0.0108]], 14, 0, 0.072, 0);

  // Gas block, heavy barrel, tall hooded front sight tower, birdcage flash hider
  receiver.addBevelBox(0.022, 0.046, 0.030, 0.004, 0, 0.056, -0.555, 0.25);
  metal.addLatheZ([[-0.488, 0.0112], [-0.718, 0.0098]], 16, 0, 0.036, 0);
  addBirdcageFlashHider(metal, darkPoly, 0.036, -0.716, 0.054, 0.0124);
  receiver.addBevelBox(0.020, 0.048, 0.026, 0.003, 0, 0.062, -0.680);
  // Circular Galil front sight hood
  metal.addLatheZ([[-0.671, 0.0105], [-0.689, 0.0105]], 16, 0, 0.088, 0, { capStart: false, capEnd: false });
  glow.addBevelBox(0.0030, 0.0036, 0.0036, 0.0006, 0, 0.088, -0.680, 0, 0, 0, 0.0004);

  // Signature Galil twin-tube side-folding metal buttstock
  metal.addBevelBox(0.038, 0.054, 0.024, 0.004, 0, 0.026, 0.040);
  metal.addCylAxis([0, 0.040, 0.048], [0, 0.026, 0.280], 0.0085, 0.0082, 12);
  metal.addCylAxis([0, 0.004, 0.048], [0, -0.042, 0.280], 0.0082, 0.0080, 12);
  metal.addCylAxis([0, 0.032, 0.165], [0, -0.020, 0.165], 0.006, 0.006, 8);
  pad.addBevelBox(0.036, 0.098, 0.022, 0.005, 0, -0.008, 0.288);

  // Pistol grip
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.095, zTop: -0.015, zBot: 0.014, w: 0.030, d: 0.044 });

  // Curved 35-rd Galil steel magazine
  addCurvedRibbedMag(magMat, { steps: 12, radCurve: 0.38, maxAng: 0.62, wTop: 0.026, wBot: 0.025, dTop: 0.070, dBot: 0.067, ribs: true });

  // Iconic vertically upturned Galil charging handle
  chrome.addBevelBox(0.010, 0.014, 0.074, 0.0025, 0, 0, 0.014);
  chrome.addCylAxis([0.004, 0, -0.014], [0.022, 0.003, -0.014], 0.0042, 0.0040, 10);
  chrome.addCylAxis([0.022, 0.002, -0.014], [0.022, 0.022, -0.014], 0.0044, 0.0052, 10);

  return exportWeaponGLB({
    id: 'galil',
    rootName: 'GALIL_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.006, -0.170],
    boltPos: [0.020, 0.060, -0.178],
    muzzlePos: [0, 0.036, -0.774],
    ejectPos: [0.030, 0.060, -0.110],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, 0.002, -0.370],
  });
}

// ============================================================================
//  7. FAMAS (French Bullpup "Clarion" Rifle w/ High Carry Handle & Folded Bipod)
// ============================================================================
function buildFAMAS() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Monolithic bullpup fiberglass body + cheek piece + buttpad
  poly.addLoft([
    MeshBuilder.rectRing(0.042, 0.056, 0.008, 2, 0, 0.030, -0.345),
    MeshBuilder.rectRing(0.046, 0.062, 0.008, 2, 0, 0.030, -0.150),
    MeshBuilder.rectRing(0.048, 0.074, 0.009, 2, 0, 0.032, 0.060),
    MeshBuilder.rectRing(0.048, 0.088, 0.009, 2, 0, 0.026, 0.215),
    MeshBuilder.rectRing(0.048, 0.094, 0.008, 2, 0, 0.022, 0.256),
  ], { capStart: true, capEnd: true, uvScale: 4.2 });
  // Cheek rest saddle & rubber buttpad
  metal.addLoft([
    MeshBuilder.rectRing(0.042, 0.022, 0.007, 2, 0, 0.074, 0.095, 0, 0.005),
    MeshBuilder.rectRing(0.044, 0.024, 0.007, 2, 0, 0.074, 0.246, 0, 0.005),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  pad.addBevelBox(0.050, 0.098, 0.022, 0.006, 0, 0.022, 0.268);

  // Iconic towering FAMAS "Clarion" carry handle / sight bridge via Extrude2D with dual arch cutouts
  const handleOuter = [
    [0.125, 0.064], [0.105, 0.132], [-0.242, 0.132], [-0.258, 0.058],
    [-0.220, 0.058], [0.115, 0.060],
  ];
  const archRear = [[0.078, 0.072], [0.066, 0.112], [-0.042, 0.112], [-0.042, 0.072]];
  const archFront = [[-0.078, 0.072], [-0.078, 0.112], [-0.205, 0.112], [-0.218, 0.072]];
  poly.addExtrude2D(handleOuter, 0.024, 0.0028, [archRear, archFront], { axis: 'x' });
  // Top Picatinny rail teeth along carry handle + tall protected rear & front sights
  addPicatinnyRail(metal, 0.090, -0.215, 0.130, 0.024, 9, 0.0075);
  metal.addBevelBox(0.016, 0.022, 0.018, 0.002, 0, 0.144, 0.105);
  metal.addBevelBox(0.014, 0.022, 0.016, 0.002, 0, 0.144, -0.226);
  glow.addBevelBox(0.0030, 0.0036, 0.0036, 0.0006, 0, 0.152, -0.226, 0, 0, 0, 0.0004);
  for (const sx of [-1, 1]) glow.addBevelBox(0.0024, 0.0024, 0.0024, 0.0005, sx * 0.0048, 0.150, 0.113, 0, 0, 0, 0.0004);

  // Forend cooling louvers & signature folded twin steel bipod legs along flanks
  for (let i = 0; i < 4; i++) darkPoly.addBevelBox(0.049, 0.012, 0.015, 0.002, 0, 0.036, -0.180 - i * 0.038);
  for (const sx of [-1, 1]) {
    metal.addCylAxis([sx * 0.028, 0.052, -0.325], [sx * 0.028, 0.052, -0.055], 0.0058, 0.0052, 10);
    metal.addBevelBox(0.008, 0.016, 0.018, 0.002, sx * 0.028, 0.052, -0.322);
    darkPoly.addBevelBox(0.010, 0.014, 0.016, 0.002, sx * 0.029, 0.052, -0.054);
  }

  // Stepped barrel with rifle-grenade rings + slotted flash hider
  metal.addLatheZ([
    [-0.340, 0.0110], [-0.415, 0.0102], [-0.422, 0.0125], [-0.432, 0.0102],
    [-0.455, 0.0125], [-0.464, 0.0100], [-0.544, 0.0098],
  ], 18, 0, 0.042, 0);
  addBirdcageFlashHider(metal, darkPoly, 0.042, -0.544, 0.054, 0.0126);

  // Ergonomic grip + French full-hand winter trigger guard + curved trigger
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.095, zTop: -0.010, zBot: 0.014, w: 0.029, d: 0.042 });
  darkPoly.addBevelBox(0.010, 0.009, 0.130, 0.002, 0, -0.084, -0.068);
  darkPoly.addBevelBox(0.010, 0.086, 0.011, 0.002, 0, -0.042, -0.128);
  metal.addBevelBox(0.005, 0.024, 0.007, 0.002, 0, -0.024, -0.058, -0.22);

  // Centered charging handle nested cleanly under the carry handle arch
  chrome.addBevelBox(0.014, 0.014, 0.040, 0.003, 0, 0, 0);
  chrome.addBevelBox(0.022, 0.006, 0.012, 0.002, 0, 0.008, -0.010);

  // Rear straight 25-rd steel FAMAS magazine
  magMat.addLoft([
    MeshBuilder.rectRingY(0.026, 0.062, 0.0035, 2, 0, 0.004, 0),
    MeshBuilder.rectRingY(0.026, 0.062, 0.0035, 2, 0, -0.146, -0.012),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  magMat.addBevelBox(0.030, 0.009, 0.068, 0.0025, 0, -0.150, -0.013, -0.08);
  for (const sx of [-1, 1]) magMat.addBevelBox(0.003, 0.130, 0.012, 0.001, sx * 0.013, -0.072, -0.006, -0.08);

  return exportWeaponGLB({
    id: 'famas',
    rootName: 'FAMAS_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.018, 0.118],
    boltPos: [0, 0.088, -0.140],
    muzzlePos: [0, 0.042, -0.602],
    ejectPos: [0.028, 0.055, 0.100],
    gripPos: [0, -0.048, 0.0],
    guardPos: [0, 0.002, -0.250],
  });
}

// ============================================================================
//  8. AWP (Accuracy International L96A1 / AWM Magnum Sniper Rifle)
// ============================================================================
function buildAWP() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const olive = body.get('Primary_olive');
  const receiver = body.get('Primary_steel_machined');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const pad = body.get('Grip_polymer_mil');
  const lens = body.get('Keep_optic_lens');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');
  const boltKnob = bolt.get('Accent_steel_machined');

  // Iconic Olive-Drab AI L96A1 Chassis Forend (smooth sculpted taper)
  olive.addLoft([
    MeshBuilder.rectRing(0.046, 0.048, 0.011, 2, 0, 0.018, -0.520),
    MeshBuilder.rectRing(0.056, 0.058, 0.012, 2, 0, 0.016, -0.340),
    MeshBuilder.rectRing(0.058, 0.064, 0.012, 2, 0, 0.016, -0.140),
    MeshBuilder.rectRing(0.054, 0.062, 0.011, 2, 0, 0.016, 0.042),
  ], { capStart: true, capEnd: true, uvScale: 3.8 });
  // Side chassis fastener bolts
  for (const bz of [-0.46, -0.32, -0.16, 0.00]) metal.addRivetX(-0.0295, 0.0295, 0.022, bz, 0.0032, 8);

  // Iconic Hollowed Thumbhole Sniper Buttstock (true 2D extrusion with thumbhole & monopod cut!)
  const awpStockOuter = [
    [0.036, 0.044], [0.362, 0.046], [0.364, -0.080], [0.305, -0.080],
    [0.245, -0.052], [0.105, -0.095], [0.012, -0.098], [-0.018, -0.012],
    [0.010, 0.040],
  ];
  const thumbHole = [
    [0.062, 0.016], [0.175, 0.014], [0.172, -0.044], [0.088, -0.058], [0.052, -0.020],
  ];
  olive.addExtrude2D(awpStockOuter, 0.048, 0.006, [thumbHole], { axis: 'x' });
  // Adjustable contoured cheek riser + spacer stack + heavy rubber recoil buttpad
  pad.addBevelBox(0.052, 0.024, 0.140, 0.008, 0, 0.056, 0.235);
  metal.addRivetX(-0.028, 0.028, 0.040, 0.200, 0.004, 8);
  metal.addRivetX(-0.028, 0.028, 0.040, 0.275, 0.004, 8);
  pad.addBevelBox(0.052, 0.134, 0.024, 0.006, 0, -0.016, 0.376);
  // Trigger guard + precision match trigger
  addTriggerGroup(darkPoly, metal, -0.072, 0.002, -0.008, -0.042, 0.013);

  // Folded twin-leg bipod tucked cleanly under forend
  addFoldedBipod(metal, 0.024, -0.018, -0.495, -0.275, 0.0062);

  // Flat-sided machined AI sniper action receiver + top scope rail
  receiver.addLoft([
    MeshBuilder.rectRing(0.044, 0.050, 0.006, 2, 0, 0.052, 0.062),
    MeshBuilder.rectRing(0.046, 0.052, 0.006, 2, 0, 0.052, -0.175),
    MeshBuilder.rectRing(0.036, 0.042, 0.006, 2, 0, 0.050, -0.205),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  addPicatinnyRail(metal, 0.045, -0.175, 0.076, 0.022, 8, 0.008);

  // Heavy free-floating fluted magnum barrel + massive dual-chamber ported muzzle brake
  metal.addLatheZ([
    [-0.195, 0.0165], [-0.265, 0.0148], [-0.520, 0.0132],
    [-0.860, 0.0118], [-0.922, 0.0116],
  ], 20, 0, 0.050, 0);
  // Massive AI dual-baffle rectangular muzzle brake
  metal.addBevelBox(0.032, 0.028, 0.076, 0.004, 0, 0.050, -0.960);
  for (const bz of [-0.942, -0.972]) {
    darkPoly.addBevelBox(0.034, 0.014, 0.016, 0.002, 0, 0.050, bz);
  }
  darkPoly.addLatheZ([[-0.994, 0.0068], [-1.002, 0.0068]], 12, 0, 0.050, 0);

  // Flagship Schmidt & Bender PMII 10x/12x Sniper Scope
  addTelescopicScope(darkPoly, metal, lens, {
    y: 0.120, zCenter: -0.070,
    tubeR: 0.0175, objR: 0.0315, eyeR: 0.0255,
    zObj: -0.296, zEye: 0.144,
    ringZs: [-0.145, 0.015], ringBaseY: 0.082,
    turretR: 0.0115, turretH: 0.025, segs: 20,
  });

  // 10-rd magnum detachable box magazine
  magMat.addLoft([
    MeshBuilder.rectRingY(0.036, 0.078, 0.004, 2, 0, 0.008, 0),
    MeshBuilder.rectRingY(0.036, 0.078, 0.004, 2, 0, -0.044, 0),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  magMat.addBevelBox(0.040, 0.010, 0.084, 0.003, 0, -0.048, 0);

  // Rotating straight-pull sniper bolt (pivoted at (0.024, 0.055, 0.030) for rotation.z lift!)
  chrome.addLatheZ([[0.014, 0.0095], [-0.072, 0.0095]], 12, -0.016, 0, 0);
  chrome.addTube([
    [-0.006, 0, 0],
    [0.018, -0.004, 0.002],
    [0.034, -0.016, 0.004],
    [0.042, -0.026, 0.004],
  ], 0.0048, 10);
  boltKnob.addSphere(0.045, -0.029, 0.004, 0.0125, 0.0115, 0.0125, 14, 10);

  return exportWeaponGLB({
    id: 'awp',
    rootName: 'AWP_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.020, -0.080],
    boltPos: [0.024, 0.055, 0.030],
    muzzlePos: [0, 0.050, -1.004],
    ejectPos: [0.030, 0.060, -0.040],
    gripPos: [0, -0.050, 0.020],
    guardPos: [0, -0.012, -0.300],
  });
}

// ============================================================================
//  9. SSG 08 (Steyr Scout / SSG 08 Lightweight Tactical Sniper)
// ============================================================================
function buildSSG08() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const chassis = body.get('Primary_polymer_mil');
  const receiver = body.get('Primary_steel_machined');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const lens = body.get('Keep_optic_lens');
  const magMat = mag.get('Accent_steel_stamped');
  const chrome = bolt.get('Keep_bolt_chrome');
  const boltKnob = bolt.get('Accent_steel_machined');

  // Lightweight ventilated tactical forend & main bedding chassis
  chassis.addLoft([
    MeshBuilder.rectRing(0.040, 0.044, 0.008, 2, 0, 0.022, -0.440),
    MeshBuilder.rectRing(0.048, 0.052, 0.009, 2, 0, 0.020, -0.250),
    MeshBuilder.rectRing(0.048, 0.056, 0.009, 2, 0, 0.020, 0.032),
  ], { capStart: true, capEnd: true, uvScale: 4.2 });
  // Side cooling slots & short accessory side rails on forend
  for (let i = 0; i < 4; i++) darkPoly.addBevelBox(0.050, 0.010, 0.022, 0.002, 0, 0.028, -0.220 - i * 0.050);
  for (const sx of [-1, 1]) metal.addBevelBox(0.006, 0.012, 0.110, 0.002, sx * 0.024, 0.012, -0.355);

  // Skeletonized lightweight folding buttstock (Extrude2D with weight-saving cutout)
  const ssgStockOuter = [
    [0.032, 0.042], [0.312, 0.042], [0.314, -0.068], [0.272, -0.068],
    [0.195, -0.044], [0.032, -0.004],
  ];
  const ssgHole = [
    [0.068, 0.024], [0.268, 0.020], [0.268, -0.040], [0.068, 0.008],
  ];
  chassis.addExtrude2D(ssgStockOuter, 0.036, 0.004, [ssgHole], { axis: 'x' });
  // Adjustable cheekpiece & rubber buttpad + ergonomic pistol grip
  pad.addBevelBox(0.042, 0.020, 0.125, 0.006, 0, 0.052, 0.195);
  pad.addBevelBox(0.042, 0.116, 0.020, 0.006, 0, -0.013, 0.322);
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.095, zTop: 0.002, zBot: 0.028, w: 0.030, d: 0.044 });
  addTriggerGroup(darkPoly, metal, -0.064, 0.002, -0.006, -0.038, 0.011);

  // Sleek machined precision receiver + Picatinny rail
  receiver.addLoft([
    MeshBuilder.rectRing(0.038, 0.044, 0.006, 2, 0, 0.050, 0.048),
    MeshBuilder.rectRing(0.042, 0.048, 0.006, 2, 0, 0.050, -0.175),
    MeshBuilder.rectRing(0.034, 0.038, 0.006, 2, 0, 0.049, -0.198),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  addPicatinnyRail(metal, 0.035, -0.175, 0.072, 0.021, 8, 0.0075);

  // Free-floating slim precision barrel + 3-chamber tactical brake
  metal.addLatheZ([
    [-0.190, 0.0138], [-0.460, 0.0116], [-0.832, 0.0102],
  ], 18, 0, 0.050, 0);
  metal.addLatheZ([
    [-0.830, 0.0128], [-0.836, 0.0148], [-0.888, 0.0148], [-0.896, 0.0130],
  ], 16, 0, 0.050, 0);
  for (const bz of [-0.848, -0.864, -0.880]) darkPoly.addBevelBox(0.031, 0.008, 0.007, 0.001, 0, 0.050, bz);
  darkPoly.addLatheZ([[-0.892, 0.0058], [-0.900, 0.0058]], 12, 0, 0.050, 0);

  // Lightweight long-range variable sniper optic
  addTelescopicScope(darkPoly, metal, lens, {
    y: 0.112, zCenter: -0.060,
    tubeR: 0.0155, objR: 0.0260, eyeR: 0.0235,
    zObj: -0.246, zEye: 0.120,
    ringZs: [-0.130, 0.018], ringBaseY: 0.078,
    turretR: 0.0095, turretH: 0.020, segs: 18,
  });

  // Compact 10-rd detachable box magazine
  magMat.addLoft([
    MeshBuilder.rectRingY(0.032, 0.064, 0.004, 2, 0, 0.006, 0),
    MeshBuilder.rectRingY(0.032, 0.064, 0.004, 2, 0, -0.048, 0),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  magMat.addBevelBox(0.036, 0.009, 0.070, 0.003, 0, -0.052, 0);

  // Rotating bolt + teardrop knob (pivoted at (0.022, 0.054, 0.030))
  chrome.addLatheZ([[0.012, 0.0085], [-0.065, 0.0085]], 12, -0.015, 0, 0);
  chrome.addTube([
    [-0.006, 0, 0],
    [0.016, -0.004, 0.002],
    [0.032, -0.015, 0.004],
    [0.040, -0.022, 0.004],
  ], 0.0044, 10);
  boltKnob.addSphere(0.042, -0.024, 0.004, 0.0108, 0.0105, 0.0115, 14, 10);

  return exportWeaponGLB({
    id: 'ssg08',
    rootName: 'SSG08_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.022, -0.100],
    boltPos: [0.022, 0.054, 0.030],
    muzzlePos: [0, 0.050, -0.902],
    ejectPos: [0.030, 0.060, -0.040],
    gripPos: [0, -0.050, 0.015],
    guardPos: [0, -0.010, -0.300],
  });
}

// ============================================================================
//  10. P90 (FN P90 Ergonomic Bullpup PDW w/ Reflex Sight & Top 50-rd Mag)
// ============================================================================
function buildP90() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const pad = body.get('Grip_polymer_mil');
  const reflexLens = body.get('Keep_reflex_lens');
  const redDot = body.get('Keep_tritium_red');
  const magMat = mag.get('Accent_polymer_mil');
  const magBrass = mag.get('Accent_brass');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Iconic ergonomic twin-hole FN P90 bullpup body via Extrude2D with both thumbhole & foregrip cutouts!
  const p90Outer = [
    [0.160, 0.056], [0.164, -0.056], [0.045, -0.088], [-0.012, -0.088],
    [-0.140, -0.072], [-0.252, -0.054], [-0.316, -0.024], [-0.326, 0.026],
    [-0.312, 0.056], [0.152, 0.058],
  ];
  const rearThumbHole = [
    [0.118, 0.014], [0.116, -0.036], [0.032, -0.052], [0.016, 0.012],
  ];
  const frontGripHole = [
    [-0.036, 0.010], [-0.042, -0.064], [-0.152, -0.052], [-0.158, 0.008],
  ];
  poly.addExtrude2D(p90Outer, 0.046, 0.007, [rearThumbHole, frontGripHole], { axis: 'x' });

  // Sculpted side ergonomic cheek plates, textured buttstock flutes & curved rubber buttpad
  for (const sx of [-1, 1]) {
    poly.addBevelBox(0.006, 0.046, 0.175, 0.005, sx * 0.024, 0.024, 0.045);
    // Molded forward hand-stop flanges & side grip panels
    poly.addBevelBox(0.006, 0.028, 0.088, 0.004, sx * 0.024, -0.026, -0.210);
    // Rear stock sling slot reinforcement ribs & cheek serrations
    for (let i = 0; i < 4; i++) {
      addCrispBox(darkPoly, 0.004, 0.012, 0.016, 0.001, sx * 0.0255, 0.030, 0.068 + i * 0.022);
    }
  }
  // Curved ergonomic buttpad with grooved recoil texture + rear sling swivel bar
  pad.addLoft([
    MeshBuilder.rectRing(0.046, 0.114, 0.008, 2, 0, 0.000, 0.162),
    MeshBuilder.rectRing(0.048, 0.118, 0.008, 2, 0, -0.001, 0.176),
    MeshBuilder.rectRing(0.044, 0.110, 0.007, 2, 0, -0.002, 0.184),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  metal.addCylAxis([-0.024, -0.032, 0.145], [0.024, -0.032, 0.145], 0.0032, 0.0032, 8);
  // Bottom downward ejection chute + rotary S-1-A fire selector wheel + sculpted trigger
  darkPoly.addBevelBox(0.030, 0.014, 0.072, 0.003, 0, -0.062, 0.062);
  metal.addLatheZ([[-0.132, 0.0085], [-0.144, 0.0085]], 12, 0, -0.034, 0);
  const p90Trig = [[-0.144, 0.002], [-0.158, 0.002], [-0.162, -0.026], [-0.148, -0.026]];
  darkPoly.addExtrude2D(p90Trig, 0.010, 0.0014, [], { axis: 'x' });
  // Forward handstop lip under barrel shroud
  darkPoly.addBevelBox(0.034, 0.018, 0.022, 0.004, 0, -0.024, -0.312, 0.3);

  // Upper machined receiver bridge, top mag cradle walls & twin side Picatinny accessory rails
  metal.addLoft([
    MeshBuilder.rectRing(0.036, 0.044, 0.005, 2, 0, 0.064, -0.214),
    MeshBuilder.rectRing(0.038, 0.044, 0.005, 2, 0, 0.065, -0.268),
    MeshBuilder.rectRing(0.032, 0.038, 0.005, 2, 0, 0.062, -0.312),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  // Twin side mag-release sliding latches & receiver bed rails
  for (const sx of [-1, 1]) {
    darkPoly.addBevelBox(0.008, 0.018, 0.032, 0.003, sx * 0.024, 0.066, 0.044);
    metal.addBevelBox(0.005, 0.012, 0.255, 0.002, sx * 0.022, 0.056, -0.080);
    // Side accessory Picatinny rail + 5 cross lugs
    metal.addBevelBox(0.007, 0.014, 0.072, 0.0015, sx * 0.022, 0.072, -0.264);
    for (let i = 0; i < 5; i++) {
      addCrispBox(darkPoly, 0.004, 0.016, 0.008, 0.0008, sx * 0.026, 0.072, -0.236 - i * 0.014);
    }
    metal.addBevelBox(0.005, 0.028, 0.062, 0.0014, sx * 0.013, 0.104, -0.256);
  }
  // Open hollow reflex sight hood + adjustment turrets + emitter + blue glass + glowing red dot
  metal.addBevelBox(0.032, 0.012, 0.084, 0.002, 0, 0.088, -0.258);
  metal.addBevelBox(0.031, 0.005, 0.062, 0.0015, 0, 0.118, -0.256);
  metal.addCylAxis([0.014, 0.096, -0.240], [0.020, 0.096, -0.240], 0.0035, 0.0035, 8);
  metal.addCylAxis([0, 0.118, -0.240], [0, 0.123, -0.240], 0.0035, 0.0035, 8);
  addCrispBox(darkPoly, 0.007, 0.004, 0.008, 0.001, 0, 0.094, -0.236);
  // Transparent blue-coated reflex glass pane (double-sided material)
  const g0 = reflexLens.addVertex(-0.010, 0.093, -0.256, 0, 0, 1, 0, 0);
  const g1 = reflexLens.addVertex( 0.010, 0.093, -0.256, 0, 0, 1, 1, 0);
  const g2 = reflexLens.addVertex( 0.010, 0.113, -0.256, 0, 0, 1, 1, 1);
  const g3 = reflexLens.addVertex(-0.010, 0.113, -0.256, 0, 0, 1, 0, 1);
  reflexLens.addQuad(g0, g1, g2, g3);
  // Floating glowing red-dot reticle
  redDot.addDiscZ(0, 0.103, -0.2545, 0.0018, 12, true);

  // Shrouded compact barrel + iconic angled twin-port FN P90 compensator
  metal.addLatheZ([
    [-0.315, 0.0135], [-0.355, 0.0114], [-0.362, 0.0144], [-0.424, 0.0138],
  ], 18, 0, 0.032, 0, { slantEnd: 0.48 });
  darkPoly.addLatheZ([[-0.420, 0.0052], [-0.428, 0.0052]], 12, 0, 0.032, 0);

  // Top-mounted horizontal 50-rd P90 magazine (helical feed wheel + 10 visible 5.7mm brass rounds!)
  magMat.addLoft([
    MeshBuilder.rectRing(0.038, 0.022, 0.005, 2, 0, 0, 0.120),
    MeshBuilder.rectRing(0.041, 0.025, 0.006, 2, 0, 0, 0.000),
    MeshBuilder.rectRing(0.039, 0.025, 0.005, 2, 0, 0, -0.118),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  // Brass 5.7mm cartridge stack visible along top magazine spine + rotary feed drum at front
  for (let i = 0; i < 10; i++) {
    magBrass.addCylAxis([-0.016, 0.010, 0.086 - i * 0.018], [0.016, 0.010, 0.086 - i * 0.018], 0.0038, 0.0030, 8);
  }
  magMat.addLatheY([[-0.012, 0.016], [0.012, 0.016]], 14, 0, 0, -0.096);
  magMat.addBevelBox(0.044, 0.014, 0.018, 0.003, 0, 0.002, 0.114);

  // Forward ambidextrous charging knob
  chrome.addBevelBox(0.010, 0.012, 0.028, 0.0025, 0, 0, 0);
  chrome.addCylAxis([0.002, 0, 0], [0.012, 0, 0], 0.0045, 0.0042, 8);

  return exportWeaponGLB({
    id: 'p90',
    rootName: 'P90_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, 0.068, -0.080],
    boltPos: [0.022, 0.048, -0.220],
    muzzlePos: [0, 0.032, -0.430],
    ejectPos: [0.010, -0.035, 0.040],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, -0.032, -0.200],
  });
}

// ============================================================================
//  11. MP9 (B&T MP9 Compact Tactical SMG w/ Foregrip & Folded Side Stock)
// ============================================================================
function buildMP9() {
  const body = createSlotPool();
  const mag = createSlotPool();
  const bolt = createSlotPool();

  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const darkPoly = body.get('Accent_polymer_mil');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const glow = body.get('Keep_tritium_green');
  const magMat = mag.get('Accent_polymer_mil');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Compact faceted B&T MP9 upper & lower polymer receiver
  poly.addLoft([
    MeshBuilder.rectRing(0.038, 0.056, 0.006, 2, 0, 0.032, 0.042),
    MeshBuilder.rectRing(0.042, 0.062, 0.007, 2, 0, 0.032, -0.010),
    MeshBuilder.rectRing(0.042, 0.062, 0.007, 2, 0, 0.032, -0.185),
    MeshBuilder.rectRing(0.036, 0.054, 0.006, 2, 0, 0.032, -0.205),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  // Side grip serrations, controls, sling mount & right accessory Picatinny rail
  for (let i = 0; i < 4; i++) addCrispBox(darkPoly, 0.045, 0.008, 0.010, 0.0015, 0, 0.042, -0.125 - i * 0.018);
  metal.addBevelBox(0.007, 0.014, 0.072, 0.002, 0.023, 0.026, -0.145);
  for (let i = 0; i < 5; i++) addCrispBox(darkPoly, 0.004, 0.015, 0.008, 0.0008, 0.027, 0.026, -0.116 - i * 0.014);
  metal.addRivetX(-0.023, 0.023, 0.014, -0.025, 0.0036, 8);
  metal.addRivetX(-0.023, 0.023, 0.014, -0.165, 0.0036, 8);
  // Ejection port dust rim & bolt catch
  darkPoly.addBevelBox(0.004, 0.018, 0.042, 0.0015, 0.022, 0.046, -0.068);
  darkPoly.addBevelBox(0.005, 0.012, 0.022, 0.0015, -0.022, 0.024, -0.042);

  // Full-length top Picatinny rail + 3-dot tritium low-profile sights
  addPicatinnyRail(metal, 0.020, -0.195, 0.062, 0.023, 8, 0.008);
  darkPoly.addBevelBox(0.018, 0.012, 0.014, 0.002, 0, 0.078, 0.006);
  darkPoly.addBevelBox(0.008, 0.013, 0.012, 0.0015, 0, 0.079, -0.188);
  addCrispBox(glow, 0.0030, 0.0032, 0.0036, 0.0006, 0, 0.085, -0.187);
  for (const sx of [-1, 1]) addCrispBox(glow, 0.0026, 0.0026, 0.0028, 0.0005, sx * 0.0055, 0.081, 0.010);

  // Threaded barrel + iconic B&T 3-lug suppressor mount muzzle
  metal.addLatheZ([
    [-0.200, 0.0115], [-0.245, 0.0105], [-0.252, 0.0132], [-0.282, 0.0130], [-0.288, 0.0112],
  ], 16, 0, 0.035, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    addCrispBox(metal, 0.004, 0.004, 0.010, 0.001, Math.cos(a) * 0.013, 0.035 + Math.sin(a) * 0.013, -0.268, 0, 0, a);
  }
  darkPoly.addLatheZ([[-0.284, 0.0052], [-0.290, 0.0052]], 10, 0, 0.035, 0);

  // Integrated forward vertical foregrip & oversized tactical trigger guard
  addContouredGrip(darkPoly, poly, { yTop: 0.004, yBot: -0.068, zTop: -0.168, zBot: -0.160, w: 0.026, d: 0.030, steps: 6, segs: 12 });
  addTriggerGroup(darkPoly, metal, -0.118, -0.025, 0.002, -0.026, 0.012);

  // Contoured angled pistol grip (houses magazine well)
  addContouredGrip(grip, poly, { yTop: 0.002, yBot: -0.104, zTop: -0.010, zBot: 0.010, w: 0.032, d: 0.046 });

  // Iconic right-side folded B&T skeleton polymer buttstock
  darkPoly.addBevelBox(0.014, 0.036, 0.020, 0.003, 0.022, 0.020, 0.044);
  darkPoly.addBevelBox(0.010, 0.018, 0.145, 0.003, 0.027, 0.014, 0.105);
  pad.addBevelBox(0.024, 0.062, 0.016, 0.004, 0.026, 0.006, 0.175);

  // Extended 30-rd angled stick magazine
  magMat.addLoft([
    MeshBuilder.rectRingY(0.025, 0.038, 0.0035, 2, 0, 0.010, 0),
    MeshBuilder.rectRingY(0.025, 0.038, 0.0035, 2, 0, -0.072, 0.014),
  ], { capStart: true, capEnd: true, uvScale: 5.5 });
  magMat.addBevelBox(0.029, 0.010, 0.044, 0.003, 0, -0.076, 0.015, 0.18);

  // Reciprocating bolt / charging latch
  chrome.addBevelBox(0.010, 0.011, 0.028, 0.0025, 0, 0, 0);

  return exportWeaponGLB({
    id: 'mp9',
    rootName: 'MP9_Root',
    bodyPool: body,
    magPool: mag,
    boltPool: bolt,
    magPos: [0, -0.105, 0.010],
    boltPos: [0.022, 0.048, -0.070],
    muzzlePos: [0, 0.035, -0.292],
    ejectPos: [0.025, 0.050, -0.060],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, -0.055, -0.168],
  });
}

// ============================================================================
//  12. NOVA (Benelli Nova Pump-Action 12ga Shotgun w/ Sliding Ribbed Pump)
// ============================================================================
function buildNova() {
  const body = createSlotPool();
  const pump = createSlotPool();
  const bolt = createSlotPool();

  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const tube = body.get('Accent_steel_stamped');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const redSight = body.get('Keep_tritium_red');
  const chrome = bolt.get('Keep_bolt_chrome');
  const pumpBody = pump.get('Primary_polymer_mil');
  const pumpGrip = pump.get('Grip_grip_checkered');
  const pumpMetal = pump.get('Accent_steel_machined');

  // Sleek monolithic Benelli Nova sculpted receiver flowing seamlessly into buttstock
  poly.addLoft([
    MeshBuilder.rectRing(0.044, 0.058, 0.011, 2, 0, 0.032, -0.258, 0, 0.006),
    MeshBuilder.rectRing(0.048, 0.064, 0.012, 2, 0, 0.032, -0.120, 0, 0.007),
    MeshBuilder.rectRing(0.044, 0.056, 0.012, 2, 0, 0.026, 0.008, 0.06, 0.005),
    MeshBuilder.rectRing(0.034, 0.048, 0.012, 2, 0, 0.010, 0.064, 0.14),
    MeshBuilder.rectRing(0.038, 0.066, 0.012, 2, 0, -0.004, 0.135, 0.14),
    MeshBuilder.rectRing(0.042, 0.090, 0.012, 2, 0, -0.020, 0.225, 0.14),
    MeshBuilder.rectRing(0.044, 0.106, 0.010, 2, 0, -0.032, 0.274, 0.14),
  ], { capStart: true, capEnd: true, uvScale: 3.8 });
  // Thick ventilated rubber recoil buttpad + sling studs + side receiver flutes + safety
  pad.addLoft([
    MeshBuilder.rectRing(0.044, 0.106, 0.008, 2, 0, -0.032, 0.274, 0.14),
    MeshBuilder.rectRing(0.046, 0.110, 0.008, 2, 0, -0.035, 0.292, 0.14),
    MeshBuilder.rectRing(0.042, 0.104, 0.007, 2, 0, -0.036, 0.298, 0.14),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });
  // Receiver side sculptural recessed channels & ejection port surround
  for (const sx of [-1, 1]) {
    body.get('Accent_polymer_mil').addBevelBox(0.004, 0.016, 0.145, 0.002, sx * 0.0235, 0.024, -0.132);
  }
  body.get('Accent_polymer_mil').addBevelBox(0.005, 0.024, 0.068, 0.002, 0.0235, 0.042, -0.112);
  metal.addRivetX(-0.025, 0.025, 0.014, -0.056, 0.0032, 8);
  metal.addRivetX(-0.025, 0.025, 0.014, -0.102, 0.0032, 8);
  metal.addRivetX(-0.016, 0.016, -0.014, -0.095, 0.0038, 8); // cross-bolt safety
  // Rear sling swivel & front cap swivel
  metal.addCylAxis([0, -0.072, 0.225], [0, -0.088, 0.228], 0.0042, 0.0042, 8);
  metal.addBevelBox(0.016, 0.006, 0.016, 0.002, 0, -0.090, 0.228);
  metal.addBevelBox(0.024, 0.008, 0.074, 0.003, 0, -0.002, -0.150); // bottom loading port lifter
  addTriggerGroup(poly, metal, -0.098, -0.032, 0.000, -0.028, 0.012);
  addContouredGrip(grip, null, { yTop: 0.002, yBot: -0.072, zTop: 0.010, zBot: 0.042, w: 0.032, d: 0.042, steps: 6, segs: 12 });

  // Heavy 12-gauge shotgun barrel + raised ventilated sighting rib + dual beads (brass mid + red fiber front)
  metal.addLatheZ([
    [-0.250, 0.0165], [-0.315, 0.0142], [-0.718, 0.0134],
    [-0.730, 0.0148], [-0.746, 0.0144],
  ], 20, 0, 0.048, 0);
  tube.addLatheZ([[-0.742, 0.0092], [-0.750, 0.0092]], 14, 0, 0.048, 0);
  // Ventilated sighting rib along barrel top (rail + 9 rib posts)
  metal.addBevelBox(0.010, 0.004, 0.475, 0.001, 0, 0.068, -0.495);
  for (let i = 0; i < 9; i++) {
    addCrispBox(metal, 0.008, 0.008, 0.016, 0.001, 0, 0.062, -0.275 - i * 0.054);
  }
  // Mid-barrel brass alignment bead + front fiber-optic sight hood
  body.get('Accent_brass').addSphere(0, 0.0725, -0.495, 0.0026, 0.0026, 0.0026, 10, 8);
  metal.addBevelBox(0.011, 0.009, 0.016, 0.002, 0, 0.072, -0.728);
  redSight.addLatheZ([[-0.720, 0.0032], [-0.734, 0.0032]], 10, 0, 0.076, 0);

  // Under-barrel 8-shell tubular magazine + knurled endcap + front swivel + barrel clamp
  tube.addLatheZ([
    [-0.252, 0.0124], [-0.655, 0.0124], [-0.662, 0.0148],
    [-0.692, 0.0148], [-0.698, 0.0118], [-0.706, 0.0082],
  ], 18, 0, 0.016, 0);
  metal.addBevelBox(0.028, 0.044, 0.020, 0.004, 0, 0.032, -0.635);
  metal.addCylAxis([0, 0.016, -0.704], [0, 0.004, -0.706], 0.0038, 0.0038, 8);

  // Sliding Ribbed Pump Forend (Pump node centered at [0, 0.012, -0.360])
  pumpBody.addLoft([
    MeshBuilder.rectRing(0.040, 0.042, 0.014, 2, 0, 0, 0.095),
    MeshBuilder.rectRing(0.048, 0.050, 0.016, 2, 0, 0, 0.055),
    MeshBuilder.rectRing(0.050, 0.052, 0.016, 2, 0, 0, -0.055),
    MeshBuilder.rectRing(0.044, 0.046, 0.014, 2, 0, 0, -0.095),
  ], { capStart: true, capEnd: true, uvScale: 5.0 });
  // 8 deep annular ergonomic pump grip grooves + mag-cutoff button under pump
  for (let i = 0; i < 8; i++) {
    const z = -0.078 + i * 0.022;
    pumpGrip.addLatheZ([[z + 0.005, 0.0274], [z - 0.005, 0.0274]], 16, 0, 0, 0);
  }
  pumpMetal.addCylAxis([0, -0.026, -0.068], [0, -0.032, -0.068], 0.0055, 0.0055, 10);
  // Twin steel action bars sliding into receiver
  for (const sx of [-1, 1]) {
    pumpMetal.addBevelBox(0.004, 0.010, 0.135, 0.001, sx * 0.018, 0.004, 0.115);
  }

  // Polished steel ejection-port bolt face
  chrome.addBevelBox(0.009, 0.020, 0.052, 0.0025, 0, 0, 0);

  return exportWeaponGLB({
    id: 'nova',
    rootName: 'NOVA_Root',
    bodyPool: body,
    boltPool: bolt,
    pumpPool: pump,
    boltPos: [0.022, 0.042, -0.110],
    pumpPos: [0, 0.012, -0.360],
    muzzlePos: [0, 0.048, -0.752],
    ejectPos: [0.030, 0.045, -0.110],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, 0.002, -0.360],
  });
}

// ============================================================================
//  13. XM1014 (Benelli M4 Tactical Auto-Shotgun w/ Side-Saddle 12ga Shells)
// ============================================================================
function buildXM1014() {
  const body = createSlotPool();
  const bolt = createSlotPool();

  const receiver = body.get('Primary_steel_machined');
  const poly = body.get('Primary_polymer_mil');
  const metal = body.get('Accent_steel_machined');
  const tube = body.get('Accent_steel_stamped');
  const darkPoly = body.get('Accent_polymer_mil');
  const redShell = body.get('Accent_red_shell');
  const brass = body.get('Accent_brass');
  const grip = body.get('Grip_grip_checkered');
  const pad = body.get('Grip_polymer_mil');
  const glow = body.get('Keep_tritium_green');
  const redSight = body.get('Keep_tritium_red');
  const chrome = bolt.get('Keep_bolt_chrome');

  // Rugged beveled Benelli M4 receiver
  receiver.addLoft([
    MeshBuilder.rectRing(0.044, 0.060, 0.007, 2, 0, 0.032, 0.025),
    MeshBuilder.rectRing(0.050, 0.068, 0.008, 2, 0, 0.032, -0.008),
    MeshBuilder.rectRing(0.050, 0.068, 0.008, 2, 0, 0.032, -0.225),
    MeshBuilder.rectRing(0.044, 0.060, 0.007, 2, 0, 0.032, -0.248),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });
  metal.addBevelBox(0.026, 0.008, 0.072, 0.003, 0, -0.003, -0.140); // loading gate
  addTriggerGroup(darkPoly, metal, -0.100, -0.032, -0.002, -0.030, 0.012);

  // Top Picatinny rail + protected ghost-ring rear sight with dual tritium dots
  addPicatinnyRail(metal, -0.010, -0.215, 0.066, 0.024, 9, 0.008);
  darkPoly.addBevelBox(0.022, 0.020, 0.020, 0.003, 0, 0.084, 0.004);
  for (const sx of [-1, 1]) {
    addCrispBox(darkPoly, 0.004, 0.016, 0.018, 0.001, sx * 0.0095, 0.094, 0.004);
    addCrispBox(glow, 0.0026, 0.0026, 0.0026, 0.0005, sx * 0.0056, 0.093, 0.013);
  }

  // Heavy tactical 12ga barrel + breacher choke + winged front sight w/ red fiber dot
  metal.addLatheZ([
    [-0.240, 0.0168], [-0.305, 0.0148], [-0.688, 0.0140],
    [-0.695, 0.0168], [-0.734, 0.0166], [-0.740, 0.0145],
  ], 18, 0, 0.050, 0);
  tube.addLatheZ([[-0.736, 0.0094], [-0.744, 0.0094]], 12, 0, 0.050, 0);
  darkPoly.addBevelBox(0.018, 0.022, 0.020, 0.003, 0, 0.072, -0.680);
  for (const sx of [-1, 1]) addCrispBox(darkPoly, 0.0035, 0.016, 0.016, 0.001, sx * 0.0078, 0.084, -0.680);
  addCrispBox(redSight, 0.0038, 0.0042, 0.0050, 0.0008, 0, 0.086, -0.679);

  // Full-length 7-rd tubular magazine + Benelli ARGO dual gas cylinders + barrel clamp
  tube.addLatheZ([[-0.242, 0.0132], [-0.665, 0.0132], [-0.672, 0.0150], [-0.696, 0.0145]], 16, 0, 0.016, 0);
  for (const sx of [-1, 1]) metal.addLatheZ([[-0.465, 0.0068], [-0.555, 0.0068]], 10, sx * 0.014, 0.036, 0);
  metal.addBevelBox(0.030, 0.048, 0.022, 0.004, 0, 0.032, -0.585);

  // Fixed ribbed tactical forend (non-pumping gas-operated)
  poly.addLoft([
    MeshBuilder.rectRing(0.048, 0.054, 0.011, 2, 0, 0.025, -0.248),
    MeshBuilder.rectRing(0.054, 0.060, 0.012, 2, 0, 0.024, -0.365),
    MeshBuilder.rectRing(0.048, 0.054, 0.011, 2, 0, 0.025, -0.478),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });
  for (let i = 0; i < 7; i++) addCrispBox(darkPoly, 0.056, 0.011, 0.012, 0.002, 0, 0.024, -0.275 - i * 0.030);

  // Signature Left-Side 4-Shell 12ga Side-Saddle Carrier (red hulls + brass rims)
  darkPoly.addBevelBox(0.008, 0.034, 0.114, 0.002, -0.028, 0.036, -0.120);
  for (let i = 0; i < 4; i++) {
    const sz = -0.156 + i * 0.024;
    // Ribbed red 12ga hull
    redShell.addLatheY([[0.008, 0.0076], [0.052, 0.0076]], 12, -0.0355, 0.004, sz);
    // Stepped brass rimmed base
    brass.addLatheY([[0.051, 0.0080], [0.063, 0.0080], [0.064, 0.0092], [0.066, 0.0092]], 12, -0.0355, 0.004, sz);
    // Retaining clip loop
    addCrispBox(darkPoly, 0.010, 0.016, 0.012, 0.002, -0.033, 0.036, sz);
  }

  // Iconic Benelli M4 Telescoping Skeleton Stock + Ergonomic Pistol Grip
  metal.addLatheZ([[0.022, 0.0155], [0.268, 0.0150]], 14, 0, 0.024, 0);
  poly.addLoft([
    MeshBuilder.rectRing(0.036, 0.044, 0.009, 2, 0, 0.018, 0.135, 0.06),
    MeshBuilder.rectRing(0.044, 0.072, 0.011, 2, 0, -0.004, 0.210, 0.08),
    MeshBuilder.rectRing(0.046, 0.104, 0.010, 2, 0, -0.020, 0.278, 0.08),
  ], { capStart: true, capEnd: true, uvScale: 4.5 });
  darkPoly.addBevelBox(0.018, 0.022, 0.046, 0.004, 0, -0.028, 0.195);
  pad.addBevelBox(0.048, 0.108, 0.020, 0.006, 0, -0.021, 0.290, 0.08);
  addContouredGrip(grip, darkPoly, { yTop: 0.000, yBot: -0.094, zTop: -0.010, zBot: 0.016, w: 0.031, d: 0.044 });

  // Right-side knurled reciprocating auto-bolt handle
  chrome.addBevelBox(0.010, 0.016, 0.044, 0.0025, 0, 0, 0);
  chrome.addCylAxis([0.004, 0, -0.006], [0.022, 0, -0.006], 0.0050, 0.0058, 12);

  return exportWeaponGLB({
    id: 'xm1014',
    rootName: 'XM1014_Root',
    bodyPool: body,
    boltPool: bolt,
    boltPos: [0.024, 0.045, -0.102],
    muzzlePos: [0, 0.050, -0.746],
    ejectPos: [0.032, 0.048, -0.100],
    gripPos: [0, -0.045, 0.0],
    guardPos: [0, 0.002, -0.360],
  });
}

// ============================================================================
//  Registry, Runner & Automated Validator
// ============================================================================
const BUILDERS = {
  ak47: buildAK47,
  m4a4: buildM4A4,
  m4a1s: buildM4A1S,
  aug: buildAUG,
  sg553: buildSG553,
  galil: buildGalil,
  famas: buildFAMAS,
  awp: buildAWP,
  ssg08: buildSSG08,
  p90: buildP90,
  mp9: buildMP9,
  nova: buildNova,
  xm1014: buildXM1014,
};

const REQUIRED_NODES = {
  ak47:   ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  m4a4:   ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  m4a1s:  ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  aug:    ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  sg553:  ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  galil:  ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  famas:  ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  awp:    ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  ssg08:  ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  p90:    ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  mp9:    ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  nova:   ['Body', 'Pump', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
  xm1014: ['Body', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],
};

export function buildAllMainWeapons({ verbose = true } = {}) {
  const results = [];
  let totalBytes = 0;
  let totalTris = 0;

  for (const id of MAIN_WEAPON_IDS) {
    const info = BUILDERS[id]();
    const val = validateGLB(info.outPath, {
      requiredNodes: REQUIRED_NODES[id],
      minTriangles: 3000,
      maxTriangles: 8500,
    });
    if (!val.ok) {
      throw new Error(`Validation failed for ${id}: ${val.errors.join('; ')}`);
    }
    totalBytes += info.byteLength;
    totalTris += info.triangles;
    results.push({ id, ...info, validation: val });
    if (verbose) {
      console.log(
        `  [OK] ${id.padEnd(7)} | ${String(info.triangles).padStart(5)} tris | ` +
        `${String(info.vertices).padStart(5)} verts | ${(info.byteLength / 1024).toFixed(1).padStart(6)} KB | ` +
        `mats=${info.materials} | nodes=[${info.nodes.slice(1).join(',')}]`,
      );
    }
  }

  if (verbose) {
    console.log(
      `\nBuilt & validated ${results.length} primary weapons: ` +
      `${totalTris.toLocaleString()} total tris, ${(totalBytes / 1024).toFixed(1)} KB total.`,
    );
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  console.log('Building 13 Sandstorm v4.0 primary weapon GLBs...');
  buildAllMainWeapons({ verbose: true });
}
