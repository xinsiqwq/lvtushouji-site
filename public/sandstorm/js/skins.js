'use strict';
// ======================================================================
//  skins.js —— SANDSTORM v5.0 皮肤工坊 3.0（21 款涂装：9 原版 + 5 精雕 PBR
//              + 4 实时 GPU 流光 Shader + 3 款火星/星际科幻 AI PBR）
//              即时程序化高保真回退 + 异步渐进升级 Google Flow 512px WebP PBR 贴图
//              + 磨损度(0..0.75) + 5 通道分区 + 6 款 3D 战术挂件 + 60fps Shader 驱动
// ======================================================================
const Skins = (() => {
  const LIST = [
    // -------- 原版 9 款（全部免费） --------
    {
      id: 'default', name: '原厂战术', en: 'Factory Standard', rarity: 'common', rarityLabel: '原厂',
      color: '#8f8a80', swatch: 'linear-gradient(135deg, #2e3136 0%, #5c5850 60%, #8a643c 100%)',
      unlockType: 'free', unlockDesc: '默认原厂解锁', animated: false,
    },
    {
      id: 'asiimov', name: '二西莫夫', en: 'Asiimov', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#ff6f1e', swatch: 'linear-gradient(135deg, #f3f5f8 0%, #f3f5f8 46%, #ff6b1a 46%, #ff6b1a 74%, #1e2229 74%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'fade', name: '渐变之色', en: 'Fade', rarity: 'mythic', rarityLabel: '违禁',
      color: '#ff529c', swatch: 'linear-gradient(135deg, #6b38f5 0%, #e43f94 52%, #ffd24d 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'dragon', name: '炽焰龙纹', en: 'Dragon Lore', rarity: 'mythic', rarityLabel: '纪念',
      color: '#ff962e', swatch: 'linear-gradient(135deg, #2c1e0e 0%, #c87b1e 50%, #ff4518 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'doppler', name: '多普勒蓝宝石', en: 'Doppler Sapphire', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#3488ff', swatch: 'linear-gradient(135deg, #061840 0%, #1454d8 52%, #44b8ff 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'printstream', name: '印花集', en: 'Printstream', rarity: 'epic', rarityLabel: '保密',
      color: '#e8eef8', swatch: 'linear-gradient(135deg, #f4f6fa 0%, #dce4f4 55%, #1b1d22 55%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'cyber', name: '赛博霓虹', en: 'Cyber Neon', rarity: 'epic', rarityLabel: '保密',
      color: '#19e8ff', swatch: 'linear-gradient(135deg, #0d121d 0%, #19e8ff 50%, #ff2eb3 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'arctic', name: '极地雪迷彩', en: 'Arctic Frost', rarity: 'rare', rarityLabel: '受限',
      color: '#8ec5ff', swatch: 'linear-gradient(135deg, #eef4fb 0%, #a4bfd8 52%, #405872 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'gold', name: '鎏金纪念', en: 'Souvenir Gold', rarity: 'mythic', rarityLabel: '纪念',
      color: '#f2c34d', swatch: 'linear-gradient(135deg, #8b6010 0%, #f5c954 48%, #fff1a8 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },

    // -------- v5.0 新增 5 款精雕 PBR 材质皮（全部免费） --------
    {
      id: 'case_hardened', name: '表面淬火 661', en: 'Case Hardened 661', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#3c9aff', swatch: 'linear-gradient(135deg, #1648b8 0%, #3ca8ff 36%, #9452d6 62%, #d8a84e 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'damascus', name: '锻造大马士革', en: 'Damascus Carbon', rarity: 'epic', rarityLabel: '保密',
      color: '#aeb6c4', swatch: 'linear-gradient(135deg, #1b1f26 0%, #687282 35%, #d6dde8 65%, #2b303a 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'oni_crimson', name: '绯红鬼面', en: 'Crimson Oni', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#e52b38', swatch: 'linear-gradient(135deg, #14080a 0%, #a81020 48%, #f0b842 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'desert_strike', name: '沙漠特种', en: 'Desert Strike', rarity: 'rare', rarityLabel: '受限',
      color: '#d2b27c', swatch: 'linear-gradient(135deg, #504638 0%, #a88f64 46%, #dec798 78%, #26221c 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },
    {
      id: 'prismatic', name: '全息珠光', en: 'Prismatic Pearl', rarity: 'epic', rarityLabel: '保密',
      color: '#c98aff', swatch: 'linear-gradient(135deg, #48e6ff 0%, #b574ff 48%, #ff7ec8 78%, #f2f8ff 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放', animated: false,
    },

    // -------- v5.0 新增 4 款实时 GPU 动态流光 Shader 涂装 --------
    {
      id: 'magma', name: '黑曜熔岩', en: 'Obsidian Magma', rarity: 'legendary', rarityLabel: '动态流光',
      color: '#ff521a', swatch: 'linear-gradient(135deg, #140c0a 0%, #8f1d08 42%, #ff6b18 76%, #ffe066 100%)',
      unlockType: 'honor', unlockDesc: '任意武器达到大师阶（300杀）或完成荣耀合约解锁', animated: true,
    },
    {
      id: 'singularity', name: '星穹奇点', en: 'Cosmic Singularity', rarity: 'mythic', rarityLabel: '动态违禁',
      color: '#8f5cff', swatch: 'linear-gradient(135deg, #08041c 0%, #3a1994 42%, #9a38ff 72%, #3cf2ff 100%)',
      unlockType: 'honor', unlockDesc: '通关星环身法圣殿或达成高阶军衔解锁', animated: true,
    },
    {
      id: 'biovenom', name: '异变毒液', en: 'Biohazard Venom', rarity: 'legendary', rarityLabel: '动态生化',
      color: '#34ff6e', swatch: 'linear-gradient(135deg, #09140c 0%, #0d4a22 45%, #2cff64 82%, #ccff42 100%)',
      unlockType: 'honor', unlockDesc: '异变感染模式累计击杀/生存成就解锁', animated: true,
    },
    {
      id: 'royal_aurora', name: '极光统帅', en: 'Royal Aurora', rarity: 'mythic', rarityLabel: '统帅限定',
      color: '#ffd85e', swatch: 'linear-gradient(135deg, #1b2858 0%, #24d8b8 32%, #a854ff 64%, #ffe26a 100%)',
      unlockType: 'admin', unlockDesc: '管理员定向授予 / 最高统帅元帅专属流光涂装', animated: true,
    },
    // -------- AI PBR 工坊新增 3 款火星/星际科幻涂装（全部免费） --------
    {
      id: 'mars_forge', name: '火星陨铁', en: 'Mars Forge', rarity: 'mythic', rarityLabel: '违禁',
      color: '#ff4c24', swatch: 'linear-gradient(135deg, #161318 0%, #3a1814 45%, #ff4c24 78%, #ffb238 100%)',
      unlockType: 'free', unlockDesc: 'AI PBR 工坊免费开放', animated: false,
    },
    {
      id: 'nebula_carbon', name: '星云锻造碳', en: 'Nebula Carbon', rarity: 'legendary', rarityLabel: '隐秘',
      color: '#7c6bff', swatch: 'linear-gradient(135deg, #0e1017 0%, #30245e 42%, #7c6bff 72%, #2ae6ff 100%)',
      unlockType: 'free', unlockDesc: 'AI PBR 工坊免费开放', animated: false,
    },
    {
      id: 'orbital_white', name: '轨道钛合金', en: 'Orbital Titanium', rarity: 'epic', rarityLabel: '保密',
      color: '#6ce4ff', swatch: 'linear-gradient(135deg, #f2f6fb 0%, #cfd8e4 46%, #4a5568 74%, #6ce4ff 100%)',
      unlockType: 'free', unlockDesc: 'AI PBR 工坊免费开放', animated: false,
    },
  ];

  // -------- Batch 6 C05: 3 款回合动态反应涂装（跟随击杀/回合状态 0..3 阶演变，回合结束恢复 0 阶） --------
  const REACTIVE_LIST = [
    {
      id: 'reactive_ember', name: '炽焰反应堆', en: 'Reactive Ember', rarity: 'mythic', rarityLabel: '动态反应',
      color: '#ff6422', swatch: 'linear-gradient(135deg, #161418 0%, #4a1e12 45%, #ff5a18 76%, #ffd66b 100%)',
      unlockType: 'free', unlockDesc: 'C05 反应涂装 · 随单回合击杀升温蜕变', animated: true, reactive: true,
    },
    {
      id: 'reactive_plasma', name: '电浆脉动', en: 'Reactive Plasma', rarity: 'mythic', rarityLabel: '动态反应',
      color: '#2ce6ff', swatch: 'linear-gradient(135deg, #0c1420 0%, #103a66 45%, #20d8ff 76%, #a882ff 100%)',
      unlockType: 'free', unlockDesc: 'C05 反应涂装 · 随单回合击杀过载充能', animated: true, reactive: true,
    },
    {
      id: 'reactive_prism', name: '棱镜共鸣', en: 'Reactive Prism', rarity: 'mythic', rarityLabel: '动态反应',
      color: '#c27cff', swatch: 'linear-gradient(135deg, #12151f 0%, #24485c 42%, #9a5cff 74%, #5ef2d6 100%)',
      unlockType: 'free', unlockDesc: 'C05 反应涂装 · 随单回合击杀折射光谱', animated: true, reactive: true,
    },
  ];

  const ALL_LIST = LIST.concat(REACTIVE_LIST);

  const CHARMS = [
    {
      id: 'none', name: '无挂件', en: 'None', rarity: 'common', color: '#78808c',
      unlockType: 'free', unlockDesc: '不佩戴挂件',
    },
    {
      id: 'charm_karambit', name: '微型金爪刀', en: 'Mini Gold Karambit', rarity: 'epic', color: '#f2c34d',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
    },
    {
      id: 'charm_mars', name: '火星探测舱', en: 'Mars Orbiter Pod', rarity: 'rare', color: '#ff7c3a',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
    },
    {
      id: 'charm_he', name: '黄金高爆雷', en: 'Golden HE Frag', rarity: 'epic', color: '#e8b838',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
    },
    {
      id: 'charm_dice', name: '全息骰子', en: 'Holo Tactical Die', rarity: 'rare', color: '#38e8ff',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
    },
    {
      id: 'charm_virus', name: '生化病毒瓶', en: 'Bio-Virus Vial', rarity: 'legendary', color: '#3eff6a',
      unlockType: 'honor', unlockDesc: '异变感染模式成就解锁',
    },
    {
      id: 'charm_crown', name: '统帅皇冠', en: 'Marshal Crown', rarity: 'mythic', color: '#ffd85e',
      unlockType: 'admin', unlockDesc: '管理员定向授予 / 最高统帅专属挂件',
    },
  ];

  const BY_ID = Object.fromEntries(ALL_LIST.map((s) => [s.id, s]));
  const CHARM_BY_ID = Object.fromEntries(CHARMS.map((c) => [c.id, c]));
  const SPEC_CACHE = {};
  const MAT_CACHE = {};
  const UPGRADE_LISTENERS = new Set();
  const FLOW_SKIN_IDS = new Set([
    'asiimov', 'fade', 'dragon', 'doppler', 'printstream', 'cyber', 'arctic', 'gold',
    'mars_forge', 'nebula_carbon', 'orbital_white',
  ]);
  const EMISSIVE_FLOW_SKINS = new Set(['cyber', 'mars_forge', 'orbital_white']);
  const REACTIVE_IDS = new Set(['reactive_ember', 'reactive_plasma', 'reactive_prism']);
  const ANIM_MATS = [];
  const ANIM_NORM_CACHE = {};
  const _sharedTimeUniform = { value: 0 };
  const _sharedReactiveUniform = { value: 0 };
  let _wearMaskCanvas = null;
  let _sharedRawMetal = null;
  let _animTime = 0;
  let _reactiveStage = 0;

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

  const rCol = (v) => {
    const c = Math.max(10, Math.min(255, Math.round(v * 255)));
    return `rgb(${c},${c},${c})`;
  };

  // 共享金属磨损划痕底纹（512px 锐利划痕，用于按 wear 实时合成掉漆露底质感）
  function getWearMaskCanvas() {
    if (_wearMaskCanvas) return _wearMaskCanvas;
    const s = 512;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    g.clearRect(0, 0, s, s);
    // 细密金属刮擦线
    for (let i = 0; i < 240; i++) {
      const x = hash2(i, 1, 7701) * s;
      const y = hash2(i, 2, 7701) * s;
      const len = 14 + hash2(i, 3, 7701) * 58;
      const ang = (hash2(i, 4, 7701) - 0.5) * 0.85;
      const lw = 0.8 + hash2(i, 5, 7701) * 2.0;
      const v = Math.round(115 + hash2(i, 6, 7701) * 80);
      g.strokeStyle = `rgba(${v},${v + 4},${v + 10},0.85)`;
      g.lineWidth = lw;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      g.stroke();
    }
    // 边角掉漆块
    for (let i = 0; i < 85; i++) {
      const x = hash2(i, 1, 7799) * s;
      const y = hash2(i, 2, 7799) * s;
      const rx = 6 + hash2(i, 3, 7799) * 24;
      const ry = 3 + hash2(i, 4, 7799) * 12;
      const v = Math.round(74 + hash2(i, 5, 7799) * 58);
      g.fillStyle = `rgba(${v},${v + 2},${v + 5},0.72)`;
      g.beginPath();
      g.moveTo(x - rx, y);
      g.lineTo(x - rx * 0.3, y - ry);
      g.lineTo(x + rx, y - ry * 0.4);
      g.lineTo(x + rx * 0.5, y + ry);
      g.closePath();
      g.fill();
    }
    _wearMaskCanvas = c;
    return c;
  }

  function applyWearToMap(baseTex, wear) {
    if (!baseTex || !baseTex.image || wear <= 0.01) return baseTex;
    const src = baseTex.image;
    const s = src.width || 256;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0, s, s);
    // 叠加战损褪色与金属刮擦露底
    const wNorm = clamp(wear / 0.75, 0, 1);
    g.save();
    g.globalAlpha = clamp(wNorm * 0.85, 0, 0.85);
    g.drawImage(getWearMaskCanvas(), 0, 0, s, s);
    if (wNorm > 0.35) {
      g.globalAlpha = clamp((wNorm - 0.35) * 0.7, 0, 0.45);
      g.translate(s * 0.5, s * 0.5);
      g.rotate(0.65);
      g.drawImage(getWearMaskCanvas(), -s * 0.6, -s * 0.6, s * 1.2, s * 1.2);
    }
    g.restore();
    // 高磨损边缘微暗氧化尘迹
    if (wNorm > 0.25) {
      g.fillStyle = `rgba(26,24,22,${(wNorm * 0.22).toFixed(3)})`;
      g.fillRect(0, 0, s, s);
    }
    return configTex(new THREE.CanvasTexture(c), true);
  }

  function getRawMetalMat() {
    if (_sharedRawMetal) return _sharedRawMetal;
    const gm = (typeof Tex !== 'undefined' && Tex.gun && Tex.gun.metal) || null;
    _sharedRawMetal = new THREE.MeshStandardMaterial({
      color: 0x262b33,
      map: gm && gm.map ? gm.map : null,
      normalMap: gm ? (gm.normalMap || gm.normal || null) : null,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughnessMap: gm ? (gm.roughnessMap || gm.roughness || null) : null,
      metalness: 0.90,
      roughness: 0.36,
      envMapIntensity: 1.48,
    });
    return _sharedRawMetal;
  }

  // -------------------- 动态 PBR 皮肤专属 512px 法线贴图（保留真实高光与立体雕刻感） --------------------
  function getAnimatedNormalMap(id) {
    if (ANIM_NORM_CACHE[id]) return ANIM_NORM_CACHE[id];
    const NS = 512;
    let tex = null;
    if (id === 'magma') {
      // 玄武岩熔裂浮雕法线
      tex = mkNormalFromHeight(NS, (g, s) => {
        const k = s / 256;
        g.fillStyle = '#929292';
        g.fillRect(0, 0, s, s);
        for (let i = 0; i < 36; i++) {
          let x = hash2(i, 1, 9101) * s;
          let y = hash2(i, 2, 9101) * s;
          g.strokeStyle = i % 3 === 0 ? '#242424' : '#4a4a4a';
          g.lineWidth = (1.6 + hash2(i, 3, 9101) * 2.6) * k;
          g.beginPath();
          g.moveTo(x, y);
          for (let j = 0; j < 7; j++) {
            x += (hash2(i, 10 + j, 9101) - 0.5) * 44 * k;
            y += (hash2(i, 20 + j, 9101) - 0.5) * 44 * k;
            g.lineTo(x, y);
          }
          g.stroke();
        }
      }, 2.8, 0.055);
    } else if (id === 'biovenom') {
      // 六边形碳纤装甲微浮雕法线
      tex = mkNormalFromHeight(NS, (g, s) => {
        g.fillStyle = '#707070';
        g.fillRect(0, 0, s, s);
        const cols = 18, rows = 18;
        const dx = s / cols, dy = s / rows;
        g.strokeStyle = '#d4d4d4';
        g.lineWidth = Math.max(1.2, s / 256 * 1.4);
        for (let r = -1; r <= rows + 1; r++) {
          const sh = (r & 1) ? dx * 0.5 : 0;
          for (let c = -1; c <= cols + 1; c++) {
            const cx = c * dx + sh, cy = r * dy, rad = dx * 0.44;
            g.beginPath();
            for (let i = 0; i < 6; i++) {
              const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
              const px = cx + Math.cos(a) * rad, py = cy + Math.sin(a) * rad;
              if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
            }
            g.closePath();
            g.stroke();
          }
        }
      }, 2.4, 0.025);
    } else {
      // royal_aurora & singularity: 丝滑锻造大马士革流纹拉丝微法线（零像素马赛克）
      tex = mkNormalFromHeight(NS, (g, s) => {
        const k = s / 256;
        g.fillStyle = '#808080';
        g.fillRect(0, 0, s, s);
        const bands = 22, step = s / bands;
        for (let i = -2; i <= bands + 2; i++) {
          g.strokeStyle = (i & 1) ? '#b6b6b6' : '#525252';
          g.lineWidth = (3.4 + (i % 3) * 1.1) * k;
          g.beginPath();
          const y0 = i * step;
          for (let x = 0; x <= s; x += 6 * k) {
            const ph = (x / s) * Math.PI * 2;
            const y = y0 + (Math.sin(ph * 2 + i * 0.55) * 11 + Math.cos(ph * 3 - i * 0.35) * 4.5) * k;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
      }, 1.8, 0.015);
    }
    return (ANIM_NORM_CACHE[id] = tex);
  }

  // -------------------- MeshStandardMaterial.onBeforeCompile 真 PBR 动态流光引擎 --------------------
  // 完整保留 Three.js 物理光照、PMREM 摄影棚 HDR 环境反射、ACES 色调映射与 512px 法线立体浮雕！
  const ANIM_NOISE_GLSL = `
    float sk_hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }
    float sk_vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = sk_hash21(i);
      float b = sk_hash21(i + vec2(1.0, 0.0));
      float c = sk_hash21(i + vec2(0.0, 1.0));
      float d = sk_hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }
    float sk_fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
      for (int i = 0; i < 4; i++) {
        v += a * sk_vnoise(p);
        p = rot * p * 2.04;
        a *= 0.5;
      }
      return v;
    }
    float sk_wearMask(vec2 uv, float wear) {
      if (wear <= 0.01) return 0.0;
      float s1 = sk_vnoise(vec2(uv.x * 32.0, uv.y * 7.0));
      float s2 = sk_fbm(uv * 11.0 + vec2(3.1, 7.4));
      float chip = smoothstep(0.76 - wear * 0.62, 0.88 - wear * 0.58, s2 * 0.72 + s1 * 0.35);
      return clamp(chip * clamp(wear * 1.45, 0.0, 1.0), 0.0, 0.90);
    }
  `;

  function buildAnimatedShaderMat(id, wear, isBlade) {
    let bodyGlsl = '';
    let baseMetal = 0.86;
    let baseRough = 0.24;
    let envI = 1.65;
    let normScale = 0.34;

    if (id === 'magma') {
      // 黑曜熔岩：暗黑玄武岩熔甲（强金属微光与真实法线起伏）+ 锐利炽白-熔橙-深红岩浆裂缝
      baseMetal = 0.58;
      baseRough = 0.52;
      envI = 1.48;
      normScale = 0.44;
      bodyGlsl = `
        vec2 p = vSkinUv * vec2(5.8, 3.6);
        float q = sk_fbm(p + vec2(uSkinTime * 0.09, -uSkinTime * 0.06));
        float n = sk_fbm(p + vec2(q * 1.75, -q * 1.35) + vec2(-uSkinTime * 0.12, uSkinTime * 0.08));
        float ridge = 1.0 - abs(n * 2.0 - 1.0);
        // 锐利熔岩裂隙（不再是大团模糊橙色块！）
        float crack = smoothstep(0.68, 0.94, ridge);
        float coreHot = smoothstep(0.84, 0.97, ridge);
        float pulse = 0.86 + 0.18 * sin(uSkinTime * 2.4 + q * 6.28);
        float crustTex = sk_fbm(vSkinUv * 18.0);
        vec3 rock = mix(vec3(0.028, 0.028, 0.036), vec3(0.085, 0.078, 0.088), crustTex);
        vec3 lava = mix(vec3(0.78, 0.06, 0.005), vec3(1.0, 0.42, 0.03), crack);
        lava = mix(lava, vec3(1.0, 0.92, 0.56), coreHot);
        skAlb = mix(rock, lava * 0.48, crack);
        skEmi = lava * (crack * 0.95 + coreHot * 1.35) * pulse * mix(1.0, 0.85, uSkinIsBlade);
        skRimCol = vec3(1.0, 0.36, 0.06);
        skRimAmt = 0.14 + crack * 0.28;
        skRough = mix(0.62, 0.16, crack);
        skMetal = mix(0.68, 0.18, crack);
      `;
    } else if (id === 'singularity') {
      // 星穹奇点：深空镜面钛黑金属 + 柔顺旋转星云涡流 + 精细星尘闪烁 + 紫青边缘折射
      baseMetal = 0.92;
      baseRough = 0.18;
      envI = 1.78;
      normScale = 0.24;
      bodyGlsl = `
        vec2 p = (vSkinUv - 0.5) * vec2(3.6, 2.4);
        float r = length(p);
        float ang = atan(p.y, p.x);
        float swirl = ang + 2.1 / (r + 0.42) - uSkinTime * 0.48;
        vec2 sp = vec2(cos(swirl), sin(swirl)) * r;
        float neb = sk_fbm(sp * 2.2 + vec2(uSkinTime * 0.12, -uSkinTime * 0.09));
        float neb2 = sk_fbm(vSkinUv * 6.4 - vec2(uSkinTime * 0.15, uSkinTime * 0.10));
        float ring = smoothstep(0.32, 0.76, sin(r * 8.5 - uSkinTime * 2.0 + neb * 3.8) * 0.5 + 0.5);
        // 细腻无像素感的星点（高斯径向光晕而非方块 floor）
        vec2 starCell = vSkinUv * 42.0;
        vec2 sf = fract(starCell) - 0.5;
        float sSeed = sk_hash21(floor(starCell));
        float star = smoothstep(0.22, 0.0, length(sf)) * step(0.935, sSeed) * (0.45 + 0.55 * sin(uSkinTime * 4.5 + sSeed * 40.0));
        vec3 voidCol = vec3(0.022, 0.018, 0.055);
        vec3 violet = vec3(0.38, 0.12, 0.94);
        vec3 cyan = vec3(0.10, 0.86, 1.0);
        vec3 col = mix(voidCol, violet, smoothstep(0.28, 0.82, neb));
        col = mix(col, cyan, smoothstep(0.58, 0.92, neb2 * ring));
        skAlb = col * 0.82;
        skEmi = violet * neb * 0.34 + cyan * ring * neb2 * 0.68 + vec3(0.90, 0.96, 1.0) * star * 1.9;
        skRimCol = mix(violet, cyan, 0.55);
        skRimAmt = 0.55;
        skRough = mix(0.22, 0.10, ring);
        skMetal = 0.92;
      `;
    } else if (id === 'biovenom') {
      // 异变毒液：六边形深暗碳纤生物甲 + 锐利脉动毒绿血管流光
      baseMetal = 0.72;
      baseRough = 0.34;
      envI = 1.56;
      normScale = 0.42;
      bodyGlsl = `
        vec2 p = vSkinUv * vec2(6.0, 3.8);
        float flow = sk_fbm(p + vec2(uSkinTime * 0.20, sin(vSkinUv.x * 6.28 + uSkinTime * 0.65) * 0.32));
        float vein = 1.0 - abs(sk_fbm(p * 1.45 + vec2(flow * 1.55, -uSkinTime * 0.22)) * 2.0 - 1.0);
        float glow = smoothstep(0.68, 0.95, vein);
        float beat = 0.82 + 0.22 * sin(uSkinTime * 3.4 - vSkinUv.x * 5.2);
        float hex = smoothstep(0.35, 0.65, sin(vSkinUv.x * 78.0) * sin(vSkinUv.y * 78.0));
        vec3 shell = mix(vec3(0.028, 0.044, 0.036), vec3(0.068, 0.105, 0.078), hex);
        vec3 toxic = mix(vec3(0.06, 0.76, 0.22), vec3(0.48, 1.0, 0.24), smoothstep(0.35, 0.9, glow));
        skAlb = mix(shell, toxic * 0.58, glow);
        skEmi = toxic * glow * 1.15 * beat;
        skRimCol = vec3(0.22, 1.0, 0.38);
        skRimAmt = 0.34;
        skRough = mix(0.38, 0.14, glow);
        skMetal = mix(0.76, 0.28, glow);
      `;
    } else if (id === 'reactive_ember') {
      // C05 炽焰反应堆：深炭锻钢基底 + 随 uReactiveStage (0..3) 逐步点亮与扩散的炽热熔脉（严格控制亮度防爆闪/保敌我辨识）
      baseMetal = 0.78;
      baseRough = 0.36;
      envI = 1.52;
      normScale = 0.38;
      bodyGlsl = `
        float st = clamp(uReactiveStage / 3.0, 0.0, 1.0);
        vec2 p = vSkinUv * vec2(5.4, 3.4);
        float q = sk_fbm(p + vec2(uSkinTime * (0.06 + st * 0.14), -uSkinTime * 0.05));
        float n = sk_fbm(p * 1.35 + vec2(q * 1.4, -q * 1.1));
        float ridge = 1.0 - abs(n * 2.0 - 1.0);
        float thresh = mix(0.84, 0.58, st);
        float vein = smoothstep(thresh, min(0.98, thresh + 0.16), ridge);
        float core = smoothstep(0.86, 0.98, ridge) * st;
        float pulse = 0.85 + 0.15 * sin(uSkinTime * (1.8 + st * 3.0) + q * 5.2);
        vec3 baseMetalCol = mix(vec3(0.055, 0.058, 0.068), vec3(0.11, 0.088, 0.082), sk_fbm(vSkinUv * 14.0));
        vec3 emberLow = vec3(0.74, 0.16, 0.03);
        vec3 emberMid = vec3(0.98, 0.44, 0.06);
        vec3 emberHigh = vec3(1.0, 0.84, 0.38);
        vec3 glowCol = mix(emberLow, emberMid, smoothstep(0.0, 0.65, st));
        glowCol = mix(glowCol, emberHigh, core * 0.72);
        float emiStrength = mix(0.12, 1.08, st) * pulse * mix(1.0, 0.85, uSkinIsBlade);
        skAlb = mix(baseMetalCol, glowCol * 0.46, vein * (0.28 + st * 0.52));
        skEmi = glowCol * (vein * 0.78 + core * 0.42) * emiStrength;
        skRimCol = mix(vec3(0.85, 0.28, 0.08), emberHigh, st);
        skRimAmt = 0.10 + st * 0.24;
        skRough = mix(0.42, 0.18, vein * (0.3 + st * 0.7));
        skMetal = mix(0.82, 0.38, vein * st);
      `;
    } else if (id === 'reactive_plasma') {
      // C05 电浆脉动：深钢蓝钛合金 + 随 uReactiveStage (0..3) 加速脉冲的青紫电浆导流纹（严格 GLSL NaN 安全）
      baseMetal = 0.84;
      baseRough = 0.28;
      envI = 1.60;
      normScale = 0.34;
      bodyGlsl = `
        float st = clamp(uReactiveStage / 3.0, 0.0, 1.0);
        vec2 p = vSkinUv * vec2(6.2, 3.8);
        float flow = sk_fbm(p + vec2(uSkinTime * (0.08 + st * 0.24), sin(vSkinUv.x * 6.28 + uSkinTime) * 0.22));
        float arcWave = 0.5 + 0.5 * sin(vSkinUv.x * (16.0 + st * 14.0) - uSkinTime * (1.8 + st * 3.8) + flow * 5.2);
        float conduit = smoothstep(mix(0.84, 0.56, st), 0.96, arcWave);
        float spark = pow(max(conduit, 0.0001), 3.0) * st;
        vec3 alloy = mix(vec3(0.042, 0.060, 0.088), vec3(0.088, 0.115, 0.155), flow);
        vec3 cyanP = vec3(0.10, 0.78, 0.96);
        vec3 violetP = vec3(0.56, 0.36, 1.0);
        vec3 plasmaCol = mix(cyanP, violetP, smoothstep(0.35, 1.0, st) * (0.35 + 0.65 * flow));
        float emiScale = mix(0.14, 1.06, st) * mix(1.0, 0.85, uSkinIsBlade);
        skAlb = mix(alloy, plasmaCol * 0.52, conduit * (0.25 + st * 0.50));
        skEmi = plasmaCol * (conduit * 0.72 + spark * 0.45) * emiScale;
        skRimCol = plasmaCol;
        skRimAmt = 0.12 + st * 0.28;
        skRough = mix(0.32, 0.14, conduit);
        skMetal = mix(0.86, 0.48, conduit * st);
      `;
    } else if (id === 'reactive_prism') {
      // C05 棱镜共鸣：黑曜拉丝镜面 + 随 uReactiveStage (0..3) 逐步展开的全光谱棱镜晶面反射
      baseMetal = 0.92;
      baseRough = 0.20;
      envI = 1.72;
      normScale = 0.26;
      bodyGlsl = `
        float st = clamp(uReactiveStage / 3.0, 0.0, 1.0);
        vec2 p = vSkinUv * vec2(4.4, 2.8);
        float f1 = sk_fbm(p + vec2(uSkinTime * (0.05 + st * 0.16), -uSkinTime * 0.07));
        float facet = 0.5 + 0.5 * sin(p.x * 5.2 - p.y * 4.4 + f1 * 4.8 + uSkinTime * (0.7 + st * 1.4));
        float band = smoothstep(mix(0.76, 0.34, st), 0.96, facet);
        float specT = fract(f1 * 0.9 + facet * 0.45 + st * 0.32 + uSkinTime * 0.06);
        vec3 c0 = vec3(0.14, 0.82, 0.78);
        vec3 c1 = vec3(0.42, 0.46, 0.98);
        vec3 c2 = vec3(0.92, 0.34, 0.76);
        vec3 c3 = vec3(0.96, 0.78, 0.34);
        vec3 prism = mix(c0, c1, smoothstep(0.0, 0.33, specT));
        prism = mix(prism, c2, smoothstep(0.33, 0.66, specT));
        prism = mix(prism, c3, smoothstep(0.66, 1.0, specT));
        vec3 obsidian = mix(vec3(0.048, 0.054, 0.072), vec3(0.11, 0.125, 0.16), f1);
        float shimmer = pow(max(band, 0.0001), 4.0);
        skAlb = mix(obsidian, prism * 0.72, band * (0.24 + st * 0.62));
        skEmi = prism * (band * 0.54 + shimmer * 0.42) * mix(0.10, 0.98, st) * mix(1.0, 0.85, uSkinIsBlade);
        skRimCol = prism;
        skRimAmt = 0.14 + st * 0.30;
        skRough = mix(0.24, 0.10, band);
        skMetal = 0.92;
      `;
    } else {
      // royal_aurora 极光统帅：彻底移除 8-bit 像素方块！
      // 丝绸级全息极光渐变流带 + 香槟鎏金金属珠光 + 连续大马士革波纹高光 + 极光虹彩菲涅尔！
      baseMetal = 0.96;
      baseRough = 0.13;
      envI = 1.88;
      normScale = 0.22;
      bodyGlsl = `
        vec2 p = vSkinUv * vec2(3.2, 2.2);
        float flow1 = sk_fbm(p + vec2(uSkinTime * 0.16, -uSkinTime * 0.08));
        float flow2 = sk_fbm(p * 1.8 - vec2(uSkinTime * 0.12, uSkinTime * 0.14) + flow1 * 1.1);
        float ribbon = 0.5 + 0.5 * sin(p.x * 3.6 + p.y * 2.2 + flow1 * 4.4 - uSkinTime * 0.95);
        float silk = 0.5 + 0.5 * cos(p.x * 2.4 - p.y * 3.1 + flow2 * 3.8 + uSkinTime * 0.72);
        float auroraT = clamp(ribbon * 0.56 + silk * 0.44, 0.0, 1.0);
        vec3 sapphire = vec3(0.11, 0.26, 0.88);
        vec3 emerald  = vec3(0.08, 0.84, 0.76);
        vec3 orchid   = vec3(0.68, 0.28, 0.96);
        vec3 goldC    = vec3(0.98, 0.80, 0.34);
        vec3 aur = mix(sapphire, emerald, smoothstep(0.04, 0.44, auroraT));
        aur = mix(aur, orchid, smoothstep(0.42, 0.76, auroraT));
        aur = mix(aur, goldC, smoothstep(0.72, 0.98, auroraT));
        // 细腻无像素感的丝绒鎏金微闪（平滑高频干涉而非方块格子）
        float shimmer = pow(max(0.0001, sin(vSkinUv.x * 58.0 + flow2 * 8.0 + uSkinTime * 1.8) * cos(vSkinUv.y * 42.0 - flow1 * 7.0)), 6.0);
        vec3 metallicBase = mix(aur * 0.86, goldC, 0.22 + smoothstep(0.66, 0.96, flow2) * 0.36);
        skAlb = metallicBase;
        skEmi = aur * (0.18 + ribbon * 0.20) + goldC * shimmer * 0.32;
        skRimCol = mix(emerald, goldC, ribbon);
        skRimAmt = 0.52;
        skRough = mix(0.18, 0.09, silk);
        skMetal = 0.96;
      `;
    }

    const wearVal = clamp(wear || 0, 0, 0.75);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      normalMap: getAnimatedNormalMap(id),
      normalScale: new THREE.Vector2(normScale, normScale),
      metalness: baseMetal,
      roughness: baseRough,
      envMapIntensity: envI,
    });
    const wearUniform = { value: wearVal };
    const bladeUniform = { value: isBlade ? 1.0 : 0.0 };
    const isReactiveSkin = REACTIVE_IDS.has(id);
    mat.customProgramCacheKey = () => `sandstorm_anim_pbr_${id}_v52`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSkinTime = _sharedTimeUniform;
      shader.uniforms.uSkinWear = wearUniform;
      shader.uniforms.uSkinIsBlade = bladeUniform;
      shader.uniforms.uReactiveStage = _sharedReactiveUniform;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vSkinUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvSkinUv = uv;');

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uSkinTime;
          uniform float uSkinWear;
          uniform float uSkinIsBlade;
          uniform float uReactiveStage;
          varying vec2 vSkinUv;
          ${ANIM_NOISE_GLSL}`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          vec3 skAlb = vec3(0.5);
          vec3 skEmi = vec3(0.0);
          vec3 skRimCol = vec3(1.0);
          float skRimAmt = 0.0;
          float skRough = 0.35;
          float skMetal = 0.85;
          ${bodyGlsl}
          float skWm = sk_wearMask(vSkinUv, uSkinWear);
          vec3 skRawSteel = vec3(0.28, 0.30, 0.34);
          skAlb = mix(skAlb, skRawSteel, skWm);
          skEmi *= (1.0 - skWm * 0.92);
          skRimAmt *= (1.0 - skWm * 0.80);
          skRough = mix(skRough, 0.60, skWm);
          skMetal = mix(skMetal, 0.88, skWm);
          diffuseColor.rgb = skAlb;`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = clamp(skRough, 0.06, 0.96);`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          metalnessFactor = clamp(skMetal, 0.05, 0.98);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float skNdv = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
          float skFres = pow(max(1.0 - skNdv, 0.0001), 2.5);
          totalEmissiveRadiance += skEmi + skRimCol * skFres * skRimAmt;`,
        );
    };

    mat.uniforms = {
      uTime: _sharedTimeUniform,
      uWear: wearUniform,
      uIsBlade: bladeUniform,
      uReactiveStage: _sharedReactiveUniform,
    };
    mat.userData.isAnimatedSkin = true;
    mat.userData.isReactiveSkin = isReactiveSkin;
    mat.userData.skinId = id;
    ANIM_MATS.push(mat);
    return mat;
  }

  function buildTextures(id) {
    if (SPEC_CACHE[id]) return SPEC_CACHE[id];
    // CS2/CF 级锐利纹理分辨率：1024px 矢量反照率 + 512px 精雕法线（绝不回退 256px 模糊贴图）
    const S = 1024;
    const NS = 512;
    let spec = null;

    // -------------------- 1. 二西莫夫 (Asiimov) --------------------
    if (id === 'asiimov') {
      const drawLayout = (g, s, mode) => {
        const k = s / 256;
        g.fillStyle = mode === 'alb' ? '#f2f4f8' : mode === 'rgh' ? rCol(0.34) : '#8e8e8e';
        g.fillRect(0, 0, s, s);
        if (mode === 'alb') {
          const wg = g.createLinearGradient(0, 0, 0, s);
          wg.addColorStop(0, 'rgba(255,255,255,0.20)');
          wg.addColorStop(0.5, 'rgba(218,224,234,0.12)');
          wg.addColorStop(1, 'rgba(255,255,255,0.18)');
          g.fillStyle = wg; g.fillRect(0, 0, s, s);
        }
        // 高对比度 CS2 科幻橙几何切面（统一整枪 UV 下自枪托斜切至护木）
        if (mode === 'alb') {
          const og = g.createLinearGradient(0, 0, s, 0);
          og.addColorStop(0, '#ff590c'); og.addColorStop(0.5, '#ff741e'); og.addColorStop(1, '#ff560a');
          g.fillStyle = og;
        } else {
          g.fillStyle = mode === 'rgh' ? rCol(0.24) : '#9e9e9e';
        }
        g.beginPath();
        g.moveTo(0, 18 * k); g.lineTo(144 * k, 18 * k); g.lineTo(100 * k, 96 * k); g.lineTo(0, 96 * k);
        g.closePath(); g.fill();
        g.beginPath();
        g.moveTo(164 * k, 126 * k); g.lineTo(s, 126 * k); g.lineTo(s, 198 * k); g.lineTo(122 * k, 198 * k);
        g.closePath(); g.fill();
        g.fillRect(0, 6 * k, s, 4.5 * k);
        // 哑光炭黑装甲块与斜切条带
        g.fillStyle = mode === 'alb' ? '#14171d' : mode === 'rgh' ? rCol(0.64) : '#6a6a6a';
        g.beginPath();
        g.moveTo(152 * k, 18 * k); g.lineTo(226 * k, 18 * k); g.lineTo(182 * k, 96 * k); g.lineTo(108 * k, 96 * k);
        g.closePath(); g.fill();
        g.fillRect(0, 208 * k, s, 48 * k);
        g.beginPath();
        g.moveTo(26 * k, 126 * k); g.lineTo(98 * k, 126 * k); g.lineTo(80 * k, 156 * k); g.lineTo(8 * k, 156 * k);
        g.closePath(); g.fill();
        // 精雕机甲分缝槽（立体法线凹线）
        g.strokeStyle = mode === 'alb' ? 'rgba(18,22,28,0.52)' : mode === 'rgh' ? rCol(0.84) : '#222222';
        g.lineWidth = 2.0 * k;
        g.beginPath();
        g.moveTo(0, 110 * k); g.lineTo(s, 110 * k);
        g.moveTo(0, 206 * k); g.lineTo(s, 206 * k);
        g.moveTo(148 * k, 18 * k); g.lineTo(104 * k, 96 * k);
        g.moveTo(156 * k, 126 * k); g.lineTo(116 * k, 198 * k);
        g.stroke();
        // 科幻六角散热孔阵列 + 警示斜杠 + 精密十字靶标
        for (let r = 0; r < 2; r++) {
          for (let c = 0; c < 4; c++) {
            const hx = (128 + c * 11 + r * 5) * k;
            const hy = (36 + r * 11) * k;
            g.fillStyle = mode === 'alb' ? '#161920' : mode === 'rgh' ? rCol(0.82) : '#2c2c2c';
            g.beginPath(); g.arc(hx, hy, 2.8 * k, 0, Math.PI * 2); g.fill();
          }
        }
        if (mode === 'alb') {
          g.fillStyle = '#ff6214';
          for (let i = 0; i < 7; i++) {
            const tx = (16 + i * 11) * k;
            g.beginPath();
            g.moveTo(tx, 222 * k); g.lineTo(tx + 5 * k, 222 * k); g.lineTo(tx + 1 * k, 240 * k); g.lineTo(tx - 4 * k, 240 * k);
            g.closePath(); g.fill();
          }
          // 细锐白/黑科技编号条与精密十字准星印记
          g.fillStyle = '#eef2f8';
          g.fillRect(108 * k, 226 * k, 28 * k, 3 * k);
          g.fillRect(108 * k, 233 * k, 16 * k, 2 * k);
          g.strokeStyle = '#14171d'; g.lineWidth = 2.0 * k;
          const cx = 216 * k, cy = 160 * k;
          g.beginPath();
          g.moveTo(cx - 10 * k, cy); g.lineTo(cx + 10 * k, cy);
          g.moveTo(cx, cy - 10 * k); g.lineTo(cx, cy + 10 * k);
          g.stroke();
          g.beginPath(); g.arc(cx, cy, 5.5 * k, 0, Math.PI * 2); g.stroke();
          drawMicroFlakes(g, s, 420, 4101, 0.12);
        }
        for (const [rx, ry] of [[24, 178], [236, 56], [194, 232], [58, 178]]) {
          g.fillStyle = mode === 'alb' ? '#363b45' : mode === 'rgh' ? rCol(0.30) : '#303030';
          g.beginPath(); g.arc(rx * k, ry * k, 2.8 * k, 0, Math.PI * 2); g.fill();
        }
      };
      const map = mkTex(S, (g, s) => drawLayout(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawLayout(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawLayout(g, s, 'hgt'), 2.4, 0.025);
      spec = { map, roughnessMap, normalMap, normalScale: 0.36, accentColor: 0x181b22, trimColor: 0xff6614, metal: 0.30, rough: 1.0, bladeRough: 0.52, env: 1.28 };
    }

    // -------------------- 2. 渐变之色 (Fade) --------------------
    else if (id === 'fade') {
      const map = mkTex(S, (g, s) => {
        const gr = g.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0.00, '#4c22e8');
        gr.addColorStop(0.22, '#9e22c8');
        gr.addColorStop(0.44, '#e62486');
        gr.addColorStop(0.66, '#ff6e2e');
        gr.addColorStop(0.84, '#ffda48');
        gr.addColorStop(1.00, '#4c22e8');
        g.fillStyle = gr; g.fillRect(0, 0, s, s);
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
      spec = { map, roughnessMap, normalScale: 0.22, accentColor: 0x261a38, trimColor: 0xe64694, metal: 0.96, rough: 1.0, bladeRough: 0.68, env: 1.78 };
    }

    // -------------------- 3. 炽焰龙纹 (Dragon Lore) --------------------
    else if (id === 'dragon') {
      const drawDragon = (g, s, mode) => {
        const k = s / 256;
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
            g.fillStyle = '#5c1404'; g.fill();
            g.strokeStyle = '#ff8c24'; g.lineWidth = 2.6 * k; g.stroke();
          }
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
      spec = {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.36, accentColor: 0x3b210c, trimColor: 0xdca43a, metal: 0.68, rough: 1.0, bladeRough: 0.68,
        emissive: 0xffffff, emissiveIntensity: 1.15, env: 1.35,
      };
    }

    // -------------------- 4. 多普勒蓝宝石 (Doppler Sapphire) --------------------
    else if (id === 'doppler') {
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
          g.strokeStyle = !isRough ? (odd ? 'rgba(135,230,255,0.26)' : 'rgba(3,12,42,0.42)') : (odd ? rCol(0.09) : rCol(0.22));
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
      spec = { map, roughnessMap, normalScale: 0.20, accentColor: 0x0b1c48, trimColor: 0x2a8cff, metal: 0.96, rough: 1.0, bladeRough: 0.68, env: 1.84 };
    }

    // -------------------- 5. 印花集 (Printstream) --------------------
    else if (id === 'printstream') {
      const drawPrint = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.00, '#f6f8fc');
          gr.addColorStop(0.30, '#e8f1fb');
          gr.addColorStop(0.55, '#f6ebf8');
          gr.addColorStop(0.80, '#e6effa');
          gr.addColorStop(1.00, '#f6f8fc');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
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
        if (mode !== 'emi') {
          g.fillStyle = mode === 'alb' ? '#14161b' : mode === 'rgh' ? rCol(0.70) : '#6c6c6c';
          g.fillRect(0, 186 * k, s, 70 * k);
          g.strokeStyle = mode === 'alb' ? 'rgba(20,24,30,0.32)' : mode === 'rgh' ? rCol(0.82) : '#282828';
          g.lineWidth = 2.2 * k;
          g.beginPath();
          g.moveTo(0, 186 * k); g.lineTo(s, 186 * k);
          g.moveTo(0, 110 * k); g.lineTo(s, 110 * k);
          g.stroke();
        }
        if (mode === 'alb') {
          g.strokeStyle = '#14161b'; g.lineWidth = 4.2 * k;
          for (const [cx, cy] of [[56, 56], [192, 144]]) {
            g.beginPath();
            g.moveTo((cx - 13) * k, (cy - 13) * k); g.lineTo((cx + 13) * k, (cy + 13) * k);
            g.moveTo((cx + 13) * k, (cy - 13) * k); g.lineTo((cx - 13) * k, (cy + 13) * k);
            g.stroke();
          }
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
      spec = {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.28, accentColor: 0x14161c, trimColor: 0xdce6f5, metal: 0.40, rough: 1.0, bladeRough: 0.58,
        emissive: 0xffffff, emissiveIntensity: 0.58, env: 1.48,
      };
    }

    // -------------------- 6. 赛博霓虹 (Cyber Neon) --------------------
    else if (id === 'cyber') {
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
        trace([[0, 64], [72, 64], [108, 100], [180, 100], [216, 64], [256, 64]], '#10d8ff', '#a8ffff', 3.6);
        trace([[0, 32], [44, 32], [64, 52], [64, 64]], '#10c4ee', '#78f8ff', 2.0);
        trace([[144, 100], [144, 118], [164, 138], [192, 138]], '#10c4ee', '#78f8ff', 2.0);
        trace([[224, 32], [256, 32]], '#10c4ee', '#78f8ff', 2.0);
        trace([[0, 184], [84, 184], [116, 152], [192, 152], [224, 184], [256, 184]], '#ff1cb4', '#ffb4ec', 3.4);
        trace([[0, 224], [56, 224], [76, 204], [132, 204], [152, 224], [256, 224]], '#e41ca0', '#ff8ee0', 1.9);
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
      const map = mkTex(S, (g, s) => { g.fillStyle = '#090e17'; g.fillRect(0, 0, s, s); drawHexGrid(g, s, 'alb'); drawCircuits(g, s, 'alb'); }, true);
      const roughnessMap = mkTex(S, (g, s) => { g.fillStyle = rCol(0.42); g.fillRect(0, 0, s, s); drawHexGrid(g, s, 'rgh'); drawCircuits(g, s, 'rgh'); }, false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => { g.fillStyle = '#686868'; g.fillRect(0, 0, s, s); drawHexGrid(g, s, 'hgt'); drawCircuits(g, s, 'hgt'); }, 2.4, 0.025);
      const emissiveMap = mkTex(S, (g, s) => { g.fillStyle = '#000000'; g.fillRect(0, 0, s, s); drawCircuits(g, s, 'emi'); }, true);
      spec = {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.34, accentColor: 0x0f1726, trimColor: 0x16d8ff, metal: 0.72, rough: 1.0, bladeRough: 0.62,
        emissive: 0xffffff, emissiveIntensity: 2.35, env: 1.26,
      };
    }

    // -------------------- 7. 极地雪迷彩 (Arctic Frost) --------------------
    else if (id === 'arctic') {
      const drawArctic = (g, s, isRough) => {
        g.fillStyle = isRough ? rCol(0.56) : '#e2ebf5';
        g.fillRect(0, 0, s, s);
        const cols = ['#a8c3de', '#4f6985', '#f3f8fe', '#7596b8', '#2f435a'];
        const roVals = [0.34, 0.50, 0.62, 0.30, 0.58];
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
        if (!isRough) drawMicroFlakes(g, s, 700, 4701, 0.24, '230,248,255');
        else drawMicroFlakes(g, s, 600, 4701, 0.45, '32,32,32');
      };
      const map = mkTex(S, (g, s) => drawArctic(g, s, false), true);
      const roughnessMap = mkTex(S, (g, s) => drawArctic(g, s, true), false);
      spec = { map, roughnessMap, normalScale: 0.32, accentColor: 0x35495f, trimColor: 0x9ec6eb, metal: 0.28, rough: 1.0, bladeRough: 0.52, env: 1.08 };
    }

    // -------------------- 8. 鎏金纪念 (Souvenir Gold) --------------------
    else if (id === 'gold') {
      const drawGold = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.00, '#b27b14');
          gr.addColorStop(0.25, '#ecbf48');
          gr.addColorStop(0.50, '#ffea8c');
          gr.addColorStop(0.75, '#d69c22');
          gr.addColorStop(1.00, '#b27b14');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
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
      spec = { map, roughnessMap, normalMap, normalScale: 0.30, accentColor: 0x7a5110, trimColor: 0xf4cd56, metal: 0.97, rough: 1.0, bladeRough: 0.78, env: 1.60 };
    }

    // -------------------- 9. 表面淬火 661 (Case Hardened) --------------------
    else if (id === 'case_hardened') {
      const drawCH = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          // 661 蓝顶高饱和热处理金属底
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.0, '#1e5fd6');
          gr.addColorStop(0.32, '#4cb8ff');
          gr.addColorStop(0.54, '#c89b44');
          gr.addColorStop(0.74, '#7d4bc6');
          gr.addColorStop(1.0, '#1e5fd6');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.24); g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#848484'; g.fillRect(0, 0, s, s);
        }
        // 热处理油淬斑块（3×3 无缝环形平铺）
        const palette = [
          ['#2886f8', 0.16], ['#52ccff', 0.14], ['#6b3ec2', 0.24],
          ['#cfa24c', 0.32], ['#9c6e26', 0.38], ['#1a46a8', 0.18],
        ];
        for (let i = 0; i < 42; i++) {
          const [col, ro] = palette[i % palette.length];
          const x = hash2(i, 1, 5101) * s;
          const y = hash2(i, 2, 5101) * s;
          const r = (22 + hash2(i, 3, 5101) * 44) * k;
          for (let ox = -s; ox <= s; ox += s) {
            for (let oy = -s; oy <= s; oy += s) {
              if (mode === 'alb') {
                const rg = g.createRadialGradient(x + ox, y + oy, r * 0.1, x + ox, y + oy, r);
                rg.addColorStop(0, col);
                rg.addColorStop(0.7, col);
                rg.addColorStop(1, 'rgba(30,90,200,0)');
                g.fillStyle = rg;
              } else if (mode === 'rgh') {
                g.fillStyle = rCol(ro);
              } else {
                g.fillStyle = (i & 1) ? '#989898' : '#707070';
              }
              g.beginPath(); g.arc(x + ox, y + oy, r, 0, Math.PI * 2); g.fill();
            }
          }
        }
        // 氧化斑驳晕纹与金属微刷纹
        if (mode === 'alb') {
          for (let y = 0; y < s; y += Math.max(2, s / 128)) {
            g.fillStyle = `rgba(255,255,255,${(0.03 + hash2(0, y, 5119) * 0.05).toFixed(3)})`;
            g.fillRect(0, y, s, 1);
          }
          drawMicroFlakes(g, s, 950, 5133, 0.24, '220,242,255');
        }
      };
      const map = mkTex(S, (g, s) => drawCH(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawCH(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawCH(g, s, 'hgt'), 1.8, 0.05);
      spec = { map, roughnessMap, normalMap, normalScale: 0.24, accentColor: 0x223862, trimColor: 0x4db8ff, metal: 0.94, rough: 1.0, bladeRough: 0.68, env: 1.56 };
    }

    // -------------------- 10. 锻造大马士革 (Damascus Carbon) --------------------
    else if (id === 'damascus') {
      const drawDamascus = (g, s, mode) => {
        const k = s / 256;
        g.fillStyle = mode === 'alb' ? '#363b45' : mode === 'rgh' ? rCol(0.32) : '#787878';
        g.fillRect(0, 0, s, s);
        const layers = 26;
        const step = s / layers;
        for (let i = -3; i <= layers + 3; i++) {
          const bright = (i & 1) === 0;
          if (mode === 'alb') {
            g.strokeStyle = bright ? '#c8d1de' : '#1d2129';
          } else if (mode === 'rgh') {
            g.strokeStyle = bright ? rCol(0.16) : rCol(0.52);
          } else {
            g.strokeStyle = bright ? '#c4c4c4' : '#3a3a3a';
          }
          g.lineWidth = (bright ? 3.8 : 4.6) * k;
          g.beginPath();
          const y0 = i * step;
          for (let x = 0; x <= s; x += 4 * k) {
            const ph = (x / s) * Math.PI * 2;
            const y = y0 + (Math.sin(ph * 2 + i * 0.45) * 14 + Math.cos(ph * 4 - i * 0.3) * 5 + Math.sin(ph * 6 + i * 0.8) * 2.2) * k;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
        if (mode === 'alb') drawMicroFlakes(g, s, 600, 5209, 0.16, '220,232,248');
      };
      const map = mkTex(S, (g, s) => drawDamascus(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawDamascus(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawDamascus(g, s, 'hgt'), 2.6, 0.025);
      spec = { map, roughnessMap, normalMap, normalScale: 0.34, accentColor: 0x20242c, trimColor: 0x9aa6b8, metal: 0.92, rough: 1.0, bladeRough: 0.70, env: 1.44 };
    }

    // -------------------- 11. 绯红鬼面 (Crimson Oni) --------------------
    else if (id === 'oni_crimson') {
      const drawOni = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          const gr = g.createLinearGradient(0, 0, 0, s);
          gr.addColorStop(0.0, '#16090c');
          gr.addColorStop(0.45, '#520a14');
          gr.addColorStop(0.82, '#8c0e1c');
          gr.addColorStop(1.0, '#16090c');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.32); g.fillRect(0, 0, s, s);
        } else if (mode === 'hgt') {
          g.fillStyle = '#686868'; g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#000000'; g.fillRect(0, 0, s, s);
        }
        // 青海波鎏金浮雕纹（无缝平铺）
        if (mode !== 'emi') {
          const cell = 32 * k, rows = Math.round(s / (cell * 0.5)), cols = Math.round(s / cell);
          for (let r = -1; r <= rows + 1; r++) {
            const shift = (r & 1) ? cell * 0.5 : 0;
            const cy = r * cell * 0.5;
            for (let c = -1; c <= cols + 1; c++) {
              const cx = c * cell + shift;
              for (const rad of [0.46, 0.31, 0.16]) {
                g.strokeStyle = mode === 'alb' ? 'rgba(244,188,68,0.42)' : mode === 'rgh' ? rCol(0.18) : '#b8b8b8';
                g.lineWidth = 1.6 * k;
                g.beginPath(); g.arc(cx, cy, cell * rad, Math.PI, Math.PI * 2); g.stroke();
              }
            }
          }
        }
        // 猩红斜切鬼牙饰带 + 炽金双瞳徽记
        g.beginPath();
        g.moveTo(0, 122 * k); g.lineTo(s, 86 * k); g.lineTo(s, 146 * k); g.lineTo(0, 182 * k);
        g.closePath();
        if (mode === 'alb') {
          g.fillStyle = '#c41424'; g.fill();
          g.strokeStyle = '#ffd264'; g.lineWidth = 3.0 * k; g.stroke();
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.20); g.fill();
        } else if (mode === 'hgt') {
          g.fillStyle = '#c8c8c8'; g.fill();
        } else {
          g.strokeStyle = '#ff3624'; g.lineWidth = 2.6 * k; g.stroke();
        }
        // 发光鬼面双瞳（周期对称）
        for (const [ex, ey] of [[86, 136], [164, 114]]) {
          g.beginPath();
          g.moveTo((ex - 16) * k, ey * k);
          g.quadraticCurveTo(ex * k, (ey - 12) * k, (ex + 16) * k, ey * k);
          g.quadraticCurveTo(ex * k, (ey + 9) * k, (ex - 16) * k, ey * k);
          g.closePath();
          if (mode === 'alb') { g.fillStyle = '#ffdf66'; g.fill(); g.strokeStyle = '#1a0608'; g.lineWidth = 2 * k; g.stroke(); }
          else if (mode === 'emi') { g.fillStyle = '#ff9824'; g.fill(); }
          else if (mode === 'hgt') { g.fillStyle = '#ececec'; g.fill(); }
        }
        if (mode === 'alb') drawMicroFlakes(g, s, 420, 5301, 0.16, '255,215,120');
      };
      const map = mkTex(S, (g, s) => drawOni(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawOni(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawOni(g, s, 'hgt'), 2.5, 0.025);
      const emissiveMap = mkTex(S, (g, s) => drawOni(g, s, 'emi'), true);
      spec = {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.34, accentColor: 0x260b10, trimColor: 0xeeb844, metal: 0.56, rough: 1.0, bladeRough: 0.62,
        emissive: 0xffffff, emissiveIntensity: 1.35, env: 1.30,
      };
    }

    // -------------------- 12. 沙漠特种 (Desert Strike) --------------------
    else if (id === 'desert_strike') {
      const drawDesert = (g, s, mode) => {
        const k = s / 256;
        g.fillStyle = mode === 'alb' ? '#b99c6d' : mode === 'rgh' ? rCol(0.66) : '#808080';
        g.fillRect(0, 0, s, s);
        const cols = ['#d8c194', '#8e754e', '#4c4234', '#cbb07f', '#26231e'];
        const roVals = [0.62, 0.68, 0.74, 0.58, 0.78];
        // 数码方块战术迷彩
        const cell = 16 * k, N = Math.round(s / cell);
        for (let gy = 0; gy < N; gy++) {
          for (let gx = 0; gx < N; gx++) {
            const h = hash2(gx, gy, 5401);
            if (h < 0.35) continue;
            const ci = Math.floor(hash2(gx, gy, 5413) * cols.length);
            const wBlocks = hash2(gx, gy, 5423) > 0.55 ? 2 : 1;
            g.fillStyle = mode === 'alb' ? cols[ci] : mode === 'rgh' ? rCol(roVals[ci]) : (ci & 1 ? '#929292' : '#6c6c6c');
            g.fillRect(gx * cell, gy * cell, wBlocks * cell, cell);
          }
        }
        // 战术警示斜纹条 + 编号刻线
        g.strokeStyle = mode === 'alb' ? 'rgba(28,24,18,0.48)' : mode === 'rgh' ? rCol(0.86) : '#303030';
        g.lineWidth = 2.2 * k;
        g.beginPath();
        g.moveTo(0, 128 * k); g.lineTo(s, 128 * k);
        g.moveTo(0, 212 * k); g.lineTo(s, 212 * k);
        g.stroke();
        if (mode === 'alb') {
          g.fillStyle = '#e89b28';
          for (let i = 0; i < 6; i++) {
            const tx = (18 + i * 16) * k;
            g.beginPath();
            g.moveTo(tx, 224 * k); g.lineTo(tx + 7 * k, 224 * k); g.lineTo(tx + 2 * k, 240 * k); g.lineTo(tx - 5 * k, 240 * k);
            g.closePath(); g.fill();
          }
        }
      };
      const map = mkTex(S, (g, s) => drawDesert(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawDesert(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawDesert(g, s, 'hgt'), 2.1, 0.045);
      spec = { map, roughnessMap, normalMap, normalScale: 0.34, accentColor: 0x3b3328, trimColor: 0xd4a652, metal: 0.22, rough: 1.0, bladeRough: 0.56, env: 0.96 };
    }

    // -------------------- 13. 全息珠光 (Prismatic Pearl) --------------------
    else if (id === 'prismatic') {
      const drawPrism = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          const gr = g.createLinearGradient(0, 0, s, s);
          gr.addColorStop(0.0, '#72e8ff');
          gr.addColorStop(0.28, '#b584ff');
          gr.addColorStop(0.56, '#ff8ed4');
          gr.addColorStop(0.82, '#e8f6ff');
          gr.addColorStop(1.0, '#72e8ff');
          g.fillStyle = gr; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.14); g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#808080'; g.fillRect(0, 0, s, s);
        }
        // 多面体晶体折射格
        const cols = 8, rows = 8, dx = s / cols, dy = s / rows;
        const hues = ['#9cf6ff', '#d0a8ff', '#ffaee4', '#eef8ff', '#7ed0ff', '#f8d2ff'];
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const x0 = c * dx, y0 = r * dy;
            const i1 = Math.floor(hash2(c, r, 5501) * hues.length);
            const i2 = Math.floor(hash2(c, r, 5517) * hues.length);
            // 左上三角晶面
            g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0 + dx, y0); g.lineTo(x0, y0 + dy); g.closePath();
            g.fillStyle = mode === 'alb' ? hues[i1] : mode === 'rgh' ? rCol(0.09 + (i1 % 3) * 0.05) : (i1 & 1 ? '#b8b8b8' : '#646464');
            g.fill();
            // 右下三角晶面
            g.beginPath(); g.moveTo(x0 + dx, y0); g.lineTo(x0 + dx, y0 + dy); g.lineTo(x0, y0 + dy); g.closePath();
            g.fillStyle = mode === 'alb' ? hues[i2] : mode === 'rgh' ? rCol(0.11 + (i2 % 3) * 0.05) : (i2 & 1 ? '#cecece' : '#585858');
            g.fill();
            g.strokeStyle = mode === 'alb' ? 'rgba(255,255,255,0.42)' : mode === 'rgh' ? rCol(0.28) : '#383838';
            g.lineWidth = 1.2 * k;
            g.stroke();
          }
        }
        if (mode === 'alb') drawMicroFlakes(g, s, 900, 5531, 0.28, '255,255,255');
      };
      const map = mkTex(S, (g, s) => drawPrism(g, s, 'alb'), true);
      const roughnessMap = mkTex(S, (g, s) => drawPrism(g, s, 'rgh'), false);
      const normalMap = mkNormalFromHeight(NS, (g, s) => drawPrism(g, s, 'hgt'), 2.2, 0.015);
      spec = { map, roughnessMap, normalMap, normalScale: 0.28, accentColor: 0x3b2c5c, trimColor: 0x9cecff, metal: 0.88, rough: 1.0, bladeRough: 0.62, env: 1.62 };
    }

    // -------------------- 18. 火星陨铁 (Mars Forge) --------------------
    else if (id === 'mars_forge') {
      const drawMars = (g, s, mode) => {
        const k = s / 256;
        // 黑曜玄武岩锻打冷暗金属基底
        if (mode === 'alb') {
          g.fillStyle = '#181419'; g.fillRect(0, 0, s, s);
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
      spec = {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.44, accentColor: 0x2a1412, trimColor: 0xff6228, metal: 0.78, rough: 1.0, bladeRough: 0.60,
        emissive: 0xffffff, emissiveIntensity: 2.25, flowEmissiveIntensity: 2.35, flowMetal: 0.86, env: 1.32,
      };
    }

    // -------------------- 19. 星云锻造碳 (Nebula Carbon) --------------------
    else if (id === 'nebula_carbon') {
      const drawNebula = (g, s, mode) => {
        const k = s / 256;
        if (mode === 'alb') {
          g.fillStyle = '#0d0f18'; g.fillRect(0, 0, s, s);
        } else if (mode === 'rgh') {
          g.fillStyle = rCol(0.32); g.fillRect(0, 0, s, s);
        } else {
          g.fillStyle = '#7c7c7c'; g.fillRect(0, 0, s, s);
        }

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
          const neb = g.createLinearGradient(0, 0, s, s);
          neb.addColorStop(0.00, 'rgba(92, 54, 245, 0.34)');
          neb.addColorStop(0.32, 'rgba(32, 198, 255, 0.28)');
          neb.addColorStop(0.62, 'rgba(182, 68, 255, 0.32)');
          neb.addColorStop(1.00, 'rgba(92, 54, 245, 0.34)');
          g.fillStyle = neb; g.fillRect(0, 0, s, s);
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
      spec = {
        map, roughnessMap, normalMap,
        normalScale: 0.36, accentColor: 0x1b1930, trimColor: 0x7c6bff, metal: 0.82, rough: 1.0, bladeRough: 0.62,
        flowMetal: 0.88, env: 1.50,
      };
    }

    // -------------------- 20. 轨道钛合金 (Orbital Titanium) --------------------
    else if (id === 'orbital_white') {
      const drawOrbital = (g, s, mode) => {
        const k = s / 256;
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

        if (mode !== 'emi') {
          g.fillStyle = mode === 'alb' ? '#495364' : mode === 'rgh' ? rCol(0.42) : '#7a7a7a';
          g.fillRect(0, 178 * k, s, 78 * k);
          g.beginPath();
          g.moveTo(0, 26 * k); g.lineTo(96 * k, 26 * k); g.lineTo(74 * k, 58 * k); g.lineTo(0, 58 * k);
          g.closePath(); g.fill();
          g.beginPath();
          g.moveTo(176 * k, 118 * k); g.lineTo(s, 118 * k); g.lineTo(s, 152 * k); g.lineTo(154 * k, 152 * k);
          g.closePath(); g.fill();

          g.strokeStyle = mode === 'alb' ? 'rgba(32,42,58,0.45)' : mode === 'rgh' ? rCol(0.84) : '#262626';
          g.lineWidth = 2.2 * k;
          g.beginPath();
          g.moveTo(0, 96 * k); g.lineTo(s, 96 * k);
          g.moveTo(0, 178 * k); g.lineTo(s, 178 * k);
          g.moveTo(128 * k, 0); g.lineTo(128 * k, 96 * k);
          g.stroke();

          for (const [rx, ry] of [[24, 134], [110, 74], [218, 42], [220, 214], [44, 216]]) {
            g.fillStyle = mode === 'alb' ? '#6d788b' : mode === 'rgh' ? rCol(0.24) : '#3a3a3a';
            g.beginPath(); g.arc(rx * k, ry * k, 3.2 * k, 0, Math.PI * 2); g.fill();
          }
        }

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
      spec = {
        map, roughnessMap, normalMap, emissiveMap,
        normalScale: 0.34, accentColor: 0x3a4352, trimColor: 0x6ce4ff, metal: 0.42, rough: 1.0, bladeRough: 0.56,
        emissive: 0xffffff, emissiveIntensity: 1.75, flowEmissiveIntensity: 1.75, flowMetal: 0.58, env: 1.28,
      };
    }

    if (spec) SPEC_CACHE[id] = spec;
    return spec;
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

  function upgradeWithFlowWebP(id, matSet, spec, wear = 0) {
    if (!FLOW_SKIN_IDS.has(id)) return;
    const promise = (typeof FlowTextureLib !== 'undefined' && typeof FlowTextureLib.loadSkinSet === 'function')
      ? FlowTextureLib.loadSkinSet(id)
      : loadSkinFlowTexturesDirect(id);
    if (!promise || typeof promise.then !== 'function') return;

    promise.then((set) => {
      if (!set || (!set.albedo && !set.normal && !set.mr && !set.emissive)) return;
      const { primary, blade } = matSet;
      const isEmissiveSkin = EMISSIVE_FLOW_SKINS.has(id);
      const w = clamp(Number(wear) || 0, 0, 0.75);
      const wearRoughShift = w * 0.38;
      if (set.albedo) {
        const prevMap = primary.map;
        let alb = set.albedo;
        if (w > 0.01) {
          try { alb = applyWearToMap(set.albedo, w); } catch (e) { alb = set.albedo; }
        }
        primary.map = alb;
        blade.map = alb;
        if (prevMap && prevMap !== spec.map && prevMap !== alb && typeof prevMap.dispose === 'function') {
          try { prevMap.dispose(); } catch (e) { /* noop */ }
        }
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
        primary.roughness = clamp((spec.flowRough != null ? spec.flowRough : 1.0) + wearRoughShift * 0.45, 0.14, 1.0);
        blade.roughnessMap = set.mr;
        blade.roughness = clamp((spec.flowBladeRough != null ? spec.flowBladeRough : (spec.bladeRough || 0.72)) + wearRoughShift * 0.45, 0.12, 1.0);
        if (spec.metal >= 0.4 || spec.flowMetal != null) {
          primary.metalnessMap = set.mr;
          primary.metalness = clamp((spec.flowMetal != null ? spec.flowMetal : Math.min(1.0, Math.max(0.75, spec.metal))) + w * 0.08, 0.15, 1.0);
          blade.metalnessMap = set.mr;
          blade.metalness = 1.0;
        }
      }
      if (isEmissiveSkin && set.emissive) {
        const ei = (spec.flowEmissiveIntensity != null ? spec.flowEmissiveIntensity : (spec.emissiveIntensity || 2.1)) * (1 - w * 0.45);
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

  function quantWear(wear) {
    const w = clamp(Number(wear) || 0, 0, 0.75);
    return Math.round(w * 20) / 20;
  }

  function mats(skinId, wear = 0) {
    const id = BY_ID[skinId] ? skinId : 'default';
    const w = quantWear(wear);
    if (id === 'default') return null;
    const cacheKey = id + ':' + w.toFixed(2);
    if (MAT_CACHE[cacheKey]) return MAT_CACHE[cacheKey];

    const meta = BY_ID[id];
    const gm = (typeof Tex !== 'undefined' && Tex.gun && Tex.gun.metal) || null;
    const gp = (typeof Tex !== 'undefined' && Tex.gun && Tex.gun.poly) || null;
    const metalNormal = gm ? (gm.normalMap || gm.normal || null) : null;
    const metalRough = gm ? (gm.roughnessMap || gm.roughness || null) : null;
    const polyNormal = gp ? (gp.normalMap || gp.normal || null) : metalNormal;
    const polyRough = gp ? (gp.roughnessMap || gp.roughness || null) : metalRough;
    const rawMetal = getRawMetalMat();

    // 实时 GPU 动态流光 / 反应 Shader 皮肤（4 流光 + 3 C05 反应涂装）
    if (meta && meta.animated) {
      const accentPalette = {
        magma: { accent: 0x2a1410, trim: 0xff6218 },
        singularity: { accent: 0x160c38, trim: 0x4ae8ff },
        biovenom: { accent: 0x0f2214, trim: 0x36ff6e },
        royal_aurora: { accent: 0x1d2648, trim: 0xffd85e },
        reactive_ember: { accent: 0x241612, trim: 0xff6422 },
        reactive_plasma: { accent: 0x101d2e, trim: 0x2ce6ff },
        reactive_prism: { accent: 0x1a182b, trim: 0xc27cff },
      }[id] || { accent: 0x1c2028, trim: 0xd0d8e8 };

      const primary = buildAnimatedShaderMat(id, w, false);
      const blade = buildAnimatedShaderMat(id, w, true);
      const accent = new THREE.MeshStandardMaterial({
        color: accentPalette.accent,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.36, 0.36),
        roughnessMap: metalRough,
        metalness: 0.82,
        roughness: clamp(0.38 + w * 0.32, 0.18, 0.92),
        envMapIntensity: 1.15,
      });
      const trim = new THREE.MeshStandardMaterial({
        color: accentPalette.trim,
        emissive: accentPalette.trim,
        emissiveIntensity: id === 'royal_aurora' ? 0.35 : 0.45,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.24, 0.24),
        metalness: 0.92,
        roughness: clamp(0.22 + w * 0.28, 0.12, 0.82),
        envMapIntensity: 1.45,
      });
      const grip = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0x1b1d22).lerp(new THREE.Color(accentPalette.accent), 0.28),
        normalMap: polyNormal,
        normalScale: new THREE.Vector2(0.62, 0.62),
        roughnessMap: polyRough,
        metalness: 0.08,
        roughness: clamp(0.82 + w * 0.12, 0.65, 0.98),
        envMapIntensity: 0.72,
      });
      return (MAT_CACHE[cacheKey] = { primary, accent, trim, rawMetal, blade, grip, isAnimated: true, wear: w, flowReady: false });
    }

    const spec = buildTextures(id);
    if (!spec) return null;
    const primNormal = spec.normalMap || metalNormal;
    const primRoughMap = spec.roughnessMap || metalRough;
    const ns = spec.normalScale != null ? spec.normalScale : 0.32;
    const roughAdj = (base) => (metalRough ? Math.min(1.0, base / 0.48) : base);
    const wearRoughShift = w * 0.38;
    const primRough = clamp((spec.roughnessMap ? spec.rough : roughAdj(spec.rough)) + wearRoughShift, 0.12, 1.0);
    const bladeRough = clamp((spec.roughnessMap ? (spec.bladeRough || 0.72) : roughAdj(Math.min(0.24, spec.rough))) + wearRoughShift * 0.75, 0.12, 1.0);
    const envI = Math.max(0.75, (spec.env || (spec.metal > 0.7 ? 1.35 : 1.0)) * (1 - w * 0.32));
    const mapTex = w > 0.01 ? applyWearToMap(spec.map, w) : spec.map;

    const primary = new THREE.MeshStandardMaterial({
      map: mapTex,
      normalMap: primNormal,
      normalScale: new THREE.Vector2(ns, ns),
      roughnessMap: primRoughMap,
      metalness: clamp(spec.metal + w * 0.12, 0.15, 0.97),
      roughness: primRough,
      envMapIntensity: envI,
      emissive: spec.emissive || 0x000000,
      emissiveMap: spec.emissiveMap || null,
      emissiveIntensity: spec.emissiveIntensity ? spec.emissiveIntensity * (1 - w * 0.45) : 0,
    });
    const accent = new THREE.MeshStandardMaterial({
      color: spec.accentColor,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: metalRough,
      metalness: Math.min(0.88, Math.max(0.45, spec.metal * 0.85 + 0.15)),
      roughness: clamp(roughAdj(spec.metal > 0.7 ? 0.34 : 0.46) + wearRoughShift * 0.7, 0.18, 0.96),
      envMapIntensity: Math.max(0.82, envI * 0.72),
    });
    const trim = new THREE.MeshStandardMaterial({
      color: spec.trimColor != null ? spec.trimColor : spec.accentColor,
      normalMap: metalNormal,
      normalScale: new THREE.Vector2(0.28, 0.28),
      roughnessMap: metalRough,
      metalness: 0.88,
      roughness: clamp(0.28 + wearRoughShift * 0.65, 0.14, 0.90),
      envMapIntensity: Math.max(0.95, envI * 0.88),
    });
    const blade = new THREE.MeshStandardMaterial({
      map: mapTex,
      normalMap: primNormal,
      normalScale: new THREE.Vector2(ns * 0.65, ns * 0.65),
      roughnessMap: primRoughMap,
      metalness: Math.max(0.82, spec.metal),
      roughness: bladeRough,
      envMapIntensity: Math.min(1.80, envI * 1.12),
      emissive: spec.emissive || 0x000000,
      emissiveMap: spec.emissiveMap || null,
      emissiveIntensity: spec.emissiveIntensity ? spec.emissiveIntensity * 0.85 * (1 - w * 0.4) : 0,
    });
    // 五区换肤第 4 区：深色战术防滑握把（微融合辅色，防止整枪糊成一块）
    const gripCol = new THREE.Color(0x1b1d22).lerp(new THREE.Color(spec.accentColor), 0.22);
    const grip = new THREE.MeshStandardMaterial({
      color: gripCol,
      normalMap: polyNormal,
      normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: polyRough,
      metalness: 0.08,
      roughness: clamp(0.82 + wearRoughShift * 0.35, 0.68, 0.98),
      envMapIntensity: 0.72,
    });

    const matSet = { primary, accent, trim, rawMetal, blade, grip, isAnimated: false, wear: w, flowReady: false };
    MAT_CACHE[cacheKey] = matSet;
    // 异步渐进升级 Google Flow 512px WebP PBR 贴图（零阻塞、零闪烁）
    upgradeWithFlowWebP(id, matSet, spec, w);
    return matSet;
  }

  function onUpgrade(fn) {
    if (typeof fn === 'function') UPGRADE_LISTENERS.add(fn);
    return () => UPGRADE_LISTENERS.delete(fn);
  }

  function update(dt, time) {
    if (typeof time === 'number' && Number.isFinite(time)) _animTime = time;
    else _animTime += Math.min(dt || 0.016, 0.1);
    _sharedTimeUniform.value = _animTime;
    for (let i = 0; i < ANIM_MATS.length; i++) {
      const m = ANIM_MATS[i];
      if (m && m.uniforms && m.uniforms.uTime && m.uniforms.uTime !== _sharedTimeUniform) {
        m.uniforms.uTime.value = _animTime;
      }
    }
  }

  function setReactiveStage(stage) {
    const s = clamp(Number(stage) || 0, 0, 3);
    _reactiveStage = s;
    _sharedReactiveUniform.value = s;
    for (let i = 0; i < ANIM_MATS.length; i++) {
      const m = ANIM_MATS[i];
      if (m && m.uniforms && m.uniforms.uReactiveStage && m.uniforms.uReactiveStage !== _sharedReactiveUniform) {
        m.uniforms.uReactiveStage.value = s;
      }
    }
    return s;
  }

  function getReactiveStage() {
    return _reactiveStage;
  }

  function isReactive(id) {
    return REACTIVE_IDS.has(id) || !!(BY_ID[id] && BY_ID[id].reactive);
  }

  function normalize(id) { return BY_ID[id] ? id : 'default'; }
  function normalizeCharm(id) { return CHARM_BY_ID[id] ? id : 'none'; }
  function isAnimated(id) { return !!(BY_ID[id] && BY_ID[id].animated); }
  function indexOf(id) { const idx = ALL_LIST.findIndex((s) => s.id === id); return idx >= 0 ? idx : 0; }
  function byIndex(idx) { return (ALL_LIST[idx] && ALL_LIST[idx].id) || 'default'; }

  function wearLabel(wear) {
    const w = clamp(Number(wear) || 0, 0, 0.75);
    if (w <= 0.07) return '崭新出厂';
    if (w <= 0.18) return '略有磨损';
    if (w <= 0.38) return '久经沙场';
    if (w <= 0.55) return '破损不堪';
    return '战痕累累';
  }

  // Batch 6 C06 / RW2 #16: 非破坏性对局/预览装备预设覆写（切换阵营或退出预览不污染全局 Settings.data）
  let _loadoutOverride = null;

  function setLoadoutOverride(override) {
    if (!override || typeof override !== 'object') {
      _loadoutOverride = null;
      return null;
    }
    const hasStructured =
      Object.prototype.hasOwnProperty.call(override, 'skins') ||
      Object.prototype.hasOwnProperty.call(override, 'charms') ||
      Object.prototype.hasOwnProperty.call(override, 'wear') ||
      Object.prototype.hasOwnProperty.call(override, 'team') ||
      Object.prototype.hasOwnProperty.call(override, 'modeGroup');
    const rawSkins = hasStructured ? override.skins : override;
    const skins = {};
    if (rawSkins && typeof rawSkins === 'object') {
      for (const k of Object.keys(rawSkins)) {
        if (typeof rawSkins[k] === 'string') skins[k] = normalize(rawSkins[k]);
      }
    }
    const charms = {};
    if (hasStructured && override.charms && typeof override.charms === 'object') {
      for (const k of Object.keys(override.charms)) {
        if (typeof override.charms[k] === 'string') charms[k] = normalizeCharm(override.charms[k]);
      }
    }
    const wear = {};
    if (hasStructured && override.wear && typeof override.wear === 'object') {
      for (const k of Object.keys(override.wear)) {
        if (Number.isFinite(Number(override.wear[k]))) wear[k] = clamp(Number(override.wear[k]), 0, 0.75);
      }
    }
    _loadoutOverride = {
      skins,
      charms,
      wear,
      team: hasStructured && typeof override.team === 'string' ? override.team : '',
      modeGroup: hasStructured && typeof override.modeGroup === 'string' ? override.modeGroup : '',
    };
    return getLoadoutOverride();
  }

  function getLoadoutOverride() {
    if (!_loadoutOverride) return null;
    return {
      skins: Object.assign({}, _loadoutOverride.skins),
      charms: Object.assign({}, _loadoutOverride.charms),
      wear: Object.assign({}, _loadoutOverride.wear),
      team: _loadoutOverride.team,
      modeGroup: _loadoutOverride.modeGroup,
    };
  }

  function clearLoadoutOverride() {
    return setLoadoutOverride(null);
  }

  function forWeapon(wid) {
    if (_loadoutOverride && _loadoutOverride.skins && Object.prototype.hasOwnProperty.call(_loadoutOverride.skins, wid)) {
      return normalize(_loadoutOverride.skins[wid]);
    }
    const map = typeof Settings !== 'undefined' && Settings.data && Settings.data.skins;
    if (!map || typeof map !== 'object') return 'default';
    return normalize(map[wid] || 'default');
  }
  function setWeapon(wid, skinId) {
    if (typeof Settings === 'undefined' || !Settings.data) return normalize(skinId);
    if (!Settings.data.skins || typeof Settings.data.skins !== 'object') Settings.data.skins = {};
    const id = normalize(skinId);
    if (id === 'default') delete Settings.data.skins[wid];
    else Settings.data.skins[wid] = id;
    if (_loadoutOverride && _loadoutOverride.skins && Object.prototype.hasOwnProperty.call(_loadoutOverride.skins, wid)) {
      delete _loadoutOverride.skins[wid];
    }
    Settings.save();
    return id;
  }
  function applyAll(skinId, weapons) {
    if (typeof Settings === 'undefined' || !Settings.data) return normalize(skinId);
    if (!Settings.data.skins || typeof Settings.data.skins !== 'object') Settings.data.skins = {};
    const id = normalize(skinId);
    for (const w of weapons) {
      if (id === 'default') delete Settings.data.skins[w];
      else Settings.data.skins[w] = id;
      if (_loadoutOverride && _loadoutOverride.skins && Object.prototype.hasOwnProperty.call(_loadoutOverride.skins, w)) {
        delete _loadoutOverride.skins[w];
      }
    }
    Settings.save();
    return id;
  }

  function wearForWeapon(wid) {
    if (
      _loadoutOverride &&
      _loadoutOverride.wear &&
      Object.prototype.hasOwnProperty.call(_loadoutOverride.wear, wid) &&
      Number.isFinite(Number(_loadoutOverride.wear[wid]))
    ) {
      return clamp(Number(_loadoutOverride.wear[wid]), 0, 0.75);
    }
    if (typeof Settings === 'undefined' || !Settings.data) return 0.08;
    const per = Settings.data.weaponWear;
    if (per && typeof per === 'object' && per[wid] != null && Number.isFinite(Number(per[wid]))) {
      return clamp(Number(per[wid]), 0, 0.75);
    }
    const globalW = Number(Settings.data.wear);
    return Number.isFinite(globalW) ? clamp(globalW, 0, 0.75) : 0.08;
  }
  function setWear(wid, wear) {
    const w = clamp(Number(wear) || 0, 0, 0.75);
    if (typeof Settings === 'undefined' || !Settings.data) return w;
    if (!wid || wid === '*') {
      Settings.data.wear = w;
    } else {
      if (!Settings.data.weaponWear || typeof Settings.data.weaponWear !== 'object') Settings.data.weaponWear = {};
      Settings.data.weaponWear[wid] = w;
      if (_loadoutOverride && _loadoutOverride.wear && Object.prototype.hasOwnProperty.call(_loadoutOverride.wear, wid)) {
        delete _loadoutOverride.wear[wid];
      }
    }
    Settings.save();
    return w;
  }

  function charmForWeapon(wid) {
    if (_loadoutOverride && _loadoutOverride.charms && Object.prototype.hasOwnProperty.call(_loadoutOverride.charms, wid)) {
      return normalizeCharm(_loadoutOverride.charms[wid]);
    }
    if (typeof Settings === 'undefined' || !Settings.data) return 'none';
    const per = Settings.data.weaponCharms;
    if (per && typeof per === 'object' && per[wid]) return normalizeCharm(per[wid]);
    return normalizeCharm(Settings.data.charm || 'none');
  }
  function setCharm(wid, charmId) {
    const cid = normalizeCharm(charmId);
    if (typeof Settings === 'undefined' || !Settings.data) return cid;
    if (!wid || wid === '*') {
      Settings.data.charm = cid;
    } else {
      if (!Settings.data.weaponCharms || typeof Settings.data.weaponCharms !== 'object') Settings.data.weaponCharms = {};
      if (cid === 'none') delete Settings.data.weaponCharms[wid];
      else Settings.data.weaponCharms[wid] = cid;
      if (_loadoutOverride && _loadoutOverride.charms && Object.prototype.hasOwnProperty.call(_loadoutOverride.charms, wid)) {
        delete _loadoutOverride.charms[wid];
      }
    }
    Settings.save();
    return cid;
  }

  return {
    LIST,
    REACTIVE_LIST,
    ALL_LIST,
    BY_ID,
    CHARMS,
    CHARM_BY_ID,
    mats,
    onUpgrade,
    update,
    setReactiveStage,
    getReactiveStage,
    isReactive,
    normalize,
    normalizeCharm,
    isAnimated,
    indexOf,
    byIndex,
    wearLabel,
    setLoadoutOverride,
    getLoadoutOverride,
    clearLoadoutOverride,
    forWeapon,
    getWeapon: forWeapon,
    setWeapon,
    applyAll,
    wearForWeapon,
    getWear: wearForWeapon,
    setWear,
    charmForWeapon,
    getCharm: charmForWeapon,
    setCharm,
  };
})();
