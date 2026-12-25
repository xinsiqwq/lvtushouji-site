import * as T from "three";
import { V, polar, TAU, rng, mesh, batch, metal, starGeometry, halos, tube } from "./objects.js";

// A branch is a curved spine, two ranks of shoots and radial tapered needles.
// Bake the short-range spill from the hundreds of bulbs in tree-local space.
function foliage(tree, branches, lamps, small) {
  const rand = rng(1204),
    pos = [],
    norm = [],
    col = [],
    warm = [];
  const tangent = V(),
    side = V(),
    up = V(),
    out = V(),
    start = V(),
    tip = V(),
    edge = V(),
    n = V();
  const wood = [];
  function shoot(a, b, scale) {
    tangent.subVectors(b, a).normalize();
    side.set(tangent.z, 0, -tangent.x).normalize();
    up.crossVectors(tangent, side);
    const tone = 0.45 + rand() * 0.65;
    const count = Math.ceil(scale * (small ? 26 : 47));
    const length = 0.085 + rand() * 0.08;
    let spill = 0;
    for (const light of lamps) {
      const d = light.distanceToSquared(b);
      if (d < 0.21) spill += 0.005 / (0.012 + d) - 0.022;
    }
    for (let j = 0; j < count; j++) {
      const f = j / count,
        theta = 2.4 * j + rand() * 0.42;
      out.copy(side).multiplyScalar(Math.cos(theta)).addScaledVector(up, Math.sin(theta));
      start.lerpVectors(a, b, f);
      tip
        .copy(start)
        .addScaledVector(out, length * (0.34 + 0.55 * rand()) * (1 - f * 0.36))
        .addScaledVector(tangent, length * (0.35 + rand() * 0.6));
      tip.y += 0.014;
      edge.crossVectors(out, tangent).multiplyScalar((small ? 0.012 : 0.008) * (0.6 + rand() * 0.55));
      n.copy(out).addScaledVector(tangent, -0.3).normalize();
      pos.push(
        start.x - edge.x,
        start.y - edge.y,
        start.z - edge.z,
        start.x + edge.x,
        start.y + edge.y,
        start.z + edge.z,
        tip.x,
        tip.y,
        tip.z,
      );
      const ao = Math.min(1, 0.22 + (0.88 * Math.hypot(tip.x, tip.z)) / (0.22 + (2.65 - tip.y) * 0.49));
      const k = tone * ao * (0.6 + rand() * 0.85);
      for (let v = 0; v < 3; v++) {
        const t = k * (v === 2 ? 1.45 : 0.67);
        norm.push(n.x, n.y, n.z);
        col.push(0.017 * t, 0.103 * t, 0.027 * t);
        warm.push(spill * t);
      }
    }
  }
  for (const { r, y, a, droop } of branches) {
    const axis = polar(1, 0, a),
      right = polar(1, 0, a + Math.PI / 2);
    const at = (f) =>
      axis
        .clone()
        .multiplyScalar(r * f)
        .setY(y - droop * f + 0.18 * f ** 5);
    const m = 6 + Math.ceil(6 * r);
    let last = at(0);
    for (let k = 1; k <= m; k++) {
      const f = k / m,
        p = at(f);
      const dir = p.clone().sub(last);
      const rad = 0.009 + 0.024 * (1 - f);
      wood.push([
        last.clone().lerp(p, 0.5),
        V(rad, dir.length() + 0.014, rad),
        new T.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.normalize()),
      ]);
      if (f > 0.24) {
        for (const sign of [-1, 1]) {
          const w = (0.09 + 0.115 * r) * (1 - 0.68 * f * f) * (0.72 + rand() * 0.55);
          const end = p
            .clone()
            .addScaledVector(right, sign * w)
            .addScaledVector(axis, w * 0.85);
          end.y += w * (rand() * 0.95 - 0.4) + 0.045;
          shoot(last, end, 0.8 + rand() * 0.55);
          if (f < 0.85 && k % 2 === 0)
            shoot(
              last,
              last
                .clone()
                .lerp(end, 0.65)
                .add(V(0, 0.16, 0)),
              0.65,
            );
        }
        shoot(last, p, 0.7);
      }
      last = p;
    }
  }
  const g = new T.BufferGeometry();
  for (const [name, data, size] of [
    ["position", pos, 3],
    ["color", col, 3],
    ["normal", norm, 3],
    ["warm", warm, 1],
  ])
    g.setAttribute(name, new T.Float32BufferAttribute(data, size));
  const pine = new T.MeshStandardMaterial({
    vertexColors: true,
    side: T.DoubleSide,
    roughness: 0.76,
    shadowSide: T.DoubleSide,
  });
  pine.onBeforeCompile = (s) => {
    s.vertexShader =
      "attribute float warm; varying float spill;\n" +
      s.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nspill=warm;");
    s.fragmentShader =
      "varying float spill;\n" +
      s.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance+=vec3(.135,.11,.017)*spill;",
      );
  };
  mesh(tree, g, pine);
  batch(tree, new T.CylinderGeometry(0.83, 1, 1, 5), metal(0x392619, 0, 0.95), wood, false);
}

export function makeFir(tree, small, layered = false) {
  const rand = rng(251226),
    branches = [],
    wires = [],
    lamps = [],
    glow = [];
  const red = metal(0xca0816, 0.66, 0.14),
    gold = metal(0xffbf51, 0.75, 0.19),
    wine = metal(0x920512, 0.49, 0.24);
  const crystal = metal(0xffe9d5, 0.65, 0.12);
  crystal.emissive.setRGB(0.14, 0.083, 0.06);
  red.emissive.setRGB(0.046, 0.001, 0.001);
  gold.emissive.setRGB(0.085, 0.036, 0.004);
  const balls = [[], [], []],
    stars = [],
    caps = [],
    drops = [],
    rings = [],
    beads = [];
  const groups = Array.from({ length: 7 }, () => []);
  const topY = 2.675;
  function light(p, r = 0.018) {
    lamps.push(p);
    const group = Math.floor(rand() * 7);
    groups[layered ? T.MathUtils.clamp(Math.floor(p.y + 3.8), 0, 6) : group].push([p, r]);
    glow.push([p.clone().multiplyScalar(1.012), 0.22, [0.9, 0.31, 0.04]]);
  }
  for (let i = 0; i < 18; i++) {
    const f = i / 17,
      y = 2.25 - f * 5.29,
      base = 0.145 + 2.63 * f ** 0.84;
    const count = Math.floor(6 + 11 * f);
    for (let j = 0; j < count; j++) {
      const a = TAU * (j / count + i * 0.38197) + rand() * 0.14;
      const r = base * (0.806 + 0.28 * rand()),
        h = y + (rand() - 0.5) * 0.17,
        droop = (0.27 + rand() * 0.24) * (0.5 + f);
      branches.push({ r, y: h, a, droop });
      for (let k = 0; k < (i < 3 ? 1 : 2); k++) {
        const t = 0.65 + rand() * 0.43;
        light(
          polar(r * t + 0.04, h - droop * t + 0.18 * t ** 5 + 0.12, a + (rand() - 0.5) * 0.31),
          0.009 + rand() * 0.011,
        );
      }
      if (i < 2 || rand() < 0.36) continue;
      const anchor = polar(r + 0.125, h - droop + 0.18, a);
      const size = (0.079 + rand() * 0.116) * (0.58 + f * 0.65);
      const p = anchor.clone().add(V(0, -size - 0.09, 0));
      wires.push([anchor.clone().add(V(0, -0.067, 0)), V(0.004, 0.14, 0.004)]);
      const kind = rand();
      if (kind < 0.58) {
        balls[rand() < 0.58 ? 0 : rand() < 0.67 ? 1 : 2].push([p, size]);
        caps.push([p.clone().add(V(0, size, 0)), V(size * 0.24, 0.047, size * 0.24)]);
        if (rand() < 0.38)
          rings.push([p, size, new T.Quaternion().setFromEuler(new T.Euler(0.13, a, 0.27))]);
      } else if (kind < 0.82) {
        stars.push([
          p,
          size,
          new T.Quaternion().setFromEuler(new T.Euler(0.1, a, rand() * 0.6 - 0.3, "YXZ")),
        ]);
      } else drops.push([p, V(0.045, size + 0.03, 0.045)]);
    }
  }
  // Scalloped chains sit just beyond the outer shoots.
  for (let i = 0; i < 6; i++) {
    const path = [];
    const radius = 0.52 + i * 0.44,
      height = 1.99 - i * 0.91;
    const count = 6 + i * 2;
    for (let k = 0; k <= count * 12; k++) {
      const t = k / (count * 12);
      const sag = Math.abs(Math.sin(t * Math.PI * count));
      const p = polar(
        radius + 0.07 * sag,
        height - 0.245 * sag + 0.14 * Math.sin(t * TAU * 2 + i),
        t * TAU + i,
      );
      path.push(p);
      beads.push([p, 0.011 + rand() * 0.009]);
      if (k % 3 === 0) light(p, 0.014);
    }
    tube(tree, new T.CatmullRomCurve3(path), 0.006, gold, 180);
  }
  const ball = new T.SphereGeometry(1, 28, 18);
  [red, gold, wine].forEach((m, i) => batch(tree, ball, m, balls[i]));
  batch(tree, new T.SphereGeometry(1, 8, 6), gold, beads, false);
  batch(tree, new T.CylinderGeometry(1, 1, 1, 10), gold, caps.concat(wires), false);
  batch(tree, new T.TorusGeometry(1.005, 0.017, 5, 36), gold, rings, false);
  const star = starGeometry();
  batch(tree, star, gold, stars);
  batch(tree, new T.OctahedronGeometry(1), crystal, drops);
  const topper = mesh(tree, star, metal(0xffcc67, 0.65, 0.19), V(0, topY, 0));
  topper.scale.setScalar(0.39);
  topper.material.emissive.setRGB(0.48, 0.152, 0.014);
  const outline = new T.LineSegments(
    new T.EdgesGeometry(star),
    new T.LineBasicMaterial({ color: new T.Color(4, 2.2, 0.48) }),
  );
  topper.add(outline);
  const sparkle = halos(
    tree,
    [
      [V(), 1.08, [0.9, 0.32, 0.055]],
      [V(), 0.28, [3, 1.5, 0.42]],
      [V(), 1.25, [1.25, 0.54, 0.08]],
    ],
    true,
  );
  const lights = groups.map((list) => {
    const mat = new T.MeshBasicMaterial();
    batch(tree, new T.SphereGeometry(1, 7, 5), mat, list, false);
    return mat;
  });
  const bulbs = halos(tree, glow);
  const flares = lamps
    .filter((p, i) => i % 13 === 0)
    .map((p) => [p.clone().multiplyScalar(1.022), 0.37, [1.83, 0.94, 0.3]]);
  sparkle.position.copy(topper.position);
  halos(tree, flares, true);
  foliage(tree, branches, lamps, small);
  mesh(tree, new T.CylinderGeometry(0.024, 0.14, 5.8, 12), metal(0x37271b, 0, 0.9), V(0, -0.4, 0));
  return {
    reflective: [red, gold, wine, crystal, topper.material],
    topper,
    bulbs,
    lights,
    update(t) {
      sparkle.position
        .copy(topper.position)
        .add(V(0, 0, 0.17).applyQuaternion(tree.quaternion.clone().invert()));
      lights.forEach((m, i) => {
        const energy = 3.15 + 1.6 * Math.sin(t * 1.42 + i * 7.8) + 0.65 * Math.sin(t * 0.8 + i);
        m.color.setRGB(energy * 2.7, energy * 1.25, energy * 0.29);
      });
    },
  };
}
