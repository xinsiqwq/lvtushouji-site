import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { V, TAU, mesh, metal, rng, tube, halos } from "./objects.js";

import skyUrl from "./sky.jpg";
const sunMaterial = () =>
  new T.ShaderMaterial({
    vertexShader: `varying vec3 obj; varying vec3 eye;
    void main(){obj=position;eye=normalMatrix * normal;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec3 obj; varying vec3 eye;
    float hash(vec3 p){p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
    float noise(vec3 p){
      vec3 i=floor(p),d=fract(p);d=d*d*(3.-2.*d);
      vec3 e=vec3(1.,0.,0.);
      return mix(mix(mix(hash(i),hash(i+e.xyy),d.x),mix(hash(i+e.yxy),hash(i+e.xxy),d.x),d.y),
        mix(mix(hash(i+e.yyx),hash(i+e.xyx),d.x),mix(hash(i+e.yxx),hash(i+e.xxx),d.x),d.y),d.z);
    }
    void main(){
      float grain=noise(obj*13.)*.36+noise(obj*33.)*.4+noise(obj*76.)*.24;
      float edge=1.-clamp(eye.z,0.,1.);
      gl_FragColor=vec4(mix(vec3(.84,.037,.002),vec3(3.24,1.18,.068),smoothstep(.25,.86,grain))+vec3(4.,2.,.54)*edge*edge,1.);
    }`,
  });
function saturnRing() {
  const g = new T.RingGeometry(1.26, 2.32, 240, 1);
  const mat = new T.ShaderMaterial({
    vertexShader: `varying vec2 p;void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 p;
      void main(){
        float r=length(p); float u=(r-1.26)/1.06;
        float lines=.12*sin(r*285.)+.06*sin(r*85.)+.08*sin(r*53.)+.04*sin(r*490.);
        float a=smoothstep(.01,.16,u)*(1.-smoothstep(.97,1.,u))*(1.-.94*(1.-smoothstep(.012,.021,abs(u-.72))));
        float b=.58+lines+.2*sin(4.*u)+.09*cos(31.*u);
        float shadow=1.-.83*smoothstep(.1,.9,p.x)*(1.-smoothstep(.55,.75,abs(p.y+.18)));
        gl_FragColor=vec4(vec3(.39,.26,.17)*b*shadow,clamp(a*(b+.23),0.,1.));
      }`,
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const ring = new T.Mesh(g, mat);
  ring.rotation.order = "ZXY";
  ring.rotation.set(-1.335, 0, 0.304);
  return ring;
}

function gift(scene, id) {
  const group = new T.Group();
  scene.add(group);
  const red = metal(0xe10e20, 0.42, 0.32),
    gold = metal(0xffb533, 0.63, 0.36);
  red.emissive.setRGB(0.075, 0.002, 0.002);
  gold.emissive.setRGB(0.14, 0.065, 0.008);
  const body = id === 1 ? gold : red,
    trim = id === 1 ? red : gold;
  const box = (parent, x, y, z, h, material) =>
    mesh(parent, new RoundedBoxGeometry(x, y, z, 2, 0.021), material, V(0, h, 0), false);
  const lid = new T.Group();
  lid.position.y = 0.36;
  group.add(lid);
  box(group, 1, 0.8, 1, -0.1, body);
  box(lid, 1.07, 0.24, 1.07, 0, body);
  for (const [parent, width, height, h] of [
    [group, 1.016, 0.812, -0.1],
    [lid, 1.086, 0.255, 0],
  ]) {
    box(parent, 0.175, height, width, h, trim);
    box(parent, width, height, 0.175, h, trim);
  }
  for (const sign of [-1, 1]) {
    const bow = new T.CatmullRomCurve3([
      V(0, 0.16, 0),
      V(sign * 0.22, 0.42, 0.03),
      V(sign * 0.43, 0.4, 0),
      V(sign * 0.4, 0.24, 0),
      V(0, 0.16, 0),
    ]);
    tube(lid, bow, 0.056, trim, 26);
  }
  const shine = halos(group, [[V(0, 0.48, 0.4), 2.1, [4, 1.7, 0.2]]]);
  shine.visible = false;
  const hit = mesh(
    group,
    new T.SphereGeometry(1.02),
    new T.MeshBasicMaterial({ visible: false }),
    V(),
    false,
  );
  hit.userData.gift = id;
  return { group, hit, lid, shine };
}
export async function space(scene) {
  const loader = new T.TextureLoader(),
    rngStar = rng(1225);
  const layout = [],
    textures = [],
    worlds = [];
  const place = (object, x, y, r, z, portrait = [x, y, r]) => {
    scene.add(object);
    layout.push({ object, x, y, r, z, portrait });
  };
  const sky = await loader.loadAsync(skyUrl);
  sky.colorSpace = T.SRGBColorSpace;
  scene.background = sky;
  scene.backgroundIntensity = 2.55;
  const sphere = new T.SphereGeometry(1, 80, 48);
  const sun = mesh(scene, sphere, sunMaterial(), V(), false);
  sun.name = "sun";
  place(sun, 0.026, 0.228, 0.088, -8, [0.038, 0.172, 0.052]);
  halos(sun, [
    [V(0, 0, 0), 9, [0.68, 0.163, 0.036]],
    [V(0, 0, 0), 4, [2.04, 0.39, 0.044]],
  ]);
  const planets = [
    ["jupiter", 0.21, 0.39, 0.091, -3, [0.108, 0.367, 0.052]],
    ["earth-day", 0.787, 0.127, 0.038, -7, [0.805, 0.165, 0.034]],
    ["moon", 0.84, 0.129, 0.012, -7, [0.9, 0.165, 0.01]],
    ["mars", 0.37, 0.305, 0.019, -9, [0.28, 0.255, 0.012]],
    ["venus", 0.27, 0.203, 0.018, -9, [0.173, 0.23, 0.012]],
    ["neptune", 0.936, 0.446, 0.017, -6, [0.93, 0.49, 0.018]],
    ["uranus", 0.89, 0.32, 0.022, -6, [0.897, 0.286, 0.019]],
    ["saturn", 1.053, 0.925, 0.263, 5.42, [1.05, 0.845, 0.157]],
  ];
  await Promise.all(
    planets.map(async ([name, ...args]) => {
      const map = await loader.loadAsync("/cosmos/planets/" + name + ".webp");
      map.colorSpace = T.SRGBColorSpace;
      textures.push(map);
      const planet = new T.Group();
      const mat = new T.MeshStandardMaterial({ map, roughness: 0.94 });
      if (name === "saturn") {
        mat.onBeforeCompile = (s) => {
          s.fragmentShader = s.fragmentShader.replace(
            "#include <opaque_fragment>",
            "outgoingLight*=.034+.63*smoothstep(.59,1.16,-normal.x+normal.y*.5);\n#include <opaque_fragment>",
          );
        };
      }
      const globe = mesh(planet, sphere, mat, V(), false);
      globe.rotation.z = name === "saturn" ? 0.304 : -0.11;
      globe.rotation.y = name === "earth-day" ? -1.4 : 1.26;
      if (name === "saturn") planet.add(saturnRing());
      worlds.push([globe, globe.rotation.y]);
      planet.name = name;
      place(planet, ...args);
    }),
  );
  const orbitLayer = new T.Group();
  scene.add(orbitLayer);
  for (let i = 0; i < 7; i++) {
    const points = [];
    for (let j = 0; j <= 300; j++) {
      const a = (j / 300) * TAU,
        rx = 0.43 + i * 0.118;
      points.push(
        V(-0.485 + rx * Math.cos(a), 0.205 + (0.04 + 0.037 * i) * Math.sin(a) + 0.118 * Math.cos(a), 0),
      );
    }
    orbitLayer.add(
      new T.Line(
        new T.BufferGeometry().setFromPoints(points),
        new T.LineBasicMaterial({
          color: 0xffd2a3,
          transparent: true,
          opacity: 0.053 + i * 0.006,
          depthWrite: false,
        }),
      ),
    );
  }
  const gifts = [gift(scene, 0), gift(scene, 1)];
  place(gifts[0].group, 0.135, 0.54, 0.063, 4.22, [0.132, 0.763, 0.056]);
  place(gifts[1].group, 0.844, 0.386, 0.049, 3.72, [0.879, 0.389, 0.044]);
  const dust = [];
  for (let i = 0; i < 640; i++) {
    const p = V((rngStar() - 0.5) * 16, (rngStar() - 0.5) * 10, -6 + 10 * rngStar());
    const a = rngStar() ** 4;
    dust.push([p, 0.023 + 0.082 * a, [1.65 * a, 0.97 * a, 0.45 * a]]);
  }
  const motes = halos(scene, dust);
  return {
    gifts,
    layout,
    textures: [sky, ...textures],
    resize(aspect, viewH) {
      const portrait = aspect < 1;
      for (const item of layout) {
        const { object, x, y, r, z } = item;
        const [u, v, radius] = portrait ? item.portrait : [x, y, r];
        const h = (viewH * (10 - z)) / 10;
        object.position.set((u - 0.5) * h * aspect, (0.5 - v) * h, z);
        object.scale.setScalar(h * radius);
      }
      orbitLayer.position.z = -11;
      orbitLayer.scale.set(viewH * aspect * 2.1, viewH * 2.1, 1);
      sky.repeat.set(
        Math.min(1, (aspect * sky.image.height) / sky.image.width),
        Math.min(1, sky.image.width / sky.image.height / aspect),
      );
      sky.offset.set((1 - sky.repeat.x) / 2, (1 - sky.repeat.y) / 2);
    },
    update(time) {
      motes.position.y = 0.19 * Math.sin(time * 0.19);
      motes.rotation.z = time * 0.006;
      sun.rotation.y = time * 0.022;
      for (const [obj, y] of worlds) obj.rotation.y = y + time * 0.025;
      gifts.forEach(({ group }, i) =>
        group.rotation.set(
          0.39 + 0.12 * Math.cos(time * 0.4 + i),
          0.63 + 0.29 * Math.sin(time * 0.41 + i),
          (i ? 1 : -1) * (0.3 + 0.12 * Math.sin(time * 0.77 + i)),
        ),
      );
    },
  };
}
