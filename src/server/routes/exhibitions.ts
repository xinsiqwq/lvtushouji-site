import { Hono } from 'hono';
import { ApiError } from '../../shared/errors';
import {
  DEFAULT_SITE_SETTINGS,
  type Journey,
  type Media,
  type SiteSettings,
} from '../../shared/types';
import type {
  ExhibitionItemSpec,
  ExhibitionRecord,
  UniverseVisibility,
} from '../../shared/v70-contracts';
import { id } from '../../shared/validators';
import {
  areUsersFriends,
  bumpLibraryVersion,
  getResourceMemberRole,
  isBlockedBetween,
  isOwnerOrAdmin,
  isSiteAdmin,
  type AuthzContext,
} from '../lib/authz';
import { enforceMemberApiQuota } from '../middleware/cost-limits';
import {
  countRateLimit,
  hmacHex,
  readBoundedJson,
  requireCloudUser,
  timingSafeEqualText,
} from '../middleware/security';
import type { AppBindings, AppVariables, CloudContext } from '../types';

export const exhibitionsRoutes = new Hono<{ Bindings: AppBindings; Variables: AppVariables }>();

const MAX_EXHIBITION_ITEMS = 60;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const VALID_VISIBILITIES = new Set<UniverseVisibility>(['private', 'friends', 'public']);
const VALID_THEMES = new Set<ExhibitionRecord['themePreset']>([
  'darkroom',
  'gallery-warm',
  'cosmos',
]);

type ExhibitionRow = {
  id: string;
  owner_user_id: string;
  title: string;
  subtitle: string;
  theme_preset: ExhibitionRecord['themePreset'];
  items_json: string;
  visibility: UniverseVisibility;
  share_token_hash: string | null;
  share_token_lookup: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

type MediaDbRow = {
  id: string;
  data: string;
  owner_id: string;
};

type JourneyDbRow = {
  id: string;
  data: string;
  owner_id: string;
};

export interface JourneyAccessEntry {
  journeyId: string;
  exists: boolean;
  trashed: boolean;
  ownerId: string;
  journey: Journey | null;
}

export interface MediaAccessEntry {
  mediaId: string;
  exists: boolean;
  trashed: boolean;
  ownerId: string;
  media: Media | null;
  explicitlyPrivate: boolean;
  inHomeShowcase: boolean;
  inPublishedProject: boolean;
  parentJourneyIds: string[];
  activePublicJourneyIds: string[];
  activePrivateJourneyIds: string[];
  parentJourneyRegions: string[];
}

const toHex = (value: ArrayBuffer | Uint8Array): string =>
  [...new Uint8Array(value)].map((v) => v.toString(16).padStart(2, '0')).join('');

export const randomUrlToken = (bytes = 20): string =>
  toHex(crypto.getRandomValues(new Uint8Array(bytes)));

export async function buildShareTokenHashes(
  secret: string,
  domain: 'exhibition' | 'yearbook',
  resourceId: string,
): Promise<{ token: string; lookup: string; hash: string }> {
  const token = randomUrlToken(20);
  const [lookup, hash] = await Promise.all([
    hmacHex(secret, `${domain}-token-lookup:${token}`),
    hmacHex(secret, `${domain}-token-hash:${resourceId}:${token}`),
  ]);
  return { token, lookup, hash };
}

export async function verifyShareTokenHash(
  secret: string,
  domain: 'exhibition' | 'yearbook',
  resourceId: string,
  token: string,
  storedHash: string | null,
): Promise<boolean> {
  if (!storedHash || !SHARE_TOKEN_RE.test(token)) return false;
  const computed = await hmacHex(secret, `${domain}-token-hash:${resourceId}:${token}`);
  return timingSafeEqualText(computed, storedHash);
}

function parseJsonObject<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch {
    /* ignore malformed JSON */
  }
  return null;
}

function parseSiteSettings(raw: string | null | undefined): SiteSettings {
  const parsed = parseJsonObject<Partial<SiteSettings>>(raw);
  return parsed ? { ...DEFAULT_SITE_SETTINGS, ...parsed } : { ...DEFAULT_SITE_SETTINGS };
}

function collectJourneyMediaRefs(journey: Journey): string[] {
  const out = new Set<string>();
  if (journey.coverId) out.add(journey.coverId);
  for (const stop of journey.stops ?? []) {
    for (const mid of stop.mediaIds ?? []) {
      if (mid) out.add(mid);
    }
  }
  return [...out];
}

function isMediaInHomeShowcase(settings: SiteSettings, mediaId: string): boolean {
  if (!Array.isArray(settings.homeShowcase)) return false;
  const prefix = `/api/files/${mediaId}`;
  return settings.homeShowcase.some(
    (frame) =>
      frame &&
      typeof frame === 'object' &&
      (frame.mediaId === mediaId ||
        frame.src === prefix ||
        (typeof frame.src === 'string' && frame.src.startsWith(`${prefix}?`))),
  );
}

function extractSafeRegionLabels(journey: Journey, mediaId: string): string[] {
  const labels = new Set<string>();
  for (const stop of journey.stops ?? []) {
    if (Array.isArray(stop.mediaIds) && stop.mediaIds.includes(mediaId)) {
      const label = (stop.region || stop.name || '').trim();
      if (label) labels.add(label);
    }
  }
  if (labels.size === 0 && journey.coverId === mediaId && journey.title) {
    labels.add(journey.title.trim());
  }
  return [...labels];
}

function chunkArray<T>(items: readonly T[], size = 50): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Loads current journey existence, trash status, ownership, and parsed payload for a set of journey IDs.
 */
export async function loadJourneyAccessMap(
  db: D1Database,
  journeyIds: readonly string[],
): Promise<Map<string, JourneyAccessEntry>> {
  const uniqueIds = [...new Set(journeyIds.filter((v) => typeof v === 'string' && v.length > 0))];
  const map = new Map<string, JourneyAccessEntry>();
  if (uniqueIds.length === 0) return map;

  for (const jid of uniqueIds) {
    map.set(jid, {
      journeyId: jid,
      exists: false,
      trashed: false,
      ownerId: '',
      journey: null,
    });
  }

  const chunks = chunkArray(uniqueIds, 50);
  const stmts: D1PreparedStatement[] = [];
  for (const chunk of chunks) {
    const placeholders = chunk.map(() => '?').join(',');
    stmts.push(
      db
        .prepare(`SELECT id, data, owner_id FROM journeys WHERE id IN (${placeholders})`)
        .bind(...chunk),
      db
        .prepare(
          `SELECT record_id FROM admin_trash WHERE kind = 'journey' AND record_id IN (${placeholders})`,
        )
        .bind(...chunk),
    );
  }
  const results = await db.batch(stmts);

  const trashedSet = new Set<string>();
  const journeyRows: JourneyDbRow[] = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const jRes = results[i * 2];
    const tRes = results[i * 2 + 1];
    journeyRows.push(...((jRes?.results ?? []) as JourneyDbRow[]));
    for (const r of (tRes?.results ?? []) as Array<{ record_id: string }>) {
      trashedSet.add(r.record_id);
    }
  }

  for (const row of journeyRows) {
    const parsed = parseJsonObject<Journey>(row.data);
    map.set(row.id, {
      journeyId: row.id,
      exists: Boolean(parsed),
      trashed: trashedSet.has(row.id),
      ownerId: row.owner_id ?? '',
      journey: parsed,
    });
  }
  for (const trashedId of trashedSet) {
    const existing = map.get(trashedId);
    if (existing) existing.trashed = true;
  }

  return map;
}

/**
 * Loads comprehensive real-time media visibility & parent-journey state for cross-module
 * revocation sync across Exhibitions, Yearbooks, Universe, and Time Capsules.
 */
export async function loadMediaAccessMap(
  db: D1Database,
  mediaIds: readonly string[],
): Promise<Map<string, MediaAccessEntry>> {
  const uniqueIds = [...new Set(mediaIds.filter((v) => typeof v === 'string' && v.length > 0))];
  const map = new Map<string, MediaAccessEntry>();
  if (uniqueIds.length === 0) return map;

  const targetSet = new Set(uniqueIds);
  for (const mid of uniqueIds) {
    map.set(mid, {
      mediaId: mid,
      exists: false,
      trashed: false,
      ownerId: '',
      media: null,
      explicitlyPrivate: false,
      inHomeShowcase: false,
      inPublishedProject: false,
      parentJourneyIds: [],
      activePublicJourneyIds: [],
      activePrivateJourneyIds: [],
      parentJourneyRegions: [],
    });
  }

  const chunks = chunkArray(uniqueIds, 50);
  const stmts: D1PreparedStatement[] = [
    db.prepare('SELECT id, data, owner_id FROM journeys'),
    db.prepare("SELECT record_id, data FROM admin_trash WHERE kind = 'journey'"),
    db.prepare("SELECT data FROM admin_settings WHERE key = 'site' LIMIT 1"),
    db.prepare(
      "SELECT json_extract(data, '$.coverUrl') AS cover_url FROM projects WHERE json_extract(data, '$.status') = 'published'",
    ),
  ];
  for (const chunk of chunks) {
    const placeholders = chunk.map(() => '?').join(',');
    stmts.push(
      db
        .prepare(`SELECT id, data, owner_id FROM media WHERE id IN (${placeholders})`)
        .bind(...chunk),
      db
        .prepare(
          `SELECT record_id FROM admin_trash WHERE kind = 'media' AND record_id IN (${placeholders})`,
        )
        .bind(...chunk),
      db
        .prepare(
          `SELECT media_id, journey_id FROM journey_media WHERE media_id IN (${placeholders})`,
        )
        .bind(...chunk),
    );
  }

  const results = await db.batch(stmts);
  const allJourneysRes = results[0];
  const trashedJourneysRes = results[1];
  const siteSettingsRes = results[2];
  const publishedProjectsRes = results[3];

  const mediaRows: MediaDbRow[] = [];
  const trashedMediaSet = new Set<string>();
  const journeyMediaRows: Array<{ media_id: string; journey_id: string }> = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const base = 4 + i * 3;
    mediaRows.push(...((results[base]?.results ?? []) as MediaDbRow[]));
    for (const r of (results[base + 1]?.results ?? []) as Array<{ record_id: string }>) {
      trashedMediaSet.add(r.record_id);
    }
    journeyMediaRows.push(
      ...((results[base + 2]?.results ?? []) as Array<{ media_id: string; journey_id: string }>),
    );
  }

  const siteSettings = parseSiteSettings(
    ((siteSettingsRes?.results ?? [])[0] as { data?: string } | undefined)?.data,
  );
  const projectCoverUrls = ((publishedProjectsRes?.results ?? []) as Array<{ cover_url?: string }>)
    .map((r) => (typeof r.cover_url === 'string' ? r.cover_url : ''))
    .filter(Boolean);

  for (const row of mediaRows) {
    const parsed = parseJsonObject<Media & { visibility?: string }>(row.data);
    const entry = map.get(row.id);
    if (!entry) continue;
    entry.exists = Boolean(parsed);
    entry.trashed = trashedMediaSet.has(row.id);
    entry.ownerId = row.owner_id ?? '';
    entry.media = parsed;
    entry.explicitlyPrivate = parsed?.visibility === 'private';
    entry.inHomeShowcase = isMediaInHomeShowcase(siteSettings, row.id);
    const filePrefix = `/api/files/${row.id}`;
    entry.inPublishedProject = projectCoverUrls.some(
      (url) => url === filePrefix || url.startsWith(`${filePrefix}?`),
    );
  }
  for (const mid of trashedMediaSet) {
    const entry = map.get(mid);
    if (entry) entry.trashed = true;
  }

  const trashedJourneyIds = new Set<string>();
  const parentSets = new Map<string, Set<string>>();
  const publicSets = new Map<string, Set<string>>();
  const privateSets = new Map<string, Set<string>>();
  const regionSets = new Map<string, Set<string>>();

  const ensureSet = (store: Map<string, Set<string>>, key: string): Set<string> => {
    let s = store.get(key);
    if (!s) {
      s = new Set<string>();
      store.set(key, s);
    }
    return s;
  };

  for (const row of (trashedJourneysRes?.results ?? []) as Array<{
    record_id: string;
    data: string;
  }>) {
    trashedJourneyIds.add(row.record_id);
    const parsedTrash = parseJsonObject<{ record?: Journey } & Partial<Journey>>(row.data);
    const trashJourney = parsedTrash?.record ?? (parsedTrash as Journey | null);
    if (trashJourney) {
      for (const mid of collectJourneyMediaRefs(trashJourney)) {
        if (targetSet.has(mid)) {
          ensureSet(parentSets, mid).add(row.record_id);
        }
      }
    }
  }

  const activeJourneyById = new Map<string, Journey>();
  for (const row of (allJourneysRes?.results ?? []) as JourneyDbRow[]) {
    if (trashedJourneyIds.has(row.id)) continue;
    const journey = parseJsonObject<Journey>(row.data);
    if (!journey) continue;
    activeJourneyById.set(row.id, journey);
    for (const mid of collectJourneyMediaRefs(journey)) {
      if (!targetSet.has(mid)) continue;
      ensureSet(parentSets, mid).add(row.id);
      if (journey.visibility === 'public') {
        ensureSet(publicSets, mid).add(row.id);
        for (const label of extractSafeRegionLabels(journey, mid)) {
          ensureSet(regionSets, mid).add(label);
        }
      } else {
        ensureSet(privateSets, mid).add(row.id);
      }
    }
  }

  for (const row of journeyMediaRows) {
    if (!targetSet.has(row.media_id)) continue;
    ensureSet(parentSets, row.media_id).add(row.journey_id);
    const activeJourney = activeJourneyById.get(row.journey_id);
    if (activeJourney) {
      if (activeJourney.visibility === 'public') {
        ensureSet(publicSets, row.media_id).add(row.journey_id);
        for (const label of extractSafeRegionLabels(activeJourney, row.media_id)) {
          ensureSet(regionSets, row.media_id).add(label);
        }
      } else {
        ensureSet(privateSets, row.media_id).add(row.journey_id);
      }
    }
  }

  for (const mid of uniqueIds) {
    const entry = map.get(mid)!;
    entry.parentJourneyIds = [...(parentSets.get(mid) ?? [])];
    entry.activePublicJourneyIds = [...(publicSets.get(mid) ?? [])];
    entry.activePrivateJourneyIds = [...(privateSets.get(mid) ?? [])];
    entry.parentJourneyRegions = [...(regionSets.get(mid) ?? [])];
  }

  return map;
}

/**
 * Publish/reference authorization check:
 * - Media must exist and not be trashed.
 * - For public/friends publishing (`isPublicPublish = true`):
 *   - Caller must either own the media (or be site admin) AND media must not be explicitly private,
 *     OR the media must already be publicly visible (public journey / homeShowcase / published project).
 *   - Non-owners CANNOT publish another user's private or collaborator-only media!
 * - For private drafts (`isPublicPublish = false`):
 *   - Also allows active non-revoked `resource_members` on a journey containing the media.
 */
export async function canCallerReferenceMedia(
  db: D1Database,
  ctx: AuthzContext,
  entry: MediaAccessEntry | undefined,
  isPublicPublish: boolean,
): Promise<boolean> {
  if (!entry || !entry.exists || entry.trashed) return false;
  if (entry.explicitlyPrivate && isPublicPublish) return false;
  if (isOwnerOrAdmin(ctx, entry.ownerId)) return true;
  if (entry.explicitlyPrivate) return false;
  if (entry.activePublicJourneyIds.length > 0 || entry.inHomeShowcase || entry.inPublishedProject) {
    return true;
  }
  if (!isPublicPublish && ctx.user && ctx.user.status === 'active') {
    for (const journeyId of entry.activePrivateJourneyIds) {
      const role = await getResourceMemberRole(db, 'journey', journeyId, ctx.user.id);
      if (role !== null) return true;
    }
  }
  return false;
}

/**
 * Real-time cross-module read visibility check for media items in public exhibitions,
 * public yearbooks, public/preview planets, and opened time capsules.
 */
export async function isMediaCurrentlyVisible(
  db: D1Database,
  entry: MediaAccessEntry | undefined,
  resourceOwnerId: string,
  options?: {
    viewerCtx?: AuthzContext | null;
    allowOwnerBypass?: boolean;
    allowMemberJourneys?: boolean;
  },
): Promise<boolean> {
  if (!entry || !entry.exists || entry.trashed || entry.explicitlyPrivate) {
    return false;
  }
  const viewerCtx = options?.viewerCtx ?? null;
  if (options?.allowOwnerBypass && viewerCtx && isOwnerOrAdmin(viewerCtx, entry.ownerId)) {
    return true;
  }
  if (entry.activePublicJourneyIds.length > 0 || entry.inHomeShowcase || entry.inPublishedProject) {
    return true;
  }
  if (entry.parentJourneyIds.length > 0) {
    // Photo belongs (or belonged) to at least one journey, and NONE is currently public
    if (
      options?.allowMemberJourneys &&
      viewerCtx?.user &&
      viewerCtx.user.status === 'active'
    ) {
      for (const journeyId of entry.activePrivateJourneyIds) {
        const role = await getResourceMemberRole(db, 'journey', journeyId, viewerCtx.user.id);
        if (role !== null) return true;
      }
    }
    return false;
  }
  // Standalone media never attached to any journey: visible only if owned by the resource owner
  return entry.ownerId === resourceOwnerId;
}

export async function isJourneyCurrentlyVisible(
  db: D1Database,
  entry: JourneyAccessEntry | undefined,
  options?: {
    viewerCtx?: AuthzContext | null;
    allowOwnerBypass?: boolean;
    allowMemberJourneys?: boolean;
  },
): Promise<boolean> {
  if (!entry || !entry.exists || entry.trashed || !entry.journey) {
    return false;
  }
  const viewerCtx = options?.viewerCtx ?? null;
  if (options?.allowOwnerBypass && viewerCtx && isOwnerOrAdmin(viewerCtx, entry.ownerId)) {
    return true;
  }
  if (entry.journey.visibility === 'public') {
    return true;
  }
  if (options?.allowMemberJourneys && viewerCtx?.user && viewerCtx.user.status === 'active') {
    const role = await getResourceMemberRole(db, 'journey', entry.journeyId, viewerCtx.user.id);
    if (role !== null) return true;
  }
  return false;
}

// ---------- Exhibition Helpers ----------

function sanitizeText(raw: unknown, label: string, minLen: number, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new ApiError(`${label}格式无效`, 400);
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const len = [...cleaned].length;
  if (len < minLen || len > maxLen) {
    throw new ApiError(
      minLen === 0 ? `${label}不能超过 ${maxLen} 字` : `${label}需为 ${minLen}～${maxLen} 字`,
      400,
    );
  }
  return cleaned;
}

function parseVisibility(raw: unknown, fallback: UniverseVisibility = 'private'): UniverseVisibility {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && VALID_VISIBILITIES.has(raw as UniverseVisibility)) {
    return raw as UniverseVisibility;
  }
  throw new ApiError('无效的可见性设置', 400);
}

function parseThemePreset(
  raw: unknown,
  fallback: ExhibitionRecord['themePreset'] = 'darkroom',
): ExhibitionRecord['themePreset'] {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && VALID_THEMES.has(raw as ExhibitionRecord['themePreset'])) {
    return raw as ExhibitionRecord['themePreset'];
  }
  throw new ApiError('无效的展馆主题预设', 400);
}

function parseExhibitionItemsInput(raw: unknown): ExhibitionItemSpec[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError('展品列表必须是数组', 400);
  }
  if (raw.length > MAX_EXHIBITION_ITEMS) {
    throw new ApiError(`单个展馆最多包含 ${MAX_EXHIBITION_ITEMS} 件作品`, 400);
  }

  const items: ExhibitionItemSpec[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ApiError('展品项格式无效', 400);
    }
    const obj = entry as Record<string, unknown>;
    const mediaId = id(obj.mediaId);
    if (seen.has(mediaId)) continue;
    seen.add(mediaId);

    const dominantHex =
      typeof obj.dominantHex === 'string' && HEX_COLOR_RE.test(obj.dominantHex.trim())
        ? obj.dominantHex.trim()
        : '#334155';
    const rawWall = obj.wallIndex === undefined ? i % 4 : Number(obj.wallIndex);
    if (!Number.isSafeInteger(rawWall) || rawWall < 0 || rawWall > 20) {
      throw new ApiError('展墙编号需在 0～20 之间', 400);
    }
    const story =
      obj.story === undefined || obj.story === null
        ? ''
        : sanitizeText(obj.story, '作品说明', 0, 400);
    const showLocation = obj.showLocation === true;

    items.push({
      mediaId,
      ownerUserId: '',
      dominantHex,
      wallIndex: rawWall,
      story,
      showLocation,
    });
  }
  return items;
}

function parseStoredItems(raw: string): ExhibitionItemSpec[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: ExhibitionItemSpec[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.mediaId !== 'string' || !obj.mediaId) continue;
      out.push({
        mediaId: obj.mediaId,
        ownerUserId: typeof obj.ownerUserId === 'string' ? obj.ownerUserId : '',
        dominantHex:
          typeof obj.dominantHex === 'string' && HEX_COLOR_RE.test(obj.dominantHex)
            ? obj.dominantHex
            : '#334155',
        wallIndex: typeof obj.wallIndex === 'number' ? Math.trunc(obj.wallIndex) : 0,
        story: typeof obj.story === 'string' ? obj.story : '',
        showLocation: obj.showLocation === true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function requireExhibitionActor(ctx: CloudContext): { ownerUserId: string; isAdmin: boolean } {
  if (ctx.user) {
    requireCloudUser(ctx);
    return { ownerUserId: ctx.user.id, isAdmin: isSiteAdmin(ctx) };
  }
  if (isSiteAdmin(ctx)) {
    return { ownerUserId: '', isAdmin: true };
  }
  throw new ApiError('请先登录账号', 401);
}

function mapExhibitionRow(
  row: ExhibitionRow,
  itemsOverride?: ExhibitionItemSpec[],
  shareToken?: string | null,
): ExhibitionRecord {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    title: row.title,
    subtitle: row.subtitle || '',
    themePreset: VALID_THEMES.has(row.theme_preset) ? row.theme_preset : 'darkroom',
    items: itemsOverride ?? parseStoredItems(row.items_json),
    visibility: VALID_VISIBILITIES.has(row.visibility) ? row.visibility : 'private',
    ...(shareToken !== undefined ? { shareToken } : {}),
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function verifyExhibitionPublishPrivacy(
  db: D1Database,
  ctx: AuthzContext,
  items: ExhibitionItemSpec[],
  visibility: UniverseVisibility,
): Promise<ExhibitionItemSpec[]> {
  if (items.length === 0) return [];
  const accessMap = await loadMediaAccessMap(
    db,
    items.map((item) => item.mediaId),
  );
  const isPublicPublish = visibility !== 'private';
  const unauthorizedIds: string[] = [];
  const stamped: ExhibitionItemSpec[] = [];

  for (const item of items) {
    const entry = accessMap.get(item.mediaId);
    const allowed = await canCallerReferenceMedia(db, ctx, entry, isPublicPublish);
    if (!allowed || !entry) {
      unauthorizedIds.push(item.mediaId);
      continue;
    }
    stamped.push({
      ...item,
      ownerUserId: entry.ownerId,
    });
  }

  if (unauthorizedIds.length > 0) {
    throw new ApiError(
      `展馆包含不存在或未获授权的影像（${unauthorizedIds.slice(0, 3).join(', ')}），无法保存发布`,
      400,
    );
  }
  return stamped;
}

// ---------- Routes ----------

exhibitionsRoutes.get('/api/exhibitions', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireExhibitionActor(ctx);

  const rows = actor.isAdmin
    ? await costEnv.DB.prepare(
        'SELECT * FROM exhibitions WHERE owner_user_id = ? OR owner_user_id = \'\' ORDER BY updated_at DESC LIMIT 100',
      )
        .bind(actor.ownerUserId)
        .all<ExhibitionRow>()
    : await costEnv.DB.prepare(
        'SELECT * FROM exhibitions WHERE owner_user_id = ? ORDER BY updated_at DESC LIMIT 100',
      )
        .bind(actor.ownerUserId)
        .all<ExhibitionRow>();

  return c.json({
    exhibitions: rows.results.map((r) => mapExhibitionRow(r)),
  });
});

exhibitionsRoutes.post('/api/exhibitions', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireExhibitionActor(ctx);

  const limited = await Promise.all([
    countRateLimit(costEnv, `exh:create:u:${actor.ownerUserId || 'admin'}`, 15 * 60_000, 20),
    countRateLimit(costEnv, `exh:create:ip:${ctx.address}`, 15 * 60_000, 40),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('创建展馆过于频繁，请稍后再试', 429);
  }
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const body = await readBoundedJson(c.req.raw, 65_536);
  const title = sanitizeText(body.title, '展馆标题', 1, 100);
  const subtitle =
    body.subtitle === undefined || body.subtitle === null
      ? ''
      : sanitizeText(body.subtitle, '展馆副标题', 0, 200);
  const themePreset = parseThemePreset(body.themePreset, 'darkroom');
  const visibility = parseVisibility(body.visibility, 'private');
  const rawItems = parseExhibitionItemsInput(body.items);

  // Strict publish privacy check before persisting
  const verifiedItems = await verifyExhibitionPublishPrivacy(
    costEnv.DB,
    ctx,
    rawItems,
    visibility,
  );

  const exhibitionId = `exh_${randomUrlToken(10)}`;
  const nowIso = new Date().toISOString();
  const { token, lookup, hash } = await buildShareTokenHashes(
    costEnv.SESSION_SECRET,
    'exhibition',
    exhibitionId,
  );

  await costEnv.DB.prepare(
    `INSERT INTO exhibitions
       (id, owner_user_id, title, subtitle, theme_preset, items_json, visibility,
        share_token_hash, share_token_lookup, revoked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  )
    .bind(
      exhibitionId,
      actor.ownerUserId,
      title,
      subtitle,
      themePreset,
      JSON.stringify(verifiedItems),
      visibility,
      hash,
      lookup,
      nowIso,
      nowIso,
    )
    .run();

  const record: ExhibitionRecord = {
    id: exhibitionId,
    ownerUserId: actor.ownerUserId,
    title,
    subtitle,
    themePreset,
    items: verifiedItems,
    visibility,
    shareToken: token,
    revokedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return c.json({ exhibition: record, shareToken: token }, 201);
});

exhibitionsRoutes.patch('/api/exhibitions/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireExhibitionActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const exhibitionId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare('SELECT * FROM exhibitions WHERE id = ? LIMIT 1')
    .bind(exhibitionId)
    .first<ExhibitionRow>();

  if (!existing || !isOwnerOrAdmin(ctx, existing.owner_user_id)) {
    throw new ApiError('展馆不存在或无权编辑', 404);
  }

  const body = await readBoundedJson(c.req.raw, 65_536);
  const nextTitle =
    body.title !== undefined ? sanitizeText(body.title, '展馆标题', 1, 100) : existing.title;
  const nextSubtitle =
    body.subtitle !== undefined
      ? sanitizeText(body.subtitle, '展馆副标题', 0, 200)
      : existing.subtitle;
  const nextTheme =
    body.themePreset !== undefined
      ? parseThemePreset(body.themePreset, existing.theme_preset)
      : existing.theme_preset;
  const nextVisibility =
    body.visibility !== undefined
      ? parseVisibility(body.visibility, existing.visibility)
      : existing.visibility;
  const candidateItems =
    body.items !== undefined
      ? parseExhibitionItemsInput(body.items)
      : parseStoredItems(existing.items_json);

  const verifiedItems =
    body.items !== undefined || nextVisibility !== 'private'
      ? await verifyExhibitionPublishPrivacy(costEnv.DB, ctx, candidateItems, nextVisibility)
      : candidateItems;

  const nowIso = new Date().toISOString();
  let nextHash = existing.share_token_hash;
  let nextLookup = existing.share_token_lookup;
  let nextRevokedAt = existing.revoked_at;
  let newPlainToken: string | undefined;

  if (body.regenerateToken === true || (!existing.share_token_lookup && nextVisibility !== 'private')) {
    const generated = await buildShareTokenHashes(
      costEnv.SESSION_SECRET,
      'exhibition',
      exhibitionId,
    );
    newPlainToken = generated.token;
    nextHash = generated.hash;
    nextLookup = generated.lookup;
    nextRevokedAt = null;
  }

  await costEnv.DB.prepare(
    `UPDATE exhibitions
     SET title = ?, subtitle = ?, theme_preset = ?, items_json = ?, visibility = ?,
         share_token_hash = ?, share_token_lookup = ?, revoked_at = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      nextTitle,
      nextSubtitle,
      nextTheme,
      JSON.stringify(verifiedItems),
      nextVisibility,
      nextHash,
      nextLookup,
      nextRevokedAt,
      nowIso,
      exhibitionId,
    )
    .run();

  const updatedRow: ExhibitionRow = {
    ...existing,
    title: nextTitle,
    subtitle: nextSubtitle,
    theme_preset: nextTheme,
    items_json: JSON.stringify(verifiedItems),
    visibility: nextVisibility,
    share_token_hash: nextHash,
    share_token_lookup: nextLookup,
    revoked_at: nextRevokedAt,
    updated_at: nowIso,
  };

  return c.json({
    exhibition: mapExhibitionRow(updatedRow, verifiedItems, newPlainToken),
    ...(newPlainToken ? { shareToken: newPlainToken } : {}),
  });
});

exhibitionsRoutes.delete('/api/exhibitions/:id', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireExhibitionActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const exhibitionId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare(
    'SELECT id, owner_user_id FROM exhibitions WHERE id = ? LIMIT 1',
  )
    .bind(exhibitionId)
    .first<{ id: string; owner_user_id: string }>();
  if (!existing || !isOwnerOrAdmin(ctx, existing.owner_user_id)) {
    throw new ApiError('展馆不存在或无权删除', 404);
  }

  await costEnv.DB.prepare('DELETE FROM exhibitions WHERE id = ?').bind(exhibitionId).run();
  return c.json({ ok: true, id: exhibitionId });
});

exhibitionsRoutes.post('/api/exhibitions/:id/revoke', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');
  const actor = requireExhibitionActor(ctx);
  await enforceMemberApiQuota(costEnv, actor.ownerUserId, { isAdmin: actor.isAdmin });

  const exhibitionId = id(c.req.param('id'));
  const existing = await costEnv.DB.prepare(
    'SELECT id, owner_user_id, revoked_at FROM exhibitions WHERE id = ? LIMIT 1',
  )
    .bind(exhibitionId)
    .first<{ id: string; owner_user_id: string; revoked_at: string | null }>();
  if (!existing || !isOwnerOrAdmin(ctx, existing.owner_user_id)) {
    throw new ApiError('展馆不存在或无权撤回', 404);
  }

  const nowIso = new Date().toISOString();
  const revokedAt = existing.revoked_at ?? nowIso;
  await costEnv.DB.prepare(
    `UPDATE exhibitions
     SET revoked_at = COALESCE(revoked_at, ?), visibility = 'private', updated_at = ?
     WHERE id = ?`,
  )
    .bind(revokedAt, nowIso, exhibitionId)
    .run();
  await bumpLibraryVersion(costEnv.DB);

  return c.json({ ok: true, id: exhibitionId, revokedAt });
});

exhibitionsRoutes.get('/api/exhibitions/public/:token', async (c) => {
  const costEnv = c.get('costEnv');
  const ctx = c.get('cloudCtx');

  const limited = await Promise.all([
    countRateLimit(costEnv, `exh:pub:v:${ctx.visitorId}`, 10 * 60_000, 90),
    countRateLimit(costEnv, `exh:pub:ip:${ctx.address}`, 10 * 60_000, 180),
  ]);
  if (limited.some(Boolean)) {
    throw new ApiError('访问过于频繁，请稍后再试', 429);
  }

  const token = c.req.param('token').trim();
  if (!SHARE_TOKEN_RE.test(token)) {
    throw new ApiError('展馆分享链接无效', 404);
  }

  const lookup = await hmacHex(costEnv.SESSION_SECRET, `exhibition-token-lookup:${token}`);
  const row = await costEnv.DB.prepare(
    'SELECT * FROM exhibitions WHERE share_token_lookup = ? LIMIT 1',
  )
    .bind(lookup)
    .first<ExhibitionRow>();

  if (
    !row ||
    !(await verifyShareTokenHash(
      costEnv.SESSION_SECRET,
      'exhibition',
      row.id,
      token,
      row.share_token_hash,
    ))
  ) {
    throw new ApiError('展馆分享链接无效', 404);
  }

  if (row.revoked_at !== null) {
    throw new ApiError('该展馆分享已被撤回', 410);
  }

  const isOwner = isOwnerOrAdmin(ctx, row.owner_user_id);
  if (!isOwner) {
    if (ctx.user && row.owner_user_id && (await isBlockedBetween(costEnv.DB, ctx.user.id, row.owner_user_id))) {
      throw new ApiError('展馆不存在或不可访问', 404);
    }
    if (row.visibility === 'private') {
      throw new ApiError('该展馆尚未公开', 404);
    }
    if (row.visibility === 'friends') {
      if (
        !ctx.user ||
        !row.owner_user_id ||
        !(await areUsersFriends(costEnv.DB, ctx.user.id, row.owner_user_id))
      ) {
        throw new ApiError('该展馆仅对好友开放', 403);
      }
    }
  }

  // Real-time cross-module revocation sync: dynamically filter out revoked/privatized/trashed media
  const storedItems = parseStoredItems(row.items_json);
  const mediaAccessMap = await loadMediaAccessMap(
    costEnv.DB,
    storedItems.map((item) => item.mediaId),
  );

  const visibleItems: ExhibitionItemSpec[] = [];
  for (const item of storedItems) {
    const entry = mediaAccessMap.get(item.mediaId);
    const visible = await isMediaCurrentlyVisible(costEnv.DB, entry, row.owner_user_id, {
      viewerCtx: ctx,
      allowOwnerBypass: false,
      allowMemberJourneys: row.visibility === 'friends',
    });
    if (!visible || !entry || !entry.media) continue;

    visibleItems.push({
      mediaId: item.mediaId,
      ownerUserId: entry.ownerId,
      dominantHex: item.dominantHex,
      wallIndex: item.wallIndex,
      story: item.story,
      showLocation: item.showLocation,
      available: true,
      previewUrl: `/api/files/${item.mediaId}?variant=preview`,
      thumbnailUrl: `/api/files/${item.mediaId}?variant=thumbnail`,
      width: entry.media.width,
      height: entry.media.height,
      title: entry.media.caption || entry.media.name,
      // Respect per-item showLocation toggle and NEVER expose exact GPS coordinates
      locationLabel: item.showLocation ? (entry.parentJourneyRegions[0] ?? null) : null,
    });
  }

  return c.json({
    exhibition: mapExhibitionRow(row, visibleItems),
  });
});
