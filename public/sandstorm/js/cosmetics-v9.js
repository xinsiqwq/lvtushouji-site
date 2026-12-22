'use strict';
// ======================================================================
//  cosmetics-v9.js —— Batch 6 饰品核心模块（严格 IIFE，零全局辅助函数泄漏）
//    C01: 武器贴纸编辑器（8 款程序化矢量贴纸、最多 4 槽、0..4 级刮磨、草稿/取消/保存、
//         瞄具中心禁区钳制、跨皮肤/左右手稳定、schemaVersion=1 存档迁移）
//    C02: 自定义武器铭牌（1..20 字符长度/中文支持/控制符过滤/纯文本零 HTML 解释、
//         拾取他人武器安全展示铭牌且绝不污染本人收藏）
//    C03: 独立手套饰品（6 款 PBR 手套材质、0..0.75 磨损、CT/T 独立阵营搭配）
//    C05: 动态反应涂装状态机（击杀数/回合状态驱动 0..3 阶演变、回合结束自动复原 0 阶）
//    C06: 按 CT/T 与模式组独立保存/解析个人装备预设（严格区分房间规则预设、
//         跨设备同步、未解锁或已移除物品透明安全回退）
// ======================================================================
(function () {
  const LEGACY_STORAGE_KEY = 'sandstorm_cosmetics_v9_v1';
  const STORAGE_KEY = LEGACY_STORAGE_KEY;
  const GUEST_STORAGE_KEY = 'sandstorm_cosmetics_v9_guest_v1';
  const USER_STORAGE_PREFIX = 'sandstorm_cosmetics_v9_u_';
  const LEGACY_MIGRATION_KEY = 'sandstorm_cosmetics_v9_legacy_meta_v1';
  const SCHEMA_VERSION = 1;
  const MAX_STICKER_SLOTS = 4;
  const MAX_SCRAPE_STAGE = 4;
  const NAME_TAG_MIN_LEN = 1;
  const NAME_TAG_MAX_LEN = 20;
  const REACTIVE_MAX_STAGE = 3;
  const MAX_TRACKED_KEYS = 64;
  const LOADOUT_SLOT_KEY_RE = /^(CT|T):(default|comp|tdm|fun)$/;

  const TEAMS = Object.freeze(['CT', 'T']);
  const MODE_GROUPS = Object.freeze(['default', 'comp', 'tdm', 'fun']);
  const REACTIVE_SKINS = Object.freeze(['reactive_ember', 'reactive_plasma', 'reactive_prism']);

  // 瞄具中心安全禁区（武器归一化 UV 坐标：x ∈ [-1, 1] 沿枪身，y ∈ [-1, 1] 沿高度）
  // 任何贴纸的外接圆不得侵入机匣顶部中段瞄具中心区（y > 0.34 且 |x| < 0.34），确保绝不遮挡镜心！
  const OPTIC_SAFE_ZONE = Object.freeze({
    xMin: -0.34,
    xMax: 0.34,
    yMin: 0.34,
    yMax: 1.0,
    maxScale: 1.6,
    minScale: 0.45,
    xBounds: Object.freeze([-0.82, 0.82]),
    yBounds: Object.freeze([-0.55, 0.58]),
  });

  // ====================================================================
  //  C01 程序化矢量贴纸目录（8 款）
  // ====================================================================
  const STICKER_CATALOG = Object.freeze([
    Object.freeze({
      id: 'dragon_crest', name: '赤焰龙徽', en: 'Dragon Crest', rarity: 'mythic',
      color: '#ff6420', accent: '#ffd24c', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'sandstorm_star', name: '沙暴星徽', en: 'Sandstorm Star', rarity: 'epic',
      color: '#f5b038', accent: '#fff0b2', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'neon_bolt', name: '霓虹闪电', en: 'Neon Bolt', rarity: 'rare',
      color: '#22e6ff', accent: '#ff3cc8', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'tactical_skull', name: '战术骸骨', en: 'Tactical Skull', rarity: 'epic',
      color: '#e5ebf4', accent: '#f43f5e', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'phoenix_wing', name: '凤凰炽翼', en: 'Phoenix Wing', rarity: 'legendary',
      color: '#ff4838', accent: '#ffbe32', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'apex_crown', name: '巅峰王冠', en: 'Apex Crown', rarity: 'legendary',
      color: '#ffd44a', accent: '#38bdf8', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'mars_emblem', name: '火星先锋', en: 'Mars Emblem', rarity: 'rare',
      color: '#ef4444', accent: '#f97316', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
    Object.freeze({
      id: 'cyber_lotus', name: '赛博青莲', en: 'Cyber Lotus', rarity: 'epic',
      color: '#a855f7', accent: '#2dd4bf', unlockType: 'free', unlockDesc: '贴纸工坊免费开放',
    }),
  ]);
  const STICKER_BY_ID = Object.freeze(
    STICKER_CATALOG.reduce((acc, item) => { acc[item.id] = item; return acc; }, {}),
  );

  // ====================================================================
  //  C03 独立手套饰品目录（6 款 PBR 手套，含阵营配色与独立磨损支持）
  // ====================================================================
  const GLOVE_CATALOG = Object.freeze([
    Object.freeze({
      id: 'tactical_black', name: '暗影战术手套', en: 'Tactical Black', rarity: 'common',
      color: '#2d323b', accent: '#525b6b',
      swatch: 'linear-gradient(135deg,#181b22 0%,#303642 60%,#525b6b 100%)',
      unlockType: 'free', unlockDesc: '默认制式战术手套',
      pbr: Object.freeze({ base: '#2b3038', palm: '#1d2026', knuckle: '#444b57', stitch: '#6e7786', pattern: 'weave', metalness: 0.14, roughness: 0.72 }),
    }),
    Object.freeze({
      id: 'desert_nomad', name: '沙海游侠手套', en: 'Desert Nomad', rarity: 'rare',
      color: '#c29c68', accent: '#755832',
      swatch: 'linear-gradient(135deg,#5a462c 0%,#b8925e 58%,#dfd0ad 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
      pbr: Object.freeze({ base: '#b28c59', palm: '#634d34', knuckle: '#7c6244', stitch: '#e4d2ad', pattern: 'suede', metalness: 0.06, roughness: 0.82 }),
    }),
    Object.freeze({
      id: 'arctic_grip', name: '极地寒霜手套', en: 'Arctic Grip', rarity: 'epic',
      color: '#c8dceb', accent: '#38bdf8',
      swatch: 'linear-gradient(135deg,#2a3e54 0%,#90b4d0 50%,#eaf4fc 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
      pbr: Object.freeze({ base: '#cfdce8', palm: '#42566b', knuckle: '#5698c8', stitch: '#f0f7ff', pattern: 'hex', metalness: 0.18, roughness: 0.64 }),
    }),
    Object.freeze({
      id: 'crimson_weave', name: '绯红编织手套', en: 'Crimson Weave', rarity: 'legendary',
      color: '#c82032', accent: '#1e1618',
      swatch: 'linear-gradient(135deg,#1c0a0d 0%,#9e1626 52%,#ef3b4a 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
      pbr: Object.freeze({ base: '#a61b2a', palm: '#22181a', knuckle: '#382a2d', stitch: '#ff6470', pattern: 'weave', metalness: 0.16, roughness: 0.66 }),
    }),
    Object.freeze({
      id: 'cyber_carbon', name: '赛博碳纤手套', en: 'Cyber Carbon', rarity: 'legendary',
      color: '#22d3ee', accent: '#121824',
      swatch: 'linear-gradient(135deg,#0c1018 0%,#1f293a 54%,#22d3ee 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
      pbr: Object.freeze({ base: '#1a202c', palm: '#111620', knuckle: '#22d3ee', stitch: '#67e8f9', pattern: 'carbon', metalness: 0.42, roughness: 0.46 }),
    }),
    Object.freeze({
      id: 'obsidian_leather', name: '黑曜鎏金皮手套', en: 'Obsidian Leather', rarity: 'mythic',
      color: '#f2c14e', accent: '#181414',
      swatch: 'linear-gradient(135deg,#121010 0%,#2b2420 56%,#f2c14e 100%)',
      unlockType: 'free', unlockDesc: '军械工坊免费开放',
      pbr: Object.freeze({ base: '#211d1a', palm: '#161311', knuckle: '#d8a63c', stitch: '#ffd86b', pattern: 'leather', metalness: 0.28, roughness: 0.54 }),
    }),
  ]);
  const GLOVE_BY_ID = Object.freeze(
    GLOVE_CATALOG.reduce((acc, item) => { acc[item.id] = item; return acc; }, {}),
  );

  // -------------------- 内部工具 --------------------
  function clampNum(v, lo, hi) {
    const n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return n < lo ? lo : n > hi ? hi : n;
  }

  function round3(v) {
    return Math.round(v * 1000) / 1000;
  }

  function isPlainObj(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
  }

  function normWeaponId(wid) {
    if (typeof wid !== 'string') return '';
    const s = wid.trim().toLowerCase();
    return /^[a-z0-9_-]{1,24}$/.test(s) ? s : '';
  }

  function normTeam(team) {
    return String(team || 'CT').toUpperCase() === 'T' ? 'T' : 'CT';
  }

  function normModeGroup(modeGroup) {
    const raw = String(modeGroup || 'default').trim().toLowerCase();
    if (raw === 'comp' || raw === 'tdm' || raw === 'fun' || raw === 'default') return raw;
    return modeToGroup(raw);
  }

  function modeToGroup(mode) {
    const m = String(mode || '').trim().toLowerCase();
    if (!m || m === 'default') return 'default';
    if (m === 'comp' || m === 'elimination' || m === 'wingman' || m === 'retake' || m === 'heist') return 'comp';
    if (m === 'tdm' || m === 'deathmatch' || m === 'ffa' || m === 'domination') return 'tdm';
    if (m === 'armsrace' || m === 'zombie' || m === 'parkour' || m === 'knife_arena' || m === 'sniper_duel' || m === 'escape' || m === 'prophunt' || m === 'range' || m === 'fun') {
      return 'fun';
    }
    return 'default';
  }

  function makeHash(x, y, s) {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  // -------------------- C01 瞄具安全区检测与贴纸规范化 --------------------
  function getStickerRadiusNorm(scale) {
    return clampNum(scale, OPTIC_SAFE_ZONE.minScale, OPTIC_SAFE_ZONE.maxScale) * 0.14;
  }

  function isInsideOpticSafeZone(x, y, scale, weaponId) {
    const r = getStickerRadiusNorm(scale == null ? 1 : scale);
    const nx = Number(x) || 0;
    const ny = Number(y) || 0;
    const widen = (weaponId === 'awp' || weaponId === 'ssg08' || weaponId === 'scar20' || weaponId === 'barrett' || weaponId === 'aug' || weaponId === 'sg553' || weaponId === 'mk14_dmr') ? 0.06 : 0;
    const xMin = OPTIC_SAFE_ZONE.xMin - widen - r;
    const xMax = OPTIC_SAFE_ZONE.xMax + widen + r;
    const yMin = OPTIC_SAFE_ZONE.yMin - r;
    return nx >= xMin && nx <= xMax && ny >= yMin;
  }

  function clampStickerPlacement(entry, weaponId) {
    const src = isPlainObj(entry) ? entry : {};
    const slot = Math.max(0, Math.min(MAX_STICKER_SLOTS - 1, Math.floor(Number(src.slot) || 0)));
    const rawId = typeof src.stickerId === 'string' ? src.stickerId.trim().toLowerCase() : '';
    const stickerId = STICKER_BY_ID[rawId] ? rawId : '';
    const scale = round3(clampNum(src.scale != null ? src.scale : 1.0, OPTIC_SAFE_ZONE.minScale, OPTIC_SAFE_ZONE.maxScale));
    const rotDeg = Math.round(clampNum(src.rotDeg != null ? src.rotDeg : 0, -180, 180));
    const scrape = Math.max(0, Math.min(MAX_SCRAPE_STAGE, Math.round(Number(src.scrape) || 0)));
    const defaultX = [-0.46, -0.15, 0.16, 0.46][slot] || 0;
    let x = round3(clampNum(src.x != null ? src.x : defaultX, OPTIC_SAFE_ZONE.xBounds[0], OPTIC_SAFE_ZONE.xBounds[1]));
    let y = round3(clampNum(src.y != null ? src.y : -0.04, OPTIC_SAFE_ZONE.yBounds[0], OPTIC_SAFE_ZONE.yBounds[1]));
    let opticClamped = false;

    if (isInsideOpticSafeZone(x, y, scale, weaponId)) {
      const r = getStickerRadiusNorm(scale);
      const safeY = round3(Math.max(OPTIC_SAFE_ZONE.yBounds[0], OPTIC_SAFE_ZONE.yMin - r - 0.02));
      y = safeY;
      opticClamped = true;
    }

    const clamped =
      opticClamped ||
      x !== Number(src.x) ||
      y !== Number(src.y) ||
      scale !== Number(src.scale) ||
      rotDeg !== Number(src.rotDeg) ||
      scrape !== Number(src.scrape);

    return {
      entry: { slot, stickerId, x, y, scale, rotDeg, scrape },
      clamped,
      opticClamped,
    };
  }

  function sanitizeWeaponStickers(rawList, weaponId) {
    if (!Array.isArray(rawList)) return [];
    const bySlot = new Map();
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!isPlainObj(item)) continue;
      const slotVal = item.slot != null ? item.slot : i;
      const { entry } = clampStickerPlacement(Object.assign({}, item, { slot: slotVal }), weaponId);
      if (!entry.stickerId) continue;
      bySlot.set(entry.slot, entry);
      if (bySlot.size >= MAX_STICKER_SLOTS) break;
    }
    return Array.from(bySlot.values()).sort((a, b) => a.slot - b.slot);
  }

  function cloneStickers(list) {
    if (!Array.isArray(list)) return [];
    return list.map((s) => ({
      slot: s.slot,
      stickerId: s.stickerId,
      x: s.x,
      y: s.y,
      scale: s.scale,
      rotDeg: s.rotDeg,
      scrape: s.scrape,
    }));
  }

  // -------------------- C02 铭牌校验（纯文本，支持中文，严禁 HTML 解释） --------------------
  function stripControlChars(str) {
    // 剔除 ASCII 控制符 (0x00..0x1F, 0x7F..0x9F) 与双向欺骗/零宽字符
    return String(str == null ? '' : str)
      .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '');
  }

  function validateNameTag(raw) {
    if (raw == null) {
      return { ok: false, text: '', error: '铭牌名称不能为空', code: 'EMPTY' };
    }
    const cleaned = stripControlChars(String(raw)).replace(/\s+/g, ' ').trim();
    const chars = Array.from(cleaned);
    if (chars.length < NAME_TAG_MIN_LEN) {
      return { ok: false, text: '', error: '铭牌名称至少需要 1 个有效字符', code: 'TOO_SHORT' };
    }
    if (chars.length > NAME_TAG_MAX_LEN) {
      return {
        ok: false,
        text: chars.slice(0, NAME_TAG_MAX_LEN).join(''),
        error: `铭牌名称不能超过 ${NAME_TAG_MAX_LEN} 个字符`,
        code: 'TOO_LONG',
      };
    }
    // 仅允许常规可打印文字：中文/CJK、字母、数字、常见中英文标点与空格（保留尖括号等符号但永不作为 HTML 解析，按纯文本显示）
    for (let i = 0; i < chars.length; i++) {
      const cp = chars[i].codePointAt(0);
      if (cp < 0x20 || cp === 0x7f) {
        return { ok: false, text: '', error: '包含非法控制字符', code: 'INVALID_CHAR' };
      }
    }
    return { ok: true, text: cleaned, error: '', code: 'OK' };
  }

  function formatPlainTextNameTag(raw) {
    const res = validateNameTag(raw);
    return res.ok ? res.text : '';
  }

  // -------------------- C06 状态结构与版本迁移（v0 -> schemaVersion: 1） --------------------
  function sanitizeOwnerId(raw) {
    if (typeof raw !== 'string') return 'guest';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'guest') return 'guest';
    return trimmed.slice(0, 64);
  }

  function storageKeyForOwner(ownerId) {
    const scope = sanitizeOwnerId(ownerId);
    return scope === 'guest' ? GUEST_STORAGE_KEY : (USER_STORAGE_PREFIX + encodeURIComponent(scope));
  }

  function sanitizeTs(v) {
    const n = Math.floor(Number(v) || 0);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(9_999_999_999_999, n);
  }

  function sanitizeTsMap(raw, keyValidator) {
    const out = {};
    if (!isPlainObj(raw)) return out;
    const entries = [];
    for (const [k, v] of Object.entries(raw)) {
      const cleanK = keyValidator(k);
      if (!cleanK) continue;
      const ts = sanitizeTs(v);
      if (ts > 0) entries.push([cleanK, ts]);
    }
    if (entries.length > MAX_TRACKED_KEYS) {
      entries.sort((a, b) => b[1] - a[1]);
      entries.length = MAX_TRACKED_KEYS;
    }
    for (let i = 0; i < entries.length; i++) {
      out[entries[i][0]] = entries[i][1];
    }
    return out;
  }

  function normLoadoutSlotKey(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return LOADOUT_SLOT_KEY_RE.test(trimmed) ? trimmed : '';
  }

  function createEmptyMeta() {
    return {
      stickers: {},
      nameTags: {},
      gloves: { CT: 0, T: 0 },
      loadouts: {},
    };
  }

  function createEmptyDeleted() {
    return {
      stickers: {},
      nameTags: {},
      loadouts: {},
    };
  }

  function isPresetEmpty(preset, defaultGloveId) {
    if (!isPlainObj(preset)) return true;
    if (preset.skins && Object.keys(preset.skins).length > 0) return false;
    if (preset.charms && Object.keys(preset.charms).length > 0) return false;
    if (preset.stickers && Object.keys(preset.stickers).length > 0) return false;
    if (preset.nameTags && Object.keys(preset.nameTags).length > 0) return false;
    if (preset.dogtagStyle) return false;
    if (preset.mvpMusicKit) return false;
    const defG = defaultGloveId || 'tactical_black';
    if (preset.gloves && (preset.gloves.id !== defG || Math.abs((preset.gloves.wear || 0.08) - 0.08) > 0.001)) {
      return false;
    }
    return true;
  }

  function hasNonEmptyCosmetics(st) {
    if (!isPlainObj(st)) return false;
    if (isPlainObj(st.stickers) && Object.keys(st.stickers).length > 0) return true;
    if (isPlainObj(st.nameTags) && Object.keys(st.nameTags).length > 0) return true;
    if (isPlainObj(st.gloves)) {
      if (st.gloves.CT && (st.gloves.CT.id !== 'tactical_black' || Math.abs((st.gloves.CT.wear || 0.08) - 0.08) > 0.001)) return true;
      if (st.gloves.T && (st.gloves.T.id !== 'desert_nomad' || Math.abs((st.gloves.T.wear || 0.08) - 0.08) > 0.001)) return true;
    }
    if (isPlainObj(st.loadouts)) {
      for (const tm of TEAMS) {
        const defG = tm === 'T' ? 'desert_nomad' : 'tactical_black';
        for (const mg of MODE_GROUPS) {
          if (!isPresetEmpty(st.loadouts[tm] && st.loadouts[tm][mg], defG)) return true;
        }
      }
    }
    if (isPlainObj(st._deleted)) {
      if (isPlainObj(st._deleted.stickers) && Object.keys(st._deleted.stickers).length > 0) return true;
      if (isPlainObj(st._deleted.nameTags) && Object.keys(st._deleted.nameTags).length > 0) return true;
      if (isPlainObj(st._deleted.loadouts) && Object.keys(st._deleted.loadouts).length > 0) return true;
    }
    return false;
  }

  function emptyLoadoutPreset(defaultGloveId) {
    return {
      skins: {},
      stickers: {},
      nameTags: {},
      charms: {},
      gloves: { id: GLOVE_BY_ID[defaultGloveId] ? defaultGloveId : 'tactical_black', wear: 0.08 },
      dogtagStyle: '',
      mvpMusicKit: '',
    };
  }

  function createEmptyState(ownerId) {
    const loadouts = {};
    for (const tm of TEAMS) {
      const defG = tm === 'T' ? 'desert_nomad' : 'tactical_black';
      loadouts[tm] = {};
      for (const mg of MODE_GROUPS) {
        loadouts[tm][mg] = emptyLoadoutPreset(defG);
      }
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      ownerId: sanitizeOwnerId(ownerId || 'guest'),
      stickers: {},
      nameTags: {},
      gloves: {
        CT: { id: 'tactical_black', wear: 0.08 },
        T: { id: 'desert_nomad', wear: 0.08 },
      },
      loadouts,
      _meta: createEmptyMeta(),
      _deleted: createEmptyDeleted(),
      updatedAt: '',
    };
  }

  function sanitizeGloveSpec(raw, fallbackId) {
    const defId = GLOVE_BY_ID[fallbackId] ? fallbackId : 'tactical_black';
    if (typeof raw === 'string') {
      const id = raw.trim().toLowerCase();
      return { id: GLOVE_BY_ID[id] ? id : defId, wear: 0.08 };
    }
    if (!isPlainObj(raw)) return { id: defId, wear: 0.08 };
    const idRaw = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
    const wear = round3(clampNum(raw.wear != null ? raw.wear : 0.08, 0, 0.75));
    return { id: GLOVE_BY_ID[idRaw] ? idRaw : defId, wear };
  }

  function sanitizePreset(raw, defaultGloveId) {
    const out = emptyLoadoutPreset();
    out.gloves = { id: defaultGloveId || 'tactical_black', wear: 0.08 };
    if (!isPlainObj(raw)) return out;

    if (isPlainObj(raw.skins)) {
      let c = 0;
      for (const [k, v] of Object.entries(raw.skins)) {
        if (c >= 48) break;
        const wid = normWeaponId(k);
        if (!wid || typeof v !== 'string') continue;
        const sid = v.trim().toLowerCase();
        if (sid && /^[a-z0-9_-]{1,32}$/.test(sid)) {
          out.skins[wid] = sid;
          c++;
        }
      }
    }
    if (isPlainObj(raw.charms)) {
      let c = 0;
      for (const [k, v] of Object.entries(raw.charms)) {
        if (c >= 48) break;
        const wid = normWeaponId(k);
        if (!wid || typeof v !== 'string') continue;
        const cid = v.trim().toLowerCase();
        if (cid && /^[a-z0-9_-]{1,32}$/.test(cid)) {
          out.charms[wid] = cid;
          c++;
        }
      }
    }
    if (isPlainObj(raw.stickers)) {
      let c = 0;
      for (const [k, v] of Object.entries(raw.stickers)) {
        if (c >= 48) break;
        const wid = normWeaponId(k);
        if (!wid) continue;
        const clean = sanitizeWeaponStickers(v, wid);
        if (clean.length) {
          out.stickers[wid] = clean;
          c++;
        }
      }
    }
    if (isPlainObj(raw.nameTags)) {
      let c = 0;
      for (const [k, v] of Object.entries(raw.nameTags)) {
        if (c >= 48) break;
        const wid = normWeaponId(k);
        if (!wid || typeof v !== 'string') continue;
        const vr = validateNameTag(v);
        if (vr.ok) {
          out.nameTags[wid] = vr.text;
          c++;
        }
      }
    }
    if (raw.gloves !== undefined) {
      out.gloves = sanitizeGloveSpec(raw.gloves, defaultGloveId);
    }
    if (typeof raw.dogtagStyle === 'string' && /^[a-z0-9_-]{1,32}$/i.test(raw.dogtagStyle.trim())) {
      out.dogtagStyle = raw.dogtagStyle.trim().toLowerCase();
    }
    if (typeof raw.mvpMusicKit === 'string' && /^[a-z0-9_-]{1,32}$/i.test(raw.mvpMusicKit.trim())) {
      out.mvpMusicKit = raw.mvpMusicKit.trim().toLowerCase();
    }
    return out;
  }

  // 版本迁移：支持 v0（旧扁平结构：weaponStickers / stickerMap / tags / gloveCT / gloveT）-> schemaVersion: 1
  function migrateState(raw) {
    const out = createEmptyState();
    if (!isPlainObj(raw)) return out;

    const srcVer = Number(raw.schemaVersion || raw.v || 0);

    // 1) Stickers（兼容 v0 的 weaponStickers 或数组式旧格式 { id, posX, posY, rot, wear }）
    const rawStickers = isPlainObj(raw.stickers)
      ? raw.stickers
      : (isPlainObj(raw.weaponStickers) ? raw.weaponStickers : null);
    if (rawStickers) {
      for (const [widRaw, arr] of Object.entries(rawStickers)) {
        const wid = normWeaponId(widRaw);
        if (!wid) continue;
        let normalizedInput = arr;
        if (Array.isArray(arr) && srcVer < 1) {
          normalizedInput = arr.map((it, idx) => {
            if (!isPlainObj(it)) return null;
            return {
              slot: it.slot != null ? it.slot : idx,
              stickerId: it.stickerId || it.id || '',
              x: it.x != null ? it.x : (it.posX != null ? it.posX : undefined),
              y: it.y != null ? it.y : (it.posY != null ? it.posY : undefined),
              scale: it.scale != null ? it.scale : 1.0,
              rotDeg: it.rotDeg != null ? it.rotDeg : (it.rot != null ? it.rot : 0),
              scrape: it.scrape != null ? it.scrape : (it.wear != null ? Math.round(Number(it.wear) * 4) : 0),
            };
          }).filter(Boolean);
        }
        const clean = sanitizeWeaponStickers(normalizedInput, wid);
        if (clean.length) out.stickers[wid] = clean;
      }
    }

    // 2) NameTags（兼容 v0 的 weaponNameTags / tags）
    const rawTags = isPlainObj(raw.nameTags)
      ? raw.nameTags
      : (isPlainObj(raw.weaponNameTags) ? raw.weaponNameTags : (isPlainObj(raw.tags) ? raw.tags : null));
    if (rawTags) {
      for (const [widRaw, tagVal] of Object.entries(rawTags)) {
        const wid = normWeaponId(widRaw);
        if (!wid || typeof tagVal !== 'string') continue;
        const vr = validateNameTag(tagVal);
        if (vr.ok) out.nameTags[wid] = vr.text;
      }
    }

    // 3) Gloves（兼容 v0 的 gloveCT / gloveT 字符串）
    if (isPlainObj(raw.gloves)) {
      out.gloves.CT = sanitizeGloveSpec(raw.gloves.CT, 'tactical_black');
      out.gloves.T = sanitizeGloveSpec(raw.gloves.T, 'desert_nomad');
    } else {
      if (raw.gloveCT) out.gloves.CT = sanitizeGloveSpec(raw.gloveCT, 'tactical_black');
      if (raw.gloveT) out.gloves.T = sanitizeGloveSpec(raw.gloveT, 'desert_nomad');
    }

    // 4) Loadouts per (CT|T, default|comp|tdm|fun)
    if (isPlainObj(raw.loadouts)) {
      for (const tm of TEAMS) {
        const tmObj = raw.loadouts[tm];
        const defGlove = tm === 'T' ? out.gloves.T.id : out.gloves.CT.id;
        if (!isPlainObj(tmObj)) continue;
        for (const mg of MODE_GROUPS) {
          if (isPlainObj(tmObj[mg])) {
            out.loadouts[tm][mg] = sanitizePreset(tmObj[mg], defGlove);
          }
        }
      }
    } else {
      // 将顶层手套同步到 default 预设，保持一致
      out.loadouts.CT.default.gloves = { id: out.gloves.CT.id, wear: out.gloves.CT.wear };
      out.loadouts.T.default.gloves = { id: out.gloves.T.id, wear: out.gloves.T.wear };
    }

    if (typeof raw.updatedAt === 'string' && raw.updatedAt.length <= 40) {
      out.updatedAt = raw.updatedAt;
    }
    if (typeof raw.ownerId === 'string' && raw.ownerId.trim()) {
      out.ownerId = sanitizeOwnerId(raw.ownerId);
    }

    // 5) Per-key timestamps (_meta) & deletion tombstones (_deleted)
    if (isPlainObj(raw._meta)) {
      out._meta.stickers = sanitizeTsMap(raw._meta.stickers, normWeaponId);
      out._meta.nameTags = sanitizeTsMap(raw._meta.nameTags, normWeaponId);
      out._meta.loadouts = sanitizeTsMap(raw._meta.loadouts, normLoadoutSlotKey);
      if (isPlainObj(raw._meta.gloves)) {
        out._meta.gloves.CT = sanitizeTs(raw._meta.gloves.CT);
        out._meta.gloves.T = sanitizeTs(raw._meta.gloves.T);
      }
    }
    if (isPlainObj(raw._deleted)) {
      out._deleted.stickers = sanitizeTsMap(raw._deleted.stickers, normWeaponId);
      out._deleted.nameTags = sanitizeTsMap(raw._deleted.nameTags, normWeaponId);
      out._deleted.loadouts = sanitizeTsMap(raw._deleted.loadouts, normLoadoutSlotKey);
    }

    // Reconcile internal consistency between values, _meta, and _deleted
    for (const [wid, delTs] of Object.entries(out._deleted.stickers)) {
      const wTs = out._meta.stickers[wid] || 0;
      if (delTs > wTs) {
        delete out.stickers[wid];
        delete out._meta.stickers[wid];
      } else if (out.stickers[wid]) {
        delete out._deleted.stickers[wid];
      }
    }
    for (const [wid, delTs] of Object.entries(out._deleted.nameTags)) {
      const wTs = out._meta.nameTags[wid] || 0;
      if (delTs > wTs) {
        delete out.nameTags[wid];
        delete out._meta.nameTags[wid];
      } else if (out.nameTags[wid]) {
        delete out._deleted.nameTags[wid];
      }
    }
    for (const [lkey, delTs] of Object.entries(out._deleted.loadouts)) {
      const wTs = out._meta.loadouts[lkey] || 0;
      const parts = lkey.split(':');
      const tm = parts[0];
      const mg = parts[1];
      if (delTs > wTs) {
        if (out.loadouts[tm] && out.loadouts[tm][mg]) {
          out.loadouts[tm][mg] = emptyLoadoutPreset(tm === 'T' ? 'desert_nomad' : 'tactical_black');
        }
        delete out._meta.loadouts[lkey];
      } else if (wTs > 0) {
        delete out._deleted.loadouts[lkey];
      }
    }

    out.schemaVersion = SCHEMA_VERSION;
    return out;
  }

  // -------------------- 本地持久化与内存态（按账号隔离 + 旧档单次迁移） --------------------
  let activeOwnerId = 'guest';
  let lastMutationTs = 0;
  let activeMatchLoadout = null;
  let savedGlobalAchCosmetics = null;

  function nextMutationTs() {
    const now = Date.now();
    lastMutationTs = Math.max(now, lastMutationTs + 1);
    return lastMutationTs;
  }

  function readLegacyMeta() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(LEGACY_MIGRATION_KEY);
        if (raw) {
          const p = JSON.parse(raw);
          if (isPlainObj(p)) {
            return {
              migrated: Boolean(p.migrated),
              ownerId: typeof p.ownerId === 'string' ? p.ownerId : '',
              claimableByFirstUser: Boolean(p.claimableByFirstUser),
              migratedAt: typeof p.migratedAt === 'string' ? p.migratedAt : '',
            };
          }
        }
      }
    } catch (e) { /* ignore */ }
    return { migrated: false, ownerId: '', claimableByFirstUser: false, migratedAt: '' };
  }

  function writeLegacyMeta(meta) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LEGACY_MIGRATION_KEY, JSON.stringify({
          migrated: Boolean(meta.migrated),
          ownerId: typeof meta.ownerId === 'string' ? meta.ownerId : '',
          claimableByFirstUser: Boolean(meta.claimableByFirstUser),
          migratedAt: meta.migratedAt || new Date().toISOString(),
        }));
      }
    } catch (e) { /* ignore */ }
  }

  function readScopedStorage(scope) {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(storageKeyForOwner(scope));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (isPlainObj(parsed)) {
            if (parsed.ownerId && sanitizeOwnerId(parsed.ownerId) !== scope) {
              return null;
            }
            const migrated = migrateState(parsed);
            migrated.ownerId = scope;
            return migrated;
          }
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function loadFromStorage(targetOwnerId) {
    const scope = sanitizeOwnerId(targetOwnerId || activeOwnerId || 'guest');
    const scoped = readScopedStorage(scope);
    if (scoped) return scoped;

    // 仅在尚未迁移过旧档时执行一次 v0/v1 遗留数据迁移，并立即清理遗留键，绝不允许其他账号重复吸收！
    const legacyMeta = readLegacyMeta();
    if (!legacyMeta.migrated) {
      try {
        if (typeof localStorage !== 'undefined') {
          const rawLegacy = localStorage.getItem(LEGACY_STORAGE_KEY);
          if (rawLegacy) {
            const parsed = JSON.parse(rawLegacy);
            if (isPlainObj(parsed)) {
              const migrated = migrateState(parsed);
              migrated.ownerId = scope;
              localStorage.setItem(storageKeyForOwner(scope), JSON.stringify(migrated));
              localStorage.removeItem(LEGACY_STORAGE_KEY);
              writeLegacyMeta({
                migrated: true,
                ownerId: scope,
                claimableByFirstUser: scope === 'guest',
                migratedAt: new Date().toISOString(),
              });
              return migrated;
            }
          }
        }
      } catch (e) { /* ignore */ }

      if (
        scope === 'guest' &&
        typeof Settings !== 'undefined' &&
        Settings.data &&
        isPlainObj(Settings.data.cosmeticsV9) &&
        (!Settings.data.cosmeticsV9.ownerId || sanitizeOwnerId(Settings.data.cosmeticsV9.ownerId) === 'guest')
      ) {
        const migrated = migrateState(Settings.data.cosmeticsV9);
        migrated.ownerId = 'guest';
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(storageKeyForOwner('guest'), JSON.stringify(migrated));
          }
        } catch (e) { /* ignore */ }
        writeLegacyMeta({
          migrated: true,
          ownerId: 'guest',
          claimableByFirstUser: true,
          migratedAt: new Date().toISOString(),
        });
        return migrated;
      }
    }

    return createEmptyState(scope);
  }

  let state = loadFromStorage('guest');
  const stickerDrafts = Object.create(null);
  const stickerTexCache = Object.create(null);
  const gloveMatCache = Object.create(null);
  const reactiveByActor = Object.create(null);
  const listeners = new Set();

  function persistState(triggerCloudSave = true) {
    state.schemaVersion = SCHEMA_VERSION;
    state.ownerId = activeOwnerId;
    state.updatedAt = new Date().toISOString();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(storageKeyForOwner(activeOwnerId), JSON.stringify(state));
      }
    } catch (e) { /* ignore */ }
    if (typeof Settings !== 'undefined' && Settings.data) {
      const exported = exportSyncState();
      Settings.data.cosmeticsV9 = Object.assign({}, exported, { ownerId: activeOwnerId });
      if (triggerCloudSave && typeof Settings.save === 'function') {
        Settings.save();
      }
    }
    if (triggerCloudSave && typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.scheduleSettingsSave === 'function') {
      SandstormAccount.scheduleSettingsSave();
    }
    emitChange();
  }

  function emitChange() {
    listeners.forEach((fn) => {
      try { fn(CosmeticsV9); } catch (e) { /* ignore */ }
    });
  }

  // -------------------- C01 贴纸程序化 Canvas 纹理与刮磨 (0..4) --------------------
  function drawStickerArt(ctx, s, stickerId) {
    const cx = s * 0.5;
    const cy = s * 0.5;
    const R = s * 0.42;
    const meta = STICKER_BY_ID[stickerId] || STICKER_CATALOG[0];

    ctx.clearRect(0, 0, s, s);
    ctx.save();

    // 贴纸外缘白/金描边徽章底
    const bgGrad = ctx.createRadialGradient(cx, cy * 0.85, R * 0.1, cx, cy, R);
    bgGrad.addColorStop(0, '#1f2430');
    bgGrad.addColorStop(0.75, '#0e1118');
    bgGrad.addColorStop(1, meta.color);

    ctx.beginPath();
    if (stickerId === 'sandstorm_star' || stickerId === 'apex_crown') {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        const px = cx + Math.cos(a) * R;
        const py = cy + Math.sin(a) * R;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else {
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
    }
    ctx.fillStyle = bgGrad;
    ctx.fill();
    ctx.lineWidth = s * 0.036;
    ctx.strokeStyle = meta.accent;
    ctx.stroke();

    // 主图案矢量绘制
    ctx.fillStyle = meta.color;
    ctx.strokeStyle = meta.accent;
    ctx.lineWidth = s * 0.022;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (stickerId === 'dragon_crest') {
      ctx.beginPath();
      ctx.moveTo(cx - R * 0.58, cy + R * 0.35);
      ctx.quadraticCurveTo(cx - R * 0.28, cy - R * 0.58, cx + R * 0.14, cy - R * 0.36);
      ctx.lineTo(cx + R * 0.60, cy - R * 0.52);
      ctx.quadraticCurveTo(cx + R * 0.32, cy + R * 0.05, cx + R * 0.52, cy + R * 0.42);
      ctx.quadraticCurveTo(cx, cy + R * 0.18, cx - R * 0.58, cy + R * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (stickerId === 'sandstorm_star') {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = (i & 1) ? R * 0.34 : R * 0.72;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (stickerId === 'neon_bolt') {
      ctx.beginPath();
      ctx.moveTo(cx + R * 0.16, cy - R * 0.72);
      ctx.lineTo(cx - R * 0.42, cy + R * 0.04);
      ctx.lineTo(cx + R * 0.02, cy + R * 0.04);
      ctx.lineTo(cx - R * 0.18, cy + R * 0.72);
      ctx.lineTo(cx + R * 0.44, cy - R * 0.08);
      ctx.lineTo(cx - R * 0.02, cy - R * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (stickerId === 'tactical_skull') {
      ctx.beginPath();
      ctx.arc(cx, cy - R * 0.10, R * 0.46, Math.PI, 0);
      ctx.lineTo(cx + R * 0.34, cy + R * 0.44);
      ctx.lineTo(cx - R * 0.34, cy + R * 0.44);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0c0e14';
      ctx.beginPath(); ctx.arc(cx - R * 0.18, cy - R * 0.06, R * 0.12, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + R * 0.18, cy - R * 0.06, R * 0.12, 0, Math.PI * 2); ctx.fill();
    } else if (stickerId === 'phoenix_wing') {
      for (let side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(cx, cy + R * 0.44);
        ctx.quadraticCurveTo(cx + side * R * 0.74, cy + R * 0.12, cx + side * R * 0.66, cy - R * 0.48);
        ctx.quadraticCurveTo(cx + side * R * 0.30, cy - R * 0.22, cx, cy - R * 0.54);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (stickerId === 'apex_crown') {
      ctx.beginPath();
      ctx.moveTo(cx - R * 0.56, cy + R * 0.34);
      ctx.lineTo(cx - R * 0.64, cy - R * 0.30);
      ctx.lineTo(cx - R * 0.22, cy + R * 0.02);
      ctx.lineTo(cx, cy - R * 0.56);
      ctx.lineTo(cx + R * 0.22, cy + R * 0.02);
      ctx.lineTo(cx + R * 0.64, cy - R * 0.30);
      ctx.lineTo(cx + R * 0.56, cy + R * 0.34);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (stickerId === 'mars_emblem') {
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.52, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * 0.78, R * 0.22, -0.42, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // cyber_lotus
      for (let i = -2; i <= 2; i++) {
        ctx.save();
        ctx.translate(cx, cy + R * 0.24);
        ctx.rotate(i * 0.34);
        ctx.beginPath();
        ctx.ellipse(0, -R * 0.38, R * 0.18, R * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  function applyScrapeWear(ctx, s, scrapeStage, seedOffset) {
    const stage = Math.max(0, Math.min(MAX_SCRAPE_STAGE, Math.round(Number(scrapeStage) || 0)));
    if (stage <= 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    // 随刮磨阶段 1..4 递增剥落面积与斜向刮痕，保留核心轮廓辨识度
    const scratchCount = stage * 18;
    const chipCount = stage * 12;
    for (let i = 0; i < scratchCount; i++) {
      const x = makeHash(i, 1, 5100 + seedOffset) * s;
      const y = makeHash(i, 2, 5100 + seedOffset) * s;
      const len = (0.10 + makeHash(i, 3, 5100 + seedOffset) * (0.14 + stage * 0.07)) * s;
      const ang = -0.65 + (makeHash(i, 4, 5100 + seedOffset) - 0.5) * 0.9;
      ctx.strokeStyle = `rgba(0,0,0,${(0.38 + stage * 0.14).toFixed(2)})`;
      ctx.lineWidth = (1.4 + stage * 1.1) * (s / 256);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      ctx.stroke();
    }
    for (let i = 0; i < chipCount; i++) {
      const ang = makeHash(i, 5, 5200 + seedOffset) * Math.PI * 2;
      const dist = (0.42 - stage * 0.055 + makeHash(i, 6, 5200 + seedOffset) * 0.18) * s;
      const rx = (0.03 + makeHash(i, 7, 5200 + seedOffset) * (0.04 + stage * 0.02)) * s;
      ctx.fillStyle = `rgba(0,0,0,${(0.45 + stage * 0.13).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(s * 0.5 + Math.cos(ang) * dist, s * 0.5 + Math.sin(ang) * dist, rx, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function renderStickerTexture(stickerId, scrape = 0, size = 256) {
    const id = STICKER_BY_ID[stickerId] ? stickerId : STICKER_CATALOG[0].id;
    const st = Math.max(0, Math.min(MAX_SCRAPE_STAGE, Math.round(Number(scrape) || 0)));
    const sz = Math.max(64, Math.min(512, Math.round(Number(size) || 256)));
    const key = `${id}:${st}:${sz}`;
    if (stickerTexCache[key]) return stickerTexCache[key];

    let canvas = null;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = canvas.height = sz;
      const ctx = canvas.getContext && canvas.getContext('2d');
      if (ctx) {
        drawStickerArt(ctx, sz, id);
        applyScrapeWear(ctx, sz, st, id.length * 31 + st * 7);
      }
    }
    if (typeof THREE !== 'undefined' && typeof THREE.CanvasTexture === 'function' && canvas) {
      const tex = new THREE.CanvasTexture(canvas);
      tex.encoding = THREE.sRGBEncoding;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      tex.userData = { stickerId: id, scrape: st };
      stickerTexCache[key] = tex;
      return tex;
    }
    const stub = { isCanvasTexture: true, image: canvas, userData: { stickerId: id, scrape: st } };
    stickerTexCache[key] = stub;
    return stub;
  }

  // -------------------- C03 独立手套 PBR 材质合成 --------------------
  function getGloveMaterial(gloveId, wear = 0.08) {
    const id = GLOVE_BY_ID[gloveId] ? gloveId : 'tactical_black';
    const w = Math.round(clampNum(wear, 0, 0.75) * 20) / 20;
    const key = `${id}:${w.toFixed(2)}`;
    if (gloveMatCache[key]) return gloveMatCache[key];

    const meta = GLOVE_BY_ID[id];
    const pbr = meta.pbr;
    let mapTex = null;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof THREE !== 'undefined' && THREE.CanvasTexture) {
      const s = 256;
      const c = document.createElement('canvas');
      c.width = c.height = s;
      const g = c.getContext && c.getContext('2d');
      if (g) {
        g.fillStyle = pbr.base;
        g.fillRect(0, 0, s, s);
        // 掌部加强与指节护甲分块
        g.fillStyle = pbr.palm;
        g.fillRect(0, s * 0.56, s, s * 0.44);
        g.fillStyle = pbr.knuckle;
        g.fillRect(0, s * 0.16, s, s * 0.18);
        // 纹理编织/碳纤/皮革细节
        if (pbr.pattern === 'carbon' || pbr.pattern === 'weave') {
          g.fillStyle = 'rgba(255,255,255,0.08)';
          for (let y = 0; y < s; y += 12) {
            for (let x = 0; x < s; x += 12) {
              if (((x / 12) + (y / 12)) & 1) g.fillRect(x, y, 6, 6);
            }
          }
        } else if (pbr.pattern === 'hex') {
          g.strokeStyle = 'rgba(255,255,255,0.14)';
          g.lineWidth = 1.5;
          for (let y = 8; y < s; y += 22) {
            for (let x = 8; x < s; x += 22) {
              g.strokeRect(x, y, 14, 14);
            }
          }
        }
        // 战术缝线
        g.strokeStyle = pbr.stitch;
        g.lineWidth = 2;
        if (typeof g.setLineDash === 'function') g.setLineDash([6, 4]);
        g.beginPath();
        g.moveTo(0, s * 0.16); g.lineTo(s, s * 0.16);
        g.moveTo(0, s * 0.34); g.lineTo(s, s * 0.34);
        g.moveTo(0, s * 0.56); g.lineTo(s, s * 0.56);
        g.stroke();
        if (typeof g.setLineDash === 'function') g.setLineDash([]);
        // 磨损战损痕迹（随 wear 0..0.75 渐显）
        if (w > 0.02) {
          const wNorm = clampNum(w / 0.75, 0, 1);
          g.fillStyle = `rgba(92,84,74,${(wNorm * 0.38).toFixed(3)})`;
          for (let i = 0; i < Math.round(32 * wNorm); i++) {
            const wx = makeHash(i, 1, 8801) * s;
            const wy = makeHash(i, 2, 8801) * s;
            const wr = 6 + makeHash(i, 3, 8801) * 18;
            g.beginPath();
            g.arc(wx, wy, wr, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
      mapTex = new THREE.CanvasTexture(c);
      mapTex.wrapS = mapTex.wrapT = THREE.RepeatWrapping;
      mapTex.encoding = THREE.sRGBEncoding;
      mapTex.needsUpdate = true;
    }

    if (typeof THREE !== 'undefined' && typeof THREE.MeshStandardMaterial === 'function') {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: mapTex,
        metalness: clampNum(pbr.metalness * (1 - w * 0.35), 0.02, 0.75),
        roughness: clampNum(pbr.roughness + w * 0.24, 0.25, 0.98),
        envMapIntensity: clampNum(0.95 - w * 0.35, 0.45, 1.15),
      });
      mat.userData = { gloveId: id, wear: w, isCosmeticGlove: true };
      gloveMatCache[key] = mat;
      return mat;
    }

    const stubMat = {
      isMaterial: true,
      color: { hex: pbr.base },
      metalness: pbr.metalness,
      roughness: clampNum(pbr.roughness + w * 0.24, 0.25, 0.98),
      userData: { gloveId: id, wear: w, isCosmeticGlove: true },
    };
    gloveMatCache[key] = stubMat;
    return stubMat;
  }

  // -------------------- 解锁判断与 C06 安全回退 --------------------
  function defaultIsUnlocked(kind, id, opts) {
    if (opts && typeof opts.isUnlocked === 'function') {
      return Boolean(opts.isUnlocked(kind, id));
    }
    const normK = String(kind || '').toLowerCase();
    const cleanId = String(id || '').trim().toLowerCase();
    if (!cleanId) return false;

    if (normK === 'skin') {
      const known = (typeof Skins !== 'undefined' && Skins.BY_ID)
        ? Boolean(Skins.BY_ID[cleanId])
        : (cleanId === 'default' || REACTIVE_SKINS.includes(cleanId));
      if (!known) return false;
      if (cleanId === 'default' || REACTIVE_SKINS.includes(cleanId)) return true;
      if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.isItemUnlocked === 'function') {
        return SandstormAccount.isItemUnlocked('skin', cleanId);
      }
      const meta = typeof Skins !== 'undefined' && Skins.BY_ID ? Skins.BY_ID[cleanId] : null;
      return !meta || meta.unlockType === 'free';
    }
    if (normK === 'charm') {
      if (cleanId === 'none') return true;
      const known = (typeof Skins !== 'undefined' && Skins.CHARM_BY_ID) ? Boolean(Skins.CHARM_BY_ID[cleanId]) : true;
      if (!known) return false;
      if (typeof SandstormAccount !== 'undefined' && typeof SandstormAccount.isItemUnlocked === 'function') {
        return SandstormAccount.isItemUnlocked('charm', cleanId);
      }
      const meta = typeof Skins !== 'undefined' && Skins.CHARM_BY_ID ? Skins.CHARM_BY_ID[cleanId] : null;
      return !meta || meta.unlockType === 'free';
    }
    if (normK === 'glove') {
      if (!GLOVE_BY_ID[cleanId]) return false;
      return GLOVE_BY_ID[cleanId].unlockType === 'free';
    }
    if (normK === 'sticker') {
      if (!STICKER_BY_ID[cleanId]) return false;
      return STICKER_BY_ID[cleanId].unlockType === 'free';
    }
    if (normK === 'dogtag') {
      const validStyles = ['tactical_steel', 'obsidian_gold', 'crimson_carbon', 'arctic_titanium', 'neon_pulse'];
      if (!validStyles.includes(cleanId)) return false;
      if (cleanId === 'tactical_steel') return true;
      if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.isCosmeticUnlocked === 'function') {
        return window.AchievementsV9.isCosmeticUnlocked('dogtag', cleanId);
      }
      return false;
    }
    if (normK === 'music') {
      const validKits = ['default_sandstorm', 'synth_overdrive', 'desert_brass', 'cyber_pulse', 'orchestral_valor', 'silent_kit'];
      if (!validKits.includes(cleanId)) return false;
      if (cleanId === 'default_sandstorm' || cleanId === 'synth_overdrive' || cleanId === 'silent_kit') return true;
      if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.isCosmeticUnlocked === 'function') {
        return window.AchievementsV9.isCosmeticUnlocked('music', cleanId);
      }
      return false;
    }
    return false;
  }

  // -------------------- C05 回合反应涂装状态机 --------------------
  function ensureReactiveEntry(actorId) {
    const key = String(actorId || 'local');
    if (!reactiveByActor[key]) {
      reactiveByActor[key] = { kills: 0, stage: 0, roundState: 'live', intensity: 0 };
    }
    return reactiveByActor[key];
  }

  function killsToStage(kills, roundState) {
    const k = Math.max(0, Math.floor(Number(kills) || 0));
    let stage = 0;
    if (k >= 4) stage = 3;
    else if (k >= 2) stage = 2;
    else if (k >= 1) stage = 1;
    if (roundState === 'bomb_planted' && stage < 1) stage = 1;
    return Math.min(REACTIVE_MAX_STAGE, stage);
  }

  function syncLocalReactiveUniform() {
    const localEntry = reactiveByActor.local || { stage: 0 };
    if (typeof Skins !== 'undefined' && typeof Skins.setReactiveStage === 'function') {
      Skins.setReactiveStage(localEntry.stage);
    }
  }

  // -------------------- 同步序列化 & 时间戳/墓碑合并助手 --------------------
  function exportSyncState() {
    const clean = migrateState(state);
    delete clean.ownerId;
    return clean;
  }

  function mergeKeyedMapWithTombstones(exMap, exMeta, exDel, incMap, incMeta, incDel, preferIncoming, cloneFn) {
    const outMap = {};
    const outMeta = {};
    const outDel = {};
    const keys = new Set([
      ...Object.keys(exMap || {}),
      ...Object.keys(exDel || {}),
      ...Object.keys(incMap || {}),
      ...Object.keys(incDel || {}),
    ]);
    for (const k of keys) {
      const hasEx = Object.prototype.hasOwnProperty.call(exMap || {}, k);
      const hasInc = Object.prototype.hasOwnProperty.call(incMap || {}, k);
      const exDelTs = sanitizeTs(exDel && exDel[k]);
      const incDelTs = sanitizeTs(incDel && incDel[k]);
      const exWriteTs = hasEx ? (sanitizeTs(exMeta && exMeta[k]) || 1) : 0;
      const incWriteTs = hasInc ? (sanitizeTs(incMeta && incMeta[k]) || 1) : 0;

      const exIsDel = exDelTs > exWriteTs;
      const incIsDel = incDelTs > incWriteTs;
      const exTs = exIsDel ? exDelTs : exWriteTs;
      const incTs = incIsDel ? incDelTs : incWriteTs;

      if (exTs === 0 && incTs === 0) continue;

      let chooseInc;
      if (exTs === 0) {
        chooseInc = true;
      } else if (incTs === 0) {
        chooseInc = false;
      } else if (incTs !== exTs) {
        chooseInc = incTs > exTs;
      } else {
        // 时间戳相同时：如一方有显式墓碑，按 preferIncoming 与墓碑优先处理
        if (incIsDel && !exIsDel && preferIncoming) chooseInc = true;
        else if (exIsDel && !incIsDel && !preferIncoming) chooseInc = false;
        else chooseInc = Boolean(preferIncoming);
      }

      if (chooseInc) {
        if (incIsDel) {
          outDel[k] = incDelTs;
        } else if (hasInc) {
          outMap[k] = cloneFn ? cloneFn(incMap[k]) : incMap[k];
          if (sanitizeTs(incMeta && incMeta[k]) > 0) outMeta[k] = sanitizeTs(incMeta[k]);
        }
      } else {
        if (exIsDel) {
          outDel[k] = exDelTs;
        } else if (hasEx) {
          outMap[k] = cloneFn ? cloneFn(exMap[k]) : exMap[k];
          if (sanitizeTs(exMeta && exMeta[k]) > 0) outMeta[k] = sanitizeTs(exMeta[k]);
        }
      }
    }
    return { map: outMap, meta: outMeta, deleted: outDel };
  }

  function clearActiveLoadoutInternal(shouldEmit) {
    activeMatchLoadout = null;
    if (typeof Skins !== 'undefined' && typeof Skins.setLoadoutOverride === 'function') {
      Skins.setLoadoutOverride(null);
    }
    if (typeof window !== 'undefined' && window.AchievementsV9) {
      if (typeof window.AchievementsV9.setLoadoutOverride === 'function') {
        window.AchievementsV9.setLoadoutOverride(null);
      } else if (savedGlobalAchCosmetics) {
        const prev = savedGlobalAchCosmetics;
        savedGlobalAchCosmetics = null;
        if (typeof window.AchievementsV9.setEquippedDogtagStyle === 'function' && prev.dogtagStyle) {
          window.AchievementsV9.setEquippedDogtagStyle(prev.dogtagStyle, { force: true });
        }
        if (typeof window.AchievementsV9.setEquippedMvpMusicKit === 'function' && prev.mvpMusicKit) {
          window.AchievementsV9.setEquippedMvpMusicKit(prev.mvpMusicKit, { force: true });
        }
      }
    }
    if (shouldEmit) emitChange();
  }

  function cancelAllDraftsInternal(shouldEmit) {
    const keys = Object.keys(stickerDrafts);
    for (let i = 0; i < keys.length; i++) delete stickerDrafts[keys[i]];
    if (shouldEmit && keys.length > 0) emitChange();
    return keys.length;
  }

  // -------------------- 公开 API --------------------
  const CosmeticsV9 = {
    VERSION: '9.0.0',
    SCHEMA_VERSION,
    MAX_STICKER_SLOTS,
    MAX_SCRAPE_STAGE,
    NAME_TAG_MIN_LEN,
    NAME_TAG_MAX_LEN,
    REACTIVE_MAX_STAGE,
    OPTIC_SAFE_ZONE,
    TEAMS,
    MODE_GROUPS,
    STICKER_CATALOG,
    STICKER_BY_ID,
    GLOVE_CATALOG,
    GLOVE_BY_ID,
    REACTIVE_SKINS,

    onChange(fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return () => listeners.delete(fn);
    },

    // ---- C01 贴纸编辑器（草稿/取消/提交/安全区/纹理/迁移） ----
    isInsideOpticSafeZone,
    clampStickerPlacement,
    renderStickerTexture,
    migrateState,

    getStickers(weaponId) {
      const wid = normWeaponId(weaponId);
      if (!wid) return [];
      return cloneStickers(state.stickers[wid] || []);
    },

    getActiveStickers(weaponId) {
      const wid = normWeaponId(weaponId);
      if (!wid) return [];
      if (stickerDrafts[wid]) return cloneStickers(stickerDrafts[wid]);
      if (activeMatchLoadout && activeMatchLoadout.stickers && Array.isArray(activeMatchLoadout.stickers[wid])) {
        return cloneStickers(activeMatchLoadout.stickers[wid]);
      }
      return cloneStickers(state.stickers[wid] || []);
    },

    hasStickerDraft(weaponId) {
      const wid = normWeaponId(weaponId);
      return Boolean(wid && stickerDrafts[wid]);
    },

    beginStickerDraft(weaponId) {
      const wid = normWeaponId(weaponId);
      if (!wid) return [];
      stickerDrafts[wid] = cloneStickers(state.stickers[wid] || []);
      return cloneStickers(stickerDrafts[wid]);
    },

    getStickerDraft(weaponId) {
      const wid = normWeaponId(weaponId);
      if (!wid || !stickerDrafts[wid]) return null;
      return cloneStickers(stickerDrafts[wid]);
    },

    updateStickerDraft(weaponId, slot, patch) {
      const wid = normWeaponId(weaponId);
      const sl = Math.max(0, Math.min(MAX_STICKER_SLOTS - 1, Math.floor(Number(slot) || 0)));
      if (!wid) return { slot: sl, entry: null, clamped: false, opticClamped: false, draft: [] };
      if (!stickerDrafts[wid]) {
        stickerDrafts[wid] = cloneStickers(state.stickers[wid] || []);
      }
      const draft = stickerDrafts[wid];
      const idx = draft.findIndex((s) => s.slot === sl);
      const prev = idx >= 0 ? draft[idx] : { slot: sl, stickerId: '', x: [-0.46, -0.15, 0.16, 0.46][sl], y: -0.04, scale: 1.0, rotDeg: 0, scrape: 0 };
      const merged = Object.assign({}, prev, isPlainObj(patch) ? patch : {}, { slot: sl });

      if (!merged.stickerId || merged.stickerId === 'none') {
        if (idx >= 0) draft.splice(idx, 1);
        emitChange();
        return { slot: sl, entry: null, clamped: false, opticClamped: false, draft: cloneStickers(draft) };
      }

      const { entry, clamped, opticClamped } = clampStickerPlacement(merged, wid);
      if (!entry.stickerId) {
        if (idx >= 0) draft.splice(idx, 1);
        emitChange();
        return { slot: sl, entry: null, clamped: true, opticClamped, draft: cloneStickers(draft) };
      }

      if (idx >= 0) draft[idx] = entry;
      else draft.push(entry);
      draft.sort((a, b) => a.slot - b.slot);
      emitChange();
      return { slot: sl, entry: Object.assign({}, entry), clamped, opticClamped, draft: cloneStickers(draft) };
    },

    removeStickerDraft(weaponId, slot) {
      return CosmeticsV9.updateStickerDraft(weaponId, slot, { stickerId: 'none' });
    },

    cancelStickerDraft(weaponId) {
      const wid = normWeaponId(weaponId);
      if (wid && stickerDrafts[wid]) {
        delete stickerDrafts[wid];
        emitChange();
      }
      return wid ? cloneStickers(state.stickers[wid] || []) : [];
    },

    cancelAllDrafts() {
      return cancelAllDraftsInternal(true);
    },

    commitStickerDraft(weaponId) {
      const wid = normWeaponId(weaponId);
      if (!wid) return [];
      if (stickerDrafts[wid]) {
        const clean = sanitizeWeaponStickers(stickerDrafts[wid], wid);
        const ts = nextMutationTs();
        if (clean.length) {
          state.stickers[wid] = clean;
          state._meta.stickers[wid] = ts;
          delete state._deleted.stickers[wid];
        } else {
          delete state.stickers[wid];
          delete state._meta.stickers[wid];
          state._deleted.stickers[wid] = ts;
        }
        delete stickerDrafts[wid];
        persistState(true);
      }
      return cloneStickers(state.stickers[wid] || []);
    },

    setStickersCommitted(weaponId, list) {
      const wid = normWeaponId(weaponId);
      if (!wid) return [];
      const clean = sanitizeWeaponStickers(list, wid);
      const ts = nextMutationTs();
      if (clean.length) {
        state.stickers[wid] = clean;
        state._meta.stickers[wid] = ts;
        delete state._deleted.stickers[wid];
      } else {
        delete state.stickers[wid];
        delete state._meta.stickers[wid];
        state._deleted.stickers[wid] = ts;
      }
      delete stickerDrafts[wid];
      persistState(true);
      return cloneStickers(state.stickers[wid] || []);
    },

    // ---- C02 自定义武器铭牌（校验/存取/他枪安全隔离） ----
    validateNameTag,
    formatPlainTextNameTag,

    getWeaponNameTag(weaponId) {
      const wid = normWeaponId(weaponId);
      if (!wid) return '';
      return typeof state.nameTags[wid] === 'string' ? state.nameTags[wid] : '';
    },

    setWeaponNameTag(weaponId, raw) {
      const wid = normWeaponId(weaponId);
      if (!wid) return { ok: false, text: '', error: '无效武器标识', code: 'INVALID_WEAPON' };
      const rawStr = raw == null ? '' : String(raw).trim();
      const ts = nextMutationTs();
      if (!rawStr) {
        delete state.nameTags[wid];
        delete state._meta.nameTags[wid];
        state._deleted.nameTags[wid] = ts;
        persistState(true);
        return { ok: true, text: '', error: '', code: 'CLEARED' };
      }
      const res = validateNameTag(rawStr);
      if (!res.ok) return res;
      state.nameTags[wid] = res.text;
      state._meta.nameTags[wid] = ts;
      delete state._deleted.nameTags[wid];
      persistState(true);
      return res;
    },

    // 严格隔离：拾取他人武器只展示对方铭牌（纯文本验证），绝不修改 ownSavedTags 或本地收藏！
    getEffectiveNameTag(weaponInst, ownSavedTags, ownOwnerId) {
      const inst = isPlainObj(weaponInst) ? weaponInst : null;
      const wid = normWeaponId((inst && (inst.id || inst.weaponId)) || (typeof weaponInst === 'string' ? weaponInst : ''));
      const savedMap = isPlainObj(ownSavedTags)
        ? ownSavedTags
        : ((activeMatchLoadout && isPlainObj(activeMatchLoadout.nameTags) && wid && typeof activeMatchLoadout.nameTags[wid] === 'string')
          ? activeMatchLoadout.nameTags
          : state.nameTags);

      if (inst) {
        const instOwner = inst.ownerId != null ? String(inst.ownerId) : '';
        const localOwner = ownOwnerId != null ? String(ownOwnerId) : '';
        const isForeign = Boolean(
          inst.isForeign ||
          inst.foreignTag ||
          (instOwner && localOwner && instOwner !== localOwner) ||
          (instOwner && instOwner !== 'local' && instOwner !== 'self' && !localOwner),
        );
        const rawForeign = inst.customNameTag !== undefined ? inst.customNameTag : (inst.nameTag !== undefined ? inst.nameTag : inst.foreignTag);
        if (isForeign) {
          if (typeof rawForeign === 'string' && rawForeign.trim()) {
            const vr = validateNameTag(rawForeign);
            return vr.ok ? vr.text : '';
          }
          // 他人无铭牌的武器也不显示本机自己的铭牌，避免误认
          return '';
        }
        if (typeof rawForeign === 'string' && rawForeign.trim()) {
          const vr = validateNameTag(rawForeign);
          if (vr.ok) return vr.text;
        }
      }

      if (wid && typeof savedMap[wid] === 'string' && savedMap[wid].trim()) {
        const vr = validateNameTag(savedMap[wid]);
        return vr.ok ? vr.text : '';
      }
      return '';
    },

    // ---- C03 独立手套饰品 ----
    getGloveMaterial,

    getEquippedGlove(team = 'CT', modeGroup) {
      const tm = normTeam(team);
      if (modeGroup) {
        const mg = normModeGroup(modeGroup);
        const preset = state.loadouts[tm] && state.loadouts[tm][mg];
        if (preset && preset.gloves && GLOVE_BY_ID[preset.gloves.id]) {
          return { id: preset.gloves.id, wear: preset.gloves.wear };
        }
      }
      const g = state.gloves[tm] || { id: tm === 'T' ? 'desert_nomad' : 'tactical_black', wear: 0.08 };
      return { id: GLOVE_BY_ID[g.id] ? g.id : 'tactical_black', wear: clampNum(g.wear, 0, 0.75) };
    },

    setEquippedGlove(team, gloveId, wear, modeGroup) {
      const tm = normTeam(team);
      const id = GLOVE_BY_ID[gloveId] ? gloveId : 'tactical_black';
      const prev = CosmeticsV9.getEquippedGlove(tm, modeGroup);
      const w = round3(clampNum(wear != null ? wear : prev.wear, 0, 0.75));
      const spec = { id, wear: w };
      const ts = nextMutationTs();
      if (modeGroup) {
        const mg = normModeGroup(modeGroup);
        state.loadouts[tm][mg].gloves = Object.assign({}, spec);
        state._meta.loadouts[`${tm}:${mg}`] = ts;
        delete state._deleted.loadouts[`${tm}:${mg}`];
        if (mg === 'default') {
          state.gloves[tm] = Object.assign({}, spec);
          state._meta.gloves[tm] = ts;
        }
      } else {
        state.gloves[tm] = Object.assign({}, spec);
        state.loadouts[tm].default.gloves = Object.assign({}, spec);
        state._meta.gloves[tm] = ts;
        state._meta.loadouts[`${tm}:default`] = ts;
        delete state._deleted.loadouts[`${tm}:default`];
      }
      persistState(true);
      return spec;
    },

    // ---- C05 动态反应涂装 ----
    getReactiveState(actorId = 'local') {
      const e = ensureReactiveEntry(actorId);
      return { kills: e.kills, stage: e.stage, roundState: e.roundState, intensity: round3(e.stage / REACTIVE_MAX_STAGE) };
    },

    onRoundKill(actorId = 'local', killCount) {
      const e = ensureReactiveEntry(actorId);
      if (typeof killCount === 'number' && Number.isFinite(killCount)) {
        e.kills = Math.max(0, Math.floor(killCount));
      } else {
        e.kills += 1;
      }
      e.stage = killsToStage(e.kills, e.roundState);
      e.intensity = round3(e.stage / REACTIVE_MAX_STAGE);
      if (String(actorId || 'local') === 'local') syncLocalReactiveUniform();
      emitChange();
      return CosmeticsV9.getReactiveState(actorId);
    },

    onRoundState(roundState, actorId = 'local') {
      const st = String(roundState || 'live').trim().toLowerCase();
      if (st === 'over' || st === 'round_end' || st === 'match_end' || st === 'freeze' || st === 'warmup_reset') {
        return CosmeticsV9.resetRoundReactive(actorId === '*' ? undefined : actorId);
      }
      const e = ensureReactiveEntry(actorId);
      e.roundState = st;
      e.stage = killsToStage(e.kills, st);
      e.intensity = round3(e.stage / REACTIVE_MAX_STAGE);
      if (String(actorId || 'local') === 'local') syncLocalReactiveUniform();
      emitChange();
      return CosmeticsV9.getReactiveState(actorId);
    },

    resetRoundReactive(actorId) {
      if (actorId === undefined || actorId === null || actorId === '*') {
        for (const k of Object.keys(reactiveByActor)) {
          reactiveByActor[k] = { kills: 0, stage: 0, roundState: 'freeze', intensity: 0 };
        }
        reactiveByActor.local = { kills: 0, stage: 0, roundState: 'freeze', intensity: 0 };
      } else {
        reactiveByActor[String(actorId)] = { kills: 0, stage: 0, roundState: 'freeze', intensity: 0 };
      }
      syncLocalReactiveUniform();
      emitChange();
      return CosmeticsV9.getReactiveState(actorId || 'local');
    },

    setPreviewReactiveStage(stage) {
      const s = Math.max(0, Math.min(REACTIVE_MAX_STAGE, Math.round(Number(stage) || 0)));
      const e = ensureReactiveEntry('local');
      e.stage = s;
      e.intensity = round3(s / REACTIVE_MAX_STAGE);
      syncLocalReactiveUniform();
      emitChange();
      return s;
    },

    // ---- C06 按 CT/T 与模式组独立保存/解析装备预设 ----
    modeToGroup,

    getLoadoutPreset(team = 'CT', modeGroup = 'default') {
      const tm = normTeam(team);
      const mg = normModeGroup(modeGroup);
      const src = (state.loadouts[tm] && state.loadouts[tm][mg]) || emptyLoadoutPreset();
      return JSON.parse(JSON.stringify(src));
    },

    saveLoadoutPreset(team = 'CT', modeGroup = 'default', patch = {}, opts = {}) {
      const tm = normTeam(team);
      const mg = normModeGroup(modeGroup);
      const defGlove = (state.gloves[tm] && state.gloves[tm].id) || (tm === 'T' ? 'desert_nomad' : 'tactical_black');
      const prev = opts && opts.replace
        ? emptyLoadoutPreset(defGlove)
        : (state.loadouts[tm][mg] || emptyLoadoutPreset(defGlove));
      const merged = Object.assign({}, prev);
      if (isPlainObj(patch)) {
        if (isPlainObj(patch.skins)) {
          merged.skins = opts && opts.replace ? Object.assign({}, patch.skins) : Object.assign({}, prev.skins, patch.skins);
          for (const [k, v] of Object.entries(patch.skins)) {
            if (v === null || v === '') delete merged.skins[k];
          }
        }
        if (isPlainObj(patch.charms)) {
          merged.charms = opts && opts.replace ? Object.assign({}, patch.charms) : Object.assign({}, prev.charms, patch.charms);
          for (const [k, v] of Object.entries(patch.charms)) {
            if (v === null || v === '') delete merged.charms[k];
          }
        }
        if (isPlainObj(patch.stickers)) {
          merged.stickers = opts && opts.replace ? Object.assign({}, patch.stickers) : Object.assign({}, prev.stickers, patch.stickers);
          for (const [k, v] of Object.entries(patch.stickers)) {
            if (!Array.isArray(v) || v.length === 0) delete merged.stickers[k];
          }
        }
        if (isPlainObj(patch.nameTags)) {
          merged.nameTags = opts && opts.replace ? Object.assign({}, patch.nameTags) : Object.assign({}, prev.nameTags, patch.nameTags);
          for (const [k, v] of Object.entries(patch.nameTags)) {
            if (v === null || v === '') delete merged.nameTags[k];
          }
        }
        if (patch.gloves !== undefined) merged.gloves = patch.gloves;
        if (patch.dogtagStyle !== undefined) merged.dogtagStyle = patch.dogtagStyle;
        if (patch.mvpMusicKit !== undefined) merged.mvpMusicKit = patch.mvpMusicKit;
      }
      const clean = sanitizePreset(merged, defGlove);
      const ts = nextMutationTs();
      const lkey = `${tm}:${mg}`;
      state.loadouts[tm][mg] = clean;
      state._meta.loadouts[lkey] = ts;
      delete state._deleted.loadouts[lkey];
      if (mg === 'default' && patch && patch.gloves !== undefined) {
        state.gloves[tm] = { id: clean.gloves.id, wear: clean.gloves.wear };
        state._meta.gloves[tm] = ts;
      }
      persistState(true);
      return JSON.parse(JSON.stringify(clean));
    },

    clearLoadoutPreset(team = 'CT', modeGroup = 'default') {
      const tm = normTeam(team);
      const mg = normModeGroup(modeGroup);
      const defGlove = tm === 'T' ? 'desert_nomad' : 'tactical_black';
      const lkey = `${tm}:${mg}`;
      const ts = nextMutationTs();
      state.loadouts[tm][mg] = emptyLoadoutPreset(defGlove);
      delete state._meta.loadouts[lkey];
      state._deleted.loadouts[lkey] = ts;
      persistState(true);
      return JSON.parse(JSON.stringify(state.loadouts[tm][mg]));
    },

    resolveLoadout(team = 'CT', modeGroup = 'default', opts = {}) {
      const tm = normTeam(team);
      const mg = normModeGroup(modeGroup);
      const defPreset = (state.loadouts[tm] && state.loadouts[tm].default) || emptyLoadoutPreset(tm === 'T' ? 'desert_nomad' : 'tactical_black');
      const modePreset = (mg !== 'default' && state.loadouts[tm] && state.loadouts[tm][mg]) ? state.loadouts[tm][mg] : null;
      const modeHasCustom = Boolean(
        modePreset &&
        (
          (state._meta && state._meta.loadouts && state._meta.loadouts[`${tm}:${mg}`] > 0) ||
          !isPresetEmpty(modePreset, tm === 'T' ? 'desert_nomad' : 'tactical_black')
        ),
      );
      const fallbacks = [];

      const checkUnlock = (kind, id) => defaultIsUnlocked(kind, id, opts);

      // 合并基础与模式覆盖：skins
      const mergedSkins = Object.assign(
        {},
        (typeof Settings !== 'undefined' && Settings.data && isPlainObj(Settings.data.skins)) ? Settings.data.skins : {},
        defPreset.skins,
        modePreset ? modePreset.skins : {},
      );
      const resolvedSkins = {};
      for (const [wid, skinId] of Object.entries(mergedSkins)) {
        const cleanWid = normWeaponId(wid);
        if (!cleanWid) continue;
        if (checkUnlock('skin', skinId)) {
          resolvedSkins[cleanWid] = skinId;
        } else {
          resolvedSkins[cleanWid] = 'default';
          fallbacks.push({ kind: 'skin', weaponId: cleanWid, requested: skinId, fallback: 'default' });
        }
      }

      // charms
      const mergedCharms = Object.assign(
        {},
        (typeof Settings !== 'undefined' && Settings.data && isPlainObj(Settings.data.weaponCharms)) ? Settings.data.weaponCharms : {},
        defPreset.charms,
        modePreset ? modePreset.charms : {},
      );
      const resolvedCharms = {};
      for (const [wid, charmId] of Object.entries(mergedCharms)) {
        const cleanWid = normWeaponId(wid);
        if (!cleanWid) continue;
        if (checkUnlock('charm', charmId)) {
          resolvedCharms[cleanWid] = charmId;
        } else {
          resolvedCharms[cleanWid] = 'none';
          fallbacks.push({ kind: 'charm', weaponId: cleanWid, requested: charmId, fallback: 'none' });
        }
      }

      // stickers
      const mergedStickers = Object.assign({}, state.stickers, defPreset.stickers, modePreset ? modePreset.stickers : {});
      const resolvedStickers = {};
      for (const [wid, arr] of Object.entries(mergedStickers)) {
        const cleanWid = normWeaponId(wid);
        if (!cleanWid || !Array.isArray(arr)) continue;
        const safeArr = [];
        for (const item of arr) {
          if (!isPlainObj(item)) continue;
          if (checkUnlock('sticker', item.stickerId)) {
            safeArr.push(clampStickerPlacement(item, cleanWid).entry);
          } else {
            fallbacks.push({ kind: 'sticker', weaponId: cleanWid, requested: item.stickerId, fallback: null });
          }
        }
        if (safeArr.length) resolvedStickers[cleanWid] = safeArr;
      }

      // nameTags
      const mergedTags = Object.assign({}, state.nameTags, defPreset.nameTags, modePreset ? modePreset.nameTags : {});
      const resolvedTags = {};
      for (const [wid, txt] of Object.entries(mergedTags)) {
        const cleanWid = normWeaponId(wid);
        if (!cleanWid) continue;
        const vr = validateNameTag(txt);
        if (vr.ok) resolvedTags[cleanWid] = vr.text;
      }

      // gloves（若模式预设未自定义则沿用阵营默认手套）
      const rawGlove = (modeHasCustom && modePreset && modePreset.gloves && modePreset.gloves.id)
        ? modePreset.gloves
        : ((defPreset.gloves && defPreset.gloves.id) ? defPreset.gloves : (state.gloves[tm] || { id: 'tactical_black', wear: 0.08 }));
      let resolvedGlove = { id: rawGlove.id, wear: clampNum(rawGlove.wear, 0, 0.75) };
      if (!checkUnlock('glove', resolvedGlove.id)) {
        fallbacks.push({ kind: 'glove', requested: resolvedGlove.id, fallback: 'tactical_black' });
        resolvedGlove = { id: 'tactical_black', wear: 0.08 };
      }

      // dogtagStyle
      const rawDogtag = (modePreset && modePreset.dogtagStyle)
        || defPreset.dogtagStyle
        || ((typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedDogtagStyle) ? window.AchievementsV9.getEquippedDogtagStyle() : 'tactical_steel');
      let resolvedDogtag = rawDogtag || 'tactical_steel';
      if (!checkUnlock('dogtag', resolvedDogtag)) {
        fallbacks.push({ kind: 'dogtag', requested: resolvedDogtag, fallback: 'tactical_steel' });
        resolvedDogtag = 'tactical_steel';
      }

      // mvpMusicKit
      const rawMusic = (modePreset && modePreset.mvpMusicKit)
        || defPreset.mvpMusicKit
        || ((typeof window !== 'undefined' && window.AchievementsV9 && window.AchievementsV9.getEquippedMvpMusicKit) ? window.AchievementsV9.getEquippedMvpMusicKit() : 'default_sandstorm');
      let resolvedMusic = rawMusic || 'default_sandstorm';
      if (!checkUnlock('music', resolvedMusic)) {
        fallbacks.push({ kind: 'music', requested: resolvedMusic, fallback: 'default_sandstorm' });
        resolvedMusic = 'default_sandstorm';
      }

      return {
        team: tm,
        modeGroup: mg,
        skins: resolvedSkins,
        charms: resolvedCharms,
        stickers: resolvedStickers,
        nameTags: resolvedTags,
        gloves: resolvedGlove,
        glove: Object.assign({}, resolvedGlove),
        dogtagStyle: resolvedDogtag,
        mvpMusicKit: resolvedMusic,
        fallbacks,
      };
    },

    applyLoadoutForMatch(team = 'CT', mode = 'comp', opts = {}) {
      const mg = modeToGroup(mode);
      const resolved = CosmeticsV9.resolveLoadout(team, mg, opts);
      activeMatchLoadout = resolved;

      // 1) 非破坏性应用枪皮 & 挂件覆写（不篡改 Settings.data 全局默认皮肤）
      if (opts.applySkinsOverride !== false && typeof Skins !== 'undefined' && typeof Skins.setLoadoutOverride === 'function') {
        Skins.setLoadoutOverride({
          skins: resolved.skins,
          charms: resolved.charms,
          team: resolved.team,
          modeGroup: resolved.modeGroup,
        });
      }

      // 2) 应用手套及当前 1P 武器外观（枪皮/挂件/贴纸/铭牌）
      const vm = (opts && opts.vm) || (typeof ViewModel !== 'undefined' ? ViewModel._activeInstance : null);
      if (vm) {
        if (typeof vm.applyLoadout === 'function') {
          vm.applyLoadout(resolved, { refreshWeapon: opts.refreshViewModel !== false });
        } else if (typeof vm.setGloves === 'function') {
          vm.setGloves(resolved.gloves.id, resolved.gloves.wear, resolved.team);
        }
      }

      // 3) 非破坏性应用军牌样式 & MVP 音乐盒（退出预览/对局通过 clearActiveLoadout 还原全局配置）
      if (typeof window !== 'undefined' && window.AchievementsV9) {
        if (typeof window.AchievementsV9.setLoadoutOverride === 'function') {
          window.AchievementsV9.setLoadoutOverride({
            dogtagStyle: resolved.dogtagStyle,
            mvpMusicKit: resolved.mvpMusicKit,
          });
        } else {
          if (!savedGlobalAchCosmetics) {
            savedGlobalAchCosmetics = {
              dogtagStyle: typeof window.AchievementsV9.getEquippedDogtagStyle === 'function'
                ? window.AchievementsV9.getEquippedDogtagStyle()
                : 'tactical_steel',
              mvpMusicKit: typeof window.AchievementsV9.getEquippedMvpMusicKit === 'function'
                ? window.AchievementsV9.getEquippedMvpMusicKit()
                : 'default_sandstorm',
            };
          }
          if (typeof window.AchievementsV9.setEquippedDogtagStyle === 'function' && resolved.dogtagStyle) {
            window.AchievementsV9.setEquippedDogtagStyle(resolved.dogtagStyle, { force: false });
          }
          if (typeof window.AchievementsV9.setEquippedMvpMusicKit === 'function' && resolved.mvpMusicKit) {
            window.AchievementsV9.setEquippedMvpMusicKit(resolved.mvpMusicKit, { force: false });
          }
        }
      }
      emitChange();
      return resolved;
    },

    getActiveLoadout() {
      return activeMatchLoadout ? JSON.parse(JSON.stringify(activeMatchLoadout)) : null;
    },

    clearActiveLoadout() {
      clearActiveLoadoutInternal(true);
    },

    isCosmeticUnlocked(kind, id, opts) {
      return defaultIsUnlocked(kind, id, opts);
    },

    // ---- 账号作用域隔离 & 跨设备墓碑合并（RW2 #15） ----
    getAccountScope() {
      return activeOwnerId;
    },

    setAccountScope(userId, opts = {}) {
      const nextScope = sanitizeOwnerId(userId || 'guest');
      const prevScope = activeOwnerId;
      if (nextScope === prevScope) {
        return { prevOwner: prevScope, ownerId: nextScope, switched: false };
      }

      // 切号/登出瞬间立即丢弃未提交草稿与激活预设覆写，严禁跨账号污染！
      cancelAllDraftsInternal(false);
      clearActiveLoadoutInternal(false);

      if (nextScope === 'guest') {
        CosmeticsV9.resetForLogout();
        return { prevOwner: prevScope, ownerId: 'guest', switched: true };
      }

      if (prevScope !== 'guest') {
        // 直接从用户 A 切换到用户 B（未经过登出态）：彻底清空内存与 Settings 缓存，只加载用户 B 自身作用域
        if (typeof Settings !== 'undefined' && Settings.data) {
          Settings.data.cosmeticsV9 = null;
        }
        writeLegacyMeta({
          migrated: true,
          ownerId: prevScope,
          claimableByFirstUser: false,
          migratedAt: new Date().toISOString(),
        });
        activeOwnerId = nextScope;
        state = loadFromStorage(nextScope);
        state.ownerId = nextScope;
        emitChange();
        return { prevOwner: prevScope, ownerId: nextScope, switched: true };
      }

      // prevScope === 'guest' -> 登录用户 nextScope
      const legacyMeta = readLegacyMeta();
      const guestState = state;
      const guestHasData = hasNonEmptyCosmetics(guestState);
      const existingUserState = readScopedStorage(nextScope);
      const allowClaimGuest = opts.discardGuest !== true && opts.claimGuest !== false;

      if (typeof Settings !== 'undefined' && Settings.data && isPlainObj(Settings.data.cosmeticsV9)) {
        const settingsOwner = Settings.data.cosmeticsV9.ownerId ? sanitizeOwnerId(Settings.data.cosmeticsV9.ownerId) : 'guest';
        if (settingsOwner !== 'guest' && settingsOwner !== nextScope) {
          Settings.data.cosmeticsV9 = null;
        }
      }

      activeOwnerId = nextScope;
      if (existingUserState) {
        state = existingUserState;
      } else if (allowClaimGuest && guestHasData && (!legacyMeta.migrated || legacyMeta.claimableByFirstUser || legacyMeta.ownerId === 'guest')) {
        state = migrateState(guestState);
        state.ownerId = nextScope;
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(storageKeyForOwner(nextScope), JSON.stringify(state));
            localStorage.removeItem(GUEST_STORAGE_KEY);
            localStorage.removeItem(LEGACY_STORAGE_KEY);
          }
        } catch (e) { /* ignore */ }
      } else {
        state = loadFromStorage(nextScope);
        state.ownerId = nextScope;
      }

      // 只要有真实账号接管过该浏览器，旧版遗留数据立即封存，后续其他账号永不再吸收！
      writeLegacyMeta({
        migrated: true,
        ownerId: nextScope,
        claimableByFirstUser: false,
        migratedAt: new Date().toISOString(),
      });
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(LEGACY_STORAGE_KEY);
        }
      } catch (e) { /* ignore */ }

      emitChange();
      return { prevOwner: prevScope, ownerId: nextScope, switched: true };
    },

    exportSyncState,

    mergeCloudState(cloudRaw, opts = {}) {
      if (!isPlainObj(cloudRaw)) return exportSyncState();

      // 严格校验账号归属：若当前处于另一用户 A，先彻底切至用户 B 隔离域再合并，严禁并入 A 的数据！
      if (typeof opts.ownerUserId === 'string' && opts.ownerUserId.trim()) {
        const targetOwner = sanitizeOwnerId(opts.ownerUserId);
        if (targetOwner !== activeOwnerId) {
          CosmeticsV9.setAccountScope(targetOwner, {
            discardGuest: activeOwnerId !== 'guest',
            claimGuest: activeOwnerId === 'guest',
          });
        }
      }

      const cloud = migrateState(cloudRaw);
      const preferCloud = opts.preferCloud !== false;
      const next = createEmptyState(activeOwnerId);

      // 1) Stickers（带时间戳与墓碑，删除后绝不复活）
      const mStickers = mergeKeyedMapWithTombstones(
        state.stickers,
        state._meta && state._meta.stickers,
        state._deleted && state._deleted.stickers,
        cloud.stickers,
        cloud._meta && cloud._meta.stickers,
        cloud._deleted && cloud._deleted.stickers,
        preferCloud,
        cloneStickers,
      );
      next.stickers = mStickers.map;
      next._meta.stickers = mStickers.meta;
      next._deleted.stickers = mStickers.deleted;

      // 2) NameTags（带时间戳与墓碑，清空最后一条后绝不复活）
      const mTags = mergeKeyedMapWithTombstones(
        state.nameTags,
        state._meta && state._meta.nameTags,
        state._deleted && state._deleted.nameTags,
        cloud.nameTags,
        cloud._meta && cloud._meta.nameTags,
        cloud._deleted && cloud._deleted.nameTags,
        preferCloud,
        null,
      );
      next.nameTags = mTags.map;
      next._meta.nameTags = mTags.meta;
      next._deleted.nameTags = mTags.deleted;

      // 3) Gloves
      for (const tm of TEAMS) {
        const localGTs = sanitizeTs(state._meta && state._meta.gloves && state._meta.gloves[tm]);
        const cloudGTs = sanitizeTs(cloud._meta && cloud._meta.gloves && cloud._meta.gloves[tm]);
        const takeCloud = cloudGTs !== localGTs ? (cloudGTs > localGTs) : preferCloud;
        next.gloves[tm] = takeCloud ? Object.assign({}, cloud.gloves[tm]) : Object.assign({}, state.gloves[tm]);
        next._meta.gloves[tm] = Math.max(localGTs, cloudGTs);
      }

      // 4) Loadouts per (CT|T, default|comp|tdm|fun) with per-slot timestamps & tombstones
      for (const tm of TEAMS) {
        const defG = tm === 'T' ? 'desert_nomad' : 'tactical_black';
        for (const mg of MODE_GROUPS) {
          const lkey = `${tm}:${mg}`;
          const localP = state.loadouts[tm][mg];
          const cloudP = cloud.loadouts[tm][mg];
          const localDelTs = sanitizeTs(state._deleted && state._deleted.loadouts && state._deleted.loadouts[lkey]);
          const cloudDelTs = sanitizeTs(cloud._deleted && cloud._deleted.loadouts && cloud._deleted.loadouts[lkey]);
          const localWTs = sanitizeTs(state._meta && state._meta.loadouts && state._meta.loadouts[lkey]);
          const cloudWTs = sanitizeTs(cloud._meta && cloud._meta.loadouts && cloud._meta.loadouts[lkey]);

          const localIsDel = localDelTs > localWTs;
          const cloudIsDel = cloudDelTs > cloudWTs;
          const localEffTs = localIsDel ? localDelTs : localWTs;
          const cloudEffTs = cloudIsDel ? cloudDelTs : cloudWTs;

          if (localIsDel || cloudIsDel) {
            const chooseCloud = cloudEffTs !== localEffTs ? (cloudEffTs > localEffTs) : preferCloud;
            if (chooseCloud) {
              if (cloudIsDel) {
                next.loadouts[tm][mg] = emptyLoadoutPreset(defG);
                next._deleted.loadouts[lkey] = cloudDelTs;
              } else {
                next.loadouts[tm][mg] = JSON.parse(JSON.stringify(cloudP));
                if (cloudWTs > 0) next._meta.loadouts[lkey] = cloudWTs;
              }
            } else {
              if (localIsDel) {
                next.loadouts[tm][mg] = emptyLoadoutPreset(defG);
                next._deleted.loadouts[lkey] = localDelTs;
              } else {
                next.loadouts[tm][mg] = JSON.parse(JSON.stringify(localP));
                if (localWTs > 0) next._meta.loadouts[lkey] = localWTs;
              }
            }
            continue;
          }

          if (cloudWTs > 0 || localWTs > 0) {
            if (cloudWTs > localWTs || (cloudWTs === localWTs && preferCloud)) {
              next.loadouts[tm][mg] = JSON.parse(JSON.stringify(cloudP));
              next._meta.loadouts[lkey] = cloudWTs;
            } else {
              next.loadouts[tm][mg] = JSON.parse(JSON.stringify(localP));
              next._meta.loadouts[lkey] = localWTs;
            }
            continue;
          }

          // 兼容无时间戳旧快照的字段级合并
          next.loadouts[tm][mg] = preferCloud
            ? {
                skins: Object.assign({}, localP.skins, cloudP.skins),
                charms: Object.assign({}, localP.charms, cloudP.charms),
                stickers: Object.assign({}, localP.stickers, cloudP.stickers),
                nameTags: Object.assign({}, localP.nameTags, cloudP.nameTags),
                gloves: cloudP.gloves || localP.gloves,
                dogtagStyle: cloudP.dogtagStyle || localP.dogtagStyle,
                mvpMusicKit: cloudP.mvpMusicKit || localP.mvpMusicKit,
              }
            : {
                skins: Object.assign({}, cloudP.skins, localP.skins),
                charms: Object.assign({}, cloudP.charms, localP.charms),
                stickers: Object.assign({}, cloudP.stickers, localP.stickers),
                nameTags: Object.assign({}, cloudP.nameTags, localP.nameTags),
                gloves: localP.gloves || cloudP.gloves,
                dogtagStyle: localP.dogtagStyle || cloudP.dogtagStyle,
                mvpMusicKit: localP.mvpMusicKit || cloudP.mvpMusicKit,
              };
        }
      }
      next.updatedAt = cloud.updatedAt || state.updatedAt || new Date().toISOString();
      state = migrateState(next);
      state.ownerId = activeOwnerId;
      persistState(false);
      return exportSyncState();
    },

    resetForLogout() {
      const prevOwner = activeOwnerId;
      cancelAllDraftsInternal(false);
      clearActiveLoadoutInternal(false);
      try {
        if (typeof localStorage !== 'undefined') {
          if (prevOwner && prevOwner !== 'guest') {
            localStorage.removeItem(storageKeyForOwner(prevOwner));
          }
          localStorage.removeItem(GUEST_STORAGE_KEY);
          localStorage.removeItem(LEGACY_STORAGE_KEY);
        }
      } catch (e) { /* ignore */ }
      writeLegacyMeta({
        migrated: true,
        ownerId: '',
        claimableByFirstUser: false,
        migratedAt: new Date().toISOString(),
      });
      if (typeof Settings !== 'undefined' && Settings.data) {
        Settings.data.cosmeticsV9 = null;
      }
      activeOwnerId = 'guest';
      state = createEmptyState('guest');
      emitChange();
    },

    _resetForTest() {
      const prevOwner = activeOwnerId;
      cancelAllDraftsInternal(false);
      clearActiveLoadoutInternal(false);
      savedGlobalAchCosmetics = null;
      activeOwnerId = 'guest';
      lastMutationTs = 0;
      state = createEmptyState('guest');
      for (const k of Object.keys(reactiveByActor)) delete reactiveByActor[k];
      try {
        if (typeof localStorage !== 'undefined') {
          if (prevOwner && prevOwner !== 'guest') {
            localStorage.removeItem(storageKeyForOwner(prevOwner));
          }
          localStorage.removeItem(LEGACY_STORAGE_KEY);
          localStorage.removeItem(GUEST_STORAGE_KEY);
          localStorage.removeItem(LEGACY_MIGRATION_KEY);
        }
      } catch (e) { /* ignore */ }
      syncLocalReactiveUniform();
    },
  };

  if (typeof window !== 'undefined') window.CosmeticsV9 = CosmeticsV9;
  if (typeof globalThis !== 'undefined') globalThis.CosmeticsV9 = CosmeticsV9;
})();
