/**
 * Shared contracts for File Vault Controlled User Uploads,
 * Dual-Backend Storage (Google Drive + R2), and Admin Console Overview.
 */

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export type VaultStorageBackend = 'r2' | 'gdrive';
export type VaultGrantBackendPreference = 'auto' | 'gdrive' | 'r2';
export type GDriveWriteAuthMode = 'oauth2' | 'service_account' | 'none';

export type VaultUploadGrantPresetId = 'temp_24h' | 'standard_30d' | 'trusted' | 'custom';
export type VaultUploadRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type VaultUploadGrantStatus = 'active' | 'revoked';

export interface VaultUploadPresetSpec {
  id: Exclude<VaultUploadGrantPresetId, 'custom'>;
  label: string;
  description: string;
  durationDays: number | null;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
}

export const VAULT_UPLOAD_PRESETS: Readonly<
  Record<Exclude<VaultUploadGrantPresetId, 'custom'>, VaultUploadPresetSpec>
> = {
  temp_24h: {
    id: 'temp_24h',
    label: '临时放行（24 小时）',
    description: '适合临时传图或单次传件，单文件 100 MiB，总计 200 MiB / 5 个文件，24 小时后自动到期',
    durationDays: 1,
    maxFileBytes: 100 * MIB,
    maxTotalBytes: 200 * MIB,
    maxFiles: 5,
  },
  standard_30d: {
    id: 'standard_30d',
    label: '标准放行（30 天）',
    description: '常规协作档位，单文件 500 MiB，总计 2 GiB / 50 个文件，有效期 30 天',
    durationDays: 30,
    maxFileBytes: 500 * MIB,
    maxTotalBytes: 2 * GIB,
    maxFiles: 50,
  },
  trusted: {
    id: 'trusted',
    label: '长期信任',
    description: '长期活跃成员档位，单文件 2 GiB，总计 10 GiB / 200 个文件，不设到期时间',
    durationDays: null,
    maxFileBytes: 2 * GIB,
    maxTotalBytes: 10 * GIB,
    maxFiles: 200,
  },
};

export const VAULT_UPLOAD_PRESET_LIST: readonly VaultUploadPresetSpec[] = [
  VAULT_UPLOAD_PRESETS.temp_24h,
  VAULT_UPLOAD_PRESETS.standard_30d,
  VAULT_UPLOAD_PRESETS.trusted,
];

export interface VaultFileExtendedFields {
  ownerUserId?: string;
  ownerUsername?: string;
  ownerDisplayName?: string;
  storageBackend?: VaultStorageBackend;
  gdriveFileId?: string;
  gdriveFolderId?: string;
  activeShareCount?: number;
}

export interface VaultUploadRequestRecord {
  id: string;
  userId: string;
  username?: string;
  displayName?: string;
  avatarPreset?: string;
  reason: string;
  desiredBytes: number;
  desiredDays: number;
  preferredBackend: VaultGrantBackendPreference;
  status: VaultUploadRequestStatus;
  adminNote: string;
  reviewedBy: string;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VaultUploadGrantRecord {
  userId: string;
  username?: string;
  displayName?: string;
  avatarPreset?: string;
  status: VaultUploadGrantStatus;
  presetId: VaultUploadGrantPresetId;
  storageBackend: VaultGrantBackendPreference;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
  usedBytes: number;
  usedFiles: number;
  expiresAt: string | null;
  expired?: boolean;
  note: string;
  grantedBy: string;
  grantedAt: string;
  revokedAt: string | null;
  updatedAt: string;
}

export interface VaultStorageConfig {
  defaultBackend: VaultGrantBackendPreference;
  gdriveUploadFolderId: string;
  perUserSubfolder: boolean;
  allowUserRequests: boolean;
  updatedAt: string | null;
}

export const DEFAULT_VAULT_STORAGE_CONFIG: VaultStorageConfig = {
  defaultBackend: 'auto',
  gdriveUploadFolderId: '',
  perUserSubfolder: true,
  allowUserRequests: true,
  updatedAt: null,
};

export type VaultStorageConfigPatch = Partial<
  Pick<
    VaultStorageConfig,
    'defaultBackend' | 'gdriveUploadFolderId' | 'perUserSubfolder' | 'allowUserRequests'
  >
>;

export interface VaultStorageCapability {
  gdriveAuthMode: GDriveWriteAuthMode;
  gdriveReady: boolean;
  gdriveFolderConfigured: boolean;
  gdriveFolderId: string | null;
  gdriveFolderSource: 'config' | 'env_upload' | 'env_root' | 'none';
  gdriveAccountHint: string | null;
  effectiveDefaultBackend: VaultStorageBackend;
  r2Ready: boolean;
  warnings: string[];
}

export interface VaultStorageTestResult {
  ok: boolean;
  checkedAt: string;
  authMode: GDriveWriteAuthMode;
  tokenOk: boolean;
  folderOk: boolean;
  canAddChildren: boolean;
  writeProbeAttempted: boolean;
  writeProbeOk: boolean | null;
  folderId: string | null;
  folderName: string | null;
  driveKind: 'my_drive' | 'shared_drive' | 'unknown';
  driveId: string | null;
  effectiveBackend: VaultStorageBackend;
  summary: string;
  warnings: string[];
  error: string | null;
  latencyMs: number;
}

export interface VaultUserUploadStatusResponse {
  authenticated: boolean;
  isAdmin: boolean;
  canUpload: boolean;
  canRequest: boolean;
  allowUserRequests: boolean;
  grant: VaultUploadGrantRecord | null;
  latestRequest: VaultUploadRequestRecord | null;
  effectiveBackend: VaultStorageBackend;
  effectiveLimits: {
    maxFileBytes: number;
    maxTotalBytes: number;
    maxFiles: number;
    usedBytes: number;
    usedFiles: number;
    remainingBytes: number;
    remainingFiles: number;
    expiresAt: string | null;
  } | null;
  storage: Pick<
    VaultStorageCapability,
    'gdriveReady' | 'gdriveAuthMode' | 'effectiveDefaultBackend' | 'r2Ready'
  >;
}

export interface VaultUploadRequestCreatePayload {
  reason: string;
  desiredBytes?: number;
  desiredDays?: number;
  preferredBackend?: VaultGrantBackendPreference;
}

export interface AdminVaultRequestReviewPayload {
  decision: 'approve' | 'reject';
  presetId?: VaultUploadGrantPresetId;
  storageBackend?: VaultGrantBackendPreference;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFiles?: number;
  expiresInDays?: number | null;
  adminNote?: string;
}

export interface AdminVaultGrantUpsertPayload {
  presetId?: VaultUploadGrantPresetId;
  storageBackend?: VaultGrantBackendPreference;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFiles?: number;
  expiresInDays?: number | null;
  expiresAt?: string | null;
  note?: string;
}

export interface AdminVaultGrantsResponse {
  pendingRequests: VaultUploadRequestRecord[];
  recentRequests: VaultUploadRequestRecord[];
  grants: VaultUploadGrantRecord[];
  config: VaultStorageConfig;
  capability: VaultStorageCapability;
  counts: {
    pendingRequests: number;
    activeGrants: number;
    expiredGrants: number;
    revokedGrants: number;
  };
}

export type AdminOverviewActivityKind =
  | 'vault_upload'
  | 'vault_request'
  | 'vault_grant'
  | 'vault_share'
  | 'security'
  | 'admin';

export interface AdminOverviewActivityItem {
  id: string;
  kind: AdminOverviewActivityKind;
  level: 'info' | 'warn' | 'error';
  title: string;
  detail: string;
  actor: string;
  at: string;
  tab?: string;
}

export interface AdminOverviewSnapshot {
  generatedAt: string;
  pending: {
    vaultRequests: number;
    inboxSubmissions: number;
    mediaLocation: number;
    trashItems: number;
    feedbackOpen?: number;
    feedbackCriticalOpen?: number;
  };
  recentPendingRequests: VaultUploadRequestRecord[];
  vaultStats: {
    totalFiles: number;
    totalBytes: number;
    r2Files: number;
    r2Bytes: number;
    gdriveFiles: number;
    gdriveBytes: number;
    activeShares: number;
    uploadsLast7d: number;
    activeGrants: number;
  };
  contentStats: {
    journeys: number;
    publicJourneys: number;
    media: number;
    users: number;
    bannedUsers: number;
  };
  storageCapability: VaultStorageCapability;
  storageConfig: VaultStorageConfig;
  recentActivity: AdminOverviewActivityItem[];
}

export interface VaultShareUpdatePayload {
  extendSeconds?: number;
  expiresAt?: string;
  maxDownloads?: number;
  addDownloads?: number;
  note?: string;
  notifyOnRedeem?: boolean;
}

export type VaultBatchActionKind = 'trash_files' | 'revoke_shares';

export interface VaultBatchActionPayload {
  action: VaultBatchActionKind;
  ids: string[];
}

export interface VaultBatchActionResult {
  action: VaultBatchActionKind;
  requested: number;
  succeeded: number;
  failed: Array<{ id: string; reason: string }>;
}

export type VaultSecretSource = 'online_encrypted' | 'worker_secret' | 'none';
export type VaultGDriveWriteModeSetting = 'auto' | 'oauth2' | 'service_account';

export interface VaultSecretFieldStatus {
  configured: boolean;
  source: VaultSecretSource;
  masked: string;
}

export interface VaultSecretsStatusResponse {
  fields: {
    clientId: VaultSecretFieldStatus;
    clientSecret: VaultSecretFieldStatus;
    refreshToken: VaultSecretFieldStatus;
    uploadFolderId: VaultSecretFieldStatus;
    writeMode: VaultSecretFieldStatus;
  };
  hasOnlineSecrets: boolean;
  updatedAt: string | null;
  effectiveAuthMode: GDriveWriteAuthMode;
  gdriveReady: boolean;
  cfDirectSyncAvailable: boolean;
  cfWorkerName: string | null;
  oauthRedirectUris: {
    playground: string;
    loopbackExample: string;
  };
}

export interface VaultSecretsSavePayload {
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  clientSecretJson?: string;
  uploadFolderId?: string;
  writeMode?: VaultGDriveWriteModeSetting;
  syncToCloudflare?: boolean;
  autoTest?: boolean;
}

export interface VaultSecretsOAuthExchangePayload {
  clientId?: string;
  clientSecret?: string;
  clientSecretJson?: string;
  code: string;
  redirectUri: string;
  uploadFolderId?: string;
  autoTest?: boolean;
}

export interface VaultSecretsCloudflareSyncItem {
  name: string;
  ok: boolean;
  error?: string;
}

export interface VaultSecretsCloudflareSyncResult {
  ok: boolean;
  workerName: string;
  results: VaultSecretsCloudflareSyncItem[];
  summary: string;
}

export interface VaultSecretsSaveResponse {
  ok: true;
  status: VaultSecretsStatusResponse;
  config: VaultStorageConfig;
  capability: VaultStorageCapability;
  cfSync?: VaultSecretsCloudflareSyncResult;
  testResult?: VaultStorageTestResult;
}

export interface VaultSecretsDeleteResponse {
  ok: true;
  status: VaultSecretsStatusResponse;
  capability: VaultStorageCapability;
}

export interface VaultSecretsOAuthExchangeResponse {
  ok: true;
  status: VaultSecretsStatusResponse;
  config: VaultStorageConfig;
  capability: VaultStorageCapability;
  testResult?: VaultStorageTestResult;
}
