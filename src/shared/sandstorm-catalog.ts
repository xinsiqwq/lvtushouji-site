// ============================================================================
// SANDSTORM v5.0 — Canonical Single Source of Truth Catalog
// Maps (10), Client Modes (10), Online Modes (9), Mutators (8),
// Weapons (32), Melee/Knives (6), Skins (21), Charms (6 + none), Honors (6)
// ============================================================================

export type SandstormExtendedMapId =
  | 'neon_harbor'
  | 'polar_outpost'
  | 'abandoned_mall'
  | 'subway_station'
  | 'island_resort'
  | 'foundry_factory'
  | 'ancient_courtyard'
  | 'abyssal_base'
  | 'lost_station';

export type SandstormMapId =
  | 'dust'
  | 'frost'
  | 'harbor'
  | 'mars'
  | 'ship'
  | 'skyline'
  | 'biolab'
  | 'orbital'
  | 'citadel'
  | 'iwanna'
  | SandstormExtendedMapId;

export type SandstormClientModeId =
  | 'comp'
  | 'wingman'
  | 'tdm'
  | 'ffa'
  | 'armsrace'
  | 'retake'
  | 'range'
  | 'zombie'
  | 'parkour'
  | 'knife_arena'
  | 'heist'
  | 'sniper_duel'
  | 'domination'
  | 'escape'
  | 'prophunt';

export type SandstormOnlineModeId =
  | 'elimination'
  | 'deathmatch'
  | 'armsrace'
  | 'retake'
  | 'wingman'
  | 'ffa'
  | 'zombie'
  | 'parkour'
  | 'knife_arena'
  | 'heist'
  | 'sniper_duel'
  | 'domination'
  | 'escape'
  | 'prophunt';

export type SandstormV9ModeId = 'heist' | 'sniper_duel' | 'domination' | 'escape' | 'prophunt';

export type SandstormSniperDuelTeamSize = 1 | 2 | 5;
export type SandstormSniperDuelWeaponId = 'awp' | 'ssg08' | 'scar20' | 'barrett';
export type SandstormSniperDuelRules = {
  teamSize: SandstormSniperDuelTeamSize;
  noscopeOnly: boolean;
  oneShotKill: boolean;
  sniperWeapon?: SandstormSniperDuelWeaponId;
};

export type SandstormModeGroup = 'tactical' | 'arcade' | 'training';

// Classic scripts mirror this catalog in core.js. A04 compares the two at runtime.
export const SANDSTORM_KITS = {
  pistol01: { primary: null, secondary: 'deagle', secondaryReserve: 35, helmet: false, nades: ['flash'] },
  rifle01: { primary: 'ak47', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: ['smoke', 'flash'] },
  smg01: { primary: 'p90', secondary: 'usp', secondaryReserve: 24, helmet: true, nades: ['flash', 'flash'] },
  shotgun01: { primary: 'xm1014', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: ['smoke', 'he'] },
  sniper01: { primary: 'awp', secondary: 'p250', secondaryReserve: 26, helmet: true, nades: ['flash'] },
  light01: { primary: 'famas', secondary: 'glock', secondaryReserve: 40, helmet: false, nades: ['flash', 'smoke'] },
} as const;
export const SANDSTORM_KIT_VERSION = 1;
export const SANDSTORM_KIT_VERSION_V9 = 2;
export const SANDSTORM_KIT_VERSION_MAX = SANDSTORM_KIT_VERSION_V9;
export const SANDSTORM_SUPPORTED_KIT_VERSIONS = [
  SANDSTORM_KIT_VERSION,
  SANDSTORM_KIT_VERSION_V9,
] as const;
export const SANDSTORM_MAX_ACTIVE_NADES = 12;

export function isSandstormDeepSpaceMap(mapId: unknown): boolean {
  const id = typeof mapId === 'string' ? mapId.trim().toLowerCase() : '';
  return id === 'orbital' || id === 'iwanna' || id === 'lost_station';
}

export function isSandstormCompetitiveMode(mode: unknown): boolean {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  return m === 'comp' || m === 'elimination' || m === 'wingman';
}

// F08 + AGENTS.md: 仅标准排位竞技房（comp/elimination/wingman）与深空轨道图/跑酷锁定默认气候；
// 标准非竞技房（TDM/FFA/Domination/Heist 等）允许自由同步全部 6 套气候预设。
export function isSandstormWeatherLocked(
  mode: unknown,
  mapId: unknown,
  isRankedStandard: boolean,
): boolean {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (isSandstormDeepSpaceMap(mapId) || m === 'parkour') return true;
  return Boolean(isRankedStandard && isSandstormCompetitiveMode(m));
}

// Batch 5 M06: Extended entertainment kits (explicitly distinct from the 6 V8 kits above).
export const SANDSTORM_KITS_V9 = {
  akimbo_smoke01: {
    primary: null,
    secondary: 'elite',
    secondaryReserve: 120,
    helmet: true,
    nades: ['smoke', 'smoke'],
    label: '双持加烟',
  },
  melee_taser01: {
    primary: null,
    secondary: null,
    secondaryReserve: 0,
    melee: 'karambit',
    zeus: true,
    helmet: true,
    nades: ['smoke', 'flash'],
    label: '近战加电击',
  },
  nade_fest01: {
    primary: null,
    secondary: 'p250',
    secondaryReserve: 26,
    helmet: true,
    nades: ['he', 'flash', 'smoke'],
    requiresRule: 'infinite_nades',
    label: '无限投掷狂欢',
  },
} as const;

export const SANDSTORM_FUN_RULES_V9 = {
  infinite_nades: {
    id: 'infinite_nades',
    name: '无限投掷（娱乐）',
    shortName: '无限投掷',
    nonRankedOnly: true,
    maxActiveNades: SANDSTORM_MAX_ACTIVE_NADES,
    refillDelaySec: 1.6,
    throwCooldownSec: 1.2,
  },
} as const;

export type SameLoadoutValidationOptions = {
  extendedKits?: boolean;
  infiniteNades?: boolean;
  selectedKitId?: string;
};

export function sameLoadoutError(
  enabled: unknown,
  version: unknown,
  mode: unknown,
  mutators: unknown,
  opts?: SameLoadoutValidationOptions,
): string {
  const needsV9 = Boolean(opts?.extendedKits || opts?.infiniteNades);
  if (enabled === undefined || enabled === false) {
    if (opts?.selectedKitId === 'nade_fest01' && !opts?.infiniteNades) {
      return '无限投掷狂欢套装仅限开启无限投掷娱乐规则';
    }
    return '';
  }
  const expectedVersion = needsV9 ? SANDSTORM_KIT_VERSION_V9 : SANDSTORM_KIT_VERSION;
  if (enabled !== true || version !== expectedVersion) return '同装对决套装版本不兼容，请更新客户端';
  if (mode !== 'elimination' && mode !== 'wingman' && mode !== 'retake') return '同装对决仅限回合制自定义房间';
  if (Array.isArray(mutators) && mutators.some(m => ['randomgun', 'pistol', 'sniper', 'scout'].includes(String(m).trim().toLowerCase()))) {
    return '同装对决与强制武器词条互斥';
  }
  if (opts?.selectedKitId === 'nade_fest01' && !opts?.infiniteNades) {
    return '无限投掷狂欢套装仅限开启无限投掷娱乐规则';
  }
  return '';
}

export function compareExtendedKitsAgainstV8(): {
  v8Ids: string[];
  v9Ids: string[];
  duplicates: string[];
  distinctAdded: string[];
} {
  const sig = (k: { primary?: string | null; secondary?: string | null; zeus?: boolean; nades: readonly string[]; requiresRule?: string }) =>
    `${k.primary ?? ''}|${k.secondary ?? ''}|${k.zeus ? 'zeus' : ''}|${[...k.nades].sort().join(',')}|${k.requiresRule ?? ''}`;
  const v8Ids = Object.keys(SANDSTORM_KITS);
  const v8Sigs = new Set(Object.values(SANDSTORM_KITS).map((k) => sig(k)));
  const v9Ids = Object.keys(SANDSTORM_KITS_V9);
  const duplicates: string[] = [];
  const distinctAdded: string[] = [];
  for (const [kitId, kit] of Object.entries(SANDSTORM_KITS_V9)) {
    if (v8Ids.includes(kitId) || v8Sigs.has(sig(kit))) duplicates.push(kitId);
    else distinctAdded.push(kitId);
  }
  return { v8Ids, v9Ids, duplicates, distinctAdded };
}

export type SandstormMutatorId =
  | 'pistol'
  | 'sniper'
  | 'scout'
  | 'hsonly'
  | 'nadefest'
  | 'vampire'
  | 'bighead'
  | 'randomgun';

export type SandstormWeaponCategory =
  | 'rifle'
  | 'smg'
  | 'lmg'
  | 'shotgun'
  | 'sniper'
  | 'pistol'
  | 'zeus'
  | 'knife';

export type SandstormKnifeId =
  | 'knife'
  | 'butterfly'
  | 'karambit'
  | 'm9'
  | 'katana'
  | 'tomahawk';

export type SandstormWeaponId =
  | 'ak47'
  | 'm4a4'
  | 'm4a1s'
  | 'aug'
  | 'sg553'
  | 'galil'
  | 'famas'
  | 'awp'
  | 'ssg08'
  | 'scar20'
  | 'barrett'
  | 'p90'
  | 'mp9'
  | 'vector'
  | 'm249'
  | 'negev'
  | 'nova'
  | 'xm1014'
  | 'aa12'
  | 'deagle'
  | 'usp'
  | 'p250'
  | 'glock'
  | 'elite'
  | 'revolver'
  | 'zeus'
  | SandstormKnifeId;

export type SandstormSkinId =
  | 'default'
  | 'asiimov'
  | 'fade'
  | 'dragon'
  | 'doppler'
  | 'printstream'
  | 'cyber'
  | 'arctic'
  | 'gold'
  | 'case_hardened'
  | 'damascus'
  | 'oni_crimson'
  | 'desert_strike'
  | 'prismatic'
  | 'magma'
  | 'singularity'
  | 'biovenom'
  | 'royal_aurora'
  | 'mars_forge'
  | 'nebula_carbon'
  | 'orbital_white';

export type SandstormCharmId =
  | 'charm_karambit'
  | 'charm_mars'
  | 'charm_he'
  | 'charm_dice'
  | 'charm_virus'
  | 'charm_crown';

export type SandstormEquippedCharmId = 'none' | SandstormCharmId;

export type SandstormHonorId =
  | 'founder_vanguard'
  | 'zombie_slayer'
  | 'parkour_phantom'
  | 'arsenal_master'
  | 'blade_emperor'
  | 'mars_marshal_seal';

export type SandstormWeeklyRewardId =
  | 'weekly_badge_orbital_chrono'
  | 'weekly_badge_iwanna_survivor'
  | 'weekly_badge_hyper_bhop'
  | 'weekly_badge_apex_runner';

export type SandstormWeeklyRewardMeta = {
  id: SandstormWeeklyRewardId;
  name: string;
  description: string;
  color: string;
  kind: 'honor';
  cosmeticOnly: true;
};

export type SandstormUnlockType = 'free' | 'honor' | 'admin';
export type SandstormSkinStyle = 'pbr' | 'carved' | 'shader';
export type SandstormRarity = 'common' | 'rare' | 'epic' | 'legendary' | 'mythic' | 'contraband';
export type SandstormParkourTrack = 'hardcore' | 'autobhop';

export type SandstormMapMeta = {
  id: SandstormMapId;
  name: string;
  en: string;
  subtitle: string;
  tag?: string;
  conceptCode?: 'L01' | 'L02' | 'L03' | 'L04' | 'L05' | 'L06' | 'L07' | 'L08' | 'L09' | 'L10';
  accent: string;
  isNew?: boolean;
  hasLowGravity?: boolean;
  modes: readonly SandstormClientModeId[];
};

export type SandstormModeMeta = {
  id: SandstormClientModeId;
  onlineMode: SandstormOnlineModeId | null;
  name: string;
  shortName: string;
  group: SandstormModeGroup;
  description: string;
  accent: string;
  isNew?: boolean;
  defaultMap: SandstormMapId;
};

export type SandstormOnlineModeMeta = {
  id: SandstormOnlineModeId;
  clientMode: SandstormClientModeId;
  name: string;
  shortName: string;
  group: SandstormModeGroup;
  accent: string;
  isNew?: boolean;
};

export type SandstormMutatorMeta = {
  id: SandstormMutatorId;
  name: string;
  shortName: string;
  description: string;
  accent: string;
  exclusiveGroup?: 'weapon';
  isNew?: boolean;
};

export type SandstormWeaponMeta = {
  id: SandstormWeaponId;
  name: string;
  en: string;
  category: SandstormWeaponCategory;
  team: 'ALL' | 'CT' | 'T';
  price: number;
  isNew?: boolean;
  isMelee?: boolean;
  hasAds?: boolean;
};

export type SandstormKnifeMeta = {
  id: SandstormKnifeId;
  name: string;
  en: string;
  isNew?: boolean;
};

export type SandstormSkinMeta = {
  id: SandstormSkinId;
  name: string;
  en: string;
  rarity: SandstormRarity;
  rarityLabel: string;
  style: SandstormSkinStyle;
  unlockType: SandstormUnlockType;
  unlockHint: string;
  color: string;
  swatch: string;
  isNew?: boolean;
};

export type SandstormCharmMeta = {
  id: SandstormCharmId;
  name: string;
  en: string;
  rarity: SandstormRarity;
  rarityLabel: string;
  unlockType: SandstormUnlockType;
  unlockHint: string;
  color: string;
};

export type SandstormHonorMeta = {
  id: SandstormHonorId;
  name: string;
  description: string;
  color: string;
  unlockType: 'honor' | 'admin';
};

export type SandstormUnlockedItems = {
  skins: string[];
  charms: string[];
  honors: string[];
  adminGranted?: {
    skins?: string[];
    charms?: string[];
    honors?: string[];
  };
};

export type SandstormEffectiveUnlocked = {
  skins: SandstormSkinId[];
  charms: SandstormCharmId[];
  honors: string[];
};

export type SandstormUnlockContext = {
  isAdmin?: boolean;
  unlockedItems?: SandstormUnlockedItems | null;
  totalXp?: number;
  totalKills?: number;
  parkourBestMs?: number;
  weaponKills?: Record<string, number> | null;
};

export type SandstormMasteryTierId = 'none' | 'bronze' | 'silver' | 'gold' | 'master';

export type SandstormMasteryTierMeta = {
  id: SandstormMasteryTierId;
  name: string;
  minKills: number;
  color: string;
};

// ----------------------------------------------------------------------------
// 1. Maps (10)
// ----------------------------------------------------------------------------
export const SANDSTORM_MAPS: readonly SandstormMapMeta[] = [
  {
    id: 'dust',
    name: '炽沙小镇',
    en: 'Dust Town',
    subtitle: '经典沙漠双包点立体攻防',
    accent: '#e09f3e',
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie'],
  },
  {
    id: 'frost',
    name: '极地科研站',
    en: 'Frost Station',
    subtitle: '冰雪冰面滑行与双通道突袭',
    accent: '#38bdf8',
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie'],
  },
  {
    id: 'harbor',
    name: '黄昏货运港',
    en: 'Sunset Harbor',
    subtitle: '集装箱群与近中距港口巷战',
    accent: '#fb923c',
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie'],
  },
  {
    id: 'mars',
    name: '赤岩前哨',
    en: 'Mars Outpost',
    subtitle: '火星低重力科研基地与穹顶大厅',
    accent: '#e11d48',
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie'],
  },
  {
    id: 'ship',
    name: '运输船',
    en: 'Cargo Ship',
    subtitle: '高节奏对称甲板近距刚枪',
    accent: '#60a5fa',
    modes: ['tdm', 'ffa', 'armsrace', 'wingman', 'knife_arena'],
  },
  {
    id: 'skyline',
    name: '霓虹天际塔',
    en: 'Neon Skyline',
    subtitle: '雨夜赛博摩天楼顶 · 楼顶停机坪、垂直绕行与可碎玻璃天桥',
    conceptCode: 'L03',
    accent: '#06b6d4',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'domination', 'prophunt', 'heist', 'sniper_duel'],
  },
  {
    id: 'biolab',
    name: '深渊生化研究所',
    en: 'Abyss Biolab',
    subtitle: '幽蓝反应釜与高空断桥 · 生化守点旗舰图',
    accent: '#22c55e',
    isNew: true,
    modes: ['zombie', 'comp', 'tdm', 'ffa', 'armsrace'],
  },
  {
    id: 'orbital',
    name: '星环身法圣殿',
    en: 'Orbital Sanctuary',
    subtitle: '火星轨道空间站 · 8 段 KZ / Surf 跑酷赛道',
    accent: '#a855f7',
    isNew: true,
    modes: ['parkour'],
  },
  {
    id: 'citadel',
    name: '黑曜角斗场',
    en: 'Obsidian Citadel',
    subtitle: '对称双层擂台与气流跳台 · 刀锋与快节奏死斗',
    accent: '#f43f5e',
    isNew: true,
    modes: ['knife_arena', 'wingman', 'tdm', 'ffa'],
  },
  {
    id: 'iwanna',
    name: '异星坑爹塔',
    en: 'I WANNA 3D',
    subtitle: '5 阶 12 点 · 3D I Wanna 二段跳·暗刺·苹果整蛊赛道',
    tag: '整蛊',
    accent: '#ff3b5c',
    isNew: true,
    modes: ['parkour'],
  },
] as const;

// Batch 6 (L01-L10): 9 new distinct maps (L03 upgrades `skyline` in-place — zero duplicate aliases!)
export const SANDSTORM_EXTENDED_MAPS: readonly SandstormMapMeta[] = [
  {
    id: 'neon_harbor',
    name: '霓虹港湾',
    en: 'Neon Harbor',
    subtitle: '暴雨夜港 · 室内街区、码头栈桥与双层垂直绕行',
    tag: 'L01 雨夜',
    conceptCode: 'L01',
    accent: '#38bdf8',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'heist', 'domination', 'prophunt'],
  },
  {
    id: 'polar_outpost',
    name: '极地前哨',
    en: 'Polar Outpost',
    subtitle: '暴风雪科研站 · 中远距对狙线与掩体近路绕后',
    tag: 'L02 暴雪',
    conceptCode: 'L02',
    accent: '#7dd3fc',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'sniper_duel', 'domination'],
  },
  {
    id: 'abandoned_mall',
    name: '废弃商场',
    en: 'Abandoned Mall',
    subtitle: '多层中庭、扶梯坡道、外圈店铺与地下停车场',
    tag: 'L04 占点',
    conceptCode: 'L04',
    accent: '#f59e0b',
    isNew: true,
    modes: ['domination', 'prophunt', 'comp', 'tdm', 'ffa', 'armsrace', 'zombie', 'heist'],
  },
  {
    id: 'subway_station',
    name: '地下铁',
    en: 'Subway Station',
    subtitle: '双侧站台、铁轨隧道、可穿行废弃车厢与维修转点道',
    tag: 'L05 地铁',
    conceptCode: 'L05',
    accent: '#64748b',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'domination', 'heist'],
  },
  {
    id: 'island_resort',
    name: '海上孤岛',
    en: 'Island Resort',
    subtitle: '热带度假村、海景别墅、细沙海岸与浅水边界快节奏攻防',
    tag: 'L06 海岛',
    conceptCode: 'L06',
    accent: '#14b8a6',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'domination', 'prophunt'],
  },
  {
    id: 'foundry_factory',
    name: '熔炉工厂',
    en: 'Foundry Factory',
    subtitle: '重型钢铁炉区、高架工业管道与多层金属栈道',
    tag: 'L07 工业',
    conceptCode: 'L07',
    accent: '#f97316',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'domination', 'escape'],
  },
  {
    id: 'ancient_courtyard',
    name: '古城迷踪',
    en: 'Ancient Courtyard',
    subtitle: '中式四合庭院、青石长巷、游廊与开放越墙投掷点',
    tag: 'L08 古城',
    conceptCode: 'L08',
    accent: '#ef4444',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'prophunt', 'knife_arena'],
  },
  {
    id: 'abyssal_base',
    name: '深海基地',
    en: 'Abyssal Base',
    subtitle: '深海耐压观测舱、密闭气闸连廊与可破坏内部隔断玻璃',
    tag: 'L09 深海',
    conceptCode: 'L09',
    accent: '#0284c7',
    isNew: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'zombie', 'escape', 'domination'],
  },
  {
    id: 'lost_station',
    name: '失落空间站',
    en: 'Lost Station',
    subtitle: '深空战舰廊道与中枢局部失重交战区 (0.42g)',
    tag: 'L10 失重',
    conceptCode: 'L10',
    accent: '#8b5cf6',
    isNew: true,
    hasLowGravity: true,
    modes: ['comp', 'wingman', 'retake', 'tdm', 'ffa', 'armsrace', 'domination', 'sniper_duel', 'zombie'],
  },
] as const;

export const SANDSTORM_ALL_MAPS: readonly SandstormMapMeta[] = [
  ...SANDSTORM_MAPS,
  ...SANDSTORM_EXTENDED_MAPS,
];

export const SANDSTORM_EXTENDED_MAP_IDS: readonly SandstormExtendedMapId[] =
  SANDSTORM_EXTENDED_MAPS.map((m) => m.id as SandstormExtendedMapId);
export const SANDSTORM_EXTENDED_MAP_SET: ReadonlySet<string> = new Set(SANDSTORM_EXTENDED_MAP_IDS);

export const SANDSTORM_MAP_IDS: readonly SandstormMapId[] = SANDSTORM_ALL_MAPS.map((m) => m.id);
export const SANDSTORM_MAP_SET: ReadonlySet<string> = new Set(SANDSTORM_MAP_IDS);
export const SANDSTORM_MAPS_BY_ID: Readonly<Record<SandstormMapId, SandstormMapMeta>> =
  Object.fromEntries(SANDSTORM_ALL_MAPS.map((m) => [m.id, m])) as Record<
    SandstormMapId,
    SandstormMapMeta
  >;

export function isExtendedSandstormMap(raw: unknown): raw is SandstormExtendedMapId {
  return typeof raw === 'string' && SANDSTORM_EXTENDED_MAP_SET.has(raw);
}

// ----------------------------------------------------------------------------
// 2. Client Modes (10) & Online ArenaGameMode (9)
// ----------------------------------------------------------------------------
export const SANDSTORM_MODES: readonly SandstormModeMeta[] = [
  {
    id: 'comp',
    onlineMode: 'elimination',
    name: '5v5 爆破竞技',
    shortName: '5v5 爆破',
    group: 'tactical',
    description: '经典 C4 安放与拆除、完整经济体系与回合战术博弈',
    accent: '#f97316',
    defaultMap: 'dust',
  },
  {
    id: 'wingman',
    onlineMode: 'wingman',
    name: '2v2 搭档模式',
    shortName: '2v2 搭档',
    group: 'tactical',
    description: '紧凑单区快节奏双人配合攻防',
    accent: '#38bdf8',
    defaultMap: 'frost',
  },
  {
    id: 'retake',
    onlineMode: 'retake',
    name: '残局回防',
    shortName: '残局回防',
    group: 'tactical',
    description: '开局已下包，高强度瞬时回防与守包演练',
    accent: '#f59e0b',
    defaultMap: 'skyline',
  },
  {
    id: 'zombie',
    onlineMode: 'zombie',
    name: '异变感染 · 生化危机',
    shortName: '异变生化',
    group: 'arcade',
    description: '高台击退守点、空投重火箱、母体暴走与终极赤霄剑圣觉醒',
    accent: '#22c55e',
    isNew: true,
    defaultMap: 'biolab',
  },
  {
    id: 'tdm',
    onlineMode: 'deathmatch',
    name: '团队死斗',
    shortName: '团队死斗',
    group: 'arcade',
    description: '全武器自由切换、极速复活畅爽刚枪',
    accent: '#ef4444',
    defaultMap: 'ship',
  },
  {
    id: 'ffa',
    onlineMode: 'ffa',
    name: '自由混战',
    shortName: '自由混战',
    group: 'arcade',
    description: '全员为敌，极速热手与连杀收割',
    accent: '#ec4899',
    defaultMap: 'citadel',
  },
  {
    id: 'armsrace',
    onlineMode: 'armsrace',
    name: '军备竞赛',
    shortName: '军备竞赛',
    group: 'arcade',
    description: '击杀逐级晋升全武器阶梯，终极冷兵器绝杀夺冠',
    accent: '#eab308',
    defaultMap: 'harbor',
  },
  {
    id: 'knife_arena',
    onlineMode: 'knife_arena',
    name: '刀锋竞技场',
    shortName: '刀锋竞技',
    group: 'arcade',
    description: '纯冷兵器身法擂台，6 把近战自由切换、击杀回满血',
    accent: '#f43f5e',
    isNew: true,
    defaultMap: 'citadel',
  },
  {
    id: 'parkour',
    onlineMode: 'parkour',
    name: '星际跑酷 KZ·Surf',
    shortName: '身法跑酷',
    group: 'training',
    description: '真斜面 Surf 滑翔、连跳浮台、弹跳板、幽灵残影与云端竞速榜',
    accent: '#a855f7',
    isNew: true,
    defaultMap: 'orbital',
  },
  {
    id: 'range',
    onlineMode: null,
    name: '靶场 3.0',
    shortName: '靶场 3.0',
    group: 'training',
    description: '30 秒定位反应测速、弹道压枪测试与真 3D ADS 试射',
    accent: '#14b8a6',
    defaultMap: 'mars',
  },
] as const;

export const SANDSTORM_MODES_V9: readonly (SandstormModeMeta & {
  onlineMode: SandstormV9ModeId;
  fallbackMode: SandstormClientModeId;
  enabledByDefault: true;
})[] = [
  {
    id: 'heist',
    onlineMode: 'heist',
    name: '战术夺金 · 5v5 劫案',
    shortName: '战术夺金',
    group: 'tactical',
    description: '5v5 争夺物资点与高价值保险箱，携带减速、阵亡掉落并护送至撤离区',
    accent: '#eab308',
    isNew: true,
    defaultMap: 'harbor',
    fallbackMode: 'comp',
    enabledByDefault: true,
  },
  {
    id: 'sniper_duel',
    onlineMode: 'sniper_duel',
    name: '狙击对决 · 独立规则',
    shortName: '狙击对决',
    group: 'tactical',
    description: '1v1 / 2v2 / 5v5 狙击与近战限定，对称无直视出生池，可选仅盲狙与一击决胜',
    accent: '#0ea5e9',
    isNew: true,
    defaultMap: 'ship',
    fallbackMode: 'wingman',
    enabledByDefault: true,
  },
  {
    id: 'domination',
    onlineMode: 'domination',
    name: '三点占领 · A/B/C',
    shortName: '三点占领',
    group: 'arcade',
    description: 'A/B/C 据点争夺，双方同在暂停进度、多点加速得分与安全复活检查',
    accent: '#10b981',
    isNew: true,
    defaultMap: 'dust',
    fallbackMode: 'tdm',
    enabledByDefault: true,
  },
  {
    id: 'escape',
    onlineMode: 'escape',
    name: '感染逃生 · 突围撤离',
    shortName: '感染逃生',
    group: 'arcade',
    description: '人类沿多段路线开机关、等电梯、守防线并限时撤离，感染者绕后追击',
    accent: '#84cc16',
    isNew: true,
    defaultMap: 'biolab',
    fallbackMode: 'zombie',
    enabledByDefault: true,
  },
  {
    id: 'prophunt',
    onlineMode: 'prophunt',
    name: '捉迷藏 · 道具伪装',
    shortName: '捉迷藏',
    group: 'arcade',
    description: '伪装为场景箱桶桌椅、锁定朝向、定时提示音、猎人误击扣血与终局加速',
    accent: '#f472b6',
    isNew: true,
    defaultMap: 'frost',
    fallbackMode: 'tdm',
    enabledByDefault: true,
  },
] as const;

export const SANDSTORM_ALL_MODES: readonly SandstormModeMeta[] = [
  ...SANDSTORM_MODES,
  ...SANDSTORM_MODES_V9,
];

export const SANDSTORM_CLIENT_MODE_IDS: readonly SandstormClientModeId[] = SANDSTORM_ALL_MODES.map(
  (m) => m.id,
);
export const SANDSTORM_CLIENT_MODE_SET: ReadonlySet<string> = new Set(SANDSTORM_CLIENT_MODE_IDS);
export const SANDSTORM_MODES_BY_ID: Readonly<Record<SandstormClientModeId, SandstormModeMeta>> =
  Object.fromEntries(SANDSTORM_ALL_MODES.map((m) => [m.id, m])) as Record<
    SandstormClientModeId,
    SandstormModeMeta
  >;

export const SANDSTORM_ONLINE_MODES: readonly SandstormOnlineModeMeta[] = SANDSTORM_MODES.filter(
  (m): m is SandstormModeMeta & { onlineMode: SandstormOnlineModeId } => m.onlineMode !== null,
).map((m) => ({
  id: m.onlineMode,
  clientMode: m.id,
  name: m.name,
  shortName: m.shortName,
  group: m.group,
  accent: m.accent,
  ...(m.isNew ? { isNew: true } : {}),
}));

export const SANDSTORM_ALL_ONLINE_MODES: readonly SandstormOnlineModeMeta[] =
  SANDSTORM_ALL_MODES.filter(
    (m): m is SandstormModeMeta & { onlineMode: SandstormOnlineModeId } => m.onlineMode !== null,
  ).map((m) => ({
    id: m.onlineMode,
    clientMode: m.id,
    name: m.name,
    shortName: m.shortName,
    group: m.group,
    accent: m.accent,
    ...(m.isNew ? { isNew: true } : {}),
  }));

export const SANDSTORM_ONLINE_MODE_IDS: readonly SandstormOnlineModeId[] =
  SANDSTORM_ALL_ONLINE_MODES.map((m) => m.id);
export const SANDSTORM_ONLINE_MODE_SET: ReadonlySet<string> = new Set(SANDSTORM_ONLINE_MODE_IDS);
export const SANDSTORM_ONLINE_MODES_BY_ID: Readonly<
  Record<SandstormOnlineModeId, SandstormOnlineModeMeta>
> = Object.fromEntries(SANDSTORM_ALL_ONLINE_MODES.map((m) => [m.id, m])) as Record<
  SandstormOnlineModeId,
  SandstormOnlineModeMeta
>;

export const SANDSTORM_V9_MODE_SET: ReadonlySet<string> = new Set(
  SANDSTORM_MODES_V9.map((m) => m.id),
);

export function isV9ModeId(raw: unknown): raw is SandstormV9ModeId {
  return typeof raw === 'string' && SANDSTORM_V9_MODE_SET.has(raw);
}

const SNIPER_DUEL_WEAPONS = new Set<SandstormSniperDuelWeaponId>([
  'awp',
  'ssg08',
  'scar20',
  'barrett',
]);
const SNIPER_DUEL_BLOCKED_MUTATORS = new Set(['pistol', 'sniper', 'scout', 'randomgun']);

export function sanitizeSniperDuelRules(raw: unknown): SandstormSniperDuelRules {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const rawSize = Number(obj.teamSize);
  const teamSize: SandstormSniperDuelTeamSize =
    rawSize === 2 ? 2 : rawSize === 5 ? 5 : 1;
  const noscopeOnly = obj.noscopeOnly === true;
  const oneShotKill = obj.oneShotKill === true;
  const rawWeapon = typeof obj.sniperWeapon === 'string' ? obj.sniperWeapon.trim().toLowerCase() : '';
  const sniperWeapon: SandstormSniperDuelWeaponId = SNIPER_DUEL_WEAPONS.has(
    rawWeapon as SandstormSniperDuelWeaponId,
  )
    ? (rawWeapon as SandstormSniperDuelWeaponId)
    : 'awp';
  return { teamSize, noscopeOnly, oneShotKill, sniperWeapon };
}

export function validateSniperDuelRoom(
  mode: unknown,
  rawRules: unknown,
  mutators: unknown,
): string {
  if (mode !== 'sniper_duel') return '';
  if (rawRules !== undefined && rawRules !== null) {
    if (typeof rawRules !== 'object' || Array.isArray(rawRules)) {
      return '狙击对决规则配置必须为对象';
    }
    const obj = rawRules as Record<string, unknown>;
    if (obj.teamSize !== undefined && obj.teamSize !== 1 && obj.teamSize !== 2 && obj.teamSize !== 5) {
      return '狙击对决队伍人数仅支持 1v1、2v2 或 5v5';
    }
    if (obj.noscopeOnly !== undefined && typeof obj.noscopeOnly !== 'boolean') {
      return '仅盲狙标识必须为布尔值';
    }
    if (obj.oneShotKill !== undefined && typeof obj.oneShotKill !== 'boolean') {
      return '一击决胜标识必须为布尔值';
    }
    if (
      obj.sniperWeapon !== undefined &&
      (typeof obj.sniperWeapon !== 'string' ||
        !SNIPER_DUEL_WEAPONS.has(obj.sniperWeapon.trim().toLowerCase() as SandstormSniperDuelWeaponId))
    ) {
      return '狙击对决武器仅支持 awp、ssg08、scar20 或 barrett';
    }
  }
  if (
    Array.isArray(mutators) &&
    mutators.some((m) => SNIPER_DUEL_BLOCKED_MUTATORS.has(String(m).trim().toLowerCase()))
  ) {
    return '狙击对决为独立规则模式，不可与武器类词条叠加';
  }
  return '';
}

export function formatSniperDuelRuleTags(rules?: Partial<SandstormSniperDuelRules> | null): string[] {
  const safe = sanitizeSniperDuelRules(rules);
  const tags: string[] = [`${safe.teamSize}v${safe.teamSize}`, '仅狙击+近战'];
  if (safe.noscopeOnly) tags.push('仅盲狙');
  if (safe.oneShotKill) tags.push('一击决胜');
  return tags;
}

export function computeRoomActiveRuleTags(input: {
  mode?: unknown;
  sniperDuel?: Partial<SandstormSniperDuelRules> | null;
  sameLoadout?: boolean;
  extendedKits?: boolean;
  infiniteNades?: boolean;
  maxActiveNades?: number;
}): string[] {
  const tags: string[] = [];
  if (input.mode === 'sniper_duel') {
    tags.push(...formatSniperDuelRuleTags(input.sniperDuel));
  } else if (input.mode === 'heist') {
    tags.push('5v5 夺金', '保险箱撤离');
  } else if (input.mode === 'domination') {
    tags.push('A/B/C 占领', '多点加速');
  } else if (input.mode === 'escape') {
    tags.push('机关撤离', '生化追击');
  } else if (input.mode === 'prophunt') {
    tags.push('道具伪装', '误击扣血');
  }
  if (input.sameLoadout) {
    tags.push(input.extendedKits || input.infiniteNades ? '同装扩展 v2' : '同装对决');
  }
  if (input.infiniteNades) {
    const cap = Number.isInteger(input.maxActiveNades)
      ? Math.max(1, Math.min(SANDSTORM_MAX_ACTIVE_NADES, Number(input.maxActiveNades)))
      : SANDSTORM_MAX_ACTIVE_NADES;
    tags.push(`无限投掷(上限${cap})`);
  }
  return tags.slice(0, 8);
}

// ----------------------------------------------------------------------------
// 3. Mutators (8)
// ----------------------------------------------------------------------------
export const SANDSTORM_MUTATORS: readonly SandstormMutatorMeta[] = [
  {
    id: 'pistol',
    name: '纯手枪战',
    shortName: '纯手枪',
    description: '全员仅限副武器手枪对决',
    accent: '#94a3b8',
    exclusiveGroup: 'weapon',
  },
  {
    id: 'sniper',
    name: '纯狙击战',
    shortName: '纯狙击',
    description: '全员配发狙击步枪远距博弈',
    accent: '#38bdf8',
    exclusiveGroup: 'weapon',
  },
  {
    id: 'scout',
    name: '飞翔鸟狙',
    shortName: '飞翔鸟狙',
    description: '低重力 + SSG 08 精准空中狙击',
    accent: '#818cf8',
    exclusiveGroup: 'weapon',
  },
  {
    id: 'hsonly',
    name: '仅限爆头',
    shortName: '仅爆头',
    description: '仅精准命中头部造成有效伤害',
    accent: '#f59e0b',
  },
  {
    id: 'nadefest',
    name: '无限高爆狂欢',
    shortName: '无限高爆',
    description: '高爆手雷投出后 1.8 秒自动补满，满屏轰炸爽局',
    accent: '#f97316',
    isNew: true,
  },
  {
    id: 'vampire',
    name: '嗜血狂暴',
    shortName: '击杀吸血',
    description: '造成伤害按比例吸血，爆头击杀瞬间回满 100 HP',
    accent: '#e11d48',
    isNew: true,
  },
  {
    id: 'bighead',
    name: '大头英雄',
    shortName: '大头模式',
    description: '头部与命中区放大 2.0×，连杀越高头越大并获少量减伤',
    accent: '#a855f7',
    isNew: true,
  },
  {
    id: 'randomgun',
    name: '军火盲盒',
    shortName: '随机盲盒',
    description: '每次复活或完成击杀随机刷新主副武器',
    accent: '#10b981',
    isNew: true,
  },
] as const;

export const SANDSTORM_MUTATOR_IDS: readonly SandstormMutatorId[] = SANDSTORM_MUTATORS.map(
  (m) => m.id,
);
export const SANDSTORM_MUTATOR_SET: ReadonlySet<string> = new Set(SANDSTORM_MUTATOR_IDS);
export const SANDSTORM_MUTATORS_BY_ID: Readonly<Record<SandstormMutatorId, SandstormMutatorMeta>> =
  Object.fromEntries(SANDSTORM_MUTATORS.map((m) => [m.id, m])) as Record<
    SandstormMutatorId,
    SandstormMutatorMeta
  >;

// ----------------------------------------------------------------------------
// 4. Weapons (32) & Knives / Melee (6)
// ----------------------------------------------------------------------------
export const SANDSTORM_WEAPONS: readonly SandstormWeaponMeta[] = [
  // Rifles (7)
  { id: 'ak47', name: 'AK-47', en: 'AK-47', category: 'rifle', team: 'T', price: 2700 },
  { id: 'm4a4', name: 'M4A4', en: 'M4A4', category: 'rifle', team: 'CT', price: 3000 },
  { id: 'm4a1s', name: 'M4A1-S', en: 'M4A1-S', category: 'rifle', team: 'CT', price: 2900 },
  { id: 'aug', name: 'AUG', en: 'AUG', category: 'rifle', team: 'CT', price: 3300, hasAds: true },
  {
    id: 'sg553',
    name: 'SG 553',
    en: 'SG 553',
    category: 'rifle',
    team: 'T',
    price: 3000,
    hasAds: true,
  },
  { id: 'galil', name: 'Galil AR', en: 'Galil AR', category: 'rifle', team: 'T', price: 1800 },
  { id: 'famas', name: 'FAMAS', en: 'FAMAS', category: 'rifle', team: 'CT', price: 2050 },

  // SMGs (3)
  { id: 'mp9', name: 'MP9', en: 'MP9', category: 'smg', team: 'ALL', price: 1250 },
  { id: 'p90', name: 'P90', en: 'P90', category: 'smg', team: 'ALL', price: 2350, hasAds: true },
  {
    id: 'vector',
    name: 'Kriss Vector 维克托',
    en: 'Kriss Vector',
    category: 'smg',
    team: 'ALL',
    price: 1600,
    isNew: true,
    hasAds: true,
  },

  // LMGs (2)
  {
    id: 'm249',
    name: 'M249 战术轻机枪',
    en: 'M249',
    category: 'lmg',
    team: 'ALL',
    price: 5200,
    isNew: true,
  },
  {
    id: 'negev',
    name: 'Negev 暴风重机枪',
    en: 'Negev',
    category: 'lmg',
    team: 'ALL',
    price: 3800,
    isNew: true,
  },

  // Shotguns (3)
  { id: 'nova', name: 'Nova 霰弹枪', en: 'Nova', category: 'shotgun', team: 'ALL', price: 1050 },
  { id: 'xm1014', name: 'XM1014', en: 'XM1014', category: 'shotgun', team: 'ALL', price: 2000 },
  {
    id: 'aa12',
    name: 'AA-12 弹鼓连喷',
    en: 'AA-12',
    category: 'shotgun',
    team: 'ALL',
    price: 2600,
    isNew: true,
  },

  // Snipers (4)
  {
    id: 'ssg08',
    name: 'SSG 08 鸟狙',
    en: 'SSG 08',
    category: 'sniper',
    team: 'ALL',
    price: 1700,
    hasAds: true,
  },
  { id: 'awp', name: 'AWP', en: 'AWP', category: 'sniper', team: 'ALL', price: 4750, hasAds: true },
  {
    id: 'scar20',
    name: 'SCAR-20 精确射手步枪',
    en: 'SCAR-20',
    category: 'sniper',
    team: 'ALL',
    price: 5000,
    isNew: true,
    hasAds: true,
  },
  {
    id: 'barrett',
    name: 'M82A1 巴雷特重狙',
    en: 'M82A1 Barrett',
    category: 'sniper',
    team: 'ALL',
    price: 5800,
    isNew: true,
    hasAds: true,
  },

  // Pistols (6)
  { id: 'glock', name: 'Glock-18', en: 'Glock-18', category: 'pistol', team: 'T', price: 200 },
  { id: 'usp', name: 'USP-S', en: 'USP-S', category: 'pistol', team: 'CT', price: 200 },
  { id: 'p250', name: 'P250', en: 'P250', category: 'pistol', team: 'ALL', price: 300 },
  {
    id: 'deagle',
    name: '沙漠之鹰',
    en: 'Desert Eagle',
    category: 'pistol',
    team: 'ALL',
    price: 700,
  },
  {
    id: 'elite',
    name: '双持贝瑞塔',
    en: 'Dual Elites',
    category: 'pistol',
    team: 'ALL',
    price: 400,
    isNew: true,
  },
  {
    id: 'revolver',
    name: 'R8 战术左轮',
    en: 'R8 Revolver',
    category: 'pistol',
    team: 'ALL',
    price: 600,
    isNew: true,
  },

  // Tactical Special (1)
  { id: 'zeus', name: 'Zeus x27', en: 'Zeus x27', category: 'zeus', team: 'ALL', price: 200 },

  // Melee / Knives (6)
  {
    id: 'knife',
    name: '战术匕首',
    en: 'Tactical Knife',
    category: 'knife',
    team: 'ALL',
    price: 0,
    isMelee: true,
  },
  {
    id: 'butterfly',
    name: '蝴蝶刀',
    en: 'Butterfly Knife',
    category: 'knife',
    team: 'ALL',
    price: 0,
    isMelee: true,
  },
  {
    id: 'karambit',
    name: '爪子刀',
    en: 'Karambit',
    category: 'knife',
    team: 'ALL',
    price: 0,
    isMelee: true,
  },
  {
    id: 'm9',
    name: 'M9 战术刺刀',
    en: 'M9 Bayonet',
    category: 'knife',
    team: 'ALL',
    price: 0,
    isNew: true,
    isMelee: true,
  },
  {
    id: 'katana',
    name: '赤霄战术唐横刀',
    en: 'Tactical Katana',
    category: 'knife',
    team: 'ALL',
    price: 0,
    isNew: true,
    isMelee: true,
  },
  {
    id: 'tomahawk',
    name: '战术双刃战斧',
    en: 'Tactical Tomahawk',
    category: 'knife',
    team: 'ALL',
    price: 0,
    isNew: true,
    isMelee: true,
  },
] as const;

export const SANDSTORM_WEAPON_IDS: readonly SandstormWeaponId[] = SANDSTORM_WEAPONS.map(
  (w) => w.id,
);
export const SANDSTORM_WEAPON_SET: ReadonlySet<string> = new Set(SANDSTORM_WEAPON_IDS);
export const SANDSTORM_WEAPONS_BY_ID: Readonly<Record<SandstormWeaponId, SandstormWeaponMeta>> =
  Object.fromEntries(SANDSTORM_WEAPONS.map((w) => [w.id, w])) as Record<
    SandstormWeaponId,
    SandstormWeaponMeta
  >;

export const SANDSTORM_KNIVES: readonly SandstormKnifeMeta[] = [
  { id: 'knife', name: '战术匕首', en: 'Tactical Knife' },
  { id: 'butterfly', name: '蝴蝶刀', en: 'Butterfly Knife' },
  { id: 'karambit', name: '爪子刀', en: 'Karambit' },
  { id: 'm9', name: 'M9 战术刺刀', en: 'M9 Bayonet', isNew: true },
  { id: 'katana', name: '赤霄战术唐横刀', en: 'Tactical Katana', isNew: true },
  { id: 'tomahawk', name: '战术双刃战斧', en: 'Tactical Tomahawk', isNew: true },
] as const;

export const SANDSTORM_KNIFE_IDS: readonly SandstormKnifeId[] = SANDSTORM_KNIVES.map((k) => k.id);
export const SANDSTORM_KNIFE_SET: ReadonlySet<string> = new Set(SANDSTORM_KNIFE_IDS);
export const SANDSTORM_KNIVES_BY_ID: Readonly<Record<SandstormKnifeId, SandstormKnifeMeta>> =
  Object.fromEntries(SANDSTORM_KNIVES.map((k) => [k.id, k])) as Record<
    SandstormKnifeId,
    SandstormKnifeMeta
  >;

export const SANDSTORM_UTILITY_LABELS: Readonly<Record<string, string>> = {
  he: '高爆手雷',
  flash: '闪光弹',
  smoke: '烟雾弹',
  molotov: '燃烧弹',
  decoy: '诱饵弹',
  c4: 'C4 炸弹',
  zombie_claws: '异变利爪',
};

// ----------------------------------------------------------------------------
// 5. Skins (21)
// ----------------------------------------------------------------------------
export const SANDSTORM_SKINS: readonly SandstormSkinMeta[] = [
  // Existing 9 (free, pbr)
  {
    id: 'default',
    name: '原厂战术',
    en: 'Factory Standard',
    rarity: 'common',
    rarityLabel: '原厂',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '默认免费拥有',
    color: '#8f8a80',
    swatch: 'linear-gradient(135deg, #2e3136 0%, #5c5850 60%, #8a643c 100%)',
  },
  {
    id: 'asiimov',
    name: '二西莫夫',
    en: 'Asiimov',
    rarity: 'legendary',
    rarityLabel: '隐秘',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#ff6f1e',
    swatch: 'linear-gradient(135deg, #f3f5f8 0%, #f3f5f8 46%, #ff6b1a 46%, #ff6b1a 74%, #1e2229 74%)',
  },
  {
    id: 'fade',
    name: '渐变之色',
    en: 'Fade',
    rarity: 'mythic',
    rarityLabel: '违禁',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#ff529c',
    swatch: 'linear-gradient(135deg, #6b38f5 0%, #e43f94 52%, #ffd24d 100%)',
  },
  {
    id: 'dragon',
    name: '炽焰龙纹',
    en: 'Dragon Lore',
    rarity: 'mythic',
    rarityLabel: '纪念',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#ff962e',
    swatch: 'linear-gradient(135deg, #2c1e0e 0%, #c87b1e 50%, #ff4518 100%)',
  },
  {
    id: 'doppler',
    name: '多普勒蓝宝石',
    en: 'Doppler Sapphire',
    rarity: 'legendary',
    rarityLabel: '隐秘',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#3488ff',
    swatch: 'linear-gradient(135deg, #061840 0%, #1454d8 52%, #44b8ff 100%)',
  },
  {
    id: 'printstream',
    name: '印花集',
    en: 'Printstream',
    rarity: 'epic',
    rarityLabel: '保密',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#e8eef8',
    swatch: 'linear-gradient(135deg, #f4f6fa 0%, #dce4f4 55%, #1b1d22 55%)',
  },
  {
    id: 'cyber',
    name: '赛博霓虹',
    en: 'Cyber Neon',
    rarity: 'epic',
    rarityLabel: '保密',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#19e8ff',
    swatch: 'linear-gradient(135deg, #0d121d 0%, #19e8ff 50%, #ff2eb3 100%)',
  },
  {
    id: 'arctic',
    name: '极地雪迷彩',
    en: 'Arctic Frost',
    rarity: 'rare',
    rarityLabel: '受限',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#8ec5ff',
    swatch: 'linear-gradient(135deg, #eef4fb 0%, #a4bfd8 52%, #405872 100%)',
  },
  {
    id: 'gold',
    name: '鎏金纪念',
    en: 'Souvenir Gold',
    rarity: 'mythic',
    rarityLabel: '纪念',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: '免费开放涂装',
    color: '#f2c34d',
    swatch: 'linear-gradient(135deg, #8b6010 0%, #f5c954 48%, #fff1a8 100%)',
  },

  // 5 New Carved PBR Skins (free)
  {
    id: 'case_hardened',
    name: '表面淬火',
    en: 'Case Hardened 661',
    rarity: 'epic',
    rarityLabel: '保密',
    style: 'carved',
    unlockType: 'free',
    unlockHint: 'v5.0 精雕 PBR 免费涂装',
    color: '#3b82f6',
    swatch: 'linear-gradient(135deg, #1d4ed8 0%, #60a5fa 44%, #d97706 72%, #7c3aed 100%)',
    isNew: true,
  },
  {
    id: 'damascus',
    name: '锻造大马士革',
    en: 'Damascus Carbon',
    rarity: 'epic',
    rarityLabel: '保密',
    style: 'carved',
    unlockType: 'free',
    unlockHint: 'v5.0 精雕 PBR 免费涂装',
    color: '#cbd5e1',
    swatch: 'linear-gradient(135deg, #1e293b 0%, #64748b 38%, #e2e8f0 64%, #334155 100%)',
    isNew: true,
  },
  {
    id: 'oni_crimson',
    name: '绯红鬼面',
    en: 'Oni Crimson',
    rarity: 'legendary',
    rarityLabel: '隐秘',
    style: 'carved',
    unlockType: 'free',
    unlockHint: 'v5.0 精雕 PBR 免费涂装',
    color: '#dc2626',
    swatch: 'linear-gradient(135deg, #14090c 0%, #b91c1c 48%, #fbbf24 85%, #1c1917 100%)',
    isNew: true,
  },
  {
    id: 'desert_strike',
    name: '沙漠特种',
    en: 'Desert Strike',
    rarity: 'rare',
    rarityLabel: '受限',
    style: 'carved',
    unlockType: 'free',
    unlockHint: 'v5.0 精雕 PBR 免费涂装',
    color: '#d4a373',
    swatch: 'linear-gradient(135deg, #3f362b 0%, #b08968 48%, #e6ccb2 78%, #292524 100%)',
    isNew: true,
  },
  {
    id: 'prismatic',
    name: '全息珠光',
    en: 'Prismatic Holo',
    rarity: 'legendary',
    rarityLabel: '隐秘',
    style: 'carved',
    unlockType: 'free',
    unlockHint: 'v5.0 精雕 PBR 免费涂装',
    color: '#c084fc',
    swatch: 'linear-gradient(135deg, #38bdf8 0%, #c084fc 40%, #f472b6 70%, #facc15 100%)',
    isNew: true,
  },

  // 4 New Animated GPU Shader Skins (3 honor + 1 admin)
  {
    id: 'magma',
    name: '黑曜熔岩',
    en: 'Obsidian Magma',
    rarity: 'mythic',
    rarityLabel: '动态传说',
    style: 'shader',
    unlockType: 'honor',
    unlockHint: '任意武器达成大师阶(300杀)、累计 500 杀或管理员授予',
    color: '#ff4d00',
    swatch: 'linear-gradient(135deg, #171214 0%, #991b1b 45%, #ff5e00 78%, #fde047 100%)',
    isNew: true,
  },
  {
    id: 'singularity',
    name: '星穹奇点',
    en: 'Singularity Vortex',
    rarity: 'mythic',
    rarityLabel: '动态传说',
    style: 'shader',
    unlockType: 'honor',
    unlockHint: '完成星环身法圣殿跑酷通关、晋升上校军衔或管理员授予',
    color: '#8b5cf6',
    swatch: 'linear-gradient(135deg, #09041a 0%, #4c1d95 45%, #8b5cf6 74%, #38bdf8 100%)',
    isNew: true,
  },
  {
    id: 'biovenom',
    name: '异变毒液',
    en: 'Bio Venom',
    rarity: 'mythic',
    rarityLabel: '动态传说',
    style: 'shader',
    unlockType: 'honor',
    unlockHint: '生涯累计击杀达 150、达成生化挑战或管理员授予',
    color: '#22c55e',
    swatch: 'linear-gradient(135deg, #06180c 0%, #15803d 48%, #4ade80 80%, #bef264 100%)',
    isNew: true,
  },
  {
    id: 'royal_aurora',
    name: '极光统帅',
    en: 'Royal Aurora',
    rarity: 'contraband',
    rarityLabel: '统帅违禁',
    style: 'shader',
    unlockType: 'admin',
    unlockHint: '晋升火星元帅(35,000 XP) 或管理员专属授予',
    color: '#fbbf24',
    swatch: 'linear-gradient(135deg, #0f172a 0%, #06b6d4 35%, #f59e0b 68%, #fef08a 100%)',
    isNew: true,
  },

  // 3 AI PBR Sci-Fi Skins (free, Flow 512px WebP + emissive)
  {
    id: 'mars_forge',
    name: '火星陨铁',
    en: 'Mars Forge',
    rarity: 'mythic',
    rarityLabel: '违禁',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: 'AI PBR 工坊免费开放',
    color: '#ff4c24',
    swatch: 'linear-gradient(135deg, #161318 0%, #3a1814 45%, #ff4c24 78%, #ffb238 100%)',
    isNew: true,
  },
  {
    id: 'nebula_carbon',
    name: '星云锻造碳',
    en: 'Nebula Carbon',
    rarity: 'legendary',
    rarityLabel: '隐秘',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: 'AI PBR 工坊免费开放',
    color: '#7c6bff',
    swatch: 'linear-gradient(135deg, #0e1017 0%, #30245e 42%, #7c6bff 72%, #2ae6ff 100%)',
    isNew: true,
  },
  {
    id: 'orbital_white',
    name: '轨道钛合金',
    en: 'Orbital Titanium',
    rarity: 'epic',
    rarityLabel: '保密',
    style: 'pbr',
    unlockType: 'free',
    unlockHint: 'AI PBR 工坊免费开放',
    color: '#6ce4ff',
    swatch: 'linear-gradient(135deg, #f2f6fb 0%, #cfd8e4 46%, #4a5568 74%, #6ce4ff 100%)',
    isNew: true,
  },
] as const;

export const SANDSTORM_SKIN_IDS: readonly SandstormSkinId[] = SANDSTORM_SKINS.map((s) => s.id);
export const SANDSTORM_SKIN_SET: ReadonlySet<string> = new Set(SANDSTORM_SKIN_IDS);
export const SANDSTORM_SKINS_BY_ID: Readonly<Record<SandstormSkinId, SandstormSkinMeta>> =
  Object.fromEntries(SANDSTORM_SKINS.map((s) => [s.id, s])) as Record<
    SandstormSkinId,
    SandstormSkinMeta
  >;

// ----------------------------------------------------------------------------
// 6. Charms (6 + 'none')
// ----------------------------------------------------------------------------
export const SANDSTORM_CHARM_NONE = 'none' as const;

export const SANDSTORM_CHARMS: readonly SandstormCharmMeta[] = [
  {
    id: 'charm_karambit',
    name: '微型金爪刀',
    en: 'Mini Karambit',
    rarity: 'epic',
    rarityLabel: '精工',
    unlockType: 'free',
    unlockHint: '免费开放挂件',
    color: '#f59e0b',
  },
  {
    id: 'charm_mars',
    name: '火星探测舱',
    en: 'Mars Rover',
    rarity: 'rare',
    rarityLabel: '典藏',
    unlockType: 'free',
    unlockHint: '免费开放挂件',
    color: '#e11d48',
  },
  {
    id: 'charm_he',
    name: '黄金高爆雷',
    en: 'Golden HE',
    rarity: 'epic',
    rarityLabel: '精工',
    unlockType: 'free',
    unlockHint: '免费开放挂件',
    color: '#fb923c',
  },
  {
    id: 'charm_dice',
    name: '全息骰子',
    en: 'Holo Dice',
    rarity: 'rare',
    rarityLabel: '典藏',
    unlockType: 'free',
    unlockHint: '免费开放挂件',
    color: '#38bdf8',
  },
  {
    id: 'charm_virus',
    name: '生化病毒瓶',
    en: 'Bio Vial',
    rarity: 'legendary',
    rarityLabel: '荣耀',
    unlockType: 'honor',
    unlockHint: '累计击杀达 100、生化挑战或管理员授予',
    color: '#22c55e',
  },
  {
    id: 'charm_crown',
    name: '统帅皇冠',
    en: 'Marshal Crown',
    rarity: 'mythic',
    rarityLabel: '统帅限定',
    unlockType: 'admin',
    unlockHint: '晋升火星元帅(35,000 XP) 或管理员专属授予',
    color: '#fbbf24',
  },
] as const;

export const SANDSTORM_CHARM_IDS: readonly SandstormCharmId[] = SANDSTORM_CHARMS.map((c) => c.id);
export const SANDSTORM_CHARM_SET: ReadonlySet<string> = new Set(SANDSTORM_CHARM_IDS);
export const SANDSTORM_CHARMS_BY_ID: Readonly<Record<SandstormCharmId, SandstormCharmMeta>> =
  Object.fromEntries(SANDSTORM_CHARMS.map((c) => [c.id, c])) as Record<
    SandstormCharmId,
    SandstormCharmMeta
  >;

// ----------------------------------------------------------------------------
// 7. Honors (6) & Mastery Tiers & Parkour Tracks
// ----------------------------------------------------------------------------
export const SANDSTORM_HONORS: readonly SandstormHonorMeta[] = [
  {
    id: 'founder_vanguard',
    name: '沙暴先驱',
    description: '沙暴行动早期核心特勤荣耀认证',
    color: '#38bdf8',
    unlockType: 'admin',
  },
  {
    id: 'zombie_slayer',
    name: '异变终结者',
    description: '异变生化模式杰出守卫或终极剑圣荣誉',
    color: '#22c55e',
    unlockType: 'honor',
  },
  {
    id: 'parkour_phantom',
    name: '星环幻影',
    description: '星环身法圣殿极速竞速榜荣耀认证',
    color: '#a855f7',
    unlockType: 'honor',
  },
  {
    id: 'arsenal_master',
    name: '军械宗师',
    description: '精通多款主战武器并达成大师阶位',
    color: '#f97316',
    unlockType: 'honor',
  },
  {
    id: 'blade_emperor',
    name: '刀锋霸主',
    description: '冷兵器刀锋竞技场巅峰操作认证',
    color: '#f43f5e',
    unlockType: 'honor',
  },
  {
    id: 'mars_marshal_seal',
    name: '火星元帅金印',
    description: '最高军衔或管理员特批统帅荣耀金印',
    color: '#fbbf24',
    unlockType: 'admin',
  },
] as const;

export const SANDSTORM_HONOR_IDS: readonly SandstormHonorId[] = SANDSTORM_HONORS.map((h) => h.id);
export const SANDSTORM_HONOR_SET: ReadonlySet<string> = new Set(SANDSTORM_HONOR_IDS);

export const SANDSTORM_WEEKLY_REWARDS: readonly SandstormWeeklyRewardMeta[] = [
  {
    id: 'weekly_badge_orbital_chrono',
    name: '星环时序徽章',
    description: '完成星环身法圣殿每周官方签名挑战获赠的纯外观纪念徽章',
    color: '#a855f7',
    kind: 'honor',
    cosmeticOnly: true,
  },
  {
    id: 'weekly_badge_iwanna_survivor',
    name: '异星坑爹塔征服印记',
    description: '完成异星坑爹塔每周官方签名挑战获赠的纯外观纪念徽章',
    color: '#ff3b5c',
    kind: 'honor',
    cosmeticOnly: true,
  },
  {
    id: 'weekly_badge_hyper_bhop',
    name: '超频连跳流光徽章',
    description: '完成每周官方连跳竞速试炼获赠的纯外观纪念徽章',
    color: '#38bdf8',
    kind: 'honor',
    cosmeticOnly: true,
  },
  {
    id: 'weekly_badge_apex_runner',
    name: '轨道极速先驱徽章',
    description: '完成每周官方跑酷挑战获赠的纯外观纪念徽章',
    color: '#f59e0b',
    kind: 'honor',
    cosmeticOnly: true,
  },
] as const;

export const SANDSTORM_WEEKLY_REWARD_IDS: readonly SandstormWeeklyRewardId[] =
  SANDSTORM_WEEKLY_REWARDS.map((r) => r.id);
export const SANDSTORM_WEEKLY_REWARD_SET: ReadonlySet<string> = new Set(SANDSTORM_WEEKLY_REWARD_IDS);
export const SANDSTORM_WEEKLY_REWARDS_BY_ID: Readonly<
  Record<SandstormWeeklyRewardId, SandstormWeeklyRewardMeta>
> = Object.fromEntries(SANDSTORM_WEEKLY_REWARDS.map((r) => [r.id, r])) as Record<
  SandstormWeeklyRewardId,
  SandstormWeeklyRewardMeta
>;

export const SANDSTORM_PARKOUR_TRACKS: readonly SandstormParkourTrack[] = [
  'hardcore',
  'autobhop',
] as const;
export const SANDSTORM_PARKOUR_TRACK_SET: ReadonlySet<string> = new Set(SANDSTORM_PARKOUR_TRACKS);

export const SANDSTORM_MASTERY_TIERS: readonly SandstormMasteryTierMeta[] = [
  { id: 'none', name: '新兵', minKills: 0, color: '#94a3b8' },
  { id: 'bronze', name: '铜阶', minKills: 15, color: '#cd7f32' },
  { id: 'silver', name: '银阶', minKills: 50, color: '#cbd5e1' },
  { id: 'gold', name: '金阶', minKills: 150, color: '#f59e0b' },
  { id: 'master', name: '大师', minKills: 300, color: '#e11d48' },
] as const;

// ----------------------------------------------------------------------------
// 8. Guards, Normalizers, Mode Mappers & Unlock Evaluators
// ----------------------------------------------------------------------------
export function isValidSandstormMap(raw: unknown): raw is SandstormMapId {
  return typeof raw === 'string' && SANDSTORM_MAP_SET.has(raw);
}

export function normalizeSandstormMapId(
  raw: unknown,
  fallback: SandstormMapId = 'dust',
): SandstormMapId {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (SANDSTORM_MAP_SET.has(clean)) return clean as SandstormMapId;
  }
  return fallback;
}

export function isValidSandstormClientMode(raw: unknown): raw is SandstormClientModeId {
  return typeof raw === 'string' && SANDSTORM_CLIENT_MODE_SET.has(raw);
}

export function isValidOnlineMode(raw: unknown): raw is SandstormOnlineModeId {
  return typeof raw === 'string' && SANDSTORM_ONLINE_MODE_SET.has(raw);
}

export function clientModeToOnlineMode(raw: unknown): SandstormOnlineModeId | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (clean === 'comp' || clean === 'elimination') return 'elimination';
  if (clean === 'tdm' || clean === 'deathmatch') return 'deathmatch';
  if (clean === 'range') return null;
  if (SANDSTORM_ONLINE_MODE_SET.has(clean)) return clean as SandstormOnlineModeId;
  return null;
}

export function onlineModeToClientMode(mode: SandstormOnlineModeId): SandstormClientModeId {
  return SANDSTORM_ONLINE_MODES_BY_ID[mode]?.clientMode ?? 'comp';
}

export function mapSandstormWireMode(raw: unknown): SandstormOnlineModeId | null {
  return clientModeToOnlineMode(raw);
}

export function mapSandstormWireMap(raw: unknown): SandstormMapId | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  return SANDSTORM_MAP_SET.has(clean) ? (clean as SandstormMapId) : null;
}

export function isValidSandstormMutator(raw: unknown): raw is SandstormMutatorId {
  return typeof raw === 'string' && SANDSTORM_MUTATOR_SET.has(raw);
}

export function sanitizeSandstormMutators(raw: unknown): SandstormMutatorId[] {
  if (!Array.isArray(raw)) return [];
  const out: SandstormMutatorId[] = [];
  let hasWeaponMut = false;
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!isValidSandstormMutator(clean) || out.includes(clean)) continue;
    if (SANDSTORM_MUTATORS_BY_ID[clean].exclusiveGroup === 'weapon') {
      if (hasWeaponMut) continue;
      hasWeaponMut = true;
    }
    out.push(clean);
  }
  return out;
}

export function isValidSandstormWeapon(raw: unknown): raw is SandstormWeaponId {
  return typeof raw === 'string' && SANDSTORM_WEAPON_SET.has(raw);
}

export function isValidSandstormKnife(raw: unknown): raw is SandstormKnifeId {
  return typeof raw === 'string' && SANDSTORM_KNIFE_SET.has(raw);
}

export function isValidSandstormSkin(raw: unknown): raw is SandstormSkinId {
  return typeof raw === 'string' && SANDSTORM_SKIN_SET.has(raw);
}

export function isValidSandstormCharm(
  raw: unknown,
  allowNone = true,
): raw is SandstormEquippedCharmId {
  if (typeof raw !== 'string') return false;
  if (allowNone && raw === SANDSTORM_CHARM_NONE) return true;
  return SANDSTORM_CHARM_SET.has(raw);
}

export function isValidSandstormHonor(raw: unknown): raw is SandstormHonorId {
  return typeof raw === 'string' && SANDSTORM_HONOR_SET.has(raw);
}

export function isValidWeeklyRewardId(raw: unknown): raw is SandstormWeeklyRewardId {
  return typeof raw === 'string' && SANDSTORM_WEEKLY_REWARD_SET.has(raw);
}

export function isValidParkourTrack(raw: unknown): raw is SandstormParkourTrack {
  return typeof raw === 'string' && SANDSTORM_PARKOUR_TRACK_SET.has(raw);
}

export function formatSandstormMapName(mapId: unknown): string {
  const key = typeof mapId === 'string' ? mapId.trim().toLowerCase() : '';
  return isValidSandstormMap(key) ? SANDSTORM_MAPS_BY_ID[key].name : SANDSTORM_MAPS_BY_ID.dust.name;
}

export function formatSandstormModeName(mode: unknown, short = false): string {
  const key = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (isValidOnlineMode(key)) {
    return short ? SANDSTORM_ONLINE_MODES_BY_ID[key].shortName : SANDSTORM_ONLINE_MODES_BY_ID[key].name;
  }
  if (isValidSandstormClientMode(key)) {
    return short ? SANDSTORM_MODES_BY_ID[key].shortName : SANDSTORM_MODES_BY_ID[key].name;
  }
  return short ? '5v5 爆破' : '5v5 爆破竞技';
}

export function formatSandstormWeaponName(weaponId: unknown): string {
  const key = typeof weaponId === 'string' ? weaponId.trim().toLowerCase() : '';
  if (isValidSandstormWeapon(key)) return SANDSTORM_WEAPONS_BY_ID[key].name;
  if (SANDSTORM_UTILITY_LABELS[key]) return SANDSTORM_UTILITY_LABELS[key]!;
  return key ? key.toUpperCase() : 'UNKNOWN';
}

export function getWeaponMasteryTier(kills: number): SandstormMasteryTierMeta {
  const safeKills = Number.isFinite(kills) ? Math.max(0, Math.floor(kills)) : 0;
  for (let i = SANDSTORM_MASTERY_TIERS.length - 1; i >= 0; i -= 1) {
    if (safeKills >= SANDSTORM_MASTERY_TIERS[i]!.minKills) {
      return SANDSTORM_MASTERY_TIERS[i]!;
    }
  }
  return SANDSTORM_MASTERY_TIERS[0]!;
}

const SAFE_HONOR_RE = /^[a-z0-9_-]{1,32}$/i;

function dedupeFiltered(raw: unknown, predicate: (val: string) => boolean, limit = 64): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!clean || seen.has(clean) || !predicate(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

export function createEmptyUnlockedItems(): SandstormUnlockedItems {
  return {
    skins: [],
    charms: [],
    honors: [],
    adminGranted: {
      skins: [],
      charms: [],
      honors: [],
    },
  };
}

export function normalizeUnlockedItems(raw: unknown): SandstormUnlockedItems {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  if (!obj) return createEmptyUnlockedItems();

  const skins = dedupeFiltered(obj.skins, isValidSandstormSkin, 32);
  const charms = dedupeFiltered(obj.charms, (v) => SANDSTORM_CHARM_SET.has(v), 16);
  const honors = dedupeFiltered(obj.honors, (v) => SAFE_HONOR_RE.test(v), 32);

  const rawAdmin =
    obj.adminGranted && typeof obj.adminGranted === 'object' && !Array.isArray(obj.adminGranted)
      ? (obj.adminGranted as Record<string, unknown>)
      : null;

  const adminSkins = rawAdmin ? dedupeFiltered(rawAdmin.skins, isValidSandstormSkin, 32) : [];
  const adminCharms = rawAdmin
    ? dedupeFiltered(rawAdmin.charms, (v) => SANDSTORM_CHARM_SET.has(v), 16)
    : [];
  const adminHonors = rawAdmin
    ? dedupeFiltered(rawAdmin.honors, (v) => SAFE_HONOR_RE.test(v), 32)
    : [];

  return {
    skins,
    charms,
    honors,
    adminGranted: {
      skins: adminSkins,
      charms: adminCharms,
      honors: adminHonors,
    },
  };
}

function hasAnyMasterWeapon(weaponKills: Record<string, number> | null | undefined): boolean {
  if (!weaponKills) return false;
  for (const val of Object.values(weaponKills)) {
    if (typeof val === 'number' && val >= 300) return true;
  }
  return false;
}

export function isItemUnlockedForUser(
  kind: 'skin' | 'charm' | 'honor',
  itemId: string,
  ctx: SandstormUnlockContext = {},
): boolean {
  const id = typeof itemId === 'string' ? itemId.trim().toLowerCase() : '';
  if (!id) return false;

  if (kind === 'charm' && id === SANDSTORM_CHARM_NONE) return true;

  const unlocked = ctx.unlockedItems ? normalizeUnlockedItems(ctx.unlockedItems) : null;
  const totalXp = Math.max(0, Number(ctx.totalXp ?? 0) || 0);
  const totalKills = Math.max(0, Number(ctx.totalKills ?? 0) || 0);
  const parkourBestMs = Math.max(0, Number(ctx.parkourBestMs ?? 0) || 0);

  if (kind === 'skin') {
    if (!isValidSandstormSkin(id)) return false;
    if (ctx.isAdmin) return true;
    const meta = SANDSTORM_SKINS_BY_ID[id];
    if (meta.unlockType === 'free') return true;
    if (unlocked?.skins.includes(id) || unlocked?.adminGranted?.skins?.includes(id)) return true;
    if (id === 'magma') return totalKills >= 500 || hasAnyMasterWeapon(ctx.weaponKills);
    if (id === 'singularity') return parkourBestMs > 0 || totalXp >= 8500;
    if (id === 'biovenom') return totalKills >= 150;
    if (id === 'royal_aurora') return totalXp >= 35000;
    return false;
  }

  if (kind === 'charm') {
    if (!SANDSTORM_CHARM_SET.has(id)) return false;
    if (ctx.isAdmin) return true;
    const meta = SANDSTORM_CHARMS_BY_ID[id as SandstormCharmId];
    if (meta.unlockType === 'free') return true;
    if (unlocked?.charms.includes(id) || unlocked?.adminGranted?.charms?.includes(id)) return true;
    if (id === 'charm_virus') return totalKills >= 100;
    if (id === 'charm_crown') return totalXp >= 35000;
    return false;
  }

  // Honor badges
  if (!SAFE_HONOR_RE.test(id)) return false;
  if (ctx.isAdmin && SANDSTORM_HONOR_SET.has(id)) return true;
  if (unlocked?.honors.includes(id) || unlocked?.adminGranted?.honors?.includes(id)) return true;
  if (id === 'parkour_phantom') return parkourBestMs > 0;
  if (id === 'arsenal_master') return hasAnyMasterWeapon(ctx.weaponKills);
  if (id === 'mars_marshal_seal') return totalXp >= 35000;
  return false;
}

export function computeEffectiveUnlockedItems(
  ctx: SandstormUnlockContext = {},
): SandstormEffectiveUnlocked {
  if (ctx.isAdmin) {
    const unlocked = ctx.unlockedItems ? normalizeUnlockedItems(ctx.unlockedItems) : null;
    const extraHonors = unlocked
      ? [...unlocked.honors, ...(unlocked.adminGranted?.honors ?? [])]
      : [];
    const honorSet = new Set<string>([...SANDSTORM_HONOR_IDS, ...extraHonors]);
    return {
      skins: [...SANDSTORM_SKIN_IDS],
      charms: [...SANDSTORM_CHARM_IDS],
      honors: [...honorSet],
    };
  }

  const skins = SANDSTORM_SKIN_IDS.filter((id) => isItemUnlockedForUser('skin', id, ctx));
  const charms = SANDSTORM_CHARM_IDS.filter((id) => isItemUnlockedForUser('charm', id, ctx));
  const unlocked = ctx.unlockedItems ? normalizeUnlockedItems(ctx.unlockedItems) : null;
  const candidateHonors = new Set<string>([
    ...SANDSTORM_HONOR_IDS,
    ...(unlocked?.honors ?? []),
    ...(unlocked?.adminGranted?.honors ?? []),
  ]);
  const honors = [...candidateHonors].filter((id) => isItemUnlockedForUser('honor', id, ctx));
  return { skins, charms, honors };
}
