import * as T from "three";
import { V, TAU, halos } from "../objects.js";
import { delivery, flightDuration, winterSky } from "./sky.js";

const clamp = T.MathUtils.clamp;
const ease = (u) => T.MathUtils.smootherstep(u, 0, 1);
const celebrateEnd = flightDuration + 1.8;
const positions = {
  sun: [0.038, 0.25, 0.073],
  saturn: [1.044, 0.936, 0.17],
  jupiter: [0.16, 0.376, 0.061],
  "earth-day": [0.802, 0.19, 0.037],
  moon: [0.858, 0.19, 0.011],
  neptune: [0.945, 0.57, 0.023],
  uranus: [0.939, 0.305, 0.021],
  mars: [0.31, 0.294, 0.017],
  venus: [0.212, 0.21, 0.014],
};

export function createShow({ scene, tree, camera, system, fir, pendant, wave, canvas, small }) {
  const sky = winterSky(scene, small),
    mail = delivery(scene);
  const theater = new T.Group();
  const layout = system.layout;
  scene.add(theater);
  for (const { object } of layout) theater.add(object);
  const pointer = { x: 0, y: 0 },
    drift = { x: 0, y: 0 };
  const target = V();
  const ornament = pendant.marker.parent;
  const skyColor = new T.Color(0x88cbff);
  // Run a band of starlight along the stitched constellations on the satin.
  const ring = wave.sash;
  const sparkles = halos(
    ring,
    wave.pins.map(([p, s]) => [p, 0.24 + s.x * 3, [0, 0, 0]]),
    true,
  );
  const glitter = sparkles.geometry.attributes.tint;
  glitter.setUsage(T.DynamicDrawUsage);
  let panorama = false,
    panel = 0,
    mix = 0,
    cameraShift = 0,
    progress = 0,
    intro = 0,
    lastShadow = 0;
  let active = false,
    burst = false,
    onFinish = null,
    previous = "",
    swing = 2,
    visible = false;
  let projectedWidth = 1,
    projectedHeight = 1;
  let currentZoom = 1,
    lastTick = 0;
  function finish() {
    active = false;
    const done = onFinish;
    onFinish = null;
    if (done) queueMicrotask(done);
  }
  function explode(at) {
    if (!burst) {
      mail.explode(at);
      burst = true;
    }
  }

  return {
    resize(w, h, baseHeight, printing = false) {
      // Keep the tree at the optical center of the free space beside the letter.
      const desktop = w >= 860 && !printing;
      panel = desktop ? (Math.min(442, Math.max(354, w * 0.318)) + Math.min(105, w * 0.074)) * 0.5 : 0;
      tree.position.set(0, 0, 0);
      const available = desktop ? w - 2 * panel : w;
      currentZoom = baseHeight / Math.max(8.18, (5.48 * h) / available);
      if (!desktop) currentZoom *= 0.98;
      const gifts = system.gifts;
      const view = printing ? baseHeight : baseHeight / currentZoom;
      // Relative to the optical axis, independently of the paper panel.
      for (const { object, z } of layout) {
        const hAtZ = (view * (10 - z)) / 10,
          span = (hAtZ * available) / h;
        const at = (u, v, r) => {
          if (printing) {
            u = 0.5 + (u - 0.5) * 0.76;
            v = 0.5 + (v - 0.5) * 0.84;
            r *= 0.9;
          }
          object.position.set((u - 0.5) * span, (0.5 - v) * hAtZ, z);
          object.scale.setScalar(hAtZ * r);
        };
        if (object === gifts[0].group) at(0.106, 0.61, 0.052);
        else if (object === gifts[1].group) at(0.867, 0.426, 0.049);
        else at(...positions[object.name]);
        object.userData.rest = object.position.clone();
      }
    },
    panorama(value) {
      panorama = value;
    },
    fly(done, skipMotion = false) {
      if (active) return;
      active = true;
      progress = skipMotion ? celebrateEnd : 0;
      lastTick = performance.now();
      burst = false;
      onFinish = done;
      intro = 4;
      swing = 2;
    },
    skip() {
      if (active) {
        progress = celebrateEnd;
        swing = 2;
      }
    },
    decorate(wish) {
      visible = !!wish;
      if (!wish) {
        previous = "";
        return;
      }
      const key = [wish.shape, wish.tone, wish.place].join("/");
      if (previous !== key) swing = 0;
      previous = key;
      target.copy(ornament.position);
    },
    move(e) {
      const b = canvas.getBoundingClientRect();
      pointer.x = clamp((e.clientX - b.left) / b.width - 0.5, -0.5, 0.5);
      pointer.y = clamp(0.5 - (e.clientY - b.top) / b.height, -0.5, 0.5);
    },
    touch(e) {
      const b = canvas.getBoundingClientRect();
      const point = V(
        (2 * (e.clientX - b.left)) / b.width - 1,
        1 - (2 * (e.clientY - b.top)) / b.height,
        0.5,
      );
      point.unproject(camera).sub(camera.position).normalize();
      const at = point.multiplyScalar(-7.1 / point.z).add(camera.position);
      if (!active) mail.explode(at);
    },
    frame(time, dt, paused, zoom, baseHeight, now) {
      const tick = active ? clamp((now - lastTick) / 1000, 0, 1.25) : 0;
      lastTick = Math.max(now, lastTick);
      const redraw = (active && progress >= celebrateEnd) || Number(panorama || active) !== mix;
      if (paused) {
        intro = 4;
        swing = 2;
      } else {
        intro += dt;
        swing += dt;
        if (active) progress += tick;
      }
      const wanted = panorama || active ? 1 : 0;
      const ramp = paused || (progress >= celebrateEnd && active) ? 1 : 1 - Math.exp(-dt * 5.4);
      mix += (wanted - mix) * ramp;
      if (!paused) {
        drift.x += ((active ? 0 : pointer.x) - drift.x) * ramp;
        drift.y += ((active ? 0 : pointer.y) - drift.y) * ramp;
      }
      const start = ease(intro / 2.95);
      const landing = active ? Math.sin(Math.min(1, progress / flightDuration) * Math.PI) : 0;
      const arrival = active ? Math.exp(-((progress - flightDuration) ** 2) / 0.185) : 0;
      cameraShift = panel * (1 - mix);
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      const distance =
        1 - 0.207 * (1 - start) - 0.072 * landing + 0.035 * arrival + 0.009 * Math.sin(time * 0.64);
      projectedHeight = baseHeight / (zoom * currentZoom * distance);
      projectedWidth = (projectedHeight * w) / h;
      camera.fov = T.MathUtils.radToDeg(2 * Math.atan(projectedHeight / 20));
      camera.setViewOffset(w, h, cameraShift + drift.x * w * 0.013, h * 0.009 * drift.y, w, h);
      camera.updateProjectionMatrix();
      theater.position.x = drift.x * 0.28;
      theater.position.y = drift.y * 0.2;
      for (let i = 0; i < layout.length; i++) {
        const { object } = layout[i];
        object.position.copy(object.userData.rest);
        const phase = time * 0.49 + i * 3.1;
        object.position.y += 0.074 * Math.sin(phase) + 0.46 * (1 - start) * Math.sin(i * 3);
        object.position.x += 0.085 * Math.cos(phase * 0.56) + (1 - start) * 0.79 * Math.cos(i * 0.8);
      }
      tree.rotation.y += 0.122 * Math.sin(time * 0.427) + drift.x * 0.16 - 1.03 * (1 - start);
      tree.rotation.x += 0.019 * Math.sin(time * 0.59) + 0.064 * drift.y;
      {
        ring.rotation.y += 0.087 * Math.sin(time * 0.855);
        ring.rotation.z = 0.032 * Math.sin(time * 0.67);
        ring.position.y += 0.073 * Math.cos(time * 0.82);
        for (let i = 0; i < glitter.count; i++) {
          const intensity = (0.5 + 0.5 * Math.cos(time * 2.1 - i * 0.145)) ** 16;
          const glow = intensity * (0.9 + 0.72 * Math.sin(i * 9 + time * 5));
          glitter.setXYZ(i, glow * 2.65, glow * 1.32, glow * 0.41);
        }
        glitter.needsUpdate = true;
      }
      if (visible) {
        const k = 1 - ease(swing / 0.86);
        ornament.position.copy(target);
        ornament.position.x += 1.84 * k;
        ornament.position.y += 0.74 * Math.sin(k * Math.PI) + k * 0.52;
        ornament.position.z += 0.69 * k;
        ornament.rotation.z =
          0.46 * Math.sin(swing * 9.8) * Math.exp(-swing * 2.63) + 0.041 * Math.sin(time * 1.8);
        ornament.rotation.y = -target.x * 0.095 - k * TAU;
      }
      for (let i = 0; i < fir.lights.length; i++) {
        const m = fir.lights[i];
        const pulse = (0.5 + 0.5 * Math.cos(time * 2.26 - i * 0.84)) ** 6;
        const chase = active ? Math.max(0, 1 - Math.abs(i - (6 * progress) / flightDuration) / 1.42) : 0;
        m.color.lerp(skyColor, 0.19 * pulse);
        m.color.multiplyScalar(
          (0.04 + 0.96 * ease((intro - i * 0.276) / 0.68)) *
            (0.88 + 0.71 * pulse + 1.24 * chase + 0.9 * arrival),
        );
      }
      fir.topper.rotation.y = active ? TAU * ease((progress - 2.8) / 1.32) : 0;
      fir.topper.scale.setScalar(
        0.39 *
          (0.72 + 0.28 * ease((intro - 1.67) / 0.69) + 0.021 * Math.sin(time * 2.43) + 0.27 * arrival),
      );
      fir.topper.material.emissiveIntensity = 0.43 + 0.72 * ease((intro - 1.7) / 0.65) + 3.25 * arrival;
      sky(time, projectedWidth, projectedHeight, (projectedWidth * cameraShift) / w, drift);
      if (active && progress >= flightDuration && progress < celebrateEnd && !paused)
        explode(V(0, 2.68, 0.42));
      mail.frame(dt, progress, active);
      if (active && progress >= celebrateEnd) finish();
      // Refresh sun shadows during motion, independently of the small light shimmer.
      if (time - lastShadow > (small ? 0.28 : 0.095)) {
        lastShadow = time;
        return true;
      }
      return paused && redraw;
    },
  };
}
