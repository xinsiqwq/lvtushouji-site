import {
  isValidParkourTrack,
  isValidSandstormCharm,
  isValidSandstormClientMode,
  isValidSandstormKnife,
  isValidSandstormMap,
  isValidSandstormSkin,
  isValidSandstormWeapon,
  sanitizeSandstormMutators,
} from '../../shared/sandstorm-catalog';
import {
  normalizeRangeBest,
  type SandstormRangeBest,
} from '../../shared/sandstorm-ranks';

const VALID_DIFFS = new Set(['easy', 'normal', 'hard', 'cosmic']);
const VALID_COLORBLIND = new Set(['default', 'protanopia', 'deuteranopia', 'tritanopia']);
const VALID_BIND_KEYS = new Set([
  'fwd',
  'back',
  'left',
  'right',
  'jump',
  'duck',
  'duckAlt',
  'walk',
  'reload',
  'use',
  'drop',
  'inspect',
  'ping',
  'radio',
  'buy',
  'quickBuy',
  'rebuy',
  'lastWeapon',
  'score',
  'nadeHe',
  'nadeFlash',
  'nadeSmoke',
  'nadeMoly',
  'nadeDecoy',
  'scopeZoom',
  'skill',
  'parkourSave',
  'parkourLoad',
  'fullscreen',
  'testFire',
]);
const VALID_KEY_RE = /^[a-z0-9_-]{1,24}$/i;
const VALID_BIND_VAL_RE = /^[A-Za-z0-9_]{0,24}$/;
const VALID_CONTRACT_KEY_RE = /^[a-z0-9_.:-]{1,48}$/i;
const NUMERIC_SETTING_BOUNDS: Record<string, [number, number, boolean?]> = {
  sens: [0.1, 8],
  zoomSens: [0.3, 2],
  crossSize: [0, 20],
  crossGap: [-2, 20],
  crossThick: [1, 6],
  vmFov: [54, 68, true],
  vmX: [-2.5, 2.5],
  vmY: [-2, 2],
  vmZ: [-2, 2],
  camBob: [0, 1.5],
  volume: [0, 1],
  volSfx: [0, 1],
  volAmb: [0, 1],
  volUi: [0, 1],
  renderScale: [0.5, 1],
  fov: [80, 106, true],
  sharpness: [0, 1],
  hudScale: [0.75, 1.35],
  radarZoom: [0.65, 1.6],
  lastSize: [1, 5, true],
  wear: [0, 0.75],
};
const BOOLEAN_SETTING_KEYS = new Set([
  'rawInput',
  'invertY',
  'slide',
  'toggleCrouch',
  'kbLock',
  'autoFullscreen',
  'killcamEnabled',
  'autoReload',
  'lowGrav',
  'specFirstPerson',
  'crossDot',
  'crossOutline',
  'crossFollow',
  'hitmarker',
  'vmBob',
  'leftHand',
  'muted',
  'tinnitusOff',
  'showFps',
  'motionFx',
  'fxShake',
  'fxGrain',
  'fxVignette',
  'fxWeather',
  'darkFlash',
  'radarNorthLock',
  'autoOpenBuy',
  'qualityChosen',
  'glbModels',
]);
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function clampNumber(raw: unknown, min: number, max: number, integer = false): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.round(clamped) : Math.round(clamped * 1000) / 1000;
}

export function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function parseMedalsArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((m): m is string => typeof m === 'string')
      : [];
  } catch {
    return [];
  }
}

function sanitizeSkinsMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, skinId] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid) || typeof skinId !== 'string') continue;
    const cleanSkin = skinId.trim().toLowerCase();
    if (!isValidSandstormSkin(cleanSkin) || cleanSkin === 'default') continue;
    out[cleanWid] = cleanSkin;
    count += 1;
  }
  return out;
}

function sanitizeWeaponCharmsMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, charmId] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid) || typeof charmId !== 'string') continue;
    const cleanCharm = charmId.trim().toLowerCase();
    if (!isValidSandstormCharm(cleanCharm, false)) continue;
    out[cleanWid] = cleanCharm;
    count += 1;
  }
  return out;
}

function sanitizeWeaponWearMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, val] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid)) continue;
    const n = clampNumber(val, 0, 0.75, false);
    if (n !== null) {
      out[cleanWid] = n;
      count += 1;
    }
  }
  return out;
}

export function sanitizeStatTrakMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [wid, val] of Object.entries(raw)) {
    if (count >= 64) break;
    const cleanWid = wid.trim().toLowerCase();
    if (!VALID_KEY_RE.test(cleanWid)) continue;
    const n = clampNumber(val, 0, 2_000_000, true);
    if (n !== null && n > 0) {
      out[cleanWid] = n;
      count += 1;
    }
  }
  return out;
}

function sanitizeLoadoutMap(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!isPlainObject(raw)) return out;
  for (const team of ['CT', 'T'] as const) {
    const teamRaw = raw[team];
    if (!isPlainObject(teamRaw)) continue;
    const cleanTeam: Record<string, string> = {};
    let count = 0;
    for (const [slotKey, wid] of Object.entries(teamRaw)) {
      if (count >= 16) break;
      const cleanSlot = slotKey.trim().toLowerCase();
      if (!VALID_KEY_RE.test(cleanSlot) || typeof wid !== 'string') continue;
      const cleanWid = wid.trim().toLowerCase();
      if (!isValidSandstormWeapon(cleanWid)) continue;
      cleanTeam[cleanSlot] = cleanWid;
      count += 1;
    }
    if (Object.keys(cleanTeam).length > 0) {
      out[team] = cleanTeam;
    }
  }
  return out;
}

function sanitizeContractsState(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};
  if (typeof raw.daySeed === 'string' && VALID_CONTRACT_KEY_RE.test(raw.daySeed.trim())) {
    out.daySeed = raw.daySeed.trim();
  }
  if (typeof raw.weekSeed === 'string' && VALID_CONTRACT_KEY_RE.test(raw.weekSeed.trim())) {
    out.weekSeed = raw.weekSeed.trim();
  }
  if (isPlainObject(raw.progress)) {
    const progress: Record<string, number> = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw.progress)) {
      if (count >= 48) break;
      const cleanK = k.trim();
      if (!VALID_CONTRACT_KEY_RE.test(cleanK)) continue;
      const n = clampNumber(v, 0, 1_000_000, false);
      if (n !== null && n >= 0) {
        progress[cleanK] = n;
        count += 1;
      }
    }
    if (Object.keys(progress).length > 0) out.progress = progress;
  }
  if (Array.isArray(raw.claimed)) {
    const claimed: string[] = [];
    for (const item of raw.claimed) {
      if (claimed.length >= 48) break;
      if (typeof item !== 'string') continue;
      const clean = item.trim();
      if (VALID_CONTRACT_KEY_RE.test(clean) && !claimed.includes(clean)) {
        claimed.push(clean);
      }
    }
    if (claimed.length > 0) out.claimed = claimed;
  }
  if (typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))) {
    out.updatedAt = raw.updatedAt;
  }
  return out;
}

function sanitizeBindsMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlainObject(raw)) return out;
  for (const [action, code] of Object.entries(raw)) {
    if (!VALID_BIND_KEYS.has(action) || typeof code !== 'string') continue;
    const cleanCode = code.trim().slice(0, 24);
    if (!VALID_BIND_VAL_RE.test(cleanCode)) continue;
    out[action] = cleanCode;
  }
  return out;
}

function sanitizeMutators(raw: unknown): string[] {
  return sanitizeSandstormMutators(raw);
}

function mergeRangeBest(a: SandstormRangeBest, b: SandstormRangeBest): SandstormRangeBest {
  const kills = Math.max(a.kills, b.kills);
  const hsRate = Math.max(a.hsRate, b.hsRate);
  let avgMs = 0;
  if (a.avgMs > 0 && b.avgMs > 0) {
    avgMs = Math.min(a.avgMs, b.avgMs);
  } else {
    avgMs = Math.max(a.avgMs, b.avgMs);
  }
  return { kills, hsRate, avgMs };
}

export function sanitizeSandstormSettings(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, unknown> = {};

  for (const [key, [min, max, isInt]] of Object.entries(NUMERIC_SETTING_BOUNDS)) {
    if (raw[key] === undefined) continue;
    const n = clampNumber(raw[key], min, max, Boolean(isInt));
    if (n !== null) out[key] = n;
  }

  for (const key of BOOLEAN_SETTING_KEYS) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    }
  }

  if (raw.moveMode === 'walk' || raw.moveMode === 'sprint') out.moveMode = raw.moveMode;
  if (typeof raw.knife === 'string' && isValidSandstormKnife(raw.knife)) out.knife = raw.knife;
  if (typeof raw.map === 'string' && isValidSandstormMap(raw.map)) out.map = raw.map;
  if (typeof raw.charm === 'string' && isValidSandstormCharm(raw.charm, true)) {
    out.charm = raw.charm;
  }
  if (typeof raw.parkourTrack === 'string' && isValidParkourTrack(raw.parkourTrack)) {
    out.parkourTrack = raw.parkourTrack;
  }
  if (typeof raw.lastDiff === 'string' && VALID_DIFFS.has(raw.lastDiff)) {
    out.lastDiff = raw.lastDiff;
  }
  if (raw.scopeMode === 'toggle' || raw.scopeMode === 'hold') out.scopeMode = raw.scopeMode;
  if (raw.wheelMode === 'weapon' || raw.wheelMode === 'jump') out.wheelMode = raw.wheelMode;
  if (raw.crossStyle === 'static' || raw.crossStyle === 'dynamic') out.crossStyle = raw.crossStyle;
  if (typeof raw.crossColor === 'string' && /^#[0-9a-f]{6}$/i.test(raw.crossColor.trim())) {
    out.crossColor = raw.crossColor.trim().toLowerCase();
  }
  if (
    raw.quality === 'low' ||
    raw.quality === 'medium' ||
    raw.quality === 'high' ||
    raw.quality === 'ultra'
  ) {
    out.quality = raw.quality;
  }
  if (typeof raw.colorblind === 'string' && VALID_COLORBLIND.has(raw.colorblind)) {
    out.colorblind = raw.colorblind;
  }
  if (typeof raw.lastMode === 'string' && isValidSandstormClientMode(raw.lastMode)) {
    out.lastMode = raw.lastMode;
  }
  if (raw.lastTeam === 'CT' || raw.lastTeam === 'T') {
    out.lastTeam = raw.lastTeam;
  }

  if (Array.isArray(raw.mutators)) {
    out.mutators = sanitizeMutators(raw.mutators);
  }
  if (isPlainObject(raw.binds)) {
    out.binds = sanitizeBindsMap(raw.binds);
  }
  if (isPlainObject(raw.skins)) {
    out.skins = sanitizeSkinsMap(raw.skins);
  }
  if (isPlainObject(raw.weaponCharms)) {
    out.weaponCharms = sanitizeWeaponCharmsMap(raw.weaponCharms);
  }
  if (isPlainObject(raw.weaponWear)) {
    out.weaponWear = sanitizeWeaponWearMap(raw.weaponWear);
  }
  if (isPlainObject(raw.stattrak)) {
    out.stattrak = sanitizeStatTrakMap(raw.stattrak);
  }
  if (isPlainObject(raw.weaponKills)) {
    out.weaponKills = sanitizeStatTrakMap(raw.weaponKills);
  }
  if (isPlainObject(raw.loadout)) {
    const cleanLoadout = sanitizeLoadoutMap(raw.loadout);
    if (Object.keys(cleanLoadout).length > 0) out.loadout = cleanLoadout;
  }
  if (isPlainObject(raw.contracts)) {
    const cleanContracts = sanitizeContractsState(raw.contracts);
    if (Object.keys(cleanContracts).length > 0) out.contracts = cleanContracts;
  }
  if (isPlainObject(raw.rangeBest)) {
    out.rangeBest = normalizeRangeBest(raw.rangeBest);
  }

  return out;
}

function mergeStatTrakMaps(
  existing: Record<string, number>,
  incoming: Record<string, number>,
): Record<string, number> {
  const merged: Record<string, number> = { ...existing };
  for (const [wid, count] of Object.entries(incoming)) {
    if (Object.keys(merged).length >= 64 && merged[wid] === undefined) continue;
    merged[wid] = Math.max(merged[wid] ?? 0, count);
  }
  return merged;
}

function mergeContractsState(
  existingRaw: unknown,
  incomingRaw: unknown,
  preferIncomingSeeds: boolean,
): Record<string, unknown> | undefined {
  const existing = sanitizeContractsState(existingRaw);
  const incoming = sanitizeContractsState(incomingRaw);
  if (Object.keys(existing).length === 0 && Object.keys(incoming).length === 0) return undefined;

  const base = preferIncomingSeeds ? { ...existing, ...incoming } : { ...incoming, ...existing };
  const existingProg = isPlainObject(existing.progress)
    ? (existing.progress as Record<string, number>)
    : {};
  const incomingProg = isPlainObject(incoming.progress)
    ? (incoming.progress as Record<string, number>)
    : {};
  const mergedProg: Record<string, number> = { ...existingProg };
  for (const [k, v] of Object.entries(incomingProg)) {
    if (Object.keys(mergedProg).length >= 48 && mergedProg[k] === undefined) continue;
    mergedProg[k] = Math.max(mergedProg[k] ?? 0, v);
  }
  if (Object.keys(mergedProg).length > 0) base.progress = mergedProg;

  const claimedSet = new Set<string>([
    ...(Array.isArray(existing.claimed) ? (existing.claimed as string[]) : []),
    ...(Array.isArray(incoming.claimed) ? (incoming.claimed as string[]) : []),
  ]);
  if (claimedSet.size > 0) {
    base.claimed = [...claimedSet].slice(0, 48);
  }
  return base;
}

export function mergeSettingsForPut(
  existingRaw: Record<string, unknown>,
  incomingRaw: Record<string, unknown>,
  topLevelRangeBest?: SandstormRangeBest | null,
): Record<string, unknown> {
  const existing = sanitizeSandstormSettings(existingRaw);
  const incoming = sanitizeSandstormSettings(incomingRaw);
  const out: Record<string, unknown> = { ...existing, ...incoming };

  if (isPlainObject(existing.binds) || isPlainObject(incoming.binds)) {
    out.binds = {
      ...(isPlainObject(existing.binds) ? existing.binds : {}),
      ...(isPlainObject(incoming.binds) ? incoming.binds : {}),
    };
  }

  const existingSt = sanitizeStatTrakMap(existing.stattrak);
  const incomingSt = sanitizeStatTrakMap(incoming.stattrak);
  const mergedSt = mergeStatTrakMaps(existingSt, incomingSt);
  if (Object.keys(mergedSt).length > 0) {
    out.stattrak = mergedSt;
  } else {
    delete out.stattrak;
  }

  const existingWk = sanitizeStatTrakMap(existing.weaponKills);
  const incomingWk = sanitizeStatTrakMap(incoming.weaponKills);
  const mergedWk = mergeStatTrakMaps(existingWk, incomingWk);
  if (Object.keys(mergedWk).length > 0) {
    out.weaponKills = mergedWk;
  } else {
    delete out.weaponKills;
  }

  const mergedContracts = mergeContractsState(existing.contracts, incoming.contracts, true);
  if (mergedContracts) {
    out.contracts = mergedContracts;
  } else {
    delete out.contracts;
  }

  const existingRb = normalizeRangeBest(existing.rangeBest);
  const incomingRb = normalizeRangeBest(incoming.rangeBest);
  const combinedRb = topLevelRangeBest
    ? mergeRangeBest(mergeRangeBest(existingRb, incomingRb), topLevelRangeBest)
    : mergeRangeBest(existingRb, incomingRb);
  if (combinedRb.kills > 0 || combinedRb.hsRate > 0 || combinedRb.avgMs > 0) {
    out.rangeBest = combinedRb;
  }

  return out;
}

export function mergeSettingsForSync(
  existingRaw: Record<string, unknown>,
  incomingRaw: Record<string, unknown>,
  topLevelRangeBest?: SandstormRangeBest | null,
): Record<string, unknown> {
  const existing = sanitizeSandstormSettings(existingRaw);
  const incoming = sanitizeSandstormSettings(incomingRaw);
  const out: Record<string, unknown> = { ...incoming, ...existing };

  if (isPlainObject(existing.binds) || isPlainObject(incoming.binds)) {
    out.binds = {
      ...(isPlainObject(incoming.binds) ? incoming.binds : {}),
      ...(isPlainObject(existing.binds) ? existing.binds : {}),
    };
  }

  const existingSkins = sanitizeSkinsMap(existing.skins);
  const incomingSkins = sanitizeSkinsMap(incoming.skins);
  const mergedSkins = { ...incomingSkins, ...existingSkins };
  if (Object.keys(mergedSkins).length > 0) {
    out.skins = mergedSkins;
  }

  const existingCharms = sanitizeWeaponCharmsMap(existing.weaponCharms);
  const incomingCharms = sanitizeWeaponCharmsMap(incoming.weaponCharms);
  const mergedCharms = { ...incomingCharms, ...existingCharms };
  if (Object.keys(mergedCharms).length > 0) {
    out.weaponCharms = mergedCharms;
  }

  const existingWear = sanitizeWeaponWearMap(existing.weaponWear);
  const incomingWear = sanitizeWeaponWearMap(incoming.weaponWear);
  const mergedWear = { ...incomingWear, ...existingWear };
  if (Object.keys(mergedWear).length > 0) {
    out.weaponWear = mergedWear;
  }

  if (typeof existing.knife === 'string' && isValidSandstormKnife(existing.knife)) {
    out.knife = existing.knife;
  } else if (typeof incoming.knife === 'string' && isValidSandstormKnife(incoming.knife)) {
    out.knife = incoming.knife;
  }

  const existingSt = sanitizeStatTrakMap(existing.stattrak);
  const incomingSt = sanitizeStatTrakMap(incoming.stattrak);
  const mergedSt = mergeStatTrakMaps(existingSt, incomingSt);
  if (Object.keys(mergedSt).length > 0) {
    out.stattrak = mergedSt;
  }

  const existingWk = sanitizeStatTrakMap(existing.weaponKills);
  const incomingWk = sanitizeStatTrakMap(incoming.weaponKills);
  const mergedWk = mergeStatTrakMaps(existingWk, incomingWk);
  if (Object.keys(mergedWk).length > 0) {
    out.weaponKills = mergedWk;
  }

  const mergedContracts = mergeContractsState(existing.contracts, incoming.contracts, false);
  if (mergedContracts) {
    out.contracts = mergedContracts;
  }

  const existingRb = normalizeRangeBest(existing.rangeBest);
  const incomingRb = normalizeRangeBest(incoming.rangeBest);
  const combinedRb = topLevelRangeBest
    ? mergeRangeBest(mergeRangeBest(existingRb, incomingRb), topLevelRangeBest)
    : mergeRangeBest(existingRb, incomingRb);
  if (combinedRb.kills > 0 || combinedRb.hsRate > 0 || combinedRb.avgMs > 0) {
    out.rangeBest = combinedRb;
  }

  return out;
}
