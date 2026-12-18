import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Color, Mesh, Plane, Program, Renderer, Texture, Transform, Vec3 } from 'ogl';
import { ArrowLeft, ArrowRight, Images, Minus, Plus } from 'lucide-react';
import type { Exhibition3DViewProps, ExhibitionItemSpec } from '../../../shared/v70-contracts';
import { colorSortItem, sortByColor } from './color-sort';

const vertex = /* glsl */ `
attribute vec3 position;
attribute vec2 uv;
uniform mat4 modelViewMatrix, projectionMatrix, modelMatrix;
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vWorld = (modelMatrix * vec4(position,1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);
}
`;
const architecture = /* glsl */ `
precision highp float;
varying vec3 vWorld;
uniform vec3 uWall;
void main() {
  // A pool of light aligned to each 3.6 m bay.
  vec2 cone = vec2(mod(vWorld.x+1.8,3.6)-1.8, vWorld.y-2.35);
  float spot = exp(-dot(cone,cone)*.61);
  vec3 wall = uWall * (.68 + spot*.64) + vec3(.2,.17,.12)*spot;
  if (vWorld.y < .015) {
    vec2 tile = abs(fract(vWorld.xz/1.8)-.5);
    float grout = smoothstep(.485,.5,max(tile.x,tile.y));
    wall = uWall * (.42 + .12*cos(vWorld.x*1.745) - .08*grout) + .09*exp(-abs(vWorld.z)*.7);
  }
  if (vWorld.y > 3.34 && vWorld.y < 3.38) wall = vec3(.96,.84,.69);
  if (vWorld.y > .015 && vWorld.y < .075) wall *= .32;
  gl_FragColor = vec4(clamp(wall,0.0,1.0), 1.0);
}
`;
const artwork = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uImage;
uniform vec3 uTint;
uniform float uReady;
void main() {
  vec2 p = (vUv - .5)*1.065;
  float edge = max(abs(p.x),abs(p.y));
  vec3 color = mix(uTint*.5, texture2D(uImage,p+.5).rgb, uReady);
  if (edge > .5) color = edge > .524 ? vec3(.08,.07,.06) : vec3(.94,.93,.89);
  gl_FragColor = vec4(color,1.0);
}
`;

function photoSource(item: ExhibitionItemSpec) {
  return [item.previewUrl, item.thumbnailUrl].find((url) =>
    url?.startsWith('/') && !url.startsWith('//') && !/[\\\t\r\n]/.test(url));
}

const step = 3.6;
const limit = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

type WalkState = { x: number; distance: number; yaw: number };
type TourProps = {
  items: ExhibitionItemSpec[];
  theme: Exhibition3DViewProps['exhibition']['themePreset'];
  select?: Exhibition3DViewProps['onSelectPhoto'];
  fallback: () => void;
};

function GalleryWalk({ items, theme, select, fallback }: TourProps) {
  const host = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [missing, setMissing] = useState<Set<number>>(() => new Set());
  const move = useRef<(i: number, dz?: number) => void>(() => {});
  const choose = useRef(select);
  choose.current = select;
  const current = items[active] ?? items[0];

  useEffect(() => {
    const root = host.current!;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2', { antialias: true }) || canvas.getContext('webgl', { antialias: true });
    if (!context) { fallback(); return; }
    const aspect = () => Math.max(.1, root.clientWidth / Math.max(1, root.clientHeight));
    const home = () => Math.max(2.95, 2.75 / aspect());
    const view: WalkState = { x: 0, distance: home(), yaw: 0 };
    const target = { ...view };
    const materials = new Map<number, { mesh: Mesh; image: HTMLImageElement; texture: Texture }>();
    let renderer: Renderer, room: Program, plane: Plane, camera: Camera;
    const scene = new Transform();
    const wall = { 'gallery-warm': '#baa992', darkroom: '#393639', cosmos: '#243255' }[theme];
    try {
      renderer = new Renderer({ canvas, antialias: true, dpr: Math.min(1.5, window.devicePixelRatio), webgl: 'texStorage2D' in context ? 2 : 1 });
      const gl = renderer.gl;
      camera = new Camera(gl, { fov: 57, near: .08, far: 80 });
      plane = new Plane(gl);
      room = new Program(gl, { vertex, fragment: architecture, cullFace: false, uniforms: { uWall: { value: new Color(wall) } } });
      if (!gl.getProgramParameter(room.program, gl.LINK_STATUS)) throw new Error('展墙渲染不可用');
      for (const [y, z, height, angle] of [[1.8, 0, 3.6, 0], [0, 9, 18, -Math.PI/2], [3.6, 9, 18, Math.PI/2]]) {
        const panel = new Mesh(gl, { geometry: plane, program: room });
        panel.scale.set(items.length * step + 110, height, 1);
        panel.position.set((items.length-1) * step / 2, y, z);
        panel.rotation.x = angle;
        panel.setParent(scene);
      }
    } catch {
      context.getExtension('WEBGL_lose_context')?.loseContext();
      fallback();
      return;
    }
    const gl = renderer.gl;
    let frame = 0, lastTs = 0, index = -1, disposed = false;
    const draw = () => {
      if (disposed) return;
      camera.position.set(view.x, 1.62, view.distance);
      camera.lookAt(new Vec3(view.x + view.distance * Math.tan(view.yaw), 1.62, 0));
      renderer.render({ scene, camera });
    };
    const unload = (i: number) => {
      const frame = materials.get(i)!;
      frame.image.onload = null;
      frame.image.onerror = null;
      frame.mesh.setParent(null);
      frame.mesh.program.remove();
      gl.deleteTexture(frame.texture.texture);
      materials.delete(i);
    };
    // Keep only the current wall and neighboring bays resident on the GPU.
    const display = (next: number) => {
      if (index === next) return;
      index = next;
      setActive(index);
      for (const i of materials.keys()) if (Math.abs(i - index) > 3) unload(i);
      for (let i = Math.max(0,index-3); i <= Math.min(items.length-1,index+3); i++) {
        if (materials.has(i)) continue;
        const item = items[i];
        const texture = new Texture(gl, { generateMipmaps: false, minFilter: gl.LINEAR });
        const program = new Program(gl, { vertex, fragment: artwork, uniforms: {
          uTint: { value: new Color(colorSortItem(item.mediaId, item.dominantHex).dominantHex) },
          uImage: { value: texture }, uReady: { value: 0 },
        } });
        if (!gl.getProgramParameter(program.program, gl.LINK_STATUS)) { fallback(); return; }
        const mesh = new Mesh(gl, { geometry: plane, program });
        mesh.setParent(scene);
        mesh.position.set(i * step, 1.62, .055);
        const fit = (ratio: number) => mesh.scale.set(Math.min(2.6, ratio * 2.07), Math.min(2.07, 2.6 / ratio), 1);
        fit((item.width || 3) / (item.height || 2));
        const image = new Image();
        materials.set(i, { mesh, image, texture });
        image.onload = () => {
          fit(image.naturalWidth / image.naturalHeight);
          texture.image = image;
          program.uniforms.uReady.value = 1;
          setMissing((prev) => { const next = new Set(prev); next.delete(i); return next; });
          draw();
        };
        image.onerror = () => setMissing((prev) => new Set(prev).add(i));
        image.src = photoSource(item)!;
      }
    };
    const tick = (now: number) => {
      frame = 0;
      const ease = 1 - Math.exp(-Math.min(50, now-lastTs) * .014);
      lastTs = now;
      let unsettled = false;
      for (const axis of ['x', 'distance', 'yaw'] as const) {
        const diff = target[axis] - view[axis];
        if (Math.abs(diff) < .002) view[axis] = target[axis];
        else { view[axis] += diff * ease; unsettled = true; }
      }
      display(limit(Math.round((view.x + view.distance * Math.tan(view.yaw)) / step), 0, items.length-1));
      draw();
      if (unsettled) frame = requestAnimationFrame(tick);
    };
    const animate = () => { if (!frame) frame = requestAnimationFrame(tick); };
    move.current = (i, dz = 0) => {
      target.x = limit(i, 0, items.length-1) * step;
      target.yaw = 0;
      target.distance = dz ? limit(target.distance + dz, 1.2, Math.max(home(), 5)) : home();
      animate();
    };
    const resize = () => {
      renderer.setSize(Math.max(1, root.clientWidth), Math.max(1, root.clientHeight));
      camera.perspective({ aspect: aspect() });
      view.distance = target.distance = home();
      draw();
    };
    let drag: { x: number; y: number; yaw: number; distance: number; id: number } | null = null;
    canvas.onpointerdown = (event) => {
      if (event.button !== 0 || drag) return;
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        /* Ignore synthetic pointer events */
      }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw: view.yaw, distance: view.distance };
    };
    canvas.onpointermove = (event) => {
      if (event.pointerId !== drag?.id) return;
      target.yaw = limit(drag.yaw + (drag.x - event.clientX) * .004, -.88, .88);
      target.distance = limit(drag.distance + (event.clientY - drag.y) * .012, 1.2, Math.max(home(), 5));
      animate();
    };
    canvas.onpointerup = (event) => {
      if (event.pointerId !== drag?.id) return;
      const startX = drag.x;
      const startY = drag.y;
      drag = null;
      if (canvas.hasPointerCapture?.(event.pointerId)) {
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch {
          /* Ignore */
        }
      }
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 5) return;
      const box = canvas.getBoundingClientRect();
      const point = new Vec3((event.clientX-box.left)/box.width*2-1, 1-(event.clientY-box.top)/box.height*2, 0);
      camera.unproject(point);
      const ray = point.sub(camera.position);
      if (ray.z >= -.0001) return;
      const hit = ray.scale((.055 - view.distance) / ray.z).add(camera.position);
      const i = Math.round(hit.x / step);
      const panel = materials.get(i)?.mesh;
      if (panel && Math.abs(hit.x-panel.position.x) < panel.scale.x/2 && Math.abs(hit.y-panel.position.y) < panel.scale.y/2) {
        if (i === index) choose.current?.(items[i]);
        else move.current(i);
      }
    };
    canvas.onpointercancel = () => { drag = null; };
    canvas.onlostpointercapture = () => { drag = null; };
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.addEventListener('webglcontextlost', fallback);
    root.replaceChildren(canvas);
    display(0);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', fallback);
      canvas.remove();
      for (const i of materials.keys()) unload(i);
      room.remove();
      plane.remove();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [items, theme, fallback]);

  const controls = [
    { name: '上一幅', icon: ArrowLeft, action: () => move.current(active-1), disabled: active === 0 },
    { name: '靠近展墙', icon: Plus, action: () => move.current(active, -.65) },
    { name: '后退', icon: Minus, action: () => move.current(active, .65) },
    { name: '下一幅', icon: ArrowRight, action: () => move.current(active+1), disabled: active === items.length-1 },
  ];
  return (
    <div data-testid="exhibition-3d">
      <div tabIndex={0} role="group" aria-label="第一人称展墙，按左右方向键切换，上下方向键前进后退" ref={host}
        className="h-[clamp(300px,50vw,62vh)] overflow-hidden rounded-2xl bg-black"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const index = [['ArrowLeft','a'], ['ArrowUp','w'], ['ArrowDown','s'], ['ArrowRight','d']].findIndex((keys) => keys.includes(event.key));
          if (index === -1) return;
          event.preventDefault();
          controls[index].action();
        }} />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-ink-muted">拖动环顾 · 方向键移动</span>
        <div className="flex gap-2">{controls.map(({ name, icon: Icon, action, disabled }) =>
          <button type="button" key={name} aria-label={name} title={name} className="rounded-full border border-hairline p-2.5 hover:bg-surface-hover disabled:opacity-40"
            disabled={disabled} onClick={action}><Icon size={16} /></button>)}</div>
      </div>
      <div aria-live="polite" className="mt-3">
        <p className="text-xs text-ink-muted">{active + 1} / {items.length}</p>
        <h3 className="my-1 text-base font-medium">{current.title || '无题'}</h3>
        {current.story && <p className="text-sm break-words whitespace-pre-wrap">{current.story}</p>}
        {current.showLocation && current.locationLabel && <span className="text-xs text-ink-muted">{current.locationLabel}</span>}
        {missing.has(active) ? <p className="text-sm text-postmark">预览暂不可用</p> :
          select && <button type="button" onClick={() => select(current)} className="block py-2 text-sm text-accent-ink underline">查看作品</button>}
      </div>
    </div>
  );
}

export function Exhibition3DView({ exhibition, onExitToGallery, onSelectPhoto }: Exhibition3DViewProps) {
  const [manual, setManual] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const fallback = useCallback(() => setUnsupported(true), []);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const items = useMemo(() => exhibition.revokedAt ? [] : sortByColor(exhibition.items.filter((item) =>
    item.available !== false && photoSource(item))), [exhibition.items, exhibition.revokedAt]);
  if (exhibition.revokedAt) return <p role="status">展览已撤回。</p>;
  const flat = manual || unsupported || reduced;
  return (
    <section aria-label="摄影展览" className="rounded-3xl border border-hairline bg-surface p-4 text-ink sm:p-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium">{exhibition.title}</h2>
          <p className="mt-1 text-sm text-ink-muted">{exhibition.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {!unsupported && !reduced && !!items.length &&
            <button type="button" className="flex items-center gap-2 text-accent-ink" onClick={() => setManual(!manual)}>
              <Images size={16} />{manual ? '进入 3D 展馆' : '原比例浏览'}
            </button>}
          {onExitToGallery && <button type="button" className="text-ink-muted underline" onClick={onExitToGallery}>返回原比例影集</button>}
        </div>
      </header>
      {!items.length ? <p role="status">暂无可见作品。</p> : flat ? (
        <div data-testid="exhibition-fallback">
          <p className="mb-4 text-xs text-ink-muted">{unsupported ? '3D 渲染不可用 · ' : reduced ? '已减弱动态效果 · ' : ''}原比例影集</p>
          <div className="grid items-start gap-5 md:grid-cols-2">
            {items.map((item) => (
              <figure key={item.mediaId} className="m-0">
                <button className="block w-full" type="button" disabled={!onSelectPhoto} onClick={() => onSelectPhoto?.(item)}>
                  <img src={photoSource(item)} alt={item.title || '展览影像'} loading="lazy" className="h-auto w-full rounded-xl" />
                </button>
                <figcaption className="mt-2 text-sm">
                  <span className="font-medium">{item.title}</span>
                  {item.showLocation && item.locationLabel && <span className="ml-2 text-ink-muted">{item.locationLabel}</span>}
                  {item.story && <p className="mt-1 break-words whitespace-pre-wrap">{item.story}</p>}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      ) : <GalleryWalk key={exhibition.id} items={items} theme={exhibition.themePreset} fallback={fallback} select={onSelectPhoto} />}
    </section>
  );
}

export default Exhibition3DView;
