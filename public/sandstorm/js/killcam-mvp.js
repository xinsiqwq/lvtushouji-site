'use strict';
// ======================================================================
//  killcam-mvp.js —— SANDSTORM v5.0 击杀回放 (Killcam)、赛后 3D MVP 特写舞台
//                    与连杀/战术勋章流光横幅引擎
// ======================================================================
const KillcamMVP = (() => {
  const SAMPLE_HZ = 20;
  const SAMPLE_DT = 1 / SAMPLE_HZ;
  const MAX_SAMPLES = 64; // 3.2 秒环形缓冲
  const KILLCAM_DUR = 2.5;

  // 每个角色的 20Hz 姿态快照环
  const buffers = new Map();
  let sampleAcc = 0;

  // 击杀回放状态
  let kc = {
    available: false,
    active: false,
    promptT: 0,
    playT: 0,
    duration: KILLCAM_DUR,
    frames: [],
    killerId: 0,
    killerRef: null,
    killerName: '',
    killerTeam: 'T',
    weaponId: '',
    weaponName: '',
    hs: false,
    wall: false,
    adsAmount: 0,
    scoped: 0,
    recoilOffsetX: 0,
    recoilOffsetY: 0,
  };

  // 赛后 3D MVP 领奖台状态
  let mvpState = {
    active: false,
    t: 0,
    data: null,
    group: null,
    scene: null,
    human: null,
    spot: null,
    particles: null,
    basePos: new THREE.Vector3(),
    baseYaw: 0,
  };

  // 勋章横幅队列与对局统计辅助
  const bannerQueue = [];
  let activeBanner = null;
  let firstBloodClaimed = false;
  const heBurstTracker = new Map(); // attackerId -> { t, count }

  function resetKillcam() {
    kc.available = false;
    kc.active = false;
    kc.promptT = 0;
    kc.playT = 0;
    kc.frames = [];
    kc.killerId = 0;
    kc.killerRef = null;
    kc.adsAmount = 0;
    kc.scoped = 0;
    kc.recoilOffsetX = 0;
    kc.recoilOffsetY = 0;
  }

  function clearMvpStage() {
    if (mvpState.group && mvpState.scene) {
      mvpState.scene.remove(mvpState.group);
      if (typeof Models !== 'undefined' && Models.disposeObject) {
        Models.disposeObject(mvpState.group);
      }
    }
    if (typeof Sound !== 'undefined' && typeof Sound.skipMvpMusic === 'function') {
      Sound.skipMvpMusic();
    }
    mvpState.active = false;
    mvpState.t = 0;
    mvpState.data = null;
    mvpState.group = null;
    mvpState.scene = null;
    mvpState.human = null;
    mvpState.spot = null;
    mvpState.particles = null;
  }

  function isKillcamAllowed(game) {
    if (!game || !game.mode) return false;
    const mid = game.mode.id;
    if (mid === 'parkour' || mid === 'range' || game.isTestFire) return false;
    if (game.opts && game.opts.killcam === false) return false;
    if (game.opts && game.opts.killcam === true) return true;
    const isCompOnline = !!game.net && (mid === 'comp' || mid === 'wingman' || mid === 'retake');
    if (isCompOnline) return false; // 联机爆破默认关闭防止报点
    if (typeof Settings !== 'undefined' && Settings.data && Settings.data.killcamEnabled === false) return false;
    return true;
  }

  function pushSample(actor, now) {
    let ring = buffers.get(actor.id);
    if (!ring) {
      ring = [];
      buffers.set(actor.id, ring);
    }
    ring.push({
      t: now,
      x: actor.pos.x,
      y: actor.pos.y,
      z: actor.pos.z,
      eyeY: actor.eyeHeight ? actor.eyeHeight() : 1.6,
      yaw: actor.yaw || 0,
      pitch: actor.pitch || 0,
      recoilP: (actor.recoilP || 0) * 0.58 + (actor.punchP || 0),
      recoilY: (actor.recoilY || 0) * 0.58 + (actor.punchY || 0),
      adsAmount: actor.adsAmount || (actor.scoped ? 1 : 0),
      scoped: actor.scoped || 0,
      weaponId: actor.weapon ? actor.weapon.id : '',
      firing: (now - (actor.lastShot || -9)) < 0.08,
    });
    if (ring.length > MAX_SAMPLES) ring.shift();
  }

  function playMedalChime(tier) {
    if (typeof Sound === 'undefined' || !Sound.play) return;
    try {
      if (Sound.has && Sound.has('medal_chime')) {
        Sound.play('medal_chime', { vol: 0.62, rate: tier >= 2 ? 1.12 : 1.0 });
      } else {
        Sound.play(tier >= 2 ? 'level_up' : 'kill_hs', { vol: 0.52, rate: tier >= 2 ? 1.08 : 1.15 });
      }
    } catch (e) { /* ignore */ }
  }

  function emitMedal(id, title, subtitle, color = '#f59e0b', tier = 1) {
    const item = {
      id: String(id || 'medal'),
      title: String(title || ''),
      subtitle: String(subtitle || ''),
      color: color || '#f59e0b',
      t: 0,
      dur: 2.6,
      tier,
    };
    if (!activeBanner) {
      activeBanner = item;
      playMedalChime(tier);
    } else {
      if (bannerQueue.length >= 4) bannerQueue.shift();
      bannerQueue.push(item);
    }
  }

  function computeMvpTitle(game, actor) {
    const mid = game && game.mode ? game.mode.id : '';
    const k = actor.kills || 0;
    const hs = actor.headshots || 0;
    const hsRate = k > 0 ? hs / k : 0;
    const heKills = (actor.weaponKills && actor.weaponKills.he) || 0;
    const meleeKills = ['knife', 'butterfly', 'karambit', 'm9', 'katana', 'tomahawk']
      .reduce((acc, w) => acc + ((actor.weaponKills && actor.weaponKills[w]) || 0), 0);

    if (mid === 'zombie') {
      return actor.isZombie ? '异变霸主' : '生化救世主';
    }
    if (mid === 'knife_arena' || meleeKills >= 4) {
      return '连斩死神';
    }
    if (heKills >= 2 || (actor.heDamageDealt || 0) >= 240) {
      return '高爆毁灭者';
    }
    if ((mid === 'comp' || mid === 'wingman' || mid === 'retake') && (actor.mvp || 0) >= 2) {
      return '爆破专家';
    }
    if (k >= 5 && hsRate >= 0.45) {
      return '神枪手';
    }
    if ((actor.maxRoundKills || 0) >= 4) {
      return '连斩死神';
    }
    return '爆破专家';
  }

  function pickPodiumSpot(game) {
    const m = game && game.map;
    if (m && m.mvpStage && m.mvpStage.pos) {
      const p = m.mvpStage.pos;
      const pos = Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : new THREE.Vector3(p.x || 0, p.y || 0, p.z || 0);
      return { pos, yaw: typeof m.mvpStage.yaw === 'number' ? m.mvpStage.yaw : 0 };
    }
    if (m && m.mvpSpot) {
      const p = m.mvpSpot.pos || m.mvpSpot;
      const pos = Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : new THREE.Vector3(p.x || 0, p.y || 0, p.z || 0);
      return { pos, yaw: typeof m.mvpSpot.yaw === 'number' ? m.mvpSpot.yaw : 0 };
    }
    const cand = (m && m.sites && m.sites.A && m.sites.A.center) ||
      (m && m.points && (m.points.mid || Object.values(m.points)[0])) ||
      (m && m.spawns && m.spawns.CT && m.spawns.CT[0]) ||
      new THREE.Vector3(0, 0, 0);
    const pos = cand.clone ? cand.clone() : new THREE.Vector3(cand.x || 0, cand.y || 0, cand.z || 0);
    if (game && game.world && typeof game.world.surfaceTop === 'function') {
      const top = game.world.surfaceTop(pos.x, pos.z, pos.y + 1.5);
      if (Number.isFinite(top)) pos.y = top;
    }
    return { pos, yaw: 0 };
  }

  function safeMvpMusicKit(rawId, isPlayer) {
    const id = String(rawId || 'default_sandstorm');
    const valid = (typeof Sound !== 'undefined' && Sound.MVP_MUSIC_KIT_MAP && Sound.MVP_MUSIC_KIT_MAP[id])
      ? id
      : 'default_sandstorm';
    if (isPlayer && typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.isCosmeticUnlocked === 'function') {
      if (!AchievementsV9.isCosmeticUnlocked('music', valid)) return 'default_sandstorm';
    }
    return valid;
  }

  function safeDogtagStyle(rawId, isPlayer) {
    const id = String(rawId || 'tactical_steel');
    if (isPlayer && typeof AchievementsV9 !== 'undefined' && typeof AchievementsV9.isCosmeticUnlocked === 'function') {
      if (!AchievementsV9.isCosmeticUnlocked('dogtag', id)) return 'tactical_steel';
    }
    return id;
  }

  // R06 (#14): 与 game.js & sandstorm.ts 严格同源的规范 MVP 排序器
  // 降序：mvps -> kills -> damage -> -deaths -> userId/actorId/name 稳定字典序
  function compareCanonicalMvp(a, b) {
    if (typeof Game !== 'undefined' && typeof Game.compareMvpCandidates === 'function') {
      return Game.compareMvpCandidates(a, b);
    }
    const mvpsA = Math.max(0, Math.round(Number(a && (a.mvps != null ? a.mvps : a.mvp)) || 0));
    const mvpsB = Math.max(0, Math.round(Number(b && (b.mvps != null ? b.mvps : b.mvp)) || 0));
    if (mvpsB !== mvpsA) return mvpsB - mvpsA;

    const killsA = Math.max(0, Math.round(Number(a && a.kills) || 0));
    const killsB = Math.max(0, Math.round(Number(b && b.kills) || 0));
    if (killsB !== killsA) return killsB - killsA;

    const dmgA = Math.max(0, Math.round(Number(a && (a.damage != null ? a.damage : a.damageDealt)) || 0));
    const dmgB = Math.max(0, Math.round(Number(b && (b.damage != null ? b.damage : b.damageDealt)) || 0));
    if (dmgB !== dmgA) return dmgB - dmgA;

    const deathsA = Math.max(0, Math.round(Number(a && a.deaths) || 0));
    const deathsB = Math.max(0, Math.round(Number(b && b.deaths) || 0));
    if (deathsA !== deathsB) return deathsA - deathsB;

    const idA = `${String((a && a.userId) || '').trim()}\0${String((a && (a.actorId != null ? a.actorId : a.id)) || '').trim()}\0${String((a && a.name) || '')}`;
    const idB = `${String((b && b.userId) || '').trim()}\0${String((b && (b.actorId != null ? b.actorId : b.id)) || '').trim()}\0${String((b && b.name) || '')}`;
    return idA < idB ? -1 : (idA > idB ? 1 : 0);
  }

  function resolveCanonicalMvp(rows, opts) {
    if (typeof Game !== 'undefined' && typeof Game.resolveCanonicalMvp === 'function') {
      return Game.resolveCanonicalMvp(rows, opts);
    }
    if (!Array.isArray(rows) || !rows.length) return null;
    const ranked = rows.slice().sort(compareCanonicalMvp);
    const top = ranked[0] || null;
    if (!top) return null;
    const isDraw = !!(opts && (opts.draw || opts.winnerTeam === 'draw'));
    const topKills = Math.max(0, Math.round(Number(top.kills) || 0));
    const topMvps = Math.max(0, Math.round(Number(top.mvps != null ? top.mvps : top.mvp) || 0));
    const topDmg = Math.max(0, Math.round(Number(top.damage != null ? top.damage : top.damageDealt) || 0));
    if (isDraw && topKills <= 0 && topMvps <= 0 && topDmg <= 0) {
      return null;
    }
    return top;
  }

  function matchMvpActor(actors, mvpCard, summary) {
    if (!mvpCard) return null;
    const list = Array.isArray(actors) ? actors.filter(Boolean) : [];
    const targetUid = String(
      (summary && summary.mvpUserId) || (mvpCard && mvpCard.userId) || '',
    ).trim();
    const rawAid = (summary && summary.mvpActorId != null)
      ? summary.mvpActorId
      : (mvpCard.actorId != null ? mvpCard.actorId : (mvpCard.id != null ? mvpCard.id : null));
    const targetAid = rawAid != null && String(rawAid).trim() !== '' ? String(rawAid).trim() : '';

    // 1. 优先按认证 userId 精确匹配（同名玩家不歧义）
    if (targetUid) {
      const byUid = list.find((a) => !a.isBot && a.userId && String(a.userId).trim() === targetUid);
      if (byUid) return byUid;
    }
    // 2. 次优按稳定 actorId / id / pid 精确匹配
    if (targetAid) {
      const byAid = list.find((a) => {
        if (a.id != null && String(a.id).trim() === targetAid) return true;
        if (a.actorId != null && String(a.actorId).trim() === targetAid) return true;
        if (a.pid != null && (`pid_${a.pid}` === targetAid || String(a.pid) === targetAid)) return true;
        if (a.id != null && `p_${a.id}` === targetAid) return true;
        return false;
      });
      if (byAid) return byAid;
    }
    // 3. 兜底按名称与统计匹配（绝不改用偏离规范的比较器重排！）
    if (mvpCard.name) {
      const nameMatches = list.filter((a) => a.name === mvpCard.name);
      if (nameMatches.length === 1) return nameMatches[0];
      if (nameMatches.length > 1) {
        const cardMvps = Number(mvpCard.mvps != null ? mvpCard.mvps : (mvpCard.mvp || 0));
        const exact = nameMatches.find((a) =>
          (!mvpCard.team || a.team === mvpCard.team) &&
          Number(a.kills || 0) === Number(mvpCard.kills || 0) &&
          Number(a.mvp || 0) === cardMvps &&
          Number(a.deaths || 0) === Number(mvpCard.deaths || 0),
        );
        if (exact) return exact;
        return nameMatches.slice().sort(compareCanonicalMvp)[0];
      }
    }
    // 4. 若 MVP 玩家已掉线离开 actors 列表，使用 summary.mvp 构造只读展示替身，严禁替换成其他角色
    return {
      id: rawAid != null ? rawAid : 0,
      userId: targetUid || null,
      name: mvpCard.name || '特勤干员',
      team: mvpCard.team || 'CT',
      kills: Number(mvpCard.kills || 0),
      deaths: Number(mvpCard.deaths || 0),
      assists: Number(mvpCard.assists || 0),
      headshots: Number(mvpCard.headshots || 0),
      damageDealt: Number(mvpCard.damage != null ? mvpCard.damage : (mvpCard.damageDealt || 0)),
      mvp: Number(mvpCard.mvps != null ? mvpCard.mvps : (mvpCard.mvp || 0)),
      isBot: !!mvpCard.isBot,
      disconnected: !!mvpCard.disconnected,
      isPlayer: !!mvpCard.isPlayer,
      mvpMusicKit: mvpCard.mvpMusicKit || 'default_sandstorm',
      dogtagStyle: mvpCard.dogtagStyle || 'tactical_steel',
    };
  }

  function buildPostMatchSummary(game) {
    if (!game) return null;
    const raw = (typeof game.getMatchSummary === 'function' ? game.getMatchSummary() : null) || game.matchSummary || null;
    const actors = Array.isArray(game.actors) ? game.actors.filter(Boolean) : [];
    const md = game.mode || {};
    const scoreCT = raw && raw.score ? Number(raw.score.CT || 0) : Number((md.score && md.score.CT) || 0);
    const scoreT = raw && raw.score ? Number(raw.score.T || 0) : Number((md.score && md.score.T) || 0);
    const draw = raw && raw.draw != null ? !!raw.draw : (scoreCT === scoreT);
    const winnerTeam = (raw && raw.winnerTeam) || (draw ? 'draw' : (scoreCT > scoreT ? 'CT' : 'T'));

    const mapActorCard = (a) => {
      if (!a) return null;
      const k = Number(a.kills || 0), d = Number(a.deaths || 0), ast = Number(a.assists || 0);
      const dmg = Math.round(Number(a.damageDealt != null ? a.damageDealt : (a.damage || 0)));
      const hs = Number(a.headshots || 0);
      const mvpCount = Number(a.mvps != null ? a.mvps : (a.mvp || 0));
      const idVal = a.id != null ? a.id : (a.pid || a.name || '');
      return {
        id: idVal,
        actorId: a.actorId != null ? a.actorId : idVal,
        userId: (a.userId && !a.isBot) ? String(a.userId) : null,
        name: String(a.name || (a.isBot ? '机器人' : '特勤干员')),
        team: a.team || 'CT',
        kills: k,
        deaths: d,
        assists: ast,
        damage: dmg,
        headshots: hs,
        mvp: mvpCount,
        mvps: mvpCount,
        isBot: !!a.isBot,
        disconnected: !!a.disconnected,
        isPlayer: !!a.isPlayer,
        dogtagStyle: safeDogtagStyle(a.dogtagStyle || (a.isPlayer && typeof AchievementsV9 !== 'undefined' && AchievementsV9.getEquippedDogtagStyle ? AchievementsV9.getEquippedDogtagStyle() : 'tactical_steel'), !!a.isPlayer),
        mvpMusicKit: safeMvpMusicKit(a.mvpMusicKit || (a.isPlayer && typeof AchievementsV9 !== 'undefined' && AchievementsV9.getEquippedMvpMusicKit ? AchievementsV9.getEquippedMvpMusicKit() : 'default_sandstorm'), !!a.isPlayer),
      };
    };

    const teams = raw && raw.teams && (Array.isArray(raw.teams.CT) || Array.isArray(raw.teams.T))
      ? {
          CT: (raw.teams.CT || []).map(mapActorCard).filter(Boolean),
          T: (raw.teams.T || []).map(mapActorCard).filter(Boolean),
        }
      : {
          CT: actors.filter((a) => a.team === 'CT').map(mapActorCard).sort(compareCanonicalMvp),
          T: actors.filter((a) => a.team === 'T').map(mapActorCard).sort(compareCanonicalMvp),
        };

    const allCards = [...teams.CT, ...teams.T];
    const pickBest = (existing, field) => {
      if (existing && existing.name) {
        const val = existing.value != null ? Number(existing.value) : Number(existing[field] || 0);
        return Object.assign({}, existing, { value: Number.isFinite(val) ? val : 0 });
      }
      if (!allCards.length) return null;
      const top = allCards.slice().sort((a, b) => (b[field] - a[field]) || (b.kills - a.kills))[0];
      return top && top[field] > 0 ? { name: top.name, team: top.team, value: top[field], isBot: top.isBot, disconnected: top.disconnected } : null;
    };

    // V4 #14: 若上游摘要显式携带 mvp 属性（含 mvp: null 零贡献平局），必须严格保留，严禁伪造 "你" 或 actors[0]！
    const hasExplicitMvp = Boolean(raw && Object.prototype.hasOwnProperty.call(raw, 'mvp'));
    let mvpCard = null;
    if (hasExplicitMvp) {
      if (raw.mvp) {
        const mvpCount = Number(raw.mvp.mvps != null ? raw.mvp.mvps : (raw.mvp.mvp || 0));
        mvpCard = Object.assign({}, raw.mvp, {
          mvp: mvpCount,
          mvps: mvpCount,
          mvpMusicKit: safeMvpMusicKit(raw.mvp.mvpMusicKit || raw.mvpMusicKit, !!raw.mvp.isPlayer),
          dogtagStyle: safeDogtagStyle(raw.mvp.dogtagStyle, !!raw.mvp.isPlayer),
        });
      } else {
        mvpCard = null;
      }
    } else {
      const resolved = resolveCanonicalMvp(allCards, { draw, winnerTeam });
      if (resolved) {
        mvpCard = Object.assign({}, resolved, {
          mvpMusicKit: safeMvpMusicKit(resolved.mvpMusicKit, !!resolved.isPlayer),
          dogtagStyle: safeDogtagStyle(resolved.dogtagStyle, !!resolved.isPlayer),
        });
      }
    }

    const mvpActorId = mvpCard
      ? (raw && raw.mvpActorId != null
          ? String(raw.mvpActorId)
          : (mvpCard.actorId != null ? String(mvpCard.actorId) : (mvpCard.id != null ? String(mvpCard.id) : null)))
      : null;
    const mvpUserId = mvpCard
      ? ((raw && raw.mvpUserId) ? String(raw.mvpUserId) : (mvpCard.userId ? String(mvpCard.userId) : null))
      : null;
    const mvpName = mvpCard ? String(mvpCard.name || '') : null;
    const mvpMusicKit = mvpCard
      ? safeMvpMusicKit(
          (raw && (raw.mvpMusicKit || (raw.mvp && raw.mvp.mvpMusicKit))) || mvpCard.mvpMusicKit || 'default_sandstorm',
          !!mvpCard.isPlayer,
        )
      : null;
    const perRoundHistory = Array.isArray(raw && raw.perRoundHistory)
      ? raw.perRoundHistory
      : (Array.isArray(md.roundHistory) ? md.roundHistory : []);

    const utilityStats = (raw && raw.utilityStats)
      || (typeof RoundReplay !== 'undefined' && RoundReplay.Utility && typeof RoundReplay.Utility.getAllStats === 'function'
        ? RoundReplay.Utility.getAllStats()
        : null);

    const isSpectator = Boolean(game && (game.spectatorOnly || (game.net && game.net.isSpectator)));
    const isTraining = Boolean(
      (raw && raw.isTraining) ||
      (game && typeof window !== 'undefined' && window.RetakeEditor && typeof window.RetakeEditor.shouldExcludeFromFormalStats === 'function' && window.RetakeEditor.shouldExcludeFromFormalStats(game)),
    );
    const usePersonalFromRaw = Boolean(raw && raw._personalComputed && !isSpectator && !isTraining);
    let xpGain = usePersonalFromRaw ? Number(raw.xpGain || 0) : 0;
    let levelBefore = usePersonalFromRaw ? (raw.levelBefore || null) : null;
    let levelAfter = usePersonalFromRaw ? (raw.levelAfter || null) : null;
    let unlocks = usePersonalFromRaw && Array.isArray(raw.unlocks) ? raw.unlocks : [];

    if (!isSpectator && !isTraining && !usePersonalFromRaw && game && typeof game.computePersonalSummary === 'function') {
      const pers = game.computePersonalSummary({
        modeId: String((raw && raw.modeId) || md.id || 'comp'),
        winnerTeam,
        draw,
        teams,
        mvp: mvpCard,
        isTraining,
      });
      if (pers) {
        xpGain = Number(pers.xpGain || 0);
        levelBefore = pers.levelBefore || null;
        levelAfter = pers.levelAfter || null;
        unlocks = Array.isArray(pers.unlocks) ? pers.unlocks : [];
      }
    }

    return {
      matchId: String((raw && raw.matchId) || game.matchId || (game.net && game.net.roomCode) || 'local'),
      matchGen: Number((raw && raw.matchGen) || game.matchGen || 1),
      modeId: String((raw && raw.modeId) || md.id || 'comp'),
      mapId: String((raw && raw.mapId) || (game.map && game.map.id) || 'dust'),
      score: { CT: scoreCT, T: scoreT },
      winnerTeam,
      draw,
      perRoundHistory,
      teams,
      topKills: pickBest(raw && raw.topKills, 'kills'),
      topAssists: pickBest(raw && raw.topAssists, 'assists'),
      topDamage: pickBest(raw && raw.topDamage, 'damage'),
      mvp: mvpCard,
      mvpActorId,
      mvpUserId,
      mvpName,
      mvpMusicKit,
      xpGain,
      levelBefore,
      levelAfter,
      unlocks,
      isSpectator,
      isTraining,
      _personalComputed: true,
      utilityStats,
      partyPreserved: raw && raw.partyPreserved != null ? !!raw.partyPreserved : !!game.net,
    };
  }

  // 与 src/shared/sandstorm-ranks.ts:432-450 严格同源的赛后经验公式（联机 0 贡献败局 = 90，单人 = 50）
  function computeMatchXp(source, won, stats, isMvp) {
    const s = stats && typeof stats === 'object' ? stats : {};
    const kills = Math.max(0, Math.min(60, Math.round(Number(s.kills) || 0)));
    const headshots = Math.max(0, Math.min(kills, Math.round(Number(s.headshots) || 0)));
    const assists = Math.max(0, Math.min(40, Math.round(Number(s.assists) || 0)));
    const isOnline = source === 'online';
    const base = isOnline ? 80 : 40;
    const outcome = won ? (isOnline ? 70 : 30) : 10;
    const combat =
      kills * (isOnline ? 10 : 5) +
      headshots * (isOnline ? 4 : 2) +
      assists * (isOnline ? 3 : 1);
    const mvpBonus = isMvp ? (isOnline ? 50 : 20) : 0;
    return Math.min(1200, Math.max(10, base + outcome + combat + mvpBonus));
  }

  function startMvpPodium(game) {
    clearMvpStage();
    if (!game || !Array.isArray(game.actors) || !game.actors.length) return null;
    if (game.mode && (game.mode.id === 'range' || game.mode.id === 'parkour')) return null;

    const summary = buildPostMatchSummary(game);
    // V4 #14: 若结算摘要明确无 MVP（如全零贡献平局 mvp: null），严格保持无 MVP 舞台且不播放 MVP 音乐或错配军牌
    if (!summary || !summary.mvp) {
      resetKillcam();
      return null;
    }
    const winner = matchMvpActor(game.actors, summary.mvp, summary);
    if (!winner) {
      resetKillcam();
      return null;
    }

    // 选择 MVP 展示武器（优先击杀最多或主武器）
    let favWid = (winner.inv && winner.inv.primary && winner.inv.primary.id) ||
      winner.lastPrimary ||
      (winner.weapon && winner.weapon.id) ||
      'ak47';
    if (winner.weaponKills) {
      let bestK = 0;
      for (const wid of Object.keys(winner.weaponKills)) {
        if (winner.weaponKills[wid] > bestK && typeof WEAPONS !== 'undefined' && WEAPONS[wid] && WEAPONS[wid].type !== 'grenade') {
          bestK = winner.weaponKills[wid];
          favWid = wid;
        }
      }
    }
    const def = (typeof WEAPONS !== 'undefined' && WEAPONS[favWid]) ? WEAPONS[favWid] : null;
    const skinId = winner.skinOf ? winner.skinOf(favWid) : (typeof Skins !== 'undefined' ? Skins.forWeapon(favWid) : 'default');
    const skinMeta = (typeof Skins !== 'undefined' && Skins.BY_ID && Skins.BY_ID[skinId]) ? Skins.BY_ID[skinId] : null;
    const charmId = (winner.isPlayer && typeof Settings !== 'undefined' && Settings.data)
      ? ((Settings.data.weaponCharms && Settings.data.weaponCharms[favWid]) || Settings.data.charm || 'none')
      : (winner.charm || 'none');

    const spot = pickPodiumSpot(game);
    const group = new THREE.Group();
    group.position.copy(spot.pos);

    // 暗金战术展台基座 + 聚光灯环
    const baseRing = new THREE.Mesh(
      new THREE.CylinderGeometry(1.15, 1.32, 0.12, 32),
      new THREE.MeshStandardMaterial({ color: 0x111827, metalness: 0.72, roughness: 0.28 }),
    );
    baseRing.position.y = 0.06;
    const glowRingGeo = new THREE.RingGeometry(1.08, 1.24, 36);
    glowRingGeo.rotateX(-Math.PI / 2);
    const glowRing = new THREE.Mesh(
      glowRingGeo,
      new THREE.MeshBasicMaterial({
        color: winner.team === 'T' ? 0xf97316 : 0x38bdf8,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    glowRing.position.y = 0.14;
    group.add(baseRing, glowRing);

    // MVP 3D 干员模型
    let human = null;
    if (typeof Models !== 'undefined' && Models.Humanoid) {
      human = new Models.Humanoid(winner.team || 'CT');
      human.root.position.set(0, 0.12, 0);
      human.root.rotation.y = 0;
      const wearVal = winner.wearOf
        ? winner.wearOf(favWid)
        : (typeof Skins !== 'undefined' && Skins.wearForWeapon ? Skins.wearForWeapon(favWid) : 0);
      if (human.setWeapon) human.setWeapon(favWid, skinId, wearVal);
      if (winner.isZombie && typeof FunModes !== 'undefined' && FunModes.applyZombieModelStyle) {
        FunModes.applyZombieModelStyle({ model: human }, winner.isMotherZombie);
      } else if (winner.isHero && typeof FunModes !== 'undefined' && FunModes.applyHeroModelStyle) {
        FunModes.applyHeroModelStyle({ model: human });
      }
      // 挂件附加（若 Gunsmith 可用）
      if (charmId && charmId !== 'none' && typeof Gunsmith !== 'undefined' && typeof Gunsmith.buildCharm === 'function' && human.weapon && human.weapon.group) {
        try {
          const ch = Gunsmith.buildCharm(charmId);
          if (ch) {
            ch.position.set(0.03, -0.02, -0.08);
            human.weapon.group.add(ch);
          }
        } catch (e) { /* ignore */ }
      }
      group.add(human.root);
    }

    // 舞台聚光点光源 + 上升金辉粒子
    const spotLight = new THREE.PointLight(0xffe0a6, 6.5, 9, 1.8);
    spotLight.position.set(0.9, 2.8, 1.6);
    const rimLight = new THREE.PointLight(winner.team === 'T' ? 0xff5a36 : 0x38bdf8, 4.5, 8, 1.8);
    rimLight.position.set(-1.4, 2.0, -1.3);
    group.add(spotLight, rimLight);

    // 24 个环绕上升光点
    const partCount = 24;
    const partPos = new Float32Array(partCount * 3);
    for (let i = 0; i < partCount; i++) {
      const a = (i / partCount) * Math.PI * 2;
      const r = 0.75 + Math.random() * 0.65;
      partPos[i * 3] = Math.cos(a) * r;
      partPos[i * 3 + 1] = 0.2 + Math.random() * 2.2;
      partPos[i * 3 + 2] = Math.sin(a) * r;
    }
    const partGeo = new THREE.BufferGeometry();
    partGeo.setAttribute('position', new THREE.BufferAttribute(partPos, 3));
    const partMat = new THREE.PointsMaterial({
      color: 0xfbbf24,
      size: 0.08,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const particles = new THREE.Points(partGeo, partMat);
    group.add(particles);

    game.scene.add(group);
    resetKillcam();

    const title = computeMvpTitle(game, winner);
    const hsRate = winner.kills > 0 ? Math.round(((winner.headshots || 0) / winner.kills) * 100) : 0;
    const mvpMusicKit = (summary && summary.mvpMusicKit) || safeMvpMusicKit(
      winner.mvpMusicKit || (winner.isPlayer && typeof AchievementsV9 !== 'undefined' && AchievementsV9.getEquippedMvpMusicKit ? AchievementsV9.getEquippedMvpMusicKit() : 'default_sandstorm'),
      !!winner.isPlayer,
    );
    const dogtagStyle = (summary && summary.mvp && summary.mvp.dogtagStyle) || safeDogtagStyle(
      winner.dogtagStyle || (winner.isPlayer && typeof AchievementsV9 !== 'undefined' && AchievementsV9.getEquippedDogtagStyle ? AchievementsV9.getEquippedDogtagStyle() : 'tactical_steel'),
      !!winner.isPlayer,
    );
    const kitMeta = (typeof Sound !== 'undefined' && Sound.getMvpKitMeta) ? Sound.getMvpKitMeta(mvpMusicKit) : { id: mvpMusicKit, name: '沙暴凯旋' };
    const victoryPose = winner.team === 'T' ? 'champion_raise' : 'tactical_salute';
    mvpState.active = true;
    mvpState.t = 0;
    mvpState.group = group;
    mvpState.scene = game.scene;
    mvpState.human = human;
    mvpState.spot = spotLight;
    mvpState.particles = particles;
    mvpState.basePos.copy(spot.pos);
    mvpState.baseYaw = spot.yaw;
    mvpState.data = {
      active: true,
      actorId: summary.mvpActorId != null ? summary.mvpActorId : (winner.id != null ? String(winner.id) : null),
      userId: summary.mvpUserId || (winner.userId && !winner.isBot ? String(winner.userId) : null),
      name: winner.name || '特勤干员',
      team: winner.team || 'CT',
      title,
      subtitle: `${winner.kills || 0} 击杀 · 爆头率 ${hsRate}% · 伤害 ${Math.round(winner.damageDealt || 0)}`,
      weaponId: favWid,
      weaponName: def ? def.name : favWid,
      skinId,
      skinName: skinMeta ? skinMeta.name : skinId,
      charmId,
      dogtagStyle,
      kills: winner.kills || 0,
      deaths: winner.deaths || 0,
      assists: winner.assists || 0,
      headshots: winner.headshots || 0,
      damage: Math.round(winner.damageDealt || 0),
      mvpCount: Number(winner.mvps != null ? winner.mvps : (winner.mvp || 0)),
      isBot: !!winner.isBot,
      disconnected: !!winner.disconnected,
      victoryPose,
      mvpMusicKit,
      mvpMusicKitName: kitMeta ? kitMeta.name : mvpMusicKit,
      summary,
    };
    // C04 赛后 MVP 音乐盒（按 matchId 去重，多人结算只播放一次，尊重个人静音设置）
    if (typeof Sound !== 'undefined' && typeof Sound.playMvpMusic === 'function') {
      const mId = (summary && summary.matchId) || game.matchId || (game.net && game.net.roomCode) || 'local';
      Sound.playMvpMusic(mvpMusicKit, { matchId: mId, preview: false });
    }
    return mvpState.data;
  }

  return {
    isPlaying() { return kc.active; },
    clutchDefuse(seconds) { return Number.isFinite(seconds) && seconds >= 0 && seconds < 1; },

    // Event IDs are shared by kills and medals. A reconnect snapshot closes the
    // prefix; retain holes above it because interpolated remote kills arrive later.
    acceptCombat(game, ev) {
      if (ev.isReplay) return false;
      if (ev.eventId == null) return true; // v7 killfeed
      if (!Number.isSafeInteger(ev.eventId) || ev.eventId <= (game.combatFloor || 0) ||
          typeof ev.matchId !== 'string' || !ev.matchId ||
          (game.matchId && ev.matchId !== game.matchId) ||
          ev.round !== (game.mode.round || 0)) return false;
      game.matchId = ev.matchId;
      const seen = game.combatSeen || (game.combatSeen = new Set());
      if (seen.has(ev.eventId)) return false;
      seen.add(ev.eventId);
      return true;
    },

    // Submit the authoritative flags first. Neon uses the same key in killfeed,
    // so its compatibility fallback cannot infer a medal from the current gun.
    confirmKill(game, data) {
      if (kc.active || !data.killer || data.killer !== game.player || !HUD.onKillConfirm) return;
      if (game && (game.spectating || game.spectatorOnly || game.isReplay)) return;
      const flags = [];
      if (data.hs) flags.push('headshot');
      if (data.wallbang) flags.push('wallbang');
      if (data.smoke || data.throughSmoke) flags.push('throughSmoke');
      if (data.blind || data.flashed || data.flashedKill) flags.push('flashedKill');
      if (data.air || data.jumpShot) flags.push('jumpShot');
      if (data.noscope) flags.push('noscope');
      if (data.knife || data.isMelee || data.knifeKill) flags.push('knifeKill');
      if (data.grenade || data.isHE || data.grenadeKill) flags.push('grenadeKill');
      if (data.lastRound) flags.push('lastRound');
      HUD.onKillConfirm({
        matchId: game.matchId || game.net?.roomCode || 'local', round: game.mode.round || 0,
        eventId: data.eventId, killerId: data.killer.id, victimId: data.victim.id,
        victimName: data.victim.name, wid: data.wid || data.weapon, flags,
      });
    },

    confirmDefuse(ev) {
      if (kc.active || ev.isReplay || !this.clutchDefuse(ev.remaining)) return;
      const desc = '距引爆剩余 ' + ev.remaining.toFixed(3) + ' 秒';
      if (HUD.onAchievement) HUD.onAchievement({ ...ev, type: 'clutch_defuse', desc });
      else emitMedal('clutch_defuse', '极限拆除', desc, '#22d3ee', 2);
    },

    reset(game) {
      buffers.clear();
      sampleAcc = 0;
      firstBloodClaimed = false;
      heBurstTracker.clear();
      bannerQueue.length = 0;
      activeBanner = null;
      resetKillcam();
      clearMvpStage();
      void game;
    },

    onRoundStart() {
      firstBloodClaimed = false;
      heBurstTracker.clear();
      resetKillcam();
    },

    recordTick(game, dt) {
      if (!game || game.over) return;
      sampleAcc += dt;
      if (sampleAcc < SAMPLE_DT) return;
      sampleAcc -= SAMPLE_DT;
      const now = game.time;
      for (const a of game.actors) {
        if (!a || !a.alive || a.disconnected) continue;
        pushSample(a, now);
      }
    },

    onPlayerDeath(game, killer, weaponName, weaponId, hs, wall) {
      resetKillcam();
      if (!killer || !isKillcamAllowed(game)) return;
      const ring = buffers.get(killer.id);
      if (!ring || ring.length < 4) return;
      const endT = ring[ring.length - 1].t;
      const startT = endT - KILLCAM_DUR;
      const slice = ring.filter((s) => s.t >= startT - 0.1).map((s) => Object.assign({}, s));
      if (slice.length < 3) return;
      kc.available = true;
      kc.active = false;
      kc.promptT = 5.0;
      kc.playT = 0;
      kc.duration = clamp(slice[slice.length - 1].t - slice[0].t, 0.8, KILLCAM_DUR);
      kc.frames = slice;
      kc.killerId = killer.id || 0;
      kc.killerRef = killer;
      kc.killerName = killer.name || '对手';
      kc.killerTeam = killer.team || 'T';
      kc.weaponId = weaponId || (slice[slice.length - 1].weaponId || '');
      kc.weaponName = weaponName || (typeof WEAPONS !== 'undefined' && WEAPONS[kc.weaponId] ? WEAPONS[kc.weaponId].name : '');
      kc.hs = !!hs;
      kc.wall = !!wall;
    },

    startKillcam() {
      if (!kc.available || !kc.frames.length) return false;
      kc.active = true;
      kc.playT = 0;
      if (typeof Sound !== 'undefined' && Sound.play) Sound.play('ui_click', { vol: 0.45 });
      return true;
    },

    stopKillcam() {
      kc.active = false;
      kc.available = false;
      kc.promptT = 0;
    },

    isKillcamActive() { return !!kc.active; },
    getKillcamKiller(game) {
      if (!kc.active) return null;
      if (game && Array.isArray(game.actors) && kc.killerId) {
        const found = game.actors.find((a) => a && a.id === kc.killerId);
        if (found) return found;
      }
      return kc.killerRef || null;
    },
    isMvpActive() { return !!mvpState.active; },

    onKill(game, info) {
      if (!info || !game) return;
      const { killer, victim, weaponId, hs, smoke, wall, noscope, isMelee, isHE, isZombieMode } = info;
      if (!killer || killer === victim) return;
      if (!game.isEnemy(killer, victim)) return;
      if (game.mode && (game.mode.id === 'range' || game.mode.id === 'parkour')) return;

      killer.maxRoundKills = Math.max(killer.maxRoundKills || 0, killer.roundKills || 1);
      if (!killer.isPlayer) {
        if (!firstBloodClaimed) firstBloodClaimed = true;
        return;
      }

      // 仅对本机玩家触发顶部流光勋章横幅
      if (!firstBloodClaimed) {
        firstBloodClaimed = true;
        emitMedal('first_blood', '第一滴血 · FIRST BLOOD', '先发制人打开战局', '#ef4444', 1);
      }

      const rk = killer.roundKills || 1;
      if (rk === 2) emitMedal('double', '双杀 · DOUBLE KILL', hs ? '精准爆头连杀' : '行云流水', '#38bdf8', 1);
      else if (rk === 3) emitMedal('triple', '三杀 · TRIPLE KILL', '火力全开！', '#a855f7', 2);
      else if (rk === 4) emitMedal('quadra', '四杀 · QUADRA KILL', '势不可挡！', '#f59e0b', 2);
      else if (rk >= 5) emitMedal('ace', '五杀灭队 · ACE！', '全场统治级演出', '#f43f5e', 3);

      if (isHE || weaponId === 'he') {
        const rec = heBurstTracker.get(killer.id) || { t: -9, count: 0 };
        if (game.time - rec.t <= 0.35) rec.count++;
        else { rec.t = game.time; rec.count = 1; }
        heBurstTracker.set(killer.id, rec);
        if (rec.count >= 2) {
          emitMedal('multi_he', `一雷${rec.count}响 · BOOM!`, '高爆清场大师', '#fb923c', 2);
        }
      }

      if (smoke && hs) {
        emitMedal('smoke_hs', '穿烟爆头 · PHANTOM', '直觉锁定盲射爆头', '#22d3ee', 2);
      } else if (noscope) {
        emitMedal('noscope', '盲狙毙敌 · NOSCOPE', '极速甩枪狙杀', '#fbbf24', 2);
      } else if (wall && hs) {
        emitMedal('wallbang_hs', '穿墙爆头 · WALLBANG', '预判穿透精准击杀', '#f97316', 2);
      }

      if (isMelee && !isZombieMode) {
        emitMedal('knife_humil', '冷兵器羞辱 · HUMILIATION', `刀锋终结 ${victim ? victim.name : '对手'}`, '#ec4899', 2);
      }
      if (isZombieMode && victim && victim.isZombie) {
        emitMedal('zombie_slay', '生化终结 · SLAYER', '重创并消灭异变目标', '#10b981', 1);
      }
    },

    emitMedal,
    startMvpPodium,
    buildPostMatchSummary,
    computeMatchXp,

    update(game, dt) {
      // 更新勋章横幅计时
      if (activeBanner) {
        activeBanner.t += dt;
        if (activeBanner.t >= activeBanner.dur) {
          activeBanner = bannerQueue.shift() || null;
          if (activeBanner) playMedalChime(activeBanner.tier || 1);
        }
      }

      // Killcam 触发/跳过按键监听
      const P = game && game.player;
      if (P && P.alive) {
        if (kc.available || kc.active) resetKillcam();
      } else if (kc.available && !game.over) {
        if (!kc.active) {
          kc.promptT = Math.max(0, kc.promptT - dt);
          if (kc.promptT <= 0) {
            kc.available = false;
          } else if (typeof Input !== 'undefined' && Input.wasPressed && Input.wasPressed('KeyR')) {
            this.startKillcam();
          }
        } else {
          kc.playT += dt;
          const skip = typeof Input !== 'undefined' && Input.wasPressed && (Input.wasPressed('Space') || Input.wasPressed('KeyR'));
          if (skip || kc.playT >= kc.duration) {
            this.stopKillcam();
          }
        }
      }

      // 更新 3D MVP 舞台动画（含 R06 MVP 专属胜利动作/举枪敬礼姿态）
      if (mvpState.active) {
        mvpState.t += dt;
        if (mvpState.human) {
          const posePhase = Math.min(1, mvpState.t / 1.15);
          const ease = 1 - Math.pow(1 - posePhase, 3);
          const salutePitch = 0.08 + ease * 0.16 + Math.sin(mvpState.t * 1.4) * 0.03;
          mvpState.human.update(dt, { speed: 0, crouch: false, pitch: salutePitch, reloading: false, flinch: 0 });
          mvpState.human.root.rotation.y = Math.sin(mvpState.t * 0.55) * 0.28 + ease * 0.14;
          mvpState.human.root.position.y = 0.12 + Math.sin(mvpState.t * 2.2) * 0.015;
          if (mvpState.human.weapon && mvpState.human.weapon.group) {
            mvpState.human.weapon.group.rotation.x = -ease * 0.24 + Math.sin(mvpState.t * 1.8) * 0.04;
          }
        }
        if (mvpState.spot) {
          mvpState.spot.intensity = 6.2 + Math.sin(mvpState.t * 2.4) * 0.9;
        }
        if (mvpState.particles) {
          mvpState.particles.rotation.y += dt * 0.45;
          const attr = mvpState.particles.geometry.attributes.position;
          for (let i = 0; i < attr.count; i++) {
            let y = attr.getY(i) + dt * 0.55;
            if (y > 2.6) y = 0.15;
            attr.setY(i, y);
          }
          attr.needsUpdate = true;
        }
      }
    },

    updateCamera(game, cam, dt) {
      if (mvpState.active) {
        const ang = mvpState.baseYaw + Math.sin(mvpState.t * 0.32) * 0.35;
        const dist = 2.65;
        const cx = mvpState.basePos.x + Math.sin(ang) * dist;
        const cy = mvpState.basePos.y + 1.38 + Math.sin(mvpState.t * 0.8) * 0.06;
        const cz = mvpState.basePos.z + Math.cos(ang) * dist;
        cam.position.lerp(_v1.set(cx, cy, cz), 1 - Math.exp(-dt * 4.5));
        cam.lookAt(mvpState.basePos.x, mvpState.basePos.y + 1.25, mvpState.basePos.z);
        cam.fov = damp(cam.fov, 46, 8, dt);
        cam.updateProjectionMatrix();
        return true;
      }

      if (!kc.active || kc.frames.length < 2) return false;
      const frames = kc.frames;
      const tTarget = frames[0].t + kc.playT;
      let f0 = frames[0], f1 = frames[frames.length - 1];
      for (let i = 1; i < frames.length; i++) {
        if (frames[i].t >= tTarget) {
          f0 = frames[i - 1];
          f1 = frames[i];
          break;
        }
      }
      const span = Math.max(1e-5, f1.t - f0.t);
      const alpha = clamp((tTarget - f0.t) / span, 0, 1);

      const x = lerp(f0.x, f1.x, alpha);
      const y = lerp(f0.y + f0.eyeY, f1.y + f1.eyeY, alpha);
      const z = lerp(f0.z, f1.z, alpha);
      const yaw = f0.yaw + wrapAngle(f1.yaw - f0.yaw) * alpha;
      const pitch = lerp(f0.pitch, f1.pitch, alpha);
      const rp = lerp(f0.recoilP, f1.recoilP, alpha);
      const ry = lerp(f0.recoilY, f1.recoilY, alpha);

      kc.adsAmount = lerp(f0.adsAmount, f1.adsAmount, alpha);
      kc.scoped = f1.scoped || 0;
      kc.recoilOffsetX = -ry;
      kc.recoilOffsetY = -rp;

      cam.position.set(x, y, z);
      cam.rotation.set(clamp(pitch + rp * DEG, -1.55, 1.55), yaw - ry * DEG, 0, 'YXZ');

      const def = typeof WEAPONS !== 'undefined' ? WEAPONS[kc.weaponId] : null;
      let targetFov = hToV((typeof Settings !== 'undefined' && Settings.data && Settings.data.fov) || 92);
      if (kc.scoped && def) {
        const zFov = (def.zoom && def.zoom[Math.min(kc.scoped - 1, def.zoom.length - 1)]) || def.adsFov || 48;
        targetFov = hToV(zFov);
      } else if (kc.adsAmount > 0.05 && def && def.adsFov) {
        targetFov = lerp(targetFov, hToV(def.adsFov), kc.adsAmount);
      }
      cam.fov = damp(cam.fov, targetFov, 18, dt);
      cam.updateProjectionMatrix();
      return true;
    },

    getState() {
      return {
        killcam: {
          available: kc.available,
          active: kc.active,
          promptTimeLeft: Math.max(0, Math.round(kc.promptT * 10) / 10),
          progress: kc.duration > 0 ? clamp(kc.playT / kc.duration, 0, 1) : 0,
          timeLeft: Math.max(0, Math.round((kc.duration - kc.playT) * 10) / 10),
          killerName: kc.killerName,
          killerTeam: kc.killerTeam,
          weaponId: kc.weaponId,
          weaponName: kc.weaponName,
          hs: kc.hs,
          wall: kc.wall,
          adsAmount: kc.adsAmount,
          scoped: kc.scoped,
          recoilOffsetX: kc.recoilOffsetX,
          recoilOffsetY: kc.recoilOffsetY,
        },
        mvp: mvpState.active && mvpState.data ? Object.assign({}, mvpState.data) : { active: false },
        banner: activeBanner ? {
          id: activeBanner.id,
          title: activeBanner.title,
          subtitle: activeBanner.subtitle,
          color: activeBanner.color,
          t: activeBanner.t,
          dur: activeBanner.dur,
          progress: clamp(activeBanner.t / Math.max(0.1, activeBanner.dur), 0, 1),
        } : null,
      };
    },
  };
})();
