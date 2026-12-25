import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Download,
  Edit3,
  Eye,
  FolderOpen,
  HardDrive,
  KeyRound,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type { AvatarPresetId } from '../../../shared/sandstorm-ranks';
import type {
  AdminUsersListResponse,
  AdminUserSummary,
  VaultFileRecord,
  VaultShareSummary,
} from '../../../shared/types';
import {
  DEFAULT_VAULT_STORAGE_CONFIG,
  VAULT_UPLOAD_PRESET_LIST,
  VAULT_UPLOAD_PRESETS,
  type AdminVaultGrantUpsertPayload,
  type AdminVaultGrantsResponse,
  type AdminVaultRequestReviewPayload,
  type VaultBatchActionResult,
  type VaultGrantBackendPreference,
  type VaultShareUpdatePayload,
  type VaultStorageConfig,
  type VaultStorageTestResult,
  type VaultUploadGrantPresetId,
  type VaultUploadGrantRecord,
  type VaultUploadRequestRecord,
} from '../../../shared/vault-upload-types';
import { apiJson } from '../../lib/api';
import { qrToSvgPath } from '../../lib/qr-svg';
import { useLatestRequest } from '../../lib/use-async-guards';
import { VaultUploader } from '../vault/VaultUploader';
import { GeometricAvatar } from './GeometricAvatar';
import { VaultSecretsWizard } from './VaultSecretsWizard';

export type VaultAdminSubTab = 'approvals' | 'files' | 'shares';

type VaultAdminPanelProps = {
  files: VaultFileRecord[];
  initialSubTab?: VaultAdminSubTab;
  initialSearchQuery?: string;
  navigationNonce?: number;
  onRefresh: () => Promise<void>;
  onOverviewRefresh?: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
};

type ShareFilter = 'all' | 'active' | 'expiring_24h' | 'inactive';
type GrantFilter = 'all' | 'active' | 'expired' | 'revoked';
type FileBackendFilter = 'all' | 'gdrive' | 'r2';
type FileVisibilityFilter = 'all' | 'private' | 'shared';
type FileSortMode = 'newest' | 'largest' | 'name';

type GrantLimitFormState = {
  presetId: VaultUploadGrantPresetId;
  maxFileMiB: string;
  maxTotalMiB: string;
  maxFiles: string;
  expiresDays: string;
  storageBackend: VaultGrantBackendPreference;
  note: string;
  showCustom: boolean;
};

type ShareEditDraft = {
  expiresLocal: string;
  maxDownloads: string;
  note: string;
  notifyOnRedeem: boolean;
};

const MIB = 1024 * 1024;
const ONE_DAY_MS = 24 * 3600 * 1000;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * MIB) return `${(bytes / MIB).toFixed(2)} MiB`;
  return `${(bytes / (1024 * MIB)).toFixed(2)} GiB`;
}

function calcPct(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString('zh-CN');
  }
}

function toDatetimeLocalValue(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalToIso(val: string): string | null {
  if (!val.trim()) return null;
  const ms = Date.parse(val);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function isAvatarPreset(value: string | undefined): value is AvatarPresetId {
  return (
    value === 'orbit' ||
    value === 'mars' ||
    value === 'crosshair' ||
    value === 'nebula' ||
    value === 'saturn' ||
    value === 'falcon' ||
    value === 'prism' ||
    value === 'nova'
  );
}

function isGrantExpired(grant: VaultUploadGrantRecord, nowMs: number): boolean {
  if (grant.expired === true) return true;
  if (grant.status !== 'active' || !grant.expiresAt) return false;
  const expMs = Date.parse(grant.expiresAt);
  return Number.isFinite(expMs) && expMs <= nowMs;
}

function grantStateMeta(grant: VaultUploadGrantRecord, nowMs: number): {
  key: 'active' | 'expired' | 'revoked';
  label: string;
  toneClass: string;
} {
  if (grant.status === 'revoked') {
    return { key: 'revoked', label: '已撤销', toneClass: 'bg-surface text-ink-muted' };
  }
  if (isGrantExpired(grant, nowMs)) {
    return { key: 'expired', label: '已过期', toneClass: 'bg-postmark/15 text-postmark' };
  }
  return { key: 'active', label: '生效中', toneClass: 'bg-accent/12 text-accent' };
}

function formatBackendPrefLabel(pref: VaultGrantBackendPreference): string {
  if (pref === 'gdrive') return '谷歌云盘';
  if (pref === 'r2') return 'R2 密匣';
  return '自动策略';
}

function buildPresetFormState(
  presetId: Exclude<VaultUploadGrantPresetId, 'custom'> = 'standard_30d',
  backend: VaultGrantBackendPreference = 'auto',
  note = '',
): GrantLimitFormState {
  const spec = VAULT_UPLOAD_PRESETS[presetId];
  return {
    presetId,
    maxFileMiB: String(Math.round(spec.maxFileBytes / MIB)),
    maxTotalMiB: String(Math.round(spec.maxTotalBytes / MIB)),
    maxFiles: String(spec.maxFiles),
    expiresDays: spec.durationDays === null ? '' : String(spec.durationDays),
    storageBackend: backend,
    note,
    showCustom: false,
  };
}

function buildFormFromGrant(grant: VaultUploadGrantRecord): GrantLimitFormState {
  let expiresDays = '';
  if (grant.expiresAt) {
    const diffDays = Math.ceil((Date.parse(grant.expiresAt) - Date.now()) / ONE_DAY_MS);
    expiresDays = String(Math.max(1, Number.isFinite(diffDays) ? diffDays : 30));
  }
  return {
    presetId: grant.presetId,
    maxFileMiB: String(Math.max(1, Math.round(grant.maxFileBytes / MIB))),
    maxTotalMiB: String(Math.max(1, Math.round(grant.maxTotalBytes / MIB))),
    maxFiles: String(Math.max(1, grant.maxFiles)),
    expiresDays,
    storageBackend: grant.storageBackend,
    note: grant.note ?? '',
    showCustom: true,
  };
}

function buildGrantPayloadFromForm(form: GrantLimitFormState): {
  presetId: VaultUploadGrantPresetId;
  storageBackend: VaultGrantBackendPreference;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
  expiresInDays: number | null;
} {
  const maxFileMiB = Math.max(1, Number(form.maxFileMiB) || 100);
  const maxTotalMiB = Math.max(maxFileMiB, Number(form.maxTotalMiB) || maxFileMiB);
  const maxFiles = Math.max(1, Math.min(10000, Math.round(Number(form.maxFiles) || 10)));
  const expiresTrim = form.expiresDays.trim();
  const expiresInDays = expiresTrim ? Math.max(1, Math.round(Number(expiresTrim) || 1)) : null;

  return {
    presetId: form.presetId,
    storageBackend: form.storageBackend,
    maxFileBytes: Math.round(maxFileMiB * MIB),
    maxTotalBytes: Math.round(maxTotalMiB * MIB),
    maxFiles,
    expiresInDays,
  };
}

function isShareActive(share: VaultShareSummary, nowMs: number): boolean {
  if (share.revokedAt) return false;
  if (share.downloads >= share.maxDownloads) return false;
  const expMs = Date.parse(share.expiresAt);
  if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  return true;
}

function isShareExpiringWithin24h(share: VaultShareSummary, nowMs: number): boolean {
  if (!isShareActive(share, nowMs)) return false;
  const expMs = Date.parse(share.expiresAt);
  return Number.isFinite(expMs) && expMs - nowMs <= ONE_DAY_MS;
}

function shareStatusText(share: VaultShareSummary, nowMs: number): string {
  if (share.revokedAt) return '已撤销（墓碑留存）';
  if (share.downloads >= share.maxDownloads) return '次数已用尽';
  const expMs = Date.parse(share.expiresAt);
  if (Number.isFinite(expMs) && expMs <= nowMs) return '已过期';
  if (isShareExpiringWithin24h(share, nowMs)) return '24h 内即将到期';
  return '生效中';
}

async function copyClaimSlipText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall back to textarea copy */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function VaultAdminPanel({
  files,
  initialSubTab,
  initialSearchQuery,
  navigationNonce,
  onRefresh,
  onOverviewRefresh,
  onStatus,
  onError,
}: VaultAdminPanelProps) {
  const [activeSubTab, setActiveSubTab] = useState<VaultAdminSubTab>(initialSubTab ?? 'files');

  // --- Grants, Approvals & Storage Policy State ---
  const [grantsData, setGrantsData] = useState<AdminVaultGrantsResponse | null>(null);
  const [loadingGrants, setLoadingGrants] = useState(true);
  const [grantFilter, setGrantFilter] = useState<GrantFilter>('all');
  const [requestForms, setRequestForms] = useState<Record<string, GrantLimitFormState>>({});
  const [actingRequestId, setActingRequestId] = useState<string | null>(null);

  // Direct grant user search state
  const [userSearchInput, setUserSearchInput] = useState('');
  const [userSearchResults, setUserSearchResults] = useState<AdminUserSummary[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [userSearchTouched, setUserSearchTouched] = useState(false);
  const [selectedDirectUser, setSelectedDirectUser] = useState<AdminUserSummary | null>(null);
  const [directGrantForm, setDirectGrantForm] = useState<GrantLimitFormState>(() =>
    buildPresetFormState('standard_30d', 'auto', ''),
  );
  const [savingDirectGrant, setSavingDirectGrant] = useState(false);

  // Inline edit grant drawer & revoke confirm
  const [editingGrantUserId, setEditingGrantUserId] = useState<string | null>(null);
  const [editGrantForm, setEditGrantForm] = useState<GrantLimitFormState>(() =>
    buildPresetFormState('standard_30d', 'auto', ''),
  );
  const [savingEditGrant, setSavingEditGrant] = useState(false);
  const [revokingGrantUserId, setRevokingGrantUserId] = useState<string | null>(null);
  const [revokeReasonInput, setRevokeReasonInput] = useState('');
  const [submittingRevoke, setSubmittingRevoke] = useState(false);

  // Storage policy & GDrive write self-test
  const [storageConfigDraft, setStorageConfigDraft] = useState<VaultStorageConfig>(
    DEFAULT_VAULT_STORAGE_CONFIG,
  );
  const [savingStorageConfig, setSavingStorageConfig] = useState(false);
  const [runWriteProbe, setRunWriteProbe] = useState(true);
  const [testingStorage, setTestingStorage] = useState(false);
  const [storageTestResult, setStorageTestResult] = useState<VaultStorageTestResult | null>(null);
  const [secretsWizardExpanded, setSecretsWizardExpanded] = useState(false);
  const secretsWizardInitRef = useRef(false);

  // --- Files Governance State ---
  const [fileSearch, setFileSearch] = useState(initialSearchQuery ?? '');
  const [uploaderFilter, setUploaderFilter] = useState<string>('all');
  const [backendFilter, setBackendFilter] = useState<FileBackendFilter>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<FileVisibilityFilter>('all');
  const [sortMode, setSortMode] = useState<FileSortMode>('newest');
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(() => new Set());
  const [confirmBatchTrash, setConfirmBatchTrash] = useState(false);
  const [runningBatchTrash, setRunningBatchTrash] = useState(false);
  const [renamingFileId, setRenamingFileId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRename, setSavingRename] = useState(false);
  const [trashingId, setTrashingId] = useState<string | null>(null);
  const [confirmTrashId, setConfirmTrashId] = useState<string | null>(null);

  // --- Shares Governance State ---
  const [shares, setShares] = useState<VaultShareSummary[]>([]);
  const [shareFilter, setShareFilter] = useState<ShareFilter>('all');
  const [selectedShareFileId, setSelectedShareFileId] = useState(files[0]?.id ?? '');
  const [maxDownloads, setMaxDownloads] = useState('5');
  const [expiresHours, setExpiresHours] = useState('24');
  const [customPasscode, setCustomPasscode] = useState('');
  const [notifyOnRedeem, setNotifyOnRedeem] = useState(false);
  const [shareFormError, setShareFormError] = useState('');
  const [note, setNote] = useState('');
  const [copiedSlip, setCopiedSlip] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [latestIssued, setLatestIssued] = useState<{
    passcode: string;
    share: VaultShareSummary;
  } | null>(null);
  const [selectedShareIds, setSelectedShareIds] = useState<Set<string>>(() => new Set());
  const [confirmBatchRevoke, setConfirmBatchRevoke] = useState(false);
  const [runningBatchRevoke, setRunningBatchRevoke] = useState(false);
  const [editingShareId, setEditingShareId] = useState<string | null>(null);
  const [shareEditDraft, setShareEditDraft] = useState<ShareEditDraft>({
    expiresLocal: '',
    maxDownloads: '5',
    note: '',
    notifyOnRedeem: false,
  });
  const [savingShareEdit, setSavingShareEdit] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);

  // Sync external navigation triggers (from Overview or Command Modal)
  useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
    if (initialSearchQuery !== undefined) {
      setFileSearch(initialSearchQuery);
    }
  }, [initialSubTab, initialSearchQuery, navigationNonce]);

  const loadGrantsGuard = useLatestRequest();
  const loadGrantsAndConfig = useCallback(async () => {
    const isCurrent = loadGrantsGuard();
    setLoadingGrants(true);
    try {
      const res = await apiJson<AdminVaultGrantsResponse>('/api/admin/vault/grants', {
        cache: 'no-store',
      });
      if (!isCurrent()) return;
      setGrantsData(res);
      setStorageConfigDraft(res.config ?? DEFAULT_VAULT_STORAGE_CONFIG);
      setRequestForms((prev) => {
        const next: Record<string, GrantLimitFormState> = { ...prev };
        for (const req of res.pendingRequests ?? []) {
          if (!next[req.id]) {
            next[req.id] = buildPresetFormState('standard_30d', req.preferredBackend, '');
          }
        }
        return next;
      });
    } catch (err) {
      if (!isCurrent()) return;
      onError(err instanceof Error ? err.message : '加载密匣放行审批与存储策略失败');
    } finally {
      if (isCurrent()) setLoadingGrants(false);
    }
  }, [loadGrantsGuard, onError]);

  const loadSharesGuard = useLatestRequest();
  const loadShares = useCallback(async () => {
    const isCurrent = loadSharesGuard();
    try {
      const res = await apiJson<{ shares: VaultShareSummary[]; files: VaultFileRecord[] }>(
        '/api/vault/shares',
        { cache: 'no-store' },
      );
      if (!isCurrent()) return;
      setShares(res.shares ?? []);
      setSelectedShareFileId((prev) => {
        if (prev && (res.files ?? []).some((f) => f.id === prev)) return prev;
        return res.files?.[0]?.id ?? '';
      });
    } catch {
      /* Auth boundary handles 401 */
    }
  }, [loadSharesGuard]);

  useEffect(() => {
    void loadGrantsAndConfig();
  }, [loadGrantsAndConfig]);

  useEffect(() => {
    if (!secretsWizardInitRef.current && grantsData) {
      secretsWizardInitRef.current = true;
      setSecretsWizardExpanded(!grantsData.capability.gdriveReady);
    }
  }, [grantsData]);

  useEffect(() => {
    void loadShares();
  }, [loadShares, files.length]);

  useEffect(() => {
    if (!files.some((f) => f.id === selectedShareFileId)) {
      setSelectedShareFileId(files[0]?.id ?? '');
    }
    setSelectedFileIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(files.map((f) => f.id));
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [files, selectedShareFileId]);

  const syncAllVaultViews = async () => {
    await Promise.all([
      loadGrantsAndConfig(),
      loadShares(),
      onRefresh(),
      onOverviewRefresh ? onOverviewRefresh() : Promise.resolve(),
    ]);
  };

  const handleManualRefresh = async () => {
    setRefreshingAll(true);
    onError('');
    try {
      await syncAllVaultViews();
      onStatus('密匣审批、文件与口令数据已刷新。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '刷新密匣数据失败');
    } finally {
      setRefreshingAll(false);
    }
  };

  // --- Approvals Handlers ---
  const getRequestForm = (req: VaultUploadRequestRecord): GrantLimitFormState =>
    requestForms[req.id] ?? buildPresetFormState('standard_30d', req.preferredBackend, '');

  const updateRequestForm = (
    req: VaultUploadRequestRecord,
    updater: (cur: GrantLimitFormState) => GrantLimitFormState,
  ) => {
    setRequestForms((prev) => ({
      ...prev,
      [req.id]: updater(prev[req.id] ?? buildPresetFormState('standard_30d', req.preferredBackend, '')),
    }));
  };

  const handleReviewRequest = async (
    req: VaultUploadRequestRecord,
    decision: 'approve' | 'reject',
  ) => {
    const form = getRequestForm(req);
    setActingRequestId(req.id);
    onError('');
    try {
      const payload: AdminVaultRequestReviewPayload =
        decision === 'approve'
          ? {
              decision: 'approve',
              ...buildGrantPayloadFromForm(form),
              ...(form.note.trim() ? { adminNote: form.note.trim() } : {}),
            }
          : {
              decision: 'reject',
              ...(form.note.trim() ? { adminNote: form.note.trim() } : {}),
            };

      await apiJson(`/api/admin/vault/requests/${encodeURIComponent(req.id)}/review`, {
        method: 'POST',
        json: payload,
      });

      await Promise.all([
        loadGrantsAndConfig(),
        onOverviewRefresh ? onOverviewRefresh() : Promise.resolve(),
      ]);

      const targetLabel = req.displayName
        ? `${req.displayName} (@${req.username || req.userId})`
        : `@${req.username || req.userId}`;
      onStatus(
        decision === 'approve'
          ? `已批准 ${targetLabel} 的密匣上传权限并发送站内通知。`
          : `已拒绝 ${targetLabel} 的密匣上传申请并发送站内通知。`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : '审批请求失败');
    } finally {
      setActingRequestId(null);
    }
  };

  const handleSearchUsers = async (event?: FormEvent) => {
    event?.preventDefault();
    setSearchingUsers(true);
    setUserSearchTouched(true);
    onError('');
    try {
      const params = new URLSearchParams();
      params.set('limit', '10');
      if (userSearchInput.trim()) params.set('q', userSearchInput.trim());
      const res = await apiJson<AdminUsersListResponse>(`/api/admin/users?${params.toString()}`, {
        cache: 'no-store',
      });
      setUserSearchResults(Array.isArray(res.users) ? res.users : []);
    } catch (err) {
      onError(err instanceof Error ? err.message : '搜索注册用户失败');
    } finally {
      setSearchingUsers(false);
    }
  };

  const handleDirectGrantSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedDirectUser) return;
    setSavingDirectGrant(true);
    onError('');
    try {
      const payload: AdminVaultGrantUpsertPayload = {
        ...buildGrantPayloadFromForm(directGrantForm),
        note: directGrantForm.note.trim(),
      };
      await apiJson(`/api/admin/vault/grants/${encodeURIComponent(selectedDirectUser.id)}`, {
        method: 'PUT',
        json: payload,
      });
      await Promise.all([
        loadGrantsAndConfig(),
        onOverviewRefresh ? onOverviewRefresh() : Promise.resolve(),
      ]);
      onStatus(
        `已为「${selectedDirectUser.displayName}」（@${selectedDirectUser.username}）授予密匣上传放行权限。`,
      );
      setSelectedDirectUser(null);
      setDirectGrantForm(buildPresetFormState('standard_30d', 'auto', ''));
    } catch (err) {
      onError(err instanceof Error ? err.message : '直接放行授权失败');
    } finally {
      setSavingDirectGrant(false);
    }
  };

  const handleSaveEditGrant = async (userId: string) => {
    setSavingEditGrant(true);
    onError('');
    try {
      const payload: AdminVaultGrantUpsertPayload = {
        ...buildGrantPayloadFromForm(editGrantForm),
        note: editGrantForm.note.trim(),
      };
      await apiJson(`/api/admin/vault/grants/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        json: payload,
      });
      setEditingGrantUserId(null);
      await Promise.all([
        loadGrantsAndConfig(),
        onOverviewRefresh ? onOverviewRefresh() : Promise.resolve(),
      ]);
      onStatus('已更新该用户的密匣上传放行配额与策略。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新放行配额失败');
    } finally {
      setSavingEditGrant(false);
    }
  };

  const handleRevokeGrant = async (grant: VaultUploadGrantRecord) => {
    setSubmittingRevoke(true);
    onError('');
    try {
      await apiJson(`/api/admin/vault/grants/${encodeURIComponent(grant.userId)}/revoke`, {
        method: 'POST',
        json: revokeReasonInput.trim() ? { reason: revokeReasonInput.trim() } : {},
      });
      setRevokingGrantUserId(null);
      setRevokeReasonInput('');
      await Promise.all([
        loadGrantsAndConfig(),
        onOverviewRefresh ? onOverviewRefresh() : Promise.resolve(),
      ]);
      onStatus(`已撤销 @${grant.username || grant.userId} 的密匣上传权限，并发送站内通知。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '撤销放行权限失败');
    } finally {
      setSubmittingRevoke(false);
    }
  };

  const handleSaveStorageConfig = async (event: FormEvent) => {
    event.preventDefault();
    setSavingStorageConfig(true);
    onError('');
    try {
      const res = await apiJson<{
        config: VaultStorageConfig;
        capability: AdminVaultGrantsResponse['capability'];
      }>('/api/admin/vault/storage-config', {
        method: 'PATCH',
        json: {
          defaultBackend: storageConfigDraft.defaultBackend,
          gdriveUploadFolderId: storageConfigDraft.gdriveUploadFolderId.trim(),
          perUserSubfolder: storageConfigDraft.perUserSubfolder,
          allowUserRequests: storageConfigDraft.allowUserRequests,
        },
      });
      setStorageConfigDraft(res.config);
      setGrantsData((prev) =>
        prev ? { ...prev, config: res.config, capability: res.capability } : prev,
      );
      if (onOverviewRefresh) void onOverviewRefresh();
      onStatus('已保存全站密匣存储策略。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存存储策略失败');
    } finally {
      setSavingStorageConfig(false);
    }
  };

  const handleTestStorage = async () => {
    setTestingStorage(true);
    onError('');
    try {
      const res = await apiJson<VaultStorageTestResult>('/api/admin/vault/storage-test', {
        method: 'POST',
        json: { runWriteProbe },
      });
      setStorageTestResult(res);
      onStatus(res.ok ? `存储连通性自检通过：${res.summary}` : `自检完成：${res.summary}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '执行存储写入连通性自检失败');
    } finally {
      setTestingStorage(false);
    }
  };

  // --- Files Handlers ---
  const handleTrashFile = async (file: VaultFileRecord) => {
    setTrashingId(file.id);
    onError('');
    try {
      await apiJson('/api/admin/trash', {
        method: 'POST',
        json: { kind: 'vault_file', id: file.id },
      });
      await Promise.all([loadShares(), onRefresh()]);
      onStatus(`已将密匣文件「${file.name}」移入回收站。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '移入回收站失败');
    } finally {
      setTrashingId(null);
    }
  };

  const handleBatchTrashFiles = async () => {
    const ids = Array.from(selectedFileIds);
    if (ids.length === 0) return;
    setRunningBatchTrash(true);
    onError('');
    try {
      const res = await apiJson<VaultBatchActionResult>('/api/admin/vault/batch', {
        method: 'POST',
        json: { action: 'trash_files', ids },
      });
      setSelectedFileIds(new Set());
      setConfirmBatchTrash(false);
      await Promise.all([loadShares(), onRefresh()]);
      if (res.failed.length > 0) {
        onStatus(
          `批量移入回收站完成：成功 ${res.succeeded} 个，失败 ${res.failed.length} 个（${res.failed[0]?.reason ?? ''}）。`,
        );
      } else {
        onStatus(`已将选中的 ${res.succeeded} 个密匣文件移入回收站。`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '批量移入回收站失败');
    } finally {
      setRunningBatchTrash(false);
    }
  };

  const handleSaveRename = async (file: VaultFileRecord) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      onError('文件名不能为空。');
      return;
    }
    if (trimmed === file.name) {
      setRenamingFileId(null);
      return;
    }
    setSavingRename(true);
    onError('');
    try {
      await apiJson<{ file: VaultFileRecord }>(
        `/api/vault/files/${encodeURIComponent(file.id)}`,
        {
          method: 'PATCH',
          json: { name: trimmed },
        },
      );
      setRenamingFileId(null);
      await Promise.all([loadShares(), onRefresh()]);
      onStatus(`已将文件重命名为「${trimmed}」。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '重命名文件失败');
    } finally {
      setSavingRename(false);
    }
  };

  // --- Shares Handlers ---
  const handleCreateShare = async (event: FormEvent) => {
    event.preventDefault();
    const targetId = selectedShareFileId || files[0]?.id;
    if (!targetId) {
      const msg = '请先上传一个密匣文件。';
      setShareFormError(msg);
      onError(msg);
      return;
    }
    setShareFormError('');
    onError('');
    try {
      const res = await apiJson<{ share: VaultShareSummary; passcode: string }>(
        '/api/vault/shares',
        {
          method: 'POST',
          json: {
            fileId: targetId,
            maxDownloads: Number(maxDownloads) || 5,
            expiresIn: Math.max(60, Math.round((Number(expiresHours) || 24) * 3600)),
            ...(customPasscode.trim() ? { passcode: customPasscode.trim() } : {}),
            note: note.trim(),
            notifyOnRedeem,
          },
        },
      );
      setLatestIssued(res);
      setCopiedSlip(false);
      setCustomPasscode('');
      setNote('');
      setShareFormError('');
      await Promise.all([loadShares(), onRefresh()]);
      onStatus(`已生成分享口令：${res.passcode}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成分享失败';
      setShareFormError(msg);
      onError(msg);
    }
  };

  const handleRevoke = async (shareId: string) => {
    onError('');
    try {
      await apiJson(`/api/vault/shares/${encodeURIComponent(shareId)}/revoke`, {
        method: 'POST',
        json: {},
      });
      setSelectedShareIds((prev) => {
        if (!prev.has(shareId)) return prev;
        const next = new Set(prev);
        next.delete(shareId);
        return next;
      });
      await Promise.all([loadShares(), onRefresh()]);
      onStatus('已撤销该分享并保留墓碑记录。');
    } catch (err) {
      onError(err instanceof Error ? err.message : '撤销分享失败');
    }
  };

  const handleBatchRevokeShares = async () => {
    const ids = Array.from(selectedShareIds);
    if (ids.length === 0) return;
    setRunningBatchRevoke(true);
    onError('');
    try {
      const res = await apiJson<VaultBatchActionResult>('/api/admin/vault/batch', {
        method: 'POST',
        json: { action: 'revoke_shares', ids },
      });
      setSelectedShareIds(new Set());
      setConfirmBatchRevoke(false);
      await Promise.all([loadShares(), onRefresh()]);
      if (res.failed.length > 0) {
        onStatus(`批量撤销完成：成功 ${res.succeeded} 条，失败 ${res.failed.length} 条。`);
      } else {
        onStatus(`已批量撤销 ${res.succeeded} 条口令分享并保留墓碑记录。`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '批量撤销分享失败');
    } finally {
      setRunningBatchRevoke(false);
    }
  };

  const openShareEditor = (share: VaultShareSummary) => {
    setEditingShareId(share.id);
    setShareEditDraft({
      expiresLocal: toDatetimeLocalValue(share.expiresAt),
      maxDownloads: String(share.maxDownloads),
      note: share.note ?? '',
      notifyOnRedeem: Boolean(share.notifyOnRedeem),
    });
  };

  const bumpDraftExpiryHours = (share: VaultShareSummary, addHours: number) => {
    const currentDraftMs = Date.parse(shareEditDraft.expiresLocal);
    const shareExpMs = Date.parse(share.expiresAt);
    const baseMs = Math.max(
      Date.now(),
      Number.isFinite(currentDraftMs) ? currentDraftMs : Number.isFinite(shareExpMs) ? shareExpMs : Date.now(),
    );
    const nextIso = new Date(baseMs + addHours * 3600 * 1000).toISOString();
    setShareEditDraft((prev) => ({
      ...prev,
      expiresLocal: toDatetimeLocalValue(nextIso),
    }));
  };

  const handleSaveShareEdit = async (share: VaultShareSummary) => {
    const parsedMax = Math.max(share.downloads, Math.min(999, Math.round(Number(shareEditDraft.maxDownloads) || share.maxDownloads)));
    const nextIso = fromDatetimeLocalToIso(shareEditDraft.expiresLocal);
    if (!nextIso) {
      onError('请填写有效的到期时间。');
      return;
    }
    setSavingShareEdit(true);
    onError('');
    try {
      const payload: VaultShareUpdatePayload = {
        expiresAt: nextIso,
        maxDownloads: parsedMax,
        note: shareEditDraft.note.trim(),
        notifyOnRedeem: shareEditDraft.notifyOnRedeem,
      };
      await apiJson<{ share: VaultShareSummary }>(
        `/api/vault/shares/${encodeURIComponent(share.id)}`,
        {
          method: 'PATCH',
          json: payload,
        },
      );
      setEditingShareId(null);
      await Promise.all([loadShares(), onRefresh()]);
      onStatus(`已更新「${share.fileName}」的口令分享设置，原 6 位口令保持有效。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新分享配置失败');
    } finally {
      setSavingShareEdit(false);
    }
  };

  // --- Derived Lists & Counts ---
  const nowMs = Date.now();
  const pendingRequests = grantsData?.pendingRequests ?? [];
  const handledRecentRequests = useMemo(
    () => (grantsData?.recentRequests ?? []).filter((r) => r.status !== 'pending'),
    [grantsData?.recentRequests],
  );
  const allGrants = grantsData?.grants ?? [];
  const capability = grantsData?.capability;
  const grantByUserId = useMemo(() => {
    const map = new Map<string, VaultUploadGrantRecord>();
    for (const g of allGrants) map.set(g.userId, g);
    return map;
  }, [allGrants]);

  const filteredGrants = useMemo(() => {
    return allGrants.filter((g) => {
      if (grantFilter === 'all') return true;
      return grantStateMeta(g, nowMs).key === grantFilter;
    });
  }, [allGrants, grantFilter, nowMs]);

  const distinctUploaders = useMemo(() => {
    const map = new Map<string, { userId: string; label: string }>();
    for (const f of files) {
      if (f.ownerUserId && !map.has(f.ownerUserId)) {
        const label = f.ownerUsername
          ? `@${f.ownerUsername}${f.ownerDisplayName ? ` (${f.ownerDisplayName})` : ''}`
          : f.ownerUserId;
        map.set(f.ownerUserId, { userId: f.ownerUserId, label });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }, [files]);

  const filteredFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    const list = files.filter((f) => {
      if (uploaderFilter === 'owner_only' && f.ownerUserId) return false;
      if (uploaderFilter !== 'all' && uploaderFilter !== 'owner_only' && f.ownerUserId !== uploaderFilter) {
        return false;
      }
      const backend = f.storageBackend === 'gdrive' ? 'gdrive' : 'r2';
      if (backendFilter !== 'all' && backend !== backendFilter) return false;
      if (visibilityFilter !== 'all' && f.visibility !== visibilityFilter) return false;
      if (!q) return true;
      const hay = [
        f.name,
        f.sha256,
        f.ownerUsername ?? '',
        f.ownerDisplayName ?? '',
        f.ownerUserId ? '' : '站主',
        backend === 'gdrive' ? 'gdrive 谷歌云盘' : 'r2',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    const sorted = [...list];
    if (sortMode === 'largest') {
      sorted.sort((a, b) => b.size - a.size);
    } else if (sortMode === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    } else {
      sorted.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    }
    return sorted;
  }, [backendFilter, fileSearch, files, sortMode, uploaderFilter, visibilityFilter]);

  const { activeCount, expiringSoonCount, inactiveCount, filteredShares } = useMemo(() => {
    const active: VaultShareSummary[] = [];
    const expiring24h: VaultShareSummary[] = [];
    const inactive: VaultShareSummary[] = [];
    for (const share of shares) {
      if (isShareActive(share, nowMs)) {
        active.push(share);
        if (isShareExpiringWithin24h(share, nowMs)) expiring24h.push(share);
      } else {
        inactive.push(share);
      }
    }
    const list =
      shareFilter === 'active'
        ? active
        : shareFilter === 'expiring_24h'
          ? expiring24h
          : shareFilter === 'inactive'
            ? inactive
            : shares;
    return {
      activeCount: active.length,
      expiringSoonCount: expiring24h.length,
      inactiveCount: inactive.length,
      filteredShares: list,
    };
  }, [shares, shareFilter, nowMs]);

  const revocableFilteredShares = useMemo(
    () => filteredShares.filter((s) => !s.revokedAt),
    [filteredShares],
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const directClaimUrl = latestIssued
    ? `${origin}/vault?code=${encodeURIComponent(latestIssued.passcode)}`
    : '';
  const issuedQr = directClaimUrl ? qrToSvgPath(directClaimUrl) : null;

  const handleCopyClaimSlip = async () => {
    if (!latestIssued) return;
    const lines = [
      '【文件密匣取件签条】',
      `文件：${latestIssued.share.fileName}`,
      `6 位取件口令：${latestIssued.passcode}`,
      `直达链接：${directClaimUrl}`,
      `有效次数：${latestIssued.share.maxDownloads} 次 · 到期：${formatLocalDateTime(latestIssued.share.expiresAt)}`,
    ];
    if (latestIssued.share.note) {
      lines.push(`附言：${latestIssued.share.note}`);
    }
    const ok = await copyClaimSlipText(lines.join('\n'));
    if (ok) {
      setCopiedSlip(true);
      onStatus('已复制取件签条到剪贴板。');
      window.setTimeout(() => setCopiedSlip(false), 2500);
    } else {
      onError('剪贴板复制失败，请手动复制口令与链接。');
    }
  };

  const renderLimitFormFields = (
    form: GrantLimitFormState,
    onChange: (next: GrantLimitFormState) => void,
    options?: { notePlaceholder?: string; compact?: boolean },
  ) => {
    const applyPreset = (presetId: Exclude<VaultUploadGrantPresetId, 'custom'>) => {
      const spec = VAULT_UPLOAD_PRESETS[presetId];
      onChange({
        ...form,
        presetId,
        maxFileMiB: String(Math.round(spec.maxFileBytes / MIB)),
        maxTotalMiB: String(Math.round(spec.maxTotalBytes / MIB)),
        maxFiles: String(spec.maxFiles),
        expiresDays: spec.durationDays === null ? '' : String(spec.durationDays),
      });
    };

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {VAULT_UPLOAD_PRESET_LIST.map((preset) => {
            const active = form.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                title={preset.description}
                onClick={() => applyPreset(preset.id)}
                className={[
                  'min-h-[30px] rounded-full px-3 text-[12px] transition-colors',
                  active
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'border border-hairline bg-surface text-ink-muted hover:text-ink',
                ].join(' ')}
              >
                {preset.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() =>
              onChange({
                ...form,
                presetId: 'custom',
                showCustom: true,
              })
            }
            className={[
              'inline-flex min-h-[30px] items-center gap-1 rounded-full px-3 text-[12px] transition-colors',
              form.presetId === 'custom' || form.showCustom
                ? 'border border-accent/50 bg-accent/10 font-medium text-accent'
                : 'border border-hairline bg-surface text-ink-muted hover:text-ink',
            ].join(' ')}
          >
            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
            <span>自定义参数</span>
          </button>
        </div>

        {(form.showCustom || form.presetId === 'custom' || !options?.compact) && (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-[12px] text-ink-muted">
              单文件上限 (MiB)
              <input
                type="number"
                min={1}
                max={102400}
                value={form.maxFileMiB}
                onChange={(e) =>
                  onChange({ ...form, presetId: 'custom', maxFileMiB: e.target.value })
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              总容量上限 (MiB)
              <input
                type="number"
                min={1}
                max={512000}
                value={form.maxTotalMiB}
                onChange={(e) =>
                  onChange({ ...form, presetId: 'custom', maxTotalMiB: e.target.value })
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              最多文件数
              <input
                type="number"
                min={1}
                max={10000}
                value={form.maxFiles}
                onChange={(e) =>
                  onChange({ ...form, presetId: 'custom', maxFiles: e.target.value })
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              有效天数（空=长期）
              <input
                type="number"
                min={1}
                max={3650}
                placeholder="长期有效"
                value={form.expiresDays}
                onChange={(e) =>
                  onChange({ ...form, presetId: 'custom', expiresDays: e.target.value })
                }
                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              />
            </label>
            <label className="text-[12px] text-ink-muted">
              落盘后端
              <select
                value={form.storageBackend}
                onChange={(e) =>
                  onChange({
                    ...form,
                    storageBackend: e.target.value as VaultGrantBackendPreference,
                  })
                }
                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
              >
                <option value="auto">跟随全局（自动）</option>
                <option value="gdrive">指定谷歌云盘</option>
                <option value="r2">指定 R2 密匣</option>
              </select>
            </label>
          </div>
        )}

        <label className="block text-[12px] text-ink-muted">
          管理员备注（可选）
          <input
            type="text"
            maxLength={200}
            value={form.note}
            onChange={(e) => onChange({ ...form, note: e.target.value })}
            placeholder={options?.notePlaceholder ?? '审批说明或授权备注（会随站内通知告知用户）'}
            className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink"
          />
        </label>
      </div>
    );
  };

  const capabilityBadge = useMemo(() => {
    if (!capability) {
      return {
        label: loadingGrants ? '正在读取写入能力…' : '未配置写入凭证 · 自动回退 R2',
        toneClass: 'border-hairline bg-paper text-ink-muted',
      };
    }
    if (capability.gdriveReady && capability.gdriveAuthMode === 'oauth2') {
      return {
        label: 'OAuth2 个人谷歌云盘',
        toneClass: 'border-accent/40 bg-accent/10 text-accent',
      };
    }
    if (capability.gdriveReady && capability.gdriveAuthMode === 'service_account') {
      return {
        label: 'Shared Drive 服务账号',
        toneClass: 'border-accent/40 bg-accent/10 text-accent',
      };
    }
    return {
      label: '未配置写入凭证 · 自动回退 R2',
      toneClass: 'border-postmark/35 bg-postmark/10 text-postmark',
    };
  }, [capability, loadingGrants]);

  return (
    <div className="space-y-6">
      {/* Sub-tabs Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-hairline bg-surface/90 p-3">
        <div role="tablist" aria-label="密匣管理子视图" className="flex flex-wrap gap-1.5">
          {(
            [
              {
                id: 'approvals' as const,
                label: '放行审批与存储策略',
                count: pendingRequests.length,
                highlight: pendingRequests.length > 0,
                extra: `${grantsData?.counts.activeGrants ?? 0} 生效`,
              },
              {
                id: 'files' as const,
                label: '全站密匣文件治理',
                count: files.length,
                highlight: false,
              },
              {
                id: 'shares' as const,
                label: '口令分享治理',
                count: activeCount,
                highlight: false,
                extra: shares.length > activeCount ? `/ ${shares.length}` : undefined,
              },
            ] as const
          ).map((tab) => {
            const selected = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveSubTab(tab.id)}
                className={[
                  'inline-flex min-h-[36px] items-center gap-2 rounded-full px-3.5 text-[13px] transition-colors',
                  selected
                    ? 'bg-cta-bg font-medium text-cta-text'
                    : 'bg-paper text-ink-muted hover:bg-surface-hover hover:text-ink',
                ].join(' ')}
              >
                <span>{tab.label}</span>
                <span
                  className={[
                    'tabular-nums-mono rounded-full px-2 py-0.5 text-[11px] leading-none',
                    tab.highlight
                      ? 'bg-postmark font-semibold text-white'
                      : selected
                        ? 'bg-cta-text/15 text-cta-text'
                        : 'bg-surface text-ink-muted',
                  ].join(' ')}
                >
                  {tab.count}
                  {'extra' in tab && tab.extra ? ` ${tab.extra}` : ''}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={refreshingAll}
          onClick={() => void handleManualRefresh()}
          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover disabled:opacity-50"
        >
          <RefreshCw
            className={['h-3.5 w-3.5', refreshingAll ? 'animate-spin' : ''].join(' ')}
            aria-hidden="true"
          />
          <span>刷新密匣</span>
        </button>
      </div>

      {/* Pending approval reminder when viewing Files or Shares */}
      {activeSubTab !== 'approvals' && pendingRequests.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[16px] border border-postmark/40 bg-surface px-4 py-3">
          <div className="flex items-center gap-2 text-[13px] text-ink">
            <ShieldAlert className="h-4 w-4 shrink-0 text-postmark" aria-hidden="true" />
            <span>
              当前有 <strong className="tabular-nums-mono text-postmark">{pendingRequests.length}</strong>{' '}
              条用户密匣上传权限申请等待审批。
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveSubTab('approvals')}
            className="min-h-[30px] rounded-full bg-postmark px-3.5 text-[12px] font-medium text-white hover:opacity-90"
          >
            立即处理审批 →
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-TAB 1: APPROVALS, GRANTS & STORAGE POLICY                     */}
      {/* ================================================================= */}
      {activeSubTab === 'approvals' && (
        <div className="space-y-6">
          {/* 1A. Pending Requests Queue */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4.5 w-4.5 text-postmark" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">待审上传权限申请</h2>
                <span
                  className={[
                    'tabular-nums-mono rounded-full px-2.5 py-0.5 text-[11.5px] font-medium',
                    pendingRequests.length > 0
                      ? 'bg-postmark/15 text-postmark'
                      : 'bg-paper text-ink-muted',
                  ].join(' ')}
                >
                  {pendingRequests.length} 待审
                </span>
              </div>
              <span className="text-[12px] text-ink-muted">
                审批结果将自动推送至用户站内通知
              </span>
            </div>

            {loadingGrants && !grantsData ? (
              <p className="mt-4 mb-0 text-[13px] text-ink-muted">正在加载待审申请列表……</p>
            ) : pendingRequests.length === 0 ? (
              <div className="mt-4 flex items-center gap-3 rounded-[14px] border border-hairline bg-paper px-4 py-4 text-[13px] text-ink-muted">
                <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-accent" aria-hidden="true" />
                <span>当前没有待审批的用户申请。你可以在下方直接检索用户并主动授予放行权限。</span>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                {pendingRequests.map((req) => {
                  const form = getRequestForm(req);
                  const busy = actingRequestId === req.id;
                  return (
                    <article
                      key={req.id}
                      className="rounded-[16px] border border-hairline bg-paper p-4 sm:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          {isAvatarPreset(req.avatarPreset) ? (
                            <GeometricAvatar preset={req.avatarPreset} size={36} />
                          ) : (
                            <span
                              aria-hidden="true"
                              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-[13px] font-medium text-accent"
                            >
                              {(req.displayName || req.username || 'U').slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14.5px] font-medium text-ink">
                                {req.displayName || req.username || req.userId}
                              </span>
                              {req.username && (
                                <span className="tabular-nums-mono text-[12px] text-ink-muted">
                                  @{req.username}
                                </span>
                              )}
                            </div>
                            <div className="tabular-nums-mono mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-ink-muted">
                              <span>提交于 {formatLocalDateTime(req.createdAt)}</span>
                              {req.desiredBytes > 0 && (
                                <span>期望容量 {formatBytes(req.desiredBytes)}</span>
                              )}
                              {req.desiredDays > 0 && <span>期望 {req.desiredDays} 天</span>}
                              <span>偏好：{formatBackendPrefLabel(req.preferredBackend)}</span>
                            </div>
                          </div>
                        </div>
                        <span className="rounded-full bg-postmark/15 px-2.5 py-0.5 text-[11px] font-medium text-postmark">
                          待审批
                        </span>
                      </div>

                      <div className="mt-3 rounded-[12px] border border-hairline bg-surface/80 px-3.5 py-2.5 text-[13px] text-ink">
                        <span className="mr-1.5 text-[11.5px] text-ink-muted">申请理由：</span>
                        <span className="break-words">{req.reason || '（未填写）'}</span>
                      </div>

                      <div className="mt-4 border-t border-hairline pt-4">
                        {renderLimitFormFields(
                          form,
                          (next) => updateRequestForm(req, () => next),
                          { compact: true },
                        )}

                        <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleReviewRequest(req, 'reject')}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-postmark/35 bg-surface px-4 text-[12.5px] font-medium text-postmark hover:bg-surface-hover disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{busy ? '处理中…' : '拒绝申请'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleReviewRequest(req, 'approve')}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-cta-bg px-4 text-[12.5px] font-medium text-cta-text hover:opacity-90 disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{busy ? '放行中…' : '批准放行'}</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {handledRecentRequests.length > 0 && (
              <details className="mt-4 border-t border-hairline pt-3">
                <summary className="cursor-pointer text-[12.5px] text-ink-muted hover:text-ink">
                  查看近期已处理申请记录（{handledRecentRequests.length} 条）
                </summary>
                <div className="mt-3 space-y-2">
                  {handledRecentRequests.slice(0, 15).map((req) => (
                    <div
                      key={req.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-hairline bg-paper px-3.5 py-2.5 text-[12.5px]"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-medium text-ink">
                          {req.displayName || req.username || req.userId}
                        </span>
                        {req.username && (
                          <span className="tabular-nums-mono ml-1.5 text-ink-muted">
                            @{req.username}
                          </span>
                        )}
                        <span className="mx-2 text-ink-muted">·</span>
                        <span className="text-ink-muted">{req.reason || '无备注'}</span>
                        {req.adminNote && (
                          <span className="ml-2 text-accent">（批注：{req.adminNote}）</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={[
                            'rounded-full px-2 py-0.5 text-[11px]',
                            req.status === 'approved'
                              ? 'bg-accent/12 text-accent'
                              : req.status === 'rejected'
                                ? 'bg-postmark/15 text-postmark'
                                : 'bg-surface text-ink-muted',
                          ].join(' ')}
                        >
                          {req.status === 'approved'
                            ? '已批准'
                            : req.status === 'rejected'
                              ? '已拒绝'
                              : '已撤回'}
                        </span>
                        <span className="tabular-nums-mono text-[11px] text-ink-muted">
                          {formatLocalDateTime(req.reviewedAt ?? req.updatedAt)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </section>

          {/* 1B. Direct Grant Panel (直接放行指定用户) */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserPlus className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">直接放行指定用户</h2>
              </div>
              <span className="text-[12px] text-ink-muted">
                无需用户提前申请，直接搜索账号并授予或覆盖放行额度
              </span>
            </div>

            <form onSubmit={handleSearchUsers} className="mt-4 flex flex-wrap gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={userSearchInput}
                  onChange={(e) => setUserSearchInput(e.target.value)}
                  placeholder="输入用户名或显示代号搜索注册用户（留空列出最近用户）"
                  className="w-full rounded-[12px] border border-hairline bg-page py-2 pr-3 pl-9 text-[13px] text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingUsers}
                className="min-h-[38px] rounded-full border border-hairline bg-paper px-4 text-[13px] font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                {searchingUsers ? '搜索中…' : '搜索用户'}
              </button>
            </form>

            {userSearchTouched && (
              <div className="mt-3">
                {userSearchResults.length === 0 ? (
                  <p className="m-0 text-[12.5px] text-ink-muted">未找到匹配的注册用户。</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {userSearchResults.map((u) => {
                      const existing = grantByUserId.get(u.id);
                      const isSelected = selectedDirectUser?.id === u.id;
                      const isBanned = u.status === 'banned';
                      return (
                        <button
                          key={u.id}
                          type="button"
                          disabled={isBanned}
                          onClick={() => {
                            setSelectedDirectUser(u);
                            setDirectGrantForm(
                              existing
                                ? buildFormFromGrant(existing)
                                : buildPresetFormState('standard_30d', 'auto', ''),
                            );
                          }}
                          className={[
                            'flex items-center justify-between gap-2.5 rounded-[13px] border px-3.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                            isSelected
                              ? 'border-accent bg-paper'
                              : 'border-hairline bg-paper/70 hover:bg-surface-hover',
                          ].join(' ')}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <GeometricAvatar preset={u.avatarPreset} size={30} />
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-ink">
                                {u.displayName}
                              </div>
                              <div className="tabular-nums-mono truncate text-[11.5px] text-ink-muted">
                                @{u.username}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {isBanned ? (
                              <span className="rounded-full bg-postmark/15 px-2 py-0.5 text-[10.5px] text-postmark">
                                已封禁
                              </span>
                            ) : existing ? (
                              <span className="rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-accent">
                                {grantStateMeta(existing, nowMs).label}
                              </span>
                            ) : (
                              <span className="rounded-full bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                                未放行
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {selectedDirectUser && (
              <form
                onSubmit={handleDirectGrantSubmit}
                className="mt-4 rounded-[16px] border border-accent/40 bg-paper p-4"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[13.5px] font-medium text-ink">
                    正在为「{selectedDirectUser.displayName}」（@{selectedDirectUser.username}）配置放行额度
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedDirectUser(null)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-surface text-ink-muted hover:text-ink"
                    aria-label="取消选择用户"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {renderLimitFormFields(directGrantForm, setDirectGrantForm, {
                  notePlaceholder: '例如：管理员手动放行协作传件',
                })}

                <div className="mt-3.5 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingDirectGrant}
                    className="pill-cta-primary min-h-[38px] px-5 text-[13px] disabled:opacity-50"
                  >
                    {savingDirectGrant ? '正在授权…' : '立即放行 / 更新授权'}
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* 1C. Active & Revoked Grants Table */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">已放行与历史授权名单</h2>
              </div>

              <div className="flex flex-wrap gap-1.5" role="group" aria-label="按授权状态筛选">
                {(
                  [
                    { id: 'all' as const, label: `全部 (${allGrants.length})` },
                    {
                      id: 'active' as const,
                      label: `生效中 (${grantsData?.counts.activeGrants ?? 0})`,
                    },
                    {
                      id: 'expired' as const,
                      label: `已过期 (${grantsData?.counts.expiredGrants ?? 0})`,
                    },
                    {
                      id: 'revoked' as const,
                      label: `已撤销 (${grantsData?.counts.revokedGrants ?? 0})`,
                    },
                  ] as const
                ).map((pill) => {
                  const active = grantFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGrantFilter(pill.id)}
                      className={[
                        'tabular-nums-mono min-h-[30px] rounded-full px-3 text-[12px] transition-colors',
                        active
                          ? 'bg-cta-bg font-medium text-cta-text'
                          : 'bg-paper text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {filteredGrants.length === 0 ? (
              <p className="mt-4 mb-0 text-[13px] text-ink-muted">
                {allGrants.length === 0
                  ? '暂无已放行的用户记录。'
                  : '当前筛选条件下没有放行记录。'}
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {filteredGrants.map((g) => {
                  const meta = grantStateMeta(g, nowMs);
                  const bytesPct = calcPct(g.usedBytes, g.maxTotalBytes);
                  const filesPct = calcPct(g.usedFiles, g.maxFiles);
                  const isEditing = editingGrantUserId === g.userId;
                  const isRevoking = revokingGrantUserId === g.userId;
                  return (
                    <div
                      key={g.userId}
                      className="rounded-[16px] border border-hairline bg-paper p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-medium text-ink">
                              {g.displayName || g.username || g.userId}
                            </span>
                            {g.username && (
                              <span className="tabular-nums-mono text-[12px] text-ink-muted">
                                @{g.username}
                              </span>
                            )}
                            <span className={['rounded-full px-2.5 py-0.5 text-[11px] font-medium', meta.toneClass].join(' ')}>
                              {meta.label}
                            </span>
                            <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[11px] text-ink-muted">
                              {formatBackendPrefLabel(g.storageBackend)}
                            </span>
                          </div>

                          <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
                            <div>
                              <div className="flex items-center justify-between text-[11.5px] text-ink-muted">
                                <span>已用容量 / 上限（单文件 ≤ {formatBytes(g.maxFileBytes)}）</span>
                                <span className="tabular-nums-mono text-ink">
                                  {formatBytes(g.usedBytes)} / {formatBytes(g.maxTotalBytes)} ({bytesPct}%)
                                </span>
                              </div>
                              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface">
                                <div
                                  className={[
                                    'h-full rounded-full',
                                    bytesPct >= 90 ? 'bg-postmark' : 'bg-accent',
                                  ].join(' ')}
                                  style={{ width: `${bytesPct}%` }}
                                />
                              </div>
                            </div>
                            <div>
                              <div className="flex items-center justify-between text-[11.5px] text-ink-muted">
                                <span>已传件数 / 上限</span>
                                <span className="tabular-nums-mono text-ink">
                                  {g.usedFiles} / {g.maxFiles} 件 ({filesPct}%)
                                </span>
                              </div>
                              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface">
                                <div
                                  className={[
                                    'h-full rounded-full',
                                    filesPct >= 90 ? 'bg-postmark' : 'bg-accent/80',
                                  ].join(' ')}
                                  style={{ width: `${filesPct}%` }}
                                />
                              </div>
                            </div>
                          </div>

                          <div className="tabular-nums-mono mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-muted">
                            <span>
                              到期：{g.expiresAt ? formatLocalDateTime(g.expiresAt) : '长期有效'}
                            </span>
                            <span>放行于：{formatLocalDateTime(g.grantedAt)}</span>
                            {g.note && <span className="text-ink">备注：{g.note}</span>}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingGrantUserId(null);
                              } else {
                                setEditingGrantUserId(g.userId);
                                setEditGrantForm(buildFormFromGrant(g));
                                setRevokingGrantUserId(null);
                              }
                            }}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{isEditing ? '收起编辑' : meta.key === 'active' ? '调整额度' : '重新放行'}</span>
                          </button>

                          {g.status === 'active' && (
                            <button
                              type="button"
                              onClick={() => {
                                setRevokingGrantUserId(isRevoking ? null : g.userId);
                                setRevokeReasonInput('');
                                setEditingGrantUserId(null);
                              }}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-postmark/30 bg-surface px-3 text-[12px] text-postmark hover:bg-surface-hover"
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>撤销权限</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {isEditing && (
                        <div className="mt-3.5 border-t border-hairline pt-3.5">
                          {renderLimitFormFields(editGrantForm, setEditGrantForm)}
                          <div className="mt-3 flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingGrantUserId(null)}
                              className="min-h-[32px] rounded-full border border-hairline bg-surface px-3.5 text-[12px] text-ink-muted hover:text-ink"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={savingEditGrant}
                              onClick={() => void handleSaveEditGrant(g.userId)}
                              className="min-h-[32px] rounded-full bg-cta-bg px-4 text-[12px] font-medium text-cta-text disabled:opacity-50"
                            >
                              {savingEditGrant ? '保存中…' : '保存放行配置'}
                            </button>
                          </div>
                        </div>
                      )}

                      {isRevoking && (
                        <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-hairline pt-3.5">
                          <input
                            type="text"
                            maxLength={160}
                            value={revokeReasonInput}
                            onChange={(e) => setRevokeReasonInput(e.target.value)}
                            placeholder="可选：撤销原因（将随站内通知发送，且立即中断进行中的分片上传）"
                            className="min-w-[220px] flex-1 rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[12.5px] text-ink"
                          />
                          <button
                            type="button"
                            disabled={submittingRevoke}
                            onClick={() => void handleRevokeGrant(g)}
                            className="min-h-[32px] rounded-full bg-postmark px-3.5 text-[12px] font-medium text-white disabled:opacity-50"
                          >
                            {submittingRevoke ? '撤销中…' : '确认撤销'}
                          </button>
                          <button
                            type="button"
                            disabled={submittingRevoke}
                            onClick={() => setRevokingGrantUserId(null)}
                            className="min-h-[32px] rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:text-ink"
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 1D. Storage Policy & Google Drive Write Self-Test Card */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <Wrench className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">
                  存储后端策略与谷歌云盘写入自检
                </h2>
              </div>
              <span
                className={[
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium',
                  capabilityBadge.toneClass,
                ].join(' ')}
              >
                {capability?.gdriveReady ? (
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{capabilityBadge.label}</span>
              </span>
            </div>

            {capability && (
              <div className="mt-3.5 rounded-[14px] border border-hairline bg-paper p-3.5 text-[12.5px]">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ink">
                  <span>
                    <strong className="font-medium text-ink-muted">实际生效后端：</strong>
                    {capability.effectiveDefaultBackend === 'gdrive' ? '谷歌云盘' : 'R2 密匣'}
                  </span>
                  <span>
                    <strong className="font-medium text-ink-muted">目标根目录：</strong>
                    <code className="tabular-nums-mono rounded bg-surface px-1.5 py-0.5 text-[11.5px]">
                      {capability.gdriveFolderId || '未配置'}
                    </code>{' '}
                    ({capability.gdriveFolderSource})
                  </span>
                  {capability.gdriveAccountHint && (
                    <span>
                      <strong className="font-medium text-ink-muted">凭证身份：</strong>
                      {capability.gdriveAccountHint}
                    </span>
                  )}
                </div>
                {capability.warnings.length > 0 && (
                  <ul className="mt-2 mb-0 list-disc space-y-1 pl-4 text-[12px] text-postmark">
                    {capability.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <form onSubmit={handleSaveStorageConfig} className="mt-4 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-[12.5px] text-ink-muted">
                  全局默认存储后端
                  <select
                    value={storageConfigDraft.defaultBackend}
                    onChange={(e) =>
                      setStorageConfigDraft((prev) => ({
                        ...prev,
                        defaultBackend: e.target.value as VaultGrantBackendPreference,
                      }))
                    }
                    className="mt-1 block w-full rounded-[11px] border border-hairline bg-page px-3 py-2 text-[13px] text-ink"
                  >
                    <option value="auto">自动（谷歌云盘优先，无凭证平滑回退 R2）</option>
                    <option value="gdrive">强制谷歌云盘（需写入凭证就绪）</option>
                    <option value="r2">强制站内 R2 密匣</option>
                  </select>
                </label>

                <label className="text-[12.5px] text-ink-muted">
                  谷歌云盘上传根目录 ID 或文件夹链接
                  <input
                    type="text"
                    value={storageConfigDraft.gdriveUploadFolderId}
                    onChange={(e) =>
                      setStorageConfigDraft((prev) => ({
                        ...prev,
                        gdriveUploadFolderId: e.target.value,
                      }))
                    }
                    placeholder="留空则沿用 GDRIVE_UPLOAD_FOLDER_ID / 根目录环境变量"
                    className="tabular-nums-mono mt-1 block w-full rounded-[11px] border border-hairline bg-page px-3 py-2 text-[13px] text-ink"
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink">
                  <input
                    type="checkbox"
                    checked={storageConfigDraft.perUserSubfolder}
                    onChange={(e) =>
                      setStorageConfigDraft((prev) => ({
                        ...prev,
                        perUserSubfolder: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded accent-[var(--color-accent)]"
                  />
                  <span>按用户名自动建子目录（例如 user_alice）</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink">
                  <input
                    type="checkbox"
                    checked={storageConfigDraft.allowUserRequests}
                    onChange={(e) =>
                      setStorageConfigDraft((prev) => ({
                        ...prev,
                        allowUserRequests: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded accent-[var(--color-accent)]"
                  />
                  <span>允许普通登录用户在 /vault?tab=upload 提交上传申请</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-4">
                <button
                  type="submit"
                  disabled={savingStorageConfig}
                  className="min-h-[38px] rounded-full bg-cta-bg px-5 text-[13px] font-medium text-cta-text disabled:opacity-50"
                >
                  {savingStorageConfig ? '保存中…' : '保存存储策略'}
                </button>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-ink-muted">
                    <input
                      type="checkbox"
                      checked={runWriteProbe}
                      onChange={(e) => setRunWriteProbe(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--color-accent)]"
                    />
                    <span>含 16B 写入探针</span>
                  </label>

                  <button
                    type="button"
                    disabled={testingStorage}
                    onClick={() => void handleTestStorage()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-hairline bg-paper px-4 text-[13px] font-medium text-ink hover:border-hairline-strong hover:bg-surface-hover disabled:opacity-50"
                  >
                    <RefreshCw
                      className={['h-3.5 w-3.5', testingStorage ? 'animate-spin' : ''].join(' ')}
                      aria-hidden="true"
                    />
                    <span>{testingStorage ? '正在检测连通性…' : '一键检测写入连通性'}</span>
                  </button>
                </div>
              </div>
            </form>

            {storageTestResult && (
              <div
                className={[
                  'mt-4 rounded-[16px] border p-4 text-[12.5px]',
                  storageTestResult.ok
                    ? 'border-accent/40 bg-paper'
                    : 'border-postmark/40 bg-paper',
                ].join(' ')}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium text-ink">
                    {storageTestResult.ok ? (
                      <CheckCircle2 className="h-4 w-4 text-accent" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-postmark" aria-hidden="true" />
                    )}
                    <span>{storageTestResult.summary}</span>
                  </div>
                  <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                    {storageTestResult.latencyMs} ms · {formatLocalDateTime(storageTestResult.checkedAt)}
                  </span>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div className="rounded-[10px] bg-surface px-3 py-2">
                    <div className="text-[11px] text-ink-muted">鉴权模式</div>
                    <div className="tabular-nums-mono mt-0.5 font-medium text-ink">
                      {storageTestResult.authMode === 'oauth2'
                        ? 'OAuth2 个人盘'
                        : storageTestResult.authMode === 'service_account'
                          ? 'Shared Drive'
                          : '未配置'}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-surface px-3 py-2">
                    <div className="text-[11px] text-ink-muted">令牌换取</div>
                    <div
                      className={[
                        'mt-0.5 font-medium',
                        storageTestResult.tokenOk ? 'text-accent' : 'text-postmark',
                      ].join(' ')}
                    >
                      {storageTestResult.tokenOk ? '通过' : '未通过'}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-surface px-3 py-2">
                    <div className="text-[11px] text-ink-muted">目标目录</div>
                    <div
                      className={[
                        'mt-0.5 truncate font-medium',
                        storageTestResult.folderOk ? 'text-accent' : 'text-postmark',
                      ].join(' ')}
                      title={storageTestResult.folderName ?? storageTestResult.folderId ?? ''}
                    >
                      {storageTestResult.folderOk
                        ? storageTestResult.folderName || '已找到'
                        : '不可访问'}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-surface px-3 py-2">
                    <div className="text-[11px] text-ink-muted">云盘类型</div>
                    <div className="mt-0.5 font-medium text-ink">
                      {storageTestResult.driveKind === 'my_drive'
                        ? '个人 My Drive'
                        : storageTestResult.driveKind === 'shared_drive'
                          ? 'Shared Drive'
                          : '未知'}
                    </div>
                  </div>
                  <div className="rounded-[10px] bg-surface px-3 py-2">
                    <div className="text-[11px] text-ink-muted">写入探针</div>
                    <div
                      className={[
                        'mt-0.5 font-medium',
                        storageTestResult.writeProbeOk === true
                          ? 'text-accent'
                          : storageTestResult.writeProbeOk === false
                            ? 'text-postmark'
                            : 'text-ink-muted',
                      ].join(' ')}
                    >
                      {storageTestResult.writeProbeOk === true
                        ? '创建并清理成功'
                        : storageTestResult.writeProbeOk === false
                          ? '写入失败'
                          : storageTestResult.canAddChildren
                            ? '未执行探针'
                            : '无写入权限'}
                    </div>
                  </div>
                </div>

                {storageTestResult.error && (
                  <p className="mt-2.5 mb-0 text-[12px] text-postmark">
                    错误详情：{storageTestResult.error}
                  </p>
                )}

                {storageTestResult.warnings.length > 0 && (
                  <ul className="mt-2 mb-0 list-disc space-y-1 pl-4 text-[12px] text-postmark">
                    {storageTestResult.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}

                {(!storageTestResult.ok || storageTestResult.authMode === 'none') && (
                  <div className="mt-3 rounded-[12px] border border-hairline bg-surface/80 p-3 text-[12px] text-ink-muted">
                    <div className="font-medium text-ink">配置提示（Cloudflare Worker Secrets）</div>
                    <ul className="mt-1.5 mb-0 list-disc space-y-1 pl-4">
                      <li>
                        <strong>个人 @gmail.com 谷歌云盘（推荐）</strong>：设置{' '}
                        <code className="tabular-nums-mono text-ink">GDRIVE_OAUTH_CLIENT_ID</code>、
                        <code className="tabular-nums-mono text-ink">GDRIVE_OAUTH_CLIENT_SECRET</code>、
                        <code className="tabular-nums-mono text-ink">GDRIVE_OAUTH_REFRESH_TOKEN</code>{' '}
                        与 <code className="tabular-nums-mono text-ink">GDRIVE_UPLOAD_FOLDER_ID</code>。
                      </li>
                      <li>
                        <strong>Google Workspace Shared Drive</strong>：设置{' '}
                        <code className="tabular-nums-mono text-ink">GDRIVE_WRITE_MODE=service_account</code>{' '}
                        并将服务账号加入共享云端硬盘「内容管理者」。
                      </li>
                      <li>未配置上述密钥时，系统会自动以 R2 密匣稳定运行，不影响用户申请与审批闭环。</li>
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 1E. One-Click Google Drive Secrets Configuration Wizard */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <KeyRound className="h-4.5 w-4.5 shrink-0 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">
                  谷歌云盘写入 Secrets 一键配置
                </h2>
                <span
                  className={[
                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium',
                    capability?.gdriveReady
                      ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                      : 'border-postmark/35 bg-postmark/10 text-postmark',
                  ].join(' ')}
                >
                  {capability?.gdriveReady ? '已就绪' : '待配置 · 当前回退 R2'}
                </span>
              </div>

              <button
                type="button"
                aria-expanded={secretsWizardExpanded}
                aria-controls="vault-secrets-wizard-panel"
                onClick={() => setSecretsWizardExpanded((prev) => !prev)}
                className="pill-cta-secondary !min-h-[34px] !px-3.5 !text-[12.5px]"
              >
                <span>
                  {secretsWizardExpanded
                    ? '收起配置向导'
                    : capability?.gdriveReady
                      ? '展开管理 / 轮换密钥'
                      : '展开一键配置向导'}
                </span>
                {secretsWizardExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>

            {!secretsWizardExpanded && (
              <p className="mt-2.5 mb-0 text-[12.5px] text-ink-muted">
                支持本地导入 <code className="tabular-nums-mono text-ink">client_secret_*.json</code>
                、引导换取 Google OAuth Refresh Token、AES-256-GCM 加密持久化免重启生效，以及一键直推 Cloudflare Worker Secrets。
              </p>
            )}

            {secretsWizardExpanded && (
              <div id="vault-secrets-wizard-panel" className="mt-4 border-t border-hairline pt-4">
                <VaultSecretsWizard
                  onSaved={async () => {
                    await Promise.all([
                      loadGrantsAndConfig(),
                      onRefresh(),
                      onOverviewRefresh ? onOverviewRefresh() : Promise.resolve(),
                    ]);
                  }}
                  onStatus={onStatus}
                  onError={onError}
                />
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-TAB 2: FILES GOVERNANCE                                       */}
      {/* ================================================================= */}
      {activeSubTab === 'files' && (
        <div className="space-y-6">
          <VaultUploader
            mode="admin"
            storageBackend={grantsData?.config.defaultBackend ?? 'auto'}
            allowBackendPicker
            gdriveReady={grantsData?.capability.gdriveReady}
            onUploaded={(file) => {
              setSelectedShareFileId(file.id);
              void Promise.all([loadShares(), onRefresh()]);
            }}
          />

          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
                <h2 className="m-0 text-[18px] font-medium text-ink">全站密匣文件治理</h2>
                <span className="tabular-nums-mono rounded-full bg-paper px-2.5 py-0.5 text-[11.5px] text-ink-muted">
                  显示 {filteredFiles.length} / {files.length}
                </span>
              </div>

              {filteredFiles.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const allSelected =
                        filteredFiles.length > 0 &&
                        filteredFiles.every((f) => selectedFileIds.has(f.id));
                      if (allSelected) {
                        setSelectedFileIds(new Set());
                      } else {
                        setSelectedFileIds(new Set(filteredFiles.map((f) => f.id)));
                      }
                    }}
                    className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    {filteredFiles.every((f) => selectedFileIds.has(f.id))
                      ? '取消全选'
                      : `全选当前筛选 (${filteredFiles.length})`}
                  </button>
                  {selectedFileIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFileIds(new Set());
                        setConfirmBatchTrash(false);
                      }}
                      className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:text-ink"
                    >
                      清空勾选
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Multi-dimension Filter & Sort Toolbar */}
            <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
              <div className="relative sm:col-span-2 lg:col-span-2">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  placeholder="搜索文件名、SHA-256 或上传者…"
                  aria-label="搜索密匣文件"
                  className="w-full rounded-[11px] border border-hairline bg-page py-2 pr-3 pl-9 text-[13px] text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <select
                aria-label="按上传者筛选"
                value={uploaderFilter}
                onChange={(e) => setUploaderFilter(e.target.value)}
                className="rounded-[11px] border border-hairline bg-page px-3 py-2 text-[12.5px] text-ink"
              >
                <option value="all">全部上传者</option>
                <option value="owner_only">仅站主上传</option>
                {distinctUploaders.map((u) => (
                  <option key={u.userId} value={u.userId}>
                    {u.label}
                  </option>
                ))}
              </select>

              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="按存储后端筛选"
                  value={backendFilter}
                  onChange={(e) => setBackendFilter(e.target.value as FileBackendFilter)}
                  className="rounded-[11px] border border-hairline bg-page px-2.5 py-2 text-[12.5px] text-ink"
                >
                  <option value="all">全部后端</option>
                  <option value="gdrive">谷歌云盘</option>
                  <option value="r2">R2 密匣</option>
                </select>
                <select
                  aria-label="按可见状态筛选"
                  value={visibilityFilter}
                  onChange={(e) => setVisibilityFilter(e.target.value as FileVisibilityFilter)}
                  className="rounded-[11px] border border-hairline bg-page px-2.5 py-2 text-[12.5px] text-ink"
                >
                  <option value="all">全部状态</option>
                  <option value="private">私密</option>
                  <option value="shared">已分享</option>
                </select>
              </div>

              <select
                aria-label="文件排序方式"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as FileSortMode)}
                className="rounded-[11px] border border-hairline bg-page px-3 py-2 text-[12.5px] text-ink"
              >
                <option value="newest">最新上传</option>
                <option value="largest">体积最大</option>
                <option value="name">文件名 A-Z</option>
              </select>
            </div>

            {/* Batch Action Bar */}
            {selectedFileIds.size > 0 && (
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] border border-accent/40 bg-paper px-4 py-2.5">
                <span className="tabular-nums-mono text-[13px] font-medium text-ink">
                  已勾选 {selectedFileIds.size} 个密匣文件
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {confirmBatchTrash ? (
                    <>
                      <button
                        type="button"
                        disabled={runningBatchTrash}
                        onClick={() => void handleBatchTrashFiles()}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-full bg-postmark px-3.5 text-[12px] font-medium text-white disabled:opacity-50"
                      >
                        {runningBatchTrash ? '处理中…' : `确认批量移入回收站 (${selectedFileIds.size})`}
                      </button>
                      <button
                        type="button"
                        disabled={runningBatchTrash}
                        onClick={() => setConfirmBatchTrash(false)}
                        className="min-h-[32px] rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink-muted hover:text-ink"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmBatchTrash(true)}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-postmark/35 bg-surface px-3.5 text-[12px] font-medium text-postmark hover:bg-surface-hover"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>批量移入回收站</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* File Cards */}
            {filteredFiles.length === 0 ? (
              <p className="mt-5 mb-0 text-[13px] text-ink-muted">
                {files.length === 0
                  ? '暂无密匣文件，请先分片上传。'
                  : '当前筛选条件下没有匹配的密匣文件。'}
              </p>
            ) : (
              <div className="mt-4 space-y-2.5">
                {filteredFiles.map((f) => {
                  const checked = selectedFileIds.has(f.id);
                  const isGdrive = f.storageBackend === 'gdrive';
                  const isRenaming = renamingFileId === f.id;
                  const shareCount = f.activeShareCount ?? 0;
                  return (
                    <div
                      key={f.id}
                      className={[
                        'flex flex-wrap items-start justify-between gap-3 rounded-[15px] border px-4 py-3.5 transition-colors',
                        checked
                          ? 'border-accent bg-paper'
                          : 'border-hairline bg-paper/80 hover:border-hairline-strong',
                      ].join(' ')}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <input
                          type="checkbox"
                          aria-label={`选择文件 ${f.name}`}
                          checked={checked}
                          onChange={(e) => {
                            setSelectedFileIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(f.id);
                              else next.delete(f.id);
                              return next;
                            });
                          }}
                          className="mt-1 h-4 w-4 shrink-0 rounded accent-[var(--color-accent)]"
                        />

                        <div className="min-w-0 flex-1">
                          {isRenaming ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSaveRename(f);
                              }}
                              className="flex flex-wrap items-center gap-2"
                            >
                              <input
                                type="text"
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                maxLength={200}
                                autoFocus
                                className="min-w-[200px] flex-1 rounded-[9px] border border-accent bg-page px-2.5 py-1 text-[13px] text-ink focus:outline-none"
                              />
                              <button
                                type="submit"
                                disabled={savingRename}
                                className="min-h-[28px] rounded-full bg-cta-bg px-3 text-[11.5px] font-medium text-cta-text disabled:opacity-50"
                              >
                                {savingRename ? '保存中…' : '保存'}
                              </button>
                              <button
                                type="button"
                                disabled={savingRename}
                                onClick={() => setRenamingFileId(null)}
                                className="min-h-[28px] rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink-muted hover:text-ink"
                              >
                                取消
                              </button>
                            </form>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="min-w-0 break-all text-[14px] font-medium text-ink">
                                {f.name}
                              </span>
                              <button
                                type="button"
                                title="重命名文件"
                                aria-label={`重命名 ${f.name}`}
                                onClick={() => {
                                  setRenamingFileId(f.id);
                                  setRenameDraft(f.name);
                                }}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                              </button>
                              <span
                                className={[
                                  'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px]',
                                  isGdrive
                                    ? 'bg-accent/12 text-accent'
                                    : 'border border-hairline bg-surface text-ink-muted',
                                ].join(' ')}
                              >
                                {isGdrive ? (
                                  <Cloud className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <HardDrive className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{isGdrive ? '谷歌云盘' : 'R2'}</span>
                              </span>
                              <span
                                title={f.ownerDisplayName || undefined}
                                className="tabular-nums-mono shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11px] text-ink-muted"
                              >
                                {f.ownerUserId
                                  ? `@${f.ownerUsername || f.ownerUserId}`
                                  : '站主'}
                              </span>
                              <span
                                className={[
                                  'shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11px]',
                                  f.visibility === 'private' ? 'text-ink-muted' : 'text-accent',
                                ].join(' ')}
                              >
                                {f.visibility === 'private' ? '私密' : '已分享'}
                              </span>
                              {shareCount > 0 && (
                                <span className="tabular-nums-mono shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[11px] text-accent">
                                  生效口令 {shareCount}
                                </span>
                              )}
                            </div>
                          )}

                          <div className="tabular-nums-mono mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-ink-muted">
                            <span>{formatBytes(f.size)}</span>
                            <span>{formatLocalDateTime(f.createdAt)}</span>
                            <span title={`SHA-256: ${f.sha256}`}>
                              SHA-256 {f.sha256.slice(0, 12)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <a
                          href={`/api/vault/files/${encodeURIComponent(f.id)}/download?inline=1`}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="直连预览"
                          aria-label={`预览 ${f.name}`}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink no-underline transition-colors hover:bg-surface-hover"
                        >
                          <Eye className="h-3 w-3" aria-hidden="true" />
                          <span>预览</span>
                        </a>
                        <a
                          href={`/api/vault/files/${encodeURIComponent(f.id)}/download`}
                          download={f.name}
                          title="直接下载"
                          aria-label={`下载 ${f.name}`}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-accent no-underline transition-colors hover:bg-surface-hover"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          <span>下载</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedShareFileId(f.id);
                            setActiveSubTab('shares');
                          }}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink transition-colors hover:bg-surface-hover"
                        >
                          <Share2 className="h-3 w-3 text-accent" aria-hidden="true" />
                          <span>生成口令</span>
                        </button>

                        {confirmTrashId === f.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={trashingId === f.id}
                              onClick={() => {
                                setConfirmTrashId(null);
                                void handleTrashFile(f);
                              }}
                              className="inline-flex min-h-[28px] items-center rounded-full bg-postmark px-2.5 text-[11px] font-medium text-white disabled:opacity-40"
                            >
                              确认移入
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmTrashId(null)}
                              className="inline-flex min-h-[28px] items-center rounded-full border border-hairline bg-surface px-2 text-[11px] text-ink-muted"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={trashingId === f.id}
                            onClick={() => setConfirmTrashId(f.id)}
                            className="inline-flex min-h-[30px] items-center gap-1 rounded-full bg-surface px-2.5 text-[11.5px] text-ink-muted hover:bg-surface-hover hover:text-postmark disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>移入回收站</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-TAB 3: SHARES GOVERNANCE                                      */}
      {/* ================================================================= */}
      {activeSubTab === 'shares' && (
        <div className="space-y-6">
          {/* Create Share Form */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4.5 w-4.5 text-accent" aria-hidden="true" />
              <h2 className="m-0 text-[18px] font-medium text-ink">生成口令分享票据</h2>
            </div>

            <form onSubmit={handleCreateShare} className="mt-4 space-y-3.5">
              <label className="block text-[12.5px] text-ink-muted">
                目标密匣文件
                <select
                  value={selectedShareFileId}
                  onChange={(e) => setSelectedShareFileId(e.target.value)}
                  className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-2 text-[13px] text-ink"
                >
                  {files.length === 0 ? (
                    <option value="">暂无可分享的密匣文件</option>
                  ) : (
                    files.map((f) => {
                      const ownerLabel = f.ownerUserId
                        ? `@${f.ownerUsername || f.ownerUserId}`
                        : '站主';
                      const backendLabel = f.storageBackend === 'gdrive' ? '谷歌云盘' : 'R2';
                      return (
                        <option key={f.id} value={f.id}>
                          {f.name} · {ownerLabel} · {backendLabel} · {formatBytes(f.size)}
                        </option>
                      );
                    })
                  )}
                </select>
              </label>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-[12.5px] text-ink-muted">
                  有效期（小时）
                  <input
                    type="number"
                    min={1}
                    max={8760}
                    value={expiresHours}
                    onChange={(e) => setExpiresHours(e.target.value)}
                    className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                  />
                </label>
                <label className="text-[12.5px] text-ink-muted">
                  次数上限
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={maxDownloads}
                    onChange={(e) => setMaxDownloads(e.target.value)}
                    className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                  />
                </label>
                <label className="text-[12.5px] text-ink-muted">
                  自定义 6 位口令（可选）
                  <input
                    type="text"
                    maxLength={6}
                    value={customPasscode}
                    onChange={(e) => {
                      setCustomPasscode(e.target.value);
                      if (shareFormError) setShareFormError('');
                    }}
                    placeholder="留空自动生成"
                    className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                  />
                </label>
                <label className="text-[12.5px] text-ink-muted">
                  签条附言（可选）
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="一句说明"
                    className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-3 py-1.5 text-[13px] text-ink"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink">
                  <input
                    type="checkbox"
                    checked={notifyOnRedeem}
                    onChange={(e) => setNotifyOnRedeem(e.target.checked)}
                    className="h-4 w-4 rounded accent-[var(--color-accent)]"
                  />
                  <span>有人兑换提取时向上传者发送站内回执通知</span>
                </label>

                <button type="submit" className="pill-cta-primary">
                  生成分享口令
                </button>
              </div>
            </form>

            {shareFormError && (
              <p
                role="alert"
                className="mt-3 mb-0 rounded-[12px] border border-postmark/30 bg-paper px-3.5 py-2 text-[12.5px] text-postmark"
              >
                {shareFormError}
              </p>
            )}

            {latestIssued && issuedQr && (
              <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-[18px] border border-hairline bg-paper p-5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] text-ink-muted">新分享口令</div>
                  <div className="tabular-nums-mono mt-1 text-[24px] font-medium tracking-[0.14em] text-ink">
                    {latestIssued.passcode}
                  </div>
                  <div className="mt-1 text-[12.5px] text-postmark">
                    {latestIssued.share.fileName} · 上限 {latestIssued.share.maxDownloads} 次
                  </div>
                  <div className="tabular-nums-mono mt-1.5 break-all text-[12px] text-ink-muted">
                    {directClaimUrl}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyClaimSlip()}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12.5px] font-medium text-ink hover:bg-surface-hover"
                    >
                      {copiedSlip ? (
                        <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{copiedSlip ? '已复制取件签条' : '复制取件签条'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyClaimSlipText(directClaimUrl);
                        if (ok) {
                          setCopiedUrl(true);
                          onStatus('已复制密匣直达链接。');
                          window.setTimeout(() => setCopiedUrl(false), 2200);
                        }
                      }}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-hairline bg-surface px-3.5 text-[12.5px] font-medium text-accent hover:bg-surface-hover"
                    >
                      {copiedUrl ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{copiedUrl ? '已复制直链' : '复制直链'}</span>
                    </button>
                  </div>
                </div>
                <div className="shrink-0 rounded-[12px] bg-white p-2">
                  <svg
                    viewBox={issuedQr.viewBox}
                    width={88}
                    height={88}
                    role="img"
                    aria-label="新生成密匣口令二维码"
                  >
                    <rect width={issuedQr.dimension} height={issuedQr.dimension} fill="#ffffff" />
                    <path d={issuedQr.path} fill="#1f1f1f" />
                  </svg>
                </div>
              </div>
            )}
          </section>

          {/* Shares List, Filters, Batch Revoke & Inline Editor */}
          <section className="rounded-[20px] border border-hairline bg-surface p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 text-[18px] font-medium text-ink">分享记录与在线延期治理</h2>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="筛选分享记录">
                {(
                  [
                    { id: 'all' as const, label: `全部 (${shares.length})` },
                    { id: 'active' as const, label: `生效中 (${activeCount})` },
                    { id: 'expiring_24h' as const, label: `24h 内即将到期 (${expiringSoonCount})` },
                    { id: 'inactive' as const, label: `已失效或撤销 (${inactiveCount})` },
                  ] as const
                ).map((pill) => {
                  const active = shareFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setShareFilter(pill.id)}
                      className={[
                        'tabular-nums-mono min-h-[30px] rounded-full px-3 text-[12px] transition-colors',
                        active
                          ? 'bg-cta-bg font-medium text-cta-text'
                          : 'bg-paper text-ink-muted hover:text-ink',
                      ].join(' ')}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {revocableFilteredShares.length > 0 && (
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const allSelected = revocableFilteredShares.every((s) =>
                        selectedShareIds.has(s.id),
                      );
                      if (allSelected) {
                        setSelectedShareIds(new Set());
                      } else {
                        setSelectedShareIds(new Set(revocableFilteredShares.map((s) => s.id)));
                      }
                    }}
                    className="min-h-[28px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink hover:bg-surface-hover"
                  >
                    {revocableFilteredShares.every((s) => selectedShareIds.has(s.id))
                      ? '取消全选'
                      : `全选未撤销项 (${revocableFilteredShares.length})`}
                  </button>
                  {selectedShareIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedShareIds(new Set());
                        setConfirmBatchRevoke(false);
                      }}
                      className="min-h-[28px] rounded-full border border-hairline bg-paper px-2.5 text-[12px] text-ink-muted hover:text-ink"
                    >
                      清空勾选
                    </button>
                  )}
                </div>

                {selectedShareIds.size > 0 && (
                  <div className="flex items-center gap-2">
                    {confirmBatchRevoke ? (
                      <>
                        <button
                          type="button"
                          disabled={runningBatchRevoke}
                          onClick={() => void handleBatchRevokeShares()}
                          className="min-h-[30px] rounded-full bg-postmark px-3.5 text-[12px] font-medium text-white disabled:opacity-50"
                        >
                          {runningBatchRevoke
                            ? '撤销中…'
                            : `确认批量撤销 (${selectedShareIds.size})`}
                        </button>
                        <button
                          type="button"
                          disabled={runningBatchRevoke}
                          onClick={() => setConfirmBatchRevoke(false)}
                          className="min-h-[30px] rounded-full border border-hairline bg-paper px-3 text-[12px] text-ink-muted hover:text-ink"
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmBatchRevoke(true)}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-postmark/35 bg-paper px-3 text-[12px] font-medium text-postmark hover:bg-surface-hover"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>批量撤销 ({selectedShareIds.size})</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {filteredShares.length === 0 ? (
              <p className="mt-4 mb-0 text-[13px] text-ink-muted">
                {shares.length === 0 ? '暂无分享记录。' : '当前筛选条件下没有分享记录。'}
              </p>
            ) : (
              <div className="mt-4 space-y-2.5">
                {filteredShares.map((s) => {
                  const active = isShareActive(s, nowMs);
                  const expiringSoon = isShareExpiringWithin24h(s, nowMs);
                  const statusLabel = shareStatusText(s, nowMs);
                  const isEditing = editingShareId === s.id;
                  const checked = selectedShareIds.has(s.id);
                  return (
                    <div
                      key={s.id}
                      className={[
                        'rounded-[15px] border px-4 py-3.5 transition-colors',
                        checked ? 'border-accent bg-paper' : 'border-hairline bg-paper',
                      ].join(' ')}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          {!s.revokedAt && (
                            <input
                              type="checkbox"
                              aria-label={`选择分享 ${s.fileName}`}
                              checked={checked}
                              onChange={(e) => {
                                setSelectedShareIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(s.id);
                                  else next.delete(s.id);
                                  return next;
                                });
                              }}
                              className="mt-1 h-4 w-4 shrink-0 rounded accent-[var(--color-accent)]"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[14px] font-medium text-ink">
                                {s.fileName}
                              </span>
                              <span
                                className={[
                                  'rounded-full px-2 py-0.5 text-[11px]',
                                  expiringSoon
                                    ? 'bg-postmark/15 text-postmark'
                                    : active
                                      ? 'bg-surface text-accent'
                                      : 'bg-surface text-ink-muted',
                                ].join(' ')}
                              >
                                {statusLabel}
                              </span>
                              {s.storageBackend && (
                                <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10.5px] text-ink-muted">
                                  {s.storageBackend === 'gdrive' ? '谷歌云盘' : 'R2'}
                                </span>
                              )}
                              {s.ownerUserId && (
                                <span className="tabular-nums-mono text-[11.5px] text-ink-muted">
                                  @{s.ownerUsername || s.ownerUserId}
                                </span>
                              )}
                              {s.notifyOnRedeem && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[10.5px] text-accent">
                                  <Bell className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>取件通知</span>
                                </span>
                              )}
                            </div>

                            {s.note && (
                              <div className="font-editorial-serif mt-0.5 text-[12.5px] text-postmark">
                                {s.note}
                              </div>
                            )}
                            <div className="tabular-nums-mono mt-0.5 text-[12px] text-ink-muted">
                              已提取 {s.downloads} / {s.maxDownloads} · 到期{' '}
                              {formatLocalDateTime(s.expiresAt)}
                              {s.revokedAt ? ' · 已撤销（墓碑留存）' : ''}
                            </div>
                          </div>
                        </div>

                        {!s.revokedAt && (
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                isEditing ? setEditingShareId(null) : openShareEditor(s)
                              }
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-hairline bg-surface px-3 text-[12px] text-ink hover:bg-surface-hover"
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{isEditing ? '收起' : '调整分享'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRevoke(s.id)}
                              className="min-h-[32px] rounded-full bg-surface px-3.5 text-[12px] font-medium text-postmark hover:bg-surface-hover"
                            >
                              撤销
                            </button>
                          </div>
                        )}
                      </div>

                      {isEditing && !s.revokedAt && (
                        <div className="mt-3.5 space-y-3 border-t border-hairline pt-3.5">
                          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                            <span className="text-ink-muted">快捷延期：</span>
                            <button
                              type="button"
                              onClick={() => bumpDraftExpiryHours(s, 24)}
                              className="min-h-[26px] rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                            >
                              +24 小时
                            </button>
                            <button
                              type="button"
                              onClick={() => bumpDraftExpiryHours(s, 24 * 7)}
                              className="min-h-[26px] rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                            >
                              +7 天
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setShareEditDraft((prev) => ({
                                  ...prev,
                                  maxDownloads: String(
                                    Math.min(999, (Number(prev.maxDownloads) || s.maxDownloads) + 5),
                                  ),
                                }))
                              }
                              className="min-h-[26px] rounded-full border border-hairline bg-surface px-2.5 text-[11.5px] text-ink hover:bg-surface-hover"
                            >
                              次数 +5
                            </button>
                          </div>

                          <div className="grid gap-2.5 sm:grid-cols-3">
                            <label className="text-[12px] text-ink-muted">
                              新到期时间
                              <input
                                type="datetime-local"
                                value={shareEditDraft.expiresLocal}
                                onChange={(e) =>
                                  setShareEditDraft((prev) => ({
                                    ...prev,
                                    expiresLocal: e.target.value,
                                  }))
                                }
                                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                              />
                            </label>
                            <label className="text-[12px] text-ink-muted">
                              新次数上限（≥ {s.downloads}）
                              <input
                                type="number"
                                min={Math.max(1, s.downloads)}
                                max={999}
                                value={shareEditDraft.maxDownloads}
                                onChange={(e) =>
                                  setShareEditDraft((prev) => ({
                                    ...prev,
                                    maxDownloads: e.target.value,
                                  }))
                                }
                                className="tabular-nums-mono mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                              />
                            </label>
                            <label className="text-[12px] text-ink-muted">
                              签条附言
                              <input
                                type="text"
                                maxLength={200}
                                value={shareEditDraft.note}
                                onChange={(e) =>
                                  setShareEditDraft((prev) => ({
                                    ...prev,
                                    note: e.target.value,
                                  }))
                                }
                                className="mt-1 block w-full rounded-[10px] border border-hairline bg-page px-2.5 py-1.5 text-[12.5px] text-ink"
                              />
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink">
                              <input
                                type="checkbox"
                                checked={shareEditDraft.notifyOnRedeem}
                                onChange={(e) =>
                                  setShareEditDraft((prev) => ({
                                    ...prev,
                                    notifyOnRedeem: e.target.checked,
                                  }))
                                }
                                className="h-4 w-4 rounded accent-[var(--color-accent)]"
                              />
                              <span>开启取件回执站内通知</span>
                            </label>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingShareId(null)}
                                className="min-h-[32px] rounded-full border border-hairline bg-surface px-3.5 text-[12px] text-ink-muted hover:text-ink"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={savingShareEdit}
                                onClick={() => void handleSaveShareEdit(s)}
                                className="min-h-[32px] rounded-full bg-cta-bg px-4 text-[12px] font-medium text-cta-text disabled:opacity-50"
                              >
                                {savingShareEdit ? '保存中…' : '保存调整'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
