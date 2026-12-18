import { useEffect, useRef, useState } from 'react';
import { Color, Mesh, Program, Renderer, Triangle, Vec2, Vec3 } from 'ogl';
import { Mail, Pause, Play, RotateCcw } from 'lucide-react';
import type { PlanetStage3DProps } from '../../../shared/v70-contracts';
import { logClientEvent } from '../../lib/logger';
import { PLANET_FRAGMENT, PLANET_VERTEX, DEG, clamp, planetPalette } from './planet-shaders';
import { PlanetFallbackView, PlanetIndex } from './PlanetFallbackView';

const motionQuery = '(prefers-reduced-motion: reduce)';
const initialPose = () => ({ yaw: 0, pitch: .32, time: 0, radius: 1 });

export type ExtendedPlanetStage3DProps = PlanetStage3DProps & {
  allowReducedMotionOverride?: boolean;
};

export function PlanetStage3D(props: ExtendedPlanetStage3DProps) {
  const {
    planet,
    exhibits,
    capsules,
    guestbook,
    activeExhibitId,
    interactivePinMode,
    allowReducedMotionOverride = false,
    onSelectExhibit,
    onSelectCapsule,
  } = props;
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(motionQuery).matches,
  );
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(() => reduced);
  const block3DByReducedMotion = reduced && !allowReducedMotionOverride;
  const host = useRef<HTMLDivElement>(null);
  const markers = useRef<HTMLDivElement>(null);
  const pose = useRef(initialPose());
  const latest = useRef(props);
  latest.current = props;
  const still = useRef(false);
  still.current = paused || !!interactivePinMode;
  const redraw = useRef<() => void>(() => {});
  const pins = exhibits.filter((e) => e.available);
  const satellites = capsules.filter((c) => c.status !== 'revoked');
  const dust = guestbook.filter((entry) => entry.status === 'visible');

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(motionQuery);
    const change = () => {
      setReduced(media.matches);
      if (media.matches) setPaused(true);
    };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    const root = host.current;
    if (block3DByReducedMotion || failed || !root) return;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const fallback = (reason = 'webgl_unavailable') => {
      logClientEvent('warn', 'universe', `3D 星球降级为静态视图（${reason}）`, {
        meta: { slug: planet.slug, reason },
      });
      setFailed(true);
      latest.current.onWebGLUnavailable?.();
    };
    if (!context) { fallback('no_context'); return; }

    const colors = planetPalette(planet.theme);
    const angles = new Vec3(0, 0, colors.tilt);
    const size = new Vec2();
    let renderer: Renderer;
    let mesh: Mesh;
    try {
      renderer = new Renderer({ canvas, dpr: Math.min(window.devicePixelRatio, 1.5), webgl: 'texStorage2D' in context ? 2 : 1 });
      const gl = renderer.gl;
      const program = new Program(gl, {
        vertex: PLANET_VERTEX, fragment: PLANET_FRAGMENT, depthTest: false, depthWrite: false,
        uniforms: {
          uSize: { value: size }, uRadius: { value: 1 }, uAngles: { value: angles },
          uSeed: { value: (planet.seed % 65536) * .01 }, uSky: { value: new Color(colors.sky) },
          uSea: { value: clamp(planet.theme.oceanRatio, 0, 1) }, uRoughness: { value: clamp(planet.theme.roughness, 0, 1) },
          uRadii: { value: new Vec2(colors.inner, planet.theme.hasRings ? colors.outer : 0) },
          uLand: { value: new Color(colors.land) }, uOcean: { value: new Color(colors.ocean) },
          uAir: { value: new Color(colors.air) }, uRing: { value: new Color(colors.ring) },
        },
      });
      if (!gl.getProgramParameter(program.program, gl.LINK_STATUS)) throw new Error('星球着色器未能加载');
      mesh = new Mesh(gl, { geometry: new Triangle(gl), program });
    } catch {
      context.getExtension('WEBGL_lose_context')?.loseContext();
      fallback('shader_init_failed');
      return;
    }
    const cos = Math.cos(colors.tilt), sin = Math.sin(colors.tilt);
    const render = () => {
      const { yaw, pitch, time, radius } = pose.current;
      angles.set(yaw, pitch, colors.tilt);
      renderer.render({ scene: mesh, frustumCull: false });
      const nodes = markers.current?.children;
      if (!nodes) return;
      const pitchCos = Math.cos(pitch), pitchSin = Math.sin(pitch);
      for (const child of nodes) {
        const node = child as HTMLElement;
        const orbit = node.dataset.orbit;
        const lat = orbit ? 0 : Number(node.dataset.lat) * DEG;
        const lon = orbit ? Number(orbit) + time * .13 : Number(node.dataset.lon) * DEG + yaw;
        const r = orbit ? 1.54 : 1;
        const x = r * Math.cos(lat) * Math.sin(lon);
        const z = r * Math.cos(lat) * Math.cos(lon);
        const y = Math.sin(lat) * pitchCos - z * pitchSin;
        const depth = Math.sin(lat) * pitchSin + z * pitchCos;
        node.hidden = depth < 0 && (!orbit || x*x + y*y < 1);
        if (!node.hidden) {
          const dx = (x*cos - y*sin) * radius;
          const dy = -(x*sin + y*cos) * radius;
          node.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) translate(-50%,-50%)';
        }
      }
    };
    const resize = () => {
      const w = Math.max(1, root.clientWidth), h = Math.max(1, root.clientHeight);
      renderer.setSize(w, h);
      size.set(canvas.width, canvas.height);
      const span = planet.theme.hasRings ? Math.max(colors.outer, 1.55) : 1.55;
      pose.current.radius = Math.min(w * .45 / span, h * .35);
      mesh.program.uniforms.uRadius.value = pose.current.radius * renderer.dpr;
      render();
    };
    let drag: { id: number; x: number; y: number; yaw: number; pitch: number } | null = null;
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || drag) return;
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        /* Ignore synthetic pointer events */
      }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw: pose.current.yaw, pitch: pose.current.pitch };
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== drag?.id) return;
      pose.current.yaw = drag.yaw + (event.clientX - drag.x) / pose.current.radius;
      pose.current.pitch = clamp(drag.pitch + (event.clientY - drag.y) / pose.current.radius, -1.57, 1.57);
      render();
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== drag?.id) return;
      const clicked = Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5;
      drag = null;
      if (canvas.hasPointerCapture?.(event.pointerId)) {
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch {
          /* Ignore */
        }
      }
      if (!clicked || !latest.current.interactivePinMode) return;
      const rect = canvas.getBoundingClientRect();
      const { radius, pitch, yaw } = pose.current;
      const u = (event.clientX - rect.left - rect.width / 2) / radius;
      const v = (rect.top + rect.height / 2 - event.clientY) / radius;
      if (u*u + v*v > 1) return;
      const x = u*cos + v*sin, y = v*cos - u*sin;
      const z = Math.sqrt(Math.max(0, 1-u*u-v*v));
      const lat = Math.asin(clamp(y*Math.cos(pitch)+z*Math.sin(pitch), -1, 1));
      const lon = Math.atan2(x, z*Math.cos(pitch)-y*Math.sin(pitch)) - yaw;
      latest.current.onPlacePin?.({ planetLat: lat / DEG, planetLon: Math.atan2(Math.sin(lon), Math.cos(lon)) / DEG });
    };
    const cancelDrag = () => { drag = null; };
    const onContextLost = (e: Event) => {
      e.preventDefault();
      fallback('webglcontextlost');
    };
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', cancelDrag);
    canvas.onlostpointercapture = cancelDrag;
    canvas.addEventListener('webglcontextlost', onContextLost);
    root.replaceChildren(canvas);
    redraw.current = render;
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    let frame = 0, previous = 0, inView = true;
    const stopLoop = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    const tick = (now: number) => {
      if (document.hidden || !inView) {
        frame = 0;
        return;
      }
      frame = requestAnimationFrame(tick);
      if (now - previous < 1000 / 30) return;
      const dt = Math.min(.08, (now - previous) / 1000);
      previous = now;
      if (drag || still.current) return;
      pose.current.yaw += dt * .046;
      pose.current.time += dt;
      render();
    };
    const startLoop = () => {
      if (!frame && !document.hidden && inView) {
        previous = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };
    const visible = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      if (inView) startLoop();
      else stopLoop();
    });
    visible.observe(root);
    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    document.addEventListener('visibilitychange', onVisibility);
    startLoop();
    return () => {
      redraw.current = () => {};
      observer.disconnect();
      visible.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      stopLoop();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', cancelDrag);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.remove();
      mesh.geometry.remove();
      mesh.program.remove();
      context.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [planet.slug, planet.theme, planet.seed, block3DByReducedMotion, failed]);

  useEffect(() => {
    const selected = exhibits.find((e) => e.available && e.id === activeExhibitId);
    if (selected) {
      pose.current.yaw = -selected.planetLon * DEG;
      pose.current.pitch = selected.planetLat * DEG;
    }
    redraw.current();
  }, [exhibits, activeExhibitId, guestbook, capsules]);

  if (block3DByReducedMotion || failed) {
    return <PlanetFallbackView {...props} reason={block3DByReducedMotion ? 'reduced-motion' : 'no-webgl'} />;
  }
  return (
    <section data-testid="planet-stage-3d" aria-label={planet.displayName + '的星球'} className="overflow-hidden rounded-2xl border border-hairline bg-surface text-ink">
      <div className="relative isolate h-[clamp(320px,54vw,560px)] overflow-hidden bg-[#060916] text-white">
        <div ref={host} className="absolute inset-0" />
        <div ref={markers} className="pointer-events-none absolute inset-0">
          {dust.map((e) => <i key={e.id} data-lat={e.planetLat} data-lon={e.planetLon}
            className="absolute top-1/2 left-1/2 size-1 rounded-full bg-amber-200 shadow-[0_0_8px_2px_#ffcb75]" />)}
          {pins.map((e) => <button type="button" key={e.id} data-lat={e.planetLat} data-lon={e.planetLon} tabIndex={-1}
            title={e.label} aria-label={e.label} onClick={() => onSelectExhibit?.(e)}
            className="pointer-events-auto absolute top-1/2 left-1/2 size-9 rounded-full">
            <span className={'m-auto block rounded-full border border-white shadow-[0_0_12px_3px_#a5e9ff] ' +
              (e.id === activeExhibitId ? 'size-4 bg-amber-300' : 'size-2.5 bg-sky-200')} />
          </button>)}
          {satellites.map((c, i) => <button type="button" key={c.id} data-orbit={i * 2 * Math.PI / satellites.length} tabIndex={-1}
            title={c.title} aria-label={c.title} onClick={() => onSelectCapsule?.(c)}
            className="pointer-events-auto absolute top-1/2 left-1/2 size-9 rounded-full border border-amber-100/60 bg-[#352540] text-amber-100 shadow-[0_0_18px_#ecbb7355]">
            <Mail size={17} aria-hidden className="m-auto" />
          </button>)}
        </div>
        <div className="absolute top-3 right-3 flex gap-2">
          {!interactivePinMode && <button type="button" aria-label={paused ? '继续自转' : '暂停自转'} onClick={() => setPaused(!paused)}
            className="rounded-full border border-white/25 bg-black/30 p-2">{paused ? <Play size={17} /> : <Pause size={17} />}</button>}
          <button type="button" aria-label="复位星球" className="rounded-full border border-white/25 bg-black/30 p-2"
            onClick={() => { Object.assign(pose.current, { yaw: 0, pitch: .32, time: 0 }); redraw.current(); }}><RotateCcw size={17} /></button>
        </div>
        <p className="pointer-events-none absolute right-4 bottom-3 left-4 text-center text-xs text-white/80">
          {interactivePinMode ? '拖动星球 · 点按表面放置地标' : '拖动旋转 · 点亮地标 · 选择轨道信封查看胶囊'}
        </p>
      </div>
      <PlanetIndex {...props} />
    </section>
  );
}

export default PlanetStage3D;
