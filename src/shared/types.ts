import type {
  SandstormCharmId,
  SandstormClientModeId,
  SandstormEffectiveUnlocked,
  SandstormEquippedCharmId,
  SandstormHonorId,
  SandstormKnifeId,
  SandstormMapId,
  SandstormMutatorId,
  SandstormOnlineModeId,
  SandstormParkourTrack,
  SandstormSkinId,
  SandstormUnlockedItems,
  SandstormWeaponId,
} from './sandstorm-catalog';
import type {
  AvatarPresetId,
  SandstormCareerMapEntry,
  SandstormCareerStats,
  SandstormMedalDef,
  SandstormRangeBest,
  SandstormRankDef,
  SandstormRankProgress,
} from './sandstorm-ranks';

export type {
  AvatarPresetId,
  SandstormCareerMapEntry,
  SandstormCareerStats,
  SandstormCharmId,
  SandstormClientModeId,
  SandstormEffectiveUnlocked,
  SandstormEquippedCharmId,
  SandstormHonorId,
  SandstormKnifeId,
  SandstormMapId,
  SandstormMedalDef,
  SandstormMutatorId,
  SandstormOnlineModeId,
  SandstormParkourTrack,
  SandstormRangeBest,
  SandstormRankDef,
  SandstormRankProgress,
  SandstormSkinId,
  SandstormUnlockedItems,
  SandstormWeaponId,
};

export type ExifSummary = {
  make?: string;
  model?: string;
  lens?: string;
  focalLength?: string;
  aperture?: string;
  shutter?: string;
  iso?: number;
};

export type Media = {
  hash?: string;
  id: string;
  name: string;
  url: string;
  thumbnail: string;
  preview: string;
  posterUrl?: string;
  width: number;
  height: number;
  kind: 'image' | 'video' | 'file';
  mime: string;
  size: number;
  takenAt: string | null;
  lat: number | null;
  lng: number | null;
  confirmed: boolean;
  caption: string;
  exif?: ExifSummary;
};

export type Stop = {
  id: string;
  name: string;
  region: string;
  lat: number;
  lng: number;
  date: string;
  note: string;
  mediaIds: string[];
};

export type Journey = {
  id: string;
  title: string;
  subtitle: string;
  startDate: string;
  endDate: string;
  visibility: 'private' | 'public';
  coverId: string | null;
  stops: Stop[];
  createdAt: string;
  sortOrder?: number;
  shareToken?: string | null;
};

export type HomeShowcaseFrame = {
  id: string;
  src: string;
  alt: string;
  place: string;
  coords: string;
  caption: string;
  mediaId?: string | null;
  width?: number;
  height?: number;
};

export type SiteSettings = {
  title: string;
  tagline: string;
  christmasEnabled?: boolean;
  homeShowcase?: HomeShowcaseFrame[];
};

export type ProjectLink = {
  label: string;
  href: string;
  kind: 'download' | 'external' | 'vault' | 'demo';
  vaultCode?: string;
  note?: string;
};

export type ProjectMetric = {
  label: string;
  value: string;
};

export type ProjectItem = {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  summary: string;
  category: string;
  version: string;
  status: 'published' | 'draft';
  stack: string[];
  highlights: string[];
  metrics: ProjectMetric[];
  links: ProjectLink[];
  requirements?: string;
  coverUrl?: string | null;
  sortOrder: number;
  updatedAt: string;
};

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  title: 'Secret',
  tagline: '把走过的山海，和看过的夜空收进一册。',
};

export type Library = {
  journeys: Journey[];
  media: Media[];
  settings?: SiteSettings;
  access?: {
    protected: boolean;
    role: 'owner' | 'visitor';
  };
};

// Security types
export type AddressSource = 'loopback' | 'signed-proxy';

export type DeviceInfo = {
  browser: string;
  os: string;
  type: 'desktop' | 'mobile' | 'tablet' | 'script' | 'unknown';
  userAgent: string;
  language: string;
};

export type RequestIspGroup =
  | 'telecom'
  | 'unicom'
  | 'mobile'
  | 'cernet'
  | 'other_cn'
  | 'overseas'
  | 'local';

export type RequestGeoInfo = {
  country: string | null;
  region: string | null;
  city: string | null;
  district?: string | null;
  colo: string | null;
  asn: number | null;
  asOrganization: string | null;
  ispDetail?: string | null;
  httpProtocol: string | null;
  tlsVersion: string | null;
  clientTcpRttMs: number | null;
  isMainlandChina: boolean;
  ispGroup: RequestIspGroup;
  geoSource?: 'vore' | 'ipwhois' | 'cloudflare';
  edgeRegion?: string | null;
  edgeCity?: string | null;
  ipVersion?: 'ipv4' | 'ipv6';
  latitude?: number | null;
  longitude?: number | null;
};

export type ClientInfo = {
  timezone: string;
  language: string;
  viewport: { width: number; height: number };
  screen: { width: number; height: number };
  chapter: string;
  ttfbMs?: number | null;
};

export type SecurityEvent = {
  id: string;
  at: string;
  visitorId: string;
  sessionId: string | null;
  address: string;
  addressSource: AddressSource;
  forwardedClaim: string;
  method: string;
  path: string;
  status: number;
  kind: 'access' | 'auth' | 'blocked' | 'policy' | 'visit';
  reasons: string[];
  referrer: string;
  device: DeviceInfo;
  geo?: RequestGeoInfo | null;
  pagePath?: string;
};

export type VisitorSummary = {
  id: string;
  firstSeen: string;
  lastSeen: string;
  address: string;
  addressSource: AddressSource;
  device: DeviceInfo;
  requests: number;
  denied: number;
  reasons: string[];
  blocked: boolean;
  authenticated: boolean;
  clientInfo: ClientInfo | null;
  geo?: RequestGeoInfo | null;
};

export type VisitorDetail = {
  visitor: VisitorSummary;
  events: SecurityEvent[];
  addresses: string[];
  browserChanges: number;
};

export type AdminSession = {
  id: string;
  createdAt: string;
  lastSeen: string;
  expiresAt: string;
  address: string;
  device: DeviceInfo;
  current: boolean;
};

export type SecurityBlock = {
  id: string;
  type: 'visitor' | 'ip';
  value: string;
  reason: string;
  createdAt: string;
};

export type SecurityPolicy = {
  recordingEnabled: boolean;
  retentionDays: 7 | 30 | 90;
  requestsPerMinute: number;
  allowVisitorMessages: boolean;
};

export type AuthStatus = {
  configured: boolean;
  authenticated: boolean;
  csrfToken: string | null;
  sessionId: string | null;
  user?: AccountSessionUser | null;
  isAdmin?: boolean;
  hasLegacyPassword?: boolean;
};

export type SecurityHealthSummary = {
  setupTokenBound: boolean;
  cfZoneConfigured: boolean;
  httpsEnforced: boolean;
  activeSessions: number;
};

export type SecuritySnapshot = {
  auth: AuthStatus;
  policy: SecurityPolicy;
  visitors: VisitorSummary[];
  events: SecurityEvent[];
  eventsTotal?: number;
  eventsLimit?: number;
  eventsOffset?: number;
  sessions: AdminSession[];
  blocks: SecurityBlock[];
  totals: { requests: number; visitors: number; denied: number; failedLogins: number };
  sourceMode: 'loopback' | 'signed-proxy';
  proxyConfigured: boolean;
  securityHealth?: SecurityHealthSummary;
};

export type AdminMaintenanceCleanupResult = {
  expiredTickets: number;
  abandonedUploads: number;
  orphanR2Objects: number;
  expiredClipboards: number;
  reconciledStorageBytes: number;
  hasMoreOrphans: boolean;
};

export type AdminClipboardSummary = {
  code: string;
  byteSize: number;
  burnAfterRead: boolean;
  views: number;
  maxViews: number;
  expiresAt: string;
  createdAt: string;
};

export type NetworkLookup = {
  address: string;
  checkedAt: string;
  addressClass: string;
  publicAddress: boolean;
  network: {
    name: string;
    handle: string;
    country: string;
    start: string;
    end: string;
    organization: string;
    registry: string;
  } | null;
  route: { prefix: string; asns: { number: number; name: string }[]; announced: boolean | null } | null;
  reverseDns: string[];
  sources: { name: string; url: string; status: 'ok' | 'unavailable' | 'not-applicable'; detail: string }[];
  limitations: string[];
};

// Vault types
export type VaultVisibility = 'private' | 'shared';

export type VaultFileRecord = {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  r2Key: string;
  chunkCount: number;
  visibility: VaultVisibility;
  createdAt: string;
  ownerUserId?: string;
  ownerUsername?: string;
  ownerDisplayName?: string;
  storageBackend?: 'r2' | 'gdrive';
  gdriveFileId?: string;
  gdriveFolderId?: string;
  activeShareCount?: number;
};

export type VaultUploadSession = {
  id: string;
  fileId: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  totalChunks: number;
  receivedChunks: number[];
  state: 'uploading' | 'completed' | 'aborted';
  createdAt: string;
  updatedAt: string;
};

export type VaultShareSummary = {
  id: string;
  fileId: string;
  fileName: string;
  fileSize: number;
  fileMime: string;
  note: string;
  maxDownloads: number;
  downloads: number;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | null;
  ownerUserId?: string;
  ownerUsername?: string;
  ownerDisplayName?: string;
  storageBackend?: 'r2' | 'gdrive';
  notifyOnRedeem?: boolean;
};

export type VaultRedeemResult = {
  ticketId: string;
  downloadUrl: string;
  fileName: string;
  fileSize: number;
  fileMime: string;
  note: string;
  remainingDownloads: number;
  expiresAt: string;
};

// Admin & Usage types
export type TrashKind = 'journey' | 'media' | 'vault_file';

export type TrashItem = {
  key: string;
  kind: TrashKind;
  id: string;
  label: string;
  removedAt: string;
  record: Journey | Media | VaultFileRecord;
};

export type AdminSnapshot = {
  library: Library;
  settings: SiteSettings;
  trash: TrashItem[];
  vaultFiles: VaultFileRecord[];
  projects: ProjectItem[];
  storage: {
    dataDirectory: string;
    databaseBytes: number;
    originalBytes: number;
    vaultBytes: number;
  };
  limits: {
    maxFileBytes: number;
    maxBatchBytes: number;
    maxChunkBytes: number;
  };
};

export type UsageLimitsSummary = {
  limits: {
    uploadBytes: number;
    classA: number;
    classB: number;
    apiRequests: number;
  };
  month: string;
  counters: Array<{ key: string; value: number }>;
};

// Cross-Device Clipboard Drops (Phase 2 Mercury Toolkit)
export type ClipboardCreateRequest = {
  content: string;
  burnAfterRead?: boolean;
  maxViews?: number;
  expiresInSeconds?: number;
};

export type ClipboardCreateResponse = {
  code: string;
  destroyToken: string;
  expiresAt: string;
  burnAfterRead: boolean;
  maxViews: number;
  sizeBytes: number;
};

export type ClipboardClaimResponse = {
  code: string;
  content: string;
  burnAfterRead: boolean;
  remainingViews: number;
  expiresAt: string;
  createdAt: string;
  burned: boolean;
};

// Mars Arcade Leaderboard (Phase 3 + Minesweeper difficulty split)
export type ArcadeGameId =
  | 'dino'
  | 'snake'
  | 'tetris'
  | '2048'
  | 'minesweeper'
  | 'minesweeper-beginner'
  | 'minesweeper-intermediate'
  | 'minesweeper-expert'
  | 'breakout';

export type ArcadeScoreEntry = {
  id: string;
  gameId: ArcadeGameId;
  playerName: string;
  score: number;
  durationMs: number;
  meta: Record<string, string | number | boolean>;
  createdAt: string;
  visitorPrefix?: string;
  userId?: string;
  verified?: boolean;
};

export type ArcadeLeaderboardResponse = {
  gameId: ArcadeGameId;
  sortDirection: 'desc' | 'asc';
  entries: ArcadeScoreEntry[];
};

export type ArcadeSubmitResponse = {
  entry: ArcadeScoreEntry;
  rank: number;
  madeTop10: boolean;
  leaderboard: ArcadeScoreEntry[];
};

export type ArcadeAdminScoresResponse = {
  entries: ArcadeScoreEntry[];
  counts: Record<ArcadeGameId, number>;
};

// Mars 3D Tactical Shooter · SANDSTORM (Phase 4 & v5.0)
export type ArenaMapId = SandstormMapId;
export type ArenaGameMode = SandstormOnlineModeId;
export type ArenaBotDifficulty = 'rookie' | 'veteran' | 'commander';
export type ArenaTeam = 'red' | 'blue';
export type ArenaWeaponId = 'rifle' | 'sniper' | 'pistol' | 'knife';
export type ArenaPrimaryWeaponId = 'rifle' | 'sniper';
export type ArenaPhase = 'lobby' | 'freeze' | 'live' | 'round_over' | 'match_over';
export type ArenaRegionHint = 'apac' | 'apac-ne' | 'apac-se' | 'wnam' | 'enam' | 'weur';

export type ArenaIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

export type ArenaIceConfigResponse = {
  iceServers: ArenaIceServer[];
  turnEnabled: boolean;
  ttlSeconds: number;
};

export type ArenaLobbySummary = {
  code: string;
  name: string;
  hostName: string;
  mode: ArenaGameMode;
  mapId: ArenaMapId;
  isPublic: boolean;
  phase: ArenaPhase;
  humanCount: number;
  maxHumans: number;
  botCount: number;
  botDifficulty: ArenaBotDifficulty;
  roundsToWin: number;
  targetKills: number;
  scoreRed: number;
  scoreBlue: number;
  mutators?: SandstormMutatorId[];
  hasPassword?: boolean;
  locked?: boolean;
  region?: ArenaRegionHint;
  ctSize?: number;
  tSize?: number;
  allVsAi?: boolean;
  startMoney?: number;
  halftimeSwap?: boolean;
  tacticalTimeout?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ArenaCreateRoomRequest = {
  name?: string;
  hostName?: string;
  mode?: ArenaGameMode;
  mapId?: ArenaMapId;
  mutators?: SandstormMutatorId[];
  isPublic?: boolean;
  maxHumans?: number;
  botCount?: number;
  botDifficulty?: ArenaBotDifficulty;
  roundsToWin?: number;
  targetKills?: number;
  region?: ArenaRegionHint;
  password?: string;
  locked?: boolean;
  ctSize?: number;
  tSize?: number;
  allVsAi?: boolean;
  startMoney?: number;
  halftimeSwap?: boolean;
  tacticalTimeout?: boolean;
};

export type ArenaCreateRoomResponse = {
  code: string;
  room: ArenaLobbySummary;
  wsPath: string;
};

export type ArenaRoomsListResponse = {
  rooms: ArenaLobbySummary[];
  totalPublic: number;
};

export type ArenaQuickJoinResponse = {
  room: ArenaLobbySummary | null;
};

export type ArenaPingResponse = {
  ok: true;
  ts: number;
  colo: string;
};

export type ArenaFriendActiveRoom = {
  userId: string;
  username: string;
  displayName: string;
  avatarPreset: string;
  roomCode: string;
  roomName: string;
  hostName: string;
  isHost: boolean;
  mode: ArenaGameMode;
  mapId: ArenaMapId;
  phase: ArenaPhase;
  humanCount: number;
  maxHumans: number;
  hasPassword: boolean;
  locked: boolean;
  region: ArenaRegionHint;
  isPublic: boolean;
  updatedAt: string;
};

export type ArenaFriendsActiveResponse = {
  friends: ArenaFriendActiveRoom[];
};

export type ArenaMatchPlayerStat = {
  id: string;
  name: string;
  team: ArenaTeam;
  isBot: boolean;
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  damage: number;
  score: number;
  mvps?: number;
  userId?: string;
  rankId?: string;
  verified?: boolean;
};

export type ArenaMatchRecord = {
  id: string;
  roomCode: string;
  source: 'online' | 'solo';
  mode: ArenaGameMode;
  mapId: ArenaMapId;
  winnerTeam: ArenaTeam | 'draw';
  scoreRed: number;
  scoreBlue: number;
  mvpName: string;
  mvpActorId?: string | null;
  mvpUserId?: string | null;
  mvpKills: number;
  mvpDeaths: number;
  mvpHeadshots: number;
  durationMs: number;
  playerCount: number;
  botCount: number;
  players: ArenaMatchPlayerStat[];
  createdAt: string;
  visitorPrefix?: string;
};

export type ArenaSubmitMatchRequest = {
  roomCode?: string;
  source?: 'online' | 'solo';
  archiveToken?: string;
  mode: ArenaGameMode;
  mapId?: ArenaMapId;
  winnerTeam: ArenaTeam | 'draw';
  scoreRed: number;
  scoreBlue: number;
  mvpName: string;
  mvpActorId?: string | null;
  mvpUserId?: string | null;
  mvpKills: number;
  mvpDeaths: number;
  mvpHeadshots: number;
  durationMs: number;
  playerCount: number;
  botCount: number;
  players: ArenaMatchPlayerStat[];
};

export type ArenaMatchesResponse = {
  matches: ArenaMatchRecord[];
};

export type ArenaAdminSnapshotResponse = {
  lobbies: ArenaLobbySummary[];
  matches: ArenaMatchRecord[];
  counts: {
    activeLobbies: number;
    publicLobbies: number;
    activeHumans: number;
    archivedMatches: number;
  };
};

// User Accounts, Passkeys, Anti-Abuse, Cloud Sandstorm & Community Types
export type AccountRole = 'user' | 'admin';
export type AccountStatus = 'active' | 'banned';

export type AccountSessionUser = {
  id: string;
  username: string;
  displayName: string;
  avatarPreset: AvatarPresetId;
  bio: string;
  role: AccountRole;
  status: AccountStatus;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SandstormProfile = {
  userId: string;
  settings: Record<string, unknown>;
  careerTotal: SandstormCareerStats;
  careerOnline: SandstormCareerStats;
  onlineMatches: number;
  onlineWins: number;
  onlineKills: number;
  onlineDeaths: number;
  onlineHeadshots: number;
  onlineMvps: number;
  onlineRating: number;
  totalMatches: number;
  totalWins: number;
  totalKills: number;
  totalDeaths: number;
  totalHeadshots: number;
  totalMvps: number;
  totalXp: number;
  rank: SandstormRankProgress;
  medals: string[];
  unlockedItems?: SandstormUnlockedItems;
  effectiveUnlocked?: SandstormEffectiveUnlocked;
  parkourBestMs?: number;
  isAdmin?: boolean;
  updatedAt: string;
};

export type SandstormProfileResponse = {
  profile: SandstormProfile;
  isAdmin: boolean;
  effectiveUnlocked: SandstormEffectiveUnlocked;
};

export type AccountMeResponse = {
  authenticated: boolean;
  isAdmin: boolean;
  hasLegacyPassword: boolean;
  csrfToken: string | null;
  user: AccountSessionUser | null;
  sandstormProfile: SandstormProfile | null;
};

export type RegistrationMode = 'open' | 'invite_only' | 'closed';

export type RegistrationPolicy = {
  mode: RegistrationMode;
  dailyCap: number;
  powBits: number;
  maxPerIp24h: number;
  maxPerSubnet24h: number;
  maxPerVisitor24h: number;
  minFormMs: number;
};

export type AccountRegisterChallengeResponse = {
  mode: RegistrationMode;
  dailyRemaining: number;
  challengeId: string;
  nonce: string;
  difficulty: number;
  turnstileSiteKey: string | null;
};

export type AccountRegisterRequest = {
  username: string;
  displayName?: string;
  avatarPreset?: AvatarPresetId;
  password: string;
  challengeId: string;
  powSolution: string;
  inviteCode?: string;
  turnstileToken?: string;
  website?: string;
};

export type AccountRegisterResponse = {
  user: AccountSessionUser;
  csrfToken: string;
  recoveryCodes: string[];
  sandstormProfile: SandstormProfile;
};

export type AccountLoginRequest = {
  username: string;
  password: string;
};

export type AccountLoginResponse = {
  user: AccountSessionUser;
  csrfToken: string;
  sandstormProfile: SandstormProfile | null;
};

export type AccountRecoverRequest = {
  username: string;
  recoveryCode: string;
  newPassword: string;
};

export type AccountRecoverResponse = {
  user: AccountSessionUser;
  csrfToken: string;
  remainingRecoveryCodes: number;
};

export type AccountProfileUpdateRequest = {
  displayName?: string;
  avatarPreset?: AvatarPresetId;
  bio?: string;
};

export type AccountPasswordChangeRequest = {
  oldPassword: string;
  newPassword: string;
};

export type AccountRecoveryCodesResponse = {
  recoveryCodes: string[];
};

export type UserSessionSummary = {
  id: string;
  authMethod: string;
  address: string;
  device: DeviceInfo;
  createdAt: string;
  lastSeen: string;
  expiresAt: string;
  current: boolean;
};

export type UserSessionsResponse = {
  sessions: UserSessionSummary[];
};

export type UserPasskeySummary = {
  id: string;
  name: string;
  deviceType: string;
  backedUp: boolean;
  aaguid: string;
  transports: string[];
  registeredAt: string;
  lastUsedAt: string | null;
};

export type UserPasskeysResponse = {
  passkeys: UserPasskeySummary[];
};

export type SandstormLeaderboardEntry = {
  userId: string;
  username: string;
  displayName: string;
  avatarPreset: AvatarPresetId;
  onlineRating: number;
  onlineMatches: number;
  onlineWins: number;
  onlineKills: number;
  onlineDeaths: number;
  onlineHeadshots: number;
  onlineMvps: number;
  totalMatches: number;
  totalWins: number;
  totalKills: number;
  totalDeaths: number;
  totalHeadshots: number;
  totalMvps: number;
  totalXp: number;
  rank: SandstormRankDef;
  medalsCount: number;
  parkourBestMs?: number;
};

export type SandstormLeaderboardResponse = {
  board: 'online' | 'total';
  entries: SandstormLeaderboardEntry[];
};

export type SandstormSyncRequest = {
  settings?: Record<string, unknown>;
  careerDelta?: Partial<SandstormCareerStats>;
  rangeBest?: Partial<SandstormRangeBest>;
};

export type SandstormSyncResponse = {
  profile: SandstormProfile;
  newlyEarnedMedals: string[];
  isAdmin?: boolean;
  effectiveUnlocked?: SandstormEffectiveUnlocked;
};

export type SandstormParkourScoreEntry = {
  id: string;
  userId: string;
  username: string;
  displayName?: string;
  mapId: ArenaMapId;
  track: SandstormParkourTrack;
  timeMs: number;
  checkpointsUsed: number;
  peakSpeed: number;
  createdAt: string;
};

export type SandstormParkourLeaderboardResponse = {
  mapId: ArenaMapId;
  track: SandstormParkourTrack;
  entries: SandstormParkourScoreEntry[];
};

export type SandstormParkourSubmitRequest = {
  mapId?: ArenaMapId;
  track?: SandstormParkourTrack;
  timeMs: number;
  checkpointsUsed?: number;
  peakSpeed?: number;
};

export type SandstormParkourSubmitResponse = {
  entry: SandstormParkourScoreEntry;
  improved: boolean;
  personalBestMs: number;
  rank: number;
};

export type AdminSandstormUserItem = {
  userId: string;
  username: string;
  displayName: string;
  avatarPreset: AvatarPresetId;
  role: AccountRole;
  status: AccountStatus;
  totalXp: number;
  rank: SandstormRankDef;
  totalKills: number;
  totalMatches: number;
  onlineRating: number;
  parkourBestMs: number;
  unlockedItems: SandstormUnlockedItems;
  effectiveUnlocked: SandstormEffectiveUnlocked;
  updatedAt: string | null;
};

export type AdminSandstormUsersResponse = {
  users: AdminSandstormUserItem[];
  total: number;
};

export type AdminSandstormGrantRequest = {
  userId: string;
  action: 'grant' | 'revoke' | 'grant_all' | 'revoke_all';
  skins?: string[];
  charms?: string[];
  honors?: string[];
};

export type AdminSandstormGrantResponse = {
  ok: true;
  userId: string;
  unlockedItems: SandstormUnlockedItems;
  effectiveUnlocked: SandstormEffectiveUnlocked;
};

export type AdminSandstormParkourListResponse = {
  entries: SandstormParkourScoreEntry[];
  total: number;
};

export type AdminSandstormRoomCloseResponse = {
  ok: true;
  code: string;
};

export type SandstormMatchParticipantRecord = {
  matchId: string;
  roomCode: string;
  source: 'online' | 'solo';
  mode: ArenaGameMode;
  mapId: ArenaMapId;
  winnerTeam: ArenaTeam | 'draw';
  scoreRed: number;
  scoreBlue: number;
  won: boolean;
  kills: number;
  deaths: number;
  headshots: number;
  isMvp: boolean;
  createdAt: string;
};

export type SandstormMatchHistoryResponse = {
  matches: SandstormMatchParticipantRecord[];
};

export type ArcadeUserBestEntry = {
  gameId: ArcadeGameId;
  bestScore: number;
  durationMs: number;
  updatedAt: string;
};

export type ArcadeUserBestsResponse = {
  bests: Partial<Record<ArcadeGameId, ArcadeUserBestEntry>>;
};

export type UserBookmarkKind = 'journey' | 'media';

export type UserBookmarkItem = {
  kind: UserBookmarkKind;
  targetId: string;
  createdAt: string;
};

export type UserBookmarksResponse = {
  bookmarks: UserBookmarkItem[];
};

export type UserSkySpot = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  yaw: number;
  pitch: number;
  fov: number;
  note: string;
  createdAt: string;
};

export type UserSkySpotCreateRequest = {
  name: string;
  lat: number;
  lng: number;
  yaw?: number;
  pitch?: number;
  fov?: number;
  note?: string;
};

export type UserSkySpotsResponse = {
  spots: UserSkySpot[];
};

export type UserPreferencesPayload = {
  theme?: 'system' | 'light' | 'dark';
  ambience?: Record<string, unknown>;
  [key: string]: unknown;
};

export type UserPreferencesResponse = {
  prefs: UserPreferencesPayload;
  updatedAt: string;
};

export type JourneyCommentItem = {
  id: string;
  journeyId: string;
  userId: string;
  username: string;
  displayName: string;
  avatarPreset: AvatarPresetId;
  content: string;
  status: 'visible' | 'hidden';
  createdAt: string;
};

export type JourneyCommentCreateRequest = {
  content: string;
};

export type JourneyCommentsResponse = {
  comments: JourneyCommentItem[];
};

export type RegistrationInvite = {
  code: string;
  note: string;
  createdBy: string;
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

export type AdminInviteCreateRequest = {
  code?: string;
  note?: string;
  maxUses?: number;
  expiresInDays?: number | null;
};

export type AdminUserSummary = AccountSessionUser & {
  banReason: string;
  registeredIp: string;
  inviteCodeUsed: string;
  passkeyCount: number;
  sessionCount: number;
  onlineRating: number;
  totalXp: number;
};

export type AdminUsersListResponse = {
  users: AdminUserSummary[];
  total: number;
  policy: RegistrationPolicy;
  invites: RegistrationInvite[];
};

export type AdminUserDetailResponse = {
  user: AdminUserSummary;
  sessions: UserSessionSummary[];
  passkeys: UserPasskeySummary[];
  sandstormProfile: SandstormProfile | null;
};

export type AdminUserPatchRequest = {
  status?: AccountStatus;
  banReason?: string;
  role?: AccountRole;
  displayName?: string;
};
