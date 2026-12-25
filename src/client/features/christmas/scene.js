import * as T from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";

import { V } from "./objects.js";
import { makeFir } from "./fir.js";
import { ribbon } from "./ribbon.js";
import { createPendant } from "./pendant.js";
import { postcard } from "./wish.js";
import { space } from "./space.js";

function lighting(scene, small) {
  const sun = new T.DirectionalLight(0xffdeb0, 4.4);
  sun.position.set(-7, 3, -1.7);
  sun.castShadow = true;
  const size = small ? 1024 : 2048;
  sun.shadow.mapSize.set(size, size);
  Object.assign(sun.shadow.camera, { left: -4, right: 4, bottom: -4, top: 4, near: 0.1, far: 15 });
  sun.shadow.normalBias = 0.013;
  sun.shadow.bias = -0.00024;
  const rim = new T.DirectionalLight(0xa6c3ff, 0.82);
  rim.position.set(4, 3, -5);
  scene.add(sun, rim, new T.HemisphereLight(0xe1eaff, 0x73618f, 0.36));
  const fill = new T.DirectionalLight(0xffd6b4, 0.69);
  fill.position.set(-2, 4, 6);
  scene.add(fill);
  const local = [];
  for (const [x, y, z] of [
    [-1.08, -0.6, 1.72],
    [0.64, 1.38, 0.8],
    [1.8, -2, 2],
    [-0.81, 2.56, 0.48],
  ]) {
    const l = new T.PointLight(0xffab45, 1, 2.55, 2);
    l.position.set(x, y, z);
    scene.add(l);
    local.push(l);
  }
  return (time) => local.forEach((l, i) => (l.intensity = 0.98 + 0.21 * Math.cos(time * 1.62 + i)));
}

export async function start(canvas, onWish, makeShow = null) {
  const renderer = new T.WebGLRenderer({ canvas, powerPreference: "high-performance", alpha: false });
  const small = matchMedia("(max-width: 780px)").matches;
  // Limit expensive multisampling and shadow work on software WebGL.
  const gl = renderer.getContext();
  const info = makeShow && gl.getExtension("WEBGL_debug_renderer_info");
  const software =
    info && /swiftshader|llvmpipe|basic render/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  const compact = small || software;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.03;
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(36, 1, 0.1, 80);
  camera.position.z = 10;
  const system = await space(scene);
  const tree = new T.Group();
  scene.add(tree);
  const fir = makeFir(tree, compact, !!makeShow),
    wave = ribbon(tree),
    illuminate = lighting(scene, compact);
  const pendant = createPendant(tree);
  const show = makeShow?.({ scene, camera, tree, system, fir, pendant, wave, small: compact, canvas });
  const floatHDR = renderer.extensions.has("EXT_color_buffer_float");
  const target = new T.WebGLRenderTarget(1, 1, {
    type: floatHDR ? T.HalfFloatType : T.UnsignedByteType,
  });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  if (floatHDR) composer.addPass(new UnrealBloomPass(new T.Vector2(1, 1), 0.255, 0.33, 1.39));
  const aa = floatHDR && !compact ? new SMAAPass() : null;
  if (aa) composer.addPass(aa);
  composer.addPass(new OutputPass());

  let zoom = 1,
    yaw = 0,
    pitch = 0,
    dx = 0,
    dy = 0,
    baseHeight = 6.35,
    scale = software ? 0.7 : 1,
    dirty = true;
  let restoreSize = false;
  let disposed = false,
    paused = false,
    frame = 0,
    elapsed = 0,
    previous = 0,
    probeAngle = 0;
  let editing = false;
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    baseHeight = Math.max(6.37, 4.92 / camera.aspect);
    const dpr =
      Math.min(1.8, Math.max(1.25, devicePixelRatio), Math.sqrt((small ? 1150000 : 2700000) / (w * h))) *
      scale;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    composer.setSize(Math.floor(w * dpr), Math.floor(h * dpr));

    system.resize(camera.aspect, baseHeight);
    tree.position.set(
      camera.aspect >= 1 ? 0.055 * baseHeight * camera.aspect : 0,
      camera.aspect < 1 ? 0.06 * baseHeight : 0,
      0,
    );
    show?.resize(w, h, baseHeight);
    dirty = true;
  }
  const watch = new ResizeObserver(resize);
  watch.observe(canvas);
  resize();
  // Pre-filter an actual local reflection probe. Re-capture after a large
  // drag settles, rather than paying for six scene renders on every frame.
  const probeTarget = new T.WebGLCubeRenderTarget(small ? 64 : 128, {
    type: target.texture.type,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  });
  const probe = new T.CubeCamera(0.08, 60, probeTarget);
  function reflect() {
    scene.environment = null;
    for (const mat of fir.reflective) mat.envMap = null;
    probe.position.copy(tree.position).add(V(0.14, 0.45, 2.08));
    probe.update(renderer, scene);
    scene.environment = probeTarget.texture;
    scene.environmentIntensity = 0.075;
    for (const mat of fir.reflective) {
      mat.envMap = probeTarget.texture;
      mat.envMapIntensity = 0.82;
      mat.needsUpdate = true;
    }
    probeAngle = yaw;
  }

  const cancel = new AbortController();
  const bind = (el, event, f, options = {}) =>
    el.addEventListener(event, f, { signal: cancel.signal, ...options });
  const ray = new T.Raycaster(),
    pointers = new Map();
  const targets = [...system.gifts.map((g) => g.hit), fir.topper, pendant.marker];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let travel = 0,
    opening = null;
  function hit(e) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(
      { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: 1 - ((e.clientY - r.top) / r.height) * 2 },
      camera,
    );
    return ray.intersectObjects(
      targets.filter((o) => o.visible),
      false,
    )[0]?.object;
  }
  function unwrap(id) {
    if (opening) return;
    if (id >= 2 || reduced) {
      onWish(id);
      return;
    }
    opening = { id, t: 0 };
  }
  function reset() {
    dx = dy = yaw = pitch = 0;
    zoom = 1;
    dirty = true;
  }
  function magnify(ratio) {
    zoom = T.MathUtils.clamp(zoom * ratio, 0.77, 2.65);
  }
  function distance() {
    const [a, b] = Array.from(pointers.values());
    return Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
  }
  bind(canvas, "pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    travel = pointers.size > 1 ? 12 : 0;
    dx = dy = 0;
  });
  bind(canvas, "pointermove", (e) => {
    show?.move(e);
    const last = pointers.get(e.pointerId);
    if (!last) {
      canvas.style.cursor = hit(e) ? "pointer" : "grab";
      return;
    }
    const x = e.clientX - last.x,
      y = e.clientY - last.y;
    const initial = pointers.size === 2 ? distance() : 0;
    last.x = e.clientX;
    last.y = e.clientY;
    travel += Math.hypot(x, y);
    if (initial) magnify(distance() / initial);
    else {
      canvas.style.cursor = "grabbing";
      dx = x * 0.007;
      dy = y * 0.005;
      yaw += dx;
      pitch = T.MathUtils.clamp(pitch + dy, -0.66, 0.66);
    }
  });
  bind(canvas, "pointerup", (e) => {
    pointers.delete(e.pointerId);
    canvas.style.cursor = "grab";
    if (travel < 7) {
      const object = hit(e);
      if (object) unwrap(object.userData.gift ?? 2);
      else show?.touch(e);
    }
  });
  bind(canvas, "pointercancel", () => {
    pointers.clear();
    dx = dy = 0;
  });
  bind(
    canvas,
    "wheel",
    (e) => {
      e.preventDefault();
      magnify(Math.exp(-e.deltaY * 0.001));
    },
    { passive: false },
  );
  bind(canvas, "dblclick", reset);
  bind(canvas, "keydown", (e) => {
    if (e.key === "ArrowLeft") yaw -= 0.18;
    else if (e.key === "ArrowRight") yaw += 0.18;
    else if (e.key === "ArrowUp") pitch = Math.max(-0.66, pitch - 0.12);
    else if (e.key === "ArrowDown") pitch = Math.min(0.66, pitch + 0.12);
    else if (e.key === "+" || e.key === "=") magnify(1.1);
    else if (e.key === "-") magnify(0.9);
    else if (e.key === "Home") reset();
    else if (e.key === "Enter") unwrap(0);
    else return;
    e.preventDefault();
  });
  let inputYaw = 0,
    inputPitch = 0;
  let first = true,
    slow = 0;
  function draw(now) {
    if (disposed) return;
    if (restoreSize) {
      resize();
      restoreSize = false;
    }
    const delta = previous ? (now - previous) / 1000 : 0,
      dt = Math.min(show ? 0.4 : 0.05, delta);
    previous = now;
    if (!paused) elapsed += dt;
    if (!pointers.size && !reduced && !paused) {
      const drag = Math.exp(-9 * dt);
      dx *= drag;
      dy *= drag;
      if (Math.abs(dx) + Math.abs(dy) < 0.00045) dx = dy = 0;
      yaw += dx * dt * 32;
      pitch = T.MathUtils.clamp(pitch + dy * dt * 32, -0.66, 0.66);
    }
    if (inputPitch !== pitch || inputYaw !== yaw) dirty = true;
    inputPitch = pitch;
    inputYaw = yaw;
    tree.rotation.set(pitch, yaw, 0, "XYZ");
    camera.fov = T.MathUtils.radToDeg(2 * Math.atan(baseHeight / (20 * zoom)));
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (editing && w < 740) {
      camera.setViewOffset(w, h, 0, h * 0.135, w, h);
    } else if (editing && w < 1180) {
      camera.setViewOffset(w, h, -w * 0.118, 0, w, h);
    } else if (camera.view?.enabled) camera.clearViewOffset();
    camera.updateProjectionMatrix();
    wave.update(elapsed);
    fir.update(elapsed);
    illuminate(elapsed);
    system.update(elapsed);
    if (opening) {
      const gift = system.gifts[opening.id];
      opening.t += Math.min(0.25, delta);
      const k = Math.sin(Math.PI * Math.min(opening.t / 0.98, 1));
      gift.lid.position.y = 0.36 + k * 0.96;
      gift.lid.rotation.z = -0.38 * k;
      gift.shine.visible = k > 0.32;
      if (opening.t >= 0.98) {
        onWish(opening.id);
        opening = null;
      }
    }
    if (show) {
      const refresh = show.frame(elapsed, paused ? 0 : dt, paused, zoom, baseHeight, now);
      if (refresh) dirty = true;
    }
    if (dirty) renderer.shadowMap.needsUpdate = true;
    if (first || (!pointers.size && !dx && Math.abs(yaw - probeAngle) > 0.85)) reflect();
    if (!paused || first || dirty || opening || lastZoom !== zoom || wasOpening) composer.render();
    first = dirty = false;
    lastZoom = zoom;
    wasOpening = !!opening;
    if (!paused && delta > 0.042 && (show || delta < 0.45)) slow += show && delta > 0.14 ? 6 : 1;
    else slow = Math.max(0, slow - 1);
    if (slow > 35 && scale > (show ? 0.72 : 0.81)) {
      if (show && aa) aa.enabled = false;
      scale *= 0.82;
      resize();
      slow = 0;
    }
    frame = requestAnimationFrame(draw);
  }
  let lastZoom = 0,
    wasOpening = false;
  draw(performance.now());
  return {
    reset,
    show,
    capture(width, height) {
      // Keep the print aspect independent of DOM resize and the live camera.
      // The caller copies the pixels synchronously, before the next frame.
      restoreSize = true;
      renderer.setDrawingBufferSize(width, height, 1);
      composer.setSize(width, height);
      const viewHeight = 8.85;
      system.resize(width / height, viewHeight);
      show.resize(width, height, viewHeight, true);
      camera.fov = T.MathUtils.radToDeg(2 * Math.atan(viewHeight / 20));
      camera.setViewOffset(width, height, 0, height * 0.079, width, height);
      composer.render();
      return canvas;
    },
    decorate(value, preview) {
      if (preview !== editing) reset();
      editing = preview;
      pendant.set(value);
      show?.decorate(value);
      dirty = true;
    },
    exportCard(wish) {
      reset();
      tree.rotation.set(0, 0, 0);
      camera.clearViewOffset();
      camera.fov = T.MathUtils.radToDeg(2 * Math.atan(baseHeight / 20));
      camera.updateProjectionMatrix();
      fir.update(elapsed);
      renderer.shadowMap.needsUpdate = true;
      composer.render();
      return postcard(canvas, wish);
    },
    setPaused(value) {
      paused = value;
      dirty = true;
      dx = dy = 0;
    },
    dispose() {
      disposed = true;
      show?.dispose();
      pendant.tex.dispose();
      cancelAnimationFrame(frame);
      cancel.abort();
      watch.disconnect();
      scene.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
        o.shadow?.dispose();
        if (o.isInstancedMesh) o.dispose();
      });
      for (const tex of system.textures) tex.dispose();
      for (const p of composer.passes) p.dispose();
      composer.dispose();
      probeTarget.dispose();
      renderer.dispose();
    },
  };
}
