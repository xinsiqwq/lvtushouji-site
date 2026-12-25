import * as T from "three";
import { V, rng, TAU, halos, mesh } from "../objects.js";

const clamp = T.MathUtils.clamp;
function particles(parent, count) {
  const points = halos(
    parent,
    Array.from({ length: count }, () => [V(), 0.1, [0, 0, 0]]),
  );
  points.frustumCulled = false;
  const { position, diameter, tint } = points.geometry.attributes;
  for (const a of [position, diameter, tint]) a.setUsage(T.DynamicDrawUsage);
  return {
    put(i, x, y, z, d, r, g, b) {
      position.setXYZ(i, x, y, z);
      diameter.setX(i, d);
      tint.setXYZ(i, r, g, b);
    },
    flush() {
      for (const a of [position, diameter, tint]) a.needsUpdate = true;
    },
  };
}

// Wind and fall speed are independent for each depth layer. Fade out
// before recycling a flake so there is no jump in the foreground.
export function winterSky(scene, small) {
  const random = rng(7621);
  const seeds = Array.from({ length: small ? 380 : 830 }, () => {
    const z = random() * 13 - 6;
    return {
      z,
      x: random(),
      y: random(),
      spin: random() * TAU,
      wind: random() * 0.35 + 0.09,
      speed: 0.05 + random() * 0.082,
      size: 0.018 + random() ** 3 * 0.077,
      glow: random() * 0.76 + 0.24,
    };
  });
  const snow = particles(scene, seeds.length);
  const comet = particles(scene, 3 * 54);
  return (time, width, height, offset, drift) => {
    for (let i = 0; i < seeds.length; i++) {
      const { x, y, z, spin, wind, speed, size, glow } = seeds[i];
      const phase = (time * speed + y) % 1;
      const depth = (10 - z) * 0.1;
      const px = (x - 0.5) * 1.3 * width + 0.36 * Math.sin(time * wind + spin) + drift.x * z * 0.023;
      const py = (0.5 - phase) * height * 1.15 + 0.085 * Math.sin(time * 1.8 + spin);
      const a =
        glow * (0.66 + 0.31 * Math.sin(time * 1.93 + spin)) * Math.min(1, phase * 12, (1 - phase) * 12);
      snow.put(
        i,
        (px + offset) * depth,
        py * depth,
        z,
        size * (0.86 + 0.14 * Math.sin(time + spin)),
        a * 0.95,
        a * 0.96,
        a * 1.2,
      );
    }
    snow.flush();
    // Three offset meteor paths. Width, height and tail age use view units.
    for (let j = 0; j < 3; j++) {
      const p = ((time / (6.9 + j * 0.61) + 0.06 + 0.31 * j) % 1) * 3.8;
      for (let i = 0; i < 54; i++) {
        const u = p - i * 0.0046,
          fade = (1 - i / 54) ** 2;
        const x = (0.77 - u * 1.22 - j * 0.13) * width + offset;
        const y = (0.51 - 0.38 * u - 0.086 * j) * height;
        const a = fade * clamp(12 * u, 0, 1) * clamp((1.26 - u) * 4, 0, 1);
        comet.put(
          j * 54 + i,
          1.58 * x,
          y * 1.58,
          -5.8,
          i === 0 ? 0.56 : 0.12,
          a * 1.7,
          a * 2.28,
          a * 3.1,
        );
      }
    }
    comet.flush();
  };
}

// A folded paper plane with lit undersides and a gold spine.
function makeLetter(parent) {
  const craft = new T.Group();
  parent.add(craft);
  const nose = V(0.45, 0.01, 0),
    ridge = V(-0.23, -0.14, 0);
  for (const side of [-1, 1]) {
    const seam = V(-0.24, 0.045, 0.042 * side);
    for (const [b, c, color] of [
      [seam, V(-0.38, 0.066, 0.32 * side), 0xffedce],
      [seam, ridge, 0xd65032],
    ]) {
      const g = new T.BufferGeometry();
      g.setFromPoints([nose, b, c]);
      g.computeVertexNormals();
      mesh(
        craft,
        g,
        new T.MeshStandardMaterial({
          color,
          side: T.DoubleSide,
          roughness: 0.48,
          emissive: color,
          emissiveIntensity: 0.44,
        }),
        V(),
        false,
      );
    }
  }
  halos(craft, [[ridge, 0.52, [2.5, 1.4, 0.24]]], true);
  return craft;
}
export const flightDuration = 3.85;
export function flightPoint(u) {
  const t = clamp(u, 0, 1);
  const a = -TAU * (1.83 * t - 0.19);
  const r = (3.12 + 0.82 * Math.exp(-t * 17)) * (1 - t) ** 0.74;
  return V(r * Math.sin(a), -1.85 + t * 4.55 + 0.36 * Math.sin(t * TAU), r * Math.cos(a));
}
export function delivery(scene) {
  const plane = makeLetter(scene),
    tail = particles(scene, 176);
  const flash = new T.PointLight(0xffd17a, 0, 5, 1.7);
  scene.add(flash);
  const random = rng(526);
  const sparks = Array.from({ length: 480 }, (_, i) => {
    const z = random() * 2 - 1,
      angle = random() * TAU;
    const speed = 2.3 + random() * 4.9;
    const rad = Math.sqrt(1 - z * z);
    const dir = V(rad * Math.cos(angle), rad * Math.sin(angle), z).multiplyScalar(speed);
    const color = i % 3 === 0 ? [0.5, 1.85, 1.67] : i % 4 === 0 ? [3, 0.47, 0.16] : [2.9, 1.52, 0.38];
    return { dir, color, life: 1 + random() * 0.8, delay: random() * 0.19 };
  });
  const burst = particles(scene, sparks.length);
  let center = V(),
    age = 4;
  return {
    explode(p) {
      center.copy(p);
      age = 0;
    },
    frame(dt, clock, active) {
      const u = clock / flightDuration;
      const p = flightPoint(u);
      plane.visible = active && u < 1;
      if (plane.visible) {
        plane.position.copy(p);
        const forward = flightPoint(u + 0.001)
          .sub(p)
          .normalize();
        plane.quaternion.setFromUnitVectors(V(1, 0, 0), forward);
        plane.rotateX(0.69 + 0.39 * Math.sin(TAU * 2 * u));
        plane.scale.setScalar(Math.min(1, u * 10, 10 * (1 - u)));
      }
      if (active) {
        for (let i = 0; i < 176; i++) {
          const q = u - 0.00122 * i,
            v = flightPoint(q),
            intensity = (1 - i / 176) ** 2 * clamp((1.17 - u) * 6, 0, 1);
          const a = q < 0 ? 0 : intensity;
          tail.put(i, v.x, v.y, v.z, 0.274 - i * 0.001, a * 4.6, a * 2.2, a * 0.51);
        }
        tail.flush();
      }
      if (age <= 2.1) {
        age += dt;
        for (let i = 0; i < sparks.length; i++) {
          const { dir, color, life, delay } = sparks[i];
          const t = Math.max(0, age - delay);
          const k = (1 - Math.exp(-1.65 * t)) * 0.61;
          const intensity = clamp(1 - t / life, 0, 1) ** 1.4;
          burst.put(
            i,
            center.x + dir.x * k,
            center.y + dir.y * k - 0.93 * t * t,
            center.z + dir.z * k,
            0.08 + intensity * 0.12,
            color[0] * intensity,
            color[1] * intensity,
            color[2] * intensity,
          );
        }
        burst.flush();
      }
      flash.position.copy(age < 1 ? center : p);
      flash.intensity = age < 1 ? 8 * (1 - age) ** 3 : plane.visible ? 2.5 : 0;
    },
  };
}
