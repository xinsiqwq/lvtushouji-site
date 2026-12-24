'use strict';

// ============================================================
// Sandstorm Account Bridge — 账号同步、游客数据迁移、段位元信息与跨框通信
// ============================================================

const SANDSTORM_SYNC_META_KEY = 'sandstorm_sync_meta_v1';
const SANDSTORM_GUEST_DELTA_KEY = 'sandstorm_guest_delta_v1';
const SANDSTORM_GUEST_CLAIMS_KEY = 'sandstorm_guest_claims_v1';
const SANDSTORM_CAREER_KEY = 'sandstorm_career_v1';
const SANDSTORM_MAX_PARKED_CLAIMS = 16;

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

  getSyncMeta() {
    const parsed = safeJsonParseObject(localStorage.getItem(SANDSTORM_SYNC_META_KEY));
    if (!parsed) return { ownerUserId: '', legacyMigrated: false };
    return {
      ownerUserId: typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId : '',
      legacyMigrated: Boolean(parsed.legacyMigrated),
    };
  },

  setSyncMeta(meta) {
    try {
      localStorage.setItem(
        SANDSTORM_SYNC_META_KEY,
        JSON.stringify({
          ownerUserId: typeof meta.ownerUserId === 'string' ? meta.ownerUserId : '',
          legacyMigrated: Boolean(meta.legacyMigrated),
        }),
      );
    } catch (e) { /* ignore */ }
  },

  getGuestDelta() {
    return safeJsonParseObject(localStorage.getItem(SANDSTORM_GUEST_DELTA_KEY));
  },

  clearGuestDelta() {
    try { localStorage.removeItem(SANDSTORM_GUEST_DELTA_KEY); } catch (e) { /* ignore */ }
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

  _stripGuestDeltaMeta(delta) {
    if (!delta || typeof delta !== 'object') return null;
    const out = {
      matches: Number(delta.matches || 0),
      wins: Number(delta.wins || 0),
      kills: Number(delta.kills || 0),
      deaths: Number(delta.deaths || 0),
      assists: Number(delta.assists || 0),
      headshots: Number(delta.headshots || 0),
      damage: Number(delta.damage || 0),
      mvps: Number(delta.mvps || 0),
      weapons: delta.weapons && typeof delta.weapons === 'object' ? Object.assign({}, delta.weapons) : {},
      maps: delta.maps && typeof delta.maps === 'object' ? Object.assign({}, delta.maps) : {},
    };
    if (typeof delta.updatedAt === 'string' && delta.updatedAt) {
      out.updatedAt = delta.updatedAt;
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
        return;
      }
      if (keys.length > SANDSTORM_MAX_PARKED_CLAIMS) {
        keys.sort((a, b) => Number((map[a] && map[a].claimedAt) || 0) - Number((map[b] && map[b].claimedAt) || 0));
        while (keys.length > SANDSTORM_MAX_PARKED_CLAIMS) {
          const dropKey = keys.shift();
          if (dropKey) delete map[dropKey];
        }
      }
      localStorage.setItem(SANDSTORM_GUEST_CLAIMS_KEY, JSON.stringify(map));
    } catch (e) { /* ignore */ }
  },

  _parkClaimedGuestDelta(claimedDelta) {
    if (!claimedDelta || typeof claimedDelta !== 'object') return false;
    if (!claimedDelta.claimId || !claimedDelta.claimedBy || !this._hasGuestDeltaStats(claimedDelta)) return false;
    const map = this._readParkedGuestClaims();
    map[String(claimedDelta.claimId)] = Object.assign({}, claimedDelta);
    this._writeParkedGuestClaims(map);
    return true;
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
      return { claimId: String(parked.claimId), delta: parked, source: 'parked' };
    }
    // 2. 检查主游客增量键：若已被其他用户领取，严禁重复领取或随当前用户发出！
    const cur = this.getGuestDelta();
    if (!cur || !this._hasGuestDeltaStats(cur)) return null;
    if (cur.claimedBy && String(cur.claimedBy) !== userId) {
      return null;
    }
    const claimId = (typeof cur.claimId === 'string' && cur.claimId.trim())
      ? cur.claimId.trim()
      : this._generateGuestMigrationId(userId);
    const claimedAt = Number(cur.claimedAt) > 0 ? Number(cur.claimedAt) : Date.now();
    if (cur.claimId !== claimId || cur.claimedBy !== userId || cur.claimedAt !== claimedAt) {
      cur.claimId = claimId;
      cur.claimedBy = userId;
      cur.claimedAt = claimedAt;
      try {
        localStorage.setItem(SANDSTORM_GUEST_DELTA_KEY, JSON.stringify(cur));
      } catch (e) { /* ignore */ }
    }
    return { claimId, delta: cur, source: 'primary' };
  },

  _settleGuestDeltaClaim(claimId, ownerId) {
    if (!claimId) return false;
    let settled = false;
    const cur = this.getGuestDelta();
    if (
      cur &&
      String(cur.claimId || '') === String(claimId) &&
      (!ownerId || String(cur.claimedBy || '') === String(ownerId))
    ) {
      this.clearGuestDelta();
      settled = true;
    }
    const map = this._readParkedGuestClaims();
    if (
      map[claimId] &&
      (!ownerId || String(map[claimId].claimedBy || '') === String(ownerId))
    ) {
      delete map[claimId];
      this._writeParkedGuestClaims(map);
      settled = true;
    }
    return settled;
  },

  recordGuestDelta(matchDelta, matchCtx) {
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
      const existing = this.getGuestDelta();
      // V4 #15: 若当前主槽已被某账号领取（在途或待重试），先将其原样转存到暂存表，
      // 确保新产生的游客战绩完全独立且未领取，绝不与旧 claim 混淆或被旧 200 误清！
      let cur = existing;
      if (existing && (existing.claimedBy || existing.claimId)) {
        this._parkClaimedGuestDelta(existing);
        cur = null;
      }
      if (!cur) {
        cur = {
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
      }
      cur.matches = (cur.matches || 0) + (matchDelta.matches || 0);
      cur.wins = (cur.wins || 0) + (matchDelta.wins || 0);
      cur.kills = (cur.kills || 0) + (matchDelta.kills || 0);
      cur.deaths = (cur.deaths || 0) + (matchDelta.deaths || 0);
      cur.assists = (cur.assists || 0) + (matchDelta.assists || 0);
      cur.headshots = (cur.headshots || 0) + (matchDelta.headshots || 0);
      cur.damage = (cur.damage || 0) + (matchDelta.damage || 0);
      cur.mvps = (cur.mvps || 0) + (matchDelta.mvps || 0);
      cur.weapons = cur.weapons && typeof cur.weapons === 'object' ? cur.weapons : {};
      if (matchDelta.weapons && typeof matchDelta.weapons === 'object') {
        for (const wid of Object.keys(matchDelta.weapons)) {
          const cnt = Number(matchDelta.weapons[wid] || 0);
          if (cnt > 0) cur.weapons[wid] = (cur.weapons[wid] || 0) + cnt;
        }
      }
      cur.maps = cur.maps && typeof cur.maps === 'object' ? cur.maps : {};
      if (matchDelta.maps && typeof matchDelta.maps === 'object') {
        for (const mid of Object.keys(matchDelta.maps)) {
          const src = matchDelta.maps[mid];
          if (!src || typeof src !== 'object') continue;
          const prev = cur.maps[mid] || { played: 0, wins: 0 };
          cur.maps[mid] = {
            played: (prev.played || 0) + (src.played || 0),
            wins: (prev.wins || 0) + (src.wins || 0),
          };
        }
      }
      cur.updatedAt = new Date().toISOString();
      delete cur.claimId;
      delete cur.claimedBy;
      delete cur.claimedAt;
      localStorage.setItem(SANDSTORM_GUEST_DELTA_KEY, JSON.stringify(cur));
      return true;
    } catch (e) { return false; }
  },

  readCareerCache() {
    return safeJsonParseObject(localStorage.getItem(SANDSTORM_CAREER_KEY));
  },

  writeCareerCache(careerTotal, ownerUserId) {
    if (!careerTotal || typeof careerTotal !== 'object') return;
    try {
      const payload = { ...careerTotal };
      if (ownerUserId) payload._ownerUserId = ownerUserId;
      else delete payload._ownerUserId;
      localStorage.setItem(SANDSTORM_CAREER_KEY, JSON.stringify(payload));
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
        try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
        this.setSyncMeta({ ownerUserId: '', legacyMigrated: true });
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
      try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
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

    const hasGuestDelta = Boolean(this.getGuestDelta() || this._getParkedGuestClaim(nextUser.id));
    const legacyCareer = this.readCareerCache();
    const hasUnownedLegacyCareer = Boolean(legacyCareer && !legacyCareer._ownerUserId && !meta.legacyMigrated);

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
        const meta = this.getSyncMeta();
        // V4 #15: 单一领取者绑定（Single-Claim）——在 await fetch 之前同步落盘 claimId + claimedBy，
        // 防止切号到 User B 时将同一份游客增量重复发送给两个账号；网络失败时保留属主重试！
        let claimed = this._claimGuestDeltaForUser(ownerId);
        if (!claimed && !this.getGuestDelta() && !meta.legacyMigrated) {
          const legacyCareer = this.readCareerCache();
          if (legacyCareer && !legacyCareer._ownerUserId && this._hasGuestDeltaStats(legacyCareer)) {
            const promoted = Object.assign({}, this._stripGuestDeltaMeta(legacyCareer), {
              claimId: this._generateGuestMigrationId(ownerId),
              claimedBy: ownerId,
              claimedAt: Date.now(),
            });
            try {
              localStorage.setItem(SANDSTORM_GUEST_DELTA_KEY, JSON.stringify(promoted));
            } catch (e) { /* ignore */ }
            claimed = { claimId: promoted.claimId, delta: promoted, source: 'primary' };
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

        // V4 #15: 若服务端 HTTP 2xx 确认已提交该笔 sentClaimId，无论当前会话是否已切走，
        // 仅精准清理匹配的这一笔已结算 claim（严禁触碰新会话的 profile/饰品或新游客增量）！
        if (res && res.ok && sentClaimId) {
          this._settleGuestDeltaClaim(sentClaimId, ownerId);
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

        this.setSyncMeta({ ownerUserId: ownerId, legacyMigrated: true });

        if (mergedProf) {
          this._lastAppliedProfileSeq = reqSeq;
          this._applyProfileToLocal(mergedProf, ownerId, true);
          this.syncStatus = 'synced';
          this._notifyParentProfileUpdated(mergedProf);
        } else {
          this.syncStatus = 'synced';
        }
        this._emit();

        // 若本用户刚才结清的是一笔暂存重试 claim，且主槽还有独立的新游客增量，立即继续迁移新增量（使用新 claimId）
        if (claimed && claimed.source === 'parked' && this._isSessionCurrent(ownerId, reqGen)) {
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
