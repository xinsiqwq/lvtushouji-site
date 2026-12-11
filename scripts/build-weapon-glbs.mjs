#!/usr/bin/env node
/**
 * build-weapon-glbs.mjs
 *
 * Sandstorm v4.0 umbrella weapon GLB build, binary validator, and manifest generator.
 * - Executes `scripts/weapons/build-main-weapons.mjs` (13 primary long guns)
 * - Executes `scripts/weapons/build-aux-weapons.mjs` (14 pistols, melee, zeus, grenades, C4)
 * - Validates all 27 `.glb` files (glTF 2.0 header, 4-byte chunk alignment, finite
 *   attributes, unit normals, accessor min/max, canonical 5-zone material names,
 *   required animation/mount nodes, exact pivots/hierarchies, triangle & byte budgets)
 * - Writes `public/sandstorm/assets/models/weapons/manifest.json`
 *
 * CLI flags:
 *   --validate-only   Skip running builders; validate existing GLBs and write manifest
 *   --main-only       Run and validate only the 13 main weapons
 *   --aux-only        Run and validate only the 14 aux weapons
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const WEAPONS_DIR = path.join(ROOT, 'public', 'sandstorm', 'assets', 'models', 'weapons');
const MANIFEST_PATH = path.join(WEAPONS_DIR, 'manifest.json');
const MAIN_SCRIPT = path.join(__dirname, 'weapons', 'build-main-weapons.mjs');
const AUX_SCRIPT = path.join(__dirname, 'weapons', 'build-aux-weapons.mjs');

const CANONICAL_MAT_PREFIX = /^(Primary|Accent|Blade|Grip|Keep)_/;

export const WEAPON_SPECS = [
  // 7 Assault Rifles (main)
  { id: 'ak47',   name: 'AK-47',       category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'm4a4',   name: 'M4A4',        category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'm4a1s',  name: 'M4A1-S',      category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'aug',    name: 'AUG',         category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'sg553',  name: 'SG 553',      category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'galil',  name: 'Galil AR',    category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'famas',  name: 'FAMAS',       category: 'rifle',   group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  // 2 Sniper Rifles (main)
  { id: 'awp',    name: 'AWP',         category: 'sniper',  group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  { id: 'ssg08',  name: 'SSG 08',      category: 'sniper',  group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1200, maxTris: 12000, maxKB: 280 },
  // 2 SMGs (main)
  { id: 'p90',    name: 'P90',         category: 'smg',     group: 'main', requiredNodes: ['Body', 'Mag', 'Muzzle', 'Eject', 'Grip', 'Guard'],         minTris: 1000, maxTris: 12000, maxKB: 280 },
  { id: 'mp9',    name: 'MP9',         category: 'smg',     group: 'main', requiredNodes: ['Body', 'Mag', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1000, maxTris: 12000, maxKB: 280 },
  // 2 Shotguns (main)
  { id: 'nova',   name: 'Nova',        category: 'shotgun', group: 'main', requiredNodes: ['Body', 'Pump', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 1000, maxTris: 12000, maxKB: 280 },
  { id: 'xm1014', name: 'XM1014',      category: 'shotgun', group: 'main', requiredNodes: ['Body', 'Bolt', 'Muzzle', 'Eject', 'Grip', 'Guard'],         minTris: 1200, maxTris: 12000, maxKB: 280 },
  // 4 Pistols (aux)
  { id: 'deagle', name: 'Desert Eagle', category: 'pistol', group: 'aux', requiredNodes: ['Body', 'Slide', 'Mag', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 800, maxTris: 10000, maxKB: 220 },
  { id: 'usp',    name: 'USP-S',        category: 'pistol', group: 'aux', requiredNodes: ['Body', 'Slide', 'Mag', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 800, maxTris: 10000, maxKB: 220 },
  { id: 'p250',   name: 'P250',         category: 'pistol', group: 'aux', requiredNodes: ['Body', 'Slide', 'Mag', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 800, maxTris: 10000, maxKB: 220 },
  { id: 'glock',  name: 'Glock-18',     category: 'pistol', group: 'aux', requiredNodes: ['Body', 'Slide', 'Mag', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 800, maxTris: 10000, maxKB: 220 },
  // 3 Knives (aux)
  { id: 'butterfly', name: 'Butterfly Knife', category: 'knife', group: 'aux', requiredNodes: ['Body', 'BflyPiv', 'BflyBlade', 'BflyBite', 'Muzzle', 'Grip'], minTris: 600, maxTris: 9000, maxKB: 200 },
  { id: 'karambit',  name: 'Karambit',        category: 'knife', group: 'aux', requiredNodes: ['Karambit', 'Muzzle', 'Grip'],                               minTris: 600, maxTris: 9000, maxKB: 200 },
  { id: 'knife',     name: 'Combat Knife',    category: 'knife', group: 'aux', requiredNodes: ['Body', 'Muzzle', 'Grip'],                                   minTris: 500, maxTris: 9000, maxKB: 200 },
  // 1 Special (aux)
  { id: 'zeus',   name: 'Zeus x27',    category: 'zeus',    group: 'aux', requiredNodes: ['Body', 'Charge', 'Spark', 'Muzzle', 'Eject', 'Grip', 'Guard'], minTris: 700, maxTris: 9000, maxKB: 200 },
  // 5 Grenades (aux)
  { id: 'he',      name: 'HE Grenade',     category: 'grenade', group: 'aux', requiredNodes: ['Body', 'Pin', 'Grip'],           minTris: 500, maxTris: 9000, maxKB: 200 },
  { id: 'flash',   name: 'Flashbang',      category: 'grenade', group: 'aux', requiredNodes: ['Body', 'Pin', 'Grip'],           minTris: 500, maxTris: 9000, maxKB: 200 },
  { id: 'smoke',   name: 'Smoke Grenade',  category: 'grenade', group: 'aux', requiredNodes: ['Body', 'Pin', 'Grip'],           minTris: 500, maxTris: 9000, maxKB: 200 },
  { id: 'molotov', name: 'Molotov',        category: 'grenade', group: 'aux', requiredNodes: ['Body', 'Flame', 'Muzzle', 'Grip'], minTris: 500, maxTris: 9000, maxKB: 200 },
  { id: 'decoy',   name: 'Decoy Grenade',  category: 'grenade', group: 'aux', requiredNodes: ['Body', 'Pin', 'Grip'],           minTris: 500, maxTris: 9000, maxKB: 200 },
  // 1 Objective (aux)
  { id: 'c4',      name: 'C4 Explosive',   category: 'c4',      group: 'aux', requiredNodes: ['Body', 'Grip'],                  minTris: 500, maxTris: 9000, maxKB: 200 },
];

const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function approxVec3(actual, expected, eps = 1e-4) {
  const a = actual || [0, 0, 0];
  return (
    Math.abs(a[0] - expected[0]) <= eps &&
    Math.abs(a[1] - expected[1]) <= eps &&
    Math.abs(a[2] - expected[2]) <= eps
  );
}

export function validateGLB(filePath, spec) {
  const errors = [];
  const warnings = [];
  if (!fs.existsSync(filePath)) {
    return { ok: false, errors: [`Missing file: ${filePath}`], warnings, info: null };
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < 28) {
    return { ok: false, errors: [`File too small (${buf.length} B)`], warnings, info: null };
  }
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const declaredLen = buf.readUInt32LE(8);
  if (magic !== 0x46546c67) errors.push(`Invalid GLB magic: 0x${magic.toString(16)}`);
  if (version !== 2) errors.push(`Expected glTF version 2, got ${version}`);
  if (declaredLen !== buf.length) errors.push(`Header length ${declaredLen} !== actual ${buf.length}`);
  if (buf.length % 4 !== 0) errors.push(`Total GLB byte length ${buf.length} is not 4-byte aligned`);

  // Parse chunks
  let offset = 12;
  let jsonChunk = null;
  let binChunk = null;
  while (offset + 8 <= buf.length) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkLen % 4 !== 0) errors.push(`Chunk 0x${chunkType.toString(16)} length ${chunkLen} not 4-byte aligned`);
    if (offset + chunkLen > buf.length) {
      errors.push(`Chunk 0x${chunkType.toString(16)} overflows file`);
      break;
    }
    const data = buf.subarray(offset, offset + chunkLen);
    if (chunkType === 0x4e4f534a && !jsonChunk) jsonChunk = data;
    else if (chunkType === 0x004e4942 && !binChunk) binChunk = data;
    offset += chunkLen;
  }
  if (!jsonChunk) errors.push('Missing JSON chunk');
  if (!binChunk) errors.push('Missing BIN chunk');
  if (errors.length) return { ok: false, errors, warnings, info: null };

  let gltf;
  try {
    gltf = JSON.parse(jsonChunk.toString('utf8').trim());
  } catch (err) {
    return { ok: false, errors: [`Invalid JSON chunk: ${err.message}`], warnings, info: null };
  }

  const bufferViews = gltf.bufferViews || [];
  const accessors = gltf.accessors || [];
  const nodes = gltf.nodes || [];
  const meshes = gltf.meshes || [];
  const materials = gltf.materials || [];

  // Validate bufferViews stay in bounds
  for (let i = 0; i < bufferViews.length; i++) {
    const bv = bufferViews[i];
    const start = bv.byteOffset || 0;
    const end = start + bv.byteLength;
    if (start < 0 || end > binChunk.length) {
      errors.push(`bufferView[${i}] out of BIN bounds (${start}..${end} > ${binChunk.length})`);
    }
  }

  // Validate accessors
  for (let i = 0; i < accessors.length; i++) {
    const acc = accessors[i];
    const bv = bufferViews[acc.bufferView];
    if (!bv) {
      errors.push(`accessor[${i}] references missing bufferView ${acc.bufferView}`);
      continue;
    }
    const compSize = COMP_BYTES[acc.componentType];
    const numComps = TYPE_COMPS[acc.type];
    if (!compSize || !numComps) {
      errors.push(`accessor[${i}] invalid componentType/type (${acc.componentType}/${acc.type})`);
      continue;
    }
    const byteStart = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const needed = acc.count * numComps * compSize;
    if (byteStart + needed > binChunk.length) {
      errors.push(`accessor[${i}] exceeds BIN chunk`);
    }
  }

  // Inspect meshes, vertices, triangles, bounds, normal validity & face orientation
  let vertices = 0;
  let triangles = 0;
  let primitives = 0;
  let badNormals = 0;
  let flippedFaces = 0;
  let nonFinite = 0;
  const boundsMin = [Infinity, Infinity, Infinity];
  const boundsMax = [-Infinity, -Infinity, -Infinity];

  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi];
    for (const prim of (mesh.primitives || [])) {
      primitives++;
      const posAcc = accessors[prim.attributes?.POSITION];
      const nrmAcc = accessors[prim.attributes?.NORMAL];
      const idxAcc = prim.indices != null ? accessors[prim.indices] : null;
      if (!posAcc) {
        errors.push(`mesh[${mi}] primitive missing POSITION`);
        continue;
      }
      if (!Array.isArray(posAcc.min) || !Array.isArray(posAcc.max) || posAcc.min.length !== 3 || posAcc.max.length !== 3) {
        errors.push(`mesh[${mi}] POSITION accessor missing valid 3D min/max`);
      } else {
        for (let k = 0; k < 3; k++) {
          if (!Number.isFinite(posAcc.min[k]) || !Number.isFinite(posAcc.max[k]) || posAcc.min[k] > posAcc.max[k]) {
            errors.push(`mesh[${mi}] POSITION accessor has invalid min/max on axis ${k}`);
          }
          if (posAcc.min[k] < boundsMin[k]) boundsMin[k] = posAcc.min[k];
          if (posAcc.max[k] > boundsMax[k]) boundsMax[k] = posAcc.max[k];
        }
      }
      vertices += posAcc.count;
      triangles += idxAcc ? Math.floor(idxAcc.count / 3) : Math.floor(posAcc.count / 3);

      // Verify POSITION data finite
      let posF32 = null;
      const posBv = bufferViews[posAcc.bufferView];
      if (posBv && posAcc.componentType === 5126) {
        const off = (posBv.byteOffset || 0) + (posAcc.byteOffset || 0);
        posF32 = new Float32Array(binChunk.buffer, binChunk.byteOffset + off, posAcc.count * 3);
        for (let k = 0; k < posF32.length; k++) {
          if (!Number.isFinite(posF32[k])) nonFinite++;
        }
      }

      // Verify NORMAL data finite & near unit length
      let nrmF32 = null;
      if (nrmAcc && nrmAcc.componentType === 5126) {
        const nrmBv = bufferViews[nrmAcc.bufferView];
        if (nrmBv) {
          const off = (nrmBv.byteOffset || 0) + (nrmAcc.byteOffset || 0);
          nrmF32 = new Float32Array(binChunk.buffer, binChunk.byteOffset + off, nrmAcc.count * 3);
          for (let k = 0; k < nrmF32.length; k += 3) {
            const len = Math.hypot(nrmF32[k], nrmF32[k + 1], nrmF32[k + 2]);
            if (!Number.isFinite(len) || len < 0.9 || len > 1.1) badNormals++;
          }
        }
      }

      // Verify geometric triangle winding agrees with vertex normals (0 inverted faces)
      if (posF32 && nrmF32 && idxAcc) {
        const idxBv = bufferViews[idxAcc.bufferView];
        if (idxBv) {
          const off = (idxBv.byteOffset || 0) + (idxAcc.byteOffset || 0);
          const idxArr = idxAcc.componentType === 5125
            ? new Uint32Array(binChunk.buffer, binChunk.byteOffset + off, idxAcc.count)
            : new Uint16Array(binChunk.buffer, binChunk.byteOffset + off, idxAcc.count);
          for (let t = 0; t < idxArr.length; t += 3) {
            const a = idxArr[t] * 3, b = idxArr[t + 1] * 3, c = idxArr[t + 2] * 3;
            const e1x = posF32[b] - posF32[a], e1y = posF32[b + 1] - posF32[a + 1], e1z = posF32[b + 2] - posF32[a + 2];
            const e2x = posF32[c] - posF32[a], e2y = posF32[c + 1] - posF32[a + 1], e2z = posF32[c + 2] - posF32[a + 2];
            const fnx = e1y * e2z - e1z * e2y;
            const fny = e1z * e2x - e1x * e2z;
            const fnz = e1x * e2y - e1y * e2x;
            const fL = Math.hypot(fnx, fny, fnz);
            if (fL > 1e-11) {
              const vnx = nrmF32[a] + nrmF32[b] + nrmF32[c];
              const vny = nrmF32[a + 1] + nrmF32[b + 1] + nrmF32[c + 1];
              const vnz = nrmF32[a + 2] + nrmF32[b + 2] + nrmF32[c + 2];
              if (fnx * vnx + fny * vny + fnz * vnz < -1e-9) flippedFaces++;
            }
          }
        }
      }
    }
  }
  if (nonFinite > 0) errors.push(`Found ${nonFinite} non-finite position floats`);
  if (badNormals > 0) errors.push(`Found ${badNormals} degenerate/non-unit normals`);
  if (flippedFaces > 0) errors.push(`Found ${flippedFaces} inverted-winding triangles`);

  // Validate triangles & size budget
  if (triangles < spec.minTris) errors.push(`Triangle count ${triangles} below minimum ${spec.minTris}`);
  if (triangles > spec.maxTris) warnings.push(`Triangle count ${triangles} above target ${spec.maxTris}`);
  const kb = buf.length / 1024;
  if (kb > spec.maxKB) warnings.push(`File size ${kb.toFixed(1)} KB exceeds soft budget ${spec.maxKB} KB`);

  // Validate canonical material slot names
  const materialNames = materials.map((m) => m.name || '');
  if (!materialNames.length) errors.push('No materials defined');
  for (const mName of materialNames) {
    if (!CANONICAL_MAT_PREFIX.test(mName)) {
      errors.push(`Non-canonical material slot name "${mName}" (must start with Primary_|Accent_|Blade_|Grip_|Keep_)`);
    }
  }

  // Validate required nodes and special pivots/hierarchies
  const nodeByName = new Map();
  nodes.forEach((n, idx) => {
    if (n.name) nodeByName.set(n.name, { node: n, index: idx });
  });
  for (const req of spec.requiredNodes) {
    if (!nodeByName.has(req)) {
      errors.push(`Missing required node "${req}"`);
    }
  }

  // Special rig contract checks
  if (spec.id === 'butterfly') {
    const piv = nodeByName.get('BflyPiv');
    const blade = nodeByName.get('BflyBlade');
    const bite = nodeByName.get('BflyBite');
    if (piv && blade && bite) {
      if (!approxVec3(piv.node.translation, [0, 0.0025, -0.062], 1e-4)) {
        errors.push(`BflyPiv translation ${JSON.stringify(piv.node.translation)} !== [0, 0.0025, -0.062]`);
      }
      if (!approxVec3(blade.node.translation, [0, 0, 0], 1e-4)) {
        errors.push(`BflyBlade translation ${JSON.stringify(blade.node.translation)} !== [0, 0, 0]`);
      }
      if (!approxVec3(bite.node.translation, [0, -0.005, 0], 1e-4)) {
        errors.push(`BflyBite translation ${JSON.stringify(bite.node.translation)} !== [0, -0.005, 0]`);
      }
      if (!(piv.node.children || []).includes(blade.index)) {
        errors.push('BflyBlade must be a direct child of BflyPiv');
      }
      if (!(blade.node.children || []).includes(bite.index)) {
        errors.push('BflyBite must be a direct child of BflyBlade');
      }
    }
  }
  if (spec.id === 'karambit') {
    const kb = nodeByName.get('Karambit');
    const kbPiv = nodeByName.get('KarambitPiv');
    const pivotTranslation = kbPiv ? kbPiv.node.translation : kb?.node.translation;
    if (!approxVec3(pivotTranslation, [0, -0.002, 0.042], 1e-4)) {
      errors.push(`Karambit pivot translation ${JSON.stringify(pivotTranslation)} !== [0, -0.002, 0.042]`);
    }
  }
  if (['he', 'flash', 'smoke', 'decoy'].includes(spec.id)) {
    const pin = nodeByName.get('Pin');
    if (pin && !approxVec3(pin.node.translation, [-0.018, 0.058, 0], 1e-4)) {
      errors.push(`Pin translation ${JSON.stringify(pin.node.translation)} !== [-0.018, 0.058, 0]`);
    }
  }
  if (spec.id === 'molotov') {
    const flame = nodeByName.get('Flame');
    if (flame && !approxVec3(flame.node.translation, [0.012, 0.164, -0.007], 1e-4)) {
      errors.push(`Flame translation ${JSON.stringify(flame.node.translation)} !== [0.012, 0.164, -0.007]`);
    }
  }
  if (spec.id === 'zeus') {
    const charge = nodeByName.get('Charge');
    const spark = nodeByName.get('Spark');
    if (charge && spark && !(charge.node.children || []).includes(spark.index)) {
      errors.push('Spark must be a child of Charge on zeus.glb');
    }
    if (!materialNames.includes('Keep_zeus_glow')) {
      errors.push('zeus.glb must include material Keep_zeus_glow');
    }
  }
  if (spec.id === 'c4') {
    if (!materialNames.includes('Keep_c4_screen')) {
      errors.push('c4.glb must include material Keep_c4_screen');
    }
  }

  const size = [
    +(boundsMax[0] - boundsMin[0]).toFixed(4),
    +(boundsMax[1] - boundsMin[1]).toFixed(4),
    +(boundsMax[2] - boundsMin[2]).toFixed(4),
  ];

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    info: {
      id: spec.id,
      name: spec.name,
      category: spec.category,
      group: spec.group,
      file: `${spec.id}.glb`,
      bytes: buf.length,
      kb: +kb.toFixed(2),
      vertices,
      triangles,
      primitives,
      materials: materialNames,
      nodes: nodes.map((n) => n.name).filter(Boolean),
      bounds: {
        min: boundsMin.map((v) => +v.toFixed(4)),
        max: boundsMax.map((v) => +v.toFixed(4)),
        size,
      },
    },
  };
}

function runScript(scriptPath, label) {
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Builder script not found: ${scriptPath}`);
  }
  console.log(`\n=== Running ${label} (${path.relative(ROOT, scriptPath)}) ===`);
  execFileSync(process.execPath, [scriptPath], { cwd: ROOT, stdio: 'inherit' });
}

function main() {
  const args = new Set(process.argv.slice(2));
  const validateOnly = args.has('--validate-only');
  const mainOnly = args.has('--main-only');
  const auxOnly = args.has('--aux-only');

  const runMain = !auxOnly;
  const runAux = !mainOnly;

  if (!validateOnly) {
    if (runMain) runScript(MAIN_SCRIPT, 'Main Weapons (13)');
    if (runAux) runScript(AUX_SCRIPT, 'Aux Weapons (14)');
  }

  const targetSpecs = WEAPON_SPECS.filter((s) => (
    (runMain && s.group === 'main') || (runAux && s.group === 'aux')
  ));

  console.log(`\n=== Validating ${targetSpecs.length} weapon GLBs in ${path.relative(ROOT, WEAPONS_DIR)} ===`);
  let totalBytes = 0;
  let totalTris = 0;
  let totalVerts = 0;
  let failCount = 0;
  const weaponsManifest = {};

  for (const spec of targetSpecs) {
    const filePath = path.join(WEAPONS_DIR, `${spec.id}.glb`);
    const res = validateGLB(filePath, spec);
    if (!res.ok) {
      failCount++;
      console.error(`  [FAIL] ${spec.id.padEnd(10)} ${res.errors.join(' | ')}`);
      continue;
    }
    const { info } = res;
    totalBytes += info.bytes;
    totalTris += info.triangles;
    totalVerts += info.vertices;
    weaponsManifest[spec.id] = info;
    const warnStr = res.warnings.length ? `  WARN: ${res.warnings.join('; ')}` : '';
    console.log(
      `  [PASS] ${spec.id.padEnd(10)} ${String(info.triangles).padStart(5)} tris  ${String(info.vertices).padStart(5)} verts  ${info.kb.toFixed(1).padStart(6)} KB  nodes:${info.nodes.length}  mats:${info.materials.length}${warnStr}`,
    );
  }

  const totalMB = totalBytes / (1024 * 1024);
  console.log(`\nSummary: ${targetSpecs.length - failCount}/${targetSpecs.length} passed | ${totalTris.toLocaleString()} tris | ${totalVerts.toLocaleString()} verts | ${totalMB.toFixed(2)} MB (${(totalBytes / 1024).toFixed(1)} KB)`);

  if (failCount > 0) {
    console.error(`\nValidation failed for ${failCount} weapon(s).`);
    process.exit(1);
  }

  if (runMain && runAux) {
    const manifest = {
      version: '4.0',
      generatedAt: new Date().toISOString(),
      rigContract: 'sandstorm-weapon-v4',
      count: targetSpecs.length,
      totalBytes,
      totalKB: +(totalBytes / 1024).toFixed(1),
      totalMB: +totalMB.toFixed(3),
      totalTriangles: totalTris,
      totalVertices: totalVerts,
      weapons: weaponsManifest,
    };
    fs.mkdirSync(WEAPONS_DIR, { recursive: true });
    fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`Manifest written: ${path.relative(ROOT, MANIFEST_PATH)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
