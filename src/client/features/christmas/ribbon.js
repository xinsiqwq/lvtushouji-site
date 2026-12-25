import * as T from "three";
import { V, polar, TAU, mesh, batch, metal, starGeometry, tube, rng } from "./objects.js";

export function ribbon(parent) {
  const sash = new T.Group();
  parent.add(sash);
  // Keep both tails well away from the foliage. A helical middle changes
  // radius along the crown. The satin twists around its own tangent.
  const path = [
    V(-4.9, -0.64, 5.04),
    V(-3.35, -0.77, 4.66),
    V(-2.22, -1.42, 4.23),
    V(-1.34, -1.52, 3.36),
    V(-0.62, -1.34, 2.81),
  ];
  for (let i = 0; i <= 67; i++) {
    const a = i * 0.1,
      y = -1.09 + a * 0.318;
    path.push(polar(2.04 - 0.47 * y, y, a));
  }
  path.push(
    V(1.36, 1.26, 1.01),
    V(2.96, 1.88, 0.05),
    V(5.12, 2.5, -1.93),
    V(7.21, 3.61, -5.9),
    V(6.46, 4.34, -9.5),
    V(-0.1, 5, -12),
  );
  const curve = new T.CatmullRomCurve3(path);
  curve.arcLengthDivisions = 1400;
  const nor = V(0, 1, 0),
    cols = 18,
    steps = 480;
  function sample(t, v) {
    const p = curve.getPointAt(t),
      dir = curve.getTangentAt(t);
    const twist = 0.21 + 0.83 * Math.sin(t * 33 + 1.36) + 0.35 * Math.sin(t * 64);
    const width = nor.clone().addScaledVector(dir, -dir.y).normalize().applyAxisAngle(dir, twist);
    const facing = dir.clone().cross(width);
    const size =
      (0.118 + 0.51 * Math.exp(-t * 16)) * (1 - T.MathUtils.smoothstep(t, 0.51, 0.78) * 0.987);
    p.addScaledVector(width, v * size).addScaledVector(
      facing,
      size * (1 - v * v) * (0.19 + 0.078 * Math.sin(t * 69 + v * 4.1)),
    );
    return { p, dir, width, facing, size };
  }
  const uv = [];
  const coords = [],
    index = [],
    edges = [[], [], [], []];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    for (let j = 0; j <= cols; j++) {
      const { p } = sample(t, (j / cols) * 2 - 1);
      coords.push(...p);
      uv.push(t, j / cols);
      if (i && j) {
        const a = (cols + 1) * i + j,
          b = a - cols - 1;
        index.push(b - 1, b, a, b - 1, a, a - 1);
      }
    }
    [-1, 1, -0.86, 0.86].forEach((v, j) => edges[j].push(sample(t, v).p));
  }
  const geo = new T.BufferGeometry();
  geo.setIndex(index);
  geo.setAttribute("position", new T.Float32BufferAttribute(coords, 3));
  geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  geo.computeTangents();
  const satin = new T.MeshPhysicalMaterial({
    color: 0xb0061a,
    metalness: 0.19,
    roughness: 0.36,
    anisotropy: 0.76,
    side: T.DoubleSide,
    sheen: 1,
    sheenColor: 0xe34635,
    sheenRoughness: 0.5,
    emissive: 0x440211,
    shadowSide: T.DoubleSide,
  });
  // The bias weave fades out before it becomes subpixel. The satin glint
  // follows the view half-vector and the changing normal of the folds.
  satin.onBeforeCompile = (shader) => {
    shader.vertexShader =
      "varying vec2 cloth;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\ncloth=uv;");
    shader.fragmentShader =
      "varying vec2 cloth;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `
        float thread = cloth.y * 222. + cloth.x * 510.;
        float weave = sin(thread) * (1. - smoothstep(.5, 3., fwidth(thread)));
        vec3 halfDir = normalize(normalize(vViewPosition) + vec3(-.68,.55,.25));
        float glint = clamp(dot(halfDir,normal),0.,1.);
        float edgeGlow = pow(max(glint,.0001),14.);
        outgoingLight *= 1. + .105 * weave;
        outgoingLight += vec3(.61,.129,.061) * edgeGlow * (.95 + .18*weave);
        #include <opaque_fragment>
      `,
      );
  };
  mesh(sash, geo, satin).castShadow = false;
  const foil = metal(0xffcd62, 0.68, 0.28);
  foil.emissive.setRGB(0.34, 0.132, 0.016);
  edges.forEach((e, i) => tube(sash, new T.CatmullRomCurve3(e), i < 2 ? 0.008 : 0.0028, foil, 560));
  const rand = rng(943),
    pins = [],
    threads = [];
  for (let i = 0; i < 43; i++) {
    let previous;
    for (let j = 0; j < 5; j++) {
      const t = (i + j * 0.177) / 50;
      const { p, dir, width, facing, size } = sample(t, rand() * 0.98 - 0.49);
      if (size < 0.035) continue;
      const q = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(dir, width, facing));
      const r = size * (j === 2 ? 0.225 : 0.07 + rand() * 0.088);
      pins.push([p, V(r, r * 1.32, 0.026), q]);
      if (previous) threads.push(...previous, ...p);
      previous = p;
    }
  }
  batch(sash, starGeometry(), foil, pins, false);
  const lines = new T.BufferGeometry();
  lines.setAttribute("position", new T.Float32BufferAttribute(threads, 3));
  sash.add(
    new T.LineSegments(
      lines,
      new T.LineBasicMaterial({ color: 0xffbd59, transparent: true, opacity: 0.65 }),
    ),
  );
  return {
    sash,
    pins,
    update(t) {
      sash.rotation.y = 0.035 * Math.sin(0.42 * t);
      sash.position.y = 0.032 * Math.sin(0.82 * t);
    },
  };
}
