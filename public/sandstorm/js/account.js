'use strict';

// ============================================================
// Sandstorm Account Bridge — 账号同步、游客数据迁移、段位元信息与跨框通信
// ============================================================

const SANDSTORM_SYNC_META_KEY = 'sandstorm_sync_meta_v1';
const SANDSTORM_GUEST_DELTA_KEY = 'sandstorm_guest_delta_v1';
const SANDSTORM_GUEST_CLAIMS_KEY = 'sandstorm_guest_claims_v1';
const SANDSTORM_CAREER_KEY = 'sandstorm_career_v1';
const SANDSTORM_MAX_PARKED_CLAIMS = 16;
const SANDSTORM_MAX_ABSORBED_BATCH_IDS = 64;
const SANDSTORM_MAX_MEM_ABSORBED_BATCH_IDS = 256;
const SANDSTORM_LEGACY_UNBATCHED_ID = 'ub_legacy_unbatched';

const SANDSTORM_FREE_SKINS = new Set([
  'default', 'asiimov', 'fade', 'dragon', 'doppler', 'printstream', 'cyber', 'arctic', 'gold',
  'case_hardened', 'damascus', 'oni_crimson', 'desert_strike', 'prismatic',
  'mars_forge', 'nebula_carbon', 'orbital_white',
  'reactive_ember', 'reactive_plasma', 'reactive_prism',
]);
const SANDSTORM_FREE_CHARMS = new Set([
  'none', 'charm_karambit', 'charm_mars', 'charm_he', 'charm_dice',
]);
const SANDSTORM_ALL_SKINS = new Set([
  'default', 'asiimov', 'fade', 'dragon', 'doppler', 'printstream', 'cyber', 'arctic', 'gold',
  'case_hardened', 'damascus', 'oni_crimson', 'desert_strike', 'prismatic',
  'magma', 'singularity', 'biovenom', 'royal_aurora',
  'mars_forge', 'nebula_carbon', 'orbital_white',
  'reactive_ember', 'reactive_plasma', 'reactive_prism',
]);
const SANDSTORM_ALL_CHARMS = new Set([
  'none', 'charm_karambit', 'charm_mars', 'charm_he', 'charm_dice', 'charm_virus', 'charm_crown',
]);

const SANDSTORM_RANK_LIST = Object.freeze([
  { id: 'private', tier: 1, name: '列兵', minXp: 0, color: '#94a3b8' },
  { id: 'pfc', tier: 2, name: '上等兵', minXp: 200, color: '#64748b' },
  { id: 'corporal', tier: 3, name: '下士', minXp: 600, color: '#38bdf8' },
  { id: 'sergeant', tier: 4, name: '中士', minXp: 1400, color: '#22c55e' },
  { id: 'second-lt', tier: 5, name: '少尉', minXp: 2800, color: '#10b981' },
  { id: 'first-lt', tier: 6, name: '中尉', minXp: 5000, color: '#f59e0b' },
  { id: 'colonel', tier: 7, name: '上校', minXp: 8500, color: '#f97316' },
  { id: 'major-gen', tier: 8, name: '少将', minXp: 14000, color: '#ef4444' },
  { id: 'general', tier: 9, name: '上将', minXp: 22000, color: '#a855f7' },
  { id: 'mars-marshal', tier: 10, name: '火星元帅', minXp: 35000, color: '#e11d48' },
]);

const SANDSTORM_AVATAR_META = Object.freeze({
  orbit: { label: '星环轨迹', accent: '#38bdf8' },
  mars: { label: '火星赤岩', accent: '#e11d48' },
  crosshair: { label: '战术准星', accent: '#f97316' },
  nebula: { label: '深空星云', accent: '#a855f7' },
  saturn: { label: '土星光环', accent: '#f59e0b' },
  falcon: { label: '猎鹰徽章', accent: '#10b981' },
  prism: { label: '光学棱镜', accent: '#06b6d4' },
  nova: { label: '超新星', accent: '#ec4899' },
});

function escAccountHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonParseObject(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (e) {
    return null;
  }
}

const SandstormAccount = {
  user: null,
  profile: null,
  csrfToken: '',
  ready: false,
  syncStatus: 'idle', // 'idle' | 'syncing' | 'synced' | 'error'
  pendingJoinRoom: '',
  _listeners: [],
  _pendingAuthCallbacks: [],
  _readyResolvers: [],
  _initialized: false,
  _receivedParentState: false,
  _applyingCloud: false,
  _saveTimer: null,
  _syncInFlight: null,
  _authSessionGen: 0,
  _profileReqSeq: 0,
  _lastAppliedProfileSeq: 0,
  _pendingSaveOwnerId: '',
  _pendingSaveGen: 0,
  _deferredGuestDelta: null,
  _deferredPendingBatchId: '',
  _deferredPendingBatchIds: null,
  _deferredIncludesLegacyCareer: false,
  _absorbedPendingBatchIds: null,
  _pendingBatchSeq: 0,
  _deferredGuestMatchTokens: null,
  _consumedGuestMatchTokens: null,
  _guestMatchTokenSeq: 0,
  _legacyCareerAbsorbed: false,
  _unpersistedCareerCache: null,

  _bumpAuthSessionGen() {
    this._authSessionGen = (Number(this._authSessionGen) || 0) + 1;
    return this._authSessionGen;
  },

  _cancelPendingSaves() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._pendingSaveOwnerId = '';
    this._pendingSaveGen = 0;
  },

  _isSessionCurrent(ownerId, authSessionGen) {
    if (authSessionGen !== this._authSessionGen) return false;
    const curId = this.getUserId();
    if (!ownerId) return !curId;
    return curId === ownerId;
  },

  isEmbedded() {
    try {
      return Boolean(window.parent && window.parent !== window);
    } catch (e) {
      return false;
    }
  },

  isAuthenticated() {
    return Boolean(this.user && typeof this.user.id === 'string' && this.user.id.length > 0);
  },

  isAdmin() {
    return Boolean(
      (this.user && this.user.role === 'admin') ||
      (this.profile && this.profile.isAdmin === true),
    );
  },

  getWeaponKillsMap() {
    const out = {};
    if (typeof Settings !== 'undefined' && Settings.data && Settings.data.stattrak && typeof Settings.data.stattrak === 'object') {
      for (const k of Object.keys(Settings.data.stattrak)) {
        const n = Math.floor(Number(Settings.data.stattrak[k]) || 0);
        if (n > 0) out[k] = n;
      }
    }
    const career = (this.profile && this.profile.careerTotal) || this.readCareerCache();
    if (career && career.weapons && typeof career.weapons === 'object') {
      for (const k of Object.keys(career.weapons)) {
        const n = Math.floor(Number(career.weapons[k]) || 0);
        if (n > (out[k] || 0)) out[k] = n;
      }
    }
    return out;
  },

  isItemUnlocked(type, rawId) {
    const id = typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
    if (!id) return false;
    const rawType = typeof type === 'string' ? type.trim().toLowerCase() : '';
    if (
      (rawType === 'dogtag' || rawType === 'dogtagstyle' || rawType === 'dogtag_style' || rawType === 'music' || rawType === 'mvpmusickit' || rawType === 'mvp_music' || rawType === 'mvp_music_kit' || rawType === 'mvp') &&
      typeof window !== 'undefined' &&
      window.AchievementsV9 &&
      typeof window.AchievementsV9.isCosmeticUnlocked === 'function'
    ) {
      return window.AchievementsV9.isCosmeticUnlocked(rawType, id, {
        isAdmin: this.isAdmin(),
        profile: this.profile,
      });
    }
    if (
      (rawType === 'glove' || rawType === 'gloves' || rawType === 'sticker' || rawType === 'stickers') &&
      typeof window !== 'undefined' &&
      window.CosmeticsV9 &&
      typeof window.CosmeticsV9.isCosmeticUnlocked === 'function'
    ) {
      const k = rawType.startsWith('glove') ? 'glove' : 'sticker';
      return window.CosmeticsV9.isCosmeticUnlocked(k, id, {
        isAdmin: this.isAdmin(),
        profile: this.profile,
      });
    }
    const normKind = type === 'skins' || type === 'skin'
      ? 'skin'
      : (type === 'charms' || type === 'charm')
        ? 'charm'
        : 'honor';
    const bucketKey = normKind === 'skin' ? 'skins' : normKind === 'charm' ? 'charms' : 'honors';

    if (normKind === 'skin') {
      if (!SANDSTORM_ALL_SKINS.has(id)) return false;
      if (SANDSTORM_FREE_SKINS.has(id)) return true;
      if (this.isAdmin()) return true;
    } else if (normKind === 'charm') {
      if (!SANDSTORM_ALL_CHARMS.has(id)) return false;
      if (SANDSTORM_FREE_CHARMS.has(id)) return true;
      if (this.isAdmin()) return true;
    } else if (this.isAdmin()) {
      return true;
    }

    // 1. 服务端有效解锁列表 & 原始解锁/管理员授予记录
    const prof = this.profile;
    if (prof) {
      if (prof.effectiveUnlocked && Array.isArray(prof.effectiveUnlocked[bucketKey]) && prof.effectiveUnlocked[bucketKey].includes(id)) {
        return true;
      }
      const pu = prof.unlockedItems;
      if (pu && typeof pu === 'object') {
        if (Array.isArray(pu[bucketKey]) && pu[bucketKey].includes(id)) return true;
        if (pu.adminGranted && Array.isArray(pu.adminGranted[bucketKey]) && pu.adminGranted[bucketKey].includes(id)) return true;
      }
    }

    // 2. 本地 Settings / Contracts 解锁记录
    if (typeof Settings !== 'undefined' && Settings.data && Settings.data.unlockedItems) {
      const lu = Settings.data.unlockedItems;
      if (Array.isArray(lu[bucketKey]) && lu[bucketKey].includes(id)) return true;
      if (lu.adminGranted && Array.isArray(lu.adminGranted[bucketKey]) && lu.adminGranted[bucketKey].includes(id)) return true;
    }
    if (typeof Contracts !== 'undefined' && typeof Contracts.isHonorUnlocked === 'function' && Contracts.isHonorUnlocked(bucketKey, id)) {
      return true;
    }

    // 3. 军衔/生涯/熟练度/跑酷自动解锁判定（与 sandstorm-catalog.ts 保持 100% 一致）
    const totalXp = prof && typeof prof.totalXp === 'number' ? prof.totalXp : 0;
    const career = (prof && prof.careerTotal) || this.readCareerCache() || {};
    const totalKills = Math.max(
      prof && typeof prof.totalKills === 'number' ? prof.totalKills : 0,
      Number(career.kills) || 0,
    );
    const localPb = (typeof Settings !== 'undefined' && Settings.data && Number(Settings.data.parkourBestMs)) || 0;
    const parkourBestMs = Math.max(
      prof && typeof prof.parkourBestMs === 'number' ? prof.parkourBestMs : 0,
      localPb,
    );
    const wKills = this.getWeaponKillsMap();
    let hasMaster = false;
    for (const k of Object.keys(wKills)) {
      if (wKills[k] >= 300) { hasMaster = true; break; }
    }

    if (normKind === 'skin') {
      if (id === 'magma') return totalKills >= 500 || hasMaster;
      if (id === 'singularity') return parkourBestMs > 0 || totalXp >= 8500;
      if (id === 'biovenom') return totalKills >= 150;
      if (id === 'royal_aurora') return totalXp >= 35000;
      return false;
    }
    if (normKind === 'charm') {
      if (id === 'charm_virus') return totalKills >= 100;
      if (id === 'charm_crown') return totalXp >= 35000;
      return false;
    }
    if (id === 'parkour_phantom') return parkourBestMs > 0;
    if (id === 'arsenal_master') return hasMaster;
    if (id === 'mars_marshal_seal') return totalXp >= 35000;
    return false;
  },

  getUserId() {
    return this.isAuthenticated() ? this.user.id : '';
  },

  getDisplayName(fallback) {
    if (this.isAuthenticated() && this.user.displayName) {
      return String(this.user.displayName).slice(0, 16);
    }
    return fallback || '火星特勤';
  },

  getAvatarPreset() {
    const preset = this.user && typeof this.user.avatarPreset === 'string' ? this.user.avatarPreset : 'orbit';
    return SANDSTORM_AVATAR_META[preset] ? preset : 'orbit';
  },

  getRankMeta(rankIdOrXp) {
    if (typeof rankIdOrXp === 'number' && Number.isFinite(rankIdOrXp)) {
      const xp = Math.max(0, Math.floor(rankIdOrXp));
      for (let i = SANDSTORM_RANK_LIST.length - 1; i >= 0; i -= 1) {
        if (xp >= SANDSTORM_RANK_LIST[i].minXp) return SANDSTORM_RANK_LIST[i];
      }
      return SANDSTORM_RANK_LIST[0];
    }
    if (typeof rankIdOrXp === 'string') {
      const found = SANDSTORM_RANK_LIST.find((r) => r.id === rankIdOrXp);
      if (found) return found;
    }
    return SANDSTORM_RANK_LIST[0];
  },

  getMyRankProgress() {
    if (this.profile && this.profile.rank && this.profile.rank.rank) {
      return this.profile.rank;
    }
    const xp = this.profile && typeof this.profile.totalXp === 'number' ? this.profile.totalXp : 0;
    const rank = this.getRankMeta(xp);
    const idx = SANDSTORM_RANK_LIST.findIndex((r) => r.id === rank.id);
    const nextRank = idx >= 0 && idx + 1 < SANDSTORM_RANK_LIST.length ? SANDSTORM_RANK_LIST[idx + 1] : null;
    const xpInto = Math.max(0, xp - rank.minXp);
    const span = nextRank ? nextRank.minXp - rank.minXp : null;
    const progressPct = span && span > 0 ? Math.min(100, Math.max(0, Math.round((xpInto / span) * 100))) : 100;
    return { rank, nextRank, currentXp: xp, xpIntoRank: xpInto, xpForNextRank: span, progressPct };
  },

  getAvatarSvg(preset, size) {
    const px = size || 28;
    const key = SANDSTORM_AVATAR_META[preset] ? preset : 'orbit';
    const accent = SANDSTORM_AVATAR_META[key].accent;
    let inner = '<circle cx="12" cy="12" r="4.5" fill="currentColor" opacity="0.9"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-24 12 12)" fill="none" stroke="currentColor" stroke-width="1.6"/>';
    if (key === 'mars') {
      inner = '<circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9.5" cy="9.5" r="2.2" fill="currentColor" opacity="0.85"/><path d="M13 15.5a3.5 3.5 0 0 0 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
    } else if (key === 'crosshair') {
      inner = '<circle cx="12" cy="12" r="6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>';
    } else if (key === 'nebula') {
      inner = '<path d="M12 3.5L14.3 9.7L20.5 12L14.3 14.3L12 20.5L9.7 14.3L3.5 12L9.7 9.7Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.1" fill="currentColor"/>';
    } else if (key === 'saturn') {
      inner = '<circle cx="12" cy="12" r="4.6" fill="none" stroke="currentColor" stroke-width="1.8"/><ellipse cx="12" cy="12" rx="10" ry="3.2" transform="rotate(20 12 12)" fill="none" stroke="currentColor" stroke-width="1.5"/>';
    } else if (key === 'falcon') {
      inner = '<path d="M4 16L12 5L20 16L12 13.2Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.5 17.5L12 15.6L15.5 17.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
    } else if (key === 'prism') {
      inner = '<polygon points="12,4 20,18 4,18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><line x1="12" y1="4" x2="12" y2="18" stroke="currentColor" stroke-width="1.4" opacity="0.8"/>';
    } else if (key === 'nova') {
      inner = '<polygon points="12,3 14.6,9 21,9.5 16,13.8 17.6,20.2 12,16.8 6.4,20.2 8,13.8 3,9.5 9.4,9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>';
    }
    return '<span class="acc-avatar" style="--acc-accent:' + accent + ';width:' + px + 'px;height:' + px + 'px" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" width="' + Math.round(px * 0.68) + '" height="' + Math.round(px * 0.68) + '">' + inner + '</svg></span>';
  },

  getCsrfToken() {
    return this.csrfToken || '';
  },

  _normalizeAbsorbedBatchIds(list, cap) {
    const limit = typeof cap === 'number' && cap > 0 ? cap : SANDSTORM_MAX_ABSORBED_BATCH_IDS;
    const ordered = [];
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i += 1) {
        const id = typeof list[i] === 'string' ? list[i].trim() : '';
        if (!id) continue;
        const idx = ordered.indexOf(id);
        if (idx >= 0) ordered.splice(idx, 1);
        ordered.push(id);
      }
    }
    return ordered.length > limit ? ordered.slice(ordered.length - limit) : ordered;
  },

  _mergeAbsorbedBatchIds(baseList, extraList, cap) {
    const limit = typeof cap === 'number' && cap > 0 ? cap : SANDSTORM_MAX_ABSORBED_BATCH_IDS;
    const combined = [];
    const appendAll = (src) => {
      if (!src) return;
      const arr = Array.isArray(src) ? src : Array.from(src);
      for (let i = 0; i < arr.length; i += 1) {
        const id = typeof arr[i] === 'string' ? arr[i].trim() : '';
        if (!id) continue;
        const idx = combined.indexOf(id);
        if (idx >= 0) combined.splice(idx, 1);
        combined.push(id);
      }
    };
    appendAll(baseList);
    appendAll(extraList);
    return combined.length > limit ? combined.slice(combined.length - limit) : combined;
  },

  getSyncMeta() {
    const parsed = safeJsonParseObject(localStorage.getItem(SANDSTORM_SYNC_META_KEY));
    if (!parsed) return { ownerUserId: '', legacyMigrated: false, absorbedPendingBatchIds: [] };
    return {
      ownerUserId: typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId : '',
      legacyMigrated: Boolean(parsed.legacyMigrated),
      absorbedPendingBatchIds: this._normalizeAbsorbedBatchIds(parsed.absorbedPendingBatchIds, SANDSTORM_MAX_ABSORBED_BATCH_IDS),
    };
  },

  setSyncMeta(meta) {
    try {
      const prev = this.getSyncMeta();
      const input = meta && typeof meta === 'object' ? meta : {};
      const mergedAbsorbed = this._mergeAbsorbedBatchIds(
        prev.absorbedPendingBatchIds,
        input.absorbedPendingBatchIds,
        SANDSTORM_MAX_ABSORBED_BATCH_IDS,
      );
      const payload = {
        ownerUserId: typeof input.ownerUserId === 'string' ? input.ownerUserId : prev.ownerUserId,
        legacyMigrated: input.legacyMigrated !== undefined ? Boolean(input.legacyMigrated) : prev.legacyMigrated,
        absorbedPendingBatchIds: mergedAbsorbed,
      };
      return this._writeStorageJsonStrict(
        SANDSTORM_SYNC_META_KEY,
        payload,
        (reread) =>
          String(reread.ownerUserId || '') === payload.ownerUserId &&
          Boolean(reread.legacyMigrated) === payload.legacyMigrated &&
          mergedAbsorbed.every(
            (bid) => Array.isArray(reread.absorbedPendingBatchIds) && reread.absorbedPendingBatchIds.includes(bid),
          ),
      );
    } catch (e) {
      return false;
    }
  },

  getGuestDelta() {
    return safeJsonParseObject(localStorage.getItem(SANDSTORM_GUEST_DELTA_KEY));
  },

  clearGuestDelta() {
    try { localStorage.removeItem(SANDSTORM_GUEST_DELTA_KEY); } catch (e) { /* ignore */ }
  },

  // V5 #15: 严格持久化并回读校验，禁止 localStorage 写满/抛错时在内存中假装认领成功
  _writeStorageJsonStrict(key, obj, verifyFn) {
    try {
      localStorage.setItem(key, JSON.stringify(obj));
      const reread = safeJsonParseObject(localStorage.getItem(key));
      if (!reread) return false;
      if (typeof verifyFn === 'function' && !verifyFn(reread)) return false;
      return true;
    } catch (e) {
      return false;
    }
  },

  _hasUnownedLegacyCareer() {
    const legacyCareer = this.readCareerCache();
    if (!legacyCareer || legacyCareer._ownerUserId || !this._hasGuestDeltaStats(legacyCareer)) {
      return false;
    }
    if (this._isUnownedCareerMarkerAbsorbed(legacyCareer)) {
      return false;
    }
    if (this._hasLegacyIncludedClaim()) {
      return false;
    }
    return true;
  },

  _hasGuestDeltaStats(delta) {
    if (!delta || typeof delta !== 'object') return false;
    return (
      Number(delta.matches || 0) > 0 ||
      Number(delta.wins || 0) > 0 ||
      Number(delta.kills || 0) > 0 ||
      Number(delta.deaths || 0) > 0 ||
      Number(delta.assists || 0) > 0 ||
      Number(delta.headshots || 0) > 0 ||
      Number(delta.damage || 0) > 0 ||
      Number(delta.mvps || 0) > 0
    );
  },

  _generateGuestMigrationId(userId) {
    const uidPart = String(userId || 'u').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'u';
    const tsPart = Date.now().toString(36);
    const randPart = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    return `gm_${tsPart}_${randPart}_${uidPart}`;
  },

  // 剥离全部客户端内部元数据（claimId / claimedBy / claimedAt / promotedFromLegacy /
  // batchId / absorbedPendingBatchIds / includesLegacyCareer），深拷贝 10 类统计字段，确保发往 /api/sandstorm/sync 的载荷 100% 干净
  _stripGuestDeltaMeta(delta) {
    if (!delta || typeof delta !== 'object') return null;
    const weapons = {};
    if (delta.weapons && typeof delta.weapons === 'object') {
      for (const wid of Object.keys(delta.weapons)) {
        const cnt = Number(delta.weapons[wid] || 0);
        if (cnt > 0) weapons[wid] = cnt;
      }
    }
    const maps = {};
    if (delta.maps && typeof delta.maps === 'object') {
      for (const mid of Object.keys(delta.maps)) {
        const src = delta.maps[mid];
        if (src && typeof src === 'object') {
          maps[mid] = { played: Number(src.played || 0), wins: Number(src.wins || 0) };
        }
      }
    }
    const out = {
      matches: Number(delta.matches || 0),
      wins: Number(delta.wins || 0),
      kills: Number(delta.kills || 0),
      deaths: Number(delta.deaths || 0),
      assists: Number(delta.assists || 0),
      headshots: Number(delta.headshots || 0),
      damage: Number(delta.damage || 0),
      mvps: Number(delta.mvps || 0),
      weapons,
      maps,
    };
    if (typeof delta.updatedAt === 'string' && delta.updatedAt) {
      out.updatedAt = delta.updatedAt;
    }
    return out;
  },

  _cloneGuestDeltaEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const out = this._stripGuestDeltaMeta(entry);
    if (typeof entry.claimId === 'string' && entry.claimId.trim()) {
      out.claimId = entry.claimId.trim();
    }
    if (typeof entry.claimedBy === 'string' && entry.claimedBy.trim()) {
      out.claimedBy = entry.claimedBy.trim();
    }
    if (Number(entry.claimedAt) > 0) {
      out.claimedAt = Number(entry.claimedAt);
    }
    if (entry.promotedFromLegacy) {
      out.promotedFromLegacy = true;
    }
    if (entry.includesLegacyCareer) {
      out.includesLegacyCareer = true;
    }
    if (typeof entry.batchId === 'string' && entry.batchId.trim()) {
      out.batchId = entry.batchId.trim();
    }
    const absorbed = this._normalizeAbsorbedBatchIds(entry.absorbedPendingBatchIds, SANDSTORM_MAX_ABSORBED_BATCH_IDS);
    if (absorbed.length > 0) {
      out.absorbedPendingBatchIds = absorbed;
    }
    return out;
  },

  _readParkedGuestClaims() {
    const raw = safeJsonParseObject(localStorage.getItem(SANDSTORM_GUEST_CLAIMS_KEY));
    return raw || {};
  },

  _writeParkedGuestClaims(map) {
    try {
      const keys = map && typeof map === 'object' ? Object.keys(map) : [];
      if (!keys.length) {
        localStorage.removeItem(SANDSTORM_GUEST_CLAIMS_KEY);
        return localStorage.getItem(SANDSTORM_GUEST_CLAIMS_KEY) == null;
      }
      const nextMap = {};
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        const cloned = this._cloneGuestDeltaEntry(map[k]);
        if (cloned) nextMap[k] = cloned;
      }
      const nextKeys = Object.keys(nextMap);
      if (!nextKeys.length) {
        localStorage.removeItem(SANDSTORM_GUEST_CLAIMS_KEY);
        return localStorage.getItem(SANDSTORM_GUEST_CLAIMS_KEY) == null;
      }
      // V6 #15: 若暂存表已满，不再静默裁掉最早未结算 claim 并返回 true，而是拒绝写入并上报 parked_capacity_full
      if (nextKeys.length > SANDSTORM_MAX_PARKED_CLAIMS) {
        this._lastGuestClaimError = 'parked_capacity_full';
        return false;
      }
      return this._writeStorageJsonStrict(
        SANDSTORM_GUEST_CLAIMS_KEY,
        nextMap,
        (reread) => Object.keys(nextMap).every((k) => {
          const expected = nextMap[k];
          const got = reread[k];
          if (!got) return false;
          if (String(got.claimId || '') !== String(expected.claimId || '')) return false;
          if (String(got.claimedBy || '') !== String(expected.claimedBy || '')) return false;
          if (expected.includesLegacyCareer && got.includesLegacyCareer !== true) return false;
          if (Array.isArray(expected.absorbedPendingBatchIds) && expected.absorbedPendingBatchIds.length > 0) {
            if (!Array.isArray(got.absorbedPendingBatchIds)) return false;
            if (!expected.absorbedPendingBatchIds.every((bid) => got.absorbedPendingBatchIds.includes(bid))) return false;
          }
          return true;
        }),
      );
    } catch (e) {
      return false;
    }
  },

  _parkClaimedGuestDelta(claimedDelta) {
    if (!claimedDelta || typeof claimedDelta !== 'object') return false;
    if (!claimedDelta.claimId || !claimedDelta.claimedBy || !this._hasGuestDeltaStats(claimedDelta)) return false;
    const map = this._readParkedGuestClaims();
    const cid = String(claimedDelta.claimId);
    map[cid] = this._cloneGuestDeltaEntry(claimedDelta);
    const ok = this._writeParkedGuestClaims(map);
    if (!ok) {
      if (this._lastGuestClaimError !== 'parked_capacity_full') {
        this._lastGuestClaimError = 'park_persist_failed';
      }
    }
    return ok;
  },

  _mergeGuestDeltaStats(base, add) {
    const cur = base && typeof base === 'object'
      ? {
          matches: Number(base.matches || 0),
          wins: Number(base.wins || 0),
          kills: Number(base.kills || 0),
          deaths: Number(base.deaths || 0),
          assists: Number(base.assists || 0),
          headshots: Number(base.headshots || 0),
          damage: Number(base.damage || 0),
          mvps: Number(base.mvps || 0),
          weapons: base.weapons && typeof base.weapons === 'object' ? Object.assign({}, base.weapons) : {},
          maps: {},
          updatedAt: typeof base.updatedAt === 'string' ? base.updatedAt : '',
        }
      : {
          matches: 0,
          wins: 0,
          kills: 0,
          deaths: 0,
          assists: 0,
          headshots: 0,
          damage: 0,
          mvps: 0,
          weapons: {},
          maps: {},
          updatedAt: '',
        };
    if (base && base.maps && typeof base.maps === 'object') {
      for (const mid of Object.keys(base.maps)) {
        const src = base.maps[mid];
        if (src && typeof src === 'object') {
          cur.maps[mid] = { played: Number(src.played || 0), wins: Number(src.wins || 0) };
        }
      }
    }
    if (add && typeof add === 'object') {
      cur.matches += Number(add.matches || 0);
      cur.wins += Number(add.wins || 0);
      cur.kills += Number(add.kills || 0);
      cur.deaths += Number(add.deaths || 0);
      cur.assists += Number(add.assists || 0);
      cur.headshots += Number(add.headshots || 0);
      cur.damage += Number(add.damage || 0);
      cur.mvps += Number(add.mvps || 0);
      if (add.weapons && typeof add.weapons === 'object') {
        for (const wid of Object.keys(add.weapons)) {
          const cnt = Number(add.weapons[wid] || 0);
          if (cnt > 0) cur.weapons[wid] = Number(cur.weapons[wid] || 0) + cnt;
        }
      }
      if (add.maps && typeof add.maps === 'object') {
        for (const mid of Object.keys(add.maps)) {
          const src = add.maps[mid];
          if (!src || typeof src !== 'object') continue;
          const prev = cur.maps[mid] || { played: 0, wins: 0 };
          cur.maps[mid] = {
            played: Number(prev.played || 0) + Number(src.played || 0),
            wins: Number(prev.wins || 0) + Number(src.wins || 0),
          };
        }
      }
    }
    cur.updatedAt = new Date().toISOString();
    return cur;
  },

  _ensureGuestMatchTokenSets() {
    if (!(this._deferredGuestMatchTokens instanceof Set)) {
      this._deferredGuestMatchTokens = new Set();
    }
    if (!(this._consumedGuestMatchTokens instanceof Set)) {
      this._consumedGuestMatchTokens = new Set();
    }
  },

  createGuestMatchToken() {
    this._guestMatchTokenSeq = (Number(this._guestMatchTokenSeq) || 0) + 1;
    const tsPart = Date.now().toString(36);
    const randPart = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    return `gmt_${tsPart}_${this._guestMatchTokenSeq}_${randPart}`;
  },

  isGuestMatchConsumed(matchToken) {
    if (!matchToken || typeof matchToken !== 'string') return false;
    const tok = matchToken.trim();
    if (!tok) return false;
    return Boolean(this._consumedGuestMatchTokens instanceof Set && this._consumedGuestMatchTokens.has(tok));
  },

  _isGuestMatchDeferred(matchToken) {
    if (!matchToken || typeof matchToken !== 'string') return false;
    const tok = matchToken.trim();
    if (!tok) return false;
    return Boolean(this._deferredGuestMatchTokens instanceof Set && this._deferredGuestMatchTokens.has(tok));
  },

  _markGuestMatchTokensConsumed(extraTokens) {
    this._ensureGuestMatchTokenSets();
    for (const tok of this._deferredGuestMatchTokens) {
      if (tok) this._consumedGuestMatchTokens.add(tok);
    }
    this._deferredGuestMatchTokens.clear();
    if (extraTokens) {
      const list = typeof extraTokens === 'string' ? [extraTokens] : Array.from(extraTokens);
      for (const tok of list) {
        if (typeof tok === 'string' && tok.trim()) {
          this._consumedGuestMatchTokens.add(tok.trim());
        }
      }
    }
    // 防止单页超长会话内存无界增长：保留最近 512 笔已消费单局凭据
    while (this._consumedGuestMatchTokens.size > 512) {
      const oldest = this._consumedGuestMatchTokens.values().next().value;
      if (oldest === undefined) break;
      this._consumedGuestMatchTokens.delete(oldest);
    }
  },

  _ensurePendingBatchSets() {
    if (!(this._deferredPendingBatchIds instanceof Set)) {
      this._deferredPendingBatchIds = new Set();
    }
    if (!(this._absorbedPendingBatchIds instanceof Set)) {
      this._absorbedPendingBatchIds = new Set();
    }
  },

  createPendingBatchId() {
    this._pendingBatchSeq = (Number(this._pendingBatchSeq) || 0) + 1;
    const tsPart = Date.now().toString(36);
    const randPart = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    return `ub_${tsPart}_${this._pendingBatchSeq}_${randPart}`;
  },

  getDeferredPendingBatchId() {
    if (typeof this._deferredPendingBatchId === 'string' && this._deferredPendingBatchId.trim()) {
      return this._deferredPendingBatchId.trim();
    }
    if (this._deferredGuestDelta && this._hasGuestDeltaStats(this._deferredGuestDelta)) {
      const nextId = this.createPendingBatchId();
      this._deferredPendingBatchId = nextId;
      this._ensurePendingBatchSets();
      this._deferredPendingBatchIds.add(nextId);
      return nextId;
    }
    return '';
  },

  _recordMemoryAbsorbedBatchIds(ids) {
    if (!ids) return;
    this._ensurePendingBatchSets();
    const list = typeof ids === 'string' ? [ids] : Array.from(ids);
    for (let i = 0; i < list.length; i += 1) {
      const id = typeof list[i] === 'string' ? list[i].trim() : '';
      if (!id) continue;
      if (this._absorbedPendingBatchIds.has(id)) {
        this._absorbedPendingBatchIds.delete(id);
      }
      this._absorbedPendingBatchIds.add(id);
    }
    while (this._absorbedPendingBatchIds.size > SANDSTORM_MAX_MEM_ABSORBED_BATCH_IDS) {
      const oldest = this._absorbedPendingBatchIds.values().next().value;
      if (oldest === undefined) break;
      this._absorbedPendingBatchIds.delete(oldest);
    }
  },

  _isPendingBatchAbsorbed(batchId) {
    if (!batchId || typeof batchId !== 'string') return false;
    const bid = batchId.trim();
    if (!bid) return false;
    // (a) in-memory Set (capped 256)
    if (this._absorbedPendingBatchIds instanceof Set && this._absorbedPendingBatchIds.has(bid)) {
      return true;
    }
    // (b) primary guest delta slot
    const primary = this.getGuestDelta();
    if (primary && Array.isArray(primary.absorbedPendingBatchIds) && primary.absorbedPendingBatchIds.includes(bid)) {
      return true;
    }
    // (c) every parked guest claim entry
    const parked = this._readParkedGuestClaims();
    for (const k of Object.keys(parked)) {
      const entry = parked[k];
      if (entry && Array.isArray(entry.absorbedPendingBatchIds) && entry.absorbedPendingBatchIds.includes(bid)) {
        return true;
      }
    }
    // (d) durable sync meta (capped 64)
    const meta = this.getSyncMeta();
    if (meta && Array.isArray(meta.absorbedPendingBatchIds) && meta.absorbedPendingBatchIds.includes(bid)) {
      return true;
    }
    return false;
  },

  _queueUnpersistedGuestDelta(matchDelta, matchToken) {
    if (!matchDelta || !this._hasGuestDeltaStats(matchDelta)) return false;
    this._deferredGuestDelta = this._mergeGuestDeltaStats(this._deferredGuestDelta, matchDelta);
    this._ensurePendingBatchSets();
    const nextBatchId = this.createPendingBatchId();
    this._deferredPendingBatchId = nextBatchId;
    this._deferredPendingBatchIds.add(nextBatchId);
    if (typeof matchToken === 'string' && matchToken.trim()) {
      this._ensureGuestMatchTokenSets();
      this._deferredGuestMatchTokens.add(matchToken.trim());
    }
    return true;
  },

  _readCareerUnpersistedEntry() {
    const cached = this.readCareerCache();
    if (!cached || cached._ownerUserId) return null;
    if (cached._unpersistedGuestDelta && this._hasGuestDeltaStats(cached._unpersistedGuestDelta)) {
      const rawBatchId = typeof cached._unpersistedGuestDelta.batchId === 'string'
        ? cached._unpersistedGuestDelta.batchId.trim()
        : '';
      const effectiveBatchId = rawBatchId || SANDSTORM_LEGACY_UNBATCHED_ID;
      if (this._isPendingBatchAbsorbed(effectiveBatchId)) {
        return null;
      }
      return {
        delta: this._stripGuestDeltaMeta(cached._unpersistedGuestDelta),
        batchId: effectiveBatchId,
        includesLegacyCareer: Boolean(cached._unpersistedGuestDelta.includesLegacyCareer),
      };
    }
    // 兼容旧格式：仅有 _unpersistedGuestMatches > 0 但尚无精确分账字段的本地无主缓存
    if (Number(cached._unpersistedGuestMatches || 0) > 0 && this._hasGuestDeltaStats(cached)) {
      if (this._isPendingBatchAbsorbed(SANDSTORM_LEGACY_UNBATCHED_ID)) {
        return null;
      }
      return {
        delta: this._stripGuestDeltaMeta(cached),
        batchId: SANDSTORM_LEGACY_UNBATCHED_ID,
        includesLegacyCareer: true,
      };
    }
    return null;
  },

  _readCareerUnpersistedDelta() {
    const entry = this._readCareerUnpersistedEntry();
    return entry ? entry.delta : null;
  },

  _hasPromotedLegacyClaim() {
    const cur = this.getGuestDelta();
    if (cur && cur.promotedFromLegacy) return true;
    const parked = this._readParkedGuestClaims();
    for (const k of Object.keys(parked)) {
      if (parked[k] && parked[k].promotedFromLegacy) return true;
    }
    return false;
  },

  _hasLegacyIncludedClaim() {
    const cur = this.getGuestDelta();
    if (cur && (cur.promotedFromLegacy || cur.includesLegacyCareer)) return true;
    const parked = this._readParkedGuestClaims();
    for (const k of Object.keys(parked)) {
      if (parked[k] && (parked[k].promotedFromLegacy || parked[k].includesLegacyCareer)) return true;
    }
    return false;
  },

  _isUnownedCareerMarkerAbsorbed(careerObj) {
    if (!careerObj || typeof careerObj !== 'object' || careerObj._ownerUserId) return false;
    const unp = careerObj._unpersistedGuestDelta;
    if (unp && typeof unp === 'object') {
      const rawBid = typeof unp.batchId === 'string' ? unp.batchId.trim() : '';
      const effectiveBid = rawBid || SANDSTORM_LEGACY_UNBATCHED_ID;
      if (this._isPendingBatchAbsorbed(effectiveBid)) return true;
    } else if (Number(careerObj._unpersistedGuestMatches || 0) > 0) {
      if (this._isPendingBatchAbsorbed(SANDSTORM_LEGACY_UNBATCHED_ID)) return true;
    }
    const legacyBid = typeof careerObj._legacyAbsorbedBatchId === 'string'
      ? careerObj._legacyAbsorbedBatchId.trim()
      : '';
    return Boolean(legacyBid && this._isPendingBatchAbsorbed(legacyBid));
  },

  // V9/V10 #15: 判断本机历史无主旧档是否已被纳入本次迁移链路（内存待恢复队列 / 已持久化主槽 / 已提升或含旧档暂存 / 已吸收批次 / 已结算），
  // 杜绝双键写入失败或跨键清理失败后磁盘旧档未清标记导致后续新局再次合并或提升同一份旧档！
  hasAbsorbedLegacyCareer() {
    const diskCareer = this.readCareerCache();
    return Boolean(
      this._legacyCareerAbsorbed ||
      this._deferredIncludesLegacyCareer ||
      this.getSyncMeta().legacyMigrated ||
      this.getGuestDelta() ||
      this._hasLegacyIncludedClaim() ||
      this._isUnownedCareerMarkerAbsorbed(diskCareer) ||
      this.hasPendingUnpersistedGuestDelta(),
    );
  },

  getEffectiveCareerCache(ownerUserId) {
    const mem = this._unpersistedCareerCache;
    if (mem && typeof mem === 'object') {
      const matchOwner = ownerUserId
        ? String(mem._ownerUserId || '') === String(ownerUserId)
        : !mem._ownerUserId;
      if (matchOwner) {
        try { return JSON.parse(JSON.stringify(mem)); } catch (e) { /* fallback to disk */ }
      }
    }
    return this.readCareerCache();
  },

  _setUnpersistedCareerCache(careerObj) {
    if (!careerObj || typeof careerObj !== 'object') {
      this._unpersistedCareerCache = null;
      return;
    }
    try {
      this._unpersistedCareerCache = JSON.parse(JSON.stringify(careerObj));
    } catch (e) {
      this._unpersistedCareerCache = Object.assign({}, careerObj);
    }
  },

  _clearUnpersistedCareerCache() {
    this._unpersistedCareerCache = null;
  },

  _clearCareerUnpersistedDelta() {
    if (this._unpersistedCareerCache && !this._unpersistedCareerCache._ownerUserId) {
      delete this._unpersistedCareerCache._unpersistedGuestDelta;
      delete this._unpersistedCareerCache._unpersistedGuestMatches;
    }
    try {
      const cached = this.readCareerCache();
      if (!cached || cached._ownerUserId) return;
      const unp = cached._unpersistedGuestDelta && typeof cached._unpersistedGuestDelta === 'object'
        ? cached._unpersistedGuestDelta
        : null;
      const rawBid = unp && typeof unp.batchId === 'string' ? unp.batchId.trim() : '';
      const bid = rawBid || ((unp || Number(cached._unpersistedGuestMatches || 0) > 0) ? SANDSTORM_LEGACY_UNBATCHED_ID : '');
      if (bid) {
        const meta = this.getSyncMeta();
        if (Array.isArray(meta.absorbedPendingBatchIds) && meta.absorbedPendingBatchIds.includes(bid)) {
          // 该待恢复批次已在服务端结算并写入 sync_meta：直接删除陈旧无主缓存，绝不剥离 batchId 后留下裸旧档被重复提升
          localStorage.removeItem(SANDSTORM_CAREER_KEY);
          return;
        }
      }
      if (cached._unpersistedGuestDelta || Number(cached._unpersistedGuestMatches || 0) > 0) {
        const hadIncludesLegacy = Boolean(unp && unp.includesLegacyCareer);
        delete cached._unpersistedGuestDelta;
        delete cached._unpersistedGuestMatches;
        if (bid && hadIncludesLegacy) {
          cached._legacyAbsorbedBatchId = bid;
        }
        localStorage.setItem(SANDSTORM_CAREER_KEY, JSON.stringify(cached));
      }
    } catch (e) { /* ignore */ }
  },

  _collectPendingUnpersistedEntry() {
    const diskEntry = this._readCareerUnpersistedEntry();
    const mem = this._deferredGuestDelta && this._hasGuestDeltaStats(this._deferredGuestDelta)
      ? this._stripGuestDeltaMeta(this._deferredGuestDelta)
      : null;
    if (mem) {
      const memIds = [];
      if (this._deferredPendingBatchIds instanceof Set) {
        for (const bid of this._deferredPendingBatchIds) {
          if (typeof bid === 'string' && bid.trim()) memIds.push(bid.trim());
        }
      }
      if (typeof this._deferredPendingBatchId === 'string' && this._deferredPendingBatchId.trim()) {
        memIds.push(this._deferredPendingBatchId.trim());
      }
      if (diskEntry && diskEntry.batchId) {
        memIds.push(diskEntry.batchId);
      }
      return {
        delta: mem,
        batchIds: this._normalizeAbsorbedBatchIds(memIds, SANDSTORM_MAX_ABSORBED_BATCH_IDS),
        includesLegacyCareer: Boolean(this._deferredIncludesLegacyCareer || (diskEntry && diskEntry.includesLegacyCareer)),
      };
    }
    if (!diskEntry) return null;
    return {
      delta: diskEntry.delta,
      batchIds: diskEntry.batchId ? [diskEntry.batchId] : [],
      includesLegacyCareer: Boolean(diskEntry.includesLegacyCareer),
    };
  },

  _collectPendingUnpersistedGuestDelta() {
    const entry = this._collectPendingUnpersistedEntry();
    return entry ? entry.delta : null;
  },

  _hasPersistedCareerUnpersistedDelta() {
    return Boolean(this._readCareerUnpersistedEntry());
  },

  hasPendingUnpersistedGuestDelta() {
    return Boolean(this._collectPendingUnpersistedEntry());
  },

  _persistGuestDeltaPayload(matchDelta, opts) {
    const existing = this.getGuestDelta();
    // V4/V5/V6/V7/V10 #15: 若当前主槽已被某账号领取（在途或待重试），先将其原样可靠转存到暂存表；
    // 若暂存写失败（如配额满），严禁覆盖主槽，保护原有已领取增量不被破坏或丢失！
    let base = existing;
    if (existing && (existing.claimedBy || existing.claimId)) {
      if (!this._parkClaimedGuestDelta(existing)) {
        return false;
      }
      base = null;
    }
    const next = this._mergeGuestDeltaStats(base, matchDelta);
    delete next.claimId;
    delete next.claimedBy;
    delete next.claimedAt;
    delete next.promotedFromLegacy;
    delete next.batchId;

    const existingAbsorbed = base && Array.isArray(base.absorbedPendingBatchIds)
      ? base.absorbedPendingBatchIds
      : [];
    const newAbsorbed = opts && opts.absorbedBatchIds
      ? this._normalizeAbsorbedBatchIds(Array.from(opts.absorbedBatchIds), SANDSTORM_MAX_ABSORBED_BATCH_IDS)
      : [];
    const mergedAbsorbed = this._mergeAbsorbedBatchIds(
      existingAbsorbed,
      newAbsorbed,
      SANDSTORM_MAX_ABSORBED_BATCH_IDS,
    );
    if (mergedAbsorbed.length > 0) {
      next.absorbedPendingBatchIds = mergedAbsorbed;
    } else {
      delete next.absorbedPendingBatchIds;
    }

    const includesLegacy = Boolean(
      (base && base.includesLegacyCareer) ||
      (opts && opts.includesLegacyCareer),
    );
    if (includesLegacy) {
      next.includesLegacyCareer = true;
    } else {
      delete next.includesLegacyCareer;
    }

    const ok = this._writeStorageJsonStrict(
      SANDSTORM_GUEST_DELTA_KEY,
      next,
      (reread) =>
        Number(reread.matches || 0) === Number(next.matches || 0) &&
        Number(reread.wins || 0) === Number(next.wins || 0) &&
        Number(reread.kills || 0) === Number(next.kills || 0) &&
        Number(reread.deaths || 0) === Number(next.deaths || 0) &&
        Number(reread.assists || 0) === Number(next.assists || 0) &&
        Number(reread.headshots || 0) === Number(next.headshots || 0) &&
        Number(reread.damage || 0) === Number(next.damage || 0) &&
        Number(reread.mvps || 0) === Number(next.mvps || 0) &&
        (!includesLegacy || reread.includesLegacyCareer === true) &&
        mergedAbsorbed.every(
          (bid) => Array.isArray(reread.absorbedPendingBatchIds) && reread.absorbedPendingBatchIds.includes(bid),
        ),
    );
    if (!ok) {
      this._lastGuestClaimError = 'guest_delta_persist_failed';
    }
    return ok;
  },

  // V6/V7/V8/V10 #15: 恢复存储空间后（无论同页还是跨整页刷新），把此前因暂存/主槽写失败留在内存或
  // sandstorm_career_v1._unpersistedGuestDelta 中的精确未落盘新局安全刷入主游客增量槽，并在同一次原子写入中
  // 记录 absorbedPendingBatchIds 与 includesLegacyCareer，确保即使随后清标记失败或崩溃也绝不重复合并！
  flushDeferredGuestDelta() {
    const entry = this._collectPendingUnpersistedEntry();
    if (!entry) {
      this._deferredGuestDelta = null;
      this._deferredPendingBatchId = '';
      if (this._deferredPendingBatchIds instanceof Set) this._deferredPendingBatchIds.clear();
      this._deferredIncludesLegacyCareer = false;
      this._clearCareerUnpersistedDelta();
      return true;
    }
    if (this._persistGuestDeltaPayload(entry.delta, {
      absorbedBatchIds: entry.batchIds,
      includesLegacyCareer: entry.includesLegacyCareer,
    })) {
      this._recordMemoryAbsorbedBatchIds(entry.batchIds);
      if (entry.includesLegacyCareer) this._legacyCareerAbsorbed = true;
      this._deferredGuestDelta = null;
      this._deferredPendingBatchId = '';
      if (this._deferredPendingBatchIds instanceof Set) this._deferredPendingBatchIds.clear();
      this._deferredIncludesLegacyCareer = false;
      this._lastGuestClaimError = null;
      this._markGuestMatchTokensConsumed();
      this._clearCareerUnpersistedDelta();
      return true;
    }
    return false;
  },

  _getParkedGuestClaim(userId) {
    if (!userId) return null;
    const map = this._readParkedGuestClaims();
    let best = null;
    for (const k of Object.keys(map)) {
      const entry = map[k];
      if (!entry || typeof entry !== 'object') continue;
      if (entry.claimedBy !== userId || !entry.claimId || !this._hasGuestDeltaStats(entry)) continue;
      if (!best || Number(entry.claimedAt || 0) < Number(best.claimedAt || 0)) {
        best = entry;
      }
    }
    return best;
  },

  _claimGuestDeltaForUser(userId) {
    if (!userId) return null;
    // 1. 先检查该用户因登出/切号后产生新游客对局而被暂存的未结算 claim，保持原 claimId 重试以保证幂等
    const parked = this._getParkedGuestClaim(userId);
    if (parked) {
      this._lastGuestClaimError = null;
      return { claimId: String(parked.claimId), delta: parked, source: 'parked', promotedFromLegacy: Boolean(parked.promotedFromLegacy) };
    }
    // 2. 检查主游客增量键：若已被其他用户领取，严禁重复领取或随当前用户发出！
    const cur = this.getGuestDelta();
    if (!cur || !this._hasGuestDeltaStats(cur)) {
      // V7 #15: 若主槽尚空但本地仍有跨刷新未落盘的精确 _unpersistedGuestDelta，先刷入主槽再走统一严格认领
      if (this.hasPendingUnpersistedGuestDelta()) {
        this.flushDeferredGuestDelta();
      }
      const afterFlush = this.getGuestDelta();
      if (!afterFlush || !this._hasGuestDeltaStats(afterFlush)) return null;
      return this._claimGuestDeltaForUser(userId);
    }
    if (cur.claimedBy && String(cur.claimedBy) !== userId) {
      return null;
    }
    // 若已由本用户可靠落盘认领，直接复用原 claimId 与 claimedAt（保证重试幂等）
    if (
      String(cur.claimedBy || '') === userId &&
      typeof cur.claimId === 'string' &&
      cur.claimId.trim() &&
      Number(cur.claimedAt) > 0
    ) {
      this._lastGuestClaimError = null;
      return { claimId: cur.claimId.trim(), delta: cur, source: 'primary', promotedFromLegacy: Boolean(cur.promotedFromLegacy) };
    }
    const claimId = (typeof cur.claimId === 'string' && cur.claimId.trim())
      ? cur.claimId.trim()
      : this._generateGuestMigrationId(userId);
    const claimedAt = Number(cur.claimedAt) > 0 ? Number(cur.claimedAt) : Date.now();
    // V5/V10 #15: 先构造深拷贝副本严格落盘并回读校验（完整保留 absorbedPendingBatchIds 与 includesLegacyCareer）；
    // 持久化失败时保持原未认领数据完整并拒绝返回成功！
    const nextCur = this._cloneGuestDeltaEntry(cur);
    nextCur.claimId = claimId;
    nextCur.claimedBy = userId;
    nextCur.claimedAt = claimedAt;
    const expectedAbsorbed = Array.isArray(nextCur.absorbedPendingBatchIds) ? nextCur.absorbedPendingBatchIds : [];
    const persisted = this._writeStorageJsonStrict(
      SANDSTORM_GUEST_DELTA_KEY,
      nextCur,
      (reread) =>
        String(reread.claimId || '') === claimId &&
        String(reread.claimedBy || '') === userId &&
        (!nextCur.includesLegacyCareer || reread.includesLegacyCareer === true) &&
        expectedAbsorbed.every(
          (bid) => Array.isArray(reread.absorbedPendingBatchIds) && reread.absorbedPendingBatchIds.includes(bid),
        ),
    );
    if (!persisted) {
      this._lastGuestClaimError = 'storage_persist_failed';
      return null;
    }
    this._lastGuestClaimError = null;
    return { claimId, delta: nextCur, source: 'primary', promotedFromLegacy: Boolean(nextCur.promotedFromLegacy) };
  },

  _promoteLegacyCareerForUser(userId) {
    if (!userId) return null;
    const meta = this.getSyncMeta();
    if (meta.legacyMigrated || this.getGuestDelta() || this._hasLegacyIncludedClaim()) return null;
    const legacyCareer = this.readCareerCache();
    if (!legacyCareer || legacyCareer._ownerUserId || !this._hasGuestDeltaStats(legacyCareer)) return null;
    if (this._isUnownedCareerMarkerAbsorbed(legacyCareer)) return null;
    const claimId = this._generateGuestMigrationId(userId);
    const claimedAt = Date.now();
    const promoted = Object.assign({}, this._stripGuestDeltaMeta(legacyCareer), {
      claimId,
      claimedBy: userId,
      claimedAt,
      promotedFromLegacy: true,
      includesLegacyCareer: true,
    });
    const persisted = this._writeStorageJsonStrict(
      SANDSTORM_GUEST_DELTA_KEY,
      promoted,
      (reread) =>
        String(reread.claimId || '') === claimId &&
        String(reread.claimedBy || '') === userId &&
        reread.includesLegacyCareer === true,
    );
    if (!persisted) {
      this._lastGuestClaimError = 'legacy_promote_persist_failed';
      return null;
    }
    this._legacyCareerAbsorbed = true;
    this._lastGuestClaimError = null;
    return { claimId, delta: promoted, source: 'primary', promotedFromLegacy: true };
  },

  _settleGuestDeltaClaim(claimId, ownerId) {
    if (!claimId) return false;
    const cur = this.getGuestDelta();
    const matchPrimary = Boolean(
      cur &&
      String(cur.claimId || '') === String(claimId) &&
      (!ownerId || String(cur.claimedBy || '') === String(ownerId)),
    );
    const map = this._readParkedGuestClaims();
    const matchParked = Boolean(
      map[claimId] &&
      (!ownerId || String(map[claimId].claimedBy || '') === String(ownerId)),
    );
    if (!matchPrimary && !matchParked) return false;

    const wasLegacyPromotion = Boolean(
      (matchPrimary && (cur.promotedFromLegacy || cur.includesLegacyCareer)) ||
      (matchParked && (map[claimId].promotedFromLegacy || map[claimId].includesLegacyCareer)),
    );
    const settledAbsorbedIds = this._mergeAbsorbedBatchIds(
      matchPrimary ? cur.absorbedPendingBatchIds : null,
      matchParked ? map[claimId].absorbedPendingBatchIds : null,
      SANDSTORM_MAX_ABSORBED_BATCH_IDS,
    );

    // 先将本笔已结算批次 ID 记入内存吸收集，确保后续未入账检测把本笔批次视为已吸收
    if (settledAbsorbedIds.length > 0) {
      this._recordMemoryAbsorbedBatchIds(settledAbsorbedIds);
    }
    if (wasLegacyPromotion) {
      this._legacyCareerAbsorbed = true;
    }

    const legacyCareer = this.readCareerCache();
    const hadUnownedMemCareer = Boolean(this._unpersistedCareerCache && !this._unpersistedCareerCache._ownerUserId);
    const hasDeferredNewMatch = this.hasPendingUnpersistedGuestDelta();
    const remainingPrimary = matchPrimary ? null : cur;
    const hasRemainingUnclaimed = Boolean(
      remainingPrimary &&
      this._hasGuestDeltaStats(remainingPrimary) &&
      !remainingPrimary.claimedBy,
    );
    const legacyHasUnaccountedStats = Boolean(
      !wasLegacyPromotion &&
      Boolean(this._readCareerUnpersistedEntry()),
    );
    const prevMeta = this.getSyncMeta();
    const nextLegacyMigrated = Boolean(
      prevMeta.legacyMigrated ||
      wasLegacyPromotion ||
      ((hadUnownedMemCareer || (legacyCareer && !legacyCareer._ownerUserId)) &&
        !hasDeferredNewMatch &&
        !hasRemainingUnclaimed &&
        !legacyHasUnaccountedStats),
    );
    const nextMetaPayload = {
      ownerUserId: prevMeta.ownerUserId || (ownerId ? String(ownerId) : ''),
      legacyMigrated: nextLegacyMigrated,
      absorbedPendingBatchIds: settledAbsorbedIds,
    };

    // V10 #15: Write-Ahead 持久化——在删除主槽/暂存槽之前，先把已吸收批次 ID 与 legacyMigrated
    // 原子写入 sandstorm_sync_meta_v1；即使随后删除槽位后崩溃或清理 career 失败，刷新后旧标记也绝不复活！
    let metaPersisted = this.setSyncMeta(nextMetaPayload);

    const diskCareerNeedsProofBeforeDelete = () => {
      const diskNow = this.readCareerCache();
      if (!diskNow || diskNow._ownerUserId || !this._hasGuestDeltaStats(diskNow)) return false;
      if (wasLegacyPromotion && !prevMeta.legacyMigrated) return true;
      if (!settledAbsorbedIds.length) return false;
      const unp = diskNow._unpersistedGuestDelta && typeof diskNow._unpersistedGuestDelta === 'object'
        ? diskNow._unpersistedGuestDelta
        : null;
      if (unp) {
        const bid = (typeof unp.batchId === 'string' && unp.batchId.trim())
          ? unp.batchId.trim()
          : SANDSTORM_LEGACY_UNBATCHED_ID;
        if (settledAbsorbedIds.includes(bid)) return true;
      } else if (Number(diskNow._unpersistedGuestMatches || 0) > 0) {
        if (settledAbsorbedIds.includes(SANDSTORM_LEGACY_UNBATCHED_ID)) return true;
      }
      return false;
    };

    // 若 write-ahead sync_meta 写入失败且磁盘上仍存在引用本笔批次/旧档的陈旧无主 career，
    // 先尝试移除/清理陈旧 career（同时释放配额）并重试 sync_meta；若两者皆失败，则暂不删除
    // guest_delta/parked 槽位（服务端已按 claimId 幂等记账），防止删除磁盘上唯一一份吸收证明！
    if (!metaPersisted && diskCareerNeedsProofBeforeDelete()) {
      if (!hasDeferredNewMatch && !hasRemainingUnclaimed && !legacyHasUnaccountedStats) {
        try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
      } else {
        this._clearCareerUnpersistedDelta();
      }
      metaPersisted = this.setSyncMeta(nextMetaPayload);
      if (!metaPersisted && diskCareerNeedsProofBeforeDelete()) {
        return false;
      }
    }

    if (matchPrimary) {
      this.clearGuestDelta();
      const stillPrimary = this.getGuestDelta();
      if (stillPrimary && String(stillPrimary.claimId || '') === String(claimId)) {
        return false;
      }
    }
    if (matchParked) {
      delete map[claimId];
      if (!this._writeParkedGuestClaims(map)) {
        return false;
      }
    }

    if (!metaPersisted) {
      metaPersisted = this.setSyncMeta(nextMetaPayload);
    }

    // 清理同一游客会话留下的无主本地缓存；若仍有尚未入账的新游客局或未认领主槽，严禁删除待入账统计
    if (legacyCareer && !legacyCareer._ownerUserId && !hasDeferredNewMatch && !hasRemainingUnclaimed && !legacyHasUnaccountedStats) {
      try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
    } else if (legacyCareer && !legacyCareer._ownerUserId && this._isUnownedCareerMarkerAbsorbed(legacyCareer)) {
      this._clearCareerUnpersistedDelta();
    }
    if (hadUnownedMemCareer && !hasDeferredNewMatch && !hasRemainingUnclaimed && !legacyHasUnaccountedStats) {
      this._clearUnpersistedCareerCache();
    }

    if (!metaPersisted) {
      this.setSyncMeta(nextMetaPayload);
    }

    return true;
  },

  recordGuestDelta(matchDelta, matchCtx) {
    const matchToken = (matchCtx && typeof matchCtx === 'object' && typeof matchCtx.matchToken === 'string')
      ? matchCtx.matchToken.trim()
      : '';
    // V8 #15: 单局凭据已被消费（例如已由 flushDeferredGuestDelta / applyAuthState / 后续新局合并刷盘）时，
    // 严格幂等返回 true，绝不再重放计账！
    if (matchToken && this.isGuestMatchConsumed(matchToken)) {
      return true;
    }
    if (this.isAuthenticated() || !matchDelta) return false;
    // RW2 #10: 仅当本次对局显式处于训练模式（含传入 matchCtx 或 matchDelta.isTraining）时跳过游客增量；
    // 绝不无参调用 RetakeEditor.shouldExcludeFromFormalStats()，避免仅保存过回防配置导致后续普通正式局跳过迁移！
    if (matchDelta.isTraining || matchDelta.training || matchDelta.excludeFromFormalStats) {
      return false;
    }
    if (matchCtx && typeof matchCtx === 'object') {
      if (matchCtx.isTraining || matchCtx.training || matchCtx.excludeFromFormalStats) {
        return false;
      }
      if (
        typeof window !== 'undefined' &&
        window.RetakeEditor &&
        typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' &&
        window.RetakeEditor.shouldExcludeFromFormalStats(matchCtx)
      ) {
        return false;
      }
    } else if (typeof matchDelta.mode === 'string' && matchDelta.mode.trim()) {
      const m = matchDelta.mode.trim().toLowerCase();
      if (m === 'range' || m === 'training') return false;
      if (
        m === 'retake' &&
        typeof window !== 'undefined' &&
        window.RetakeEditor &&
        typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' &&
        window.RetakeEditor.shouldExcludeFromFormalStats({ mode: m })
      ) {
        return false;
      }
    }
    try {
      // V8 #15: 若该单局凭据已在待刷盘队列中，直接刷盘既有队列而不重复合并 matchDelta
      if (matchToken && this._isGuestMatchDeferred(matchToken)) {
        return this.flushDeferredGuestDelta();
      }
      // V6/V7/V8/V9/V10 #15: 若之前有未落盘的新游客局（无论在内存 _deferredGuestDelta 还是跨刷新持久化的
      // sandstorm_career_v1._unpersistedGuestDelta），必须一并与本次新局合并落盘，并在同一次原子写入中
      // 记录 absorbedPendingBatchIds 与 includesLegacyCareer 证明！
      const includesLegacy = Boolean(matchCtx && typeof matchCtx === 'object' && matchCtx.includesLegacyCareer);
      const priorEntry = this._collectPendingUnpersistedEntry();
      const combined = priorEntry
        ? this._mergeGuestDeltaStats(priorEntry.delta, matchDelta)
        : this._mergeGuestDeltaStats(null, matchDelta);
      const absorbedBatchIds = priorEntry ? priorEntry.batchIds : [];
      const combinedIncludesLegacy = Boolean(includesLegacy || (priorEntry && priorEntry.includesLegacyCareer));

      if (this._persistGuestDeltaPayload(combined, {
        absorbedBatchIds,
        includesLegacyCareer: combinedIncludesLegacy,
      })) {
        this._recordMemoryAbsorbedBatchIds(absorbedBatchIds);
        this._deferredGuestDelta = null;
        this._deferredPendingBatchId = '';
        if (this._deferredPendingBatchIds instanceof Set) this._deferredPendingBatchIds.clear();
        this._deferredIncludesLegacyCareer = false;
        this._lastGuestClaimError = null;
        if (combinedIncludesLegacy) this._legacyCareerAbsorbed = true;
        this._markGuestMatchTokensConsumed(matchToken ? [matchToken] : null);
        this._clearCareerUnpersistedDelta();
        return true;
      }
      // 持久化失败：仅当显式允许缓存待重试（真实 Game.recordCareerLocal 会传入 { _deferOnFailure: true, matchToken }）
      // 更新内存待重试快照为合并后的完整未落盘集合，分配新的待恢复批次 ID 并保留所有先前已并入批次 ID。
      if (matchCtx && matchCtx._deferOnFailure) {
        this._deferredGuestDelta = this._mergeGuestDeltaStats(null, combined);
        this._ensurePendingBatchSets();
        for (let i = 0; i < absorbedBatchIds.length; i += 1) {
          this._deferredPendingBatchIds.add(absorbedBatchIds[i]);
        }
        const nextBatchId = this.createPendingBatchId();
        this._deferredPendingBatchId = nextBatchId;
        this._deferredPendingBatchIds.add(nextBatchId);
        if (combinedIncludesLegacy) {
          this._deferredIncludesLegacyCareer = true;
          this._legacyCareerAbsorbed = true;
        }
        if (matchToken) {
          this._ensureGuestMatchTokenSets();
          this._deferredGuestMatchTokens.add(matchToken);
        }
      }
      return false;
    } catch (e) { return false; }
  },

  readCareerCache() {
    return safeJsonParseObject(localStorage.getItem(SANDSTORM_CAREER_KEY));
  },

  writeCareerCache(careerTotal, ownerUserId) {
    if (!careerTotal || typeof careerTotal !== 'object') return;
    try {
      // V5/V6/V7 #15: 当因配额不足暂缓无主旧缓存提升，或仍有未落盘的新游客局等待恢复时，
      // 禁止云端缓存覆写无主本地缓存导致未入账新局/旧档展示丢失
      const existing = this.readCareerCache();
      if (this._legacyPromotionDeferred || this.hasPendingUnpersistedGuestDelta()) {
        if (existing && !existing._ownerUserId && this._hasGuestDeltaStats(existing)) {
          return;
        }
      }
      const payload = { ...careerTotal };
      if (ownerUserId) payload._ownerUserId = ownerUserId;
      else delete payload._ownerUserId;
      localStorage.setItem(SANDSTORM_CAREER_KEY, JSON.stringify(payload));
      if (
        !this._unpersistedCareerCache ||
        this._unpersistedCareerCache._ownerUserId ||
        (!this.hasPendingUnpersistedGuestDelta() && !this._legacyPromotionDeferred)
      ) {
        this._clearUnpersistedCareerCache();
      }
    } catch (e) { /* ignore */ }
  },

  onChange(fn) {
    if (typeof fn === 'function') this._listeners.push(fn);
  },

  _emit() {
    for (const fn of this._listeners) {
      try { fn(this); } catch (e) { /* ignore listener errors */ }
    }
  },

  _markReady() {
    if (this.ready) return;
    this.ready = true;
    const resolvers = this._readyResolvers.splice(0);
    for (const resolve of resolvers) {
      try { resolve(this); } catch (e) { /* ignore */ }
    }
  },

  whenReady(timeoutMs) {
    if (this.ready) return Promise.resolve(this);
    const ms = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 1800;
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve(this);
      };
      this._readyResolvers.push(done);
      setTimeout(done, ms);
    });
  },

  init() {
    if (this._initialized) return;
    this._initialized = true;

    window.addEventListener('message', (event) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'sandstorm:auth-state') {
        this._receivedParentState = true;
        void this.applyAuthState(data, { fromParent: true });
      }
    });

    if (this.isEmbedded()) {
      try {
        window.parent.postMessage({ type: 'sandstorm:request-auth-state' }, window.location.origin);
      } catch (e) { /* ignore */ }
    }

    void this.fetchMe();
  },

  async fetchMe(opts) {
    const force = !!(opts && opts.force);
    const reqGen = this._authSessionGen;
    try {
      const res = await fetch('/api/account/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (this._authSessionGen !== reqGen) return null;
      if (!res.ok) {
        if (force && res.status === 401) {
          await this.applyAuthState({ user: null }, { fromParent: false });
        }
        this._markReady();
        return null;
      }
      const data = await res.json();
      if (this._authSessionGen !== reqGen) return null;
      const hasServerUser = Boolean(data && data.user && data.user.id);
      if (force || !this._receivedParentState || (hasServerUser && !this.isAuthenticated())) {
        await this.applyAuthState({
          user: data.user || null,
          profile: data.sandstormProfile || null,
          csrfToken: data.csrfToken || '',
        }, { fromParent: false });
      } else if (data && data.csrfToken) {
        this.csrfToken = String(data.csrfToken);
      }
      this._markReady();
      return data;
    } catch (e) {
      if (this._authSessionGen !== reqGen) return null;
      if (typeof SandstormLog !== 'undefined') {
        SandstormLog.warn('sandstorm', 'account fetchMe failed', { path: '/api/account/me', method: 'GET', meta: { err: e && e.message } });
      }
      this._markReady();
      return null;
    }
  },

  async refreshCsrfToken() {
    this.csrfToken = '';
    return this.ensureCsrfToken(true);
  },

  async ensureCsrfToken(forceRefresh) {
    if (!forceRefresh && this.csrfToken) return this.csrfToken;
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    try {
      const res = await fetch('/api/account/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!this._isSessionCurrent(ownerId, reqGen)) return '';
      if (res.ok) {
        const data = await res.json();
        if (!this._isSessionCurrent(ownerId, reqGen)) return '';
        if (data && typeof data.csrfToken === 'string') {
          this.csrfToken = data.csrfToken;
        }
        if (data && data.user && !this.user) {
          this.user = data.user;
        }
      }
    } catch (e) { /* ignore */ }
    if (!this._isSessionCurrent(ownerId, reqGen)) return '';
    return this.csrfToken || '';
  },

  _mergeProfileEnvelope(json) {
    if (!json || typeof json !== 'object' || !json.profile) return null;
    const p = Object.assign({}, json.profile);
    if (json.isAdmin !== undefined && p.isAdmin === undefined) p.isAdmin = !!json.isAdmin;
    if (json.effectiveUnlocked && !p.effectiveUnlocked) p.effectiveUnlocked = json.effectiveUnlocked;
    return p;
  },

  _applyProfileToLocal(profile, userId, applySettings) {
    if (!profile || typeof profile !== 'object') return;
    const curUid = this.getUserId();
    if (userId && curUid && userId !== curUid) return;
    if (profile.userId && curUid && String(profile.userId) !== curUid) return;
    this.profile = profile;
    if (profile.careerTotal) {
      this.writeCareerCache(profile.careerTotal, userId);
    }
    const prevApplying = this._applyingCloud;
    this._applyingCloud = true;
    try {
      if (
        typeof window !== 'undefined' &&
        window.AchievementsV9 &&
        typeof window.AchievementsV9.mergeCloudState === 'function' &&
        profile.settings &&
        typeof profile.settings === 'object'
      ) {
        const cloudAch = profile.settings.achievementsV9 || {
          dogtagStyle: profile.settings.dogtagStyle,
          mvpMusicKit: profile.settings.mvpMusicKit,
          mvpMusicMute: profile.settings.mvpMusicMute,
        };
        window.AchievementsV9.mergeCloudState(cloudAch, {
          ownerUserId: userId || '',
          preferCloudCosmetics: applySettings !== false,
        });
      }
      if (
        typeof window !== 'undefined' &&
        window.CosmeticsV9
      ) {
        if (userId && typeof window.CosmeticsV9.setAccountScope === 'function') {
          window.CosmeticsV9.setAccountScope(userId);
        }
        if (
          typeof window.CosmeticsV9.mergeCloudState === 'function' &&
          profile.settings &&
          typeof profile.settings === 'object' &&
          profile.settings.cosmeticsV9 &&
          typeof profile.settings.cosmeticsV9 === 'object'
        ) {
          window.CosmeticsV9.mergeCloudState(profile.settings.cosmeticsV9, {
            ownerUserId: userId || '',
            preferCloud: applySettings !== false,
          });
        }
      }
      if (
        applySettings !== false &&
        typeof Settings !== 'undefined' &&
        typeof Settings.applyCloud === 'function'
      ) {
        const cloudSettings = Object.assign(
          {},
          (profile.settings && typeof profile.settings === 'object') ? profile.settings : {},
        );
        if (profile.unlockedItems && typeof profile.unlockedItems === 'object') {
          cloudSettings.unlockedItems = profile.unlockedItems;
        }
        if (typeof profile.parkourBestMs === 'number' && profile.parkourBestMs > 0) {
          cloudSettings.parkourBestMs = profile.parkourBestMs;
        }
        if (Object.keys(cloudSettings).length > 0) {
          Settings.applyCloud(cloudSettings);
        }
      }
    } finally {
      this._applyingCloud = prevApplying;
    }
  },

  _flushPendingCallbacks() {
    if (!this.isAuthenticated()) return;
    const cbs = this._pendingAuthCallbacks.splice(0);
    for (const cb of cbs) {
      try { cb(this); } catch (e) { /* ignore */ }
    }
  },

  async applyAuthState(data, opts) {
    const nextUser = data && data.user && typeof data.user === 'object' && data.user.id ? data.user : null;
    const nextProfile = data && data.profile && typeof data.profile === 'object' ? Object.assign({}, data.profile) : null;
    if (nextProfile && data && data.isAdmin !== undefined && nextProfile.isAdmin === undefined) {
      nextProfile.isAdmin = !!data.isAdmin;
    }
    if (nextUser && data && data.isAdmin === true && !nextUser.role) {
      nextUser.role = 'admin';
    }
    const nextCsrf = data && typeof data.csrfToken === 'string' ? data.csrfToken : '';
    const wasAuth = this.isAuthenticated();
    const prevUserId = this.user ? this.user.id : '';

    if (!nextUser) {
      // V3 #15: 登出立即递增会话代次、取消未执行保存并解除在途同步绑定，防止旧响应污染登出后的游客/下个账号
      this._bumpAuthSessionGen();
      this._cancelPendingSaves();
      this._syncInFlight = null;
      this._lastAppliedProfileSeq = this._profileReqSeq;
      const meta = this.getSyncMeta();
      const cachedCareer = this.readCareerCache();
      const cosScope = (
        typeof window !== 'undefined' &&
        window.CosmeticsV9 &&
        typeof window.CosmeticsV9.getAccountScope === 'function'
      ) ? window.CosmeticsV9.getAccountScope() : 'guest';
      const hadOwnedState = Boolean(
        wasAuth ||
        meta.ownerUserId ||
        (cachedCareer && cachedCareer._ownerUserId) ||
        (cosScope && cosScope !== 'guest'),
      );
      if (hadOwnedState) {
        // V7/V9/V10 #15: 若本地已有带属主缓存则清除，避免切到游客态误展示上一账号本地生涯；
        // 但严禁破坏无主且尚带未落盘统计、暂缓提升或跨刷新尚未迁移的游客旧档缓存。
        const hasUnmigratedLegacyOnDisk = Boolean(
          !meta.legacyMigrated &&
          cachedCareer &&
          !cachedCareer._ownerUserId &&
          this._hasGuestDeltaStats(cachedCareer) &&
          !this._isUnownedCareerMarkerAbsorbed(cachedCareer) &&
          !this._hasLegacyIncludedClaim() &&
          !this.getGuestDelta(),
        );
        const keepUnownedCareer = Boolean(
          this.hasPendingUnpersistedGuestDelta() ||
          this._legacyPromotionDeferred ||
          hasUnmigratedLegacyOnDisk,
        );
        if (!cachedCareer || cachedCareer._ownerUserId || !keepUnownedCareer) {
          try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
        }
        if (
          this._unpersistedCareerCache &&
          (this._unpersistedCareerCache._ownerUserId || !keepUnownedCareer)
        ) {
          this._clearUnpersistedCareerCache();
        }
        this.setSyncMeta({
          ownerUserId: '',
          legacyMigrated: Boolean(meta.legacyMigrated || !keepUnownedCareer),
        });
        if (typeof Settings !== 'undefined' && Settings.data) {
          Settings.data.cosmeticsV9 = null;
          Settings.data.achievementsV9 = null;
        }
        if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.resetForLogout === 'function') {
          window.AchievementsV9.resetForLogout();
        }
        if (typeof window !== 'undefined' && window.CosmeticsV9 && typeof window.CosmeticsV9.resetForLogout === 'function') {
          window.CosmeticsV9.resetForLogout();
        }
      } else if (typeof window !== 'undefined' && window.CosmeticsV9 && typeof window.CosmeticsV9.cancelAllDrafts === 'function') {
        window.CosmeticsV9.cancelAllDrafts();
      }
      this.user = null;
      this.profile = null;
      this.csrfToken = '';
      this.syncStatus = 'idle';
      this._markReady();
      this._emit();
      return;
    }

    const meta = this.getSyncMeta();
    const prevOwnedUserId = prevUserId || meta.ownerUserId || '';
    const isDirectAccountSwitch = Boolean(prevOwnedUserId && prevOwnedUserId !== nextUser.id);
    const userChanged = prevUserId !== nextUser.id || (meta.ownerUserId && meta.ownerUserId !== nextUser.id);

    // V3 #15: 登录或切换账号立即递增会话代次、中止旧账号待保存定时器与在途同步
    if (userChanged || isDirectAccountSwitch) {
      this._bumpAuthSessionGen();
      this._cancelPendingSaves();
      this._syncInFlight = null;
      this._lastAppliedProfileSeq = this._profileReqSeq;
    }

    this.user = nextUser;
    if (nextCsrf) this.csrfToken = nextCsrf;

    // RW2 #15: 直接从账号 A 切到账号 B（未经登出态）时，立即中止 A 的待保存定时器、丢弃未提交草稿与内存态，严禁 A 的饰品/生涯并入 B！
    if (isDirectAccountSwitch) {
      this._cancelPendingSaves();
      this.profile = null;
      try {
        const cachedCareer = this.readCareerCache();
        if (cachedCareer && cachedCareer._ownerUserId) {
          localStorage.removeItem(SANDSTORM_CAREER_KEY);
        }
      } catch (e) { /* ignore */ }
      if (this._unpersistedCareerCache && this._unpersistedCareerCache._ownerUserId) {
        this._clearUnpersistedCareerCache();
      }
      if (typeof Settings !== 'undefined' && Settings.data) {
        Settings.data.cosmeticsV9 = null;
        Settings.data.achievementsV9 = null;
      }
      if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.resetForLogout === 'function') {
        window.AchievementsV9.resetForLogout();
      }
    }
    if (typeof window !== 'undefined' && window.CosmeticsV9 && typeof window.CosmeticsV9.setAccountScope === 'function') {
      window.CosmeticsV9.setAccountScope(nextUser.id, {
        discardGuest: isDirectAccountSwitch,
        claimGuest: !isDirectAccountSwitch,
      });
    }

    if (this.hasPendingUnpersistedGuestDelta()) {
      this.flushDeferredGuestDelta();
    }
    const hasGuestDelta = Boolean(
      this.getGuestDelta() ||
      this._getParkedGuestClaim(nextUser.id) ||
      this.hasPendingUnpersistedGuestDelta(),
    );
    const legacyCareer = this.readCareerCache();
    const hasUnownedLegacyCareer = Boolean(
      legacyCareer &&
      !legacyCareer._ownerUserId &&
      !meta.legacyMigrated &&
      !this._hasLegacyIncludedClaim() &&
      !this._isUnownedCareerMarkerAbsorbed(legacyCareer),
    );

    if (nextProfile) {
      const skipSettingsWhileSaving = Boolean(this._saveTimer);
      this._applyProfileToLocal(nextProfile, nextUser.id, !skipSettingsWhileSaving);
    }

    const fromParent = Boolean(opts && opts.fromParent);
    const shouldSync =
      hasGuestDelta ||
      (!nextProfile) ||
      (!fromParent && (userChanged || hasUnownedLegacyCareer));

    this._markReady();
    this._emit();

    if (shouldSync) {
      await this.syncOnLogin();
    } else {
      this.setSyncMeta({ ownerUserId: nextUser.id, legacyMigrated: true });
      this.syncStatus = 'synced';
      this._emit();
    }

    this._flushPendingCallbacks();
  },

  async syncOnLogin() {
    if (!this.isAuthenticated()) return null;
    if (this._syncInFlight) return this._syncInFlight;

    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    const reqSeq = ++this._profileReqSeq;

    const myPromise = (async () => {
      this.syncStatus = 'syncing';
      this._emit();

      // If embedded in ArenaPage, allow AuthProvider's syncLocalDataToCloud a brief head start
      if (this.isEmbedded() && this._receivedParentState && this.getGuestDelta()) {
        await new Promise((r) => setTimeout(r, 300));
        if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      }

      try {
        const csrf = await this.ensureCsrfToken();
        if (!this._isSessionCurrent(ownerId, reqGen)) return null;
        // V6 #15: 每次同步前先尝试将内存待重试新游客局刷入持久化槽位（空间已恢复则立即可靠落盘）
        this.flushDeferredGuestDelta();
        const meta = this.getSyncMeta();
        this._legacyPromotionDeferred = false;
        // V4/V5/V6 #15: 单一领取者可靠落盘绑定（Single-Claim）——在 await fetch 之前严格落盘并回读校验 claimId + claimedBy；
        // 若持久化失败（如配额满），绝不发送未可靠认领的游客增量，保留原始数据待恢复空间后重试！
        let claimed = this._claimGuestDeltaForUser(ownerId);
        if (!claimed && !this.getGuestDelta() && !this.hasPendingUnpersistedGuestDelta() && !meta.legacyMigrated && this._hasUnownedLegacyCareer()) {
          claimed = this._promoteLegacyCareerForUser(ownerId);
          if (!claimed) {
            this._legacyPromotionDeferred = true;
          }
        }
        const sentClaimId = claimed ? claimed.claimId : '';
        const rawDelta = claimed ? this._stripGuestDeltaMeta(claimed.delta) : null;
        const settingsData = typeof Settings !== 'undefined' && Settings.data ? Object.assign({}, Settings.data) : {};
        const rangeBest = settingsData && settingsData.rangeBest ? settingsData.rangeBest : undefined;
        let achExport = null;
        if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.exportSyncState === 'function') {
          achExport = window.AchievementsV9.exportSyncState();
          settingsData.achievementsV9 = achExport;
          settingsData.dogtagStyle = achExport.dogtagStyle;
          settingsData.mvpMusicKit = achExport.mvpMusicKit;
          settingsData.mvpMusicMute = achExport.mvpMusicMute;
        }

        let cosExport = null;
        if (typeof window !== 'undefined' && window.CosmeticsV9 && typeof window.CosmeticsV9.exportSyncState === 'function') {
          if (typeof window.CosmeticsV9.setAccountScope === 'function' && typeof window.CosmeticsV9.getAccountScope === 'function' && window.CosmeticsV9.getAccountScope() !== ownerId) {
            window.CosmeticsV9.setAccountScope(ownerId);
          }
          cosExport = window.CosmeticsV9.exportSyncState();
          settingsData.cosmeticsV9 = cosExport;
        }

        const payload = { settings: settingsData };
        if (achExport) payload.achievementsV9 = achExport;
        if (cosExport) payload.cosmeticsV9 = cosExport;
        if (rangeBest) payload.rangeBest = rangeBest;
        if (settingsData && settingsData.unlockedItems) payload.unlockedItems = settingsData.unlockedItems;
        if (settingsData && settingsData.parkourBestMs > 0) payload.parkourBestMs = settingsData.parkourBestMs;
        if (rawDelta) {
          payload.careerDelta = rawDelta;
          if (sentClaimId) payload.guestMigrationId = sentClaimId;
        }

        const res = await fetch('/api/sandstorm/sync', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
          },
          body: JSON.stringify(payload),
        });

        // V4/V6/V10 #15: 若服务端 HTTP 2xx 确认已提交该笔 sentClaimId，无论当前会话是否已切走，
        // 仅精准清理匹配的这一笔已结算 claim（严禁触碰新会话的 profile/饰品或新游客增量），
        // 并在安全完成结算后立即尝试将此前受阻留在 _deferredGuestDelta 中的新游客局落盘！
        let settledThisClaim = false;
        if (res && res.ok && sentClaimId) {
          settledThisClaim = Boolean(this._settleGuestDeltaClaim(sentClaimId, ownerId));
          if (settledThisClaim && this.hasPendingUnpersistedGuestDelta()) {
            this.flushDeferredGuestDelta();
          }
        }

        // V3 #15: 若在途期间发生切号或登出，立即静默丢弃过期响应，绝不覆盖新会话状态！
        if (!this._isSessionCurrent(ownerId, reqGen)) return null;

        if (res.status === 401) {
          this.syncStatus = 'error';
          await this.applyAuthState({ user: null });
          return null;
        }
        if (!res.ok) {
          if (typeof SandstormLog !== 'undefined') {
            SandstormLog.warn('sandstorm', 'account syncOnLogin failed', { path: '/api/sandstorm/sync', method: 'POST', status: res.status });
          }
          this.syncStatus = 'error';
          this._emit();
          return null;
        }

        const json = await res.json();
        if (!this._isSessionCurrent(ownerId, reqGen)) return null;

        const mergedProf = this._mergeProfileEnvelope(json);
        if (mergedProf && mergedProf.userId && String(mergedProf.userId) !== ownerId) {
          return null;
        }
        if (reqSeq < this._lastAppliedProfileSeq) {
          return null;
        }

        const prevMetaAfterSync = this.getSyncMeta();
        const nextLegacyMigrated = (
          this._legacyPromotionDeferred ||
          this.hasPendingUnpersistedGuestDelta() ||
          (claimed && !settledThisClaim)
        ) ? Boolean(prevMetaAfterSync.legacyMigrated) : true;
        this.setSyncMeta({ ownerUserId: ownerId, legacyMigrated: nextLegacyMigrated });

        // V6/V7/V10 #15: 仅当本笔 claim 已安全完成结算且还有待继续迁移的新游客局时，
        // 先立即刷盘并继续完成剩余迁移，再将最新云档写入本地（未安全结算时严禁递归死循环）！
        if (claimed && settledThisClaim && this._isSessionCurrent(ownerId, reqGen)) {
          if (this.hasPendingUnpersistedGuestDelta()) {
            this.flushDeferredGuestDelta();
          }
          const nextUnclaimed = this.getGuestDelta();
          const hasNextForMe = Boolean(
            (nextUnclaimed && this._hasGuestDeltaStats(nextUnclaimed) && (!nextUnclaimed.claimedBy || String(nextUnclaimed.claimedBy) === ownerId)) ||
            this._getParkedGuestClaim(ownerId),
          );
          if (hasNextForMe) {
            if (this._syncInFlight === myPromise) this._syncInFlight = null;
            return await this.syncOnLogin();
          }
        }

        if (mergedProf) {
          this._lastAppliedProfileSeq = reqSeq;
          this._applyProfileToLocal(mergedProf, ownerId, true);
          this.syncStatus = 'synced';
          this._notifyParentProfileUpdated(mergedProf);
        } else {
          this.syncStatus = 'synced';
        }
        this._emit();
        return json;
      } catch (e) {
        if (!this._isSessionCurrent(ownerId, reqGen)) return null;
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.warn('sandstorm', 'account syncOnLogin network error', { path: '/api/sandstorm/sync', method: 'POST', meta: { err: e && e.message } });
        }
        this.syncStatus = 'error';
        this._emit();
        return null;
      } finally {
        if (this._syncInFlight === myPromise) {
          this._syncInFlight = null;
        }
      }
    })();

    this._syncInFlight = myPromise;
    return myPromise;
  },

  scheduleSettingsSave() {
    if (!this.isAuthenticated() || this._applyingCloud) return;
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._pendingSaveOwnerId = ownerId;
    this._pendingSaveGen = reqGen;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      if (!this._isSessionCurrent(ownerId, reqGen)) return;
      void this.saveSettingsNow();
    }, 1500);
  },

  async saveSettingsNow() {
    if (!this.isAuthenticated()) return null;
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    const reqSeq = ++this._profileReqSeq;
    try {
      const csrf = await this.ensureCsrfToken();
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      const settingsData = typeof Settings !== 'undefined' && Settings.data ? Object.assign({}, Settings.data) : {};
      let achExport = null;
      if (typeof window !== 'undefined' && window.AchievementsV9 && typeof window.AchievementsV9.exportSyncState === 'function') {
        achExport = window.AchievementsV9.exportSyncState();
        settingsData.achievementsV9 = achExport;
        settingsData.dogtagStyle = achExport.dogtagStyle;
        settingsData.mvpMusicKit = achExport.mvpMusicKit;
        settingsData.mvpMusicMute = achExport.mvpMusicMute;
      }
      let cosExport = null;
      if (typeof window !== 'undefined' && window.CosmeticsV9 && typeof window.CosmeticsV9.exportSyncState === 'function') {
        if (typeof window.CosmeticsV9.setAccountScope === 'function' && typeof window.CosmeticsV9.getAccountScope === 'function' && window.CosmeticsV9.getAccountScope() !== ownerId) {
          window.CosmeticsV9.setAccountScope(ownerId);
        }
        cosExport = window.CosmeticsV9.exportSyncState();
        settingsData.cosmeticsV9 = cosExport;
      }
      const payload = { settings: settingsData };
      if (achExport) payload.achievementsV9 = achExport;
      if (cosExport) payload.cosmeticsV9 = cosExport;
      if (settingsData.rangeBest) payload.rangeBest = settingsData.rangeBest;
      if (settingsData.unlockedItems) payload.unlockedItems = settingsData.unlockedItems;
      if (settingsData.parkourBestMs > 0) payload.parkourBestMs = settingsData.parkourBestMs;

      const res = await fetch('/api/sandstorm/profile', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (!this._isSessionCurrent(ownerId, reqGen)) return null;

      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      if (!res.ok) {
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.warn('sandstorm', 'saveSettingsNow failed', { path: '/api/sandstorm/profile', method: 'PUT', status: res.status });
        }
        return null;
      }

      const json = await res.json();
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      const mergedProf = this._mergeProfileEnvelope(json);
      if (mergedProf) {
        if (mergedProf.userId && String(mergedProf.userId) !== ownerId) return null;
        if (reqSeq < this._lastAppliedProfileSeq) return null;
        this._lastAppliedProfileSeq = reqSeq;
        this.profile = mergedProf;
        this.syncStatus = 'synced';
        this._notifyParentProfileUpdated(mergedProf);
        this._emit();
      }
      return json;
    } catch (e) {
      return null;
    }
  },

  async refreshProfile() {
    if (!this.isAuthenticated()) return null;
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    const reqSeq = ++this._profileReqSeq;
    try {
      const res = await fetch('/api/sandstorm/profile', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      if (!res.ok) return null;
      const json = await res.json();
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      const mergedProf = this._mergeProfileEnvelope(json);
      if (mergedProf) {
        if (mergedProf.userId && String(mergedProf.userId) !== ownerId) return null;
        if (reqSeq < this._lastAppliedProfileSeq) return null;
        this._lastAppliedProfileSeq = reqSeq;
        const applySettings = !this._saveTimer;
        this._applyProfileToLocal(mergedProf, ownerId, applySettings);
        this.syncStatus = 'synced';
        this._notifyParentProfileUpdated(mergedProf);
        this._emit();
        return mergedProf;
      }
      return null;
    } catch (e) {
      return null;
    }
  },

  _notifyParentProfileUpdated(profile) {
    if (!this.isEmbedded() || !profile) return;
    try {
      window.parent.postMessage(
        { type: 'sandstorm:profile-updated', profile },
        window.location.origin,
      );
    } catch (e) { /* ignore */ }
  },

  requireAuth(reason, onReady) {
    if (this.isAuthenticated()) {
      if (typeof onReady === 'function') onReady(this);
      return true;
    }
    if (typeof onReady === 'function') {
      this._pendingAuthCallbacks.push(onReady);
    }
    if (this.isEmbedded()) {
      try {
        window.parent.postMessage(
          {
            type: 'sandstorm:require-auth',
            reason: reason || '该功能需要登录账号后方可使用',
          },
          window.location.origin,
        );
      } catch (e) { /* ignore */ }
    } else {
      const target = '/account?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = target;
    }
    return false;
  },

  async fetchParkourLeaderboard(mapId, track, limit) {
    const safeMap = typeof mapId === 'string' && mapId.trim() ? mapId.trim().toLowerCase() : 'orbital';
    const rawTrack = typeof track === 'string' ? track.trim().toLowerCase() : '';
    const safeTrack = rawTrack === 'autobhop' ? 'autobhop' : 'hardcore';
    const safeLimit = Math.max(1, Math.min(50, Math.round(Number(limit) || 20)));
    try {
      const qs = `map=${encodeURIComponent(safeMap)}&track=${encodeURIComponent(safeTrack)}&limit=${safeLimit}`;
      const res = await fetch('/api/sandstorm/parkour?' + qs, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return { mapId: safeMap, track: safeTrack, entries: [] };
      const data = await res.json().catch(() => null);
      const entries = data && Array.isArray(data.entries)
        ? data.entries
        : (data && Array.isArray(data.scores) ? data.scores : []);
      return { mapId: safeMap, track: safeTrack, entries };
    } catch (e) {
      return { mapId: safeMap, track: safeTrack, entries: [] };
    }
  },

  async startParkourRun(mapId, track) {
    if (!this.isAuthenticated()) return null;
    try {
      const csrf = await this.ensureCsrfToken();
      const res = await fetch('/api/sandstorm/parkour/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify({ mapId, track }),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  },

  async submitParkourScore(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const timeMs = Math.max(100, Math.round(Number(payload.timeMs || payload.time_ms) || 0));
    const mapId = typeof payload.mapId === 'string' && payload.mapId.trim() ? payload.mapId.trim().toLowerCase() : 'orbital';
    const rawTrack = typeof payload.track === 'string' ? payload.track.trim().toLowerCase() : '';
    const track = rawTrack === 'autobhop' ? 'autobhop' : 'hardcore';
    const checkpointsUsed = Math.max(0, Math.round(Number(payload.checkpointsUsed ?? payload.checkpoints_used) || 0));
    const peakSpeed = Math.max(0, Math.round(Number(payload.peakSpeed ?? payload.peak_speed) || 0));

    if (typeof Settings !== 'undefined' && Settings.data) {
      const curPb = Math.max(0, Math.round(Number(Settings.data.parkourBestMs) || 0));
      if (curPb === 0 || timeMs < curPb) {
        Settings.data.parkourBestMs = timeMs;
        if (typeof Settings.save === 'function') Settings.save();
      }
    }

    if (!this.isAuthenticated() || !payload.runToken) return { localOnly: true, timeMs, mapId, track };
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    try {
      const csrf = await this.ensureCsrfToken();
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      const res = await fetch('/api/sandstorm/parkour', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify({
          mapId,
          track,
          timeMs,
          runToken: payload.runToken,
          splitsMs: payload.splitsMs,
          checkpointsUsed,
          peakSpeed,
        }),
      });
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      if (!res.ok) {
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.warn('sandstorm', 'submitParkourScore failed', { path: '/api/sandstorm/parkour', method: 'POST', status: res.status, meta: { mapId, track } });
        }
        return null;
      }
      const json = await res.json().catch(() => null);
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      if (json && json.profile) {
        if (!json.profile.userId || String(json.profile.userId) === ownerId) {
          this._applyProfileToLocal(json.profile, ownerId, false);
          this._notifyParentProfileUpdated(json.profile);
          this._emit();
        }
      }
      return json;
    } catch (e) {
      return null;
    }
  },

  async fetchLeaderboard(board, sort, limit) {
    const b = board === 'online' ? 'online' : 'total';
    const s = sort || (b === 'online' ? 'rating' : 'xp');
    const lim = Math.max(1, Math.min(50, Math.round(Number(limit) || 20)));
    try {
      const res = await fetch(`/api/sandstorm/leaderboard?board=${encodeURIComponent(b)}&sort=${encodeURIComponent(s)}&limit=${lim}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return { board: b, sort: s, entries: [] };
      const data = await res.json().catch(() => null);
      return {
        board: b,
        sort: s,
        entries: data && Array.isArray(data.entries) ? data.entries : [],
      };
    } catch (e) {
      return { board: b, sort: s, entries: [] };
    }
  },

  async fetchMatchHistory(source, limit) {
    if (!this.isAuthenticated()) return { matches: [] };
    const qs = [];
    if (source === 'online' || source === 'solo') qs.push('source=' + encodeURIComponent(source));
    if (limit) qs.push('limit=' + Math.max(1, Math.min(30, Math.round(Number(limit)))));
    try {
      const res = await fetch('/api/sandstorm/matches/mine' + (qs.length ? '?' + qs.join('&') : ''), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return { matches: [] };
      const data = await res.json().catch(() => null);
      return { matches: data && Array.isArray(data.matches) ? data.matches : [] };
    } catch (e) {
      return { matches: [] };
    }
  },

  async fetchWeeklyCurrent() {
    try {
      const res = await fetch('/api/sandstorm/weekly/current', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch (e) {
      return null;
    }
  },

  async startWeeklyRun() {
    if (!this.isAuthenticated()) return null;
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    try {
      const csrf = await this.ensureCsrfToken();
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      const res = await fetch('/api/sandstorm/weekly/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: '{}',
      });
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch (e) {
      return null;
    }
  },

  async submitWeeklyRun(payload) {
    if (!this.isAuthenticated() || !payload || typeof payload !== 'object') return null;
    const ownerId = this.getUserId();
    const reqGen = this._authSessionGen;
    try {
      const csrf = await this.ensureCsrfToken();
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      const res = await fetch('/api/sandstorm/weekly/submit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      const json = await res.json().catch(() => null);
      if (!this._isSessionCurrent(ownerId, reqGen)) return null;
      if (!res.ok) {
        if (typeof SandstormLog !== 'undefined') {
          SandstormLog.warn('sandstorm', 'submitWeeklyRun failed', { path: '/api/sandstorm/weekly/submit', method: 'POST', status: res.status, meta: { error: json && json.error } });
        }
        return { error: (json && json.error) || '周赛成绩校验未通过', status: res.status };
      }
      if (json && json.rewardGranted) {
        void this.refreshProfile();
      }
      return json;
    } catch (e) {
      return null;
    }
  },

  async fetchRoomPresets() {
    if (!this.isAuthenticated()) return { presets: [], maxPresets: 12 };
    try {
      const res = await fetch('/api/arena/presets', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return { presets: [], maxPresets: 12 };
      const data = await res.json().catch(() => null);
      return {
        presets: data && Array.isArray(data.presets) ? data.presets : [],
        maxPresets: (data && Number(data.maxPresets)) || 12,
      };
    } catch (e) {
      return { presets: [], maxPresets: 12 };
    }
  },

  async saveRoomPreset(name, config) {
    if (!this.isAuthenticated()) return { error: '请先登录账号' };
    try {
      const csrf = await this.ensureCsrfToken();
      const res = await fetch('/api/arena/presets', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify({ name, config }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) return { error: (json && json.error) || '保存预设失败', status: res.status };
      return json;
    } catch (e) {
      return { error: '网络错误，保存预设失败' };
    }
  },

  async deleteRoomPreset(presetId) {
    if (!this.isAuthenticated() || !presetId) return { ok: false };
    try {
      const csrf = await this.ensureCsrfToken();
      const res = await fetch('/api/arena/presets/' + encodeURIComponent(presetId), {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: {
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
      });
      if (!res.ok) return { ok: false };
      return await res.json().catch(() => ({ ok: true }));
    } catch (e) {
      return { ok: false };
    }
  },

  async inviteFriendToRoom(code, targetUserId, note) {
    if (!this.isAuthenticated() || !code || !targetUserId) return { error: '参数不完整' };
    try {
      const csrf = await this.ensureCsrfToken();
      const res = await fetch('/api/arena/rooms/' + encodeURIComponent(code) + '/invite', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify({ targetUserId, ...(note ? { note } : {}) }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) return { error: (json && json.error) || '发送房间邀请失败', status: res.status };
      return json;
    } catch (e) {
      return { error: '网络错误，发送邀请失败' };
    }
  },

  async fetchRoomInviteStatus(code) {
    if (!code) return { valid: false, reason: 'expired_or_closed', room: null };
    try {
      const res = await fetch('/api/arena/rooms/' + encodeURIComponent(code) + '/invite-status', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return { valid: false, reason: 'expired_or_closed', room: null };
      return await res.json().catch(() => ({ valid: false, reason: 'expired_or_closed', room: null }));
    } catch (e) {
      return { valid: false, reason: 'expired_or_closed', room: null };
    }
  },

  async fetchFriends() {
    if (!this.isAuthenticated()) return { friends: [] };
    try {
      const res = await fetch('/api/social/friends', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) return { friends: [] };
      const data = await res.json().catch(() => null);
      const raw = data && Array.isArray(data.friends) ? data.friends : [];
      return { friends: raw.filter((f) => f && f.status === 'accepted') };
    } catch (e) {
      return { friends: [] };
    }
  },

  navigateToAccount(tab) {
    const dest = tab ? '/account?tab=' + encodeURIComponent(tab) : '/account';
    if (this.isEmbedded()) {
      try {
        window.parent.postMessage({ type: 'sandstorm:navigate', to: dest }, window.location.origin);
        return;
      } catch (e) { /* fallback */ }
    }
    window.location.href = dest;
  },
};

const Account = SandstormAccount;
