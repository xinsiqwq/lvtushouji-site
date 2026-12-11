'use strict';
// ======================================================================
//  skins.js —— PBR 武器皮肤系统（12 款高辨识度涂装：9 款经典 + 3 款火星/星际科幻）
//             即时程序化高保真回退 + 异步渐进升级 Google Flow 512px WebP PBR 贴图
//             严格兼容同源 CSP，索引 0..8 保持完全不变以兼容 64Hz 联机与云端档案
// ======================================================================
const Skins = (() => {
  const LIST = [
    {
      id: 'default', name: '原厂战术', en: 'Factory Standard', rarity: 'common', rarityLabel: '原厂',
      color: '#8f8a80', swatch: 'linear-gradient(135deg, #2e3136 0%, #5c5850 60%, #8a643c 100%)',
    },
    {
      id: 'asiimov', name: '二西莫夫', en: 'Asiimov', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#ff6f1e', swatch: 'linear-gradient(135deg, #f3f5f8 0%, #f3f5f8 46%, #ff6b1a 46%, #ff6b1a 74%, #1e2229 74%)',
    },
    {
      id: 'fade', name: '渐变之色', en: 'Fade', rarity: 'mythic', rarityLabel: '违禁',
      color: '#ff529c', swatch: 'linear-gradient(135deg, #6b38f5 0%, #e43f94 52%, #ffd24d 100%)',
    },
    {
      id: 'dragon', name: '炽焰龙纹', en: 'Dragon Lore', rarity: 'mythic', rarityLabel: '纪念',
      color: '#ff962e', swatch: 'linear-gradient(135deg, #2c1e0e 0%, #c87b1e 50%, #ff4518 100%)',
    },
    {
      id: 'doppler', name: '多普勒蓝宝石', en: 'Doppler Sapphire', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#3488ff', swatch: 'linear-gradient(135deg, #061840 0%, #1454d8 52%, #44b8ff 100%)',
    },
    {
      id: 'printstream', name: '印花集', en: 'Printstream', rarity: 'epic', rarityLabel: '保密',
      color: '#e8eef8', swatch: 'linear-gradient(135deg, #f4f6fa 0%, #dce4f4 55%, #1b1d22 55%)',
    },
    {
      id: 'cyber', name: '赛博霓虹', en: 'Cyber Neon', rarity: 'epic', rarityLabel: '保密',
      color: '#19e8ff', swatch: 'linear-gradient(135deg, #0d121d 0%, #19e8ff 50%, #ff2eb3 100%)',
    },
    {
      id: 'arctic', name: '极地雪迷彩', en: 'Arctic Frost', rarity: 'rare', rarityLabel: '受限',
      color: '#8ec5ff', swatch: 'linear-gradient(135deg, #eef4fb 0%, #a4bfd8 52%, #405872 100%)',
    },
    {
      id: 'gold', name: '鎏金纪念', en: 'Souvenir Gold', rarity: 'mythic', rarityLabel: '纪念',
      color: '#f2c34d', swatch: 'linear-gradient(135deg, #8b6010 0%, #f5c954 48%, #fff1a8 100%)',
    },
    {
      id: 'mars_forge', name: '火星陨铁', en: 'Mars Forge', rarity: 'mythic', rarityLabel: '违禁',
      color: '#ff4c24', swatch: 'linear-gradient(135deg, #161318 0%, #3a1814 45%, #ff4c24 78%, #ffb238 100%)',
    },
    {
      id: 'nebula_carbon', name: '星云锻造碳', en: 'Nebula Carbon', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#7c6bff', swatch: 'linear-gradient(135deg, #0e1017 0%, #30245e 42%, #7c6bff 72%, #2ae6ff 100%)',
    },
    {
      id: 'orbital_white', name: '轨道钛合金', en: 'Orbital Titanium', rarity: 'epic', rarityLabel: '保密',
      color: '#6ce4ff', swatch: 'linear-gradient(135deg, #f2f6fb 0%, #cfd8e4 46%, #4a5568 74%, #6ce4ff 100%)',
    },
  ];
  const BY_ID = Object.fromEntries(LIST.map((s) => [s.id, s]));
  const MAT_CACHE = {};
  const UPGRADE_LISTENERS = new Set();
  const EMISSIVE_FLOW_SKINS = new Set(['cyber', 'mars_forge', 'orbital_white']);

  function getAniso() {
    if (typeof Tex !== 'undefined') {
      if (typeof Tex.aniso === 'number' && Tex.aniso > 0) return Tex.aniso;
      const gm = Tex.gun && Tex.gun.metal;
      if (gm && gm.map && gm.map.anisotropy) return gm.map.anisotropy;
    }
    return 8;
  }

  function hash2(x, y, s) {
    if (typeof Tex !== 'undefined' && typeof Tex.hash2 === 'function') return Tex.hash2(x, y, s);
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function configTex(t, srgb) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = getAniso();
    t.encoding = srgb ? THREE.sRGBEncoding : THREE.LinearEncoding;
    return t;
  }

  function mkTex(size, draw, srgb = true) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    draw(g, size, c);
    return configTex(new THREE.CanvasTexture(c), srgb);
  }

  // 灰度高度画布 -> 3×3 Sobel 切线空间法线贴图（严格 THREE.LinearEncoding，零 sRGB 畸变）
  function mkNormalFromHeight(size, drawHeight, strength = 2.0, microGrain = 0.04) {
    const hc = document.createElement('canvas');
    hc.width = hc.height = size;
    const hg = hc.getContext('2d');
    hg.fillStyle = '#808080';
    hg.fillRect(0, 0, size, size);
    drawHeight(hg, size);
    const src = hg.getImageData(0, 0, size, size).data;
    const n = size * size;
    const hgt = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let h = src[i * 4] / 255;
      if (microGrain > 0) {
        const x = i % size, y = (i / size) | 0;
        h += (hash2(x, y, 913) - 0.5) * microGrain;
      }
      hgt[i] = h;
    }
    const out = new Uint8ClampedArray(n * 4);
    const ns = strength * 0.25;
    for (let y = 0; y < size; y++) {
      const ym = ((y - 1 + size) % size) * size, yp = ((y + 1) % size) * size, yc = y * size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) % size, xp = (x + 1) % size;
        const hx = ((hgt[ym + xp] + 2 * hgt[yc + xp] + hgt[yp + xp]) - (hgt[ym + xm] + 2 * hgt[yc + xm] + hgt[yp + xm])) * ns;
        const hy = ((hgt[yp + xm] + 2 * hgt[yp + x] + hgt[yp + xp]) - (hgt[ym + xm] + 2 * hgt[ym + x] + hgt[ym + xp])) * ns;
        const invL = 1 / Math.sqrt(hx * hx + hy * hy + 1);
        const k = (yc + x) * 4;
        out[k] = (-hx * invL * 0.5 + 0.5) * 255;
        out[k + 1] = (hy * invL * 0.5 + 0.5) * 255;
        out[k + 2] = (invL * 0.5 + 0.5) * 255;
        out[k + 3] = 255;
      }
    }
    const nc = document.createElement('canvas');
    nc.width = nc.height = size;
    nc.getContext('2d').putImageData(new ImageData(out, size, size), 0, 0);
    return configTex(new THREE.CanvasTexture(nc), false);
  }

  // 在 2D 画布上撒入周期确定性微金属亮片（提升 CS2 金属/阳极氧化漆面细腻度）
  function drawMicroFlakes(g, s, count, seed, alphaMax, color = '255,255,255') {
    for (let i = 0; i < count; i++) {
      const fx = hash2(i, 1, seed) * s;
      const fy = hash2(i, 2, seed) * s;
      const r = 0.6 + hash2(i, 3, seed) * 1.1;
      const a = (0.04 + hash2(i, 4, seed) * alphaMax).toFixed(3);
      g.fillStyle = `rgba(${color},${a})`;
      g.fillRect(fx, fy, r, r);
    }
  }

  // 通用灰色粗糙度值（0..1 -> rgb 字符串，写入 LinearEncoding 粗糙度贴图）
  const rCol = (v) => {
    const c = Math.max(10, Math.min(255, Math.round(v * 255)));
    return `rgb(${c},${c},${c})`;
  };

  function buildTextures(id) {
    // 中高画质使用 512×512 锐利涂装分辨率，低画质降为 256×256
    const S = getAniso() <= 2 ? 256 : 512;
    const NS = 256; // 雕刻法线贴图保持 256×256，兼顾精度与瞬时构建速度

    // -------------------- 1. 二西莫夫 (Asiimov) --------------------
    if (id === 'asiimov') {
      const drawLayout = (g, s, mode) => {
        const k = s / 256;
        // 陶瓷哑白基底
        g.fillStyle = mode === 'alb' ? '#eef1f5' : mode === 'rgh' ? rCol(0.38) : '#8c8c8c';
        g.fillRect(0, 0, s, s);
        if (mode === 'alb') {
          // 细腻工业灰白纹理层次
          const wg = g.createLinearGradient(0, 0, 0, s);
          wg.addColorStop(0, 'rgba(255,255,255,0.14)');
          wg.addColorStop(0.5, 'rgba(210,218,228,0.10)');
          wg.addColorStop(1, 'rgba(255,255,255,0.14)');
          g.fillStyle = wg; g.fillRect(0, 0, s, s);
        }
        // 安全橙色科幻几何条块（无缝左右衔接，缎面光泽）
        if (mode === 'alb') {
          const og = g.createLinearGradient(0, 0, s, 0);
          og.addColorStop(0, '#ff6412'); og.addColorStop(0.5, '#ff7d26'); og.addColorStop(1, '#ff6412');
          g.fillStyle = og;
        } else {
          g.fillStyle = mode === 'rgh' ? rCol(0.26) : '#9a9a9a';
        }
        g.beginPath();
        g.moveTo(0, 22 * k); g.lineTo(148 * k, 22 * k); g.lineTo(106 * k, 96 * k); g.lineTo(0, 96 * k);
        g.closePath(); g.fill();
        g.beginPath();
        g.moveTo(164 * k, 128 * k); g.lineTo(s, 128 * k); g.lineTo(s, 198 * k); g.lineTo(124 * k, 198 * k);
        g.closePath(); g.fill();
        // 顶部/底部细橙引导线
        g.fillRect(0, 8 * k, s, 4 * k);
        // 战术哑黑斜楔与下护板
        g.fillStyle = mode === 'alb' ? '#16191f' : mode === 'rgh' ? rCol(0.62) : '#727272';
        g.beginPath();
        g.moveTo(156 * k, 22 * k); g.lineTo(226 * k, 22 * k); g.lineTo(184 * k, 96 * k); g.lineTo(114 * k, 96 * k);
        g.closePath(); g.fill();
        g.fillRect(0, 210 * k, s, 46 * k);
        // 中部细黑几何斜切条与刻度
        g.beginPath();
        g.moveTo(28 * k, 128 * k); g.lineTo(96 * k, 128 * k); g.lineTo(78 * k, 154 * k); g.lineTo(10 * k, 154 * k);
        g.closePath(); g.fill();
        // 科幻技术标线与面板刻线
        g.strokeStyle = mode === 'alb' ? 'rgba(20,24,30,0.42)' : mode === 'rgh' ? rCol(0.84) : '#282828';
        g.lineWidth = 2.4 * k;
        g.beginPath();
        g.moveTo(0, 112 * k); g.lineTo(s, 112 * k);
        g.moveTo(0, 208 * k); g.lineTo(s, 208 * k);
        g.moveTo(152 * k, 22 * k); g.lineTo(110 * k, 96 * k);
        g.stroke();
        if (mode === 'alb') {
          // 经典 Asiimov 科幻斜纹刻度与十字准星标
          g.fillStyle = '#ff6a18';
          for (let i = 0; i < 6; i++) {
            const tx = (16 + i * 12) * k;
            g.beginPath();
            g.moveTo(tx, 224 * k); g.lineTo(tx + 5 * k, 224 * k); g.lineTo(tx + 1 * k, 240 * k); g.lineTo(tx - 4 * k, 240 * k);
            g.closePath(); g.fill();
          }
          g.strokeStyle = '#181b21'; g.lineWidth = 2.2 * k;
          const cx = 218 * k, cy = 162 * k;
          g.beginPath();
          g.moveTo(cx - 8 * k, cy); g.lineTo(cx + 8 * k, cy);
          g.moveTo(cx, cy - 8 * k); g.lineTo(cx, cy + 8 * k);
          g.stroke();
          drawMicroFlakes(g, s, 260, 4101, 0.14);
        }
        // 沉头螺钉微凹点
        for (const [rx, ry] of [[24, 178], [236, 56], [194, 232]]) {
          g.fillStyle = mode === 'alb' ? '#3a3f48' : mode === 'rgh' ? rCol(0.32) : '#383838';
          g.beginPath(); g.arc(rx * k, ry * k, 3.2 * k, 0, Math.PI * 2); g.fill();
        }
      };
      const map = mkTex(S, (g, s) => drawLayout(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawLayout(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawLayout(g, s, 'hgt'), 2.2, 0.03);
      return { map, roughnessMap, normalMap, normalScale: 0.34, accentColor: 0x1a1d24, metal: 0.24, rough: 1.0, bladeRough: 0.56, env: 1.08 };
    }

    // -------------------- 2. 渐变之色 (Fade) --------------------
    if (id === 'fade') {
      const map = mkTex(S, (g, s) => {
        const gr = g.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0.00, '#4c22e8');
        gr.addColorStop(0.22, '#9e22c8');
        gr.addColorStop(0.44, '#e62486');
        gr.addColorStop(0.66, '#ff6e2e');
        gr.addColorStop(0.84, '#ffda48');
        gr.addColorStop(1.00, '#4c22e8');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
        // 细腻阳极氧化金属拉丝与高频金属闪粉
        const step = Math.max(2, s / 128);
        for (let y = 0; y < s; y += step) {
          const a = (0.03 + hash2(0, y, 4201) * 0.055).toFixed(3);
          g.fillStyle = (y & 2) ? `rgba(255,255,255,${a})` : `rgba(18,8,34,${a})`;
          g.fillRect(0, y, s, 1);
        }
        drawMicroFlakes(g, s, 900, 4211, 0.22);
      }, true);
      const roughnessMap = mkTex(S, (g, s) => {
        g.fillStyle = rCol(0.18); g.fillRect(0, 0, s, s);
        const step = Math.max(2, s / 128);
        for (let y = 0; y < s; y += step) {
          g.fillStyle = rCol(0.14 + hash2(1, y, 4221) * 0.09);
          g.fillRect(0, y, s, step * 0.6);
        }
        drawMicroFlakes(g, s, 700, 4231, 0.35, '24,24,24');
      }, false);
      return { map, roughnessMap, normalScale: 0.22, accentColor: 0x452072, metal: 0.94, rough: 1.0, bladeRough: 0.72, env: 1.48 };
    }

    // -------------------- 3. 炽焰龙纹 (Dragon Lore) --------------------
    if (id === 'dragon') {
      const drawDragon = (g, s, mode) => {
        const k = s / 256;
        // 周期性垂直古金底色渐变（y=0 与 y=s 严格无缝衔接）
        if (mode === 'alb') {
          const gr = g.createLinearGradient(0, 0, 0, s);
          gr.addColorStop(0.00, '#b38126');
          gr.addColorStop(0.32, '#dfae48');
          gr.addColorStop(0.68, '#7a4d14');
          gr.addColorStop(1.00, '#b38126');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.28); g.fillRect(0, 0, s, s);
        } else if (mode === 'hgt') {
          g.fillStyle = '#787878'; g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        }

        // 严格整除交错浮雕龙鳞网格（16 偶数行确保四向无缝平铺）
        if (mode !== 'emi') {
          const sw = 32 * k, sh = 16 * k, cols = Math.round(s / sw), rows = Math.round(s / sh);
          for (let row = -1; row <= rows + 1; row++) {
            const shift = ((row % 2) + 2) % 2 ? sw * 0.5 : 0;
            const cy = row * sh;
            for (let col = -1; col <= cols + 1; col++) {
              const cx = col * sw + shift;
              if (mode === 'alb') {
                g.strokeStyle = 'rgba(42,18,6,0.52)'; g.lineWidth = 2.4 * k;
                g.beginPath(); g.arc(cx, cy, sw * 0.49, 0, Math.PI); g.stroke();
                g.strokeStyle = 'rgba(255,232,148,0.34)'; g.lineWidth = 1.2 * k;
                g.beginPath(); g.arc(cx, cy - 1.2 * k, sw * 0.41, 0.15, Math.PI - 0.15); g.stroke();
              } else if (mode === 'rgh') {
                g.strokeStyle = rCol(0.60); g.lineWidth = 2.6 * k;
                g.beginPath(); g.arc(cx, cy, sw * 0.49, 0, Math.PI); g.stroke();
                g.strokeStyle = rCol(0.18); g.lineWidth = 1.6 * k;
                g.beginPath(); g.arc(cx, cy - 1.5 * k, sw * 0.36, 0.2, Math.PI - 0.2); g.stroke();
              } else {
                g.strokeStyle = '#323232'; g.lineWidth = 2.6 * k;
                g.beginPath(); g.arc(cx, cy, sw * 0.49, 0, Math.PI); g.stroke();
                g.strokeStyle = '#b4b4b4'; g.lineWidth = 2.0 * k;
                g.beginPath(); g.arc(cx, cy - 1.6 * k, sw * 0.38, 0.18, Math.PI - 0.18); g.stroke();
              }
            }
          }
        }

        // 顶部/底部凯尔特暗金编织饰带（严格周期平铺）
        if (mode !== 'emi') {
          const bandY = [10 * k, s - 10 * k];
          for (const by of bandY) {
            g.strokeStyle = mode === 'alb' ? 'rgba(62,30,8,0.55)' : mode === 'rgh' ? rCol(0.52) : '#404040';
            g.lineWidth = 4 * k;
            g.beginPath(); g.moveTo(0, by); g.lineTo(s, by); g.stroke();
            g.strokeStyle = mode === 'alb' ? '#f5cf6e' : mode === 'rgh' ? rCol(0.20) : '#c8c8c8';
            g.lineWidth = 1.6 * k;
            g.beginPath();
            for (let x = 0; x <= s; x += 8 * k) {
              const wy = by + Math.sin((x / s) * Math.PI * 16) * 4.5 * k;
              if (x === 0) g.moveTo(x, wy); else g.lineTo(x, wy);
            }
            g.stroke();
          }
        }

        // 左右无缝衔接的烈焰龙纹飘带（三周期绘制消除边界截断）
        const drawFlameRibbon = (ox) => {
          g.beginPath();
          g.moveTo(ox + 0, 148 * k);
          g.bezierCurveTo(ox + 56 * k, 96 * k, ox + 104 * k, 102 * k, ox + 144 * k, 128 * k);
          g.bezierCurveTo(ox + 188 * k, 154 * k, ox + 216 * k, 174 * k, ox + s, 148 * k);
          g.lineTo(ox + s, 184 * k);
          g.bezierCurveTo(ox + 210 * k, 206 * k, ox + 174 * k, 182 * k, ox + 132 * k, 160 * k);
          g.bezierCurveTo(ox + 92 * k, 140 * k, ox + 50 * k, 148 * k, ox + 0, 184 * k);
          g.closePath();
          if (mode === 'alb') {
            const fg = g.createLinearGradient(0, 100 * k, 0, 204 * k);
            fg.addColorStop(0, '#ff6818'); fg.addColorStop(0.5, '#d92810'); fg.addColorStop(1, '#981408');
            g.fillStyle = fg; g.fill();
            g.strokeStyle = '#ffe074'; g.lineWidth = 3.2 * k; g.stroke();
          } else if (mode === 'rgh') {
            g.fillStyle = rCol(0.22); g.fill();
            g.strokeStyle = rCol(0.14); g.lineWidth = 3.2 * k; g.stroke();
          } else if (mode === 'hgt') {
            g.fillStyle = '#c4c4c4'; g.fill();
            g.strokeStyle = '#ececec'; g.lineWidth = 3.0 * k; g.stroke();
          } else {
            // 仅焰心微弱炽热自发光（不泛白枪身金鳞）
            g.fillStyle = '#5c1404'; g.fill();
            g.strokeStyle = '#ff8c24'; g.lineWidth = 2.6 * k; g.stroke();
          }
          // 次级金红龙焰舌
          g.beginPath();
          g.moveTo(ox + 34 * k, 124 * k);
          g.quadraticCurveTo(ox + 84 * k, 68 * k, ox + 130 * k, 94 * k);
          g.quadraticCurveTo(ox + 88 * k, 108 * k, ox + 62 * k, 136 * k);
          g.closePath();
          if (mode === 'alb') {
            g.fillStyle = '#ff6b1c'; g.fill();
            g.strokeStyle = '#ffea94'; g.lineWidth = 2.2 * k; g.stroke();
          } else if (mode === 'rgh') {
            g.fillStyle = rCol(0.19); g.fill();
          } else if (mode === 'hgt') {
            g.fillStyle = '#d4d4d4'; g.fill();
          } else {
            g.fillStyle = '#c83c0c'; g.fill();
            g.strokeStyle = '#ffd058'; g.lineWidth = 2.0 * k; g.stroke();
          }
        };
        for (let ox = -s; ox <= s; ox += s) drawFlameRibbon(ox);
        if (mode === 'alb') drawMicroFlakes(g, s, 500, 4301, 0.18, '255,235,160');
      };
      const map = mkTex(S, (g, s) => drawDragon(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawDragon(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawDragon(g, s, 'hgt'), 2.6, 0.03);
      const emissiveMap = mkTex(S, (g, s) => drawDragon(g, s, 'emi'), true);
      return {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.36, accentColor: 0x3b210c, metal: 0.68, rough: 1.0, bladeRough: 0.68,
        emissive: 0xffffff, emissiveIntensity: 1.15, env: 1.35,
      };
    }

    // -------------------- 4. 多普勒蓝宝石 (Doppler Sapphire) --------------------
    if (id === 'doppler') {
      const drawDoppler = (g, s, isRough) => {
        const k = s / 256;
        if (!isRough) {
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.00, '#041236');
          gr.addColorStop(0.28, '#0c3ec8');
          gr.addColorStop(0.55, '#2694ff');
          gr.addColorStop(0.76, '#62dcff');
          gr.addColorStop(1.00, '#041236');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = rCol(0.14); g.fillRect(0, 0, s, s);
        }
        const bands = 18, step = s / bands;
        for (let i = -2; i <= bands + 2; i++) {
          const odd = (i & 1) === 1;
          if (!isRough) {
            g.strokeStyle = odd ? 'rgba(135,230,255,0.26)' : 'rgba(3,12,42,0.42)';
          } else {
            g.strokeStyle = odd ? rCol(0.09) : rCol(0.22);
          }
          g.lineWidth = (7 + (((i % 4) + 4) % 4) * 2.8) * k;
          g.beginPath();
          const y0 = i * step;
          for (let x = 0; x <= s; x += 6 * k) {
            const ph = (x / s) * Math.PI * 2;
            const y = y0 + (Math.sin(ph + i * 0.65) * 16 + Math.cos(ph * 2 - i * 0.4) * 6 + Math.sin(ph * 3 + i * 1.1) * 3) * k;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
        if (!isRough) drawMicroFlakes(g, s, 1100, 4401, 0.28, '185,240,255');
        else drawMicroFlakes(g, s, 700, 4401, 0.30, '18,18,18');
      };
      const map = mkTex(S, (g, s) => drawDoppler(g, s, false), true);
      const roughnessMap = mkTex(S, (g, s) => drawDoppler(g, s, true), false);
      return { map, roughnessMap, normalScale: 0.20, accentColor: 0x09246c, metal: 0.95, rough: 1.0, bladeRough: 0.74, env: 1.58 };
    }

    // -------------------- 5. 印花集 (Printstream) --------------------
    if (id === 'printstream') {
      const drawPrint = (g, s, mode) => {
        const k = s / 256;
        // 珍珠烤漆白上部（带极柔和虹彩珠光带）
        if (mode === 'alb') {
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.00, '#f6f8fc');
          gr.addColorStop(0.30, '#e8f1fb');
          gr.addColorStop(0.55, '#f6ebf8');
          gr.addColorStop(0.80, '#e6effa');
          gr.addColorStop(1.00, '#f6f8fc');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
          // 柔和珠光虹彩装饰条
          const ir = g.createLinearGradient(0, 0, s, 0);
          ir.addColorStop(0.0, 'rgba(95,210,255,0.22)');
          ir.addColorStop(0.5, 'rgba(235,140,255,0.22)');
          ir.addColorStop(1.0, 'rgba(95,210,255,0.22)');
          g.fillStyle = ir; g.fillRect(0, 96 * k, s, 10 * k);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.18); g.fillRect(0, 0, s, s);
        } else if (mode === 'hgt') {
          g.fillStyle = '#909090'; g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        }

        // 哑光曜石黑下护板（强烈亮白 vs 哑黑质感反差）
        if (mode !== 'emi') {
          g.fillStyle = mode === 'alb' ? '#14161b' : mode === 'rgh' ? rCol(0.70) : '#6c6c6c';
          g.fillRect(0, 186 * k, s, 70 * k);
          // 面板分界凹槽
          g.strokeStyle = mode === 'alb' ? 'rgba(20,24,30,0.32)' : mode === 'rgh' ? rCol(0.82) : '#282828';
          g.lineWidth = 2.2 * k;
          g.beginPath();
          g.moveTo(0, 186 * k); g.lineTo(s, 186 * k);
          g.moveTo(0, 110 * k); g.lineTo(s, 110 * k);
          g.stroke();
        }

        // 标志性 X X 几何准星符号 + 斜线散热栅 + 极简条码
        if (mode === 'alb') {
          g.strokeStyle = '#14161b'; g.lineWidth = 4.2 * k;
          for (const [cx, cy] of [[56, 56], [192, 144]]) {
            g.beginPath();
            g.moveTo((cx - 13) * k, (cy - 13) * k); g.lineTo((cx + 13) * k, (cy + 13) * k);
            g.moveTo((cx + 13) * k, (cy - 13) * k); g.lineTo((cx - 13) * k, (cy + 13) * k);
            g.stroke();
          }
          // 白色下栏极简 X 与几何圆点
          g.strokeStyle = '#eef2fa'; g.lineWidth = 2.8 * k;
          g.beginPath();
          g.moveTo(212 * k, 212 * k); g.lineTo(228 * k, 228 * k);
          g.moveTo(228 * k, 212 * k); g.lineTo(212 * k, 228 * k);
          g.stroke();
          g.fillStyle = '#14161b';
          for (let i = 0; i < 8; i++) {
            const bx = (132 + i * 11) * k;
            g.beginPath();
            g.moveTo(bx, 38 * k); g.lineTo(bx + 5 * k, 38 * k); g.lineTo(bx - 3 * k, 68 * k); g.lineTo(bx - 8 * k, 68 * k);
            g.closePath(); g.fill();
          }
          // 极简数据条纹
          g.fillStyle = '#eef2fa';
          for (let i = 0; i < 10; i++) {
            const w = ((i % 3) === 0 ? 4 : 2) * k;
            g.fillRect((20 + i * 9) * k, 214 * k, w, 16 * k);
          }
          drawMicroFlakes(g, s, 450, 4501, 0.14, '210,230,255');
        } else if (mode === 'hgt') {
          g.fillStyle = '#484848';
          for (let i = 0; i < 8; i++) {
            const bx = (132 + i * 11) * k;
            g.beginPath();
            g.moveTo(bx, 38 * k); g.lineTo(bx + 5 * k, 38 * k); g.lineTo(bx - 3 * k, 68 * k); g.lineTo(bx - 8 * k, 68 * k);
            g.closePath(); g.fill();
          }
        } else if (mode === 'emi') {
          // 柔和珠光细指示线与微光点（克制高级，不刺眼）
          g.fillStyle = '#48b8ff';
          g.fillRect(0, 99 * k, s, 3 * k);
          g.fillStyle = '#ff72e4';
          g.beginPath(); g.arc(106 * k, 56 * k, 3.2 * k, 0, Math.PI * 2); g.fill();
          g.beginPath(); g.arc(154 * k, 222 * k, 3.2 * k, 0, Math.PI * 2); g.fill();
        }
      };
      const map = mkTex(S, (g, s) => drawPrint(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawPrint(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawPrint(g, s, 'hgt'), 2.0, 0.02);
      const emissiveMap = mkTex(S, (g, s) => drawPrint(g, s, 'emi'), true);
      return {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.28, accentColor: 0x16181e, metal: 0.28, rough: 1.0, bladeRough: 0.65,
        emissive: 0xffffff, emissiveIntensity: 0.62, env: 1.22,
      };
    }

    // -------------------- 6. 赛博霓虹 (Cyber Neon) --------------------
    if (id === 'cyber') {
      // 无缝周期碳纤维六角格底纹 + 多层 HDR 霓虹电路总线
      const drawHexGrid = (g, s, mode) => {
        const cols = 16, rows = 16;
        const dx = s / cols, dy = s / rows;
        g.strokeStyle = mode === 'alb' ? 'rgba(62,118,168,0.16)' : mode === 'rgh' ? rCol(0.24) : '#b8b8b8';
        g.lineWidth = Math.max(1, s / 256 * 1.4);
        for (let r = -1; r <= rows + 1; r++) {
          const shift = (r & 1) ? dx * 0.5 : 0;
          const cy = r * dy;
          for (let c = -1; c <= cols + 1; c++) {
            const cx = c * dx + shift;
            const rad = dx * 0.44;
            g.beginPath();
            for (let i = 0; i < 6; i++) {
              const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
              const px = cx + Math.cos(a) * rad, py = cy + Math.sin(a) * rad * (dy / dx);
              if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
            }
            g.closePath(); g.stroke();
          }
        }
      };
      const drawCircuits = (g, s, mode) => {
        const k = s / 256;
        g.lineCap = 'square';
        g.lineJoin = 'miter';
        const trace = (pts, color, coreColor, w) => {
          const path = () => {
            g.beginPath();
            for (let i = 0; i < pts.length; i++) {
              const px = pts[i][0] * k, py = pts[i][1] * k;
              if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
            }
          };
          if (mode === 'emi') {
            // 外层饱和光晕 + 内层高亮白芯，与 HDR UnrealBloomPass 干净耦合
            g.strokeStyle = color; g.lineWidth = w * 1.85 * k; path(); g.stroke();
            g.strokeStyle = coreColor; g.lineWidth = w * 0.72 * k; path(); g.stroke();
          } else if (mode === 'alb') {
            g.strokeStyle = color; g.lineWidth = w * k; path(); g.stroke();
            g.strokeStyle = coreColor; g.lineWidth = w * 0.42 * k; path(); g.stroke();
          } else if (mode === 'rgh') {
            g.strokeStyle = rCol(0.14); g.lineWidth = w * 1.25 * k; path(); g.stroke();
          } else {
            g.strokeStyle = '#dcdcdc'; g.lineWidth = w * 1.2 * k; path(); g.stroke();
          }
        };
        // 青色主/次电路总线（左右 y 严格对齐）
        trace([[0, 64], [72, 64], [108, 100], [180, 100], [216, 64], [256, 64]], '#10d8ff', '#a8ffff', 3.6);
        trace([[0, 32], [44, 32], [64, 52], [64, 64]], '#10c4ee', '#78f8ff', 2.0);
        trace([[144, 100], [144, 118], [164, 138], [192, 138]], '#10c4ee', '#78f8ff', 2.0);
        trace([[224, 32], [256, 32]], '#10c4ee', '#78f8ff', 2.0);
        // 洋红主/次霓虹总线
        trace([[0, 184], [84, 184], [116, 152], [192, 152], [224, 184], [256, 184]], '#ff1cb4', '#ffb4ec', 3.4);
        trace([[0, 224], [56, 224], [76, 204], [132, 204], [152, 224], [256, 224]], '#e41ca0', '#ff8ee0', 1.9);
        // 发光焊盘节点
        const nodes = [
          [72, 64, '#18e8ff', '#c8ffff'], [108, 100, '#18e8ff', '#c8ffff'], [180, 100, '#18e8ff', '#c8ffff'], [192, 138, '#18e8ff', '#98fcff'],
          [84, 184, '#ff24bc', '#ffc2f0'], [116, 152, '#ff24bc', '#ffc2f0'], [192, 152, '#ff24bc', '#ffc2f0'], [132, 204, '#ff24bc', '#ffa0e4'],
        ];
        for (const [nx, ny, col, core] of nodes) {
          if (mode === 'emi' || mode === 'alb') {
            g.fillStyle = col;
            g.beginPath(); g.arc(nx * k, ny * k, (mode === 'emi' ? 5.0 : 3.8) * k, 0, Math.PI * 2); g.fill();
            g.fillStyle = core;
            g.beginPath(); g.arc(nx * k, ny * k, 2.0 * k, 0, Math.PI * 2); g.fill();
          } else if (mode === 'rgh') {
            g.fillStyle = rCol(0.12);
            g.beginPath(); g.arc(nx * k, ny * k, 4.2 * k, 0, Math.PI * 2); g.fill();
          } else {
            g.fillStyle = '#f0f0f0';
            g.beginPath(); g.arc(nx * k, ny * k, 4.0 * k, 0, Math.PI * 2); g.fill();
          }
        }
      };
      const map = mkTex(S, (g, s) => {
        g.fillStyle = '#090e17'; g.fillRect(0, 0, s, s);
        drawHexGrid(g, s, 'alb');
        drawCircuits(g, s, 'alb');
      }, true);
      const roughnessMap = mkTex(S, (g, s) => {
        g.fillStyle = rCol(0.42); g.fillRect(0, 0, s, s);
        drawHexGrid(g, s, 'rgh');
        drawCircuits(g, s, 'rgh');
      }, false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => {
        g.fillStyle = '#686868'; g.fillRect(0, 0, s, s);
        drawHexGrid(g, s, 'hgt');
        drawCircuits(g, s, 'hgt');
      }, 2.4, 0.025);
      const emissiveMap = mkTex(S, (g, s) => {
        g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        drawCircuits(g, s, 'emi');
      }, true);
      return {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.34, accentColor: 0x0f1726, metal: 0.72, rough: 1.0, bladeRough: 0.62,
        emissive: 0xffffff, emissiveIntensity: 2.35, env: 1.26,
      };
    }

    // -------------------- 7. 极地雪迷彩 (Arctic Frost) --------------------
    if (id === 'arctic') {
      const drawArctic = (g, s, isRough) => {
        g.fillStyle = isRough ? rCol(0.56) : '#e2ebf5';
        g.fillRect(0, 0, s, s);
        const cols = ['#a8c3de', '#4f6985', '#f3f8fe', '#7596b8', '#2f435a'];
        const roVals = [0.34, 0.50, 0.62, 0.30, 0.58];
        // 3×3 环形平铺绘制锐利极地几何碎裂迷彩，彻底消除 UV 边界接缝
        for (let i = 0; i < 36; i++) {
          const ci = i % cols.length;
          g.fillStyle = isRough ? rCol(roVals[ci]) : cols[ci];
          const x = hash2(i, 1, 71) * s, y = hash2(i, 2, 71) * s;
          const r = (18 + hash2(i, 3, 71) * 38) * (s / 256);
          const ang = hash2(i, 4, 71) * Math.PI * 2;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const p1x = r * ca, p1y = r * sa;
          const p2x = r * (0.22 * ca - 0.96 * sa), p2y = r * (0.22 * sa + 0.96 * ca);
          const p3x = r * (-0.52 * ca - 0.45 * sa), p3y = r * (-0.52 * sa + 0.45 * ca);
          for (let ox = -s; ox <= s; ox += s) {
            for (let oy = -s; oy <= s; oy += s) {
              g.beginPath();
              g.moveTo(x + ox, y + oy);
              g.lineTo(x + ox + p1x, y + oy + p1y);
              g.lineTo(x + ox + p2x, y + oy + p2y);
              if (i & 1) g.lineTo(x + ox + p3x, y + oy + p3y);
              g.closePath();
              g.fill();
            }
          }
        }
        // 冰晶微闪粉（粗糙度上形成细碎冰面光泽点）
        if (!isRough) drawMicroFlakes(g, s, 700, 4701, 0.24, '230,248,255');
        else drawMicroFlakes(g, s, 600, 4701, 0.45, '32,32,32');
      };
      const map = mkTex(S, (g, s) => drawArctic(g, s, false), true);
      const roughnessMap = mkTex(S, (g, s) => drawArctic(g, s, true), false);
      return { map, roughnessMap, normalScale: 0.32, accentColor: 0x35495f, metal: 0.28, rough: 1.0, bladeRough: 0.52, env: 1.08 };
    }

    // -------------------- 8. 鎏金纪念 (Souvenir Gold) --------------------
    if (id === 'gold') {
      const drawGold = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          // 周期性对角 24K 鎏金渐变（起止色严格一致）
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.00, '#b27b14');
          gr.addColorStop(0.25, '#ecbf48');
          gr.addColorStop(0.50, '#ffea8c');
          gr.addColorStop(0.75, '#d69c22');
          gr.addColorStop(1.00, '#b27b14');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
          // 精细拉丝高光
          const step = Math.max(2, s / 128);
          for (let y = 0; y < s; y += step) {
            const a = (0.08 + hash2(0, y, 4801) * 0.14).toFixed(3);
            g.fillStyle = `rgba(255,250,210,${a})`;
            g.fillRect(0, y, s, 1);
          }
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.14); g.fillRect(0, 0, s, s);
          const step = Math.max(2, s / 128);
          for (let y = 0; y < s; y += step) {
            g.fillStyle = rCol(0.12 + hash2(1, y, 4809) * 0.06);
            g.fillRect(0, y, s, 1);
          }
        } else {
          g.fillStyle = '#a8a8a8'; g.fillRect(0, 0, s, s);
        }

        // 无缝 64×64 (缩放 k) 巴洛克双层菱形深雕花纹（蚀刻凹槽更粗糙/更深色，凸起金面镜面闪耀）
        const cell = 64 * k;
        for (let gy = 0; gy < s; gy += cell) {
          for (let gx = 0; gx < s; gx += cell) {
            const cx = gx + cell * 0.5, cy = gy + cell * 0.5, r = cell * 0.43;
            const drawDiamond = (rad, stroke, lw) => {
              g.strokeStyle = stroke; g.lineWidth = lw;
              g.beginPath();
              g.moveTo(cx, cy - rad); g.lineTo(cx + rad, cy); g.lineTo(cx, cy + rad); g.lineTo(cx - rad, cy);
              g.closePath(); g.stroke();
            };
            if (mode === 'alb') {
              drawDiamond(r, 'rgba(84,48,4,0.48)', 2.8 * k);
              drawDiamond(r * 0.88, 'rgba(255,248,195,0.42)', 1.2 * k);
              drawDiamond(r * 0.54, 'rgba(92,54,6,0.38)', 2.0 * k);
              g.fillStyle = 'rgba(255,244,180,0.45)';
              g.beginPath(); g.arc(cx, cy, 3.2 * k, 0, Math.PI * 2); g.fill();
              // 边角连接花饰（跨单元无缝相接）
              g.strokeStyle = 'rgba(84,48,4,0.35)'; g.lineWidth = 1.8 * k;
              g.beginPath();
              g.moveTo(gx, cy); g.lineTo(gx + cell * 0.07, cy);
              g.moveTo(gx + cell * 0.93, cy); g.lineTo(gx + cell, cy);
              g.moveTo(cx, gy); g.lineTo(cx, gy + cell * 0.07);
              g.moveTo(cx, gy + cell * 0.93); g.lineTo(cx, gy + cell);
              g.stroke();
            } else if (mode === 'rgh') {
              drawDiamond(r, rCol(0.52), 3.0 * k);
              drawDiamond(r * 0.54, rCol(0.46), 2.2 * k);
              g.fillStyle = rCol(0.10);
              g.beginPath(); g.arc(cx, cy, 3.5 * k, 0, Math.PI * 2); g.fill();
            } else {
              drawDiamond(r, '#2c2c2c', 3.0 * k);
              drawDiamond(r * 0.86, '#dedede', 1.5 * k);
              drawDiamond(r * 0.54, '#383838', 2.2 * k);
              g.fillStyle = '#f0f0f0';
              g.beginPath(); g.arc(cx, cy, 3.6 * k, 0, Math.PI * 2); g.fill();
            }
          }
        }
        if (mode === 'alb') drawMicroFlakes(g, s, 600, 4821, 0.20, '255,246,196');
      };
      const map = mkTex(S, (g, s) => drawGold(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawGold(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawGold(g, s, 'hgt'), 2.5, 0.02);
      return { map, roughnessMap, normalMap, normalScale: 0.30, accentColor: 0x7a5110, metal: 0.97, rough: 1.0, bladeRough: 0.78, env: 1.60 };
    }

    // -------------------- 9. 火星陨铁 (Mars Forge) --------------------
    if (id === 'mars_forge') {
      const drawMars = (g, s, mode) => {
        const k = s / 256;
        // 黑曜玄武岩锻打冷暗金属基底
        if (mode === 'alb') {
          g.fillStyle = '#181419'; g.fillRect(0, 0, s, s);
          // 锻打铁锤纹与微粒氧化铁红斑
          for (let i = 0; i < 64; i++) {
            const x = hash2(i, 1, 9101) * s, y = hash2(i, 2, 9101) * s;
            const r = (10 + hash2(i, 3, 9101) * 24) * k;
            const warm = hash2(i, 4, 9101) > 0.65;
            const col = warm ? 'rgba(84,32,20,0.22)' : 'rgba(42,38,48,0.26)';
            g.fillStyle = col;
            for (let ox = -s; ox <= s; ox += s) {
              for (let oy = -s; oy <= s; oy += s) {
                g.beginPath(); g.arc(x + ox, y + oy, r, 0, Math.PI * 2); g.fill();
              }
            }
          }
          drawMicroFlakes(g, s, 720, 9109, 0.16, '255,148,96');
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.56); g.fillRect(0, 0, s, s);
          for (let i = 0; i < 48; i++) {
            const x = hash2(i, 1, 9101) * s, y = hash2(i, 2, 9101) * s;
            const r = (10 + hash2(i, 3, 9101) * 22) * k;
            g.fillStyle = rCol(0.36 + hash2(i, 5, 9101) * 0.28);
            g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
          }
        } else if (mode === 'hgt') {
          g.fillStyle = '#929292'; g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        }

        // 无缝周期火星熔岩能量裂隙网络（三周期绘制消除边界断层）
        const cracks = [
          [[0, 56], [42, 72], [86, 48], [134, 86], [192, 66], [256, 56]],
          [[0, 174], [52, 152], [108, 194], [164, 166], [214, 188], [256, 174]],
          [[86, 48], [98, 114], [108, 194]],
          [[192, 66], [176, 122], [164, 166]],
          [[42, 72], [28, 118], [52, 152]],
          [[134, 86], [156, 112], [192, 66]],
        ];
        const drawCrack = (pts, ox) => {
          const strokePath = () => {
            g.beginPath();
            for (let i = 0; i < pts.length; i++) {
              const px = ox + pts[i][0] * k, py = pts[i][1] * k;
              if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
            }
            g.stroke();
          };
          g.lineCap = 'round';
          g.lineJoin = 'round';
          if (mode === 'emi') {
            g.strokeStyle = '#9e1c06'; g.lineWidth = 9.0 * k; strokePath();
            g.strokeStyle = '#ff4818'; g.lineWidth = 4.6 * k; strokePath();
            g.strokeStyle = '#ffcf5c'; g.lineWidth = 1.9 * k; strokePath();
          } else if (mode === 'alb') {
            g.strokeStyle = '#4a140c'; g.lineWidth = 8.0 * k; strokePath();
            g.strokeStyle = '#e83d14'; g.lineWidth = 3.8 * k; strokePath();
            g.strokeStyle = '#ffbc48'; g.lineWidth = 1.6 * k; strokePath();
          } else if (mode === 'rgh') {
            g.strokeStyle = rCol(0.14); g.lineWidth = 5.5 * k; strokePath();
          } else {
            g.strokeStyle = '#181818'; g.lineWidth = 7.2 * k; strokePath();
            g.strokeStyle = '#dcdcdc'; g.lineWidth = 2.0 * k; strokePath();
          }
        };
        for (let ox = -s; ox <= s; ox += s) {
          for (let i = 0; i < cracks.length; i++) drawCrack(cracks[i], ox);
        }
      };
      const map = mkTex(S, (g, s) => drawMars(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawMars(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawMars(g, s, 'hgt'), 2.8, 0.04);
      const emissiveMap = mkTex(S, (g, s) => drawMars(g, s, 'emi'), true);
      return {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.44, accentColor: 0x2a1412, metal: 0.78, rough: 1.0, bladeRough: 0.60,
        emissive: 0xffffff, emissiveIntensity: 2.25, flowEmissiveIntensity: 2.35, flowMetal: 0.86, env: 1.32,
      };
    }

    // -------------------- 10. 星云锻造碳 (Nebula Carbon) --------------------
    if (id === 'nebula_carbon') {
      const drawNebula = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          g.fillStyle = '#0d0f18'; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.32); g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#7c7c7c'; g.fillRect(0, 0, s, s);
        }

        // 锻造碳纤维不规则多边形碎片（3×3 周期无缝铺满 + 各向法线/粗糙度变化）
        for (let i = 0; i < 110; i++) {
          const cx = hash2(i, 1, 9201) * s;
          const cy = hash2(i, 2, 9201) * s;
          const w = (10 + hash2(i, 3, 9201) * 26) * k;
          const h = (5 + hash2(i, 4, 9201) * 14) * k;
          const ang = hash2(i, 5, 9201) * Math.PI;
          const shade = hash2(i, 6, 9201);
          if (mode === 'alb') {
            const c = Math.round(18 + shade * 42);
            const r = Math.round(c + shade * 14);
            const b = Math.round(c + 12 + shade * 24);
            g.fillStyle = `rgb(${r},${c},${b})`;
          } else if (mode === 'rgh') {
            g.fillStyle = rCol(0.14 + shade * 0.34);
          } else {
            const v = Math.round(70 + shade * 130);
            g.fillStyle = `rgb(${v},${v},${v})`;
          }
          for (let ox = -s; ox <= s; ox += s) {
            for (let oy = -s; oy <= s; oy += s) {
              g.save();
              g.translate(cx + ox, cy + oy);
              g.rotate(ang);
              g.fillRect(-w * 0.5, -h * 0.5, w, h);
              g.restore();
            }
          }
        }

        if (mode === 'alb') {
          // 深空紫青星云虹彩镀膜渐变叠加（周期对角对称）
          const neb = g.createLinearGradient(0, 0, s, s);
          neb.addColorStop(0.00, 'rgba(92, 54, 245, 0.34)');
          neb.addColorStop(0.32, 'rgba(32, 198, 255, 0.28)');
          neb.addColorStop(0.62, 'rgba(182, 68, 255, 0.32)');
          neb.addColorStop(1.00, 'rgba(92, 54, 245, 0.34)');
          g.fillStyle = neb; g.fillRect(0, 0, s, s);
          // 宇航冷金微标线与几何十字
          g.strokeStyle = 'rgba(246, 206, 114, 0.72)';
          g.lineWidth = 1.6 * k;
          g.beginPath();
          g.moveTo(0, 68 * k); g.lineTo(s, 68 * k);
          g.moveTo(0, 196 * k); g.lineTo(s, 196 * k);
          g.stroke();
          g.fillStyle = 'rgba(255, 224, 138, 0.85)';
          for (let i = 0; i < 6; i++) g.fillRect((24 + i * 14) * k, 188 * k, 6 * k, 3 * k);
          drawMicroFlakes(g, s, 960, 9221, 0.24, '165,220,255');
        }
      };
      const map = mkTex(S, (g, s) => drawNebula(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawNebula(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawNebula(g, s, 'hgt'), 2.3, 0.03);
      return {
        map, roughnessMap, normalMap,
        normalScale: 0.36, accentColor: 0x1b1930, metal: 0.82, rough: 1.0, bladeRough: 0.62,
        flowMetal: 0.88, env: 1.50,
      };
    }

    // -------------------- 11. 轨道钛合金 (Orbital Titanium) --------------------
    if (id === 'orbital_white') {
      const drawOrbital = (g, s, mode) => {
        const k = s / 256;
        // 航天级陶瓷哑白装甲基底
        if (mode === 'alb') {
          const wg = g.createLinearGradient(0, 0, 0, s);
          wg.addColorStop(0.0, '#eff3f8');
          wg.addColorStop(0.5, '#dde4ee');
          wg.addColorStop(1.0, '#eff3f8');
          g.fillStyle = wg; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.32); g.fillRect(0, 0, s, s);
        } else if (mode === 'hgt') {
          g.fillStyle = '#9c9c9c'; g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        }

        // 钛灰下装甲与精密斜切模块
        if (mode !== 'emi') {
          g.fillStyle = mode === 'alb' ? '#495364' : mode === 'rgh' ? rCol(0.42) : '#7a7a7a';
          g.fillRect(0, 178 * k, s, 78 * k);
          g.beginPath();
          g.moveTo(0, 26 * k); g.lineTo(96 * k, 26 * k); g.lineTo(74 * k, 58 * k); g.lineTo(0, 58 * k);
          g.closePath(); g.fill();
          g.beginPath();
          g.moveTo(176 * k, 118 * k); g.lineTo(s, 118 * k); g.lineTo(s, 152 * k); g.lineTo(154 * k, 152 * k);
          g.closePath(); g.fill();

          // 倒角面板刻线
          g.strokeStyle = mode === 'alb' ? 'rgba(32,42,58,0.45)' : mode === 'rgh' ? rCol(0.84) : '#262626';
          g.lineWidth = 2.2 * k;
          g.beginPath();
          g.moveTo(0, 96 * k); g.lineTo(s, 96 * k);
          g.moveTo(0, 178 * k); g.lineTo(s, 178 * k);
          g.moveTo(128 * k, 0); g.lineTo(128 * k, 96 * k);
          g.stroke();

          // 精密钛合金沉头螺栓
          for (const [rx, ry] of [[24, 134], [110, 74], [218, 42], [220, 214], [44, 216]]) {
            g.fillStyle = mode === 'alb' ? '#6d788b' : mode === 'rgh' ? rCol(0.24) : '#3a3a3a';
            g.beginPath(); g.arc(rx * k, ry * k, 3.2 * k, 0, Math.PI * 2); g.fill();
          }
        }

        // 冰蓝光学微光指示条（独立 emissiveMap）
        if (mode === 'emi' || mode === 'alb') {
          g.fillStyle = mode === 'emi' ? '#58e4ff' : '#32d4ff';
          g.fillRect(0, 91 * k, s, 4.2 * k);
          g.fillRect(162 * k, 198 * k, 46 * k, 5.5 * k);
          g.fillStyle = mode === 'emi' ? '#d4fbff' : '#bdf6ff';
          g.fillRect(0, 92.4 * k, s, 1.6 * k);
          g.fillRect(166 * k, 200 * k, 38 * k, 2.0 * k);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.12);
          g.fillRect(0, 91 * k, s, 4.2 * k);
        }
        if (mode === 'alb') drawMicroFlakes(g, s, 320, 9301, 0.14, '215,238,255');
      };
      const map = mkTex(S, (g, s) => drawOrbital(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawOrbital(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawOrbital(g, s, 'hgt'), 2.2, 0.025);
      const emissiveMap = mkTex(S, (g, s) => drawOrbital(g, s, 'emi'), true);
      return {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.34, accentColor: 0x3a4352, metal: 0.42, rough: 1.0, bladeRough: 0.56,
        emissive: 0xffffff, emissiveIntensity: 1.75, flowEmissiveIntensity: 1.75, flowMetal: 0.58, env: 1.28,
      };
    }
    return null;
  }

  function loadSkinFlowTexturesDirect(id) {
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      typeof document.createElementNS !== 'function' ||
      typeof Image === 'undefined' ||
      typeof THREE === 'undefined' ||
      typeof THREE.TextureLoader !== 'function'
    ) {
      return Promise.resolve(null);
    }
    const loader = new THREE.TextureLoader();
    const loadOne = (url, srgb) => new Promise((resolve) => {
      loader.load(
        url,
        (t) => resolve(configTex(t, srgb)),
        undefined,
        () => resolve(null),
      );
    });
    const base = `assets/textures/skins/${id}`;
    const hasEmi = EMISSIVE_FLOW_SKINS.has(id);
    return Promise.all([
      loadOne(`${base}_albedo.webp`, true),
      loadOne(`${base}_normal.webp`, false),
      loadOne(`${base}_mr.webp`, false),
      hasEmi ? loadOne(`${base}_emissive.webp`, true) : Promise.resolve(null),
    ]).then(([albedo, normal, mr, emissive]) => ({ albedo, normal, mr, emissive }));
  }

  function upgradeWithFlowWebP(id, matSet, spec) {
    const promise = (typeof FlowTextureLib !== 'undefined' && typeof FlowTextureLib.loadSkinSet === 'function')
      ? FlowTextureLib.loadSkinSet(id)
      : loadSkinFlowTexturesDirect(id);
    if (!promise || typeof promise.then !== 'function') return;

    promise.then((set) => {
      if (!set || (!set.albedo && !set.normal && !set.mr && !set.emissive)) return;
      const { primary, blade } = matSet;
      const isEmissiveSkin = EMISSIVE_FLOW_SKINS.has(id);
      if (set.albedo) {
        primary.map = set.albedo;
        blade.map = set.albedo;
        // 若此前存在与程序化布局绑定的自发光贴图且当前皮肤非 Flow 自发光皮肤，清除旧贴图避免错位发光
        if (!isEmissiveSkin) {
          primary.emissiveMap = null;
          primary.emissiveIntensity = 0;
          blade.emissiveMap = null;
          blade.emissiveIntensity = 0;
        }
      }
      if (set.normal) {
        primary.normalMap = set.normal;
        blade.normalMap = set.normal;
      }
      if (set.mr) {
        primary.roughnessMap = set.mr;
        primary.roughness = spec.flowRough != null ? spec.flowRough : 1.0;
        blade.roughnessMap = set.mr;
        blade.roughness = spec.flowBladeRough != null ? spec.flowBladeRough : (spec.bladeRough || 0.72);
        if (spec.metal >= 0.4 || spec.flowMetal != null) {
          primary.metalnessMap = set.mr;
          primary.metalness = spec.flowMetal != null ? spec.flowMetal : Math.min(1.0, Math.max(0.75, spec.metal));
          blade.metalnessMap = set.mr;
          blade.metalness = 1.0;
        }
      }
      if (isEmissiveSkin && set.emissive) {
        const ei = spec.flowEmissiveIntensity != null ? spec.flowEmissiveIntensity : (spec.emissiveIntensity || 2.1);
        primary.emissive.setHex(0xffffff);
        primary.emissiveMap = set.emissive;
        primary.emissiveIntensity = ei;
        blade.emissive.setHex(0xffffff);
        blade.emissiveMap = set.emissive;
        blade.emissiveIntensity = ei * 0.85;
      }
      primary.needsUpdate = true;
      blade.needsUpdate = true;
      matSet.flowReady = true;
      UPGRADE_LISTENERS.forEach((fn) => {
        try { fn(id, matSet); } catch (e) { /* noop */ }
      });
    }).catch(() => { /* 保持程序化回退 */ });
  }

  function mats(skinId) {
    const id = BY_ID[skinId] ? skinId : 'default';
    if (id === 'default') return null;
    if (MAT_CACHE[id]) return MAT_CACHE[id];
    const spec = buildTextures(id);
    if (!spec) return null;
    // 默认回退到枪械金属微观法线与粗糙度贴图；若涂装自带精雕法线/粗糙度则优先使用
    const gm = (typeof Tex !== 'undefined' && Tex.gun && Tex.gun.metal) || null;
    const gp = (typeof Tex !== 'undefined' && Tex.gun && Tex.gun.poly) || null;
    const metalNormal = gm ? (gm.normalMap || gm.normal || null) : null;
    const metalRough = gm ? (gm.roughnessMap || gm.roughness || null) : null;
    const polyNormal = gp ? (gp.normalMap || gp.normal || null) : metalNormal;
    const polyRough = gp ? (gp.roughnessMap || gp.roughness || null) : metalRough;
    const primNormal = spec.normalMap || metalNormal;
    const primRoughMap = spec.roughnessMap || metalRough;
    const ns = spec.normalScale != null ? spec.normalScale : 0.32;
    const roughAdj = (base) => (metalRough ? Math.min(1.0, base / 0.48) : base);
    const primRough = spec.roughnessMap ? spec.rough : roughAdj(spec.rough);
    const bladeRough = spec.roughnessMap ? (spec.bladeRough || 0.72) : roughAdj(Math.min(0.24, spec.rough));
    const envI = spec.env || (spec.metal > 0.7 ? 1.35 : 1.0);

    const primary = new THREE.MeshStandardMaterial({
      map: spec.map,
      normalMap: primNormal,
      normalScale: new THREE.Vector2(ns, ns),
      roughnessMap: primRoughMap,
      metalness: spec.metal,
      roughness: primRough,
      envMapIntensity: envI,
      emissive: spec.emissive || 0x000000,
      emissiveMap: spec.emissiveMap || null,
      emissiveIntensity: spec.emissiveIntensity || 0,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: spec.accentColor,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: metalRough,
      metalness: Math.min(0.88, Math.max(0.45, spec.metal * 0.85 + 0.15)),
      roughness: roughAdj(spec.metal > 0.7 ? 0.34 : 0.46),
      envMapIntensity: Math.max(0.88, envI * 0.72),
    });
    const blade = new THREE.MeshStandardMaterial({
      map: spec.map,
      normalMap: primNormal,
      normalScale: new THREE.Vector2(ns * 0.65, ns * 0.65),
      roughnessMap: primRoughMap,
      metalness: Math.max(0.82, spec.metal),
      roughness: bladeRough,
      envMapIntensity: Math.min(1.80, envI * 1.12),
      emissive: spec.emissive || 0x000000,
      emissiveMap: spec.emissiveMap || null,
      emissiveIntensity: spec.emissiveIntensity ? spec.emissiveIntensity * 0.85 : 0,
    });
    // 五区换肤第 4 区：深色战术防滑握把（微融合辅色，防止整枪糊成一块）
    const gripCol = new THREE.Color(0x1b1d22).lerp(new THREE.Color(spec.accentColor), 0.22);
    const grip = new THREE.MeshStandardMaterial({
      color: gripCol,
      normalMap: polyNormal,
      normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: polyRough,
      metalness: 0.08,
      roughness: 0.82,
      envMapIntensity: 0.72,
    });

    const matSet = { primary, accent, blade, grip, flowReady: false };
    MAT_CACHE[id] = matSet;
    // 异步渐进升级 Google Flow 512px WebP PBR 贴图（零阻塞、零闪烁）
    upgradeWithFlowWebP(id, matSet, spec);
    return matSet;
  }

  function onUpgrade(fn) {
    if (typeof fn === 'function') UPGRADE_LISTENERS.add(fn);
    return () => UPGRADE_LISTENERS.delete(fn);
  }

  function normalize(id) { return BY_ID[id] ? id : 'default'; }
  function indexOf(id) { const idx = LIST.findIndex((s) => s.id === id); return idx >= 0 ? idx : 0; }
  function byIndex(idx) { return (LIST[idx] && LIST[idx].id) || 'default'; }
  function forWeapon(wid) {
    const map = Settings.data.skins;
    if (!map || typeof map !== 'object') return 'default';
    return normalize(map[wid] || 'default');
  }
  function setWeapon(wid, skinId) {
    if (!Settings.data.skins || typeof Settings.data.skins !== 'object') Settings.data.skins = {};
    const id = normalize(skinId);
    if (id === 'default') delete Settings.data.skins[wid];
    else Settings.data.skins[wid] = id;
    Settings.save();
    return id;
  }
  function applyAll(skinId, weapons) {
    if (!Settings.data.skins || typeof Settings.data.skins !== 'object') Settings.data.skins = {};
    const id = normalize(skinId);
    for (const w of weapons) {
      if (id === 'default') delete Settings.data.skins[w];
      else Settings.data.skins[w] = id;
    }
    Settings.save();
    return id;
  }

  return { LIST, BY_ID, mats, onUpgrade, normalize, indexOf, byIndex, forWeapon, setWeapon, applyAll };
})();
