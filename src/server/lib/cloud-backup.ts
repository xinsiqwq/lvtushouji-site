import { Zip, ZipPassThrough } from 'fflate';
import { ApiError } from '../../shared/errors';
import { CLOUD_MEDIA_LIMITS } from '../../shared/media-formats';
import { FULL_DDL_STATEMENTS } from '../db/schema';
import type { AppBindings } from '../types';
import { VAULT_GDRIVE_SECRETS_KEY } from './vault-secrets';

type SqlValue = string | number | null;
type DumpRow = Record<string, SqlValue>;
type ManifestEntry = { path: string; size: number; sha256: string };
type ObjectInfo = { key: string; size: number; etag: string };

const encoder = new TextEncoder();

function sqlLiteral(value: SqlValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ApiError('备份包含无效数值', 500);
    return String(value);
  }
  return `CAST(X'${Array.from(encoder.encode(value), (b) => b.toString(16).padStart(2, '0')).join('')}' AS TEXT)`;
}

export function validateSafeR2Key(value: unknown, expectedPrefix?: string): string {
  if (
    typeof value !== 'string' ||
    !value ||
    !/^[A-Za-z0-9_./-]+$/.test(value) ||
    value.startsWith('/') ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new ApiError('备份媒体路径无效', 409);
  }
  if (expectedPrefix && !value.startsWith(expectedPrefix)) {
    throw new ApiError('备份媒体路径归属不匹配', 409);
  }
  return value;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const BACKUP_TABLES = [
  {
    name: 'journeys',
    columns: ['id', 'data', 'owner_id', 'version'],
  },
  {
    name: 'media',
    columns: ['id', 'data', 'original', 'thumbnail', 'preview', 'hash', 'owner_id'],
  },
  {
    name: 'admin_settings',
    columns: ['key', 'data'],
  },
  {
    name: 'admin_trash',
    columns: ['key', 'kind', 'record_id', 'removed_at', 'data'],
  },
  {
    name: 'vault_files',
    columns: [
      'id',
      'name',
      'mime',
      'size',
      'sha256',
      'r2_key',
      'chunk_count',
      'visibility',
      'created_at',
      'part_sizes_json',
      'owner_user_id',
      'storage_backend',
      'gdrive_file_id',
      'gdrive_folder_id',
    ],
  },
  {
    name: 'vault_shares',
    columns: [
      'id',
      'file_id',
      'passcode_hash',
      'passcode_salt',
      'passcode_lookup',
      'note',
      'max_downloads',
      'downloads',
      'expires_at',
      'created_at',
      'revoked_at',
      'prior_expires_at',
      'owner_user_id',
      'notify_on_redeem',
    ],
  },
  {
    name: 'vault_upload_requests',
    columns: [
      'id',
      'user_id',
      'reason',
      'desired_bytes',
      'desired_days',
      'preferred_backend',
      'status',
      'admin_note',
      'reviewed_by',
      'reviewed_at',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'vault_upload_grants',
    columns: [
      'user_id',
      'status',
      'preset_id',
      'storage_backend',
      'max_file_bytes',
      'max_total_bytes',
      'max_files',
      'used_bytes',
      'used_files',
      'expires_at',
      'note',
      'granted_by',
      'granted_at',
      'revoked_at',
      'updated_at',
    ],
  },
  {
    name: 'security_settings',
    columns: ['key', 'value'],
  },
  {
    name: 'projects',
    columns: ['id', 'data', 'sort_order', 'updated_at'],
  },
  {
    name: 'arcade_scores',
    columns: [
      'id',
      'game_id',
      'player_name',
      'score',
      'duration_ms',
      'meta_json',
      'visitor_id',
      'created_at',
      'user_id',
    ],
  },
  {
    name: 'arena_matches',
    columns: [
      'id',
      'room_code',
      'source',
      'mode',
      'map_id',
      'winner_team',
      'score_red',
      'score_blue',
      'mvp_name',
      'mvp_kills',
      'mvp_deaths',
      'mvp_headshots',
      'duration_ms',
      'player_count',
      'bot_count',
      'players_json',
      'visitor_id',
      'created_at',
      'user_id',
    ],
  },
  {
    name: 'security_blocks',
    columns: ['id', 'type', 'value', 'reason', 'created_at'],
  },
  {
    name: 'journey_media',
    columns: ['media_id', 'journey_id'],
  },
  {
    name: 'users',
    columns: [
      'id',
      'username',
      'username_lower',
      'display_name',
      'avatar_preset',
      'bio',
      'role',
      'status',
      'ban_reason',
      'password_hash',
      'recovery_codes_json',
      'registered_ip',
      'registered_visitor_id',
      'invite_code_used',
      'last_login_at',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'user_passkeys',
    columns: [
      'id',
      'user_id',
      'public_key',
      'credential_type',
      'device_type',
      'backed_up',
      'aaguid',
      'name',
      'transports_json',
      'counter',
      'registered_at',
      'last_used_at',
    ],
  },
  {
    name: 'registration_invites',
    columns: [
      'code',
      'note',
      'created_by',
      'max_uses',
      'uses',
      'expires_at',
      'revoked_at',
      'created_at',
    ],
  },
  {
    name: 'sandstorm_profiles',
    columns: [
      'user_id',
      'settings_json',
      'career_total_json',
      'career_online_json',
      'online_matches',
      'online_wins',
      'online_kills',
      'online_deaths',
      'online_headshots',
      'online_mvps',
      'online_rating',
      'total_matches',
      'total_wins',
      'total_kills',
      'total_deaths',
      'total_headshots',
      'total_mvps',
      'total_xp',
      'medals_json',
      'unlocked_items_json',
      'parkour_best_ms',
      'updated_at',
    ],
  },
  {
    name: 'sandstorm_parkour_scores',
    columns: [
      'id',
      'user_id',
      'username',
      'map_id',
      'track',
      'time_ms',
      'checkpoints_used',
      'peak_speed',
      'created_at',
    ],
  },
  {
    name: 'arena_match_participants',
    columns: [
      'match_id',
      'user_id',
      'source',
      'won',
      'kills',
      'deaths',
      'headshots',
      'is_mvp',
      'created_at',
    ],
  },
  {
    name: 'arcade_user_bests',
    columns: ['user_id', 'game_id', 'best_score', 'duration_ms', 'updated_at'],
  },
  {
    name: 'user_bookmarks',
    columns: ['user_id', 'kind', 'target_id', 'created_at'],
  },
  {
    name: 'user_sky_spots',
    columns: ['id', 'user_id', 'name', 'lat', 'lng', 'yaw', 'pitch', 'fov', 'note', 'created_at'],
  },
  {
    name: 'user_preferences',
    columns: ['user_id', 'prefs_json', 'updated_at'],
  },
  {
    name: 'journey_comments',
    columns: ['id', 'journey_id', 'user_id', 'content', 'status', 'created_at'],
  },
  {
    name: 'shoot_plans',
    columns: [
      'id',
      'user_id',
      'journey_id',
      'stop_id',
      'title',
      'place_name',
      'lat',
      'lng',
      'tz_offset_min',
      'plan_date',
      'config_json',
      'terrain_mask_json',
      'actual_taken_at',
      'deviation_note',
      'linked_media_ids_json',
      'visibility',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'sky_observation_logs',
    columns: [
      'id',
      'user_id',
      'plan_id',
      'sky_spot_id',
      'observed_at',
      'lat',
      'lng',
      'yaw',
      'pitch',
      'fov',
      'target_name',
      'seeing_rating',
      'note',
      'linked_media_ids_json',
      'created_at',
    ],
  },
  {
    name: 'gallery_selection_albums',
    columns: [
      'id',
      'owner_user_id',
      'title',
      'note',
      'token_hash',
      'token_salt',
      'token_lookup',
      'media_ids_json',
      'max_picks',
      'expires_at',
      'revoked_at',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'gallery_selection_picks',
    columns: [
      'album_id',
      'guest_session_id',
      'media_id',
      'guest_name',
      'status',
      'note',
      'submitted_at',
      'updated_at',
    ],
  },
  {
    name: 'resource_members',
    columns: [
      'id',
      'resource_kind',
      'resource_id',
      'user_id',
      'role',
      'invited_by',
      'expires_at',
      'revoked_at',
      'created_at',
    ],
  },
  {
    name: 'user_relationships',
    columns: [
      'user_a',
      'user_b',
      'requester_id',
      'status',
      'blocked_by',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'user_notifications',
    columns: [
      'id',
      'user_id',
      'kind',
      'dedupe_key',
      'actor_user_id',
      'actor_name',
      'target_kind',
      'target_id',
      'title',
      'body',
      'read_at',
      'muted',
      'created_at',
    ],
  },
  {
    name: 'user_achievements',
    columns: ['user_id', 'achievement_id', 'source_event_id', 'unlocked_at'],
  },
  {
    name: 'user_quota_overrides',
    columns: [
      'user_id',
      'max_net_bytes',
      'max_monthly_upload_bytes',
      'max_monthly_api',
      'updated_at',
    ],
  },
  {
    name: 'inbox_invites',
    columns: [
      'id',
      'owner_user_id',
      'target_user_id',
      'title',
      'token_hash',
      'token_salt',
      'token_lookup',
      'max_files',
      'max_bytes',
      'used_files',
      'used_bytes',
      'expires_at',
      'revoked_at',
      'created_at',
    ],
  },
  {
    name: 'inbox_submissions',
    columns: [
      'id',
      'invite_id',
      'submitter_user_id',
      'submitter_label',
      'file_name',
      'mime',
      'byte_size',
      'sha256',
      'r2_key',
      'state',
      'reviewed_at',
      'reviewed_by',
      'created_at',
    ],
  },
  {
    name: 'user_planets',
    columns: [
      'user_id',
      'slug',
      'seed',
      'theme_json',
      'layout_version',
      'bio',
      'bgm_preset',
      'visibility',
      'anniversary_unlocked_year',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'planet_exhibits',
    columns: [
      'id',
      'user_id',
      'source_kind',
      'target_id',
      'label',
      'note',
      'planet_lat',
      'planet_lon',
      'sort_order',
      'visibility',
      'created_at',
    ],
  },
  {
    name: 'planet_guestbook',
    columns: [
      'id',
      'planet_user_id',
      'author_user_id',
      'kind',
      'content',
      'planet_lat',
      'planet_lon',
      'status',
      'created_at',
    ],
  },
  {
    name: 'time_capsules',
    columns: [
      'id',
      'sender_user_id',
      'recipient_user_id',
      'planet_user_id',
      'title',
      'body_text',
      'linked_refs_json',
      'unlock_at',
      'opened_at',
      'status',
      'created_at',
    ],
  },
  {
    name: 'sandstorm_weekly_events',
    columns: [
      'week_id',
      'map_id',
      'map_version',
      'track',
      'rule_hash',
      'title',
      'rules_json',
      'starts_at',
      'ends_at',
      'created_at',
    ],
  },
  {
    name: 'sandstorm_weekly_scores',
    columns: [
      'id',
      'week_id',
      'map_id',
      'map_version',
      'rule_hash',
      'track',
      'user_id',
      'username',
      'time_ms',
      'splits_json',
      'checkpoints_used',
      'peak_speed',
      'run_id',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'sandstorm_weekly_rewards',
    columns: ['user_id', 'week_id', 'reward_id', 'run_id', 'granted_at'],
  },
  {
    name: 'arena_room_presets',
    columns: ['id', 'user_id', 'name', 'config_json', 'created_at', 'updated_at'],
  },
  {
    name: 'journey_expenses',
    columns: [
      'id',
      'journey_id',
      'created_by',
      'payer_user_id',
      'category',
      'title',
      'amount_cents',
      'currency',
      'split_mode',
      'splits_json',
      'is_private',
      'spent_at',
      'note',
      'version',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'journey_edit_conflicts',
    columns: [
      'id',
      'journey_id',
      'entity_kind',
      'entity_id',
      'base_version',
      'local_user_id',
      'local_payload_json',
      'remote_payload_json',
      'resolved_at',
      'created_at',
    ],
  },
  {
    name: 'media_revisit_links',
    columns: ['id', 'stop_id', 'journey_id', 'media_a_id', 'media_b_id', 'owner_user_id', 'note', 'created_at'],
  },
  {
    name: 'yearbooks',
    columns: [
      'id',
      'user_id',
      'title',
      'year_start',
      'year_end',
      'config_json',
      'soundtrack_preset',
      'visibility',
      'share_token_hash',
      'share_token_lookup',
      'revoked_at',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'exhibitions',
    columns: [
      'id',
      'owner_user_id',
      'title',
      'subtitle',
      'theme_preset',
      'items_json',
      'visibility',
      'share_token_hash',
      'share_token_lookup',
      'revoked_at',
      'created_at',
      'updated_at',
    ],
  },
  {
    name: 'gdrive_shares',
    columns: [
      'id',
      'kind',
      'drive_file_id',
      'name',
      'mime_type',
      'size_bytes',
      'passcode_hash',
      'passcode_salt',
      'passcode_lookup',
      'note',
      'max_downloads',
      'downloads',
      'expires_at',
      'revoked_at',
      'created_by',
      'created_at',
    ],
  },
] as const;

const MAX_INLINE_ZIP_OBJECTS = 12;

export async function createCloudBackup(env: AppBindings, mode: 'zip' | 'sql' = 'zip'): Promise<Response> {
  const results = await env.DB.batch(
    BACKUP_TABLES.map((table) => {
      const whereClause =
        table.name === 'admin_settings'
          ? ` WHERE key NOT IN ('__schema_version__', '__library_version__', '${VAULT_GDRIVE_SECRETS_KEY}') AND key NOT LIKE '__authz_%'`
          : '';
      return env.DB.prepare(
        `SELECT ${table.columns.join(',')} FROM ${table.name}${whereClause} ORDER BY rowid`,
      );
    }),
  );
  const rowsByName = new Map<string, DumpRow[]>();
  BACKUP_TABLES.forEach((table, index) => {
    rowsByName.set(table.name, results[index].results as DumpRow[]);
  });

  const sqlText = [
    '-- Cloudflare D1 export cloudflare-1. Import only into a fresh cloud database.',
    ...FULL_DDL_STATEMENTS.map((stmt) => (stmt.endsWith(';') ? stmt : `${stmt};`)),
    ...BACKUP_TABLES.flatMap((table) =>
      (rowsByName.get(table.name) ?? []).map(
        (row) =>
          `INSERT INTO ${table.name} (${table.columns.join(',')}) VALUES (${table.columns.map((column) => sqlLiteral(row[column] ?? null)).join(',')});`,
      ),
    ),
    '',
  ].join('\n');
  const sqlBytes = encoder.encode(sqlText);

  const acceptedInboxKeys = new Set<string>();
  for (const row of rowsByName.get('inbox_submissions') ?? []) {
    if (row.state === 'accepted' && typeof row.r2_key === 'string' && row.r2_key) {
      const inviteId = row.invite_id;
      if (typeof inviteId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(inviteId)) {
        acceptedInboxKeys.add(validateSafeR2Key(row.r2_key, `inbox/${inviteId}/`));
      }
    }
  }

  const keys = new Set<string>();
  const addMediaKeys = (row: DumpRow) => {
    const mediaId = row.id;
    if (typeof mediaId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(mediaId)) {
      throw new ApiError('媒体标识无效', 409);
    }
    const ownerId = typeof row.owner_id === 'string' ? row.owner_id : '';
    for (const col of ['original', 'thumbnail', 'preview'] as const) {
      const key = validateSafeR2Key(row[col]);
      const isOwnerAtlas = key.startsWith(`atlas/${mediaId}/`) || key.startsWith(`${mediaId}/`);
      const isMemberMedia = ownerId.length > 0 && key.startsWith(`users/${ownerId}/`);
      const isAcceptedInbox = acceptedInboxKeys.has(key);
      if (!isOwnerAtlas && !isMemberMedia && !isAcceptedInbox) {
        throw new ApiError('媒体备份路径无效', 409);
      }
      keys.add(key);
    }
  };

  const addVaultKeys = (row: DumpRow) => {
    const fileId = row.id;
    if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(fileId)) {
      throw new ApiError('密匣文件标识无效', 409);
    }
    const storageBackend = typeof row.storage_backend === 'string' ? row.storage_backend : 'r2';
    const rawKey = typeof row.r2_key === 'string' ? row.r2_key : '';
    if (storageBackend === 'gdrive' || rawKey.startsWith('gdrive://')) {
      return;
    }
    const ownerUserId =
      typeof row.owner_user_id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(row.owner_user_id)
        ? row.owner_user_id
        : '';
    const expectedPrefix =
      ownerUserId && rawKey.startsWith(`users/${ownerUserId}/vault/${fileId}/`)
        ? `users/${ownerUserId}/vault/${fileId}/`
        : `vault/${fileId}/`;
    const chunkCount = Number(row.chunk_count ?? 1);
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 4096) {
      throw new ApiError('密匣分片数量无效', 409);
    }
    if (chunkCount === 1) {
      keys.add(validateSafeR2Key(rawKey, expectedPrefix));
    } else {
      for (let i = 0; i < chunkCount; i++) {
        keys.add(validateSafeR2Key(`${expectedPrefix}part-${i}`, expectedPrefix));
      }
    }
  };

  for (const row of rowsByName.get('media') ?? []) addMediaKeys(row);
  for (const row of rowsByName.get('vault_files') ?? []) addVaultKeys(row);
  for (const row of rowsByName.get('inbox_submissions') ?? []) {
    if (row.state === 'pending' && typeof row.r2_key === 'string' && row.r2_key) {
      const inviteId = row.invite_id;
      if (typeof inviteId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(inviteId)) {
        keys.add(validateSafeR2Key(row.r2_key, `inbox/${inviteId}/`));
      }
    }
  }
  for (const row of rowsByName.get('admin_trash') ?? []) {
    if (row.kind === 'media') {
      let stored: DumpRow;
      try {
        stored = JSON.parse(String(row.data)) as DumpRow;
      } catch {
        throw new ApiError('回收站媒体记录无效', 409);
      }
      if (!stored || stored.id !== row.record_id) {
        throw new ApiError('回收站媒体记录无效', 409);
      }
      addMediaKeys(stored);
    } else if (row.kind === 'vault_file') {
      let stored: DumpRow;
      try {
        stored = JSON.parse(String(row.data)) as DumpRow;
      } catch {
        throw new ApiError('回收站密匣记录无效', 409);
      }
      if (!stored || stored.id !== row.record_id) {
        throw new ApiError('回收站密匣记录无效', 409);
      }
      addVaultKeys(stored);
    }
  }

  const sortedKeys = [...keys].sort();
  if (mode === 'sql') {
    const payload = {
      version: 'cloudflare-2',
      createdAt: new Date().toISOString(),
      sqlSha256: await sha256Hex(sqlBytes),
      sqlBytes: sqlBytes.byteLength,
      objectCount: sortedKeys.length,
      objectKeys: sortedKeys,
      sql: sqlText,
      notes: [
        '此模式零 R2 子请求，适用于任意媒体规模的 Cloudflare Free 免费档。',
        '请使用本地脚本 node scripts/backup-cloudflare.mjs 同步全部私有 R2 对象并生成完整校验包。',
        'SESSION_SECRET 不会包含在备份中，请务必独立安全留存，否则密匣提取口令与密码哈希在恢复后将失效。',
      ],
    };
    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="travel-d1-backup-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (sortedKeys.length > MAX_INLINE_ZIP_OBJECTS) {
    throw new ApiError(
      `当前库包含 ${sortedKeys.length} 个 R2 对象（超过 Worker 内联 ZIP 安全上限 ${MAX_INLINE_ZIP_OBJECTS} 个），请使用 /api/admin/backup?mode=sql 导出数据库，或在本地运行 node scripts/backup-cloudflare.mjs 完成全量备份。`,
      409,
    );
  }

  const objects: ObjectInfo[] = [];
  for (const key of sortedKeys) {
    const meta = await env.MEDIA.head(key);
    if (!meta) throw new ApiError(`备份文件缺失: ${key}`, 409);
    if (meta.size > CLOUD_MEDIA_LIMITS.maxFileBytes) {
      throw new ApiError('媒体或密匣分片超过单文件备份限制', 413);
    }
    objects.push({ key, size: meta.size, etag: meta.etag });
  }

  const readmeBytes = encoder.encode(
    'Lvtushouji Cloudflare Backup (cloudflare-1)\n\nRestore library.sql into a fresh D1 database with wrangler d1 execute --local --file=library.sql.\nRestore every object under media/ to its matching private R2 key.\nVerify every file size and SHA-256 checksum in manifest.json before restoring.\nSession tokens, visitor logs, rate limits, usage counters, vault upload temp sessions, vault tickets, SESSION_SECRET, and SETUP_TOKEN are intentionally excluded.\n',
  );

  const manifest: ManifestEntry[] = [
    { path: 'library.sql', size: sqlBytes.byteLength, sha256: await sha256Hex(sqlBytes) },
    { path: 'README.txt', size: readmeBytes.byteLength, sha256: await sha256Hex(readmeBytes) },
  ];

  const queue: Uint8Array[] = [];
  let zipError: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) zipError = error;
    else if (chunk.length) queue.push(chunk);
  });

  type Pending = { path: string; bytes: Uint8Array; offset: number; input: ZipPassThrough };
  let pending: Pending | null = null;
  let stage = 0;
  let objectIndex = 0;
  let ended = false;

  const enqueueEntry = (path: string, bytes: Uint8Array) => {
    const input = new ZipPassThrough(path);
    zip.add(input);
    pending = { path, bytes, offset: 0, input };
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (!queue.length && !ended) {
          if (zipError) throw zipError;
          if (pending) {
            const current: Pending = pending;
            const end = Math.min(current.bytes.length, current.offset + 64 * 1024);
            const final = end === current.bytes.length;
            current.input.push(current.bytes.subarray(current.offset, end), final);
            current.offset = end;
            if (final) pending = null;
          } else if (stage === 0) {
            stage++;
            enqueueEntry('library.sql', sqlBytes);
          } else if (stage === 1) {
            stage++;
            enqueueEntry('README.txt', readmeBytes);
          } else if (objectIndex < objects.length) {
            const info = objects[objectIndex++];
            const object = await env.MEDIA.get(info.key, { onlyIf: { etagMatches: info.etag } });
            if (!object || !('arrayBuffer' in object)) {
              throw new Error(`备份期间对象发生变化: ${info.key}`);
            }
            const bytes = new Uint8Array(await object.arrayBuffer());
            if (bytes.length !== info.size) {
              throw new Error(`备份期间对象大小变化: ${info.key}`);
            }
            const archivePath = `media/${info.key}`;
            manifest.push({
              path: archivePath,
              size: bytes.length,
              sha256: await sha256Hex(bytes),
            });
            enqueueEntry(archivePath, bytes);
          } else if (stage === 2) {
            stage++;
            enqueueEntry(
              'manifest.json',
              encoder.encode(
                JSON.stringify(
                  { version: 'cloudflare-1', createdAt: new Date().toISOString(), files: manifest },
                  null,
                  2,
                ),
              ),
            );
          } else {
            zip.end();
            ended = true;
          }
        }
        if (zipError) throw zipError;
        if (queue.length) controller.enqueue(queue.shift()!);
        else if (ended) controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      queue.length = 0;
      pending = null;
      ended = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="travel-backup-${new Date().toISOString().slice(0, 10)}.zip"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
