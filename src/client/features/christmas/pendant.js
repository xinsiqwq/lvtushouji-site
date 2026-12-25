import * as T from "three";
import { V, mesh, metal, halos } from "./objects.js";
import { tones } from "./wish.js";

// Front-facing ornament positions between the two satin loops.
const hooks = [V(-1.09, -0.34, 1.91), V(0.12, 0.095, 1.99), V(0.715, 0.115, 1.932)];

function silhouette(kind) {
  const shape = new T.Shape();
  if (kind === 0) {
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5,
        r = i % 2 ? 0.61 : 1;
      shape[i ? "lineTo" : "moveTo"](Math.sin(a) * r, Math.cos(a) * r);
    }
    shape.closePath();
  } else if (kind === 1) shape.absarc(0, 0, 0.84, 0, Math.PI * 2, false);
  else {
    shape.moveTo(0, -0.92);
    shape.bezierCurveTo(-0.18, -0.7, -0.96, -0.27, -0.96, 0.28);
    shape.bezierCurveTo(-0.96, 0.97, -0.28, 1.01, 0, 0.53);
    shape.bezierCurveTo(0.28, 1.01, 0.96, 0.97, 0.96, 0.28);
    shape.bezierCurveTo(0.96, -0.27, 0.18, -0.7, 0, -0.92);
  }
  return new T.ExtrudeGeometry(shape, {
    depth: 0.16,
    bevelEnabled: true,
    bevelSegments: 4,
    bevelSize: 0.044,
    bevelThickness: 0.045,
    curveSegments: 28,
  });
}
export function createPendant(parent) {
  const pendant = new T.Group();
  parent.add(pendant);
  const gold = metal(0xffc760, 0.76, 0.17);
  gold.emissive.setRGB(0.38, 0.17, 0.034);
  const enamel = metal(0xffffff, 0.38, 0.36);
  const forms = [0, 1, 2].map((i) => {
    const outer = mesh(pendant, silhouette(i), gold);
    const jewel = mesh(outer, outer.geometry, enamel, V(0, 0, 0.065));
    jewel.scale.set(0.88, 0.88, 1);
    return outer;
  });
  const thread = mesh(pendant, new T.CylinderGeometry(0.014, 0.014, 1.02, 10), gold, V(0, 1.32, 0));
  const loop = mesh(pendant, new T.TorusGeometry(0.113, 0.029, 10, 24), gold, V(0, 1, 0.084));
  const label = document.createElement("canvas");
  label.width = 512;
  label.height = 192;
  const tex = new T.CanvasTexture(label);
  tex.colorSpace = T.SRGBColorSpace;
  const ink = new T.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  mesh(pendant, new T.PlaneGeometry(1.19, 0.45), ink, V(0, 0, 0.278), false);
  const marker = mesh(
    pendant,
    new T.SphereGeometry(1.03, 16, 10),
    new T.MeshBasicMaterial({ visible: false }),
    V(),
    false,
  );
  marker.userData.gift = 3;
  const glint = halos(pendant, [[V(-0.51, 0.46, 0.29), 0.91, [1.33, 0.72, 0.29]]], true);
  pendant.visible = false;
  const light = new T.PointLight(0xffffff, 0.078, 1.05);
  pendant.add(light);
  light.position.set(0, 0.5, 0.78);
  function set(wish) {
    marker.visible = pendant.visible = Boolean(wish);
    if (!wish) return;
    const { tone, shape, place } = wish;
    const color = tones[tone].color;
    pendant.position.copy(hooks[place]);
    pendant.scale.setScalar(shape === 1 ? 0.32 : 0.301);
    pendant.rotation.y = -pendant.position.x * 0.095;
    forms.forEach((form, i) => (form.visible = i === shape));
    enamel.color.set(color);
    enamel.emissive.copy(enamel.color).multiplyScalar(0.28);
    light.color.set(color);
    loop.position.y = [1.07, 0.96, 0.71][shape];
    thread.position.y = loop.position.y + 0.58;
    glint.position.y = shape === 0 ? -0.13 : 0.09;
    const ctx = label.getContext("2d");
    ctx.clearRect(0, 0, 512, 192);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(20,4,2,.9)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = "#fff8d8";
    const text = wish.name.trim() || "2026";
    ctx.font =
      "bold " +
      Math.min(137, Math.round(427 / Array.from(text).length)) +
      'px "Microsoft YaHei", sans-serif';
    ctx.strokeStyle = "rgba(50,15,10,.55)";
    ctx.lineWidth = 6;
    ctx.strokeText(text, 256, 102, 437);
    ctx.fillText(text, 256, 102, 437);
    tex.needsUpdate = true;
  }
  return { set, marker, tex };
}
