/**
 * Frozen V5.2–V7.0 Dual-Agent Shared Contracts
 * ---------------------------------------------------------------------------
 * Single source of truth for DTOs, API payloads, and Track B exported React
 * component / browser global contracts. Neither Track A nor Track B should
 * break existing exported signatures in this file during parallel execution.
 */

// ============================================================================
// V5.2 — Field Shoot Planner, Local Batch Tools & Curated Gallery Selection
// ============================================================================

export type SensorFormatId = 'ff' | 'apsc' | 'm43' | 'mf4433' | 'phone1';

export type ShootTargetId = 'milky_way' | 'star_trails' | 'moonrise' | 'blue_hour' | 'custom_az';

export type WindowBlockReason =
  | 'TWILIGHT_NO_DARK'
  | 'MOON_GLARE'
  | 'TERRAIN_BLOCKED'
  | 'TARGET_BELOW_HORIZON';

/** 16 sectors × 22.5° starting at North (0°), values in [0, 90] degrees elevation */
export type TerrainSectorMask = number[];

export interface ShootPlanConfig {
  sensor: SensorFormatId;
  focalLengthMm: number;
  aperture: number;
  iso: number;
  ndStops: number;
  focusDistanceM: number;
  target: ShootTargetId;
  customAzimuthDeg?: number;
  customMinAltDeg?: number;
  pixelPitchUm?: number;
  starTrailMinutes?: number;
  shareHideExactCoords?: boolean;
}

export interface ShootOpticsSummary {
  sensorLabel: string;
  cropFactor: number;
  equivFocalMm: number;
  hfovDeg: number;
  vfovDeg: number;
  dfovDeg: number;
  hyperfocalM: number;
  dofNearM: number;
  dofFarM: number | null;
  rule500Sec: number;
  npfSec: number;
  ndFactor: number;
  ndAdjustedSec: number;
  starTrailFrames: number;
  starTrailFrameSec: number;
}

export interface ShootWindowSlot {
  startIso: string;
  endIso: string;
  startLocalLabel: string;
  endLocalLabel: string;
  crossesMidnight: boolean;
  durationMinutes: number;
  peakIso: string;
  peakLocalLabel: string;
  peakTargetAltDeg: number;
  peakTargetAzDeg: number;
  moonIlluminationPct: number;
  moonMaxAltDeg: number;
  score: number;
  rating: '极佳窗口' | '良好窗口' | '勉强可用';
  explanation: string;
}

export interface ShootPlanReport {
  planDate: string;
  nextDate: string;
  tzOffsetMin: number;
  lat: number;
  lng: number;
  optics: ShootOpticsSummary;
  sunsetIso: string | null;
  astroDuskIso: string | null;
  astroDawnIso: string | null;
  sunriseIso: string | null;
  moonIlluminationPct: number;
  moonPhaseName: string;
  windows: ShootWindowSlot[];
  blockReasons: WindowBlockReason[];
  reasonSummary: string;
}

export interface ShootPlanRecord {
  id: string;
  userId: string;
  journeyId: string;
  stopId: string;
  title: string;
  placeName: string;
  lat: number;
  lng: number;
  tzOffsetMin: number;
  planDate: string;
  config: ShootPlanConfig;
  terrainMask: TerrainSectorMask;
  actualTakenAt: string | null;
  deviationNote: string;
  linkedMediaIds: string[];
  visibility: 'private' | 'shared_card';
  createdAt: string;
  updatedAt: string;
}

export interface SkyObservationLogRecord {
  id: string;
  userId: string;
  planId: string;
  skySpotId: string;
  observedAt: string;
  lat: number;
  lng: number;
  yaw: number;
  pitch: number;
  fov: number;
  targetName: string;
  seeingRating: number;
  note: string;
  linkedMediaIds: string[];
  createdAt: string;
}

export type SelectionPickStatus = 'pick' | 'maybe';

export interface SelectionAlbumSummary {
  id: string;
  ownerUserId: string;
  title: string;
  note: string;
  mediaIds: string[];
  maxPicks: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
  pickCount?: number;
  guestCount?: number;
}

export interface SelectionAlbumMediaItem {
  id: string;
  name: string;
  thumbnail: string;
  preview: string;
  width: number;
  height: number;
  takenAt: string | null;
  caption: string;
  exif?: {
    make?: string;
    model?: string;
    lens?: string;
    focalLength?: string;
    aperture?: string;
    shutter?: string;
    iso?: number;
  };
}

export interface SelectionPickItem {
  mediaId: string;
  status: SelectionPickStatus;
  note: string;
  guestName: string;
  submittedAt: string | null;
  updatedAt: string;
}

export interface SelectionAlbumPublicResponse {
  album: {
    id: string;
    title: string;
    note: string;
    maxPicks: number;
    expiresAt: string;
  };
  media: SelectionAlbumMediaItem[];
  myPicks: SelectionPickItem[];
  guestSessionId: string;
}

export interface PhotoSimilarityGroup {
  groupId: string;
  representativeIndex: number;
  memberIndices: number[];
  maxHammingDistance: number;
  reason: string;
}

export interface BeforeAfterCompareProps {
  beforeUrl: string;
  afterUrl: string;
  beforeLabel?: string;
  afterLabel?: string;
  aspectRatio?: string;
  className?: string;
}

// ============================================================================
// V5.3 — Quota Isolation, Multi-User Ownership, Social, Inbox & WebRTC P2P
// ============================================================================

export interface QuotaPoolStatus {
  global: {
    uploadBytesUsed: number;
    uploadBytesLimit: number;
    classAUsed: number;
    classALimit: number;
    classBUsed: number;
    classBLimit: number;
    apiUsed: number;
    apiLimit: number;
  };
  memberSharedPool: {
    uploadBytesUsed: number;
    uploadBytesLimit: number;
    classAUsed: number;
    classALimit: number;
    classBUsed: number;
    classBLimit: number;
    apiUsed: number;
    apiLimit: number;
  };
  ownerReservedMin: {
    uploadBytes: number;
    classA: number;
    classB: number;
    api: number;
  };
  selfQuota?: {
    userId: string;
    netStorageUsed: number;
    maxNetBytes: number;
    monthlyUploadUsed: number;
    maxMonthlyUploadBytes: number;
    monthlyApiUsed: number;
    maxMonthlyApi: number;
  };
}

export interface UserQuotaOverride {
  userId: string;
  maxNetBytes: number;
  maxMonthlyUploadBytes: number;
  maxMonthlyApi: number;
  updatedAt: string;
}

export type ResourceKind = 'journey' | 'selection_album';
export type ResourceMemberRole = 'collaborator' | 'viewer';

export interface ResourceMemberRecord {
  id: string;
  resourceKind: ResourceKind;
  resourceId: string;
  userId: string;
  username: string;
  displayName: string;
  avatarPreset: string;
  role: ResourceMemberRole;
  invitedBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type RelationshipStatus = 'pending' | 'accepted' | 'declined' | 'blocked';

export interface FriendRecord {
  peerUserId: string;
  username: string;
  displayName: string;
  avatarPreset: string;
  status: RelationshipStatus;
  direction: 'incoming' | 'outgoing';
  blockedBySelf: boolean;
  createdAt: string;
  updatedAt: string;
}

export type NotificationKind =
  | 'selection_submitted'
  | 'journey_invite'
  | 'friend_request'
  | 'inbox_submission'
  | 'planet_note'
  | 'game_invite'
  | 'achievement'
  | 'vault_upload'
  | 'vault_share_redeemed';

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  dedupeKey: string;
  actorUserId: string;
  actorName: string;
  targetKind: string;
  targetId: string;
  title: string;
  body: string;
  readAt: string | null;
  muted: boolean;
  createdAt: string;
}

export type AchievementId =
  | 'first_field_plan'
  | 'first_journey_archived'
  | 'first_sky_log'
  | 'first_selection_completed'
  | 'first_collab_trip'
  | 'first_friend_connected'
  | 'first_parkour_clear'
  | 'first_weekly_run';

export interface AchievementDef {
  id: AchievementId;
  title: string;
  description: string;
  category: 'field' | 'atlas' | 'social' | 'arena';
  badgeTone: string;
}

export interface UserAchievementItem {
  achievementId: AchievementId;
  sourceEventId: string;
  unlockedAt: string;
}

export interface InboxInviteRecord {
  id: string;
  ownerUserId: string;
  targetUserId: string;
  title: string;
  maxFiles: number;
  maxBytes: number;
  usedFiles: number;
  usedBytes: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface InboxSubmissionRecord {
  id: string;
  inviteId: string;
  submitterUserId: string;
  submitterLabel: string;
  fileName: string;
  mime: string;
  byteSize: number;
  sha256: string;
  state: 'pending' | 'accepted' | 'rejected';
  reviewedAt: string | null;
  createdAt: string;
}

export interface P2PSignalRoomState {
  code: string;
  role: 'sender' | 'receiver';
  offer: string | null;
  answer: string | null;
  candidatesA: string[];
  candidatesB: string[];
  expiresAt: number;
}

export interface FriendsPanelProps {
  currentUserId?: string;
  onNavigateProfile?: (slugOrUsername: string) => void;
}

export interface NotificationDrawerProps {
  open: boolean;
  onClose: () => void;
  onUnreadCountChange?: (count: number) => void;
  onNavigateTarget?: (href: string) => void;
}

export interface AchievementsGridProps {
  unlocked: UserAchievementItem[];
  compact?: boolean;
}

export interface InboxSubmitPageProps {
  token: string;
}

export interface P2PTransferPanelProps {
  currentUserId?: string;
  onSwitchToVault?: () => void;
}

// ============================================================================
// V6.0 — My Universe (Procedural 3D Planet, Exhibits & Time Capsules)
// ============================================================================

export type UniverseVisibility = 'private' | 'friends' | 'public';

export interface PlanetThemeConfig {
  baseColor: string;
  oceanColor: string;
  atmosphereColor: string;
  oceanRatio: number; // 0..1
  hasRings: boolean;
  ringColor: string;
  ringInner: number;
  ringOuter: number;
  backdrop: 'deep-space' | 'nebula-warm' | 'aurora-cool' | 'monochrome';
  roughness: number;
  axialTiltDeg: number;
}

export interface UserPlanetRecord {
  userId: string;
  slug: string;
  displayName: string;
  avatarPreset: string;
  seed: number;
  theme: PlanetThemeConfig;
  layoutVersion: number;
  bio: string;
  bgmPreset: string;
  visibility: UniverseVisibility;
  anniversaryUnlockedYear: number;
  createdAt: string;
  updatedAt: string;
}

export type PlanetExhibitKind =
  | 'journey'
  | 'media'
  | 'sky_log'
  | 'arcade_honor'
  | 'achievement';

export interface PlanetExhibitRecord {
  id: string;
  userId: string;
  sourceKind: PlanetExhibitKind;
  targetId: string;
  label: string;
  note: string;
  planetLat: number;
  planetLon: number;
  sortOrder: number;
  visibility: UniverseVisibility;
  available: boolean;
  previewUrl?: string | null;
  href?: string | null;
  metaSummary?: string;
  createdAt: string;
}

export type PlanetGuestbookKind = 'footprint' | 'note' | 'stardust';

export interface PlanetGuestbookEntry {
  id: string;
  planetUserId: string;
  authorUserId: string;
  authorName: string;
  authorAvatar: string;
  kind: PlanetGuestbookKind;
  content: string;
  planetLat: number;
  planetLon: number;
  status: 'visible' | 'hidden' | 'deleted';
  createdAt: string;
}

export type TimeCapsuleStatus = 'sealed' | 'opened' | 'revoked';

export interface TimeCapsuleLinkedRef {
  kind: PlanetExhibitKind;
  targetId: string;
  label: string;
  available?: boolean;
  href?: string | null;
}

export interface TimeCapsuleRecord {
  id: string;
  senderUserId: string;
  senderName: string;
  recipientUserId: string;
  recipientName: string;
  planetUserId: string;
  title: string;
  bodyText: string | null; // null while sealed or unauthorized
  linkedRefs: TimeCapsuleLinkedRef[];
  unlockAt: number;
  openedAt: number | null;
  status: TimeCapsuleStatus;
  canOpenNow: boolean;
  createdAt: string;
}

export interface UniverseViewPayload {
  planet: UserPlanetRecord;
  exhibits: PlanetExhibitRecord[];
  guestbook: PlanetGuestbookEntry[];
  capsules: TimeCapsuleRecord[];
  viewerRole: 'owner' | 'friend' | 'visitor';
  previewMode?: 'visitor' | 'friend' | null;
  anniversaryBanner?: {
    years: number;
    message: string;
  } | null;
}

export interface PlanetStage3DProps {
  planet: UserPlanetRecord;
  exhibits: PlanetExhibitRecord[];
  guestbook: PlanetGuestbookEntry[];
  capsules: TimeCapsuleRecord[];
  activeExhibitId?: string | null;
  interactivePinMode?: boolean;
  onSelectExhibit?: (exhibit: PlanetExhibitRecord) => void;
  onSelectCapsule?: (capsule: TimeCapsuleRecord) => void;
  onPlacePin?: (coords: { planetLat: number; planetLon: number }) => void;
  onWebGLUnavailable?: () => void;
}

export interface PlanetFallbackViewProps {
  planet: UserPlanetRecord;
  exhibits: PlanetExhibitRecord[];
  guestbook: PlanetGuestbookEntry[];
  capsules: TimeCapsuleRecord[];
  activeExhibitId?: string | null;
  reason?: 'no-webgl' | 'reduced-motion' | 'manual';
  onSelectExhibit?: (exhibit: PlanetExhibitRecord) => void;
  onSelectCapsule?: (capsule: TimeCapsuleRecord) => void;
}

export interface CapsuleSatelliteModalProps {
  capsule: TimeCapsuleRecord | null;
  open: boolean;
  onClose: () => void;
  onOpenCapsule: (capsuleId: string) => Promise<TimeCapsuleRecord>;
  onNavigateRef?: (href: string) => void;
}

export interface GuestbookStardustBarProps {
  planetSlug: string;
  planetUserId: string;
  entries: PlanetGuestbookEntry[];
  viewerRole: 'owner' | 'friend' | 'visitor';
  canPost: boolean;
  onRefresh: () => void;
}

// ============================================================================
// V6.5 — SANDSTORM Weekly Parkour, Friend Rooms & Diagnostics
// ============================================================================

export interface WeeklyEventRules {
  expectedCheckpoints: number;
  maxPeakSpeed: number;
  gravityScale: number;
  allowBhop: boolean;
  rewardId: string;
  rewardLabel: string;
}

export interface WeeklyEventRecord {
  weekId: string;
  mapId: 'orbital' | 'iwanna';
  mapVersion: string;
  track: 'hardcore' | 'autobhop';
  ruleHash: string;
  title: string;
  rules: WeeklyEventRules;
  startsAt: string;
  endsAt: string;
}

export interface WeeklyRunStartResponse {
  runId: string;
  runToken: string;
  weekId: string;
  mapId: 'orbital' | 'iwanna';
  mapVersion: string;
  track: 'hardcore' | 'autobhop';
  ruleHash: string;
  startedAtMs: number;
  expiresAtMs: number;
}

export interface WeeklyRunSubmitRequest {
  runToken: string;
  reportedTimeMs: number;
  splitsMs: number[];
  checkpointsUsed: number;
  peakSpeed: number;
}

export interface WeeklyScoreRow {
  rank: number;
  userId: string;
  username: string;
  timeMs: number;
  splitsMs: number[];
  checkpointsUsed: number;
  peakSpeed: number;
  updatedAt: string;
}

export interface WeeklyRunSubmitResponse {
  accepted: boolean;
  improved: boolean;
  bestTimeMs: number;
  deltaFromPreviousPbMs: number | null;
  rank: number;
  rewardGranted: boolean;
  rewardId: string | null;
}

export interface ArenaRoomPresetConfig {
  mode: string;
  mapId: string;
  maxHumans: number;
  botCount: number;
  botDifficulty: string;
  roundsToWin: number;
  targetKills: number;
  coopMode: boolean;
  mutators?: string[];
}

export interface ArenaRoomPresetRecord {
  id: string;
  userId: string;
  name: string;
  config: ArenaRoomPresetConfig;
  createdAt: string;
  updatedAt: string;
}

export interface WeeklyChallengeCardProps {
  onLaunchWeekly?: (event: WeeklyEventRecord) => void;
}

export interface FriendRoomPresetsPanelProps {
  onLaunchRoom?: (preset: ArenaRoomPresetRecord) => void;
}

export interface SandstormPerfDiagApi {
  init: (container?: HTMLElement | null) => void;
  recordFrame: (dtMs: number, renderer?: { setPixelRatio?: (dpr: number) => void } | null) => void;
  recordNet: (rttMs: number, packetLossPct: number) => void;
  setVisible: (visible: boolean) => void;
  setDynamicDprEnabled: (enabled: boolean) => void;
  getSnapshot: () => {
    fps: number;
    p95FrameMs: number;
    rttMs: number;
    lossPct: number;
    dprScale: number;
  };
  dispose: () => void;
}

export interface SandstormTouchHudApi {
  init: (callbacks: {
    onMove?: (nx: number, ny: number) => void;
    onLook?: (dx: number, dy: number) => void;
    onAction?: (action: 'fire' | 'ads' | 'jump' | 'reload' | 'crouch', pressed: boolean) => void;
  }) => void;
  setVisible: (visible: boolean) => void;
  isTouchDevice: () => boolean;
  dispose: () => void;
}

// ============================================================================
// V7.0 — Shared Trips, AA Ledger, Passport, Yearbook & 3D Exhibition
// ============================================================================

export type ExpenseCategory = 'transport' | 'lodging' | 'food' | 'ticket' | 'gear' | 'other';
export type ExpenseSplitMode = 'equal' | 'custom' | 'personal';

export interface JourneyExpenseRecord {
  id: string;
  journeyId: string;
  createdBy: string;
  payerUserId: string;
  payerName: string;
  category: ExpenseCategory;
  title: string;
  amountCents: number;
  currency: string;
  splitMode: ExpenseSplitMode;
  splits: Record<string, number>; // userId -> share cents
  isPrivate: boolean;
  spentAt: string;
  note: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseSettlementSummary {
  currency: string;
  sharedTotalCents: number;
  personalTotalCents: number; // visible only for current user
  byCategory: Record<ExpenseCategory, number>;
  balances: Array<{
    userId: string;
    displayName: string;
    paidCents: number;
    owedCents: number;
    netCents: number;
  }>;
  transfers: Array<{
    fromUserId: string;
    fromName: string;
    toUserId: string;
    toName: string;
    amountCents: number;
  }>;
}

export interface JourneyEditConflictRecord {
  id: string;
  journeyId: string;
  entityKind: 'stop' | 'expense';
  entityId: string;
  baseVersion: number;
  localUserId: string;
  localPayload: Record<string, unknown>;
  remotePayload: Record<string, unknown>;
  resolvedAt: string | null;
  createdAt: string;
}

export interface MediaRevisitLinkRecord {
  id: string;
  stopId: string;
  journeyId: string;
  mediaAId: string;
  mediaBId: string;
  ownerUserId: string;
  note: string;
  createdAt: string;
}

export interface TravelPassportSummary {
  totalJourneys: number;
  totalStops: number;
  totalPhotos: number;
  totalTravelDays: number;
  totalDistanceKm: number;
  farthestDistanceKm: number;
  farthestStopName: string | null;
  highestElevationM: number | null; // strictly null when no authentic elevation source exists
  highestElevationStopName: string | null;
  regions: Array<{
    name: string;
    journeyCount: number;
    stopCount: number;
    firstVisited: string;
  }>;
  cityStamps: Array<{
    name: string;
    region: string;
    date: string;
    journeyId: string;
    lat: number;
    lng: number;
  }>;
  revisits: Array<{
    linkId: string;
    stopName: string;
    journeyId: string;
    beforeMediaId: string;
    beforeDate: string | null;
    beforePreview: string;
    afterMediaId: string;
    afterDate: string | null;
    afterPreview: string;
    note: string;
  }>;
}

export interface YearbookConfig {
  journeyIds: string[];
  mediaIds: string[];
  transportSegments: Array<{
    fromStop: string;
    toStop: string;
    mode: 'flight' | 'train' | 'drive' | 'hike' | 'ferry';
  }>;
  captions: Record<string, string>;
  themeTone: 'ink-paper' | 'deep-cosmos' | 'warm-ochre';
}

export interface YearbookRecord {
  id: string;
  userId: string;
  title: string;
  yearStart: string;
  yearEnd: string;
  config: YearbookConfig;
  soundtrackPreset: string;
  visibility: UniverseVisibility;
  shareToken?: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExhibitionItemSpec {
  mediaId: string;
  ownerUserId: string;
  dominantHex: string;
  wallIndex: number;
  story: string;
  showLocation: boolean;
  available?: boolean;
  previewUrl?: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  title?: string;
  locationLabel?: string | null;
}

export interface ExhibitionRecord {
  id: string;
  ownerUserId: string;
  title: string;
  subtitle: string;
  themePreset: 'darkroom' | 'gallery-warm' | 'cosmos';
  items: ExhibitionItemSpec[];
  visibility: UniverseVisibility;
  shareToken?: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface YearbookEditorPageProps {
  shareToken?: string | null;
}

export interface ColorSortItem {
  id: string;
  dominantHex: string;
  hue: number;
  saturation: number;
  lightness: number;
}

export interface Exhibition3DViewProps {
  exhibition: ExhibitionRecord;
  onExitToGallery?: () => void;
  onSelectPhoto?: (item: ExhibitionItemSpec) => void;
}
