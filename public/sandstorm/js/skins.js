'use strict';
// ======================================================================
//  skins.js —— 程序化 PBR 武器皮肤系统（9 款高辨识度涂装）
//             零外部图片资产，严格兼容 CSP，支持 1P/3P 与云端联机同步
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
  ];
  const BY_ID = Object.fromEntries(LIST.map((s) => [s.id, s]));
  const MAT_CACHE = {};

  function getAniso() {
    if (typeof Tex !== 'undefined') {
      if (typeof Tex.aniso === 'number' && Tex.aniso > 0) return Tex.aniso;
      const gm = Tex.gun && Tex.gun.metal;
      if (gm && gm.map && gm.map.anisotropy) return gm.map.anisotropy;
    }
    return 4;
  }

  function mkTex(size, draw, srgb = true) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    draw(g, size, c);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = getAniso();
    if (srgb) t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function buildTextures(id) {
    const S = 256;
    if (id === 'asiimov') {
      const map = mkTex(S, (g, s) => {
        g.fillStyle = '#edf0f4'; g.fillRect(0, 0, s, s);
        g.fillStyle = '#ff6a18';
        g.beginPath(); g.moveTo(0, 24); g.lineTo(148, 24); g.lineTo(106, 98); g.lineTo(0, 98); g.closePath(); g.fill();
        g.beginPath(); g.moveTo(164, 130); g.lineTo(s, 130); g.lineTo(s, 198); g.lineTo(124, 198); g.closePath(); g.fill();
        g.fillStyle = '#1b1d22';
        g.beginPath(); g.moveTo(156, 24); g.lineTo(222, 24); g.lineTo(182, 98); g.lineTo(116, 98); g.closePath(); g.fill();
        g.fillRect(0, 212, s, 44);
        g.strokeStyle = 'rgba(0,0,0,0.22)'; g.lineWidth = 3;
        g.beginPath(); g.moveTo(0, 114); g.lineTo(s, 114); g.stroke();
      });
      return { map, accentColor: 0x1c1e24, metal: 0.18, rough: 0.44 };
    }
    if (id === 'fade') {
      const map = mkTex(S, (g, s) => {
        const gr = g.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0, '#5a2cf5');
        gr.addColorStop(0.32, '#dd2a8d');
        gr.addColorStop(0.58, '#ff7d3b');
        gr.addColorStop(0.80, '#ffd94f');
        gr.addColorStop(1, '#5a2cf5');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
        g.fillStyle = 'rgba(255,255,255,0.06)';
        for (let y = 0; y < s; y += 4) g.fillRect(0, y, s, 1);
      });
      return { map, accentColor: 0x4b2478, metal: 0.9, rough: 0.2 };
    }
    if (id === 'dragon') {
      const map = mkTex(S, (g, s) => {
        // 周期性垂直金属底色渐变（y=0 与 y=s 严格无缝衔接）
        const gr = g.createLinearGradient(0, 0, 0, s);
        gr.addColorStop(0, '#b58429');
        gr.addColorStop(0.32, '#d4a342');
        gr.addColorStop(0.68, '#7e5216');
        gr.addColorStop(1, '#b58429');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
        // 严格整除的龙鳞网格（32×16，16 为偶数行确保半格交错上下左右完全平铺）
        g.strokeStyle = 'rgba(42,20,8,0.44)'; g.lineWidth = 2;
        const sw = 32, sh = 16, cols = s / sw, rows = s / sh;
        for (let row = -1; row <= rows + 1; row++) {
          const shift = ((row % 2) + 2) % 2 ? sw * 0.5 : 0;
          const cy = row * sh;
          for (let col = -1; col <= cols + 1; col++) {
            const cx = col * sw + shift;
            g.beginPath(); g.arc(cx, cy, sw * 0.5, 0, Math.PI); g.stroke();
          }
        }
        // 左右无缝衔接的周期烈焰龙纹飘带（y(0) === y(s)，三周期绘制消除边界截断）
        const drawFlameRibbon = (ox) => {
          g.beginPath();
          g.moveTo(ox + 0, 148);
          g.bezierCurveTo(ox + 56, 98, ox + 104, 104, ox + 144, 128);
          g.bezierCurveTo(ox + 188, 154, ox + 216, 174, ox + s, 148);
          g.lineTo(ox + s, 184);
          g.bezierCurveTo(ox + 210, 206, ox + 174, 182, ox + 132, 160);
          g.bezierCurveTo(ox + 92, 140, ox + 50, 148, ox + 0, 184);
          g.closePath();
          g.fillStyle = '#e23a16';
          g.fill();
          g.strokeStyle = '#ffd15c';
          g.lineWidth = 3;
          g.stroke();
          // 次级金红龙焰舌
          g.beginPath();
          g.moveTo(ox + 36, 124);
          g.quadraticCurveTo(ox + 84, 72, ox + 128, 96);
          g.quadraticCurveTo(ox + 88, 108, ox + 64, 134);
          g.closePath();
          g.fillStyle = '#ff6b1c';
          g.fill();
          g.strokeStyle = '#ffe082';
          g.lineWidth = 2;
          g.stroke();
        };
        for (let ox = -s; ox <= s; ox += s) drawFlameRibbon(ox);
      });
      return { map, accentColor: 0x3b210c, metal: 0.58, rough: 0.34, emissive: 0x3a1204, emissiveIntensity: 0.28 };
    }
    if (id === 'doppler') {
      const map = mkTex(S, (g, s) => {
        const gr = g.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0, '#071b48'); gr.addColorStop(0.35, '#1254d8'); gr.addColorStop(0.65, '#3bc8ff'); gr.addColorStop(1, '#071b48');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
        const bands = 16, step = s / bands;
        for (let i = -2; i <= bands + 2; i++) {
          g.strokeStyle = (i & 1) ? 'rgba(130,225,255,0.22)' : 'rgba(6,18,54,0.34)';
          g.lineWidth = 8 + (((i % 4) + 4) % 4) * 3;
          g.beginPath();
          const y0 = i * step;
          for (let x = 0; x <= s; x += 8) {
            const ph = (x / s) * Math.PI * 2;
            const y = y0 + Math.sin(ph + i * 0.65) * 16 + Math.cos(ph * 2 - i * 0.4) * 6;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
      });
      return { map, accentColor: 0x0b2a78, metal: 0.92, rough: 0.16 };
    }
    if (id === 'printstream') {
      const map = mkTex(S, (g, s) => {
        const gr = g.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0, '#f4f6fa'); gr.addColorStop(0.5, '#e7ecf7'); gr.addColorStop(1, '#f4f6fa');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
        g.fillStyle = '#181a1f'; g.fillRect(0, 192, s, 64);
        g.strokeStyle = '#1b1d22'; g.lineWidth = 4;
        for (const [cx, cy] of [[64, 64], [192, 128]]) {
          g.beginPath(); g.moveTo(cx - 12, cy - 12); g.lineTo(cx + 12, cy + 12);
          g.moveTo(cx + 12, cy - 12); g.lineTo(cx - 12, cy + 12); g.stroke();
        }
        g.fillStyle = 'rgba(120,180,255,0.16)';
        g.fillRect(0, 96, s, 10);
      });
      return { map, accentColor: 0x181a1f, metal: 0.25, rough: 0.24 };
    }
    if (id === 'cyber') {
      // 无缝循环的赛博电路路径（左右首尾 y 严格一致）
      const drawCircuits = (g, s, isEmissive) => {
        // 主青色电路总线
        g.lineCap = 'square';
        g.lineJoin = 'miter';
        g.strokeStyle = isEmissive ? '#20f4ff' : '#18e8ff';
        g.lineWidth = isEmissive ? 4.5 : 3.5;
        g.beginPath();
        g.moveTo(0, 64); g.lineTo(72, 64); g.lineTo(108, 100); g.lineTo(180, 100); g.lineTo(216, 64); g.lineTo(s, 64);
        g.stroke();
        // 次级青色支路
        g.lineWidth = isEmissive ? 2.6 : 2.0;
        g.beginPath();
        g.moveTo(0, 32); g.lineTo(44, 32); g.lineTo(64, 52); g.lineTo(64, 64);
        g.moveTo(144, 100); g.lineTo(144, 118); g.lineTo(164, 138); g.lineTo(192, 138);
        g.moveTo(224, 32); g.lineTo(s, 32);
        g.stroke();
        // 主洋红霓虹总线
        g.strokeStyle = isEmissive ? '#ff2ec4' : '#ff2eb3';
        g.lineWidth = isEmissive ? 4.2 : 3.2;
        g.beginPath();
        g.moveTo(0, 184); g.lineTo(84, 184); g.lineTo(116, 152); g.lineTo(192, 152); g.lineTo(224, 184); g.lineTo(s, 184);
        g.stroke();
        // 次级洋红支路
        g.lineWidth = isEmissive ? 2.4 : 1.8;
        g.beginPath();
        g.moveTo(0, 224); g.lineTo(56, 224); g.lineTo(76, 204); g.lineTo(132, 204); g.lineTo(152, 224); g.lineTo(s, 224);
        g.stroke();
        // 发光焊盘节点
        for (const [nx, ny, col] of [
          [72, 64, '#7afaff'], [108, 100, '#7afaff'], [180, 100, '#7afaff'], [192, 138, '#20f4ff'],
          [84, 184, '#ff78dc'], [116, 152, '#ff78dc'], [192, 152, '#ff78dc'], [132, 204, '#ff2ec4'],
        ]) {
          g.fillStyle = col;
          g.beginPath(); g.arc(nx, ny, isEmissive ? 4.2 : 3.4, 0, Math.PI * 2); g.fill();
        }
      };
      const map = mkTex(S, (g, s) => {
        g.fillStyle = '#0b1019'; g.fillRect(0, 0, s, s);
        g.strokeStyle = 'rgba(70,130,180,0.09)'; g.lineWidth = 1;
        for (let i = 0; i < s; i += 16) {
          g.beginPath(); g.moveTo(i + 0.5, 0); g.lineTo(i + 0.5, s); g.stroke();
          g.beginPath(); g.moveTo(0, i + 0.5); g.lineTo(s, i + 0.5); g.stroke();
        }
        drawCircuits(g, s, false);
      });
      // 独立自发光贴图：纯黑底 + 高亮青/洋红霓虹电路（配合 HDR Bloom 仅电路发光，枪身不泛白）
      const emissiveMap = mkTex(S, (g, s) => {
        g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        drawCircuits(g, s, true);
      });
      return { map, emissiveMap, accentColor: 0x111828, metal: 0.65, rough: 0.28, emissive: 0xffffff, emissiveIntensity: 2.1 };
    }
    if (id === 'arctic') {
      const map = mkTex(S, (g, s) => {
        g.fillStyle = '#dde7f2'; g.fillRect(0, 0, s, s);
        const cols = ['#a8bfd6', '#566d86', '#f2f7fd', '#7d99b6'];
        // 3×3 环形平铺绘制迷彩碎片，彻底消除 UV 边界截断接缝
        for (let i = 0; i < 30; i++) {
          g.fillStyle = cols[i % cols.length];
          const x = Tex.hash2(i, 1, 71) * s, y = Tex.hash2(i, 2, 71) * s;
          const r = 18 + Tex.hash2(i, 3, 71) * 34;
          const ang = Tex.hash2(i, 4, 71) * Math.PI * 2;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const p1x = r * ca, p1y = r * sa;
          const p2x = r * (0.28 * ca - 0.92 * sa), p2y = r * (0.28 * sa + 0.92 * ca);
          for (let ox = -s; ox <= s; ox += s) {
            for (let oy = -s; oy <= s; oy += s) {
              g.beginPath();
              g.moveTo(x + ox, y + oy);
              g.lineTo(x + ox + p1x, y + oy + p1y);
              g.lineTo(x + ox + p2x, y + oy + p2y);
              g.closePath();
              g.fill();
            }
          }
        }
      });
      return { map, accentColor: 0x3b4d62, metal: 0.22, rough: 0.56 };
    }
    if (id === 'gold') {
      const map = mkTex(S, (g, s) => {
        // 周期性对角鎏金渐变（起止颜色严格一致，平铺无接缝）
        const gr = g.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0, '#b5801a');
        gr.addColorStop(0.25, '#e8bc48');
        gr.addColorStop(0.50, '#ffe178');
        gr.addColorStop(0.75, '#d49a24');
        gr.addColorStop(1, '#b5801a');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
        // 整除间距拉丝高光（256 / 4 = 64）
        g.strokeStyle = 'rgba(255,248,200,0.22)'; g.lineWidth = 1.5;
        for (let y = 0; y < s; y += 4) { g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(s, y + 0.5); g.stroke(); }
        // 无缝 64×64 菱形雕花纹样（取代不平铺的 strokeRect 边框）
        const cell = 64;
        g.strokeStyle = 'rgba(110,68,6,0.26)'; g.lineWidth = 2.2;
        for (let gy = 0; gy < s; gy += cell) {
          for (let gx = 0; gx < s; gx += cell) {
            const cx = gx + cell * 0.5, cy = gy + cell * 0.5, r = cell * 0.42;
            g.beginPath();
            g.moveTo(cx, cy - r); g.lineTo(cx + r, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r, cy);
            g.closePath(); g.stroke();
            g.strokeStyle = 'rgba(255,244,185,0.28)'; g.lineWidth = 1.2;
            g.beginPath();
            g.moveTo(cx, cy - r * 0.55); g.lineTo(cx + r * 0.55, cy); g.lineTo(cx, cy + r * 0.55); g.lineTo(cx - r * 0.55, cy);
            g.closePath(); g.stroke();
            g.strokeStyle = 'rgba(110,68,6,0.26)'; g.lineWidth = 2.2;
          }
        }
      });
      return { map, accentColor: 0x7c5412, metal: 0.96, rough: 0.17 };
    }
    return null;
  }

  function mats(skinId) {
    const id = BY_ID[skinId] ? skinId : 'default';
    if (id === 'default') return null;
    if (MAT_CACHE[id]) return MAT_CACHE[id];
    const spec = buildTextures(id);
    if (!spec) return null;
    // 继承枪械金属微观法线与粗糙度贴图，消除纯色塑料感
    const gm = (typeof Tex !== 'undefined' && Tex.gun && Tex.gun.metal) || null;
    const metalNormal = gm ? (gm.normalMap || gm.normal || null) : null;
    const metalRough = gm ? (gm.roughnessMap || gm.roughness || null) : null;
    const roughAdj = (base) => (metalRough ? Math.min(1.0, base / 0.55) : base);
    const primary = new THREE.MeshStandardMaterial({
      map: spec.map,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: metalRough,
      metalness: spec.metal,
      roughness: roughAdj(spec.rough),
      envMapIntensity: spec.metal > 0.7 ? 1.25 : 0.95,
      emissive: spec.emissive || 0x000000,
      emissiveMap: spec.emissiveMap || null,
      emissiveIntensity: spec.emissiveIntensity || 0,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: spec.accentColor,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughnessMap: metalRough,
      metalness: Math.min(0.85, spec.metal + 0.15),
      roughness: roughAdj(Math.max(0.18, spec.rough + 0.1)),
      envMapIntensity: 0.85,
    });
    const blade = new THREE.MeshStandardMaterial({
      map: spec.map,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.22, 0.22),
      roughnessMap: metalRough,
      metalness: Math.max(0.72, spec.metal),
      roughness: roughAdj(Math.min(0.24, spec.rough)),
      envMapIntensity: 1.35,
      emissive: spec.emissive || 0x000000,
      emissiveMap: spec.emissiveMap || null,
      emissiveIntensity: spec.emissiveIntensity ? spec.emissiveIntensity * 0.85 : 0,
    });
    return (MAT_CACHE[id] = { primary, accent, blade });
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

  return { LIST, BY_ID, mats, normalize, indexOf, byIndex, forWeapon, setWeapon, applyAll };
})();
