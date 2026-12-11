/**
 * scripts/lib/glb-builder.mjs
 *
 * Shared glTF 2.0 (.glb) parametric mesh & skinned-character builder library
 * for Sandstorm v4.0 (27 weapons + CT/T 12-bone smooth-skinned operators + 1P arms).
 *
 * Key guarantees:
 *  - Zero external npm dependencies (pure Node.js built-ins).
 *  - Automatic outward-normal winding verification on lofts, lathes, tubes & extrusions.
 *  - Clean seam-free UVs (explicit seam vertex duplication on periodic lofts).
 *  - Ear-clipping 2D polygon triangulation with holes + chamfered bevel extrusion (`addExtrude2D`).
 *  - Rotation-minimizing parallel-transport 3D tubes (`addTube`).
 *  - True smooth dual/quad-bone skinning (`SkinnedMeshBuilder`) emitting glTF 2.0
 *    `JOINTS_0` (UNSIGNED_SHORT VEC4), `WEIGHTS_0` (FLOAT VEC4, sum === 1.0),
 *    `skins`, and exact column-major `inverseBindMatrices`.
 *  - Lean geometry-only .glb mode with canonical 5-zone weapon & character material
 *    slot names bound at runtime by `FlowTextureLib`.
 */

import fs from 'node:fs';
import path from 'node:path';

// ============================================================================
//  1. Math Helpers
// ============================================================================
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0 || 1), 0, 1);
  return t * t * (3 - 2 * t);
}

function srgbChannelToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function hexToLinearRGBA(hex, alpha = 1.0) {
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return [
    +srgbChannelToLinear(r).toFixed(5),
    +srgbChannelToLinear(g).toFixed(5),
    +srgbChannelToLinear(b).toFixed(5),
    alpha,
  ];
}

export function hexToLinearRGB(hex, gain = 1.0) {
  const [r, g, b] = hexToLinearRGBA(hex, 1.0);
  return [
    +clamp(r * gain, 0, 1).toFixed(5),
    +clamp(g * gain, 0, 1).toFixed(5),
    +clamp(b * gain, 0, 1).toFixed(5),
  ];
}

function rotatePointXYZ(x, y, z, rx = 0, ry = 0, rz = 0) {
  let x1 = x, y1 = y, z1 = z;
  if (rx) {
    const c = Math.cos(rx), s = Math.sin(rx);
    const ny = y1 * c - z1 * s;
    const nz = y1 * s + z1 * c;
    y1 = ny; z1 = nz;
  }
  if (ry) {
    const c = Math.cos(ry), s = Math.sin(ry);
    const nx = x1 * c + z1 * s;
    const nz = -x1 * s + z1 * c;
    x1 = nx; z1 = nz;
  }
  if (rz) {
    const c = Math.cos(rz), s = Math.sin(rz);
    const nx = x1 * c - y1 * s;
    const ny = x1 * s + y1 * c;
    x1 = nx; y1 = ny;
  }
  return [x1, y1, z1];
}

function normalize3(x, y, z) {
  const L = Math.hypot(x, y, z);
  if (L < 1e-12) return [0, 1, 0];
  return [x / L, y / L, z / L];
}

// ============================================================================
//  2. Canonical Material Slots (Lean Geometry-Only .glb Contract)
// ============================================================================
function mkMat(name, hex, metallic, roughness, opts = {}) {
  const mat = {
    name,
    pbrMetallicRoughness: {
      baseColorFactor: hexToLinearRGBA(hex, opts.alpha ?? 1.0),
      metallicFactor: metallic,
      roughnessFactor: roughness,
    },
  };
  if (opts.emissiveHex != null) {
    mat.emissiveFactor = hexToLinearRGB(opts.emissiveHex, opts.emissiveGain ?? 1.0);
  }
  if (opts.alphaMode) {
    mat.alphaMode = opts.alphaMode;
    if (opts.alphaMode === 'MASK' && opts.alphaCutoff != null) {
      mat.alphaCutoff = opts.alphaCutoff;
    }
  }
  if (opts.doubleSided) {
    mat.doubleSided = true;
  }
  return mat;
}

export const SLOT_MATERIALS = Object.freeze({
  // --- Weapon Primary Slots (mapped to skin.primary) ---
  Primary_steel_stamped:  mkMat('Primary_steel_stamped',  0x30343a, 0.80, 0.52),
  Primary_steel_machined: mkMat('Primary_steel_machined', 0x454a52, 0.88, 0.38),
  Primary_wood_birch:     mkMat('Primary_wood_birch',     0x8c4e24, 0.04, 0.44),
  Primary_polymer_mil:    mkMat('Primary_polymer_mil',    0x24272c, 0.06, 0.72),
  Primary_olive:          mkMat('Primary_olive',          0x4c5d3d, 0.06, 0.68),
  Primary_clay:           mkMat('Primary_clay',           0xc4b792, 0.04, 0.84),
  Primary_he_green:       mkMat('Primary_he_green',       0x3d4f2c, 0.24, 0.52),
  Primary_smoke_grey:     mkMat('Primary_smoke_grey',     0x58655e, 0.36, 0.46),
  Primary_flash_grey:     mkMat('Primary_flash_grey',     0x767a80, 0.62, 0.38),
  Primary_zeus_yellow:    mkMat('Primary_zeus_yellow',    0xebb91a, 0.08, 0.48),

  // --- Weapon Accent Slots (mapped to skin.accent) ---
  Accent_steel_stamped:   mkMat('Accent_steel_stamped',   0x383430, 0.76, 0.56),
  Accent_steel_machined:  mkMat('Accent_steel_machined',  0x50565f, 0.88, 0.36),
  Accent_polymer_mil:     mkMat('Accent_polymer_mil',     0x1e2025, 0.06, 0.76),
  Accent_brass:           mkMat('Accent_brass',           0xdfb252, 0.96, 0.24),
  Accent_red_shell:       mkMat('Accent_red_shell',       0xa21a1a, 0.08, 0.42),

  // --- Melee Blade Slot (mapped to skin.blade) ---
  Blade_steel_chrome:     mkMat('Blade_steel_chrome',     0xdde3ea, 0.98, 0.20),

  // --- Weapon Grip Slots (keeps dark tactical feel under skins) ---
  Grip_grip_checkered:    mkMat('Grip_grip_checkered',    0x3a1c15, 0.06, 0.68),
  Grip_polymer_mil:       mkMat('Grip_polymer_mil',       0x1b1d21, 0.05, 0.78),
  Grip_wood_birch:        mkMat('Grip_wood_birch',        0x6e3a19, 0.04, 0.50),

  // --- Weapon Keep Slots (never overwritten by weapon skins) ---
  Keep_bolt_chrome:       mkMat('Keep_bolt_chrome',       0xd8dee6, 0.96, 0.22),
  Keep_tritium_green:     mkMat('Keep_tritium_green',     0x7eff98, 0.05, 0.20, { emissiveHex: 0x24ff5e }),
  Keep_tritium_red:       mkMat('Keep_tritium_red',       0xff5a4a, 0.05, 0.16, { emissiveHex: 0xff2218, doubleSided: true }),
  Keep_optic_lens:        mkMat('Keep_optic_lens',        0x07151f, 0.35, 0.07, { emissiveHex: 0x051822 }),
  Keep_reflex_lens:       mkMat('Keep_reflex_lens',       0x52c8e8, 0.18, 0.04, { alpha: 0.32, alphaMode: 'BLEND', doubleSided: true, emissiveHex: 0x103848 }),
  Keep_zeus_glow:         mkMat('Keep_zeus_glow',         0x70fbff, 0.10, 0.16, { emissiveHex: 0x00e5ff }),
  Keep_moly_glass:        mkMat('Keep_moly_glass',        0x7ec288, 0.10, 0.08, { alpha: 0.54, alphaMode: 'BLEND' }),
  Keep_moly_liquid:       mkMat('Keep_moly_liquid',       0xd06814, 0.05, 0.16, { emissiveHex: 0x451a02 }),
  Keep_moly_cloth:        mkMat('Keep_moly_cloth',        0x342c26, 0.02, 0.94),
  Keep_moly_flame:        mkMat('Keep_moly_flame',        0xffd268, 0.00, 0.35, { alpha: 0.92, alphaMode: 'BLEND', doubleSided: true, emissiveHex: 0xff7018 }),
  Keep_c4_screen:         mkMat('Keep_c4_screen',         0x102812, 0.10, 0.22, { emissiveHex: 0x47ff6a }),
  Keep_wire_red:          mkMat('Keep_wire_red',          0xa81818, 0.08, 0.42),
  Keep_wire_blue:         mkMat('Keep_wire_blue',         0x1842a8, 0.08, 0.42),

  // --- Character & 1P Arm Canonical Slots ---
  Char_Cloth_CT:          mkMat('Char_Cloth_CT',          0x3c4a5c, 0.04, 0.88),
  Char_Cloth_T:           mkMat('Char_Cloth_T',           0x7d6b54, 0.02, 0.90),
  Char_Gear_CT:           mkMat('Char_Gear_CT',           0x28313d, 0.16, 0.68),
  Char_Gear_T:            mkMat('Char_Gear_T',            0x4f4335, 0.12, 0.74),
  Char_Plain_CT:          mkMat('Char_Plain_CT',          0x222830, 0.22, 0.60),
  Char_Plain_T:           mkMat('Char_Plain_T',           0x362e26, 0.14, 0.68),
  Char_Glove:             mkMat('Char_Glove',             0x2a2c31, 0.08, 0.72),
  Char_Skin:              mkMat('Char_Skin',              0xc69676, 0.02, 0.66),
  Char_Lens_CT:           mkMat('Char_Lens_CT',           0x183850, 0.55, 0.10, { emissiveHex: 0x0a2234 }),
  Char_Lens_T:            mkMat('Char_Lens_T',            0x442a12, 0.48, 0.12, { emissiveHex: 0x1c1005 }),
  Char_Accent_Band_CT:    mkMat('Char_Accent_Band_CT',    0x2c82d8, 0.12, 0.48, { emissiveHex: 0x0a284a }),
  Char_Accent_Band_T:     mkMat('Char_Accent_Band_T',     0xc84a28, 0.10, 0.54, { emissiveHex: 0x3a1208 }),
  Char_Wrap_T:            mkMat('Char_Wrap_T',            0x8a3d2a, 0.02, 0.92),
});

export function getSlotMaterial(slotName) {
  const mat = SLOT_MATERIALS[slotName];
  if (!mat) {
    throw new Error(`Unknown canonical material slot: "${slotName}"`);
  }
  return structuredClone(mat);
}

// ============================================================================
//  3. 2D Polygon Triangulation with Holes (Earcut-style, Zero Dependencies)
// ============================================================================
function polySignedArea2D(pts) {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function cleanPoly2D(pts, wantCCW = true) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-7) {
      out.push([p[0], p[1]]);
    }
  }
  if (out.length > 1) {
    const first = out[0], last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-7) out.pop();
  }
  const area = polySignedArea2D(out);
  if ((wantCCW && area < 0) || (!wantCCW && area > 0)) {
    out.reverse();
  }
  return out;
}

function cross2D(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointInTri2D(px, py, ax, ay, bx, by, cx, cy) {
  const c1 = cross2D(ax, ay, bx, by, px, py);
  const c2 = cross2D(bx, by, cx, cy, px, py);
  const c3 = cross2D(cx, cy, ax, ay, px, py);
  return c1 >= -1e-10 && c2 >= -1e-10 && c3 >= -1e-10;
}

/**
 * Bridge CW holes into a CCW outer polygon using Eberly's mutually-visible vertex algorithm.
 * Returns { pts: Array<[x,y]>, indices: Array<number> } where pts is a combined vertex array
 * and simplePoly is the ordered vertex indices of the bridged simple polygon.
 */
function bridgeHoles2D(outerCCW, holesCW) {
  const allPts = outerCCW.map((p) => [p[0], p[1]]);
  let poly = outerCCW.map((_, i) => i);

  if (!holesCW || holesCW.length === 0) {
    return { allPts, poly };
  }

  // Sort holes by rightmost X descending
  const sortedHoles = holesCW.map((h) => {
    let maxIdx = 0;
    for (let i = 1; i < h.length; i++) {
      if (h[i][0] > h[maxIdx][0] || (h[i][0] === h[maxIdx][0] && h[i][1] < h[maxIdx][1])) {
        maxIdx = i;
      }
    }
    return { pts: h, maxIdx, maxX: h[maxIdx][0] };
  }).sort((a, b) => b.maxX - a.maxX);

  for (const hole of sortedHoles) {
    const baseIdx = allPts.length;
    for (const p of hole.pts) allPts.push([p[0], p[1]]);
    const mIdx = hole.maxIdx;
    const mx = hole.pts[mIdx][0], my = hole.pts[mIdx][1];

    // Cast horizontal ray (+X) from M to find closest intersection with outer polygon edges
    let bestT = Infinity;
    let bestEdgePos = -1;
    let ix = Infinity;
    const pn = poly.length;

    for (let i = 0; i < pn; i++) {
      const a = allPts[poly[i]];
      const b = allPts[poly[(i + 1) % pn]];
      // Only consider edges crossing y = my with outer interior to the left (a.y <= my < b.y or b.y <= my < a.y)
      if ((a[1] <= my && b[1] > my) || (b[1] <= my && a[1] > my)) {
        const t = (my - a[1]) / (b[1] - a[1]);
        const xHit = a[0] + t * (b[0] - a[0]);
        if (xHit >= mx - 1e-9 && xHit < ix) {
          ix = xHit;
          bestT = t;
          bestEdgePos = i;
        }
      }
    }

    let bridgePolyPos = 0;
    if (bestEdgePos !== -1) {
      const iA = bestEdgePos;
      const iB = (bestEdgePos + 1) % pn;
      const a = allPts[poly[iA]], b = allPts[poly[iB]];
      // Candidate visible vertex P is endpoint of best edge with larger X
      let pPos = a[0] >= b[0] ? iA : iB;
      const pPt = allPts[poly[pPos]];

      // Check if any reflex vertex of poly lies inside triangle (M, I, P)
      let minAngle = Infinity;
      let minDist = Infinity;
      let bestReflex = -1;
      for (let i = 0; i < pn; i++) {
        if (i === pPos) continue;
        const v = allPts[poly[i]];
        if (v[0] < mx - 1e-9) continue;
        const prev = allPts[poly[(i - 1 + pn) % pn]];
        const next = allPts[poly[(i + 1) % pn]];
        // Reflex vertex check for CCW polygon
        if (cross2D(prev[0], prev[1], v[0], v[1], next[0], next[1]) >= 1e-9) continue;

        // Check if v inside triangle (M, I, P) with orientation normalization
        const areaMIP = cross2D(mx, my, ix, my, pPt[0], pPt[1]);
        const inTri = areaMIP >= 0
          ? pointInTri2D(v[0], v[1], mx, my, ix, my, pPt[0], pPt[1])
          : pointInTri2D(v[0], v[1], mx, my, pPt[0], pPt[1], ix, my);
        if (inTri) {
          const dx = v[0] - mx, dy = v[1] - my;
          const dist = Math.hypot(dx, dy);
          if (dist < 1e-9) continue;
          const ang = Math.abs(Math.atan2(dy, dx));
          if (ang < minAngle - 1e-9 || (Math.abs(ang - minAngle) <= 1e-9 && dist < minDist)) {
            minAngle = ang;
            minDist = dist;
            bestReflex = i;
          }
        }
      }
      bridgePolyPos = bestReflex !== -1 ? bestReflex : pPos;
    } else {
      // Fallback: nearest visible vertex by Euclidean distance
      let bestD = Infinity;
      for (let i = 0; i < pn; i++) {
        const v = allPts[poly[i]];
        const d = Math.hypot(v[0] - mx, v[1] - my);
        if (d < bestD) { bestD = d; bridgePolyPos = i; }
      }
    }

    // Splice hole loop starting at mIdx into poly at bridgePolyPos
    const hn = hole.pts.length;
    const holeSeq = [];
    for (let k = 0; k < hn; k++) {
      holeSeq.push(baseIdx + ((mIdx + k) % hn));
    }
    holeSeq.push(baseIdx + mIdx);       // close hole back to M
    holeSeq.push(poly[bridgePolyPos]);  // bridge back to P

    poly.splice(bridgePolyPos + 1, 0, ...holeSeq);
  }

  return { allPts, poly };
}

/**
 * Triangulate a 2D CCW outer ring with optional CW hole rings.
 * Returns { pts: Array<[x,y]>, tris: Array<[i0, i1, i2]> } with CCW triangles.
 */
export function triangulate2D(outerRing, holeRings = []) {
  const outer = cleanPoly2D(outerRing, true);
  const holes = (holeRings || []).map((h) => cleanPoly2D(h, false)).filter((h) => h.length >= 3);
  if (outer.length < 3) return { pts: outer, tris: [] };

  const { allPts, poly } = bridgeHoles2D(outer, holes);
  const rem = poly.slice();
  const tris = [];
  let guard = rem.length * rem.length + 100;

  while (rem.length > 3 && guard-- > 0) {
    let clipped = false;
    const n = rem.length;

    // First pass: strict ear check; second pass: relaxed epsilon for bridge/collinear vertices
    for (let pass = 0; pass < 2 && !clipped; pass++) {
      const eps = pass === 0 ? 1e-10 : -1e-7;
      for (let i = 0; i < n; i++) {
        const iPrev = rem[(i - 1 + n) % n];
        const iCurr = rem[i];
        const iNext = rem[(i + 1) % n];
        const a = allPts[iPrev], b = allPts[iCurr], c = allPts[iNext];
        const area2 = cross2D(a[0], a[1], b[0], b[1], c[0], c[1]);
        if (area2 <= eps) continue;

        let containsOther = false;
        for (let j = 0; j < n; j++) {
          const idx = rem[j];
          if (idx === iPrev || idx === iCurr || idx === iNext) continue;
          const p = allPts[idx];
          // Skip coincident bridge vertices
          if ((Math.abs(p[0] - a[0]) < 1e-8 && Math.abs(p[1] - a[1]) < 1e-8) ||
              (Math.abs(p[0] - b[0]) < 1e-8 && Math.abs(p[1] - b[1]) < 1e-8) ||
              (Math.abs(p[0] - c[0]) < 1e-8 && Math.abs(p[1] - c[1]) < 1e-8)) {
            continue;
          }
          if (pointInTri2D(p[0], p[1], a[0], a[1], b[0], b[1], c[0], c[1])) {
            containsOther = true;
            break;
          }
        }
        if (!containsOther) {
          if (area2 > 1e-12) tris.push([iPrev, iCurr, iNext]);
          rem.splice(i, 1);
          clipped = true;
          break;
        }
      }
    }

    if (!clipped) {
      // Remove any zero-area degenerate vertex if stuck
      let removed = false;
      for (let i = 0; i < rem.length; i++) {
        const a = allPts[rem[(i - 1 + rem.length) % rem.length]];
        const b = allPts[rem[i]];
        const c = allPts[rem[(i + 1) % rem.length]];
        if (Math.abs(cross2D(a[0], a[1], b[0], b[1], c[0], c[1])) < 1e-7) {
          rem.splice(i, 1);
          removed = true;
          break;
        }
      }
      if (!removed) {
        // Final safe fallback: clip sharpest positive corner
        let bestI = 0, bestArea = -Infinity;
        for (let i = 0; i < rem.length; i++) {
          const a = allPts[rem[(i - 1 + rem.length) % rem.length]];
          const b = allPts[rem[i]];
          const c = allPts[rem[(i + 1) % rem.length]];
          const ar = cross2D(a[0], a[1], b[0], b[1], c[0], c[1]);
          if (ar > bestArea) { bestArea = ar; bestI = i; }
        }
        const n = rem.length;
        if (bestArea > 1e-12) tris.push([rem[(bestI - 1 + n) % n], rem[bestI], rem[(bestI + 1) % n]]);
        rem.splice(bestI, 1);
      }
    }
  }

  if (rem.length === 3) {
    const a = allPts[rem[0]], b = allPts[rem[1]], c = allPts[rem[2]];
    if (cross2D(a[0], a[1], b[0], b[1], c[0], c[1]) > 1e-12) {
      tris.push([rem[0], rem[1], rem[2]]);
    }
  }

  return { pts: allPts, tris };
}

/**
 * Miter-clamped 2D polygon offset (negative amount = inset for CCW outer ring,
 * or positive amount = outset for CW hole ring).
 */
function offsetPolygon2D(pts, amount) {
  const n = pts.length;
  if (n < 3 || Math.abs(amount) < 1e-9) return pts.map((p) => [p[0], p[1]]);
  // Compute minimum edge length to prevent self-intersection on small features
  let minEdge = Infinity;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d > 1e-7 && d < minEdge) minEdge = d;
  }
  const safeAmt = Math.sign(amount) * Math.min(Math.abs(amount), minEdge * 0.42);
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1];
    const e2x = p2[0] - p1[0], e2y = p2[1] - p1[1];
    const L1 = Math.hypot(e1x, e1y) || 1;
    const L2 = Math.hypot(e2x, e2y) || 1;
    // Outward right-hand normal for CCW ring: (ey, -ex)
    const n1x = e1y / L1, n1y = -e1x / L1;
    const n2x = e2y / L2, n2y = -e2x / L2;
    let mx = n1x + n2x, my = n1y + n2y;
    const mL = Math.hypot(mx, my);
    if (mL < 1e-6) {
      out.push([p1[0] + n1x * safeAmt, p1[1] + n1y * safeAmt]);
    } else {
      mx /= mL; my /= mL;
      const denom = Math.max(0.45, mx * n1x + my * n1y);
      const scale = Math.min(2.0, 1 / denom) * safeAmt;
      out.push([p1[0] + mx * scale, p1[1] + my * scale]);
    }
  }
  return out;
}

// ============================================================================
//  4. MeshBuilder (Parametric 3D Geometry Engine)
// ============================================================================
export class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.idx = [];
  }

  get vertexCount() { return this.pos.length / 3; }
  get triangleCount() { return this.idx.length / 3; }
  get isEmpty() { return this.idx.length === 0; }

  addVertex(px, py, pz, nx, ny, nz, u = 0, v = 0) {
    const i = this.pos.length / 3;
    this.pos.push(px, py, pz);
    this.nrm.push(nx, ny, nz);
    this.uv.push(u, v);
    return i;
  }

  addTri(a, b, c) {
    this.idx.push(a, b, c);
  }

  addQuad(a, b, c, d) {
    this.idx.push(a, b, c, a, c, d);
  }

  /**
   * Copy geometry from another MeshBuilder into this one, with optional Euler XYZ transform.
   */
  merge(other, xform = null) {
    if (!other || other.idx.length === 0) return this;
    const base = this.vertexCount;
    const vc = other.vertexCount;
    const tx = xform?.tx ?? 0, ty = xform?.ty ?? 0, tz = xform?.tz ?? 0;
    const rx = xform?.rx ?? 0, ry = xform?.ry ?? 0, rz = xform?.rz ?? 0;
    const sx = xform?.sx ?? 1, sy = xform?.sy ?? 1, sz = xform?.sz ?? 1;
    const flip = (sx * sy * sz) < 0;

    for (let i = 0; i < vc; i++) {
      let px = other.pos[i * 3] * sx;
      let py = other.pos[i * 3 + 1] * sy;
      let pz = other.pos[i * 3 + 2] * sz;
      let nx = other.nrm[i * 3] / (sx || 1);
      let ny = other.nrm[i * 3 + 1] / (sy || 1);
      let nz = other.nrm[i * 3 + 2] / (sz || 1);
      if (rx || ry || rz) {
        [px, py, pz] = rotatePointXYZ(px, py, pz, rx, ry, rz);
        [nx, ny, nz] = rotatePointXYZ(nx, ny, nz, rx, ry, rz);
      }
      [nx, ny, nz] = normalize3(nx, ny, nz);
      if (flip) { nx = -nx; ny = -ny; nz = -nz; }
      this.addVertex(px + tx, py + ty, pz + tz, nx, ny, nz, other.uv[i * 2], other.uv[i * 2 + 1]);
    }
    for (let i = 0; i < other.idx.length; i += 3) {
      const a = base + other.idx[i];
      const b = base + other.idx[i + 1];
      const c = base + other.idx[i + 2];
      if (flip) this.addTri(a, c, b);
      else this.addTri(a, b, c);
    }
    return this;
  }

  /**
   * Loft across ordered cross-section rings with automatic outward-normal winding verification
   * and seam-free UV wrapping.
   *
   * @param {Array<Array<[number, number, number]>>} rings
   * @param {object} [opts]
   */
  addLoft(rings, opts = {}) {
    const {
      capStart = true,
      capEnd = true,
      uvScale = 4.5,
      uScale = 1.35,
      sharpRings = false,
      invertNormals = false,
      onRingStart = null,
    } = opts;
    const R = rings.length;
    if (R < 2) return this;
    const S = rings[0].length;
    if (S < 3) return this;

    // Precompute ring centroids & cumulative arc length along loft
    const centroids = rings.map((ring) => {
      let cx = 0, cy = 0, cz = 0;
      for (let s = 0; s < S; s++) {
        cx += ring[s][0]; cy += ring[s][1]; cz += ring[s][2];
      }
      return [cx / S, cy / S, cz / S];
    });
    const vDist = [0];
    for (let r = 1; r < R; r++) {
      const c0 = centroids[r - 1], c1 = centroids[r];
      vDist.push(vDist[r - 1] + Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]));
    }

    // Automatic outward-normal winding verification across all non-degenerate ring spans
    let orientSum = 0;
    for (let r = 0; r < R - 1; r++) {
      const rA = rings[r], rB = rings[r + 1];
      const mcx = (centroids[r][0] + centroids[r + 1][0]) * 0.5;
      const mcy = (centroids[r][1] + centroids[r + 1][1]) * 0.5;
      const mcz = (centroids[r][2] + centroids[r + 1][2]) * 0.5;
      for (let s = 0; s < S; s++) {
        const sn = (s + 1) % S;
        const p0 = rA[s], p1 = rA[sn], p2 = rB[s];
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const fx = (p0[0] + p1[0] + p2[0]) / 3 - mcx;
        const fy = (p0[1] + p1[1] + p2[1]) / 3 - mcy;
        const fz = (p0[2] + p1[2] + p2[2]) / 3 - mcz;
        orientSum += nx * fx + ny * fy + nz * fz;
      }
    }
    let flipWinding = orientSum < 0;
    if (invertNormals) flipWinding = !flipWinding;

    if (sharpRings) {
      for (let r = 0; r < R - 1; r++) {
        const v0 = vDist[r] * uvScale, v1 = vDist[r + 1] * uvScale;
        for (let s = 0; s < S; s++) {
          const sn = (s + 1) % S;
          const u0 = (s / S) * uScale, u1 = ((s + 1) / S) * uScale;
          const p0 = rings[r][s], p1 = rings[r][sn], p2 = rings[r + 1][sn], p3 = rings[r + 1][s];
          const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
          const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
          let nx = e1y * e2z - e1z * e2y;
          let ny = e1z * e2x - e1x * e2z;
          let nz = e1x * e2y - e1y * e2x;
          let L = Math.hypot(nx, ny, nz);
          if (L < 1e-10) {
            const e3x = p3[0] - p0[0], e3y = p3[1] - p0[1], e3z = p3[2] - p0[2];
            nx = e1y * e3z - e1z * e3y;
            ny = e1z * e3x - e1x * e3z;
            nz = e1x * e3y - e1y * e3x;
            L = Math.hypot(nx, ny, nz) || 1;
          }
          nx /= L; ny /= L; nz /= L;
          if (flipWinding) { nx = -nx; ny = -ny; nz = -nz; }
          if (onRingStart) onRingStart(r, R);
          const i0 = this.addVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0);
          const i1 = this.addVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v0);
          if (onRingStart) onRingStart(r + 1, R);
          const i2 = this.addVertex(p2[0], p2[1], p2[2], nx, ny, nz, u1, v1);
          const i3 = this.addVertex(p3[0], p3[1], p3[2], nx, ny, nz, u0, v1);
          if (flipWinding) this.addQuad(i0, i3, i2, i1);
          else this.addQuad(i0, i1, i2, i3);
        }
      }
    } else {
      // Smooth normals with explicit seam vertex (s = 0..S) so U wraps cleanly to uScale
      const ringVerts = [];
      for (let r = 0; r < R; r++) {
        if (onRingStart) onRingStart(r, R);
        const row = [];
        const cR = centroids[r];
        for (let s = 0; s <= S; s++) {
          const si = s % S;
          const p = rings[r][si];
          const pPrev = rings[r][(si - 1 + S) % S];
          const pNext = rings[r][(si + 1) % S];
          const r0 = Math.max(0, r - 1);
          const r1 = Math.min(R - 1, r + 1);
          const pR0 = rings[r0][si];
          const pR1 = rings[r1][si];
          const tx = pNext[0] - pPrev[0], ty = pNext[1] - pPrev[1], tz = pNext[2] - pPrev[2];
          const bx = pR1[0] - pR0[0], by = pR1[1] - pR0[1], bz = pR1[2] - pR0[2];
          let nx = ty * bz - tz * by;
          let ny = tz * bx - tx * bz;
          let nz = tx * by - ty * bx;
          let L = Math.hypot(nx, ny, nz);
          if (L < 1e-10) {
            // Fallback for collapsed pole or repeated ring: radial or axis direction
            const rx = p[0] - cR[0], ry = p[1] - cR[1], rz = p[2] - cR[2];
            const rL = Math.hypot(rx, ry, rz);
            if (rL > 1e-8) {
              nx = rx / rL; ny = ry / rL; nz = rz / rL;
            } else {
              const ax = centroids[r1][0] - centroids[r0][0];
              const ay = centroids[r1][1] - centroids[r0][1];
              const az = centroids[r1][2] - centroids[r0][2];
              const sign = r === 0 ? -1 : 1;
              [nx, ny, nz] = normalize3(ax * sign, ay * sign, az * sign);
            }
            if (invertNormals) { nx = -nx; ny = -ny; nz = -nz; }
          } else {
            nx /= L; ny /= L; nz /= L;
            if (flipWinding) { nx = -nx; ny = -ny; nz = -nz; }
          }
          row.push(this.addVertex(p[0], p[1], p[2], nx, ny, nz, (s / S) * uScale, vDist[r] * uvScale));
        }
        ringVerts.push(row);
      }
      for (let r = 0; r < R - 1; r++) {
        for (let s = 0; s < S; s++) {
          const sn = s + 1;
          if (flipWinding) this.addQuad(ringVerts[r][s], ringVerts[r + 1][s], ringVerts[r + 1][sn], ringVerts[r][sn]);
          else this.addQuad(ringVerts[r][s], ringVerts[r][sn], ringVerts[r + 1][sn], ringVerts[r + 1][s]);
        }
      }
    }

    const addCap = (ringIdx, isStart) => {
      if (onRingStart) onRingStart(ringIdx, R);
      const ring = rings[ringIdx];
      const [cx, cy, cz] = centroids[ringIdx];
      // Find first distinct adjacent centroid for outward axial vector
      let outX = 0, outY = 0, outZ = 0;
      for (let step = 1; step < R; step++) {
        const adjIdx = isStart ? step : R - 1 - step;
        const ac = centroids[adjIdx];
        const dx = cx - ac[0], dy = cy - ac[1], dz = cz - ac[2];
        if (Math.hypot(dx, dy, dz) > 1e-7) {
          outX = dx; outY = dy; outZ = dz;
          break;
        }
      }
      // Newell average normal of the cap polygon
      let nx = 0, ny = 0, nz = 0;
      for (let s = 0; s < S; s++) {
        const a = ring[s], b = ring[(s + 1) % S];
        const ax = a[0] - cx, ay = a[1] - cy, az = a[2] - cz;
        const bx = b[0] - cx, by = b[1] - cy, bz = b[2] - cz;
        nx += ay * bz - az * by;
        ny += az * bx - ax * bz;
        nz += ax * by - ay * bx;
      }
      const nL = Math.hypot(nx, ny, nz);
      if (nL < 1e-11) return; // Zero-area collapsed cap (e.g. closed tip)
      nx /= nL; ny /= nL; nz /= nL;
      const dotOut = nx * outX + ny * outY + nz * outZ;
      let flipCap = Math.abs(dotOut) > 1e-9 ? (dotOut < 0) : (isStart ? !flipWinding : flipWinding);
      if (invertNormals) flipCap = !flipCap;
      if (flipCap) { nx = -nx; ny = -ny; nz = -nz; }

      const ci = this.addVertex(cx, cy, cz, nx, ny, nz, 0.5, 0.5);
      const pts = ring.map((p, s) => this.addVertex(
        p[0], p[1], p[2], nx, ny, nz,
        0.5 + 0.45 * Math.cos((s / S) * Math.PI * 2),
        0.5 + 0.45 * Math.sin((s / S) * Math.PI * 2),
      ));
      for (let s = 0; s < S; s++) {
        const sn = (s + 1) % S;
        if (flipCap) this.addTri(ci, pts[sn], pts[s]);
        else this.addTri(ci, pts[s], pts[sn]);
      }
    };

    if (capStart) addCap(0, true);
    if (capEnd) addCap(R - 1, false);
    return this;
  }

  // --- Static Cross-Section Ring Generators ---

  static rectRing(w, h, r, segCorner = 3, cx = 0, cy = 0, cz = 0, rx = 0, crownTop = 0) {
    const hw = Math.max(1e-5, w / 2), hh = Math.max(1e-5, h / 2);
    const rad = Math.min(Math.max(1e-5, r), hw * 0.92, hh * 0.92);
    const pts = [];
    const corners = [
      [hw - rad, hh - rad, 0, Math.PI / 2],
      [-hw + rad, hh - rad, Math.PI / 2, Math.PI],
      [-hw + rad, -hh + rad, Math.PI, Math.PI * 1.5],
      [hw - rad, -hh + rad, Math.PI * 1.5, Math.PI * 2],
    ];
    const cosX = Math.cos(rx), sinX = Math.sin(rx);
    for (const [ox, oy, a0, a1] of corners) {
      for (let k = 0; k <= segCorner; k++) {
        const a = a0 + (a1 - a0) * (k / segCorner);
        const lx = ox + Math.cos(a) * rad;
        let ly = oy + Math.sin(a) * rad;
        if (crownTop > 0 && ly > 0) {
          const f = 1 - Math.min(1, Math.abs(lx) / Math.max(1e-4, hw));
          ly += crownTop * Math.sin(f * Math.PI * 0.5);
        }
        pts.push([cx + lx, cy + ly * cosX, cz + ly * sinX]);
      }
    }
    return pts;
  }

  static rectRingY(w, d, r, segCorner = 2, cx = 0, cy = 0, cz = 0, ry = 0) {
    const hw = Math.max(1e-5, w / 2), hd = Math.max(1e-5, d / 2);
    const rad = Math.min(Math.max(1e-5, r), hw * 0.92, hd * 0.92);
    const pts = [];
    const corners = [
      [hw - rad, hd - rad, 0, Math.PI / 2],
      [-hw + rad, hd - rad, Math.PI / 2, Math.PI],
      [-hw + rad, -hd + rad, Math.PI, Math.PI * 1.5],
      [hw - rad, -hd + rad, Math.PI * 1.5, Math.PI * 2],
    ];
    const cosY = Math.cos(ry), sinY = Math.sin(ry);
    for (const [ox, oz, a0, a1] of corners) {
      for (let k = 0; k <= segCorner; k++) {
        const a = a0 + (a1 - a0) * (k / segCorner);
        const lx = ox + Math.cos(a) * rad;
        const lz = oz + Math.sin(a) * rad;
        pts.push([cx + lx * cosY + lz * sinY, cy, cz - lx * sinY + lz * cosY]);
      }
    }
    return pts;
  }

  static circleRing(rxRad, ryRad, segs = 20, cx = 0, cy = 0, cz = 0, tiltX = 0) {
    const pts = [];
    const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const lx = Math.cos(a) * rxRad;
      const ly = Math.sin(a) * ryRad;
      pts.push([cx + lx, cy + ly * cosX, cz + ly * sinX]);
    }
    return pts;
  }

  static circleRingY(rxRad, rzRad, segs = 20, cx = 0, cy = 0, cz = 0) {
    const pts = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * rxRad, cy, cz + Math.sin(a) * rzRad]);
    }
    return pts;
  }

  static transformRing(ring, { tx = 0, ty = 0, tz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1 } = {}) {
    return ring.map(([x, y, z]) => {
      const [px, py, pz] = rotatePointXYZ(x * sx, y * sy, z * sz, rx, ry, rz);
      return [px + tx, py + ty, pz + tz];
    });
  }

  // --- High-Level Parametric Primitives ---

  addBevelBox(w, h, d, r, cx, cy, cz, rx = 0, ry = 0, rz = 0, bevelZ = 0.0025) {
    const bz = Math.min(bevelZ, d * 0.28, w * 0.22, h * 0.22);
    const hz = d / 2;
    const iw = Math.max(w * 0.25, w - bz * 1.4);
    const ih = Math.max(h * 0.25, h - bz * 1.4);
    const ir = Math.max(0.0003, r - bz * 0.5);
    const rawRings = [
      MeshBuilder.rectRing(iw, ih, ir, 2, 0, 0, -hz),
      MeshBuilder.rectRing(w, h, r, 2, 0, 0, -hz + bz),
      MeshBuilder.rectRing(w, h, r, 2, 0, 0, hz - bz),
      MeshBuilder.rectRing(iw, ih, ir, 2, 0, 0, hz),
    ];
    const rotRings = rawRings.map((ring) => ring.map(([x, y, z]) => {
      const [x1, y1, z1] = rotatePointXYZ(x, y, z, rx, ry, rz);
      return [x1 + cx, y1 + cy, z1 + cz];
    }));
    return this.addLoft(rotRings, { capStart: true, capEnd: true, uvScale: 5.5 });
  }

  addLatheZ(profile, segs = 20, cx = 0, cy = 0, cz = 0, opts = {}) {
    const {
      slantStart = 0,
      slantEnd = 0,
      scaleY = 1.0,
      capStart = true,
      capEnd = true,
      uvScale = 6.0,
      sharpRings = false,
    } = opts;
    const rings = profile.map(([z, rad], idx) => {
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const lx = Math.cos(a) * rad;
        const ly = Math.sin(a) * rad * scaleY;
        let lz = z;
        if (slantStart && idx === 0) lz += ly * slantStart;
        if (slantEnd && idx === profile.length - 1) lz += ly * slantEnd;
        ring.push([cx + lx, cy + ly, cz + lz]);
      }
      return ring;
    });
    return this.addLoft(rings, { capStart, capEnd, uvScale, sharpRings });
  }

  addLatheY(profile, segs = 20, cx = 0, cy = 0, cz = 0, opts = {}) {
    const {
      scaleZ = 1.0,
      capStart = true,
      capEnd = true,
      uvScale = 6.0,
      sharpRings = false,
    } = opts;
    const rings = profile.map(([y, rad]) => {
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        ring.push([cx + Math.cos(a) * rad, cy + y, cz + Math.sin(a) * rad * scaleZ]);
      }
      return ring;
    });
    return this.addLoft(rings, { capStart, capEnd, uvScale, sharpRings });
  }

  addCylAxis(p0, p1, r0, r1, segs = 14, opts = {}) {
    const { capStart = true, capEnd = true, uvScale = 8.0 } = opts;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const L = Math.hypot(dx, dy, dz) || 1;
    const ax = dx / L, ay = dy / L, az = dz / L;
    const up = Math.abs(ay) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let ux = ay * up[2] - az * up[1], uy = az * up[0] - ax * up[2], uz = ax * up[1] - ay * up[0];
    const uL = Math.hypot(ux, uy, uz) || 1;
    ux /= uL; uy /= uL; uz /= uL;
    const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
    const mk = (pt, r) => {
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
        ring.push([pt[0] + ux * ca + vx * sa, pt[1] + uy * ca + vy * sa, pt[2] + uz * ca + vz * sa]);
      }
      return ring;
    };
    return this.addLoft([mk(p0, r0), mk(p1, r1)], { capStart, capEnd, uvScale });
  }

  addRivetX(x0, x1, y, z, r, segs = 10) {
    return this.addCylAxis([x0, y, z], [x1, y, z], r, r, segs);
  }

  addSphere(cx, cy, cz, rx, ry = rx, rz = rx, segsU = 16, segsV = 10) {
    const rings = [];
    for (let v = 0; v <= segsV; v++) {
      // Avoid exact 0 radius pole degeneracy while keeping sealed visual cap
      const phi = lerp(0.03, Math.PI - 0.03, v / segsV);
      const sp = Math.sin(phi), cp = Math.cos(phi);
      const ring = [];
      for (let u = 0; u < segsU; u++) {
        const theta = (u / segsU) * Math.PI * 2;
        ring.push([
          cx + Math.cos(theta) * sp * rx,
          cy + cp * ry,
          cz + Math.sin(theta) * sp * rz,
        ]);
      }
      rings.push(ring);
    }
    return this.addLoft(rings, { capStart: true, capEnd: true, uvScale: 4.0 });
  }

  /**
   * Circular flat or slightly domed disc facing +Z or -Z (ideal for scope & reflex lenses).
   */
  addDiscZ(cx, cy, cz, radius, segs = 20, facingPositiveZ = true, dome = 0) {
    const nz = facingPositiveZ ? 1 : -1;
    const ci = this.addVertex(cx, cy, cz + dome * nz, 0, 0, nz, 0.5, 0.5);
    const ringIdx = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const [nx, ny, nnz] = dome ? normalize3(ca * dome * 2, sa * dome * 2, radius * nz) : [0, 0, nz];
      ringIdx.push(this.addVertex(
        cx + ca * radius, cy + sa * radius, cz,
        nx, ny, nnz,
        0.5 + 0.5 * ca, 0.5 + 0.5 * sa,
      ));
    }
    for (let i = 0; i < segs; i++) {
      const next = (i + 1) % segs;
      if (facingPositiveZ) this.addTri(ci, ringIdx[i], ringIdx[next]);
      else this.addTri(ci, ringIdx[next], ringIdx[i]);
    }
    return this;
  }

  /**
   * True 2D polygon extrusion with optional holes and edge bevels.
   * Ideal for sculpted knife blades, skeletonized handles, triggers, stocks, brackets.
   *
   * @param {Array<[number, number]>} points2D - Outer contour in local 2D coordinates.
   * @param {number} depth - Total extrusion thickness along `opts.axis`.
   * @param {number} [bevel=0] - Chamfer/bevel width along extrusion edges (0 = crisp).
   * @param {Array<Array<[number, number]>>} [holes=[]] - Optional cutout contours.
   * @param {object} [opts]
   *   - `axis`: `'z'` (points=[x,y]), `'x'` (points=[z,y] side silhouette), or `'y'` (points=[x,z] top)
   *   - `center`: `[cx, cy, cz]` (default `[0,0,0]`)
   *   - `rx, ry, rz`: Euler XYZ rotation in radians
   *   - `uvScale`: UV density (default `5.0`)
   */
  addExtrude2D(points2D, depth, bevel = 0, holes = [], opts = {}) {
    const {
      axis = 'z',
      center = [0, 0, 0],
      rx = 0, ry = 0, rz = 0,
      uvScale = 5.0,
    } = opts;
    const outer = cleanPoly2D(points2D, true);
    if (outer.length < 3 || depth <= 1e-7) return this;
    const cleanHoles = (holes || []).map((h) => cleanPoly2D(h, false)).filter((h) => h.length >= 3);

    const halfD = depth * 0.5;
    const b = clamp(bevel || 0, 0, halfD * 0.45);
    const hasBevel = b > 1e-6;

    // Map local (u, v, w) -> 3D point according to chosen extrusion axis (preserving right-handed frame!)
    // For axis='z': (u, v, w) -> (u, v, w)        det = +1
    // For axis='x': (u, v, w) -> (w, v, -u)  or (w, v, u)? Wait: det([0,0,1; 0,1,0; 1,0,0]) = -1!
    // Let's keep right-handed basis (U x V = W):
    //   axis='z': U=(1,0,0), V=(0,1,0), W=(0,0,1)  -> p = (u, v, w)       [points2D = (x, y)]
    //   axis='x': U=(0,0,-1),V=(0,1,0), W=(1,0,0)  -> p = (w, v, -u)  OR even friendlier:
    //             if user passes points2D=[z, y] directly in world Z,Y, map (z, y, x) -> (x, y, z) and note det=-1 (flip cap winding)!
    // Let's support direct world-coordinate [z, y] for axis='x' and handle the exact handedness automatically!
    const toLocal3 = (u, v, w) => {
      if (axis === 'x') return [w, v, u]; // points2D = [z, y], extrudes along X in [-depth/2, +depth/2]
      if (axis === 'y') return [u, w, v]; // points2D = [x, z], extrudes along Y in [-depth/2, +depth/2]
      return [u, v, w];                   // points2D = [x, y], extrudes along Z in [-depth/2, +depth/2]
    };
    // Handedness check: cross(dP/du, dP/dv) . (dP/dw)
    // axis='z': (1,0,0)x(0,1,0).(0,0,1) = +1
    // axis='x': (0,0,1)x(0,1,0).(1,0,0) = (-1,0,0).(1,0,0) = -1
    // axis='y': (1,0,0)x(0,0,1).(0,1,0) = (0,-1,0).(0,1,0) = -1
    const handed = axis === 'z' ? 1 : -1;

    const toWorldPos = (u, v, w) => {
      const [lx, ly, lz] = toLocal3(u, v, w);
      const [rxp, ryp, rzp] = rotatePointXYZ(lx, ly, lz, rx, ry, rz);
      return [rxp + center[0], ryp + center[1], rzp + center[2]];
    };
    const toWorldNrm = (nu, nv, nw) => {
      const [lx, ly, lz] = toLocal3(nu, nv, nw);
      const [rxn, ryn, rzn] = rotatePointXYZ(lx, ly, lz, rx, ry, rz);
      return normalize3(rxn, ryn, rzn);
    };

    const outerCap = hasBevel ? offsetPolygon2D(outer, -b) : outer;
    const holesCap = hasBevel ? cleanHoles.map((h) => offsetPolygon2D(h, -b)) : cleanHoles;

    // 1. Front (+halfD) & Back (-halfD) triangulated caps
    const { pts: capPts, tris: capTris } = triangulate2D(outerCap, holesCap);

    // Front cap: normal along +w
    const [fnx, fny, fnz] = toWorldNrm(0, 0, 1);
    const frontVerts = capPts.map(([u, v]) => {
      const [px, py, pz] = toWorldPos(u, v, halfD);
      return this.addVertex(px, py, pz, fnx, fny, fnz, u * uvScale, v * uvScale);
    });
    for (const [a, bIdx, c] of capTris) {
      // capTris are CCW in (u,v), so geometric normal in (u,v,w) is +handed * w
      if (handed > 0) this.addTri(frontVerts[a], frontVerts[bIdx], frontVerts[c]);
      else this.addTri(frontVerts[a], frontVerts[c], frontVerts[bIdx]);
    }

    // Back cap: normal along -w
    const [bnx, bny, bnz] = toWorldNrm(0, 0, -1);
    const backVerts = capPts.map(([u, v]) => {
      const [px, py, pz] = toWorldPos(u, v, -halfD);
      return this.addVertex(px, py, pz, bnx, bny, bnz, u * uvScale, v * uvScale);
    });
    for (const [a, bIdx, c] of capTris) {
      if (handed > 0) this.addTri(backVerts[a], backVerts[c], backVerts[bIdx]);
      else this.addTri(backVerts[a], backVerts[bIdx], backVerts[c]);
    }

    // 2. Side walls (and optional bevel strips) for outer contour + all hole contours
    const buildContourWalls = (baseContour, capContour, isHole) => {
      const n = baseContour.length;
      const layers = hasBevel
        ? [
            { contour: capContour, w: -halfD },
            { contour: baseContour, w: -halfD + b },
            { contour: baseContour, w: halfD - b },
            { contour: capContour, w: halfD },
          ]
        : [
            { contour: baseContour, w: -halfD },
            { contour: baseContour, w: halfD },
          ];

      // Precompute cumulative perimeter for clean U coordinates
      const uDist = [0];
      for (let i = 0; i < n; i++) {
        const p0 = baseContour[i], p1 = baseContour[(i + 1) % n];
        uDist.push(uDist[i] + Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
      }

      for (let L = 0; L < layers.length - 1; L++) {
        const A = layers[L], B = layers[L + 1];
        const v0 = (A.w + halfD) * uvScale;
        const v1 = (B.w + halfD) * uvScale;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const p0 = toWorldPos(A.contour[i][0], A.contour[i][1], A.w);
          const p1 = toWorldPos(A.contour[j][0], A.contour[j][1], A.w);
          const p2 = toWorldPos(B.contour[j][0], B.contour[j][1], B.w);
          const p3 = toWorldPos(B.contour[i][0], B.contour[i][1], B.w);

          // In 2D: outer is CCW so edge (i->j) has outward right-hand normal (+dv, -du).
          // Hole is CW so edge (i->j) also has outward-from-solid (into hole) right-hand normal (+dv, -du)!
          // Let's verify in (u,v,w): edge1 = p1-p0 along contour, edge2 = p3-p0 along +w.
          // cross(edge1, edge2) in (u,v,w) is (du, dv, 0) x (0, 0, dw) = (dv*dw, -du*dw, 0) = outward!
          // In world 3D, cross(p1-p0, p3-p0) picks up `handed`, so if handed < 0 we swap winding!
          const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
          const e2x = p3[0] - p0[0], e2y = p3[1] - p0[1], e2z = p3[2] - p0[2];
          let nx = e1y * e2z - e1z * e2y;
          let ny = e1z * e2x - e1x * e2z;
          let nz = e1x * e2y - e1y * e2x;
          if (handed < 0) { nx = -nx; ny = -ny; nz = -nz; }
          [nx, ny, nz] = normalize3(nx, ny, nz);

          const u0 = uDist[i] * uvScale;
          const u1 = uDist[i + 1] * uvScale;
          const i0 = this.addVertex(p0[0], p0[1], p0[2], nx, ny, nz, u0, v0);
          const i1 = this.addVertex(p1[0], p1[1], p1[2], nx, ny, nz, u1, v0);
          const i2 = this.addVertex(p2[0], p2[1], p2[2], nx, ny, nz, u1, v1);
          const i3 = this.addVertex(p3[0], p3[1], p3[2], nx, ny, nz, u0, v1);
          if (handed > 0) this.addQuad(i0, i1, i2, i3);
          else this.addQuad(i0, i3, i2, i1);
        }
      }
    };

    buildContourWalls(outer, outerCap, false);
    for (let h = 0; h < cleanHoles.length; h++) {
      buildContourWalls(cleanHoles[h], holesCap[h], true);
    }

    return this;
  }

  /**
   * Sweep a smooth circular/elliptical tube along a 3D polyline using parallel-transport
   * (rotation-minimizing) frames so curves never twist or pinch.
   *
   * @param {Array<[number, number, number]>} pathPoints
   * @param {number | ((t: number, idx: number) => number | [number, number])} radiusFn
   * @param {number} [segs=12]
   * @param {object} [opts]
   */
  addTube(pathPoints, radiusFn, segs = 12, opts = {}) {
    const N = pathPoints.length;
    if (N < 2) return this;

    // Compute unit tangents at each station
    const tangents = [];
    for (let i = 0; i < N; i++) {
      const p0 = pathPoints[Math.max(0, i - 1)];
      const p1 = pathPoints[Math.min(N - 1, i + 1)];
      tangents.push(normalize3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]));
    }

    // Initial orthonormal frame (T0, U0, V0)
    const t0 = tangents[0];
    const ref = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let u = normalize3(
      t0[1] * ref[2] - t0[2] * ref[1],
      t0[2] * ref[0] - t0[0] * ref[2],
      t0[0] * ref[1] - t0[1] * ref[0],
    );
    let v = normalize3(
      t0[1] * u[2] - t0[2] * u[1],
      t0[2] * u[0] - t0[0] * u[2],
      t0[0] * u[1] - t0[1] * u[0],
    );

    const rings = [];
    for (let i = 0; i < N; i++) {
      const ti = tangents[i];
      if (i > 0) {
        // Parallel transport previous U onto plane orthogonal to ti
        const dotUT = u[0] * ti[0] + u[1] * ti[1] + u[2] * ti[2];
        const pu = [u[0] - dotUT * ti[0], u[1] - dotUT * ti[1], u[2] - dotUT * ti[2]];
        if (Math.hypot(pu[0], pu[1], pu[2]) > 1e-6) {
          u = normalize3(pu[0], pu[1], pu[2]);
        }
        v = normalize3(
          ti[1] * u[2] - ti[2] * u[1],
          ti[2] * u[0] - ti[0] * u[2],
          ti[0] * u[1] - ti[1] * u[0],
        );
      }
      const frac = i / (N - 1);
      const rSpec = typeof radiusFn === 'function' ? radiusFn(frac, i) : radiusFn;
      const rx = Array.isArray(rSpec) ? rSpec[0] : rSpec;
      const ry = Array.isArray(rSpec) ? rSpec[1] : rSpec;
      const pt = pathPoints[i];
      const ring = [];
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const ca = Math.cos(a) * rx;
        const sa = Math.sin(a) * ry;
        ring.push([
          pt[0] + u[0] * ca + v[0] * sa,
          pt[1] + u[1] * ca + v[1] * sa,
          pt[2] + u[2] * ca + v[2] * sa,
        ]);
      }
      rings.push(ring);
    }

    return this.addLoft(rings, {
      capStart: opts.capStart ?? true,
      capEnd: opts.capEnd ?? true,
      uvScale: opts.uvScale ?? 6.0,
      uScale: opts.uScale ?? 1.2,
      sharpRings: opts.sharpRings ?? false,
    });
  }
}

// ============================================================================
//  5. SkinnedMeshBuilder (12-Bone Smooth Dual/Quad-Weight Skinning)
// ============================================================================
export function normalizeSkinInfluence(spec) {
  let pairs = [];
  if (typeof spec === 'number') {
    pairs = [[spec | 0, 1.0]];
  } else if (Array.isArray(spec)) {
    for (const item of spec) {
      if (Array.isArray(item) && item.length >= 2 && item[1] > 0) {
        pairs.push([item[0] | 0, +item[1]]);
      }
    }
  } else if (spec && Array.isArray(spec.joints) && Array.isArray(spec.weights)) {
    for (let i = 0; i < Math.min(spec.joints.length, spec.weights.length); i++) {
      if (spec.weights[i] > 0) pairs.push([spec.joints[i] | 0, +spec.weights[i]]);
    }
  }

  // Merge duplicate bone indices
  const merged = new Map();
  for (const [b, w] of pairs) {
    if (!Number.isFinite(w) || w <= 0 || b < 0) continue;
    merged.set(b, (merged.get(b) || 0) + w);
  }
  const sorted = [...merged.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);

  const joints = [0, 0, 0, 0];
  const weights = [0, 0, 0, 0];

  if (sorted.length === 0) {
    weights[0] = 1.0;
    return { joints, weights };
  }

  let sum = 0;
  for (let i = 0; i < sorted.length; i++) sum += sorted[i][1];
  if (sum <= 1e-12) {
    joints[0] = sorted[0][0];
    weights[0] = 1.0;
    return { joints, weights };
  }

  // Convert to Float32-exact normalized weights whose sum === 1.0
  let f32Others = 0;
  for (let i = 0; i < sorted.length; i++) {
    joints[i] = sorted[i][0];
    if (i > 0) {
      const w32 = Math.fround(sorted[i][1] / sum);
      weights[i] = w32;
      f32Others += w32;
    }
  }
  weights[0] = Math.fround(Math.max(0, 1.0 - f32Others));
  return { joints, weights };
}

export class SkinnedMeshBuilder extends MeshBuilder {
  constructor(defaultBone = 0) {
    super();
    this.joints = [];  // 4 uint16 bone indices per vertex
    this.weights = []; // 4 float32 weights per vertex (sum === 1.0)
    this._currentBone = defaultBone | 0;
    this._currentWeightFn = null;
  }

  addVertex(px, py, pz, nx, ny, nz, u = 0, v = 0, skinSpec = null) {
    const idx = super.addVertex(px, py, pz, nx, ny, nz, u, v);
    const spec = skinSpec != null
      ? skinSpec
      : (this._currentWeightFn ? this._currentWeightFn([px, py, pz], u, v) : this._currentBone);
    const { joints, weights } = normalizeSkinInfluence(spec);
    this.joints.push(joints[0], joints[1], joints[2], joints[3]);
    this.weights.push(weights[0], weights[1], weights[2], weights[3]);
    return idx;
  }

  /**
   * Run builder calls rigidly bound to `boneIdx`.
   */
  withBone(boneIdx, fn) {
    const prevBone = this._currentBone;
    const prevFn = this._currentWeightFn;
    this._currentBone = boneIdx | 0;
    this._currentWeightFn = null;
    try {
      fn(this);
    } finally {
      this._currentBone = prevBone;
      this._currentWeightFn = prevFn;
    }
    return this;
  }

  /**
   * Run builder calls bound via a spatial weight function `(pos, u, v) => [[boneIdx, w], ...]`.
   */
  withWeightFn(weightFn, fn) {
    const prevFn = this._currentWeightFn;
    this._currentWeightFn = weightFn;
    try {
      fn(this);
    } finally {
      this._currentWeightFn = prevFn;
    }
    return this;
  }

  /**
   * Loft across rings with smooth per-ring / per-vertex multi-bone weights.
   *
   * `boneWeightFn(ringT, ringIdx, pos)` returns:
   *   - `[[boneA, wA], [boneB, wB], ...]` (up to 4 pairs, auto-normalized to sum===1.0), OR
   *   - `{ joints, weights }`, OR
   *   - `boneIdx` (single integer for rigid section).
   */
  addSmoothSkinnedLoft(rings, boneWeightFn, opts = {}) {
    let activeRingIdx = 0;
    let activeRingT = 0;
    const prevFn = this._currentWeightFn;
    this._currentWeightFn = (pos) => boneWeightFn(activeRingT, activeRingIdx, pos);
    try {
      this.addLoft(rings, {
        ...opts,
        onRingStart: (r, totalR) => {
          activeRingIdx = r;
          activeRingT = totalR > 1 ? r / (totalR - 1) : 0;
        },
      });
    } finally {
      this._currentWeightFn = prevFn;
    }
    return this;
  }

  /**
   * Copy a regular MeshBuilder rigidly attached to `boneIdx` (optional transform).
   */
  addRigidBonePart(builder, boneIdx, xform = null) {
    return this.withBone(boneIdx, () => {
      this.merge(builder, xform);
    });
  }

  /**
   * Copy a regular MeshBuilder with smooth spatial weights `weightFn(pos)`.
   */
  addSkinnedPart(builder, weightFn, xform = null) {
    return this.withWeightFn(weightFn, () => {
      this.merge(builder, xform);
    });
  }
}

// ============================================================================
//  6. Slot Pools (Ergonomic Multi-Material Primitive Collectors)
// ============================================================================
export function createSlotPool(isSkinned = false) {
  const map = new Map();
  return {
    get(slotName) {
      if (!SLOT_MATERIALS[slotName]) {
        throw new Error(`Unknown canonical material slot: "${slotName}"`);
      }
      let b = map.get(slotName);
      if (!b) {
        b = isSkinned ? new SkinnedMeshBuilder() : new MeshBuilder();
        map.set(slotName, b);
      }
      return b;
    },
    toPrimitives() {
      const prims = [];
      for (const [material, builder] of map.entries()) {
        if (!builder.isEmpty) prims.push({ builder, material });
      }
      return prims;
    },
    hasGeometry() {
      for (const builder of map.values()) {
        if (!builder.isEmpty) return true;
      }
      return false;
    },
  };
}

// ============================================================================
//  7. 4x4 Column-Major Matrix Math for glTF Skins / InverseBindMatrices
// ============================================================================
function mat4Identity() {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

function mat4FromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx,       (xz - wy) * sx,       0,
    (xy - wz) * sy,       (1 - (xx + zz)) * sy, (yz + wx) * sy,       0,
    (xz + wy) * sz,       (yz - wx) * sz,       (1 - (xx + yy)) * sz, 0,
    t[0],                 t[1],                 t[2],                 1,
  ];
}

function mat4Mul(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    const c4 = c * 4;
    const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
    out[c4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4Invert(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return mat4Identity();
  det = 1.0 / det;

  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * det,
    (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det,
    (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det,
    (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det,
    (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det,
    (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det,
    (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det,
    (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det,
    (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ];
}

/**
 * Compute column-major inverse bind matrices (Float32Array, 16 * joints.length)
 * directly from a glTF `nodes` array and `jointNodeIndices`.
 */
export function computeInverseBindMatrices(nodes, jointNodeIndices) {
  const parentOf = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    const ch = nodes[i].children;
    if (Array.isArray(ch)) {
      for (const c of ch) parentOf[c] = i;
    }
  }
  const worldCache = new Array(nodes.length).fill(null);
  const getWorld = (idx) => {
    if (worldCache[idx]) return worldCache[idx];
    const nd = nodes[idx];
    const local = nd.matrix
      ? nd.matrix.slice()
      : mat4FromTRS(nd.translation || [0, 0, 0], nd.rotation || [0, 0, 0, 1], nd.scale || [1, 1, 1]);
    const p = parentOf[idx];
    const world = p >= 0 ? mat4Mul(getWorld(p), local) : local;
    worldCache[idx] = world;
    return world;
  };

  const out = new Float32Array(jointNodeIndices.length * 16);
  for (let j = 0; j < jointNodeIndices.length; j++) {
    const inv = mat4Invert(getWorld(jointNodeIndices[j]));
    out.set(inv, j * 16);
  }
  return out;
}

// ============================================================================
//  8. glTF 2.0 Binary (.glb) Writer & Validator
// ============================================================================
/**
 * Serialize meshes, nodes, materials, optional skins & extras to a strict glTF 2.0 .glb binary.
 *
 * @param {object} config
 * @param {string} config.outPath - Output `.glb` path (parent dirs auto-created).
 * @param {Array<object>} config.nodes - glTF nodes array.
 * @param {Array<{name: string, primitives: Array<{builder: MeshBuilder|SkinnedMeshBuilder, material?: string, matIndex?: number}>}>} config.meshes
 * @param {Array<object>} [config.materials] - Explicit glTF materials (optional if primitives use canonical `material` slot strings).
 * @param {Array<{name?: string, joints: number[], skeleton?: number, inverseBindMatrices?: Float32Array|number[]}>} [config.skins]
 * @param {number[]} [config.sceneNodes=[0]] - Root node indices for default scene.
 * @param {string} [config.sceneName='Sandstorm_Asset']
 * @param {object} [config.extras] - Extra metadata written into `asset.extras`.
 * @param {string} [config.generator]
 * @returns {{ outPath: string, byteLength: number, vertices: number, triangles: number, materials: number, primitives: number, nodes: string[], skinnedVertices: number }}
 */
export function writeGLB({
  outPath,
  nodes,
  meshes,
  materials = null,
  skins = null,
  sceneNodes = [0],
  sceneName = 'Sandstorm_Asset',
  extras = null,
  generator = 'Sandstorm v4.0 GLB Builder',
}) {
  const chunks = [];
  let byteOffset = 0;
  const bufferViews = [];
  const accessors = [];

  function pushBin(buf, target = 0) {
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      byteOffset += pad;
    }
    const bvIdx = bufferViews.length;
    const bv = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target) bv.target = target;
    bufferViews.push(bv);
    chunks.push(buf);
    byteOffset += buf.length;
    return bvIdx;
  }

  // Resolve materials: support both explicit `materials` array and canonical `material` slot names
  const finalMaterials = Array.isArray(materials) ? materials.map((m) => structuredClone(m)) : [];
  const slotIndexMap = new Map();
  for (let i = 0; i < finalMaterials.length; i++) {
    if (finalMaterials[i]?.name) slotIndexMap.set(finalMaterials[i].name, i);
  }

  function resolveMaterialIndex(prim) {
    if (typeof prim.matIndex === 'number') return prim.matIndex;
    if (typeof prim.material === 'number') return prim.material;
    if (typeof prim.material === 'string') {
      if (slotIndexMap.has(prim.material)) return slotIndexMap.get(prim.material);
      const idx = finalMaterials.length;
      finalMaterials.push(getSlotMaterial(prim.material));
      slotIndexMap.set(prim.material, idx);
      return idx;
    }
    throw new Error('Primitive must specify `material` (canonical slot name) or `matIndex`.');
  }

  let totalVerts = 0;
  let totalTris = 0;
  let totalPrims = 0;
  let skinnedVerts = 0;

  const gltfMeshes = meshes.map((meshDef) => {
    const gltfPrims = [];
    for (const prim of meshDef.primitives) {
      const b = prim.builder;
      if (!b || b.idx.length === 0 || b.pos.length === 0) continue;

      const vc = b.pos.length / 3;
      const ic = b.idx.length;
      const matIdx = resolveMaterialIndex(prim);

      totalVerts += vc;
      totalTris += ic / 3;
      totalPrims++;

      const posArr = new Float32Array(b.pos);
      const nrmArr = new Float32Array(b.nrm);
      const uvArr = new Float32Array(b.uv);
      const use32 = vc > 65535;
      const idxArr = use32 ? new Uint32Array(b.idx) : new Uint16Array(b.idx);

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < posArr.length; i += 3) {
        const x = posArr[i], y = posArr[i + 1], z = posArr[i + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new Error(`Non-finite vertex position in mesh "${meshDef.name}"`);
        }
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }

      const bvPos = pushBin(Buffer.from(posArr.buffer, posArr.byteOffset, posArr.byteLength), 34962);
      const bvNrm = pushBin(Buffer.from(nrmArr.buffer, nrmArr.byteOffset, nrmArr.byteLength), 34962);
      const bvUv = pushBin(Buffer.from(uvArr.buffer, uvArr.byteOffset, uvArr.byteLength), 34962);
      const bvIdx = pushBin(Buffer.from(idxArr.buffer, idxArr.byteOffset, idxArr.byteLength), 34963);

      const accPos = accessors.length;
      accessors.push({
        bufferView: bvPos, componentType: 5126, count: vc, type: 'VEC3',
        min: [minX, minY, minZ], max: [maxX, maxY, maxZ],
      });
      const accNrm = accessors.length;
      accessors.push({ bufferView: bvNrm, componentType: 5126, count: vc, type: 'VEC3' });
      const accUv = accessors.length;
      accessors.push({ bufferView: bvUv, componentType: 5126, count: vc, type: 'VEC2' });
      const accIdx = accessors.length;
      accessors.push({
        bufferView: bvIdx, componentType: use32 ? 5125 : 5123, count: ic, type: 'SCALAR',
      });

      const attributes = { POSITION: accPos, NORMAL: accNrm, TEXCOORD_0: accUv };

      // Optional skinning attributes (JOINTS_0 UNSIGNED_SHORT VEC4, WEIGHTS_0 FLOAT VEC4)
      if (Array.isArray(b.joints) && b.joints.length === vc * 4 &&
          Array.isArray(b.weights) && b.weights.length === vc * 4) {
        const jArr = new Uint16Array(b.joints);
        const wArr = new Float32Array(b.weights);
        // Strict weight normalization guard
        for (let v = 0; v < vc; v++) {
          const o = v * 4;
          const sum = wArr[o] + wArr[o + 1] + wArr[o + 2] + wArr[o + 3];
          if (Math.abs(sum - 1.0) > 1e-4) {
            throw new Error(`Unnormalized skin weight (sum=${sum}) at vertex ${v} in mesh "${meshDef.name}"`);
          }
        }
        const bvJoints = pushBin(Buffer.from(jArr.buffer, jArr.byteOffset, jArr.byteLength), 34962);
        const bvWeights = pushBin(Buffer.from(wArr.buffer, wArr.byteOffset, wArr.byteLength), 34962);
        const accJoints = accessors.length;
        accessors.push({ bufferView: bvJoints, componentType: 5123, count: vc, type: 'VEC4' });
        const accWeights = accessors.length;
        accessors.push({ bufferView: bvWeights, componentType: 5126, count: vc, type: 'VEC4' });
        attributes.JOINTS_0 = accJoints;
        attributes.WEIGHTS_0 = accWeights;
        skinnedVerts += vc;
      }

      gltfPrims.push({ attributes, indices: accIdx, material: matIdx });
    }
    return { name: meshDef.name, primitives: gltfPrims };
  });

  // Optional glTF skins (with auto-computed or supplied inverseBindMatrices)
  let gltfSkins = undefined;
  if (Array.isArray(skins) && skins.length > 0) {
    gltfSkins = skins.map((skinDef, sIdx) => {
      const joints = skinDef.joints;
      if (!Array.isArray(joints) || joints.length === 0) {
        throw new Error(`Skin #${sIdx} must define non-empty joints array`);
      }
      const ibmArr = skinDef.inverseBindMatrices
        ? (skinDef.inverseBindMatrices instanceof Float32Array
          ? skinDef.inverseBindMatrices
          : new Float32Array(skinDef.inverseBindMatrices))
        : computeInverseBindMatrices(nodes, joints);
      if (ibmArr.length !== joints.length * 16) {
        throw new Error(`Skin #${sIdx} inverseBindMatrices length mismatch (${ibmArr.length} vs ${joints.length * 16})`);
      }
      // glTF 2.0: IBM bufferView MUST NOT specify target
      const bvIBM = pushBin(Buffer.from(ibmArr.buffer, ibmArr.byteOffset, ibmArr.byteLength), 0);
      const accIBM = accessors.length;
      accessors.push({ bufferView: bvIBM, componentType: 5126, count: joints.length, type: 'MAT4' });
      const outSkin = {
        name: skinDef.name || `Skin_${sIdx}`,
        joints,
        inverseBindMatrices: accIBM,
      };
      if (typeof skinDef.skeleton === 'number') outSkin.skeleton = skinDef.skeleton;
      return outSkin;
    });
  }

  const padBin = (4 - (byteOffset % 4)) % 4;
  if (padBin) {
    chunks.push(Buffer.alloc(padBin));
    byteOffset += padBin;
  }
  const binBuf = Buffer.concat(chunks);

  const gltf = {
    asset: {
      version: '2.0',
      generator,
      ...(extras ? { extras } : {}),
    },
    scene: 0,
    scenes: [{ name: sceneName, nodes: sceneNodes }],
    nodes,
    meshes: gltfMeshes,
    materials: finalMaterials,
    ...(gltfSkins ? { skins: gltfSkins } : {}),
    bufferViews,
    accessors,
    buffers: [{ byteLength: binBuf.length }],
  };

  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  const totalLength = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);          // version 2
  header.writeUInt32LE(totalLength, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binBuf.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  const glb = Buffer.concat([header, jsonHdr, jsonBuf, binHdr, binBuf]);
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, glb);
  }

  return {
    outPath,
    byteLength: glb.length,
    vertices: totalVerts,
    triangles: totalTris,
    materials: finalMaterials.length,
    materialNames: finalMaterials.map((m) => m.name),
    primitives: totalPrims,
    nodes: nodes.map((n) => n.name),
    skinnedVertices: skinnedVerts,
  };
}

/**
 * Read-only strict glTF 2.0 binary validator for automated build verification.
 */
export function validateGLB(filePathOrBuf, opts = {}) {
  const buf = Buffer.isBuffer(filePathOrBuf) ? filePathOrBuf : fs.readFileSync(filePathOrBuf);
  const errors = [];
  if (buf.length < 28) {
    return { ok: false, errors: ['File too short for GLB header'] };
  }
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const totalLen = buf.readUInt32LE(8);
  if (magic !== 0x46546c67) errors.push(`Bad GLB magic: 0x${magic.toString(16)}`);
  if (version !== 2) errors.push(`Unsupported glTF version: ${version}`);
  if (totalLen !== buf.length) errors.push(`Declared length ${totalLen} != file length ${buf.length}`);
  if (totalLen % 4 !== 0) errors.push(`Total GLB length ${totalLen} not 4-byte aligned`);

  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a) errors.push('Chunk 0 is not JSON');
  if (jsonLen % 4 !== 0) errors.push('JSON chunk length not 4-byte aligned');
  const jsonStr = buf.subarray(20, 20 + jsonLen).toString('utf8');
  let gltf;
  try {
    gltf = JSON.parse(jsonStr);
  } catch (e) {
    return { ok: false, errors: [`Invalid JSON chunk: ${e.message}`] };
  }

  const binStart = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binStart);
  const binType = buf.readUInt32LE(binStart + 4);
  if (binType !== 0x004e4942) errors.push('Chunk 1 is not BIN');
  if (binLen % 4 !== 0) errors.push('BIN chunk length not 4-byte aligned');
  const binData = buf.subarray(binStart + 8, binStart + 8 + binLen);

  let vertices = 0, triangles = 0, maxWeightErr = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const mesh of gltf.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const accPos = gltf.accessors[prim.attributes.POSITION];
      if (!accPos || !Array.isArray(accPos.min) || !Array.isArray(accPos.max)) {
        errors.push(`Mesh ${mesh.name} missing POSITION min/max`);
      } else {
        vertices += accPos.count;
        if (accPos.min[0] < minX) minX = accPos.min[0];
        if (accPos.min[1] < minY) minY = accPos.min[1];
        if (accPos.min[2] < minZ) minZ = accPos.min[2];
        if (accPos.max[0] > maxX) maxX = accPos.max[0];
        if (accPos.max[1] > maxY) maxY = accPos.max[1];
        if (accPos.max[2] > maxZ) maxZ = accPos.max[2];
        // Verify actual POSITION buffer values stay within declared min/max
        const bv = gltf.bufferViews[accPos.bufferView];
        const f32 = new Float32Array(binData.buffer, binData.byteOffset + bv.byteOffset, accPos.count * 3);
        for (let i = 0; i < f32.length; i += 3) {
          for (let k = 0; k < 3; k++) {
            const val = f32[i + k];
            if (!Number.isFinite(val)) errors.push(`NaN/Inf in POSITION of ${mesh.name}`);
            if (val < accPos.min[k] - 1e-6 || val > accPos.max[k] + 1e-6) {
              errors.push(`POSITION out of min/max bounds in ${mesh.name}`);
              break;
            }
          }
        }
      }
      if (prim.indices != null) {
        const accIdx = gltf.accessors[prim.indices];
        triangles += Math.round(accIdx.count / 3);
      }
      if (prim.attributes.WEIGHTS_0 != null) {
        const accW = gltf.accessors[prim.attributes.WEIGHTS_0];
        const bvW = gltf.bufferViews[accW.bufferView];
        const w32 = new Float32Array(binData.buffer, binData.byteOffset + bvW.byteOffset, accW.count * 4);
        for (let v = 0; v < accW.count; v++) {
          const sum = w32[v * 4] + w32[v * 4 + 1] + w32[v * 4 + 2] + w32[v * 4 + 3];
          const err = Math.abs(sum - 1.0);
          if (err > maxWeightErr) maxWeightErr = err;
          if (err > 1e-4) {
            errors.push(`Skin weight sum=${sum} at v=${v} in ${mesh.name}`);
            break;
          }
        }
      }
    }
  }

  const nodeNames = (gltf.nodes || []).map((n) => n.name);
  if (Array.isArray(opts.requiredNodes)) {
    for (const req of opts.requiredNodes) {
      if (!nodeNames.includes(req)) errors.push(`Missing required node "${req}"`);
    }
  }
  if (opts.minTriangles && triangles < opts.minTriangles) {
    errors.push(`Triangles ${triangles} < min ${opts.minTriangles}`);
  }
  if (opts.maxTriangles && triangles > opts.maxTriangles) {
    errors.push(`Triangles ${triangles} > max ${opts.maxTriangles}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    byteLength: buf.length,
    vertices,
    triangles,
    nodes: nodeNames,
    materials: (gltf.materials || []).map((m) => m.name),
    skins: (gltf.skins || []).length,
    maxWeightErr,
    bounds: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      size: [maxX - minX, maxY - minY, maxZ - minZ],
    },
  };
}
