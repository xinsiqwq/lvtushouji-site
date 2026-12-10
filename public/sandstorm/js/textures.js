'use strict';
// ======================================================================
//  textures.js —— 程序化 PBR 纹理（反照率 sRGB + 3×3 Sobel 法线 Linear + 粗糙度 Linear）
//                 高各向异性三线性过滤，全部世界贴图严格周期无缝平铺
// ======================================================================
const Tex = (() => {
  function hash2(x, y, s) {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise(x, y, p, s) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const pm = p - 1;
    let x0, y0, x1, y1;
    if ((p & pm) === 0) {
      x0 = xi & pm; y0 = yi & pm;
      x1 = (x0 + 1) & pm; y1 = (y0 + 1) & pm;
    } else {
      x0 = ((xi % p) + p) % p; y0 = ((yi % p) + p) % p;
      x1 = (x0 + 1) % p; y1 = (y0 + 1) % p;
    }
    const a = hash2(x0, y0, s), b = hash2(x1, y0, s), c = hash2(x0, y1, s), d = hash2(x1, y1, s);
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  // 各向异性可平铺噪声（x/y 周期不同）
  function vnoise2(x, y, px, py, s) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const pmx = px - 1, pmy = py - 1;
    const x0 = (px & pmx) === 0 ? (xi & pmx) : (((xi % px) + px) % px);
    const y0 = (py & pmy) === 0 ? (yi & pmy) : (((yi % py) + py) % py);
    const x1 = (px & pmx) === 0 ? ((x0 + 1) & pmx) : ((x0 + 1) % px);
    const y1 = (py & pmy) === 0 ? ((y0 + 1) & pmy) : ((y0 + 1) % py);
    const a = hash2(x0, y0, s), b = hash2(x1, y0, s), c = hash2(x0, y1, s), d = hash2(x1, y1, s);
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  // u,v ∈[0,1)，p = 基础频率（每张图的格子数）
  function fbm(u, v, p, oct, s) {
    let sum = 0, amp = 0.5, nrm = 0, x = u * p, y = v * p;
    for (let o = 0; o < oct; o++) { sum += amp * vnoise(x, y, p, s + o * 31); nrm += amp; x *= 2; y *= 2; p *= 2; amp *= 0.5; }
    return sum / nrm;
  }
  // 可平铺 Worley：返回 [F1, F2, cellHash]（循环内仅比平方距离，末尾两次 sqrt，提速 ~5×）
  function worley(u, v, p, s, out) {
    const x = u * p, y = v * p, xi = Math.floor(x), yi = Math.floor(y);
    const pow2 = (p & (p - 1)) === 0, pm = p - 1;
    let f1 = 99, f2 = 99, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = xi + i, cy = yi + j;
      const wx = pow2 ? (cx & pm) : (((cx % p) + p) % p);
      const wy = pow2 ? (cy & pm) : (((cy % p) + p) % p);
      const dx = cx + 0.15 + 0.7 * hash2(wx, wy, s) - x;
      const dy = cy + 0.15 + 0.7 * hash2(wx, wy, s + 7) - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < f1) { f2 = f1; f1 = d2; id = hash2(wx, wy, s + 13); } else if (d2 < f2) f2 = d2;
    }
    out[0] = Math.sqrt(f1); out[1] = Math.sqrt(f2); out[2] = id;
    return out;
  }

  // 精确 IEC 61966-2-1 Linear -> sRGB 查表（替代逐像素 Math.pow，大幅提速并严格匹配硬件 SRGB8_ALPHA8 解码）
  const SRGB_LUT_N = 4095;
  const LIN_TO_SRGB = new Uint8Array(SRGB_LUT_N + 1);
  for (let i = 0; i <= SRGB_LUT_N; i++) {
    const c = i / SRGB_LUT_N;
    const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    LIN_TO_SRGB[i] = Math.round(clamp(s, 0, 1) * 255);
  }
  function toSRGB8(v) {
    if (v <= 0) return 0;
    if (v >= 1) return 255;
    return LIN_TO_SRGB[(v * SRGB_LUT_N + 0.5) | 0];
  }

  let SIZE = 512;
  let anisotropy = 8;
  const TWO_PI = Math.PI * 2;

  function configureTex(t, srgb, repeat = true) {
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    t.encoding = srgb ? THREE.sRGBEncoding : THREE.LinearEncoding;
    return t;
  }

  // fn(u, v, x, y, o) 写入线性反照率 o.r,g,b(0..1)、高度 o.h(0..1)、粗糙度 o.ro(0.04..1)
  function generate(size, fn, normalStrength, opts = {}) {
    const n = size * size;
    const alb = new Uint8ClampedArray(n * 4), rgh = new Uint8ClampedArray(n * 4), nrm = new Uint8ClampedArray(n * 4);
    const hgt = new Float32Array(n);
    const o = { r: 0, g: 0, b: 0, h: 0.5, ro: 0.9, a: 1 };
    const invS = 1 / size;
    for (let y = 0; y < size; y++) {
      const v = y * invS, row = y * size;
      for (let x = 0; x < size; x++) {
        o.a = 1;
        fn(x * invS, v, x, y, o);
        const i = row + x, k = i * 4;
        alb[k] = toSRGB8(o.r);
        alb[k + 1] = toSRGB8(o.g);
        alb[k + 2] = toSRGB8(o.b);
        alb[k + 3] = (clamp(o.a, 0, 1) * 255 + 0.5) | 0;
        const r = (clamp(o.ro, 0.04, 1) * 255 + 0.5) | 0;
        rgh[k] = r; rgh[k + 1] = r; rgh[k + 2] = r; rgh[k + 3] = 255;
        hgt[i] = o.h;
      }
    }
    // 3×3 Sobel 切线空间法线生成（OpenGL +X 右 / +Y 上 / +Z 外，消除对角锯齿并保留清晰倒角）
    const ns = normalStrength * 0.25;
    for (let y = 0; y < size; y++) {
      const ym = ((y - 1 + size) % size) * size, yp = ((y + 1) % size) * size, yc = y * size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size, xp = (x + 1) % size;
        const tl = hgt[ym + xm], tc = hgt[ym + x], tr = hgt[ym + xp];
        const ml = hgt[yc + xm],                   mr = hgt[yc + xp];
        const bl = hgt[yp + xm], bc = hgt[yp + x], br = hgt[yp + xp];
        const hx = ((tr + 2 * mr + br) - (tl + 2 * ml + bl)) * ns;
        const hy = ((bl + 2 * bc + br) - (tl + 2 * tc + tr)) * ns;
        const invL = 1 / Math.sqrt(hx * hx + hy * hy + 1);
        const nx = -hx * invL, ny = hy * invL, nz = invL;
        const k = (yc + x) * 4;
        nrm[k] = (nx * 0.5 + 0.5) * 255;
        nrm[k + 1] = (ny * 0.5 + 0.5) * 255;
        nrm[k + 2] = (nz * 0.5 + 0.5) * 255;
        nrm[k + 3] = 255;
      }
    }
    const mk = (data, srgb) => {
      const c = document.createElement('canvas'); c.width = c.height = size;
      c.getContext('2d').putImageData(new ImageData(data, size, size), 0, 0);
      return configureTex(new THREE.CanvasTexture(c), srgb, true);
    };
    if (opts.outRaw) {
      opts.outRaw.size = size;
      opts.outRaw.alb = alb.buffer;
      opts.outRaw.nrm = nrm.buffer;
      opts.outRaw.rgh = opts.noRough ? null : rgh.buffer;
    }
    return { map: mk(alb, true), normalMap: mk(nrm, false), roughnessMap: opts.noRough ? null : mk(rgh, false) };
  }

  const W = [0, 0, 0];
  const DEF = {
    // 沙土地面 (世界 4m) —— 风成沙纹 + 细硅砂反光颗粒 + 石灰岩碎砾
    sand: [2.6, (u, v, x, y, o) => {
      const big = fbm(u, v, 4, 4, 11), mid = fbm(u, v, 16, 3, 21), fine = vnoise(u * 256, v * 256, 256, 5);
      const warp = (big - 0.5) * 0.42;
      const ripRaw = 0.5 + 0.5 * Math.sin((u * 9 + v * 3 + warp) * TWO_PI);
      const rip = ripRaw * (0.65 + 0.35 * ripRaw);
      const peb = vnoise(u * 96, v * 96, 96, 77);
      const pebble = peb > 0.77 ? smoothstep(0.77, 0.93, peb) : 0;
      const tracks = Math.pow(fbm(u, v, 8, 3, 91), 2.6);
      const sparkle = vnoise(u * 256, v * 256, 256, 105) > 0.93 ? 1 : 0;
      const k = 0.80 + 0.20 * big + 0.08 * rip - 0.09 * tracks + 0.06 * fine;
      o.r = (0.66 + 0.08 * mid) * k;
      o.g = (0.52 + 0.06 * mid) * k;
      o.b = (0.36 + 0.04 * mid) * k;
      if (pebble > 0) {
        const pc = 0.72 + 0.48 * hash2(Math.floor(u * 96), Math.floor(v * 96), 3);
        o.r = lerp(o.r, o.r * pc * 1.04, pebble);
        o.g = lerp(o.g, o.g * pc * 1.01, pebble);
        o.b = lerp(o.b, o.b * pc * 0.94, pebble);
      }
      o.h = clamp(0.32 * big + 0.28 * rip + 0.16 * mid + 0.10 * fine + pebble * 0.38 - tracks * 0.08, 0, 1);
      o.ro = clamp(0.94 - rip * 0.09 - pebble * 0.24 - (sparkle ? 0.28 : 0) + tracks * 0.04, 0.52, 0.98);
    }],

    // 砂岩砌块 (世界 4m，块 1m×0.5m) —— 锐利灰缝深度 + 块内沉积层理 + 倒角边缘微光泽
    sandstone: [3.8, (u, v, x, y, o) => {
      const S = SIZE, sc = S / 512, bw = S / 4, bh = S / 8;
      const row = Math.floor(y / bh), off = (row % 2) * bw * 0.5;
      const xx = (x + off) % S, col = Math.floor(xx / bw);
      const lx = xx % bw, ly = y % bh;
      const chip = (vnoise(u * 64, v * 64, 64, 3) - 0.5) * 4.5 * sc + (vnoise(u * 128, v * 128, 128, 19) - 0.5) * 1.8 * sc;
      const dx = Math.min(lx, bw - lx), dy = Math.min(ly, bh - ly);
      const d = Math.min(dx, dy) + chip;
      const mortar = 3.2 * sc;
      const br = hash2(col, row, 7), br2 = hash2(col, row, 23);
      const surf = fbm(u, v, 8, 4, 1), fine = vnoise(u * 256, v * 256, 256, 9);
      const stain = fbm(u, v, 2, 3, 55);
      const pit = vnoise(u * 128, v * 128, 128, 67) > 0.87 ? 1 : 0;
      if (d < mortar) {
        const mDepth = smoothstep(0, mortar, d);
        const mk = 0.72 + 0.18 * mDepth + 0.14 * fine;
        o.r = 0.45 * mk; o.g = 0.39 * mk; o.b = 0.31 * mk;
        o.h = 0.06 + 0.08 * mDepth + 0.04 * fine;
        o.ro = 0.97;
      } else {
        const bev = smoothstep(mortar, mortar + 7.5 * sc, d);
        const edgeWear = smoothstep(mortar + 2 * sc, mortar + 8 * sc, d) * (1 - smoothstep(mortar + 8 * sc, mortar + 18 * sc, d));
        // 块内水平沉积岩层理（每块独立相位，打破机械重复）
        const strata = 0.5 + 0.5 * Math.sin(((ly / bh) * 3.5 + br2 * 2.0 + (surf - 0.5) * 0.65) * TWO_PI);
        const streak = 0.92 + 0.10 * vnoise2(u * 32, v * 4, 32, 4, 83);
        const warmShift = (br2 - 0.5) * 0.08;
        const k = (0.84 + 0.22 * br) * (0.84 + 0.24 * surf) * (0.94 + 0.09 * fine) * (0.88 + 0.18 * stain) * (0.95 + 0.09 * strata) * streak * (0.82 + 0.18 * bev);
        o.r = (0.76 + warmShift) * k + edgeWear * 0.03;
        o.g = (0.63 + warmShift * 0.5) * k + edgeWear * 0.025;
        o.b = (0.46 - warmShift * 0.4) * k + edgeWear * 0.015;
        if (pit) { o.r *= 0.74; o.g *= 0.74; o.b *= 0.74; }
        o.h = clamp(0.32 + 0.44 * bev + 0.14 * surf + 0.05 * strata + 0.05 * fine - (pit ? 0.18 : 0), 0.1, 1);
        o.ro = clamp(0.84 + 0.09 * fine - edgeWear * 0.14 - strata * 0.04 + (pit ? 0.10 : 0), 0.66, 0.97);
      }
    }],

    // 灰泥墙 (世界 4m) —— 干净 CS2 沙城阳光白灰泥（手工抹灰微颗粒 + 柔和色调层次 + 纤细发丝裂纹，无大块重复污斑）
    plaster: [1.9, (u, v, x, y, o) => {
      const large = fbm(u, v, 4, 4, 31), med = fbm(u, v, 16, 2, 47);
      const fine = vnoise(u * 256, v * 256, 256, 2), speck = vnoise(u * 256, v * 256, 256, 8);
      const trowel = 0.5 + 0.5 * Math.sin((u * 6 + v * 3 + large * 1.4) * TWO_PI);
      const streak = 0.96 + 0.06 * vnoise2(u * 32, v * 4, 32, 4, 141);
      const S = SIZE, sc = S / 512;
      const k = (0.88 + 0.14 * large) * (0.95 + 0.07 * med) * (0.96 + 0.06 * fine) * streak - (speck > 0.94 ? 0.06 : 0);
      o.r = 0.87 * k; o.g = 0.81 * k; o.b = 0.69 * k;
      o.h = clamp(0.55 + 0.10 * large + 0.06 * trowel + 0.06 * med + 0.06 * fine, 0.08, 1);
      o.ro = clamp(0.82 + 0.10 * fine - 0.06 * trowel + 0.04 * (1 - large), 0.72, 0.95);
      // 稀疏纤细发丝干裂纹（低对比度，不产生重复斑点）
      const cr = Math.abs(fbm(u, v, 8, 3, 202) - 0.5);
      const crW = 0.0042 * (0.75 + 0.25 * sc);
      if (cr < crW && large > 0.56) {
        const cf = (1 - cr / crW) * smoothstep(0.56, 0.66, large);
        o.r *= 1 - 0.22 * cf; o.g *= 1 - 0.22 * cf; o.b *= 1 - 0.22 * cf;
        o.h = Math.max(0.10, o.h - 0.16 * cf);
        o.ro = Math.min(0.97, o.ro + 0.08 * cf);
      }
    }],

    // 混凝土 (世界 4m) —— 建筑清水模板分缝 + 对拉螺杆孔 + 气孔 + 竖向雨水流痕 + 细腻半哑光变化
    concrete: [2.2, (u, v, x, y, o) => {
      const large = fbm(u, v, 4, 4, 41), mid = fbm(u, v, 16, 2, 53), fine = vnoise(u * 256, v * 256, 256, 4);
      const streak = 0.58 * vnoise2(u * 32, v * 4, 32, 4, 61) + 0.42 * vnoise2(u * 64, v * 8, 64, 8, 62);
      const poreN = vnoise(u * 256, v * 256, 256, 12);
      const pore = poreN > 0.875 ? smoothstep(0.875, 0.95, poreN) : 0;
      // 2×4 浇筑模板分缝
      const pu = (u * 2) % 1, pv = (v * 4) % 1;
      const px = Math.floor(u * 2), py = Math.floor(v * 4);
      const du = Math.min(pu, 1 - pu), dv = Math.min(pv, 1 - pv);
      const seamDist = Math.min(du * 2, dv);
      const seam = 1 - smoothstep(0.004, 0.018, seamDist);
      // 模板对拉螺杆凹孔
      let tieHole = 0;
      for (const tx of [0.16, 0.84]) {
        const dTie = Math.hypot((pu - tx) * 2, pv - 0.5);
        if (dTie < 0.048) { tieHole = 1 - smoothstep(0.018, 0.048, dTie); break; }
      }
      const panelVar = 0.94 + 0.11 * hash2(px, py, 173);
      const dripBelow = smoothstep(0.0, 0.24, 1 - pv) * (1 - smoothstep(0.24, 0.55, pv)) * (0.5 + 0.5 * streak);
      const k = panelVar * (0.80 + 0.24 * large) * (0.94 + 0.09 * fine) * (0.90 + 0.12 * streak) * (1 - 0.06 * dripBelow);
      o.r = 0.58 * k; o.g = 0.565 * k; o.b = 0.54 * k;
      o.h = clamp(0.56 + 0.10 * large + 0.07 * mid + 0.06 * fine - pore * 0.28 - seam * 0.28 - tieHole * 0.34, 0.04, 1);
      if (pore > 0) { const pf = 1 - 0.40 * pore; o.r *= pf; o.g *= pf; o.b *= pf; }
      if (seam > 0) { const sf = 1 - 0.32 * seam; o.r *= sf; o.g *= sf; o.b *= sf; }
      if (tieHole > 0) { const tf = 1 - 0.45 * tieHole; o.r *= tf; o.g *= tf; o.b *= tf; }
      o.ro = clamp(0.76 + 0.14 * mid + 0.07 * fine - 0.10 * (1 - large) + seam * 0.14 + pore * 0.12, 0.64, 0.97);
    }],

    // 石板铺地 (世界 4m) —— 清晰多边形凿石拼缝 + 沙土填缝 + 行走磨光石面微反光
    tile: [3.4, (u, v, x, y, o) => {
      worley(u, v, 8, 17, W);
      const e = W[1] - W[0], id = W[2];
      const fine = vnoise(u * 256, v * 256, 256, 6), large = fbm(u, v, 4, 3, 7);
      const chip = (vnoise(u * 128, v * 128, 128, 39) - 0.5) * 0.022;
      const ee = e + chip;
      if (ee < 0.065) {
        const g = 0.46 + 0.22 * fine;
        o.r = 0.44 * g + 0.14; o.g = 0.39 * g + 0.12; o.b = 0.31 * g + 0.09;
        o.h = 0.07 + 0.04 * fine;
        o.ro = 0.97;
      } else {
        const bev = smoothstep(0.065, 0.17, ee);
        const polish = smoothstep(0.18, 0.42, ee) * (0.4 + 0.6 * id);
        const dustRim = 1 - smoothstep(0.065, 0.14, ee);
        const warm = (id - 0.5) * 0.08;
        const k = (0.80 + 0.32 * id) * (0.90 + 0.14 * large) * (0.94 + 0.08 * fine) * (0.86 + 0.14 * bev);
        o.r = lerp((0.68 + warm) * k, 0.46, dustRim * 0.35);
        o.g = lerp((0.62 + warm * 0.6) * k, 0.41, dustRim * 0.35);
        o.b = lerp((0.53 - warm * 0.3) * k, 0.34, dustRim * 0.35);
        o.h = clamp(0.36 + 0.48 * bev + 0.08 * large + 0.06 * fine, 0.08, 1);
        o.ro = clamp(0.76 + 0.10 * fine - polish * 0.18 + dustRim * 0.18, 0.54, 0.96);
      }
    }],

    // 木箱面（面 UV 0..1）—— 外框 + 斜向军用加强筋 + 企口木板年轮 + 锻铁护角螺栓
    crate: [3.0, (u, v, x, y, o) => {
      const fw = 0.125, gap = 0.007;
      const inFrame = u < fw || u > 1 - fw || v < fw || v > 1 - fw;
      // 角落铁皮包角与铆钉
      const cu = Math.min(u, 1 - u), cv = Math.min(v, 1 - v);
      const inBracket = (cu < fw * 1.04 && cv < fw * 1.45) || (cv < fw * 1.04 && cu < fw * 1.45);
      const inInnerCorner = cu < fw * 0.98 && cv < fw * 0.98;
      // 斜向军用木箱对角撑条
      const diagD = Math.abs((u - 0.5) - (v - 0.5));
      const inBrace = !inFrame && diagD < 0.068;

      let grainU, grainV, plankId, edgeD, baseH;
      if (inFrame) {
        const vert = (u < fw || u > 1 - fw) && !(v < fw || v > 1 - fw);
        grainU = vert ? u * 28 : u * 3;
        grainV = vert ? v * 3 : v * 28;
        plankId = vert ? (u < 0.5 ? 1 : 2) : (v < 0.5 ? 3 : 4);
        edgeD = vert
          ? Math.min(Math.abs(u - (u < 0.5 ? 0 : 1)), Math.abs(u - (u < 0.5 ? fw : 1 - fw)))
          : Math.min(Math.abs(v - (v < 0.5 ? 0 : 1)), Math.abs(v - (v < 0.5 ? fw : 1 - fw)));
        baseH = 0.78;
      } else if (inBrace) {
        const du = (u + v) * 2.2, dv = (u - v) * 18;
        grainU = du; grainV = dv; plankId = 9;
        edgeD = 0.068 - diagD;
        baseH = 0.72;
      } else {
        const pv = (v - fw) / (1 - 2 * fw) * 5;
        const pi = Math.floor(pv), pf = pv - pi;
        grainU = u * 3; grainV = v * 36;
        plankId = 10 + pi;
        edgeD = Math.min(pf, 1 - pf) * (1 - 2 * fw) / 5;
        baseH = 0.50;
      }

      const gu = ((grainU % 1) + 1) % 1, gv = ((grainV % 1) + 1) % 1;
      const grain = fbm(gu, gv, 4, 4, 70 + plankId);
      const fiber = vnoise2(gu * 64, gv * 8, 64, 8, 95 + plankId);
      const ring = 0.5 + 0.5 * Math.sin((grain * 8.5 + gv * 2) * TWO_PI);
      const pr = hash2(plankId, 1, 9);
      const k = (0.76 + 0.26 * pr) * (0.82 + 0.24 * grain) * (0.91 + 0.11 * ring) * (0.94 + 0.08 * fiber);
      o.r = 0.62 * k; o.g = 0.43 * k; o.b = 0.24 * k;
      o.h = baseH + 0.09 * grain + 0.04 * fiber;
      o.ro = clamp(0.72 + 0.14 * (1 - ring) + 0.06 * fiber, 0.58, 0.90);

      // 企口缝 / 框边阴影
      if (edgeD < gap) {
        const gf = smoothstep(0, gap, edgeD);
        o.r *= 0.34 + 0.66 * gf; o.g *= 0.34 + 0.66 * gf; o.b *= 0.34 + 0.66 * gf;
        o.h = lerp(0.10, o.h, gf);
        o.ro = lerp(0.95, o.ro, gf);
      } else if (!inFrame && !inBrace) {
        // 外框与斜撑投在内木板上的接触阴影
        const frameAO = smoothstep(0, 0.045, Math.min(u - fw, 1 - fw - u, v - fw, 1 - fw - v));
        const braceAO = smoothstep(0.068, 0.105, diagD);
        const ao = 0.72 + 0.28 * Math.min(frameAO, braceAO);
        o.r *= ao; o.g *= ao; o.b *= ao;
      }

      // 军用铁皮护角与六角螺栓
      if (inBracket && (inInnerCorner || cu < fw * 0.72 || cv < fw * 0.72)) {
        const scratch = vnoise(u * 180, v * 180, 180, 311);
        const mk = 0.18 + 0.07 * scratch;
        o.r = mk * 0.95; o.g = mk * 0.98; o.b = mk * 1.04;
        o.h = 0.85 + 0.03 * scratch;
        o.ro = 0.34 + 0.16 * scratch;
      }
      // 角落六角钉头
      const bolts = [
        [fw * 0.48, fw * 0.48], [1 - fw * 0.48, fw * 0.48],
        [fw * 0.48, 1 - fw * 0.48], [1 - fw * 0.48, 1 - fw * 0.48],
        [fw * 0.5, fw * 1.18], [1 - fw * 0.5, fw * 1.18],
        [fw * 0.5, 1 - fw * 1.18], [1 - fw * 0.5, 1 - fw * 1.18],
      ];
      for (let i = 0; i < bolts.length; i++) {
        const db = Math.hypot(u - bolts[i][0], v - bolts[i][1]);
        if (db < 0.015) {
          const cap = smoothstep(0.015, 0.004, db);
          o.r = lerp(0.14, 0.30, cap); o.g = lerp(0.14, 0.31, cap); o.b = lerp(0.15, 0.33, cap);
          o.h = 0.88 + 0.12 * cap; o.ro = 0.26;
          return;
        }
      }
      const dirt = smoothstep(0.36, 0.5, Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)));
      o.r *= 1 - dirt * 0.22; o.g *= 1 - dirt * 0.22; o.b *= 1 - dirt * 0.22;
    }],

    // 波纹铁皮（集装箱/工业门），保持干净涂装钢板基底供材质/顶点着色（无重复大块锈斑）
    metal: [4.2, (u, v, x, y, o) => {
      // 真实集装箱梯形波纹肋（平顶 + 锐利斜坡 + 平谷）
      const wave = Math.sin(u * TWO_PI * 16);
      const rib = clamp(wave * 1.55, -1, 1) * 0.5 + 0.5;
      const ribSlope = 1 - Math.abs(rib * 2 - 1);
      // 水平加强焊缝
      const weldD = Math.abs(v - 0.5);
      const weld = weldD < 0.011 ? 1 - weldD / 0.011 : 0;
      const brush = vnoise2(u * 8, v * 256, 8, 256, 41);
      const weather = fbm(u, v, 8, 3, 123), fine = vnoise(u * 256, v * 256, 256, 3);
      // 仅在波纹沟槽与焊缝处保留极轻微细散做旧包浆，杜绝大块重复褐斑
      const patina = smoothstep(0.68, 0.88, weather * 0.65 + fine * 0.35 + (1 - rib) * 0.08 + weld * 0.12) * 0.14;
      const scratchN = vnoise2(u * 16, v * 256, 16, 256, 44);
      const scratch = scratchN > 0.91 ? smoothstep(0.91, 0.975, scratchN) : 0;
      const valleyAO = 0.87 + 0.13 * rib;
      const k = (0.87 + 0.08 * brush + 0.06 * weather + 0.05 * fine) * valleyAO * (1 - weld * 0.08);
      const baseR = 0.81 * k + scratch * 0.14;
      const baseG = 0.82 * k + scratch * 0.14;
      const baseB = 0.84 * k + scratch * 0.15;
      o.r = lerp(baseR, 0.54, patina);
      o.g = lerp(baseG, 0.44, patina);
      o.b = lerp(baseB, 0.36, patina);
      o.h = clamp(rib * 0.78 + weld * 0.15 - scratch * 0.05 + brush * 0.03 + fine * 0.02, 0, 1);
      o.ro = clamp(0.36 + 0.10 * (1 - brush) + 0.06 * (1 - weather) - scratch * 0.16 + ribSlope * 0.04 + patina * 0.85, 0.20, 0.76);
    }],

    // 深色拉丝结构钢（按需惰性构建：工业框架/通风百叶/金属门）
    darkmetal: [2.4, (u, v, x, y, o) => {
      const pu = (u * 2) % 1, pv = (v * 2) % 1;
      const seam = Math.min(pu, 1 - pu, pv, 1 - pv) < 0.016;
      const brush = vnoise2(u * 12, v * 256, 12, 256, 701);
      const fine = vnoise(u * 224, v * 224, 224, 707);
      const wear = fbm(u, v, 6, 3, 719);
      let rivet = 0;
      for (const rx of [0.07, 0.93]) for (const ry of [0.07, 0.93]) {
        const dr = Math.hypot(pu - rx, pv - ry);
        if (dr < 0.028) { rivet = 1 - smoothstep(0.01, 0.028, dr); break; }
      }
      if (seam) {
        o.r = 0.08; o.g = 0.085; o.b = 0.095; o.h = 0.14; o.ro = 0.82;
      } else {
        const k = 0.84 + 0.18 * brush + 0.08 * wear + rivet * 0.18;
        o.r = 0.18 * k; o.g = 0.19 * k; o.b = 0.21 * k;
        o.h = clamp(0.52 + 0.08 * brush + 0.04 * fine + rivet * 0.34, 0, 1);
        o.ro = clamp(0.34 + 0.16 * (1 - brush) + 0.08 * wear - rivet * 0.12, 0.22, 0.78);
      }
    }],

    // 建筑木门（FACEUV 0..1，v=0 门顶 / v=1 门底）—— 凹陷双线脚门芯 + 企口木纹 + 锻铁合页 + 复古铜锁把手
    door: [3.2, (u, v, x, y, o) => {
      // 外边框（左右挺柱 + 顶横档 + 中锁档 + 底踢脚档）
      const stileL = 0.125, stileR = 0.875;
      const inUpper = u > stileL && u < stileR && v > 0.085 && v < 0.445;
      const inLower = u > stileL && u < stileR && v > 0.545 && v < 0.895;
      const inPanel = inUpper || inLower;

      // 计算到面板线脚边框的距离（产生清晰的凹陷门芯倒角与阴影）
      let panelD = 1;
      if (inUpper) panelD = Math.min(u - stileL, stileR - u, v - 0.085, 0.445 - v);
      else if (inLower) panelD = Math.min(u - stileL, stileR - u, v - 0.545, 0.895 - v);

      const inInnerRaised = inPanel && panelD > 0.042;
      const moldingBevel = inPanel ? smoothstep(0.0, 0.036, panelD) : 1;
      const innerBevel = inInnerRaised ? smoothstep(0.042, 0.068, panelD) : 0;

      // 门芯竖向木板企口缝（4 块垂直木板）
      const pu = (u - stileL) / (stileR - stileL) * 4;
      const pi = clamp(Math.floor(pu), 0, 3);
      const pf = pu - Math.floor(pu);
      const plankGap = inPanel && panelD > 0.015 ? (1 - smoothstep(0.0, 0.032, Math.min(pf, 1 - pf))) : 0;

      // 木纹（门挺竖纹，横档横纹，门芯竖纹）
      const isHorizRail = !inPanel && (u > stileL && u < stileR);
      const gU = isHorizRail ? u * 3 : u * 26;
      const gV = isHorizRail ? v * 26 : v * 3;
      const grain = fbm(((gU % 1) + 1) % 1, ((gV % 1) + 1) % 1, 4, 4, 300 + (inPanel ? pi : 7));
      const fine = vnoise(u * 256, v * 256, 256, 317);

      // 经典地中海青绿色旧漆：底部雨水侵蚀与线脚边缘自然剥落，露出温暖老雪松木
      const weatherN = fbm(u, v, 5, 4, 77);
      const bottomWear = smoothstep(0.70, 0.98, v) * 0.24;
      const edgeChip = (inPanel && panelD < 0.028) ? 0.14 : 0;
      const paintMask = smoothstep(0.36, 0.48, weatherN - bottomWear - edgeChip + 0.06 * fine);

      const k = (0.82 + 0.22 * grain) * (0.94 + 0.08 * fine);
      const paintR = 0.17 * k, paintG = 0.37 * k, paintB = 0.39 * k;
      const woodR = 0.42 * k, woodG = 0.30 * k, woodB = 0.20 * k;
      o.r = lerp(woodR, paintR, paintMask);
      o.g = lerp(woodG, paintG, paintMask);
      o.b = lerp(woodB, paintB, paintMask);

      // 高度与立体线脚雕刻
      let h = 0.72 + 0.05 * grain + 0.03 * paintMask;
      let ao = 1.0;
      if (inPanel) {
        h = 0.34 + 0.18 * innerBevel + (1 - moldingBevel) * 0.22 + 0.05 * grain;
        // 门芯顶部/左侧暗影与线脚沟槽 AO
        const grooveAO = 1 - 0.34 * (1 - moldingBevel) - 0.18 * (panelD > 0.025 && panelD < 0.048 ? 1 : 0);
        const topShadow = inUpper ? smoothstep(0.085, 0.14, v) : smoothstep(0.545, 0.60, v);
        ao = grooveAO * (0.76 + 0.24 * topShadow);
      }
      if (plankGap > 0) {
        ao *= 1 - 0.55 * plankGap;
        h = lerp(h, 0.12, plankGap);
      }

      // 门框周界微阴影 & 门顶/门底环境积灰
      const frameRim = smoothstep(0, 0.035, Math.min(u, 1 - u, v, 1 - v));
      const topLintelAO = 0.74 + 0.26 * smoothstep(0.0, 0.07, v);
      const dustBottom = smoothstep(0.84, 1.0, v);
      ao *= (0.72 + 0.28 * frameRim) * topLintelAO;
      o.r = lerp(o.r * ao, 0.42, dustBottom * 0.28);
      o.g = lerp(o.g * ao, 0.35, dustBottom * 0.28);
      o.b = lerp(o.b * ao, 0.26, dustBottom * 0.28);
      o.h = clamp(h, 0.05, 1);
      o.ro = clamp(lerp(0.86, 0.62, paintMask) + 0.07 * fine + dustBottom * 0.14, 0.48, 0.96);

      // 左侧锻铁合页带（上下各一）
      const inHinge = u > 0.015 && u < 0.145 && ((v > 0.145 && v < 0.185) || (v > 0.805 && v < 0.845));
      if (inHinge) {
        const hm = 0.11 + 0.04 * fine;
        o.r = hm; o.g = hm * 1.02; o.b = hm * 1.06;
        o.h = 0.86 + 0.03 * fine;
        o.ro = 0.36 + 0.10 * fine;
        return;
      }

      // 右侧中锁档：复古黄铜锁面板 + 钥匙孔 + 立体门把手（金属微光泽）
      const inPlate = u > 0.872 && u < 0.948 && v > 0.448 && v < 0.562;
      if (inPlate) {
        const pe = smoothstep(0, 0.008, Math.min(u - 0.872, 0.948 - u, v - 0.448, 0.562 - v));
        // 钥匙孔凹槽
        const keyDist = Math.hypot((u - 0.910) * 1.4, v - 0.532);
        const keySlot = Math.abs(u - 0.910) < 0.0045 && v > 0.532 && v < 0.550;
        if (keyDist < 0.0085 || keySlot) {
          o.r = 0.05; o.g = 0.045; o.b = 0.04; o.h = 0.25; o.ro = 0.85;
        } else {
          const bk = (0.86 + 0.16 * fine) * (0.72 + 0.28 * pe);
          o.r = 0.54 * bk; o.g = 0.41 * bk; o.b = 0.19 * bk;
          o.h = 0.84 + 0.06 * pe;
          o.ro = 0.28 + 0.08 * fine;
        }
      }
      // 横向黄铜门把手杆 + 圆底座
      const knobBase = Math.hypot((u - 0.910) * 1.25, v - 0.492);
      const inLever = u > 0.810 && u < 0.918 && Math.abs(v - 0.492) < 0.0115;
      if (knobBase < 0.020 || inLever) {
        const cyl = inLever ? Math.sqrt(Math.max(0, 1 - Math.pow((v - 0.492) / 0.0115, 2))) : smoothstep(0.020, 0.004, knobBase);
        const bk = 0.78 + 0.34 * cyl;
        o.r = 0.64 * bk; o.g = 0.49 * bk; o.b = 0.22 * bk;
        o.h = 0.90 + 0.10 * cyl;
        o.ro = 0.22 + 0.06 * (1 - cyl);
      }
    }],

    // 深色油润木梁（隧道顶 & 默认 AK 枪托木纹）
    beam: [2.3, (u, v, x, y, o) => {
      const pv = v * 8, pi = Math.floor(pv), fr = pv - pi;
      const gv = (v * 8) % 1;
      const grain = fbm(u, gv, 4, 4, 500 + pi);
      const fiber = vnoise2(u * 48, v * 160, 48, 160, 523);
      const ring = 0.5 + 0.5 * Math.sin((grain * 7.5 + gv * 2.0) * TWO_PI);
      const pore = vnoise2(u * 128, v * 32, 128, 32, 541) > 0.89 ? 1 : 0;
      const k = (0.72 + 0.28 * hash2(pi, 0, 3)) * (0.80 + 0.24 * grain) * (0.88 + 0.16 * ring) * (0.94 + 0.08 * fiber);
      o.r = 0.34 * k; o.g = 0.24 * k; o.b = 0.15 * k;
      if (pore) { o.r *= 0.72; o.g *= 0.72; o.b *= 0.72; }
      o.h = clamp(0.58 + 0.12 * grain + 0.06 * ring + 0.04 * fiber - (pore ? 0.14 : 0), 0.1, 1);
      o.ro = clamp(0.62 + 0.14 * (1 - ring) + 0.08 * fiber + (pore ? 0.16 : 0), 0.48, 0.92);
      if (fr < 0.032 || fr > 0.968) {
        const gf = smoothstep(0, 0.032, Math.min(fr, 1 - fr));
        o.r *= 0.38 + 0.62 * gf; o.g *= 0.38 + 0.62 * gf; o.b *= 0.38 + 0.62 * gf;
        o.h = lerp(0.12, o.h, gf);
        o.ro = lerp(0.94, o.ro, gf);
      }
    }],

    // 精雕石材线脚（檐口/门框/窗台）—— 切石接缝 + 上下微凹线槽 + 细腻风化微光
    trim: [2.4, (u, v, x, y, o) => {
      const pu = (u * 4) % 1, col = Math.floor(u * 4);
      const jDist = Math.min(pu, 1 - pu);
      const joint = 1 - smoothstep(0.008, 0.024, jDist);
      const flute = (Math.abs(v - 0.14) < 0.035 || Math.abs(v - 0.86) < 0.035) ? 1 : 0;
      const large = fbm(u, v, 4, 4, 900), fine = vnoise(u * 224, v * 224, 224, 2);
      const blk = 0.94 + 0.12 * hash2(col, 1, 911);
      const k = blk * (0.85 + 0.18 * large) * (0.94 + 0.08 * fine) * (1 - 0.30 * joint) * (1 - 0.10 * flute);
      o.r = 0.74 * k; o.g = 0.64 * k; o.b = 0.50 * k;
      o.h = clamp(0.62 + 0.10 * large + 0.05 * fine - joint * 0.34 - flute * 0.16, 0.08, 1);
      o.ro = clamp(0.74 + 0.10 * fine + joint * 0.18 + flute * 0.08, 0.62, 0.95);
    }],

    // 远景岩石山脊 —— 扭曲沉积岩层 + 多频山脊棱岩 + 自然风蚀沟壑（无 Worley 网格）
    rock: [3.0, (u, v, x, y, o) => {
      const a = fbm(u, v, 4, 4, 1000), b = fbm(u, v, 16, 3, 1001), fine = vnoise(u * 256, v * 256, 256, 1013);
      const ridge = 1 - Math.abs(fbm(u, v, 8, 4, 1021) * 2 - 1);
      const strata = 0.5 + 0.34 * Math.sin((v * 5 + (a - 0.5) * 1.15) * TWO_PI) + 0.16 * Math.sin((v * 11 + (b - 0.5) * 0.7) * TWO_PI);
      const talus = vnoise2(u * 32, v * 8, 32, 8, 1037);
      const fissVal = Math.abs(fbm(u, v, 8, 3, 1051) - 0.5);
      const fiss = fissVal < 0.016 ? (1 - fissVal / 0.016) * 0.45 : 0;
      const k = (0.68 + 0.30 * a) * (0.86 + 0.18 * strata) * (0.90 + 0.14 * ridge) * (0.94 + 0.08 * talus) * (0.95 + 0.07 * fine) * (1 - 0.28 * fiss);
      o.r = 0.63 * k; o.g = 0.49 * k; o.b = 0.35 * k;
      o.h = clamp(a * 0.40 + ridge * 0.28 + strata * 0.16 + b * 0.12 + fine * 0.05 - fiss * 0.22, 0.04, 1);
      o.ro = clamp(0.87 + 0.08 * fine + 0.04 * fiss - 0.04 * ridge, 0.78, 0.98);
    }],

    // 沙袋麻布 —— 真实经纬交错粗麻编织（无平铺接缝）
    sackcloth: [2.4, (u, v, x, y, o) => {
      const freq = 48;
      const ux = u * freq, vy = v * freq;
      const ix = Math.floor(ux), iy = Math.floor(vy);
      const fx = ux - ix, fy = vy - iy;
      const warpOver = ((ix + iy) & 1) === 0;
      const threadX = Math.sin(fx * Math.PI), threadY = Math.sin(fy * Math.PI);
      const weave = warpOver ? Math.max(threadY * 0.95, threadX * 0.55) : Math.max(threadX * 0.95, threadY * 0.55);
      const large = fbm(u, v, 4, 4, 1200), fine = vnoise(u * 192, v * 192, 192, 1217);
      const k = (0.82 + 0.22 * large) * (0.84 + 0.22 * weave) * (0.95 + 0.08 * fine);
      o.r = 0.63 * k; o.g = 0.54 * k; o.b = 0.39 * k;
      o.h = clamp(weave * 0.58 + large * 0.26 + fine * 0.10, 0.05, 1);
      o.ro = clamp(0.90 + 0.07 * (1 - weave) + 0.03 * fine, 0.84, 0.98);
    }],

    // 极地雪地 (世界 4m) —— 风雕雪脊 + 微晶冰晶闪耀（低粗糙度微观晶粒）+ 冷调雪谷阴影
    snow: [2.2, (u, v, x, y, o) => {
      const drift = fbm(u, v, 4, 4, 1610), fine = vnoise(u * 256, v * 256, 256, 1617);
      const warp = (drift - 0.5) * 0.45;
      const sastrugi = 0.5 + 0.5 * Math.sin((u * 5 + v * 2 + warp) * TWO_PI);
      const glintN = vnoise(u * 320, v * 320, 320, 1621);
      const glint = glintN > 0.915 ? smoothstep(0.915, 0.975, glintN) : 0;
      const track = vnoise2(u * 6, v * 28, 6, 28, 1630);
      const trough = 1 - sastrugi;
      const k = 0.84 + 0.12 * drift + 0.07 * sastrugi - 0.05 * track + glint * 0.14;
      o.r = (0.87 - trough * 0.08 + 0.03 * fine) * k;
      o.g = (0.92 - trough * 0.04 + 0.03 * fine) * k;
      o.b = (0.98 + trough * 0.01 + 0.02 * fine) * k;
      o.h = clamp(0.36 * drift + 0.34 * sastrugi + 0.14 * fine - 0.10 * track + glint * 0.06, 0, 1);
      o.ro = clamp(lerp(0.76 + 0.14 * fine - 0.08 * sastrugi, 0.14, glint), 0.12, 0.94);
    }],

    // 极地冰面 / 科研冰层 (世界 4m) —— 深层冰裂折射脉络 + 冰刀划痕 + 镜面/磨砂粗糙度反差
    ice: [2.8, (u, v, x, y, o) => {
      const vein = fbm(u, v, 4, 4, 1705), fine = vnoise(u * 256, v * 256, 256, 1713);
      worley(u, v, 8, 1727, W);
      const crack = 1 - smoothstep(0.012, 0.055, W[1] - W[0]);
      const frost = smoothstep(0.58, 0.78, fbm(u, v, 8, 3, 1733));
      const scratchN = vnoise2(u * 16, v * 256, 16, 256, 1720);
      const scratch = scratchN > 0.88 ? smoothstep(0.88, 0.96, scratchN) : 0;
      const pu = (u * 2) % 1, pv = (v * 2) % 1;
      const seam = Math.min(pu, 1 - pu, pv, 1 - pv) < 0.004;
      const k = 0.82 + 0.18 * vein + scratch * 0.22 - (seam ? 0.18 : 0);
      o.r = lerp(0.50 * k, 0.80, frost * 0.42 + crack * 0.35);
      o.g = lerp(0.75 * k, 0.91, frost * 0.42 + crack * 0.40);
      o.b = lerp(0.92 * k, 0.98, frost * 0.38 + crack * 0.45);
      if (crack > 0.45) { o.r *= 0.65; o.g *= 0.82; o.b *= 0.94; }
      o.h = clamp(0.54 + 0.16 * vein - crack * 0.26 - (seam ? 0.24 : 0) - scratch * 0.16 + frost * 0.06 * fine, 0.04, 1);
      o.ro = clamp(seam ? 0.72 : (0.10 + 0.16 * vein + frost * 0.38 + scratch * 0.34 + crack * 0.28), 0.08, 0.84);
    }],

    // 港口沥青路面 (世界 4m) —— 粗颗粒矿料骨料 + 光滑焦油补缝裂纹 + 车辙微反光 + 磨损标线
    asphalt: [3.0, (u, v, x, y, o) => {
      const agg = vnoise(u * 256, v * 256, 256, 1801), agg2 = vnoise(u * 128, v * 128, 128, 1807);
      const tar = fbm(u, v, 4, 4, 1811);
      const speck = vnoise(u * 384, v * 384, 384, 1823) > 0.85 ? 0.16 : 0;
      // 蛇形焦油修补裂纹（CS2 经典低粗糙度焦油条，逆光有真实反光）
      const crVal = Math.abs(fbm(u, v, 4, 4, 1855) - 0.5);
      const tarSeam = crVal < 0.010 ? 1 - crVal / 0.010 : 0;
      // 车辙磨光带
      const tirePolish = Math.exp(-Math.pow((u - 0.25) / 0.10, 2)) + Math.exp(-Math.pow((u - 0.75) / 0.10, 2));
      const line = (Math.abs(u - 0.5) < 0.019 && ((v * 4) % 1) < 0.55);
      if (line) {
        const wearN = fbm(u, v, 12, 3, 1840);
        const flake = smoothstep(0.32, 0.52, wearN + 0.15 * agg);
        const ar = 0.22 * (0.8 + 0.2 * tar);
        o.r = lerp(ar, 0.86, flake); o.g = lerp(ar * 1.04, 0.68, flake); o.b = lerp(ar * 1.12, 0.20, flake);
        o.h = 0.50 + 0.12 * flake + 0.10 * agg;
        o.ro = lerp(0.84, 0.68 + 0.12 * agg, flake);
      } else if (tarSeam > 0.25) {
        const tf = smoothstep(0.25, 0.75, tarSeam);
        const k = 0.78 + 0.22 * tar + 0.08 * agg;
        o.r = lerp(0.22 * k, 0.095, tf); o.g = lerp(0.23 * k, 0.100, tf); o.b = lerp(0.25 * k, 0.110, tf);
        o.h = lerp(0.42 + 0.24 * agg, 0.58, tf);
        o.ro = lerp(0.82, 0.24 + 0.08 * agg, tf);
      } else {
        const k = 0.76 + 0.22 * tar + 0.10 * agg + 0.06 * agg2 + speck;
        o.r = 0.22 * k; o.g = 0.23 * k; o.b = 0.25 * k;
        o.h = clamp(0.34 + 0.28 * agg + 0.18 * agg2 + 0.12 * tar, 0, 1);
        o.ro = clamp(0.84 + 0.12 * agg - tirePolish * 0.22 - speck * 0.35, 0.48, 0.96);
      }
    }],

    // 火星赤铁矿风蚀沙地 (世界 4m) —— 锐脊不对称风蚀沙波 + 玄武岩深砾反光
    mars_sand: [2.9, (u, v, x, y, o) => {
      const big = fbm(u, v, 4, 4, 2111), mid = fbm(u, v, 16, 3, 2121), fine = vnoise(u * 256, v * 256, 256, 2131);
      const warp = (fbm(u, v, 4, 3, 2101) - 0.5) * 0.48;
      const sWave = 0.5 + 0.5 * Math.sin((u * 10 + v * 4 + warp) * TWO_PI);
      const rip = Math.pow(sWave, 1.35);
      const gr = vnoise(u * 128, v * 128, 128, 2141);
      const grit = gr > 0.78 ? smoothstep(0.78, 0.94, gr) : 0;
      const k = 0.80 + 0.20 * big + 0.16 * rip + 0.06 * fine;
      o.r = (0.59 + 0.08 * mid) * k;
      o.g = (0.24 + 0.05 * mid) * k;
      o.b = (0.12 + 0.03 * mid) * k;
      if (grit > 0) {
        const gmix = clamp(grit * 0.82, 0, 0.86);
        const gc = 0.11 + 0.09 * hash2(Math.floor(u * 128), Math.floor(v * 128), 2147);
        o.r = lerp(o.r, gc * 1.15, gmix);
        o.g = lerp(o.g, gc * 0.92, gmix);
        o.b = lerp(o.b, gc * 0.88, gmix);
      }
      o.h = clamp(0.28 * big + 0.40 * rip + 0.14 * mid + 0.08 * fine + grit * 0.34, 0, 1);
      o.ro = clamp(0.95 - grit * 0.34 - rip * 0.06, 0.50, 0.98);
    }],

    // 火星赤岩峡谷沉积岩层 (世界 4m) —— 扭曲沉积岩阶 + 多频风蚀棱岩 + 自然岩缝（无 Worley 多边形网格）
    mars_rock: [3.5, (u, v, x, y, o) => {
      const warp = (fbm(u, v, 4, 4, 2201) - 0.5) * 0.18;
      const sv = ((v + warp) % 1 + 1) % 1;
      const b1 = Math.sin(sv * TWO_PI * 5), b2 = Math.sin(sv * TWO_PI * 11 + 1.1);
      const strata = 0.5 + 0.34 * b1 + 0.16 * b2;
      const crag = 1 - Math.abs(fbm(u, v, 8, 4, 2217) * 2 - 1);
      const gully = vnoise2(u * 32, v * 4, 32, 4, 2231);
      const fissV = Math.abs(fbm(u, v, 8, 3, 2263) - 0.5);
      const fiss = fissV < 0.015 ? (1 - fissV / 0.015) * 0.65 : 0;
      const hseam = 1 - smoothstep(0.0, 0.11, Math.abs(b1));
      const surf = fbm(u, v, 16, 3, 2241), fine = vnoise(u * 256, v * 256, 256, 2251);
      const dusty = smoothstep(0.64, 0.92, strata) * 0.24;
      const k = (0.74 + 0.32 * strata) * (0.86 + 0.18 * crag) * (0.88 + 0.18 * surf) * (0.93 + 0.10 * gully) * (0.94 + 0.09 * fine);
      o.r = lerp(0.51 * k, 0.70, dusty);
      o.g = lerp(0.21 * k, 0.33, dusty);
      o.b = lerp(0.12 * k, 0.18, dusty);
      const crAmt = clamp(fiss * 0.62 + hseam * 0.42, 0, 1);
      o.r = lerp(o.r, 0.22, crAmt * 0.62);
      o.g = lerp(o.g, 0.095, crAmt * 0.62);
      o.b = lerp(o.b, 0.06, crAmt * 0.62);
      o.h = clamp(0.38 + 0.26 * strata + 0.20 * crag + 0.12 * surf + 0.06 * fine - 0.24 * fiss - 0.14 * hseam, 0.02, 1);
      o.ro = clamp(0.84 + 0.08 * fine + 0.07 * crAmt - 0.06 * (1 - dusty), 0.70, 0.98);
    }],

    // 航天白钛前哨加强壁板 (世界 4m) —— 倒角 CNC 面板 + 梯形加强肋 + 沉头钛铆钉 + 清晰警示条 + 底部火星尘
    mars_panel: [3.2, (u, v, x, y, o) => {
      const pu = (u * 2) % 1, pv = (v * 4) % 1;
      const px = Math.floor(u * 2), py = Math.floor(v * 4);
      const d = Math.min(pu, 1 - pu, pv, 1 - pv);
      const seam = d < 0.022;
      const chamfer = smoothstep(0.022, 0.048, d);
      const fine = vnoise(u * 256, v * 256, 256, 2305), grime = fbm(u, v, 6, 4, 2341);
      const brush = vnoise2(u * 240, v * 12, 240, 12, 2317);
      const inRib = pu > 0.09 && pu < 0.91 && pv > 0.21 && pv < 0.79;
      const ribWave = inRib ? Math.sin((pv - 0.21) / 0.58 * TWO_PI * 5) : 0;
      const rib = inRib ? (clamp(ribWave * 1.5, -1, 1) * 0.5 + 0.5) : 0.5;
      const panelVar = 0.94 + 0.09 * hash2(px, py, 2311);
      let rivet = 0;
      for (const rx of [0.055, 0.945]) for (const ry of [0.125, 0.875]) {
        const dr = Math.hypot((pu - rx) * 2, pv - ry);
        if (dr < 0.030) { rivet = 1 - smoothstep(0.012, 0.030, dr); break; }
      }
      const hazard = v > 0.90 && v < 0.968 && !seam;
      const dust = clamp((grime - 0.42) * (0.24 + 0.38 * smoothstep(0.52, 1.0, v)) + (seam ? 0.20 : 0), 0, 0.40);
      if (seam) {
        o.r = 0.17; o.g = 0.165; o.b = 0.18; o.h = 0.10; o.ro = 0.88;
      } else if (rivet > 0.2) {
        const rk = 0.48 + 0.18 * rivet;
        o.r = rk; o.g = rk * 1.03; o.b = rk * 1.08;
        o.h = 0.86 + 0.10 * rivet; o.ro = 0.24;
      } else if (hazard) {
        const stripe = (((u * 10 + v * 10) % 1) < 0.5);
        if (stripe) { o.r = 0.84; o.g = 0.42; o.b = 0.08; }
        else { o.r = 0.11; o.g = 0.115; o.b = 0.13; }
        o.h = 0.58 + 0.04 * fine; o.ro = 0.46;
      } else {
        const k = panelVar * (0.93 + 0.07 * brush) * (0.95 + 0.06 * fine) * (0.93 + 0.09 * rib) * (0.86 + 0.14 * chamfer);
        o.r = 0.77 * k; o.g = 0.78 * k; o.b = 0.81 * k;
        o.h = clamp(0.46 + 0.10 * chamfer + (inRib ? 0.26 * rib : 0.14) + 0.03 * fine, 0.1, 1);
        o.ro = clamp(0.36 + 0.12 * grime + 0.06 * (1 - brush) + (inRib ? 0.04 : 0), 0.28, 0.74);
      }
      if (dust > 0) {
        o.r = lerp(o.r, 0.56, dust);
        o.g = lerp(o.g, 0.25, dust);
        o.b = lerp(o.b, 0.14, dust);
        o.ro = lerp(o.ro, 0.92, dust);
      }
    }],

    // 远洋货轮防滑钢板甲板 (世界 4m) —— 焊缝钢板 + 锐利交错防滑花纹突起 + 细腻海盐磨损光泽（无重复大锈斑）
    ship_deck: [3.2, (u, v, x, y, o) => {
      const pu = (u * 2) % 1, pv = (v * 2) % 1;
      const px = Math.floor(u * 2), py = Math.floor(v * 2);
      const sDist = Math.min(pu, 1 - pu, pv, 1 - pv);
      const seam = sDist < 0.015;
      const weldLip = !seam && sDist < 0.028;
      const fine = vnoise(u * 256, v * 256, 256, 2501);
      const grime = fbm(u, v, 8, 3, 2521);
      const rustN = fbm(u, v, 8, 3, 2541);
      // 柔和微散海盐氧化（主要沿焊缝边微显，避免 4m 周期大褐斑重复）
      const rust = smoothstep(0.73, 0.90, rustN * 0.65 + fine * 0.35 + (weldLip ? 0.14 : 0)) * 0.20;
      // 交错菱形防滑花纹凸棱（每单元交替横纵泪滴纹，金属高点反光锐利）
      const gx = u * 24, gy = v * 24;
      const cx = Math.floor(gx), cy = Math.floor(gy);
      const fx = gx - cx - 0.5, fy = gy - cy - 0.5;
      const alt = ((cx + cy) & 1) === 0;
      const lx = alt ? fx : fy, ly = alt ? fy : fx;
      const lugDist = Math.hypot(lx * 1.45, ly * 3.4);
      const tread = 1 - smoothstep(0.32, 0.50, lugDist);
      const plateVar = 0.93 + 0.10 * hash2(px, py, 2511);
      const k = plateVar * (0.88 + 0.14 * grime) * (0.95 + 0.07 * fine) * (0.95 + 0.15 * tread);
      if (seam) {
        o.r = 0.10; o.g = 0.13; o.b = 0.17; o.h = 0.12; o.ro = 0.90;
      } else {
        o.r = lerp(0.24 * k, 0.38, rust);
        o.g = lerp(0.30 * k, 0.23, rust);
        o.b = lerp(0.36 * k, 0.17, rust);
        o.h = clamp(0.46 + tread * 0.30 + (weldLip ? 0.10 : 0) + 0.06 * fine - rust * 0.04, 0.1, 1);
        o.ro = clamp(lerp(0.54 + 0.15 * grime - tread * 0.22, 0.88, rust * 2.2), 0.30, 0.92);
      }
    }],

    // 远洋/港湾动态水体多频法线贴图（全周期无缝平铺，高清晰太阳波光闪烁）
    water: [4.2, (u, v, x, y, o) => {
      const w1 = fbm(u, v, 4, 4, 2601);
      const w2 = fbm(u, v, 12, 3, 2621);
      const w3 = vnoise(u * 48, v * 48, 48, 2657);
      const swell1 = 0.5 + 0.5 * Math.sin((u * 3 + v * 2 + (w1 - 0.5) * 0.42) * TWO_PI);
      const swell2 = 0.5 + 0.5 * Math.sin((u * 5 - v * 4 + (w2 - 0.5) * 0.36) * TWO_PI);
      const cap1 = 0.5 + 0.5 * Math.sin((u * 11 + v * 7 + (w2 - 0.5) * 0.52) * TWO_PI);
      const cap2 = 0.5 + 0.5 * Math.sin((u * 17 - v * 13 + (w3 - 0.5) * 0.35) * TWO_PI);
      // 轻度尖峰塑形（模拟 Trochoidal 波峰与平滑波谷，让水面日照闪光更通透）
      const h = 0.28 * w1 + 0.18 * w2 + 0.20 * Math.pow(swell1, 1.25) + 0.14 * Math.pow(swell2, 1.2) + 0.12 * cap1 + 0.08 * cap2;
      const foam = smoothstep(0.75, 0.92, h) * 0.22;
      o.r = lerp(0.08 + 0.05 * w1, 0.55, foam);
      o.g = lerp(0.24 + 0.09 * w1, 0.72, foam);
      o.b = lerp(0.38 + 0.12 * w2, 0.84, foam);
      o.h = clamp(h, 0, 1);
      o.ro = clamp(0.08 + 0.10 * (1 - w2) + foam * 0.34, 0.06, 0.50);
    }],
  };

  // 枪械基础 PBR 贴图：拉丝阳极氧化金属 / 战术磨砂聚合物 / 油润胡桃木 / 菱形防滑握把
  function gunTex(kind) {
    return generate(256, (u, v, x, y, o) => {
      if (kind === 'metal') {
        // 细腻水平机加工拉丝 + 磷化微颗粒 + 微型擦痕露亮钢
        const brush = vnoise2(u * 4, v * 192, 4, 192, 31);
        const brush2 = vnoise2(u * 16, v * 96, 16, 96, 33);
        const park = vnoise(u * 160, v * 160, 160, 35);
        const mid = fbm(u, v, 8, 3, 41);
        const scrH = vnoise2(u * 3, v * 192, 3, 192, 51);
        const scrV = vnoise2(u * 160, v * 4, 160, 4, 52);
        const scr = (scrH > 0.885 ? (scrH - 0.885) * 8.5 : 0) + (scrV > 0.92 ? (scrV - 0.92) * 10 : 0);
        const scrAmt = clamp(scr, 0, 1);
        const k = clamp(0.86 + 0.08 * brush + 0.04 * brush2 + 0.04 * mid + 0.03 * park + scrAmt * 0.14, 0.72, 1.0);
        o.r = o.g = o.b = k;
        o.h = clamp(0.50 + 0.12 * brush + 0.08 * park - scrAmt * 0.24, 0.05, 1);
        // 保持均值 ~0.46，高光擦痕下探至 ~0.22，完美兼顾默认枪械与皮肤材质
        o.ro = clamp(0.40 + 0.16 * mid + 0.08 * (1 - brush) - scrAmt * 0.22, 0.18, 0.74);
      } else if (kind === 'wood') {
        // 经典油润胡桃木枪托纹（细长木纤维 + 波浪山形年轮 + 导管微孔）
        const g1 = fbm(u, v, 4, 4, 601);
        const fiber = vnoise2(u * 16, v * 160, 16, 160, 613);
        const ring = 0.5 + 0.5 * Math.sin((u * 6 + g1 * 3.8) * TWO_PI);
        const pore = vnoise2(u * 32, v * 192, 32, 192, 629) > 0.89 ? 1 : 0;
        const k = (0.78 + 0.22 * g1) * (0.86 + 0.18 * ring) * (0.94 + 0.08 * fiber);
        o.r = 0.52 * k; o.g = 0.33 * k; o.b = 0.18 * k;
        if (pore) { o.r *= 0.68; o.g *= 0.68; o.b *= 0.68; }
        o.h = clamp(0.52 + 0.14 * ring + 0.10 * fiber - (pore ? 0.24 : 0), 0.08, 1);
        o.ro = clamp(0.38 + 0.14 * (1 - ring) + (pore ? 0.26 : 0), 0.30, 0.78);
      } else if (kind === 'grip') {
        // 45° 菱形滚花防滑握把纹 + 磨砂橡胶颗粒
        const freq = 32;
        const d1 = Math.abs(((u * freq + v * freq) % 1) - 0.5) * 2;
        const d2 = Math.abs((((u * freq - v * freq) % 1) + 1) % 1 - 0.5) * 2;
        const pyr = clamp(1 - Math.max(d1, d2), 0, 1);
        const grain = vnoise(u * 192, v * 192, 192, 677);
        const k = 0.76 + 0.22 * pyr + 0.06 * grain;
        o.r = o.g = o.b = k;
        o.h = clamp(0.12 + 0.78 * pyr + 0.08 * grain, 0, 1);
        o.ro = clamp(0.86 - 0.16 * pyr + 0.06 * grain, 0.62, 0.95);
      } else {
        // 玻纤增强战术聚合物磨砂麻面（均匀细颗粒微凹凸）
        const mid = fbm(u, v, 8, 3, 43);
        const st1 = vnoise(u * 128, v * 128, 128, 61);
        const st2 = vnoise(u * 256, v * 256, 256, 67);
        const stipple = 0.62 * st1 + 0.38 * st2;
        const k = clamp(0.88 + 0.10 * mid + 0.06 * stipple, 0.76, 1.0);
        o.r = o.g = o.b = k;
        o.h = clamp(0.18 + 0.72 * stipple + 0.08 * mid, 0, 1);
        o.ro = clamp(0.58 + 0.14 * mid + 0.08 * (1 - stipple), 0.50, 0.84);
      }
    }, kind === 'grip' ? 2.2 : kind === 'wood' ? 1.4 : 1.25);
  }

  // 角色迷彩与战术防撕裂格布料 / 凯夫拉手套
  function camo(kind) {
    return generate(256, (u, v, x, y, o) => {
      const fine = vnoise(u * 192, v * 192, 192, 1309);
      if (kind === 'ct') {
        // CT 战术深海蓝灰数码块迷彩（清晰干练，在亮沙/亮雪背景下轮廓锐利）
        const px = Math.floor(u * 32), py = Math.floor(v * 32);
        const px2 = Math.floor(u * 64), py2 = Math.floor(v * 64);
        const n = fbm(u, v, 4, 3, 1300) + (hash2(px, py, 5) - 0.5) * 0.22 + (hash2(px2, py2, 19) - 0.5) * 0.09;
        const c = n < 0.40 ? [0.11, 0.14, 0.19] : n < 0.54 ? [0.20, 0.25, 0.32] : [0.33, 0.37, 0.43];
        o.r = c[0]; o.g = c[1]; o.b = c[2];
      } else if (kind === 't') {
        // T 荒漠战术多地形迷彩（暖沙赭石 + 橄榄卡其 + 暗土斑块）
        const n = fbm(u, v, 3, 4, 1400);
        const n2 = fbm(u, v, 8, 3, 1423);
        const c = n < 0.42 ? [0.34, 0.26, 0.18] : n < 0.58 ? [0.49, 0.40, 0.28] : (n2 > 0.56 ? [0.38, 0.37, 0.25] : [0.60, 0.51, 0.38]);
        o.r = c[0]; o.g = c[1]; o.b = c[2];
      } else {
        // 深色战术手套（细颗粒合成革/凯夫拉编织）
        const n = fbm(u, v, 4, 3, 1500);
        const grain = 0.095 + 0.055 * n + 0.02 * fine;
        o.r = grain * 0.98; o.g = grain; o.b = grain * 1.04;
      }
      // 防撕裂格子布（Ripstop 增强格线 + 细腻斜纹）
      const twill = 0.5 + 0.5 * Math.sin((u * 64 + v * 64) * TWO_PI);
      const rip = ((x & 7) === 0 || (y & 7) === 0) ? 1 : 0;
      const weave = 0.72 * twill + 0.28 * rip;
      const wMul = 0.89 + 0.13 * weave + 0.03 * fine;
      o.r *= wMul; o.g *= wMul; o.b *= wMul;
      o.h = clamp(0.25 + 0.35 * twill + 0.25 * rip + 0.08 * fine, 0, 1);
      o.ro = kind === 'dark' ? clamp(0.68 + 0.14 * (1 - weave), 0.58, 0.86) : clamp(0.86 + 0.09 * (1 - rip), 0.80, 0.96);
    }, 1.35);
  }

  // ---------- 2D 精灵与贴花纹理（全部使用 THREE.sRGBEncoding，避免线性渲染下暖色发灰偏淡） ----------
  function canvasTex(size, draw, srgb = true) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d'); draw(g, size);
    return configureTex(new THREE.CanvasTexture(c), srgb, false);
  }
  function sprites() {
    const S = {};
    // 柔光径向精灵（sRGB）
    S.soft = canvasTex(64, (g, s) => {
      const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.4, 'rgba(255,255,255,0.52)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
    }, true);
    // 粒子图集 2x2（每象限留足安全边距杜绝 Mipmap 串色）：0 柔光 1 体积烟团 2 锐利火花星 3 碎屑
    S.atlas = canvasTex(256, (g) => {
      const h = 128;
      // Q0: 柔光
      let gr = g.createRadialGradient(64, 64, 0, 64, 64, 58);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.32, 'rgba(255,255,255,0.58)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, h, h);
      // Q1: 饱满云团（带微妙顶部受光渐变，增强 CS2 烟雾层次感）
      const id = g.createImageData(h, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) {
        const dx = (x - 64) / 56, dy = (y - 64) / 56, r = Math.hypot(dx, dy);
        if (r >= 1) continue;
        const n = fbm(x / h, y / h, 4, 5, 2024);
        const lobe = fbm(x / h, y / h, 8, 3, 2051);
        const a = clamp((1 - r) * 1.65 * (0.48 + 0.72 * n + 0.25 * lobe), 0, 1) * smoothstep(1, 0.55, r);
        const topLight = clamp(1.0 - dy * 0.14, 0.82, 1.08);
        const l = clamp((198 + 56 * n) * topLight, 0, 255);
        const k = (y * h + x) * 4;
        id.data[k] = l; id.data[k + 1] = l; id.data[k + 2] = l; id.data[k + 3] = a * 255;
      }
      g.putImageData(id, h, 0);
      // Q2: 高能火花星（白热核心 + 锐利十字星芒）
      g.save(); g.translate(64, 192);
      gr = g.createRadialGradient(0, 0, 0, 0, 0, 56);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.14, 'rgba(255,244,210,0.95)');
      gr.addColorStop(0.38, 'rgba(255,175,70,0.34)');
      gr.addColorStop(1, 'rgba(255,105,25,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(0, 0, 56, 0, TWO_PI); g.fill();
      g.fillStyle = 'rgba(255,252,235,0.82)';
      g.beginPath();
      g.moveTo(0, -42); g.lineTo(4, -4); g.lineTo(42, 0); g.lineTo(4, 4);
      g.lineTo(0, 42); g.lineTo(-4, 4); g.lineTo(-42, 0); g.lineTo(-4, -4);
      g.closePath(); g.fill();
      g.restore();
      // Q3: 尖锐多边形碎屑（确定性生成）
      g.save(); g.translate(192, 192); g.fillStyle = '#fff'; g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * TWO_PI, r = 24 + hash2(i, 3, 2099) * 24;
        if (i === 0) g.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.closePath(); g.fill(); g.restore();
    }, true);
    // 弹孔贴花（锐利黑洞核心 + 浅色崩边尘圈 + 放射碎裂纹）
    S.hole = canvasTex(128, (g, s) => {
      g.clearRect(0, 0, s, s);
      let gr = g.createRadialGradient(64, 64, 0, 64, 64, 58);
      gr.addColorStop(0, 'rgba(6,5,4,1)');
      gr.addColorStop(0.16, 'rgba(12,10,8,0.98)');
      gr.addColorStop(0.24, 'rgba(62,54,46,0.82)');
      gr.addColorStop(0.34, 'rgba(135,122,108,0.42)');
      gr.addColorStop(0.56, 'rgba(54,46,38,0.28)');
      gr.addColorStop(1, 'rgba(40,34,28,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(64, 64, 58, 0, TWO_PI); g.fill();
      g.strokeStyle = 'rgba(18,14,10,0.78)'; g.lineWidth = 1.6;
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TWO_PI + (hash2(i, 1, 3001) - 0.5) * 0.45;
        let r = 10, x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
        g.beginPath(); g.moveTo(x, y);
        for (let k = 0; k < 4; k++) {
          r += 5 + hash2(i, k + 2, 3005) * 9;
          const aa = a + (hash2(i, k + 9, 3011) - 0.5) * 0.46;
          x = 64 + Math.cos(aa) * r; y = 64 + Math.sin(aa) * r; g.lineTo(x, y);
        }
        g.stroke();
      }
    }, true);
    S.blood = canvasTex(128, (g, s) => {
      g.clearRect(0, 0, s, s);
      for (let i = 0; i < 28; i++) {
        const r = i < 6 ? 10 + hash2(i, 1, 3101) * 18 : 2 + hash2(i, 1, 3101) * 5;
        const d = i < 6 ? hash2(i, 2, 3101) * 14 : 14 + hash2(i, 2, 3101) * 44;
        const a = hash2(i, 3, 3101) * TWO_PI;
        const cr = (86 + hash2(i, 4, 3101) * 42) | 0;
        const cg = (4 + hash2(i, 5, 3101) * 8) | 0;
        const cb = (4 + hash2(i, 6, 3101) * 6) | 0;
        const ca = (0.76 + hash2(i, 7, 3101) * 0.24).toFixed(3);
        g.fillStyle = `rgba(${cr},${cg},${cb},${ca})`;
        g.beginPath();
        g.ellipse(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, r, r * (0.58 + hash2(i, 8, 3101) * 0.42), a, 0, TWO_PI);
        g.fill();
      }
    }, true);
    S.scorch = canvasTex(128, (g, s) => {
      const id = g.createImageData(s, s);
      for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
        const r = Math.hypot(x - 64, y - 64) / 62, n = fbm(x / s, y / s, 6, 4, 77);
        const a = clamp((1 - r) * 1.55 * (0.55 + n * 0.85), 0, 1);
        const k = (y * s + x) * 4;
        const c = 14 + 10 * n;
        id.data[k] = c; id.data[k + 1] = c * 0.85; id.data[k + 2] = c * 0.72; id.data[k + 3] = a * 238;
      }
      g.putImageData(id, 0, 0);
    }, true);
    // 枪口焰正面与侧面（sRGB 正确编码后橙红过渡饱满通透）
    S.flash = canvasTex(128, (g) => {
      g.translate(64, 64);
      for (let i = 0; i < 10; i++) {
        g.save();
        g.rotate((i / 10) * TWO_PI + (hash2(i, 1, 3201) - 0.5) * 0.28);
        const L = 38 + hash2(i, 2, 3201) * 22;
        const gr = g.createLinearGradient(0, 0, L, 0);
        gr.addColorStop(0, 'rgba(255,254,238,1)');
        gr.addColorStop(0.42, 'rgba(255,195,92,0.72)');
        gr.addColorStop(1, 'rgba(255,105,22,0)');
        g.fillStyle = gr; g.beginPath(); g.moveTo(0, -5.5); g.lineTo(L, 0); g.lineTo(0, 5.5); g.closePath(); g.fill();
        g.restore();
      }
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, 32);
      gr.addColorStop(0, 'rgba(255,255,248,1)');
      gr.addColorStop(0.45, 'rgba(255,205,112,0.68)');
      gr.addColorStop(1, 'rgba(255,120,30,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(0, 0, 32, 0, TWO_PI); g.fill();
    }, true);
    S.flashSide = canvasTex(128, (g) => {
      const gr = g.createLinearGradient(0, 64, 128, 64);
      gr.addColorStop(0, 'rgba(255,255,242,1)');
      gr.addColorStop(0.32, 'rgba(255,205,105,0.78)');
      gr.addColorStop(0.72, 'rgba(255,135,38,0.28)');
      gr.addColorStop(1, 'rgba(255,95,18,0)');
      g.fillStyle = gr;
      g.beginPath(); g.moveTo(0, 64); g.bezierCurveTo(28, 28, 88, 48, 126, 64); g.bezierCurveTo(88, 80, 28, 100, 0, 64); g.fill();
      for (let i = 0; i < 6; i++) {
        g.beginPath();
        const y = 64 + (hash2(i, 1, 3251) - 0.5) * 32;
        g.moveTo(8, 64);
        g.quadraticCurveTo(58, y, 104 + hash2(i, 2, 3251) * 20, y + (hash2(i, 3, 3251) - 0.5) * 18);
        g.lineTo(8, 66); g.fill();
      }
    }, true);
    S.tracer = canvasTex(64, (g, s) => {
      const gr = g.createLinearGradient(0, 0, s, 0);
      gr.addColorStop(0, 'rgba(255,185,95,0)');
      gr.addColorStop(0.65, 'rgba(255,222,155,0.82)');
      gr.addColorStop(1, 'rgba(255,255,244,1)');
      g.fillStyle = gr; g.fillRect(0, 0, s, s);
      const v = g.getImageData(0, 0, s, s);
      for (let y = 0; y < s; y++) {
        const f = 1 - Math.abs(y - s / 2) / (s / 2);
        const fy = Math.pow(Math.max(0, f), 1.65);
        for (let x = 0; x < s; x++) v.data[(y * s + x) * 4 + 3] *= fy;
      }
      g.putImageData(v, 0, 0);
    }, true);
    // 棕榈叶
    S.leaf = canvasTex(256, (g, s) => {
      g.clearRect(0, 0, s, s);
      g.strokeStyle = '#5c6e2c'; g.lineWidth = 5; g.beginPath(); g.moveTo(128, 0); g.lineTo(128, 256); g.stroke();
      for (let i = 0; i < 46; i++) {
        const y = 6 + i * 5.35;
        const L = 118 * Math.sin(Math.PI * (0.14 + 0.86 * i / 46)) * (0.86 + hash2(i, 1, 3301) * 0.14);
        for (const sd of [-1, 1]) {
          const cr = (66 + hash2(i, sd + 4, 3305) * 30) | 0;
          const cg = (92 + hash2(i, sd + 8, 3305) * 32) | 0;
          const cb = (36 + hash2(i, sd + 12, 3305) * 14) | 0;
          g.strokeStyle = `rgb(${cr},${cg},${cb})`;
          g.lineWidth = 3.2; g.beginPath();
          g.moveTo(128, y); g.quadraticCurveTo(128 + sd * L * 0.5, y + 10, 128 + sd * L, y + 26); g.stroke();
        }
      }
    }, true);
    // 真实近战墙面刀痕贴花（锐利狭长劈痕 + 边缘削口反光，支持按挥砍角度旋转贴合）
    S.slashMark = canvasTex(128, (g, s) => {
      g.clearRect(0, 0, s, s);
      // 柔和表层擦痕晕影
      g.save();
      g.translate(64, 64);
      const halo = g.createLinearGradient(-56, 0, 56, 0);
      halo.addColorStop(0, 'rgba(32,28,24,0)');
      halo.addColorStop(0.25, 'rgba(32,28,24,0.46)');
      halo.addColorStop(0.5, 'rgba(18,16,14,0.72)');
      halo.addColorStop(0.75, 'rgba(32,28,24,0.46)');
      halo.addColorStop(1, 'rgba(32,28,24,0)');
      g.fillStyle = halo;
      g.beginPath();
      g.moveTo(-58, 0);
      g.quadraticCurveTo(0, -10.5, 58, 0);
      g.quadraticCurveTo(0, 10.5, -58, 0);
      g.closePath();
      g.fill();

      // 边缘微亮刮削反光棱
      const rim = g.createLinearGradient(-50, 0, 50, 0);
      rim.addColorStop(0, 'rgba(215,210,202,0)');
      rim.addColorStop(0.3, 'rgba(220,214,206,0.42)');
      rim.addColorStop(0.5, 'rgba(240,235,226,0.58)');
      rim.addColorStop(0.7, 'rgba(220,214,206,0.40)');
      rim.addColorStop(1, 'rgba(215,210,202,0)');
      g.strokeStyle = rim;
      g.lineWidth = 2.0;
      g.beginPath();
      g.moveTo(-48, -3.2);
      g.quadraticCurveTo(0, -6.2, 48, -2.6);
      g.stroke();

      // 中心深邃裂口主刀锋痕
      const core = g.createLinearGradient(-54, 0, 54, 0);
      core.addColorStop(0, 'rgba(6,5,5,0)');
      core.addColorStop(0.18, 'rgba(6,5,5,0.92)');
      core.addColorStop(0.5, 'rgba(2,2,2,0.98)');
      core.addColorStop(0.82, 'rgba(6,5,5,0.90)');
      core.addColorStop(1, 'rgba(6,5,5,0)');
      g.fillStyle = core;
      g.beginPath();
      g.moveTo(-54, 0);
      g.quadraticCurveTo(0, -4.4, 54, 0);
      g.quadraticCurveTo(0, 4.4, -54, 0);
      g.closePath();
      g.fill();

      // 几道伴随细微崩口划丝
      g.strokeStyle = 'rgba(18,16,14,0.65)';
      g.lineWidth = 1.1;
      for (let i = 0; i < 6; i++) {
        const sx = -32 + i * 13 + (hash2(i, 1, 3411) - 0.5) * 6;
        const sy = (hash2(i, 2, 3411) - 0.5) * 5;
        const ex = sx + (hash2(i, 3, 3411) - 0.5) * 14;
        const ey = sy + (sy >= 0 ? 1 : -1) * (4 + hash2(i, 4, 3411) * 7);
        g.beginPath(); g.moveTo(sx, sy); g.lineTo(ex, ey); g.stroke();
      }
      g.restore();
    }, true);

    // 第一人称挥砍破风弧光贴图（新月形柔和渐变，四边全透明零裁剪感）
    S.slashArc = canvasTex(128, (g, s) => {
      g.clearRect(0, 0, s, s);
      const id = g.createImageData(s, s);
      for (let y = 0; y < s; y++) {
        const v = y / (s - 1); // 0=前刃缘, 1=后拖尾
        for (let x = 0; x < s; x++) {
          const u = x / (s - 1); // 0..1 沿挥砍弧长度
          // 沿弧长两头自然尖收，中后段略饱满模拟挥刀加速感
          const along = Math.sin(Math.PI * Math.pow(u, 0.85));
          const lenMask = smoothstep(0.02, 0.22, u) * smoothstep(0.02, 0.26, 1 - u);
          // 垂向：靠近刃锋(v≈0.18)最锐利，向后(v->1)平滑拉出柔雾风拖
          const lead = Math.exp(-Math.pow((v - 0.16) / 0.11, 2));
          const wake = v > 0.16 ? Math.exp(-Math.pow((v - 0.16) / 0.44, 1.6)) * 0.58 : 0;
          const edgeFade = smoothstep(0.0, 0.10, v) * smoothstep(0.0, 0.22, 1 - v);
          const streak = 0.84 + 0.16 * Math.sin(v * 34 + u * 6);
          const alpha = clamp((lead + wake) * along * lenMask * edgeFade * streak, 0, 1);
          const k = (y * s + x) * 4;
          const core = clamp(lead * 1.15, 0, 1);
          id.data[k] = Math.round(lerp(185, 255, core));
          id.data[k + 1] = Math.round(lerp(215, 255, core));
          id.data[k + 2] = Math.round(lerp(245, 255, core));
          id.data[k + 3] = Math.round(alpha * 255);
        }
      }
      g.putImageData(id, 0, 0);
    }, true);

    // A / B 包点喷漆
    S.siteA = paintLetter('A'); S.siteB = paintLetter('B');
    return S;
  }
  function paintLetter(ch) {
    return canvasTex(256, (g, s) => {
      g.clearRect(0, 0, s, s);
      // 喷漆微雾底晕
      const glow = g.createRadialGradient(128, 138, 30, 128, 138, 124);
      glow.addColorStop(0, 'rgba(185,28,20,0.16)');
      glow.addColorStop(1, 'rgba(185,28,20,0)');
      g.fillStyle = glow; g.fillRect(0, 0, s, s);
      g.font = 'bold 208px "Inter", "Noto Sans SC", system-ui, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = 'rgba(196,30,20,0.94)'; g.fillText(ch, 128, 140);
      g.strokeStyle = 'rgba(196,30,20,0.88)'; g.lineWidth = 10;
      g.beginPath(); g.arc(128, 138, 112, 0, TWO_PI); g.stroke();
      // 确定性墙面剥蚀孔隙，呈现真实 CS2 喷漆风化质感
      const id = g.getImageData(0, 0, s, s);
      const seed = ch.charCodeAt(0) * 97;
      for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
        const k = (y * s + x) * 4;
        if (id.data[k + 3] === 0) continue;
        const w = vnoise(x / s * 48, y / s * 48, 48, seed);
        if (w < 0.24) id.data[k + 3] *= 0.42;
      }
      g.putImageData(id, 0, 0);
    }, true);
  }

  const COMMON_KEYS = ['beam', 'crate', 'metal', 'concrete'];
  const MAP_TEXTURE_KEYS = {
    dust:   [...COMMON_KEYS, 'sand', 'sandstone', 'plaster', 'tile', 'door', 'trim', 'sackcloth', 'rock'],
    frost:  [...COMMON_KEYS, 'snow', 'ice'],
    harbor: [...COMMON_KEYS, 'asphalt', 'sackcloth', 'rock', 'water'],
    mars:   [...COMMON_KEYS, 'mars_sand', 'mars_rock', 'mars_panel'],
    ship:   [...COMMON_KEYS, 'ship_deck', 'water'],
  };

  const _sets = Object.create(null);
  const PBR_CACHE_DB = 'sandstorm-pbr-cache-v1';
  const PBR_CACHE_STORE = 'textures';
  const PBR_CACHE_VER = 'v4';
  let _cacheDbPromise = null;

  function openPbrCacheDb() {
    if (_cacheDbPromise) return _cacheDbPromise;
    if (typeof indexedDB === 'undefined') {
      _cacheDbPromise = Promise.resolve(null);
      return _cacheDbPromise;
    }
    _cacheDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(PBR_CACHE_DB, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(PBR_CACHE_STORE)) {
            db.createObjectStore(PBR_CACHE_STORE, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return _cacheDbPromise;
  }

  function makeCanvasTexFromPixels(pixels, size, srgb) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), size, size), 0, 0);
    return configureTex(new THREE.CanvasTexture(c), srgb, true);
  }

  async function readCachedSet(key) {
    const db = await openPbrCacheDb();
    if (!db) return null;
    const cacheKey = `${PBR_CACHE_VER}:${SIZE}:${key}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(PBR_CACHE_STORE, 'readonly');
        const req = tx.objectStore(PBR_CACHE_STORE).get(cacheKey);
        req.onsuccess = () => {
          const rec = req.result;
          if (!rec || rec.size !== SIZE || !rec.alb || !rec.nrm) return resolve(null);
          resolve({
            map: makeCanvasTexFromPixels(rec.alb, SIZE, true),
            normalMap: makeCanvasTexFromPixels(rec.nrm, SIZE, false),
            roughnessMap: rec.rgh ? makeCanvasTexFromPixels(rec.rgh, SIZE, false) : null,
          });
        };
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  function writeCachedSetAsync(key, raw) {
    if (!raw || !raw.alb || !raw.nrm) return;
    const size = raw.size || SIZE;
    const rec = { id: `${PBR_CACHE_VER}:${size}:${key}`, size, alb: raw.alb, nrm: raw.nrm, rgh: raw.rgh || null };
    openPbrCacheDb().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(PBR_CACHE_STORE, 'readwrite');
        tx.objectStore(PBR_CACHE_STORE).put(rec);
      } catch (e) { /* Ignore IDB quota/privacy errors */ }
    });
  }

  function ensureSet(k) {
    if (_sets[k]) return _sets[k];
    if (!DEF[k]) return undefined;
    const [ns, fn] = DEF[k];
    const raw = {};
    _sets[k] = generate(SIZE, fn, ns * SIZE / 512, { outRaw: raw });
    writeCachedSetAsync(k, raw);
    return _sets[k];
  }

  async function ensureSetAsync(k) {
    if (_sets[k]) return _sets[k];
    if (!DEF[k]) return undefined;
    const cached = await readCachedSet(k);
    if (cached) {
      _sets[k] = cached;
      return cached;
    }
    return ensureSet(k);
  }

  const lazySets = typeof Proxy !== 'undefined'
    ? new Proxy(_sets, {
        get(target, prop) {
          if (typeof prop === 'string' && !(prop in target) && DEF[prop]) {
            return ensureSet(prop);
          }
          return target[prop];
        },
      })
    : _sets;

  function applyAnisoToSet(set, a) {
    if (!set) return;
    if (set.map) set.map.anisotropy = a;
    if (set.normalMap) set.normalMap.anisotropy = a;
    if (set.roughnessMap) set.roughnessMap.anisotropy = a;
  }

  const api = {
    sets: lazySets, sprites: null, camo: {},
    ensure: ensureSet,
    async ensureForMap(mapId, progress) {
      const list = MAP_TEXTURE_KEYS[mapId] || Object.keys(DEF);
      const missing = list.filter((k) => DEF[k] && !_sets[k]);
      for (let i = 0; i < missing.length; i++) {
        const k = missing[i];
        progress && progress(i / Math.max(1, missing.length), '加载材质 · ' + k);
        await new Promise((r) => setTimeout(r, 0));
        await ensureSetAsync(k);
      }
    },
    async init(quality, progress, initialMapId) {
      SIZE = quality === 'low' ? 256 : 512;
      // 高/极致画质启用 16× 各向异性（Three.js 自动钳制到硬件 getMaxAnisotropy()）
      anisotropy = quality === 'low' ? 2 : quality === 'medium' ? 4 : 16;
      const keys = (initialMapId && MAP_TEXTURE_KEYS[initialMapId]) || Object.keys(DEF);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        progress && progress(i / (keys.length + 4), '加载材质 · ' + k);
        await new Promise((r) => setTimeout(r, 0));
        await ensureSetAsync(k);
      }
      progress && progress((keys.length + 1) / (keys.length + 4), '生成角色与武器材质');
      await new Promise((r) => setTimeout(r, 0));
      this.camo.ct = camo('ct'); this.camo.t = camo('t'); this.camo.dark = camo('dark');
      this.gun = {
        metal: gunTex('metal'),
        poly: gunTex('poly'),
        wood: gunTex('wood'),
        grip: gunTex('grip'),
      };
      progress && progress((keys.length + 2) / (keys.length + 4), '生成特效贴图');
      await new Promise((r) => setTimeout(r, 0));
      this.sprites = sprites();
    },
    setAnisotropy(a) {
      anisotropy = Math.max(1, a | 0);
      for (const k in _sets) applyAnisoToSet(_sets[k], anisotropy);
      for (const k in api.camo) applyAnisoToSet(api.camo[k], anisotropy);
      if (api.gun) for (const k in api.gun) applyAnisoToSet(api.gun[k], anisotropy);
      if (api.sprites) for (const k in api.sprites) if (api.sprites[k]) api.sprites[k].anisotropy = anisotropy;
    },
    get aniso() { return anisotropy; },
    makeSprites: sprites,
    hash2, vnoise, fbm,
  };
  return api;
})();
