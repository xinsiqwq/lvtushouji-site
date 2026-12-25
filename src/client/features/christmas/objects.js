import * as T from "three";

export const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
export const polar = (r, y, a) => V(r * Math.sin(a), y, r * Math.cos(a));
export const TAU = Math.PI * 2;
export const metal = (color, metalness = 0.75, roughness = 0.23) =>
  new T.MeshStandardMaterial({ color, metalness, roughness });
export function rng(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
export function mesh(parent, geo, mat, p = V(), shadow = true) {
  const obj = new T.Mesh(geo, mat);
  obj.position.copy(p);
  obj.castShadow = obj.receiveShadow = shadow;
  parent.add(obj);
  return obj;
}
export function batch(parent, geo, mat, transforms, shadow = true) {
  const m = new T.InstancedMesh(geo, mat, transforms.length);
  const o = new T.Object3D();
  transforms.forEach(([p, s = 1, q], i) => {
    o.position.copy(p);
    if (typeof s === "number") o.scale.setScalar(s);
    else o.scale.copy(s);
    o.quaternion.identity();
    if (q) o.quaternion.copy(q);
    o.updateMatrix();
    m.setMatrixAt(i, o.matrix);
  });
  m.castShadow = m.receiveShadow = shadow;
  parent.add(m);
  return m;
}
// Folded, solid star with distinct front and rear facets.
export function starGeometry() {
  const coords = [];
  function tip(i) {
    const a = (i * Math.PI) / 5,
      r = i % 2 ? 0.435 : 1;
    return [Math.sin(a) * r, Math.cos(a) * r, 0];
  }
  for (let i = 0; i < 10; i++)
    coords.push(0, 0, 0.34, ...tip(i + 1), ...tip(i), 0, 0, -0.34, ...tip(i), ...tip(i + 1));
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(coords, 3));
  g.computeVertexNormals();
  return g;
}
export function tube(parent, path, radius, mat, steps = 120) {
  return mesh(parent, new T.TubeGeometry(path, steps, radius, 6), mat, V(), false);
}
// Billboard light sprites share a single transparent draw call, in linear HDR.
export function halos(parent, lights, flare = false) {
  const g = new T.BufferGeometry();
  const pos = [],
    rgb = [],
    size = [];
  for (const [p, r, c] of lights) {
    pos.push(...p);
    rgb.push(...c);
    size.push(r);
  }
  g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  g.setAttribute("tint", new T.Float32BufferAttribute(rgb, 3));
  g.setAttribute("diameter", new T.Float32BufferAttribute(size, 1));
  const mat = new T.ShaderMaterial({
    uniforms: { height: { value: 900 }, flare: { value: flare } },
    vertexShader: `attribute vec3 tint; attribute float diameter; uniform float height;
      varying vec3 glow;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        gl_Position=projectionMatrix*p;
        gl_PointSize=clamp(height*.5*projectionMatrix[1][1]*diameter/max(.1,-p.z),1.,1024.);
        glow=tint;
      }`,
    fragmentShader: `varying vec3 glow;uniform bool flare;
      void main(){
        vec2 q=gl_PointCoord*2.-1.;
        float r=dot(q,q);
        float intensity=max(0.,exp(-7.*r)-.001)*(.25+exp(-42.*r));
        if(flare) {
          vec2 a=abs(mat2(.969,-.247,.247,.969)*q);
          float crossLight=exp(-65.*min(a.x,a.y))*exp(-4.*r);
          intensity=.53*intensity+.74*crossLight;
        }
        gl_FragColor=vec4(glow*intensity,1.);
      }`,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
  });
  const points = new T.Points(g, mat);
  const view = new T.Vector4();
  points.onBeforeRender = (renderer) => {
    mat.uniforms.height.value = renderer.getCurrentViewport(view).w;
  };
  parent.add(points);
  return points;
}
