'use strict';
// ======================================================================
//  hud.js —— HUD 3.0（零重叠布局、真 3D ADS 光学暗角、跑酷/生化/刀锋专显、
//             击杀回放、3D MVP 特写覆盖层、连杀勋章流光横幅、实弹试射横幅）
// ======================================================================
const _hv = new THREE.Vector3(), _hd = new THREE.Vector3(), _he = new THREE.Vector3();
const _hp1 = new THREE.Vector3(), _hp2 = new THREE.Vector3();

const RADIO_COMMANDS = [
  { id: 'follow', key: 1, label: '跟我走',   short: '跟随' },
  { id: 'hold',   key: 2, label: '守住此点', short: '守点' },
  { id: 'goA',    key: 3, label: '进攻 A 点', short: '去 A' },
  { id: 'goB',    key: 4, label: '进攻 B 点', short: '去 B' },
  { id: 'backup', key: 5, label: '需要支援', short: '支援' },
  { id: 'drop',   key: 6, label: '请求发枪', short: '发枪' },
];

const CB_PALETTES = {
  default:      { ct: '#8ab8ff', t: '#ffc94d', enemy: '#ff4a3d', bomb: '#ff3b30', bombDrop: '#ffb43a', ping: '#ffb83d', danger: '#ff473e' },
  protanopia:   { ct: '#5cb8ff', t: '#ffe14d', enemy: '#ff8a1f', bomb: '#ff8a1f', bombDrop: '#ffe14d', ping: '#6ce5ff', danger: '#ff8a1f' },
  deuteranopia: { ct: '#4cc3ff', t: '#ffd447', enemy: '#ff6e2b', bomb: '#ff6e2b', bombDrop: '#ffd447', ping: '#5de2ff', danger: '#ff6e2b' },
  tritanopia:   { ct: '#3ee0d8', t: '#ff7096', enemy: '#ff4f6e', bomb: '#ff4f6e', bombDrop: '#ffb07c', ping: '#3ee0d8', danger: '#ff4f6e' },
};

const HUD = (() => {
  const E = {};
  let crossKey = '', radarT = 0, game = null;
  const cache = {};
  const feed = [];
  const dmgArcs = [];
  const radarDeaths = [];
  const radioToasts = [];
  const actorAliveMap = new WeakMap();
  const aliveStates = [];
  let showingFFA = null;

  const V8_SHORT_WEP = {
    ak47: 'AK', m4a4: 'M4', m4a1s: 'M1S', aug: 'AUG', sg553: 'SG', galil: 'GAL', famas: 'FAM',
    awp: 'AWP', ssg08: 'SSG', scar20: 'SCR', barrett: 'M82', p90: 'P90', mp9: 'MP9', vector: 'VEC',
    m249: '249', negev: 'NGV', nova: 'NOV', xm1014: 'XM', aa12: 'A12',
    deagle: 'DG', usp: 'USP', p250: '250', glock: 'GLK', elite: 'DU', revolver: 'R8', zeus: 'Z',
    mk14_dmr: 'MK14', db_shotgun: 'DB', lever_rifle: 'LVR', mp5sd: 'SD', riot_shield: 'SHD', crossbow: 'XBW', flare_gun: 'FLR', throwing_knife: 'TK',
  };
  let modeV9Sig = '', rangeV9Sig = '', w01CompareOpen = false;
  function v8GearTag(a) {
    const out = [];
    const pri = a && a.inv && a.inv.primary ? (V8_SHORT_WEP[a.inv.primary.id] || a.inv.primary.id.slice(0, 3).toUpperCase()) : '';
    if (pri) out.push(pri);
    if (a && a.inv && a.inv.c4) out.push('C4');
    if (a && a.inv && a.inv.defuser) out.push('拆');
    if (a && a.armor > 0) out.push('甲');
    if (a && a.inv && a.inv.nades && Object.values(a.inv.nades).some((c) => c > 0)) out.push('雷');
    return out.join('·');
  }
  function v8AvatarTag(a) {
    const nm = String((a && a.name) || '?').trim();
    return nm ? nm.slice(0, 2).toUpperCase() : '?';
  }
  function canShowTeammateGear(a, isFFA, opts) {
    if (!a || !a.alive || isFFA || !opts || !opts.enhanced) return false;
    if (typeof Settings !== 'undefined' && Settings.data && Settings.data.v8TopbarGear === false) return false;
    if (opts.compact || opts.isKillcam || opts.isFreeCam || opts.spectating) return false;
    return !!(opts.viewerTeam && a.team === opts.viewerTeam);
  }
  function syncAliveRow(row, actors, team, isFFA, opts) {
    let count = 0;
    for (const a of actors) {
      if (a.team !== team) continue;
      const marker = row.children[count++] || row.appendChild(document.createElement('i'));
      marker.classList.toggle('dead', !a.alive);
      if (typeof marker.appendChild === 'function' && opts && opts.enhanced) {
        const showGear = canShowTeammateGear(a, isFFA, opts);
        const av = v8AvatarTag(a);
        const meta = showGear ? v8GearTag(a) : '';
        const sig = `${showGear ? 1 : 0}|${a.alive ? 1 : 0}|${av}|${meta}`;
        if (marker._v8Sig !== sig) {
          marker._v8Sig = sig;
          marker.classList.toggle('v8-tm', showGear);
          if (!marker._v8Refs && typeof document !== 'undefined') {
            const avEl = document.createElement('span');
            avEl.className = 'tm-av';
            const mtEl = document.createElement('span');
            mtEl.className = 'tm-meta';
            marker.appendChild(avEl);
            marker.appendChild(mtEl);
            marker._v8Refs = { avEl, mtEl };
          }
          if (marker._v8Refs) {
            marker._v8Refs.avEl.textContent = showGear ? av : '';
            marker._v8Refs.mtEl.textContent = meta;
          }
        }
      }
    }
    while (row.childElementCount > count) row.lastElementChild.remove();
  }

  // 合并雷达阵亡检测与顶部状态检查。稳定帧不创建数组、标签或 HTML 字符串。
  function updateRoster(actors, isFFA, opts) {
    const enh = !!(opts && opts.enhanced);
    let dirty = showingFFA !== isFFA || aliveStates.length !== actors.length;
    let topKills = 0;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i], alive = !!a.alive;
      const wasAlive = actorAliveMap.get(a);
      if (wasAlive !== alive) {
        if (wasAlive && a.pos) api.addRadarDeath(a.pos.x, a.pos.z, a.team);
        actorAliveMap.set(a, alive);
      }
      if (isFFA) {
        topKills = Math.max(topKills, a.kills || 0);
      } else {
        let state = (a.team === 'CT' ? 2 : a.team === 'T' ? 4 : 0) + Number(alive);
        if (enh && canShowTeammateGear(a, isFFA, opts)) {
          state = `${state}|${v8AvatarTag(a)}|${v8GearTag(a)}`;
        }
        if (aliveStates[i] !== state) { aliveStates[i] = state; dirty = true; }
      }
    }
    if (!dirty || !E.aliveCT || !E.aliveT) return topKills;
    aliveStates.length = actors.length;
    if (showingFFA !== isFFA) {
      showingFFA = isFFA;
      for (const row of [E.aliveCT, E.aliveT]) {
        row.replaceChildren();
        if (isFFA) {
          const label = document.createElement('span');
          label.className = 'ffa-lbl';
          label.textContent = row === E.aliveCT ? '个人' : '榜首';
          row.appendChild(label);
        }
      }
    }
    if (!isFFA) {
      syncAliveRow(E.aliveCT, actors, 'CT', isFFA, opts);
      syncAliveRow(E.aliveT, actors, 'T', isFFA, opts);
    }
    return topKills;
  }

  let buyOpen = false, buyCat = -1, buySig = '', lastVHover = null, buyHoverId = '';
  let radioOpen = false, radioSel = -1, radioOffX = 0, radioOffY = 0;
  let spraySig = '', csDrillSig = '';
  let centerT = 0, hitT = 0;
  let pickupToastT = 0, pickupToastLastId = '';
  const seenPickupIds = new Set();
  const radioStatusMap = new Map();
  const radarElevState = new Map();
  const RADAR_ELEV_ENTER = 2.2;
  const RADAR_ELEV_EXIT = 1.6;
  const BOMB_RING_CIRC = 2 * Math.PI * 18;
  let tagRayT = 0, tagAimEnemy = null;
  let batchHit = false, batchHs = false, batchKill = false, batchSnd = null, batchQueued = false;
  let postMatchShown = false, postMatchHold = false, postMatchSig = '';
  let lastPrompt = '';
  let parkourSig = '', zombieSig = '', killcamSig = '', mvpSig = '', medalSig = '', testFireSig = '', knifeBarSig = '';
  let iwannaDeathSig = '', iwannaToastSig = '';
  let retakeTrainSig = '', nadeBmSig = '', nadePipSig = '';
  let replayTimelineOpen = false, replayTimelineSig = '';
  let chatOpen = false, chatScope = 'all', chatSig = '';
  const CHAT_MAX_NODES = 10;
  const chatItems = [];
  const chatNodes = [];
  let mapVoteState = null;
  let netDiagLastTs = 0, netDiagSig = '', timeoutSig = '', scoreboardSig = '';
  let scopeRangeM = null, scopeRangeT = 0, scopeViewer = null;
  let scopeLastW = 0, scopeLastH = 0, scopeLastDpr = 0;
  const scopeRayHit = {};
  // G07 动态击杀铭牌与成就（单次击杀 1 张，同屏最多 5 张，事件去重，回放期间禁用）
  const V8_DOGTAG_MAX = 5;
  const v8Dogtags = [];
  const v8DogtagNodes = [];
  const v8SeenKills = new Set();
  const v8SeenAchs = new Set();
  let v8DogtagTray = null, v8AchToast = null, v8AchTimer = 0;
  let v8DefuseWasActive = false, v8DefuseLastFuse = null, v8DefuseLastRound = -1;
  let v8PrevArmor = null, v8ArmorBreakFlash = 0;
  // G11 同装对决（6 套标准配装，kitVersion: 1；客户端绝不抽签，只展示权威状态）
  const V8_KIT_VERSION = 1;
  const V8_KITS = Object.freeze({
    pistol01: Object.freeze({ id: 'pistol01', version: 1, name: '沙鹰快攻', primary: null, secondary: 'deagle', armor: 100, helmet: false, nades: Object.freeze(['flash']) }),
    rifle01: Object.freeze({ id: 'rifle01', version: 1, name: '步枪标配', primary: 'ak47', secondary: 'p250', armor: 100, helmet: true, nades: Object.freeze(['smoke', 'flash']) }),
    smg01: Object.freeze({ id: 'smg01', version: 1, name: '冲锋突击', primary: 'p90', secondary: 'usp', armor: 100, helmet: true, nades: Object.freeze(['flash', 'flash']) }),
    shotgun01: Object.freeze({ id: 'shotgun01', version: 1, name: '近战破点', primary: 'xm1014', secondary: 'p250', armor: 100, helmet: true, nades: Object.freeze(['smoke', 'he']) }),
    sniper01: Object.freeze({ id: 'sniper01', version: 1, name: '狙击对决', primary: 'awp', secondary: 'p250', armor: 100, helmet: true, nades: Object.freeze(['flash']) }),
    light01: Object.freeze({ id: 'light01', version: 1, name: '轻装战术', primary: 'famas', secondary: 'glock', armor: 100, helmet: false, nades: Object.freeze(['flash', 'smoke']) }),
  });
  let v8KitRevealEl = null, v8KitRevealState = null, v8KitRevealSig = '', v8KitLiveT = 0;
  function ensureV8KitRevealDom() {
    if (v8KitRevealEl) return;
    if (typeof document === 'undefined' || !document.createElement) return;
    const host = E.hud || document.getElementById('hud') || document.body;
    if (!host || !host.appendChild) return;
    v8KitRevealEl = document.createElement('div');
    v8KitRevealEl.id = 'v8KitReveal';
    v8KitRevealEl.className = 'hidden';
    const head = document.createElement('div'); head.className = 'v8-kr-head';
    const title = document.createElement('span'); title.className = 'v8-kr-title';
    const ver = document.createElement('span'); ver.className = 'v8-kr-ver';
    head.appendChild(title); head.appendChild(ver);
    const body = document.createElement('div'); body.className = 'v8-kr-body';
    const lock = document.createElement('div'); lock.className = 'v8-kr-lock';
    v8KitRevealEl.appendChild(head); v8KitRevealEl.appendChild(body); v8KitRevealEl.appendChild(lock);
    v8KitRevealEl._refs = { title, ver, body, lock };
    host.appendChild(v8KitRevealEl);
  }
  function renderV8KitReveal(md, dt) {
    const st = v8KitRevealState || (md && md.sameLoadout) || (game && game.sameLoadout) || null;
    if (!st || !st.enabled || isKillcamPlaying()) {
      v8KitLiveT = 0;
      if (v8KitRevealEl) v8KitRevealEl.classList.add('hidden');
      return;
    }
    const phase = md ? md.phase : 'freeze';
    if (phase === 'live') v8KitLiveT += (Number(dt) || 0);
    else v8KitLiveT = 0;
    const showCard = phase === 'freeze' || (phase === 'live' && v8KitLiveT < 2.5);
    if (!showCard) {
      if (v8KitRevealEl) v8KitRevealEl.classList.add('hidden');
      return;
    }
    ensureV8KitRevealDom();
    if (!v8KitRevealEl || !v8KitRevealEl._refs) return;
    const kitVer = Number(st.kitVersion != null ? st.kitVersion : V8_KIT_VERSION);
    const kit = V8_KITS[st.kitId];
    const mismatch = kitVer !== V8_KIT_VERSION || !kit;
    const sig = `${st.kitId || ''}|${kitVer}|${st.round || 0}|${st.buyLocked !== false ? 1 : 0}|${mismatch ? 1 : 0}`;
    if (sig !== v8KitRevealSig) {
      v8KitRevealSig = sig;
      const r = v8KitRevealEl._refs;
      v8KitRevealEl.classList.toggle('warn', mismatch);
      if (mismatch) {
        r.title.textContent = '同装对决 · 配置版本不兼容';
        r.ver.textContent = `v${kitVer}`;
        r.body.textContent = `收到未知装备包 ${st.kitId || '?'}（当前客户端支持 v${V8_KIT_VERSION}），请联系房主更新或重进房间。`;
        r.lock.textContent = '同装对决 · 本回合禁止购买';
      } else {
        const nmOf = (id) => (id && typeof WEAPONS !== 'undefined' && WEAPONS[id] && WEAPONS[id].name) || id || '';
        const gear = [kit.primary ? nmOf(kit.primary) : null, kit.secondary ? nmOf(kit.secondary) : null, kit.helmet ? '头盔+防弹衣' : '防弹衣', kit.nades.join('/')].filter(Boolean).join(' · ');
        r.title.textContent = `同装对决 · 第 ${(st.round || (md && md.round) || 1)} 回合 · ${kit.name}`;
        r.ver.textContent = `${kit.id} v${kit.version}`;
        r.body.textContent = gear;
        r.lock.textContent = st.buyLocked !== false ? '同装对决 · 本回合禁止购买' : '同装对决已就绪';
      }
    }
    v8KitRevealEl.classList.remove('hidden');
  }
  const V8_SVG_EMBLEMS = {
    normal: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 4h12l2 2v12l-2 2H6l-2-2V6l2-2zm6 4-4 5h3v3l5-5h-3V8z"/></svg>',
    headshot: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" stroke-width="1.6"/><path fill="currentColor" d="M12 6.8c-2.6 0-4.6 1.9-4.6 4.4 0 1.4.6 2.5 1.5 3.3V16h1.6v-1.1h1v1.1h1v-1.1h1V16h1.6v-1.5c.9-.8 1.5-1.9 1.5-3.3 0-2.5-2-4.4-4.6-4.4zm-1.8 5.2a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm3.6 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z"/></svg>',
    wallbang: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="4" width="3" height="16" rx="0.6" fill="currentColor" opacity="0.72"/><rect x="14" y="4" width="3" height="16" rx="0.6" fill="currentColor" opacity="0.72"/><path d="M2 12h16m0 0-3-3m3 3-3 3" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>',
    smoke: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" opacity="0.68" d="M6.5 17a3.5 3.5 0 0 1-.4-6.98A4.8 4.8 0 0 1 15.2 8a3.8 3.8 0 0 1 3.3 3.7A3.2 3.2 0 0 1 18 17H6.5z"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="#fff" stroke-width="1.6"/></svg>',
    throughSmoke: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" opacity="0.68" d="M6.5 17a3.5 3.5 0 0 1-.4-6.98A4.8 4.8 0 0 1 15.2 8a3.8 3.8 0 0 1 3.3 3.7A3.2 3.2 0 0 1 18 17H6.5z"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="#fff" stroke-width="1.6"/></svg>',
    flashedKill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2l2.2 5.4L20 6l-3.6 4.6L21 15l-5.8-.5L13 21l-2.4-5.4L5 17l3.4-4.8L3 9l5.8.4z"/><circle cx="12" cy="12" r="2.2" fill="#181b22"/></svg>',
    jumpShot: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l4.5 5H13.5v6h-3V8H7.5L12 3z" fill="currentColor"/><path d="M5 18.5c2.2-1.4 4.5-2 7-2s4.8.6 7 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    knifeKill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20.5 3.5c-4.5.8-8.7 3.6-11.6 7.5l2.2 2.2c3.8-2.9 6.7-7.1 7.5-11.6l1.9 1.9zM7.6 12.3l-4.1 4.1 2.1 2.1 4.1-4.1-2.1-2.1z"/></svg>',
    grenadeKill: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 3h4v2.2l1.8 1.2c2.2 1.6 3.2 4.3 2.7 7.1-.6 3.5-3.4 6.1-6.5 6.1s-5.9-2.6-6.5-6.1c-.5-2.8.5-5.5 2.7-7.1L10 5.2V3zm6.2 1.2 2.4-1.2.8 1.5-2.2 1.1-1-1.4z"/><circle cx="12" cy="13" r="2.2" fill="#181b22"/></svg>',
    noscope: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 2.5"/><path d="M5 5l14 14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    lastRound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2c2 2.4 3.2 5.4 3.2 8.2V18H8.8v-7.8C8.8 7.4 10 4.4 12 2zm-3.6 17.5h7.2V22H8.4v-2.5z"/><circle cx="12" cy="11" r="1.7" fill="#181b22"/></svg>',
  };
  function getKillBadgeSvg(key) {
    if (typeof AchievementsV9 !== 'undefined' && AchievementsV9.KILL_BADGES && AchievementsV9.KILL_BADGES[key] && AchievementsV9.KILL_BADGES[key].svg) {
      return AchievementsV9.KILL_BADGES[key].svg;
    }
    return V8_SVG_EMBLEMS[key] || V8_SVG_EMBLEMS.normal;
  }
  function getActiveDogtagStyleId() {
    if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.getEquippedDogtagStyle === 'function') {
      return AchievementsV9.getEquippedDogtagStyle() || 'tactical_steel';
    }
    if (typeof Settings !== 'undefined' && Settings.data && Settings.data.dogtagStyle) {
      return String(Settings.data.dogtagStyle);
    }
    return 'tactical_steel';
  }
  function canAwardPlayerInGame(g) {
    const gg = g || game;
    if (isKillcamPlaying()) return false;
    if (gg && (gg.spectating || gg.spectatorOnly || gg.isReplay || gg.isTestFire)) return false;
    if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.canAwardInContext === 'function') {
      const modeId = gg && gg.mode ? gg.mode.id : '';
      const retakeTraining = !!(typeof RetakeEditor !== 'undefined' && RetakeEditor.isTrainingMode && RetakeEditor.isTrainingMode(gg));
      return AchievementsV9.canAwardInContext({
        game: gg,
        modeId,
        isSpectator: !!(gg && (gg.spectating || gg.spectatorOnly)),
        spectatorOnly: !!(gg && gg.spectatorOnly),
        isReplay: !!(gg && gg.isReplay),
        isKillcam: isKillcamPlaying(),
        isTraining: retakeTraining || modeId === 'range' || modeId === 'parkour',
        isRetakeTraining: retakeTraining,
        isTestFire: !!(gg && gg.isTestFire),
      });
    }
    if (gg && gg.mode && (gg.mode.id === 'range' || gg.mode.id === 'parkour')) return false;
    return true;
  }
  function isKillcamPlaying() {
    try {
      return !!(typeof KillcamMVP !== 'undefined' && KillcamMVP.isPlaying && KillcamMVP.isPlaying());
    } catch (_) { return false; }
  }
  function ensureV8DogtagDom() {
    if (v8DogtagTray && v8AchToast) return;
    if (typeof document === 'undefined' || !document.createElement) return;
    const host = E.hud || document.getElementById('hud') || document.body;
    if (!host || !host.appendChild) return;
    if (!v8DogtagTray) {
      v8DogtagTray = document.createElement('div');
      v8DogtagTray.id = 'v8DogtagTray';
      v8DogtagTray.setAttribute('aria-live', 'polite');
      v8DogtagTray.className = 'hidden';
      for (let i = 0; i < V8_DOGTAG_MAX; i++) {
        const card = document.createElement('div');
        card.className = 'v8-dogtag hidden';
        const icon = document.createElement('span');
        icon.className = 'v8-dt-ico';
        const body = document.createElement('span');
        body.className = 'v8-dt-body';
        const title = document.createElement('strong');
        title.className = 'v8-dt-title';
        const sub = document.createElement('span');
        sub.className = 'v8-dt-sub';
        body.appendChild(title);
        body.appendChild(sub);
        const tag = document.createElement('span');
        tag.className = 'v8-dt-badge';
        card.appendChild(icon);
        card.appendChild(body);
        card.appendChild(tag);
        v8DogtagTray.appendChild(card);
        v8DogtagNodes.push({ card, icon, title, sub, tag });
      }
      host.appendChild(v8DogtagTray);
    }
    if (!v8AchToast) {
      v8AchToast = document.createElement('div');
      v8AchToast.id = 'v8AchToast';
      v8AchToast.className = 'hidden';
      v8AchToast.setAttribute('role', 'status');
      const aIco = document.createElement('span');
      aIco.className = 'v8-ach-ico';
      const aTxt = document.createElement('div');
      aTxt.className = 'v8-ach-txt';
      const aTitle = document.createElement('strong');
      const aDesc = document.createElement('span');
      aTxt.appendChild(aTitle);
      aTxt.appendChild(aDesc);
      v8AchToast.appendChild(aIco);
      v8AchToast.appendChild(aTxt);
      v8AchToast._refs = { aIco, aTitle, aDesc };
      host.appendChild(v8AchToast);
    }
  }
  function renderV8Dogtags() {
    if (!v8DogtagTray) return;
    if (!v8Dogtags.length || (typeof Settings !== 'undefined' && Settings.data && Settings.data.v8Dogtags === false) || isKillcamPlaying()) {
      v8DogtagTray.classList.add('hidden');
      return;
    }
    v8DogtagTray.classList.remove('hidden');
    const styleId = getActiveDogtagStyleId();
    const trayCls = `dt-style-${styleId}`;
    if (v8DogtagTray.className !== trayCls) v8DogtagTray.className = trayCls;
    for (let i = 0; i < V8_DOGTAG_MAX; i++) {
      const n = v8DogtagNodes[i];
      const item = v8Dogtags[i];
      if (!item) {
        n.card.className = 'v8-dogtag hidden';
        continue;
      }
      const cls = `v8-dogtag kind-${item.primaryKind} style-${item.styleId || styleId}${item.t < 0.45 ? ' fading' : ''}`;
      if (n.card.className !== cls) n.card.className = cls;
      if (n.card._dtId !== item.uid) {
        n.card._dtId = item.uid;
        n.icon.innerHTML = getKillBadgeSvg(item.primaryKind);
        n.title.textContent = item.label;
        n.sub.textContent = item.sub;
        n.tag.textContent = item.badge;
        n.tag.className = item.badge ? 'v8-dt-badge' : 'v8-dt-badge hidden';
      }
    }
  }
  function pruneBoundedSet(set, max = 96) {
    while (set.size > max) {
      const first = set.values().next();
      if (first.done) break;
      set.delete(first.value);
    }
  }
  let v8DtSeq = 0;
  function clearV8Dogtags() {
    v8Dogtags.length = 0;
    v8AchTimer = 0;
    if (v8DogtagTray) v8DogtagTray.classList.add('hidden');
    if (v8AchToast) v8AchToast.classList.add('hidden');
  }

  function esc(s) {
    if (typeof escHtml === 'function') return escHtml(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function sanitizeDeathHtml(s) {
    return String(s == null ? '' : s)
      .split(/(<span class="c(?:CT|T)">|<\/span>)/g)
      .map((part, i) => (i % 2 === 1 ? part : part.replace(/</g, '&lt;').replace(/>/g, '&gt;')))
      .join('');
  }
  function statTrakOf(id) {
    return (typeof StatTrak !== 'undefined' && StatTrak.get && id) ? (StatTrak.get(id) || 0) : 0;
  }
  function palette() {
    const cb = (Settings.data && Settings.data.colorblind) || 'default';
    return CB_PALETTES[cb] || CB_PALETTES.default;
  }
  function nadeOrder() {
    if (typeof GRENADE_ORDER !== 'undefined' && Array.isArray(GRENADE_ORDER)) return GRENADE_ORDER;
    return ['he', 'flash', 'smoke', 'molotov', 'decoy'];
  }
  function setText(id, v) { if (E[id] && cache[id] !== v) { cache[id] = v; E[id].textContent = v; } }
  function setHTML(id, v) { if (E[id] && cache['h' + id] !== v) { cache['h' + id] = v; E[id].innerHTML = v; } }
  function show(id, on) { const k = 's' + id; if (E[id] && cache[k] !== on) { cache[k] = on; E[id].classList.toggle('hidden', !on); } }

  function clearVHover() {
    if (lastVHover) {
      lastVHover.classList.remove('vhover');
      lastVHover = null;
    }
  }
  function recoverLockAfterBuy() {
    if (!Input.locked && !Input.softActive && typeof Engine !== 'undefined' && !Engine.paused && !Engine.forceRun && game && !game.over) {
      Input.focusCanvas();
      Input.lock();
    }
  }

  function ensureChatPool() {
    if (!E.chatFeed || chatNodes.length) return;
    E.chatFeed.textContent = '';
    for (let i = 0; i < CHAT_MAX_NODES; i++) {
      const row = document.createElement('div');
      row.className = 'chat-msg hidden';
      const tag = document.createElement('span');
      tag.className = 'chat-tag';
      const nameEl = document.createElement('b');
      nameEl.className = 'chat-name';
      const txtEl = document.createElement('span');
      txtEl.className = 'chat-text';
      row.appendChild(tag);
      row.appendChild(nameEl);
      row.appendChild(txtEl);
      E.chatFeed.appendChild(row);
      chatNodes.push({ row, tag, nameEl, txtEl });
    }
  }

  function renderChatPool() {
    if (!E.chatFeed) return;
    ensureChatPool();
    const len = chatItems.length;
    for (let i = 0; i < CHAT_MAX_NODES; i++) {
      const slot = chatNodes[i];
      if (!slot) continue;
      if (i >= len) {
        if (!slot.row.classList.contains('hidden')) slot.row.classList.add('hidden');
        continue;
      }
      const item = chatItems[i];
      const tagText = item.role === 'spec' ? '[观战]' : (item.scope === 'team' ? '[队内]' : '[全员]');
      const teamCls = item.role === 'spec' ? 'spec' : (item.team === 'CT' ? 'cCT' : (item.team === 'T' ? 'cT' : ''));
      const rowCls = `chat-msg ${item.role === 'spec' ? 'is-spec' : (item.scope === 'team' ? 'is-team' : 'is-all')}`;
      if (slot.row.className !== rowCls) slot.row.className = rowCls;
      if (slot.tag.textContent !== tagText) slot.tag.textContent = tagText;
      const nameCls = `chat-name ${teamCls}`;
      if (slot.nameEl.className !== nameCls) slot.nameEl.className = nameCls;
      const nm = `${item.name || '玩家'}: `;
      if (slot.nameEl.textContent !== nm) slot.nameEl.textContent = nm;
      if (slot.txtEl.textContent !== item.text) slot.txtEl.textContent = item.text;
      const op = chatOpen ? 1 : (item.t <= 1.2 ? clamp(item.t / 1.2, 0, 1) : 1);
      const opStr = op.toFixed(2);
      if (slot.row.style.opacity !== opStr) slot.row.style.opacity = opStr;
    }
  }

  function syncChatScopeBtn() {
    if (!E.chatScopeBtn) return;
    const isTeam = chatScope === 'team';
    E.chatScopeBtn.textContent = isTeam ? '[队内]' : '[全员]';
    E.chatScopeBtn.classList.toggle('team', isTeam);
    E.chatScopeBtn.classList.toggle('all', !isTeam);
  }

  function sendChatText(raw) {
    const clean = String(raw || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160);
    if (!clean) return false;
    if (typeof Lobby !== 'undefined' && typeof Lobby.sendChat === 'function') {
      Lobby.sendChat(clean, chatScope);
    } else if (game && game.player) {
      api.addChat({
        from: 0,
        name: game.player.name || '你',
        role: game.spectating ? 'spec' : 'guest',
        scope: chatScope,
        team: game.player.team,
        text: clean,
        ts: Date.now(),
      });
    }
    return true;
  }

  function mapDisplayName(mapId) {
    if (!mapId) return '';
    if (typeof LobbyUI !== 'undefined' && LobbyUI.MAP_BY_ID && LobbyUI.MAP_BY_ID[mapId]) {
      return LobbyUI.MAP_BY_ID[mapId].name;
    }
    if (typeof MapGen !== 'undefined' && Array.isArray(MapGen.MAPS)) {
      const m = MapGen.MAPS.find((x) => x.id === mapId);
      if (m) return m.name;
    }
    return String(mapId);
  }

  function buildMapVoteHtml(isHost) {
    if (!mapVoteState || !Array.isArray(mapVoteState.candidates) || !mapVoteState.candidates.length) return '';
    const counts = mapVoteState.counts || {};
    const myVote = mapVoteState.myVote || '';
    const winner = mapVoteState.winner || '';
    const remSec = mapVoteState.endsAt ? Math.max(0, Math.ceil((mapVoteState.endsAt - Date.now()) / 1000)) : 0;
    const cards = mapVoteState.candidates.slice(0, 3).map((cid) => {
      const cnt = Number(counts[cid]) || 0;
      const isMine = myVote === cid;
      const isWin = winner && winner === cid;
      const cls = ['mv-card', isMine ? 'mine' : '', isWin ? 'winner' : ''].filter(Boolean).join(' ');
      return `<button type="button" class="${cls}" data-vote-map="${esc(cid)}">` +
        `<span class="mv-name">${esc(mapDisplayName(cid))}</span>` +
        `<span class="mv-count">${cnt} 票${isWin ? ' · 当选' : (isMine ? ' · 已投' : '')}</span>` +
        `</button>`;
    }).join('');
    const title = winner
      ? `下一张地图已选定：${esc(mapDisplayName(winner))}`
      : `下局地图投票${remSec > 0 ? ` (${remSec}s)` : ''}`;
    const hostBtn = isHost
      ? `<button type="button" class="mini primary mv-start" data-pm-act="rematch">立即无缝开下一局</button>`
      : '';
    return `<div class="mv-wrap"><div class="mv-head"><span class="mv-title">${title}</span>${hostBtn}</div><div class="mv-cards">${cards}</div></div>`;
  }

  function buildRadioWheelDom() {
    if (!E.radioWheel) return;
    const R_OUT = 136, R_IN = 46, CX = 150, CY = 150;
    const slicesSvg = RADIO_COMMANDS.map((cmd, i) => {
      const a0 = (-90 - 30 + i * 60) * DEG;
      const a1 = (-90 + 30 + i * 60) * DEG;
      const x0 = CX + Math.cos(a0) * R_IN, y0 = CY + Math.sin(a0) * R_IN;
      const x1 = CX + Math.cos(a0) * R_OUT, y1 = CY + Math.sin(a0) * R_OUT;
      const x2 = CX + Math.cos(a1) * R_OUT, y2 = CY + Math.sin(a1) * R_OUT;
      const x3 = CX + Math.cos(a1) * R_IN, y3 = CY + Math.sin(a1) * R_IN;
      const d = `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${R_OUT} ${R_OUT} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L ${x3.toFixed(1)} ${y3.toFixed(1)} A ${R_IN} ${R_IN} 0 0 0 ${x0.toFixed(1)} ${y0.toFixed(1)} Z`;
      return `<path class="rw-slice" data-ridx="${i}" d="${d}"></path>`;
    }).join('');
    const labelsHtml = RADIO_COMMANDS.map((cmd, i) => {
      const ang = (-90 + i * 60) * DEG;
      const r = 92;
      const lx = CX + Math.cos(ang) * r;
      const ly = CY + Math.sin(ang) * r;
      return `<button type="button" class="rw-item" data-ridx="${i}" style="left:${lx.toFixed(1)}px;top:${ly.toFixed(1)}px"><kbd>${cmd.key}</kbd><span>${esc(cmd.label)}</span></button>`;
    }).join('');
    E.radioWheel.innerHTML =
      `<div class="rw-wrap">` +
      `<svg class="rw-svg" viewBox="0 0 300 300" aria-hidden="true">${slicesSvg}<circle cx="${CX}" cy="${CY}" r="${R_IN - 4}" class="rw-center-ring"></circle></svg>` +
      `${labelsHtml}` +
      `<div class="rw-center" id="rwCenter"><span>战术无线电</span><small>移动选择 · 1-6 直发</small></div>` +
      `</div>`;
  }

  function updateRadioHighlight() {
    if (!E.radioWheel) return;
    E.radioWheel.querySelectorAll('[data-ridx]').forEach((el) => {
      el.classList.toggle('on', Number(el.dataset.ridx) === radioSel);
    });
    const ctr = $('rwCenter');
    if (ctr) {
      const cmd = radioSel >= 0 ? RADIO_COMMANDS[radioSel] : null;
      ctr.innerHTML = cmd
        ? `<span>${esc(cmd.label)}</span><small>松开 / 点击发送</small>`
        : `<span>战术无线电</span><small>移动选择 · 1-6 直发</small>`;
    }
  }

  function triggerRadioCmd(g, idx) {
    const cmd = RADIO_COMMANDS[idx];
    if (!cmd) return;
    const targetGame = g || game;
    if (targetGame && typeof targetGame.sendRadio === 'function') {
      targetGame.sendRadio(cmd.id);
    } else if (targetGame && targetGame.player) {
      api.radioToast(targetGame.player.name, targetGame.player.team, cmd.label);
      if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.45 });
    }
  }

  function effectiveBuyPrice(P, md, id, st) {
    if (md.infiniteMoney) return 0;
    if (st && st.price != null) {
      if (id === 'helmet' && P.armor >= 100 && !P.helmet && st.price === 1000) return 350;
      return st.price;
    }
    const it = WEAPONS[id] || EQUIP[id];
    if (!it) return 0;
    if (id === 'helmet' && P.armor >= 100 && !P.helmet) return 350;
    return it.price || 0;
  }

  function buyItemStatus(P, md, id, st, effPrice) {
    const it = WEAPONS[id] || EQUIP[id];
    if (!it) return { reason: '不可用', kind: 'no' };
    if (it.team && it.team !== P.team && !(md.id === 'range' && WEAPONS[id])) {
      return { reason: '阵营专属', kind: 'team' };
    }
    if (WEAPONS[id] && WEAPONS[id].type === 'grenade') {
      const def = WEAPONS[id];
      const curN = (P.inv && P.inv.nades && P.inv.nades[id]) || 0;
      const tot = nadeOrder().reduce((acc, k) => acc + ((P.inv && P.inv.nades && P.inv.nades[k]) || 0), 0);
      if (curN >= (def.max || 1)) return { reason: `已满 (${curN}/${def.max || 1})`, kind: 'full' };
      if (tot >= 4) return { reason: '投掷上限 (4/4)', kind: 'full' };
      if (!md.infiniteMoney && P.money < effPrice) return { reason: '余额不足', kind: 'funds' };
      return { reason: curN > 0 ? `已持有 (${curN}/${def.max || 1})` : '', kind: 'ok' };
    }
    if (st.own) return { reason: '已装备', kind: 'own' };
    if (!st.ok) {
      if (!md.infiniteMoney && P.money < effPrice) return { reason: '余额不足', kind: 'funds' };
      return { reason: '不可购', kind: 'no' };
    }
    if (id === 'helmet' && P.armor >= 100 && !P.helmet) return { reason: '升级头盔', kind: 'upgrade' };
    return { reason: '', kind: 'ok' };
  }

  function buildLoadoutSummaryHtml(P, md) {
    const I = P.inv || {};
    const pills = [];
    pills.push(`<span class="bml-pill${I.primary ? ' has' : ''}">主武器：<b>${esc(I.primary ? I.primary.def.name : '无')}</b></span>`);
    pills.push(`<span class="bml-pill${I.secondary ? ' has' : ''}">副武器：<b>${esc(I.secondary ? I.secondary.def.name : '无')}</b></span>`);
    const armText = P.armor > 0 ? `${P.helmet ? '头甲' : '防弹衣'} ${Math.ceil(P.armor)}` : '无护甲';
    pills.push(`<span class="bml-pill${P.armor > 0 ? ' has' : ''}">护甲：<b>${armText}</b></span>`);
    if (I.zeus) pills.push(`<span class="bml-pill has"><b>Zeus x27</b></span>`);
    if (P.team === 'CT') pills.push(`<span class="bml-pill${I.defuser ? ' has' : ''}">拆弹器：<b>${I.defuser ? '已配备' : '无'}</b></span>`);
    const nades = nadeOrder()
      .filter((k) => I.nades && I.nades[k] > 0 && WEAPONS[k])
      .map((k) => WEAPONS[k].short + (I.nades[k] > 1 ? '×' + I.nades[k] : ''));
    pills.push(`<span class="bml-pill${nades.length ? ' has' : ''}">投掷物：<b>${nades.length ? esc(nades.join(' ')) : '无'}</b></span>`);
    const refundHint = (typeof game !== 'undefined' && game && typeof game.refund === 'function' && md && md.phase === 'freeze')
      ? '<span class="bml-tip">冻结期右键已购项可原价退款</span>'
      : '';
    return `<div class="bm-loadout">${pills.join('')}${refundHint}</div>`;
  }

  const api = {
    init() {
      for (const id of [
        'hud', 'crosshair', 'scope', 'scopeCanvas', 'scopeZoom', 'hitmarker', 'dmgdir',
        'reloadBar', 'nadeThrowPill', 'contextPrompt', 'pickupToast', 'spawnProtBadge',
        'radar', 'radarLabel', 'money', 'buyhint', 'topbar', 'aliveCT', 'aliveT', 'scoreCT', 'scoreT',
        'timer', 'bombIcon', 'bombRingWrap', 'bombRingArc', 'bombRingCrit', 'arBar', 'killfeed', 'radioFeed',
        'rangePanel', 'sprayCanvas', 'rpAcc', 'rpChallenge', 'rpBadges', 'rpCounterStrafe', 'rpCsStats', 'rpCsLog', 'btnCsToggle', 'btnCsReset',
        'rpNadeBookmarks', 'rpNadeBmList', 'btnNbSave',
        'rpWeaponsV9', 'rpWeaponsV9List', 'btnW01Compare',
        'w01CompareModal', 'w01CompareBody', 'btnW01CmpClose', 'btnW01Equip', 'btnW01ToggleBuy',
        'retakeTrainBar', 'rtbMeta', 'rtbOutcome', 'btnRtRetry', 'btnRtRerand', 'btnRtOpenEditor',
        'nadePipWrap', 'nadePipTitle', 'nadePipBounces', 'nadePipViewport', 'nadePipDelta', 'btnNpClose', 'btnNpReplay',
        'replayTimelineModal', 'rtVisBadge', 'rtRoundSelect', 'btnRtClose', 'rtRadarCanvas', 'btnRtPrevKf', 'btnRtPlay', 'btnRtNextKf', 'rtScrub', 'rtTimeLabel', 'rtEventList', 'rtUtilSummary',
        'center', 'subcenter', 'hpbox', 'hp', 'armor', 'hpbar', 'armorbar', 'armorIco',
        'weaponbar', 'v9WeaponBadge', 'fireMode', 'wname', 'mag', 'reserve',
        'progress', 'progressLabel', 'progressBar', 'netgraph',
        'bottomCenterStack', 'dmgSummary', 'deathinfo', 'spectate',
        'scoreboard', 'buymenu', 'vcursor', 'tags', 'radioWheel', 'postMatchBar',
        'parkourHud', 'modeV9Hud', 'lowGravZoneBadge', 'iwannaDeath', 'iwannaToast', 'zombieHud', 'killcamHud', 'mvpOverlay', 'medalBanner', 'testFireBanner', 'knifeBar',
        'netDiagPill', 'timeoutBanner', 'chatOverlay', 'chatFeed', 'chatBar', 'chatScopeBtn', 'chatInput', 'chatSendBtn',
        'matchLoadingOverlay', 'mlMapVisual', 'mlMapImg', 'mlMapFallback', 'mlMapTitle', 'mlMapEn', 'mlMapDesc', 'mlModeBadge',
        'mlRosterCT', 'mlRosterT', 'mlPersonalCard', 'mlMinimapCanvas', 'mlMinimapLegend', 'mlTipText',
      ]) E[id] = $(id);
      E.tctx = E.tags.getContext('2d');
      E.rctx = E.radar.getContext('2d');
      E.cctx = E.crosshair.getContext('2d');
      E.scctx = E.scopeCanvas ? E.scopeCanvas.getContext('2d') : null;
      E.sctx = E.sprayCanvas ? E.sprayCanvas.getContext('2d') : null;
      E.rtlctx = E.rtRadarCanvas ? E.rtRadarCanvas.getContext('2d') : null;

      buildRadioWheelDom();

      // 购买菜单点击与右键退款/关闭
      E.buymenu.addEventListener('click', (e) => {
        if (!buyOpen || !game || Input.locked) return;
        const closeBtn = e.target && e.target.closest && e.target.closest('[data-buy-close]');
        if (closeBtn || !(e.target && e.target.closest && e.target.closest('.bm'))) {
          api.closeBuy();
          Sound.play('ui_click', { vol: 0.35 });
          recoverLockAfterBuy();
          return;
        }
        const qb = e.target && e.target.closest && e.target.closest('[data-qbuy]');
        if (qb) {
          if (qb.dataset.qbuy === 'f1') game.quickBuy(game.player, true);
          else if (qb.dataset.qbuy === 'f2') game.rebuyLast(game.player, true);
          return;
        }
        const it = e.target && e.target.closest && e.target.closest('[data-buy]');
        if (it) game.buy(game.player, it.dataset.buy, true);
      });

      E.buymenu.addEventListener('pointerover', (e) => {
        if (!buyOpen || !game) return;
        const it = e.target && e.target.closest && e.target.closest('[data-buy]');
        const nextId = it ? (it.dataset.buy || '') : '';
        if (nextId !== buyHoverId) {
          buyHoverId = nextId;
          api.updateBuyEconomyPanel(game);
        }
      });

      E.buymenu.addEventListener('mousedown', (e) => {
        if (!buyOpen || !game || Input.locked) return;
        if (e.button === 2) {
          e.preventDefault();
          const it = e.target && e.target.closest && e.target.closest('[data-buy]');
          if (it && typeof game.refund === 'function') {
            const refunded = game.refund(it.dataset.buy);
            if (refunded) {
              Sound.play('ui_buy', { vol: 0.45 });
              api.moneyFlash();
              buySig = '';
              api.renderBuy(game);
              return;
            }
          }
          api.closeBuy();
          Sound.play('ui_click', { vol: 0.35 });
          recoverLockAfterBuy();
        }
      });

      // 无线电轮盘点击交互（非锁定模式）
      if (E.radioWheel) {
        E.radioWheel.addEventListener('pointermove', (e) => {
          if (!radioOpen || Input.locked) return;
          api.radioPoint(e.clientX, e.clientY);
        });
        E.radioWheel.addEventListener('click', (e) => {
          if (!radioOpen || Input.locked) return;
          const btn = e.target && e.target.closest && e.target.closest('[data-ridx]');
          if (btn) {
            radioSel = Number(btn.dataset.ridx);
            api.closeRadio(true);
          } else {
            api.closeRadio(false);
          }
        });
      }

      // 赛后交互式结算条与 3D MVP 覆盖层事件委托
      const handlePostAction = (e) => {
        const voteBtn = e.target && e.target.closest && e.target.closest('[data-vote-map]');
        if (voteBtn) {
          const mapId = voteBtn.dataset.voteMap;
          if (mapId) {
            if (mapVoteState) mapVoteState.myVote = mapId;
            if (typeof Lobby !== 'undefined' && typeof Lobby.castMapVote === 'function') {
              Lobby.castMapVote(mapId);
            }
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
            postMatchSig = '';
            mvpSig = '';
            if (game) {
              api.updatePostMatch(game);
              api.updateV5Modules(game);
            }
          }
          return;
        }
        const act = e.target && e.target.closest && e.target.closest('[data-pm-act]');
        if (!act) return;
        const kind = act.dataset.pmAct;
        Sound.play('ui_click', { vol: 0.45 });
        if (kind === 'rematch') {
          const votedWinner = mapVoteState && mapVoteState.winner ? mapVoteState.winner : undefined;
          if (game && game.net && typeof Lobby !== 'undefined' && Lobby.role === 'host' && typeof Lobby.hostRematch === 'function') {
            Lobby.hostRematch(votedWinner);
          } else if (game && typeof game.rematch === 'function') {
            game.rematch();
          } else if (game && game.net && typeof Lobby !== 'undefined' && Lobby.role === 'host') {
            Lobby.hostStart();
          } else if (typeof Engine !== 'undefined') {
            Engine.startGameFromUserGesture ? Engine.startGameFromUserGesture() : Engine.startGame();
          }
        } else if (kind === 'menu') {
          if (typeof Engine !== 'undefined') Engine.quitToMenu(false);
        } else if (kind === 'hold') {
          postMatchHold = !postMatchHold;
          postMatchSig = '';
          if (game) api.updatePostMatch(game);
        } else if (kind === 'replay-timeline') {
          if (game) api.openReplayTimeline(game);
        } else if (kind === 'skip-music') {
          if (typeof Sound !== 'undefined' && typeof Sound.skipMvpMusic === 'function') Sound.skipMvpMusic();
          mvpSig = '';
          if (game) api.updateV5Modules(game);
        } else if (kind === 'mute-music') {
          const cur = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.mvpMusicMute);
          const next = !cur;
          if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.setMvpMusicMuted === 'function') {
            AchievementsV9.setMvpMusicMuted(next);
          } else if (typeof Settings !== 'undefined' && Settings.data) {
            Settings.data.mvpMusicMute = next;
            Settings.save();
          }
          if (next && typeof Sound !== 'undefined' && typeof Sound.skipMvpMusic === 'function') Sound.skipMvpMusic();
          mvpSig = '';
          if (game) api.updateV5Modules(game);
        }
      };
      if (E.postMatchBar) E.postMatchBar.addEventListener('click', handlePostAction);
      if (E.mvpOverlay) E.mvpOverlay.addEventListener('click', handlePostAction);

      // T01 回防训练局内快捷栏交互
      if (E.retakeTrainBar) {
        E.retakeTrainBar.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-rt-act]');
          if (!btn) return;
          const act = btn.dataset.rtAct;
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          if (act === 'retry') {
            if (game && typeof game.retryRetakeSame === 'function') game.retryRetakeSame();
            else if (typeof RetakeEditor !== 'undefined' && typeof RetakeEditor.retrySame === 'function') RetakeEditor.retrySame(game);
          } else if (act === 'rerand') {
            if (game && typeof game.rerandomizeRetake === 'function') game.rerandomizeRetake();
            else if (typeof RetakeEditor !== 'undefined' && typeof RetakeEditor.rerandomize === 'function') RetakeEditor.rerandomize(game);
          } else if (act === 'editor') {
            if (typeof Engine !== 'undefined' && typeof Engine.openRetakeEditor === 'function') Engine.openRetakeEditor();
          }
        });
      }

      // T04 靶场投掷书签交互
      if (E.rpNadeBookmarks) {
        E.rpNadeBookmarks.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-nb-act]');
          if (!btn || typeof NadeTrainer === 'undefined') return;
          const act = btn.dataset.nbAct;
          const id = btn.dataset.nbId || '';
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          if (act === 'save' && game && typeof NadeTrainer.captureFromPlayer === 'function') {
            const bm = NadeTrainer.captureFromPlayer(game);
            if (bm) api.center('已保存投掷书签', '', 1.3, bm.name || '新点位');
            nadeBmSig = '';
          } else if (act === 'apply' && id && game) {
            const res = typeof game.applyNadeBookmark === 'function'
              ? game.applyNadeBookmark(id)
              : (typeof NadeTrainer.applyBookmark === 'function' ? NadeTrainer.applyBookmark(id, game.player, game) : null);
            if (res && res.ok) {
              api.center('已复位至投掷书签', '', 1.2, res.needsRecalibration ? '⚠ 地图版本已变更，建议重校点位' : (res.bookmark && res.bookmark.name) || '');
            }
          } else if (act === 'rename' && id && typeof NadeTrainer.renameBookmark === 'function') {
            const cur = NadeTrainer.getBookmark ? NadeTrainer.getBookmark(id) : null;
            const nextName = typeof window !== 'undefined' && typeof window.prompt === 'function'
              ? window.prompt('输入新书签名称', (cur && cur.name) || '')
              : null;
            if (nextName && nextName.trim()) {
              NadeTrainer.renameBookmark(id, nextName.trim());
              nadeBmSig = '';
            }
          } else if (act === 'del' && id && typeof NadeTrainer.deleteBookmark === 'function') {
            NadeTrainer.deleteBookmark(id);
            nadeBmSig = '';
          }
        });
      }

      // T05 投掷跟随小窗 PiP 交互
      if (E.nadePipWrap) {
        E.nadePipWrap.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-np-act]');
          if (!btn || typeof NadeTrainer === 'undefined') return;
          const act = btn.dataset.npAct;
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.35 });
          if (act === 'close' && typeof NadeTrainer.dismissFollowCam === 'function') {
            NadeTrainer.dismissFollowCam();
          } else if (act === 'replay' && typeof NadeTrainer.replayLastLanding === 'function') {
            NadeTrainer.replayLastLanding(game);
          }
        });
      }

      // R01 回合雷达时间轴弹窗交互
      if (E.replayTimelineModal) {
        if (E.btnRtClose) E.btnRtClose.addEventListener('click', () => api.closeReplayTimeline());
        if (E.rtRoundSelect) {
          E.rtRoundSelect.addEventListener('change', () => {
            if (typeof RoundReplay !== 'undefined' && typeof RoundReplay.selectRound === 'function') {
              RoundReplay.selectRound(E.rtRoundSelect.value);
              api.renderReplayTimeline(game);
            }
          });
        }
        if (E.rtScrub) {
          E.rtScrub.addEventListener('input', () => {
            if (typeof RoundReplay !== 'undefined' && typeof RoundReplay.seek === 'function') {
              RoundReplay.seek(Number(E.rtScrub.value) || 0);
              api.renderReplayTimeline(game);
            }
          });
        }
        E.replayTimelineModal.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-rtl-act]');
          if (btn && typeof RoundReplay !== 'undefined') {
            const act = btn.dataset.rtlAct;
            const viewerOpts = {
              viewerTeam: (game && game.player && game.player.team) || 'CT',
              matchOver: !!(game && game.over),
            };
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.35 });
            if (act === 'play' && typeof RoundReplay.togglePlay === 'function') RoundReplay.togglePlay();
            else if (act === 'prev' && typeof RoundReplay.jumpKeyframe === 'function') RoundReplay.jumpKeyframe(-1, viewerOpts);
            else if (act === 'next' && typeof RoundReplay.jumpKeyframe === 'function') RoundReplay.jumpKeyframe(1, viewerOpts);
            api.renderReplayTimeline(game);
            return;
          }
          const evBtn = e.target && e.target.closest && e.target.closest('[data-rtl-seek]');
          if (evBtn && typeof RoundReplay !== 'undefined' && typeof RoundReplay.seek === 'function') {
            RoundReplay.seek(Number(evBtn.dataset.rtlSeek) || 0);
            api.renderReplayTimeline(game);
          }
        });
      }

      // 计分板交互（语音静音 / 申请战术暂停）
      if (E.scoreboard) {
        E.scoreboard.addEventListener('click', (e) => {
          const muteBtn = e.target && e.target.closest && e.target.closest('[data-voice-mute-pid]');
          if (muteBtn) {
            const pid = Number(muteBtn.dataset.voiceMutePid);
            if (pid > 0 && typeof VoiceChat !== 'undefined' && typeof VoiceChat.toggleMutePeer === 'function') {
              VoiceChat.toggleMutePeer(pid);
              scoreboardSig = '';
              if (game) api.scoreboard(true, game);
            }
            return;
          }
          const actBtn = e.target && e.target.closest && e.target.closest('[data-sb-act]');
          if (actBtn && actBtn.dataset.sbAct === 'replay-timeline' && game) {
            api.openReplayTimeline(game);
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
            return;
          }
          if (actBtn && actBtn.dataset.sbAct === 'retry-p2p') {
            if (typeof Lobby !== 'undefined' && typeof Lobby.retryP2P === 'function') Lobby.retryP2P();
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
            return;
          }
          if (actBtn && actBtn.dataset.sbAct === 'timeout' && game) {
            if (game.net && typeof Lobby !== 'undefined' && Lobby.role !== 'host' && typeof game.net.send === 'function') {
              game.net.send({ t: 'timeout_req' });
            } else if (typeof game.requestTimeout === 'function') {
              game.requestTimeout(game.player ? game.player.team : 'CT');
            } else if (game.net && typeof game.net.send === 'function') {
              game.net.send({ t: 'timeout_req' });
            }
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          }
        });
      }

      // 战术暂停横幅（房主提前结束暂停）
      if (E.timeoutBanner) {
        E.timeoutBanner.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-to-act="cancel"]');
          if (btn && game && typeof game.cancelTimeout === 'function') {
            game.cancelTimeout();
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          }
        });
      }

      // 局内聊天栏交互
      if (E.chatFeed) ensureChatPool();
      if (E.chatScopeBtn) {
        E.chatScopeBtn.addEventListener('click', () => {
          chatScope = chatScope === 'team' ? 'all' : 'team';
          syncChatScopeBtn();
          if (E.chatInput) E.chatInput.focus();
        });
      }
      if (E.chatSendBtn) {
        E.chatSendBtn.addEventListener('click', () => {
          if (E.chatInput) sendChatText(E.chatInput.value);
          api.closeChat(true);
        });
      }
      if (E.chatBar) {
        E.chatBar.addEventListener('click', (e) => {
          const chip = e.target && e.target.closest && e.target.closest('[data-chat-quick]');
          if (chip) {
            sendChatText(chip.dataset.chatQuick);
            api.closeChat(true);
          }
        });
      }
      if (E.chatInput) {
        E.chatInput.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            sendChatText(E.chatInput.value);
            api.closeChat(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            api.closeChat(true);
          } else if (e.key === 'Tab') {
            e.preventDefault();
            chatScope = chatScope === 'team' ? 'all' : 'team';
            syncChatScopeBtn();
          }
        });
        E.chatInput.addEventListener('keyup', (e) => e.stopPropagation());
      }

      // Killcam 回放条点击观看/跳过
      if (E.killcamHud) {
        E.killcamHud.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-kc-act]');
          if (!btn || typeof KillcamMVP === 'undefined') return;
          if (btn.dataset.kcAct === 'play') KillcamMVP.startKillcam();
          else if (btn.dataset.kcAct === 'skip') KillcamMVP.stopKillcam();
        });
      }

      // 靶场 T02 急停十枪训练面板按钮点击
      if (E.rangePanel) {
        E.rangePanel.addEventListener('click', (e) => {
          const btn = e.target && e.target.closest && e.target.closest('[data-cs-act]');
          if (!btn || typeof CounterStrafeDrill === 'undefined') return;
          const act = btn.dataset.csAct;
          if (act === 'reset') {
            if (typeof CounterStrafeDrill.reset === 'function') CounterStrafeDrill.reset();
          } else if (act === 'toggle') {
            if (typeof CounterStrafeDrill.isActive === 'function' && CounterStrafeDrill.isActive()) {
              if (typeof CounterStrafeDrill.stop === 'function') CounterStrafeDrill.stop();
            } else if (typeof CounterStrafeDrill.start === 'function') {
              CounterStrafeDrill.start({
                modeId: (game && game.mode && game.mode.id) || 'range',
                weapon: game && game.player && game.player.weapon && game.player.weapon.def,
                nowMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
              });
            }
          }
          if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
          csDrillSig = '';
          if (game) api.updateRangePanel(game);
        });
      }

      // Batch 5 靶场 W01–W08 快捷试装与 W01 定量对比弹窗交互
      if (E.rpWeaponsV9) {
        E.rpWeaponsV9.addEventListener('click', (e) => {
          const cmpBtn = e.target && e.target.closest && e.target.closest('[data-v9-act="compare-w01"]');
          if (cmpBtn) {
            api.openW01CompareModal();
            if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
            return;
          }
          const eqBtn = e.target && e.target.closest && e.target.closest('[data-v9-equip]');
          if (eqBtn && game && game.mode && typeof game.mode.equipCandidateWeapon === 'function') {
            game.mode.equipCandidateWeapon(eqBtn.dataset.v9Equip);
            rangeV9Sig = '';
            api.updateRangePanel(game);
          }
        });
      }
      if (E.w01CompareModal) {
        if (E.btnW01CmpClose) E.btnW01CmpClose.addEventListener('click', () => api.closeW01CompareModal());
        if (E.btnW01Equip) {
          E.btnW01Equip.addEventListener('click', () => {
            if (game && game.mode && typeof game.mode.equipCandidateWeapon === 'function') {
              game.mode.equipCandidateWeapon('mk14_dmr');
            }
            api.closeW01CompareModal();
          });
        }
        if (E.btnW01ToggleBuy) {
          E.btnW01ToggleBuy.addEventListener('click', () => {
            if (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.isRegularBuyEnabled === 'function' && typeof WeaponsV9.setRegularBuyEnabled === 'function') {
              const next = !WeaponsV9.isRegularBuyEnabled('mk14_dmr');
              WeaponsV9.setRegularBuyEnabled('mk14_dmr', next);
              api.renderW01CompareModal();
              if (typeof Sound !== 'undefined') Sound.play('ui_click', { vol: 0.4 });
            }
          });
        }
      }
      // M05 捉迷藏 HUD 伪装与锁定点击
      if (E.modeV9Hud) {
        E.modeV9Hud.addEventListener('click', (e) => {
          if (!game) return;
          const pBtn = e.target && e.target.closest && e.target.closest('[data-ph-prop]');
          if (pBtn && typeof game.prophuntDisguise === 'function') {
            game.prophuntDisguise(game.player, pBtn.dataset.phProp);
            modeV9Sig = '';
            return;
          }
          const lBtn = e.target && e.target.closest && e.target.closest('[data-ph-lock]');
          if (lBtn && typeof game.prophuntToggleLock === 'function') {
            game.prophuntToggleLock(game.player);
            modeV9Sig = '';
          }
        });
      }

      // 可选安全挂钩：性能诊断与双摇杆触屏 HUD（由外部模块按需启用）
      if (typeof PerfDiag !== 'undefined' && typeof PerfDiag.init === 'function') {
        try { PerfDiag.init(E.hud || document.body); } catch (_) { /* ignore */ }
      }
      if (typeof TouchHud !== 'undefined' && typeof TouchHud.init === 'function') {
        try {
          TouchHud.init({
            onMove(nx, ny) {
              if (typeof Input !== 'undefined') Input.touchMove = { x: Number(nx) || 0, y: Number(ny) || 0 };
            },
            onLook(dx, dy) {
              if (typeof Input !== 'undefined') {
                Input.dx = (Input.dx || 0) + (Number(dx) || 0);
                Input.dy = (Input.dy || 0) + (Number(dy) || 0);
              }
            },
            onAction(action, pressed) {
              if (typeof Input !== 'undefined' && Input.touchActions) {
                Input.touchActions[action] = !!pressed;
              }
            },
            onSwitch() {
              if (typeof Input !== 'undefined') Input.touchSwitch = true;
            },
            onPause() {
              if (typeof Engine !== 'undefined' && typeof Engine.pause === 'function') Engine.pause();
            },
          });
          if (typeof TouchHud.setVisible === 'function') TouchHud.setVisible(false);
        } catch (_) { /* ignore */ }
      }
    },

    syncTouchHud() {
      if (typeof TouchHud === 'undefined' || typeof TouchHud.setVisible !== 'function') return;
      try {
        const blocked = !game || !!game.over || buyOpen || radioOpen || chatOpen || postMatchShown ||
          (typeof Engine !== 'undefined' && (Engine.paused || (Engine.armory && Engine.armory.open)));
        const isTouch = typeof TouchHud.isTouchDevice === 'function' ? TouchHud.isTouchDevice() : false;
        TouchHud.setVisible(!blocked && isTouch && !document.pointerLockElement);
      } catch (_) { /* ignore */ }
    },

    bind(g) {
      game = g;
      feed.length = 0;
      dmgArcs.length = 0;
      radarDeaths.length = 0;
      radioToasts.length = 0;
      tagAimEnemy = null; tagRayT = 0;
      batchHit = false; batchHs = false; batchKill = false; batchSnd = null; batchQueued = false;
      postMatchShown = false; postMatchHold = false; postMatchSig = '';
      lastPrompt = '';
      pickupToastT = 0; pickupToastLastId = ''; seenPickupIds.clear();
      radioStatusMap.clear();
      radarElevState.clear();
      buyHoverId = ''; csDrillSig = '';
      clearV8Dogtags();
      v8SeenKills.clear();
      v8SeenAchs.clear();
      v8KitRevealState = null;
      v8KitRevealSig = '';
      v8KitLiveT = 0;
      v8PrevArmor = null;
      v8ArmorBreakFlash = 0;
      v8DefuseWasActive = false;
      v8DefuseLastFuse = null;
      if (v8KitRevealEl) v8KitRevealEl.classList.add('hidden');
      if (E.contextPrompt) E.contextPrompt._ctxRefs = null;
      if (E.hpbox) E.hpbox.classList.remove('armor-break-flash');
      if (E.killfeed) E.killfeed.innerHTML = '';
      if (E.dmgdir) E.dmgdir.innerHTML = '';
      if (E.radioFeed) E.radioFeed.innerHTML = '';
      centerT = 0; hitT = 0;
      if (E.center) { E.center.textContent = ''; E.center.className = ''; E.center.style.opacity = 0; }
      if (E.subcenter) { E.subcenter.textContent = ''; E.subcenter.style.opacity = 0; }
      if (E.hitmarker) E.hitmarker.style.opacity = 0;
      for (const k in cache) delete cache[k];
      crossKey = ''; buySig = ''; spraySig = '';
      parkourSig = ''; iwannaDeathSig = ''; iwannaToastSig = ''; zombieSig = ''; killcamSig = ''; mvpSig = ''; medalSig = ''; testFireSig = ''; knifeBarSig = '';
      netDiagLastTs = 0; netDiagSig = ''; timeoutSig = ''; scoreboardSig = '';
      modeV9Sig = ''; rangeV9Sig = ''; w01CompareOpen = false;
      mapVoteState = null;
      chatItems.length = 0; chatSig = '';
      renderChatPool();
      if (E.hud) {
        E.hud.classList.remove('mode-range', 'mode-ffa', 'mode-parkour', 'mode-zombie', 'mode-testfire');
      }
      if (E.topbar) E.topbar.classList.remove('range-live');
      scopeViewer = null; scopeRangeT = 0;
      showingFFA = null; aliveStates.length = 0;
      document.body.classList.remove('match-over');
      for (const id of [
        'arBar', 'dmgSummary', 'rangePanel', 'fireMode', 'v9WeaponBadge', 'scope',
        'deathinfo', 'spectate', 'progress', 'reloadBar', 'nadeThrowPill', 'contextPrompt', 'pickupToast', 'bombRingWrap',
        'spawnProtBadge', 'postMatchBar', 'scoreboard', 'parkourHud', 'modeV9Hud', 'lowGravZoneBadge', 'w01CompareModal', 'iwannaDeath', 'iwannaToast', 'zombieHud', 'killcamHud',
        'mvpOverlay', 'medalBanner', 'testFireBanner', 'knifeBar', 'netDiagPill', 'timeoutBanner',
      ]) {
        show(id, false);
      }
      api.closeBuy();
      api.closeRadio(false);
      api.closeChat(false);
      api.syncTouchHud();
    },

    get buyOpen() { return buyOpen; },
    get radioOpen() { return radioOpen; },
    get postMatchHold() { return postMatchHold; },
    get isChatOpen() { return chatOpen; },

    openChat(scope) {
      if (buyOpen) api.closeBuy();
      if (radioOpen) api.closeRadio(false);
      chatOpen = true;
      chatScope = scope === 'team' ? 'team' : 'all';
      syncChatScopeBtn();
      show('chatBar', true);
      renderChatPool();
      if (typeof Input !== 'undefined' && Input.locked && typeof document !== 'undefined' && document.exitPointerLock) {
        try { document.exitPointerLock(); } catch (_) { /* ignore */ }
      }
      if (E.chatInput) {
        E.chatInput.value = '';
        setTimeout(() => { if (chatOpen && E.chatInput) E.chatInput.focus(); }, 0);
      }
      api.syncTouchHud();
    },
    closeChat(relock = true) {
      const wasOpen = chatOpen;
      chatOpen = false;
      show('chatBar', false);
      if (E.chatInput) {
        E.chatInput.value = '';
        try { E.chatInput.blur(); } catch (_) { /* ignore */ }
      }
      renderChatPool();
      api.syncTouchHud();
      if (wasOpen && relock) recoverLockAfterBuy();
    },
    addChat(msg) {
      if (!msg || typeof msg !== 'object') return;
      const cleanText = String(msg.text == null ? '' : msg.text).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160);
      if (!cleanText) return;
      chatItems.push({
        from: Number(msg.from) || 0,
        name: String(msg.name || '玩家').slice(0, 24),
        role: msg.role === 'spec' ? 'spec' : (msg.role === 'host' ? 'host' : 'guest'),
        scope: msg.scope === 'team' ? 'team' : 'all',
        team: msg.team === 'CT' || msg.team === 'T' ? msg.team : '',
        text: cleanText,
        ts: Number(msg.ts) || Date.now(),
        t: 11.0,
      });
      while (chatItems.length > CHAT_MAX_NODES) chatItems.shift();
      renderChatPool();
    },
    updateMapVote(payload) {
      if (!payload || !Array.isArray(payload.candidates)) {
        mapVoteState = null;
      } else {
        const prevMine = mapVoteState && mapVoteState.myVote ? mapVoteState.myVote : '';
        mapVoteState = {
          candidates: payload.candidates.slice(0, 3),
          counts: payload.counts && typeof payload.counts === 'object' ? Object.assign({}, payload.counts) : {},
          winner: payload.winner || '',
          endsAt: Number(payload.endsAt) || 0,
          myVote: payload.myVote != null ? String(payload.myVote) : prevMine,
        };
      }
      postMatchSig = '';
      mvpSig = '';
      if (game && game.over) {
        api.updatePostMatch(game);
        api.updateV5Modules(game);
      }
    },

    drawCrosshair(extra, hide, offX = 0, offY = 0) {
      const S = Settings.data;
      const key = hide ? 'hidden' : [devicePixelRatio, S.crossSize, S.crossGap, S.crossThick, S.crossColor, S.crossDot, S.crossOutline, Math.round(extra * 2), hide].join('|');
      const ox = Math.round(offX), oy = Math.round(offY);
      if (cache.cxOff !== ox || cache.cyOff !== oy) {
        cache.cxOff = ox; cache.cyOff = oy;
        E.crosshair.style.transform = `translate(calc(-50% + ${ox}px), calc(-50% + ${oy}px))`;
      }
      if (key === crossKey) return;
      crossKey = key;
      const c = E.crosshair, g = E.cctx, dpr = Math.min(2, devicePixelRatio || 1);
      const size = S.crossSize, th = S.crossThick;
      // 保留 crossGap 负值（-2..20 不再强制截断为 0）
      const gap = (Number(S.crossGap) || 0) + extra;
      const R = Math.ceil(Math.max(0, gap) + size + 6);
      c.width = c.height = Math.ceil(R * 2 * dpr);
      c.style.width = c.style.height = R * 2 + 'px';
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, R * 2, R * 2);
      if (hide) return;
      const cx = R, cy = R, h = th / 2;
      const rects = [];
      if (size > 0) {
        rects.push(
          [cx - h, cy - gap - size, th, size],
          [cx - h, cy + gap, th, size],
          [cx - gap - size, cy - h, size, th],
          [cx + gap, cy - h, size, th]
        );
      }
      if (S.crossDot) rects.push([cx - h, cy - h, th, th]);
      if (S.crossOutline) {
        g.fillStyle = 'rgba(0,0,0,0.85)';
        for (const r of rects) g.fillRect(r[0] - 1, r[1] - 1, r[2] + 2, r[3] + 2);
      }
      g.fillStyle = S.crossColor;
      for (const r of rects) g.fillRect(r[0], r[1], r[2], r[3]);
    },

    // 双环金+红爆头击杀命中标记
    hitmarker(kill, hs) {
      if (!Settings.data.hitmarker || !E.hitmarker) return;
      E.hitmarker.classList.remove('pop', 'kill', 'hs');
      void E.hitmarker.offsetWidth;
      if (kill) E.hitmarker.classList.add('kill');
      if (hs) E.hitmarker.classList.add('hs');
      E.hitmarker.classList.add('pop');
      E.hitmarker.style.opacity = 1;
      hitT = kill ? (hs ? 0.42 : 0.36) : hs ? 0.25 : 0.17;
    },

    // 单 tick 合并霰弹多弹丸命中，避免 8 次同步 reflow 与 8 声叠加混音
    batchHitmarker(hs, kill, onSound) {
      batchHit = true;
      if (hs) batchHs = true;
      if (kill) batchKill = true;
      if (typeof onSound === 'function' && (!batchSnd || kill || hs)) batchSnd = onSound;
      if (!batchQueued) {
        batchQueued = true;
        queueMicrotask(() => api.flushHitmarker());
      }
    },
    flushHitmarker() {
      batchQueued = false;
      if (!batchHit) return;
      const hs = batchHs, kill = batchKill, snd = batchSnd;
      batchHit = false; batchHs = false; batchKill = false; batchSnd = null;
      api.hitmarker(kill, hs);
      if (snd) { try { snd(hs, kill); } catch (e) { /* ignore */ } }
    },

    // 动态世界角受击方向弧：同时兼容旧相对角 damageFrom(relRad) 与新世界角 damageFrom(worldYaw, true) / damageFromWorld(worldYaw)
    damageFrom(angleRad, isWorldYaw) {
      if (!E.dmgdir) return;
      const view = game ? (game.viewTarget || game.player) : null;
      const curYaw = view ? (view.yaw || 0) : 0;
      let worldYaw;
      if (angleRad && typeof angleRad === 'object' && angleRad.worldYaw != null) {
        worldYaw = angleRad.worldYaw;
      } else if (isWorldYaw) {
        worldYaw = Number(angleRad) || 0;
      } else {
        // 旧式调用传入的是 -wrapAngle(worldYaw - curYaw)，反解出攻击者世界方位角以便逐帧随镜头旋转
        worldYaw = wrapAngle(curYaw - (Number(angleRad) || 0));
      }
      const d = document.createElement('div');
      const isBreak = !!(angleRad && typeof angleRad === 'object' && angleRad.armorBreak);
      d.className = isBreak ? 'arc armor-break' : 'arc';
      const rel = -wrapAngle(worldYaw - curYaw);
      d.style.transform = `rotate(${rel.toFixed(4)}rad)`;
      E.dmgdir.appendChild(d);
      dmgArcs.push({ el: d, worldYaw, t: 1.0, maxT: 1.0 });
      while (dmgArcs.length > 6) {
        const old = dmgArcs.shift();
        if (old && old.el) old.el.remove();
      }
    },
    damageFromWorld(worldYaw) { api.damageFrom(worldYaw, true); },

    formatContextPrompt(target, opts = {}) {
      if (!target || typeof target !== 'object') return { text: '', kind: '', emptyMag: false, state: '', parts: null };
      const isTouch = !!opts.isTouch;
      const keyTxt = isTouch ? '点击 [交互]' : `[${opts.useKeyLabel || 'E'}]`;
      if (target.kind === 'gun') {
        const name = (target.wid && typeof WEAPONS !== 'undefined' && WEAPONS[target.wid] && WEAPONS[target.wid].name)
          || target.name || target.wid || '武器';
        const hasMag = target.ammoKnown !== false && Number.isFinite(Number(target.mag));
        const hasRes = target.ammoKnown !== false && Number.isFinite(Number(target.reserve));
        if (!hasMag) {
          return {
            kind: 'gun', emptyMag: false, state: 'unknown',
            text: `${keyTxt} 交换 ${name}`,
            parts: { key: keyTxt, verb: ` 交换 ${name}`, empty: false, ammo: '', eta: '', etaCls: '' },
          };
        }
        const mag = Math.max(0, Math.floor(Number(target.mag)));
        const res = hasRes ? Math.max(0, Math.floor(Number(target.reserve))) : null;
        if (mag === 0) {
          const tail = res != null ? ` / ${res}` : '';
          return {
            kind: 'gun', emptyMag: true, state: 'empty',
            text: `${keyTxt} 交换 ${name} · 空匣${tail}`,
            parts: { key: keyTxt, verb: ` 交换 ${name} · `, empty: true, ammo: tail, eta: '', etaCls: '' },
          };
        }
        const ammoStr = res != null ? ` · ${mag} / ${res}` : ` · ${mag}`;
        return {
          kind: 'gun', emptyMag: false, state: 'ok',
          text: `${keyTxt} 交换 ${name}${ammoStr}`,
          parts: { key: keyTxt, verb: ` 交换 ${name}`, empty: false, ammo: ammoStr, eta: '', etaCls: '' },
        };
      }
      if (target.kind === 'defuse') {
        const fuse = Number(target.fuseSec);
        const req = Number(target.requiredSec);
        const prog = Math.max(0, Number(target.progressSec) || 0);
        const valid = Number.isFinite(fuse) && Number.isFinite(req);
        const verb = target.holding ? ' 正在拆除 C4' : ' 拆除 C4';
        if (!valid) {
          return {
            kind: 'defuse', emptyMag: false, state: 'safe',
            text: `${keyTxt}${verb}`,
            parts: { key: target.holding ? '' : keyTxt, verb, empty: false, ammo: '', eta: '', etaCls: '' },
          };
        }
        const remReq = Math.max(0, req - prog);
        const margin = fuse - remReq;
        // 严格使用未舍入值决定正负与临界状态，接近 0 标为“临界”
        let state = 'safe';
        let eta = '';
        if (Math.abs(margin) < 0.20) {
          state = 'critical';
          eta = `临界 (${margin >= 0 ? '+' : '-'}${Math.abs(margin).toFixed(1)}s)`;
        } else if (margin >= 0.20) {
          state = 'safe';
          eta = `可拆 · 预计余 ${margin.toFixed(1)}s`;
        } else {
          state = 'fail';
          eta = `时间不足 · 差 ${Math.abs(margin).toFixed(1)}s`;
        }
        return {
          kind: 'defuse', emptyMag: false, state, margin,
          text: `${target.holding ? '' : keyTxt}${verb} · ${eta}`.trim(),
          parts: { key: target.holding ? '' : keyTxt, verb, empty: false, ammo: '', eta, etaCls: state },
        };
      }
      if (target.kind === 'door') {
        const isOpen = !!target.isOpen;
        const rawLabel = typeof target.label === 'string' && target.label.trim()
          ? target.label.trim()
          : (isOpen ? '关闭门' : '打开门');
        const verb = ' ' + rawLabel;
        return {
          kind: 'door', emptyMag: false, state: isOpen ? 'open' : 'closed',
          text: `${keyTxt}${verb}`,
          parts: { key: keyTxt, verb, empty: false, ammo: '', eta: '', etaCls: '' },
        };
      }
      return { text: '', kind: '', emptyMag: false, state: '', parts: null };
    },

    setContextTarget(target, opts) {
      const info = api.formatContextPrompt(target, opts);
      const el = E.contextPrompt;
      if (!info.text) {
        if (typeof TouchHud !== 'undefined' && TouchHud.setUseContext) TouchHud.setUseContext(null);
        api.setPrompt('');
        return;
      }
      if (typeof TouchHud !== 'undefined' && TouchHud.setUseContext) {
        TouchHud.setUseContext(info);
      }
      if (!el || typeof document === 'undefined' || !el.appendChild) {
        api.setPrompt(info.text);
        return;
      }
      if (lastPrompt === info.text) return;
      lastPrompt = info.text;
      let refs = el._ctxRefs;
      if (!refs) {
        el.textContent = '';
        const k = document.createElement('span'); k.className = 'ctx-key';
        const v = document.createElement('span'); v.className = 'ctx-verb';
        const em = document.createElement('span'); em.className = 'ctx-empty hidden'; em.textContent = '空匣';
        const am = document.createElement('span'); am.className = 'ctx-ammo';
        const et = document.createElement('span'); et.className = 'ctx-eta hidden';
        el.appendChild(k); el.appendChild(v); el.appendChild(em); el.appendChild(am); el.appendChild(et);
        refs = el._ctxRefs = { k, v, em, am, et };
      }
      const p = info.parts;
      if (refs.k.textContent !== p.key) refs.k.textContent = p.key;
      if (refs.v.textContent !== p.verb) refs.v.textContent = p.verb;
      refs.em.className = p.empty ? 'ctx-empty' : 'ctx-empty hidden';
      if (refs.am.textContent !== p.ammo) refs.am.textContent = p.ammo;
      if (p.eta) {
        if (refs.et.textContent !== p.eta) refs.et.textContent = p.eta;
        refs.et.className = `ctx-eta ${p.etaCls}`;
      } else {
        refs.et.className = 'ctx-eta hidden';
      }
      show('contextPrompt', true);
    },

    setPrompt(text) {
      const s = text ? String(text) : '';
      if (s === lastPrompt) return;
      lastPrompt = s;
      if (E.contextPrompt && E.contextPrompt._ctxRefs) {
        E.contextPrompt._ctxRefs = null;
      }
      if (!s) {
        if (typeof TouchHud !== 'undefined' && TouchHud.setUseContext) TouchHud.setUseContext(null);
        show('contextPrompt', false);
      } else {
        setText('contextPrompt', s);
        show('contextPrompt', true);
      }
    },

    center(text, cls = '', dur = 3, sub = '') {
      E.center.className = cls; E.center.textContent = text; E.center.style.opacity = 1;
      E.subcenter.textContent = sub; E.subcenter.style.opacity = sub ? 1 : 0;
      centerT = dur;
    },

    // 兼容对象签名 killfeed({ killer, victim, weapon, hs, wallbang, wall, noscope, air, smoke, blind, assister, flashAssist, mine })
    // 以及旧位置参数 killfeed(killer, victim, weapon, hs, wall, flags)
    killfeed(o, victimArg, weaponArg, hsArg, wallArg, flagsArg) {
      let data;
      if (arguments.length === 1 && o && typeof o === 'object') {
        data = o;
      } else {
        const extra = (flagsArg && typeof flagsArg === 'object')
          ? flagsArg
          : (wallArg && typeof wallArg === 'object')
            ? wallArg
            : {};
        data = Object.assign({
          killer: typeof o === 'string' ? { name: o, team: '' } : o,
          victim: typeof victimArg === 'string' ? { name: victimArg, team: '' } : victimArg,
          weapon: weaponArg || '',
          hs: !!hsArg,
          wallbang: wallArg === true,
        }, extra);
      }
      const el = document.createElement('div');
      const k = data.killer || null;
      const v = data.victim || null;
      const a = data.assister || null;
      const myP = game ? game.player : null;
      const isMyKill = !!(k && (k.isPlayer || (myP && k === myP)));
      const isMyDeath = !!(v && (v.isPlayer || (myP && v === myP)));
      const isMyAssist = !!(a && (a.isPlayer || (myP && a === myP)));
      const isMine = isMyKill || isMyDeath || isMyAssist || !!data.mine;

      let cls = 'kf';
      if (isMyDeath) cls += ' my-death';
      else if (isMyKill) cls += ' my-kill';
      else if (isMyAssist) cls += ' my-assist';
      else if (data.mine) cls += ' mine';
      el.className = cls;

      const nm = (act) => {
        if (!act) return '';
        if (typeof act === 'string') return `<span>${esc(act)}</span>`;
        const tc = act.team === 'CT' ? 'cCT' : act.team === 'T' ? 'cT' : '';
        return `<span class="${tc}">${esc(act.name)}</span>`;
      };
      const killerHtml = k
        ? (a ? `${nm(k)}<span class="kf-plus">+</span>${data.flashAssist ? '<span class="kf-tag fl" title="闪光助攻">⚡</span>' : ''}${nm(a)}` : nm(k))
        : '';
      const badges = [];
      const mkKfTag = (clsName, key, labelTxt) =>
        `<span class="kf-tag ${clsName}" title="${esc(labelTxt)}"><i class="kf-ico">${getKillBadgeSvg(key)}</i>${esc(labelTxt)}</span>`;
      const isThrowingKnifeKill = !!(data.throwingKnife || data.killBadge === 'throwing_knife' || data.wid === 'throwing_knife');
      const isKnifeKill = !isThrowingKnifeKill && !!(data.knife || data.isMelee || data.knifeKill || (data.wid && typeof WEAPONS !== 'undefined' && WEAPONS[data.wid] && WEAPONS[data.wid].type === 'knife'));
      const isGrenadeKill = !!(data.grenade || data.isHE || data.grenadeKill || data.wid === 'he' || data.wid === 'molotov' || data.wid === 'inc');
      if (data.wallbang || data.wall) badges.push(mkKfTag('wb', 'wallbang', '穿墙'));
      if (data.smoke || data.throughSmoke) badges.push(mkKfTag('smk', 'throughSmoke', '穿烟'));
      if (data.blind || data.flashed || data.flashedKill) badges.push(mkKfTag('bld', 'flashedKill', '闪白'));
      if (data.noscope) badges.push(mkKfTag('ns', 'noscope', '盲狙'));
      if (data.air || data.jumpShot) badges.push(mkKfTag('air', 'jumpShot', '跳射'));
      if (isThrowingKnifeKill) {
        const tkMeta = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.getWeaponIcon === 'function') ? WeaponsV9.getWeaponIcon('throwing_knife') : null;
        const tkLbl = (tkMeta && tkMeta.killBadgeLabel) || '飞刀绝杀';
        const tkSvg = (tkMeta && tkMeta.svg) || getKillBadgeSvg('knifeKill');
        badges.push(`<span class="kf-tag tk" title="${esc(tkLbl)}"><i class="kf-ico">${tkSvg}</i>${esc(tkLbl)}</span>`);
      }
      if (isKnifeKill) badges.push(mkKfTag('knf', 'knifeKill', '刀杀'));
      if (isGrenadeKill) badges.push(mkKfTag('grd', 'grenadeKill', '手雷'));
      if (data.hs) badges.push(mkKfTag('hs', 'headshot', '爆头'));

      el.innerHTML = `${killerHtml}<span class="w">${esc(data.weapon || '')}</span>${badges.join('')}${nm(v)}`;
      E.killfeed.prepend(el);
      feed.unshift({ el, t: isMine ? 8.5 : 6.0, fading: false });
      while (feed.length > 6) {
        const dropped = feed.pop();
        if (dropped && dropped.el) dropped.el.remove();
      }
      // G07/R03 独立本地桥接：当本人完成击杀且不在观战/回放/训练中时同步弹出动态铭牌（合并多标签）
      if (isMyKill && canAwardPlayerInGame(game) && !(typeof Settings !== 'undefined' && Settings.data && Settings.data.v8Dogtags === false)) {
        const flags = [];
        if (data.hs) flags.push('headshot');
        if (data.wallbang || data.wall) flags.push('wallbang');
        if (data.smoke || data.throughSmoke) flags.push('throughSmoke');
        if (data.blind || data.flashed || data.flashedKill) flags.push('flashedKill');
        if (data.air || data.jumpShot) flags.push('jumpShot');
        if (data.noscope) flags.push('noscope');
        if (isKnifeKill) flags.push('knifeKill');
        if (isGrenadeKill) flags.push('grenadeKill');
        if (data.lastRound) flags.push('lastRound');
        else if (myP && myP.weapon && myP.weapon.def && myP.weapon.def.type !== 'knife' && myP.weapon.def.type !== 'grenade' && myP.weapon.def.type !== 'zeus' && myP.weapon.mag === 0) {
          flags.push('lastRound');
        }
        const rd = game && game.mode && Number.isFinite(game.mode.round) ? game.mode.round : 0;
        const mId = (game && (game.matchId || (game.net && game.net.roomCode))) || 'local';
        const vName = v ? (typeof v === 'string' ? v : (v.name || '')) : '';
        const evId = data.eventId || `kf_${mId}_${rd}_${vName}_${data.weapon || ''}_${Math.floor((game ? game.time : 0) * 2)}`;
        api.onKillConfirm({
          matchId: mId,
          round: rd,
          eventId: evId,
          killerId: myP ? (myP.pid || 'local') : 'local',
          victimId: v && typeof v === 'object' ? (v.pid || v.name || '') : vName,
          victimName: vName,
          wid: data.wid || data.weapon || '',
          flags,
        });
      }
    },

    onKillConfirm(ev) {
      if (!ev || ev.isReplay || ev.spectating || !canAwardPlayerInGame(game)) return false;
      if (typeof Settings !== 'undefined' && Settings.data && Settings.data.v8Dogtags === false) return false;
      const mId = ev.matchId || 'local';
      const rd = ev.round != null ? ev.round : 0;
      const sig = ev.eventId ? `${mId}:${rd}:${ev.eventId}` : `${mId}:${rd}:${ev.killerId || ''}:${ev.victimId || ev.victimName || ''}:${ev.wid || ''}:${(ev.flags || []).join(',')}`;
      if (v8SeenKills.has(sig)) return false;
      v8SeenKills.add(sig);
      pruneBoundedSet(v8SeenKills, 128);

      const flags = Array.isArray(ev.flags) ? ev.flags.map((f) => String(f).toLowerCase()) : [];
      const has = (k) => flags.includes(k);
      const hasSmoke = has('throughsmoke') || has('smoke');
      const hasBlind = has('flashedkill') || has('blind') || has('flashed');
      const hasJump = has('jumpshot') || has('air');
      const hasKnife = has('knifekill') || has('knife') || has('melee');
      const hasGrenade = has('grenadekill') || has('grenade') || has('he');
      const hasHs = has('headshot') || has('hs');
      const hasWb = has('wallbang') || has('penetration');
      const hasNs = has('noscope');
      const hasLast = has('lastround') || has('last_round') || has('last_bullet');

      let primaryKind = 'normal';
      let label = '击杀确认';
      let badge = '';
      let styleId = getActiveDogtagStyleId();

      if (typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.buildKillBadges === 'function') {
        const built = AchievementsV9.buildKillBadges({
          hs: hasHs, wallbang: hasWb, throughSmoke: hasSmoke, flashedKill: hasBlind,
          jumpShot: hasJump, noscope: hasNs, knifeKill: hasKnife, grenadeKill: hasGrenade,
          lastRound: hasLast, wid: ev.wid || '',
        });
        if (built) {
          if (built.primary && built.primary.key) {
            primaryKind = built.primary.key;
            label = built.mergedLabel || built.primary.label || label;
            badge = (built.badges && built.badges.length > 1)
              ? built.badges.map((b) => b.short || b.label).slice(0, 3).join('+')
              : (built.primary.short || '');
          }
          if (built.dogtagStyle) {
            styleId = typeof built.dogtagStyle === 'string'
              ? built.dogtagStyle
              : (built.dogtagStyle.id || styleId);
          }
        }
      } else {
        const parts = [];
        if (hasHs) { if (primaryKind === 'normal') primaryKind = 'headshot'; parts.push(['爆头', 'HS']); }
        if (hasNs) { if (primaryKind === 'normal') primaryKind = 'noscope'; parts.push(['盲狙', 'NS']); }
        if (hasJump) { if (primaryKind === 'normal') primaryKind = 'jumpShot'; parts.push(['跳射', 'AIR']); }
        if (hasSmoke) { if (primaryKind === 'normal') primaryKind = 'throughSmoke'; parts.push(['穿烟', 'SMK']); }
        if (hasBlind) { if (primaryKind === 'normal') primaryKind = 'flashedKill'; parts.push(['闪白', 'BLD']); }
        if (hasWb) { if (primaryKind === 'normal') primaryKind = 'wallbang'; parts.push(['穿墙', 'WB']); }
        if (hasKnife) { if (primaryKind === 'normal') primaryKind = 'knifeKill'; parts.push(['刀杀', 'KNF']); }
        if (hasGrenade) { if (primaryKind === 'normal') primaryKind = 'grenadeKill'; parts.push(['手雷', 'HE']); }
        if (hasLast) { if (primaryKind === 'normal') primaryKind = 'lastRound'; parts.push(['末发', 'LAST']); }
        if (parts.length) {
          label = parts.map((p) => p[0]).slice(0, 3).join(' · ') + '击杀';
          badge = parts.map((p) => p[1]).slice(0, 3).join('+');
        }
      }

      if (hasLast) {
        api.onAchievement({
          matchId: mId,
          round: rd,
          type: 'last_bullet',
          title: '最后一发',
          desc: '弹匣最后一发子弹完成击杀',
          eventId: `ach_last_${sig}`,
        });
      }
      const wepLabel = (ev.wid && typeof WEAPONS !== 'undefined' && WEAPONS[ev.wid] && WEAPONS[ev.wid].name) || ev.wid || '';
      const vNm = ev.victimName || '';
      const sub = [vNm, wepLabel].filter(Boolean).join(' · ') || '目标消灭';
      ensureV8DogtagDom();
      v8Dogtags.unshift({
        uid: ++v8DtSeq,
        primaryKind,
        label,
        sub,
        badge,
        styleId,
        t: 3.4,
      });
      while (v8Dogtags.length > V8_DOGTAG_MAX) v8Dogtags.pop();
      renderV8Dogtags();
      return true;
    },

    onAchievement(ev) {
      if (!ev || ev.isReplay || ev.spectating || !canAwardPlayerInGame(game)) return false;
      if (typeof Settings !== 'undefined' && Settings.data && Settings.data.v8Dogtags === false) return false;
      const mId = ev.matchId || 'local';
      const rd = ev.round != null ? ev.round : 0;
      const rawType = String(ev.type || ev.id || 'ach').toLowerCase();
      const normType = (rawType === 'lastround' || rawType === 'last_round' || rawType === 'last_bullet')
        ? 'last_bullet'
        : (rawType === 'clutchdefuse' || rawType === 'extremedefuse' || rawType === 'clutch_defuse')
          ? 'clutch_defuse'
          : rawType;
      const key = ev.eventId ? `${mId}:${rd}:${ev.eventId}` : `${mId}:${rd}:${normType}`;
      if (v8SeenAchs.has(key)) return false;
      v8SeenAchs.add(key);
      if (ev.eventId && (normType === 'last_bullet' || normType === 'clutch_defuse')) {
        v8SeenAchs.add(`${mId}:${rd}:${normType}`);
      }
      pruneBoundedSet(v8SeenAchs, 64);

      const title = ev.title || (normType === 'last_bullet' ? '最后一发' : normType === 'clutch_defuse' ? '极限拆除' : '成就达成');
      const desc = ev.desc || (normType === 'last_bullet' ? '弹匣最后一发子弹完成击杀' : normType === 'clutch_defuse' ? '引爆前临界时刻完成拆弹' : '');
      ensureV8DogtagDom();
      if (v8AchToast && v8AchToast._refs) {
        v8AchToast._refs.aIco.innerHTML = normType === 'last_bullet' ? V8_SVG_EMBLEMS.lastRound : V8_SVG_EMBLEMS.headshot;
        v8AchToast._refs.aTitle.textContent = title;
        v8AchToast._refs.aDesc.textContent = desc;
        v8AchToast.className = `show type-${normType}`;
        v8AchTimer = 3.8;
      }
      if (typeof Sound !== 'undefined' && Sound.has && Sound.has('medal_chime')) {
        Sound.play('medal_chime', { vol: 0.45, bus: 'ui' });
      }
      return true;
    },

    clearV8Dogtags,
    getV8DogtagCount() { return v8Dogtags.length; },
    V8_KITS,
    V8_KIT_VERSION,
    setSameLoadoutState(state) {
      v8KitRevealState = state || null;
      v8KitRevealSig = '';
      renderV8KitReveal(game ? game.mode : null, 0);
    },

    addRadarDeath(x, z, team) {
      radarDeaths.push({ x, z, team: team || '', t: 6.0, maxT: 6.0 });
      if (radarDeaths.length > 16) radarDeaths.shift();
    },

    // Q05 拾取确认提示（持久化 DOM 原地更新，严格区分于 #contextPrompt 地上候选提示，且每次确认仅显示一次）
    showPickupToast(info) {
      if (!info || typeof info !== 'object') return false;
      const eid = info.eventId != null ? String(info.eventId) : '';
      if (eid && seenPickupIds.has(eid)) return false;
      if (eid) {
        seenPickupIds.add(eid);
        pruneBoundedSet(seenPickupIds, 96);
        pickupToastLastId = eid;
      }
      const formatted = (typeof QolTactics !== 'undefined' && QolTactics.PickupToast && typeof QolTactics.PickupToast.format === 'function')
        ? QolTactics.PickupToast.format(info)
        : null;
      const wid = info.wid || (formatted && formatted.wid) || '';
      const gunName = (formatted && formatted.name) || info.name ||
        (wid && typeof WEAPONS !== 'undefined' && WEAPONS[wid] && WEAPONS[wid].name) || wid || '武器';
      const skinId = (formatted && formatted.skinId) || info.skinId || 'default';
      let skinName = (formatted && formatted.skinName) || info.skinName || '';
      if (!skinName && typeof Skins !== 'undefined' && Skins.BY_ID && Skins.BY_ID[skinId]) {
        skinName = Skins.BY_ID[skinId].name;
      }
      if (!skinName) skinName = '原厂战术';
      const equipped = info.equipped !== false;
      const badgeTxt = equipped ? '已装备' : '已拾入背包';
      const el = E.pickupToast;
      if (el) {
        let refs = el._ptRefs;
        if (!refs) {
          refs = {};
          if (el.querySelectorAll) el.querySelectorAll('[data-r]').forEach((n) => { refs[n.dataset.r] = n; });
          el._ptRefs = refs;
        }
        if (refs.badge && refs.badge.textContent !== badgeTxt) refs.badge.textContent = badgeTxt;
        if (refs.name && refs.name.textContent !== gunName) refs.name.textContent = gunName;
        if (refs.skin) {
          const skinTxt = `· ${skinName}`;
          if (refs.skin.textContent !== skinTxt) refs.skin.textContent = skinTxt;
          refs.skin.classList.toggle('hidden', !skinName);
        }
        el.classList.toggle('stowed', !equipped);
        el.classList.remove('fading');
        show('pickupToast', true);
      }
      pickupToastT = 2.2;
      return true;
    },

    // Q06 雷达上下层迟滞判定（进入 >= 2.2m，退出 <= 1.6m，桥面/桥下/坡道不抖动）
    resolveElevationArrow(key, dy) {
      const k = String(key);
      const prev = radarElevState.get(k) || 0;
      const d = Number(dy);
      if (!Number.isFinite(d)) return 0;
      let next = prev;
      if (prev === 0) {
        if (d >= RADAR_ELEV_ENTER) next = 1;
        else if (d <= -RADAR_ELEV_ENTER) next = -1;
      } else if (prev > 0) {
        if (d <= -RADAR_ELEV_ENTER) next = -1;
        else if (d <= RADAR_ELEV_EXIT) next = 0;
      } else {
        if (d >= RADAR_ELEV_ENTER) next = 1;
        else if (d >= -RADAR_ELEV_EXIT) next = 0;
      }
      radarElevState.set(k, next);
      if (radarElevState.size > 160) {
        const first = radarElevState.keys().next();
        if (!first.done) radarElevState.delete(first.value);
      }
      return next;
    },

    // Q06 C4 环形倒计时进度（与数字倒计时严格同源且冻结期不扣秒）
    computeBombRingState(md, player) {
      const enabled = !(typeof Settings !== 'undefined' && Settings.data && Settings.data.bombRingHud === false);
      const freezeLeft = md && Number.isFinite(Number(md.freezeLeft)) ? Number(md.freezeLeft) : 0;
      const inFreeze = !md || md.phase === 'freeze' || freezeLeft > 0;
      const bombActive = !inFreeze && typeof C4Clock !== 'undefined' && C4Clock.active(md);
      if (!enabled || !bombActive) {
        return { visible: false, frac: 0, sec: null, critical: false, thresholdSec: 10, urgent: false };
      }
      const rawSec = md.timeLeft ? md.timeLeft() : (md.bomb ? md.bomb.timer : null);
      if (!Number.isFinite(rawSec)) {
        return { visible: false, frac: 0, sec: null, critical: false, thresholdSec: 10, urgent: false };
      }
      const duration = Math.max(1, (typeof C4Clock !== 'undefined' && C4Clock.duration) || 40);
      const sec = Math.max(0, Number(rawSec));
      const frac = clamp(sec / duration, 0, 1);
      const hasKit = !!(player && player.inv && player.inv.defuser);
      const thresholdSec = hasKit ? 5 : 10;
      const critical = sec < thresholdSec;
      return { visible: true, frac, sec, critical, thresholdSec, urgent: sec <= 10 };
    },

    radioToast(sender, team, text, meta) {
      if (!E.radioFeed) return;
      const st = meta && typeof meta === 'object' ? meta : null;
      const status = st && st.status ? String(st.status) : '';
      const statusLabel = (st && st.statusLabel) ||
        (status && typeof QolTactics !== 'undefined' && QolTactics.BotRadio && QolTactics.BotRadio.STATUS_LABELS && QolTactics.BotRadio.STATUS_LABELS[status]) || '';
      const dedupeKey = st && st.botId != null && st.cmd ? `${st.botId}:${st.cmd}` : '';
      if (dedupeKey && radioStatusMap.has(dedupeKey)) {
        const existing = radioStatusMap.get(dedupeKey);
        if (existing && existing.el && existing.el.isConnected !== false) {
          const tc = team === 'CT' ? 'cCT' : team === 'T' ? 'cT' : '';
          const pillHtml = statusLabel ? `<span class="rf-pill st-${esc(status)}">${esc(statusLabel)}</span>` : '';
          const reasonTxt = st && st.reasonLabel ? `（${esc(st.reasonLabel)}）` : '';
          existing.el.innerHTML = `<span class="rf-ico">无线电</span>${pillHtml}<b class="${tc}">${esc(sender || '')}</b><span>${esc(text || '')}${reasonTxt}</span>`;
          existing.el.style.opacity = '';
          existing.t = 5.0;
          existing.fading = false;
          return;
        }
      }
      const el = document.createElement('div');
      el.className = status ? `rf-item rf-status-${status}` : 'rf-item';
      const tc = team === 'CT' ? 'cCT' : team === 'T' ? 'cT' : '';
      const pillHtml = statusLabel ? `<span class="rf-pill st-${esc(status)}">${esc(statusLabel)}</span>` : '';
      const reasonTxt = st && st.reasonLabel ? `（${esc(st.reasonLabel)}）` : '';
      el.innerHTML = `<span class="rf-ico">无线电</span>${pillHtml}<b class="${tc}">${esc(sender || '')}</b><span>${esc(text || '')}${reasonTxt}</span>`;
      E.radioFeed.appendChild(el);
      const entry = { el, t: status ? 5.0 : 4.5, fading: false, dedupeKey };
      radioToasts.push(entry);
      if (dedupeKey) radioStatusMap.set(dedupeKey, entry);
      while (radioToasts.length > 5) {
        const old = radioToasts.shift();
        if (old) {
          if (old.dedupeKey && radioStatusMap.get(old.dedupeKey) === old) radioStatusMap.delete(old.dedupeKey);
          if (old.el) old.el.remove();
        }
      }
    },

    radioStatus(ev) {
      if (!ev || typeof ev !== 'object') return;
      api.radioToast(ev.botName || '机器人', ev.team || '', ev.text || ev.cmdLabel || '', ev);
    },

    moneyFlash() { E.money.classList.remove('flash'); void E.money.offsetWidth; E.money.classList.add('flash'); },

    // ---------------- CS2 / CF 高分屏 Canvas 精密狙击镜渲染 ----------------
    drawSniperScope(g, a, def, dt) {
      const c = E.scopeCanvas, ctx = E.scctx;
      if (!c || !ctx || !def) return;
      const W = Math.max(1, innerWidth), H = Math.max(1, innerHeight);
      const dpr = Math.min(2, devicePixelRatio || 1);
      if (W !== scopeLastW || H !== scopeLastH || dpr !== scopeLastDpr) {
        scopeLastW = W; scopeLastH = H; scopeLastDpr = dpr;
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
        c.style.width = W + 'px';
        c.style.height = H + 'px';
      }
      const spec = (typeof Optics !== 'undefined' && typeof Optics.getScopeSpec === 'function')
        ? Optics.getScopeSpec(def.id)
        : null;
      const rawStyle = (spec && (spec.reticleStyle || spec.style)) || (def.id === 'barrett' ? 'barrett_cf' : def.id === 'scar20' ? 'scar_bdc' : 'cs2_duplex');
      const styleKey = rawStyle === 'christmas' ? 'barrett_cf' : (rawStyle === 'mildot' ? 'cs2_duplex' : rawStyle);
      if (cache.scopeStyle !== styleKey && E.scope) {
        cache.scopeStyle = styleKey;
        E.scope.dataset.reticle = styleKey;
      }

      const zoomIdx = Math.max(0, (a.scoped || 1) - 1);
      const zLbl = (spec && Array.isArray(spec.zoomLabels) && spec.zoomLabels[zoomIdx])
        || (spec && Array.isArray(spec.magLabels) && spec.magLabels[zoomIdx])
        || (def.id === 'barrett' ? (zoomIdx ? '8.0×' : '4.0×') : def.id === 'scar20' ? (zoomIdx ? '6.0×' : '2.5×') : (zoomIdx ? '8.0×' : '2.5×'));
      if (E.scopeZoom) setText('scopeZoom', zLbl);

      if (scopeViewer !== a) {
        scopeViewer = a;
        scopeRangeT = 0;
      }
      // 实时测距仪（15Hz 节流，用于 Barrett / 开启 rangefinder 的瞄具）
      const wantRange = !!(spec && spec.rangefinder) || def.id === 'barrett';
      if (wantRange) {
        scopeRangeT -= (dt || 0.016);
        if (scopeRangeT <= 0) {
          scopeRangeT = 1 / 15;
          let dist = null;
          if (g.camera && g.world && typeof g.world.raycast === 'function') {
            const orig = g.camera.position;
            const fwd = _hd.set(0, 0, -1).applyQuaternion(g.camera.quaternion).normalize();
            const wh = g.world.raycast(orig.x, orig.y, orig.z, fwd.x, fwd.y, fwd.z, 260, scopeRayHit);
            let best = wh && wh.box && Number.isFinite(wh.t) ? wh.t : 260;
            if (Array.isArray(g.actors)) {
              for (const o of g.actors) {
                if (!o || !o.alive || o === a) continue;
                _he.set(o.pos.x - orig.x, o.pos.y + 1.15 - orig.y, o.pos.z - orig.z);
                const proj = _he.dot(fwd);
                if (proj > 0.5 && proj < best) {
                  const perp2 = _he.lengthSq() - proj * proj;
                  if (perp2 < 0.42 * 0.42) best = proj;
                }
              }
            }
            if (best < 259.5) dist = best;
          }
          scopeRangeM = dist;
        }
      }

      // 固定在相机中心。倍率、距离、分倍率外观配置及分辨率不变时直接复用画布。
      const zoomLevel = Math.max(1, Number(a.scoped) || 1);
      const profile = (typeof Optics !== 'undefined' && typeof Optics.getProfile === 'function')
        ? Optics.getProfile(def, zoomLevel)
        : {
            slot: zoomLevel >= 2 ? 'sniper2' : 'sniper1',
            color: (spec && spec.accentColor) || '#d8f4ff',
            centerDot: true,
            lineWidth: 1.0,
            sens: 1.0,
          };
      const leftHand = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.leftHand);
      const profSlot = (profile && profile.slot) || (zoomLevel >= 2 ? 'sniper2' : 'sniper1');
      const profColor = (profile && typeof profile.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(profile.color))
        ? profile.color.toLowerCase()
        : ((spec && spec.accentColor) || '#d8f4ff');
      const profDot = profile ? !!profile.centerDot : true;
      const profLineW = (profile && Number.isFinite(Number(profile.lineWidth)))
        ? clamp(Number(profile.lineWidth), 0.5, 3.0)
        : 1.0;

      const range = wantRange ? (scopeRangeM == null ? ' — m' : '  ' + scopeRangeM.toFixed(1) + ' m') : '';
      const key = [
        W, H, dpr,
        (typeof Settings !== 'undefined' && Settings.data ? Settings.data.hudScale : 1),
        def.id, zoomIdx, range,
        `${profSlot}:${profColor}:${profDot ? 1 : 0}:${profLineW.toFixed(2)}:${leftHand ? 1 : 0}`,
      ].join('|');
      if (cache.scopeFrame === key) return;
      cache.scopeFrame = key;
      ctx.setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.495;
      if (c.dataset) {
        c.dataset.opticSlot = profSlot;
        c.dataset.opticColor = profColor;
        c.dataset.opticDot = profDot ? '1' : '0';
        c.dataset.opticLineWidth = profLineW.toFixed(2);
        c.dataset.opticCenterX = String(cx);
        c.dataset.opticCenterY = String(cy);
        c.dataset.leftHand = leftHand ? '1' : '0';
      }
      ctx.save();
      ctx.translate(cx, cy);
      const edge = ctx.createRadialGradient(0, 0, R * 0.90, 0, 0, R);
      edge.addColorStop(0, 'rgba(0,0,0,0)');
      edge.addColorStop(0.72, 'rgba(0,0,0,0.12)');
      edge.addColorStop(1, '#020304');
      ctx.fillStyle = edge;
      ctx.fillRect(-cx, -cy, W, H);

      // 分倍率自定义颜色与线宽（外层暗色衬边防亮景淹没，内层严格采用用户 profile.color 与 profile.lineWidth）
      const line = (x, y, u, v) => { ctx.moveTo(x, y); ctx.lineTo(u, v); };
      const stroke = (width) => {
        ctx.lineWidth = width + 1.4;
        ctx.strokeStyle = 'rgba(6,8,10,0.78)';
        ctx.stroke();
        ctx.lineWidth = width;
        ctx.strokeStyle = profColor;
        ctx.stroke();
      };
      const thin = clamp((R / 420) * profLineW, 0.65, 4.8);
      const bdc = styleKey === 'scar_bdc' || styleKey === 'barrett_cf';
      const gap = bdc ? 6 : 0;
      ctx.beginPath();
      for (const sign of [-1, 1]) {
        line(gap * sign, 0, R * sign, 0);
        line(0, gap * sign, 0, R * sign);
      }
      const step = R * 0.105;
      for (let i = 1; i <= (bdc ? 5 : 3); i++) {
        const t = step * i, half = Math.max(2, thin * (i % 2 ? 2 : 4));
        for (const sign of [-1, 1]) line(t * sign, -half, t * sign, half);
        const span = bdc ? step * (0.57 - i * 0.075) : half;
        line(-span, t, span, t);
      }
      stroke(thin);
      ctx.beginPath();
      for (const sign of [-1, 1]) {
        line(R * 0.65 * sign, 0, R * 0.975 * sign, 0);
        line(0, R * 0.65 * sign, 0, R * 0.975 * sign);
      }
      ctx.lineWidth = thin * 2.8 + 1.4;
      ctx.strokeStyle = '#080a0b';
      ctx.stroke();
      ctx.lineWidth = Math.max(0.9, thin * 1.15);
      ctx.strokeStyle = profColor;
      ctx.stroke();
      if (profDot) {
        ctx.beginPath();
        if (styleKey === 'scar_bdc') {
          ctx.moveTo(-4, 4); ctx.lineTo(0, 0); ctx.lineTo(4, 4);
          ctx.strokeStyle = '#080a0b';
          ctx.lineWidth = Math.max(2.4, thin * 1.9 + 1.2);
          ctx.stroke();
          ctx.strokeStyle = profColor;
          ctx.lineWidth = Math.max(1.2, thin * 1.15);
          ctx.stroke();
        } else {
          const dotR = clamp(1.35 * thin, 1.1, 4.2);
          ctx.arc(0, 0, dotR, 0, Math.PI * 2);
          ctx.fillStyle = profColor;
          ctx.fill();
          ctx.strokeStyle = '#080a0b';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }
      // 倍率和测距避开十字线，宽屏直接放在镜外。
      // 留出右侧装备栏和底部弹药面板的空间。
      const gutter = cx - R - 154 * (Settings.data.hudScale || 1);
      const outside = gutter > (wantRange ? 132 : 60);
      ctx.textAlign = outside ? 'left' : 'center';
      ctx.font = '600 ' + clamp(R * 0.044, 10, 14) + 'px ui-monospace, monospace';
      ctx.fillStyle = '#f5f6f7';
      ctx.shadowColor = '#000';
      ctx.shadowBlur = 3;
      ctx.fillText(zLbl + range, outside ? R + 12 : R * 0.42, outside ? R * 0.30 : R * 0.64, outside ? gutter - 12 : R * 0.55);
      ctx.restore();
    },

    invalidateScopeCache() {
      cache.scopeFrame = '';
    },

    // 敌我标识 + 3D 战术标点投影（准星敌检节流至 ~15Hz）
    drawTags(g, dt) {
      const c = E.tags, ctx = E.tctx, dpr = Math.min(2, devicePixelRatio || 1);
      const W = innerWidth, H = innerHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const P = g.player, view = g.viewTarget || P, cam = g.camera;
      if (!P.alive && !g.spectating) return;
      const pal = palette();
      const isFFA = g.mode && g.mode.id === 'ffa';
      const team = view.team;
      const col = team === 'CT' ? pal.ct : pal.t;
      const v = _hv, eye = cam.position;
      ctx.textAlign = 'center';
      ctx.font = '500 12px "Inter", "Noto Sans SC", system-ui, sans-serif';

      if (!isFFA && !(g.spectating && g.specXray)) {
        for (const a of g.actors) {
          if (!a.alive || a === view || a.team !== team) continue;
          if (typeof g.shouldHideActorTag === 'function' && g.shouldHideActorTag(view, a)) continue;
          g.aimPoint(a, 'head', v); v.y += 0.32;
          const d = v.distanceTo(eye);
          v.project(cam);
          if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) continue;
          const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H;
          const al = clamp(1.25 - d / 45, 0.45, 1);
          ctx.globalAlpha = al;
          ctx.fillStyle = 'rgba(0,0,0,0.6)';
          ctx.beginPath(); ctx.moveTo(x - 7, y - 9); ctx.lineTo(x + 7, y - 9); ctx.lineTo(x, y + 1); ctx.closePath(); ctx.fill();
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.moveTo(x - 5.5, y - 8); ctx.lineTo(x + 5.5, y - 8); ctx.lineTo(x, y - 0.5); ctx.closePath(); ctx.fill();
          if (d < 30) { ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillText(a.name, x + 1, y - 12); ctx.fillStyle = col; ctx.fillText(a.name, x, y - 13); }
        }
      }
      ctx.globalAlpha = 1;

      // 观战 2D 战术透视 X-Ray（零 WebGL 着色器修改，完全安全防 Bloom/NaN 闪烁）
      if (g.spectating && g.specXray && Array.isArray(g.actors)) {
        const camFwdX = _hp1.set(0, 0, -1).applyQuaternion(cam.quaternion);
        for (const a of g.actors) {
          if (!a || !a.alive) continue;
          if (typeof g.shouldHideActorTag === 'function' && g.shouldHideActorTag(P, a)) continue;
          if (!g.specFreeCam && g.specFirstPerson && a === view) continue;
          const rx = a.renderPos ? a.renderPos.x : a.pos.x;
          const ry = a.renderPos ? a.renderPos.y : a.pos.y;
          const rz = a.renderPos ? a.renderPos.z : a.pos.z;
          const topY = ry + (a.ducked ? 1.42 : 1.82);
          _hp2.set(rx - eye.x, ry + 0.9 - eye.y, rz - eye.z);
          if (_hp2.dot(camFwdX) < 0.35) continue;
          const dist = _hp2.length();
          _hv.set(rx, topY, rz).project(cam);
          _he.set(rx, ry, rz).project(cam);
          if (_hv.z > 1 || _he.z > 1) continue;
          const sxTop = (_hv.x * 0.5 + 0.5) * W;
          const syTop = (-_hv.y * 0.5 + 0.5) * H;
          const syBot = (-_he.y * 0.5 + 0.5) * H;
          const boxH = clamp(syBot - syTop, 18, H * 0.85);
          const boxW = clamp(boxH * 0.48, 12, W * 0.45);
          const bx = sxTop - boxW * 0.5;
          const by = syTop;
          if (bx + boxW < -10 || bx > W + 10 || by + boxH < -10 || by > H + 10) continue;

          const xCol = a.team === 'CT' ? pal.ct : pal.t;
          const maxHp = Math.max(100, Number(a.maxHp) || 100);
          const hpFrac = clamp((Number(a.hp) || 0) / maxHp, 0, 1);

          ctx.save();
          // 半透明外描边与战术四角框
          ctx.strokeStyle = 'rgba(0,0,0,0.68)';
          ctx.lineWidth = 3;
          ctx.strokeRect(bx, by, boxW, boxH);
          ctx.strokeStyle = xCol;
          ctx.lineWidth = 1.5;
          ctx.globalAlpha = clamp(1.15 - dist / 95, 0.55, 0.92);
          ctx.strokeRect(bx, by, boxW, boxH);

          // 左侧竖向 HP 条
          const hpX = bx - 5;
          ctx.fillStyle = 'rgba(0,0,0,0.72)';
          ctx.fillRect(hpX - 1, by - 1, 4, boxH + 2);
          ctx.fillStyle = hpFrac > 0.6 ? '#62e39a' : (hpFrac > 0.25 ? '#ffbe4d' : '#ff4d4d');
          const hpH = boxH * hpFrac;
          ctx.fillRect(hpX, by + (boxH - hpH), 2, hpH);

          // 顶部名称 + C4 徽章 + 底部武器名
          const hasC4 = !!(a.inv && a.inv.c4);
          const nmLbl = (a.name || '') + (hasC4 ? ' [C4]' : '');
          ctx.font = '600 11px "Inter", "Noto Sans SC", system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = 'rgba(0,0,0,0.82)';
          ctx.fillText(nmLbl, sxTop + 1, by - 5);
          ctx.fillStyle = hasC4 ? '#ffd24d' : xCol;
          ctx.fillText(nmLbl, sxTop, by - 6);

          const wDef = a.weapon && a.weapon.def;
          if (wDef && dist < 58) {
            const wLbl = `${wDef.short || wDef.name || ''} · ${Math.ceil(a.hp || 0)}HP`;
            ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
            ctx.fillStyle = 'rgba(0,0,0,0.8)';
            ctx.fillText(wLbl, sxTop + 1, by + boxH + 12);
            ctx.fillStyle = '#e8e2d6';
            ctx.fillText(wLbl, sxTop, by + boxH + 11);
          }
          ctx.restore();
        }
      }

      // 3D 战术标点（同队可见，屏幕边缘柔顺贴边 + 尾段 0.8s 淡出）
      if (Array.isArray(g.pings) && g.pings.length) {
        const camFwd = _hp1.set(0, 0, -1).applyQuaternion(cam.quaternion);
        for (const p of g.pings) {
          if (!p || !p.pos || (!isFFA && p.team !== team)) continue;
          const ttl = p.ttl || 5.5, age = p.t || 0, rem = ttl - age;
          if (rem <= 0) continue;
          const fade = rem < 0.8 ? clamp(rem / 0.8, 0, 1) : 1;
          const px = p.pos.x, py = p.pos.y + 0.25, pz = p.pos.z;
          const toP = _hp2.set(px - eye.x, py - eye.y, pz - eye.z);
          const dist = toP.length();
          const behind = toP.dot(camFwd) < 0;
          v.set(px, py, pz).project(cam);
          let sx = (v.x * 0.5 + 0.5) * W;
          let sy = (-v.y * 0.5 + 0.5) * H;
          if (behind) {
            sx = W - sx; sy = H - sy;
            const dx = sx - W * 0.5, dy = sy - H * 0.5, len = Math.hypot(dx, dy) || 1;
            sx = W * 0.5 + (dx / len) * Math.max(W, H);
            sy = H * 0.5 + (dy / len) * Math.max(W, H);
          }
          const pad = 44;
          const off = behind || sx < pad || sx > W - pad || sy < pad || sy > H - pad;
          sx = clamp(sx, pad, W - pad);
          sy = clamp(sy, pad, H - pad);

          const isDanger = !!p.danger;
          const isWeapon = p.kind === 'weapon';
          const mainCol = isDanger ? pal.danger : (isWeapon ? '#5ce1e6' : pal.ping);
          const pop = age < 0.18 ? 1 + (1 - age / 0.18) * 0.45 : 1;
          const sz = (off ? 8 : 9.5) * pop;
          ctx.save();
          ctx.globalAlpha = fade * (off ? 0.8 : 1);

          const pulse = (age * (isDanger ? 2.2 : 1.4)) % 1;
          const pr = sz + pulse * (isDanger ? 16 : 11);
          ctx.strokeStyle = mainCol;
          ctx.globalAlpha = fade * (1 - pulse) * (isDanger ? 0.85 : 0.55);
          ctx.lineWidth = isDanger ? 2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(sx, sy - pr); ctx.lineTo(sx + pr, sy); ctx.lineTo(sx, sy + pr); ctx.lineTo(sx - pr, sy); ctx.closePath();
          ctx.stroke();

          ctx.globalAlpha = fade * (off ? 0.82 : 1);
          ctx.fillStyle = 'rgba(10,12,16,0.82)';
          ctx.beginPath();
          ctx.moveTo(sx, sy - sz - 2); ctx.lineTo(sx + sz + 2, sy); ctx.lineTo(sx, sy + sz + 2); ctx.lineTo(sx - sz - 2, sy); ctx.closePath();
          ctx.fill();
          ctx.fillStyle = mainCol;
          ctx.beginPath();
          ctx.moveTo(sx, sy - sz); ctx.lineTo(sx + sz, sy); ctx.lineTo(sx, sy + sz); ctx.lineTo(sx - sz, sy); ctx.closePath();
          ctx.fill();
          if (isDanger) {
            ctx.fillStyle = '#fff';
            ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
            ctx.fillText('!', sx, sy + 4);
          } else if (isWeapon) {
            ctx.fillStyle = '#071418';
            ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
            ctx.fillText('枪', sx, sy + 3.5);
          } else {
            ctx.fillStyle = '#1a1206';
            ctx.beginPath(); ctx.arc(sx, sy, 2.3, 0, Math.PI * 2); ctx.fill();
          }

          let lbl = '';
          if (isWeapon) {
            const wpFmt = (typeof QolTactics !== 'undefined' && typeof QolTactics.formatWeaponPing === 'function')
              ? QolTactics.formatWeaponPing(p, eye)
              : null;
            const wNm = (wpFmt && wpFmt.weaponName) || p.weaponName || p.label || p.wid || '武器';
            const ammoTxt = (wpFmt && wpFmt.ammoText) || p.ammoText || (p.ammoKnown && Number.isFinite(p.mag) ? `${p.mag}/${p.reserve != null ? p.reserve : '?'}` : '未知');
            const dStr = `${Math.round(wpFmt && Number.isFinite(wpFmt.distanceM) ? wpFmt.distanceM : dist)}m`;
            const req = (wpFmt && wpFmt.requester) || p.by || '';
            lbl = `${wNm} [${ammoTxt}] · ${dStr}${req ? ' · ' + req : ''}`;
          } else {
            const distStr = `${Math.round(dist)}m`;
            lbl = p.label ? `${p.label} · ${distStr}` : distStr;
          }
          ctx.font = '500 11.5px "Inter", "Noto Sans SC", system-ui, sans-serif';
          const tw = ctx.measureText(lbl).width + 12;
          const ly = sy - sz - 12;
          ctx.fillStyle = 'rgba(10,12,16,0.78)';
          ctx.fillRect(sx - tw * 0.5, ly - 11, tw, 16);
          ctx.fillStyle = isDanger ? '#ffd0cc' : (isWeapon ? '#c9faff' : '#fff0cc');
          ctx.fillText(lbl, sx, ly + 1);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;

      // 准星下敌人检测（15Hz 节流）
      if (P.alive) {
        tagRayT -= dt;
        if (tagRayT <= 0) {
          tagRayT = 1 / 15;
          tagAimEnemy = null;
          const f = dirFromAngles(P.yaw, P.pitch, _hd), e = P.eyePos(_he);
          const wh = g.world.raycast(e.x, e.y, e.z, f.x, f.y, f.z, 80, {});
          const ah = g.rayActors(e.x, e.y, e.z, f, wh ? wh.t : 80, new Set([P]));
          if (ah && (isFFA || ah.actor.team !== P.team) && !(typeof g.shouldHideActorTag === 'function' && g.shouldHideActorTag(P, ah.actor)) && !Effects.smokeBlocks(e, _hv.copy(e).addScaledVector(f, ah.t))) {
            tagAimEnemy = ah.actor;
          }
        }
        if (tagAimEnemy && tagAimEnemy.alive) {
          ctx.font = '500 13px "Inter", "Noto Sans SC", system-ui, sans-serif';
          ctx.fillStyle = 'rgba(0,0,0,0.8)'; ctx.fillText('敌人  ' + tagAimEnemy.name, W / 2 + 1, H / 2 + 39);
          ctx.fillStyle = pal.enemy; ctx.fillText('敌人  ' + tagAimEnemy.name, W / 2, H / 2 + 38);
        }
      } else {
        tagAimEnemy = null;
      }
    },

    update(dt, g) {
      const P = g.player, view = g.viewTarget || P, md = g.mode;
      const isRange = md.id === 'range';
      const isFFA = md.id === 'ffa';
      const isParkour = md.id === 'parkour';
      const isZombie = md.id === 'zombie';
      const isTestFire = !!g.isTestFire;
      if (E.hud) {
        E.hud.classList.toggle('mode-range', isRange);
        E.hud.classList.toggle('mode-ffa', isFFA);
        E.hud.classList.toggle('mode-parkour', isParkour);
        E.hud.classList.toggle('mode-zombie', isZombie);
        E.hud.classList.toggle('mode-testfire', isTestFire);
      }
      api.flushHitmarker();
      api.drawTags(g, dt);

      const compactBar = typeof window !== 'undefined' && (window.innerWidth <= 960 || window.innerHeight <= 540);
      const topK = updateRoster(g.actors, isFFA, {
        enhanced: true,
        compact: compactBar,
        viewerTeam: P ? P.team : null,
        spectating: !!(g.spectating || g.spectatorOnly),
        isFreeCam: !!g.specFreeCam,
        isKillcam: isKillcamPlaying(),
      });

      // 中心横幅 / 命中标记 / 拾取确认 / 击杀流 / 无线电流 / 动态受击方向弧 计时与清理（零 setTimeout）
      if (centerT > 0) { centerT -= dt; if (centerT <= 0) { E.center.style.opacity = 0; E.subcenter.style.opacity = 0; } }
      if (hitT > 0) { hitT -= dt; if (hitT <= 0) E.hitmarker.style.opacity = 0; }
      if (pickupToastT > 0) {
        pickupToastT -= dt;
        if (E.pickupToast) E.pickupToast.classList.toggle('fading', pickupToastT <= 0.45);
        if (pickupToastT <= 0) {
          pickupToastT = 0;
          show('pickupToast', false);
        }
      }

      for (let i = feed.length - 1; i >= 0; i--) {
        const item = feed[i];
        item.t -= dt;
        if (!item.fading && item.t <= 0.5) { item.fading = true; item.el.style.opacity = 0; }
        if (item.t <= 0) { item.el.remove(); feed.splice(i, 1); }
      }
      if (v8Dogtags.length) {
        let dtDirty = false;
        for (let i = v8Dogtags.length - 1; i >= 0; i--) {
          v8Dogtags[i].t -= dt;
          if (v8Dogtags[i].t <= 0.45) dtDirty = true;
          if (v8Dogtags[i].t <= 0) { v8Dogtags.splice(i, 1); dtDirty = true; }
        }
        if (dtDirty || isKillcamPlaying()) renderV8Dogtags();
      }
      if (v8AchTimer > 0) {
        v8AchTimer -= dt;
        if (v8AchTimer <= 0 || isKillcamPlaying()) {
          v8AchTimer = 0;
          if (v8AchToast) v8AchToast.classList.add('hidden');
        }
      }
      // G07 极限拆除本地桥接检测（仅非回放且确实于倒计时 < 1.0s 内完成拆弹）
      if (md && md.bomb) {
        const rdNow = Number.isFinite(md.round) ? md.round : 0;
        if (md.bomb.defuser === P && P.defusing) {
          v8DefuseWasActive = true;
          v8DefuseLastFuse = md.bomb.timer;
          v8DefuseLastRound = rdNow;
        } else if (v8DefuseWasActive) {
          const defusedNow = !md.bomb.planted && md.winReason === 'defuse';
          if (defusedNow && v8DefuseLastFuse != null && v8DefuseLastFuse < 1.0 && !isKillcamPlaying()) {
            api.onAchievement({
              matchId: (g && (g.matchId || (g.net && g.net.roomCode))) || 'local',
              round: v8DefuseLastRound,
              type: 'clutch_defuse',
              title: '极限拆除',
              desc: `剩余 ${Math.max(0, v8DefuseLastFuse).toFixed(2)}s 完成极限拆弹`,
            });
          }
          v8DefuseWasActive = false;
          v8DefuseLastFuse = null;
        }
      } else {
        v8DefuseWasActive = false;
      }
      for (let i = radioToasts.length - 1; i >= 0; i--) {
        const rt = radioToasts[i];
        rt.t -= dt;
        if (!rt.fading && rt.t <= 0.45) { rt.fading = true; rt.el.style.opacity = 0; }
        if (rt.t <= 0) {
          if (rt.dedupeKey && radioStatusMap.get(rt.dedupeKey) === rt) radioStatusMap.delete(rt.dedupeKey);
          rt.el.remove();
          radioToasts.splice(i, 1);
        }
      }
      const curYaw = view ? (view.yaw || 0) : 0;
      const clearArcs = !P.alive || isKillcamPlaying();
      for (let i = dmgArcs.length - 1; i >= 0; i--) {
        const arc = dmgArcs[i];
        arc.t -= dt;
        if (clearArcs || arc.t <= 0) { arc.el.remove(); dmgArcs.splice(i, 1); continue; }
        const rel = -wrapAngle(arc.worldYaw - curYaw);
        arc.el.style.transform = `rotate(${rel.toFixed(4)}rad)`;
        arc.el.style.opacity = arc.t < 0.35 ? clamp(arc.t / 0.35, 0, 1).toFixed(3) : '1';
      }
      // G06 破甲视觉脉冲提示
      if (P.alive) {
        const apNow = Number(P.armor) || 0;
        if (v8PrevArmor != null && v8PrevArmor > 0 && apNow <= 0) {
          v8ArmorBreakFlash = 0.85;
          if (dmgArcs.length) dmgArcs[dmgArcs.length - 1].el.classList.add('armor-break');
        }
        v8PrevArmor = apNow;
      } else {
        v8PrevArmor = null;
        v8ArmorBreakFlash = 0;
      }
      if (v8ArmorBreakFlash > 0) v8ArmorBreakFlash = Math.max(0, v8ArmorBreakFlash - dt);
      if (E.hpbox) E.hpbox.classList.toggle('armor-break-flash', v8ArmorBreakFlash > 0);
      for (let i = radarDeaths.length - 1; i >= 0; i--) {
        radarDeaths[i].t -= dt;
        if (radarDeaths[i].t <= 0) radarDeaths.splice(i, 1);
      }
      if (chatItems.length) {
        let chatDirty = false;
        for (let i = chatItems.length - 1; i >= 0; i--) {
          if (!chatOpen) {
            chatItems[i].t -= dt;
            if (chatItems[i].t <= 1.2) chatDirty = true;
            if (chatItems[i].t <= 0) { chatItems.splice(i, 1); chatDirty = true; }
          }
        }
        if (chatDirty) renderChatPool();
      }

      // 血量护甲（颜色分级 + 头盔图标 + 复活保护徽章；按 maxHp 比例缩放以兼容生化母体/剑圣高血量）
      const a = view;
      const hpVal = Math.max(0, Math.ceil(a.hp));
      const apVal = Math.max(0, Math.ceil(a.armor));
      const maxHp = Math.max(100, Number(a.maxHp) || 100);
      const hpPct = clamp(((Number(a.hp) || 0) / maxHp) * 100, 0, 100);
      setText('hp', String(hpVal));
      setText('armor', String(apVal));
      const hpW = Number(hpPct.toFixed(1)) + '%';
      if (E.hpbar && cache.hpW !== hpW) { cache.hpW = hpW; E.hpbar.style.width = hpW; }
      const apW = clamp(a.armor, 0, 100) + '%';
      if (E.armorbar && cache.apW !== apW) { cache.apW = apW; E.armorbar.style.width = apW; }
      const helmSvg = '<svg class="ap-ico-svg" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 2a5 5 0 0 0-5 5v3.2c0 .6.4 1.1 1 1.3l1.5.5V9.5h5V12l1.5-.5c.6-.2 1-.7 1-1.3V7a5 5 0 0 0-5-5zm-2.5 5.8A1 1 0 0 1 6.5 7h3a1 1 0 0 1 1 .8H5.5z"/></svg>';
      setHTML('armorIco', a.helmet ? (helmSvg + '<span>头甲</span>') : '<span>AP</span>');
      E.hpbox.classList.toggle('low', hpPct <= 25);
      E.hpbox.classList.toggle('mid', hpPct > 25 && hpPct <= 60);
      E.hpbox.classList.toggle('good', hpPct > 60);

      const spProt = !!(a.alive && a.spawnProtect > 0.05);
      show('spawnProtBadge', spProt);
      if (spProt) setText('spawnProtBadge', `复活保护 ${a.spawnProtect.toFixed(1)}s`);

      // 武器（附带已装备皮肤名 + C02 纯文本自定义铭牌 + StatTrak 击杀计数 + 开火模式徽标）
      const w = a.weapon, def = w ? w.def : null;
      let wHtml = def ? esc(def.name) : '';
      if (def && w) {
        let customTag = '';
        if (typeof CosmeticsV9 !== 'undefined' && typeof CosmeticsV9.getEffectiveNameTag === 'function') {
          const ownTags = a.isPlayer ? undefined : (a.remoteNameTags || {});
          customTag = CosmeticsV9.getEffectiveNameTag(w, ownTags) || '';
        } else if (typeof w.customNameTag === 'string' && w.customNameTag) {
          customTag = w.customNameTag;
        }
        if (customTag) wHtml += ` <span class="wname-tag">「${esc(customTag)}」</span>`;
      }
      if (def && a.skinOf && typeof Skins !== 'undefined') {
        const sk = Skins.BY_ID[a.skinOf(def.id)];
        if (sk && sk.id !== 'default') wHtml += ' · ' + esc(sk.name);
      }
      if (def && a.isPlayer) {
        const st = statTrakOf(def.id);
        if (st > 0) wHtml += ` <span class="st-tag">★ ${st}</span>`;
      }
      setHTML('wname', wHtml);
      // L10 局部失重/低重力区 HUD 徽章（持久化 DOM 原地更新，零每帧 innerHTML 抖动）
      if (E.lowGravZoneBadge) {
        let gravInfo = null;
        if (typeof MapsV9 !== 'undefined' && typeof MapsV9.getGravityHudInfo === 'function') {
          gravInfo = MapsV9.getGravityHudInfo(g.world, a);
        } else if (a && a.pos && g.world && typeof g.world.getGravityMultiplier === 'function') {
          const gm = Number(g.world.getGravityMultiplier(a.pos.x, a.pos.y, a.pos.z));
          if (Number.isFinite(gm) && gm > 0 && gm < 0.95) {
            gravInfo = { inLowGravity: true, gravityMul: gm, label: `低重力区 ${gm.toFixed(2)}g` };
          }
        } else if (a && Number.isFinite(a.gravityMul) && a.gravityMul > 0 && a.gravityMul < 0.95) {
          gravInfo = { inLowGravity: true, gravityMul: a.gravityMul, label: `低重力区 ${a.gravityMul.toFixed(2)}g` };
        }
        const showGrav = !!(gravInfo && gravInfo.inLowGravity);
        show('lowGravZoneBadge', showGrav);
        if (showGrav) setText('lowGravZoneBadge', gravInfo.label || `低重力区 ${(gravInfo.gravityMul || 0.42).toFixed(2)}g`);
      }
      const hasBurst = !!(def && def.burstMode && w);
      show('fireMode', hasBurst);
      if (hasBurst) {
        const isBurst = !!w.burst;
        setText('fireMode', isBurst ? '三连发' : (def.auto ? '全自动' : '单发'));
        E.fireMode.classList.toggle('burst', isBurst);
      }
      // W01–W08 武器专属状态徽章（盾牌举起/收起、双管、杠杆循环、信号枪模式、飞刀）
      if (E.v9WeaponBadge) {
        let bTxt = '', bCls = '';
        if (def && def.riotShield) {
          bTxt = a.shieldRaised ? '盾牌举起 · 正面格挡' : '盾牌收起 · 右键举盾';
          bCls = a.shieldRaised ? 'raised' : 'stowed';
        } else if (def && def.doubleBarrel) {
          bTxt = w && w.mag >= 2 ? '右键 双管齐发' : '单管剩余';
          bCls = w && w.mag >= 2 ? 'raised' : 'warn';
        } else if (def && def.leverAction) {
          bTxt = (w && (w.leverCycleLeft || 0) > 0) ? `拉栓循环 ${w.leverCycleLeft.toFixed(1)}s` : '杠杆就绪';
          bCls = (w && (w.leverCycleLeft || 0) > 0) ? 'warn' : 'stowed';
        } else if (def && def.type === 'flare') {
          const fm = (w && w.flareMode) || 'mark';
          bTxt = fm === 'supply' ? '信号枪 · 空投补给' : '信号枪 · 区域标记';
          bCls = 'raised';
        } else if (def && def.id === 'mk14_dmr') {
          const zIdx = a.scoped === 2 ? '4.2×' : (a.scoped === 1 ? '1.6×' : '1.6×/4.2×');
          bTxt = `可变倍率 ${zIdx}`;
          bCls = a.scoped ? 'raised' : 'stowed';
        } else if (def && def.id === 'throwing_knife') {
          bTxt = '飞刀 · 可回收';
          bCls = 'raised';
        }
        show('v9WeaponBadge', !!bTxt);
        if (bTxt) {
          setText('v9WeaponBadge', bTxt);
          E.v9WeaponBadge.className = bCls;
        }
      }
      if (def && def.mag) {
        setText('mag', String(w.mag)); setText('reserve', '/ ' + (g.infiniteAmmo ? '∞' : w.reserve));
        E.mag.classList.toggle('low', w.mag <= Math.ceil(def.mag * 0.2));
      } else if (def && def.type === 'grenade') {
        setText('mag', String((a.inv.nades && a.inv.nades[def.id]) || 0)); setText('reserve', ''); E.mag.classList.remove('low');
      } else { setText('mag', '—'); setText('reserve', ''); E.mag.classList.remove('low'); }

      // 武器栏（高亮当前选中的投掷物，支持 decoy 与 zeus）
      const I = a.inv; const rows = [];
      const ws = (k, nHtml, on) => `<div class="ws${on ? ' on' : ''}"><b>${k}</b>${nHtml}</div>`;
      if (I.primary) rows.push(ws(1, esc(I.primary.def.name), a.slot === 'primary'));
      if (I.secondary) rows.push(ws(2, esc(I.secondary.def.name), a.slot === 'secondary'));
      if (I.zeus) {
        const knifeOn = a.slot === 'knife';
        const zeusOn = a.slot === 'zeus';
        rows.push(ws(3, `<span class="ng${knifeOn ? ' on' : ''}">${esc(I.knife.def.name)}</span> <span class="ng${zeusOn ? ' on' : ''}">${esc(I.zeus.def.name)}</span>`, knifeOn || zeusOn));
      } else {
        rows.push(ws(3, esc(I.knife.def.name), a.slot === 'knife'));
      }
      const ownedNades = nadeOrder().filter((k) => I.nades && I.nades[k] > 0 && WEAPONS[k]);
      if (ownedNades.length) {
        const ndHtml = ownedNades.map((k) => {
          const isCur = a.slot === 'nade' && a.weapon && a.weapon.id === k;
          const cnt = I.nades[k];
          return `<span class="ng${isCur ? ' on' : ''}">${esc(WEAPONS[k].short)}${cnt > 1 ? '×' + cnt : ''}</span>`;
        }).join(' ');
        rows.push(ws(4, ndHtml, a.slot === 'nade'));
      }
      if (I.c4) rows.push(ws(5, 'C4', a.slot === 'c4'));
      if (I.defuser) rows.push(`<div class="ws"><b>[钳]</b>拆弹器</div>`);
      setHTML('weaponbar', rows.join(''));

      // 金钱/购买提示（同步自定义购买键位）
      setText('money', md.infiniteMoney ? '$ ∞' : '$' + P.money);
      const slState = v8KitRevealState || (md && md.sameLoadout) || (g && g.sameLoadout) || null;
      const slLocked = !!(slState && slState.enabled && slState.buyLocked !== false);
      const canBuyNow = !!(md.canBuy && md.canBuy(P)) && !buyOpen;
      const buyHintTxt = '同装对决 · 本回合禁止购买';
      const showHint = (slLocked && P.alive && md.phase === 'freeze') || canBuyNow;
      show('buyhint', showHint);
      if (slLocked && P.alive && md.phase === 'freeze') {
        setHTML('buyhint', `<b>${buyHintTxt}</b>`);
      } else if (canBuyNow) {
        const bk = formatKeyCode(Input.codeFor('buy') || 'KeyB');
        setHTML('buyhint', `按 <b>${esc(bk)}</b> 购买`);
      }
      renderV8KitReveal(md, dt);

      // 顶栏（靶场模式默认隐藏杂乱比分，挑战计时才显示计时胶囊）
      const seconds = md.timeLeft?.() ?? null;
      const rangeLive = isRange && ((md.challenge && md.challenge.active) || (md.tracking && md.tracking.active));
      if (E.topbar) E.topbar.classList.toggle('range-live', !!rangeLive);
      const bombActive = C4Clock.active(md);
      const urgent = md.phase === 'live' && Number.isFinite(seconds) && seconds <= 10;
      setText('timer', bombActive ? C4Clock.format(seconds) : seconds == null ? '--:--' : fmtTime(seconds));
      E.timer.classList.toggle('low', urgent);
      show('bombIcon', bombActive);
      if (bombActive && E.bombIcon) {
        setText('bombIcon', md.bomb.site ? 'C4 · ' + md.bomb.site : 'C4');
        E.bombIcon.classList.toggle('urgent', urgent);
      }
      // Q06 可选 C4 环形进度与临界提示（与数字倒计时完全同源且冻结期不扣秒）
      const ring = api.computeBombRingState(md, P);
      show('bombRingWrap', ring.visible);
      if (ring.visible && E.bombRingWrap) {
        E.bombRingWrap.classList.toggle('urgent', ring.urgent);
        E.bombRingWrap.classList.toggle('critical', ring.critical);
        if (E.bombRingArc) {
          const offset = (BOMB_RING_CIRC * (1 - ring.frac)).toFixed(2);
          if (cache.bombRingOff !== offset) {
            cache.bombRingOff = offset;
            E.bombRingArc.setAttribute('stroke-dashoffset', offset);
          }
        }
        if (E.bombRingCrit) {
          E.bombRingCrit.classList.toggle('hidden', !ring.critical);
          if (ring.critical) {
            const cTxt = ring.thresholdSec === 5 ? '<5s 临界' : '<10s 临界';
            if (E.bombRingCrit.textContent !== cTxt) E.bombRingCrit.textContent = cTxt;
          }
        }
      }
      if (isFFA) {
        setText('scoreCT', String(P.kills || 0));
        setText('scoreT', String(topK));
      } else {
        setText('scoreCT', String(md.score ? md.score.CT : 0));
        setText('scoreT', String(md.score ? md.score.T : 0));
      }

      // 军备竞赛阶位进度条
      api.updateArmsRace(g, a);

      // 准星 & 真 3D ADS 光学暗角 / 双阶狙击镜（完全由 3D 光学模型与景深暗角驱动）
      const S = Settings.data;
      let extra = 0, offX = 0, offY = 0;
      if (S.crossStyle === 'dynamic' && a.alive) {
        const inacc = a.inaccuracy() / 1000;
        const px = Math.tan(inacc) / Math.tan(g.camera.fov * 0.5 * DEG) * innerHeight * 0.5;
        extra = Math.min(60, px * 0.6);
      }
      if (S.crossFollow && a.alive && !a.scoped && def && def.pattern && a.recoilIdx > 0.05) {
        const vf = 0.42;
        const pyPerDeg = (innerHeight * 0.5) / Math.tan(g.camera.fov * 0.5 * DEG) * DEG;
        offX = clamp(a.recoilY * vf * pyPerDeg, -140, 140);
        offY = clamp(-a.recoilP * vf * pyPerDeg, -140, 140);
      }
      const inFirstPerson = a === g.firstPersonActor;
      const sniper = def?.opticType === 'sniper';
      const showSniper = !!(inFirstPerson && sniper && a.scoped);
      const sightReady = def?.scopeOverlay === 'dot' && g.vm.adsAmount >= 0.84;
      api.drawCrosshair(extra, !inFirstPerson || sniper || sightReady, offX, offY);
      show('scope', showSniper);
      if (showSniper) api.drawSniperScope(g, a, def, dt);
      else scopeViewer = null;

      // 准星下方换弹进度条（持久化骨架 DOM 原地更新，杜绝每帧 innerHTML 抖动；霰弹枪显示逐发装填刻度）
      const showReload = !!(a.alive && a.reloading && def && def.reload && inFirstPerson);
      show('reloadBar', showReload);
      if (showReload && E.reloadBar) {
        let refs = E.reloadBar._rlRefs;
        if (!refs) {
          E.reloadBar.innerHTML =
            `<div class="rl-head"><span data-r="lbl">换弹中</span><b data-r="val">0.0s</b></div>` +
            `<div class="rl-track" data-r="track"><i data-r="fill"></i></div>` +
            `<div class="rl-pips hidden" data-r="pips"></div>`;
          refs = {};
          E.reloadBar.querySelectorAll('[data-r]').forEach((el) => { refs[el.dataset.r] = el; });
          refs.pipEls = [];
          refs.pipCap = 0;
          E.reloadBar._rlRefs = refs;
        }
        const setT = (el, txt) => { if (el && el.textContent !== txt) el.textContent = txt; };
        const rem = Math.max(0, (a.reloadEnd || 0) - g.time);
        const pct = clamp(1 - rem / Math.max(0.05, def.reload), 0, 1);
        const isShell = !!def.shellReload;
        if (refs.track) refs.track.classList.toggle('hidden', isShell);
        if (refs.pips) refs.pips.classList.toggle('hidden', !isShell);
        if (isShell) {
          const cap = Math.max(1, Number(def.mag) || 1);
          setT(refs.lbl, '装填霰弹');
          setT(refs.val, `${w.mag}/${cap}`);
          if (refs.pips && refs.pipCap !== cap) {
            refs.pipCap = cap;
            refs.pips.textContent = '';
            refs.pipEls = [];
            for (let i = 0; i < cap; i++) {
              const pip = document.createElement('i');
              refs.pips.appendChild(pip);
              refs.pipEls.push(pip);
            }
          }
          for (let i = 0; i < refs.pipEls.length; i++) {
            const st = i < w.mag ? 'on' : i === w.mag ? 'cur' : '';
            if (refs.pipEls[i].className !== st) refs.pipEls[i].className = st;
          }
        } else {
          setT(refs.lbl, '换弹中');
          setT(refs.val, `${rem.toFixed(1)}s`);
          if (refs.fill) {
            const fillW = (pct * 100).toFixed(1) + '%';
            if (refs.fill.style.width !== fillW) refs.fill.style.width = fillW;
          }
        }
      }

      // 投掷物力度胶囊（高抛 / 中抛 / 低抛）
      const showNadePill = !!(a.alive && def && def.type === 'grenade' && inFirstPerson && !showReload);
      show('nadeThrowPill', showNadePill);
      if (showNadePill) {
        const hold = a.nadeHold || 0;
        const pHtml =
          `<span class="${hold === 1 ? 'on' : ''}">左键 高抛</span>` +
          `<span class="${hold === 3 ? 'on' : ''}">双键 中抛</span>` +
          `<span class="${hold === 2 ? 'on' : ''}">右键 低抛</span>`;
        setHTML('nadeThrowPill', pHtml);
        E.nadeThrowPill.classList.toggle('active', hold > 0);
      }
      if (!P.alive && lastPrompt) api.setPrompt('');
      // G08 上下文交互提示：优先读取 Astra A02 contextTarget，否则从实时掉落物 / C4 推导
      if (P.alive && inFirstPerson) {
        const useKeyLbl = (typeof Input !== 'undefined' && Input.codeFor && typeof formatKeyCode === 'function')
          ? formatKeyCode(Input.codeFor('use') || 'KeyE')
          : 'E';
        const isTouch = !!(typeof TouchHud !== 'undefined' && TouchHud.isTouchDevice && TouchHud.isTouchDevice());
        let ctxTarget = g.contextTarget || null;
        if (!ctxTarget && md && md.bomb && md.bomb.planted && P.team === 'CT') {
          const nearDefuse = P.defusing || (typeof g.canDefuseAt === 'function' && g.canDefuseAt(P));
          if (nearDefuse) {
            const req = P.inv && P.inv.defuser ? 5.0 : 10.0;
            const fuse = typeof C4Clock !== 'undefined' && C4Clock.active && C4Clock.active(md)
              ? Number(md.bomb.timer)
              : Number(md.bomb.timer);
            ctxTarget = {
              kind: 'defuse',
              fuseSec: fuse,
              requiredSec: req,
              progressSec: P.defusing ? (Number(P.defuseT) || 0) : 0,
              holding: !!P.defusing,
            };
          }
        }
        if (!ctxTarget && typeof g.hasSwappableDropNear === 'function') {
          const nd = g.hasSwappableDropNear(P);
          if (nd && nd.inst) {
            const known = nd.ammoKnown !== false && Number.isFinite(nd.inst.mag);
            ctxTarget = {
              kind: 'gun',
              wid: nd.inst.id,
              name: nd.inst.def ? nd.inst.def.name : nd.inst.id,
              mag: known ? nd.inst.mag : undefined,
              reserve: known ? nd.inst.reserve : undefined,
              ammoKnown: known,
            };
          }
        }
        // F03 交互门提示：严格低于 C4 安放/拆除与地面拾取优先级
        if (!ctxTarget && g.world && (typeof g.world.findInteractableDoor === 'function' || typeof g.world.findNearbyDoor === 'function')) {
          try {
            const eye = P.eyePos ? P.eyePos() : P.pos;
            const dir = typeof dirFromAngles === 'function' && typeof THREE !== 'undefined'
              ? dirFromAngles(P.yaw || 0, P.pitch || 0, new THREE.Vector3())
              : null;
            const finder = g.world.findInteractableDoor || g.world.findNearbyDoor;
            const dHit = finder.call(g.world, eye, dir, 2.8);
            if (dHit) {
              const isOpen = !!(dHit.isOpen !== undefined ? dHit.isOpen : (dHit.door && dHit.door.isOpen));
              ctxTarget = {
                kind: 'door',
                doorId: dHit.doorId || (dHit.door && dHit.door.id) || '',
                isOpen,
                label: dHit.label || (isOpen ? '关闭门' : '打开门'),
              };
            }
          } catch (_) { /* ignore */ }
        }
        if (ctxTarget) {
          api.setContextTarget(ctxTarget, { isTouch, useKeyLabel: useKeyLbl });
        } else if (lastPrompt && E.contextPrompt && E.contextPrompt._ctxRefs) {
          api.setContextTarget(null);
        }
      }

      // 进度条（安放/拆除）
      let prog = null;
      if (a.planting) prog = ['正在安放炸弹…', a.plantT / 3.2];
      else if (a.defusing) prog = [a.inv.defuser ? '正在拆除炸弹（拆弹器）…' : '正在拆除炸弹…', a.defuseT / (a.inv.defuser ? 5 : 10)];
      show('progress', !!prog);
      if (prog) { setText('progressLabel', prog[0]); E.progressBar.style.width = clamp(prog[1] * 100, 0, 100) + '%'; }

      // 网络图（停靠左上区底部，永不与右侧面板或血条碰撞）
      if (S.showFps) {
        const sp = Math.round(a.hspeed() / U);
        let s = `${g.fps.toFixed(0)} fps  ${sp} u/s`;
        if (g.client && g.net) {
          const modeLabel = g.net.transportLabel ? g.net.transportLabel() : '中继';
          if (g.net.rtt != null) {
            const jit = g.net.jitterMs ? ` ±${g.net.jitterMs}ms` : '';
            s += `  ${modeLabel} ${g.net.rtt}ms${jit}`;
          } else {
            s += `  ${modeLabel} 连接中…`;
          }
        } else if (g.net && g.net.host && g.net.hostNetLabel) {
          const hl = g.net.hostNetLabel();
          if (hl) s += `  ${hl}`;
        }
        if (g.opts && g.opts.lowGrav) s += '  0.48g';
        if (typeof AdaptiveGfx !== 'undefined' && typeof AdaptiveGfx.getBadgeText === 'function') {
          const aqBadge = AdaptiveGfx.getBadgeText();
          if (aqBadge) s += `  ${aqBadge}`;
        }
        if (isRange) s += `\n散布 ${a.inaccuracy().toFixed(1)} mrad · 后坐 ${a.recoilIdx.toFixed(1)}${a.sliding ? ' · 滑铲' : a.sprinting ? ' · 冲刺' : a.ducked ? ' · 蹲' : a.onGround ? '' : ' · 空中'}`;
        setText('netgraph', s);
      } else setText('netgraph', '');

      // 交火复盘卡片、靶场 3.0 面板、v5 专属模式 HUD 与赛后 3D MVP
      if (typeof PerfDiag !== 'undefined' && typeof PerfDiag.recordFrame === 'function') {
        try {
          const r = (g && g.renderer) || (typeof Engine !== 'undefined' ? Engine.renderer : null);
          const catchup = typeof Engine !== 'undefined' ? (Engine._lastCatchupSteps || 0) : 0;
          PerfDiag.recordFrame((Number(dt) || 0) * 1000, r, catchup);
        } catch (_) { /* ignore */ }
      }
      api.updateCombatSummary(g);
      api.updateRangePanel(g);
      api.updateRetakeTrainBar(g);
      api.updateNadePip(g, dt);
      api.updateV5Modules(g);
      api.updateNetDiagPill(g);
      api.updateTimeoutBanner(g);
      api.updatePostMatch(g);
      if (replayTimelineOpen && typeof RoundReplay !== 'undefined' && typeof RoundReplay.step === 'function') {
        const pb = RoundReplay.getPlaybackState ? RoundReplay.getPlaybackState() : null;
        if (pb && pb.playing) {
          RoundReplay.step(dt);
          api.renderReplayTimeline(g);
        }
      }

      // 雷达
      radarT -= dt;
      if (radarT <= 0) { radarT = 1 / 30; api.drawRadar(g, a); }
      api.updateBuy(g);
    },

    updateNetDiagPill(g) {
      if (!E.netDiagPill) return;
      const isOnline = !!(g && g.net);
      show('netDiagPill', isOnline);
      if (!isOnline) return;
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowPerf - netDiagLastTs < 250) return;
      netDiagLastTs = nowPerf;
      let refs = E.netDiagPill._ndRefs;
      if (!refs) {
        refs = {};
        E.netDiagPill.querySelectorAll('[data-r]').forEach((el) => { refs[el.dataset.r] = el; });
        E.netDiagPill._ndRefs = refs;
      }
      const n = g.net;
      const isHost = !!n.host;
      const rttVal = isHost ? 0 : (n.rtt != null ? Math.round(n.rtt) : (g.player && g.player.ping != null ? Math.round(g.player.ping) : null));
      const jitVal = Math.round(Number(n.jitterMs) || 0);
      const lossVal = Math.max(0, Math.min(100, Number(n.lossPct) || 0));
      let trKey = 'ws';
      let trLabel = 'WS';
      if (isHost) {
        const counts = typeof n.p2pCounts === 'function'
          ? n.p2pCounts()
          : (n.conn && typeof n.conn.p2pCounts === 'function' ? n.conn.p2pCounts() : null);
        const remCount = typeof n.remotes === 'function' ? n.remotes().length : (counts ? counts.total : 0);
        if (remCount <= 0) {
          trKey = 'p2p';
          trLabel = 'HOST';
        } else if (counts && counts.direct > 0) {
          trKey = 'p2p';
          trLabel = counts.direct >= remCount ? 'P2P' : `P2P ${counts.direct}/${remCount}`;
        } else if (counts && counts.turn > 0) {
          trKey = 'turn';
          trLabel = 'TURN';
        } else {
          trKey = 'ws';
          trLabel = 'WS';
        }
      } else if (n.transport === 'p2p' || n.transport === 'turn' || n.transport === 'ws') {
        trKey = n.transport;
        trLabel = trKey.toUpperCase();
      }
      const anySpeaking = typeof VoiceChat !== 'undefined' && !!(VoiceChat.isSpeaking || (VoiceChat.speakingPids && VoiceChat.speakingPids.size > 0));
      const rttCls = rttVal == null ? 'nd-rtt' : (rttVal < 50 ? 'nd-rtt good' : (rttVal < 110 ? 'nd-rtt mid' : 'nd-rtt bad'));
      const sig = `${isHost ? 1 : 0}|${rttVal}|${jitVal}|${lossVal.toFixed(1)}|${trKey}|${trLabel}|${anySpeaking ? 1 : 0}`;
      if (sig === netDiagSig) return;
      netDiagSig = sig;
      if (refs.rtt) {
        const rtTxt = isHost ? '房主 0ms' : (rttVal != null ? `${rttVal}ms` : '--ms');
        if (refs.rtt.textContent !== rtTxt) refs.rtt.textContent = rtTxt;
        if (refs.rtt.className !== rttCls) refs.rtt.className = rttCls;
      }
      if (refs.jit) {
        const jtTxt = `±${jitVal}`;
        if (refs.jit.textContent !== jtTxt) refs.jit.textContent = jtTxt;
      }
      if (refs.loss) {
        const lsTxt = `${lossVal.toFixed(lossVal > 0 && lossVal < 10 ? 1 : 0)}%`;
        if (refs.loss.textContent !== lsTxt) refs.loss.textContent = lsTxt;
        refs.loss.classList.toggle('bad', lossVal >= 3);
      }
      if (refs.tr) {
        if (refs.tr.textContent !== trLabel) refs.tr.textContent = trLabel;
        const trCls = `nd-tr ${trKey}`;
        if (refs.tr.className !== trCls) refs.tr.className = trCls;
      }
      if (refs.spk) refs.spk.classList.toggle('speaking', anySpeaking);
    },

    updateTimeoutBanner(g) {
      if (!E.timeoutBanner) return;
      const left = Math.max(0, Number(g && g.timeoutLeft) || 0);
      const on = left > 0.05;
      show('timeoutBanner', on);
      if (!on) { timeoutSig = ''; return; }
      let refs = E.timeoutBanner._toRefs;
      if (!refs) {
        refs = {};
        E.timeoutBanner.querySelectorAll('[data-r]').forEach((el) => { refs[el.dataset.r] = el; });
        E.timeoutBanner._toRefs = refs;
      }
      const team = g.timeoutTeam === 'CT' || g.timeoutTeam === 'T' ? g.timeoutTeam : '';
      const isHost = !g.net || (typeof Lobby !== 'undefined' && Lobby.role === 'host');
      const secs = Math.ceil(left);
      const sig = `${team}|${secs}|${isHost ? 1 : 0}`;
      if (sig === timeoutSig) return;
      timeoutSig = sig;
      if (refs.title) {
        const tTxt = team ? `战术暂停 · ${team}` : '战术暂停';
        if (refs.title.textContent !== tTxt) refs.title.textContent = tTxt;
      }
      if (refs.time) {
        const sTxt = `${secs}s`;
        if (refs.time.textContent !== sTxt) refs.time.textContent = sTxt;
      }
      if (refs.cancel) refs.cancel.classList.toggle('hidden', !isHost);
    },

    updateV5Modules(g) {
      // 1. Live-Fire Test Range Banner (军械实弹试射)
      const isTF = !!g.isTestFire;
      show('testFireBanner', isTF);
      if (isTF) {
        const w = g.player && g.player.weapon && g.player.weapon.def;
        const wName = w ? w.name : '';
        const sig = wName;
        if (sig !== testFireSig) {
          testFireSig = sig;
          setHTML(
            'testFireBanner',
            `<span class="tf-dot"></span><strong>军械实弹试射</strong>${wName ? `<span>${esc(wName)}</span>` : ''}<span class="tf-sep">·</span><span>右键真 3D 开镜 · F 检视 · 按 <kbd>Esc</kbd> 瞬间返回军械工坊</span>`,
          );
        }
      }

      // 2. Parkour HUD (持久化骨架 DOM 原地更新，杜绝 60Hz innerHTML 重建触发 backdrop-filter 闪烁)
      const pk = (typeof Parkour !== 'undefined' && Parkour.getHudState) ? Parkour.getHudState() : { active: false };
      show('parkourHud', !!pk.active);
      if (pk.active && E.parkourHud) {
        const isIw = !!pk.isIwanna;
        E.parkourHud.classList.toggle('is-iwanna', isIw);
        const k = pk.keys || {};
        const dMs = pk.splitDeltaMs;
        const stageNum = pk.stage || 0;
        const stageTotal = pk.stageTotal || (isIw ? 7 : 6);
        const stageName = isIw ? '' : (pk.stageName || '');
        const totalCp = pk.totalCheckpoints || 15;
        const rawCpName = isIw ? '' : String(pk.cpName || '').replace(/^\d+\s*[·\-:]\s*/, '').trim();
        const lj = !isIw && pk.lastLj && pk.lastLj.distUnits > 0 ? pk.lastLj : null;
        const iwDeaths = pk.deaths || 0;
        const djReady = pk.doubleJumpReady !== false;

        let refs = E.parkourHud._pkRefs;
        if (!refs) {
          E.parkourHud.innerHTML =
            `<div class="pk-top">` +
            `<div class="pk-timer-box"><span class="pk-time" data-r="time">00:00.000</span><span class="pk-delta hidden" data-r="delta"></span><span class="pk-pb" data-r="pb">PB --:--.---</span></div>` +
            `<div class="pk-cp"><span class="pk-stage hidden" data-r="stage"></span><div class="pk-cp-line"><span class="pk-cp-num">CP <b data-r="cp">0/15</b></span><span class="pk-cp-sep hidden" data-r="cpSep">·</span><span class="pk-cp-name hidden" data-r="cpName"></span></div></div>` +
            `</div>` +
            `<div class="pk-weekly hidden" data-r="wkBar"><span class="pk-wk-tag" data-r="wkTag">WEEKLY</span><span class="pk-wk-delta" data-r="wkDelta">±0.000s</span><span class="pk-wk-splits" data-r="wkSplits"></span><span class="pk-wk-status" data-r="wkStatus"></span></div>` +
            `<div class="pk-coop hidden" data-r="coopBar"><span class="pk-coop-lbl">好友协作</span><span class="pk-coop-peers" data-r="coopPeers"></span></div>` +
            `<div class="pk-lj-toast hidden" data-r="lj"><span class="pk-lj-badge">LJ</span><strong data-r="ljDist"></strong><span data-r="ljSub"></span></div>` +
            `<div class="pk-bottom">` +
            `<div class="pk-speed"><strong data-r="spd">0</strong><span data-r="peak">u/s · 峰值 0</span><span class="pk-chip hidden" data-r="surf"></span><span class="pk-chip iw-deaths hidden" data-r="deaths">💀 0</span><span class="pk-chip iw-dj ready hidden" data-r="dj">●</span></div>` +
            `<div class="pk-keys-vis">` +
            `<div class="pk-krow"><i></i><kbd data-r="kw">W</kbd><i></i></div>` +
            `<div class="pk-krow"><kbd data-r="ka">A</kbd><kbd data-r="ks">S</kbd><kbd data-r="kd">D</kbd></div>` +
            `<div class="pk-krow wide"><kbd data-r="kc">C</kbd><kbd class="sp" data-r="ksp">SPACE</kbd></div>` +
            `</div>` +
            `<div class="pk-hints hidden" data-r="hints"></div>` +
            `</div>`;
          refs = {};
          E.parkourHud.querySelectorAll('[data-r]').forEach((el) => { refs[el.dataset.r] = el; });
          E.parkourHud._pkRefs = refs;
          parkourSig = '';
        }
        const setT = (el, txt) => { if (el && el.textContent !== txt) el.textContent = txt; };
        // 毫秒计时文本按 30Hz 节流刷新，避免 240Hz 反复重排/重绘 WebGL 顶层合成层
        const nowPerf = typeof performance !== 'undefined' ? performance.now() : 0;
        const pkTimerForce = pk.state !== 'running' || (E.parkourHud._pkLastCp !== pk.cpIndex);
        if (pkTimerForce || (nowPerf - (E.parkourHud._pkTimeTs || 0)) >= 33) {
          E.parkourHud._pkTimeTs = nowPerf;
          E.parkourHud._pkLastCp = pk.cpIndex;
          setT(refs.time, pk.formattedTime || '00:00.000');
          if (refs.wkBar) {
            const isWk = !!pk.weeklyMode;
            refs.wkBar.classList.toggle('hidden', !isWk);
            if (isWk) {
              const evTitle = (pk.weeklyEvent && (pk.weeklyEvent.weekId ? `${pk.weeklyEvent.weekId} · ${pk.weeklyEvent.title || '周赛'}` : pk.weeklyEvent.title)) || '每周竞速挑战';
              setT(refs.wkTag, evTitle);
              const liveD = pk.liveDeltaMs;
              const deltaTxt = liveD == null
                ? '±0.000s'
                : (liveD === 0 ? '±0.000s' : `${liveD > 0 ? '+' : '-'}${(Math.abs(liveD) / 1000).toFixed(3)}s`);
              setT(refs.wkDelta, deltaTxt);
              if (refs.wkDelta) {
                refs.wkDelta.classList.toggle('ahead', liveD != null && liveD <= 0);
                refs.wkDelta.classList.toggle('behind', liveD != null && liveD > 0);
              }
              const spCount = Array.isArray(pk.splits) ? Math.max(0, pk.splits.length - 1) : (pk.cpIndex || 0);
              setT(refs.wkSplits, `分段 ${spCount}/${totalCp}`);
              setT(refs.wkStatus, pk.weeklyStatus || '');
            }
          }
          if (refs.coopBar) {
            const isCoop = !!pk.coopMode;
            refs.coopBar.classList.toggle('hidden', !isCoop);
            if (isCoop) {
              const peers = Array.isArray(pk.coopPeers) ? pk.coopPeers : [];
              const peerTxt = peers.length
                ? peers.slice(0, 4).map((p) => `${p.name} CP ${p.cpIndex}/${p.total}`).join(' · ')
                : '等待好友同步检查点…';
              setT(refs.coopPeers, peerTxt);
            }
          }
        }
        setT(refs.pb, `PB ${pk.pbFormatted || '--:--.---'}`);
        if (refs.delta) {
          const hasD = dMs != null;
          refs.delta.classList.toggle('hidden', !hasD);
          if (hasD) {
            refs.delta.classList.toggle('ahead', dMs <= 0);
            refs.delta.classList.toggle('behind', dMs > 0);
            setT(refs.delta, `${dMs <= 0 ? '-' : '+'}${(Math.abs(dMs) / 1000).toFixed(3)}s`);
          }
        }
        if (refs.stage) {
          refs.stage.classList.toggle('hidden', !(stageNum > 0));
          if (stageNum > 0) setT(refs.stage, `Stage ${stageNum}/${stageTotal}${stageName ? ' · ' + stageName : ''}`);
        }
        setT(refs.cp, `${pk.cpIndex || 0}/${totalCp}`);
        if (refs.cpSep) refs.cpSep.classList.toggle('hidden', !rawCpName);
        if (refs.cpName) {
          refs.cpName.classList.toggle('hidden', !rawCpName);
          if (rawCpName) setT(refs.cpName, rawCpName);
        }
        if (refs.lj) {
          refs.lj.classList.toggle('hidden', !lj);
          if (lj) {
            const tierCls = `pk-lj-toast tier-${String(lj.tier || 'normal').toLowerCase()}`;
            if (refs.lj.className !== tierCls) refs.lj.className = tierCls;
            setT(refs.ljDist, `${lj.distUnits.toFixed(1)} u`);
            setT(refs.ljSub, `预加速 ${Math.round(lj.preSpeed || 0)} · 峰值 ${Math.round(lj.maxSpeed || 0)} u/s`);
          }
        }
        setT(refs.spd, String(pk.speedU || 0));
        setT(refs.peak, `u/s · 峰值 ${pk.peakSpeedU || 0}`);
        if (refs.surf) {
          const stTxt = pk.onSurf ? 'SURF 滑翔' : (pk.onLadder ? '攀爬梯' : '');
          refs.surf.classList.toggle('hidden', !stTxt);
          if (stTxt) {
            refs.surf.classList.toggle('surf', !!pk.onSurf);
            refs.surf.classList.toggle('lad', !pk.onSurf && !!pk.onLadder);
            setT(refs.surf, stTxt);
          }
        }
        if (refs.deaths) {
          refs.deaths.classList.toggle('hidden', !isIw);
          if (isIw) setT(refs.deaths, `💀 ${iwDeaths}`);
        }
        if (refs.dj) {
          refs.dj.classList.toggle('hidden', !isIw);
          if (isIw) {
            refs.dj.classList.toggle('ready', djReady);
            refs.dj.classList.toggle('cd', !djReady);
            setT(refs.dj, djReady ? '●' : '○');
          }
        }
        if (refs.kw) refs.kw.classList.toggle('on', !!k.w);
        if (refs.ka) refs.ka.classList.toggle('on', !!k.a);
        if (refs.ks) refs.ks.classList.toggle('on', !!k.s);
        if (refs.kd) refs.kd.classList.toggle('on', !!k.d);
        if (refs.kc) refs.kc.classList.toggle('on', !!k.c);
        if (refs.ksp) refs.ksp.classList.toggle('on', !!k.space);
        if (refs.hints) {
          refs.hints.classList.toggle('hidden', isIw);
          if (!isIw) setT(refs.hints, 'E 存点 · R 回点 · T 重开');
        }
      }

      // 2b. 3D I Wanna 纯净 GAME OVER 覆盖层（零文字提示与剧透）
      const iwDeath = pk.active && pk.isIwanna && pk.trollDeath && pk.trollDeath.active ? pk.trollDeath : null;
      show('iwannaDeath', !!iwDeath);
      if (iwDeath) {
        const dCount = iwDeath.deaths != null ? iwDeath.deaths : (pk.deaths || 0);
        const dTitle = iwDeath.title || 'GAME OVER';
        const dSig = `${dTitle}|${dCount}`;
        if (dSig !== iwannaDeathSig) {
          iwannaDeathSig = dSig;
          setHTML(
            'iwannaDeath',
            `<div class="iw-flash" aria-hidden="true"></div>` +
            `<div class="iw-card">` +
            `<div class="iw-title">${esc(dTitle)}</div>` +
            `<div class="iw-hint"><kbd>R</kbd> <span class="iw-cnt">💀 ${dCount}</span></div>` +
            `</div>`,
          );
          if (E.iwannaDeath) {
            E.iwannaDeath.classList.remove('pop');
            void E.iwannaDeath.offsetWidth;
            E.iwannaDeath.classList.add('pop');
          }
        }
      } else {
        iwannaDeathSig = '';
      }

      // I Wanna 模式严禁任何文字提示胶囊
      show('iwannaToast', false);
      iwannaToastSig = '';

      // 3. Zombie HUD + Knife Arena Bar (FunModes)
      const fm = (typeof FunModes !== 'undefined' && FunModes.getHudState) ? FunModes.getHudState(g) : null;
      const zb = fm && fm.zombie && fm.zombie.active ? fm.zombie : null;
      show('zombieHud', !!zb);
      if (zb) {
        const sig = `${zb.phase}|${zb.setupTimeLeft}|${zb.humansAlive}|${zb.zombiesAlive}|${zb.playerRole}|${zb.rageActive ? zb.rageTimeLeft : zb.rageCooldown}|${zb.canBecomeHero ? 1 : 0}|${zb.supplyActive ? 1 : 0}|${zb.dmgBuff}`;
        if (sig !== zombieSig) {
          zombieSig = sig;
          const parts = [];
          if (zb.phase === 'setup') {
            parts.push(`<div class="zb-countdown">异变倒计时 <b>${zb.setupTimeLeft}s</b> · 抢占高台部署重火力！</div>`);
          }
          parts.push(
            `<div class="zb-counters">` +
            `<span class="zb-side hum">人类幸存 <b>${zb.humansAlive}</b></span>` +
            `<span class="zb-sep">VS</span>` +
            `<span class="zb-side inf">异变体 <b>${zb.zombiesAlive}</b></span>` +
            `</div>`,
          );
          if (zb.supplyActive) {
            parts.push('<div class="zb-alert supply">空投重火箱已投放 · 拾取补满弹药与 1.35× 增伤！</div>');
          }
          if (zb.dmgBuff > 1.05 && zb.playerRole !== 'zombie' && zb.playerRole !== 'mother') {
            parts.push(`<div class="zb-buff">火力士气增伤 ${Math.round((zb.dmgBuff - 1) * 100)}%</div>`);
          }
          if (zb.canBecomeHero) {
            parts.push('<div class="zb-hero-prompt">最终幸存者 · 按 <kbd>E</kbd> 觉醒「终极赤霄剑圣」</div>');
          }
          if (zb.playerRole === 'mother' || zb.playerRole === 'zombie') {
            const pct = zb.rageActive
              ? Math.min(100, (zb.rageTimeLeft / 4) * 100)
              : (zb.rageReady ? 100 : Math.max(0, 100 - (zb.rageCooldown / 14) * 100));
            const label = zb.rageActive
              ? `嗜血暴走激活 · ${zb.rageTimeLeft.toFixed(1)}s`
              : (zb.rageReady ? '按 G 释放「嗜血暴走」加速减伤' : `嗜血暴走冷却 ${zb.rageCooldown}s`);
            parts.push(
              `<div class="zb-skill${zb.rageActive ? ' active' : zb.rageReady ? ' ready' : ''}">` +
              `<div class="zb-sk-lbl">${esc(label)}</div>` +
              `<div class="zb-sk-bar"><i style="width:${pct.toFixed(1)}%"></i></div>` +
              `</div>`,
            );
          }
          setHTML('zombieHud', parts.join(''));
        }
      }

      const ka = fm && fm.knifeArena && fm.knifeArena.active ? fm.knifeArena : null;
      show('knifeBar', !!ka);
      if (ka) {
        const sig = ka.currentMelee + '|' + (ka.meleeList ? ka.meleeList.length : 0);
        if (sig !== knifeBarSig) {
          knifeBarSig = sig;
          setHTML(
            'knifeBar',
            (ka.meleeList || []).map((m) => `<span class="kb-item${m.active ? ' on' : ''}"><kbd>${m.key}</kbd>${esc(m.name)}</span>`).join(''),
          );
        }
      }

      // 3b. Batch 5 (M01–M05) 独立模式专属 HUD 条 (#modeV9Hud)
      api.updateModeV9Hud(g);

      // 4. Killcam + Medal Banner + Post-Match 3D MVP (KillcamMVP)
      const km = (typeof KillcamMVP !== 'undefined' && KillcamMVP.getState) ? KillcamMVP.getState() : null;

      // 4a. Killcam HUD（持久化骨架 DOM 原地更新，保持跳过/观看按钮节点稳定，杜绝点击丢事件与每帧 innerHTML 重建）
      const kc = km && km.killcam && (km.killcam.available || km.killcam.active) ? km.killcam : null;
      show('killcamHud', !!kc);
      if (kc && E.killcamHud) {
        let refs = E.killcamHud._kcRefs;
        if (!refs) {
          E.killcamHud.innerHTML =
            `<div class="kc-bar prompt" data-r="bar">` +
            `<span class="kc-rec hidden" data-r="rec">● REC 击杀回放</span>` +
            `<span class="kc-info"><span data-r="prefix">击杀者：</span><b data-r="killer"></b><span data-r="weapon"></span> <i class="kc-hs hidden" data-r="hs">爆头</i></span>` +
            `<div class="kc-prog hidden" data-r="prog"><i data-r="fill"></i></div>` +
            `<button type="button" class="mini primary" data-r="btn" data-kc-act="play"></button>` +
            `</div>`;
          refs = {};
          E.killcamHud.querySelectorAll('[data-r]').forEach((el) => { refs[el.dataset.r] = el; });
          E.killcamHud._kcRefs = refs;
          killcamSig = '';
        }
        const setT = (el, txt) => { if (el && el.textContent !== txt) el.textContent = txt; };
        const isPlaying = !!kc.active;
        const teamCls = kc.killerTeam === 'CT' ? 'cCT' : 'cT';
        if (refs.bar) {
          refs.bar.classList.toggle('playing', isPlaying);
          refs.bar.classList.toggle('prompt', !isPlaying);
        }
        if (refs.rec) refs.rec.classList.toggle('hidden', !isPlaying);
        if (refs.prefix) {
          refs.prefix.classList.toggle('hidden', isPlaying);
          if (!isPlaying) setT(refs.prefix, '击杀者：');
        }
        if (refs.killer) {
          refs.killer.classList.toggle('cCT', teamCls === 'cCT');
          refs.killer.classList.toggle('cT', teamCls === 'cT');
          setT(refs.killer, String(kc.killerName || ''));
        }
        setT(refs.weapon, ` · ${kc.weaponName || ''}`);
        if (refs.hs) refs.hs.classList.toggle('hidden', !(isPlaying && kc.hs));
        if (refs.prog) refs.prog.classList.toggle('hidden', !isPlaying);
        if (isPlaying && refs.fill) {
          const fillW = (clamp(Number(kc.progress) || 0, 0, 1) * 100).toFixed(1) + '%';
          if (refs.fill.style.width !== fillW) refs.fill.style.width = fillW;
        }
        if (refs.btn) {
          const act = isPlaying ? 'skip' : 'play';
          if (refs.btn.dataset.kcAct !== act) refs.btn.dataset.kcAct = act;
          refs.btn.classList.toggle('primary', !isPlaying);
          setT(refs.btn, isPlaying ? '按 R / 空格跳过' : `击杀回放 · 按 R 观看 (${Math.ceil(kc.promptTimeLeft)}s)`);
        }
      }

      // 4b. Killstreak & Medal Glowing Banner
      const mb = km && km.banner ? km.banner : null;
      show('medalBanner', !!mb);
      if (mb && E.medalBanner) {
        const sig = `${mb.id}|${mb.title}|${mb.subtitle}`;
        if (sig !== medalSig) {
          medalSig = sig;
          E.medalBanner.style.setProperty('--mb-col', mb.color || '#f59e0b');
          setHTML(
            'medalBanner',
            `<div class="mb-inner"><div class="mb-glow"></div><div class="mb-title">${esc(mb.title)}</div>${mb.subtitle ? `<div class="mb-sub">${esc(mb.subtitle)}</div>` : ''}</div>`,
          );
          E.medalBanner.classList.remove('pop');
          void E.medalBanner.offsetWidth;
          E.medalBanner.classList.add('pop');
        }
      } else {
        medalSig = '';
      }

      // 4c. Post-Match 3D MVP Transparent Cinematic Overlay (R06 + C04 + R02)
      const mvp = km && km.mvp && km.mvp.active ? km.mvp : null;
      show('mvpOverlay', !!mvp);
      if (mvp) {
        const isNet = !!g.net;
        const canRematch = !isNet || (typeof Lobby !== 'undefined' && Lobby.role === 'host');
        const summary = mvp.summary || (typeof KillcamMVP !== 'undefined' && KillcamMVP.buildPostMatchSummary ? KillcamMVP.buildPostMatchSummary(g) : null);
        // R06 (#14): 仅展示本机玩家的个人 XP/军衔晋升/解锁，旁观与客端绝不显示房主个人摘要
        const isSpectatorViewer = !!(g.spectating || g.spectatorOnly || !g.player || g.player.isSpectator);
        const localViewerId = g.player ? String(g.player.pid != null ? g.player.pid : (g.player.id != null ? g.player.id : 'local')) : '';
        let personalProg = null;
        if (!isSpectatorViewer) {
          if (g.personalPostMatchSummary && typeof g.personalPostMatchSummary === 'object') {
            personalProg = g.personalPostMatchSummary;
          } else if (g.localPersonalSummary && typeof g.localPersonalSummary === 'object') {
            personalProg = g.localPersonalSummary;
          } else if (summary) {
            if (summary.personal && typeof summary.personal === 'object' && (!summary.personal.ownerId || String(summary.personal.ownerId) === localViewerId)) {
              personalProg = summary.personal;
            } else if (summary.personalByPid && localViewerId && summary.personalByPid[localViewerId]) {
              personalProg = summary.personalByPid[localViewerId];
            } else if (!g.isClient || summary.isLocalPersonal || (summary.ownerId != null && String(summary.ownerId) === localViewerId)) {
              personalProg = summary;
            }
          }
        }
        const myXpGain = personalProg ? Math.max(0, Number(personalProg.xpGain || 0)) : 0;
        const myUnlocks = personalProg && Array.isArray(personalProg.unlocks) ? personalProg.unlocks : [];
        const mvCounts = mapVoteState && mapVoteState.counts ? Object.values(mapVoteState.counts).join(',') : '';
        const mvRem = mapVoteState && mapVoteState.endsAt ? Math.max(0, Math.ceil((mapVoteState.endsAt - Date.now()) / 1000)) : 0;
        const musicPlaying = typeof Sound !== 'undefined' && Sound.isMvpMusicPlaying ? Sound.isMvpMusicPlaying() : false;
        const musicMuted = !!(typeof Settings !== 'undefined' && Settings.data && Settings.data.mvpMusicMute);
        const sig = `${mvp.name}|${mvp.title}|${mvp.weaponName}|${mvp.skinName}|${mvp.kills}/${mvp.deaths}|${canRematch ? 1 : 0}|${mapVoteState ? mapVoteState.winner : ''}|${mapVoteState ? mapVoteState.myVote : ''}|${mvCounts}|${mvRem}|${musicPlaying ? 1 : 0}|${musicMuted ? 1 : 0}|${summary ? (summary.score.CT + ':' + summary.score.T) : ''}|${myXpGain}:${myUnlocks.length}:${isSpectatorViewer ? 1 : 0}`;
        if (sig !== mvpSig) {
          mvpSig = sig;
          const tCls = mvp.team === 'CT' ? 'cCT' : 'cT';
          const skinTxt = mvp.skinName && mvp.skinId !== 'default' ? ` · ${esc(mvp.skinName)}` : '';
          const mapVoteHtml = buildMapVoteHtml(canRematch);
          const rematchLabel = isNet ? '继续组队 · 立即开始下一局' : '立即开始下一局';

          // Result Banner (handling draws cleanly)
          const resBanner = summary
            ? (summary.draw
              ? `<div class="mvp-res draw">平局 DRAW · ${summary.score.CT} : ${summary.score.T}</div>`
              : `<div class="mvp-res ${summary.winnerTeam === 'CT' ? 'cCT' : 'cT'}">${summary.winnerTeam === 'CT' ? '反恐精英 CT 获胜' : '恐怖分子 T 获胜'} · ${summary.score.CT} : ${summary.score.T}</div>`)
            : '';

          // Per-round win/loss timeline bar
          const roundPipsHtml = summary && Array.isArray(summary.perRoundHistory) && summary.perRoundHistory.length
            ? `<div class="mvp-rounds" aria-label="逐回合胜负记录">${summary.perRoundHistory.map((r, idx) => {
                const winT = (r && (r.winner || r.winnerTeam)) || '';
                const rsn = String((r && r.reason) || '').toLowerCase();
                const ico = rsn.includes('defuse') ? '✂' : (rsn.includes('bomb') || rsn.includes('explode') ? '💣' : (rsn.includes('time') ? '⏱' : '✕'));
                const cls = winT === 'CT' ? 'ct' : (winT === 'T' ? 't' : 'draw');
                return `<span class="mvp-pip ${cls}" title="第 ${idx + 1} 回合 · ${esc(winT || '平局')} (${esc(rsn || '胜出')})">${ico}</span>`;
              }).join('')}</div>`
            : '';

          // Award callouts: Best Kills, Best Assists, Best Damage
          const awards = [];
          const awardVal = (obj, field) => {
            if (!obj) return 0;
            const v = obj.value != null ? Number(obj.value) : Number(obj[field] || 0);
            return Number.isFinite(v) ? v : 0;
          };
          if (summary && summary.topKills) awards.push(`<span class="mvp-award">最佳击杀 <b>${esc(summary.topKills.name)}</b> ${awardVal(summary.topKills, 'kills')}</span>`);
          if (summary && summary.topAssists) awards.push(`<span class="mvp-award">最佳助攻 <b>${esc(summary.topAssists.name)}</b> ${awardVal(summary.topAssists, 'assists')}</span>`);
          if (summary && summary.topDamage) awards.push(`<span class="mvp-award">最佳伤害 <b>${esc(summary.topDamage.name)}</b> ${Math.round(awardVal(summary.topDamage, 'damage'))}</span>`);
          const awardsHtml = awards.length ? `<div class="mvp-awards">${awards.join('')}</div>` : '';

          // Both-team lineup summary cards (bots, disconnected players handled cleanly)
          const renderLineup = (teamKey, list) => {
            if (!Array.isArray(list) || !list.length) return '';
            const rows = list.map((p) => {
              const tags = [];
              if (p.isBot) tags.push('<i class="lu-tag bot">[BOT]</i>');
              if (p.disconnected) tags.push('<i class="lu-tag dc">掉线</i>');
              return `<div class="lu-row${p.disconnected ? ' is-dc' : ''}">` +
                `<span class="lu-name">${esc(p.name)}${tags.join('')}</span>` +
                `<span class="lu-kda">${p.kills}/${p.assists}/${p.deaths}</span>` +
                `<span class="lu-dmg">${p.damage}</span>` +
                `</div>`;
            }).join('');
            return `<div class="lu-col ${teamKey.toLowerCase()}"><div class="lu-head">${teamKey === 'CT' ? '反恐精英 CT' : '恐怖分子 T'}</div>${rows}</div>`;
          };
          const lineupHtml = summary && summary.teams
            ? `<div class="mvp-lineup">${renderLineup('CT', summary.teams.CT)}${renderLineup('T', summary.teams.T)}</div>`
            : '';

          // XP progress & newly unlocked items (strictly local player personal summary only — never host's for guest/spectator)
          const lvName = (lv) => (lv && typeof lv === 'object' ? String(lv.name || '') : (lv != null ? String(lv) : ''));
          const lvTier = (lv) => (lv && typeof lv === 'object' && Number.isFinite(Number(lv.tier)) ? Number(lv.tier) : null);
          const beforeName = personalProg ? lvName(personalProg.levelBefore) : '';
          const afterName = personalProg ? lvName(personalProg.levelAfter) : '';
          const beforeTier = personalProg ? lvTier(personalProg.levelBefore) : null;
          const afterTier = personalProg ? lvTier(personalProg.levelAfter) : null;
          const promoted = Boolean(
            (afterTier != null && beforeTier != null && afterTier > beforeTier) ||
            (afterName && beforeName && afterName !== beforeName)
          );
          const xpHtml = personalProg && (myXpGain > 0 || myUnlocks.length > 0)
            ? `<div class="mvp-prog">` +
              (myXpGain > 0 ? `<span class="mvp-xp">+${Math.round(myXpGain)} XP${promoted && afterName ? ` · 晋升 ${esc(afterName)}` : ''}</span>` : '') +
              (myUnlocks.length ? `<div class="mvp-unlocks">新解锁：${myUnlocks.map((u) => `<span class="mvp-ul-pill">${esc(typeof u === 'string' ? u : (u.name || u.title || u.id))}</span>`).join('')}</div>` : '') +
              `</div>`
            : '';

          // Utility contribution summary (R02)
          const utilHtml = api.buildUtilitySummaryHtml(g, summary && summary.utilityStats);

          // MVP Music Kit banner + Skip / Mute controls (C04)
          const kitLabel = mvp.mvpMusicKitName || '沙暴凯旋';
          const musicBarHtml = `<div class="mvp-music-bar">` +
            `<span class="mvp-music-lbl">♪ MVP 音乐盒：<b>${esc(kitLabel)}</b>${musicMuted ? '（已静音）' : ''}</span>` +
            `<div class="mvp-music-btns">` +
            (musicPlaying ? `<button type="button" class="mini" data-pm-act="skip-music">跳过音乐</button>` : '') +
            `<button type="button" class="mini" data-pm-act="mute-music">${musicMuted ? '取消屏蔽音乐' : '屏蔽 MVP 音乐'}</button>` +
            `</div></div>`;

          setHTML(
            'mvpOverlay',
            `<div class="mvp-cinematic">` +
            `<div class="mvp-top-tag">MATCH MVP · 赛后荣耀特写</div>` +
            `<div class="mvp-card mvp-card-r06">` +
            `${resBanner}` +
            `<div class="mvp-title-badge">${esc(mvp.title || '全场 MVP')}${mvp.isBot ? ' [BOT]' : ''}${mvp.disconnected ? ' · 掉线' : ''}</div>` +
            `<div class="mvp-name ${tCls}">${esc(mvp.name)}</div>` +
            `<div class="mvp-wep">${esc(mvp.weaponName || '')}${skinTxt}</div>` +
            `<div class="mvp-stats">` +
            `<span><b>${mvp.kills || 0}</b> 击杀</span>` +
            `<span><b>${mvp.assists || 0}</b> 助攻</span>` +
            `<span><b>${mvp.deaths || 0}</b> 阵亡</span>` +
            `<span><b>${mvp.headshots || 0}</b> 爆头</span>` +
            `<span><b>${mvp.damage || 0}</b> 输出</span>` +
            `</div>` +
            `${musicBarHtml}` +
            `${roundPipsHtml}` +
            `${awardsHtml}` +
            `${lineupHtml}` +
            `${xpHtml}` +
            `${utilHtml}` +
            `${mapVoteHtml}` +
            `<div class="mvp-actions">` +
            `<button type="button" class="mini" data-pm-act="replay-timeline">回合雷达复盘</button>` +
            (canRematch ? `<button type="button" class="primary" data-pm-act="rematch">${rematchLabel}</button>` : '') +
            `<button type="button" data-pm-act="menu">${isNet ? '返回联机大厅' : '返回战术大厅'}</button>` +
            `</div>` +
            `</div>` +
            `</div>`,
          );
        }
      }
    },

    updateArmsRace(g, a) {
      const md = g.mode;
      const on = md.id === 'armsrace';
      show('arBar', on);
      if (!on) return;
      const ladder = (md.ladder && md.ladder.length) ? md.ladder : (typeof ARMS_RACE_LADDER !== 'undefined' ? ARMS_RACE_LADDER : []);
      const total = ladder.length || 12;
      const kpl = md.killsPerLevel || 2;
      const lvl = clamp(a.arLevel || 0, 0, total - 1);
      const isFinal = lvl === total - 1;
      const curId = ladder[lvl];
      const nextId = !isFinal ? ladder[lvl + 1] : null;
      const curName = isFinal ? '黄金爪子刀' : ((WEAPONS[curId] && WEAPONS[curId].name) || curId || '');
      const nextName = nextId ? ((WEAPONS[nextId] && WEAPONS[nextId].name) || nextId) : '';
      const prog = clamp(a.arProgress || 0, 0, kpl);
      let pips = '';
      for (let i = 0; i < kpl; i++) pips += `<i class="${i < prog ? 'on' : ''}"></i>`;
      let lead = typeof md.leader === 'function' ? md.leader() : null;
      if (!lead && g.actors && g.actors.length) {
        const top = g.actors.slice().sort((x, y) => ((y.arLevel || 0) - (x.arLevel || 0)) || ((y.arProgress || 0) - (x.arProgress || 0)) || (y.kills - x.kills))[0];
        if (top) lead = { name: top.name, team: top.team, level: top.arLevel || 0, total };
      }
      const leadHtml = lead
        ? `<span class="ar-lead">领跑：<b class="c${esc(lead.team)}">${esc(lead.name)}</b> ${Math.min(total, (lead.level || 0) + 1)}/${lead.total || total}</span>`
        : '';
      const nextHtml = isFinal
        ? '<span class="ar-next">近战击杀终结比赛</span>'
        : `<span class="ar-next">下阶：${esc(nextName)}</span>`;
      setHTML('arBar', `<span class="ar-tier">第 ${lvl + 1}/${total} 阶</span><span class="ar-wep${isFinal ? ' gold' : ''}">${esc(curName)}</span><span class="ar-pips">${pips}</span>${nextHtml}${leadHtml}`);
    },

    updateCombatSummary(g) {
      const P = g.player, md = g.mode;
      const want = !g.over && (!P.alive || md.phase === 'post') && typeof g.getCombatSummary === 'function';
      if (!want) { show('dmgSummary', false); return; }
      const cs = g.getCombatSummary();
      const given = (cs && Array.isArray(cs.given)) ? cs.given.slice(0, 4) : [];
      const taken = (cs && Array.isArray(cs.taken)) ? cs.taken.slice(0, 4) : [];
      if (!given.length && !taken.length) { show('dmgSummary', false); return; }
      const cols = [];
      if (given.length) {
        const rows = given.map((r) => `<div class="ds-row"><span>对 <b class="c${esc(r.team)}">${esc(r.name)}</b>${r.dead ? '<i class="ds-ko">击杀</i>' : ''}</span><span class="ds-num given">${Math.round(r.dmg || 0)} (${r.hits || 0} 命中)</span></div>`).join('');
        cols.push(`<div class="ds-col"><h5>造成伤害</h5>${rows}</div>`);
      }
      if (taken.length) {
        const rows = taken.map((r) => `<div class="ds-row"><span>承受 <b class="c${esc(r.team)}">${esc(r.name)}</b></span><span class="ds-num taken">${Math.round(r.dmg || 0)} (${r.hits || 0} 命中)</span></div>`).join('');
        cols.push(`<div class="ds-col"><h5>承受伤害</h5>${rows}</div>`);
      }
      setHTML('dmgSummary', `<div class="ds-title">本回合交火复盘</div><div class="ds-grid">${cols.join('')}</div>`);
      show('dmgSummary', true);
    },

    updateRangePanel(g) {
      const md = g.mode;
      const on = md.id === 'range';
      show('rangePanel', on);
      if (!on) return;
      const hits = Array.isArray(md.sprayHits) ? md.sprayHits : [];
      const acc = md.sprayAcc != null ? Math.round(md.sprayAcc) : 100;
      setText('rpAcc', hits.length ? `精准度 ${acc}%` : '精准度 --');

      const last = hits.length ? hits[hits.length - 1] : null;
      const lastKey = last ? `${last.dx != null ? last.dx : (last.dxDeg || 0)},${last.dy != null ? last.dy : (last.dyDeg || 0)},${last.hit ? 1 : 0}` : '';
      const dpr = Math.min(2, devicePixelRatio || 1);
      const sSig = `${hits.length}|${lastKey}|${dpr}`;
      if (sSig !== spraySig && E.sctx) {
        spraySig = sSig;
        api.drawSprayCanvas(hits);
      }

      // 30s 极速反应 / 跟枪移动训练状态
      const ch = md.challenge || null;
      const tr = md.tracking || null;
      const best = (Settings.data && Settings.data.rangeBest) || { kills: 0, hsRate: 0, avgMs: 0 };
      let chHtml = '';
      if (tr && tr.active) {
        const tl = Math.max(0, tr.timeLeft != null ? tr.timeLeft : 0).toFixed(1);
        const trPct = tr.totalT > 0 ? Math.round((tr.onTargetT / tr.totalT) * 100) : Math.round(tr.acc || 0);
        chHtml = `<div class="rp-live">跟枪训练 · ${tl}s</div><div>锁定率 <b>${trPct}%</b> · 命中 ${tr.hits || 0}</div>`;
      } else if (ch && ch.active) {
        const tl = Math.max(0, ch.timeLeft != null ? ch.timeLeft : 0).toFixed(1);
        const hsRate = ch.kills > 0 ? Math.round((ch.headshots || 0) / ch.kills * 100) : 0;
        const avgMs = ch.reactCount > 0 ? Math.round((ch.reactSum / ch.reactCount) * 1000) + 'ms' : '--';
        chHtml = `<div class="rp-live">30s 挑战 · ${tl}s</div><div>击杀 <b>${ch.kills || 0}</b> · 爆头 ${hsRate}% · 反应 ${avgMs}</div>`;
      } else if (tr && tr.lastResult) {
        chHtml = `<div>上次跟枪：锁定 <b>${Math.round(tr.lastResult.acc || 0)}%</b> · 命中 ${tr.lastResult.hits || 0}</div>`;
      } else if (ch && ch.lastResult) {
        const lr = ch.lastResult;
        const lrHs = lr.hsRate != null ? Math.round(lr.hsRate) : 0;
        const lrMs = lr.avgMs != null && lr.avgMs > 0 ? Math.round(lr.avgMs) + 'ms' : '--';
        chHtml = `<div>上次：<b>${lr.kills || 0}</b> 杀 · 爆头 ${lrHs}% · ${lrMs}</div>`;
      } else {
        chHtml = '<div>按 <b>T</b> 30s 挑战 · 按 <b>M</b> 跟枪训练</div>';
      }
      if (best.kills > 0) {
        const bMs = best.avgMs > 0 ? `${Math.round(best.avgMs)}ms` : '--';
        chHtml += `<div class="rp-pb">最佳：${best.kills} 杀 · 爆头 ${Math.round(best.hsRate || 0)}% · ${bMs}</div>`;
      }
      setHTML('rpChallenge', chHtml);

      const staticOn = !!md.staticDummies;
      const impactsOn = md.showImpacts !== false;
      const trajOn = !!(md.showTraj || md.trajPreview);
      const trackOn = !!((tr && tr.active) || md.trackingMode);
      const hasLastNade = !!(md.lastNade || md.hasLastNade);
      setHTML(
        'rpBadges',
        `<span class="rp-badge${staticOn ? ' on' : ''}">J 靶标：${staticOn ? '静止' : '移动'}</span>` +
        `<span class="rp-badge${impactsOn ? ' on' : ''}">K 弹着：${impactsOn ? '开' : '关'}</span>` +
        `<span class="rp-badge${trajOn ? ' on' : ''}">H 抛物线：${trajOn ? '开' : '关'}</span>` +
        `<span class="rp-badge${trackOn ? ' on' : ''}">M 跟枪：${trackOn ? '开' : '关'}</span>` +
        (hasLastNade ? '<span class="rp-badge on">N 复投就绪</span>' : '')
      );

      // T02 急停十枪训练面板（签名缓存，无变化不重建 DOM）
      if (E.rpCounterStrafe && typeof CounterStrafeDrill !== 'undefined' && typeof CounterStrafeDrill.getState === 'function') {
        const st = CounterStrafeDrill.getState();
        const sum = (typeof CounterStrafeDrill.getSummary === 'function' ? CounterStrafeDrill.getSummary() : null) || st.summary || {};
        const shots = Array.isArray(sum.records) ? sum.records : (Array.isArray(st.shots) ? st.shots : []);
        const active = !!st.active;
        const targetN = Number(sum.maxShots || st.maxShots || st.targetShots || 10);
        const premature = Number(sum.prematureCount || 0);
        const hitRate = Number.isFinite(sum.hitRate) ? Math.round(sum.hitRate) : (shots.length ? Math.round((shots.filter((s) => s && s.hit).length / shots.length) * 100) : 0);
        const csKey = `${active ? 1 : 0}|${shots.length}/${targetN}|${premature}|${hitRate}|${shots.length ? (shots[shots.length - 1].state || '') + ':' + (shots[shots.length - 1].speed || 0) : ''}`;
        if (csKey !== csDrillSig) {
          csDrillSig = csKey;
          if (E.btnCsToggle) {
            E.btnCsToggle.textContent = active ? '停止 (U)' : (shots.length >= targetN ? '再练一轮 (U)' : '开始 (U)');
            E.btnCsToggle.classList.toggle('on', active);
          }
          if (E.rpCsStats) {
            const stateLbl = active ? '进行中' : (shots.length >= targetN ? '已完成' : '待开始');
            E.rpCsStats.textContent = `${stateLbl} ${shots.length}/${targetN} · 过早 ${premature} · 命中 ${shots.length ? hitRate + '%' : '--'}`;
          }
          if (E.rpCsLog) {
            const STATE_TAG = { counter_strafe: '急停', moving: '过早', airborne: '空中', crouch: '蹲姿', standing: '站射' };
            if (!shots.length) {
              E.rpCsLog.textContent = '';
            } else {
              E.rpCsLog.innerHTML = shots.slice(-10).map((s, idx) => {
                const tag = STATE_TAG[s.state] || s.state || '站射';
                const ms = Number.isFinite(s.intervalMs) ? `${Math.round(s.intervalMs)}ms` : '--';
                const spd = Number.isFinite(s.speedU) ? `${Math.round(s.speedU)}u` : (Number.isFinite(s.speed) ? `${Math.round(s.speed / U)}u` : '0u');
                const cls = s.state === 'counter_strafe' ? 'ok' : (s.state === 'moving' || s.state === 'airborne' ? 'bad' : 'neu');
                return `<div class="cs-row ${cls}"><span>#${idx + 1}</span><span>${esc(ms)}</span><span>${esc(spd)}</span><b>${esc(tag)}</b></div>`;
              }).join('');
            }
          }
        }
      }

      // T04 投掷书签列表（签名缓存，支持一键复位/重命名/删除及地图版本重校警告）
      if (E.rpNadeBmList && typeof NadeTrainer !== 'undefined' && typeof NadeTrainer.listBookmarks === 'function') {
        const mapId = (g.map && g.map.id) || 'dust';
        const curVer = typeof NadeTrainer.getMapVersion === 'function' ? NadeTrainer.getMapVersion(g.map || mapId) : undefined;
        const bms = NadeTrainer.listBookmarks(mapId, curVer) || [];
        const selId = NadeTrainer.getSelectedBookmarkId ? NadeTrainer.getSelectedBookmarkId() : '';
        const bmKey = `${mapId}|${curVer || ''}|${selId}|${bms.map((b) => `${b.id}:${b.name}:${b.nadeType}:${(b.needsRecalibration || (b.compatibility && b.compatibility.needsRecalibration)) ? 1 : 0}`).join(';')}`;
        if (bmKey !== nadeBmSig) {
          nadeBmSig = bmKey;
          if (!bms.length) {
            E.rpNadeBmList.innerHTML = '<div class="nb-empty">暂无书签 · 站位瞄准后点「保存点位」，按 N 原位复投</div>';
          } else {
            E.rpNadeBmList.innerHTML = bms.slice(0, 8).map((b) => {
              const needsRecal = Boolean(b.needsRecalibration || (b.compatibility && b.compatibility.needsRecalibration));
              const warn = needsRecal ? '<span class="nb-warn" title="地图版本已变更，建议重校点位">需重校</span>' : '';
              return `<div class="nb-row${b.id === selId ? ' on' : ''}">` +
                `<button type="button" class="nb-apply" data-nb-act="apply" data-nb-id="${esc(b.id)}" title="一键复位点位与视角">${esc(b.name)}${warn}</button>` +
                `<button type="button" class="mini nb-mini" data-nb-act="rename" data-nb-id="${esc(b.id)}" title="重命名">改</button>` +
                `<button type="button" class="mini nb-mini" data-nb-act="del" data-nb-id="${esc(b.id)}" title="删除">✕</button>` +
                `</div>`;
            }).join('');
          }
        }
      }

      // W01–W08 候选武器靶场验证台快捷装备条
      if (E.rpWeaponsV9List && typeof WeaponsV9 !== 'undefined' && Array.isArray(WeaponsV9.IDS)) {
        const curWid = (g && g.player && g.player.weapon && g.player.weapon.id) || '';
        const v9Key = `${curWid}|${WeaponsV9.IDS.join(',')}`;
        if (v9Key !== rangeV9Sig) {
          rangeV9Sig = v9Key;
          E.rpWeaponsV9List.innerHTML = WeaponsV9.IDS.map((wid) => {
            const ic = typeof WeaponsV9.getWeaponIcon === 'function' ? WeaponsV9.getWeaponIcon(wid) : null;
            const wDef = typeof WEAPONS !== 'undefined' ? WEAPONS[wid] : null;
            const lbl = (ic && (ic.short || ic.label)) || (wDef && (wDef.short || wDef.name)) || wid;
            const code = (ic && ic.code) || '';
            const onCls = curWid === wid ? ' on' : '';
            return `<button type="button" class="rp-v9-btn${onCls}" data-v9-equip="${esc(wid)}" title="一键试装 ${esc((wDef && wDef.name) || lbl)}"><span>${esc(lbl)}</span><span class="rp-v9-code">${esc(code)}</span></button>`;
          }).join('');
        }
      }
    },

    updateModeV9Hud(g) {
      if (!E.modeV9Hud) return;
      const md = g && g.mode;
      const v9Ids = ['heist', 'sniper_duel', 'domination', 'escape', 'prophunt'];
      const st = (md && v9Ids.includes(md.id) && typeof md.getHudState === 'function') ? md.getHudState() : null;
      const on = !!(st && st.active !== false && !g.over);
      show('modeV9Hud', on);
      if (!on) { modeV9Sig = ''; return; }
      const modeId = st.mode || md.id;
      E.modeV9Hud.classList.toggle('interactive', modeId === 'prophunt');
      let html = '';
      let sig = modeId + '|';
      if (modeId === 'heist') {
        const ct = Number(st.score && st.score.CT) || 0;
        const t = Number(st.score && st.score.T) || 0;
        const target = Number(st.targetCash) || 25000;
        const rawVault = String(st.vaultState || 'ready').trim().toLowerCase();
        const vault = (rawVault === 'opened' || rawVault === 'looted') ? 'empty' : rawVault;
        const vaultPct = Math.round(clamp(Number(st.vaultProgress) || 0, 0, 1) * 100);
        const vaultCd = Math.max(0, Math.ceil(Number(st.vaultRespawnLeft) || 0));
        const vaultLabel = vault === 'cracking'
          ? `破译中 ${vaultPct}%`
          : vault === 'cooldown'
            ? (vaultCd > 0 ? `冷却中 ${vaultCd}s` : '冷却中')
            : vault === 'empty'
              ? '已清空'
              : '可夺';
        const carry = st.localCarrying ? `$${Number(st.localBagValue) || 0}` : '';
        sig += `${ct}|${t}|${target}|${vault}|${vaultPct}|${vaultCd}|${carry}|${Math.ceil(Number(st.timeLeft) || 0)}`;
        if (sig === modeV9Sig) return;
        modeV9Sig = sig;
        html =
          `<span class="mv9-chip ct">CT $${ct.toLocaleString()}</span>` +
          `<span class="mv9-chip gold">夺金目标 $${target.toLocaleString()} · 保险箱:${esc(vaultLabel)}</span>` +
          `<span class="mv9-chip t">T $${t.toLocaleString()}</span>` +
          (carry ? `<span class="mv9-chip warn">携带赃款 ${esc(carry)} · 移速降低 · 护送至撤离区</span>` : '');
      } else if (modeId === 'sniper_duel') {
        const tags = Array.isArray(st.ruleTags) && st.ruleTags.length
          ? st.ruleTags
          : (typeof md.getRuleTags === 'function' ? md.getRuleTags() : ['狙击对决']);
        sig += tags.join(',');
        if (sig === modeV9Sig) return;
        modeV9Sig = sig;
        html = `<span class="mv9-chip gold">狙击对决 (M02)</span>` +
          tags.map((tg) => `<span class="mv9-chip ct">${esc(tg)}</span>`).join('');
      } else if (modeId === 'domination') {
        const pts = Array.isArray(st.points) ? st.points : [];
        const ct = Number(st.score && st.score.CT) || 0;
        const t = Number(st.score && st.score.T) || 0;
        const target = Number(st.targetScore) || 200;
        const ptPct = (p) => {
          const raw = Number.isFinite(Number(p && p.progressPct)) ? Number(p.progressPct) : Number(p && p.progress);
          return Math.round(clamp(Number.isFinite(raw) ? raw : 0, 0, 100));
        };
        const ptSig = pts.map((p) => `${p.id}:${p.owner || 'N'}:${ptPct(p)}:${p.contested ? 1 : 0}`).join(';');
        sig += `${ct}|${t}|${target}|${ptSig}`;
        if (sig === modeV9Sig) return;
        modeV9Sig = sig;
        const ptHtml = pts.map((p) => {
          const ownCls = p.owner === 'CT' ? 'ct' : (p.owner === 'T' ? 't' : '');
          const contCls = p.contested ? ' contested' : '';
          const pct = ptPct(p);
          const label = p.contested
            ? `争 ${pct}%`
            : (p.owner && pct >= 100 ? `${p.owner} 100%` : `${pct}%`);
          return `<div class="mv9-pt ${ownCls}${contCls}" title="${esc(p.id)}点${p.contested ? '争夺中' : ''}"><span>${esc(p.id)}</span><small>${esc(label)}</small></div>`;
        }).join('');
        html =
          `<span class="mv9-chip ct">CT ${Math.floor(ct)}/${target}</span>` +
          `<div class="mv9-dom-pts">${ptHtml}</div>` +
          `<span class="mv9-chip t">T ${Math.floor(t)}/${target}</span>`;
      } else if (modeId === 'escape') {
        const idx = (Number(st.stageIndex) || 0) + 1;
        const cnt = Number(st.stageCount) || 4;
        const sName = st.stageName || '逃生防线';
        const tLeft = Math.max(0, Math.ceil(Number(st.timerLeft) || 0));
        const hAlive = Number(st.humansAlive) || 0;
        const iAlive = Number(st.infectedAlive) || 0;
        const extRatio = clamp(Number(st.extractProgress) || 0, 0, 1);
        const extPct = Math.round(extRatio * 100);
        const isExtract = st.stageType === 'extract' || extPct > 0;
        sig += `${idx}/${cnt}|${sName}|${tLeft}|${st.gateOpen ? 1 : 0}|${hAlive}|${iAlive}|${isExtract ? extPct : -1}`;
        if (sig === modeV9Sig) return;
        modeV9Sig = sig;
        const statusChip = isExtract
          ? `<span class="mv9-chip ok">撤离进度 ${extPct}%</span>`
          : `<span class="mv9-chip ${st.gateOpen ? 'ok' : 'warn'}">${st.gateOpen ? '闸门已开 · 快速撤离' : `守线倒计时 ${tLeft}s`}</span>`;
        html =
          `<span class="mv9-chip gold">阶段 ${idx}/${cnt} · ${esc(sName)}</span>` +
          statusChip +
          `<span class="mv9-chip ct">人类 ${hAlive}</span>` +
          `<span class="mv9-chip t">感染体 ${iAlive}</span>`;
      } else if (modeId === 'prophunt') {
        const role = st.localRole || (g.player && g.player.team === 'T' ? 'hider' : 'hunter');
        const dis = st.disguiseId || (g.player && (g.player.propId || g.player.propDisguiseId)) || '';
        const locked = !!(st.facingLocked || (g.player && (g.player.propFacingLocked || g.player.facingLocked)));
        const finalP = !!st.finalPhase;
        const hintCd = Math.max(0, Math.ceil(Number(st.hintCooldown) || 0));
        const rawProps = typeof ModesV9 !== 'undefined' ? ModesV9.PROP_CATALOG : null;
        const props = Array.isArray(st.props) && st.props.length
          ? st.props
          : (Array.isArray(rawProps) ? rawProps : (rawProps && typeof rawProps === 'object' ? Object.values(rawProps) : []));
        sig += `${role}|${dis}|${locked ? 1 : 0}|${finalP ? 1 : 0}|${hintCd}|${st.hidersAlive || 0}|${st.huntersAlive || 0}`;
        if (sig === modeV9Sig) return;
        modeV9Sig = sig;
        const roleChip = role === 'hider'
          ? `<span class="mv9-chip ok">躲藏者 · 伪装中</span>`
          : `<span class="mv9-chip warn">猎手 · 误击扣血</span>`;
        const lockBtn = role === 'hider'
          ? `<button type="button" class="mv9-prop-btn${locked ? ' on' : ''}" data-ph-lock="1">朝向锁定: ${locked ? '开' : '关'} (L)</button>`
          : '';
        const propBar = role === 'hider' && props.length
          ? `<div class="mv9-ph-props">${props.map((pr, idx) => `<button type="button" class="mv9-prop-btn${dis === pr.id ? ' on' : ''}" data-ph-prop="${esc(pr.id)}">${idx + 1}.${esc(pr.name || pr.id)}</button>`).join('')}</div>`
          : '';
        html = roleChip +
          (finalP ? '<span class="mv9-chip warn">最终阶段 · 移速提升 · 提示音加快!</span>' : `<span class="mv9-chip">下次提示音 ${hintCd}s</span>`) +
          lockBtn + propBar;
      }
      if (html) setHTML('modeV9Hud', html);
    },

    get isW01CompareOpen() { return w01CompareOpen; },
    openW01CompareModal() {
      if (!E.w01CompareModal) return;
      w01CompareOpen = true;
      show('w01CompareModal', true);
      if (typeof Input !== 'undefined' && Input.locked) Input.unlock();
      api.renderW01CompareModal();
    },
    closeW01CompareModal() {
      if (!w01CompareOpen) return;
      w01CompareOpen = false;
      show('w01CompareModal', false);
    },
    renderW01CompareModal() {
      if (!E.w01CompareBody) return;
      const cmp = (typeof WeaponsV9 !== 'undefined' && typeof WeaponsV9.compareW01InRange === 'function')
        ? WeaponsV9.compareW01InRange({ modeId: 'range' })
        : null;
      if (!cmp || !cmp.weapons) {
        E.w01CompareBody.innerHTML = '<div class="rtl-empty">W01 候选武器模块未加载</div>';
        return;
      }
      const rows = ['mk14_dmr', 'scar20', 'awp'].map((wid) => {
        const w = cmp.weapons[wid];
        if (!w) return '';
        const zTxt = Array.isArray(w.zoomLevels) ? w.zoomLevels.join('× / ') + '×' : (Array.isArray(w.zoom) ? w.zoom.join('° / ') + '°' : '--');
        const adsTxt = w.adsTimeSec != null ? Math.round(w.adsTimeSec * 1000) + 'ms' : (w.adsSpeedMs != null ? w.adsSpeedMs + 'ms' : (w.draw != null ? w.draw + 's' : '--'));
        const spdTxt = w.scopedMoveSpeedU != null ? w.scopedMoveSpeedU + 'u/s' : (w.moveSpeed != null ? w.moveSpeed : (w.speed != null ? w.speed : '--'));
        const rpmTxt = w.rpm != null ? w.rpm + ' RPM' : (w.cycle != null ? Math.round(60 / w.cycle) + ' RPM' : '--');
        const ttkTxt = w.ttkBodyMs != null ? w.ttkBodyMs + 'ms' : (w.ttkMs != null ? w.ttkMs + 'ms' : (w.damage != null ? w.damage + ' dmg' : '--'));
        return `<tr class="${wid === 'mk14_dmr' ? 'hi' : ''}">` +
          `<td>${esc(w.name || wid)}</td>` +
          `<td>${esc(zTxt)}</td>` +
          `<td>${esc(adsTxt)}</td>` +
          `<td>${esc(spdTxt)}</td>` +
          `<td>${esc(rpmTxt)}</td>` +
          `<td>${esc(ttkTxt)}</td>` +
          `</tr>`;
      }).join('');
      const buyOn = typeof WeaponsV9.isRegularBuyEnabled === 'function' ? WeaponsV9.isRegularBuyEnabled('mk14_dmr') : false;
      if (E.btnW01ToggleBuy) {
        E.btnW01ToggleBuy.textContent = buyOn ? '已允许常规购买（点击关闭）' : '靶场验证通过 · 启用常规购买';
      }
      const lines = Array.isArray(cmp.summaryLines) ? cmp.summaryLines.map((l) => `<div>• ${esc(l)}</div>`).join('') : '';
      E.w01CompareBody.innerHTML =
        `<table class="w01-cmp-table"><thead><tr><th>武器</th><th>倍率档位</th><th>开镜/切枪</th><th>移速</th><th>射速</th><th>TTK/伤害</th></tr></thead><tbody>${rows}</tbody></table>` +
        `<div class="w01-cmp-verdict"><strong>判定结论：</strong>${esc(cmp.verdict || 'MK14 DMR 具备独立近距 1.6× + 远距 4.2× 精准步枪操控差异（超出 T03 单纯倍率配置）。')}${lines}</div>`;
    },

    // T01 回防训练局内快捷栏（显示当前场景、同局重试/重新随机、以及提前/超时精确秒数）
    updateRetakeTrainBar(g) {
      if (!E.retakeTrainBar) return;
      const isRetakeTrain = !!(g && typeof RetakeEditor !== 'undefined' &&
        ((RetakeEditor.isTrainingMode && RetakeEditor.isTrainingMode(g)) ||
          (g.mode && g.mode.id === 'retake' && RetakeEditor.isActive && RetakeEditor.isActive())));
      show('retakeTrainBar', isRetakeTrain && !g.over);
      if (!isRetakeTrain || g.over) { retakeTrainSig = ''; return; }
      const inst = (g && g._retakeInstance) || (RetakeEditor.getCurrentInstance ? RetakeEditor.getCurrentInstance() : null);
      const rawCfg = (inst && inst.config) || (g && g._retakeConfig) || (RetakeEditor.getConfig ? RetakeEditor.getConfig() : {}) || {};
      const out = g.lastRetakeOutcome || (RetakeEditor.getLastOutcome ? RetakeEditor.getLastOutcome() : null);
      const siteVal = (inst && inst.site) || rawCfg.site || 'A';
      const sideVal = (inst && inst.playerSide) || rawCfg.playerSide || 'CT';
      const scenVal = (inst && inst.scenario) || rawCfg.scenario || '1v2';
      const timeVal = (inst && inst.timeLeftSec != null) ? inst.timeLeftSec : (rawCfg.timeLeftSec != null ? rawCfg.timeLeftSec : 28);
      const seedTxt = (inst && inst.seed) || rawCfg.seed || '--';
      const phaseTag = g.phase === 'freeze' ? ' · 冻结准备' : '';
      const metaTxt = `回防训练 · ${siteVal}点 · ${sideVal} ${scenVal} · ${timeVal}s · 种子 #${seedTxt}${phaseTag}`;
      let outTxt = '';
      if (out) {
        if (out.label) {
          outTxt = out.label;
        } else if (out.status === 'overtime_explode' || Number(out.overtimeSec) > 0) {
          outTxt = `超时 ${Number(out.overtimeSec || 0).toFixed(2)}s 未拆完`;
        } else if (out.status === 'early_defuse' || Number(out.earlySec) > 0) {
          outTxt = `提前 ${Number(out.earlySec || 0).toFixed(2)}s 拆除`;
        }
      }
      const outCls = out && outTxt ? (out.won ? 'rtb-outcome win' : 'rtb-outcome loss') : 'rtb-outcome hidden';
      const outDetail = (out && out.detail) ? String(out.detail) : '';
      const sig = `${metaTxt}|${outTxt}|${outCls}|${outDetail}`;
      if (sig === retakeTrainSig) return;
      retakeTrainSig = sig;
      if (E.rtbMeta && E.rtbMeta.textContent !== metaTxt) E.rtbMeta.textContent = metaTxt;
      if (E.rtbOutcome) {
        if (E.rtbOutcome.textContent !== outTxt) E.rtbOutcome.textContent = outTxt;
        if (E.rtbOutcome.className !== outCls) E.rtbOutcome.className = outCls;
        if (E.rtbOutcome.title !== outDetail) E.rtbOutcome.title = outDetail;
      }
    },

    // T05 投掷跟随小窗 PiP（严格仅在练习/靶场允许时显示，连续投掷自动切换无残留）
    updateNadePip(g, dt) {
      if (!E.nadePipWrap) return;
      const allowed = !!(g && !g.over && typeof NadeTrainer !== 'undefined' &&
        typeof NadeTrainer.isPracticeAllowed === 'function' && NadeTrainer.isPracticeAllowed(g));
      if (!allowed) {
        show('nadePipWrap', false);
        nadePipSig = '';
        return;
      }
      if (typeof NadeTrainer.update === 'function' && dt > 0) NadeTrainer.update(dt, g);
      const st = typeof NadeTrainer.getFollowCamState === 'function' ? NadeTrainer.getFollowCamState() : null;
      const active = !!(st && st.active && st.allowed);
      show('nadePipWrap', active);
      if (!active) { nadePipSig = ''; return; }
      const modeLbl = st.mode === 'replay' ? '落点回放中' : (st.mode === 'hold' ? '落点定格观察' : '实时跟随');
      const titleTxt = `投掷跟随 · ${modeLbl}`;
      const bounceTxt = `反弹 ${st.bouncesCount || 0}`;
      const ds = st.deltaStats || null;
      let deltaTxt = st.landed ? '已落地' : '飞行中…';
      if (ds && ds.count >= 2 && Number.isFinite(ds.lastDeltaHorizM)) {
        deltaTxt = `偏差 ${ds.lastDeltaHorizM.toFixed(2)}m · 均值 ${(ds.avgDriftHorizM || 0).toFixed(2)}m (${ds.count}次)`;
      } else if (st.landed && ds && ds.count === 1) {
        deltaTxt = '基准落点已记录 · 按 N 复投对比偏差';
      }
      const sig = `${st.generation}|${titleTxt}|${bounceTxt}|${deltaTxt}|${st.landed ? 1 : 0}`;
      if (sig === nadePipSig) return;
      nadePipSig = sig;
      if (E.nadePipTitle && E.nadePipTitle.textContent !== titleTxt) E.nadePipTitle.textContent = titleTxt;
      if (E.nadePipBounces && E.nadePipBounces.textContent !== bounceTxt) E.nadePipBounces.textContent = bounceTxt;
      if (E.nadePipDelta && E.nadePipDelta.textContent !== deltaTxt) E.nadePipDelta.textContent = deltaTxt;
    },

    // R02 道具贡献统计摘要条
    buildUtilitySummaryHtml(g, overrideStats) {
      const statsMap = overrideStats ||
        (typeof RoundReplay !== 'undefined' && RoundReplay.Utility && typeof RoundReplay.Utility.getAllStats === 'function'
          ? RoundReplay.Utility.getAllStats()
          : null);
      if (!statsMap) return '';
      const P = g && g.player;
      let mine = null;
      if (P && typeof RoundReplay !== 'undefined' && RoundReplay.Utility && typeof RoundReplay.Utility.getPlayerStats === 'function') {
        mine = RoundReplay.Utility.getPlayerStats(P.id != null ? P.id : (P.pid || 'local'));
      }
      if (!mine) {
        const arr = Array.isArray(statsMap) ? statsMap : Object.values(statsMap);
        mine = arr.find((x) => x && P && (x.actorId === P.id || x.name === P.name)) || arr[0] || null;
      }
      if (!mine) return '';
      const eFl = Math.max(0, Math.round(Number(mine.enemiesFlashed || 0)));
      const eSecNum = Math.max(0, Number(mine.enemyBlindSec || 0));
      const eSec = eSecNum.toFixed(1);
      const tFl = Math.max(0, Math.round(Number(mine.teamFlashed || 0)));
      const tSecNum = Math.max(0, Number(mine.teamBlindSec || 0));
      const tSec = tSecNum.toFixed(1);
      const heEnemy = Math.max(0, Math.round(Number(mine.heDamageEnemy || 0)));
      const heTeam = Math.max(0, Math.round(Number(mine.heDamageTeam || 0)));
      const mollyEnemy = Math.max(0, Math.round(Number(mine.mollyDamageEnemy || 0)));
      const mollyTeam = Math.max(0, Math.round(Number(mine.mollyDamageTeam || 0)));
      const ext = Math.max(0, Math.round(Number(mine.firesExtinguished || 0)));
      const hasAny = eFl > 0 || eSecNum > 0 || tFl > 0 || tSecNum > 0 ||
        heEnemy > 0 || heTeam > 0 || mollyEnemy > 0 || mollyTeam > 0 || ext > 0;
      if (!hasAny) return '';
      return `<div class="util-summary-bar" aria-label="道具贡献统计">` +
        `<span class="us-lbl">道具贡献</span>` +
        `<span class="us-chip" data-util-col="enemy-flash">敌闪 <b>${eFl}</b>人 / ${eSec}s</span>` +
        `<span class="us-chip${(tFl > 0 || tSecNum > 0) ? ' warn' : ''}" data-util-col="team-flash">友闪 <b>${tFl}</b>人 / ${tSec}s</span>` +
        `<span class="us-chip" data-util-col="enemy-he">敌HE <b>${heEnemy}</b></span>` +
        `<span class="us-chip${heTeam > 0 ? ' warn' : ''}" data-util-col="team-he">友HE <b>${heTeam}</b></span>` +
        `<span class="us-chip" data-util-col="enemy-molly">敌火 <b>${mollyEnemy}</b></span>` +
        `<span class="us-chip${mollyTeam > 0 ? ' warn' : ''}" data-util-col="team-molly">友火 <b>${mollyTeam}</b></span>` +
        `<span class="us-chip" data-util-col="extinguish">灭火 <b>${ext}</b></span>` +
        `</div>`;
    },

    // R01 回合雷达时间轴弹窗控制与渲染
    get isReplayTimelineOpen() { return replayTimelineOpen; },
    openReplayTimeline(g) {
      if (!E.replayTimelineModal) return;
      if (g) game = g;
      replayTimelineOpen = true;
      replayTimelineSig = '';
      if (typeof RoundReplay !== 'undefined' && typeof RoundReplay.setMatchOver === 'function' && game) {
        RoundReplay.setMatchOver(!!game.over);
      }
      show('replayTimelineModal', true);
      if (typeof Input !== 'undefined' && Input.locked) Input.unlock();
      api.renderReplayTimeline(game);
    },
    closeReplayTimeline() {
      if (!replayTimelineOpen) return;
      replayTimelineOpen = false;
      if (typeof RoundReplay !== 'undefined' && typeof RoundReplay.pause === 'function') RoundReplay.pause();
      show('replayTimelineModal', false);
    },
    toggleReplayTimeline(g) {
      if (replayTimelineOpen) api.closeReplayTimeline();
      else api.openReplayTimeline(g || game);
    },
    renderReplayTimeline(g) {
      if (!replayTimelineOpen || !E.replayTimelineModal) return;
      const gg = g || game;
      if (typeof RoundReplay === 'undefined' || typeof RoundReplay.getFrameAt !== 'function') {
        if (E.rtEventList) E.rtEventList.innerHTML = '<div class="rtl-empty">暂无回合回放数据</div>';
        return;
      }
      const rounds = RoundReplay.listRounds ? RoundReplay.listRounds() : [];
      const pb = RoundReplay.getPlaybackState ? RoundReplay.getPlaybackState() : { currentTime: 0, duration: 0, playing: false, activeRoundKey: '' };
      const pbT = pb.currentTime != null ? Number(pb.currentTime) : Number(pb.t || 0);
      const pbKey = pb.activeRoundKey || pb.roundKey || '';
      if (E.rtRoundSelect) {
        const rSig = rounds.map((r) => `${r.key}:${r.round}:${r.half}`).join('|');
        if (E.rtRoundSelect._rSig !== rSig) {
          E.rtRoundSelect._rSig = rSig;
          E.rtRoundSelect.innerHTML = rounds.length
            ? rounds.map((r, i) => `<option value="${esc(r.key)}">第 ${r.round || (i + 1)} 回合${r.half > 1 ? ' (下半场)' : ''}</option>`).join('')
            : '<option value="">当前回合</option>';
        }
        if (pbKey && E.rtRoundSelect.value !== pbKey) E.rtRoundSelect.value = pbKey;
      }
      const P = gg && gg.player;
      const viewerId = P ? (P.id != null ? P.id : (P.pid || 'local')) : 'local';
      // R01 (#02): 传入 viewerId 与 isSpectator，由 RoundReplay 按该回合记录时本人阵营解析权限（换边后不越权放行上半场敌人）
      const recordTeam = (typeof RoundReplay.getViewerTeamForRound === 'function')
        ? RoundReplay.getViewerTeamForRound(pbKey, viewerId)
        : null;
      const frame = RoundReplay.getFrameAt(pbT || 0, {
        viewerId,
        viewerTeam: recordTeam || undefined,
        fallbackTeam: P ? P.team : 'CT',
        isSpectator: !!(gg && (gg.spectatorOnly || gg.spectating)),
        matchOver: !!(gg && gg.over),
        roundKey: pbKey,
      });
      if (!frame) return;
      if (E.rtVisBadge) {
        const isFull = frame.visibilityMode === 'full_postmatch';
        const lbl = frame.visibilityLabel || (isFull ? '双方完整轨迹（赛后）' : '本人合法视野（局内）');
        if (E.rtVisBadge.textContent !== lbl) E.rtVisBadge.textContent = lbl;
        E.rtVisBadge.className = `rtl-vis-badge ${isFull ? 'full' : 'fog'}`;
      }
      if (E.btnRtPlay) E.btnRtPlay.textContent = pb.playing ? '⏸ 暂停' : '▶ 播放';
      const dur = Math.max(0.1, Number(frame.duration || pb.duration || 0));
      const curT = clamp(Number(frame.t || 0), 0, dur);
      if (E.rtScrub) {
        E.rtScrub.max = dur.toFixed(1);
        E.rtScrub.value = curT.toFixed(1);
      }
      if (E.rtTimeLabel) E.rtTimeLabel.textContent = `${curT.toFixed(1)}s / ${dur.toFixed(1)}s`;

      // 渲染事件列表（仅刷新签名变化时）
      const evs = Array.isArray(frame.events) ? frame.events : [];
      const evSig = `${frame.roundKey}|${frame.visibilityMode}|${evs.length}|${Math.floor(curT * 2)}`;
      if (evSig !== replayTimelineSig) {
        replayTimelineSig = evSig;
        if (E.rtEventList) {
          const EV_LBL = {
            kill: '击杀', shot: '交火', pickup: '捡枪', swap: '换枪',
            nade_throw: '投掷', nade_detonate: '引爆', c4_plant: '安包',
            c4_defuse: '拆弹', c4_explode: '爆炸', round_end: '回合结束',
          };
          const keyEvs = evs.filter((ev) => ev && ev.type !== 'shot').slice(-24);
          E.rtEventList.innerHTML = keyEvs.length
            ? keyEvs.map((ev) => {
                const activeCls = Math.abs((ev.t || 0) - curT) <= 0.8 ? ' active' : '';
                const tStr = Number(ev.t || 0).toFixed(1) + 's';
                const desc = ev.label || ev.summary || EV_LBL[ev.type] || ev.type;
                return `<button type="button" class="rtl-ev${activeCls}" data-rtl-seek="${Number(ev.t || 0).toFixed(2)}"><span>${esc(tStr)}</span><b>${esc(desc)}</b></button>`;
              }).join('')
            : '<div class="rtl-empty">本回合暂无关键事件</div>';
        }
        if (E.rtUtilSummary) {
          E.rtUtilSummary.innerHTML = api.buildUtilitySummaryHtml(gg) || '<div class="rtl-empty">暂无道具贡献数据</div>';
        }
      }
      api.drawReplayRadarCanvas(frame, gg);
    },
    drawReplayRadarCanvas(frame, g) {
      const ctx = E.rtlctx;
      const c = E.rtRadarCanvas;
      if (!ctx || !c || !frame) return;
      const W = c.width || 420, H = c.height || 420;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#0b1018';
      ctx.fillRect(0, 0, W, H);

      // 网格背景
      ctx.strokeStyle = 'rgba(148,163,184,0.10)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 8; i++) {
        const p = (W / 8) * i;
        ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, H); ctx.moveTo(0, p); ctx.lineTo(W, p); ctx.stroke();
      }
      const map = g && g.map;
      const scale = (map && map.radarScale) ? map.radarScale : 0.16;
      const cx = W * 0.5, cy = H * 0.5;
      const toXY = (x, z) => [cx + (Number(x) || 0) * scale * 22, cy + (Number(z) || 0) * scale * 22];

      // 轨迹线（遵守 pts[i].break 断层，不跨越未见视野直线拼接）
      const trails = frame.trails || {};
      for (const tid of Object.keys(trails)) {
        const pts = trails[tid];
        if (!Array.isArray(pts) || pts.length < 2) continue;
        const team = pts[0].team || 'CT';
        ctx.strokeStyle = team === 'T' ? 'rgba(249,115,22,0.42)' : 'rgba(56,189,248,0.42)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const [sx, sy] = toXY(pts[i].x, pts[i].z);
          if (i === 0 || pts[i].break) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      }

      // 活动事件（交火/击杀/投掷/C4）
      const activeEvs = Array.isArray(frame.activeEvents) ? frame.activeEvents : [];
      for (const ev of activeEvs) {
        if (!ev || ev.posHidden || ev.x == null || ev.z == null) continue;
        const [sx, sy] = toXY(ev.x, ev.z);
        if (ev.type === 'kill') {
          ctx.strokeStyle = '#ff4a3d'; ctx.lineWidth = 2.2;
          ctx.beginPath(); ctx.moveTo(sx - 6, sy - 6); ctx.lineTo(sx + 6, sy + 6); ctx.moveTo(sx + 6, sy - 6); ctx.lineTo(sx - 6, sy + 6); ctx.stroke();
        } else if (ev.type === 'nade_throw' || ev.type === 'nade_detonate') {
          ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(sx, sy, ev.type === 'nade_detonate' ? 10 : 5, 0, Math.PI * 2); ctx.stroke();
        } else if (ev.type === 'c4_plant' || ev.type === 'c4_defuse' || ev.type === 'c4_explode') {
          ctx.fillStyle = ev.type === 'c4_defuse' ? '#22d3ee' : '#ef4444';
          ctx.fillRect(sx - 5, sy - 5, 10, 10);
        } else if (ev.type === 'shot') {
          ctx.fillStyle = 'rgba(255,235,140,0.85)';
          ctx.beginPath(); ctx.arc(sx, sy, 3, 0, Math.PI * 2); ctx.fill();
        }
      }

      // 角色点位
      const actors = Array.isArray(frame.actors) ? frame.actors : [];
      const viewerId = String((g && g.player) ? (g.player.id != null ? g.player.id : (g.player.pid || 'local')) : 'local');
      for (const a of actors) {
        if (!a || a.x == null || a.z == null) continue;
        const [sx, sy] = toXY(a.x, a.z);
        const isViewer = Boolean(a.isViewer || String(a.id) === viewerId);
        ctx.fillStyle = !a.alive ? 'rgba(148,163,184,0.45)' : (a.team === 'T' ? '#f97316' : '#38bdf8');
        ctx.beginPath();
        ctx.arc(sx, sy, isViewer ? 6.5 : 5, 0, Math.PI * 2);
        ctx.fill();
        if (isViewer) {
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.8; ctx.stroke();
        }
      }
    },

    drawSprayCanvas(hits) {
      const c = E.sprayCanvas, ctx = E.sctx;
      if (!c || !ctx) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      const W = 140, H = 140, cx = 70, cy = 84, scale = 7.2;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(7,9,13,0.92)';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1;
      for (const r of [18, 38, 58]) {
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(W, cy); ctx.moveTo(cx, 0); ctx.lineTo(cx, H); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(cx - 1.5, cy - 1.5, 3, 3);

      if (!hits.length) return;
      const pts = hits.map((h) => {
        const dx = h.dx != null ? h.dx : (h.dxDeg != null ? h.dxDeg : (h.x != null ? h.x : (Array.isArray(h) ? h[0] : 0)));
        const dy = h.dy != null ? h.dy : (h.dyDeg != null ? h.dyDeg : (h.y != null ? h.y : (Array.isArray(h) ? h[1] : 0)));
        return {
          x: clamp(cx + dx * scale, 6, W - 6),
          y: clamp(cy - dy * scale, 6, H - 6),
          hit: !!(h.hit || (Array.isArray(h) && h[2])),
          hs: !!(h.hs || (Array.isArray(h) && h[3])),
        };
      });
      if (pts.length > 1) {
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
      const n = Math.max(1, pts.length - 1);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], t = i / n;
        const hue = lerp(132, 6, t);
        ctx.fillStyle = `hsl(${hue.toFixed(0)}, 92%, 58%)`;
        ctx.beginPath(); ctx.arc(p.x, p.y, i === pts.length - 1 ? 3.8 : 2.8, 0, Math.PI * 2); ctx.fill();
        if (p.hs) {
          ctx.strokeStyle = '#6cf4ff'; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(p.x, p.y, 4.8, 0, Math.PI * 2); ctx.stroke();
        } else if (p.hit) {
          ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(p.x, p.y, 3.8, 0, Math.PI * 2); ctx.stroke();
        }
      }
    },

    // ---------------- 雷达 2.0 ----------------
    drawRadar(g, a) {
      const c = E.rctx, W = 400, HALF = 200, map = g.map;
      const S = Settings.data;
      const pal = palette();
      const zoom = clamp(Number(S.radarZoom) || 1.0, 0.65, 1.6);
      const northLock = !!S.radarNorthLock;
      const ppm = (200 / 34) * zoom, k = ppm / map.radarScale;
      const yaw = a.yaw || 0, rot = northLock ? 0 : yaw;
      const px = a.renderPos.x, py = a.renderPos.y != null ? a.renderPos.y : (a.pos ? a.pos.y : 0), pz = a.renderPos.z;
      const isFFA = g.mode && g.mode.id === 'ffa';
      const drawElevArrow = (sx, sy, dir, color) => {
        if (!dir) return;
        c.save();
        c.fillStyle = color || '#ffffff';
        c.strokeStyle = 'rgba(0,0,0,0.88)';
        c.lineWidth = 1.6;
        c.beginPath();
        if (dir > 0) {
          c.moveTo(sx + 10, sy - 11);
          c.lineTo(sx + 14.5, sy - 4.5);
          c.lineTo(sx + 5.5, sy - 4.5);
        } else {
          c.moveTo(sx + 10, sy + 11);
          c.lineTo(sx + 14.5, sy + 4.5);
          c.lineTo(sx + 5.5, sy + 4.5);
        }
        c.closePath();
        c.stroke();
        c.fill();
        c.restore();
      };

      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, W, W);

      // 1. 俯视底图
      c.save(); c.translate(HALF, HALF); c.rotate(rot); c.scale(k, k);
      c.globalAlpha = 0.92;
      c.drawImage(map.radar, -(px - map.origin) * map.radarScale, -(pz - map.origin) * map.radarScale);
      c.restore();

      const cs = Math.cos(rot), sn = Math.sin(rot);
      const toS = (x, z) => { const rx = x - px, rz = z - pz; return [HALF + (rx * cs - rz * sn) * ppm, HALF + (rx * sn + rz * cs) * ppm]; };
      const clampEdge = (sx, sy, rad) => {
        const dx = sx - HALF, dy = sy - HALF, d = Math.hypot(dx, dy);
        if (d > rad) return [HALF + (dx / d) * rad, HALF + (dy / d) * rad, true];
        return [sx, sy, false];
      };

      // 2. 玩家视野 FOV 扇形锥
      const fovRad = ((S.fov || 92) * 0.5) * DEG;
      const playerHeading = northLock ? -yaw - Math.PI * 0.5 : -Math.PI * 0.5;
      c.save();
      const grad = c.createRadialGradient(HALF, HALF, 6, HALF, HALF, 128);
      grad.addColorStop(0, 'rgba(255,255,255,0.22)');
      grad.addColorStop(1, 'rgba(255,255,255,0.0)');
      c.fillStyle = grad;
      c.beginPath();
      c.moveTo(HALF, HALF);
      c.arc(HALF, HALF, 128, playerHeading - fovRad, playerHeading + fovRad);
      c.closePath();
      c.fill();
      c.restore();

      // 3. 正向绘制 A / B 包点标记（永不随地图旋转倒置）
      if (map.sites) {
        c.save();
        c.font = '500 18px "Inter", "Noto Sans SC", system-ui, sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        for (const sk of ['A', 'B']) {
          const st = map.sites[sk];
          if (!st || !st.center) continue;
          const [sx, sy, clamped] = clampEdge(...toS(st.center.x, st.center.z), 182);
          c.globalAlpha = clamped ? 0.65 : 0.94;
          c.fillStyle = 'rgba(10,12,16,0.78)';
          c.beginPath(); c.arc(sx, sy, 13, 0, Math.PI * 2); c.fill();
          c.strokeStyle = 'rgba(255,105,85,0.82)';
          c.lineWidth = 1.6;
          c.stroke();
          c.fillStyle = '#ff8a75';
          c.fillText(sk, sx, sy + 1);
        }
        c.restore();
      }

      // 4. 褪色阵亡 × 标记
      if (radarDeaths.length) {
        c.save();
        c.lineWidth = 2.4;
        for (const rd of radarDeaths) {
          const [sx, sy, clamped] = clampEdge(...toS(rd.x, rd.z), 186);
          if (clamped) continue;
          const al = clamp(rd.t / rd.maxT, 0, 1) * 0.78;
          c.globalAlpha = al;
          c.strokeStyle = rd.team === 'CT' ? pal.ct : rd.team === 'T' ? pal.t : '#d8d2c8';
          c.beginPath();
          c.moveTo(sx - 5.5, sy - 5.5); c.lineTo(sx + 5.5, sy + 5.5);
          c.moveTo(sx + 5.5, sy - 5.5); c.lineTo(sx - 5.5, sy + 5.5);
          c.stroke();
        }
        c.restore();
      }

      // 5. C4 图标（边界钳位永不丢失）
      const md = g.mode;
      if (md.bomb && !md.bomb.defused && !md.bomb.exploded && (md.bomb.dropped || md.bomb.planted) && (g.player.team === 'T' || md.bomb.planted)) {
        const b = md.bomb.pos;
        const [sx, sy] = clampEdge(...toS(b.x, b.z), 180);
        c.save();
        if (md.bomb.planted) {
          const pulse = ((g.time || 0) * (md.bomb.timer <= 10 ? 3.5 : 1.8)) % 1;
          c.strokeStyle = pal.bomb;
          c.globalAlpha = (1 - pulse) * 0.9;
          c.lineWidth = 2.5;
          c.beginPath(); c.arc(sx, sy, 10 + pulse * 14, 0, Math.PI * 2); c.stroke();
        }
        c.globalAlpha = 1;
        c.fillStyle = md.bomb.planted ? pal.bomb : pal.bombDrop;
        c.fillRect(sx - 10, sy - 7, 20, 14);
        c.strokeStyle = 'rgba(0,0,0,0.85)'; c.lineWidth = 1.6;
        c.strokeRect(sx - 10, sy - 7, 20, 14);
        c.fillStyle = '#0b0c0e';
        c.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('C4', sx, sy + 0.5);
        c.restore();
        const c4Dir = api.resolveElevationArrow('c4', (b.y != null ? b.y : py) - py);
        if (c4Dir) drawElevArrow(sx, sy, c4Dir, md.bomb.planted ? pal.bomb : pal.bombDrop);
      }

      // 6. 队友（含朝向箭头、上下层指示与 T 队包手金环） & 发现的敌人
      const drawEnemyDot = (o) => {
        const x = o.renderPos.x, z = o.renderPos.z;
        const oy = o.renderPos.y != null ? o.renderPos.y : (o.pos ? o.pos.y : py);
        const [sx, sy, clamped] = clampEdge(...toS(x, z), 190);
        const r = clamped ? 5.5 : 7.2;
        c.beginPath(); c.arc(sx, sy, r, 0, Math.PI * 2);
        c.fillStyle = pal.enemy; c.fill();
        c.lineWidth = 2; c.strokeStyle = 'rgba(0,0,0,0.75)'; c.stroke();
        const dir = api.resolveElevationArrow(`en:${o.pid || o.name || ''}`, oy - py);
        if (dir) drawElevArrow(sx, sy, dir, pal.enemy);
      };
      const drawTeammate = (o) => {
        const oy = o.renderPos.y != null ? o.renderPos.y : (o.pos ? o.pos.y : py);
        const [sx, sy, clamped] = clampEdge(...toS(o.renderPos.x, o.renderPos.z), 188);
        const col = o.team === 'CT' ? pal.ct : pal.t;
        const hasBomb = o.team === 'T' && ((o.inv && o.inv.c4) || (md.bomb && md.bomb.carrier === o));
        c.save();
        c.translate(sx, sy);
        if (hasBomb) {
          c.beginPath(); c.arc(0, 0, 11.5, 0, Math.PI * 2);
          c.strokeStyle = '#ffd24d'; c.lineWidth = 2.6; c.stroke();
        }
        const relYaw = rot - (o.yaw || 0);
        c.rotate(relYaw);
        if (!clamped) {
          // 朝向指示小三角
          c.beginPath(); c.moveTo(0, -13); c.lineTo(5, -5.5); c.lineTo(-5, -5.5); c.closePath();
          c.fillStyle = col; c.fill();
          c.lineWidth = 1.2; c.strokeStyle = 'rgba(0,0,0,0.75)'; c.stroke();
        }
        c.beginPath(); c.arc(0, 0, clamped ? 5.5 : 7, 0, Math.PI * 2);
        c.fillStyle = hasBomb ? '#ffd24d' : col; c.fill();
        c.lineWidth = 2; c.strokeStyle = 'rgba(0,0,0,0.78)'; c.stroke();
        c.restore();
        const dir = api.resolveElevationArrow(`tm:${o.pid || o.name || ''}`, oy - py);
        if (dir) drawElevArrow(sx, sy, dir, hasBomb ? '#ffd24d' : col);
      };

      for (const o of g.actors) {
        if (o === a || !o.alive) continue;
        if (typeof g.shouldHideActorRadar === 'function' && g.shouldHideActorRadar(a, o)) continue;
        if (!isFFA && o.team === g.player.team) drawTeammate(o);
        else if (g.time - (o.spottedT || -9) < 0.65) drawEnemyDot(o);
      }

      // 7. 战术标点与队友标枪雷达菱形闪烁（含上下层箭头）
      if (Array.isArray(g.pings) && g.pings.length) {
        for (const p of g.pings) {
          if (!p || !p.pos || (!isFFA && p.team !== a.team)) continue;
          const ttl = p.ttl || 5.5, age = p.t || 0, rem = ttl - age;
          if (rem <= 0) continue;
          const fade = rem < 0.8 ? clamp(rem / 0.8, 0, 1) : 1;
          const [sx, sy] = clampEdge(...toS(p.pos.x, p.pos.z), 186);
          const isWep = p.kind === 'weapon';
          const pcol = p.danger ? pal.danger : (isWep ? '#5ce1e6' : pal.ping);
          const pulse = (age * 2.2) % 1;
          c.save();
          c.globalAlpha = fade * (1 - pulse) * 0.9;
          c.strokeStyle = pcol; c.lineWidth = 2.5;
          const pr = 9 + pulse * 14;
          c.beginPath(); c.moveTo(sx, sy - pr); c.lineTo(sx + pr, sy); c.lineTo(sx, sy + pr); c.lineTo(sx - pr, sy); c.closePath(); c.stroke();
          c.globalAlpha = fade * (0.65 + 0.35 * Math.sin(age * 10));
          c.fillStyle = pcol;
          c.beginPath(); c.moveTo(sx, sy - 8); c.lineTo(sx + 8, sy); c.lineTo(sx, sy + 8); c.lineTo(sx - 8, sy); c.closePath(); c.fill();
          c.lineWidth = 1.6; c.strokeStyle = 'rgba(0,0,0,0.8)'; c.stroke();
          c.restore();
          const pDir = api.resolveElevationArrow(`pg:${p.id || p.dropId || ''}`, (p.pos.y != null ? p.pos.y : py) - py);
          if (pDir) drawElevArrow(sx, sy, pDir, pcol);
        }
      }

      // 8. 正北方向角标（北锁模式提示 N）
      if (northLock) {
        c.save();
        c.fillStyle = 'rgba(10,12,16,0.75)';
        c.fillRect(HALF - 11, 5, 22, 18);
        c.fillStyle = '#f4efe6';
        c.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('N', HALF, 14.5);
        c.restore();
      }

      // 9. 自身箭头
      c.save();
      c.translate(HALF, HALF);
      if (northLock) c.rotate(-yaw);
      c.beginPath(); c.moveTo(0, -11); c.lineTo(8, 8); c.lineTo(0, 3); c.lineTo(-8, 8); c.closePath();
      c.fillStyle = '#ffffff'; c.fill(); c.lineWidth = 1.6; c.strokeStyle = '#000'; c.stroke();
      c.restore();

      let area = api.areaName(g, a.pos);
      if (g.map && typeof MapsV9 !== 'undefined' && typeof MapsV9.resolveFloor === 'function' && a.pos) {
        const fl = MapsV9.resolveFloor(g.map.id, a.pos.y);
        if (fl && fl.label) area = area ? `${area} · ${fl.label}` : fl.label;
      }
      setText('radarLabel', area);
    },

    areaName(g, p) {
      const list = g.map && g.map.callouts;
      if (Array.isArray(list)) {
        for (const c of list) {
          if (p.x >= c.x0 && p.x <= c.x1 && p.z >= c.z0 && p.z <= c.z1) return c.name;
        }
      }
      return '中路';
    },

    showDeath(text, sub) {
      if (text && typeof text === 'object') {
        const dh = text;
        const main = dh.killerName
          ? `被 <span class="c${esc(dh.killerTeam || '')}">${esc(dh.killerName)}</span> 使用 ${esc(dh.weapon || '')} 击杀${dh.hs ? '（爆头）' : ''}${dh.wall ? '（穿墙）' : ''}`
          : '你阵亡了';
        const parts = [];
        if (dh.killerName && dh.remainingHp != null) parts.push(`对方剩余生命 ${Math.max(0, Math.ceil(dh.remainingHp))}`);
        if (dh.respawnNote) parts.push(dh.respawnNote);
        const subText = sub != null ? String(sub) : parts.join(' · ');
        setHTML('deathinfo', main + (subText ? `<small>${esc(subText)}</small>` : ''));
        show('deathinfo', true);
        return;
      }
      const safeMain = sanitizeDeathHtml(text);
      const safeSub = sub ? `<small>${esc(sub)}</small>` : '';
      setHTML('deathinfo', safeMain + safeSub);
      show('deathinfo', true);
    },
    hideDeath() { show('deathinfo', false); },
    spectate(text) {
      if (!text) { show('spectate', false); return; }
      if (game && game.spectating) {
        const xrayTxt = game.specXray ? '透视: 开' : '透视: 关';
        if (game.specFreeCam) {
          setText('spectate', `自由视角 [${xrayTxt}] · WASD 飞行 · 空格/C 升降 · Shift 加速 · F 返回跟随 · X 透视开关 · Enter 观战聊天`);
          show('spectate', true);
          return;
        }
        if (game.viewTarget && game.viewTarget.alive) {
          const pov = game.specFirstPerson ? '第一人称' : '第三人称';
          setText('spectate', `观战：${game.viewTarget.name} [${pov} · ${xrayTxt}] · 左/右键切换视角 · F 自由漫游 · X 透视开关 · Enter 观战聊天`);
          show('spectate', true);
          return;
        }
      }
      setText('spectate', text);
      show('spectate', true);
    },

    scoreboard(on, g) {
      show('scoreboard', on);
      if (!on) { scoreboardSig = ''; return; }
      const md = g.mode, P = g.player;
      const isAR = md.id === 'armsrace';
      const isFFA = md.id === 'ffa';
      const isNet = !!g.net;
      const ladderLen = (md.ladder && md.ladder.length) || (typeof ARMS_RACE_LADDER !== 'undefined' ? ARMS_RACE_LADDER.length : 12);
      const voiceApi = typeof VoiceChat !== 'undefined' ? VoiceChat : null;
      const isRoundMode = md.id === 'comp' || md.id === 'wingman' || md.id === 'retake';
      const canTimeout = isNet && isRoundMode && !g.over && !g.spectatorOnly && (!g.opts || g.opts.tacticalTimeout !== false);
      const sbSig = [
        md.id, md.score ? md.score.CT : 0, md.score ? md.score.T : 0, g.timeoutLeft ? Math.ceil(g.timeoutLeft) : 0,
        g.actors.map((a) => [
          a.name, a.team, a.alive ? 1 : 0, a.kills, a.assists, a.deaths, Math.round(a.damageDealt || 0),
          a.headshots || 0, a.mvp || 0, a.money || 0, a.ping != null ? Math.round(a.ping) : '',
          a.transport || '', a.lossPct != null ? Math.round(a.lossPct) : '',
          a.pid && voiceApi && voiceApi.isPeerSpeaking && voiceApi.isPeerSpeaking(a.pid) ? 1 : 0,
          a.pid && voiceApi && voiceApi.isPeerMuted && voiceApi.isPeerMuted(a.pid) ? 1 : 0,
        ].join(':')).join(';'),
      ].join('|');
      if (sbSig === scoreboardSig) return;
      scoreboardSig = sbSig;

      const pingCell = (a) => {
        if (a.isBot) return '<td class="n sb-ping-bot">BOT</td>';
        if (!isNet) return '<td class="n">本机</td>';
        const isHostSelf = a === P && !!g.net.host;
        const pv = isHostSelf ? 0 : (a.ping != null ? Math.round(a.ping) : (a === P && g.net.rtt != null ? Math.round(g.net.rtt) : null));
        const cls = pv == null ? '' : (pv < 50 ? 'ping-good' : (pv < 110 ? 'ping-mid' : 'ping-bad'));
        const lossTitle = a.lossPct > 0 ? ` title="丢包 ${Number(a.lossPct).toFixed(1)}%"` : '';
        const trRaw = String(isHostSelf ? (g.net.transport || 'ws') : (a.transport || (a === P && g.net.transport ? g.net.transport : 'ws'))).toLowerCase();
        const trCls = trRaw === 'p2p' ? 'p2p' : (trRaw === 'turn' ? 'turn' : 'ws');
        const trTxt = isHostSelf && typeof g.net.remotes === 'function' && g.net.remotes().length === 0 ? 'HOST' : trCls.toUpperCase();
        const trPill = `<span class="sb-tr ${trCls}">${trTxt}</span>`;
        const pingTxt = isHostSelf ? '0ms' : (pv != null ? `${pv}ms` : (a === P ? '你' : '--'));
        return `<td class="n sb-net-cell"${lossTitle}>${trPill}<span class="${cls}">${pingTxt}</span></td>`;
      };
      const voiceBadge = (a) => {
        if (!isNet || a.isBot || !a.pid || a === P || !voiceApi) return '';
        const speaking = !!(voiceApi.isPeerSpeaking && voiceApi.isPeerSpeaking(a.pid));
        const muted = !!(voiceApi.isPeerMuted && voiceApi.isPeerMuted(a.pid));
        return `<button type="button" class="sb-voice-btn${speaking ? ' speaking' : ''}${muted ? ' muted' : ''}" data-voice-mute-pid="${Number(a.pid)}" title="${muted ? '取消静音' : '静音此玩家'}">${muted ? '🔇' : (speaking ? '🔊' : '🔈')}</button>`;
      };
      const row = (a) => {
        const arCol = isAR ? `<td class="n">${Math.min(ladderLen, (a.arLevel || 0) + 1)}/${ladderLen}</td>` : '';
        const dmg = Math.round(a.damageDealt || 0);
        const hs = a.headshots || 0;
        const canSeeGear = !isFFA && a.team === P.team;
        return `<tr class="${a === P ? 'me' : ''} ${a.alive ? '' : 'dead'}"><td><span class="${isFFA ? '' : 'c' + esc(a.team)}">${esc(a.name)}</span>${voiceBadge(a)}${a.inv.c4 && canSeeGear ? ' <span class="tag-c4">[C4]</span>' : ''}${a.inv.defuser && canSeeGear ? ' <span class="tag-kit">[钳]</span>' : ''}</td>${arCol}<td class="n">${a.kills}</td><td class="n">${a.assists}</td><td class="n">${a.deaths}</td><td class="n">${dmg}</td><td class="n">${hs}</td><td class="n">${a.mvp > 0 ? a.mvp : '—'}</td><td class="n">${canSeeGear && !md.infiniteMoney ? '$' + a.money : ''}</td>${pingCell(a)}</tr>`;
      };
      const mapName = (g.map && g.map.name) || '炽沙小镇';
      const gravTag = (g.opts && g.opts.lowGrav) ? ' · 火星低重力 0.48g' : '';
      const diffLbl = (typeof DIFFS !== 'undefined' && DIFFS[g.opts.diff] && DIFFS[g.opts.diff].label) || g.opts.diff || '';
      const timeoutBtn = canTimeout ? ` <button type="button" class="mini sb-timeout-btn" data-sb-act="timeout">申请战术暂停</button>` : '';
      const canRetryP2p = isNet && !g.over && !g.spectatorOnly && (
        g.net.host
          ? (typeof g.net.remotes === 'function' && g.net.remotes().some((r) => r && !r.disconnected && (!g.net.conn || !g.net.conn.isPeerP2P(r.pid))))
          : g.net.transport === 'ws'
      );
      const retryP2pBtn = canRetryP2p ? ` <button type="button" class="mini sb-timeout-btn" data-sb-act="retry-p2p">重试直连</button>` : '';
      const timelineBtn = (typeof RoundReplay !== 'undefined') ? ` <button type="button" class="mini sb-timeout-btn" data-sb-act="replay-timeline">回合时间轴</button>` : '';
      const header = `<div class="sb-meta"><span>${esc(md.title)} · ${esc(mapName)}${gravTag} · 难度：${esc(diffLbl)}</span>${timelineBtn}${retryP2pBtn}${timeoutBtn}</div>`;
      const utilBar = api.buildUtilitySummaryHtml(g);
      if (isFFA) {
        const list = g.actors.slice().sort((x, y) => (y.kills - x.kills) || (y.damageDealt - x.damageDealt) || (x.deaths - y.deaths));
        setHTML('scoreboard', header + `<h3><span>自由混战排行</span><span>目标 ${md.limit || 30} 击杀</span></h3><table><thead><tr><th scope="col">玩家</th><th scope="col" class="n">击杀</th><th scope="col" class="n">助攻</th><th scope="col" class="n">死亡</th><th scope="col" class="n">伤害</th><th scope="col" class="n">爆头</th><th scope="col" class="n">MVP</th><th scope="col" class="n"></th><th scope="col" class="n sb-col-net">链路/延迟</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table>${utilBar}`);
        return;
      }
      const tbl = (t) => {
        const list = g.actors.filter((x) => x.team === t).sort((x, y) => (isAR ? ((y.arLevel || 0) - (x.arLevel || 0)) || ((y.arProgress || 0) - (x.arProgress || 0)) : 0) || (y.kills - x.kills) || (x.deaths - y.deaths));
        return `<h3><span class="c${t}">${t === 'CT' ? '反恐精英' : '恐怖分子'}</span><span class="c${t}">${md.score ? md.score[t] : ''}</span></h3><table><thead><tr><th scope="col">玩家</th>${isAR ? '<th scope="col" class="n">阶位</th>' : ''}<th scope="col" class="n">击杀</th><th scope="col" class="n">助攻</th><th scope="col" class="n">死亡</th><th scope="col" class="n">伤害</th><th scope="col" class="n">爆头</th><th scope="col" class="n">MVP</th><th scope="col" class="n">金钱</th><th scope="col" class="n sb-col-net">链路/延迟</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table>`;
      };
      setHTML('scoreboard', header + tbl('CT') + tbl('T') + utilBar);
    },

    // ---------------- Phase 5B 战术无线电轮盘 ----------------
    openRadio(g) {
      if (buyOpen) api.closeBuy();
      radioOpen = true;
      radioSel = -1;
      radioOffX = 0; radioOffY = 0;
      if (g) game = g;
      show('radioWheel', true);
      updateRadioHighlight();
      api.syncTouchHud();
    },
    closeRadio(commit, g) {
      if (!radioOpen) return;
      const sel = radioSel;
      radioOpen = false;
      radioSel = -1;
      radioOffX = 0; radioOffY = 0;
      show('radioWheel', false);
      api.syncTouchHud();
      if (commit && sel >= 0) triggerRadioCmd(g || game, sel);
    },
    toggleRadio(g) {
      if (radioOpen) api.closeRadio(false, g);
      else api.openRadio(g);
    },
    radioMove(dx, dy) {
      if (!radioOpen) return;
      radioOffX = clamp(radioOffX + dx, -140, 140);
      radioOffY = clamp(radioOffY + dy, -140, 140);
      const r = Math.hypot(radioOffX, radioOffY);
      if (r < 22) {
        if (radioSel !== -1) { radioSel = -1; updateRadioHighlight(); }
        return;
      }
      // 0 = 正上方 (-90deg), 顺时针每 60deg 一扇区
      let deg = Math.atan2(radioOffY, radioOffX) / DEG + 90 + 30;
      deg = ((deg % 360) + 360) % 360;
      const next = Math.floor(deg / 60) % 6;
      if (next !== radioSel) { radioSel = next; updateRadioHighlight(); }
    },
    radioPoint(clientX, clientY) {
      if (!radioOpen) return;
      const dx = clientX - innerWidth * 0.5;
      const dy = clientY - innerHeight * 0.5;
      if (Math.hypot(dx, dy) < 26) {
        if (radioSel !== -1) { radioSel = -1; updateRadioHighlight(); }
        return;
      }
      let deg = Math.atan2(dy, dx) / DEG + 90 + 30;
      deg = ((deg % 360) + 360) % 360;
      const next = Math.floor(deg / 60) % 6;
      if (next !== radioSel) { radioSel = next; updateRadioHighlight(); }
    },
    radioKey(g, n) {
      if (n >= 1 && n <= RADIO_COMMANDS.length) {
        radioSel = n - 1;
        api.closeRadio(true, g);
        return true;
      }
      return false;
    },
    radioConfirm(g) {
      api.closeRadio(true, g);
    },

    // ---------------- 赛后交互式结算条 ----------------
    showPostMatch(g, remSec) {
      if (!g || !E.postMatchBar) return;
      postMatchShown = true;
      document.body.classList.add('match-over');
      show('postMatchBar', true);
      api.syncTouchHud();
      api.renderPostMatch(g, remSec);
    },
    hidePostMatch() {
      postMatchShown = false;
      postMatchHold = false;
      postMatchSig = '';
      document.body.classList.remove('match-over');
      show('postMatchBar', false);
      api.syncTouchHud();
    },
    updatePostMatch(g) {
      if (!g || !g.over) {
        if (postMatchShown) api.hidePostMatch();
        return;
      }
      const rem = g.postMatchRem != null ? Math.max(0, Math.ceil(g.postMatchRem)) : Math.max(0, Math.ceil(15 - (g.overT || 0)));
      api.showPostMatch(g, rem);
    },
    renderPostMatch(g, remSec) {
      if (!E.postMatchBar) return;
      const ranked = g.actors.slice().sort((a, b) => (b.kills - a.kills) || ((b.damageDealt || 0) - (a.damageDealt || 0)) || (a.deaths - b.deaths));
      const mvp = ranked[0] || g.player;
      const dmgKing = g.actors.slice().sort((a, b) => (b.damageDealt || 0) - (a.damageDealt || 0))[0];
      const hsRate = mvp && mvp.kills > 0 ? Math.round(((mvp.headshots || 0) / mvp.kills) * 100) : 0;
      const isNet = !!g.net;
      const canRematch = !isNet || (typeof Lobby !== 'undefined' && Lobby.role === 'host');
      const remTxt = postMatchHold ? '已暂停自动返回' : (remSec != null ? `${remSec}s 后自动返回` : '');
      const mvCounts = mapVoteState && mapVoteState.counts ? Object.values(mapVoteState.counts).join(',') : '';
      const mvRem = mapVoteState && mapVoteState.endsAt ? Math.max(0, Math.ceil((mapVoteState.endsAt - Date.now()) / 1000)) : 0;
      const sig = `${mvp ? mvp.name : ''}|${mvp ? mvp.kills : 0}|${dmgKing ? dmgKing.name : ''}|${remTxt}|${postMatchHold ? 1 : 0}|${canRematch ? 1 : 0}|${mapVoteState ? mapVoteState.winner : ''}|${mapVoteState ? mapVoteState.myVote : ''}|${mvCounts}|${mvRem}`;
      if (sig === postMatchSig) return;
      postMatchSig = sig;
      const mvpCls = mvp && mvp.team ? ('c' + esc(mvp.team)) : '';
      const hl = [];
      if (mvp) hl.push(`<span class="pm-chip mvp">全场 MVP <b class="${mvpCls}">${esc(mvp.name)}</b> ${mvp.kills}/${mvp.deaths} · 爆头 ${hsRate}%</span>`);
      if (dmgKing && dmgKing !== mvp && (dmgKing.damageDealt || 0) > 0) {
        hl.push(`<span class="pm-chip">输出之王 <b>${esc(dmgKing.name)}</b> ${Math.round(dmgKing.damageDealt)}</span>`);
      }
      const mapVoteHtml = buildMapVoteHtml(canRematch);
      const rematchLabel = isNet ? '继续组队 · 立即开始下一局' : '立即开始下一局';
      const rematchBtn = canRematch
        ? `<button type="button" class="primary" data-pm-act="rematch">${rematchLabel}</button>`
        : '';
      const backLabel = isNet ? '返回联机大厅' : '返回主菜单';
      setHTML(
        'postMatchBar',
        `<div class="pm-inner">` +
        `<div class="pm-highlights">${hl.join('')}</div>` +
        `<div class="pm-actions">` +
        `<span class="pm-timer">${esc(remTxt)}</span>` +
        `<button type="button" class="mini" data-pm-act="replay-timeline">回合复盘</button>` +
        `<button type="button" class="mini" data-pm-act="hold">${postMatchHold ? '恢复倒计时' : '留在结算页'}</button>` +
        `${rematchBtn}` +
        `<button type="button" data-pm-act="menu">${backLabel}</button>` +
        `</div>` +
        `</div>` +
        `${mapVoteHtml}`
      );
    },

    // ---------------- 购买菜单 2.0（签名缓存防 60fps DOM 重建） ----------------
    openBuy(g) {
      if (radioOpen) api.closeRadio(false, g);
      buyOpen = true; buyCat = -1; buySig = '';
      clearVHover();
      show('buymenu', true); show('vcursor', Input.locked);
      Input.cursorX = innerWidth / 2; Input.cursorY = innerHeight / 2;
      api.syncTouchHud();
      api.renderBuy(g);
    },
    closeBuy() {
      buyOpen = false; buySig = '';
      clearVHover();
      show('buymenu', false); show('vcursor', false);
      api.syncTouchHud();
    },
    getEffectiveBuyMenu(g) {
      const md = g && g.mode;
      const base = BUY_MENU.map((cat) => ({ title: cat.title, items: cat.items.slice() }));
      if (typeof WeaponsV9 === 'undefined' || typeof WeaponsV9.getBuyMenuExtras !== 'function' || !md) return base;
      const extras = WeaponsV9.getBuyMenuExtras(md.id, g && g.opts);
      if (!extras) return base;
      const pushUnique = (catIdx, list) => {
        if (!Array.isArray(list) || !base[catIdx]) return;
        for (const id of list) {
          if (id && (WEAPONS[id] || EQUIP[id]) && !base[catIdx].items.includes(id)) {
            base[catIdx].items.push(id);
          }
        }
      };
      pushUnique(0, extras.pistols);
      pushUnique(3, extras.rifles);
      pushUnique(4, extras.special);
      return base;
    },
    renderBuy(g) {
      const P = g.player, md = g.mode;
      const effMenu = api.getEffectiveBuyMenu(g);
      const hasLast = !!(g.lastPurchases && g.lastPurchases.length);
      const mapId = (g.map && g.map.id) || '';
      const I = P.inv || {};
      const buyKeyName = formatKeyCode(Input.codeFor('buy') || 'KeyB');
      const states = [];
      const loadoutSig = [
        I.primary ? I.primary.id : '',
        I.secondary ? I.secondary.id : '',
        Math.ceil(P.armor || 0), P.helmet ? 1 : 0, I.defuser ? 1 : 0, I.zeus ? 1 : 0,
        nadeOrder().map((k) => (I.nades && I.nades[k]) || 0).join(','),
      ].join(':');
      const menuSig = effMenu.map((c) => c.items.join(',')).join('/');
      const sigParts = [md.id, md.phase || '', md.infiniteMoney ? 'inf' : P.money, buyCat, mapId, hasLast ? 1 : 0, buyKeyName, loadoutSig, menuSig];
      for (let ci = 0; ci < effMenu.length; ci++) {
        const items = effMenu[ci].items;
        const colStates = [];
        for (let ii = 0; ii < items.length; ii++) {
          const id = items[ii];
          const st = g.buyState(P, id);
          const effPrice = effectiveBuyPrice(P, md, id, st);
          const info = buyItemStatus(P, md, id, st, effPrice);
          const skId = (WEAPONS[id] && typeof Skins !== 'undefined') ? Skins.forWeapon(id) : '';
          const stK = WEAPONS[id] ? statTrakOf(id) : 0;
          colStates.push({ id, st, effPrice, info, skId, stK });
          sigParts.push(`${st.ok ? 1 : 0}${st.own ? 1 : 0}${effPrice}:${info.reason}:${skId}:${stK}`);
        }
        states.push(colStates);
      }
      const sig = sigParts.join('|');
      const timerText = md.buyTimeLeft ? ' · 剩余购买时间 ' + Math.max(0, Math.ceil(md.buyTimeLeft())) + ' 秒' : '';

      if (sig === buySig) {
        const tm = $('bmTimer');
        if (tm && tm.textContent !== timerText) tm.textContent = timerText;
        return;
      }
      buySig = sig;
      clearVHover();

      const cols = effMenu.map((cat, ci) => {
        const items = states[ci].map(({ id, st, effPrice, info, skId, stK }, ii) => {
          const it = WEAPONS[id] || EQUIP[id];
          if (!it) return '';
          let sdot = '';
          if (skId && typeof Skins !== 'undefined') {
            const sk = Skins.BY_ID[skId];
            if (sk && sk.id !== 'default') sdot = `<i class="sdot" style="background:${sk.swatch}" aria-hidden="true"></i>`;
          }
          const stBadge = stK > 0 ? `<span class="st-mini">★${stK}</span>` : '';
          const priceStr = md.infiniteMoney ? '免费' : ('$' + effPrice);
          const reasonHtml = info.reason ? `<span class="rsn ${esc(info.kind)}">${esc(info.reason)}</span>` : '';
          return `<button type="button" class="it ${st.ok ? '' : 'no'} ${st.own ? 'own' : ''} ${buyCat === ci ? 'hot' : ''} ${info.kind === 'team' ? 'team-lock' : ''}" data-buy="${esc(id)}"><div class="nm">${esc(it.name)}${sdot}${stBadge}</div><div class="it-bot"><span class="pr">${priceStr}</span>${reasonHtml}</div><div class="k">${ci + 1}-${ii + 1}</div></button>`;
        }).join('');
        return `<div class="col"><h4>${ci + 1}. ${esc(cat.title)}</h4>${items}</div>`;
      }).join('');

      const loadoutHtml = buildLoadoutSummaryHtml(P, md);
      const econHtml = api.buildBuyEconomyHtml(g, buyHoverId);
      const canRefund = typeof g.refund === 'function' && md.phase === 'freeze';
      const footHint = `数字键选购 · ${esc(buyKeyName)} / 点空白关闭${canRefund ? ' · 右键已购项退款' : ' · 右键关闭'}`;

      setHTML(
        'buymenu',
        `<div class="bm" role="dialog" aria-modal="true" aria-label="购买菜单">` +
        `<div class="bmh"><div class="t">购买菜单 · ${esc((g.map && g.map.name) || '')}</div><div class="bmh-right"><div class="m">${md.infiniteMoney ? '$ ∞' : '$' + P.money}</div><button type="button" class="bm-close" data-buy-close="1" aria-label="关闭购买菜单">× 关闭 (${esc(buyKeyName)})</button></div></div>` +
        `${loadoutHtml}` +
        `<div id="bmEconomy" class="bm-econ">${econHtml}</div>` +
        `<div class="cols">${cols}</div>` +
        `<div class="bmquick"><div class="bmquick-btns"><button type="button" class="qbtn" data-qbuy="f1">F1 一键全甲步枪</button><button type="button" class="qbtn${hasLast ? '' : ' dim'}" data-qbuy="f2">F2 重复上局购买</button></div><div class="foot">${footHint}<span id="bmTimer">${esc(timerText)}</span></div></div>` +
        `</div>`
      );
    },
    buildBuyEconomyHtml(g, hoverItemId) {
      if (!g || !g.player || !g.mode) return '';
      if (typeof QolTactics === 'undefined' || typeof QolTactics.predictBuyEconomy !== 'function') return '';
      const P = g.player, md = g.mode;
      let cost = 0;
      let hoverName = '';
      if (hoverItemId) {
        const st = typeof g.buyState === 'function' ? g.buyState(P, hoverItemId) : null;
        cost = effectiveBuyPrice(P, md, hoverItemId, st);
        const def = (typeof WEAPONS !== 'undefined' && WEAPONS[hoverItemId]) || (typeof EQUIP !== 'undefined' && EQUIP[hoverItemId]);
        hoverName = def ? def.name : hoverItemId;
      }
      const pred = QolTactics.predictBuyEconomy(g, { cost, itemId: hoverItemId || '' });
      if (!pred) return '';
      if (pred.sameLoadoutDisabled) {
        return `<span class="be-pill warn">同装对决 · 本回合禁止购买</span>`;
      }
      if (pred.infiniteMoney) {
        return `<span class="be-pill ok">无限资金模式 · 任意选购</span>`;
      }
      if (pred.isHalftimeNext) {
        return `<span class="be-pill warn">下回合半场换边 · 资金重置为 $${pred.halftimeResetMoney}</span>` +
          `<span class="be-pill">购后余额 <b>$${pred.postBuyMoney}</b></span>`;
      }
      const postCls = pred.affordable ? (pred.postBuyMoney >= 1000 ? 'ok' : '') : 'bad';
      const hoverTag = hoverName ? `（${esc(hoverName)} -$${pred.itemCost}）` : '';
      const capTag = pred.winElimBudget >= pred.moneyCap ? ` · 上限$${pred.moneyCap}` : '';
      const plantPart = P.team === 'T' && pred.plantBonus > 0 ? `<span class="be-pill">安包负保底 <b>$${pred.lossWithPlantBudget}</b> (+$${pred.plantBonus})</span>` : '';
      return `<span class="be-pill ${postCls}">购后余额${hoverTag} <b>$${pred.postBuyMoney}</b></span>` +
        `<span class="be-pill ok">下局胜预算 <b>$${pred.winElimBudget}</b>${capTag}</span>` +
        `<span class="be-pill">下局负预算 <b>$${pred.lossBudget}</b>（连败×${pred.nextLossStreak} +$${pred.lossBasePay}）</span>` +
        `${plantPart}`;
    },
    updateBuyEconomyPanel(g) {
      const el = $('bmEconomy');
      if (!el || !g) return;
      const html = api.buildBuyEconomyHtml(g, buyHoverId);
      if (el._lastHtml !== html) {
        el._lastHtml = html;
        el.innerHTML = html;
      }
    },
    updateBuy(g) {
      if (!buyOpen) return;
      show('vcursor', Input.locked);
      if (Input.locked) {
        E.vcursor.style.transform = `translate(${Input.cursorX}px, ${Input.cursorY}px)`;
        const el = document.elementFromPoint(Input.cursorX, Input.cursorY);
        const hit = el && el.closest && el.closest('#buymenu [data-buy], #buymenu [data-qbuy], #buymenu [data-buy-close]');
        if (hit !== lastVHover) {
          if (lastVHover) lastVHover.classList.remove('vhover');
          lastVHover = hit || null;
          if (lastVHover) lastVHover.classList.add('vhover');
          const nextHoverId = lastVHover && lastVHover.dataset && lastVHover.dataset.buy ? lastVHover.dataset.buy : '';
          if (nextHoverId !== buyHoverId) {
            buyHoverId = nextHoverId;
            api.updateBuyEconomyPanel(g);
          }
        }
      } else if (lastVHover) {
        clearVHover();
      }
      if (!(g.mode.canBuy && g.mode.canBuy(g.player)) || !g.player.alive) { api.closeBuy(); return; }
      api.renderBuy(g);
    },
    buyClick(g) {
      const el = document.elementFromPoint(Input.cursorX, Input.cursorY);
      const closeBtn = el && el.closest && el.closest('[data-buy-close]');
      if (closeBtn || !(el && el.closest && el.closest('.bm'))) {
        api.closeBuy();
        Sound.play('ui_click', { vol: 0.35 });
        return;
      }
      const qb = el && el.closest && el.closest('[data-qbuy]');
      if (qb) {
        if (qb.dataset.qbuy === 'f1') g.quickBuy(g.player, true);
        else if (qb.dataset.qbuy === 'f2') g.rebuyLast(g.player, true);
        return;
      }
      const it = el && el.closest && el.closest('[data-buy]');
      if (it) g.buy(g.player, it.dataset.buy, true);
    },
    buyRightClick(g) {
      const el = document.elementFromPoint(Input.cursorX, Input.cursorY);
      const it = el && el.closest && el.closest('[data-buy]');
      if (it && typeof g.refund === 'function') {
        const refunded = g.refund(it.dataset.buy);
        if (refunded) {
          Sound.play('ui_buy', { vol: 0.45 });
          api.moneyFlash();
          buySig = '';
          api.renderBuy(g);
          return true;
        }
      }
      api.closeBuy();
      Sound.play('ui_click', { vol: 0.35 });
      return false;
    },
    buyKey(g, n) {
      const effMenu = api.getEffectiveBuyMenu(g);
      if (buyCat < 0) { if (n >= 1 && n <= effMenu.length) { buyCat = n - 1; Sound.play('ui_click'); api.renderBuy(g); } return; }
      const id = effMenu[buyCat] && effMenu[buyCat].items[n - 1];
      if (id) g.buy(g.player, id, true);
      buyCat = -1;
      api.renderBuy(g);
    },

    // ---------------- C08 富媒体对局加载页（零人为延迟、绝不暴露敌方精确出生点） ----------------
    _mlTipTimer: null,
    _mlTipIdx: 0,
    _mlTips: [],
    _mlVisible: false,

    isMatchLoadingVisible() {
      const el = E.matchLoadingOverlay || $('matchLoadingOverlay');
      return !!(this._mlVisible && el && !el.classList.contains('hidden'));
    },

    drawMatchLoadingMinimap(canvas, overview) {
      if (!canvas) return;
      const ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return;
      const W = canvas.width || 220;
      const H = canvas.height || 220;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#0b1120';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        ctx.beginPath(); ctx.moveTo((W * i) / 4, 0); ctx.lineTo((W * i) / 4, H); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, (H * i) / 4); ctx.lineTo(W, (H * i) / 4); ctx.stroke();
      }
      const ov = overview && typeof overview === 'object' ? overview : {};
      // 坐标系映射 [-56, 56] -> [16, W-16]
      const toPt = (x, z) => [
        clamp(((Number(x) || 0) + 56) / 112, 0.08, 0.92) * W,
        clamp(((Number(z) || 0) + 56) / 112, 0.08, 0.92) * H,
      ];
      // 严格只绘制己方允许展示的出生区（严禁读取或绘制敌方精确出生点）
      const own = ov.ownSpawnZone;
      if (own && Array.isArray(own.min) && Array.isArray(own.max)) {
        const [x0, y0] = toPt(own.min[0], own.min[1]);
        const [x1, y1] = toPt(own.max[0], own.max[1]);
        const rx = Math.min(x0, x1), ry = Math.min(y0, y1);
        const rw = Math.max(24, Math.abs(x1 - x0)), rh = Math.max(20, Math.abs(y1 - y0));
        ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.6;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.fillStyle = '#bae6fd';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(own.label || '我方出生区', rx + rw * 0.5, ry + rh * 0.5 + 3);
      }
      // 包点标记 (A / B)
      const sites = Array.isArray(ov.sites) ? ov.sites : [];
      for (const s of sites) {
        if (!s) continue;
        const [sx, sy] = toPt(s.x != null ? s.x : (s.pos && s.pos[0]), s.z != null ? s.z : (s.pos && s.pos[1]));
        ctx.fillStyle = 'rgba(251, 191, 36, 0.24)';
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(sx, sy, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fef3c7';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(s.id || s.label || 'A').slice(0, 2), sx, sy + 4);
      }
    },

    updateMatchLoadingRoster(rosters) {
      const ctEl = E.mlRosterCT || $('mlRosterCT');
      const tEl = E.mlRosterT || $('mlRosterT');
      const r = rosters && typeof rosters === 'object' ? rosters : {};
      const renderSide = (el, list) => {
        if (!el) return;
        const arr = Array.isArray(list) ? list : [];
        if (!arr.length) {
          el.innerHTML = '<div class="ml-roster-row"><span>待定队员</span><span>—</span></div>';
          return;
        }
        el.innerHTML = arr.slice(0, 8).map((p) => {
          const name = esc((p && p.name) || '特勤干员');
          const tag = p && p.isBot ? 'BOT' : (p && p.rankName ? esc(p.rankName) : '玩家');
          return `<div class="ml-roster-row${p && p.isMe ? ' me' : ''}"><span>${name}</span><span>${tag}</span></div>`;
        }).join('');
      };
      renderSide(ctEl, r.CT);
      renderSide(tEl, r.T);
    },

    showMatchLoading(opts) {
      const overlay = E.matchLoadingOverlay || $('matchLoadingOverlay');
      if (!overlay) return;
      const o = opts && typeof opts === 'object' ? opts : {};
      const mapId = o.mapId || 'dust';
      const viewerTeam = o.viewerTeam === 'T' ? 'T' : 'CT';
      const overview = (typeof MapsV9 !== 'undefined' && typeof MapsV9.getLoadingOverview === 'function')
        ? MapsV9.getLoadingOverview(mapId, viewerTeam)
        : {
          id: mapId,
          name: o.mapName || mapId,
          en: String(mapId).toUpperCase(),
          desc: o.mapDesc || '正在载入战术地图与导航网格…',
          accent: '#38bdf8',
          preview: { gradient: 'linear-gradient(135deg, #1e293b, #0f172a)', imageUrl: '', fallbackText: o.mapName || mapId },
          sites: [{ id: 'A', x: 18, z: -18 }, { id: 'B', x: -18, z: -18 }],
          ownSpawnZone: viewerTeam === 'CT'
            ? { min: [-12, -44], max: [12, -32], label: 'CT 允许出生区' }
            : { min: [-12, 32], max: [12, 44], label: 'T 允许出生区' },
          tips: ['静步接近转角可隐藏脚步声。', '按 B 打开购买菜单可查看下回合胜负经济预估。', '善用烟雾弹封锁狙击长枪线。'],
        };

      const vis = E.mlMapVisual || $('mlMapVisual');
      const img = E.mlMapImg || $('mlMapImg');
      const fb = E.mlMapFallback || $('mlMapFallback');
      const titleEl = E.mlMapTitle || $('mlMapTitle');
      const enEl = E.mlMapEn || $('mlMapEn');
      const descEl = E.mlMapDesc || $('mlMapDesc');
      const modeEl = E.mlModeBadge || $('mlModeBadge');
      const legendEl = E.mlMinimapLegend || $('mlMinimapLegend');

      if (vis && overview.preview && overview.preview.gradient) {
        vis.style.background = overview.preview.gradient;
      }
      if (modeEl) modeEl.textContent = o.modeLabel || o.mode || '战术对局';
      if (titleEl) titleEl.textContent = overview.name || mapId;
      if (enEl) enEl.textContent = overview.en || String(mapId).toUpperCase();
      if (descEl) descEl.textContent = overview.desc || (overview.preview && overview.preview.fallbackText) || '';
      if (legendEl) legendEl.textContent = `已显示 ${viewerTeam} 允许出生区与包点 · 敌方坐标已加密隐藏`;

      // C08 (#35): 正常加载显示真实地图实景预览，仅在明确缺失或图片加载失败时切换文字回退，绝不出现破图
      if (img) {
        const defaultUrl = (overview.preview && overview.preview.imageUrl)
          || (typeof MapsV9 !== 'undefined' && typeof MapsV9.renderMapScenePreview === 'function' ? MapsV9.renderMapScenePreview(mapId) : '');
        const url = (o.imageUrl !== undefined ? o.imageUrl : defaultUrl) || '';
        img.onload = () => {
          img.classList.remove('hidden');
          img.dataset.fallbackActive = '0';
          if (fb) fb.classList.remove('text-fallback-active');
        };
        img.onerror = () => {
          img.classList.add('hidden');
          img.dataset.fallbackActive = '1';
          if (fb) fb.classList.add('text-fallback-active');
        };
        if (url) {
          img.dataset.fallbackActive = '0';
          if (fb) fb.classList.remove('text-fallback-active');
          img.src = url;
          img.classList.remove('hidden');
        } else {
          img.removeAttribute('src');
          img.classList.add('hidden');
          img.dataset.fallbackActive = '1';
          if (fb) fb.classList.add('text-fallback-active');
        }
      }

      // 双方阵容（支持后续通过 updateMatchLoadingRoster 实时更新）
      this.updateMatchLoadingRoster(o.rosters || { CT: [], T: [] });

      // 个人展示卡（军衔、军牌样式、当前主力武器与手套）
      const pcEl = E.mlPersonalCard || $('mlPersonalCard');
      if (pcEl) {
        const p = o.personal || {};
        const pName = esc(p.name || (typeof Lobby !== 'undefined' && Lobby.myName ? Lobby.myName() : '特勤干员'));
        const rankName = esc(p.rankName || '战术干员');
        const dogtag = esc(p.dogtagStyle || (Settings && Settings.data && Settings.data.dogtagStyle) || 'tactical_steel');
        const wepName = esc(p.weaponName || (viewerTeam === 'T' ? 'AK-47' : 'M4A4'));
        const tagTxt = p.nameTag ? ` 「${esc(p.nameTag)}」` : '';
        const gloveName = esc(p.gloveName || '默认战术手套');
        pcEl.innerHTML =
          `<div class="ml-sec-title">个人展示卡 · ${viewerTeam}</div>` +
          `<div class="ml-pc-name">${pName}</div>` +
          `<div class="ml-pc-meta">军衔：<b>${rankName}</b> · 军牌：${dogtag}</div>` +
          `<div class="ml-pc-meta">主力武器：<b>${wepName}</b>${tagTxt}</div>` +
          `<div class="ml-pc-meta">装备手套：<b>${gloveName}</b></div>`;
      }

      this.drawMatchLoadingMinimap(E.mlMinimapCanvas || $('mlMinimapCanvas'), overview);

      // 技巧轮播
      const tips = Array.isArray(overview.tips) && overview.tips.length
        ? overview.tips
        : ['按 E 可主动立即拾取地面武器。', '急停后首发精度最高，移动射击会增大散布。'];
      this._mlTips = tips;
      this._mlTipIdx = 0;
      const tipEl = E.mlTipText || $('mlTipText');
      if (tipEl) tipEl.textContent = tips[0];
      if (this._mlTipTimer) { clearInterval(this._mlTipTimer); this._mlTipTimer = null; }
      if (tips.length > 1) {
        this._mlTipTimer = setInterval(() => {
          if (!this._mlVisible || !this._mlTips.length) return;
          this._mlTipIdx = (this._mlTipIdx + 1) % this._mlTips.length;
          const el = E.mlTipText || $('mlTipText');
          if (el) el.textContent = this._mlTips[this._mlTipIdx];
        }, 3200);
      }

      this._mlVisible = true;
      overlay.classList.remove('hidden');
    },

    hideMatchLoading() {
      // 零人为最小等待：资源就绪后立即同步隐藏
      this._mlVisible = false;
      if (this._mlTipTimer) {
        clearInterval(this._mlTipTimer);
        this._mlTipTimer = null;
      }
      const overlay = E.matchLoadingOverlay || $('matchLoadingOverlay');
      if (overlay) overlay.classList.add('hidden');
    },
  };
  return api;
})();
