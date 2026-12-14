/**
 * Shared types for the Least-Privilege Google Drive Controlled Share proxy.
 */

export type GDriveShareKind = 'file' | 'folder';

export const GDRIVE_BUNDLE_MIME = 'application/vnd.lvtushouji.gdrive-bundle';

export type GDriveExportFormat = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'png';

export interface GDriveRootSpec {
  id: string;
  label: string;
}

export interface DownloadAccelConfig {
  enabled: boolean;
  origins: string[];
  note: string;
  edgeChunkCacheEnabled: boolean;
  updatedAt: string | null;
}

export interface PublicDownloadAccelConfig {
  enabled: boolean;
  origins: string[];
  edgeChunkCacheEnabled: boolean;
}

export interface GDriveAdminStatus {
  configured: boolean;
  rootFolderConfigured: boolean;
  accountEmailMasked: string | null;
  shareCount: number;
  activeShareCount: number;
  roots?: GDriveRootSpec[];
}

export interface GDriveBrowseItem {
  id: string;
  name: string;
  mimeType: string;
  kind: GDriveShareKind;
  sizeBytes: number;
  modifiedTime: string | null;
  isGoogleWorkspaceDoc: boolean;
  exportFormats: GDriveExportFormat[];
  hasThumbnail?: boolean;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  durationMs?: number | null;
}

export interface GDriveBrowseResponse {
  folderId: string;
  folderName: string;
  isRoot: boolean;
  items: GDriveBrowseItem[];
  nextPageToken: string | null;
}

export interface GDriveShareSummary {
  id: string;
  kind: GDriveShareKind;
  driveFileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  note: string;
  maxDownloads: number;
  downloads: number;
  remainingDownloads: number;
  expiresAt: string;
  revokedAt: string | null;
  active: boolean;
  createdAt: string;
  isBundle?: boolean;
  itemCount?: number;
  hasThumbnail?: boolean;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  durationMs?: number | null;
}

export interface GDriveShareCreateResponse {
  share: GDriveShareSummary;
  passcode: string;
  shareUrl: string;
}

export interface GDriveRedeemResult {
  ticketId: string;
  kind: GDriveShareKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  note: string;
  isGoogleWorkspaceDoc: boolean;
  exportFormats: GDriveExportFormat[];
  downloadUrl: string | null;
  listUrl: string | null;
  remainingDownloads: number;
  expiresAt: string;
  ticketExpiresAt: string;
  shareExpiresAt: string;
  isBundle?: boolean;
  itemCount?: number;
  hasThumbnail?: boolean;
  mediaWidth?: number | null;
  mediaHeight?: number | null;
  durationMs?: number | null;
}
