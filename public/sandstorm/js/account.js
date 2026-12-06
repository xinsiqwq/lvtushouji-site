'use strict';

// ============================================================
// Sandstorm Account Bridge — 账号同步、游客数据迁移、段位元信息与跨框通信
// ============================================================

const SANDSTORM_SYNC_META_KEY = 'sandstorm_sync_meta_v1';
const SANDSTORM_GUEST_DELTA_KEY = 'sandstorm_guest_delta_v1';
const SANDSTORM_CAREER_KEY = 'sandstorm_career_v1';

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

  recordGuestDelta(matchDelta) {
    if (this.isAuthenticated() || !matchDelta) return;
    try {
      const cur = this.getGuestDelta() || {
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
      localStorage.setItem(SANDSTORM_GUEST_DELTA_KEY, JSON.stringify(cur));
    } catch (e) { /* ignore */ }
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

  async fetchMe() {
    try {
      const res = await fetch('/api/account/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) {
        this._markReady();
        return null;
      }
      const data = await res.json();
      if (!this._receivedParentState) {
        await this.applyAuthState({
          user: data.user || null,
          profile: data.sandstormProfile || null,
          csrfToken: data.csrfToken || '',
        }, { fromParent: false });
      } else if (data.csrfToken && !this.csrfToken) {
        this.csrfToken = String(data.csrfToken);
      }
      this._markReady();
      return data;
    } catch (e) {
      this._markReady();
      return null;
    }
  },

  async ensureCsrfToken() {
    if (this.csrfToken) return this.csrfToken;
    try {
      const res = await fetch('/api/account/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.csrfToken === 'string') {
          this.csrfToken = data.csrfToken;
        }
        if (data && data.user && !this.user) {
          this.user = data.user;
        }
      }
    } catch (e) { /* ignore */ }
    return this.csrfToken || '';
  },

  _applyProfileToLocal(profile, userId, applySettings) {
    if (!profile || typeof profile !== 'object') return;
    this.profile = profile;
    if (profile.careerTotal) {
      this.writeCareerCache(profile.careerTotal, userId);
    }
    if (
      applySettings !== false &&
      profile.settings &&
      typeof profile.settings === 'object' &&
      typeof Settings !== 'undefined' &&
      typeof Settings.applyCloud === 'function'
    ) {
      Settings.applyCloud(profile.settings);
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
    const nextProfile = data && data.profile && typeof data.profile === 'object' ? data.profile : null;
    const nextCsrf = data && typeof data.csrfToken === 'string' ? data.csrfToken : '';
    const wasAuth = this.isAuthenticated();
    const prevUserId = this.user ? this.user.id : '';

    if (!nextUser) {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      const meta = this.getSyncMeta();
      const cachedCareer = this.readCareerCache();
      if (wasAuth || meta.ownerUserId || (cachedCareer && cachedCareer._ownerUserId)) {
        try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
        this.setSyncMeta({ ownerUserId: '', legacyMigrated: true });
      }
      this.user = null;
      this.profile = null;
      this.csrfToken = '';
      this.syncStatus = 'idle';
      this._markReady();
      this._emit();
      return;
    }

    this.user = nextUser;
    if (nextCsrf) this.csrfToken = nextCsrf;

    const meta = this.getSyncMeta();
    const userChanged = prevUserId !== nextUser.id || (meta.ownerUserId && meta.ownerUserId !== nextUser.id);
    if (meta.ownerUserId && meta.ownerUserId !== nextUser.id) {
      try { localStorage.removeItem(SANDSTORM_CAREER_KEY); } catch (e) { /* ignore */ }
    }

    const hasGuestDelta = Boolean(this.getGuestDelta());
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

    this._syncInFlight = (async () => {
      this.syncStatus = 'syncing';
      this._emit();

      // If embedded in ArenaPage, allow AuthProvider's syncLocalDataToCloud a brief head start
      if (this.isEmbedded() && this._receivedParentState && this.getGuestDelta()) {
        await new Promise((r) => setTimeout(r, 300));
      }

      try {
        const csrf = await this.ensureCsrfToken();
        const meta = this.getSyncMeta();
        const guestDelta = this.getGuestDelta();
        const legacyCareer = !meta.legacyMigrated ? this.readCareerCache() : null;
        const rawDelta = guestDelta || (legacyCareer && !legacyCareer._ownerUserId ? legacyCareer : null);
        const settingsData = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
        const rangeBest = settingsData && settingsData.rangeBest ? settingsData.rangeBest : undefined;

        const payload = { settings: settingsData };
        if (rangeBest) payload.rangeBest = rangeBest;
        if (rawDelta) payload.careerDelta = rawDelta;

        const res = await fetch('/api/sandstorm/sync', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
          },
          body: JSON.stringify(payload),
        });

        if (res.status === 401) {
          this.syncStatus = 'error';
          await this.applyAuthState({ user: null });
          return null;
        }
        if (!res.ok) {
          this.syncStatus = 'error';
          this._emit();
          return null;
        }

        const json = await res.json();
        this.clearGuestDelta();
        this.setSyncMeta({ ownerUserId: this.user.id, legacyMigrated: true });

        if (json && json.profile) {
          this._applyProfileToLocal(json.profile, this.user.id, true);
          this.syncStatus = 'synced';
          this._notifyParentProfileUpdated(json.profile);
        } else {
          this.syncStatus = 'synced';
        }
        this._emit();
        return json;
      } catch (e) {
        this.syncStatus = 'error';
        this._emit();
        return null;
      } finally {
        this._syncInFlight = null;
      }
    })();

    return this._syncInFlight;
  },

  scheduleSettingsSave() {
    if (!this.isAuthenticated() || this._applyingCloud) return;
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      void this.saveSettingsNow();
    }, 1500);
  },

  async saveSettingsNow() {
    if (!this.isAuthenticated()) return null;
    try {
      const csrf = await this.ensureCsrfToken();
      const settingsData = typeof Settings !== 'undefined' && Settings.data ? Settings.data : {};
      const payload = { settings: settingsData };
      if (settingsData.rangeBest) payload.rangeBest = settingsData.rangeBest;

      const res = await fetch('/api/sandstorm/profile', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          ...(csrf ? { 'X-Travel-CSRF': csrf } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      if (!res.ok) return null;

      const json = await res.json();
      if (json && json.profile) {
        this.profile = json.profile;
        this.syncStatus = 'synced';
        this._notifyParentProfileUpdated(json.profile);
        this._emit();
      }
      return json;
    } catch (e) {
      return null;
    }
  },

  async refreshProfile() {
    if (!this.isAuthenticated()) return null;
    try {
      const res = await fetch('/api/sandstorm/profile', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.status === 401) {
        await this.applyAuthState({ user: null });
        return null;
      }
      if (!res.ok) return null;
      const json = await res.json();
      if (json && json.profile) {
        const applySettings = !this._saveTimer;
        this._applyProfileToLocal(json.profile, this.user.id, applySettings);
        this.syncStatus = 'synced';
        this._notifyParentProfileUpdated(json.profile);
        this._emit();
        return json.profile;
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
